#!/usr/bin/env bash
set -euo pipefail

echo
echo "=== EG-Desk firefox-ui-demo uninstaller ==="
echo

CURRENT_OS="$(uname -s)"
TARGET_USER="${SUDO_USER:-$(id -un)}"

refuse_symlink() {
  local target="$1"
  if [[ -L "$target" ]]; then
    echo "[ERROR] 심볼릭 링크 경로는 삭제하지 않습니다: $target" >&2
    exit 1
  fi
}

refuse_symlink_chain_under() {
  local base="$1" rel="$2" cur="$1" rest="$2" seg=""
  refuse_symlink "$base"
  while [[ -n "$rest" ]]; do
    seg="${rest%%/*}"
    if [[ "$seg" == "$rest" ]]; then rest=""; else rest="${rest#*/}"; fi
    [[ -z "$seg" ]] && continue
    cur="${cur}/${seg}"
    refuse_symlink "$cur"
  done
}

resolve_home_dir() {
  local user="$1"
  if [[ ! "$user" =~ ^[A-Za-z0-9._-]+$ ]] || [[ "$user" == "." || "$user" == ".." || "$user" == -* ]]; then
    return 1
  fi
  case "$CURRENT_OS" in
    Darwin)
      dscl . -read "/Users/$user" NFSHomeDirectory 2>/dev/null \
        | awk '/^NFSHomeDirectory:[[:space:]]*/ { sub(/^NFSHomeDirectory:[[:space:]]*/, ""); print; exit }'
      ;;
    Linux)
      if command -v getent >/dev/null 2>&1; then
        getent passwd "$user" | cut -d: -f6
      elif [[ -r /etc/passwd ]]; then
        awk -F: -v u="$user" '$1 == u { print $6; exit }' /etc/passwd
      else
        return 1
      fi
      ;;
    *)
      return 1
      ;;
  esac
}

