package bridge

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"therapistworkstation/internal/core"
)

type fakePlatform struct {
	openedPaths []string
	openedURLs  []string
}

func (f *fakePlatform) OpenPath(dir string) error {
	f.openedPaths = append(f.openedPaths, dir)
	return nil
}

func (f *fakePlatform) PickFile(title string, pattern string) (string, error) {
	return "", nil
}

func (f *fakePlatform) RequestQuit() {}

func (f *fakePlatform) OpenURL(url string) error {
	f.openedURLs = append(f.openedURLs, url)
	return nil
}

func newTestBridge(t *testing.T, base string) (*Bridge, *core.Paths) {
	t.Helper()
	p, err := core.MakePaths(base)
	if err != nil {
		t.Fatal(err)
	}
	rt := core.NewRuntime()
	rt.PathsOverride = p
	return New(rt, &fakePlatform{}), p
}

func call(t *testing.T, b *Bridge, cmd, args string) map[string]any {
	t.Helper()
	out, err := b.Dispatch(cmd, args)
	if err != nil {
		t.Fatalf("%s: %v", cmd, err)
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(out), &m); err != nil {
		t.Fatalf("%s: bad result %q: %v", cmd, out, err)
	}
	return m
}

func TestFullSessionFlow(t *testing.T) {
	base := t.TempDir()
	b, _ := newTestBridge(t, base)

	st := call(t, b, "startup_status", "{}")
	if st["needsSetup"] != true {
		t.Fatalf("fresh install should need setup: %v", st)
	}
	r := call(t, b, "startup_setup", `{"input":{"username":"admin","displayName":"","password":"long-password-1"}}`)
	if r["ok"] != true {
		t.Fatalf("setup failed: %v", r)
	}
	user := r["user"].(map[string]any)
	if user["role"] != "管理员" || user["displayName"] != "admin" {
		t.Fatalf("setup user: %v", user)
	}
	// Short password is rejected in-band.
	r = call(t, b, "users_create", `{"input":{"username":"bob","displayName":"Bob","role":"咨询师","password":"short"}}`)
	if r["ok"] != false || !strings.Contains(r["error"].(string), "12") {
		t.Fatalf("short password should be rejected: %v", r)
	}
	r = call(t, b, "users_create", `{"input":{"username":"bob","displayName":"Bob","role":"咨询师","password":"long-password-2"}}`)
	if r["ok"] != true {
		t.Fatalf("create user: %v", r)
	}
	out2, err := b.Dispatch("users_list", "{}")
	if err != nil || !strings.Contains(out2, `"bob"`) || !strings.Contains(out2, `"display_name":"Bob"`) {
		t.Fatalf("users list: %v %q", err, out2)
	}

	state := `{"json":"{\"clients\":[{\"id\":\"c1\",\"name\":\"王五（虚构）\",\"status\":\"进行中\"}],\"sessions\":[],\"events\":[],\"settings\":{}}"}`
	out, err := b.Dispatch("db_set_state", state)
	if err != nil || out != "true" {
		t.Fatalf("set state: %v %q", err, out)
	}
	out, err = b.Dispatch("db_get_state", "")
	if err != nil || !strings.Contains(out, "王五（虚构）") {
		t.Fatalf("get state: %v %q", err, out)
	}
	// Billing-era collections must round-trip through the store mapping
	// (bills/statements/credits/measureAssignments were once silently dropped).
	state2 := `{"json":"{\"clients\":[{\"id\":\"c1\",\"name\":\"王五（虚构）\",\"status\":\"进行中\"}],\"sessions\":[],\"events\":[],\"settings\":{},\"bills\":[{\"id\":\"b1\",\"clientId\":\"c1\",\"status\":\"未结清\"}],\"statements\":[{\"id\":\"s1\",\"clientId\":\"c1\"}],\"credits\":[{\"id\":\"cr1\",\"clientId\":\"c1\"}],\"measureAssignments\":[{\"id\":\"ma1\",\"clientId\":\"c1\",\"status\":\"已指派\"}]}"}`
	out, err = b.Dispatch("db_set_state", state2)
	if err != nil || out != "true" {
		t.Fatalf("set state2: %v %q", err, out)
	}
	out, err = b.Dispatch("db_get_state", "")
	if err != nil {
		t.Fatalf("get state2: %v", err)
	}
	for _, marker := range []string{`\"bills\"`, `\"b1\"`, `\"statements\"`, `\"credits\"`, `\"measureAssignments\"`, `\"ma1\"`} {
		if !strings.Contains(out, marker) {
			t.Fatalf("billing collections should survive round-trip, missing %s: %q", marker, out)
		}
	}
	// Guard against wiping: incomplete payloads are refused.
	if _, err := b.Dispatch("db_set_state", `{"json":"{\"clients\":[]}"}`); err == nil || !strings.Contains(err.Error(), "数据不完整") {
		t.Fatalf("incomplete state should be refused: %v", err)
	}
	// External URLs: only http/https may open (sidebar shortcuts are
	// user-defined); other schemes are blocked.
	if _, err := b.Dispatch("open_external", `{"url":"file:///etc/passwd"}`); err == nil || !strings.Contains(err.Error(), "Blocked") {
		t.Fatalf("non-http(s) URL should be blocked: %v", err)
	}
	if _, err := b.Dispatch("open_external", `{"url":"https://example.com/"}`); err != nil {
		t.Fatalf("https URL should open: %v", err)
	}
	if _, err := b.Dispatch("open_external", `{"url":"https://mindx.us/zh/"}`); err != nil {
		t.Fatalf("allowlisted URL: %v", err)
	}
	// Lock, then data commands refuse.
	call(t, b, "auth_lock", "{}")
	if _, err := b.Dispatch("db_get_state", ""); err == nil || !strings.Contains(err.Error(), "工作台已锁定") {
		t.Fatalf("locked workspace should refuse: %v", err)
	}
	// Wrong passwords: 5 failures lock the account for the next attempt.
	for i := 0; i < 5; i++ {
		r = call(t, b, "startup_login", `{"input":{"username":"admin","password":"wrong-password"}}`)
		if r["ok"] != false || !strings.Contains(r["error"].(string), "不正确") {
			t.Fatalf("wrong password %d: %v", i, r)
		}
	}
	r = call(t, b, "startup_login", `{"input":{"username":"admin","password":"long-password-1"}}`)
	if r["ok"] != false || !strings.Contains(r["error"].(string), "分钟后再试") {
		t.Fatalf("locked account should throttle: %v", r)
	}
	// Second user can still log in (throttle is per username).
	r = call(t, b, "startup_login", `{"input":{"username":"bob","password":"long-password-2"}}`)
	if r["ok"] != true {
		t.Fatalf("bob login: %v", r)
	}
	info := call(t, b, "db_info", "{}")
	if info["encrypted"] != true || info["integrity"] != "ok" {
		t.Fatalf("db info: %v", info)
	}
	bk := call(t, b, "db_backup", "{}")
	if bk["ok"] != true || bk["verified"] != true {
		t.Fatalf("backup: %v", bk)
	}
	av := call(t, b, "audit_verify", "{}")
	if av["ok"] != true {
		t.Fatalf("audit verify: %v", av)
	}
}

