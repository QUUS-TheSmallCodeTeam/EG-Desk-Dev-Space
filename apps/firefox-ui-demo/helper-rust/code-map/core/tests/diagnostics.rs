//! Acceptance and regression tests for C3 first slice: read-only cross-layer diagnostics
//! (`stale`, `contradiction`, `missing`) computed from C2 `query_bundles` without DB writes
//! or auto-confirmation.

use code_map_core::bundles::{query_bundles, BundleQueryOptions};
use code_map_core::diagnostics::{
    diagnose_bundles, diagnose_target, DiagnosticKind, DiagnosticOptions, DiagnosticReason,
};
use code_map_core::export::export_notes;
use code_map_core::notes::NewNote;
use code_map_core::scan;
use code_map_core::store::Store;
use std::process::Command;

const BASE_FILES: [(&str, &str); 6] = [
    (
        "src/a.mjs",
        "import { bee } from './b.mjs'\nexport function alpha() { return bee() }\nexport const BETA = 1\nfunction helper() { return 0 }\n",
    ),
    ("src/b.mjs", "export function bee() { return 2 }\n"),
    (
        "src/a.test.mjs",
        "import { alpha } from './a.mjs'\nexport function testAlpha() { return alpha() === 2 }\n",
    ),
    ("pkg/mod.py", "def run():\n    return 1\n\ndef _internal():\n    return 0\n"),
    ("pkg/test_mod.py", "from pkg.mod import run\n\ndef test_run():\n    assert run() == 1\n"),
    ("README.md", "# demo\n"),
];

struct Repo {
    base: std::path::PathBuf,
    root: String,
}

fn git_env(cwd: &str, args: &[&str], extra_env: &[(&str, &str)]) -> String {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(cwd)
        .args(args)
        .env("GIT_AUTHOR_NAME", "tester")
        .env("GIT_AUTHOR_EMAIL", "tester@example.invalid")
        .env("GIT_COMMITTER_NAME", "tester")
        .env("GIT_COMMITTER_EMAIL", "tester@example.invalid");
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let out = cmd.output().expect("git runs");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn git(cwd: &str, args: &[&str]) -> String {
    git_env(cwd, args, &[])
}

impl Repo {
    fn new(tag: &str) -> Repo {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("code-map-c3-test-{tag}-{}-{nanos}", std::process::id()));
        let root_path = base.join("repo");
        std::fs::create_dir_all(&root_path).unwrap();
        let root = std::fs::canonicalize(&root_path).unwrap().to_string_lossy().into_owned();
        git(&root, &["init", "-q", "-b", "main"]);
        let repo = Repo { base, root };
        for (path, text) in BASE_FILES {
            repo.write(path, text);
        }
        git(&repo.root, &["add", "-A"]);
        git(&repo.root, &["commit", "-q", "-m", "init"]);
        repo
    }

    fn write(&self, path: &str, text: &str) {
        let full = format!("{}/{path}", self.root);
        std::fs::create_dir_all(std::path::Path::new(&full).parent().unwrap()).unwrap();
        std::fs::write(full, text).unwrap();
    }

    fn remove(&self, path: &str) {
        let full = format!("{}/{path}", self.root);
        std::fs::remove_file(full).unwrap();
    }

    fn head(&self) -> String {
        git(&self.root, &["rev-parse", "HEAD"]).trim().to_string()
    }

    fn commit(&self, msg: &str) -> String {
        git(&self.root, &["add", "-A"]);
        git(&self.root, &["commit", "-q", "-m", msg]);
        self.head()
    }

    fn commit_at(&self, msg: &str, unix_secs: i64) -> String {
        let ts = format!("{unix_secs} +0000");
        git(&self.root, &["add", "-A"]);
        git_env(
            &self.root,
            &["commit", "-q", "-m", msg],
            &[("GIT_AUTHOR_DATE", &ts), ("GIT_COMMITTER_DATE", &ts)],
        );
        self.head()
    }

    fn store(&self) -> (Store, String) {
        assert!(
            std::env::var("CODE_MAP_DB").map(|v| v.is_empty()).unwrap_or(true),
            "unset CODE_MAP_DB to run these tests"
        );
        let info = scan::repo_info(&self.root).unwrap();
        let db = scan::db_path(&info);
        (Store::open(&db).unwrap(), db)
    }
}

