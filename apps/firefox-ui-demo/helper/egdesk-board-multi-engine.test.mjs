// EGDESK_BOARD_MULTI_COLLAB (default off): one Board room, members on Codex, Claude and Antigravity.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { CLAUDE_BOARD_PEER_NOTE, boardMemberThreadId } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { MemoryEvidenceStore } from './egdesk-memory-evidence.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { normalizeProfileBody, openProfileStore } from './egdesk-profile-store.mjs'
import { BOARD_MULTI_COLLAB_ERROR_TEXT, MAX_BOARD_PEER_QUOTES_CHARS, boardPeerQuotes, redactBoardSecrets, resolveBoardMemberRoute } from './egdesk-board-multi-collab.mjs'
import { FLAG, OFF_VALUES, ROOM, TEAM, boardWorld, multiOn, privateFolder, settle, withEnv } from './egdesk-board-multi.support.mjs'

const states = out => out.recipients.map(row => [row.profileId, row.status, row.code ?? null])
const agent = model => ({ name: '서연', avatar: { kind: 'initial', value: '서' }, role: '', personality: { tone: 'plain', traits: [], speechNotes: '' }, expertise: [], instructions: '', toolPreferences: [], model })
const invalid = { code: 'INVALID_PROFILE' }
async function profileStore(t, options) {
  const store = openProfileStore({ dataDir: await privateFolder(t, 'board-multi-profile'), ownerHash: 'local-test', ...options })
  t.after(() => store.close())
  return store
}

test('Agent profile: Antigravity is refused unless the switch opened the store for it', async t => {
  const model = { engine: 'antigravity', modelId: null, effort: null }
  assert.throws(() => normalizeProfileBody(agent(model)), invalid)
  assert.throws(() => normalizeProfileBody(agent(model), { antigravityProfiles: 'on' }), invalid, 'only true opens it')
  const off = await profileStore(t, {})
  assert.throws(() => off.createDraft(agent(model)), invalid)
})

test('Agent profile, switch on: the shared Antigravity login only, no effort, and the saved revision still runs', async t => {
  const on = { antigravityProfiles: true }
  for (const model of [{ engine: 'antigravity', modelId: null, effort: null }, { engine: 'antigravity', modelId: 'gemini-3-pro', effort: null, engineProfileId: 'antigravity-default' }]) {
    assert.deepEqual(normalizeProfileBody(agent(model), on).model, model)
  }
  for (const bad of [{ engineProfileId: 'antigravity-abcd1234' }, { engineProfileId: null }, { modelId: 'gemini-3-pro', effort: 'high' }, { modelId: '../x' }, { modelId: 'a..b' }, { modelId: 'a b' }, { modelId: '' }]) {
    assert.throws(() => normalizeProfileBody(agent({ engine: 'antigravity', modelId: null, effort: null, ...bad }), on), invalid, JSON.stringify(bad))
  }
  assert.throws(() => normalizeProfileBody(agent({ engine: 'gemini', modelId: null }), on), invalid)
  const codex = agent({ engine: 'codex', modelId: null, effort: null })
  assert.deepEqual(normalizeProfileBody(codex, on), normalizeProfileBody(codex), 'the other engines are unchanged')
  const store = await profileStore(t, on)
  const { id } = store.createDraft(agent({ engine: 'antigravity', modelId: null, effort: null }))
  store.activate(id, 1, null)
  assert.equal(store.runProfile(id).model.engine, 'antigravity')
  assert.match(store.runProfile(id).developerInstructions, /이름: 서연/)
  store.saveDraft(id, agent({ engine: 'antigravity', modelId: 'gemini-3-pro', effort: null }), 1)
  assert.deepEqual(store.diff(id, 1, 2).changes.map(change => change.field), ['model'])
})

test('a member runs on the engine it already answered on, else its Agent\'s, else the room\'s; a changed Agent engine is drift', () => {
  const route = input => resolveBoardMemberRoute({ bound: false, boundEngine: null, recordedProfile: null, profileEngine: null, profileSlot: null, fallbackEngine: 'codex', ...input })
  assert.deepEqual(route({}), { engineId: 'codex', engineProfileId: null, drift: false })
  assert.deepEqual(route({ profileEngine: 'claude', profileSlot: 'claude-work0001' }), { engineId: 'claude', engineProfileId: 'claude-work0001', drift: false })
  assert.deepEqual(route({ bound: true, boundEngine: 'claude', recordedProfile: 'claude-default' }), { engineId: 'claude', engineProfileId: 'claude-default', drift: false })
  assert.deepEqual(route({ bound: true, boundEngine: 'codex', profileEngine: 'claude', profileSlot: 'claude-work0001' }), { engineId: 'codex', engineProfileId: null, drift: true })
})

