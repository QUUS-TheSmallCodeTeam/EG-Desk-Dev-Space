"""Security and reliability regression tests for Python plugins/code-map (임시 이름(승인 대기))."""
import io
import json
import os
import shlex
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
sys.path.insert(0, PLUGIN)

from code_map import cli  # noqa: E402
from code_map import export as export_mod  # noqa: E402
from code_map import hooks  # noqa: E402
from code_map import mcp_server  # noqa: E402
from code_map import scan as scan_mod  # noqa: E402
from code_map import store as store_mod  # noqa: E402
from code_map import views  # noqa: E402
from code_map import wm as wm_mod  # noqa: E402

ENTRY = os.path.join(PLUGIN, 'bin', 'code_map.py')
GIT_ENV = dict(
    os.environ,
    GIT_AUTHOR_NAME='t',
    GIT_AUTHOR_EMAIL='t@example.com',
    GIT_COMMITTER_NAME='t',
    GIT_COMMITTER_EMAIL='t@example.com',
)


def run_git(cwd, *args):
    return subprocess.run(
        ('git', '-C', cwd) + args,
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=GIT_ENV,
    ).stdout.decode('utf-8', 'replace')


class TempRepo:
    def __init__(self):
        self.base = tempfile.mkdtemp(prefix='codemap-sec-1216-')
        self.root = os.path.realpath(os.path.join(self.base, 'repo'))
        os.makedirs(self.root)
        run_git(self.root, 'init', '-q', '-b', 'main')
        self.write('src/a.mjs', 'export function alpha() { return 1 }\n')
        self.write('pkg/mod.py', 'def run():\n    return 1\n')
        run_git(self.root, 'add', '-A')
        run_git(self.root, 'commit', '-q', '-m', 'init')
        self.info = scan_mod.repo_info(self.root)
        self.db = scan_mod.db_path(self.info)

    def write(self, rel, text):
        full = os.path.join(self.root, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, 'w', encoding='utf-8') as handle:
            handle.write(text)

    def cleanup(self):
        shutil.rmtree(self.base, ignore_errors=True)


