// Round m (L171, flag EGDESK_SCREEN_CONTEXT, default off; it means something only while EGDESK_SCREEN_MAP is on).
// When a person points at the screen ("why does this button not work", "the card is not visible"), the decision model picks, in nested
// calls, only the part of the screen -> code -> data map this message needs, and that part rides in the turn's context.
//   The map is a fact (the code builds it: scripts/egdesk-screen-map.mjs, GET /v1/introspect/db, GET /v1/screen/snapshot).
//   Picking is a judgment: the decision model does it; no code rule decides what matters (principle U21).
// Steps (each step's questions go in one request; each question has a "none of these" exit; an unsure answer goes down its top two branches, at most 2):
//   1 area:    what part of the screen is the message about (a visible window or panel, a screen area of the map, or nothing on the screen)
//   2 element: which element of that area (candidates: that area's elements only, capped)
//   3 code and data: which code locations (file#function, at most 6 asked) and which data (endpoint, store, table, at most 4 asked) the element's problem needs (candidates: the map's edges, capped).
//     L179: one yes/no question per candidate in the same request (the 'relevant' bar), so several can be picked; the request count stays 3.
// The edges from an element to an endpoint are mostly 'callee' guesses, so every code and data line is "possibly related", never a proven cause.
// Nothing here throws on a decision failure. A step that runs out of the time budget stops the walk: what was picked so far is used.
// L173 (same flag): the packet's code lines carry a piece of the source the map was made from (the picked function: from its first line, at most 60 lines, with line
// numbers; plus the element's own handler functions, at most 2), read from the map's root and masked by maskSecrets. A missing file, a missing root or a function that is
// no longer where the map says (the file's fingerprint differs) shows the location only. The excerpt rides in the packet for the engine; it is never part of a decision request.
// Egress: the person's message (run_text, plus up to 3 earlier human messages as context when passed) and code/screen LABELS of the map. No database row value is ever sent to the model: recent rows are read only to write the packet afterwards.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { publicText, safeSlice } from './codex-chat-values.mjs'
import { authOpaqueOn, isAuthOpaqueUrl } from './egdesk-auth-opaque.mjs'
import { maskSecrets } from './egdesk-briefing-ledger-materials.mjs'
import { DecisionError } from './egdesk-decision-client.mjs'
import { choiceQuestion, compactText, decisionInput, decisionThresholds, predicateQuestion, readChoice, readPredicate, uniqueOptions } from './egdesk-decision-questions.mjs'

export const SCREEN_CONTEXT_FLAG = 'EGDESK_SCREEN_CONTEXT'
export const SCREEN_CONTEXT_KEY = 'egdesk_screen_context' // extraContext key: ^[A-Za-z][A-Za-z0-9_]{0,63}$
export const screenContextEnabled = (env = process.env) => env?.[SCREEN_CONTEXT_FLAG] === 'on' && env?.EGDESK_SCREEN_MAP === 'on'
// L217 (default off): the area pick is split in two: first the source FILE, then an area inside it. Needs SCREEN_CONTEXT (this walk only runs then); one more request.
export const SCREEN_TWO_STEP_FLAG = 'EGDESK_SCREEN_TWO_STEP'
export const screenTwoStepEnabled = (env = process.env) => env?.[SCREEN_TWO_STEP_FLAG] === 'on'
// L219 (default off): the code step's options also come from the picked screen area as a whole: files that several of its elements point at, the area's own drawing function first,
// each labelled with its module and the element count; with no element picked the step still runs on those. No extra request (the walk had stopped before the code step then).
export const SCREEN_CODE_AREA_FLAG = 'EGDESK_SCREEN_CODE_AREA'
export const screenCodeAreaEnabled = (env = process.env) => env?.[SCREEN_CODE_AREA_FLAG] === 'on'

export const SCREEN_CONTEXT_LIMITS = Object.freeze({
  windows: 30, panels: 12, areas: 150, areaOptions: 40, areaPerFile: 14, areaLabels: 3, fileOptions: 30, fileLabels: 3, elements: 40, codeCandidates: 40, dataCandidates: 40, branches: 2,
  pickedElements: 2, codeAsked: 6, dataAsked: 4, drawsAsked: 3, packetChars: 6000, recentRows: 5, columns: 8,
  areaElementsScanned: 600, ownCodeWithArea: 3, excerptLines: 60, excerptChars: 2400, excerptLineChars: 200, handlers: 2, excerptMinChars: 240,
})

// Model-facing wording (English, like the other decision questions); the person sees none of it.
export const SCREEN_NONE = Object.freeze({
  area: 'not about anything on the screen',
  element: 'none of these elements',
  code: 'none of these code locations',
  data: 'none of these data',
  file: 'not about anything on the screen', // L217: the first step's exit (same words as the area exit)
})
export const SCREEN_RULES = 'The person is talking about EG-Desk, an app with an infinite canvas of windows, panels and cards. Pick only what the message is about; answer the "none" option when the message is not about the screen or none of the listed things is what it points at. Judge only the Message itself; the earlier messages (if any) are no ground for this answer.'
export const SCREEN_QUESTIONS = Object.freeze({
  area: 'Which part of the screen is the message about? A visible window or panel is what the person sees now; a screen area is a group of elements one piece of code draws. A message about how EG-Desk looks or behaves (a design, a layout, an icon, a setting, something broken) points at the screen area that draws it; choose the none option only when the message has nothing to do with the EG-Desk app.',
  // L217 (EGDESK_SCREEN_TWO_STEP): the first step picks a source file, the second a screen area inside it.
  file: 'Which part of the screen is the message about? A visible window or panel is what the person sees now; a source file is the code file that draws a group of screen areas, shown with some labels of the elements it draws. A message about how EG-Desk looks or behaves (a design, a layout, an icon, a setting, something broken) points at the file that draws it; choose the none option only when the message has nothing to do with the EG-Desk app.',
  fileArea: 'Which screen area of this source file is the message about (a group of elements one piece of code draws)?',
  element: 'Which element of this screen area is the message about (what the person points at or describes)?',
  code: 'Which code location does the answer need to read to explain this element (the code that draws it or the code behind it)? These are possibilities from a static map, not proven causes.',
  data: 'Which data does the answer need to look at to explain this element (a bridge endpoint, a store or a table)? These are possibilities from a static map, not proven causes.',
  // L179: step 3 asks one yes/no question per candidate (several can be needed), instead of one choice per element.
  codeNeeded: 'Is this code location needed to explain this element for the Message (the code that draws it or the code behind it)? It is a possibility from a static map, not a proven cause.',
  dataNeeded: 'Is this data needed to explain this element for the Message (a bridge endpoint, a store or a table)? It is a possibility from a static map, not a proven cause.',
})
// Packet wording the engine reads (English like the header; the person sees none of it).
export const SCREEN_EXCERPT_NOTES = Object.freeze({
  locationOnly: 'source not shown: location only',
  changed: 'source not shown: the file changed since the map was made, so the recorded place may be wrong',
  cut: '... (cut to fit the packet)',
  noRoom: 'source not shown: no room left in the packet',
  handlerOf: 'event handler',
})
export const SCREEN_PACKET_HEADER = 'EG-Desk picked these parts of its screen map for this message with a decision model. The map is built from the code (a fact); the picking is a judgment; every code and data line is a possibly related location from static analysis, not a proven cause. Open the code to confirm before you state a cause.'

