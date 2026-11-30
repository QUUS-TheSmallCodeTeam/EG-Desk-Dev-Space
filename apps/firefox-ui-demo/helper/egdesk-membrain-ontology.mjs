import { createHash, randomUUID } from 'node:crypto'
import { candidatesFromOntologyGraph, planTimelineTransition } from './egdesk-context-setup.mjs'

// MemBrain's background ontology upkeep (round j, L71; flag EGDESK_MEMBRAIN_ONTOLOGY, default off).
//
// The person never edits the ontology by hand. A message such as "서버 랙으로 옮겼어" is read by the decision model
// (planTimelineTransition: which planned snapshot, and what happened to it); the person confirms the fixed sentence it proposes;
// only then a background job runs: the subscription engine writes the new present text on a private one-off turn (no run, no
// message, no activity; chat.internalText), the host checks that text, and the store's write path applies it in one transaction
// with the previous values and the provenance kept. Any failure writes nothing and leaves a closed reason in the job record.
// No paid generation API is involved: the text comes from the engine of the conversation the person confirmed in.

export const PROPOSAL_TTL_MS = 30 * 60 * 1000
export const JOB_TIMEOUT_MS = 90_000
const MAX_PENDING = 20
const MAX_JOBS = 50
const SNAPSHOT_PREFIX = 'ontology-snapshot:'
const MAX_BODY_CHARS = 8000

// The only new person-facing sentence of the plan-change flow (round j, L72; not approved yet). Its words do not depend on the title's last syllable.
export const MEMBRAIN_CHANGE_TEXT = Object.freeze({
  confirm: title => `"${title}" 계획을 이번 대화 내용으로 고칠까요? 지금 계획은 되돌릴 수 있게 기록해 둡니다.`,
})

const sha = value => createHash('sha256').update(String(value)).digest('hex')

/** The engine's text, checked before anything is written: non-empty plain text of bounded size. → { text } | { reason } */
/** 을/를 by the last Hangul syllable's final consonant; other endings (digits, Latin) keep the existing '을(를)'. */
export function objectParticle(word) {
  const last = [...String(word ?? '').trim()].at(-1)
  const code = last ? last.charCodeAt(0) : 0
  if (code < 0xac00 || code > 0xd7a3) return '을(를)'
  return (code - 0xac00) % 28 === 0 ? '를' : '을'
}
const fixParticle = (text, title) => (typeof text === 'string' ? text.replace(`"${title}"을(를)`, `"${title}"${objectParticle(title)}`) : text)

export function checkNarrative(raw) {
  if (typeof raw !== 'string') return { reason: 'engine_no_text' }
  let text = raw.replace(/\r\n/g, '\n').trim()
  const fenced = text.match(/^```[a-z]*\n([\s\S]*?)\n```$/i)
  if (fenced) text = fenced[1].trim()
  if (!text) return { reason: 'engine_empty' }
  if (text.includes('\0') || text.length > MAX_BODY_CHARS) return { reason: 'engine_text_rejected' }
  if (/^\s*(?:\{|\[)[\s\S]*(?:\}|\])\s*$/.test(text)) return { reason: 'engine_text_rejected' }
  return { text }
}

export function narrativePrompt({ message, plannedTitle, plannedBody, currentTitle, currentBody, kind = 'complete' }) {
  if (kind === 'change') return [
    'You maintain a knowledge-base page for EG-Desk. The person just said that a PLANNED item is still a plan but its content has changed.',
    'Rewrite the PLANNED page so it states the revised plan, in the same language and Markdown style as the pages below. It stays a plan, not a fact that already happened.',
    'Use only facts found in the pages and in the person\'s words. Do not invent details. Reply with only the page text.',
    '', `[person's words]\n${String(message).slice(0, 2000)}`,
    '', `[current page: ${currentTitle}]\n${String(currentBody).slice(0, 6000)}`,
    '', `[planned page: ${plannedTitle}]\n${String(plannedBody).slice(0, 6000)}`,
  ].join('\n')
  return [
    'You maintain a knowledge-base page for EG-Desk. The person just reported that a planned change has happened.',
    'Rewrite the PLANNED page as the new PRESENT page: say what is now true, in the same language and Markdown style as the pages below.',
    'Use only facts found in the pages and in the person\'s words. Do not invent details. Reply with only the page text.',
    '', `[person's words]\n${String(message).slice(0, 2000)}`,
    '', `[current page: ${currentTitle}]\n${String(currentBody).slice(0, 6000)}`,
    '', `[planned page: ${plannedTitle}]\n${String(plannedBody).slice(0, 6000)}`,
  ].join('\n')
}

/**
 * planDescription(graph, snapshotId) → 'Planned snapshot holds: A, B, …' or ''
 * The labels of the occurrences recorded in that snapshot, in their order, once each, clipped; what the decision model reads beside the plan's title.
 */
