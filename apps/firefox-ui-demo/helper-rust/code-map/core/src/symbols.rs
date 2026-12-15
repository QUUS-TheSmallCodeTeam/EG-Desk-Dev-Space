//! Symbols with exact line spans from tree-sitter (design §14.5, owner decision 2026-11-29: tree-sitter).
//!
//! Same naming as the Python v0 (plugins/code-map/code_map/scan.py): top-level declarations by name, members of a
//! top-level class (or of a Rust impl) as `Type.member` with the type as parent. The fingerprint is the same rule as
//! the Python `span_hash`: sha1 over the span's lines with trailing whitespace removed, each followed by a newline; a
//! class leaves out its members' lines, so editing one method leaves the class and the other methods unchanged.

use std::collections::HashSet;
use tree_sitter::{Language, Node, Parser};

/// Python v0 kept 400; the main EG-Desk runtime file alone has more than 400 methods (h2 parity check).
pub const MAX_SYMBOLS_PER_FILE: usize = 1000;
/// A declaration that starts this far into its line sits in minified or generated code (names like `$o`): no symbol.
pub const MAX_START_COLUMN: usize = 200;
const MAX_AST_DEPTH: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Symbol {
    pub name: String,
    /// 1-based first line
    pub line: usize,
    /// 1-based last line (inclusive)
    pub end: usize,
    /// the enclosing type for a member, else None
    pub parent: Option<String>,
    pub hash: String,
}

fn language_for(lang: &str, path: &str) -> Option<Language> {
    match lang {
        "js" => Some(tree_sitter_javascript::LANGUAGE.into()),
        "ts" if path.to_ascii_lowercase().ends_with(".tsx") => Some(tree_sitter_typescript::LANGUAGE_TSX.into()),
        "ts" => Some(tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into()),
        "python" => Some(tree_sitter_python::LANGUAGE.into()),
        "rust" => Some(tree_sitter_rust::LANGUAGE.into()),
        _ => None,
    }
}

/// Whether tree-sitter handles this language (the others keep the regex rules of scan.rs).
pub fn supported(lang: &str) -> bool {
    matches!(lang, "js" | "ts" | "python" | "rust")
}

/// 0-based (first, last) rows of a node, the last row inclusive.
fn rows(node: Node) -> (usize, usize) {
    let start = node.start_position().row;
    let end = node.end_position();
    let last = if end.column == 0 && end.row > start { end.row - 1 } else { end.row };
    (start, last)
}

pub fn span_hash(lines: &[&str], first: usize, last: usize, skip: &[(usize, usize)]) -> String {
    let mut digest = sha1_smol::Sha1::new();
    let last = last.min(lines.len().saturating_sub(1));
    for (i, line) in lines.iter().enumerate().take(last + 1).skip(first) {
        if skip.iter().any(|&(a, b)| a <= i && i <= b) {
            continue;
        }
        digest.update(line.trim_end().as_bytes());
        digest.update(b"\n");
    }
    digest.digest().to_string()
}

fn text<'a>(node: Node, src: &'a [u8]) -> &'a str {
    node.utf8_text(src).unwrap_or("")
}

fn name_of<'a>(node: Node, field: &str, src: &'a [u8]) -> Option<&'a str> {
    let n = node.child_by_field_name(field)?;
    let t = text(n, src);
    let ok = !t.is_empty() && t.chars().next().map(|c| c.is_alphabetic() || c == '_' || c == '$').unwrap_or(false)
        && t.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '$');
    if ok { Some(t) } else { None }
}

struct Out<'s> {
    lines: Vec<&'s str>,
    src: &'s [u8],
    lang: &'s str,
    found: Vec<Symbol>,
    seen: HashSet<String>,
}

impl<'s> Out<'s> {
    fn push(&mut self, name: String, node: Node, parent: Option<String>, skip: &[(usize, usize)]) {
        if self.found.len() >= MAX_SYMBOLS_PER_FILE || node.start_position().column > MAX_START_COLUMN || !self.seen.insert(name.clone()) {
            return;
        }
        let (first, last) = rows(node);
        let hash = span_hash(&self.lines, first, last, skip);
        self.found.push(Symbol { name, line: first + 1, end: last + 1, parent, hash });
    }

