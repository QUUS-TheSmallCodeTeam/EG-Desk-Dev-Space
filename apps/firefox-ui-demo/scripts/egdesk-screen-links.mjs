// Screen element -> other code files (round m, lane L202). Static and deterministic, general rules only (no per-case entries).
// Adds `links: [{ file, symbol, via }]` to a map element when it has any. Used by buildScreenMap({ fileLinks: true }).
//
// Rules (a link always points at a file other than the element's own):
//   handler   a function the element's own statement calls or hands over (onclick: fn, addEventListener('x', fn), fn(...)) that is an import binding
//             or a function defined in exactly one other file
//   constant  an imported constant or namespace read in the element's statement (labels, text, class names kept in another module)
//   import    an import binding the element's innermost drawing function uses (function at most FN_LINES lines), then, one step further (depth 2),
//             the bindings the imported function itself uses
//   token     another file that spells the element's class, id, testid or static aria-label string (a CSS rule, a style constant), if few files do
// Limits: LINK_LIMITS.perElement links per element, LINK_LIMITS.perArea distinct link files per area (area = file::outermost drawing function,
// the key the decision step uses), LINK_LIMITS.perAreaCandidates distinct (file, symbol) link candidates per area; files and candidates linked by most of the
// area's elements are kept first.
import path from 'node:path'

export const LINK_LIMITS = Object.freeze({ perElement: 6, perArea: 12, perAreaCandidates: 30, fnLines: 80, depth2Lines: 150, stmtLines: 12, tokenFiles: 3, tokenGenericFiles: 6, minToken: 4 })

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'else', 'typeof', 'await', 'async', 'new', 'void', 'delete', 'super', 'this', 'const', 'let', 'var', 'true', 'false', 'null', 'undefined', 'in', 'of', 'el', 'h', 'create', 'document', 'window', 'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Promise', 'Set', 'Map', 'Date', 'Error', 'ChromeUtils'])
const RANK = { handler: 0, constant: 1, import: 2, token: 3, 'import-2': 4 }
const VIA = {
  handler: 'handler or helper this element calls',
  constant: 'constant this element reads',
  import: 'imported by the drawing function',
  token: 'spells the same class, id or label',
  'import-2': 'imported by an imported function',
}
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const idents = text => {
  const out = []
  for (const m of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?:\s*\.\s*([A-Za-z_$][\w$]*))?/g)) if (!KEYWORDS.has(m[1])) out.push([m[1], m[2] ?? null])
  return out
}