impl Drop for Repo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

fn note<'a>(path: &'a str, text: &'a str, kind: &'a str, time_state: &'a str) -> NewNote<'a> {
    NewNote { path, text, kind, time_state, author: "person", source: None, replaces: None }
}

fn event_count(store: &Store) -> i64 {
    store.con.query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0)).unwrap()
}

/// Acceptance 1: Stale diagnostics detect fingerprint mismatch, moved/deleted anchors, and
/// notes not updated after the latest `implemented_in` commit, while fresh notes yield 0 stale.
#[test]
fn stale_detects_fingerprint_drift_missing_anchor_and_post_commit_lag_while_fresh_is_zero() {
    let repo = Repo::new("stale-acceptance");
    let (mut store, _db) = repo.store();
    let r = &repo.root;
    scan::scan(&mut store, r).unwrap();

    let n_alpha = store.add_note(Some(r), &note("src/a.mjs#alpha", "alpha delegates to bee", "rule", "present")).unwrap();
    let n_beta = store.add_note(Some(r), &note("src/a.mjs#BETA", "BETA stays constant 1", "decision", "present")).unwrap();
    let n_src = store.add_note(Some(r), &note("src", "src folder owns core js modules", "note", "present")).unwrap();
    let id_alpha = n_alpha["id"].as_str().unwrap().to_string();
    let id_beta = n_beta["id"].as_str().unwrap().to_string();
    let id_src = n_src["id"].as_str().unwrap().to_string();

    let opts = DiagnosticOptions::default();

    // Baseline: all notes are fresh -> 0 stale diagnostics.
    let fresh_alpha = diagnose_target(r, Some(&store), "src/a.mjs#alpha", &opts).unwrap();
    assert!(fresh_alpha.stale.is_empty(), "fresh alpha note should produce 0 stale diagnostics");
    let fresh_beta = diagnose_target(r, Some(&store), "src/a.mjs#BETA", &opts).unwrap();
    assert!(fresh_beta.stale.is_empty(), "fresh BETA note should produce 0 stale diagnostics");

    // Modify ONLY alpha (not BETA), and commit with a future timestamp so folder note lags commit.
    let base = repo.head();
    repo.write(
        "src/a.mjs",
        "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 10 }\nexport const BETA = 1\nfunction helper() { return 0 }\n",
    );
    let future_sec = (code_map_core::store::now_ms() / 1000) + 3600;
    let c_impl = repo.commit_at("feat: add offset to alpha", future_sec);

    let range_opts = DiagnosticOptions {
        bundle: BundleQueryOptions { from_rev: Some(base.clone()), ..BundleQueryOptions::default() },
        ..DiagnosticOptions::default()
    };

    // Querying src/a.mjs#alpha detects fingerprint mismatch on alpha AND post-commit lag on ancestor `src`.
    let diag_alpha = diagnose_target(r, Some(&store), "src/a.mjs#alpha", &range_opts).unwrap();
    assert!(diag_alpha.stale.iter().any(|d| {
        d.kind == DiagnosticKind::Stale
            && d.reason == DiagnosticReason::StaleFingerprintMismatch
            && d.target == "src/a.mjs#alpha"
            && d.note_ids == vec![id_alpha.clone()]
            && !d.auto_confirmed
            && d.status == "proposed"
            && d.confirmable
            && d.read_only
    }));
    assert!(diag_alpha.stale.iter().any(|d| {
        d.kind == DiagnosticKind::Stale
            && d.reason == DiagnosticReason::StaleNotUpdatedAfterCommit
            && d.target == "src"
            && d.note_ids == vec![id_src.clone()]
            && d.commits.contains(&c_impl)
            && !d.auto_confirmed
            && d.status == "proposed"
    }));

    // Unchanged symbol src/a.mjs#BETA (with ancestor notes disabled) stays 0 stale!
    let exact_opts = DiagnosticOptions {
        bundle: BundleQueryOptions {
            from_rev: Some(base.clone()),
            include_ancestor_notes: false,
            ..BundleQueryOptions::default()
        },
        ..DiagnosticOptions::default()
    };
    let diag_beta = diagnose_target(r, Some(&store), "src/a.mjs#BETA", &exact_opts).unwrap();
    assert!(
        diag_beta.stale.is_empty(),
        "unchanged BETA symbol note must stay fresh (0 stale), got: {:?}",
        diag_beta.stale
    );
    let _ = id_beta;

    // Move src/b.mjs to src/b_moved.mjs and verify StaleAnchorMissingOrMoved detects moved anchor.
    let n_bee = store.add_note(Some(r), &note("src/b.mjs#bee", "bee returns base value", "note", "present")).unwrap();
    let id_bee = n_bee["id"].as_str().unwrap().to_string();
    let before_move = repo.head();
    repo.remove("src/b.mjs");
    repo.write("src/b_moved.mjs", "export function bee() { return 2 }\n");
    repo.commit("refactor: move b.mjs to b_moved.mjs");

    let move_opts = DiagnosticOptions {
        bundle: BundleQueryOptions {
            from_rev: Some(before_move),
            include_ancestor_notes: false,
            ..BundleQueryOptions::default()
        },
        ..DiagnosticOptions::default()
    };
    let diag_moved = diagnose_target(r, Some(&store), "src/b.mjs#bee", &move_opts).unwrap();
    let moved_stale = diag_moved
        .stale
        .iter()
        .find(|d| d.note_ids == vec![id_bee.clone()])
        .expect("moved/missing anchor must produce stale diagnostic");
    assert_eq!(moved_stale.kind, DiagnosticKind::Stale);
    assert_eq!(moved_stale.reason, DiagnosticReason::StaleAnchorMissingOrMoved);
    assert!(moved_stale.evidence_paths.iter().any(|p| p == "src/b_moved.mjs#bee"));
    assert!(!moved_stale.auto_confirmed);
    assert_eq!(moved_stale.status, "proposed");
}

