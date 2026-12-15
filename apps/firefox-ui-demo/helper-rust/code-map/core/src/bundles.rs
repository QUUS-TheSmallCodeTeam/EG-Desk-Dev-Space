//! Read-only C2 dual-bundle query: returns a target code anchor's `technical_bundle`
//! (symbols, imports, references, tests, C1 `commit_relations`) and `memory_bundle`
//! (existing code notes with live stale/fingerprint status and unconfirmed candidate
//! summaries) as strictly separated fields.
//!
//! Strictly read-only: never opens, creates, or writes `map.sqlite` or `ontology.sqlite`,
//! never auto-confirms (`auto_confirmed: false`), and enforces `confirmable: false` and
//! `repo_id: None` in shallow clones.

use crate::notes::norm_path;
use crate::scan::{
    basename, commit_relations, dirname, imports_in, lang_of, list_files, read_text, repo_id, repo_info,
    symbols_in, test_target, CommitRelation, FileEntry,
};
use crate::store::Store;
use crate::symbols::Symbol;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap, HashSet};

pub const DEFAULT_NOTE_LIMIT: usize = 40;
pub const DEFAULT_TECHNICAL_LIMIT: usize = 80;

/// Options controlling a read-only dual-bundle query.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BundleQueryOptions {
    /// Exclusive lower commit bound (`from_rev..to_rev`) for C1 `commit_relations`.
    pub from_rev: Option<String>,
    /// Inclusive upper commit revision for C1 `commit_relations` (default: `"HEAD"`).
    pub to_rev: String,
    /// Optional cap on commits inspected by C1 `commit_relations` (`None` uses C1 default).
    pub commit_limit: Option<usize>,
    /// Include ancestor notes (owning class/file/folder/repo) in `memory_bundle`.
    pub include_ancestor_notes: bool,
    /// Include child symbol/member notes in `memory_bundle`.
    pub include_symbol_notes: bool,
    /// Maximum number of notes returned in `memory_bundle`.
    pub note_limit: usize,
    /// Maximum number of symbols, children, imports, references, or tests returned per list.
    pub technical_limit: usize,
}

impl Default for BundleQueryOptions {
    fn default() -> Self {
        Self {
            from_rev: None,
            to_rev: "HEAD".to_string(),
            commit_limit: None,
            include_ancestor_notes: true,
            include_symbol_notes: true,
            note_limit: DEFAULT_NOTE_LIMIT,
            technical_limit: DEFAULT_TECHNICAL_LIMIT,
        }
    }
}

/// Kind of repository target resolved for a bundle query.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetKind {
    Repo,
    Folder,
    File,
    Symbol,
    Missing,
}

impl TargetKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            TargetKind::Repo => "repo",
            TargetKind::Folder => "folder",
            TargetKind::File => "file",
            TargetKind::Symbol => "symbol",
            TargetKind::Missing => "missing",
        }
    }
}

/// One symbol extracted read-only from the target file or symbol scope.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TechnicalSymbol {
    pub path: String,
    pub name: String,
    pub parent: String,
    pub line: i64,
    pub end_line: i64,
    pub fingerprint: String,
}

/// One direct child folder or file under a folder or repository target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TechnicalChild {
    pub path: String,
    pub name: String,
    pub kind: &'static str,
}

/// Kind of incoming code reference in `technical_bundle.references`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ReferenceKind {
    ImportedBy,
    TestedBy,
    SymbolReference,
}

impl ReferenceKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ReferenceKind::ImportedBy => "imported_by",
            ReferenceKind::TestedBy => "tested_by",
            ReferenceKind::SymbolReference => "symbol_reference",
        }
    }
}

/// One incoming code reference to the queried target.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct CodeReference {
    pub path: String,
    pub kind: ReferenceKind,
}

