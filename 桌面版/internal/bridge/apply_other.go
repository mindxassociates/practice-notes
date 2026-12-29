//go:build !windows && !darwin

package bridge

import "errors"

func (b *Bridge) updateApply() (string, error) {
	return "", errors.New("one-click update is not supported on this platform")
}
