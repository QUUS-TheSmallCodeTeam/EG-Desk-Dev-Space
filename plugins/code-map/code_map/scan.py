"""Deterministic structure of one git checkout: folders, files (with blob hashes), top-level symbols, imports, tests.

Only what git and the file text say; no model. Files whose blob did not change since the last scan reuse their
symbols and imports, so a rescan of a large repository mostly costs a few git calls.
"""
import os
import posixpath
import re
import subprocess

MAX_PARSE_BYTES = 1000000
MAX_UNTRACKED = 2000
MAX_SYMBOLS_PER_FILE = 400

LANGS = {
    '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'js', '.ts': 'ts', '.tsx': 'ts', '.mts': 'ts', '.cts': 'ts',
    '.py': 'python', '.go': 'go', '.rs': 'rust', '.sh': 'shell', '.bash': 'shell', '.md': 'markdown',
    '.json': 'json', '.css': 'css', '.html': 'html', '.sql': 'sql', '.toml': 'toml', '.yaml': 'yaml', '.yml': 'yaml',
}
JS_EXTS = ('.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.mts', '.cts')

SYMBOL_RES = {
    'js': [re.compile(p, re.M) for p in (
        r'^export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)',
        r'^export\s+(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)',
        r'^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)',
        r'^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)',
        r'^class\s+([A-Za-z_$][\w$]*)',
    )],
    'python': [re.compile(p, re.M) for p in (r'^(?:async\s+)?def\s+([A-Za-z_]\w*)', r'^class\s+([A-Za-z_]\w*)')],
    'go': [re.compile(p, re.M) for p in (r'^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)', r'^type\s+([A-Za-z_]\w*)')],
    'rust': [re.compile(p, re.M) for p in (r'^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)',
                                            r'^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)')],
    'shell': [re.compile(r'^(?:function\s+)?([A-Za-z_][\w]*)\s*\(\)\s*\{', re.M)],
}
SYMBOL_RES['ts'] = SYMBOL_RES['js'] + [re.compile(r'^export\s+(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)', re.M)]

JS_IMPORT_RES = (
    re.compile(r'''(?:^|[^\w$.])(?:import|export)\s[^'"`;]*?\sfrom\s*['"]([^'"\n]+)['"]''', re.M),
    re.compile(r'''(?:^|[^\w$.])import\s*['"]([^'"\n]+)['"]''', re.M),
    re.compile(r'''(?:^|[^\w$.])(?:require|import)\s*\(\s*['"]([^'"\n]+)['"]\s*\)'''),
)
PY_IMPORT_RES = (
    re.compile(r'^\s*from\s+(\.*[\w.]*)\s+import\s', re.M),
    re.compile(r'^\s*import\s+([\w.]+)', re.M),
)
TEST_JS = re.compile(r'^(?P<stem>.+)\.(?:test|spec)(?P<ext>\.(?:m?[jt]sx?|cjs|cts|mts))$')
TEST_PY = re.compile(r'^(?:test_(?P<a>.+)|(?P<b>.+)_test)\.py$')


class GitError(RuntimeError):
    pass


