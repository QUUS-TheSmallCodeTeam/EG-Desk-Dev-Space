#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname -- "$SCRIPT_DIR")"
HELPER_DIR="$REPO_ROOT/helper/macos-gesture-helper"
SRC="$HELPER_DIR/egdesk_gesture_helper.m"
BUILD_DIR="$HELPER_DIR/.build"
OUT="$BUILD_DIR/egdesk-gesture-helper"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "[ERROR] macOS helper is only supported on Darwin." >&2
  exit 1
fi

for check_dir in "$REPO_ROOT/helper" "$HELPER_DIR"; do
  if [[ -L "$check_dir" || ! -d "$check_dir" ]]; then
    echo "[ERROR] Refusing symlinked or non-directory helper dir: $check_dir" >&2
    exit 1
  fi
done
if [[ -L "$SRC" || ! -f "$SRC" ]]; then
  echo "[ERROR] Refusing symlinked or missing helper source: $SRC" >&2
  exit 1
fi
if [[ -L "$BUILD_DIR" ]] || { [[ -e "$BUILD_DIR" ]] && [[ ! -d "$BUILD_DIR" ]]; }; then
  echo "[ERROR] Refusing symlinked or non-directory build dir: $BUILD_DIR" >&2
  exit 1
fi
mkdir -p -- "$BUILD_DIR"
if [[ -L "$OUT" || -d "$OUT" ]]; then
  echo "[ERROR] Refusing symlinked or directory helper output: $OUT" >&2
  exit 1
fi

TMP_OUT="$(mktemp "$BUILD_DIR/.egdesk-gesture-helper.XXXXXX")"
trap 'rm -f -- "$TMP_OUT"' EXIT
trap 'rm -f -- "$TMP_OUT"; trap - HUP; kill -HUP $$' HUP
trap 'rm -f -- "$TMP_OUT"; trap - INT; kill -INT $$' INT
trap 'rm -f -- "$TMP_OUT"; trap - TERM; kill -TERM $$' TERM

clang -fobjc-arc -framework Cocoa "$SRC" -o "$TMP_OUT"
chmod 0700 "$TMP_OUT"
mv -f -- "$TMP_OUT" "$OUT"
trap - EXIT HUP INT TERM
exec "$OUT"
