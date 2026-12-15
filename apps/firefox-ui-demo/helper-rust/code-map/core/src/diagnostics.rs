//! Read-only C3 first slice: cross-layer diagnostics (`stale`, `contradiction`, `missing`)
//! computed from C2 `query_bundles` results without mutating `map.sqlite` or `ontology.sqlite`.
//!
//! Strictly read-only and stateless:
//! - Zero DB writes, zero schema changes, zero auto-fixes, zero auto-confirmations
//!   (`auto_confirmed: false`, `status: "proposed"`).
//! - Shallow clones preserve `shallow: true`, `repo_id: None`, `confirmable: false`.

use crate::bundles::{
    query_bundles, BundleQueryOptions, CodeMapBundles, FingerprintStatus, MemoryNote, NoteScope, TargetKind,
    TechnicalSymbol,
};
use crate::scan::{
    anchor_moves, basename, dirname, git, lang_of, read_text, repo_info, safe_repo_file_path, CommitRelation,
    CommitRelationKind, MAX_PARSE_BYTES,
};
use crate::store::Store;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub const DEFAULT_DIAGNOSTIC_LIMIT: usize = 80;

/// Options controlling read-only C3 cross-layer diagnostics.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiagnosticOptions {
    pub bundle: BundleQueryOptions,
    pub check_stale: bool,
    pub check_contradictions: bool,
    pub check_missing_verification: bool,
    pub check_missing_notes: bool,
    pub max_diagnostics: usize,
}

impl Default for DiagnosticOptions {
    fn default() -> Self {
        Self {
            bundle: BundleQueryOptions::default(),
            check_stale: true,
            check_contradictions: true,
            check_missing_verification: true,
            check_missing_notes: true,
            max_diagnostics: DEFAULT_DIAGNOSTIC_LIMIT,
        }
    }
}

/// Top-level C3 diagnostic category.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum DiagnosticKind {
    Stale,
    Contradiction,
    Missing,
}

impl DiagnosticKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            DiagnosticKind::Stale => "stale",
            DiagnosticKind::Contradiction => "contradiction",
            DiagnosticKind::Missing => "missing",
        }
    }
}

/// Specific cross-layer diagnostic reason within a `DiagnosticKind`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum DiagnosticReason {
    StaleFingerprintMismatch,
    StaleAnchorMissingOrMoved,
    StaleStoredFlag,
    StaleNotUpdatedAfterCommit,
    ContradictionActiveNoteOnMissingTarget,
    ContradictionConflictingTimeStates,
    ContradictionConflictingConclusions,
    ContradictionNoteContradictsCode,
    MissingVerification,
    MissingSymbolNote,
    MissingModuleNote,
}

impl DiagnosticReason {
    pub fn as_str(&self) -> &'static str {
        match self {
            DiagnosticReason::StaleFingerprintMismatch => "fingerprint_mismatch",
            DiagnosticReason::StaleAnchorMissingOrMoved => "anchor_missing_or_moved",
            DiagnosticReason::StaleStoredFlag => "stored_stale",
            DiagnosticReason::StaleNotUpdatedAfterCommit => "not_updated_after_commit",
            DiagnosticReason::ContradictionActiveNoteOnMissingTarget => "active_note_on_missing_target",
            DiagnosticReason::ContradictionConflictingTimeStates => "conflicting_time_states",
            DiagnosticReason::ContradictionConflictingConclusions => "conflicting_conclusions",
            DiagnosticReason::ContradictionNoteContradictsCode => "note_contradicts_code",
            DiagnosticReason::MissingVerification => "missing_verification",
            DiagnosticReason::MissingSymbolNote => "missing_symbol_note",
            DiagnosticReason::MissingModuleNote => "missing_module_note",
        }
    }
}

/// One proposed, non-confirmed cross-layer diagnostic item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub kind: DiagnosticKind,
    pub reason: DiagnosticReason,
    pub target: String,
    pub note_ids: Vec<String>,
    pub commits: Vec<String>,
    pub evidence_paths: Vec<String>,
    pub summary: String,
    /// Always `"proposed"`: read-only diagnostics never confirm or mutate state.
    pub status: &'static str,
    /// Always `false`: never auto-confirmed.
    pub auto_confirmed: bool,
    /// `false` in a shallow clone or when `repo_id` is `None`.
    pub confirmable: bool,
    /// Always `true`.
    pub read_only: bool,
}

impl Diagnostic {
    pub fn to_json(&self) -> Value {
        json!({
            "kind": self.kind.as_str(),
            "reason": self.reason.as_str(),
            "target": self.target,
            "note_ids": self.note_ids,
            "commits": self.commits,
            "evidence_paths": self.evidence_paths,
            "summary": self.summary,
            "status": self.status,
            "auto_confirmed": self.auto_confirmed,
            "confirmable": self.confirmable,
            "read_only": self.read_only,
        })
    }
}

/// Top-level result of a C3 read-only cross-layer diagnostic evaluation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CrossLayerDiagnostics {
    pub target: String,
    pub repo_id: Option<String>,
    pub head: Option<String>,
    pub shallow: bool,
    /// Always `false`: never auto-confirmed.
    pub auto_confirmed: bool,
    /// `false` in a shallow clone or when `repo_id` is `None`.
    pub confirmable: bool,
    /// Always `true`.
    pub read_only: bool,
    pub stale: Vec<Diagnostic>,
    pub contradictions: Vec<Diagnostic>,
    pub missing: Vec<Diagnostic>,
}

