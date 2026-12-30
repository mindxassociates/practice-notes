package core

import (
	"strings"
	"testing"
)

// V3.45.0: password policy, recovery keys, sealed exports, persistent
// progressive login throttling.

func TestPasswordPolicy450(t *testing.T) {
	if got := PasswordPolicyError("admin", "short"); got == "" {
		t.Fatal("short password must be rejected")
	}
	if got := PasswordPolicyError("admin", "admin"); got == "" {
		t.Fatal("username-length password must be rejected")
	}
	if got := PasswordPolicyError("someuser99", "SomeUser99"); got == "" {
		t.Fatal("password equal to username must be rejected")
	}
	if got := PasswordPolicyError("admin", "password1234"); got == "" {
		t.Fatal("common password must be rejected")
	}
	if got := PasswordPolicyError("admin", "correct-horse-9"); got != "" {
		t.Fatalf("a 15-char passphrase must pass: %s", got)
	}
	if got := PasswordPolicyError("admin", "这是一个足够长的中文口令"); got != "" {
		t.Fatalf("a long Chinese passphrase must pass: %s", got)
	}
}

func TestRecoverySlotRoundTrip450(t *testing.T) {
	key := RandomBytes(32)
	code := GenerateRecoveryCode()
	if len(NormalizeRecoveryCode(code)) != 32 {
		t.Fatalf("recovery code should normalize to 32 chars, got %q", code)
	}
	slot, err := NewRecoverySlot(key, code)
	if err != nil {
		t.Fatal(err)
	}
	if !VerifyRecoveryCode(slot, code) {
		t.Fatal("the issued code must verify")
	}
	if !VerifyRecoveryCode(slot, strings.ToLower(strings.ReplaceAll(code, "-", " "))) {
		t.Fatal("code entry must be forgiving about case and separators")
	}
	if VerifyRecoveryCode(slot, GenerateRecoveryCode()) {
		t.Fatal("a different code must not verify")
	}
	got, err := UnwrapWithRecoveryCode(slot, code)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 32 || got[0] != key[0] || got[31] != key[31] {
		t.Fatal("unwrapped key mismatch")
	}
}

func TestSealedExport450(t *testing.T) {
	sealed, err := SealExport(`{"clients":[]}`, "export-pass-99")
	if err != nil {
		t.Fatal(err)
	}
	if !IsSealedExport(sealed) || !strings.HasPrefix(sealed, "PNENC1:") {
		t.Fatalf("sealed export must carry the PNENC1 marker: %.20s", sealed)
	}
	plain, err := OpenSealedExport(sealed, "export-pass-99")
	if err != nil || plain != `{"clients":[]}` {
		t.Fatalf("round trip failed: %q %v", plain, err)
	}
	if _, err := OpenSealedExport(sealed, "export-pass-00"); err == nil {
		t.Fatal("wrong password must fail")
	}
	if _, err := SealExport(`{}`, "short"); err == nil {
		t.Fatal("short export password must fail")
	}
	if _, err := OpenSealedExport(`{"clients":[]}`, "export-pass-99"); err == nil {
		t.Fatal("unsealed payload must fail")
	}
}

func setupRuntime450(t *testing.T) (*Runtime, *Paths, string) {
	t.Helper()
	base := t.TempDir()
	p, err := MakePaths(base)
	if err != nil {
		t.Fatal(err)
	}
	rt := NewRuntime()
	rt.PathsOverride = p
	res, err := rt.StartupSetup(SetupInput{Username: "admin", DisplayName: "管理员", Password: "long-password-1"})
	if err != nil {
		t.Fatal(err)
	}
	if !res.OK || res.RecoveryCode == "" {
		t.Fatalf("setup must return a recovery code exactly once: %+v", res)
	}
	return rt, p, res.RecoveryCode
}

func TestRecoveryResetFlow450(t *testing.T) {
	rt, p, code := setupRuntime450(t)
	if _, err := rt.AuthLock(); err != nil {
		t.Fatal(err)
	}
	// Wrong code is refused.
	bad, err := rt.StartupRecover(RecoverInput{Username: "admin", Code: GenerateRecoveryCode(), NewPassword: "brand-new-pass-2"})
	if err != nil {
		t.Fatal(err)
	}
	if bad.OK {
		t.Fatal("a wrong recovery code must not reset the password")
	}
	// The real code resets the password and issues a fresh code.
	res, err := rt.StartupRecover(RecoverInput{Username: "admin", Code: code, NewPassword: "brand-new-pass-2"})
	if err != nil {
		t.Fatal(err)
	}
	if !res.OK || res.RecoveryCode == "" || res.RecoveryCode == code {
		t.Fatalf("recovery must log in and rotate the code: %+v", res)
	}
	if _, err := rt.AuthLock(); err != nil {
		t.Fatal(err)
	}
	// The burned code no longer works; the new password does.
	again, err := rt.StartupRecover(RecoverInput{Username: "admin", Code: code, NewPassword: "brand-new-pass-3"})
	if err != nil {
		t.Fatal(err)
	}
	if again.OK {
		t.Fatal("a used recovery code must be burned")
	}
	rt2 := NewRuntime()
	rt2.PathsOverride = p
	login, err := rt2.StartupLogin(LoginInput{Username: "admin", Password: "brand-new-pass-2"})
	if err != nil {
		t.Fatal(err)
	}
	if !login.OK {
		t.Fatalf("login with the reset password failed: %+v", login)
	}
}

func TestLoginGuardPersistsAndProgresses450(t *testing.T) {
	rt, p, _ := setupRuntime450(t)
	if _, err := rt.AuthLock(); err != nil {
		t.Fatal(err)
	}
	// Five failures lock the account…
	for i := 0; i < 5; i++ {
		res, err := rt.StartupLogin(LoginInput{Username: "admin", Password: "wrong-password-x"})
		if err != nil {
			t.Fatal(err)
		}
		if res.OK {
			t.Fatal("wrong password must not log in")
		}
	}
	locked, err := rt.StartupLogin(LoginInput{Username: "admin", Password: "long-password-1"})
	if err != nil {
		t.Fatal(err)
	}
	if locked.OK || locked.Error == nil || !strings.Contains(*locked.Error, "分钟") {
		t.Fatalf("after 5 failures even the right password must wait out the lock: %+v", locked)
	}
	// …and the lock survives a restart (fresh Runtime, same files).
	rt2 := NewRuntime()
	rt2.PathsOverride = p
	locked2, err := rt2.StartupLogin(LoginInput{Username: "admin", Password: "long-password-1"})
	if err != nil {
		t.Fatal(err)
	}
	if locked2.OK {
		t.Fatal("the lockout must persist across restarts")
	}
	// The guard records the accumulated failure total.
	g := rt2.loadGuard()
	if g["admin"].FailTotal < 5 {
		t.Fatalf("failure total should be recorded: %+v", g["admin"])
	}
}
