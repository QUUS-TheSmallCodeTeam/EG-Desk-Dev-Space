//! code-map CLI (R0, design §14.6): the same map file, commands and text output as the Python v0
//! (plugins/code-map/bin/code_map.py), plus notes / confirm / refresh. --json prints machine-readable output.

use code_map_core::{export, hooks, mcp, notes, scan, store};
use serde_json::json;
use std::collections::HashMap;
use std::process::ExitCode;

const USAGE: &str = "usage: code-map [--cwd DIR] [--json] <command>
  scan                         rescan the repository into its map
  status                       what the map holds
  db-path                      where the map file is
  node [PATH]                  one folder, file or symbol (PATH#Class.method); none: the repository
  search QUERY [--limit N] [--notes-only] [--specific]
  note PATH TEXT [--kind K] [--time T] [--source S] [--replaces ID]
  notes PATH                   live notes on a path, its symbols and its folders (JSON)
  wiki-note                    write a versioned EG-Desk file memo (JSON on stdin)
  confirm ID                   a stale note still holds: clear stale, re-anchor (JSON)
  refresh PATH [--session S]   after an edit: re-read one file, mark changed symbols' notes stale (JSON)
  export [--out FILE]          notes as deterministic JSONL
  import FILE                  notes from an export
  import-wm [FILE]             notes from a WM file map (default .claude/wm/file-map.json)
  repo-id                      the repository id for concept-code links: its first commit (none in a shallow clone)
  config stop-check [on|off]   per-repository settings
  codex-config                 Codex config.toml and hooks.json snippets for this binary
  mcp                          MCP server over stdio
  serve --stdio                JSON-RPC server over stdio (MCP tools and EG-Desk codemap/* methods)
  hook EVENT                   Claude Code / Codex hook (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop)";

const VALUED: [&str; 8] = ["--cwd", "--limit", "--kind", "--time", "--source", "--replaces", "--session", "--out"];
const FLAGS: [&str; 4] = ["--json", "--notes-only", "--specific", "--stdio"];
const MAX_HOOK_STDIN_BYTES: u64 = 4 * 1024 * 1024;
const MAX_IMPORT_FILE_BYTES: u64 = 64 * 1024 * 1024;

fn fail(message: &str, code: u8) -> ExitCode {
    eprintln!("{message}");
    ExitCode::from(code)
}

fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn codex_config_for(exe: &str) -> String {
    let command = format!("{} hook", shell_quote(exe));
    let hook = |event: &str, timeout: u32| json!([{"type": "command", "command": format!("{command} {event}"), "timeout": timeout}]);
    let hooks_json = json!({"hooks": {
        "SessionStart": [{"matcher": "startup|resume|clear|compact", "hooks": hook("SessionStart", 30)}],
        "UserPromptSubmit": [{"hooks": hook("UserPromptSubmit", 10)}],
        "PreToolUse": [{"matcher": "apply_patch|Edit|Write", "hooks": hook("PreToolUse", 10)}],
        "PostToolUse": [{"matcher": "apply_patch|Edit|Write", "hooks": hook("PostToolUse", 10)}],
        "Stop": [{"hooks": hook("Stop", 10)}],
    }});
    format!(
        "# ~/.codex/config.toml (or a trusted <repo>/.codex/config.toml)\n[mcp_servers.code_map]\ncommand = {}\nargs = [\"mcp\"]\n\n\
         # ~/.codex/hooks.json (or a trusted <repo>/.codex/hooks.json); review them once in /hooks\n{}\n",
        json!(exe),
        serde_json::to_string_pretty(&hooks_json).unwrap_or_default()
    )
}

fn codex_config() -> String {
    let exe = std::env::var("CODE_MAP_LAUNCHER").ok().filter(|s| !s.is_empty())
        .or_else(|| std::env::current_exe().ok().map(|p| p.to_string_lossy().into_owned()))
        .unwrap_or_else(|| "code-map".into());
    codex_config_for(&exe)
}

fn read_bounded_reader<R: std::io::Read>(reader: R, max_bytes: u64) -> Result<String, String> {
    use std::io::Read;
    let mut buf = Vec::new();
    reader.take(max_bytes + 1).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    if buf.len() as u64 > max_bytes {
        return Err(format!("input exceeds maximum size ({max_bytes} bytes)"));
    }
    String::from_utf8(buf).map_err(|e| e.to_string())
}

fn read_bounded_file(path: &str, max_bytes: u64) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if !meta.file_type().is_file() {
        return Err("import path must be a regular file".into());
    }
    if meta.len() > max_bytes {
        return Err(format!("input exceeds maximum size ({max_bytes} bytes)"));
    }
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    read_bounded_reader(file, max_bytes)
}

fn write_file_nofollow(path: &str, text: &str) -> Result<(), String> {
    use std::io::Write;
    let p = std::path::Path::new(path);
    if let Ok(meta) = std::fs::symlink_metadata(p) {
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            return Err(format!("refusing to overwrite symlink or non-regular file: {path}"));
        }
    }
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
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
    let mut file = opts.open(p).map_err(|e| format!("cannot write {path}: {e}"))?;
    let meta = file.metadata().map_err(|e| format!("cannot stat {path}: {e}"))?;
    if !meta.file_type().is_file() {
        return Err(format!("refusing to write non-regular file: {path}"));
    }
    file.write_all(text.as_bytes()).map_err(|e| format!("cannot write {path}: {e}"))?;
    file.flush().map_err(|e| format!("cannot flush {path}: {e}"))
}

fn main() -> ExitCode {
    let mut positional: Vec<String> = Vec::new();
    let mut options: HashMap<&'static str, String> = HashMap::new();
    let mut flags: Vec<&'static str> = Vec::new();
    let mut raw = std::env::args().skip(1);
    let mut after_double_dash = false;
    while let Some(arg) = raw.next() {
        if after_double_dash {
            positional.push(arg);
            continue;
        }
        if arg == "--" {
            after_double_dash = true;
            continue;
        }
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
    // These four need no repository of their own: the stdio server and the hooks find it per call.
    match command.as_str() {
        "mcp" => {
            mcp::serve(options.get("--cwd").cloned());
            return ExitCode::SUCCESS;
        }
        "serve" => {
            if !flags.contains(&"--stdio") || positional.len() > 1 {
                return fail(&format!("serve requires --stdio\n{USAGE}"), 2);
            }
            mcp::serve(options.get("--cwd").cloned());
            return ExitCode::SUCCESS;
        }
        "hook" => {
            if let Ok(input) = read_bounded_reader(std::io::stdin(), MAX_HOOK_STDIN_BYTES) {
                if let Some(text) = hooks::main(positional.get(1).map(String::as_str).unwrap_or(""), &input) {
                    println!("{text}");
                }
            }
            return ExitCode::SUCCESS;
        }
        "codex-config" => {
            print!("{}", codex_config());
            return ExitCode::SUCCESS;
        }
        _ => {}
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
    // repo-id needs no map: it must not create one in a repository that never used code-map
    if command == "repo-id" {
        return match scan::repo_id(&info.root) {
            Ok(r) if as_json => {
                println!("{}", json!({"repo_id": r.id, "shallow": r.shallow, "root_commits": r.root_commits}));
                ExitCode::SUCCESS
            }
            Ok(r) => {
                match (&r.id, r.shallow) {
                    (Some(id), _) => println!("{id}"),
                    (None, true) => println!("none: a shallow clone does not know its first commit (git fetch --unshallow)"),
                    (None, false) => println!("none: no commits yet"),
                }
                ExitCode::SUCCESS
            }
            Err(problem) => fail(&format!("refused: {problem}"), 1),
        };
    }
    if command == "wiki-note" {
        // Never echo note contents, even when parsing or validation fails.
        let result = read_bounded_reader(std::io::stdin(), 32 * 1024)
            .and_then(|input| serde_json::from_str(&input).map_err(|e| e.to_string()))
            .and_then(|request| store::Store::open(&db)?.write_wiki_note(&request));
        return match result {
            Ok(status) => {
                println!("{}", json!({"result":status}));
                ExitCode::SUCCESS
            }
            Err(_) => fail("code-map: could not write wiki note", 1),
        };
    }
    let mut map = match store::Store::open(&db) {
        Ok(map) => map,
        Err(problem) => return fail(&format!("code-map: {problem}"), 1),
    };
    let root = info.root.clone();
    // A path argument may be absolute (agents often pass one) or repository-relative.
    let path_arg = |i: usize, default: Option<&str>| -> Result<String, String> {
        let raw = match (positional.get(i), default) {
            (Some(p), _) => p.clone(),
            (None, Some(d)) => d.to_string(),
            (None, None) => return Err(USAGE.to_string()),
        };
        notes::norm_path(&notes::repo_relative(&raw, &root)?)
    };
    // Ok(text) prints text; refusals go to stderr as "refused: ..." with exit 1, like the Python v0.
    let result: Result<String, String> = match command.as_str() {
        "scan" => scan::scan(&mut map, &root).map(|r| {
            if as_json {
                json!({"root": r.root, "head": r.head, "branch": r.branch, "files": r.applied.files, "symbols": r.applied.symbols,
                       "folders": r.folders, "edges": r.edges, "parsed": r.parsed, "reused": r.reused, "reanchored": r.reanchored,
                       "newly_stale": r.applied.newly_stale, "written": r.applied.written})
                .to_string()
            } else {
                let mut line = format!(
                    "scanned {}: {} files, {} symbols, {} folders, {} edges ({} parsed, {} reused); {} notes became stale",
                    r.root, r.applied.files, r.applied.symbols, r.folders, r.edges, r.parsed, r.reused, r.applied.newly_stale
                );
                if r.reanchored > 0 {
                    line.push_str(&format!("; symbol extractor changed: notes on {} unchanged files re-anchored", r.reanchored));
                }
                line
            }
        }),
        "status" => {
            if as_json {
                let (live, stale) = map.counts();
                let scanned = map.root_info(&root);
                let rid = scan::repo_id(&root).ok();
                Ok(json!({
                    "root": root, "head": info.head, "branch": info.branch, "map": db,
                    "scanned_at": scanned.as_ref().map(|r| r.scanned_at), "files": scanned.as_ref().map(|r| r.files),
                    "symbols": scanned.as_ref().map(|r| r.symbols), "notes": live, "stale_notes": stale,
                    "symbol_extractor": map.meta("symbol_extractor"), "stop_check": hooks::stop_check_on(&map),
                    "repo_id": rid.as_ref().and_then(|r| r.id.as_deref()), "shallow": rid.as_ref().map(|r| r.shallow).unwrap_or(false),
                })
                .to_string())
            } else {
                hooks::overview(&map, &info, 5, 8).map(|text| format!("{text}\nstop-check: {}", if hooks::stop_check_on(&map) { "on" } else { "off" }))
            }
        }
        "config" => match (positional.get(1).map(String::as_str), positional.get(2).map(String::as_str)) {
            (Some("stop-check"), value) => match value {
                None => Ok(format!("stop-check: {}", map.setting("stop-check").unwrap_or_else(|| "off".into()))),
                Some(v @ ("on" | "off")) => map
                    .set_meta("setting:stop-check", v)
                    .map(|_| format!("stop-check: {v}"))
                    .map_err(|e| e.to_string()),
                Some(_) => Err(USAGE.to_string()),
            },
            _ => Err(USAGE.to_string()),
        },
        "search" => match positional.get(1) {
            Some(q) => match options.get("--limit") {
                Some(v) => match v.parse::<usize>() {
                    Ok(limit) => map
                        .search(&root, q, limit, flags.contains(&"--notes-only"), flags.contains(&"--specific"))
                        .map(|v| if as_json { json!(v).to_string() } else { hooks::search_view(&v, q) }),
                    Err(_) => Err(format!("invalid --limit: {v}")),
                },
                None => map
                    .search(&root, q, 10, flags.contains(&"--notes-only"), flags.contains(&"--specific"))
                    .map(|v| if as_json { json!(v).to_string() } else { hooks::search_view(&v, q) }),
            },
            None => Err(USAGE.to_string()),
        },
        "node" => path_arg(1, Some("")).and_then(|p| {
            if as_json {
                match map.node(&root, &p) {
                    Some(n) => Ok(json!({"path": n.path, "kind": n.kind, "name": n.name, "parent": n.parent, "blob": n.blob, "lang": n.lang,
                                         "size": n.size, "line": n.line, "end_line": n.end_line, "tracked": n.tracked,
                                         "notes": map.notes_for(&p, 40).unwrap_or_default()})
                    .to_string()),
                    None => Err(format!("not in the map: {p}")),
                }
            } else {
                mcp::node_view(&map, &root, &p)
            }
        }),
        "note" => match (path_arg(1, None), positional.get(2)) {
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
                map.add_note(Some(&root), &new).map(|n| if as_json { n.to_string() } else { hooks::note_line(&n, 300) })
            }
            (Err(problem), _) => Err(problem),
            (_, None) => Err(USAGE.to_string()),
        },
        "notes" => path_arg(1, None).and_then(|p| map.notes_for(&p, 40)).map(|v| json!(v).to_string()),
        "confirm" => match positional.get(1) {
            Some(id) => map.confirm_note(Some(&root), id).map(|n| n.to_string()),
            None => Err(USAGE.to_string()),
        },
        "refresh" => path_arg(1, None).and_then(|p| {
            let session = options.get("--session").map(String::as_str);
            scan::refresh_file(&mut map, &root, &p, session).map(|r| json!({"stale_ids": r.ids, "changed": r.changed, "file_changed": r.file_changed}).to_string())
        }),
        "export" => export::export_notes(&map).and_then(|text| match options.get("--out") {
            Some(out) => write_file_nofollow(out, &text)
                .map(|_| format!("wrote {} notes to {out}", text.matches('\n').count().saturating_sub(1))),
            None => {
                print!("{text}");
                Ok(String::new())
            }
        }),
        "import" => match positional.get(1) {
            Some(file) => match read_bounded_file(file, MAX_IMPORT_FILE_BYTES) {
                Ok(text) => {
                    let c = export::import_notes(&mut map, &text);
                    let mut out = format!("added {}, updated {}, kept {}, errors {}", c.added, c.updated, c.kept, c.errors.len());
                    for line in c.errors.iter().take(20) {
                        out.push_str(&format!("\n  {line}"));
                    }
                    if c.errors.is_empty() {
                        Ok(out)
                    } else {
                        println!("{out}");
                        return ExitCode::from(1);
                    }
                }
                Err(problem) => Err(problem.to_string()),
            },
            None => Err(USAGE.to_string()),
        },
        "import-wm" => {
            let file = positional.get(1).cloned().unwrap_or_else(|| format!("{root}/.claude/wm/file-map.json"));
            export::load_wm(&file).map(|(data, label)| {
                let c = export::import_wm(&mut map, &data, Some(&root), Some(&label));
                let mut out = format!("from {file}: added {}, replaced {}, same {}, refused {}", c.added, c.replaced, c.same, c.refused.len());
                for line in c.refused.iter().take(20) {
                    out.push_str(&format!("\n  {line}"));
                }
                out
            })
        }
        _ => Err(USAGE.to_string()),
    };
    match result {
        Ok(text) => {
            if !text.is_empty() {
                println!("{text}");
            }
            ExitCode::SUCCESS
        }
        Err(problem) if problem == USAGE => fail(USAGE, 2),
        Err(problem) => fail(&format!("refused: {problem}"), 1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_config_shell_quotes_metacharacters_safely() {
        let evil = "/tmp/dir$(touch pwn)/a\"b`id`'c/code-map";
        let cfg = codex_config_for(evil);
        let json_start = cfg.find('{').expect("hooks json present");
        let hooks: serde_json::Value = serde_json::from_str(&cfg[json_start..]).expect("valid hooks json");
        let cmd = hooks["hooks"]["SessionStart"][0]["hooks"][0]["command"].as_str().unwrap();
        assert_eq!(cmd, "'/tmp/dir$(touch pwn)/a\"b`id`'\\''c/code-map' hook SessionStart");
        assert!(!cmd.starts_with('"'), "must use POSIX single quotes, not double quotes");
    }

    #[test]
    fn bounded_reader_rejects_oversized_payload() {
        let data = vec![b'a'; 128];
        assert!(read_bounded_reader(data.as_slice(), 64).is_err());
        assert_eq!(read_bounded_reader(data.as_slice(), 128).unwrap().len(), 128);
    }
}
