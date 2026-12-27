import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openWorkflowStore } from './egdesk-workflow-store.mjs'
import { openDiskActJournal } from './egdesk-browser-procedure-disk-journal.mjs'
import { PROCEDURE_KIND, createProcedureService } from './egdesk-browser-procedure-service.mjs'
import { NON_DRIFT_CODES, PROCEDURE_AUTO_FLAG, RECENT_DURATION_CAP, STALE_FAIL_STREAK, applyRun, evaluateShortcutSuggestion, medianOf, preserveBaseSafetyGates, procedureAutoOn,
  readAutoMeta } from './egdesk-browser-procedure-auto-store.mjs'

const HOST = 'http://127.0.0.1:8770'
const ON = { EGDESK_BROWSER_PROCEDURES: 'on', EGDESK_BROWSER_PROCEDURE_AUTO: 'on' }

async function setup(t, { auto = () => true } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egd-proc-auto-'))
  const directory = path.join(root, 'store')
  const store = openWorkflowStore({ directory })
  const journal = openDiskActJournal({ filename: path.join(directory, 'procedure-journal.sqlite') })
  t.after(async () => { store.close(); journal.close(); await rm(root, { recursive: true, force: true }) })
  let clock = 1000
  const service = createProcedureService({ store, journal, now: () => ++clock, auto })
  return { store, journal, service, directory }
}
const inspect = (store, fn) => { const db = new DatabaseSync(store.filename, { readOnly: true }); try { return fn(db) } finally { db.close() } }
const autoTable = store => inspect(store, db => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'procedure_auto_meta%'").get().n)
const autoRows = store => (autoTable(store) ? inspect(store, db => db.prepare('SELECT COUNT(*) AS n FROM procedure_auto_meta').get().n) : 0)
const rawRow = (store, id) => store.records.list(PROCEDURE_KIND).find(row => row.key === id)?.json

const click = (n, label, extra = {}) => ({ id: `s${n}`, op: 'click', target: { label, role: 'button' }, expect: { kind: 'changed' }, ...extra })
const procedureOf = (labels, extra = {}) => ({ name: '주문 조회', start: { url: `${HOST}/orders` }, params: [], steps: labels.map((label, i) => (typeof label === 'string' ? click(i + 1, label) : { ...label, id: `s${i + 1}` })), ...extra })
const five = () => procedureOf(['주문', '기간', '이번 달', '상태', '조회'])
const drift = (id, stepId = 's2', done = ['s1']) => ({ id, status: 'cannot_proceed', stepId, code: 'target_not_found', done, elapsedMs: 40 })
const all = n => Array.from({ length: n }, (_, i) => `s${i + 1}`)
const fine = (id, n, elapsedMs, extra = {}) => ({ id, status: 'done', done: all(n), elapsedMs, ...extra })

test('switch: on only together with the procedures switch, and only for the exact word', () => {
  assert.equal(PROCEDURE_AUTO_FLAG, 'EGDESK_BROWSER_PROCEDURE_AUTO')
  assert.equal(procedureAutoOn(ON), true)
  for (const env of [{}, { ...ON, EGDESK_BROWSER_PROCEDURES: undefined }, { ...ON, EGDESK_BROWSER_PROCEDURE_AUTO: 'ON' }, { ...ON, EGDESK_BROWSER_PROCEDURE_AUTO: '1' }, null]) assert.equal(procedureAutoOn(env), false)
})

test('store: the table is made by the first write only; reading, listing and removing make none, and the version stays 1', async t => {
  const { store } = await setup(t)
  assert.equal(store.procedureAuto.get('proc-000000000001'), null)
  assert.deepEqual(store.procedureAuto.list(), [])
  assert.equal(store.procedureAuto.remove('proc-000000000001'), false)
  assert.equal(autoTable(store), 0)
  assert.equal(inspect(store, db => db.prepare('PRAGMA user_version').get().user_version), 1)

  store.procedureAuto.upsert('proc-000000000001', '{"a":1}', 5)
  store.procedureAuto.upsert('proc-000000000001', '{"a":2}', 6)
  assert.deepEqual(store.procedureAuto.get('proc-000000000001'), { procedureId: 'proc-000000000001', json: '{"a":2}', updatedAt: 6 })
  assert.deepEqual(store.procedureAuto.list(), [{ procedureId: 'proc-000000000001', json: '{"a":2}', updatedAt: 6 }])
  assert.equal(inspect(store, db => db.prepare('PRAGMA user_version').get().user_version), 1)
  assert.equal(store.procedureAuto.remove('proc-000000000001'), true)
  assert.equal(store.procedureAuto.remove('proc-000000000001'), false)
  assert.throws(() => store.procedureAuto.upsert('', '{}', 1), TypeError)
  assert.throws(() => store.procedureAuto.upsert('proc-000000000001', '{}', Number.NaN), TypeError)
})

test('store: a rolled back first write leaves no table, and the next write works', async t => {
  const { store } = await setup(t)
  assert.throws(() => store.transaction(() => { store.procedureAuto.upsert('proc-000000000001', '{}', 1); throw new Error('stop') }), /stop/)
  assert.equal(autoTable(store), 0)
  assert.equal(store.procedureAuto.get('proc-000000000001'), null)
  store.procedureAuto.upsert('proc-000000000001', '{}', 2)
  assert.equal(store.procedureAuto.list().length, 1)
})

test('store: a store that already holds the table opens again with its rows', async t => {
  const { store, directory } = await setup(t)
  store.procedureAuto.upsert('proc-000000000001', '{}', 7)
  store.close()
  const again = openWorkflowStore({ directory })
  try { assert.equal(again.procedureAuto.get('proc-000000000001').updatedAt, 7) } finally { again.close() }
})

test('switch off: runs, edits and removals write nothing and make no table', async t => {
  const { store, service } = await setup(t, { auto: () => false })
  const { procedure } = service.save(five())
  assert.equal(service.recordRun(drift(procedure.id)), null)
  assert.equal(service.recordRun(fine(procedure.id, 5, 100)), null)
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate: procedureOf(['주문', '조회']), candidateMs: 100 }).ok, false)
  assert.equal(service.update(procedure.id, five()).ok, true)
  assert.equal(service.update(procedure.id, five(), { expectedRevision: null, expectedUpdatedAt: 0 }).ok, true)
  assert.equal(service.remove(procedure.id), true)
  assert.equal(autoTable(store), 0)
})

