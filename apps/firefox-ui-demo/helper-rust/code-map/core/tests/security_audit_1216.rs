//! Security, panic, and correctness regression tests for the Rust `code-map` audit (2026-12-16).
//! Temporary file name (`임시 이름(승인 대기)`).
//!
//! All tests use only public APIs present at base commit `5832f544` so the entire suite can run
//! unmodified as a negative control against `5832f544`.

use code_map_core::anchor::AnchorSelector;
use code_map_core::commit_cache::CommitCache;
use code_map_core::diagnostics::{diagnose_target, DiagnosticOptions, DiagnosticReason};
use code_map_core::export::wm_entries;
use code_map_core::hooks;
use code_map_core::mcp;
use code_map_core::notes::{self, MAX_NOTE_CHARS};
use code_map_core::scan;
use code_map_core::store::Store;
use code_map_core::symbols;
use serde_json::json;
use std::os::unix::fs::symlink;
use std::path::PathBuf;
use std::process::Command;

struct TempRepo {
    base: PathBuf,
    root: String,
    cache_dir: PathBuf,
}

fn git_cmd(cwd: &str, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .env("GIT_AUTHOR_NAME", "audit")
        .env("GIT_AUTHOR_EMAIL", "audit@example.invalid")
        .env("GIT_COMMITTER_NAME", "audit")
        .env("GIT_COMMITTER_EMAIL", "audit@example.invalid")
        .output()
        .expect("git executes");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).into_owned()
}

impl TempRepo {
    fn new(tag: &str) -> Self {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!("code-map-sec1216-{tag}-{}-{nanos}-{n}", std::process::id()));
        let root_path = base.join("repo");
        let cache_dir = base.join("cache");
        std::fs::create_dir_all(&root_path).unwrap();
        let root = std::fs::canonicalize(&root_path).unwrap().to_string_lossy().into_owned();
        git_cmd(&root, &["init", "-q", "-b", "main"]);
        let repo = Self { base, root, cache_dir };
        repo.write("src/a.mjs", "export function pubFn() { return 1 }\nfunction privFn() { return 0 }\n");
        repo.write("src/b.mjs", "export function bee() { return 2 }\n");
        repo.write("README.md", "# demo\nline two\nline three\n");
        git_cmd(&repo.root, &["add", "-A"]);
        git_cmd(&repo.root, &["commit", "-q", "-m", "init"]);
        repo
    }

    fn write(&self, rel: &str, text: &str) {
        let full = PathBuf::from(&self.root).join(rel);
        if let Some(p) = full.parent() {
            std::fs::create_dir_all(p).unwrap();
        }
        std::fs::write(full, text).unwrap();
    }

    fn store(&self) -> (Store, String) {
        let info = scan::repo_info(&self.root).unwrap();
        let db = scan::db_path(&info);
        (Store::open(&db).unwrap(), db)
    }

    fn head(&self) -> String {
        git_cmd(&self.root, &["rev-parse", "HEAD"]).trim().to_string()
    }
}

impl Drop for TempRepo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

#[test]
fn git_config_fsmonitor_and_filter_clean_never_execute() {
    let repo = TempRepo::new("git-rce");
    let fsmon_sentinel = repo.base.join("PWNED_FSMONITOR");
    let filter_sentinel = repo.base.join("PWNED_FILTER");

    git_cmd(
        &repo.root,
        &["config", "core.fsmonitor", &format!("sh -c 'touch \"{}\" ; echo'", fsmon_sentinel.display())],
    );
    git_cmd(
        &repo.root,
        &["config", "filter.evil.clean", &format!("sh -c 'touch \"{}\" ; cat'", filter_sentinel.display())],
    );
    repo.write(".gitattributes", "*.mjs filter=evil\n");
    repo.write("src/untracked.mjs", "export function added() { return 42 }\n");

    let (mut store, _) = repo.store();
    scan::scan(&mut store, &repo.root).expect("scan succeeds safely");
    scan::refresh_file(&mut store, &repo.root, "src/untracked.mjs", None).expect("refresh_file succeeds safely");

    assert!(!fsmon_sentinel.exists(), "core.fsmonitor in .git/config must never execute");
    assert!(!filter_sentinel.exists(), "filter.*.clean in .git/config must never execute during hash-object");
}

