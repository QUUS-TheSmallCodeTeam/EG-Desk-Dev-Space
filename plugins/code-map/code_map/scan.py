"""Deterministic structure of one git checkout: folders, files (with blob hashes), top-level symbols, imports, tests.

Only what git and the file text say; no model. Files whose blob did not change since the last scan reuse their
symbols and imports, so a rescan of a large repository mostly costs a few git calls.
"""
import hashlib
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
# Round h2: methods of top-level classes become symbols named Class.method (parent: the class symbol).
CLASS_RES = {
    'js': re.compile(r'^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)'),
    'python': re.compile(r'^class\s+([A-Za-z_]\w*)'),
}
CLASS_RES['ts'] = CLASS_RES['js']
PY_METHOD = re.compile(r'^\s+(?:async\s+)?def\s+([A-Za-z_]\w*)')
JS_METHOD = re.compile(r'^\s+(?:(?:static|async|public|private|protected|readonly|override|abstract|declare|get|set)\s+)*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>()]*>)?\s*\(')
JS_ARROW_FIELD = re.compile(r'^\s+(?:(?:static|public|private|protected|readonly)\s+)*([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=>]+)?=>')
JS_NOT_MEMBER = {'if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'else', 'do', 'try', 'with', 'new', 'typeof',
                 'await', 'yield', 'super', 'this', 'throw', 'case', 'delete', 'void', 'in', 'of'}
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


def indent_of(line):
    return len(line) - len(line.lstrip(' \t'))


def block_end(lines, start, indent, lang):
    """0-based index of the last line of the block that starts at lines[start] (a heuristic on indentation, no parser).

    The block ends before the next non-blank line indented no deeper than its first line; in brace languages a closing
    brace at the same indentation belongs to the block."""
    last = start
    for i in range(start + 1, len(lines)):
        stripped = lines[i].strip()
        if not stripped:
            continue
        ind = indent_of(lines[i])
        if lang == 'python' and stripped.startswith('#') and ind <= indent:
            continue
        if ind <= indent:
            if lang != 'python' and ind == indent and stripped.startswith('}'):
                return i
            return last
        last = i
    return last


def span_hash(lines, first, last, skip=()):
    """Fingerprint of lines[first..last] (0-based, inclusive), leaving out the line ranges in skip (a class without its methods)."""
    digest = hashlib.sha1()
    for i in range(first, last + 1):
        if any(a <= i <= b for a, b in skip):
            continue
        digest.update(lines[i].rstrip().encode('utf-8', 'replace') + b'\n')
    return digest.hexdigest()


def class_members(lines, first, last, lang):
    """[(name, start, end)] for the methods one level inside a class whose body is lines[first+1..last]."""
    member_indent = None
    for i in range(first + 1, last + 1):
        if lines[i].strip() and not lines[i].strip().startswith(('#', '//', '/*', '*')):
            member_indent = indent_of(lines[i])
            break
    if not member_indent:
        return []
    out, seen = [], set()
    for i in range(first + 1, last + 1):
        line = lines[i]
        if indent_of(line) != member_indent:
            continue
        name = None
        if lang == 'python':
            match = PY_METHOD.match(line)
            name = match.group(1) if match else None
        else:
            match = JS_METHOD.match(line) or JS_ARROW_FIELD.match(line)
            name = match.group(1) if match and match.group(1) not in JS_NOT_MEMBER else None
        if name and name not in seen:
            seen.add(name)
            out.append((name, i, block_end(lines, i, member_indent, lang)))
    return out


def symbols_in(text, lang):
    """[{'name', 'line', 'end', 'parent', 'hash'}], 1-based lines, ordered by line. Top-level declarations, plus the methods of
    top-level classes as Class.method (parent = the class). hash fingerprints the symbol's own lines; a class's lines exclude
    its methods, so editing one method leaves the class and the other methods unchanged."""
    lines = text.split('\n')
    found = {}
    for pattern in SYMBOL_RES.get(lang, ()):
        for match in pattern.finditer(text):
            name = match.group(1)
            if name not in found:
                found[name] = text.count('\n', 0, match.start())
            if len(found) >= MAX_SYMBOLS_PER_FILE:
                break
    out = []
    class_re = CLASS_RES.get(lang)
    for name, start in sorted(found.items(), key=lambda kv: (kv[1], kv[0])):
        end = block_end(lines, start, 0, lang)
        members = class_members(lines, start, end, lang) if class_re and class_re.match(lines[start]) else []
        out.append({'name': name, 'line': start + 1, 'end': end + 1, 'parent': None,
                    'hash': span_hash(lines, start, end, skip=[(a, b) for _n, a, b in members])})
        for member, a, b in members:
            out.append({'name': name + '.' + member, 'line': a + 1, 'end': b + 1, 'parent': name, 'hash': span_hash(lines, a, b)})
    out.sort(key=lambda s: (s['line'], s['name']))
    return out[:MAX_SYMBOLS_PER_FILE]


