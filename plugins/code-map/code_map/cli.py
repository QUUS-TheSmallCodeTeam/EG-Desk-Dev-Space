"""code_map.py <command>: scan | status | search | node | note | export | import | import-wm | db-path | mcp | hook <Event> | codex-config"""
import argparse
import json
import os
import shlex
import stat
import sys

from . import export as export_mod
from . import hooks
from . import mcp_server
from . import scan as scan_mod
from . import store as store_mod
from . import views
from . import wm as wm_mod

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENTRY = os.path.join(HERE, 'bin', 'code_map.py')
MAX_IMPORT_BYTES = 64 * 1024 * 1024


def open_repo(cwd):
    info = scan_mod.repo_info(cwd)
    return info, store_mod.open_store(scan_mod.db_path(info))


def codex_config(entry=None):
    """Snippets for ~/.codex/config.toml (MCP) and ~/.codex/hooks.json or <repo>/.codex/hooks.json (hooks), with this checkout's paths."""
    launcher = os.environ.get('CODE_MAP_LAUNCHER') if entry is None else None
    entry = ENTRY if entry is None else entry
    command = shlex.quote(launcher) + ' hook' if launcher else 'python3 %s hook' % shlex.quote(entry)
    hooks_json = {'hooks': {
        'SessionStart': [{'matcher': 'startup|resume|clear|compact', 'hooks': [{'type': 'command', 'command': command + ' SessionStart', 'timeout': 30}]}],
        'UserPromptSubmit': [{'hooks': [{'type': 'command', 'command': command + ' UserPromptSubmit', 'timeout': 10}]}],
        'PreToolUse': [{'matcher': 'apply_patch|Edit|Write', 'hooks': [{'type': 'command', 'command': command + ' PreToolUse', 'timeout': 10}]}],
        'PostToolUse': [{'matcher': 'apply_patch|Edit|Write', 'hooks': [{'type': 'command', 'command': command + ' PostToolUse', 'timeout': 10}]}],
        'Stop': [{'hooks': [{'type': 'command', 'command': command + ' Stop', 'timeout': 10}]}],
    }}
    executable, args = (launcher, ['mcp']) if launcher else ('python3', [entry, 'mcp'])
    toml = '[mcp_servers.code_map]\ncommand = %s\nargs = %s\n' % (json.dumps(executable), json.dumps(args))
    return '# ~/.codex/config.toml (or a trusted <repo>/.codex/config.toml)\n' + toml + \
           '\n# ~/.codex/hooks.json (or a trusted <repo>/.codex/hooks.json); review them once in /hooks\n' + json.dumps(hooks_json, indent=2) + '\n'


def _read_bounded_stdin(max_bytes):
    buf = getattr(sys.stdin, 'buffer', None)
    if buf is not None:
        raw = buf.read(max_bytes + 1)
        if len(raw) > max_bytes:
            raise ValueError('hook stdin exceeds maximum size (%d bytes)' % max_bytes)
        return raw.decode('utf-8')
    text = sys.stdin.read(max_bytes + 1)
    if len(text) > max_bytes or len(text.encode('utf-8', 'replace')) > max_bytes:
        raise ValueError('hook stdin exceeds maximum size (%d bytes)' % max_bytes)
    return text


def _read_bounded_file(path, max_bytes):
    try:
        st = os.stat(path)
    except OSError as error:
        raise store_mod.StoreError('cannot read %s: %s' % (path, error))
    if not stat.S_ISREG(st.st_mode):
        raise store_mod.StoreError('import path must be a regular file')
    if st.st_size > max_bytes:
        raise store_mod.StoreError('input exceeds maximum size (%d bytes)' % max_bytes)
    try:
        with open(path, 'rb') as handle:
            raw = handle.read(max_bytes + 1)
    except OSError as error:
        raise store_mod.StoreError('cannot read %s: %s' % (path, error))
    if len(raw) > max_bytes:
        raise store_mod.StoreError('input exceeds maximum size (%d bytes)' % max_bytes)
    try:
        return raw.decode('utf-8')
    except UnicodeDecodeError as error:
        raise store_mod.StoreError('input is not valid UTF-8: %s' % error)


def _write_file_nofollow(path, text):
    if os.path.lexists(path):
        try:
            st = os.lstat(path)
        except OSError as error:
            raise store_mod.StoreError('cannot write %s: %s' % (path, error))
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            raise store_mod.StoreError('refusing to overwrite symlink or non-regular file: %s' % path)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, 'O_NOFOLLOW', 0)
    try:
        fd = os.open(path, flags, 0o644)
    except OSError as error:
        raise store_mod.StoreError('cannot write %s: %s' % (path, error))
    fd_owned = True
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode):
            raise store_mod.StoreError('refusing to write non-regular file: %s' % path)
        handle = os.fdopen(fd, 'w', encoding='utf-8', newline='\n')
        fd_owned = False
        with handle:
            handle.write(text)
    except OSError as error:
        raise store_mod.StoreError('cannot write %s: %s' % (path, error))
    finally:
        if fd_owned:
            try:
                os.close(fd)
            except OSError:
                pass


