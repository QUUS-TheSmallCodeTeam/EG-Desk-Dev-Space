// Action and spec elements for the static screen map (round m, lane L205). Static, deterministic, general rules only (no per-case entries).
// Used by extractElements(file, text, { actionElements: true }) (buildScreenMap({ actionElements: true }), CLI default on, --no-action-elements).
// What the one-line element rules miss, and what this adds (the map keeps its format; new kinds are in `kind`):
//   enrich      an element call whose props sit on the following lines (el('button', {\n id: ..., title: ... }, 'text')): the id, class, testid,
//               aria-label, title and text of the object fill the element's empty fields (no new element).
//   spec        an object literal with a static id (and a label, type, class, aria or handler key), or a static label with an action or handler key,
//               that is handed to some function that builds the DOM later: kind 'spec' (specType = its type).
//   table-row   the same object literal as a row of a declarative array (button list, registry): kind 'table-row'; the row's area is the enclosing
//               function, else the table's constant name.
//   key         an addEventListener('keydown' | 'keyup' | 'keypress') whose handler (inline, or a function of the same file) tests keys: kind 'key', text lists keys.
//   key-table   a row of a key table (a constant whose name says key, shortcut, hotkey or binding: { key: 'Escape', run } or 'Escape': handler): kind 'key-table'.
//   route       a function that routes input (its name has route, forward, dispatch, redirect or relay and wheel, pointer, mouse, key, gesture, scroll,
//               drag or touch), and every addEventListener('wheel'): kind 'route'.
// A new element is skipped when an existing element is already on its line. Area = the enclosing drawing function chain, like every element.

const KEY_TOKEN = /^(?:Escape|Enter|Tab|Space|Backspace|Delete|Home|End|PageUp|PageDown|Arrow\w+|Key[A-Z]|Digit\d|F\d{1,2}|[A-Za-z0-9])$/
const UI_KEYS = new Set(['type', 'label', 'title', 'text', 'textcontent', 'arialabel', 'aria-label', 'testid', 'data-testid', 'class', 'classname', 'role', 'icon', 'onclick', 'action', 'handler', 'shortcut'])
const ACTION_KEYS = ['action', 'handler', 'onclick', 'shortcut', 'command']
const ROUTE_NAME = /(?:route|forward|dispatch|redirect|relay)/i
const ROUTE_SUBJECT = /(?:wheel|pointer|mouse|key|gesture|scroll|drag|touch)/i
const KEY_TABLE_NAME = name => /(?:shortcut|hotkey|keymap|keybind|^keys?(?:[A-Z_]|$)|[a-z]Keys$|_KEYS?(?:_|$)|^KEYS?_)/i.test(name)
const MAX_OBJ_LINES = 16
const MAX_BODY_LINES = 60

const STATIC = s => typeof s === 'string' && !s.includes('${')

// strings blanked (quotes kept, content spaces), // comments cut; columns preserved
function mask(lines) {
  return lines.map(line => {
    let out = '', q = null
    for (let i = 0; i < line.length; i++) {
      const c = line[i]
      if (q) {
        if (c === '\\') { out += '  '; i++; continue }
        if (c === q) { q = null; out += c } else out += ' '
      } else if (c === '\'' || c === '"' || c === '`') { q = c; out += c }
      else if (c === '/' && line[i + 1] === '/') { out += ' '.repeat(line.length - i); break }
      else out += c
    }
    return out
  })
}

