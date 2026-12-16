#!/usr/bin/env python3
"""EGDesk Chat UI Phase 1 개선 패치 적용 스크립트 (격리 프로필 전용, 기본 dry-run).

변경 사항:
1. 아바타 색상/이니셜 유틸 함수 추가
2. 시간 포맷 유틸 함수 추가
3. 채팅방 목록에 아바타 + 시간 표시
4. 메시지 버블에 타임스탬프 + 그룹핑

Usage:
  python3 apply-chat-patch.py --profile <isolated-profile-dir> [--apply]

Dry-run by default; --apply is required to write files.
Live Firefox and EG-Desk user directories are always refused.
"""
import json
import os
import stat
import sys

# ============================================================
# PATCH 1: 유틸 함수 추가 (SELF_MEMBER 뒤에)
# ============================================================
SELF_MEMBER_ANCHOR = "  const SELF_MEMBER = '나';"

UTIL_FUNCTIONS = """
  const AVATAR_COLORS = [
    '#2D5A7B', '#6B4C8A', '#2F6F45', '#8C5E2C', '#7B2D5A',
    '#3D6B6B', '#5A4B82', '#6B7B2D', '#825A3D', '#2D6B5A',
  ];
  function getAvatarColor(name) {
    if (!name) return AVATAR_COLORS[0];
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
  }
  function getAvatarInitial(name) {
    if (!name) return '?';
    return name.charAt(0).toUpperCase();
  }
  function formatRelativeTime(timestamp) {
    if (!timestamp) return '';
    const now = Date.now();
    const diff = now - timestamp;
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return '방금';
    if (minutes < 60) return minutes + '분 전';
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + '시간 전';
    const days = Math.floor(hours / 24);
    if (days < 7) return days + '일 전';
    const date = new Date(timestamp);
    return (date.getMonth() + 1) + '/' + date.getDate();
  }
  function formatMessageTime(timestamp) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const h = date.getHours();
    const m = String(date.getMinutes()).padStart(2, '0');
    const period = h < 12 ? '오전' : '오후';
    const hour12 = h % 12 || 12;
    return period + ' ' + hour12 + ':' + m;
  }
  function getThreadAvatar(thread) {
    if (thread.type === 'group') return { initial: thread.title.charAt(0), color: '#3D6B6B' };
    const peer = (thread.participants || []).find((n) => n !== SELF_MEMBER) || thread.title;
    return { initial: getAvatarInitial(peer), color: getAvatarColor(peer) };
  }
  function getLastMessageTime(thread) {
    const last = thread.messages[thread.messages.length - 1];
    return last?.createdAt ? formatRelativeTime(last.createdAt) : '';
  }
"""

# ============================================================
# PATCH 2: 채팅방 목록 아이템에 아바타 + 시간 추가
# ============================================================
OLD_THREAD_ITEM = """          item.append(
            el('div', { class: 'egd-codex-thread-item-row' },
              el('div', { class: 'egd-codex-thread-title' }, thread.title),
              el('div', { class: 'egd-codex-thread-item-actions' },
                thread.unreadCount > 0
                  ? el('span', { class: 'egd-codex-thread-unread' }, String(thread.unreadCount))
                  : null,
                el('button', {
                  class: `egd-codex-thread-menu-trigger${threadMenuOpen ? ' egd-codex-thread-menu-trigger-active' : ''}`,
                  title: '채팅방 메뉴',
                  onclick: (ev) => {
                    ev.stopPropagation();
                    codexBridge.toggleThreadMenu(thread.id, ev.currentTarget);
                  },
                }, '⋯'),
              ),
            ),
            el('div', { class: 'egd-codex-thread-preview' }, codexThreadPreview(thread)),
          );"""