/// Technical facts bundle: symbols, children, imports, importers, references, tests,
/// and C1 `commit_relations` (`implemented_in` / `verified_by`). Never contains memory notes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TechnicalBundle {
    pub target_kind: TargetKind,
    pub exists: bool,
    pub file_path: Option<String>,
    pub symbol_name: Option<String>,
    pub lang: Option<String>,
    pub blob: Option<String>,
    pub line: Option<i64>,
    pub end_line: Option<i64>,
    pub tracked: bool,
    pub symbols: Vec<TechnicalSymbol>,
    pub children: Vec<TechnicalChild>,
    pub imports: Vec<String>,
    pub importers: Vec<String>,
    pub references: Vec<CodeReference>,
    pub tests: Vec<String>,
    pub tested_by: Vec<String>,
    pub commits_scanned: usize,
    pub commit_relations: Vec<CommitRelation>,
    /// Always `false`: read-only technical facts never auto-confirm.
    pub auto_confirmed: bool,
    /// `false` in a shallow clone or when `repo_id` is `None`.
    pub confirmable: bool,
    /// Always `true`.
    pub read_only: bool,
}

/// Result of comparing a note's stored `anchor_blob` against the live repository state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FingerprintStatus {
    Matched,
    Mismatched,
    MissingTarget,
    Unanchored,
}

impl FingerprintStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            FingerprintStatus::Matched => "matched",
            FingerprintStatus::Mismatched => "mismatched",
            FingerprintStatus::MissingTarget => "missing_target",
            FingerprintStatus::Unanchored => "unanchored",
        }
    }
}

/// How a note's path relates to the queried target anchor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoteScope {
    Exact,
    Symbol,
    Ancestor,
}

impl NoteScope {
    pub fn as_str(&self) -> &'static str {
        match self {
            NoteScope::Exact => "exact",
            NoteScope::Symbol => "symbol",
            NoteScope::Ancestor => "ancestor",
        }
    }
}

/// One existing code note/memo in `memory_bundle`, enriched read-only with live fingerprint status.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryNote {
    pub id: String,
    pub path: String,
    pub scope: NoteScope,
    pub text: String,
    pub kind: String,
    pub time_state: String,
    pub author: String,
    pub source: Option<String>,
    pub anchor_blob: Option<String>,
    pub current_blob: Option<String>,
    pub fingerprint_status: FingerprintStatus,
    pub stored_stale: bool,
    pub stale: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Reason a note appears in `memory_bundle.unconfirmed_candidates`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemoryCandidateReason {
    StaleNote,
    MissingTargetNote,
    TentativeTimeState,
    OpenTodo,
}

impl MemoryCandidateReason {
    pub fn as_str(&self) -> &'static str {
        match self {
            MemoryCandidateReason::StaleNote => "stale_note",
            MemoryCandidateReason::MissingTargetNote => "missing_target_note",
            MemoryCandidateReason::TentativeTimeState => "tentative_time_state",
            MemoryCandidateReason::OpenTodo => "open_todo",
        }
    }
}

/// One unconfirmed memory candidate summary item derived read-only from existing notes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryCandidate {
    pub note_id: String,
    pub path: String,
    pub reason: MemoryCandidateReason,
    /// Always `"proposed"`: read-only lookup never confirms or writes notes.
    pub status: &'static str,
    /// Always `false`: never auto-confirmed.
    pub auto_confirmed: bool,
    /// `false` in a shallow clone or when `repo_id` is `None`.
    pub confirmable: bool,
    pub summary: String,
}

/// Memory bundle: existing code notes/memos attached to the target (with stale and
/// live fingerprint status) plus unconfirmed candidate summaries. Never mixes in technical scan data.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryBundle {
    pub notes: Vec<MemoryNote>,
    pub unconfirmed_candidates: Vec<MemoryCandidate>,
    pub total_notes: usize,
    pub stale_count: usize,
    /// Always `false`: read-only lookup never auto-confirms.
    pub auto_confirmed: bool,
    /// `false` in a shallow clone or when `repo_id` is `None`.
    pub confirmable: bool,
    /// Always `true`.
    pub read_only: bool,
}

impl MemoryBundle {
    pub fn is_empty(&self) -> bool {
        self.notes.is_empty() && self.unconfirmed_candidates.is_empty()
    }
}

/// Top-level result of a C2 read-only dual-bundle query.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodeMapBundles {
    pub target: String,
    pub repo_id: Option<String>,
    pub head: Option<String>,
    pub shallow: bool,
    /// Always `false`: never auto-confirms.
    pub auto_confirmed: bool,
    /// `false` in a shallow clone or when `repo_id` is `None`.
    pub confirmable: bool,
    /// Always `true`.
    pub read_only: bool,
    pub technical_bundle: TechnicalBundle,
    pub memory_bundle: MemoryBundle,
}