// the object literal around (li, col): { sl, sc, el, ec } or null (block bodies and objects longer than MAX_OBJ_LINES are not objects)
function objectAround(m, li, col) {
  let depth = 0, sl = -1, sc = -1
  outer: for (let l = li; l >= 0 && l >= li - 6; l--) {
    for (let c = (l === li ? col : m[l].length - 1); c >= 0; c--) {
      const ch = m[l][c]
      if (ch === '}') depth++
      else if (ch === '{') { if (depth === 0) { sl = l; sc = c; break outer } depth-- }
    }
  }
  if (sl < 0) return null
  const before = m[sl].slice(0, sc).trimEnd() || (sl > 0 ? m[sl - 1].trimEnd() : '')
  if (/[)>]$/.test(before) || /\b(?:else|try|finally|do)$/.test(before)) return null
  depth = 0
  for (let l = sl; l < m.length && l <= sl + MAX_OBJ_LINES; l++) {
    for (let c = l === sl ? sc : 0; c < m[l].length; c++) {
      if (m[l][c] === '{') depth++
      else if (m[l][c] === '}') { depth--; if (depth === 0) return { sl, sc, el: l, ec: c, before } }
    }
  }
  return null
}

const UNIT = '(?:\'((?:[^\'\\\\\\n]|\\\\.)*)\'|"((?:[^"\\\\\\n]|\\\\.)*)"|`((?:[^`\\\\\\n]|\\\\.)*)`)'
// depth-1 props of an object: Map(lower-cased key -> literal string | true when the value is not a literal)
function objectProps(lines, m, o) {
  const props = new Map()
  let depth = 0
  for (let l = o.sl; l <= o.el; l++) {
    const from = l === o.sl ? o.sc : 0, to = l === o.el ? o.ec + 1 : m[l].length
    const line = lines[l]
    const depthAt = new Array(to + 1)
    for (let c = from; c < to; c++) { const ch = m[l][c]; if (ch === '{' || ch === '[' || ch === '(') depth++; depthAt[c] = depth; if (ch === '}' || ch === ']' || ch === ')') depth-- }
    const re = new RegExp('(?:^|[,{(])\\s*(?:([A-Za-z_$][\\w$-]*)|\'([^\'\\n]+)\'|"([^"\\n]+)")\\s*:\\s*(?:' + UNIT + ')?', 'g')
    re.lastIndex = from
    let mm
    while ((mm = re.exec(line)) && mm.index < to) {
      const keyAt = mm.index + mm[0].search(/[^\s,{(]/)
      if (m[l][keyAt] === ' ' ) continue
      if ((depthAt[keyAt] ?? 0) !== 1) continue
      const key = String(mm[1] ?? mm[2] ?? mm[3]).toLowerCase()
      const val = mm[4] ?? mm[5] ?? mm[6]
      if (!props.has(key) || (val !== undefined && props.get(key) === true)) props.set(key, val !== undefined ? val : true)
    }
  }
  return props
}

function fieldsOf(props) {
  const lit = k => { const v = props.get(k); return typeof v === 'string' && STATIC(v) ? v : null }
  const f = {}
  const id = lit('id'); if (id) f.domId = id
  const cls = lit('class') ?? lit('classname'); if (cls) f.class = cls
  const tid = lit('testid') ?? lit('data-testid'); if (tid) f.testid = tid
  const aria = lit('aria-label') ?? lit('arialabel'); if (aria) f.ariaLabel = aria
  const title = lit('title'); if (title) f.title = title
  const text = lit('textcontent') ?? lit('text') ?? lit('label') ?? aria ?? title; if (text) f.text = text
  return f
}

function declName(lines, li) {
  for (let l = li; l >= 0 && l >= li - 400; l--) {
    const mm = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(lines[l])
    if (mm) return mm[1]
  }
  return null
}

export function addActionElements({ file, lines, spans, elements, enclosing }) {
  const m = mask(lines)
  const byLine = new Map(elements.map(e => [e.line, e]))
  const added = []
  const stats = { enriched: 0, spec: 0, tableRow: 0, key: 0, keyTable: 0, route: 0 }
  const make = (li, kind, fields, chainOverride) => {
    if (byLine.has(li + 1)) return null
    const chain = enclosing(spans, li)
    const names = chain.map(c => c.name)
    const el = {
      id: `${file}:${li + 1}`, file, line: li + 1, kind,
      fn: (chainOverride ?? names)[0] ?? null, fnChain: chainOverride ?? names,
      testid: fields.testid ?? null, ariaLabel: fields.ariaLabel ?? null, ariaLabelDynamic: null,
      title: fields.title ?? null, role: null, text: fields.text ?? null,
    }
    if (fields.class) el.class = fields.class
    if (fields.domId) el.domId = fields.domId
    if (fields.specType) el.specType = fields.specType
    el._spans = chain
    byLine.set(li + 1, el); added.push(el)
    return el
  }
  const fill = (el, f) => {
    let any = false
    for (const [k, v] of Object.entries(f)) {
      if (k === 'specType') continue
      if (el[k] == null) { el[k] = v; any = true }
    }
    return any
  }
  const areaNames = (li, o) => {
    const chain = enclosing(spans, li)
    if (chain.length) return undefined
    const name = declName(lines, o ? o.sl : li)
    return name ? [name] : undefined
  }

  // 1. enrich element calls with multi-line props; 2. spec / table-row objects
  const seenObj = new Set()
  const elCall = /\b(?:el|h|create|createEl|makeEl)\(\s*['"][a-z][a-z0-9-]*['"]\s*,\s*\{/
  for (const el of [...elements]) {
    const cm = elCall.exec(lines[el.line - 1] ?? '')
    if (!cm) continue
    const col = cm.index + cm[0].length - 1
    const o = objectAround(m, el.line - 1, col)
    if (!o || o.sl !== el.line - 1) continue
    seenObj.add(`${o.sl}:${o.sc}`)
    if (o.el === o.sl) continue
    if (fill(el, fieldsOf(objectProps(lines, m, o)))) stats.enriched++
  }
  const ANCHOR = /(?:^|[,{(])\s*(?:(id|testid|label|title|text)|'(id|testid|label|title|text)'|"(id|testid|label|title|text)")\s*:/g
  for (let li = 0; li < lines.length; li++) {
    if (!/\b(?:id|testid|label|title|text)['"]?\s*:/.test(lines[li]) || lines[li].trimStart().startsWith('//')) continue
    ANCHOR.lastIndex = 0
    let am
    while ((am = ANCHOR.exec(lines[li]))) {
      const keyAt = am.index + am[0].search(/[^\s,{(]/)
      if (m[li][keyAt] === ' ') continue
      const o = objectAround(m, li, keyAt)
      if (!o) continue
      const key = `${o.sl}:${o.sc}`
      if (seenObj.has(key)) continue
      seenObj.add(key)
      const props = objectProps(lines, m, o)
      const f = fieldsOf(props)
      const hasUi = [...props.keys()].some(k => UI_KEYS.has(k) && k !== 'id')
      const hasAction = ACTION_KEYS.some(k => props.has(k))
      const specType = typeof props.get('type') === 'string' ? props.get('type') : undefined
      const hasId = !!f.domId || !!f.testid
      if (!((hasId && hasUi) || (!hasId && (f.text || f.title) && hasAction))) continue
      // an existing element inside the object: fill it, no new element
      let host = null
      for (let l = o.sl; l <= o.el; l++) if (byLine.has(l + 1)) { host = byLine.get(l + 1); break }
      if (host) { if (fill(host, f)) stats.enriched++; continue }
      const startText = m[o.sl].slice(0, o.sc).trim()
      const row = startText === '' || /[\[,]$/.test(startText) && !/\(/.test(startText.replace(/\[[^\]]*\]/g, ''))
      const kind = row ? 'table-row' : 'spec'
      const el = make(o.sl, kind, { ...f, specType }, areaNames(o.sl, o))
      if (el) { if (row) stats.tableRow++; else stats.spec++ }
    }
  }

  // 3. key listeners
  const keysIn = text => {
    const out = new Set()
    for (const line of text.split('\n')) {
      if (!/\bkey\b|\bcode\b|\bKey\b|\bcase\b|metaKey|ctrlKey|toLowerCase/.test(line)) continue
      for (const mm of line.matchAll(/(['"])([^'"\n]{1,12})\1/g)) if (KEY_TOKEN.test(mm[2])) out.add(mm[2])
      if (/\b(?:metaKey|ctrlKey)\b/.test(line)) out.add('mod')
    }
    return [...out]
  }
  const spanText = (name, near) => {
    const sp = spans.filter(s => s.name === name).sort((a, b) => Math.abs(a.start - near) - Math.abs(b.start - near))[0]
    return sp && sp.end - sp.start <= MAX_BODY_LINES ? lines.slice(sp.start, sp.end + 1).join('\n') : ''
  }
  const inlineText = (li, col) => {
    let depth = 0
    const out = []
    for (let l = li; l < lines.length && l <= li + 40; l++) {
      for (let c = l === li ? col : 0; c < m[l].length; c++) {
        if (m[l][c] === '(') depth++
        else if (m[l][c] === ')') { depth--; if (depth <= 0) { out.push(lines[l].slice(0, c)); return out.join('\n') } }
      }
      out.push(lines[l])
    }
    return out.join('\n')
  }
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    if (line.trimStart().startsWith('//')) continue
    const lm = /addEventListener\(\s*['"](keydown|keyup|keypress|wheel)['"]\s*,\s*([A-Za-z_$][\w$]*)?/.exec(line)
    if (!lm || m[li].indexOf('addEventListener') < 0) continue
    const type = lm[1], named = lm[2] && !['function', 'async', 'event', 'ev', 'e'].includes(lm[2]) && !/=>/.test(line.slice(lm.index, lm.index + lm[0].length + 6)) ? lm[2] : null
    if (type === 'wheel') {
      const el = make(li, 'route', { text: `wheel${named ? ' ' + named : ''}` })
      if (el) stats.route++
      continue
    }
    const body = named ? (spanText(named, li) || '') : inlineText(li, m[li].indexOf('addEventListener') + 'addEventListener'.length)
    const keys = keysIn(body)
    if (!keys.length) continue
    const el = make(li, 'key', { text: `${type} ${keys.join(' ')}` })
    if (el) stats.key++
  }

  // 4. key tables
  for (let li = 0; li < lines.length; li++) {
    const mm = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:Object\.freeze\(\s*)?[\[{]/.exec(m[li])
    if (!mm || !KEY_TABLE_NAME(mm[1])) continue
    const ind = lines[li].length - lines[li].trimStart().length
    let end = li
    for (let l = li + 1; l < lines.length && l <= li + 80; l++) { const t = lines[l].trim(); if (t && lines[l].length - lines[l].trimStart().length <= ind) { end = l; break } end = l }
    for (let l = li + 1; l < end; l++) {
      const row = /^\s*(?:\{[^}]*\b(?:key|code|keys|combo|accelerator|shortcut)['"]?\s*:\s*['"]([^'"]+)['"]|['"]?([A-Za-z0-9+\-_ ]{1,20})['"]?\s*:\s*[A-Za-z_$(][^,]*,?\s*$)/.exec(lines[l])
      const key = row ? (row[1] ?? row[2]) : null
      if (!key) continue
      const el = make(l, 'key-table', { text: `${mm[1]} ${key}`.trim() }, enclosing(spans, l).length ? undefined : [mm[1]])
      if (el) stats.keyTable++
    }
  }

  // 5. routing functions
  for (const sp of spans) {
    if (!ROUTE_NAME.test(sp.name) || !ROUTE_SUBJECT.test(sp.name)) continue
    const el = make(sp.start, 'route', { text: sp.name })
    if (el) stats.route++
  }

  const merged = [...elements, ...added].sort((a, b) => a.line - b.line)
  return { elements: merged, stats }
}