// import bindings of one file: local name -> { file, name } (name '*' for a namespace). Specifiers are matched to scanned files
// by relative path (import ... from './X.mjs') or, for ChromeUtils.importESModule('chrome://.../X.sys.mjs'), by a unique base name.
export function importBindings(file, text, resolve) {
  const out = new Map()
  const put = (local, spec, name) => { const f = resolve(file, spec); if (f && local) out.set(local, { file: f, name }) }
  for (const m of text.matchAll(/(?:^|[;\n])[ \t]*import\b([^'"\n;]*?)\bfrom[ \t]*['"]([^'"]+)['"]/g)) {
    const head = m[1].trim(), spec = m[2]
    const ns = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(head)
    if (ns) put(ns[1], spec, '*')
    const braces = /\{([^}]*)\}/.exec(head)
    if (braces) for (const part of braces[1].split(',')) { const mm = /^\s*([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(part); if (mm) put(mm[2] ?? mm[1], spec, mm[1]) }
    const def = /^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(head)
    if (def) put(def[1], spec, 'default')
  }
  for (const m of text.matchAll(/(?:const|let|var)\s+(?:\{([^}]*)\}|([A-Za-z_$][\w$]*))\s*=\s*ChromeUtils\.importESModule\(\s*['"`]([^'"`]+)['"`]/g)) {
    if (m[2]) put(m[2], m[3], '*')
    else for (const part of m[1].split(',')) { const mm = /^\s*([A-Za-z_$][\w$]*)(?:\s*:\s*([A-Za-z_$][\w$]*))?\s*$/.exec(part); if (mm) put(mm[2] ?? mm[1], m[3], mm[1]) }
  }
  return out
}

export function addScreenLinks({ files, cssFiles = [], fileInfo, read, elements, statementText, limits: over = {} }) {
  const L = { ...LINK_LIMITS, ...over }
  const fileByNfc = new Map(files.map(f => [f.normalize('NFC'), f]))
  const byBase = new Map()
  for (const f of files) { const b = path.posix.basename(f).normalize('NFC'); (byBase.get(b) ?? byBase.set(b, []).get(b)).push(f) }
  const resolve = (from, spec) => {
    const cleanSpec = String(spec).split(/[?#]/)[0].normalize('NFC')
    if (cleanSpec.startsWith('.')) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(from.normalize('NFC')), cleanSpec))
      for (const c of [base, base + '.mjs', base + '.js']) { const hit = fileByNfc.get(c); if (hit) return hit }
      return null
    }
    const hit = byBase.get(path.posix.basename(cleanSpec))
    return hit && hit.length === 1 ? hit[0] : null
  }
  const bindings = new Map()
  for (const f of files) bindings.set(f, importBindings(f, fileInfo.get(f).lines.join('\n'), resolve))
  const fnDefs = new Map() // function name -> [{ file, span }]
  for (const f of files) for (const sp of fileInfo.get(f).spans) (fnDefs.get(sp.name) ?? fnDefs.set(sp.name, []).get(sp.name)).push({ file: f, span: sp })
  const spanOf = (file, name) => fileInfo.get(file)?.spans.find(s => s.name === name) ?? null

  // a name in `file` -> the other file (and symbol) it stands for, through an import binding or a function defined in exactly one other file
  const target = (file, name, member) => {
    const b = bindings.get(file)?.get(name)
    if (b) return { file: b.file, symbol: b.name === '*' ? (member || path.posix.basename(b.file)) : b.name === 'default' ? name : b.name, binding: b }
    const defs = fnDefs.get(name)
    if (defs && defs.length === 1 && defs[0].file !== file && !defs.some(d => d.file === file) && name.length >= 5) return { file: defs[0].file, symbol: name, binding: null }
    return null
  }
  const depth2 = (t, out, push) => {
    if (!t || t.file === undefined) return
    const sp = spanOf(t.file, t.symbol)
    if (!sp || sp.end - sp.start > L.depth2Lines) return
    const { lines } = fileInfo.get(t.file)
    const b2 = bindings.get(t.file)
    for (const [name, member] of idents(lines.slice(sp.start, sp.end + 1).join('\n'))) {
      const bb = b2?.get(name)
      if (bb && bb.file !== t.file) push({ file: bb.file, symbol: bb.name === '*' ? (member || path.posix.basename(bb.file)) : bb.name, rule: 'import-2' })
    }
  }

  // token index: hyphenated or long words of every file (+ css) -> files; static aria-labels by phrase
  const wordFiles = new Map()
  const texts = new Map()
  for (const f of [...files, ...cssFiles]) {
    const text = f.endsWith('.css') ? read(f) : fileInfo.get(f).lines.join('\n')
    texts.set(f, text)
    const seen = new Set(text.match(/[A-Za-z][\w-]{3,}/g) ?? [])
    for (const w of seen) (wordFiles.get(w) ?? wordFiles.set(w, new Set()).get(w)).add(f)
  }
  const lineOf = (text, needle) => { const i = text.indexOf(needle); return i < 0 ? -1 : text.slice(0, i).split('\n').length - 1 }
  const tokenLinks = el => {
    const tokens = new Set()
    for (const c of String(el.class ?? '').split(/\s+/)) if (c.length >= L.minToken) tokens.add(c)
    for (const v of [el.domId, el.testid]) if (typeof v === 'string' && v.length >= L.minToken && /^[\w-]+$/.test(v)) tokens.add(v)
    const out = []
    for (const t of [...tokens].sort()) {
      const fs_ = [...(wordFiles.get(t) ?? [])].filter(f => f !== el.file).sort()
      if (!fs_.length || fs_.length > L.tokenGenericFiles) continue
      for (const f of fs_.slice(0, L.tokenFiles)) {
        let symbol = t
        if (!f.endsWith('.css')) { const li = lineOf(texts.get(f), t); const sp = li >= 0 ? fileInfo.get(f).spans.filter(s => s.start <= li && s.end >= li).sort((a, b) => (b.start - a.start))[0] : null; symbol = sp?.name ?? t }
        out.push({ file: f, symbol, rule: 'token' })
      }
    }
    return out
  }
  const phraseCache = new Map()
  const labelLinks = el => {
    const label = typeof el.ariaLabel === 'string' ? el.ariaLabel.trim().normalize('NFC') : ''
    if (label.length < L.minToken + 2 || !/\s/.test(label)) return []
    if (!phraseCache.has(label)) phraseCache.set(label, [...texts].filter(([, t]) => t.includes(label) || t.normalize('NFC').includes(label)).map(([f]) => f).sort())
    const fs_ = phraseCache.get(label).filter(f => f !== el.file)
    if (!fs_.length || fs_.length > L.tokenGenericFiles) return []
    return fs_.slice(0, L.tokenFiles).map(f => ({ file: f, symbol: label.slice(0, 40), rule: 'token' }))
  }

  // per element
  const areaOf = el => `${el.file}::${(Array.isArray(el.fnChain) && el.fnChain.length ? el.fnChain[el.fnChain.length - 1] : null) || el.fn || '(top level)'}`
  const raw = new Map() // element id -> [{ file, symbol, rule }]
  for (const el of elements) {
    const info = fileInfo.get(el.file)
    if (!info) continue
    const found = []
    const push = l => { if (l.file && l.file !== el.file) found.push(l) }
    const stmt = statementText(info.lines, el.line - 1, L.stmtLines)
    for (const [name, member] of idents(stmt)) {
      const t = target(el.file, name, member)
      if (!t) continue
      const isCall = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\s*\\(`).test(stmt) || new RegExp(`\\bon[a-z]+\\s*[:=]\\s*${name.replace(/\$/g, '\\$')}\\b`).test(stmt)
      push({ file: t.file, symbol: t.symbol, rule: isCall ? 'handler' : 'constant' })
      depth2(t, found, push)
    }
    // every drawing function around the element (innermost first) that is short enough to say something about this one element
    for (const name of Array.isArray(el.fnChain) && el.fnChain.length ? el.fnChain : [el.fn]) {
      const sp = name ? info.spans.filter(s => s.name === name && s.start <= el.line - 1 && s.end >= el.line - 1).sort((x, y) => y.start - x.start)[0] : null
      if (!sp || sp.end - sp.start > L.fnLines) continue
      for (const [n2, member] of idents(info.lines.slice(sp.start, sp.end + 1).join('\n'))) {
        if (!bindings.get(el.file)?.get(n2)) continue
        const t = target(el.file, n2, member)
        push({ file: t.file, symbol: t.symbol, rule: 'import' })
        depth2(t, found, push)
      }
    }
    for (const l of tokenLinks(el)) push(l)
    for (const l of labelLinks(el)) push(l)
    if (found.length) raw.set(el.id, found)
  }

  // limits: per area keep the files most of its elements link to; per element keep the best perElement links
  const support = new Map() // area -> file -> element count
  for (const el of elements) {
    const links = raw.get(el.id); if (!links) continue
    const m = support.get(areaOf(el)) ?? support.set(areaOf(el), new Map()).get(areaOf(el))
    for (const f of new Set(links.map(l => l.file))) m.set(f, (m.get(f) ?? 0) + 1)
  }
  const candSupport = new Map() // area -> file#symbol -> element count
  for (const el of elements) {
    const links = raw.get(el.id); if (!links) continue
    const m = candSupport.get(areaOf(el)) ?? candSupport.set(areaOf(el), new Map()).get(areaOf(el))
    for (const k of new Set(links.map(l => `${l.file}#${l.symbol}`))) m.set(k, (m.get(k) ?? 0) + 1)
  }
  const keepCands = new Map()
  for (const [area, m] of candSupport) keepCands.set(area, new Set([...m].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).slice(0, L.perAreaCandidates).map(([k]) => k)))
  const keepFiles = new Map()
  for (const [area, m] of support) keepFiles.set(area, new Set([...m].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).slice(0, L.perArea).map(([f]) => f)))
  let linked = 0, total = 0, dropped = 0
  for (const el of elements) {
    const links = raw.get(el.id); if (!links) continue
    const keep = keepFiles.get(areaOf(el))
    const seen = new Set(), list = []
    for (const l of links.sort((a, b) => RANK[a.rule] - RANK[b.rule] || cmp(a.file, b.file) || cmp(a.symbol, b.symbol))) {
      const k = `${l.file}#${l.symbol}`
      if (seen.has(k)) continue
      seen.add(k)
      if (!keep.has(l.file) || !keepCands.get(areaOf(el)).has(k)) { dropped++; continue }
      list.push({ file: l.file, symbol: l.symbol, via: VIA[l.rule] })
    }
    if (list.length > L.perElement) dropped += list.length - L.perElement
    const out = list.slice(0, L.perElement)
    if (out.length) { el.links = out; linked++; total += out.length }
  }
  return { elementsLinked: linked, links: total, dropped, areasCapped: [...support].filter(([a, m]) => m.size > L.perArea).length }
}