test('three engines in one room: one after another, each on its own engine and conversation, reading the earlier answers in order', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t)
    const out = await w.send('@지안 @도윤 @서연 이 안을 검토해 주세요', { model: 'gpt-5', effort: 'high' })
    assert.deepEqual(states(out), [['p-jian', 'started', null], ['p-doyun', 'deferred', 'BOARD_PEER_TURN_WAIT'], ['p-seoyeon', 'deferred', 'BOARD_PEER_TURN_WAIT']])
    assert.deepEqual(out.recipients.map(row => row.engineId), ['codex', 'claude', 'antigravity'])
    assert.equal(w.turns.length, 1)
    assert.equal(w.turns[0].params.model, 'gpt-5')
    await w.answer(out.recipients[0], '지안의 답')
    assert.deepEqual(w.turns.map(turn => turn.engineId), ['codex', 'claude'])
    const doyun = w.turnOf('p-doyun')
    assert.deepEqual(w.quotes(doyun), [{ role: 'agent', author: '지안', text: '지안의 답' }])
    assert.equal(doyun.params.additionalContext.egdesk_board_peer.kind, 'untrusted')
    assert.ok(doyun.params.additionalContext.egdesk_board_peer.value.startsWith(CLAUDE_BOARD_PEER_NOTE))
    assert.equal(doyun.params.additionalContext.egdesk_board.kind, 'application')
    assert.equal(doyun.params.model, undefined, 'the model picked for the Codex room does not reach Claude')
    assert.equal(doyun.params.effort, undefined)
    await w.answer(w.started('p-doyun'), '도윤의 답')
    const seoyeon = w.turnOf('p-seoyeon')
    assert.equal(seoyeon.engineId, 'antigravity')
    assert.deepEqual(w.quotes(seoyeon).map(quote => [quote.author, quote.text]), [['지안', '지안의 답'], ['도윤', '도윤의 답']])
    assert.equal(seoyeon.params.model, undefined)
    await w.answer(w.started('p-seoyeon'), '서연의 답')
    const rows = Object.keys(TEAM).map(id => w.store.getConversation(boardMemberThreadId(ROOM, id)))
    assert.deepEqual(rows.map(row => row.engineId), ['codex', 'claude', 'antigravity'])
    assert.equal(new Set(rows.map(row => row.conversationId)).size, 3)
    assert.deepEqual(w.updates(), [], 'members that started need no extra line')
    const routed = w.store.listEvents(ROOM).events.filter(event => event.event === 'board.routed')
    assert.deepEqual(routed.flatMap(event => event.details.recipients.filter(row => row.status === 'started').map(row => [row.profileId, row.engineId])).sort(), [['p-doyun', 'claude'], ['p-jian', 'codex'], ['p-seoyeon', 'antigravity']])
  })
})

test('the Lead keeps the room\'s conversation on its own engine, and the members after it still start', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t)
    const out = await w.send('@도윤 @지안 둘 다 봐 주세요', { lead: 'p-doyun' })
    assert.equal(out.recipients[0].clientThreadId, ROOM)
    assert.equal(w.store.getConversation(ROOM).engineId, 'claude')
    await w.answer(out.recipients[0], '도윤의 답')
    assert.deepEqual(w.turns.map(turn => turn.engineId), ['claude', 'codex'])
    assert.deepEqual(w.quotes(w.turns[1]).map(quote => quote.author), ['도윤'])
  })
})

test('a Lead on another engine never gets what was picked for the room\'s engine: it is refused alone, not answered without it', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t)
    const out = await w.send('이 자료로 답해 주세요', { lead: 'p-doyun', contextSnapshotIds: ['ctx-1'] })
    assert.deepEqual(states(out), [['p-doyun', 'failed', 'BOARD_CONTEXT_SCOPE']])
    assert.equal(w.turns.length, 0)
    await assert.rejects(w.send('@지안 @도윤 이 자료로', { contextSnapshotIds: ['ctx-1'] }), { code: 'BOARD_CONTEXT_SCOPE' })
  })
})

test('an Agent with its own saved model is not given the room\'s', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t, { team: { ...TEAM, 'p-jian': { label: '지안', engine: 'codex', modelId: 'gpt-own' } } })
    await w.send('@지안 하나만', { model: 'gpt-5' })
    assert.equal(w.turns[0].params.model, 'gpt-own')
  })
})