test('switch off: the original clock and caller revision still apply even in the same millisecond', async t => {
  const { store } = await setup(t)
  const service = createProcedureService({ store, auto: () => false, now: () => 1000 })
  const { procedure } = service.save({ ...five(), revision: 2 })
  const edited = service.update(procedure.id, five(), { expectedRevision: null, expectedUpdatedAt: 0 })
  assert.equal(edited.ok, true)
  assert.equal(edited.procedure.updatedAt, 1000)
  assert.equal('revision' in edited.procedure, false)
  assert.equal(autoTable(store), 0)
})

test('numbers: count, rate and the middle time of whole successful runs', async t => {
  const { store, service } = await setup(t)
  const { procedure } = service.save(five())
  const before = service.getAutoMeta(procedure.id)
  assert.deepEqual(before, { runCount: 0, successCount: 0, failCount: 0, successRate: null, medianMs: null, lastRunAt: null, lastStatus: null, stale: false, staleAt: null,
    staleReason: null, staleSteps: [], stepStreaks: {}, suggestion: null })
  assert.equal(autoTable(store), 0, 'asking makes no table')
  for (const elapsed of [300, 900, 500]) service.recordRun(fine(procedure.id, 5, elapsed))
  const meta = service.getAutoMeta(procedure.id)
  assert.deepEqual([meta.runCount, meta.successCount, meta.failCount, meta.successRate, meta.medianMs, meta.lastStatus], [3, 3, 0, 100, 500, 'done'])
  assert.ok(meta.lastRunAt > 0)
  service.recordRun(drift(procedure.id))
  assert.deepEqual([service.getAutoMeta(procedure.id).successRate, service.getAutoMeta(procedure.id).lastStatus], [75, 'cannot_proceed'])
  service.recordRun(fine(procedure.id, 5, 90_000, { isResume: true, done: ['s4', 's5'] }))
  const resumed = service.getAutoMeta(procedure.id)
  assert.deepEqual([resumed.successCount, resumed.medianMs], [4, 500], 'a continued run counts but its part time does not')
  assert.equal(service.getAutoMeta('proc-000000000000'), null)
  assert.equal(service.recordRun(fine('proc-000000000000', 1, 1)), null, 'a run of a removed procedure is not kept')
  assert.equal(autoRows(store), 1)
})

test('numbers: only the newest 25 times count, and an unusable time is left out', async t => {
  const { store, service } = await setup(t)
  const { procedure } = service.save(five())
  for (let i = 1; i <= 30; i++) service.recordRun(fine(procedure.id, 5, i * 10))
  service.recordRun(fine(procedure.id, 5, Number.NaN))
  service.recordRun(fine(procedure.id, 5, -4))
  const kept = JSON.parse(store.procedureAuto.get(procedure.id).json).recentDurationsMs
  assert.equal(RECENT_DURATION_CAP, 25)
  assert.deepEqual(kept, Array.from({ length: 25 }, (_, i) => (i + 6) * 10))
  assert.deepEqual([service.getAutoMeta(procedure.id).medianMs, service.getAutoMeta(procedure.id).runCount], [180, 32])
  assert.deepEqual([medianOf([]), medianOf([4]), medianOf([1, 2]), medianOf([9, 1, 5])], [null, 4, 2, 5])
})

