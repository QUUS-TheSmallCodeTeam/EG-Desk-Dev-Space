#!/usr/bin/env bash
# ==============================================================
#  EG-Desk firefox-ui-demo - macOS/Linux installer
# ==============================================================
set -euo pipefail

echo
echo "=== EG-Desk firefox-ui-demo installer ==="
echo

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname -- "$SCRIPT_DIR")"
OVERLAY_DIR="$REPO_ROOT/overlay"
TMP_CLONE=""
USERCHROME_TMP=""
CURRENT_OS="$(uname -s)"
TARGET_USER="${SUDO_USER:-$(id -un)}"

cleanup() {
  if [[ -n "${USERCHROME_TMP:-}" ]]; then
    rm -f -- "$USERCHROME_TMP" 2>/dev/null || true
  fi
  if [[ -n "${TMP_CLONE:-}" ]]; then
    rm -rf -- "$TMP_CLONE" 2>/dev/null || true
  fi
}

trap cleanup EXIT

init_tmp_clone() {
  local tmp_base="${TMPDIR:-/tmp}"
  tmp_base="${tmp_base%/}"
  [[ -n "$tmp_base" ]] || tmp_base="/tmp"
  TMP_CLONE="$(mktemp -d "${tmp_base}/egdesk-fx-autoconfig.XXXXXX")"
}

# -------- fx-autoconfig 고정 (RT-01·02) --------
# 설치할 때마다 다른 로더가 깔리지 않도록 커밋 하나를 받고, 복사할 파일 8개를
# SHA-256으로 확인한다. 하나라도 다르면 Firefox 폴더를 건드리기 전에 멈춘다.
# 값을 바꿀 때는 install.bat 과 scripts/verify-clean-profile-boot.mjs 의
# FX_AUTOCONFIG_PIN 도 함께 바꾼다(verify-clean-profile-boot.test.mjs 가 세 곳을 대조한다).
# EGDESK_FX_AUTOCONFIG_URL 로 받을 곳(사내 mirror 등)만 바꿀 수 있고, 커밋·해시 확인은 그대로다.
FXAC_URL="${EGDESK_FX_AUTOCONFIG_URL:-https://github.com/MrOtherGuy/fx-autoconfig.git}"
FXAC_COMMIT="dfdab5684faffc112b76ccb1d8cab7f75da0102c" # 2026-07-23, MPL-2.0
FXAC_SHA256="
program/config.js 80dc421264a3ea04275e1724b7b57234f89254e9582a6c17e9a911b65c3aa6d7
program/defaults/pref/config-prefs.js 6bfd2ed139d18ff5178e0fc62a3b4058540ddbeba3adc912c0d69edb70c17ece
profile/chrome/utils/boot.sys.mjs 1f0b37d765c7b10b963a465a62a420059e334a18b6b48bd8c09059837e676106
profile/chrome/utils/chrome.manifest d80557b7bdd46f91f0d249f25f1bf66ed83f8c9e620cd0c9334029e4826924d0
profile/chrome/utils/fs.sys.mjs 1d6302c5484dc914e43685740937f1d89908099f835e53f532338822c31b08af
profile/chrome/utils/module_loader.mjs e7fca8757159751df080e5cbfcd27b508d98c5cdfd6434ea14247832418d1f63
profile/chrome/utils/uc_api.sys.mjs dc7547aecbaac67da94b54e353f8e306a0ca01b2a461e106cc88c63a2e210cac
profile/chrome/utils/utils.sys.mjs 3fb7c9799864ee01428722939f324acea1e6065cb63a9298e7bbc59e5adbd96a
"
FXAC_UTILS="boot.sys.mjs chrome.manifest fs.sys.mjs module_loader.mjs uc_api.sys.mjs utils.sys.mjs"