test('the room\'s Lead on the room\'s engine runs on the model the person picked in the room, as without the switch; elsewhere its own', async t => {
  const team = { ...TEAM, 'p-jian': { label: '지안', engine: 'codex', modelId: 'gpt-own' }, 'p-doyun': { label: '도윤', engine: 'claude', modelId: 'claude-own' } }
  const ran = async (flag, message, wire) => withEnv({ [FLAG]: flag }, async () => {
    const w = await boardWorld(t, { team }), out = await w.send(message, { version: 1, lead: 'p-jian', ...wire })
    assert.equal(out.recipients[0].status, 'started', JSON.stringify(out.recipients[0]))
    return [w.turns[0].params.model, w.turns[0].params.effort]
  })
  for (const flag of [undefined, 'on']) {
    assert.deepEqual(await ran(flag, '하나만', { model: 'gpt-5', effort: 'low' }), ['gpt-5', 'low'], `${flag}: picked in the room`)
    assert.deepEqual(await ran(flag, '@지안 하나만', { model: 'gpt-5' }), ['gpt-5', undefined], `${flag}: the Lead by its name`)
    assert.equal((await ran(flag, '하나만', {}))[0], 'gpt-own', `${flag}: nothing picked`)
  }
  assert.equal((await ran('on', '하나만', { version: 2, lead: 'p-doyun', model: 'gpt-5' }))[0], 'claude-own', 'a model of the room\'s engine never goes to another engine')
  // The way out when the account no longer offers the Agent's own model: another one is picked in the room.
  await multiOn(async () => {
    const w = await boardWorld(t, { team, runtime: { engines: [createCodexEngineAdapter({ request: async (method, params) => method === 'turn/start' ? (w.turns.push({ params }), { turn: { id: 'turn-1', status: 'inProgress', items: [] } }) : method === 'thread/start' ? { thread: { id: 'thread-1' }, cwd: '/work' } : {},
      respond: () => {}, getOwnerKey: () => 'codex:synthetic:default', isReady: () => true, getModels: () => [{ id: 'gpt-5', displayName: 'GPT-5', isDefault: true, supportedEfforts: ['low'], defaultEffort: 'low' }] })] } })
    assert.deepEqual(states(await w.send('하나만', { version: 1, lead: 'p-jian' })), [['p-jian', 'failed', 'PROFILE_MODEL_UNAVAILABLE']])
    assert.deepEqual(states(await w.send('하나만', { version: 1, lead: 'p-jian', model: 'gpt-5' })), [['p-jian', 'started', null]])
    assert.equal(w.turns[0].params.model, 'gpt-5')
  })
})

test('exactly two Codex members still answer at the same time and hear each other live', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t, { team: { 'p-a': { label: '가온', engine: 'codex' }, 'p-b': { label: '나래', engine: 'codex' } } })
    const out = await w.send('@가온 @나래 함께 골라 주세요')
    assert.deepEqual(states(out), [['p-a', 'started', null], ['p-b', 'started', null]])
    assert.equal(w.turns.length, 2)
    const { conversationId, runId } = out.recipients[0]
    await w.chat.handleNotification({ method: 'item/completed', params: { threadId: conversationId, turnId: runId, item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: '연보라' } } })
    await settle()
    assert.equal(w.steers.length, 1)
    assert.equal(w.steers[0].additionalContext.egdesk_board_peer.kind, 'untrusted')
    assert.equal(w.turns[1].params.additionalContext.egdesk_board_peer, undefined)
  })
})

test('three Codex members take turns, so none is turned away by the room limit', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t, { team: { 'p-a': { label: '가온', engine: 'codex' }, 'p-b': { label: '나래', engine: 'codex' }, 'p-c': { label: '다솜', engine: 'codex' } } })
    const out = await w.send('@가온 @나래 @다솜 차례로')
    assert.deepEqual(out.recipients.map(row => row.code ?? null), [null, 'BOARD_PEER_TURN_WAIT', 'BOARD_PEER_TURN_WAIT'])
    await w.answer(out.recipients[0], '가온 답'); await w.answer(w.started('p-b'), '나래 답'); await w.answer(w.started('p-c'), '다솜 답')
    assert.equal(w.turns.length, 3)
    assert.deepEqual(w.quotes(w.turns[2]).map(quote => quote.author), ['가온', '나래'])
    assert.equal(w.steers.length, 0)
  })
})

test('seven named members: six take turns, the seventh is told so at once', async t => {
  await multiOn(async () => {
    const names = ['하나', '두리', '세찬', '네온', '다온', '여름', '이레']
    const w = await boardWorld(t, { team: Object.fromEntries(names.map((label, index) => [`p-${index + 1}`, { label, engine: ['codex', 'claude', 'antigravity'][index % 3] }])) })
    const out = await w.send(names.map(name => `@${name}`).join(' ') + ' 확인')
    assert.deepEqual(out.recipients.map(row => [row.status, row.code ?? null]), [['started', null], ...Array(5).fill(['deferred', 'BOARD_PEER_TURN_WAIT']), ['deferred', 'BOARD_CHAIN_LIMIT']])
    assert.equal(out.recipients[6].error, BOARD_MULTI_COLLAB_ERROR_TEXT.BOARD_CHAIN_LIMIT)
    await w.answer(out.recipients[0], '답 1')
    for (let index = 2; index <= 6; index++) await w.answer(w.started(`p-${index}`), `답 ${index}`)
    assert.equal(w.turns.length, 6)
    assert.equal(w.started('p-7'), null)
    assert.deepEqual(w.quotes(w.turns[5]).map(quote => quote.author), names.slice(0, 5))
  })
})

