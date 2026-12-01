#!/usr/bin/env node
// Screen -> code -> data map (round m, lane L160). Static, deterministic, no execution of the scanned code.
// element (overlay) -> endpoint (bridge route) -> module (helper file serving it) -> store (file with CREATE TABLE) -> table.
// Usage: node scripts/egdesk-screen-map.mjs [--root <dir>] [--out <file>]
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SKIP_DIRS = new Set(['node_modules', 'vendor', '.git'])
const posix = p => p.split(path.sep).join('/')

function walk(dir, base, accept, out = []) {
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(full, base, accept, out) }
    else if (accept(e.name)) out.push(posix(path.relative(base, full)))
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

export function extractElements(file, text) {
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
export function extractMessages(file, lines, spans, byName, global) {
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
      const name = nameFromArg(arg, ctx)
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
  const re = /(?:^|\n)\s*(?:import\b[^'"\n]*?from\s*|import\s*|export\b[^'"\n]*?from\s*)['"](\.[^'"]+)['"]/g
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
const RANK = { direct: 0, arg: 1, callee: 2 }
const CONF_OF = { inline: 'direct', function: 'direct', ancestor: 'direct', arg: 'arg', 'param-arg': 'arg', callee: 'callee' }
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

export function buildScreenMap({ root, uiDirs = ['overlay'], helperDir = 'helper' } = {}) {
  const uiFiles = uiDirs.flatMap(d => walk(path.join(root, d), root, n => /\.(uc\.js|sys\.mjs|mjs|js)$/.test(n) && !isTest(n)))
    .filter(f => !/\/vendor\//.test(f)).sort()
  const helperFiles = walk(path.join(root, helperDir), root, n => /\.mjs$/.test(n) && !isTest(n)).sort()
  const read = f => fs.readFileSync(path.join(root, f), 'utf8')

  // pass 1: parse every UI file (elements, constants, spans)
  const fileInfo = new Map()
  const rawElements = []
  const topDefs = new Map() // name -> top-level string defs across files (global fallback when unique)
  for (const f of uiFiles) {
    const text = read(f)
    const { elements: els, lines, spans } = extractElements(f, text)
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
    const { sends, handlers } = extractMessages(f, lines, spans, byName, globalConsts)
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
  const helperSet = new Set(helperFiles)
  const resolveImp = (from, spec) => {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec))
    return [base, base + '.mjs', base + '.js'].find(c => helperSet.has(c)) ?? null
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
      const n = cand.name.replace(/\$/g, '\\$')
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
    return new RegExp('[(,{\\s]' + name.replace(/\$/g, '\\$') + '\\s*(?:[,)}=:]|$)').test(sig.slice(sig.indexOf('(') + 1)) && sp.name !== name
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
          const km = new RegExp('(?:^|[{,\\s])' + name.replace(/\$/g, '\\$') + '\\s*(?::\\s*([\\s\\S]*?))?\\s*(?=,\\s*[A-Za-z_$][\\w$\'"-]*\\s*[:,}]|,?\\s*\\}|$)').exec(call.text)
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
      const v = varName.replace(/\$/g, '\\$')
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
  edges.sort((a, b) => cmp(a.type + a.from + a.to + (a.callLine ?? ''), b.type + b.from + b.to + (b.callLine ?? '')))
  // L173: where the map was made (a path relative to the repository, never an absolute one) and a fingerprint of every source file it read,
  // so a reader can tell that a function's recorded place still holds before it quotes the code.
  const sources = {}
  for (const f of [...uiFiles, ...helperFiles]) sources[f] = { sha1: createHash('sha1').update(read(f)).digest('hex') }
  const res = { root: { rel: repoRelative(root) }, sources, elements: outElements, endpoints, messages, modules, stores, tables, edges }
  res.summary = summarize(res, { unresolvedSends: msgSends.filter(s => !s.name).length })
  return res
}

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
  for (const e of calls) byConf[e.confidence ?? (e.via === 'callee' ? 'callee' : 'direct')]++
  for (const c of bestOf.values()) elByConf[c]++
  const storeVia = {}
  const epStoreVia = {}
  for (const e of r.edges) if (e.type === 'uses-store') storeVia[e.via] = (storeVia[e.via] ?? 0) + 1
  for (const ep of r.endpoints) {
    const vs = (r.edges.filter(e => e.type === 'uses-store' && e.from === ep.file).map(e => e.via))
    if (vs.length) { const v = ['self', 'import', 'stem', 'inject', 'inject-alias'].find(x => vs.includes(x)); epStoreVia[v] = (epStoreVia[v] ?? 0) + 1 }
  }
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
    elementToMessageEdgesByConfidence: sends.reduce((a, e) => (a[e.confidence] = (a[e.confidence] ?? 0) + 1, a), {}),
  }
}

function main(argv) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  let out = null
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') root = path.resolve(argv[++i])
    else if (argv[i] === '--out') out = path.resolve(argv[++i])
    else { console.error(`unknown argument: ${argv[i]}`); process.exit(2) }
  }
  const map = buildScreenMap({ root })
  const json = JSON.stringify(map, null, 2) + '\n'
  if (out) { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, json) }
  else process.stdout.write(json)
  console.error(JSON.stringify(map.summary))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
