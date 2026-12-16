#!/usr/bin/env python3
"""Run a JS file via an isolated RDP runner, optionally save redacted output (0600), and extract result.

Dry-run by default; pass --run to execute against an explicit non-live --port.
Live Firefox/bridge ports (6000, 2828, 39218, 39219) are always refused.
"""
import json
import os
import pathlib
import re
import stat
import subprocess
import sys

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
DEFAULT_RUNNER = SCRIPT_DIR / "rdp-run-file.py"
DEFAULT_TIMEOUT_SEC = 15
MAX_TIMEOUT_SEC = 120
FORBIDDEN_LIVE_PORTS = frozenset({6000, 2828, 39218, 39219})
SECRET_ENV_RE = re.compile(
    r"^(?:OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|GEMINI_|AWS_|AZURE_|GCP_|"
    r"GOOGLE_API_KEY$|GOOGLE_APPLICATION_CREDENTIALS$|GITHUB_TOKEN$|GH_TOKEN$|EGDESK_QA_TOKEN$)|"
    r"(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|_AUTH$|^AUTH_)",
    re.IGNORECASE,
)
SECRET_TOKEN_RE = re.compile(
    r"\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+\S{12,})\b"
)
STRICT_POS_INT_RE = re.compile(r"^[1-9][0-9]*$")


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
        raise ValueError(f"{label} refuses live user Firefox or EG-Desk path: {raw_path}")
    return resolved


def validate_input_file(raw_path: str, label: str = "js-file") -> str:
    resolved = assert_safe_path(raw_path, label)
    try:
        st = os.lstat(resolved)
    except FileNotFoundError as exc:
        raise ValueError(f"{label} does not exist: {raw_path}") from exc
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        raise ValueError(f"{label} must be a regular non-symlink file: {raw_path}")
    fd = os.open(resolved, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode) or fst.st_dev != st.st_dev or fst.st_ino != st.st_ino:
            raise ValueError(f"{label} changed or is not a regular file: {raw_path}")
    finally:
        os.close(fd)
    return resolved


def validate_output_file(raw_path: str, label: str = "--out") -> str:
    resolved = assert_safe_path(raw_path, label)
    parent = os.path.dirname(resolved)
    try:
        pst = os.lstat(parent)
    except FileNotFoundError as exc:
        raise ValueError(f"{label} parent directory does not exist: {parent}") from exc
    if stat.S_ISLNK(pst.st_mode) or not stat.S_ISDIR(pst.st_mode):
        raise ValueError(f"{label} parent must be a real directory: {parent}")
    try:
        st = os.lstat(resolved)
    except FileNotFoundError:
        return resolved
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        raise ValueError(f"{label} refuses symlink or non-regular target: {raw_path}")
    return resolved


def write_private_nofollow(raw_path: str, content: str) -> str:
    resolved = validate_output_file(raw_path, "--out")
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(resolved, flags, 0o600)
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode):
            raise ValueError(f"--out refuses non-regular target: {raw_path}")
        os.fchmod(fd, 0o600)
        os.write(fd, content.encode("utf-8"))
    finally:
        os.close(fd)
    return resolved


def validate_rdp_port(raw_port: str) -> int:
    if not isinstance(raw_port, str) or not STRICT_POS_INT_RE.match(raw_port):
        raise ValueError(f"Invalid --port (must be a positive decimal integer): {raw_port!r}")
    port = int(raw_port, 10)
    if port < 1024 or port > 65535:
        raise ValueError(f"Invalid --port (expected 1024..65535): {port}")
    if port in FORBIDDEN_LIVE_PORTS:
        raise ValueError(f"Refusing live port {port}; live ports {sorted(FORBIDDEN_LIVE_PORTS)} are blocked")
    return port


def validate_timeout(raw_timeout: str) -> int:
    if not isinstance(raw_timeout, str) or not STRICT_POS_INT_RE.match(raw_timeout):
        raise ValueError(f"Invalid --timeout (must be a positive decimal integer): {raw_timeout!r}")
    seconds = int(raw_timeout, 10)
    if seconds < 1 or seconds > MAX_TIMEOUT_SEC:
        raise ValueError(f"Invalid --timeout (expected 1..{MAX_TIMEOUT_SEC}): {seconds}")
    return seconds


def sanitize_child_env(env: dict[str, str], port: int) -> tuple[dict[str, str], list[str]]:
    clean: dict[str, str] = {}
    secrets: list[str] = []
    for key, value in env.items():
        if SECRET_ENV_RE.search(key):
            trimmed = value.strip() if isinstance(value, str) else ""
            if len(trimmed) >= 8:
                secrets.append(trimmed)
            continue
        clean[key] = value
    clean["PYTHONDONTWRITEBYTECODE"] = "1"
    clean["EGDESK_RDP_PORT"] = str(port)
    return clean, secrets


def redact_secrets(text: str, secrets: list[str] | None = None) -> str:
    out = str(text)
    for secret in secrets or ():
        if isinstance(secret, str) and len(secret) >= 8 and secret in out:
            out = out.replace(secret, "[REDACTED]")
    return SECRET_TOKEN_RE.sub("[REDACTED]", out)


