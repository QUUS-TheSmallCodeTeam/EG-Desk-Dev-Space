import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { CREATE_NONE, RECENT_HEADING, cleanRecent, planCreate, subjectsOfGraph } from './egdesk-membrain-create.mjs'
import { FACT_NONE, planFact } from './egdesk-membrain-facts.mjs'
import { isOntologySelfDescription } from './egdesk-context-setup.mjs'

// Round l (L128): the subject/target judgment also sees the person's earlier messages of the same conversation (context only). Fake decision client, fake engine; no real model.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const systemOnly = () => { const g = JSON.parse(JSON.stringify(seedGraph)); g.nodes = g.nodes.filter(n => n.snapshotId == null && isOntologySelfDescription(n))
  const ids = new Set(g.nodes.map(n => n.id)); g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []; g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length; return g }
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const E1 = '우리 회사 서버는 지금 맥북 한 대에 윈도우 가상머신으로 돌려.'
const E2 = '내년엔 서버 랙으로 바꿀 거야.'
const turnN = n => ({ conversationId: 'c1', runId: `r${n}`, answerId: `a${n}` })
function client(script, calls = []) {
  return { calls, decide: async request => { calls.push(request)
    const said = request.input.replace(/^Message:\n/, '').split('\n')[0]
    const plan = script[said] ?? {}
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'statement') answers.statement = choice(plan.statement ?? 'neither')
      else if (q.name === 'subject') answers.subject = choice(plan.subject ?? CREATE_NONE)
      else if (q.name === 'membrain_fact_kind') answers[q.name] = choice(plan.fact ?? 'other')
      else if (q.name === 'membrain_fact_target') answers[q.name] = choice(plan.target ?? FACT_NONE)
      else answers[q.name] = choice(q.choices[0].value) }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-recent-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') }); store.importGraph(systemOnly())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return store
}
const waitJob = async (m, id) => { for (let i = 0; i < 200; i++) { const j = m.job(id); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job') }
const DRAFT = JSON.stringify({ subject: '회사 서버', components: [{ name: '맥북', use: null, parent: null, relation: 'runs_on', kind: 'hardware' }], links: [], body: '# 회사 서버\n\n맥북에서 돈다.' })

test('cleanRecent keeps the last 3, 500 characters each, only non-empty strings', () => {
  assert.deepEqual(cleanRecent(['a', ' ', 3, 'b', 'c', 'd']), ['b', 'c', 'd'])
  assert.equal(cleanRecent(['x'.repeat(900)])[0].length, 500)
  assert.deepEqual(cleanRecent(null), [])
})

test('E1 then E2: the subject judgment of E2 receives E1 as context; the statement question says only the Message counts', async t => {
  const store = fixture(t), calls = []
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, store: () => store, client: client({ [E1]: { statement: 'present' }, [E2]: { statement: 'plan', subject: '회사 서버' } }, calls),
    recentOf: turn => (turn.runId === 'r2' ? [E1] : []), writeText: async () => DRAFT })
  const p1 = await m.propose({ message: E1, turn: turnN(1) })
  assert.equal(p1.status, 'proposal')
  assert.equal(calls[0].input, `Message:\n${E1}`, 'no earlier message: the input is what it was')
  assert.equal((await waitJob(m, m.confirm({ proposalId: p1.proposalId, turn: turnN(1) }).jobId)).status, 'done')
  const p2 = await m.propose({ message: E2, turn: turnN(2) })
  const asked = calls.at(-1)
  assert.equal(asked.input, `Message:\n${E2}\n\n${RECENT_HEADING}\n- ${E1}`)
  const stmt = asked.questions.find(q => q.name === 'statement'), subj = asked.questions.find(q => q.name === 'subject')
  assert.match(JSON.stringify(stmt), /Judge only the Message itself/)
  assert.match(JSON.stringify(subj), /earlier message of the person names/)
  assert.equal(p2.status, 'proposal'); assert.equal(p2.kind, 'create'); assert.equal(p2.title, '회사 서버')
})

test('an earlier message about another thing is only context: the input names the Message first and the earlier text is marked context; the same text as the Message is dropped', async t => {
  const store = fixture(t), calls = []
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, store: () => store, client: client({}, calls),
    recentOf: () => ['우리 사무실 프린터는 고장났어.', E2, E2 + '  '] })
  await m.propose({ message: E2, turn: turnN(3) })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].input, `Message:\n${E2}\n\n${RECENT_HEADING}\n- 우리 사무실 프린터는 고장났어.`)
  assert.match(RECENT_HEADING, /never the thing to record/)
})