impl CodeMapBundles {
    /// Deterministic JSON view keeping `technical_bundle` and `memory_bundle` strictly separated.
    pub fn to_json(&self) -> Value {
        let tech = &self.technical_bundle;
        let mem = &self.memory_bundle;
        json!({
            "target": self.target,
            "repo_id": self.repo_id,
            "head": self.head,
            "shallow": self.shallow,
            "auto_confirmed": self.auto_confirmed,
            "confirmable": self.confirmable,
            "read_only": self.read_only,
            "technical_bundle": {
                "target_kind": tech.target_kind.as_str(),
                "exists": tech.exists,
                "file_path": tech.file_path,
                "symbol_name": tech.symbol_name,
                "lang": tech.lang,
                "blob": tech.blob,
                "line": tech.line,
                "end_line": tech.end_line,
                "tracked": tech.tracked,
                "symbols": tech.symbols.iter().map(|s| json!({
                    "path": s.path,
                    "name": s.name,
                    "parent": s.parent,
                    "line": s.line,
                    "end_line": s.end_line,
                    "fingerprint": s.fingerprint,
                })).collect::<Vec<_>>(),
                "children": tech.children.iter().map(|c| json!({
                    "path": c.path,
                    "name": c.name,
                    "kind": c.kind,
                })).collect::<Vec<_>>(),
                "imports": tech.imports,
                "importers": tech.importers,
                "references": tech.references.iter().map(|r| json!({
                    "path": r.path,
                    "kind": r.kind.as_str(),
                })).collect::<Vec<_>>(),
                "tests": tech.tests,
                "tested_by": tech.tested_by,
                "commits_scanned": tech.commits_scanned,
                "commit_relations": tech.commit_relations.iter().map(|rel| json!({
                    "source": rel.source,
                    "commit": rel.commit,
                    "relation": rel.relation.as_str(),
                    "evidence_path": rel.evidence_path,
                    "is_merge": rel.is_merge,
                    "auto_confirmed": rel.auto_confirmed,
                    "status": rel.status,
                    "confirmable": rel.confirmable,
                })).collect::<Vec<_>>(),
                "auto_confirmed": tech.auto_confirmed,
                "confirmable": tech.confirmable,
                "read_only": tech.read_only,
            },
            "memory_bundle": {
                "notes": mem.notes.iter().map(|n| json!({
                    "id": n.id,
                    "path": n.path,
                    "scope": n.scope.as_str(),
                    "text": n.text,
                    "kind": n.kind,
                    "time_state": n.time_state,
                    "author": n.author,
                    "source": n.source,
                    "anchor_blob": n.anchor_blob,
                    "current_blob": n.current_blob,
                    "fingerprint_status": n.fingerprint_status.as_str(),
                    "stored_stale": n.stored_stale,
                    "stale": n.stale,
                    "created_at": n.created_at,
                    "updated_at": n.updated_at,
                })).collect::<Vec<_>>(),
                "unconfirmed_candidates": mem.unconfirmed_candidates.iter().map(|c| json!({
                    "note_id": c.note_id,
                    "path": c.path,
                    "reason": c.reason.as_str(),
                    "status": c.status,
                    "auto_confirmed": c.auto_confirmed,
                    "confirmable": c.confirmable,
                    "summary": c.summary,
                })).collect::<Vec<_>>(),
                "total_notes": mem.total_notes,
                "stale_count": mem.stale_count,
                "auto_confirmed": mem.auto_confirmed,
                "confirmable": mem.confirmable,
                "read_only": mem.read_only,
            },
        })
    }
}

fn is_parsed_lang(lang: &str) -> bool {
    matches!(lang, "js" | "ts" | "python" | "go" | "rust" | "shell")
}

fn is_ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

fn word_contains(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let hb = haystack.as_bytes();
    let nlen = needle.len();
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let before_ok = abs == 0 || !is_ident_byte(hb[abs - 1]);
        let after_ok = abs + nlen == hb.len() || !is_ident_byte(hb[abs + nlen]);
        if before_ok && after_ok {
            return true;
        }
        let step = haystack[abs..].chars().next().map_or(1, char::len_utf8);
        start = abs + step;
    }
    false
}