// The static map file (scripts/egdesk-screen-map.mjs --out), read again only when the file changes. Missing or unreadable: null (the walk is skipped).
let mapFileCache = { file: null, mtimeMs: null, map: null }
export function loadScreenMapFile(file, { read = readFileSync, stat = statSync } = {}) {
  if (typeof file !== 'string' || !file) return null
  try {
    const mtimeMs = stat(file).mtimeMs
    if (mapFileCache.file === file && mapFileCache.mtimeMs === mtimeMs) return mapFileCache.map
    const map = JSON.parse(read(file, 'utf8'))
    mapFileCache = { file, mtimeMs, map: map && Array.isArray(map.elements) ? map : null }
    return mapFileCache.map
  } catch { return null }
}

const str = value => (typeof value === 'string' ? value : '')
const COOKIE_SECRET_RE = /(\b(?:set-)?cookie[ \t]*:[ \t]*)[^\r\n"']+/gi
const maskExcerpt = value => (typeof value === 'string' ? maskSecrets(value.replace(COOKIE_SECRET_RE, '$1[masked:token]')) : '')
const redactText = value => (typeof value === 'string' ? publicText(maskSecrets(value), Infinity) : '')
const isSensitiveWindow = w => !w || typeof w !== 'object' || w.sensitive === true || w.opaque === true || (authOpaqueOn() && (isAuthOpaqueUrl(w.url) || isAuthOpaqueUrl(w.uri)))
const safeWindowsOf = snapshot => (Array.isArray(snapshot?.windows) ? snapshot.windows : []).filter(w => !isSensitiveWindow(w))
const skipped = reason => ({ status: 'skipped', reason, picked: null, extraContext: {}, steps: [], receipt: null })
const failureCode = error => (error instanceof DecisionError ? error.code : 'unreachable')

// ---- the map's facts as indexes (built once per map) --------------------------------------------------------------------------------------------
const indexCache = new WeakMap()
function indexOf(map) {
  if (indexCache.has(map)) return indexCache.get(map)
  const elementsById = new Map(), endpointsById = new Map(), modulesByFile = new Map(), tablesByStore = new Map()
  for (const e of Array.isArray(map.elements) ? map.elements : []) if (e?.id) elementsById.set(e.id, e)
  for (const e of Array.isArray(map.endpoints) ? map.endpoints : []) if (e?.id) endpointsById.set(e.id, e)
  for (const m of Array.isArray(map.modules) ? map.modules : []) if (m?.file) modulesByFile.set(m.file, m)
  const callsByElement = new Map(), storesByModule = new Map(), servedBy = new Map()
  const push = (m, k, v) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]) }
  for (const edge of Array.isArray(map.edges) ? map.edges : []) {
    if (!edge || typeof edge !== 'object') continue
    if (edge.type === 'calls') push(callsByElement, edge.from, edge)
    else if (edge.type === 'uses-store') push(storesByModule, edge.from, edge.to)
    else if (edge.type === 'has-table') push(tablesByStore, edge.from, edge.to)
    else if (edge.type === 'served-by') servedBy.set(edge.from, edge.to)
  }
  const areas = new Map() // area key (file::root function) -> { key, file, root, elements[] }
  for (const el of elementsById.values()) {
    const root = (Array.isArray(el.fnChain) && el.fnChain.length ? el.fnChain[el.fnChain.length - 1] : null) || el.fn || '(top level)'
    const key = `${el.file}::${root}`
    const area = areas.get(key) ?? areas.set(key, { key, file: el.file, root, elements: [] }).get(key)
    area.elements.push(el)
  }
  const elementsByLabel = new Map()
  for (const el of elementsById.values()) { const l = normLabel(el.ariaLabel) || normLabel(el.title); if (l) { const list = elementsByLabel.get(l); if (list) { if (list.length < 3) list.push(el) } else elementsByLabel.set(l, [el]) } }
  const out = { elementsById, elementsByLabel, endpointsById, modulesByFile, callsByElement, storesByModule, servedBy, tablesByStore, areas }
  indexCache.set(map, out)
  return out
}

// L174: an element is named by what a person sees (aria-label, title, shown text), then its testid, then where it is drawn.
const elementLabel = el => compactText(redactText(el.ariaLabel), 60) || compactText(redactText(el.title), 60) || compactText(redactText(el.text), 40) || str(el.testid)
  || `${str(el.kind) || 'element'}${el.class ? ` .${compactText(String(el.class).split(/\s+/)[0], 30)}` : ''}${el.role ? ` [${el.role}]` : ''} in ${str(el.fn) || 'top level'}`
const elementDescription = (el, control = null) => compactText(`${el.file}:${el.line}${el.fn ? ` in ${el.fn}` : ''}${el.testid ? `, testid ${el.testid}` : ''}${el.text && !el.ariaLabel ? `, text "${compactText(redactText(el.text), 40)}"` : ''}${control ? `, on the screen now in window ${control.windowId || '(outside windows)'}${control.rect ? ` at ${control.rect.x},${control.rect.y}` : ''}` : ''}`, 200)

const visibleTestids = snapshot => new Set((Array.isArray(snapshot?.testids) ? snapshot.testids : []).map(t => str(t?.testid)).filter(Boolean))
const normLabel = value => str(value).normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
const droppedWindowIds = snapshot => new Set((Array.isArray(snapshot?.windows) ? snapshot.windows : []).filter(w => w && typeof w === 'object' && isSensitiveWindow(w) && typeof w.id === 'string' && w.id).map(w => w.id))
// The snapshot's labelled controls (L174), by normalized label; each has { label, kind, windowId, rect }.
const snapshotControls = snapshot => {
  const blocked = droppedWindowIds(snapshot)
  return (Array.isArray(snapshot?.controls) ? snapshot.controls : []).filter(c => c && normLabel(c.label) && !(typeof c.windowId === 'string' && blocked.has(c.windowId)))
}
const controlLabels = snapshot => new Set(snapshotControls(snapshot).map(c => normLabel(c.label)))
// The visible label a map element answers to when linked with a snapshot control (aria-label or title: what the snapshot reads).
const linkLabel = el => normLabel(el.ariaLabel) || normLabel(el.title)
const isShown = (el, testids, labels) => (!!el.testid && testids.has(el.testid)) || (!!linkLabel(el) && labels.has(linkLabel(el)))

// Words of the message and of labels, only to put candidates in an order (a search, not a judgment): equal words, one a prefix of the other (a Korean ending), or a shared 3-letter start.
const wordsOf = text => [...new Set(String(text ?? '').normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 2))]
const wordsMatch = (a, b) => a === b || ((a.startsWith(b) || b.startsWith(a)) && Math.min(a.length, b.length) >= 2) || (a.length >= 3 && b.length >= 3 && a.slice(0, 3) === b.slice(0, 3))
const overlapOf = (messageWords, labelWords) => messageWords.reduce((n, w) => n + (labelWords.some(l => wordsMatch(w, l)) ? 1 : 0), 0)
const elementWords = el => wordsOf([el.ariaLabel, el.title, el.text].filter(Boolean).join(' '))

