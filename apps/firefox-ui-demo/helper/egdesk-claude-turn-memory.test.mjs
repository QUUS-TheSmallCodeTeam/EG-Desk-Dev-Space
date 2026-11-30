// L86 (round k): the turn-before decision features that trust "what the model already holds" (pruneHeld, previousReply) follow a live session whose
// compaction is reported, not the engine name. Real: Claude adapter, translator, permission broker, runtime, chat store. Fake: Claude's transport.
import test from 'node:test'
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { contextDeliveryKey } from './egdesk-context-setup.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const tick = () => new Promise(resolve => setImmediate(resolve))
const clone = value => JSON.parse(JSON.stringify(value))
const doc = (id, text) => ({ id, kind: 'timeline', title: `title ${id}`, summary: `summary ${id}`, timeSlice: 'past', status: 'done', loadText: () => text })

function rig(t, { flags = { pruneHeld: true, previousReply: true }, codexToo = false } = {}) {
  const dataDir = createPrivateQaTempDirectory('egdesk-l86-')
  const store = openChatStore({ dataDir, ownerScope: 'local-desktop-test' })
  const transports = [], timers = [], asked = []
  let count = 0
  const claude = createClaudeEngineAdapter({
    snapshot: () => ({ installed: true, version: '2.1.300', versionStatus: 'untested', auth: { status: 'signedIn', method: 'claudeai', account: 'a@example.com', label: 'Claude Max' } }),
    env: {}, defaultCwd: '/work/l86', residentLimit: 2, resolveExecutable: () => '/fake/claude',
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer },
    clearTimer: timer => { timer.cleared = true },
    createTransport: options => {
      const transport = { options, sent: [], closed: false,
        async start() {}, sendUserMessage(content) { this.sent.push(clone(content)) }, respondControl() { return true }, info: () => ({ init: { billsApiKey: false } }), async interrupt() {},
        async close() { if (!this.closed) { this.closed = true; options.onExit() } }, message(message) { options.onMessage(message) } }
      transports.push(transport); return transport },
  })
  const codex = createCodexEngineAdapter({ request: async method => {
    if (method === 'thread/start') return { thread: { id: `codex-${++count}` }, cwd: '/work/codex' }
    if (method === 'turn/start') return { turn: { id: `codex-turn-${++count}`, status: 'inProgress', items: [] } }
    throw new Error(`Unexpected Codex call: ${method}`) }, respond: () => true })
  const chat = new CodexChatRuntime({ engines: [codex, claude], store, requireStore: true, getOwnerKey: () => null, emit: () => {}, verifyFile: async () => null })
  const unsubscribe = claude.subscribe({ notification: (_, message) => chat.handleNotification(message), serverRequest: () => {}, connection: (id, state) => chat.setConnection(id, state.ready, state) })
  claude.syncStatus()
  const drain = async () => { await chat.queue; await tick(); await chat.queue }
  t.after(async () => { unsubscribe(); await claude.dispose(); await drain(); store.close(); await rm(dataDir, { recursive: true, force: true }) })
  const client = { async decide(request) {
    asked.push(request.questions.map(q => q.name))
    const answers = {}
    for (const q of request.questions) answers[q.name] = q.type === 'predicate' ? { type: 'predicate', probability: 0.99 } : { type: 'choice', choice: q.choices[0].value, confidence: 0.99, probabilities: [{ value: q.choices[0].value, probability: 0.99 }] }
    return { answers, model: 'syn', usage: { input_tokens: 1 }, latencyMs: 1 } } }
  const candidates = [doc('ontology:a', 'body a')]
  chat.decisionContext = { mode: () => 'on', configured: () => true, settingsGeneration: () => 0, budgetMs: 5000, client, collect: async () => candidates.slice(), turnMemory: { ...flags } }
  const h = { chat, claude, transports, timers, asked, drain, candidates, store }
  h.send = async (extra = {}) => { const r = await chat.send({ message: 'Test message', engineId: 'claude', clientThreadId: 'ui-claude', requestId: `req-${++count}`, ...(h.cid ? { conversationId: h.cid } : {}), ...extra }); h.cid ||= r.conversationId; return r }
  h.finish = async (transport, text = '답입니다') => {
    const sessionId = transport.options.sessionId || transport.options.resume
    transport.message({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId, result: text })
    await drain()
  }
  // a whole Claude turn: send, one assistant text, result
  h.turn = async (extra = {}, text = '답입니다') => {
    const run = await h.send(extra)
    const transport = transports.at(-1), sessionId = transport.options.sessionId || transport.options.resume
    transport.message({ type: 'assistant', session_id: sessionId, message: { id: `m-${count}`, role: 'assistant', content: [{ type: 'text', text }] } })
    await h.finish(transport, text)
    return run
  }
  h.context = (cid, engineId = 'claude') => ({ engine: { id: engineId }, conversationId: cid, clientThreadId: 'ui-claude', requestId: 'ctx-1' })
  h.prepare = async cid => { const out = await chat.prepareDecisionContext({ message: '질문' }, h.context(cid)); if (process.env.DBG) console.log(JSON.stringify(out?.result)); return out }
  return h
}
// how many candidates the decision model was asked about (0: every one was held and pruned, the selection was skipped)
const askedOf = out => (out?.result?.status === 'skipped' ? 0 : out?.result?.receipt?.candidates ?? -1)
const keyOf = async c => contextDeliveryKey(c)