    /// A top-level declaration (exported says whether it sat inside an export statement).
    fn top(&mut self, node: Node, exported: bool, depth: usize) {
        if depth >= MAX_AST_DEPTH {
            return;
        }
        match (self.lang, node.kind()) {
            ("js" | "ts", "export_statement") => {
                let mut handled = false;
                for field in ["declaration", "value"] {
                    if let Some(inner) = node.child_by_field_name(field) {
                        self.top(inner, true, depth + 1);
                        handled = true;
                    }
                }
                if !handled {
                    let mut cursor = node.walk();
                    let kids: Vec<Node> = node.named_children(&mut cursor).collect();
                    for kid in kids {
                        self.top(kid, true, depth + 1);
                    }
                }
            }
            ("js" | "ts", "function_declaration" | "generator_function_declaration" | "function" | "function_expression") => {
                if let Some(name) = name_of(node, "name", self.src) {
                    self.push(name.to_string(), node, None, &[]);
                }
            }
            ("js" | "ts", "class_declaration" | "abstract_class_declaration" | "class") => {
                if let Some(name) = name_of(node, "name", self.src).map(str::to_string) {
                    let members = self.js_members(node, &name);
                    let skip: Vec<(usize, usize)> = members.iter().map(|(_, n)| rows(*n)).collect();
                    self.push(name.clone(), node, None, &skip);
                    for (member, member_node) in members {
                        self.push(format!("{name}.{member}"), member_node, Some(name.clone()), &[]);
                    }
                }
            }
            ("js" | "ts", "lexical_declaration" | "variable_declaration") => {
                let mut cursor = node.walk();
                let declarators: Vec<Node> = node.named_children(&mut cursor).filter(|n| n.kind() == "variable_declarator").collect();
                for declarator in declarators {
                    let function_valued = declarator
                        .child_by_field_name("value")
                        .map(|v| matches!(v.kind(), "arrow_function" | "function_expression" | "function" | "generator_function"))
                        .unwrap_or(false);
                    if exported || function_valued {
                        if let Some(name) = name_of(declarator, "name", self.src) {
                            let span = if exported { node } else { declarator };
                            self.push(name.to_string(), span, None, &[]);
                        }
                    }
                }
            }
            // A declaration file (.d.ts, .d.mts) or an overload: `export function f(a: T): U;` has no body.
            ("ts", "function_signature") => {
                if let Some(name) = name_of(node, "name", self.src) {
                    self.push(name.to_string(), node, None, &[]);
                }
            }
            ("ts", "ambient_declaration") => {
                let mut cursor = node.walk();
                let kids: Vec<Node> = node.named_children(&mut cursor).collect();
                for kid in kids {
                    self.top(kid, exported, depth + 1);
                }
            }
            ("ts", "interface_declaration" | "type_alias_declaration" | "enum_declaration") if exported => {
                if let Some(name) = name_of(node, "name", self.src) {
                    self.push(name.to_string(), node, None, &[]);
                }
            }
            ("python", "decorated_definition") => {
                if let Some(inner) = node.child_by_field_name("definition") {
                    self.top(inner, exported, depth + 1);
                }
            }
            ("python", "function_definition") => {
                if let Some(name) = name_of(node, "name", self.src) {
                    self.push(name.to_string(), node, None, &[]);
                }
            }
            ("python", "class_definition") => {
                if let Some(name) = name_of(node, "name", self.src).map(str::to_string) {
                    let members = self.py_members(node);
                    let skip: Vec<(usize, usize)> = members.iter().map(|(_, n)| rows(*n)).collect();
                    self.push(name.clone(), node, None, &skip);
                    for (member, member_node) in members {
                        self.push(format!("{name}.{member}"), member_node, Some(name.clone()), &[]);
                    }
                }
            }
            ("rust", "function_item" | "struct_item" | "enum_item" | "trait_item" | "union_item" | "type_item") => {
                if let Some(name) = name_of(node, "name", self.src) {
                    self.push(name.to_string(), node, None, &[]);
                }
            }
            ("rust", "impl_item") => {
                let Some(ty) = node.child_by_field_name("type") else { return };
                let ty_name = match ty.kind() {
                    "generic_type" => ty.child_by_field_name("type").map(|t| text(t, self.src).to_string()),
                    "type_identifier" => Some(text(ty, self.src).to_string()),
                    _ => None,
                };
                let (Some(ty_name), Some(body)) = (ty_name, node.child_by_field_name("body")) else { return };
                let mut cursor = body.walk();
                let fns: Vec<Node> = body.named_children(&mut cursor).filter(|n| n.kind() == "function_item").collect();
                for f in fns {
                    if let Some(name) = name_of(f, "name", self.src) {
                        self.push(format!("{ty_name}.{name}"), f, Some(ty_name.clone()), &[]);
                    }
                }
            }
            _ => {}
        }
    }

