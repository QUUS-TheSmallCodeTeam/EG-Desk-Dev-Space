import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createAgentWikiRuntime } from './agent-wiki-runtime.mjs'
import { verifyFileEvidence } from './egdesk-memory-file-evidence.mjs'
import { isPersonConfirmedNode } from './egdesk-membrain-conflict-read.mjs'
import { UPKEEP_FAIL_NOTICE, UPKEEP_QUEUE_FILE, createMemoryUpkeep } from './egdesk-memory-upkeep.mjs'
import { openUpkeepQueue } from './egdesk-memory-upkeep-queue.mjs'

// Memory upkeep, part 3 (flag EGDESK_MEMORY_UPKEEP): the list of what is left to put right, and the one worker that does it. A fake engine, a fake clock and real stores; no model is called.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
function conceptsOnly() {
  const g = JSON.parse(JSON.stringify(seedGraph))
  const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id))
  const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []
  g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const DAY = 86_400_000
const said = 'c-old'

function world(t, { answers = [], wiki = false, auto = false, agents = false, clock = Date.now() } = {}) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-upkeep-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(conceptsOnly())
  t.after(() => { try { store.close() } catch { /* closed in the test */ } })
  const w = { dir, store, now: clock, calls: [], notices: [], timers: [], words: new Map(), roots: new Map(), answers: [...answers], auto, agents, logs: [] }
  w.wiki = wiki ? createAgentWikiRuntime({ dataDir: dir }) : null
  if (w.wiki) t.after(() => w.wiki.close())
  let n = 0
  const thing = store.applyFactNote({ newConcept: { label: '대한물산', body: '거래처' }, label: '첫 메모', text: '대한물산은 부산에 있는 거래처예요', provenance: { confirmationId: 'seed', auto: true } })
  w.about = thing.thingId
  w.note = (text, { provenance = {}, ...extra } = {}) => store.applyFactNote({ aboutConceptId: w.about, label: '메모', text, ...extra,
    provenance: { confirmationId: `t-${++n}`, auto: true, turn: { conversationId: said, runId: `old-${n}`, answerId: `old-a${n}` }, ...provenance } }).nodeId
  w.node = id => store.readGraph().nodes.find(item => item.id === id)
  w.facts = () => store.readGraph().nodes.filter(item => item.type === 'fact')
  w.edges = relation => store.readGraph().edges.filter(edge => edge.relation === relation)
  w.queueFile = path.join(dir, 'settings', UPKEEP_QUEUE_FILE)
  w.queue = () => JSON.parse(readFileSync(w.queueFile, 'utf8'))
  w.open = (extra = {}) => {
    w.upkeep = createMemoryUpkeep({ dataDir: dir, store: () => store, wiki: w.wiki, autoOn: () => w.auto, agentScope: () => w.agents, now: () => w.now, log: line => w.logs.push(line),
      engine: async call => { w.calls.push(call); const next = w.answers.shift(); const out = typeof next === 'function' ? await next(call) : next; return out === undefined ? { status: 'ok', text: '{"changes":[]}' } : typeof out === 'string' ? { status: 'ok', text: out } : out.changes ? { status: 'ok', text: JSON.stringify(out) } : out },
      readTurn: turn => w.words.get(turn.runId) ?? null, resolveRoot: id => w.roots.get(id) ?? null, notify: notice => w.notices.push(notice),
      setTimer: (fn, ms) => { const timer = { fn, ms, on: true, unref() {} }; w.timers.push(timer); return timer }, clearTimer: timer => { timer.on = false }, ...extra })
    t.after(() => w.upkeep.close())
    return w.upkeep
  }
  w.liveTimers = () => w.timers.filter(timer => timer.on)
  w.fire = async ms => { w.now += ms; for (const timer of w.liveTimers()) { timer.on = false; timer.fn() } await w.upkeep.flush() }
  // A finished turn, as the chat runtime hands it over.
  w.say = async (text, { runId = `run-${++n}`, conversationId = 'c-new', engineId = 'codex', agentProfileId = null, ...extra } = {}) => {
    w.words.set(runId, text)
    const taken = w.upkeep.onTurnCompleted({ engineId, engineProfileId: null, conversationId, runId, answerId: `a-${runId}`, clientThreadId: `ui-${conversationId}`, requestId: `q-${runId}`, agentProfileId, text, ...extra })
    await w.upkeep.flush()
    return taken
  }
  return w
}
const replace = (value, quote, extra = {}) => ({ changes: [{ id: 'F1', op: 'replace', value, quote, ...extra }] })

test('a finished turn alone is enough: the new value replaces the wrong one, with the person\'s words as its source, on Codex and on Claude', async t => {
  for (const engineId of ['codex', 'claude']) {
    const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '이제 45일로 바뀌었어')] })
    const old = w.note('대한물산 결제 조건은 30일이에요')
    w.open()
    assert.equal(await w.say('대한물산 결제 조건은 이제 45일로 바뀌었어', { engineId }), true)
    assert.equal(w.calls.length, 1)
    assert.equal(w.calls[0].engineId, engineId)
    assert.match(w.calls[0].prompt, /30일/)
    const next = w.node(w.node(old).supersededBy)
    assert.equal(next.value, '대한물산 결제 조건은 45일이에요')
    const row = w.store.changeLog().at(-1)
    assert.equal(row.provenance.source, 'memory-upkeep')
    assert.equal(row.provenance.auto, true)
    assert.equal(row.provenance.conflict, 'replace')
    assert.equal(row.provenance.evidence[0].quote, '이제 45일로 바뀌었어')
    assert.deepEqual(row.provenance.turn.conversationId, 'c-new')
    assert.equal(w.upkeep.status().pending, 0)
    assert.deepEqual(w.liveTimers(), [])
    w.store.revertChange(row.changeId)
    assert.equal(w.node(old).supersededBy, undefined, 'taking it back puts the earlier one in place')
  }
})

