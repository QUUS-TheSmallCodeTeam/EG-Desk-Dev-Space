//! Regression tests for C0 next slice (O-20):
//! 1. Precise symbol, line-range, and blob anchor representation and matching
//! 2. Cache hit & deterministic results on repeated same-commit queries (in-memory & persistent SQLite)
//! 3. Invalidation & refresh when commits change (moving refs, explicit invalidation, corrupt cache recovery)
//! 4. No auto-confirmation and no shallow-clone confirmation
//! 5. Existing export byte identity preserved

use code_map_core::anchor::{AnchorKind, AnchorSelector, AnchorStatus, AnchorTarget};
use code_map_core::commit_cache::CommitCache;
use code_map_core::export::export_notes;
use code_map_core::scan;
use code_map_core::store::Store;
use code_map_core::symbols::span_hash;
use std::path::PathBuf;
use std::process::Command;

const FILES: [(&str, &str); 6] = [
    (
        "src/a.mjs",
        "import { bee } from './b.mjs'\nexport function alpha() { return bee() }\nexport const BETA = 1\nclass Gamma {\n  run() {\n    return 1\n  }\n}\n",
    ),
    ("src/b.mjs", "export default function bee() { return 2 }\n"),
    ("src/data.json", "{\n  \"x\": 1,\n  \"y\": 2\n}\n"),
    (
        "pkg/store.py",
        "class Store:\n    def add_note(self, text):\n        return text.strip()\n\n    def get_note(self, i):\n        return i\n",
    ),
    ("README.md", "# demo\nline two\nline three\nline four\n"),
    ("src/plain.txt", "first\nsecond\nthird\n"),
];

struct Repo {
    base: PathBuf,
    root: String,
    cache_dir: PathBuf,
}

fn git(cwd: &str, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@example.invalid")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@example.invalid")
        .output()
        .expect("git runs");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).into_owned()
}

impl Repo {
    fn new(tag: &str) -> Repo {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!("code-map-o20-{tag}-{}-{nanos}-{n}", std::process::id()));
        let root_path = base.join("repo");
        let cache_dir = base.join("commit-cache");
        std::fs::create_dir_all(&root_path).unwrap();
        let root = std::fs::canonicalize(&root_path).unwrap().to_string_lossy().into_owned();
        git(&root, &["init", "-q", "-b", "main"]);
        let repo = Repo { base, root, cache_dir };
        for (path, text) in FILES {
            repo.write(path, text);
        }
        std::fs::write(format!("{}/img.bin", repo.root), b"\x00\x01binary\x02").unwrap();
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

