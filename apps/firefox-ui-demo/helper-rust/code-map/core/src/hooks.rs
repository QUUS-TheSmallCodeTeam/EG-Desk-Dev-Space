//! Hook handlers for Claude Code and Codex, and the plain-text views they print (port of the Python v0 hooks.py and
//! views.py). Both tools send one JSON object on stdin and read
//! {"hookSpecificOutput": {"hookEventName": ..., "additionalContext": ...}} from stdout.
//!
//! - SessionStart: rescan (incremental) and give a short overview of the map.
//! - UserPromptSubmit: notes whose text or path matches the prompt.
//! - PreToolUse (Claude Write|Edit|MultiEdit|NotebookEdit, Codex apply_patch): notes on the files about to change.
//! - PostToolUse (same tools): notes on the changed parts become stale; the model is told which ones.
//! - Stop (off by default): when the session edited files whose notes are still stale, ask once to confirm or replace them.
//!
//! Only that opt-in Stop check ever holds the agent back. Any error prints nothing, exits 0 and is logged next to the map.
//! The text is written as facts, not instructions (hook text is context for the model).

use crate::notes::ancestors;
use crate::scan::{self, read_text, RepoInfo};
use crate::store::{now_ms, RootInfo, Store};
use chrono::TimeZone;
use regex::Regex;
use rusqlite::params;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::OnceLock;

pub const EDIT_TOOLS: [&str; 5] = ["Write", "Edit", "MultiEdit", "NotebookEdit", "apply_patch"];
pub const CONTEXT_CHARS: usize = 4000;
pub const MAX_PATHS: usize = 6;
pub const NOTE_TEXT_CHARS: usize = 300;

// ---- views ----

fn take_chars(text: &str, n: usize) -> String {
    text.chars().take(n).collect()
}

pub fn short(sha: Option<&str>) -> String {
    match sha {
        Some(s) if !s.is_empty() => take_chars(s, 7),
        _ => "no commit".into(),
    }
}

pub fn when(ms: i64) -> String {
    if ms == 0 {
        return "never".into();
    }
    match chrono::Local.timestamp_millis_opt(ms).single() {
        Some(t) => t.format("%Y-%m-%d %H:%M").to_string(),
        None => "never".into(),
    }
}

pub fn note_line(note: &Value, text_chars: usize) -> String {
    let text = note["text"].as_str().unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ");
    let text = if text.chars().count() > text_chars {
        if text_chars == 0 {
            String::new()
        } else {
            format!("{}…", take_chars(&text, text_chars - 1))
        }
    } else {
        text
    };
    let stale = note["stale"].as_i64().unwrap_or(0) != 0;
    let flags = format!("{}, {}{}", note["kind"].as_str().unwrap_or(""), note["time_state"].as_str().unwrap_or(""), if stale { ", stale" } else { "" });
    let path = note["path"].as_str().filter(|p| !p.is_empty()).unwrap_or("(repository)");
    format!("- {path} [{flags}] {}: {text}", note["id"].as_str().unwrap_or(""))
}

pub fn repo_line(info: &RepoInfo, root_info: Option<&RootInfo>) -> String {
    let name = scan::basename(&info.root);
    let head = format!("{} @ {}", info.branch.as_deref().unwrap_or("detached"), short(info.head.as_deref()));
    match root_info {
        None => format!("{name} ({head}), not scanned yet"),
        Some(r) => format!("{name} ({head}), scanned {}: {} files, {} symbols", when(r.scanned_at), r.files, r.symbols),
    }
}

pub fn notes_block(title: &str, notes: &[Value], text_chars: usize) -> String {
    if notes.is_empty() {
        return String::new();
    }
    let mut lines = vec![title.to_string()];
    lines.extend(notes.iter().map(|n| note_line(n, text_chars)));
    lines.join("\n")
}

pub fn clip(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    format!("{}\n… (cut; map_node or map_search show the rest)", take_chars(text, limit.saturating_sub(40)).trim_end())
}

pub fn search_view(results: &[Value], query: &str) -> String {
    if results.is_empty() {
        return format!("No notes or paths match \"{query}\".");
    }
    let mut lines = vec![format!("Matches for \"{query}\":")];
    for item in results {
        if item["type"] == "note" {
            lines.push(note_line(&item["note"], NOTE_TEXT_CHARS));
        } else {
            let line = item["line"].as_i64().filter(|l| *l != 0).map(|l| format!(", line {l}")).unwrap_or_default();
            lines.push(format!("- {} ({}{line})", item["path"].as_str().unwrap_or(""), item["type"].as_str().unwrap_or("")));
        }
    }
    lines.join("\n")
}

