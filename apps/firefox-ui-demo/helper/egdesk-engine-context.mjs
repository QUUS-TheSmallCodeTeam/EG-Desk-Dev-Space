// L7 c32/c33: what the engine really shows of EG-Desk's turn/start additionalContext.
//
// The engine cuts the middle out of one additionalContext ENTRY when it is too large (the model says so: "중간 내용이 생략되어 있어"; the first sentence and the last sentences
// survive; its file tools are off, so it cannot read what was spilled). The 0.171 schema documents a spill threshold (2,500 tokens, `0` disables) only for HOOK handlers
// (ConfiguredHookHandler.additionalContextLimit, HookMetadata.additionalContextLimit); TurnStartParams.additionalContext has no threshold parameter and no Config key is about it, so
// EG-Desk cannot raise or disable the limit per thread: it keeps each entry under it.
//
// What the real runs say about the limit (Codex 0.171.0-alpha.13), one entry per turn:
//   passed whole   1,461 B (held-v4), 1,786 B, 3,705 B (Korean, 2,305 chars), 4,682 B (Korean, 2,716 chars), 5,295 B (English, 5,295 chars)         [check-6, check-15]
//   cut            6,340 B (Korean, 3,556 chars; check-12 probe n2), 7,290 B (English, 7,288 chars), 11.7k B, 13.7k B, 17k B and more               [check-8/12/13/15]
//   split parts    2,582 - 3,251 B, 8 parts of one turn (25 kB in all), every marker found: the limit is PER ENTRY, not on the sum                   [check-15]
// So the unit is BYTES (UTF-8; a 3,556-character Korean entry fell where a 5,295-character English one did not) and the threshold lies between 5,295 and 6,340 bytes. EG-Desk designs to
// 4,000 bytes: about a quarter under the largest entry seen whole, over a third under the smallest seen cut, and above every part the real run delivered whole.
//
// splitEngineContext() cuts an entry longer than the limit into several entries: at item boundaries first and, when one item alone is longer, inside that item at sentence boundaries
// (the later chunks start with a "(continued: …)" line). Nothing is dropped or reworded. spilledKeys() names the entries that are over the limit (what the draft check treats as only
// partly seen); emulateSpill() is the test double of the engine's cut.
// Off unless the bridge flags say so: EGDESK_TURN_MEMORY_ENGINE_CONTEXT=split|mark, EGDESK_TURN_MEMORY_ENGINE_BYTES=<n> (default 4000), EGDESK_TURN_MEMORY_ENGINE_CHARS=<n> (an extra cap in characters, none by default).
export const ENGINE_CONTEXT_MODES = Object.freeze(['split', 'mark'])
export const ENGINE_CONTEXT_DEFAULT_BYTES = 4000
export const ENGINE_CONTEXT_MIN_BYTES = 1000
export const ENGINE_CONTEXT_MIN_CHARS = 400
const BOUNDARY = /\n\n(?=\[(?:item|page) id=)/
const CONTINUED = 'EG-Desk context, continued: more items of the same set, same rules as the first part.'
const bytesOf = text => Buffer.byteLength(text, 'utf8')
const wellFormed = text => (text.isWellFormed() ? text : text.toWellFormed())

/** → { mode, bytes, chars|null } or null (off). */
export function engineContextConfig(options = {}) {
  const { engineContext, engineChars, engineBytes } = options && typeof options === 'object' ? options : {}
  if (!ENGINE_CONTEXT_MODES.includes(engineContext)) return null
  return { mode: engineContext, bytes: Number.isSafeInteger(engineBytes) && engineBytes >= ENGINE_CONTEXT_MIN_BYTES ? engineBytes : ENGINE_CONTEXT_DEFAULT_BYTES,
    chars: Number.isSafeInteger(engineChars) && engineChars >= ENGINE_CONTEXT_MIN_CHARS ? engineChars : null }
}

const limitOf = limit => ({
  bytes: Number.isSafeInteger(limit?.bytes) && limit.bytes >= ENGINE_CONTEXT_MIN_BYTES ? limit.bytes : ENGINE_CONTEXT_DEFAULT_BYTES,
  chars: Number.isSafeInteger(limit?.chars) && limit.chars >= ENGINE_CONTEXT_MIN_CHARS ? limit.chars : null,
})
const setOwn = (target, key, value) => Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
const fits = (text, limit) => bytesOf(text) <= limit.bytes && (limit.chars === null || text.length <= limit.chars)
const textOf = entry => (typeof entry === 'string' ? entry : typeof entry?.value === 'string' ? entry.value : '')
const isApplication = entry => entry && typeof entry === 'object' && entry.kind === 'application' && typeof entry.value === 'string'
const isPlainContext = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function safeCutIndex(text, index) {
  let cut = Math.max(1, Math.min(text.length, index))
  if (cut < text.length) {
    const code = text.charCodeAt(cut - 1)
    if (code >= 0xd800 && code <= 0xdbff) cut = cut > 1 ? cut - 1 : Math.min(text.length, 2)
  }
  return cut
}

function safeStartIndex(text, index) {
  let start = Math.max(0, Math.min(text.length, index))
  if (start > 0 && start < text.length) {
    const hi = text.charCodeAt(start - 1), lo = text.charCodeAt(start)
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) start += 1
  }
  return start
}

