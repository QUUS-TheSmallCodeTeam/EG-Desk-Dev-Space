"""R4 wrapper resolution, plugin config, and Rust-DB overwrite guard tests for plugins/code-map."""
import json
import os
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
WRAPPER = os.path.join(PLUGIN, 'bin', 'code-map')
PY_ENTRY = os.path.join(PLUGIN, 'bin', 'code_map.py')
sys.path.insert(0, PLUGIN)

from code_map import cli  # noqa: E402
from code_map import hooks  # noqa: E402
from code_map import mcp_server  # noqa: E402
from code_map import scan as scan_mod  # noqa: E402
from code_map import store as store_mod  # noqa: E402

GIT_ENV = dict(
    os.environ,
    GIT_AUTHOR_NAME='r4-test',
    GIT_AUTHOR_EMAIL='r4-test@example.invalid',
    GIT_COMMITTER_NAME='r4-test',
    GIT_COMMITTER_EMAIL='r4-test@example.invalid',
)


def run_git(cwd, *args):
    return subprocess.run(
        ('git', '-C', cwd) + args,
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=GIT_ENV,
    ).stdout.decode('utf-8', 'replace')


def write_stub_binary(path, tag):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as handle:
        handle.write(f'#!/bin/sh\nprintf "%s|%s|%s\\n" "{tag}" "${{CODE_MAP_PLUGIN_ROOT:-}}" "$*"\n')
    os.chmod(path, 0o755)


def make_isolated_plugin_tree(base_dir):
    """Copy bin/ and code_map/ into a synthetic repo root at base_dir/plugins/code-map."""
    plugin_dir = os.path.join(base_dir, 'plugins', 'code-map')
    os.makedirs(os.path.join(plugin_dir, 'bin'), exist_ok=True)
    shutil.copy2(WRAPPER, os.path.join(plugin_dir, 'bin', 'code-map'))
    os.chmod(os.path.join(plugin_dir, 'bin', 'code-map'), 0o755)
    shutil.copy2(PY_ENTRY, os.path.join(plugin_dir, 'bin', 'code_map.py'))
    shutil.copytree(os.path.join(PLUGIN, 'code_map'), os.path.join(plugin_dir, 'code_map'))
    return plugin_dir, os.path.join(plugin_dir, 'bin', 'code-map')


