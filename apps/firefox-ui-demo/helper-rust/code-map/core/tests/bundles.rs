//! Regression tests for C2 first slice: read-only dual-bundle query separating
//! `technical_bundle` (code scan symbols, imports, references, tests, C1 commit_relations)
//! from `memory_bundle` (existing code notes with stale/fingerprint status and unconfirmed
//! candidate summaries).

use code_map_core::bundles::{
    query_bundles, BundleQueryOptions, FingerprintStatus, MemoryCandidateReason, NoteScope, ReferenceKind, TargetKind,
};
use code_map_core::export::export_notes;
use code_map_core::notes::NewNote;
use code_map_core::scan::{self, CommitRelationKind};
use code_map_core::store::Store;
use std::process::Command;

const BASE_FILES: [(&str, &str); 6] = [
    ("src/a.mjs", "import { bee } from './b.mjs'\nexport function alpha() { return bee() }\nexport const BETA = 1\n"),
    ("src/b.mjs", "export function bee() { return 2 }\n"),
    ("src/a.test.mjs", "import { alpha } from './a.mjs'\nexport function testAlpha() { return alpha() === 2 }\n"),
    ("pkg/mod.py", "def run():\n    return 1\n"),
    ("pkg/test_mod.py", "from pkg.mod import run\n\ndef test_run():\n    assert run() == 1\n"),
    ("README.md", "# demo\n"),
];

struct Repo {
    base: std::path::PathBuf,
    root: String,
}

fn git(cwd: &str, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .env("GIT_AUTHOR_NAME", "tester")
        .env("GIT_AUTHOR_EMAIL", "tester@example.invalid")
        .env("GIT_COMMITTER_NAME", "tester")
        .env("GIT_COMMITTER_EMAIL", "tester@example.invalid")
        .output()
        .expect("git runs");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).into_owned()
}

impl Repo {
    fn new(tag: &str) -> Repo {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("code-map-c2-test-{tag}-{}-{nanos}", std::process::id()));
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

    fn head(&self) -> String {
        git(&self.root, &["rev-parse", "HEAD"]).trim().to_string()
    }

    fn commit(&self, msg: &str) -> String {
        git(&self.root, &["add", "-A"]);
        git(&self.root, &["commit", "-q", "-m", msg]);
        self.head()
    }

