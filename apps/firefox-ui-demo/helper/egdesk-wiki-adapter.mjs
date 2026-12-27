import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { candidatesFromOntologyGraph } from './egdesk-context-setup.mjs'
import { isOwnedAndPrivate } from './egdesk-private-files.mjs'
import { openPrivateJsonStore } from './egdesk-private-json-store.mjs'
import { assertPatchedSqliteRuntime } from './egdesk-sqlite-runtime.mjs'
import { LINK_TYPES, PROVENANCE_BASES, PROVENANCE_KINDS, TIME_SLICES, buildWiki, countAuthorizedOverflow, record } from './egdesk-wiki-reconstruction.mjs'
import { createWikiWriter, mergeSpeechLabels } from './egdesk-turn-memory.mjs'

// The llm-wiki ADAPTER: maps the stores the product already has into wiki pages and typed links, once per turn, in memory.
//   ontology graph      -> pages with the graph's own edges (and snapshot continuations) as typed links
//   Board / selected    -> pages from the candidates this run may read (their own mayRead guard)
//   speech records      -> utterance pages, with the isolated speech labels where they were installed
//   conversation pairs  -> pages from completed pairs of the session topic store, linked by its parent/needs graph
//   written pages       -> the only thing this module persists: what the write path accepted
// Rules: no second copy of raw content where a stable reference to the existing store will do (ref + contentKey from that
// store, the body is read for this turn only); every page keeps the permission it had in its own store (mayRead, scope);
// the revision of a page comes from its store, so receipts notice a change. Nothing here calls a model.

const MAX = Object.freeze({ ontology: 120, candidates: 40, speech: 12, topic: 24, written: 100, body: 2400 })
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
const sha = text => createHash('sha256').update(String(text)).digest('hex')
const sha12 = text => sha(text).slice(0, 12)
export const safeId = id => (typeof id === 'string' && SAFE_ID.test(id) ? id : `x/${sha12(id)}`)
const clip = (text, n) => (text.length > n ? text.slice(0, n) : text)
const iso = ms => (Number.isFinite(ms) ? new Date(ms).toISOString() : null)
const statusOfCandidate = status => (typeof status !== 'string' ? 'unknown' : /plan|draft|propos/i.test(status) ? 'plan' : /done|complete|observ|current|live/i.test(status) ? 'done' : 'unknown')
const REVISION_OK = /^[A-Za-z0-9._-]{1,40}$/

// ---- mappers: each returns raw page objects for buildWiki ----

/** Candidates (ontology graph via candidatesFromOntologyGraph, Board, selected sources) -> pages. Bodies are read now, for this turn. */
// Least privilege: a Board's items are readable only inside that Board's contexts (scope `board:<id>`), a source the person selected for
// this message only in this DM, and the ontology graph is workspace-wide (no scope), as it already is for the decision catalog.
const candidateScope = (c, dmScope) => (/^board:/.test(c.id) ? c.id : /^selected:/.test(c.id) ? dmScope : null)

export async function pagesFromCandidates(candidates, { max = MAX.candidates, skip = () => false, dmScope = null, scope = null, onWindowDrop = null } = {}) {
  const out = [], overflow = []
  for (const c of Array.isArray(candidates) ? candidates : []) {
    if (!record(c) || typeof c.id !== 'string' || /^(memory-|conversation:)/.test(c.id) || skip(c)) continue
    if (out.length >= max) {
      if (!onWindowDrop) break
      const hasContent = typeof c.loadText === 'function' || (typeof c.summary === 'string' && c.summary.trim() !== '') || String(c.title ?? '').trim() !== ''
      if (hasContent) overflow.push(c)
      continue
    }
    let body = ''
    try {
      if (typeof c.loadText === 'function') { const loaded = await c.loadText(); if (typeof loaded === 'string') body = loaded }
      if (!body.trim() && typeof c.summary === 'string') body = c.summary
    } catch { body = typeof c.summary === 'string' ? c.summary : '' }
    body = clip(body.trim() || String(c.title ?? ''), MAX.body)
    if (!body.trim()) continue
    const mayRead = typeof c.mayRead === 'function' ? c.mayRead : null
    out.push({ id: safeId(c.id), title: String(c.title ?? c.id), body, revision: sha12(`${c.title}\u0000${body}`),
      // time.at: the date the record itself gives (candidatesFromOntologyGraph passes it only when recorded); the status as the record gives it.
      time: { slice: TIME_SLICES.includes(c.timeSlice) ? c.timeSlice : 'unknown', ...(typeof c.at === 'string' && !Number.isNaN(Date.parse(c.at)) ? { at: c.at } : {}) }, provenance: { kind: 'document' }, status: statusOfCandidate(c.status), scope: candidateScope(c, dmScope),
      ...(typeof c.sourceRef === 'string' && c.sourceRef ? { ref: c.sourceRef } : {}), ...(mayRead ? { mayRead } : {}),
      links: (Array.isArray(c.links) ? c.links : []).map(l => ({ type: l.type, to: safeId(l.to) })) })
  }
  if (onWindowDrop && overflow.length) {
    const dropped = countAuthorizedOverflow(overflow, new Set(out.map(p => p.id)), {
      idOf: c => safeId(c.id),
      pageOf: c => ({ scope: candidateScope(c, dmScope) ?? (typeof c.scope === 'string' ? c.scope : null), mayRead: typeof c.mayRead === 'function' ? c.mayRead : null }),
      scope,
    })
    if (dropped > 0) onWindowDrop(dropped)
  }
  return out
}

// Existing ontology read-policy options only (never agentScope: turn wiki stays common-only until lower mode is confirmed).
function ontologyReadOptions(options) {
  if (!record(options)) return {}
  return {
    ...(options.selfSkip === true ? { selfSkip: true } : {}),
    ...(options.snapshotParts === true ? { snapshotParts: true } : {}),
    ...(options.conflictRead === true ? { conflictRead: true } : {}),
  }
}

export const pagesFromOntologyGraph = (graph, options = {}) => {
  const read = ontologyReadOptions(options)
  const candidates = Object.keys(read).length ? candidatesFromOntologyGraph(graph, read) : candidatesFromOntologyGraph(graph)
  return pagesFromCandidates(candidates, { max: MAX.ontology, ...options })
}

/**
 * Speech records (the consenting DM's recent utterances, already verified against the chat store by the runtime) -> utterance pages.
 * record: { localMessageId, role, quote, spokenAt (ISO), sequence, hash, interpretations: [{ source, form, time }] }
 * The time slice and basis come only from labels that were installed (isolated axes above their bars); nothing is guessed.
 */
export function pagesFromSpeechRecords(records, { scope, mayRead = null, max = MAX.speech, allowedScope = null, onWindowDrop = null } = {}) {
  const valid = (Array.isArray(records) ? records : []).filter(r => record(r) && typeof r.localMessageId === 'string' && typeof r.quote === 'string' && r.quote.trim())
  const list = valid.slice(-max)
  if (onWindowDrop && valid.length > max) {
    const dropped = countAuthorizedOverflow(valid.slice(0, valid.length - max), new Set(list.map(r => safeId(`speech/${r.localMessageId}`))), {
      idOf: r => safeId(`speech/${r.localMessageId}`), pageOf: () => ({ scope: scope ?? null, mayRead }), scope: allowedScope,
    })
    if (dropped > 0) onWindowDrop(dropped)
  }
  const out = []
  let previous = null
  for (const r of list) {
    const user = r.role === 'user'
    const label = user ? mergeSpeechLabels(Array.isArray(r.interpretations) ? r.interpretations : []) : null
    const attrs = label ? label.record : null
    const id = safeId(`speech/${r.localMessageId}`)
    out.push({ id, title: clip(r.quote.replace(/\s+/g, ' ').trim(), 40), body: clip(r.quote, MAX.body), revision: `s${Number.isSafeInteger(r.sequence) ? r.sequence : sha12(r.quote)}`,
      time: { slice: attrs && ['past', 'present', 'planned', 'hypothetical'].includes(attrs.slice) ? attrs.slice : 'unknown' },
      provenance: { kind: attrs?.provenance.kind ?? 'utterance', by: user ? 'user' : 'Agent', ...(attrs?.provenance.basis && PROVENANCE_BASES.includes(attrs.provenance.basis) ? { basis: attrs.provenance.basis } : {}) },
      status: attrs && (attrs.status === 'plan' || attrs.status === 'done') ? attrs.status : 'unknown', scope, ...(typeof r.spokenAt === 'string' ? { spokenAt: r.spokenAt } : {}),
      ref: `chat-message:${r.localMessageId}`, ...(typeof r.hash === 'string' ? { contentKey: `h:${r.hash.slice(0, 40)}` } : {}), ...(mayRead ? { mayRead } : {}),
      links: previous ? [{ type: 'follows_from', to: previous }] : [] })
    previous = id
  }
  return out
}

/** Completed conversation pairs of the session topic store -> pages, linked by that store's own parent / topic / needs graph. */
export function pagesFromTopicTurns(turns, { scope, mayRead = null, max = MAX.topic, allowedScope = null, onWindowDrop = null } = {}) {
  const valid = (Array.isArray(turns) ? turns : []).filter(t => record(t) && typeof t.key === 'string' && typeof t.userText === 'string' && typeof t.assistantText === 'string')
  const list = valid.slice(-max)
  if (onWindowDrop && valid.length > max) {
    const dropped = countAuthorizedOverflow(valid.slice(0, valid.length - max), new Set(list.map(t => safeId(`topic/${t.key}`))), {
      idOf: t => safeId(`topic/${t.key}`), pageOf: () => ({ scope: scope ?? null, mayRead }), scope: allowedScope,
    })
    if (dropped > 0) onWindowDrop(dropped)
  }
  const known = new Set(list.map(t => t.key))
  return list.map(t => {
    const links = []
    if (typeof t.parent === 'string' && known.has(t.parent)) links.push({ type: 'follows_from', to: safeId(`topic/${t.parent}`) })
    if (typeof t.topic === 'string' && t.topic !== t.key && known.has(t.topic)) links.push({ type: 'same_task', to: safeId(`topic/${t.topic}`) })
    for (const need of Array.isArray(t.needs) ? t.needs : []) if (known.has(need) && need !== t.key) links.push({ type: 'refers_to', to: safeId(`topic/${need}`) })
    const body = clip(`User: ${t.userText}\nAgent: ${t.assistantText}`, MAX.body)
    return { id: safeId(`topic/${t.key}`), title: clip(t.userText.replace(/\s+/g, ' ').trim(), 40), body,
      revision: Number.isSafeInteger(t.seq) ? `s${t.seq}` : sha12(body), time: { slice: 'unknown' }, provenance: { kind: 'utterance', by: 'user+Agent' }, status: 'unknown', scope,
      ...(typeof t.spokenAt === 'string' ? { spokenAt: t.spokenAt } : {}), ref: `chat-pair:${t.key}`,
      ...(typeof t.userHash === 'string' && typeof t.assistantHash === 'string' ? { contentKey: `t:${t.userHash.slice(0, 16)}:${t.assistantHash.slice(0, 16)}` } : {}), ...(mayRead ? { mayRead } : {}), links }
  })
}

// ---- the persistent store: only what the write path accepted ----

const WRITES_FILE = 'egdesk-wiki-writes.json'
const WRITES_LIMITS = Object.freeze({ pages: 200, readings: 200, bytes: 256 * 1024, body: 2000 })
const READING_STATES = new Set(['pending', 'accepted', 'rejected']) // rejected: the person objected; the pending reading it answers is withdrawn
const STATUSES = new Set(['plan', 'done', 'superseded']) // what a stored reading may say (superseded: a correction was reported)
const SOURCE_STATUSES = new Set(['plan', 'done', 'unknown'])
const SLICE_SET = new Set(['past', 'present', 'planned', 'hypothetical'])
const KIND_SET = new Set(PROVENANCE_KINDS)

function storedPage(raw) {
  if (!record(raw) || typeof raw.id !== 'string' || !SAFE_ID.test(raw.id) || typeof raw.title !== 'string' || !raw.title.trim()) return null
  const hasBody = typeof raw.body === 'string' && raw.body.trim(), hasRef = typeof raw.ref === 'string' && raw.ref.trim()
  if (!hasBody && !hasRef) return null
  if (!REVISION_OK.test(String(raw.revision ?? '')) || !SLICE_SET.has(raw.time?.slice) || !KIND_SET.has(raw.provenance?.kind)) return null
  return { id: raw.id, title: clip(raw.title, 160), ...(hasBody && !hasRef ? { body: clip(raw.body, WRITES_LIMITS.body) } : {}), ...(hasRef ? { ref: clip(raw.ref, 300) } : {}),
    revision: String(raw.revision), time: { slice: raw.time.slice, ...(typeof raw.time.at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw.time.at) && !Number.isNaN(Date.parse(raw.time.at)) ? { at: raw.time.at } : {}) },
    provenance: { kind: raw.provenance.kind, ...(typeof raw.provenance.by === 'string' ? { by: clip(raw.provenance.by, 60) } : {}), ...(PROVENANCE_BASES.includes(raw.provenance.basis) ? { basis: raw.provenance.basis } : {}) },
    status: SOURCE_STATUSES.has(raw.status) ? raw.status : 'unknown', scope: typeof raw.scope === 'string' ? raw.scope : null,
    ...(typeof raw.spokenAt === 'string' && !Number.isNaN(Date.parse(raw.spokenAt)) ? { spokenAt: raw.spokenAt } : {}),
    // The chat message this page pointed to was deleted with its conversation: a text-less pointer stays (L2 c18). Internal state only.
    ...(raw.sourceDeleted === true && hasRef && !hasBody ? { sourceDeleted: true } : {}),
    links: (Array.isArray(raw.links) ? raw.links : []).filter(l => record(l) && Object.hasOwn(LINK_TYPES, l.type) && typeof l.to === 'string' && SAFE_ID.test(l.to)).slice(0, 16).map(l => ({ type: l.type, to: l.to })) }
}
const FROM_OK = value => typeof value === 'string' && value.length > 0 && value.length <= 200
function storedReading(raw) {
  if (!record(raw) || typeof raw.pageId !== 'string' || !SAFE_ID.test(raw.pageId) || !REVISION_OK.test(String(raw.sourceRevision ?? '')) || !record(raw.reading) ||
      !STATUSES.has(raw.reading.status) || !READING_STATES.has(raw.reading.state)) return null
  // from: the local conversation a pending reading was heard in (beside the reading, never shown on a page; see withdrawPendingFrom).
  return { pageId: raw.pageId, sourceRevision: String(raw.sourceRevision), ...(raw.reading.state === 'pending' && FROM_OK(raw.from) ? { from: raw.from } : {}), reading: { status: raw.reading.status, state: raw.reading.state,
    basis: PROVENANCE_BASES.includes(raw.reading.basis) ? raw.reading.basis : null,
    ...(typeof raw.reading.spokenAt === 'string' && !Number.isNaN(Date.parse(raw.reading.spokenAt)) ? { spokenAt: raw.reading.spokenAt } : {}),
    ...(typeof raw.reading.confirmedAt === 'string' && !Number.isNaN(Date.parse(raw.reading.confirmedAt)) ? { confirmedAt: raw.reading.confirmedAt } : {}),
    ...(typeof raw.reading.rejectedAt === 'string' && !Number.isNaN(Date.parse(raw.reading.rejectedAt)) ? { rejectedAt: raw.reading.rejectedAt } : {}) } }
}
const normalizeWrites = data => ({ pages: (Array.isArray(data?.pages) ? data.pages : []).map(storedPage).filter(Boolean).slice(-WRITES_LIMITS.pages),
  readings: (Array.isArray(data?.readings) ? data.readings : []).map(storedReading).filter(Boolean).slice(-WRITES_LIMITS.readings) })

