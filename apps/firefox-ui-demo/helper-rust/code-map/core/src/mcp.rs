//! code-map MCP server over stdio (newline-delimited JSON-RPC 2.0), a port of the Python v0 mcp_server.py.
//! Tools read the map and write notes.
//!
//! Which repository: a tool's `cwd` argument, else CODE_MAP_ROOT, else CLAUDE_PROJECT_DIR, else the server's working
//! directory. A repository that was never scanned is scanned on the first tool call. When the server runs inside the
//! plugin folder (an installed Codex plugin starts it with cwd "."), it cannot know the session's repository, so
//! tools/list marks `cwd` as required.

use crate::bundles::{query_bundles, BundleQueryOptions};
use crate::hooks::{clip, note_line, notes_block, overview, search_view, CONTEXT_CHARS, NOTE_TEXT_CHARS};
use crate::notes::{compose_hangul, contains_secret, like_escape, mask_secrets, norm_path, repo_relative, NewNote, MAX_NOTE_CHARS, NOTE_KINDS, TIME_STATES};
use crate::scan::{self, RepoInfo};
use crate::store::{now_ms, Store};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, Read, Write};

pub const SERVER_VERSION: &str = "0.1.0";
const PROTOCOL_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const RESULT_CHARS: usize = 12000;
/// Maximum bytes accepted for a single newline-delimited JSON-RPC request line over stdio.
pub const MAX_MCP_LINE_BYTES: usize = 4 * 1024 * 1024;
/// Maximum number of messages accepted in a single JSON-RPC batch array.
pub const MAX_MCP_BATCH_LEN: usize = 64;
const MAX_OPEN_STORES: usize = 16;
const MAX_PLUGIN_MANIFEST_BYTES: u64 = 64 * 1024;
const MAX_CODEMAP_PATHS: usize = 64;
const MAX_SESSION_LEN: usize = 256;

fn tool_list() -> Value {
    let cwd = json!({"type": "string", "description": "A folder inside the repository (default: the session folder)."});
    let kind = json!({"type": "string", "enum": NOTE_KINDS,
        "description": "rule: must hold when editing this path. decision: why it is this way. warning: a pitfall. todo: work left. note: anything else."});
    let time = json!({"type": "string", "enum": TIME_STATES,
        "description": "present: true of the code now. future: planned or a candidate. alt: an alternative considered. past: was true before. vision: long-term direction."});
    json!([
        {"name": "map_overview",
         "description": "Summary of the code map for this repository: scan state, note counts, recent and stale notes.",
         "inputSchema": {"type": "object", "properties": {"cwd": cwd}, "additionalProperties": false}},
        {"name": "map_search",
         "description": "Find notes, files, folders and symbols whose path or text contains the words of a query (substring match, Korean included). Notes rank first.",
         "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}, "limit": {"type": "integer", "minimum": 1, "maximum": 25}, "cwd": cwd},
                         "required": ["query"], "additionalProperties": false}},
        {"name": "map_node",
         "description": "One path in the map: notes on it (then its symbols and folders), symbols, children, imports, importers, tests. Paths are relative to the repository root; a symbol is file#name; \"\" is the repository.",
         "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}, "cwd": cwd}, "required": ["path"], "additionalProperties": false}},
        {"name": "map_note",
         "description": "Add a note to a path (file, folder, symbol as file#name, or \"\" for the repository). Use it for what the code alone does not say: rules to keep, decisions and their reasons, pitfalls, planned changes (time_state future). replaces=<note id> supersedes an older note. Notes that look like secrets are refused.",
         "inputSchema": {"type": "object", "properties": {
             "path": {"type": "string"}, "text": {"type": "string", "maxLength": MAX_NOTE_CHARS}, "kind": kind, "time_state": time,
             "source": {"type": "string", "description": "Evidence: a commit, a document, a URL, a conversation."},
             "replaces": {"type": "string", "description": "Id of the note this one supersedes."}, "cwd": cwd},
             "required": ["path", "text"], "additionalProperties": false}},
        {"name": "map_note_update",
         "description": "Change a note in place (text, kind, time_state), or confirm=true to record that a stale note still holds after its file changed.",
         "inputSchema": {"type": "object", "properties": {
             "id": {"type": "string"}, "text": {"type": "string", "maxLength": MAX_NOTE_CHARS}, "kind": kind, "time_state": time,
             "confirm": {"type": "boolean"}, "cwd": cwd}, "required": ["id"], "additionalProperties": false}},
        {"name": "map_refresh",
         "description": "Rescan the repository now (folders, files, symbols, imports, tests). Unchanged files are reused, so it is cheap.",
         "inputSchema": {"type": "object", "properties": {"cwd": cwd}, "additionalProperties": false}},
    ])
}

fn e<T: std::fmt::Display>(err: T) -> String {
    err.to_string()
}

// ---- store pieces only the tools use ----

