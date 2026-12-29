package bridge

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"
)

func copyFileBytes(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

// updateApply (Windows): stage the verified download beside the running
// exe as pn-updater.exe and launch it in helper mode; it waits for this
// process to exit, swaps the exe (keeping a .pnbak), and relaunches.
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
	helper := filepath.Join(filepath.Dir(exe), "pn-updater.exe")
	if err := copyFileBytes(src, helper); err != nil {
		return "", err
	}
	cmd := exec.Command(helper, "--pn-apply-update", exe, strconv.Itoa(os.Getpid()))
	if err := cmd.Start(); err != nil {
		return "", err
	}
	go func() {
		time.Sleep(600 * time.Millisecond)
		b.Platform.RequestQuit()
	}()
	return marshalResult(map[string]any{"ok": true}, nil)
}
