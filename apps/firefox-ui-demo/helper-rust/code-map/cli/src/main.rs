//! code-map CLI (R0, design §14.6). Same map file as the Python v0. Ported: scan, status, db-path, node, search,
//! note, notes, confirm, refresh, hook, mcp. Not ported yet: export/import, import-wm (the Python v0 keeps serving those).
//! Output is JSON (one line) except for scan and status without --json.

use code_map_core::{notes, scan, store};
use serde_json::json;
use std::collections::HashMap;
use std::process::ExitCode;

const USAGE: &str = "usage: code-map [--cwd DIR] [--json] <command>
  scan                         rescan the repository into its map
  status                       what the map holds
  db-path                      where the map file is
  node PATH                    one folder, file or symbol (PATH#Class.method)
  search QUERY [--limit N] [--notes-only] [--specific]
  note PATH TEXT [--kind K] [--time T] [--source S] [--replaces ID]
  notes PATH                   live notes on a path, its symbols and its folders
  confirm ID                   a stale note still holds: clear stale, re-anchor
  refresh PATH [--session S]   after an edit: re-read one file, mark changed symbols' notes stale
  mcp                          MCP server over stdio (map_overview, map_search, map_node, map_note, map_note_update, map_refresh)
  hook EVENT                   Claude Code / Codex hook (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop)";

const VALUED: [&str; 7] = ["--cwd", "--limit", "--kind", "--time", "--source", "--replaces", "--session"];
const FLAGS: [&str; 3] = ["--json", "--notes-only", "--specific"];

fn fail(message: &str, code: u8) -> ExitCode {
    eprintln!("{message}");
    ExitCode::from(code)
}

fn main() -> ExitCode {
    let mut positional: Vec<String> = Vec::new();
    let mut options: HashMap<&'static str, String> = HashMap::new();
    let mut flags: Vec<&'static str> = Vec::new();
    let mut raw = std::env::args().skip(1);
    while let Some(arg) = raw.next() {
        if let Some(key) = VALUED.iter().find(|k| **k == arg) {
            match raw.next() {
                Some(v) => {
                    options.insert(key, v);
                }
                None => return fail(&format!("{arg} needs a value\n{USAGE}"), 2),
            }
        } else if let Some(flag) = FLAGS.iter().find(|k| **k == arg) {
            flags.push(flag);
        } else if arg == "--help" || arg == "-h" {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        } else {
            positional.push(arg);
        }
    }
    let as_json = flags.contains(&"--json");
    let Some(command) = positional.first().cloned() else { return fail(USAGE, 2) };
    // MCP server over stdio (Claude Code and Codex start it; it finds the repository per call).
    if command == "mcp" {
        code_map_core::mcp::serve(options.get("--cwd").cloned());
        return ExitCode::SUCCESS;
    }
    // Claude Code and Codex hooks: one JSON object on stdin; never fails (errors go to hook-errors.log next to the map).
    if command == "hook" {
        let mut input = String::new();
        let _ = std::io::Read::read_to_string(&mut std::io::stdin(), &mut input);
        if let Some(text) = code_map_core::hooks::main(positional.get(1).map(String::as_str).unwrap_or(""), &input) {
            println!("{text}");
        }
        return ExitCode::SUCCESS;
    }
    let cwd = options.get("--cwd").cloned().unwrap_or_default();
    let info = match scan::repo_info(&cwd) {
        Ok(info) => info,
        Err(problem) => return fail(&format!("not a git repository: {problem}"), 1),
    };
    let db = scan::db_path(&info);
    if command == "db-path" {
        println!("{db}");
        return ExitCode::SUCCESS;
    }
    let mut map = match store::Store::open(&db) {
        Ok(map) => map,
        Err(problem) => return fail(&format!("code-map: {problem}"), 1),
    };
    let root = info.root.clone();
    // A path argument may be absolute (agents often pass one) or repository-relative.
    let path_arg = |i: usize| -> Result<String, String> {
        let raw = positional.get(i).ok_or_else(|| USAGE.to_string())?;
        notes::norm_path(&notes::repo_relative(raw, &root)?)
    };
    let result: Result<Option<serde_json::Value>, String> = match command.as_str() {
        "scan" => scan::scan(&mut map, &root).map(|r| {
            if as_json {
                Some(json!({"root": r.root, "head": r.head, "branch": r.branch, "files": r.applied.files, "symbols": r.applied.symbols,
                            "folders": r.folders, "edges": r.edges, "parsed": r.parsed, "reused": r.reused, "reanchored": r.reanchored,
                            "newly_stale": r.applied.newly_stale, "written": r.applied.written}))
            } else {
                let mut line = format!(
                    "scanned {}: {} files, {} symbols, {} folders, {} edges ({} parsed, {} reused); {} notes became stale",
                    r.root, r.applied.files, r.applied.symbols, r.folders, r.edges, r.parsed, r.reused, r.applied.newly_stale
                );
                if r.reanchored > 0 {
                    line.push_str(&format!("; symbol extractor changed: notes on {} unchanged files re-anchored", r.reanchored));
                }
                println!("{line}");
                None
            }
        }),
        "status" => {
            let (live, stale) = map.counts();
            let scanned = map.root_info(&root);
            let extractor = map.meta("symbol_extractor");
            if as_json {
                Ok(Some(json!({
                    "root": root, "head": info.head, "branch": info.branch, "map": db,
                    "scanned_at": scanned.as_ref().map(|r| r.scanned_at), "files": scanned.as_ref().map(|r| r.files),
                    "symbols": scanned.as_ref().map(|r| r.symbols), "notes": live, "stale_notes": stale, "symbol_extractor": extractor,
                })))
            } else {
                match scanned {
                    Some(r) => println!(
                        "{} ({}): {} files, {} symbols; {} notes, {} stale; extractor {}",
                        root,
                        info.branch.as_deref().unwrap_or("detached"),
                        r.files,
                        r.symbols,
                        live,
                        stale,
                        extractor.unwrap_or_else(|| "regex (python v0)".into())
                    ),
                    None => println!("{root}: not scanned yet (run: code-map scan)"),
                }
                Ok(None)
            }
        }
        "node" => path_arg(1).and_then(|p| match map.node(&root, &p) {
            Some(n) => Ok(Some(json!({"path": n.path, "kind": n.kind, "name": n.name, "parent": n.parent, "blob": n.blob, "lang": n.lang,
                                      "size": n.size, "line": n.line, "end_line": n.end_line, "tracked": n.tracked,
                                      "notes": map.notes_for(&p, 40).unwrap_or_default()}))),
            None => Err(format!("not in the map: {p}")),
        }),
        "search" => match positional.get(1) {
            Some(q) => {
                let limit = options.get("--limit").and_then(|v| v.parse().ok()).unwrap_or(8);
                map.search(&root, q, limit, flags.contains(&"--notes-only"), flags.contains(&"--specific")).map(|v| Some(json!(v)))
            }
            None => Err(USAGE.to_string()),
        },
        "note" => match (path_arg(1), positional.get(2)) {
            (Ok(p), Some(text)) => {
                let author = std::env::var("CODE_MAP_AUTHOR").unwrap_or_else(|_| "person".into());
                let new = notes::NewNote {
                    path: &p,
                    text,
                    kind: options.get("--kind").map(String::as_str).unwrap_or("note"),
                    time_state: options.get("--time").map(String::as_str).unwrap_or("present"),
                    author: &author,
                    source: options.get("--source").map(String::as_str),
                    replaces: options.get("--replaces").map(String::as_str),
                };
                map.add_note(Some(&root), &new).map(Some)
            }
            (Err(problem), _) => Err(problem),
            (_, None) => Err(USAGE.to_string()),
        },
        "notes" => path_arg(1).and_then(|p| map.notes_for(&p, 40)).map(|v| Some(json!(v))),
        "confirm" => match positional.get(1) {
            Some(id) => map.confirm_note(Some(&root), id).map(Some),
            None => Err(USAGE.to_string()),
        },
        "refresh" => path_arg(1).and_then(|p| {
            let session = options.get("--session").map(String::as_str);
            scan::refresh_file(&mut map, &root, &p, session).map(|r| Some(json!({"stale_ids": r.ids, "changed": r.changed, "file_changed": r.file_changed})))
        }),
        _ => Err(USAGE.to_string()),
    };
    match result {
        Ok(Some(value)) => {
            println!("{value}");
            ExitCode::SUCCESS
        }
        Ok(None) => ExitCode::SUCCESS,
        Err(problem) if problem == USAGE => fail(USAGE, 2),
        Err(problem) => fail(&format!("code-map: {problem}"), 1),
    }
}
