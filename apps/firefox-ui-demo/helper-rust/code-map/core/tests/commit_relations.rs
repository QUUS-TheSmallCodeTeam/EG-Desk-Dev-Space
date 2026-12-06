//! Regression tests for on-query `implemented_in` and `verified_by` commit/merge relation
//! computation (C1 first slice): implementation commits, test/verification commits and merges,
//! unrelated commits (0 results), shallow clone and non-confirmation rules, and `export_notes`
//! byte-level identity.

use code_map_core::export::export_notes;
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
        let base = std::env::temp_dir().join(format!("code-map-c1-test-{tag}-{}-{nanos}", std::process::id()));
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

#[test]
fn implementation_commit_computes_implemented_in_without_auto_confirm() {
    let repo = Repo::new("impl");
    let base = repo.head();
    let expected_repo_id = scan::repo_id(&repo.root).unwrap().id;
    repo.write("src/a.mjs", "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 1 }\nexport const BETA = 1\n");
    let c_impl = repo.commit("feat: update alpha return value");

    // Uncommitted edit must be ignored by on-query commit lookup.
    repo.write("src/a.test.mjs", "// uncommitted test edit\n");

    let q_file = scan::commit_relations(&repo.root, Some(&base), "HEAD", "src/a.mjs", None).unwrap();
    assert_eq!(q_file.target, "src/a.mjs");
    assert_eq!(q_file.repo_id, expected_repo_id);
    assert!(!q_file.shallow);
    assert!(!q_file.auto_confirmed);
    assert!(q_file.confirmable);
    assert_eq!(q_file.commits_scanned, 1);
    assert_eq!(q_file.relations.len(), 1);
    let rel = &q_file.relations[0];
    assert_eq!(rel.source, "src/a.mjs");
    assert_eq!(rel.commit, c_impl);
    assert_eq!(rel.relation, CommitRelationKind::ImplementedIn);
    assert_eq!(rel.relation.as_str(), "implemented_in");
    assert_eq!(rel.evidence_path, "src/a.mjs");
    assert!(!rel.is_merge);
    assert!(!rel.auto_confirmed);
    assert_eq!(rel.status, "proposed");
    assert!(rel.confirmable);

    // Symbol-level query matches alpha (whose body changed) and ignores BETA (unchanged).
    let q_alpha = scan::commit_relations(&repo.root, Some(&base), "HEAD", "src/a.mjs#alpha", None).unwrap();
    assert_eq!(q_alpha.relations.len(), 1);
    assert_eq!(q_alpha.relations[0].relation, CommitRelationKind::ImplementedIn);
    assert_eq!(q_alpha.relations[0].evidence_path, "src/a.mjs#alpha");
    assert!(!q_alpha.relations[0].auto_confirmed);

    let q_beta = scan::commit_relations(&repo.root, Some(&base), "HEAD", "src/a.mjs#BETA", None).unwrap();
    assert!(q_beta.relations.is_empty(), "unchanged symbol in modified file must produce 0 relations");

    // Read-only guarantee: no map folder was created in .git.
    assert!(!std::path::Path::new(&format!("{}/.git/code-map", repo.root)).exists());
}

