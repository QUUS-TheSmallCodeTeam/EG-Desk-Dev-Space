//! Notes and search on the map (port of the Python v0 store.py: add_note, update_note, notes_for, search, query_terms,
//! and the per-file structure swap that an edit refresh uses).

use crate::store::{file_of, now_ms, Edge, NodeRow, Store};
use regex::Regex;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

pub const TIME_STATES: [&str; 5] = ["past", "present", "alt", "future", "vision"];
pub const NOTE_KINDS: [&str; 5] = ["note", "rule", "decision", "todo", "warning"];
pub const MAX_NOTE_CHARS: usize = 4000;

fn secret_rules() -> &'static [Regex] {
    static R: OnceLock<Vec<Regex>> = OnceLock::new();
    R.get_or_init(|| {
        [
            r"AIza[0-9A-Za-z_\-]{30,}",
            // Python: (?<![A-Za-z0-9])sk-...; the regex crate has no look-behind, and for "contains" this is the same test.
            r"(?:^|[^A-Za-z0-9])sk-(?:proj-|ant-)?[A-Za-z0-9_\-]{20,}",
            r"gh[pousr]_[A-Za-z0-9]{30,}",
            r"github_pat_[A-Za-z0-9_]{30,}",
            r"xox[abprs]-[A-Za-z0-9\-]{10,}",
            r"-----BEGIN [A-Z ]*PRIVATE KEY-----",
            r"AKIA[0-9A-Z]{16}",
        ]
        .iter()
        .map(|p| Regex::new(p).unwrap())
        .collect()
    })
}

pub fn contains_secret(text: &str) -> bool {
    secret_rules().iter().any(|r| r.is_match(text))
}

/// The text with every secret the note rules know replaced by `***`, and how many were replaced. For keeping a person's
/// words as the basis of a link (design §14.7, owner decision 2026-11-29: outside tools' words kept masked, no time limit).
pub fn mask_secrets(text: &str) -> (String, usize) {
    static R: OnceLock<Vec<Regex>> = OnceLock::new();
    // Same patterns as secret_rules; the sk- rule keeps the character before the key (the look-behind of the Python rule).
    let rules = R.get_or_init(|| {
        [
            r"()AIza[0-9A-Za-z_\-]{30,}",
            r"(^|[^A-Za-z0-9])sk-(?:proj-|ant-)?[A-Za-z0-9_\-]{20,}",
            r"()gh[pousr]_[A-Za-z0-9]{30,}",
            r"()github_pat_[A-Za-z0-9_]{30,}",
            r"()xox[abprs]-[A-Za-z0-9\-]{10,}",
            r"()-----BEGIN [A-Z ]*PRIVATE KEY-----",
            r"()AKIA[0-9A-Z]{16}",
        ]
        .iter()
        .map(|p| Regex::new(&format!("(?m){p}")).unwrap())
        .collect()
    });
    let mut out = text.to_string();
    let mut count = 0;
    for rule in rules {
        count += rule.find_iter(&out).count();
        out = rule.replace_all(&out, "${1}***").into_owned();
    }
    (out, count)
}