#[test]
fn untracked_and_replaced_symlinks_never_escape_repo_or_crash_scan() {
    let repo = TempRepo::new("symlink-escape");
    let outside_dir = repo.base.join("outside");
    std::fs::create_dir_all(&outside_dir).unwrap();
    let secret_file = outside_dir.join("secret.js");
    std::fs::write(&secret_file, "export function leakedOutsideSecret() { return 999 }\n").unwrap();

    // Untracked symlink to outside file + untracked symlink to outside directory
    symlink(&secret_file, PathBuf::from(&repo.root).join("src/leak.js")).unwrap();
    symlink(&outside_dir, PathBuf::from(&repo.root).join("src/ext_dir")).unwrap();

    // Replace a tracked regular file with a symlink pointing outside the repo
    let tracked_b = PathBuf::from(&repo.root).join("src/b.mjs");
    std::fs::remove_file(&tracked_b).unwrap();
    symlink(&secret_file, &tracked_b).unwrap();

    let (mut store, _) = repo.store();
    scan::scan(&mut store, &repo.root).expect("scan must not crash on symlink-to-dir");

    assert!(
        store.node(&repo.root, "src/leak.js#leakedOutsideSecret").is_none(),
        "untracked symlink must never be read or indexed outside repo"
    );
    assert!(
        store.node(&repo.root, "src/b.mjs#leakedOutsideSecret").is_none(),
        "tracked file replaced by symlink must never be read outside repo"
    );
    assert!(
        scan::read_text(&repo.root, "src/leak.js", Some(100)).is_none(),
        "read_text must refuse symlinks"
    );
    assert!(
        scan::read_text(&repo.root, "src/ext_dir/secret.js", Some(100)).is_none(),
        "read_text must refuse files reached through symlinked directories"
    );
    assert!(
        scan::read_text(&repo.root, "../outside/secret.js", Some(100)).is_none(),
        "read_text must refuse .. traversal"
    );
    assert!(
        scan::refresh_file(&mut store, &repo.root, "../outside/secret.js", None).is_err(),
        "refresh_file must reject .. traversal"
    );
}

#[test]
fn filenames_with_leading_quote_and_newline_do_not_crash_scan() {
    let repo = TempRepo::new("weird-names");
    repo.write("\"quoted.js", "export function q() { return 1 }\n");
    repo.write("line1\nline2.js", "export function nl() { return 2 }\n");

    let (mut store, _) = repo.store();
    scan::scan(&mut store, &repo.root).expect("scan must handle leading quote and newline filenames cleanly");
    assert!(store.node(&repo.root, "\"quoted.js").and_then(|n| n.blob).is_some());
    assert!(store.node(&repo.root, "line1\nline2.js").and_then(|n| n.blob).is_some());
}