/** openWikiWrites({ dataDir }) -> { status, read(), apply(change) -> true|throws }. Bounded, 0600, never exported. */
export function openWikiWrites({ dataDir, log, now } = {}) {
  const store = openPrivateJsonStore({ dataDir, file: WRITES_FILE, version: 1, maxBytes: WRITES_LIMITS.bytes, empty: () => ({ pages: [], readings: [] }), normalize: normalizeWrites, log, now })
  return Object.freeze({
    get status() { return store.status },
    read: () => store.data,
    // Throws when nothing was kept, so the writer leaves the wiki unchanged.
    apply(change) {
      const data = store.data
      if (change?.kind === 'page') {
        // A page that only references the chat store keeps neither the words nor a title cut from them.
        const page = storedPage(change.viaRef ? { ...change.page, body: undefined, title: 'referenced utterance' } : change.page)
        if (!page) throw new Error('page not storable')
        data.pages = [...data.pages.filter(p => p.id !== page.id), page]
      } else if (change?.kind === 'reading') {
        const entry = storedReading({ pageId: change.pageId, sourceRevision: change.sourceRevision, reading: change.reading, from: change.from })
        if (!entry) throw new Error('reading not storable')
        data.readings = [...data.readings, entry]
      } else throw new Error('unknown change')
      while (true) { // trim to the limits; the store itself refuses anything over its byte cap
        if (store.save(data)) return true
        if (data.pages.length > 1) data.pages.shift(); else if (data.readings.length > 1) data.readings.shift(); else throw new Error('store full or unavailable')
      }
    },
    // The person deleted these conversations (L2 c17, owner decision): a reading heard there and still pending can only be confirmed in that
    // conversation and is not memory yet, so it is withdrawn (removed from the store). Accepted or rejected readings, pages and promoted
    // records stay. A pending reading stored before c17 has no conversation and is not touched. Returns how many were withdrawn.
    // The person deleted a conversation (L2 c18, owner decision): memory in its conversation-temporary scope (pages written with that
    // scope, and readings on them) is deleted with it. A page of another scope whose only source was a message of that conversation keeps
    // a text-less pointer marked sourceDeleted. Board, Agent, personal and organisation scopes stay. Returns { pages, readings, pointers }.
    forgetConversation({ scope, messageRefs = [] } = {}) {
      const data = store.data, refs = new Set((Array.isArray(messageRefs) ? messageRefs : []).filter(ref => typeof ref === 'string' && ref))
      if (typeof scope !== 'string' || !scope) return { pages: 0, readings: 0, pointers: 0 }
      const gone = new Set(data.pages.filter(p => p.scope === scope).map(p => p.id))
      let pointers = 0
      const pages = data.pages.filter(p => !gone.has(p.id)).map(p => {
        if (!p.body && p.ref && refs.has(p.ref) && p.sourceDeleted !== true) { pointers++; return { ...p, sourceDeleted: true } }
        return p
      })
      const readings = data.readings.filter(entry => !gone.has(entry.pageId))
      const out = { pages: gone.size, readings: data.readings.length - readings.length, pointers }
      if (!out.pages && !out.readings && !pointers) return out
      if (!store.save({ ...data, pages, readings })) throw new Error('store unavailable')
      return out
    },
    withdrawPendingFrom(conversationKeys) {
      const keys = new Set((Array.isArray(conversationKeys) ? conversationKeys : []).filter(FROM_OK))
      const data = store.data
      const answered = (entry, i) => data.readings.slice(i + 1).some(later => later.pageId === entry.pageId && later.reading.state !== 'pending' &&
        later.reading.status === entry.reading.status && (later.reading.spokenAt ?? null) === (entry.reading.spokenAt ?? null))
      const drop = data.readings.map((entry, i) => entry.reading.state === 'pending' && keys.has(entry.from) && !answered(entry, i))
      const n = drop.filter(Boolean).length
      if (!n) return 0
      if (!store.save({ ...data, readings: data.readings.filter((_, i) => !drop[i]) })) throw new Error('store unavailable')
      return n
    },
  })
}

// Written reading overlay: a reading belongs to the exact source revision it was made against. A page whose source changed since
// is not decorated with a stale reading. Accepted readings override the status; pending ones are shown beside it.
export function overlayWrites(rawPages, written) {
  const byId = new Map(rawPages.map(p => [p.id, p]))
  const counts = new Map()
  for (const entry of written.readings) {
    const page = byId.get(entry.pageId)
    if (!page || page.revision !== entry.sourceRevision) continue
    const same = r => r.state === 'pending' && r.status === entry.reading.status && (r.spokenAt ?? null) === (entry.reading.spokenAt ?? null)
    // An accepted reading (the person's own later confirmation) replaces the pending reading it came from; so does a rejected one
    // (the person objected), which changes no status.
    page.statusReadings = [...(page.statusReadings ?? []).filter(r => entry.reading.state === 'pending' || !same(r)), entry.reading]
    if (entry.reading.state === 'accepted') page.status = entry.reading.status
    counts.set(page.id, (counts.get(page.id) ?? 0) + 1)
  }
  for (const [id, n] of counts) byId.get(id).revision = `${byId.get(id).revision}.r${n}`
  return rawPages
}

/**
 * createWikiAdapter({ writes?, now? }) -> { snapshot(input) -> Promise<wiki>, scopeFor(context), writerFor(wiki, options) }
 * snapshot({ context, graph, candidates, speechRecords, topicTurns, speechGuard, topicGuard }) — every part is optional; a part that
 * is missing or fails only means fewer pages. Returns the wiki (and wiki.adapter holds per-source counts for the receipt).
 */
export function createWikiAdapter({ writes = null } = {}) {
  const scopeKey = context => (typeof context?.clientThreadId === 'string' && context.clientThreadId ? `dm:${context.clientThreadId}` : null)
  return {
    // This DM, plus the Board the message is sent from (when there is one). No other Board, no other DM.
    scopeFor(context, body = null) {
      const key = scopeKey(context), board = typeof body?.boardId === 'string' && body.boardId.trim() ? body.boardId : null
      return { allowedScopes: [...(key ? [key] : []), ...(board ? [`board:${board}`, 'board:current'] : [])], writeScope: key }
    },
    async snapshot({ context = null, body = null, graph = null, candidates = [], speechRecords = null, topicTurns = null, speechGuard = null, topicGuard = null, ontologyRead = null } = {}) {
      const scope = scopeKey(context), allowedScope = this.scopeFor(context, body), counts = {}
      const sourceWindow = { ontology: 0, candidates: 0, speech: 0, topic: 0, written: 0 }
      const take = async (name, read) => { try { const list = await read(); counts[name] = list.length; return list } catch { counts[name] = -1; return [] } }
      const read = ontologyReadOptions(ontologyRead)
      const ontology = graph ? await take('ontology', () => pagesFromOntologyGraph(graph, { ...read, scope: allowedScope, onWindowDrop: n => { sourceWindow.ontology += n } })) : []
      const boards = await take('candidates', () => pagesFromCandidates(candidates, { dmScope: scope, scope: allowedScope, onWindowDrop: n => { sourceWindow.candidates += n } }))
      const speech = speechRecords && scope ? await take('speech', async () => pagesFromSpeechRecords(await speechRecords(), { scope, mayRead: speechGuard, allowedScope, onWindowDrop: n => { sourceWindow.speech += n } })) : []
      const topic = topicTurns && scope ? await take('topic', async () => pagesFromTopicTurns(await topicTurns(), { scope, mayRead: topicGuard, allowedScope, onWindowDrop: n => { sourceWindow.topic += n } })) : []
      let raw = [...ontology, ...boards, ...speech, ...topic]
      let written = { pages: [], readings: [] }
      try { written = writes ? writes.read() : written } catch { /* a broken store only means no written pages */ }
      // Written pages: a body-less page keeps a reference into the chat store and exists only while that reference still resolves for this caller.
      const resolvable = new Map(speech.map(p => [p.ref, p]))
      const pages = [], replaced = new Map()
      for (const p of written.pages) {
        if (p.scope && p.scope !== scope) continue
        if (p.body) { pages.push({ ...p, body: p.body }); continue }
        const source = resolvable.get(p.ref)
        if (!source) continue
        // The written page IS that utterance (same words, by reference) with what was recorded about it. One page, not two: the bare
        // utterance page gives way, and its place in the conversation chain (its links, and links to it) moves to the written page.
        const first = !replaced.has(source.id)
        if (first) replaced.set(source.id, p.id)
        pages.push({ ...p, title: source.title, body: source.body, contentKey: source.contentKey, mayRead: source.mayRead,
          links: [...(Array.isArray(p.links) ? p.links : []), ...(first ? source.links ?? [] : [])] })
      }
      if (replaced.size) {
        const moved = link => (replaced.has(link.to) ? { ...link, to: replaced.get(link.to) } : link)
        raw = raw.filter(p => !replaced.has(p.id)).map(p => (Array.isArray(p.links) && p.links.some(l => replaced.has(l.to)) ? { ...p, links: p.links.map(moved) } : p))
        for (const p of pages) if (Array.isArray(p.links)) p.links = p.links.map(moved).filter(l => l.to !== p.id)
      }
      const keptWritten = pages.slice(-MAX.written)
      if (pages.length > MAX.written) {
        sourceWindow.written = countAuthorizedOverflow(pages.slice(0, pages.length - MAX.written), new Set(keptWritten.map(p => p.id)), { idOf: p => p.id, scope: allowedScope })
      }
      counts.written = pages.length
      raw = overlayWrites([...raw, ...keptWritten], written)
      const wiki = buildWiki(raw, { maxPages: 400, scope: allowedScope, sourceWindow })
      wiki.adapter = { counts, dropped: wiki.warnings }
      return wiki
    },
    // The write path for a snapshot: persists what it accepts (a reference instead of a copy where the words already live in the chat store).
    // acceptStatus is not offered: no policy callback promotes a reading (see createWikiWriter.promote).
    // A deleted conversation's readings that are still pending are withdrawn from the store (openWikiWrites.withdrawPendingFrom). Count.
    withdrawPendingFrom: conversationKeys => writes?.withdrawPendingFrom?.(conversationKeys) ?? 0,
    // A deleted conversation's conversation-temporary memory (scope dm:<clientThreadId>) goes; see openWikiWrites.forgetConversation.
    forgetConversation: ({ clientThreadId, messageRefs = [] } = {}) => {
      const scope = scopeKey({ clientThreadId })
      return scope && writes?.forgetConversation ? writes.forgetConversation({ scope, messageRefs }) : { pages: 0, readings: 0, pointers: 0 }
    },
    writerFor(wiki, { enabled = false, canWrite = () => false, idFor = null } = {}) {
      return createWikiWriter(wiki, { enabled, canWrite, idFor, persist: writes ? change => writes.apply(change) : null })
    },
  }
}

// ---- W0/W1/W2/W3/W4/W5 minimal storage, list-first retrieval, health/supersede/expiry, inspect/correct/forget, and explicit org-share isolation contract (first slices, isolated / unwired) ----
// Personal local SQLite store explicitly injected with { dbPath, agentId }.
// Not connected to production turn calls, egdesk-event-bus.mjs, or openWikiWrites (egdesk-wiki-writes.json).
// Guarantees: per-Agent isolation (independent same-title/eventId/sourceRef preservation, 0 cross-Agent leakage),
// no silent FIFO page eviction (archive state instead), content-bearing event registration with idempotency,
// cross-Board Stage 1 list-first metadata retrieval (no body/payload dump) + Stage 2 selective cite/read,
// non-destructive supersede chains (supersededBy + status history), expiresAt / expireOverdue handling,
// read-only auditWikiHealth inspection, read-only inspectWikiEntry detail/history/expiry inspection,
// explicit-reason correctPage superseding, permanent transactional forgetWikiEntry deletion with link and org-share cleanup,
// private-by-default isolation (0 automatic org sharing, 0 external transport, 0 auto-promotion),
// explicit owner-only shareWikiEntryToOrg with approvedBy, immediate revokeOrgShare, strict orgId boundary isolation in listOrgSharedIndex,
// and no automatic import or promotion of upper-mode DM pages/assets.

export const AGENT_WIKI_SCHEMA_VERSION = 1
const MAX_EPOCH_MS = 8.64e15
const isValidEpochMs = ms => typeof ms === 'number' && Number.isFinite(ms) && Math.abs(ms) <= MAX_EPOCH_MS
const safeIso = ms => (isValidEpochMs(ms) ? new Date(ms).toISOString() : null)
const nfc = value => (typeof value === 'string' ? value.normalize('NFC') : '')
export const AGENT_WIKI_EVENT_KINDS = Object.freeze(['file', 'page', 'command', 'utterance', 'procedure', 'task', 'seed', 'board', 'card', 'note'])
const AGENT_ID_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/
const ORG_ID_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/
const AGENT_WIKI_KINDS = new Set(['entity', 'topic', 'event', 'decision', 'todo', 'answer', 'note'])
const AGENT_WIKI_EVENT_KIND_SET = new Set(AGENT_WIKI_EVENT_KINDS)
const AGENT_WIKI_INDEX_TYPES = Object.freeze(['page', 'event'])
const AGENT_WIKI_INDEX_TYPE_SET = new Set(AGENT_WIKI_INDEX_TYPES)
const AGENT_WIKI_STATES = new Set(['active', 'archived'])
const AGENT_WIKI_STATUSES = new Set(['plan', 'done', 'superseded', 'unknown'])
const AGENT_WIKI_MAX_TITLE = 160
const AGENT_WIKI_MAX_SUMMARY = 400
const AGENT_WIKI_MAX_BODY = 64 * 1024
const AGENT_WIKI_MAX_SOURCE_REF = 300
const AGENT_WIKI_MAX_IDEMPOTENCY_KEY = 200
const AGENT_WIKI_MAX_PAYLOAD_BYTES = 64 * 1024
const AGENT_WIKI_MAX_PAGE_LINKS = 32
const AGENT_WIKI_MAX_CITE_BATCH = 100
const AGENT_WIKI_MAX_CORRECTION_REASON = 400
const AGENT_WIKI_MAX_CORRECTED_BY = 60
const AGENT_WIKI_MAX_APPROVED_BY = 60
const AGENT_WIKI_MAX_SHARE_REASON = 400
const AGENT_WIKI_MAX_HISTORY_DEPTH = 256
const AGENT_WIKI_REQUIRED_TABLES = ['agent_wiki_meta', 'agent_wiki_pages']
const UPPER_REF_RE = /^(chat-message|chat-pair):/
const UPPER_ID_RE = /^(speech|topic|browser-task)\//
const UPPER_BOARD_RE = /^(dm|chat-message|chat-pair):/
const EVENT_CONTROL_RE = /[\u0000-\u001f\u007f]/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}/
const AGENT_WIKI_EVENTS_DDL = `
    CREATE TABLE IF NOT EXISTS agent_wiki_events (
      agent_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('file','page','command','utterance','procedure','task','seed','board','card','note')),
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      body TEXT NOT NULL,
      source_ref TEXT,
      board_id TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      page_links_json TEXT NOT NULL DEFAULT '[]',
      occurred_at TEXT NOT NULL,
      registered_at TEXT NOT NULL,
      expires_at TEXT,
      scope TEXT NOT NULL,
      ownership TEXT NOT NULL DEFAULT 'personal' CHECK (ownership = 'personal'),
      provenance_json TEXT NOT NULL,
      PRIMARY KEY (agent_id, event_id),
      UNIQUE (agent_id, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_occurred ON agent_wiki_events (agent_id, occurred_at, event_id);
    CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_source_ref ON agent_wiki_events (agent_id, source_ref);
    CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_board ON agent_wiki_events (agent_id, board_id, occurred_at, event_id);
    CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_expires ON agent_wiki_events (agent_id, expires_at, event_id);`
const AGENT_WIKI_ORG_SHARES_DDL = `
    CREATE TABLE IF NOT EXISTS agent_wiki_org_shares (
      org_id TEXT NOT NULL,
      owner_agent_id TEXT NOT NULL,
      item_type TEXT NOT NULL CHECK (item_type IN ('page', 'event')),
      item_id TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      share_reason TEXT,
      shared_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (org_id, owner_agent_id, item_type, item_id)
    );
    CREATE INDEX IF NOT EXISTS agent_wiki_org_shares_org ON agent_wiki_org_shares (org_id, shared_at, owner_agent_id, item_type, item_id);
    CREATE INDEX IF NOT EXISTS agent_wiki_org_shares_owner_item ON agent_wiki_org_shares (owner_agent_id, item_type, item_id);`

function agentWikiError(code, message) {
  return Object.assign(new Error(message), { code })
}

const AGENT_WIKI_WAL_WAIT = new Int32Array(new SharedArrayBuffer(4))

function enableAgentWikiWal(db) {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      const current = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? '').toLowerCase()
      if (current === 'wal') return 'wal'
      const next = String(db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode ?? '').toLowerCase()
      if (next === 'wal') return 'wal'
    } catch (error) {
      const busy = error?.errcode === 5 || error?.errcode === 6
        || (error?.code === 'ERR_SQLITE_ERROR' && /database (?:table )?is locked/i.test(error?.message || ''))
      if (!busy || attempt === 24) throw error
    }
    if (attempt < 24) {
      Atomics.wait(AGENT_WIKI_WAL_WAIT, 0, 0, Math.min(80, 8 * (attempt + 1)) + Math.floor(Math.random() * 6))
    }
  }
  return String(db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? '').toLowerCase()
}

// Imported here, not at the top: the code above W0 is pinned byte for byte.
import { spawn } from 'node:child_process'

