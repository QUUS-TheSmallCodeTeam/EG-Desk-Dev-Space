import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as BA from '../overlay/resources/EGDeskBoardAgents.sys.mjs'
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as ThreadMembers from '../overlay/resources/EGDeskThreadMembers.sys.mjs'
import * as Forget from '../overlay/resources/EGDeskForgetQueue.sys.mjs'

const body = (agents) => ({ version: 1, agenda: { id: 'b1', title: 'A', ...(agents === undefined ? {} : { agents }) }, cards: [{ id: 'c' }] })

test('flag reads only the bridge capability, default off', () => {
  assert.equal(BA.boardAgentsEnabled(null), false)
  assert.equal(BA.boardAgentsEnabled({}), false)
  assert.equal(BA.boardAgentsEnabled({ capabilities: {} }), false)
  assert.equal(BA.boardAgentsEnabled({ capabilities: { boardAgents: 'on' } }), false)
  assert.equal(BA.boardAgentsEnabled({ capabilities: { boardAgents: true } }), true)
})

test('addAgent puts {profileId, scope:board}, keeps the rest, never mutates', () => {
  const b = body()
  const frozen = structuredClone(b)
  const r = BA.addAgent(b, 'p1')
  assert.equal(r.changed, true)
  assert.deepEqual(r.body.agenda.agents, [{ profileId: 'p1', scope: 'board' }])
  assert.deepEqual(r.body.cards, b.cards)
  assert.deepEqual(b, frozen)
})

test('same Agent is never added twice, other Agents are', () => {
  let r = BA.addAgent(body(), 'p1')
  const dup = BA.addAgent(r.body, 'p1')
  assert.equal(dup.changed, false); assert.equal(dup.reason, 'duplicate')
  assert.equal(dup.body, r.body)
  r = BA.addAgent(r.body, 'p2')
  assert.deepEqual(r.body.agenda.agents.map(a => a.profileId), ['p1', 'p2'])
})

test('invalid input is refused', () => {
  assert.equal(BA.addAgent(body(), '').reason, 'invalid')
  assert.equal(BA.addAgent(body(), 7).reason, 'invalid')
  assert.equal(BA.addAgent(body(), 'p', 'sideways').reason, 'invalid')
  assert.equal(BA.addAgent(null, 'p').reason, 'invalid')
  assert.equal(BA.addAgent({ cards: [] }, 'p').reason, 'invalid')
  assert.equal(BA.addAgent({ agenda: [] }, 'p').reason, 'invalid')
})

test('setAgentScope changes one Agent among four scopes only', () => {
  const start = BA.addAgent(BA.addAgent(body(), 'p1').body, 'p2').body
  for (const scope of ['up', 'down', 'tree']) {
    const r = BA.setAgentScope(start, 'p1', scope)
    assert.equal(r.changed, true)
    assert.deepEqual(r.body.agenda.agents, [{ profileId: 'p1', scope }, { profileId: 'p2', scope: 'board' }])
  }
  assert.equal(BA.setAgentScope(start, 'p1', 'board').reason, 'same')
  assert.equal(BA.setAgentScope(start, 'zz', 'up').reason, 'missing')
  assert.equal(BA.setAgentScope(start, 'p1', 'all').reason, 'invalid')
  assert.deepEqual(BA.BOARD_AGENT_SCOPES, ['board', 'up', 'down', 'tree'])
})

test('removeAgent takes one out and leaves the rest', () => {
  const start = BA.addAgent(BA.addAgent(body(), 'p1').body, 'p2').body
  const r = BA.removeAgent(start, 'p1')
  assert.deepEqual(r.body.agenda.agents, [{ profileId: 'p2', scope: 'board' }])
  assert.equal(BA.removeAgent(r.body, 'p1').reason, 'missing')
  assert.deepEqual(BA.removeAgent(r.body, 'p2').body.agenda.agents, [])
})

test('normalizeAgents repairs a stored list: duplicates, junk, missing scope', () => {
  assert.deepEqual(BA.normalizeAgents([{ profileId: 'a', scope: 'tree' }, { profileId: 'a', scope: 'up' }, null, { profileId: '' }, { profileId: 'b' }, { profileId: 'c', scope: 'x' }]),
    [{ profileId: 'a', scope: 'tree' }, { profileId: 'b', scope: 'board' }, { profileId: 'c', scope: 'board' }])
  assert.deepEqual(BA.normalizeAgents(undefined), [])
  assert.deepEqual(BA.agentsOf({}), [])
})