impl CrossLayerDiagnostics {
    pub fn total_count(&self) -> usize {
        self.stale.len() + self.contradictions.len() + self.missing.len()
    }

    pub fn is_empty(&self) -> bool {
        self.total_count() == 0
    }

    pub fn all(&self) -> Vec<&Diagnostic> {
        self.stale
            .iter()
            .chain(self.contradictions.iter())
            .chain(self.missing.iter())
            .collect()
    }

    pub fn to_json(&self) -> Value {
        json!({
            "target": self.target,
            "repo_id": self.repo_id,
            "head": self.head,
            "shallow": self.shallow,
            "auto_confirmed": self.auto_confirmed,
            "confirmable": self.confirmable,
            "read_only": self.read_only,
            "counts": {
                "stale": self.stale.len(),
                "contradiction": self.contradictions.len(),
                "missing": self.missing.len(),
                "total": self.total_count(),
            },
            "stale": self.stale.iter().map(Diagnostic::to_json).collect::<Vec<_>>(),
            "contradictions": self.contradictions.iter().map(Diagnostic::to_json).collect::<Vec<_>>(),
            "missing": self.missing.iter().map(Diagnostic::to_json).collect::<Vec<_>>(),
        })
    }
}

fn is_hex_oid(s: &str) -> bool {
    s.len() >= 7 && s.chars().all(|c| c.is_ascii_hexdigit())
}

fn fetch_commit_timestamps_ms(root: &str, relations: &[CommitRelation]) -> HashMap<String, i64> {
    let mut unique: Vec<&str> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for rel in relations {
        if rel.relation == CommitRelationKind::ImplementedIn
            && is_hex_oid(&rel.commit)
            && seen.insert(rel.commit.as_str())
        {
            unique.push(rel.commit.as_str());
        }
    }
    if unique.is_empty() {
        return HashMap::new();
    }
    let mut map = HashMap::new();
    for chunk in unique.chunks(256) {
        let mut args: Vec<&str> = Vec::with_capacity(chunk.len() + 5);
        args.push("show");
        args.push("-s");
        args.push("--format=%H %ct");
        args.push("--end-of-options");
        args.extend_from_slice(chunk);
        args.push("--");
        let Ok(out) = git(root, &args, None) else {
            continue;
        };
        let Ok(text) = std::str::from_utf8(&out) else {
            continue;
        };
        for line in text.lines() {
            let mut parts = line.split_whitespace();
            if let (Some(oid), Some(sec_str)) = (parts.next(), parts.next()) {
                if let Ok(sec) = sec_str.parse::<i64>() {
                    map.insert(oid.to_string(), sec.saturating_mul(1000));
                }
            }
        }
    }
    map
}

fn commit_applies_to_note(rel: &CommitRelation, note: &MemoryNote) -> bool {
    if rel.relation != CommitRelationKind::ImplementedIn {
        return false;
    }
    if note.path.is_empty() {
        return true;
    }
    if note.path.contains('#') {
        let member_prefix = format!("{}.", note.path);
        return rel.evidence_path == note.path || rel.evidence_path.starts_with(&member_prefix);
    }
    let folder_prefix = format!("{}/", note.path);
    let sym_prefix = format!("{}#", note.path);
    rel.evidence_path == note.path
        || rel.evidence_path.starts_with(&folder_prefix)
        || rel.evidence_path.starts_with(&sym_prefix)
}

fn newer_impl_commits_for_note(
    note: &MemoryNote,
    relations: &[CommitRelation],
    commit_ts_ms: &HashMap<String, i64>,
) -> Vec<String> {
    if note.updated_at <= 0 || commit_ts_ms.is_empty() {
        return Vec::new();
    }
    let mut hits: Vec<(i64, String)> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for rel in relations {
        if !commit_applies_to_note(rel, note) {
            continue;
        }
        if let Some(&ts_ms) = commit_ts_ms.get(&rel.commit) {
            if ts_ms > note.updated_at && seen.insert(rel.commit.as_str()) {
                hits.push((ts_ms, rel.commit.clone()));
            }
        }
    }
    hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    hits.into_iter().map(|(_, oid)| oid).collect()
}

fn lookup_move_candidates(
    root: Option<&str>,
    options: &DiagnosticOptions,
    note_path: &str,
    cache: &mut HashMap<String, Vec<String>>,
) -> Vec<String> {
    if let Some(cached) = cache.get(note_path) {
        return cached.clone();
    }
    let mut out = Vec::new();
    if let (Some(r), Some(from_rev)) = (root, options.bundle.from_rev.as_deref()) {
        if let Ok(edges) = anchor_moves(r, from_rev, &options.bundle.to_rev, note_path) {
            let mut exact: BTreeSet<String> = BTreeSet::new();
            let mut candidates: BTreeSet<String> = BTreeSet::new();
            for edge in edges {
                if edge.kind == "moved_to" {
                    exact.insert(edge.dst);
                } else {
                    candidates.insert(edge.dst);
                }
            }
            out.extend(exact);
            for c in candidates {
                if !out.contains(&c) {
                    out.push(c);
                }
            }
        }
    }
    cache.insert(note_path.to_string(), out.clone());
    out
}