test('the compaction event of the Claude CLI is translated to the Codex notification and clears the receipts', async t => {
  const h = rig(t)
  const run = await h.turn()
  const cid = run.conversationId
  assert.equal(h.chat.turnPosition(h.context(cid)).reason, 'live_thread', 'this process opened the session and no compaction came since')
  h.chat.contextDelivered.set(cid, new Map([['ontology:a', 'k']])); h.chat.turnMemoryDelivered.set(cid, { usable: true, pages: { x: {} }, threadKey: cid })
  const seen = []
  const original = h.chat.markContextCompacted.bind(h.chat)
  h.chat.markContextCompacted = id => { seen.push(id); return original(id) }
  const transport = h.transports.at(-1)
  // a turn is not active here; the event of the next turn is what carries it, so start one
  await h.send()
  const second = h.transports.at(-1)
  assert.equal(second, transport, 'the same resident process answers')
  second.message({ type: 'system', subtype: 'compact_boundary', session_id: cid, compact_metadata: { trigger: 'auto', pre_tokens: 9000 } })
  await h.drain()
  assert.deepEqual(seen, [cid])
  assert.equal(h.chat.contextDelivered.has(cid), false)
  assert.equal(h.chat.turnMemoryDelivered.has(cid), false)
  assert.deepEqual(h.chat.turnPosition(h.context(cid)), { kind: 'first', reason: 'context_compacted' })
  // the manual /compact variant and a subagent's own boundary: only the main conversation's counts
  second.message({ type: 'system', subtype: 'compact_boundary', session_id: cid, parent_tool_use_id: 'toolu-x', compact_metadata: { trigger: 'manual' } })
  await h.drain()
  assert.deepEqual(seen, [cid], 'a subagent boundary is not this conversation compacting')
})

test('pruneHeld works on a live Claude thread, and a compaction event ends it', async t => {
  const h = rig(t)
  const run = await h.turn(), cid = run.conversationId
  h.chat.contextDelivered.set(cid, new Map([['ontology:a', await keyOf(h.candidates[0])]]))
  assert.equal(askedOf(await h.prepare(cid)), 0, 'the held record is not asked about again')
  // the same receipts on a Codex-shaped context still work (path unchanged)
  await h.send(); const transport = h.transports.at(-1)
  transport.message({ type: 'system', subtype: 'compact_boundary', session_id: cid, compact_metadata: { trigger: 'auto', pre_tokens: 1 } })
  await h.drain()
  h.chat.contextDelivered.set(cid, new Map([['ontology:a', await keyOf(h.candidates[0])]])) // even if something wrote them back, the position is not live
  assert.equal(askedOf(await h.prepare(cid)), 1)
})

test('previousReply is sent for a live Claude thread, and not after a compaction', async t => {
  const h = rig(t)
  const run = await h.turn({}, '직전 답변 본문입니다'), cid = run.conversationId
  const ctx = { ...h.context(cid), clientThreadId: 'ui-claude' }
  assert.match(h.chat.previousReplyFor(ctx) ?? '', /직전 답변 본문입니다/)
  h.chat.markContextCompacted(cid)
  assert.equal(h.chat.previousReplyFor(ctx), null)
})

test('a Claude process that idled out (5 min) and is resumed is not live; the next turn makes it live again', async t => {
  const h = rig(t)
  const run = await h.turn({}, '직전 답변'), cid = run.conversationId
  const ctx = h.context(cid)
  h.chat.contextDelivered.set(cid, new Map([['ontology:a', await keyOf(h.candidates[0])]]))
  const idle = h.timers.find(timer => timer.ms === 300_000 && !timer.cleared)
  assert.ok(idle, 'the adapter armed its idle timer')
  idle.fn(); await h.drain(); await tick(); await h.drain()
  assert.equal(h.transports.at(-1).closed, true)
  assert.equal(h.chat.contextDelivered.has(cid), false, 'receipts are gone with the process')
  assert.equal(h.chat.turnPosition(ctx).reason, 'resumed_thread_with_history')
  assert.equal(h.chat.previousReplyFor(ctx), null)
  h.chat.contextDelivered.set(cid, new Map([['ontology:a', await keyOf(h.candidates[0])]]))
  assert.equal(askedOf(await h.prepare(cid)), 1)
  // the resumed turn starts a new process with --resume; from then on the thread is followed again
  await h.send(); const resumed = h.transports.at(-1)
  assert.equal(resumed.options.resume, cid)
  assert.equal(h.chat.resumeGapThreads.has(cid), false, 'cleared when the resumed turn started')
  await h.finish(resumed)
  assert.equal(h.chat.turnPosition(ctx).reason, 'live_thread')
  assert.match(h.chat.previousReplyFor(ctx) ?? '', /./)
})

test('flags off: nothing is pruned and no previous reply goes, on a live Claude thread', async t => {
  const h = rig(t, { flags: {} })
  const run = await h.turn({}, '직전 답변'), cid = run.conversationId
  h.chat.contextDelivered.set(cid, new Map([['ontology:a', await keyOf(h.candidates[0])]]))
  assert.equal(askedOf(await h.prepare(cid)), 1)
  assert.equal(h.chat.previousReplyFor(h.context(cid)), null)
  assert.deepEqual(h.chat.decisionContext.turnMemory, {})
})

test('Codex and other engines: the gate is unchanged', async t => {
  const h = rig(t)
  assert.equal(h.chat.compactionReported({ engine: { id: 'codex' } }), true)
  assert.equal(h.chat.compactionReported({ engine: { id: 'claude' } }), true)
  assert.equal(h.chat.compactionReported({ engine: { id: 'other' } }), false)
  assert.equal(h.chat.compactionReported({}), false)
  assert.equal(h.chat.compactionReported(null), false)
})