    fn blob_oid(&self, rev: &str, path: &str) -> String {
        git(&self.root, &["rev-parse", &format!("{rev}:{path}")]).trim().to_string()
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
fn symbol_line_and_blob_anchors_match_exact_git_objects_and_spans() {
    let repo = Repo::new("anchors");
    let r = &repo.root;
    let c1 = repo.head();
    let expected_repo_id = scan::repo_id(r).unwrap().id.unwrap();

    // Uncommitted working-tree edits must never leak into committed anchor resolution.
    repo.write("src/a.mjs", "// dirty working copy edit\n");
    repo.write("README.md", "dirty\n");

    let mut cache = CommitCache::in_memory();

    // 1) Symbol anchor (top-level function + class method)
    let alpha_sel = AnchorSelector::parse("src/a.mjs#alpha").unwrap();
    let alpha_res = cache.resolve_anchor(r, "HEAD", &alpha_sel).unwrap();
    assert!(!alpha_res.auto_confirmed);
    assert!(alpha_res.confirmable);
    assert_eq!(alpha_res.commit, c1);
    let alpha = alpha_res.anchor.expect("alpha anchor resolved");
    assert_eq!(alpha.kind(), AnchorKind::Symbol);
    assert_eq!(alpha.repo_id.as_deref(), Some(expected_repo_id.as_str()));
    assert!(!alpha.shallow);
    assert_eq!(alpha.commit, c1);
    assert_eq!(alpha.path, "src/a.mjs");
    assert_eq!(alpha.blob, repo.blob_oid("HEAD", "src/a.mjs"));
    assert_eq!(alpha.symbol_name(), Some("alpha"));
    assert_eq!(alpha.line_range(), Some((2, 2)));
    assert_eq!(
        alpha.fingerprint(),
        span_hash(&["export function alpha() { return bee() }"], 0, 0, &[])
    );
    assert_eq!(alpha.canonical_uri(), format!("{expected_repo_id}@{c1}:src/a.mjs#alpha"));
    assert!(alpha.confirmation_eligibility().is_ok());

    let method_sel = AnchorSelector::parse("pkg/store.py#Store.add_note").unwrap();
    let method = cache.resolve_anchor(r, "HEAD", &method_sel).unwrap().anchor.expect("method anchor");
    assert_eq!(method.line_range(), Some((2, 3)));
    assert_eq!(
        method.target,
        AnchorTarget::Symbol {
            name: "Store.add_note".into(),
            parent: Some("Store".into()),
            start_line: 2,
            end_line: 3,
            symbol_hash: span_hash(&["    def add_note(self, text):", "        return text.strip()"], 0, 1, &[]),
        }
    );

    // 2) Line-range anchor (non-symbol file + single line)
    let lines_sel = AnchorSelector::parse("README.md#L2-L4").unwrap();
    let lines_anchor = cache.resolve_anchor(r, "HEAD", &lines_sel).unwrap().anchor.expect("line anchor");
    assert_eq!(lines_anchor.kind(), AnchorKind::Lines);
    assert_eq!(lines_anchor.blob, repo.blob_oid("HEAD", "README.md"));
    assert_eq!(lines_anchor.line_range(), Some((2, 4)));
    assert_eq!(
        lines_anchor.fingerprint(),
        span_hash(&["line two", "line three", "line four"], 0, 2, &[])
    );
    assert_eq!(lines_anchor.canonical_uri(), format!("{expected_repo_id}@{c1}:README.md#L2-L4"));

    let single_line_sel = AnchorSelector::parse("src/plain.txt#L2").unwrap();
    let single_line = cache.resolve_anchor(r, "HEAD", &single_line_sel).unwrap().anchor.expect("single line");
    assert_eq!(single_line.line_range(), Some((2, 2)));
    assert_eq!(single_line.fingerprint(), span_hash(&["second"], 0, 0, &[]));

    // Out-of-bounds line range and binary file line range return None
    let oob = AnchorSelector::lines("README.md", 2, 99).unwrap();
    assert!(cache.resolve_anchor(r, "HEAD", &oob).unwrap().anchor.is_none());
    let bin_lines = AnchorSelector::lines("img.bin", 1, 1).unwrap();
    assert!(cache.resolve_anchor(r, "HEAD", &bin_lines).unwrap().anchor.is_none());

    // 3) Blob (whole-file) anchor for text and binary
    let json_sel = AnchorSelector::parse("src/data.json").unwrap();
    let json_anchor = cache.resolve_anchor(r, "HEAD", &json_sel).unwrap().anchor.expect("json blob anchor");
    assert_eq!(json_anchor.kind(), AnchorKind::Blob);
    assert_eq!(json_anchor.blob, repo.blob_oid("HEAD", "src/data.json"));
    assert_eq!(json_anchor.fingerprint(), json_anchor.blob);
    assert_eq!(json_anchor.line_range(), None);
    assert_eq!(
        json_anchor.target,
        AnchorTarget::Blob { size: FILES[2].1.len(), line_count: Some(4) }
    );
    assert_eq!(json_anchor.canonical_uri(), format!("{expected_repo_id}@{c1}:src/data.json"));

    let bin_sel = AnchorSelector::file("img.bin").unwrap();
    let bin_anchor = cache.resolve_anchor(r, "HEAD", &bin_sel).unwrap().anchor.expect("binary blob anchor");
    assert_eq!(bin_anchor.blob, repo.blob_oid("HEAD", "img.bin"));
    assert_eq!(bin_anchor.target, AnchorTarget::Blob { size: 9, line_count: None });

    // 4) Invalid selector syntax rejected
    for bad in ["", "/abs.js", "../escape.js", "src/a.mjs#L0", "src/a.mjs#L5-L2", "src/a.mjs#1bad", "src/a.mjs#a#b"] {
        assert!(AnchorSelector::parse(bad).is_err(), "expected invalid selector: {bad}");
    }
}

#[test]
fn same_commit_re_query_hits_cache_and_is_deterministic_across_memory_and_disk() {
    let repo = Repo::new("cache-hit");
    let r = &repo.root;
    let c1 = repo.head();
    let sym_sel = AnchorSelector::parse("src/a.mjs#alpha").unwrap();
    let beta_sel = AnchorSelector::parse("src/a.mjs#BETA").unwrap();
    let line_sel = AnchorSelector::parse("README.md#L2-L3").unwrap();
    let blob_sel = AnchorSelector::parse("src/data.json").unwrap();

    // First instance: populates persistent SQLite commit cache under repo.cache_dir
    let mut cache = CommitCache::open(&repo.cache_dir).unwrap();
    let first_sym = cache.resolve_anchor(r, "HEAD", &sym_sel).unwrap();
    assert!(!first_sym.cache_hit);
    assert_eq!(first_sym.invalidated_commit, None);
    assert_eq!(cache.stats().misses, 1);
    assert_eq!(cache.stats().hits, 0);
    assert_eq!(cache.stats().git_tree_reads, 1);
    assert_eq!(cache.stats().git_blob_reads, 1);

    // Repeated query on the same commit: in-memory cache hit, 0 extra git tree/blob reads, deterministic result
    let second_sym = cache.resolve_anchor(r, "HEAD", &sym_sel).unwrap();
    assert!(second_sym.cache_hit);
    assert_eq!(second_sym.anchor, first_sym.anchor);
    assert_eq!(cache.stats().hits, 1);
    assert_eq!(cache.stats().git_tree_reads, 1);
    assert_eq!(cache.stats().git_blob_reads, 1);

    // Another symbol in the same already-inspected file is also a cache hit (0 extra git reads)
    let beta_res = cache.resolve_anchor(r, "HEAD", &beta_sel).unwrap();
    assert!(beta_res.cache_hit);
    assert!(beta_res.anchor.is_some());
    assert_eq!(cache.stats().git_tree_reads, 1);
    assert_eq!(cache.stats().git_blob_reads, 1);

    // Populate line and blob anchors too
    let first_line = cache.resolve_anchor(r, "HEAD", &line_sel).unwrap();
    assert!(!first_line.cache_hit);
    let second_line = cache.resolve_anchor(r, "HEAD", &line_sel).unwrap();
    assert!(second_line.cache_hit);
    assert_eq!(second_line.anchor, first_line.anchor);

    let first_blob = cache.resolve_anchor(r, "HEAD", &blob_sel).unwrap();
    assert!(!first_blob.cache_hit);
    let second_blob = cache.resolve_anchor(r, "HEAD", &blob_sel).unwrap();
    assert!(second_blob.cache_hit);
    assert_eq!(second_blob.anchor, first_blob.anchor);

    // Cache file lives exclusively under cache_dir, leaving git status clean and .git/code-map absent
    let db_file = cache.commit_db_path(r, &c1).unwrap().expect("persistent db path");
    assert!(db_file.starts_with(&repo.cache_dir));
    assert!(db_file.exists(), "commit cache sqlite must exist at {db_file:?}");
    assert_eq!(git(r, &["status", "--porcelain"]), "");
    assert!(!std::path::Path::new(&format!("{r}/.git/code-map")).exists());

    drop(cache);

    // Reopen a brand-new CommitCache on the same disk cache_dir: all three anchor types hit disk cache with 0 git tree/blob reads
    let mut reopened = CommitCache::open(&repo.cache_dir).unwrap();
    let disk_sym = reopened.resolve_anchor(r, "HEAD", &sym_sel).unwrap();
    let disk_line = reopened.resolve_anchor(r, "HEAD", &line_sel).unwrap();
    let disk_blob = reopened.resolve_anchor(r, "HEAD", &blob_sel).unwrap();
    assert!(disk_sym.cache_hit);
    assert!(disk_line.cache_hit);
    assert!(disk_blob.cache_hit);
    assert_eq!(disk_sym.anchor, first_sym.anchor);
    assert_eq!(disk_line.anchor, first_line.anchor);
    assert_eq!(disk_blob.anchor, first_blob.anchor);
    assert_eq!(reopened.stats().hits, 3);
    assert_eq!(reopened.stats().misses, 0);
    assert_eq!(reopened.stats().git_tree_reads, 0);
    assert_eq!(reopened.stats().git_blob_reads, 0);
}

#[test]
fn commit_change_invalidates_and_refreshes_cache_and_tracks_anchor_transitions() {
    let repo = Repo::new("invalidate");
    let r = &repo.root;
    let c1 = repo.head();
    let mut cache = CommitCache::open(&repo.cache_dir).unwrap();

    let alpha_c1 = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("src/a.mjs#alpha").unwrap()).unwrap().anchor.unwrap();
    let beta_c1 = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("src/a.mjs#BETA").unwrap()).unwrap().anchor.unwrap();
    let bee_sym_c1 = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("src/b.mjs#bee").unwrap()).unwrap().anchor.unwrap();
    let bee_file_c1 = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("src/b.mjs").unwrap()).unwrap().anchor.unwrap();
    let bee_line_c1 = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("src/b.mjs#L1-L1").unwrap()).unwrap().anchor.unwrap();
    let readme_lines_c1 = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("README.md#L2-L3").unwrap()).unwrap().anchor.unwrap();
    let store_c1 = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("pkg/store.py#Store.add_note").unwrap()).unwrap().anchor.unwrap();
    let gone_c1 = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("src/plain.txt#L1-L2").unwrap()).unwrap().anchor.unwrap();

    // Commit C2:
    // - Insert two comment lines above alpha (alpha shifts lines 2->4, same body/fingerprint) and edit BETA
    // - Move src/b.mjs -> pkg/moved.mjs with identical content
    // - Modify README.md line 3
    // - Delete src/plain.txt
    // - Leave pkg/store.py untouched
    repo.write(
        "src/a.mjs",
        "// header 1\n// header 2\nimport { bee } from '../pkg/moved.mjs'\nexport function alpha() { return bee() }\nexport const BETA = 99\nclass Gamma {\n  run() {\n    return 1\n  }\n}\n",
    );
    git(r, &["mv", "src/b.mjs", "pkg/moved.mjs"]);
    repo.write("README.md", "# demo\nline two\nline THREE edited\nline four\n");
    git(r, &["rm", "src/plain.txt"]);
    git(r, &["add", "-A"]);
    git(r, &["commit", "-q", "-m", "c2 changes"]);
    let c2 = repo.head();
    assert_ne!(c1, c2);

    // Querying HEAD now must detect C1 -> C2 invalidation and refresh!
    let alpha_res_c2 = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("src/a.mjs#alpha").unwrap()).unwrap();
    assert!(!alpha_res_c2.cache_hit);
    assert_eq!(alpha_res_c2.commit, c2);
    assert_eq!(alpha_res_c2.invalidated_commit.as_deref(), Some(c1.as_str()));
    assert!(cache.stats().invalidations >= 1);
    assert!(cache.stats().refreshes >= 2);
    let alpha_c2 = alpha_res_c2.anchor.unwrap();
    assert_eq!(alpha_c2.line_range(), Some((4, 4)));
    assert_eq!(alpha_c2.fingerprint(), alpha_c1.fingerprint());
    assert_ne!(alpha_c2.blob, alpha_c1.blob);

    // Re-querying HEAD at C2 is now a cache hit
    let alpha_res_c2_again = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("src/a.mjs#alpha").unwrap()).unwrap();
    assert!(alpha_res_c2_again.cache_hit);
    assert_eq!(alpha_res_c2_again.anchor.as_ref(), Some(&alpha_c2));

    // Check transitions from C1 -> C2 via check_anchor
    let chk_alpha = cache.check_anchor(r, &alpha_c1, "HEAD").unwrap();
    assert_eq!(chk_alpha.status, AnchorStatus::FingerprintMatched);
    assert_eq!(chk_alpha.resolved.as_ref().and_then(|a| a.line_range()), Some((4, 4)));
    assert!(!chk_alpha.auto_confirmed);

    let chk_beta = cache.check_anchor(r, &beta_c1, "HEAD").unwrap();
    assert_eq!(chk_beta.status, AnchorStatus::Changed);
    assert!(!chk_beta.auto_confirmed);

    let chk_store = cache.check_anchor(r, &store_c1, "HEAD").unwrap();
    assert_eq!(chk_store.status, AnchorStatus::Exact);
    assert_eq!(chk_store.resolved.as_ref().unwrap().commit, c2);
    assert!(!chk_store.auto_confirmed);

    let chk_readme = cache.check_anchor(r, &readme_lines_c1, "HEAD").unwrap();
    assert_eq!(chk_readme.status, AnchorStatus::Changed);
    assert!(!chk_readme.auto_confirmed);

    let chk_gone = cache.check_anchor(r, &gone_c1, "HEAD").unwrap();
    assert_eq!(chk_gone.status, AnchorStatus::Broken);
    assert!(chk_gone.resolved.is_none());
    assert!(!chk_gone.auto_confirmed);

    // Moved file, moved symbol, and moved line-range all resolve via O-10 moved_to without auto-confirming
    let chk_bee_sym = cache.check_anchor(r, &bee_sym_c1, "HEAD").unwrap();
    assert_eq!(chk_bee_sym.status, AnchorStatus::Moved);
    assert_eq!(chk_bee_sym.resolved.as_ref().unwrap().path, "pkg/moved.mjs");
    assert_eq!(chk_bee_sym.resolved.as_ref().unwrap().symbol_name(), Some("bee"));
    assert_eq!(chk_bee_sym.move_edges.len(), 1);
    assert_eq!(chk_bee_sym.move_edges[0].kind, "moved_to");
    assert!(!chk_bee_sym.auto_confirmed);

    let chk_bee_file = cache.check_anchor(r, &bee_file_c1, "HEAD").unwrap();
    assert_eq!(chk_bee_file.status, AnchorStatus::Moved);
    assert_eq!(chk_bee_file.resolved.as_ref().unwrap().path, "pkg/moved.mjs");
    assert!(!chk_bee_file.auto_confirmed);

    let chk_bee_line = cache.check_anchor(r, &bee_line_c1, "HEAD").unwrap();
    assert_eq!(chk_bee_line.status, AnchorStatus::Moved);
    assert_eq!(chk_bee_line.resolved.as_ref().unwrap().path, "pkg/moved.mjs");
    assert_eq!(chk_bee_line.resolved.as_ref().unwrap().line_range(), Some((1, 1)));
    assert_eq!(chk_bee_line.resolved.as_ref().unwrap().fingerprint(), bee_line_c1.fingerprint());
    assert!(!chk_bee_line.auto_confirmed);

    // Cached anchor_moves repeats with cache hit and deterministic edges
    let mv1 = cache.anchor_moves(r, &c1, &c2, "src/b.mjs#bee").unwrap();
    let before_tree = cache.stats().git_tree_reads;
    let before_blob = cache.stats().git_blob_reads;
    let mv2 = cache.anchor_moves(r, &c1, &c2, "src/b.mjs#bee").unwrap();
    assert!(mv2.cache_hit);
    assert_eq!(mv1.edges, mv2.edges);
    assert_eq!(cache.stats().git_tree_reads, before_tree);
    assert_eq!(cache.stats().git_blob_reads, before_blob);

    // Explicit invalidation removes on-disk commit cache and forces a fresh rebuild
    let c2_db = cache.commit_db_path(r, &c2).unwrap().unwrap();
    assert!(c2_db.exists());
    assert!(cache.invalidate_commit(r, &c2).unwrap());
    assert!(!c2_db.exists());
    let after_inv = cache.resolve_anchor(r, &c2, &AnchorSelector::parse("src/a.mjs#alpha").unwrap()).unwrap();
    assert!(!after_inv.cache_hit);
    assert_eq!(after_inv.anchor.as_ref(), Some(&alpha_c2));

    // Corrupting the on-disk sqlite file triggers safe invalidation & deterministic rebuild on reopen
    std::fs::write(&c2_db, b"not a valid sqlite file").unwrap();
    drop(cache);
    let mut recovered = CommitCache::open(&repo.cache_dir).unwrap();
    let rec = recovered.resolve_anchor(r, &c2, &AnchorSelector::parse("src/a.mjs#alpha").unwrap()).unwrap();
    assert!(!rec.cache_hit);
    assert!(recovered.stats().invalidations >= 1);
    assert_eq!(rec.anchor.as_ref(), Some(&alpha_c2));
}

