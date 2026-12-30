package core

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"time"
)

// Runtime holds the session state (open store, database key, current
// user, login throttling) and implements the command logic with the same
// behavior and messages as the previous desktop build. All methods are
// called with the runtime mutex held (the bridge serializes calls).

type UserSession struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Role        string `json:"role"`
}

type AuthStatus struct {
	NeedsSetup    bool         `json:"needsSetup"`
	Authenticated bool         `json:"authenticated"`
	User          *UserSession `json:"user"`
}

type OpResult struct {
	OK           bool         `json:"ok"`
	Error        *string      `json:"error,omitempty"`
	User         *UserSession `json:"user,omitempty"`
	RecoveryCode string       `json:"recoveryCode,omitempty"`
}

func opErr(msg string) OpResult {
	return OpResult{OK: false, Error: &msg}
}

func opOK(user *UserSession) OpResult {
	return OpResult{OK: true, User: user}
}

type SetupInput struct {
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Password    string `json:"password"`
}

type LoginInput struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type CreateUserInput struct {
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Role        string `json:"role"`
	Password    string `json:"password"`
}

type ActiveInput struct {
	ID     string `json:"id"`
	Active bool   `json:"active"`
}

type ChangePasswordInput struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

type AuditEventInput struct {
	Action     string  `json:"action"`
	ObjectType *string `json:"objectType"`
	ObjectID   *string `json:"objectId"`
	Detail     *string `json:"detail"`
}

type failureRec struct {
	Count       int   `json:"count"`
	LockCount   int   `json:"lockCount"`
	LockedUntil int64 `json:"lockedUntil"`
	FailTotal   int   `json:"failTotal"`
}

// Login throttling (V3.45.0): five consecutive failures lock the
// account, and each further lockout lasts three times the previous
// one (5, 15, 45, then capped at 180 minutes). The counters persist
// in the device-prefs file, so restarting the app no longer clears
// them; a successful sign-in reports the accumulated failure count
// into the audit log and resets the record. The guard file holds no
// secrets — it only makes guessing slower; the encryption remains
// the real barrier.

const loginGuardPrefKey = "loginGuardV1"

func (rt *Runtime) loadGuard() map[string]failureRec {
	out := map[string]failureRec{}
	p, err := rt.ensurePaths()
	if err != nil {
		return out
	}
	raw := ReadDevicePrefs(p.DevicePrefs)[loginGuardPrefKey]
	if raw == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	if out == nil {
		out = map[string]failureRec{}
	}
	return out
}

func (rt *Runtime) saveGuard(g map[string]failureRec) {
	p, err := rt.ensurePaths()
	if err != nil {
		return
	}
	all := ReadDevicePrefs(p.DevicePrefs)
	b, err := json.Marshal(g)
	if err != nil {
		return
	}
	all[loginGuardPrefKey] = string(b)
	_ = WriteDevicePrefs(p.DevicePrefs, all)
}

