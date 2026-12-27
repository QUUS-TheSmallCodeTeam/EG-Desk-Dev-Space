import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime, CLAUDE_BOARD_PEER_NOTE } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'

// Round l (L111): flag EGDESK_CLAUDE_BOARD_PEERS. Claude Board members answer in mention order; a later member reads the earlier public answers. Fake adapter only.
const profiles = { runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` }, developerInstructions: `You are ${profileId}`, toolCeiling: null, model: null }) }
function harness({ failTurnOn = null } = {}) {
  const calls = [], events = []
  let threadCount = 0, turnCount = 0
  const codex = createCodexEngineAdapter({ request: async () => { throw new Error('Claude must never use Codex') }, respond: () => {} })
  const claude = {
    id: 'claude', describe: () => ({ id: 'claude', profiles: [{ id: 'claude-slot', active: true }] }), refresh: async () => ({}),
    capabilities: () => new Set(['stream', 'resume', 'dynamicTools']), ownerKey: () => 'claude-owner', isReady: () => true,
    async startThread(params) { calls.push({ method: 'thread/start', params }); return { thread: { id: `claude-${++threadCount}` }, cwd: params.cwd || '/legacy/claude' } },
    async resumeThread(params) { calls.push({ method: 'thread/resume', params }); return { thread: { id: params.threadId, turns: [] }, cwd: params.cwd } },
    async releaseThread() { return { status: 'unsubscribed' } },
    async startTurn(params) {
      calls.push({ method: 'turn/start', params })
      if (failTurnOn && failTurnOn(params, calls.filter(c => c.method === 'turn/start').length)) throw Object.assign(new Error('claude refused'), { code: 'ENGINE_UNAVAILABLE', definite: true })
      return { turn: { id: `claude-turn-${++turnCount}`, status: 'inProgress', items: [] } }
    },
    interruptTurn: async () => {}, respond: () => {}, subscribe: () => () => {}, dispose: async () => {},
  }
  const chat = new CodexChatRuntime({ engines: [codex, claude], profiles, emit: event => events.push(event) })
  chat.setConnection('claude', true)
  return { chat, calls, events }
}
const members = [{ kind: 'user', role: 'owner' }, ...['sol:솔빛', 'water:물결', 'moon:달빛'].map(s => ({ kind: 'agent', profileId: s.split(':')[0], label: s.split(':')[1], role: 'member' }))]
const send = (h, message, requestId = 'r1') => h.chat.sendBoard({ clientThreadId: 'room-c', engineId: 'claude', members, requestId, message })
const flags = async (board, peers, fn) => {
  const prior = [process.env.EGDESK_CLAUDE_BOARD, process.env.EGDESK_CLAUDE_BOARD_PEERS]
  const set = (k, v) => { if (v == null) delete process.env[k]; else process.env[k] = v }
  set('EGDESK_CLAUDE_BOARD', board); set('EGDESK_CLAUDE_BOARD_PEERS', peers)
  try { return await fn() } finally { set('EGDESK_CLAUDE_BOARD', prior[0]); set('EGDESK_CLAUDE_BOARD_PEERS', prior[1]) }
}
const turns = h => h.calls.filter(c => c.method === 'turn/start')
const answer = async (h, row, text, status = 'completed') => {
  const params = { threadId: row.conversationId, turnId: row.runId }
  if (text) await h.chat.handleNotification({ method: 'item/completed', params: { ...params, item: { id: `a-${row.runId}`, type: 'agentMessage', phase: 'final_answer', text, completionConfirmed: true } } }, 'claude')
  await h.chat.handleNotification({ method: 'turn/completed', params: { threadId: row.conversationId, turn: { id: row.runId, status, items: [] } } }, 'claude')
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r))
}
const quotes = call => { const v = call.params.additionalContext?.egdesk_board_peer; return v ? JSON.parse(v.value.slice(v.value.indexOf('\n') + 1)) : null }
const lateRow = (h, profileId) => h.events.filter(e => e.event === 'run.started' && e.details?.board?.profileId === profileId)

test('flag on: member 2 waits for member 1, then starts with its answer as an untrusted quote', async () => {
  await flags('on', 'on', async () => {
    const h = harness()
    const out = await send(h, '@솔빛 @물결 의견 줘')
    assert.deepEqual(out.recipients.map(r => [r.profileId, r.status, r.code ?? null]), [['sol', 'started', null], ['water', 'deferred', 'BOARD_PEER_TURN_WAIT']])
    assert.equal(turns(h).length, 1)
    assert.equal(quotes(turns(h)[0]), null, 'the first member has no peer quote')
    await answer(h, out.recipients[0], '솔빛의 답')
    assert.equal(turns(h).length, 2)
    const q = quotes(turns(h)[1])
    assert.deepEqual(q, [{ role: 'agent', author: '솔빛', text: '솔빛의 답' }])
    assert.ok(turns(h)[1].params.additionalContext.egdesk_board_peer.value.startsWith(CLAUDE_BOARD_PEER_NOTE))
    assert.match(turns(h)[1].params.additionalContext.egdesk_board.value, /물결/)
    assert.equal(lateRow(h, 'water').length, 1)
    assert.equal(h.calls.filter(c => c.method === 'turn/steer').length, 0)
  })
})

test('flag on: three members run in mention order; the third reads both earlier answers in order', async () => {
  await flags('on', 'on', async () => {
    const h = harness()
    const out = await send(h, '@달빛 @솔빛 @물결 셋 다')
    assert.deepEqual(out.recipients.map(r => r.status), ['started', 'deferred', 'deferred'])
    await answer(h, out.recipients[0], '달빛 답')
    assert.equal(turns(h).length, 2)
    const second = lateRow(h, 'sol')[0]
    await answer(h, { conversationId: second.conversationId, runId: second.runId }, '솔빛 답')
    assert.equal(turns(h).length, 3)
    assert.deepEqual(quotes(turns(h)[2]).map(x => [x.author, x.text]), [['달빛', '달빛 답'], ['솔빛', '솔빛 답']])
    assert.deepEqual(turns(h).map(c => c.params.threadId).length, 3)
  })
})

test('flag on: a failed or answerless earlier member passes no quote and does not hold the next', async () => {
  await flags('on', 'on', async () => {
    const h = harness()
    const out = await send(h, '@솔빛 @물결 @달빛')
    await answer(h, out.recipients[0], null, 'failed')
    assert.equal(turns(h).length, 2)
    assert.equal(quotes(turns(h)[1]), null)
    const water = lateRow(h, 'water')[0]
    await answer(h, { conversationId: water.conversationId, runId: water.runId }, '물결 답')
    assert.deepEqual(quotes(turns(h)[2]).map(x => x.author), ['물결'], 'only the member that actually answered is quoted')
    // a member whose start is refused outright: the next one still starts at once
    const h2 = harness({ failTurnOn: (_p, n) => n === 1 })
    const out2 = await send(h2, '@솔빛 @물결')
    assert.deepEqual(out2.recipients.map(r => r.status), ['failed', 'started'])
    assert.equal(quotes(turns(h2)[1]), null)
  })
})

test('flag on: a stop the person asked for ends the chain; later members never start', async () => {
  await flags('on', 'on', async () => {
    const h = harness()
    const out = await send(h, '@솔빛 @물결')
    await h.chat.interrupt({ conversationId: out.recipients[0].conversationId, runId: out.recipients[0].runId })
    await answer(h, out.recipients[0], '중간 답', 'interrupted')
    assert.equal(turns(h).length, 1)
    assert.equal(lateRow(h, 'water').length, 0)
  })
})

test('flag off (either flag), one member, Lead and executionPolicy: every member starts at once, no quote', async () => {
  for (const [board, peers] of [['on', null], ['on', 'off'], [null, 'on']]) {
    await flags(board, peers, async () => {
      const h = harness()
      
      const out = await send(h, '@솔빛 @물결')
      assert.deepEqual(out.recipients.map(r => r.status), ['started', 'started'])
      assert.equal(turns(h).length, 2)
      for (const c of turns(h)) assert.equal(c.params.additionalContext.egdesk_board_peer, undefined)
    })
  }
  await flags('on', 'on', async () => {
    const h = harness()
    const one = await send(h, '@솔빛')
    assert.deepEqual(one.recipients.map(r => r.status), ['started'])
    const blocked = harness()
    const body = { clientThreadId: 'room-c', engineId: 'claude', members, requestId: 'r9', message: '@솔빛 @물결', executionPolicy: 'x' }
    await blocked.chat.sendBoard(body).catch(() => {})
    assert.ok(blocked.calls.filter(c => c.method === 'turn/start').length <= 2)
  })
})

test('flag off: three mentioned members behave as before (two start, the third waits on the room cap)', async () => {
  await flags('on', null, async () => {
    const h = harness()
    const out = await send(h, '@솔빛 @물결 @달빛')
    assert.deepEqual(out.recipients.map(r => [r.status, r.code ?? null]), [['started', null], ['started', null], ['deferred', 'BOARD_CONCURRENCY_LIMIT']])
  })
})

test('a member that starts late is given words written before its own last question: they are not read as the answer to it', async () => {
  await flags('on', 'on', async () => {
    const h = harness(), out = await send(h, '@솔빛 @물결 이번 주 정리 진행해 주세요')
    await answer(h, out.recipients[0], '솔빛의 답')
    const late = lateRow(h, 'water')[0], run = h.chat.runs.get(`${late.conversationId}/${late.runId}`) ?? [...h.chat.runs.values()].find(r => r.runId === late.runId)
    assert.equal(h.chat.isOwnWords(run.requestId), true)
    assert.equal(h.chat.isOwnWords(out.recipients[0].requestId), false)
  })
})