// A database file written by the previous (SQLCipher) build is detected
// at login, renamed aside untouched, and replaced with a fresh store —
// while the account and password from the existing access.json keep
// working.
func TestLegacyMigration(t *testing.T) {
	base := t.TempDir()
	b, p := newTestBridge(t, base)
	r := call(t, b, "startup_setup", `{"input":{"username":"admin","displayName":"","password":"long-password-1"}}`)
	if r["ok"] != true {
		t.Fatalf("setup: %v", r)
	}
	call(t, b, "auth_lock", "{}")

	// Simulate the legacy encrypted database: random bytes, no header.
	garbage := core.RandomBytes(4096)
	if err := os.WriteFile(p.DB, garbage, 0o644); err != nil {
		t.Fatal(err)
	}
	b2, _ := newTestBridge(t, base)
	st := call(t, b2, "startup_status", "{}")
	if st["needsSetup"] != false {
		t.Fatalf("existing accounts should skip setup: %v", st)
	}
	r = call(t, b2, "startup_login", `{"input":{"username":"admin","password":"long-password-1"}}`)
	if r["ok"] != true {
		t.Fatalf("login against legacy db: %v", r)
	}
	matches, _ := filepath.Glob(filepath.Join(p.Data, "workspace-legacy-sqlcipher-*.db"))
	if len(matches) != 1 {
		t.Fatalf("legacy file should be preserved aside: %v", matches)
	}
	preserved, _ := os.ReadFile(matches[0])
	if string(preserved) != string(garbage) {
		t.Fatalf("legacy file content changed")
	}
	out, err := b2.Dispatch("db_get_state", "")
	if err != nil {
		t.Fatalf("get state: %v", err)
	}
	var stateStr string
	if err := json.Unmarshal([]byte(out), &stateStr); err != nil {
		t.Fatalf("state should be a JSON string: %v", err)
	}
	var ws map[string]any
	if err := json.Unmarshal([]byte(stateStr), &ws); err != nil {
		t.Fatalf("state payload: %v", err)
	}
	if clients, ok := ws["clients"].([]any); !ok || len(clients) != 0 {
		t.Fatalf("fresh workspace expected: %v", ws["clients"])
	}
	if !core.IsSQLiteFile(p.DB) {
		t.Fatalf("new database should be a SQLite file")
	}
}

