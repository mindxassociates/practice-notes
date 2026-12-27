package core

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// Device-level preferences: a tiny plaintext JSON file in the Data
// folder, separate from the encrypted workspace database.
//
// Why this exists (root-caused in V3.34.2): the workspace store —
// including its `preferences` table — is sealed until a user signs in,
// because the database key is wrapped per user in access.json and the
// Runtime refuses every pref command before login (requireUser). Two
// login-screen features were built on those prefs and therefore could
// never work at cold start:
//   - the UI language: initI18n read pref 'uiLang' from an empty
//     in-memory cache, so the login screen always fell back to the OS
//     language and only healed after sign-in (from db.settings);
//   - "remember username": initRemember3341 hydrated prefs pre-login,
//     the bridge rejected the call, and the fields stayed empty — the
//     values only ever appeared on the in-session lock screen, where
//     the DOM simply retained what the user had typed.
//
// Device prefs are readable and writable with NO user session, so the
// login screen can use them before sign-in. Only non-sensitive,
// device-scoped values belong here (currently: uiLang,
// rememberUsername, rememberedUsername). Never store a password or any
// client data in this file.

// ReadDevicePrefs loads the device prefs file. A missing or corrupt
// file yields an empty map (never an error): the login screen must
// always be able to fall back to defaults.
func ReadDevicePrefs(path string) map[string]string {
	out := map[string]string{}
	raw, err := os.ReadFile(path)
	if err != nil {
		return out
	}
	var m map[string]string
	if err := json.Unmarshal(raw, &m); err != nil || m == nil {
		return out
	}
	return m
}

// WriteDevicePrefs replaces the device prefs file atomically (temp
// file + rename in the same directory) with owner-only permissions.
func WriteDevicePrefs(path string, prefs map[string]string) error {
	if prefs == nil {
		prefs = map[string]string{}
	}
	b, err := json.Marshal(prefs)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), "device-prefs-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(tmpName)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpName)
		return err
	}
	_ = os.Chmod(tmpName, 0o600)
	if err := os.Rename(tmpName, path); err != nil {
		os.Remove(tmpName)
		return err
	}
	return nil
}

// ----- runtime surface (intentionally NO requireUser) -----

func (rt *Runtime) DeviceListPrefs() (map[string]string, error) {
	p, err := rt.ensurePaths()
	if err != nil {
		return nil, err
	}
	return ReadDevicePrefs(p.DevicePrefs), nil
}

func (rt *Runtime) DeviceGetPref(key string) (*string, error) {
	all, err := rt.DeviceListPrefs()
	if err != nil {
		return nil, err
	}
	v, ok := all[key]
	if !ok {
		return nil, nil
	}
	return &v, nil
}

func (rt *Runtime) DeviceSetPref(key, val string) (bool, error) {
	p, err := rt.ensurePaths()
	if err != nil {
		return false, err
	}
	all := ReadDevicePrefs(p.DevicePrefs)
	all[key] = val
	if err := WriteDevicePrefs(p.DevicePrefs, all); err != nil {
		return false, err
	}
	return true, nil
}

func (rt *Runtime) DeviceRemovePref(key string) (bool, error) {
	p, err := rt.ensurePaths()
	if err != nil {
		return false, err
	}
	all := ReadDevicePrefs(p.DevicePrefs)
	if _, ok := all[key]; !ok {
		return true, nil
	}
	delete(all, key)
	if err := WriteDevicePrefs(p.DevicePrefs, all); err != nil {
		return false, err
	}
	return true, nil
}