test('nothing to do costs nothing: no engine, no timer, no file, no change record', async t => {
  const w = world(t)
  w.note('대한물산 결제 조건은 30일이에요')
  const rows = w.store.changeLog().length
  w.open()
  w.upkeep.sweepPending({ reason: 'startup' })
  w.upkeep.sweepPending({ reason: 'conversation_open', conversationId: 'c-new' })
  w.upkeep.onFilesChanged([{ rootId: 'root-1', relativePath: 'docs/other.md', change: 'change' }])
  await w.upkeep.flush()
  assert.equal(await w.say('오늘 점심 뭐 먹을까?'), true)
  assert.equal(await w.say('   '), false)
  assert.equal(w.calls.length, 0)
  assert.deepEqual(w.timers, [])
  assert.equal(existsSync(path.join(w.dir, 'settings')), false)
  assert.equal(w.store.changeLog().length, rows)
  assert.deepEqual(w.upkeep.notices(), [])
})

test('an Antigravity turn is never taken, and neither is one without ids', async t => {
  const w = world(t)
  w.note('대한물산 결제 조건은 30일이에요')
  w.open()
  assert.equal(await w.say('대한물산 결제 조건은 이제 45일이야', { engineId: 'antigravity' }), false)
  assert.equal(await w.say('대한물산 결제 조건은 이제 45일이야', { conversationId: '' }), false)
  assert.equal(w.upkeep.onTurnCompleted(null), false)
  assert.equal(w.calls.length, 0)
  assert.equal(existsSync(w.queueFile), false)
})

test('words the person did not say are refused, the reason goes into the next attempt, and that one is written', async t => {
  const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '대표님이 45일이라고 하심'), replace('대한물산 결제 조건은 45일이에요', '45일로 바꿨어')] })
  const old = w.note('대한물산 결제 조건은 30일이에요')
  w.open()
  await w.say('대한물산 결제 조건 45일로 바꿨어')
  assert.equal(w.calls.length, 2)
  assert.doesNotMatch(w.calls[0].prompt, /Previous attempt/)
  assert.match(w.calls[1].prompt, /Previous attempt was rejected because: unquoted\. Fix this exact issue\./)
  assert.equal(w.node(w.node(old).supersededBy).value, '대한물산 결제 조건은 45일이에요')
  assert.deepEqual(w.notices, [])
})

test('three refusals stop it for good, with one line and no fourth call, also after a restart', async t => {
  const wrong = replace('대한물산 결제 조건은 60일이에요', '대한물산 결제 조건 45일로 바꿨어') // 60 is said nowhere
  const w = world(t, { answers: [wrong, 'not json', { status: 'ok', text: '{"changes":[{"id":"F9","op":"retire","quote":"45일로 바꿨어"}]}' }, wrong] })
  const old = w.note('대한물산 결제 조건은 30일이에요')
  w.open()
  await w.say('대한물산 결제 조건 45일로 바꿨어')
  assert.equal(w.calls.length, 3)
  assert.match(w.calls[1].prompt, /because: number_not_said\./)
  assert.match(w.calls[2].prompt, /because: bad_answer\./)
  assert.equal(w.node(old).supersededBy, undefined)
  assert.equal(w.notices.length, 1)
  assert.equal(w.notices[0].text, '기억 정리를 세 번 시도했지만 반영하지 못했습니다 (대한물산). 기억 탭에서 확인해 주세요.')
  assert.equal(w.notices[0].reason, 'unknown_memory')
  assert.equal(w.notices[0].conversationId, 'c-new')
  assert.equal(UPKEEP_FAIL_NOTICE(''), '기억 정리를 세 번 시도했지만 반영하지 못했습니다. 기억 탭에서 확인해 주세요.')
  assert.equal(w.queue().items[0].status, 'failed_permanent')
  w.upkeep.sweepPending({ reason: 'conversation_open' })
  await w.upkeep.close()
  w.open()
  w.upkeep.sweepPending({ reason: 'startup' })
  await w.upkeep.flush()
  assert.equal(w.calls.length, 3)
  assert.equal(w.notices.length, 1, 'the line is not said again')
  const [notice] = w.upkeep.notices()
  assert.equal(w.upkeep.dismiss('unknown'), false)
  assert.equal(w.upkeep.dismiss(notice.id), true)
  assert.deepEqual(w.upkeep.notices(), [])
  assert.equal(await w.say('대한물산 결제 조건 45일로 바꿨어', { runId: w.calls[0].turn.runId }), true)
  assert.equal(w.calls.length, 3, 'the same turn is not taken twice')
})

