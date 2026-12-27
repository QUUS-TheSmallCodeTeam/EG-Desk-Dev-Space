import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { chmod, mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { Readable } from 'node:stream'
import { candidatesFromOntologyGraph, DECISION_CONTEXT_KEY, decisionContextActivity, prepareTurnContext } from './egdesk-context-setup.mjs'
import { CORRECTION_ITEM_TITLE, CORRECTION_RULE, correctionsForTurn, createCorrectionLog, recordedCorrections } from './egdesk-membrain-correction-first.mjs'
import { workspaceCandidates } from './egdesk-prefetch.mjs'
import { registerConversationForgetters } from './egdesk-conversation-forgetters.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

// What the person corrected in this conversation goes first in the attached material, also while the memory has not been written yet
// (flag EGDESK_MEMBRAIN_CORRECTION_FIRST, default off). Fake decision model, fake engine, stores in temporary folders, made-up sentences.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
function conceptsOnly() {
  const g = structuredClone(seedGraph)
  const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id))
  const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []
  g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const OLD = '설치비는 52만 원이야', NOW = '설치비는 52만 원이 아니라 48만 원이야', ASK = '그럼 견적서 총액은 얼마야?'
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }] })
const yes = p => ({ type: 'predicate', probability: p })
const doc = (id, title, text, extra = {}) => ({ id, kind: 'document', title, summary: text, timeSlice: 'present', loadText: () => `# ${title}\n\n${text}`, ...extra })
// scores: title of the catalog line -> relevance
function judge(scores, seen = []) {
  return { seen, decide: async request => {
    seen.push(request)
    const lines = request.input.flatMap(item => (Array.isArray(item.content) ? item.content.map(part => part.text) : [item.content])).join('\n').split('\n')
    return { model: 'fake', latencyMs: 1, usage: null, answers: Object.fromEntries(request.questions.map(q => {
      if (!q.name.startsWith('rel_')) return [q.name, choice(q.choices?.[0]?.value ?? 'answer')]
      const line = lines.find(item => item.startsWith(`#${q.name.slice(4)} |`)) ?? ''
      return [q.name, yes(Object.entries(scores).find(([title]) => line.includes(title))?.[1] ?? 0.05)]
    })) }
  } }
}
const file = doc('workspace:견적서.txt', '견적서.txt', '설치비 52만 원, 운송비 10만 원', { sourceRef: '견적서.txt' })
const oldFact = doc('ontology:f-old', '설치비 사실', OLD, { sourceRef: 'ontology/facts/f-old.md' })
const open = (extra = {}) => ({ id: 'said:r1', at: Date.parse('2026-12-24T06:00:00Z'), text: NOW, replaces: [], ...extra })
const packetOf = out => out.extraContext[DECISION_CONTEXT_KEY] ?? ''

test('the correction is the first item, before a named file and before anything the model chose, and the packet says it holds', async () => {
  const run = corrections => prepareTurnContext({ message: '견적서.txt 보고 총액 알려 줘', candidates: [oldFact, file], client: judge({ '설치비 사실': 0.9 }), ...(corrections ? { corrections } : {}) })
  const out = await run([open()]), packet = packetOf(out)
  assert.deepEqual(out.selected.map(item => [item.id, item.reason]), [['said:r1', 'corrected'], ['workspace:견적서.txt', 'mentioned'], ['ontology:f-old', 'scored']])
  assert.ok(packet.indexOf(NOW) > 0 && packet.indexOf(NOW) < packet.indexOf('운송비 10만 원'), 'its words come before the material that still holds the old value')
  assert.ok(packet.includes(CORRECTION_RULE) && packet.indexOf(CORRECTION_RULE) < packet.indexOf(NOW)); assert.ok(packet.includes('2026-12-24T06:00:00.000Z'))
  assert.equal(out.selected[0].title, CORRECTION_ITEM_TITLE)
  // the room is filled from the front: a small limit keeps the correction
  const small = await prepareTurnContext({ message: '견적서.txt 보고 총액 알려 줘', candidates: [file], client: judge({}), maxItems: 1, corrections: [open()] })
  assert.deepEqual(small.selected.map(item => item.id), ['said:r1'])
})