#[test]
fn test_commit_and_verification_merge_compute_verified_by() {
    let repo = Repo::new("verify-merge");
    let base = repo.head();

    // Branch adds implementation commit + test commit + verification script commit, then merges with --no-ff.
    git(&repo.root, &["checkout", "-q", "-b", "feat-alpha"]);
    repo.write("src/a.mjs", "import { bee } from './b.mjs'\nexport function alpha() { return bee() * 2 }\nexport const BETA = 1\n");
    let c_impl = repo.commit("feat: double alpha");

    repo.write("src/a.test.mjs", "import { alpha } from './a.mjs'\nexport function testAlpha() { return alpha() === 4 }\n");
    let c_test = repo.commit("test: verify doubled alpha");

    repo.write("scripts/verify-alpha.mjs", "import { alpha } from '../src/a.mjs'\nif (alpha() !== 4) throw new Error('bad')\n");
    let c_script = repo.commit("chore: add verification script for alpha");

    git(&repo.root, &["checkout", "-q", "main"]);
    git(&repo.root, &["merge", "-q", "--no-ff", "-m", "merge feat-alpha with verification", "feat-alpha"]);
    let c_merge = repo.head();

    // Query full range base..HEAD for src/a.mjs
    let q = scan::commit_relations(&repo.root, Some(&base), "HEAD", "src/a.mjs", None).unwrap();
    assert!(!q.auto_confirmed);
    assert_eq!(q.commits_scanned, 4);

    let pairs: Vec<(String, CommitRelationKind, String, bool)> = q
        .relations
        .iter()
        .map(|r| {
            assert!(!r.auto_confirmed);
            assert_eq!(r.status, "proposed");
            assert!(r.confirmable);
            (r.commit.clone(), r.relation, r.evidence_path.clone(), r.is_merge)
        })
        .collect();

    assert!(pairs.contains(&(c_impl.clone(), CommitRelationKind::ImplementedIn, "src/a.mjs".into(), false)));
    assert!(pairs.contains(&(c_test.clone(), CommitRelationKind::VerifiedBy, "src/a.test.mjs".into(), false)));
    assert!(pairs.contains(&(c_script.clone(), CommitRelationKind::VerifiedBy, "scripts/verify-alpha.mjs".into(), false)));
    assert!(pairs.contains(&(c_merge.clone(), CommitRelationKind::ImplementedIn, "src/a.mjs".into(), true)));
    assert!(pairs.contains(&(c_merge.clone(), CommitRelationKind::VerifiedBy, "src/a.test.mjs".into(), true)));
    assert!(pairs.contains(&(c_merge.clone(), CommitRelationKind::VerifiedBy, "scripts/verify-alpha.mjs".into(), true)));
    assert_eq!(pairs.len(), 6);

    // Verification-only branch merge: only test file changes in merge diff against first parent.
    let before_verify_merge = repo.head();
    git(&repo.root, &["checkout", "-q", "-b", "verify-only"]);
    repo.write("src/a.test.mjs", "import { alpha } from './a.mjs'\nexport function testAlpha() { return alpha() === 4 && typeof alpha === 'function' }\n");
    let c_verify_only = repo.commit("test: strengthen alpha assertion");
    git(&repo.root, &["checkout", "-q", "main"]);
    git(&repo.root, &["merge", "-q", "--no-ff", "-m", "merge verify-only", "verify-only"]);
    let m_verify_only = repo.head();

    let q_verify = scan::commit_relations(&repo.root, Some(&before_verify_merge), "HEAD", "src/a.mjs#alpha", None).unwrap();
    assert_eq!(q_verify.commits_scanned, 2);
    assert_eq!(q_verify.relations.len(), 2);
    assert!(q_verify.relations.iter().all(|r| r.relation == CommitRelationKind::VerifiedBy && !r.auto_confirmed && r.status == "proposed"));
    assert!(q_verify.relations.iter().any(|r| r.commit == m_verify_only && r.is_merge && r.evidence_path == "src/a.test.mjs"));
    assert!(q_verify.relations.iter().any(|r| r.commit == c_verify_only && !r.is_merge && r.evidence_path == "src/a.test.mjs"));
}

#[test]
fn unrelated_commits_and_merges_produce_zero_relations() {
    let repo = Repo::new("unrelated");
    let base = repo.head();

    repo.write("README.md", "# demo\nmentions src/a.mjs in docs only\n");
    repo.commit("docs: update readme");

    repo.write("pkg/mod.py", "def run():\n    return 2\n");
    repo.write("pkg/test_mod.py", "from pkg.mod import run\n\ndef test_run():\n    assert run() == 2\n");
    repo.commit("feat: update python module and its test");

    git(&repo.root, &["checkout", "-q", "-b", "unrelated-branch"]);
    repo.write("src/b.mjs", "export function bee() { return 3 }\n");
    repo.commit("refactor: update b.mjs");
    git(&repo.root, &["checkout", "-q", "main"]);
    git(&repo.root, &["merge", "-q", "--no-ff", "-m", "merge unrelated branch", "unrelated-branch"]);

    let q = scan::commit_relations(&repo.root, Some(&base), "HEAD", "src/a.mjs", None).unwrap();
    assert_eq!(q.commits_scanned, 4);
    assert!(!q.auto_confirmed);
    assert!(q.relations.is_empty(), "unrelated commits and merges must yield 0 relations: {:?}", q.relations);

    // Deleting a test file must not count as verified_by.
    let before_del = repo.head();
    git(&repo.root, &["rm", "-q", "src/a.test.mjs"]);
    repo.commit("chore: remove test file");
    let q_del = scan::commit_relations(&repo.root, Some(&before_del), "HEAD", "src/a.mjs", None).unwrap();
    assert!(q_del.relations.is_empty(), "deleting a test file must not emit verified_by");
}

