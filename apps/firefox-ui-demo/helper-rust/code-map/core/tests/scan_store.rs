//! The Python v0 ScanAndStore tests (plugins/code-map/tests/test_code_map.py), ported so the Rust core checks itself
//! once the Python v0 is gone: a real git repository with the same fixture files.

use code_map_core::notes::NewNote;
use code_map_core::{scan, store::Store};
use std::process::Command;

const FILES: [(&str, &str); 9] = [
    ("src/a.mjs", "import { bee } from './b.mjs'\nimport data from './data.json'\nexport function alpha() { return bee() }\nexport const BETA = 1\nclass Gamma {}\n"),
    ("src/b.mjs", "export default function bee() { return 2 }\n"),
    ("src/a.test.mjs", "import { alpha } from './a.mjs'\n"),
    ("src/data.json", "{\"x\": 1}\n"),
    ("pkg/__init__.py", ""),
    ("pkg/mod.py", "from .util import x\n\ndef run():\n    return x\n\nclass Thing:\n    pass\n"),
    ("pkg/util.py", "x = 1\n"),
    ("pkg/test_mod.py", "from pkg.mod import run\n"),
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
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@example.com")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@example.com")
        .output()
        .expect("git runs");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).into_owned()
}

impl Repo {
    fn new(tag: &str) -> Repo {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("code-map-rs-test-{tag}-{}-{nanos}", std::process::id()));
        let root_path = base.join("repo");
        std::fs::create_dir_all(&root_path).unwrap();
        let root = std::fs::canonicalize(&root_path).unwrap().to_string_lossy().into_owned();
        git(&root, &["init", "-q", "-b", "main"]);
        let repo = Repo { base, root };
        for (path, text) in FILES {
            repo.write(path, text);
        }
        std::fs::write(format!("{}/img.bin", repo.root), b"\x00\x01binary").unwrap();
        git(&repo.root, &["add", "-A"]);
        git(&repo.root, &["commit", "-q", "-m", "init"]);
        repo
    }

    fn write(&self, path: &str, text: &str) {
        let full = format!("{}/{path}", self.root);
        std::fs::create_dir_all(std::path::Path::new(&full).parent().unwrap()).unwrap();
        std::fs::write(full, text).unwrap();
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

fn note<'a>(path: &'a str, text: &'a str, kind: &'a str) -> NewNote<'a> {
    NewNote { path, text, kind, time_state: "present", author: "person", source: None, replaces: None }
}

#[test]
fn map_lives_in_the_git_dir_and_git_status_stays_clean() {
    let repo = Repo::new("location");
    let (mut store, db) = repo.store();
    scan::scan(&mut store, &repo.root).unwrap();
    assert!(db.starts_with(&format!("{}/.git", repo.root)), "{db}");
    assert_eq!(git(&repo.root, &["status", "--porcelain"]), "");
}

#[test]
fn scan_structure_symbols_imports_tests() {
    let repo = Repo::new("structure");
    let (mut store, _) = repo.store();
    let r = scan::scan(&mut store, &repo.root).unwrap();
    assert_eq!(r.applied.files, FILES.len() as i64 + 1);
    for symbol in ["src/a.mjs#alpha", "src/a.mjs#BETA", "src/a.mjs#Gamma", "src/b.mjs#bee", "pkg/mod.py#run", "pkg/mod.py#Thing"] {
        assert!(store.node(&repo.root, symbol).is_some(), "{symbol}");
    }
    assert_eq!(store.node(&repo.root, "src/a.mjs#alpha").unwrap().line, Some(3));
    assert_eq!(store.node(&repo.root, "src").unwrap().kind, "folder");
    assert_eq!(store.node(&repo.root, "img.bin").unwrap().kind, "file");
    let (out, inc) = store.edges_of(&repo.root, "src/a.mjs").unwrap();
    assert!(out.contains(&("src/b.mjs".into(), "imports".into())));
    assert!(out.contains(&("src/data.json".into(), "imports".into())));
    assert!(inc.contains(&("src/a.test.mjs".into(), "tests".into())));
    let (out, _) = store.edges_of(&repo.root, "pkg/mod.py").unwrap();
    assert!(out.contains(&("pkg/util.py".into(), "imports".into())));
    let (out, _) = store.edges_of(&repo.root, "pkg/test_mod.py").unwrap();
    assert!(out.contains(&("pkg/mod.py".into(), "tests".into())));
    assert!(out.contains(&("pkg/mod.py".into(), "imports".into())));
}