test('a file changed after the person said it is not called older; one changed before it is, and the comparison is by time only', async t => {
  assert.doesNotMatch(CORRECTION_RULE, /newer than everything/)
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-correction-time-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const said = Date.parse('2026-12-24T06:00:00Z'), hour = 3600_000
  const put = (name, at) => { const p = path.join(dir, name); writeFileSync(p, `${name}: 설치비 45만 원`); utimesSync(p, new Date(at), new Date(at)) }
  put('먼저.txt', said - hour); put('나중.txt', said + hour)
  const files = await workspaceCandidates(dir)
  const ask = async (list, corrections) => packetOf(await prepareTurnContext({ message: '먼저.txt 나중.txt 보고 총액 알려 줘', candidates: list, client: judge({}), ...(corrections ? { corrections } : {}) }))
  const ruleOf = packet => packet.slice(packet.indexOf(CORRECTION_RULE) + CORRECTION_RULE.length, packet.indexOf('[item id='))
  const both = ruleOf(await ask(files, [open()]))
  assert.match(both, /changed after/i); assert.ok(both.includes('workspace:나중.txt 2026-12-24T07:00:00.000Z')); assert.ok(both.includes('said:r1 2026-12-24T06:00:00.000Z')); assert.ok(!both.includes('먼저.txt'))
  assert.equal(ruleOf(await ask(files.filter(item => item.title === '먼저.txt'), [open()])).trim(), '', 'nothing changed after it: the rule alone')
  // two corrections with the change in between: both times are told, so neither is compared with the wrong one
  const between = ruleOf(await ask(files, [open({ id: 'said:r2', at: said + 2 * hour, text: '운송비는 9만 원이야' }), open()]))
  assert.ok(between.includes('said:r2 2026-12-24T08:00:00.000Z') && between.includes('said:r1 2026-12-24T06:00:00.000Z') && between.includes('workspace:나중.txt'))
  assert.equal(ruleOf(await ask(files, [open({ at: 0 })])).trim(), '', 'a time nobody knows is compared with nothing')
  // without a correction the time of a file changes nothing in what is attached
  assert.equal(await ask(files), await ask(files.map(({ changedAt, ...item }) => item)))
})

test('a value known to be replaced is taken out of the material; its place is what the person said', async () => {
  const out = await prepareTurnContext({ message: ASK, candidates: [oldFact], client: judge({ '설치비 사실': 0.9 }), corrections: [open({ replaces: ['ontology:f-old'] })] })
  assert.deepEqual(out.selected.map(item => item.id), ['said:r1'])
  assert.ok(packetOf(out).includes(NOW)); assert.ok(!packetOf(out).includes(`# 설치비 사실`))
  assert.deepEqual(out.receipt.corrected, { first: 1, leftOut: ['ontology:f-old'] })
})

test('a correction already in memory leads the items, also when only another item was asked for; the newest comes first', async () => {
  const fact = doc('ontology:f-now', '설치비 새 사실', NOW, { sourceRef: 'ontology/facts/f-now.md' })
  const recorded = { candidateId: 'ontology:f-now', at: 2, replaces: [] }
  const chosen = await prepareTurnContext({ message: ASK, candidates: [file, fact], client: judge({ '견적서.txt': 0.95, '설치비 새 사실': 0.6 }), corrections: [recorded] })
  assert.deepEqual(chosen.selected.map(item => item.id), ['ontology:f-now', 'workspace:견적서.txt']); assert.equal(chosen.selected[0].probability, 0.6)
  const ride = await prepareTurnContext({ message: ASK, candidates: [file, fact], client: judge({ '견적서.txt': 0.95 }), corrections: correctionsForTurn({ waiting: [open({ at: 1 })], recorded: [recorded] }) })
  assert.deepEqual(ride.selected.map(item => item.id), ['ontology:f-now', 'said:r1', 'workspace:견적서.txt'])
  const alone = await prepareTurnContext({ message: ASK, candidates: [file, fact], client: judge({ '설치비 새 사실': 0.9 }), corrections: [recorded, open()] })
  assert.deepEqual(alone.selected.map(item => item.id), ['ontology:f-now'], 'nothing that could hold an older value goes along, so nothing more is added')
})