#[test]
fn shallow_clone_forbids_confirmation_and_does_not_fabricate_boundary_diffs() {
    let repo = Repo::new("shallow");
    let base_dir = repo.base.to_string_lossy().into_owned();

    repo.write("src/a.mjs", "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 10 }\nexport const BETA = 1\n");
    repo.commit("feat: second commit");

    // Clone with --depth 1: HEAD is a shallow boundary whose parent is missing locally.
    git(&base_dir, &["clone", "-q", "--depth", "1", &format!("file://{}", repo.root), "shallow"]);
    let shallow_root = format!("{base_dir}/shallow");

    let q_boundary = scan::commit_relations(&shallow_root, None, "HEAD", "src/a.mjs", None).unwrap();
    assert!(q_boundary.shallow);
    assert_eq!(q_boundary.repo_id, None);
    assert!(!q_boundary.auto_confirmed);
    assert!(!q_boundary.confirmable, "shallow clone must forbid confirmation");
    assert!(
        q_boundary.relations.is_empty(),
        "shallow boundary commit without local parent must not be fabricated as root addition"
    );

    // Local commit on top of the shallow clone has a real local parent, so it computes proposed relations,
    // while still reporting shallow=true, repo_id=None, auto_confirmed=false, confirmable=false.
    std::fs::write(
        format!("{shallow_root}/src/a.mjs"),
        "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 20 }\nexport const BETA = 1\n",
    )
    .unwrap();
    std::fs::write(
        format!("{shallow_root}/src/a.test.mjs"),
        "import { alpha } from './a.mjs'\nexport function testAlpha() { return alpha() === 22 }\n",
    )
    .unwrap();
    git(&shallow_root, &["add", "-A"]);
    git(&shallow_root, &["commit", "-q", "-m", "local impl and test on shallow clone"]);
    let local_head = git(&shallow_root, &["rev-parse", "HEAD"]).trim().to_string();

    let q_local = scan::commit_relations(&shallow_root, Some("HEAD^"), "HEAD", "src/a.mjs", None).unwrap();
    assert!(q_local.shallow);
    assert_eq!(q_local.repo_id, None);
    assert!(!q_local.auto_confirmed);
    assert!(!q_local.confirmable);
    assert_eq!(q_local.relations.len(), 2);
    for r in &q_local.relations {
        assert_eq!(r.commit, local_head);
        assert!(!r.auto_confirmed);
        assert_eq!(r.status, "proposed");
        assert!(!r.confirmable, "every relation in a shallow clone must be non-confirmable");
    }
    assert!(q_local.relations.iter().any(|r| r.relation == CommitRelationKind::ImplementedIn && r.evidence_path == "src/a.mjs"));
    assert!(q_local.relations.iter().any(|r| r.relation == CommitRelationKind::VerifiedBy && r.evidence_path == "src/a.test.mjs"));
}

#[test]
fn on_query_commit_relations_preserves_export_notes_bytes_and_writes_nothing() {
    let repo = Repo::new("export-identity");
    let (mut store, db) = repo.store();
    let r = &repo.root;
    scan::scan(&mut store, r).unwrap();
    let path = "src/a.mjs#alpha";
    let hash = store.anchor_of(r, path).unwrap();
    store
        .upsert_note(&serde_json::json!({
            "id": "n-000000000002",
            "path": path,
            "anchor_blob": hash,
            "text": "keep alpha deterministic",
            "kind": "decision",
            "time_state": "present",
            "author": "person",
            "created_at": 10,
            "updated_at": 20,
        }))
        .unwrap();

    let before_export = export_notes(&store).unwrap();
    let expected_golden = format!(
        "{{\"code_map_notes\":1}}\n\
         {{\"anchor_blob\":\"{hash}\",\"author\":\"person\",\"created_at\":10,\"id\":\"n-000000000002\",\
         \"kind\":\"decision\",\"path\":\"src/a.mjs#alpha\",\"replaced_by\":null,\"source\":null,\"stale\":0,\
         \"text\":\"keep alpha deterministic\",\"time_state\":\"present\",\"updated_at\":20}}\n"
    );
    assert_eq!(before_export.as_bytes(), expected_golden.as_bytes());
    let before_db_meta = std::fs::metadata(&db).unwrap().modified().unwrap();

    let base = repo.head();
    repo.write("src/a.mjs", "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 5 }\nexport const BETA = 1\n");
    repo.commit("feat: bump alpha");
    repo.write("src/a.test.mjs", "import { alpha } from './a.mjs'\nexport function testAlpha() { return alpha() === 7 }\n");
    repo.commit("test: verify alpha bump");

    let q = scan::commit_relations(r, Some(&base), "HEAD", path, None).unwrap();
    assert_eq!(q.relations.len(), 2);
    assert!(q.relations.iter().any(|rel| rel.relation == CommitRelationKind::ImplementedIn));
    assert!(q.relations.iter().any(|rel| rel.relation == CommitRelationKind::VerifiedBy));
    assert!(!q.auto_confirmed);

    // map.sqlite and export_notes are untouched byte-for-byte.
    assert_eq!(export_notes(&store).unwrap().as_bytes(), before_export.as_bytes());
    assert_eq!(std::fs::metadata(&db).unwrap().modified().unwrap(), before_db_meta);
    assert_eq!(store.counts(), (1, 0));
    assert_eq!(git(r, &["status", "--porcelain"]), "");
}