TARGET_HOME="$(resolve_home_dir "$TARGET_USER" || true)"
if [[ -z "$TARGET_HOME" || "$TARGET_HOME" != /* || "$TARGET_HOME" == "/" || -L "$TARGET_HOME" || ! -d "$TARGET_HOME" ]]; then
  echo "[ERROR] 사용자 홈 디렉터리를 확인할 수 없습니다: $TARGET_USER" >&2
  exit 1
fi

FF_INSTALL=""
case "$CURRENT_OS" in
  Darwin)
    if [[ -d "/Applications/Firefox.app/Contents/Resources" && ! -L "/Applications/Firefox.app/Contents/Resources" ]]; then
      FF_INSTALL="/Applications/Firefox.app/Contents/Resources"
      refuse_symlink "$(dirname -- "$FF_INSTALL")"
      refuse_symlink "$(dirname -- "$(dirname -- "$FF_INSTALL")")"
    elif [[ -d "$TARGET_HOME/Applications/Firefox.app/Contents/Resources" && ! -L "$TARGET_HOME/Applications/Firefox.app/Contents/Resources" ]]; then
      refuse_symlink_chain_under "$TARGET_HOME" "Applications/Firefox.app/Contents/Resources"
      FF_INSTALL="$TARGET_HOME/Applications/Firefox.app/Contents/Resources"
    fi
    refuse_symlink_chain_under "$TARGET_HOME" "Library/Application Support/Firefox/Profiles"
    FF_PROFILES_ROOT="$TARGET_HOME/Library/Application Support/Firefox/Profiles"
    ;;
  Linux)
    for cand in /usr/lib/firefox /opt/firefox /usr/lib64/firefox; do
      if [[ -d "$cand" && ! -L "$cand" ]]; then
        FF_INSTALL="$cand"
        break
      fi
    done
    refuse_symlink_chain_under "$TARGET_HOME" ".mozilla/firefox"
    FF_PROFILES_ROOT="$TARGET_HOME/.mozilla/firefox"
    ;;
  *)
    echo "[ERROR] Unsupported OS" >&2
    exit 1
    ;;
esac

if [[ -z "${FF_INSTALL:-}" || "$FF_INSTALL" != /* || "$FF_INSTALL" == "/" || -L "$FF_INSTALL" || ! -d "$FF_INSTALL" ]]; then
  echo "[ERROR] Firefox 인스톨 디렉터리를 찾을 수 없습니다." >&2
  exit 1
fi

if [[ ! -w "$FF_INSTALL" ]] && [[ "$(id -u)" -ne 0 ]]; then
  echo "[ERROR] sudo ./uninstall.sh" >&2
  exit 1
fi

refuse_symlink "$FF_INSTALL/config.js"
refuse_symlink "$FF_INSTALL/defaults"
refuse_symlink "$FF_INSTALL/defaults/pref"
refuse_symlink "$FF_INSTALL/defaults/pref/config-prefs.js"

FF_PROFILE=""
if [[ -d "$FF_PROFILES_ROOT" && ! -L "$FF_PROFILES_ROOT" ]]; then
  for d in "$FF_PROFILES_ROOT"/*.default-release "$FF_PROFILES_ROOT"/*.default; do
    if [[ -L "$d" ]]; then
      refuse_symlink "$d"
    fi
    if [[ -d "$d" && ! -L "$d" ]]; then
      FF_PROFILE="$d"
      break
    fi
  done
elif [[ -L "$FF_PROFILES_ROOT" ]]; then
  echo "[ERROR] Firefox 프로필 루트가 심볼릭 링크입니다: $FF_PROFILES_ROOT" >&2
  exit 1
fi

if [[ -n "$FF_PROFILE" ]]; then
  if [[ "$FF_PROFILE" != /* || "$FF_PROFILE" == "/" ]]; then
    echo "[ERROR] 안전하지 않은 프로필 경로입니다: $FF_PROFILE" >&2
    exit 1
  fi
  refuse_symlink "$FF_PROFILE"
  refuse_symlink "$FF_PROFILE/chrome"
  refuse_symlink "$FF_PROFILE/chrome/utils"
  refuse_symlink "$FF_PROFILE/chrome/JS"
  refuse_symlink "$FF_PROFILE/chrome/CSS"
  refuse_symlink "$FF_PROFILE/chrome/userChrome.css"
  if [[ -d "$FF_PROFILE/chrome/utils" && -n "$(find "$FF_PROFILE/chrome/utils" -type l -print -quit 2>/dev/null)" ]]; then
    echo "[ERROR] utils 폴더 안에 심볼릭 링크가 있어 제거를 중단합니다: $FF_PROFILE/chrome/utils" >&2
    exit 1
  fi
fi

echo "[step] Removing bootstrap ..."
rm -f -- "$FF_INSTALL/config.js"
rm -f -- "$FF_INSTALL/defaults/pref/config-prefs.js"

if [[ -n "$FF_PROFILE" ]]; then
  echo "[step] Removing chrome/ overlays from: $FF_PROFILE"
  if [[ -d "$FF_PROFILE/chrome/utils" && ! -L "$FF_PROFILE/chrome/utils" ]]; then
    rm -rf -- "$FF_PROFILE/chrome/utils"
  fi
  shopt -s nullglob
  if [[ -d "$FF_PROFILE/chrome/JS" && ! -L "$FF_PROFILE/chrome/JS" ]]; then
    for f in "$FF_PROFILE/chrome/JS/eg-desk-"*.uc.js; do
      [[ -L "$f" ]] || rm -f -- "$f"
    done
  fi
  if [[ -d "$FF_PROFILE/chrome/CSS" && ! -L "$FF_PROFILE/chrome/CSS" ]]; then
    for f in "$FF_PROFILE/chrome/CSS/eg-desk-"*.uc.css; do
      [[ -L "$f" ]] || rm -f -- "$f"
    done
  fi
  shopt -u nullglob
  rm -f -- "$FF_PROFILE/chrome/userChrome.css"
fi

echo
echo "=== Uninstall complete ==="