#[test]
fn shallow_clone_reads_anchors_but_forbids_confirmation() {
    let repo = Repo::new("shallow");
    let base = repo.base.to_string_lossy().into_owned();
    repo.write("later.txt", "second commit\n");
    git(&repo.root, &["add", "-A"]);
    git(&repo.root, &["commit", "-q", "-m", "second"]);

    git(&base, &["clone", "-q", "--depth", "1", &format!("file://{}", repo.root), "shallow-copy"]);
    let shallow_root = std::fs::canonicalize(repo.base.join("shallow-copy")).unwrap().to_string_lossy().into_owned();

    let mut cache = CommitCache::open(&repo.cache_dir).unwrap();
    let res = cache.resolve_anchor(&shallow_root, "HEAD", &AnchorSelector::parse("src/a.mjs#alpha").unwrap()).unwrap();
    assert!(!res.auto_confirmed);
    assert!(!res.confirmable, "shallow clone must never be confirmable");
    let anchor = res.anchor.expect("read-only anchor lookup still works in shallow clone");
    assert!(anchor.shallow);
    assert_eq!(anchor.repo_id, None);
    assert!(anchor.canonical_uri().starts_with("shallow@"));
    assert!(anchor.confirmation_eligibility().is_err(), "shallow clone confirmation must be refused");

    // Even checking against itself must remain non-confirmable and never auto-confirm
    let chk = cache.check_anchor(&shallow_root, &anchor, "HEAD").unwrap();
    assert_eq!(chk.status, AnchorStatus::Exact);
    assert!(!chk.auto_confirmed);
    assert!(!chk.confirmable);
    assert!(chk.cache_hit);
}