// V3.34.2: the dev_*_pref commands are the login screen's only pref
// channel. They must work before any user exists or signs in (the
// db_*_pref commands refuse, because the store is sealed), and a fresh
// Bridge+Runtime over the same data folder — a process restart — must
// read back what a previous run wrote.
func TestDevicePrefsBridgePreLoginAndRestart(t *testing.T) {
	base := t.TempDir()
	b, _ := newTestBridge(t, base)

	// No setup, no login: workspace prefs refuse, device prefs work.
	if _, err := b.Dispatch("db_list_prefs", "{}"); err == nil {
		t.Fatal("db_list_prefs must refuse before login")
	}
	out, err := b.Dispatch("dev_set_pref", `{"key":"uiLang","val":"en"}`)
	if err != nil || out != "true" {
		t.Fatalf("dev_set_pref pre-login: %v %q", err, out)
	}
	if _, err := b.Dispatch("dev_set_pref", `{"key":"rememberedUsername","val":"restart-user"}`); err != nil {
		t.Fatal(err)
	}
	got := call(t, b, "dev_list_prefs", "{}")
	if got["uiLang"] != "en" || got["rememberedUsername"] != "restart-user" {
		t.Fatalf("dev_list_prefs: %v", got)
	}

	// Restart: new Runtime + Bridge, same data folder.
	b2, _ := newTestBridge(t, base)
	got = call(t, b2, "dev_list_prefs", "{}")
	if got["uiLang"] != "en" || got["rememberedUsername"] != "restart-user" {
		t.Fatalf("device prefs lost across restart: %v", got)
	}
	// dev_get_pref returns a bare JSON string (or null), so use Dispatch
	// directly rather than the map-shaped call() helper.
	raw, err := b2.Dispatch("dev_get_pref", `{"key":"uiLang"}`)
	if err != nil || raw != `"en"` {
		t.Fatalf("dev_get_pref after restart: %v %q", err, raw)
	}
	raw, err = b2.Dispatch("dev_get_pref", `{"key":"no-such-key"}`)
	if err != nil || raw != "null" {
		t.Fatalf("dev_get_pref missing key: %v %q", err, raw)
	}
	if _, err := b2.Dispatch("dev_remove_pref", `{"key":"uiLang"}`); err != nil {
		t.Fatal(err)
	}
	raw, err = b2.Dispatch("dev_get_pref", `{"key":"uiLang"}`)
	if err != nil || raw != "null" {
		t.Fatalf("dev_get_pref after remove: %v %q", err, raw)
	}
}
