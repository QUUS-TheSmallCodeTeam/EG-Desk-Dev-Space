import { publicText, safeSlice } from './codex-chat-values.mjs'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { memoryShowConcepts, memoryShowInput } from './egdesk-memory-show-talk.mjs'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

export const MEMORY_FLOW_QUESTION = 'Does the person ask to arrange a remembered thing visually on the Desk, as a flow diagram or laid-out timeline (e.g. 흐름도로 정리해줘, 타임라인으로 데스크에 펼쳐줘)? Select the one clearly intended concept. Just opening the memory map, asking for a plain text summary or prose, pure negations asking not to draw a diagram or lay it out on the Desk, quoted or hypothetical examples, editing memory, showing a card, opening a Board, saving a memo, undoing card layout, or ambiguity means none.'

const list = value => Array.isArray(value) ? value : []
const isObj = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const clip = (value, max = 160) => (typeof value === 'string' ? safeSlice(value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(), max) : '')
const clipPublic = (value, max = 160) => (typeof value === 'string' ? safeSlice(publicText(value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(), max * 2), max) : '')
const PROHIBITED_STATES = new Set(['prohibited', 'forbidden', 'do_not_remember', 'forbid', 'prohibit', 'tombstoned', 'tombstone', 'prohibition', 'never'])
const normPolicyKey = v => (typeof v === 'string' ? v.normalize('NFKC').trim().toLowerCase() : '')
function isProhibitedRecord(rec) {
  return Boolean(rec && typeof rec === 'object' && (
    rec.prohibited === true || rec.forbidden === true || rec.forbid === true || rec.doNotRemember === true || rec.deleted === true
    || PROHIBITED_STATES.has(normPolicyKey(rec.status))
    || PROHIBITED_STATES.has(normPolicyKey(rec.type))
    || PROHIBITED_STATES.has(normPolicyKey(rec.kind))
    || PROHIBITED_STATES.has(normPolicyKey(rec.memoryPolicy))
  ))
}
function collectBlockedIds(graph) {
  const blocked = new Set()
  for (const col of [graph?.prohibitions, graph?.tombstones, graph?.doNotRemember, graph?.forbidRules]) {
    for (const rule of list(col)) {
      const id = typeof rule === 'string' ? rule : (rule?.factId ?? rule?.nodeId ?? rule?.targetId ?? rule?.id)
      if (typeof id === 'string' && id) blocked.add(id)
    }
  }
  for (const row of list(graph?.membrainLog)) {
    if (row?.kind === 'forbid' && typeof row.targetId === 'string' && row.targetId) blocked.add(row.targetId)
  }
  return blocked
}
const normalizedConceptTitle = title => (typeof title === 'string' ? title.normalize('NFKC').toLowerCase() : '')
const conceptTitleAmbiguous = (concepts, target) => {
  const key = normalizedConceptTitle(target?.title)
  return concepts.filter(item => normalizedConceptTitle(item.title) === key).length > 1
}
const slices = ['past', 'present', 'future']
const orderOf = value => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
export function buildMemoryFlow(graph, id) {
  if (!isObj(graph) || typeof id !== 'string' || !id) return null
  const concept = memoryShowConcepts(graph).find(c => c.id === id)
  if (!concept) return null
  const blocked = collectBlockedIds(graph)
  const rows = list(graph.membrainLog), sources = new Map()
  for (const row of rows) {
    if (!isObj(row)) continue
    for (const item of list(row.added)) {
      if (!isObj(item) || !['snapshots', 'occurrences', 'nodes'].includes(item.collection) || typeof item.key !== 'string' || !item.key) continue
      const turn = isObj(row.provenance?.turn) ? row.provenance.turn : {}
      sources.set(`${item.collection}/${item.key}`, { at: clip(row.at, 40), conversationId: clip(turn.conversationId, 512), answerId: clip(turn.answerId, 512), kind: row.kind })
    }
  }
  const source = (key) => { const row = sources.get(key); return row ? { at: row.at, conversationId: row.conversationId, answerId: row.answerId } : null }
  const occurrences = new Map()
  for (const item of list(graph.occurrences)) {
    if (!isObj(item) || typeof item.snapshotId !== 'string' || !item.snapshotId || isProhibitedRecord(item) || blocked.has(item.refId) || blocked.has(item.conceptId)) continue
    if (!occurrences.has(item.snapshotId)) occurrences.set(item.snapshotId, [])
    occurrences.get(item.snapshotId).push(item)
  }
  const local = s => (occurrences.get(s.snapshotId) || list(s.occurrences)).filter(o => isObj(o) && !isProhibitedRecord(o) && !blocked.has(o.refId) && !blocked.has(o.conceptId))
  const matches = list(graph.snapshots).filter(s => isObj(s) && typeof s.snapshotId === 'string' && s.snapshotId && !isProhibitedRecord(s) && !blocked.has(s.snapshotId) && slices.includes(s.timeSlice) && local(s).some(o => o.refId === s.rootRef && o.conceptId === id))
  const bands = slices.map(slice => matches.filter(s => s.timeSlice === slice).sort((a,b) => (source(`snapshots/${a.snapshotId}`)?.at || '').localeCompare(source(`snapshots/${b.snapshotId}`)?.at || '')))
  // Reserve a slot per represented time band, then prefer its latest remaining records.
  let spare = 4 - bands.filter(b => b.length).length
  const counts = bands.map(b => +!!b.length)
  for (const i of [1,0,2]) { const n = Math.min(spare, Math.max(0,bands[i].length-1)); counts[i] += n; spare -= n }
  const snapshots = bands.flatMap((b,i) => b.slice(-counts[i]).map(s => ({ id: s.snapshotId, time: s.timeSlice, title: clipPublic(s.label,80), source: source(`snapshots/${s.snapshotId}`), parts: local(s).filter(o => o.parentRef != null).sort((a,b) => orderOf(a.order) - orderOf(b.order)).slice(0,8).map(o => ({ title: clipPublic(o.label,80), layer: clip(o.layer,32), source: typeof o.refId === 'string' ? source(`occurrences/${o.refId}`) : null })) })))
  const facts = list(graph.nodes).filter(n => isObj(n) && n.type === 'fact' && !isProhibitedRecord(n) && n.about === id && typeof n.id === 'string' && n.id && !blocked.has(n.id)).map(n => ({ id:n.id, text:clipPublic(n.value || n.summary), source:source(`nodes/${n.id}`), next: typeof n.supersededBy === 'string' ? n.supersededBy : null })).sort((a,b) => (a.source?.at || '').localeCompare(b.source?.at || '')).slice(-8)
  const ids = new Set(facts.map(f => f.id))
  return { title:concept.title, snapshots, facts:facts.map(({next,...f}) => ({...f, next:ids.has(next) ? next : null})) }
}