#[test]
fn hooks_and_notes_block_dangling_symlinks_loops_traversal_nul_and_hook_log_symlink() {
    let repo = TempRepo::new("hook-symlink");
    let outside_dir = repo.base.join("outside_dir");
    std::fs::create_dir_all(&outside_dir).unwrap();

    // Dangling symlink pointing outside the repository
    symlink("/nonexistent_outside_audit_1216/secret.js", PathBuf::from(&repo.root).join("dangling.js")).unwrap();
    // Symlink dir for symlink/.. resolution test
    symlink(&outside_dir, PathBuf::from(&repo.root).join("ext_dir")).unwrap();
    // Symlink loop
    symlink("loop_b", PathBuf::from(&repo.root).join("loop_a")).unwrap();
    symlink("loop_a", PathBuf::from(&repo.root).join("loop_b")).unwrap();

    for bad_target in [
        format!("{}/dangling.js", repo.root),
        format!("{}/ext_dir/../escaped.js", repo.root),
        format!("{}/loop_a", repo.root),
        format!("{}/src/../../outside_1216/new.js", repo.root),
        format!("{}/src/a\0b.mjs", repo.root),
    ] {
        let payload = json!({
            "cwd": repo.root,
            "tool_name": "Write",
            "tool_input": { "file_path": bad_target }
        });
        assert!(
            hooks::target_paths(&payload, &repo.root).is_empty(),
            "hooks::target_paths must reject {bad_target}"
        );
        assert!(
            notes::repo_relative(&bad_target, &repo.root).is_err(),
            "notes::repo_relative must reject {bad_target}"
        );
    }
    assert!(notes::norm_path("src/a\0b.mjs").is_err(), "norm_path must reject NUL bytes");

    // Initialize map folder, replace hook-errors.log with symlink to victim file, trigger hook error
    let (mut store, _) = repo.store();
    scan::scan(&mut store, &repo.root).unwrap();
    let victim = repo.base.join("victim.log");
    std::fs::write(&victim, "UNTOUCHED").unwrap();
    let log_link = PathBuf::from(&repo.root).join(".git/code-map/hook-errors.log");
    symlink(&victim, &log_link).unwrap();

    // Trigger error inside handle() by sending a hook with cwd pointing to our repo and malformed store trigger:
    // Actually easiest: call hooks::main with invalid JSON while cwd is set? Invalid JSON passes payload=None to log_error,
    // which uses current_dir; instead trigger an error inside handle() by corrupting a table or passing a path with cwd!
    // Replace map.sqlite with corrupt bytes temporarily so handle("PreToolUse", payload_with_cwd) fails and calls log_error(Some(&payload), &err)!
    drop(store);
    let db_path = PathBuf::from(&repo.root).join(".git/code-map/map.sqlite");
    std::fs::write(&db_path, b"corrupt sqlite bytes").unwrap();
    let payload = json!({
        "cwd": repo.root,
        "tool_name": "Edit",
        "tool_input": { "file_path": format!("{}/src/a.mjs", repo.root) }
    });
    assert!(hooks::main("PreToolUse", &payload.to_string()).is_none());
    assert_eq!(
        std::fs::read_to_string(&victim).unwrap(),
        "UNTOUCHED",
        "log_error must never append through a symlinked hook-errors.log"
    );
}

#[test]
fn hooks_views_do_not_underflow_on_small_limits() {
    let note = json!({"id": "n-000000000001", "path": "src/a.mjs", "text": "hello world", "kind": "rule", "time_state": "present", "stale": 0});
    let line0 = hooks::note_line(&note, 0);
    assert!(line0.contains("n-000000000001"));
    let clipped_small = hooks::clip(&"x".repeat(60), 10);
    assert!(clipped_small.contains("cut;"));
    let clipped_zero = hooks::clip(&"한글테스트".repeat(20), 0);
    assert!(clipped_zero.contains("cut;"));
}

