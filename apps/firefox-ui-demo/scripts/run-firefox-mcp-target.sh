#!/usr/bin/env bash
set -euo pipefail

# Retired prerelease Board draft variables must not reach any child process.
unset EGDESK_BOARD_AGENT_DRAFT_API_KEY EGDESK_BOARD_AGENT_DRAFT_MODEL

PROFILE="${EGDESK_FIREFOX_PROFILE:-$HOME/Library/Application Support/Firefox/Profiles/egtc3irr.egdesk.default-release}"
FIREFOX="${EGDESK_FIREFOX_BIN:-$HOME/Applications/Firefox.app/Contents/MacOS/firefox}"
LAUNCH_MODE="${EGDESK_FIREFOX_MODE:-automation}"
MARIONETTE_PORT="${EGDESK_FIREFOX_MARIONETTE_PORT-2828}"
REMOTE_AGENT_PORT="${EGDESK_FIREFOX_REMOTE_AGENT_PORT-6000}"
validate_port() {
  local value="$1" name="$2"
  if [[ ! "$value" =~ ^[1-9][0-9]{0,4}$ ]] || (( value > 65535 )); then
    echo "[ERROR] $name must be an integer from 1 to 65535" >&2
    exit 1
  fi
}
validate_port "$MARIONETTE_PORT" EGDESK_FIREFOX_MARIONETTE_PORT
validate_port "$REMOTE_AGENT_PORT" EGDESK_FIREFOX_REMOTE_AGENT_PORT
if [[ "$MARIONETTE_PORT" == "$REMOTE_AGENT_PORT" ]]; then
  echo "[ERROR] Firefox automation ports must differ" >&2
  exit 1
fi
case "${1:-}" in
  --normal) LAUNCH_MODE=normal; shift ;;
  --automation) LAUNCH_MODE=automation; shift ;;
  -*) echo "[ERROR] Unknown option: $1" >&2; exit 1 ;;
esac
case "$LAUNCH_MODE" in
  normal|automation) ;;
  *) echo "[ERROR] EGDESK_FIREFOX_MODE must be normal or automation" >&2; exit 1 ;;