class WrapperResolutionTests(unittest.TestCase):
    def setUp(self):
        self.base = tempfile.mkdtemp(prefix='code-map-r4-wrap-')

    def tearDown(self):
        shutil.rmtree(self.base, ignore_errors=True)

    def _run(self, wrapper, args, *, env_overrides=None, path_dirs=None, cwd=None, stdin=None):
        env = {
            'PATH': os.pathsep.join(path_dirs) if path_dirs is not None else '/usr/bin:/bin',
            'HOME': self.base,
            'TMPDIR': self.base,
        }
        # Ensure python3 and git remain reachable via PATH unless explicitly omitted
        for tool in ('python3', 'git'):
            found = shutil.which(tool)
            if found:
                d = os.path.dirname(found)
                if d not in env['PATH'].split(os.pathsep):
                    env['PATH'] = env['PATH'] + os.pathsep + d
        if env_overrides:
            for k, v in env_overrides.items():
                if v is None:
                    env.pop(k, None)
                else:
                    env[k] = v
        return subprocess.run(
            [wrapper, *args],
            input=stdin,
            cwd=cwd or self.base,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=30,
        )

    def test_wrapper_is_executable_and_plugin_configs_invoke_wrapper(self):
        st = os.stat(WRAPPER)
        self.assertTrue(stat.S_ISREG(st.st_mode))
        self.assertNotEqual(st.st_mode & 0o111, 0, 'bin/code-map must be executable')

        with open(os.path.join(PLUGIN, '.mcp.json'), encoding='utf-8') as handle:
            mcp_cfg = json.load(handle)
        self.assertEqual(mcp_cfg['mcpServers']['code-map']['command'], '${CLAUDE_PLUGIN_ROOT}/bin/code-map')
        self.assertEqual(mcp_cfg['mcpServers']['code-map']['args'], ['mcp'])

        with open(os.path.join(PLUGIN, '.codex-mcp.json'), encoding='utf-8') as handle:
            codex_cfg = json.load(handle)
        self.assertEqual(codex_cfg['mcpServers']['code-map']['command'], './bin/code-map')
        self.assertEqual(codex_cfg['mcpServers']['code-map']['args'], ['mcp'])
        self.assertEqual(codex_cfg['mcpServers']['code-map']['cwd'], '.')

        with open(os.path.join(PLUGIN, 'hooks', 'hooks.json'), encoding='utf-8') as handle:
            hooks_cfg = json.load(handle)
        for event, entries in hooks_cfg['hooks'].items():
            cmd = entries[0]['hooks'][0]['command']
            self.assertEqual(cmd, f'"${{CLAUDE_PLUGIN_ROOT}}/bin/code-map" hook {event}')

    def test_wiki_note_is_sent_once_and_never_replayed_after_a_write_error(self):
        _, wrapper = make_isolated_plugin_tree(self.base)
        backend = os.path.join(self.base, 'map backend')
        write_stub_binary(backend, 'stand-in')
        with open(backend, 'w', encoding='utf-8') as handle:
            handle.write("""#!/bin/sh
if [ "$1" = "--help" ]; then
  test -z "$(cat)" || exit 37
  echo '  wiki-note                    write a memo'
  exit 0
fi
printf '%s|' "$*"
cat
exit 38
""")
        res = self._run(wrapper, ['--cwd', '/test', 'wiki-note'], stdin='memo on stdin',
                        env_overrides={'CODE_MAP_BIN': backend})
        self.assertEqual(res.returncode, 38)
        self.assertEqual(res.stdout, '--cwd /test wiki-note|memo on stdin')

    def test_older_binary_uses_isolated_python_only_for_wiki_notes(self):
        _, wrapper = make_isolated_plugin_tree(self.base)
        run_git(self.base, 'init', '-q')
        old = os.path.join(self.base, 'old-map')
        write_stub_binary(old, 'old')
        with open(old, 'w', encoding='utf-8') as handle:
            handle.write('#!/bin/sh\n[ "$1" = "--help" ] || exit 39\necho "usage: code-map [--cwd DIR] [--json] <command>"\n')
        request = {'memo': {'id': 'n-000000000abc', 'path': 'src/item.js', 'author': 'agent', 'kind': 'note',
                            'time_state': 'present', 'text': '버전 확인', 'created_at': 10, 'updated_at': 10},
                   'localRev': None}
        res = self._run(wrapper, ['--cwd', self.base, 'wiki-note'], stdin=json.dumps(request),
                        env_overrides={'CODE_MAP_BIN': old})
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout), {'result': 'added'})

    def test_codex_config_keeps_using_the_launcher_after_a_build(self):
        _, wrapper = make_isolated_plugin_tree(self.base)
        result = self._run(wrapper, ['codex-config'])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('command = ' + json.dumps(wrapper) + '\nargs = ["mcp"]', result.stdout)
        hooks = json.loads(result.stdout[result.stdout.index('{'):])['hooks']
        for event, entries in hooks.items():
            self.assertEqual(shlex.split(entries[0]['hooks'][0]['command']), [wrapper, 'hook', event])

    def test_resolution_priority_order_and_worktree_main_repo_fallback(self):
        main_repo = os.path.realpath(os.path.join(self.base, 'main-repo'))
        os.makedirs(main_repo)
        run_git(main_repo, 'init', '-q', '-b', 'main')
        with open(os.path.join(main_repo, 'README.md'), 'w', encoding='utf-8') as handle:
            handle.write('# main\n')
        run_git(main_repo, 'add', '-A')
        run_git(main_repo, 'commit', '-q', '-m', 'init')

        wt_repo = os.path.realpath(os.path.join(self.base, 'wt-repo'))
        run_git(main_repo, 'worktree', 'add', '-q', '-b', 'wt-branch', wt_repo)

        plugin_dir, wrapper = make_isolated_plugin_tree(wt_repo)
        path_bin_dir = os.path.join(self.base, 'path-bin')
        os.makedirs(path_bin_dir)

        explicit_bin = os.path.join(self.base, 'explicit-bin')
        wt_release = os.path.join(wt_repo, 'apps', 'firefox-ui-demo', 'helper-rust', 'code-map', 'target', 'release', 'code-map')
        wt_debug = os.path.join(wt_repo, 'apps', 'firefox-ui-demo', 'helper-rust', 'code-map', 'target', 'debug', 'code-map')
        main_release = os.path.join(main_repo, 'apps', 'firefox-ui-demo', 'helper-rust', 'code-map', 'target', 'release', 'code-map')
        main_debug = os.path.join(main_repo, 'apps', 'firefox-ui-demo', 'helper-rust', 'code-map', 'target', 'debug', 'code-map')
        path_bin = os.path.join(path_bin_dir, 'egdesk-code-map')

        # 6) Lowest priority: Python v0 fallback when no Rust binary exists anywhere
        res = self._run(wrapper, ['--cwd', wt_repo, 'db-path'], path_dirs=[path_bin_dir])
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertTrue(res.stdout.strip().endswith('/code-map/map.sqlite'))

        # 5) PATH egdesk-code-map beats Python fallback
        write_stub_binary(path_bin, 'PATH')
        res = self._run(wrapper, ['status'], path_dirs=[path_bin_dir])
        self.assertEqual(res.returncode, 0)
        self.assertEqual(res.stdout.strip(), f'PATH|{plugin_dir}|status')

        # 4) Main repo debug beats PATH
        write_stub_binary(main_debug, 'MAIN_DEBUG')
        res = self._run(wrapper, ['status'], path_dirs=[path_bin_dir])
        self.assertEqual(res.stdout.strip(), f'MAIN_DEBUG|{plugin_dir}|status')

        # 3) Main repo release beats main repo debug
        write_stub_binary(main_release, 'MAIN_RELEASE')
        res = self._run(wrapper, ['status'], path_dirs=[path_bin_dir])
        self.assertEqual(res.stdout.strip(), f'MAIN_RELEASE|{plugin_dir}|status')

        # 2b) Worktree debug beats main repo release
        write_stub_binary(wt_debug, 'WT_DEBUG')
        res = self._run(wrapper, ['status'], path_dirs=[path_bin_dir])
        self.assertEqual(res.stdout.strip(), f'WT_DEBUG|{plugin_dir}|status')

        # 2a) Worktree release beats worktree debug
        write_stub_binary(wt_release, 'WT_RELEASE')
        res = self._run(wrapper, ['status'], path_dirs=[path_bin_dir])
        self.assertEqual(res.stdout.strip(), f'WT_RELEASE|{plugin_dir}|status')

        # 1) Explicit CODE_MAP_BIN beats everything
        write_stub_binary(explicit_bin, 'EXPLICIT')
        res = self._run(wrapper, ['status'], env_overrides={'CODE_MAP_BIN': explicit_bin}, path_dirs=[path_bin_dir])
        self.assertEqual(res.stdout.strip(), f'EXPLICIT|{plugin_dir}|status')

        # Invalid CODE_MAP_BIN exits 127 for CLI, 0 silently for hooks
        bad_cli = self._run(wrapper, ['status'], env_overrides={'CODE_MAP_BIN': os.path.join(self.base, 'missing-bin')})
        self.assertEqual(bad_cli.returncode, 127)
        bad_hook = self._run(wrapper, ['hook', 'PreToolUse'], env_overrides={'CODE_MAP_BIN': os.path.join(self.base, 'missing-bin')})
        self.assertEqual((bad_hook.returncode, bad_hook.stdout, bad_hook.stderr), (0, '', ''))

        # Note text containing 'wiki-note' or 'hook' does not misroute subcommand
        res = self._run(wrapper, ['note', 'README.md', 'mention wiki-note and hook'], env_overrides={'CODE_MAP_BIN': explicit_bin})
        self.assertTrue(res.stdout.startswith('EXPLICIT|'))

        # CODE_MAP_BIN pointing to the wrapper itself must never recurse infinitely; falls through to cargo target
        self_ref = self._run(wrapper, ['status'], env_overrides={'CODE_MAP_BIN': wrapper}, path_dirs=[path_bin_dir])
        self.assertEqual(self_ref.returncode, 0)
        self.assertEqual(self_ref.stdout.strip(), f'WT_RELEASE|{plugin_dir}|status')