usage() {
  cat <<'USAGE'
사용법:
  sudo ./install.sh                 EG-Desk overlay 와 고정된 fx-autoconfig 로더를 설치
  ./install.sh --check-loader       로더만 받아 커밋·SHA-256을 확인하고 끝냄 (Firefox·프로필은 건드리지 않음)
USAGE
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

validate_fxac_url() {
  local url="$1"
  if [[ -z "$url" || "$url" == -* ]]; then
    return 1
  fi
  case "$url" in
    ext::*|fd::*) return 1 ;;
  esac
  if [[ "$url" == *$'\n'* || "$url" == *$'\r'* || "$url" == *[[:space:]]* ]]; then
    return 1
  fi
  return 0
}

safe_git() {
  git -c protocol.ext.allow=never -c core.fsmonitor=false -c core.hooksPath=/dev/null "$@"
}

# 지정 커밋만 얕게 받는다. 서버가 커밋 지정 받기를 거절하면 전체 기록을 받은 뒤 그 커밋으로 간다.
# core.autocrlf=false 로 받아 저장소의 바이트 그대로 둔다(해시 비교가 OS 설정에 흔들리지 않게).
fetch_pinned_loader() {
  local dest="$1" actual
  if ! validate_fxac_url "$FXAC_URL"; then
    echo "[ERROR] 잘못된 EGDESK_FX_AUTOCONFIG_URL 값입니다: $FXAC_URL" >&2
    return 1
  fi
  command -v git >/dev/null 2>&1 || { echo "[ERROR] git 이 PATH 에 없습니다." >&2; return 1; }
  safe_git -c init.defaultBranch=main init -q -- "$dest" || { echo "[ERROR] 임시 저장소를 만들 수 없습니다: $dest" >&2; return 1; }
  safe_git -C "$dest" config core.autocrlf false
  safe_git -C "$dest" remote add origin -- "$FXAC_URL"
  echo "[step] Fetching MrOtherGuy/fx-autoconfig at ${FXAC_COMMIT:0:7} ..."
  if ! GIT_TERMINAL_PROMPT=0 safe_git -C "$dest" fetch -q --depth=1 origin "$FXAC_COMMIT" >/dev/null 2>&1; then
    echo "[info] 커밋 지정 받기를 쓸 수 없어 전체 기록을 받습니다 ..."
    GIT_TERMINAL_PROMPT=0 safe_git -C "$dest" fetch -q origin >/dev/null 2>&1 \
      || { echo "[ERROR] fx-autoconfig 를 받지 못했습니다 (네트워크 또는 $FXAC_URL 확인)." >&2; return 1; }
  fi
  safe_git -C "$dest" -c advice.detachedHead=false checkout -q "$FXAC_COMMIT" >/dev/null 2>&1 \
    || { echo "[ERROR] 고정 커밋 $FXAC_COMMIT 을 찾을 수 없습니다." >&2; return 1; }
  actual="$(safe_git -C "$dest" rev-parse HEAD)"
  if [[ "$actual" != "$FXAC_COMMIT" ]]; then
    echo "[ERROR] fx-autoconfig 커밋이 고정값과 다릅니다: $actual (기대값 $FXAC_COMMIT)" >&2
    return 1
  fi
}

verify_pinned_loader() {
  local dir="$1" rel expected actual listing
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
    echo "[ERROR] SHA-256 도구(sha256sum 또는 shasum)가 없어 로더를 확인할 수 없습니다." >&2
    return 1
  fi
  while read -r rel expected; do
    [[ -n "$rel" ]] || continue
    if [[ ! -f "$dir/$rel" ]] || [[ -L "$dir/$rel" ]]; then
      echo "[ERROR] 고정 로더 파일이 없습니다: $rel" >&2
      return 1
    fi
    actual="$(sha256_of "$dir/$rel")"
    if [[ "$actual" != "$expected" ]]; then
      echo "[ERROR] 로더 파일 SHA-256 이 고정값과 다릅니다: $rel" >&2
      echo "        받은 값 $actual" >&2
      echo "        고정값 $expected" >&2
      return 1
    fi
  done <<EOF
$FXAC_SHA256
EOF
  # profile/chrome 에 통째로 복사하는 utils 폴더에는 확인한 6개 파일만 있어야 한다.
  if [[ ! -d "$dir/profile/chrome/utils" || -L "$dir/profile/chrome/utils" ]]; then
    echo "[ERROR] 로더 utils 폴더가 정상 디렉터리가 아닙니다." >&2
    return 1
  fi
  listing="$(ls -A "$dir/profile/chrome/utils" | LC_ALL=C sort | tr '\n' ' ')"
  if [[ "$listing" != "$FXAC_UTILS " ]]; then
    echo "[ERROR] 로더 utils 폴더 구성이 고정값과 다릅니다: $listing" >&2
    return 1
  fi
  echo "[info] fx-autoconfig ${FXAC_COMMIT:0:7} (2026-07-23) 확인: 파일 8개 SHA-256 일치"
}

