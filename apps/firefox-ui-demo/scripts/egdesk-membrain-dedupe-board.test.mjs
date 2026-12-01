// Round m (L222): 'this message is already reflected' = same text AND (same conversation, or the log row is at most BOARD_REPORT_WINDOW_MS old).
// Board Thread members answer in other conversations within minutes: still 'applied'. Same text in another conversation long after: judged anew.
// Rows without turn/time and calls without a turn: matched by text alone as before.
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMembrainOntology, BOARD_REPORT_WINDOW_MS } from '../helper/egdesk-membrain-ontology.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TEXT = '이 업체는 로고스키코일 샘플 5개를 요청했어.'
const sha = text => crypto.createHash('sha256').update(text).digest('hex')
const USAGE = { inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 }

async function setup(t, rows, flags) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'dedupe-conv.'))
  const store = openOntologyStore({ dbPath: path.join(dir, 'o.sqlite') })
  const graph = JSON.parse(fs.readFileSync(path.join(APP, 'overlay/resources/ontology/graph.json'), 'utf8'))
  graph.membrainLog = rows
  store.importGraph(graph)
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  let calls = 0
  const client = { decide: async request => { calls++; const answers = {}; for (const q of request.questions) { const v = q.choices[q.choices.length - 1].value; answers[q.name] = { type: 'choice', choice: v, confidence: 0.95, probabilities: [{ value: v, probability: 0.95 }] } } return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
  const m = createMembrainOntology({ enabled: () => true, store: () => store, client, now: () => 1_700_000_000_000, writeText: async () => null, ...flags })
  return { m, calls: () => calls, rows: store.readGraph().membrainLog }
}
const NOW = 1_700_000_000_000
const iso = ago => new Date(NOW - ago).toISOString()
const row = (kind, turn, ago = 2 * 60 * 1000) => ({ changeId: `chg-${kind}`, kind, ...(ago === null ? {} : { at: iso(ago) }), snapshotId: 'x', provenance: { messageHash: sha(TEXT), source: 'membrain', ...(turn ? { turn } : {}) } })
// the open-plan question is always asked first (fact path); the fact/create judgement after it is what the dedupe skips
const planCalls = 1
const turnA = (runId = 'r1') => ({ conversationId: 'conv-A', runId, answerId: 'a1' })

for (const [name, kind, flags] of [['fact', 'fact_note', { factsEnabled: () => true }], ['create', 'create_subject', { createEnabled: () => true }]]) {
  test(`${name}: same conversation, other run stays applied; no model call`, async t => {
    const s = await setup(t, [row(kind, turnA('r1'))], flags)
    assert.deepEqual(await s.m.propose({ message: TEXT, turn: turnA('r2') }), { status: 'applied', changeId: `chg-${kind}` })
    assert.equal(s.calls(), planCalls)
  })
  test(`${name}: other conversation within the window (Board member) stays applied; no model call`, async t => {
    const s = await setup(t, [row(kind, turnA('r1'), BOARD_REPORT_WINDOW_MS - 1000)], flags)
    assert.deepEqual(await s.m.propose({ message: TEXT, turn: { conversationId: 'conv-B', runId: 'r9', answerId: 'a9' } }), { status: 'applied', changeId: `chg-${kind}` })
    assert.equal(s.calls(), planCalls)
  })
  test(`${name}: other conversation, same text long after, asks the model again`, async t => {
    const s = await setup(t, [row(kind, turnA('r1'), 2 * 24 * 3600 * 1000)], flags)
    const out = await s.m.propose({ message: TEXT, turn: { conversationId: 'conv-B', runId: 'r9', answerId: 'a9' } })
    assert.notEqual(out.status === 'applied' && out.changeId === `chg-${kind}`, true)
    assert.ok(s.calls() > planCalls)
  })
  test(`${name}: same conversation long after stays applied`, async t => {
    const s = await setup(t, [row(kind, turnA('r1'), 2 * 24 * 3600 * 1000)], flags)
    assert.deepEqual(await s.m.propose({ message: TEXT, turn: turnA('r2') }), { status: 'applied', changeId: `chg-${kind}` })
  })
  test(`${name}: old log row without turn matches by text alone (as before)`, async t => {
    const s = await setup(t, [row(kind, null, null)], flags)
    assert.deepEqual(await s.m.propose({ message: TEXT, turn: { conversationId: 'conv-B', runId: 'r9', answerId: 'a9' } }), { status: 'applied', changeId: `chg-${kind}` })
    assert.equal(s.calls(), planCalls)
  })
  test(`${name}: call without turn matches by text alone (as before)`, async t => {
    const s = await setup(t, [row(kind, turnA('r1'), 2 * 24 * 3600 * 1000)], flags)
    assert.deepEqual(await s.m.propose({ message: TEXT }), { status: 'applied', changeId: `chg-${kind}` })
    assert.equal(s.calls(), planCalls)
  })
}
