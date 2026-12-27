import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { filterSystemSeedGraph } from './egdesk-ontology-seed-scope.mjs'
import { DecisionError, validateDecisionRequest } from './egdesk-decision-client.mjs'

// Round m (L158): a development tool, not part of the app. It runs MemBrain's own proposal flow (createMembrainOntology: transition → fact → create, then the
// confirmation's apply path) on real sentences without the bridge, and keeps "sentence → what the app did". The logic of the CLI scripts/egdesk-membrain-batch.mjs.
// Nothing here sends a request by itself: the decision client and the text writer are handed in.

// The flags the bridge turns into createMembrainOntology options (codex-bridge-server.mjs, `createMembrainOntology({ ... })`). A drift test reads the bridge source and fails
// when the bridge names an EGDESK_MEMBRAIN_* flag that is not in this table.
export const MEMBRAIN_FLAG_OPTIONS = Object.freeze({
  EGDESK_MEMBRAIN_ONTOLOGY: 'enabled', EGDESK_MEMBRAIN_CREATE: 'createEnabled', EGDESK_MEMBRAIN_PLAN_TIME: 'planTime', EGDESK_MEMBRAIN_FACTS: 'factsEnabled',
  EGDESK_MEMBRAIN_PLAN_NO_PARTS: 'planNoParts',
  EGDESK_MEMBRAIN_PAST: 'past', EGDESK_MEMBRAIN_REPLACE: 'replace', EGDESK_MEMBRAIN_RECENT_CONTEXT: 'recentContext', EGDESK_MEMBRAIN_COMPLETE_CHECK: 'completeCheck',
  EGDESK_MEMBRAIN_PLAN_SUMMARY: 'planSummary', EGDESK_MEMBRAIN_PLAN_QUESTION: 'planQuestion', EGDESK_MEMBRAIN_PARTIAL_STEP: 'partialStep',
  EGDESK_MEMBRAIN_STRUCTURE_QUESTION: 'structureQuestion', EGDESK_MEMBRAIN_SUBJECT_DETAIL: 'subjectDetail', EGDESK_MEMBRAIN_FACT_TARGETS: 'factTargets',
  EGDESK_MEMBRAIN_CHANGE_FACT: 'changeFact', EGDESK_MEMBRAIN_NEW_THING: 'newThing', EGDESK_MEMBRAIN_FACT_RECENT: 'factRecent', EGDESK_MEMBRAIN_MULTI_THING: 'multiThing', EGDESK_MEMBRAIN_REMEMBER_PREV: 'rememberPrev', EGDESK_MEMBRAIN_GUIDE: 'guide', EGDESK_MEMBRAIN_SPLIT: 'split', EGDESK_MEMBRAIN_SPLIT_BATCH: 'splitBatch', EGDESK_MEMBRAIN_RESEARCH: 'research', EGDESK_MEMBRAIN_AUTO: 'auto', EGDESK_MEMBRAIN_UNSURE: 'unsure', EGDESK_MEMBRAIN_FAIL_LINE: 'failLine', EGDESK_MEMBRAIN_CONFLICT: 'conflict', EGDESK_MEMBRAIN_FACT_SPLIT: 'factSplit', EGDESK_MEMBRAIN_CORRECTION_FIRST: 'correctionFirst',
})
// Flags that matter to the flow but need a running app (Agent profiles, room names): accepted, named in the report as not modeled.
export const MEMBRAIN_FLAGS_NOT_MODELED = Object.freeze(['EGDESK_MEMBRAIN_DREAM', 'EGDESK_MEMBRAIN_CORRECTED_VALUES', 'EGDESK_ONTOLOGY_AGENT_SCOPE', 'EGDESK_ONTOLOGY_WINDOW_LOG'])
// Flags outside MemBrain that change which decision client answers.
export const BATCH_CLIENT_FLAGS = Object.freeze(['EGDESK_DECISION_FALLBACK', 'EGDESK_DECISION_OPENAI_TABLE'])

/** '--flags A=on,B=on' words → { EGDESK_NAME: 'on' }. Short names: CREATE → EGDESK_MEMBRAIN_CREATE. An unknown name is an error (a typo must not pass as 'off'). */
export function parseFlagWords(text) {
  const out = {}
  for (const piece of String(text ?? '').split(',').map(item => item.trim()).filter(Boolean)) {
    const m = /^([A-Za-z0-9_]+)(?:=(.*))?$/.exec(piece)
    if (!m) throw new Error(`bad flag word: ${piece}`)
    out[normalizeFlagName(m[1])] = m[2] === undefined ? 'on' : m[2].trim()
  }
  return out
}
export function normalizeFlagName(raw) {
  const name = String(raw).toUpperCase()
  const known = [...Object.keys(MEMBRAIN_FLAG_OPTIONS), ...MEMBRAIN_FLAGS_NOT_MODELED, ...BATCH_CLIENT_FLAGS]
  for (const candidate of [name, `EGDESK_${name}`, `EGDESK_MEMBRAIN_${name}`]) if (known.includes(candidate)) return candidate
  throw new Error(`unknown flag name: ${raw}`)
}
/** An env file (NAME=value lines, # comments). Only the names this tool knows are read; every other line (keys included) is ignored. */
export function parseFlagFile(text) {
  const out = {}
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)=['"]?([^'"\s#]*)['"]?\s*(?:#.*)?$/.exec(line)
    if (!m) continue
    try { out[normalizeFlagName(m[1])] = m[2] } catch { /* not a flag of this tool */ }
  }
  return out
}