esac
if (( $# > 1 )); then
  echo "[ERROR] Unexpected extra arguments: $*" >&2
  exit 1
fi
START_URL="${1:-about:blank}"
if [[ -z "$START_URL" || "$START_URL" == -* ]]; then
  echo "[ERROR] Start URL must not be empty or start with '-': $START_URL" >&2
  exit 1
fi

if [[ ! -x "$FIREFOX" ]]; then
  echo "[ERROR] Firefox binary not found: $FIREFOX" >&2
  exit 1
fi

if [[ ! -d "$PROFILE" ]]; then
  echo "[ERROR] Firefox profile not found: $PROFILE" >&2
  exit 1
fi

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname -- "$SCRIPT_DIR")"
BUILD_TMP=""
USERCHROME_TMP=""
cleanup_tmp_files() {
  if [[ -n "${BUILD_TMP:-}" ]]; then rm -f -- "$BUILD_TMP" 2>/dev/null || true; fi
  if [[ -n "${USERCHROME_TMP:-}" ]]; then rm -f -- "$USERCHROME_TMP" 2>/dev/null || true; fi
}
trap cleanup_tmp_files EXIT
# Validate before the writer, overlay copy, or startup-cache cleanup can touch
# any profile. The writer repeats this check for direct invocations.
PROFILE="$(node "$SCRIPT_DIR/validate-firefox-profile.mjs" "$PROFILE")"
if [[ -f "${HOME:-}/.local/share/egdesk-dev-wiki/bridge/config.json" ]]; then
  node "$REPO_ROOT/helper/egdesk-managed-bridge.mjs" yield
fi
# Refuse an unbound or differently bound existing bridge before any
# profile/overlay write. An older bridge of this same folder and profile is
# ended the ordinary way (SIGTERM) only when no work runs in it and no window
# is on it; otherwise it is refused with the reason and nothing is stopped.
EGDESK_REPLACE_IDLE_BRIDGE=1 node "$REPO_ROOT/helper/egdesk-ontology-http.mjs" --check-existing-bridge "$PROFILE" > /dev/null
# Bind the validated profile and preserve its existing ontology graph before
# installing overlay resources. Failure stops before that graph can be copied over.
node "$REPO_ROOT/helper/egdesk-ontology-http.mjs" --prepare-profile "$PROFILE"
EGDESK_FIREFOX_PROFILE="$PROFILE" EGDESK_FIREFOX_MODE="$LAUNCH_MODE" \
EGDESK_FIREFOX_MARIONETTE_PORT="$MARIONETTE_PORT" \
EGDESK_FIREFOX_REMOTE_AGENT_PORT="$REMOTE_AGENT_PORT" \
  "$SCRIPT_DIR/write-userjs.sh"

# Both modes install the same current overlay into the already-validated
# dedicated profile. Normal mode still disables Marionette/remote debugging
# below; installing the UI must not require an automation launch.
for chrome_dir in "$PROFILE/chrome" "$PROFILE/chrome/JS" "$PROFILE/chrome/CSS" "$PROFILE/chrome/resources"; do
  if [[ -L "$chrome_dir" ]] || { [[ -e "$chrome_dir" ]] && [[ ! -d "$chrome_dir" ]]; }; then
    echo "[ERROR] Refusing linked or non-directory overlay path: $chrome_dir" >&2
    exit 1
  fi
  if [[ -d "$chrome_dir" ]] && [[ -n "$(find "$chrome_dir" -type l -print -quit 2>/dev/null)" ]]; then
    echo "[ERROR] Refusing symlink inside overlay directory: $chrome_dir" >&2
    exit 1
  fi
done
if [[ -L "$PROFILE/chrome/userChrome.css" ]] || { [[ -e "$PROFILE/chrome/userChrome.css" ]] && [[ ! -f "$PROFILE/chrome/userChrome.css" ]]; }; then
  echo "[ERROR] Refusing linked or non-regular userChrome.css" >&2
  exit 1
fi
mkdir -p "$PROFILE/chrome/JS" "$PROFILE/chrome/CSS" "$PROFILE/chrome/resources"
cp "$REPO_ROOT"/overlay/JS/*.uc.js "$PROFILE/chrome/JS/"
cp "$REPO_ROOT"/overlay/CSS/*.uc.css "$PROFILE/chrome/CSS/"
cp -R "$REPO_ROOT"/overlay/resources/. "$PROFILE/chrome/resources/"

# RT-05: the helper build this overlay expects (chrome://userchrome/content/
# egdesk-bridge-build.json), so a bridge left running on older source is
# detected. A failure only warns; a stale marker is removed, never kept.
BUILD_MARKER="$PROFILE/chrome/resources/egdesk-bridge-build.json"
if BUILD_HASH="$(node "$REPO_ROOT/helper/egdesk-bridge-build.mjs" 2>/dev/null)" && [[ "$BUILD_HASH" =~ ^[a-f0-9]{64}$ ]] \
  && BUILD_TMP="$(mktemp "$PROFILE/chrome/resources/.egdesk-bridge-build.XXXXXX" 2>/dev/null)"; then
  if ! { printf '{"buildHash":"%s"}\n' "$BUILD_HASH" > "$BUILD_TMP" && mv -f -- "$BUILD_TMP" "$BUILD_MARKER"; }; then
    rm -f -- "$BUILD_TMP" "$BUILD_MARKER" 2>/dev/null || true
    BUILD_TMP=""
    echo "[warn] could not write the expected bridge build marker; stale-bridge detection is off for this launch" >&2
  else
    BUILD_TMP=""
  fi
else
  rm -f -- "$BUILD_MARKER" 2>/dev/null || true
  echo "[warn] bridge build hash unavailable; stale-bridge detection is off for this launch" >&2
fi

# What the window needs to start this same bridge when it is opened from its
# icon, or when the bridge is gone. Without it the window only says so.
node "$REPO_ROOT/helper/egdesk-bridge-build.mjs" --start-record "$PROFILE" 2>/dev/null \
  || echo "[warn] bridge start record unavailable; a window opened without this launcher cannot start the bridge" >&2

USERCHROME_TMP="$(mktemp "$PROFILE/chrome/.userChrome.XXXXXX")"
if {
  echo "/* Auto-generated by EG-Desk MCP target launcher */"
  shopt -s nullglob
  for css_file in "$PROFILE"/chrome/CSS/*.uc.css; do
    [[ -f "$css_file" && ! -L "$css_file" ]] || continue
    printf '@import url("CSS/%s");\n' "$(basename -- "$css_file")"
  done
  shopt -u nullglob
} > "$USERCHROME_TMP"; then
  chmod 0600 "$USERCHROME_TMP"
  mv -f -- "$USERCHROME_TMP" "$PROFILE/chrome/userChrome.css"
  USERCHROME_TMP=""
else
  rm -f -- "$USERCHROME_TMP" 2>/dev/null || true
  USERCHROME_TMP=""
  exit 1
fi

rm -rf "$PROFILE/startupCache"
# Firefox keeps the startup cache of a profile registered under its own
# profiles folder in the matching local folder, not in the profile: on macOS
# ~/Library/Application Support/Firefox/Profiles/<leaf> caches compiled modules
# in ~/Library/Caches/Firefox/Profiles/<leaf>/startupCache. Left there, changed
# .sys.mjs modules keep loading from the old compiled copy. Only that exact
# layout is cleared here; a profile anywhere else keeps its cache inside the
# profile, which the line above already removed.
CACHE_HOME="${HOME:-}"
CACHE_HOME="${CACHE_HOME%/}"
FIREFOX_PROFILES_ROOT="$CACHE_HOME/Library/Application Support/Firefox/Profiles/"
PROFILE_LEAF="${PROFILE#"$FIREFOX_PROFILES_ROOT"}"
if [[ "${HOME:-}" == /* && "$PROFILE" == "$FIREFOX_PROFILES_ROOT"?* \
  && "$PROFILE_LEAF" != */* && "$PROFILE_LEAF" != *..* && "$PROFILE_LEAF" != . ]]; then
  LOCAL_PROFILE="$CACHE_HOME/Library/Caches/Firefox/Profiles/$PROFILE_LEAF"
  if [[ -d "$LOCAL_PROFILE" && ! -L "$LOCAL_PROFILE" && "$(CDPATH= cd -- "$LOCAL_PROFILE" && pwd -P)" == "$LOCAL_PROFILE" ]]; then
    rm -rf -- "$LOCAL_PROFILE/startupCache"
  elif [[ -e "$LOCAL_PROFILE" || -L "$LOCAL_PROFILE" ]]; then
    echo "[warn] local startup cache left in place: $LOCAL_PROFILE is not a plain folder" >&2
  fi