// The full check reads the whole file: seconds on a store of 100k events. Up to
// this size it still runs while the store opens; above it, a separate process
// does it. Not a worker thread: Node cannot leave one in the middle of a check,
// so quitting would wait for it.
const AGENT_WIKI_CHECK_HERE_BYTES = 2 * 1024 * 1024
const AGENT_WIKI_CHECK_BAD = 3
const AGENT_WIKI_CHECKER = `const { DatabaseSync } = require('node:sqlite')
const db = new DatabaseSync(process.argv[1], { readOnly: true })
process.exitCode = db.prepare('PRAGMA quick_check').get().quick_check === 'ok' ? 0 : ${AGENT_WIKI_CHECK_BAD}
db.close()`
// Stores found damaged by a separate check: the next open checks before it writes.
const agentWikiDamagedFiles = new Set()

function agentWikiCorrupt() {
  return agentWikiError('AGENT_WIKI_CORRUPT', 'Agent wiki database failed integrity check; it was not reset')
}

function checkAgentWikiDb(db) {
  if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw agentWikiCorrupt()
}

function agentWikiBytes(filename) {
  let bytes = 0
  for (const suffix of ['', '-wal']) try { bytes += lstatSync(`${filename}${suffix}`).size } catch { /* no such file */ }
  return bytes
}

/**
 * Checks an open store in a separate process with its own read-only connection.
 * onDamaged(error) is called at most once. Without a clear answer the check runs
 * here, slow but certain. Returns a function that ends a check still running.
 */
function checkAgentWikiDbApart(db, filename, onDamaged) {
  let done = false
  const finish = answer => {
    if (done) return
    done = true
    let damage = null
    if (answer === AGENT_WIKI_CHECK_BAD) damage = agentWikiCorrupt()
    else if (answer !== 0) {
      try { checkAgentWikiDb(db) } catch (error) {
        damage = error?.code === 'AGENT_WIKI_CORRUPT' || [11, 26].includes(error?.errcode & 0xff) ? agentWikiCorrupt()
          : agentWikiError('AGENT_WIKI_OPEN_FAILED', 'Agent wiki database could not be checked; it was not reset')
      }
    }
    if (!damage) return
    agentWikiDamagedFiles.add(filename)
    onDamaged(damage)
  }
  let child
  try {
    const env = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}
    child = spawn(process.execPath, ['--no-warnings', '-e', AGENT_WIKI_CHECKER, filename], { stdio: 'ignore', windowsHide: true, env })
  } catch { finish(null); return () => {} }
  child.once('error', () => finish(null))
  child.once('exit', code => finish(code))
  child.unref()
  return () => {
    if (done) return
    done = true
    try { child.kill('SIGKILL') } catch { /* already gone */ }
  }
}

// Returns whether the full check is still to be made (checkAgentWikiDbApart).
function initializeAgentWikiDb(db, filename) {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;')
  if (enableAgentWikiWal(db) !== 'wal') {
    throw agentWikiError('AGENT_WIKI_OPEN_FAILED', 'WAL journal mode could not be enabled')
  }
  db.exec('PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=200; PRAGMA journal_size_limit=4194304;')
  if (db.prepare('PRAGMA synchronous').get().synchronous !== 2) {
    throw agentWikiError('AGENT_WIKI_OPEN_FAILED', 'FULL durability could not be enabled')
  }
  const checkApart = agentWikiBytes(filename) > AGENT_WIKI_CHECK_HERE_BYTES && !agentWikiDamagedFiles.has(filename)
  if (!checkApart) {
    checkAgentWikiDb(db)
    agentWikiDamagedFiles.delete(filename)
  }
  const upgradeExistingV1 = () => {
    const found = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name))
    if (AGENT_WIKI_REQUIRED_TABLES.some(name => !found.has(name))) {
      throw agentWikiError('AGENT_WIKI_CORRUPT', 'Agent wiki schema is incomplete; it was not reset')
    }
    const pageCols = new Set(db.prepare('PRAGMA table_info(agent_wiki_pages)').all().map(c => c.name))
    const eventCols = found.has('agent_wiki_events')
      ? new Set(db.prepare('PRAGMA table_info(agent_wiki_events)').all().map(c => c.name))
      : null
    const needsTables = !found.has('agent_wiki_events') || !found.has('agent_wiki_org_shares')
    const needsPageCols = ['summary', 'board_id', 'source_ref', 'superseded_by', 'superseded_at', 'correction_reason', 'corrected_at', 'corrected_by', 'expires_at'].some(c => !pageCols.has(c))
    const needsEventCols = eventCols !== null && (!eventCols.has('board_id') || !eventCols.has('expires_at'))
    if (!needsTables && !needsPageCols && !needsEventCols) return checkApart
    if (checkApart) checkAgentWikiDb(db) // never change the tables of an unchecked store
    db.exec('BEGIN IMMEDIATE')
    try {
      const lockedFound = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name))
      if (!lockedFound.has('agent_wiki_events')) db.exec(AGENT_WIKI_EVENTS_DDL)
      if (!lockedFound.has('agent_wiki_org_shares')) db.exec(AGENT_WIKI_ORG_SHARES_DDL)
      const lockedPageCols = new Set(db.prepare('PRAGMA table_info(agent_wiki_pages)').all().map(c => c.name))
      const lockedEventCols = new Set(db.prepare('PRAGMA table_info(agent_wiki_events)').all().map(c => c.name))
      const migrations = []
      if (!lockedPageCols.has('summary')) migrations.push('ALTER TABLE agent_wiki_pages ADD COLUMN summary TEXT;')
      if (!lockedPageCols.has('board_id')) migrations.push('ALTER TABLE agent_wiki_pages ADD COLUMN board_id TEXT;')
      if (!lockedPageCols.has('source_ref')) migrations.push('ALTER TABLE agent_wiki_pages ADD COLUMN source_ref TEXT;')
      if (!lockedPageCols.has('superseded_by')) migrations.push('ALTER TABLE agent_wiki_pages ADD COLUMN superseded_by TEXT;')
      if (!lockedPageCols.has('superseded_at')) migrations.push('ALTER TABLE agent_wiki_pages ADD COLUMN superseded_at TEXT;')
      if (!lockedPageCols.has('correction_reason')) migrations.push('ALTER TABLE agent_wiki_pages ADD COLUMN correction_reason TEXT;')
      if (!lockedPageCols.has('corrected_at')) migrations.push('ALTER TABLE agent_wiki_pages ADD COLUMN corrected_at TEXT;')
      if (!lockedPageCols.has('corrected_by')) migrations.push('ALTER TABLE agent_wiki_pages ADD COLUMN corrected_by TEXT;')
      if (!lockedPageCols.has('expires_at')) migrations.push('ALTER TABLE agent_wiki_pages ADD COLUMN expires_at TEXT;')
      if (!lockedEventCols.has('board_id')) migrations.push('ALTER TABLE agent_wiki_events ADD COLUMN board_id TEXT;')
      if (!lockedEventCols.has('expires_at')) migrations.push('ALTER TABLE agent_wiki_events ADD COLUMN expires_at TEXT;')
      if (migrations.length > 0) {
        db.exec(`${migrations.join('\n        ')}
        CREATE INDEX IF NOT EXISTS agent_wiki_pages_agent_board ON agent_wiki_pages (agent_id, board_id, updated_at, id);
        CREATE INDEX IF NOT EXISTS agent_wiki_pages_agent_superseded ON agent_wiki_pages (agent_id, superseded_by);
        CREATE INDEX IF NOT EXISTS agent_wiki_pages_agent_expires ON agent_wiki_pages (agent_id, expires_at, id);
        CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_board ON agent_wiki_events (agent_id, board_id, occurred_at, event_id);
        CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_expires ON agent_wiki_events (agent_id, expires_at, event_id);`)
      }
      db.exec('COMMIT')
      return false
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* preserve original error */ }
      throw error
    }
  }
  const version = db.prepare('PRAGMA user_version').get().user_version
  if (version === AGENT_WIKI_SCHEMA_VERSION) return upgradeExistingV1()
  if (version !== 0) {
    throw agentWikiError('AGENT_WIKI_UNSUPPORTED_VERSION', 'Existing database has an unsupported schema; it was not reset')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const currentVersion = db.prepare('PRAGMA user_version').get().user_version
    if (currentVersion === AGENT_WIKI_SCHEMA_VERSION) {
      db.exec('COMMIT')
      return upgradeExistingV1()
    }
    if (currentVersion !== 0 || db.prepare("SELECT name FROM sqlite_master WHERE type='table' LIMIT 1").get()) {
      throw agentWikiError('AGENT_WIKI_UNSUPPORTED_VERSION', 'Existing database has an unsupported schema; it was not reset')
    }
    db.exec(`
      CREATE TABLE agent_wiki_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE agent_wiki_pages (
        agent_id TEXT NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT,
        body TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('entity','topic','event','decision','todo','answer','note')),
        status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('plan','done','superseded','unknown')),
        time_slice TEXT NOT NULL DEFAULT 'unknown' CHECK (time_slice IN ('past','present','planned','hypothetical','unknown')),
        time_at TEXT,
        state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived')),
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
        scope TEXT NOT NULL,
        board_id TEXT,
        source_ref TEXT,
        ownership TEXT NOT NULL DEFAULT 'personal' CHECK (ownership = 'personal'),
        provenance_json TEXT NOT NULL,
        links_json TEXT NOT NULL DEFAULT '[]',
        superseded_by TEXT,
        superseded_at TEXT,
        correction_reason TEXT,
        corrected_at TEXT,
        corrected_by TEXT,
        expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (agent_id, id)
      );
      CREATE INDEX agent_wiki_pages_agent_title ON agent_wiki_pages (agent_id, title);
      CREATE INDEX agent_wiki_pages_agent_state ON agent_wiki_pages (agent_id, state, updated_at);
      CREATE INDEX agent_wiki_pages_agent_board ON agent_wiki_pages (agent_id, board_id, updated_at, id);
      CREATE INDEX agent_wiki_pages_agent_superseded ON agent_wiki_pages (agent_id, superseded_by);
      CREATE INDEX agent_wiki_pages_agent_expires ON agent_wiki_pages (agent_id, expires_at, id);${AGENT_WIKI_EVENTS_DDL}${AGENT_WIKI_ORG_SHARES_DDL}
      INSERT INTO agent_wiki_meta (key, value) VALUES ('contract', 'agent-wiki-w0-minimal');
      INSERT INTO agent_wiki_meta (key, value) VALUES ('schema_version', '${AGENT_WIKI_SCHEMA_VERSION}');
      PRAGMA user_version=${AGENT_WIKI_SCHEMA_VERSION};`)
    db.exec('COMMIT')
    return false
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* preserve original error */ }
    throw error
  }
}

function hydrateAgentWikiRow(row) {
  if (!row) return null
  let provenance = { kind: 'agent_note' }
  let links = []
  try {
    const parsedProv = JSON.parse(row.provenance_json)
    if (record(parsedProv)) provenance = parsedProv
  } catch { /* keep default */ }
  try {
    const parsedLinks = JSON.parse(row.links_json)
    if (Array.isArray(parsedLinks)) {
      links = parsedLinks.filter(l => record(l) && typeof l.type === 'string' && typeof l.to === 'string')
    }
  } catch { /* keep empty */ }
  return {
    agentId: row.agent_id,
    id: row.id,
    title: row.title,
    summary: row.summary ?? null,
    body: row.body,
    kind: row.kind,
    status: row.status,
    time: { slice: row.time_slice, ...(typeof row.time_at === 'string' && row.time_at ? { at: row.time_at } : {}) },
    state: row.state,
    revision: row.revision,
    scope: row.scope,
    boardId: row.board_id ?? null,
    sourceRef: row.source_ref ?? null,
    ownership: row.ownership,
    provenance,
    links,
    supersededBy: row.superseded_by ?? null,
    supersededAt: row.superseded_at ?? null,
    correctionReason: row.correction_reason ?? null,
    correctedAt: row.corrected_at ?? null,
    correctedBy: row.corrected_by ?? null,
    expiresAt: row.expires_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function hydrateAgentWikiEventRow(row) {
  if (!row) return null
  let payload = {}
  let pageLinks = []
  let provenance = { kind: 'agent_note' }
  try {
    const parsedPayload = JSON.parse(row.payload_json)
    if (record(parsedPayload)) payload = parsedPayload
  } catch { /* keep empty */ }
  try {
    const parsedLinks = JSON.parse(row.page_links_json)
    if (Array.isArray(parsedLinks)) {
      pageLinks = parsedLinks.filter(l => record(l) && typeof l.type === 'string' && typeof l.to === 'string')
    }
  } catch { /* keep empty */ }
  try {
    const parsedProv = JSON.parse(row.provenance_json)
    if (record(parsedProv)) provenance = parsedProv
  } catch { /* keep default */ }
  return {
    agentId: row.agent_id,
    eventId: row.event_id,
    idempotencyKey: row.idempotency_key,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    body: row.body,
    sourceRef: row.source_ref ?? null,
    boardId: row.board_id ?? null,
    payload,
    pageLinks,
    occurredAt: row.occurred_at,
    registeredAt: row.registered_at,
    expiresAt: row.expires_at ?? null,
    scope: row.scope,
    ownership: row.ownership,
    provenance,
  }
}

function hydrateAgentWikiPageIndexRow(row) {
  if (!row) return null
  return {
    itemType: 'page',
    id: row.id,
    pageId: row.id,
    kind: row.kind,
    title: row.title,
    summary: row.summary ?? null,
    boardId: row.board_id ?? null,
    sourceRef: row.source_ref ?? null,
    status: row.status,
    state: row.state,
    revision: row.revision,
    supersededBy: row.superseded_by ?? null,
    supersededAt: row.superseded_at ?? null,
    correctionReason: row.correction_reason ?? null,
    correctedAt: row.corrected_at ?? null,
    correctedBy: row.corrected_by ?? null,
    expiresAt: row.expires_at ?? null,
    updatedAt: row.updated_at,
  }
}

function hydrateAgentWikiEventIndexRow(row) {
  if (!row) return null
  return {
    itemType: 'event',
    id: row.event_id,
    eventId: row.event_id,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    boardId: row.board_id ?? null,
    sourceRef: row.source_ref ?? null,
    occurredAt: row.occurred_at,
    expiresAt: row.expires_at ?? null,
    updatedAt: row.registered_at,
  }
}

function hydrateOrgSharedPageIndexRow(row) {
  if (!row) return null
  return {
    ...hydrateAgentWikiPageIndexRow(row),
    orgId: row.org_id,
    ownerAgentId: row.owner_agent_id,
    approvedBy: row.approved_by,
    shareReason: row.share_reason ?? null,
    sharedAt: row.shared_at,
    shareUpdatedAt: row.share_updated_at,
  }
}

function hydrateOrgSharedEventIndexRow(row) {
  if (!row) return null
  return {
    ...hydrateAgentWikiEventIndexRow(row),
    orgId: row.org_id,
    ownerAgentId: row.owner_agent_id,
    approvedBy: row.approved_by,
    shareReason: row.share_reason ?? null,
    sharedAt: row.shared_at,
    shareUpdatedAt: row.share_updated_at,
  }
}

function normalizeOrgId(value, label = 'orgId') {
  if (typeof value !== 'string' || !ORG_ID_OK.test(value) || EVENT_CONTROL_RE.test(value)) {
    throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `An explicit, valid ${label} is required`)
  }
  return value
}

function citeAgentWikiPageRow(row) {
  const page = hydrateAgentWikiRow(row)
  if (!page) return null
  return {
    itemType: 'page',
    ...page,
    pageId: page.id,
    citation: {
      itemType: 'page',
      pageId: page.id,
      originBoardId: page.boardId,
      sourceRef: page.sourceRef,
      updatedAt: page.updatedAt,
      revision: page.revision,
    },
  }
}

function citeAgentWikiEventRow(row) {
  const event = hydrateAgentWikiEventRow(row)
  if (!event) return null
  return {
    itemType: 'event',
    ...event,
    id: event.eventId,
    updatedAt: event.registeredAt,
    citation: {
      itemType: 'event',
      eventId: event.eventId,
      originBoardId: event.boardId,
      sourceRef: event.sourceRef,
      updatedAt: event.registeredAt,
      occurredAt: event.occurredAt,
    },
  }
}

function normalizeOptionalBoardId(value, label = 'boardId') {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${label} must be a non-empty string`)
  }
  const trimmed = value.trim()
  if (!trimmed) {
    throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${label} must be a non-empty string`)
  }
  if (UPPER_BOARD_RE.test(trimmed)) {
    throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', `Upper-mode DM or chat identifier is forbidden in ${label}`)
  }
  if (!SAFE_ID.test(trimmed) || EVENT_CONTROL_RE.test(trimmed)) {
    throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${label} is invalid`)
  }
  return trimmed
}

function normalizeOptionalSourceRef(value, label = 'sourceRef') {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${label} is invalid`)
  }
  const trimmed = value.normalize('NFC').trim()
  if (UPPER_REF_RE.test(trimmed)) {
    throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', `Upper-mode chat ${label} cannot be promoted into Agent wiki storage`)
  }
  if (!trimmed || trimmed.length > AGENT_WIKI_MAX_SOURCE_REF || EVENT_CONTROL_RE.test(trimmed)) {
    throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${label} is invalid`)
  }
  return trimmed
}

function normalizeOptionalIsoTimestamp(value, label) {
  if (value === undefined || value === null) return null
  if (typeof value === 'string' && !EVENT_CONTROL_RE.test(value) && ISO_DATE_RE.test(value) && !Number.isNaN(Date.parse(value))) {
    return value
  }
  throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${label} must be an ISO timestamp`)
}

