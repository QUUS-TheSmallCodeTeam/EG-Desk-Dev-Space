import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { chipView } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'
import { MULTI_THING_TEXT, FACT_NONE, MULTI_RECENT_HEADING, MULTI_KNOWN_HEADING, MULTI_RECENT_RULE, multiThingPrompt, recordedFactNames } from './egdesk-membrain-facts.mjs'

// ("그렇게 알아둬" records the answer before). Fake decision client, fake engine; made-up sentences ('A사' stands for any company), no real data.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const clone = value => JSON.parse(JSON.stringify(value))
function conceptsOnly() {
  const g = clone(seedGraph)
  const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id))
  const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []
  g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const turnN = n => ({ conversationId: 'c1', runId: `r${n}`, answerId: `a${n}` })
const firstLine = request => request.input.replace(/^Message:\n/, '').split('\n')[0]
// script: first line of the message → { fact, target, newThing, remember }
function client(script, calls = []) {
  return { calls, decide: async request => {
    calls.push(request)
    const plan = script[firstLine(request)] ?? {}
    const answers = Object.create(null)
    for (const q of request.questions) {
      if (q.name === 'membrain_fact_kind') answers[q.name] = choice(plan.fact ?? 'other')
      else if (q.name === 'membrain_fact_target') answers[q.name] = choice(plan.target ?? FACT_NONE)
      else if (q.name === 'membrain_fact_things') answers[q.name] = choice(plan.things ?? 'one', plan.thingsConfidence ?? 0.95)
      else if (q.name === 'membrain_fact_new_thing') answers[q.name] = choice(plan.newThing ?? 'other', plan.newThingConfidence ?? 0.95)
      else if (q.name === 'membrain_remember_prev') answers[q.name] = choice(plan.remember ?? 'other')
      else if (q.name === 'statement') answers.statement = choice('neither')
      else if (q.name === 'plan') answers.plan = choice(q.choices.map(c => c.value).find(v => v === 'no listed plan') ?? q.choices[0].value)
      else answers[q.name] = choice(q.choices[0].value)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
}
function fixture(t, graph = conceptsOnly()) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-newthing-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(graph)
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath, store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }

// Round m (L185): with MULTI_THING and FACT_RECENT both on, the several-things writing instruction also shows the last 2 earlier messages and the names of recorded things. Fake client and engine; 'A사' stands for any company.
function make(fx, script, { multi = true, recent = true, engine, recentOf } = {}) {
  const calls = [], prompts = []
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, newThing: () => true, store: () => fx.store, client: client(script, calls),
    multiThing: () => multi, factRecent: () => recent, ...(recentOf ? { recentOf } : {}),
    writeText: async ({ prompt }) => { prompts.push(prompt); return engine(prompt) } })
  return { m, calls, prompts }
}
const S_MULTI = 'A사, B사, C사는 모두 방문한 적이 있어.'
const S_POINT = '그리고 이 업체들은 모두 납기가 느려.'
const PRIOR = ['어제 D사 이야기를 했어.', 'A사와 B사 견적을 비교했어.', 'sk-abcdefghijklmnopqrstuvwxyz123456 는 비밀이야 ' + 'x'.repeat(400)]
const REPLY3 = JSON.stringify({ things: ['A사', 'B사', 'C사'].map(name => ({ name, fact: `${name}는 방문한 적이 있다` })) })
const REPLY_POINT = JSON.stringify({ things: [{ name: 'A사', fact: '납기가 느리다' }, { name: 'B사', fact: '납기가 느리다' }] })
const sc = { [S_MULTI]: { fact: 'fact', things: 'three', newThing: 'real' }, [S_POINT]: { fact: 'fact', things: 'two', newThing: 'real' } }
async function seedThings(fx, flags) {
  const first = make(fx, sc, { ...flags, engine: () => REPLY3 })
  const p = await first.m.propose({ message: S_MULTI, turn: turnN(1) })
  assert.equal((await waitJob(first.m, first.m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)).status, 'done')
}


const REPLY_NEW = JSON.stringify({ things: ['E사', 'F사'].map(name => ({ name, fact: `${name}는 방문했다` })) })
const S_NEW = 'E사와 F사는 모두 방문했어.'
sc[S_NEW] = { fact: 'fact', things: 'two', newThing: 'real' }

test('L204 (1) all-new names: proposal sentence is the old wording; result line says 2 new, 0 attached', async t => {
  const fx = fixture(t)
  const { m } = make(fx, sc, { engine: () => REPLY_NEW })
  const p = await m.propose({ message: S_NEW, turn: turnN(1) })
  assert.match(p.confirmText, /^이 대화에서 말한 새 대상 2개를 온톨로지에 만들고 각각에 사실을 붙여 기록할까요\? 이미 있는 이름은 그 대상에 붙입니다\./)
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId)
  assert.equal(job.status, 'done')
  assert.equal(m.job(job.jobId).doneText, '반영했습니다 (새로 만든 대상 2개, 이미 있는 대상에 붙인 것 0개)')
  assert.equal(chipView({ status: 'done', changeId: job.changeId, doneText: m.job(job.jobId).doneText }).text, MULTI_THING_TEXT.done(2, 0))
})

test('L204 (2) pointing sentence onto existing things: result line says 0 new, 2 attached', async t => {
  const fx = fixture(t); await seedThings(fx, {})
  const { m } = make(fx, sc, { engine: () => REPLY_POINT, recentOf: () => PRIOR })
  const p = await m.propose({ message: S_POINT, turn: turnN(2) })
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(2) }).jobId)
  assert.equal(job.status, 'done')
  assert.equal(m.job(job.jobId).doneText, '반영했습니다 (새로 만든 대상 0개, 이미 있는 대상에 붙인 것 2개)')
})

test('L204 mixed: 1 new + 1 existing', async t => {
  const fx = fixture(t); await seedThings(fx, {})
  const reply = JSON.stringify({ things: [{ name: 'A사', fact: 'x' }, { name: 'G사', fact: 'y' }] })
  const { m } = make(fx, sc, { engine: () => reply })
  const p = await m.propose({ message: S_POINT, turn: turnN(2) })
  const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(2) }).jobId)
  assert.equal(m.job(job.jobId).doneText, MULTI_THING_TEXT.done(1, 1))
})

test('L204 (3) off: single-thing and flag-off paths carry no doneText; chip keeps the old word', async t => {
  assert.equal(chipView({ status: 'done', changeId: 'c' }).text, '반영했습니다')
  const fx = fixture(t)
  const { m } = make(fx, sc, { multi: false, recent: false, engine: () => REPLY_NEW })
  const p = await m.propose({ message: S_NEW, turn: turnN(1) })
  if (p.status === 'proposal') { const job = await waitJob(m, m.confirm({ proposalId: p.proposalId, turn: turnN(1) }).jobId); assert.equal('doneText' in m.job(job.jobId), false) }
  assert.ok(!('multiCount' in p))
})