#[test]
fn folder_python_limits_and_input_validation() {
    let repo = Repo::new("folder-py");
    let base = repo.head();

    repo.write("pkg/mod.py", "def run():\n    return 9\n");
    let c_py_impl = repo.commit("feat: update pkg/mod.py");
    repo.write("pkg/test_mod.py", "from pkg.mod import run\n\ndef test_run():\n    assert run() == 9\n");
    let c_py_test = repo.commit("test: verify pkg/mod.py");

    // Folder query for "pkg" captures both implemented_in and verified_by; "src" sees 0.
    let q_pkg = scan::commit_relations(&repo.root, Some(&base), "HEAD", "pkg/", None).unwrap();
    assert_eq!(q_pkg.target, "pkg");
    assert!(!q_pkg.auto_confirmed);
    assert_eq!(q_pkg.relations.len(), 2);
    assert!(q_pkg.relations.iter().any(|r| r.commit == c_py_impl && r.relation == CommitRelationKind::ImplementedIn && r.evidence_path == "pkg/mod.py"));
    assert!(q_pkg.relations.iter().any(|r| r.commit == c_py_test && r.relation == CommitRelationKind::VerifiedBy && r.evidence_path == "pkg/test_mod.py"));

    let q_src = scan::commit_relations(&repo.root, Some(&base), "HEAD", "src", None).unwrap();
    assert!(q_src.relations.is_empty());

    // Limit and empty range bounds.
    let q_zero = scan::commit_relations(&repo.root, Some(&base), "HEAD", "pkg", Some(0)).unwrap();
    assert_eq!((q_zero.commits_scanned, q_zero.relations.len()), (0, 0));
    let q_one = scan::commit_relations(&repo.root, Some(&base), "HEAD", "pkg", Some(1)).unwrap();
    assert_eq!((q_one.commits_scanned, q_one.relations.len()), (1, 1));
    assert_eq!(q_one.relations[0].commit, c_py_test);
    let q_empty = scan::commit_relations(&repo.root, Some("HEAD"), "HEAD", "pkg", None).unwrap();
    assert_eq!((q_empty.commits_scanned, q_empty.relations.len()), (0, 0));

    // Invalid paths and flag-like revisions are rejected safely.
    assert!(scan::commit_relations(&repo.root, Some(&base), "HEAD", "../outside", None).is_err());
    assert!(scan::commit_relations(&repo.root, Some(&base), "HEAD", "#alpha", None).is_err());
    assert!(scan::commit_relations(&repo.root, None, "--all", "pkg", None).is_err());
}

#[test]
fn shallow_depth_two_evaluates_real_tip_without_fabricating_boundary() {
    let repo = Repo::new("shallow-d2");
    let base_dir = repo.base.to_string_lossy().into_owned();

    repo.write("src/a.mjs", "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 1 }\nexport const BETA = 1\n");
    repo.commit("feat: impl alpha");
    repo.write("src/a.test.mjs", "import { alpha } from './a.mjs'\nexport function testAlpha() { return alpha() === 3 }\n");
    let c_tip = repo.commit("test: verify alpha");

    git(&base_dir, &["clone", "-q", "--depth", "2", &format!("file://{}", repo.root), "shallow2"]);
    let shallow2 = format!("{base_dir}/shallow2");

    // In a depth-2 clone, tip has its real parent locally (so verified_by is computed),
    // while HEAD^ is a shallow boundary (so it is NOT fabricated as a root commit adding all files).
    let q = scan::commit_relations(&shallow2, None, "HEAD", "src/a.mjs", None).unwrap();
    assert!(q.shallow);
    assert_eq!(q.repo_id, None);
    assert!(!q.auto_confirmed);
    assert!(!q.confirmable);
    assert_eq!(q.commits_scanned, 2);
    assert_eq!(q.relations.len(), 1);
    assert_eq!(q.relations[0].commit, c_tip);
    assert_eq!(q.relations[0].relation, CommitRelationKind::VerifiedBy);
    assert!(!q.relations[0].auto_confirmed);
    assert!(!q.relations[0].confirmable);
}