test('nothing else attached: nothing is added; no candidates and a failed decision stay as they are', async () => {
  const none = await prepareTurnContext({ message: ASK, candidates: [file], client: judge({}), corrections: [open()] })
  assert.equal(none.status, 'empty'); assert.deepEqual(none.extraContext, {})
  assert.equal((await prepareTurnContext({ message: ASK, candidates: [], client: judge({}), corrections: [open()] })).status, 'skipped')
  assert.equal((await prepareTurnContext({ message: ASK, candidates: [file], client: { decide: async () => { throw new Error('down') } }, corrections: [open()] })).status, 'fallback')
})

test('the earlier words are not sent to the decision model that picks material, and the answer check knows them', async () => {
  const withIt = [], without = []
  const out = await prepareTurnContext({ message: ASK, candidates: [oldFact, file], client: judge({ '견적서.txt': 0.9 }, withIt), corrections: [open()] })
  await prepareTurnContext({ message: ASK, candidates: [oldFact, file], client: judge({ '견적서.txt': 0.9 }, without) })
  const sent = list => JSON.stringify(list.map(({ input, questions, promptCacheKey }) => ({ input, questions, promptCacheKey })))
  assert.equal(sent(withIt), sent(without)); assert.ok(!sent(withIt).includes('48만'))
  assert.ok(out.draftEvidence[0].text.includes(NOW), 'a right answer is not called unsupported because an older file says otherwise')
  const row = decisionContextActivity({ answerId: 'a', selected: out.selected })
  assert.ok(!JSON.stringify(row).includes('48만'), 'the record names it, it does not copy the words')
})

test('flag off is the same material byte for byte: no corrections, an empty list and the argument left out are one', async () => {
  const run = extra => prepareTurnContext({ message: '견적서.txt 보고 총액 알려 줘', candidates: [oldFact, file], client: judge({ '설치비 사실': 0.9 }), ...extra })
  const base = await run({}), same = async extra => { const out = await run(extra); assert.equal(packetOf(out), packetOf(base)); assert.deepEqual(out.receipt, base.receipt); assert.deepEqual(out.selected, base.selected); assert.deepEqual(out.draftEvidence, base.draftEvidence) }
  await same({ corrections: null }); await same({ corrections: [] }); await same({ corrections: undefined })
  assert.ok(!packetOf(base).includes(CORRECTION_RULE)); assert.equal('corrected' in base.receipt, false)
})

test('the list of one conversation: only the newest message not yet looked at waits, three at most, and it ends with the record, a refusal or the conversation', () => {
  let at = 0
  const log = createCorrectionLog({ now: () => ++at })
  log.sent('c', '안녕'); log.sent('c', '견적서 열어 줘'); log.sent('c', ASK)
  assert.deepEqual(log.open('c', ASK).map(item => item.text), ['견적서 열어 줘'])
  log.heard('c', '견적서 열어 줘', { runId: 'r2', answerId: 'a2' }); log.settled('c', '견적서 열어 줘', false)
  assert.deepEqual(log.open('c', ASK), [])
  for (const text of ['가', '나', '다', '라']) { log.heard('c', text, {}); log.settled('c', text, true) }
  assert.deepEqual(log.open('c', '').map(item => item.text), ['라', '다', '나'])
  assert.deepEqual(log.open('other', ''), [], 'another conversation has none')
  log.clear('c'); assert.deepEqual(log.open('c', ''), [])
})

const waitFor = async read => { for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value; await new Promise(r => setTimeout(r, 5)) } throw new Error('did not happen') }
function recorder(t, { first = true, relation = 'replace', kinds = {}, intent = {}, slow = null } = {}) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-correction-first-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite'), correctedValues: () => true })
  store.importGraph(conceptsOnly())
  t.after(() => { try { store.close() } catch {} rmSync(dir, { recursive: true, force: true }) })
  const state = { relation, down: false, target: 0.95 }
  const client = { decide: async ({ questions, input }) => {
    if (state.down) throw new Error('down')
    const text = String(input).replace(/^[\s\S]*?Message:\n/, '').split('\n')[0]
    return { model: 'fake', latencyMs: 1, usage: null, answers: Object.fromEntries(questions.map(q => {
      const values = q.choices.map(c => c.value)
      const pick = { membrain_fact_conflict: state.relation, membrain_correction: 'keep', membrain_fact_kind: kinds[text] ?? 'fact', statement: 'neither', membrain_forbid_intent: intent[text] ?? 'none',
        membrain_fact_target: values.find(v => v !== '목록에 없음'), membrain_forbid_target: values.find(v => v !== '목록에 없음') }[q.name]
      return [q.name, choice(pick ?? values.find(v => v === 'no listed plan') ?? values[0], q.name === 'membrain_fact_target' ? state.target : 0.95)]
    })) }
  } }
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, auto: () => true, conflict: () => true, ...(slow ? { factSplit: () => true } : {}), ...(first ? { correctionFirst: () => true } : {}),
    store: () => store, client, writeText: async () => { if (slow) await slow(); return 'x' } })
  const turn = n => ({ conversationId: 'conv', runId: `r${n}`, answerId: `a${n}` })
  const propose = (message, n) => m.propose({ message, turn: turn(n) })
  const done = p => waitFor(() => { const job = m.job(p.jobId); return job.status !== 'running' && job })
  return { m, store, state, propose, done, record: async (message, n) => done(await propose(message, n)), list: message => m.corrections({ conversationId: 'conv', message }) }
}

