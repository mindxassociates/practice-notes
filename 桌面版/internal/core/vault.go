package core

import (
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
)

// Internal-files vault (V3.47.0): practice-level files live as separate
// AES-256-GCM-sealed files in a vault directory under the data dir,
// encrypted with the same database key as the workspace itself. Only the
// metadata (name, size, note) travels in the workspace JSON, so large
// files no longer inflate every workspace save. A signed-in session is
// required, exactly like the workspace data path.

const vaultMaxBytes = 100 * 1024 * 1024 // 100 MB per file

func vaultIDOK(id string) bool {
	if id == "" || len(id) > 80 {
		return false
	}
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			continue
		}
		return false
	}
	return true
}

func (rt *Runtime) vaultDir() (string, error) {
	p, err := rt.ensurePaths()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(p.Data, "vault")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	return dir, nil
}

func (rt *Runtime) vaultPath(id string) (string, error) {
	if !vaultIDOK(id) {
		return "", errors.New("invalid vault file id")
	}
	dir, err := rt.vaultDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, id+".vault"), nil
}

type VaultPutInput struct {
	ID   string `json:"id"`
	Data string `json:"data"` // base64 of the raw file bytes
}

type VaultIDInput struct {
	ID string `json:"id"`
}

// VaultPut seals one file's bytes to disk and returns its byte size.
func (rt *Runtime) VaultPut(in VaultPutInput) (int, error) {
	if _, err := rt.requireUser(); err != nil {
		return 0, err
	}
	if rt.dbKey == nil {
		return 0, errors.New("工作台已锁定，请重新登录。")
	}
	raw, err := base64.StdEncoding.DecodeString(in.Data)
	if err != nil {
		return 0, err
	}
	if len(raw) > vaultMaxBytes {
		return 0, errors.New("file exceeds the 100 MB vault limit")
	}
	path, err := rt.vaultPath(in.ID)
	if err != nil {
		return 0, err
	}
	sealed, err := EncryptBlob(rt.dbKey, raw)
	if err != nil {
		return 0, err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(sealed), 0o600); err != nil {
		return 0, err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return 0, err
	}
	return len(raw), nil
}

// VaultGet returns one file's raw bytes, base64-encoded.
func (rt *Runtime) VaultGet(in VaultIDInput) (string, error) {
	if _, err := rt.requireUser(); err != nil {
		return "", err
	}
	if rt.dbKey == nil {
		return "", errors.New("工作台已锁定，请重新登录。")
	}
	path, err := rt.vaultPath(in.ID)
	if err != nil {
		return "", err
	}
	stored, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	raw, err := DecryptBlob(rt.dbKey, string(stored))
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(raw), nil
}

// VaultDelete removes one sealed file; a missing file is not an error.
func (rt *Runtime) VaultDelete(in VaultIDInput) (bool, error) {
	if _, err := rt.requireUser(); err != nil {
		return false, err
	}
	path, err := rt.vaultPath(in.ID)
	if err != nil {
		return false, err
	}
	if err := os.Remove(path); err != nil {
		if os.IsNotExist(err) {
			return true, nil
		}
		return false, err
	}
	return true, nil
}