test('regionAtPoint: smallest containing region wins; none outside', () => {
  const regions = [
    { id: 'p', boardId: 'parent', x: 0, y: 0, width: 1000, height: 800 },
    { id: 'c', boardId: 'child', x: 100, y: 100, width: 300, height: 200 },
    { id: 'z', boardId: 'bad', x: 0, y: 0, width: 0, height: 10 },
  ]
  assert.equal(BA.regionAtPoint({ x: 150, y: 150 }, regions).boardId, 'child')
  assert.equal(BA.regionAtPoint({ x: 600, y: 600 }, regions).boardId, 'parent')
  assert.equal(BA.regionAtPoint({ x: 1500, y: 5 }, regions), null)
  assert.equal(BA.regionAtPoint({ x: NaN, y: 5 }, regions), null)
  assert.equal(BA.regionAtPoint({ x: 1, y: 1 }, []), null)
  assert.equal(BA.regionAtPoint({ x: 1, y: 1 }, null), null)
})

test('drag payload round trips and refuses foreign text', () => {
  assert.equal(BA.readDragPayload(BA.dragPayload('p1')), 'p1')
  assert.equal(BA.readDragPayload('hello'), null)
  assert.equal(BA.readDragPayload('{"kind":"other","profileId":"p"}'), null)
})

test('initial circle text', () => {
  assert.equal(BA.agentInitial('minsoo'), 'M')
  assert.equal(BA.agentInitial('  가나'), '가')
  assert.equal(BA.agentInitial(''), '?')
})

test('every new human-facing word is in BOARD_AGENT_TEXT and the four scopes are named', () => {
  assert.deepEqual(Object.keys(BA.BOARD_AGENT_TEXT.scopeLabels), BA.BOARD_AGENT_SCOPES)
  for (const value of [BA.BOARD_AGENT_TEXT.scopeMenuTitle, BA.BOARD_AGENT_TEXT.remove, BA.BOARD_AGENT_TEXT.ownerLabel]) assert.ok(value)
})

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const bridge = readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8')
const fnBody = (name) => { const at = surface.indexOf('function ' + name + '('); assert.ok(at > 0, name); return surface.slice(at, at + 1100) }

test('flag off: every surface entry point returns before it draws, saves or listens', () => {
  assert.match(surface, /EGDeskBoardAgents\.sys\.mjs/)
  assert.match(fnBody('boardAgentsOn'), /state\.codex\?\.boardAgentsUi === true/)
  assert.match(fnBody('buildBoardAgentRailStrip'), /if \(!boardAgentsOn\(\)\) return null;\s+installBoardAgentDrop\(\)/)
  assert.match(fnBody('commitBoardAgents'), /if \(!boardAgentsOn\(\)/)
  assert.match(fnBody('syncBoardRegionAgents'), /if \(!boardAgentsOn\(\)\) return;/)
  assert.match(fnBody('syncBoardRegionMarks'), /typeof boardAgentsOn === 'function' && boardAgentsOn\(\)\) syncBoardRegionAgents/)
  assert.match(fnBody('toggleBoardAgentMenu'), /!boardAgentsOn\(\)\) return null/)
  // listeners exist only inside installBoardAgentDrop, which only the flag-on rail strip calls, and each one re-checks the flag
  assert.equal((surface.match(/installBoardAgentDrop\(\)/g) || []).length, 2) // definition + the one call
  const drop = surface.slice(surface.indexOf('function installBoardAgentDrop'), surface.indexOf('function buildBoardAgentRailStrip'))
  assert.equal((drop.match(/if \(!boardAgentsOn\(\) \|\| !ours\(ev\)\) return;/g) || []).length, 2)
  // the owner row in the editor and detail view
  assert.equal((surface.match(/typeof boardAgentsOn === 'function' && boardAgentsOn\(\) \? /g) || []).length, 2)
})

