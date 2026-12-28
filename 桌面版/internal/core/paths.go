package core

import (
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Data locations:
//   - portable mode: a "portable.mode" marker beside the executable (or
//     beside the .app bundle on macOS) puts Data/ + Backups/ next to it;
//   - otherwise the per-user local data directory for the app identifier.
// V3.41: the per-user folder was renamed from the legacy identifier to
// Identifier. On the first non-portable launch, ResolvePaths copies the
// legacy tree (Data/ + Backups/) to the new folder and verifies the copy;
// the legacy folder is left in place as a safety copy, and any copy or
// verification failure falls back to the legacy folder for that run.

const Identifier = "mindx.practicenotes"

// legacyIdentifier is the pre-V3.41 per-user data folder name, kept only
// as the source of the one-time copy migration in migrateLegacyBase.
const legacyIdentifier = "us.mindx.therapistworkstation"

type Paths struct {
	Base    string
	Data    string
	Backups string
	DB      string
	Access  string
	// DevicePrefs is a small plaintext JSON file holding the few values
	// the login screen needs before any user signs in (UI language,
	// remembered username). See deviceprefs.go.
	DevicePrefs string
}

func portableBase(exe string) (string, bool) {
	exeDir := filepath.Dir(exe)
	if fileExists(filepath.Join(exeDir, "portable.mode")) {
		return exeDir, true
	}
	if filepath.Base(exeDir) == "MacOS" {
		// exe: <folder>/<App>.app/Contents/MacOS/<binary>
		if folder := filepath.Dir(filepath.Dir(filepath.Dir(exeDir))); fileExists(filepath.Join(folder, "portable.mode")) {
			return folder, true
		}
	}
	return "", false
}

func localDataBase() (string, error) {
	return localDataBaseFor(Identifier)
}

func localDataBaseFor(id string) (string, error) {
	switch runtime.GOOS {
	case "windows":
		base := os.Getenv("LOCALAPPDATA")
		if base == "" {
			cfg, err := os.UserConfigDir()
			if err != nil {
				return "", err
			}
			base = cfg
		}
		return filepath.Join(base, id), nil
	case "darwin":
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, "Library", "Application Support", id), nil
	default:
		base := os.Getenv("XDG_DATA_HOME")
		if base == "" {
			home, err := os.UserHomeDir()
			if err != nil {
				return "", err
			}
			base = filepath.Join(home, ".local", "share")
		}
		return filepath.Join(base, id), nil
	}
}

// migrateLegacyBase performs the one-time copy migration from the legacy
// data folder to the new one and returns the base directory to use.
// Rules: if the new folder already has an access.json it wins (never
// merge); if the legacy folder has no access.json there is nothing to
// migrate; otherwise the whole legacy tree is COPIED (never moved or
// deleted) and the copied workspace.db / access.json sizes are verified
// against the originals. Any copy or verification error removes the
// partial copy, logs the failure, and falls back to the legacy folder
// for this run so the user is never stranded with an empty workspace.
func migrateLegacyBase(newBase string) string {
	if fileExists(filepath.Join(newBase, "Data", "access.json")) {
		return newBase
	}
	oldBase, err := localDataBaseFor(legacyIdentifier)
	if err != nil || oldBase == newBase {
		return newBase
	}
	if !fileExists(filepath.Join(oldBase, "Data", "access.json")) {
		return newBase
	}
	if err := copyTree(oldBase, newBase); err != nil {
		log.Printf("practice-notes: legacy data migration copy failed (%v); using legacy folder %s for this run", err, oldBase)
		_ = os.RemoveAll(newBase)
		return oldBase
	}
	for _, rel := range []string{filepath.Join("Data", "workspace.db"), filepath.Join("Data", "access.json")} {
		if FileSize(filepath.Join(newBase, rel)) != FileSize(filepath.Join(oldBase, rel)) {
			log.Printf("practice-notes: legacy data migration verification failed for %s; using legacy folder %s for this run", rel, oldBase)
			_ = os.RemoveAll(newBase)
			return oldBase
		}
	}
	log.Printf("practice-notes: migrated data folder from %s to %s (legacy folder kept as a safety copy)", oldBase, newBase)
	return newBase
}

// copyTree copies the full directory tree rooted at src into dst.
func copyTree(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		return os.WriteFile(target, data, 0o600)
	})
}

// MakePaths creates the Data/Backups layout under a base directory.
func MakePaths(base string) (*Paths, error) {
	return makePaths(base)
}

func makePaths(base string) (*Paths, error) {
	p := &Paths{
		Base:    base,
		Data:    filepath.Join(base, "Data"),
		Backups: filepath.Join(base, "Backups"),
	}
	p.DB = filepath.Join(p.Data, "workspace.db")
	p.Access = filepath.Join(p.Data, "access.json")
	p.DevicePrefs = filepath.Join(p.Data, "device-prefs.json")
	if err := os.MkdirAll(p.Data, 0o755); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(p.Backups, 0o755); err != nil {
		return nil, err
	}
	return p, nil
}

// ResolvePaths applies the portable-mode rules, falling back to the
// standard per-user location when a portable location is not writable.
func ResolvePaths() (*Paths, error) {
	exe, err := os.Executable()
	if err == nil {
		if base, ok := portableBase(exe); ok {
			if p, err := makePaths(base); err == nil {
				return p, nil
			}
		} else if strings.TrimSpace(os.Getenv("THERAPIST_WORKSTATION_PORTABLE")) == "1" {
			if p, err := makePaths(filepath.Dir(exe)); err == nil {
				return p, nil
			}
		}
	}
	base, err := localDataBase()
	if err != nil {
		return nil, err
	}
	base = migrateLegacyBase(base)
	return makePaths(base)
}

func (p *Paths) PortableMode() bool {
	return fileExists(filepath.Join(p.Base, "portable.mode"))
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// IsSQLiteFile reports whether the file starts with the plain SQLite
// header. A database written by the previous (SQLCipher) build does not,
// which is how the legacy migration detects it.
func IsSQLiteFile(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	buf := make([]byte, 16)
	if _, err := f.Read(buf); err != nil {
		return false
	}
	return string(buf) == "SQLite format 3\x00"
}

func FileSize(path string) int64 {
	if fi, err := os.Stat(path); err == nil {
		return fi.Size()
	}
	return 0
}