fi

# Modern Firefox (63+) ignores user_pref("app.update.enabled", false) and still prompts
# when updates are available or already staged (pending-elevate). On macOS, enforce the
# official Mozilla Enterprise Policy via user defaults (leaves Firefox.app codesign intact)
# and clear any stale staged update.mar/active-update.xml for this Firefox bundle.
if [[ "$(uname -s)" == "Darwin" && "${EGDESK_ALLOW_FIREFOX_AUTO_UPDATE:-0}" != "1" ]]; then
  defaults write org.mozilla.firefox EnterprisePoliciesEnabled -bool TRUE 2>/dev/null || true
  defaults write org.mozilla.firefox DisableAppUpdate -bool TRUE 2>/dev/null || true
  APP_BUNDLE="${FIREFOX%/Contents/MacOS/firefox}"
  APP_DIR_NO_EXT="${APP_BUNDLE%.app}"
  if [[ -n "$CACHE_HOME" && "$APP_BUNDLE" != "$FIREFOX" && "$APP_DIR_NO_EXT" != "$APP_BUNDLE" \
    && "$APP_DIR_NO_EXT" == /* && "$APP_DIR_NO_EXT" != *..* ]]; then
    UPDATES_BASE="$CACHE_HOME/Library/Caches/Mozilla/updates"
    STAGED_UPDATE_DIR="$UPDATES_BASE$APP_DIR_NO_EXT"
    if [[ -d "$STAGED_UPDATE_DIR" && ! -L "$STAGED_UPDATE_DIR" && "$(CDPATH= cd -- "$STAGED_UPDATE_DIR" && pwd -P)" == "$STAGED_UPDATE_DIR" ]]; then
      if [[ ! -L "$STAGED_UPDATE_DIR/active-update.xml" ]]; then
        rm -f -- "$STAGED_UPDATE_DIR/active-update.xml" 2>/dev/null || true
      fi
      if [[ -d "$STAGED_UPDATE_DIR/updates" && ! -L "$STAGED_UPDATE_DIR/updates" ]]; then
        rm -rf -- "$STAGED_UPDATE_DIR/updates/0" "$STAGED_UPDATE_DIR/updates/downloading" 2>/dev/null || true
      fi
    fi
  fi
fi

# codex-bridge(:${EGDESK_BRIDGE_PORT:-39218} — 터미널 PTY + codex chat/auth 백엔드) 미기동 시 자동 기동.
# 브리지가 없으면 overlay의 터미널 카드와 채팅 로그인이 전부 "오프라인"이 된다.
BRIDGE_STATE="$(node "$REPO_ROOT/helper/egdesk-ontology-http.mjs" --check-existing-bridge "$PROFILE")"
if [[ "$BRIDGE_STATE" == absent ]]; then
  NODE_VERSION="$(<"$REPO_ROOT/.node-version")"
  NODE_VERSION="${NODE_VERSION%$'\r'}"
  [[ "$NODE_VERSION" =~ ^24\.[0-9]+\.[0-9]+$ ]] || { echo "[ERROR] invalid Node version pin in $REPO_ROOT/.node-version" >&2; exit 1; }
  case "$(uname -s)" in Darwin) NODE_OS=darwin ;; Linux) NODE_OS=linux ;; *) echo "[ERROR] unsupported OS for pinned Node runtime" >&2; exit 1 ;; esac
  case "$(uname -m)" in arm64|aarch64) NODE_ARCH=arm64 ;; x86_64|amd64) NODE_ARCH=x64 ;; *) echo "[ERROR] unsupported CPU for pinned Node runtime" >&2; exit 1 ;; esac
  NODE_RUNTIME="$REPO_ROOT/.tmp/node-runtime/node-v${NODE_VERSION}-${NODE_OS}-${NODE_ARCH}/bin/node"
  if [[ ! -x "$NODE_RUNTIME" ]]; then
    echo "[ERROR] pinned Node runtime missing ($NODE_RUNTIME); run node scripts/install-egdesk-node.mjs before launching Firefox" >&2
    exit 1
  fi
  BRIDGE_LOG_DIR="${TMPDIR:-/tmp}"
  BRIDGE_LOG_DIR="${BRIDGE_LOG_DIR%/}"
  [[ -n "$BRIDGE_LOG_DIR" ]] || BRIDGE_LOG_DIR="/tmp"
  BRIDGE_LOG="$(mktemp "${BRIDGE_LOG_DIR}/egdesk-codex-bridge.log.XXXXXX")"
  echo "[info] codex-bridge not running — starting in background (log: $BRIDGE_LOG)"
  EGDESK_BRIDGE_APP_PRIORITY=on EGDESK_FIREFOX_PROFILE="$PROFILE" nohup "$SCRIPT_DIR/run-codex-bridge.sh" >> "$BRIDGE_LOG" 2>&1 &
elif [[ "$BRIDGE_STATE" == compatible ]]; then
  echo "[info] codex-bridge already running on :${EGDESK_BRIDGE_PORT:-39218}"
else
  echo "[ERROR] Existing bridge status could not be verified; no process was stopped" >&2
  exit 1
fi

echo "[info] Firefox: $FIREFOX"
echo "[info] Profile: $PROFILE"
echo "[info] Mode: $LAUNCH_MODE"
echo "[info] Start URL: $START_URL"

if [[ "$LAUNCH_MODE" == normal ]]; then
  echo "[info] Browser automation disabled; current overlay installed and session data retained"
  exec env -u MOZ_REMOTE_ALLOW_SYSTEM_ACCESS -u MOZ_MARIONETTE \
    "$FIREFOX" -profile "$PROFILE" --no-remote "$START_URL"
fi

echo "[info] Marionette: 127.0.0.1:$MARIONETTE_PORT"
echo "[info] Remote Agent: 127.0.0.1:$REMOTE_AGENT_PORT"
exec env MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 \
  "$FIREFOX" \
  -profile "$PROFILE" \
  --no-remote \
  --marionette \
  --remote-debugging-port "$REMOTE_AGENT_PORT" \
  --remote-allow-hosts localhost \
  "$START_URL"
