//! Deterministic structure of one git checkout: folders, files (with blob hashes), symbols, imports, tests.
//! A port of the Python v0 (plugins/code-map/code_map/scan.py). Differences: JS/TS/Python/Rust symbols come from
//! tree-sitter (exact spans) instead of regex plus indentation; Go and shell keep the regex rules.

use crate::store::{Applied, Edge, NodeRow, Store, EXTRACTOR};
use crate::symbols;
use regex::Regex;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::OnceLock;

mod commits;
mod moves;
pub use commits::{commit_relations, CommitRelation, CommitRelationKind, CommitRelationQuery, DEFAULT_MAX_COMMITS};
pub use moves::anchor_moves;

pub const MAX_PARSE_BYTES: u64 = 1_000_000;
pub const MAX_UNTRACKED: usize = 2000;
const JS_EXTS: [&str; 8] = [".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".mts", ".cts"];

pub struct RepoInfo {
    pub root: String,
    pub common: String,
    pub head: Option<String>,
    pub branch: Option<String>,
}

/// Python v0 gives every git call 60 s; a hung git must not hang the MCP server.
pub const GIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

pub fn git(cwd: &str, args: &[&str], stdin: Option<Vec<u8>>) -> Result<Vec<u8>, String> {
    git_with_config(cwd, args, stdin, &[])
}

pub fn git_with_config(cwd: &str, args: &[&str], stdin: Option<Vec<u8>>, extra_config: &[(&str, &str)]) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(cwd)
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "protocol.file.allow=never",
            "-c",
            "core.pager=cat",
            "-c",
            "diff.external=",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0");
    if !extra_config.is_empty() {
        let mut count: usize = std::env::var("GIT_CONFIG_COUNT")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(0);
        for &(key, value) in extra_config {
            if key.is_empty() || key.contains('\0') || value.contains('\0') {
                continue;
            }
            cmd.env(format!("GIT_CONFIG_KEY_{count}"), key);
            cmd.env(format!("GIT_CONFIG_VALUE_{count}"), value);
            count += 1;
        }
        cmd.env("GIT_CONFIG_COUNT", count.to_string());
    }
    let mut child = cmd
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("git: {e}"))?;
    // stdin, stdout and stderr each on their own thread, so large input and output cannot block each other
    let writer = stdin.map(|data| {
        let mut pipe = child.stdin.take().expect("stdin piped");
        std::thread::spawn(move || {
            let _ = pipe.write_all(&data);
        })
    });
    let mut out_pipe = child.stdout.take().expect("stdout piped");
    let mut err_pipe = child.stderr.take().expect("stderr piped");
    let out_reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = out_pipe.read_to_end(&mut out);
        out
    });
    let err_reader = std::thread::spawn(move || {
        let mut err = Vec::new();
        let _ = err_pipe.read_to_end(&mut err);
        err
    });
    let started = std::time::Instant::now();
    let mut pause = std::time::Duration::from_micros(200);
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if started.elapsed() > GIT_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("git {} timed out after {} s", args.first().unwrap_or(&""), GIT_TIMEOUT.as_secs()));
            }
            None => {
                std::thread::sleep(pause);
                pause = (pause * 2).min(std::time::Duration::from_millis(5));
            }
        }
    };
    let out = out_reader.join().unwrap_or_default();
    let err = err_reader.join().unwrap_or_default();
    if let Some(w) = writer {
        let _ = w.join();
    }
    if !status.success() {
        let msg: String = String::from_utf8_lossy(&err).trim().chars().take(300).collect();
        return Err(msg);
    }
    Ok(out)
}