test('while the memory is still being written the person\'s words stand in; once written the new fact leads; undone, nothing is left', async t => {
  let release; const held = new Promise(resolve => { release = resolve }); let hold = false
  const r = recorder(t, { slow: () => (hold ? held : null) })
  assert.equal((await r.record(OLD, 1)).status, 'done')
  assert.deepEqual(await r.list(ASK), [], 'a first statement corrects nothing')
  hold = true
  const p = await r.propose(NOW, 2)
  const waiting = await r.list(ASK)
  assert.deepEqual(waiting.map(item => [item.id, item.text]), [['said:a2', NOW]])
  assert.deepEqual(await r.list(NOW), [], 'the message being sent now is not repeated')
  release(); const job = await r.done(p); assert.equal(job.status, 'done')
  const now = r.store.readGraph().nodes.find(n => n.value === NOW)
  assert.deepEqual((await r.list(ASK)).map(item => [item.candidateId, item.text]), [[`ontology:${now.id}`, undefined]])
  // the next answer: the new fact first, the old one only as what it was before, although the file still holds the old value
  const out = await prepareTurnContext({ message: ASK, candidates: [file, ...candidatesFromOntologyGraph(r.store.readGraph(), { conflictRead: true })], client: judge({ '견적서.txt': 0.9 }), corrections: await r.list(ASK) })
  assert.equal(out.selected[0].id, `ontology:${now.id}`)
  r.store.revertChange(job.changeId)
  assert.deepEqual(await r.list(ASK), [])
})

test('a record that failed keeps the words; what is no fact, was not to be remembered or was forgotten does not stay', async t => {
  const r = recorder(t, { kinds: { [ASK]: 'other' }, intent: { '이건 기억하지 마': 'do_not_record', '설치비 기억은 지워 줘': 'forbid' } })
  await r.record(OLD, 1)
  r.state.down = true
  assert.notEqual((await r.propose(NOW, 2)).status, 'proposal')
  assert.deepEqual((await r.list(ASK)).map(item => item.text), [NOW])
  r.state.down = false; r.state.target = 0.4
  assert.notEqual((await r.propose('아니, 그건 48만이야', 6)).status, 'proposal')
  assert.deepEqual((await r.list(ASK)).map(item => item.text), ['아니, 그건 48만이야', NOW], 'a fact whose thing could not be told')
  r.state.target = 0.95; registerConversationForgetters({ onForgetConversation: (name, forget) => { assert.equal(name, 'membrain_corrections'); forget({ conversationIds: ['conv'] }) } }, { corrections: r.m }); assert.deepEqual(await r.list(ASK), []); r.state.down = true; await r.propose(NOW, 7); r.state.down = false
  assert.notEqual((await r.propose(ASK, 3)).status, 'proposal'); assert.deepEqual((await r.list('다음')).map(item => item.text), [NOW])
  await r.m.handlePreTurn({ message: '이건 기억하지 마', turn: { conversationId: 'conv', runId: 'r4' } })
  assert.deepEqual((await r.list('다음')).map(item => item.text), [NOW], 'words that were not to be remembered are not kept')
  await r.m.handlePreTurn({ message: '설치비 기억은 지워 줘', turn: { conversationId: 'conv', runId: 'r5' } })
  assert.deepEqual(await r.list('다음'), [], 'after a request to forget nothing of this conversation is told again')
})

