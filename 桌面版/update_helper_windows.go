package main

// Windows update helper (V3.44.0): the staged pn-updater.exe is this same
// binary launched with --pn-apply-update <targetExe> <pid>. It waits for
// the running app to exit, renames the old exe to <exe>.pnbak, copies
// itself into place, and launches the new exe. On any failure after the
// rename it restores the backup, so the install is never left broken.
// cleanupPostUpdate removes the backup and the helper copy once the new
// version has booted successfully.

import (
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func runUpdateHelperIfRequested(args []string) bool {
	if len(args) == 3 && args[0] == "--pn-apply-update" {
		applyUpdateWindows(args[1], args[2])
		return true
	}
	return false
}

func applyUpdateWindows(target, pidStr string) {
	if pid, err := strconv.Atoi(pidStr); err == nil && pid > 0 {
		waitForPidExitWindows(pid, 30*time.Second)
	}
	bak := target + ".pnbak"
	swapped := false
	for i := 0; i < 60; i++ {
		_ = os.Remove(bak)
		if err := os.Rename(target, bak); err == nil {
			swapped = true
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	if !swapped {
		return
	}
	self, err := os.Executable()
	if err != nil {
		_ = os.Rename(bak, target)
		return
	}
	if err := copyFileMain(self, target); err != nil {
		_ = os.Rename(bak, target)
		return
	}
	cmd := exec.Command(target)
	cmd.Dir = filepath.Dir(target)
	_ = cmd.Start()
}

func copyFileMain(src, dst string) error {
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

func waitForPidExitWindows(pid int, timeout time.Duration) {
	kernel32 := syscall.NewLazyDLL("kernel32.dll")
	openProcess := kernel32.NewProc("OpenProcess")
	waitForSingleObject := kernel32.NewProc("WaitForSingleObject")
	closeHandle := kernel32.NewProc("CloseHandle")
	const processQueryLimitedInformation = 0x1000
	handle, _, _ := openProcess.Call(uintptr(processQueryLimitedInformation), 0, uintptr(pid))
	if handle == 0 {
		return
	}
	defer closeHandle.Call(handle)
	waitForSingleObject.Call(handle, uintptr(timeout/time.Millisecond))
}

func cleanupPostUpdate() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	if strings.EqualFold(filepath.Base(exe), "pn-updater.exe") {
		return
	}
	_ = os.Remove(exe + ".pnbak")
	_ = os.Remove(filepath.Join(filepath.Dir(exe), "pn-updater.exe"))
}