/// Composes Unicode NFD Hangul Jamo sequences (L+V, L+V+T, LV+T) into NFC syllables
/// per Unicode Standard §3.12 so macOS NFD filenames/queries match NFC Korean seamlessly.
pub fn compose_hangul(text: &str) -> String {
    const S_BASE: u32 = 0xAC00;
    const L_BASE: u32 = 0x1100;
    const L_COUNT: u32 = 19;
    const V_BASE: u32 = 0x1161;
    const V_COUNT: u32 = 21;
    const T_BASE: u32 = 0x11A7;
    const T_COUNT: u32 = 28;
    const N_COUNT: u32 = V_COUNT * T_COUNT;
    const S_COUNT: u32 = L_COUNT * N_COUNT;

    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        let code = ch as u32;
        if (L_BASE..L_BASE + L_COUNT).contains(&code) {
            if let Some(&next) = chars.peek() {
                let v_code = next as u32;
                if (V_BASE..V_BASE + V_COUNT).contains(&v_code) {
                    chars.next();
                    let l_idx = code - L_BASE;
                    let v_idx = v_code - V_BASE;
                    let mut t_idx = 0u32;
                    if let Some(&third) = chars.peek() {
                        let t_code = third as u32;
                        if (T_BASE + 1..T_BASE + T_COUNT).contains(&t_code) {
                            chars.next();
                            t_idx = t_code - T_BASE;
                        }
                    }
                    let syllable = S_BASE + (l_idx * N_COUNT) + (v_idx * T_COUNT) + t_idx;
                    if let Some(composed) = char::from_u32(syllable) {
                        out.push(composed);
                        continue;
                    }
                }
            }
        } else if (S_BASE..S_BASE + S_COUNT).contains(&code) && (code - S_BASE) % T_COUNT == 0 {
            if let Some(&next) = chars.peek() {
                let t_code = next as u32;
                if (T_BASE + 1..T_BASE + T_COUNT).contains(&t_code) {
                    chars.next();
                    if let Some(composed) = char::from_u32(code + (t_code - T_BASE)) {
                        out.push(composed);
                        continue;
                    }
                }
            }
        }
        out.push(ch);
    }
    out
}

/// Validates a symbol fragment (`ident` or `Class.method`), accepting Unicode letters (including Korean) as well as `_` and `$`.
pub fn valid_symbol_ident(symbol: &str) -> bool {
    !symbol.is_empty()
        && symbol.split('.').all(|seg| {
            let mut chars = seg.chars();
            match chars.next() {
                Some(first) if first.is_alphabetic() || first == '_' || first == '$' => {
                    chars.all(|c| c.is_alphanumeric() || c == '_' || c == '$')
                }
                _ => false,
            }
        })
}

/// A repository-relative POSIX path, '' for the repository itself; symbols keep '#name'.
pub fn norm_path(path: &str) -> Result<String, String> {
    static DRIVE: OnceLock<Regex> = OnceLock::new();
    if path.contains('\0') || path.contains('\n') || path.contains('\r') {
        return Err("path must not contain NUL or newline characters".into());
    }
    let raw = path.trim().replace('\\', "/");
    let (file_part, symbol) = match raw.split_once('#') {
        Some((f, s)) => (f.to_string(), Some(s.to_string())),
        None => (raw.clone(), None),
    };
    if file_part.starts_with('/') || DRIVE.get_or_init(|| Regex::new(r"^[A-Za-z]:").unwrap()).is_match(&file_part) || file_part.starts_with('~') {
        return Err("path must be relative to the repository root".into());
    }
    let mut file_part = file_part.as_str();
    while let Some(rest) = file_part.strip_prefix("./") {
        file_part = rest;
    }
    let mut file_part = file_part.trim_matches('/').to_string();
    if file_part == "." {
        file_part.clear();
    }
    if file_part.split('/').any(|p| p == "..") {
        return Err("path must stay inside the repository".into());
    }
    match symbol {
        Some(s) => {
            if !valid_symbol_ident(&s) {
                return Err("symbol after # must be an identifier, or Class.method".into());
            }
            Ok(format!("{file_part}#{s}"))
        }
        None => Ok(file_part),
    }
}

/// An absolute path inside the repository becomes repository-relative (agents often pass absolute paths).
pub fn repo_relative(path: &str, root: &str) -> Result<String, String> {
    if path.contains('\0') {
        return Err("path must not contain NUL bytes".into());
    }
    let (file_part, symbol) = match path.split_once('#') {
        Some((f, s)) => (f, Some(s)),
        None => (path, None),
    };
    if !std::path::Path::new(file_part).is_absolute() {
        return Ok(path.to_string());
    }
    let canon_root = std::fs::canonicalize(root)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| root.to_string());
    let real = crate::scan::resolve_path_preserving_tail(file_part)
        .ok_or_else(|| format!("{file_part} is outside the repository"))?;
    let root_prefix = if canon_root == "/" { "/".to_string() } else { format!("{canon_root}/") };
    let rel = if real == canon_root {
        String::new()
    } else if let Some(rest) = real.strip_prefix(&root_prefix) {
        rest.to_string()
    } else {
        return Err(format!("{file_part} is outside the repository"));
    };
    Ok(match symbol {
        Some(s) => format!("{rel}#{s}"),
        None => rel,
    })
}

