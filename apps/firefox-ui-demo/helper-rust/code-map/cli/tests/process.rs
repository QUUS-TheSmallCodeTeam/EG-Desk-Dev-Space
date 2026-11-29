//! The Python v0 process-level tests (hooks, MCP over stdio, parallel writes), ported to run the built binary
//! directly, so the Rust code-map needs no Python harness once the Python v0 is gone.

use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

const BIN: &str = env!("CARGO_BIN_EXE_code-map");
const A_MJS: &str = "import { bee } from './b.mjs'\nimport data from './data.json'\nexport function alpha() { return bee() }\nexport const BETA = 1\nclass Gamma {}\n";

struct Repo {
    base: std::path::PathBuf,
    root: String,
}

fn git(cwd: &str, args: &[&str]) {
    let ok = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@example.com")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@example.com")
        .output()
        .expect("git runs")
        .status
        .success();
    assert!(ok, "git {args:?}");
}

impl Repo {
    fn new(tag: &str) -> Repo {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("code-map-rs-proc-{tag}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(base.join("repo")).unwrap();
        let root = std::fs::canonicalize(base.join("repo")).unwrap().to_string_lossy().into_owned();
        git(&root, &["init", "-q", "-b", "main"]);
        let repo = Repo { base, root };
        repo.write("src/a.mjs", A_MJS);
        repo.write("src/b.mjs", "export default function bee() { return 2 }\n");
        repo.write("pkg/mod.py", "def run():\n    return 1\n");
        git(&repo.root, &["add", "-A"]);
        git(&repo.root, &["commit", "-q", "-m", "init"]);
        repo
    }
    fn write(&self, path: &str, text: &str) {
        let full = format!("{}/{path}", self.root);
        std::fs::create_dir_all(std::path::Path::new(&full).parent().unwrap()).unwrap();
        std::fs::write(full, text).unwrap();
    }
    fn db(&self) -> String {
        format!("{}/.git/code-map/map.sqlite", self.root)
    }
    /// One command; returns (exit code, stdout, stderr).
    fn run(&self, args: &[&str], stdin: &str, env: &[(&str, &str)]) -> (i32, String, String) {
        let mut cmd = Command::new(BIN);
        cmd.args(args).current_dir(&self.root).env_remove("CODE_MAP_DB").env_remove("CODE_MAP_ROOT").env_remove("CLAUDE_PROJECT_DIR").env_remove("CODE_MAP_STOP_CHECK");
        for (k, v) in env {
            cmd.env(k, v);
        }
        let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        child.stdin.take().unwrap().write_all(stdin.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        (out.status.code().unwrap_or(-1), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned())
    }
    /// A hook: exit 0 and nothing on stderr, always; returns the additionalContext, if any.
    fn hook(&self, event: &str, payload: &Value) -> Option<String> {
        let (code, out, err) = self.run(&["hook", event], &payload.to_string(), &[]);
        assert_eq!((code, err.as_str()), (0, ""), "{event}");
        if out.trim().is_empty() {
            return None;
        }
        let data: Value = serde_json::from_str(out.trim()).unwrap();
        assert_eq!(data["hookSpecificOutput"]["hookEventName"], event);
        Some(data["hookSpecificOutput"]["additionalContext"].as_str().unwrap().to_string())
    }
    fn stop(&self, payload: &Value, env: &[(&str, &str)]) -> Option<Value> {
        let (code, out, err) = self.run(&["hook", "Stop"], &payload.to_string(), env);
        assert_eq!((code, err.as_str()), (0, ""));
        if out.trim().is_empty() { None } else { Some(serde_json::from_str(out.trim()).unwrap()) }
    }
    fn note(&self, path: &str, text: &str) -> String {
        let (code, out, err) = self.run(&["--json", "note", path, text], "", &[]);
        assert_eq!(code, 0, "{err}");
        serde_json::from_str::<Value>(&out).unwrap()["id"].as_str().unwrap().to_string()
    }
    fn stale(&self, id: &str) -> i64 {
        let con = rusqlite::Connection::open(self.db()).unwrap();
        con.query_row("SELECT stale FROM notes WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }
}

impl Drop for Repo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

#[test]
fn claude_and_codex_payloads() {
    let repo = Repo::new("payloads");
    let root = repo.root.clone();
    let a = format!("{root}/src/a.mjs");
    assert!(repo.hook("PreToolUse", &json!({"cwd": root, "tool_name": "Edit", "tool_input": {"file_path": a}})).is_none(), "no map yet");
    assert!(!std::path::Path::new(&repo.db()).exists(), "a tool hook creates no map");
    let context = repo.hook("SessionStart", &json!({"cwd": root, "source": "startup"})).unwrap();
    assert!(context.contains("code-map: repo (main @"), "{context}");
    assert!(context.contains("MCP tools"));
    let rule = repo.note("src/a.mjs", "민감 칸 규칙 ZEBRA-41");
    repo.note("src", "folder rule");
    let context = repo.hook("UserPromptSubmit", &json!({"cwd": format!("{root}/src"), "prompt": "민감 칸 규칙 알려줘"})).unwrap();
    assert!(context.contains("ZEBRA-41"));
    assert!(repo.hook("UserPromptSubmit", &json!({"cwd": root, "prompt": "<task-notification> 민감 칸"})).is_none());
    assert!(repo.hook("UserPromptSubmit", &json!({"cwd": root, "prompt": "unrelated words only"})).is_none());
    let claude_pre = json!({"cwd": root, "tool_name": "Edit", "tool_input": {"file_path": a}});
    let context = repo.hook("PreToolUse", &claude_pre).unwrap();
    assert!(context.contains(&rule) && context.contains("folder rule"));
    let patch = "*** Begin Patch\n*** Update File: src/a.mjs\n@@\n-a\n+b\n*** Add File: src/brand-new.mjs\n+x\n*** End Patch\n";
    let codex_pre = json!({"cwd": root, "turn_id": "t", "tool_name": "apply_patch", "tool_input": {"command": patch}});
    let context = repo.hook("PreToolUse", &codex_pre).unwrap();
    assert!(context.contains("code-map notes on src/a.mjs"));
    assert!(context.contains("src/brand-new.mjs (a new file"));
    repo.write("src/a.mjs", &format!("{A_MJS}// edited\n"));
    let context = repo.hook("PostToolUse", &codex_pre).unwrap();
    assert!(context.contains(&rule) && context.contains("marked stale"));
    assert!(repo.hook("PostToolUse", &claude_pre).is_none(), "already stale: nothing new to say");
    assert!(repo.hook("PreToolUse", &json!({"cwd": root, "tool_name": "Bash", "tool_input": {"command": "ls"}})).is_none());
    assert!(repo.hook("PreToolUse", &json!({"cwd": root, "tool_name": "Write", "tool_input": {"file_path": "/etc/hosts"}})).is_none());
    let (code, status, _) = repo.run(&["--json", "status"], "", &[]);
    let status: Value = serde_json::from_str(&status).unwrap();
    assert_eq!(code, 0);
    assert_eq!(status["repo_id"].as_str().map(str::len), Some(40), "status names the repository id (its first commit)");
    assert_eq!(status["shallow"], false);
    let (code, out, err) = repo.run(&["hook", "UserPromptSubmit"], "{not json", &[]);
    assert_eq!((code, out.as_str(), err.as_str()), (0, "", ""), "bad input: nothing, exit 0");
}

#[test]
fn stop_check_is_opt_in_and_raises_each_note_once() {
    let repo = Repo::new("stop");
    let root = repo.root.clone();
    repo.hook("SessionStart", &json!({"cwd": root, "source": "startup"}));
    let note = repo.note("src/a.mjs", "alpha stays pure");
    let other = repo.note("src/b.mjs#bee", "bee returns 2");
    let edit = |path: &str, text: &str, session: &str| {
        repo.write(path, text);
        repo.hook("PostToolUse", &json!({"cwd": root, "session_id": session, "tool_name": "Edit", "tool_input": {"file_path": format!("{root}/{path}")}}));
    };
    edit("src/a.mjs", &format!("{A_MJS}// edit in s1\n"), "s1");
    let stop = json!({"cwd": root, "session_id": "s1", "stop_hook_active": false});
    assert!(repo.stop(&stop, &[]).is_none(), "off by default");
    let held = repo.stop(&stop, &[("CODE_MAP_STOP_CHECK", "1")]).unwrap();
    assert_eq!(held["decision"], "block");
    assert!(held["reason"].as_str().unwrap().contains(&note));
    assert_eq!(repo.run(&["config", "stop-check", "on"], "", &[]).0, 0);
    assert!(repo.stop(&stop, &[]).is_none(), "a note is raised once per session");
    assert!(repo.stop(&json!({"cwd": root, "session_id": "s2"}), &[]).is_none(), "another session edited nothing");
    edit("src/b.mjs", "export default function bee() { return 3 }\n", "s1");
    assert!(repo.stop(&json!({"cwd": root, "session_id": "s1", "stop_hook_active": true}), &[]).is_none(), "never during a Stop continuation");
    let held = repo.stop(&stop, &[]).unwrap();
    let reason = held["reason"].as_str().unwrap();
    assert!(reason.contains(&other) && !reason.contains(&note));
}

#[test]
fn methods_spans_and_precise_staleness_through_hooks() {
    let repo = Repo::new("methods");
    let root = repo.root.clone();
    let before = "class Store:\n    \"\"\"Notes live here.\"\"\"\n\n    def add_note(self, text):\n        return text.strip()\n\n    async def get_note(self, i):\n        return i\n";
    repo.write("pkg/store.py", before);
    repo.hook("SessionStart", &json!({"cwd": root, "source": "startup"}));
    let on_add = repo.note("pkg/store.py#Store.add_note", "add_note strips text");
    let on_get = repo.note("pkg/store.py#Store.get_note", "get_note is async");
    let on_class = repo.note("pkg/store.py#Store", "Store is the only writer");
    let on_file = repo.note("pkg/store.py", "module of the store");
    let edit = json!({"cwd": root, "session_id": "m1", "tool_name": "Edit",
                      "tool_input": {"file_path": format!("{root}/pkg/store.py"), "old_string": "return text.strip()", "new_string": "return text.strip().lower()"}});
    let context = repo.hook("PreToolUse", &edit).unwrap();
    assert!(context.contains("this edit touches Store.add_note"));
    assert!(context.find(&on_add).unwrap() < context.find(&on_get).unwrap(), "the touched method's note comes first");
    repo.write("pkg/store.py", &before.replace("return text.strip()", "return text.strip().lower()"));
    let context = repo.hook("PostToolUse", &edit).unwrap();
    assert!(context.contains(&on_add) && context.contains(&on_file) && !context.contains(&on_get) && !context.contains(&on_class));
    assert!(context.contains("changed: Store.add_note"));
    assert_eq!([&on_add, &on_get, &on_class, &on_file].map(|id| repo.stale(id)), [1, 0, 0, 1]);
}

#[test]
fn mcp_over_stdio() {
    let repo = Repo::new("mcp");
    let lines = [
        json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-11-25", "clientInfo": {"name": "codex-mcp-client"}}}),
        json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        json!({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "map_search", "arguments": {"query": "bee"}}}),
    ];
    let stdin = lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n") + "\nnot json\n";
    let (code, out, _) = repo.run(&["mcp"], &stdin, &[]);
    assert_eq!(code, 0);
    let replies: Vec<Value> = out.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(replies.iter().map(|r| r["id"].clone()).collect::<Vec<_>>(), vec![json!(1), json!(2), Value::Null]);
    assert_eq!(replies[0]["result"]["protocolVersion"], "2025-11-25");
    assert!(replies[1]["result"]["content"][0]["text"].as_str().unwrap().contains("src/b.mjs#bee"));
    assert_eq!(replies[2]["error"]["code"], -32700);
}

#[test]
fn parallel_hooks_and_note_writes_share_the_map() {
    let repo = Repo::new("parallel");
    let root = repo.root.clone();
    repo.hook("SessionStart", &json!({"cwd": root, "source": "startup"}));
    for i in 0..6 {
        repo.note("src/a.mjs", &format!("note {i}"));
    }
    let mut children = Vec::new();
    for i in 0..8 {
        let file = if i % 2 == 1 { "a.mjs" } else { "b.mjs" };
        let payload = json!({"cwd": root, "session_id": format!("p{i}"), "tool_name": "Edit", "tool_input": {"file_path": format!("{root}/src/{file}")}});
        let event = if i % 2 == 1 { "PostToolUse" } else { "PreToolUse" };
        let mut child = Command::new(BIN).args(["hook", event]).env_remove("CODE_MAP_DB").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        child.stdin.take().unwrap().write_all(payload.to_string().as_bytes()).unwrap();
        children.push(child);
    }
    for i in 0..4 {
        children.push(
            Command::new(BIN)
                .args(["--cwd", &root, "note", "src/b.mjs", &format!("parallel {i}")])
                .env_remove("CODE_MAP_DB")
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap(),
        );
    }
    for child in children {
        let out = child.wait_with_output().unwrap();
        assert_eq!((out.status.code(), String::from_utf8_lossy(&out.stderr).into_owned()), (Some(0), String::new()));
    }
    assert!(!std::path::Path::new(&format!("{root}/.git/code-map/hook-errors.log")).exists());
    let con = rusqlite::Connection::open(repo.db()).unwrap();
    let parallel: i64 = con.query_row("SELECT COUNT(*) FROM notes WHERE path = 'src/b.mjs' AND text LIKE 'parallel %'", [], |r| r.get(0)).unwrap();
    let edits: i64 = con.query_row("SELECT COUNT(*) FROM events WHERE kind = 'edit'", [], |r| r.get(0)).unwrap();
    assert_eq!((parallel, edits), (4, 4));
}

#[test]
fn checks_leave_no_map_behind() {
    let repo = Repo::new("notrace");
    let (code, out, _) = repo.run(&["repo-id"], "", &[]);
    assert_eq!(code, 0);
    assert_eq!(out.trim().len(), 40, "the first commit");
    assert_eq!(repo.run(&["db-path"], "", &[]).0, 0);
    // an unreadable hook input from inside the repository logs nothing there when there is no map yet
    let (code, out, err) = repo.run(&["hook", "UserPromptSubmit"], "{not json", &[]);
    assert_eq!((code, out.as_str(), err.as_str()), (0, "", ""));
    let folder = format!("{}/.git/code-map", repo.root);
    assert!(!std::path::Path::new(&folder).exists(), "repo-id, db-path and a bad hook input leave no code-map folder");
    // once the repository uses code-map, a bad input is logged next to its map
    repo.hook("SessionStart", &json!({"cwd": repo.root, "source": "startup"}));
    let (code, _, _) = repo.run(&["hook", "UserPromptSubmit"], "{not json", &[]);
    assert_eq!(code, 0);
    assert!(std::path::Path::new(&format!("{folder}/hook-errors.log")).exists());
}