test('stale: the same step failing twice in a row marks it; a pass between them does not', async t => {
  const { service } = await setup(t)
  const { procedure } = service.save(five())
  assert.equal(STALE_FAIL_STREAK, 2)
  service.recordRun(drift(procedure.id))
  let meta = service.getAutoMeta(procedure.id)
  assert.deepEqual([meta.stale, meta.staleSteps, meta.stepStreaks.s2.consecutiveFails, meta.stepStreaks.s2.lastFailCode], [false, [], 1, 'target_not_found'])
  service.recordRun(fine(procedure.id, 5, 100))
  service.recordRun(drift(procedure.id))
  assert.equal(service.getAutoMeta(procedure.id).stale, false, 'the pass broke the row')
  service.recordRun({ ...drift(procedure.id, 's3', ['s1', 's2']) })
  assert.equal(service.getAutoMeta(procedure.id).stale, false, 'another step failed this time, and s2 passed')
  service.recordRun({ ...drift(procedure.id, 's3', ['s1', 's2']), code: 'page_changing' })
  meta = service.getAutoMeta(procedure.id)
  assert.deepEqual([meta.stale, meta.staleSteps, meta.staleReason, meta.stepStreaks.s3.consecutiveFails, meta.stepStreaks.s2], [true, ['s3'], 'page_changing', 2, undefined])
  assert.ok(meta.staleAt > 0)
})

test('stale: a start page that fails is kept under _start; an act that lost its step is put on the step after the last one done', async t => {
  const { service } = await setup(t)
  const { procedure } = service.save(five())
  service.recordRun({ id: procedure.id, status: 'cannot_proceed', stepId: null, code: 'TOOL_FAILED', done: [], elapsedMs: 5 })
  service.recordRun({ id: procedure.id, status: 'cannot_proceed', stepId: null, code: 'TOOL_FAILED', done: [], elapsedMs: 5 })
  assert.deepEqual([service.getAutoMeta(procedure.id).stale, service.getAutoMeta(procedure.id).staleSteps], [true, ['_start']])
  service.recordRun({ id: procedure.id, status: 'cannot_proceed', stepId: null, code: 'observe_failed', done: ['s1', 's2'], elapsedMs: 5 })
  const meta = service.getAutoMeta(procedure.id)
  assert.deepEqual([meta.stale, Object.keys(meta.stepStreaks)], [false, ['s3']], 'the start page passed this time')
})

test('stale: a stop for the person, a permission or a stopped run is not the procedure failing', async t => {
  const { store, service } = await setup(t)
  const { procedure } = service.save(five())
  for (const status of ['needs_confirm', 'human_step', 'needs_value']) service.recordRun({ id: procedure.id, status, stepId: 's2', code: 'person_only_controls', done: ['s1'], elapsedMs: 5 })
  for (const code of [...NON_DRIFT_CODES, 'BROWSER_TASK_PERMISSION_LOST', 'step_unknown']) service.recordRun({ ...drift(procedure.id), code })
  for (const code of ['aborted', 'BROWSER_INTERACTION_NOT_GRANTED', 'BROWSER_CARD_OPAQUE']) assert.ok(NON_DRIFT_CODES.has(code))
  const meta = service.getAutoMeta(procedure.id)
  assert.deepEqual([meta.runCount, meta.failCount, meta.stepStreaks, meta.stale], [0, 0, {}, false])
  assert.equal(autoTable(store), 0, 'nothing changed, so nothing was written')
})

test('stale: a run by hand that works clears it, and so does the person', async t => {
  const { service } = await setup(t)
  const { procedure } = service.save(five())
  const twice = () => { service.recordRun(drift(procedure.id)); service.recordRun(drift(procedure.id)); assert.equal(service.getAutoMeta(procedure.id).stale, true) }
  twice()
  service.recordRun(fine(procedure.id, 5, 100))
  let meta = service.getAutoMeta(procedure.id)
  assert.deepEqual([meta.stale, meta.staleSteps, meta.staleAt, meta.staleReason, meta.stepStreaks], [false, [], null, null, {}])
  twice()
  service.recordRun(fine(procedure.id, 5, 100, { isResume: true, done: ['s4', 's5'] }))
  assert.equal(service.getAutoMeta(procedure.id).stale, true, 'a continued run that skipped s2 says nothing of s2')
  const cleared = service.clearStale(procedure.id)
  assert.equal(cleared.ok, true)
  meta = service.getAutoMeta(procedure.id)
  assert.deepEqual(cleared.auto, meta)
  assert.deepEqual([meta.stale, meta.staleSteps, meta.staleReason, meta.stepStreaks, meta.failCount], [false, [], null, {}, 4])
  assert.deepEqual(service.clearStale('proc-000000000000'), { ok: false, notFound: true })
})

test('list: every summary keeps its six keys and gets a light auto view without the draft', async t => {
  const { service } = await setup(t)
  const { procedure } = service.save(five())
  service.save({ ...five(), name: '둘째' })
  service.recordRun(fine(procedure.id, 5, 1000))
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate: procedureOf(['주문', '조회']), candidateMs: 700, clientThreadId: 't1' }).ok, true)
  assert.deepEqual(Object.keys(service.list()[0]), ['id', 'name', 'host', 'stepCount', 'paramNames', 'updatedAt'])
  const rows = service.listWithAuto()
  assert.deepEqual(rows.map(row => row.name), ['둘째', '주문 조회'])
  assert.deepEqual(rows[0].auto, { runCount: 0, successCount: 0, failCount: 0, successRate: null, medianMs: null, lastRunAt: null, stale: false, staleSteps: [], staleReason: null,
    hasPendingSuggestion: false, suggestionPreview: null })
  const { suggestionPreview, ...light } = rows[1].auto
  assert.deepEqual([light.hasPendingSuggestion, light.medianMs], [true, 1000])
  assert.deepEqual(Object.keys(suggestionPreview), ['id', 'baseStepsCount', 'candidateStepsCount', 'baseMedianMs', 'candidateMs', 'reason', 'createdAt'])
  assert.doesNotMatch(JSON.stringify(rows), /draft|t1|sourceClientThreadId|recentDurationsMs/)
})