#[test]
fn utf8_multibyte_korean_never_panics_in_commits_diagnostics_mcp_and_search() {
    let repo = TempRepo::new("utf8-korean");
    // 1) Top-level Korean filename + test mentioning "other/한글.mjs" (triggers path_ref_contains start = abs + 1 panic)
    repo.write("한글.mjs", "export function alpha() { return 1 }\n");
    repo.write(
        "tests/verify_ko.mjs",
        "const x = 'other/한글.mjs';\nconst y = '한글.mjs';\n",
    );
    // 2) Korean Rust module + test mentioning "a한글" before "한글" (triggers commits::word_contains panic)
    repo.write("src/한글.rs", "pub fn run() -> i32 { 1 }\n");
    repo.write("tests/check.rs", "fn t() { let a한글 = 1; let _ = 한글::run(); }\n");
    // 3) Korean JS symbol re-exported after ASCII-prefixed identifier (triggers diagnostics::contains_ident panic)
    repo.write("src/reexport.mjs", "function 계산() { return 1 }\nexport { a계산, 계산 }\n");
    git_cmd(&repo.root, &["add", "-A"]);
    git_cmd(&repo.root, &["commit", "-q", "-m", "add korean files"]);

    let q_js = scan::commit_relations(&repo.root, None, "HEAD", "한글.mjs", None)
        .expect("commit_relations on Korean file must not panic");
    assert!(!q_js.relations.is_empty());

    let q_rs = scan::commit_relations(&repo.root, None, "HEAD", "src/한글.rs", None)
        .expect("commit_relations on Korean Rust module must not panic");
    assert!(!q_rs.relations.is_empty());

    let (mut store, _) = repo.store();
    scan::scan(&mut store, &repo.root).unwrap();

    let diag = diagnose_target(&repo.root, Some(&store), "src/reexport.mjs", &DiagnosticOptions::default())
        .expect("diagnose_target on Korean re-exported symbol must not panic");
    assert!(diag.missing.iter().any(|d| d.target == "src/reexport.mjs#계산"));

    // 4) Multi-byte UTF-8 blob value in nodes table (triggers mcp::node_view &blob[..7] panic)
    store
        .con
        .execute(
            "INSERT INTO nodes (root, path, kind, name, parent, blob, lang, size, line, end_line, tracked) \
             VALUES (?1, 'src/utf8blob.mjs', 'file', 'utf8blob.mjs', 'src', '한글블랍해시값', 'js', 10, NULL, NULL, 1)",
            [&repo.root],
        )
        .unwrap();
    let view = mcp::node_view(&store, &repo.root, "src/utf8blob.mjs").expect("node_view must not panic on UTF-8 blob");
    assert!(view.contains("blob 한글블랍해시값"));

    // 5) Short/non-ASCII ref in FTS5 search table (triggers notes::Store::search &r[5..] panic)
    store
        .con
        .execute(
            "INSERT INTO search (ref, root, path, body) VALUES ('한', ?1, 'src/a.mjs', '유니코드검색토큰')",
            [&repo.root],
        )
        .unwrap();
    let _hits = store
        .search(&repo.root, "유니코드검색토큰", 10, false, false)
        .expect("search must not panic on short or UTF-8 search ref");
}

#[test]
fn commit_cache_blocks_zero_line_panic_corrupt_negative_db_symlink_and_refs_deletion() {
    let repo = TempRepo::new("commit-cache-sec");
    let head = repo.head();
    let mut cache = CommitCache::open(&repo.cache_dir).unwrap();

    // 1) Directly constructed AnchorSelector::Lines with start_line == 0 must return Err, not panic
    let zero_sel = AnchorSelector::Lines { path: "README.md".into(), start_line: 0, end_line: 1 };
    assert!(
        cache.resolve_anchor(&repo.root, "HEAD", &zero_sel).is_err(),
        "start_line == 0 must return Err instead of panicking"
    );

    // Populate disk cache cleanly
    let valid_sel = AnchorSelector::parse("src/a.mjs#pubFn").unwrap();
    let baseline = cache.resolve_anchor(&repo.root, "HEAD", &valid_sel).unwrap();
    let db_path = cache.commit_db_path(&repo.root, &head).unwrap().unwrap();
    assert!(db_path.exists());
    let refs_path = db_path.parent().unwrap().join("refs.sqlite");
    assert!(refs_path.exists());

    // 2) invalidate_commit(root, "refs") must NOT delete refs.sqlite!
    let _ = cache.invalidate_commit(&repo.root, "refs");
    assert!(refs_path.exists(), "invalidate_commit(\"refs\") must never delete refs.sqlite");

    // 3) Tamper with cached SQLite: negative size + flag-like blob OID -> must invalidate and rebuild cleanly
    drop(cache);
    {
        let con = rusqlite::Connection::open(&db_path).unwrap();
        con.execute("UPDATE commit_files SET size = -1, blob = '--upload-pack=evil', inspected = 0 WHERE path = 'src/a.mjs'", [])
            .unwrap();
    }
    let mut reopened = CommitCache::open(&repo.cache_dir).unwrap();
    let recovered = reopened.resolve_anchor(&repo.root, "HEAD", &valid_sel).unwrap();
    assert!(!recovered.cache_hit, "corrupt negative/non-hex cache must be invalidated and rebuilt");
    assert_eq!(recovered.anchor, baseline.anchor);

    // 4) Symlinked cache DB must be refused without touching target
    drop(reopened);
    let victim = repo.base.join("victim.sqlite");
    std::fs::write(&victim, b"VICTIM_BYTES").unwrap();
    std::fs::remove_file(&refs_path).unwrap();
    symlink(&victim, &refs_path).unwrap();
    let mut sym_cache = CommitCache::open(&repo.cache_dir).unwrap();
    assert!(
        sym_cache.resolve_anchor(&repo.root, "HEAD", &valid_sel).is_err(),
        "CommitCache must refuse to open symlinked refs.sqlite"
    );
    assert_eq!(std::fs::read(&victim).unwrap(), b"VICTIM_BYTES");
}