pub(crate) fn is_hex_oid(s: &str) -> bool {
    s.len() >= 40 && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// POSIX-accurate realpath with non-existent tail preservation and symlink-loop protection.
/// Resolves components left-to-right so `symlink/..` resolves against the symlink target, not lexically.
pub(crate) fn resolve_path_preserving_tail(path: &str) -> Option<String> {
    if path.is_empty() || path.contains('\0') || !path.starts_with('/') {
        return None;
    }
    let mut queue: std::collections::VecDeque<String> = path
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .map(str::to_string)
        .collect();
    let mut resolved: Vec<String> = Vec::new();
    let mut hops = 0usize;
    const MAX_SYMLINK_HOPS: usize = 40;

    while let Some(comp) = queue.pop_front() {
        if comp == ".." {
            resolved.pop();
            continue;
        }
        let mut candidate = std::path::PathBuf::from("/");
        for seg in &resolved {
            candidate.push(seg);
        }
        candidate.push(&comp);
        if let Ok(meta) = std::fs::symlink_metadata(&candidate) {
            if meta.file_type().is_symlink() {
                hops += 1;
                if hops > MAX_SYMLINK_HOPS {
                    return None;
                }
                let target = std::fs::read_link(&candidate).ok()?;
                let target_str = target.to_string_lossy();
                if target_str.contains('\0') {
                    return None;
                }
                if target.is_absolute() {
                    resolved.clear();
                }
                let target_comps: Vec<String> = target_str
                    .split('/')
                    .filter(|s| !s.is_empty() && *s != ".")
                    .map(str::to_string)
                    .collect();
                for seg in target_comps.into_iter().rev() {
                    queue.push_front(seg);
                }
                continue;
            }
        }
        resolved.push(comp);
    }
    Some(format!("/{}", resolved.join("/")))
}

/// Verify `rel` is a normalized relative path pointing to a regular (non-symlink) file strictly inside `root`.
pub(crate) fn safe_repo_file_path(root: &str, rel: &str) -> Option<std::path::PathBuf> {
    if rel.is_empty() || rel.contains('\0') {
        return None;
    }
    let rel_path = std::path::Path::new(rel);
    if !rel_path.components().all(|c| matches!(c, std::path::Component::Normal(_))) {
        return None;
    }
    let canon_root = std::fs::canonicalize(root).ok()?;
    let full = canon_root.join(rel_path);
    let lmeta = std::fs::symlink_metadata(&full).ok()?;
    if !lmeta.file_type().is_file() {
        return None;
    }
    let canon_full = std::fs::canonicalize(&full).ok()?;
    if canon_full == canon_root || !canon_full.starts_with(&canon_root) {
        return None;
    }
    Some(canon_full)
}

fn c_quote_git_path(path: &str) -> String {
    let needs_quote = path.starts_with('"')
        || path.bytes().any(|b| matches!(b, b'"' | b'\\' | b'\n' | b'\r' | b'\t') || b < 0x20 || b == 0x7f);
    if !needs_quote {
        return path.to_string();
    }
    let mut out = String::with_capacity(path.len() + 4);
    out.push('"');
    for ch in path.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 || c as u32 == 0x7f => {
                out.push_str(&format!("\\{:03o}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn real(path: &str) -> String {
    std::fs::canonicalize(path).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| path.to_string())
}

fn trimmed(bytes: Vec<u8>) -> String {
    String::from_utf8_lossy(&bytes).trim().to_string()
}

/// The branch HEAD names, read from the HEAD file (saves a git call per hook); None when detached. Anything unusual
/// (a ref outside refs/heads, the reftable placeholder) asks git, like the Python v0 always does.
fn branch_of(root: &str, git_dir: &str) -> Option<String> {
    let head = std::fs::read_to_string(format!("{git_dir}/HEAD")).ok();
    match head.as_deref().map(str::trim) {
        Some(h) if !h.starts_with("ref:") && h.len() >= 40 && h.chars().all(|c| c.is_ascii_hexdigit()) => None,
        Some(h) => match h.strip_prefix("ref:").map(str::trim).and_then(|r| r.strip_prefix("refs/heads/")) {
            Some(name) if !name.is_empty() && name != ".invalid" => Some(name.to_string()),
            _ => git(root, &["symbolic-ref", "-q", "--short", "HEAD"], None).ok().map(trimmed).filter(|s| !s.is_empty()),
        },
        None => git(root, &["symbolic-ref", "-q", "--short", "HEAD"], None).ok().map(trimmed).filter(|s| !s.is_empty()),
    }
}

/// The checkout that contains cwd, or an error when it is not in one. Two git calls (Python v0: four).
pub fn repo_info(cwd: &str) -> Result<RepoInfo, String> {
    let cwd = if cwd.is_empty() { std::env::current_dir().map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| ".".into()) } else { cwd.to_string() };
    let out = String::from_utf8_lossy(&git(&cwd, &["rev-parse", "--show-toplevel", "--path-format=absolute", "--git-common-dir", "--git-dir"], None)?).into_owned();
    let mut lines = out.lines().map(str::trim);
    let (Some(root), Some(common), Some(git_dir)) = (lines.next(), lines.next(), lines.next()) else {
        return Err("git rev-parse gave no repository".into());
    };
    let head = git(root, &["rev-parse", "--verify", "-q", "HEAD"], None).ok().map(trimmed).filter(|s| !s.is_empty());
    let branch = branch_of(root, git_dir);
    Ok(RepoInfo { root: real(root), common: real(common), head, branch })
}

/// The repository's stable id for concept-code links (design §14.7, owner decision 2026-11-29: the first commit).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoId {
    /// The first commit; the smallest hash when merged histories have several. None in a shallow clone (its "first"
    /// commit is only the clone boundary, so the same repository would get another id) or without commits.
    pub id: Option<String>,
    pub shallow: bool,
    pub root_commits: usize,
}

pub fn repo_id(root: &str) -> Result<RepoId, String> {
    let shallow = git(root, &["rev-parse", "--is-shallow-repository"], None)?;
    let shallow = trimmed(shallow) == "true";
    let roots: Vec<String> = match git(root, &["rev-list", "--max-parents=0", "HEAD"], None) {
        Ok(out) => String::from_utf8_lossy(&out).split_whitespace().map(str::to_string).collect(),
        Err(_) => vec![], // no commits yet
    };
    let id = if shallow { None } else { roots.iter().min().cloned() };
    Ok(RepoId { id, shallow, root_commits: roots.len() })
}

/// The map lives inside the shared git dir: never committed, invisible to git status, shared by the repo's worktrees.
pub fn db_path(info: &RepoInfo) -> String {
    match std::env::var("CODE_MAP_DB") {
        Ok(v) if !v.is_empty() => v,
        _ => format!("{}/code-map/map.sqlite", info.common),
    }
}

fn split_z(data: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(data).split('\0').filter(|p| !p.is_empty()).map(str::to_string).collect()
}

pub struct FileEntry {
    pub path: String,
    pub blob: Option<String>,
    pub tracked: bool,
    pub link: bool,
    pub size: Option<i64>,
}

/// Disable any configured filter/diff external drivers (including subsections containing '=')
/// via GIT_CONFIG_KEY_N / GIT_CONFIG_VALUE_N environment overrides.
fn neutralized_filter_config(root: &str) -> Vec<(String, String)> {
    let Ok(out) = git(
        root,
        &[
            "config",
            "-z",
            "--name-only",
            "--get-regexp",
            r"^(filter|diff)\..*\.(clean|smudge|process|textconv|command|required)$",
        ],
        None,
    ) else {
        return Vec::new();
    };
    let mut seen: HashSet<String> = HashSet::new();
    let mut overrides: Vec<(String, String)> = Vec::new();
    for raw in out.split(|&b| b == 0) {
        let key = String::from_utf8_lossy(raw).trim().to_string();
        if key.is_empty() || !seen.insert(key.clone()) {
            continue;
        }
        let val = if key.ends_with(".required") { "false".to_string() } else { String::new() };
        overrides.push((key, val));
    }
    overrides
}

/// Tracked files with their index blob (working blob when changed), plus untracked files git does not ignore.
pub fn list_files(root: &str) -> Result<Vec<FileEntry>, String> {
    let mut entries: BTreeMap<String, FileEntry> = BTreeMap::new();
    for item in split_z(&git(root, &["ls-files", "-s", "-z"], None)?) {
        let Some((meta, path)) = item.split_once('\t') else { continue };
        let parts: Vec<&str> = meta.split(' ').collect();
        if parts.len() < 3 {
            continue;
        }
        let (mode, blob) = (parts[0], parts[1]);
        if mode == "160000" || entries.contains_key(path) {
            continue;
        }
        entries.insert(path.to_string(), FileEntry { path: path.to_string(), blob: Some(blob.to_string()), tracked: true, link: mode == "120000", size: None });
    }
    let filter_overrides = neutralized_filter_config(root);
    let override_refs: Vec<(&str, &str)> = filter_overrides.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let changed: HashSet<String> = split_z(&git_with_config(
        root,
        &["diff-files", "--no-ext-diff", "--no-textconv", "--name-only", "-z"],
        None,
        &override_refs,
    )?)
    .into_iter()
    .collect();
    let untracked = split_z(&git(root, &["ls-files", "-o", "--exclude-standard", "-z"], None)?);
    for path in untracked.into_iter().take(MAX_UNTRACKED) {
        entries.insert(path.clone(), FileEntry { path, blob: None, tracked: false, link: false, size: None });
    }
    let mut rehash: Vec<String> = Vec::new();
    let mut drop_paths = Vec::new();
    let canon_root = std::fs::canonicalize(root).ok();
    for (path, entry) in entries.iter_mut() {
        let full = format!("{root}/{path}");
        let lmeta = std::fs::symlink_metadata(&full);
        let Ok(lmeta) = lmeta else {
            drop_paths.push(path.clone());
            continue;
        };
        let ftype = lmeta.file_type();
        if ftype.is_symlink() {
            entry.link = true;
            entry.size = i64::try_from(lmeta.len()).ok();
            continue;
        }
        if !ftype.is_file() {
            drop_paths.push(path.clone());
            continue;
        }
        entry.size = i64::try_from(lmeta.len()).ok();
        if changed.contains(path) || !entry.tracked {
            let inside_root = match (&canon_root, std::fs::canonicalize(&full)) {
                (Some(cr), Ok(cf)) => cf != *cr && cf.starts_with(cr),
                _ => false,
            };
            if !inside_root {
                entry.link = true;
                continue;
            }
            rehash.push(path.clone());
        }
    }
    for path in drop_paths {
        entries.remove(&path);
    }
    if !rehash.is_empty() {
        let mut input = String::new();
        for p in &rehash {
            input.push_str(&c_quote_git_path(p));
            input.push('\n');
        }
        let out = git(root, &["hash-object", "--no-filters", "--stdin-paths"], Some(input.into_bytes()))?;
        let text = String::from_utf8_lossy(&out).into_owned();
        let blobs: Vec<&str> = text.split_whitespace().collect();
        if blobs.len() != rehash.len() {
            return Err(format!("git hash-object returned {} hashes for {} paths", blobs.len(), rehash.len()));
        }
        for (path, blob) in rehash.iter().zip(blobs) {
            if let Some(entry) = entries.get_mut(path) {
                entry.blob = Some(blob.to_string());
            }
        }
    }
    Ok(entries.into_values().collect())
}

// ---- small posixpath helpers (same results as Python's posixpath for the relative paths used here) ----

pub fn dirname(path: &str) -> &str {
    match path.rfind('/') {
        Some(i) => {
            let head = &path[..i];
            let stripped = head.trim_end_matches('/');
            if stripped.is_empty() && !head.is_empty() { "/" } else { stripped }
        }
        None => "",
    }
}

pub fn basename(path: &str) -> &str {
    match path.rfind('/') {
        Some(i) => &path[i + 1..],
        None => path,
    }
}

fn join(a: &str, b: &str) -> String {
    if b.starts_with('/') || a.is_empty() {
        b.to_string()
    } else if a.ends_with('/') {
        format!("{a}{b}")
    } else {
        format!("{a}/{b}")
    }
}

fn normpath(path: &str) -> String {
    if path.is_empty() {
        return ".".into();
    }
    let absolute = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for comp in path.split('/') {
        if comp.is_empty() || comp == "." {
            continue;
        }
        if comp == ".." {
            if parts.last().map(|p| *p != "..").unwrap_or(false) {
                parts.pop();
            } else if !absolute {
                parts.push("..");
            }
            continue;
        }
        parts.push(comp);
    }
    let body = parts.join("/");
    if absolute {
        format!("/{body}")
    } else if body.is_empty() {
        ".".into()
    } else {
        body
    }
}

fn splitext_ext(path: &str) -> &str {
    let name = basename(path);
    let rest = name.trim_start_matches('.');
    let offset = name.len() - rest.len();
    match rest.rfind('.') {
        Some(i) => &name[offset + i..],
        None => "",
    }
}

pub fn lang_of(path: &str) -> Option<&'static str> {
    let ext = splitext_ext(path).to_lowercase();
    Some(match ext.as_str() {
        ".js" | ".mjs" | ".cjs" | ".jsx" => "js",
        ".ts" | ".tsx" | ".mts" | ".cts" => "ts",
        ".py" => "python",
        ".go" => "go",
        ".rs" => "rust",
        ".sh" | ".bash" => "shell",
        ".md" => "markdown",
        ".json" => "json",
        ".css" => "css",
        ".html" => "html",
        ".sql" => "sql",
        ".toml" => "toml",
        ".yaml" | ".yml" => "yaml",
        _ => return None,
    })
}

