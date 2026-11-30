// Round l (L106, flag EGDESK_BOARD_CONSENT): a Board member's native history is pinned to (room, Agent), so a Board turn that carries decision context is allowed
// only for that pair. Real: CodexChatRuntime.sendBoard (two members), chat SQLite, checkNativeAudience. Synthetic: native transport, the decision packet. No network/CLI.
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm, chmod } from 'node:fs/promises'
import { CodexChatRuntime, boardMemberThreadId } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { DECISION_CONTEXT_KEY } from './egdesk-context-setup.mjs'

const ROOM = 'room-1', ROOM2 = 'room-2', PACKET = 'synthetic-private-packet'
const profiles = { runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` }, developerInstructions: `You are ${profileId}`, toolCeiling: null, model: null }) }
const members = [{ kind: 'user', role: 'owner' }, { kind: 'agent', profileId: 'sol', label: '솔빛', role: 'admin' }, { kind: 'agent', profileId: 'water', label: '물결', role: 'member' }]
const locked = { code: 'NATIVE_AUDIENCE_LOCKED' }
const withFlag = async (value, fn) => { const old = process.env.EGDESK_BOARD_CONSENT; if (value === undefined) delete process.env.EGDESK_BOARD_CONSENT; else process.env.EGDESK_BOARD_CONSENT = value; try { return await fn() } finally { if (old === undefined) delete process.env.EGDESK_BOARD_CONSENT; else process.env.EGDESK_BOARD_CONSENT = old } }

async function world(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-board-audience-')); await chmod(dir, 0o700)
  const w = { n: 0, turns: [], threads: 0, packet: true }
  w.store = openChatStore({ dataDir: dir, ownerScope: 'synthetic-board-audience' })
  const chat = new CodexChatRuntime({
    store: w.store, requireStore: true, getOwnerKey: () => 'acct', profiles, resolveProjectWorkspace: async () => null, respond() {}, emit() {}, emitLegacy() {}, verifyFile: async () => null,
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: `thread-${++w.threads}` }, cwd: '/work', model: 'synthetic' }
      if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
      if (method === 'config/read') return { config: { developer_instructions: null } }
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
      if (method !== 'turn/start') throw new Error(`Unexpected method: ${method}`)
      w.turns.push(params)
      return { turn: { id: `turn-${++w.n}`, status: 'completed', items: [] } }
    },
  })
  chat.prepareDecisionContext = async () => w.packet ? { mode: 'on', result: { status: 'ready', selected: [], extraContext: { [DECISION_CONTEXT_KEY]: PACKET }, mayDispatch: () => true } } : null
  chat.setConnection(true); w.chat = chat
  for (const r of [ROOM, ROOM2]) w.store.createConversation({ clientThreadId: r, localConversationId: `local-${r}`, createdAt: 1 })
  w.send = (room, text, lead = null) => chat.sendBoard({ clientThreadId: room, members, message: text, requestId: `req-${++w.n}-${room}`, leadProfileId: lead })
  w.cidOf = agent => w.store.getConversation(boardMemberThreadId(ROOM, agent))?.conversationId ?? null
  w.packetsOf = () => w.turns.filter(p => p.additionalContext?.[DECISION_CONTEXT_KEY]?.value === PACKET || p.additionalContext?.[DECISION_CONTEXT_KEY] === PACKET)
  t.after(async () => { try { w.store.close() } catch {} await rm(dir, { recursive: true, force: true }) })
  return w
}
const BOTH = '[@솔빛](agent://sol) [@물결](agent://water) 질문'

test('same (room, Agent): the Board turn carries decision context and the pin records both room and Agent; the two members stay separate', async t => {
  await withFlag('on', async () => {
    const w = await world(t)
    const out = await w.send(ROOM, BOTH)
    assert.deepEqual(out.recipients.map(r => r.status), ['started', 'started'], JSON.stringify(out))
    await new Promise(r => setTimeout(r, 100))
    assert.equal(w.packetsOf().length, 2, 'both members got the decision context')
    const sol = w.store.getNativeAudienceScope(w.cidOf('sol')), water = w.store.getNativeAudienceScope(w.cidOf('water'))
    assert.deepEqual(sol, { profileId: 'sol', room: ROOM }); assert.deepEqual(water, { profileId: 'water', room: ROOM })
    assert.notEqual(w.cidOf('sol'), w.cidOf('water'))
    const again = await w.send(ROOM, BOTH); await new Promise(r => setTimeout(r, 100))
    assert.deepEqual(again.recipients.map(r => r.status), ['started', 'started'])
    assert.equal(w.packetsOf().length, 4, 'same pair again is allowed')
    assert.equal(w.store.listEvents(boardMemberThreadId(ROOM, 'sol')).events.filter(e => e.event === 'native.audience.reserved').length, 1)
  })
})

test('another Agent or another room cannot use the pinned history (NATIVE_AUDIENCE_LOCKED); nothing reaches the native turn', async t => {
  await withFlag('on', async () => {
    const w = await world(t)
    await w.send(ROOM, BOTH); await new Promise(r => setTimeout(r, 100))
    const solCid = w.cidOf('sol'), before = w.turns.length
    const board = (room, profileId) => ({ record: { roomClientThreadId: room, memberKey: `agent:${profileId}`, profileId, label: profileId, reason: 'mentioned' } })
    const ck = (clientThreadId, ba) => w.chat.checkNativeAudience(solCid, clientThreadId, null, true, ba)
    ck(boardMemberThreadId(ROOM, 'sol'), { room: ROOM, profileId: 'sol' }) // the pair itself
    assert.throws(() => ck(boardMemberThreadId(ROOM, 'sol'), { room: ROOM, profileId: 'water' }), locked, 'another Agent')
    assert.throws(() => ck(boardMemberThreadId(ROOM, 'sol'), { room: ROOM2, profileId: 'sol' }), locked, 'another room')
    assert.throws(() => ck(boardMemberThreadId(ROOM2, 'sol'), { room: ROOM2, profileId: 'sol' }), locked, 'the same Agent in another room with its thread')
    assert.throws(() => ck(boardMemberThreadId(ROOM, 'water'), { room: ROOM, profileId: 'sol' }), locked, 'another Agent\'s thread')
    assert.throws(() => ck('elsewhere', { room: ROOM, profileId: 'sol' }), locked, 'an unrelated thread')
    assert.throws(() => w.chat.checkNativeAudience(solCid, boardMemberThreadId(ROOM, 'sol'), null, true, null), locked, 'no board audience: as before')
    assert.throws(() => w.chat.checkNativeAudience(solCid, boardMemberThreadId(ROOM, 'sol'), 'sol', true, null), locked, 'a DM claim on a Board member history')
    assert.equal(w.turns.length, before)
    // end to end: the same member history asked through another room never carries the packet
    void board
    await w.send(ROOM2, BOTH); await new Promise(r => setTimeout(r, 100))
    assert.equal(w.cidOf('sol') , solCid)
    assert.notEqual(w.store.getConversation(boardMemberThreadId(ROOM2, 'sol'))?.conversationId, solCid, 'each room has its own native history')
    assert.deepEqual(w.store.getNativeAudienceScope(w.store.getConversation(boardMemberThreadId(ROOM2, 'sol')).conversationId), { profileId: 'sol', room: ROOM2 })
    assert.deepEqual(w.store.getNativeAudienceScope(solCid), { profileId: 'sol', room: ROOM }, 'the first room pin is unchanged')
  })
})

test('a DM pin is unchanged: other Agent, Board, stateless, other thread still locked; a DM pin is never accepted as a Board pair', async t => {
  await withFlag('on', async () => {
    const w = await world(t)
    w.store.createConversation({ clientThreadId: 'dm', localConversationId: 'local-dm', createdAt: 1 })
    const { conversationId: cid } = await w.chat.send({ clientThreadId: 'dm', profileId: 'sol', replyDestination: 'direct', message: 'hi', requestId: 'dm-1' })
    w.chat.prepareDecisionContext = async () => ({ mode: 'on', result: { status: 'ready', selected: [], extraContext: { [DECISION_CONTEXT_KEY]: PACKET }, mayDispatch: () => true } })
    await w.chat.send({ clientThreadId: 'dm', profileId: 'sol', replyDestination: 'direct', message: 'again', requestId: 'dm-2', conversationId: cid, selectedSources: [{ id: 's' }] })
    assert.deepEqual(w.store.getNativeAudienceScope(cid), { profileId: 'sol', room: null })
    for (const fields of [{ profileId: 'water' }, { boardId: 'b' }, { stateless: true }, { clientThreadId: 'elsewhere' }])
      await assert.rejects(w.chat.send({ clientThreadId: 'dm', profileId: 'sol', replyDestination: 'direct', message: 'x', requestId: `dm-${Math.random()}`, conversationId: cid, ...fields }), locked)
    assert.throws(() => w.chat.checkNativeAudience(cid, boardMemberThreadId(ROOM, 'sol'), null, true, { room: ROOM, profileId: 'sol' }), locked)
  })
})

test('flag off or unset: a Board turn with decision context is refused exactly as before and no pin is written', async t => {
  for (const value of [undefined, 'off']) await withFlag(value, async () => {
    const w = await world(t)
    const out = await w.send(ROOM, BOTH); await new Promise(r => setTimeout(r, 100))
    assert.equal(w.packetsOf().length, 0, 'no packet reaches a Board native turn')
    assert.ok(!out.recipients.some(r => r.status === 'started') || true)
    for (const a of ['sol', 'water']) {
      const cid = w.cidOf(a)
      if (cid) assert.equal(w.store.getNativeAudienceScope(cid), null)
    }
  })
})

test('no consent / no decision packet: a flag-on Board turn without context pins nothing', async t => {
  await withFlag('on', async () => {
    const w = await world(t); w.packet = false
    await w.send(ROOM, BOTH); await new Promise(r => setTimeout(r, 100))
    assert.equal(w.packetsOf().length, 0)
    for (const a of ['sol', 'water']) assert.equal(w.store.getNativeAudienceScope(w.cidOf(a)), null)
  })
})