NEW_THREAD_ITEM = """          const avatar = getThreadAvatar(thread);
          const avatarEl = el('div', {
            class: 'egd-codex-thread-avatar',
            style: `background:${avatar.color}`,
          }, avatar.initial);
          item.append(
            el('div', { class: 'egd-codex-thread-item-row' },
              avatarEl,
              el('div', { class: 'egd-codex-thread-item-content' },
                el('div', { class: 'egd-codex-thread-item-top' },
                  el('div', { class: 'egd-codex-thread-title' }, thread.title),
                  el('div', { class: 'egd-codex-thread-time' }, getLastMessageTime(thread)),
                ),
                el('div', { class: 'egd-codex-thread-item-bottom' },
                  el('div', { class: 'egd-codex-thread-preview' }, codexThreadPreview(thread)),
                  el('div', { class: 'egd-codex-thread-item-actions' },
                    thread.unreadCount > 0
                      ? el('span', { class: 'egd-codex-thread-unread' }, String(thread.unreadCount))
                      : null,
                    el('button', {
                      class: `egd-codex-thread-menu-trigger${threadMenuOpen ? ' egd-codex-thread-menu-trigger-active' : ''}`,
                      title: '채팅방 메뉴',
                      onclick: (ev) => {
                        ev.stopPropagation();
                        codexBridge.toggleThreadMenu(thread.id, ev.currentTarget);
                      },
                    }, '⋯'),
                  ),
                ),
              ),
            ),
          );"""

# ============================================================
# PATCH 3: 메시지 버블에 타임스탬프 + 그룹핑
# ============================================================
OLD_MESSAGE_LOOP = """        } else {
          for (const message of activeThread.messages) {
            const content = el('div', { class: 'egd-codex-bubble-content egd-codex-richtext' });
            appendLinkedText(content, message.content || (message.status === 'streaming' ? '…' : ''));
            const bubble = el('div', {
              class: `egd-codex-bubble egd-codex-bubble-${message.role}${message.status === 'error' ? ' egd-codex-bubble-error' : ''}`,
            },
            el('div', { class: 'egd-codex-bubble-role' }, codexMessageRoleLabel(message.role)),
            content,
            );
            if (message.role === 'user') {
              bubble.appendChild(el('div', { class: 'egd-codex-bubble-read' }, codexReadMeta(message, activeThread)));
            }
            if (message.status === 'streaming' && message.role === 'assistant') {
              bubble.appendChild(el('div', { class: 'egd-codex-streaming' }, '응답 생성 중…'));
            }
            messages.appendChild(el('div', {
              class: `egd-codex-message-row egd-codex-message-row-${message.role || 'assistant'}`,
            }, bubble));
          }
        }"""

NEW_MESSAGE_LOOP = """        } else {
          let prevRole = null;
          let prevTime = 0;
          for (let mi = 0; mi < activeThread.messages.length; mi++) {
            const message = activeThread.messages[mi];
            const nextMsg = activeThread.messages[mi + 1];
            const sameRoleAsPrev = message.role === prevRole;
            const sameRoleAsNext = nextMsg && nextMsg.role === message.role;
            const timeDiff = message.createdAt - prevTime;
            const isGrouped = sameRoleAsPrev && timeDiff < 60000;
            const content = el('div', { class: 'egd-codex-bubble-content egd-codex-richtext' });
            appendLinkedText(content, message.content || (message.status === 'streaming' ? '…' : ''));
            const bubble = el('div', {
              class: `egd-codex-bubble egd-codex-bubble-${message.role}${message.status === 'error' ? ' egd-codex-bubble-error' : ''}${isGrouped ? ' egd-codex-bubble-grouped' : ''}`,
            });
            if (!isGrouped) {
              bubble.appendChild(el('div', { class: 'egd-codex-bubble-role' }, codexMessageRoleLabel(message.role)));
            }
            bubble.appendChild(content);
            const showTime = !sameRoleAsNext || (nextMsg && (nextMsg.createdAt - message.createdAt) >= 60000);
            if (showTime && message.createdAt) {
              bubble.appendChild(el('div', { class: 'egd-codex-bubble-time' }, formatMessageTime(message.createdAt)));
            }
            if (message.role === 'user') {
              bubble.appendChild(el('div', { class: 'egd-codex-bubble-read' }, codexReadMeta(message, activeThread)));
            }
            if (message.status === 'streaming' && message.role === 'assistant') {
              bubble.appendChild(el('div', { class: 'egd-codex-streaming' }, '응답 생성 중…'));
            }
            const row = el('div', {
              class: `egd-codex-message-row egd-codex-message-row-${message.role || 'assistant'}${isGrouped ? ' egd-codex-message-row-grouped' : ''}`,
            }, bubble);
            messages.appendChild(row);
            prevRole = message.role;
            prevTime = message.createdAt || 0;
          }
        }"""

