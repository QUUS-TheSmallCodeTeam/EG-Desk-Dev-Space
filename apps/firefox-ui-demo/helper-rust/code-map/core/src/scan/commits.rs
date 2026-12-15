//! On-query computation of `implemented_in` and `verified_by` candidate relations from immutable git
//! commit and merge history (design doc AGENT_LLM_WIKI_DESIGN.md §10.2-§10.6, §14.4, §14.7).
//!
//! Strictly read-only: never opens or writes `map.sqlite`, never mutates notes or exports,
//! never auto-confirms (`auto_confirmed: false`), and never allows confirmation on a shallow clone.

use super::{basename, dirname, git, imports_in, is_hex_oid, lang_of, parsed_lang, repo_id, symbols_in, test_target, MAX_PARSE_BYTES};
use crate::notes::norm_path;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;

/// Default upper bound on commits inspected when `limit` is `None`.
pub const DEFAULT_MAX_COMMITS: usize = 512;

/// Relation kind computed on-query between a target code anchor and a commit or merge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum CommitRelationKind {
    ImplementedIn,
    VerifiedBy,
}

impl CommitRelationKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            CommitRelationKind::ImplementedIn => "implemented_in",
            CommitRelationKind::VerifiedBy => "verified_by",
        }
    }
}

/// One candidate relation computed on-query for a commit or merge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitRelation {
    /// Normalized target anchor that was queried (e.g. "src/a.mjs", "src/a.mjs#alpha", "src").
    pub source: String,
    /// Commit or merge OID (40-char hex).
    pub commit: String,
    /// Relation kind: `implemented_in` or `verified_by`.
    pub relation: CommitRelationKind,
    /// Repository-relative path (or `path#symbol`) in `commit` that provided the evidence.
    pub evidence_path: String,
    /// True when `commit` is a merge commit (two or more parents).
    pub is_merge: bool,
    /// Always `false`: on-query computation never auto-confirms.
    pub auto_confirmed: bool,
    /// Always `"proposed"`: confirmation requires explicit human conversation basis.
    pub status: &'static str,
    /// `false` in a shallow clone or when `repo_id` is `None`.
    pub confirmable: bool,
}

/// Result of an on-query commit/merge history lookup for a target anchor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitRelationQuery {
    /// Normalized target anchor.
    pub target: String,
    /// Stable repository id (first commit hash); `None` in a shallow clone or empty repo.
    pub repo_id: Option<String>,
    /// True when the repository is a shallow clone (confirmation is forbidden).
    pub shallow: bool,
    /// Always `false`: on-query computation never auto-confirms.
    pub auto_confirmed: bool,
    /// `false` in a shallow clone or when `repo_id` is `None`.
    pub confirmable: bool,
    /// Number of commits inspected in the queried range.
    pub commits_scanned: usize,
    /// Candidate relations in deterministic order.
    pub relations: Vec<CommitRelation>,
}

struct CommitMeta {
    oid: String,
    parents: Vec<String>,
}

struct ChangedFile {
    status: char,
    old_path: Option<String>,
    path: String,
}

fn resolve_commit(root: &str, rev: &str) -> Result<String, String> {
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

fn shallow_boundaries(root: &str) -> HashSet<String> {
    let Ok(out) = git(root, &["rev-parse", "--git-path", "shallow"], None) else {
        return HashSet::new();
    };
    let Ok(rel) = std::str::from_utf8(&out) else {
        return HashSet::new();
    };
    let rel = rel.trim();
    if rel.is_empty() {
        return HashSet::new();
    }
    let path = Path::new(root).join(rel);
    let Ok(text) = std::fs::read_to_string(path) else {
        return HashSet::new();
    };
    text.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect()
}

fn list_commits(root: &str, from_oid: Option<&str>, to_oid: &str, max_commits: usize) -> Result<Vec<CommitMeta>, String> {
    if max_commits == 0 {
        return Ok(Vec::new());
    }
    let range = match from_oid {
        Some(f) => format!("{f}..{to_oid}"),
        None => to_oid.to_string(),
    };
    let max_arg = max_commits.to_string();
    let out = git(root, &["rev-list", "--topo-order", "--parents", "-n", &max_arg, "--end-of-options", &range, "--"], None)?;
    let text = std::str::from_utf8(&out).map_err(|e| e.to_string())?;
    let mut commits = Vec::new();
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let Some(oid) = parts.next() else { continue };
        let parents = parts.map(str::to_string).collect();
        commits.push(CommitMeta { oid: oid.to_string(), parents });
    }
    Ok(commits)
}