pub(crate) fn parsed_lang(lang: &str) -> bool {
    matches!(lang, "js" | "ts" | "python" | "go" | "rust" | "shell")
}

pub fn read_text(root: &str, path: &str, size: Option<i64>) -> Option<String> {
    let size = size?;
    if size < 0 || size as u64 > MAX_PARSE_BYTES {
        return None;
    }
    let safe_path = safe_repo_file_path(root, path)?;
    let file = std::fs::File::open(safe_path).ok()?;
    let mut data = Vec::new();
    file.take(MAX_PARSE_BYTES + 1).read_to_end(&mut data).ok()?;
    if data.len() as u64 > MAX_PARSE_BYTES {
        return None;
    }
    if data[..data.len().min(8192)].contains(&0) {
        return None;
    }
    Some(String::from_utf8_lossy(&data).into_owned())
}

// ---- regex symbols for the languages tree-sitter does not cover here (go, shell): same rules as Python v0 ----

fn regex_rules(lang: &str) -> &'static [Regex] {
    static GO: OnceLock<Vec<Regex>> = OnceLock::new();
    static SHELL: OnceLock<Vec<Regex>> = OnceLock::new();
    match lang {
        "go" => GO.get_or_init(|| {
            vec![Regex::new(r"(?m)^func\s+(?:\([^)]*\)\s*)?([\p{L}_]\w*)").unwrap(), Regex::new(r"(?m)^type\s+([\p{L}_]\w*)").unwrap()]
        }),
        "shell" => SHELL.get_or_init(|| vec![Regex::new(r"(?m)^(?:function\s+)?([\p{L}_][\w]*)\s*\(\)\s*\{").unwrap()]),
        _ => &[],
    }
}

