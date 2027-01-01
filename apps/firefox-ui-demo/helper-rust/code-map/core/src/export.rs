//! git compatibility for the meaning (port of the Python v0 export.py and wm.py): notes as deterministic JSONL (same
//! notes, same bytes: sorted keys, compact separators), and back; and notes from a WM file map, on request only.
//! Structure is not exported: the scan rebuilds it from git. The SQLite file stays the source of truth.

use crate::notes::{compose_hangul, contains_secret, norm_path, NewNote, MAX_NOTE_CHARS, NOTE_KINDS, TIME_STATES};
use crate::store::Store;
use regex::Regex;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Read;
use std::sync::OnceLock;

const MAX_WM_DEPTH: usize = 64;
const MAX_WM_BYTES: u64 = 16 * 1024 * 1024;

fn e<T: std::fmt::Display>(err: T) -> String {
    err.to_string()
}

fn int_of(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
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

fn shown(v: &Value) -> String {
    v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())
}

enum Revision {
    Import,
    // None means that the caller observed no local row for this id.
    Observed(Option<i64>),
}

impl Store {
    pub fn all_notes(&self) -> Result<Vec<Value>, String> {
        let mut stmt = self.con.prepare("SELECT id FROM notes ORDER BY id").map_err(e)?;
        let ids: Vec<String> = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(e)?.flatten().collect();
        Ok(ids.iter().filter_map(|id| self.get_note(id)).collect())
    }

    /// Import one exported note: insert it, or replace an older copy (newer updated_at wins). Returns added | updated | kept.
    pub fn upsert_note(&mut self, note: &Value) -> Result<&'static str, String> {
        self.write_exported_note(note, Revision::Import)
    }

    /// Wiki edits must match the local revision even when the incoming
    /// timestamp is newer. Imports still use the usual newest-wins rule.
    pub fn write_wiki_note(&mut self, request: &Value) -> Result<&'static str, String> {
        let memo = &request["memo"];
        if memo["author"] != "agent" || memo["kind"] != "note" || memo["time_state"] != "present" {
            return Err("expected a present agent note".into());
        }
        let expected = match request.get("localRev") {
            Some(Value::Null) => None,
            Some(value) => Some(value.as_i64().filter(|n| *n > 0).ok_or("invalid localRev")?),
            None => return Err("missing localRev".into()),
        };
        self.write_exported_note(memo, Revision::Observed(expected))
    }

    fn write_exported_note(&mut self, note: &Value, revision: Revision) -> Result<&'static str, String> {
        static ID: OnceLock<Regex> = OnceLock::new();
        for key in ["id", "path", "text", "kind", "time_state", "author", "created_at", "updated_at"] {
            if note.get(key).is_none() {
                return Err(format!("exported note lacks {key}"));
            }
        }
        let id = shown(&note["id"]);
        let id_re = ID.get_or_init(|| Regex::new(r"^n-[0-9a-f]{12}$").unwrap());
        if !id_re.is_match(&id) {
            return Err(format!("bad note id {id}"));
        }
        let path = norm_path(note["path"].as_str().ok_or("path must be a string")?)?;
        let text = note["text"].as_str().ok_or("text must be a string")?;
        if text.trim().is_empty() || text.chars().count() > MAX_NOTE_CHARS {
            return Err(format!("note {id} text is empty or longer than {MAX_NOTE_CHARS} characters"));
        }
        let (kind, time_state) = (shown(&note["kind"]), shown(&note["time_state"]));
        let source = match note.get("source") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(s.as_str()),
            Some(_) => return Err(format!("note {id} source must be a string or null")),
        };
        if !NOTE_KINDS.contains(&kind.as_str())
            || !TIME_STATES.contains(&time_state.as_str())
            || contains_secret(text)
            || source.map(contains_secret).unwrap_or(false)
        {
            return Err(format!("note {id} has an unknown kind or time state, or looks like a secret"));
        }
        let created = int_of(&note["created_at"]).ok_or("created_at must be a number")?;
        let updated = int_of(&note["updated_at"]).ok_or("updated_at must be a number")?;
        let anchor = match note.get("anchor_blob") {
            None | Some(Value::Null) => None,
            Some(value) => Some(value.as_str().ok_or("anchor_blob must be a string or null")?),
        };
        let replaced_by = match note.get("replaced_by") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if s.is_empty() => None,
            Some(Value::String(s)) if id_re.is_match(s) => Some(s.as_str()),
            Some(_) => return Err(format!("note {id} has invalid replaced_by")),
        };
        let stale = truthy(note.get("stale")) as i64;
        let author = shown(&note["author"]);
        let tx = self.con.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(e)?;
        let current_updated: Option<i64> = tx
            .query_row("SELECT updated_at FROM notes WHERE id = ?1", [&id], |r| r.get(0))
            .optional()
            .map_err(e)?;
        if let Revision::Observed(expected) = revision {
            if current_updated != expected {
                return Ok("conflict");
            }
        }
        if let Some(cur_u) = current_updated {
            if cur_u >= updated {
                return Ok("kept");
            }
        }
        if current_updated.is_some() {
            tx.execute(
                "UPDATE notes SET path=?1, text=?2, kind=?3, time_state=?4, author=?5, source=?6, anchor_blob=?7, created_at=?8, updated_at=?9, replaced_by=?10, stale=?11 WHERE id = ?12",
                params![path, text, kind, time_state, author, source, anchor, created, updated, replaced_by, stale, id],
            )
        } else {
            tx.execute(
                "INSERT INTO notes (path, text, kind, time_state, author, source, anchor_blob, created_at, updated_at, replaced_by, stale, id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
                params![path, text, kind, time_state, author, source, anchor, created, updated, replaced_by, stale, id],
            )
        }
        .map_err(e)?;
        tx.execute("DELETE FROM search WHERE ref = ?1", [format!("note:{id}")]).map_err(e)?;
        if replaced_by.is_none() {
            let search_path = compose_hangul(&path);
            let search_body = compose_hangul(text);
            tx.execute("INSERT INTO search (ref, root, path, body) VALUES (?1, '', ?2, ?3)", params![format!("note:{id}"), search_path, search_body]).map_err(e)?;
        }
        tx.commit().map_err(e)?;
        Ok(if current_updated.is_some() { "updated" } else { "added" })
    }
}