impl Store {
    pub fn children(&self, root: &str, path: &str, limit: usize) -> Result<(Vec<(String, String, String, i64)>, bool), String> {
        let mut stmt = self
            .con
            .prepare(
                "SELECT path, kind, name, line FROM nodes WHERE root = ?1 AND parent = ?2 \
                 ORDER BY CASE kind WHEN 'folder' THEN 0 WHEN 'file' THEN 1 ELSE 2 END, COALESCE(line, 0), path LIMIT ?3",
            )
            .map_err(e)?;
        let sql_limit = i64::try_from(limit.saturating_add(1)).unwrap_or(i64::MAX);
        let mut rows: Vec<(String, String, String, i64)> = stmt
            .query_map(params![root, path, sql_limit], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, Option<i64>>(3)?.unwrap_or(0))))
            .map_err(e)?
            .flatten()
            .collect();
        let more = rows.len() > limit;
        rows.truncate(limit);
        Ok((rows, more))
    }

    pub fn edges_of(&self, root: &str, path: &str) -> Result<(Vec<(String, String)>, Vec<(String, String)>), String> {
        let read = |sql: &str| -> Result<Vec<(String, String)>, String> {
            let mut stmt = self.con.prepare(sql).map_err(e)?;
            let rows = stmt.query_map(params![root, path], |r| Ok((r.get(0)?, r.get(1)?))).map_err(e)?;
            Ok(rows.flatten().collect())
        };
        Ok((
            read("SELECT dst, kind FROM edges WHERE root = ?1 AND src = ?2 ORDER BY kind, dst")?,
            read("SELECT src, kind FROM edges WHERE root = ?1 AND dst = ?2 ORDER BY kind, src")?,
        ))
    }

    /// Edit a note in place, or confirm it still holds after its file changed (clears stale, re-anchors).
    pub fn update_note(
        &mut self,
        id: Option<&str>,
        text: Option<&str>,
        kind: Option<&str>,
        time_state: Option<&str>,
        confirm: bool,
        root: Option<&str>,
    ) -> Result<Value, String> {
        let Some(id) = id else { return Err("no note None".into()) };
        let mut sets: Vec<(&str, rusqlite::types::Value)> = Vec::new();
        let mut new_text = None;
        if let Some(t) = text {
            let t = t.trim();
            if t.is_empty() || t.chars().count() > MAX_NOTE_CHARS || contains_secret(t) {
                return Err("note text is empty, too long, or looks like a secret".into());
            }
            sets.push(("text", t.to_string().into()));
            new_text = Some(t.to_string());
        }
        if let Some(k) = kind {
            if !NOTE_KINDS.contains(&k) {
                return Err(format!("kind must be one of {}", NOTE_KINDS.join(", ")));
            }
            sets.push(("kind", k.to_string().into()));
        }
        if let Some(ts) = time_state {
            if !TIME_STATES.contains(&ts) {
                return Err(format!("time_state must be one of {}", TIME_STATES.join(", ")));
            }
            sets.push(("time_state", ts.to_string().into()));
        }
        if confirm {
            sets.push(("stale", 0i64.into()));
        }
        let tx = self.con.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(e)?;
        let row: Option<(String, Option<String>)> = tx
            .query_row("SELECT path, replaced_by FROM notes WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(e)?;
        let Some((path, replaced_by)) = row else { return Err(format!("no note {id}")) };
        if let Some(by) = replaced_by {
            return Err(format!("note {id} was replaced by {by}"));
        }
        if sets.is_empty() {
            drop(tx);
            return self.get_note(id).ok_or_else(|| "note vanished".to_string());
        }
        if confirm {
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
            if let Some(anchor) = anchor {
                sets.push(("anchor_blob", anchor.into()));
            }
        }
        let at = now_ms();
        sets.push(("updated_at", at.into()));
        let sql = format!("UPDATE notes SET {} WHERE id = ?", sets.iter().map(|(k, _)| format!("{k} = ?")).collect::<Vec<_>>().join(", "));
        let mut values: Vec<rusqlite::types::Value> = sets.into_iter().map(|(_, v)| v).collect();
        values.push(id.to_string().into());
        tx.execute(&sql, rusqlite::params_from_iter(values.iter())).map_err(e)?;
        if let Some(t) = new_text {
            tx.execute("DELETE FROM search WHERE ref = ?1", [format!("note:{id}")]).map_err(e)?;
            let search_path = compose_hangul(&path);
            let search_body = compose_hangul(&t);
            tx.execute("INSERT INTO search (ref, root, path, body) VALUES (?1, '', ?2, ?3)", params![format!("note:{id}"), search_path, search_body]).map_err(e)?;
        }
        tx.execute("INSERT INTO events (at, root, kind, path, detail) VALUES (?1, ?2, 'note-update', ?3, ?4)", params![at, root, path, id]).map_err(e)?;
        tx.commit().map_err(e)?;
        self.get_note(id).ok_or_else(|| "note vanished".to_string())
    }
}

pub fn node_view(store: &Store, root: &str, path: &str) -> Result<String, String> {
    let node = if path.is_empty() { None } else { store.node(root, path) };
    let mut lines: Vec<String> = Vec::new();
    match &node {
        None if !path.is_empty() => {
            lines.push(format!("{path} is not in the map (no such file, folder or symbol in this checkout, or not scanned since it was added)."))
        }
        None => lines.push("(repository root)".into()),
        Some(n) => {
            let mut bits = vec![n.kind.clone()];
            if let Some(lang) = &n.lang {
                bits.push(lang.clone());
            }
            if let Some(blob) = n.blob.as_ref().filter(|b| !b.is_empty()) {
                bits.push(format!("blob {}", blob.chars().take(7).collect::<String>()));
            }
            if let Some(size) = n.size {
                bits.push(format!("{size} bytes"));
            }
            if let Some(line) = n.line.filter(|l| *l != 0) {
                bits.push(match n.end_line.filter(|e| *e != 0 && *e != line) {
                    Some(end) => format!("lines {line}-{end}"),
                    None => format!("line {line}"),
                });
            }
            if !n.tracked {
                bits.push("untracked".into());
            }
            lines.push(format!("{path} ({})", bits.join(", ")));
        }
    }
    let notes = store.notes_for(path, 40)?;
    let block = notes_block(&format!("Notes ({}, this path first, then its symbols and folders):", notes.len()), &notes, 300);
    lines.push(if block.is_empty() { "Notes: none.".into() } else { block });
    let kind = node.as_ref().map(|n| n.kind.as_str());
    if kind.is_none() || kind == Some("folder") {
        let (kids, more) = store.children(root, path, 60)?;
        if !kids.is_empty() {
            let names: Vec<String> = kids.iter().map(|(_, k, name, _)| format!("{name}{}", if k == "folder" { "/" } else { "" })).collect();
            lines.push(format!("Children: {}{}", names.join(", "), if more { " …" } else { "" }));
        }
    }
    if kind == Some("symbol") {
        let (kids, more) = store.children(root, path, 80)?;
        if !kids.is_empty() {
            let names: Vec<String> = kids.iter().map(|(_, _, name, line)| format!("{} (L{line})", name.rsplit('.').next().unwrap_or(name))).collect();
            lines.push(format!("Members: {}{}", names.join(", "), if more { " …" } else { "" }));
        }
    }
    if kind == Some("file") {
        let (kids, more) = store.children(root, path, 80)?;
        let symbols: Vec<&(String, String, String, i64)> = kids.iter().filter(|k| k.1 == "symbol").collect();
        if !symbols.is_empty() {
            let methods: i64 = store
                .con
                .query_row(
                    "SELECT COUNT(*) FROM nodes WHERE root = ?1 AND kind = 'symbol' AND parent LIKE ?2 ESCAPE '\\'",
                    params![root, like_escape(path) + "#%"],
                    |r| r.get(0),
                )
                .map_err(e)?;
            let names: Vec<String> = symbols.iter().map(|(_, _, name, line)| format!("{name} (L{line})")).collect();
            lines.push(format!(
                "Symbols: {}{}{}",
                names.join(", "),
                if more { " …" } else { "" },
                if methods > 0 { format!(" (+{methods} methods; map_node on a class lists them)") } else { String::new() }
            ));
        }
        let (out, inc) = store.edges_of(root, path)?;
        for (label, rows, k) in [("Imports", &out, "imports"), ("Imported by", &inc, "imports"), ("Tests", &out, "tests"), ("Tested by", &inc, "tests")] {
            let picked: Vec<&str> = rows.iter().filter(|r| r.1 == k).map(|r| r.0.as_str()).collect();
            if !picked.is_empty() {
                lines.push(format!("{label}: {}{}", picked.iter().take(25).copied().collect::<Vec<_>>().join(", "), if picked.len() > 25 { " …" } else { "" }));
            }
        }
    }
    Ok(lines.join("\n"))
}

// ---- the server ----

pub struct Server {
    cwd: String,
    plugin_root: Option<String>,
    client: Value,
    stores: HashMap<String, Store>,
    store_order: VecDeque<String>,
}