/** flags → the options the bridge hands createMembrainOntology (each a function reading the flag, as the bridge does). MemBrain itself is on unless ONTOLOGY=off. */
export function membrainOptionsFromFlags(flags = {}) {
  const env = { EGDESK_MEMBRAIN_ONTOLOGY: 'on', ...flags }
  const options = {}
  for (const [flag, option] of Object.entries(MEMBRAIN_FLAG_OPTIONS)) options[option] = () => env[flag] === 'on'
  return { options, env }
}

// ---- inputs ------------------------------------------------------------------------------------------------------------------------------------
/** jsonl lines → [{ id, text, at, conversation, prevText }]; lines are real-case turns (user.text, prev.text, id) or { id, text }. */
export function readTurns(text) {
  const turns = []
  const lines = String(text).split(/\r?\n/).filter(line => line.trim())
  lines.forEach((line, index) => {
    let row
    try { row = JSON.parse(line) } catch { throw new Error(`turns line ${index + 1} is not JSON`) }
    const said = typeof row?.user?.text === 'string' ? row.user.text : typeof row?.text === 'string' ? row.text : null
    if (said === null) throw new Error(`turns line ${index + 1} has no user.text or text`)
    const id = row.id ?? row.hash ?? `t${index + 1}`
    turns.push({ id: String(id), text: said, at: typeof row.at === 'string' ? row.at : null, conversation: typeof row?.source?.file === 'string' ? row.source.file : (typeof row.conversation === 'string' ? row.conversation : null), prevText: typeof row?.prev?.text === 'string' ? row.prev.text : null })
  })
  const seen = new Set()
  for (const turn of turns) { if (seen.has(turn.id)) throw new Error(`duplicate turn id ${turn.id}`); seen.add(turn.id) }
  return turns
}

// ---- --user-words (round m L192) -----------------------------------------------------------------------------------------------------------------
// The real-case sources are Codex / Claude Code logs: the tool wraps what a person typed ("# Files mentioned by the user:" + "## name: path" lines, "# Context from my IDE setup:" + its "## ..." parts,
// "# Diff comments", "# Response annotations", "# Selected text", and the real request under "## My request for Codex:"). The EG-Desk app never makes these, so with the option each turn's
// text becomes "what a person would have typed into the EG-Desk chat". Off by default (the turns are then untouched).
const WRAPPER_HEADS = /^#\s+(?:Files mentioned by the user|Context from my IDE setup|Diff comments|Response annotations|Selected text)\b/i
const REQUEST_HEAD = /^##\s+My request(?:\s+for\s+[^:\n]*)?\s*[:：]?[ \t]*/i
const isTopHead = line => /^#\s/.test(line)
/** text → { text, changed, empty }. With a "## My request ..." line: only what follows it. Else the wrapper sections (a known "# ..." head up to the next other "# " head or the end) are cut out.
 *  A text with no wrapper is returned as it is. empty = the text was only wrapper (nothing a person typed was left). */
export function stripUserWords(raw) {
  const text = String(raw ?? '')
  const lines = text.split(/\r?\n/)
  const at = lines.findIndex(line => REQUEST_HEAD.test(line))
  let kept
  if (at >= 0) {
    const rest = lines[at].replace(REQUEST_HEAD, '').replace(/^…$/, '')
    kept = [rest, ...lines.slice(at + 1)]
  } else {
    if (!lines.some(line => WRAPPER_HEADS.test(line))) return { text, changed: false, empty: false }
    kept = []
    let skipping = false
    for (const line of lines) {
      if (WRAPPER_HEADS.test(line)) { skipping = true; continue }
      if (skipping && isTopHead(line)) skipping = false
      if (!skipping) kept.push(line)
    }
  }
  const out = kept.join('\n').trim()
  return { text: out, changed: out !== text, empty: out === '' }
}
/** turns → { turns, changed, skipped }: every turn's text is stripped (an empty one gets wrapperOnly: true and is not judged); prevText gets the same strip. changed = turns whose text differs and is not empty. */
export function applyUserWords(turns) {
  let changed = 0, skipped = 0
  const out = turns.map(turn => {
    const said = stripUserWords(turn.text)
    const next = { ...turn, text: said.text }
    if (typeof turn.prevText === 'string') next.prevText = stripUserWords(turn.prevText).text
    if (said.empty) { next.wrapperOnly = true; skipped++ } else if (said.changed) changed++
    return next
  })
  return { turns: out, changed, skipped }
}

/** labels jsonl → Map id → { label, subject, apply? }. Accepts { id, label, subject } or the two columns { id, A: { label, subject }, B: { ... } } (column picked by `column`). */
export function readLabels(text, { column = 'A' } = {}) {
  const map = new Map()
  for (const line of String(text).split(/\r?\n/).filter(item => item.trim())) {
    let row
    try { row = JSON.parse(line) } catch { throw new Error('labels line is not JSON') }
    if (!row || typeof row !== 'object' || Array.isArray(row) || row.id === undefined) continue
    const cell = Object.hasOwn(row, 'label') || Object.hasOwn(row, 'subject') ? row : (Object.hasOwn(row, column) ? row[column] : null)
    if (!cell || typeof cell !== 'object' || Array.isArray(cell)) continue
    map.set(String(row.id), { label: cell.label ?? null, subject: cell.subject ?? null, ...(typeof cell.apply === 'boolean' ? { apply: cell.apply } : {}) })
  }
  return map
}