    fn js_members<'t>(&self, class: Node<'t>, _class_name: &str) -> Vec<(String, Node<'t>)> {
        let Some(body) = class.child_by_field_name("body") else { return vec![] };
        let mut out = vec![];
        let mut cursor = body.walk();
        for member in body.named_children(&mut cursor) {
            let name = match member.kind() {
                "method_definition" | "abstract_method_signature" | "method_signature" => {
                    member.child_by_field_name("name").filter(|n| n.kind() == "property_identifier").map(|n| text(n, self.src).to_string())
                }
                "field_definition" | "public_field_definition" => {
                    let value_is_function = member
                        .child_by_field_name("value")
                        .map(|v| matches!(v.kind(), "arrow_function" | "function_expression" | "function"))
                        .unwrap_or(false);
                    let name_node = member.child_by_field_name("property").or_else(|| member.child_by_field_name("name"));
                    if value_is_function {
                        name_node.filter(|n| n.kind() == "property_identifier").map(|n| text(n, self.src).to_string())
                    } else {
                        None
                    }
                }
                _ => None,
            };
            if let Some(name) = name {
                if !out.iter().any(|(n, _)| n == &name) {
                    out.push((name, member));
                }
            }
        }
        out
    }

    fn py_members<'t>(&self, class: Node<'t>) -> Vec<(String, Node<'t>)> {
        let Some(body) = class.child_by_field_name("body") else { return vec![] };
        let mut out = vec![];
        let mut cursor = body.walk();
        for member in body.named_children(&mut cursor) {
            let def = match member.kind() {
                "function_definition" => Some(member),
                "decorated_definition" => member.child_by_field_name("definition").filter(|d| d.kind() == "function_definition"),
                _ => None,
            };
            if let Some(def) = def {
                if let Some(name) = name_of(def, "name", self.src) {
                    if !out.iter().any(|(n, _): &(String, Node)| n == name) {
                        out.push((name.to_string(), def));
                    }
                }
            }
        }
        out
    }
}

