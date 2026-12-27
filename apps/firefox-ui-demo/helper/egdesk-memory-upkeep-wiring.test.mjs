import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { FORGETTER_NAMES, registerConversationForgetters } from './egdesk-conversation-forgetters.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'
import { memoryUpkeepOn } from './egdesk-memory-expiry.mjs'
import { createMemoryUpkeep, followConnectedFolders } from './egdesk-memory-upkeep.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'

// Memory upkeep, part 3 (flag EGDESK_MEMORY_UPKEEP): where it is connected. The real chat runtime and chat store with a fake engine; no window, no model.
function runtimeOn(t, { neutral = true, owner = () => 'codex:upkeep-test' } = {}) {
  const base = fs.realpathSync(createPrivateQaTempDirectory('egdesk-upkeep-wiring-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const real = path.join(base, 'project'), empty = path.join(base, 'engine-folder'); fs.mkdirSync(real); fs.mkdirSync(empty)
  const calls = []
  let chat = null, threads = 0, turns = 0
  const request = async (method, params) => {
    calls.push([method, structuredClone(params)])
    if (method === 'thread/start') return { thread: { id: `thr-${++threads}`, ephemeral: params.ephemeral === true, path: null }, cwd: params.cwd, model: params.model ?? 'engine-default-model' }
    if (method === 'thread/fork') return { thread: { id: `fork-${++threads}` } }
    if (method === 'turn/start') {
      const id = `turn-${++turns}`, threadId = params.threadId
      if (threadId !== 'thr-1') setImmediate(async () => {
        await chat.handleNotification({ method: 'item/completed', params: { threadId, turnId: id, item: { type: 'agentMessage', phase: 'final_answer', text: `written on ${threadId}` } } })
        await chat.handleNotification({ method: 'turn/completed', params: { threadId, turn: { id, status: 'completed', items: [] } } })
      })
      return { turn: { id, status: 'inProgress', items: [] } }
    }
    if (method === 'mcpServerStatus/list') return { data: [{ name: 'my-notes', tools: { a: {} }, resources: [], resourceTemplates: [] }], nextCursor: null }
    if (method === 'config/read') return { config: {}, layers: [{ name: { type: 'user' }, config: { mcp_servers: { 'my-notes': { command: 'x' } } } }] }
    return {}
  }
  const store = openChatStore({ dataDir: path.join(base, 'chat'), ownerScope: 'upkeep' })
  t.after(() => { try { store.close() } catch { /* closed */ } })
  const make = () => {
    chat = new CodexChatRuntime({ request, respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null, store, requireStore: true, getOwnerKey: owner, decisionContext: { mode: () => 'off', configured: () => false, client: null },
      ...(neutral ? { ownTools: { mode: () => 'on', neutralFolder: () => empty, profile: () => ({ model: 'egdesk-model', effort: 'low' }) } } : {}) })
    chat.membrainTempRoot = base
    chat.setConnection(true)
    return chat
  }
  make()
  const send = async (body = {}) => chat.runFor(await chat.send({ message: '대한물산 결제 조건은 이제 45일이야', clientThreadId: 'ui', requestId: 'r1', cwd: real, ...body }))
  const end = async (run, status = 'completed') => chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status, items: [], ...(status === 'failed' ? { error: { message: 'x' } } : {}) } } })
  return { base, real, empty, calls, store, send, end, get chat() { return chat }, restart: make, of: method => calls.filter(([name]) => name === method).map(([, params]) => params) }
}
const recorder = () => { const seen = []; return { seen, onTurnCompleted: turn => { seen.push(['turn', turn]); return true }, sweepPending: why => seen.push(['sweep', why]) } }

test('a turn that finishes is handed over by the bridge itself: ids, account and the person\'s own words', async t => {
  const w = runtimeOn(t), upkeep = recorder()
  w.chat.memoryUpkeep = upkeep
  const run = await w.send()
  assert.deepEqual(upkeep.seen, [])
  await w.end(run)
  assert.equal(run.status, 'completed')
  assert.equal(upkeep.seen.length, 1)
  const [, turn] = upkeep.seen[0]
  assert.equal(turn.engineId, 'codex')
  assert.equal(turn.text, '대한물산 결제 조건은 이제 45일이야')
  assert.deepEqual([turn.conversationId, turn.runId, turn.answerId, turn.clientThreadId, turn.requestId, turn.agentProfileId], [run.conversationId, run.runId, run.answerId, 'ui', 'r1', null])
  assert.equal(typeof turn.ownerHash, 'string')
})