if (( $# > 1 )); then
  echo "[ERROR] 불필요한 인자가 전달되었습니다: $*" >&2
  usage
  exit 2
fi

case "${1:-}" in
  "") ;;
  --check-loader)
    if ! validate_fxac_url "$FXAC_URL"; then
      echo "[ERROR] 잘못된 EGDESK_FX_AUTOCONFIG_URL 값입니다: $FXAC_URL" >&2
      exit 1
    fi
    init_tmp_clone
    fetch_pinned_loader "$TMP_CLONE"
    verify_pinned_loader "$TMP_CLONE"
    echo "[ok] 로더 확인만 했습니다. Firefox 설치 폴더와 프로필은 바꾸지 않았습니다."
    exit 0
    ;;
  -h|--help)
    usage
    exit 0
    ;;
  *)
    echo "[ERROR] 알 수 없는 옵션: $1" >&2
    usage
    exit 2
    ;;
esac

refuse_symlink_or_non_dir() {
  local target="$1"
  if [[ -L "$target" ]]; then
    echo "[ERROR] 심볼릭 링크 경로는 거부합니다: $target" >&2
    exit 1
  fi
  if [[ -e "$target" && ! -d "$target" ]]; then
    echo "[ERROR] 디렉터리가 아닌 경로입니다: $target" >&2
    exit 1
  fi
}

refuse_symlink_chain_under() {
  local base="$1" rel="$2" cur="$1" rest="$2" seg=""
  refuse_symlink_or_non_dir "$base"
  while [[ -n "$rest" ]]; do
    seg="${rest%%/*}"
    if [[ "$seg" == "$rest" ]]; then rest=""; else rest="${rest#*/}"; fi
    [[ -z "$seg" ]] && continue
    cur="${cur}/${seg}"
    refuse_symlink_or_non_dir "$cur"
  done
}

refuse_symlink_entry() {
  local target="$1"
  if [[ -L "$target" ]]; then
    echo "[ERROR] 심볼릭 링크 파일은 덮어쓰지 않습니다: $target" >&2
    exit 1
  fi
}

assert_no_symlinks_under() {
  local dir="$1"
  [[ -d "$dir" ]] || return 0
  if [[ -L "$dir" ]]; then
    echo "[ERROR] 심볼릭 링크 디렉터리는 거부합니다: $dir" >&2
    exit 1
  fi
  if [[ -n "$(find "$dir" -type l -print -quit 2>/dev/null)" ]]; then
    echo "[ERROR] 대상 폴더 안에 심볼릭 링크가 있어 설치를 중단합니다: $dir" >&2
    exit 1
  fi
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

# -------- Firefox 인스톨 디렉터리 탐지 --------
FF_INSTALL=""
case "$CURRENT_OS" in
  Darwin)
    if [[ -d "/Applications/Firefox.app/Contents/Resources" && ! -L "/Applications/Firefox.app/Contents/Resources" ]]; then
      FF_INSTALL="/Applications/Firefox.app/Contents/Resources"
      refuse_symlink_or_non_dir "$(dirname -- "$FF_INSTALL")"
      refuse_symlink_or_non_dir "$(dirname -- "$(dirname -- "$FF_INSTALL")")"
    elif [[ -d "$TARGET_HOME/Applications/Firefox.app/Contents/Resources" && ! -L "$TARGET_HOME/Applications/Firefox.app/Contents/Resources" ]]; then
      refuse_symlink_chain_under "$TARGET_HOME" "Applications/Firefox.app/Contents/Resources"
      FF_INSTALL="$TARGET_HOME/Applications/Firefox.app/Contents/Resources"
    fi
    refuse_symlink_chain_under "$TARGET_HOME" "Library/Application Support/Firefox/Profiles"
    FF_PROFILES_ROOT="$TARGET_HOME/Library/Application Support/Firefox/Profiles"
    ;;
  Linux)
    if [[ -d "/usr/lib/firefox" && ! -L "/usr/lib/firefox" ]]; then
      FF_INSTALL="/usr/lib/firefox"
    elif [[ -d "/opt/firefox" && ! -L "/opt/firefox" ]]; then
      FF_INSTALL="/opt/firefox"
    elif [[ -d "/usr/lib64/firefox" && ! -L "/usr/lib64/firefox" ]]; then
      FF_INSTALL="/usr/lib64/firefox"
    fi
    refuse_symlink_chain_under "$TARGET_HOME" ".mozilla/firefox"
    FF_PROFILES_ROOT="$TARGET_HOME/.mozilla/firefox"
    ;;
  *)
    echo "[ERROR] Unsupported OS: $CURRENT_OS" >&2
    exit 1
    ;;