fn time_states_conflict(a: &str, b: &str) -> bool {
    matches!(
        (a, b),
        ("present", "past")
            | ("past", "present")
            | ("present", "alt")
            | ("alt", "present")
            | ("past", "future")
            | ("future", "past")
    )
}

fn is_ascii_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

fn contains_ascii_phrase(lower: &str, phrase: &str) -> bool {
    if phrase.is_empty() {
        return false;
    }
    let hb = lower.as_bytes();
    let nlen = phrase.len();
    let mut start = 0;
    while let Some(pos) = lower[start..].find(phrase) {
        let abs = start + pos;
        let before_ok = abs == 0 || !is_ascii_word_byte(hb[abs - 1]);
        let after_ok = abs + nlen == hb.len() || !is_ascii_word_byte(hb[abs + nlen]);
        if before_ok && after_ok {
            return true;
        }
        let step = lower[abs..].chars().next().map_or(1, char::len_utf8);
        start = abs + step;
    }
    false
}

fn contains_unnegated_ascii_phrase(lower: &str, phrase: &str) -> bool {
    if phrase.is_empty() {
        return false;
    }
    let hb = lower.as_bytes();
    let nlen = phrase.len();
    let mut start = 0;
    while let Some(pos) = lower[start..].find(phrase) {
        let abs = start + pos;
        let before_ok = abs == 0 || !is_ascii_word_byte(hb[abs - 1]);
        let after_ok = abs + nlen == hb.len() || !is_ascii_word_byte(hb[abs + nlen]);
        if before_ok && after_ok {
            let prefix = lower[..abs].trim_end();
            let negated = prefix.ends_with("not")
                || prefix.ends_with("no longer")
                || prefix.ends_with("never")
                || prefix.ends_with("non")
                || prefix.ends_with("un");
            if !negated {
                return true;
            }
        }
        let step = lower[abs..].chars().next().map_or(1, char::len_utf8);
        start = abs + step;
    }
    false
}