fn real(path: &str) -> String {
    std::fs::canonicalize(path).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| path.to_string())
}

/// A folder with a .codex-plugin or .claude-plugin manifest whose name is code-map.
pub fn is_code_map_plugin_folder(folder: &str) -> bool {
    [".codex-plugin", ".claude-plugin"].iter().any(|dir| {
        let manifest_path = format!("{folder}/{dir}/plugin.json");
        let Ok(meta) = std::fs::symlink_metadata(&manifest_path) else { return false };
        if !meta.file_type().is_file() || meta.len() > MAX_PLUGIN_MANIFEST_BYTES {
            return false;
        }
        let Ok(file) = std::fs::File::open(&manifest_path) else { return false };
        let mut buf = Vec::new();
        if file.take(MAX_PLUGIN_MANIFEST_BYTES + 1).read_to_end(&mut buf).is_err() || buf.len() as u64 > MAX_PLUGIN_MANIFEST_BYTES {
            return false;
        }
        serde_json::from_slice::<Value>(&buf).ok().map(|manifest| manifest["name"] == "code-map").unwrap_or(false)
    })
}

fn env_nonempty(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.is_empty())
}

impl Server {
    pub fn new(cwd: Option<String>) -> Server {
        let cwd = cwd.unwrap_or_else(|| std::env::current_dir().map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| ".".into()));
        // The plugin folder: CODE_MAP_PLUGIN_ROOT, else the folder above this binary's folder (<plugin>/bin/code-map).
        let plugin_root = env_nonempty("CODE_MAP_PLUGIN_ROOT").map(|p| real(&p)).or_else(|| {
            std::env::current_exe().ok().and_then(|exe| exe.parent().and_then(|bin| bin.parent()).map(|p| real(&p.to_string_lossy())))
        });
        Server { cwd, plugin_root, client: json!({}), stores: HashMap::new(), store_order: VecDeque::new() }
    }

    fn author(&self) -> String {
        if let Some(explicit) = env_nonempty("CODE_MAP_AUTHOR") {
            return explicit.chars().take(80).collect();
        }
        let name: String =
            self.client["name"].as_str().unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-')).take(40).collect();
        if name.is_empty() { "agent".into() } else { format!("agent:{name}") }
    }

    fn default_start(&self) -> Option<String> {
        for key in ["CODE_MAP_ROOT", "CLAUDE_PROJECT_DIR"] {
            if let Some(v) = env_nonempty(key) {
                return Some(v);
            }
        }
        let here = real(&self.cwd);
        if let Some(plugin) = &self.plugin_root {
            if &here == plugin || here.starts_with(&format!("{plugin}/")) {
                return None;
            }
        }
        // The binary may live outside the plugin folder (an EG-Desk build, a downloaded release): a folder holding
        // code-map's own plugin manifest is the plugin folder too, never the session's repository.
        if is_code_map_plugin_folder(&here) {
            return None;
        }
        Some(self.cwd.clone())
    }

    fn tools(&self) -> Value {
        let mut tools = tool_list();
        if self.default_start().is_none() {
            for tool in tools.as_array_mut().unwrap() {
                let schema = &mut tool["inputSchema"];
                schema["properties"]["cwd"] = json!({"type": "string", "description": "Required: the session's working directory (an absolute path inside the repository). This server runs from the plugin folder and cannot see where the session is."});
                let mut required = schema.get("required").and_then(Value::as_array).cloned().unwrap_or_default();
                required.push(json!("cwd"));
                schema["required"] = Value::Array(required);
            }
        }
        tools
    }

    fn resolve_repo_info(&self, args: &Value) -> Result<RepoInfo, String> {
        let start = match args.get("cwd") {
            None | Some(Value::Null) => self.default_start(),
            Some(Value::String(s)) => {
                if s.contains('\0') {
                    return Err("cwd must be a valid path string".into());
                }
                if s.is_empty() { self.default_start() } else { Some(s.clone()) }
            }
            Some(_) => return Err("cwd must be a valid path string".into()),
        };
        let Some(start) = start else {
            return Err("code-map does not know this session's repository: call again with cwd set to the session's working directory".into());
        };
        scan::repo_info(&start).map_err(|_| format!("{start} is not inside a git repository"))
    }

    fn open_store_cached(&mut self, info: &RepoInfo, scan_if_new: bool) -> Result<String, String> {
        let path = scan::db_path(info);
        if !self.stores.contains_key(&path) {
            if self.stores.len() >= MAX_OPEN_STORES {
                if let Some(evicted) = self.store_order.pop_front() {
                    self.stores.remove(&evicted);
                }
            }
            self.stores.insert(path.clone(), Store::open(&path)?);
            self.store_order.push_back(path.clone());
        }
        let store = self.stores.get_mut(&path).unwrap();
        if scan_if_new && store.root_info(&info.root).is_none() {
            scan::scan(store, &info.root)?;
        }
        Ok(path)
    }

    fn repo(&mut self, args: &Value) -> Result<(RepoInfo, String), String> {
        let info = self.resolve_repo_info(args)?;
        let path = self.open_store_cached(&info, true)?;
        Ok((info, path))
    }

    fn opt_str_param<'a>(params: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
        match params.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(s)) => {
                if s.contains('\0') {
                    return Err(format!("{key} must not contain NUL bytes"));
                }
                Ok(Some(s.as_str()))
            }
            Some(_) => Err(format!("{key} must be a string")),
        }
    }

    fn opt_bool_param(params: &Value, key: &str) -> Result<Option<bool>, String> {
        match params.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::Bool(b)) => Ok(Some(*b)),
            Some(_) => Err(format!("{key} must be a boolean")),
        }
    }

    fn opt_usize_param(params: &Value, key: &str, default: usize, min: usize, max: usize) -> Result<usize, String> {
        match params.get(key) {
            None | Some(Value::Null) => Ok(default),
            Some(Value::Number(n)) => {
                let val = if let Some(i) = n.as_i64() {
                    if i < 0 {
                        return Err(format!("{key} must be a non-negative integer"));
                    }
                    i as usize
                } else if let Some(u) = n.as_u64() {
                    usize::try_from(u).unwrap_or(max)
                } else {
                    return Err(format!("{key} must be an integer"));
                };
                Ok(val.clamp(min, max))
            }
            Some(_) => Err(format!("{key} must be an integer")),
        }
    }

    fn parse_paths_param(params: &Value, root: &str, max_paths: usize, require_file: bool) -> Result<(Vec<String>, bool), String> {
        let mut raw: Vec<&str> = Vec::new();
        let mut had_param = false;
        if let Some(p) = Self::opt_str_param(params, "path")? {
            had_param = true;
            raw.push(p);
        }
        match params.get("paths") {
            None | Some(Value::Null) => {}
            Some(Value::Array(items)) => {
                had_param = true;
                if items.len() > max_paths {
                    return Err(format!("paths exceeds maximum length ({max_paths})"));
                }
                for item in items {
                    let Some(s) = item.as_str() else {
                        return Err("paths entries must be strings".into());
                    };
                    if s.contains('\0') {
                        return Err("paths entries must not contain NUL bytes".into());
                    }
                    raw.push(s);
                }
            }
            Some(_) => return Err("paths must be an array of strings".into()),
        }
        let mut out = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for item in raw {
            let rel = norm_path(&repo_relative(item, root)?)?;
            if require_file && (rel.is_empty() || rel.contains('#')) {
                return Err("refresh path must be a repository-relative file path".into());
            }
            if seen.insert(rel.clone()) {
                out.push(rel);
            }
        }
        Ok((out, had_param))
    }

    fn codemap_context(&mut self, params: &Value) -> Result<Value, (i64, String)> {
        let limit = Self::opt_usize_param(params, "limit", 8, 1, 25).map_err(|m| (-32602, m))?;
        let include_overview = Self::opt_bool_param(params, "include_overview").map_err(|m| (-32602, m))?.unwrap_or(false);
        let create_if_missing = Self::opt_bool_param(params, "create_if_missing").map_err(|m| (-32602, m))?.unwrap_or(true);
        let query_opt = Self::opt_str_param(params, "query").map_err(|m| (-32602, m))?.map(str::to_string);
        let prompt_opt = Self::opt_str_param(params, "prompt").map_err(|m| (-32602, m))?.map(str::to_string);
        let specific_opt = Self::opt_bool_param(params, "specific").map_err(|m| (-32602, m))?;

        let info = self.resolve_repo_info(params).map_err(|m| (-32602, m))?;
        let root = info.root.clone();
        if !create_if_missing && params.get("cwd").is_some() && params["cwd"].as_str() != Some(root.as_str()) {
            return Err((-32602, "workspace must be the repository root".into()));
        }
        let (paths, had_paths) = Self::parse_paths_param(params, &root, MAX_CODEMAP_PATHS, false).map_err(|m| (-32602, m))?;
        let rid = scan::repo_id(&root).ok();
        let db = scan::db_path(&info);
        if !create_if_missing && !std::path::Path::new(&db).try_exists().map_err(|m| (-32000, e(m)))? {
            return Ok(json!({
                "root": root,
                "repo_id": rid.as_ref().and_then(|r| r.id.as_deref()),
                "shallow": rid.as_ref().map(|r| r.shallow).unwrap_or(false),
                "branch": info.branch,
                "head": info.head,
                "has_map": false,
                "counts": {"notes": 0, "stale": 0},
                "notes": [],
                "stale_notes": [],
                "context_text": "",
                "overview": Value::Null,
                "secrets_masked": 0,
            }));
        }

        // An embedded read must not migrate the database, create a missing
        // checkout index or reuse a writer opened by an earlier refresh.
        let readonly;
        let store = if create_if_missing {
            let key = self.open_store_cached(&info, true).map_err(|m| (-32000, m))?;
            self.stores.get(&key).unwrap()
        } else {
            readonly = Store::open_readonly(&db).map_err(|m| (-32000, m))?;
            &readonly
        };
        let (live_count, stale_count) = store.counts();

        let mut notes: Vec<Value> = Vec::new();
        let mut seen_ids: HashSet<String> = HashSet::new();
        for p in &paths {
            let found = store.notes_for(p, limit).map_err(|m| (-32000, m))?;
            for note in found {
                let id = note["id"].as_str().unwrap_or("").to_string();
                if seen_ids.insert(id) {
                    notes.push(note);
                    if notes.len() >= limit {
                        break;
                    }
                }
            }
            if notes.len() >= limit {
                break;
            }
        }

        let mut secrets_masked = 0usize;
        let using_prompt = query_opt.is_none() && prompt_opt.is_some();
        let raw_query = query_opt.as_deref().or(prompt_opt.as_deref());
        let specific = specific_opt.unwrap_or(using_prompt);
        if let Some(q) = raw_query {
            let trimmed = q.trim();
            if !trimmed.is_empty() && !trimmed.starts_with("<task-notification>") {
                let (masked, masked_n) = mask_secrets(trimmed);
                secrets_masked = masked_n;
                if notes.len() < limit {
                    let hits = store.search(&root, &masked, limit, true, specific).map_err(|m| (-32000, m))?;
                    for hit in hits {
                        let note = hit["note"].clone();
                        let id = note["id"].as_str().unwrap_or("").to_string();
                        if !id.is_empty() && seen_ids.insert(id) {
                            notes.push(note);
                            if notes.len() >= limit {
                                break;
                            }
                        }
                    }
                }
            }
        } else if !had_paths {
            let recent = store.recent_notes(limit).map_err(|m| (-32000, m))?;
            for note in recent {
                let id = note["id"].as_str().unwrap_or("").to_string();
                if !id.is_empty() && seen_ids.insert(id) {
                    notes.push(note);
                }
            }
        }

        let overview_text = if include_overview {
            Some(overview(store, &info, 5, 8).map_err(|m| (-32000, m))?)
        } else {
            None
        };
        let stale_notes: Vec<Value> = if include_overview {
            store.stale_notes(8).map_err(|m| (-32000, m))?
        } else {
            notes.iter().filter(|n| n["stale"].as_i64().unwrap_or(0) != 0).cloned().collect()
        };
        let context_text = if !notes.is_empty() {
            clip(&notes_block("code-map notes:", &notes, NOTE_TEXT_CHARS), CONTEXT_CHARS)
        } else if let Some(ov) = &overview_text {
            clip(ov, CONTEXT_CHARS)
        } else {
            String::new()
        };

        Ok(json!({
            "root": root,
            "repo_id": rid.as_ref().and_then(|r| r.id.as_deref()),
            "shallow": rid.as_ref().map(|r| r.shallow).unwrap_or(false),
            "branch": info.branch,
            "head": info.head,
            "has_map": true,
            "counts": {"notes": live_count, "stale": stale_count},
            "notes": notes,
            "stale_notes": stale_notes,
            "context_text": context_text,
            "overview": overview_text,
            "secrets_masked": secrets_masked,
        }))
    }

    fn codemap_refresh(&mut self, params: &Value) -> Result<Value, (i64, String)> {
        let full = Self::opt_bool_param(params, "full").map_err(|m| (-32602, m))?.unwrap_or(false);
        let create_if_missing = Self::opt_bool_param(params, "create_if_missing").map_err(|m| (-32602, m))?.unwrap_or(true);
        let session = Self::opt_str_param(params, "session").map_err(|m| (-32602, m))?.map(str::to_string);
        if let Some(ref s) = session {
            if s.len() > MAX_SESSION_LEN || s.bytes().any(|b| b < 0x20 || b == 0x7f) {
                return Err((-32602, "session must be a clean printable identifier".into()));
            }
            if contains_secret(s) {
                return Err((-32602, "session looks like a secret".into()));
            }
        }

        let info = self.resolve_repo_info(params).map_err(|m| (-32602, m))?;
        let root = info.root.clone();
        let (paths, had_paths) = Self::parse_paths_param(params, &root, MAX_CODEMAP_PATHS, !full).map_err(|m| (-32602, m))?;
        let db = scan::db_path(&info);
        if !create_if_missing && !self.stores.contains_key(&db) && !std::path::Path::new(&db).exists() {
            return Ok(json!({
                "mode": "skipped",
                "reason": "no_map",
                "root": root,
                "refreshed": [],
                "stale_ids": [],
                "changed": [],
                "file_changed": false,
            }));
        }

        let do_full = full || !had_paths;
        let db = self.open_store_cached(&info, !do_full).map_err(|m| (-32000, m))?;
        let store = self.stores.get_mut(&db).unwrap();

        if do_full {
            let r = scan::scan(store, &root).map_err(|m| (-32000, m))?;
            return Ok(json!({
                "mode": "scan",
                "root": r.root,
                "head": r.head,
                "branch": r.branch,
                "files": r.applied.files,
                "symbols": r.applied.symbols,
                "folders": r.folders,
                "edges": r.edges,
                "parsed": r.parsed,
                "reused": r.reused,
                "reanchored": r.reanchored,
                "newly_stale": r.applied.newly_stale,
                "written": r.applied.written,
            }));
        }

        let mut refreshed: Vec<Value> = Vec::with_capacity(paths.len());
        let mut stale_ids: Vec<String> = Vec::new();
        let mut seen_stale: HashSet<String> = HashSet::new();
        let mut changed: Vec<String> = Vec::new();
        let mut seen_changed: HashSet<String> = HashSet::new();
        let mut any_file_changed = false;

        for rel in &paths {
            let r = scan::refresh_file(store, &root, rel, session.as_deref()).map_err(|m| (-32000, m))?;
            any_file_changed |= r.file_changed;
            for id in &r.ids {
                if seen_stale.insert(id.clone()) {
                    stale_ids.push(id.clone());
                }
            }
            for sym in &r.changed {
                if seen_changed.insert(sym.clone()) {
                    changed.push(sym.clone());
                }
            }
            refreshed.push(json!({
                "path": rel,
                "stale_ids": r.ids,
                "changed": r.changed,
                "file_changed": r.file_changed,
            }));
        }

        Ok(json!({
            "mode": "files",
            "root": root,
            "refreshed": refreshed,
            "stale_ids": stale_ids,
            "changed": changed,
            "file_changed": any_file_changed,
        }))
    }

    fn codemap_links(&mut self, params: &Value) -> Result<Value, (i64, String)> {
        let limit = Self::opt_usize_param(params, "limit", 80, 1, 200).map_err(|m| (-32602, m))?;
        let include_commits = Self::opt_bool_param(params, "include_commits").map_err(|m| (-32602, m))?.unwrap_or(false);
        let include_bundles = Self::opt_bool_param(params, "include_bundles").map_err(|m| (-32602, m))?.unwrap_or(false);
        let from_rev = Self::opt_str_param(params, "from_rev").map_err(|m| (-32602, m))?.map(str::to_string);
        let to_rev = Self::opt_str_param(params, "to_rev").map_err(|m| (-32602, m))?.map(str::to_string);
        let commit_limit = match params.get("commit_limit") {
            None | Some(Value::Null) => None,
            Some(_) => Some(Self::opt_usize_param(params, "commit_limit", 64, 0, 512).map_err(|m| (-32602, m))?),
        };

        let info = self.resolve_repo_info(params).map_err(|m| (-32602, m))?;
        let root = info.root.clone();
        let (paths, had_paths) = Self::parse_paths_param(params, &root, MAX_CODEMAP_PATHS, false).map_err(|m| (-32602, m))?;
        let rid = scan::repo_id(&root).map_err(|m| (-32000, m))?;
        let confirmable = !rid.shallow && rid.id.is_some();

        // Strictly read-only: reuse cached store or open existing DB read-only; never create map.sqlite.
        let db = scan::db_path(&info);
        let owned_ro: Option<Store> = if !self.stores.contains_key(&db) && std::path::Path::new(&db).is_file() {
            Store::open_readonly(&db).ok()
        } else {
            None
        };
        let store_ref: Option<&Store> = self.stores.get(&db).or(owned_ro.as_ref());

        // Batch mode when `paths` array is explicitly supplied without single-target bundle expansion.
        if params.get("paths").map(|v| v.is_array()).unwrap_or(false) && !include_bundles && !include_commits {
            let mut anchors = Vec::with_capacity(paths.len());
            for target in &paths {
                let (exists, kind, anchor_blob, imports, imported_by, tests, tested_by) = if let Some(s) = store_ref.filter(|s| s.root_info(&root).is_some()) {
                    if target.is_empty() {
                        (true, "repo".to_string(), None, vec![], vec![], vec![], vec![])
                    } else if let Some(node) = s.node(&root, target) {
                        let edge_target = crate::store::file_of(target);
                        let (out, inc) = s.edges_of(&root, edge_target).map_err(|m| (-32000, m))?;
                        let imports: Vec<String> = out.iter().filter(|(_, k)| k == "imports").map(|(p, _)| p.clone()).take(limit).collect();
                        let tests: Vec<String> = out.iter().filter(|(_, k)| k == "tests").map(|(p, _)| p.clone()).take(limit).collect();
                        let imported_by: Vec<String> = inc.iter().filter(|(_, k)| k == "imports").map(|(p, _)| p.clone()).take(limit).collect();
                        let tested_by: Vec<String> = inc.iter().filter(|(_, k)| k == "tests").map(|(p, _)| p.clone()).take(limit).collect();
                        (true, node.kind, node.blob, imports, imported_by, tests, tested_by)
                    } else {
                        (false, "missing".to_string(), None, vec![], vec![], vec![], vec![])
                    }
                } else {
                    let opts = BundleQueryOptions {
                        from_rev: None,
                        to_rev: "HEAD".into(),
                        commit_limit: Some(0),
                        technical_limit: limit,
                        note_limit: 0,
                        ..BundleQueryOptions::default()
                    };
                    let b = query_bundles(&root, store_ref, target, &opts).map_err(|m| (-32000, m))?;
                    let t = b.technical_bundle;
                    (t.exists, t.target_kind.as_str().to_string(), t.blob, t.imports, t.importers, t.tests, t.tested_by)
                };
                anchors.push(json!({
                    "path": target,
                    "target_kind": kind,
                    "exists": exists,
                    "anchor_blob": anchor_blob,
                    "imports": imports,
                    "imported_by": imported_by,
                    "tests": tests,
                    "tested_by": tested_by,
                }));
            }
            return Ok(json!({
                "root": root,
                "repo_id": rid.id,
                "shallow": rid.shallow,
                "confirmable": confirmable,
                "auto_confirmed": false,
                "read_only": true,
                "head": info.head,
                "branch": info.branch,
                "anchors": anchors,
            }));
        }

        let target = if had_paths { paths.first().cloned().unwrap_or_default() } else { String::new() };
        let use_bundles = include_bundles || include_commits || store_ref.map(|s| s.root_info(&root).is_none()).unwrap_or(true);
        if !use_bundles {
            let s = store_ref.unwrap();
            let (exists, target_kind, anchor_blob, symbols, imports, imported_by, tests, tested_by) = if target.is_empty() {
                (true, "repo".to_string(), None, vec![], vec![], vec![], vec![], vec![])
            } else if let Some(node) = s.node(&root, &target) {
                let edge_target = crate::store::file_of(&target);
                let (out, inc) = s.edges_of(&root, edge_target).map_err(|m| (-32000, m))?;
                let imports: Vec<String> = out.iter().filter(|(_, k)| k == "imports").map(|(p, _)| p.clone()).take(limit).collect();
                let tests: Vec<String> = out.iter().filter(|(_, k)| k == "tests").map(|(p, _)| p.clone()).take(limit).collect();
                let imported_by: Vec<String> = inc.iter().filter(|(_, k)| k == "imports").map(|(p, _)| p.clone()).take(limit).collect();
                let tested_by: Vec<String> = inc.iter().filter(|(_, k)| k == "tests").map(|(p, _)| p.clone()).take(limit).collect();
                let symbols: Vec<Value> = if node.kind == "file" || node.kind == "symbol" {
                    let (kids, _) = s.children(&root, &target, limit).map_err(|m| (-32000, m))?;
                    kids.into_iter()
                        .filter(|(_, k, _, _)| k == "symbol")
                        .map(|(p, _, name, line)| json!({"path": p, "name": name, "line": line}))
                        .collect()
                } else {
                    vec![]
                };
                (true, node.kind, node.blob, symbols, imports, imported_by, tests, tested_by)
            } else {
                (false, "missing".to_string(), None, vec![], vec![], vec![], vec![], vec![])
            };
            let notes = s.notes_for(&target, limit.min(40)).map_err(|m| (-32000, m))?;
            return Ok(json!({
                "root": root,
                "repo_id": rid.id,
                "shallow": rid.shallow,
                "confirmable": confirmable,
                "auto_confirmed": false,
                "read_only": true,
                "head": info.head,
                "branch": info.branch,
                "path": target,
                "target_kind": target_kind,
                "exists": exists,
                "anchor_blob": anchor_blob,
                "imports": imports,
                "imported_by": imported_by,
                "tests": tests,
                "tested_by": tested_by,
                "symbols": symbols,
                "commit_relations": [],
                "notes": notes,
            }));
        }

        let opts = BundleQueryOptions {
            from_rev,
            to_rev: to_rev.unwrap_or_else(|| "HEAD".into()),
            commit_limit: if include_commits { commit_limit } else { Some(0) },
            technical_limit: limit,
            note_limit: limit.min(40),
            ..BundleQueryOptions::default()
        };
        let bundles = query_bundles(&root, store_ref, &target, &opts).map_err(|m| (-32000, m))?;
        let bundle_json = bundles.to_json();
        let mut response = json!({
            "root": root,
            "repo_id": bundles.repo_id,
            "shallow": bundles.shallow,
            "confirmable": bundles.confirmable,
            "auto_confirmed": bundles.auto_confirmed,
            "read_only": bundles.read_only,
            "head": bundles.head,
            "branch": info.branch,
            "path": bundles.target,
            "target_kind": bundle_json["technical_bundle"]["target_kind"],
            "exists": bundle_json["technical_bundle"]["exists"],
            "anchor_blob": bundle_json["technical_bundle"]["blob"],
            "imports": bundle_json["technical_bundle"]["imports"],
            "imported_by": bundle_json["technical_bundle"]["importers"],
            "tests": bundle_json["technical_bundle"]["tests"],
            "tested_by": bundle_json["technical_bundle"]["tested_by"],
            "references": bundle_json["technical_bundle"]["references"],
            "symbols": bundle_json["technical_bundle"]["symbols"],
            "commit_relations": bundle_json["technical_bundle"]["commit_relations"],
            "notes": bundle_json["memory_bundle"]["notes"],
        });
        if include_bundles {
            response["technical_bundle"] = bundle_json["technical_bundle"].clone();
            response["memory_bundle"] = bundle_json["memory_bundle"].clone();
        }
        Ok(response)
    }

    fn read_view(store: &Store, info: &RepoInfo, name: &str, args: &Value) -> Result<String, String> {
        let root = info.root.as_str();
        match name {
            "map_overview" => overview(store, info, 5, 8),
            "map_search" => {
                let query = Self::opt_str_param(args, "query")?.filter(|q| !q.trim().is_empty()).ok_or("query is required")?;
                let limit = match args.get("limit") {
                    None | Some(Value::Null) => 8i64,
                    Some(Value::Number(n)) => {
                        if let Some(i) = n.as_i64() {
                            i
                        } else if let Some(u) = n.as_u64() {
                            i64::try_from(u).unwrap_or(25)
                        } else {
                            return Err("limit must be an integer".into());
                        }
                    }
                    _ => return Err("limit must be an integer".into()),
                };
                let limit = limit.clamp(1, 25) as usize;
                Ok(search_view(&store.search(root, query, limit, false, false)?, query))
            }
            "map_node" => {
                let raw = Self::opt_str_param(args, "path")?.unwrap_or("");
                let path = norm_path(&repo_relative(raw, root)?)?;
                node_view(store, root, &path)
            }
            _ => Err("not a read tool".into()),
        }
    }

    /// A turn owns one root. Never use the external MCP's auto-scan path, a
    /// cached writer or a model-supplied directory for an embedded lookup.
    fn codemap_read(&self, params: &Value) -> Result<Value, String> {
        let name = Self::opt_str_param(params, "name")?.ok_or("missing tool name")?;
        let allowed: &[&str] = match name {
            "map_overview" => &[],
            "map_search" => &["query", "limit"],
            "map_node" => &["path"],
            _ => return Err("not a read tool".into()),
        };
        let args = &params["arguments"];
        if !args.as_object().is_some_and(|a| a.keys().all(|key| allowed.contains(&key.as_str()))) {
            return Err("invalid read arguments".into());
        }
        let cwd = Self::opt_str_param(params, "cwd")?.ok_or("missing workspace")?;
        if !std::path::Path::new(cwd).is_absolute() {
            return Err("expected an absolute workspace".into());
        }
        let info = self.resolve_repo_info(params)?;
        if info.root != cwd {
            return Err("workspace must be the repository root".into());
        }
        let db = scan::db_path(&info);
        if !std::path::Path::new(&db).try_exists().map_err(e)? {
            return Ok(json!({"has_map":false}));
        }
        let store = Store::open_readonly(&db)?;
        let text = Self::read_view(&store, &info, name, args)?;
        let (masked, _) = mask_secrets(&text);
        Ok(json!({"has_map":true, "text":clip(&masked, RESULT_CHARS)}))
    }

    fn call(&mut self, name: &str, args: &Value) -> Result<String, String> {
        if !args.is_object() {
            return Err("arguments must be an object".into());
        }
        let (info, db) = self.repo(args)?;
        let author = self.author();
        let store = self.stores.get_mut(&db).unwrap();
        let root = info.root.clone();
        let opt_str = |key: &str| -> Result<Option<&str>, String> {
            match args.get(key) {
                None | Some(Value::Null) => Ok(None),
                Some(Value::String(v)) => Ok(Some(v.as_str())),
                Some(_) => Err(format!("{key} must be a string")),
            }
        };
        let path_arg = |root: &str| -> Result<String, String> {
            match args.get("path") {
                None => Ok(String::new()),
                Some(Value::String(p)) => repo_relative(p, root),
                Some(_) => Err("path must be a string".into()),
            }
        };
        match name {
            "map_overview" | "map_search" | "map_node" => Self::read_view(store, &info, name, args),
            "map_note" => {
                let path = path_arg(&root)?;
                let text = opt_str("text")?.unwrap_or("");
                let kind = opt_str("kind")?.filter(|k| !k.is_empty()).unwrap_or("note");
                let time_state = opt_str("time_state")?.filter(|t| !t.is_empty()).unwrap_or("present");
                let source = opt_str("source")?;
                let replaces = opt_str("replaces")?.filter(|r| !r.is_empty());
                let note = store.add_note(
                    Some(&root),
                    &NewNote {
                        path: &path,
                        text,
                        kind,
                        time_state,
                        author: &author,
                        source,
                        replaces,
                    },
                )?;
                let shown = note["path"].as_str().filter(|p| !p.is_empty()).unwrap_or("(repository)");
                Ok(format!("Saved note {} on {shown}.\n{}", note["id"].as_str().unwrap_or(""), note_line(&note, 300)))
            }
            "map_note_update" => {
                let confirm = match args.get("confirm") {
                    None | Some(Value::Null) => false,
                    Some(Value::Bool(b)) => *b,
                    Some(_) => return Err("confirm must be a boolean".into()),
                };
                let note = store.update_note(
                    opt_str("id")?,
                    opt_str("text")?,
                    opt_str("kind")?,
                    opt_str("time_state")?,
                    confirm,
                    Some(&root),
                )?;
                Ok(format!("Updated note {}.\n{}", note["id"].as_str().unwrap_or(""), note_line(&note, 300)))
            }
            "map_refresh" => {
                let r = scan::scan(store, &root)?;
                Ok(format!(
                    "Rescanned {}: {} files, {} symbols, {} edges; {} files parsed, {} reused; {} notes became stale.",
                    scan::basename(&root),
                    r.applied.files,
                    r.applied.symbols,
                    r.edges,
                    r.parsed,
                    r.reused,
                    r.applied.newly_stale
                ))
            }
            other => Err(format!("unknown tool {other}")),
        }
    }

    pub fn handle(&mut self, message: &Value) -> Option<Value> {
        let Some(obj) = message.as_object().filter(|o| o.get("jsonrpc").and_then(Value::as_str) == Some("2.0")) else {
            let id = message.as_object().and_then(|o| o.get("id")).cloned().unwrap_or(Value::Null);
            return Some(error_response(id, -32600, "invalid request"));
        };
        let empty = json!({});
        let params = match obj.get("params") {
            None | Some(Value::Null) => &empty,
            Some(p) if p.is_object() => p,
            Some(_) => {
                if !obj.contains_key("id") {
                    return None;
                }
                return Some(error_response(obj["id"].clone(), -32602, "invalid params"));
            }
        };
        if !obj.contains_key("id") {
            return None;
        }
        let id = obj["id"].clone();
        let method = obj.get("method").and_then(Value::as_str).unwrap_or("");
        match method {
            "initialize" => {
                self.client = params.get("clientInfo").cloned().filter(|c| c.is_object()).unwrap_or(json!({}));
                let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
                let version = if PROTOCOL_VERSIONS.contains(&asked) { asked } else { PROTOCOL_VERSIONS[1] };
                Some(result_response(id, json!({
                    "protocolVersion": version,
                    "capabilities": {"tools": {"listChanged": false}},
                    "serverInfo": {"name": "code-map", "version": SERVER_VERSION},
                    "instructions": "A map of this git repository (folders, files, symbols, imports, tests) with notes people and agents left on paths. Read notes before changing unfamiliar code; add notes for rules, decisions and plans."
                })))
            }
            "ping" => Some(result_response(id, json!({}))),
            "tools/list" => Some(result_response(id, json!({"tools": self.tools()}))),
            "tools/call" => {
                let name = params.get("name").and_then(Value::as_str).unwrap_or("");
                let known = tool_list().as_array().unwrap().iter().any(|t| t["name"] == name);
                if !known {
                    let shown = params.get("name").map(|n| n.as_str().map(str::to_string).unwrap_or_else(|| n.to_string())).unwrap_or_else(|| "None".into());
                    return Some(error_response(id, -32602, &format!("unknown tool {shown}")));
                }
                let args = params.get("arguments").filter(|a| !a.is_null()).cloned().unwrap_or(json!({}));
                let (text, is_error) = match self.call(name, &args) {
                    Ok(t) => (t, false),
                    Err(problem) => (problem, true),
                };
                Some(result_response(id, json!({"content": [{"type": "text", "text": clip(&text, RESULT_CHARS)}], "isError": is_error})))
            }
            "codemap/read" => match self.codemap_read(params) {
                Ok(result) => Some(result_response(id, result)),
                Err(_) => Some(error_response(id, -32602, "cannot read the requested workspace map")),
            },
            "codemap/context" => match self.codemap_context(params) {
                Ok(result) => Some(result_response(id, result)),
                Err((code, msg)) => Some(error_response(id, code, &msg)),
            },
            "codemap/refresh" => match self.codemap_refresh(params) {
                Ok(result) => Some(result_response(id, result)),
                Err((code, msg)) => Some(error_response(id, code, &msg)),
            },
            "codemap/links" => match self.codemap_links(params) {
                Ok(result) => Some(result_response(id, result)),
                Err((code, msg)) => Some(error_response(id, code, &msg)),
            },
            other => Some(error_response(id, -32601, &format!("method not found: {}", if other.is_empty() { "None" } else { other }))),
        }
    }
}