/// Deterministic JSONL: a header line, then every note (replaced ones too) by id, keys sorted, compact.
pub fn export_notes(store: &Store) -> Result<String, String> {
    let mut lines = vec![json!({"code_map_notes": 1}).to_string()];
    for note in store.all_notes()? {
        lines.push(note.to_string());
    }
    Ok(lines.join("\n") + "\n")
}

pub struct ImportCounts {
    pub added: usize,
    pub updated: usize,
    pub kept: usize,
    pub errors: Vec<String>,
}

pub fn import_notes(store: &mut Store, text: &str) -> ImportCounts {
    let mut counts = ImportCounts { added: 0, updated: 0, kept: 0, errors: vec![] };
    for (number, line) in text.lines().enumerate().map(|(i, l)| (i + 1, l.trim())) {
        if line.is_empty() {
            continue;
        }
        let Ok(row) = serde_json::from_str::<Value>(line) else {
            counts.errors.push(format!("line {number}: not JSON"));
            continue;
        };
        if !row.is_object() {
            counts.errors.push(format!("line {number}: expected JSON object"));
            continue;
        }
        if row.get("code_map_notes").is_some() && row.get("id").is_none() {
            if row.get("code_map_notes").and_then(Value::as_i64) != Some(1) {
                counts.errors.push(format!("line {number}: unsupported code_map_notes version {}", row["code_map_notes"]));
            }
            continue;
        }
        match store.upsert_note(&row) {
            Ok("added") => counts.added += 1,
            Ok("updated") => counts.updated += 1,
            Ok(_) => counts.kept += 1,
            Err(problem) => counts.errors.push(format!("line {number}: {problem}")),
        }
    }
    counts
}

// ---- WM file map (.claude/wm/file-map.json) ----

const FLAT_SECTIONS: [&str; 3] = ["directories", "key_files", "files"];

/// [(path, note, time_state)] with a non-empty note, in a stable order.
pub fn wm_entries(data: &Value) -> Vec<(String, String, String)> {
    let mut out: BTreeMap<String, (String, String)> = BTreeMap::new();
    fn put(out: &mut BTreeMap<String, (String, String)>, path: &str, note: Option<&Value>, t: Option<&Value>) {
        let Some(note) = note.and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()) else { return };
        let path = path.trim().trim_end_matches('/').to_string();
        let t = t.and_then(Value::as_str).filter(|t| TIME_STATES.contains(t)).unwrap_or("present");
        out.insert(path, (note.to_string(), t.to_string()));
    }
    fn walk(out: &mut BTreeMap<String, (String, String)>, node: &serde_json::Map<String, Value>, prefix: &str, depth: usize) {
        if depth >= MAX_WM_DEPTH {
            return;
        }
        for (key, value) in node {
            let Some(obj) = value.as_object() else { continue };
            if !(obj.contains_key("note") || obj.contains_key("t") || obj.contains_key("children")) {
                continue;
            }
            let path = format!("{prefix}{key}");
            put(out, &path, obj.get("note"), obj.get("t"));
            if let Some(children) = obj.get("children").and_then(Value::as_object) {
                let next = if path.ends_with('/') { path.clone() } else { format!("{path}/") };
                walk(out, children, &next, depth + 1);
            }
        }
    }
    let Some(map) = data.as_object() else { return vec![] };
    if FLAT_SECTIONS.iter().any(|s| map.get(*s).map(Value::is_object).unwrap_or(false)) {
        for section in FLAT_SECTIONS {
            if let Some(entries) = map.get(section).and_then(Value::as_object) {
                for (path, value) in entries {
                    match value.as_object() {
                        Some(obj) => put(&mut out, path, obj.get("note"), obj.get("t")),
                        None => put(&mut out, path, Some(value), None),
                    }
                }
            }
        }
    } else {
        let tree = map.get("tree").and_then(Value::as_object).unwrap_or(map);
        walk(&mut out, tree, "", 0);
    }
    out.into_iter().map(|(p, (n, t))| (p, n, t)).collect()
}