fn contains_unnegated_korean(text: &str, token: &str, neg_prefixes: &[&str]) -> bool {
    if token.is_empty() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = text[start..].find(token) {
        let abs = start + pos;
        let prefix = &text[..abs];
        let negated = neg_prefixes.iter().any(|neg| prefix.ends_with(neg));
        if !negated {
            return true;
        }
        start = abs + token.len();
    }
    false
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Polarity {
    Positive,
    Negative,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PolarityAxis {
    Activation,
    Wiring,
    Policy,
}

impl PolarityAxis {
    fn label(&self) -> &'static str {
        match self {
            PolarityAxis::Activation => "activation/lifecycle status",
            PolarityAxis::Wiring => "wiring status",
            PolarityAxis::Policy => "allow/forbid policy status",
        }
    }
}

fn classify_axis(pos: bool, neg: bool) -> Option<Polarity> {
    match (pos, neg) {
        (true, false) => Some(Polarity::Positive),
        (false, true) => Some(Polarity::Negative),
        _ => None,
    }
}

fn activation_polarity(text: &str) -> Option<Polarity> {
    let lower = text.to_ascii_lowercase();
    let pos = contains_unnegated_ascii_phrase(&lower, "default-on")
        || contains_unnegated_ascii_phrase(&lower, "default_on")
        || contains_unnegated_ascii_phrase(&lower, "default on")
        || contains_unnegated_ascii_phrase(&lower, "status:active")
        || contains_unnegated_ascii_phrase(&lower, "status:enabled")
        || contains_unnegated_ascii_phrase(&lower, "enabled")
        || contains_unnegated_ascii_phrase(&lower, "active")
        || text.contains("기본 켬")
        || text.contains("기본 켜짐")
        || contains_unnegated_korean(text, "활성", &["비", "미", "안 "]);
    let neg = contains_ascii_phrase(&lower, "default-off")
        || contains_ascii_phrase(&lower, "default_off")
        || contains_ascii_phrase(&lower, "default off")
        || contains_ascii_phrase(&lower, "status:disabled")
        || contains_ascii_phrase(&lower, "status:inactive")
        || contains_ascii_phrase(&lower, "status:deprecated")
        || contains_ascii_phrase(&lower, "disabled")
        || contains_ascii_phrase(&lower, "inactive")
        || contains_ascii_phrase(&lower, "deprecated")
        || contains_ascii_phrase(&lower, "obsolete")
        || contains_ascii_phrase(&lower, "removed")
        || contains_ascii_phrase(&lower, "deleted")
        || contains_ascii_phrase(&lower, "not active")
        || contains_ascii_phrase(&lower, "not enabled")
        || text.contains("기본 끔")
        || text.contains("기본 꺼짐")
        || text.contains("비활성")
        || text.contains("폐기")
        || text.contains("삭제됨");
    classify_axis(pos, neg)
}

fn wiring_polarity(text: &str) -> Option<Polarity> {
    let lower = text.to_ascii_lowercase();
    let pos = contains_unnegated_ascii_phrase(&lower, "wired")
        || contains_unnegated_ascii_phrase(&lower, "connected")
        || contains_unnegated_korean(text, "연결됨", &["미", "안 "])
        || contains_unnegated_korean(text, "연결돼", &["미", "안 "]);
    let neg = contains_ascii_phrase(&lower, "not wired")
        || contains_ascii_phrase(&lower, "unwired")
        || contains_ascii_phrase(&lower, "disconnected")
        || text.contains("미연결")
        || text.contains("연결 안");
    classify_axis(pos, neg)
}

fn policy_polarity(text: &str) -> Option<Polarity> {
    let lower = text.to_ascii_lowercase();
    let pos = contains_unnegated_ascii_phrase(&lower, "status:allowed")
        || contains_unnegated_ascii_phrase(&lower, "allowed")
        || contains_unnegated_ascii_phrase(&lower, "permitted")
        || contains_unnegated_korean(text, "허용됨", &["비", "미", "불", "안 "])
        || contains_unnegated_korean(text, "허용", &["비", "미", "불", "안 "]);
    let neg = contains_ascii_phrase(&lower, "status:forbidden")
        || contains_ascii_phrase(&lower, "forbidden")
        || contains_ascii_phrase(&lower, "disallowed")
        || contains_ascii_phrase(&lower, "not allowed")
        || contains_ascii_phrase(&lower, "prohibited")
        || contains_ascii_phrase(&lower, "banned")
        || text.contains("금지됨")
        || text.contains("금지")
        || text.contains("불허");
    classify_axis(pos, neg)
}

type PolarityTriple = (Option<Polarity>, Option<Polarity>, Option<Polarity>);

fn note_polarities(text: &str) -> PolarityTriple {
    (activation_polarity(text), wiring_polarity(text), policy_polarity(text))
}

fn conflicting_polarities_axis(pa: PolarityTriple, pb: PolarityTriple) -> Option<PolarityAxis> {
    let checks: [(PolarityAxis, Option<Polarity>, Option<Polarity>); 3] = [
        (PolarityAxis::Activation, pa.0, pb.0),
        (PolarityAxis::Wiring, pa.1, pb.1),
        (PolarityAxis::Policy, pa.2, pb.2),
    ];
    for (axis, a, b) in checks {
        if let (Some(a), Some(b)) = (a, b) {
            if a != b {
                return Some(axis);
            }
        }
    }
    None
}

#[cfg(test)]
fn conflicting_conclusion_axis(text_a: &str, text_b: &str) -> Option<PolarityAxis> {
    conflicting_polarities_axis(note_polarities(text_a), note_polarities(text_b))
}

fn claims_unwired(text: &str) -> bool {
    wiring_polarity(text) == Some(Polarity::Negative)
}

fn is_test_or_verification_path(path: &str) -> bool {
    if path.is_empty() {
        return false;
    }
    let name = basename(path).to_ascii_lowercase();
    let stem = name.rsplit_once('.').map(|(s, _)| s).unwrap_or(&name);
    if stem.ends_with(".test") || stem.ends_with(".spec") || stem.ends_with("_test") {
        return true;
    }
    if name.starts_with("test_") || name.starts_with("verify-") || name.starts_with("verify_") {
        return true;
    }
    dirname(path)
        .split('/')
        .chain(std::iter::once(basename(path)))
        .any(|seg| matches!(seg, "test" | "tests" | "__tests__"))
}

fn is_ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

fn contains_ident(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let hb = haystack.as_bytes();
    let nlen = needle.len();
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let before_ok = abs == 0 || !is_ident_byte(hb[abs - 1]);
        let after_ok = abs + nlen == hb.len() || !is_ident_byte(hb[abs + nlen]);
        if before_ok && after_ok {
            return true;
        }
        let step = haystack[abs..].chars().next().map_or(1, char::len_utf8);
        start = abs + step;
    }
    false
}

fn js_reexports_symbol(source: &str, name: &str) -> bool {
    for line in source.lines() {
        let trimmed = line.trim_start();
        if (trimmed.starts_with("export ") && trimmed.contains('{') && contains_ident(trimmed, name))
            || (trimmed.starts_with("export default ") && contains_ident(trimmed, name))
            || (trimmed.contains("module.exports") && contains_ident(trimmed, name))
            || trimmed.starts_with(&format!("exports.{name}"))
        {
            return true;
        }
    }
    false
}

fn is_public_symbol(sym: &TechnicalSymbol, lang: Option<&str>, source: Option<&str>) -> bool {
    // Members (`Type.method`) are nested inside a top-level symbol; core checks focus on top-level exports
    // unless a member itself was queried explicitly (handled by callers checking `sym.name`).
    let short_name = sym.name.rsplit('.').next().unwrap_or(&sym.name);
    let decl_line = source.and_then(|text| {
        let idx = usize::try_from(sym.line.saturating_sub(1)).ok()?;
        text.lines().nth(idx)
    });
    match lang {
        Some("js" | "ts") => match (decl_line, source) {
            (Some(line), Some(src)) => {
                let trimmed = line.trim_start();
                trimmed.starts_with("export ")
                    || trimmed.starts_with("export\t")
                    || js_reexports_symbol(src, short_name)
            }
            _ => !short_name.starts_with('_'),
        },
        Some("rust") => match decl_line {
            Some(line) => {
                let trimmed = line.trim_start();
                trimmed.starts_with("pub ") || trimmed.starts_with("pub\t")
            }
            None => !short_name.starts_with('_'),
        },
        Some("python") | Some("shell") => !short_name.starts_with('_'),
        Some("go") => short_name.chars().next().map(|c| c.is_ascii_uppercase()).unwrap_or(false),
        _ => !short_name.starts_with('_'),
    }
}