const LABEL_WORDS = Object.freeze({
  none: 'none', no: 'none', 'no-proposal': 'none', 'none/ignore': 'none', '제안 없음': 'none', 없음: 'none', skip: 'none',
  change: 'change', changed: 'change', 'plan-change': 'change', 변경: 'change', 계획변경: 'change', 'plan_change': 'change',
  complete: 'complete', completed: 'complete', done: 'complete', 완료: 'complete',
  cancel: 'cancel', cancelled: 'cancel', canceled: 'cancel', dropped: 'cancel', 취소: 'cancel',
  fact: 'fact', 'fact_note': 'fact', 사실: 'fact',
  'create-present': 'create:present', 'create:present': 'create:present', present: 'create:present', 현재: 'create:present',
  'create-plan': 'create:plan', 'create:plan': 'create:plan', plan: 'create:plan', 계획: 'create:plan',
  'create-past': 'create:past', 'create:past': 'create:past', past: 'create:past', 과거: 'create:past',
  // the label file of the real-case set (L164) writes the words with an underscore
  'create_present': 'create:present', 'create_plan': 'create:plan', 'create_past': 'create:past', 'plan_complete': 'complete', 'plan_cancel': 'cancel',
})
export const normalizeLabel = raw => {
  const key = String(raw ?? 'none').normalize('NFC').trim().toLowerCase()
  return Object.hasOwn(LABEL_WORDS, key) ? LABEL_WORDS[key] : key
}
/** What the app did as one label word: none | change | complete | cancel | fact | create:<mode>. */
export const appLabel = outcome => (outcome?.status === 'proposal' ? (outcome.kind === 'create' ? `create:${outcome.receipt?.statement?.value ?? 'present'}` : outcome.kind) : 'none')

const sameName = (a, b) => { const x = String(a ?? '').normalize('NFC').trim().toLowerCase(), y = String(b ?? '').normalize('NFC').trim().toLowerCase(); return Boolean(x) && Boolean(y) && (x === y || x.includes(y) || y.includes(x)) }
/** → { label: 'right'|'wrong', subject: 'right'|'wrong'|null, verdict: 'right'|'wrong' } ; subject is checked only when the expectation names one and the app proposed something. */
export function judgeAgainstLabel(row, expected) {
  const label = normalizeLabel(expected.label) === (row.label ?? 'none') ? 'right' : 'wrong'
  const wantsSubject = expected.subject !== null && expected.subject !== undefined && String(expected.subject).trim() !== '' && normalizeLabel(expected.label) !== 'none'
  const subject = wantsSubject && label === 'right' ? (sameName(expected.subject, row.title) ? 'right' : 'wrong') : null
  return { label, subject, verdict: label === 'right' && subject !== 'wrong' ? 'right' : 'wrong' }
}

// ---- start graph -------------------------------------------------------------------------------------------------------------------------------
const sha = value => createHash('sha256').update(String(value)).digest('hex')
const isInside = (child, parent) => { const rel = path.relative(parent, child); return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) }
const realOfNearest = target => {
  let current = path.resolve(target)
  const tail = []
  let hops = 0
  while (true) {
    let stat = null
    try { stat = fs.lstatSync(current) } catch { stat = null }
    if (stat) {
      if (stat.isSymbolicLink()) {
        if (++hops > 40) throw Object.assign(new Error(`too many symbolic links: ${target}`), { code: 'ELOOP' })
        current = path.resolve(path.dirname(current), fs.readlinkSync(current))
        continue
      }
      return path.join(fs.realpathSync(current), ...tail)
    }
    const up = path.dirname(current)
    if (up === current) return path.join(fs.realpathSync(current), ...tail)
    tail.unshift(path.basename(current))
    current = up
  }
}
/** The nearest folder up from `start` holding .git, or null. */
export function repoRootOf(start) { let current = realOfNearest(start); while (true) { if (fs.existsSync(path.join(current, '.git'))) return current; const up = path.dirname(current); if (up === current) return null; current = up } }
/** Refuses an output folder inside any of the given repositories' work trees. → the resolved folder */
export function assertOutsideRepos(out, starts) {
  const target = realOfNearest(out)
  for (const start of starts) { const root = repoRootOf(start); if (root && isInside(target, root)) throw new Error(`--out ${out} is inside the repository ${root}; real-sentence results must stay outside it`) }
  return path.resolve(out)
}

/**
 * Makes the working database in a fresh temp folder and returns { dir, dbPath, store, startHash, label, cleanup }.
 * Sources (exactly one): graph (a graph.json object), dbFile (an ontology.sqlite; COPIED, with its -wal/-shm files; the original is never opened), seed ('system' | 'full': the shipped seed).
 */