/** Units of an entry: the preamble, then one unit per `[item id=…]` / `[page id=…]` block (a block runs to the next block start). */
export function entryUnits(value) {
  if (typeof value === 'string') return value.split(BOUNDARY)
  try { return String(value ?? '').split(BOUNDARY) } catch { return [''] }
}

// One unit that does not fit by itself, cut at sentence (or line) boundaries into chunks that do; the later chunks carry a "(continued: item id=…)" line.
function chunkUnit(unit, limit) {
  const headerEnd = unit.indexOf('\n')
  const rawHeader = headerEnd > 0 ? unit.slice(0, headerEnd) : ''
  const headerFits = rawHeader && fits(rawHeader, limit)
  const header = headerFits ? rawHeader : ''
  const body = headerFits ? unit.slice(headerEnd + 1) : unit
  const token = /^\[((?:item|page) id=[^\s\]]{1,120})/.exec(rawHeader)?.[1] ?? null
  const sentences = body.split(/(?<=[.!?。])\s+|\n+/).filter(Boolean)
  const chunks = []
  let current = header ? [header] : []
  const render = parts => parts.join(' ').replace(/^(\[[^\n]*\]) /, '$1\n')
  const lead = k => (k ? `(continued: ${token ?? 'item'}, part ${k + 1} of ${Math.max(sentences.length, 9999)})\n` : '')
  const room = k => ({ bytes: limit.bytes - bytesOf(lead(k)), chars: limit.chars === null ? null : limit.chars - lead(k).length })
  const flush = () => { if (current.length) chunks.push(current); current = [] }
  for (let sentence of sentences) {
    while (!fits(render([...current, sentence]), room(chunks.length))) {
      if (current.length && current.some(p => p !== header)) { flush(); continue }
      const budget = room(chunks.length)
      if (current.length && !fits(render([...current, sentence.slice(0, safeCutIndex(sentence, 1))]), budget)) { flush(); continue }
      // one sentence longer than a whole chunk: cut it by code points (never splitting surrogate pairs)
      let cut = sentence.length
      while (cut > 1 && !fits(render([...current, sentence.slice(0, safeCutIndex(sentence, cut))]), budget)) cut = Math.floor(cut * 0.9)
      const step = safeCutIndex(sentence, cut)
      current.push(sentence.slice(0, step)); flush(); sentence = sentence.slice(step); if (!sentence) break
    }
    if (sentence) current.push(sentence)
  }
  flush()
  const total = chunks.length
  return chunks.map((parts, k) => (k === 0 ? render(parts) : `(continued: ${token ?? 'item'}, part ${k + 1} of ${total})\n${render(parts)}`))
}

/**
 * splitEngineContext(additionalContext, { limit: { bytes, chars? } }) → { context, parts, oversize }
 *  context  the same entries in the same order, an application entry over the limit replaced by `key`, `key_part2`, … (each within the limit; one item longer than the limit is cut at
 *           sentence boundaries first); untrusted entries and entries within the limit are untouched
 *  parts    { key: [part keys] } for the split ones;  oversize  part keys still over the limit (should stay empty)
 */
function safeEntries(additionalContext) {
  const out = []
  for (const key of Object.keys(additionalContext)) {
    let entry
    try { entry = additionalContext[key] } catch { continue }
    out.push([key, entry])
  }
  return out
}