fn mentions_symbol(text: &str, sym: &str) -> bool {
    if word_contains(text, sym) {
        return true;
    }
    if sym.contains('.') {
        return sym.split('.').all(|part| word_contains(text, part));
    }
    false
}

fn path_within_folder(path: &str, folder: &str) -> bool {
    if folder.is_empty() {
        return true;
    }
    path == folder || (path.starts_with(folder) && path.as_bytes().get(folder.len()) == Some(&b'/'))
}

fn cached_text<'a>(
    root: &str,
    entry: &FileEntry,
    cache: &'a mut HashMap<String, Option<String>>,
) -> Option<&'a str> {
    if !cache.contains_key(&entry.path) {
        let loaded = if entry.link { None } else { read_text(root, &entry.path, entry.size) };
        cache.insert(entry.path.clone(), loaded);
    }
    cache.get(&entry.path).and_then(|v| v.as_deref())
}

fn cached_symbols<'a>(
    root: &str,
    path: &str,
    file_map: &HashMap<&str, &FileEntry>,
    text_cache: &mut HashMap<String, Option<String>>,
    sym_cache: &'a mut HashMap<String, Vec<Symbol>>,
) -> &'a [Symbol] {
    if !sym_cache.contains_key(path) {
        let parsed = match file_map.get(path) {
            Some(entry) if !entry.link => match lang_of(path).filter(|l| is_parsed_lang(l)) {
                Some(lang) => match cached_text(root, entry, text_cache) {
                    Some(text) => symbols_in(text, lang, path),
                    None => Vec::new(),
                },
                None => Vec::new(),
            },
            _ => Vec::new(),
        };
        sym_cache.insert(path.to_string(), parsed);
    }
    sym_cache.get(path).map(Vec::as_slice).unwrap_or(&[])
}

fn collect_folders(files: &[FileEntry]) -> HashSet<String> {
    let mut folders = HashSet::new();
    for f in files {
        let mut cur = dirname(&f.path);
        while !cur.is_empty() {
            if !folders.insert(cur.to_string()) {
                break;
            }
            cur = dirname(cur);
        }
    }
    folders
}

fn direct_children(folder: &str, files: &[FileEntry], folders: &HashSet<String>, limit: usize) -> Vec<TechnicalChild> {
    let mut sub_folders: Vec<String> = folders
        .iter()
        .filter(|d| dirname(d) == folder)
        .cloned()
        .collect();
    sub_folders.sort();
    let mut sub_files: Vec<String> = files
        .iter()
        .filter(|f| dirname(&f.path) == folder)
        .map(|f| f.path.clone())
        .collect();
    sub_files.sort();

    let mut out = Vec::with_capacity((sub_folders.len() + sub_files.len()).min(limit));
    for d in sub_folders {
        if out.len() >= limit {
            break;
        }
        out.push(TechnicalChild { name: basename(&d).to_string(), path: d, kind: "folder" });
    }
    for f in sub_files {
        if out.len() >= limit {
            break;
        }
        out.push(TechnicalChild { name: basename(&f).to_string(), path: f, kind: "file" });
    }
    out
}

fn compute_importers(
    root: &str,
    store: Option<&Store>,
    target_file: &str,
    files: &[FileEntry],
    file_set: &HashSet<String>,
    text_cache: &mut HashMap<String, Option<String>>,
    limit: usize,
) -> Result<Vec<String>, String> {
    let has_scanned_store = store.map(|s| s.root_info(root).is_some()).unwrap_or(false);
    let stored_importers: HashSet<String> = if has_scanned_store {
        let (_, inc) = store.unwrap().edges_of(root, target_file)?;
        inc.into_iter().filter(|(_, k)| k == "imports").map(|(src, _)| src).collect()
    } else {
        HashSet::new()
    };

    let mut out = BTreeSet::new();
    for entry in files {
        if entry.path == target_file || entry.link {
            continue;
        }
        let Some(lang) = lang_of(&entry.path) else { continue };
        if !matches!(lang, "js" | "ts" | "python") {
            continue;
        }
        if has_scanned_store {
            if let Some(node) = store.unwrap().node(root, &entry.path) {
                if entry.blob.is_some() && node.blob == entry.blob {
                    if stored_importers.contains(&entry.path) {
                        out.insert(entry.path.clone());
                    }
                    continue;
                }
            }
        }
        if let Some(text) = cached_text(root, entry, text_cache) {
            if imports_in(text, lang, &entry.path, file_set).iter().any(|dst| dst == target_file) {
                out.insert(entry.path.clone());
            }
        }
    }
    Ok(out.into_iter().take(limit).collect())
}

