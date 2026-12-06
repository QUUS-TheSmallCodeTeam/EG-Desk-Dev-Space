//! Precise symbol, line-range, and blob code anchors over immutable git commits (design §10.2, §10.6 C0, §14.7).
//! Lookup and move tracking are read-only observations: they never auto-confirm anchors, never confirm in shallow
//! clones, and never mutate `map.sqlite`, `ontology.sqlite`, or exports.

use crate::store::Edge;
use regex::Regex;
use std::sync::OnceLock;

/// What a caller wants to anchor inside a committed tree.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum AnchorSelector {
    /// Whole file, tracked by its git blob OID.
    File { path: String },
    /// Named symbol inside a parsed file (`path#symbol` or `path#Class.method`).
    Symbol { path: String, symbol: String },
    /// 1-based inclusive line range (`path#L<start>-L<end>` or `path#L<line>`).
    Lines { path: String, start_line: usize, end_line: usize },
}

fn validate_path(raw: &str) -> Result<String, String> {
    static DRIVE: OnceLock<Regex> = OnceLock::new();
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Err("anchor path must not be empty".into());
    }
    if trimmed.contains('#') || trimmed.bytes().any(|b| b == 0 || b == b'\r' || b == b'\n') {
        return Err("anchor path contains forbidden characters".into());
    }
    if trimmed.starts_with('/')
        || trimmed.starts_with('~')
        || DRIVE.get_or_init(|| Regex::new(r"^[A-Za-z]:").unwrap()).is_match(&trimmed)
    {
        return Err("anchor path must be relative to the repository root".into());
    }
    if trimmed.ends_with('/') {
        return Err("anchor path must name a file, not a directory".into());
    }
    let mut s = trimmed.as_str();
    while let Some(rest) = s.strip_prefix("./") {
        s = rest;
    }
    if s.is_empty() || s == "." {
        return Err("anchor path must name a file".into());
    }
    for comp in s.split('/') {
        if comp.is_empty() || comp == "." || comp == ".." {
            return Err("anchor path must stay normalized inside the repository".into());
        }
    }
    Ok(s.to_string())
}

fn validate_symbol(raw: &str) -> Result<String, String> {
    static IDENT: OnceLock<Regex> = OnceLock::new();
    let s = raw.trim();
    if !IDENT.get_or_init(|| Regex::new(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$").unwrap()).is_match(s) {
        return Err("symbol after # must be an identifier, or Class.method".into());
    }
    Ok(s.to_string())
}

fn parse_line_fragment(frag: &str) -> Option<Result<(usize, usize), String>> {
    let rest = frag.strip_prefix('L')?;
    if !rest.as_bytes().first().map(u8::is_ascii_digit).unwrap_or(false) {
        return None;
    }
    let parse_num = |s: &str| -> Result<usize, String> {
        if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!("invalid line number in fragment #{frag}"));
        }
        let n: usize = s.parse().map_err(|_| format!("line number out of range in #{frag}"))?;
        if n == 0 {
            return Err("line numbers are 1-based".into());
        }
        Ok(n)
    };
    if let Some((a, b)) = rest.split_once('-') {
        let b = b.strip_prefix('L').unwrap_or(b);
        let start = match parse_num(a) {
            Ok(v) => v,
            Err(e) => return Some(Err(e)),
        };
        let end = match parse_num(b) {
            Ok(v) => v,
            Err(e) => return Some(Err(e)),
        };
        if end < start {
            return Some(Err(format!("end line ({end}) must be >= start line ({start})")));
        }
        Some(Ok((start, end)))
    } else {
        Some(parse_num(rest).map(|n| (n, n)))
    }
}

impl AnchorSelector {
    pub fn file(path: &str) -> Result<Self, String> {
        Ok(Self::File { path: validate_path(path)? })
    }

    pub fn symbol(path: &str, symbol: &str) -> Result<Self, String> {
        Ok(Self::Symbol { path: validate_path(path)?, symbol: validate_symbol(symbol)? })
    }