export function planDescription(graph, snapshotId) {
  const labels = []
  for (const occurrence of Array.isArray(graph?.occurrences) ? graph.occurrences : []) {
    if (occurrence?.snapshotId !== snapshotId) continue
    const label = typeof occurrence.label === 'string' ? occurrence.label.replace(/\s+/g, ' ').trim() : ''
    if (label && !labels.includes(label)) labels.push(label)
  }
  if (!labels.length) return ''
  const text = `Planned snapshot holds: ${labels.join(', ')}`
  return text.length > 280 ? `${text.slice(0, 279)}…` : text
}

/**
 * createMembrainOntology({ enabled, store, client, writeText, now?, thresholds?, timeoutMs? })
 *   enabled(): the flag. store(): the OntologyStore (or null). client: the decision-model client (decide()).
 *   writeText({ prompt, turn, signal }) → text | null: the subscription engine's one-off turn for the conversation named by turn.
 */
export function createMembrainOntology({ enabled, store, client, writeText, now = Date.now, thresholds, timeoutMs = JOB_TIMEOUT_MS } = {}) {
  const on = () => { try { return (typeof enabled === 'function' ? enabled() : enabled) === true } catch { return false } }
  const pending = new Map()
  const jobs = new Map()
  const activeStore = async () => { try { return (typeof store === 'function' ? await store() : store) ?? null } catch { return null } }
  const trim = (map, max) => { while (map.size > max) map.delete(map.keys().next().value) }
  const turnOf = turn => ({ conversationId: String(turn?.conversationId ?? ''), runId: String(turn?.runId ?? ''), answerId: String(turn?.answerId ?? '') })

  async function propose({ message, turn } = {}) {
    if (!on()) return { status: 'disabled' }
    const text = typeof message === 'string' ? message.trim() : ''
    if (!text || text.length > 4000) return { status: 'skipped', reason: 'bad_message' }
    const target = await activeStore()
    const graph = target ? target.readGraph() : null
    if (!graph) return { status: 'skipped', reason: 'no_ontology' }
    // Review (round j): the screen asks again for the last marked turn after every reload. A turn whose change is in the log and not
    // reverted is answered from the log: no decision call, no second confirmation of the same change (a 'change' leaves the plan open).
    // The same person's message is one report even when several Board Thread members answered it (each member run asks once): after the
    // decision model has named the plan, a kept change from that same message on that same plan is answered from the log as well. A short
    // sentence said again about another plan ('끝났어') still asks (second review).
    const asked = turnOf(turn)
    const said = sha(text)
    const log = (Array.isArray(graph.membrainLog) ? graph.membrainLog : []).filter(row => !row?.revertedAt)
    const applied = asked.conversationId && asked.runId ? log.find(row => row?.provenance?.turn?.conversationId === asked.conversationId
      && row?.provenance?.turn?.runId === asked.runId) : null
    if (applied) return { status: 'applied', changeId: applied.changeId }
    const sameReport = snapshotId => log.find(row => row?.provenance?.messageHash === said && row?.snapshotId === snapshotId) || null
    // Round j (Main, iso run): with only its title and 'planned item' the decision model stayed unsure which plan a report was about.
    // Each open plan now also carries the labels its own snapshot holds, as the ontology wrote them (no rule picks anything here).
    const openItems = candidatesFromOntologyGraph(graph).filter(item => item.id.startsWith(SNAPSHOT_PREFIX) && item.timeSlice === 'planned')
      .map(item => item.summary ? item : { ...item, summary: planDescription(graph, item.id.slice(SNAPSHOT_PREFIX.length)) })
    const plan = await planTimelineTransition({ message: text, openItems, client, thresholds })
    if (plan.status === 'needs_reasoning' && plan.item?.id?.startsWith(SNAPSHOT_PREFIX)) {
      // the decision model chose 'changed': same confirmation flow, the text is rewritten in place after the person confirms
      const already = sameReport(plan.item.id.slice(SNAPSHOT_PREFIX.length))
      if (already) return { status: 'applied', changeId: already.changeId }
      const proposalId = `prop-${randomUUID()}`
      pending.set(proposalId, { proposalId, kind: 'change', snapshotId: plan.item.id.slice(SNAPSHOT_PREFIX.length), title: plan.item.title, message: text,
        turn: turnOf(turn), graphHash: sha(JSON.stringify(graph)), messageHash: sha(text), createdAt: now(), confirmedJob: null })
      trim(pending, MAX_PENDING)
      return { status: 'proposal', proposalId, title: plan.item.title, kind: 'change', confirmText: MEMBRAIN_CHANGE_TEXT.confirm(plan.item.title), receipt: plan.receipt }
    }
    if (plan.status !== 'proposal') return { status: plan.status, ...(plan.reason ? { reason: plan.reason } : {}), ...(plan.item ? { item: plan.item } : {}), ...(plan.receipt ? { receipt: plan.receipt } : {}) }
    const { proposal } = plan
    const already = sameReport(proposal.itemId.slice(SNAPSHOT_PREFIX.length))
    if (already) return { status: 'applied', changeId: already.changeId }
    const kind = proposal.to === 'present' ? 'complete' : 'cancel'
    const proposalId = `prop-${randomUUID()}`
    pending.set(proposalId, { proposalId, kind, snapshotId: proposal.itemId.slice(SNAPSHOT_PREFIX.length), title: proposal.title, message: text,
      turn: turnOf(turn), graphHash: sha(JSON.stringify(graph)), messageHash: sha(text), createdAt: now(), confirmedJob: null })
    trim(pending, MAX_PENDING)
    return { status: 'proposal', proposalId, title: proposal.title, kind, confirmText: fixParticle(plan.confirmText, proposal.title), receipt: plan.receipt }
  }

  const finish = (job, patch) => { Object.assign(job, patch, { finishedAt: now() }); return job }
  const fail = (job, reason) => finish(job, { status: 'failed', reason })

  async function run(job, entry, turn) {
    const target = await activeStore()
    if (!target) return fail(job, 'store_unavailable')
    let graph
    try { graph = target.readGraph() } catch { return fail(job, 'store_unreadable') }
    if (!graph) return fail(job, 'no_ontology')
    if (sha(JSON.stringify(graph)) !== entry.graphHash) return fail(job, 'ontology_changed')
    const provenance = { confirmationId: job.confirmationId, proposalId: entry.proposalId, confirmedAt: job.startedAt, turn, messageHash: entry.messageHash, source: 'membrain' }
    let body
    if (entry.kind === 'complete' || entry.kind === 'change') {
      const planned = graph.snapshots.find(item => item.snapshotId === entry.snapshotId)
      const current = planned && graph.snapshots.find(item => item.subjectId === planned.subjectId && item.timeSlice === 'present')
      const change = entry.kind === 'change'
      const doc = id => graph.nodes.find(node => node.id === id)
      if (!planned || (!current && !change) || !doc(planned.id) || (!change && !doc(current.id))) return fail(job, 'snapshot_missing')
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()
      let raw = null
      try {
        raw = await writeText({ prompt: narrativePrompt({ message: entry.message, plannedTitle: planned.label, plannedBody: doc(planned.id).body, currentTitle: current?.label ?? '', currentBody: current && doc(current.id) ? doc(current.id).body : '', kind: entry.kind }), turn, signal: controller.signal })
      } catch { return fail(job, controller.signal.aborted ? 'engine_timeout' : 'engine_failed') } finally { clearTimeout(timer) }
      if (raw === null || raw === undefined) return fail(job, controller.signal.aborted ? 'engine_timeout' : 'engine_unavailable')
      const checked = checkNarrative(raw)
      if (!checked.text) return fail(job, checked.reason)
      body = checked.text
    }
    try {
      const done = target.applySnapshotTransition({ kind: entry.kind, snapshotId: entry.snapshotId, ...(body !== undefined ? { body } : {}), provenance, expectedGraphHash: entry.graphHash })
      return finish(job, { status: 'done', changeId: done.changeId })
    } catch (error) { return fail(job, typeof error?.code === 'string' ? error.code.toLowerCase().slice(0, 60) : 'write_failed') }
  }

  /** The person confirmed the proposal. Returns at once; the work runs in the background and is read back with job(). */
  function confirm({ proposalId, turn } = {}) {
    if (!on()) return { status: 'disabled' }
    const entry = pending.get(proposalId)
    if (!entry) return { status: 'unknown_proposal' }
    if (entry.confirmedJob) return { status: 'running', jobId: entry.confirmedJob }
    if (now() - entry.createdAt > PROPOSAL_TTL_MS) { pending.delete(proposalId); return { status: 'expired' } }
    // Review (round j): a confirmation for another conversation than the one the proposal came from does not run that conversation's engine.
    const given = turnOf(turn)
    if (given.conversationId && entry.turn.conversationId && given.conversationId !== entry.turn.conversationId) return { status: 'turn_mismatch' }
    const jobId = `job-${randomUUID()}`
    const job = { jobId, status: 'running', proposalId, kind: entry.kind, confirmationId: `conf-${randomUUID()}`, startedAt: new Date(now()).toISOString() }
    entry.confirmedJob = jobId
    jobs.set(jobId, job); trim(jobs, MAX_JOBS)
    // the confirming turn's identity wins; the proposal's own turn is the fallback
    const useTurn = given.conversationId ? given : entry.turn
    entry.turnUsed = useTurn
    void run(job, entry, useTurn).catch(() => fail(job, 'job_crashed'))
    return { status: 'running', jobId }
  }

  return {
    propose, confirm,
    job: jobId => { const job = jobs.get(jobId); return job ? { jobId: job.jobId, status: job.status, kind: job.kind, ...(job.reason ? { reason: job.reason } : {}), ...(job.changeId ? { changeId: job.changeId } : {}) } : null },
    async revert({ changeId } = {}) {
      if (!on()) return { status: 'disabled' }
      const target = await activeStore()
      if (!target) return { status: 'failed', reason: 'store_unavailable' }
      try { return { status: 'reverted', ...target.revertChange(changeId, { provenance: { source: 'membrain-revert', revertedAt: new Date(now()).toISOString() } }) } }
      catch (error) { return { status: 'failed', reason: typeof error?.code === 'string' ? error.code.toLowerCase().slice(0, 60) : 'revert_failed' } }
    },
  }
}
