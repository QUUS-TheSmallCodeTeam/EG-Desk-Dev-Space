"""Deterministic structure of one git checkout: folders, files (with blob hashes), top-level symbols, imports, tests.

Only what git and the file text say; no model. Files whose blob did not change since the last scan reuse their
symbols and imports, so a rescan of a large repository mostly costs a few git calls.
"""
import hashlib
import os
import posixpath
import re
import stat
import subprocess

from . import store as store_mod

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
        r'^export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*((?:[^\W\d]|\$)[\w$]*)',
        r'^export\s+(?:default\s+)?(?:abstract\s+)?class\s+((?:[^\W\d]|\$)[\w$]*)',
        r'^export\s+(?:const|let|var)\s+((?:[^\W\d]|\$)[\w$]*)',
        r'^(?:async\s+)?function\s*\*?\s*((?:[^\W\d]|\$)[\w$]*)',
        r'^class\s+((?:[^\W\d]|\$)[\w$]*)',
    )],
    'python': [re.compile(p, re.M) for p in (r'^(?:async\s+)?def\s+([^\W\d]\w*)', r'^class\s+([^\W\d]\w*)')],
    'go': [re.compile(p, re.M) for p in (r'^func\s+(?:\([^)]*\)\s*)?([^\W\d]\w*)', r'^type\s+([^\W\d]\w*)')],
    'rust': [re.compile(p, re.M) for p in (r'^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([^\W\d]\w*)',
                                            r'^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([^\W\d]\w*)')],
    'shell': [re.compile(r'^(?:function\s+)?([^\W\d][\w]*)\s*\(\)\s*\{', re.M)],
}
SYMBOL_RES['ts'] = SYMBOL_RES['js'] + [re.compile(r'^export\s+(?:interface|type|enum)\s+((?:[^\W\d]|\$)[\w$]*)', re.M)]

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
    'js': re.compile(r'^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+((?:[^\W\d]|\$)[\w$]*)'),
    'python': re.compile(r'^class\s+([^\W\d]\w*)'),
}
CLASS_RES['ts'] = CLASS_RES['js']
PY_METHOD = re.compile(r'^\s+(?:async\s+)?def\s+([^\W\d]\w*)')
JS_METHOD = re.compile(r'^\s+(?:(?:static|async|public|private|protected|readonly|override|abstract|declare|get|set)\s+)*\*?\s*((?:[^\W\d]|\$)[\w$]*)\s*(?:<[^>()]*>)?\s*\(')
JS_ARROW_FIELD = re.compile(r'^\s+(?:(?:static|public|private|protected|readonly)\s+)*((?:[^\W\d]|\$)[\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|(?:[^\W\d]|\$)[\w$]*)\s*(?::[^=>]+)?=>')
JS_NOT_MEMBER = {'if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'else', 'do', 'try', 'with', 'new', 'typeof',
                 'await', 'yield', 'super', 'this', 'throw', 'case', 'delete', 'void', 'in', 'of'}
TEST_JS = re.compile(r'^(?P<stem>.+)\.(?:test|spec)(?P<ext>\.(?:m?[jt]sx?|cjs|cts|mts))$')
TEST_PY = re.compile(r'^(?:test_(?P<a>.+)|(?P<b>.+)_test)\.py$')


SAFE_GIT_CONFIG = (
    '-c', 'core.fsmonitor=false',
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'protocol.file.allow=never',
    '-c', 'core.pager=cat',
    '-c', 'diff.external=',
)


class GitError(RuntimeError):
    pass


def _git_env(extra_config=None):
    env = dict(os.environ)
    env['GIT_TERMINAL_PROMPT'] = '0'
    if extra_config:
        try:
            count = max(0, int(env.get('GIT_CONFIG_COUNT') or '0'))
        except ValueError:
            count = 0
        for key, value in extra_config:
            if not key or '\0' in key or '\0' in value:
                continue
            env['GIT_CONFIG_KEY_%d' % count] = key
            env['GIT_CONFIG_VALUE_%d' % count] = value
            count += 1
        env['GIT_CONFIG_COUNT'] = str(count)
    return env