pub fn overview(store: &Store, info: &RepoInfo, recent: usize, stale: usize) -> Result<String, String> {
    let root_info = store.root_info(&info.root);
    let (live, stale_count) = store.counts();
    let mut lines = vec![
        format!("code-map: {}.", repo_line(info, root_info.as_ref())),
        format!("Notes: {live} live, {stale_count} stale (stale = the file changed after the note was written)."),
    ];
    let mut by_top: Vec<(String, i64)> = store.notes_by_top_folder()?.into_iter().collect();
    if !by_top.is_empty() {
        by_top.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        let listed: Vec<String> = by_top.iter().take(10).map(|(k, v)| format!("{} {v}", if k.is_empty() { "(repository)" } else { k })).collect();
        lines.push(format!("Notes by top folder: {}.", listed.join(", ")));
    }
    let recent_notes = store.recent_notes(recent)?;
    if !recent_notes.is_empty() {
        lines.push("Recent notes:".into());
        lines.extend(recent_notes.iter().map(|n| note_line(n, 200)));
    }
    let shown: HashSet<&str> = recent_notes.iter().filter_map(|n| n["id"].as_str()).collect();
    let stale_notes: Vec<Value> = store.stale_notes(stale)?.into_iter().filter(|n| !shown.contains(n["id"].as_str().unwrap_or(""))).collect();
    if !stale_notes.is_empty() {
        lines.push("Stale notes:".into());
        lines.extend(stale_notes.iter().map(|n| note_line(n, 160)));
    }
    Ok(lines.join("\n"))
}

pub fn session_context(store: &Store, info: &RepoInfo, newly_stale: i64) -> Result<String, String> {
    let text = overview(store, info, 5, 5)?;
    let mut tail = String::from(
        "The code-map MCP tools (map_search, map_node, map_note, map_note_update, map_overview, map_refresh) read and write this map. \
         Notes carry a kind (rule, decision, warning, todo, note) and a time state (present, future, alt, past, vision).",
    );
    if newly_stale > 0 {
        tail = format!("{newly_stale} notes became stale in this scan because their files changed.\n{tail}");
    }
    Ok(format!("{text}\n{tail}"))
}

// ---- store reads the hooks need ----

fn e<T: std::fmt::Display>(err: T) -> String {
    err.to_string()
}

impl Store {
    pub fn record_event(&self, root: &str, kind: &str, path: Option<&str>, detail: Option<&str>, session: Option<&str>) -> Result<(), String> {
        self.con
            .execute("INSERT INTO events (at, root, kind, path, detail, session) VALUES (?1,?2,?3,?4,?5,?6)", params![now_ms(), root, kind, path, detail, session])
            .map(|_| ())
            .map_err(e)
    }

    pub fn setting(&self, key: &str) -> Option<String> {
        self.meta(&format!("setting:{key}"))
    }

    pub fn prune_events(&self, keep: i64) -> Result<(), String> {
        self.con.execute("DELETE FROM events WHERE id <= (SELECT COALESCE(MAX(id), 0) - ?1 FROM events)", [keep]).map(|_| ()).map_err(e)
    }

    fn notes_where(&self, sql: &str, limit: usize) -> Result<Vec<Value>, String> {
        let mut stmt = self.con.prepare(sql).map_err(e)?;
        let sql_limit = i64::try_from(limit).unwrap_or(i64::MAX);
        let ids: Vec<String> = stmt.query_map([sql_limit], |r| r.get::<_, String>(0)).map_err(e)?.flatten().collect();
        Ok(ids.iter().filter_map(|id| self.get_note(id)).collect())
    }

    pub fn recent_notes(&self, limit: usize) -> Result<Vec<Value>, String> {
        self.notes_where("SELECT id FROM notes WHERE replaced_by IS NULL ORDER BY updated_at DESC, id LIMIT ?1", limit)
    }

    pub fn stale_notes(&self, limit: usize) -> Result<Vec<Value>, String> {
        self.notes_where("SELECT id FROM notes WHERE replaced_by IS NULL AND stale = 1 ORDER BY path, id LIMIT ?1", limit)
    }