test('suggestion: fewer steps is kept as a pending idea; the saved procedure stays byte for byte', async t => {
  const { store, service } = await setup(t)
  const { procedure } = service.save(five())
  const before = rawRow(store, procedure.id)
  const made = service.proposeShortcut({ id: procedure.id, candidate: { ...procedureOf(['주문', '이번 달', '조회']), source: { clientThreadId: 't1', cardId: 'c1' } }, candidateMs: 800, clientThreadId: 't1' })
  assert.equal(made.ok, true)
  const { suggestion } = service.getAutoMeta(procedure.id)
  assert.match(suggestion.id, /^sug-[0-9a-f]{12}$/)
  assert.deepEqual([suggestion.status, suggestion.reason, suggestion.baseStepsCount, suggestion.candidateStepsCount, suggestion.baseUpdatedAt, suggestion.baseMedianMs, suggestion.candidateMs],
    ['pending', 'fewer_steps', 5, 3, procedure.updatedAt, null, 800])
  assert.deepEqual(suggestion.draft.steps.map(step => step.target.label), ['주문', '이번 달', '조회'])
  assert.doesNotMatch(JSON.stringify(service.getAutoMeta(procedure.id)), /t1|sourceClientThreadId/, 'the conversation id stays inside')
  assert.equal(rawRow(store, procedure.id), before)
})

test('suggestion: the same number of steps needs 20% less time, against a base of half a second or more', async t => {
  const { service } = await setup(t)
  const { procedure } = service.save(five())
  const other = () => procedureOf(['주문', '기간', '지난달', '상태', '조회'])
  const propose = candidateMs => service.proposeShortcut({ id: procedure.id, candidate: other(), candidateMs, clientThreadId: 't' })
  assert.equal(propose(10).ok, false, 'no time to compare with')
  service.recordRun(fine(procedure.id, 5, 2000))
  assert.equal(propose(1900).ok, false)
  assert.equal(propose(1601).ok, false)
  assert.equal(propose(0).ok, false)
  assert.equal(service.getAutoMeta(procedure.id).suggestion, null)
  assert.equal(propose(1400).ok, true)
  assert.deepEqual([service.getAutoMeta(procedure.id).suggestion.reason, service.getAutoMeta(procedure.id).suggestion.baseMedianMs], ['faster_verified', 2000])
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate: procedureOf(['주문', '기간', '이번 달', '상태', '조회', '엑셀']), candidateMs: 100 }).ok, false, 'more steps is no shortcut')

  const quick = service.save(five()).procedure
  service.recordRun(fine(quick.id, 5, 400))
  assert.equal(service.proposeShortcut({ id: quick.id, candidate: other(), candidateMs: 100 }).ok, false)
})

test('suggestion: a stale procedure takes another verified way of the same length, but not the same way again', async t => {
  const { service } = await setup(t)
  const { procedure } = service.save(five())
  service.recordRun(drift(procedure.id)); service.recordRun(drift(procedure.id))
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate: five(), candidateMs: 900 }).ok, false)
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate: procedureOf(['주문', '기간 선택', '이번 달', '상태', '조회']), candidateMs: 900 }).ok, true)
  assert.equal(service.getAutoMeta(procedure.id).suggestion.reason, 'fewer_steps')
})

test('suggestion: another site, no steps, or an unknown procedure makes none; a better one replaces a waiting one', async t => {
  const { service } = await setup(t)
  const { procedure } = service.save(five())
  const short = procedureOf(['주문', '조회'])
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate: { ...short, start: { url: 'http://other.example/orders' } }, candidateMs: 1 }).ok, false)
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate: { ...short, steps: [] }, candidateMs: 1 }).ok, false)
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate: null }).ok, false)
  assert.equal(service.proposeShortcut({ id: 'proc-000000000000', candidate: short }).ok, false)
  assert.equal(service.proposeShortcut().ok, false)
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate: procedureOf(['주문', '이번 달', '조회']), candidateMs: 5 }).ok, true)
  const first = service.getAutoMeta(procedure.id).suggestion.id
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate: procedureOf(['주문', '상태', '기간', '조회']), candidateMs: 4 }).ok, false, 'a longer idea does not push out the shorter one')
  assert.equal(service.getAutoMeta(procedure.id).suggestion.id, first)
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate: short, candidateMs: 9 }).ok, true)
  assert.equal(service.getAutoMeta(procedure.id).suggestion.candidateStepsCount, 2)
})

