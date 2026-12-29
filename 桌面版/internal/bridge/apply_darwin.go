package bridge

import (
	"archive/zip"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// updateApply (macOS): extract the verified .app zip and launch the NEW
// bundle's binary in helper mode; it waits for this process to exit,
// swaps the bundles (keeping a .pnbak), strips quarantine, and reopens.
func (b *Bridge) updateApply() (string, error) {
	upd.mu.Lock()
	if upd.phase != "ready" {
		upd.mu.Unlock()
		return "", errors.New("no verified update is ready")
	}
	src := upd.filePath
	upd.mu.Unlock()
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	currentBundle := filepath.Dir(filepath.Dir(filepath.Dir(exe)))
	if !strings.HasSuffix(currentBundle, ".app") {
		return "", errors.New("cannot locate the current app bundle")
	}
	extractDir := filepath.Join(os.TempDir(), "practicenotes-update", "extract")
	_ = os.RemoveAll(extractDir)
	if err := os.MkdirAll(extractDir, 0o755); err != nil {
		return "", err
	}
	if err := unzipInto(src, extractDir); err != nil {
		return "", err
	}
	newBundle, err := findAppBundle(extractDir)
	if err != nil {
		return "", err
	}
	bin, err := bundleBinary(newBundle)
	if err != nil {
		return "", err
	}
	_ = os.Chmod(bin, 0o755)
	cmd := exec.Command(bin, "--pn-apply-update-bundle", currentBundle, strconv.Itoa(os.Getpid()))
	if err := cmd.Start(); err != nil {
		return "", err
	}
	go func() {
		time.Sleep(600 * time.Millisecond)
		b.Platform.RequestQuit()
	}()
	return marshalResult(map[string]any{"ok": true}, nil)
}

func unzipInto(zipPath, dest string) error {
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		return err
	}
	defer r.Close()
	for _, f := range r.File {
		target := filepath.Join(dest, f.Name)
		if !strings.HasPrefix(target, filepath.Clean(dest)+string(os.PathSeparator)) {
			return errors.New("unsafe path in update package")
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, f.Mode())
		if err != nil {
			_ = rc.Close()
			return err
		}
		_, err = io.Copy(out, rc)
		_ = rc.Close()
		if cerr := out.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func findAppBundle(dir string) (string, error) {
	var found string
	err := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && strings.HasSuffix(path, ".app") {
			found = path
			return filepath.SkipAll
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	if found == "" {
		return "", errors.New("no app bundle in the update package")
	}
	return found, nil
}

func bundleBinary(bundle string) (string, error) {
	macOSDir := filepath.Join(bundle, "Contents", "MacOS")
	entries, err := os.ReadDir(macOSDir)
	if err != nil {
		return "", err
	}
	for _, e := range entries {
		if !e.IsDir() {
			return filepath.Join(macOSDir, e.Name()), nil
		}
	}
	return "", errors.New("app bundle has no executable")
}