test('what was left is there after a restart: a running one starts again with its count, and the file holds no words of the person', async t => {
  let release
  const w = world(t, { answers: ['no', () => new Promise(resolve => { release = resolve })] })
  const old = w.note('대한물산 결제 조건은 30일이에요')
  w.open()
  w.words.set('r1', '대한물산 결제 조건 45일로 바꿨어, 비밀 얘기')
  w.upkeep.onTurnCompleted({ engineId: 'codex', engineProfileId: 'work', conversationId: 'c-new', runId: 'r1', answerId: 'a1', clientThreadId: 'ui', requestId: 'q1', agentProfileId: null, text: w.words.get('r1') })
  while (!release) await new Promise(resolve => setImmediate(resolve))
  assert.equal(w.queue().items[0].status, 'running')
  assert.equal(w.queue().items[0].attempts, 1)
  assert.doesNotMatch(readFileSync(w.queueFile, 'utf8'), /45일|비밀 얘기|결제/)
  if (process.platform !== 'win32') assert.equal(statSync(w.queueFile).mode & 0o777, 0o600)
  await w.upkeep.close()
  release(replace('늦은 값 45', '45일로 바꿨어'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(w.node(old).supersededBy, undefined, 'an answer that comes after the stop is not written')
  w.answers = [replace('대한물산 결제 조건은 45일이에요', '45일로 바꿨어')]
  w.open()
  assert.equal(w.calls.length, 2)
  w.upkeep.sweepPending({ reason: 'startup' })
  await w.upkeep.flush()
  assert.equal(w.calls.length, 3)
  assert.equal(w.calls[2].engineProfileId, 'work')
  assert.match(w.calls[2].prompt, /because: bad_answer/)
  assert.equal(w.node(w.node(old).supersededBy).value, '대한물산 결제 조건은 45일이에요')
})

test('an engine that is not ready costs no attempt and waits for the next occasion; one that fails waits and is counted', async t => {
  const w = world(t, { answers: [{ status: 'not_ready', reason: 'engine_not_ready' }, { status: 'failed' }, replace('대한물산 결제 조건은 45일이에요', '45일로 바꿨어')] })
  const old = w.note('대한물산 결제 조건은 30일이에요')
  w.open()
  await w.say('대한물산 결제 조건 45일로 바꿨어')
  assert.equal(w.calls.length, 1)
  assert.equal(w.queue().items[0].attempts, 0)
  assert.deepEqual(w.liveTimers(), [], 'it is not asked again on a clock')
  w.upkeep.sweepPending({ reason: 'conversation_open' })
  await w.upkeep.flush()
  assert.equal(w.calls.length, 2)
  assert.equal(w.queue().items[0].attempts, 1)
  assert.equal(w.liveTimers().length, 1, 'one timer, once')
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 3)
  assert.ok(w.node(old).supersededBy)
  assert.deepEqual(w.liveTimers(), [])
})

test('a blocked way to write drops the work without a word', async t => {
  const w = world(t, { answers: [{ status: 'blocked', reason: 'account_changed' }] })
  w.note('대한물산 결제 조건은 30일이에요')
  w.open()
  await w.say('대한물산 결제 조건 45일로 바꿨어')
  assert.deepEqual(w.queue().items, [])
  assert.deepEqual(w.notices, [])
})

test('what the person confirmed is never replaced: the new value stands beside it as a disagreement', async t => {
  const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '45일로 바꿨어'), { changes: [{ id: 'F1', op: 'retire', quote: '그 조건은 이제 없어' }] }, { changes: [] }] })
  const old = w.note('대한물산 결제 조건은 30일이에요', { provenance: { auto: false, confirmedByPerson: true } })
  w.open()
  await w.say('대한물산 결제 조건 45일로 바꿨어')
  assert.equal(w.node(old).supersededBy, undefined)
  const [edge] = w.edges('contradicts')
  assert.equal(edge.target, old)
  assert.equal(w.node(edge.source).value, '대한물산 결제 조건은 45일이에요')
  assert.equal(w.store.changeLog().at(-1).provenance.conflict, 'conflict')
  await w.say('대한물산 결제 조건 있지, 그 조건은 이제 없어')
  assert.equal(w.node(old).status, undefined)
  assert.match(w.calls[2].prompt, /because: protected_by_person/)
})

test('a memory whose own record has left the change log (it keeps the last 200) is treated as the person\'s: a disagreement, not a replacement', async t => {
  const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '45일로 바꿨어')] })
  const old = w.note('대한물산 결제 조건은 30일이에요')
  const readGraph = () => { const graph = w.store.readGraph(); return { ...graph, membrainLog: graph.membrainLog.filter(row => !(row.added ?? []).some(item => item.key === old)) } }
  assert.equal(isPersonConfirmedNode(readGraph(), w.node(old)), false, 'nothing says so either way')
  w.open({ store: () => ({ readGraph, applyFactNote: note => w.store.applyFactNote(note), shelveFacts: items => w.store.shelveFacts(items) }) })
  await w.say('대한물산 결제 조건 45일로 바꿨어')
  assert.equal(w.node(old).supersededBy, undefined)
  assert.equal(w.edges('contradicts')[0].target, old)
})

test('"it no longer holds" puts the memory away, it is not deleted and one word brings it back', async t => {
  const w = world(t, { answers: [{ changes: [{ id: 'F1', op: 'retire', quote: '대한물산이랑은 거래 끝났어' }] }] })
  const old = w.note('대한물산과 매달 거래해요')
  const seed = w.facts().find(item => item.value.includes('부산')).id
  w.open()
  await w.say('대한물산이랑은 거래 끝났어')
  const gone = [old, seed].find(id => w.node(id).status === 'shelved')
  assert.equal(w.node(gone).shelvedReason, 'said_outdated')
  assert.equal(w.node(gone).shelvedEvidence.quote, '대한물산이랑은 거래 끝났어')
  const [entry] = w.upkeep.history().changes
  assert.equal(entry.kind, 'memory_shelve')
  assert.deepEqual(entry.items, [{ id: gone, reason: 'said_outdated' }])
  assert.equal(w.upkeep.restore({ factId: gone }).status, 'restored')
  assert.equal(w.node(gone).keptByPerson, true)
})

test('a last valid day becomes a due time, and the day after it the memory is put away without an engine', async t => {
  const w = world(t, { clock: Date.parse('2026-12-26T03:00:00Z'), answers: [replace('대한물산 창고는 수리 중이에요', '30일까지 수리해', { until: '2026-12-30' })] })
  w.note('대한물산 창고는 열려 있어요')
  w.open()
  await w.say('대한물산 창고는 30일까지 수리해')
  const fact = w.facts().find(item => item.expiresAt)
  assert.equal(fact.expiresAt, new Date(2026, 11, 31).toISOString(), 'through the end of that day, on this computer\'s clock')
  w.now = Date.parse('2027-01-02T00:00:00Z')
  w.upkeep.sweepPending({ reason: 'conversation_open' })
  await w.upkeep.flush()
  assert.equal(w.node(fact.id).status, 'expired')
  assert.equal(w.calls.length, 1)
})

test('a due day that has passed or was not a day is refused', async t => {
  for (const until of ['2026-12-01', '2026-02-31', '내일']) {
    const w = world(t, { clock: Date.parse('2026-12-26T03:00:00Z'), answers: [replace('대한물산 창고는 수리 중이에요', '창고는 수리해', { until }), { changes: [] }] })
    w.note('대한물산 창고는 열려 있어요')
    w.open()
    await w.say('대한물산 창고는 수리해')
    assert.match(w.calls[1].prompt, /because: bad_until/, until)
  }
})