export function openWorkingStore({ graph = null, dbFile = null, seed = null, seedGraph = null, tmpRoot = os.tmpdir() } = {}) {
  if ([graph, dbFile, seed].filter(item => item !== null && item !== undefined).length !== 1) throw new Error('give exactly one of --graph, --ontology-db, --seed')
  const dir = fs.mkdtempSync(path.join(realOfNearest(tmpRoot), 'egdesk-membrain-batch-'))
  const dbPath = path.join(dir, 'ontology.sqlite')
  let label, store, startGraph
  try {
    if (dbFile) {
      const from = path.resolve(dbFile)
      if (!fs.existsSync(from)) throw new Error(`--ontology-db not found: ${dbFile}`)
      for (const suffix of ['', '-wal', '-shm']) if (fs.existsSync(from + suffix)) fs.copyFileSync(from + suffix, dbPath + suffix)
      label = 'ontology-db copy'
    }
    store = openOntologyStore({ dbPath })
    if (!dbFile) {
      let source = graph
      if (seed) { if (!['system', 'full'].includes(seed)) throw new Error('--seed must be system or full'); if (!seedGraph) throw new Error('the shipped seed graph is missing'); source = seed === 'system' ? filterSystemSeedGraph(seedGraph) : seedGraph; label = `seed ${seed}` } else label = 'graph file'
      store.importGraph(source)
    }
    startGraph = store.readGraph()
  } catch (error) { try { store?.close() } catch { /* ignore */ } fs.rmSync(dir, { recursive: true, force: true }); throw error }
  return { dir, dbPath, store, startHash: sha(JSON.stringify(startGraph)), label, cleanup: () => { try { store.close() } catch { /* ignore */ } fs.rmSync(dir, { recursive: true, force: true }) } }
}

// ---- graph change record (replay) ------------------------------------------------------------------------------------------------------------
const COLLECTION_KEYS = { nodes: 'id', snapshots: 'snapshotId', occurrences: 'refId', edges: 'id', referenceEdges: 'id' }
const clip = (text, n = 80) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (s.length <= n) return s
  let end = Math.max(1, n - 1)
  if (end > 0 && end < s.length) {
    const prev = s.charCodeAt(end - 1)
    const next = s.charCodeAt(end)
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  }
  return `${s.slice(0, end)}…`
}
/** before/after graphs → what changed: per collection added/removed/changed ids, snapshot time slices, the new log rows. Compact; the graphs themselves are not stored. */
export function graphChange(before, after) {
  const out = { counts: {}, added: {}, removed: {}, changed: {}, snapshots: [], log: [] }
  for (const [name, key] of Object.entries(COLLECTION_KEYS)) {
    const a = new Map((before?.[name] ?? []).map(item => [item[key], item])), b = new Map((after?.[name] ?? []).map(item => [item[key], item]))
    out.counts[name] = { before: a.size, after: b.size }
    const added = [...b.keys()].filter(id => !a.has(id)), removed = [...a.keys()].filter(id => !b.has(id))
    const changed = [...b.keys()].filter(id => a.has(id) && JSON.stringify(a.get(id)) !== JSON.stringify(b.get(id)))
    if (added.length) out.added[name] = added.map(id => `${id}${b.get(id)?.label ? ` (${clip(b.get(id).label, 40)})` : ''}`)
    if (removed.length) out.removed[name] = removed
    if (changed.length) out.changed[name] = changed
  }
  const snapOf = graph => new Map((graph?.snapshots ?? []).map(item => [item.snapshotId, item]))
  const sa = snapOf(before), sb = snapOf(after)
  for (const [id, now] of sb) {
    const was = sa.get(id)
    if (!was) out.snapshots.push({ id, label: now.label, to: `${now.timeSlice}/${now.status}`, from: null })
    else if (was.timeSlice !== now.timeSlice || was.status !== now.status || was.label !== now.label) out.snapshots.push({ id, label: now.label, from: `${was.timeSlice}/${was.status}`, to: `${now.timeSlice}/${now.status}` })
  }
  const had = new Set((before?.membrainLog ?? []).map(row => row?.changeId))
  for (const row of after?.membrainLog ?? []) if (!had.has(row?.changeId)) out.log.push({ changeId: row.changeId, kind: row.kind, snapshotId: row.snapshotId ?? null })
  out.any = Object.values(out.added).length + Object.values(out.removed).length + Object.values(out.changed).length + out.log.length > 0
  return out
}

// ---- the ontology a replay built (L180) ---------------------------------------------------------------------------------------------------------
const turnIdOf = row => { const run = row?.provenance?.turn?.runId; return typeof run === 'string' ? run.replace(/^run-/, '') : null }
/**
 * ontologySummary(before, after) → what the replay left in the graph, readable by a person: { subjects, facts, snapshots, reverted }.
 *   subjects: new things (concept_handle nodes) → { id, label, turn (the first turn that recorded it), factCount }
 *   facts: new fact nodes → { id, about, aboutLabel, name, text (whole), turn }
 *   snapshots: new or changed time slices → { snapshotId, subjectId, subjectLabel, state ('present/observed'), components (names), turns, isNew }
 *   reverted: change records reverted during the run → { changeId, kind, turn, title }
 * The source turn of an item is the change record (membrainLog) that added it; a snapshot lists every record that touched it. Reverted changes put their rows back, so they are listed only in `reverted`.
 */
