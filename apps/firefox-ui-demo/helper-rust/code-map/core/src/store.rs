//! The map file (design §12.0: SQLite is the source of truth). Same schema as the Python v0
//! (plugins/code-map/code_map/store.py) so both can open one map while the port is under way.

use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

pub const SCHEMA_VERSION: i64 = 1;
/// The symbol extractor that wrote the nodes; a map scanned by another extractor re-reads every file once.
pub const EXTRACTOR: &str = "tree-sitter-1";

const SCHEMA: &str = "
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
";

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub fn file_of(path: &str) -> &str {
    path.split('#').next().unwrap_or(path)
}

#[derive(Debug, Clone, PartialEq)]
pub struct NodeRow {
    pub path: String,
    pub kind: String,
    pub name: String,
    pub parent: String,
    pub blob: Option<String>,
    pub lang: Option<String>,
    pub size: Option<i64>,
    pub line: Option<i64>,
    pub end_line: Option<i64>,
    pub tracked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Edge {
    pub src: String,
    pub dst: String,
    pub kind: String,
}

#[derive(Debug, Default)]
pub struct Applied {
    pub files: i64,
    pub symbols: i64,
    pub newly_stale: i64,
    pub written: usize,
}

#[derive(Debug, Clone)]
pub struct RootInfo {
    pub head: Option<String>,
    pub branch: Option<String>,
    pub scanned_at: i64,
    pub files: i64,
    pub symbols: i64,
}

pub struct Previous {
    pub blobs: HashMap<String, Option<String>>,
    pub symbols: HashMap<String, Vec<NodeRow>>,
    pub edges: HashMap<String, Vec<Edge>>,
}

pub struct Store {
    pub con: Connection,
}

fn row_to_node(r: &rusqlite::Row) -> rusqlite::Result<NodeRow> {
    Ok(NodeRow {
        path: r.get("path")?,
        kind: r.get("kind")?,
        name: r.get("name")?,
        parent: r.get("parent")?,
        blob: r.get("blob")?,
        lang: r.get("lang")?,
        size: r.get("size")?,
        line: r.get("line")?,
        end_line: r.get("end_line")?,
        tracked: r.get::<_, i64>("tracked")? != 0,
    })
}

pub(crate) fn reject_symlink_sqlite_files(path: &std::path::Path) -> Result<(), String> {
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            return Err(format!("refusing to open symlink or non-regular database file: {}", path.display()));
        }
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut s = path.as_os_str().to_os_string();
        s.push(suffix);
        let sidecar = std::path::PathBuf::from(s);
        if let Ok(meta) = std::fs::symlink_metadata(&sidecar) {
            if meta.file_type().is_symlink() || !meta.file_type().is_file() {
                return Err(format!("refusing to open symlink or non-regular sqlite sidecar: {}", sidecar.display()));
            }
        }
    }
    Ok(())
}