test('secrets: neither the prompt nor the memory ever holds one', async t => {
  const key = ['sk', 'a'.repeat(24)].join('-')
  const w = world(t, { answers: [replace(`대한물산 열쇠는 ${key}`, '열쇠 바뀌었어'), { changes: [] }] })
  w.note('대한물산 열쇠는 금고에 있어요')
  w.open()
  await w.say(`대한물산 열쇠 바뀌었어 ${key}`)
  assert.equal(w.calls.length, 2)
  for (const call of w.calls) assert.doesNotMatch(call.prompt, new RegExp(key))
  assert.match(w.calls[1].prompt, /because: secret_in_value/)
  assert.equal(w.facts().some(item => item.value.includes(key)), false)
})

test('a value the person asked never to keep again is not written, and nobody is bothered with it', async t => {
  const w = world(t, { answers: [replace('대한물산 담당자는 김 부장이에요', '담당자 김 부장으로 바뀌었어')] })
  const banned = w.note('대한물산 담당자는 김 부장이에요')
  w.store.applyMemoryForbid({ factId: banned, provenance: { confirmationId: 'forbid-1' } })
  const old = w.note('대한물산 담당자는 이 과장이에요')
  w.open()
  await w.say('대한물산 담당자 김 부장으로 바뀌었어')
  assert.equal(w.calls.length, 1)
  assert.equal(w.node(old).supersededBy, undefined)
  assert.deepEqual(w.queue().items, [])
  assert.deepEqual(w.notices, [])
})

test('with AUTO on the turn waits first, and is dropped when AUTO wrote or was told to forget; otherwise it is done once the wait is over', async t => {
  const w = world(t, { auto: true, answers: [replace('대한물산 결제 조건은 60일이에요', '60일로 바꿨어')] })
  w.note('대한물산 결제 조건은 30일이에요')
  w.open()
  await w.say('대한물산 결제 조건 45일로 바꿨어', { runId: 'r-auto' })
  assert.equal(w.calls.length, 0)
  assert.equal(w.liveTimers().length, 1)
  const wait = w.liveTimers()[0].ms
  assert.ok(wait >= 60_000 && wait <= 300_000)
  w.note('대한물산 결제 조건은 45일이에요', { provenance: { turn: { conversationId: 'c-new', runId: 'r-auto', answerId: 'a-r-auto' } } })
  await w.fire(wait)
  assert.equal(w.calls.length, 0, 'AUTO did it')
  assert.deepEqual(w.queue().items, [])
  assert.deepEqual(w.liveTimers(), [])
  await w.say('대한물산 결제 조건 60일로 바꿨어', { runId: 'r-closed' })
  assert.equal(w.calls.length, 0)
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 1, 'no window looked at this turn')
  assert.ok(w.facts().some(item => item.value === '대한물산 결제 조건은 60일이에요'))
})

test('with memories of each Agent, a turn touches only its own Agent\'s, and one without an Agent none', async t => {
  const mine = { agentProfileId: 'p-jian', agentLabel: '지안' }
  const w = world(t, { agents: true, answers: [replace('대한물산 결제 조건은 45일이에요', '45일로 바꿨어')] })
  const common = w.note('대한물산 결제 조건은 30일이에요')
  const own = w.note('대한물산 결제 조건은 30일로 알고 있어요', { scope: mine })
  const other = w.note('대한물산 결제 조건은 30일이라고 들었어요', { scope: { agentProfileId: 'p-other', agentLabel: '하나' } })
  w.open()
  assert.equal(await w.say('대한물산 결제 조건 45일로 바꿨어'), false)
  assert.equal(await w.say('대한물산 결제 조건 45일로 바꿨어', { agentProfileId: 'p-jian' }), true)
  assert.equal(w.calls.length, 1)
  assert.match(w.calls[0].prompt, /알고 있어요/)
  assert.doesNotMatch(w.calls[0].prompt, /들었어요/)
  assert.deepEqual(w.node(w.node(own).supersededBy).scope, mine)
  assert.equal(w.node(common).supersededBy, undefined)
  assert.equal(w.node(other).supersededBy, undefined)
})

test('deleting a conversation takes its work with it, also the one that is running', async t => {
  let release
  const w = world(t, { answers: [() => new Promise(resolve => { release = resolve })] })
  const old = w.note('대한물산 결제 조건은 30일이에요')
  w.open()
  const going = w.say('대한물산 결제 조건 45일로 바꿨어')
  while (!release) await new Promise(resolve => setImmediate(resolve))
  assert.equal(w.upkeep.forgetConversation({ clientThreadId: 'another', conversationIds: ['c-other'] }), 0)
  assert.equal(w.upkeep.forgetConversation({ clientThreadId: 'ui-c-new', conversationIds: ['c-new'] }), 1)
  assert.equal(w.calls[0].signal.aborted, true)
  release(replace('대한물산 결제 조건은 45일이에요', '45일로 바꿨어'))
  await going
  assert.equal(w.node(old).supersededBy, undefined)
  assert.deepEqual(w.queue().items, [])
})

test('the same words twice: a day later the newer one is put away, and it comes back when the other is gone', async t => {
  const w = world(t)
  const first = w.note('대한물산은 월말에 정산해요'), second = w.note('대한물산은  월말에 정산해요')
  w.open()
  w.upkeep.sweepPending({ reason: 'startup' })
  await w.upkeep.flush()
  assert.equal(w.node(second).status, undefined, 'its answer can still take it back')
  w.now += DAY + 60_000
  w.upkeep.sweepPending({ reason: 'startup' })
  await w.upkeep.flush()
  assert.equal(w.node(second).shelvedReason, 'duplicate')
  assert.equal(w.node(second).shelvedKeptBy, first)
  assert.equal(w.node(first).status, undefined)
  const row = w.store.changeLog().find(item => item.added?.some(add => add.key === first))
  w.store.revertChange(row.changeId)
  w.now += 10_000
  w.upkeep.sweepPending({ reason: 'startup' })
  await w.upkeep.flush()
  assert.equal(w.node(second).status ?? null, null)
  assert.equal(w.calls.length, 0)
})