class GitRceAndSymlinkSecurity(unittest.TestCase):
    def setUp(self):
        self.repo = TempRepo()

    def tearDown(self):
        self.repo.cleanup()

    def test_git_fsmonitor_rce_blocked_during_scan(self):
        marker = os.path.join(self.repo.base, 'fsmonitor-ran')
        run_git(self.repo.root, 'config', 'core.fsmonitor', f'touch {shlex.quote(marker)}')
        store = store_mod.open_store(self.repo.db)
        try:
            result = scan_mod.scan(store, self.repo.root)
            self.assertGreaterEqual(result['files'], 2)
        finally:
            store.close()
        self.assertFalse(os.path.exists(marker), 'core.fsmonitor must never execute during scan')

    def test_git_filter_clean_process_equals_subsection_and_diff_rce_blocked(self):
        markers = [os.path.join(self.repo.base, f'marker-{i}') for i in range(5)]
        self.repo.write('.gitattributes', '*.py filter=evil\n*.mjs filter=a=b\n*.txt diff=extdiff\n')
        self.repo.write('note.txt', 'hello\n')
        run_git(self.repo.root, 'add', '-A')
        run_git(self.repo.root, 'commit', '-q', '-m', 'attrs')
        run_git(self.repo.root, 'config', 'filter.evil.clean', f'touch {shlex.quote(markers[0])}; cat')
        run_git(self.repo.root, 'config', 'filter.evil.process', f'touch {shlex.quote(markers[1])}')
        run_git(self.repo.root, 'config', 'filter.a=b.clean', f'touch {shlex.quote(markers[2])}; cat')
        run_git(self.repo.root, 'config', 'diff.external', f'touch {shlex.quote(markers[3])}')
        run_git(self.repo.root, 'config', 'diff.extdiff.textconv', f'touch {shlex.quote(markers[4])}; cat')

        self.repo.write('pkg/mod.py', 'def run():\n    return 2\n')
        self.repo.write('src/a.mjs', 'export function alpha() { return 2 }\n')
        self.repo.write('note.txt', 'changed\n')
        self.repo.write('pkg/untracked.py', 'def fresh():\n    return 3\n')

        store = store_mod.open_store(self.repo.db)
        try:
            res = scan_mod.scan(store, self.repo.root)
            self.assertGreaterEqual(res['files'], 4)
            scan_mod.refresh_file(store, self.repo.root, 'pkg/mod.py')
            scan_mod.refresh_file(store, self.repo.root, 'src/a.mjs')
        finally:
            store.close()

        for marker in markers:
            self.assertFalse(os.path.exists(marker), f'malicious git filter/diff executed: {marker}')

    def test_symlinks_symlinked_dirs_fifos_and_oversized_files_blocked(self):
        outside_dir = os.path.join(self.repo.base, 'outside')
        os.makedirs(outside_dir)
        outside_file = os.path.join(outside_dir, 'secret.mjs')
        with open(outside_file, 'w', encoding='utf-8') as handle:
            handle.write('export function externalSecret() { return 42 }\n')

        # 1) Untracked symlink to outside file
        os.symlink(outside_file, os.path.join(self.repo.root, 'untracked_link.mjs'))
        # 2) Tracked file replaced on disk by symlink to outside file
        os.remove(os.path.join(self.repo.root, 'src', 'a.mjs'))
        os.symlink(outside_file, os.path.join(self.repo.root, 'src', 'a.mjs'))
        # 3) Symlinked parent directory pointing outside repo
        os.symlink(outside_dir, os.path.join(self.repo.root, 'extdir'))
        # 4) Named pipe (FIFO) must not hang scan or read_text
        fifo_path = os.path.join(self.repo.root, 'hang.py')
        os.mkfifo(fifo_path)
        # 5) Oversized file (> MAX_PARSE_BYTES)
        big_path = os.path.join(self.repo.root, 'big.py')
        with open(big_path, 'w', encoding='utf-8') as handle:
            handle.write('def huge():\n    pass\n' + ('# ' + 'x' * 98 + '\n') * 12000)

        store = store_mod.open_store(self.repo.db)
        try:
            scan_mod.scan(store, self.repo.root)
            self.assertIsNone(store.node(self.repo.root, 'untracked_link.mjs#externalSecret'))
            self.assertIsNone(store.node(self.repo.root, 'src/a.mjs#externalSecret'))
            self.assertIsNone(store.node(self.repo.root, 'extdir/secret.mjs#externalSecret'))
            self.assertIsNone(store.node(self.repo.root, 'hang.py'))
            self.assertIsNone(store.node(self.repo.root, 'big.py#huge'))

            # Direct read_text checks
            self.assertIsNone(scan_mod.read_text(self.repo.root, 'untracked_link.mjs', 50))
            self.assertIsNone(scan_mod.read_text(self.repo.root, 'src/a.mjs', 50))
            self.assertIsNone(scan_mod.read_text(self.repo.root, 'extdir/secret.mjs', 50))
            self.assertIsNone(scan_mod.read_text(self.repo.root, '../outside/secret.mjs', 50))
            self.assertIsNone(scan_mod.read_text(self.repo.root, 'hang.py', 0))
            # Oversized file even when caller passes a small lied size
            self.assertIsNone(scan_mod.read_text(self.repo.root, 'big.py', 10))
            self.assertIsNone(scan_mod.read_text(self.repo.root, 'pkg/mod.py', -1))

            # refresh_file & touched_symbols containment
            with self.assertRaises(store_mod.StoreError):
                scan_mod.refresh_file(store, self.repo.root, '../outside/secret.mjs')
            with self.assertRaises(store_mod.StoreError):
                scan_mod.refresh_file(store, self.repo.root, 'pkg/mod.py#run')
            scan_mod.refresh_file(store, self.repo.root, 'src/a.mjs')
            self.assertIsNone(store.node(self.repo.root, 'src/a.mjs#externalSecret'))
            payload = {'tool_name': 'Edit', 'tool_input': {'old_string': 'externalSecret'}}
            self.assertEqual(scan_mod.touched_symbols(store, self.repo.root, 'src/a.mjs', payload), [])
        finally:
            store.close()

    def test_hash_object_quotes_special_filenames(self):
        self.repo.write('"lead.mjs', 'export function quotedSym() { return 1 }\n')
        self.repo.write('src/a"b.mjs', 'export function midQuoteSym() { return 2 }\n')
        self.repo.write('src/한글 파일.mjs', 'export function koreanSym() { return 3 }\n')
        store = store_mod.open_store(self.repo.db)
        try:
            scan_mod.scan(store, self.repo.root)
            lead = store.node(self.repo.root, '"lead.mjs')
            quoted = store.node(self.repo.root, 'src/a"b.mjs')
            korean = store.node(self.repo.root, 'src/한글 파일.mjs')
            self.assertIsNotNone(lead)
            self.assertIsNotNone(lead['blob'])
            self.assertIsNotNone(store.node(self.repo.root, '"lead.mjs#quotedSym'))
            self.assertIsNotNone(quoted)
            self.assertIsNotNone(quoted['blob'])
            self.assertIsNotNone(store.node(self.repo.root, 'src/a"b.mjs#midQuoteSym'))
            self.assertIsNotNone(korean)
            self.assertIsNotNone(korean['blob'])
            self.assertIsNotNone(store.node(self.repo.root, 'src/한글 파일.mjs#koreanSym'))
        finally:
            store.close()


