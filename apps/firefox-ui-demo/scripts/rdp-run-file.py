#!/usr/bin/env python3
"""Read a JS file and evaluate it in an isolated Firefox RDP chrome JS context.

Dry-run by default; pass --run to connect to an explicit non-live --port (or EGDESK_RDP_PORT).
Live Firefox/bridge ports (6000, 2828, 39218, 39219) are always refused.
"""
import json
import os
import pathlib
import re
import socket
import stat
import sys

HOST = "127.0.0.1"
DEFAULT_TIMEOUT_SEC = 5
MAX_TIMEOUT_SEC = 120
MAX_JS_BYTES = 4 * 1024 * 1024
MAX_PACKET_BYTES = 8 * 1024 * 1024
FORBIDDEN_LIVE_PORTS = frozenset({6000, 2828, 39218, 39219})
STRICT_POS_INT_RE = re.compile(r"^[1-9][0-9]*$")
SECRET_ENV_RE = re.compile(
    r"^(?:OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|GEMINI_|AWS_|AZURE_|GCP_|"
    r"GOOGLE_API_KEY$|GOOGLE_APPLICATION_CREDENTIALS$|GITHUB_TOKEN$|GH_TOKEN$|EGDESK_QA_TOKEN$)|"
    r"(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|_AUTH$|^AUTH_)",
    re.IGNORECASE,
)
SECRET_TOKEN_RE = re.compile(
    r"\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+\S{12,})\b"
)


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


def assert_safe_path(raw_path: str, label: str = "js-file") -> str:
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


def read_js_file_nofollow(raw_path: str, label: str = "js-file") -> tuple[str, str]:
    resolved = assert_safe_path(raw_path, label)
    try:
        st = os.lstat(resolved)
    except FileNotFoundError as exc:
        raise ValueError(f"{label} does not exist: {raw_path}") from exc
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        raise ValueError(f"{label} must be a regular non-symlink file: {raw_path}")
    if st.st_size > MAX_JS_BYTES:
        raise ValueError(f"{label} exceeds maximum size ({MAX_JS_BYTES} bytes): {raw_path}")
    fd = os.open(resolved, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode) or fst.st_dev != st.st_dev or fst.st_ino != st.st_ino:
            raise ValueError(f"{label} changed or is not a regular file: {raw_path}")
        if fst.st_size > MAX_JS_BYTES:
            raise ValueError(f"{label} exceeds maximum size ({MAX_JS_BYTES} bytes): {raw_path}")
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            total += len(chunk)
            if total > MAX_JS_BYTES:
                raise ValueError(f"{label} exceeds maximum size ({MAX_JS_BYTES} bytes): {raw_path}")
            chunks.append(chunk)
        raw_bytes = b"".join(chunks)
    finally:
        os.close(fd)
    try:
        return resolved, raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError(f"{label} is not valid UTF-8: {exc}") from exc


def validate_rdp_port(raw_port: str, source: str = "--port") -> int:
    if not isinstance(raw_port, str) or not STRICT_POS_INT_RE.match(raw_port):
        raise ValueError(f"Invalid {source} (must be a positive decimal integer): {raw_port!r}")
    port = int(raw_port, 10)
    if port < 1024 or port > 65535:
        raise ValueError(f"Invalid {source} (expected 1024..65535): {port}")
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


def collect_env_secrets(env: dict[str, str]) -> list[str]:
    secrets: list[str] = []
    for key, value in env.items():
        if SECRET_ENV_RE.search(key):
            trimmed = value.strip() if isinstance(value, str) else ""
            if len(trimmed) >= 8:
                secrets.append(trimmed)
    return secrets


def redact_secrets(text: str, secrets: list[str] | None = None) -> str:
    out = str(text)
    for secret in secrets or ():
        if isinstance(secret, str) and len(secret) >= 8 and secret in out:
            out = out.replace(secret, "[REDACTED]")
    return SECRET_TOKEN_RE.sub("[REDACTED]", out)


def rdp_recv(sock: socket.socket, timeout: float = DEFAULT_TIMEOUT_SEC, state: dict | None = None) -> dict | None:
    """Receive one length-prefixed Firefox RDP JSON packet, preserving trailing bytes in state['buf']."""
    buf = state["buf"] if state is not None else bytearray()
    sock.settimeout(timeout)
    while True:
        colon = buf.find(b":")
        if colon != -1:
            len_bytes = bytes(buf[:colon])
            if not len_bytes or not len_bytes.isdigit():
                raise ValueError(f"Invalid RDP packet length header: {len_bytes!r}")
            length = int(len_bytes.decode("ascii"), 10)
            if length > MAX_PACKET_BYTES:
                raise ValueError(f"RDP packet exceeds maximum size ({MAX_PACKET_BYTES} bytes): {length}")
            packet_end = colon + 1 + length
            if len(buf) >= packet_end:
                payload = bytes(buf[colon + 1 : packet_end])
                del buf[:packet_end]
                parsed = json.loads(payload.decode("utf-8"))
                if not isinstance(parsed, dict):
                    raise ValueError("RDP packet payload must be a JSON object")
                return parsed
        elif len(buf) > 16:
            raise ValueError("Malformed RDP packet header (missing colon)")
        try:
            chunk = sock.recv(65536)
        except socket.timeout:
            return None
        if not chunk:
            if buf:
                raise ValueError("Truncated RDP packet before EOF")
            return None
        buf.extend(chunk)
        if len(buf) > MAX_PACKET_BYTES + 32:
            raise ValueError(f"RDP receive buffer exceeded limit ({MAX_PACKET_BYTES} bytes)")