def git(cwd, *args, stdin=None):
    try:
        out = subprocess.run(('git', '-C', cwd) + args, input=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise GitError(str(error))
    if out.returncode != 0:
        raise GitError(out.stderr.decode('utf-8', 'replace').strip()[:300])
    return out.stdout


def repo_info(cwd):
    """{'root', 'common', 'head', 'branch'} for the checkout that contains cwd, or GitError when it is not in one."""
    cwd = os.path.abspath(cwd or os.getcwd())
    root = git(cwd, 'rev-parse', '--show-toplevel').decode().strip()
    common = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir').decode().strip()
    try:
        head = git(root, 'rev-parse', '--verify', '-q', 'HEAD').decode().strip() or None
    except GitError:
        head = None
    try:
        branch = git(root, 'symbolic-ref', '-q', '--short', 'HEAD').decode().strip() or None
    except GitError:
        branch = None
    return {'root': os.path.realpath(root), 'common': os.path.realpath(common), 'head': head, 'branch': branch}


def db_path(info):
    """The map lives inside the shared git dir: never committed, invisible to git status, shared by the repo's worktrees."""
    override = os.environ.get('CODE_MAP_DB')
    return override if override else os.path.join(info['common'], 'code-map', 'map.sqlite')


def split_z(data):
    return [p for p in data.decode('utf-8', 'surrogateescape').split('\0') if p]


def list_files(root):
    """Tracked files with their index blob (working blob when changed), plus untracked files git does not ignore."""
    entries = {}
    for item in split_z(git(root, 'ls-files', '-s', '-z')):
        meta, _, path = item.partition('\t')
        mode, blob, _stage = meta.split(' ')[:3]
        if mode == '160000' or path in entries:
            continue
        entries[path] = {'path': path, 'blob': blob, 'tracked': True, 'link': mode == '120000'}
    changed = set(split_z(git(root, 'diff', '--name-only', '-z')))
    untracked = split_z(git(root, 'ls-files', '-o', '--exclude-standard', '-z'))[:MAX_UNTRACKED]
    for path in untracked:
        entries[path] = {'path': path, 'blob': None, 'tracked': False, 'link': False}
    rehash = []
    for path, entry in list(entries.items()):
        full = os.path.join(root, path)
        if not os.path.lexists(full) or (os.path.isdir(full) and not os.path.islink(full)):
            del entries[path]
            continue
        try:
            entry['size'] = os.lstat(full).st_size
        except OSError:
            entry['size'] = None
        if (path in changed or not entry['tracked']) and not entry['link']:
            rehash.append(path)
    if rehash:
        hashes = git(root, 'hash-object', '--stdin-paths', stdin=('\n'.join(rehash) + '\n').encode('utf-8', 'surrogateescape')).decode().split()
        for path, blob in zip(rehash, hashes):
            entries[path]['blob'] = blob
    return [entries[p] for p in sorted(entries)]


def lang_of(path):
    return LANGS.get(posixpath.splitext(path)[1].lower())


def read_text(root, path, size):
    if size is None or size > MAX_PARSE_BYTES:
        return None
    try:
        with open(os.path.join(root, path), 'rb') as handle:
            data = handle.read(MAX_PARSE_BYTES + 1)
    except OSError:
        return None
    if b'\0' in data[:8192]:
        return None
    return data.decode('utf-8', 'replace')


def symbols_in(text, lang):
    found = {}
    for pattern in SYMBOL_RES.get(lang, ()):
        for match in pattern.finditer(text):
            name = match.group(1)
            if name not in found:
                found[name] = text.count('\n', 0, match.start()) + 1
            if len(found) >= MAX_SYMBOLS_PER_FILE:
                break
    return sorted(found.items(), key=lambda kv: (kv[1], kv[0]))


def resolve_js(spec, src, files):
    spec = spec.split('?', 1)[0].split('#', 1)[0]
    if not spec.startswith('./') and not spec.startswith('../'):
        return None
    base = posixpath.normpath(posixpath.join(posixpath.dirname(src), spec))
    if base.startswith('..'):
        return None
    candidates = [base] + [base + ext for ext in JS_EXTS + ('.json',)] + [base + '/index' + ext for ext in JS_EXTS]
    if base.endswith('.js'):
        candidates += [base[:-3] + ext for ext in ('.ts', '.tsx')]
    for candidate in candidates:
        if candidate in files:
            return candidate
    return None


def resolve_py(module, src, files):
    if module.startswith('.'):
        dots = len(module) - len(module.lstrip('.'))
        base = posixpath.dirname(src)
        for _ in range(dots - 1):
            base = posixpath.dirname(base)
        rest = module[dots:]
        stem = posixpath.join(base, rest.replace('.', '/')) if rest else base
    else:
        stem = module.replace('.', '/')
    for candidate in (stem + '.py', posixpath.join(stem, '__init__.py')):
        candidate = posixpath.normpath(candidate)
        if candidate in files:
            return candidate
    return None


def imports_in(text, lang, src, files):
    out = set()
    if lang in ('js', 'ts'):
        for pattern in JS_IMPORT_RES:
            for match in pattern.finditer(text):
                dst = resolve_js(match.group(1), src, files)
                if dst and dst != src:
                    out.add(dst)
    elif lang == 'python':
        for pattern in PY_IMPORT_RES:
            for match in pattern.finditer(text):
                dst = resolve_py(match.group(1), src, files)
                if dst and dst != src:
                    out.add(dst)
    return sorted(out)


def test_target(path, files):
    folder, name = posixpath.split(path)
    match = TEST_JS.match(name)
    if match:
        stem = match.group('stem')
        places = [folder] + ([posixpath.dirname(folder)] if posixpath.basename(folder) in ('__tests__', 'test', 'tests') else [])
        for place in places:
            for ext in (match.group('ext'),) + JS_EXTS:
                candidate = posixpath.join(place, stem + ext)
                if candidate in files and candidate != path:
                    return candidate
        return None
    match = TEST_PY.match(name)
    if match:
        stem = match.group('a') or match.group('b')
        for place in (folder, posixpath.dirname(folder)):
            candidate = posixpath.join(place, stem + '.py')
            if candidate in files and candidate != path:
                return candidate
    return None


def scan(store, cwd):
    """Rescan the checkout that contains cwd into the store. Returns a summary dict."""
    info = repo_info(cwd)
    root = info['root']
    files = list_files(root)
    names = {f['path'] for f in files}
    prev_blobs, prev_symbols, prev_edges = store.previous_structure(root)
    nodes, edges, folders = [], [], set()
    parsed = reused = 0
    for entry in files:
        path = entry['path']
        parent = posixpath.dirname(path)
        walk = parent
        while walk and walk not in folders:
            folders.add(walk)
            walk = posixpath.dirname(walk)
        lang = lang_of(path)
        nodes.append({'path': path, 'kind': 'file', 'name': posixpath.basename(path), 'parent': parent, 'blob': entry['blob'],
                      'lang': lang, 'size': entry.get('size'), 'tracked': entry['tracked']})
        if entry['link']:
            continue
        if entry['blob'] and prev_blobs.get(path) == entry['blob']:
            reused += 1
            for row in prev_symbols.get(path, ()):
                nodes.append({k: row[k] for k in ('path', 'kind', 'name', 'parent', 'blob', 'lang', 'size', 'line', 'tracked')})
            for row in prev_edges.get(path, ()):
                if row['kind'] == 'imports' and row['dst'] in names:
                    edges.append({'src': path, 'dst': row['dst'], 'kind': 'imports'})
            continue
        if lang not in SYMBOL_RES and lang not in ('js', 'ts', 'python'):
            continue
        text = read_text(root, path, entry.get('size'))
        if text is None:
            continue
        parsed += 1
        for name, line in symbols_in(text, lang):
            nodes.append({'path': path + '#' + name, 'kind': 'symbol', 'name': name, 'parent': path, 'blob': None,
                          'lang': lang, 'size': None, 'line': line, 'tracked': entry['tracked']})
        for dst in imports_in(text, lang, path, names):
            edges.append({'src': path, 'dst': dst, 'kind': 'imports'})
    for path in sorted(names):
        target = test_target(path, names)
        if target:
            edges.append({'src': path, 'dst': target, 'kind': 'tests'})
    for folder in sorted(folders):
        nodes.append({'path': folder, 'kind': 'folder', 'name': posixpath.basename(folder), 'parent': posixpath.dirname(folder),
                      'blob': None, 'lang': None, 'size': None, 'tracked': True})
    nodes.sort(key=lambda n: n['path'])
    edges.sort(key=lambda e: (e['src'], e['kind'], e['dst']))
    result = store.replace_structure(root, info['head'], info['branch'], nodes, edges)
    result.update({'root': root, 'head': info['head'], 'branch': info['branch'], 'parsed': parsed, 'reused': reused,
                   'folders': len(folders), 'edges': len(edges)})
    return result
