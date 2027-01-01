"""code-map store: one SQLite file per git repository is the source of truth (owner 2026-11-29: SQLite, not md).

Two kinds of data, kept apart on purpose:
- structure (roots, nodes, edges): folders, files, symbols and imports, rebuilt from git by scan.py at any time;
- meaning (notes): what people and agents learned about a path, with a kind, a time state and provenance.
  Notes are the only thing that cannot be rebuilt, so export.py writes them as deterministic JSONL for git.

Standard library only (Python 3.9+), like the existing ~/.claude hooks.
"""
import math
import os
import re
import secrets
import sqlite3
import stat
import time
import unicodedata

SCHEMA_VERSION = 1
PYTHON_EXTRACTOR = 'python-regex-0'
TIME_STATES = ('past', 'present', 'alt', 'future', 'vision')
NOTE_KINDS = ('note', 'rule', 'decision', 'todo', 'warning')
MAX_NOTE_CHARS = 4000
MAX_QUERY_LIMIT = 500
NOTE_ID_RE = re.compile(r'^n-[0-9a-f]{12}\Z')
SYMBOL_RE = re.compile(r'^(?:[^\W\d]|\$)[\w$]*(?:\.(?:[^\W\d]|\$)[\w$]*)*\Z')
SECRET_PATTERNS = tuple(re.compile(p) for p in (
    r'AIza[0-9A-Za-z_\-]{30,}',
    r'(?<![A-Za-z0-9])sk-(?:proj-|ant-)?[A-Za-z0-9_\-]{20,}',
    r'gh[pousr]_[A-Za-z0-9]{30,}',
    r'github_pat_[A-Za-z0-9_]{30,}',
    r'xox[abprs]-[A-Za-z0-9\-]{10,}',
    r'-----BEGIN [A-Z ]*PRIVATE KEY-----',
    r'AKIA[0-9A-Z]{16}',
))

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS roots (
  root TEXT PRIMARY KEY, head TEXT, branch TEXT, scanned_at INTEGER NOT NULL,
  files INTEGER NOT NULL DEFAULT 0, symbols INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS nodes (
  root TEXT NOT NULL, path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('folder', 'file', 'symbol')),
  name TEXT NOT NULL, parent TEXT NOT NULL, blob TEXT, lang TEXT, size INTEGER, line INTEGER, end_line INTEGER,
  tracked INTEGER NOT NULL DEFAULT 1 CHECK (tracked IN (0, 1)),
  PRIMARY KEY (root, path));
CREATE INDEX IF NOT EXISTS nodes_parent ON nodes (root, parent);
CREATE TABLE IF NOT EXISTS edges (
  root TEXT NOT NULL, src TEXT NOT NULL, dst TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('imports', 'tests')),
  PRIMARY KEY (root, src, dst, kind));
CREATE INDEX IF NOT EXISTS edges_dst ON edges (root, dst, kind);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY, path TEXT NOT NULL, text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('note', 'rule', 'decision', 'todo', 'warning')),
  time_state TEXT NOT NULL CHECK (time_state IN ('past', 'present', 'alt', 'future', 'vision')),
  author TEXT NOT NULL, source TEXT, anchor_blob TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  replaced_by TEXT, stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)));
CREATE INDEX IF NOT EXISTS notes_path ON notes (path);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, root TEXT,
  kind TEXT NOT NULL, path TEXT, detail TEXT, session TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(ref UNINDEXED, root UNINDEXED, path, body, tokenize='trigram');