def runner_targets_live_port(runner_path: str) -> bool:
    fd = os.open(runner_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        src = os.read(fd, 256 * 1024).decode("utf-8", errors="replace")
    finally:
        os.close(fd)
    has_hardcoded_6000 = bool(re.search(r"\bPORT\s*=\s*6000\b|,\s*6000\b", src))
    honors_env_port = "EGDESK_RDP_PORT" in src
    return has_hardcoded_6000 and not honors_env_port


def parse_rdp_output(output: str) -> tuple[bool, str]:
    if re.search(r'"hasException"\s*:\s*true', output):
        em = re.search(r'"exceptionMessage"\s*:\s*"((?:[^"\\]|\\.)*)"', output)
        if em:
            try:
                msg = json.loads(f'"{em.group(1)}"')
            except json.JSONDecodeError:
                msg = em.group(1)
            return False, f"EXCEPTION: {msg}"
        return False, "EXCEPTION (no message)"

    m = re.search(r'"result"\s*:\s*"((?:[^"\\]|\\.)*)"', output)
    if m:
        try:
            val = json.loads(f'"{m.group(1)}"')
            return True, str(val)
        except json.JSONDecodeError as exc:
            return False, f"JSON STRING DECODE ERROR: {exc}"
    if re.search(r'"result"\s*:\s*null\b', output):
        return True, "(null result)"
    return False, "Could not extract result from RDP output"


def parse_args(argv: list[str]) -> dict:
    opts: dict = {
        "js_file": None,
        "port": None,
        "timeout": DEFAULT_TIMEOUT_SEC,
        "runner": str(DEFAULT_RUNNER),
        "out": None,
        "run": False,
    }
    seen_flags: set[str] = set()
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--run":
            if "--run" in seen_flags:
                raise ValueError("Duplicate flag --run")
            seen_flags.add("--run")
            opts["run"] = True
            i += 1
            continue
        if arg in ("--port", "--timeout", "--runner", "--out"):
            if arg in seen_flags:
                raise ValueError(f"Duplicate option {arg}")
            seen_flags.add(arg)
            if i + 1 >= len(argv):
                raise ValueError(f"{arg} requires a value")
            val = argv[i + 1]
            if not val or val.startswith("-"):
                raise ValueError(f"{arg} requires a non-flag value, got {val!r}")
            if arg == "--port":
                opts["port"] = validate_rdp_port(val)
            elif arg == "--timeout":
                opts["timeout"] = validate_timeout(val)
            elif arg == "--runner":
                opts["runner"] = val
            else:
                opts["out"] = val
            i += 2
            continue
        if arg.startswith("-"):
            raise ValueError(f"Unknown option: {arg}")
        if opts["js_file"] is not None:
            raise ValueError(f"Unexpected extra positional argument: {arg}")
        opts["js_file"] = arg
        i += 1

    if opts["js_file"] is None:
        raise ValueError(
            "Usage: rdp-result2.py <js-file> --port <isolated-port> [--out <file>] [--timeout <sec>] [--runner <path>] [--run]"
        )
    if opts["port"] is None:
        raise ValueError("Explicit non-live --port is required (live ports 6000, 2828, 39218, 39219 are blocked)")
    return opts


def main(argv: list[str] | None = None, env: dict[str, str] | None = None) -> int:
    raw_argv = sys.argv[1:] if argv is None else list(argv)
    cur_env = dict(os.environ if env is None else env)
    _, secrets = sanitize_child_env(cur_env, 1)
    try:
        opts = parse_args(raw_argv)
        js_path = validate_input_file(opts["js_file"], "js-file")
        runner_path = validate_input_file(opts["runner"], "--runner")
        out_path = validate_output_file(opts["out"], "--out") if opts["out"] is not None else None
    except ValueError as exc:
        print(redact_secrets(str(exc), secrets), file=sys.stderr)
        return 2

    if not opts["run"]:
        print(
            json.dumps(
                {
                    "dryRun": True,
                    "jsFile": js_path,
                    "port": opts["port"],
                    "timeout": opts["timeout"],
                    "runner": runner_path,
                    "out": out_path,
                }
            )
        )
        return 0

    if runner_targets_live_port(runner_path):
        print(
            f"Refusing to execute runner hardcoding live port 6000 without EGDESK_RDP_PORT support: {runner_path}",
            file=sys.stderr,
        )
        return 2

    child_env, secrets = sanitize_child_env(cur_env, opts["port"])
    try:
        proc = subprocess.run(
            [sys.executable, runner_path, js_path],
            capture_output=True,
            text=True,
            timeout=opts["timeout"],
            env=child_env,
        )
    except subprocess.TimeoutExpired:
        print(f"RDP runner timed out after {opts['timeout']}s", file=sys.stderr)
        return 1
    except OSError as exc:
        print(redact_secrets(f"Failed to launch RDP runner: {exc}", secrets), file=sys.stderr)
        return 1

    output = redact_secrets(proc.stdout + proc.stderr, secrets)
    if out_path is not None:
        try:
            write_private_nofollow(out_path, output)
        except (OSError, ValueError) as exc:
            print(redact_secrets(f"Failed to write --out safely: {exc}", secrets), file=sys.stderr)
            return 1

    if proc.returncode != 0:
        print(f"RDP runner exited with code {proc.returncode}", file=sys.stderr)
        return 1

    ok, message = parse_rdp_output(output)
    safe_msg = redact_secrets(message, secrets)
    if not ok:
        print(safe_msg, file=sys.stderr)
        return 1
    print(safe_msg)
    return 0


if __name__ == "__main__":
    sys.exit(main())
