#!/bin/bash
# Builds egdesk-trackpad-three-finger (임시 이름, lane WHEEL3F) into apps/firefox-ui-demo/.tmp/bin/ (git-ignored). macOS only.
# MultitouchSupport.framework (private) is NOT linked: the tool opens it with dlopen at run time, and --simulate never opens it.
set -euo pipefail
if (( $# > 1 )); then
  echo "[ERROR] usage: build-trackpad-three-finger.sh [output-path]" >&2
  exit 2
fi
here="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
if (( $# == 1 )); then
  out="$1"
  if [[ -z "$out" || "$out" == -* ]]; then
    echo "[ERROR] Invalid output path: $out" >&2
    exit 2
  fi
else
  out="$here/.tmp/bin/egdesk-trackpad-three-finger"
fi
out_dir="$(dirname -- "$out")"
if [[ -L "$out_dir" ]] || { [[ -e "$out_dir" ]] && [[ ! -d "$out_dir" ]]; }; then
  echo "[ERROR] Refusing symlinked or non-directory output parent: $out_dir" >&2
  exit 1
fi
mkdir -p -- "$out_dir"
if [[ -L "$out" || -d "$out" ]]; then
  echo "[ERROR] Refusing symlinked or directory output path: $out" >&2
  exit 1
fi
tmp_out="$(mktemp "$out_dir/.egdesk-trackpad-three-finger.XXXXXX")"
trap 'rm -f -- "$tmp_out"' EXIT
trap 'rm -f -- "$tmp_out"; trap - HUP; kill -HUP $$' HUP
trap 'rm -f -- "$tmp_out"; trap - INT; kill -INT $$' INT
trap 'rm -f -- "$tmp_out"; trap - TERM; kill -TERM $$' TERM
swiftc -O -swift-version 5 "$here/helper-native/trackpad-three-finger/main.swift" -o "$tmp_out" -framework AppKit
chmod 0700 "$tmp_out"
mv -f -- "$tmp_out" "$out"
trap - EXIT HUP INT TERM
printf '%s\n' "$out"