"""


class StoreError(ValueError):
    """A write the store refuses (bad path, empty text, a secret, an unknown kind)."""


def _nfc(text):
    return unicodedata.normalize('NFC', text) if isinstance(text, str) else text


def now_ms():
    return int(time.time() * 1000)


def norm_path(path):
    """A repository-relative POSIX path, '' for the repository itself; symbols keep '#name'."""
    if not isinstance(path, str):
        raise StoreError('path must be a string')
    if '\0' in path or '\n' in path or '\r' in path:
        raise StoreError('path must not contain NUL or newline characters')
    raw = path.strip().replace('\\', '/')
    file_part, sep, symbol = raw.partition('#')
    if file_part.startswith('/') or re.match(r'^[A-Za-z]:', file_part) or file_part.startswith('~'):
        raise StoreError('path must be relative to the repository root')
    while file_part.startswith('./'):
        file_part = file_part[2:]
    file_part = file_part.strip('/')
    if file_part in ('', '.'):
        file_part = ''
    if any(part == '..' for part in file_part.split('/')):
        raise StoreError('path must stay inside the repository')
    if sep and not SYMBOL_RE.match(symbol):
        raise StoreError('symbol after # must be an identifier, or Class.method')
    return file_part + ('#' + symbol if sep else '')


def file_of(path):
    return path.split('#', 1)[0]


def repo_relative(path, root):
    """An absolute path inside the repository becomes repository-relative (agents often pass absolute paths); others pass through."""
    if not isinstance(path, str):
        return path
    if '\0' in path:
        raise StoreError('path must not contain NUL bytes')
    if not os.path.isabs(path.split('#', 1)[0]):
        return path
    file_part, sep, symbol = path.partition('#')
    real_root = os.path.realpath(root)
    real = os.path.realpath(file_part)
    try:
        rel = os.path.relpath(real, real_root).replace(os.sep, '/')
    except ValueError:
        raise StoreError('%s is outside the repository' % file_part)
    if rel == '..' or rel.startswith('../'):
        raise StoreError('%s is outside the repository' % file_part)
    return ('' if rel == '.' else rel) + (sep + symbol if sep else '')


def ancestors(path):
    """'a/b/c.py#C.m' -> ['a/b/c.py#C', 'a/b/c.py', 'a/b', 'a', '']: the enclosing class, the file, its folders, the repository."""
    out = []
    current = file_of(path)
    if '#' in path:
        parts = path.split('#', 1)[1].split('.')
        for k in range(len(parts) - 1, 0, -1):
            out.append(current + '#' + '.'.join(parts[:k]))
        out.append(current)
    while current:
        current = current.rsplit('/', 1)[0] if '/' in current else ''
        out.append(current)
    return out


def contains_secret(text):
    return any(p.search(text) for p in SECRET_PATTERNS)


def _clamp_limit(value, default, maximum=MAX_QUERY_LIMIT, minimum=1):
    if isinstance(value, bool) or not isinstance(value, int):
        return default
    return max(minimum, min(maximum, value))


def _reject_symlink_sqlite_files(path):
    if not isinstance(path, str) or not path or '\0' in path:
        raise StoreError('invalid database path')
    abs_path = os.path.abspath(path)
    folder = os.path.dirname(abs_path)
    probe = folder
    while probe:
        if os.path.lexists(probe):
            try:
                fst = os.lstat(probe)
            except OSError as error:
                raise StoreError('cannot stat database folder: %s' % error)
            if stat.S_ISLNK(fst.st_mode) or not stat.S_ISDIR(fst.st_mode):
                raise StoreError('refusing to use symlink or non-directory database folder: %s' % probe)
            break
        parent = os.path.dirname(probe)
        if parent == probe:
            break
        probe = parent
    for suffix in ('', '-wal', '-shm', '-journal'):
        candidate = abs_path + suffix
        if os.path.lexists(candidate):
            try:
                st = os.lstat(candidate)
            except OSError as error:
                raise StoreError('cannot stat database file: %s' % error)
            if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
                kind = 'sqlite sidecar' if suffix else 'database file'
                raise StoreError('refusing to open symlink or non-regular %s: %s' % (kind, candidate))


def open_store(path):
    if path != ':memory:':
        _reject_symlink_sqlite_files(path)
        folder = os.path.dirname(os.path.abspath(path))
        if folder:
            os.makedirs(folder, mode=0o700, exist_ok=True)
    try:
        con = sqlite3.connect(path, timeout=5, isolation_level=None)
    except sqlite3.Error as error:
        raise StoreError('cannot open map database: %s' % error)
    try:
        con.row_factory = sqlite3.Row
        con.execute('PRAGMA busy_timeout = 5000')
        con.execute('PRAGMA journal_mode = WAL')
        con.executescript(SCHEMA)
        for table, column, ddl in (
            ('events', 'session', 'ALTER TABLE events ADD COLUMN session TEXT'),
            ('nodes', 'end_line', 'ALTER TABLE nodes ADD COLUMN end_line INTEGER'),
        ):
            if column not in [r['name'] for r in con.execute('PRAGMA table_info(%s)' % table)]:
                try:
                    con.execute(ddl)
                except sqlite3.OperationalError as error:
                    if 'duplicate column name' not in str(error).lower():
                        raise
        con.execute('CREATE INDEX IF NOT EXISTS events_session ON events (session, kind)')
        row = con.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
        if row is None:
            con.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', ?)", (str(SCHEMA_VERSION),))
        else:
            try:
                version = int(row['value'])
            except (TypeError, ValueError):
                raise StoreError('corrupt schema_version in map database')
            if version > SCHEMA_VERSION:
                raise StoreError('this map was written by a newer code-map (schema %s)' % row['value'])
    except StoreError:
        con.close()
        raise
    except sqlite3.Error as error:
        con.close()
        raise StoreError('corrupt or unreadable map database: %s' % error)
    except Exception:
        con.close()
        raise
    return Store(con)


def note_dict(row):
    return {key: row[key] for key in ('id', 'path', 'text', 'kind', 'time_state', 'author', 'source',
                                      'anchor_blob', 'created_at', 'updated_at', 'replaced_by', 'stale')}


class Store:
    def __init__(self, con):
        self.con = con

    def close(self):
        self.con.close()

    def meta(self, key):
        row = self.con.execute('SELECT value FROM meta WHERE key = ?', (key,)).fetchone()
        return row['value'] if row else None

    def foreign_symbol_extractor(self):
        """Return the non-Python extractor name (e.g. 'tree-sitter-1') when this map is managed by Rust code-map."""
        ext = self.meta('symbol_extractor')
        if ext and ext != PYTHON_EXTRACTOR:
            return ext
        return None

    # ---- structure (scan.py writes, everything reads) ----

    def root_info(self, root):
        row = self.con.execute('SELECT * FROM roots WHERE root = ?', (root,)).fetchone()
        return dict(row) if row else None

    def previous_structure(self, root):
        """{file path: blob}, {file path: [symbol rows]}, {file path: [edge rows]} from the last scan, to skip unchanged files."""
        blobs, symbols, edges = {}, {}, {}
        for row in self.con.execute("SELECT path, blob FROM nodes WHERE root = ? AND kind = 'file'", (root,)):
            blobs[row['path']] = row['blob']
        for row in self.con.execute("SELECT * FROM nodes WHERE root = ? AND kind = 'symbol'", (root,)):
            symbols.setdefault(file_of(row['path']), []).append(dict(row))
        for row in self.con.execute('SELECT src, dst, kind FROM edges WHERE root = ?', (root,)):
            edges.setdefault(row['src'], []).append(dict(row))
        return blobs, symbols, edges

    def replace_structure(self, root, head, branch, nodes, edges, at=None):
        """Bring one checkout's structure up to a new scan, writing only the rows that differ (round h2: deleting and re-inserting
        every row grew the file by 4-6 MB per rescan, because the FTS5 index keeps delete markers until it merges).
        Notes whose own lines changed since they were written become stale."""
        at = at or now_ms()
        con = self.con
        fields = ('kind', 'name', 'parent', 'blob', 'lang', 'size', 'line', 'end_line', 'tracked')
        after = {}
        for n in nodes:
            after[n['path']] = (n['kind'], n['name'], n['parent'], n.get('blob'), n.get('lang'), n.get('size'), n.get('line'), n.get('end_line'),
                                1 if n.get('tracked', 1) else 0)
        new_edges = {(e['src'], e['dst'], e['kind']) for e in edges}
        files = sum(1 for n in nodes if n['kind'] == 'file')
        symbols = sum(1 for n in nodes if n['kind'] == 'symbol')
        con.execute('BEGIN IMMEDIATE')
        try:
            before = {r['path']: tuple(r[f] for f in fields) for r in con.execute('SELECT * FROM nodes WHERE root = ?', (root,))}
            gone = [p for p in before if p not in after or before[p] != after[p]]
            fresh = [n for n in nodes if n['path'] not in before or before[n['path']] != after[n['path']]]
            old_edges = {(r['src'], r['dst'], r['kind']) for r in con.execute('SELECT src, dst, kind FROM edges WHERE root = ?', (root,))}
            con.executemany('DELETE FROM nodes WHERE root = ? AND path = ?', [(root, p) for p in gone])
            con.executemany('DELETE FROM search WHERE root = ? AND ref = ?', [(root, 'node:' + p) for p in gone])
            self._insert_nodes(root, fresh)
            # A symbol is indexed by its name only: its file row already carries the path (indexing the full path per symbol tripled the file).
            con.executemany('INSERT INTO search (ref, root, path, body) VALUES (?,?,?,?)',
                            [('node:' + n['path'], root, '' if n['kind'] == 'symbol' else _nfc(n['path']), _nfc(n['name'])) for n in fresh if n['path']])
            con.executemany('DELETE FROM edges WHERE root = ? AND src = ? AND dst = ? AND kind = ?', [(root,) + e for e in old_edges - new_edges])
            con.executemany('INSERT OR IGNORE INTO edges (root, src, dst, kind) VALUES (?,?,?,?)', [(root,) + e for e in new_edges - old_edges])
            con.execute('INSERT INTO roots (root, head, branch, scanned_at, files, symbols) VALUES (?,?,?,?,?,?) '
                        'ON CONFLICT(root) DO UPDATE SET head = excluded.head, branch = excluded.branch, '
                        'scanned_at = excluded.scanned_at, files = excluded.files, symbols = excluded.symbols',
                        (root, head, branch, at, files, symbols))
            stale = self._restale(root)
            con.execute('INSERT INTO events (at, root, kind, path, detail) VALUES (?,?,?,?,?)',
                        (at, root, 'scan', None, 'files=%d symbols=%d stale=%d' % (files, symbols, stale)))
            con.execute('COMMIT')
        except BaseException:
            if con.in_transaction:
                con.execute('ROLLBACK')
            raise
        return {'files': files, 'symbols': symbols, 'newly_stale': stale}

    def _insert_nodes(self, root, nodes):
        self.con.executemany(
            'INSERT INTO nodes (root, path, kind, name, parent, blob, lang, size, line, end_line, tracked) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
            [(root, n['path'], n['kind'], n['name'], n['parent'], n.get('blob'), n.get('lang'), n.get('size'),
              n.get('line'), n.get('end_line'), 1 if n.get('tracked', 1) else 0) for n in nodes])

    def anchor_of(self, root, path):
        """What a note on this path is checked against: a symbol's own fingerprint, else its file's blob."""
        if '#' in path:
            node = self.node(root, path)
            if node and node['kind'] == 'symbol' and node.get('blob'):
                return node['blob']
            return None
        node = self.node(root, path)
        return node['blob'] if node and node['kind'] == 'file' else None

    def file_nodes(self, root, path):
        rows = self.con.execute("SELECT * FROM nodes WHERE root = ? AND (path = ? OR path LIKE ? ESCAPE '\\')", (root, path, like_escape(path) + '#%'))
        return {r['path']: dict(r) for r in rows}

    def file_paths(self, root):
        return {r['path'] for r in self.con.execute("SELECT path FROM nodes WHERE root = ? AND kind = 'file'", (root,))}

    def replace_file_structure(self, root, path, nodes, edges, at=None):
        """Swap in one file's nodes (the file and its symbols) and its imports, after an edit."""
        con = self.con
        fields = ('kind', 'name', 'parent', 'blob', 'lang', 'size', 'line', 'end_line', 'tracked')
        after = {n['path']: (n['kind'], n['name'], n['parent'], n.get('blob'), n.get('lang'), n.get('size'), n.get('line'), n.get('end_line'),
                             1 if n.get('tracked', 1) else 0) for n in nodes}
        con.execute('BEGIN IMMEDIATE')
        try:
            before = {p: tuple(r[f] for f in fields) for p, r in self.file_nodes(root, path).items()}
            gone = [p for p in before if p not in after or before[p] != after[p]]
            fresh = [n for n in nodes if n['path'] not in before or before[n['path']] != after[n['path']]]
            con.executemany('DELETE FROM nodes WHERE root = ? AND path = ?', [(root, p) for p in gone])
            con.executemany('DELETE FROM search WHERE root = ? AND ref = ?', [(root, 'node:' + p) for p in gone])
            self._insert_nodes(root, fresh)
            con.executemany('INSERT INTO search (ref, root, path, body) VALUES (?,?,?,?)',
                            [('node:' + n['path'], root, '' if n['kind'] == 'symbol' else _nfc(n['path']), _nfc(n['name'])) for n in fresh])
            con.execute("DELETE FROM edges WHERE root = ? AND src = ? AND kind = 'imports'", (root, path))
            con.executemany('INSERT OR IGNORE INTO edges (root, src, dst, kind) VALUES (?,?,?,?)', [(root, e['src'], e['dst'], e['kind']) for e in edges])
            con.execute('COMMIT')
        except BaseException:
            if con.in_transaction:
                con.execute('ROLLBACK')
            raise

    def mark_paths_stale(self, root, paths, session=None, file_path=None, at=None):
        """Mark the live notes on exactly these paths stale (a refreshed file: the file itself and the symbols that changed)."""
        at = at or now_ms()
        con = self.con
        con.execute('BEGIN IMMEDIATE')
        try:
            ids = []
            for path in paths:
                ids += [r['id'] for r in con.execute('SELECT id FROM notes WHERE replaced_by IS NULL AND stale = 0 AND path = ?', (path,))]
            if ids:
                con.executemany('UPDATE notes SET stale = 1 WHERE id = ?', [(i,) for i in ids])
            con.execute('INSERT INTO events (at, root, kind, path, detail, session) VALUES (?,?,?,?,?,?)',
                        (at, root, 'edit', file_path or (paths[0] if paths else None), 'stale=%d changed=%s' % (len(ids), ','.join(p.split('#', 1)[1] for p in paths if '#' in p)[:300]), session))
            con.execute('COMMIT')
        except BaseException:
            if con.in_transaction:
                con.execute('ROLLBACK')
            raise
        return ids

    def _restale(self, root):
        blobs = {row['path']: row['blob'] for row in self.con.execute(
            "SELECT path, blob FROM nodes WHERE root = ? AND kind IN ('file', 'symbol')", (root,))}
        files = {row['path'] for row in self.con.execute("SELECT path FROM nodes WHERE root = ? AND kind = 'file'", (root,))}
        newly = 0
        for row in self.con.execute('SELECT id, path, anchor_blob, stale FROM notes WHERE replaced_by IS NULL').fetchall():
            if '#' in row['path']:
                if file_of(row['path']) not in files:
                    continue
                current = blobs.get(row['path']) or 'gone'
            else:
                current = blobs.get(row['path']) if row['path'] in files else None
            if current is None:
                continue
            if current == 'gone':
                if not row['stale']:
                    self.con.execute('UPDATE notes SET stale = 1 WHERE id = ?', (row['id'],))
                    newly += 1
                continue
            if row['anchor_blob'] is None:
                self.con.execute('UPDATE notes SET anchor_blob = ? WHERE id = ?', (current, row['id']))
            elif row['anchor_blob'] != current and not row['stale']:
                self.con.execute('UPDATE notes SET stale = 1 WHERE id = ?', (row['id'],))
                newly += 1
        return newly

    def node(self, root, path):
        row = self.con.execute('SELECT * FROM nodes WHERE root = ? AND path = ?', (root, path)).fetchone()
        return dict(row) if row else None

    def children(self, root, path, limit=60):
        limit = _clamp_limit(limit, 60)
        rows = self.con.execute(
            "SELECT path, kind, name, line FROM nodes WHERE root = ? AND parent = ? "
            "ORDER BY CASE kind WHEN 'folder' THEN 0 WHEN 'file' THEN 1 ELSE 2 END, COALESCE(line, 0), path LIMIT ?",
            (root, path, limit + 1)).fetchall()
        return [dict(r) for r in rows[:limit]], len(rows) > limit

    def edges_of(self, root, path):
        out = [dict(r) for r in self.con.execute('SELECT dst AS path, kind FROM edges WHERE root = ? AND src = ? ORDER BY kind, dst', (root, path))]
        inc = [dict(r) for r in self.con.execute('SELECT src AS path, kind FROM edges WHERE root = ? AND dst = ? ORDER BY kind, src', (root, path))]
        return out, inc

    # ---- meaning (notes) ----

    def add_note(self, path, text, kind='note', time_state='present', author='person', source=None, replaces=None, root=None, at=None):
        path = norm_path(path)
        if not isinstance(text, str):
            raise StoreError('note text must be a string')
        text = text.strip()
        if not text:
            raise StoreError('note text is empty')
        if len(text) > MAX_NOTE_CHARS:
            raise StoreError('note text is longer than %d characters' % MAX_NOTE_CHARS)
        if source is not None and not isinstance(source, str):
            raise StoreError('source must be a string')
        if replaces is not None and not isinstance(replaces, str):
            raise StoreError('replaces must be a string')
        if author is not None and not isinstance(author, str):
            raise StoreError('author must be a string')
        if contains_secret(text) or (source and contains_secret(source)):
            raise StoreError('note looks like it contains a secret; not stored')
        if kind not in NOTE_KINDS:
            raise StoreError('kind must be one of ' + ', '.join(NOTE_KINDS))
        if time_state not in TIME_STATES:
            raise StoreError('time_state must be one of ' + ', '.join(TIME_STATES))
        author = (author or 'person').strip()[:80] or 'person'
        at = at or now_ms()
        note_id = 'n-' + secrets.token_hex(6)
        con = self.con
        con.execute('BEGIN IMMEDIATE')
        try:
            anchor = self.anchor_of(root, path) if root is not None else None
            if replaces:
                old = con.execute('SELECT id, replaced_by FROM notes WHERE id = ?', (replaces,)).fetchone()
                if old is None:
                    raise StoreError('no note %s to replace' % replaces)
                if old['replaced_by']:
                    raise StoreError('note %s was already replaced by %s' % (replaces, old['replaced_by']))
                con.execute('UPDATE notes SET replaced_by = ?, updated_at = ? WHERE id = ?', (note_id, at, replaces))
                con.execute('DELETE FROM search WHERE ref = ?', ('note:' + replaces,))
            con.execute('INSERT INTO notes (id, path, text, kind, time_state, author, source, anchor_blob, created_at, updated_at) '
                        'VALUES (?,?,?,?,?,?,?,?,?,?)', (note_id, path, text, kind, time_state, author, source, anchor, at, at))
            con.execute('INSERT INTO search (ref, root, path, body) VALUES (?,?,?,?)', ('note:' + note_id, '', _nfc(path), _nfc(text)))
            con.execute('INSERT INTO events (at, root, kind, path, detail) VALUES (?,?,?,?,?)',
                        (at, root, 'note', path, note_id + (' replaces ' + replaces if replaces else '')))
            con.execute('COMMIT')
        except BaseException:
            if con.in_transaction:
                con.execute('ROLLBACK')
            raise
        return self.get_note(note_id)

    def update_note(self, note_id, text=None, kind=None, time_state=None, confirm=False, root=None, at=None):
        """Edit a note in place, or confirm it still holds after its file changed (clears stale, re-anchors)."""
        if not isinstance(note_id, str) or not note_id:
            raise StoreError('no note ' + str(note_id))
        changes = {}
        if text is not None:
            if not isinstance(text, str):
                raise StoreError('note text must be a string')
            text = text.strip()
            if not text or len(text) > MAX_NOTE_CHARS or contains_secret(text):
                raise StoreError('note text is empty, too long, or looks like a secret')
            changes['text'] = text
        if kind is not None:
            if kind not in NOTE_KINDS:
                raise StoreError('kind must be one of ' + ', '.join(NOTE_KINDS))
            changes['kind'] = kind
        if time_state is not None:
            if time_state not in TIME_STATES:
                raise StoreError('time_state must be one of ' + ', '.join(TIME_STATES))
            changes['time_state'] = time_state
        if confirm:
            changes['stale'] = 0
        con = self.con
        con.execute('BEGIN IMMEDIATE')
        try:
            row = con.execute('SELECT * FROM notes WHERE id = ?', (note_id,)).fetchone()
            if row is None:
                raise StoreError('no note ' + str(note_id))
            if row['replaced_by']:
                raise StoreError('note %s was replaced by %s' % (note_id, row['replaced_by']))
            if not changes:
                con.execute('COMMIT')
                return note_dict(row)
            if confirm and root is not None:
                anchor = self.anchor_of(root, row['path'])
                if anchor:
                    changes['anchor_blob'] = anchor
            changes['updated_at'] = at or now_ms()
            con.execute('UPDATE notes SET %s WHERE id = ?' % ', '.join(k + ' = ?' for k in changes), tuple(changes.values()) + (note_id,))
            if 'text' in changes:
                con.execute('DELETE FROM search WHERE ref = ?', ('note:' + note_id,))
                con.execute('INSERT INTO search (ref, root, path, body) VALUES (?,?,?,?)', ('note:' + note_id, '', _nfc(row['path']), _nfc(changes['text'])))
            con.execute('INSERT INTO events (at, root, kind, path, detail) VALUES (?,?,?,?,?)',
                        (changes['updated_at'], root, 'note-update', row['path'], note_id))
            con.execute('COMMIT')
        except BaseException:
            if con.in_transaction:
                con.execute('ROLLBACK')
            raise
        return self.get_note(note_id)

    def get_note(self, note_id):
        row = self.con.execute('SELECT * FROM notes WHERE id = ?', (note_id,)).fetchone()
        return note_dict(row) if row else None

    def notes_for(self, path, with_ancestors=True, with_symbols=True, limit=40):
        """Live notes on a path: the path itself, its symbols (for a file), then its folders up to the repository."""
        path = norm_path(path)
        limit = _clamp_limit(limit, 40)
        targets = [path] + (ancestors(path) if with_ancestors else [])
        seen, out = set(), []
        for target in targets:
            for row in self.con.execute('SELECT * FROM notes WHERE path = ? AND replaced_by IS NULL ORDER BY created_at', (target,)):
                if row['id'] not in seen:
                    seen.add(row['id'])
                    out.append(note_dict(row))
            if target == path and with_symbols:
                members = like_escape(path) + ('.%' if '#' in path else '#%')
                for row in self.con.execute("SELECT * FROM notes WHERE path LIKE ? ESCAPE '\\' AND replaced_by IS NULL ORDER BY path, created_at",
                                            (members,)):
                    if row['id'] not in seen:
                        seen.add(row['id'])
                        out.append(note_dict(row))
        return out[:limit]

    def mark_stale(self, root, path, at=None, session=None):
        """A file was just edited: its notes (and its symbols' notes) may no longer hold."""
        path = file_of(norm_path(path))
        at = at or now_ms()
        con = self.con
        con.execute('BEGIN IMMEDIATE')
        try:
            rows = con.execute("SELECT id FROM notes WHERE replaced_by IS NULL AND stale = 0 AND (path = ? OR path LIKE ? ESCAPE '\\')",
                               (path, like_escape(path) + '#%')).fetchall()
            ids = [r['id'] for r in rows]
            if ids:
                con.executemany('UPDATE notes SET stale = 1 WHERE id = ?', [(i,) for i in ids])
            con.execute('INSERT INTO events (at, root, kind, path, detail, session) VALUES (?,?,?,?,?,?)', (at, root, 'edit', path, 'stale=%d' % len(ids), session))
            con.execute('COMMIT')
        except BaseException:
            if con.in_transaction:
                con.execute('ROLLBACK')
            raise
        return ids

    def record_event(self, root, kind, path=None, detail=None, at=None, session=None):
        self.con.execute('INSERT INTO events (at, root, kind, path, detail, session) VALUES (?,?,?,?,?,?)', (at or now_ms(), root, kind, path, detail, session))

    def setting(self, key, default=None):
        row = self.con.execute('SELECT value FROM meta WHERE key = ?', ('setting:' + key,)).fetchone()
        return row['value'] if row else default

    def set_setting(self, key, value):
        self.con.execute('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', ('setting:' + key, str(value)))

    def session_stale_notes(self, session):
        """Stale notes on the files this session edited that a Stop check has not raised yet in this session."""
        if not session:
            return []
        paths = [r['path'] for r in self.con.execute("SELECT DISTINCT path FROM events WHERE session = ? AND kind = 'edit' ORDER BY path", (session,))]
        raised = set()
        for row in self.con.execute("SELECT detail FROM events WHERE session = ? AND kind = 'hook:Stop'", (session,)):
            raised.update((row['detail'] or '').split())
        out, seen = [], set()
        for path in paths:
            for note in self.notes_for(path, with_ancestors=False, with_symbols=True):
                if note['stale'] and note['id'] not in raised and note['id'] not in seen:
                    seen.add(note['id'])
                    out.append(note)
        return out

    def prune_events(self, keep=5000):
        keep = _clamp_limit(keep, 5000, maximum=1000000, minimum=0)
        self.con.execute('DELETE FROM events WHERE id <= (SELECT COALESCE(MAX(id), 0) - ? FROM events)', (keep,))

    def recent_events(self, limit=20):
        limit = _clamp_limit(limit, 20)
        return [dict(r) for r in self.con.execute('SELECT * FROM events ORDER BY id DESC LIMIT ?', (limit,))]

    def counts(self):
        row = self.con.execute('SELECT COUNT(*) AS live, COALESCE(SUM(stale), 0) AS stale FROM notes WHERE replaced_by IS NULL').fetchone()
        return {'notes': row['live'], 'stale': row['stale']}

    def recent_notes(self, limit=5):
        limit = _clamp_limit(limit, 5)
        return [note_dict(r) for r in self.con.execute('SELECT * FROM notes WHERE replaced_by IS NULL ORDER BY updated_at DESC, id LIMIT ?', (limit,))]

    def stale_notes(self, limit=10):
        limit = _clamp_limit(limit, 10)
        return [note_dict(r) for r in self.con.execute('SELECT * FROM notes WHERE replaced_by IS NULL AND stale = 1 ORDER BY path, id LIMIT ?', (limit,))]

    def notes_by_top_folder(self):
        out = {}
        for row in self.con.execute('SELECT path FROM notes WHERE replaced_by IS NULL'):
            top = file_of(row['path']).split('/', 1)[0] if row['path'] else ''
            out[top] = out.get(top, 0) + 1
        return out

    # ---- search ----

    def search(self, root, query, limit=8, notes_only=False, specific_only=False):
        """Notes, then paths, that match the words of a query (trigram: substrings, Korean included).

        Notes are ranked by the rarity of the words they match (IDF over live notes), like ~/.claude/hooks/memory-recall.py.
        specific_only (the prompt hook): keep a note only if it matches a rare word, or two or more words, so a common word
        such as 'test' alone does not pull notes into every prompt.
        """
        terms = query_terms(query)
        limit = _clamp_limit(limit, 8)
        if not terms:
            return []
        found = {}
        long_terms = [t for t in terms if len(t) >= 3]
        if long_terms:
            expr = ' OR '.join('"%s"' % t.replace('"', '""') for t in long_terms)
            try:
                rows = self.con.execute(
                    "SELECT ref, path, body, bm25(search) AS rank FROM search WHERE search MATCH ? AND (root = ? OR root = '') "
                    'ORDER BY rank LIMIT 300', (expr, root)).fetchall()
            except sqlite3.OperationalError:
                rows = []
            for row in rows:
                found[row['ref']] = (row['path'], row['body'], -row['rank'])
        for t in terms:
            if len(t) >= 3:
                continue
            pattern = '%' + like_escape(t) + '%'
            for row in self.con.execute(
                    "SELECT ref, path, body FROM search WHERE (root = ? OR root = '') AND (path LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\') LIMIT 200",
                    (root, pattern, pattern)):
                found.setdefault(row['ref'], (row['path'], row['body'], 0.0))
        live = self.con.execute('SELECT COUNT(*) FROM notes WHERE replaced_by IS NULL').fetchone()[0]
        rare = max(2, int(round(0.05 * live)))
        frequency = {}

        def df(term):
            if term not in frequency:
                frequency[term] = self.con.execute(
                    'SELECT COUNT(*) FROM notes WHERE replaced_by IS NULL AND (instr(lower(text), ?) > 0 OR instr(lower(path), ?) > 0)',
                    (term, term)).fetchone()[0]
            return frequency[term]

        ranked = []
        for ref, (path, body, rank) in found.items():
            hay = _nfc(path + ' ' + body).lower()
            matched = [t for t in terms if t in hay]
            if not matched:
                continue
            if ref.startswith('note:'):
                if specific_only and len(matched) < 2 and not any(df(t) <= rare for t in matched):
                    continue
                score = sum(math.log((live + 1.0) / (df(t) + 0.5)) for t in matched)
                ranked.append((0, -score, -len(matched), ref, len(matched)))
            elif not notes_only:
                ranked.append((1, -float(len(matched)), -rank, ref, len(matched)))
        ranked.sort()
        out = []
        for _group, _a, _b, ref, hits in ranked:
            if len(out) >= limit:
                break
            if ref.startswith('note:'):
                note = self.get_note(ref[5:])
                if note and not note['replaced_by']:
                    out.append({'type': 'note', 'path': note['path'], 'hits': hits, 'note': note})
            elif ref.startswith('node:'):
                node = self.node(root, ref[5:])
                if node:
                    out.append({'type': node['kind'], 'path': node['path'], 'hits': hits, 'line': node.get('line')})
        return out

    # ---- export / import of meaning (export.py) ----

    def all_notes(self):
        return [note_dict(r) for r in self.con.execute('SELECT * FROM notes ORDER BY id')]

    def upsert_note(self, note, *, expected_updated_at=...):
        """Import one exported note: insert it, or replace an older copy (newer updated_at wins). Returns 'added' | 'updated' | 'kept'."""
        if not isinstance(note, dict):
            raise StoreError('exported note must be an object')
        for key in ('id', 'path', 'text', 'kind', 'time_state', 'author', 'created_at', 'updated_at'):
            if key not in note:
                raise StoreError('exported note lacks ' + key)
        note_id = note['id']
        if not isinstance(note_id, str) or not NOTE_ID_RE.match(note_id):
            raise StoreError('bad note id ' + str(note_id))
        path = norm_path(note['path'])
        text = note['text']
        if not isinstance(text, str) or not text.strip() or len(text) > MAX_NOTE_CHARS:
            raise StoreError('note %s text is empty, not a string, or longer than %d characters' % (note_id, MAX_NOTE_CHARS))
        source = note.get('source')
        if source is not None and not isinstance(source, str):
            raise StoreError('note %s source must be a string or null' % note_id)
        if note['kind'] not in NOTE_KINDS or note['time_state'] not in TIME_STATES or contains_secret(text) or (source and contains_secret(source)):
            raise StoreError('note %s has an unknown kind or time state, or looks like a secret' % note_id)
        author = note['author']
        if not isinstance(author, str) or not author.strip():
            raise StoreError('note %s author must be a non-empty string' % note_id)
        author = author.strip()[:80]
        anchor_blob = note.get('anchor_blob')
        if anchor_blob is not None and not isinstance(anchor_blob, str):
            raise StoreError('note %s anchor_blob must be a string or null' % note_id)
        replaced_by = note.get('replaced_by')
        if replaced_by == '':
            replaced_by = None
        if replaced_by is not None and (not isinstance(replaced_by, str) or not NOTE_ID_RE.match(replaced_by)):
            raise StoreError('note %s has invalid replaced_by' % note_id)
        raw_created, raw_updated = note['created_at'], note['updated_at']
        if isinstance(raw_created, bool) or isinstance(raw_updated, bool):
            raise StoreError('note %s timestamps must be integers' % note_id)
        try:
            created_at = int(raw_created)
            updated_at = int(raw_updated)
        except (TypeError, ValueError):
            raise StoreError('note %s timestamps must be integers' % note_id)
        values = (path, text, note['kind'], note['time_state'], author, source, anchor_blob,
                  created_at, updated_at, replaced_by, 1 if note.get('stale') else 0)
        con = self.con
        con.execute('BEGIN IMMEDIATE')
        try:
            current_row = con.execute('SELECT updated_at FROM notes WHERE id = ?', (note_id,)).fetchone()
            if expected_updated_at is not ...:
                observed = current_row['updated_at'] if current_row is not None else None
                if observed != expected_updated_at:
                    con.execute('COMMIT')
                    return 'conflict'
            if current_row is not None and int(current_row['updated_at']) >= updated_at:
                con.execute('COMMIT')
                return 'kept'
            if current_row is not None:
                con.execute('UPDATE notes SET path=?, text=?, kind=?, time_state=?, author=?, source=?, anchor_blob=?, created_at=?, '
                            'updated_at=?, replaced_by=?, stale=? WHERE id = ?', values + (note_id,))
            else:
                con.execute('INSERT INTO notes (path, text, kind, time_state, author, source, anchor_blob, created_at, updated_at, replaced_by, stale, id) '
                            'VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', values + (note_id,))
            con.execute('DELETE FROM search WHERE ref = ?', ('note:' + note_id,))
            if replaced_by is None:
                con.execute('INSERT INTO search (ref, root, path, body) VALUES (?,?,?,?)', ('note:' + note_id, '', _nfc(path), _nfc(text)))
            con.execute('COMMIT')
        except BaseException:
            if con.in_transaction:
                con.execute('ROLLBACK')
            raise
        return 'updated' if current_row is not None else 'added'