    pub fn notes_by_top_folder(&self) -> Result<std::collections::HashMap<String, i64>, String> {
        let mut out = std::collections::HashMap::new();
        let mut stmt = self.con.prepare("SELECT path FROM notes WHERE replaced_by IS NULL").map_err(e)?;
        for path in stmt.query_map([], |r| r.get::<_, String>(0)).map_err(e)?.flatten() {
            let top = if path.is_empty() { String::new() } else { crate::store::file_of(&path).split('/').next().unwrap_or("").to_string() };
            *out.entry(top).or_insert(0) += 1;
        }
        Ok(out)
    }

    /// Stale notes on the files this session edited that a Stop check has not raised yet in this session.
    pub fn session_stale_notes(&self, session: Option<&str>) -> Result<Vec<Value>, String> {
        let Some(session) = session.filter(|s| !s.is_empty()) else { return Ok(vec![]) };
        let mut stmt = self.con.prepare("SELECT DISTINCT path FROM events WHERE session = ?1 AND kind = 'edit' ORDER BY path").map_err(e)?;
        let paths: Vec<Option<String>> = stmt.query_map([session], |r| r.get(0)).map_err(e)?.flatten().collect();
        let mut stmt = self.con.prepare("SELECT detail FROM events WHERE session = ?1 AND kind = 'hook:Stop'").map_err(e)?;
        let mut raised: HashSet<String> = HashSet::new();
        for detail in stmt.query_map([session], |r| r.get::<_, Option<String>>(0)).map_err(e)?.flatten() {
            raised.extend(detail.unwrap_or_default().split_whitespace().map(str::to_string));
        }
        let mut seen: HashSet<String> = HashSet::new();
        let mut out = Vec::new();
        for path in paths.into_iter().flatten() {
            for note in self.notes_on(&path, false, true, 40)? {
                let id = note["id"].as_str().unwrap_or("").to_string();
                if note["stale"].as_i64().unwrap_or(0) != 0 && !raised.contains(&id) && seen.insert(id) {
                    out.push(note);
                }
            }
        }
        Ok(out)
    }
}

// ---- which lines and symbols an edit is about to change ----

fn str_field<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// 1-based line numbers an edit is about to change, as far as its input shows (Claude Edit/MultiEdit old_string,
/// Codex patch lines; a pure insertion's context lines say where it lands).
pub fn touched_lines(text: &str, payload: &Value, rel: &str) -> Vec<usize> {
    let tool = str_field(payload, "tool_name").unwrap_or("");
    let empty = json!({});
    let data = payload.get("tool_input").filter(|d| d.is_object()).unwrap_or(&empty);
    let mut needles: Vec<String> = Vec::new();
    if tool == "Edit" {
        if let Some(s) = str_field(data, "old_string") {
            needles.push(s.to_string());
        }
    } else if tool == "MultiEdit" {
        if let Some(edits) = data.get("edits").and_then(Value::as_array) {
            needles.extend(edits.iter().filter_map(|e| str_field(e, "old_string")).map(str::to_string));
        }
    } else if tool == "apply_patch" {
        if let Some(command) = str_field(data, "command") {
            let (mut removed, mut context, mut mine) = (Vec::new(), Vec::new(), false);
            for line in command.split('\n') {
                if line.starts_with("*** ") {
                    let named = line.split_once(": ").map(|(_, r)| r).unwrap_or(line).trim().replace('\\', "/");
                    let named = named.trim_start_matches(['.', '/']);
                    mine = line.starts_with("*** Update File:")
                        && !named.is_empty()
                        && (named == rel || rel.ends_with(&format!("/{named}")) || named.ends_with(&format!("/{rel}")));
                    continue;
                }
                if !mine {
                    continue;
                }
                if let Some(rest) = line.strip_prefix('-').filter(|r| !r.trim().is_empty()) {
                    removed.push(rest.to_string());
                } else if let Some(rest) = line.strip_prefix("@@").filter(|r| !r.trim().is_empty()) {
                    removed.push(rest.trim().to_string());
                } else if let Some(rest) = line.strip_prefix(' ').filter(|r| !r.trim().is_empty()) {
                    context.push(rest.to_string());
                }
            }
            needles.extend(if removed.is_empty() { context } else { removed });
        }
    }
    let mut out: std::collections::BTreeSet<usize> = std::collections::BTreeSet::new();
    for needle in needles {
        if needle.trim().is_empty() {
            continue;
        }
        let (at, needle) = match text.find(&needle) {
            Some(at) => (at, needle.as_str()),
            None => match text.find(needle.trim()) {
                Some(at) => (at, needle.trim()),
                None => continue,
            },
        };
        let first = text[..at].matches('\n').count() + 1;
        out.extend(first..first + needle.matches('\n').count() + 1);
    }
    out.into_iter().collect()
}