// The words of one conversation may hold what the person asks another one to forget, or removes in the ontology window.
test('asked to forget, in a conversation or in the ontology window: no conversation tells its waiting words again', async t => {
  const r = recorder(t, { intent: { '설치비 기억은 지워 줘': 'forbid', '이건 기억하지 마': 'do_not_record' } }), other = { conversationId: 'other', runId: 'r8', answerId: 'a8' }
  const texts = async () => (await r.m.corrections({ conversationId: 'other', message: '다음' })).map(item => item.text)
  const wait = async () => { r.state.down = true; await r.m.propose({ message: '설치비 그거 52만 원으로 정했잖아', turn: other }); r.state.down = false; assert.deepEqual(await texts(), ['설치비 그거 52만 원으로 정했잖아']) }
  await r.record(OLD, 1); await wait()
  await r.m.handlePreTurn({ message: '견적서 열어 줘', turn: { conversationId: 'conv', runId: 'r2' } }); await r.m.handlePreTurn({ message: '이건 기억하지 마', turn: { conversationId: 'conv', runId: 'r3' } })
  assert.equal((await texts()).length, 1, 'any other message leaves them')
  assert.equal((await r.m.handlePreTurn({ message: '설치비 기억은 지워 줘', turn: { conversationId: 'conv', runId: 'r4' } })).status, 'forbidden'); assert.deepEqual(await texts(), [])
  // nothing recorded to forget: the words waiting may be the very thing that was meant
  await wait(); assert.notEqual((await r.m.handlePreTurn({ message: '설치비 기억은 지워 줘', turn: { conversationId: 'conv2', runId: 'r5' } }))?.status, 'forbidden'); assert.deepEqual(await texts(), [])
  // the first message of a conversation that has no id yet
  await wait(); await r.m.handlePreTurn({ message: '설치비 기억은 지워 줘', turn: { runId: 'r6' }, onBound: () => {} }); assert.deepEqual(await texts(), [])
  // judged only after the answer
  await wait(); await r.m.propose({ message: '설치비 기억은 지워 줘', turn: { conversationId: 'conv3', runId: 'r7', answerId: 'a7' } }); assert.deepEqual(await texts(), [])
  // the ontology window
  await wait(); const fact = (await r.record(NOW, 9)) && r.store.readGraph().nodes.find(node => node.value === NOW), sent = []
  const post = async factId => { const req = Object.assign(Readable.from([JSON.stringify({ factId })]), { method: 'POST', url: '/ontology/fact/forbid', socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:39218', 'x-egdesk-ontology-profile': 'a'.repeat(64), 'x-egdesk-ontology-token': 'b'.repeat(64), 'content-type': 'application/json' } })
    await handleOntologyHttp(req, new URL('http://127.0.0.1:39218/ontology/fact/forbid'), { binding: { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }, store: r.store, windowLog: true, membrain: r.m, send: (status, body) => sent.push([status, body.status ?? body.code]) }) }
  await post('fact-none'); assert.equal((await texts()).length, 1, 'refused: nothing was forgotten'); await post(fact.id); assert.deepEqual(sent.map(item => item[0]), [404, 200]); assert.deepEqual(await texts(), [])
})

test('flag off: the recorder keeps no list, asks nothing more and writes the same', async t => {
  const off = recorder(t, { first: false })
  await off.record(OLD, 1); await off.record(NOW, 2)
  assert.equal(await off.list(ASK), null)
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /if \(chat\.membrainCorrections\) registerConversationForgetters\(chat, \{ corrections: membrainOntology \}\)/)
  assert.match(bridge, /correctionFirst: \(\) => process\.env\.EGDESK_MEMBRAIN_CORRECTION_FIRST === 'on'/)
  assert.match(bridge, /if \(membrainOntology && process\.env\.EGDESK_MEMBRAIN_AUTO === 'on' && process\.env\.EGDESK_MEMBRAIN_CORRECTION_FIRST === 'on'\) chat\.membrainCorrections = /)
})

test('recorded corrections come from the change log of this conversation only, newest first, without what was undone or replaced since', () => {
  const row = (changeId, id, at, extra = {}) => ({ changeId, at, kind: 'fact_note', provenance: { auto: true, conflict: 'replace', turn: { conversationId: 'conv' }, ...extra.provenance }, added: [{ collection: 'nodes', key: id, record: { type: 'fact' } }], ...(extra.revertedAt ? { revertedAt: extra.revertedAt } : {}) })
  const graph = { nodes: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, type: 'fact', value: id, ...(id === 'b' ? { supersededBy: 'c' } : {}) })), edges: [], membrainLog: [
    row('1', 'a', '2026-12-01T00:00:00Z'), row('2', 'b', '2026-12-02T00:00:00Z'), row('3', 'c', '2026-12-03T00:00:00Z'), row('4', 'd', '2026-12-04T00:00:00Z', { revertedAt: 'x' }),
    row('5', 'e', '2026-12-05T00:00:00Z', { provenance: { turn: { conversationId: 'other' } } }), row('6', 'e', '2026-12-05T00:00:00Z', { provenance: { conflict: 'conflict' } })] }
  assert.deepEqual(recordedCorrections(graph, 'conv').map(item => item.candidateId), ['ontology:c', 'ontology:a'])
  assert.deepEqual(recordedCorrections(graph, ''), []); assert.deepEqual(recordedCorrections(null, 'conv'), [])
})