/// 'a/b/c.py#C.m' -> ['a/b/c.py#C', 'a/b/c.py', 'a/b', 'a', '']
pub fn ancestors(path: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = file_of(path).to_string();
    if let Some((_, symbol)) = path.split_once('#') {
        let parts: Vec<&str> = symbol.split('.').collect();
        for k in (1..parts.len()).rev() {
            out.push(format!("{current}#{}", parts[..k].join(".")));
        }
        out.push(current.clone());
    }
    while !current.is_empty() {
        current = match current.rfind('/') {
            Some(i) => current[..i].to_string(),
            None => String::new(),
        };
        out.push(current.clone());
    }
    out
}

pub fn like_escape(text: &str) -> String {
    text.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

const STOP_WORDS: &[&str] = &[
    "the", "and", "for", "with", "this", "that", "from", "into", "please", "file", "code", "fix", "add", "make", "check", "run", "update",
    "change", "what", "how", "why", "can", "you", "show", "tell", "me", "it", "is", "are", "to", "of", "in", "on", "an", "be", "do", "does",
    "did", "not", "all", "some", "there", "here", "about", "then", "than", "이거", "그거", "저거", "해줘", "해주세요", "있는", "하는",
    "그리고", "이번", "지금", "좀", "그럼", "그냥", "한번",
];

/// Words worth searching for: identifiers, path pieces and Korean words, longest first, lower-cased.
pub fn query_terms(query: &str, max_terms: usize) -> Vec<String> {
    static WORDS: OnceLock<Regex> = OnceLock::new();
    static HANGUL: OnceLock<Regex> = OnceLock::new();
    static REQUEST_END: OnceLock<Regex> = OnceLock::new();
    static PARTICLE: OnceLock<Regex> = OnceLock::new();
    let words = WORDS.get_or_init(|| Regex::new(r"[A-Za-z0-9_$./\-]{2,}|[가-힣]{2,}").unwrap());
    let hangul = HANGUL.get_or_init(|| Regex::new(r"^[가-힣]+$").unwrap());
    let request_end = REQUEST_END.get_or_init(|| Regex::new(r"(?:주세요|해줘|줘|해봐|봐줘|할래|하자|하세요|해주라)$").unwrap());
    let particle = PARTICLE.get_or_init(|| Regex::new(r"(으로|에서|에게|까지|부터|이랑|하고|이고|이다|입니다|은|는|이|가|을|를|에|의|도|로|와|과)$").unwrap());
    let query = compose_hangul(query);
    let mut terms: Vec<String> = Vec::new();
    for m in words.find_iter(&query) {
        let mut word = m.as_str().trim_matches(['.', '/', '-']).to_lowercase();
        if word.chars().count() < 2 || STOP_WORDS.contains(&word.as_str()) {
            continue;
        }
        if hangul.is_match(&word) {
            if request_end.is_match(&word) {
                continue;
            }
            let stripped = particle.replace(&word, "").into_owned();
            if !stripped.is_empty() {
                word = stripped;
            }
            if word.chars().count() < 2 {
                continue;
            }
        }
        if !terms.contains(&word) {
            terms.push(word);
        }
    }
    terms.sort_by_key(|t| std::cmp::Reverse(t.chars().count()));
    terms.truncate(max_terms);
    terms
}

fn note_json(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>("id")?, "path": r.get::<_, String>("path")?, "text": r.get::<_, String>("text")?,
        "kind": r.get::<_, String>("kind")?, "time_state": r.get::<_, String>("time_state")?, "author": r.get::<_, String>("author")?,
        "source": r.get::<_, Option<String>>("source")?, "anchor_blob": r.get::<_, Option<String>>("anchor_blob")?,
        "created_at": r.get::<_, i64>("created_at")?, "updated_at": r.get::<_, i64>("updated_at")?,
        "replaced_by": r.get::<_, Option<String>>("replaced_by")?, "stale": r.get::<_, i64>("stale")?,
    }))
}