function resolveNowMs(nowOverride, defaultNow) {
  const source = nowOverride === undefined || nowOverride === null
    ? (typeof defaultNow === 'function' ? defaultNow() : Date.now())
    : (typeof nowOverride === 'function' ? nowOverride() : nowOverride)
  if (isValidEpochMs(source)) return source
  if (source instanceof Date && isValidEpochMs(source.getTime())) return source.getTime()
  if (typeof source === 'string' && !EVENT_CONTROL_RE.test(source) && ISO_DATE_RE.test(source) && !Number.isNaN(Date.parse(source))) {
    const parsed = Date.parse(source)
    if (isValidEpochMs(parsed)) return parsed
  }
  throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'now must be a finite epoch ms, Date, ISO timestamp, or clock function')
}

function isExpiredAt(expiresAt, nowMs) {
  if (typeof expiresAt !== 'string' || !expiresAt) return false
  const ms = Date.parse(expiresAt)
  return Number.isFinite(ms) && ms <= nowMs
}

function isSupersededRow(row) {
  return Boolean(row && (row.status === 'superseded' || (typeof row.superseded_by === 'string' && row.superseded_by.length > 0)))
}

function hasMeaningfulEventPayload(value, depth = 0) {
  if (depth > 8) throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Event payload nesting depth exceeded')
  if (typeof value === 'string') return value.trim().length > 0
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'boolean') return true
  if (Array.isArray(value)) return value.some(item => hasMeaningfulEventPayload(item, depth + 1))
  if (record(value)) return Object.values(value).some(item => hasMeaningfulEventPayload(item, depth + 1))
  return false
}

const AGENT_WIKI_DARWIN_SYSTEM_SYMLINKS = new Set(['/tmp', '/var', '/etc'])

function hasAgentWikiSymlinkAncestorSync(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath || dirPath.includes('\0') || !path.isAbsolute(dirPath)) return true
  const pathImpl = /^[A-Za-z]:[\\/]/.test(dirPath) ? path.win32 : path.posix
  const cleanDir = pathImpl.resolve(dirPath)
  const root = pathImpl.parse(cleanDir).root
  const rel = cleanDir.slice(root.length)
  if (!rel) return false
  const parts = rel.split(/[\\/]+/).filter(Boolean)
  let cur = root
  for (const part of parts) {
    cur = pathImpl.join(cur, part)
    let st
    try { st = lstatSync(cur) } catch (err) {
      if (err?.code === 'ENOENT') break
      return true
    }
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && AGENT_WIKI_DARWIN_SYSTEM_SYMLINKS.has(cur) && st.uid === 0) {
        try { if (realpathSync.native(cur) === `/private${cur}`) continue } catch {}
      }
      return true
    }
    if (!st.isDirectory()) return true
  }
  return false
}

/**
 * Isolated W0 minimal storage factory (not wired into production bridge/turn paths).
 * openAgentWikiStore({ dbPath, agentId, ownership?, now? }) -> frozen Agent-scoped SQLite store handle.
 * Explicitly requires a target agentId and an absolute private SQLite path.
 * Never reads or promotes egdesk-wiki-writes.json or upper-mode DM pages.
 */