function fileWorld(t, options = {}) {
  const w = world(t, options)
  const root = path.join(w.dir, 'work')
  mkdirSync(path.join(root, 'docs'), { recursive: true })
  w.roots.set('root-1', root)
  w.file = path.join(root, 'docs', 'price.md')
  writeFileSync(w.file, '# 단가표\nA상품은 1,200원\nB상품은 900원\n')
  w.fromFile = (value, line, quote, extra = {}) => {
    const seen = verifyFileEvidence({ rootPath: root, relativePath: 'docs/price.md', startLine: line, endLine: line, quote })
    assert.equal(seen.ok, true)
    return w.note(value, { fileEvidence: { rootId: 'root-1', relativePath: 'docs/price.md', startLine: line, endLine: line, quote: seen.quote, fileSha256: seen.fileSha256, mtimeMs: seen.mtimeMs }, ...extra })
  }
  w.changed = async (relativePath = 'docs/price.md') => { w.upkeep.onFilesChanged([{ rootId: 'root-1', relativePath, change: 'change' }, { rootId: 'root-1', relativePath, change: 'change' }]); await w.upkeep.flush() }
  return w
}

test('a changed file: only a memory whose words are gone from it is asked about, once it is quiet, and the new value is held against the saved file', async t => {
  const w = fileWorld(t, { answers: [
    { changes: [{ id: 'F1', op: 'replace', value: 'A상품 단가는 1,500원', start_line: 2, end_line: 2, quote: 'A상품은 1,600원' }] },
    { changes: [{ id: 'F1', op: 'replace', value: 'A상품 단가는 1,500원', start_line: 2, end_line: 2, quote: 'A상품은 1,500원' }] },
  ] })
  const a = w.fromFile('A상품 단가는 1,200원', 2, 'A상품은 1,200원'), b = w.fromFile('B상품 단가는 900원', 3, 'B상품은 900원')
  w.open()
  await w.changed()
  await w.changed()
  assert.equal(w.queue().items.length, 1, 'one job for one file')
  assert.equal(w.calls.length, 0)
  writeFileSync(w.file, '# 단가표\nA상품은 1,500원\nB상품은 900원\n')
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 2)
  assert.equal(w.calls[0].turn, null)
  assert.match(w.calls[0].prompt, /1,200원/)
  assert.match(w.calls[1].prompt, /because: unquoted_file_evidence/)
  const next = w.node(w.node(a).supersededBy)
  assert.equal(next.value, 'A상품 단가는 1,500원')
  assert.equal(next.sourceRef, 'file://root-1/docs/price.md')
  assert.equal(next.fileEvidence.quote, 'A상품은 1,500원')
  assert.notEqual(next.fileEvidence.fileSha256, w.node(a).fileEvidence.fileSha256)
  assert.equal(w.node(b).supersededBy, undefined)
  await w.changed()
  await w.fire(w.liveTimers()[0]?.ms ?? 0)
  assert.equal(w.calls.length, 2, 'nothing in it is wrong any more')
})

test('a changed file never changes a rule, and stands beside what the person confirmed', async t => {
  const w = fileWorld(t, { answers: [{ changes: [{ id: 'F1', op: 'replace', value: 'B상품 단가는 950원', start_line: 3, end_line: 3, quote: 'B상품은 950원' }] }] })
  const rule = w.fromFile('A상품 단가는 언제나 1,200원으로 말해요', 2, 'A상품은 1,200원', { provenance: { judged: { kind: 'guide' } } })
  const sure = w.fromFile('B상품 단가는 900원', 3, 'B상품은 900원', { provenance: { auto: false, confirmedByPerson: true } })
  w.open()
  writeFileSync(w.file, '# 단가표\nA상품은 1,500원\nB상품은 950원\n')
  await w.changed()
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 1)
  assert.doesNotMatch(w.calls[0].prompt, /언제나/)
  assert.equal(w.node(rule).supersededBy, undefined)
  assert.equal(w.node(rule).status, undefined)
  assert.equal(w.node(sure).supersededBy, undefined)
  assert.equal(w.edges('contradicts')[0].target, sure)
})

test('a deleted file: seen gone twice, its automatic memories are put away without an engine, and come back with the file', async t => {
  const w = fileWorld(t, { wiki: true })
  const a = w.fromFile('A상품 단가는 1,200원', 2, 'A상품은 1,200원'), sure = w.fromFile('B상품 단가는 900원', 3, 'B상품은 900원', { provenance: { auto: false, confirmedByPerson: true } })
  w.wiki.putPage({ agentId: 'p-jian', id: 'page-auto', title: '단가', body: 'A상품은 1,200원', sourceRef: 'file://root-1/docs/price.md' })
  w.wiki.putPage({ agentId: 'p-jian', id: 'page-person', title: '메모', body: '직접 적은 글', sourceRef: 'file://root-1/docs/price.md', provenance: { kind: 'utterance', by: 'user' } })
  const page = id => w.wiki.inspectEntry({ agentId: 'p-jian', id }).item ?? w.wiki.inspectEntry({ agentId: 'p-jian', id })
  w.open()
  const text = readFileSync(w.file)
  rmSync(w.file)
  w.upkeep.sweepPending({ reason: 'startup' })
  await w.upkeep.flush()
  assert.equal(w.node(a).status, undefined, 'one look is not enough')
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.node(a).shelvedReason, 'source_missing')
  assert.equal(w.node(sure).status, undefined)
  assert.equal(JSON.stringify(page('page-auto')).includes('"archived"'), true)
  assert.equal(JSON.stringify(page('page-person')).includes('"archived"'), false)
  assert.deepEqual(w.upkeep.history().pages.map(row => [row.pageId, row.reason]), [['page-auto', 'source_missing']])
  writeFileSync(w.file, text)
  await w.changed()
  assert.equal(w.node(a).status ?? null, null)
  assert.equal(JSON.stringify(page('page-auto')).includes('"archived"'), false)
  assert.equal(w.calls.length, 0)
})