fn load_source_text(root: Option<&str>, file_path: Option<&str>) -> Option<String> {
    let (r, f) = (root?, file_path?);
    let safe_path = safe_repo_file_path(r, f)?;
    let size = std::fs::symlink_metadata(&safe_path)
        .ok()
        .filter(|m| m.file_type().is_file())
        .and_then(|m| i64::try_from(m.len()).ok())?;
    if size as u64 > MAX_PARSE_BYTES {
        return None;
    }
    read_text(r, f, Some(size))
}

fn make_diagnostic(
    kind: DiagnosticKind,
    reason: DiagnosticReason,
    target: String,
    note_ids: Vec<String>,
    commits: Vec<String>,
    evidence_paths: Vec<String>,
    summary: String,
    confirmable: bool,
) -> Diagnostic {
    Diagnostic {
        kind,
        reason,
        target,
        note_ids,
        commits,
        evidence_paths,
        summary,
        status: "proposed",
        auto_confirmed: false,
        confirmable,
        read_only: true,
    }
}

/// Compute read-only C3 cross-layer diagnostics (`stale`, `contradiction`, `missing`) from an
/// already-fetched C2 `CodeMapBundles` result.
///
/// Strictly read-only: performs zero DB writes, never auto-confirms (`auto_confirmed: false`,
/// `status: "proposed"`), and preserves `shallow: true`, `repo_id: None`, `confirmable: false`
/// in shallow clones.
pub fn diagnose_bundles(
    root: Option<&str>,
    bundles: &CodeMapBundles,
    options: &DiagnosticOptions,
) -> Result<CrossLayerDiagnostics, String> {
    let confirmable = !bundles.shallow && bundles.repo_id.is_some() && bundles.confirmable;
    let tech = &bundles.technical_bundle;
    let mem = &bundles.memory_bundle;

    let commit_ts_ms = if options.check_stale && !mem.notes.is_empty() {
        match root {
            Some(r) => fetch_commit_timestamps_ms(r, &tech.commit_relations),
            None => HashMap::new(),
        }
    } else {
        HashMap::new()
    };
    let mut move_cache: HashMap<String, Vec<String>> = HashMap::new();

    // 1. Stale diagnostics: fingerprint drift, missing/moved anchor, stored stale flag,
    //    or note not updated after the latest applicable `implemented_in` commit.
    let mut stale: Vec<Diagnostic> = Vec::new();
    if options.check_stale {
        for note in &mem.notes {
            let newer_commits = newer_impl_commits_for_note(note, &tech.commit_relations, &commit_ts_ms);
            let item = match note.fingerprint_status {
                FingerprintStatus::MissingTarget => {
                    let moved = lookup_move_candidates(root, options, &note.path, &mut move_cache);
                    let summary = if moved.is_empty() {
                        format!(
                            "note {} points to missing or deleted anchor {}",
                            note.id, note.path
                        )
                    } else {
                        format!(
                            "note {} points to moved/missing anchor {} (candidate: {})",
                            note.id,
                            note.path,
                            moved.join(", ")
                        )
                    };
                    Some(make_diagnostic(
                        DiagnosticKind::Stale,
                        DiagnosticReason::StaleAnchorMissingOrMoved,
                        note.path.clone(),
                        vec![note.id.clone()],
                        newer_commits,
                        moved,
                        summary,
                        confirmable,
                    ))
                }
                FingerprintStatus::Mismatched => Some(make_diagnostic(
                    DiagnosticKind::Stale,
                    DiagnosticReason::StaleFingerprintMismatch,
                    note.path.clone(),
                    vec![note.id.clone()],
                    newer_commits,
                    Vec::new(),
                    format!(
                        "note {} anchor fingerprint differs from live code at {}",
                        note.id, note.path
                    ),
                    confirmable,
                )),
                FingerprintStatus::Matched | FingerprintStatus::Unanchored => {
                    if note.stored_stale {
                        Some(make_diagnostic(
                            DiagnosticKind::Stale,
                            DiagnosticReason::StaleStoredFlag,
                            note.path.clone(),
                            vec![note.id.clone()],
                            newer_commits,
                            Vec::new(),
                            format!("note {} is marked stale in store for {}", note.id, note.path),
                            confirmable,
                        ))
                    } else if !newer_commits.is_empty() {
                        let latest = &newer_commits[0];
                        let short_sha: String = latest.chars().take(8).collect();
                        Some(make_diagnostic(
                            DiagnosticKind::Stale,
                            DiagnosticReason::StaleNotUpdatedAfterCommit,
                            note.path.clone(),
                            vec![note.id.clone()],
                            newer_commits.clone(),
                            Vec::new(),
                            format!(
                                "note {} on {} has not been updated since implemented_in commit {}",
                                note.id, note.path, short_sha
                            ),
                            confirmable,
                        ))
                    } else {
                        None
                    }
                }
            };
            if let Some(diag) = item {
                stale.push(diag);
            }
        }
        stale.sort_by(|a, b| {
            (&a.target, &a.reason, &a.note_ids).cmp(&(&b.target, &b.reason, &b.note_ids))
        });
        stale.truncate(options.max_diagnostics);
    }

    // 2. Contradiction diagnostics: active note on missing/moved target, note contradicting
    //    live code usage ("not wired" with active importers/references), and same-target pairs
    //    with conflicting time_state tags or opposing status conclusions.
    let mut contradictions: Vec<Diagnostic> = Vec::new();
    if options.check_contradictions {
        let mut live_non_test_usages: BTreeSet<String> = BTreeSet::new();
        if tech.exists {
            for p in &tech.importers {
                if !is_test_or_verification_path(p) {
                    live_non_test_usages.insert(p.clone());
                }
            }
            for r in &tech.references {
                if !is_test_or_verification_path(&r.path) {
                    live_non_test_usages.insert(r.path.clone());
                }
            }
        }
        let usage_vec: Vec<String> = live_non_test_usages.into_iter().collect();

        for note in &mem.notes {
            if note.fingerprint_status == FingerprintStatus::MissingTarget && note.time_state == "present" {
                let moved = lookup_move_candidates(root, options, &note.path, &mut move_cache);
                let summary = if moved.is_empty() {
                    format!(
                        "active (present) note {} references missing/deleted target {}",
                        note.id, note.path
                    )
                } else {
                    format!(
                        "active (present) note {} references moved target {} (candidate: {})",
                        note.id,
                        note.path,
                        moved.join(", ")
                    )
                };
                contradictions.push(make_diagnostic(
                    DiagnosticKind::Contradiction,
                    DiagnosticReason::ContradictionActiveNoteOnMissingTarget,
                    note.path.clone(),
                    vec![note.id.clone()],
                    Vec::new(),
                    moved,
                    summary,
                    confirmable,
                ));
            }

            if tech.exists
                && note.scope == NoteScope::Exact
                && note.time_state == "present"
                && !usage_vec.is_empty()
                && claims_unwired(&note.text)
            {
                contradictions.push(make_diagnostic(
                    DiagnosticKind::Contradiction,
                    DiagnosticReason::ContradictionNoteContradictsCode,
                    note.path.clone(),
                    vec![note.id.clone()],
                    Vec::new(),
                    usage_vec.clone(),
                    format!(
                        "present note {} claims {} is unwired, but live code references it from {}",
                        note.id,
                        note.path,
                        usage_vec.join(", ")
                    ),
                    confirmable,
                ));
            }
        }

        let mut by_path: BTreeMap<&str, Vec<&MemoryNote>> = BTreeMap::new();
        for note in &mem.notes {
            by_path.entry(note.path.as_str()).or_default().push(note);
        }

        for (path, group) in by_path {
            if group.len() < 2 {
                continue;
            }
            let polarities: Vec<Option<PolarityTriple>> = group
                .iter()
                .map(|n| if n.time_state == "present" { Some(note_polarities(&n.text)) } else { None })
                .collect();
            for i in 0..group.len() {
                for j in (i + 1)..group.len() {
                    let a = group[i];
                    let b = group[j];
                    let pair_ids = if a.id <= b.id {
                        vec![a.id.clone(), b.id.clone()]
                    } else {
                        vec![b.id.clone(), a.id.clone()]
                    };

                    if time_states_conflict(&a.time_state, &b.time_state) {
                        let (s1, s2) = if a.id <= b.id {
                            (&a.time_state, &b.time_state)
                        } else {
                            (&b.time_state, &a.time_state)
                        };
                        contradictions.push(make_diagnostic(
                            DiagnosticKind::Contradiction,
                            DiagnosticReason::ContradictionConflictingTimeStates,
                            path.to_string(),
                            pair_ids.clone(),
                            Vec::new(),
                            Vec::new(),
                            format!(
                                "conflicting time_state tags on {} ({}: {} vs {}: {})",
                                path, pair_ids[0], s1, pair_ids[1], s2
                            ),
                            confirmable,
                        ));
                    }

                    if let (Some(pa), Some(pb)) = (polarities[i], polarities[j]) {
                        if let Some(axis) = conflicting_polarities_axis(pa, pb) {
                            contradictions.push(make_diagnostic(
                                DiagnosticKind::Contradiction,
                                DiagnosticReason::ContradictionConflictingConclusions,
                                path.to_string(),
                                pair_ids,
                                Vec::new(),
                                Vec::new(),
                                format!(
                                    "conflicting {} between active notes on {}",
                                    axis.label(),
                                    path
                                ),
                                confirmable,
                            ));
                        }
                    }
                }
            }
        }

        contradictions.sort_by(|a, b| {
            (&a.target, &a.reason, &a.note_ids).cmp(&(&b.target, &b.reason, &b.note_ids))
        });
        contradictions.truncate(options.max_diagnostics);
    }

    // 3. Missing diagnostics: `implemented_in` without `verified_by`, and core public
    //    symbols/modules with 0 active code notes.
    let mut missing: Vec<Diagnostic> = Vec::new();
    if options.check_missing_verification {
        let mut impl_commits: Vec<String> = Vec::new();
        let mut impl_seen: HashSet<&str> = HashSet::new();
        let mut impl_evidence: BTreeSet<String> = BTreeSet::new();
        let mut has_verification = false;

        for rel in &tech.commit_relations {
            match rel.relation {
                CommitRelationKind::ImplementedIn => {
                    if impl_seen.insert(rel.commit.as_str()) {
                        impl_commits.push(rel.commit.clone());
                    }
                    impl_evidence.insert(rel.evidence_path.clone());
                }
                CommitRelationKind::VerifiedBy => {
                    has_verification = true;
                }
            }
        }

        if !impl_commits.is_empty() && !has_verification {
            let target_label = if bundles.target.is_empty() {
                "repository".to_string()
            } else {
                bundles.target.clone()
            };
            missing.push(make_diagnostic(
                DiagnosticKind::Missing,
                DiagnosticReason::MissingVerification,
                bundles.target.clone(),
                Vec::new(),
                impl_commits.clone(),
                impl_evidence.into_iter().collect(),
                format!(
                    "{} has {} implemented_in commit(s) with 0 verified_by test/verification commits",
                    target_label,
                    impl_commits.len()
                ),
                confirmable,
            ));
        }
    }

    if options.check_missing_notes && tech.exists {
        let covered_paths: HashSet<&str> = mem
            .notes
            .iter()
            .filter(|n| n.time_state != "past")
            .map(|n| n.path.as_str())
            .collect();

        match tech.target_kind {
            TargetKind::Symbol => {
                let f_path = tech.file_path.as_deref().unwrap_or("");
                if !is_test_or_verification_path(f_path) && tech.tests.is_empty() {
                    let source = load_source_text(root, tech.file_path.as_deref());
                    let target_sym = tech.symbols.iter().find(|s| s.path == bundles.target);
                    let is_pub = target_sym
                        .map(|s| is_public_symbol(s, tech.lang.as_deref(), source.as_deref()))
                        .unwrap_or(false);
                    let covered = covered_paths.contains(bundles.target.as_str())
                        || (!f_path.is_empty() && covered_paths.contains(f_path));
                    if is_pub && !covered {
                        missing.push(make_diagnostic(
                            DiagnosticKind::Missing,
                            DiagnosticReason::MissingSymbolNote,
                            bundles.target.clone(),
                            Vec::new(),
                            Vec::new(),
                            Vec::new(),
                            format!("public symbol {} has 0 active code notes", bundles.target),
                            confirmable,
                        ));
                    }
                }
            }
            TargetKind::File => {
                let f_path = bundles.target.as_str();
                let is_code_module = tech.lang.is_some()
                    && !is_test_or_verification_path(f_path)
                    && tech.tests.is_empty();
                if is_code_module && !covered_paths.contains(f_path) {
                    let source = load_source_text(root, Some(f_path));
                    let public_top: Vec<&TechnicalSymbol> = tech
                        .symbols
                        .iter()
                        .filter(|s| !s.name.contains('.'))
                        .filter(|s| is_public_symbol(s, tech.lang.as_deref(), source.as_deref()))
                        .collect();

                    if !public_top.is_empty() {
                        for sym in public_top {
                            if !covered_paths.contains(sym.path.as_str()) {
                                missing.push(make_diagnostic(
                                    DiagnosticKind::Missing,
                                    DiagnosticReason::MissingSymbolNote,
                                    sym.path.clone(),
                                    Vec::new(),
                                    Vec::new(),
                                    Vec::new(),
                                    format!("public symbol {} has 0 active code notes", sym.path),
                                    confirmable,
                                ));
                            }
                        }
                    } else {
                        let sym_prefix = format!("{f_path}#");
                        let has_any_sym_note = covered_paths.iter().any(|p| p.starts_with(&sym_prefix));
                        if !has_any_sym_note {
                            missing.push(make_diagnostic(
                                DiagnosticKind::Missing,
                                DiagnosticReason::MissingModuleNote,
                                f_path.to_string(),
                                Vec::new(),
                                Vec::new(),
                                Vec::new(),
                                format!("code module {} has 0 active code notes", f_path),
                                confirmable,
                            ));
                        }
                    }
                }
            }
            TargetKind::Folder => {
                let folder = bundles.target.as_str();
                if !folder.is_empty()
                    && !is_test_or_verification_path(folder)
                    && !covered_paths.contains(folder)
                {
                    let has_code_child = tech.children.iter().any(|c| {
                        c.kind == "folder"
                            || (lang_of(&c.path).is_some() && !is_test_or_verification_path(&c.path))
                    });
                    if has_code_child {
                        missing.push(make_diagnostic(
                            DiagnosticKind::Missing,
                            DiagnosticReason::MissingModuleNote,
                            folder.to_string(),
                            Vec::new(),
                            Vec::new(),
                            Vec::new(),
                            format!("module folder {} has 0 active code notes", folder),
                            confirmable,
                        ));
                    }
                }
            }
            TargetKind::Repo | TargetKind::Missing => {}
        }
    }

    missing.sort_by(|a, b| (&a.reason, &a.target).cmp(&(&b.reason, &b.target)));
    missing.truncate(options.max_diagnostics);

    Ok(CrossLayerDiagnostics {
        target: bundles.target.clone(),
        repo_id: bundles.repo_id.clone(),
        head: bundles.head.clone(),
        shallow: bundles.shallow,
        auto_confirmed: false,
        confirmable,
        read_only: true,
        stale,
        contradictions,
        missing,
    })
}