#[test]
fn rescan_reuses_unchanged_files_and_is_deterministic() {
    let repo = Repo::new("rescan");
    let (mut store, _) = repo.store();
    scan::scan(&mut store, &repo.root).unwrap();
    let rows = |store: &Store| -> Vec<String> {
        let mut stmt = store.con.prepare("SELECT path, kind, name, parent, blob, lang, size, line, end_line, tracked FROM nodes ORDER BY path").unwrap();
        stmt.query_map([], |r| Ok(format!("{:?}", (r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(4)?, r.get::<_, Option<i64>>(7)?, r.get::<_, Option<i64>>(8)?))))
            .unwrap()
            .flatten()
            .collect()
    };
    let first = rows(&store);
    let again = scan::scan(&mut store, &repo.root).unwrap();
    assert_eq!(first, rows(&store));
    assert_eq!(again.parsed, 0);
    assert_eq!(again.applied.written, 0, "an unchanged checkout writes no structure rows");
    repo.write("src/b.mjs", "export default function bee() { return 9 }\nexport function wasp() {}\n");
    scan::scan(&mut store, &repo.root).unwrap();
    assert!(store.node(&repo.root, "src/b.mjs#wasp").is_some());
    let hits: Vec<String> = store.search(&repo.root, "wasp", 10, false, false).unwrap().iter().map(|h| h["path"].as_str().unwrap().to_string()).collect();
    assert_eq!(hits, vec!["src/b.mjs#wasp"]);
    std::fs::remove_file(format!("{}/src/b.mjs", repo.root)).unwrap();
    scan::scan(&mut store, &repo.root).unwrap();
    assert!(store.node(&repo.root, "src/b.mjs#wasp").is_none());
    assert!(store.search(&repo.root, "wasp", 10, false, false).unwrap().is_empty(), "a removed file leaves nothing in the index");
}

#[test]
fn untracked_files_and_working_changes() {
    let repo = Repo::new("working");
    let (mut store, _) = repo.store();
    let root = repo.root.clone();
    scan::scan(&mut store, &root).unwrap();
    let file_note = store.add_note(Some(&root), &note("src/a.mjs", "alpha must stay pure", "rule")).unwrap();
    let sym_note = store.add_note(Some(&root), &note("src/a.mjs#alpha", "alpha calls bee", "note")).unwrap();
    let folder_note = store.add_note(Some(&root), &note("src", "browser code", "decision")).unwrap();
    assert!(!file_note["anchor_blob"].is_null());
    assert!(folder_note["anchor_blob"].is_null());
    let id = |n: &serde_json::Value| n["id"].as_str().unwrap().to_string();
    let stale = |store: &Store, n: &serde_json::Value| store.get_note(n["id"].as_str().unwrap()).unwrap()["stale"].as_i64().unwrap();
    repo.write("src/new.mjs", "export function fresh() {}\n");
    repo.write("src/a.mjs", &format!("{}export function delta() {{}}\n", FILES[0].1));
    let r = scan::scan(&mut store, &root).unwrap();
    assert_eq!(r.applied.newly_stale, 1, "the file note only: adding delta did not touch the lines of alpha");
    assert!(!store.node(&root, "src/new.mjs").unwrap().tracked);
    assert!(store.node(&root, "src/new.mjs#fresh").is_some());
    assert!(store.node(&root, "src/a.mjs#delta").is_some());
    assert_eq!((stale(&store, &file_note), stale(&store, &sym_note), stale(&store, &folder_note)), (1, 0, 0));
    repo.write("src/a.mjs", &format!("{}export function delta() {{}}\n", FILES[0].1.replace("return bee()", "return bee() + 1")));
    assert_eq!(scan::scan(&mut store, &root).unwrap().applied.newly_stale, 1, "now alpha itself changed");
    assert_eq!(stale(&store, &sym_note), 1);
    let confirmed = store.confirm_note(Some(&root), &id(&file_note)).unwrap();
    assert_eq!(confirmed["stale"], 0);
    assert_eq!(confirmed["anchor_blob"].as_str(), store.node(&root, "src/a.mjs").unwrap().blob.as_deref());
    assert_eq!(scan::scan(&mut store, &root).unwrap().applied.newly_stale, 0);
    assert_eq!(stale(&store, &sym_note), 1, "confirming one note leaves the others stale");
}