/// Symbol paths (innermost: a method rather than its class) that contain the lines this edit is about to change.
pub fn touched_symbols(store: &Store, root: &str, rel: &str, payload: &Value) -> Vec<String> {
    let Some(safe_path) = scan::safe_repo_file_path(root, rel) else { return vec![] };
    let Ok(meta) = std::fs::symlink_metadata(&safe_path) else { return vec![] };
    let Ok(size) = i64::try_from(meta.len()) else { return vec![] };
    let Some(text) = read_text(root, rel, Some(size)) else { return vec![] };
    let lines = touched_lines(&text, payload, rel);
    if lines.is_empty() {
        return vec![];
    }
    let mut spans: Vec<(i64, i64, String)> = store
        .file_nodes(root, rel)
        .unwrap_or_default()
        .into_values()
        .filter(|n| n.kind == "symbol" && n.line.unwrap_or(0) != 0)
        .map(|n| (n.line.unwrap_or(0), n.end_line.or(n.line).unwrap_or(0), n.path))
        .collect();
    spans.sort_by(|a, b| a.2.cmp(&b.2));
    let mut out: Vec<String> = Vec::new();
    for line in lines {
        let line = line as i64;
        let best = spans.iter().filter(|s| s.0 <= line && line <= s.1).min_by_key(|s| (s.1 - s.0, -s.0));
        if let Some(best) = best {
            if !out.contains(&best.2) {
                out.push(best.2.clone());
            }
        }
    }
    out
}

// ---- the hook ----

fn patch_paths(command: &str) -> Vec<String> {
    static R: OnceLock<Regex> = OnceLock::new();
    let r = R.get_or_init(|| Regex::new(r"(?m)^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$").unwrap());
    r.captures_iter(command).map(|c| c[1].trim().to_string()).collect()
}

pub fn target_paths(payload: &Value, root: &str) -> Vec<String> {
    let tool = str_field(payload, "tool_name").unwrap_or("");
    let data = payload.get("tool_input");
    let mut raw: Vec<String> = Vec::new();
    match data {
        Some(d) if d.is_object() => {
            for key in ["file_path", "notebook_path"] {
                if let Some(s) = str_field(d, key) {
                    raw.push(s.to_string());
                }
            }
            if tool == "apply_patch" {
                if let Some(c) = str_field(d, "command") {
                    raw.extend(patch_paths(c));
                }
            }
        }
        Some(Value::String(s)) if tool == "apply_patch" => raw.extend(patch_paths(s)),
        _ => {}
    }
    let canon_root = std::fs::canonicalize(root)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| root.to_string());
    let base = str_field(payload, "cwd")
        .filter(|c| !c.is_empty() && !c.contains('\0') && c.starts_with('/'))
        .unwrap_or(&canon_root);
    let root_prefix = if canon_root == "/" { "/".to_string() } else { format!("{canon_root}/") };
    let mut out: Vec<String> = Vec::new();
    for item in raw {
        if item.contains('\0') {
            continue;
        }
        let joined = if item.starts_with('/') { item.clone() } else { format!("{base}/{item}") };
        let Some(full) = scan::resolve_path_preserving_tail(&joined) else { continue };
        let Some(rel) = full.strip_prefix(&root_prefix).map(str::to_string) else { continue };
        if rel.is_empty() || rel == "." {
            continue;
        }
        if !out.contains(&rel) {
            out.push(rel);
        }
    }
    out.truncate(MAX_PATHS);
    out
}

fn output(event: &str, text: &str) -> Option<String> {
    if text.is_empty() {
        return None;
    }
    Some(json!({"hookSpecificOutput": {"hookEventName": event, "additionalContext": clip(text, CONTEXT_CHARS)}}).to_string())
}

pub fn stop_check_on(store: &Store) -> bool {
    std::env::var("CODE_MAP_STOP_CHECK").map(|v| v == "1").unwrap_or(false) || store.setting("stop-check").as_deref() == Some("on")
}