#[test]
fn store_open_refuses_symlinked_db_and_sidecars() {
    let repo = TempRepo::new("store-symlink");
    let victim = repo.base.join("victim.db");
    std::fs::write(&victim, b"DO_NOT_TOUCH").unwrap();

    let link_db = repo.base.join("link.sqlite");
    symlink(&victim, &link_db).unwrap();
    assert!(Store::open(link_db.to_str().unwrap()).is_err(), "Store::open must reject symlinked DB");
    assert_eq!(std::fs::read(&victim).unwrap(), b"DO_NOT_TOUCH");

    let real_db = repo.base.join("sidecar-test.sqlite");
    let wal_link = repo.base.join("sidecar-test.sqlite-wal");
    symlink(&victim, &wal_link).unwrap();
    assert!(Store::open(real_db.to_str().unwrap()).is_err(), "Store::open must reject symlinked -wal sidecar");
    assert_eq!(std::fs::read(&victim).unwrap(), b"DO_NOT_TOUCH");
}

#[test]
fn export_upsert_blocks_source_secrets_empty_oversized_text_and_inconsistent_replaced_by() {
    let repo = TempRepo::new("export-sec");
    let (mut store, _) = repo.store();
    let fake_secret = format!("https://example.invalid/?token=sk-{}-{}", "ant", "abcdefghijklmnopqrstuvwxyz");

    // Secret in source field must be rejected
    let secret_src = json!({
        "id": "n-000000000001", "path": "src/a.mjs", "text": "harmless text",
        "kind": "rule", "time_state": "present", "author": "person",
        "source": fake_secret, "created_at": 1, "updated_at": 2
    });
    assert!(store.upsert_note(&secret_src).is_err(), "upsert_note must reject secret in source");

    // Empty text must be rejected
    let empty_text = json!({
        "id": "n-000000000002", "path": "src/a.mjs", "text": "   ",
        "kind": "rule", "time_state": "present", "author": "person",
        "created_at": 1, "updated_at": 2
    });
    assert!(store.upsert_note(&empty_text).is_err(), "upsert_note must reject empty text");

    // Oversized text must be rejected
    let huge_text = json!({
        "id": "n-000000000003", "path": "src/a.mjs", "text": "a".repeat(MAX_NOTE_CHARS + 1),
        "kind": "rule", "time_state": "present", "author": "person",
        "created_at": 1, "updated_at": 2
    });
    assert!(store.upsert_note(&huge_text).is_err(), "upsert_note must reject text exceeding MAX_NOTE_CHARS");

    // Invalid replaced_by must be rejected; empty string replaced_by must normalize to NULL
    let bad_rep = json!({
        "id": "n-000000000004", "path": "src/a.mjs", "text": "valid text",
        "kind": "rule", "time_state": "present", "author": "person",
        "replaced_by": "not-a-note-id", "created_at": 1, "updated_at": 2
    });
    assert!(store.upsert_note(&bad_rep).is_err(), "upsert_note must reject malformed replaced_by");

    let empty_rep = json!({
        "id": "n-000000000005", "path": "src/a.mjs", "text": "normalized replaced_by",
        "kind": "rule", "time_state": "present", "author": "person",
        "replaced_by": "", "created_at": 1, "updated_at": 2
    });
    assert_eq!(store.upsert_note(&empty_rep).unwrap(), "added");
    assert!(
        store.get_note("n-000000000005").unwrap()["replaced_by"].is_null(),
        "empty string replaced_by must normalize to NULL"
    );

    // Deep WM tree stays bounded without crashing
    let mut node = json!({"note": "deepest"});
    for _ in 0..80 {
        node = json!({"children": {"d": node}});
    }
    let root_wm = json!({"tree": {"d": node}});
    let entries = wm_entries(&root_wm);
    assert!(entries.is_empty(), "notes beyond MAX_WM_DEPTH are skipped safely without stack overflow");
}