export function openAgentWikiStore({ dbPath, agentId, ownership = 'personal', autoShare = false, importLegacyWrites = false, promoteUpper = false, now = Date.now } = {}) {
  if (typeof agentId !== 'string' || !AGENT_ID_OK.test(agentId)) {
    throw agentWikiError('AGENT_WIKI_INVALID_AGENT_ID', 'An explicit, valid agentId is required')
  }
  if (ownership !== 'personal' || autoShare === true) {
    throw agentWikiError('AGENT_WIKI_ORG_SHARE_FORBIDDEN', 'W0 minimal storage supports personal local storage only; automatic org sharing is forbidden')
  }
  if (importLegacyWrites === true || promoteUpper === true) {
    throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', 'Upper-mode DM pages and legacy write assets are never auto-imported or promoted')
  }
  if (typeof dbPath !== 'string' || !dbPath || !path.isAbsolute(dbPath) || dbPath.includes('\0') || /[\\/]$/.test(dbPath)) {
    throw agentWikiError('AGENT_WIKI_INVALID_PATH', 'An explicit absolute SQLite dbPath is required')
  }
  const cleanDbPath = path.resolve(dbPath)
  const baseName = path.basename(cleanDbPath)
  const parentDir = path.dirname(cleanDbPath)
  if (!baseName || baseName === '.' || baseName === '..' || baseName === WRITES_FILE || parentDir === path.parse(cleanDbPath).root) {
    throw agentWikiError('AGENT_WIKI_INVALID_PATH', 'A dedicated private SQLite file path is required')
  }

  assertPatchedSqliteRuntime()

  if (hasAgentWikiSymlinkAncestorSync(parentDir)) {
    throw agentWikiError('AGENT_WIKI_INVALID_PATH', 'Agent wiki directory must be a real, private (0700) directory owned by this user')
  }
  let existingParent = null
  try { existingParent = lstatSync(parentDir) } catch (error) { if (error?.code !== 'ENOENT') throw agentWikiError('AGENT_WIKI_INVALID_PATH', 'Agent wiki directory must be a real, private (0700) directory owned by this user', error) }
  if (existingParent && (!existingParent.isDirectory() || existingParent.isSymbolicLink())) {
    throw agentWikiError('AGENT_WIKI_INVALID_PATH', 'Agent wiki directory must be a real, private (0700) directory owned by this user')
  }
  if (!existingParent) {
    mkdirSync(parentDir, { recursive: true, mode: 0o700 })
    if (hasAgentWikiSymlinkAncestorSync(parentDir)) {
      throw agentWikiError('AGENT_WIKI_INVALID_PATH', 'Agent wiki directory must be a real, private (0700) directory owned by this user')
    }
  }
  const dirStat = lstatSync(parentDir)
  const canonicalDir = dirStat.isDirectory() && !dirStat.isSymbolicLink() ? realpathSync.native(parentDir) : null
  if (!canonicalDir || !isOwnedAndPrivate(canonicalDir, dirStat, 0o077)) {
    throw agentWikiError('AGENT_WIKI_INVALID_PATH', 'Agent wiki directory must be a real, private (0700) directory owned by this user')
  }
  const filename = path.join(canonicalDir, baseName)
  const isPrivateFileAt = (targetPath, info) => info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && isOwnedAndPrivate(targetPath, info, 0o077)
  const isPrivateFile = info => isPrivateFileAt(filename, info)
  try {
    if (!isPrivateFile(lstatSync(filename))) {
      throw agentWikiError('AGENT_WIKI_INVALID_PATH', 'Agent wiki database must be a private, unlinked regular file')
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${filename}${suffix}`
    let ok = false
    for (let attempt = 0; attempt < 8; attempt += 1) {
      let sidecarInfo
      try { sidecarInfo = lstatSync(sidecar) } catch (error) {
        if (error.code === 'ENOENT') { ok = true; break }
        throw error
      }
      if (!sidecarInfo.isFile() || sidecarInfo.isSymbolicLink() || sidecarInfo.nlink > 1) break
      if (sidecarInfo.nlink === 0) continue
      if (isPrivateFileAt(sidecar, sidecarInfo)) { ok = true; break }
      if (process.platform !== 'win32'
          && (sidecarInfo.uid !== process.getuid() || (sidecarInfo.mode & 0o077) !== 0)) {
        break
      }
    }
    if (!ok) {
      throw agentWikiError('AGENT_WIKI_INVALID_PATH', `Agent wiki ${suffix.slice(1).toUpperCase()} sidecar must be a private, unlinked regular file`)
    }
  }
  closeSync(openSync(filename, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW || 0), 0o600))
  if (!isPrivateFile(lstatSync(filename))) {
    throw agentWikiError('AGENT_WIKI_INVALID_PATH', 'Agent wiki database must be a private, unlinked regular file')
  }

  let db, checkApart
  try {
    db = new DatabaseSync(filename)
    checkApart = initializeAgentWikiDb(db, filename)
  } catch (error) {
    try { db?.close() } catch { /* preserve original error */ }
    if (typeof error?.code === 'string' && error.code.startsWith('AGENT_WIKI_')) throw error
    throw agentWikiError('AGENT_WIKI_OPEN_FAILED', 'Agent wiki database could not be opened; it was not reset')
  }

  const expectedScope = `agent:${agentId}`
  // Preserve UTF-16 surrogate pairs when clipping Agent wiki fields so SQLite never stores U+FFFD replacement chars.
  const clip = (text, n) => {
    if (typeof text !== 'string' || text.length <= n) return text
    let end = n
    if (end > 0 && end < text.length) {
      const hi = text.charCodeAt(end - 1)
      const lo = text.charCodeAt(end)
      if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) end -= 1
    }
    return text.slice(0, end)
  }
  const q = {
    get: db.prepare('SELECT * FROM agent_wiki_pages WHERE agent_id = ? AND id = ?'),
    upsert: db.prepare(`INSERT INTO agent_wiki_pages
      (agent_id, id, title, summary, body, kind, status, time_slice, time_at, state, revision, scope, board_id, source_ref, ownership, provenance_json, links_json, expires_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'personal', ?, ?, ?, ?, ?)
      ON CONFLICT(agent_id, id) DO UPDATE SET
        title = excluded.title,
        summary = excluded.summary,
        body = excluded.body,
        kind = excluded.kind,
        status = excluded.status,
        time_slice = excluded.time_slice,
        time_at = excluded.time_at,
        state = excluded.state,
        revision = agent_wiki_pages.revision + 1,
        board_id = excluded.board_id,
        source_ref = excluded.source_ref,
        provenance_json = excluded.provenance_json,
        links_json = excluded.links_json,
        expires_at = excluded.expires_at,
        updated_at = excluded.updated_at
      WHERE agent_wiki_pages.status != 'superseded'
        AND (agent_wiki_pages.superseded_by IS NULL OR agent_wiki_pages.superseded_by = '')`),
    insertPage: db.prepare(`INSERT INTO agent_wiki_pages
      (agent_id, id, title, summary, body, kind, status, time_slice, time_at, state, revision, scope, board_id, source_ref, ownership, provenance_json, links_json, superseded_by, superseded_at, correction_reason, corrected_at, corrected_by, expires_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'personal', ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)`),
    markSuperseded: db.prepare("UPDATE agent_wiki_pages SET status = 'superseded', superseded_by = ?, superseded_at = ?, revision = revision + 1, updated_at = ? WHERE agent_id = ? AND id = ?"),
    pagesSupersededBy: db.prepare('SELECT * FROM agent_wiki_pages WHERE agent_id = ? AND superseded_by = ? ORDER BY created_at, id'),
    deletePage: db.prepare('DELETE FROM agent_wiki_pages WHERE agent_id = ? AND id = ?'),
    updatePageLinksAndSupersede: db.prepare('UPDATE agent_wiki_pages SET links_json = ?, superseded_by = ?, superseded_at = ?, revision = revision + 1, updated_at = ? WHERE agent_id = ? AND id = ?'),
    listActive: db.prepare("SELECT * FROM agent_wiki_pages WHERE agent_id = ? AND state = 'active' ORDER BY created_at, id"),
    listAll: db.prepare('SELECT * FROM agent_wiki_pages WHERE agent_id = ? ORDER BY created_at, id'),
    listByState: db.prepare('SELECT * FROM agent_wiki_pages WHERE agent_id = ? AND state = ? ORDER BY created_at, id'),
    listPageIndexActive: db.prepare("SELECT agent_id, id, title, summary, kind, status, state, revision, board_id, source_ref, superseded_by, superseded_at, correction_reason, corrected_at, corrected_by, expires_at, updated_at FROM agent_wiki_pages WHERE agent_id = ? AND state = 'active' ORDER BY created_at, id"),
    listPageIndexAll: db.prepare('SELECT agent_id, id, title, summary, kind, status, state, revision, board_id, source_ref, superseded_by, superseded_at, correction_reason, corrected_at, corrected_by, expires_at, updated_at FROM agent_wiki_pages WHERE agent_id = ? ORDER BY created_at, id'),
    byTitleActive: db.prepare("SELECT * FROM agent_wiki_pages WHERE agent_id = ? AND title = ? AND state = 'active' ORDER BY created_at, id"),
    byTitleAll: db.prepare('SELECT * FROM agent_wiki_pages WHERE agent_id = ? AND title = ? ORDER BY created_at, id'),
    countAll: db.prepare('SELECT COUNT(*) AS n FROM agent_wiki_pages WHERE agent_id = ?'),
    countActive: db.prepare("SELECT COUNT(*) AS n FROM agent_wiki_pages WHERE agent_id = ? AND state = 'active'"),
    archive: db.prepare("UPDATE agent_wiki_pages SET state = 'archived', revision = revision + 1, updated_at = ? WHERE agent_id = ? AND id = ? AND state != 'archived'"),
    unarchive: db.prepare("UPDATE agent_wiki_pages SET state = 'active', expires_at = CASE WHEN ? THEN NULL ELSE expires_at END, revision = revision + 1, updated_at = ? WHERE agent_id = ? AND id = ? AND state = 'archived'"),
    eventById: db.prepare('SELECT * FROM agent_wiki_events WHERE agent_id = ? AND event_id = ?'),
    eventByIdempotency: db.prepare('SELECT * FROM agent_wiki_events WHERE agent_id = ? AND idempotency_key = ?'),
    insertEvent: db.prepare(`INSERT INTO agent_wiki_events
      (agent_id, event_id, idempotency_key, kind, title, summary, body, source_ref, board_id, payload_json, page_links_json, occurred_at, registered_at, expires_at, scope, ownership, provenance_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'personal', ?)`),
    listEventsAll: db.prepare('SELECT * FROM agent_wiki_events WHERE agent_id = ? ORDER BY occurred_at, registered_at, event_id'),
    listEventIndexAll: db.prepare('SELECT agent_id, event_id, kind, title, summary, board_id, source_ref, occurred_at, expires_at, registered_at FROM agent_wiki_events WHERE agent_id = ? ORDER BY occurred_at, registered_at, event_id'),
    listEventsBySourceRef: db.prepare('SELECT * FROM agent_wiki_events WHERE agent_id = ? AND source_ref = ?'),
    listEventSourceRefs: db.prepare('SELECT DISTINCT source_ref FROM agent_wiki_events WHERE agent_id = ? AND source_ref IS NOT NULL'),
    dataVersion: db.prepare('PRAGMA data_version'),
    countEvents: db.prepare('SELECT COUNT(*) AS n FROM agent_wiki_events WHERE agent_id = ?'),
    deleteEvent: db.prepare('DELETE FROM agent_wiki_events WHERE agent_id = ? AND event_id = ?'),
    updateEventPageLinks: db.prepare('UPDATE agent_wiki_events SET page_links_json = ? WHERE agent_id = ? AND event_id = ?'),
    // Probe only the supplied (type, id) pairs using the share table's covering primary key.
    orgSharePositions: db.prepare(`SELECT candidate.key AS position FROM json_each(?) AS candidate
      WHERE EXISTS (SELECT 1 FROM agent_wiki_org_shares
        WHERE org_id = ? AND owner_agent_id = ?
          AND item_type = json_extract(candidate.value, '$[0]')
          AND item_id = json_extract(candidate.value, '$[1]'))`),
    getOrgShare: db.prepare('SELECT * FROM agent_wiki_org_shares WHERE org_id = ? AND owner_agent_id = ? AND item_type = ? AND item_id = ?'),
    upsertOrgShare: db.prepare(`INSERT INTO agent_wiki_org_shares
      (org_id, owner_agent_id, item_type, item_id, approved_by, share_reason, shared_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(org_id, owner_agent_id, item_type, item_id) DO UPDATE SET
        approved_by = excluded.approved_by,
        share_reason = excluded.share_reason,
        updated_at = excluded.updated_at`),
    deleteOrgShare: db.prepare('DELETE FROM agent_wiki_org_shares WHERE org_id = ? AND owner_agent_id = ? AND item_type = ? AND item_id = ?'),
    deleteOrgSharesForItem: db.prepare('DELETE FROM agent_wiki_org_shares WHERE owner_agent_id = ? AND item_type = ? AND item_id = ?'),
    listOrgSharedPagesActive: db.prepare(`SELECT s.org_id, s.owner_agent_id, s.approved_by, s.share_reason, s.shared_at, s.updated_at AS share_updated_at,
      p.id, p.title, p.summary, p.kind, p.status, p.state, p.revision, p.board_id, p.source_ref, p.superseded_by, p.superseded_at, p.correction_reason, p.corrected_at, p.corrected_by, p.expires_at, p.updated_at
      FROM agent_wiki_org_shares s
      INNER JOIN agent_wiki_pages p ON p.agent_id = s.owner_agent_id AND p.id = s.item_id
      WHERE s.org_id = ? AND s.item_type = 'page' AND p.state = 'active'
      ORDER BY s.shared_at, s.owner_agent_id, s.item_id`),
    listOrgSharedPagesAll: db.prepare(`SELECT s.org_id, s.owner_agent_id, s.approved_by, s.share_reason, s.shared_at, s.updated_at AS share_updated_at,
      p.id, p.title, p.summary, p.kind, p.status, p.state, p.revision, p.board_id, p.source_ref, p.superseded_by, p.superseded_at, p.correction_reason, p.corrected_at, p.corrected_by, p.expires_at, p.updated_at
      FROM agent_wiki_org_shares s
      INNER JOIN agent_wiki_pages p ON p.agent_id = s.owner_agent_id AND p.id = s.item_id
      WHERE s.org_id = ? AND s.item_type = 'page'
      ORDER BY s.shared_at, s.owner_agent_id, s.item_id`),
    listOrgSharedEventsAll: db.prepare(`SELECT s.org_id, s.owner_agent_id, s.approved_by, s.share_reason, s.shared_at, s.updated_at AS share_updated_at,
      e.event_id, e.kind, e.title, e.summary, e.board_id, e.source_ref, e.occurred_at, e.expires_at, e.registered_at
      FROM agent_wiki_org_shares s
      INNER JOIN agent_wiki_events e ON e.agent_id = s.owner_agent_id AND e.event_id = s.item_id
      WHERE s.org_id = ? AND s.item_type = 'event'
      ORDER BY s.shared_at, s.owner_agent_id, s.item_id`),
  }

  let closed = false
  let damage = null
  let endCheck = () => {}
  let txDepth = 0
  // One database-wide bit, in the same transaction as the deletion. No item, agent,
  // timestamp or content survives in the recovery record across eviction/restart.
  const hasCheckpoint = db.prepare("SELECT 1 FROM agent_wiki_meta WHERE key='wal_checkpoint_pending'")
  const markCheckpoint = db.prepare("INSERT INTO agent_wiki_meta (key, value) VALUES ('wal_checkpoint_pending', '1') ON CONFLICT(key) DO NOTHING")
  const clearCheckpoint = db.prepare("DELETE FROM agent_wiki_meta WHERE key='wal_checkpoint_pending' AND (SELECT data_version FROM pragma_data_version)=?")
  let pendingForensicCheckpoint = Boolean(hasCheckpoint.get())
  let retryTimer = null
  let retryDelay = 50
  const ensureOpen = () => {
    if (closed) throw agentWikiError('AGENT_WIKI_CLOSED', 'Agent wiki store is closed')
    if (damage) throw agentWikiError(damage.code, damage.message)
  }
  const nowIso = () => safeIso(typeof now === 'function' ? now() : Date.now()) ?? new Date().toISOString()

  function requestForensicCheckpoint() {
    markCheckpoint.run()
    pendingForensicCheckpoint = true
  }

  function retryCheckpoint() {
    retryTimer = null
    runForensicWalCheckpoint()
  }

  function runForensicWalCheckpoint() {
    if (closed || damage || txDepth > 0 || !pendingForensicCheckpoint) return
    try {
      // Never wait for a reader or writer on the event loop.
      db.exec('PRAGMA busy_timeout=0;')
      const version = db.prepare('PRAGMA data_version').get().data_version
      const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)')
      const truncate = () => {
        const cp = checkpoint.get()
        return cp?.busy === 0 && cp.log === 0
      }
      if (!truncate()) return
      // Don't clear another connection's newly committed request. The DELETE
      // itself writes fresh metadata-only frames; truncate those as well.
      if (!clearCheckpoint.run(version).changes && hasCheckpoint.get()) return
      pendingForensicCheckpoint = !truncate()
    } catch {
      // The logical deletion already committed. Keep reporting incomplete and retry.
      pendingForensicCheckpoint = true
    } finally {
      try { db.exec('PRAGMA busy_timeout=5000;') } catch {}
      if (!pendingForensicCheckpoint) {
        if (retryTimer) clearTimeout(retryTimer)
        retryTimer = null
        retryDelay = 50
      } else if (!retryTimer) {
        retryTimer = setTimeout(retryCheckpoint, retryDelay).unref()
        retryDelay = Math.min(1000, retryDelay * 2)
      }
    }
  }

  function transaction(action, { lockWaitMs = 5000 } = {}) {
    ensureOpen()
    if (typeof action !== 'function') throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Transaction callback is required')
    const prevPending = pendingForensicCheckpoint
    if (txDepth > 0) {
      const sp = `agent_wiki_sp_${txDepth}`
      db.exec(`SAVEPOINT ${sp}`)
      txDepth += 1
      try {
        const result = action()
        db.exec(`RELEASE SAVEPOINT ${sp}`)
        return result
      } catch (error) {
        pendingForensicCheckpoint = prevPending
        try { db.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`) } catch { /* preserve original failure */ }
        throw error
      } finally {
        txDepth -= 1
      }
    }
    if (lockWaitMs !== 5000) db.exec(`PRAGMA busy_timeout=${lockWaitMs};`)
    try { db.exec('BEGIN IMMEDIATE') } finally { if (lockWaitMs !== 5000) db.exec('PRAGMA busy_timeout=5000;') }
    txDepth += 1
    let committed = false
    try {
      const result = action()
      db.exec('COMMIT')
      committed = true
      return result
    } catch (error) {
      pendingForensicCheckpoint = prevPending
      try { db.exec('ROLLBACK') } catch { /* preserve original failure */ }
      throw error
    } finally {
      txDepth -= 1
      if (committed && txDepth === 0 && pendingForensicCheckpoint) {
        runForensicWalCheckpoint()
      }
    }
  }

  function assertWriteSecurityBoundary(raw, { invalidCode, singular, plural, idField, checkSourceRef = false, orgShareMsg }) {
    if (!record(raw)) throw agentWikiError(invalidCode, `${singular} input must be an object`)
    if (raw.agentId !== undefined && raw.agentId !== agentId) {
      throw agentWikiError('AGENT_WIKI_AGENT_MISMATCH', `${singular} agentId does not match the explicit store agentId`)
    }
    if ((raw.ownership !== undefined && raw.ownership !== 'personal') || raw.shared === true || raw.orgShared === true) {
      throw agentWikiError('AGENT_WIKI_ORG_SHARE_FORBIDDEN', orgShareMsg)
    }
    if (raw.mode === 'upper' || raw.origin === 'upper' || raw.sourceMode === 'upper') {
      throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', `Upper-mode ${plural} cannot be promoted into Agent wiki storage`)
    }
    if (raw.scope !== undefined && raw.scope !== null && raw.scope !== expectedScope) {
      throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', `DM or foreign-scoped ${plural} cannot be stored in this Agent wiki`)
    }
    if (typeof raw.ref === 'string' && UPPER_REF_RE.test(raw.ref.trim())) {
      throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', 'Upper-mode chat references cannot be promoted into Agent wiki storage')
    }
    if (checkSourceRef && typeof raw.sourceRef === 'string' && UPPER_REF_RE.test(raw.sourceRef.trim())) {
      throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', 'Upper-mode chat sourceRef cannot be promoted into Agent wiki storage')
    }
    if (typeof raw[idField] === 'string' && UPPER_ID_RE.test(raw[idField].trim())) {
      throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', `Upper-mode DM or browser-task ${singular.toLowerCase()} IDs cannot be promoted into Agent wiki storage`)
    }
    if (raw.provenance?.by === 'browser_task') {
      throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', 'Upper-mode browser task notes cannot be promoted into Agent wiki storage')
    }
  }

  function normalizeWikiProvenance(rawProvenance) {
    const provKind = PROVENANCE_KINDS.includes(rawProvenance?.kind) ? rawProvenance.kind : 'agent_note'
    const obsEpoch = Number.isSafeInteger(rawProvenance?.observedEpoch) && rawProvenance.observedEpoch >= 1
      ? rawProvenance.observedEpoch
      : null
    return {
      kind: provKind,
      by: typeof rawProvenance?.by === 'string' && rawProvenance.by.trim() ? clip(rawProvenance.by.trim(), 60) : agentId,
      ...(PROVENANCE_BASES.includes(rawProvenance?.basis) ? { basis: rawProvenance.basis } : {}),
      ...(obsEpoch !== null ? { observedEpoch: obsEpoch } : {}),
    }
  }

  function validatePageInput(raw) {
    assertWriteSecurityBoundary(raw, {
      invalidCode: 'AGENT_WIKI_INVALID_INPUT',
      singular: 'Page',
      plural: 'pages',
      idField: 'id',
      orgShareMsg: 'Automatic organization sharing is forbidden in W0 minimal storage',
    })

    const title = typeof raw.title === 'string' ? raw.title.trim() : ''
    const body = typeof raw.body === 'string' ? raw.body.trim() : ''
    if (!title || !body) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Page title and body are required')
    }
    if (title.includes('\0') || body.includes('\0')) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Page title and body must not contain NUL bytes')
    }
    let summary = null
    if (raw.summary !== undefined && raw.summary !== null) {
      const trimmedSummary = typeof raw.summary === 'string' ? raw.summary.trim() : ''
      if (!trimmedSummary || trimmedSummary.includes('\0')) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Page summary must be non-empty when provided')
      }
      summary = clip(trimmedSummary, AGENT_WIKI_MAX_SUMMARY)
    }
    const boardId = normalizeOptionalBoardId(raw.boardId, 'Page boardId')
    const sourceRef = normalizeOptionalSourceRef(raw.sourceRef, 'Page sourceRef')
    const id = raw.id === undefined ? `page/${sha12(`${agentId}\0${title}`)}-${randomBytes(4).toString('hex')}` : raw.id
    if (typeof id !== 'string' || !SAFE_ID.test(id)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Page id is invalid')
    }
    const kind = raw.kind === undefined ? 'note' : raw.kind
    if (!AGENT_WIKI_KINDS.has(kind)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Unsupported page kind')
    }
    const status = raw.status === undefined ? 'unknown' : raw.status
    if (!AGENT_WIKI_STATUSES.has(status)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Unsupported page status')
    }
    const state = raw.state === undefined ? 'active' : raw.state
    if (!AGENT_WIKI_STATES.has(state)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Unsupported page state')
    }
    const slice = raw.time?.slice === undefined ? 'unknown' : raw.time.slice
    if (!TIME_SLICES.includes(slice)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Unsupported time slice')
    }
    const timeAt = typeof raw.time?.at === 'string' && !EVENT_CONTROL_RE.test(raw.time.at) && /^\d{4}-\d{2}-\d{2}/.test(raw.time.at) && !Number.isNaN(Date.parse(raw.time.at))
      ? raw.time.at
      : null
    const expiresAt = normalizeOptionalIsoTimestamp(raw.expiresAt, 'Page expiresAt')
    const provenance = normalizeWikiProvenance(raw.provenance)
    const rawLinksList = Array.isArray(raw.links) ? raw.links : []
    for (const l of rawLinksList) {
      if (record(l) && typeof l.to === 'string' && UPPER_ID_RE.test(l.to.trim())) {
        throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', 'Upper-mode page IDs cannot be linked to Agent wiki pages')
      }
    }
    const links = rawLinksList
      .filter(l => record(l) && Object.hasOwn(LINK_TYPES, l.type) && typeof l.to === 'string' && SAFE_ID.test(l.to) && l.to !== id)
      .slice(0, 32)
      .map(l => ({ type: l.type, to: l.to }))

    return {
      id,
      title: clip(title, AGENT_WIKI_MAX_TITLE),
      summary,
      body: clip(body, AGENT_WIKI_MAX_BODY),
      kind,
      status,
      timeSlice: slice,
      timeAt,
      state,
      boardId,
      sourceRef,
      expiresAt,
      provenanceJson: JSON.stringify(provenance),
      linksJson: JSON.stringify(links),
    }
  }

  function putPage(raw) {
    ensureOpen()
    const clean = validatePageInput(raw)
    const existing = q.get.get(agentId, clean.id)
    if (isSupersededRow(existing)) {
      throw agentWikiError('AGENT_WIKI_ALREADY_SUPERSEDED', 'Superseded page history cannot be overwritten; supersede the latest page instead')
    }
    const ts = nowIso()
    const upsertRes = q.upsert.run(
      agentId,
      clean.id,
      clean.title,
      clean.summary,
      clean.body,
      clean.kind,
      clean.status,
      clean.timeSlice,
      clean.timeAt,
      clean.state,
      expectedScope,
      clean.boardId,
      clean.sourceRef,
      clean.provenanceJson,
      clean.linksJson,
      clean.expiresAt,
      ts,
      ts,
    )
    if (Number(upsertRes.changes) === 0) {
      throw agentWikiError('AGENT_WIKI_ALREADY_SUPERSEDED', 'Superseded page history cannot be overwritten; supersede the latest page instead')
    }
    runForensicWalCheckpoint() // Single-page UPSERT autocommits outside transaction().
    return hydrateAgentWikiRow(q.get.get(agentId, clean.id))
  }

  function supersedePageInternal(targetPageId, replacement, options = {}, { requireCorrection = false } = {}) {
    ensureOpen()
    const actionVerb = requireCorrection ? 'correct' : 'supersede'
    const inputLabel = requireCorrection ? 'Correction' : 'Replacement page'
    const optionsLabel = requireCorrection ? 'correctPage' : 'supersedePage'
    const optionsOwner = requireCorrection ? 'Correction' : 'Supersede'
    if (typeof targetPageId !== 'string' || !targetPageId.trim() || !SAFE_ID.test(targetPageId.trim())) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `A valid targetPageId is required to ${actionVerb} a page`)
    }
    if (!record(replacement)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${inputLabel} input must be an object`)
    }
    if (!record(options)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${optionsLabel} options must be an object`)
    }
    if (options.agentId !== undefined && options.agentId !== agentId) {
      throw agentWikiError('AGENT_WIKI_AGENT_MISMATCH', `${optionsOwner} options agentId does not match the explicit store agentId`)
    }
    if (replacement.agentId !== undefined && replacement.agentId !== agentId) {
      throw agentWikiError('AGENT_WIKI_AGENT_MISMATCH', `${inputLabel} agentId does not match the explicit store agentId`)
    }

    let correctionMeta = null
    let effectiveReplacement = replacement
    if (requireCorrection) {
      const rawReason = replacement.reason !== undefined ? replacement.reason : options.reason
      const trimmedReason = typeof rawReason === 'string' ? rawReason.trim() : ''
      if (!trimmedReason || EVENT_CONTROL_RE.test(trimmedReason)) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'A non-empty correction reason is required')
      }
      const reason = clip(trimmedReason, AGENT_WIKI_MAX_CORRECTION_REASON)

      const rawCorrectedBy = replacement.correctedBy !== undefined ? replacement.correctedBy : options.correctedBy
      let correctedBy = 'user'
      if (rawCorrectedBy !== undefined && rawCorrectedBy !== null) {
        const trimmedBy = typeof rawCorrectedBy === 'string' ? rawCorrectedBy.trim() : ''
        if (!trimmedBy || EVENT_CONTROL_RE.test(trimmedBy)) {
          throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'correctedBy must be a non-empty string when provided')
        }
        correctedBy = clip(trimmedBy, AGENT_WIKI_MAX_CORRECTED_BY)
      }
      correctionMeta = { reason, correctedBy }
      if (replacement.provenance === undefined) {
        effectiveReplacement = { ...replacement, provenance: { kind: 'own_record', by: correctedBy } }
      }
    }

    const targetId = targetPageId.trim()
    const tsOverride = options.now !== undefined && options.now !== null ? safeIso(resolveNowMs(options.now, now)) : null
    const result = transaction(() => {
      const prevRow = q.get.get(agentId, targetId)
      if (!prevRow) {
        throw agentWikiError('AGENT_WIKI_NOT_FOUND', 'Target page to supersede was not found for this agent')
      }
      if (isSupersededRow(prevRow)) {
        throw agentWikiError('AGENT_WIKI_ALREADY_SUPERSEDED', 'Target page has already been superseded')
      }

      const rawLinks = Array.isArray(effectiveReplacement.links) ? effectiveReplacement.links : []
      const mergedLinks = [
        { type: 'supersedes', to: targetId },
        ...rawLinks.filter(l => !(record(l) && l.type === 'supersedes' && l.to === targetId)),
      ]
      const mergedInput = {
        ...effectiveReplacement,
        title: effectiveReplacement.title !== undefined ? effectiveReplacement.title : prevRow.title,
        kind: effectiveReplacement.kind !== undefined ? effectiveReplacement.kind : prevRow.kind,
        status: effectiveReplacement.status !== undefined ? effectiveReplacement.status : prevRow.status,
        boardId: effectiveReplacement.boardId !== undefined ? effectiveReplacement.boardId : prevRow.board_id,
        sourceRef: effectiveReplacement.sourceRef !== undefined ? effectiveReplacement.sourceRef : prevRow.source_ref,
        links: mergedLinks,
      }
      const cleanNext = validatePageInput(mergedInput)
      if (cleanNext.id === targetId) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Replacement page id must differ from the superseded page id')
      }
      if (cleanNext.status === 'superseded') {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Replacement page cannot start with superseded status')
      }
      if (q.get.get(agentId, cleanNext.id)) {
        throw agentWikiError('AGENT_WIKI_PAGE_CONFLICT', 'Replacement page id already exists')
      }

      const ts = tsOverride ?? nowIso()
      const correctionReason = correctionMeta ? correctionMeta.reason : null
      const correctedAt = correctionMeta ? ts : null
      const correctedBy = correctionMeta ? correctionMeta.correctedBy : null
      q.insertPage.run(
        agentId,
        cleanNext.id,
        cleanNext.title,
        cleanNext.summary,
        cleanNext.body,
        cleanNext.kind,
        cleanNext.status,
        cleanNext.timeSlice,
        cleanNext.timeAt,
        cleanNext.state,
        expectedScope,
        cleanNext.boardId,
        cleanNext.sourceRef,
        cleanNext.provenanceJson,
        cleanNext.linksJson,
        correctionReason,
        correctedAt,
        correctedBy,
        cleanNext.expiresAt,
        ts,
        ts,
      )
      q.markSuperseded.run(cleanNext.id, ts, ts, agentId, targetId)
      return {
        previous: hydrateAgentWikiRow(q.get.get(agentId, targetId)),
        current: hydrateAgentWikiRow(q.get.get(agentId, cleanNext.id)),
        supersededId: targetId,
        supersededBy: cleanNext.id,
        supersededAt: ts,
      }
    })
    return correctionMeta
      ? {
          ...result,
          correctionReason: correctionMeta.reason,
          correctedAt: result.supersededAt,
          correctedBy: correctionMeta.correctedBy,
        }
      : result
  }

  function supersedePage(targetPageId, replacement, options = {}) {
    return supersedePageInternal(targetPageId, replacement, options)
  }

  function correctPage(targetPageId, correction, options = {}) {
    return supersedePageInternal(targetPageId, correction, options, { requireCorrection: true })
  }

  function putPages(items) {
    ensureOpen()
    if (!Array.isArray(items)) throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Pages must be an array')
    return transaction(() => items.map(putPage))
  }

  function getPage(id) {
    ensureOpen()
    if (typeof id !== 'string' || !id) return null
    return hydrateAgentWikiRow(q.get.get(agentId, id))
  }

  function listPages({ state = 'active', includeArchived = false, title = null } = {}) {
    ensureOpen()
    let rows
    if (includeArchived) {
      rows = q.listAll.all(agentId)
    } else if (state === 'active') {
      rows = q.listActive.all(agentId)
    } else if (AGENT_WIKI_STATES.has(state)) {
      rows = q.listByState.all(agentId, state)
    } else {
      return []
    }
    if (typeof title === 'string') {
      const normTitle = nfc(title)
      rows = rows.filter(r => nfc(r.title) === normTitle)
    }
    return rows.map(hydrateAgentWikiRow)
  }

  function findByTitle(title, { includeArchived = false } = {}) {
    ensureOpen()
    if (typeof title !== 'string' || !title.trim()) return []
    return listPages({ title: title.trim(), includeArchived })
  }

  function queryPages({ title = null, text = null, includeArchived = false } = {}) {
    ensureOpen()
    let pages = listPages({ includeArchived, ...(typeof title === 'string' ? { title: title.trim() } : {}) })
    if (typeof text === 'string' && text.length > 0) {
      const normText = nfc(text)
      pages = pages.filter(p => nfc(p.title).includes(normText) || nfc(p.body).includes(normText))
    }
    return { agentId, count: pages.length, pages }
  }

  function countPages({ includeArchived = true } = {}) {
    ensureOpen()
    return Number((includeArchived ? q.countAll.get(agentId) : q.countActive.get(agentId)).n)
  }

  function archivePage(id) {
    ensureOpen()
    if (typeof id !== 'string' || !id) return false
    const res = q.archive.run(nowIso(), agentId, id)
    return Number(res.changes) > 0
  }

  // Memory upkeep (flag EGDESK_MEMORY_UPKEEP): brings an archived page back. clearExpiry: a passed due time goes with it, or it would be archived again.
  function restorePage(id, { clearExpiry = false } = {}) {
    ensureOpen()
    if (typeof id !== 'string' || !id) return false
    return Number(q.unarchive.run(clearExpiry === true ? 1 : 0, nowIso(), agentId, id).changes) > 0
  }

  function validateEventInput(raw) {
    assertWriteSecurityBoundary(raw, {
      invalidCode: 'AGENT_WIKI_EMPTY_EVENT',
      singular: 'Event',
      plural: 'events',
      idField: 'eventId',
      checkSourceRef: true,
      orgShareMsg: 'Automatic organization sharing is forbidden in Agent wiki storage',
    })

    const title = typeof raw.title === 'string' ? raw.title.trim() : ''
    if (!title || title.includes('\0')) {
      throw agentWikiError('AGENT_WIKI_EMPTY_EVENT', 'Event title must be non-empty')
    }
    const hasSummaryArg = raw.summary !== undefined && raw.summary !== null
    const hasBodyArg = raw.body !== undefined && raw.body !== null
    if (hasSummaryArg && (typeof raw.summary !== 'string' || !raw.summary.trim() || raw.summary.includes('\0'))) {
      throw agentWikiError('AGENT_WIKI_EMPTY_EVENT', 'Event summary must be non-empty when provided')
    }
    if (hasBodyArg && (typeof raw.body !== 'string' || !raw.body.trim() || raw.body.includes('\0'))) {
      throw agentWikiError('AGENT_WIKI_EMPTY_EVENT', 'Event body must be non-empty when provided')
    }
    const rawSummary = hasSummaryArg ? raw.summary.trim() : ''
    const rawBody = hasBodyArg ? raw.body.trim() : ''
    if (!rawSummary && !rawBody) {
      throw agentWikiError('AGENT_WIKI_EMPTY_EVENT', 'Event summary or body must be non-empty')
    }
    const body = clip(rawBody || rawSummary, AGENT_WIKI_MAX_BODY)
    const summary = clip(rawSummary || body.replace(/\s+/g, ' ').trim(), AGENT_WIKI_MAX_SUMMARY)

    let payloadJson = '{}'
    if (raw.payload !== undefined) {
      if (!record(raw.payload) || !hasMeaningfulEventPayload(raw.payload)) {
        throw agentWikiError('AGENT_WIKI_EMPTY_EVENT', 'Event payload must be a non-empty object with non-whitespace content')
      }
      try {
        payloadJson = JSON.stringify(raw.payload)
      } catch {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Event payload must be JSON-serializable')
      }
      if (typeof payloadJson !== 'string' || Buffer.byteLength(payloadJson, 'utf8') > AGENT_WIKI_MAX_PAYLOAD_BYTES) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Event payload exceeds size limit')
      }
    }

    let explicitIdempotencyKey = null
    if (raw.idempotencyKey !== undefined) {
      const trimmedKey = typeof raw.idempotencyKey === 'string' ? raw.idempotencyKey.trim() : ''
      if (!trimmedKey || trimmedKey.length > AGENT_WIKI_MAX_IDEMPOTENCY_KEY || EVENT_CONTROL_RE.test(trimmedKey)) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Event idempotencyKey is invalid')
      }
      explicitIdempotencyKey = trimmedKey
    }

    const eventId = raw.eventId === undefined
      ? `event/${sha12(`${agentId}\0${explicitIdempotencyKey ?? title}`)}-${randomBytes(4).toString('hex')}`
      : raw.eventId
    if (typeof eventId !== 'string' || !SAFE_ID.test(eventId)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Event id is invalid')
    }
    const idempotencyKey = explicitIdempotencyKey ?? eventId

    const kind = raw.kind === undefined ? 'note' : raw.kind
    if (!AGENT_WIKI_EVENT_KIND_SET.has(kind)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Unsupported event kind')
    }

    const sourceRef = normalizeOptionalSourceRef(raw.sourceRef, 'Event sourceRef')
    const boardId = normalizeOptionalBoardId(raw.boardId, 'Event boardId')

    let occurredAt
    if (raw.occurredAt === undefined) {
      occurredAt = nowIso()
    } else if (typeof raw.occurredAt === 'string' && !EVENT_CONTROL_RE.test(raw.occurredAt) && ISO_DATE_RE.test(raw.occurredAt) && !Number.isNaN(Date.parse(raw.occurredAt))) {
      occurredAt = raw.occurredAt
    } else {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Event occurredAt must be an ISO timestamp')
    }
    const expiresAt = normalizeOptionalIsoTimestamp(raw.expiresAt, 'Event expiresAt')

    const pageLinks = []
    if (raw.pageLinks !== undefined) {
      if (!Array.isArray(raw.pageLinks) || raw.pageLinks.length > AGENT_WIKI_MAX_PAGE_LINKS) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Event pageLinks must be a bounded array')
      }
      const seenLinks = new Set()
      for (const link of raw.pageLinks) {
        if (!record(link) || typeof link.to !== 'string' || !SAFE_ID.test(link.to)) {
          throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Event pageLink target is invalid')
        }
        if (UPPER_ID_RE.test(link.to)) {
          throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', 'Upper-mode page IDs cannot be linked to Agent wiki events')
        }
        const type = link.type === undefined ? 'refers_to' : link.type
        if (!Object.hasOwn(LINK_TYPES, type)) {
          throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Unsupported event pageLink type')
        }
        const dedupeKey = `${type}\0${link.to}`
        if (!seenLinks.has(dedupeKey)) {
          seenLinks.add(dedupeKey)
          pageLinks.push({ type, to: link.to })
        }
      }
    }

    const provenance = normalizeWikiProvenance(raw.provenance)

    return {
      eventId,
      idempotencyKey,
      kind,
      title: clip(title, AGENT_WIKI_MAX_TITLE),
      summary,
      body,
      sourceRef,
      boardId,
      payloadJson,
      pageLinksJson: JSON.stringify(pageLinks),
      occurredAt,
      expiresAt,
      provenanceJson: JSON.stringify(provenance),
    }
  }

  function registerEvent(raw) {
    ensureOpen()
    const clean = validateEventInput(raw)
    return transaction(() => {
      const existing = q.eventByIdempotency.get(agentId, clean.idempotencyKey)
      if (existing) return hydrateAgentWikiEventRow(existing)
      if (q.eventById.get(agentId, clean.eventId)) {
        throw agentWikiError('AGENT_WIKI_EVENT_CONFLICT', 'Event id already exists under a different idempotencyKey')
      }
      const ts = nowIso()
      q.insertEvent.run(
        agentId,
        clean.eventId,
        clean.idempotencyKey,
        clean.kind,
        clean.title,
        clean.summary,
        clean.body,
        clean.sourceRef,
        clean.boardId,
        clean.payloadJson,
        clean.pageLinksJson,
        clean.occurredAt,
        ts,
        clean.expiresAt,
        expectedScope,
        clean.provenanceJson,
      )
      return hydrateAgentWikiEventRow(q.eventById.get(agentId, clean.eventId))
    })
  }

  function registerEvents(items) {
    ensureOpen()
    if (!Array.isArray(items)) throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Events must be an array')
    return transaction(() => items.map(registerEvent))
  }

  function getEvent(eventId) {
    ensureOpen()
    if (typeof eventId !== 'string' || !eventId) return null
    return hydrateAgentWikiEventRow(q.eventById.get(agentId, eventId))
  }

  function getEventByIdempotencyKey(idempotencyKey) {
    ensureOpen()
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) return null
    return hydrateAgentWikiEventRow(q.eventByIdempotency.get(agentId, idempotencyKey.trim()))
  }

  // 임시 이름: 레거시 비정규 source_ref(NFD/Kelvin/공백) 매핑 캐시(PRAGMA data_version 연동)
  let checkedSourceRefDataVersion = null
  let legacySourceRefMap = new Map()
  function refreshLegacySourceRefs() {
    const dv = q.dataVersion.get().data_version
    if (dv === checkedSourceRefDataVersion) return
    const nextMap = new Map()
    for (const { source_ref: rawRef } of q.listEventSourceRefs.all(agentId)) {
      const canonical = nfc(rawRef).trim()
      if (canonical !== rawRef) {
        let bucket = nextMap.get(canonical)
        if (!bucket) {
          bucket = new Set()
          nextMap.set(canonical, bucket)
        }
        bucket.add(rawRef)
      }
    }
    legacySourceRefMap = nextMap
    checkedSourceRefDataVersion = dv
  }

  function compareEventRows(a, b) {
    return a.occurred_at < b.occurred_at ? -1 : a.occurred_at > b.occurred_at ? 1
      : a.registered_at < b.registered_at ? -1 : a.registered_at > b.registered_at ? 1
        : a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0
  }

  function listEvents({ kind = null, sourceRef = null, pageId = null } = {}) {
    ensureOpen()
    let rows
    if (typeof sourceRef === 'string') {
      const trimmedRef = sourceRef.normalize('NFC').trim()
      if (!trimmedRef) return []
      refreshLegacySourceRefs()
      const extraRefs = legacySourceRefMap.get(trimmedRef)
      if (!extraRefs || extraRefs.size === 0) {
        rows = q.listEventsBySourceRef.all(agentId, trimmedRef)
        if (rows.length > 1) rows.sort(compareEventRows)
      } else {
        const merged = [...q.listEventsBySourceRef.all(agentId, trimmedRef)]
        for (const rawLegacyRef of extraRefs) {
          merged.push(...q.listEventsBySourceRef.all(agentId, rawLegacyRef))
        }
        if (merged.length > 1) merged.sort(compareEventRows)
        rows = merged
      }
    } else {
      rows = q.listEventsAll.all(agentId)
    }
    let events = rows.map(hydrateAgentWikiEventRow)
    if (typeof kind === 'string') {
      if (!AGENT_WIKI_EVENT_KIND_SET.has(kind)) return []
      events = events.filter(e => e.kind === kind)
    }
    if (typeof pageId === 'string' && pageId) {
      events = events.filter(e => e.pageLinks.some(l => l.to === pageId))
    }
    return events
  }

  function queryEvents({ kind = null, sourceRef = null, pageId = null, text = null } = {}) {
    ensureOpen()
    let events = listEvents({ kind, sourceRef, pageId })
    if (typeof text === 'string' && text.length > 0) {
      const normText = nfc(text)
      events = events.filter(e => (
        nfc(e.title).includes(normText)
        || nfc(e.summary).includes(normText)
        || nfc(e.body).includes(normText)
        || (typeof e.sourceRef === 'string' && nfc(e.sourceRef).includes(normText))
        || nfc(JSON.stringify(e.payload)).includes(normText)
      ))
    }
    return { agentId, count: events.length, events }
  }

  function countEvents() {
    ensureOpen()
    return Number(q.countEvents.get(agentId).n)
  }

  function parseWikiIndexOptions(options) {
    const includeArchived = options.includeArchived === true
    const includeSuperseded = options.includeSuperseded === true
    const includeExpired = options.includeExpired === true
    const nowMs = resolveNowMs(options.now, now)

    let includeSet = AGENT_WIKI_INDEX_TYPE_SET
    if (options.include !== undefined && options.include !== null) {
      if (!Array.isArray(options.include) || options.include.length === 0 || options.include.some(t => !AGENT_WIKI_INDEX_TYPE_SET.has(t))) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'include must be a non-empty array of page/event')
      }
      includeSet = new Set(options.include)
    }

    let limit = null
    if (options.limit !== undefined && options.limit !== null) {
      if (!Number.isSafeInteger(options.limit) || options.limit < 1) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'limit must be a positive safe integer')
      }
      limit = options.limit
    }

    return { includeArchived, includeSuperseded, includeExpired, nowMs, includeSet, limit }
  }

  function finalizeWikiIndexItems(pageItems, eventItems, { includeSuperseded, includeExpired, nowMs, limit, filterItem = null }) {
    let pages = pageItems
    let events = eventItems
    if (!includeSuperseded) {
      pages = pages.filter(item => item.status !== 'superseded' && item.supersededBy === null)
    }
    if (!includeExpired) {
      pages = pages.filter(item => !isExpiredAt(item.expiresAt, nowMs))
      events = events.filter(item => !isExpiredAt(item.expiresAt, nowMs))
    }
    if (filterItem) {
      pages = pages.filter(filterItem)
      events = events.filter(filterItem)
    }

    let items = [...pages, ...events]
    if (limit !== null && items.length > limit) {
      items = items.slice(0, limit)
    }

    let pagesCount = 0
    let eventsCount = 0
    for (const item of items) {
      if (item.itemType === 'page') pagesCount += 1
      else eventsCount += 1
    }

    return {
      count: items.length,
      counts: { pages: pagesCount, events: eventsCount },
      items,
    }
  }

  let newestEventIndex = null // prepared on first use
  function listNewestEvents(limit) {
    newestEventIndex ??= db.prepare(`SELECT agent_id, event_id, kind, title, summary, board_id, source_ref, occurred_at, expires_at, registered_at
      FROM agent_wiki_events WHERE agent_id = ? ORDER BY occurred_at DESC, event_id DESC LIMIT ?`)
    return newestEventIndex.all(agentId, limit)
  }

  function listWikiIndex(options = {}) {
    ensureOpen()
    if (!record(options)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'listWikiIndex options must be an object')
    }
    if (options.agentId !== undefined && options.agentId !== agentId) {
      throw agentWikiError('AGENT_WIKI_AGENT_MISMATCH', 'Index request agentId does not match the explicit store agentId')
    }
    const contextBoardId = normalizeOptionalBoardId(options.boardId, 'Context boardId')
    const filterOriginBoardId = normalizeOptionalBoardId(options.originBoardId, 'originBoardId')
    const parsed = parseWikiIndexOptions(options)

    const pageItems = parsed.includeSet.has('page')
      ? (parsed.includeArchived ? q.listPageIndexAll.all(agentId) : q.listPageIndexActive.all(agentId)).map(hydrateAgentWikiPageIndexRow)
      : []
    // newestEvents: that many events at most (Infinity: all), the latest first.
    const newestEvents = options.newestEvents === Infinity ? -1 : Number.isSafeInteger(options.newestEvents) && options.newestEvents > 0 ? options.newestEvents : null
    const eventItems = !parsed.includeSet.has('event') ? []
      : (newestEvents ? listNewestEvents(newestEvents) : q.listEventIndexAll.all(agentId)).map(hydrateAgentWikiEventIndexRow)

    return {
      agentId,
      contextBoardId,
      ...finalizeWikiIndexItems(pageItems, eventItems, {
        ...parsed,
        filterItem: filterOriginBoardId !== null ? (item => item.boardId === filterOriginBoardId) : null,
      }),
    }
  }

  function citeWikiItems(request) {
    ensureOpen()
    if (!record(request)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Citation request must be an object')
    }
    if (request.agentId !== undefined && request.agentId !== agentId) {
      throw agentWikiError('AGENT_WIKI_AGENT_MISMATCH', 'Citation request agentId does not match the explicit store agentId')
    }
    const contextBoardId = normalizeOptionalBoardId(request.boardId, 'Context boardId')
    const includeArchived = request.includeArchived === true
    const includeSuperseded = request.includeSuperseded === true
    const includeExpired = request.includeExpired === true
    const nowMs = resolveNowMs(request.now, now)

    const hasPageIds = request.pageIds !== undefined
    const hasEventIds = request.eventIds !== undefined
    const hasItems = request.items !== undefined
    if (!hasPageIds && !hasEventIds && !hasItems) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Explicit pageIds, eventIds, or items selection is required')
    }

    const selections = []
    const seen = new Set()
    const addSelection = (itemType, rawId) => {
      if (typeof rawId !== 'string' || !rawId || rawId !== rawId.trim() || EVENT_CONTROL_RE.test(rawId)) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `Invalid ${itemType} identifier in citation request`)
      }
      const key = `${itemType}\0${rawId}`
      if (!seen.has(key)) {
        seen.add(key)
        selections.push({ itemType, id: rawId })
      }
    }

    if (hasPageIds) {
      if (!Array.isArray(request.pageIds)) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'pageIds must be an array')
      }
      for (const pageId of request.pageIds) addSelection('page', pageId)
    }
    if (hasEventIds) {
      if (!Array.isArray(request.eventIds)) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'eventIds must be an array')
      }
      for (const eventId of request.eventIds) addSelection('event', eventId)
    }
    if (hasItems) {
      if (!Array.isArray(request.items)) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'items must be an array')
      }
      for (const entry of request.items) {
        if (!record(entry) || !AGENT_WIKI_INDEX_TYPE_SET.has(entry.itemType)) {
          throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Each citation item must specify itemType page or event')
        }
        const targetId = entry.itemType === 'page' ? (entry.pageId ?? entry.id) : (entry.eventId ?? entry.id)
        addSelection(entry.itemType, targetId)
      }
    }

    if (selections.length > AGENT_WIKI_MAX_CITE_BATCH) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Citation request exceeds batch limit')
    }

    const items = []
    const rejected = []
    for (const sel of selections) {
      if (sel.itemType === 'page') {
        const row = q.get.get(agentId, sel.id)
        if (!row || (row.state === 'archived' && !includeArchived)) {
          rejected.push({ itemType: 'page', id: sel.id, reason: 'not_found_or_unauthorized' })
        } else if (isSupersededRow(row) && !includeSuperseded) {
          rejected.push({ itemType: 'page', id: sel.id, reason: 'superseded' })
        } else if (isExpiredAt(row.expires_at, nowMs) && !includeExpired) {
          rejected.push({ itemType: 'page', id: sel.id, reason: 'expired' })
        } else {
          items.push(citeAgentWikiPageRow(row))
        }
      } else {
        const row = q.eventById.get(agentId, sel.id)
        if (!row) {
          rejected.push({ itemType: 'event', id: sel.id, reason: 'not_found_or_unauthorized' })
        } else if (isExpiredAt(row.expires_at, nowMs) && !includeExpired) {
          rejected.push({ itemType: 'event', id: sel.id, reason: 'expired' })
        } else {
          items.push(citeAgentWikiEventRow(row))
        }
      }
    }

    return {
      agentId,
      contextBoardId,
      count: items.length,
      items,
      rejected,
    }
  }

  function expireOverdue(options = {}) {
    ensureOpen()
    if (!record(options)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'expireOverdue options must be an object')
    }
    if (options.agentId !== undefined && options.agentId !== agentId) {
      throw agentWikiError('AGENT_WIKI_AGENT_MISMATCH', 'expireOverdue agentId does not match the explicit store agentId')
    }
    const nowMs = resolveNowMs(options.now, now)
    const checkedAt = safeIso(nowMs)
    return transaction(() => {
      const archivedPageIds = []
      for (const row of q.listActive.all(agentId)) {
        if (!isExpiredAt(row.expires_at, nowMs)) continue
        const res = q.archive.run(checkedAt, agentId, row.id)
        if (Number(res.changes) > 0) archivedPageIds.push(row.id)
      }
      const expiredEventIds = []
      for (const row of q.listEventsAll.all(agentId)) {
        if (isExpiredAt(row.expires_at, nowMs)) expiredEventIds.push(row.event_id)
      }
      return {
        agentId,
        checkedAt,
        archivedPageCount: archivedPageIds.length,
        archivedPageIds,
        expiredEventCount: expiredEventIds.length,
        expiredEventIds,
      }
    })
  }

  function auditWikiHealth(options = {}) {
    ensureOpen()
    if (!record(options)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'auditWikiHealth options must be an object')
    }
    if (options.agentId !== undefined && options.agentId !== agentId) {
      throw agentWikiError('AGENT_WIKI_AGENT_MISMATCH', 'auditWikiHealth agentId does not match the explicit store agentId')
    }
    const includeArchived = options.includeArchived === true
    const nowMs = resolveNowMs(options.now, now)
    const checkedAt = safeIso(nowMs)

    // Strictly read-only: only SELECT queries for this agentId; never mutates DB rows.
    const allPages = q.listAll.all(agentId).map(hydrateAgentWikiRow)
    const allEvents = q.listEventsAll.all(agentId).map(hydrateAgentWikiEventRow)
    const allPageById = new Map(allPages.map(p => [p.id, p]))
    const supersededPageById = new Map(
      allPages.filter(p => p.status === 'superseded' || p.supersededBy !== null).map(p => [p.id, p]),
    )
    const auditedPages = includeArchived ? allPages : allPages.filter(p => p.state === 'active')

    const eventBackedPageIds = new Set()
    for (const ev of allEvents) {
      for (const link of ev.pageLinks) {
        if (allPageById.has(link.to)) eventBackedPageIds.add(link.to)
      }
    }

    const expiredPages = auditedPages.filter(p => isExpiredAt(p.expiresAt, nowMs))
    const expiredEvents = allEvents.filter(e => isExpiredAt(e.expiresAt, nowMs))
    const expiredPageIds = expiredPages.map(p => p.id)
    const expiredEventIds = expiredEvents.map(e => e.eventId)
    const expiredIds = [...expiredPageIds, ...expiredEventIds]
    const expired = {
      count: expiredIds.length,
      ids: expiredIds,
      pageIds: expiredPageIds,
      eventIds: expiredEventIds,
      items: [
        ...expiredPages.map(p => ({ itemType: 'page', id: p.id, expiresAt: p.expiresAt, state: p.state })),
        ...expiredEvents.map(e => ({ itemType: 'event', id: e.eventId, expiresAt: e.expiresAt })),
      ],
    }

    const supersededPageIds = auditedPages.filter(p => supersededPageById.has(p.id)).map(p => p.id)
    const staleReferences = []
    for (const page of auditedPages) {
      if (supersededPageById.has(page.id)) continue
      for (const link of page.links) {
        if (link.type === 'supersedes') continue
        const target = supersededPageById.get(link.to)
        if (target) {
          staleReferences.push({
            itemType: 'page',
            fromId: page.id,
            linkType: link.type,
            targetId: link.to,
            supersededBy: target.supersededBy,
          })
        }
      }
    }
    for (const ev of allEvents) {
      for (const link of ev.pageLinks) {
        if (link.type === 'supersedes') continue
        const target = supersededPageById.get(link.to)
        if (target) {
          staleReferences.push({
            itemType: 'event',
            fromId: ev.eventId,
            linkType: link.type,
            targetId: link.to,
            supersededBy: target.supersededBy,
          })
        }
      }
    }
    const staleReferenceIds = [...new Set(staleReferences.map(r => r.fromId))]
    const supersededIds = [...new Set([...supersededPageIds, ...staleReferenceIds])]
    const superseded = {
      count: supersededIds.length,
      ids: supersededIds,
      pageIds: supersededPageIds,
      staleReferenceCount: staleReferences.length,
      staleReferenceIds,
      staleReferences,
    }

    const missingBodyIds = []
    const missingEvidenceIds = []
    const danglingLinks = []
    for (const page of auditedPages) {
      if (typeof page.body !== 'string' || !page.body.trim()) {
        missingBodyIds.push(page.id)
      }
      if (!supersededPageById.has(page.id) && !page.sourceRef && !eventBackedPageIds.has(page.id)) {
        missingEvidenceIds.push(page.id)
      }
      if (page.supersededBy && !allPageById.has(page.supersededBy)) {
        danglingLinks.push({ itemType: 'page', fromId: page.id, linkType: 'superseded_by', targetId: page.supersededBy })
      }
      for (const link of page.links) {
        if (!allPageById.has(link.to)) {
          danglingLinks.push({ itemType: 'page', fromId: page.id, linkType: link.type, targetId: link.to })
        }
      }
    }
    for (const ev of allEvents) {
      if (typeof ev.body !== 'string' || !ev.body.trim()) {
        missingBodyIds.push(ev.eventId)
      }
      for (const link of ev.pageLinks) {
        if (!allPageById.has(link.to)) {
          danglingLinks.push({ itemType: 'event', fromId: ev.eventId, linkType: link.type, targetId: link.to })
        }
      }
    }
    const danglingLinkIds = [...new Set(danglingLinks.map(l => l.fromId))]
    const orphanIds = [...new Set([...missingBodyIds, ...missingEvidenceIds, ...danglingLinkIds])]
    const orphans = {
      count: orphanIds.length,
      ids: orphanIds,
      missingBodyIds,
      missingEvidenceIds,
      danglingLinkIds,
      danglingLinks,
    }

    return {
      agentId,
      checkedAt,
      readOnly: true,
      healthy: expired.count === 0 && superseded.count === 0 && orphans.count === 0,
      totals: {
        pages: auditedPages.length,
        events: allEvents.length,
        issues: expired.count + superseded.count + orphans.count,
      },
      expired,
      superseded,
      orphans,
    }
  }

  function parseEntryTarget(request, label) {
    if (!record(request)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${label} request must be an object`)
    }
    if (request.agentId !== undefined && request.agentId !== agentId) {
      throw agentWikiError('AGENT_WIKI_AGENT_MISMATCH', `${label} request agentId does not match the explicit store agentId`)
    }
    let itemType
    let rawId
    if (request.itemType !== undefined && request.itemType !== null) {
      if (!AGENT_WIKI_INDEX_TYPE_SET.has(request.itemType)) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${label} itemType must be page or event`)
      }
      itemType = request.itemType
      if (itemType === 'page' && request.eventId !== undefined) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${label} page request cannot specify eventId`)
      }
      if (itemType === 'event' && request.pageId !== undefined) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${label} event request cannot specify pageId`)
      }
      rawId = itemType === 'page' ? (request.pageId ?? request.id) : (request.eventId ?? request.id)
    } else if (request.pageId !== undefined && request.eventId === undefined) {
      itemType = 'page'
      rawId = request.pageId
    } else if (request.eventId !== undefined && request.pageId === undefined) {
      itemType = 'event'
      rawId = request.eventId
    } else {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `${label} requires itemType with id, or an explicit pageId or eventId`)
    }
    if (typeof rawId !== 'string' || !rawId || rawId !== rawId.trim() || EVENT_CONTROL_RE.test(rawId)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', `Invalid ${itemType} identifier in ${label} request`)
    }
    return { itemType, id: rawId }
  }

  function pageHistorySummary(page, isCurrent = false) {
    return {
      itemType: 'page',
      id: page.id,
      title: page.title,
      status: page.status,
      state: page.state,
      revision: page.revision,
      supersededBy: page.supersededBy,
      supersededAt: page.supersededAt,
      correctionReason: page.correctionReason,
      correctedAt: page.correctedAt,
      correctedBy: page.correctedBy,
      updatedAt: page.updatedAt,
      isCurrent,
    }
  }

  function directSupersedesIdsFor(page) {
    const out = []
    const seen = new Set()
    for (const link of page.links) {
      if (link.type === 'supersedes' && !seen.has(link.to)) {
        seen.add(link.to)
        out.push(link.to)
      }
    }
    for (const row of q.pagesSupersededBy.all(agentId, page.id)) {
      if (!seen.has(row.id)) {
        seen.add(row.id)
        out.push(row.id)
      }
    }
    return out
  }

  function inspectWikiEntry(request) {
    ensureOpen()
    const target = parseEntryTarget(request, 'inspectWikiEntry')
    const nowMs = resolveNowMs(request.now, now)
    const checkedAt = safeIso(nowMs)

    if (target.itemType === 'page') {
      const row = q.get.get(agentId, target.id)
      if (!row) return null
      const page = hydrateAgentWikiRow(row)
      const directSupersedes = directSupersedesIdsFor(page)

      // Walk predecessors backwards (cycle-safe, bounded) within this agentId only.
      const predecessorsRev = []
      const predVisited = new Set([page.id])
      const queue = [...directSupersedes]
      while (queue.length > 0 && predecessorsRev.length < AGENT_WIKI_MAX_HISTORY_DEPTH) {
        const predId = queue.shift()
        if (predVisited.has(predId)) continue
        predVisited.add(predId)
        const predRow = q.get.get(agentId, predId)
        if (!predRow) continue
        const predPage = hydrateAgentWikiRow(predRow)
        predecessorsRev.push(pageHistorySummary(predPage, false))
        for (const earlierId of directSupersedesIdsFor(predPage)) {
          if (!predVisited.has(earlierId)) queue.push(earlierId)
        }
      }
      const predecessors = predecessorsRev.reverse()

      // Walk successors forwards via supersededBy (cycle-safe, bounded) within this agentId only.
      const successors = []
      const succVisited = new Set([page.id])
      let nextId = page.supersededBy
      while (typeof nextId === 'string' && nextId && !succVisited.has(nextId) && successors.length < AGENT_WIKI_MAX_HISTORY_DEPTH) {
        succVisited.add(nextId)
        const nextRow = q.get.get(agentId, nextId)
        if (!nextRow) break
        const nextPage = hydrateAgentWikiRow(nextRow)
        successors.push(pageHistorySummary(nextPage, false))
        nextId = nextPage.supersededBy
      }

      const isSuperseded = page.status === 'superseded' || page.supersededBy !== null
      const latestId = successors.length > 0 ? successors[successors.length - 1].id : page.id
      const expired = isExpiredAt(page.expiresAt, nowMs)

      return {
        agentId,
        readOnly: true,
        itemType: 'page',
        id: page.id,
        pageId: page.id,
        title: page.title,
        summary: page.summary,
        body: page.body,
        meta: {
          kind: page.kind,
          status: page.status,
          state: page.state,
          revision: page.revision,
          time: page.time,
          scope: page.scope,
          boardId: page.boardId,
          sourceRef: page.sourceRef,
          ownership: page.ownership,
          provenance: page.provenance,
          links: page.links,
          correctionReason: page.correctionReason,
          correctedAt: page.correctedAt,
          correctedBy: page.correctedBy,
          createdAt: page.createdAt,
          updatedAt: page.updatedAt,
        },
        entry: page,
        history: {
          isSuperseded,
          supersededBy: page.supersededBy,
          supersededAt: page.supersededAt,
          supersedes: directSupersedes,
          latestId,
          correction: (page.correctionReason !== null || page.correctedAt !== null || page.correctedBy !== null)
            ? { reason: page.correctionReason, correctedAt: page.correctedAt, correctedBy: page.correctedBy }
            : null,
          predecessors,
          successors,
          chain: [...predecessors, pageHistorySummary(page, true), ...successors],
        },
        expiry: {
          hasExpiry: page.expiresAt !== null,
          expiresAt: page.expiresAt,
          expired,
          status: page.expiresAt === null ? 'none' : (expired ? 'expired' : 'active'),
          checkedAt,
        },
      }
    }

    const row = q.eventById.get(agentId, target.id)
    if (!row) return null
    const ev = hydrateAgentWikiEventRow(row)
    const expired = isExpiredAt(ev.expiresAt, nowMs)
    const supersedes = ev.pageLinks.filter(l => l.type === 'supersedes').map(l => l.to)
    return {
      agentId,
      readOnly: true,
      itemType: 'event',
      id: ev.eventId,
      eventId: ev.eventId,
      title: ev.title,
      summary: ev.summary,
      body: ev.body,
      meta: {
        kind: ev.kind,
        idempotencyKey: ev.idempotencyKey,
        scope: ev.scope,
        boardId: ev.boardId,
        sourceRef: ev.sourceRef,
        ownership: ev.ownership,
        provenance: ev.provenance,
        payload: ev.payload,
        pageLinks: ev.pageLinks,
        occurredAt: ev.occurredAt,
        registeredAt: ev.registeredAt,
      },
      entry: ev,
      history: {
        isSuperseded: false,
        supersededBy: null,
        supersededAt: null,
        supersedes,
        latestId: ev.eventId,
        correction: null,
        predecessors: [],
        successors: [],
        chain: [{
          itemType: 'event',
          id: ev.eventId,
          title: ev.title,
          occurredAt: ev.occurredAt,
          registeredAt: ev.registeredAt,
          isCurrent: true,
        }],
      },
      expiry: {
        hasExpiry: ev.expiresAt !== null,
        expiresAt: ev.expiresAt,
        expired,
        status: ev.expiresAt === null ? 'none' : (expired ? 'expired' : 'active'),
        checkedAt,
      },
    }
  }

  function forgetWikiEntry(request, beforeCommit) {
    ensureOpen()
    const target = parseEntryTarget(request, 'forgetWikiEntry')
    const tsOverride = request.now !== undefined && request.now !== null ? safeIso(resolveNowMs(request.now, now)) : null

    const wasNested = txDepth > 0
    const result = transaction(() => {
      const deleted = deleteTarget()
      // The runtime publishes the epoch and audit synchronously, before the outer COMMIT.
      if (beforeCommit && beforeCommit(deleted)?.then) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Synchronous publication required')
      }
      return deleted
    })
    function deleteTarget() {
      const ts = tsOverride ?? nowIso()
      if (target.itemType === 'page') {
        const existing = q.get.get(agentId, target.id)
        if (!existing) {
          throw agentWikiError('AGENT_WIKI_NOT_FOUND', 'Target page to forget was not found for this agent')
        }
        const replacementSuccessor = (typeof existing.superseded_by === 'string' && existing.superseded_by && existing.superseded_by !== target.id && q.get.get(agentId, existing.superseded_by))
          ? existing.superseded_by
          : null

        requestForensicCheckpoint()
        q.deletePage.run(agentId, target.id)
        const removedOrgShares = Number(q.deleteOrgSharesForItem.run(agentId, 'page', target.id).changes)

        let removedPageLinks = 0
        let clearedSupersededRefs = 0
        for (const otherRow of q.listAll.all(agentId)) {
          let links = []
          try { links = JSON.parse(otherRow.links_json) } catch { links = [] }
          const filteredLinks = Array.isArray(links) ? links.filter(l => !(record(l) && l.to === target.id)) : []
          const linksChanged = Array.isArray(links) && filteredLinks.length !== links.length
          const supersededChanged = otherRow.superseded_by === target.id
          if (!linksChanged && !supersededChanged) continue
          if (linksChanged) removedPageLinks += links.length - filteredLinks.length
          if (supersededChanged) clearedSupersededRefs += 1
          const nextSupersededBy = supersededChanged
            ? (replacementSuccessor && replacementSuccessor !== otherRow.id ? replacementSuccessor : null)
            : otherRow.superseded_by
          const nextSupersededAt = supersededChanged
            ? (nextSupersededBy ? otherRow.superseded_at : null)
            : otherRow.superseded_at
          q.updatePageLinksAndSupersede.run(
            JSON.stringify(filteredLinks),
            nextSupersededBy,
            nextSupersededAt,
            ts,
            agentId,
            otherRow.id,
          )
        }

        let removedEventLinks = 0
        for (const evRow of q.listEventsAll.all(agentId)) {
          let pageLinks = []
          try { pageLinks = JSON.parse(evRow.page_links_json) } catch { pageLinks = [] }
          const filteredPageLinks = Array.isArray(pageLinks) ? pageLinks.filter(l => !(record(l) && l.to === target.id)) : []
          if (Array.isArray(pageLinks) && filteredPageLinks.length !== pageLinks.length) {
            removedEventLinks += pageLinks.length - filteredPageLinks.length
            q.updateEventPageLinks.run(JSON.stringify(filteredPageLinks), agentId, evRow.event_id)
          }
        }

        return {
          agentId,
          forgotten: true,
          itemType: 'page',
          id: target.id,
          pageId: target.id,
          forgottenAt: ts,
          cleanup: {
            removedPageLinks,
            removedEventLinks,
            clearedSupersededRefs,
            removedOrgShares,
          },
        }
      }

      const existingEvent = q.eventById.get(agentId, target.id)
      if (!existingEvent) {
        throw agentWikiError('AGENT_WIKI_NOT_FOUND', 'Target event to forget was not found for this agent')
      }
      requestForensicCheckpoint()
      q.deleteEvent.run(agentId, target.id)
      const removedOrgShares = Number(q.deleteOrgSharesForItem.run(agentId, 'event', target.id).changes)
      return {
        agentId,
        forgotten: true,
        itemType: 'event',
        id: target.id,
        eventId: target.id,
        forgottenAt: ts,
        cleanup: {
          removedPageLinks: 0,
          removedEventLinks: 0,
          clearedSupersededRefs: 0,
          removedOrgShares,
        },
      }
    }
    // When called at top-level, transaction() already ran runForensicWalCheckpoint() right after COMMIT.
    // Surface honest walTruncated status (false if nested inside outer tx or blocked by a concurrent reader;
    // outer COMMIT, a single unref'ed backoff timer, close and reopen handle deferred work).
    return {
      ...result,
      walTruncated: !wasNested && !pendingForensicCheckpoint,
    }
  }

  function shareWikiEntryToOrg(request) {
    ensureOpen()
    const target = parseEntryTarget(request, 'shareWikiEntryToOrg')
    if (request.ownerAgentId !== undefined && request.ownerAgentId !== agentId) {
      throw agentWikiError('AGENT_WIKI_AGENT_MISMATCH', 'shareWikiEntryToOrg ownerAgentId does not match the explicit store agentId')
    }
    if (request.mode === 'upper' || request.origin === 'upper' || request.sourceMode === 'upper') {
      throw agentWikiError('AGENT_WIKI_UPPER_MODE_FORBIDDEN', 'Upper-mode items cannot be shared through Agent wiki org sharing')
    }
    if (request.autoShare === true || request.externalTransport === true || request.externalSend === true || request.autoPromote === true) {
      throw agentWikiError('AGENT_WIKI_ORG_SHARE_FORBIDDEN', 'Automatic org sharing, external transport, and auto-promotion are forbidden')
    }
    const orgId = normalizeOrgId(request.orgId, 'orgId')
    const rawApprovedBy = typeof request.approvedBy === 'string' ? request.approvedBy.trim() : ''
    if (!rawApprovedBy || EVENT_CONTROL_RE.test(rawApprovedBy)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'An explicit non-empty approvedBy is required to share a wiki entry to an organization')
    }
    const approvedBy = clip(rawApprovedBy, AGENT_WIKI_MAX_APPROVED_BY)

    let shareReason = null
    if (request.reason !== undefined && request.reason !== null) {
      const trimmedReason = typeof request.reason === 'string' ? request.reason.trim() : ''
      if (!trimmedReason || EVENT_CONTROL_RE.test(trimmedReason)) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'shareWikiEntryToOrg reason must be a non-empty string when provided')
      }
      shareReason = clip(trimmedReason, AGENT_WIKI_MAX_SHARE_REASON)
    }

    const nowMs = resolveNowMs(request.now, now)
    const ts = safeIso(nowMs)

    return transaction(() => {
      if (target.itemType === 'page') {
        const row = q.get.get(agentId, target.id)
        if (!row) {
          throw agentWikiError('AGENT_WIKI_NOT_FOUND', 'Target page to share was not found for this agent')
        }
        if (row.state === 'archived') {
          throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Archived page cannot be shared to an organization')
        }
        if (isSupersededRow(row)) {
          throw agentWikiError('AGENT_WIKI_ALREADY_SUPERSEDED', 'Superseded page cannot be shared to an organization')
        }
        if (isExpiredAt(row.expires_at, nowMs)) {
          throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Expired page cannot be shared to an organization')
        }
      } else {
        const row = q.eventById.get(agentId, target.id)
        if (!row) {
          throw agentWikiError('AGENT_WIKI_NOT_FOUND', 'Target event to share was not found for this agent')
        }
        if (isExpiredAt(row.expires_at, nowMs)) {
          throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Expired event cannot be shared to an organization')
        }
      }

      q.upsertOrgShare.run(orgId, agentId, target.itemType, target.id, approvedBy, shareReason, ts, ts)
      const saved = q.getOrgShare.get(orgId, agentId, target.itemType, target.id)
      return {
        ...orgShareTargetEnvelope(orgId, target),
        approvedBy: saved.approved_by,
        reason: saved.share_reason ?? null,
        shared: true,
        explicit: true,
        externalTransport: false,
        autoPromoted: false,
        sharedAt: saved.shared_at,
        updatedAt: saved.updated_at,
      }
    })
  }

  function orgShareTargetEnvelope(orgId, target) {
    return {
      orgId,
      ownerAgentId: agentId,
      agentId,
      itemType: target.itemType,
      id: target.id,
      ...(target.itemType === 'page' ? { pageId: target.id } : { eventId: target.id }),
    }
  }

  function revokeOrgShare(request) {
    ensureOpen()
    const target = parseEntryTarget(request, 'revokeOrgShare')
    if (request.ownerAgentId !== undefined && request.ownerAgentId !== agentId) {
      throw agentWikiError('AGENT_WIKI_AGENT_MISMATCH', 'revokeOrgShare ownerAgentId does not match the explicit store agentId')
    }
    const orgId = normalizeOrgId(request.orgId, 'orgId')
    const ts = safeIso(resolveNowMs(request.now, now))

    return transaction(() => {
      const res = q.deleteOrgShare.run(orgId, agentId, target.itemType, target.id)
      if (Number(res.changes) === 0) {
        throw agentWikiError('AGENT_WIKI_NOT_FOUND', 'Active organization share was not found for this agent')
      }
      return {
        ...orgShareTargetEnvelope(orgId, target),
        revoked: true,
        revokedAt: ts,
      }
    })
  }

  function getOrgShareFlags(orgId, items) {
    ensureOpen()
    const org = normalizeOrgId(orgId)
    if (!Array.isArray(items)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'getOrgShareFlags items must be an array')
    }
    if (!items.length) return []
    const keys = items.map(entry => {
      if (!record(entry) || typeof entry.itemType !== 'string' || typeof entry.id !== 'string') {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Each getOrgShareFlags entry must include string itemType and id')
      }
      return [entry.itemType, entry.id]
    })
    const flags = new Array(keys.length).fill(false)
    for (const { position } of q.orgSharePositions.all(JSON.stringify(keys), org, agentId)) flags[position] = true
    return flags
  }

  function listOrgSharedIndex(options) {
    ensureOpen()
    if (!record(options)) {
      throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'listOrgSharedIndex options object with orgId is required')
    }
    if (options.agentId !== undefined && options.agentId !== agentId) {
      throw agentWikiError('AGENT_WIKI_AGENT_MISMATCH', 'listOrgSharedIndex agentId does not match the explicit store agentId')
    }
    const orgId = normalizeOrgId(options.orgId, 'orgId')
    let filterOwnerAgentId = null
    if (options.ownerAgentId !== undefined && options.ownerAgentId !== null) {
      if (typeof options.ownerAgentId !== 'string' || !AGENT_ID_OK.test(options.ownerAgentId)) {
        throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'listOrgSharedIndex ownerAgentId is invalid')
      }
      filterOwnerAgentId = options.ownerAgentId
    }
    const parsed = parseWikiIndexOptions(options)

    const pageItems = parsed.includeSet.has('page')
      ? (parsed.includeArchived ? q.listOrgSharedPagesAll.all(orgId) : q.listOrgSharedPagesActive.all(orgId)).map(hydrateOrgSharedPageIndexRow)
      : []
    const eventItems = parsed.includeSet.has('event')
      ? q.listOrgSharedEventsAll.all(orgId).map(hydrateOrgSharedEventIndexRow)
      : []

    return {
      agentId,
      orgId,
      readOnly: true,
      ...finalizeWikiIndexItems(pageItems, eventItems, {
        ...parsed,
        filterItem: filterOwnerAgentId !== null ? (item => item.ownerAgentId === filterOwnerAgentId) : null,
      }),
    }
  }

  function close() {
    if (closed) return
    endCheck()
    runForensicWalCheckpoint()
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = null
    closed = true
    db.close()
  }

  runForensicWalCheckpoint()
  if (checkApart) endCheck = checkAgentWikiDbApart(db, filename, error => { damage = error })
  return Object.freeze({
    agentId,
    ownership: 'personal',
    scope: expectedScope,
    dbPath: filename,
    get closed() { return closed },
    get inTransaction() { return txDepth > 0 },
    // A positive-only guard for the runtime's audit policy, never a page or sharing flag.
    get orgOwnershipConfirmed() {
      ensureOpen()
      return !!db.prepare('SELECT 1 FROM agent_wiki_meta WHERE key = ?').get('org:' + agentId)
    },
    confirmOrgOwnership() {
      ensureOpen()
      if (!txDepth) throw agentWikiError('AGENT_WIKI_INVALID_INPUT', 'Ownership confirmation requires a transaction')
      db.prepare("INSERT OR IGNORE INTO agent_wiki_meta (key, value) VALUES (?, '1')").run('org:' + agentId)
    },
    putPage,
    putPages,
    supersedePage,
    correctPage,
    inspectWikiEntry,
    forgetWikiEntry,
    getPage,
    listPages,
    findByTitle,
    queryPages,
    countPages,
    archivePage,
    restorePage,
    registerEvent,
    registerEvents,
    getEvent,
    getEventByIdempotencyKey,
    listEvents,
    queryEvents,
    countEvents,
    listWikiIndex,
    citeWikiItems,
    expireOverdue,
    auditWikiHealth,
    shareWikiEntryToOrg,
    revokeOrgShare,
    getOrgShareFlags,
    listOrgSharedIndex,
    transaction,
    close,
  })
}