test('not handed over: a failed turn, one without saved history, a check\'s own run, an Antigravity turn; and a fault in the upkeep never reaches the answer', async t => {
  for (const [name, change] of [['failed', null], ['stateless', run => { run.stateless = true }], ['qa', run => { run.executionPolicy = { mode: 'readOnlyQa' } }], ['fixture', run => { run.executionPolicy = { mode: 'fixtureBrowserQa' } }]]) {
    const w = runtimeOn(t), upkeep = recorder()
    w.chat.memoryUpkeep = upkeep
    const run = await w.send()
    change?.(run)
    await w.end(run, name === 'failed' ? 'failed' : 'completed')
    assert.deepEqual(upkeep.seen.filter(([kind]) => kind === 'turn'), [], name)
  }
  const w = runtimeOn(t), run = await w.send()
  const real = w.chat.runEngine.bind(w.chat)
  w.chat.runEngine = () => 'antigravity'
  assert.equal(w.chat.upkeepTurn(run), null)
  w.chat.runEngine = real
  w.chat.memoryUpkeep = { onTurnCompleted() { throw new Error('broken') }, sweepPending() { throw new Error('broken') } }
  await w.end(run)
  assert.equal(run.status, 'completed')
  assert.ok(w.chat.getLocalHistory({ clientThreadId: 'ui' }))
})

test('a turn the DREAM reads is not read twice; a turn it leaves alone is', async t => {
  const w = runtimeOn(t), upkeep = recorder(), dreamt = []
  const run = await w.send()
  w.chat.memoryUpkeep = upkeep
  w.chat.dream = { enqueue: (id, turn) => dreamt.push(turn.id) }
  await w.end(run)
  assert.deepEqual([dreamt, upkeep.seen], [[run.runId], []])
  const real = w.chat.dreamEligible
  w.chat.dreamEligible = () => false
  assert.equal(w.chat.upkeepTurn(run).runId, run.runId)
  w.chat.dreamEligible = real
  w.chat.dream = null
  assert.equal(w.chat.upkeepTurn(run).runId, run.runId)
})

test('a connected folder is known while it is connected, and what connects and lets go of it answers as before', () => {
  const calls = [], workflow = { name: 'w', watchRoot(root) { calls.push([this.name, 'watch', root.rootId]); return root.rootId === 'r-1' }, releaseRoot(root) { calls.push([this.name, 'release', root.rootId]); return 'released' } }
  const folder = followConnectedFolders(workflow)
  assert.equal(folder('r-1'), null)
  assert.equal(workflow.watchRoot({ rootId: 'r-1', absolutePath: '/a' }), true)
  assert.equal(workflow.watchRoot({ rootId: 'r-2', absolutePath: '/b' }), false)
  assert.deepEqual([folder('r-1'), folder('r-2')], ['/a', '/b'])
  assert.equal(workflow.releaseRoot({ rootId: 'r-1' }), 'released')
  assert.deepEqual([folder('r-1'), folder('r-2'), folder(undefined)], [null, '/b', null])
  assert.deepEqual(calls, [['w', 'watch', 'r-1'], ['w', 'watch', 'r-2'], ['w', 'release', 'r-1']])
})

test('opening a conversation and a summary wake it; reading on in one does not', async t => {
  const w = runtimeOn(t), upkeep = recorder(), run = await w.send()
  w.chat.memoryUpkeep = upkeep
  w.chat.getLocalHistory({ clientThreadId: 'ui' })
  w.chat.getLocalHistory({ clientThreadId: 'ui', afterSeq: 1 })
  w.chat.markContextCompacted(run.conversationId)
  assert.deepEqual(upkeep.seen, [['sweep', { reason: 'conversation_open', conversationId: null }], ['sweep', { reason: 'compacted', conversationId: run.conversationId }]])
})

test('the words of a turn are read again from the saved conversation after a restart; not from a deleted or a one-time one', async t => {
  const w = runtimeOn(t), run = await w.send(), ids = { conversationId: run.conversationId, runId: run.runId, answerId: run.answerId, clientThreadId: 'ui', requestId: 'r1' }
  assert.equal(w.chat.upkeepWords(ids), '대한물산 결제 조건은 이제 45일이야')
  await w.end(run)
  w.restart()
  assert.equal(w.chat.runFor(ids), null)
  assert.equal(w.chat.upkeepWords(ids), '대한물산 결제 조건은 이제 45일이야')
  assert.equal(w.chat.upkeepWords({ ...ids, requestId: 'another' }), null)
  w.chat.oneTimeConversation = () => true
  assert.equal(w.chat.upkeepWords(ids), null)
  w.restart()
  await w.chat.forgetConversation({ clientThreadId: 'ui' })
  assert.equal(w.chat.upkeepWords(ids), null)
})

