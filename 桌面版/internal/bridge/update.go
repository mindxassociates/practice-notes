package bridge

// One-click update (V3.44.0): strictly user-initiated. Nothing in this
// file runs unless the frontend sends an update_* command, which only
// happens when the user clicks in the Settings "Software Update" card.
// The check reads the public GitHub Releases feed for this repository;
// the download fetches the release asset, verifies its size, its SHA-256
// (when the feed provides a digest) and the absence of the Wails
// no-build-tags stub marker, and only then may apply replace the exe.

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// stubMarker identifies a Wails binary built without the production tag:
// such a binary only shows a build-tags dialog and can never run the app.
// An update package containing it must never be applied. The marker is the
// stub dialog's full sentence, assembled at runtime from fragments: kept
// as a single literal it would be compiled into every legitimate build,
// and the updater would reject every real update package — including its
// own next release (root-caused 2026-12-30: a V3.44.1 client refused the
// genuine V3.45.0 package as an "incomplete build").
var stubMarker = []byte(strings.Join([]string{
	"Wails applications will not",
	"build without the correct",
	"build tags",
}, " "))

// minUpdatePackageSize is a second, independent stub discriminator: the
// no-tags stub binary is ~9.9 MB while a real build is ~17.6 MB.
const minUpdatePackageSize = 12_000_000

// verifyUpdatePackage checks a downloaded update package before it may be
// applied: plausible size, no stub marker, and a SHA-256 match when the
// release feed provided a digest.
func verifyUpdatePackage(data []byte, digest string) error {
	if len(data) < minUpdatePackageSize {
		return errors.New("update package failed verification (incomplete build)")
	}
	if bytes.Contains(data, stubMarker) {
		return errors.New("update package failed verification (incomplete build)")
	}
	if strings.HasPrefix(digest, "sha256:") {
		sum := sha256.Sum256(data)
		if !strings.EqualFold(hex.EncodeToString(sum[:]), strings.TrimPrefix(digest, "sha256:")) {
			return errors.New("update package failed verification (checksum mismatch)")
		}
	}
	return nil
}

type updateState struct {
	mu         sync.Mutex
	phase      string // idle | available | downloading | verifying | ready | error
	latest     string
	assetName  string
	assetURL   string
	assetSize  int64
	digest     string
	downloaded int64
	filePath   string
	errMsg     string
}

var upd updateState

func (s *updateState) snapshot() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	return map[string]any{
		"phase":      s.phase,
		"latest":     s.latest,
		"assetName":  s.assetName,
		"size":       s.assetSize,
		"downloaded": s.downloaded,
		"error":      s.errMsg,
	}
}

func parseVersion(v string) []int {
	v = strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(v, "v"), "V"))
	parts := strings.Split(v, ".")
	out := make([]int, 0, len(parts))
	for _, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil {
			return out
		}
		out = append(out, n)
	}
	return out
}

// versionNewer reports whether latest is strictly newer than current.
func versionNewer(latest, current string) bool {
	a, b := parseVersion(latest), parseVersion(current)
	for i := 0; i < len(a) || i < len(b); i++ {
		var x, y int
		if i < len(a) {
			x = a[i]
		}
		if i < len(b) {
			y = b[i]
		}
		if x != y {
			return x > y
		}
	}
	return false
}

const updateLatestURL = "https://github.com/mindxassociates/practice-notes/releases/latest"
const updateDownloadBase = "https://github.com/mindxassociates/practice-notes/releases/download/"

// assetNameFor returns the deterministic release asset name for a
// version on this platform (the release process publishes exactly
// these names, plus a SHA256SUMS.txt).
func assetNameFor(version string) (string, error) {
	return assetNameForOS(runtime.GOOS, version)
}

func assetNameForOS(goos, version string) (string, error) {
	switch goos {
	case "windows":
		return "PracticeNotes-V" + version + "-Windows.exe", nil
	case "darwin":
		return "PracticeNotes-V" + version + "-macOS.zip", nil
	}
	return "", errors.New("one-click update is not supported on this platform")
}

