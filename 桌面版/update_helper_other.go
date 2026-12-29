//go:build !windows && !darwin

package main

func runUpdateHelperIfRequested(args []string) bool { return false }

func cleanupPostUpdate() {}