test('writing without a live turn: a fresh one-time thread with no tools in the empty folder, on Codex when no engine is named', async t => {
  const w = runtimeOn(t)
  await w.send() // the person's own conversation, thr-1
  assert.deepEqual(await w.chat.upkeepText({ prompt: 'ONLY JSON' }), { status: 'ok', text: 'written on thr-2' })
  const start = w.of('thread/start').at(-1), turn = w.of('turn/start').at(-1)
  assert.equal(w.of('thread/fork').length, 0)
  assert.equal(start.ephemeral, true); assert.equal(start.sandbox, 'read-only'); assert.equal(start.approvalPolicy, 'never'); assert.equal(start.dynamicTools, undefined); assert.equal(start.cwd, w.empty)
  assert.equal(start.config.features.shell_tool, false); assert.equal(start.config.web_search, 'disabled'); assert.deepEqual(start.config.mcp_servers, { 'my-notes': { enabled: false } })
  assert.equal(turn.input[0].text, 'ONLY JSON')
  assert.equal(w.chat.runs.size, 1, 'no run, no message, nothing in the list of conversations')
  assert.equal(w.store.listConversations().threads.length, 1)
})

test('without an engine folder of its own it makes an empty one and takes it away again', async t => {
  const w = runtimeOn(t, { neutral: false })
  await w.send()
  assert.equal((await w.chat.upkeepText({ prompt: 'ONLY JSON' })).status, 'ok')
  const { cwd } = w.of('thread/start').at(-1)
  assert.match(path.basename(cwd), /^egdesk-upkeep-/)
  assert.equal(fs.existsSync(cwd), false)
})

test('never on Antigravity, not while the engine is away or signed out, and not on another account than the words were said on', async t => {
  let owner = 'codex:upkeep-test'
  const w = runtimeOn(t, { owner: () => owner })
  assert.deepEqual(await w.chat.upkeepText({ engineId: 'antigravity', prompt: 'x' }), { status: 'blocked', reason: 'antigravity_terms_blocked' })
  const run = await w.send(), { ownerHash } = w.chat.upkeepTurn(run), before = w.of('turn/start').length
  owner = 'codex:someone-else'
  assert.deepEqual(await w.chat.upkeepText({ engineId: 'codex', ownerHash, prompt: 'x' }), { status: 'blocked', reason: 'account_changed' })
  owner = null
  assert.deepEqual(await w.chat.upkeepText({ engineId: 'codex', ownerHash, prompt: 'x' }), { status: 'not_ready', reason: 'engine_not_ready' })
  owner = 'codex:upkeep-test'
  w.chat.setConnection(false)
  assert.deepEqual(await w.chat.upkeepText({ engineId: 'codex', prompt: 'x' }), { status: 'not_ready', reason: 'engine_not_ready' })
  assert.deepEqual(await w.chat.upkeepText({ prompt: 'x' }), { status: 'not_ready', reason: 'engine_not_ready' })
  assert.deepEqual(await w.chat.upkeepText({ engineId: 'claude', prompt: 'x' }), { status: 'not_ready', reason: 'engine_not_ready' })
  assert.equal(w.of('turn/start').length, before)
})

test('with the turn still there it is written on that conversation\'s private way', async t => {
  const w = runtimeOn(t), run = await w.send(), asked = []
  w.chat.membrainText = async (...args) => { asked.push(args); return asked.length === 1 ? 'text' : null }
  const turn = { conversationId: run.conversationId, runId: run.runId, answerId: run.answerId }
  assert.deepEqual(await w.chat.upkeepText({ turn, engineId: 'codex', prompt: 'P' }), { status: 'ok', text: 'text' })
  assert.equal(asked[0][0], run); assert.equal(asked[0][1], 'P')
  assert.deepEqual(await w.chat.upkeepText({ turn, engineId: 'codex', prompt: 'P' }), { status: 'failed', reason: 'engine_failed' })
})

