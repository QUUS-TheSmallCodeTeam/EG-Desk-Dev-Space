#!/bin/bash
# Builds egdesk-screen-recorder (temporary name) into apps/firefox-ui-demo/.tmp/bin/ (git-ignored). macOS only.
set -euo pipefail
if (( $# > 1 )); then
  echo "[ERROR] usage: build-screen-recorder.sh [output-path]" >&2
  exit 2
fi
here="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
if (( $# == 1 )); then
  out="$1"
  if [[ -z "$out" || "$out" == -* || "$out" == */ ]]; then
    echo "[ERROR] Invalid output path: $out" >&2
    exit 2
  fi
else
  out="$here/.tmp/bin/egdesk-screen-recorder"
fi
is_macos_system_root_link() {
  local p="$1" target=""
  case "$p" in
    /tmp|/var|/etc)
      target="$(readlink "$p" 2>/dev/null || true)"
      [[ "$target" == "private${p}" || "$target" == "/private${p}" ]]
      return
      ;;
  esac
  return 1
}
check_no_symlink_ancestors() {
  local target="$1" cur="" rest="" seg=""
  while [[ "$target" != "/" && "$target" == */ ]]; do target="${target%/}"; done
  if [[ "$target" == /* ]]; then cur=""; rest="${target#/}"; else cur="."; rest="$target"; fi
  while [[ -n "$rest" ]]; do
    seg="${rest%%/*}"
    if [[ "$seg" == "$rest" ]]; then rest=""; else rest="${rest#*/}"; fi
    [[ -z "$seg" || "$seg" == "." ]] && continue
    if [[ "$cur" == "." ]]; then cur="$seg"; else cur="${cur}/${seg}"; fi
    if [[ -L "$cur" ]] && ! is_macos_system_root_link "$cur"; then return 1; fi
    if [[ -n "$rest" && -e "$cur" && ! -d "$cur" ]]; then return 1; fi
  done
  return 0
}
out_dir="$(dirname -- "$out")"
if ! check_no_symlink_ancestors "$out_dir" || [[ -L "$out_dir" ]] || { [[ -e "$out_dir" ]] && [[ ! -d "$out_dir" ]]; }; then
  echo "[ERROR] Refusing symlinked or non-directory output parent: $out_dir" >&2
  exit 1
fi
mkdir -p -- "$out_dir"
if ! check_no_symlink_ancestors "$out" || [[ -L "$out" || -d "$out" ]]; then
  echo "[ERROR] Refusing symlinked or directory output path: $out" >&2
  exit 1
fi
tmp_out="$(mktemp "$out_dir/.egdesk-screen-recorder.XXXXXX")"
trap 'rm -f -- "$tmp_out"' EXIT
trap 'rm -f -- "$tmp_out"; trap - HUP; kill -HUP $$' HUP
trap 'rm -f -- "$tmp_out"; trap - INT; kill -INT $$' INT
trap 'rm -f -- "$tmp_out"; trap - TERM; kill -TERM $$' TERM
swiftc -O -swift-version 5 "$here/helper-native/screen-recorder/main.swift" -o "$tmp_out" \
  -framework ScreenCaptureKit -framework AVFoundation -framework CoreMedia -framework CoreVideo
chmod 0700 "$tmp_out"
mv -f -- "$tmp_out" "$out"
trap - EXIT HUP INT TERM
printf '%s\n' "$out"