    pub fn lines(path: &str, start_line: usize, end_line: usize) -> Result<Self, String> {
        if start_line == 0 {
            return Err("line numbers are 1-based".into());
        }
        if end_line < start_line {
            return Err(format!("end line ({end_line}) must be >= start line ({start_line})"));
        }
        Ok(Self::Lines { path: validate_path(path)?, start_line, end_line })
    }

    /// Parse `path`, `path#symbol`, `path#Class.method`, `path#L<n>`, or `path#L<start>-L<end>`.
    pub fn parse(spec: &str) -> Result<Self, String> {
        let trimmed = spec.trim();
        let Some((file_part, frag)) = trimmed.split_once('#') else {
            return Self::file(trimmed);
        };
        let path = validate_path(file_part)?;
        if frag.is_empty() || frag.contains('#') {
            return Err("anchor fragment after # is invalid".into());
        }
        if let Some(range) = parse_line_fragment(frag) {
            let (start_line, end_line) = range?;
            return Ok(Self::Lines { path, start_line, end_line });
        }
        Ok(Self::Symbol { path, symbol: validate_symbol(frag)? })
    }

    pub fn path(&self) -> &str {
        match self {
            Self::File { path } | Self::Symbol { path, .. } | Self::Lines { path, .. } => path,
        }
    }