// guardLocked returns a user-facing message when key is locked.
func guardLockedMessage(rec failureRec) (string, bool) {
	remain := rec.LockedUntil - NowMillis()
	if remain <= 0 {
		return "", false
	}
	mins := int((remain + 59999) / 60000)
	if mins < 1 {
		mins = 1
	}
	return "登录尝试过多，请在 " + itoa(mins) + " 分钟后再试。", true
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [8]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

// guardFail records one failed attempt and returns the (possibly
// locking) record.
func guardFail(g map[string]failureRec, key string) failureRec {
	rec := g[key]
	rec.Count++
	rec.FailTotal++
	if rec.Count >= 5 {
		rec.LockCount++
		mins := 5
		for i := 1; i < rec.LockCount; i++ {
			mins *= 3
		}
		if mins > 180 {
			mins = 180
		}
		rec.LockedUntil = NowMillis() + int64(mins)*60000
		rec.Count = 0
	}
	g[key] = rec
	return rec
}

type Runtime struct {
	Mu sync.Mutex
	// PathsOverride, when set, is used instead of resolving paths from
	// the environment (tests and diagnostics).
	PathsOverride *Paths
	store         *Store
	dbKey         []byte
	user          *UserSession
	paths         *Paths
}

func NewRuntime() *Runtime {
	return &Runtime{}
}

func (rt *Runtime) ensurePaths() (*Paths, error) {
	if rt.PathsOverride != nil {
		rt.paths = rt.PathsOverride
		return rt.paths, nil
	}
	if rt.paths != nil {
		return rt.paths, nil
	}
	p, err := ResolvePaths()
	if err != nil {
		return nil, err
	}
	rt.paths = p
	return p, nil
}

func (rt *Runtime) requireUser() (*UserSession, error) {
	if rt.user == nil {
		return nil, errors.New("工作台已锁定，请重新登录。")
	}
	return rt.user, nil
}

func (rt *Runtime) requireAdmin() (*UserSession, error) {
	u, err := rt.requireUser()
	if err != nil {
		return nil, err
	}
	if u.Role != "管理员" {
		return nil, errors.New("仅管理员可以执行此操作。")
	}
	return u, nil
}

func (rt *Runtime) audit(action, typ, id, result, detail string) error {
	if rt.store == nil {
		return errors.New("数据库未解锁")
	}
	uid, un := "", "系统"
	if rt.user != nil {
		uid, un = rt.user.ID, rt.user.Username
	}
	return rt.store.AppendAudit(uid, un, action, typ, id, result, detail)
}

// ----- startup / auth -----

func (rt *Runtime) StartupStatus() (AuthStatus, error) {
	p, err := rt.ensurePaths()
	if err != nil {
		return AuthStatus{}, err
	}
	a := ReadAccess(p.Access)
	needs := !fileExists(p.DB) || FileSize(p.DB) == 0 || len(a.Users) == 0
	return AuthStatus{NeedsSetup: needs, Authenticated: false, User: nil}, nil
}

func validNewCredentials(username, password string) bool {
	return newCredentialsError(username, password) == ""
}

// newCredentialsError returns "" or the reason a username/password
// pair cannot be accepted (V3.45.0 password policy: at least 12
// characters, not the username, not a common password — new
// passwords only; existing credentials keep working unchanged).
func newCredentialsError(username, password string) string {
	if len([]byte(strings.TrimSpace(username))) < 2 {
		return "用户名至少 2 个字符。"
	}
	return PasswordPolicyError(username, password)
}

func (rt *Runtime) StartupSetup(input SetupInput) (OpResult, error) {
	if msg := newCredentialsError(input.Username, input.Password); msg != "" {
		return opErr(msg), nil
	}
	p, err := rt.ensurePaths()
	if err != nil {
		return OpResult{}, err
	}
	if fileExists(p.DB) && FileSize(p.DB) > 0 {
		return opErr("检测到已有数据库，不能覆盖。"), nil
	}
	key := RandomBytes(32)
	store, err := OpenStore(p.DB, key)
	if err != nil {
		return OpResult{}, err
	}
	salt := RandomBytes(16)
	id := NewUUID()
	username := strings.TrimSpace(input.Username)
	displayName := strings.TrimSpace(input.DisplayName)
	if displayName == "" {
		displayName = username
	}
	hash, err := PasswordHash(input.Password, salt)
	if err != nil {
		store.Close()
		return OpResult{}, err
	}
	now := NowRFC3339()
	if err := store.InsertUser(&UserRow{ID: id, Username: username, DisplayName: displayName, Role: "管理员", Active: true, PasswordHash: hash, Salt: hex.EncodeToString(salt), CreatedAt: now, UpdatedAt: now}); err != nil {
		store.Close()
		return OpResult{}, err
	}
	ver, err := Verifier(input.Password, salt)
	if err != nil {
		store.Close()
		return OpResult{}, err
	}
	wrapped, err := WrapKey(key, input.Password, salt)
	if err != nil {
		store.Close()
		return OpResult{}, err
	}
	code := GenerateRecoveryCode()
	slot, err := NewRecoverySlot(key, code)
	if err != nil {
		store.Close()
		return OpResult{}, err
	}
	au := AccessUser{ID: id, Username: username, DisplayName: displayName, Role: "管理员", Active: true, Salt: hex.EncodeToString(salt), Verifier: ver, WrappedKey: wrapped, Recovery: slot}
	if err := WriteAccess(p.Access, &AccessFile{Version: 2, Users: []AccessUser{au}}); err != nil {
		store.Close()
		return OpResult{}, err
	}
	user := &UserSession{ID: id, Username: username, DisplayName: displayName, Role: "管理员"}
	rt.store, rt.dbKey, rt.user = store, key, user
	if err := rt.audit("创建用户", "用户", id, "成功", "首次管理员账户"); err != nil {
		return OpResult{}, err
	}
	res := opOK(user)
	res.RecoveryCode = code
	return res, nil
}

// migrateLegacyIfNeeded renames a previous-build (SQLCipher) database
// file aside, untouched, so a fresh store can be created in its place.
// The same database key is kept, so every existing account keeps working;
// business data returns through the JSON backup import.
func (rt *Runtime) migrateLegacyIfNeeded(p *Paths) bool {
	if fileExists(p.DB) && FileSize(p.DB) > 0 && !IsSQLiteFile(p.DB) {
		stamp := time.Now().Format("20060102-150405")
		target := filepath.Join(p.Data, "workspace-legacy-sqlcipher-"+stamp+".db")
		if err := os.Rename(p.DB, target); err != nil {
			return false
		}
		// stale WAL sidecars of the legacy file, if any, follow it
		os.Rename(p.DB+"-wal", target+"-wal")
		os.Rename(p.DB+"-shm", target+"-shm")
		return true
	}
	return false
}

// seedUsersFromAccess recreates the users table of a fresh post-migration
// database from access.json. Password hashes cannot be recomputed for
// other users (their passwords are unknown here), so their rows carry an
// empty hash that the login flow repairs on each user's first sign-in —
// the access.json verifier remains the gate until then.
func (rt *Runtime) seedUsersFromAccess(store *Store, a *AccessFile) {
	now := NowRFC3339()
	for _, au := range a.Users {
		displayName := au.DisplayName
		if displayName == "" {
			displayName = au.Username
		}
		_ = store.InsertUser(&UserRow{
			ID: au.ID, Username: au.Username, DisplayName: displayName, Role: au.Role,
			Active: au.Active, PasswordHash: "", Salt: au.Salt, CreatedAt: now, UpdatedAt: now,
		})
	}
}

func (rt *Runtime) StartupLogin(input LoginInput) (OpResult, error) {
	p, err := rt.ensurePaths()
	if err != nil {
		return OpResult{}, err
	}
	a := ReadAccess(p.Access)
	guard := rt.loadGuard()
	rec := guard[input.Username]
	if msg, locked := guardLockedMessage(rec); locked {
		return opErr(msg), nil
	}
	var au *AccessUser
	for i := range a.Users {
		if a.Users[i].Username == input.Username && a.Users[i].Active {
			au = &a.Users[i]
			break
		}
	}
	if au == nil {
		return opErr("用户名或密码不正确。"), nil
	}
	salt, err := hex.DecodeString(au.Salt)
	if err != nil {
		return OpResult{}, errors.New("访问凭据损坏")
	}
	ver, err := Verifier(input.Password, salt)
	if err != nil {
		return OpResult{}, err
	}
	if !CtEqHex(ver, au.Verifier) {
		guardFail(guard, input.Username)
		rt.saveGuard(guard)
		return opErr("用户名或密码不正确。"), nil
	}
	key, err := UnwrapKey(au.WrappedKey, input.Password, salt)
	if err != nil {
		return OpResult{}, err
	}
	migrated := rt.migrateLegacyIfNeeded(p)
	store, err := OpenStore(p.DB, key)
	if err != nil {
		return OpResult{}, err
	}
	if migrated {
		rt.seedUsersFromAccess(store, &a)
	}
	row, err := store.GetUserByID(au.ID)
	if err != nil {
		store.Close()
		return opErr("账户验证失败。"), nil
	}
	hash, err := PasswordHash(input.Password, salt)
	if err != nil {
		store.Close()
		return OpResult{}, err
	}
	if !row.Active {
		store.Close()
		return opErr("账户验证失败。"), nil
	}
	if row.PasswordHash == "" {
		// Post-migration seeded row: the access verifier above already
		// authenticated this password; restore the stored hash.
		_ = store.UpdateUserPassword(row.ID, hash, au.Salt)
	} else if !CtEqHex(hash, row.PasswordHash) {
		store.Close()
		return opErr("账户验证失败。"), nil
	}
	user := &UserSession{ID: row.ID, Username: row.Username, DisplayName: row.DisplayName, Role: row.Role}
	rt.store, rt.dbKey, rt.user = store, key, user
	failTotal := guard[input.Username].FailTotal
	if _, ok := guard[input.Username]; ok {
		delete(guard, input.Username)
		rt.saveGuard(guard)
	}
	store.DailyAutoBackup(p)
	if err := rt.audit("登录", "用户", user.ID, "成功", ""); err != nil {
		return OpResult{}, err
	}
	if failTotal > 0 {
		_ = rt.audit("登录失败记录", "安全", user.ID, "成功", "本次登录前累计失败 "+itoa(failTotal)+" 次")
	}
	return opOK(user), nil
}

func (rt *Runtime) AuthStatus() AuthStatus {
	return AuthStatus{NeedsSetup: false, Authenticated: rt.user != nil, User: rt.user}
}

func (rt *Runtime) AuthLock() (map[string]any, error) {
	if rt.user != nil {
		if err := rt.audit("锁定工作台", "安全", "", "成功", ""); err != nil {
			return nil, err
		}
	}
	rt.user = nil
	rt.dbKey = nil
	if rt.store != nil {
		rt.store.Close()
		rt.store = nil
	}
	return map[string]any{"ok": true}, nil
}

// ----- workspace data -----

func (rt *Runtime) GetState() (string, error) {
	if _, err := rt.requireUser(); err != nil {
		return "", err
	}
	ws, err := rt.store.Workspace()
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(ws)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func (rt *Runtime) SetState(jsonStr string) (bool, error) {
	var x map[string]any
	dec := json.NewDecoder(strings.NewReader(jsonStr))
	if err := dec.Decode(&x); err != nil || x == nil {
		return false, errors.New("数据格式无效")
	}
	clients, ok1 := x["clients"].([]any)
	sessions, ok2 := x["sessions"].([]any)
	events, ok3 := x["events"].([]any)
	if !ok1 || !ok2 || !ok3 || clients == nil || sessions == nil || events == nil {
		return false, errors.New("数据不完整，已拒绝写入（防止误清空）")
	}
	if _, err := rt.requireUser(); err != nil {
		return false, err
	}
	oldRaw, err := rt.store.Workspace()
	if err != nil {
		return false, err
	}
	oldBytes, err := json.Marshal(oldRaw)
	if err != nil {
		return false, err
	}
	var oldGeneric map[string]any
	if err := json.Unmarshal(oldBytes, &oldGeneric); err != nil {
		return false, err
	}
	if err := rt.store.ReplaceWorkspace(x); err != nil {
		return false, err
	}
	if !reflect.DeepEqual(oldGeneric, x) {
		if err := rt.audit("保存修改", "工作台", "", "成功", "业务数据已更新"); err != nil {
			return false, err
		}
	}
	return true, nil
}

func (rt *Runtime) ListPrefs() (map[string]string, error) {
	if _, err := rt.requireUser(); err != nil {
		return nil, err
	}
	return rt.store.ListPrefs()
}

func (rt *Runtime) GetPref(key string) (*string, error) {
	if _, err := rt.requireUser(); err != nil {
		return nil, err
	}
	return rt.store.GetPref(key)
}

func (rt *Runtime) SetPref(key, val string) (bool, error) {
	if _, err := rt.requireUser(); err != nil {
		return false, err
	}
	if err := rt.store.SetPref(key, val); err != nil {
		return false, err
	}
	return true, nil
}

func (rt *Runtime) RemovePref(key string) (bool, error) {
	if _, err := rt.requireUser(); err != nil {
		return false, err
	}
	if err := rt.store.RemovePref(key); err != nil {
		return false, err
	}
	return true, nil
}

func (rt *Runtime) Info() (map[string]any, error) {
	if _, err := rt.requireUser(); err != nil {
		return nil, err
	}
	if rt.paths == nil {
		return nil, errors.New("路径未初始化")
	}
	p := rt.paths
	return map[string]any{
		"dbPath": p.DB, "backupDir": p.Backups, "dataDir": p.Data,
		"portableMode": p.PortableMode(), "size": FileSize(p.DB),
		"encrypted": true, "integrity": "ok",
	}, nil
}

func (rt *Runtime) Backup() (map[string]any, error) {
	if _, err := rt.requireUser(); err != nil {
		return nil, err
	}
	if rt.paths == nil {
		return nil, errors.New("路径未初始化")
	}
	file, err := rt.store.ManualBackup(rt.paths)
	if err != nil {
		return nil, err
	}
	if err := rt.audit("创建数据库备份", "备份", "", "成功", filepath.Base(file)); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "file": file, "verified": true}, nil
}

// ----- audit -----

func (rt *Runtime) AuditList(limit *int) ([]map[string]any, error) {
	if _, err := rt.requireUser(); err != nil {
		return nil, err
	}
	n := 300
	if limit != nil {
		n = *limit
		if n > 1000 {
			n = 1000
		}
	}
	return rt.store.ListAudit(n)
}

func (rt *Runtime) AuditEvent(input AuditEventInput) (bool, error) {
	if _, err := rt.requireUser(); err != nil {
		return false, err
	}
	deref := func(s *string) string {
		if s == nil {
			return ""
		}
		return *s
	}
	if err := rt.audit(input.Action, deref(input.ObjectType), deref(input.ObjectID), "成功", deref(input.Detail)); err != nil {
		return false, err
	}
	return true, nil
}

func (rt *Runtime) AuditVerify() (map[string]any, error) {
	if _, err := rt.requireUser(); err != nil {
		return nil, err
	}
	ok, err := rt.store.VerifyAudit()
	if err != nil {
		return nil, err
	}
	result, detail := "成功", "完整性校验通过"
	if !ok {
		result, detail = "失败", "检测到日志链异常"
	}
	if err := rt.audit("校验审计日志", "审计日志", "", result, detail); err != nil {
		return nil, err
	}
	return map[string]any{"ok": ok}, nil
}

// ----- user administration -----

func (rt *Runtime) UsersList() ([]map[string]any, error) {
	if _, err := rt.requireAdmin(); err != nil {
		return nil, err
	}
	return rt.store.ListUsers()
}

func (rt *Runtime) UsersCreate(input CreateUserInput) (OpResult, error) {
	if _, err := rt.requireAdmin(); err != nil {
		return OpResult{}, err
	}
	if msg := newCredentialsError(input.Username, input.Password); msg != "" {
		return opErr(msg), nil
	}
	salt := RandomBytes(16)
	id := NewUUID()
	role := "咨询师"
	if input.Role == "管理员" {
		role = "管理员"
	}
	username := strings.TrimSpace(input.Username)
	displayName := strings.TrimSpace(input.DisplayName)
	rowName := displayName
	if rowName == "" {
		rowName = username
	}
	hash, err := PasswordHash(input.Password, salt)
	if err != nil {
		return OpResult{}, err
	}
	now := NowRFC3339()
	if err := rt.store.InsertUser(&UserRow{ID: id, Username: username, DisplayName: rowName, Role: role, Active: true, PasswordHash: hash, Salt: hex.EncodeToString(salt), CreatedAt: now, UpdatedAt: now}); err != nil {
		return opErr("创建用户失败：" + err.Error()), nil
	}
	p := rt.paths
	a := ReadAccess(p.Access)
	ver, err := Verifier(input.Password, salt)
	if err != nil {
		return OpResult{}, err
	}
	wrapped, err := WrapKey(rt.dbKey, input.Password, salt)
	if err != nil {
		return OpResult{}, err
	}
	a.Users = append(a.Users, AccessUser{ID: id, Username: username, DisplayName: displayName, Role: role, Active: true, Salt: hex.EncodeToString(salt), Verifier: ver, WrappedKey: wrapped})
	if err := WriteAccess(p.Access, &a); err != nil {
		return OpResult{}, err
	}
	if err := rt.audit("创建用户", "用户", id, "成功", role); err != nil {
		return OpResult{}, err
	}
	return opOK(nil), nil
}

func (rt *Runtime) UsersSetActive(input ActiveInput) (OpResult, error) {
	me, err := rt.requireAdmin()
	if err != nil {
		return OpResult{}, err
	}
	if me.ID == input.ID && !input.Active {
		return opErr("不能停用当前登录账户。"), nil
	}
	if !input.Active {
		role, found, err := rt.store.UserRole(input.ID)
		if err != nil {
			return OpResult{}, err
		}
		if found && role == "管理员" {
			n, err := rt.store.CountActiveAdmins()
			if err != nil {
				return OpResult{}, err
			}
			if n <= 1 {
				return opErr("至少需要保留一个启用的管理员账户。"), nil
			}
		}
	}
	if err := rt.store.SetUserActive(input.ID, input.Active); err != nil {
		return OpResult{}, err
	}
	a := ReadAccess(rt.paths.Access)
	for i := range a.Users {
		if a.Users[i].ID == input.ID {
			a.Users[i].Active = input.Active
		}
	}
	if err := WriteAccess(rt.paths.Access, &a); err != nil {
		return OpResult{}, err
	}
	action := "停用用户"
	if input.Active {
		action = "启用用户"
	}
	if err := rt.audit(action, "用户", input.ID, "成功", ""); err != nil {
		return OpResult{}, err
	}
	return opOK(nil), nil
}

func (rt *Runtime) ChangePassword(input ChangePasswordInput) (OpResult, error) {
	u, err := rt.requireUser()
	if err != nil {
		return OpResult{}, err
	}
	if msg := PasswordPolicyError(u.Username, input.NewPassword); msg != "" {
		return opErr(msg), nil
	}
	hash, saltHex, err := rt.store.GetUserCredentials(u.ID)
	if err != nil {
		return OpResult{}, err
	}
	oldSalt, err := hex.DecodeString(saltHex)
	if err != nil {
		return OpResult{}, errors.New("账户凭据损坏")
	}
	curHash, err := PasswordHash(input.CurrentPassword, oldSalt)
	if err != nil {
		return OpResult{}, err
	}
	if !CtEqHex(curHash, hash) {
		return opErr("当前密码不正确。"), nil
	}
	salt := RandomBytes(16)
	newHash, err := PasswordHash(input.NewPassword, salt)
	if err != nil {
		return OpResult{}, err
	}
	if err := rt.store.UpdateUserPassword(u.ID, newHash, hex.EncodeToString(salt)); err != nil {
		return OpResult{}, err
	}
	a := ReadAccess(rt.paths.Access)
	for i := range a.Users {
		if a.Users[i].ID == u.ID {
			ver, err := Verifier(input.NewPassword, salt)
			if err != nil {
				return OpResult{}, err
			}
			wrapped, err := WrapKey(rt.dbKey, input.NewPassword, salt)
			if err != nil {
				return OpResult{}, err
			}
			a.Users[i].Salt = hex.EncodeToString(salt)
			a.Users[i].Verifier = ver
			a.Users[i].WrappedKey = wrapped
		}
	}
	if err := WriteAccess(rt.paths.Access, &a); err != nil {
		return OpResult{}, err
	}
	if err := rt.audit("修改密码", "用户", u.ID, "成功", ""); err != nil {
		return OpResult{}, err
	}
	return opOK(nil), nil
}

// Paths exposes the resolved paths for platform actions (open folder).
func (rt *Runtime) Paths() *Paths {
	return rt.paths
}

// RequireUserForPlatform lets the bridge enforce login for open actions.
func (rt *Runtime) RequireUser() error {
	_, err := rt.requireUser()
	return err
}

// ----- recovery keys & emergency access (V3.45.0) -----

type RecoverInput struct {
	Username    string `json:"username"`
	Code        string `json:"code"`
	NewPassword string `json:"newPassword"`
}

type RecoveryGenerateInput struct {
	CurrentPassword string `json:"currentPassword"`
}

// StartupRecover is the emergency access path: a valid recovery code
// unwraps the database key and forces a password reset. The used code
// is burned — a fresh code is generated and returned exactly once.
func (rt *Runtime) StartupRecover(input RecoverInput) (OpResult, error) {
	p, err := rt.ensurePaths()
	if err != nil {
		return OpResult{}, err
	}
	guard := rt.loadGuard()
	gkey := "rc:" + input.Username
	if msg, locked := guardLockedMessage(guard[gkey]); locked {
		return opErr(msg), nil
	}
	fail := func() (OpResult, error) {
		guardFail(guard, gkey)
		rt.saveGuard(guard)
		return opErr("恢复密钥不正确或尚未设置。"), nil
	}
	a := ReadAccess(p.Access)
	var au *AccessUser
	for i := range a.Users {
		if a.Users[i].Username == input.Username && a.Users[i].Active {
			au = &a.Users[i]
			break
		}
	}
	if au == nil || au.Recovery == nil {
		return fail()
	}
	if !VerifyRecoveryCode(au.Recovery, input.Code) {
		return fail()
	}
	if msg := PasswordPolicyError(input.Username, input.NewPassword); msg != "" {
		return opErr(msg), nil
	}
	key, err := UnwrapWithRecoveryCode(au.Recovery, input.Code)
	if err != nil {
		return fail()
	}
	// Rotate the password credential and burn the used recovery code.
	salt := RandomBytes(16)
	hash, err := PasswordHash(input.NewPassword, salt)
	if err != nil {
		return OpResult{}, err
	}
	ver, err := Verifier(input.NewPassword, salt)
	if err != nil {
		return OpResult{}, err
	}
	wrapped, err := WrapKey(key, input.NewPassword, salt)
	if err != nil {
		return OpResult{}, err
	}
	newCode := GenerateRecoveryCode()
	newSlot, err := NewRecoverySlot(key, newCode)
	if err != nil {
		return OpResult{}, err
	}
	au.Salt = hex.EncodeToString(salt)
	au.Verifier = ver
	au.WrappedKey = wrapped
	au.Recovery = newSlot
	if err := WriteAccess(p.Access, &a); err != nil {
		return OpResult{}, err
	}
	migrated := rt.migrateLegacyIfNeeded(p)
	store, err := OpenStore(p.DB, key)
	if err != nil {
		return OpResult{}, err
	}
	if migrated {
		rt.seedUsersFromAccess(store, &a)
	}
	if err := store.UpdateUserPassword(au.ID, hash, hex.EncodeToString(salt)); err != nil {
		store.Close()
		return OpResult{}, err
	}
	row, err := store.GetUserByID(au.ID)
	if err != nil || row == nil || !row.Active {
		store.Close()
		return opErr("账户验证失败。"), nil
	}
	user := &UserSession{ID: row.ID, Username: row.Username, DisplayName: row.DisplayName, Role: row.Role}
	rt.store, rt.dbKey, rt.user = store, key, user
	delete(guard, gkey)
	delete(guard, input.Username)
	rt.saveGuard(guard)
	if err := rt.audit("使用恢复密钥重置密码", "用户", user.ID, "成功", "旧恢复密钥已作废，已生成新恢复密钥"); err != nil {
		return OpResult{}, err
	}
	res := opOK(user)
	res.RecoveryCode = newCode
	return res, nil
}

// RecoveryStatus reports whether the signed-in user has a recovery
// key on file (the code itself is never readable again).
func (rt *Runtime) RecoveryStatus() (bool, error) {
	u, err := rt.requireUser()
	if err != nil {
		return false, err
	}
	a := ReadAccess(rt.paths.Access)
	for i := range a.Users {
		if a.Users[i].ID == u.ID {
			return a.Users[i].Recovery != nil, nil
		}
	}
	return false, nil
}

// RecoveryGenerate replaces the signed-in user's recovery key after
// re-confirming their password, returning the new code exactly once.
func (rt *Runtime) RecoveryGenerate(input RecoveryGenerateInput) (string, error) {
	u, err := rt.requireUser()
	if err != nil {
		return "", err
	}
	a := ReadAccess(rt.paths.Access)
	for i := range a.Users {
		if a.Users[i].ID != u.ID {
			continue
		}
		salt, err := hex.DecodeString(a.Users[i].Salt)
		if err != nil {
			return "", errors.New("访问凭据损坏")
		}
		ver, err := Verifier(input.CurrentPassword, salt)
		if err != nil {
			return "", err
		}
		if !CtEqHex(ver, a.Users[i].Verifier) {
			return "", errors.New("当前密码不正确。")
		}
		code := GenerateRecoveryCode()
		slot, err := NewRecoverySlot(rt.dbKey, code)
		if err != nil {
			return "", err
		}
		a.Users[i].Recovery = slot
		if err := WriteAccess(rt.paths.Access, &a); err != nil {
			return "", err
		}
		if err := rt.audit("生成恢复密钥", "用户", u.ID, "成功", "旧恢复密钥已作废"); err != nil {
			return "", err
		}
		return code, nil
	}
	return "", errors.New("账户不存在。")
}

// ----- secure erase & sealed exports (V3.45.0) -----

// SecureVacuum purges deleted content from the database file.
func (rt *Runtime) SecureVacuum() (bool, error) {
	if _, err := rt.requireUser(); err != nil {
		return false, err
	}
	if err := rt.store.SecureVacuum(); err != nil {
		return false, err
	}
	if err := rt.audit("安全擦除空闲空间", "安全", "", "成功", ""); err != nil {
		return false, err
	}
	return true, nil
}

// SealExportForUser seals an export payload under a user-chosen
// password (see SealExport for the format).
func (rt *Runtime) SealExportForUser(plaintext, password string) (string, error) {
	if _, err := rt.requireUser(); err != nil {
		return "", err
	}
	return SealExport(plaintext, password)
}

// OpenSealedExportForUser opens a sealed export payload.
func (rt *Runtime) OpenSealedExportForUser(sealed, password string) (string, error) {
	if _, err := rt.requireUser(); err != nil {
		return "", err
	}
	return OpenSealedExport(sealed, password)
}
