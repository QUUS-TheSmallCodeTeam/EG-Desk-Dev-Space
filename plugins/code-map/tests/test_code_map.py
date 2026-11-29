"""code-map tests (standard library unittest, Python 3.9+). Run: python3 -m unittest discover -s plugins/code-map/tests"""
import io
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
sys.path.insert(0, PLUGIN)

from code_map import export as export_mod  # noqa: E402
from code_map import hooks  # noqa: E402
from code_map import mcp_server  # noqa: E402
from code_map import scan as scan_mod  # noqa: E402
from code_map import store as store_mod  # noqa: E402
from code_map import wm as wm_mod  # noqa: E402

ENTRY = os.path.join(PLUGIN, 'bin', 'code_map.py')
# CODE_MAP_BIN=<the Rust code-map binary> runs the process-level tests (hooks, MCP over stdio, parallel writes) against it
# instead of this Python entry (design §14.6 R0: the same tests for both implementations).
CODE_MAP_BIN = os.environ.get('CODE_MAP_BIN')


def entry(*args):
    return [CODE_MAP_BIN, *args] if CODE_MAP_BIN else [sys.executable, ENTRY, *args]
GIT_ENV = dict(os.environ, GIT_AUTHOR_NAME='t', GIT_AUTHOR_EMAIL='t@example.com', GIT_COMMITTER_NAME='t', GIT_COMMITTER_EMAIL='t@example.com')
FILES = {
    'src/a.mjs': "import { bee } from './b.mjs'\nimport data from './data.json'\nexport function alpha() { return bee() }\nexport const BETA = 1\nclass Gamma {}\n",
    'src/b.mjs': 'export default function bee() { return 2 }\n',
    'src/a.test.mjs': "import { alpha } from './a.mjs'\n",
    'src/data.json': '{"x": 1}\n',
    'pkg/__init__.py': '',
    'pkg/mod.py': 'from .util import x\n\ndef run():\n    return x\n\nclass Thing:\n    pass\n',
    'pkg/util.py': 'x = 1\n',
    'pkg/test_mod.py': 'from pkg.mod import run\n',
    'README.md': '# demo\n',
}


def git(cwd, *args):
    return subprocess.run(('git', '-C', cwd) + args, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=GIT_ENV).stdout.decode()


class Repo:
    def __init__(self):
        self.base = tempfile.mkdtemp(prefix='code-map-test-')
        self.root = os.path.realpath(os.path.join(self.base, 'repo'))
        os.makedirs(self.root)
        git(self.root, 'init', '-q', '-b', 'main')
        for path, text in FILES.items():
            self.write(path, text)
        with open(os.path.join(self.root, 'img.bin'), 'wb') as handle:
            handle.write(b'\x00\x01binary')
        git(self.root, 'add', '-A')
        git(self.root, 'commit', '-q', '-m', 'init')
        self.info = scan_mod.repo_info(self.root)
        self.db = scan_mod.db_path(self.info)

    def write(self, path, text):
        full = os.path.join(self.root, path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, 'w', encoding='utf-8') as handle:
            handle.write(text)

    def store(self):
        return store_mod.open_store(self.db)

    def cleanup(self):
        shutil.rmtree(self.base, ignore_errors=True)


class PathsAndTerms(unittest.TestCase):
    def test_norm_path_and_ancestors(self):
        self.assertEqual(store_mod.norm_path('./src/a.mjs'), 'src/a.mjs')
        self.assertEqual(store_mod.norm_path('src/'), 'src')
        self.assertEqual(store_mod.norm_path(''), '')
        self.assertEqual(store_mod.norm_path('src/a.mjs#alpha'), 'src/a.mjs#alpha')
        for bad in ('../x', 'a/../../x', '/etc/passwd', 'C:/x', '~/x', 'a.mjs#not an id'):
            with self.assertRaises(store_mod.StoreError, msg=bad):
                store_mod.norm_path(bad)
        root = os.path.realpath(tempfile.gettempdir())
        self.assertEqual(store_mod.repo_relative(os.path.join(root, 'a', 'b.py#f'), root), 'a/b.py#f')
        self.assertEqual(store_mod.repo_relative('rel/x.py', root), 'rel/x.py')
        self.assertEqual(store_mod.repo_relative(root, root), '')
        with self.assertRaises(store_mod.StoreError):
            store_mod.repo_relative('/etc/passwd', os.path.join(root, 'not-a-parent-of-etc'))
        self.assertEqual(store_mod.ancestors('a/b/c.py#f'), ['a/b/c.py', 'a/b', 'a', ''])
        self.assertEqual(store_mod.ancestors('top.md'), [''])

    def test_query_terms(self):
        terms = store_mod.query_terms('디스크 저널에서 민감 칸 처리 좀 고쳐줘 journalSafeEntry ./src/a.mjs')
        self.assertIn('journalsafeentry', terms)
        self.assertIn('src/a.mjs', terms)
        self.assertIn('저널', terms)
        self.assertNotIn('좀', terms)
        self.assertEqual(store_mod.query_terms(None), [])