test('a member whose engine is off, or not signed in, fails alone; the room is told and the next member still answers', async t => {
  await multiOn(async () => {
    for (const kind of ['offline', 'login']) {
      const w = await boardWorld(t)
      if (kind === 'offline') w.chat.setConnection('claude', false)
      else w.auth = body => { if (body.engineId === 'claude') throw Object.assign(new Error('Sign in to Claude first'), { code: 'LOGIN_REQUIRED', httpStatus: 401 }) }
      const out = await w.send('@지안 @도윤 @서연 확인')
      assert.equal(out.recipients[0].status, 'started')
      await w.answer(out.recipients[0], '지안의 답')
      const [update, ...more] = w.updates()
      assert.equal(more.length, 0)
      assert.deepEqual(Object.keys(update).sort(), ['clientThreadId', 'details', 'event', 'requestId', 'type'])
      assert.deepEqual([update.type, update.clientThreadId, update.requestId], ['chat.event', ROOM, out.requestId])
      assert.deepEqual([update.details.roomClientThreadId, update.details.requestId, Object.keys(update.details).length], [ROOM, out.requestId, 3])
      const [row] = update.details.recipients
      assert.deepEqual([row.profileId, row.label, row.requestId, row.status, row.engineId, row.code], ['p-doyun', '도윤', out.recipients[1].requestId, 'failed', 'claude', kind === 'offline' ? 'ENGINE_UNAVAILABLE' : 'LOGIN_REQUIRED'])
      assert.ok(row.error)
      assert.deepEqual(w.turns.map(turn => turn.engineId), ['codex', 'antigravity'])
      assert.deepEqual(w.quotes(w.turns[1]).map(quote => quote.author), ['지안'])
    }
  })
})

test('a lost dispatch reply has the same status in the send response and the later route update', async t => {
  await multiOn(async () => {
    const team = { 'p-a': { label: '담당A', engine: 'antigravity' }, 'p-b': { label: '담당B', engine: 'claude' } }
    const failure = async late => {
      const w = await boardWorld(t, { team })
      w.beforeTurn = engine => { if (engine === 'claude') throw new Error('Lost dispatch reply') }
      const out = await w.send(late ? '@담당A @담당B 확인' : '@담당B 확인')
      if (!late) return out.recipients[0]
      assert.equal(out.recipients[1].code, 'BOARD_PEER_TURN_WAIT')
      await w.answer(out.recipients[0], '확인했어요.')
      const [update] = w.updates()
      const [row] = update.details.recipients
      assert.equal(row.requestId, out.recipients[1].requestId)
      return row
    }
    const status = row => [row.status, row.dispatchStatus, row.resumeRequired]
    const initial = status(await failure(false))
    assert.deepEqual(initial, ['failed', 'unknown', true])
    assert.deepEqual(status(await failure(true)), initial)
  })
})

test('a member that fails mid-answer or says nothing passes no quote and holds nobody', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t)
    const out = await w.send('@지안 @도윤 @서연 확인')
    await w.answer(out.recipients[0], null, 'failed')
    assert.equal(w.quotes(w.turnOf('p-doyun')), null)
    await w.answer(w.started('p-doyun'), '도윤의 답')
    assert.deepEqual(w.quotes(w.turnOf('p-seoyeon')).map(quote => quote.author), ['도윤'])
  })
})

test('an engine that goes away, or a changed account, in the middle of an answer does not leave the others waiting', async t => {
  await multiOn(async () => {
    for (const lose of [w => w.chat.setConnection('claude', false, { processLost: true }), w => w.chat.setConnection('claude', false), w => w.chat.reset('claude')]) {
      const w = await boardWorld(t)
      await w.send('@도윤 @지안 확인')
      lose(w); await settle()
      assert.deepEqual(w.turns.map(turn => turn.engineId), ['claude', 'codex'])
      assert.equal(w.quotes(w.turns[1]), null)
    }
  })
})

test('an Agent moved to another engine after it answered here is refused alone, at once', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t)
    const first = await w.send('@지안 처음')
    await w.answer(first.recipients[0], '지안의 답')
    w.team['p-jian'] = { label: '지안', engine: 'claude', revision: 2 }
    const out = await w.send('@지안 @도윤 @서연 다시')
    assert.deepEqual(states(out), [['p-jian', 'failed', 'BOARD_MEMBER_ENGINE_DRIFT'], ['p-doyun', 'started', null], ['p-seoyeon', 'deferred', 'BOARD_PEER_TURN_WAIT']])
    assert.equal(out.recipients[0].error, BOARD_MULTI_COLLAB_ERROR_TEXT.BOARD_MEMBER_ENGINE_DRIFT)
    assert.equal(out.accepted, true)
    assert.equal(w.store.getConversation(boardMemberThreadId(ROOM, 'p-jian')).engineId, 'codex')
  })
})

test('a stop by the person ends the round: the members still waiting are told and never start', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t)
    const out = await w.send('@지안 @도윤 @서연 확인'), first = out.recipients[0]
    await w.chat.interrupt({ conversationId: first.conversationId, runId: first.runId })
    assert.equal(w.updates().length, 1, 'told when the person stops, not only when the engine confirms it')
    await w.answer(first, '중간 답', 'interrupted')
    assert.equal(w.turns.length, 1)
    const rows = w.updates().flatMap(update => update.details.recipients)
    assert.deepEqual(rows.map(row => [row.profileId, row.status, row.engineId, row.code]), [['p-doyun', 'cancelled', 'claude', 'BOARD_CHAIN_STOPPED'], ['p-seoyeon', 'cancelled', 'antigravity', 'BOARD_CHAIN_STOPPED']])
    assert.equal(rows[0].error, BOARD_MULTI_COLLAB_ERROR_TEXT.BOARD_CHAIN_STOPPED)
    const saved = w.store.listEvents(ROOM).events.filter(event => event.event === 'board.routed').at(-1)
    assert.deepEqual(saved.details.recipients.map(row => row.status), ['cancelled', 'cancelled'])
  })
})