    pub fn spec(&self) -> String {
        match self {
            Self::File { path } => path.clone(),
            Self::Symbol { path, symbol } => format!("{path}#{symbol}"),
            Self::Lines { path, start_line, end_line } => format!("{path}#L{start_line}-L{end_line}"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum AnchorKind {
    Blob,
    Symbol,
    Lines,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum AnchorTarget {
    /// Whole-file anchor backed by git blob OID.
    Blob {
        size: usize,
        /// Number of lines when text within parse limit; None for binary or oversized blobs.
        line_count: Option<usize>,
    },
    /// Symbol anchor with exact 1-based inclusive line span and symbol span fingerprint.
    Symbol {
        name: String,
        parent: Option<String>,
        start_line: usize,
        end_line: usize,
        symbol_hash: String,
    },
    /// 1-based inclusive line-range anchor with span fingerprint.
    Lines {
        start_line: usize,
        end_line: usize,
        span_hash: String,
    },
}

/// Immutable, precise code anchor resolved at a specific git commit.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct CodeAnchor {
    /// Stable repository id (first commit hash; smallest when merged). None in a shallow clone or empty repo.
    pub repo_id: Option<String>,
    /// True if the repository is a shallow clone (confirmation forbidden per design §14.7).
    pub shallow: bool,
    /// Full 40-char commit OID where this anchor was resolved.
    pub commit: String,
    /// Repository-relative POSIX path.
    pub path: String,
    /// Git blob OID of the file at `commit`.
    pub blob: String,
    /// Precise target detail (Blob, Symbol with span+hash, or Lines with span+hash).
    pub target: AnchorTarget,
}

impl CodeAnchor {
    pub fn kind(&self) -> AnchorKind {
        match self.target {
            AnchorTarget::Blob { .. } => AnchorKind::Blob,
            AnchorTarget::Symbol { .. } => AnchorKind::Symbol,
            AnchorTarget::Lines { .. } => AnchorKind::Lines,
        }
    }

    pub fn fingerprint(&self) -> &str {
        match &self.target {
            AnchorTarget::Blob { .. } => &self.blob,
            AnchorTarget::Symbol { symbol_hash, .. } => symbol_hash,
            AnchorTarget::Lines { span_hash, .. } => span_hash,
        }
    }

    pub fn line_range(&self) -> Option<(usize, usize)> {
        match self.target {
            AnchorTarget::Blob { .. } => None,
            AnchorTarget::Symbol { start_line, end_line, .. } | AnchorTarget::Lines { start_line, end_line, .. } => Some((start_line, end_line)),
        }
    }

    pub fn symbol_name(&self) -> Option<&str> {
        match &self.target {
            AnchorTarget::Symbol { name, .. } => Some(name),
            _ => None,
        }
    }

    pub fn selector(&self) -> AnchorSelector {
        match &self.target {
            AnchorTarget::Blob { .. } => AnchorSelector::File { path: self.path.clone() },
            AnchorTarget::Symbol { name, .. } => AnchorSelector::Symbol { path: self.path.clone(), symbol: name.clone() },
            AnchorTarget::Lines { start_line, end_line, .. } => AnchorSelector::Lines {
                path: self.path.clone(),
                start_line: *start_line,
                end_line: *end_line,
            },
        }
    }

    pub fn canonical_uri(&self) -> String {
        let prefix = self.repo_id.as_deref().unwrap_or("shallow");
        format!("{prefix}@{}:{}", self.commit, self.selector().spec())
    }

    /// Guard enforcing design §14.7: shallow clones and repos without a stable repo_id cannot confirm anchors.
    /// Returning `Ok(())` only indicates eligibility; code-map never auto-confirms anchors.
    pub fn confirmation_eligibility(&self) -> Result<(), String> {
        if self.shallow {
            return Err("shallow clone cannot confirm anchors (run git fetch --unshallow)".into());
        }
        if self.repo_id.is_none() {
            return Err("repository without stable repo_id cannot confirm anchors".into());
        }
        Ok(())
    }
}

/// Result of resolving an anchor at one commit through `CommitCache`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedAnchor {
    pub commit: String,
    pub anchor: Option<CodeAnchor>,
    pub cache_hit: bool,
    pub invalidated_commit: Option<String>,
    /// Always false: lookup never auto-confirms.
    pub auto_confirmed: bool,
    /// False in shallow clones or when repo_id is missing.
    pub confirmable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum AnchorStatus {
    /// Identical path, blob, and target (same commit or unchanged file across commits).
    Exact,
    /// File blob changed, but the anchored symbol or line span still matches its exact fingerprint.
    FingerprintMatched,
    /// Target still exists at the same path (and range is in bounds), but its blob/fingerprint changed.
    Changed,
    /// Target disappeared from original path and uniquely matched a moved destination (evidence only).
    Moved,
    /// Target disappeared from original path and has ambiguous or modified move candidates (suggestions only).
    MoveCandidate,
    /// Target disappeared (file/symbol removed or line range out of bounds) with no move match.
    Broken,
}

/// Result of checking a previously resolved `CodeAnchor` against another commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnchorCheck {
    pub original: CodeAnchor,
    pub target_commit: String,
    pub status: AnchorStatus,
    pub resolved: Option<CodeAnchor>,
    pub move_edges: Vec<Edge>,
    /// Always false: check never auto-confirms an anchor or migrates notes.
    pub auto_confirmed: bool,
    /// False in shallow clones or when repo_id is missing (shallow clone confirmation forbidden).
    pub confirmable: bool,
    /// Whether the target commit lookup was satisfied from cache.
    pub cache_hit: bool,
    pub invalidated_commit: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selector_parses_and_round_trips() {
        assert_eq!(AnchorSelector::parse("./src/a.mjs").unwrap(), AnchorSelector::File { path: "src/a.mjs".into() });
        assert_eq!(
            AnchorSelector::parse("src/a.mjs#Store.add_note").unwrap(),
            AnchorSelector::Symbol { path: "src/a.mjs".into(), symbol: "Store.add_note".into() }
        );
        assert_eq!(
            AnchorSelector::parse("README.md#L3").unwrap(),
            AnchorSelector::Lines { path: "README.md".into(), start_line: 3, end_line: 3 }
        );
        assert_eq!(
            AnchorSelector::parse("README.md#L3-L8").unwrap(),
            AnchorSelector::Lines { path: "README.md".into(), start_line: 3, end_line: 8 }
        );
        assert_eq!(
            AnchorSelector::parse("src/a.mjs#LineItem").unwrap(),
            AnchorSelector::Symbol { path: "src/a.mjs".into(), symbol: "LineItem".into() }
        );
        for sel in [
            AnchorSelector::file("src/a.mjs").unwrap(),
            AnchorSelector::symbol("src/a.mjs", "alpha").unwrap(),
            AnchorSelector::lines("README.md", 2, 5).unwrap(),
        ] {
            assert_eq!(AnchorSelector::parse(&sel.spec()).unwrap(), sel);
        }
    }
}