fn summarize_note_text(text: &str) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() > 160 {
        format!("{}...", collapsed.chars().take(157).collect::<String>())
    } else {
        collapsed
    }
}

fn classify_note_scope(norm_target: &str, note_path: &str) -> NoteScope {
    if note_path == norm_target {
        return NoteScope::Exact;
    }
    let sym_prefix = if norm_target.contains('#') {
        format!("{norm_target}.")
    } else if !norm_target.is_empty() {
        format!("{norm_target}#")
    } else {
        String::new()
    };
    if !sym_prefix.is_empty() && note_path.starts_with(&sym_prefix) {
        NoteScope::Symbol
    } else {
        NoteScope::Ancestor
    }
}

fn evaluate_fingerprint(
    root: &str,
    note_path: &str,
    anchor_blob: Option<&str>,
    file_map: &HashMap<&str, &FileEntry>,
    folders: &HashSet<String>,
    text_cache: &mut HashMap<String, Option<String>>,
    sym_cache: &mut HashMap<String, Vec<Symbol>>,
) -> (Option<String>, FingerprintStatus) {
    if note_path.is_empty() || folders.contains(note_path) {
        let status = match anchor_blob {
            Some(_) => FingerprintStatus::Mismatched,
            None => FingerprintStatus::Unanchored,
        };
        return (None, status);
    }

    if let Some((file_part, sym_name)) = note_path.split_once('#') {
        let syms = cached_symbols(root, file_part, file_map, text_cache, sym_cache);
        let current = syms.iter().find(|s| s.name == sym_name).map(|s| s.hash.clone());
        let status = match (anchor_blob, current.as_deref()) {
            (_, None) => FingerprintStatus::MissingTarget,
            (Some(a), Some(c)) if a == c => FingerprintStatus::Matched,
            (Some(_), Some(_)) => FingerprintStatus::Mismatched,
            (None, Some(_)) => FingerprintStatus::Unanchored,
        };
        return (current, status);
    }

    match file_map.get(note_path) {
        Some(entry) => {
            let current = entry.blob.clone();
            let status = match (anchor_blob, current.as_deref()) {
                (Some(a), Some(c)) if a == c => FingerprintStatus::Matched,
                (Some(_), Some(_)) => FingerprintStatus::Mismatched,
                (Some(_), None) => FingerprintStatus::MissingTarget,
                (None, _) => FingerprintStatus::Unanchored,
            };
            (current, status)
        }
        None => (None, FingerprintStatus::MissingTarget),
    }
}

