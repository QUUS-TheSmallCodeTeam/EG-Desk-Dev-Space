#!/usr/bin/env node
// Screen -> code -> data map (round m, lane L160). Static, deterministic, no execution of the scanned code.
// element (overlay) -> endpoint (bridge route) -> module (helper file serving it) -> store (file with CREATE TABLE) -> table.
// Usage: node scripts/egdesk-screen-map.mjs [--root <dir>] [--out <file>]
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { addScreenLinks } from './egdesk-screen-links.mjs'
import { addActionElements } from './egdesk-screen-actions.mjs'
import { fileURLToPath } from 'node:url'

const SKIP_DIRS = new Set(['node_modules', 'vendor', '.git'])
const posix = p => p.split(path.sep).join('/')
const escRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const SAFE_KEY = k => typeof k === 'string' && k !== '__proto__' && k !== 'prototype' && !(k in Object.prototype)
const incCount = (obj, k) => { if (!SAFE_KEY(k)) return; obj[k] = (Object.hasOwn(obj, k) ? obj[k] : 0) + 1 }

function walk(dir, base, accept, out = [], realBase = null) {
  let rootReal = realBase
  if (rootReal === null) {
    try { rootReal = fs.realpathSync(base) } catch { return out }
  }
  let dirReal
  try { dirReal = fs.realpathSync(dir) } catch { return out }
  if (dirReal !== rootReal && !dirReal.startsWith(rootReal + path.sep)) return out
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const e of entries) {
    if (e.isSymbolicLink()) continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(full, base, accept, out, rootReal) }
    else if (e.isFile() && accept(e.name)) out.push(posix(path.relative(base, full)))
  }
  return out
}

const isTest = f => /\.test\.m?js$/.test(f)
const lineIndent = s => s.length - s.trimStart().length

// ---------- function spans (indentation based) ----------
const FN_RES = [
  /^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/,
  /^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*\{\s*$/,
  /^\s*([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>)/,
]
const NOT_FN = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'else', 'with'])

export function functionSpans(lines) {
  const spans = []
  for (let i = 0; i < lines.length; i++) {
    for (const re of FN_RES) {
      const m = re.exec(lines[i])
      if (m && !NOT_FN.has(m[1])) {
        const ind = lineIndent(lines[i])
        let end = lines.length - 1
        for (let j = i + 1; j < lines.length; j++) {
          const t = lines[j].trim()
          if (!t) continue
          if (lineIndent(lines[j]) <= ind) { end = /^[})\]]/.test(t) ? j : j - 1; break }
        }
        spans.push({ name: m[1], start: i, end, indent: ind })
        break
      }
    }
  }
  return spans
}

function lazyCtx(spans, i, byName, global, max = 6) {
  let chain = null
  return { byName, line: i, global, get chain() { return chain ?? (chain = enclosing(spans, i, max)) } }
}
function enclosing(spans, i, max = 3) {
  const chain = []
  for (let k = spans.length - 1; k >= 0 && chain.length < max; k--) {
    const s = spans[k]
    if (s.start <= i && s.end >= i && (chain.length === 0 || s.indent < chain[chain.length - 1].indent)) chain.push(s)
  }
  return chain
}

// ---------- string literal helpers ----------
const STR_RE = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\\n]|\\.)*)`/g
function literals(line) {
  const out = []
  STR_RE.lastIndex = 0
  let m
  while ((m = STR_RE.exec(line))) out.push(m[1] ?? m[2] ?? m[3] ?? '')
  return out
}
const isStatic = s => !s.includes('${')

// ---------- elements ----------
const UNIT = '(?:\'((?:[^\'\\\\\\n]|\\\\.)*)\'|"((?:[^"\\\\\\n]|\\\\.)*)"|`((?:[^`\\\\\\n]|\\\\.)*)`)'
const grab = (line, keyRe) => {
  const m = new RegExp(keyRe + '\\s*[:=]\\s*' + UNIT).exec(line)
  return m ? (m[1] ?? m[2] ?? m[3]) : null
}
const REF_LINE = /querySelector|closest\(|\.matches\(|getElementsBy|querySelectorAll/

export function extractElements(file, text, { actionElements = false } = {}) {
  const lines = text.split('\n')
  const spans = functionSpans(lines)
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.trimStart().startsWith('//')) continue
    const elM = /\b(?:el|h|create|createEl|makeEl)\(\s*['"]([a-z][a-z0-9-]*)['"]/.exec(line) || /createElement(?:NS)?\([^,)]*?['"]([a-z][a-z0-9-]*)['"]\)/.exec(line)
    const testid = grab(line, '(?:\\btestid|[\'"]data-testid[\'"]|data-testid)') ?? (REF_LINE.test(line) ? null : (/data-testid=\\?"([^"\\]+)/.exec(line)?.[1] ?? null))
    const aria = grab(line, '[\'"]?aria-label[\'"]?')
    const title = grab(line, '(?:^|[\\s,{(])[\'"]?title[\'"]?')
    const role = grab(line, '\\brole')
    if (!elM && testid == null && aria == null && role == null) continue
    if (REF_LINE.test(line) && !elM) continue
    const chain = enclosing(spans, i)
    const text1 = (() => {
      const t = /textContent\s*[:=]\s*['"]([^'"]+)['"]/.exec(line)
      if (t) return t[1]
      if (aria != null && isStatic(aria)) return aria
      if (title != null && isStatic(title)) return title
      return null
    })()
    const kind = elM ? elM[1] : (testid != null ? 'testid' : (role != null ? 'role:' + role : 'aria'))
    const el = {
      id: `${file}:${i + 1}`,
      file, line: i + 1, kind,
      fn: chain[0]?.name ?? null,
      fnChain: chain.map(c => c.name),
      testid: testid != null && isStatic(testid) ? testid : null,
      ariaLabel: aria != null && isStatic(aria) ? aria : null,
      ariaLabelDynamic: aria != null && !isStatic(aria) ? aria : null,
      title: title != null && isStatic(title) ? title : null,
      role: role != null && isStatic(role) ? role : null,
      text: text1,
    }
    const cls = grab(line, '\\bclass')
    if (cls != null && isStatic(cls)) el.class = cls
    const idv = grab(line, '\\bid')
    if (idv != null && isStatic(idv)) el.domId = idv
    el._spans = chain
    out.push(el)
  }
  if (actionElements) { const r = addActionElements({ file, lines, spans, elements: out, enclosing }); return { elements: r.elements, lines, spans, actionStats: r.stats } }
  return { elements: out, lines, spans }
}

// ---------- constants (L172) ----------
// const NAME = 'literal' | `template${OTHER}` | /regex/ ; scoped by indentation (top level, or inside an enclosing function).
const DEF_RE = new RegExp('(?:^|[,\\s])([A-Za-z_$][\\w$]*)\\s*=\\s*(?:' + UNIT + '|\\/(\\^?[^/\\s*][^\\n]*?)\\/[a-z]*)(?=\\s*(?:[,;]|$|//))', 'g')
export function extractConsts(lines) {
  const byName = new Map()
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.trimStart().startsWith('//')) continue
    const dm = /^\s*(?:export\s+)?(?:const|let|var)\s+(.*)$/.exec(line)
    if (!dm) continue
    const indent = lineIndent(line)
    DEF_RE.lastIndex = 0
    let m
    while ((m = DEF_RE.exec(dm[1]))) {
      const str = m[2] ?? m[3] ?? m[4]
      const d = { name: m[1], line: i, indent, kind: str != null ? 'string' : 'regex', value: str ?? m[5] }
      ;(byName.get(d.name) ?? byName.set(d.name, []).get(d.name)).push(d)
    }
  }
  return byName
}
function lookupConst(byName, name, line, chain) {
  const ds = byName.get(name)
  if (!ds) return null
  let best = null
  for (const d of ds) {
    if (d.line > line) continue
    if (d.indent > 0 && !chain.some(sp => sp.start <= d.line && d.line <= sp.end)) continue
    if (!best || d.line >= best.line) best = d
  }
  return best ?? ds.find(d => d.indent === 0) ?? null
}
// substitute ${NAME} when NAME is a string constant; unresolved parts stay as they are
function substConsts(text, ctx, depth = 0) {
  if (depth > 3 || !text.includes('${')) return text
  return text.replace(/\$\{([A-Za-z_$][\w$]*)\}/g, (all, n) => {
    const d = lookupConst(ctx.byName, n, ctx.line, ctx.chain) ?? ctx.global?.get(n) ?? null
    return d && d.kind === 'string' ? substConsts(d.value, ctx, depth + 1) : all
  })
}
const isPathText = v => /^(?:https?:\/\/[^/\s]+)?\/[A-Za-z]/.test(v)
const BASE_LIKE = /base|url|origin|root|host|prefix|bridge/i