test('suggestion: never a way over a plain connection for a procedure over a secure one', async t => {
  const { service, store } = await setup(t)
  const S = 'https://erp.example/orders', plain = S.replace('https:', 'http:'), at = url => ({ start: { url } })
  const { procedure } = service.save({ ...five(), ...at(S) })
  const propose = candidate => service.proposeShortcut({ id: procedure.id, candidate, candidateMs: 5 }).ok
  assert.equal(propose(procedureOf(['주문', '조회'], at(plain))), false)
  assert.equal(propose(procedureOf(['주문', '조회'], at('https://erp.example:8443/orders'))), false)
  assert.equal(propose(procedureOf([{ op: 'navigate', url: plain }, '주문', '조회'], at(S))), false, 'its first move is where it starts')
  assert.equal(propose(procedureOf(['주문', { op: 'navigate', url: plain }, '조회'], at(S))), false, 'nor on the way')
  assert.equal(propose(procedureOf(['주문', { op: 'navigate', url: `${S}/list` }, '조회'], at(S))), true)
  // a row changed from outside: looked at again when the person takes it
  const kept = store.procedureAuto.get(procedure.id), meta = JSON.parse(kept.json)
  store.procedureAuto.upsert(procedure.id, JSON.stringify({ ...meta, suggestion: { ...meta.suggestion, draft: { ...meta.suggestion.draft, start: { url: plain, host: 'erp.example' } } } }), kept.updatedAt)
  assert.deepEqual(service.acceptSuggestion(procedure.id), { ok: false, noSuggestion: true })
  assert.equal(service.get(procedure.id).start.url, S)

  const mixed = service.save({ ...procedureOf(['주문', { op: 'navigate', url: plain }, '기간', '상태', '조회']), ...at(S) }).procedure
  assert.equal(service.proposeShortcut({ id: mixed.id, candidate: procedureOf(['주문', { op: 'navigate', url: plain }, '조회'], at(S)), candidateMs: 5 }).ok, true, 'one that goes there itself may go on doing so')
})

test('suggestion: the draft comes from the acts of that run, and a first move to the start page is not a step', async t => {
  const { service, journal } = await setup(t)
  const { procedure } = service.save(five())
  const act = (tool, extra) => ({ at: Date.now(), runId: 'r1', tool, pageUrl: `${HOST}/orders`, pageTitle: '주문', ...extra })
  journal.record('t1', 'c1', act('egdesk_browser_navigate', { url: `${HOST}/orders`, pageUrl: 'http://elsewhere.example/' }))
  journal.record('t1', 'c1', act('egdesk_browser_click', { expectedTarget: { ref: 'e1', role: 'button', label: '주문', tag: 'button' } }))
  journal.record('t1', 'c1', act('egdesk_browser_click', { expectedTarget: { ref: 'e2', role: 'button', label: '조회', tag: 'button' } }))
  assert.equal(service.proposeShortcut({ id: procedure.id, clientThreadId: 't1', cardId: 'c1', runId: 'other', candidateMs: 5 }).ok, false, 'no act of that run')
  const made = service.proposeShortcut({ id: procedure.id, clientThreadId: 't1', cardId: 'c1', runId: 'r1', candidateMs: 5 })
  assert.equal(made.ok, true)
  const { draft } = service.getAutoMeta(procedure.id).suggestion
  assert.deepEqual([draft.start.url, draft.steps.map(step => [step.id, step.op, step.target.label])], [`${HOST}/orders`, [['s1', 'click', '주문'], ['s2', 'click', '조회']]])
})

test('safety: what the saved procedure asks the person about stays asked about', async t => {
  const pay = click(5, '확정', { confirm: 'payment' })
  const secret = { id: 's2', op: 'fill', target: { label: '승인 문구' }, value: { param: '승인 문구' }, person: true }
  const base = procedureOf(['주문', secret, '이번 달', '상태', pay], { params: [{ name: '승인 문구', default: null, sensitive: true }] })
  const candidate = procedureOf(['주문', { op: 'fill', target: { label: ' 승인  문구' }, value: { param: '승인 문구' } }, click(3, '확정')], { params: [{ name: '승인 문구', default: '하늘', sensitive: false }] })
  const kept = preserveBaseSafetyGates(base, candidate)
  assert.deepEqual([kept.steps[2].confirm, kept.steps[1].person], ['payment', true])
  assert.equal(candidate.steps[2].confirm, undefined, 'the given draft is not changed')

  const { service } = await setup(t)
  const { procedure } = service.save(base)
  assert.equal(service.proposeShortcut({ id: procedure.id, candidate, candidateMs: 5 }).ok, true)
  const { draft } = service.getAutoMeta(procedure.id).suggestion
  assert.equal(draft.steps[2].confirm, 'payment')
  assert.deepEqual(draft.params, [{ name: '승인 문구', default: null, sensitive: true }])
  assert.doesNotMatch(JSON.stringify(draft), /하늘/)
  assert.equal(service.acceptSuggestion(procedure.id).procedure.steps[2].confirm, 'payment')
})