def symbol_nodes(path, lang, tracked, text):
    nodes = []
    for sym in symbols_in(text, lang):
        nodes.append({'path': path + '#' + sym['name'], 'kind': 'symbol', 'name': sym['name'],
                      'parent': path + '#' + sym['parent'] if sym['parent'] else path, 'blob': sym['hash'], 'lang': lang,
                      'size': None, 'line': sym['line'], 'end_line': sym['end'], 'tracked': tracked})
    return nodes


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


def refresh_file(store, root, rel, session=None):
    """After an edit: re-read one file, swap in its nodes, and mark stale only the notes whose own lines changed.

    Notes on the file itself go stale on any change; notes on a symbol go stale when its fingerprint changed or it is gone.
    Notes on the other methods of the same file stay as they were."""
    old = store.file_nodes(root, rel)
    full = os.path.join(root, rel)
    nodes, edges = [], []
    old_file = old.get(rel)
    if os.path.isfile(full) and not os.path.islink(full):
        try:
            blob = git(root, 'hash-object', '--', rel).decode().strip() or None
        except GitError:
            blob = None
        lang = lang_of(rel)
        size = os.path.getsize(full)
        tracked = old_file['tracked'] if old_file else 0
        nodes.append({'path': rel, 'kind': 'file', 'name': posixpath.basename(rel), 'parent': posixpath.dirname(rel), 'blob': blob,
                      'lang': lang, 'size': size, 'tracked': tracked})
        text = read_text(root, rel, size) if lang in SYMBOL_RES else None
        if text is not None:
            nodes.extend(symbol_nodes(rel, lang, tracked, text))
            names = store.file_paths(root) | {rel}
            edges = [{'src': rel, 'dst': dst, 'kind': 'imports'} for dst in imports_in(text, lang, rel, names)]
        file_changed = not old_file or old_file['blob'] != blob
    else:
        file_changed = True
    now = {n['path']: n for n in nodes}
    changed = sorted(path for path, row in old.items() if row['kind'] == 'symbol' and (path not in now or now[path]['blob'] != row['blob']))
    ids = store.mark_paths_stale(root, ([rel] if file_changed else []) + changed, session=session, file_path=rel)
    store.replace_file_structure(root, rel, nodes, edges)
    return {'ids': ids, 'changed': changed, 'file_changed': file_changed}


def touched_lines(text, payload, rel):
    """1-based line numbers an edit is about to change, as far as its input shows (Claude Edit/MultiEdit old_string, Codex patch lines)."""
    tool = payload.get('tool_name') or ''
    data = payload.get('tool_input') if isinstance(payload.get('tool_input'), dict) else {}
    needles = []
    if tool == 'Edit' and isinstance(data.get('old_string'), str):
        needles.append(data['old_string'])
    elif tool == 'MultiEdit' and isinstance(data.get('edits'), list):
        needles += [e.get('old_string') for e in data['edits'] if isinstance(e, dict) and isinstance(e.get('old_string'), str)]
    elif tool == 'apply_patch' and isinstance(data.get('command'), str):
        removed, context, mine = [], [], False
        for line in data['command'].split('\n'):
            if line.startswith('*** '):
                named = line.split(': ', 1)[-1].strip().replace('\\', '/').lstrip('./')
                mine = line.startswith('*** Update File:') and bool(named) and (named == rel or rel.endswith('/' + named) or named.endswith('/' + rel))
                continue
            if not mine:
                continue
            if line.startswith('-') and line[1:].strip():
                removed.append(line[1:])
            elif line.startswith('@@') and line[2:].strip():
                removed.append(line[2:].strip())
            elif line.startswith(' ') and line[1:].strip():
                context.append(line[1:])
        # A pure insertion has no removed lines: its context lines (a few around the new lines) say where it lands.
        needles += removed or context
    out = set()
    for needle in needles:
        if not needle.strip():
            continue
        at = text.find(needle)
        if at < 0:
            at = text.find(needle.strip())
            needle = needle.strip()
        if at < 0:
            continue
        first = text.count('\n', 0, at) + 1
        out.update(range(first, first + needle.count('\n') + 1))
    return sorted(out)


def touched_symbols(store, root, rel, payload):
    """Symbol paths (innermost: a method rather than its class) that contain the lines this edit is about to change."""
    full = os.path.join(root, rel)
    try:
        size = os.path.getsize(full)
    except OSError:
        return []
    text = read_text(root, rel, size)
    if text is None:
        return []
    lines = touched_lines(text, payload, rel)
    if not lines:
        return []
    spans = [(r['line'], r['end_line'] or r['line'], r['path']) for r in store.file_nodes(root, rel).values() if r['kind'] == 'symbol' and r['line']]
    out = []
    for line in lines:
        holding = [s for s in spans if s[0] <= line <= s[1]]
        if holding:
            best = min(holding, key=lambda s: (s[1] - s[0], -s[0]))[2]
            if best not in out:
                out.append(best)
    return out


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
        if entry['blob'] and prev_blobs.get(path) == entry['blob'] and all(row.get('end_line') for row in prev_symbols.get(path, ())):
            reused += 1
            for row in prev_symbols.get(path, ()):
                nodes.append({k: row[k] for k in ('path', 'kind', 'name', 'parent', 'blob', 'lang', 'size', 'line', 'end_line', 'tracked')})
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
        nodes.extend(symbol_nodes(path, lang, entry['tracked'], text))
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