// ---------- message / event names (L172) ----------
const SEND_RE = /\b(sendAsyncMessage|sendQuery|sendSyncMessage|broadcastAsyncMessage|sendMessage)\s*\(/g
const METHOD_DEF = /^\s*(?:async\s+)?[A-Za-z_$][\w$]*\s*\([^()]*\)\s*\{\s*$/
// text of one argument/value starting at (li, col); stops at the top-level comma, `;` or the closing bracket
export function scanValue(lines, li, col, { stopComma = true, maxLines = 40 } = {}) {
  let depth = 0, out = '', quote = null
  for (let l = li; l < Math.min(lines.length, li + maxLines); l++) {
    const line = l === li ? lines[l].slice(col) : lines[l]
    for (let k = 0; k < line.length; k++) {
      const c = line[k]
      if (quote) {
        out += c
        if (c === '\\') { out += line[k + 1] ?? ''; k++ } else if (c === quote) quote = null
        continue
      }
      if (c === "'" || c === '"' || c === '`') { quote = c; out += c; continue }
      if (c === '/' && line[k + 1] === '/') break
      if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return { text: out, endLine: l }; depth-- }
      else if (depth === 0 && ((stopComma && c === ',') || c === ';')) return { text: out, endLine: l }
      out += c
    }
    if (quote === "'" || quote === '"') quote = null
    out += '\n'
  }
  return { text: out, endLine: Math.min(lines.length, li + maxLines) - 1 }
}
// L181: top-level arguments of the call whose '(' ends just before (li, col): [{ text, a, b }] (line range, 0-based)
export function scanArgs(lines, li, col, { maxLines = 25 } = {}) {
  const args = []
  let depth = 0, quote = null, cur = '', a = li
  const flush = (l) => { args.push({ text: cur, a, b: l }); cur = '' }
  for (let l = li; l < Math.min(lines.length, li + maxLines); l++) {
    const line = l === li ? lines[l].slice(col) : lines[l]
    if (!cur.trim()) a = l
    for (let k = 0; k < line.length; k++) {
      const c = line[k]
      if (quote) {
        cur += c
        if (c === '\\') { cur += line[k + 1] ?? ''; k++ } else if (c === quote) quote = null
        continue
      }
      if (c === "'" || c === '"' || c === '`') { quote = c; cur += c; continue }
      if (c === '/' && line[k + 1] === '/') break
      if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') { if (depth === 0) { if (cur.trim()) flush(l); return args }; depth-- }
      else if (depth === 0 && c === ',') { flush(l); a = l; continue }
      cur += c
    }
    if (quote === "'" || quote === '"') quote = null
    cur += '\n'
  }
  return args
}
// L181: top-level parameter names of the function starting at span line `start` (plain identifiers only; a pattern or default is kept as its text)
export function paramList(lines, start, end) {
  const sig = lines.slice(start, Math.min(start + 4, end + 1)).join(' ')
  const open = sig.indexOf('(')
  if (open < 0) return []
  const parts = []
  let depth = 0, cur = ''
  for (let k = open + 1; k < sig.length; k++) {
    const c = sig[k]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth-- }
    else if (c === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue }
    cur += c
  }
  if (cur.trim()) parts.push(cur.trim())
  return parts.map(t => t.replace(/\s*=[\s\S]*$/, '').trim())
}
const LIT_ONLY = /^(?:'([^'\\\n$]*)'|"([^"\\\n$]*)"|`([^`\\$]*)`)$/
const litValue = t => { const m = LIT_ONLY.exec(t.trim()); return m ? (m[1] ?? m[2] ?? m[3]) : null }
// L181: a name whose every assignment inside the enclosing function is a string literal or `cond ? 'a' : 'b'` -> the sorted distinct values; a parameter or anything else -> null
export function localConstValues(lines, fn, name, upto) {
  if (!fn || typeof name !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(name)) return null
  const n = escRe(name)
  if (paramList(lines, fn.start, fn.end).some(t => t === name || new RegExp('[{,\\s]' + n + '\\s*[,}:=]|[{,\\s]' + n + '$').test(t))) return null
  const re = new RegExp('(?:^|[^\\w$.])' + n + '\\s*(=(?!=)|[-+*/|&?]=)')
  const values = new Set()
  let any = false
  for (let l = fn.start; l <= Math.min(fn.end, upto); l++) {
    const line = lines[l]
    if (line.trimStart().startsWith('//')) continue
    const m = re.exec(line.replace(STR_RE, q => q.replace(/[^'"`]/g, 'x')))
    if (!m) continue
    if (m[1] !== '=') return null
    const col = m.index + m[0].length
    // no `;` needed: a statement ends at the line end unless that line ends with an operator or the next one starts with ? / :
    let l2 = l
    while (l2 < Math.min(fn.end, l + 5) && (/[?:+,(&|]\s*$/.test(lines[l2].replace(/\/\/.*$/, '')) || /^\s*[?:]/.test(lines[l2 + 1] ?? ''))) l2++
    const rhs = scanValue(lines.slice(0, l2 + 1), l, col, { stopComma: false, maxLines: 6 }).text.trim()
    let vs = null
    const one = litValue(rhs)
    if (one != null) vs = [one]
    else {
      const t = /^[^'"`?:]*\?\s*((?:'[^'\\\n$]*'|"[^"\\\n$]*"|`[^`\\$]*`))\s*:\s*((?:'[^'\\\n$]*'|"[^"\\\n$]*"|`[^`\\$]*`))$/.exec(rhs)
      if (t) vs = [litValue(t[1]), litValue(t[2])]
    }
    if (!vs) return null
    any = true
    for (const v of vs) values.add(v)
  }
  return any ? [...values].sort() : null
}
function nameFromArg(text, ctx) {
  const t = text.trim()
  const lit = /^(?:'([^'\\\n]*)'|"([^"\\\n]*)"|`([^`\\]*)`)$/.exec(t)
  if (lit) return substConsts(lit[1] ?? lit[2] ?? lit[3], ctx).replace(/\$\{[^}]*\}/g, '*')
  if (/^[A-Za-z_$][\w$]*$/.test(t)) {
    const d = lookupConst(ctx.byName, t, ctx.line, ctx.chain) ?? ctx.global?.get(t) ?? null
    if (d && d.kind === 'string') return substConsts(d.value, ctx).replace(/\$\{[^}]*\}/g, '*')
  }
  return null
}
export function extractMessages(file, lines, spans, byName, global, opts = {}) {
  const sends = [], handlers = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.trimStart().startsWith('//') || METHOD_DEF.test(line)) continue
    const ctx = lazyCtx(spans, i, byName, global)
    SEND_RE.lastIndex = 0
    let m
    while ((m = SEND_RE.exec(line))) {
      const before = line.slice(0, m.index)
      if (/typeof\s+[\w$.?]*$/.test(before) || /super\.$/.test(before)) continue
      const arg = scanValue(lines, i, m.index + m[0].length).text
      // L181 (rule 2): an identifier that is a constant only inside this very function (never a parameter); all its literal values, not just the first definition
      const local = opts.eventLinks && /^[A-Za-z_$][\w$]*$/.test(arg.trim()) ? localConstValues(lines, ctx.chain[0], arg.trim(), i) : null
      const name = local ? null : nameFromArg(arg, ctx)
      if (local) { for (const v of local) sends.push({ file, line: i + 1, kind: 'message', name: v, expr: null, via: 'local-const' }); continue }
      sends.push({ file, line: i + 1, kind: 'message', name, expr: name == null ? arg.trim().slice(0, 40) : null })
    }
    const ce = /new\s+CustomEvent\(\s*/.exec(line)
    if (ce) sends.push({ file, line: i + 1, kind: 'event', name: nameFromArg(scanValue(lines, i, ce.index + ce[0].length).text, ctx), expr: null })
    const ml = /\baddMessageListener\(\s*/.exec(line)
    if (ml) handlers.push({ file, line: i + 1, kind: 'message', name: nameFromArg(scanValue(lines, i, ml.index + ml[0].length).text, ctx), fn: ctx.chain[0]?.name ?? null })
    const ae = /\baddEventListener\(\s*/.exec(line)
    if (ae) {
      const name = nameFromArg(scanValue(lines, i, ae.index + ae[0].length).text, ctx)
      if (name && /^egdesk[:-]/.test(name)) handlers.push({ file, line: i + 1, kind: 'event', name, fn: ctx.chain[0]?.name ?? null })
    }
  }
  // receiveMessage(message) { if (message.name === 'x') ...; switch (...) { case 'x': } }
  for (const sp of spans) {
    if (sp.name !== 'receiveMessage') continue
    const seen = new Set()
    for (let i = sp.start; i <= sp.end; i++) {
      for (const re of [/\.name\s*[!=]==\s*(?:'([^']*)'|"([^"]*)")/g, /\bcase\s+(?:'([^']*)'|"([^"]*)")\s*:/g]) {
        let m
        while ((m = re.exec(lines[i]))) {
          const name = m[1] ?? m[2]
          if (!seen.has(name)) { seen.add(name); handlers.push({ file, line: i + 1, kind: 'message', name, fn: 'receiveMessage' }) }
        }
      }
    }
  }
  return { sends, handlers }
}

// ---------- endpoints ----------
// consts: Map name -> defs (extractConsts). A path-valued constant is substituted; a capture-group constant becomes :name.
function regexToPath(src, consts) {
  let s = src.replace(/^\^/, '').replace(/\$$/, '').replace(/\\\//g, '/')
  s = s.replace(/\$\{([A-Za-z_$][\w$]*)\}/g, (_, n) => {
    const d = consts?.get(n)?.find(x => x.indent === 0)
    if (d && d.kind === 'string' && isPathText(d.value)) return d.value
    return ':' + n.toLowerCase()
  })
  s = s.replace(/\([^()]*\)/g, ':param').replace(/\\\./g, '.')
  s = s.replace(/\?$/, '')
  return s
}
const PATHLIT = /^\/[A-Za-z0-9_\-:./]+$/

export function extractEndpoints(file, text) {
  const out = []
  const lines = text.split('\n')
  const consts = extractConsts(lines)
  const topPath = n => { const d = consts.get(n)?.find(x => x.indent === 0); return d && d.kind === 'string' && isPathText(d.value) ? substConsts(d.value, { byName: consts, line: 0, chain: [] }) : null }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.trimStart().startsWith('//')) continue
    // route table row whose pattern is a regex constant: ['GET', LIST_RE, 'name']
    const crow = /\[\s*'(GET|POST|PUT|DELETE|PATCH)'\s*,\s*([A-Za-z_$][\w$]*)\s*,\s*'([\w-]+)'/.exec(line)
    if (crow) {
      const d = consts.get(crow[2])?.find(x => x.indent === 0 && x.kind === 'regex' && x.value.startsWith('^'))
      if (d) { const p = regexToPath(d.value, consts); if (p.startsWith('/')) out.push({ method: crow[1], path: p, file, line: i + 1, handler: crow[3] }); continue }
    }
    // route table rows: ['GET', /^\/v1\/x$/, 'name']  or new RegExp(`^/v1/x/${ID}$`)
    const row = /\[\s*'(GET|POST|PUT|DELETE|PATCH)'\s*,\s*(?:\/(\^[^/].*?)\/[a-z]*|new RegExp\(\s*[`'"](.+?)[`'"]\s*\))\s*,\s*'([\w-]+)'/.exec(line)
    if (row) {
      const p = regexToPath(row[2] ?? row[3], consts)
      if (p.startsWith('/')) out.push({ method: row[1], path: p, file, line: i + 1, handler: row[4] })
      continue
    }
    if (!/\b(?:route|pathname|path)\b/.test(line)) continue
    if (!/(===|!==|startsWith|includes|case\b)/.test(line)) continue
    const method = /method\s*===\s*'(GET|POST|PUT|DELETE|PATCH)'/.exec(line)?.[1] ?? null
    const methodsIn = method ? [method] : (/method\s*===\s*'OPTIONS'/.test(line) ? [] : ['*'])
    const prefix = /startsWith\(\s*'([^']+)'/.exec(line)?.[1] ?? null
    const lits = literals(line).map(l => l.replace(/\$\{([A-Za-z_$][\w$]*)\}/g, (all, n) => topPath(n) ?? all))
    for (const m of line.matchAll(/(?:===|!==|startsWith\(|includes\(|case\s)\s*([A-Za-z_$][\w$]*)\b(?!\s*[.(])/g)) { const v = topPath(m[1]); if (v) lits.push(v) }
    for (const lit of lits) {
      if (!PATHLIT.test(lit) || !isStatic(lit)) continue
      if (lit.length < 3 || lit === '/') continue
      const p = prefix === lit && lit.endsWith('/') ? lit + '*' : lit
      for (const m of methodsIn) out.push({ method: m, path: p, file, line: i + 1, handler: null })
    }
  }
  return out
}

function pathSegs(p) { return p.split('/').filter(Boolean) }
function matchPath(pattern, concrete) {
  const a = pathSegs(pattern), b = pathSegs(concrete)
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '*') return true
    if (i >= b.length) return false
    if (a[i].startsWith(':') || b[i].startsWith(':')) continue
    if (a[i] !== b[i]) return false
  }
  return a.length === b.length
}
const normLiteral = s => s.replace(/\$\{[^}]*\}/g, ':v').split(/[?#]/)[0].replace(/\/+$/, '') || '/'

// ---------- stores / tables / imports ----------
export function extractTables(text) {
  const out = []
  const re = /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([A-Za-z_][\w]*)["`]?/gi
  let m
  while ((m = re.exec(text))) out.push(m[1])
  return [...new Set(out)].sort()
}
export function extractImports(text) {
  const out = []
  const re = /^[ \t]*(?:import\b[^'"\n]*?from[ \t]*|import[ \t]*|export\b[^'"\n]*?from[ \t]*)['"](\.[^'"]+)['"]/gm
  let m
  while ((m = re.exec(text))) out.push(m[1])
  return out
}
const stem = f => path.posix.basename(f).replace(/\.m?js$/, '').replace(/-(http|server|store|routes?)$/, '')

// ---------- dependency injection into http modules (L172) ----------
const FACTORY_RE = /^(?:open|create)[A-Za-z0-9]*Store$/
export function extractImportBindings(text) {
  const out = new Map() // local name -> specifier
  const re = /import\s*\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g
  let m
  while ((m = re.exec(text))) {
    for (const part of m[1].split(',')) {
      const mm = /^\s*([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(part)
      if (mm) out.set(mm[2] ?? mm[1], m[2])
    }
  }
  return out
}
// one statement starting at line i: balanced brackets, continues over operator-ended or dot/operator-started lines
function statementText(lines, i, maxLines = 80) {
  let depth = 0, out = ''
  for (let l = i; l < Math.min(lines.length, i + maxLines); l++) {
    const raw = lines[l]
    const code = raw.replace(STR_RE, '""').replace(/\/\/.*$/, '')
    for (const c of code) { if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) depth-- }
    out += raw + '\n'
    if (depth > 0) continue
    if (/(?:[=,(+\-*/&|?:]|=>)\s*$/.test(code)) continue
    let nx = l + 1
    while (nx < lines.length && !lines[nx].trim()) nx++
    if (nx < lines.length && /^\s*(?:[.?:+\-*/&|)\]},]|=>)/.test(lines[nx]) && !/^\s*\/\//.test(lines[nx])) continue
    return out
  }
  return out
}
const wordsOf = text => new Set(text.match(/[A-Za-z_$][\w$]*/g) ?? [])
// file text -> [{ module, store, via }]: variables assigned from open*/create*Store(...) (direct), objects built from them (alias), handed to http modules
export function extractInjections(file, text, resolveImp, storeSet) {
  const imports = extractImportBindings(text)
  const factories = new Map() // factory name -> store file
  const modulesByName = new Map() // imported name -> helper file
  for (const [name, spec] of imports) {
    const target = resolveImp(file, spec)
    if (!target) continue
    if (FACTORY_RE.test(name) && storeSet.has(target)) factories.set(name, target)
    modulesByName.set(name, target)
  }
  if (!factories.size) return []
  const lines = text.split('\n')
  const spans = functionSpans(lines)
  const storeVars = new Map() // var -> store files (direct)
  const aliases = new Map() // var/function -> store files (one hop)
  const calls = [] // { callee, words }
  const assign = /^\s*(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*=\s*(?!=)/
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trimStart().startsWith('//')) continue
    const m = assign.exec(lines[i])
    if (!m) continue
    const stmt = statementText(lines, i)
    const rhs = stmt.slice(stmt.indexOf('=') + 1)
    const callee = /^\s*(?:await\s+)?(?:new\s+)?([A-Za-z_$][\w$]*)\s*\(/.exec(rhs)?.[1] ?? null
    const ws = wordsOf(rhs)
    if (callee && factories.has(callee)) { (storeVars.get(m[1]) ?? storeVars.set(m[1], new Set()).get(m[1])).add(factories.get(callee)) }
    calls.push({ name: m[1], callee, words: ws })
  }
  for (const sp of spans) {
    if (sp.indent !== 0 || sp.end - sp.start > 120) continue
    const ws = wordsOf(lines.slice(sp.start, sp.end + 1).join('\n'))
    const hit = new Set()
    for (const w of ws) { if (factories.has(w)) hit.add(factories.get(w)); for (const s of storeVars.get(w) ?? []) hit.add(s) }
    if (hit.size) aliases.set(sp.name, hit)
  }
  // one hop only: an object built directly from a store variable or store factory (deeper chains over-connect: one shared service reaches every module)
  const direct1 = new Map(aliases)
  for (const c of calls) {
    if (storeVars.has(c.name) || aliases.has(c.name)) continue
    const hit = new Set()
    for (const w of c.words) { if (w === c.name) continue; if (factories.has(w)) hit.add(factories.get(w)); for (const s of storeVars.get(w) ?? []) hit.add(s) }
    if (hit.size) aliases.set(c.name, hit)
  }
  void direct1
  const out = []
  for (const c of calls) {
    const mod = c.callee ? modulesByName.get(c.callee) : null
    if (!mod || mod === file || FACTORY_RE.test(c.callee)) continue
    const direct = new Set(), indirect = new Set()
    for (const w of c.words) {
      if (w === c.name) continue
      if (factories.has(w)) direct.add(factories.get(w))
      for (const s of storeVars.get(w) ?? []) direct.add(s)
      for (const s of aliases.get(w) ?? []) indirect.add(s)
    }
    for (const s of [...direct].sort()) out.push({ module: mod, store: s, via: 'inject' })
    for (const s of [...indirect].sort()) if (!direct.has(s)) out.push({ module: mod, store: s, via: 'inject-alias' })
  }
  return out
}

// ---------- main builder ----------
const RANK = Object.assign(Object.create(null), { direct: 0, arg: 1, callee: 2 })
const CONF_OF = Object.assign(Object.create(null), { inline: 'direct', function: 'direct', ancestor: 'direct', arg: 'arg', 'param-arg': 'arg', callee: 'callee' })
const NOT_HANDLER = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'else', 'typeof', 'await', 'async', 'new', 'void', 'delete', 'super', 'this', 'Boolean', 'String', 'Number', 'Array', 'Object', 'Promise', 'Math', 'JSON', 'Date', 'Error', 'Set', 'Map', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'queueMicrotask', 'fetch', 'parseInt', 'parseFloat', 'encodeURIComponent', 'stopPropagation', 'preventDefault'])
const HANDLER_KEY = /\b(on[a-z]+)\s*:\s*/g

// The map root as a path relative to the repository root (the nearest parent holding .git), '.' when there is none. Never absolute.
export function repoRelative(root) {
  let dir = path.resolve(root)
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, '.git'))) return path.relative(dir, path.resolve(root)).split(path.sep).join('/') || '.'
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return '.'
}

// eventLinks (L181, default off: the map is byte-identical to before): bridge SSE events -> overlay handler -> screen elements,
// constant JSActor method names resolved inside one function, positional handler arguments at a direct same-file call.
export function buildScreenMap({ root, uiDirs = ['overlay'], helperDir = 'helper', eventLinks = false, fileLinks = false, actionElements = false } = {}) {
  const uiFiles = uiDirs.flatMap(d => walk(path.join(root, d), root, n => /\.(uc\.js|sys\.mjs|mjs|js)$/.test(n) && !isTest(n)))
    .filter(f => !/\/vendor\//.test(f)).sort()
  const helperFiles = walk(path.join(root, helperDir), root, n => /\.mjs$/.test(n) && !isTest(n)).sort()
  const read = f => fs.readFileSync(path.join(root, f), 'utf8')

  // pass 1: parse every UI file (elements, constants, spans)
  const fileInfo = new Map()
  const rawElements = []
  const actionTotals = {}
  const topDefs = new Map() // name -> top-level string defs across files (global fallback when unique)
  for (const f of uiFiles) {
    const text = read(f)
    const { elements: els, lines, spans, actionStats: as_ } = extractElements(f, text, { actionElements })
    if (as_) for (const [k, v] of Object.entries(as_)) actionTotals[k] = (actionTotals[k] ?? 0) + v
    const byName = extractConsts(lines)
    fileInfo.set(f, { lines, spans, byName })
    for (const [n, ds] of byName) for (const d of ds) if (d.indent === 0 && d.kind === 'string') (topDefs.get(n) ?? topDefs.set(n, []).get(n)).push(d)
    for (const el of els) { el._lines = lines.length; rawElements.push(el) }
  }
  const globalConsts = new Map()
  for (const [n, ds] of topDefs) if (ds.length === 1) globalConsts.set(n, ds[0])

  // hits: endpoint literals/constants, messages, events
  const allHits = new Map() // file -> [hit] sorted by line
  const pushHit = (f, h) => (allHits.get(f) ?? allHits.set(f, []).get(f)).push({ file: f, ...h })
  const msgSends = [], msgHandlers = []
  for (const f of uiFiles) {
    const { lines, spans, byName } = fileInfo.get(f)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (line.trimStart().startsWith('//')) continue
      const ctx = lazyCtx(spans, i, byName, globalConsts)
      const found = new Set()
      const kw = /fetch|json|request|post|get|send|api|url|path|bridge|http/i.test(line)
      for (let lit of literals(line)) {
        if (lit.includes('${')) {
          lit = substConsts(lit, ctx)
          const lead = /^\$\{([A-Za-z_$][\w$]*)\}(\/.*)$/.exec(lit)
          if (lead && BASE_LIKE.test(lead[1])) lit = lead[2]
        }
        const m = /^(?:https?:\/\/127\.0\.0\.1:\d+)?(\/[A-Za-z][\w\-/.${}:]*)/.exec(lit)
        if (m && kw) found.add(normLiteral(m[1]) + '|literal')
      }
      if (kw) {
        // path constants / local path variables passed as an argument: fetchJson(PATH), fetchJson(path + '?x')
        for (const m of line.matchAll(/[(,]\s*([A-Za-z_$][\w$]*)\s*(?=[,)]|\+|$)/g)) {
          const d = lookupConst(byName, m[1], i, ctx.chain) ?? globalConsts.get(m[1]) ?? null
          if (!d || d.kind !== 'string' || d.line === i) continue
          const v = substConsts(d.value, ctx)
          const mm = /^(?:https?:\/\/127\.0\.0\.1:\d+)?(\/[A-Za-z][\w\-/.${}:]*)/.exec(v)
          if (mm) found.add(normLiteral(mm[1]) + '|const')
        }
      }
      for (const k of [...found].sort()) { const [p, how] = k.split('|'); pushHit(f, { line: i + 1, kind: 'endpoint', path: p, how }) }
    }
    const { sends, handlers } = extractMessages(f, lines, spans, byName, globalConsts, { eventLinks })
    for (const s of sends) { msgSends.push(s); if (s.name) pushHit(f, { line: s.line, kind: 'message', msgKind: s.kind, name: s.name }) }
    msgHandlers.push(...handlers)
  }
  for (const hs of allHits.values()) hs.sort((a, b) => a.line - b.line)

  // endpoints from helper files (dedupe by method+path+file)
  const epMap = new Map()
  for (const f of helperFiles) {
    const src = read(f)
    if (!/\breq\b[^\n]*\bres\b|req\.method|createServer/.test(src)) continue
    for (const e of extractEndpoints(f, src)) {
      const k = `${e.method} ${e.path} ${e.file}`
      if (!epMap.has(k)) epMap.set(k, e)
    }
  }
  const specific = new Set([...epMap.values()].filter(e => e.method !== '*').map(e => `${e.path} ${e.file}`))
  const endpoints = [...epMap.values()].filter(e => e.method !== '*' || !specific.has(`${e.path} ${e.file}`))
    .map(e => ({ id: `${e.method} ${e.path} @${e.file}`, ...e }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  // stores and tables
  const stores = [], tables = [], tableByStore = new Map()
  for (const f of helperFiles) {
    const t = extractTables(read(f))
    if (t.length) { stores.push({ id: f, file: f }); tableByStore.set(f, t); for (const n of t) tables.push({ id: `${f}#${n}`, name: n, store: f }) }
  }
  const storeSet = new Set(stores.map(s => s.id))
  const helperByNfc = new Map(helperFiles.map(f => [f.normalize('NFC'), f]))
  const resolveImp = (from, spec) => {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from.normalize('NFC')), spec.normalize('NFC')))
    for (const c of [base, base + '.mjs', base + '.js']) { const hit = helperByNfc.get(c); if (hit) return hit }
    return null
  }
  const imports = new Map()
  for (const f of helperFiles) imports.set(f, extractImports(read(f)).map(s => resolveImp(f, s)).filter(Boolean).sort())

  // modules: helper files that serve endpoints or are stores
  const epFiles = new Set(endpoints.map(e => e.file))
  const modules = [...epFiles].sort().map(f => ({ id: f, file: f, imports: (imports.get(f) ?? []).filter(i => storeSet.has(i)) }))

  const edges = []
  const addEdge = (from, to, type, extra = {}) => edges.push({ from, to, type, ...extra })

  // endpoint -> module
  for (const e of endpoints) addEdge(e.id, e.file, 'served-by')
  // module -> store (direct import, else same stem, else dependency injection from a composing file)
  for (const m of modules) {
    const direct = new Set(imports.get(m.file) ?? [])
    const linked = new Map()
    for (const s of stores) if (direct.has(s.id)) linked.set(s.id, 'import')
    for (const s of stores) if (!linked.has(s.id) && s.id !== m.file && stem(s.id) === stem(m.file)) linked.set(s.id, 'stem')
    if (storeSet.has(m.file)) linked.set(m.file, 'self')
    for (const [s, via] of [...linked].sort()) addEdge(m.file, s, 'uses-store', { via })
  }
  const injections = []
  for (const f of helperFiles) injections.push(...extractInjections(f, read(f), resolveImp, storeSet).map(x => ({ ...x, from: f })))
  const haveStore = new Set(edges.filter(e => e.type === 'uses-store').map(e => `${e.from}>${e.to}`))
  for (const inj of injections.sort((a, b) => (a.via < b.via ? -1 : a.via > b.via ? 1 : 0) || (a.module + a.store < b.module + b.store ? -1 : 1))) {
    if (!epFiles.has(inj.module) || inj.module === inj.store) continue
    const k = `${inj.module}>${inj.store}`
    if (haveStore.has(k)) continue
    haveStore.add(k)
    addEdge(inj.module, inj.store, 'uses-store', { via: inj.via, injectedBy: inj.from })
  }
  // store -> table
  for (const t of tables) addEdge(t.store, t.id, 'has-table')

  // ---- function index (global) and call sites, for argument tracing ----
  const fnByName = new Map()
  for (const f of uiFiles) for (const sp of fileInfo.get(f).spans) (fnByName.get(sp.name) ?? fnByName.set(sp.name, []).get(sp.name)).push({ file: f, span: sp })
  const callSites = new Map() // fn name -> [{file, line(0-based)}]
  for (const f of uiFiles) {
    const { lines } = fileInfo.get(f)
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trimStart().startsWith('//')) continue
      for (const m of lines[i].matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
        if (!fnByName.has(m[1])) continue
        const arr = callSites.get(m[1]) ?? callSites.set(m[1], []).get(m[1])
        if (arr.length < 40) arr.push({ file: f, line: i, col: m.index })
      }
    }
  }
  const hitsIn = (file, a, b) => (allHits.get(file) ?? []).filter(h => h.line - 1 >= a && h.line - 1 <= b)
  let handlerTargets = null // L173: while set, the named functions resolveFn finds for an element's handler values
  const resolveFn = (name, file, line, member) => {
    const found = resolveFnRaw(name, file, line, member)
    if (found && handlerTargets) handlerTargets.push(found)
    return found
  }
  const resolveFnRaw = (name, file, line, member) => {
    const cands = fnByName.get(name)
    if (!cands) return null
    if (member) return cands.length === 1 && name.length >= 5 ? cands[0] : null
    const same = cands.filter(c => c.file === file)
    if (same.length) { const before = same.filter(c => c.span.start <= line).sort((a, b) => b.span.start - a.span.start); return before[0] ?? same[0] }
    return cands.length === 1 ? cands[0] : null
  }
  const calleeCache = new Map()
  const calleeHits = (file, sp) => {
    if (sp.end - sp.start > 400) return [] // a very large enclosing function says nothing about one element
    const key = file + ':' + sp.start + ':' + sp.end
    if (!calleeCache.has(key)) calleeCache.set(key, calleeHitsRaw(file, sp))
    return calleeCache.get(key).map(h => ({ ...h }))
  }
  const calleeHitsRaw = (file, sp) => {
    const { lines: fl, spans: fs_ } = fileInfo.get(file)
    const body = fl.slice(sp.start, sp.end + 1).join('\n')
    const out = []
    const seen = new Set([sp.name])
    for (const cand of fs_) {
      if (seen.has(cand.name) || cand.end - cand.start > 150 || cand.start === sp.start) continue
      const n = escRe(cand.name)
      if (!new RegExp('\\b' + n + '\\s*\\(|[:,(=]\\s*' + n + '\\s*[,)}]').test(body)) continue
      seen.add(cand.name)
      for (const h of hitsIn(file, cand.start, cand.end)) out.push({ ...h, via: 'callee' })
    }
    return out
  }
  // hits reached by calling/handing over the named function (arg confidence; callee depth 1 below it)
  const hitsOfFunction = (target, via) => {
    const direct = hitsIn(target.file, target.span.start, target.span.end).map(h => ({ ...h, via }))
    return direct.length ? direct : calleeHits(target.file, target.span)
  }
  const paramOf = (chain, name, lines) => chain.find(sp => {
    const sig = lines.slice(sp.start, Math.min(sp.start + 4, sp.end + 1)).join(' ').split(/\)\s*(?:=>|\{)/)[0]
    return new RegExp('[(,{\\s]' + escRe(name) + '\\s*(?:[,)}=:]|$)').test(sig.slice(sig.indexOf('(') + 1)) && sp.name !== name
  })
  // handler value text -> { hits, resolved }
  const analyzeHandler = (file, text, a, b, chain) => {
    const { lines } = fileInfo.get(file)
    const hits = []
    let resolved = false
    if (/=>|\bfunction\b/.test(text)) for (const h of hitsIn(file, a, b)) hits.push({ ...h, via: 'inline' })
    const idents = new Map() // name -> member?
    for (const m of text.matchAll(/(\.)?\s*([A-Za-z_$][\w$]*)\s*(?:\?\.)?\(/g)) if (!NOT_HANDLER.has(m[2])) idents.set(m[2], idents.get(m[2]) || Boolean(m[1]))
    const bare = /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(text)
    if (bare && !NOT_HANDLER.has(bare[1])) idents.set(bare[1], false)
    for (const [name, member] of [...idents].sort()) {
      const par = member ? null : paramOf(chain, name, lines)
      if (par) {
        // handler is a parameter of the enclosing function: look at that function's call sites (one level)
        for (const site of (callSites.get(par.name) ?? []).slice(0, 12)) {
          const info = fileInfo.get(site.file)
          if (site.file === file && site.line === par.start) continue
          if (info.lines[site.line].slice(0, site.col).match(/(?:function|=>)\s*\*?\s*$/)) continue
          const call = scanValue(info.lines, site.line, site.col + par.name.length + 1, { stopComma: false, maxLines: 25 })
          if (eventLinks && site.file === file) {
            // L181 (rule 3): fn(arg, handler): the handler is the call's argument at the parameter's position (same file, direct call, one level)
            const k = paramList(lines, par.start, par.end).indexOf(name)
            const pa = k >= 0 ? scanArgs(info.lines, site.line, site.col + par.name.length + 1)[k] : null
            if (pa) {
              const sub = analyzeValueSimple(site.file, pa.text, pa.a, pa.b, enclosing(info.spans, site.line, 6))
              if (sub.resolved || sub.hits.length) { if (sub.resolved) resolved = true; hits.push(...sub.hits) }
            }
          }
          const km = new RegExp('(?:^|[{,\\s])' + escRe(name) + '(?:\\s*:\\s*([\\s\\S]*?))?\\s*(?=,\\s*[A-Za-z_$][\\w$\'"-]*\\s*[:,}]|,?\\s*\\}|$)').exec(call.text)
          if (!km) continue
          const val = km[1] ?? name
          const innerCtx = enclosing(info.spans, site.line, 6)
          const sub = analyzeValueSimple(site.file, val, site.line, site.line + call.text.split('\n').length - 1, innerCtx)
          if (sub.resolved) resolved = true
          hits.push(...sub.hits)
        }
        continue
      }
      const target = resolveFn(name, file, a, member)
      if (!target) continue
      resolved = true
      hits.push(...hitsOfFunction(target, 'arg'))
    }
    return { hits, resolved }
  }
  // value passed as handler at a call site (named function, or arrow calling named functions); no further parameter hops
  const analyzeValueSimple = (file, text, a, b, chain) => {
    const hits = []
    let resolved = false
    if (/=>|\bfunction\b/.test(text)) for (const h of hitsIn(file, a, b)) hits.push({ ...h, via: 'param-arg' })
    const names = new Map()
    for (const m of text.matchAll(/(\.)?\s*([A-Za-z_$][\w$]*)\s*(?:\?\.)?\(/g)) if (!NOT_HANDLER.has(m[2])) names.set(m[2], Boolean(m[1]))
    const bare = /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(text)
    if (bare && !NOT_HANDLER.has(bare[1])) names.set(bare[1], false)
    for (const [name, member] of [...names].sort()) {
      const target = resolveFn(name, file, a, member)
      if (!target) continue
      resolved = true
      hits.push(...hitsOfFunction(target, 'param-arg'))
    }
    return { hits, resolved }
  }
  // the handler values attached to an element: on* options in its own option object, X.addEventListener / X.onclick = later in the function
  const handlerValues = (file, el, chain) => {
    const { lines } = fileInfo.get(file)
    const i = el.line - 1
    const out = []
    // own option object: from the element line to the closing brace of its first { }
    let depth = 0, started = false, end = i
    for (let l = i; l < Math.min(lines.length, i + 30) && !(started && depth <= 0); l++) {
      const code = lines[l].replace(STR_RE, '""')
      for (const c of code) { if (c === '{') { depth++; started = true } else if (c === '}') depth-- }
      end = l
      if (!started && l > i) break
    }
    for (let l = i; l <= end; l++) {
      const line = lines[l]
      if (line.trimStart().startsWith('//')) continue
      HANDLER_KEY.lastIndex = 0
      let m
      while ((m = HANDLER_KEY.exec(line))) {
        const v = scanValue(lines, l, m.index + m[0].length)
        out.push({ text: v.text, a: l, b: v.endLine })
      }
    }
    const varName = /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(lines[i])?.[1]
    if (varName && chain[0]) {
      const v = escRe(varName)
      const re = new RegExp('\\b' + v + '\\s*(?:\\?)?\\.(?:addEventListener\\(\\s*[\'"][a-z]+[\'"]\\s*,\\s*|(on[a-z]+)\\s*=\\s*)')
      for (let l = i + 1; l <= Math.min(chain[0].end, i + 200); l++) {
        const m = re.exec(lines[l])
        if (!m) continue
        const v2 = scanValue(lines, l, m.index + m[0].length)
        out.push({ text: v2.text, a: l, b: v2.endLine })
      }
    }
    return out
  }

  // element -> endpoint / message
  const outElements = []
  for (const el of rawElements) {
    const chain = el._spans
    const file = el.file
    let hits = []
    let handlerResolved = false
    const hvs = handlerValues(file, el, chain)
    handlerTargets = []
    for (const hv of hvs) {
      const r = analyzeHandler(file, hv.text, hv.a, hv.b, chain)
      if (r.resolved || r.hits.length) handlerResolved = true
      hits.push(...r.hits)
    }
    // L173: the element's own handler functions (file, name, start line), at most 2, for the screen context's code excerpt
    const handlers = []
    for (const t of handlerTargets) if (!handlers.some(h => h.file === t.file && h.symbol === t.span.name)) handlers.push({ file: t.file, symbol: t.span.name, line: t.span.start + 1 })
    handlerTargets = null
    if (!hits.length && !handlerResolved) {
      const { lines: fl } = fileInfo.get(file)
      for (let depth = 0; depth < chain.length; depth++) {
        const sp = chain[depth]
        if (depth > 0 && sp.end - sp.start > 400) continue
        const via = depth === 0 ? 'function' : 'ancestor'
        for (const h of hitsIn(file, sp.start, sp.end)) hits.push({ ...h, via })
        if (hits.length) break
        hits.push(...calleeHits(file, sp))
        if (hits.length) break
      }
    }
    for (const h of hits) h.confidence = CONF_OF[h.via]
    hits.sort((a, b) => RANK[a.confidence] - RANK[b.confidence] || a.line - b.line || (a.file + (a.path ?? a.name) < b.file + (b.path ?? b.name) ? -1 : 1))
    const targets = new Map()
    const keepEdge = (to, type, h) => {
      const key = `${type}>${to}`
      if (targets.has(key)) return
      targets.set(key, true)
      addEdge(el.id, to, type, { via: h.via, confidence: h.confidence, callLine: h.line, ...(h.file !== file ? { callFile: h.file } : {}), literal: h.kind === 'endpoint' ? h.path : h.name })
    }
    for (const h of hits) {
      if (h.kind === 'message') { keepEdge(`${h.msgKind === 'event' ? 'event' : 'msg'}:${h.name}`, 'sends', h); continue }
      for (const e of endpoints) {
        if (matchPath(e.path, h.path) && !(e.path.endsWith('/*') && endpoints.some(o => o !== e && !o.path.endsWith('/*') && matchPath(o.path, h.path)))) keepEdge(e.id, 'calls', h)
      }
    }
    const { _spans, _lines, ...clean } = el
    if (handlers.length) clean.handlers = handlers.slice(0, 2)
    clean.handlerTrace = hvs.length === 0 ? 'none' : (handlerResolved ? 'resolved' : 'unresolved')
    clean.calls = hits.filter(h => h.kind === 'endpoint').map(h => h.path).filter((v, i, a) => a.indexOf(v) === i).sort()
    clean.linked = [...targets.keys()].some(k => k.startsWith('calls>') || k.startsWith('sends>'))
    clean.linkedEndpoint = [...targets.keys()].some(k => k.startsWith('calls>'))
    const confs = hits.length ? hits.map(h => h.confidence).sort((a, b) => RANK[a] - RANK[b])[0] : null
    clean.confidence = clean.linked ? confs : null
    outElements.push(clean)
  }

  // messages: element -> message -> handler
  const byMsg = new Map()
  const msgId = s => `${s.kind === 'event' ? 'event' : 'msg'}:${s.name}`
  for (const s of msgSends) if (s.name) (byMsg.get(msgId(s)) ?? byMsg.set(msgId(s), { id: msgId(s), name: s.name, kind: s.kind, senders: [], handlers: [] }).get(msgId(s))).senders.push(`${s.file}:${s.line}`)
  for (const h of msgHandlers) {
    if (!h.name) continue
    const id = msgId(h)
    if (!byMsg.has(id) && h.kind === 'event') continue
    const rec = byMsg.get(id) ?? byMsg.set(id, { id, name: h.name, kind: h.kind, senders: [], handlers: [] }).get(id)
    rec.handlers.push({ file: h.file, line: h.line, fn: h.fn })
  }
  const messages = [...byMsg.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const m of messages) {
    m.senders = [...new Set(m.senders)].sort()
    m.handlers.sort((a, b) => (a.file + String(a.line).padStart(8, '0') < b.file + String(b.line).padStart(8, '0') ? -1 : 1))
    for (const h of m.handlers) addEdge(m.id, `${h.file}:${h.line}`, 'handled-by', { fn: h.fn })
  }

  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
  let sseEvents = null
  if (eventLinks) {
    sseEvents = buildSseLinks({ uiFiles, helperFiles, fileInfo, read, outElements, resolveFnRaw })
    for (const ev of sseEvents) {
      const seenEmit = new Set()
      for (const e of ev.emitters) if (!seenEmit.has(e.file)) { seenEmit.add(e.file); addEdge(e.file, ev.id, 'emits', { callLine: e.line, how: e.how }) }
      for (const h of ev.handlers) {
        addEdge(ev.id, `${h.file}:${h.line}`, 'sse-handled-by', { fn: h.fn })
        for (const c of h.updates) for (const el of c.elements) addEdge(ev.id, el, 'updates', { via: c.fn, confidence: c.depth === 1 ? 'arg' : c.depth === 2 ? 'callee' : 'state', callLine: c.line })
      }
    }
  }
  edges.sort((a, b) => cmp(a.type + a.from + a.to + (a.callLine ?? ''), b.type + b.from + b.to + (b.callLine ?? '')))
  // L173: where the map was made (a path relative to the repository, never an absolute one) and a fingerprint of every source file it read,
  // so a reader can tell that a function's recorded place still holds before it quotes the code.
  const sources = {}
  for (const f of [...uiFiles, ...helperFiles]) if (SAFE_KEY(f)) sources[f] = { sha1: createHash('sha1').update(read(f)).digest('hex') }
  // L202: element -> other files (handlers, constants, imports, shared class/id strings); off unless asked, so a map without it is byte for byte as before.
  let linkStats = null
  if (fileLinks) {
    const cssFiles = uiDirs.flatMap(d => walk(path.join(root, d), root, n => n.endsWith('.css'))).filter(f => !/\/vendor\//.test(f)).sort()
    linkStats = addScreenLinks({ files: uiFiles, cssFiles, fileInfo, read, elements: outElements, statementText })
  }
  const res = { root: { rel: repoRelative(root) }, sources, elements: outElements, endpoints, messages, modules, stores, tables, edges }
  if (sseEvents) res.sseEvents = sseEvents
  res.summary = summarize(res, { unresolvedSends: msgSends.filter(s => !s.name).length })
  if (linkStats) res.summary.fileLinks = linkStats
  if (actionElements) res.summary.actionElements = actionTotals
  return res
}

// ---------- bridge SSE events -> overlay handler -> screen elements (L181) ----------
const EVENT_NAME = /^[a-z][\w]*(?:[.-][\w]+)*$/
const EMIT_CALL = /\b(?:broadcast|emitLegacy|emit|broadcastEvent)\s*\(/g
export function buildSseLinks({ uiFiles, helperFiles, fileInfo, read, outElements, resolveFnRaw }) {
  const events = new Map()
  const rec = name => events.get(name) ?? events.set(name, { id: 'sse:' + name, name, emitters: [], handlers: [] }).get(name)
  // 1. who emits: type: 'x' inside a broadcast/emit call; <NAME>_SSE_EVENT = 'x'
  const helperLines = new Map()
  const typeConsts = new Map()
  for (const f of helperFiles) {
    const lines = read(f).split('\n')
    helperLines.set(f, lines)
    const tc = new Map()
    for (const ln of lines) { const m = /^(?:export\s+)?const\s+([A-Z][A-Z0-9_]*(?:TYPE|EVENT)[A-Z0-9_]*)\s*=\s*(?:'([^'\n]*)'|"([^"\n]*)")/.exec(ln); if (m && EVENT_NAME.test(m[2] ?? m[3])) tc.set(m[1], m[2] ?? m[3]) }
    typeConsts.set(f, tc)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (line.trimStart().startsWith('//')) continue
      EMIT_CALL.lastIndex = 0
      let m
      while ((m = EMIT_CALL.exec(line))) {
        if (/(?:function|=>)\s*$|\.\s*$/.test(line.slice(0, m.index)) && !/\.\s*$/.test(line.slice(0, m.index))) continue
        const text = scanValue(lines, i, m.index + m[0].length, { stopComma: false, maxLines: 25 }).text
        const t = /\btype\s*:\s*(?:'([^'\n]*)'|"([^"\n]*)")/.exec(text)
        const name = t && (t[1] ?? t[2])
        if (name && EVENT_NAME.test(name)) rec(name).emitters.push({ file: f, line: i + 1, how: 'call' })
      }
      const ct = /\btype\s*:\s*([A-Z][A-Z0-9_]*)\b/.exec(line)
      if (ct && typeConsts.get(f)?.has(ct[1])) rec(typeConsts.get(f).get(ct[1])).emitters.push({ file: f, line: i + 1, how: 'const-type' })
      const c = /\b[A-Z][A-Z0-9_]*SSE_EVENT\s*=\s*(?:'([^'\n]*)'|"([^"\n]*)")/.exec(line)
      if (c && EVENT_NAME.test(c[1] ?? c[2])) rec(c[1] ?? c[2]).emitters.push({ file: f, line: i + 1, how: 'const' })
    }
  }
  // 2. who handles: switch (x.type) { case 'name': ... } in the overlay; a switch counts when one of its cases is a name something emits
  const dispatchers = []
  for (const f of uiFiles) {
    const { lines, spans } = fileInfo.get(f)
    for (let i = 0; i < lines.length; i++) {
      const sw = /\bswitch\s*\(\s*[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*\??\.type\s*\)\s*\{/.exec(lines[i])
      if (!sw || lines[i].trimStart().startsWith('//')) continue
      let depth = 0, end = i, started = false
      const cases = [] // { line, names: [], bodyStart }
      for (let l = i; l < lines.length && l < i + 400; l++) {
        const code = lines[l].replace(STR_RE, '""').replace(/\/\/.*$/, '')
        const startDepth = depth
        if (l === i) { depth = 1; started = true }
        else {
          if (depth === 1) {
            const cm = /^\s*(?:case\s+(?:'([^']*)'|"([^"]*)")\s*:|default\s*:)/.exec(lines[l])
            if (cm) {
              const nm = cm[1] ?? cm[2]
              const last = cases[cases.length - 1]
              if (last && last.bodyStart === null) { if (nm != null) last.names.push(nm) }
              else cases.push({ line: l, names: nm != null ? [nm] : [], bodyStart: null })
              // text after the label on this line, or a following line, is the body
              const rest = lines[l].replace(/^\s*(?:case\s+(?:'[^']*'|"[^"]*")\s*:|default\s*:)/, '').trim()
              if (rest) cases[cases.length - 1].bodyStart = l
            } else if (/\S/.test(code) && cases.length && cases[cases.length - 1].bodyStart === null) cases[cases.length - 1].bodyStart = l
          } else if (cases.length && cases[cases.length - 1].bodyStart === null && /\S/.test(code)) cases[cases.length - 1].bodyStart = l
          for (const ch of code) { if (ch === '{') depth++; else if (ch === '}') depth-- }
        }
        if (l === i) for (const ch of code.slice(sw.index + sw[0].length)) { if (ch === '{') depth++; else if (ch === '}') depth-- }
        end = l
        if (started && depth <= 0) break
        void startDepth
      }
      for (let k = 0; k < cases.length; k++) {
        const c = cases[k]
        c.bodyStart ??= c.line
        c.bodyEnd = (k + 1 < cases.length ? cases[k + 1].line : end) - (k + 1 < cases.length ? 1 : 0)
        if (c.bodyEnd < c.bodyStart) c.bodyEnd = c.bodyStart
      }
      dispatchers.push({ file: f, spans, lines, cases, fn: enclosingName(spans, i) })
    }
  }
  // `x.type === 'name'` guards (statement body: the rest of the line, or the block it opens), for names something emits
  const emittedNow = new Set(events.keys())
  for (const f of uiFiles) {
    const { lines, spans } = fileInfo.get(f)
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trimStart().startsWith('//')) continue
      const m = /\b[A-Za-z_$][\w$]*\??\.type\s*===\s*(?:'([^']*)'|"([^"]*)")/.exec(lines[i])
      const name = m && (m[1] ?? m[2])
      if (!name || !emittedNow.has(name)) continue
      const rest = lines[i].slice(m.index + m[0].length)
      let depth = 0, end = i
      for (let l = i; l < Math.min(lines.length, i + 30); l++) {
        for (const ch of (l === i ? rest : lines[l]).replace(STR_RE, '""')) { if (ch === '{') depth++; else if (ch === '}') depth-- }
        end = l
        if (depth <= 0) break
      }
      dispatchers.push({ file: f, spans, lines, cases: [{ line: i, names: [name], bodyStart: i, bodyEnd: end }], fn: enclosingName(spans, i), guard: true })
    }
  }
  const emitted = new Set(events.keys())
  for (const d of dispatchers) {
    if (d.guard) { d.live = true; continue }
    if (!d.cases.some(c => c.names.some(n => emitted.has(n)))) continue
    d.live = true
    for (const c of d.cases) for (const n of c.names) if (EVENT_NAME.test(n)) rec(n)
  }
  // 3. a handled name that is only a literal `type: 'x'` in a bridge file (frames built elsewhere and passed on)
  for (const [name, ev] of events) {
    if (ev.emitters.length || !dispatchers.some(d => d.live && d.cases.some(c => c.names.includes(name)))) continue
    for (const f of helperFiles) {
      const lines = helperLines.get(f)
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].trimStart().startsWith('//')) continue
        if (new RegExp('\\btype\\s*:\\s*[\'"]' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\'"]').test(lines[i])) ev.emitters.push({ file: f, line: i + 1, how: 'literal' })
      }
    }
  }
  // 4. each handled case: the functions it calls (same file, one level) and the screen elements those functions build
  const elsByFile = new Map()
  for (const el of outElements) (elsByFile.get(el.file) ?? elsByFile.set(el.file, []).get(el.file)).push(el)
  const STATE_NOISE = new Set(['codex', 'status', 'config', 'detail', 'details', 'result', 'before', 'after', 'value', 'values', 'event', 'events', 'items', 'thread', 'threads'])
  const spanKeys = new Map() // file:start -> Set of .names read in that function
  const readIndex = new Map() // key -> [element ids]
  for (const el of outElements) {
    const chain = el.fnChain.length ? fileInfo.get(el.file).spans.filter(sp => sp.name === el.fn && sp.start <= el.line - 1 && sp.end >= el.line - 1).sort((a, b) => b.start - a.start)[0] : null
    if (!chain || chain.end - chain.start > 200) continue
    const ck = el.file + ':' + chain.start
    if (!spanKeys.has(ck)) spanKeys.set(ck, stateReads(fileInfo.get(el.file).lines.slice(chain.start, chain.end + 1).join('\n').replace(STR_RE, '""')))
    for (const k of spanKeys.get(ck)) (readIndex.get(k) ?? readIndex.set(k, []).get(k)).push(el.id)
  }
  const readersOf = k => [...new Set(readIndex.get(k) ?? [])].sort()
  const NOT_CALL = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'await', 'async', 'new', 'void', 'delete', 'update', 'emit', 'Boolean', 'String', 'Number', 'Array', 'Object', 'Promise', 'Math', 'JSON', 'Date', 'Error', 'Set', 'Map', 'setTimeout', 'clearTimeout', 'fetch'])
  for (const d of dispatchers) {
    if (!d.live) continue
    for (const c of d.cases) {
      const body = d.lines.slice(c.bodyStart, c.bodyEnd + 1).join('\n').replace(/\/\/.*$/gm, '')
      const calls = new Map() // fn name -> first line
      body.split('\n').forEach((ln, off) => {
        for (const m of ln.replace(STR_RE, '""').matchAll(/(^|[^\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) if (!NOT_CALL.has(m[2]) && !calls.has(m[2])) calls.set(m[2], c.bodyStart + off + 1)
      })
      const updates = []
      for (const [fnName, line] of [...calls].sort((a, b) => cmpStr(a[0], b[0]))) {
        const target = resolveFnRaw(fnName, d.file, c.bodyStart, false)
        if (!target || target.span.end - target.span.start > 400) continue
        const inSpan = (sp, file) => (elsByFile.get(file) ?? []).filter(e => e.line - 1 >= sp.start && e.line - 1 <= sp.end).map(e => e.id).sort()
        let els = inSpan(target.span, target.file), depth = 1
        if (!els.length) {
          // one more step: the same-file functions this function calls
          const tl = fileInfo.get(target.file).lines
          const tbody = tl.slice(target.span.start, target.span.end + 1).join('\n').replace(/\/\/.*$/gm, '').replace(STR_RE, '""')
          const seen = new Set([fnName])
          for (const m of tbody.matchAll(/(^|[^\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
            if (NOT_CALL.has(m[2]) || seen.has(m[2])) continue
            seen.add(m[2])
            const t2 = resolveFnRaw(m[2], target.file, target.span.start, false)
            if (!t2 || t2.file !== target.file || t2.span.end - t2.span.start > 400 || t2.span.start === target.span.start) continue
            els.push(...inSpan(t2.span, t2.file))
          }
          els = [...new Set(els)].sort()
          depth = 2
        }
        updates.push({ fn: fnName, line, depth, target: { file: target.file, line: target.span.start + 1 }, elements: els.slice(0, 20) })
      }
      // state keys this case (and the functions it calls, one level) writes: state.codex.K = ..., update({ K, ... }); elements whose function reads .K are what the screen redraws
      const writeTexts = [body]
      for (const [fnName] of calls) {
        const t = resolveFnRaw(fnName, d.file, c.bodyStart, false)
        if (t && t.span.end - t.span.start <= 150) writeTexts.push(fileInfo.get(t.file).lines.slice(t.span.start, t.span.end + 1).join('\n').replace(/\/\/.*$/gm, ''))
      }
      const keys = new Set()
      for (const txt of writeTexts) {
        for (const m of txt.matchAll(/\bstate\.codex\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)) keys.add(m[1])
        for (const m of txt.matchAll(/(?:^|[^\w$.])update\(\s*\{/g)) {
          const li = txt.slice(0, m.index).split('\n').length - 1
          for (const k of objectKeys(txt.split('\n'), li, m.index - txt.lastIndexOf('\n', m.index - 1) - 1 + m[0].length - 1)) keys.add(k)
        }
      }
      const stateUpdates = []
      for (const k of [...keys].sort()) {
        if (k.length < 6 || STATE_NOISE.has(k)) continue
        const els = readersOf(k)
        if (els.length) stateUpdates.push({ fn: 'state:' + k, line: c.bodyStart + 1, depth: 3, total: els.length, elements: els.slice(0, 25) })
      }
      for (const n of c.names) {
        if (!EVENT_NAME.test(n)) continue
        rec(n).handlers.push({ file: d.file, line: c.line + 1, fn: d.fn, calls: [...calls.keys()].sort(), rerender: /\b(?:update|emit)\s*\(/.test(body), updates: [...updates.filter(u => u.elements.length), ...stateUpdates] })
      }
    }
  }
  const out = [...events.values()].sort((a, b) => cmpStr(a.id, b.id))
  for (const ev of out) {
    ev.emitters.sort((a, b) => cmpStr(a.file, b.file) || a.line - b.line)
    ev.handlers.sort((a, b) => cmpStr(a.file, b.file) || a.line - b.line)
  }
  return out
}
// top-level keys of the object literal whose '{' is at (li, col)
function objectKeys(lines, li, col) {
  const text = scanValue(lines, li, col + 1, { stopComma: false, maxLines: 25 }).text
  const keys = []
  let depth = 0, cur = '', quote = null
  const flush = () => { const m = /^\s*([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(cur); if (m) keys.push(m[1]); cur = '' }
  for (const c of text) {
    if (quote) { cur += c; if (c === quote) quote = null; continue }
    if (c === "'" || c === '"' || c === '`') { quote = c; cur += c; continue }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (c === ',' && depth === 0) { flush(); continue }
    cur += c
  }
  flush()
  return keys
}
// names read from the UI state object: state.codex.K, codex.K, state.K, or { K } = state.codex
function stateReads(text) {
  const out = new Set()
  for (const m of text.matchAll(/\b(?:state\.codex|codex|state)\??\.([A-Za-z_$][\w$]*)/g)) out.add(m[1])
  for (const m of text.matchAll(/\{([^{}]*)\}\s*=\s*(?:state\.)?codex\b/g)) for (const k of m[1].split(',')) { const n = /^\s*([A-Za-z_$][\w$]*)/.exec(k)?.[1]; if (n) out.add(n) }
  return out
}
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const enclosingName = (spans, i) => { let best = null; for (const sp of spans) if (sp.start <= i && sp.end >= i && (!best || sp.start >= best.start)) best = sp; return best?.name ?? null }

export function summarize(r, extra = {}) {
  const calls = r.edges.filter(e => e.type === 'calls')
  const sends = r.edges.filter(e => e.type === 'sends')
  const linkedEl = new Set(calls.map(e => e.from))
  const linkedAny = new Set([...calls, ...sends].map(e => e.from))
  const storeOfModule = new Map()
  for (const e of r.edges) if (e.type === 'uses-store') (storeOfModule.get(e.from) ?? storeOfModule.set(e.from, []).get(e.from)).push(e.to)
  const epWithStore = new Set()
  for (const e of r.endpoints) if (storeOfModule.has(e.file)) epWithStore.add(e.id)
  const reached = new Set(calls.map(e => e.to))
  const withText = r.elements.filter(e => e.testid || e.ariaLabel || e.title || e.text || e.role)
  const total = r.elements.length
  const ratio = n => (total ? Math.round(n / total * 1000) / 1000 : 0)
  const bestOf = new Map() // element -> best confidence among its endpoint edges
  for (const e of calls) { const c = e.confidence ?? (e.via === 'callee' ? 'callee' : 'direct'); if (!bestOf.has(e.from) || RANK[c] < RANK[bestOf.get(e.from)]) bestOf.set(e.from, c) }
  const byConf = { direct: 0, arg: 0, callee: 0 }
  const elByConf = { direct: 0, arg: 0, callee: 0 }
  for (const e of calls) { const c = e.confidence ?? (e.via === 'callee' ? 'callee' : 'direct'); if (Object.hasOwn(byConf, c)) byConf[c]++ }
  for (const c of bestOf.values()) if (Object.hasOwn(elByConf, c)) elByConf[c]++
  const storeVia = {}
  const epStoreVia = {}
  for (const e of r.edges) if (e.type === 'uses-store') incCount(storeVia, e.via)
  for (const ep of r.endpoints) {
    const vs = (r.edges.filter(e => e.type === 'uses-store' && e.from === ep.file).map(e => e.via))
    if (vs.length) { const v = ['self', 'import', 'stem', 'inject', 'inject-alias'].find(x => vs.includes(x)); if (v) incCount(epStoreVia, v) }
  }
  const msgByConf = {}
  for (const e of sends) incCount(msgByConf, e.confidence)
  const msgs = r.messages ?? []
  return {
    elements: total,
    elementsWithStableId: withText.length,
    endpoints: r.endpoints.length,
    modules: r.modules.length,
    stores: r.stores.length,
    tables: r.tables.length,
    edges: r.edges.length,
    elementToEndpointEdges: calls.length,
    elementToEndpointEdgesByConfidence: byConf,
    elementsWithEndpointDirect: elByConf.direct,
    elementsWithEndpoint: linkedEl.size,
    elementsWithEndpointByConfidence: elByConf,
    elementsWithEndpointRatioByConfidence: { direct: ratio(elByConf.direct), arg: ratio(elByConf.arg), callee: ratio(elByConf.callee) },
    elementsWithoutData: total - linkedEl.size,
    elementsWithoutDataRatio: total ? Math.round((1 - linkedEl.size / total) * 1000) / 1000 : 0,
    elementsWithEndpointOrMessage: linkedAny.size,
    endpointsReachedByElement: reached.size,
    endpointsWithStore: epWithStore.size,
    endpointsWithoutStore: r.endpoints.length - epWithStore.size,
    endpointsWithStoreByVia: epStoreVia,
    moduleStoreEdgesByVia: storeVia,
    elementsWithHandler: r.elements.filter(e => e.handlerTrace && e.handlerTrace !== 'none').length,
    elementsHandlerResolved: r.elements.filter(e => e.handlerTrace === 'resolved').length,
    elementsHandlerUnresolved: r.elements.filter(e => e.handlerTrace === 'unresolved').length,
    messages: msgs.length,
    messagesWithHandler: msgs.filter(m => m.handlers.length).length,
    messagesWithSender: msgs.filter(m => m.senders.length).length,
    messageSendsUnresolvedName: extra.unresolvedSends ?? 0,
    elementToMessageEdges: sends.length,
    elementToMessageEdgesByConfidence: msgByConf,
    ...(r.sseEvents ? sseSummary(r) : {}),
  }
}

function sseSummary(r) {
  const ev = r.sseEvents
  const up = r.edges.filter(e => e.type === 'updates')
  return {
    sseEvents: ev.length,
    sseEventsWithEmitter: ev.filter(e => e.emitters.length).length,
    sseEventsWithHandler: ev.filter(e => e.handlers.length).length,
    sseEventsWithEmitterAndHandler: ev.filter(e => e.emitters.length && e.handlers.length).length,
    sseEventsWithElement: new Set(up.map(e => e.from)).size,
    sseEmitEdges: r.edges.filter(e => e.type === 'emits').length,
    sseHandlerEdges: r.edges.filter(e => e.type === 'sse-handled-by').length,
    sseUpdateEdges: up.length,
    sseEventLinks: r.edges.filter(e => e.type === 'emits' || e.type === 'sse-handled-by' || e.type === 'updates').length,
    sseElementsReached: new Set(up.map(e => e.to)).size,
  }
}

function main(argv) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  let out = null
  let actionElements = true // CLI: the L205 action/spec elements are on too (--no-action-elements)
  let fileLinks = true // CLI: the L202 file links are on too (--no-file-links)
  let eventLinks = true // CLI: the L181 links are on; buildScreenMap() itself stays off unless asked
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') { if (i + 1 >= argv.length) { console.error('missing value for --root'); process.exitCode = 2; return } root = path.resolve(argv[++i]) }
    else if (argv[i] === '--out') { if (i + 1 >= argv.length) { console.error('missing value for --out'); process.exitCode = 2; return } out = path.resolve(argv[++i]) }
    else if (argv[i] === '--no-event-links') eventLinks = false
    else if (argv[i] === '--no-file-links') fileLinks = false
    else if (argv[i] === '--no-action-elements') actionElements = false
    else { console.error(`unknown argument: ${argv[i]}`); process.exitCode = 2; return }
  }
  const map = buildScreenMap({ root, eventLinks, fileLinks, actionElements })
  const json = JSON.stringify(map, null, 2) + '\n'
  if (out) { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, json) }
  else process.stdout.write(json)
  console.error(JSON.stringify(map.summary))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
