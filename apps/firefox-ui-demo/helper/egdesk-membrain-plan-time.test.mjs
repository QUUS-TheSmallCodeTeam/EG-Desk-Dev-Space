import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore, ONTOLOGY_STORE_SCHEMA_VERSION } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { MEMBRAIN_CREATE_TEXT, CREATE_NONE, checkCreateDraft } from './egdesk-membrain-create.mjs'
import { PLAN_TIME_TEXT, planPeriod, planTimeQuestions, planTimeSuffix, readPlanTime } from './egdesk-membrain-plan-time.mjs'
import { isOntologySelfDescription } from './egdesk-context-setup.mjs'

// Round l (L112): a plan's time. Fake decision client and fake engine; the clock is fixed at the message's send time, 2026-12-01 02:11 KST.
const SENT = Date.parse('2026-12-01T02:11:00+09:00')
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
function systemOnlyGraph() {
  const g = JSON.parse(JSON.stringify(seedGraph))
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
// script: message → { time: { presence, basis, unit, offset, month, part, day } | undefined }; every message here is a plan of a new thing.
const DEFAULT_TIME = { presence: 'none', basis: 'unknown', unit: 'year', offset: 'this', month: 'none', part: 'whole', day: 'none' }
function decisionClient(script, calls) {
  return { decide: async request => {
    calls.push(request)
    const said = request.input.replace(/^Message:\n/, '').split('\n')[0]
    const entry = script[said] ?? {}
    const time = { ...DEFAULT_TIME, ...(entry.time ?? {}) }
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'statement') answers.statement = choice(entry.statement ?? 'plan')
      else if (q.name === 'subject') answers.subject = choice(CREATE_NONE)
      else if (q.name.startsWith('time_')) {
        const key = q.name.slice(5)
        assert.ok(q.choices.some(c => c.value === time[key]), `${q.name} has the option ${time[key]}`)
        answers[q.name] = choice(time[key], entry.unsureOn === q.name ? 0.4 : 0.95)
      } else answers[q.name] = choice(q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
// Main merge: L114 made `links` a required draft key, so the fixture draft carries an empty list (as the L101 test does).
const draft = (extra = {}) => JSON.stringify({ subject: '새 서버', components: [{ name: '서버랙', use: null, parent: null, relation: 'runs_on', kind: 'hardware' }], links: [], body: '# 새 서버\n\n계획입니다.', ...extra })
function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-plan-time-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(systemOnlyGraph())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath, store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
const rowBytes = dbPath => { const db = new DatabaseSync(dbPath); try {
  return JSON.stringify(['ontology_concepts', 'ontology_snapshots', 'ontology_occurrences', 'ontology_edges', 'ontology_reference_edges'].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY position`).all())) } finally { db.close() } }
const withoutLog = graph => { const copy = JSON.parse(JSON.stringify(graph)); delete copy.membrainLog; return JSON.stringify(copy) }
function make(fx, script, engine, { planTime = true, createEnabled = true } = {}) {
  const calls = [], prompts = []
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => createEnabled, planTime: () => planTime, now: () => SENT, store: () => fx.store, client: decisionClient(script, calls),
    writeText: async ({ prompt }) => { prompts.push(prompt); return typeof engine === 'function' ? engine(prompt) : engine } })
  return { m, calls, prompts }
}
const run = async (fx, message, time, engine, options = {}) => {
  const { m, calls, prompts } = make(fx, { [message]: { time, ...(options.entry ?? {}) } }, engine, options)
  const before = fx.store.readGraph(), bytes = rowBytes(fx.dbPath)
  const p = await m.propose({ message, turn: turnN(1) })
  return { m, calls, prompts, p, before, bytes }
}
const finish = async (ctx, fx) => {
  const job = await waitJob(ctx.m, ctx.m.confirm({ proposalId: ctx.p.proposalId, turn: turnN(1) }).jobId)
  assert.equal(job.status, 'done')
  const g = fx.store.readGraph()
  return { job, g, snapshot: g.snapshots.find(s => s.timeSlice === 'future') }
}

test('"내년" sent 2026-12-01 → 2027-01-01..2027-12-31; the confirmation says (2027년); revert is byte-exact', async t => {
  const fx = fixture(t)
  const M = '내년엔 새 서버로 바꿀 거야.'
  const ctx = await run(fx, M, { presence: 'has', basis: 'sent_at', unit: 'year', offset: 'next' }, draft({ time_expression: '내년' }))
  assert.equal(ctx.p.status, 'proposal')
  assert.equal(ctx.p.confirmText, `${MEMBRAIN_CREATE_TEXT.planNew} (2027년)`)
  assert.equal(PLAN_TIME_TEXT.year(2027), '(2027년)')
  assert.deepEqual(ctx.p.plannedTime, { basis: 'sent_at', unit: 'year', start: '2027-01-01', end: '2027-12-31' })
  assert.equal(ctx.calls.length, 2); assert.deepEqual(ctx.calls[1].questions.map(q => q.name), ['time_presence', 'time_basis', 'time_unit', 'time_offset', 'time_month', 'time_part', 'time_day'])
  assert.equal(JSON.stringify(fx.store.readGraph()), JSON.stringify(ctx.before), 'a proposal writes nothing')
  const { job, g, snapshot } = await finish(ctx, fx)
  assert.deepEqual(snapshot.plannedTime, { expression: '내년', basis: 'sent_at', unit: 'year', start: '2027-01-01', end: '2027-12-31' })
  assert.match(ctx.prompts[0], /"time_expression"/)
  assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
  assert.equal(new DatabaseSync(fx.dbPath).prepare('PRAGMA user_version').get().user_version, ONTOLOGY_STORE_SCHEMA_VERSION)
  assert.equal(g.membrainLog.at(-1).kind, 'create_plan')
  assert.equal((await ctx.m.revert({ changeId: job.changeId })).status, 'reverted')
  assert.equal(withoutLog(fx.store.readGraph()), withoutLog(ctx.before)); assert.equal(rowBytes(fx.dbPath), ctx.bytes)
})

test('"다음 달 말" → 2027-01-21..2027-01-31; "12월 첫째 주" → 2026-12-01..2026-12-07 (stored in the plan, confirmation shows the range)', async t => {
  const fx = fixture(t)
  const a = await run(fx, '다음 달 말에 새 서버로 바꿀 거야.', { presence: 'has', basis: 'sent_at', unit: 'month', offset: 'next', part: 'late' }, draft({ time_expression: '다음 달 말' }))
  assert.equal(a.p.confirmText, `${MEMBRAIN_CREATE_TEXT.planNew} ${PLAN_TIME_TEXT.range('2027-01-21', '2027-01-31')}`)
  assert.deepEqual((await finish(a, fx)).snapshot.plannedTime, { expression: '다음 달 말', basis: 'sent_at', unit: 'month', start: '2027-01-21', end: '2027-01-31' })
  const fy = fixture(t)
  const b = await run(fy, '12월 첫째 주에 새 서버로 바꿀 거야.', { presence: 'has', basis: 'sent_at', unit: 'week', offset: 'named', month: '12', part: 'week_1' }, draft({ time_expression: '12월 첫째 주' }))
  assert.equal(b.p.confirmText, `${MEMBRAIN_CREATE_TEXT.planNew} ${PLAN_TIME_TEXT.range('2026-12-01', '2026-12-07')}`)
  assert.deepEqual((await finish(b, fy)).snapshot.plannedTime, { expression: '12월 첫째 주', basis: 'sent_at', unit: 'week', start: '2026-12-01', end: '2026-12-07' })
})

test('another event as the base: the words are recorded, dates stay empty, no calendar arithmetic', async t => {
  const fx = fixture(t)
  const ctx = await run(fx, '설 연휴 끝나고 새 서버로 바꿀 거야.', { presence: 'has', basis: 'other_event', unit: 'day', offset: 'next' }, draft({ time_expression: '설 연휴 끝나고' }))
  assert.equal(ctx.p.confirmText, `${MEMBRAIN_CREATE_TEXT.planNew} ${PLAN_TIME_TEXT.undated}`)
  assert.deepEqual(ctx.p.plannedTime, { basis: 'other_event', unit: null, start: null, end: null })
  assert.deepEqual((await finish(ctx, fx)).snapshot.plannedTime, { expression: '설 연휴 끝나고', basis: 'other_event', unit: null, start: null, end: null })
})

test('base unknown, or any unsure counting answer: dates stay empty; the words that are not in the message are dropped', async t => {
  const fx = fixture(t)
  const unknown = await run(fx, '언젠가 새 서버로 바꿀 거야.', { presence: 'has', basis: 'unknown', unit: 'year' }, draft({ time_expression: '언젠가' }))
  assert.deepEqual((await finish(unknown, fx)).snapshot.plannedTime, { expression: '언젠가', basis: 'unknown', unit: null, start: null, end: null })
  const fy = fixture(t)
  const unsure = await run(fy, '내년엔 새 서버로 바꿀 거야.', { presence: 'has', basis: 'sent_at', unit: 'year', offset: 'next' }, draft({ time_expression: '모레' }), { entry: { unsureOn: 'time_offset' } })
  assert.deepEqual(unsure.p.plannedTime, { basis: 'sent_at', unit: 'year', start: null, end: null })
  assert.deepEqual((await finish(unsure, fy)).snapshot.plannedTime, { expression: null, basis: 'sent_at', unit: 'year', start: null, end: null }, 'a quote that is not in the message is not recorded')
  const fz = fixture(t)
  const nothing = await run(fz, '언젠가 새 서버로 바꿀 거야.', { presence: 'has', basis: 'other_event', unit: 'day' }, draft({ time_expression: null }))
  assert.deepEqual((await finish(nothing, fz)).snapshot.plannedTime, undefined, 'another event and no quoted words: nothing to record')
})

test('no time expression: plain confirmation, no plannedTime, no time key in the engine prompt', async t => {
  const fx = fixture(t)
  const ctx = await run(fx, '새 서버로 바꿀 거야.', { presence: 'none' }, draft())
  assert.equal(ctx.p.confirmText, MEMBRAIN_CREATE_TEXT.planNew); assert.equal(ctx.p.plannedTime, undefined)
  assert.equal(ctx.calls.length, 2)
  const { snapshot } = await finish(ctx, fx)
  assert.equal('plannedTime' in snapshot, false); assert.doesNotMatch(ctx.prompts[0], /time_expression/)
})

test('flag off: same calls, same confirmation, same stored bytes as a build without the flag; a present state never asks about time', async t => {
  const fx = fixture(t), fy = fixture(t)
  const M = '내년엔 새 서버로 바꿀 거야.'
  const off = await run(fx, M, { presence: 'has', basis: 'sent_at', unit: 'year', offset: 'next' }, draft(), { planTime: false })
  assert.equal(off.calls.length, 1); assert.deepEqual(off.calls[0].questions.map(q => q.name), ['statement'])
  assert.equal(off.p.confirmText, MEMBRAIN_CREATE_TEXT.planNew); assert.equal('plannedTime' in off.p, false)
  assert.doesNotMatch(JSON.stringify(off.p), /plannedTime/)
  const { snapshot } = await finish(off, fx)
  assert.equal('plannedTime' in snapshot, false); assert.doesNotMatch(off.prompts[0], /time_expression/)
  // the flag needs the create flag too
  const noCreate = await run(fy, M, { presence: 'has', basis: 'sent_at', unit: 'year', offset: 'next' }, draft(), { createEnabled: false })
  assert.equal(noCreate.calls.length, 0); assert.notEqual(noCreate.p.status, 'proposal')
  // an engine that adds the time key while the flag is off is refused (the draft schema is unchanged)
  assert.equal(checkCreateDraft(draft({ time_expression: '내년' }), {}).reason, 'engine_draft_rejected')
  const present = make(fixture(t), { 'p': { statement: 'present', time: { presence: 'has', basis: 'sent_at' } } }, draft())
  const q = await present.m.propose({ message: 'p', turn: turnN(3) })
  assert.equal(q.status, 'proposal'); assert.equal(present.calls.length, 1)
})

test('a failing time call never blocks the plan', async t => {
  const fx = fixture(t)
  let n = 0
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, planTime: () => true, now: () => SENT, store: () => fx.store,
    client: { decide: async request => { if (++n === 2) throw new Error('down'); return decisionClient({}, [] ).decide(request) } }, writeText: async () => draft() })
  const p = await m.propose({ message: '내년엔 새 서버', turn: turnN(1) })
  assert.equal(p.status, 'proposal'); assert.equal(p.confirmText, MEMBRAIN_CREATE_TEXT.planNew)
})

test('planPeriod: calendar arithmetic in Asia/Seoul', () => {
  const at = text => Date.parse(text)
  const p = (sentAt, o) => planPeriod({ sentAt, ...o })
  assert.deepEqual(p(SENT, { unit: 'year', offset: 'next' }), { start: '2027-01-01', end: '2027-12-31' })
  // 2026-12-31 15:30 UTC is already 2027-01-01 00:30 in Seoul: "next year" is 2028
  assert.deepEqual(p(at('2026-12-31T15:30:00Z'), { unit: 'year', offset: 'next' }), { start: '2028-01-01', end: '2028-12-31' })
  assert.deepEqual(p(at('2026-12-31T14:30:00Z'), { unit: 'year', offset: 'next' }), { start: '2027-01-01', end: '2027-12-31' })
  assert.deepEqual(p(SENT, { unit: 'month', offset: 'this' }), { start: '2026-12-01', end: '2026-12-31' })
  assert.deepEqual(p(SENT, { unit: 'month', offset: 'after_next' }), { start: '2027-02-01', end: '2027-02-28' })
  assert.deepEqual(p(SENT, { unit: 'month', offset: 'named', month: 2, part: 'early' }), { start: '2027-02-01', end: '2027-02-10' })
  assert.deepEqual(p(SENT, { unit: 'quarter', offset: 'next' }), { start: '2027-01-01', end: '2027-03-31' })
  assert.deepEqual(p(SENT, { unit: 'quarter', offset: 'named', part: 'q3' }), { start: '2027-07-01', end: '2027-09-30' })
  assert.deepEqual(p(SENT, { unit: 'week', offset: 'next' }), { start: '2026-12-07', end: '2026-12-13' }) // 2026-12-01 is a Tuesday
  assert.deepEqual(p(SENT, { unit: 'week', offset: 'named', month: 2, part: 'week_last' }), { start: '2027-02-22', end: '2027-02-28' })
  assert.deepEqual(p(SENT, { unit: 'day', offset: 'next' }), { start: '2026-12-02', end: '2026-12-02' })
  assert.deepEqual(p(SENT, { unit: 'day', offset: 'named', month: 12, day: 25 }), { start: '2026-12-25', end: '2026-12-25' })
  assert.deepEqual(p(Date.parse('2026-12-15T10:00:00+09:00'), { unit: 'day', offset: 'named', day: 10 }), { start: '2027-01-10', end: '2027-01-10' }, 'a named day already past this month means next month')
  assert.deepEqual(p(SENT, { unit: 'day', offset: 'named', day: 1 }), { start: '2026-12-01', end: '2026-12-01' }, 'today itself still counts')
  assert.equal(p(SENT, { unit: 'day', offset: 'named', month: 2, day: 30 }), null)
  assert.equal(p(SENT, { unit: 'year', offset: 'named' }), null)
  assert.equal(p(SENT, { unit: 'week', offset: 'named', part: 'whole' }), null)
  assert.equal(p(NaN, { unit: 'year', offset: 'next' }), null)
})

test('readPlanTime and suffix: absent or unsure presence reads as no time; the suffix shapes', () => {
  const answers = values => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, choice(v)]))
  assert.equal(readPlanTime(answers({ time_presence: 'none' }), { sentAt: SENT }), null)
  assert.equal(readPlanTime({ time_presence: choice('has', 0.4) }, { sentAt: SENT }), null)
  assert.equal(readPlanTime({}, { sentAt: SENT }), null)
  assert.equal(planTimeSuffix(null), '')
  assert.equal(planTimeSuffix({ start: '2027-01-01', end: '2027-03-31' }), PLAN_TIME_TEXT.quarter(2027, 1))
  assert.equal(planTimeSuffix({ start: '2027-02-01', end: '2027-02-28' }), PLAN_TIME_TEXT.month(2027, 2))
  assert.equal(planTimeSuffix({ start: '2026-12-25', end: '2026-12-25' }), PLAN_TIME_TEXT.day('2026-12-25'))
  assert.equal(planTimeQuestions().length, 7)
})