test('a folder that cannot be reached says nothing about its files', async t => {
  const w = fileWorld(t)
  const a = w.fromFile('A상품 단가는 1,200원', 2, 'A상품은 1,200원')
  w.open()
  w.roots.clear()
  w.upkeep.sweepPending({ reason: 'startup' })
  await w.changed()
  if (w.liveTimers().length) await w.fire(w.liveTimers()[0].ms)
  w.roots.set('root-1', path.join(w.dir, 'unplugged'))
  w.now += DAY
  w.upkeep.sweepPending({ reason: 'startup' })
  await w.upkeep.flush()
  assert.equal(w.node(a).status, undefined)
  assert.equal(w.calls.length, 0)
})

test('an Agent\'s own page follows its file; the earlier text stays in its history', async t => {
  const w = fileWorld(t, { wiki: true, answers: [{ changes: [{ id: 'P1', op: 'rewrite', text: 'A상품은 1,500원이고 B상품은 900원이에요.', start_line: 2, end_line: 2, quote: 'A상품은 1,500원' }] }] })
  w.wiki.putPage({ agentId: 'p-jian', id: 'page-auto', title: '단가', summary: 'A상품 1,200원', body: 'A상품은 1,200원이고 B상품은 900원이에요.', sourceRef: 'file://root-1/docs/price.md' })
  w.open()
  writeFileSync(w.file, '# 단가표\nA상품은 1,500원\nB상품은 900원\n')
  await w.changed()
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 1)
  const pages = w.wiki.listFilePages()
  assert.equal(pages.length, 1)
  assert.equal(pages[0].body, 'A상품은 1,500원이고 B상품은 900원이에요.')
  assert.doesNotMatch(pages[0].summary, /1,200/)
  assert.equal(pages[0].personMade, false, 'a page the upkeep put right is still not a person\'s')
  await w.changed()
  if (w.liveTimers().length) await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 1, 'the same file is not asked about twice')
})

test('the queue file: a broken one is set aside, one from a newer version is left alone', async t => {
  const w = world(t, { answers: [{ changes: [] }] })
  w.note('대한물산 결제 조건은 30일이에요')
  mkdirSync(path.join(w.dir, 'settings'), { recursive: true, mode: 0o700 })
  writeFileSync(w.queueFile, '{"version":1,"items":[', { mode: 0o600 })
  w.open()
  await w.say('대한물산 결제 조건 45일로 바꿨어')
  assert.equal(w.calls.length, 1)
  assert.equal(readdirSync(path.join(w.dir, 'settings')).filter(name => name.includes('.corrupt-')).length, 1)
  await w.upkeep.close()
  const newer = '{"version":9,"items":[{"id":"x"}]}'
  writeFileSync(w.queueFile, newer, { mode: 0o600 })
  w.open()
  await w.say('대한물산 결제 조건 50일로 바꿨어')
  assert.equal(readFileSync(w.queueFile, 'utf8'), newer)
  assert.equal(w.calls.length, 1)
})

test('a store that cannot be opened stops nothing and throws nothing', async t => {
  const w = world(t)
  w.open({ store: () => { throw new Error('no store') } })
  await w.say('대한물산 결제 조건 45일로 바꿨어')
  w.upkeep.sweepPending({ reason: 'startup' })
  w.upkeep.onFilesChanged([{ rootId: 'root-1', relativePath: 'a.md', change: 'change' }])
  await w.upkeep.flush()
  assert.deepEqual(w.upkeep.history(), { changes: [], pages: [] })
  assert.deepEqual(w.upkeep.notices(), [])
  assert.equal(w.calls.length, 0)
})

test('a turn the person took back is not looked at any more: waiting, told of only later, after a restart, or being written now', async t => {
  const change = replace('대한물산 결제 조건은 45일이에요', '45일로 바꿨어')
  const w = world(t, { auto: true, answers: [change, change, change] })
  const old = w.note('대한물산 결제 조건은 30일이에요')
  w.open()
  await w.say('대한물산 결제 조건 45일로 바꿨어', { runId: 'r-back' })
  assert.equal(w.queue().items.length, 1)
  w.upkeep.leaveTurn({ conversationId: 'c-new', runId: 'r-back' })
  assert.deepEqual(w.queue().items, [], 'off the list at once')
  // The message that takes it back is known by its request before its own turn has an id.
  w.upkeep.leaveTurn({ conversationId: 'c-new', requestId: 'q-r-undo' })
  await w.say('대한물산 결제 조건 45일로 바꿨어, 그거 취소해 줘', { runId: 'r-undo' })
  assert.deepEqual(w.queue().items, [])
  await w.upkeep.close()
  w.open()
  await w.say('대한물산 결제 조건 45일로 바꿨어', { runId: 'r-back' })
  await w.say('대한물산 결제 조건 45일로 바꿨어, 그거 취소해 줘', { runId: 'r-undo' })
  if (w.liveTimers().length) await w.fire(w.liveTimers()[0].ms)
  await w.fire(300_000)
  assert.equal(w.calls.length, 0)
  assert.equal(w.node(old).supersededBy, undefined)
  // Another turn of the same conversation is not touched by it.
  let answer = null
  w.answers.unshift(call => new Promise(resolve => { answer = resolve; call.signal.addEventListener('abort', () => resolve({ status: 'failed' })) }))
  await w.say('대한물산 결제 조건 45일로 바꿨어', { runId: 'r-now' })
  w.now += 120_000
  for (const timer of w.liveTimers()) { timer.on = false; timer.fn() }
  for (let i = 0; i < 20 && !answer; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(w.calls.length, 1)
  w.upkeep.leaveTurn({ conversationId: 'c-new', runId: 'r-now' })
  answer({ status: 'ok', text: JSON.stringify(change) })
  await w.upkeep.flush()
  assert.equal(w.node(old).supersededBy, undefined, 'stopped while it was being written')
  assert.deepEqual(w.queue().items, [])
  for (const bad of [undefined, {}, { runId: 'x' }, { conversationId: 'c-new' }]) assert.doesNotThrow(() => w.upkeep.leaveTurn(bad))
  w.upkeep.forgetConversation({ clientThreadId: 'ui-c-new', conversationIds: ['c-new'] })
  assert.equal(readFileSync(w.queueFile, 'utf8').includes('c-new'), false, 'a deleted conversation leaves no mark behind, also with nothing waiting')
})

test('the list is there after a restart also when the folder is reached over the system\'s own link (/tmp on a Mac)', t => {
  const linked = ['/tmp', '/var/tmp'].find(dir => { try { return realpathSync.native(dir) !== dir } catch { return false } })
  if (!linked) return t.skip('this computer has no such link')
  const dataDir = mkdtempSync(path.join(linked, 'egdesk-upkeep-link-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const item = { id: 'i1', jobKey: 'turn:c:r', kind: 'turn', status: 'pending', payload: {}, attempts: 0, maxAttempts: 3 }
  assert.equal(openUpkeepQueue({ dataDir }).add(item), true)
  const again = openUpkeepQueue({ dataDir })
  assert.equal(again.usable, true)
  assert.equal(again.state.items.length, 1)
  writeFileSync(path.join(dataDir, 'settings', UPKEEP_QUEUE_FILE), '{"version":1,"items":[', { mode: 0o600 })
  assert.equal(openUpkeepQueue({ dataDir }).state.items.length, 0)
  assert.equal(readdirSync(path.join(dataDir, 'settings')).filter(name => name.includes('.corrupt-')).length, 1, 'a broken one is set aside there too')
})

test('a file that changed while it was being looked at is looked at once more, and not a third time', async t => {
  const w = fileWorld(t)
  w.fromFile('A상품 단가는 1,200원', 2, 'A상품은 1,200원')
  w.open()
  writeFileSync(w.file, '# 단가표\nA상품은 1,500원\nB상품은 900원\n')
  w.answers.push(async () => { w.upkeep.onFilesChanged([{ rootId: 'root-1', relativePath: 'docs/price.md', change: 'change' }]); for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); return { changes: [] } })
  await w.changed()
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 1)
  assert.equal(w.queue().items.length, 1, 'once more')
  assert.equal('again' in w.queue().items[0].payload, false)
  writeFileSync(w.file, '# 단가표\nA상품은 1,700원\nB상품은 900원\n')
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 2)
  assert.deepEqual(w.queue().items, [])
  assert.deepEqual(w.liveTimers(), [], 'nothing changed since: nothing waits')
})