/// Query separated `technical_bundle` and `memory_bundle` for `target` in repository `root`.
///
/// Read-only: passes `store` by shared reference only (`Option<&Store>`), performs zero DB writes,
/// never creates `map.sqlite`, never auto-confirms (`auto_confirmed: false`), and keeps
/// `confirmable: false` and `repo_id: None` in shallow clones.
pub fn query_bundles(
    root: &str,
    store: Option<&Store>,
    target: &str,
    options: &BundleQueryOptions,
) -> Result<CodeMapBundles, String> {
    let norm_target = norm_path(target)?;
    let (target_file_opt, target_symbol_opt) = match norm_target.split_once('#') {
        Some((f, s)) => {
            if f.is_empty() {
                return Err("symbol anchor requires a file path".into());
            }
            (Some(f.to_string()), Some(s.to_string()))
        }
        None if !norm_target.is_empty() => (Some(norm_target.clone()), None),
        None => (None, None),
    };

    let info = repo_info(root)?;
    let repo_meta = repo_id(&info.root)?;
    let confirmable = !repo_meta.shallow && repo_meta.id.is_some();

    // C1 on-query commit relations (read-only over immutable git commits).
    let (commits_scanned, commit_rels) = if info.head.is_none() && options.from_rev.is_none() && options.to_rev == "HEAD" {
        (0, Vec::new())
    } else {
        let q = commit_relations(
            &info.root,
            options.from_rev.as_deref(),
            &options.to_rev,
            &norm_target,
            options.commit_limit,
        )?;
        (q.commits_scanned, q.relations)
    };

    // Live read-only checkout snapshot.
    let files = list_files(&info.root)?;
    let file_set: HashSet<String> = files.iter().map(|f| f.path.clone()).collect();
    let file_map: HashMap<&str, &FileEntry> = files.iter().map(|f| (f.path.as_str(), f)).collect();
    let folders = collect_folders(&files);
    let mut text_cache: HashMap<String, Option<String>> = HashMap::new();
    let mut sym_cache: HashMap<String, Vec<Symbol>> = HashMap::new();

    // Build technical_bundle strictly from code scan + C1 commit relations.
    let mut target_kind = TargetKind::Missing;
    let mut exists = false;
    let mut file_path: Option<String> = None;
    let mut symbol_name: Option<String> = None;
    let mut lang: Option<String> = None;
    let mut blob: Option<String> = None;
    let mut line: Option<i64> = None;
    let mut end_line: Option<i64> = None;
    let mut tracked = false;
    let mut tech_symbols: Vec<TechnicalSymbol> = Vec::new();
    let mut children: Vec<TechnicalChild> = Vec::new();
    let mut imports: Vec<String> = Vec::new();
    let mut importers: Vec<String> = Vec::new();
    let mut references: Vec<CodeReference> = Vec::new();
    let mut tests: Vec<String> = Vec::new();
    let mut tested_by: Vec<String> = Vec::new();

    if norm_target.is_empty() {
        target_kind = TargetKind::Repo;
        exists = true;
        tracked = true;
        children = direct_children("", &files, &folders, options.technical_limit);
    } else if let Some(sym_name) = target_symbol_opt.as_deref() {
        let f_path = target_file_opt.as_deref().unwrap();
        file_path = Some(f_path.to_string());
        symbol_name = Some(sym_name.to_string());
        lang = lang_of(f_path).map(str::to_string);
        if let Some(entry) = file_map.get(f_path) {
            tracked = entry.tracked;
            let file_syms = cached_symbols(&info.root, f_path, &file_map, &mut text_cache, &mut sym_cache).to_vec();
            if let Some(found) = file_syms.iter().find(|s| s.name == sym_name) {
                target_kind = TargetKind::Symbol;
                exists = true;
                blob = Some(found.hash.clone());
                line = Some(found.line as i64);
                end_line = Some(found.end as i64);

                let member_prefix = format!("{sym_name}.");
                for s in &file_syms {
                    if s.name == sym_name || s.name.starts_with(&member_prefix) {
                        if tech_symbols.len() >= options.technical_limit {
                            break;
                        }
                        tech_symbols.push(TechnicalSymbol {
                            path: format!("{f_path}#{}", s.name),
                            name: s.name.clone(),
                            parent: match &s.parent {
                                Some(p) => format!("{f_path}#{p}"),
                                None => f_path.to_string(),
                            },
                            line: s.line as i64,
                            end_line: s.end as i64,
                            fingerprint: s.hash.clone(),
                        });
                    }
                }

                if let Some(l) = lang_of(f_path).filter(|l| matches!(*l, "js" | "ts" | "python")) {
                    if let Some(text) = cached_text(&info.root, entry, &mut text_cache) {
                        imports = imports_in(text, l, f_path, &file_set)
                            .into_iter()
                            .take(options.technical_limit)
                            .collect();
                    }
                }
                importers = compute_importers(&info.root, store, f_path, &files, &file_set, &mut text_cache, options.technical_limit)?;
                if let Some(t) = test_target(f_path, &file_set) {
                    tests.push(t);
                }
                let mut tb: Vec<String> = files
                    .iter()
                    .filter(|f| test_target(&f.path, &file_set).as_deref() == Some(f_path))
                    .map(|f| f.path.clone())
                    .collect();
                tb.sort();
                tb.truncate(options.technical_limit);
                tested_by = tb;

                let mut ref_candidates: BTreeSet<&str> = BTreeSet::new();
                for p in &importers {
                    ref_candidates.insert(p.as_str());
                }
                for p in &tested_by {
                    ref_candidates.insert(p.as_str());
                }
                for cand in ref_candidates {
                    if references.len() >= options.technical_limit {
                        break;
                    }
                    if let Some(cand_entry) = file_map.get(cand) {
                        if let Some(text) = cached_text(&info.root, cand_entry, &mut text_cache) {
                            if mentions_symbol(text, sym_name) {
                                references.push(CodeReference {
                                    path: cand.to_string(),
                                    kind: ReferenceKind::SymbolReference,
                                });
                            }
                        }
                    }
                }
            }
        }
    } else if let Some(entry) = file_map.get(norm_target.as_str()) {
        let f_path = norm_target.as_str();
        target_kind = TargetKind::File;
        exists = true;
        file_path = Some(f_path.to_string());
        lang = lang_of(f_path).map(str::to_string);
        blob = entry.blob.clone();
        tracked = entry.tracked;

        let file_syms = cached_symbols(&info.root, f_path, &file_map, &mut text_cache, &mut sym_cache).to_vec();
        for s in file_syms.into_iter().take(options.technical_limit) {
            tech_symbols.push(TechnicalSymbol {
                path: format!("{f_path}#{}", s.name),
                name: s.name,
                parent: match s.parent {
                    Some(p) => format!("{f_path}#{p}"),
                    None => f_path.to_string(),
                },
                line: s.line as i64,
                end_line: s.end as i64,
                fingerprint: s.hash,
            });
        }
        if let Some(l) = lang_of(f_path).filter(|l| matches!(*l, "js" | "ts" | "python")) {
            if let Some(text) = cached_text(&info.root, entry, &mut text_cache) {
                imports = imports_in(text, l, f_path, &file_set)
                    .into_iter()
                    .take(options.technical_limit)
                    .collect();
            }
        }
        importers = compute_importers(&info.root, store, f_path, &files, &file_set, &mut text_cache, options.technical_limit)?;
        if let Some(t) = test_target(f_path, &file_set) {
            tests.push(t);
        }
        let mut tb: Vec<String> = files
            .iter()
            .filter(|f| test_target(&f.path, &file_set).as_deref() == Some(f_path))
            .map(|f| f.path.clone())
            .collect();
        tb.sort();
        tb.truncate(options.technical_limit);
        tested_by = tb;

        let mut refs = BTreeSet::new();
        for p in &importers {
            refs.insert(CodeReference { path: p.clone(), kind: ReferenceKind::ImportedBy });
        }
        for p in &tested_by {
            refs.insert(CodeReference { path: p.clone(), kind: ReferenceKind::TestedBy });
        }
        references = refs.into_iter().take(options.technical_limit).collect();
    } else if folders.contains(&norm_target) {
        target_kind = TargetKind::Folder;
        exists = true;
        tracked = true;
        children = direct_children(&norm_target, &files, &folders, options.technical_limit);
        let mut tb: Vec<String> = files
            .iter()
            .filter(|f| {
                test_target(&f.path, &file_set)
                    .map(|dst| path_within_folder(&dst, &norm_target))
                    .unwrap_or(false)
            })
            .map(|f| f.path.clone())
            .collect();
        tb.sort();
        tb.truncate(options.technical_limit);
        tested_by = tb;
    }

    let technical_bundle = TechnicalBundle {
        target_kind,
        exists,
        file_path,
        symbol_name,
        lang,
        blob,
        line,
        end_line,
        tracked,
        symbols: tech_symbols,
        children,
        imports,
        importers,
        references,
        tests,
        tested_by,
        commits_scanned,
        commit_relations: commit_rels,
        auto_confirmed: false,
        confirmable,
        read_only: true,
    };

    // Build memory_bundle strictly from existing notes in `store` (empty if no store or no notes).
    let mut memory_notes: Vec<MemoryNote> = Vec::new();
    let mut unconfirmed_candidates: Vec<MemoryCandidate> = Vec::new();
    let mut stale_count: usize = 0;

    if let Some(s) = store {
        let raw_notes = s.notes_on(
            &norm_target,
            options.include_ancestor_notes,
            options.include_symbol_notes,
            options.note_limit,
        )?;
        for v in raw_notes {
            let id = v["id"].as_str().unwrap_or("").to_string();
            let path = v["path"].as_str().unwrap_or("").to_string();
            let text = v["text"].as_str().unwrap_or("").to_string();
            let kind = v["kind"].as_str().unwrap_or("note").to_string();
            let time_state = v["time_state"].as_str().unwrap_or("present").to_string();
            let author = v["author"].as_str().unwrap_or("").to_string();
            let source = v["source"].as_str().map(str::to_string);
            let anchor_blob = v["anchor_blob"].as_str().map(str::to_string);
            let stored_stale = v["stale"].as_i64().unwrap_or(0) != 0;
            let created_at = v["created_at"].as_i64().unwrap_or(0);
            let updated_at = v["updated_at"].as_i64().unwrap_or(0);
            let scope = classify_note_scope(&norm_target, &path);

            let (current_blob, fingerprint_status) = evaluate_fingerprint(
                &info.root,
                &path,
                anchor_blob.as_deref(),
                &file_map,
                &folders,
                &mut text_cache,
                &mut sym_cache,
            );
            let stale = stored_stale
                || matches!(
                    fingerprint_status,
                    FingerprintStatus::Mismatched | FingerprintStatus::MissingTarget
                );
            if stale {
                stale_count += 1;
            }

            let candidate_reason = if fingerprint_status == FingerprintStatus::MissingTarget {
                Some(MemoryCandidateReason::MissingTargetNote)
            } else if stale {
                Some(MemoryCandidateReason::StaleNote)
            } else if matches!(time_state.as_str(), "future" | "alt") {
                Some(MemoryCandidateReason::TentativeTimeState)
            } else if kind == "todo" {
                Some(MemoryCandidateReason::OpenTodo)
            } else {
                None
            };

            if let Some(reason) = candidate_reason {
                unconfirmed_candidates.push(MemoryCandidate {
                    note_id: id.clone(),
                    path: path.clone(),
                    reason,
                    status: "proposed",
                    auto_confirmed: false,
                    confirmable,
                    summary: summarize_note_text(&text),
                });
            }

            memory_notes.push(MemoryNote {
                id,
                path,
                scope,
                text,
                kind,
                time_state,
                author,
                source,
                anchor_blob,
                current_blob,
                fingerprint_status,
                stored_stale,
                stale,
                created_at,
                updated_at,
            });
        }
    }

    let total_notes = memory_notes.len();
    let memory_bundle = MemoryBundle {
        notes: memory_notes,
        unconfirmed_candidates,
        total_notes,
        stale_count,
        auto_confirmed: false,
        confirmable,
        read_only: true,
    };

    Ok(CodeMapBundles {
        target: norm_target,
        repo_id: repo_meta.id,
        head: info.head,
        shallow: repo_meta.shallow,
        auto_confirmed: false,
        confirmable,
        read_only: true,
        technical_bundle,
        memory_bundle,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scope_classification_distinguishes_exact_symbol_and_ancestor() {
        assert_eq!(classify_note_scope("src/a.mjs", "src/a.mjs"), NoteScope::Exact);
        assert_eq!(classify_note_scope("src/a.mjs", "src/a.mjs#alpha"), NoteScope::Symbol);
        assert_eq!(classify_note_scope("src/a.mjs", "src"), NoteScope::Ancestor);
        assert_eq!(classify_note_scope("src/a.mjs", ""), NoteScope::Ancestor);
        assert_eq!(classify_note_scope("src/a.mjs#Cls", "src/a.mjs#Cls.method"), NoteScope::Symbol);
        assert_eq!(classify_note_scope("src/a.mjs#Cls", "src/a.mjs"), NoteScope::Ancestor);
    }

    #[test]
    fn symbol_mention_respects_identifier_boundaries() {
        assert!(mentions_symbol("import { alpha } from './a.mjs'", "alpha"));
        assert!(!mentions_symbol("const alphabet = 1", "alpha"));
        assert!(mentions_symbol("const s = new Store(); s.add_note('x')", "Store.add_note"));
        assert!(!mentions_symbol("const s = new Store(); s.get_note('x')", "Store.add_note"));
        assert!(mentions_symbol("const a계산 = 1; const y = 계산();", "계산"));
        assert!(!mentions_symbol("const a계산 = 1;", "계산"));
    }

    #[test]
    fn summarize_note_text_collapses_whitespace_and_truncates() {
        assert_eq!(summarize_note_text("  line1\n\tline2  "), "line1 line2");
        let long = "a".repeat(200);
        let s = summarize_note_text(&long);
        assert_eq!(s.chars().count(), 160);
        assert!(s.ends_with("..."));
    }
}
