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
import time

SCHEMA_VERSION = 1
TIME_STATES = ('past', 'present', 'alt', 'future', 'vision')
NOTE_KINDS = ('note', 'rule', 'decision', 'todo', 'warning')
MAX_NOTE_CHARS = 4000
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
  name TEXT NOT NULL, parent TEXT NOT NULL, blob TEXT, lang TEXT, size INTEGER, line INTEGER,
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
  kind TEXT NOT NULL, path TEXT, detail TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(ref UNINDEXED, root UNINDEXED, path, body, tokenize='trigram');
"""


class StoreError(ValueError):
    """A write the store refuses (bad path, empty text, a secret, an unknown kind)."""


def now_ms():
    return int(time.time() * 1000)


def norm_path(path):
    """A repository-relative POSIX path, '' for the repository itself; symbols keep '#name'."""
    if not isinstance(path, str):
        raise StoreError('path must be a string')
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
    if sep and not re.match(r'^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$', symbol):
        raise StoreError('symbol after # must be an identifier, or Class.method')
    return file_part + ('#' + symbol if sep else '')


def file_of(path):
    return path.split('#', 1)[0]


def repo_relative(path, root):
    """An absolute path inside the repository becomes repository-relative (agents often pass absolute paths); others pass through."""
    if not isinstance(path, str) or not os.path.isabs(path.split('#', 1)[0]):
        return path
    file_part, sep, symbol = path.partition('#')
    real = os.path.realpath(file_part)
    rel = os.path.relpath(real, root).replace(os.sep, '/')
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


def open_store(path):
    folder = os.path.dirname(os.path.abspath(path))
    os.makedirs(folder, exist_ok=True)
    con = sqlite3.connect(path, timeout=5, isolation_level=None)
    con.row_factory = sqlite3.Row
    con.execute('PRAGMA busy_timeout = 5000')
    con.execute('PRAGMA journal_mode = WAL')
    con.executescript(SCHEMA)
    if 'session' not in [r['name'] for r in con.execute('PRAGMA table_info(events)')]:
        con.execute('ALTER TABLE events ADD COLUMN session TEXT')
    if 'end_line' not in [r['name'] for r in con.execute('PRAGMA table_info(nodes)')]:
        con.execute('ALTER TABLE nodes ADD COLUMN end_line INTEGER')
    con.execute('CREATE INDEX IF NOT EXISTS events_session ON events (session, kind)')
    row = con.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
    if row is None:
        con.execute("INSERT INTO meta (key, value) VALUES ('schema_version', ?)", (str(SCHEMA_VERSION),))
    elif int(row['value']) > SCHEMA_VERSION:
        con.close()
        raise StoreError('this map was written by a newer code-map (schema %s)' % row['value'])
    return Store(con)


def note_dict(row):
    return {key: row[key] for key in ('id', 'path', 'text', 'kind', 'time_state', 'author', 'source',
                                      'anchor_blob', 'created_at', 'updated_at', 'replaced_by', 'stale')}


class Store:
    def __init__(self, con):
        self.con = con

    def close(self):
        self.con.close()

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
        before = {r['path']: tuple(r[f] for f in fields) for r in con.execute('SELECT * FROM nodes WHERE root = ?', (root,))}
        after = {}
        for n in nodes:
            after[n['path']] = (n['kind'], n['name'], n['parent'], n.get('blob'), n.get('lang'), n.get('size'), n.get('line'), n.get('end_line'),
                                1 if n.get('tracked', 1) else 0)
        gone = [p for p in before if p not in after or before[p] != after[p]]
        fresh = [n for n in nodes if n['path'] not in before or before[n['path']] != after[n['path']]]
        old_edges = {(r['src'], r['dst'], r['kind']) for r in con.execute('SELECT src, dst, kind FROM edges WHERE root = ?', (root,))}
        new_edges = {(e['src'], e['dst'], e['kind']) for e in edges}
        con.execute('BEGIN IMMEDIATE')
        try:
            con.executemany('DELETE FROM nodes WHERE root = ? AND path = ?', [(root, p) for p in gone])
            con.executemany('DELETE FROM search WHERE root = ? AND ref = ?', [(root, 'node:' + p) for p in gone])
            self._insert_nodes(root, fresh)
            # A symbol is indexed by its name only: its file row already carries the path (indexing the full path per symbol tripled the file).
            con.executemany('INSERT INTO search (ref, root, path, body) VALUES (?,?,?,?)',
                            [('node:' + n['path'], root, '' if n['kind'] == 'symbol' else n['path'], n['name']) for n in fresh if n['path']])
            con.executemany('DELETE FROM edges WHERE root = ? AND src = ? AND dst = ? AND kind = ?', [(root,) + e for e in old_edges - new_edges])
            con.executemany('INSERT OR IGNORE INTO edges (root, src, dst, kind) VALUES (?,?,?,?)', [(root,) + e for e in new_edges - old_edges])
            files = sum(1 for n in nodes if n['kind'] == 'file')
            symbols = sum(1 for n in nodes if n['kind'] == 'symbol')
            con.execute('INSERT INTO roots (root, head, branch, scanned_at, files, symbols) VALUES (?,?,?,?,?,?) '
                        'ON CONFLICT(root) DO UPDATE SET head = excluded.head, branch = excluded.branch, '
                        'scanned_at = excluded.scanned_at, files = excluded.files, symbols = excluded.symbols',
                        (root, head, branch, at, files, symbols))
            stale = self._restale(root)
            con.execute('INSERT INTO events (at, root, kind, path, detail) VALUES (?,?,?,?,?)',
                        (at, root, 'scan', None, 'files=%d symbols=%d stale=%d' % (files, symbols, stale)))
            con.execute('COMMIT')
        except BaseException:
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
        before = {p: tuple(r[f] for f in fields) for p, r in self.file_nodes(root, path).items()}
        after = {n['path']: (n['kind'], n['name'], n['parent'], n.get('blob'), n.get('lang'), n.get('size'), n.get('line'), n.get('end_line'),
                             1 if n.get('tracked', 1) else 0) for n in nodes}
        gone = [p for p in before if p not in after or before[p] != after[p]]
        fresh = [n for n in nodes if n['path'] not in before or before[n['path']] != after[n['path']]]
        con.execute('BEGIN IMMEDIATE')
        try:
            con.executemany('DELETE FROM nodes WHERE root = ? AND path = ?', [(root, p) for p in gone])
            con.executemany('DELETE FROM search WHERE root = ? AND ref = ?', [(root, 'node:' + p) for p in gone])
            self._insert_nodes(root, fresh)
            con.executemany('INSERT INTO search (ref, root, path, body) VALUES (?,?,?,?)',
                            [('node:' + n['path'], root, '' if n['kind'] == 'symbol' else n['path'], n['name']) for n in fresh])
            con.execute("DELETE FROM edges WHERE root = ? AND src = ? AND kind = 'imports'", (root, path))
            con.executemany('INSERT OR IGNORE INTO edges (root, src, dst, kind) VALUES (?,?,?,?)', [(root, e['src'], e['dst'], e['kind']) for e in edges])
            con.execute('COMMIT')
        except BaseException:
            con.execute('ROLLBACK')
            raise

    def mark_paths_stale(self, root, paths, session=None, file_path=None, at=None):
        """Mark the live notes on exactly these paths stale (a refreshed file: the file itself and the symbols that changed)."""
        at = at or now_ms()
        ids = []
        for path in paths:
            ids += [r['id'] for r in self.con.execute('SELECT id FROM notes WHERE replaced_by IS NULL AND stale = 0 AND path = ?', (path,))]
        con = self.con
        con.execute('BEGIN IMMEDIATE')
        try:
            if ids:
                con.executemany('UPDATE notes SET stale = 1 WHERE id = ?', [(i,) for i in ids])
            con.execute('INSERT INTO events (at, root, kind, path, detail, session) VALUES (?,?,?,?,?,?)',
                        (at, root, 'edit', file_path or (paths[0] if paths else None), 'stale=%d changed=%s' % (len(ids), ','.join(p.split('#', 1)[1] for p in paths if '#' in p)[:300]), session))
            con.execute('COMMIT')
        except BaseException:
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
        text = text.strip() if isinstance(text, str) else ''
        if not text:
            raise StoreError('note text is empty')
        if len(text) > MAX_NOTE_CHARS:
            raise StoreError('note text is longer than %d characters' % MAX_NOTE_CHARS)
        if contains_secret(text) or (source and contains_secret(source)):
            raise StoreError('note looks like it contains a secret; not stored')
        if kind not in NOTE_KINDS:
            raise StoreError('kind must be one of ' + ', '.join(NOTE_KINDS))
        if time_state not in TIME_STATES:
            raise StoreError('time_state must be one of ' + ', '.join(TIME_STATES))
        author = (author or 'person').strip()[:80] or 'person'
        at = at or now_ms()
        anchor = self.anchor_of(root, path) if root is not None else None
        note_id = 'n-' + secrets.token_hex(6)
        con = self.con
        con.execute('BEGIN IMMEDIATE')
        try:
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
            con.execute('INSERT INTO search (ref, root, path, body) VALUES (?,?,?,?)', ('note:' + note_id, '', path, text))
            con.execute('INSERT INTO events (at, root, kind, path, detail) VALUES (?,?,?,?,?)',
                        (at, root, 'note', path, note_id + (' replaces ' + replaces if replaces else '')))
            con.execute('COMMIT')
        except BaseException:
            con.execute('ROLLBACK')
            raise
        return self.get_note(note_id)

    def update_note(self, note_id, text=None, kind=None, time_state=None, confirm=False, root=None, at=None):
        """Edit a note in place, or confirm it still holds after its file changed (clears stale, re-anchors)."""
        row = self.con.execute('SELECT * FROM notes WHERE id = ?', (note_id,)).fetchone()
        if row is None:
            raise StoreError('no note ' + str(note_id))
        if row['replaced_by']:
            raise StoreError('note %s was replaced by %s' % (note_id, row['replaced_by']))
        changes = {}
        if text is not None:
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
            if root is not None:
                anchor = self.anchor_of(root, row['path'])
                if anchor:
                    changes['anchor_blob'] = anchor
        if not changes:
            return note_dict(row)
        changes['updated_at'] = at or now_ms()
        con = self.con
        con.execute('BEGIN IMMEDIATE')
        try:
            con.execute('UPDATE notes SET %s WHERE id = ?' % ', '.join(k + ' = ?' for k in changes), tuple(changes.values()) + (note_id,))
            if 'text' in changes:
                con.execute('DELETE FROM search WHERE ref = ?', ('note:' + note_id,))
                con.execute('INSERT INTO search (ref, root, path, body) VALUES (?,?,?,?)', ('note:' + note_id, '', row['path'], changes['text']))
            con.execute('INSERT INTO events (at, root, kind, path, detail) VALUES (?,?,?,?,?)',
                        (changes['updated_at'], root, 'note-update', row['path'], note_id))
            con.execute('COMMIT')
        except BaseException:
            con.execute('ROLLBACK')
            raise
        return self.get_note(note_id)

    def get_note(self, note_id):
        row = self.con.execute('SELECT * FROM notes WHERE id = ?', (note_id,)).fetchone()
        return note_dict(row) if row else None

    def notes_for(self, path, with_ancestors=True, with_symbols=True, limit=40):
        """Live notes on a path: the path itself, its symbols (for a file), then its folders up to the repository."""
        path = norm_path(path)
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
        rows = self.con.execute("SELECT id FROM notes WHERE replaced_by IS NULL AND stale = 0 AND (path = ? OR path LIKE ? ESCAPE '\\')",
                                (path, like_escape(path) + '#%')).fetchall()
        ids = [r['id'] for r in rows]
        con = self.con
        con.execute('BEGIN IMMEDIATE')
        try:
            if ids:
                con.executemany('UPDATE notes SET stale = 1 WHERE id = ?', [(i,) for i in ids])
            con.execute('INSERT INTO events (at, root, kind, path, detail, session) VALUES (?,?,?,?,?,?)', (at, root, 'edit', path, 'stale=%d' % len(ids), session))
            con.execute('COMMIT')
        except BaseException:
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
        self.con.execute('DELETE FROM events WHERE id <= (SELECT COALESCE(MAX(id), 0) - ? FROM events)', (keep,))

    def recent_events(self, limit=20):
        return [dict(r) for r in self.con.execute('SELECT * FROM events ORDER BY id DESC LIMIT ?', (limit,))]

    def counts(self):
        row = self.con.execute('SELECT COUNT(*) AS live, COALESCE(SUM(stale), 0) AS stale FROM notes WHERE replaced_by IS NULL').fetchone()
        return {'notes': row['live'], 'stale': row['stale']}

    def recent_notes(self, limit=5):
        return [note_dict(r) for r in self.con.execute('SELECT * FROM notes WHERE replaced_by IS NULL ORDER BY updated_at DESC, id LIMIT ?', (limit,))]

    def stale_notes(self, limit=10):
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
            hay = (path + ' ' + body).lower()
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
            else:
                node = self.node(root, ref[5:])
                if node:
                    out.append({'type': node['kind'], 'path': node['path'], 'hits': hits, 'line': node.get('line')})
        return out

    # ---- export / import of meaning (export.py) ----

    def all_notes(self):
        return [note_dict(r) for r in self.con.execute('SELECT * FROM notes ORDER BY id')]

    def upsert_note(self, note):
        """Import one exported note: insert it, or replace an older copy (newer updated_at wins). Returns 'added' | 'updated' | 'kept'."""
        for key in ('id', 'path', 'text', 'kind', 'time_state', 'author', 'created_at', 'updated_at'):
            if key not in note:
                raise StoreError('exported note lacks ' + key)
        if not re.match(r'^n-[0-9a-f]{12}$', str(note['id'])):
            raise StoreError('bad note id ' + str(note['id']))
        path = norm_path(note['path'])
        if note['kind'] not in NOTE_KINDS or note['time_state'] not in TIME_STATES or contains_secret(str(note['text'])):
            raise StoreError('note %s has an unknown kind or time state, or looks like a secret' % note['id'])
        current = self.get_note(note['id'])
        if current and int(current['updated_at']) >= int(note['updated_at']):
            return 'kept'
        values = (path, note['text'], note['kind'], note['time_state'], note['author'], note.get('source'), note.get('anchor_blob'),
                  int(note['created_at']), int(note['updated_at']), note.get('replaced_by'), 1 if note.get('stale') else 0)
        con = self.con
        con.execute('BEGIN IMMEDIATE')
        try:
            if current:
                con.execute('UPDATE notes SET path=?, text=?, kind=?, time_state=?, author=?, source=?, anchor_blob=?, created_at=?, '
                            'updated_at=?, replaced_by=?, stale=? WHERE id = ?', values + (note['id'],))
            else:
                con.execute('INSERT INTO notes (path, text, kind, time_state, author, source, anchor_blob, created_at, updated_at, replaced_by, stale, id) '
                            'VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', values + (note['id'],))
            con.execute('DELETE FROM search WHERE ref = ?', ('note:' + note['id'],))
            if not note.get('replaced_by'):
                con.execute('INSERT INTO search (ref, root, path, body) VALUES (?,?,?,?)', ('note:' + note['id'], '', path, note['text']))
            con.execute('COMMIT')
        except BaseException:
            con.execute('ROLLBACK')
            raise
        return 'updated' if current else 'added'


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
