package core

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func vaultTestRuntime(t *testing.T) *Runtime {
	t.Helper()
	p, err := MakePaths(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	rt := NewRuntime()
	rt.PathsOverride = p
	if _, err := rt.StartupSetup(SetupInput{Username: "admin", DisplayName: "管理员", Password: "long-password-1"}); err != nil {
		t.Fatal(err)
	}
	return rt
}

func TestVaultRoundtrip(t *testing.T) {
	rt := vaultTestRuntime(t)
	payload := []byte("hello vault \x00\x01\x02")
	b64 := base64.StdEncoding.EncodeToString(payload)
	n, err := rt.VaultPut(VaultPutInput{ID: "file-1", Data: b64})
	if err != nil {
		t.Fatal(err)
	}
	if n != len(payload) {
		t.Fatalf("size = %d, want %d", n, len(payload))
	}
	// The sealed file on disk must not contain the plaintext.
	p, _ := rt.ensurePaths()
	raw, err := os.ReadFile(filepath.Join(p.Data, "vault", "file-1.vault"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "hello vault") {
		t.Fatal("vault file leaks plaintext")
	}
	got, err := rt.VaultGet(VaultIDInput{ID: "file-1"})
	if err != nil {
		t.Fatal(err)
	}
	if got != b64 {
		t.Fatalf("roundtrip mismatch: %q != %q", got, b64)
	}
	ok, err := rt.VaultDelete(VaultIDInput{ID: "file-1"})
	if err != nil || !ok {
		t.Fatalf("delete: %v %v", ok, err)
	}
	if _, err := rt.VaultGet(VaultIDInput{ID: "file-1"}); err == nil {
		t.Fatal("get after delete should fail")
	}
	// Deleting a missing file is fine.
	if _, err := rt.VaultDelete(VaultIDInput{ID: "file-1"}); err != nil {
		t.Fatal(err)
	}
}

func TestVaultRejectsBadIDsAndLockedAccess(t *testing.T) {
	rt := vaultTestRuntime(t)
	for _, id := range []string{"", "../escape", "a/b", "a b", "a.b"} {
		if _, err := rt.VaultPut(VaultPutInput{ID: id, Data: "aGk="}); err == nil {
			t.Fatalf("id %q should be rejected", id)
		}
	}
	// A fresh runtime with no session must refuse.
	rt2 := NewRuntime()
	rt2.PathsOverride = rt.paths
	if _, err := rt2.VaultPut(VaultPutInput{ID: "x1", Data: "aGk="}); err == nil {
		t.Fatal("locked runtime must refuse vault writes")
	}
	if _, err := rt2.VaultGet(VaultIDInput{ID: "x1"}); err == nil {
		t.Fatal("locked runtime must refuse vault reads")
	}
}