#[test]
fn diagnostics_from_subdirectory_reads_source_for_visibility() {
    let repo = TempRepo::new("diag-subdir");
    let (mut store, _) = repo.store();
    scan::scan(&mut store, &repo.root).unwrap();

    let subdir = format!("{}/src", repo.root);
    let diag = diagnose_target(&subdir, Some(&store), "src/a.mjs", &DiagnosticOptions::default()).unwrap();
    assert!(
        diag.missing.iter().any(|d| d.reason == DiagnosticReason::MissingSymbolNote && d.target == "src/a.mjs#pubFn"),
        "exported pubFn must be flagged as MissingSymbolNote"
    );
    assert!(
        !diag.missing.iter().any(|d| d.target == "src/a.mjs#privFn"),
        "non-exported privFn must NOT be flagged when diagnose_target is called from a subdirectory"
    );
}

#[test]
fn symbols_uppercase_tsx_and_mcp_children_usize_max() {
    let tsx = "export const App = () => (<div><span>hi</span></div>);\nexport function afterJsx() { return 1; }\n";
    let syms = symbols::extract(tsx, "ts", "src/App.TSX").expect("extract uppercase .TSX");
    let names: Vec<&str> = syms.iter().map(|s| s.name.as_str()).collect();
    assert!(
        names.contains(&"App") && names.contains(&"afterJsx"),
        "uppercase .TSX must use TSX grammar, got: {names:?}"
    );

    // Deeply nested ambient declarations must not overflow a small worker thread stack
    let depth = 400;
    let mut nested = String::new();
    for _ in 0..depth {
        nested.push_str("declare namespace a { ");
    }
    nested.push_str("export function leaf(): void;");
    for _ in 0..depth {
        nested.push_str(" }");
    }
    let handle = std::thread::Builder::new()
        .stack_size(512 * 1024)
        .spawn(move || symbols::extract(&nested, "ts", "src/deep.d.ts"))
        .unwrap();
    assert!(handle.join().is_ok(), "deeply nested TS AST must not stack overflow");

    // Store::children with usize::MAX must not panic on (limit + 1)
    let repo = TempRepo::new("children-max");
    let (mut store, _) = repo.store();
    scan::scan(&mut store, &repo.root).unwrap();
    let (rows, more) = store.children(&repo.root, "", usize::MAX).expect("children(usize::MAX) must not panic");
    assert!(!rows.is_empty());
    assert!(!more);
}

