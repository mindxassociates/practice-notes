package core

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strings"
)

// V3.45.0 security additions: password policy, recovery keys and
// password-sealed exports. Everything here reuses the frozen access
// cryptography (scrypt 32768/8/1/32, AES-256-GCM wrapping, the v2
// access domain) — no existing credential, key or file changes form.

// ----- password policy (applies to NEW passwords only) -----

var commonPasswords = map[string]bool{
	"password123": true, "password1234": true, "123456789012": true,
	"1234567890ab": true, "qwertyuiop12": true, "qwerty123456": true,
	"letmein12345": true, "iloveyou1234": true, "admin1234567": true,
	"changeme1234": true, "welcome12345": true, "111111111111": true,
	"000000000000": true, "abc123456789": true, "football1234": true,
	"baseball1234": true, "dragon123456": true, "master123456": true,
	"sunshine1234": true, "princess1234": true, "superman1234": true,
	"trustno11234": true, "starwars1234": true, "whatever1234": true,
	"freedom12345": true, "hello1234567": true, "therapist123": true,
	"counseling12": true, "practicenote": true, "mindx1234567": true,
	"password12345": true, "1234567891011": true,
}

// PasswordPolicyError returns "" when a new password is acceptable, or
// a user-facing reason. Length is counted in characters (runes), so a
// Chinese passphrase counts the same as a Latin one.
func PasswordPolicyError(username, password string) string {
	if len([]rune(password)) < 12 {
		return "密码至少 12 位。"
	}
	if username != "" && strings.EqualFold(strings.TrimSpace(password), strings.TrimSpace(username)) {
		return "密码不能与用户名相同。"
	}
	if commonPasswords[strings.ToLower(password)] {
		return "该密码过于常见，请换一个。"
	}
	return ""
}

// ----- recovery keys -----

// A recovery key is a one-time, user-held secret that can unwrap the
// database key when the password is forgotten (HIPAA §164.312(a)(2)(ii)
// emergency access procedure). It is stored in access.json as an
// additional wrapped-key slot, derived from the code with the same
// scrypt parameters; the code itself is shown exactly once.

type RecoverySlot struct {
	Salt       string     `json:"salt"`
	Verifier   string     `json:"verifier"`
	WrappedKey WrappedKey `json:"wrappedKey"`
}

var b32NoPad = base32.StdEncoding.WithPadding(base32.NoPadding)

// GenerateRecoveryCode returns a grouped code like
// "K7QX-3MNP-…" (32 base32 characters from 20 random bytes).
func GenerateRecoveryCode() string {
	raw := make([]byte, 20)
	if _, err := rand.Read(raw); err != nil {
		panic(err)
	}
	enc := b32NoPad.EncodeToString(raw) // 32 chars
	groups := make([]string, 0, 8)
	for i := 0; i+4 <= len(enc); i += 4 {
		groups = append(groups, enc[i:i+4])
	}
	return strings.Join(groups, "-")
}

// NormalizeRecoveryCode makes user input comparable: case-insensitive,
// ignoring dashes and spaces.
func NormalizeRecoveryCode(s string) string {
	s = strings.ToUpper(strings.TrimSpace(s))
	s = strings.ReplaceAll(s, "-", "")
	s = strings.ReplaceAll(s, " ", "")
	return s
}

// NewRecoverySlot wraps dbKey under the recovery code.
func NewRecoverySlot(dbKey []byte, code string) (*RecoverySlot, error) {
	salt := RandomBytes(16)
	norm := NormalizeRecoveryCode(code)
	ver, err := Verifier(norm, salt)
	if err != nil {
		return nil, err
	}
	wrapped, err := WrapKey(dbKey, norm, salt)
	if err != nil {
		return nil, err
	}
	return &RecoverySlot{Salt: hex.EncodeToString(salt), Verifier: ver, WrappedKey: wrapped}, nil
}

// VerifyRecoveryCode checks a code against the slot without unwrapping.
func VerifyRecoveryCode(slot *RecoverySlot, code string) bool {
	if slot == nil {
		return false
	}
	salt, err := hex.DecodeString(slot.Salt)
	if err != nil {
		return false
	}
	ver, err := Verifier(NormalizeRecoveryCode(code), salt)
	if err != nil {
		return false
	}
	return CtEqHex(ver, slot.Verifier)
}

// UnwrapWithRecoveryCode recovers the database key from the slot.
func UnwrapWithRecoveryCode(slot *RecoverySlot, code string) ([]byte, error) {
	salt, err := hex.DecodeString(slot.Salt)
	if err != nil {
		return nil, errors.New("凭据损坏")
	}
	return UnwrapKey(slot.WrappedKey, NormalizeRecoveryCode(code), salt)
}

// ----- password-sealed exports -----

// Sealed export format: "PNENC1:" + base64(salt | nonce | ciphertext).
// The sealing key is scrypt(password, salt) with the standard access
// parameters; the payload is AES-256-GCM. Anyone with the password can
// open the file in any build of the app — the format is documented in
// the security whitepaper on purpose.

const sealedExportPrefix = "PNENC1:"

func SealExport(plaintext, password string) (string, error) {
	if len([]rune(password)) < 10 {
		return "", errors.New("导出密码至少 10 位。")
	}
	salt := RandomBytes(16)
	kek, err := derive(password, salt)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(kek)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, 12)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nil, nonce, []byte(plaintext), nil)
	buf := make([]byte, 0, len(salt)+len(nonce)+len(sealed))
	buf = append(buf, salt...)
	buf = append(buf, nonce...)
	buf = append(buf, sealed...)
	return sealedExportPrefix + base64.StdEncoding.EncodeToString(buf), nil
}

func OpenSealedExport(sealed, password string) (string, error) {
	if !strings.HasPrefix(sealed, sealedExportPrefix) {
		return "", errors.New("不是加密导出文件。")
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(strings.TrimPrefix(sealed, sealedExportPrefix)))
	if err != nil || len(raw) < 16+12+16 {
		return "", errors.New("文件已损坏。")
	}
	salt, nonce, data := raw[:16], raw[16:28], raw[28:]
	kek, err := derive(password, salt)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(kek)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	plain, err := gcm.Open(nil, nonce, data, nil)
	if err != nil {
		return "", errors.New("密码不正确或文件已损坏。")
	}
	return string(plain), nil
}

// IsSealedExport reports whether a text payload is a sealed export.
func IsSealedExport(s string) bool {
	return strings.HasPrefix(strings.TrimSpace(s), sealedExportPrefix)
}