#[test]
fn notes_order_validation_replace_and_search() {
    let repo = Repo::new("notes");
    let (mut store, _) = repo.store();
    let root = repo.root.clone();
    scan::scan(&mut store, &root).unwrap();
    let file_note = store.add_note(Some(&root), &note("src/a.mjs", "민감 칸 값은 쓰기 직전에 다시 거른다", "rule")).unwrap();
    store.add_note(Some(&root), &note("src/a.mjs#alpha", "alpha는 순수 함수", "note")).unwrap();
    store.add_note(Some(&root), &note("src", "브라우저 쪽 코드", "decision")).unwrap();
    store.add_note(Some(&root), &note("", "저장소 전체 규칙", "rule")).unwrap();
    let order: Vec<String> = store.notes_for("src/a.mjs", 40).unwrap().iter().map(|n| n["path"].as_str().unwrap().to_string()).collect();
    assert_eq!(order, vec!["src/a.mjs", "src/a.mjs#alpha", "src", ""]);
    let fake_key = format!("key sk-{}-{}", "proj", "A".repeat(30));
    let too_long = "x".repeat(code_map_core::notes::MAX_NOTE_CHARS + 1);
    for (text, kind, time_state) in [("", "note", "present"), ("x", "nope", "present"), ("x", "note", "later"), (fake_key.as_str(), "note", "present"), (too_long.as_str(), "note", "present")] {
        let bad = NewNote { path: "src/a.mjs", text, kind, time_state, author: "person", source: None, replaces: None };
        assert!(store.add_note(Some(&root), &bad).is_err(), "{}", &text[..text.len().min(20)]);
    }
    let old_id = file_note["id"].as_str().unwrap().to_string();
    let newer = store
        .add_note(Some(&root), &NewNote { replaces: Some(&old_id), ..note("src/a.mjs", "민감 칸 값은 journalSafeEntry로 거른다", "rule") })
        .unwrap();
    assert_eq!(store.get_note(&old_id).unwrap()["replaced_by"], newer["id"]);
    assert!(store.add_note(Some(&root), &NewNote { replaces: Some(&old_id), ..note("src/a.mjs", "again", "note") }).is_err());
    assert!(!store.notes_for("src/a.mjs", 40).unwrap().iter().any(|n| n["id"] == old_id.as_str()));
    let hits = store.search(&root, "민감 칸 처리", 10, false, false).unwrap();
    assert_eq!(hits[0]["type"], "note");
    assert_eq!(hits[0]["note"]["id"], newer["id"]);
    assert!(!hits.iter().any(|h| h["type"] == "note" && h["note"]["id"] == old_id.as_str()));
    let paths: Vec<String> = store.search(&root, "alpha", 10, false, false).unwrap().iter().map(|h| h["path"].as_str().unwrap().to_string()).collect();
    assert!(paths.contains(&"src/a.mjs#alpha".to_string()));
    assert!(store.search(&root, "   ", 10, false, false).unwrap().is_empty());
    assert_eq!(store.counts(), (4, 0));
}