test('a file given up on is waiting again when it is seen to be gone, also after a restart', async t => {
  const w = fileWorld(t, { answers: ['x', 'x', 'x'] })
  w.fromFile('A상품 단가는 1,200원', 2, 'A상품은 1,200원')
  w.open()
  writeFileSync(w.file, '# 단가표\nA상품은 1,500원\nB상품은 900원\n')
  await w.changed()
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.queue().items[0].status, 'failed_permanent')
  rmSync(w.file)
  w.now += 3_600_000
  let before = null
  const save = fs.renameSync
  w.upkeep.sweepPending({ reason: 'conversation_open' })
  // The list on disk is right the moment the sweep is over, not only once the job behind it was worked on.
  fs.renameSync = (...args) => { save(...args); before ??= w.queue().items[0] }
  syncBuiltinESMExports()
  try { await w.upkeep.flush() } finally { fs.renameSync = save; syncBuiltinESMExports() }
  assert.equal(before.status, 'pending')
  assert.equal('missingSince' in before.payload, false)
})

test('closing waits a moment for the engine to clean up after itself, and not for one that never does', async t => {
  const w = world(t, { auto: false })
  w.note('대한물산 결제 조건은 30일이에요')
  let cleaned = false
  const engine = ({ signal }) => { w.calls.push(1); return new Promise((_, reject) => signal.addEventListener('abort', () => setTimeout(() => { cleaned = true; reject(new Error('stopped')) }, 60))) }
  w.open({ engine })
  const said = w.say('대한물산 결제 조건 45일로 바꿨어')
  for (let i = 0; i < 50 && !w.calls.length; i++) await new Promise(resolve => setImmediate(resolve))
  await w.upkeep.close()
  assert.equal(cleaned, true)
  await said
  const stuck = w.open({ engine: () => { w.calls.push(2); return new Promise(() => {}) }, closeWaitMs: 40 })
  stuck.sweepPending({ reason: 'startup' })
  for (let i = 0; i < 50 && w.calls.length < 2; i++) await new Promise(resolve => setImmediate(resolve))
  const from = performance.now()
  await stuck.close()
  assert.ok(performance.now() - from < 1000)
  assert.equal(w.queue().items.length, 1, 'what was not done is still on the list')
})

test('a confirmed memory the file no longer agrees with is marked as such, also when the new value is there already', async t => {
  const change = (id, value) => ({ id, op: 'replace', value, start_line: 2, end_line: 2, quote: '의자는 1,000원' })
  for (const order of [['F2', 'F1'], ['F1', 'F2']]) {
    const w = fileWorld(t)
    writeFileSync(w.file, '# 단가표\n의자는 900원\n책상은 950원\n')
    const sure = w.fromFile('의자 단가는 900원', 2, '의자는 900원', { provenance: { auto: false, confirmedByPerson: true } })
    const auto = w.fromFile('의자 단가는 950원', 3, '책상은 950원')
    w.answers.push({ changes: order.map(id => change(id, '의자 단가는 1,000원')) })
    w.open()
    writeFileSync(w.file, '# 단가표\n의자는 1,000원\n')
    await w.changed()
    await w.fire(w.liveTimers()[0].ms)
    assert.equal(w.calls.length, 1)
    const now = w.facts().filter(node => node.value === '의자 단가는 1,000원')
    assert.equal(now.length, 1, order.join())
    assert.equal(w.node(sure).supersededBy, undefined)
    assert.ok(w.node(auto).supersededBy || w.node(auto).status === 'shelved')
    const marks = w.edges('contradicts').filter(edge => [edge.source, edge.target].includes(sure))
    assert.deepEqual(marks.map(edge => [edge.source, edge.target]), [[now[0].id, sure]], order.join())
    // Known now: the same file again asks nobody.
    writeFileSync(w.file, '# 단가표\n의자는 1,000원\n새 줄\n')
    await w.changed()
    await w.fire(w.liveTimers()[0].ms)
    assert.equal(w.calls.length, 1)
    if (order[0] === 'F2') { const row = w.store.changeLog().at(-1); assert.equal(row.provenance.source, 'memory-upkeep'); w.store.revertChange(row.changeId); assert.equal(w.edges('contradicts').length, 0, 'it can be taken back') }
  }
})

