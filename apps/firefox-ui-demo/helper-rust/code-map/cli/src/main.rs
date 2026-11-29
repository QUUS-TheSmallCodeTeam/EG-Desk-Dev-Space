//! code-map CLI (R0, design §14.6). Same map file and commands as the Python v0 for: scan, status, db-path, node.
//! Not ported yet: search, note, export/import, import-wm, hook, mcp (the Python v0 keeps serving those).

use code_map_core::{scan, store};
use serde_json::json;
use std::process::ExitCode;

const USAGE: &str = "usage: code-map [--cwd DIR] [--json] <scan | status | db-path | node PATH>";

fn main() -> ExitCode {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let mut cwd = String::new();
    let mut as_json = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--cwd" if i + 1 < args.len() => {
                cwd = args.remove(i + 1);
                args.remove(i);
            }
            "--json" => {
                as_json = true;
                args.remove(i);
            }
            _ => i += 1,
        }
    }
    let Some(command) = args.first().cloned() else {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    };
    let info = match scan::repo_info(&cwd) {
        Ok(info) => info,
        Err(problem) => {
            eprintln!("not a git repository: {problem}");
            return ExitCode::from(1);
        }
    };
    let db = scan::db_path(&info);
    if command == "db-path" {
        println!("{db}");
        return ExitCode::SUCCESS;
    }
    let mut map = match store::Store::open(&db) {
        Ok(map) => map,
        Err(problem) => {
            eprintln!("code-map: {problem}");
            return ExitCode::from(1);
        }
    };
    match command.as_str() {
        "scan" => match scan::scan(&mut map, &info.root) {
            Ok(r) => {
                if as_json {
                    println!(
                        "{}",
                        json!({"root": r.root, "head": r.head, "branch": r.branch, "files": r.applied.files, "symbols": r.applied.symbols,
                               "folders": r.folders, "edges": r.edges, "parsed": r.parsed, "reused": r.reused, "reanchored": r.reanchored,
                               "newly_stale": r.applied.newly_stale, "written": r.applied.written})
                    );
                } else {
                    let mut line = format!(
                        "scanned {}: {} files, {} symbols, {} folders, {} edges ({} parsed, {} reused); {} notes became stale",
                        r.root, r.applied.files, r.applied.symbols, r.folders, r.edges, r.parsed, r.reused, r.applied.newly_stale
                    );
                    if r.reanchored > 0 {
                        line.push_str(&format!("; symbol extractor changed: notes on {} unchanged files re-anchored", r.reanchored));
                    }
                    println!("{line}");
                }
                ExitCode::SUCCESS
            }
            Err(problem) => {
                eprintln!("code-map: {problem}");
                ExitCode::from(1)
            }
        },
        "status" => {
            let (notes, stale) = map.counts();
            let root = map.root_info(&info.root);
            let extractor = map.meta("symbol_extractor");
            if as_json {
                println!(
                    "{}",
                    json!({
                        "root": info.root, "head": info.head, "branch": info.branch, "map": db,
                        "scanned_at": root.as_ref().map(|r| r.scanned_at), "files": root.as_ref().map(|r| r.files),
                        "symbols": root.as_ref().map(|r| r.symbols), "notes": notes, "stale_notes": stale, "symbol_extractor": extractor,
                    })
                );
            } else {
                match root {
                    Some(r) => println!(
                        "{} ({}): {} files, {} symbols; {} notes, {} stale; extractor {}",
                        info.root,
                        info.branch.as_deref().unwrap_or("detached"),
                        r.files,
                        r.symbols,
                        notes,
                        stale,
                        extractor.unwrap_or_else(|| "regex (python v0)".into())
                    ),
                    None => println!("{}: not scanned yet (run: code-map scan)", info.root),
                }
            }
            ExitCode::SUCCESS
        }
        "node" => {
            let Some(path) = args.get(1) else {
                eprintln!("{USAGE}");
                return ExitCode::from(2);
            };
            let path = path.trim_start_matches("./").trim_end_matches('/');
            match map.node(&info.root, path) {
                Some(n) => {
                    println!(
                        "{}",
                        json!({"path": n.path, "kind": n.kind, "name": n.name, "parent": n.parent, "blob": n.blob, "lang": n.lang,
                               "size": n.size, "line": n.line, "end_line": n.end_line, "tracked": n.tracked})
                    );
                    ExitCode::SUCCESS
                }
                None => {
                    eprintln!("not in the map: {path}");
                    ExitCode::from(1)
                }
            }
        }
        _ => {
            eprintln!("{USAGE}");
            ExitCode::from(2)
        }
    }
}