fn indent_of(line: &str) -> usize {
    line.len() - line.trim_start_matches([' ', '\t']).len()
}

fn block_end(lines: &[&str], start: usize, indent: usize, lang: &str) -> usize {
    let mut last = start;
    for (i, line) in lines.iter().enumerate().skip(start + 1) {
        let stripped = line.trim();
        if stripped.is_empty() {
            continue;
        }
        let ind = indent_of(line);
        if lang == "python" && stripped.starts_with('#') && ind <= indent {
            continue;
        }
        if ind <= indent {
            if lang != "python" && ind == indent && stripped.starts_with('}') {
                return i;
            }
            return last;
        }
        last = i;
    }
    last
}

fn regex_symbols(text: &str, lang: &str) -> Vec<symbols::Symbol> {
    let mut found: Vec<(String, usize)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for pattern in regex_rules(lang) {
        for caps in pattern.captures_iter(text) {
            let m = caps.get(1).unwrap();
            let name = m.as_str().to_string();
            if !seen.contains(&name) {
                let line = text[..caps.get(0).unwrap().start()].matches('\n').count();
                seen.insert(name.clone());
                found.push((name, line));
            }
            if found.len() >= symbols::MAX_SYMBOLS_PER_FILE {
                break;
            }
        }
    }
    let lines: Vec<&str> = text.split('\n').collect();
    found.sort_by(|a, b| (a.1, &a.0).cmp(&(b.1, &b.0)));
    let mut out: Vec<symbols::Symbol> = found
        .into_iter()
        .map(|(name, start)| {
            let end = block_end(&lines, start, 0, lang);
            symbols::Symbol { name, line: start + 1, end: end + 1, parent: None, hash: symbols::span_hash(&lines, start, end, &[]) }
        })
        .collect();
    out.truncate(symbols::MAX_SYMBOLS_PER_FILE);
    out
}