test('the same request sent again starts nobody twice', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t)
    const body = w.body('@지안 @도윤 확인', { requestId: 'same' })
    const out = await w.chat.sendBoard(body)
    const again = await w.chat.sendBoard(body)
    assert.deepEqual([again.recipients[0].runId, again.recipients[1].code, w.turns.length], [out.recipients[0].runId, 'BOARD_PEER_TURN_WAIT', 1])
    await w.answer(out.recipients[0], '지안의 답')
    assert.deepEqual(w.turns.map(turn => turn.engineId), ['codex', 'claude'])
    await w.answer(w.started('p-doyun'), '도윤의 답')
    const last = await w.chat.sendBoard(body); await settle()
    assert.equal(w.turns.length, 2)
    assert.equal(last.recipients[0].runId, out.recipients[0].runId)
    assert.deepEqual(w.updates(), [], 'and a member that already answered is not reported as failed')
  })
})

test('the same request sent again never starts a member that did not run the first time', async t => {
  await multiOn(async () => {
    const rows = out => out.recipients.map(row => [row.profileId, row.status, row.code ?? null])
    // The member in the middle, then the first one, could not run; its engine is back when the request comes again.
    for (const [message, order] of [['@지안 @도윤 @서연 확인', ['p-jian', 'p-doyun', 'p-seoyeon']], ['@도윤 @지안 @서연 확인', ['p-doyun', 'p-jian', 'p-seoyeon']]]) {
      const w = await boardWorld(t), body = w.body(message, { requestId: 'again' })
      w.chat.setConnection('claude', false)
      const out = await w.chat.sendBoard(body), jian = out.recipients.find(row => row.profileId === 'p-jian')
      w.chat.setConnection('claude', true)
      if (order[0] === 'p-doyun') {
        const early = await w.chat.sendBoard(body)
        assert.deepEqual(rows(early), [['p-doyun', 'failed', 'ENGINE_UNAVAILABLE'], ['p-jian', 'started', null], ['p-seoyeon', 'deferred', 'BOARD_PEER_TURN_WAIT']], 'while the others still take turns')
        assert.equal(w.turns.length, 1)
      } else w.chat.setConnection('claude', false)
      await w.answer(jian, '지안의 답')
      await w.answer(await w.next('p-seoyeon'), '서연의 답')
      w.chat.setConnection('claude', true)
      const told = w.updates().length
      for (const forget of [() => {}, () => { w.chat.requests.clear(); w.chat.runs.clear() }]) { // from memory, and from the saved history as after a restart
        forget()
        const again = await w.chat.sendBoard(body)
        await settle(200)
        assert.deepEqual(w.turns.map(turn => turn.engineId), ['codex', 'antigravity'], message)
        assert.deepEqual(rows(again), order.map(id => [id, ...(id === 'p-doyun' ? ['failed', 'ENGINE_UNAVAILABLE'] : ['started', null])]))
        assert.ok(again.recipients.find(row => row.profileId === 'p-doyun').error)
        assert.equal(w.updates().length, told)
      }
      assert.equal(w.chat.boardRounds.size, 0)
      // Asked with a new request it answers.
      assert.deepEqual(rows(await w.send('@도윤 다시')), [['p-doyun', 'started', null]])
    }
    // Two Codex members that answer at the same time.
    const pair = await boardWorld(t, { team: { 'p-a': { label: '가온', engine: 'codex' }, 'p-b': { label: '나래', engine: 'codex' } } }), both = pair.body('@가온 @나래 확인'), ask = () => pair.chat.sendBoard(both, { authenticateRecipient: body => pair.auth?.(body) })
    pair.auth = body => { if (body.profileId === 'p-b') throw Object.assign(new Error('Sign in first'), { code: 'LOGIN_REQUIRED', httpStatus: 401 }) }
    assert.deepEqual(rows(await ask()), [['p-a', 'started', null], ['p-b', 'failed', 'LOGIN_REQUIRED']])
    pair.auth = null
    assert.deepEqual(rows(await ask()), [['p-a', 'started', null], ['p-b', 'failed', 'LOGIN_REQUIRED']])
    assert.equal(pair.turns.length, 1)
    // When nobody was asked yet, the same request may still be tried again.
    const none = await boardWorld(t), once = none.body('@도윤 확인')
    none.chat.setConnection('claude', false)
    assert.deepEqual(rows(await none.chat.sendBoard(once)), [['p-doyun', 'failed', 'ENGINE_UNAVAILABLE']])
    none.chat.setConnection('claude', true)
    assert.deepEqual(rows(await none.chat.sendBoard(once)), [['p-doyun', 'started', null]])
  })
})