class ScanAndStore(unittest.TestCase):
    def setUp(self):
        self.repo = Repo()
        self.store = self.repo.store()

    def tearDown(self):
        self.store.close()
        self.repo.cleanup()

    def test_map_lives_in_the_git_dir_and_git_status_stays_clean(self):
        scan_mod.scan(self.store, self.repo.root)
        self.assertTrue(self.repo.db.startswith(os.path.join(self.repo.root, '.git')))
        self.assertEqual(git(self.repo.root, 'status', '--porcelain'), '')

    def test_scan_structure_symbols_imports_tests(self):
        result = scan_mod.scan(self.store, self.repo.root)
        self.assertEqual(result['files'], len(FILES) + 1)
        node = lambda p: self.store.node(self.repo.root, p)
        for symbol in ('src/a.mjs#alpha', 'src/a.mjs#BETA', 'src/a.mjs#Gamma', 'src/b.mjs#bee', 'pkg/mod.py#run', 'pkg/mod.py#Thing'):
            self.assertIsNotNone(node(symbol), symbol)
        self.assertEqual(node('src/a.mjs#alpha')['line'], 3)
        self.assertEqual(node('src')['kind'], 'folder')
        self.assertEqual(node('img.bin')['kind'], 'file')
        self.assertIsNone(node('img.bin#x'))
        out, inc = self.store.edges_of(self.repo.root, 'src/a.mjs')
        self.assertIn({'path': 'src/b.mjs', 'kind': 'imports'}, out)
        self.assertIn({'path': 'src/data.json', 'kind': 'imports'}, out)
        self.assertIn({'path': 'src/a.test.mjs', 'kind': 'tests'}, inc)
        out, _ = self.store.edges_of(self.repo.root, 'pkg/mod.py')
        self.assertIn({'path': 'pkg/util.py', 'kind': 'imports'}, out)
        out, _ = self.store.edges_of(self.repo.root, 'pkg/test_mod.py')
        self.assertIn({'path': 'pkg/mod.py', 'kind': 'tests'}, out)
        self.assertIn({'path': 'pkg/mod.py', 'kind': 'imports'}, out)

    def test_rescan_reuses_unchanged_files_and_is_deterministic(self):
        scan_mod.scan(self.store, self.repo.root)
        first = [tuple(r) for r in self.store.con.execute('SELECT * FROM nodes ORDER BY path')]
        changes = self.store.con.total_changes
        second_result = scan_mod.scan(self.store, self.repo.root)
        second = [tuple(r) for r in self.store.con.execute('SELECT * FROM nodes ORDER BY path')]
        self.assertEqual(first, second)
        self.assertEqual(second_result['parsed'], 0)
        self.assertLessEqual(self.store.con.total_changes - changes, 3, 'an unchanged checkout writes only its scan record')
        self.repo.write('src/b.mjs', 'export default function bee() { return 9 }\nexport function wasp() {}\n')
        scan_mod.scan(self.store, self.repo.root)
        self.assertIsNotNone(self.store.node(self.repo.root, 'src/b.mjs#wasp'))
        self.assertEqual([h['path'] for h in self.store.search(self.repo.root, 'wasp')], ['src/b.mjs#wasp'])
        os.remove(os.path.join(self.repo.root, 'src/b.mjs'))
        scan_mod.scan(self.store, self.repo.root)
        self.assertIsNone(self.store.node(self.repo.root, 'src/b.mjs#wasp'))
        self.assertEqual(self.store.search(self.repo.root, 'wasp'), [], 'a removed file leaves nothing in the index')

    def test_untracked_files_and_working_changes(self):
        scan_mod.scan(self.store, self.repo.root)
        note = self.store.add_note('src/a.mjs', 'alpha must stay pure', kind='rule', root=self.repo.root)
        sym_note = self.store.add_note('src/a.mjs#alpha', 'alpha calls bee', root=self.repo.root)
        folder_note = self.store.add_note('src', 'browser code', kind='decision', root=self.repo.root)
        self.assertIsNotNone(note['anchor_blob'])
        self.assertIsNone(folder_note['anchor_blob'])
        self.repo.write('src/new.mjs', 'export function fresh() {}\n')
        self.repo.write('src/a.mjs', FILES['src/a.mjs'] + 'export function delta() {}\n')
        result = scan_mod.scan(self.store, self.repo.root)
        self.assertEqual(result['newly_stale'], 1, 'the file note only: adding delta did not touch the lines of alpha')
        self.assertEqual(self.store.node(self.repo.root, 'src/new.mjs')['tracked'], 0)
        self.assertIsNotNone(self.store.node(self.repo.root, 'src/new.mjs#fresh'))
        self.assertIsNotNone(self.store.node(self.repo.root, 'src/a.mjs#delta'))
        self.assertEqual(self.store.get_note(note['id'])['stale'], 1)
        self.assertEqual(self.store.get_note(sym_note['id'])['stale'], 0)
        self.assertEqual(self.store.get_note(folder_note['id'])['stale'], 0)
        self.repo.write('src/a.mjs', FILES['src/a.mjs'].replace('return bee()', 'return bee() + 1') + 'export function delta() {}\n')
        self.assertEqual(scan_mod.scan(self.store, self.repo.root)['newly_stale'], 1, 'now alpha itself changed')
        self.assertEqual(self.store.get_note(sym_note['id'])['stale'], 1)
        confirmed = self.store.update_note(note['id'], confirm=True, root=self.repo.root)
        self.assertEqual(confirmed['stale'], 0)
        self.assertEqual(confirmed['anchor_blob'], self.store.node(self.repo.root, 'src/a.mjs')['blob'])
        self.assertEqual(scan_mod.scan(self.store, self.repo.root)['newly_stale'], 0)
        self.assertEqual(self.store.get_note(sym_note['id'])['stale'], 1, 'confirming one note leaves the others stale')
        self.assertEqual(self.store.mark_stale(self.repo.root, 'src/a.mjs'), [note['id']], 'an edit marks the notes that were not stale yet')
        self.assertEqual(self.store.mark_stale(self.repo.root, 'src/a.mjs#alpha'), [], 'a symbol path marks its file, already stale')

    def test_notes_order_validation_replace_and_search(self):
        scan_mod.scan(self.store, self.repo.root)
        root = self.repo.root
        file_note = self.store.add_note('src/a.mjs', '민감 칸 값은 쓰기 직전에 다시 거른다', kind='rule', root=root)
        self.store.add_note('src/a.mjs#alpha', 'alpha는 순수 함수', root=root)
        self.store.add_note('src', '브라우저 쪽 코드', kind='decision', root=root)
        self.store.add_note('', '저장소 전체 규칙', kind='rule', root=root)
        order = [n['path'] for n in self.store.notes_for('src/a.mjs')]
        self.assertEqual(order, ['src/a.mjs', 'src/a.mjs#alpha', 'src', ''])
        for bad in ({'text': ''}, {'text': 'x', 'kind': 'nope'}, {'text': 'x', 'time_state': 'later'},
                    {'text': 'key sk-proj-' + 'A' * 30}, {'text': 'x' * (store_mod.MAX_NOTE_CHARS + 1)}):
            with self.assertRaises(store_mod.StoreError, msg=str(bad)[:40]):
                self.store.add_note('src/a.mjs', **bad)
        newer = self.store.add_note('src/a.mjs', '민감 칸 값은 journalSafeEntry로 거른다', kind='rule', replaces=file_note['id'], root=root)
        self.assertEqual(self.store.get_note(file_note['id'])['replaced_by'], newer['id'])
        with self.assertRaises(store_mod.StoreError):
            self.store.add_note('src/a.mjs', 'again', replaces=file_note['id'])
        self.assertNotIn(file_note['id'], [n['id'] for n in self.store.notes_for('src/a.mjs')])
        hits = self.store.search(root, '민감 칸 처리')
        self.assertEqual(hits[0]['type'], 'note')
        self.assertEqual(hits[0]['note']['id'], newer['id'])
        self.assertNotIn(file_note['id'], [h['note']['id'] for h in hits if h['type'] == 'note'])
        paths = [h['path'] for h in self.store.search(root, 'alpha')]
        self.assertIn('src/a.mjs#alpha', paths)
        self.assertEqual(self.store.search(root, '   '), [])
        self.assertEqual(self.store.counts(), {'notes': 4, 'stale': 0})