fn result_response(id: Value, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

fn error_response(id: Value, code: i64, text: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": text}})
}

enum BoundedLine {
    Eof,
    Line(String),
    TooLong,
    InvalidUtf8,
}

fn read_line_bounded<R: BufRead>(reader: &mut R, max_bytes: usize) -> std::io::Result<BoundedLine> {
    let mut buf: Vec<u8> = Vec::new();
    let mut too_long = false;
    loop {
        let available = match reader.fill_buf() {
            Ok(chunk) => chunk,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        if available.is_empty() {
            if buf.is_empty() && !too_long {
                return Ok(BoundedLine::Eof);
            }
            break;
        }
        if let Some(nl) = available.iter().position(|&b| b == b'\n') {
            let take = nl + 1;
            if !too_long {
                if buf.len().saturating_add(take) > max_bytes {
                    too_long = true;
                    buf.clear();
                } else {
                    buf.extend_from_slice(&available[..take]);
                }
            }
            reader.consume(take);
            break;
        } else {
            let len = available.len();
            if !too_long {
                if buf.len().saturating_add(len) > max_bytes {
                    too_long = true;
                    buf.clear();
                } else {
                    buf.extend_from_slice(available);
                }
            }
            reader.consume(len);
        }
    }
    if too_long {
        return Ok(BoundedLine::TooLong);
    }
    match String::from_utf8(buf) {
        Ok(s) => Ok(BoundedLine::Line(s)),
        Err(_) => Ok(BoundedLine::InvalidUtf8),
    }
}

/// Serve newline-delimited JSON-RPC over an arbitrary buffered reader/writer with explicit line-size limit.
pub fn serve_io_with_limit<R: BufRead, W: Write>(server: &mut Server, mut reader: R, mut writer: W, max_line_bytes: usize) {
    loop {
        let line = match read_line_bounded(&mut reader, max_line_bytes) {
            Ok(BoundedLine::Eof) | Err(_) => break,
            Ok(BoundedLine::TooLong) => {
                if writeln!(writer, "{}", error_response(Value::Null, -32600, "request exceeds maximum line size")).is_err() || writer.flush().is_err() {
                    break;
                }
                continue;
            }
            Ok(BoundedLine::InvalidUtf8) => {
                if writeln!(writer, "{}", error_response(Value::Null, -32700, "parse error")).is_err() || writer.flush().is_err() {
                    break;
                }
                continue;
            }
            Ok(BoundedLine::Line(line)) => line,
        };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let responses: Vec<Value> = match serde_json::from_str::<Value>(line) {
            Err(_) => vec![error_response(Value::Null, -32700, "parse error")],
            Ok(Value::Array(batch)) => {
                if batch.is_empty() {
                    vec![error_response(Value::Null, -32600, "invalid request")]
                } else if batch.len() > MAX_MCP_BATCH_LEN {
                    vec![error_response(Value::Null, -32600, "batch exceeds maximum size")]
                } else {
                    batch.iter().filter_map(|m| server.handle(m)).collect()
                }
            }
            Ok(message) => server.handle(&message).into_iter().collect(),
        };
        let mut write_failed = false;
        for response in responses {
            if writeln!(writer, "{response}").is_err() {
                write_failed = true;
                break;
            }
        }
        if write_failed || writer.flush().is_err() {
            break;
        }
    }
}

/// Serve newline-delimited JSON-RPC on stdin/stdout until stdin closes.
pub fn serve(cwd: Option<String>) {
    let mut server = Server::new(cwd);
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    serve_io_with_limit(&mut server, stdin.lock(), stdout, MAX_MCP_LINE_BYTES);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_basics() {
        let mut server = Server::new(Some("/".into()));
        let init = server.handle(&json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2099-01-01", "clientInfo": {"name": "claude code!"}}})).unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(server.author(), "agent:claudecode");
        assert!(server.handle(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"})).is_none());
        assert_eq!(server.handle(&json!({"jsonrpc": "2.0", "id": 2, "method": "nope"})).unwrap()["error"]["code"], -32601);
        assert_eq!(server.handle(&json!({"jsonrpc": "1.0", "id": 3})).unwrap()["error"]["code"], -32600);
        let list = server.handle(&json!({"jsonrpc": "2.0", "id": 4, "method": "tools/list"})).unwrap();
        assert_eq!(list["result"]["tools"].as_array().unwrap().len(), 6);
        let bad = server.handle(&json!({"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "map_x"}})).unwrap();
        assert_eq!(bad["error"]["message"], "unknown tool map_x");
    }

    #[test]
    fn a_plugin_manifest_marks_the_plugin_folder_wherever_the_binary_is() {
        let base = std::env::temp_dir().join(format!("code-map-manifest-{}", std::process::id()));
        std::fs::create_dir_all(base.join(".codex-plugin")).unwrap();
        std::fs::write(base.join(".codex-plugin/plugin.json"), r#"{"name": "code-map", "version": "0.1.0"}"#).unwrap();
        let folder = real(&base.to_string_lossy());
        assert!(is_code_map_plugin_folder(&folder));
        let server = Server { cwd: folder.clone(), plugin_root: Some("/nowhere".into()), client: json!({}), stores: HashMap::new(), store_order: VecDeque::new() };
        if std::env::var("CODE_MAP_ROOT").is_err() && std::env::var("CLAUDE_PROJECT_DIR").is_err() {
            assert!(server.default_start().is_none(), "cwd must be required in the plugin folder");
        }
        std::fs::write(base.join(".codex-plugin/plugin.json"), r#"{"name": "other-plugin"}"#).unwrap();
        assert!(!is_code_map_plugin_folder(&folder));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn serve_io_rejects_oversized_line_invalid_utf8_and_recovers_framing() {
        let mut server = Server::new(Some("/".into()));
        let mut input = Vec::new();
        input.extend_from_slice(&vec![b'a'; 200]);
        input.push(b'\n');
        input.extend_from_slice(&[0xff, 0xfe, b'\n']);
        input.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"ping\"}\n");
        let mut output = Vec::new();
        serve_io_with_limit(&mut server, std::io::Cursor::new(input), &mut output, 128);
        let text = String::from_utf8(output).unwrap();
        let replies: Vec<Value> = text.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(replies.len(), 3);
        assert_eq!(replies[0]["error"]["code"], -32600);
        assert_eq!(replies[1]["error"]["code"], -32700);
        assert_eq!(replies[2], json!({"jsonrpc": "2.0", "id": 7, "result": {}}));
    }

    #[test]
    fn codemap_rpc_methods_validate_params_and_reject_secret_session() {
        let mut server = Server::new(Some("/".into()));
        let bad_limit = server.handle(&json!({"jsonrpc": "2.0", "id": 1, "method": "codemap/context", "params": {"limit": true}})).unwrap();
        assert_eq!(bad_limit["error"]["code"], -32602);
        let bad_paths = server.handle(&json!({"jsonrpc": "2.0", "id": 2, "method": "codemap/links", "params": {"paths": "a.mjs"}})).unwrap();
        assert_eq!(bad_paths["error"]["code"], -32602);
        let fake_secret = format!("ghp_{}", "a".repeat(36));
        let secret_session = server.handle(&json!({"jsonrpc": "2.0", "id": 3, "method": "codemap/refresh", "params": {"session": fake_secret}})).unwrap();
        assert_eq!(secret_session["error"]["code"], -32602);
        let bad_bool = server.handle(&json!({"jsonrpc": "2.0", "id": 4, "method": "codemap/refresh", "params": {"full": "yes"}})).unwrap();
        assert_eq!(bad_bool["error"]["code"], -32602);
    }
}
