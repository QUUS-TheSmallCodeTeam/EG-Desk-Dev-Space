#!/bin/bash
# Repeats the command-gate hook's source check for one Codex release (c14/c15/c16). It downloads seven files of openai/codex at
# <ref> (a release tag such as rust-v0.175.0, or a commit) with curl, and greps the ten facts the hook design relies on. It never
# runs Codex and never reads any Codex configuration. Exit 0: all facts hold (the version may be added to
# CODEX_HOOK_SOURCE_CHECK.versions in helper/egdesk-codex-version-pin.mjs). Exit 1: a fact is missing (read the changed source
# before adding anything). Exit 2: a download failed.
#   usage: scripts/codex-hooks/source-facts-check.sh rust-v0.175.0 [work-dir]
set -uo pipefail
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  printf 'usage: %s <tag-or-commit> [work-dir]\n' "$0" >&2
  exit 2
fi
ref="$1"
if [[ ! "$ref" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || [[ "$ref" == *".."* ]] || [[ "$ref" == *"//"* ]] || [[ "$ref" == */ ]] || [[ "$ref" == *"/." ]] || [[ "$ref" == *"/./"* ]]; then
  printf 'invalid ref: %s\n' "$ref" >&2
  exit 2
fi
created_dir=0
cleanup_temp() {
  if [ "$created_dir" -eq 1 ] && [ -n "${dir:-}" ] && [ -d "$dir" ] && [ ! -L "$dir" ]; then
    rm -rf -- "$dir"
  fi
}
trap 'cleanup_temp; exit 2' INT TERM HUP
is_macos_system_root_link() {
  local p="$1" target=""
  case "$p" in
    /tmp|/var|/etc)
      target="$(readlink "$p" 2>/dev/null || true)"
      [ "$target" = "private${p}" ] || [ "$target" = "/private${p}" ]
      return
      ;;
  esac
  return 1
}
check_no_symlink_ancestors() {
  local target="$1" cur="" rest="" seg=""
  while [ "$target" != "/" ] && [[ "$target" == */ ]]; do
    target="${target%/}"
  done
  if [[ "$target" == /* ]]; then
    cur=""
    rest="${target#/}"
  else
    cur="."
    rest="$target"
  fi
  while [ -n "$rest" ]; do
    seg="${rest%%/*}"
    if [ "$seg" = "$rest" ]; then
      rest=""
    else
      rest="${rest#*/}"
    fi
    [ -z "$seg" ] || [ "$seg" = "." ] && continue
    if [ "$cur" = "." ]; then
      cur="$seg"
    else
      cur="${cur}/${seg}"
    fi
    if [ -L "$cur" ] && ! is_macos_system_root_link "$cur"; then
      return 1
    fi
    if [ -n "$rest" ] && [ -e "$cur" ] && [ ! -d "$cur" ]; then
      return 1
    fi
  done
  return 0
}
if [ "$#" -eq 2 ]; then
  dir="$2"
  if [ -z "$dir" ]; then
    printf 'invalid work-dir: empty\n' >&2
    exit 2
  fi
  while [ "$dir" != "/" ] && [[ "$dir" == */ ]]; do
    dir="${dir%/}"
  done
  case "$dir" in
    -*) dir="./$dir" ;;
  esac
  if ! check_no_symlink_ancestors "$dir" || [ -L "$dir" ] || { [ -e "$dir" ] && [ ! -d "$dir" ]; }; then
    printf 'refusing unsafe work-dir: %s\n' "$dir" >&2
    exit 2
  fi
  mkdir -p -- "$dir" || { printf 'failed to create work-dir: %s\n' "$dir" >&2; exit 2; }
  if ! check_no_symlink_ancestors "$dir" || [ -L "$dir" ] || [ ! -d "$dir" ]; then
    printf 'refusing unsafe work-dir: %s\n' "$dir" >&2
    exit 2
  fi
else
  dir=$(mktemp -d) || { printf 'failed to create temp dir\n' >&2; exit 2; }
  created_dir=1
  chmod 700 -- "$dir" || { cleanup_temp; exit 2; }
fi
base="https://raw.githubusercontent.com/openai/codex/$ref/codex-rs"
files=(
  "hooks/src/registry.rs:registry.rs"
  "hooks/src/engine/command_runner.rs:command_runner.rs"
  "protocol/src/shell_environment.rs:shell_environment.rs"
  "core/src/session/session.rs:session.rs"
  "core/src/hook_runtime.rs:hook_runtime.rs"
  "hooks/schema/generated/pre-tool-use.command.input.schema.json:pre-tool-use.schema.json"
  "app-server-protocol/schema/json/v1/InitializeResponse.json:InitializeResponse.json"
)
for pair in "${files[@]}"; do
  src="${pair%%:*}"; out="$dir/${pair##*:}"
  if [ -L "$out" ] || [ -d "$out" ]; then
    printf 'refusing unsafe output path: %s\n' "$out" >&2
    cleanup_temp
    exit 2
  fi
  code=$(curl --proto '=https' --proto-redir '=https' --globoff -sS --connect-timeout 15 -m 60 -w '%{http_code}' -o "$out" -- "$base/$src") || {
    rm -f -- "$out"
    printf 'download failed: %s\n' "$src" >&2
    cleanup_temp
    exit 2
  }
  if [ "$code" != "200" ]; then
    rm -f -- "$out"
    printf 'download failed (%s): %s\n' "$code" "$src" >&2
    cleanup_temp
    exit 2
  fi
done
ok=0
fact() {
  if [ -f "$dir/$1" ] && [ ! -L "$dir/$1" ] && grep -qE -- "$2" "$dir/$1"; then
    printf 'ok    %s\n' "$3"
  else
    printf 'MISS  %s  (%s)\n' "$3" "$1"
    ok=1
  fi
}
fact registry.rs 'Arc::new\(std::env::vars_os\(\)\.collect\(\)\)' 'hooks get a snapshot of the Codex process environment'
fact command_runner.rs 'is_non_inheritable_env_var' 'hook commands drop only the non-inheritable names'
fact command_runner.rs 'command\.envs\(' 'the snapshot is replayed into the hook command'
fact shell_environment.rs 'new_case_insensitive\("\*TOKEN\*"\)' 'model commands drop *TOKEN* names by default'
fact shell_environment.rs '"CODEX_GUARDIAN_DECISIONS_API_KEY"' 'the non-inheritable list is the one read in c14'
fact session.rs 'session_id is equal to the root thread' 'session_id is the root thread id'
fact hook_runtime.rs 'session_id: sess\.session_id\(\)\.into\(\)' 'PreToolUse session_id comes from the session'
fact hook_runtime.rs 'turn_id: turn_context\.sub_id\.clone\(\)' 'PreToolUse turn_id is the turn sub_id'
fact pre-tool-use.schema.json '"turn_id"' 'the PreToolUse input schema has turn_id'
fact pre-tool-use.schema.json '"session_id"' 'the PreToolUse input schema has session_id'
fact InitializeResponse.json '"userAgent"' 'initialize still returns userAgent (where the version is read)'
result_word="facts-missing"
if [ "$ok" -eq 0 ]; then result_word="all-facts-hold"; fi
printf 'ref=%s files=%s result=%s\n' "$ref" "$dir" "$result_word"
exit "$ok"