/// Query C2 dual bundles and compute read-only C3 cross-layer diagnostics (`stale`, `contradiction`, `missing`).
pub fn diagnose_target(
    root: &str,
    store: Option<&Store>,
    target: &str,
    options: &DiagnosticOptions,
) -> Result<CrossLayerDiagnostics, String> {
    let info = repo_info(root)?;
    let bundles = query_bundles(&info.root, store, target, &options.bundle)?;
    diagnose_bundles(Some(&info.root), &bundles, options)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn time_state_conflict_rules_separate_conflicts_from_planned_todos() {
        assert!(time_states_conflict("present", "past"));
        assert!(time_states_conflict("past", "present"));
        assert!(time_states_conflict("present", "alt"));
        assert!(time_states_conflict("past", "future"));
        assert!(!time_states_conflict("present", "present"));
        assert!(!time_states_conflict("present", "future"));
        assert!(!time_states_conflict("present", "vision"));
    }

    #[test]
    fn conclusion_polarity_detects_opposites_without_false_positives_on_normal_rules() {
        assert_eq!(
            conflicting_conclusion_axis("default-on and enabled", "must stay default-off"),
            Some(PolarityAxis::Activation)
        );
        assert_eq!(
            conflicting_conclusion_axis("기본 켬 유지", "기본 끔 상태 유지"),
            Some(PolarityAxis::Activation)
        );
        assert_eq!(
            conflicting_conclusion_axis("module is wired into bridge", "not wired yet"),
            Some(PolarityAxis::Wiring)
        );
        assert_eq!(
            conflicting_conclusion_axis("action is allowed", "action is forbidden"),
            Some(PolarityAxis::Policy)
        );
        // Mixed self-describing transition note is ignored instead of false-positiving.
        assert_eq!(
            conflicting_conclusion_axis("changed from default-off to default-on", "default-on"),
            None
        );
        // Normal complementary rules do not conflict.
        assert_eq!(
            conflicting_conclusion_axis("alpha must stay pure", "alpha must not mutate state"),
            None
        );
    }

    #[test]
    fn public_symbol_visibility_respects_language_rules() {
        let js_src = "export function pubFn() {}\nfunction privFn() {}\n";
        let js_pub = TechnicalSymbol {
            path: "a.mjs#pubFn".into(),
            name: "pubFn".into(),
            parent: "a.mjs".into(),
            line: 1,
            end_line: 1,
            fingerprint: "h1".into(),
        };
        let js_priv = TechnicalSymbol {
            path: "a.mjs#privFn".into(),
            name: "privFn".into(),
            parent: "a.mjs".into(),
            line: 2,
            end_line: 2,
            fingerprint: "h2".into(),
        };
        assert!(is_public_symbol(&js_pub, Some("js"), Some(js_src)));
        assert!(!is_public_symbol(&js_priv, Some("js"), Some(js_src)));

        let rs_src = "pub fn api() {}\npub(crate) fn internal() {}\nfn local() {}\n";
        let rs_pub = TechnicalSymbol {
            path: "a.rs#api".into(),
            name: "api".into(),
            parent: "a.rs".into(),
            line: 1,
            end_line: 1,
            fingerprint: "r1".into(),
        };
        let rs_crate = TechnicalSymbol {
            path: "a.rs#internal".into(),
            name: "internal".into(),
            parent: "a.rs".into(),
            line: 2,
            end_line: 2,
            fingerprint: "r2".into(),
        };
        let rs_priv = TechnicalSymbol {
            path: "a.rs#local".into(),
            name: "local".into(),
            parent: "a.rs".into(),
            line: 3,
            end_line: 3,
            fingerprint: "r3".into(),
        };
        assert!(is_public_symbol(&rs_pub, Some("rust"), Some(rs_src)));
        assert!(!is_public_symbol(&rs_crate, Some("rust"), Some(rs_src)));
        assert!(!is_public_symbol(&rs_priv, Some("rust"), Some(rs_src)));

        let py_pub = TechnicalSymbol {
            path: "m.py#run".into(),
            name: "run".into(),
            parent: "m.py".into(),
            line: 1,
            end_line: 1,
            fingerprint: "p1".into(),
        };
        let py_priv = TechnicalSymbol {
            path: "m.py#_helper".into(),
            name: "_helper".into(),
            parent: "m.py".into(),
            line: 2,
            end_line: 2,
            fingerprint: "p2".into(),
        };
        assert!(is_public_symbol(&py_pub, Some("python"), None));
        assert!(!is_public_symbol(&py_priv, Some("python"), None));
    }
}
