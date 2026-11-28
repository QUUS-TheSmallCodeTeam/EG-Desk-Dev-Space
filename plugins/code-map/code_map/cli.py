"""code_map.py <command>: scan | status | search | node | note | export | import | import-wm | db-path | mcp | hook <Event> | codex-config"""
import argparse
import json
import os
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


def open_repo(cwd):
    info = scan_mod.repo_info(cwd)
    return info, store_mod.open_store(scan_mod.db_path(info))


def codex_config():
    """Snippets for ~/.codex/config.toml (MCP) and ~/.codex/hooks.json or <repo>/.codex/hooks.json (hooks), with this checkout's paths."""
    command = 'python3 "%s" hook' % ENTRY
    hooks_json = {'hooks': {
        'SessionStart': [{'matcher': 'startup|resume|clear|compact', 'hooks': [{'type': 'command', 'command': command + ' SessionStart', 'timeout': 30}]}],
        'UserPromptSubmit': [{'hooks': [{'type': 'command', 'command': command + ' UserPromptSubmit', 'timeout': 10}]}],
        'PreToolUse': [{'matcher': 'apply_patch|Edit|Write', 'hooks': [{'type': 'command', 'command': command + ' PreToolUse', 'timeout': 10}]}],
        'PostToolUse': [{'matcher': 'apply_patch|Edit|Write', 'hooks': [{'type': 'command', 'command': command + ' PostToolUse', 'timeout': 10}]}],
        'Stop': [{'hooks': [{'type': 'command', 'command': command + ' Stop', 'timeout': 10}]}],
    }}
    toml = '[mcp_servers.code_map]\ncommand = "python3"\nargs = [%s, "mcp"]\n' % json.dumps(ENTRY)
    return '# ~/.codex/config.toml (or a trusted <repo>/.codex/config.toml)\n' + toml + \
           '\n# ~/.codex/hooks.json (or a trusted <repo>/.codex/hooks.json); review them once in /hooks\n' + json.dumps(hooks_json, indent=2) + '\n'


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
    args = parser.parse_args(argv)
    cwd = args.cwd or os.getcwd()

    if args.command == 'mcp':
        mcp_server.serve(cwd=cwd)
        return 0
    if args.command == 'hook':
        text = hooks.main(args.event, sys.stdin.read())
        if text:
            sys.stdout.write(text + '\n')
        return 0
    if args.command == 'codex-config':
        sys.stdout.write(codex_config())
        return 0
    if args.command is None:
        parser.print_help()
        return 2
    try:
        info, store = open_repo(cwd)
    except scan_mod.GitError as problem:
        sys.stderr.write('not a git repository: %s\n' % problem)
        return 1
    try:
        root = info['root']
        if args.command == 'db-path':
            print(scan_mod.db_path(info))
        elif args.command == 'scan':
            result = scan_mod.scan(store, root)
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
            print(views.search_view(store.search(root, args.query, limit=args.limit), args.query))
        elif args.command == 'node':
            print(views.node_view(store, root, store_mod.norm_path(args.path)))
        elif args.command == 'note':
            note = store.add_note(args.path, args.text, kind=args.kind, time_state=args.time_state, author=os.environ.get('CODE_MAP_AUTHOR', 'person'),
                                  source=args.source, replaces=args.replaces, root=root)
            print(views.note_line(note))
        elif args.command == 'export':
            text = export_mod.export_notes(store)
            if args.out:
                with open(args.out, 'w', encoding='utf-8', newline='\n') as handle:
                    handle.write(text)
                print('wrote %d notes to %s' % (text.count('\n') - 1, args.out))
            else:
                sys.stdout.write(text)
        elif args.command == 'import':
            with open(args.file, encoding='utf-8') as handle:
                counts = export_mod.import_notes(store, handle.read())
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
    finally:
        store.close()
