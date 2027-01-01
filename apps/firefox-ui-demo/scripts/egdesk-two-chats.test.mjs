// More than one conversation on the Desk. Production Surface pieces run in a vm: the Chat cards and their rooms, laying a room from the list, the head of
// emit(), selectThread/setHudView/setDraft, the composer's owner and the refusal at the head of sendMessage, and the watcher that closes a left conversation.
// The cards themselves are small stand-ins: what they draw is only noted. No engine is asked anything.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs'
import * as AgentTalkStream from '../overlay/resources/EGDeskAgentTalkStream.sys.mjs'

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
function section(from, to) {
  const a = surface.indexOf(from), b = surface.indexOf(to, a + from.length)
  assert.ok(a >= 0 && b > a, 'Surface section: ' + from)
  return surface.slice(a, b)
}
const room = (id, extra = {}) => ({ id, type: 'dm', title: id, messages: [], unreadCount: 0, conversationId: `conv-${id}`, clientThreadId: id, ...extra })
const plain = value => JSON.parse(JSON.stringify(value ?? null))

function desk(ids = ['a', 'b', 'c'], given = {}) {
  const cards = new Map(), listeners = new Map(), timers = [], calls = [], sent = [], refused = [], reread = [], steps = [], stopped = []
  const state = { hudOpen: false, hudApp: null, agenda: {}, codex: { threads: ids.map(id => room(id)), activeThreadId: 'a', hudView: 'conversation', chatCardEntityId: null, chatDockMode: 'canvas',
    threadDrafts: {}, threadDraftRevisions: {}, messageThreadMap: {}, threadNonce: 0, activityRoomGeneration: 0, conversationId: null, draft: '' } }
  const add = (map, type, fn) => map.set(type, [...(map.get(type) || []), fn])
  const document = { activeElement: null, getElementById: id => cards.get(id) || null, querySelectorAll: q => (q === '.egd-chat-card' ? [...cards.values()] : []) }
  const window = { innerWidth: 1000, innerHeight: 800, confirm: () => true, addEventListener: (type, fn) => add(listeners, type, fn), removeEventListener: (type, fn) => listeners.set(type, (listeners.get(type) || []).filter(f => f !== fn)),
    setTimeout: (fn) => { const timer = { fn }; timers.push(timer); return timer }, clearTimeout: (timer) => { const i = timers.indexOf(timer); if (i >= 0) timers.splice(i, 1) }, getSelection: () => null }
  let seq = 0, made = 0
  // The one Chat window, reduced to what these rules touch. Its composer keeps the owner it was drawn with, as in mountCodexHUD.
  const paper = () => {
    const own = new Map(), body = { closest: () => card }, id = `egd-chat-card-${++seq}`
    const input = { value: '', disabled: false, matches: () => true, contains: node => node === input, focus() { document.activeElement = input }, setSelectionRange() {} }
    const card = { id, isConnected: true, hidden: false, style: { zIndex: '1' }, dataset: {}, drawn: [], body, input,
      classList: { contains: name => name === 'egd-chat-card' }, contains: node => node === input || node === card,
      addEventListener: (type, fn) => add(own, type, fn), querySelector: q => (q === '.egd-codex-input' ? input : q === '.egd-chat-card-body' ? body : q === '.egd-codex-messages' ? card.log || null : null), closest: () => card, getBoundingClientRect: () => ({ left: 100, top: 100, right: 500, bottom: 700, width: 400 }),
      press(type, extra = {}) { for (const fn of own.get(type) || []) fn({ type, target: input, button: 0, clientX: 5, clientY: 5, ...extra }) } }
    cards.set(id, card)
    return card
  }
  // The Mac's clock can be set back; the time that has passed cannot.
  const passed = () => w.clock ?? Date.now(), Clock = class extends Date { static now() { return passed() - (w.setBack || 0) } }
  const sandbox = { state, ChatState, InputContext, console, Date: Clock, performance: { now: passed }, window, document, sent, refused, SELF_MEMBER: '나', cardZ: 10, paper, reread, heldAnswersOnWay: new Set(),
    fetchJson: async (path, options = {}) => { calls.push([path, JSON.parse(options.body || 'null')]); return { accepted: true } },
    normalizeThreads: () => { if (!state.codex.threads.some(t => t.id === state.codex.activeThreadId)) state.codex.activeThreadId = state.codex.threads[0]?.id || null; state.codex.draft = state.codex.threadDrafts[state.codex.activeThreadId] || '' },
    findThreadIndexById: id => state.codex.threads.findIndex(t => t.id === id), memoReadWatches: new Map(), observeMemoReadWatch() {}, markUserMessagesReadBy() {},
    watchMemoRead: () => ({ current: () => true, release() {} }), liveManualSendOwners: new Set(), scheduleDeskSessionSave() {}, threadBusy: t => t?.busy === true, protocol: { runs: {}, requests: {} }, bridgeErrorText: () => '',
    epochScope: { begin: () => ({}), valid: () => true, finish() {} }, revokeBrowserToolRunImmediately: run => stopped.push(run.runId), stopped,
    refreshConversation: async t => { reread.push(t.id) }, ensureNativeReadyForSend: async () => null, syncBoardMembers: async () => {}, update() {},
    createCodexThread: (type, title, _, extra) => room(`new-${++made}`, { type, title, conversationId: null, ...extra }), chatRoomProjectState: t => t?.project || null,
    resolveBesideOpenerPlacement: (kind, card) => ({ beside: card.id }), resolveCanvasCardPlacement: () => ({ beside: null }), ForgetQueue: () => ({}),
    toggleHUD: () => { state.hudOpen = false; state.hudApp = null }, setActiveEntity: card => { state.activeEntityId = card?.id || null }, transitionFocusForTargetCard: () => false,
    revealOpenCanvasCard: card => steps.push(`shown ${card.id}`), isCardFullscreen: card => card.enlarged === true, sideDockInstance: { isPinned: card => card.docked === true }, answerDropPlacement: hand => ({ x: hand.clientX, y: hand.clientY }),
    reopenOpened: () => id => steps.push(`one step ${id}`), bringCardToDrop: card => steps.push(`moved ${card.id}`), restoreChatCardThreadBinding: b => { state.codex.activeThreadId = b.clientThreadId }, ...given }
  const api = vm.runInNewContext([
    section('  function getCodexThreadById(', '  function withCodexThread('),
    section('  function normalizeHudView(', '  function codexRoleLabel('),
    section('  // ---- more than one conversation on the Desk ----', '  function spawnCodexChatCard('),
    section('  function layRoomOnDesk(', '  // Cycle 8. A newer version'),
    section('    // Set below, once the bridge request helper exists', '      const deltaMeta = state?.codex?._activeDeltaEvent'),
    '  for (const draw of [...draws]) draw(); if (chatCardArrived) showArrivedChatCard(); }; const draws = new Set();',
    section('    const markThreadRead = (threadId) => {', '    const resetThreadConversations ='),
    section('    let openConversation = null;', '    // CHAT-10: a Board Thread\'s members live in the chat store'),
    `function spawnCodexChatCard(x, y, options = {}) {
      ${section('    const existing = state.codex.chatCardEntityId ?', '    const id = `egd-chat-card-')}
      const card = paper(); card.place = options.workPlacement || null;
      ${section("    if (typeof bindChatCardHand === 'function') {\n      const id", '    if (state.codexBridge) {\n      const codexBridge = typeof chatCardBridge')}
      const codexBridge = chatCardBridge(card, state.codexBridge); card.bridge = codexBridge;
      card.off = codexBridge.subscribe(codex => { card.view = codex; card.drawn.push([codex.activeThreadId, codex.hudView, codex.draft]); card.input.value = codex.draft;
        // Drawn whole, the log is a new one. Words are written on in the one that is there; so is a line, on a card that can.
        if (state.codex._deltaEmitBatch?.requiresFullRender !== false && !(state.codex._lifecycleEmitMeta && card.addsLines)) card.log = {};
        card.body._codexManualSendOwner = codexBridge.captureManualSendOwner(codex.activeThreadId); });
      state.codex.chatDockMode = 'canvas'; state.codex.chatCardEntityId = card.id; return card; }`,
    `state.codexBridge = { emit, refreshRoomProjectDefault: async () => null, subscribe(fn) { draws.add(fn); fn(state.codex); return () => draws.delete(fn); },
      async sendMessage(options) { ${section('        const pressed = options.pressed || null, held', '        const sendOwnerWatch =')} sent.push(held ? [activeThread.id, activeThread.conversationId, held.askId, held.decision] : [activeThread.id, getCodexThreadDraft(state.codex, activeThread.id)]); return { accepted: true } },`,
    section('      setDraft(draft, threadId = state.codex.activeThreadId) {', '      createProjectScope(threadId) {'),
    section('      addInputSources(threadId, sources', '      // CTX-03 '),
    'cardsForNewThread: () => [], toggleInviteMenu() {},', section("      createThread(type = 'dm', options = {}) {", '      setThreadMemberRole('),
    section('      setHudView(view) {', '      toggleThreadMenu(threadId, anchorEl = null) {'),
    section('      async answerHeldAsk(', '      async replyApproval('),
    section('      async replyApproval(', '      async replyUserInput('), section('      async interrupt(threadId', '      subscribe(listener) {'),
    section('      // What a composer of this room may do now', '      toggleThreadPin(threadId) {'),
    '};',
    '({ bridge: state.codexBridge, chatEventMayWait, spawnCodexChatCard, layRoomOnDesk, writeInChatCard, chatCardShowing, chatCardRoom, chatCardClosed, restoreChatCard, settleChatCards, writtenChatCard })',
  ].join('\n'), sandbox, { filename: 'eg-desk-surface.uc.js (two chats)' })
  const w = { ...api, state, cards, calls, stopped, runs: sandbox.protocol.runs, protocol: sandbox.protocol, sent, refused, reread, steps, document,
    flush() { for (const timer of timers.splice(0)) timer.fn() },
    // Cards that waited together are drawn one after another: every turn is let by.
    turns() { for (let i = 0; i < 4; i += 1) { w.flush(); w.clock += 60 } },
    up(extra = {}) { for (const fn of listeners.get('pointerup') || []) fn({ type: 'pointerup', clientX: 5, clientY: 5, ...extra }) },
    key() { for (const fn of listeners.get('keydown') || []) fn({ type: 'keydown' }) },
    // A press as the Desk gives it: down, up, click, and only then what was put off.
    click(card, act = null, target = card.input) { card.press('pointerdown', { target }); card.press('mousedown', { target }); w.up(); card.press('click', { target }); act?.(); w.flush() },
    type(card, text) { card.input.value = text; card.bridge.setDraft(text, card.body._codexManualSendOwner.threadId) },
    // Send, or Enter: the owner is the one its composer was drawn with.
    send(card) { return card.bridge.sendMessage({ manualOwner: card.body._codexManualSendOwner, onBlocked: why => refused.push(why) }) },
    list(card) { w.click(card, () => api.bridge.setHudView('list')) },
    lay(card, id, at = 300) { w.list(card); return api.layRoomOnDesk(() => { api.bridge.selectThread(id, { openConversation: true }); return id }, { clientX: at, clientY: 100 }, id, card.body) },
    rooms: () => [...cards.values()].map(card => { const { id, view } = api.chatCardRoom(card); return `${id}${view === 'list' ? ' list' : ''}` }),
    close(card) { card._egdClosed = true; card.off(); card.isConnected = false; cards.delete(card.id); if (state.codex.chatCardEntityId === card.id) state.codex.chatCardEntityId = null; api.chatCardClosed(card) } }
  w.first = api.spawnCodexChatCard()
  return w
}
const lay = (w, card, id, at) => w.lay(card, id, at)

test('a room laid from the list gets a card of its own; the conversation before it stays where it was', () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b', 300)
  assert.notEqual(b, a); assert.deepEqual(plain(b.place), { x: 300, y: 100 })
  assert.deepEqual(w.rooms(), ['a', 'b']); assert.equal(w.writtenChatCard(), b)
  assert.deepEqual(w.steps, [`one step ${b.id}`], 'one ⌘Z takes the new card away; nothing else was moved')
  const c = lay(w, a, 'c', 500); assert.deepEqual(w.rooms(), ['a', 'b', 'c']); assert.equal(w.writtenChatCard(), c)
  assert.deepEqual(plain(a.drawn.at(-1)).slice(0, 2), ['a', 'conversation']); assert.deepEqual(plain(b.drawn.at(-1)).slice(0, 2), ['b', 'conversation'])
})

test('the same room laid, or opened from anywhere else, goes to the card it lies on', () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b'); w.steps.length = 0
  assert.equal(lay(w, a, 'b'), b); assert.equal(w.cards.size, 2); assert.deepEqual(w.rooms(), ['a', 'b']); assert.deepEqual(w.steps, [`shown ${b.id}`])
  w.bridge.selectThread('a', { openConversation: true }); assert.equal(w.writtenChatCard(), a); assert.equal(w.document.activeElement, a.input)
  w.list(a); w.bridge.selectThread('b', { openConversation: true }); assert.equal(w.writtenChatCard(), b); assert.deepEqual(w.rooms(), ['a', 'b'], 'the card the list was over shows its own conversation again')
  w.list(a); w.click(a, () => w.bridge.selectThread('c', { openConversation: true })); assert.deepEqual(w.rooms(), ['c', 'b'], 'a room that lies nowhere opens in the card, as ever')
})

test('laid from its own list, a room brings its card to the hand as before', () => {
  const w = desk(), a = w.first; assert.equal(lay(w, a, 'a'), a); assert.equal(w.cards.size, 1); assert.deepEqual(w.steps, [`moved ${a.id}`])
})

test('send: the words go to the room of the card they are on, at the very press that changes the card', async () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b')
  w.type(b, '둘째'); w.click(a); w.type(a, '첫째')
  let going; w.click(b, () => { going = w.send(b) }); await going
  w.click(a, () => { going = w.send(a) }); await going
  a.press('focusin'); await w.send(a)
  b.press('focusin'); b.press('keydown', { key: 'Enter' }); await w.send(b); w.flush()
  assert.deepEqual(plain(w.sent), [['b', '둘째'], ['a', '첫째'], ['a', '첫째'], ['b', '둘째']]); assert.deepEqual(w.refused, [])
  assert.deepEqual(plain(w.state.codex.threadDrafts), { b: '둘째', a: '첫째' })
})

test('two conversations each wait for a yes: a press in a card answers its own conversation only', async () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b'), protocol = w.protocol
  Object.assign(protocol, { streamGeneration: 1, streams: { s: { generation: 1 } } })
  for (const id of ['a', 'b']) w.runs[id] = { runId: `run-${id}`, conversationId: `conv-${id}`, clientThreadId: id, localThreadId: id, streamId: 's', status: 'completed', heldAsk: { askId: `held-${id}`, state: 'waiting', kind: 'command', text: 'git push --force', whole: true } }
  // What the button in a card's talk gives: the room it was drawn for, and the question it stands under.
  const press = (card, id, extra = {}) => { let going; w.click(card, () => { going = card.bridge.answerHeldAsk({ threadId: id, conversationId: `conv-${id}`, askId: `held-${id}`, decision: 'accept', words: '이번만 허용', ...extra }) }); return going }
  w.type(b, '쓰던 글'); await press(a, 'a')
  assert.deepEqual(plain(w.sent), [['a', 'conv-a', 'held-a', 'accept']]); await press(b, 'b', { decision: 'decline' })
  assert.deepEqual(plain(w.sent.at(-1)), ['b', 'conv-b', 'held-b', 'decline']); assert.equal(w.state.codex.threadDrafts.b, '쓰던 글', 'what was being written stays')
  w.sent.length = 0; await press(a, 'a', { askId: 'held-b' }); await press(a, 'a', { conversationId: 'conv-b' }); await press(b, 'a')
  assert.deepEqual(plain(w.sent), [], 'the question of another conversation is never answered from here')
})

test('send: when the room worked in changes between the press and the send, nothing goes to the other room', async () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b'); w.type(b, '둘째')
  const held = b.body._codexManualSendOwner
  w.bridge.selectThread('a', { openConversation: true }) // from somewhere else, while the hand is on b's button
  await b.bridge.sendMessage({ manualOwner: held, onBlocked: why => w.refused.push(why) })
  assert.deepEqual([w.sent, w.refused], [[], ['stale-owner']])
  // Every order of two presses, with the send at each point: never a room other than the composer's own.
  for (const order of [[a, b], [b, a], [a, a], [b, b]]) for (const at of ['down', 'up', 'click', 'after']) {
    w.sent.length = 0
    const [first, second] = order; w.click(first)
    second.press('pointerdown'); if (at === 'down') await w.send(first), await w.send(second)
    w.up(); if (at === 'up') await w.send(first), await w.send(second)
    second.press('click'); if (at === 'click') await w.send(first), await w.send(second)
    w.flush(); if (at === 'after') await w.send(first), await w.send(second)
    const own = second === a ? 'a' : 'b'; assert.ok(w.sent.length >= 1 && w.sent.every(([id]) => id === own), `${at}: ${JSON.stringify(w.sent)}`)
  }
})

test('the composer of a card is brought up to date only for its own room and the same conversation', async () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b')
  w.state.codex.threads = w.state.codex.threads.map(t => (t.id === 'a' ? { ...t, clientThreadId: 'a2' } : t)) // the room's binding was replaced meanwhile
  a.press('pointerdown'); const owner = a.body._codexManualSendOwner
  if (owner.binding !== ChatState.clientThreadBinding(w.state.codex.threads[0])) { await w.send(a); assert.deepEqual([w.sent, w.refused], [[], ['stale-owner']]) }
  assert.equal(w.writtenChatCard(), a); assert.ok(b)
})

test('a card not written in is not drawn under the hand, and nothing its drawing sets is kept', () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b'), n = a.drawn.length
  a.press('pointerdown'); w.bridge.emit(); assert.equal(a.drawn.length, n); assert.equal(w.writtenChatCard(), a)
  w.up(); a.press('click'); assert.equal(a.drawn.length, n); w.flush(); assert.equal(a.drawn.length, n + 1)
  b.view.error = 'x'; assert.equal(w.state.codex.error, undefined)
  w.state.codex.threadMenu = { threadId: 'a' }; assert.equal(b.view.threadMenu, null); assert.deepEqual(plain(a.view.threadMenu), { threadId: 'a' })
  w.state.codex.threads = w.state.codex.threads.map(t => ({ ...t, busy: t.id === 'b' })); assert.deepEqual([a.view.isSending, b.view.isSending], [undefined, true])
})

test('a talk opened from the list of the other card is written in next: the keys are in its composer, whether the list shows Agents or rooms', () => {
  // EGDESK_AGENT_CHAT_LIST on and off, and a Surface that has no such list at all.
  for (const given of [{ agentListOn: () => true }, { agentListOn: () => false }, {}]) {
    const w = desk(['a', 'b', 'c'], given), a = w.first, b = lay(w, a, 'b'); w.list(a); w.click(b, () => b.input.focus()); assert.deepEqual(w.rooms(), ['a list', 'b'])
    const row = { closest: selector => (selector.includes('[role="button"]') ? row : null) }
    // The row had the focus and went with the list; the card is drawn only after the press.
    w.click(a, () => { w.document.activeElement = null; w.bridge.selectThread('c', { openConversation: true }) }, row)
    assert.deepEqual([w.rooms(), w.writtenChatCard() === a], [['c', 'b'], true]); assert.equal(w.document.activeElement, a.input)
    // What is typed next is the draft of the room that was pressed, and the other card keeps its own.
    w.type(b, '둘째'); w.type(a, '첫째'); assert.deepEqual(plain(w.state.codex.threadDrafts), { b: '둘째', c: '첫째' })
    // A press that leaves the list there takes the keys nowhere.
    w.list(a); w.click(b, () => b.input.focus()); w.click(a, () => { w.document.activeElement = null }, row); assert.equal(w.document.activeElement, null)
    // Nor does one that ends in a field somewhere else.
    const field = { matches: () => true, contains: () => false }
    w.click(b, () => b.input.focus()); w.click(a, () => { w.bridge.selectThread('c', { openConversation: true }); w.document.activeElement = field }, row); assert.equal(w.document.activeElement, field)
  }
})

test('a card that goes to its list, or to another conversation, is looked at again for what it is joined to, at once and under a hand that never left it', () => {
  let asked = 0
  const w = desk(['a', 'b', 'c'], { deskPhysicsScheduleRelations: () => { asked += 1 } }), a = w.first, b = lay(w, a, 'b'), by = act => { asked = 0; act(); w.flush(); return asked > 0 }
  assert.deepEqual([by(() => w.list(a)), by(() => w.click(a, () => w.bridge.selectThread('c', { openConversation: true })))], [true, true])
  assert.deepEqual([by(() => w.bridge.emit()), by(() => w.click(b)), by(() => w.type(b, '둘째'))], [false, false, false], 'as long as each card shows the same, nothing is')
})

test('drawing along with the Space key held presses nothing in the card', () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b'); w.state.panModifier = true; a.press('pointerdown'); assert.equal(w.writtenChatCard(), b)
})

test('a conversation is left when its card closes, not when another is worked in; the card on top is next', () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b'), left = () => w.calls.filter(([path]) => path === '/chat/session/close').map(([, body]) => body.clientThreadId)
  w.click(a); w.click(b); assert.deepEqual(left(), [])
  w.close(b); assert.equal(w.writtenChatCard(), a); assert.deepEqual(left(), ['b']); assert.equal(w.state.codex.activeThreadId, 'a')
  const c = lay(w, a, 'c'); w.calls.length = 0 // going back to the list left a, as ever
  w.close(a); assert.equal(w.writtenChatCard(), c); assert.deepEqual(left(), ['a'])
  w.close(c); assert.deepEqual(left(), ['a'], 'the last card put away is the Chat put away, not a conversation left'); assert.equal(w.state.codex.chatCardEntityId, null)
})

test('an attach window left open is told when a chat card is put away, not when it moves to the side panel', () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b'), find = w.document.getElementById; let told = 0
  w.document.getElementById = id => id === 'egd-codex-input-panel' ? { _closeWithChat: () => { told += 1 } } : find(id)
  w.close(b); assert.equal(told, 1)
  a._chatToPanel = true; w.close(a); assert.equal(told, 1)
})

test('moved to the side panel, a conversation is not left and no other card is written in instead', () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b'); b._chatToPanel = true; w.close(b)
  assert.equal(w.writtenChatCard(), null); assert.deepEqual([w.calls.length, w.state.codex.activeThreadId], [0, 'b'])
  w.state.hudOpen = true; w.state.hudApp = 'chat'; w.state.codex.chatDockMode = 'hud'
  w.bridge.selectThread('c', { openConversation: true }); assert.equal(w.writtenChatCard(), null)
  w.bridge.selectThread('a', { openConversation: true }); assert.equal(w.writtenChatCard(), a); assert.equal(w.state.hudOpen, false, 'chosen in the panel, a room on the Desk is shown there')
})

test('a room is read again only when its card is first worked in', () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b'); assert.deepEqual(w.reread, ['b']); w.click(a); w.click(b); w.click(a); assert.deepEqual(w.reread, ['b'])
  w.state.agenda.restoreInProgress = true; const c = w.restoreChatCard({ threadBinding: { clientThreadId: 'c' }, view: 'conversation' }); w.state.agenda.restoreInProgress = false
  w.click(a); w.click(c); w.click(a); w.click(c); assert.deepEqual(w.reread, ['b', 'c'])
})

test('saved cards come back with their own rooms: no room twice, none for a room that is gone', () => {
  const w = desk(); w.close(w.first); w.state.agenda.restoreInProgress = true
  const back = (id, view = 'conversation') => w.restoreChatCard({ threadBinding: { clientThreadId: id }, activeThreadId: id, view })
  const b = back('b'), a = back('a'); assert.deepEqual(w.rooms(), ['b', 'a']); assert.equal(back('b'), null); assert.equal(back('gone'), null)
  const list = back('b', 'list'); assert.ok(list); w.state.agenda.restoreInProgress = false; w.bridge.emit()
  assert.deepEqual(w.rooms(), ['b', 'a', 'b list']); assert.ok(a && b)
})

test('no other room\'s words are put in a composer when drafts are filled in after an import', () => {
  const inputs = [{ value: '', dataset: { threadId: 'a' } }, { value: '', dataset: { threadId: 'b' } }]
  new Function('document', 'hydratedDraft', 'activeTid', section("        for (const input of Array.from(document.querySelectorAll('.egd-chat-card .egd-codex-input'))) {", '      }\n    }\n    if (Array.isArray(result?.profiles)'))(
    { querySelectorAll: () => inputs }, 'a의 글', 'a')
  assert.deepEqual(inputs.map(input => input.value), ['a의 글', ''])
})

test('two answers arriving in the same frame: each card writes on only its own, and neither is drawn whole', () => {
  const message = (id, content) => ({ id, role: 'assistant', status: 'streaming', content }), frames = []
  const codex = { hudView: 'conversation', threads: [room('a', { messages: [message('ma', '첫째')] }), room('b', { messages: [message('mb', '둘째')] })] }
  const emit = new Function('state', 'window', 'emit', section('      const deltaMeta = state?.codex?._activeDeltaEvent', '      if (!state?.codex?._deltaEmitBatch && state?.codex?._pendingDeltaEmit)'))
  const seen = [], again = () => seen.push(codex._deltaEmitBatch)
  for (const [thread, id] of [['a', 'ma'], ['b', 'mb']]) {
    codex._activeDeltaEvent = { eventName: 'message.delta', messageId: id, run: { localThreadId: thread } }
    emit({ codex }, { requestAnimationFrame: fn => frames.push(fn), addEventListener() {} }, again)
  }
  assert.equal(frames.length, 1); frames[0](); assert.equal(seen.length, 1)
  const draw = new Function('codex', 'body', 'appendRichText', 'getCodexThreadById', 'normalizeHudView', 'ChatState', 'extractCodexResultLinks', 'taskAnswerReveal', 'ChatHistoryView', 'pendingMessageScroll',
    section('      const deltaBatch = codex?._deltaEmitBatch;', '      // Fast-path incremental lifecycle patch') + "\nreturn 'whole'")
  for (const [id, mid, text] of [['a', 'ma', '첫째'], ['b', 'mb', '둘째'], ['c', null, null]]) {
    const bubble = { dataset: {} }, wrote = [], list = { dataset: { threadId: id }, querySelectorAll: () => (mid ? [{ dataset: { messageId: mid }, querySelector: () => bubble }] : []) }
    const threads = [...codex.threads, room('c')]
    const how = draw({ ...codex, threads, activeThreadId: id, _deltaEmitBatch: seen[0] }, { querySelector: () => list }, (_, words) => wrote.push(words), (c, key) => c.threads.find(t => t.id === key),
      view => view, ChatState, msg => ({ text: msg.content }), { afterRender() {} }, { atLogBottom: () => false }, null)
    assert.deepEqual([how, wrote], [undefined, text ? [text] : []], id)
  }
})

test('while answers are being written in both, stop and approve on a card go to the run of that card, whichever card is written in', async () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b')
  for (const id of ['a', 'b']) w.runs[`conv-${id}/run-${id}`] = { conversationId: `conv-${id}`, runId: `run-${id}`, localThreadId: id, status: 'running',
    pendingApprovals: [{ approvalId: `ask-${id}`, status: 'pending', choices: ['decline'] }] }
  w.calls.length = 0
  const { bridge } = w, stop = card => card.bridge.interrupt(card.view.activeThreadId), ask = (card, id) => card.bridge.replyApproval({ ...ChatState.approvalRequestFor(w.runs[`conv-${id}/run-${id}`], `ask-${id}`, 'decline') })
  assert.equal(w.writtenChatCard(), b)
  w.click(a, () => { void ask(a, 'a') }); w.click(b); w.click(a, () => { void stop(a) })
  bridge.selectThread('b', { openConversation: true }); await new Promise(done => setImmediate(done)) // the seat moves on before either reply is back
  assert.deepEqual(plain(w.calls), [['/chat/approval', { approvalId: 'ask-a', conversationId: 'conv-a', runId: 'run-a', decision: 'decline' }], ['/chat/interrupt', { conversationId: 'conv-a', runId: 'run-a' }]])
  assert.deepEqual(plain(w.stopped), ['run-a']); assert.equal(w.runs['conv-b/run-b'].status, 'running'); assert.equal(w.runs['conv-b/run-b'].pendingApprovals[0].status, 'pending')
  a.press('pointerdown'); void stop(b); assert.deepEqual(plain(w.stopped), ['run-a', 'run-b'], 'the button names its room: it is not read from whichever room is open')
})

test('every button in a conversation that reaches a run or sends again says whose it is', () => {
  const drawn = section('  function mountCodexHUD(', '  function installNativeGestureHelperBridge('), seen = {}
  for (const [, name, given] of drawn.matchAll(/codexBridge\??\.(interrupt|retryRun|reconcileRequest|resendMessage|openActivity|replyApproval|replyUserInput)(?:\?\.)?\(([^,)]*)/g)) (seen[name] ||= new Set()).add(given.trim())
  for (const [name, given] of Object.entries(seen)) for (const first of given) assert.match(first, /^(\{ retryThreadId: )?(activeThread|thread)\.id$/, `${name}(${first})`)
  assert.deepEqual(Object.keys(seen).sort(), ['interrupt', 'openActivity', 'reconcileRequest', 'resendMessage', 'retryRun'])
})

test('a face let go over a conversation goes to the room of the card under it, not to the one written in', () => {
  const threads = ['a', 'b'].map(id => room(id, { type: 'group' })), at = host => ({ closest: q => (q.includes('.egd-chat-card') ? host : null) })
  const cards = { one: { id: 'one', _chatRoom: { id: 'a', view: 'conversation' } }, two: { id: 'two', _chatRoom: { id: 'b', view: 'conversation' } } }
  const place = new Function('state', 'document', 'normalizeHudView', 'getCodexThreadById', section('  function chatCardRoom(', '  function chatCardShowing(') + section('  function agentFacePlace(', '  // An Agent\'s face is picked up') + 'return agentFacePlace')(
    { codex: { threads, activeThreadId: 'b', hudView: 'conversation', chatCardEntityId: 'two' } }, { elementFromPoint: x => at(x ? cards.two : cards.one) }, view => view, (c, id) => c.threads.find(t => t.id === id))
  assert.deepEqual([place(0, 0, {}).id, place(1, 0, {}).id], ['a', 'b'])
})

test('a web card the Agent opens is put with its own conversation; the hand stays in the one being written in', () => {
  const w = desk()
  lay(w, w.first, 'b')
  const [a, b] = [...w.cards.values()]
  w.click(b)
  w.type(b, '이어서')
  b.input.focus()
  const page = id => ({ id, kind: 'browser', label: id, sourceRef: { viewId: id } })
  w.bridge.addInputSources('a', [page('web-1')], { byAgent: true })
  assert.equal(w.state.codex.threads.find(t => t.id === 'a').inputSources.length, 1)
  assert.equal(w.state.codex.activeThreadId, 'b')
  assert.equal(w.writtenChatCard().id, b.id)
  assert.equal(w.document.activeElement, b.input)
  w.type(b, '이어서 친 말')
  assert.deepEqual([w.state.codex.threadDrafts.a || '', w.state.codex.threadDrafts.b], ['', '이어서 친 말'])
  // What the person puts in takes them there, as before.
  w.bridge.addInputSources('a', [page('web-2')])
  assert.deepEqual([w.state.codex.activeThreadId, w.writtenChatCard().id], ['a', a.id])
  // The one place where the Agent does it says so.
  assert.match(surface, /openedByAgent: true, openedFrom: card\.id \}\);\n\s+state\.codexBridge\.addInputSources\(localThreadId, \[selectedSource\], \{ byAgent: true \}\);/)
})

test('steps of the work: the first is drawn at once on its own card, those close behind it as one, and now and then on the others', () => {
  const w = desk(), a = w.first, b = lay(w, a, 'b'), c = lay(w, a, 'c'), count = () => [a, b, c].map(card => card.drawn.length); w.flush(); w.clock = Date.now() + 1e4
  const step = (room, extra = {}) => { Object.assign(w.state.codex, { _chatEventRoom: room }, extra); w.bridge.emit(); Object.assign(w.state.codex, { _chatEventRoom: null, _deltaEmitBatch: null, _lifecycleEmitMeta: null }) }
  let was = count(); const more = () => { const now = count(), by = now.map((n, i) => n - was[i]); was = now; return by }
  step('a'); step('a'); step('a'); assert.deepEqual(more(), [1, 0, 0])
  w.clock += 200; w.turns(); assert.deepEqual(more(), [1, 1, 1], 'and once afterwards, however many steps there were')
  w.clock += 200; step('a'); assert.deepEqual(more(), [1, 0, 0]); w.turns(); more()
  // A thought being written draws its card whole too: only its own, and no oftener.
  w.clock += 200; const thought = { _deltaEmitBatch: { kind: 'message.delta', requiresFullRender: true, threadIds: new Set(['b']) } }
  step(null, thought); step(null, thought); assert.deepEqual(more(), [0, 1, 0]); w.clock += 200; w.turns(); assert.deepEqual(more(), [1, 1, 1])
  // The words of an answer are written on as they come, and do not take away the step that waits.
  a.addsLines = true; w.clock += 200; step('a'); step('a'); step(null, { _deltaEmitBatch: { kind: 'message.delta', requiresFullRender: false, threadIds: new Set(['a']) } }); step(null, { _lifecycleEmitMeta: {} })
  assert.deepEqual(more(), [3, 2, 2]); w.clock += 200; w.turns(); assert.equal(more()[0], 1)
  w.list(c); w.clock += 200; was = count(); step('a'); assert.deepEqual(more(), [1, 0, 1], 'the list shows every room')
  w.bridge.emit(); assert.deepEqual(more(), [1, 1, 1]); w.flush(); assert.equal(more()[1], 0)
  w.clock += 200; step('a'); b.press('pointerdown'); w.flush(); assert.equal(more()[1], 0, 'not under the hand'); w.up(); w.flush(); assert.equal(more()[1], 1)
})

test('an answer that begins and ends is drawn whole twice, not four times; where a line can be added by itself it is added at once', () => {
  for (const addsLines of [false, true]) {
    const w = desk(), a = w.first; w.flush(); w.clock = Date.now() + 1e4; a.addsLines = addsLines; let was = a.drawn.length
    const line = (eventName, room = 'a') => { w.state.codex._lifecycleEmitMeta = { eventName, run: { localThreadId: room } }; w.bridge.emit(); w.state.codex._lifecycleEmitMeta = null; const by = a.drawn.length - was; was = a.drawn.length; return by }
    assert.deepEqual([line('run.started'), line('message.started')], [1, addsLines ? 1 : 0])
    w.clock += 5000; assert.equal(line('run.started'), 1); w.clock += 5000
    assert.deepEqual([line('message.completed'), line('message.completed'), line('run.completed')], addsLines ? [1, 1, 1] : [1, 0, 1], 'that the work is over shows at once')
    w.flush(); assert.equal(a.drawn.length, was, 'nothing is left to draw')
    w.key(); assert.deepEqual([line('message.completed'), line('run.completed'), line('message.started', 'b')], [addsLines ? 1 : 0, 1, 1])
  }
})

test('while the person types, steps of the work wait for a pause in the keys, at most three seconds; anything else is drawn at once', () => {
  const w = desk(), a = w.first; w.flush(); w.clock = Date.now() + 1e4; let was = a.drawn.length
  const more = () => { const by = a.drawn.length - was; was = a.drawn.length; return by }, step = () => { w.state.codex._chatEventRoom = 'a'; w.bridge.emit(); w.state.codex._chatEventRoom = null }
  for (let i = 0; i < 29; i += 1) { w.key(); step(); assert.equal(more(), 0, `key ${i}`); w.clock += 100; w.flush() }
  w.key(); w.clock += 100; w.flush(); assert.equal(more(), 1, 'the wait has an end')
  w.key(); step(); w.bridge.emit(); assert.equal(more(), 1, 'what the person did shows at once'); w.flush(); assert.equal(more(), 0)
  step(); w.clock += 400; w.flush(); assert.equal(more(), 1, 'the keys rest')
})

test('only the work going on may wait; what the person should know, and any event with a new name, is drawn at once', () => {
  const { chatEventMayWait } = desk(), waits = (event, details) => chatEventMayWait({ event, details })
  for (const name of ['activity.started', 'activity.updated', 'activity.completed', 'plan.updated', 'context.bound', 'context.read.started', 'context.read.completed', 'reader.started', 'browser.bound', 'browser.card.opened',
    'browser.tool.completed', 'browserTask.step', 'subagent.updated', 'subagent.handedBack', 'run.configuration', 'run.executionPolicy', 'messages.shared.attached']) assert.equal(waits(name), true, name)
  for (const name of ['approval.required', 'approval.resolved', 'userInput.required', 'userInput.resolved', 'reply.opened', 'reply.closed', 'plan.proposed', 'run.unavailable', 'run.rateLimit', 'run.engineWait', 'run.stop_requested', 'run.reconciled',
    'computer.used', 'computer.yielded', 'context.sources.changed', 'browser.tool.failed', 'browser.tool.unverified', 'browser.cancel.requested', 'annotation.published', 'artifact.available', 'briefing.published', 'output.published', 'a.new.name', undefined]) assert.equal(waits(name), false, name)
  // A row of the work can say something to the person too.
  for (const activity of [{ kind: 'hostNotice', status: 'completed' }, { kind: 'quota' }, { kind: 'toolCeiling' }, { kind: 'computerControl' }, { kind: 'command', status: 'declined' }]) assert.equal(waits('activity.completed', { activity }), false, activity.kind)
  assert.equal(waits('activity.completed', { activity: { kind: 'command', status: 'failed' } }), true)
  assert.equal(waits('subagent.updated', { subAgent: { blocked: { reason: 'approvalRequested' } } }), false); assert.equal(waits('subagent.updated', { subAgent: { blocked: null } }), true)
  assert.equal(waits('browserTask.step', { op: 'handoff' }), false); assert.equal(waits('browserTask.step', { op: 'click', status: 'human_step' }), false)
  assert.match(surface, /typeof chatEventMayWait === 'function' && chatEventMayWait\(event\)\) state\.codex\._chatEventRoom = /)
})

test('cards that waited together are drawn one after another, with a pause for the hand between them', () => {
  const w = desk(), a = w.first, cards = [a, lay(w, a, 'b'), lay(w, a, 'c')]; w.flush(); w.clock = Date.now() + 1e4; let was = cards.map(card => card.drawn.length)
  const more = () => { const now = cards.map(card => card.drawn.length), by = now.map((n, i) => n - was[i]); was = now; return by }
  for (let i = 0; i < 30; i += 1) { w.key(); for (const id of ['a', 'b', 'c']) { w.state.codex._chatEventRoom = id; w.bridge.emit(); w.state.codex._chatEventRoom = null } w.clock += 100; if (i < 29) w.flush() }
  assert.deepEqual(more(), [0, 0, 0], 'three seconds of typing')
  const turns = []; for (let i = 0; i < 4; i += 1) { w.flush(); turns.push(more()); w.clock += 30; w.flush(); assert.deepEqual(more(), [0, 0, 0]); w.clock += 30 }
  assert.deepEqual(turns.map(turn => turn.reduce((x, y) => x + y)), [1, 1, 1, 0]); assert.deepEqual(turns.reduce((x, y) => x.map((n, i) => n + y[i])), [1, 1, 1])
})

test('the Mac clock set back while an answer is on its way holds no card', () => {
  const w = desk(), a = w.first, cards = [a, lay(w, a, 'b'), lay(w, a, 'c')]; w.flush(); w.clock = Date.now() + 1e4; let was = cards.map(card => card.drawn.length)
  const more = () => { const now = cards.map(card => card.drawn.length), by = now.map((n, i) => n - was[i]); was = now; return by }, step = id => { w.state.codex._chatEventRoom = id; w.bridge.emit(); w.state.codex._chatEventRoom = null }
  w.key(); w.clock += 1000; step('a'); more(); w.setBack = 300000
  for (const id of ['a', 'b', 'c']) { w.clock += 1000; step(id); for (let i = 0; i < 3; i += 1) { w.flush(); w.clock += 100 } assert.ok(more().every(n => n > 0), `a step of ${id} shows on every card`) }
  w.key(); step('a'); w.clock += 400; w.flush(); assert.equal(more()[0], 1, 'the keys rest')
})

test('words of one conversation come in their frame while another thinks, takes a step, or ends its answer', () => {
  const frames = new Map(), seen = []; let made = 0
  const codex = {}, listener = c => seen.push(c._deltaEmitBatch ? [c._deltaEmitBatch.requiresFullRender ? 'whole' : 'words', [...c._deltaEmitBatch.threadIds], [...c._deltaEmitBatch.messageIds]] : c._lifecycleEmitMeta?.eventName || c._chatEventRoom || 'all')
  const emit = new Function('state', 'window', 'listeners', `const normalizeThreads = () => {}, memoReadWatches = new Map(), taskAnswers = null, document = { getElementById: () => null }, renderCodexActivityPanel = () => {}, scheduleDeskSessionSave = () => {}, syncOpenConversation = null, TAG = '';
    ${section('    const emit = () => {', '    const update = (patch) => {')}; return emit`)({ codex }, { requestAnimationFrame: fn => { frames.set(++made, fn); return made }, cancelAnimationFrame: id => frames.delete(id), addEventListener() {} }, [listener])
  const delta = (eventName, thread) => { codex._activeDeltaEvent = { eventName, messageId: `${eventName[0]}-${thread}`, run: { localThreadId: thread } }; emit() }
  const frame = () => { const due = [...frames.values()]; frames.clear(); for (const fn of due) fn(); return seen.splice(0) }
  delta('message.delta', 'b'); delta('summary.delta', 'a'); assert.equal(frames.size, 1)
  assert.deepEqual(frame(), [['words', ['b'], ['m-b']], ['whole', ['a'], ['s-a']]])
  delta('message.delta', 'a'); delta('message.delta', 'b'); assert.deepEqual(frame(), [['words', ['a', 'b'], ['m-a', 'm-b']]], 'words alone are one draw')
  delta('message.delta', 'a'); delta('message.delta', 'b'); codex._chatEventRoom = 'a'; emit(); assert.deepEqual(seen.splice(0), ['a']); assert.deepEqual(frame(), [['words', ['a', 'b'], ['m-a', 'm-b']]], 'a step takes no words away')
  delta('summary.delta', 'a'); delta('message.delta', 'a'); delta('message.delta', 'b'); codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'm-a', run: { localThreadId: 'a' } }; emit()
  assert.deepEqual(seen.splice(0), ['message.completed']); assert.deepEqual(frame(), [['words', ['b'], ['m-b']]], 'the end of one answer draws its own words')
  delta('message.delta', 'b'); emit(); assert.deepEqual(seen.splice(0), ['all']); assert.deepEqual(frame(), [], 'a draw of everything has them all')
})

test('an account status that says nothing new draws no conversation; a sign-in, a limit or a change in use draws them at once', () => {
  const now = 1.8e12, limits = { primary: { usedPercent: 12, resetsAt: 9 }, observedAt: now }
  const status = (extra = {}) => ({ isLoggedIn: true, accountEmail: 'qa\x40example.invalid', loginInProgress: false, usage: { level: 'ok', percentLabel: '12% 사용', stale: false }, access: { state: 'ready' }, rateLimits: limits, lastRefresh: now, ...extra })
  const state = { codex: { provider: 'codex', protocolVersion: 2, authStatus: { isLoggedIn: false }, isStartingLogin: false } }, drawn = []
  const said = new Function('state', 'update', 'buildCodexVerificationUrl', 'ensureCodexAuthBrowserCard', `${section('    const sameAccountStatus = (status) => {', '    const update = (patch) => {')}
    return event => { switch (event.type) { ${section("        case 'auth.status': {", "        case 'auth.lifecycle':")} ${section("        case 'auth-status':", "        case 'login-started':")} } }`)(
    state, patch => { drawn.push(Object.keys(patch).length); Object.assign(state.codex, patch) }, () => null, () => {})
  // Each status comes under both names.
  const say = extra => { drawn.length = 0; for (const type of ['auth.status', 'auth-status']) said({ type, status: status(extra) }); return drawn.length }
  assert.equal(say(), 1, 'signed in'); assert.equal(say({ lastRefresh: now + 2700 }), 0, 'read again'); assert.equal(state.codex.authStatus.lastRefresh, now + 2700, 'the newest reading is kept')
  assert.equal(say({ rateLimits: { ...limits, observedAt: now + 5000 } }), 0)
  assert.equal(say({ rateLimits: { ...limits, primary: { usedPercent: 13, resetsAt: 9 } } }), 1); assert.equal(say({ usage: { level: 'limit', percentLabel: '한도 도달', stale: false }, access: { state: 'quotaExhausted' } }), 1)
  assert.equal(say({ isLoggedIn: false, rateLimits: null }), 1); assert.equal(say({ isLoggedIn: false, rateLimits: null }), 0)
  state.codex.isStartingLogin = true; assert.equal(say({ isLoggedIn: false, rateLimits: null }), 1, 'a sign-in that ended')
})

test('laid near the top of the Desk, the card opens with its head where the row was, below the bars, at any zoom', () => {
  const lay = (hand, { zoom = 1, card = null } = {}) => {
    let put = null
    const place = (at) => { const seen = (card?.offsetHeight || 600) * zoom; put = Math.round((at.clientY - at.atY * seen) * 10) / 10 }
    const env = { state: { zoom, codex: { chatCardEntityId: card ? 'c' : null } }, document: { getElementById: () => card }, resolveCanvasCardPlacement: () => ({ height: 600 }), safeViewportRect: () => ({ top: 106 }), answerDropPlacement: place,
      detachCodexChatFromHud: () => null, bringCardToDrop() {}, isCardFullscreen: () => false, setActiveEntity() {}, cardZ: 1, chatCardShowing: () => null }
    new Function(...Object.keys(env), section('  function layRoomOnDesk(', '  // The list and the room laid from it') + 'return layRoomOnDesk')(...Object.values(env))(() => 'r', hand, 'r')
    return put // where the top of the card is on the screen
  }
  const held = { clientX: 300, atX: 0.5, atY: 0.5, high: 50 }
  assert.equal(lay({ ...held, clientY: 400 }), 375, 'the top of the row is the top of the card')
  assert.equal(lay({ ...held, clientY: 400 }, { zoom: 0.5 }), 375); assert.equal(lay({ ...held, clientY: 400 }, { card: { isConnected: true, style: {}, offsetHeight: 420 } }), 375)
  assert.equal(lay({ ...held, clientY: 70 }), 106, 'its name and its close stay in sight'); assert.equal(lay({ ...held, clientY: 70 }, { zoom: 2 }), 106)
})

test('a new conversation opens beside the one being read, which stays; pressed again, it goes to the empty one that waits', () => {
  const w = desk(), a = w.first, fresh = () => w.bridge.createThread('dm', { openConversation: true })
  w.list(a); fresh(); const n = w.writtenChatCard(), id = w.state.codex.activeThreadId
  assert.notEqual(n, a); assert.deepEqual(w.rooms(), ['a', id], 'the list it was asked for on is over'); assert.deepEqual(plain(n.place), { beside: a.id })
  assert.equal(w.document.activeElement, n.input); assert.equal(w.steps[0], `one step ${n.id}`)
  for (let i = 0; i < 3; i += 1) fresh()
  assert.deepEqual([w.cards.size, w.state.codex.threads.length], [2, 4])
  w.click(a); w.list(a); fresh(); assert.equal(w.writtenChatCard(), n); assert.deepEqual(w.rooms(), ['a', id], 'from another card: to the card it lies on')
  w.close(n); w.click(a); fresh(); assert.equal(w.state.codex.activeThreadId, id); assert.equal(w.cards.size, 2, 'its card was closed: the same empty conversation lies beside again')
  w.type(w.writtenChatCard(), '쓰다 만 글'); fresh(); assert.equal(w.cards.size, 3, 'words written and not sent are something the person put there')
})

// EGDESK_AGENT_PROJECTS: talks without an Agent are one stream, drawn whole on one card.
const inStreams = (on = true) => {
  const given = { AgentTalkStream, agentProjectsOn: () => on }
  given.sameAgentStreamThreadIds = (a, b) => { const of = id => given.state?.codex.threads.find(thread => thread.id === id); return a === b || on && !!of(a) && !!of(b) && AgentTalkStream.sameAgentStream(of(a), of(b)) }
  return given
}
const streamDesk = (on = true) => { const given = inStreams(on), w = desk(undefined, given); given.state = w.state; return w }

test('in streams a new conversation goes on in the card that shows them already, the one written in or another; no second card shows the same', () => {
  const w = streamDesk(), a = w.first, threads = w.state.codex.threads
  threads[1] = { ...threads[1], profileEnabled: true, agentProfileId: 'p-jian' } // b is a talk with an Agent
  w.bridge.createThread('dm', { openConversation: true }); const id = w.state.codex.activeThreadId
  assert.equal(w.writtenChatCard(), a); assert.deepEqual(w.rooms(), [id], 'the new talk stands on the card of the talk before it')
  for (let i = 0; i < 3; i += 1) w.bridge.createThread('dm', { openConversation: true })
  assert.deepEqual([w.cards.size, w.state.codex.threads.length, w.state.codex.activeThreadId], [1, 4, id], 'pressed again: the same empty sheet')

  w.type(a, '쓰다 만 글'); w.bridge.selectThread('b', { openConversation: true, beside: true }); const b = w.writtenChatCard()
  assert.notEqual(b, a); assert.deepEqual(w.rooms(), [id, 'b'], 'a talk with an Agent has a card of its own')
  w.bridge.createThread('dm', { openConversation: true }); const next = w.state.codex.activeThreadId
  assert.notEqual(next, id); assert.equal(w.cards.size, 2); assert.equal(w.writtenChatCard(), a, 'asked for from the card of the Agent: the person is taken to the other one')
  assert.deepEqual(w.rooms(), [next, 'b'], 'and the card of the Agent keeps its talk')

  w.type(a, '또 쓰다 만 글'); w.bridge.createThread('dm', { openConversation: true, startStateless: true }); assert.equal(w.cards.size, 3, 'one started without a record is in no stream')
})

test('from the list of a card, a new conversation of the stream that card showed stays on it', () => {
  const w = streamDesk(), a = w.first
  w.list(a); w.bridge.createThread('dm', { openConversation: true })
  assert.equal(w.writtenChatCard(), a); assert.deepEqual(w.rooms(), [w.state.codex.activeThreadId])
})

test('in streams a talk whose words are only not read from this computer yet is no empty sheet to go on with', () => {
  for (const on of [true, false]) {
    const w = streamDesk(on), { codex } = w.state
    codex.threads.push({ ...codex.threads[2], id: 'saved', title: 'Codex 9', messages: [], conversationId: null, localConversationId: 'local-9' })
    w.bridge.createThread('dm', { openConversation: true })
    assert.equal(codex.activeThreadId === 'saved', !on, on ? 'its words would come in under the new ones' : 'with the switch off as before')
  }
})

test('with the switch off a new conversation lies beside the one being read, as before', () => {
  const w = streamDesk(false), a = w.first
  w.bridge.createThread('dm', { openConversation: true })
  assert.notEqual(w.writtenChatCard(), a); assert.deepEqual(w.rooms(), ['a', w.state.codex.activeThreadId])
})

test('what is not empty never stands in for a new conversation', () => {
  for (const extra of [{ messages: [{ role: 'user' }] }, { conversationId: 'x' }, { retainedNativeBinding: {} }, { pinned: true }, { title: '납품' }, { inputSources: [{}] }, { briefingInputs: [{}] },
    { requestProjectTarget: {} }, { project: { value: { source: 'picked' } } }, { boundBoardId: 'b' }, { startStateless: true }, { profileEnabled: true, agentProfileId: 'p' }, { type: 'group' },
    { participants: ['나', 'Codex', '구현'] }]) {
    const w = desk(['a']); w.state.codex.threads.push(room('old', { title: 'Codex 3', conversationId: null, ...extra })); w.bridge.createThread('dm', { openConversation: true })
    assert.notEqual(w.state.codex.activeThreadId, 'old', JSON.stringify(extra))
  }
  const w = desk(['a']); w.state.codex.threads.push(room('old', { title: 'Codex 3', conversationId: null })); w.bridge.createThread('dm', { openConversation: true }); assert.equal(w.state.codex.activeThreadId, 'old')
})

test('an empty card makes room: what is opened next opens on it, and an empty one asked to become a room of several does too', () => {
  const w = desk(), a = w.first; w.bridge.createThread('dm', { openConversation: true }); const n = w.writtenChatCard(), id = w.state.codex.activeThreadId
  assert.equal(w.bridge.createRoomOfSeveral(id), true); const several = w.state.codex.activeThreadId
  assert.equal(w.writtenChatCard(), n); assert.deepEqual(w.rooms(), ['a', several]); assert.ok(!w.state.codex.threads.some(t => t.id === id))
  w.bridge.selectThread('b', { openConversation: true, beside: true }); assert.deepEqual(w.rooms(), ['a', 'b']); assert.equal(w.writtenChatCard(), n)
  w.click(a); w.bridge.createRoomOfSeveral('a'); assert.equal(w.cards.size, 3, 'a conversation with words in it stays beside the room made from it')
})

test('a room opened from outside a card lies beside; one that is on the Desk, a docked or an enlarged card, and a press in the list do not', () => {
  const w = desk(), a = w.first; w.bridge.selectThread('b', { openConversation: true, beside: true }); const b = w.writtenChatCard()
  assert.deepEqual(w.rooms(), ['a', 'b']); assert.equal(w.document.activeElement, b.input)
  w.bridge.selectThread('a', { openConversation: true, beside: true }); assert.equal(w.writtenChatCard(), a); assert.equal(w.cards.size, 2)
  w.bridge.selectThread('gone', { openConversation: true, beside: true }); assert.equal(w.writtenChatCard(), a); assert.deepEqual(w.rooms(), ['a', 'b'], 'a room that is gone changes nothing')
  w.document.activeElement = null; w.bridge.selectThread('c', { openConversation: true, beside: 'quiet' }); assert.deepEqual(w.rooms(), ['a', 'b', 'c'])
  assert.equal(w.document.activeElement, null, 'asked from a memo, the keys stay there'); assert.equal(w.writtenChatCard().place.inView, true)
  const list = desk(), only = list.first; list.list(only); list.click(only, () => list.bridge.selectThread('b', { openConversation: true })); assert.deepEqual(list.rooms(), ['b'])
  for (const how of ['enlarged', 'docked']) { only[how] = true; list.bridge.selectThread('c', { openConversation: true, beside: true }); assert.deepEqual(list.rooms(), ['c'], how); only[how] = false; list.bridge.selectThread('b', { openConversation: true }) }
})