fn parse_name_status_z(data: &[u8]) -> Result<Vec<ChangedFile>, String> {
    let mut fields = data.split(|&b| b == 0).peekable();
    let mut out = Vec::new();
    while let Some(raw_status) = fields.next() {
        if raw_status.is_empty() {
            continue;
        }
        let status_str = std::str::from_utf8(raw_status).map_err(|e| e.to_string())?;
        let status = status_str.chars().next().ok_or("empty diff status")?;
        if status == 'R' || status == 'C' {
            let old_bytes = fields.next().ok_or("missing rename/copy source path")?;
            let new_bytes = fields.next().ok_or("missing rename/copy destination path")?;
            let old_path = std::str::from_utf8(old_bytes).map_err(|e| e.to_string())?.to_string();
            let path = std::str::from_utf8(new_bytes).map_err(|e| e.to_string())?.to_string();
            out.push(ChangedFile { status, old_path: Some(old_path), path });
        } else {
            let path_bytes = fields.next().ok_or("missing diff path")?;
            let path = std::str::from_utf8(path_bytes).map_err(|e| e.to_string())?.to_string();
            out.push(ChangedFile { status, old_path: None, path });
        }
    }
    Ok(out)
}

fn changed_files(root: &str, commit: &CommitMeta, shallow_set: &HashSet<String>) -> Result<Vec<ChangedFile>, String> {
    let raw = if let Some(p1) = commit.parents.first() {
        // For both regular commits (1 parent) and merges (2+ parents), diff against the first parent
        // shows the net file changes introduced into the target line of history.
        git(root, &["diff-tree", "--no-commit-id", "--no-ext-diff", "--no-textconv", "-r", "--name-status", "-z", "-M", p1, &commit.oid, "--"], None)?
    } else if shallow_set.contains(&commit.oid) {
        // A shallow boundary commit has truncated parents locally; never fabricate a root-addition diff.
        return Ok(Vec::new());
    } else {
        git(root, &["diff-tree", "--root", "--no-commit-id", "--no-ext-diff", "--no-textconv", "-r", "--name-status", "-z", &commit.oid, "--"], None)?
    };
    parse_name_status_z(&raw)
}

fn tree_files(root: &str, oid: &str) -> Result<HashSet<String>, String> {
    let data = git(root, &["ls-tree", "-rz", "--name-only", "--full-tree", oid], None)?;
    let mut files = HashSet::new();
    for raw in data.split(|&b| b == 0).filter(|s| !s.is_empty()) {
        let path = std::str::from_utf8(raw).map_err(|e| e.to_string())?;
        files.insert(path.to_string());
    }
    Ok(files)
}

fn read_blob_text(
    root: &str,
    oid: &str,
    path: &str,
    cache: &mut HashMap<(String, String), Option<String>>,
) -> Result<Option<String>, String> {
    let key = (oid.to_string(), path.to_string());
    if let Some(cached) = cache.get(&key) {
        return Ok(cached.clone());
    }
    let entry = git(root, &["ls-tree", "-zl", oid, "--", path], None)?;
    let Some(row) = entry.split(|&b| b == 0).find(|s| !s.is_empty()) else {
        cache.insert(key, None);
        return Ok(None);
    };
    let (meta, _) = std::str::from_utf8(row).map_err(|e| e.to_string())?.split_once('\t').ok_or("invalid ls-tree row")?;
    let mut cols = meta.split_whitespace();
    let mode = cols.next();
    if cols.next() != Some("blob") || mode == Some("120000") {
        cache.insert(key, None);
        return Ok(None);
    }
    let blob_oid = cols.next().ok_or("missing blob id")?;
    if !is_hex_oid(blob_oid) {
        return Err("invalid blob id".into());
    }
    let size: u64 = cols.next().ok_or("missing blob size")?.parse().map_err(|_| "invalid blob size")?;
    if size > MAX_PARSE_BYTES {
        cache.insert(key, None);
        return Ok(None);
    }
    let data = git(root, &["cat-file", "blob", blob_oid], None)?;
    if data[..data.len().min(8192)].contains(&0) {
        cache.insert(key, None);
        return Ok(None);
    }
    let text = String::from_utf8_lossy(&data).into_owned();
    cache.insert(key, Some(text.clone()));
    Ok(Some(text))
}