fn new_note_id(path: &str, text: &str) -> String {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut d = sha1_smol::Sha1::new();
    d.update(format!("{nanos}:{}:{n}:{path}\0{text}", std::process::id()).as_bytes());
    format!("n-{}", &d.digest().to_string()[..12])
}

fn e<T: std::fmt::Display>(err: T) -> String {
    err.to_string()
}

pub struct NewNote<'a> {
    pub path: &'a str,
    pub text: &'a str,
    pub kind: &'a str,
    pub time_state: &'a str,
    pub author: &'a str,
    pub source: Option<&'a str>,
    pub replaces: Option<&'a str>,
}

impl Store {
    /// What a note on this path is checked against: a symbol's own fingerprint, else its file's blob.
    pub fn anchor_of(&self, root: &str, path: &str) -> Option<String> {
        let node = self.node(root, path)?;
        if path.contains('#') {
            if node.kind == "symbol" { node.blob } else { None }
        } else if node.kind == "file" {
            node.blob
        } else {
            None
        }
    }

    pub fn get_note(&self, id: &str) -> Option<Value> {
        self.con.query_row("SELECT * FROM notes WHERE id = ?1", [id], note_json).optional().ok().flatten()
    }

    pub fn add_note(&mut self, root: Option<&str>, n: &NewNote) -> Result<Value, String> {
        let path = norm_path(n.path)?;
        let text = n.text.trim();
        if text.is_empty() {
            return Err("note text is empty".into());
        }
        if text.chars().count() > MAX_NOTE_CHARS {
            return Err(format!("note text is longer than {MAX_NOTE_CHARS} characters"));
        }
        if contains_secret(text) || n.source.map(contains_secret).unwrap_or(false) {
            return Err("note looks like it contains a secret; not stored".into());
        }
        if !NOTE_KINDS.contains(&n.kind) {
            return Err(format!("kind must be one of {}", NOTE_KINDS.join(", ")));
        }
        if !TIME_STATES.contains(&n.time_state) {
            return Err(format!("time_state must be one of {}", TIME_STATES.join(", ")));
        }
        let author: String = n.author.trim().chars().take(80).collect();
        let author = if author.is_empty() { "person".to_string() } else { author };
        let at = now_ms();
        let anchor = root.and_then(|r| self.anchor_of(r, &path));
        let id = new_note_id(&path, text);
        let tx = self.con.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(e)?;
        if let Some(old) = n.replaces {
            let row: Option<Option<String>> = tx.query_row("SELECT replaced_by FROM notes WHERE id = ?1", [old], |r| r.get(0)).optional().map_err(e)?;
            match row {
                None => return Err(format!("no note {old} to replace")),
                Some(Some(by)) => return Err(format!("note {old} was already replaced by {by}")),
                Some(None) => {}
            }
            tx.execute("UPDATE notes SET replaced_by = ?1, updated_at = ?2 WHERE id = ?3", params![id, at, old]).map_err(e)?;
            tx.execute("DELETE FROM search WHERE ref = ?1", [format!("note:{old}")]).map_err(e)?;
        }
        tx.execute(
            "INSERT INTO notes (id, path, text, kind, time_state, author, source, anchor_blob, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![id, path, text, n.kind, n.time_state, author, n.source, anchor, at, at],
        )
        .map_err(e)?;
        let search_path = compose_hangul(&path);
        let search_body = compose_hangul(text);
        tx.execute("INSERT INTO search (ref, root, path, body) VALUES (?1, '', ?2, ?3)", params![format!("note:{id}"), search_path, search_body]).map_err(e)?;
        let detail = match n.replaces {
            Some(old) => format!("{id} replaces {old}"),
            None => id.clone(),
        };
        tx.execute("INSERT INTO events (at, root, kind, path, detail) VALUES (?1, ?2, 'note', ?3, ?4)", params![at, root, path, detail]).map_err(e)?;
        tx.commit().map_err(e)?;
        self.get_note(&id).ok_or_else(|| "note vanished".to_string())
    }

