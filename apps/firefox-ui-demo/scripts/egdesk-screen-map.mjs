#!/usr/bin/env node
// Screen -> code -> data map (round m, lane L160). Static, deterministic, no execution of the scanned code.
// element (overlay) -> endpoint (bridge route) -> module (helper file serving it) -> store (file with CREATE TABLE) -> table.
// Usage: node scripts/egdesk-screen-map.mjs [--root <dir>] [--out <file>]
import fs from 'node:fs'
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

// ---------- endpoints ----------
function regexToPath(src) {
  let s = src.replace(/^\^/, '').replace(/\$$/, '').replace(/\\\//g, '/')
  s = s.replace(/\$\{([A-Z_]+)\}/g, (_, n) => ':' + n.toLowerCase())
  s = s.replace(/\([^()]*\)/g, ':param').replace(/\\\./g, '.')
  s = s.replace(/\?$/, '')
  return s
}
const PATHLIT = /^\/[A-Za-z0-9_\-:./]+$/

export function extractEndpoints(file, text) {
  const out = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.trimStart().startsWith('//')) continue
    // route table rows: ['GET', /^\/v1\/x$/, 'name']  or new RegExp(`^/v1/x/${ID}$`)
    const row = /\[\s*'(GET|POST|PUT|DELETE|PATCH)'\s*,\s*(?:\/(\^[^/].*?)\/[a-z]*|new RegExp\(\s*[`'"](.+?)[`'"]\s*\))\s*,\s*'([\w-]+)'/.exec(line)
    if (row) {
      const p = regexToPath(row[2] ?? row[3])
      if (p.startsWith('/')) out.push({ method: row[1], path: p, file, line: i + 1, handler: row[4] })
      continue
    }
    if (!/\b(?:route|pathname|path)\b/.test(line)) continue
    if (!/(===|!==|startsWith|includes|case\b)/.test(line)) continue
    const method = /method\s*===\s*'(GET|POST|PUT|DELETE|PATCH)'/.exec(line)?.[1] ?? null
    const methodsIn = method ? [method] : (/method\s*===\s*'OPTIONS'/.test(line) ? [] : ['*'])
    const prefix = /startsWith\(\s*'([^']+)'/.exec(line)?.[1] ?? null
    for (const lit of literals(line)) {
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

// ---------- main builder ----------
export function buildScreenMap({ root, uiDirs = ['overlay'], helperDir = 'helper' } = {}) {
  const uiFiles = uiDirs.flatMap(d => walk(path.join(root, d), root, n => /\.(uc\.js|sys\.mjs|mjs|js)$/.test(n) && !isTest(n)))
    .filter(f => !/\/vendor\//.test(f)).sort()
  const helperFiles = walk(path.join(root, helperDir), root, n => /\.mjs$/.test(n) && !isTest(n)).sort()
  const read = f => fs.readFileSync(path.join(root, f), 'utf8')

  // elements + their fetch literals
  const elements = []
  const fileLines = new Map()
  const fetchHits = [] // {file, line, path}
  for (const f of uiFiles) {
    const text = read(f)
    const { elements: els, lines, spans } = extractElements(f, text)
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trimStart().startsWith('//')) continue
      for (const lit of literals(lines[i])) {
        const m = /^(?:https?:\/\/127\.0\.0\.1:\d+)?(\/[A-Za-z][\w\-/.${}:]*)/.exec(lit)
        if (m && /fetch|json|request|post|get|send|api|url|path|bridge|http/i.test(lines[i])) fetchHits.push({ file: f, line: i + 1, path: normLiteral(m[1]) })
      }
    }
    fileLines.set(f, { lines, spans })
    for (const el of els) { el._lines = lines.length; elements.push({ el, spans }) }
  }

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
  // module -> store (direct import, else same stem, else one hop through a non-hub import)
  for (const m of modules) {
    const direct = new Set(imports.get(m.file) ?? [])
    const linked = new Map()
    for (const s of stores) if (direct.has(s.id)) linked.set(s.id, 'import')
    for (const s of stores) if (!linked.has(s.id) && s.id !== m.file && stem(s.id) === stem(m.file)) linked.set(s.id, 'stem')
    if (storeSet.has(m.file)) linked.set(m.file, 'self')
    for (const [s, via] of [...linked].sort()) addEdge(m.file, s, 'uses-store', { via })
  }
  // store -> table
  for (const t of tables) addEdge(t.store, t.id, 'has-table')

  // element -> endpoint
  const outElements = []
  for (const { el, spans } of elements) {
    const chain = el._spans
    const hits = []
    const { lines: fl, spans: fs_ } = fileLines.get(el.file)
    const hitsIn = (a, b) => fetchHits.filter(h => h.file === el.file && h.line - 1 >= a && h.line - 1 <= b)
    for (let depth = 0; depth < chain.length; depth++) {
      const sp = chain[depth]
      if (depth > 0 && sp.end - sp.start > 400) continue
      const via = depth === 0 ? 'function' : 'ancestor'
      for (const h of hitsIn(sp.start, sp.end)) hits.push({ ...h, via })
      if (hits.length) break
      // callees: local functions invoked inside this span (one hop, small bodies only)
      const seen = new Set([sp.name])
      let frontier = [sp]
      for (let hop = 0; hop < 1 && !hits.length; hop++) {
        const next = []
        for (const f0 of frontier) {
          const body = fl.slice(f0.start, f0.end + 1).join('\n')
          for (const cand of fs_) {
            if (seen.has(cand.name) || cand.end - cand.start > 150 || cand.start === f0.start) continue
            if (!new RegExp('\\b' + cand.name.replace(/\$/g, '\\$') + '\\s*\\(|[:,(=]\\s*' + cand.name.replace(/\$/g, '\\$') + '\\s*[,)}]').test(body)) continue
            seen.add(cand.name); next.push(cand)
            for (const h of hitsIn(cand.start, cand.end)) hits.push({ ...h, via: 'callee' })
          }
        }
        frontier = next
      }
      if (hits.length) break
    }
    const targets = new Set()
    for (const h of hits.sort((a, b) => a.line - b.line || (a.path < b.path ? -1 : 1))) {
      for (const e of endpoints) {
        if (matchPath(e.path, h.path) && !(e.path.endsWith('/*') && endpoints.some(o => o !== e && !o.path.endsWith('/*') && matchPath(o.path, h.path)))) {
          const key = `${el.id}>${e.id}`
          if (!targets.has(key)) { targets.add(key); addEdge(el.id, e.id, 'calls', { via: h.via, callLine: h.line, literal: h.path }) }
        }
      }
    }
    const { _spans, _lines, ...clean } = el
    clean.calls = hits.map(h => h.path).filter((v, i, a) => a.indexOf(v) === i).sort()
    clean.linked = [...targets].length > 0
    outElements.push(clean)
  }

  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
  edges.sort((a, b) => cmp(a.type + a.from + a.to + (a.callLine ?? ''), b.type + b.from + b.to + (b.callLine ?? '')))
  const res = { elements: outElements, endpoints, modules, stores, tables, edges }
  res.summary = summarize(res)
  return res
}

export function summarize(r) {
  const calls = r.edges.filter(e => e.type === 'calls')
  const linkedEl = new Set(calls.map(e => e.from))
  const epWithStore = new Set()
  const storeOfModule = new Map()
  for (const e of r.edges) if (e.type === 'uses-store') (storeOfModule.get(e.from) ?? storeOfModule.set(e.from, []).get(e.from)).push(e.to)
  for (const e of r.endpoints) if (storeOfModule.has(e.file)) epWithStore.add(e.id)
  const reached = new Set(calls.map(e => e.to))
  const withText = r.elements.filter(e => e.testid || e.ariaLabel || e.title || e.text || e.role)
  return {
    elements: r.elements.length,
    elementsWithStableId: withText.length,
    endpoints: r.endpoints.length,
    modules: r.modules.length,
    stores: r.stores.length,
    tables: r.tables.length,
    edges: r.edges.length,
    elementToEndpointEdges: calls.length,
    elementsWithEndpointDirect: new Set(calls.filter(e => e.via !== 'callee').map(e => e.from)).size,
    elementsWithEndpoint: linkedEl.size,
    elementsWithoutData: r.elements.length - linkedEl.size,
    elementsWithoutDataRatio: r.elements.length ? Math.round((1 - linkedEl.size / r.elements.length) * 1000) / 1000 : 0,
    endpointsReachedByElement: reached.size,
    endpointsWithStore: epWithStore.size,
    endpointsWithoutStore: r.endpoints.length - epWithStore.size,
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