test('sent again after a restart: a member whose turn had not come is said to be cancelled, and does not start', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t), body = w.body('@지안 @도윤 확인', { requestId: 'restart' })
    await w.chat.sendBoard(body)
    w.chat.requests.clear(); w.chat.runs.clear(); w.chat.boardRounds.clear() // what lives in memory only
    const again = await w.chat.sendBoard(body)
    await settle(200)
    assert.deepEqual(again.recipients.map(row => [row.profileId, row.status, row.code ?? null]), [['p-jian', 'started', null], ['p-doyun', 'cancelled', 'BOARD_CHAIN_STOPPED']])
    assert.equal(w.turns.length, 1)
  })
})

test('the same request sent twice at once: one round, and both are told the same', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t), body = w.body('@지안 @도윤 @서연 확인', { requestId: 'twice' })
    let second = null
    w.beforeThread = () => { second ??= w.chat.sendBoard(body) }
    const first = await w.chat.sendBoard(body), other = await second
    const rows = out => out.recipients.map(row => [row.profileId, row.status, row.code ?? null, row.runId ?? null])
    assert.deepEqual(rows(other), rows(first))
    for (const id of ['p-jian', 'p-doyun', 'p-seoyeon']) await w.answer(await w.next(id), '네.')
    await settle(200)
    assert.deepEqual(w.turns.map(turn => turn.engineId), ['codex', 'claude', 'antigravity'])
    assert.equal(w.chat.boardRounds.size, 0)
    // The second comes while the first member is still being looked at, and by its own time that member could run.
    const slow = await boardWorld(t), wire = slow.body('@도윤 @지안 @서연 확인', { requestId: 'slow' }), gate = Promise.withResolvers()
    const looked = [], authenticateRecipient = async body => {
      if (body.engineId !== 'claude' || looked.push(body.requestId) > 1) return
      await gate.promise
      throw Object.assign(new Error('Sign in to Claude first'), { code: 'LOGIN_REQUIRED', httpStatus: 401 })
    }
    const sends = [slow.chat.sendBoard(wire, { authenticateRecipient }), slow.chat.sendBoard(wire, { authenticateRecipient })]
    await settle()
    gate.resolve()
    const [one, two] = await Promise.all(sends)
    assert.deepEqual(one.recipients.map(row => [row.status, row.code ?? null]), [['failed', 'LOGIN_REQUIRED'], ['started', null], ['deferred', 'BOARD_PEER_TURN_WAIT']])
    assert.deepEqual(rows(two), rows(one))
    assert.deepEqual([slow.turns.map(turn => turn.engineId), looked.length], [['codex'], 1])
  })
})

test('a stop that comes before the send has answered: the members still waiting are cancelled in that answer, without waiting for the engine', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t), send = w.chat.send.bind(w.chat)
    w.chat.send = async (...args) => { const out = await send(...args); await w.chat.interrupt({ conversationId: out.conversationId, runId: out.runId }); return out }
    const out = await w.send('@지안 @도윤 @서연 확인')
    assert.deepEqual(states(out), [['p-jian', 'started', null], ['p-doyun', 'cancelled', 'BOARD_CHAIN_STOPPED'], ['p-seoyeon', 'cancelled', 'BOARD_CHAIN_STOPPED']])
    assert.equal(w.chat.boardRounds.size, 0)
    const told = w.updates().length
    await w.answer(out.recipients[0], '중간 답', 'interrupted')
    await settle(200)
    assert.deepEqual([w.turns.length, w.updates().length], [1, told])
    const saved = w.store.listEvents(ROOM).events.filter(event => event.event === 'board.routed').at(-1)
    assert.deepEqual(saved.details.recipients.slice(-2).map(row => row.status), ['cancelled', 'cancelled'])
  })
})

test('what the screen showed must be what runs: a member\'s engine that differs blocks the whole send', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t), changed = { code: 'BOARD_DELIVERY_CHANGED' }
    await assert.rejects(w.send('@지안 @도윤 확인', { engines: { 'p-doyun': 'codex' } }), changed)
    await assert.rejects(w.send('@지안 @도윤 확인', { version: 1 }), changed, 'the older form names one engine for all')
    const body = w.body('@지안 @도윤 확인'), shown = body.expectedBoardDelivery
    for (const patch of [{ recipientEngines: shown.recipientEngines.slice(1) }, { recipientEngines: shown.recipientEngines.toReversed() }, { recipientEngines: [['p-jian', 'codex'], ['p-doyun', 'gemini']] },
      { recipientEngines: 'codex' }, { sharedCardIds: ['card-1'] }, { sharedCardIds: null }, { version: 3 }, { extra: 1 }]) {
      await assert.rejects(w.chat.sendBoard({ ...body, expectedBoardDelivery: { ...shown, ...patch } }), changed, JSON.stringify(patch))
    }
    assert.equal(w.turns.length, 0)
    const same = await boardWorld(t, { team: { 'p-a': { label: '가온', engine: 'codex' }, 'p-b': { label: '나래', engine: null } } })
    const out = await same.send('@가온 @나래 확인', { version: 1 })
    assert.deepEqual(out.recipients.map(row => row.status), ['started', 'started'], 'the older form still works for one engine')
  })
})