class RustDbOverwriteGuardTests(unittest.TestCase):
    def setUp(self):
        self.base = tempfile.mkdtemp(prefix='code-map-r4-guard-')
        self.root = os.path.realpath(os.path.join(self.base, 'repo'))
        os.makedirs(self.root)
        run_git(self.root, 'init', '-q', '-b', 'main')
        os.makedirs(os.path.join(self.root, 'src'))
        with open(os.path.join(self.root, 'src', 'a.mjs'), 'w', encoding='utf-8') as handle:
            handle.write('export const arrow = () => 1\nexport function alpha() { return arrow() }\n')
        run_git(self.root, 'add', '-A')
        run_git(self.root, 'commit', '-q', '-m', 'init')
        self.info = scan_mod.repo_info(self.root)
        self.db = scan_mod.db_path(self.info)

    def tearDown(self):
        shutil.rmtree(self.base, ignore_errors=True)

    def _seed_rust_managed_map(self):
        st = store_mod.open_store(self.db)
        try:
            scan_mod.scan(st, self.root)
            # Simulate a Rust tree-sitter-1 symbol row and extractor marker
            st.con.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('symbol_extractor', 'tree-sitter-1')")
            st.con.execute(
                "INSERT OR REPLACE INTO nodes (root, path, kind, name, parent, blob, lang, size, line, end_line, tracked) "
                "VALUES (?, 'src/a.mjs#arrow', 'symbol', 'arrow', 'src/a.mjs', 'rust-fp-1234', 'js', NULL, 1, 1, 1)",
                (self.root,),
            )
            note = st.add_note('src/a.mjs#arrow', 'rust symbol note must stay fresh', kind='rule', root=self.root)
            self.assertEqual(note['anchor_blob'], 'rust-fp-1234')
            return note
        finally:
            st.close()

    def test_python_v0_refuses_to_overwrite_rust_scanned_map(self):
        note = self._seed_rust_managed_map()

        st = store_mod.open_store(self.db)
        try:
            self.assertEqual(st.foreign_symbol_extractor(), 'tree-sitter-1')
            before_nodes = [tuple(r) for r in st.con.execute('SELECT * FROM nodes ORDER BY path')]
            before_changes = st.con.total_changes

            # Direct scan & refresh_file must skip without mutating nodes or marking Rust notes stale
            res = scan_mod.scan(st, self.root)
            self.assertEqual(res.get('skipped_foreign_extractor'), 'tree-sitter-1')
            self.assertEqual(res['newly_stale'], 0)
            ref = scan_mod.refresh_file(st, self.root, 'src/a.mjs')
            self.assertEqual(ref.get('skipped_foreign_extractor'), 'tree-sitter-1')
            self.assertEqual(ref['ids'], [])

            after_nodes = [tuple(r) for r in st.con.execute('SELECT * FROM nodes ORDER BY path')]
            self.assertEqual(before_nodes, after_nodes)
            self.assertEqual(st.con.total_changes, before_changes)
            self.assertEqual(st.get_note(note['id'])['stale'], 0)
        finally:
            st.close()

        # Python CLI `scan` explicitly refuses with exit 1
        cli_res = subprocess.run(
            [sys.executable, PY_ENTRY, '--cwd', self.root, 'scan'],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=30,
        )
        self.assertEqual(cli_res.returncode, 1)
        self.assertIn('tree-sitter-1', cli_res.stderr)

        # Python MCP `map_refresh` returns isError=True while reads still succeed
        server = mcp_server.Server(cwd=self.root, env={})
        try:
            ref_reply = server.handle({'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': 'map_refresh', 'arguments': {}}})['result']
            self.assertTrue(ref_reply['isError'])
            self.assertIn('tree-sitter-1', ref_reply['content'][0]['text'])
            node_reply = server.handle({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'map_node', 'arguments': {'path': 'src/a.mjs#arrow'}}})['result']
            self.assertFalse(node_reply['isError'])
            self.assertIn('rust symbol note must stay fresh', node_reply['content'][0]['text'])
        finally:
            server.close()

        # Python hooks exit 0 cleanly and preserve Rust symbol nodes untouched
        start_out = hooks.main('SessionStart', json.dumps({'cwd': self.root, 'source': 'startup'}))
        self.assertIsNotNone(start_out)
        post_out = hooks.main('PostToolUse', json.dumps({'cwd': self.root, 'tool_name': 'Edit', 'tool_input': {'file_path': os.path.join(self.root, 'src', 'a.mjs')}}))
        self.assertIsNone(post_out)
        st = store_mod.open_store(self.db)
        try:
            self.assertIsNotNone(st.node(self.root, 'src/a.mjs#arrow'))
            self.assertEqual(st.get_note(note['id'])['stale'], 0)
            self.assertEqual(st.meta('symbol_extractor'), 'tree-sitter-1')
        finally:
            st.close()


if __name__ == '__main__':
    unittest.main()