/// Acceptance 2: Contradiction diagnostics detect conflicting notes on the same target
/// (conflicting time_states, opposing status conclusions, active note on missing target,
/// and "not wired" declaration contradicted by live importers).
#[test]
fn contradiction_detects_conflicting_tags_conclusions_missing_target_and_code_mismatch() {
    let repo = Repo::new("contradiction-acceptance");
    let (mut store, _db) = repo.store();
    let r = &repo.root;
    scan::scan(&mut store, r).unwrap();

    // 1) Two notes on src/a.mjs#alpha with conflicting time_states (present vs past)
    //    AND two present notes on src/a.mjs#BETA with opposing status conclusions (default-on vs default-off).
    let n_pres = store.add_note(Some(r), &note("src/a.mjs#alpha", "alpha is active path", "decision", "present")).unwrap();
    let n_past = store.add_note(Some(r), &note("src/a.mjs#alpha", "alpha was retired", "decision", "past")).unwrap();
    let id_pres = n_pres["id"].as_str().unwrap().to_string();
    let id_past = n_past["id"].as_str().unwrap().to_string();

    let n_on = store.add_note(Some(r), &note("src/a.mjs#BETA", "BETA is default-on and enabled", "rule", "present")).unwrap();
    let n_off = store.add_note(Some(r), &note("src/a.mjs#BETA", "BETA must stay default-off and disabled", "rule", "present")).unwrap();
    let id_on = n_on["id"].as_str().unwrap().to_string();
    let id_off = n_off["id"].as_str().unwrap().to_string();

    // 2) Note on src/b.mjs claiming "not wired", contradicted by src/a.mjs importing it.
    let n_unwired = store.add_note(Some(r), &note("src/b.mjs", "not wired yet; unused helper", "note", "present")).unwrap();
    let id_unwired = n_unwired["id"].as_str().unwrap().to_string();

    // 3) Clean target pkg/mod.py#run with two agreeing notes must produce 0 contradictions.
    store.add_note(Some(r), &note("pkg/mod.py#run", "run must stay pure", "rule", "present")).unwrap();
    store.add_note(Some(r), &note("pkg/mod.py#run", "run must not mutate global state", "rule", "present")).unwrap();

    let opts = DiagnosticOptions::default();

    // Check conflicting time_states on src/a.mjs#alpha.
    let d_alpha = diagnose_target(r, Some(&store), "src/a.mjs#alpha", &opts).unwrap();
    assert!(d_alpha.contradictions.iter().any(|d| {
        d.kind == DiagnosticKind::Contradiction
            && d.reason == DiagnosticReason::ContradictionConflictingTimeStates
            && d.target == "src/a.mjs#alpha"
            && d.note_ids.contains(&id_pres)
            && d.note_ids.contains(&id_past)
            && !d.auto_confirmed
            && d.status == "proposed"
    }));

    // Check opposing conclusions on src/a.mjs#BETA.
    let d_beta = diagnose_target(r, Some(&store), "src/a.mjs#BETA", &opts).unwrap();
    assert!(d_beta.contradictions.iter().any(|d| {
        d.kind == DiagnosticKind::Contradiction
            && d.reason == DiagnosticReason::ContradictionConflictingConclusions
            && d.target == "src/a.mjs#BETA"
            && d.note_ids.contains(&id_on)
            && d.note_ids.contains(&id_off)
            && !d.auto_confirmed
            && d.status == "proposed"
    }));

    // Check "not wired" note contradicted by live importer src/a.mjs.
    let d_b = diagnose_target(r, Some(&store), "src/b.mjs", &opts).unwrap();
    assert!(d_b.contradictions.iter().any(|d| {
        d.kind == DiagnosticKind::Contradiction
            && d.reason == DiagnosticReason::ContradictionNoteContradictsCode
            && d.target == "src/b.mjs"
            && d.note_ids == vec![id_unwired.clone()]
            && d.evidence_paths.iter().any(|p| p == "src/a.mjs")
            && !d.auto_confirmed
            && d.status == "proposed"
    }));

    // Check agreeing notes produce 0 contradictions.
    let d_py = diagnose_target(r, Some(&store), "pkg/mod.py#run", &opts).unwrap();
    assert!(
        d_py.contradictions.is_empty(),
        "agreeing rules must not trigger contradiction, got: {:?}",
        d_py.contradictions
    );

    // 4) Delete symbol src/b.mjs#bee after adding an active (present) note -> ActiveNoteOnMissingTarget.
    let n_bee_active = store.add_note(Some(r), &note("src/b.mjs#bee", "bee is active entrypoint", "rule", "present")).unwrap();
    let id_bee_active = n_bee_active["id"].as_str().unwrap().to_string();
    // Historical past note on same missing symbol must NOT produce ActiveNoteOnMissingTarget.
    let n_bee_past = store.add_note(Some(r), &note("src/b.mjs#bee", "bee existed in v1", "note", "past")).unwrap();
    let id_bee_past = n_bee_past["id"].as_str().unwrap().to_string();

    repo.write("src/b.mjs", "export function replacement() { return 3 }\n");
    let d_missing_sym = diagnose_target(r, Some(&store), "src/b.mjs#bee", &opts).unwrap();
    assert!(d_missing_sym.contradictions.iter().any(|d| {
        d.kind == DiagnosticKind::Contradiction
            && d.reason == DiagnosticReason::ContradictionActiveNoteOnMissingTarget
            && d.target == "src/b.mjs#bee"
            && d.note_ids == vec![id_bee_active.clone()]
            && !d.auto_confirmed
            && d.status == "proposed"
    }));
    assert!(
        !d_missing_sym.contradictions.iter().any(|d| {
            d.reason == DiagnosticReason::ContradictionActiveNoteOnMissingTarget
                && d.note_ids == vec![id_bee_past.clone()]
        }),
        "past note on deleted symbol is historical, not ActiveNoteOnMissingTarget"
    );
}