# ============================================================
# PATCH 4: CSS 추가
# ============================================================
CSS_PATCH = """
/* === Phase 1 Chat UI 개선 === */
.egd-codex-thread-avatar {
  flex-shrink: 0;
  width: 36px;
  height: 36px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  font-weight: 700;
  color: #fff;
  line-height: 1;
}
.egd-codex-thread-item-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.egd-codex-thread-item-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.egd-codex-thread-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.egd-codex-thread-time {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--egd-on-surface-variant);
  white-space: nowrap;
}
.egd-codex-thread-item-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.egd-codex-thread-item-bottom .egd-codex-thread-preview {
  flex: 1;
  min-width: 0;
}
.egd-codex-thread-item-bottom .egd-codex-thread-item-actions {
  flex-shrink: 0;
}
.egd-codex-bubble-grouped {
  padding-top: 2px;
}
.egd-codex-bubble-time {
  margin-top: 4px;
  font-size: 9px;
  color: var(--egd-on-surface-variant);
}
.egd-codex-message-row-grouped {
  margin-top: -6px;
}
"""


def _normalize_for_platform(p: str) -> str:
    return p.lower() if sys.platform in ("darwin", "win32") else p


def _is_ancestor(candidate: str, target: str) -> bool:
    cand = _normalize_for_platform(candidate)
    tgt = _normalize_for_platform(target)
    return cand == tgt or tgt.startswith(cand.rstrip(os.sep) + os.sep)


def _resolve_homes() -> list[str]:
    candidates: list[str] = []
    for raw in (os.environ.get("HOME"), os.path.expanduser("~")):
        if isinstance(raw, str) and os.path.isabs(raw):
            candidates.append(os.path.abspath(raw))
            try:
                candidates.append(os.path.realpath(raw))
            except OSError:
                pass
    try:
        import pwd

        pw_dir = pwd.getpwuid(os.getuid()).pw_dir
        if isinstance(pw_dir, str) and os.path.isabs(pw_dir):
            candidates.append(os.path.abspath(pw_dir))
            try:
                candidates.append(os.path.realpath(pw_dir))
            except OSError:
                pass
    except Exception:
        pass
    seen: list[str] = []
    for item in candidates:
        if item not in seen:
            seen.append(item)
    return seen


def _canonical_with_missing_suffix(abs_path: str) -> str:
    cur = abs_path
    suffix: list[str] = []
    while True:
        if os.path.lexists(cur):
            real_base = os.path.realpath(cur)
            return os.path.join(real_base, *reversed(suffix)) if suffix else real_base
        parent = os.path.dirname(cur)
        if parent == cur:
            return abs_path
        suffix.append(os.path.basename(cur))
        cur = parent


def is_live_user_app_data_path(target_path: str) -> bool:
    canonical = _canonical_with_missing_suffix(os.path.abspath(target_path))
    rel_dirs = (
        ("Library", "Application Support", "eg-desk"),
        ("Library", "Application Support", "Firefox"),
        (".mozilla", "firefox"),
        ("AppData", "Roaming", "Mozilla", "Firefox"),
        ("AppData", "Roaming", "eg-desk"),
        ("AppData", "Local", "eg-desk"),
    )
    for home in _resolve_homes():
        for parts in rel_dirs:
            raw_dir = os.path.join(home, *parts)
            for probe in (os.path.abspath(raw_dir), os.path.realpath(raw_dir)):
                if _is_ancestor(probe, canonical):
                    return True
    return False


def _is_macos_system_root_symlink(prefix: str) -> bool:
    if sys.platform != "darwin":
        return False
    if prefix == "/tmp":
        return os.path.islink("/tmp") and os.path.realpath("/tmp") == "/private/tmp"
    if prefix == "/var":
        return os.path.islink("/var") and os.path.realpath("/var") == "/private/var"
    return False


def _check_prefixes_no_symlink(path_str: str) -> None:
    drive, tail = os.path.splitdrive(path_str)
    parts = [p for p in tail.split(os.sep) if p]
    cur = (drive + os.sep) if path_str.startswith(os.sep) or drive else ""
    for part in parts:
        cur = os.path.join(cur, part) if cur else part
        if _is_macos_system_root_symlink(cur):
            continue
        try:
            st = os.lstat(cur)
        except FileNotFoundError:
            break
        if stat.S_ISLNK(st.st_mode):
            raise ValueError(f"Refusing symlink or symlink ancestor: {path_str}")


