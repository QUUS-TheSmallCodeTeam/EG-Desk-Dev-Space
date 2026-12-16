"""Live cross-process MCP stdio & CLI adversarial E2E tests for Python plugins/code-map (임시 이름, 승인 대기)."""
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
import unicodedata
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
ENTRY = os.path.join(PLUGIN, 'bin', 'code_map.py')
GIT_ENV = dict(
    os.environ,
    GIT_AUTHOR_NAME='p4-e2e',
    GIT_AUTHOR_EMAIL='p4@example.invalid',
    GIT_COMMITTER_NAME='p4-e2e',
    GIT_COMMITTER_EMAIL='p4@example.invalid',
)


def run_git(cwd, *args):
    return subprocess.run(
        ('git', '-C', cwd) + args,
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=GIT_ENV,
    ).stdout.decode('utf-8', 'replace')


class LiveMcpE2E(unittest.TestCase):
    def setUp(self):
        self.base = tempfile.mkdtemp(prefix='codemap-live-e2e-1216-')
        self.root = os.path.realpath(os.path.join(self.base, 'repo'))
        self.outside = os.path.realpath(os.path.join(self.base, 'outside'))
        os.makedirs(self.root)
        os.makedirs(self.outside)
        run_git(self.root, 'init', '-q', '-b', 'main')
        run_git(self.root, 'config', 'core.precomposeunicode', 'false')

        self._write('src/cycleA.mjs', "import { fromB } from './cycleB.mjs'\nexport function fromA() { return fromB() + 1 }\n")
        self._write('src/cycleB.mjs', "import { fromA } from './cycleA.mjs'\nexport function fromB() { return fromA() + 2 }\n")
        self._write('src/한글모듈.mjs', "export function 한글계산() { return 42 }\nexport class 한글저장소 {\n  읽기() { return '확인' }\n}\n")
        self._write('pkg/한국어.py', "def 한글처리():\n    return '완료'\n")
        nfd_name = unicodedata.normalize('NFD', '한글문서')
        self._write(f'src/{nfd_name}.mjs', "export function nfdEntry() { return 1 }\n")
        self._write('src/types.ts', 'export interface Widget { id: string }\n')
        self._write('.gitattributes', '*.mjs filter=evil\n*.ts filter=a=b\n')
        run_git(self.root, 'add', '-A')
        run_git(self.root, 'commit', '-q', '-m', 'init')

        self.sentinel_eq = os.path.join(self.base, 'pwned_eq_filter')
        self.sentinel_fs = os.path.join(self.base, 'pwned_fsmonitor')
        run_git(self.root, 'config', 'core.fsmonitor', f'sh -c "touch {shlex.quote(self.sentinel_fs)}; echo"')
        run_git(self.root, 'config', 'filter.a=b.clean', f'sh -c "touch {shlex.quote(self.sentinel_eq)}; cat"')

        outside_secret = os.path.join(self.outside, 'secret.mjs')
        with open(outside_secret, 'w', encoding='utf-8') as handle:
            handle.write('export function leakedOutsideSecret() { return 999 }\n')
        os.symlink(outside_secret, os.path.join(self.root, 'src', 'escape.mjs'))

    def tearDown(self):
        shutil.rmtree(self.base, ignore_errors=True)

    def _write(self, rel, text):
        full = os.path.join(self.root, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, 'w', encoding='utf-8') as handle:
            handle.write(text)

    def _spawn_mcp(self):
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1')
        for key in ('CODE_MAP_DB', 'CODE_MAP_ROOT', 'CLAUDE_PROJECT_DIR'):
            env.pop(key, None)
        return subprocess.Popen(
            [sys.executable, ENTRY, 'mcp'],
            cwd=self.root,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )

    def _read_json(self, proc):
        line = proc.stdout.readline()
        if not line:
            self.fail(f'unexpected EOF (stderr={proc.stderr.read().decode("utf-8", "replace")})')
        return json.loads(line.decode('utf-8'))

    def test_live_mcp_split_korean_utf8_framing_rce_guards_and_nfc_nfd_symbols(self):
        proc = self._spawn_mcp()
        try:
            # 1. Split multi-byte Korean UTF-8 request mid-character across pipe writes
            req = json.dumps({
                'jsonrpc': '2.0',
                'id': 'ko-1',
                'method': 'tools/call',
                'params': {'name': 'map_node', 'arguments': {'path': 'src/한글모듈.mjs', 'cwd': self.root}},
            }, ensure_ascii=False).encode('utf-8') + b'\n'
            han_pos = req.index('한'.encode('utf-8'))
            proc.stdin.write(req[:han_pos + 1])
            proc.stdin.flush()
            time.sleep(0.02)
            proc.stdin.write(req[han_pos + 1:han_pos + 2])
            proc.stdin.flush()
            time.sleep(0.02)
            proc.stdin.write(req[han_pos + 2:])
            proc.stdin.flush()
            res = self._read_json(proc)
            self.assertEqual(res['id'], 'ko-1')
            self.assertFalse(res['result']['isError'])
            node_text = res['result']['content'][0]['text']
            self.assertIn('한글계산', node_text)
            self.assertIn('한글저장소', node_text)

            # Hostile git config traps never fired
            self.assertFalse(os.path.exists(self.sentinel_fs))
            self.assertFalse(os.path.exists(self.sentinel_eq))

            # 2. Note + node on Korean symbol & Korean Class.method
            for idx, sym_path in enumerate(('src/한글모듈.mjs#한글계산', 'src/한글모듈.mjs#한글저장소.읽기', 'pkg/한국어.py#한글처리'), 1):
                proc.stdin.write((json.dumps({
                    'jsonrpc': '2.0',
                    'id': f'note-{idx}',
                    'method': 'tools/call',
                    'params': {'name': 'map_note', 'arguments': {'path': sym_path, 'text': f'한글 노트 {idx}', 'kind': 'rule', 'cwd': self.root}},
                }, ensure_ascii=False) + '\n').encode('utf-8'))
                proc.stdin.flush()
                nr = self._read_json(proc)
                self.assertFalse(nr['result']['isError'], f'{sym_path}: {nr}')

            # 3. NFD query finds NFC symbol/note & NFC query finds NFD file
            nfd_query = unicodedata.normalize('NFD', '한글계산')
            proc.stdin.write((json.dumps({
                'jsonrpc': '2.0',
                'id': 'nfd-q',
                'method': 'tools/call',
                'params': {'name': 'map_search', 'arguments': {'query': nfd_query, 'cwd': self.root}},
            }, ensure_ascii=False) + '\n').encode('utf-8'))
            proc.stdin.flush()
            nfd_res = self._read_json(proc)
            self.assertIn('한글모듈.mjs', nfd_res['result']['content'][0]['text'])

            proc.stdin.write((json.dumps({
                'jsonrpc': '2.0',
                'id': 'nfc-on-nfd',
                'method': 'tools/call',
                'params': {'name': 'map_search', 'arguments': {'query': '한글문서', 'cwd': self.root}},
            }, ensure_ascii=False) + '\n').encode('utf-8'))
            proc.stdin.flush()
            nfc_res = self._read_json(proc)
            self.assertTrue(nfc_res['result']['content'][0]['text'].startswith('Matches for'))

            # 4. String confirm="false" must fail with isError (never silently confirm!)
            proc.stdin.write((json.dumps({
                'jsonrpc': '2.0',
                'id': 'bad-confirm',
                'method': 'tools/call',
                'params': {'name': 'map_note_update', 'arguments': {'id': 'n-000000000001', 'confirm': 'false', 'cwd': self.root}},
            }) + '\n').encode('utf-8'))
            proc.stdin.flush()
            bc = self._read_json(proc)
            self.assertTrue(bc['result']['isError'])
            self.assertIn('boolean', bc['result']['content'][0]['text'])

            # 5. Content-Length DoS headers + oversized >4MiB NDJSON + invalid UTF-8 -> clean errors & framing recovery
            proc.stdin.write(b'Content-Length: 99999999\r\n\r\n' + b'x' * (4 * 1024 * 1024 + 512) + b'\n' + b'\xff\xfe\n')
            proc.stdin.write(b'{"jsonrpc":"2.0","id":77,"method":"ping"}\n')
            proc.stdin.flush()
            r_hdr = self._read_json(proc)
            r_big = self._read_json(proc)
            r_utf = self._read_json(proc)
            r_ok = self._read_json(proc)
            self.assertEqual(r_hdr['error']['code'], -32700)
            self.assertEqual(r_big['error']['code'], -32600)
            self.assertEqual(r_utf['error']['code'], -32700)
            self.assertEqual(r_ok, {'jsonrpc': '2.0', 'id': 77, 'result': {}})

            # 6. Abrupt stdin EOF mid-request -> exit 0
            proc.stdin.write(b'{"jsonrpc":"2.0","id":88,"method":"pi')
            proc.stdin.close()
            rc = proc.wait(timeout=5)
            self.assertEqual(rc, 0)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                if stream and not stream.closed:
                    stream.close()

    def test_live_mcp_broken_stdout_pipe_exits_cleanly_zero(self):
        proc = self._spawn_mcp()
        try:
            proc.stdout.close()
            time.sleep(0.05)
            for i in range(2):
                try:
                    proc.stdin.write((json.dumps({'jsonrpc': '2.0', 'id': i, 'method': 'ping'}) + '\n').encode('utf-8'))
                    proc.stdin.flush()
                except BrokenPipeError:
                    break
            rc = proc.wait(timeout=5)
            self.assertEqual(rc, 0, f'broken stdout pipe must exit 0 (not 120), stderr={proc.stderr.read().decode("utf-8", "replace")}')
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
            for stream in (proc.stdin, proc.stderr):
                if stream and not stream.closed:
                    stream.close()

    def test_live_mcp_deep_json_unhashable_name_lone_surrogate_nested_symlink_and_cli_import(self):
        # 1) Live MCP server must survive 10000-level deep JSON (RecursionError),
        #    unhashable dict/list tool names (TypeError), and lone UTF-16 surrogates (UnicodeEncodeError).
        proc = self._spawn_mcp()
        try:
            deep = ('[' * 10000 + ']' * 10000 + '\n').encode('utf-8')
            proc.stdin.write(deep)
            proc.stdin.write((json.dumps({'jsonrpc': '2.0', 'id': 'u1', 'method': 'tools/call', 'params': {'name': {'bad': 1}, 'arguments': {}}}) + '\n').encode('utf-8'))
            proc.stdin.write((json.dumps({'jsonrpc': '2.0', 'id': 'u2', 'method': 'tools/call', 'params': {'name': ['map_overview'], 'arguments': {}}}) + '\n').encode('utf-8'))
            proc.stdin.write(b'{"jsonrpc":"2.0","id":"\\ud800","method":"ping"}\n')
            proc.stdin.write(('{"jsonrpc":"2.0","id":"s1","method":"tools/call","params":{"name":"map_search","arguments":{"query":"\\ud800","cwd":' + json.dumps(self.root) + '}}}\n').encode('utf-8'))
            proc.stdin.write((json.dumps({'jsonrpc': '2.0', 'id': 'alive', 'method': 'ping'}) + '\n').encode('utf-8'))
            proc.stdin.flush()

            r_deep = self._read_json(proc)
            r_dict = self._read_json(proc)
            r_list = self._read_json(proc)
            r_sur_id = self._read_json(proc)
            r_sur_q = self._read_json(proc)
            r_alive = self._read_json(proc)

            self.assertEqual(r_deep['error']['code'], -32700)
            self.assertEqual(r_dict['error']['code'], -32602)
            self.assertEqual(r_list['error']['code'], -32602)
            self.assertEqual(r_sur_id['result'], {})
            self.assertIn('content', r_sur_q['result'])
            self.assertEqual(r_alive, {'jsonrpc': '2.0', 'id': 'alive', 'result': {}})

            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=5), 0)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                if stream and not stream.closed:
                    stream.close()

        # 2) Nested non-existent subdir under a symlinked parent CODE_MAP_DB must be refused
        sym_target = os.path.join(self.base, 'sym-db-target')
        os.makedirs(sym_target, exist_ok=True)
        sym_parent = os.path.join(self.base, 'sym-db-parent')
        os.symlink(sym_target, sym_parent)
        nested_db = os.path.join(sym_parent, 'nonexistent-sub', 'map.sqlite')
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1', CODE_MAP_DB=nested_db)
        res = subprocess.run([sys.executable, ENTRY, '--cwd', self.root, 'status'], env=env, capture_output=True, text=True, timeout=5)
        self.assertNotEqual(res.returncode, 0)
        self.assertFalse(os.path.exists(os.path.join(sym_target, 'nonexistent-sub')))

        # 3) CLI import & import-wm must reject 10000-level deep JSON cleanly (no RecursionError traceback)
        deep_file = os.path.join(self.base, 'deep10k.jsonl')
        with open(deep_file, 'w', encoding='utf-8') as handle:
            handle.write('[' * 10000 + ']' * 10000 + '\n')
        clean_env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1')
        clean_env.pop('CODE_MAP_DB', None)
        imp = subprocess.run([sys.executable, ENTRY, '--cwd', self.root, 'import', deep_file], env=clean_env, capture_output=True, text=True, timeout=5)
        self.assertEqual(imp.returncode, 1)
        self.assertNotIn('Traceback', imp.stderr)
        wm = subprocess.run([sys.executable, ENTRY, '--cwd', self.root, 'import-wm', deep_file], env=clean_env, capture_output=True, text=True, timeout=5)
        self.assertEqual(wm.returncode, 1)
        self.assertNotIn('Traceback', wm.stderr)


if __name__ == '__main__':
    unittest.main()