/// Acceptance 3: Missing diagnostics detect `implemented_in` without `verified_by` (and stay 0
/// when `verified_by` exists), and detect public symbols/modules with 0 code notes while
/// ignoring private helpers and test files.
#[test]
fn missing_detects_unverified_implementation_and_undocumented_public_symbols() {
    let repo = Repo::new("missing-acceptance");
    let (mut store, _db) = repo.store();
    let r = &repo.root;
    scan::scan(&mut store, r).unwrap();

    // Document src/a.mjs and src/b.mjs so verification gap is isolated cleanly first.
    store.add_note(Some(r), &note("src/a.mjs", "a module documented", "note", "present")).unwrap();
    store.add_note(Some(r), &note("src/b.mjs", "b module documented", "note", "present")).unwrap();

    let base = repo.head();
    // Commit implementing src/a.mjs + test verifying src/a.mjs.
    repo.write(
        "src/a.mjs",
        "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 1 }\nexport const BETA = 1\nfunction helper() { return 0 }\n",
    );
    let _c_a_impl = repo.commit("feat: update alpha");
    repo.write(
        "src/a.test.mjs",
        "import { alpha } from './a.mjs'\nexport function testAlpha() { return alpha() === 3 }\n",
    );
    let _c_a_test = repo.commit("test: verify alpha");

    // Commit implementing src/b.mjs WITHOUT any verified_by test commit.
    repo.write("src/b.mjs", "export function bee() { return 5 }\n");
    let c_b_impl = repo.commit("feat: update bee without test");

    let range_opts = DiagnosticOptions {
        bundle: BundleQueryOptions { from_rev: Some(base.clone()), ..BundleQueryOptions::default() },
        ..DiagnosticOptions::default()
    };

    // Verified target src/a.mjs -> 0 MissingVerification and 0 MissingNote (total missing = 0).
    let d_a = diagnose_target(r, Some(&store), "src/a.mjs", &range_opts).unwrap();
    assert!(
        d_a.missing.is_empty(),
        "verified and documented src/a.mjs must have 0 missing diagnostics, got: {:?}",
        d_a.missing
    );

    // Unverified target src/b.mjs -> MissingVerification detected with c_b_impl commit!
    let d_b = diagnose_target(r, Some(&store), "src/b.mjs", &range_opts).unwrap();
    let mv = d_b
        .missing
        .iter()
        .find(|d| d.reason == DiagnosticReason::MissingVerification)
        .expect("unverified src/b.mjs must emit MissingVerification");
    assert_eq!(mv.kind, DiagnosticKind::Missing);
    assert_eq!(mv.target, "src/b.mjs");
    assert!(mv.commits.contains(&c_b_impl));
    assert!(!mv.auto_confirmed);
    assert_eq!(mv.status, "proposed");
    assert!(mv.confirmable);

    // Undocumented public symbol detection:
    // pkg/mod.py has public `run` and private `_internal`, with 0 notes in store.
    // Querying pkg/mod.py should flag `pkg/mod.py#run` (MissingSymbolNote) and NOT `pkg/mod.py#_internal`.
    let d_py = diagnose_target(r, Some(&store), "pkg/mod.py", &DiagnosticOptions::default()).unwrap();
    assert!(d_py.missing.iter().any(|d| {
        d.kind == DiagnosticKind::Missing
            && d.reason == DiagnosticReason::MissingSymbolNote
            && d.target == "pkg/mod.py#run"
            && !d.auto_confirmed
            && d.status == "proposed"
    }));
    assert!(
        !d_py.missing.iter().any(|d| d.target == "pkg/mod.py#_internal"),
        "private symbol _internal must not trigger MissingSymbolNote"
    );

    // Test file src/a.test.mjs must NOT trigger MissingSymbolNote / MissingModuleNote.
    let d_test = diagnose_target(r, Some(&store), "src/a.test.mjs", &DiagnosticOptions::default()).unwrap();
    assert!(
        !d_test
            .missing
            .iter()
            .any(|d| matches!(d.reason, DiagnosticReason::MissingSymbolNote | DiagnosticReason::MissingModuleNote)),
        "test files must not trigger missing code-note diagnostics"
    );

    // Also verify `diagnose_bundles` works directly on a pre-fetched C2 `CodeMapBundles`.
    let bundles_b = query_bundles(r, Some(&store), "src/b.mjs", &range_opts.bundle).unwrap();
    let from_bundles = diagnose_bundles(Some(r), &bundles_b, &range_opts).unwrap();
    assert_eq!(from_bundles, d_b);
}