export function splitEngineContext(additionalContext, options = {}) {
  const { limit: given } = isPlainContext(options) ? options : {}
  const limit = limitOf(given)
  if (!isPlainContext(additionalContext)) return { context: additionalContext, parts: {}, oversize: [] }
  const context = {}, parts = {}, oversize = []
  const entries = safeEntries(additionalContext)
  const usedKeys = new Set(entries.map(([k]) => k))
  for (const [key, rawEntry] of entries) {
    let entry = rawEntry
    let app = false
    try { app = isApplication(entry) } catch { app = false }
    if (!app) { setOwn(context, key, entry); continue }
    const val = wellFormed(entry.value)
    if (val !== entry.value) entry = { ...entry, value: val }
    if (fits(entry.value, limit)) { setOwn(context, key, entry); continue }
    const room = n => ({ bytes: limit.bytes - (n ? bytesOf(`${CONTINUED}\n\n`) : 0), chars: limit.chars === null ? null : limit.chars - (n ? CONTINUED.length + 2 : 0) })
    const units = entryUnits(entry.value).flatMap(unit => (fits(unit, room(1)) ? [unit] : chunkUnit(unit, room(1))))
    const groups = []
    let current = []
    for (const unit of units) {
      const candidate = [...current, unit].join('\n\n')
      if (current.length && !fits(candidate, room(groups.length))) { groups.push(current); current = [] }
      current.push(unit)
    }
    if (current.length) groups.push(current)
    const names = groups.map((_, i) => {
      if (i === 0) return key
      let suffix = i + 1
      let candidate = `${key}_part${suffix}`
      while (usedKeys.has(candidate)) { suffix += 1; candidate = `${key}_part${suffix}` }
      usedKeys.add(candidate)
      return candidate
    })
    groups.forEach((group, i) => {
      const value = i === 0 ? group.join('\n\n') : `${CONTINUED}\n\n${group.join('\n\n')}`
      if (!fits(value, limit)) oversize.push(names[i])
      setOwn(context, names[i], { ...entry, value })
    })
    if (names.length > 1) setOwn(parts, key, names)
  }
  return { context, parts, oversize }
}

/** Entries (application) over the limit: what the engine would cut. */
export function spilledKeys(additionalContext, options = {}) {
  const { limit: given } = isPlainContext(options) ? options : {}
  const limit = limitOf(given)
  if (!isPlainContext(additionalContext)) return []
  return safeEntries(additionalContext).filter(([, entry]) => {
    try { return isApplication(entry) && !fits(wellFormed(entry.value), limit) } catch { return false }
  }).map(([key]) => key)
}

/**
 * emulateSpill(additionalContext, { limit: { bytes }, scope, head }) → { visible: { key: text }, spilled: [keys] }: the test double of the engine. Per entry (scope 'entry', the default,
 * what check-15 showed) or over the sum of all application entries (scope 'total', what it did not): what is over the limit keeps its first `head` share and the rest of the limit
 * from its end, the middle is replaced by a marker; everything else is whole. The real shape of the preview is not known beyond "head and tail survive".
 */
export function emulateSpill(additionalContext, options = {}) {
  const { limit: given, scope = 'entry', head = 0.3 } = isPlainContext(options) ? options : {}
  const limit = limitOf(given), cap = limit.bytes
  if (!isPlainContext(additionalContext)) return { visible: {}, spilled: [] }
  const safeHead = typeof head === 'number' && Number.isFinite(head) && head >= 0 && head <= 1 ? head : 0.3
  const entries = safeEntries(additionalContext).map(([key, entry]) => {
    let text = '', app = false
    try { text = wellFormed(textOf(entry)); app = isApplication(entry) } catch { text = ''; app = false }
    return [key, text, app]
  })
  const total = entries.filter(e => e[2]).reduce((n, e) => n + bytesOf(e[1]), 0)
  const visible = {}, spilled = []
  for (const [key, text, application] of entries) {
    const size = bytesOf(text), over = application && size > 0 && (scope === 'total' ? total > cap : size > cap)
    if (!over) { setOwn(visible, key, text); continue }
    const keepBytes = scope === 'total' ? Math.max(200, Math.floor(cap * size / Math.max(1, total))) : cap
    const ratio = Math.min(1, keepBytes / size), keep = Math.floor(text.length * ratio), h = Math.floor(keep * safeHead)
    const headEnd = h > 0 ? safeCutIndex(text, h) : 0
    const tailLen = keep - h
    const tailStart = tailLen > 0 ? safeStartIndex(text, text.length - tailLen) : text.length
    setOwn(visible, key, `${text.slice(0, headEnd)}\n[… ${text.length - keep} characters were written to a file …]\n${text.slice(tailStart)}`)
    spilled.push(key)
  }
  return { visible, spilled }
}