def git(cwd, *args, stdin=None, extra_config=None):
    try:
        out = subprocess.run(
            ('git', '-C', cwd) + SAFE_GIT_CONFIG + args,
            input=stdin,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=60,
            env=_git_env(extra_config),
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise GitError(str(error))
    if out.returncode != 0:
        raise GitError(out.stderr.decode('utf-8', 'replace').strip()[:300])
    return out.stdout


def _neutralized_filter_config(root):
    """Disable any configured filter/diff external drivers (including subsections containing '=') via GIT_CONFIG_*."""
    try:
        raw = git(root, 'config', '-z', '--name-only', '--get-regexp',
                  r'^(filter|diff)\..*\.(clean|smudge|process|textconv|command|required)$')
    except GitError:
        return []
    seen = set()
    overrides = []
    for item in raw.decode('utf-8', 'surrogateescape').split('\0'):
        key = item.strip()
        if not key or key in seen:
            continue
        seen.add(key)
        overrides.append((key, 'false' if key.endswith('.required') else ''))
    return overrides


def _c_quote_git_path(path):
    """C-quote a path for `git hash-object --stdin-paths` when it contains quotes, backslashes, or control characters."""
    needs_quote = path.startswith('"') or any(
        ch in ('"', '\\', '\n', '\r', '\t') or ord(ch) < 0x20 or ord(ch) == 0x7F
        for ch in path
    )
    if not needs_quote:
        return path
    out = ['"']
    for ch in path:
        code = ord(ch)
        if ch == '\\':
            out.append('\\\\')
        elif ch == '"':
            out.append('\\"')
        elif ch == '\n':
            out.append('\\n')
        elif ch == '\r':
            out.append('\\r')
        elif ch == '\t':
            out.append('\\t')
        elif code < 0x20 or code == 0x7F:
            out.append('\\%03o' % code)
        else:
            out.append(ch)
    out.append('"')
    return ''.join(out)


def safe_repo_file_path(root, rel):
    """Return canonical path when `rel` is a normalized relative path to a regular non-symlink file strictly inside `root`."""
    if not isinstance(rel, str) or not rel or '\0' in rel:
        return None
    if rel.startswith('/') or os.path.isabs(rel) or '\\' in rel:
        return None
    parts = rel.split('/')
    if any(part in ('', '.', '..') for part in parts):
        return None
    try:
        canon_root = os.path.realpath(root)
        full = os.path.join(canon_root, *parts)
        st = os.lstat(full)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            return None
        canon_full = os.path.realpath(full)
    except (OSError, ValueError):
        return None
    root_prefix = '/' if canon_root == '/' else canon_root + os.sep
    if canon_full == canon_root or not canon_full.startswith(root_prefix):
        return None
    return canon_full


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
        meta, sep, path = item.partition('\t')
        if not sep or not path:
            continue
        parts = meta.split(' ')
        if len(parts) < 3:
            continue
        mode, blob, _stage = parts[:3]
        if mode == '160000' or path in entries:
            continue
        entries[path] = {'path': path, 'blob': blob, 'tracked': True, 'link': mode == '120000'}
    filter_overrides = _neutralized_filter_config(root)
    changed = set(split_z(git(root, 'diff-files', '--no-ext-diff', '--no-textconv', '--name-only', '-z',
                              extra_config=filter_overrides)))
    untracked = split_z(git(root, 'ls-files', '-o', '--exclude-standard', '-z'))[:MAX_UNTRACKED]
    for path in untracked:
        entries[path] = {'path': path, 'blob': None, 'tracked': False, 'link': False}
    canon_root = os.path.realpath(root)
    root_prefix = '/' if canon_root == '/' else canon_root + os.sep
    rehash = []
    for path, entry in list(entries.items()):
        full = os.path.join(canon_root, path)
        try:
            st = os.lstat(full)
        except OSError:
            del entries[path]
            continue
        if stat.S_ISLNK(st.st_mode):
            entry['link'] = True
            entry['size'] = st.st_size
            continue
        if not stat.S_ISREG(st.st_mode):
            del entries[path]
            continue
        entry['size'] = st.st_size
        try:
            canon_full = os.path.realpath(full)
        except OSError:
            canon_full = ''
        if canon_full == canon_root or not canon_full.startswith(root_prefix):
            entry['link'] = True
            continue
        if path in changed or not entry['tracked']:
            rehash.append(path)
    if rehash:
        quoted = '\n'.join(_c_quote_git_path(p) for p in rehash) + '\n'
        hashes = git(root, 'hash-object', '--no-filters', '--stdin-paths',
                     stdin=quoted.encode('utf-8', 'surrogateescape')).decode().split()
        if len(hashes) != len(rehash):
            raise GitError('git hash-object returned %d hashes for %d paths' % (len(hashes), len(rehash)))
        for path, blob in zip(rehash, hashes):
            entries[path]['blob'] = blob
    return [entries[p] for p in sorted(entries)]


def lang_of(path):
    return LANGS.get(posixpath.splitext(path)[1].lower())


def read_text(root, path, size):
    if size is None or size < 0 or size > MAX_PARSE_BYTES:
        return None
    safe_path = safe_repo_file_path(root, path)
    if safe_path is None:
        return None
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
    try:
        fd = os.open(safe_path, flags)
    except OSError:
        return None
    fd_owned = True
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_PARSE_BYTES:
            return None
        handle = os.fdopen(fd, 'rb')
        fd_owned = False
        with handle:
            data = handle.read(MAX_PARSE_BYTES + 1)
    except OSError:
        return None
    finally:
        if fd_owned:
            try:
                os.close(fd)
            except OSError:
                pass
    if len(data) > MAX_PARSE_BYTES or b'\0' in data[:8192]:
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
    rel = store_mod.norm_path(rel)
    if not rel or '#' in rel:
        raise store_mod.StoreError('refresh path must be a repository-relative file path')
    foreign = store.foreign_symbol_extractor()
    if foreign:
        return {'ids': [], 'changed': [], 'file_changed': False, 'skipped_foreign_extractor': foreign}
    old = store.file_nodes(root, rel)
    nodes, edges = [], []
    old_file = old.get(rel)
    safe_path = safe_repo_file_path(root, rel)
    size = None
    if safe_path is not None:
        try:
            st = os.lstat(safe_path)
            if stat.S_ISREG(st.st_mode):
                size = st.st_size
        except OSError:
            size = None
    if size is not None:
        try:
            blob = git(root, 'hash-object', '--no-filters', '--', rel).decode().strip() or None
        except GitError:
            blob = None
        lang = lang_of(rel)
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
    safe_path = safe_repo_file_path(root, rel)
    if safe_path is None:
        return []
    try:
        st = os.lstat(safe_path)
        if not stat.S_ISREG(st.st_mode):
            return []
        size = st.st_size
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
    foreign = store.foreign_symbol_extractor()
    if foreign:
        prev_root = store.root_info(root)
        return {
            'root': root, 'head': info['head'], 'branch': info['branch'],
            'files': prev_root['files'] if prev_root else 0,
            'symbols': prev_root['symbols'] if prev_root else 0,
            'folders': 0, 'edges': 0, 'parsed': 0,
            'reused': prev_root['files'] if prev_root else 0,
            'newly_stale': 0, 'skipped_foreign_extractor': foreign,
        }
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
