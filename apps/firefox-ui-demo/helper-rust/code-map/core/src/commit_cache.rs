//! Commit-keyed local cache for immutable git tree metadata, symbols, line-span fingerprints, and move lookups
//! (design §10.2, §10.6 C0). Stored in memory or in a caller-specified cache directory (`<dir>/<repo>/<commit>.sqlite`),
//! never modifying `map.sqlite`, `ontology.sqlite`, exports, or the repository worktree.

use crate::anchor::{AnchorCheck, AnchorSelector, AnchorStatus, AnchorTarget, CodeAnchor, ResolvedAnchor};
use crate::scan::{basename, git, is_hex_oid, lang_of, parsed_lang, repo_id, symbols_in, MAX_PARSE_BYTES};
use crate::store::{reject_symlink_sqlite_files, Edge, EXTRACTOR};
use crate::symbols::span_hash;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

const CACHE_SCHEMA_VERSION: &str = "1";

const COMMIT_CACHE_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS cache_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS commit_files (
  path TEXT PRIMARY KEY,
  blob TEXT NOT NULL,
  mode TEXT NOT NULL,
  size INTEGER NOT NULL,
  lang TEXT,
  parseable INTEGER NOT NULL CHECK (parseable IN (0, 1)),
  inspected INTEGER NOT NULL DEFAULT 0 CHECK (inspected IN (0, 1)),
  is_binary INTEGER NOT NULL DEFAULT 0 CHECK (is_binary IN (0, 1)),
  line_count INTEGER
);
CREATE TABLE IF NOT EXISTS commit_symbols (
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  parent TEXT,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  symbol_hash TEXT NOT NULL,
  PRIMARY KEY (path, name)
);
CREATE INDEX IF NOT EXISTS commit_symbols_hash ON commit_symbols (symbol_hash);
CREATE TABLE IF NOT EXISTS commit_line_spans (
  path TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  span_hash TEXT NOT NULL,
  PRIMARY KEY (path, start_line, end_line)
);
";