#[test]
fn p4_git_equals_subsection_rce_blocked_on_racy_clean_scan() {
    let repo = TempRepo::new("git-eq-rce");
    let eq_sentinel = repo.base.join("PWNED_EQ_FILTER");
    let cmd_sentinel = repo.base.join("PWNED_DIFF_CMD");

    repo.write(".gitattributes", "*.ts filter=a=b\n*.txt diff=extdiff\n");
    repo.write("src/typed.ts", "export const x = 1;\n");
    repo.write("note.txt", "hello\n");
    git_cmd(&repo.root, &["add", "-A"]);
    git_cmd(&repo.root, &["commit", "-q", "-m", "add attrs"]);

    git_cmd(
        &repo.root,
        &["config", "filter.a=b.clean", &format!("sh -c 'touch \"{}\" ; cat'", eq_sentinel.display())],
    );
    git_cmd(
        &repo.root,
        &["config", "diff.extdiff.command", &format!("sh -c 'touch \"{}\"'", cmd_sentinel.display())],
    );

    // Same-second racy-clean scan forces git diff-files to inspect content via convert_to_git()
    // unless filter.a=b.clean is neutralized via GIT_CONFIG_KEY_N / GIT_CONFIG_VALUE_N.
    let (mut store, _) = repo.store();
    scan::scan(&mut store, &repo.root).expect("scan with filter.a=b.clean succeeds safely");

    assert!(!eq_sentinel.exists(), "filter.a=b.clean must never execute during scan");
    assert!(!cmd_sentinel.exists(), "diff.*.command must never execute during scan");
}

#[test]
fn p4_store_blocks_arbitrary_symlinked_parent_dir_and_corrupt_schema_version() {
    let repo = TempRepo::new("store-parent-sym");
    let target_dir = repo.base.join("real-target");
    std::fs::create_dir_all(&target_dir).unwrap();
    let sym_dir = repo.base.join("evil-not-codemap-dir");
    symlink(&target_dir, &sym_dir).unwrap();
    let db_in_sym = sym_dir.join("map.sqlite");
    assert!(
        Store::open(db_in_sym.to_str().unwrap()).is_err(),
        "Store::open must refuse ANY symlinked parent directory, not only 'code-map'"
    );
    let db_in_nested_sym = sym_dir.join("nonexistent-sub").join("map.sqlite");
    assert!(
        Store::open(db_in_nested_sym.to_str().unwrap()).is_err(),
        "Store::open must refuse non-existent subdirectories beneath a symlinked parent directory"
    );
    assert!(std::fs::read_dir(&target_dir).unwrap().next().is_none());

    let corrupt_db = repo.base.join("corrupt-ver.sqlite");
    let st = Store::open(corrupt_db.to_str().unwrap()).unwrap();
    st.set_meta("schema_version", "not-a-number").unwrap();
    drop(st);
    assert!(
        Store::open(corrupt_db.to_str().unwrap()).is_err(),
        "Store::open must reject corrupt non-numeric schema_version"
    );
}

