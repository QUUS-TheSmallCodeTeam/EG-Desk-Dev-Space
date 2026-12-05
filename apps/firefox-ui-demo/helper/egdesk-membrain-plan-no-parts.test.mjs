import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { membrainOptionsFromFlags } from './egdesk-membrain-batch.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { checkCreateDraft, CREATE_NONE } from './egdesk-membrain-create.mjs'
import { MEMBRAIN_AUTO_TEXT } from './egdesk-membrain-auto.mjs'

const name = '물류 창고 재고 조사', when = '다음 달 첫째 주', message = `${when}에 ${name}를 해.`
const turn = { conversationId: 'c', answerId: 'a', runId: 'r' }
const draft = { subject: name, body: message, components: [], links: [] }
const time = { time_presence: 'has', time_basis: 'sent_at', time_unit: 'week', time_offset: 'named', time_month: '1', time_part: 'week_1', time_day: 'none' }
function setup(t, { flag, statement = 'plan', unsure = false, timed = true }) {
  const dir = mkdtempSync(join(tmpdir(), 'plan-no-parts-')), store = openOntologyStore({ dbPath: join(dir, 'test.sqlite') })
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  store.importGraph({ schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [], nodeCount: 0, edgeCount: 0 })
  const m = createMembrainOntology({ ...membrainOptionsFromFlags(flag ? { EGDESK_MEMBRAIN_PLAN_NO_PARTS: flag } : {}).options,
    enabled: true, createEnabled: true, auto: true, failLine: true, unsure, planTime: timed, store, now: () => Date.parse('2026-12-02T18:12:00+09:00'),
    client: { decide: async ({ questions }) => ({ answers: Object.fromEntries(questions.map(q => {
      const value = ({ ...time, statement, subject: CREATE_NONE })[q.name]
      assert.ok(q.choices.some(c => c.value === value), q.name)
      const probability = unsure && q.name === 'statement' ? 0.66 : 1
      return [q.name, { type: 'choice', choice: value, confidence: probability, probabilities: [{ value, probability }] }]
    })) }) }, writeText: async () => JSON.stringify({ ...draft, ...(statement === 'plan' && timed ? { time_expression: when } : {}) }) })
  return { m, store }
}
async function settled(m, p) {
  assert.equal(p.auto, true)
  for (let i = 0; i < 100 && m.job(p.jobId)?.status === 'running'; i++) await delay(5)
  return m.job(p.jobId)
}
for (const unsure of [false, true]) test(`new plan with no parts: ${unsure ? 'keep after uncertain judgment' : 'automatic record'}, receipt and revert`, async t => {
  const { m, store } = setup(t, { flag: 'on', unsure, timed: !unsure })
  const before = store.readGraph(), offered = await m.propose({ message, turn })
  if (unsure) { assert.equal(offered.status, 'uncertain'); assert.deepEqual(store.readGraph(), before) }
  const job = await settled(m, unsure ? await m.keep({ token: offered.unsure.token }) : offered)
  assert.equal(job.status, 'done', JSON.stringify(job))
  const graph = store.readGraph(), [s] = graph.snapshots
  assert.equal(graph.snapshots.length, 1); assert.equal(graph.nodes.length, 2)
  assert.equal(graph.nodes.find(n => n.id === s.subjectId).label, name)
  assert.equal(s.status, 'planned'); assert.equal(s.timeSlice, 'future')
  assert.equal(graph.occurrences.length, 1); assert.equal(graph.occurrences[0].parentRef, null)
  assert.equal(graph.occurrences[0].conceptId, s.subjectId); assert.deepEqual(graph.referenceEdges, [])
  assert.deepEqual(s.plannedTime, unsure ? undefined : { expression: when, basis: 'sent_at', unit: 'week', start: '2027-01-01', end: '2027-01-07' })
  assert.equal(job.receiptText, MEMBRAIN_AUTO_TEXT.recorded(`${name} · 미래`))
  const receipts = async () => (await m.receipts(turn)).receipts
  const [receipt] = await receipts(); assert.equal(receipt.text, job.receiptText); assert.equal(receipt.target.snapshotId, s.snapshotId)
  assert.deepEqual(store.integrity(), { ok: true, issues: [] })
  assert.equal((await m.revert({ changeId: job.changeId })).status, 'reverted')
  const { membrainLog, ...restored } = store.readGraph(), { membrainLog: oldLog, ...original } = before
  assert.ok(membrainLog.at(-1).revertedAt); assert.deepEqual(restored, original)
  assert.equal((await receipts())[0].state, 'reverted')
})
for (const [flag, statement] of [[undefined, 'plan'], ['off', 'plan'], ['on', 'present']]) test(`empty ${statement} still rejected with flag ${flag ?? 'unset'}`, async t => {
  const { m, store } = setup(t, { flag, statement }), before = store.readGraph()
  const job = await settled(m, await m.propose({ message, turn }))
  assert.deepEqual(job, { jobId: job.jobId, status: 'failed', kind: 'create', reason: 'engine_draft_rejected', reasonDetail: 'components_empty' })
  assert.deepEqual(store.readGraph(), before)
})

