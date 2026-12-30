#!/bin/sh
# Regenerate resource.syso (Windows icon + manifest + version info) for the
# version in main.go. The VM cross-build (plain go build) does NOT embed any
# icon without this file — the exe then shows the generic Windows icon.
# Run from the project root before building the Windows exe.
set -e
VER=$(sed -n 's/.*const AppVersion = "\([0-9.]*\)".*/\1/p' main.go)
MAJ=$(echo "$VER" | cut -d. -f1); MIN=$(echo "$VER" | cut -d. -f2); PAT=$(echo "$VER" | cut -d. -f3)
sed -i "s/\"Major\": [0-9]*, \"Minor\": [0-9]*, \"Patch\": [0-9]*/\"Major\": $MAJ, \"Minor\": $MIN, \"Patch\": $PAT/g; s/\"FileVersion\": \"[0-9.]*\"/\"FileVersion\": \"$VER.0\"/; s/\"ProductVersion\": \"[0-9.]*\"/\"ProductVersion\": \"$VER.0\"/" build/windows/versioninfo.json
sed -i "s/assemblyIdentity version=\"[0-9.]*\"/assemblyIdentity version=\"$VER.0\"/" build/windows/app.manifest
export PATH=$PATH:~/go/bin
goversioninfo -64 -o resource.syso build/windows/versioninfo.json
echo "resource.syso regenerated for V$VER"