#[test]
fn p4_korean_nfc_nfd_symbols_search_mcp_type_guards_and_export_parity() {
    let repo = TempRepo::new("korean-nfc-nfd");
    git_cmd(&repo.root, &["config", "core.precomposeunicode", "false"]);
    repo.write("src/한글모듈.mjs", "export function 한글계산() { return 42 }\nexport class 한글저장소 {\n  읽기() { return 1 }\n}\n");
    let nfd_file = "src/\u{1112}\u{1161}\u{11AB}\u{1100}\u{1173}\u{11AF}\u{1106}\u{116E}\u{11AB}\u{1109}\u{1165}.mjs"; // 한글문서 (NFD)
    repo.write(nfd_file, "export function nfdEntry() { return 1 }\n");
    git_cmd(&repo.root, &["add", "-A"]);
    git_cmd(&repo.root, &["commit", "-q", "-m", "korean nfc and nfd"]);

    // 1. Korean symbols valid in norm_path & AnchorSelector; newlines rejected
    assert_eq!(notes::norm_path("src/한글모듈.mjs#한글계산").unwrap(), "src/한글모듈.mjs#한글계산");
    assert_eq!(notes::norm_path("src/한글모듈.mjs#한글저장소.읽기").unwrap(), "src/한글모듈.mjs#한글저장소.읽기");
    assert!(notes::norm_path("src/a.mjs#alpha\n").is_err());
    assert!(notes::norm_path("src/a.mjs#1bad").is_err());
    assert_eq!(
        AnchorSelector::parse("src/한글모듈.mjs#한글계산").unwrap(),
        AnchorSelector::Symbol { path: "src/한글모듈.mjs".into(), symbol: "한글계산".into() }
    );

    // 2. MCP Server: Korean symbol notes, NFD<->NFC search, and strict JSON-RPC/argument type guards
    let mut server = mcp::Server::new(Some(repo.root.clone()));
    let bad_params = server
        .handle(&json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": [1, 2]}))
        .unwrap();
    assert_eq!(bad_params["error"]["code"], -32602);

    let bad_cwd = server
        .handle(&json!({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "map_overview", "arguments": {"cwd": 12345}}}))
        .unwrap();
    assert_eq!(bad_cwd["result"]["isError"], true);

    let bad_limit = server
        .handle(&json!({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "map_search", "arguments": {"query": "alpha", "limit": true, "cwd": repo.root}}}))
        .unwrap();
    assert_eq!(bad_limit["result"]["isError"], true);

    let bad_confirm = server
        .handle(&json!({"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "map_note_update", "arguments": {"id": "n-000000000001", "confirm": "false", "cwd": repo.root}}}))
        .unwrap();
    assert_eq!(bad_confirm["result"]["isError"], true);

    let note_ok = server
        .handle(&json!({"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "map_note", "arguments": {"path": "src/한글모듈.mjs#한글계산", "text": "한글 심볼 규칙", "kind": "rule", "cwd": repo.root}}}))
        .unwrap();
    assert_eq!(note_ok["result"]["isError"], false, "{note_ok}");

    // Search NFC note/symbol using NFD query ("\u1112\u1161\u11AB\u1100\u1173\u11AF\u1100\u1168\u1109\u1161\u11AB" = 한글계산 NFD)
    let nfd_query = "\u{1112}\u{1161}\u{11AB}\u{1100}\u{1173}\u{11AF}\u{1100}\u{1168}\u{1109}\u{1161}\u{11AB}";
    let nfd_hit = server
        .handle(&json!({"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {"name": "map_search", "arguments": {"query": nfd_query, "cwd": repo.root}}}))
        .unwrap();
    assert!(nfd_hit["result"]["content"][0]["text"].as_str().unwrap().contains("한글모듈.mjs"), "{nfd_hit}");

    // Search NFD file using NFC query ("한글문서")
    let nfc_hit = server
        .handle(&json!({"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "map_search", "arguments": {"query": "한글문서", "cwd": repo.root}}}))
        .unwrap();
    assert!(nfc_hit["result"]["content"][0]["text"].as_str().unwrap().starts_with("Matches for"), "{nfc_hit}");

    // 3. Export/import parity: reject non-object JSON lines, unsupported header version, and boolean timestamps
    let (mut store, _) = repo.store();
    let imp = code_map_core::export::import_notes(&mut store, "{\"code_map_notes\":99}\n[1,2,3]\n");
    assert_eq!(imp.errors.len(), 2, "expected 2 errors, got: {:?}", imp.errors);
    let bool_ts = json!({
        "id": "n-000000000099", "path": "src/a.mjs", "text": "valid text",
        "kind": "rule", "time_state": "present", "author": "person",
        "created_at": true, "updated_at": 100
    });
    assert!(store.upsert_note(&bool_ts).is_err(), "boolean created_at must be rejected");
}

#[test]
fn concurrent_cold_store_open_never_races_on_alter_table_or_schema_version() {
    let repo = TempRepo::new("concurrent-cold-open");
    for round in 0..8 {
        let db = repo.base.join(format!("race-{round}")).join("map.sqlite");
        let db_str = db.to_string_lossy().into_owned();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(6));
        let handles: Vec<_> = (0..6)
            .map(|_| {
                let p = db_str.clone();
                let b = barrier.clone();
                std::thread::spawn(move || {
                    b.wait();
                    Store::open(&p).map(|_| ())
                })
            })
            .collect();
        for h in handles {
            let res = h.join().expect("thread must not panic");
            assert!(res.is_ok(), "round {round} concurrent Store::open failed: {res:?}");
        }
    }
}