test('deleting a conversation reaches the list; the names every composition has stay as they were', async t => {
  const w = runtimeOn(t), run = await w.send(), seen = []
  registerConversationForgetters(w.chat, { memoryUpkeep: { forgetConversation: row => { seen.push(row); return 2 } } })
  await w.end(run)
  const out = await w.chat.forgetConversation({ clientThreadId: 'ui' })
  assert.equal(out.modules.memory_upkeep, 2)
  assert.equal(seen[0].clientThreadId, 'ui')
  assert.ok(seen[0].conversationIds.includes(run.conversationId))
  assert.equal(FORGETTER_NAMES.includes('memory_upkeep'), false)
})

const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
async function ask(method, route, { body = null, upkeep, token = binding.token } = {}) {
  const sent = []
  const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, url: route, headers: { host: '127.0.0.1:39218', 'content-type': 'application/json', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': token } })
  await handleOntologyHttp(req, new URL(`http://127.0.0.1:39218${route}`), { binding, store: null, send: (status, data) => sent.push([status, data]), ...(upkeep ? { upkeep } : {}) })
  assert.equal(sent.length, 1)
  return sent[0]
}
test('the routes: notices, history and bringing back; without the upkeep each of them is an unknown address', async () => {
  const notice = { id: 'n-1', text: 'x', reason: 'unquoted', conversationId: 'c', agentProfileId: null, createdAt: '2026-12-26T00:00:00.000Z' }, asked = []
  const upkeep = { notices: () => [notice], dismiss: id => id === 'n-1', history: () => ({ changes: [], pages: [] }), status: () => ({ pending: 0, failed: 1, running: false, usable: true }),
    restore: row => { asked.push(row); if (row.factId === 'gone') throw Object.assign(new Error('Unknown fact'), { code: 'ONTOLOGY_CHANGE_REFUSED', httpStatus: 404 }); return { status: 'restored' } } }
  assert.deepEqual(await ask('GET', '/ontology/upkeep/notices', { upkeep }), [200, { status: 'ok', notices: [notice] }])
  assert.deepEqual(await ask('GET', '/ontology/upkeep/history', { upkeep }), [200, { status: 'ok', changes: [], pages: [] }])
  assert.deepEqual(await ask('GET', '/ontology/upkeep/status', { upkeep }), [200, { status: 'ok', pending: 0, failed: 1, running: false, usable: true }])
  assert.deepEqual(await ask('POST', '/ontology/upkeep/notices/n-1/dismiss', { upkeep }), [200, { status: 'dismissed' }])
  assert.equal((await ask('POST', '/ontology/upkeep/notices/n-2/dismiss', { upkeep }))[0], 404)
  assert.deepEqual(await ask('POST', '/ontology/upkeep/restore', { upkeep, body: { factId: 'f-1', extra: 1 } }), [200, { status: 'restored' }])
  assert.deepEqual(asked, [{ factId: 'f-1' }])
  assert.equal((await ask('POST', '/ontology/upkeep/restore', { upkeep, body: { factId: 'gone' } }))[0], 404)
  assert.equal((await ask('POST', '/ontology/upkeep/restore', { upkeep, body: {} }))[0], 400)
  assert.equal((await ask('GET', '/ontology/upkeep/unknown', { upkeep }))[0], 404)
  assert.equal((await ask('GET', '/ontology/upkeep/notices', { upkeep, token: 'c'.repeat(64) }))[0], 403)
  for (const [method, route] of [['GET', '/ontology/upkeep/notices'], ['GET', '/ontology/upkeep/history'], ['GET', '/ontology/upkeep/status'], ['POST', '/ontology/upkeep/notices/n-1/dismiss'], ['POST', '/ontology/upkeep/restore']]) {
    assert.deepEqual(await ask(method, route), [404, { code: 'ONTOLOGY_ROUTE_NOT_FOUND', error: 'Unknown ontology endpoint' }], route)
  }
})

test('off is the default: only "on" turns it on, and the bridge makes, subscribes, follows and serves nothing without it', () => {
  for (const value of [undefined, '', 'off', '1', 'true', 'ON', 'on ']) assert.equal(memoryUpkeepOn({ EGDESK_MEMORY_UPKEEP: value }), false, String(value))
  assert.equal(memoryUpkeepOn({ EGDESK_MEMORY_UPKEEP: 'on' }), true)
  const bridge = fs.readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.equal(bridge.split('createMemoryUpkeep(').length, 2, 'made in one place')
  const made = bridge.indexOf('createMemoryUpkeep('), guard = bridge.lastIndexOf('if (memoryUpkeepOn()) {', made), end = bridge.indexOf('\n}\n', guard)
  assert.ok(guard > 0 && made < end)
  const inside = bridge.slice(guard, end)
  assert.match(inside, /chat\.memoryUpkeep = memoryUpkeep/)
  assert.match(inside, /registerConversationForgetters\(chat, \{ memoryUpkeep \}\)/)
  assert.match(inside, /topics: \['file\.changed'\]/)
  assert.match(inside, /await memoryUpkeep\.close\(\)/)
  assert.match(inside, /membrainOntology\?\.onTurnSettled\(turn => memoryUpkeep\.leaveTurn\(turn\)\)/)
  assert.match(bridge, /= memoryUpkeepOn\(\) \? followConnectedFolders\(workflow\) : null/)
  const outside = bridge.slice(0, guard) + bridge.slice(end)
  for (const line of outside.split('\n').filter(row => /\bmemoryUpkeep\b/.test(row))) assert.match(line, /^let memoryUpkeep = null$|^ {2}\.\.\.\(memoryUpkeepOn\(\) \? |^ {8}\.\.\.\(memoryUpkeepOn\(\) \? \{ memoryUpkeep: true \} : \{\}\),$/, line.slice(0, 120)) // the last: what the window is told (/v1/state)
})

test('off: the runtime reads, keeps and calls nothing of it', async t => {
  const w = runtimeOn(t), run = await w.send()
  let looked = 0
  w.chat.upkeepTurn = () => { looked++; return null }
  await w.end(run)
  w.chat.getLocalHistory({ clientThreadId: 'ui' })
  w.chat.markContextCompacted(run.conversationId)
  assert.equal(w.chat.memoryUpkeep ?? null, null)
  assert.equal(looked, 0)
  assert.equal(w.of('turn/start').length, 1)
})

// The automatic recording of a conversation (EGDESK_MEMBRAIN_AUTO) and the upkeep on one store, connected as the bridge connects them. The decisions, the engine and the clock of the upkeep are fakes.
const NEW_TERMS = '대한물산 결제 조건은 이제 45일이야', UNDO = '대한물산 결제 조건 45일 그거 취소해 줘', FIX = '아니, 대한물산 결제 조건은 60일이야', SECRET = '대한물산 결제 조건은 90일인데 기억하지 마', TALK = '대한물산 결제 조건 알려 줘'
function together(t, { write = () => new Promise(() => {}) } = {}) {
  const base = fs.realpathSync(createPrivateQaTempDirectory('egdesk-upkeep-settled-')), store = openOntologyStore({ dbPath: path.join(base, 'ontology.sqlite') })
  store.importGraph({ schemaVersion: 1, nodes: [{ id: 'daehan', label: '대한물산', type: 'concept_handle' }], edges: [], snapshots: [], occurrences: [], referenceEdges: [] })
  store.applyFactNote({ aboutConceptId: 'daehan', label: '결제 조건', text: '대한물산 결제 조건은 30일이에요', provenance: { confirmationId: 'old', auto: true, turn: { conversationId: 'c-old', runId: 'r-old', answerId: 'a-old' } } })
  const choice = value => ({ type: 'choice', choice: value, confidence: 0.96, probabilities: [{ value, probability: 0.96 }, { value: '__other', probability: 0.02 }] })
  const reads = { membrain_correction: { [UNDO]: 'cancel', [FIX]: 'correct' }, membrain_forbid_intent: { [SECRET]: 'do_not_record' }, membrain_fact_kind: { [NEW_TERMS]: 'fact' } }
  const otherwise = { membrain_correction: 'keep', membrain_forbid_intent: 'none', membrain_fact_kind: 'other', statement: 'neither', membrain_fact_target: '목록에 없음', membrain_fact_new_thing: 'real' }
  const decide = async ({ input, questions }) => {
    const words = String(input).split('Message:\n').at(-1).split('\n')[0]
    return { model: 'fake', usage: { inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 }, latencyMs: 1,
      answers: Object.fromEntries(questions.map(q => [q.name, q.type === 'predicate' ? { type: 'predicate', probability: 0.97 } : choice(reads[q.name]?.[words] ?? otherwise[q.name] ?? q.choices[0].value)])) }
  }
  const membrain = createMembrainOntology({ enabled: () => true, auto: () => true, factsEnabled: () => true, newThing: () => true, store: () => store, runsOf: () => [], client: { decide }, writeText: write })
  const asked = [], settled = [], timers = []
  let now = Date.now()
  const upkeep = createMemoryUpkeep({ dataDir: base, store: () => store, autoOn: () => true, now: () => now, readTurn: turn => said.get(turn.runId) ?? null, engine: async call => { asked.push(call.prompt); return { status: 'ok', text: '{"changes":[]}' } },
    setTimer: (fn, ms) => { const timer = { fn, ms, on: true }; timers.push(timer); return timer }, clearTimer: timer => { timer.on = false } })
  t.after(async () => { await upkeep.close(); store.close(); fs.rmSync(base, { recursive: true, force: true }) })
  membrain.onTurnSettled?.(turn => { settled.push(turn); upkeep.leaveTurn?.(turn) })
  const said = new Map(), turn = n => ({ conversationId: 'conv', runId: `run-${n}`, answerId: `ans-${n}` })
  const over = async (n, message) => { said.set(`run-${n}`, message); upkeep.onTurnCompleted({ engineId: 'codex', ...turn(n), clientThreadId: 'ui', requestId: `req-${n}`, agentProfileId: null, text: message }); await upkeep.flush() }
  return { store, membrain, settled, asked, over, turn,
    before: (n, message, extra = {}) => membrain.handlePreTurn({ message, turn: { conversationId: 'conv', runId: `local-${n}`, answerId: `ans-${n}` }, requestId: `req-${n}`, agent: null, ...extra }),
    after: (n, message) => membrain.propose({ message, turn: turn(n) }),
    async later() { now += 180_000; for (const timer of timers.filter(item => item.on)) { timer.on = false; timer.fn() } await upkeep.flush() } }
}

test('a memory taken back while it was still being written does not come back two minutes later, nor from the words that took it back', async t => {
  const w = together(t)
  await w.over(1, NEW_TERMS)
  assert.equal((await w.after(1, NEW_TERMS)).auto, true)
  assert.equal((await w.before(2, UNDO)).status, 'reverted')
  assert.equal((w.store.readGraph().membrainLog ?? []).some(row => row.provenance?.turn?.runId === 'run-1'), false, 'the change log says nothing about it')
  await w.over(2, UNDO); await w.after(2, UNDO)
  await w.later()
  assert.deepEqual(w.asked, [], 'neither message is read for the memory again')
  assert.deepEqual(w.settled.slice(0, 2), [w.turn(1), { conversationId: 'conv', requestId: 'req-2' }])
})

test('the same for one that was written already, and when it is taken back only after the answer', async t => {
  const w = together(t, { write: async () => '결제 조건' })
  const { jobId } = await w.after(1, NEW_TERMS)
  for (let i = 0; i < 200 && w.membrain.job(jobId).status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(w.membrain.job(jobId).status, 'done')
  await w.over(1, NEW_TERMS); await w.over(2, UNDO)
  assert.equal((await w.after(2, UNDO)).status, 'reverted')
  await w.later()
  assert.deepEqual(w.asked, [])
  assert.deepEqual(w.settled, [w.turn(1), { conversationId: 'conv', runId: 'run-2' }])
})

test('"do not remember this" holds for the upkeep too, also as the first message of a conversation', async t => {
  const w = together(t), bound = []
  await w.before(1, SECRET, { turn: { conversationId: '', runId: 'local-1', answerId: 'ans-1' }, onBound: tell => bound.push(tell) })
  assert.deepEqual(w.settled, [], 'the conversation has no id yet')
  for (const tell of bound) tell('conv')
  assert.deepEqual(w.settled, [{ conversationId: 'conv', requestId: 'req-1' }])
  await w.over(1, SECRET); await w.after(1, SECRET); await w.later()
  assert.deepEqual(w.asked, [])
})

test('an ordinary message and a corrected value stay with the upkeep: only what was corrected is left out', async t => {
  const w = together(t)
  await w.after(1, NEW_TERMS)
  await w.before(2, TALK)
  assert.deepEqual(w.settled, [])
  assert.equal((await w.before(3, FIX)).status, 'reverted')
  assert.deepEqual(w.settled, [w.turn(1)])
  await w.over(1, NEW_TERMS); await w.over(3, FIX); await w.later()
  assert.equal(w.asked.length, 1); assert.match(w.asked[0], /60일/)
})