#[test]
fn anchor_queries_and_commit_cache_preserve_existing_export_bytes() {
    let repo = Repo::new("export-bytes");
    let r = &repo.root;
    let (mut store, _db) = repo.store();
    scan::scan(&mut store, r).unwrap();
    let path = "src/b.mjs#bee";
    let hash = store.anchor_of(r, path).unwrap();
    store
        .upsert_note(&serde_json::json!({
            "id": "n-000000000001", "path": path, "anchor_blob": hash, "text": "keep this note", "kind": "rule",
            "time_state": "present", "author": "person", "created_at": 1, "updated_at": 2,
        }))
        .unwrap();
    let golden = concat!(
        "{\"code_map_notes\":1}\n",
        "{\"anchor_blob\":\"b2095e97d572b16d7c67bdee55da42ff5c42600a\",\"author\":\"person\",\"created_at\":1,\"id\":\"n-000000000001\",",
        "\"kind\":\"rule\",\"path\":\"src/b.mjs#bee\",\"replaced_by\":null,\"source\":null,\"stale\":0,",
        "\"text\":\"keep this note\",\"time_state\":\"present\",\"updated_at\":2}\n",
    );
    let before = export_notes(&store).unwrap();
    assert_eq!(before.as_bytes(), golden.as_bytes());

    let mut cache = CommitCache::open(&repo.cache_dir).unwrap();
    let orig = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse(path).unwrap()).unwrap().anchor.unwrap();
    assert_eq!(orig.fingerprint(), "b2095e97d572b16d7c67bdee55da42ff5c42600a");
    let _ = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("README.md#L1-L2").unwrap()).unwrap();
    let _ = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("src/data.json").unwrap()).unwrap();

    git(r, &["mv", "src/b.mjs", "pkg/renamed.mjs"]);
    git(r, &["commit", "-q", "-m", "rename"]);
    let chk = cache.check_anchor(r, &orig, "HEAD").unwrap();
    assert_eq!(chk.status, AnchorStatus::Moved);
    assert!(!chk.auto_confirmed);

    let after = export_notes(&store).unwrap();
    assert_eq!(after.as_bytes(), golden.as_bytes(), "export bytes must stay bit-for-bit identical");
    assert_eq!(git(r, &["status", "--porcelain"]), "");
}

