import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore, ONTOLOGY_STORE_SCHEMA_VERSION } from './egdesk-ontology-store.mjs'
import { createMembrainOntology, MEMBRAIN_CHANGE_TEXT, CONCEPT_NONE } from './egdesk-membrain-ontology.mjs'
import { MEMBRAIN_CREATE_TEXT, MEMBRAIN_PAST_TEXT, CREATE_NONE, STATEMENT_KINDS, PAST_STATEMENT, pastContinuationOf, readChangeTime } from './egdesk-membrain-create.mjs'
import { PLAN_TIME_TEXT, planPeriod, pastTimeQuestions, planTimeQuestions } from './egdesk-membrain-plan-time.mjs'
import { judgmentKindOf, PROVIDER_SETTINGS } from './egdesk-decision-provider-fallback.mjs'
import { isOntologySelfDescription } from './egdesk-context-setup.mjs'

// Round l (L117): past states (EGDESK_MEMBRAIN_PAST) and a plan change's new time. Fake decision client, fake engine. Clock: 2026-12-01 02:25 KST.
const SENT = Date.parse('2026-12-01T02:25:00+09:00')
const rawGraph = readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8')
const seedGraph = () => JSON.parse(rawGraph)
function systemOnlyGraph() {
  const g = seedGraph()
  g.nodes = g.nodes.filter(n => n.snapshotId == null && isOntologySelfDescription(n))
  const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []
  g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const turnN = n => ({ conversationId: 'c1', runId: `r${n}`, answerId: `a${n}` })
const NO_TIME = { presence: 'none', basis: 'unknown', unit: 'year', offset: 'this', month: 'none', part: 'whole', day: 'none' }
const LAST_YEAR = { presence: 'has', basis: 'sent_at', unit: 'year', offset: 'last' }
// script[message] = { statement, subject (label or CREATE_NONE), time }
function decisionClient(script, calls) {
  return { decide: async request => {
    calls.push(request)
    const said = request.input.replace(/^Message:\n/, '').split('\n')[0]
    const entry = script[said] ?? {}
    const time = { ...NO_TIME, ...(entry.time ?? {}) }
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'statement') answers.statement = choice(entry.statement ?? 'past')
      else if (q.name === 'subject') answers.subject = choice(entry.subject ?? CREATE_NONE)
      else if (q.name.startsWith('time_')) {
        const key = q.name.slice(5)
        assert.ok(q.choices.some(c => c.value === time[key]), `${q.name} has the option ${time[key]}`)
        answers[q.name] = choice(time[key])
      } else if (q.name === 'plan') answers.plan = choice('회사 서버 · 미래')
      else if (q.name === 'transition_kind') answers.transition_kind = choice(entry.transition ?? 'none')
      else if (q.name === 'plan_part') answers.plan_part = choice(q.choices.find(c => c.value !== '__none__' && /서버랙|server/i.test(c.value))?.value ?? q.choices[0].value)
      else if (q.name === 'replacement') answers.replacement = choice(CONCEPT_NONE)
      else answers[q.name] = choice(q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
const draft = (extra = {}) => JSON.stringify({ subject: '사무실 NAS', components: [{ name: 'NAS 한 대', use: null, parent: null, relation: 'runs_on', kind: 'hardware' }], links: [], body: '# 사무실 NAS\n\n지난 구성입니다.', ...extra })
const draftExisting = (extra = {}) => JSON.stringify({ subject: null, components: [{ name: 'NAS 한 대', use: null, parent: null, relation: 'runs_on', kind: 'hardware' }], links: [], body: '# x\n\n지난 구성입니다.', ...extra })
function fixture(t, graph) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-past-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(graph)
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath, store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
const rowBytes = dbPath => { const db = new DatabaseSync(dbPath); try {
  return JSON.stringify(['ontology_concepts', 'ontology_snapshots', 'ontology_occurrences', 'ontology_edges', 'ontology_reference_edges'].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY position`).all())) } finally { db.close() } }
const withoutLog = graph => { const copy = JSON.parse(JSON.stringify(graph)); delete copy.membrainLog; return JSON.stringify(copy) }
function make(fx, script, engine, { past = true, planTime = false, fallbackActive = null } = {}) {
  const calls = [], prompts = []
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, planTime: () => planTime, past: () => past, now: () => SENT, store: () => fx.store, client: decisionClient(script, calls),
    ...(fallbackActive ? { fallbackActive } : {}), writeText: async ({ prompt }) => { prompts.push(prompt); return typeof engine === 'function' ? engine(prompt) : engine } })
  return { m, calls, prompts }
}
const confirmAndWait = async (m, p) => { const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId); return job }
const SERVER = '회사 서버'

test('past of an existing subject with a present that continues from nothing: the present now continues from the past; revert is byte-exact', async t => {
  const fx = fixture(t, seedGraph())
  const M = '작년까지는 회사 서버를 NAS 한 대로 버텼어.'
  const { m, calls, prompts } = make(fx, { [M]: { subject: SERVER, time: LAST_YEAR } }, draftExisting({ time_expression: '작년' }))
  const before = fx.store.readGraph(), bytes = rowBytes(fx.dbPath)
  assert.equal(before.snapshots.find(s => s.snapshotId === 'company-server@present').continuesFrom, null)
  const p = await m.propose({ message: M, turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.kind, 'create')
  assert.equal(p.confirmText, `${MEMBRAIN_PAST_TEXT.past(SERVER)} ${PLAN_TIME_TEXT.year(2025)}${MEMBRAIN_PAST_TEXT.linksCurrent}`)
  assert.deepEqual(p.pastTime, { basis: 'sent_at', unit: 'year', start: '2025-01-01', end: '2025-12-31' })
  const asked = calls.filter(c => c.questions.some(q => q.name === 'statement'))
  assert.deepEqual(asked[0].questions[0].choices.map(c => c.value), ['present', 'plan', 'past', 'neither'])
  assert.equal(calls.length, 3, 'plan timeline, statement, time'); assert.deepEqual(calls[2].questions.map(q => q.name), pastTimeQuestions().map(q => q.name))
  assert.equal(JSON.stringify(fx.store.readGraph()), JSON.stringify(before), 'a proposal writes nothing')
  const job = await confirmAndWait(m, p)
  assert.equal(job.status, 'done')
  assert.match(prompts[0], /an earlier state/); assert.match(prompts[0], /"time_expression"/)
  const g = fx.store.readGraph()
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  const past = g.snapshots.find(s => s.timeSlice === 'past')
  assert.equal(past.snapshotId, 'company-server@past'); assert.equal(past.status, 'superseded'); assert.equal(past.continuesFrom, null)
  assert.equal(past.label, `${SERVER} · 과거`)
  assert.deepEqual(past.pastTime, { expression: '작년', basis: 'sent_at', unit: 'year', start: '2025-01-01', end: '2025-12-31' })
  assert.equal(g.snapshots.find(s => s.snapshotId === 'company-server@present').continuesFrom, 'company-server@past')
  assert.equal(g.nodes.find(n => n.id === 'snapshot.company_server.present').continuesFrom, 'company-server@past')
  assert.equal(g.snapshots.find(s => s.snapshotId === 'company-server@future').continuesFrom, 'company-server@present', 'the plan still continues from the present')
  assert.equal(g.occurrences.filter(o => o.snapshotId === 'company-server@past').length, 2, 'only the root and the part given')
  const entry = g.membrainLog.at(-1)
  assert.equal(entry.kind, 'create_past'); assert.equal(entry.pastContinuation, 'linked')
  assert.equal(new DatabaseSync(fx.dbPath).prepare('PRAGMA user_version').get().user_version, ONTOLOGY_STORE_SCHEMA_VERSION)
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytes)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
})

test('past of a subject whose present already continues from another past: the new past stands alone and the reason is recorded', async t => {
  const fx = fixture(t, seedGraph())
  // a present over the old present makes the old one past and continues from it
  fx.store.applySnapshotCreate({ mode: 'present', subject: { existingId: 'company-server' }, components: [{ key: 'c0', parentKey: null, relation: 'runs_on', kind: 'hardware', newConcept: { label: '맥미니', body: '# 맥미니\n\n본문' } }], body: '# 새 현재\n\n본문', provenance: { confirmationId: 'x' } })
  const present = fx.store.readGraph().snapshots.find(s => s.timeSlice === 'present')
  assert.notEqual(present.continuesFrom, null); assert.equal(pastContinuationOf(fx.store.readGraph(), 'company-server'), 'alone')
  const M = '처음엔 회사 서버를 맥북 한 대로 시작했어.'
  const { m } = make(fx, { [M]: { subject: SERVER } }, draftExisting())
  const before = fx.store.readGraph(), bytes = rowBytes(fx.dbPath)
  const p = await m.propose({ message: M, turn: turnN(2) })
  assert.equal(p.confirmText, `${MEMBRAIN_PAST_TEXT.past(SERVER)}${MEMBRAIN_PAST_TEXT.standsAlone}`)
  const job = await confirmAndWait(m, p)
  assert.equal(job.status, 'done')
  const g = fx.store.readGraph()
  const created = g.snapshots.find(s => s.snapshotId.endsWith('@past') || (s.timeSlice === 'past' && !before.snapshots.some(b => b.snapshotId === s.snapshotId)))
  assert.equal(created.continuesFrom, null); assert.equal('pastTime' in created, false)
  assert.equal(g.snapshots.find(s => s.timeSlice === 'present').continuesFrom, present.continuesFrom, 'the present keeps what it continued from')
  assert.equal(g.membrainLog.at(-1).pastContinuation, 'none_present_already_continues')
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  await m.revert({ changeId: job.changeId })
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytes)
})

test('past of a new subject (no present anywhere): a subject with only a past is created; a later present for it continues from nothing and the past stays', async t => {
  const fx = fixture(t, systemOnlyGraph())
  const M = '작년까지는 NAS 하나로 버텼어.'
  const { m } = make(fx, { [M]: { time: LAST_YEAR } }, draft({ time_expression: '작년' }))
  const before = fx.store.readGraph(), bytes = rowBytes(fx.dbPath)
  const p = await m.propose({ message: M, turn: turnN(1) })
  assert.equal(p.confirmText, `${MEMBRAIN_PAST_TEXT.pastNew} ${PLAN_TIME_TEXT.year(2025)}`)
  const job = await confirmAndWait(m, p)
  assert.equal(job.status, 'done')
  const g = fx.store.readGraph()
  assert.equal(g.snapshots.length, 1); assert.equal(g.snapshots[0].timeSlice, 'past'); assert.equal(g.snapshots[0].status, 'superseded')
  assert.equal(g.membrainLog.at(-1).pastContinuation, 'none_no_present')
  assert.equal(g.nodes.some(n => n.label === '사무실 NAS'), true)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  await m.revert({ changeId: job.changeId })
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytes)
})

test('an existing subject that has only a plan gets a past without touching the plan', async t => {
  const g0 = seedGraph()
  const fx = fixture(t, g0)
  fx.store.applySnapshotTransition({ kind: 'cancel', snapshotId: 'company-server@future', provenance: { confirmationId: 'c' } }) // plan becomes a cancelled past
  const before = fx.store.readGraph()
  const M = '처음엔 회사 서버를 맥북 한 대로 시작했어.'
  const { m } = make(fx, { [M]: { subject: SERVER } }, draftExisting())
  const p = await m.propose({ message: M, turn: turnN(1) })
  assert.equal(p.status, 'proposal')
  const job = await confirmAndWait(m, p)
  assert.equal(job.status, 'done')
  const g = fx.store.readGraph()
  assert.equal(g.snapshots.find(s => s.snapshotId === 'company-server@future').continuesFrom, before.snapshots.find(s => s.snapshotId === 'company-server@future').continuesFrom)
  assert.equal(g.membrainLog.at(-1).kind, 'create_past')
})

test('time arithmetic looking back: 작년 sent 2026-12-01 = 2025-01-01..2025-12-31; 재작년, 지난달, 3월, 2분기', () => {
  const p = o => planPeriod({ sentAt: SENT, direction: 'past', ...o })
  assert.deepEqual(p({ unit: 'year', offset: 'last' }), { start: '2025-01-01', end: '2025-12-31' })
  assert.deepEqual(p({ unit: 'year', offset: 'before_last' }), { start: '2024-01-01', end: '2024-12-31' })
  assert.deepEqual(p({ unit: 'month', offset: 'last' }), { start: '2026-11-01', end: '2026-11-30' })
  assert.deepEqual(p({ unit: 'month', offset: 'named', month: 3 }), { start: '2026-03-01', end: '2026-03-31' }, 'a named month not after now is this year')
  assert.deepEqual(p({ unit: 'month', offset: 'named', month: 12 }), { start: '2026-12-01', end: '2026-12-31' })
  assert.deepEqual(planPeriod({ sentAt: Date.parse('2026-03-05T10:00:00+09:00'), direction: 'past', unit: 'month', offset: 'named', month: 11 }), { start: '2025-11-01', end: '2025-11-30' }, 'a named month after now is last year')
  assert.deepEqual(planPeriod({ sentAt: Date.parse('2026-01-15T10:00:00+09:00'), direction: 'past', unit: 'month', offset: 'last' }), { start: '2025-12-01', end: '2025-12-31' }, 'across the new year')
  assert.deepEqual(planPeriod({ sentAt: Date.parse('2026-01-15T10:00:00+09:00'), direction: 'past', unit: 'quarter', offset: 'last' }), { start: '2025-10-01', end: '2025-12-31' })
  assert.deepEqual(p({ unit: 'quarter', offset: 'named', part: 'q2' }), { start: '2026-04-01', end: '2026-06-30' })
  assert.deepEqual(p({ unit: 'day', offset: 'last' }), { start: '2026-11-30', end: '2026-11-30' })
  assert.equal(p({ unit: 'year', offset: 'next' }), null, 'a future offset does not fit a past')
  assert.equal(planPeriod({ sentAt: SENT, unit: 'year', offset: 'last' }), null, 'and a past offset does not fit a plan')
  assert.deepEqual(planPeriod({ sentAt: SENT, unit: 'year', offset: 'next' }), { start: '2027-01-01', end: '2027-12-31' }, 'plans are counted as before')
  assert.equal(planPeriod({ sentAt: SENT, direction: 'sideways', unit: 'year', offset: 'last' }), null)
})

test('not a past state: question, assumption, someone else, a present state, an unsure answer → no proposal and no time call', async t => {
  const fx = fixture(t, seedGraph())
  const Ms = ['작년에는 서버가 뭐였지?', '만약 작년에 NAS로 했다면 어땠을까?', 'B사는 작년까지 NAS 하나로 버텼대.', '지금은 NAS로 쓰고 있어.']
  for (const M of Ms) {
    const { m, calls } = make(fx, { [M]: { statement: M.startsWith('지금') ? 'present' : 'neither', time: LAST_YEAR } }, draftExisting())
    const p = await m.propose({ message: M, turn: turnN(1) })
    if (M.startsWith('지금')) { assert.equal(p.status, 'proposal'); assert.doesNotMatch(p.confirmText, /지난 상태/); assert.equal(calls.length, 2); continue }
    assert.equal(p.status, 'none', M); assert.equal(calls.length, 2, 'plan timeline + statement only: no time call for something that is not a past state')
  }
  // unsure statement
  const client = { decide: async request => ({ answers: { statement: choice('past', 0.4) }, model: 'fake', usage: USAGE, latencyMs: 1 }) }
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, past: () => true, now: () => SENT, store: () => fx.store, client, writeText: async () => draftExisting() })
  assert.equal((await m.propose({ message: '작년까지 NAS', turn: turnN(9) })).status, 'uncertain')
})

test('a failing time call never blocks the past state; an undated or other-event time records only the words', async t => {
  const fx = fixture(t, seedGraph())
  let n = 0
  const base = decisionClient({ x: { subject: SERVER } }, [])
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, past: () => true, now: () => SENT, store: () => fx.store,
    client: { decide: async request => { if (++n === 3) throw new Error('down'); return base.decide(request) } }, writeText: async () => draftExisting() })
  const p = await m.propose({ message: 'x', turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.pastTime, undefined); assert.equal(p.confirmText, `${MEMBRAIN_PAST_TEXT.past(SERVER)}${MEMBRAIN_PAST_TEXT.linksCurrent}`)
  const fy = fixture(t, seedGraph())
  const M = '이사 전까지는 회사 서버를 NAS 한 대로 썼어.'
  const other = make(fy, { [M]: { subject: SERVER, time: { presence: 'has', basis: 'other_event', unit: 'day', offset: 'last' } } }, draftExisting({ time_expression: '이사 전까지' }))
  const q = await other.m.propose({ message: M, turn: turnN(1) })
  assert.match(q.confirmText, new RegExp(PLAN_TIME_TEXT.undated.replace(/[()]/g, '\\$&')))
  const job = await confirmAndWait(other.m, q)
  assert.equal(job.status, 'done')
  assert.deepEqual(fy.store.readGraph().snapshots.find(s => s.timeSlice === 'past').pastTime, { expression: '이사 전까지', basis: 'other_event', unit: null, start: null, end: null })
})

test('flag off: the statement question and every call are exactly as before; a model that answers past is not acted on; nothing in the stored bytes', async t => {
  const fx = fixture(t, seedGraph())
  const M = '작년까지는 회사 서버를 NAS 한 대로 버텼어.'
  const off = make(fx, { [M]: { statement: 'past', subject: SERVER, time: LAST_YEAR } }, draftExisting(), { past: false })
  const bytes = rowBytes(fx.dbPath)
  const p = await off.m.propose({ message: M, turn: turnN(1) })
  assert.notEqual(p.status, 'proposal')
  assert.equal(off.calls.length, 2); const statementCall = off.calls.find(c => c.questions.some(q => q.name === 'statement')); assert.deepEqual(statementCall.questions[0].choices.map(c => c.value), ['present', 'plan', 'neither'])
  assert.equal(JSON.stringify(statementCall.questions[0].choices.map(c => c.description)), JSON.stringify([STATEMENT_KINDS.present, STATEMENT_KINDS.plan, STATEMENT_KINDS.neither]))
  assert.equal(rowBytes(fx.dbPath), bytes)
  // a stale proposal made while the flag was on cannot be written once it is off
  let on = true
  const calls = []
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, past: () => on, now: () => SENT, store: () => fx.store, client: decisionClient({ [M]: { subject: SERVER } }, calls), writeText: async () => draftExisting() })
  const q = await m.propose({ message: M, turn: turnN(2) }); on = false
  const job = await confirmAndWait(m, q)
  assert.equal(job.status, 'failed'); assert.equal(job.reason, 'disabled'); assert.equal(rowBytes(fx.dbPath), bytes)
  // the flag needs the create flag
  const noCreate = createMembrainOntology({ enabled: () => true, createEnabled: () => false, past: () => true, now: () => SENT, store: () => fx.store, client: decisionClient({}, []), writeText: async () => draftExisting() })
  assert.notEqual((await noCreate.propose({ message: M, turn: turnN(3) })).status, 'proposal')
  assert.ok(PAST_STATEMENT.length > 0)
})

test('while the other decision provider answers: the past judgment rests (kind membrain_create), nothing is proposed', async t => {
  assert.equal(judgmentKindOf({ questions: pastTimeQuestions().map(q => ({ name: q.name })) }), 'membrain_create')
  assert.equal(judgmentKindOf({ questions: planTimeQuestions().map(q => ({ name: q.name })) }), 'membrain_create')
  assert.ok(PROVIDER_SETTINGS.openai.rest.includes('membrain_create'))
  const fx = fixture(t, seedGraph())
  const { m, calls } = make(fx, { 'x': { subject: SERVER, time: LAST_YEAR } }, draftExisting(), { fallbackActive: () => true })
  const p = await m.propose({ message: 'x', turn: turnN(1) })
  assert.deepEqual([p.status, p.reason, calls.length], ['skipped', 'provider_fallback', 0])
})

test('store: bad past input is refused and writes nothing; pastTime only with mode past, plannedTime only with mode plan', t => {
  const fx = fixture(t, seedGraph())
  const bytes = rowBytes(fx.dbPath), good = { basis: 'sent_at', unit: 'year', start: '2025-01-01', end: '2025-12-31', expression: '작년' }
  const base = { subject: { existingId: 'company-server' }, components: [{ key: 'c0', parentKey: null, relation: 'runs_on', kind: 'hardware', newConcept: { label: 'NAS 한 대', body: '# x\n\n본문' } }], body: '# x\n\n본문', provenance: { confirmationId: 'x' } }
  const bad = args => { assert.throws(() => fx.store.applySnapshotCreate({ ...base, ...args }), e => e.code === 'INVALID_ONTOLOGY_CHANGE', JSON.stringify(args).slice(0, 80)); assert.equal(rowBytes(fx.dbPath), bytes) }
  bad({ mode: 'present', pastTime: good }); bad({ mode: 'plan', pastTime: good }); bad({ mode: 'past', plannedTime: good })
  bad({ mode: 'past', pastTime: { ...good, start: '2025-12-31', end: '2025-01-01' } }); bad({ mode: 'past', pastTime: { ...good, extra: 1 } })
  bad({ mode: 'past', pastTime: { ...good, basis: 'other_event' } }); bad({ mode: 'sideways' })
  bad({ mode: 'plan', plannedTime: { ...good, unit: 'decade' } })
})

test('plan change with a new time: plannedTime is added to a plan that had none, shown in the confirmation, and revert leaves the plan bytes as before (no field)', async t => {
  const fx = fixture(t, seedGraph())
  const FUTURE = 'company-server@future'
  const M = '서버 랙 말고 NAS로 가기로 했어. 내년 3월에 옮길 거야.'
  const before = fx.store.readGraph(), bytes = rowBytes(fx.dbPath)
  assert.equal('plannedTime' in before.snapshots.find(s => s.snapshotId === FUTURE), false)
  const calls = []
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, planTime: () => true, now: () => SENT, store: () => fx.store,
    client: decisionClient({ [M]: { transition: 'changed', time: { presence: 'has', basis: 'sent_at', unit: 'month', offset: 'named', month: '3' } } }, calls),
    writeText: async ({ prompt }) => (/Reply with only the short name/.test(prompt) ? 'NAS' : '# x\n\n서버 대신 NAS를 둔다.') })
  const p = await m.propose({ message: M, turn: turnN(1) })
  assert.equal(p.kind, 'change')
  assert.deepEqual(p.plannedTime, { expression: null, basis: 'sent_at', unit: 'month', start: '2027-03-01', end: '2027-03-31' })
  assert.match(p.confirmText, new RegExp(MEMBRAIN_PAST_TEXT.planTimeChanged('\\(2027년 3월\\)') + '$'))
  assert.equal(rowBytes(fx.dbPath), bytes, 'a proposal writes nothing')
  const job = await confirmAndWait(m, p)
  assert.equal(job.status, 'done')
  const g = fx.store.readGraph()
  assert.deepEqual(g.snapshots.find(s => s.snapshotId === FUTURE).plannedTime, { basis: 'sent_at', unit: 'month', start: '2027-03-01', end: '2027-03-31', expression: null })
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  const back = fx.store.readGraph()
  assert.equal('plannedTime' in back.snapshots.find(s => s.snapshotId === FUTURE), false)
  assert.equal(withoutLog(back), withoutLog(before)); assert.equal(rowBytes(fx.dbPath), bytes, 'bytes identical, the field is gone again')
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
})

test('plan change replaces an existing plannedTime and revert restores the old one; a change without a new time keeps it; flag off never asks', async t => {
  const fx = fixture(t, seedGraph())
  const FUTURE = 'company-server@future'
  const old = { expression: '내년', basis: 'sent_at', unit: 'year', start: '2027-01-01', end: '2027-12-31' }
  const first = fx.store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: '# x\n\n본문', provenance: { confirmationId: 'a' }, plannedTime: old })
  const mid = fx.store.readGraph(), bytes = rowBytes(fx.dbPath)
  const next = { expression: null, basis: 'sent_at', unit: 'month', start: '2027-03-01', end: '2027-03-31' }
  const second = fx.store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: '# x\n\n본문 둘', provenance: { confirmationId: 'b' }, plannedTime: next })
  assert.deepEqual(fx.store.readGraph().snapshots.find(s => s.snapshotId === FUTURE).plannedTime, next)
  assert.equal(fx.store.readGraph().membrainLog.at(-1).changes.some(c => c.absentBefore), false)
  fx.store.revertChange(second.changeId)
  assert.deepEqual(fx.store.readGraph().snapshots.find(s => s.snapshotId === FUTURE).plannedTime, old)
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(mid)); assert.equal(rowBytes(fx.dbPath), bytes)
  // no plannedTime argument: the plan's time is left alone
  fx.store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: '# x\n\n본문 셋', provenance: { confirmationId: 'c' } })
  assert.deepEqual(fx.store.readGraph().snapshots.find(s => s.snapshotId === FUTURE).plannedTime, old)
  assert.throws(() => fx.store.applySnapshotTransition({ kind: 'cancel', snapshotId: FUTURE, provenance: { confirmationId: 'd' }, plannedTime: old }), e => e.code === 'INVALID_ONTOLOGY_CHANGE')
  assert.throws(() => fx.store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: '# x\n\ny', provenance: { confirmationId: 'd' }, plannedTime: { ...old, start: null } }), e => e.code === 'INVALID_ONTOLOGY_CHANGE')
  void first
  // the flag off: no time call, no time in the proposal
  const fy = fixture(t, seedGraph())
  const M = '서버 랙 말고 NAS로 가기로 했어. 내년 3월에 옮길 거야.'
  const calls = []
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, planTime: () => false, now: () => SENT, store: () => fy.store,
    client: decisionClient({ [M]: { transition: 'changed', time: { presence: 'has', basis: 'sent_at', unit: 'month', offset: 'named', month: '3' } } }, calls), writeText: async () => '# x\n\n본문' })
  const p = await m.propose({ message: M, turn: turnN(1) })
  assert.equal(p.kind, 'change'); assert.equal('plannedTime' in p, false); assert.equal(calls.some(c => c.questions.some(q => q.name === 'time_presence')), false)
  assert.equal(p.confirmText, MEMBRAIN_CHANGE_TEXT.confirm(p.title, p.structure ? { from: p.structure.from, to: p.structure.to } : null))
})

test('readChangeTime: no time, unsure, undated, other base and a failing call find nothing (the plan keeps its time)', async () => {
  const mk = answers => ({ decide: async () => ({ answers, model: 'fake', usage: USAGE, latencyMs: 1 }) })
  assert.equal((await readChangeTime({ message: 'x', client: mk({ time_presence: choice('none') }), sentAt: SENT })).found, false)
  assert.equal((await readChangeTime({ message: 'x', client: mk({ time_presence: choice('has', 0.4) }), sentAt: SENT })).found, false)
  assert.equal((await readChangeTime({ message: 'x', client: mk({ time_presence: choice('has'), time_basis: choice('other_event'), time_unit: choice('day') }), sentAt: SENT })).found, false)
  assert.equal((await readChangeTime({ message: 'x', client: { decide: async () => { throw new Error('down') } }, sentAt: SENT })).found, false)
  assert.equal((await readChangeTime({ message: 'x', client: null })).found, false)
})
