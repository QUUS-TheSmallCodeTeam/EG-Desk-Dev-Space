//! Process-level security and DoS regression tests for the `code-map` CLI binary (2026-12-16).
//! Temporary file name (`임시 이름(승인 대기)`).

use serde_json::{json, Value};
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

const BIN: &str = env!("CARGO_BIN_EXE_code-map");

struct CliRepo {
    base: PathBuf,
    root: String,
}

fn git(cwd: &str, args: &[&str]) {
    let out = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .env("GIT_AUTHOR_NAME", "audit")
        .env("GIT_AUTHOR_EMAIL", "audit@example.invalid")
        .env("GIT_COMMITTER_NAME", "audit")
        .env("GIT_COMMITTER_EMAIL", "audit@example.invalid")
        .output()
        .expect("git runs");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

impl CliRepo {
    fn new(tag: &str) -> Self {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!("code-map-cli-sec1216-{tag}-{}-{nanos}-{n}", std::process::id()));
        let root_path = base.join("repo");
        std::fs::create_dir_all(&root_path).unwrap();
        let root = std::fs::canonicalize(&root_path).unwrap().to_string_lossy().into_owned();
        git(&root, &["init", "-q", "-b", "main"]);
        std::fs::write(format!("{root}/a.mjs"), "export function alpha() { return 1 }\n").unwrap();
        git(&root, &["add", "-A"]);
        git(&root, &["commit", "-q", "-m", "init"]);
        Self { base, root }
    }

    fn run_bytes(&self, args: &[&str], stdin: &[u8], env: &[(&str, &str)]) -> (i32, String, String) {
        let mut cmd = Command::new(BIN);
        cmd.args(args)
            .current_dir(&self.root)
            .env_remove("CODE_MAP_DB")
            .env_remove("CODE_MAP_ROOT")
            .env_remove("CLAUDE_PROJECT_DIR")
            .env_remove("CODE_MAP_STOP_CHECK");
        for (k, v) in env {
            cmd.env(k, v);
        }
        let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        if let Some(mut pipe) = child.stdin.take() {
            let _ = pipe.write_all(stdin);
        }
        let out = child.wait_with_output().unwrap();
        (
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stdout).into_owned(),
            String::from_utf8_lossy(&out.stderr).into_owned(),
        )
    }
}

impl Drop for CliRepo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

#[test]
fn mcp_stdio_bounds_oversized_line_and_batch_and_keeps_framing() {
    let repo = CliRepo::new("mcp-dos");

    // 1) 5 MiB oversized line followed by a valid ping request
    let mut payload = vec![b'x'; 5 * 1024 * 1024];
    payload.push(b'\n');
    payload.extend_from_slice(b"[]\n");
    let big_batch = Value::Array((0..80).map(|i| json!({"jsonrpc": "2.0", "id": i, "method": "ping"})).collect());
    payload.extend_from_slice(big_batch.to_string().as_bytes());
    payload.push(b'\n');
    payload.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"id\":99,\"method\":\"ping\"}\n");

    let (code, out, _err) = repo.run_bytes(&["mcp"], &payload, &[]);
    assert_eq!(code, 0);
    let replies: Vec<Value> = out.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(replies.len(), 4, "expected 4 replies (oversized, empty batch, big batch, ping), got: {replies:?}");
    assert_eq!(replies[0]["error"]["code"], -32600, "oversized line must be rejected with -32600");
    assert_eq!(replies[1]["error"]["code"], -32600, "empty batch must be rejected with -32600");
    assert_eq!(replies[2]["error"]["code"], -32600, "oversized batch must be rejected with -32600");
    assert_eq!(replies[3], json!({"jsonrpc": "2.0", "id": 99, "result": {}}));
}

#[test]
fn cli_codex_config_quotes_safely_and_handles_bare_db_and_invalid_limit() {
    let repo = CliRepo::new("cli-sec");

    // 1) codex-config must use POSIX single quotes around executable path
    let (code, cfg, err) = repo.run_bytes(&["codex-config"], b"", &[]);
    assert_eq!((code, err.as_str()), (0, ""));
    let json_start = cfg.find('{').expect("hooks json present");
    let hooks: Value = serde_json::from_str(&cfg[json_start..]).unwrap();
    let cmd = hooks["hooks"]["SessionStart"][0]["hooks"][0]["command"].as_str().unwrap();
    assert!(cmd.starts_with('\''), "codex-config hook command must single-quote binary path, got: {cmd}");

    // 2) Bare relative CODE_MAP_DB filename (parent() == "") must succeed instead of failing create_dir_all("")
    let (code, _out, err) = repo.run_bytes(&["status"], b"", &[("CODE_MAP_DB", "bare-local.sqlite")]);
    assert_eq!(code, 0, "bare relative CODE_MAP_DB must work, stderr: {err}");
    assert!(PathBuf::from(&repo.root).join("bare-local.sqlite").exists());

    // 3) Invalid --limit must fail cleanly with exit 1 instead of being silently ignored
    let (code, _out, err) = repo.run_bytes(&["search", "alpha", "--limit", "notanumber"], b"", &[]);
    assert_eq!(code, 1, "invalid --limit must exit 1");
    assert!(err.contains("invalid --limit"), "stderr: {err}");

    // 4) Oversized hook stdin (5 MiB) exits 0 cleanly without OOM or stderr
    let huge = vec![b' '; 5 * 1024 * 1024];
    let (code, out, err) = repo.run_bytes(&["hook", "UserPromptSubmit"], &huge, &[]);
    assert_eq!((code, out.as_str(), err.as_str()), (0, "", ""));
}