class ExportAndWm(unittest.TestCase):
    def setUp(self):
        self.repo = Repo()
        self.store = self.repo.store()
        scan_mod.scan(self.store, self.repo.root)

    def tearDown(self):
        self.store.close()
        self.repo.cleanup()

    def test_export_is_deterministic_and_round_trips(self):
        a = self.store.add_note('src/a.mjs', 'one', kind='rule', root=self.repo.root)
        self.store.add_note('src', 'two', time_state='future', root=self.repo.root)
        self.store.add_note('src/a.mjs', 'three', replaces=a['id'], root=self.repo.root)
        text = export_mod.export_notes(self.store)
        self.assertEqual(text, export_mod.export_notes(self.store))
        self.assertEqual(text.splitlines()[0], '{"code_map_notes":1}')
        other_db = os.path.join(self.repo.base, 'other.sqlite')
        other = store_mod.open_store(other_db)
        try:
            counts = export_mod.import_notes(other, text)
            self.assertEqual((counts['added'], counts['updated'], counts['kept'], counts['errors']), (3, 0, 0, []))
            self.assertEqual(export_mod.export_notes(other), text)
            again = export_mod.import_notes(other, text + '{"broken"\n')
            self.assertEqual((again['added'], again['kept'], len(again['errors'])), (0, 3, 1))
            self.assertEqual([h['note']['text'] for h in other.search(self.repo.root, 'three') if h['type'] == 'note'], ['three'])
        finally:
            other.close()

    def test_wm_flat_and_nested_maps(self):
        flat = {'version': 40, 'directories': {'src/': 'browser code', 'gone/': 'old folder'}, 'key_files': {'src/a.mjs': 'entry', 'README.md': ''},
                'files': {'pkg/mod.py': {'note': 'runner', 't': 'future'}}}
        counts = wm_mod.import_wm(self.store, flat, root=self.repo.root, source='wm v40')
        self.assertEqual((counts['added'], counts['same'], counts['refused']), (4, 0, []))
        self.assertEqual(wm_mod.import_wm(self.store, flat, root=self.repo.root)['same'], 4)
        flat['key_files']['src/a.mjs'] = 'entry point'
        counts = wm_mod.import_wm(self.store, flat, root=self.repo.root)
        self.assertEqual((counts['replaced'], counts['same']), (1, 3))
        live = [n['text'] for n in self.store.notes_for('src/a.mjs', with_ancestors=False, with_symbols=False)]
        self.assertEqual(live, ['entry point'])
        self.assertEqual([n['time_state'] for n in self.store.notes_for('pkg/mod.py', with_ancestors=False)], ['future'])
        nested = {'tree': {'src/': {'t': 'present', 'note': 'browser code', 'children': {'b.mjs': {'t': 'alt', 'note': 'kept for later'}}},
                           'pkg/': {'t': 'vision', 'note': '', 'children': {}}}}
        entries = wm_mod.wm_entries(nested)
        self.assertEqual(entries, [('src', 'browser code', 'present'), ('src/b.mjs', 'kept for later', 'alt')])
        long_map = {'key_files': {'README.md': 'x' * (store_mod.MAX_NOTE_CHARS + 50)}}
        self.assertEqual(wm_mod.import_wm(self.store, long_map, root=self.repo.root)['cut'], 1)


