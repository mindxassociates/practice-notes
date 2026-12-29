package main

// macOS update helper (V3.44.0): the NEW bundle's binary is launched
// with --pn-apply-update-bundle <currentBundle> <pid>. It waits for the
// running app to exit, renames the current bundle to <bundle>.pnbak,
// renames the new bundle into its place, strips the quarantine flag and
// reopens the app. On failure it restores the backup bundle.

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func runUpdateHelperIfRequested(args []string) bool {
	if len(args) == 3 && args[0] == "--pn-apply-update-bundle" {
		applyUpdateDarwin(args[1], args[2])
		return true
	}
	return false
}

func applyUpdateDarwin(currentBundle, pidStr string) {
	if pid, err := strconv.Atoi(pidStr); err == nil && pid > 0 {
		waitForPidExitDarwin(pid, 30*time.Second)
	}
	self, err := os.Executable()
	if err != nil {
		return
	}
	newBundle := filepath.Dir(filepath.Dir(filepath.Dir(self)))
	bak := currentBundle + ".pnbak"
	_ = os.RemoveAll(bak)
	if err := os.Rename(currentBundle, bak); err != nil {
		return
	}
	if err := os.Rename(newBundle, currentBundle); err != nil {
		_ = os.Rename(bak, currentBundle)
		return
	}
	_ = exec.Command("xattr", "-dr", "com.apple.quarantine", currentBundle).Run()
	_ = exec.Command("open", currentBundle).Start()
}

func waitForPidExitDarwin(pid int, timeout time.Duration) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		p, err := os.FindProcess(pid)
		if err != nil {
			return
		}
		if err := p.Signal(syscall.Signal(0)); err != nil {
			return
		}
		time.Sleep(300 * time.Millisecond)
	}
}

func cleanupPostUpdate() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	bundle := filepath.Dir(filepath.Dir(filepath.Dir(exe)))
	if strings.HasSuffix(bundle, ".app") {
		_ = os.RemoveAll(bundle + ".pnbak")
	}
}
