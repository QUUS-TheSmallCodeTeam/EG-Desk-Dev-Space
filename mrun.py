#!/usr/bin/env python3
"""Execute JS in Firefox chrome context via Marionette. Keeps session alive."""
import errno
import json
import os
import socket
import stat
import sys

HOST, PORT = '127.0.0.1', 2828
MAX_HEADER_BYTES = 16
MAX_PACKET_BYTES = 16 * 1024 * 1024
MAX_SCRIPT_BYTES = 4 * 1024 * 1024


def recv_pkt(s, timeout=10, max_bytes=MAX_PACKET_BYTES):
    s.settimeout(timeout)
    header = bytearray()
    try:
        while True:
            byte = s.recv(1)
            if not byte:
                return None
            if byte == b':':
                break
            if not (b'0' <= byte <= b'9'):
                raise ValueError('invalid Marionette length prefix')
            header.extend(byte)
            if len(header) > MAX_HEADER_BYTES:
                raise ValueError('Marionette length prefix too long')
        if not header:
            raise ValueError('empty Marionette length prefix')
        length = int(header.decode('ascii'))
        if length < 0 or length > max_bytes:
            raise ValueError(f'Marionette packet length out of bounds: {length}')
        payload = bytearray()
        while len(payload) < length:
            chunk = s.recv(min(65536, length - len(payload)))
            if not chunk:
                raise ValueError('truncated Marionette packet')
            payload.extend(chunk)
        return json.loads(payload.decode('utf-8'))
    except socket.timeout:
        return None


def send_cmd(s, cmd_id, method, params=None):
    msg = [0, cmd_id, method, params or {}]
    p = json.dumps(msg).encode('utf-8')
    s.sendall(f"{len(p)}:".encode('ascii') + p)


def load_script(arg, max_bytes=MAX_SCRIPT_BYTES):
    if not isinstance(arg, str):
        raise ValueError('script argument must be a string')
    is_existing_path = False
    lst = None
    if '\0' not in arg:
        try:
            lst = os.lstat(arg)
            is_existing_path = True
        except OSError as exc:
            if exc.errno not in (errno.ENOENT, errno.ENOTDIR, errno.ENAMETOOLONG):
                raise ValueError(f'cannot access script file {arg}: {exc}') from exc
    if is_existing_path:
        if stat.S_ISLNK(lst.st_mode):
            raise ValueError(f'script path must not be a symlink: {arg}')
        if not stat.S_ISREG(lst.st_mode):
            raise ValueError(f'script path is not a regular file: {arg}')
        if lst.st_size > max_bytes:
            raise ValueError(f'script file exceeds maximum size ({max_bytes} bytes): {arg}')
        flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
        fd = os.open(arg, flags)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError(f'script path is not a regular file: {arg}')
            if st.st_size > max_bytes:
                raise ValueError(f'script file exceeds maximum size ({max_bytes} bytes): {arg}')
            with os.fdopen(fd, 'rb') as handle:
                fd = -1
                raw = handle.read(max_bytes + 1)
        finally:
            if fd >= 0:
                os.close(fd)
        if len(raw) > max_bytes:
            raise ValueError(f'script file exceeds maximum size ({max_bytes} bytes): {arg}')
        return raw.decode('utf-8'), True
    if len(arg.encode('utf-8')) > max_bytes:
        raise ValueError(f'inline script exceeds maximum size ({max_bytes} bytes)')
    return arg, False


def main():
    if len(sys.argv) < 2:
        print("Usage: python3 mrun.py <js_file_or_code>")
        sys.exit(1)

    arg = sys.argv[1]
    try:
        js_code, from_file = load_script(arg)
    except (OSError, UnicodeDecodeError, ValueError) as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        sys.exit(1)
    if from_file:
        print(f"[File] {arg} ({len(js_code)} chars)")

    s = socket.socket()
    session_open = False
    cid = 1
    try:
        s.settimeout(10)
        s.connect((HOST, PORT))

        # Greeting
        greeting = recv_pkt(s)
        if not isinstance(greeting, dict):
            raise ValueError('invalid or missing Marionette greeting')

        # New session
        send_cmd(s, cid, "WebDriver:NewSession", {"capabilities": {"alwaysMatch": {"acceptInsecureCerts": True}}})
        session_res = recv_pkt(s, timeout=15)
        if isinstance(session_res, list) and len(session_res) >= 4 and session_res[0] == 1 and not session_res[2]:
            session_open = True
        else:
            raise ValueError(f'Marionette NewSession failed: {str(session_res)[:500]}')
        cid += 1

        # Chrome context
        send_cmd(s, cid, "Marionette:SetContext", {"value": "chrome"})
        ctx_res = recv_pkt(s)
        if not (isinstance(ctx_res, list) and len(ctx_res) >= 4 and ctx_res[0] == 1 and not ctx_res[2]):
            raise ValueError(f'Marionette SetContext failed: {str(ctx_res)[:500]}')
        cid += 1

        # Execute
        send_cmd(s, cid, "WebDriver:ExecuteScript", {"script": js_code, "args": []})
        result = recv_pkt(s, timeout=30)
        if isinstance(result, list) and len(result) >= 4 and result[0] == 1:
            if result[2]:
                err = result[2]
                if isinstance(err, dict):
                    print(f"[ERROR] {err.get('error', '?')}: {str(err.get('message', ''))[:2000]}", file=sys.stderr)
                else:
                    print(f"[ERROR] {str(err)[:2000]}", file=sys.stderr)
                sys.exit(1)
            else:
                val = result[3]
                if isinstance(val, dict) and 'value' in val:
                    out = val['value']
                else:
                    out = val
                if isinstance(out, str):
                    print(out)
                else:
                    print(json.dumps(out, ensure_ascii=False, indent=2)[:4000])
        elif result is not None:
            print(json.dumps(result, ensure_ascii=False)[:4000])
        else:
            print("[No result]", file=sys.stderr)
            sys.exit(1)
    except (OSError, ValueError) as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        sys.exit(1)
    finally:
        if session_open:
            try:
                cid += 1
                send_cmd(s, cid, "WebDriver:DeleteSession", {})
                recv_pkt(s, timeout=2)
            except (OSError, ValueError):
                pass
        try:
            s.close()
        except OSError:
            pass


if __name__ == '__main__':
    main()