test('a file that is held by another program is looked at again a little later, a few times', async t => {
  const w = fileWorld(t, { answers: [{ changes: [{ id: 'F1', op: 'replace', value: 'A상품 단가는 1,500원', start_line: 2, end_line: 2, quote: 'A상품은 1,500원' }] }] })
  const a = w.fromFile('A상품 단가는 1,200원', 2, 'A상품은 1,200원')
  w.open()
  writeFileSync(w.file, '# 단가표\nA상품은 1,500원\nB상품은 900원\n')
  const open = fs.openSync
  const held = async run => { fs.openSync = (file, ...rest) => { if (String(file).endsWith('price.md')) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return open(file, ...rest) }; syncBuiltinESMExports(); try { await run() } finally { fs.openSync = open; syncBuiltinESMExports() } }
  await w.changed()
  await held(() => w.fire(w.liveTimers()[0].ms))
  assert.equal(w.calls.length, 0)
  assert.equal(w.queue().items.length, 1, 'still on the list')
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.node(w.node(a).supersededBy).value, 'A상품 단가는 1,500원')
  writeFileSync(w.file, '# 단가표\nA상품은 1,800원\nB상품은 900원\n')
  await w.changed()
  await held(async () => { for (let i = 0; i < 12 && w.liveTimers().length; i++) await w.fire(w.liveTimers()[0].ms) })
  assert.deepEqual(w.queue().items, [], 'not for ever')
  assert.deepEqual(w.notices, [])
})

test('while the engine was asked the file was saved again, or may not be read any more: nothing is written from what it said before', async t => {
  const gone = { changes: [{ id: 'F1', op: 'gone' }] }
  const w = fileWorld(t, { wiki: true })
  const a = w.fromFile('A상품 단가는 1,200원', 2, 'A상품은 1,200원')
  w.open()
  writeFileSync(w.file, '# 단가표\n아직 적는 중\n')
  w.answers.push(async () => { writeFileSync(w.file, '# 단가표\nA상품은 1,500원\n'); return gone })
  w.answers.push({ changes: [{ id: 'F1', op: 'replace', value: 'A상품 단가는 1,500원', start_line: 2, end_line: 2, quote: 'A상품은 1,500원' }] })
  await w.changed()
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 1)
  assert.equal(w.node(a).status, undefined, 'the file it spoke of is not the one that is there')
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 2)
  const next = w.node(w.node(a).supersededBy)
  const row = w.store.changeLog().at(-1)
  assert.equal(row.provenance.fileSha256, next.fileEvidence.fileSha256)
  writeFileSync(w.file, '# 단가표\n없어진 상품\n')
  w.answers.push(async () => { w.wiki.revokeSourceAcl({ sourcePattern: 'file://root-1/docs/price.md' }); return gone })
  await w.changed()
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 3)
  assert.equal(w.node(next.id).status, undefined, 'the right to read it was taken back meanwhile')
})

test('a long file is shown around everything that is asked about, on whole lines; "gone" is only taken when all of it was shown', async t => {
  const w = fileWorld(t, { wiki: true, answers: [{ changes: [{ id: 'F1', op: 'gone' }] }] })
  const filler = n => Array.from({ length: n }, (_, i) => `채움 ${i} ${'가'.repeat(20)}`)
  const write = price => writeFileSync(w.file, ['# 단가표', `A상품은 ${price}원`, `긴줄${'\u{1F600}'.repeat(9000)}`, ...filler(699), '창고는 부산항 둘째 건물에 있다', ...filler(700)].join('\n'))
  write('1,200')
  const a = w.fromFile('A상품 단가는 1,200원', 2, 'A상품은 1,200원')
  w.wiki.putPage({ agentId: 'p-jian', id: 'page-auto', title: '창고', body: '물건을 두는 곳\n창고는 부산항 둘째 건물에 있다', sourceRef: 'file://root-1/docs/price.md' })
  w.open()
  write('1,500')
  await w.changed()
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 1)
  const { prompt } = w.calls[0]
  assert.match(prompt, /^2\| A상품은 1,500원$/m)
  assert.match(prompt, /^703\| 창고는 부산항 둘째 건물에 있다$/m)
  assert.match(prompt, /^3\| 긴줄\u{1F600}+ \[\.\.\.\]$/mu)
  assert.equal(prompt.isWellFormed(), true)
  assert.ok(prompt.length < 40_000)
  assert.doesNotMatch(prompt, /"op":"gone"/)
  assert.equal(w.node(a).status, undefined)
  assert.deepEqual(w.notices, [])
})

test('a rule taken from a file stays a rule when its own row has left the change log', async t => {
  const w = fileWorld(t)
  const rule = w.fromFile('A상품 단가는 언제나 1,200원으로 말해요', 2, 'A상품은 1,200원', { provenance: { judged: { kind: 'guide' } } })
  const readGraph = () => { const graph = w.store.readGraph(); return { ...graph, membrainLog: [] } }
  w.open({ store: () => ({ readGraph, applyFactNote: note => w.store.applyFactNote(note), shelveFacts: items => w.store.shelveFacts(items) }) })
  writeFileSync(w.file, '# 단가표\nA상품은 1,500원\nB상품은 900원\n')
  await w.changed()
  await w.fire(w.liveTimers()[0].ms)
  assert.equal(w.calls.length, 0)
  assert.equal(w.edges('contradicts').length, 0)
  assert.equal(w.node(rule).supersededBy, undefined)
})