export function ontologySummary(before, after) {
  const nodesBefore = new Set((before?.nodes ?? []).map(n => n.id)), logBefore = new Map((before?.membrainLog ?? []).map(r => [r?.changeId, r]))
  const nodeOf = new Map((after?.nodes ?? []).map(n => [n.id, n]))
  const rows = (after?.membrainLog ?? []).filter(r => r && !logBefore.has(r.changeId))
  const bornIn = new Map() // node id → the record that added it (first one)
  for (const row of rows) for (const add of row.added ?? []) if (add?.collection === 'nodes' && !bornIn.has(add.key)) bornIn.set(add.key, row)
  const facts = (after?.nodes ?? []).filter(n => n.type === 'fact' && !nodesBefore.has(n.id)).map(n => ({ id: n.id, about: n.about ?? null, aboutLabel: nodeOf.get(n.about)?.label ?? n.about ?? null, name: n.label, text: String(n.value ?? n.summary ?? ''), turn: turnIdOf(bornIn.get(n.id)) }))
  const factCount = id => (after?.nodes ?? []).filter(n => n.type === 'fact' && n.about === id).length
  const subjects = (after?.nodes ?? []).filter(n => n.type === 'concept_handle' && !nodesBefore.has(n.id)).map(n => ({ id: n.id, label: n.label, turn: turnIdOf(bornIn.get(n.id)), factCount: factCount(n.id) }))
  const was = new Map((before?.snapshots ?? []).map(s => [s.snapshotId, s]))
  const snapshots = []
  for (const s of after?.snapshots ?? []) {
    const old = was.get(s.snapshotId)
    if (old && old.timeSlice === s.timeSlice && old.status === s.status && old.label === s.label) continue
    const turns = [...new Set(rows.filter(r => !r.revertedAt && r.snapshotId === s.snapshotId).map(turnIdOf).filter(Boolean))]
    snapshots.push({ snapshotId: s.snapshotId, subjectId: s.subjectId, subjectLabel: nodeOf.get(s.subjectId)?.label ?? s.subjectId, state: `${s.timeSlice}/${s.status}`, components: (after.occurrences ?? []).filter(o => o.snapshotId === s.snapshotId).map(o => o.label), turns, isNew: !old })
  }
  const reverted = (after?.membrainLog ?? []).filter(r => r?.revertedAt && !logBefore.get(r.changeId)?.revertedAt)
    .map(r => ({ changeId: r.changeId, kind: r.kind, turn: turnIdOf(r), title: nodeOf.get(r.subjectId ?? r.aboutConceptId)?.label ?? r.subjectId ?? r.aboutConceptId ?? null }))
  return { subjects, facts, snapshots, reverted }
}
/** The final graph without the system explanation layer (the nodes filterSystemSeedGraph keeps from the START graph): people's records only. Change records are kept short. */
export function humanGraph(start, end) {
  const system = new Set(filterSystemSeedGraph(start).nodes.map(n => n.id))
  const nodes = (end?.nodes ?? []).filter(n => !system.has(n.id))
  const ids = new Set(nodes.map(n => n.id))
  const edges = (end?.edges ?? []).filter(e => ids.has(e.source) || ids.has(e.target))
  const log = (end?.membrainLog ?? []).filter(r => r?.kind !== 'seed_import').map(r => ({ changeId: r.changeId, at: r.at, kind: r.kind, subjectId: r.subjectId ?? null, snapshotId: r.snapshotId ?? null, aboutConceptId: r.aboutConceptId ?? null, turn: turnIdOf(r), ...(r.revertedAt ? { revertedAt: r.revertedAt } : {}) }))
  return { note: 'People-recorded part of the replay graph (the system explanation layer is left out). Change records are short.', nodes, edges, snapshots: end?.snapshots ?? [], occurrences: end?.occurrences ?? [], referenceEdges: (end?.referenceEdges ?? []).filter(e => ids.has(e.source) || ids.has(e.target)), membrainLog: log }
}

// ---- decision client wrappers -----------------------------------------------------------------------------------------------------------------
const answerWord = (name, answer) => {
  if (!answer || typeof answer !== 'object') return `${name}:?`
  const value = answer.type === 'choice' ? answer.choice : answer.type === 'refusal' ? 'refusal' : (answer.value ?? answer.choice ?? answer.type)
  const conf = typeof answer.confidence === 'number' ? ` ${answer.confidence.toFixed(2)}` : ''
  return `${name}:${clip(typeof value === 'string' ? value : JSON.stringify(value), 40)}${conf}`
}
/**
 * recordingClient(inner, { pauseMs, limit, dry, sleep }) → a client with decide(), plus take() → the calls made since the last take.
 * Each call is noted as { question names, option counts, answers (value + confidence), usage, ms, error }. dry: the request is validated (the same check the real client runs)
 * and kept, nothing is sent, and the call fails with a closed code so the flow ends at the first question. limit: at most this many calls overall, then the call fails.
 */
export const RETRY_WAITS_MS = Object.freeze([5000, 15000, 45000])
/** A failure that waiting can cure: the closed code rate_limited, HTTP 429, or the provider's RESOURCE_EXHAUSTED / rate limit wording. */
export function isRateLimited(error) {
  if (!error) return false
  if (error.code === 'rate_limited' || error.status === 429 || error.apiCode === 429 || error.apiCode === 'RESOURCE_EXHAUSTED') return true
  return /RESOURCE_EXHAUSTED|rate.?limit|\b429\b/i.test(`${error.code ?? ''} ${error.apiCode ?? ''} ${error.message ?? ''}`)
}
/**
 * Round m (L158b): a rate-limited call is waited out and sent again (RETRY_WAITS_MS: 5 s, 15 s, 45 s; the provider's own retryAfterMs wins when the error carries it); every send counts for rpm
 * (at most `rpm` real sends in any 60 seconds, retries included) and for pauseMs. `now` and `sleep` are injectable (a fake clock in tests). call.retries = how many times it was sent again.
 */