    fn store(&self) -> (Store, String) {
        assert!(std::env::var("CODE_MAP_DB").map(|v| v.is_empty()).unwrap_or(true), "unset CODE_MAP_DB to run these tests");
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

#[test]
fn separates_technical_and_memory_bundles_and_returns_empty_memory_when_no_notes() {
    let repo = Repo::new("separate-empty-mem");
    let expected_repo_id = scan::repo_id(&repo.root).unwrap().id;

    // Query without any Store: technical_bundle must be populated, memory_bundle must be empty.
    let opts = BundleQueryOptions::default();
    let res = query_bundles(&repo.root, None, "src/a.mjs", &opts).unwrap();

    assert_eq!(res.target, "src/a.mjs");
    assert_eq!(res.repo_id, expected_repo_id);
    assert_eq!(res.head.as_deref(), Some(repo.head().as_str()));
    assert!(!res.shallow);
    assert!(!res.auto_confirmed);
    assert!(res.confirmable);
    assert!(res.read_only);

    // Technical bundle has symbols, imports, importers, tested_by, references, and commit_relations.
    let tech = &res.technical_bundle;
    assert_eq!(tech.target_kind, TargetKind::File);
    assert!(tech.exists);
    assert_eq!(tech.file_path.as_deref(), Some("src/a.mjs"));
    assert_eq!(tech.symbol_name, None);
    assert_eq!(tech.lang.as_deref(), Some("js"));
    assert!(tech.blob.is_some());
    assert!(!tech.auto_confirmed);
    assert!(tech.confirmable);
    assert!(tech.read_only);
    let sym_names: Vec<&str> = tech.symbols.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(sym_names, vec!["alpha", "BETA"]);
    assert_eq!(tech.imports, vec!["src/b.mjs"]);
    assert_eq!(tech.importers, vec!["src/a.test.mjs"]);
    assert_eq!(tech.tested_by, vec!["src/a.test.mjs"]);
    assert!(tech.tests.is_empty());
    assert!(tech.references.iter().any(|r| r.path == "src/a.test.mjs" && r.kind == ReferenceKind::ImportedBy));
    assert!(tech.references.iter().any(|r| r.path == "src/a.test.mjs" && r.kind == ReferenceKind::TestedBy));
    assert!(!tech.commit_relations.is_empty());
    assert!(tech.commit_relations.iter().all(|r| !r.auto_confirmed && r.status == "proposed"));

    // Memory bundle is completely empty when no notes exist.
    let mem = &res.memory_bundle;
    assert!(mem.is_empty());
    assert!(mem.notes.is_empty());
    assert!(mem.unconfirmed_candidates.is_empty());
    assert_eq!(mem.total_notes, 0);
    assert_eq!(mem.stale_count, 0);
    assert!(!mem.auto_confirmed);
    assert!(mem.confirmable);
    assert!(mem.read_only);

    // Also verify JSON representation strictly separates technical_bundle and memory_bundle fields.
    let v = res.to_json();
    assert!(v.get("technical_bundle").unwrap().is_object());
    assert!(v.get("memory_bundle").unwrap().is_object());
    assert!(v["technical_bundle"].get("notes").is_none());
    assert!(v["technical_bundle"].get("unconfirmed_candidates").is_none());
    assert!(v["memory_bundle"].get("symbols").is_none());
    assert!(v["memory_bundle"].get("imports").is_none());
    assert!(v["memory_bundle"].get("commit_relations").is_none());
    assert_eq!(v["memory_bundle"]["notes"].as_array().unwrap().len(), 0);
    assert_eq!(v["memory_bundle"]["unconfirmed_candidates"].as_array().unwrap().len(), 0);

    // No .git/code-map directory was created on a read-only query without Store.
    assert!(!std::path::Path::new(&format!("{}/.git/code-map", repo.root)).exists());

    // Now open a store, add a note ONLY to src/a.mjs, and query src/b.mjs (which has no notes).
    let (mut store, _db) = repo.store();
    scan::scan(&mut store, &repo.root).unwrap();
    store.add_note(Some(&repo.root), &note("src/a.mjs#alpha", "alpha must stay pure", "rule", "present")).unwrap();

    let res_b = query_bundles(&repo.root, Some(&store), "src/b.mjs", &opts).unwrap();
    assert_eq!(res_b.technical_bundle.symbols.len(), 1);
    assert_eq!(res_b.technical_bundle.symbols[0].name, "bee");
    assert_eq!(res_b.technical_bundle.importers, vec!["src/a.mjs"]);
    assert!(res_b.memory_bundle.is_empty());
    assert!(res_b.memory_bundle.notes.is_empty());
    assert!(res_b.memory_bundle.unconfirmed_candidates.is_empty());
}

#[test]
fn technical_bundle_has_c1_relations_and_memory_bundle_reflects_notes_and_stale_status() {
    let repo = Repo::new("c1-and-memory-stale");
    let (mut store, db) = repo.store();
    let r = &repo.root;
    scan::scan(&mut store, r).unwrap();

    // Add three notes on src/a.mjs:
    // 1) A rule on src/a.mjs#alpha (will drift after edit)
    // 2) A decision on src/a.mjs#BETA (will remain fresh)
    // 3) A future planned note on src/a.mjs (will be tentative + file blob drifts)
    let n_alpha = store.add_note(Some(r), &note("src/a.mjs#alpha", "alpha must call bee", "rule", "present")).unwrap();
    let n_beta = store.add_note(Some(r), &note("src/a.mjs#BETA", "BETA stays 1", "decision", "present")).unwrap();
    let n_future = store.add_note(Some(r), &note("src/a.mjs", "consider caching bee result", "todo", "future")).unwrap();

    let id_alpha = n_alpha["id"].as_str().unwrap().to_string();
    let id_beta = n_beta["id"].as_str().unwrap().to_string();
    let id_future = n_future["id"].as_str().unwrap().to_string();

    // Snapshot DB state before commits + read-only query (we intentionally DO NOT rescan the store,
    // so live fingerprint drift must be detected read-only with zero DB writes).
    let before_export = export_notes(&store).unwrap();
    let before_events = event_count(&store);
    let before_db_meta = std::fs::metadata(&db).unwrap().modified().unwrap();

    let base = repo.head();
    repo.write("src/a.mjs", "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 10 }\nexport const BETA = 1\n");
    let c_impl = repo.commit("feat: add offset to alpha");
    repo.write("src/a.test.mjs", "import { alpha } from './a.mjs'\nexport function testAlpha() { return alpha() === 12 }\n");
    let c_test = repo.commit("test: verify alpha offset");

    let opts = BundleQueryOptions { from_rev: Some(base.clone()), ..BundleQueryOptions::default() };

    // 1) Symbol-level query for src/a.mjs#alpha
    let res_sym = query_bundles(r, Some(&store), "src/a.mjs#alpha", &opts).unwrap();
    assert!(!res_sym.auto_confirmed);
    assert!(res_sym.confirmable);
    assert!(res_sym.read_only);

    // Technical bundle includes C1 implemented_in + verified_by with auto_confirmed: false
    let tech = &res_sym.technical_bundle;
    assert_eq!(tech.target_kind, TargetKind::Symbol);
    assert!(tech.exists);
    assert_eq!(tech.file_path.as_deref(), Some("src/a.mjs"));
    assert_eq!(tech.symbol_name.as_deref(), Some("alpha"));
    assert_eq!(tech.line, Some(2));
    assert!(!tech.auto_confirmed);
    assert!(tech.references.iter().any(|rf| rf.path == "src/a.test.mjs" && rf.kind == ReferenceKind::SymbolReference));
    assert_eq!(tech.commit_relations.len(), 2);
    assert!(tech.commit_relations.iter().any(|rel| {
        rel.commit == c_impl && rel.relation == CommitRelationKind::ImplementedIn && !rel.auto_confirmed && rel.status == "proposed" && rel.confirmable
    }));
    assert!(tech.commit_relations.iter().any(|rel| {
        rel.commit == c_test && rel.relation == CommitRelationKind::VerifiedBy && !rel.auto_confirmed && rel.status == "proposed" && rel.confirmable
    }));

    // Memory bundle reflects alpha's live fingerprint mismatch (stale without DB mutation) + ancestor file note.
    let mem = &res_sym.memory_bundle;
    assert!(!mem.is_empty());
    assert!(!mem.auto_confirmed);
    assert!(mem.confirmable);
    assert!(mem.read_only);
    assert_eq!(mem.total_notes, 2);
    assert_eq!(mem.stale_count, 2);

    let alpha_note = mem.notes.iter().find(|n| n.id == id_alpha).expect("alpha note present");
    assert_eq!(alpha_note.scope, NoteScope::Exact);
    assert!(!alpha_note.stored_stale, "store was not rescanned, so stored_stale stays false");
    assert!(alpha_note.stale, "live fingerprint mismatch must mark note stale read-only");
    assert_eq!(alpha_note.fingerprint_status, FingerprintStatus::Mismatched);
    assert_ne!(alpha_note.anchor_blob, alpha_note.current_blob);

    let file_note = mem.notes.iter().find(|n| n.id == id_future).expect("ancestor file note present");
    assert_eq!(file_note.scope, NoteScope::Ancestor);
    assert!(file_note.stale);
    assert_eq!(file_note.fingerprint_status, FingerprintStatus::Mismatched);

    // Unconfirmed candidates contain both stale notes with auto_confirmed: false.
    assert_eq!(mem.unconfirmed_candidates.len(), 2);
    for c in &mem.unconfirmed_candidates {
        assert!(!c.auto_confirmed);
        assert_eq!(c.status, "proposed");
        assert!(c.confirmable);
        assert_eq!(c.reason, MemoryCandidateReason::StaleNote);
    }

    // 2) Symbol-level query for unchanged src/a.mjs#BETA: BETA note stays fresh (Matched), no implemented_in.
    let res_beta = query_bundles(r, Some(&store), "src/a.mjs#BETA", &opts).unwrap();
    assert!(res_beta.technical_bundle.commit_relations.is_empty());
    let beta_note = res_beta.memory_bundle.notes.iter().find(|n| n.id == id_beta).expect("beta note present");
    assert_eq!(beta_note.scope, NoteScope::Exact);
    assert!(!beta_note.stale);
    assert!(!beta_note.stored_stale);
    assert_eq!(beta_note.fingerprint_status, FingerprintStatus::Matched);
    assert_eq!(beta_note.anchor_blob, beta_note.current_blob);

    // 3) Strictly read-only: DB, export_notes, event log, and counts are untouched byte-for-byte.
    assert_eq!(export_notes(&store).unwrap().as_bytes(), before_export.as_bytes());
    assert_eq!(event_count(&store), before_events);
    assert_eq!(std::fs::metadata(&db).unwrap().modified().unwrap(), before_db_meta);
    assert_eq!(store.counts(), (3, 0));

    // 4) After explicitly refreshing the store (which persists stale = 1 in DB), query_bundles
    // also surfaces stored_stale: true and keeps tentative/todo notes as unconfirmed candidates.
    scan::refresh_file(&mut store, r, "src/a.mjs", None).unwrap();
    store.confirm_note(Some(r), &id_future).unwrap();
    let res_file = query_bundles(r, Some(&store), "src/a.mjs", &opts).unwrap();
    let refreshed_alpha = res_file.memory_bundle.notes.iter().find(|n| n.id == id_alpha).unwrap();
    assert_eq!(refreshed_alpha.scope, NoteScope::Symbol);
    assert!(refreshed_alpha.stored_stale);
    assert!(refreshed_alpha.stale);
    assert_eq!(refreshed_alpha.fingerprint_status, FingerprintStatus::Mismatched);

    let confirmed_future = res_file.memory_bundle.notes.iter().find(|n| n.id == id_future).unwrap();
    assert_eq!(confirmed_future.scope, NoteScope::Exact);
    assert!(!confirmed_future.stale);
    assert_eq!(confirmed_future.fingerprint_status, FingerprintStatus::Matched);
    // Even after re-anchoring, a `future` note still appears as a tentative unconfirmed candidate.
    assert!(res_file.memory_bundle.unconfirmed_candidates.iter().any(|c| {
        c.note_id == id_future && c.reason == MemoryCandidateReason::TentativeTimeState && !c.auto_confirmed && c.status == "proposed"
    }));
}

#[test]
fn shallow_clone_preserves_non_confirmable_and_read_only_invariants() {
    let repo = Repo::new("shallow-c2");
    let base_dir = repo.base.to_string_lossy().into_owned();

    repo.write("src/a.mjs", "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 3 }\nexport const BETA = 1\n");
    repo.commit("feat: update alpha before shallow clone");

    // Shallow clone (--depth 1)
    git(&base_dir, &["clone", "-q", "--depth", "1", &format!("file://{}", repo.root), "shallow"]);
    let shallow_root = std::fs::canonicalize(format!("{base_dir}/shallow")).unwrap().to_string_lossy().into_owned();

    // Local commit on top of shallow clone so C1 computes proposed implemented_in and verified_by.
    std::fs::write(
        format!("{shallow_root}/src/a.mjs"),
        "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 4 }\nexport const BETA = 1\n",
    )
    .unwrap();
    std::fs::write(
        format!("{shallow_root}/src/a.test.mjs"),
        "import { alpha } from './a.mjs'\nexport function testAlpha() { return alpha() === 6 }\n",
    )
    .unwrap();
    git(&shallow_root, &["add", "-A"]);
    git(&shallow_root, &["commit", "-q", "-m", "local impl and verify on shallow"]);

    // 1) Query without Store on shallow clone: must not create .git/code-map.
    let opts = BundleQueryOptions { from_rev: Some("HEAD^".into()), ..BundleQueryOptions::default() };
    let q_no_store = query_bundles(&shallow_root, None, "src/a.mjs", &opts).unwrap();
    assert!(q_no_store.shallow);
    assert_eq!(q_no_store.repo_id, None);
    assert!(!q_no_store.confirmable);
    assert!(!q_no_store.auto_confirmed);
    assert!(q_no_store.read_only);
    assert!(!q_no_store.technical_bundle.confirmable);
    assert!(!q_no_store.technical_bundle.auto_confirmed);
    assert!(q_no_store.technical_bundle.read_only);
    assert_eq!(q_no_store.technical_bundle.commit_relations.len(), 2);
    for rel in &q_no_store.technical_bundle.commit_relations {
        assert!(!rel.auto_confirmed);
        assert_eq!(rel.status, "proposed");
        assert!(!rel.confirmable);
    }
    assert!(q_no_store.memory_bundle.is_empty());
    assert!(!q_no_store.memory_bundle.confirmable);
    assert!(!q_no_store.memory_bundle.auto_confirmed);
    assert!(q_no_store.memory_bundle.read_only);
    assert!(!std::path::Path::new(&format!("{shallow_root}/.git/code-map")).exists());

    // 2) Query WITH a pre-populated Store on shallow clone (with a drifted note):
    // shallow/repo_id/confirmable invariants hold AND map.sqlite is never mutated.
    let shallow_info = scan::repo_info(&shallow_root).unwrap();
    let shallow_db = scan::db_path(&shallow_info);
    let mut shallow_store = Store::open(&shallow_db).unwrap();
    scan::scan(&mut shallow_store, &shallow_root).unwrap();
    let added = shallow_store
        .add_note(Some(&shallow_info.root), &note("src/a.mjs#alpha", "shallow note", "warning", "present"))
        .unwrap();
    assert!(added["anchor_blob"].is_string(), "note should capture symbol anchor fingerprint");

    let before_export = export_notes(&shallow_store).unwrap();
    let before_events = event_count(&shallow_store);
    let before_mtime = std::fs::metadata(&shallow_db).unwrap().modified().unwrap();

    // Edit alpha in working tree without rescanning store.
    std::fs::write(
        format!("{shallow_root}/src/a.mjs"),
        "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 99 }\nexport const BETA = 1\n",
    )
    .unwrap();

    let q_with_store = query_bundles(&shallow_root, Some(&shallow_store), "src/a.mjs#alpha", &opts).unwrap();
    assert!(q_with_store.shallow);
    assert_eq!(q_with_store.repo_id, None);
    assert!(!q_with_store.confirmable);
    assert!(!q_with_store.auto_confirmed);
    assert!(q_with_store.read_only);
    assert_eq!(q_with_store.memory_bundle.notes.len(), 1);
    assert!(q_with_store.memory_bundle.notes[0].stale);
    assert_eq!(q_with_store.memory_bundle.notes[0].fingerprint_status, FingerprintStatus::Mismatched);
    assert_eq!(q_with_store.memory_bundle.unconfirmed_candidates.len(), 1);
    assert!(!q_with_store.memory_bundle.unconfirmed_candidates[0].confirmable);
    assert!(!q_with_store.memory_bundle.unconfirmed_candidates[0].auto_confirmed);

    // Zero writes to map.sqlite.
    assert_eq!(export_notes(&shallow_store).unwrap().as_bytes(), before_export.as_bytes());
    assert_eq!(event_count(&shallow_store), before_events);
    assert_eq!(std::fs::metadata(&shallow_db).unwrap().modified().unwrap(), before_mtime);
    assert_eq!(shallow_store.counts(), (1, 0));
}

#[test]
fn handles_folder_missing_symbol_and_input_validation() {
    let repo = Repo::new("folder-and-missing");
    let (mut store, _db) = repo.store();
    let r = &repo.root;
    scan::scan(&mut store, r).unwrap();
    store.add_note(Some(r), &note("src/a.mjs#alpha", "will go missing", "rule", "present")).unwrap();
    store.add_note(Some(r), &note("pkg", "python package note", "note", "present")).unwrap();

    // Remove alpha from working tree without rescanning store -> MissingTarget detected read-only.
    repo.write("src/a.mjs", "import { bee } from './b.mjs'\nexport const BETA = 1\n");
    let opts = BundleQueryOptions::default();
    let missing = query_bundles(r, Some(&store), "src/a.mjs#alpha", &opts).unwrap();
    assert_eq!(missing.technical_bundle.target_kind, TargetKind::Missing);
    assert!(!missing.technical_bundle.exists);
    assert_eq!(missing.memory_bundle.notes.len(), 1);
    assert!(missing.memory_bundle.notes[0].stale);
    assert_eq!(missing.memory_bundle.notes[0].fingerprint_status, FingerprintStatus::MissingTarget);
    assert_eq!(missing.memory_bundle.unconfirmed_candidates.len(), 1);
    assert_eq!(missing.memory_bundle.unconfirmed_candidates[0].reason, MemoryCandidateReason::MissingTargetNote);

    // Folder query returns children + folder note (Unanchored, not stale).
    let folder = query_bundles(r, Some(&store), "pkg/", &opts).unwrap();
    assert_eq!(folder.target, "pkg");
    assert_eq!(folder.technical_bundle.target_kind, TargetKind::Folder);
    assert!(folder.technical_bundle.exists);
    assert!(folder.technical_bundle.children.iter().any(|c| c.path == "pkg/mod.py" && c.kind == "file"));
    assert_eq!(folder.memory_bundle.notes.len(), 1);
    assert_eq!(folder.memory_bundle.notes[0].fingerprint_status, FingerprintStatus::Unanchored);
    assert!(!folder.memory_bundle.notes[0].stale);
    assert!(folder.memory_bundle.unconfirmed_candidates.is_empty());

    // Invalid paths and flag-like revisions are rejected safely.
    assert!(query_bundles(r, Some(&store), "../escape", &opts).is_err());
    assert!(query_bundles(r, Some(&store), "#alpha", &opts).is_err());
    let bad_rev = BundleQueryOptions { to_rev: "--all".into(), ..BundleQueryOptions::default() };
    assert!(query_bundles(r, Some(&store), "src/a.mjs", &bad_rev).is_err());
}