fn stop_reason(notes: &[Value]) -> String {
    let lines: Vec<String> = notes.iter().take(12).map(|n| note_line(n, 200)).collect();
    format!(
        "code-map: these notes are on files edited in this session and were marked stale by the edits:\n{}\nFor each one, map_note_update with \
         confirm=true if it still holds, or map_note with replaces=<id> and the corrected text if it does not. Then finish the reply.",
        lines.join("\n")
    )
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|f| f != 0.0).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(o)) => !o.is_empty(),
    }
}

fn skip_prompt(prompt: Option<&str>) -> bool {
    match prompt {
        None => true,
        Some(p) => p.trim().is_empty() || p.trim_start().starts_with("<task-notification>"),
    }
}

/// The JSON text to print, or None to print nothing.
pub fn handle(event: &str, payload: &Value) -> Result<Option<String>, String> {
    if !payload.is_object() {
        return Ok(None);
    }
    let cwd = str_field(payload, "cwd").filter(|c| !c.is_empty()).map(str::to_string).unwrap_or_default();
    let Ok(info) = scan::repo_info(&cwd) else { return Ok(None) };
    let path = scan::db_path(&info);
    if event != "SessionStart" && !std::path::Path::new(&path).exists() {
        return Ok(None);
    }
    let mut store = Store::open(&path)?;
    let root = info.root.clone();
    match event {
        "SessionStart" => {
            let result = scan::scan(&mut store, &root)?;
            store.prune_events(5000)?;
            Ok(output(event, &session_context(&store, &info, result.applied.newly_stale)?))
        }
        "UserPromptSubmit" => {
            let prompt = str_field(payload, "prompt");
            if skip_prompt(prompt) {
                return Ok(None);
            }
            let hits = store.search(&root, prompt.unwrap_or(""), 6, true, true)?;
            store.record_event(&root, "hook:UserPromptSubmit", None, Some(&format!("notes={}", hits.len())), None)?;
            if hits.is_empty() {
                return Ok(None);
            }
            let notes: Vec<Value> = hits.into_iter().map(|h| h["note"].clone()).collect();
            Ok(output(event, &notes_block("code-map notes that match this request:", &notes, NOTE_TEXT_CHARS)))
        }
        "PreToolUse" | "PostToolUse" => {
            if !EDIT_TOOLS.contains(&str_field(payload, "tool_name").unwrap_or("")) {
                return Ok(None);
            }
            let paths = target_paths(payload, &root);
            if paths.is_empty() {
                return Ok(None);
            }
            let mut parts: Vec<String> = Vec::new();
            for rel in &paths {
                if event == "PreToolUse" {
                    let mut notes = store.notes_on(rel, true, true, 40)?;
                    let touched = touched_symbols(&store, &root, rel, payload);
                    let names: Vec<&str> = touched.iter().filter_map(|t| t.split_once('#').map(|(_, s)| s)).collect();
                    let detail = format!("notes={} touched={}", notes.len(), take_chars(&names.join(","), 200));
                    store.record_event(&root, "hook:PreToolUse", Some(rel), Some(&detail), None)?;
                    if !notes.is_empty() {
                        let new = if store.node(&root, rel).is_some() { "" } else { " (a new file; the notes come from its folders)" };
                        let mut head = format!("code-map notes on {rel}{new}");
                        if !touched.is_empty() {
                            let mut near: HashSet<String> = touched.iter().cloned().collect();
                            for t in &touched {
                                near.extend(ancestors(t).into_iter().filter(|a| a.contains('#')));
                            }
                            notes.sort_by_key(|n| {
                                let p = n["path"].as_str().unwrap_or("");
                                if near.contains(p) {
                                    0
                                } else if !p.contains('#') && p == rel {
                                    1
                                } else if p.contains('#') {
                                    2
                                } else {
                                    3
                                }
                            });
                            head.push_str(&format!(" (this edit touches {}; notes on it come first)", names.join(", ")));
                        }
                        parts.push(notes_block(&format!("{head}:"), &notes, NOTE_TEXT_CHARS));
                    }
                } else {
                    let r = scan::refresh_file(&mut store, &root, rel, str_field(payload, "session_id"))?;
                    if !r.ids.is_empty() {
                        let what: Vec<&str> = r.changed.iter().take(8).filter_map(|c| c.split_once('#').map(|(_, s)| s)).collect();
                        let what = if what.is_empty() { String::new() } else { format!(" (changed: {})", what.join(", ")) };
                        parts.push(format!(
                            "code-map: {} note(s) on {rel} were written before this edit and are now marked stale: {}{what}. Notes on parts this \
                             edit did not change stay as they were. map_note_update with confirm=true keeps a note that still holds; map_note with \
                             replaces=<id> supersedes one that does not.",
                            r.ids.len(),
                            r.ids.join(", ")
                        ));
                    }
                }
            }
            let text: Vec<String> = parts.into_iter().filter(|p| !p.is_empty()).collect();
            Ok(output(event, &text.join("\n")))
        }
        "Stop" => {
            if !stop_check_on(&store) || truthy(payload.get("stop_hook_active")) {
                return Ok(None);
            }
            let session = str_field(payload, "session_id");
            let notes = store.session_stale_notes(session)?;
            if notes.is_empty() {
                return Ok(None);
            }
            let ids: Vec<&str> = notes.iter().filter_map(|n| n["id"].as_str()).collect();
            store.record_event(&root, "hook:Stop", None, Some(&ids.join(" ")), session)?;
            Ok(Some(json!({"decision": "block", "reason": clip(&stop_reason(&notes), CONTEXT_CHARS)}).to_string()))
        }
        _ => Ok(None),
    }
}