export async function askMemoryFlow({ message, graph, client, thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client || typeof client.decide !== 'function') return { status: 'fallback', reason: 'not_configured' }
  if (signal?.aborted) return { status: 'fallback', reason: 'aborted' }
  const text = clip(typeof message === 'string' ? message.normalize('NFC') : '', 4000)
  if (!text || typeof message !== 'string' || message.length > 4000) return { status: 'none', reason: 'invalid_input' }
  const concepts = memoryShowConcepts(graph)
  if (!concepts.length) return { status: 'none', reason: 'no_concepts' }
  const question = choiceQuestion('memory_flow_pick', MEMORY_FLOW_QUESTION, [
    ...concepts.map((_, i) => ({ value: `concept_${i + 1}`, description: `Lay out concept ${i + 1} on the Desk.` })),
    { value: 'none', description: 'No visual Desk diagram or timeline requested (including plain text summaries, opening the memory map, pure negations, quoted examples, or ambiguity).' },
  ])
  const t = decisionThresholds(overrides)
  const safeTimeoutMs = timeoutMs === undefined ? undefined : (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 120_000) : undefined)
  let result
  try { result = await client.decide({ input: memoryShowInput({ message: text, concepts }), questions: [question], timeoutMs: safeTimeoutMs, signal }) }
  catch { return { status: 'fallback', reason: signal?.aborted ? 'aborted' : 'unreachable' } }
  const r = readChoice(result?.answers, 'memory_flow_pick', { minConfidence: t.choice, minMargin: t.margin })
  const receipt = { useCase: 'chat.memory_flow', usage: result?.usage, value: r.value, state: r.state, confidence: r.confidence }
  if (r.state !== 'accepted') return { status: 'uncertain', receipt }
  const picked = typeof r.value === 'string' ? /^concept_([1-9]\d?)$/.exec(r.value) : null
  const concept = picked ? concepts[Number(picked[1]) - 1] : null
  if (!concept) return { status: 'none', receipt }
  if (conceptTitleAmbiguous(concepts, concept)) return { status: 'none', reason: 'concept_ambiguous', receipt }
  const flow = buildMemoryFlow(graph, concept.id)
  return flow ? { status: 'flow', flow, receipt } : { status: 'none', receipt }
}

export function createMemoryFlowTalk({ enabled = () => false, client, graph, thresholds, log, timeoutMs = FOREGROUND_DECISION_TIMEOUT_MS, signal } = {}) {
  const seen = new Map()
  const keep = (key, token) => {
    seen.delete(key)
    seen.set(key, token)
    if (seen.size > 200) seen.delete(seen.keys().next().value)
  }
  return {
    async intent(body, { signal: callSignal } = {}) {
      if (!enabled()) return { status: 'none' }
      const activeSignal = callSignal ?? signal
      if (!client || typeof client.decide !== 'function') return { status: 'fallback', reason: 'not_configured' }
      if (activeSignal?.aborted) return { status: 'fallback', reason: 'aborted' }
      const room = body?.clientThreadId, run = body?.turn?.runId, message = body?.message
      if (typeof room !== 'string' || !clip(room, 300) || room.length > 300 || room.includes('\0')
          || typeof run !== 'string' || !clip(run, 512) || run.length > 512 || run.includes('\0')
          || typeof message !== 'string' || !clip(message) || message.length > 4000) return { status: 'none' }
      const key = JSON.stringify([room, run])
      if (seen.has(key)) return { status: 'none' }
      const pending = Symbol('pending')
      keep(key, pending)
      let g
      try { g = typeof graph === 'function' ? await graph() : null }
      catch { if (seen.get(key) === pending) seen.delete(key); return { status: 'none' } }
      let resolvedThresholds = thresholds
      if (typeof thresholds === 'function') {
        try { resolvedThresholds = thresholds() } catch { if (seen.get(key) === pending) seen.delete(key); return { status: 'none' } }
      }
      const result = await askMemoryFlow({
        message,
        graph: g,
        client,
        thresholds: resolvedThresholds,
        timeoutMs,
        signal: activeSignal,
      })
      if (result.receipt && typeof log === 'function') { try { log(result.receipt) } catch { /* log only */ } }
      if (result.status === 'fallback') {
        if (seen.get(key) === pending) seen.delete(key)
        return { status: 'fallback', reason: result.reason }
      }
      if (result.status === 'uncertain') {
        if (seen.get(key) === pending) seen.delete(key)
        return { status: 'none' }
      }
      keep(key, true)
      if (result.status !== 'flow') {
        return result.reason === 'concept_ambiguous' ? { status: 'none', reason: 'concept_ambiguous' } : { status: 'none' }
      }
      return { status: 'flow', apply: true, flow: result.flow }
    },
  }
}