#[test]
fn disk_reopen_detects_commit_change_and_handles_candidates_line_shrink_and_repo_invalidation() {
    let repo = Repo::new("edge-cases");
    let r = &repo.root;
    let c1 = repo.head();

    // Prime persistent cache at C1 then drop it
    let (bee_c1, readme_top_c1, plain_tail_c1) = {
        let mut cache = CommitCache::open(&repo.cache_dir).unwrap();
        let bee = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("src/b.mjs#bee").unwrap()).unwrap().anchor.unwrap();
        let top = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("README.md#L1-L2").unwrap()).unwrap().anchor.unwrap();
        let tail = cache.resolve_anchor(r, "HEAD", &AnchorSelector::parse("src/plain.txt#L2-L3").unwrap()).unwrap().anchor.unwrap();
        (bee, top, tail)
    };

    // Commit C2:
    // - Edit README.md line 4 only (lines 1-2 untouched -> FingerprintMatched)
    // - Shrink src/plain.txt to 1 line (L2-L3 out of bounds -> Broken)
    // - Move src/b.mjs into two duplicate copies (ambiguous -> MoveCandidate, never Moved, never auto-confirmed)
    repo.write("README.md", "# demo\nline two\nline three\nline four changed\n");
    repo.write("src/plain.txt", "only one line\n");
    git(r, &["mv", "src/b.mjs", "pkg/copy1.mjs"]);
    repo.write("pkg/copy2.mjs", FILES[1].1);
    git(r, &["add", "-A"]);
    git(r, &["commit", "-q", "-m", "c2 edge cases"]);
    let c2 = repo.head();

    // Brand-new CommitCache reopened after C1 -> C2 must detect ref invalidation from persisted refs.sqlite
    let mut reopened = CommitCache::open(&repo.cache_dir).unwrap();
    let top_res = reopened.resolve_anchor(r, "HEAD", &AnchorSelector::parse("README.md#L1-L2").unwrap()).unwrap();
    assert!(!top_res.cache_hit);
    assert_eq!(top_res.commit, c2);
    assert_eq!(top_res.invalidated_commit.as_deref(), Some(c1.as_str()));
    assert!(reopened.stats().invalidations >= 1);

    let chk_top = reopened.check_anchor(r, &readme_top_c1, "HEAD").unwrap();
    assert_eq!(chk_top.status, AnchorStatus::FingerprintMatched);
    assert_eq!(chk_top.resolved.as_ref().unwrap().fingerprint(), readme_top_c1.fingerprint());
    assert!(!chk_top.auto_confirmed);

    let chk_tail = reopened.check_anchor(r, &plain_tail_c1, "HEAD").unwrap();
    assert_eq!(chk_tail.status, AnchorStatus::Broken);
    assert!(chk_tail.resolved.is_none());
    assert!(!chk_tail.auto_confirmed);

    let chk_ambig = reopened.check_anchor(r, &bee_c1, "HEAD").unwrap();
    assert_eq!(chk_ambig.status, AnchorStatus::MoveCandidate);
    assert!(chk_ambig.resolved.is_none());
    assert_eq!(chk_ambig.move_edges.len(), 2);
    assert!(chk_ambig.move_edges.iter().all(|e| e.kind == "moved_to_candidate"));
    assert!(!chk_ambig.auto_confirmed);

    // Commit C3: symbol-only move with reused file path (like O-10)
    repo.write("pkg/copy1.mjs", "export default function bee() { return 99 }\n");
    repo.write("pkg/sole_dest.mjs", &format!("// moved body\n{}", FILES[1].1));
    git(r, &["rm", "pkg/copy2.mjs"]);
    git(r, &["add", "-A"]);
    git(r, &["commit", "-q", "-m", "c3 symbol-only move"]);
    let copy1_c2 = reopened.resolve_anchor(r, &c2, &AnchorSelector::parse("pkg/copy1.mjs#bee").unwrap()).unwrap().anchor.unwrap();
    // At C2 both copy1 and copy2 had bee's hash (non-unique origin), so moving to sole_dest is candidate, not moved_to
    let chk_nonunique = reopened.check_anchor(r, &copy1_c2, "HEAD").unwrap();
    assert_eq!(chk_nonunique.status, AnchorStatus::Changed);
    assert!(!chk_nonunique.auto_confirmed);

    // Now invalidate the entire repo cache and verify disk files are cleaned
    let c2_db = reopened.commit_db_path(r, &c2).unwrap().unwrap();
    assert!(c2_db.exists());
    let removed = reopened.invalidate_repo(r).unwrap();
    assert!(removed >= 1);
    assert!(!c2_db.exists());
}