// updateCheck resolves the latest release WITHOUT the GitHub API (its
// unauthenticated rate limit is too small for end-user machines):
// /releases/latest redirects to the tag page, asset URLs follow the
// naming convention, the size comes from a HEAD request, and the
// SHA-256 from the release's SHA256SUMS.txt when one is published.
func (b *Bridge) updateCheck() (string, error) {
	noRedirect := &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	req, err := http.NewRequest(http.MethodGet, updateLatestURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "PracticeNotes/"+b.Version)
	resp, err := noRedirect.Do(req)
	if err != nil {
		return "", err
	}
	_ = resp.Body.Close()
	loc := resp.Header.Get("Location")
	if loc == "" {
		return "", fmt.Errorf("update check returned %s without a redirect", resp.Status)
	}
	tag := loc[strings.LastIndex(loc, "/")+1:]
	latest := strings.TrimPrefix(tag, "v")
	upd.mu.Lock()
	upd.phase = "idle"
	upd.errMsg = ""
	upd.latest = latest
	upd.mu.Unlock()
	if !versionNewer(latest, b.Version) {
		res := upd.snapshot()
		res["current"] = b.Version
		res["hasUpdate"] = false
		return marshalResult(res, nil)
	}
	name, err := assetNameFor(latest)
	if err != nil {
		return "", err
	}
	assetURL := updateDownloadBase + tag + "/" + name
	client := &http.Client{Timeout: 30 * time.Second}
	hreq, err := http.NewRequest(http.MethodHead, assetURL, nil)
	if err != nil {
		return "", err
	}
	hreq.Header.Set("User-Agent", "PracticeNotes/"+b.Version)
	hresp, err := client.Do(hreq)
	if err != nil {
		return "", err
	}
	_ = hresp.Body.Close()
	if hresp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("no update package for this platform in release %s", tag)
	}
	size := hresp.ContentLength
	// Optional checksum file: one "<hex>  <name>" line per asset.
	digest := ""
	creq, err := http.NewRequest(http.MethodGet, updateDownloadBase+tag+"/SHA256SUMS.txt", nil)
	if err == nil {
		creq.Header.Set("User-Agent", "PracticeNotes/"+b.Version)
		if cresp, cerr := client.Do(creq); cerr == nil {
			if cresp.StatusCode == http.StatusOK {
				body, _ := io.ReadAll(io.LimitReader(cresp.Body, 1<<20))
				for _, line := range strings.Split(string(body), "\n") {
					fields := strings.Fields(line)
					if len(fields) == 2 && fields[1] == name && len(fields[0]) == 64 {
						digest = "sha256:" + strings.ToLower(fields[0])
					}
				}
			}
			_ = cresp.Body.Close()
		}
	}
	upd.mu.Lock()
	upd.phase = "available"
	upd.assetName = name
	upd.assetURL = assetURL
	upd.assetSize = size
	upd.digest = digest
	upd.mu.Unlock()
	res := upd.snapshot()
	res["current"] = b.Version
	res["hasUpdate"] = true
	return marshalResult(res, nil)
}

type countingWriter struct {
	w io.Writer
	n *int64
}

func (c countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	upd.mu.Lock()
	*c.n += int64(n)
	upd.mu.Unlock()
	return n, err
}

func (b *Bridge) updateDownload() (string, error) {
	upd.mu.Lock()
	if upd.phase == "downloading" || upd.phase == "verifying" {
		upd.mu.Unlock()
		return marshalResult(upd.snapshot(), nil)
	}
	if upd.phase != "available" && upd.phase != "error" {
		upd.mu.Unlock()
		return "", errors.New("check for updates first")
	}
	url, name, size, digest := upd.assetURL, upd.assetName, upd.assetSize, upd.digest
	upd.phase = "downloading"
	upd.downloaded = 0
	upd.errMsg = ""
	upd.mu.Unlock()

	go func() {
		fail := func(err error) {
			upd.mu.Lock()
			upd.phase = "error"
			upd.errMsg = err.Error()
			upd.mu.Unlock()
		}
		dir := filepath.Join(os.TempDir(), "practicenotes-update")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			fail(err)
			return
		}
		path := filepath.Join(dir, name)
		req, err := http.NewRequest(http.MethodGet, url, nil)
		if err != nil {
			fail(err)
			return
		}
		req.Header.Set("User-Agent", "PracticeNotes/"+b.Version)
		client := &http.Client{Timeout: 10 * time.Minute}
		resp, err := client.Do(req)
		if err != nil {
			fail(err)
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			fail(fmt.Errorf("download returned %s", resp.Status))
			return
		}
		f, err := os.Create(path)
		if err != nil {
			fail(err)
			return
		}
		var n int64
		_, copyErr := io.Copy(countingWriter{w: f, n: &n}, resp.Body)
		closeErr := f.Close()
		upd.mu.Lock()
		upd.downloaded = n
		upd.mu.Unlock()
		if copyErr != nil {
			fail(copyErr)
			return
		}
		if closeErr != nil {
			fail(closeErr)
			return
		}
		if size > 0 && n != size {
			fail(fmt.Errorf("download size mismatch: got %d, want %d", n, size))
			return
		}
		upd.mu.Lock()
		upd.phase = "verifying"
		upd.mu.Unlock()
		data, err := os.ReadFile(path)
		if err != nil {
			fail(err)
			return
		}
		if err := verifyUpdatePackage(data, digest); err != nil {
			_ = os.Remove(path)
			fail(err)
			return
		}
		upd.mu.Lock()
		upd.phase = "ready"
		upd.filePath = path
		upd.mu.Unlock()
	}()
	return marshalResult(upd.snapshot(), nil)
}

func (b *Bridge) updateStatus() (string, error) {
	res := upd.snapshot()
	res["current"] = b.Version
	return marshalResult(res, nil)
}

// dispatchUpdate serves the update_* commands without taking the runtime
// lock, so a long download never blocks the app's data path.
func (b *Bridge) dispatchUpdate(cmd string) (string, error) {
	switch cmd {
	case "update_check":
		return b.updateCheck()
	case "update_download":
		return b.updateDownload()
	case "update_status":
		return b.updateStatus()
	case "update_apply":
		return b.updateApply()
	}
	return "", errors.New("unknown update command: " + cmd)
}