test('fact judgment gets the same context; an unsure/assumption message still proposes nothing', async t => {
  const fake = client({}), calls = fake.calls
  const graph = { nodes: [{ id: 'n1', label: '회사 서버', type: 'device', summary: 's' }], edges: [], snapshots: [], occurrences: [] }
  const r = await planFact({ graph, message: '견적 120만 원이었어', client: fake, recent: [E1] })
  assert.equal(r.status, 'none')
  assert.equal(calls[0].input, `Message:\n견적 120만 원이었어\n\n${RECENT_HEADING}\n- ${E1}`)
  assert.match(JSON.stringify(calls[0].questions), /Judge only the Message itself/)
  const none = await planCreate({ graph: systemOnly(), message: '서버를 바꾼다면 어떨까?', client: fake, recent: [E1] })
  assert.equal(none.status, 'none')
})

test('no recent (or recentOf missing / throwing): the decision input and questions are byte-identical to before', async t => {
  const a = [], b = [], c = []
  await planCreate({ graph: systemOnly(), message: E1, client: client({}, a) })
  await planCreate({ graph: systemOnly(), message: E1, client: client({}, b), recent: [] })
  assert.equal(JSON.stringify(a), JSON.stringify(b)); assert.equal(a[0].input, `Message:\n${E1}`); assert.doesNotMatch(JSON.stringify(a[0].questions), /earlier message|Judge only/)
  const store = fixture(t)
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => true, store: () => store, client: client({}, c), recentOf: () => { throw new Error('x') } })
  await m.propose({ message: E1, turn: turnN(4) })
  assert.equal(c[0].input, `Message:\n${E1}`)
})

test('create flag off: recentOf is never called and nothing is asked', async t => {
  const store = fixture(t), calls = []; let called = 0
  const m = createMembrainOntology({ enabled: () => true, createEnabled: () => false, factsEnabled: () => false, store: () => store, client: client({}, calls), recentOf: () => { called++; return [E1] } })
  const p = await m.propose({ message: E2, turn: turnN(5) })
  assert.equal(called, 0); assert.notEqual(p.status, 'proposal')
  assert.ok(calls.every(c => !/Earlier messages/.test(c.input)))
})

// the bridge's recentOf, taken from its source and run against a fake chat store
const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
const src = bridge.match(/recentOf: (turn => \{[\s\S]*?)\n    agentOf:/)[1].replace(/,\s*$/, '')
const build = chat => new Function('chat', `return (${src})`)(chat)
const msg = (role, text, extra = {}) => ({ role, text, ...extra })
test('bridge recentOf: only this conversation, only human words, before this turn, last 3, 500 characters; unknown run gives []', () => {
  const stores = {
    dm: [msg('user', 'u1', { localRunId: 'L1' }), msg('assistant', 'a1'), msg('user', 'u2', { localRunId: 'L2' }), msg('user', 'u3'), msg('user', 'u4', { localRunId: 'L4' }), msg('user', 'x'.repeat(900), { localRunId: 'L5' }), msg('assistant', 'a5'), msg('user', 'now', { localRunId: 'L6' }), msg('user', 'later', { localRunId: 'L7' })],
    memberThread: [msg('user', 'member-1', { localRunId: 'M1' }), msg('user', 'member-now', { localRunId: 'M2' })],
    room: [msg('user', 'room-only', { localRunId: 'R1' })],
  }
  const runs = { dm: { clientThreadId: 'dm', localRunId: 'L6' }, member: { clientThreadId: 'memberThread', localRunId: 'M2', board: { roomClientThreadId: 'room' } }, none: null }
  const chat = { runFor: turn => runs[turn.runId] ?? null, store: { listMessages: (id, { afterSeq = 0, limit = 100 } = {}) => { const all = stores[id]; const rows = all.slice(afterSeq, afterSeq + limit); const more = afterSeq + limit < all.length
    return { messages: rows, nextCursor: more ? afterSeq + limit : null, hasMore: more } } } }
  const recentOf = build(chat)
  const dm = recentOf({ runId: 'dm' })
  assert.deepEqual(dm.map(s => s.slice(0, 3)), ['u3', 'u4', 'xxx']); assert.equal(dm[2].length, 500); assert.ok(!dm.includes('later') && !dm.includes('now') && !dm.includes('a1'))
  assert.deepEqual(recentOf({ runId: 'member' }), ['member-1'], 'the member thread only: no room or DM messages')
  assert.deepEqual(recentOf({ runId: 'none' }), [])
  const paged = build({ ...chat, store: { listMessages: () => { throw new Error('boom') } } })
  assert.throws(() => paged({ runId: 'dm' }))
})

test('egress registration names the earlier human messages for both judgments', () => {
  const egress = readFileSync(new URL('./egdesk-decision-egress.mjs', import.meta.url), 'utf8')
  for (const file of ['egdesk-membrain-create.mjs', 'egdesk-membrain-facts.mjs']) assert.match(egress, new RegExp(`'${file}': \\['run_text: the person..s message and, as context only, up to 3 earlier human messages of the same conversation`))
})
