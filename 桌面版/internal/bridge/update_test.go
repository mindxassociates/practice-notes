package bridge

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"testing"
)

// The runtime-assembled marker must equal the stub dialog's full sentence,
// while no fragment alone may contain it (otherwise the marker would be
// compiled into legitimate builds and self-reject every update).
func TestStubMarkerAssembled(t *testing.T) {
	want := "Wails applications will not build without the correct build tags"
	if string(stubMarker) != want {
		t.Fatalf("stubMarker = %q, want %q", stubMarker, want)
	}
}

func paddedPackage(size int, fill func([]byte)) []byte {
	data := make([]byte, size)
	if fill != nil {
		fill(data)
	}
	return data
}

func TestVerifyUpdatePackageRejectsStubSentence(t *testing.T) {
	data := paddedPackage(minUpdatePackageSize+1024, func(d []byte) {
		copy(d[100:], stubMarker)
	})
	if err := verifyUpdatePackage(data, ""); err == nil || !strings.Contains(err.Error(), "incomplete build") {
		t.Fatalf("stub package: err = %v, want incomplete build", err)
	}
}

func TestVerifyUpdatePackageRejectsSmallPackage(t *testing.T) {
	data := paddedPackage(9_900_000, nil) // stub-sized
	if err := verifyUpdatePackage(data, ""); err == nil || !strings.Contains(err.Error(), "incomplete build") {
		t.Fatalf("small package: err = %v, want incomplete build", err)
	}
}

func TestVerifyUpdatePackageAcceptsRealPackage(t *testing.T) {
	data := paddedPackage(17_600_000, nil)
	sum := sha256.Sum256(data)
	digest := "sha256:" + hex.EncodeToString(sum[:])
	if err := verifyUpdatePackage(data, digest); err != nil {
		t.Fatalf("real package with matching digest: err = %v, want nil", err)
	}
	if err := verifyUpdatePackage(data, ""); err != nil {
		t.Fatalf("real package without digest: err = %v, want nil", err)
	}
}

func TestVerifyUpdatePackageRejectsChecksumMismatch(t *testing.T) {
	data := paddedPackage(17_600_000, nil)
	err := verifyUpdatePackage(data, "sha256:0000000000000000000000000000000000000000000000000000000000000000")
	if err == nil || !strings.Contains(err.Error(), "checksum mismatch") {
		t.Fatalf("mismatched digest: err = %v, want checksum mismatch", err)
	}
}