test('safety: another name for the same kind of press keeps the question; a way without it is no suggestion', () => {
  const base = procedureOf(['주문', '기간', '상태', click(4, '주문 삭제', { confirm: 'delete' })])
  assert.equal(preserveBaseSafetyGates(base, procedureOf(['주문', '선택 삭제'])).steps[1].confirm, 'delete')
  assert.equal(preserveBaseSafetyGates(base, procedureOf(['주문', '상태'])), null)
  const suggestion = evaluateShortcutSuggestion({ base: { ...base, start: { url: `${HOST}/orders`, host: '127.0.0.1:8770' }, updatedAt: 1 }, baseMeta: readAutoMeta(null), candidate: procedureOf(['주문', '상태']), candidateMs: 5, now: 9 })
  assert.equal(suggestion, null)
})

test('safety: a secret or a sign-in page anywhere in the draft refuses the suggestion', async t => {
  const { store, service } = await setup(t)
  const { procedure } = service.save(five())
  const key = ['sk', 'ant', 'api03', 'A1b2C3d4'.repeat(6)].join('-')
  const bad = [
    procedureOf(['주문', key]),
    procedureOf(['주문', '조회'], { start: { url: `${HOST}/orders`, title: key } }),
    procedureOf(['주문', { op: 'navigate', url: 'https://claude.ai/login' }]),
    procedureOf(['주문', click(2, '조회', { expect: { kind: 'url', value: 'https://auth.openai.com/authorize' } })]),
    procedureOf(['주문', { op: 'click', target: { label: '조회', href: 'https://chatgpt.com/c/1' } }]),
    procedureOf(['주문', '[REDACTED]']),
  ]
  for (const candidate of bad) assert.equal(service.proposeShortcut({ id: procedure.id, candidate, candidateMs: 5 }).ok, false, JSON.stringify(candidate.steps[1]))
  assert.equal(service.getAutoMeta(procedure.id).suggestion, null)
  assert.equal(autoTable(store), 0)
})

test('accept: only then the procedure changes, as its next version, and its marks go', async t => {
  const { service } = await setup(t)
  const base = { ...five(), params: [{ name: '검색어', default: '하늘', sensitive: false }] }
  base.steps[1] = { id: 's2', op: 'fill', target: { label: '검색어' }, value: { param: '검색어' } }
  const { procedure } = service.save(base)
  assert.deepEqual(service.acceptSuggestion(procedure.id), { ok: false, noSuggestion: true })
  service.recordRun(fine(procedure.id, 5, 2000))
  service.recordRun(drift(procedure.id)); service.recordRun(drift(procedure.id))
  const candidate = { ...procedureOf([{ op: 'fill', target: { label: '검색어' }, value: { param: '검색어' } }, '조회']), name: '다른 이름', params: [{ name: '검색어', default: '바다', sensitive: false }] }
  service.proposeShortcut({ id: procedure.id, candidate, candidateMs: 900, clientThreadId: 't' })
  const taken = service.acceptSuggestion(procedure.id)
  assert.equal(taken.ok, true)
  assert.deepEqual([taken.procedure.id, taken.procedure.name, taken.procedure.createdAt, taken.procedure.revision, taken.procedure.steps.length, taken.procedure.updatedAt > procedure.updatedAt],
    [procedure.id, '주문 조회', procedure.createdAt, 2, 2, true])
  assert.equal(taken.procedure.params[0].default, '하늘', 'the value the person saved stays the default')
  assert.deepEqual(service.get(procedure.id), taken.procedure)
  assert.deepEqual([taken.auto.stale, taken.auto.staleSteps, taken.auto.stepStreaks, taken.auto.suggestion, taken.auto.runCount, taken.auto.medianMs], [false, [], {}, null, 3, null])
  assert.deepEqual(service.acceptSuggestion(procedure.id), { ok: false, noSuggestion: true }, 'once')
  assert.deepEqual(service.acceptSuggestion('proc-000000000000'), { ok: false, notFound: true })
  service.proposeShortcut({ id: procedure.id, candidate: procedureOf(['조회']), candidateMs: 9 })
  assert.equal(service.acceptSuggestion(procedure.id).procedure.revision, 3)
})

test('accept and dismiss check the suggestion inside the transaction even if it changes just before BEGIN', async t => {
  const { store, service } = await setup(t)
  for (const action of ['acceptSuggestion', 'dismissSuggestion']) {
    const { procedure: { id } } = service.save(five())
    assert.ok(service.proposeShortcut({ id, candidate: procedureOf(['주문', '조회']) }).ok)
    const seen = service.getAutoMeta(id).suggestion.id
    let replacement
    const transaction = work => {
      assert.ok(service.proposeShortcut({ id, candidate: procedureOf(['조회']) }).ok)
      replacement = store.procedureAuto.get(id)
      return store.transaction(work)
    }
    const deciding = createProcedureService({ auto: () => true, store: { ...store, transaction } })
    const before = rawRow(store, id)
    const result = deciding[action](id, seen)
    assert.deepEqual(result, { ok: false, suggestionChanged: true })
    assert.deepEqual(store.procedureAuto.get(id), replacement)
    assert.equal(rawRow(store, id), before)
  }
})