fn open_append_nofollow(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "refusing to append to symlink or non-regular file"));
        }
    }
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(0x0100); // O_NOFOLLOW
    }
    #[cfg(all(target_os = "linux", any(target_arch = "aarch64", target_arch = "arm")))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(0x10000); // O_NOFOLLOW
    }
    #[cfg(all(target_os = "linux", not(any(target_arch = "aarch64", target_arch = "arm"))))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(0x20000); // O_NOFOLLOW
    }
    opts.open(path)
}

fn log_error(payload: Option<&Value>, error: &str) {
    let cwd = payload.and_then(|p| str_field(p, "cwd")).unwrap_or("").to_string();
    if let Ok(info) = scan::repo_info(&cwd) {
        let db = scan::db_path(&info);
        // Only next to an existing map: a repository that never used code-map gets no code-map folder from a hook.
        if let Some(folder) = std::path::Path::new(&db).parent() {
            let folder_ok = std::fs::symlink_metadata(folder)
                .map(|m| m.file_type().is_dir() && !m.file_type().is_symlink())
                .unwrap_or(false);
            if folder_ok {
                use std::io::Write;
                if let Ok(mut f) = open_append_nofollow(&folder.join("hook-errors.log")) {
                    let _ = writeln!(f, "{} {}", now_ms(), take_chars(error, 500));
                }
            }
        }
    }
}

/// Entry for `code-map hook <Event>`: never fails, never blocks except the opt-in Stop check.
pub fn main(event: &str, stdin_text: &str) -> Option<String> {
    let payload: Value = if stdin_text.trim().is_empty() {
        json!({})
    } else {
        match serde_json::from_str(stdin_text) {
            Ok(v) => v,
            Err(err) => {
                log_error(None, &format!("bad hook input: {err}"));
                return None;
            }
        }
    };
    match handle(event, &payload) {
        Ok(out) => out,
        Err(err) => {
            log_error(Some(&payload), &err);
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn touched_lines_for_edits_and_patches() {
        let text = "a\nb\nc\nd\n";
        let edit = json!({"tool_name": "Edit", "tool_input": {"old_string": "b\nc"}});
        assert_eq!(touched_lines(text, &edit, "x.py"), vec![2, 3]);
        let patch = json!({"tool_name": "apply_patch", "tool_input": {"command": "*** Begin Patch\n*** Update File: src/x.py\n@@\n c\n+new\n d\n*** End Patch"}});
        assert_eq!(touched_lines(text, &patch, "src/x.py"), vec![3, 4]);
        let other = json!({"tool_name": "apply_patch", "tool_input": {"command": "*** Update File: other.py\n-b\n"}});
        assert!(touched_lines(text, &other, "src/x.py").is_empty());
    }

    #[test]
    fn views_match_python_wording() {
        let note = json!({"id": "n-1", "path": "", "text": "a  b\nc", "kind": "rule", "time_state": "present", "stale": 1});
        assert_eq!(note_line(&note, 300), "- (repository) [rule, present, stale] n-1: a b c");
        let long = "x".repeat(50);
        assert_eq!(clip(&long, 45), "xxxxx\n… (cut; map_node or map_search show the rest)");
        assert_eq!(patch_paths("*** Add File: a/b.py\n*** Update File: c.py  \n"), vec!["a/b.py", "c.py"]);
    }
}