    /// Confirm a note still holds after its code changed: clears stale and re-anchors to the current fingerprint.
    pub fn confirm_note(&mut self, root: Option<&str>, id: &str) -> Result<Value, String> {
        let at = now_ms();
        let tx = self.con.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(e)?;
        let row: Option<(String, Option<String>)> = tx
            .query_row("SELECT path, replaced_by FROM notes WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(e)?;
        let Some((path, replaced_by)) = row else { return Err(format!("no note {id}")) };
        if let Some(by) = replaced_by {
            return Err(format!("note {id} was replaced by {by}"));
        }
        let anchor: Option<String> = root.and_then(|r| {
            tx.query_row("SELECT kind, blob FROM nodes WHERE root = ?1 AND path = ?2", [r, path.as_str()], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })
            .optional()
            .ok()
            .flatten()
            .and_then(|(k, b)| {
                if path.contains('#') {
                    if k == "symbol" { b } else { None }
                } else if k == "file" {
                    b
                } else {
                    None
                }
            })
        });
        match anchor {
            Some(a) => tx.execute("UPDATE notes SET stale = 0, anchor_blob = ?1, updated_at = ?2 WHERE id = ?3", params![a, at, id]),
            None => tx.execute("UPDATE notes SET stale = 0, updated_at = ?1 WHERE id = ?2", params![at, id]),
        }
        .map_err(e)?;
        tx.execute("INSERT INTO events (at, root, kind, path, detail) VALUES (?1, ?2, 'note-update', ?3, ?4)", params![at, root, path, id]).map_err(e)?;
        tx.commit().map_err(e)?;
        self.get_note(id).ok_or_else(|| "note vanished".to_string())
    }

    /// Live notes on a path: the path itself, its symbols (for a file) or members (for a class), then its folders.
    pub fn notes_for(&self, path: &str, limit: usize) -> Result<Vec<Value>, String> {
        self.notes_on(path, true, true, limit)
    }

    pub fn notes_on(&self, path: &str, with_ancestors: bool, with_symbols: bool, limit: usize) -> Result<Vec<Value>, String> {
        let path = norm_path(path)?;
        let mut targets = vec![path.clone()];
        if with_ancestors {
            targets.extend(ancestors(&path));
        }
        let mut seen: HashSet<String> = HashSet::new();
        let mut out = Vec::new();
        for target in &targets {
            let mut stmt = self.con.prepare("SELECT * FROM notes WHERE path = ?1 AND replaced_by IS NULL ORDER BY created_at").map_err(e)?;
            for v in stmt.query_map([target], note_json).map_err(e)?.flatten() {
                if seen.insert(v["id"].as_str().unwrap_or("").to_string()) {
                    out.push(v);
                }
            }
            if target == &path && with_symbols {
                let members = like_escape(&path) + if path.contains('#') { ".%" } else { "#%" };
                let mut stmt = self
                    .con
                    .prepare("SELECT * FROM notes WHERE path LIKE ?1 ESCAPE '\\' AND replaced_by IS NULL ORDER BY path, created_at")
                    .map_err(e)?;
                for v in stmt.query_map([members], note_json).map_err(e)?.flatten() {
                    if seen.insert(v["id"].as_str().unwrap_or("").to_string()) {
                        out.push(v);
                    }
                }
            }
        }
        out.truncate(limit);
        Ok(out)
    }