#[test]
fn refresh_marks_only_the_changed_method() {
    let repo = Repo::new("refresh");
    repo.write("pkg/store.py", "class Store:\n    def add_note(self, text):\n        return text.strip()\n\n    def get_note(self, i):\n        return i\n");
    let (mut store, _) = repo.store();
    let root = repo.root.clone();
    scan::scan(&mut store, &root).unwrap();
    let on_add = store.add_note(Some(&root), &note("pkg/store.py#Store.add_note", "strips", "rule")).unwrap();
    let on_get = store.add_note(Some(&root), &note("pkg/store.py#Store.get_note", "plain", "note")).unwrap();
    let on_class = store.add_note(Some(&root), &note("pkg/store.py#Store", "the only writer", "decision")).unwrap();
    repo.write("pkg/store.py", "class Store:\n    def add_note(self, text):\n        return text.strip().lower()\n\n    def get_note(self, i):\n        return i\n");
    let r = scan::refresh_file(&mut store, &root, "pkg/store.py", Some("s1")).unwrap();
    assert_eq!(r.changed, vec!["pkg/store.py#Store.add_note"]);
    assert_eq!(r.ids, vec![on_add["id"].as_str().unwrap().to_string()]);
    let stale = |n: &serde_json::Value| store.get_note(n["id"].as_str().unwrap()).unwrap()["stale"].as_i64().unwrap();
    assert_eq!((stale(&on_add), stale(&on_get), stale(&on_class)), (1, 0, 0), "editing a method leaves the class and the other method alone");
    assert_eq!(scan::scan(&mut store, &root).unwrap().applied.newly_stale, 0, "a later scan agrees with the refresh");
}

// ---- the Python v0 ExportAndWm tests ----