def rdp_send(sock: socket.socket, msg: dict) -> None:
    payload = json.dumps(msg, ensure_ascii=False).encode("utf-8")
    sock.sendall(f"{len(payload)}:".encode("ascii") + payload)


def parse_args(argv: list[str], env: dict[str, str] | None = None) -> dict:
    cur_env = os.environ if env is None else env
    opts: dict = {
        "js_file": None,
        "port": None,
        "timeout": DEFAULT_TIMEOUT_SEC,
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
        if arg in ("--port", "--timeout"):
            if arg in seen_flags:
                raise ValueError(f"Duplicate option {arg}")
            seen_flags.add(arg)
            if i + 1 >= len(argv):
                raise ValueError(f"{arg} requires a value")
            val = argv[i + 1]
            if not val or val.startswith("-"):
                raise ValueError(f"{arg} requires a non-flag value, got {val!r}")
            if arg == "--port":
                opts["port"] = validate_rdp_port(val, "--port")
            else:
                opts["timeout"] = validate_timeout(val)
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
            "Usage: rdp-run-file.py <js_file> --port <isolated-port> [--timeout <sec>] [--run]"
        )
    if opts["port"] is None:
        env_port = cur_env.get("EGDESK_RDP_PORT")
        if not env_port:
            raise ValueError(
                "Explicit non-live --port or EGDESK_RDP_PORT is required "
                "(live ports 6000, 2828, 39218, 39219 are blocked)"
            )
        opts["port"] = validate_rdp_port(env_port, "EGDESK_RDP_PORT")
    return opts


def run_js_file(
    js_file: str,
    *,
    port: int,
    timeout: int = DEFAULT_TIMEOUT_SEC,
    secrets: list[str] | None = None,
) -> int:
    if not isinstance(port, int) or isinstance(port, bool) or port < 1024 or port > 65535 or port in FORBIDDEN_LIVE_PORTS:
        raise ValueError(f"Refusing invalid or live RDP port: {port!r}")
    resolved_js, js_code = read_js_file_nofollow(js_file, "js-file")
    print(redact_secrets(f"[JS File] {resolved_js} ({len(js_code)} chars)", secrets))

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    state = {"buf": bytearray()}
    try:
        sock.connect((HOST, port))
        greeting = rdp_recv(sock, timeout=timeout, state=state)
        if not isinstance(greeting, dict):
            raise RuntimeError("Missing RDP greeting from server")

        rdp_send(sock, {"to": "root", "type": "listProcesses"})
        procs = rdp_recv(sock, timeout=timeout, state=state)
        if not isinstance(procs, dict):
            raise RuntimeError("Missing listProcesses response from RDP server")
        parent = next(
            (p for p in procs.get("processes", []) if isinstance(p, dict) and p.get("isParent")),
            None,
        )
        parent_actor = parent.get("actor") if isinstance(parent, dict) else None
        if not isinstance(parent_actor, str) or not parent_actor:
            raise RuntimeError("Parent process actor not found in RDP listProcesses response")

        rdp_send(sock, {"to": parent_actor, "type": "getTarget"})
        tgt = rdp_recv(sock, timeout=timeout, state=state)
        console_actor = (
            tgt.get("process", {}).get("consoleActor")
            if isinstance(tgt, dict) and isinstance(tgt.get("process"), dict)
            else None
        )
        if not isinstance(console_actor, str) or not console_actor:
            raise RuntimeError("consoleActor not found in RDP getTarget response")
        print(redact_secrets(f"[Console] {console_actor}", secrets))

        rdp_send(
            sock,
            {
                "to": console_actor,
                "type": "evaluateJSAsync",
                "text": js_code,
                "options": {},
            },
        )

        eval_result = None
        for _ in range(16):
            result = rdp_recv(sock, timeout=timeout, state=state)
            if result is None:
                break
            pkt_type = result.get("type", "?")
            if pkt_type == "frameUpdate":
                continue
            rendered = redact_secrets(json.dumps(result, ensure_ascii=False)[:4000], secrets)
            print(f"[{pkt_type}] {rendered}")
            if pkt_type == "evaluationResult" or "result" in result:
                eval_result = result
                break

        if eval_result is None:
            print("No evaluationResult received from RDP server", file=sys.stderr)
            return 1
        if eval_result.get("hasException"):
            msg = eval_result.get("exceptionMessage", eval_result.get("result", ""))
            print(redact_secrets(f"RDP evaluation exception: {msg}", secrets), file=sys.stderr)
            return 1
        return 0
    except (OSError, ValueError, RuntimeError, json.JSONDecodeError) as exc:
        print(redact_secrets(f"RDP execution failed: {exc}", secrets), file=sys.stderr)
        return 1
    finally:
        sock.close()


def main(argv: list[str] | None = None, env: dict[str, str] | None = None) -> int:
    raw_argv = sys.argv[1:] if argv is None else list(argv)
    cur_env = dict(os.environ if env is None else env)
    secrets = collect_env_secrets(cur_env)
    try:
        opts = parse_args(raw_argv, cur_env)
        resolved_js, _ = read_js_file_nofollow(opts["js_file"], "js-file")
    except (ValueError, OSError) as exc:
        print(redact_secrets(str(exc), secrets), file=sys.stderr)
        return 2

    if not opts["run"]:
        print(
            json.dumps(
                {
                    "dryRun": True,
                    "jsFile": resolved_js,
                    "host": HOST,
                    "port": opts["port"],
                    "timeout": opts["timeout"],
                    "blockedLivePorts": sorted(FORBIDDEN_LIVE_PORTS),
                }
            )
        )
        return 0

    return run_js_file(
        resolved_js,
        port=opts["port"],
        timeout=opts["timeout"],
        secrets=secrets,
    )


if __name__ == "__main__":
    sys.exit(main())