impl Store {
    pub fn open(path: &str) -> Result<Store, String> {
        if path != ":memory:" {
            let db_path = std::path::Path::new(path);
            reject_symlink_sqlite_files(db_path)?;
            if let Some(folder) = db_path.parent().filter(|f| !f.as_os_str().is_empty()) {
                // Walk up to the nearest existing ancestor before create_dir_all so a symlinked
                // parent (e.g. `symdir/nonexistent_sub/map.sqlite`) cannot redirect DB creation.
                let mut probe = Some(folder);
                while let Some(dir) = probe.filter(|p| !p.as_os_str().is_empty()) {
                    match std::fs::symlink_metadata(dir) {
                        Ok(meta) => {
                            if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
                                return Err(format!("refusing to use symlink or non-directory database folder: {}", dir.display()));
                            }
                            break;
                        }
                        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                            probe = dir.parent();
                        }
                        Err(err) => return Err(format!("cannot inspect database folder {}: {err}", dir.display())),
                    }
                }
                std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
            }
        }
        let con = Connection::open(path).map_err(|e| e.to_string())?;
        con.busy_timeout(std::time::Duration::from_millis(5000)).map_err(|e| e.to_string())?;
        let retry_locked = |mut op: Box<dyn FnMut() -> rusqlite::Result<()>>| -> Result<(), String> {
            let mut pause_ms = 10u64;
            for attempt in 0..20 {
                match op() {
                    Ok(()) => return Ok(()),
                    Err(err) if attempt < 19 && (err.to_string().contains("database is locked") || err.to_string().contains("database is busy")) => {
                        std::thread::sleep(std::time::Duration::from_millis(pause_ms));
                        pause_ms = (pause_ms + 10).min(100);
                    }
                    Err(err) => return Err(err.to_string()),
                }
            }
            unreachable!()
        };
        retry_locked(Box::new(|| con.pragma_update(None, "journal_mode", "WAL")))?;
        retry_locked(Box::new(|| con.execute_batch(SCHEMA)))?;
        let has = |table: &str, column: &str| -> bool {
            con.prepare(&format!("PRAGMA table_info({table})"))
                .and_then(|mut s| s.query_map([], |r| r.get::<_, String>(1)).map(|rows| rows.flatten().any(|c| c == column)))
                .unwrap_or(false)
        };
        let add_column_idempotent = |sql: &str| -> Result<(), String> {
            match con.execute(sql, []) {
                Ok(_) => Ok(()),
                Err(err) if err.to_string().contains("duplicate column name") => Ok(()),
                Err(err) => Err(err.to_string()),
            }
        };
        if !has("events", "session") {
            add_column_idempotent("ALTER TABLE events ADD COLUMN session TEXT")?;
        }
        if !has("nodes", "end_line") {
            add_column_idempotent("ALTER TABLE nodes ADD COLUMN end_line INTEGER")?;
        }
        con.execute("CREATE INDEX IF NOT EXISTS events_session ON events (session, kind)", []).map_err(|e| e.to_string())?;
        let version: Option<String> = con
            .query_row("SELECT value FROM meta WHERE key = 'schema_version'", [], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        match version {
            None => {
                con.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', ?1)", [SCHEMA_VERSION.to_string()]).map_err(|e| e.to_string())?;
            }
            Some(v) => match v.parse::<i64>() {
                Ok(num) if num > SCHEMA_VERSION => {
                    return Err(format!("this map was written by a newer code-map (schema {v})"));
                }
                Ok(_) => {}
                Err(_) => return Err("corrupt schema_version in map database".into()),
            },
        }
        Ok(Store { con })
    }

    /// Open an existing map database strictly read-only without creating files or mutating PRAGMAs.
    pub fn open_readonly(path: &str) -> Result<Store, String> {
        let db_path = std::path::Path::new(path);
        reject_symlink_sqlite_files(db_path)?;
        if let Some(folder) = db_path.parent().filter(|f| !f.as_os_str().is_empty()) {
            let meta = std::fs::symlink_metadata(folder)
                .map_err(|err| format!("cannot inspect database folder {}: {err}", folder.display()))?;
            if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
                return Err(format!("refusing to use symlink or non-directory database folder: {}", folder.display()));
            }
        }
        let meta = std::fs::symlink_metadata(db_path)
            .map_err(|err| format!("cannot inspect database file {}: {err}", db_path.display()))?;
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            return Err(format!("refusing to open symlink or non-regular database file: {}", db_path.display()));
        }
        let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let con = Connection::open_with_flags(path, flags).map_err(|e| e.to_string())?;
        con.busy_timeout(std::time::Duration::from_millis(5000)).map_err(|e| e.to_string())?;
        let version: Option<String> = con
            .query_row("SELECT value FROM meta WHERE key = 'schema_version'", [], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(v) = version {
            match v.parse::<i64>() {
                Ok(num) if num > SCHEMA_VERSION => {
                    return Err(format!("this map was written by a newer code-map (schema {v})"));
                }
                Ok(_) => {}
                Err(_) => return Err("corrupt schema_version in map database".into()),
            }
        }
        Ok(Store { con })
    }

    pub fn meta(&self, key: &str) -> Option<String> {
        self.con.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0)).optional().ok().flatten()
    }

    pub fn set_meta(&self, key: &str, value: &str) -> rusqlite::Result<usize> {
        self.con.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
    }

    pub fn root_info(&self, root: &str) -> Option<RootInfo> {
        self.con
            .query_row("SELECT head, branch, scanned_at, files, symbols FROM roots WHERE root = ?1", [root], |r| {
                Ok(RootInfo { head: r.get(0)?, branch: r.get(1)?, scanned_at: r.get(2)?, files: r.get(3)?, symbols: r.get(4)? })
            })
            .optional()
            .ok()
            .flatten()
    }

    pub fn node(&self, root: &str, path: &str) -> Option<NodeRow> {
        self.con.query_row("SELECT * FROM nodes WHERE root = ?1 AND path = ?2", [root, path], row_to_node).optional().ok().flatten()
    }

    pub fn previous_structure(&self, root: &str) -> Result<Previous, String> {
        let mut blobs = HashMap::new();
        let mut symbols: HashMap<String, Vec<NodeRow>> = HashMap::new();
        let mut stmt = self.con.prepare("SELECT * FROM nodes WHERE root = ?1 AND kind IN ('file', 'symbol')").map_err(|e| e.to_string())?;
        for node in stmt.query_map([root], row_to_node).map_err(|e| e.to_string())?.flatten() {
            if node.kind == "file" {
                blobs.insert(node.path.clone(), node.blob.clone());
            } else {
                symbols.entry(file_of(&node.path).to_string()).or_default().push(node);
            }
        }
        let mut edges: HashMap<String, Vec<Edge>> = HashMap::new();
        let mut stmt = self.con.prepare("SELECT src, dst, kind FROM edges WHERE root = ?1").map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([root], |r| Ok(Edge { src: r.get(0)?, dst: r.get(1)?, kind: r.get(2)? }))
            .map_err(|e| e.to_string())?;
        for edge in rows.flatten() {
            edges.entry(edge.src.clone()).or_default().push(edge);
        }
        Ok(Previous { blobs, symbols, edges })
    }

    /// Bring one checkout's structure up to a new scan, writing only the rows that differ (rewriting every row grew the
    /// map by 4-6 MB per rescan because FTS5 keeps delete markers until it merges). `reanchor` lists files whose content
    /// did not change while the symbol extractor did: their symbol notes take the new fingerprints without going stale.
    pub fn replace_structure(
        &mut self,
        root: &str,
        head: Option<&str>,
        branch: Option<&str>,
        nodes: &[NodeRow],
        edges: &[Edge],
        reanchor: &HashSet<String>,
    ) -> Result<Applied, String> {
        let at = now_ms();
        let after: HashMap<&str, &NodeRow> = nodes.iter().map(|n| (n.path.as_str(), n)).collect();
        let new_edges: HashSet<Edge> = edges.iter().cloned().collect();
        let files = nodes.iter().filter(|n| n.kind == "file").count() as i64;
        let symbols = nodes.iter().filter(|n| n.kind == "symbol").count() as i64;
        let tx = self.con.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
        let mut before: HashMap<String, NodeRow> = HashMap::new();
        {
            let mut stmt = tx.prepare("SELECT * FROM nodes WHERE root = ?1").map_err(|e| e.to_string())?;
            for node in stmt.query_map([root], row_to_node).map_err(|e| e.to_string())?.flatten() {
                before.insert(node.path.clone(), node);
            }
        }
        let gone: Vec<&String> = before.keys().filter(|p| after.get(p.as_str()).map(|n| *n != &before[*p]).unwrap_or(true)).collect();
        let fresh: Vec<&NodeRow> = nodes.iter().filter(|n| before.get(&n.path).map(|b| b != *n).unwrap_or(true)).collect();
        let old_edges: HashSet<Edge> = {
            let mut stmt = tx.prepare("SELECT src, dst, kind FROM edges WHERE root = ?1").map_err(|e| e.to_string())?;
            let rows = stmt.query_map([root], |r| Ok(Edge { src: r.get(0)?, dst: r.get(1)?, kind: r.get(2)? })).map_err(|e| e.to_string())?;
            rows.flatten().collect()
        };
        let mut written = 0;
        {
            let mut del_node = tx.prepare("DELETE FROM nodes WHERE root = ?1 AND path = ?2").map_err(|e| e.to_string())?;
            let mut del_search = tx.prepare("DELETE FROM search WHERE root = ?1 AND ref = ?2").map_err(|e| e.to_string())?;
            for path in &gone {
                del_node.execute(params![root, path]).map_err(|e| e.to_string())?;
                del_search.execute(params![root, format!("node:{path}")]).map_err(|e| e.to_string())?;
                written += 1;
            }
            let mut ins = tx
                .prepare("INSERT INTO nodes (root, path, kind, name, parent, blob, lang, size, line, end_line, tracked) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)")
                .map_err(|e| e.to_string())?;
            let mut ins_search = tx.prepare("INSERT INTO search (ref, root, path, body) VALUES (?1,?2,?3,?4)").map_err(|e| e.to_string())?;
            for n in &fresh {
                ins.execute(params![root, n.path, n.kind, n.name, n.parent, n.blob, n.lang, n.size, n.line, n.end_line, n.tracked as i64])
                    .map_err(|e| e.to_string())?;
                // A symbol is indexed by its name only: its file row carries the path.
                let indexed_path = if n.kind == "symbol" { String::new() } else { crate::notes::compose_hangul(&n.path) };
                let indexed_name = crate::notes::compose_hangul(&n.name);
                ins_search.execute(params![format!("node:{}", n.path), root, indexed_path, indexed_name]).map_err(|e| e.to_string())?;
                written += 1;
            }
            let mut del_edge = tx.prepare("DELETE FROM edges WHERE root = ?1 AND src = ?2 AND dst = ?3 AND kind = ?4").map_err(|e| e.to_string())?;
            for e in old_edges.difference(&new_edges) {
                del_edge.execute(params![root, e.src, e.dst, e.kind]).map_err(|e| e.to_string())?;
                written += 1;
            }
            let mut ins_edge = tx.prepare("INSERT OR IGNORE INTO edges (root, src, dst, kind) VALUES (?1,?2,?3,?4)").map_err(|e| e.to_string())?;
            for e in new_edges.difference(&old_edges) {
                ins_edge.execute(params![root, e.src, e.dst, e.kind]).map_err(|e| e.to_string())?;
                written += 1;
            }
            tx.execute(
                "INSERT INTO roots (root, head, branch, scanned_at, files, symbols) VALUES (?1,?2,?3,?4,?5,?6) \
                 ON CONFLICT(root) DO UPDATE SET head = excluded.head, branch = excluded.branch, scanned_at = excluded.scanned_at, \
                 files = excluded.files, symbols = excluded.symbols",
                params![root, head, branch, at, files, symbols],
            )
            .map_err(|e| e.to_string())?;
        }
        if !reanchor.is_empty() {
            let current: HashMap<&str, &NodeRow> = nodes.iter().filter(|n| n.kind == "symbol").map(|n| (n.path.as_str(), n)).collect();
            let mut stmt = tx.prepare("SELECT id, path FROM notes WHERE replaced_by IS NULL AND stale = 0 AND path LIKE '%#%'").map_err(|e| e.to_string())?;
            let notes: Vec<(String, String)> = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?.flatten().collect();
            drop(stmt);
            for (id, path) in notes {
                if reanchor.contains(file_of(&path)) {
                    if let Some(node) = current.get(path.as_str()) {
                        tx.execute("UPDATE notes SET anchor_blob = ?1 WHERE id = ?2", params![node.blob, id]).map_err(|e| e.to_string())?;
                    }
                }
            }
        }
        let newly_stale = restale(&tx, root, nodes)?;
        tx.execute(
            "INSERT INTO events (at, root, kind, path, detail) VALUES (?1, ?2, 'scan', NULL, ?3)",
            params![at, root, format!("files={files} symbols={symbols} stale={newly_stale} written={written}")],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Applied { files, symbols, newly_stale, written })
    }

    pub fn counts(&self) -> (i64, i64) {
        self.con
            .query_row("SELECT COUNT(*), COALESCE(SUM(stale), 0) FROM notes WHERE replaced_by IS NULL", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap_or((0, 0))
    }
}