test('a writer on a second connection can win just before the edit acquires its transaction', async t => {
  const { store, service, directory } = await setup(t)
  const second = openWorkflowStore({ directory })
  try {
    for (const change of ['accept', 'rename']) {
      const { procedure } = service.save(five()), { id, updatedAt } = procedure
      assert.ok(service.proposeShortcut({ id, candidate: procedureOf(['주문', '상태', '조회']) }).ok)
      let latest, meta
      const transaction = work => {
        const won = change === 'accept' ? service.acceptSuggestion(id) : service.update(id, { ...procedure, name: '새 이름' })
        assert.equal(won.ok, true)
        assert.ok(service.proposeShortcut({ id, candidate: procedureOf(['주문', '조회']) }).ok)
        latest = rawRow(store, id)
        meta = store.procedureAuto.get(id)
        return second.transaction(work)
      }
      const editor = createProcedureService({ auto: () => true, store: { ...second, transaction } })
      const result = editor.update(id, procedure, { expectedRevision: 1, expectedUpdatedAt: updatedAt })
      assert.equal(result.procedureChanged, true)
      assert.deepEqual(result.procedure, { ...JSON.parse(latest), auto: service.getAutoMeta(id) })
      assert.equal(rawRow(store, id), latest)
      assert.deepEqual(store.procedureAuto.get(id), meta)
    }
  } finally { second.close() }
})

test('an edit without checks reads the latest revision and time after acquiring the write lock', async t => {
  const { store, service } = await setup(t)
  const { procedure } = service.save({ ...five(), revision: 2 }), { id } = procedure
  const transaction = work => {
    const first = service.update(id, procedure, { expectedRevision: 2 })
    assert.equal(first.procedure.revision, 3)
    return store.transaction(work)
  }
  const editor = createProcedureService({ auto: () => true, now: () => 0, store: { ...store, transaction } })
  const renamed = editor.update(id, { ...procedure, name: '새 이름' })
  assert.equal(renamed.procedure.revision, 3)
  assert.equal(renamed.procedure.updatedAt, procedure.updatedAt + 2)
  assert.deepEqual(service.get(id), renamed.procedure)
  assert.equal(service.update(id, { ...procedure, revision: 4 }).procedure.revision, 4)
})

test('bad conditions neither read a procedure nor take a write lock', async t => {
  const { store } = await setup(t)
  const unexpected = () => assert.fail('version validation must precede storage access')
  const service = createProcedureService({ auto: () => true, store: { ...store, records: { list: unexpected }, transaction: unexpected } })
  for (const options of [{ expectedRevision: null }, { expectedUpdatedAt: NaN }, { expectedRevision: 0, expectedUpdatedAt: 1 }]) {
    const result = service.update('proc-000000000001', five(), options)
    assert.equal(result.ok, false)
    assert.equal(result.errors.length, 1)
  }
})

test('an edit tolerates null options and repairs an invalid stored timestamp using the clock', async t => {
  const { store } = await setup(t)
  const service = createProcedureService({ store, auto: () => true, now: () => 1000 })
  const { procedure } = service.save(five()), { id } = procedure
  for (const updatedAt of [undefined, null, '2000', 2000.5]) {
    store.records.replace(PROCEDURE_KIND, id, JSON.stringify({ ...procedure, updatedAt }))
    assert.equal(service.update(id, five(), null).procedure.updatedAt, 1000)
  }
  assert.equal(service.update(id, five(), null).procedure.updatedAt, 1001)
})

test('a guarded edit rolls back the procedure if writing its automatic state fails', async t => {
  const { store, service } = await setup(t)
  const { procedure } = service.save(five()), { id, updatedAt } = procedure
  assert.equal(service.update(id, procedure, { expectedRevision: 2 }).procedureChanged, true)
  assert.equal(autoTable(store), 0)
  assert.ok(service.proposeShortcut({ id, candidate: procedureOf(['주문', '조회']) }).ok)
  const before = rawRow(store, id), meta = store.procedureAuto.get(id)
  const procedureAuto = { ...store.procedureAuto, upsert() { throw new Error('write failed') } }
  const editor = createProcedureService({ auto: () => true, store: { ...store, procedureAuto } })
  assert.throws(() => editor.update(id, { ...procedure, name: '새 이름' }, { expectedUpdatedAt: updatedAt }), /write failed/)
  assert.equal(rawRow(store, id), before)
  assert.deepEqual(store.procedureAuto.get(id), meta)
})

test('a guarded edit and an accept each advance the timestamp within the same millisecond', async t => {
  const { store } = await setup(t)
  const service = createProcedureService({ store, auto: () => true, now: () => 0 })
  const { procedure } = service.save(five()), { id } = procedure
  const first = service.update(id, procedure, { expectedUpdatedAt: 0 })
  assert.ok(first.procedure.updatedAt > 0)
  assert.equal(service.update(id, procedure, { expectedUpdatedAt: 0 }).procedureChanged, true)
  assert.ok(service.proposeShortcut({ id, candidate: procedureOf(['주문', '조회']) }).ok)
  const accepted = service.acceptSuggestion(id)
  assert.ok(accepted.procedure.updatedAt > first.procedure.updatedAt)
  assert.equal(service.update(id, procedure, { expectedUpdatedAt: first.procedure.updatedAt }).procedureChanged, true)
  assert.deepEqual(service.get(id), accepted.procedure)
})