pub struct WmCounts {
    pub added: usize,
    pub replaced: usize,
    pub same: usize,
    pub cut: usize,
    pub refused: Vec<String>,
}

pub fn import_wm(store: &mut Store, data: &Value, root: Option<&str>, source: Option<&str>) -> WmCounts {
    let mut counts = WmCounts { added: 0, replaced: 0, same: 0, cut: 0, refused: vec![] };
    for (path, mut note, time_state) in wm_entries(data) {
        if note.chars().count() > MAX_NOTE_CHARS {
            note = format!("{} …", note.chars().take(MAX_NOTE_CHARS - 2).collect::<String>().trim_end());
            counts.cut += 1;
        }
        let norm = match norm_path(&path) {
            Ok(n) => n,
            Err(problem) => {
                counts.refused.push(format!("{path}: {problem}"));
                continue;
            }
        };
        let current: Vec<Value> = store
            .notes_on(&norm, false, false, 40)
            .unwrap_or_default()
            .into_iter()
            .filter(|n| n["path"] == norm.as_str() && n["author"] == "wm")
            .collect();
        if current.iter().any(|n| n["text"] == note.as_str()) {
            counts.same += 1;
            continue;
        }
        let replaces = current.last().and_then(|n| n["id"].as_str()).map(str::to_string);
        let new = NewNote { path: &norm, text: &note, kind: "note", time_state: &time_state, author: "wm", source, replaces: replaces.as_deref() };
        match store.add_note(root, &new) {
            Ok(_) => {
                if replaces.is_some() {
                    counts.replaced += 1
                } else {
                    counts.added += 1
                }
            }
            Err(problem) => counts.refused.push(format!("{path}: {problem}")),
        }
    }
    counts
}

pub fn load_wm(path: &str) -> Result<(Value, String), String> {
    let meta = std::fs::metadata(path).map_err(e)?;
    if !meta.file_type().is_file() {
        return Err("wm file-map path must be a regular file".into());
    }
    if meta.len() > MAX_WM_BYTES {
        return Err(format!("wm file-map exceeds maximum size ({MAX_WM_BYTES} bytes)"));
    }
    let file = std::fs::File::open(path).map_err(e)?;
    let mut buf = Vec::new();
    file.take(MAX_WM_BYTES + 1).read_to_end(&mut buf).map_err(e)?;
    if buf.len() as u64 > MAX_WM_BYTES {
        return Err(format!("wm file-map exceeds maximum size ({MAX_WM_BYTES} bytes)"));
    }
    let text = String::from_utf8(buf).map_err(e)?;
    let data: Value = serde_json::from_str(&text).map_err(e)?;
    let mut label = String::from("wm file-map");
    if let Some(map) = data.as_object() {
        if truthy(map.get("version")) || truthy(map.get("updated")) {
            let version = map.get("version").map(shown).unwrap_or_else(|| "?".into());
            let updated = map.get("updated").map(shown).unwrap_or_default();
            label.push_str(&format!(" v{version} {updated}"));
        }
    }
    Ok((data, label.trim().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wm_shapes() {
        let flat = json!({"directories": {"src/": "the source"}, "key_files": {"a.py": {"note": "entry", "t": "future"}}, "files": {"b.py": ""}});
        assert_eq!(wm_entries(&flat), vec![("a.py".into(), "entry".into(), "future".into()), ("src".into(), "the source".into(), "present".into())]);
        let nested = json!({"tree": {"src/": {"note": "code", "children": {"x.py": {"t": "past", "note": "old"}}}}});
        assert_eq!(wm_entries(&nested), vec![("src".into(), "code".into(), "present".into()), ("src/x.py".into(), "old".into(), "past".into())]);
    }
}