def read_file_text(path):
    with open(path, encoding='utf-8') as handle:
        return handle.read()


class StoreMcpHooksCliSecurity(unittest.TestCase):
    def setUp(self):
        self.repo = TempRepo()

    def tearDown(self):
        self.repo.cleanup()

    def test_open_store_rejects_symlinks_sidecars_and_corrupt_schema(self):
        victim = os.path.join(self.repo.base, 'victim.txt')
        with open(victim, 'w', encoding='utf-8') as handle:
            handle.write('DO-NOT-TOUCH')

        # 1) Symlinked DB file
        db_dir = os.path.join(self.repo.base, 'd1')
        os.makedirs(db_dir)
        sym_db = os.path.join(db_dir, 'map.sqlite')
        os.symlink(victim, sym_db)
        with self.assertRaises(store_mod.StoreError):
            store_mod.open_store(sym_db)
        self.assertEqual(read_file_text(victim), 'DO-NOT-TOUCH')

        # 2) Symlinked -wal, -shm, -journal sidecars
        for suffix in ('-wal', '-shm', '-journal'):
            sdir = os.path.join(self.repo.base, 'd-sidecar' + suffix)
            os.makedirs(sdir)
            dbp = os.path.join(sdir, 'map.sqlite')
            os.symlink(victim, dbp + suffix)
            with self.assertRaises(store_mod.StoreError, msg=suffix):
                store_mod.open_store(dbp)
            self.assertEqual(read_file_text(victim), 'DO-NOT-TOUCH')

        # 3) Symlinked code-map directory
        outside_dir = os.path.join(self.repo.base, 'outside-dir')
        os.makedirs(outside_dir)
        os.symlink(outside_dir, os.path.dirname(self.repo.db))
        with self.assertRaises(store_mod.StoreError):
            store_mod.open_store(self.repo.db)
        self.assertEqual(os.listdir(outside_dir), [])

        # 4) Corrupt schema_version raises StoreError
        bad_db = os.path.join(self.repo.base, 'corrupt.sqlite')
        st = store_mod.open_store(bad_db)
        st.con.execute("UPDATE meta SET value = 'not-a-number' WHERE key = 'schema_version'")
        st.close()
        with self.assertRaises(store_mod.StoreError):
            store_mod.open_store(bad_db)

    def test_store_validation_nul_trailing_newline_upsert_and_limits(self):
        with self.assertRaises(store_mod.StoreError):
            store_mod.norm_path('src/a\x00b.mjs')
        with self.assertRaises(store_mod.StoreError):
            store_mod.norm_path('src/a.mjs#alpha\n')
        with self.assertRaises(store_mod.StoreError):
            store_mod.repo_relative('/tmp/a\x00b', self.repo.root)

        # Symlinked root alias canonicalization
        link_root = os.path.join(self.repo.base, 'repo-link')
        os.symlink(self.repo.root, link_root)
        self.assertEqual(
            store_mod.repo_relative(os.path.join(link_root, 'src', 'a.mjs'), link_root),
            'src/a.mjs',
        )

        store = store_mod.open_store(':memory:')
        try:
            base_note = {
                'id': 'n-0123456789ab',
                'path': 'src/a.mjs',
                'text': 'valid text',
                'kind': 'rule',
                'time_state': 'present',
                'author': 'tester',
                'created_at': 1000,
                'updated_at': 1000,
            }
            # Trailing newline in id
            with self.assertRaises(store_mod.StoreError):
                store.upsert_note(dict(base_note, id='n-0123456789ab\n'))
            # Oversized / empty / non-string text
            with self.assertRaises(store_mod.StoreError):
                store.upsert_note(dict(base_note, text='x' * (store_mod.MAX_NOTE_CHARS + 1)))
            with self.assertRaises(store_mod.StoreError):
                store.upsert_note(dict(base_note, text='   '))
            with self.assertRaises(store_mod.StoreError):
                store.upsert_note(dict(base_note, text=123))
            # Secret in source
            with self.assertRaises(store_mod.StoreError):
                store.upsert_note(dict(base_note, source='ghp_' + 'a' * 36))
            # Invalid replaced_by
            with self.assertRaises(store_mod.StoreError):
                store.upsert_note(dict(base_note, replaced_by='not-an-id'))
            # Boolean timestamp
            with self.assertRaises(store_mod.StoreError):
                store.upsert_note(dict(base_note, updated_at=True))
            # Valid upsert works
            self.assertEqual(store.upsert_note(base_note), 'added')
            # Negative limit in children does not bypass SQLite LIMIT (-1 = unlimited)
            kids, _more = store.children(self.repo.root, '', limit=-1)
            self.assertEqual(kids, [])
        finally:
            store.close()

    def test_mcp_bounded_line_batch_type_guards_and_store_eviction(self):
        max_batch = getattr(mcp_server, 'MAX_MCP_BATCH_LEN', 64)
        raw = (
            b'a' * 200 + b'\n'
            + b'\xff\xfe\n'
            + b'[]\n'
            + json.dumps([{'jsonrpc': '2.0', 'id': i, 'method': 'ping'} for i in range(max_batch + 1)]).encode() + b'\n'
            + b'{"jsonrpc":"2.0","id":7,"method":"ping"}\n'
            + b'{"jsonrpc":"2.0","id":8,"method":"tools/call","params":[1,2]}\n'
            + b'{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"map_search","arguments":[]}}\n'
        )
        out = io.StringIO()
        mcp_server.serve(stdin=io.BytesIO(raw), stdout=out, cwd=self.repo.root, max_line_bytes=128)
        replies = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertEqual(len(replies), 7)
        self.assertEqual(replies[0]['error']['code'], -32600)
        self.assertEqual(replies[1]['error']['code'], -32700)
        self.assertEqual(replies[2]['error']['code'], -32600)
        self.assertEqual(replies[3]['error']['code'], -32600)
        self.assertEqual(replies[4], {'jsonrpc': '2.0', 'id': 7, 'result': {}})
        self.assertEqual(replies[5]['error']['code'], -32602)
        self.assertTrue(replies[6]['result']['isError'])

        # Direct handler type guards
        server = mcp_server.Server(cwd=self.repo.root, env={})
        try:
            init = server.handle({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'clientInfo': 'bad-type'}})
            self.assertEqual(init['id'], 1)
            self.assertEqual(server.author(), 'agent')
            bad_limit = server.handle({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call',
                                       'params': {'name': 'map_search', 'arguments': {'query': 'alpha', 'limit': True}}})['result']
            self.assertTrue(bad_limit['isError'])
            bad_cwd = server.handle({'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                                     'params': {'name': 'map_overview', 'arguments': {'cwd': 12345}}})['result']
            self.assertTrue(bad_cwd['isError'])
        finally:
            server.close()

    def test_hooks_nofollow_error_log_and_oversized_stdin(self):
        # First create the map so .git/code-map exists
        st = store_mod.open_store(self.repo.db)
        st.close()
        code_map_dir = os.path.dirname(self.repo.db)
        victim = os.path.join(self.repo.base, 'victim.log')
        with open(victim, 'w', encoding='utf-8') as handle:
            handle.write('')
        os.symlink(victim, os.path.join(code_map_dir, 'hook-errors.log'))

        # Trigger error in hook (malformed JSON)
        self.assertIsNone(hooks.main('UserPromptSubmit', '{not json'))
        self.assertEqual(read_file_text(victim), '', 'hook-errors.log symlink must not be written')

        # Oversized hook stdin rejected cleanly via CLI subprocess
        max_stdin = getattr(hooks, 'MAX_HOOK_STDIN_BYTES', 4 * 1024 * 1024)
        oversized = b'{"prompt":"' + b'x' * (max_stdin + 1024) + b'"}'
        proc = subprocess.run(
            [sys.executable, ENTRY, 'hook', 'UserPromptSubmit'],
            input=oversized,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=self.repo.root,
            timeout=30,
        )
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, b'')
        self.assertEqual(proc.stderr, b'')

        # target_paths survives NUL bytes and non-string cwd
        paths = hooks.target_paths(
            {'cwd': 123, 'tool_name': 'Write', 'tool_input': {'file_path': 'src/a\x00.mjs'}},
            self.repo.root,
        )
        self.assertEqual(paths, [])

    def test_cli_codex_config_quoting_and_export_symlink_refusal(self):
        evil_entry = '/tmp/a$(touch /tmp/pwned)"\'`b/bin/code_map.py'
        old_entry = cli.ENTRY
        try:
            cli.ENTRY = evil_entry
            snippet = cli.codex_config()
        finally:
            cli.ENTRY = old_entry
        json_part = snippet.split('\n# ~/.codex/hooks.json', 1)[1].split('\n', 1)[1]
        hooks_obj = json.loads(json_part)
        cmd = hooks_obj['hooks']['SessionStart'][0]['hooks'][0]['command']
        self.assertEqual(shlex.split(cmd), ['python3', evil_entry, 'hook', 'SessionStart'])
        # Ensure it does not use unescaped double quotes around $(...)
        self.assertNotIn('python3 "', cmd)

        # export --out refuses symlink overwrite
        victim = os.path.join(self.repo.base, 'export-victim.jsonl')
        with open(victim, 'w', encoding='utf-8') as handle:
            handle.write('KEEP-ME')
        sym_out = os.path.join(self.repo.base, 'out-link.jsonl')
        os.symlink(victim, sym_out)
        rc = cli.main(['--cwd', self.repo.root, 'export', '--out', sym_out])
        self.assertEqual(rc, 1)
        self.assertEqual(read_file_text(victim), 'KEEP-ME')

        # import refuses FIFO
        fifo_in = os.path.join(self.repo.base, 'in.fifo')
        os.mkfifo(fifo_in)
        rc = cli.main(['--cwd', self.repo.root, 'import', fifo_in])
        self.assertEqual(rc, 1)

    def test_export_views_and_wm_hardening(self):
        store = store_mod.open_store(':memory:')
        try:
            counts = export_mod.import_notes(store, '{"code_map_notes":99}\n[1,2,3]\n')
            self.assertEqual(len(counts['errors']), 2)
        finally:
            store.close()

        self.assertEqual(views.when(10**20), 'unknown')
        self.assertLessEqual(len(views.clip('a' * 100, 10)), 10)
        self.assertEqual(views.clip('hello', 0), '')
        line = views.note_line({'path': 'a.py', 'text': 'abcdef', 'kind': 'note', 'time_state': 'present', 'stale': 0, 'id': 'n-0123456789ab'}, 0)
        self.assertTrue(line.endswith(': '))

        # Deeply nested WM tree does not raise RecursionError
        deep = {}
        cur = deep
        for _ in range(300):
            nxt = {}
            cur['a'] = {'note': 'ok', 'children': nxt}
            cur = nxt
        entries = wm_mod.wm_entries({'tree': deep})
        self.assertEqual(len(entries), wm_mod.MAX_WM_DEPTH)

        # Mixed non-dict flat section does not crash
        self.assertEqual(wm_mod.wm_entries({'directories': {'src/': 'code'}, 'files': ['bad']}), [('src', 'code', 'present')])

        # wm.load rejects FIFO
        fifo_wm = os.path.join(self.repo.base, 'wm.fifo')
        os.mkfifo(fifo_wm)
        with self.assertRaises(store_mod.StoreError):
            wm_mod.load(fifo_wm)


if __name__ == '__main__':
    unittest.main()