pub fn symbols_in(text: &str, lang: &str, path: &str) -> Vec<symbols::Symbol> {
    if symbols::supported(lang) {
        symbols::extract(text, lang, path).unwrap_or_default()
    } else {
        regex_symbols(text, lang)
    }
}

pub fn symbol_nodes(path: &str, lang: &str, tracked: bool, text: &str) -> Vec<NodeRow> {
    symbols_in(text, lang, path)
        .into_iter()
        .map(|s| NodeRow {
            path: format!("{path}#{}", s.name),
            kind: "symbol".into(),
            name: s.name,
            parent: match s.parent {
                Some(p) => format!("{path}#{p}"),
                None => path.to_string(),
            },
            blob: Some(s.hash),
            lang: Some(lang.to_string()),
            size: None,
            line: Some(s.line as i64),
            end_line: Some(s.end as i64),
            tracked,
        })
        .collect()
}

// ---- imports and tests ----

fn js_import_rules() -> &'static [Regex] {
    static R: OnceLock<Vec<Regex>> = OnceLock::new();
    R.get_or_init(|| {
        vec![
            Regex::new(r#"(?m)(?:^|[^\w$.])(?:import|export)\s[^'"`;]*?\sfrom\s*['"]([^'"\n]+)['"]"#).unwrap(),
            Regex::new(r#"(?m)(?:^|[^\w$.])import\s*['"]([^'"\n]+)['"]"#).unwrap(),
            Regex::new(r#"(?:^|[^\w$.])(?:require|import)\s*\(\s*['"]([^'"\n]+)['"]\s*\)"#).unwrap(),
        ]
    })
}

fn py_import_rules() -> &'static [Regex] {
    static R: OnceLock<Vec<Regex>> = OnceLock::new();
    R.get_or_init(|| vec![Regex::new(r"(?m)^\s*from\s+(\.*[\w.]*)\s+import\s").unwrap(), Regex::new(r"(?m)^\s*import\s+([\w.]+)").unwrap()])
}

fn resolve_js(spec: &str, src: &str, files: &HashSet<String>) -> Option<String> {
    let spec = spec.split('?').next().unwrap_or("").split('#').next().unwrap_or("");
    if !spec.starts_with("./") && !spec.starts_with("../") {
        return None;
    }
    let base = normpath(&join(dirname(src), spec));
    if base.starts_with("..") {
        return None;
    }
    let mut candidates = vec![base.clone()];
    for ext in JS_EXTS.iter().chain([".json"].iter()) {
        candidates.push(format!("{base}{ext}"));
    }
    for ext in JS_EXTS {
        candidates.push(format!("{base}/index{ext}"));
    }
    if let Some(stem) = base.strip_suffix(".js") {
        candidates.push(format!("{stem}.ts"));
        candidates.push(format!("{stem}.tsx"));
    }
    candidates.into_iter().find(|c| files.contains(c))
}

fn resolve_py(module: &str, src: &str, files: &HashSet<String>) -> Option<String> {
    let stem = if module.starts_with('.') {
        let rest = module.trim_start_matches('.');
        let dots = module.len() - rest.len();
        let mut base = dirname(src).to_string();
        for _ in 0..dots.saturating_sub(1) {
            base = dirname(&base).to_string();
        }
        if rest.is_empty() { base } else { join(&base, &rest.replace('.', "/")) }
    } else {
        module.replace('.', "/")
    };
    for candidate in [format!("{stem}.py"), join(&stem, "__init__.py")] {
        let candidate = normpath(&candidate);
        if files.contains(&candidate) {
            return Some(candidate);
        }
    }
    None
}

pub fn imports_in(text: &str, lang: &str, src: &str, files: &HashSet<String>) -> Vec<String> {
    let mut out: BTreeSet<String> = BTreeSet::new();
    let (rules, resolve): (&[Regex], fn(&str, &str, &HashSet<String>) -> Option<String>) = match lang {
        "js" | "ts" => (js_import_rules(), resolve_js),
        "python" => (py_import_rules(), resolve_py),
        _ => return vec![],
    };
    for pattern in rules {
        for caps in pattern.captures_iter(text) {
            if let Some(dst) = resolve(caps.get(1).unwrap().as_str(), src, files) {
                if dst != src {
                    out.insert(dst);
                }
            }
        }
    }
    out.into_iter().collect()
}

fn test_rules() -> &'static (Regex, Regex) {
    static R: OnceLock<(Regex, Regex)> = OnceLock::new();
    R.get_or_init(|| {
        (
            Regex::new(r"^(?P<stem>.+)\.(?:test|spec)(?P<ext>\.(?:m?[jt]sx?|cjs|cts|mts))$").unwrap(),
            Regex::new(r"^(?:test_(?P<a>.+)|(?P<b>.+)_test)\.py$").unwrap(),
        )
    })
}