#[test]
fn export_is_deterministic_and_round_trips() {
    use code_map_core::export::{export_notes, import_notes};
    let repo = Repo::new("export");
    let (mut store, _) = repo.store();
    let root = repo.root.clone();
    scan::scan(&mut store, &root).unwrap();
    let a = store.add_note(Some(&root), &note("src/a.mjs", "one", "rule")).unwrap();
    store.add_note(Some(&root), &NewNote { time_state: "future", ..note("src", "two", "note") }).unwrap();
    let a_id = a["id"].as_str().unwrap().to_string();
    store.add_note(Some(&root), &NewNote { replaces: Some(&a_id), ..note("src/a.mjs", "three", "note") }).unwrap();
    let text = export_notes(&store).unwrap();
    assert_eq!(text, export_notes(&store).unwrap());
    assert_eq!(text.lines().next(), Some("{\"code_map_notes\":1}"));
    let mut other = Store::open(&repo.base.join("other.sqlite").to_string_lossy()).unwrap();
    let c = import_notes(&mut other, &text);
    assert_eq!((c.added, c.updated, c.kept, c.errors.len()), (3, 0, 0, 0));
    assert_eq!(export_notes(&other).unwrap(), text, "same notes, same bytes");
    let again = import_notes(&mut other, &format!("{text}{{\"broken\"\n"));
    assert_eq!((again.added, again.kept, again.errors.len()), (0, 3, 1));
    let found: Vec<String> = other
        .search(&root, "three", 10, false, false)
        .unwrap()
        .iter()
        .filter(|h| h["type"] == "note")
        .map(|h| h["note"]["text"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(found, vec!["three"]);
}

#[test]
fn wm_flat_and_nested_maps() {
    use code_map_core::export::{import_wm, wm_entries};
    use serde_json::json;
    let repo = Repo::new("wm");
    let (mut store, _) = repo.store();
    let root = repo.root.clone();
    scan::scan(&mut store, &root).unwrap();
    let mut flat = json!({"version": 40, "directories": {"src/": "browser code", "gone/": "old folder"},
                          "key_files": {"src/a.mjs": "entry", "README.md": ""}, "files": {"pkg/mod.py": {"note": "runner", "t": "future"}}});
    let c = import_wm(&mut store, &flat, Some(&root), Some("wm v40"));
    assert_eq!((c.added, c.same, c.refused.len()), (4, 0, 0));
    assert_eq!(import_wm(&mut store, &flat, Some(&root), None).same, 4);
    flat["key_files"]["src/a.mjs"] = json!("entry point");
    let c = import_wm(&mut store, &flat, Some(&root), None);
    assert_eq!((c.replaced, c.same), (1, 3));
    let live: Vec<String> = store.notes_on("src/a.mjs", false, false, 40).unwrap().iter().map(|n| n["text"].as_str().unwrap().to_string()).collect();
    assert_eq!(live, vec!["entry point"]);
    let states: Vec<String> = store.notes_on("pkg/mod.py", false, true, 40).unwrap().iter().map(|n| n["time_state"].as_str().unwrap().to_string()).collect();
    assert_eq!(states, vec!["future"]);
    let nested = json!({"tree": {"src/": {"t": "present", "note": "browser code", "children": {"b.mjs": {"t": "alt", "note": "kept for later"}}},
                                 "pkg/": {"t": "vision", "note": "", "children": {}}}});
    assert_eq!(
        wm_entries(&nested),
        vec![("src".to_string(), "browser code".to_string(), "present".to_string()), ("src/b.mjs".to_string(), "kept for later".to_string(), "alt".to_string())]
    );
    let long_map = json!({"key_files": {"README.md": "x".repeat(code_map_core::notes::MAX_NOTE_CHARS + 50)}});
    assert_eq!(import_wm(&mut store, &long_map, Some(&root), None).cut, 1);
}

#[test]
fn repo_id_is_the_first_commit_and_unknown_in_a_shallow_clone() {
    let repo = Repo::new("repoid");
    let base = repo.base.to_string_lossy().into_owned();
    let first = git(&repo.root, &["rev-list", "--max-parents=0", "HEAD"]).trim().to_string();
    assert_eq!(scan::repo_id(&repo.root).unwrap(), scan::RepoId { id: Some(first.clone()), shallow: false, root_commits: 1 });
    repo.write("later.txt", "x\n");
    git(&repo.root, &["add", "-A"]);
    git(&repo.root, &["commit", "-q", "-m", "later"]);
    assert_eq!(scan::repo_id(&repo.root).unwrap().id.as_deref(), Some(first.as_str()), "later commits keep the id");
    git(&base, &["clone", "-q", "--depth", "1", &format!("file://{}", repo.root), "shallow"]);
    let shallow = scan::repo_id(&format!("{base}/shallow")).unwrap();
    assert_eq!((shallow.id, shallow.shallow), (None, true), "a shallow clone's boundary is not the first commit");
    git(&base, &["clone", "-q", &format!("file://{}", repo.root), "full"]);
    assert_eq!(scan::repo_id(&format!("{base}/full")).unwrap().id.as_deref(), Some(first.as_str()), "a full clone has the same id");
    // merged unrelated histories: two first commits, the smaller hash is the id
    std::fs::create_dir_all(format!("{base}/other")).unwrap();
    git(&format!("{base}/other"), &["init", "-q", "-b", "main"]);
    std::fs::write(format!("{base}/other/o.txt"), "o\n").unwrap();
    git(&format!("{base}/other"), &["add", "-A"]);
    git(&format!("{base}/other"), &["commit", "-q", "-m", "other root"]);
    git(&repo.root, &["fetch", "-q", &format!("{base}/other"), "main"]);
    git(&repo.root, &["merge", "-q", "--allow-unrelated-histories", "-m", "merge", "FETCH_HEAD"]);
    let other_root = git(&format!("{base}/other"), &["rev-parse", "HEAD"]).trim().to_string();
    let merged = scan::repo_id(&repo.root).unwrap();
    assert_eq!(merged.root_commits, 2);
    assert_eq!(merged.id, Some(std::cmp::min(first, other_root)));
    std::fs::create_dir_all(format!("{base}/empty")).unwrap();
    git(&format!("{base}/empty"), &["init", "-q"]);
    assert_eq!(scan::repo_id(&format!("{base}/empty")).unwrap(), scan::RepoId { id: None, shallow: false, root_commits: 0 });
}

fn move_edges(root: &str, src: &str) -> Vec<(String, String)> {
    scan::anchor_moves(root, "HEAD^", "HEAD", src).unwrap().into_iter().map(|e| {
        assert_eq!(e.src, src);
        (e.dst, e.kind)
    }).collect()
}

#[test]
fn moved_anchor_unique_survives_rescan_without_changing_export() {
    use code_map_core::export::export_notes;
    let repo = Repo::new("move");
    let (mut store, db) = repo.store();
    let r = &repo.root;
    scan::scan(&mut store, r).unwrap();
    let path = "src/b.mjs#bee";
    let hash = store.anchor_of(r, path).unwrap();
    store.upsert_note(&serde_json::json!({
        "id": "n-000000000001", "path": path, "anchor_blob": hash, "text": "keep this note", "kind": "rule",
        "time_state": "present", "author": "person", "created_at": 1, "updated_at": 2,
    })).unwrap();
    let old_export = export_notes(&store).unwrap();
    // Bytes produced by this fixture on the pre-move-support implementation.
    let golden = concat!(
        "{\"code_map_notes\":1}\n",
        "{\"anchor_blob\":\"b2095e97d572b16d7c67bdee55da42ff5c42600a\",\"author\":\"person\",\"created_at\":1,\"id\":\"n-000000000001\",",
        "\"kind\":\"rule\",\"path\":\"src/b.mjs#bee\",\"replaced_by\":null,\"source\":null,\"stale\":0,",
        "\"text\":\"keep this note\",\"time_state\":\"present\",\"updated_at\":2}\n",
    );
    assert_eq!(old_export.as_bytes(), golden.as_bytes());
    git(r, &["mv", "src/b.mjs", "pkg/renamed.mjs"]);
    git(r, &["commit", "-qm", "rename"]);
    scan::scan(&mut store, r).unwrap();
    drop(store);
    let mut store = Store::open(&db).unwrap();
    assert_eq!(scan::scan(&mut store, r).unwrap().applied.written, 0);
    repo.write("pkg/renamed.mjs", "// lookup must ignore uncommitted edits\n");
    for suffix in ["", "#bee"] {
        let old = format!("src/b.mjs{suffix}");
        let new = format!("pkg/renamed.mjs{suffix}");
        assert_eq!(move_edges(r, &old), [(new, "moved_to".into())]);
    }
    assert_eq!(export_notes(&store).unwrap().as_bytes(), old_export.as_bytes());
}

#[test]
fn moved_anchor_changed_namesake_is_only_a_candidate() {
    let repo = Repo::new("namesake");
    let r = &repo.root;
    git(r, &["mv", "src/b.mjs", "pkg/b.mjs"]);
    repo.write("pkg/b.mjs", "export default function bee() { return 42 }\n");
    git(r, &["commit", "-qam", "move and edit"]);
    for suffix in ["", "#bee"] {
        assert_eq!(move_edges(r, &format!("src/b.mjs{suffix}")), [(format!("pkg/b.mjs{suffix}"), "moved_to_candidate".into())]);
    }
}

#[test]
fn moved_anchor_duplicate_fingerprints_are_only_candidates() {
    let repo = Repo::new("copies");
    let r = &repo.root;
    git(r, &["mv", "src/b.mjs", "pkg/one.mjs"]);
    repo.write("pkg/two.mjs", FILES[1].1);
    git(r, &["add", "-A"]);
    git(r, &["commit", "-qm", "copies"]);
    for suffix in ["", "#bee"] {
        let edges = move_edges(r, &format!("src/b.mjs{suffix}"));
        assert_eq!(edges, ["pkg/one.mjs", "pkg/two.mjs"].map(|path| (format!("{path}{suffix}"), "moved_to_candidate".into())));
    }
}

#[test]
fn moved_anchor_nonunique_origin_does_not_claim_sole_survivor() {
    let repo = Repo::new("survivor");
    let r = &repo.root;
    repo.write("pkg/clone.mjs", FILES[1].1);
    git(r, &["add", "-A"]);
    git(r, &["commit", "-qm", "two origins"]);
    git(r, &["rm", "src/b.mjs"]);
    git(r, &["commit", "-qm", "remove one copy"]);
    for suffix in ["", "#bee"] {
        assert_eq!(move_edges(r, &format!("src/b.mjs{suffix}")), [(format!("pkg/clone.mjs{suffix}"), "moved_to_candidate".into())]);
        assert!(move_edges(r, &format!("pkg/clone.mjs{suffix}")).is_empty());
    }
}

#[test]
fn moved_anchor_symbol_only_move_with_reused_file_path() {
    let repo = Repo::new("symbol");
    let r = &repo.root;
    repo.write("src/b.mjs", "export default function bee() { return 4 }\n");
    repo.write("src/merged.mjs", &format!("// merged\n{}", FILES[1].1));
    git(r, &["add", "-A"]);
    git(r, &["commit", "-qm", "move original body"]);
    assert_eq!(move_edges(r, "src/b.mjs#bee"), [("src/merged.mjs#bee".into(), "moved_to".into())]);
    assert!(move_edges(r, "src/b.mjs").is_empty());
}
