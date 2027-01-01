#!/usr/bin/env bash
set -euo pipefail

# Retired prerelease Board draft variables must not reach any child process.
unset EGDESK_BOARD_AGENT_DRAFT_API_KEY EGDESK_BOARD_AGENT_DRAFT_MODEL

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname -- "$SCRIPT_DIR")"
BRIDGE_ENTRY="$REPO_ROOT/helper/codex-bridge-server.mjs"

# Use the same project-local Node for every store hosted by this bridge. Never
# fall back to PATH: a Node 24 build can still contain a vulnerable SQLite.
NODE_VERSION="$(<"$REPO_ROOT/.node-version")"
NODE_VERSION="${NODE_VERSION%$'\r'}"
[[ "$NODE_VERSION" =~ ^24\.[0-9]+\.[0-9]+$ ]] || { echo "[egdesk-codex-bridge] invalid Node version pin" >&2; exit 1; }
case "$(uname -s)" in Darwin) NODE_OS=darwin ;; Linux) NODE_OS=linux ;; *) echo "[egdesk-codex-bridge] unsupported OS" >&2; exit 1 ;; esac
case "$(uname -m)" in arm64|aarch64) NODE_ARCH=arm64 ;; x86_64|amd64) NODE_ARCH=x64 ;; *) echo "[egdesk-codex-bridge] unsupported CPU" >&2; exit 1 ;; esac
NODE_RUNTIME="$REPO_ROOT/.tmp/node-runtime/node-v${NODE_VERSION}-${NODE_OS}-${NODE_ARCH}/bin/node"
if [[ -n "${EGDESK_DEV_WIKI_MANAGED_BRIDGE:-}" ]]; then NODE_RUNTIME="${EGDESK_NODE:-$NODE_RUNTIME}"; fi
[[ "$NODE_RUNTIME" == /* ]] || { echo "[egdesk-codex-bridge] expected an absolute Node path" >&2; exit 1; }
if [[ ! -x "$NODE_RUNTIME" ]]; then
  echo "[egdesk-codex-bridge] pinned Node missing; run: node \"$SCRIPT_DIR/install-egdesk-node.mjs\"" >&2
  exit 1
fi
if ! "$NODE_RUNTIME" --input-type=module -e '
  import { pathToFileURL } from "node:url";
  const { assertPatchedSqliteRuntime } = await import(pathToFileURL(process.argv[1]).href);
  const runtime = assertPatchedSqliteRuntime();
  if (runtime.nodeVersion !== process.argv[2]) throw new Error("Node version does not match the project pin");
' "$REPO_ROOT/helper/egdesk-sqlite-runtime.mjs" "$NODE_VERSION"; then
  echo "[egdesk-codex-bridge] pinned Node/SQLite runtime verification failed" >&2
  exit 1
fi

# One bridge per data folder: the launcher and an open EG-Desk window may both find the port empty while the bridge is still
# starting, stopping or waiting to be restarted, and two bridges must never open the same stores. The kernel holds the lock on
# file descriptor 9 for as long as this script or the bridge it started lives, however they end, so no stale file is ever judged
# or removed. Only the bridge inherits it (a bridge whose supervisor was killed still owns its stores); any other child is
# started with 9>&-. A lock file that cannot be opened stops the start: nobody could tell whether another bridge is running.
if [[ -n "${EGDESK_DATA_DIR:-}" ]]; then LOCK_DIR="$EGDESK_DATA_DIR"
elif [[ -z "${HOME:-}" ]]; then LOCK_DIR=""
elif [[ "$NODE_OS" == darwin ]]; then LOCK_DIR="$HOME/Library/Application Support/EG-Desk"
else LOCK_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/egdesk"; fi
LOCK_WAIT=0
[[ "${EGDESK_BRIDGE_APP_PRIORITY:-}" == on ]] && LOCK_WAIT=8
if [[ -x /usr/bin/lockf ]]; then LOCK_WITH=(/usr/bin/lockf -s -t "$LOCK_WAIT" 9)
elif command -v flock >/dev/null 2>&1; then LOCK_WITH=(flock -w "$LOCK_WAIT" -E 75 9)
else LOCK_WITH=(); fi
if (( ${#LOCK_WITH[@]} == 0 )); then
  if [[ -n "${EGDESK_DEV_WIKI_MANAGED_BRIDGE:-}" ]]; then exit 1; fi
  echo "[egdesk-codex-bridge] supervisor: neither lockf nor flock is here; started without the single-start lock" >&2
elif [[ -z "$LOCK_DIR" ]] || ! (umask 077; mkdir -p -- "$LOCK_DIR" && : >> "$LOCK_DIR/bridge.lock") 2>/dev/null; then
  echo "[egdesk-codex-bridge] supervisor: not started, the lock file could not be opened: ${LOCK_DIR:-(no home folder)}/bridge.lock" >&2
  exit 1
else
  exec 9>>"$LOCK_DIR/bridge.lock"
  lock_rc=0
  "${LOCK_WITH[@]}" 2>/dev/null || lock_rc=$?
  if (( lock_rc == 75 )); then
    echo "[egdesk-codex-bridge] supervisor: already running" >&2
    exit 0
  elif (( lock_rc != 0 )); then
    echo "[egdesk-codex-bridge] supervisor: not started, the lock could not be taken (status $lock_rc): $LOCK_DIR/bridge.lock" >&2
    exit 1
  fi
fi

# A restart must not bring in other code than the installed screen was made for: the folder may have been updated since, and
# newer code would open the person's data before it was backed up. True only when both builds are known and differ.
other_build() {
  local marker="${EGDESK_FIREFOX_PROFILE:-}/chrome/resources/egdesk-bridge-build.json" want have
  [[ -n "${EGDESK_FIREFOX_PROFILE:-}" && -f "$marker" && ! -L "$marker" ]] || return 1
  want="$(sed -n 's/.*"buildHash":"\([a-f0-9]\{64\}\)".*/\1/p' "$marker" 2>/dev/null)" || return 1
  have="$("$NODE_RUNTIME" "$REPO_ROOT/helper/egdesk-bridge-build.mjs" 2>/dev/null)" || return 1
  [[ "$want" =~ ^[a-f0-9]{64}$ && "$have" =~ ^[a-f0-9]{64}$ && "$want" != "$have" ]]
}

# Starts the bridge and starts it again when it dies unexpectedly.
# - Exit 0 is the bridge's own clean stop (SIGINT/SIGTERM shutdown, or another
#   bridge already owns the bridge port: 39218, or EGDESK_BRIDGE_PORT; the app server port is 39219,
#   or EGDESK_APP_SERVER_PORT), so the loop ends there.
# - Any other exit waits 1s, 2s, 4s … (at most 30s, jittered) and starts it
#   again. A run of STABLE_SECONDS or longer clears the count; more than
#   MAX_RESTARTS failures in a row stops trying.
# - INT/TERM/HUP end the loop and pass TERM to the bridge this script started.
#   No other process is ever signalled.
MAX_RESTARTS="${EGDESK_BRIDGE_MAX_RESTARTS:-8}"
STABLE_SECONDS="${EGDESK_BRIDGE_STABLE_SECONDS:-60}"
[[ "$MAX_RESTARTS" =~ ^(0|[1-9][0-9]{0,5})$ ]] || MAX_RESTARTS=8
[[ "$STABLE_SECONDS" =~ ^(0|[1-9][0-9]{0,5})$ ]] || STABLE_SECONDS=60
MAX_DELAY_MS=30000

child=""
stopping=0
trapped=0
on_stop() {
  stopping=1
  trapped=1
  if [[ -n "$child" ]]; then kill -TERM "$child" 2>/dev/null || true; fi
}
trap on_stop INT TERM HUP

log() { echo "[egdesk-codex-bridge] supervisor: $*" >&2; }

wait_child() {
  local pid="$1" reaped=0 rc=0
  status=0
  while :; do
    trapped=0
    rc=0
    wait "$pid" 2>/dev/null || rc=$?
    if (( rc != 127 || ! reaped )); then status=$rc; fi
    if (( ! trapped )); then break; fi
    reaped=1
  done
}

failures=0
while :; do
  if (( stopping )); then exit 0; fi
  started=$SECONDS
  "$NODE_RUNTIME" "$BRIDGE_ENTRY" &
  child=$!
  if (( stopping )); then kill -TERM "$child" 2>/dev/null || true; fi
  wait_child "$child"
  child=""
  if (( stopping )); then exit "$status"; fi
  if (( status == 0 )); then exit 0; fi

  if (( SECONDS - started >= STABLE_SECONDS )); then failures=0; fi
  failures=$((failures + 1))
  if (( failures > MAX_RESTARTS )); then
    log "bridge exited with status $status; stopped after $MAX_RESTARTS restarts in a row"
    exit "$status"
  fi
  shift_by=$((failures - 1))
  if (( shift_by > 15 )); then shift_by=15; fi
  delay_ms=$((1000 << shift_by))
  if (( delay_ms > MAX_DELAY_MS )); then delay_ms=$MAX_DELAY_MS; fi
  delay_ms=$((delay_ms - delay_ms * (RANDOM % 21) / 100))
  log "bridge exited with status $status; restart $failures/$MAX_RESTARTS in ${delay_ms}ms"

  if (( stopping )); then exit 0; fi
  # Sleep in the background so a stop request is handled at once.
  printf -v delay '%d.%03d' $((delay_ms / 1000)) $((delay_ms % 1000))
  sleep "$delay" 9>&- &
  child=$!
  if (( stopping )); then kill -TERM "$child" 2>/dev/null || true; fi
  wait_child "$child"
  child=""
  if (( stopping )); then exit 0; fi
  if other_build 9>&-; then
    log "bridge was not restarted: the code in this folder is no longer the build of the installed screen"
    exit 1
  fi
done