// ---- step 1 options -----------------------------------------------------------------------------------------------------------------------------
// L174: names a person would use. A visible window or panel first, then the map's screen areas (named by their elements' labels, not by the function that draws them).
export const SCREEN_AREA_NAMES = Object.freeze({
  window: (kind, title, mark) => `${kind || 'window'} window${title ? ` "${title}"` : ''}${mark}`,
  panel: id => `panel "${id}"`,
  file: (file, labels) => `source file ${file}${labels.length ? `: ${labels.map(l => `"${l}"`).join(', ')}` : ''}`,
  area: (labels, seen) => `screen area: ${labels.map(l => `"${l}"`).join(', ')}${seen ? ' (visible now)' : ''}`,
})
// A drawing function name as words for a person (createTerminalZone -> "create terminal zone").
const rootWords = root => compactText(str(root).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_$#]+/g, ' ').toLowerCase(), 50)
function areaLabelsOf(area, messageWords, limits) {
  const rows = []
  for (const el of area.elements) {
    const label = compactText(redactText(el.ariaLabel), 40) || compactText(redactText(el.title), 40) || compactText(redactText(el.text), 40)
    if (label && !rows.some(r => r.label === label)) rows.push({ label, hit: overlapOf(messageWords, wordsOf(label)) })
  }
  if (!rows.length) for (const el of area.elements) { const t = str(el.testid); if (t && !rows.some(r => r.label === t)) rows.push({ label: t, hit: 0 }) }
  if (!rows.length) return [area.root]
  return rows.map((r, i) => ({ ...r, i })).sort((a, b) => b.hit - a.hit || a.i - b.i).slice(0, limits.areaLabels).map(r => r.label)
}
function areaOptions({ snapshot, index, limits, messageWords = [] }) {
  const testids = visibleTestids(snapshot), labels = controlLabels(snapshot)
  const entries = [{ label: SCREEN_NONE.area, description: 'The message does not point at anything on the screen.', item: null }]
  const room = () => limits.areaOptions - entries.length
  for (const w of safeWindowsOf(snapshot).slice(0, limits.windows)) {
    if (room() <= 0) break
    const title = w.title ? compactText(redactText(w.title), 50) : ''
    const board = w.board ? compactText(redactText(w.board), 50) : ''
    entries.push({ label: SCREEN_AREA_NAMES.window(str(w.kind), title, w.focused ? ' (focused)' : w.selected ? ' (selected)' : ''),
      description: board ? `on Board "${board}"` : undefined, item: { type: 'window', window: w } })
  }
  for (const id of (Array.isArray(snapshot?.panels) ? snapshot.panels : []).slice(0, limits.panels)) {
    if (room() <= 0) break
    const panelId = redactText(typeof id === 'string' ? id : str(id?.id))
    if (panelId) entries.push({ label: SCREEN_AREA_NAMES.panel(panelId), description: 'a panel that is open now', item: { type: 'panel', id: panelId } })
  }
  const areas = [...index.areas.values()].map(area => {
    const seen = area.elements.filter(el => isShown(el, testids, labels)).length
    const overlap = messageWords.length ? overlapOf(messageWords, area.words ??= [...new Set(area.elements.flatMap(elementWords))]) : 0
    return { area, seen, overlap }
  }).sort((a, b) => b.overlap - a.overlap || (b.seen > 0) - (a.seen > 0) || b.area.elements.length - a.area.elements.length || (a.area.key < b.area.key ? -1 : 1)).slice(0, limits.areas)
  // L211: one big file must not fill the list (a few hundred areas can sit in one overlay file): at most areaPerFile per file in the first pass, the rest fill any room left (the order stays).
  const perFile = new Map(), later = []
  const take = ({ area, seen }) => {
    const ids = area.elements.map(el => el.testid).filter(Boolean)
    entries.push({ label: SCREEN_AREA_NAMES.area(areaLabelsOf(area, messageWords, limits), seen), description: compactText(`${area.elements.length} elements in ${area.file}, drawn by ${rootWords(area.root)}${ids.length ? `; e.g. ${ids.slice(0, 3).join(', ')}` : ''}`, 200), item: { type: 'area', area } })
  }
  for (const a of areas) {
    if (room() <= 0) break
    const n = perFile.get(a.area.file) ?? 0
    if (n >= limits.areaPerFile) { later.push(a); continue }
    perFile.set(a.area.file, n + 1)
    take(a)
  }
  for (const a of later) { if (room() <= 0) break; take(a) }
  return uniqueOptions(entries)
}

// L217: the two-step first step. Candidates = the visible windows and panels (as before), then the map's areas grouped by FILE; each file is named by its path and a few element labels
// (those sharing words with the message first). The file order is the area order of areaOptions (message overlap, shown now, size), by each file's best area. Total at most limits.fileOptions.
function rankedAreas({ snapshot, index, limits, messageWords }) {
  const testids = visibleTestids(snapshot), labels = controlLabels(snapshot)
  return [...index.areas.values()].map(area => {
    const seen = area.elements.filter(el => isShown(el, testids, labels)).length
    const overlap = messageWords.length ? overlapOf(messageWords, area.words ??= [...new Set(area.elements.flatMap(elementWords))]) : 0
    return { area, seen, overlap }
  }).sort((a, b) => b.overlap - a.overlap || (b.seen > 0) - (a.seen > 0) || b.area.elements.length - a.area.elements.length || (a.area.key < b.area.key ? -1 : 1)).slice(0, limits.areas)
}
function fileGroups(ranked) {
  const groups = new Map()
  for (const r of ranked) { if (!groups.has(r.area.file)) groups.set(r.area.file, []); groups.get(r.area.file).push(r) }
  return groups
}
function fileLabelsOf(rows, messageWords, limits) {
  const all = []
  for (const { area } of rows) for (const el of area.elements) {
    const label = compactText(redactText(el.ariaLabel), 40) || compactText(redactText(el.title), 40) || compactText(redactText(el.text), 40)
    if (label && !all.some(r => r.label === label)) all.push({ label, hit: overlapOf(messageWords, wordsOf(label)), i: all.length })
  }
  return all.sort((a, b) => b.hit - a.hit || a.i - b.i).slice(0, limits.fileLabels).map(r => r.label)
}
function fileOptions({ snapshot, index, limits, messageWords = [] }) {
  const entries = [{ label: SCREEN_NONE.file, description: 'The message does not point at anything on the screen.', item: null }]
  const room = () => limits.fileOptions - entries.length
  for (const w of safeWindowsOf(snapshot).slice(0, limits.windows)) {
    if (room() <= 0) break
    const title = w.title ? compactText(redactText(w.title), 50) : ''
    const board = w.board ? compactText(redactText(w.board), 50) : ''
    entries.push({ label: SCREEN_AREA_NAMES.window(str(w.kind), title, w.focused ? ' (focused)' : w.selected ? ' (selected)' : ''),
      description: board ? `on Board "${board}"` : undefined, item: { type: 'window', window: w } })
  }
  for (const id of (Array.isArray(snapshot?.panels) ? snapshot.panels : []).slice(0, limits.panels)) {
    if (room() <= 0) break
    const panelId = redactText(typeof id === 'string' ? id : str(id?.id))
    if (panelId) entries.push({ label: SCREEN_AREA_NAMES.panel(panelId), description: 'a panel that is open now', item: { type: 'panel', id: panelId } })
  }
  for (const [file, rows] of fileGroups(rankedAreas({ snapshot, index, limits, messageWords }))) {
    if (room() <= 0) break
    const elements = rows.reduce((n, r) => n + r.area.elements.length, 0), seen = rows.some(r => r.seen > 0)
    entries.push({ label: SCREEN_AREA_NAMES.file(file, fileLabelsOf(rows, messageWords, limits)), description: compactText(`${rows.length} screen areas, ${elements} elements${seen ? ', some visible now' : ''}`, 200), item: { type: 'file', file, rows } })
  }
  return uniqueOptions(entries)
}
// The second step's options for one picked file: that file's screen areas (the rows are already in area order), at most limits.areaOptions; no exit.
function fileAreaOptions(rows, messageWords, limits) {
  return uniqueOptions(rows.slice(0, limits.areaOptions).map(({ area, seen }) => {
    const ids = area.elements.map(el => el.testid).filter(Boolean)
    return { label: SCREEN_AREA_NAMES.area(areaLabelsOf(area, messageWords, limits), seen), description: compactText(`${area.elements.length} elements in ${area.file}, drawn by ${rootWords(area.root)}${ids.length ? `; e.g. ${ids.slice(0, 3).join(', ')}` : ''}`, 200), item: { type: 'area', area } }
  }))
}
export const screenFileOptions = (args) => fileOptions(args) // L217: offline measure of the first step's candidates

// What branch (a picked step 1 option) offers as element candidates. An area: its own elements. A window: the snapshot's labelled controls of that window linked to the map's elements of the same label, then the elements whose testid the snapshot shows.
// A panel: the controls outside any window, then those testid elements. Each candidate carries its snapshot control when linked. Shown ones come first, then those sharing words with the message (an order only).
function elementCandidates(branch, { snapshot, index, limits, messageWords = [] }) {
  const testids = visibleTestids(snapshot), labels = controlLabels(snapshot)
  const controls = snapshotControls(snapshot)
  const controlOf = el => { const l = linkLabel(el); return l ? controls.find(c => normLabel(c.label) === l) ?? null : null }
  const out = [], seen = new Set()
  const add = (el, control, rank) => { if (!seen.has(el.id)) { seen.add(el.id); out.push({ el, control, rank, i: out.length }) } }
  if (branch.type === 'area') for (const el of branch.area.elements) { const c = controlOf(el); add(el, c, (c || (el.testid && testids.has(el.testid)) ? 0 : 1) + (linkLabel(el) || el.testid || el.text ? 0 : 2)) }
  else {
    const mine = branch.type === 'window' ? controls.filter(c => str(c.windowId) === str(branch.window?.id)) : controls.filter(c => !str(c.windowId))
    for (const c of mine) for (const el of index.elementsByLabel.get(normLabel(c.label)) ?? []) add(el, c, 0)
    for (const el of index.elementsById.values()) if (el.testid && testids.has(el.testid)) add(el, controlOf(el), 1)
  }
  const hit = x => (messageWords.length ? overlapOf(messageWords, elementWords(x.el)) : 0)
  return out.map(x => ({ ...x, hit: hit(x) })).sort((a, b) => a.rank - b.rank || b.hit - a.hit || a.i - b.i).slice(0, limits.elements).map(x => ({ el: x.el, control: x.control }))
}

// ---- step 3 candidates from the map's edges -----------------------------------------------------------------------------------------------------
export const screenAreaOptions = (args) => areaOptions(args) // L211: offline area-candidate measure (scripts/egdesk-screen-area-reach.mjs)
export const screenIndexOf = indexOf // L202: the reach measure (scripts/egdesk-screen-reach.mjs) reads the same index
export function codeAndDataFor(el, index, limits = SCREEN_CONTEXT_LIMITS) {
  const code = [], data = []
  const seenCode = new Set(), seenData = new Set()
  const addCode = (file, symbol, line, via) => { const key = `${file}#${symbol}`; if (file && symbol && !seenCode.has(key)) { seenCode.add(key); code.push({ file, symbol, line: line ?? null, via }) } }
  const addData = entry => { const key = `${entry.kind}:${entry.id}`; if (!seenData.has(key)) { seenData.add(key); data.push(entry) } }
  for (const fn of Array.isArray(el.fnChain) && el.fnChain.length ? el.fnChain : [el.fn]) addCode(el.file, fn, el.line, 'draws this element')
  for (const l of Array.isArray(el.links) ? el.links : []) addCode(l.file, l.symbol, null, l.via) // L202: files the map links to this element (absent without the map's file links)
  for (const edge of index.callsByElement.get(el.id) ?? []) {
    const ep = index.endpointsById.get(edge.to)
    if (!ep) continue
    addCode(ep.file, ep.handler || `${ep.method} ${ep.path}`, ep.line, `serves ${ep.method} ${ep.path}`)
    addData({ kind: 'endpoint', id: ep.id, label: `endpoint ${ep.method} ${ep.path}`, endpoint: ep.path, module: ep.file })
    const moduleFile = index.servedBy.get(ep.id) ?? ep.file
    for (const store of index.storesByModule.get(moduleFile) ?? []) {
      addData({ kind: 'store', id: store, label: `store ${store}`, module: store })
      for (const table of index.tablesByStore.get(store) ?? []) addData({ kind: 'table', id: table, label: `table ${table}`, module: store, table: table.split('#').pop() })
    }
  }
  return { code: code.slice(0, limits.codeCandidates), data: data.slice(0, limits.dataCandidates) }
}

// L219: code candidates of a whole screen area (or the element candidates of a window or panel): per source file one candidate, ranked by how many of the elements point at that file
// (the element's own place counts too); the area's own drawing function comes first. Fact only: no word of the message decides here.
const moduleWords = file => rootWords(path.basename(str(file)).replace(/\.(sys\.)?[cm]?js$/, ''))
export function areaCodeCandidates(branches, index, limits = SCREEN_CONTEXT_LIMITS, messageWords = [], snapshot = null) {
  const perFile = new Map(), roots = []
  let scanned = 0
  const seenEl = new Set()
  for (const branch of branches) {
    const els = branch.type === 'area' ? branch.area.elements : elementCandidates(branch, { snapshot, index, limits, messageWords }).map(x => x.el)
    if (branch.type === 'area' && branch.area.file && branch.area.root) roots.push({ file: branch.area.file, symbol: branch.area.root, line: branch.area.elements[0]?.line ?? null })
    for (const el of els) {
      if (!el || seenEl.has(el.id) || scanned >= limits.areaElementsScanned) continue
      seenEl.add(el.id); scanned++
      const mine = new Map()
      for (const c of codeAndDataFor(el, index, { ...limits, codeCandidates: 200 }).code) if (c.file && c.symbol && !mine.has(c.file)) mine.set(c.file, c)
      for (const [file, c] of mine) {
        const row = perFile.get(file) ?? perFile.set(file, { file, count: 0, symbols: new Map(), first: c }).get(file)
        row.count++
        row.symbols.set(c.symbol, (row.symbols.get(c.symbol) ?? 0) + 1)
      }
    }
  }
  const out = [], seen = new Set()
  const label = (file, count, symbol) => `shared by ${count} elements of this screen area; module ${moduleWords(file)}${symbol ? `, ${symbol}` : ''}`
  for (const r of roots) { if (seen.has(r.file)) continue; seen.add(r.file); out.push({ file: r.file, symbol: r.symbol, line: r.line, via: 'draws this element', count: perFile.get(r.file)?.count ?? 0 }) }
  const rest = [...perFile.values()].filter(r => !seen.has(r.file)).sort((a, b) => b.count - a.count || (a.file < b.file ? -1 : 1))
  for (const r of rest) { const top = [...r.symbols].sort((a, b) => b[1] - a[1])[0]; out.push({ file: r.file, symbol: top[0], line: r.first.line ?? null, via: label(r.file, r.count, top[0]), count: r.count }) }
  return out.slice(0, limits.codeCandidates)
}

// L179: the code candidates asked in step 3: at most codeAsked, the drawing functions at most drawsAsked of them so the code behind the element (endpoint handlers) is not crowded out (an order only).
export function askedCode(code, limits = SCREEN_CONTEXT_LIMITS) {
  const draws = code.filter(c => c.via === 'draws this element'), behind = code.filter(c => c.via !== 'draws this element')
  const keep = new Set([...draws.slice(0, limits.drawsAsked), ...behind].slice(0, limits.codeAsked))
  const rest = draws.slice(limits.drawsAsked)
  for (const c of rest) if (keep.size < limits.codeAsked) keep.add(c)
  return code.filter(c => keep.has(c))
}

// ---- reading an answer (the existing choice bars) ---------------------------------------------------------------------------------------------
// accepted: that option. uncertain: the top two options that are not the "none" exit, unless "none" leads (then the walk stops there). unknown: nothing.
function descend(answers, name, options, noneValue, thresholds, maxBranches = SCREEN_CONTEXT_LIMITS.branches) {
  const read = readChoice(answers, name, { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const byValue = new Map(options.map(o => [o.value, o]))
  if (read.state === 'unknown') return { state: 'unknown', picks: [], read }
  if (read.state === 'accepted') {
    if (read.value === noneValue || !byValue.has(read.value)) return { state: 'none', picks: [], read }
    return { state: 'accepted', picks: [{ option: byValue.get(read.value), probability: read.confidence }], read }
  }
  const ranked = read.ranked
  if (!ranked.length || ranked[0].value === noneValue) return { state: 'none', picks: [], read }
  const picks = ranked.filter(r => r.value !== noneValue && byValue.has(r.value) && r.probability > 0).slice(0, maxBranches).map(r => ({ option: byValue.get(r.value), probability: r.probability }))
  return { state: 'uncertain', picks, read }
}

async function ask({ client, message, recent, questions, timeoutMs, signal }) {
  const safeMessage = redactText(message)
  const safeRecent = Array.isArray(recent) ? recent.map(r => (typeof r === 'string' ? redactText(r) : r)) : []
  return client.decide({
    input: [{ role: 'developer', content: SCREEN_RULES }, { role: 'user', content: decisionInput(safeMessage, safeRecent) }],
    questions, timeoutMs, signal,
  })
}

/**
 * planScreenContext({ message, snapshot, map, db, client, thresholds?, timeoutMs?, budgetMs?, recent?, signal?, clock?, limits? })
 *   → { status: 'ready'|'none'|'uncertain'|'fallback'|'skipped', picked, extraContext, steps, elapsedMs, stopped, receipt }
 * source: { root, read? } where the map's files are read for the packet's code excerpts (null: locations only, as before L173).
 * budgetMs: the time this walk may use in all (a first turn's remaining context budget); at it the walk stops and what is picked is used.
 * steps: [{ step, branches, ms, ... }]: one entry per decision request (step count = steps.length).
 */
export async function planScreenContext({ message, snapshot = null, map, db = null, client, thresholds: overrides, timeoutMs, budgetMs, recent = [], signal, clock = () => performance.now(), limits: limitOverrides, source = null, twoStep = false, areaCode = false } = {}) {
  const thresholds = decisionThresholds(overrides)
  const limits = { ...SCREEN_CONTEXT_LIMITS, ...(limitOverrides || {}) }
  if (!client) return skipped('not_configured')
  if (typeof message !== 'string' || !message.trim()) return skipped('no_message')
  if (!map || typeof map !== 'object' || !Array.isArray(map.elements) || !map.elements.length) return skipped('no_map')
  const index = indexOf(map)
  const started = clock()
  const deadline = Number.isFinite(budgetMs) && budgetMs > 0 ? started + budgetMs : Infinity
  const steps = []
  const usage = []
  const chosen = { area: [], elements: [], code: [], data: [] }
  let stopped = null, failure = null
  const left = () => deadline - clock()
  const callTimeout = () => { const rest = Math.ceil(left()); return Number.isFinite(rest) ? Math.max(1, timeoutMs ? Math.min(timeoutMs, rest) : rest) : timeoutMs }
  // One decision request for a step; returns the answers, or null with stopped/failure set (a budget stop is not a failure).
  const step = async (name, questions, extra = {}) => {
    if (signal?.aborted || left() <= 0) { stopped = 'budget'; return null }
    const at = clock()
    try {
      const result = await ask({ client, message, recent, questions, timeoutMs: callTimeout(), signal })
      usage.push(result.usage)
      steps.push({ step: name, questions: questions.length, ms: Math.round(clock() - at), ...extra })
      return result.answers
    } catch (error) {
      steps.push({ step: name, questions: questions.length, ms: Math.round(clock() - at), error: failureCode(error), ...extra })
      if (left() <= 0 || failureCode(error) === 'timeout' || signal?.aborted) stopped = 'budget'
      else failure = failureCode(error)
      return null
    }
  }

  // 1 area
  const messageWords = wordsOf(redactText(message))
  if (twoStep !== true) {
  const areaChoices = areaOptions({ snapshot, index, limits, messageWords })
  const noneArea = areaChoices[0].value
  const answers1 = await step('area', [choiceQuestion('screen_area', SCREEN_QUESTIONS.area, areaChoices)], { options: areaChoices.length })
  if (!answers1) return finish({ status: 'fallback', reason: stopped ? 'budget' : failure ?? 'unreachable' })
  const area = descend(answers1, 'screen_area', areaChoices, noneArea, thresholds, limits.branches)
  steps[steps.length - 1].outcome = area.state
  if (area.state === 'none') return finish({ status: 'none' })
  if (!area.picks.length) return finish({ status: 'uncertain' })
  chosen.area = area.picks.map(p => ({ ...p.option.item, label: p.option.value, probability: p.probability }))
  } else {
    // L217: 1a the file (the only step with the none exit), 1b a screen area inside each picked file (one request, a question per file with two or more areas; a file with one area needs no question)
    const fileChoices = fileOptions({ snapshot, index, limits, messageWords })
    const answersF = await step('file', [choiceQuestion('screen_file', SCREEN_QUESTIONS.file, fileChoices)], { options: fileChoices.length })
    if (!answersF) return finish({ status: 'fallback', reason: stopped ? 'budget' : failure ?? 'unreachable' })
    const file = descend(answersF, 'screen_file', fileChoices, fileChoices[0].value, thresholds, limits.branches)
    steps[steps.length - 1].outcome = file.state
    if (file.state === 'none') return finish({ status: 'none' })
    if (!file.picks.length) return finish({ status: 'uncertain' })
    const found = []
    const askedFiles = []
    for (const p of file.picks) {
      const item = p.option.item
      if (item.type !== 'file') { found.push({ ...item, label: p.option.value, probability: p.probability }); continue }
      const options = fileAreaOptions(item.rows, messageWords, limits)
      if (options.length === 1) found.push({ ...options[0].item, label: options[0].value, probability: p.probability })
      else askedFiles.push({ p, options })
    }
    if (askedFiles.length) {
      const answersA = await step('area', askedFiles.map((b, i) => choiceQuestion(`screen_area_${i}`, `${SCREEN_QUESTIONS.fileArea} Source file: ${b.p.option.item.file}`, b.options)), { branches: askedFiles.length, options: askedFiles.map(b => b.options.length) })
      if (!answersA) return finish({ status: 'fallback', reason: stopped ? 'budget' : failure ?? 'unreachable' })
      let all = true
      askedFiles.forEach((b, i) => {
        const r = descend(answersA, `screen_area_${i}`, b.options, null, thresholds, 1)
        if (r.state !== 'accepted') all = false
        for (const q of r.picks) found.push({ ...q.option.item, label: q.option.value, probability: q.probability * b.p.probability })
      })
      steps[steps.length - 1].outcome = found.length ? (all ? 'accepted' : 'uncertain') : 'none'
    }
    if (!found.length) return finish({ status: 'uncertain' })
    chosen.area = found.sort((a, b) => b.probability - a.probability).slice(0, limits.branches)
  }

  // 2 element: one request, one question per branch
  const branches = chosen.area.map(branch => ({ branch, candidates: elementCandidates(branch, { snapshot, index, limits, messageWords }) })).filter(b => b.candidates.length)
  if (branches.length) {
    const asked = branches.map(b => ({ ...b, options: uniqueOptions([{ label: SCREEN_NONE.element, item: null }, ...b.candidates.map(({ el, control }) => ({ label: elementLabel(el), description: elementDescription(el, control), item: el }))]) }))
    const answers2 = await step('element', asked.map((b, i) => choiceQuestion(`element_${i}`, `${SCREEN_QUESTIONS.element} Screen area: ${b.branch.label}`, b.options)), { branches: asked.length, options: asked.map(b => b.options.length) })
    if (answers2) {
      const found = []
      asked.forEach((b, i) => {
        const r = descend(answers2, `element_${i}`, b.options, b.options[0].value, thresholds, limits.branches)
        for (const p of r.picks) found.push({ el: p.option.item, probability: p.probability, accepted: r.state === 'accepted' })
      })
      steps[steps.length - 1].outcome = found.length ? (found.every(f => f.accepted) ? 'accepted' : 'uncertain') : 'none'
      found.sort((a, b) => (b.accepted - a.accepted) || b.probability - a.probability)
      chosen.elements = found.slice(0, limits.pickedElements)
    }
  }

  // 3 code and data of the picked elements: one request, a yes/no question per code candidate and per data candidate of each picked element
  const areaLevel = areaCode === true && !stopped && !failure && chosen.area.length ? areaCodeCandidates(chosen.area, index, limits, messageWords, snapshot) : []
  if (!stopped && !failure && (chosen.elements.length || (areaCode === true && areaLevel.length))) {
    const wanted = chosen.elements.length ? chosen.elements.map((f, i) => {
      const w = { f, ...codeAndDataFor(f.el, index, limits) }
      if (areaCode !== true) return w
      // L219: the element's own few locations first; the first element also gets the area-level files (not already listed) up to codeAsked
      const own = askedCode(w.code, { ...limits, codeAsked: limits.ownCodeWithArea })
      const files = new Set(own.map(c => c.file))
      const fill = i === 0 ? areaLevel.filter(c => !files.has(c.file)).slice(0, Math.max(0, limits.codeAsked - own.length)) : []
      return { ...w, code: [...own, ...fill], asked: true }
    }) : [{ f: { el: null }, code: areaLevel.slice(0, limits.codeAsked), data: [], asked: true, areaOnly: true }]
    const questions = [], plan = []
    wanted.forEach((w, i) => {
      const label = w.areaOnly ? `the screen area as a whole (${chosen.area.map(a => a.label).join('; ')})` : elementLabel(w.f.el)
      ;(w.asked ? w.code : askedCode(w.code, limits)).forEach((c, j) => {
        questions.push(predicateQuestion(`code_${i}_${j}`, `${SCREEN_QUESTIONS.codeNeeded} Element: ${label}. Code: ${c.file}#${c.symbol} (${c.via})`)); plan.push({ kind: 'code', i: w.areaOnly ? undefined : i, slot: i, item: c })
      })
      w.data.slice(0, limits.dataAsked).forEach((d, j) => {
        questions.push(predicateQuestion(`data_${i}_${j}`, `${SCREEN_QUESTIONS.dataNeeded} Element: ${label}. Data: ${d.label} (${d.kind === 'table' ? `table of ${d.module}` : d.kind === 'store' ? 'a store file' : `served by ${d.module}`})`)); plan.push({ kind: 'data', i, slot: i, item: d })
      })
    })
    if (questions.length) {
      const answers3 = await step('code_data', questions, { elements: wanted.length, options: wanted.flatMap((w, i) => [plan.filter(p => p.slot === i && p.kind === 'code').length, plan.filter(p => p.slot === i && p.kind === 'data').length]).filter(n => n > 0) })
      if (answers3) {
        let any = false
        plan.forEach((p, k) => {
          const r = readPredicate(answers3, questions[k].name, thresholds.relevant)
          if (r.state === 'yes') { any = true; chosen[p.kind].push({ ...p.item, element: p.i, probability: r.probability }) }
        })
        steps[steps.length - 1].outcome = any ? 'picked' : 'none'
      }
    }
  }
  return finish({ status: 'ready' })

  function finish(base) {
    const elapsedMs = Math.round(clock() - started)
    const receipt = { useCase: 'screen.context', outcome: base.status, steps: steps.map(s => ({ step: s.step, ms: s.ms, ...(s.error ? { error: s.error } : {}) })), stepCount: steps.length, elapsedMs, stopped, usage, thresholds: { choice: thresholds.choice, margin: thresholds.margin } }
    if (base.status !== 'ready') return { ...base, picked: null, extraContext: {}, steps, elapsedMs, stopped, receipt }
    const packet = screenContextPacket({ chosen, snapshot, db, index, limits, snapshotAgeMs: Number.isFinite(snapshot?.receivedAt) ? Math.max(0, Date.now() - snapshot.receivedAt) : null, map, source })
    const picked = { area: chosen.area.map(a => ({ type: a.type, label: a.label, probability: a.probability, ...(a.type === 'area' ? { root: a.area.root, file: a.area.file } : {}), files: [...new Set((a.type === 'area' ? a.area.elements : elementCandidates(a, { snapshot, index, limits, messageWords }).map(x => x.el)).map(e => e.file).filter(Boolean))].slice(0, 20) })),
      elements: chosen.elements.map(f => ({ id: f.el.id, testid: f.el.testid ?? null, label: elementLabel(f.el), file: f.el.file, fn: f.el.fn ?? null, fnChain: Array.isArray(f.el.fnChain) ? f.el.fnChain.slice(0, 6) : [], probability: f.probability })),
      code: chosen.code.map(c => ({ file: c.file, symbol: c.symbol, element: c.element })),
      data: chosen.data.map(d => ({ kind: d.kind, id: d.id, element: d.element })) }
    return { ...base, picked, extraContext: packet ? { [SCREEN_CONTEXT_KEY]: packet } : {}, steps, elapsedMs, stopped, receipt }
  }
}


// ---- source excerpts (L173) -------------------------------------------------------------------------------------------------------------------------
/** Where the map's files live now: EGDESK_SCREEN_MAP_ROOT (the repository root) joined with the map's recorded relative root; without it the folder holding the map file is taken as the repository root. null: no usable root. */
export function resolveSourceRoot(map, mapFile, env = process.env) {
  const rel = typeof map?.root?.rel === 'string' && !map.root.rel.includes('\0') && !path.isAbsolute(map.root.rel) && !map.root.rel.split(/[\\/]/).includes('..') ? map.root.rel : null
  if (rel === null) return null
  const base = typeof env?.EGDESK_SCREEN_MAP_ROOT === 'string' && env.EGDESK_SCREEN_MAP_ROOT ? env.EGDESK_SCREEN_MAP_ROOT : typeof mapFile === 'string' && mapFile ? path.dirname(path.resolve(mapFile)) : null
  if (!base || base.includes('\0')) return null
  const resolvedBase = path.resolve(base)
  const resolved = path.resolve(resolvedBase, rel)
  const diff = path.relative(resolvedBase, resolved)
  if (!(diff === '' || (diff !== '..' && !diff.startsWith(`..${path.sep}`) && !path.isAbsolute(diff)))) return null
  let cur = resolvedBase
  for (const seg of diff ? diff.split(path.sep).filter(Boolean) : []) {
    cur = path.join(cur, seg)
    try {
      const st = lstatSync(cur)
      if (st.isSymbolicLink() || !st.isDirectory()) return null
    } catch (error) {
      if (error?.code === 'ENOENT') break
      return null
    }
  }
  try {
    const realBase = realpathSync(resolvedBase)
    const realResolved = realpathSync(resolved)
    const realDiff = path.relative(realBase, realResolved)
    if (!(realDiff === '' || (realDiff !== '..' && !realDiff.startsWith(`..${path.sep}`) && !path.isAbsolute(realDiff)))) return null
  } catch (error) {
    if (error?.code !== 'ENOENT') return null
  }
  return resolved
}

const DEF_RES = [
  name => new RegExp(`^\\s*(?:export\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${name}\\s*\\(`),
  name => new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${name}\\s*=\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>|[A-Za-z_$][\\w$]*\\s*=>)`),
  name => new RegExp(`^\\s*(?:async\\s+)?${name}\\s*\\([^()]*\\)\\s*\\{\\s*$`),
  name => new RegExp(`^\\s*${name}\\s*:\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>)`),
]
const indentOf = s => s.length - s.trimStart().length
/** The 0-based start and end line of the function `symbol` in `lines` nearest to `hint` (1-based line), or null. Without a name (an endpoint "GET /path") the span starts at the hint line. */
export function findFunctionSpan(lines, symbol, hint) {
  const named = /^[A-Za-z_$][\w$]*$/.test(symbol || '')
  const starts = []
  if (named) {
    const esc = symbol.replace(/\$/g, '\\$')
    const res = DEF_RES.map(f => f(esc))
    for (let i = 0; i < lines.length; i++) if (res.some(re => re.test(lines[i]))) starts.push(i)
    if (!starts.length) return null
  } else if (Number.isInteger(hint) && hint >= 1 && hint <= lines.length) starts.push(hint - 1)
  else return null
  const h = Number.isInteger(hint) ? hint - 1 : 0
  const start = starts.sort((a, b) => Math.abs(a - h) - Math.abs(b - h) || a - b)[0]
  const ind = indentOf(lines[start])
  let end = lines.length - 1
  for (let j = start + 1; j < lines.length; j++) {
    const t = lines[j].trim()
    if (!t) continue
    if (indentOf(lines[j]) <= ind) { end = /^[})\]]/.test(t) ? j : j - 1; break }
  }
  return { start, end }
}

/**
 * excerptOf(entry, { map, source }) -> { lines: ['  12| text', ...], total, shown } | { reason: 'location'|'changed' }
 * entry: { file, symbol, line, kind: 'draws'|'endpoint'|'handler' }. source: { root, read? }. Nothing throws.
 */
export function excerptOf(entry, { map, source, limits = SCREEN_CONTEXT_LIMITS } = {}) {
  try {
    if (!source?.root || typeof source.root !== 'string' || source.root.includes('\0') || typeof entry?.file !== 'string' || !entry.file || entry.file.includes('\0') || path.isAbsolute(entry.file) || entry.file.split(/[\\/]/).includes('..')) return { reason: 'location' }
    const resolvedRoot = path.resolve(source.root)
    const targetPath = path.resolve(resolvedRoot, entry.file)
    const lexicalRel = path.relative(resolvedRoot, targetPath)
    if (!lexicalRel || lexicalRel === '..' || lexicalRel.startsWith(`..${path.sep}`) || path.isAbsolute(lexicalRel)) return { reason: 'location' }
    let readPath = path.join(source.root, entry.file)
    if (!source.read) {
      let rootStat, realRoot, realTarget
      try {
        rootStat = lstatSync(resolvedRoot)
        if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return { reason: 'location' }
        realRoot = realpathSync(resolvedRoot)
        realTarget = realpathSync(targetPath)
      } catch { return { reason: 'location' } }
      const realRel = path.relative(realRoot, realTarget)
      if (!realRel || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) return { reason: 'location' }
      readPath = realTarget
    }
    const read = source.read ?? readFileSync
    let text
    try { text = String(read(readPath, 'utf8')) } catch { return { reason: 'location' } }
    const print = map?.sources && Object.hasOwn(map.sources, entry.file) ? map.sources[entry.file]?.sha1 : undefined
    if (typeof print === 'string' && print !== createHash('sha1').update(text).digest('hex')) return { reason: 'changed' }
    const lines = text.split('\n')
    const span = findFunctionSpan(lines, entry.symbol, entry.line)
    if (!span) return { reason: 'changed' }
    if (typeof print !== 'string') { // an old map without fingerprints: the place must still look like what the map says
      const h = Number.isInteger(entry.line) ? entry.line - 1 : null
      if (entry.kind === 'handler' && span.start !== h) return { reason: 'changed' }
      if (entry.kind === 'draws' && h !== null && !(h >= span.start && h <= span.end)) return { reason: 'changed' }
    }
    const last = Math.min(span.end, span.start + limits.excerptLines - 1)
    const masked = maskExcerpt(lines.slice(span.start, last + 1).join('\n')).split('\n')
    const width = String(last + 1).length
    const out = masked.map((t, i) => `  ${String(span.start + 1 + i).padStart(width)}| ${t.length > limits.excerptLineChars ? `${safeSlice(t, limits.excerptLineChars - 1)}…` : t.replace(/\s+$/, '')}`)
    return { lines: out, total: span.end - span.start + 1, shown: last - span.start + 1 }
  } catch { return { reason: 'location' } }
}

// Lines of one excerpt that fit `room` characters; null when not even the minimum fits.
function fitExcerpt(ex, room, limits) {
  const cap = Math.min(room, limits.excerptChars)
  if (cap < limits.excerptMinChars) return null
  const out = []
  let used = 0
  for (const line of ex.lines) {
    if (used + line.length + 1 > cap - SCREEN_EXCERPT_NOTES.cut.length - 4) { out.push(`  ${SCREEN_EXCERPT_NOTES.cut}`); return { lines: out, used: used + SCREEN_EXCERPT_NOTES.cut.length + 3 } }
    out.push(line); used += line.length + 1
  }
  if (ex.shown < ex.total) { out.push(`  ... (${ex.total - ex.shown} more lines of the function not shown)`); used += out[out.length - 1].length + 1 }
  return { lines: out, used }
}

// ---- the packet (facts only; sizes capped) ----------------------------------------------------------------------------------------------------------
function tableFacts(dataItem, db, index, limits) {
  if (!db || !Array.isArray(db.stores)) return null
  const tableName = dataItem.table || String(dataItem.id).split('#').pop()
  const storeFile = dataItem.module || ''
  const hits = []
  for (const store of db.stores) for (const table of store.tables ?? []) if (table.name === tableName) hits.push({ store, table })
  if (!hits.length) return null
  const kindIn = hit => storeFile.includes(String(hit.store.kind || '\u0000'))
  return hits.find(kindIn) ?? hits[0]
}

function pkRecentIds(table, limits) {
  const pk = (table.columns ?? []).filter(c => c.primaryKey).map(c => c.name)
  const idColumn = pk.length ? pk : (table.columns ?? []).filter(c => /^id$/i.test(c.name)).map(c => c.name)
  if (!idColumn.length) return []
  return (table.recent ?? []).slice(0, limits.recentRows).map(row => idColumn.map(c => row?.[c]).filter(v => v !== undefined && v !== null).join('/')).filter(Boolean)
}

export function screenContextPacket({ chosen, snapshot, db, index, limits = SCREEN_CONTEXT_LIMITS, snapshotAgeMs = null, map = null, source = null }) {
  const lines = [SCREEN_PACKET_HEADER]
  const visible = visibleTestids(snapshot), labels = controlLabels(snapshot)
  const windowsOf = safeWindowsOf(snapshot)
  lines.push('', '[screen part]')
  for (const a of chosen.area) lines.push(`- ${redactText(a.label)}${a.type === 'window' && a.window && !isSensitiveWindow(a.window) ? ` (window id ${str(a.window.id)}${a.window.focused ? ', focused' : ''})` : ''}`)
  if (snapshot) lines.push(`- latest screen snapshot: ${windowsOf.length} windows, ${Array.isArray(snapshot.panels) ? snapshot.panels.length : 0} panels${snapshotAgeMs !== null ? `, ${Math.round(snapshotAgeMs / 1000)} s old` : ''}`)
  else lines.push('- no screen snapshot yet: the state of the elements below is unknown')
  if (chosen.elements.length) {
    lines.push('', '[element and its state now]')
    chosen.elements.forEach((f, i) => {
      const el = f.el
      const state = !snapshot ? 'unknown (no snapshot)' : el.testid ? (visible.has(el.testid) ? 'its testid is on the screen now' : 'its testid is NOT in the latest snapshot (not drawn, hidden, or past the summary limit)') : linkLabel(el) ? (labels.has(linkLabel(el)) ? 'a control with this label is on the screen now' : 'no control with this label is in the latest snapshot (not drawn, hidden, or past the summary limit)') : 'no testid or label, so the snapshot cannot say'
      lines.push(`- #${i} ${elementLabel(el)}${el.testid && elementLabel(el) !== el.testid ? ` (testid ${el.testid})` : ''} [${el.file}:${el.line}${el.fn ? ` in ${el.fn}` : ''}]: ${state}`)
    })
  }
  // code lines: the picked locations, then the picked elements' own handler functions (not already listed); an excerpt slot follows each line
  const codeRows = chosen.code.map(c => ({ c, entry: { file: c.file, symbol: c.symbol, line: c.line, kind: c.via === 'draws this element' ? 'draws' : 'endpoint' }, text: `- ${c.file}#${c.symbol}${c.line ? ` (line ${c.line})` : ''}${c.element !== undefined ? ` for #${c.element}` : ''}` }))
  const listed = new Set(chosen.code.map(c => `${c.file}#${c.symbol}`))
  chosen.elements.forEach((f, i) => {
    for (const h of (Array.isArray(f.el.handlers) ? f.el.handlers : []).slice(0, limits.handlers)) {
      if (!h?.file || !h?.symbol) continue
      const key = `${h.file}#${h.symbol}`
      if (listed.has(key)) continue
      listed.add(key)
      codeRows.push({ entry: { file: h.file, symbol: h.symbol, line: h.line, kind: 'handler' }, text: `- ${key}${h.line ? ` (line ${h.line})` : ''} for #${i}: ${SCREEN_EXCERPT_NOTES.handlerOf} of the element` })
    }
  })
  const codeAt = []
  if (codeRows.length) {
    lines.push('', '[code, possibly related]')
    for (const row of codeRows) { lines.push(row.text); codeAt.push(lines.length) } // index just after the row's line
  }
  if (chosen.data.length) {
    lines.push('', '[data, possibly related]')
    for (const d of chosen.data) {
      if (d.kind === 'table') {
        const hit = tableFacts(d, db, index, limits)
        if (hit) {
          const tableCols = Array.isArray(hit.table.columns) ? hit.table.columns : []
          const cols = tableCols.slice(0, limits.columns).map(c => `${c.name}${c.primaryKey ? '*' : ''} ${c.type || ''}`.trim()).join(', ')
          const ids = pkRecentIds(hit.table, limits)
          lines.push(`- table ${hit.table.name} (store ${hit.store.name}): ${hit.table.rows ?? '?'} rows; columns ${cols}${tableCols.length > limits.columns ? ', ...' : ''}${ids.length ? `; latest ids ${ids.join(', ')}` : ''}`)
        } else lines.push(`- ${d.label} (no live database description available)`)
      } else lines.push(`- ${d.label}${d.module && d.kind === 'endpoint' ? ` (served by ${d.module})` : ''}`)
    }
  }
  // excerpts: the packet's room left after every other line (data lines included) is shared in order; a source that cannot be shown says so on its line
  if (source && codeRows.length) {
    let room = limits.packetChars - lines.join('\n').length - 90 * codeRows.length
    const inserts = []
    codeRows.forEach((row, k) => {
      const ex = excerptOf(row.entry, { map, source, limits })
      if (!ex.lines) { inserts.push({ at: codeAt[k], lines: [`  (${ex.reason === 'changed' ? SCREEN_EXCERPT_NOTES.changed : SCREEN_EXCERPT_NOTES.locationOnly})`] }); return }
      const fit = fitExcerpt(ex, room, limits)
      if (!fit) { inserts.push({ at: codeAt[k], lines: [`  (${SCREEN_EXCERPT_NOTES.noRoom})`] }); return }
      room -= fit.used
      inserts.push({ at: codeAt[k], lines: fit.lines })
    })
    for (const ins of inserts.reverse()) lines.splice(ins.at, 0, ...ins.lines)
  }
  let text = lines.join('\n')
  if (text.length > limits.packetChars) text = `${safeSlice(text, limits.packetChars - 1).trimEnd()}…`
  return text
}