fn is_verification_path(path: &str) -> bool {
    if !lang_of(path).map(parsed_lang).unwrap_or(false) {
        return false;
    }
    let name = basename(path).to_ascii_lowercase();
    let stem = name.rsplit_once('.').map(|(s, _)| s).unwrap_or(&name);
    if stem.ends_with(".test") || stem.ends_with(".spec") || stem.ends_with("_test") {
        return true;
    }
    if name.starts_with("test_") || name.starts_with("verify-") || name.starts_with("verify_") {
        return true;
    }
    dirname(path).split('/').any(|seg| matches!(seg, "test" | "tests" | "__tests__"))
}

fn path_matches_target(path: &str, target_path: &str) -> bool {
    if target_path.is_empty() {
        return true;
    }
    path == target_path || (path.starts_with(target_path) && path.as_bytes().get(target_path.len()) == Some(&b'/'))
}

fn extra_test_target(path: &str, files: &HashSet<String>) -> Option<String> {
    if let Some(t) = test_target(path, files) {
        return Some(t);
    }
    let (folder, name) = (dirname(path), basename(path));
    if let Some(stem) = name.strip_suffix("_test.go") {
        let candidate = if folder.is_empty() { format!("{stem}.go") } else { format!("{folder}/{stem}.go") };
        if candidate != path && files.contains(&candidate) {
            return Some(candidate);
        }
    }
    if let Some(stem) = name.strip_suffix("_test.rs") {
        let same = if folder.is_empty() { format!("{stem}.rs") } else { format!("{folder}/{stem}.rs") };
        if same != path && files.contains(&same) {
            return Some(same);
        }
        let parent = dirname(folder);
        let src_cand = if parent.is_empty() { format!("src/{stem}.rs") } else { format!("{parent}/src/{stem}.rs") };
        if files.contains(&src_cand) {
            return Some(src_cand);
        }
    }
    if basename(folder) == "tests" {
        if let Some(stem) = name.strip_suffix(".rs") {
            let parent = dirname(folder);
            let src_cand = if parent.is_empty() { format!("src/{stem}.rs") } else { format!("{parent}/src/{stem}.rs") };
            if files.contains(&src_cand) {
                return Some(src_cand);
            }
        }
    }
    None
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

fn path_ref_contains(haystack: &str, target_path: &str) -> bool {
    if target_path.is_empty() {
        return false;
    }
    let hb = haystack.as_bytes();
    let nlen = target_path.len();
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(target_path) {
        let abs = start + pos;
        let before_ok = abs == 0 || !matches!(hb[abs - 1], b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'_' | b'/' | b'-');
        let after_ok = abs + nlen == hb.len() || !matches!(hb[abs + nlen], b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'_' | b'.' | b'-' | b'/');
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

fn symbol_hash(text: &str, path: &str, sym: &str) -> Option<String> {
    let lang = lang_of(path).filter(|l| parsed_lang(l))?;
    symbols_in(text, lang, path).into_iter().find(|s| s.name == sym).map(|s| s.hash)
}

fn rust_crate_prefix(path: &str, marker: &str) -> Option<String> {
    if let Some(rest) = path.strip_prefix(marker) {
        if !rest.is_empty() {
            return Some(String::new());
        }
    }
    let needle = format!("/{marker}");
    path.find(&needle).map(|i| path[..i].to_string())
}

fn verification_covers_target(
    root: &str,
    oid: &str,
    vpath: &str,
    target_path: &str,
    target_symbol: Option<&str>,
    files: &HashSet<String>,
    blob_cache: &mut HashMap<(String, String), Option<String>>,
) -> Result<bool, String> {
    let mut covers_path = false;
    if vpath == target_path {
        covers_path = true;
    } else if let Some(impl_path) = extra_test_target(vpath, files) {
        if path_matches_target(&impl_path, target_path) {
            covers_path = true;
        }
    } else if target_symbol.is_none() && path_matches_target(vpath, target_path) {
        covers_path = true;
    }

    if !covers_path {
        if let Some(text) = read_blob_text(root, oid, vpath, blob_cache)? {
            if let Some(lang) = lang_of(vpath) {
                if matches!(lang, "js" | "ts" | "python") {
                    if imports_in(&text, lang, vpath, files).iter().any(|imp| path_matches_target(imp, target_path)) {
                        covers_path = true;
                    }
                }
            }
            if !covers_path && !target_path.is_empty() && path_ref_contains(&text, target_path) {
                covers_path = true;
            }
            if !covers_path && vpath.ends_with(".rs") && target_path.ends_with(".rs") {
                if let (Some(tp), Some(sp)) = (rust_crate_prefix(vpath, "tests/"), rust_crate_prefix(target_path, "src/")) {
                    if tp == sp {
                        if let Some(sym) = target_symbol {
                            covers_path = mentions_symbol(&text, sym);
                        } else {
                            let stem = basename(target_path).strip_suffix(".rs").unwrap_or("");
                            if !stem.is_empty() && !matches!(stem, "lib" | "main" | "mod") {
                                covers_path = word_contains(&text, stem);
                            }
                        }
                    }
                }
            }
        }
    }

    if !covers_path {
        return Ok(false);
    }

    if let Some(sym) = target_symbol {
        let Some(text) = read_blob_text(root, oid, vpath, blob_cache)? else {
            return Ok(false);
        };
        return Ok(mentions_symbol(&text, sym));
    }

    Ok(true)
}

/// Compute on-query `implemented_in` and `verified_by` candidate relations for `target`
/// across commits in `from..to` (or reachable from `to` when `from` is `None`).
///
/// Read-only: inspects immutable git commits/trees only, writes nothing to SQLite or disk,
/// never auto-confirms (`auto_confirmed: false`), and forbids confirmation in shallow clones.
pub fn commit_relations(
    root: &str,
    from: Option<&str>,
    to: &str,
    target: &str,
    limit: Option<usize>,
) -> Result<CommitRelationQuery, String> {
    let target = norm_path(target)?;
    let (target_path, target_symbol) = match target.split_once('#') {
        Some((f, s)) => {
            if f.is_empty() {
                return Err("symbol anchor requires a file path".into());
            }
            (f.to_string(), Some(s.to_string()))
        }
        None => (target.clone(), None),
    };

    let info = repo_id(root)?;
    let confirmable = !info.shallow && info.id.is_some();
    let to_oid = resolve_commit(root, to)?;
    let from_oid = match from {
        Some(rev) => Some(resolve_commit(root, rev)?),
        None => None,
    };

    let max_commits = limit.unwrap_or(DEFAULT_MAX_COMMITS);
    let commits = list_commits(root, from_oid.as_deref(), &to_oid, max_commits)?;
    let shallow_set = if info.shallow { shallow_boundaries(root) } else { HashSet::new() };

    let mut blob_cache: HashMap<(String, String), Option<String>> = HashMap::new();
    let mut relations = Vec::new();

    for commit in &commits {
        let changed = changed_files(root, commit, &shallow_set)?;
        if changed.is_empty() {
            continue;
        }
        let is_merge = commit.parents.len() >= 2;
        let mut hits: BTreeSet<(CommitRelationKind, String)> = BTreeSet::new();
        let mut cached_tree: Option<HashSet<String>> = None;

        for entry in &changed {
            // Deletions do not implement or verify an anchor.
            if entry.status == 'D' {
                continue;
            }
            if is_verification_path(&entry.path) {
                if cached_tree.is_none() {
                    cached_tree = Some(tree_files(root, &commit.oid)?);
                }
                let files = cached_tree.as_ref().unwrap();
                if verification_covers_target(
                    root,
                    &commit.oid,
                    &entry.path,
                    &target_path,
                    target_symbol.as_deref(),
                    files,
                    &mut blob_cache,
                )? {
                    hits.insert((CommitRelationKind::VerifiedBy, entry.path.clone()));
                }
            } else if let Some(sym) = target_symbol.as_deref() {
                if entry.path == target_path {
                    let new_hash = read_blob_text(root, &commit.oid, &entry.path, &mut blob_cache)?
                        .and_then(|t| symbol_hash(&t, &entry.path, sym));
                    if let Some(nh) = new_hash {
                        let old_hash = match commit.parents.first() {
                            Some(p1) => {
                                let prev_path = entry.old_path.as_deref().unwrap_or(&entry.path);
                                read_blob_text(root, p1, prev_path, &mut blob_cache)?
                                    .and_then(|t| symbol_hash(&t, prev_path, sym))
                            }
                            None => None,
                        };
                        if old_hash.as_deref() != Some(nh.as_str()) {
                            hits.insert((CommitRelationKind::ImplementedIn, format!("{target_path}#{sym}")));
                        }
                    }
                }
            } else if path_matches_target(&entry.path, &target_path) {
                hits.insert((CommitRelationKind::ImplementedIn, entry.path.clone()));
            }
        }

        for (relation, evidence_path) in hits {
            relations.push(CommitRelation {
                source: target.clone(),
                commit: commit.oid.clone(),
                relation,
                evidence_path,
                is_merge,
                auto_confirmed: false,
                status: "proposed",
                confirmable,
            });
        }
    }

    Ok(CommitRelationQuery {
        target,
        repo_id: info.id,
        shallow: info.shallow,
        auto_confirmed: false,
        confirmable,
        commits_scanned: commits.len(),
        relations,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verification_path_classification() {
        assert!(is_verification_path("src/a.test.mjs"));
        assert!(is_verification_path("src/a.spec.ts"));
        assert!(is_verification_path("pkg/test_mod.py"));
        assert!(is_verification_path("pkg/mod_test.py"));
        assert!(is_verification_path("pkg/mod_test.go"));
        assert!(is_verification_path("scripts/verify-alpha.mjs"));
        assert!(is_verification_path("scripts/verify_gate.sh"));
        assert!(is_verification_path("core/tests/commit_relations.rs"));
        assert!(!is_verification_path("src/a.mjs"));
        assert!(!is_verification_path("README.md"));
        assert!(!is_verification_path("docs/test_notes.md"));
        assert!(!is_verification_path("tests/fixture.json"));
    }

    #[test]
    fn word_and_path_boundaries() {
        assert!(word_contains("import { alpha } from './a.mjs'", "alpha"));
        assert!(!word_contains("const alphabet = 1", "alpha"));
        assert!(mentions_symbol("const s = new Store(); s.add_note('x')", "Store.add_note"));
        assert!(!mentions_symbol("const s = new Store(); s.get_note('x')", "Store.add_note"));
        assert!(path_ref_contains("node src/a.mjs --check", "src/a.mjs"));
        assert!(!path_ref_contains("node src/a.mjs.bak", "src/a.mjs"));
        assert!(!path_ref_contains("node other/src/a.mjs", "src/a.mjs"));
    }

    #[test]
    fn parse_name_status_z_handles_modifies_and_renames() {
        let raw = b"M\0src/a.mjs\0R100\0src/old.mjs\0src/new.mjs\0D\0src/gone.mjs\0";
        let got = parse_name_status_z(raw).unwrap();
        assert_eq!(got.len(), 3);
        assert_eq!((got[0].status, got[0].old_path.as_deref(), got[0].path.as_str()), ('M', None, "src/a.mjs"));
        assert_eq!((got[1].status, got[1].old_path.as_deref(), got[1].path.as_str()), ('R', Some("src/old.mjs"), "src/new.mjs"));
        assert_eq!((got[2].status, got[2].old_path.as_deref(), got[2].path.as_str()), ('D', None, "src/gone.mjs"));
    }
}