test('empty components do not bypass shape, links, naming, body, required parts or time keys', () => {
  for (const [override, opts, detail] of [
    [{ links: [{ from: null, relation: 'refers_to', to: 0 }] }, {}, 'links'], [{ components: null }, {}, 'component_shape'],
    [{}, { takenSubjectLabels: [name] }, 'name'], [{ subject: '' }, {}, 'name'], [{ body: '' }, {}, 'body'],
    [{}, { withTime: true }, 'keys'], [{ time_expression: when }, {}, 'keys'], [{}, { requireComponents: true }, 'components_empty'],
  ]) assert.equal(checkCreateDraft(JSON.stringify({ ...draft, ...override }), { ...opts, allowEmptyComponents: true, withDetail: true }).reasonDetail, detail)
})

test('flag-off source identity at the two pinned commits, outside the PLANPARTS hooks', t => {
  const base = '0ad216e7', lane = 'fe4ac8f7', cwd = fileURLToPath(new URL('.', import.meta.url))
  const git = args => execGitSyncCached(args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 })
  try { for (const rev of [base, lane]) git(['cat-file', '-e', `${rev}^{commit}`]) } catch { return t.skip('lane or base history unavailable') }
  const compare = (file, from, to, edits) => {
    const section = rev => {
      const text = git(['show', `${rev}:apps/firefox-ui-demo/helper/${file}.mjs`])
      const start = text.indexOf(from), end = text.indexOf(to, start + from.length)
      assert.ok(start >= 0 && end > start, file); return text.slice(start, end)
    }
    let actual = section(lane)
    for (const [hook, original = ''] of edits) { assert.ok(actual.includes(hook), hook); actual = actual.replace(hook, original) }
    assert.equal(actual, section(base), file)
  }
  compare('egdesk-membrain-create', 'export function checkCreateDraft', '/** The store', [
    ['allowEmptyComponents = false, '], ['(!existing && !allowEmptyComponents)', '!existing'],
  ])
  compare('egdesk-membrain-ontology', 'export function createMembrainOntology', '  const pastOn', [
    ['planNoParts = false, '], ["  const planNoPartsOn = () => { try { return createOn() && (typeof planNoParts === 'function' ? planNoParts() : planNoParts) === true } catch { return false } }\n"],
  ])
  compare('egdesk-membrain-ontology', '      const existing = entry.subjectId', "    if (entry.kind === 'complete'", [["allowEmptyComponents: !existing && entry.mode === 'plan' && planNoPartsOn(), "]])
  compare('codex-bridge-server', '  ? createMembrainOntology({', 'store: ensureOntologyStore', [["planNoParts: () => process.env.EGDESK_MEMBRAIN_PLAN_NO_PARTS === 'on', "]])
  compare('egdesk-membrain-batch', 'export const MEMBRAIN_FLAG_OPTIONS', '// Flags that matter', [["  EGDESK_MEMBRAIN_PLAN_NO_PARTS: 'planNoParts',\n"]])
  compare('egdesk-real-engine-check', "'EGDESK_MEMBRAIN_PAST',", "'EGDESK_MEMBRAIN_FACT_RECENT',", [["           'EGDESK_MEMBRAIN_PLAN_NO_PARTS', // A new plan need not name any parts.\n"]])
})