def assert_safe_path(raw_path: str, label: str) -> str:
    if not isinstance(raw_path, str) or not raw_path or "\x00" in raw_path or "\r" in raw_path or "\n" in raw_path:
        raise ValueError(f"{label} must be a valid non-empty path")
    if len(raw_path) > 1 and raw_path[-1] in ("/", "\\"):
        raise ValueError(f"{label} must not have a trailing separator: {raw_path}")
    if ".." in raw_path.replace("\\", "/").split("/"):
        base = "" if os.path.isabs(raw_path) else os.getcwd()
        cur = os.sep if os.path.isabs(raw_path) else base
        for seg in raw_path.replace("\\", "/").split("/"):
            if not seg or seg == ".":
                continue
            if seg == "..":
                cur = os.path.dirname(cur)
                continue
            cur = os.path.join(cur, seg)
            if _is_macos_system_root_symlink(cur):
                continue
            try:
                if stat.S_ISLNK(os.lstat(cur).st_mode):
                    raise ValueError(f"{label} refuses symlink ancestor: {raw_path}")
            except FileNotFoundError:
                break
    resolved = os.path.abspath(raw_path)
    _check_prefixes_no_symlink(resolved)
    if is_live_user_app_data_path(resolved):
        raise ValueError(f"{label} refuses live user Firefox or EG-Desk profile directory: {raw_path}")
    return resolved


def validate_profile_targets(profile_dir: str) -> tuple[str, str, str]:
    resolved_profile = assert_safe_path(profile_dir, "--profile")
    try:
        pst = os.lstat(resolved_profile)
    except FileNotFoundError as exc:
        raise ValueError(f"--profile directory does not exist: {profile_dir}") from exc
    if stat.S_ISLNK(pst.st_mode) or not stat.S_ISDIR(pst.st_mode):
        raise ValueError(f"--profile must be a real directory: {profile_dir}")

    for sub in ("chrome", os.path.join("chrome", "JS"), os.path.join("chrome", "CSS")):
        sub_path = os.path.join(resolved_profile, sub)
        try:
            sst = os.lstat(sub_path)
        except FileNotFoundError as exc:
            raise ValueError(f"Profile subdirectory missing: {sub_path}") from exc
        if stat.S_ISLNK(sst.st_mode) or not stat.S_ISDIR(sst.st_mode):
            raise ValueError(f"Profile subdirectory must be a real non-symlink directory: {sub_path}")

    js_file = os.path.join(resolved_profile, "chrome", "JS", "eg-desk-surface.uc.js")
    css_file = os.path.join(resolved_profile, "chrome", "CSS", "eg-desk-surface.uc.css")
    for label, target in (("JS target", js_file), ("CSS target", css_file)):
        assert_safe_path(target, label)
        try:
            fst = os.lstat(target)
        except FileNotFoundError as exc:
            raise ValueError(f"{label} does not exist: {target}") from exc
        if stat.S_ISLNK(fst.st_mode) or not stat.S_ISREG(fst.st_mode):
            raise ValueError(f"{label} must be a regular non-symlink file: {target}")
    return resolved_profile, js_file, css_file


def read_regular_nofollow(file_path: str) -> tuple[str, os.stat_result]:
    st = os.lstat(file_path)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        raise ValueError(f"Refusing symlink or non-regular file: {file_path}")
    fd = os.open(file_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode) or fst.st_dev != st.st_dev or fst.st_ino != st.st_ino:
            raise ValueError(f"File changed before reading: {file_path}")
        chunks: list[bytes] = []
        while True:
            buf = os.read(fd, 65536)
            if not buf:
                break
            chunks.append(buf)
        return b"".join(chunks).decode("utf-8"), fst
    finally:
        os.close(fd)


def write_regular_nofollow(file_path: str, text: str, expected_stat: os.stat_result) -> None:
    st = os.lstat(file_path)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        raise ValueError(f"Refusing symlink or non-regular file on write: {file_path}")
    flags = os.O_WRONLY | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(file_path, flags, 0o600)
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode) or fst.st_dev != expected_stat.st_dev or fst.st_ino != expected_stat.st_ino:
            raise ValueError(f"File changed before writing: {file_path}")
        os.fchmod(fd, 0o600)
        os.write(fd, text.encode("utf-8"))
    finally:
        os.close(fd)


