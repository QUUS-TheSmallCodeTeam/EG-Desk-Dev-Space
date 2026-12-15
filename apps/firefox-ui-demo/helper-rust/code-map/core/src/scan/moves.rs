//! On-demand lookup between immutable commit trees. The mutable index, checkout, notes and export are not involved.
use super::{basename, git, is_hex_oid, lang_of, parsed_lang, symbols_in, Edge, MAX_PARSE_BYTES};
use std::collections::{BTreeMap, HashMap};

struct File {
    path: String,
    oid: String,
    // Only regular, parseable blobs within the scanner's size limit have a symbol grammar.
    grammar: Option<&'static str>,
    size: usize,
}

fn tree(root: &str, rev: &str) -> Result<Vec<File>, String> {
    if rev.is_empty() || rev.contains('\0') {
        return Err("invalid commit revision".into());
    }
    let oid = git(root, &["rev-parse", "--verify", "--end-of-options", &format!("{rev}^{{commit}}")], None)?;
    let oid = std::str::from_utf8(&oid).map_err(|e| e.to_string())?.trim();
    if !is_hex_oid(oid) {
        return Err(format!("invalid commit oid for rev {rev}"));
    }
    let data = git(root, &["ls-tree", "-rzl", "--full-tree", oid], None)?;
    let mut files = Vec::new();
    for row in data.split(|&b| b == 0).filter(|s| !s.is_empty()) {
        // Reject unrepresentable paths instead of collapsing distinct paths into one anchor.
        let (meta, path) = std::str::from_utf8(row)
            .map_err(|e| e.to_string())?
            .split_once('\t')
            .ok_or("invalid ls-tree row")?;
        let mut cols = meta.split_whitespace();
        let mode = cols.next();
        if cols.next() != Some("blob") {
            continue;
        }
        let oid = cols.next().ok_or("missing blob id")?;
        if !is_hex_oid(oid) {
            return Err("invalid blob id".into());
        }
        let size: usize = cols.next().ok_or("missing blob size")?.parse().map_err(|_| "invalid blob size")?;
        let grammar = lang_of(path).filter(|l| parsed_lang(l) && size as u64 <= MAX_PARSE_BYTES && mode != Some("120000"));
        files.push(File {
            path: path.into(),
            oid: oid.into(),
            grammar,
            size,
        });
    }
    Ok(files)
}

type Symbols = Vec<(String, String)>; // name and fingerprint; no source text retained

fn parse(data: &[u8], file: &File, grammar: &str) -> Symbols {
    if data[..data.len().min(8192)].contains(&0) {
        return vec![];
    }
    symbols_in(&String::from_utf8_lossy(data), grammar, &file.path)
        .into_iter()
        .map(|s| (s.name, s.hash))
        .collect()
}

type Key<'a> = (&'a str, Option<&'static str>, bool);
type Index<'a> = HashMap<Key<'a>, Symbols>;

fn symbols<'a, 'b>(index: &'a Index<'b>, f: &'b File) -> &'a [(String, String)] {
    index.get(&key(f)).map(Vec::as_slice).unwrap_or_default()
}

fn key(f: &File) -> Key<'_> {
    (&f.oid, f.grammar, f.path.to_ascii_lowercase().ends_with(".tsx"))
}

// Read each distinct blob/grammar once across both revisions, with bounded cat-file batches.
fn symbol_index<'a>(root: &str, files: impl Iterator<Item = &'a File>, name: &str, hash: &str) -> Result<Index<'a>, String> {
    let jobs: BTreeMap<_, _> = files.filter(|f| f.grammar.is_some()).map(|f| (key(f), f)).collect();
    let mut jobs = jobs.into_values().peekable();
    let mut index = HashMap::new();
    while jobs.peek().is_some() {
        let mut batch = Vec::new();
        let mut input = String::new();
        let mut bytes = 0;
        while bytes < 4 * 1024 * 1024 && batch.len() < 512 {
            let Some(f) = jobs.next() else { break };
            bytes += f.size;
            input.push_str(&f.oid);
            input.push('\n');
            batch.push(f);
        }
        let output = git(root, &["cat-file", "--batch"], Some(input.into_bytes()))?;
        let mut rest = output.as_slice();
        for f in batch {
            let end = rest.iter().position(|&b| b == b'\n').ok_or("incomplete blob header")?;
            if rest[..end] != *format!("{} blob {}", f.oid, f.size).as_bytes() {
                return Err("unexpected blob header".into());
            }
            let body = &rest[end + 1..];
            if body.get(f.size) != Some(&b'\n') {
                return Err("incomplete blob body".into());
            }
            let matches = parse(&body[..f.size], f, f.grammar.unwrap())
                .into_iter()
                .filter(|(n, h)| n == name || h == hash)
                .collect();
            index.insert(key(f), matches);
            rest = &body[f.size + 1..];
        }
    }
    Ok(index)
}

/// Find a missing file or `path#symbol` from `from` in `to`. `moved_to` is evidence about this commit pair,
/// not confirmation or migration of a note. Both sides must be unique within the scanner's anchor set.
/// Equal names alone are suggestions. An extant source or an unknown source has no move.
pub fn anchor_moves(root: &str, from: &str, to: &str, source: &str) -> Result<Vec<Edge>, String> {
    let old = tree(root, from)?;
    let new = tree(root, to)?;
    let mut hits = Vec::new();
    let mut old_count = 0;
    if let Some(src) = old.iter().find(|f| f.path == source) {
        if new.iter().any(|f| f.path == source && f.oid == src.oid) {
            return Ok(vec![]);
        }
        old_count = old.iter().filter(|f| f.oid == src.oid).count();
        for f in &new {
            let exact = f.oid == src.oid;
            if f.path != source && (exact || basename(&f.path) == basename(source)) {
                hits.push((f.path.clone(), exact));
            }
        }
    } else if let Some((path, name)) = source.rsplit_once('#') {
        let Some(src) = old.iter().find(|f| f.path == path && f.grammar.is_some()) else {
            return Ok(vec![]);
        };
        if new.iter().any(|f| f.path == path && f.oid == src.oid && f.grammar == src.grammar) {
            return Ok(vec![]);
        }
        let data = git(root, &["cat-file", "blob", &src.oid], None)?;
        let Some((_, hash)) = parse(&data, src, src.grammar.unwrap()).into_iter().find(|(n, _)| n == name) else {
            return Ok(vec![]);
        };
        let index = symbol_index(root, old.iter().chain(&new), name, &hash)?;
        for f in &old {
            old_count += symbols(&index, f).iter().filter(|(_, h)| h == &hash).count();
        }
        for f in &new {
            for (n, h) in symbols(&index, f) {
                if f.path == path && n == name {
                    if h == &hash {
                        return Ok(vec![]);
                    }
                    continue;
                }
                if h == &hash || n == name {
                    hits.push((format!("{}#{n}", f.path), h == &hash));
                }
            }
        }
    }
    let unique = old_count == 1 && hits.iter().filter(|(_, exact)| *exact).count() == 1;
    Ok(hits
        .into_iter()
        .map(|(dst, exact)| Edge {
            src: source.into(),
            dst,
            kind: if exact && unique { "moved_to" } else { "moved_to_candidate" }.into(),
        })
        .collect())
}