test('dismiss: the procedure stays and the idea goes', async t => {
  const { store, service } = await setup(t)
  const { procedure } = service.save(five())
  const before = rawRow(store, procedure.id)
  service.proposeShortcut({ id: procedure.id, candidate: procedureOf(['주문', '조회']), candidateMs: 5 })
  const gone = service.dismissSuggestion(procedure.id)
  assert.deepEqual([gone.ok, gone.auto.suggestion, rawRow(store, procedure.id) === before], [true, null, true])
  assert.equal(service.dismissSuggestion(procedure.id).ok, true, 'nothing left to dismiss is fine')
  assert.deepEqual(service.dismissSuggestion('proc-000000000000'), { ok: false, notFound: true })
})

test('edit: a removed or repaired step loses its mark, the other marks stay, and a waiting idea for the old version goes', async t => {
  const { service } = await setup(t)
  const { procedure } = service.save(five())
  const failTwice = (stepId, done) => { service.recordRun(drift(procedure.id, stepId, done)); service.recordRun(drift(procedure.id, stepId, done)) }
  failTwice('s2', ['s1']); service.proposeShortcut({ id: procedure.id, candidate: procedureOf(['주문', '조회']), candidateMs: 5 })
  assert.ok(service.getAutoMeta(procedure.id).suggestion)
  service.update(procedure.id, { ...five(), name: '새 이름' })
  let meta = service.getAutoMeta(procedure.id)
  assert.deepEqual([meta.stale, meta.staleSteps, meta.suggestion], [true, ['s2'], null], 'a new name repairs nothing')
  const repaired = five(); repaired.steps[1].target.label = '기간 선택'
  service.update(procedure.id, repaired)
  assert.deepEqual([service.getAutoMeta(procedure.id).stale, service.getAutoMeta(procedure.id).stepStreaks], [false, {}])
  failTwice('s5', ['s1', 's2', 's3', 's4'])
  const removed = structuredClone(repaired); removed.steps.pop()
  service.update(procedure.id, removed)
  meta = service.getAutoMeta(procedure.id)
  assert.deepEqual([meta.stale, meta.staleSteps, meta.failCount], [false, [], 4])
})

test('edit while the switch was off: an idea made for the old version is not offered later', async t => {
  let on = true
  const { service } = await setup(t, { auto: () => on })
  const { procedure } = service.save(five())
  service.proposeShortcut({ id: procedure.id, candidate: procedureOf(['주문', '조회']), candidateMs: 5 })
  on = false
  service.update(procedure.id, { ...five(), name: '새 이름' })
  on = true
  assert.equal(service.getAutoMeta(procedure.id).suggestion, null)
  assert.equal(service.listWithAuto()[0].auto.hasPendingSuggestion, false)
  assert.deepEqual(service.acceptSuggestion(procedure.id), { ok: false, noSuggestion: true })
})

test('remove: no row is left behind', async t => {
  const { store, service } = await setup(t)
  const { procedure } = service.save(five())
  service.recordRun(fine(procedure.id, 5, 10))
  assert.equal(autoRows(store), 1)
  assert.equal(service.remove(procedure.id), true)
  assert.equal(autoRows(store), 0)
  assert.equal(service.remove(procedure.id), false)
})

test('forgotten conversation: its waiting ideas go, others and every saved procedure stay', async t => {
  const { store, service } = await setup(t)
  assert.equal(service.forgetThread('t1'), 0)
  assert.equal(autoTable(store), 0)
  const a = service.save(five()).procedure, b = service.save(five()).procedure
  service.recordRun(fine(a.id, 5, 10))
  service.proposeShortcut({ id: a.id, candidate: procedureOf(['주문', '조회']), candidateMs: 5, clientThreadId: 't1' })
  service.proposeShortcut({ id: b.id, candidate: procedureOf(['주문', '조회']), candidateMs: 5, clientThreadId: 't2' })
  assert.equal(service.forgetThread(''), 0)
  assert.equal(service.forgetThread('t1'), 1)
  assert.deepEqual([service.getAutoMeta(a.id).suggestion, service.getAutoMeta(a.id).runCount], [null, 1])
  assert.equal(service.getAutoMeta(b.id).suggestion.status, 'pending')
  assert.equal(service.list().length, 2)
})

test('kept words: a broken row reads as no numbers, and an odd code or step name is not kept', () => {
  const empty = readAutoMeta(null)
  for (const broken of ['', '{', '[]', 'null', '{"runCount":"x","stepStreaks":{"__proto__":{"consecutiveFails":9},"s1":4},"staleSteps":7}']) assert.deepEqual(readAutoMeta(broken), empty)
  const { meta } = applyRun(empty, { status: 'cannot_proceed', stepId: '__proto__', code: '주소 https://x.example', done: ['s1', '<b>'] }, { now: 5, stepIds: ['s1', 's2'] })
  assert.deepEqual(meta.stepStreaks, { s2: { consecutiveFails: 1, lastFailCode: 'TOOL_FAILED', lastFailAt: 5 } })
  assert.deepEqual([empty.failCount, empty.stepStreaks], [0, {}], 'the given numbers are not changed')
})