test('a Claude member may answer with a narrowed tool ceiling; an Antigravity member with one is refused alone', async t => {
  await multiOn(async () => {
    const toolCeiling = { browser: 'interact', files: 'write', terminal: 'none', network: 'on', mcp: 'inherited' }
    const w = await boardWorld(t, { team: { ...TEAM, 'p-doyun': { ...TEAM['p-doyun'], toolCeiling }, 'p-seoyeon': { ...TEAM['p-seoyeon'], toolCeiling } } })
    const out = await w.send('@도윤 @서연 @지안 확인')
    assert.equal(out.recipients[0].status, 'started', JSON.stringify(out.recipients[0]))
    await w.answer(out.recipients[0], '도윤의 답')
    const [row] = w.updates().flatMap(update => update.details.recipients)
    assert.deepEqual([row.profileId, row.status, row.code], ['p-seoyeon', 'failed', 'PROFILE_CEILING_UNSUPPORTED'])
    assert.equal(w.turns.at(-1).engineId, 'codex')
  })
})

test('quotes: secrets are covered or the quote is left out, and the oldest words give way first', () => {
  for (const secret of [['sk', 'ant', 'made', 'up', 'value1'].join('-'), 'AIza' + 'made0up1'.repeat(4), '비밀번호: Abc1234!', '900101-1234567', '4242 4242 4242 4242',
    '시크릿 키: ' + 'mysecret123', '비밀 키 = ' + 'mysecret123', '비밀\u1112\u1161\u11ab글 비밀키:' + 'mysecret123', ...['rk', 'sk', 'pk'].map(kind => [kind, 'live', '1234567890abcdef'].join('_')), ['rk', 'test', '1234567890abcdef'].join('_'),
    ...[5, 6, 7, 8].map(digit => ['900101', `${digit}234567`].join('-')), '900101' + '5234567']) {
    const out = redactBoardSecrets(`앞 줄\n값은 ${secret} 입니다\n뒤 줄`)
    assert.ok(out && !out.includes(secret), secret)
    assert.match(out, /앞 줄/); assert.match(out, /뒤 줄/)
  }
  for (const text of ['그냥 하는 말', '비밀 이야기: 키 180cm', '시크릿 가든', 'risk_live_data 표', '주문 900101-9234567']) assert.equal(redactBoardSecrets(text), text)
  assert.equal(redactBoardSecrets('메모\ud800끝'), '메모\ufffd끝', 'half a character is not passed on')
  const long = author => ({ role: 'agent', author, text: '가'.repeat(4000) })
  const kept = boardPeerQuotes([long('하나'), long('둘'), long('셋'), long('넷')])
  assert.ok(JSON.stringify(kept).length <= MAX_BOARD_PEER_QUOTES_CHARS)
  assert.deepEqual(kept.at(-1), long('넷'))
  assert.equal(kept[0].truncated, true)
  assert.deepEqual(boardPeerQuotes([long('하나')]), [long('하나')])
})

test('a secret in one member\'s answer is not handed to the next member', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t)
    const out = await w.send('@지안 @도윤 확인')
    await w.answer(out.recipients[0], '주민번호는 900101-1234567 이고\n결론은 좋습니다')
    const said = w.turnOf('p-doyun').params.additionalContext.egdesk_board_peer.value
    assert.doesNotMatch(said, /900101/); assert.match(said, /결론은 좋습니다/)
  })
})

// The decision model is synthetic; the speech record, its proof in the chat store and the Board's consent are the real ones.
function speechRuntime(collected) {
  const consent = { version: 1, agenda: { id: 'b', title: 'b', consent: { features: ['pastSpeech'], grantedAt: 1 } }, cards: [], shapes: [] }
  return world => {
    const now = () => world.clock
    const captures = new ImmutableContextStore({ dataDir: path.join(world.dir, 'state'), allowedRoots: [world.dir], now })
    const memoryEvidence = world.evidence = new MemoryEvidenceStore({ dataDir: path.join(world.dir, 'state'), captures, now })
    const choose = question => question.type === 'predicate' ? { type: 'predicate', probability: /^rel_/.test(question.name) ? 0.97 : 0.02 }
      : (pick => ({ type: 'choice', choice: pick, confidence: 0.97, probabilities: [{ value: pick, probability: 0.97 }, { value: 'unused', probability: 0.02 }] }))(
        /^speech_source_|^speech_time_/.test(question.name) ? 'unknown' : /^speech_form_/.test(question.name) ? 'question' : question.name === 'time_intent' ? 'present' : 'answer')
    return { decisionContext: {
      mode: () => 'on', settingsGeneration: () => 0, configured: () => true, budgetMs: 5000, memoryEvidence, topicRecipient: () => null, placeSource: () => ({ board: id => id === 'B1' ? { head: { body: consent } } : null }),
      client: { model: 'synthetic', async decide(request) { return { answers: Object.fromEntries(request.questions.map(question => [question.name, choose(question)])), model: 'synthetic', usage: { inputTokens: 1 }, latencyMs: 1 } } },
      collect: async ({ body, context, memoryEvidenceFor, speech }) => {
        const candidate = speech?.candidate()
        collected.push({ agent: context.profileRun?.binding?.profileId, text: candidate ? candidate.loadText() : null })
        return (await collectDecisionCandidates({ body, clientThreadId: context.clientThreadId, excludeMessageId: context.localMessageId, chatStore: world.store, memoryEvidenceFor, speech })).candidates
      },
    } }
  }
}