def like_escape(text):
    return text.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')


STOP_WORDS = {'the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'please', 'file', 'code', 'fix', 'add', 'make', 'check',
              'run', 'update', 'change', 'what', 'how', 'why', 'can', 'you', 'show', 'tell', 'me', 'it', 'is', 'are', 'to', 'of',
              'in', 'on', 'an', 'be', 'do', 'does', 'did', 'not', 'all', 'some', 'there', 'here', 'about', 'then', 'than',
              '이거', '그거', '저거', '해줘', '해주세요', '있는', '하는', '그리고', '이번', '지금', '좀', '그럼', '그냥', '한번'}
# A Korean request verb at the end of a word (고쳐줘, 확인해줘, 돌려줘, 알려주세요 ...) carries no topic.
KO_REQUEST_END = re.compile(r'(?:주세요|해줘|줘|해봐|봐줘|할래|하자|하세요|해주라)$')


def query_terms(query, max_terms=12):
    """Words worth searching for: identifiers, path pieces and Korean words, longest first, lower-cased."""
    if not isinstance(query, str):
        return []
    query = _nfc(query)
    words = re.findall(r'[A-Za-z0-9_$./\-]{2,}|[가-힣]{2,}', query)
    terms = []
    for word in words:
        word = word.strip('./-').lower()
        if len(word) < 2 or word in STOP_WORDS:
            continue
        if re.match(r'^[가-힣]+$', word):
            if KO_REQUEST_END.search(word):
                continue
            word = re.sub(r'(으로|에서|에게|까지|부터|이랑|하고|이고|이다|입니다|은|는|이|가|을|를|에|의|도|로|와|과)$', '', word) or word
            if len(word) < 2:
                continue
        if word not in terms:
            terms.append(word)
    terms.sort(key=lambda t: -len(t))
    return terms[:max_terms]