esac

if [[ -z "$FF_INSTALL" || -L "$FF_INSTALL" || ! -d "$FF_INSTALL" ]]; then
  echo "[ERROR] Firefox 인스톨 디렉터리를 찾을 수 없습니다." >&2
  echo "        macOS: /Applications/Firefox.app/Contents/Resources" >&2
  echo "               $TARGET_HOME/Applications/Firefox.app/Contents/Resources" >&2
  echo "        Linux: /usr/lib/firefox, /opt/firefox, /usr/lib64/firefox" >&2
  exit 1
fi
echo "[info] Firefox install: $FF_INSTALL"
echo "[info] Target user: $TARGET_USER"

# -------- 프로필 탐지 --------
if [[ ! -d "$FF_PROFILES_ROOT" || -L "$FF_PROFILES_ROOT" ]]; then
  echo "[ERROR] Firefox 프로필 루트 없음: $FF_PROFILES_ROOT" >&2
  echo "        Firefox 를 한 번 이상 실행해 프로필 생성." >&2
  exit 1
fi

FF_PROFILE=""
for d in "$FF_PROFILES_ROOT"/*.default-release "$FF_PROFILES_ROOT"/*.default; do
  if [[ -L "$d" ]]; then
    refuse_symlink_or_non_dir "$d"
  fi
  if [[ -d "$d" && ! -L "$d" ]]; then
    FF_PROFILE="$d"
    break
  fi
done

if [[ -z "$FF_PROFILE" ]]; then
  echo "[ERROR] default-release / default 프로필 없음." >&2
  exit 1
fi
echo "[info] Firefox profile: $FF_PROFILE"

# -------- git 확인 --------
command -v git >/dev/null 2>&1 || {
  echo "[ERROR] git 이 PATH 에 없습니다." >&2
  exit 1
}

# -------- 권한 체크 (시스템 Firefox 인스톨일 때만 sudo 필요) --------
if [[ ! -w "$FF_INSTALL" ]] && [[ "$(id -u)" -ne 0 ]]; then
  echo "[ERROR] Firefox 인스톨 디렉터리에 쓰기 권한이 없습니다: $FF_INSTALL" >&2
  echo "        sudo ./install.sh" >&2
  exit 1
fi

# -------- 대상 경로 심볼릭 링크 사전 검사 --------
refuse_symlink_entry "$FF_INSTALL/config.js"
refuse_symlink_or_non_dir "$FF_INSTALL/defaults"
refuse_symlink_or_non_dir "$FF_INSTALL/defaults/pref"
refuse_symlink_entry "$FF_INSTALL/defaults/pref/config-prefs.js"
refuse_symlink_or_non_dir "$FF_PROFILE/chrome"
refuse_symlink_or_non_dir "$FF_PROFILE/chrome/utils"
refuse_symlink_or_non_dir "$FF_PROFILE/chrome/JS"
refuse_symlink_or_non_dir "$FF_PROFILE/chrome/CSS"
refuse_symlink_or_non_dir "$FF_PROFILE/chrome/resources"
refuse_symlink_entry "$FF_PROFILE/chrome/userChrome.css"
assert_no_symlinks_under "$FF_PROFILE/chrome/utils"
assert_no_symlinks_under "$FF_PROFILE/chrome/JS"
assert_no_symlinks_under "$FF_PROFILE/chrome/CSS"
assert_no_symlinks_under "$FF_PROFILE/chrome/resources"

# -------- fx-autoconfig 받기 (고정 커밋 + SHA-256 확인) --------
# 확인에 실패하면 아래 복사 단계 전에 멈춘다.
init_tmp_clone
fetch_pinned_loader "$TMP_CLONE"
verify_pinned_loader "$TMP_CLONE"

# -------- bootstrap → 인스톨 디렉터리 --------
echo "[step] Installing bootstrap into Firefox install dir ..."
cp -- "$TMP_CLONE/program/config.js" "$FF_INSTALL/config.js"
mkdir -p -- "$FF_INSTALL/defaults/pref"
cp -- "$TMP_CLONE/program/defaults/pref/config-prefs.js" "$FF_INSTALL/defaults/pref/config-prefs.js"

# -------- loader + overlay → 프로필 chrome/ --------
echo "[step] Installing loader into profile/chrome ..."
mkdir -p -- "$FF_PROFILE/chrome/JS" "$FF_PROFILE/chrome/CSS" "$FF_PROFILE/chrome/resources"
cp -R -- "$TMP_CLONE/profile/chrome/utils" "$FF_PROFILE/chrome/"

echo "[step] Copying EG-Desk overlay ..."
cp -- "$OVERLAY_DIR"/JS/*.uc.js "$FF_PROFILE/chrome/JS/"
cp -- "$OVERLAY_DIR"/CSS/*.uc.css "$FF_PROFILE/chrome/CSS/"
cp -R -- "$OVERLAY_DIR"/resources/. "$FF_PROFILE/chrome/resources/"

# -------- userChrome.css (CSS import) --------
USERCHROME="$FF_PROFILE/chrome/userChrome.css"
refuse_symlink_entry "$USERCHROME"
USERCHROME_TMP="$(mktemp "$FF_PROFILE/chrome/.userChrome.XXXXXX")"
{
  echo "/* Auto-generated by EG-Desk installer */"
  shopt -s nullglob
  for f in "$FF_PROFILE"/chrome/CSS/*.uc.css; do
    [[ -f "$f" && ! -L "$f" ]] || continue
    name="$(basename -- "$f")"
    printf '@import url("CSS/%s");\n' "$name"
  done
  shopt -u nullglob
} > "$USERCHROME_TMP"
chmod 0644 "$USERCHROME_TMP"
mv -f -- "$USERCHROME_TMP" "$USERCHROME"
USERCHROME_TMP=""

# -------- 소유권 복구 (root 가 만든 파일을 user 프로필로) --------
chown -RP -- "$TARGET_USER" "$FF_PROFILE/chrome" 2>/dev/null || true

cat <<EOF

=== Install complete ===

설치한 로더: fx-autoconfig ${FXAC_COMMIT:0:7} (2026-07-23 고정, SHA-256 확인)

Firefox 를 완전히 종료하고 다시 실행한 뒤:
  1) about:config 에서 toolkit.legacyUserProfileCustomizations.stylesheets = true
  2) about:support 에서 "Clear startup cache..." 버튼 클릭
  3) Firefox 재시작

책상 화면의 위쪽에 '보드 목록'과 '미니맵', 왼쪽에 '파일' 단추가 보이면 성공.
온톨로지 화면은 책상 도구 모음의 '새 카드'에서 '기억 지도'로 엽니다.
내용은 로컬 브리지가 이 프로필에 연결돼 있어야 보입니다.

제거: sudo ./uninstall.sh
EOF