const REFS_CACHE_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS cached_refs (
  rev TEXT PRIMARY KEY,
  commit_oid TEXT NOT NULL
);
";

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct CacheStats {
    pub hits: usize,
    pub misses: usize,
    pub invalidations: usize,
    pub refreshes: usize,
    pub git_tree_reads: usize,
    pub git_blob_reads: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CachedMoveResult {
    pub from_commit: String,
    pub to_commit: String,
    pub edges: Vec<Edge>,
    pub cache_hit: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RepoIdentity {
    canonical_root: String,
    repo_id: Option<String>,
    shallow: bool,
    bucket_key: String,
}

#[derive(Debug, Clone)]
struct CachedFile {
    path: String,
    blob: String,
    mode: String,
    size: usize,
    lang: Option<String>,
    parseable: bool,
    inspected: bool,
    is_binary: bool,
    line_count: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CachedSymbol {
    name: String,
    parent: Option<String>,
    start_line: usize,
    end_line: usize,
    symbol_hash: String,
}

#[derive(Debug, Clone)]
struct CommitSnapshot {
    repo_id: Option<String>,
    shallow: bool,
    commit: String,
    files: BTreeMap<String, CachedFile>,
    symbols: BTreeMap<String, Vec<CachedSymbol>>,
    line_spans: BTreeMap<(String, usize, usize), String>,
}

fn sha1_hex(bytes: &[u8]) -> String {
    let mut d = sha1_smol::Sha1::new();
    d.update(bytes);
    d.digest().to_string()
}

fn canonical(root: &str) -> String {
    std::fs::canonicalize(root).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| root.to_string())
}

fn safe_hex_component(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn open_sqlite(path: &Path) -> Result<Connection, String> {
    reject_symlink_sqlite_files(path)?;
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        if let Ok(meta) = std::fs::symlink_metadata(parent) {
            if meta.file_type().is_symlink() {
                return Err(format!("refusing to use symlinked cache directory: {}", parent.display()));
            }
        }
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let con = Connection::open(path).map_err(|e| e.to_string())?;
    con.busy_timeout(std::time::Duration::from_millis(5000)).map_err(|e| e.to_string())?;
    Ok(con)
}

fn remove_sqlite_files(path: &Path) {
    let _ = std::fs::remove_file(path);
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut s = path.as_os_str().to_os_string();
        s.push(suffix);
        let _ = std::fs::remove_file(PathBuf::from(s));
    }
}

fn resolve_commit_oid(root: &str, rev: &str) -> Result<String, String> {
    if rev.is_empty() || rev.contains('\0') {
        return Err("invalid commit revision".into());
    }
    let out = git(root, &["rev-parse", "--verify", "--end-of-options", &format!("{rev}^{{commit}}")], None)?;
    let oid = std::str::from_utf8(&out).map_err(|e| e.to_string())?.trim().to_string();
    if !is_hex_oid(&oid) {
        return Err(format!("invalid commit oid for rev {rev}"));
    }
    Ok(oid)
}

fn parse_blob_bytes(data: &[u8], file: &CachedFile) -> (bool, Option<usize>, Vec<CachedSymbol>) {
    if data[..data.len().min(8192)].contains(&0) {
        return (true, None, vec![]);
    }
    let text = String::from_utf8_lossy(data);
    let line_count = text.lines().count();
    let syms = if file.parseable {
        if let Some(lang) = file.lang.as_deref() {
            symbols_in(&text, lang, &file.path)
                .into_iter()
                .map(|s| CachedSymbol {
                    name: s.name,
                    parent: s.parent,
                    start_line: s.line,
                    end_line: s.end,
                    symbol_hash: s.hash,
                })
                .collect()
        } else {
            vec![]
        }
    } else {
        vec![]
    };
    (false, Some(line_count), syms)
}

pub struct CommitCache {
    cache_dir: Option<PathBuf>,
    stats: CacheStats,
    identities: HashMap<String, RepoIdentity>,
    /// (canonical_root, rev_spec) -> last resolved commit_oid
    refs: HashMap<(String, String), String>,
    /// (bucket_key, commit_oid) -> CommitSnapshot
    snapshots: HashMap<(String, String), CommitSnapshot>,
}

impl CommitCache {
    pub fn in_memory() -> Self {
        Self {
            cache_dir: None,
            stats: CacheStats::default(),
            identities: HashMap::new(),
            refs: HashMap::new(),
            snapshots: HashMap::new(),
        }
    }

    pub fn open(cache_dir: impl AsRef<Path>) -> Result<Self, String> {
        let dir = cache_dir.as_ref().to_path_buf();
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(Self {
            cache_dir: Some(dir),
            stats: CacheStats::default(),
            identities: HashMap::new(),
            refs: HashMap::new(),
            snapshots: HashMap::new(),
        })
    }

    pub fn stats(&self) -> &CacheStats {
        &self.stats
    }

    fn identity_of(&mut self, root: &str) -> Result<RepoIdentity, String> {
        let canon = canonical(root);
        if let Some(cached) = self.identities.get(&canon) {
            if !cached.shallow && cached.repo_id.is_some() {
                return Ok(cached.clone());
            }
        }
        let rid = repo_id(&canon)?;
        let bucket_key = match (&rid.id, rid.shallow) {
            (Some(id), false) if safe_hex_component(id) => id.clone(),
            _ => format!("shallow-{}", sha1_hex(canon.as_bytes())),
        };
        let identity = RepoIdentity { canonical_root: canon.clone(), repo_id: rid.id, shallow: rid.shallow, bucket_key };
        self.identities.insert(canon, identity.clone());
        Ok(identity)
    }

    fn repo_cache_dir(&self, identity: &RepoIdentity) -> Option<PathBuf> {
        self.cache_dir.as_ref().map(|d| d.join(&identity.bucket_key))
    }

    fn commit_file_path(&self, identity: &RepoIdentity, commit_oid: &str) -> Option<PathBuf> {
        if !safe_hex_component(commit_oid) {
            return None;
        }
        self.repo_cache_dir(identity).map(|d| d.join(format!("{commit_oid}.sqlite")))
    }

    fn refs_file_path(&self, identity: &RepoIdentity) -> Option<PathBuf> {
        self.repo_cache_dir(identity).map(|d| d.join("refs.sqlite"))
    }

    pub fn commit_db_path(&self, root: &str, commit: &str) -> Result<Option<PathBuf>, String> {
        let Some(ref dir) = self.cache_dir else { return Ok(None) };
        let canon = canonical(root);
        let commit_oid = resolve_commit_oid(&canon, commit)?;
        let rid = repo_id(&canon)?;
        let bucket_key = match (&rid.id, rid.shallow) {
            (Some(id), false) if safe_hex_component(id) => id.clone(),
            _ => format!("shallow-{}", sha1_hex(canon.as_bytes())),
        };
        Ok(Some(dir.join(bucket_key).join(format!("{commit_oid}.sqlite"))))
    }

    fn read_persisted_ref(&self, identity: &RepoIdentity, rev: &str) -> Option<String> {
        let path = self.refs_file_path(identity)?;
        if !path.exists() {
            return None;
        }
        let con = open_sqlite(&path).ok()?;
        con.query_row("SELECT commit_oid FROM cached_refs WHERE rev = ?1", [rev], |r| r.get::<_, String>(0))
            .optional()
            .ok()
            .flatten()
    }

    fn write_persisted_ref(&self, identity: &RepoIdentity, rev: &str, commit_oid: &str) -> Result<(), String> {
        let Some(path) = self.refs_file_path(identity) else { return Ok(()) };
        reject_symlink_sqlite_files(&path)?;
        let mut con = match open_sqlite(&path) {
            Ok(c) => c,
            Err(_) => {
                remove_sqlite_files(&path);
                open_sqlite(&path)?
            }
        };
        if con.execute_batch(REFS_CACHE_SCHEMA).is_err() {
            drop(con);
            remove_sqlite_files(&path);
            con = open_sqlite(&path)?;
            con.execute_batch(REFS_CACHE_SCHEMA).map_err(|e| e.to_string())?;
        }
        let tx = con.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO cached_refs (rev, commit_oid) VALUES (?1, ?2) ON CONFLICT(rev) DO UPDATE SET commit_oid = excluded.commit_oid",
            params![rev, commit_oid],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    fn resolve_rev_and_track(&mut self, identity: &RepoIdentity, rev: &str) -> Result<(String, Option<String>), String> {
        let commit_oid = resolve_commit_oid(&identity.canonical_root, rev)?;
        let ref_key = (identity.canonical_root.clone(), rev.to_string());
        let prev = self.refs.get(&ref_key).cloned().or_else(|| self.read_persisted_ref(identity, rev));
        let invalidated = match prev {
            Some(old) if old != commit_oid => {
                self.stats.invalidations += 1;
                Some(old)
            }
            _ => None,
        };
        if invalidated.is_some() || !self.refs.contains_key(&ref_key) {
            self.refs.insert(ref_key, commit_oid.clone());
            self.write_persisted_ref(identity, rev, &commit_oid)?;
        }
        Ok((commit_oid, invalidated))
    }

    fn try_load_snapshot_from_disk(&mut self, identity: &RepoIdentity, commit_oid: &str) -> Result<Option<CommitSnapshot>, String> {
        let Some(path) = self.commit_file_path(identity, commit_oid) else { return Ok(None) };
        reject_symlink_sqlite_files(&path)?;
        if !path.exists() {
            return Ok(None);
        }
        match load_snapshot_sqlite(&path, identity, commit_oid) {
            Ok(Some(snap)) => Ok(Some(snap)),
            Ok(None) | Err(_) => {
                remove_sqlite_files(&path);
                self.stats.invalidations += 1;
                Ok(None)
            }
        }
    }

    fn persist_snapshot_tree(&self, identity: &RepoIdentity, snap: &CommitSnapshot) -> Result<(), String> {
        let Some(path) = self.commit_file_path(identity, &snap.commit) else { return Ok(()) };
        reject_symlink_sqlite_files(&path)?;
        remove_sqlite_files(&path);
        let mut con = open_sqlite(&path)?;
        con.execute_batch(COMMIT_CACHE_SCHEMA).map_err(|e| e.to_string())?;
        let tx = con.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
        {
            let mut ins_file = tx
                .prepare(
                    "INSERT INTO commit_files (path, blob, mode, size, lang, parseable, inspected, is_binary, line_count) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                )
                .map_err(|e| e.to_string())?;
            for f in snap.files.values() {
                ins_file
                    .execute(params![
                        f.path,
                        f.blob,
                        f.mode,
                        f.size as i64,
                        f.lang.as_deref(),
                        f.parseable as i64,
                        f.inspected as i64,
                        f.is_binary as i64,
                        f.line_count.map(|n| n as i64),
                    ])
                    .map_err(|e| e.to_string())?;
            }
            let mut ins_meta = tx.prepare("INSERT INTO cache_meta (key, value) VALUES (?1, ?2)").map_err(|e| e.to_string())?;
            for (k, v) in [
                ("schema_version", CACHE_SCHEMA_VERSION),
                ("symbol_extractor", EXTRACTOR),
                ("commit", snap.commit.as_str()),
                ("repo_id", snap.repo_id.as_deref().unwrap_or("")),
                ("shallow", if snap.shallow { "1" } else { "0" }),
                ("tree_complete", "1"),
            ] {
                ins_meta.execute(params![k, v]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    fn persist_inspected_files(&self, identity: &RepoIdentity, commit_oid: &str, updates: &[(&CachedFile, &[CachedSymbol])]) -> Result<(), String> {
        if updates.is_empty() {
            return Ok(());
        }
        let Some(path) = self.commit_file_path(identity, commit_oid) else { return Ok(()) };
        if !path.exists() {
            return Ok(());
        }
        let mut con = open_sqlite(&path)?;
        let tx = con.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
        {
            let mut upd_file = tx
                .prepare("UPDATE commit_files SET inspected = 1, is_binary = ?1, line_count = ?2 WHERE path = ?3")
                .map_err(|e| e.to_string())?;
            let mut del_syms = tx.prepare("DELETE FROM commit_symbols WHERE path = ?1").map_err(|e| e.to_string())?;
            let mut ins_sym = tx
                .prepare(
                    "INSERT INTO commit_symbols (path, name, parent, start_line, end_line, symbol_hash) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )
                .map_err(|e| e.to_string())?;
            for (file, syms) in updates {
                upd_file
                    .execute(params![file.is_binary as i64, file.line_count.map(|n| n as i64), file.path])
                    .map_err(|e| e.to_string())?;
                del_syms.execute([&file.path]).map_err(|e| e.to_string())?;
                for s in *syms {
                    ins_sym
                        .execute(params![file.path, s.name, s.parent, s.start_line as i64, s.end_line as i64, s.symbol_hash])
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    fn persist_line_span(&self, identity: &RepoIdentity, commit_oid: &str, path: &str, start_line: usize, end_line: usize, hash: &str) -> Result<(), String> {
        let Some(db_path) = self.commit_file_path(identity, commit_oid) else { return Ok(()) };
        if !db_path.exists() {
            return Ok(());
        }
        let mut con = open_sqlite(&db_path)?;
        let tx = con.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR REPLACE INTO commit_line_spans (path, start_line, end_line, span_hash) VALUES (?1, ?2, ?3, ?4)",
            params![path, start_line as i64, end_line as i64, hash],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    /// Ensure the commit's file tree snapshot is loaded. Returns true if satisfied from cache (memory or disk).
    fn ensure_snapshot(&mut self, identity: &RepoIdentity, commit_oid: &str) -> Result<bool, String> {
        let key = (identity.bucket_key.clone(), commit_oid.to_string());
        if self.snapshots.contains_key(&key) {
            return Ok(true);
        }
        if let Some(snap) = self.try_load_snapshot_from_disk(identity, commit_oid)? {
            self.snapshots.insert(key, snap);
            return Ok(true);
        }
        let data = git(&identity.canonical_root, &["ls-tree", "-rzl", "--full-tree", commit_oid], None)?;
        self.stats.git_tree_reads += 1;
        self.stats.refreshes += 1;
        let mut files = BTreeMap::new();
        for row in data.split(|&b| b == 0).filter(|s| !s.is_empty()) {
            let (meta, path) = std::str::from_utf8(row)
                .map_err(|e| e.to_string())?
                .split_once('\t')
                .ok_or("invalid ls-tree row")?;
            let mut cols = meta.split_whitespace();
            let mode = cols.next().ok_or("missing mode")?;
            if cols.next() != Some("blob") {
                continue;
            }
            let blob = cols.next().ok_or("missing blob id")?;
            if !is_hex_oid(blob) {
                return Err("invalid blob id".into());
            }
            let size: usize = cols.next().ok_or("missing blob size")?.parse().map_err(|_| "invalid blob size")?;
            let lang = lang_of(path);
            let parseable = lang.map(parsed_lang).unwrap_or(false) && size as u64 <= MAX_PARSE_BYTES && mode != "120000";
            files.insert(
                path.to_string(),
                CachedFile {
                    path: path.to_string(),
                    blob: blob.to_string(),
                    mode: mode.to_string(),
                    size,
                    lang: lang.map(str::to_string),
                    parseable,
                    inspected: false,
                    is_binary: false,
                    line_count: None,
                },
            );
        }
        let snap = CommitSnapshot {
            repo_id: identity.repo_id.clone(),
            shallow: identity.shallow,
            commit: commit_oid.to_string(),
            files,
            symbols: BTreeMap::new(),
            line_spans: BTreeMap::new(),
        };
        self.persist_snapshot_tree(identity, &snap)?;
        self.snapshots.insert(key, snap);
        Ok(false)
    }

    /// Ensure a single file's binary/line_count/symbols are populated. Returns true if already cached.
    fn ensure_file_inspected(&mut self, identity: &RepoIdentity, commit_oid: &str, path: &str) -> Result<bool, String> {
        let key = (identity.bucket_key.clone(), commit_oid.to_string());
        let file = {
            let Some(snap) = self.snapshots.get(&key) else {
                return Err("snapshot missing".into());
            };
            let Some(f) = snap.files.get(path) else {
                return Ok(true);
            };
            if f.inspected {
                return Ok(true);
            }
            f.clone()
        };
        let (is_binary, line_count, syms) = if file.mode == "120000" || file.size as u64 > MAX_PARSE_BYTES {
            (false, None, vec![])
        } else {
            if !is_hex_oid(&file.blob) {
                return Err("invalid cached blob oid".into());
            }
            let data = git(&identity.canonical_root, &["cat-file", "blob", &file.blob], None)?;
            self.stats.git_blob_reads += 1;
            parse_blob_bytes(&data, &file)
        };
        let mut updated_file = file;
        updated_file.inspected = true;
        updated_file.is_binary = is_binary;
        updated_file.line_count = line_count;
        self.persist_inspected_files(identity, commit_oid, &[(&updated_file, &syms)])?;
        if let Some(snap) = self.snapshots.get_mut(&key) {
            if let Some(entry) = snap.files.get_mut(path) {
                *entry = updated_file;
            }
            if syms.is_empty() {
                snap.symbols.remove(path);
            } else {
                snap.symbols.insert(path.to_string(), syms);
            }
        }
        Ok(false)
    }

    /// Ensure a line range's span_hash is computed and cached. Returns `(Option<span_hash>, was_cached)`.
    fn ensure_line_span(
        &mut self,
        identity: &RepoIdentity,
        commit_oid: &str,
        path: &str,
        start_line: usize,
        end_line: usize,
    ) -> Result<(Option<String>, bool), String> {
        if start_line == 0 || end_line < start_line {
            return Err(format!("invalid 1-based line range: {start_line}..={end_line}"));
        }
        let key = (identity.bucket_key.clone(), commit_oid.to_string());
        let file = {
            let Some(snap) = self.snapshots.get(&key) else {
                return Err("snapshot missing".into());
            };
            if let Some(cached_hash) = snap.line_spans.get(&(path.to_string(), start_line, end_line)) {
                return Ok((Some(cached_hash.clone()), true));
            }
            let Some(f) = snap.files.get(path) else {
                return Ok((None, true));
            };
            if f.inspected {
                if f.is_binary || f.line_count.map(|n| end_line > n).unwrap_or(true) {
                    return Ok((None, true));
                }
            }
            f.clone()
        };
        if file.mode == "120000" || file.size as u64 > MAX_PARSE_BYTES {
            if !file.inspected {
                let _ = self.ensure_file_inspected(identity, commit_oid, path)?;
            }
            return Ok((None, false));
        }
        if !is_hex_oid(&file.blob) {
            return Err("invalid cached blob oid".into());
        }
        let data = git(&identity.canonical_root, &["cat-file", "blob", &file.blob], None)?;
        self.stats.git_blob_reads += 1;
        let (is_binary, line_count, syms) = parse_blob_bytes(&data, &file);
        let mut updated_file = file.clone();
        updated_file.inspected = true;
        updated_file.is_binary = is_binary;
        updated_file.line_count = line_count;
        if !file.inspected {
            self.persist_inspected_files(identity, commit_oid, &[(&updated_file, &syms)])?;
            if let Some(snap) = self.snapshots.get_mut(&key) {
                if let Some(entry) = snap.files.get_mut(path) {
                    *entry = updated_file.clone();
                }
                if !syms.is_empty() {
                    snap.symbols.insert(path.to_string(), syms);
                }
            }
        }
        if is_binary || line_count.map(|n| end_line > n).unwrap_or(true) {
            return Ok((None, false));
        }
        let text = String::from_utf8_lossy(&data);
        let lines: Vec<&str> = text.lines().collect();
        let hash = span_hash(&lines, start_line - 1, end_line - 1, &[]);
        self.persist_line_span(identity, commit_oid, path, start_line, end_line, &hash)?;
        if let Some(snap) = self.snapshots.get_mut(&key) {
            snap.line_spans.insert((path.to_string(), start_line, end_line), hash.clone());
        }
        Ok((Some(hash), false))
    }

    /// Batch-hydrate all uninspected parseable files across one or more commits. Returns true if nothing needed reading.
    fn hydrate_parseable_commits(&mut self, identity: &RepoIdentity, commits: &[&str]) -> Result<bool, String> {
        type BlobKey = (String, String, bool); // (blob_oid, lang, is_tsx)
        let mut jobs: BTreeMap<BlobKey, (String, usize, String, bool, Vec<(String, String)>)> = BTreeMap::new();
        for &commit_oid in commits {
            let key = (identity.bucket_key.clone(), commit_oid.to_string());
            let Some(snap) = self.snapshots.get(&key) else { continue };
            for f in snap.files.values() {
                if !f.parseable || f.inspected {
                    continue;
                }
                let Some(ref lang) = f.lang else { continue };
                if !is_hex_oid(&f.blob) || f.size as u64 > MAX_PARSE_BYTES {
                    return Err("invalid cached file entry".into());
                }
                let is_tsx = f.path.to_ascii_lowercase().ends_with(".tsx");
                let bkey = (f.blob.clone(), lang.clone(), is_tsx);
                jobs.entry(bkey)
                    .or_insert_with(|| (f.blob.clone(), f.size, lang.clone(), is_tsx, Vec::new()))
                    .4
                    .push((commit_oid.to_string(), f.path.clone()));
            }
        }
        if jobs.is_empty() {
            return Ok(true);
        }
        // Per-commit updates accumulated across bounded cat-file batches
        let mut per_commit: BTreeMap<String, Vec<(String, bool, Option<usize>, Vec<CachedSymbol>)>> = BTreeMap::new();
        let mut iter = jobs.into_values().peekable();
        while iter.peek().is_some() {
            let mut batch = Vec::new();
            let mut input = String::new();
            let mut bytes = 0usize;
            while bytes < 4 * 1024 * 1024 && batch.len() < 512 {
                let Some(item) = iter.next() else { break };
                bytes += item.1;
                input.push_str(&item.0);
                input.push('\n');
                batch.push(item);
            }
            let output = git(&identity.canonical_root, &["cat-file", "--batch"], Some(input.into_bytes()))?;
            self.stats.git_blob_reads += batch.len();
            let mut rest = output.as_slice();
            for (blob, size, lang, is_tsx, targets) in batch {
                let end = rest.iter().position(|&b| b == b'\n').ok_or("incomplete blob header")?;
                if rest[..end] != *format!("{blob} blob {size}").as_bytes() {
                    return Err("unexpected blob header".into());
                }
                let body = &rest[end + 1..];
                if body.get(size) != Some(&b'\n') {
                    return Err("incomplete blob body".into());
                }
                let sample_path = if is_tsx { "_.tsx" } else { "_.src" };
                let dummy = CachedFile {
                    path: sample_path.into(),
                    blob,
                    mode: "100644".into(),
                    size,
                    lang: Some(lang),
                    parseable: true,
                    inspected: false,
                    is_binary: false,
                    line_count: None,
                };
                let (is_binary, line_count, syms) = parse_blob_bytes(&body[..size], &dummy);
                for (c_oid, path) in targets {
                    per_commit.entry(c_oid).or_default().push((path, is_binary, line_count, syms.clone()));
                }
                rest = &body[size + 1..];
            }
        }
        for (c_oid, items) in per_commit {
            let key = (identity.bucket_key.clone(), c_oid.clone());
            let mut updated_pairs: Vec<(CachedFile, Vec<CachedSymbol>)> = Vec::with_capacity(items.len());
            if let Some(snap) = self.snapshots.get_mut(&key) {
                for (path, is_binary, line_count, syms) in items {
                    if let Some(entry) = snap.files.get_mut(&path) {
                        entry.inspected = true;
                        entry.is_binary = is_binary;
                        entry.line_count = line_count;
                        updated_pairs.push((entry.clone(), syms.clone()));
                    }
                    if syms.is_empty() {
                        snap.symbols.remove(&path);
                    } else {
                        snap.symbols.insert(path, syms);
                    }
                }
            }
            let refs: Vec<(&CachedFile, &[CachedSymbol])> = updated_pairs.iter().map(|(f, s)| (f, s.as_slice())).collect();
            self.persist_inspected_files(identity, &c_oid, &refs)?;
        }
        Ok(false)
    }

    fn resolve_at_commit(
        &mut self,
        identity: &RepoIdentity,
        commit_oid: &str,
        selector: &AnchorSelector,
    ) -> Result<(Option<CodeAnchor>, bool), String> {
        let tree_cached = self.ensure_snapshot(identity, commit_oid)?;
        let key = (identity.bucket_key.clone(), commit_oid.to_string());
        let path = selector.path();
        let file_exists = self.snapshots.get(&key).map(|s| s.files.contains_key(path)).unwrap_or(false);
        if !file_exists {
            return Ok((None, tree_cached));
        }
        let (target_opt, detail_cached) = match selector {
            AnchorSelector::File { path } => {
                let file_cached = self.ensure_file_inspected(identity, commit_oid, path)?;
                let snap = &self.snapshots[&key];
                let f = &snap.files[path];
                (Some(AnchorTarget::Blob { size: f.size, line_count: f.line_count }), file_cached)
            }
            AnchorSelector::Symbol { path, symbol } => {
                let file_cached = self.ensure_file_inspected(identity, commit_oid, path)?;
                let snap = &self.snapshots[&key];
                let sym = snap.symbols.get(path).and_then(|v| v.iter().find(|s| s.name == *symbol));
                let target = sym.map(|s| AnchorTarget::Symbol {
                    name: s.name.clone(),
                    parent: s.parent.clone(),
                    start_line: s.start_line,
                    end_line: s.end_line,
                    symbol_hash: s.symbol_hash.clone(),
                });
                (target, file_cached)
            }
            AnchorSelector::Lines { path, start_line, end_line } => {
                let (hash_opt, span_cached) = self.ensure_line_span(identity, commit_oid, path, *start_line, *end_line)?;
                let target = hash_opt.map(|span_hash| AnchorTarget::Lines {
                    start_line: *start_line,
                    end_line: *end_line,
                    span_hash,
                });
                (target, span_cached)
            }
        };
        let snap = &self.snapshots[&key];
        let blob = snap.files[path].blob.clone();
        let anchor = target_opt.map(|target| CodeAnchor {
            repo_id: snap.repo_id.clone(),
            shallow: snap.shallow,
            commit: snap.commit.clone(),
            path: path.to_string(),
            blob,
            target,
        });
        Ok((anchor, tree_cached && detail_cached))
    }

    pub fn resolve_anchor(&mut self, root: &str, rev: &str, selector: &AnchorSelector) -> Result<ResolvedAnchor, String> {
        let identity = self.identity_of(root)?;
        let (commit_oid, invalidated_commit) = self.resolve_rev_and_track(&identity, rev)?;
        let (anchor, cached) = self.resolve_at_commit(&identity, &commit_oid, selector)?;
        let cache_hit = invalidated_commit.is_none() && cached;
        if cache_hit {
            self.stats.hits += 1;
        } else {
            self.stats.misses += 1;
        }
        let confirmable = !identity.shallow && identity.repo_id.is_some();
        Ok(ResolvedAnchor {
            commit: commit_oid,
            anchor,
            cache_hit,
            invalidated_commit,
            auto_confirmed: false,
            confirmable,
        })
    }

    fn anchor_moves_between(
        &mut self,
        identity: &RepoIdentity,
        from_oid: &str,
        to_oid: &str,
        source: &str,
    ) -> Result<(Vec<Edge>, bool), String> {
        let from_cached = self.ensure_snapshot(identity, from_oid)?;
        let to_cached = self.ensure_snapshot(identity, to_oid)?;
        let from_key = (identity.bucket_key.clone(), from_oid.to_string());
        let to_key = (identity.bucket_key.clone(), to_oid.to_string());

        let is_file = self.snapshots[&from_key].files.contains_key(source);
        if is_file {
            let old_snap = &self.snapshots[&from_key];
            let new_snap = &self.snapshots[&to_key];
            let src = &old_snap.files[source];
            if new_snap.files.get(source).map(|f| f.blob == src.blob).unwrap_or(false) {
                return Ok((vec![], from_cached && to_cached));
            }
            let old_count = old_snap.files.values().filter(|f| f.blob == src.blob).count();
            let mut hits = Vec::new();
            for f in new_snap.files.values() {
                let exact = f.blob == src.blob;
                if f.path != source && (exact || basename(&f.path) == basename(source)) {
                    hits.push((f.path.clone(), exact));
                }
            }
            let unique = old_count == 1 && hits.iter().filter(|(_, exact)| *exact).count() == 1;
            let edges = hits
                .into_iter()
                .map(|(dst, exact)| Edge {
                    src: source.into(),
                    dst,
                    kind: if exact && unique { "moved_to" } else { "moved_to_candidate" }.into(),
                })
                .collect();
            return Ok((edges, from_cached && to_cached));
        }

        let Some((path, name)) = source.rsplit_once('#') else {
            return Ok((vec![], from_cached && to_cached));
        };
        let src_parseable = self.snapshots[&from_key].files.get(path).map(|f| (f.blob.clone(), f.parseable));
        let Some((src_blob, true)) = src_parseable else {
            return Ok((vec![], from_cached && to_cached));
        };
        if self.snapshots[&to_key]
            .files
            .get(path)
            .map(|f| f.blob == src_blob && f.parseable)
            .unwrap_or(false)
        {
            return Ok((vec![], from_cached && to_cached));
        }
        let src_cached = self.ensure_file_inspected(identity, from_oid, path)?;
        let Some(hash) = self.snapshots[&from_key]
            .symbols
            .get(path)
            .and_then(|v| v.iter().find(|s| s.name == name))
            .map(|s| s.symbol_hash.clone())
        else {
            return Ok((vec![], from_cached && to_cached && src_cached));
        };
        let blobs_cached = self.hydrate_parseable_commits(identity, &[from_oid, to_oid])?;
        let old_snap = &self.snapshots[&from_key];
        let new_snap = &self.snapshots[&to_key];
        let mut old_count = 0usize;
        for syms in old_snap.symbols.values() {
            old_count += syms.iter().filter(|s| s.symbol_hash == hash).count();
        }
        let mut hits = Vec::new();
        for f in new_snap.files.values() {
            let Some(syms) = new_snap.symbols.get(&f.path) else { continue };
            for s in syms {
                if f.path == path && s.name == name {
                    if s.symbol_hash == hash {
                        return Ok((vec![], from_cached && to_cached && src_cached && blobs_cached));
                    }
                    continue;
                }
                if s.symbol_hash == hash || s.name == name {
                    hits.push((format!("{}#{}", f.path, s.name), s.symbol_hash == hash));
                }
            }
        }
        let unique = old_count == 1 && hits.iter().filter(|(_, exact)| *exact).count() == 1;
        let edges = hits
            .into_iter()
            .map(|(dst, exact)| Edge {
                src: source.into(),
                dst,
                kind: if exact && unique { "moved_to" } else { "moved_to_candidate" }.into(),
            })
            .collect();
        Ok((edges, from_cached && to_cached && src_cached && blobs_cached))
    }

    pub fn anchor_moves(&mut self, root: &str, from: &str, to: &str, source: &str) -> Result<CachedMoveResult, String> {
        let identity = self.identity_of(root)?;
        let (from_oid, from_inv) = self.resolve_rev_and_track(&identity, from)?;
        let (to_oid, to_inv) = self.resolve_rev_and_track(&identity, to)?;
        let (edges, cached) = self.anchor_moves_between(&identity, &from_oid, &to_oid, source)?;
        let cache_hit = from_inv.is_none() && to_inv.is_none() && cached;
        if cache_hit {
            self.stats.hits += 1;
        } else {
            self.stats.misses += 1;
        }
        Ok(CachedMoveResult { from_commit: from_oid, to_commit: to_oid, edges, cache_hit })
    }

    pub fn check_anchor(&mut self, root: &str, original: &CodeAnchor, target_rev: &str) -> Result<AnchorCheck, String> {
        let identity = self.identity_of(root)?;
        let (target_commit, invalidated_commit) = self.resolve_rev_and_track(&identity, target_rev)?;
        let confirmable = !identity.shallow && identity.repo_id.is_some() && !original.shallow && original.repo_id.is_some();
        let tree_cached = self.ensure_snapshot(&identity, &target_commit)?;
        let target_key = (identity.bucket_key.clone(), target_commit.clone());
        let file_blob = self.snapshots[&target_key].files.get(&original.path).map(|f| f.blob.clone());

        let (status, resolved, move_edges, detail_cached) = match file_blob {
            Some(cur_blob) if cur_blob == original.blob => {
                let (cur, c) = self.resolve_at_commit(&identity, &target_commit, &original.selector())?;
                let st = if cur.is_some() { AnchorStatus::Exact } else { AnchorStatus::Broken };
                (st, cur, vec![], c)
            }
            Some(_) => match &original.target {
                AnchorTarget::Blob { .. } => {
                    let (cur, c) = self.resolve_at_commit(&identity, &target_commit, &original.selector())?;
                    (AnchorStatus::Changed, cur, vec![], c)
                }
                AnchorTarget::Lines { span_hash: orig_hash, .. } => {
                    let (cur, c) = self.resolve_at_commit(&identity, &target_commit, &original.selector())?;
                    match cur {
                        Some(a) if a.fingerprint() == orig_hash => (AnchorStatus::FingerprintMatched, Some(a), vec![], c),
                        Some(a) => (AnchorStatus::Changed, Some(a), vec![], c),
                        None => (AnchorStatus::Broken, None, vec![], c),
                    }
                }
                AnchorTarget::Symbol { name, symbol_hash: orig_hash, .. } => {
                    let (cur, c) = self.resolve_at_commit(&identity, &target_commit, &original.selector())?;
                    match cur {
                        Some(a) if a.fingerprint() == orig_hash => (AnchorStatus::FingerprintMatched, Some(a), vec![], c),
                        Some(a) => {
                            let src = format!("{}#{name}", original.path);
                            let (edges, mc) = self.anchor_moves_between(&identity, &original.commit, &target_commit, &src)?;
                            if let Some(moved) = unique_moved_edge(&edges) {
                                let dst_sel = parse_moved_symbol_selector(&moved.dst)?;
                                let (dst_anchor, dc) = self.resolve_at_commit(&identity, &target_commit, &dst_sel)?;
                                (AnchorStatus::Moved, dst_anchor, edges, c && mc && dc)
                            } else {
                                (AnchorStatus::Changed, Some(a), edges, c && mc)
                            }
                        }
                        None => {
                            let src = format!("{}#{name}", original.path);
                            let (edges, mc) = self.anchor_moves_between(&identity, &original.commit, &target_commit, &src)?;
                            if let Some(moved) = unique_moved_edge(&edges) {
                                let dst_sel = parse_moved_symbol_selector(&moved.dst)?;
                                let (dst_anchor, dc) = self.resolve_at_commit(&identity, &target_commit, &dst_sel)?;
                                (AnchorStatus::Moved, dst_anchor, edges, c && mc && dc)
                            } else if !edges.is_empty() {
                                (AnchorStatus::MoveCandidate, None, edges, c && mc)
                            } else {
                                (AnchorStatus::Broken, None, vec![], c && mc)
                            }
                        }
                    }
                }
            },
            None => {
                let src = match &original.target {
                    AnchorTarget::Symbol { name, .. } => format!("{}#{name}", original.path),
                    AnchorTarget::Blob { .. } | AnchorTarget::Lines { .. } => original.path.clone(),
                };
                let (edges, mc) = self.anchor_moves_between(&identity, &original.commit, &target_commit, &src)?;
                if let Some(moved) = unique_moved_edge(&edges) {
                    let dst_sel = match &original.target {
                        AnchorTarget::Blob { .. } => AnchorSelector::file(&moved.dst)?,
                        AnchorTarget::Lines { start_line, end_line, .. } => AnchorSelector::lines(&moved.dst, *start_line, *end_line)?,
                        AnchorTarget::Symbol { .. } => parse_moved_symbol_selector(&moved.dst)?,
                    };
                    let (dst_anchor, dc) = self.resolve_at_commit(&identity, &target_commit, &dst_sel)?;
                    (AnchorStatus::Moved, dst_anchor, edges, mc && dc)
                } else if !edges.is_empty() {
                    (AnchorStatus::MoveCandidate, None, edges, mc)
                } else {
                    (AnchorStatus::Broken, None, vec![], mc)
                }
            }
        };

        let cache_hit = invalidated_commit.is_none() && tree_cached && detail_cached;
        if cache_hit {
            self.stats.hits += 1;
        } else {
            self.stats.misses += 1;
        }
        Ok(AnchorCheck {
            original: original.clone(),
            target_commit,
            status,
            resolved,
            move_edges,
            auto_confirmed: false,
            confirmable,
            cache_hit,
            invalidated_commit,
        })
    }

    pub fn invalidate_commit(&mut self, root: &str, commit: &str) -> Result<bool, String> {
        let identity = self.identity_of(root)?;
        let commit_oid = resolve_commit_oid(&identity.canonical_root, commit).unwrap_or_else(|_| commit.to_string());
        let key = (identity.bucket_key.clone(), commit_oid.clone());
        let mut removed = self.snapshots.remove(&key).is_some();
        if let Some(path) = self.commit_file_path(&identity, &commit_oid) {
            if path.exists() {
                remove_sqlite_files(&path);
                removed = true;
            }
        }
        self.refs.retain(|(r, _), oid| !(r == &identity.canonical_root && oid == &commit_oid));
        if let Some(refs_path) = self.refs_file_path(&identity) {
            if refs_path.exists() {
                if let Ok(con) = open_sqlite(&refs_path) {
                    let _ = con.execute("DELETE FROM cached_refs WHERE commit_oid = ?1", [&commit_oid]);
                }
            }
        }
        if removed {
            self.stats.invalidations += 1;
        }
        Ok(removed)
    }

    pub fn invalidate_repo(&mut self, root: &str) -> Result<usize, String> {
        let identity = self.identity_of(root)?;
        let mut count = 0usize;
        self.snapshots.retain(|(bucket, _), _| {
            if bucket == &identity.bucket_key {
                count += 1;
                false
            } else {
                true
            }
        });
        self.refs.retain(|(r, _), _| r != &identity.canonical_root);
        if let Some(dir) = self.repo_cache_dir(&identity) {
            if let Ok(meta) = std::fs::symlink_metadata(&dir) {
                if meta.file_type().is_symlink() {
                    return Err(format!("refusing to remove symlinked cache directory: {}", dir.display()));
                }
                if meta.file_type().is_dir() {
                    if let Ok(entries) = std::fs::read_dir(&dir) {
                        for entry in entries.flatten() {
                            let p = entry.path();
                            if p.extension().and_then(|e| e.to_str()) == Some("sqlite") {
                                if p.file_name().and_then(|n| n.to_str()) != Some("refs.sqlite") {
                                    count = count.max(1);
                                }
                                remove_sqlite_files(&p);
                            }
                        }
                    }
                    let _ = std::fs::remove_dir_all(&dir);
                }
            }
        }
        if count > 0 {
            self.stats.invalidations += count;
        }
        Ok(count)
    }
}

fn unique_moved_edge(edges: &[Edge]) -> Option<&Edge> {
    let moved: Vec<&Edge> = edges.iter().filter(|e| e.kind == "moved_to").collect();
    if moved.len() == 1 { Some(moved[0]) } else { None }
}

fn parse_moved_symbol_selector(dst: &str) -> Result<AnchorSelector, String> {
    let (path, sym) = dst.rsplit_once('#').ok_or_else(|| format!("moved symbol edge missing #: {dst}"))?;
    AnchorSelector::symbol(path, sym)
}

fn load_snapshot_sqlite(path: &Path, identity: &RepoIdentity, commit_oid: &str) -> Result<Option<CommitSnapshot>, String> {
    let con = open_sqlite(path)?;
    let meta = |key: &str| -> Result<Option<String>, String> {
        con.query_row("SELECT value FROM cache_meta WHERE key = ?1", [key], |r| r.get::<_, String>(0))
            .optional()
            .map_err(|e| e.to_string())
    };
    let expected_repo_id = identity.repo_id.as_deref().unwrap_or("");
    let expected_shallow = if identity.shallow { "1" } else { "0" };
    if meta("schema_version")?.as_deref() != Some(CACHE_SCHEMA_VERSION)
        || meta("symbol_extractor")?.as_deref() != Some(EXTRACTOR)
        || meta("tree_complete")?.as_deref() != Some("1")
        || meta("commit")?.as_deref() != Some(commit_oid)
        || meta("repo_id")?.as_deref() != Some(expected_repo_id)
        || meta("shallow")?.as_deref() != Some(expected_shallow)
    {
        return Ok(None);
    }
    let mut files = BTreeMap::new();
    {
        let mut stmt = con
            .prepare("SELECT path, blob, mode, size, lang, parseable, inspected, is_binary, line_count FROM commit_files ORDER BY path")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, i64>(5)? != 0,
                    r.get::<_, i64>(6)? != 0,
                    r.get::<_, i64>(7)? != 0,
                    r.get::<_, Option<i64>>(8)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (path, blob, mode, raw_size, lang, parseable, inspected, is_binary, raw_line_count) = row.map_err(|e| e.to_string())?;
            if !is_hex_oid(&blob) {
                return Ok(None);
            }
            let Ok(size) = usize::try_from(raw_size) else {
                return Ok(None);
            };
            if parseable && size as u64 > MAX_PARSE_BYTES {
                return Ok(None);
            }
            let line_count = match raw_line_count {
                Some(n) => match usize::try_from(n) {
                    Ok(v) => Some(v),
                    Err(_) => return Ok(None),
                },
                None => None,
            };
            let f = CachedFile { path, blob, mode, size, lang, parseable, inspected, is_binary, line_count };
            files.insert(f.path.clone(), f);
        }
    }
    let mut symbols: BTreeMap<String, Vec<CachedSymbol>> = BTreeMap::new();
    {
        let mut stmt = con
            .prepare("SELECT path, name, parent, start_line, end_line, symbol_hash FROM commit_symbols ORDER BY path, start_line, name")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, String>(5)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (p, name, parent, raw_start, raw_end, symbol_hash) = row.map_err(|e| e.to_string())?;
            let (Ok(start_line), Ok(end_line)) = (usize::try_from(raw_start), usize::try_from(raw_end)) else {
                return Ok(None);
            };
            if start_line == 0 || end_line < start_line {
                return Ok(None);
            }
            symbols.entry(p).or_default().push(CachedSymbol { name, parent, start_line, end_line, symbol_hash });
        }
    }
    let mut line_spans = BTreeMap::new();
    {
        let mut stmt = con
            .prepare("SELECT path, start_line, end_line, span_hash FROM commit_line_spans ORDER BY path, start_line, end_line")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (p, raw_s, raw_e, h) = row.map_err(|e| e.to_string())?;
            let (Ok(s), Ok(e)) = (usize::try_from(raw_s), usize::try_from(raw_e)) else {
                return Ok(None);
            };
            if s == 0 || e < s {
                return Ok(None);
            }
            line_spans.insert((p, s, e), h);
        }
    }
    Ok(Some(CommitSnapshot {
        repo_id: identity.repo_id.clone(),
        shallow: identity.shallow,
        commit: commit_oid.to_string(),
        files,
        symbols,
        line_spans,
    }))
}