export function recordingClient(inner, { pauseMs = 0, limit = Infinity, dry = false, rpm = Infinity, retryWaits = RETRY_WAITS_MS, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), keepRequests = false } = {}) {
  let calls = [], total = 0, last = null
  const sentAt = []
  return {
    model: inner?.model ?? null,
    get total() { return total },
    take() { const out = calls; calls = []; return out },
    async decide(request = {}) {
      const call = { questions: (request.questions ?? []).map(q => ({ name: q.name, options: Array.isArray(q.choices) ? q.choices.length : null })), inputChars: String(request.input ?? '').length }
      if (keepRequests || dry) call.request = { input: request.input, questions: request.questions }
      calls.push(call)
      if (dry) {
        try { validateDecisionRequest({ input: request.input, questions: request.questions }) } catch (error) { call.invalid = String(error?.message ?? error).slice(0, 120) }
        call.error = 'dry'
        throw new DecisionError('not_configured', 'dry run: nothing was sent')
      }
      if (!(total < limit)) { call.error = 'call_limit'; throw new DecisionError('not_configured', 'call limit reached') }
      total++
      const started = now()
      for (let attempt = 0; ; attempt++) {
        // wait for the pause and for the per-minute allowance, then count this send
        if (pauseMs > 0 && last !== null) { const wait = last + pauseMs - now(); if (wait > 0) await sleep(wait) }
        while (sentAt.length && now() - sentAt[0] >= 60_000) sentAt.shift()
        if (sentAt.length >= rpm) { const wait = sentAt[0] + 60_000 - now(); if (wait > 0) await sleep(wait); while (sentAt.length && now() - sentAt[0] >= 60_000) sentAt.shift() }
        sentAt.push(now()); last = now()
        try {
          const out = await inner.decide(request)
          call.ms = now() - started
          call.provider = out?.provider ?? null
          call.answers = Object.entries(out?.answers ?? {}).map(([name, answer]) => answerWord(name, answer))
          call.usage = out?.usage ? { input: out.usage.inputTokens ?? null, cached: out.usage.cachedTokens ?? null, output: out.usage.outputTokens ?? null } : null
          if (attempt) call.retries = attempt
          return out
        } catch (error) {
          if (isRateLimited(error) && attempt < retryWaits.length) {
            const given = Number.isFinite(error?.retryAfterMs) && error.retryAfterMs > 0 ? Math.round(error.retryAfterMs) : null
            const wait = given ?? retryWaits[attempt]
            ;(call.retryWaitsMs ??= []).push(wait)
            await sleep(wait)
            continue
          }
          call.ms = now() - started; call.error = String(error?.code ?? error?.name ?? 'error')
          if (attempt) call.retries = attempt
          if (isRateLimited(error)) call.rateLimited = true
          throw error
        }
      }
    },
  }
}

// ---- offline text writer (replay) ---------------------------------------------------------------------------------------------------------------
/**
 * The default text writer for replay: the app asks the conversation's engine for a page text; this tool never calls an engine. This writer returns a plain, valid, deterministic
 * answer for each of the three prompt kinds so that the app's checks and its apply path run. Its texts are placeholders, so the replay shows the graph's STRUCTURE changes, not the prose.
 */
// L196: --stub-names message. The real engine names a new thing from the person's words ("Omega Sensors"); the numbered stub names ('새 대상 1') pollute the next turn's candidate list. This
// pulls names out of the message by a fixed rule, in order of appearance: @domain, quoted text, runs of Latin capitalised words. It imitates the engine's naming, so it lives in this tool only.
export const STUB_NAME_MODES = Object.freeze(['numbered', 'message'])
const STUB_NAME_MAX = 40
const LATIN_STOP = new Set(['I', 'A', 'An', 'The', 'It', 'We', 'He', 'She', 'They', 'This', 'That', 'These', 'Those', 'And', 'Or', 'But', 'If', 'OK', 'Ok'])
/** The part of the prompt after a '[the fact]' / '[the message]' / "[person's words]" heading, up to the next '[...]' heading. */
export function stubMessageOf(prompt) {
  const m = /\[(?:the fact|the message|person's words)\]\n([\s\S]*?)(?:\n\n\[[^\]\n]*\]\n|$)/.exec(String(prompt))
  return m ? m[1] : ''
}
/** Names found in a message, in order of appearance, without repeats (case-insensitive), at most STUB_NAME_MAX characters each. */
export function namesFromMessage(message) {
  const text = String(message ?? '')
  const found = []
  const claimed = []
  const take = (start, end, name) => {
    if (claimed.some(([s, e]) => start < e && end > s)) return
    const clean = name.replace(/\s+/g, ' ').trim()
    if (!clean || clean.length > STUB_NAME_MAX) return
    claimed.push([start, end]); found.push({ start, name: clean })
  }
  for (const m of text.matchAll(/@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g)) take(m.index, m.index + m[0].length, m[0])
  for (const m of text.matchAll(/"([^"\n]{1,40})"|\u201c([^\u201d\n]{1,40})\u201d|\u300c([^\u300d\n]{1,40})\u300d|\u300e([^\u300f\n]{1,40})\u300f|(?<![A-Za-z0-9])'([^'\n]{1,40})'(?![A-Za-z0-9])|\u2018([^\u2019\n]{1,40})\u2019/gu)) take(m.index, m.index + m[0].length, m.slice(1).find(Boolean) ?? '')
  for (const m of text.matchAll(/(?<![A-Za-z0-9])[A-Z][A-Za-z0-9&.-]*(?:[ \t]+[A-Z][A-Za-z0-9&.-]*)*/g)) {
    const name = m[0].replace(/[.-]+$/, '')
    if (!name.includes(' ') && (name.length < 2 || LATIN_STOP.has(name))) continue
    take(m.index, m.index + name.length, name)
  }
  const seen = new Set()
  return found.sort((a, b) => a.start - b.start).map(f => f.name).filter(n => { const k = n.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true })
}

export function stubTextWriter({ names = 'numbered' } = {}) {
  if (!STUB_NAME_MODES.includes(names)) throw new Error('stub names must be numbered or message')
  let n = 0
  const byMessage = names === 'message'
  return async ({ prompt }) => {
    const text = String(prompt)
    const fromMessage = () => (byMessage ? namesFromMessage(stubMessageOf(text)) : [])
    if (text.includes('Reply with only the short name of what replaces')) return `새 개념 ${++n}`
    if (text.includes('Reply with only the short name of the thing the fact is about')) { const found = fromMessage(); return found.length ? found[0] : `새 대상 ${++n}` }
    // L182: several things in one message: surrogate names '대상 1..N' (N = the count the decision model gave), one placeholder fact line each. L196 message mode: found names first, '대상 i' for the rest
    if (text.includes('"things":[{"name"')) {
      const count = Math.min(6, Math.max(1, Number(/message is about: (\d+)/.exec(text)?.[1]) || 2)); const found = fromMessage()
      return JSON.stringify({ things: Array.from({ length: count }, (_, i) => { const name = found[i] ?? `대상 ${i + 1}`; return { name, fact: `${name}에 대한 사실 (offline stub)` } }) })
    }
    if (text.includes('Record it.')) {
      const existing = /the subject "([^"]+)"/.exec(text)
      const body = '# 기록\n\n(offline stub text)'
      if (existing) return JSON.stringify({ subject: null, components: [], links: [], body })
      const found = fromMessage(); n++
      return JSON.stringify({ subject: found.length ? found[0] : `새 대상 ${n}`, components: [{ name: `부분 ${n}`, use: null, parent: null, relation: 'contains', kind: 'component' }], links: [], body, ...(text.includes('"time_expression"') ? { time_expression: null } : {}) })
    }
    const planned = /\[planned page: ([^\]]*)\]\n([\s\S]*)$/.exec(text)
    return planned ? `# ${planned[1]}\n\n(offline stub text)` : '(offline stub text)'
  }
}