test('flag off: the capability reaches the screen only from the bridge flag, off by default', () => {
  assert.match(bridge, /process\.env\.EGDESK_BOARD_AGENTS === 'on' \? \{ boardAgents: true \}/)
  assert.deepEqual(BA.BOARD_AGENTS_FLAG, 'EGDESK_BOARD_AGENTS')
  // the rail strip and the region circles are the only new UI; DM start is untouched
  assert.match(surface, /onclick: \(\) => openNewRoom\(\(\) => codexBridge\.createThread\('dm', \{ openConversation: true \}\)/)
})

test('placing an Agent uses the existing Board save path and leaves canvas edits unsaved', () => {
  const body = fnBody('commitBoardAgents') + surface.slice(surface.indexOf('function commitBoardAgents') + 700, surface.indexOf('function commitBoardAgents') + 1700)
  assert.match(body, /writeAgendaStoreAndSync\(store\)/)
  assert.match(body, /syncBoardToStore\(id, snapshot, meta\.title\)/)
  assert.doesNotMatch(body, /serializeAgendaSnapshot|saveCurrentAgendaState/)
})

test('fake Board store: drop twice, rescope, remove; saved shape is what the Desk store contract asks', () => {
  const saved = new Map()
  const saveBoard = (id, snap) => { const agents = snap.agenda.agents; assert.ok(Array.isArray(agents)); assert.equal(new Set(agents.map(a => a.profileId)).size, agents.length); for (const a of agents) assert.ok(BA.BOARD_AGENT_SCOPES.includes(a.scope)); saved.set(id, structuredClone(snap)) }
  let current = body()
  const apply = (r) => { if (r.changed) { current = r.body; saveBoard('b1', current) } return r }
  apply(BA.addAgent(current, 'p1')); apply(BA.addAgent(current, 'p1')); apply(BA.addAgent(current, 'p2'))
  assert.equal(saved.get('b1').agenda.agents.length, 2)
  apply(BA.setAgentScope(current, 'p2', 'tree'))
  assert.deepEqual(saved.get('b1').agenda.agents[1], { profileId: 'p2', scope: 'tree' })
  apply(BA.removeAgent(current, 'p1'))
  assert.deepEqual(saved.get('b1').agenda.agents, [{ profileId: 'p2', scope: 'tree' }])
  assert.equal(saved.get('b1').agenda.parentBoardId, undefined) // never invents a parent
})

// Exercise the surface's real room creation, optimistic bind, selection and emit-time
// normalization. Only the store response and unrelated presentation work are stubbed.
function boardRooms() {
  const section = (start, stop) => {
    const at = surface.indexOf(start), end = surface.indexOf(stop, at)
    assert.ok(at >= 0 && end > at, start)
    return surface.slice(at, end)
  }
  const codex = { threads: [{ id: 'dm', type: 'dm' }], activeThreadId: 'dm', threadNonce: 0,
    threadDrafts: {}, messageThreadMap: {}, hudView: 'conversation', boardThreadBindUi: true }
  const projections = {}
  for (const [id, lead] of [['A', 'a'], ['B', 'b'], ['C', 'a'], ['D', null]]) {
    projections[id] = { id, boardId: `board-${id}`, source: { agenda: { agents: lead ? [{ profileId: lead }] : [] } } }
  }
  const state = { codex, boards: { projections }, agenda: {} }
  const pending = [], reads = [], saves = [], noop = () => {}, identity = value => value
  const deletes = [], timers = [], stored = new Map()
  const prefs = {
    getStringPref: (key, fallback) => stored.get(key) ?? fallback, setStringPref: (key, value) => stored.set(key, value),
    prefHasUserValue: key => stored.has(key), clearUserPref: key => stored.delete(key),
  }
  const env = {
    ChromeUtils: { importESModule: () => Forget }, servicesRef: () => ({ prefs }),
    window: { setTimeout: (run, ms) => timers.push({ run, ms }), clearTimeout: noop },
    codexProfileCatalog: { status: 'ready', profiles: [{ id: 'p1', name: 'p1', lifecycle: 'active', activeRevision: 1, headRevision: 1 }] },
    state, BoardAgents: BA, BoardThread, ChatState, ThreadMembers, protocol: ChatState.createChatProtocolState(),
    fetchJson: (url, options) => new Promise((resolve, reject) => {
      const body = options?.body && JSON.parse(options.body)
      const queue = url === '/chat/conversation/forget' ? deletes
        : !body ? reads : Object.hasOwn(body, 'boardId') ? pending : saves
      queue.push({ resolve, reject, body, url })
    }),
    SELF_MEMBER: 'self', DEFAULT_CODEX_AGENT_PROFILE_ID: 'a', uniqueNames: names => [...new Set(names)],
    normalizeCodexAgentProfileId: identity, codexAgentProfile: () => ({}), buildThreadSubtitle: () => '',
    normalizeHudView: identity, normalizeChatRequestProjectDraft: identity, threadBusy: () => false,
    memoReadWatches: new Map(), coerceAgendaStore: () => ({ agendas: {} }), invalidateReviewContext: noop,
    syncViewportAgendaRail: noop, boardNotice: noop, refreshConversation: noop,
  }
  const go = new Function(...Object.keys(env), `
    ${section('  function createCodexThread(', '  function defaultCodexThreads(')}
    ${section('  function getCodexThreadById(', '  function withCodexThread(')}
    ${section('  const recentBoardProjectionIds', '  // ── Round i (L65)')}
    ${section('    const normalizeThreads =', '    // Set below, once the bridge request')}
    ${section('    const findThreadIndexById =', '    const findThreadIndexByConversationId =')}
    ${section('    const markThreadRead =', '    const appendMessageToThread =')}
    ${section('    let forgetQueueModule =', '    // The conversation on the screen was closed')}
    ${section('    const boardMembersChecked =', '    // CHAT-10: a /chat/board/send answer')}
    const emit = normalizeThreads
    state.codexBridge = {
      refreshRoomProjectDefault() {},
      ${section('      async bindBoard(threadId, boardId)', '      closeBoardMove(')}
      ${section('      selectThread(threadId, options = {})', '      toggleThreadPin(')}
      ${section('      createThread(type =', '      async refreshAuthStatus(')}
      ${section('      deleteThread(threadId) {', '      openFreshRoomAfterAccountHold(')}
      ${section('      setHudView(view) {', '      toggleThreadMenu(')}
    }
    return selectBoardProjection
  `)(...Object.values(env))
  const rooms = state.codexBridge
  const open = id => rooms.openBoardThreadFor(`board-${id}`, id)
  const create = async id => {
    go(id)
    const opened = open(id)
    pending.shift().resolve({})
    assert.equal(await opened, true)
    return codex.activeThreadId
  }
  const queued = () => Forget.parsePending(stored.get(Forget.FORGET_QUEUE_PREF))
  return { go, rooms, codex, open, create, pending, reads, saves, deletes, queued, timers, prefs, boards: state.boards }
}

test('real group bindings keep the same lead together, switch to B and respect explicit DM on reselect', async () => {
  const { go, create, codex, rooms, boards } = boardRooms()
  const b = await create('B'), a = await create('A')
  assert.equal(BoardThread.boundBoardId(codex.threads[0]), 'board-A')
  assert.equal(codex.threads[0].boardId, undefined)
  codex.threadDrafts = { [a]: 'draft-a', [b]: 'draft-b', dm: 'personal' }
  go('C')
  assert.equal(codex.activeThreadId, a)
  go('B')
  assert.deepEqual([codex.activeThreadId, codex.draft], [b, 'draft-b'])
  assert.equal(boards.lastAgentContinuity.previousBoardThreadRetainedOn, 'board-A')
  rooms.selectThread('dm')
  go('B')
  assert.deepEqual([codex.activeThreadId, codex.draft], ['dm', 'personal'])
  go('A')
  assert.deepEqual([codex.activeThreadId, codex.draft, codex.threads.length], [a, 'draft-a', 3])
})

test('unassigned board keeps a DM, not a foreign bound room; returning restores A', async () => {
  const { go, create, codex, boards } = boardRooms()
  const a = await create('A')
  go('D')
  assert.equal(boards.lastAgentContinuity.continuity, 'detach-board-thread')
  assert.equal(codex.activeThreadId, 'dm')
  go('A')
  assert.equal(codex.activeThreadId, a)
  go('B')
  assert.equal(codex.activeThreadId, 'dm')
  go('D')
  assert.equal(boards.lastAgentContinuity.continuity, 'keep-personal-agent')
  assert.equal(codex.activeThreadId, 'dm')
})

test('no DM: detach rather than selecting a foreign group matching B, then restore A', async () => {
  const { go, create, codex } = boardRooms()
  const a = await create('A')
  codex.threads = [codex.threads[0], { id: 'other', type: 'group', boundBoardId: 'board-C',
    boardId: 'board-B', profileEnabled: true, agentProfileId: 'b' }]
  go('B')
  assert.deepEqual([codex.activeThreadId, codex.hudView, codex.detachedBoardThread], [null, 'list', true])
  go('A')
  assert.equal(codex.activeThreadId, a)
  assert.equal(codex.threads.length, 2)
})

for (const target of ['B', 'dm']) {
  test(`late A bind cannot steal a newer ${target} selection`, async () => {
    const { go, rooms, open, codex, pending } = boardRooms()
    go('A')
    rooms.createThread('dm', { profileEnabled: true, agentProfileId: 'b' })
    const b = codex.activeThreadId
    const opening = open('A')
    if (target === 'B') go('B')
    else rooms.selectThread('dm')
    const expected = target === 'B' ? b : 'dm'
    assert.equal(codex.activeThreadId, expected)
    if (target === 'B') pending.shift().resolve({})
    else pending.shift().reject(new Error('offline'))
    await opening
    assert.equal(codex.activeThreadId, expected)
    assert.equal(BoardThread.boardThreadForBoard(codex.threads, 'board-A').type, 'group')
  })
}

test('out-of-order board binds preserve the latest room and never reopen a closed conversation', async () => {
  const { go, open, codex, pending } = boardRooms()
  go('A')
  const first = open('A')
  go('B')
  const second = open('B'), b = codex.activeThreadId
  codex.hudView = 'list'
  pending.pop().resolve({})
  await second
  pending.pop().resolve({})
  await first
  assert.deepEqual([codex.activeThreadId, codex.hudView, codex.threads.length], [b, 'list', 3])
})

test('first board selection isolates an already open group, even while its save is pending', async () => {
  const { go, open, codex, pending } = boardRooms()
  const opening = open('A')
  go('B')
  pending.shift().resolve({})
  await opening
  assert.equal(codex.activeThreadId, 'dm')
})

test('explicit B room on A survives A reselect, but is not a same-lead room on C', async () => {
  const { go, create, rooms, codex, boards } = boardRooms()
  const b = await create('B')
  await create('A')
  rooms.selectThread(b)
  go('A')
  assert.equal(codex.activeThreadId, b)
  go('C')
  assert.equal(codex.activeThreadId, 'dm')
  assert.equal(boards.lastAgentContinuity.previousBoardThreadRetainedOn, 'board-B')
})

test('switch uses newest live B binding; explicit unbind wins over a stale boardId', () => {
  const threads = [
    { id: 'a', type: 'group', boundBoardId: 'A' },
    { id: 'unbound', type: 'group', boundBoardId: null, boardId: 'B' },
    { id: 'old', type: 'group', boundBoardId: 'B', updatedAt: 10 },
    { id: 'archived', type: 'group', boundBoardId: 'B', archived: true, updatedAt: 30 },
    { id: 'new', type: 'group', boundBoardId: 'B', updatedAt: 20 },
    { id: 'dm', type: 'dm', agentProfileId: 'b' },
  ]
  const continuity = BA.resolveBoardSwitchAgentContinuity({ fromBoard: { id: 'A' }, toBoard: { id: 'B', leadAgentId: 'b' } })
  const plan = boardThreadBindUi => BA.planBoardSwitchThreadTransition({
    continuity, threads, activeThreadId: 'a', fromBoardId: 'A', toBoardId: 'B', boardThreadBindUi,
  })
  assert.equal(plan(true).targetThreadId, 'new')
  assert.equal(plan(false).targetThreadId, 'dm')
  threads.splice(2, 3)
  assert.equal(plan(true).targetThreadId, 'dm')
})

const tick = () => new Promise(resolve => setImmediate(resolve))
const emptyRoom = { boardId: null, members: [], saved: false, rosterSaved: false }

test('a live room still seeds its roster after navigating away, without replaying the selection', async () => {
  for (const target of ['C', 'list', 'dm', 'B']) {
    const { go, open, rooms, codex, pending, reads, saves } = boardRooms()
    go('A')
    const opening = open('A'), id = codex.activeThreadId
    if (target === 'list') rooms.setHudView('list')
    else if (target === 'dm') rooms.selectThread('dm')
    else go(target)
    const before = [codex.activeThreadId, codex.hudView]
    pending.shift().resolve({})
    await opening
    assert.equal(reads.length, 1, target)
    reads.shift().resolve({ ...emptyRoom, boardId: 'board-A' })
    await tick()
    assert.equal(saves.length, 1)
    assert.equal(saves[0].body.clientThreadId, id)
    assert.equal(saves[0].body.members.length, 2)
    saves.shift().resolve({})
    await tick()
    assert.deepEqual([codex.activeThreadId, codex.hudView], before)
  }
})

test('reopening during bind: a GET issued before the save cannot unbind A or create a duplicate', async () => {
  for (const readFirst of [true, false]) {
    const { go, open, codex, pending, reads, saves } = boardRooms()
    go('A')
    const first = open('A'), id = codex.activeThreadId
    await open('A')
    const read = reads.shift(), bind = pending.shift()
    if (readFirst) read.resolve(emptyRoom)
    else bind.resolve({})
    await tick()
    if (readFirst) bind.resolve({})
    else read.resolve(emptyRoom)
    await first
    await tick()
    assert.equal(BoardThread.boundBoardId(codex.threads[0]), 'board-A')
    assert.equal(saves.length, 1)
    saves.shift().resolve({})
    await open('A')
    assert.deepEqual([codex.activeThreadId, codex.threads.length, pending.length], [id, 2, 0])
    go('B')
    assert.notEqual(codex.activeThreadId, id)
  }
})

test('a late GET cannot undo a rebind or unbind, but still restores the saved roster', async () => {
  for (const next of ['board-B', null]) {
    const { create, rooms, codex, pending, reads } = boardRooms()
    const id = await create('A')
    const rebound = rooms.bindBoard(id, next)
    pending.shift().resolve({})
    await rebound
    reads.shift().resolve({ boardId: 'board-A', saved: true, rosterSaved: true, members: [] })
    await tick()
    assert.equal(BoardThread.boundBoardId(codex.threads[0]), next)
    assert.deepEqual(codex.threads[0].participants, [])
  }
})

test('a stale roster read cannot undo a local role change or reseed the old members', async () => {
  const { create, rooms, codex, reads, saves } = boardRooms()
  const id = await create('A')
  rooms.setThreadMemberRole(id, 'Codex', 'admin')
  saves.shift().resolve({})
  await tick()
  reads.shift().resolve({ boardId: 'board-A', saved: true, rosterSaved: true, members: [] })
  await tick()
  assert.equal(codex.threads[0].participantRoles.Codex, 'admin')
  assert.equal(saves.length, 0)
})

test('deleting the current B never falls back to foreign A or starts a new sync for deleted B', async () => {
  for (const before of [true, false]) {
    const { go, open, create, rooms, codex, pending, reads, saves } = boardRooms()
    await create('A')
    const readA = reads.shift()
    go('B')
    const opening = open('B'), id = codex.activeThreadId
    if (before) rooms.deleteThread(id, { confirmed: true })
    pending.shift().resolve({})
    await opening
    if (!before) {
      rooms.deleteThread(id, { confirmed: true })
      reads.shift().resolve(emptyRoom)
    }
    await tick()
    go('B')
    assert.equal(codex.activeThreadId, 'dm')
    assert.deepEqual([reads.length, saves.length], [0, 0])
    readA.resolve({ boardId: 'board-A', members: [], rosterSaved: true })
  }
})

test('serial binds for one room respect deletion; no queued write or roster read revives it', async () => {
  for (const deleted of [false, true]) {
    const { go, open, rooms, codex, pending, reads } = boardRooms()
    go('A')
    const opened = open('A'), id = codex.activeThreadId
    const first = pending.shift()
    const second = rooms.bindBoard(id, 'board-B')
    assert.equal(pending.length, 0)
    if (deleted) rooms.deleteThread(id, { confirmed: true })
    first.resolve({})
    await opened
    if (deleted) {
      assert.deepEqual([pending.length, reads.length], [0, 0])
      assert.equal(await second, false)
    } else {
      assert.equal(pending[0].body.boardId, 'board-B')
      pending.shift().resolve({})
      assert.equal(await second, true)
      reads.shift().resolve({ ...emptyRoom, boardId: 'board-A' })
      await tick()
      assert.equal(BoardThread.boundBoardId(codex.threads[0]), 'board-B')
    }
  }
})

test('an explicit re-open during bind is not replayed; failed roster save retries on next open', async () => {
  const { go, open, rooms, codex, pending, reads, saves } = boardRooms()
  go('A')
  const opening = open('A'), id = codex.activeThreadId
  await open('A')
  codex.threadMenu = { threadId: id }
  pending.shift().resolve({})
  await opening
  assert.equal(codex.threadMenu?.threadId, id)
  reads.shift().resolve(emptyRoom)
  await tick()
  saves.shift().reject(new Error('offline'))
  await tick()
  rooms.selectThread('dm')
  await open('A')
  assert.equal(saves[0].body.clientThreadId, id)
  assert.equal(saves[0].body.members.length, 2)
  saves.shift().resolve({})
  await tick()
  assert.equal(codex.activeThreadId, id)
})

test('deleting B with only foreign A left detaches until A is chosen', async () => {
  const { go, create, rooms, codex } = boardRooms()
  const a = await create('A'), b = await create('B')
  rooms.deleteThread('dm', { confirmed: true })
  rooms.deleteThread(b, { confirmed: true })
  assert.deepEqual([codex.activeThreadId, codex.hudView, codex.detachedBoardThread], [null, 'list', true])
  go('A')
  assert.equal(codex.activeThreadId, a)
})

test('binding off: old member reads cannot undo role changes or removals; no board request is enabled', async () => {
  for (const remove of [false, true]) for (const readFirst of [false, true]) {
    const { rooms, codex, reads, saves, pending, open } = boardRooms()
    codex.boardThreadBindUi = false
    rooms.createThread('group')
    const id = codex.activeThreadId
    rooms.inviteToThread(id, 'agent:p1')
    saves.shift().resolve({})
    await tick()
    const members = BoardThread.boardStoreMembers(codex.threads[0], { selfName: 'self' })
    assert.equal(members.length, 3)
    rooms.selectThread(id)
    if (remove) rooms.removeFromThread(id, 'Codex')
    else rooms.setThreadMemberRole(id, 'Codex', 'admin')
    const read = () => reads.shift().resolve({ members, saved: true, boardId: 'board-A' })
    const save = () => saves.shift().resolve({})
    assert.equal(Object.hasOwn(saves[0].body, 'boardId'), false)
    if (readFirst) read(); else save()
    await tick()
    if (readFirst) save(); else read()
    await tick()
    assert.equal(codex.threads[0].participantRoles.Codex, remove ? undefined : 'admin')
    assert.equal(BoardThread.boundBoardId(codex.threads[0]), null)
    assert.equal(await rooms.bindBoard(id, 'board-A'), false)
    assert.equal(await open('A'), false)
    assert.equal(pending.length, 0)
  }
})

test('forget persists immediately but sends once after both pending writes, preserving FIFO and retry', async () => {
  for (const failBind of [true, false]) {
    const { rooms, codex, pending, saves, deletes, queued, timers } = boardRooms()
    rooms.createThread('group')
    const id = codex.activeThreadId
    const binding = rooms.bindBoard(id, 'board-A')
    rooms.setThreadMemberRole(id, 'Codex', 'admin')
    rooms.createThread('dm')
    const other = codex.activeThreadId
    rooms.deleteThread(id, { confirmed: true })
    rooms.deleteThread(other, { confirmed: true })
    assert.equal(codex.activeThreadId, 'dm')
    assert.deepEqual(queued(), [id, other])
    assert.equal(deletes.length, 0)
    if (failBind) pending.shift().reject(new Error('offline'))
    else saves.shift().reject(new Error('offline'))
    await tick()
    assert.equal(deletes.length, 0)
    if (failBind) saves.shift().resolve({})
    else pending.shift().resolve({})
    await binding
    await tick()
    assert.deepEqual(deletes.map(x => x.body.clientThreadId), [id])
    deletes.shift().reject(Object.assign(new Error('offline'), { status: 503 }))
    await tick()
    assert.deepEqual(queued(), [id, other])
    assert.equal(timers[0].ms, 1000)
    timers.shift().run()
    await tick()
    assert.deepEqual(deletes.map(x => x.body.clientThreadId), [id])
    deletes.shift().resolve({})
    await tick()
    assert.deepEqual(queued(), [other])
    assert.deepEqual(deletes.map(x => x.body.clientThreadId), [other])
    deletes.shift().resolve({})
    await tick()
    assert.deepEqual(queued(), [])
  }
})

// Run the actual delete method with a synchronous queue admission boundary.
function deletionFixture(type, enqueue) {
  const room = { id: 'room', type, clientBindingId: 'binding' }
  const codex = { threads: [room, { id: 'other', type: 'dm' }], activeThreadId: 'room', draft: 'unsent',
    threadDrafts: { room: 'unsent', other: 'next' }, messageThreadMap: { m: 'room', n: 'other' },
    conversationId: 'conversation', threadMenu: { threadId: 'room' }, memberMenu: { threadId: 'room' } }
  const write = Promise.withResolvers(), member = Promise.withResolvers()
  const writes = { binding: { pending: write.promise }, members: { pending: member.promise } }
  const checked = new Set(['room']), unsaved = new Set(['room']), bind = new Set(['room'])
  const waits = new Map(), rooms = new Map([['room', writes]]), calls = [], effects = [], errors = []
  const env = {
    state: { codex }, ChatState, BoardAgents: BA, boardRoomWrites: rooms, boardForgetWaits: waits,
    boardMembersChecked: checked, boardMembersUnsaved: unsaved, boardBindUnsaved: bind,
    getCodexThreadById: (c, id) => c.threads.find(t => t.id === id),
    getActiveCodexThread: c => c.threads.find(t => t.id === c.activeThreadId),
    getCodexThreadDraft: (c, id) => c.threadDrafts[id],
    ForgetQueue: () => ({ enqueue(id) {
      calls.push({ id, wait: waits.get(id), visible: codex.threads.includes(room), quiet: effects.length })
      return enqueue(id, waits)
    }, pending: () => [] }),
    update: patch => errors.push(patch.error), quietSuggestRetryCancelThread: id => effects.push(id),
    boardDoneNotice: text => effects.push(text), emit: () => effects.push('emit'),
  }
  const start = surface.indexOf('      deleteThread(threadId) {')
  const method = surface.slice(start, surface.indexOf('      openFreshRoomAfterAccountHold(', start))
  const api = new Function(...Object.keys(env), `return ({${method}})`)(...Object.values(env))
  return { remove: () => api.deleteThread('room', { confirmed: true }), codex, rooms, writes, waits,
    removeOther: () => api.deleteThread('other', { confirmed: true }),
    sets: [checked, unsaved, bind], calls, effects, errors, write, member }
}

for (const reason of ['full', 'exception']) {
  test(`forget admission ${reason} keeps the room and drafts, and cannot arm a late delete`, async () => {
    for (const type of ['dm', 'group']) {
      const f = deletionFixture(type, () => { if (reason === 'exception') throw Error('unavailable'); return false })
      const before = structuredClone(f.codex), prior = Promise.resolve()
      f.waits.set('binding', prior)
      f.remove()
      assert.deepEqual(f.codex, before); assert.deepEqual(f.effects, [])
      assert.deepEqual(f.errors, ['대화방을 삭제하지 못했습니다.'])
      assert.equal(f.rooms.get('room'), f.writes); assert.ok(f.sets.every(set => set.has('room')))
      assert.equal(f.waits.get('binding'), prior)
      assert.deepEqual(f.calls.map(c => [c.id, c.visible, c.quiet]), [['binding', true, 0]])
      if (type === 'group') assert.notEqual(f.calls[0].wait, prior)
      f.write.resolve(); f.member.resolve(); await tick()
      assert.equal(f.calls.length, 1); assert.equal(f.waits.get('binding'), prior)
    }
  })
}

test('admitted forget waits for both writes and only its own wait can requeue a completed request', async () => {
  for (const replace of [true, false]) {
    const f = deletionFixture('group', () => true)
    f.remove(); f.remove()
    assert.deepEqual(f.calls.map(c => [c.id, c.visible, c.quiet]), [['binding', true, 0]])
    assert.equal(f.calls[0].wait, f.waits.get('binding')); assert.ok(f.calls[0].wait)
    assert.deepEqual(f.effects, ['room', '대화방을 삭제했습니다.', 'emit']); assert.deepEqual(f.errors, [])
    assert.equal(f.rooms.size, 0); assert.ok(f.sets.every(set => !set.has('room')))
    assert.equal(f.codex.activeThreadId, 'other'); assert.equal(f.codex.draft, 'next')
    assert.deepEqual(f.codex.threadDrafts, { other: 'next' }); assert.deepEqual(f.codex.messageThreadMap, { n: 'other' })
    const newer = Promise.resolve()
    if (replace) f.waits.set('binding', newer)
    f.write.reject(Error('offline')); await tick(); assert.equal(f.calls.length, 1)
    f.member.resolve(); await tick()
    assert.deepEqual(f.calls.map(c => c.id), replace ? ['binding'] : ['binding', 'binding'])
    assert.equal(f.waits.get('binding'), replace ? newer : undefined)
  }
})

test('retrying an admission failure clears only the deletion error and accepts a legacy void return', () => {
  for (const unrelated of [false, true]) {
    let full = true
    const f = deletionFixture('dm', () => { if (full) return false })
    f.remove()
    assert.equal(f.errors.length, 1)
    f.codex.error = unrelated ? 'other' : f.errors[0]
    full = false
    f.remove()
    assert.equal(f.codex.error, unrelated ? 'other' : null)
    assert.equal(f.codex.activeThreadId, 'other')
    assert.deepEqual(f.effects, ['room', '대화방을 삭제했습니다.', 'emit'])
  }
})

for (const hook of ['save', 'send']) for (const nested of ['same', 'last']) {
  test(`a reentrant ${hook} cannot delete the ${nested} room during admission`, async () => {
    let ids = [], entered = false
    const sent = []
    const reenter = phase => {
      if (entered || phase !== hook) return
      entered = true
      if (nested === 'same') f.remove()
      else f.removeOther()
    }
    const q = Forget.createForgetQueue({
      load: () => ids,
      save(list) { ids = [...list]; reenter('save') },
      send(id) { sent.push(id); reenter('send') },
    })
    const f = deletionFixture('dm', id => q.enqueue(id))
    f.remove()
    await tick()
    assert.equal(entered, true)
    assert.deepEqual(f.calls.map(row => row.id), ['binding'])
    assert.deepEqual(sent, ['binding']); assert.deepEqual(ids, [])
    assert.deepEqual(f.effects, ['room', '대화방을 삭제했습니다.', 'emit'])
    assert.deepEqual(f.codex.threads.map(t => t.id), ['other'])
    assert.deepEqual(f.codex.threadDrafts, { other: 'next' })
    assert.deepEqual(f.codex.messageThreadMap, { n: 'other' })
    assert.equal(f.codex.activeThreadId, 'other'); assert.equal(f.codex.draft, 'next')
  })
}

test('a reentrant roster save cannot race forget past the pending board binding', async () => {
  const { rooms, codex, prefs, pending, saves, deletes, queued } = boardRooms()
  rooms.createThread('group')
  const id = codex.activeThreadId
  const binding = rooms.bindBoard(id, 'board-A')
  const store = prefs.setStringPref
  let entered = false
  prefs.setStringPref = (key, value) => {
    store(key, value)
    if (entered) return
    entered = true
    rooms.setThreadMemberRole(id, 'Codex', 'admin')
  }
  rooms.deleteThread(id, { confirmed: true })
  assert.ok(entered); assert.deepEqual(queued(), [id]); assert.equal(deletes.length, 0)
  pending.shift().resolve({})
  await binding; await tick()
  assert.equal(saves.length, 0)
  assert.deepEqual(deletes.map(row => row.body.clientThreadId), [id])
  deletes.shift().resolve({}); await tick()
  assert.deepEqual(queued(), [])
})

test('a second accepted delete never selects a room still in admission', () => {
  let selected
  const f = deletionFixture('dm', id => {
    if (id === 'binding') { f.removeOther(); selected = f.codex.activeThreadId }
    return true
  })
  f.codex.threads.push({ id: 'third', type: 'dm' })
  f.codex.activeThreadId = 'other'
  f.codex.threadDrafts.third = 'kept'
  f.remove()
  assert.deepEqual(f.calls.map(row => row.id), ['binding', 'other'])
  assert.equal(selected, 'third'); assert.equal(f.codex.activeThreadId, 'third')
  assert.deepEqual(f.codex.threadDrafts, { third: 'kept' })
})

test('only the rejected room can clear its admission error by retrying', () => {
  let reject = true
  const f = deletionFixture('dm', id => {
    if (id === 'binding') { f.removeOther(); f.codex.error = f.errors[0] }
    return id !== 'other' || !reject
  })
  f.codex.threads.push({ id: 'third', type: 'dm' })
  f.remove()
  assert.equal(f.codex.error, '대화방을 삭제하지 못했습니다.')
  assert.equal(f.codex.threadDrafts.other, 'next')
  reject = false
  f.removeOther()
  assert.equal(f.codex.error, null)
  assert.equal(f.codex.activeThreadId, 'third')
})