def main(argv):
    parser = argparse.ArgumentParser(prog='code_map.py', description='A SQLite map of a git repository with notes, for Claude Code and Codex.')
    parser.add_argument('--cwd', default=None, help='a folder inside the repository (default: current folder)')
    sub = parser.add_subparsers(dest='command')
    sub.add_parser('scan')
    sub.add_parser('status')
    sub.add_parser('db-path')
    p = sub.add_parser('search')
    p.add_argument('query')
    p.add_argument('--limit', type=int, default=10)
    p = sub.add_parser('node')
    p.add_argument('path', nargs='?', default='')
    p = sub.add_parser('note')
    p.add_argument('path')
    p.add_argument('text')
    p.add_argument('--kind', default='note', choices=store_mod.NOTE_KINDS)
    p.add_argument('--time', dest='time_state', default='present', choices=store_mod.TIME_STATES)
    p.add_argument('--source', default=None)
    p.add_argument('--replaces', default=None)
    p = sub.add_parser('export')
    p.add_argument('--out', default=None)
    p = sub.add_parser('import')
    p.add_argument('file')
    p = sub.add_parser('import-wm', help='bring notes from a WM file map (.claude/wm/file-map.json)')
    p.add_argument('file', nargs='?', default=None)
    sub.add_parser('mcp')
    p = sub.add_parser('hook')
    p.add_argument('event', choices=('SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'))
    p = sub.add_parser('config', help='per-repository settings: stop-check on|off')
    p.add_argument('key', choices=('stop-check',))
    p.add_argument('value', nargs='?', choices=('on', 'off'))
    sub.add_parser('codex-config')
    sub.add_parser('wiki-note', help='write a versioned note from the EG-Desk development wiki (JSON on stdin)')
    args = parser.parse_args(argv)
    cwd = args.cwd or os.getcwd()

    if args.command == 'mcp':
        mcp_server.serve(cwd=cwd)
        return 0
    if args.command == 'hook':
        try:
            stdin_text = _read_bounded_stdin(hooks.MAX_HOOK_STDIN_BYTES)
        except (OSError, ValueError) as error:
            hooks.log_error(None, error)
            return 0
        text = hooks.main(args.event, stdin_text)
        if text:
            sys.stdout.write(text + '\n')
        return 0
    if args.command == 'codex-config':
        sys.stdout.write(codex_config())
        return 0
    if args.command == 'wiki-note':
        from .wiki_note import write_wiki_note
        return write_wiki_note(cwd, _read_bounded_stdin(32 * 1024))
    if args.command is None:
        parser.print_help()
        return 2
    try:
        info, store = open_repo(cwd)
    except scan_mod.GitError as problem:
        sys.stderr.write('not a git repository: %s\n' % problem)
        return 1
    except store_mod.StoreError as problem:
        sys.stderr.write('refused: %s\n' % problem)
        return 1
    try:
        root = info['root']
        if args.command == 'db-path':
            print(scan_mod.db_path(info))
        elif args.command == 'scan':
            result = scan_mod.scan(store, root)
            if result.get('skipped_foreign_extractor'):
                sys.stderr.write(
                    'refused: this map is managed by Rust code-map (symbol_extractor=%s); Python v0 will not overwrite it\n'
                    % result['skipped_foreign_extractor']
                )
                return 1
            print('scanned %s: %d files, %d symbols, %d folders, %d edges (%d parsed, %d reused); %d notes became stale'
                  % (root, result['files'], result['symbols'], result['folders'], result['edges'], result['parsed'], result['reused'], result['newly_stale']))
        elif args.command == 'status':
            print(views.overview(store, info))
            print('stop-check: %s' % ('on' if hooks.stop_check_on(store) else 'off'))
        elif args.command == 'config':
            if args.value:
                store.set_setting(args.key, args.value)
            print('%s: %s' % (args.key, store.setting(args.key, 'off')))
        elif args.command == 'search':
            limit = max(1, min(100, args.limit))
            print(views.search_view(store.search(root, args.query, limit=limit), args.query))
        elif args.command == 'node':
            print(views.node_view(store, root, store_mod.norm_path(args.path)))
        elif args.command == 'note':
            note = store.add_note(args.path, args.text, kind=args.kind, time_state=args.time_state, author=os.environ.get('CODE_MAP_AUTHOR', 'person'),
                                  source=args.source, replaces=args.replaces, root=root)
            print(views.note_line(note))
        elif args.command == 'export':
            text = export_mod.export_notes(store)
            if args.out:
                _write_file_nofollow(args.out, text)
                print('wrote %d notes to %s' % (text.count('\n') - 1, args.out))
            else:
                sys.stdout.write(text)
        elif args.command == 'import':
            raw_text = _read_bounded_file(args.file, MAX_IMPORT_BYTES)
            counts = export_mod.import_notes(store, raw_text)
            print('added %d, updated %d, kept %d, errors %d' % (counts['added'], counts['updated'], counts['kept'], len(counts['errors'])))
            for line in counts['errors'][:20]:
                print('  ' + line)
            return 1 if counts['errors'] else 0
        elif args.command == 'import-wm':
            source_file = args.file or os.path.join(root, '.claude', 'wm', 'file-map.json')
            data, label = wm_mod.load(source_file)
            counts = wm_mod.import_wm(store, data, root=root, source=label)
            print('from %s: added %d, replaced %d, same %d, refused %d' % (source_file, counts['added'], counts['replaced'], counts['same'], len(counts['refused'])))
            for line in counts['refused'][:20]:
                print('  ' + line)
        return 0
    except store_mod.StoreError as problem:
        sys.stderr.write('refused: %s\n' % problem)
        return 1
    except OSError as problem:
        sys.stderr.write('io error: %s\n' % problem)
        return 1
    finally:
        store.close()