// ---- run -----------------------------------------------------------------------------------------------------------------------------------------
const waitJob = async (membrain, jobId, { timeoutMs = 30_000 } = {}) => {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) { const job = membrain.job(jobId); if (job && job.status !== 'running') return job; await new Promise(resolve => setTimeout(resolve, 2)) }
  return { status: 'failed', reason: 'batch_job_timeout' }
}

/**
 * runBatch({ turns, store, client, writeText, flags, mode, apply, labels, recentOf?, now? }) → { rows, summary }
 *   mode 'single': each turn is judged on the unchanged start graph (nothing is confirmed). mode 'replay': in order; apply 'all' | 'none' | 'labels' (a Map: confirm when the expected label equals
 *   what the app proposed, or the row says apply:true/false) confirms through MemBrain's own confirm path into `store` (a temp copy) and records the graph change.
 * client is a recordingClient. A turn that throws is a row with status 'error'.
 */
export async function runBatch({ turns, store, client, writeText = stubTextWriter(), flags = {}, mode = 'single', apply = 'none', labels = null, applyLabels = null, fallbackActive = null, now = Date.now, thresholds, timeoutMs, onRow = null } = {}) {
  if (!['single', 'replay'].includes(mode)) throw new Error('mode must be single or replay')
  const { options } = membrainOptionsFromFlags(flags)
  let clock = null
  const earlier = new Map() // conversation → the person's earlier texts, for the recent-context flag
  let currentTurn = null
  const membrain = createMembrainOntology({ ...options, store: () => store, client, writeText, now: () => clock ?? now(), ...(thresholds ? { thresholds } : {}), ...(timeoutMs ? { timeoutMs } : {}), ...(fallbackActive ? { fallbackActive } : {}),
    prevOf: () => (typeof currentTurn?.prevText === 'string' ? currentTurn.prevText : ''),
    recentOf: () => (currentTurn ? (earlier.get(currentTurn.conversation ?? '') ?? []).slice(-3).map(text => text.slice(0, 500)) : []) })
  const rows = []
  const startHash = sha(JSON.stringify(store.readGraph()))
  for (const turn of turns) {
    if (turn.wrapperOnly) { const skippedRow = { id: turn.id, text: '', mode, status: 'wrapper_only', label: 'none', calls: [], ms: 0 }; rows.push(skippedRow); if (onRow) onRow(skippedRow); continue }
    const parsed = turn.at ? Date.parse(turn.at) : NaN
    clock = Number.isFinite(parsed) ? parsed : null
    currentTurn = turn
    const before = mode === 'replay' ? store.readGraph() : null
    const row = { id: turn.id, text: turn.text, mode }
    const started = Date.now()
    try {
      const turnRef = { conversationId: turn.conversation ?? 'batch', runId: `run-${turn.id}`, answerId: `ans-${turn.id}` }
      const outcome = await membrain.propose({ message: turn.text, turn: turnRef })
      row.status = outcome.status
      row.label = appLabel(outcome)
      if (outcome.status === 'proposal') { row.kind = row.label; row.title = outcome.title ?? null; if (outcome.newThing) row.newThing = true; if (outcome.multiCount) row.multiCount = outcome.multiCount; row.confirmText = outcome.confirmText; if (outcome.structure) row.structure = outcome.structure; if (outcome.plannedTime) row.plannedTime = outcome.plannedTime; if (outcome.pastTime) row.pastTime = outcome.pastTime }
      else { if (outcome.reason) row.reason = outcome.reason; if (outcome.item?.title) row.item = outcome.item.title }
      if (outcome.receipt) row.receipt = outcome.receipt
      row.calls = client.take()
      if (mode === 'replay' && outcome.status === 'proposal') {
        const expected = (applyLabels ?? labels)?.get(turn.id) ?? null
        const press = apply === 'all' ? true : apply === 'none' ? false : (expected ? (typeof expected.apply === 'boolean' ? expected.apply : normalizeLabel(expected.label) === row.label) : false)
        row.confirmed = press
        if (press) {
          const confirmed = membrain.confirm({ proposalId: outcome.proposalId, turn: turnRef })
          if (confirmed.status !== 'running') row.job = { status: confirmed.status }
          else { const job = await waitJob(membrain, confirmed.jobId); row.job = { status: job.status, ...(job.reason ? { reason: job.reason } : {}), ...(job.changeId ? { changeId: job.changeId } : {}) } }
          row.calls.push(...client.take())
        }
      }
      if (mode === 'replay') row.graphChange = graphChange(before, store.readGraph())
      if (mode === 'single') row.startUnchanged = sha(JSON.stringify(store.readGraph())) === startHash
    } catch (error) { row.status = 'error'; row.reason = String(error?.code ?? error?.message ?? 'error').slice(0, 120); row.calls = client.take(); row.label = 'none' }
    row.ms = Date.now() - started
    markNotJudged(row)
    if (labels?.has(turn.id) && row.status !== 'not_judged') row.expected = { ...labels.get(turn.id), ...judgeAgainstLabel(row, labels.get(turn.id)) }
    if (turn.conversation !== undefined) { const list = earlier.get(turn.conversation ?? '') ?? []; list.push(turn.text); earlier.set(turn.conversation ?? '', list) }
    rows.push(row)
    if (onRow) onRow(row)
  }
  return { rows, summary: summarize(rows) }
}