/// Notes whose own lines changed since they were written become stale: a symbol note against the symbol's fingerprint,
/// a file note against the file's blob; a symbol that is gone makes its notes stale.
fn restale(tx: &rusqlite::Transaction, root: &str, nodes: &[NodeRow]) -> Result<i64, String> {
    let blobs: HashMap<&str, Option<&str>> = nodes.iter().filter(|n| n.kind != "folder").map(|n| (n.path.as_str(), n.blob.as_deref())).collect();
    let files: HashSet<&str> = nodes.iter().filter(|n| n.kind == "file").map(|n| n.path.as_str()).collect();
    let mut stmt = tx.prepare("SELECT id, path, anchor_blob, stale FROM notes WHERE replaced_by IS NULL").map_err(|e| e.to_string())?;
    let notes: Vec<(String, String, Option<String>, i64)> =
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).map_err(|e| e.to_string())?.flatten().collect();
    drop(stmt);
    let _ = root;
    let mut newly = 0;
    for (id, path, anchor, stale) in notes {
        let current: Option<String> = if path.contains('#') {
            if !files.contains(file_of(&path)) {
                continue;
            }
            Some(blobs.get(path.as_str()).and_then(|b| b.map(str::to_string)).unwrap_or_else(|| "gone".into()))
        } else if files.contains(path.as_str()) {
            blobs.get(path.as_str()).and_then(|b| b.map(str::to_string))
        } else {
            None
        };
        let Some(current) = current else { continue };
        if current == "gone" {
            if stale == 0 {
                tx.execute("UPDATE notes SET stale = 1 WHERE id = ?1", [&id]).map_err(|e| e.to_string())?;
                newly += 1;
            }
            continue;
        }
        match anchor {
            None => {
                tx.execute("UPDATE notes SET anchor_blob = ?1 WHERE id = ?2", params![current, id]).map_err(|e| e.to_string())?;
            }
            Some(a) if a != current && stale == 0 => {
                tx.execute("UPDATE notes SET stale = 1 WHERE id = ?1", [&id]).map_err(|e| e.to_string())?;
                newly += 1;
            }
            _ => {}
        }
    }
    Ok(newly)
}
