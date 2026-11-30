import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'

// Round l (L124): a Claude Board member that starts later (EGDESK_CLAUDE_BOARD_PEERS) reaches the room view and the saved history. Fake engine, real store.
const profiles = { runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` }, developerInstructions: `You are ${profileId}`, toolCeiling: null, model: null }) }
async function harness(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-l124-'))
  const store = openChatStore({ dataDir, ownerScope: 'l124' })
  t.after(async () => { store.close(); await rm(dataDir, { recursive: true, force: true }) })
  const calls = [], events = []
  let n = 0, turn = 0
  const codex = createCodexEngineAdapter({ request: async () => { throw new Error('no codex') }, respond: () => {} })
  const claude = {
    id: 'claude', describe: () => ({ id: 'claude', profiles: [{ id: 'claude-slot', active: true }] }), refresh: async () => ({}),
    capabilities: () => new Set(['stream', 'resume', 'dynamicTools']), ownerKey: () => 'claude-owner', isReady: () => true,
    async startThread(p) { return { thread: { id: `claude-${++n}` }, cwd: p.cwd || '/x' } },
    async resumeThread(p) { return { thread: { id: p.threadId, turns: [] }, cwd: p.cwd } },
    async releaseThread() { return { status: 'unsubscribed' } },
    async startTurn(p) { calls.push(p); return { turn: { id: `claude-turn-${++turn}`, status: 'inProgress', items: [] } } },
    interruptTurn: async () => {}, respond: () => {}, subscribe: () => () => {}, dispose: async () => {},
  }
  const chat = new CodexChatRuntime({ engines: [codex, claude], profiles, store, emit: e => events.push(e) })
  chat.setConnection('claude', true)
  return { chat, calls, events, store }
}
const members = [{ kind: 'user', role: 'owner' }, ...['sol:솔빛', 'water:물결', 'moon:달빛'].map(s => ({ kind: 'agent', profileId: s.split(':')[0], label: s.split(':')[1], role: 'member' }))]
const withFlags = async (board, peers, fn) => {
  const prior = [process.env.EGDESK_CLAUDE_BOARD, process.env.EGDESK_CLAUDE_BOARD_PEERS]
  const set = (k, v) => { if (v == null) delete process.env[k]; else process.env[k] = v }
  set('EGDESK_CLAUDE_BOARD', board); set('EGDESK_CLAUDE_BOARD_PEERS', peers)
  try { return await fn() } finally { set('EGDESK_CLAUDE_BOARD', prior[0]); set('EGDESK_CLAUDE_BOARD_PEERS', prior[1]) }
}
const finish = async (h, row, text, status = 'completed') => {
  if (text) await h.chat.handleNotification({ method: 'item/completed', params: { threadId: row.conversationId, turnId: row.runId, item: { id: `a-${row.runId}`, type: 'agentMessage', phase: 'final_answer', text, completionConfirmed: true } } }, 'claude')
  await h.chat.handleNotification({ method: 'turn/completed', params: { threadId: row.conversationId, turn: { id: row.runId, status, items: [] } } }, 'claude')
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r))
}
const started = (h, profileId) => h.events.filter(e => e.event === 'run.started' && e.details?.board?.profileId === profileId)
const routed = h => h.store.listEvents('room-l').events.filter(e => e.event === 'board.routed')
const send = (h, message) => h.chat.sendBoard({ clientThreadId: 'room-l', engineId: 'claude', members, requestId: 'r1', message })

test('late member: its board.routed line is saved (the first line key was taken) and restore finds both members', async t => {
  await withFlags('on', 'on', async () => {
    const h = await harness(t)
    const out = await send(h, '@솔빛 @물결 의견')
    assert.deepEqual(out.recipients.map(r => r.status), ['started', 'deferred'])
    assert.equal(routed(h).length, 1)
    await finish(h, out.recipients[0], '솔빛 답')
    const lines = routed(h)
    assert.equal(lines.length, 2, 'the later start leaves its own line')
    assert.deepEqual(lines[1].details.recipients.map(r => [r.profileId, r.status]), [['water', 'started']])
    const restored = BoardThread.boardRoutedMembers(lines.map(l => ({ event: l.event, details: l.details })))
    assert.deepEqual([...restored.values()].map(m => m.profileId).sort(), ['sol', 'water'])
    // run.started of the later member carries what the room view needs
    const ev = started(h, 'water')[0]
    assert.ok(ev.requestId.startsWith('r1~') && ev.clientThreadId.startsWith('board-member:') && ev.conversationId && ev.runId && ev.details.board.roomClientThreadId === 'room-l')
  })
})

test('three members: each later start has its own saved line', async t => {
  await withFlags('on', 'on', async () => {
    const h = await harness(t)
    const out = await send(h, '@달빛 @솔빛 @물결')
    await finish(h, out.recipients[0], '달')
    const second = started(h, 'sol')[0]
    await finish(h, { conversationId: second.conversationId, runId: second.runId }, '솔')
    const lines = routed(h)
    assert.equal(lines.length, 3)
    assert.deepEqual(lines.slice(1).map(l => l.details.recipients[0].profileId), ['sol', 'water'])
  })
})

test('stop: the not-started member stays deferred with no late line', async t => {
  await withFlags('on', 'on', async () => {
    const h = await harness(t)
    const out = await send(h, '@솔빛 @물결')
    await h.chat.interrupt({ conversationId: out.recipients[0].conversationId, runId: out.recipients[0].runId })
    await finish(h, out.recipients[0], null, 'interrupted')
    assert.equal(routed(h).length, 1)
    assert.deepEqual(routed(h)[0].details.recipients.map(r => [r.profileId, r.status, r.code]), [['sol', 'started', null], ['water', 'deferred', 'BOARD_PEER_TURN_WAIT']])
  })
})

test('flag off: one board.routed line with the old key, no late lines', async t => {
  await withFlags('on', null, async () => {
    const h = await harness(t)
    await send(h, '@솔빛 @물결')
    const lines = routed(h)
    assert.equal(lines.length, 1)
    assert.equal(lines[0].eventKey ?? 'board-route:r1', 'board-route:r1')
  })
})

// Room view side (pure helpers the surface uses)
const bind = thread => thread.id
const route = { status: 'deferred', code: 'BOARD_PEER_TURN_WAIT', reason: 'mentioned', requestId: 'r1~abcd', at: 1 }
const room = { id: 'room-l', type: 'group', boardRoutes: { water: route, moon: { ...route, requestId: 'r1~ef01' } },
  boardSubmitNotice: { unknown: false, requestId: 'r1', text: '접수: 솔빛 · 보류: 물결, 달빛', groups: [['접수', ['솔빛']], ['보류', ['물결', '달빛']]] } }
const runStarted = (over = {}) => ({ event: 'run.started', requestId: 'r1~abcd', clientThreadId: 'board-member:9', conversationId: 'c2', runId: 'u2',
  details: { board: { profileId: 'water', label: '물결', reason: 'mentioned', roomClientThreadId: 'room-l' } }, ...over })

test('room view: a held member start is recognised only for its own held route', () => {
  const late = BoardThread.lateBoardMemberStart(runStarted(), [room], bind)
  assert.equal(late.room, room)
  assert.deepEqual([late.row.profileId, late.row.status, late.row.conversationId, late.row.runId, late.row.requestId], ['water', 'started', 'c2', 'u2', 'r1~abcd'])
  assert.equal(BoardThread.lateBoardMemberStart(runStarted({ requestId: 'r1~other' }), [room], bind), null, 'request must match the held route')
  assert.equal(BoardThread.lateBoardMemberStart(runStarted({ clientThreadId: 'room-l' }), [room], bind), null)
  assert.equal(BoardThread.lateBoardMemberStart(runStarted({ event: 'run.completed' }), [room], bind), null)
  const pressure = { ...room, boardRoutes: { water: { ...route, code: 'local-host-pressure' } } }
  assert.equal(BoardThread.lateBoardMemberStart(runStarted(), [pressure], bind), null, 'other deferral reasons are not started by a peer turn')
  assert.equal(BoardThread.lateBoardMemberStart(runStarted(), [{ ...room, boardRoutes: {} }], bind), null)
})

test('room view: the 보류 line shrinks per started member and disappears at the end', () => {
  const one = BoardThread.boardNoticeAfterLateStart(room.boardSubmitNotice, 'r1~abcd', '물결')
  assert.equal(one.text, '접수: 솔빛, 물결 · 보류: 달빛')
  const two = BoardThread.boardNoticeAfterLateStart(one, 'r1~ef01', '달빛')
  assert.equal(two, null)
  assert.equal(BoardThread.boardNoticeAfterLateStart(room.boardSubmitNotice, 'zzz~1', '물결'), room.boardSubmitNotice, 'another send leaves it')
  assert.equal(BoardThread.boardNoticeAfterLateStart(null, 'r1~abcd', '물결'), null)
  const stopped = room.boardSubmitNotice
  assert.equal(stopped.text, '접수: 솔빛 · 보류: 물결, 달빛', 'a stopped chain keeps the 보류 line')
})

test('room view: the member state of a held route reads 차례 대기, then 작업 중/완료 from the run', () => {
  assert.deepEqual(BoardThread.boardMemberState('water', { routes: room.boardRoutes }), { kind: 'waiting', label: '차례 대기' })
  assert.deepEqual(BoardThread.boardMemberState('water', { routes: { water: { ...route, status: 'started', code: null } } }), { kind: 'active', label: '작업 중' })
})

// Surface wiring: source checks and a fake-state run of acceptLateBoardMember
const surface = await readFile(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
test('surface: the late start is tried before an event is held, and the function runs on fake state', () => {
  assert.match(surface, /acceptLateBoardMember\(event\); \/\/ L124[^\n]*\n\s+if \(!ChatState\.canAdmitChatEvent\(protocol, state\.codex\.threads, event\)\) \{ boardEarlyEvents\.hold/)
  const start = surface.indexOf('    function acceptLateBoardMember(event) {')
  const end = surface.indexOf('    // One catalog read at a time', start)
  assert.ok(start > 0 && end > start)
  const registered = []
  const state = { codex: { threads: [{ ...room }], authStatus: null } }
  const updateThreadById = (id, fn) => { state.codex.threads = state.codex.threads.map(t => t.id === id ? fn(t) : t) }
  const fake = { registerChatRequest: (_p, req) => registered.push(req), acceptChatRequest: (_p, answer) => ({ ...answer }), clientThreadBinding: bind }
  const synced = []
  const factory = new Function('state', 'ChatState', 'BoardThread', 'protocol', 'codexProfileCatalog', 'updateThreadById', 'syncProtocolRun', `${surface.slice(start, end)}\nreturn acceptLateBoardMember;`)
  const accept = factory(state, fake, BoardThread, {}, { profiles: [] }, updateThreadById, r => synced.push(r))
  assert.equal(accept(runStarted()), true)
  assert.equal(registered[0].requestId, 'r1~abcd')
  assert.equal(registered[0].clientThreadId, 'board-member:9')
  const after = state.codex.threads[0]
  assert.equal(after.boardRoutes.water.status, 'started')
  assert.equal(after.boardRoutes.moon.status, 'deferred')
  assert.equal(after.boardSubmitNotice.text, '접수: 솔빛, 물결 · 보류: 달빛')
  assert.equal(synced.length, 1)
  assert.equal(synced[0].boardMember, true)
  assert.equal(accept(runStarted()), false, 'replay is not held-route anymore')
})