def compute_patched_sources(js: str, css: str) -> tuple[str, str, dict[str, str], list[str]]:
    statuses: dict[str, str] = {}
    errors: list[str] = []

    if "AVATAR_COLORS" in js:
        statuses["patch1"] = "skipped"
    elif SELF_MEMBER_ANCHOR in js:
        js = js.replace(SELF_MEMBER_ANCHOR, SELF_MEMBER_ANCHOR + UTIL_FUNCTIONS, 1)
        statuses["patch1"] = "applied"
    else:
        statuses["patch1"] = "missing_anchor"
        errors.append("[PATCH 1] anchor not found: SELF_MEMBER")

    if "egd-codex-thread-avatar" in js:
        statuses["patch2"] = "skipped"
    elif OLD_THREAD_ITEM in js:
        js = js.replace(OLD_THREAD_ITEM, NEW_THREAD_ITEM, 1)
        statuses["patch2"] = "applied"
    else:
        statuses["patch2"] = "missing_anchor"
        errors.append("[PATCH 2] anchor not found: OLD_THREAD_ITEM")

    if "egd-codex-bubble-grouped" in js:
        statuses["patch3"] = "skipped"
    elif OLD_MESSAGE_LOOP in js:
        js = js.replace(OLD_MESSAGE_LOOP, NEW_MESSAGE_LOOP, 1)
        statuses["patch3"] = "applied"
    else:
        statuses["patch3"] = "missing_anchor"
        errors.append("[PATCH 3] anchor not found: OLD_MESSAGE_LOOP")

    if "Phase 1 Chat UI" in css:
        statuses["patch4"] = "skipped"
    else:
        css = css + CSS_PATCH
        statuses["patch4"] = "applied"

    return js, css, statuses, errors


def parse_args(argv: list[str]) -> dict:
    opts: dict = {"profile": None, "apply": False}
    seen_flags: set[str] = set()
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--apply":
            if "--apply" in seen_flags:
                raise ValueError("Duplicate flag --apply")
            seen_flags.add("--apply")
            opts["apply"] = True
            i += 1
            continue
        if arg == "--profile":
            if "--profile" in seen_flags:
                raise ValueError("Duplicate option --profile")
            seen_flags.add("--profile")
            if i + 1 >= len(argv):
                raise ValueError("--profile requires a directory path")
            val = argv[i + 1]
            if not val or val.startswith("-"):
                raise ValueError(f"--profile requires a non-flag directory path, got {val!r}")
            opts["profile"] = val
            i += 2
            continue
        if arg.startswith("-"):
            raise ValueError(f"Unknown option: {arg}")
        raise ValueError(f"Unexpected positional argument: {arg}")

    if opts["profile"] is None:
        raise ValueError("Usage: apply-chat-patch.py --profile <isolated-profile-dir> [--apply]")
    return opts


def main(argv: list[str] | None = None) -> int:
    raw_argv = sys.argv[1:] if argv is None else list(argv)
    try:
        opts = parse_args(raw_argv)
        profile, js_file, css_file = validate_profile_targets(opts["profile"])
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2

    try:
        js_orig, js_stat = read_regular_nofollow(js_file)
        css_orig, css_stat = read_regular_nofollow(css_file)
    except (OSError, ValueError) as exc:
        print(f"Failed to read profile targets safely: {exc}", file=sys.stderr)
        return 1

    js_next, css_next, statuses, errors = compute_patched_sources(js_orig, css_orig)
    if errors:
        for err in errors:
            print(err, file=sys.stderr)
        print("Aborting without writing partial changes.", file=sys.stderr)
        return 1

    if not opts["apply"]:
        print(
            json.dumps(
                {
                    "dryRun": True,
                    "profile": profile,
                    "jsFile": js_file,
                    "cssFile": css_file,
                    "statuses": statuses,
                },
                ensure_ascii=False,
            )
        )
        return 0

    try:
        if js_next != js_orig:
            write_regular_nofollow(js_file, js_next, js_stat)
        if css_next != css_orig:
            write_regular_nofollow(css_file, css_next, css_stat)
    except (OSError, ValueError) as exc:
        print(f"Failed to write patched files safely: {exc}", file=sys.stderr)
        return 1

    print(
        json.dumps(
            {
                "dryRun": False,
                "applied": True,
                "profile": profile,
                "jsFile": js_file,
                "cssFile": css_file,
                "statuses": statuses,
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