/**
 * Round m (L158b): a turn whose decision call failed (after the retries) was not judged by the model. It is status 'not_judged' (the first failed call's closed code in `reason`; the status the flow
 * ended with in `originalStatus`), never counted as 'no proposal', and left out of every right/wrong count. dry calls are not failures. Returns the row.
 */
export function markNotJudged(row) {
  const calls = Array.isArray(row.calls) ? row.calls : []
  const retries = calls.reduce((sum, call) => sum + (call.retries ?? 0), 0)
  if (retries) row.retries = retries
  const failed = calls.find(call => call.error && call.error !== 'dry')
  if (!failed) return row
  row.originalStatus = row.status
  row.status = 'not_judged'
  row.reason = failed.rateLimited ? 'rate_limited' : failed.error
  row.label = 'none'
  for (const key of ['kind', 'title', 'confirmText', 'structure', 'plannedTime', 'pastTime', 'expected']) delete row[key]
  return row
}
/** The old rows a rerun does again: not judged, or ended by a failed call (older results.jsonl files call that 'fallback'), or errored. */
export const needsRerun = row => ['not_judged', 'fallback', 'error'].includes(row?.status)
/**
 * mergeRerun(turns, previousRows, rerunRows) → rows in the turn order: a turn that was re-run takes its new row, any other turn keeps its previous row unchanged; a turn with neither is dropped.
 */
export function mergeRerun(turns, previousRows, rerunRows) {
  const old = new Map(previousRows.map(row => [String(row.id), row])), again = new Map(rerunRows.map(row => [String(row.id), row]))
  return turns.map(turn => again.get(turn.id) ?? old.get(turn.id)).filter(Boolean)
}
/** Judge every row that was judged against the labels (rows carried over from an older result may have an expectation that counted a failed call as 'none'; it is recomputed). */
export function judgeRows(rows, labels) {
  for (const row of rows) {
    if (row.status === 'not_judged' || needsRerun(row)) delete row.expected
    else if (labels?.has(row.id)) row.expected = { ...labels.get(row.id), ...judgeAgainstLabel(row, labels.get(row.id)) }
  }
  return rows
}

const bumpCount = (obj, key) => {
  const k = String(key)
  const next = (Object.hasOwn(obj, k) ? obj[k] : 0) + 1
  Object.defineProperty(obj, k, { value: next, enumerable: true, writable: true, configurable: true })
}
export function summarize(rows) {
  const byLabel = {}, byStatus = {}
  for (const row of rows) { bumpCount(byStatus, row.status); if (row.status !== 'not_judged' && row.status !== 'wrapper_only') bumpCount(byLabel, row.label ?? 'none') }
  const notJudged = rows.filter(row => row.status === 'not_judged').length
  const wrapperOnly = rows.filter(row => row.status === 'wrapper_only').length
  const retries = rows.reduce((sum, row) => sum + (row.retries ?? 0), 0)
  const judged = rows.filter(row => row.expected && row.status !== 'not_judged')
  const right = judged.filter(row => row.expected.verdict === 'right').length
  const calls = rows.reduce((sum, row) => sum + (row.calls?.filter(call => !call.error || call.error !== 'dry').length ?? 0), 0)
  return { turns: rows.length, notJudged, ...(wrapperOnly ? { wrapperOnly } : {}), retries, byLabel, byStatus, calls, judged: judged.length, right, wrong: judged.length - right,
    labelOnlyWrong: judged.filter(row => row.expected.label === 'wrong').length, subjectWrong: judged.filter(row => row.expected.subject === 'wrong').length }
}