/// Acceptance 4: Strictly read-only (zero DB writes, unchanged export/events/mtime),
/// all diagnostics have `auto_confirmed: false` and `status: "proposed"`, and shallow clones
/// enforce `shallow: true`, `repo_id: None`, `confirmable: false`.
#[test]
fn read_only_invariants_and_shallow_clone_non_confirmable() {
    let repo = Repo::new("readonly-and-shallow");
    let base_dir = repo.base.to_string_lossy().into_owned();
    let (mut store, db) = repo.store();
    let r = &repo.root;
    scan::scan(&mut store, r).unwrap();

    store.add_note(Some(r), &note("src/a.mjs#alpha", "alpha active", "rule", "present")).unwrap();
    store.add_note(Some(r), &note("src/a.mjs#alpha", "alpha obsolete", "rule", "past")).unwrap();

    let before_export = export_notes(&store).unwrap();
    let before_events = event_count(&store);
    let before_mtime = std::fs::metadata(&db).unwrap().modified().unwrap();

    // Mutate alpha without rescanning store and commit without test -> triggers all 3 kinds.
    let base = repo.head();
    repo.write(
        "src/a.mjs",
        "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 99 }\nexport const BETA = 1\nfunction helper() { return 0 }\n",
    );
    repo.commit("feat: change alpha without test");

    let opts = DiagnosticOptions {
        bundle: BundleQueryOptions { from_rev: Some(base), ..BundleQueryOptions::default() },
        ..DiagnosticOptions::default()
    };
    let diag = diagnose_target(r, Some(&store), "src/a.mjs#alpha", &opts).unwrap();

    assert!(!diag.stale.is_empty(), "expected stale diagnostics");
    assert!(!diag.contradictions.is_empty(), "expected contradiction diagnostics");
    assert!(!diag.missing.is_empty(), "expected missing diagnostics");
    assert!(!diag.auto_confirmed);
    assert!(diag.confirmable);
    assert!(diag.read_only);
    for item in diag.all() {
        assert!(!item.auto_confirmed);
        assert_eq!(item.status, "proposed");
        assert!(item.confirmable);
        assert!(item.read_only);
    }

    // JSON view reflects all invariants cleanly.
    let j = diag.to_json();
    assert_eq!(j["auto_confirmed"], false);
    assert_eq!(j["confirmable"], true);
    assert_eq!(j["read_only"], true);
    assert_eq!(j["counts"]["total"], diag.total_count());

    // Zero DB mutations.
    assert_eq!(export_notes(&store).unwrap().as_bytes(), before_export.as_bytes());
    assert_eq!(event_count(&store), before_events);
    assert_eq!(std::fs::metadata(&db).unwrap().modified().unwrap(), before_mtime);
    assert_eq!(store.counts(), (2, 0));

    // Shallow clone (--depth 1): shallow=true, repo_id=None, confirmable=false, auto_confirmed=false.
    git(&base_dir, &["clone", "-q", "--depth", "1", &format!("file://{}", repo.root), "shallow"]);
    let shallow_root = std::fs::canonicalize(format!("{base_dir}/shallow")).unwrap().to_string_lossy().into_owned();

    // Local commit on shallow clone without test -> triggers missing verification + missing symbol notes.
    std::fs::write(
        format!("{shallow_root}/src/b.mjs"),
        "export function bee() { return 42 }\n",
    )
    .unwrap();
    git(&shallow_root, &["add", "-A"]);
    git(&shallow_root, &["commit", "-q", "-m", "shallow local change"]);

    let shallow_opts = DiagnosticOptions {
        bundle: BundleQueryOptions { from_rev: Some("HEAD^".into()), ..BundleQueryOptions::default() },
        ..DiagnosticOptions::default()
    };
    let diag_no_store = diagnose_target(&shallow_root, None, "src/b.mjs", &shallow_opts).unwrap();
    assert!(diag_no_store.shallow);
    assert_eq!(diag_no_store.repo_id, None);
    assert!(!diag_no_store.confirmable);
    assert!(!diag_no_store.auto_confirmed);
    assert!(diag_no_store.read_only);
    assert!(!diag_no_store.missing.is_empty());
    for item in diag_no_store.all() {
        assert!(!item.confirmable);
        assert!(!item.auto_confirmed);
        assert_eq!(item.status, "proposed");
        assert!(item.read_only);
    }
    assert!(
        !std::path::Path::new(&format!("{shallow_root}/.git/code-map")).exists(),
        "diagnose_target without store must never create .git/code-map"
    );

    // Shallow clone WITH a pre-populated store + drifted conflicting notes -> DB still untouched.
    let shallow_info = scan::repo_info(&shallow_root).unwrap();
    let shallow_db = scan::db_path(&shallow_info);
    let mut shallow_store = Store::open(&shallow_db).unwrap();
    scan::scan(&mut shallow_store, &shallow_root).unwrap();
    shallow_store
        .add_note(Some(&shallow_info.root), &note("src/b.mjs#bee", "bee active", "rule", "present"))
        .unwrap();
    shallow_store
        .add_note(Some(&shallow_info.root), &note("src/b.mjs#bee", "bee retired", "rule", "past"))
        .unwrap();

    let s_before_export = export_notes(&shallow_store).unwrap();
    let s_before_events = event_count(&shallow_store);
    let s_before_mtime = std::fs::metadata(&shallow_db).unwrap().modified().unwrap();

    std::fs::write(
        format!("{shallow_root}/src/b.mjs"),
        "export function bee() { return 777 }\n",
    )
    .unwrap();

    let diag_shallow_store = diagnose_target(&shallow_root, Some(&shallow_store), "src/b.mjs#bee", &shallow_opts).unwrap();
    assert!(diag_shallow_store.shallow);
    assert_eq!(diag_shallow_store.repo_id, None);
    assert!(!diag_shallow_store.confirmable);
    assert!(!diag_shallow_store.auto_confirmed);
    assert!(!diag_shallow_store.stale.is_empty());
    assert!(!diag_shallow_store.contradictions.is_empty());
    assert!(!diag_shallow_store.missing.is_empty());
    for item in diag_shallow_store.all() {
        assert!(!item.confirmable);
        assert!(!item.auto_confirmed);
        assert_eq!(item.status, "proposed");
        assert!(item.read_only);
    }
    assert_eq!(export_notes(&shallow_store).unwrap().as_bytes(), s_before_export.as_bytes());
    assert_eq!(event_count(&shallow_store), s_before_events);
    assert_eq!(std::fs::metadata(&shallow_db).unwrap().modified().unwrap(), s_before_mtime);
}