class McpServer(unittest.TestCase):
    def setUp(self):
        self.repo = Repo()

    def tearDown(self):
        self.repo.cleanup()

    def test_tools_through_the_handler(self):
        server = mcp_server.Server(cwd=self.repo.root, env={})
        try:
            init = server.handle({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize',
                                  'params': {'protocolVersion': '2025-06-18', 'clientInfo': {'name': 'claude-code', 'version': '2'}, 'capabilities': {}}})
            self.assertEqual(init['result']['protocolVersion'], '2025-06-18')
            self.assertEqual(init['result']['serverInfo']['name'], 'code-map')
            self.assertEqual(server.handle({'jsonrpc': '2.0', 'id': 9, 'method': 'initialize', 'params': {'protocolVersion': '1999-01-01'}})['result']['protocolVersion'],
                             mcp_server.PROTOCOL_VERSIONS[1])
            server.client = {'name': 'claude-code'}
            self.assertIsNone(server.handle({'jsonrpc': '2.0', 'method': 'notifications/initialized'}))
            names = [t['name'] for t in server.handle({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'})['result']['tools']]
            self.assertEqual(names, ['map_overview', 'map_search', 'map_node', 'map_note', 'map_note_update', 'map_refresh'])

            def call(name, args):
                result = server.handle({'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}})['result']
                return result['content'][0]['text'], result['isError']

            text, err = call('map_note', {'path': 'src/a.mjs', 'text': 'alpha must stay pure', 'kind': 'rule'})
            self.assertFalse(err)
            note_id = text.split()[2].rstrip('.')
            self.assertIn('agent:claude-code', json.dumps(server.stores[self.repo.db].get_note(note_id)))
            text, err = call('map_search', {'query': 'pure'})
            self.assertIn(note_id, text)
            text, err = call('map_node', {'path': os.path.join(self.repo.root, 'src', 'a.mjs')})
            self.assertIn('Symbols: alpha (L3), BETA (L4), Gamma (L5)', text)
            self.assertIn('Tested by: src/a.test.mjs', text)
            text, err = call('map_note_update', {'id': note_id, 'time_state': 'past'})
            self.assertIn('[rule, past]', text)
            text, err = call('map_note', {'path': '../x', 'text': 'no'})
            self.assertTrue(err)
            text, err = call('map_note', {'path': 'src', 'text': 'token ghp_' + 'a' * 36})
            self.assertTrue(err)
            self.assertIn('secret', text)
            text, err = call('map_refresh', {})
            self.assertIn('Rescanned', text)
            text, err = call('map_overview', {'cwd': self.repo.base})
            self.assertTrue(err)
            self.assertEqual(server.handle({'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'rm_rf'}})['error']['code'], -32602)
            self.assertEqual(server.handle({'jsonrpc': '2.0', 'id': 5, 'method': 'nope'})['error']['code'], -32601)
        finally:
            server.close()

    def test_server_started_in_the_plugin_folder_requires_cwd(self):
        server = mcp_server.Server(cwd=mcp_server.PLUGIN_ROOT, env={})
        try:
            tools = server.handle({'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'})['result']['tools']
            self.assertTrue(all('cwd' in t['inputSchema']['required'] for t in tools))
            self.assertIn('working directory', tools[1]['inputSchema']['properties']['cwd']['description'])
            missing = server.handle({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'map_search', 'arguments': {'query': 'bee'}}})['result']
            self.assertTrue(missing['isError'])
            self.assertIn('cwd', missing['content'][0]['text'])
            found = server.handle({'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                                   'params': {'name': 'map_search', 'arguments': {'query': 'bee', 'cwd': os.path.join(self.repo.root, 'src')}}})['result']
            self.assertFalse(found['isError'])
            self.assertIn('src/b.mjs#bee', found['content'][0]['text'])
            hinted = mcp_server.Server(cwd=mcp_server.PLUGIN_ROOT, env={'CLAUDE_PROJECT_DIR': self.repo.root})
            self.assertEqual(hinted.tools(), mcp_server.TOOLS, 'Claude Code names the project: cwd stays optional')
            hinted.close()
        finally:
            server.close()

    def test_stdio_process(self):
        lines = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-11-25', 'clientInfo': {'name': 'codex-mcp-client'}, 'capabilities': {}}},
            {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'map_search', 'arguments': {'query': 'bee'}}},
        ]
        stdin = '\n'.join(json.dumps(x) for x in lines) + '\nnot json\n'
        out = subprocess.run(entry('mcp'), input=stdin.encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             cwd=self.repo.root, timeout=60, env=dict(os.environ, CODE_MAP_ROOT=''))
        replies = [json.loads(x) for x in out.stdout.decode().splitlines()]
        self.assertEqual([r.get('id') for r in replies], [1, 2, None])
        self.assertEqual(replies[0]['result']['protocolVersion'], '2025-11-25')
        self.assertIn('src/b.mjs#bee', replies[1]['result']['content'][0]['text'])
        self.assertEqual(replies[2]['error']['code'], -32700)


class Hooks(unittest.TestCase):
    def setUp(self):
        self.repo = Repo()

    def tearDown(self):
        self.repo.cleanup()

    def run_hook(self, event, payload, raw=None):
        # cwd: a hook with unreadable input logs next to the map of the folder it runs in; keep that inside the fixture
        out = subprocess.run(entry('hook', event), input=(raw if raw is not None else json.dumps(payload)).encode(),
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60, cwd=self.repo.root)
        self.assertEqual(out.returncode, 0)
        self.assertEqual(out.stderr, b'')
        text = out.stdout.decode().strip()
        if not text:
            return None
        data = json.loads(text)
        self.assertEqual(data['hookSpecificOutput']['hookEventName'], event)
        return data['hookSpecificOutput']['additionalContext']

    def test_claude_and_codex_payloads(self):
        root = self.repo.root
        self.assertIsNone(self.run_hook('PreToolUse', {'cwd': root, 'tool_name': 'Edit', 'tool_input': {'file_path': os.path.join(root, 'src/a.mjs')}}),
                          'no map yet: nothing, and no map is created by a tool hook')
        self.assertFalse(os.path.exists(self.repo.db))
        context = self.run_hook('SessionStart', {'cwd': root, 'source': 'startup', 'hook_event_name': 'SessionStart'})
        self.assertIn('code-map: repo (main @', context)
        self.assertIn('MCP tools', context)
        store = self.repo.store()
        note = store.add_note('src/a.mjs', '민감 칸 규칙 ZEBRA-41', kind='rule', root=root)
        store.add_note('src', 'folder rule', kind='rule', root=root)
        store.close()
        context = self.run_hook('UserPromptSubmit', {'cwd': os.path.join(root, 'src'), 'prompt': '민감 칸 규칙 알려줘'})
        self.assertIn('ZEBRA-41', context)
        self.assertIsNone(self.run_hook('UserPromptSubmit', {'cwd': root, 'prompt': '<task-notification> 민감 칸'}))
        self.assertIsNone(self.run_hook('UserPromptSubmit', {'cwd': root, 'prompt': 'unrelated words only'}))
        claude_pre = {'cwd': root, 'hook_event_name': 'PreToolUse', 'tool_name': 'Edit', 'tool_input': {'file_path': os.path.join(root, 'src/a.mjs')}}
        context = self.run_hook('PreToolUse', claude_pre)
        self.assertIn(note['id'], context)
        self.assertIn('folder rule', context)
        patch = '*** Begin Patch\n*** Update File: src/a.mjs\n@@\n-a\n+b\n*** Add File: src/brand-new.mjs\n+x\n*** End Patch\n'
        codex_pre = {'cwd': root, 'turn_id': 't', 'model': 'gpt', 'tool_name': 'apply_patch', 'tool_input': {'command': patch}}
        context = self.run_hook('PreToolUse', codex_pre)
        self.assertIn('code-map notes on src/a.mjs', context)
        self.assertIn('src/brand-new.mjs (a new file', context)
        self.repo.write('src/a.mjs', FILES['src/a.mjs'] + '// edited\n')
        context = self.run_hook('PostToolUse', dict(codex_pre, tool_response={}))
        self.assertIn(note['id'], context)
        self.assertIn('marked stale', context)
        self.assertIsNone(self.run_hook('PostToolUse', dict(claude_pre, tool_response={})), 'already stale: nothing new to say')
        self.assertIsNone(self.run_hook('PreToolUse', {'cwd': root, 'tool_name': 'Bash', 'tool_input': {'command': 'ls'}}))
        self.assertIsNone(self.run_hook('PreToolUse', {'cwd': root, 'tool_name': 'Write', 'tool_input': {'file_path': '/etc/hosts'}}))
        self.assertIsNone(self.run_hook('PreToolUse', {'cwd': self.repo.base, 'tool_name': 'Write', 'tool_input': {'file_path': 'x'}}))
        self.assertIsNone(self.run_hook('UserPromptSubmit', None, raw='{not json'))
        con = sqlite3.connect(self.repo.db)
        kinds = [r[0] for r in con.execute('SELECT kind FROM events ORDER BY id')]
        con.close()
        self.assertIn('hook:PreToolUse', kinds)
        self.assertIn('edit', kinds)

    def run_stop(self, payload, env=None):
        out = subprocess.run(entry('hook', 'Stop'), input=json.dumps(payload).encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             timeout=60, env=dict(os.environ, **(env or {})), cwd=self.repo.root)
        self.assertEqual((out.returncode, out.stderr), (0, b''))
        text = out.stdout.decode().strip()
        return json.loads(text) if text else None

    def test_stop_check_is_opt_in_and_raises_each_note_once(self):
        root = self.repo.root
        self.run_hook('SessionStart', {'cwd': root, 'source': 'startup'})
        store = self.repo.store()
        note = store.add_note('src/a.mjs', 'alpha stays pure', kind='rule', root=root)
        other = store.add_note('src/b.mjs#bee', 'bee returns 2', root=root)
        store.close()
        def edit(path, session):
            with open(os.path.join(root, path), 'a', encoding='utf-8') as handle:
                handle.write('\n// edit in %s\n' % session)
            self.run_hook('PostToolUse', {'cwd': root, 'session_id': session, 'tool_name': 'Edit',
                                          'tool_input': {'file_path': os.path.join(root, path)}, 'tool_response': {}})
        edit('src/a.mjs', 's1')
        stop = {'cwd': root, 'session_id': 's1', 'hook_event_name': 'Stop', 'stop_hook_active': False}
        self.assertIsNone(self.run_stop(stop), 'off by default')
        held = self.run_stop(stop, env={'CODE_MAP_STOP_CHECK': '1'})
        self.assertEqual(held['decision'], 'block')
        self.assertIn(note['id'], held['reason'])
        store = self.repo.store()
        store.set_setting('stop-check', 'on')
        store.close()
        self.assertIsNone(self.run_stop(stop), 'a note is raised once per session')
        self.assertIsNone(self.run_stop(dict(stop, session_id='s2')), 'another session edited nothing')
        with open(os.path.join(root, 'src/b.mjs'), 'w', encoding='utf-8') as handle:
            handle.write('export default function bee() { return 3 }\n')
        edit('src/b.mjs', 's1')
        self.assertIsNone(self.run_stop(dict(stop, stop_hook_active=True)), 'never while a Stop continuation runs')
        held = self.run_stop(stop)
        self.assertIn(other['id'], held['reason'])
        self.assertNotIn(note['id'], held['reason'])
        store = self.repo.store()
        store.update_note(note['id'], confirm=True, root=root)
        self.assertEqual([n['id'] for n in store.session_stale_notes('s1')], [], 'confirmed or already raised: nothing left')
        store.close()

    def test_parallel_hooks_and_note_writes_share_the_map(self):
        root = self.repo.root
        self.run_hook('SessionStart', {'cwd': root, 'source': 'startup'})
        store = self.repo.store()
        for i in range(6):
            store.add_note('src/a.mjs', 'note %d' % i, root=root)
        store.close()
        procs = []
        for i in range(8):
            payload = {'cwd': root, 'session_id': 'p%d' % i, 'tool_name': 'Edit', 'tool_input': {'file_path': os.path.join(root, 'src', 'a.mjs' if i % 2 else 'b.mjs')}}
            procs.append(subprocess.Popen(entry('hook', 'PostToolUse' if i % 2 else 'PreToolUse'), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE))
            procs[-1].stdin.write(json.dumps(payload).encode())
            procs[-1].stdin.close()
        for i in range(4):
            procs.append(subprocess.Popen(entry('--cwd', root, 'note', 'src/b.mjs', 'parallel %d' % i), stdout=subprocess.PIPE, stderr=subprocess.PIPE))
        for proc in procs:
            proc.wait(timeout=60)
            err = proc.stderr.read()
            proc.stdout.close()
            proc.stderr.close()
            self.assertEqual(proc.returncode, 0)
            self.assertEqual(err, b'')
        self.assertFalse(os.path.exists(os.path.join(os.path.dirname(self.repo.db), 'hook-errors.log')))
        store = self.repo.store()
        self.assertEqual(len([n for n in store.notes_for('src/b.mjs', with_ancestors=False) if n['text'].startswith('parallel')]), 4)
        self.assertEqual(store.con.execute("SELECT COUNT(*) FROM events WHERE kind = 'edit'").fetchone()[0], 4)
        store.close()

    def test_methods_spans_and_precise_staleness(self):
        root = self.repo.root
        self.repo.write('pkg/store.py', 'class Store:\n    """Notes live here."""\n\n    def add_note(self, text):\n        return text.strip()\n\n'
                        '    async def get_note(self, i):\n        return i\n\n\ndef helper():\n    return 1\n')
        self.repo.write('src/cart.mjs', 'export class Cart {\n  constructor() {\n    this.items = []\n  }\n\n  add(item) {\n    this.items.push(item)\n  }\n\n'
                        '  static empty() { return new Cart() }\n\n  total = () => this.items.length\n}\n\nexport function helper() {\n  return 1\n}\n')
        self.run_hook('SessionStart', {'cwd': root, 'source': 'startup'})
        store = self.repo.store()
        node = lambda p: store.node(root, p)
        self.assertEqual((node('pkg/store.py#Store.add_note')['line'], node('pkg/store.py#Store.add_note')['end_line']), (4, 5))
        self.assertEqual(node('pkg/store.py#Store.get_note')['parent'], 'pkg/store.py#Store')
        self.assertEqual((node('pkg/store.py#Store')['line'], node('pkg/store.py#helper')['line']), (1, 11))
        for member in ('constructor', 'add', 'empty', 'total'):
            self.assertIsNotNone(node('src/cart.mjs#Cart.' + member), member)
        self.assertIsNone(node('src/cart.mjs#Cart.push'), 'a call inside a method is not a member')
        self.assertEqual((node('src/cart.mjs#Cart.add')['line'], node('src/cart.mjs#Cart.add')['end_line']), (6, 8))
        self.assertEqual(store_mod.ancestors('pkg/store.py#Store.add_note')[:2], ['pkg/store.py#Store', 'pkg/store.py'])
        on_add = store.add_note('pkg/store.py#Store.add_note', 'add_note strips text', kind='rule', root=root)
        on_get = store.add_note('pkg/store.py#Store.get_note', 'get_note is async', root=root)
        on_class = store.add_note('pkg/store.py#Store', 'Store is the only writer', kind='decision', root=root)
        on_file = store.add_note('pkg/store.py', 'module of the store', root=root)
        self.assertEqual([n['id'] for n in store.notes_for('pkg/store.py#Store.add_note')][:3], [on_add['id'], on_class['id'], on_file['id']])
        self.assertIn(on_get['id'], [n['id'] for n in store.notes_for('pkg/store.py#Store')], 'a class shows its members\' notes')
        claude_edit = {'cwd': root, 'session_id': 'm1', 'tool_name': 'Edit',
                       'tool_input': {'file_path': os.path.join(root, 'pkg/store.py'), 'old_string': 'return text.strip()', 'new_string': 'return text.strip().lower()'}}
        self.assertEqual(scan_mod.touched_symbols(store, root, 'pkg/store.py', claude_edit), ['pkg/store.py#Store.add_note'])
        codex_patch = {'cwd': os.path.join(root, 'pkg'), 'tool_name': 'apply_patch', 'tool_input': {'command':
                       '*** Begin Patch\n*** Update File: store.py\n@@ async def get_note(self, i):\n-        return i\n+        return i + 1\n*** End Patch\n'}}
        self.assertEqual(scan_mod.touched_symbols(store, root, 'pkg/store.py', codex_patch), ['pkg/store.py#Store.get_note'])
        store.close()
        context = self.run_hook('PreToolUse', claude_edit)
        self.assertIn('this edit touches Store.add_note', context)
        self.assertLess(context.index(on_add['id']), context.index(on_get['id']), 'the touched method\'s note comes first')
        with open(os.path.join(root, 'pkg/store.py'), encoding='utf-8') as handle:
            before = handle.read()
        self.repo.write('pkg/store.py', before.replace('return text.strip()', 'return text.strip().lower()'))
        context = self.run_hook('PostToolUse', dict(claude_edit, tool_response={}))
        self.assertIn(on_add['id'], context)
        self.assertIn(on_file['id'], context)
        self.assertNotIn(on_get['id'], context)
        self.assertNotIn(on_class['id'], context, 'editing a method leaves the class note alone')
        self.assertIn('changed: Store.add_note', context)
        store = self.repo.store()
        self.assertEqual([store.get_note(n['id'])['stale'] for n in (on_add, on_get, on_class, on_file)], [1, 0, 0, 1])
        self.assertEqual(scan_mod.scan(store, root)['newly_stale'], 0, 'a later scan agrees with the hook')
        store.close()

    def test_target_paths(self):
        root = self.repo.root
        payload = {'cwd': os.path.join(root, 'src'), 'tool_name': 'apply_patch',
                   'tool_input': {'command': "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: a.mjs\n*** Move to: b2.mjs\n*** Delete File: ../README.md\nEOF"}}
        self.assertEqual(hooks.target_paths(payload, root), ['src/a.mjs', 'src/b2.mjs', 'README.md'])
        self.assertEqual(hooks.target_paths({'cwd': root, 'tool_name': 'NotebookEdit', 'tool_input': {'notebook_path': 'n.ipynb'}}, root), ['n.ipynb'])
        self.assertEqual(hooks.target_paths({'cwd': root, 'tool_name': 'Write', 'tool_input': {'file_path': '../outside.txt'}}, root), [])


if __name__ == '__main__':
    unittest.main()
