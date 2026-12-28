package bridge

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"therapistworkstation/internal/core"
)

// V3.41 data-folder rename: a workspace created under the legacy
// identifier (us.mindx.therapistworkstation) is copied to the new
// identifier (mindx.practicenotes) on ResolvePaths, and the migrated
// copy unlocks with the same password — proving the crypto is
// path-independent (accessDomain / module name untouched).
func TestDataFolderMigrationCopiesAndUnlocks(t *testing.T) {
	xdg := t.TempDir()
	t.Setenv("XDG_DATA_HOME", xdg)
	oldBase := filepath.Join(xdg, "us.mindx.therapistworkstation")
	newBase := filepath.Join(xdg, "mindx.practicenotes")

	b, _ := newTestBridge(t, oldBase)
	r := call(t, b, "startup_setup", `{"input":{"username":"admin","displayName":"","password":"long-password-1"}}`)
	if r["ok"] != true {
		t.Fatalf("setup: %v", r)
	}
	state := `{"json":"{\"clients\":[{\"id\":\"c-mig\",\"name\":\"迁移来访者（虚构）\",\"status\":\"进行中\"}],\"sessions\":[],\"events\":[],\"settings\":{}}"}` 
	out, err := b.Dispatch("db_set_state", state)
	if err != nil || out != "true" {
		t.Fatalf("set state: %v %q", err, out)
	}
	call(t, b, "auth_lock", "{}")

	p, err := core.ResolvePaths()
	if err != nil {
		t.Fatal(err)
	}
	if p.Base != newBase {
		t.Fatalf("expected migrated base %s, got %s", newBase, p.Base)
	}
	if _, err := os.Stat(filepath.Join(oldBase, "Data", "access.json")); err != nil {
		t.Fatalf("legacy folder must be left in place as a safety copy: %v", err)
	}
	if _, err := os.Stat(filepath.Join(oldBase, "Data", "workspace.db")); err != nil {
		t.Fatalf("legacy workspace.db must be left in place: %v", err)
	}

	b2, _ := newTestBridge(t, p.Base)
	r = call(t, b2, "startup_login", `{"input":{"username":"admin","password":"long-password-1"}}`)
	if r["ok"] != true {
		t.Fatalf("login on migrated workspace: %v", r)
	}
	out, err = b2.Dispatch("db_get_state", "")
	if err != nil || !strings.Contains(out, "c-mig") {
		t.Fatalf("record not read back from migrated workspace: %v %q", err, out)
	}
}

// When both folders hold data, the new folder wins and nothing is merged
// or overwritten.
func TestDataFolderMigrationBothExistUsesNew(t *testing.T) {
	xdg := t.TempDir()
	t.Setenv("XDG_DATA_HOME", xdg)
	oldBase := filepath.Join(xdg, "us.mindx.therapistworkstation")
	newBase := filepath.Join(xdg, "mindx.practicenotes")
	if err := os.MkdirAll(filepath.Join(oldBase, "Data"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(oldBase, "Data", "access.json"), []byte("old-access"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(newBase, "Data"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(newBase, "Data", "access.json"), []byte("new-access"), 0o600); err != nil {
		t.Fatal(err)
	}
	p, err := core.ResolvePaths()
	if err != nil {
		t.Fatal(err)
	}
	if p.Base != newBase {
		t.Fatalf("expected new base %s, got %s", newBase, p.Base)
	}
	got, err := os.ReadFile(filepath.Join(newBase, "Data", "access.json"))
	if err != nil || string(got) != "new-access" {
		t.Fatalf("new folder access.json must be untouched, got %q (%v)", got, err)
	}
}

// A failed copy falls back to the legacy folder for this run instead of
// stranding the user with an empty workspace.
func TestDataFolderMigrationCopyFailureFallsBack(t *testing.T) {
	xdg := t.TempDir()
	t.Setenv("XDG_DATA_HOME", xdg)
	oldBase := filepath.Join(xdg, "us.mindx.therapistworkstation")
	newBase := filepath.Join(xdg, "mindx.practicenotes")
	if err := os.MkdirAll(filepath.Join(oldBase, "Data"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(oldBase, "Data", "access.json"), []byte("old-access"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Block the destination: a regular file where the new folder would go.
	if err := os.WriteFile(newBase, []byte("block"), 0o644); err != nil {
		t.Fatal(err)
	}
	p, err := core.ResolvePaths()
	if err != nil {
		t.Fatal(err)
	}
	if p.Base != oldBase {
		t.Fatalf("expected fallback to legacy base %s, got %s", oldBase, p.Base)
	}
}