    /// Notes, then paths, that match the words of a query (trigram: substrings, Korean included). Notes rank by the
    /// rarity of the words they match (IDF over live notes); specific_only keeps a note only if it matches a rare word
    /// or two or more words.
    pub fn search(&self, root: &str, query: &str, limit: usize, notes_only: bool, specific_only: bool) -> Result<Vec<Value>, String> {
        let terms = query_terms(query, 12);
        if terms.is_empty() {
            return Ok(vec![]);
        }
        // ref -> (path, body, rank); insertion order kept like the Python dict
        let mut order: Vec<String> = Vec::new();
        let mut found: HashMap<String, (String, String, f64)> = HashMap::new();
        let long_terms: Vec<&String> = terms.iter().filter(|t| t.chars().count() >= 3).collect();
        if !long_terms.is_empty() {
            let expr = long_terms.iter().map(|t| format!("\"{}\"", t.replace('"', "\"\""))).collect::<Vec<_>>().join(" OR ");
            if let Ok(mut stmt) = self.con.prepare(
                "SELECT ref, path, body, bm25(search) AS rank FROM search WHERE search MATCH ?1 AND (root = ?2 OR root = '') ORDER BY rank LIMIT 300",
            ) {
                if let Ok(rows) = stmt.query_map(params![expr, root], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, f64>(3)?))) {
                    for (r, p, b, rank) in rows.flatten() {
                        if !found.contains_key(&r) {
                            order.push(r.clone());
                        }
                        found.insert(r, (p, b, -rank));
                    }
                }
            }
        }
        for t in &terms {
            if t.chars().count() >= 3 {
                continue;
            }
            let pattern = format!("%{}%", like_escape(t));
            let mut stmt = self
                .con
                .prepare("SELECT ref, path, body FROM search WHERE (root = ?1 OR root = '') AND (path LIKE ?2 ESCAPE '\\' OR body LIKE ?2 ESCAPE '\\') LIMIT 200")
                .map_err(e)?;
            for (r, p, b) in stmt.query_map(params![root, pattern], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))).map_err(e)?.flatten() {
                if !found.contains_key(&r) {
                    order.push(r.clone());
                    found.insert(r, (p, b, 0.0));
                }
            }
        }
        let live: i64 = self.con.query_row("SELECT COUNT(*) FROM notes WHERE replaced_by IS NULL", [], |r| r.get(0)).map_err(e)?;
        // Python's round() rounds half to even
        let rare = std::cmp::max(2, (0.05 * live as f64).round_ties_even() as i64);
        let mut frequency: HashMap<String, i64> = HashMap::new();
        let mut df = |term: &str| -> i64 {
            if let Some(v) = frequency.get(term) {
                return *v;
            }
            let v = self
                .con
                .query_row(
                    "SELECT COUNT(*) FROM notes WHERE replaced_by IS NULL AND (instr(lower(text), ?1) > 0 OR instr(lower(path), ?1) > 0)",
                    [term],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            frequency.insert(term.to_string(), v);
            v
        };
        let mut ranked: Vec<(i32, f64, f64, String, usize)> = Vec::new();
        for r in &order {
            let (path, body, rank) = &found[r];
            let hay = compose_hangul(&format!("{path} {body}")).to_lowercase();
            let matched: Vec<&String> = terms.iter().filter(|t| hay.contains(t.as_str())).collect();
            if matched.is_empty() {
                continue;
            }
            if r.starts_with("note:") {
                if specific_only && matched.len() < 2 && !matched.iter().any(|t| df(t) <= rare) {
                    continue;
                }
                let score: f64 = matched.iter().map(|t| ((live as f64 + 1.0) / (df(t) as f64 + 0.5)).ln()).sum();
                ranked.push((0, -score, -(matched.len() as f64), r.clone(), matched.len()));
            } else if !notes_only {
                ranked.push((1, -(matched.len() as f64), -rank, r.clone(), matched.len()));
            }
        }
        ranked.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then(a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
                .then(a.2.partial_cmp(&b.2).unwrap_or(std::cmp::Ordering::Equal))
                .then(a.3.cmp(&b.3))
                .then(a.4.cmp(&b.4))
        });
        let mut out = Vec::new();
        for (_g, _a, _b, r, hits) in ranked {
            if out.len() >= limit {
                break;
            }
            if let Some(id) = r.strip_prefix("note:") {
                if let Some(note) = self.get_note(id) {
                    if note["replaced_by"].is_null() {
                        out.push(json!({"type": "note", "path": note["path"], "hits": hits, "note": note}));
                    }
                }
            } else if let Some(node_path) = r.strip_prefix("node:") {
                if let Some(node) = self.node(root, node_path) {
                    out.push(json!({"type": node.kind, "path": node.path, "hits": hits, "line": node.line}));
                }
            }
        }
        Ok(out)
    }

    pub fn file_nodes(&self, root: &str, path: &str) -> Result<HashMap<String, NodeRow>, String> {
        let mut stmt = self.con.prepare("SELECT * FROM nodes WHERE root = ?1 AND (path = ?2 OR path LIKE ?3 ESCAPE '\\')").map_err(e)?;
        let rows = stmt
            .query_map(params![root, path, like_escape(path) + "#%"], |r| {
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
            })
            .map_err(e)?;
        Ok(rows.flatten().map(|n| (n.path.clone(), n)).collect())
    }

    pub fn file_paths(&self, root: &str) -> Result<HashSet<String>, String> {
        let mut stmt = self.con.prepare("SELECT path FROM nodes WHERE root = ?1 AND kind = 'file'").map_err(e)?;
        let rows = stmt.query_map([root], |r| r.get::<_, String>(0)).map_err(e)?;
        Ok(rows.flatten().collect())
    }

    /// Swap in one file's nodes (the file and its symbols) and its imports, after an edit.
    pub fn replace_file_structure(&mut self, root: &str, path: &str, nodes: &[NodeRow], edges: &[Edge]) -> Result<(), String> {
        let after: HashMap<&str, &NodeRow> = nodes.iter().map(|n| (n.path.as_str(), n)).collect();
        let tx = self.con.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(e)?;
        let before: HashMap<String, NodeRow> = {
            let mut stmt = tx.prepare("SELECT * FROM nodes WHERE root = ?1 AND (path = ?2 OR path LIKE ?3 ESCAPE '\\')").map_err(e)?;
            let rows = stmt
                .query_map(params![root, path, like_escape(path) + "#%"], |r| {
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
                })
                .map_err(e)?;
            rows.flatten().map(|n| (n.path.clone(), n)).collect()
        };
        for (p, old) in &before {
            if after.get(p.as_str()).map(|n| *n != old).unwrap_or(true) {
                tx.execute("DELETE FROM nodes WHERE root = ?1 AND path = ?2", params![root, p]).map_err(e)?;
                tx.execute("DELETE FROM search WHERE root = ?1 AND ref = ?2", params![root, format!("node:{p}")]).map_err(e)?;
            }
        }
        for n in nodes {
            if before.get(&n.path).map(|b| b != n).unwrap_or(true) {
                tx.execute(
                    "INSERT INTO nodes (root, path, kind, name, parent, blob, lang, size, line, end_line, tracked) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                    params![root, n.path, n.kind, n.name, n.parent, n.blob, n.lang, n.size, n.line, n.end_line, n.tracked as i64],
                )
                .map_err(e)?;
                let indexed = if n.kind == "symbol" { String::new() } else { compose_hangul(&n.path) };
                let indexed_name = compose_hangul(&n.name);
                tx.execute("INSERT INTO search (ref, root, path, body) VALUES (?1,?2,?3,?4)", params![format!("node:{}", n.path), root, indexed, indexed_name])
                    .map_err(e)?;
            }
        }
        tx.execute("DELETE FROM edges WHERE root = ?1 AND src = ?2 AND kind = 'imports'", params![root, path]).map_err(e)?;
        for ed in edges {
            tx.execute("INSERT OR IGNORE INTO edges (root, src, dst, kind) VALUES (?1,?2,?3,?4)", params![root, ed.src, ed.dst, ed.kind]).map_err(e)?;
        }
        tx.commit().map_err(e)
    }

    /// Mark the live notes on exactly these paths stale (a refreshed file: the file itself and the symbols that changed).
    pub fn mark_paths_stale(&mut self, root: &str, paths: &[String], session: Option<&str>, file_path: Option<&str>) -> Result<Vec<String>, String> {
        let changed: String = paths.iter().filter_map(|p| p.split_once('#').map(|(_, s)| s)).collect::<Vec<_>>().join(",").chars().take(300).collect();
        let at = now_ms();
        let tx = self.con.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(e)?;
        let mut ids = Vec::new();
        {
            let mut stmt = tx.prepare("SELECT id FROM notes WHERE replaced_by IS NULL AND stale = 0 AND path = ?1").map_err(e)?;
            for p in paths {
                ids.extend(stmt.query_map([p], |r| r.get::<_, String>(0)).map_err(e)?.flatten());
            }
        }
        for id in &ids {
            tx.execute("UPDATE notes SET stale = 1 WHERE id = ?1", [id]).map_err(e)?;
        }
        let event_path = file_path.map(str::to_string).or_else(|| paths.first().cloned());
        tx.execute(
            "INSERT INTO events (at, root, kind, path, detail, session) VALUES (?1, ?2, 'edit', ?3, ?4, ?5)",
            params![at, root, event_path, format!("stale={} changed={changed}", ids.len()), session],
        )
        .map_err(e)?;
        tx.commit().map_err(e)?;
        Ok(ids)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_terms_like_python() {
        assert_eq!(query_terms("please fix the openDeskStore in egdesk-desk-store.mjs", 12), vec!["egdesk-desk-store.mjs", "opendeskstore"]);
        assert_eq!(query_terms("데스크 저장소를 고쳐줘", 12), vec!["데스크", "저장소"]);
        assert_eq!(query_terms("a", 12), Vec::<String>::new());
    }

    #[test]
    fn mask_secrets_keeps_the_words_and_hides_the_keys() {
        let key = format!("sk-{}-{}", "ant", "abcdefghijklmnopqrstuvwxyz");
        let gh = format!("ghp_{}", "a".repeat(36));
        let said = format!("응, Desk는 openDeskStore가 맞아. 키는 {key} 이고 토큰은({gh})야");
        let (masked, n) = mask_secrets(&said);
        assert_eq!(masked, "응, Desk는 openDeskStore가 맞아. 키는 *** 이고 토큰은(***)야");
        assert_eq!(n, 2);
        assert!(!contains_secret(&masked));
        assert_eq!(mask_secrets("task-abcdefghijklmnopqrstuvwxyz stays"), ("task-abcdefghijklmnopqrstuvwxyz stays".to_string(), 0));
        let at_start = format!("{key} first");
        assert_eq!(mask_secrets(&at_start).0, "*** first");
    }

    #[test]
    fn paths_and_ancestors() {
        assert_eq!(norm_path("./a/b.py#C.m").unwrap(), "a/b.py#C.m");
        assert_eq!(norm_path(".").unwrap(), "");
        assert!(norm_path("../x").is_err());
        assert!(norm_path("/abs").is_err());
        assert!(norm_path("a.py#1bad").is_err());
        assert_eq!(ancestors("a/b/c.py#C.m"), vec!["a/b/c.py#C", "a/b/c.py", "a/b", "a", ""]);
        // built at run time so the fake key is not a literal that secret scanners flag
        let fake = format!("key sk-{}-{}", "ant", "abcdefghijklmnopqrstuvwxyz");
        assert!(contains_secret(&fake));
        assert!(!contains_secret("task-abcdefghijklmnopqrstuvwxyz"));
    }
}