pub fn test_target(path: &str, files: &HashSet<String>) -> Option<String> {
    let (folder, name) = (dirname(path), basename(path));
    let (js, py) = test_rules();
    if let Some(caps) = js.captures(name) {
        let stem = &caps["stem"];
        let mut places = vec![folder.to_string()];
        if matches!(basename(folder), "__tests__" | "test" | "tests") {
            places.push(dirname(folder).to_string());
        }
        for place in &places {
            for ext in std::iter::once(&caps["ext"]).chain(JS_EXTS.iter().copied()) {
                let candidate = join(place, &format!("{stem}{ext}"));
                if candidate != path && files.contains(&candidate) {
                    return Some(candidate);
                }
            }
        }
        return None;
    }
    if let Some(caps) = py.captures(name) {
        let stem = caps.name("a").or_else(|| caps.name("b")).map(|m| m.as_str()).unwrap_or("");
        for place in [folder, dirname(folder)] {
            let candidate = join(place, &format!("{stem}.py"));
            if candidate != path && files.contains(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

// ---- one file after an edit ----

#[derive(Debug)]
pub struct Refreshed {
    pub ids: Vec<String>,
    pub changed: Vec<String>,
    pub file_changed: bool,
}

/// After an edit: re-read one file, swap in its nodes, and mark stale only the notes whose own lines changed. Notes on
/// the file itself go stale on any change; notes on a symbol go stale when its fingerprint changed or it is gone.
pub fn refresh_file(store: &mut Store, root: &str, rel: &str, session: Option<&str>) -> Result<Refreshed, String> {
    let rel = crate::notes::norm_path(rel)?;
    if rel.is_empty() || rel.contains('#') {
        return Err("refresh path must be a repository-relative file path".into());
    }
    let rel = rel.as_str();
    let old = store.file_nodes(root, rel)?;
    let mut nodes: Vec<NodeRow> = Vec::new();
    let mut edges: Vec<Edge> = Vec::new();
    let old_file = old.get(rel);
    let safe_meta = safe_repo_file_path(root, rel).and_then(|p| std::fs::symlink_metadata(p).ok().filter(|m| m.file_type().is_file()));
    let file_changed = match safe_meta {
        Some(meta) => {
            let blob = git(root, &["hash-object", "--no-filters", "--", rel], None).ok().map(trimmed).filter(|s| !s.is_empty());
            let lang = lang_of(rel);
            let size = i64::try_from(meta.len()).ok();
            let tracked = old_file.map(|f| f.tracked).unwrap_or(false);
            nodes.push(NodeRow {
                path: rel.to_string(),
                kind: "file".into(),
                name: basename(rel).to_string(),
                parent: dirname(rel).to_string(),
                blob: blob.clone(),
                lang: lang.map(str::to_string),
                size,
                line: None,
                end_line: None,
                tracked,
            });
            if let Some(lang) = lang.filter(|l| parsed_lang(l)) {
                if let Some(text) = read_text(root, rel, size) {
                    nodes.extend(symbol_nodes(rel, lang, tracked, &text));
                    let mut names = store.file_paths(root)?;
                    names.insert(rel.to_string());
                    edges = imports_in(&text, lang, rel, &names).into_iter().map(|dst| Edge { src: rel.to_string(), dst, kind: "imports".into() }).collect();
                }
            }
            old_file.map(|f| f.blob != blob).unwrap_or(true)
        }
        None => true,
    };
    let now: std::collections::HashMap<&str, &NodeRow> = nodes.iter().map(|n| (n.path.as_str(), n)).collect();
    let mut changed: Vec<String> = old
        .iter()
        .filter(|(p, row)| row.kind == "symbol" && now.get(p.as_str()).map(|n| n.blob != row.blob).unwrap_or(true))
        .map(|(p, _)| p.clone())
        .collect();
    changed.sort();
    let mut paths: Vec<String> = if file_changed { vec![rel.to_string()] } else { vec![] };
    paths.extend(changed.iter().cloned());
    let ids = store.mark_paths_stale(root, &paths, session, Some(rel))?;
    store.replace_file_structure(root, rel, &nodes, &edges)?;
    Ok(Refreshed { ids, changed, file_changed })
}

// ---- the scan ----

#[derive(Debug)]
pub struct ScanResult {
    pub root: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub applied: Applied,
    pub parsed: usize,
    pub reused: usize,
    pub reanchored: usize,
    pub folders: usize,
    pub edges: usize,
}

/// Rescan the checkout that contains cwd into the store.
pub fn scan(store: &mut Store, cwd: &str) -> Result<ScanResult, String> {
    let info = repo_info(cwd)?;
    let root = info.root.clone();
    let files = list_files(&root)?;
    let names: HashSet<String> = files.iter().map(|f| f.path.clone()).collect();
    let prev = store.previous_structure(&root)?;
    // Reuse the last scan's symbols only when the same extractor wrote them (a Python v0 map is re-read once).
    let same_extractor = store.meta("symbol_extractor").as_deref() == Some(EXTRACTOR);
    let mut nodes: Vec<NodeRow> = Vec::with_capacity(files.len() * 4);
    let mut edges: Vec<Edge> = Vec::new();
    let mut folders: BTreeSet<String> = BTreeSet::new();
    let mut reanchor: HashSet<String> = HashSet::new();
    let (mut parsed, mut reused) = (0, 0);
    let mut jobs: Vec<(&FileEntry, &str, bool)> = Vec::new();
    for entry in &files {
        let path = entry.path.as_str();
        let parent = dirname(path);
        let mut walk = parent.to_string();
        while !walk.is_empty() && !folders.contains(&walk) {
            folders.insert(walk.clone());
            walk = dirname(&walk).to_string();
        }
        let lang = lang_of(path);
        nodes.push(NodeRow {
            path: path.to_string(),
            kind: "file".into(),
            name: basename(path).to_string(),
            parent: parent.to_string(),
            blob: entry.blob.clone(),
            lang: lang.map(str::to_string),
            size: entry.size,
            line: None,
            end_line: None,
            tracked: entry.tracked,
        });
        if entry.link {
            continue;
        }
        let unchanged = entry.blob.is_some() && prev.blobs.get(path).map(|b| *b == entry.blob).unwrap_or(false);
        if unchanged && same_extractor && prev.symbols.get(path).map(|rows| rows.iter().all(|r| r.end_line.is_some())).unwrap_or(true) {
            reused += 1;
            if let Some(rows) = prev.symbols.get(path) {
                nodes.extend(rows.iter().cloned());
            }
            if let Some(rows) = prev.edges.get(path) {
                for e in rows {
                    if e.kind == "imports" && names.contains(&e.dst) {
                        edges.push(Edge { src: path.to_string(), dst: e.dst.clone(), kind: "imports".into() });
                    }
                }
            }
            continue;
        }
        if let Some(lang) = lang.filter(|l| parsed_lang(l)) {
            jobs.push((entry, lang, unchanged));
        }
    }
    // Parse the changed files on several threads; the result is sorted below, so it does not depend on the split.
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1).clamp(1, 8).min(jobs.len().max(1));
    let parsed_parts: Result<Vec<Vec<(String, bool, Vec<NodeRow>, Vec<Edge>)>>, String> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..threads)
            .map(|t| {
                let (root, names, jobs) = (&root, &names, &jobs);
                // every threads-th job, so large files spread over the threads
                scope.spawn(move || {
                    let mut out = Vec::new();
                    for (entry, lang, unchanged) in jobs.iter().skip(t).step_by(threads) {
                        let path = entry.path.as_str();
                        let Some(text) = read_text(root, path, entry.size) else { continue };
                        let symbols = symbol_nodes(path, lang, entry.tracked, &text);
                        let imports =
                            imports_in(&text, lang, path, names).into_iter().map(|dst| Edge { src: path.to_string(), dst, kind: "imports".into() }).collect();
                        out.push((path.to_string(), *unchanged, symbols, imports));
                    }
                    out
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().map_err(|_| "a parser thread failed".to_string())).collect()
    });
    for (path, unchanged, symbols, imports) in parsed_parts?.into_iter().flatten() {
        parsed += 1;
        if unchanged {
            reanchor.insert(path);
        }
        nodes.extend(symbols);
        edges.extend(imports);
    }
    let mut sorted_names: Vec<&String> = names.iter().collect();
    sorted_names.sort();
    for path in sorted_names {
        if let Some(target) = test_target(path, &names) {
            edges.push(Edge { src: path.clone(), dst: target, kind: "tests".into() });
        }
    }
    for folder in &folders {
        nodes.push(NodeRow {
            path: folder.clone(),
            kind: "folder".into(),
            name: basename(folder).to_string(),
            parent: dirname(folder).to_string(),
            blob: None,
            lang: None,
            size: None,
            line: None,
            end_line: None,
            tracked: true,
        });
    }
    nodes.sort_by(|a, b| a.path.cmp(&b.path));
    edges.sort_by(|a, b| (&a.src, &a.kind, &a.dst).cmp(&(&b.src, &b.kind, &b.dst)));
    let reanchored = reanchor.len();
    let applied = store.replace_structure(&root, info.head.as_deref(), info.branch.as_deref(), &nodes, &edges, &reanchor)?;
    store.set_meta("symbol_extractor", EXTRACTOR).map_err(|e| e.to_string())?;
    Ok(ScanResult { root, head: info.head, branch: info.branch, applied, parsed, reused, reanchored, folders: folders.len(), edges: edges.len() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repo_info_matches_git() {
        let here = env!("CARGO_MANIFEST_DIR");
        let info = repo_info(here).unwrap();
        let ask = |args: &[&str]| git(here, args, None).ok().map(trimmed).filter(|s| !s.is_empty());
        assert_eq!(info.branch, ask(&["symbolic-ref", "-q", "--short", "HEAD"]));
        assert_eq!(info.head, ask(&["rev-parse", "--verify", "-q", "HEAD"]));
        assert_eq!(info.root, real(&ask(&["rev-parse", "--show-toplevel"]).unwrap()));
    }

    #[test]
    fn posix_helpers_match_python() {
        assert_eq!(dirname("a/b/c.js"), "a/b");
        assert_eq!(dirname("c.js"), "");
        assert_eq!(normpath("a/b/../c/./d.js"), "a/c/d.js");
        assert_eq!(normpath("../x"), "../x");
        assert_eq!(normpath(""), ".");
        assert_eq!(splitext_ext("a/.bashrc"), "");
        assert_eq!(splitext_ext("a/b.test.MJS"), ".MJS");
        assert_eq!(lang_of("x/Y.TSX"), Some("ts"));
        assert_eq!(lang_of("Makefile"), None);
    }

    #[test]
    fn imports_and_tests_resolve_like_python() {
        let files: HashSet<String> = ["src/a.mjs", "src/b.ts", "src/lib/index.js", "pkg/__init__.py", "pkg/store.py", "pkg/tests/test_store.py", "src/a.test.mjs"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let js = "import x from './b.js'\nconst y = require('./lib')\nimport './nope'\nexport { z } from \"../outside\"\n";
        assert_eq!(imports_in(js, "js", "src/a.mjs", &files), vec!["src/b.ts", "src/lib/index.js"]);
        let py = "from . import store\nfrom .store import Store\nimport pkg.store\n";
        assert_eq!(imports_in(py, "python", "pkg/__init__.py", &files), vec!["pkg/store.py"]);
        assert_eq!(test_target("src/a.test.mjs", &files).as_deref(), Some("src/a.mjs"));
        assert_eq!(test_target("pkg/tests/test_store.py", &files).as_deref(), Some("pkg/store.py"));
    }

    #[test]
    fn regex_symbols_for_go_and_shell() {
        let go = "package x\n\nfunc (s *S) Run() {\n\treturn\n}\n\ntype S struct {\n\tn int\n}\n";
        let got: Vec<(String, usize, usize)> = regex_symbols(go, "go").into_iter().map(|s| (s.name, s.line, s.end)).collect();
        assert_eq!(got, vec![("Run".to_string(), 3, 5), ("S".to_string(), 7, 9)]);
        let sh = "#!/bin/sh\nbuild() {\n  echo hi\n}\n";
        assert_eq!(regex_symbols(sh, "shell")[0].name, "build");
    }
}