test('own earlier Board words on all three engines: each member gets its own and the person\'s, never another member\'s', async t => {
  await withEnv({ EGDESK_BOARD_CONSENT: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, () => multiOn(async () => {
    const collected = [], w = await boardWorld(t, { runtime: speechRuntime(collected) })
    t.after(() => { try { w.evidence.close() } catch { /* already closed */ } })
    w.store.setRoomBoard({ clientThreadId: ROOM, boardId: 'B1', ts: 2 })
    const said = { 'p-jian': '지안만의 첫 답', 'p-doyun': '도윤만의 첫 답', 'p-seoyeon': '서연만의 첫 답' }
    for (const question of ['첫 질문 하나', '둘째 질문 둘']) {
      const out = await w.send(`@지안 @도윤 @서연 ${question}`)
      assert.equal(out.recipients[0].status, 'started', JSON.stringify(out.recipients[0]))
      for (const id of Object.keys(said)) await w.answer(id === 'p-jian' ? out.recipients[0] : w.started(id), said[id])
    }
    assert.deepEqual(w.updates(), [])
    for (const id of Object.keys(said)) {
      const { text } = collected.filter(row => row.agent === id).at(-1)
      assert.ok(text, `${id} has its own earlier words`)
      assert.ok(text.includes(said[id]), id); assert.ok(text.includes('첫 질문 하나'), id)
      for (const other of Object.keys(said)) if (other !== id) assert.ok(!text.includes(said[other]), `${id} never has ${other}'s words as its own`)
    }
  }))
})

test('store: an answer without a phase counts as Claude\'s own only when the caller says so', async t => {
  await multiOn(async () => {
    const w = await boardWorld(t)
    w.store.setRoomBoard({ clientThreadId: ROOM, boardId: 'B1', ts: 2 })
    const out = await w.send('@지안 @도윤 확인')
    await w.answer(out.recipients[0], '지안의 답'); await w.answer(w.started('p-doyun'), '도윤의 답')
    const read = (id, extra) => {
      const clientThreadId = boardMemberThreadId(ROOM, id), said = w.store.listEvents(clientThreadId).events.findLast(entry => entry.event === 'message.completed' && entry.details.role === 'assistant')
      return w.store.boardSpeechSource({ clientThreadId, roomClientThreadId: ROOM, boardId: 'B1', agentId: id, ownerHash: w.chat.engineOwnerHash(TEAM[id].engine, null), localMessageId: said.localMessageId, role: 'assistant', seq: said.seq, ...extra })?.quote ?? null
    }
    assert.equal(read('p-doyun', {}), null, 'without the new argument the rule is as before')
    assert.equal(read('p-doyun', { allowNullPhase: true }), '도윤의 답')
    assert.equal(read('p-doyun', { allowNullPhase: true, agentId: 'p-jian' }), null)
    assert.equal(read('p-jian', {}), '지안의 답')
  })
})

test('switch off: a member on another engine blocks the send as before, v2 is not known, and no answer names an engine', async t => {
  for (const value of OFF_VALUES) {
    await withEnv({ [FLAG]: value, EGDESK_CLAUDE_BOARD: undefined, EGDESK_CLAUDE_BOARD_PEERS: undefined }, async () => {
      const w = await boardWorld(t)
      await assert.rejects(w.send('@지안 @도윤 확인', { version: 1 }), { code: 'BOARD_ENGINE_UNSUPPORTED' }, String(value))
      await assert.rejects(w.send('@지안 확인', { version: 2 }), { code: 'BOARD_DELIVERY_CHANGED' })
      const out = await w.send('@지안 확인', { version: 1 })
      assert.deepEqual(Object.keys(out.recipients[0]).sort(), ['clientThreadId', 'conversationId', 'label', 'memberKey', 'profileId', 'reason', 'requestId', 'runId', 'status'])
      const routed = w.store.listEvents(ROOM).events.find(event => event.event === 'board.routed')
      assert.equal(Object.hasOwn(routed.details.recipients[0], 'engineId'), false)
    })
  }
  await withEnv({ [FLAG]: undefined, EGDESK_CLAUDE_BOARD: 'on', EGDESK_CLAUDE_BOARD_PEERS: undefined }, async () => {
    const w = await boardWorld(t)
    await assert.rejects(w.send('@지안 @도윤 확인', { version: 1, engine: 'claude' }), { code: 'BOARD_AGENT_ENGINE_MISMATCH' })
  })
})
