import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { RECENT_HEADING } from './egdesk-membrain-create.mjs'
import { FACT_NONE, FACT_RECENT_HEADING, cleanFactRecent, planFact } from './egdesk-membrain-facts.mjs'
import { isOntologySelfDescription } from './egdesk-context-setup.mjs'
import { MEMBRAIN_FLAG_OPTIONS } from './egdesk-membrain-batch.mjs'

// Round m (L183, flag EGDESK_MEMBRAIN_FACT_RECENT): the fact judgment alone sees up to 2 earlier messages (300 characters, masked). Fake client; invented sentences ("A사").
const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const systemOnly = () => { const g = JSON.parse(JSON.stringify(seed)); g.nodes = g.nodes.filter(n => n.snapshotId == null && isOntologySelfDescription(n))
  const ids = new Set(g.nodes.map(n => n.id)); g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []; g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length; return g }
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = value => ({ type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }, { value: '__other', probability: 0.02 }] })
const PRIOR = ['A사는 이미 두 번 방문했어.', 'B사 담당자는 김 과장이야.', 'C사 견적은 아직 안 왔어.']
const POINT = '이 업체에서의 특이점은 납기가 느리다는 거야.'
function client(calls) { return { decide: async request => { calls.push(request)
  const answers = Object.create(null)
  for (const q of request.questions) answers[q.name] = choice(q.name === 'membrain_fact_kind' ? 'other' : q.choices[0].value)
  return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } } }
const graph = () => { const g = systemOnly(); return g }
const store = t => { const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-fact-recent-'))); const s = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') }); s.importGraph(systemOnly()); t.after(() => { s.close(); rmSync(dir, { recursive: true, force: true }) }); return s }

test('cleanFactRecent: last 2, 300 chars, secrets masked', () => {
  assert.deepEqual(cleanFactRecent(['a', 'b', 'c']), ['b', 'c'])
  assert.equal(cleanFactRecent(['x'.repeat(900)])[0].length, 300)
  assert.ok(!cleanFactRecent(['token sk-abcdefghijklmnopqrstuvwxyz123456 입니다'])[0].includes('sk-abcdefghijklmnopqrstuvwxyz123456'))
  assert.deepEqual(cleanFactRecent(null), [])
})

test('flag on: the fact request carries the last 2 earlier messages and the pointing-word rule', async () => {
  const calls = []
  await planFact({ graph: graph(), message: POINT, client: client(calls), recent: PRIOR, newThing: true, factRecent: true })
  const input = calls[0].input
  assert.equal(input, `Message:\n${POINT}\n\n${FACT_RECENT_HEADING}\n- ${PRIOR[1]}\n- ${PRIOR[2]}`)
  assert.ok(!input.includes(PRIOR[0]))
  assert.match(FACT_RECENT_HEADING, /pointing word/)
  assert.match(FACT_RECENT_HEADING, /do not record a fact stated in them as the fact of this Message/)
  assert.match(calls[0].questions[0].description ?? calls[0].questions[0].question ?? JSON.stringify(calls[0].questions[0]), /earlier messages are no ground/)
})

test('flag off: the fact request is what it was (3 earlier messages, old heading)', async () => {
  const calls = [], off = []
  await planFact({ graph: graph(), message: POINT, client: client(calls), recent: PRIOR, newThing: true })
  await planFact({ graph: graph(), message: POINT, client: client(off), recent: PRIOR, newThing: true, factRecent: false })
  assert.equal(calls[0].input, `Message:\n${POINT}\n\n${RECENT_HEADING}\n${PRIOR.map(x => `- ${x}`).join('\n')}`)
  assert.deepEqual(JSON.stringify(off[0]), JSON.stringify(calls[0]))
})

test('through MemBrain: the fact request has the 2 messages, the plan request has none (recent-context flag off)', async t => {
  const calls = []
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, factRecent: () => true, newThing: () => true, store: () => store(t), client: client(calls), writeText: async () => '', recentOf: () => PRIOR })
  await m.propose({ message: POINT, turn: { conversationId: 'c', runId: 'r', answerId: 'a' } })
  const factCall = calls.find(c => c.questions.some(q => q.name === 'membrain_fact_kind'))
  assert.ok(factCall.input.includes(FACT_RECENT_HEADING))
  for (const c of calls.filter(c => c !== factCall && c.questions.some(q => /plan|timeline/i.test(q.name)))) assert.ok(!c.input.includes(PRIOR[2]), 'plan request has no earlier messages')
  assert.ok(!calls.some(c => c.input.includes(FACT_RECENT_HEADING) && c !== factCall))
})

test('bridge and batch name the flag; the flag table maps it', () => {
  assert.equal(MEMBRAIN_FLAG_OPTIONS.EGDESK_MEMBRAIN_FACT_RECENT, 'factRecent')
})