test('two messages through the real turn: the second one carries the correction first while the record of the first is still running; without the flag the turn is as before', async t => {
  const send = async corrections => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-correction-turn-')); await chmod(dir, 0o700)
    const store = openChatStore({ dataDir: path.join(dir, 'chat'), ownerScope: 'synthetic' })
    t.after(() => { try { store.close() } catch {} rmSync(dir, { recursive: true, force: true }) })
    const starts = [], asked = []; let turns = 0
    const chat = new CodexChatRuntime({ store, requireStore: true, getOwnerKey: () => 'codex:synthetic:qa', resolveProjectWorkspace: async () => null,
      profiles: { runProfile: (p, r) => ({ binding: { profileId: p, revision: r ?? 1, hash: 'h' }, developerInstructions: 'x', toolCeiling: null, model: null }) },
      request: async (method, p) => {
        if (method === 'thread/start') return { thread: { id: 't1' }, cwd: '/work', model: 'syn' }
        if (method === 'thread/resume') return { thread: { id: p.threadId, turns: [] }, cwd: '/work' }
        if (method === 'config/read') return { config: { developer_instructions: null } }
        if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
        starts.push(p)
        const id = `turn-${++turns}`, timing = { threadId: p.threadId, turnId: id }, tell = (m, q) => chat.handleNotification({ method: m, params: q })
        setImmediate(() => setImmediate(async () => {
          await tell('item/started', { ...timing, item: { id: `a${id}`, type: 'agentMessage', phase: 'final_answer', text: '' } })
          await tell('item/completed', { ...timing, item: { id: `a${id}`, type: 'agentMessage', phase: 'final_answer', text: '네' } })
          await tell('turn/completed', { threadId: p.threadId, turn: { id, status: 'completed', items: [] } })
        }))
        return { turn: { id, status: 'inProgress', items: [] } }
      },
      respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null,
      decisionContext: { mode: () => 'on', settingsGeneration: () => 0, configured: () => true, budgetMs: 800, client: judge({ '견적서.txt': 0.9 }), collect: async () => [file] } })
    if (corrections) chat.membrainCorrections = async args => { asked.push(args); return args.message === ASK ? [open()] : [] }
    chat.setConnection(true)
    for (const [i, message] of [NOW, ASK].entries()) {
      const conversationId = i ? 't1' : undefined
      await chat.send({ message, clientThreadId: 'dm-1', requestId: `q${i}`, ...(conversationId ? { conversationId } : {}), profileId: 'sol', replyDestination: 'direct' })
      await waitFor(() => store.listMessages('dm-1').messages.filter(m => m.role === 'assistant' && m.status === 'complete').length > i)
    }
    return { packet: starts[1].additionalContext?.[DECISION_CONTEXT_KEY]?.value ?? JSON.stringify(starts[1]), asked }
  }
  const on = await send(true), off = await send(false)
  assert.deepEqual(on.asked.map(item => [item.conversationId, item.message]), [['', NOW], ['t1', ASK]])
  assert.ok(on.packet.includes(NOW) && on.packet.indexOf(NOW) < on.packet.indexOf('운송비 10만 원'))
  assert.ok(off.packet.includes('운송비 10만 원') && !off.packet.includes('48만'))
})
