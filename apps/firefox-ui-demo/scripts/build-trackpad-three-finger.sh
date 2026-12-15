#!/bin/bash
# Builds egdesk-trackpad-three-finger (임시 이름, lane WHEEL3F) into apps/firefox-ui-demo/.tmp/bin/ (git-ignored). macOS only.
# MultitouchSupport.framework (private) is NOT linked: the tool opens it with dlopen at run time, and --simulate never opens it.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:-$here/.tmp/bin/egdesk-trackpad-three-finger}"
mkdir -p "$(dirname "$out")"
swiftc -O -swift-version 5 "$here/helper-native/trackpad-three-finger/main.swift" -o "$out" -framework AppKit
echo "$out"