/// Symbols of one file, ordered by line; None when tree-sitter does not handle the language or cannot parse it.
pub fn extract(source: &str, lang: &str, path: &str) -> Option<Vec<Symbol>> {
    let language = language_for(lang, path)?;
    let mut parser = Parser::new();
    parser.set_language(&language).ok()?;
    let tree = parser.parse(source, None)?;
    let root = tree.root_node();
    let mut out = Out { lines: source.split('\n').collect(), src: source.as_bytes(), lang, found: vec![], seen: HashSet::new() };
    let mut cursor = root.walk();
    let tops: Vec<Node> = root.named_children(&mut cursor).collect();
    for node in tops {
        out.top(node, false, 0);
    }
    let mut found = out.found;
    // A Rust impl can be for a type defined in another file: then its methods hang off the file, not a missing node.
    let tops: HashSet<String> = found.iter().filter(|s| s.parent.is_none()).map(|s| s.name.clone()).collect();
    for s in found.iter_mut() {
        if s.parent.as_ref().map(|p| !tops.contains(p)).unwrap_or(false) {
            s.parent = None;
        }
    }
    found.sort_by(|a, b| (a.line, &a.name).cmp(&(b.line, &b.name)));
    found.truncate(MAX_SYMBOLS_PER_FILE);
    Some(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(found: &[Symbol]) -> Vec<(String, usize, usize, Option<String>)> {
        found.iter().map(|s| (s.name.clone(), s.line, s.end, s.parent.clone())).collect()
    }

    #[test]
    fn python_classes_methods_and_spans() {
        let src = "class Store:\n    \"\"\"Notes live here.\"\"\"\n\n    def add_note(self, text):\n        return text.strip()\n\n    async def get_note(self, i):\n        return i\n\n\ndef helper():\n    return 1\n";
        let found = extract(src, "python", "pkg/store.py").unwrap();
        assert_eq!(
            names(&found),
            vec![
                ("Store".into(), 1, 8, None),
                ("Store.add_note".into(), 4, 5, Some("Store".into())),
                ("Store.get_note".into(), 7, 8, Some("Store".into())),
                ("helper".into(), 11, 12, None),
            ]
        );
        // editing one method changes only that method's fingerprint
        let edited = src.replace("return text.strip()", "return text.strip().lower()");
        let after = extract(&edited, "python", "pkg/store.py").unwrap();
        let hash = |v: &[Symbol], n: &str| v.iter().find(|s| s.name == n).unwrap().hash.clone();
        assert_ne!(hash(&found, "Store.add_note"), hash(&after, "Store.add_note"));
        assert_eq!(hash(&found, "Store.get_note"), hash(&after, "Store.get_note"));
        assert_eq!(hash(&found, "Store"), hash(&after, "Store"), "a class leaves out its methods");
    }

    #[test]
    fn javascript_exports_classes_members_and_function_consts() {
        let src = "import { bee } from './b.mjs'\nexport function alpha() { return bee() }\nexport const BETA = 1\nconst host = url => url\nconst plain = 3\nexport class Cart {\n  constructor() {\n    this.items = []\n  }\n\n  add(item) {\n    this.items.push(item)\n  }\n\n  static empty() { return new Cart() }\n\n  total = () => this.items.length\n  #secret() {}\n}\n";
        let found = extract(src, "js", "src/cart.mjs").unwrap();
        let got: Vec<String> = found.iter().map(|s| s.name.clone()).collect();
        assert_eq!(got, vec!["alpha", "BETA", "host", "Cart", "Cart.constructor", "Cart.add", "Cart.empty", "Cart.total"]);
        let add = found.iter().find(|s| s.name == "Cart.add").unwrap();
        assert_eq!((add.line, add.end, add.parent.as_deref()), (11, 13, Some("Cart")));
    }

    #[test]
    fn rust_items_and_impl_methods() {
        let src = "pub struct Store { n: u32 }\n\nimpl Store {\n    pub fn add(&mut self) {\n        self.n += 1;\n    }\n}\n\nfn helper() -> u32 { 1 }\n";
        let found = extract(src, "rust", "src/lib.rs").unwrap();
        assert_eq!(
            names(&found),
            vec![("Store".into(), 1, 1, None), ("Store.add".into(), 4, 6, Some("Store".into())), ("helper".into(), 9, 9, None)]
        );
    }

    #[test]
    fn typescript_interfaces_when_exported() {
        let src = "export interface Shape { area(): number }\ninterface Hidden { x: number }\nexport type Id = string\nexport abstract class Base {\n  abstract run(): void\n  go() { return 1 }\n}\n";
        let found = extract(src, "ts", "src/a.ts").unwrap();
        let got: Vec<String> = found.iter().map(|s| s.name.clone()).collect();
        assert_eq!(got, vec!["Shape", "Id", "Base", "Base.run", "Base.go"]);
        let dts = "export function parse(value: unknown): string | null;\nexport declare const LIMIT: number;\ndeclare function hidden(): void;\n";
        let got: Vec<String> = extract(dts, "ts", "src/a.d.mts").unwrap().into_iter().map(|s| s.name).collect();
        assert_eq!(got, vec!["parse", "LIMIT", "hidden"]);
    }

    #[test]
    fn minified_code_and_strings_give_no_symbols() {
        let filler = "x".repeat(250);
        let src = format!("const {filler} = 1;function inner(){{}}class Late{{a(){{}}}}\nconst page = `\nfunction notCode() {{}}\n`\n");
        let found = extract(&src, "js", "vendor/app.min.js").unwrap();
        assert!(found.is_empty(), "{found:?}");
    }

    #[test]
    fn span_hash_matches_the_python_rule() {
        // python: hashlib.sha1(b"a\nb\n").hexdigest(); trailing whitespace is dropped, line "c" is outside the span
        assert_eq!(span_hash(&["a  ", "b", "c"], 0, 1, &[]), "05dec960e24d918b8a73a1c53bcbbaac2ee5c2e0");
        // a skipped range (a class's members) leaves its lines out
        assert_eq!(span_hash(&["a", "x", "b"], 0, 2, &[(1, 1)]), "05dec960e24d918b8a73a1c53bcbbaac2ee5c2e0");
    }
}
