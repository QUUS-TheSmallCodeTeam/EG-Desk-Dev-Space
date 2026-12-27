// EGDESK_AGENT_SIDE_PLACE: wherever a conversation is asked for, it opens on the one Chat card of the Side Panel. The real panel and the real lines of the Surface, on small stand-in nodes.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs'
import * as AgentTalkStream from '../overlay/resources/EGDeskAgentTalkStream.sys.mjs'
import * as SideDock from '../overlay/resources/EGDeskSideDock.sys.mjs'
import * as SurfaceAttention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs'
import * as AgentSidePlace from '../overlay/resources/EGDeskAgentSidePlace.sys.mjs'
import * as Files from '../helper/egdesk-file-http.mjs'

const read = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8')
const surface = read('../overlay/JS/eg-desk-surface.uc.js'), panelTest = read('./egdesk-side-dock-focus-stage.test.mjs')
const miniDOM = new Function(`${panelTest.slice(panelTest.indexOf('function miniDOM()'), panelTest.indexOf('\ntest('))}\nreturn miniDOM;`)()
function section(from, to) {
  const a = surface.indexOf(from), b = surface.indexOf(to, a + from.length)
  assert.ok(a >= 0 && b > a, 'Surface section: ' + from)
  return surface.slice(a, b)
}
const plain = value => JSON.parse(JSON.stringify(value ?? null))
const same = (actual, expected, message) => assert.deepEqual(plain(actual), expected, message) // what the Surface makes comes from another realm
const room = (id, extra = {}) => ({ id, type: 'dm', title: id, profileEnabled: true, agentProfileId: `p-${id}`, messages: [{ id: `m-${id}`, role: 'user', content: '말' }], unreadCount: 0, conversationId: `conv-${id}`, clientThreadId: id, ...extra })

// `on`: the switch of this step; `lists`: the two before it. `cards`: [room, 'panel' or 'desk', 'list'] laid in this order, the last one written in. `hud`: the old panel stands open. `vpc`: a virtual PC is the one looked at.
function desk({ on = true, lists = true, cards = [['a', 'desk']], ids = ['a', 'b', 'c'], active = 'a', prefs = {}, hud = false, vpc = false, rooms = {} } = {}) {
  const { doc, canvas, el } = miniDOM(), Node = canvas.constructor
  Object.assign(Node.prototype, {
    contains(node) { for (let at = node; at; at = at.parentNode) if (at === this) return true; return false },
    matches(sel) { return sel.split(',').some(part => { const one = part.trim(); return /^[a-z]+$/.test(one) ? this.tagName === one.toUpperCase() : one.startsWith('.') && this.classList.contains(one.slice(1).split(':')[0]) }) },
    closest(sel) { for (let at = this; at; at = at.parentNode) if (at.matches?.(sel)) return at; return null },
    insertBefore(child, before) { child.parentNode?.removeChild(child); child.parentNode = this; const at = this.children.indexOf(before); this.children.splice(at < 0 ? this.children.length : at, 0, child); return child },
    prepend(...nodes) { for (const node of nodes.reverse()) this.insertBefore(node, this.children[0]) },
    append(...nodes) { for (const node of nodes) this.appendChild(node) },
    getBoundingClientRect() { return { left: 100, top: 100, right: 500, bottom: 700, width: 400, height: 600 } },
    blur() { if (doc.activeElement === this) doc.activeElement = null }, setSelectionRange() {}, click() { this.dispatch('click', { detail: 1 }) },
  })
  const calls = [], timers = [], selects = [], offs = new Set(), saved = { ...prefs }, hudNode = el('div', { id: 'egd-hud', class: 'egd-hud-hidden' }, el('div', { id: 'egd-hud-body' }))
  doc.documentElement.appendChild(hudNode)
  const document = { documentElement: doc.documentElement, body: canvas, getElementById: doc.getElementById, querySelectorAll: sel => doc.documentElement.querySelectorAll(sel), querySelector: sel => doc.documentElement.querySelector(sel),
    get activeElement() { return doc.activeElement }, set activeElement(node) { doc.activeElement = node } }
  const window = { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {}, setTimeout: fn => { timers.push(fn); return timers.length }, clearTimeout() {}, requestAnimationFrame: fn => { const id = ++frame; timers.push(() => { if (!offs.has(id)) fn() }); return id }, cancelAnimationFrame: id => offs.add(id), performance: { now: () => 0 } }
  const state = { hudOpen: false, hudApp: null, agenda: {}, surface: {}, entityFrames: { syncAll() {} }, vpcHost: { OWNER_HOST_ID: 'here', getActiveHost: () => (far ? 'far' : 'here') },
    codex: { threads: ids.map(id => room(id, rooms[id])), activeThreadId: active, hudView: 'conversation', chatCardEntityId: null, chatDockMode: 'hud', agentListUi: lists, agentProjectsUi: lists, agentSidePlaceUi: on,
      threadDrafts: {}, threadDraftRevisions: {}, messageThreadMap: {}, threadNonce: 0, activityRoomGeneration: 0, conversationId: null, draft: '' } }
  let seq = 0, frame = 0, far = vpc
  const paper = () => {
    const input = el('textarea', { class: 'egd-codex-input' }), body = el('div', { class: 'egd-chat-card-body' }, el('div', { class: 'egd-codex-messages' }), input)
    input.dispatchEvent = () => true
    const card = el('div', { id: `egd-chat-card-${++seq}`, class: 'egd-canvas-card egd-chat-card', data: { deskWindowKind: 'chat' } }, body)
    Object.assign(card, { input, body, drawn: [], kept: new Map() })
    // Drawn anew each time, as on the screen: 1000 high, a row for every message of its rooms. `at`: how far down a message stands; card.kept: the line the person had stopped at.
    card.log = (codex, rooms) => {
      const id = codex.activeThreadId, log = el('div', { class: 'egd-codex-messages', data: { threadId: id } })
      Object.assign(log, { scrollHeight: 1000, scrollTop: 0, offsetHeight: 600, _egdStreamThreadIds: new Set(rooms.map(one => one.id)), _egdKeptPlace: () => (card.kept.has(id) ? () => { log.scrollTop = card.kept.get(id) } : null) })
      for (const thread of rooms) for (const message of thread.messages) {
        const at = message.at || 0, stack = el('div', { class: 'egd-codex-message-stack' }), row = el('div', { class: message.asks ? 'egd-codex-approval-ask' : '', data: { testid: 'chat-message', messageId: message.id, threadId: thread.id, runId: message.asks || '' } }, stack)
        row.getBoundingClientRect = () => ({ top: 100 + at - log.scrollTop }); row.querySelector = sel => (sel === ':scope > .egd-codex-message-stack' ? stack : null)
        stack.scrollIntoView = () => { log.scrollTop = at }
        log.appendChild(row)
      }
      const before = card.querySelector('.egd-codex-messages'), up = before.parentNode
      up.insertBefore(log, before); before.remove()
      return log
    }
    input.value = ''
    canvas.appendChild(card)
    return card
  }
  const settingsCard = () => {
    const card = el('div', { id: `egd-settings-card-${++seq}`, class: 'egd-canvas-card egd-settings-card', data: { deskWindowKind: 'settings' } }, el('div', { class: 'egd-settings-shell' }))
    Object.assign(card, { _egdWriting: () => card.writing === true, _settingsShowTab: tab => calls.push(['tab', tab]), _settingsOpenProfile: id => calls.push(['profile', id]), _settingsCreateAgent: () => { card.writing = true; calls.push(['create']) } })
    canvas.appendChild(card)
    return card
  }
  const quiet = () => {}
  const given = { state, ChatState, InputContext, AgentTalkStream, AgentSidePlace, SideDock, SurfaceAttention, console, Date, performance: window.performance, window, document, el, paper, calls, SELF_MEMBER: '나', cardZ: 10, queueMicrotask,
    normalizeThreads: () => { state.codex.draft = state.codex.threadDrafts[state.codex.activeThreadId] || '' }, findThreadIndexById: id => state.codex.threads.findIndex(t => t.id === id), memoReadWatches: new Map(), observeMemoReadWatch: quiet, markUserMessagesReadBy: quiet,
    watchMemoRead: () => ({ current: () => true, release: quiet }), liveManualSendOwners: new Set(), scheduleDeskSessionSave: quiet, threadBusy: () => false, protocol: { runs: {}, requests: {} }, bridgeErrorText: () => '', epochScope: { begin: () => ({}), valid: () => true, finish: quiet },
    refreshConversation: async () => {}, fetchJson: async () => null, ensureNativeReadyForSend: async () => null, syncBoardMembers: async () => {}, update: quiet, heldAnswersOnWay: new Set(), ForgetQueue: () => ({}), createCodexThread: (type, title, _, extra) => room(`new-${++seq}`, { type, title, messages: [], conversationId: null, ...extra }),
    chatRoomProjectState: () => null, resolveBesideOpenerPlacement: () => ({}), resolveCanvasCardPlacement: () => ({}), isCardFullscreen: card => state.cardFullscreen?.cardId === card.id, answerDropPlacement: hand => ({ x: hand.clientX, y: hand.clientY }), exitCardFullscreen: () => { calls.push(['small']); state.cardFullscreen = null },
    setActiveEntity: card => { state.activeEntityId = card?.id || null }, focusCanvasCard: card => { state.activeEntityId = card.id; calls.push(['lifted', card.dataset.sideDockPinned === 'true' ? 'panel' : 'desk']) }, revealOpenCanvasCard: card => calls.push(['camera', card.dataset.sideDockPinned === 'true' ? 'panel' : 'desk']), comeUpToFoundCard: () => false, bringCardToDrop: quiet, restoreChatCardThreadBinding: quiet,
    reopenOpened: () => () => calls.push(['one step']), reopenTogether: act => { calls.push(['together']); return act() }, reopenPersonClose: (card, close) => close(), reopenCaptureRelations: () => null, syncSideDockTriggers: quiet, markAgendaDirty: quiet, isWritingPlace: node => node?.tagName === 'TEXTAREA', dismissChatReturnCue: quiet, boardNotice: words => calls.push(['notice', words]),
    renderAttentionNotice: quiet, revealPresentationHiddenHud: () => false, syncHudViewportFit: quiet, syncMaximizeHudAfterToggle: quiet, mountCodexHUD: () => calls.push(['old panel']), memoAgentThread: () => null, applyMaximizeHudEvent: quiet, setHudPresentationHidden: quiet, spawnSettings: settingsCard, parsePxNumber: Number,
    agentRoomEmpty: thread => !thread.messages?.length, roomEngineName: () => 'Codex', agentRowsNow: () => ({ agents: [], archived: [] }), dismissSpatialBriefPopover: quiet, ontologyRecordLinks: { answerFlashMs: () => 1200 }, agentTalkName: thread => (thread?.id === 'b' ? '지안' : ''), resolveChatComposerForTarget: () => document.querySelectorAll('.egd-codex-input').find(input => !input.disabled) || null, discussCanvasCardInChat: card => calls.push(['attached', card.id, api.writtenChatCard()?.input.disabled === false]), getActiveCodexThread: codex => codex.threads.find(t => t.id === codex.activeThreadId) || null,
    readSurfacePref: key => saved[key] ?? null, writeSurfacePref: (key, value) => { saved[key] = plain(value); calls.push(['saved', key]); return true }, keyboardIntoSettings: quiet, singletonSourceRef: () => ({}), findOpenCardBySourceRef: () => document.querySelector('.egd-settings-card') }
  const fn = name => {
    const at = surface.indexOf(`\n  function ${name}(`) + 1, line = surface.slice(at, surface.indexOf('\n', at)); assert.ok(at > 0, name)
    return line.split('{').length === line.split('}').length ? line : surface.slice(at, surface.indexOf('\n  }\n', at) + 4)
  }
  const pressChat = section("              } else if (item.id === 'chat') {", "            } else if (kind === 'right' && item.id === 'trash') {")
  const panelChat = section("          id: 'chat',\n          label: qText.chat", "        {\n          id: 'memo',")
  const api = vm.runInNewContext([
    section('  function getCodexThreadById(', '  function withCodexThread('), section('  function normalizeHudView(', '  function codexRoleLabel('),
    fn('agentListOn'), fn('agentProjectsOn'), fn('sameAgentStreamThreadIds'), section('  function agentStreamActiveFor(', '  function agentStreamRooms('), 'function agentStreamRooms() { return [] }',
    section('  // ---- more than one conversation on the Desk ----', '  function spawnCodexChatCard('), fn('layRoomOnDesk'),
    `let sideDockInstance = null, sideDockStepRunning = false, attentionModel = null; const spawnSettingsCard = (options = {}) => { const restoring = false, existing = document.querySelector('.egd-settings-card'); ${section("    if (options.tab === 'agents' && options.inPlace !== true", '    // As from the Library or the search, a card the person asks for ends')} ${section('    if (existing) {\n      // As from the search: the panel opens and the tab comes forward.', '    const id = `egd-settings-card-')} calls.push(['settings', options.tab, options.profileId || null]); return spawnSettings(); };`,
    section('    // Set below, once the bridge request helper exists', '      const deltaMeta = state?.codex?._activeDeltaEvent'), '  for (const draw of [...draws]) draw(); if (chatCardArrived) showArrivedChatCard(); }; const draws = new Set();',
    section('    const markThreadRead = (threadId) => {', '    const resetThreadConversations ='), section('    let openConversation = null;', '    // CHAT-10: a Board Thread\'s members live in the chat store'),
    `function closeCanvasCard(card) { if (!card || card._egdClosed) return false; card._egdClosed = true; card.off?.(); if (sideDockInstance?.isPinned?.(card)) sideDockInstance.removeTab(card, { restoreCard: false }); card.remove(); calls.push(['closed', card._chatRoom ? 'chat' : 'settings']);
      if (state.codex.chatCardEntityId === card.id) state.codex.chatCardEntityId = null; if (card._chatRoom) chatCardClosed(card); return true; }`,
    `function spawnCodexChatCard(x, y, options = {}) {
      ${section('    const existing = state.codex.chatCardEntityId ?', '    const id = `egd-chat-card-')}
      const card = paper(); card._deskWindowShell = { requestClose: () => closeCanvasCard(card) }; setActiveEntity(card);
      ${section("    if (typeof bindChatCardHand === 'function') {\n      const id", '    if (state.codexBridge) {\n      const codexBridge = typeof chatCardBridge')}
      const codexBridge = chatCardBridge(card, state.codexBridge);
      let pendingMessageScroll = null; const requestAnimationFrame = window.requestAnimationFrame, syncJumpBottom = () => {};
      card.off = codexBridge.subscribe(codex => { card.drawn.push(codex.activeThreadId); card.input.value = codex.draft; card.input.disabled = codex.hudView === 'list'; if (codex.hudView === 'list') return;
        const id = codex.activeThreadId, msgEl = card.log(codex, state.codex.threads.filter(one => one.id === id || sameAgentStreamThreadIds(one.id, id))), scrollIntent = { place: () => { msgEl.scrollTop = card.kept.get(id) ?? msgEl.scrollHeight; } };
        pendingMessageScroll = scrollIntent;
        ${section('        requestAnimationFrame(() => {\n          if (!msgEl.isConnected || pendingMessageScroll !== scrollIntent) return;', '      }\n      else pendingMessageScroll = null;')}
        ${section('      if (msgEl && state.codex.revealMessage) requestAnimationFrame(', '\n')}
      });
      state.codex.chatDockMode = 'canvas'; state.codex.chatCardEntityId = card.id; return card; }`,
    `state.codexBridge = { emit, refreshRoomProjectDefault: async () => null, openHudHome() { state.codex.hudView = 'list'; }, closeThreadMenu() {}, subscribe(fn) { draws.add(fn); fn(state.codex); return () => draws.delete(fn); },`,
    section('      setDraft(draft, threadId = state.codex.activeThreadId) {', '      createProjectScope(threadId) {'), section('      addInputSources(threadId, sources', '      // The reading chips of the last session'),
    'cardsForNewThread: () => [], toggleInviteMenu() {},', section("      createThread(type = 'dm', options = {}) {", '      setThreadMemberRole('), section('      setHudView(view) {', '      toggleThreadMenu(threadId, anchorEl = null) {'), section('      // What a composer of this room may do now', '      toggleThreadPin(threadId) {'), '};',
    fn('toggleHUD'), fn('detachCodexChatFromHud'), fn('dockCodexChatToHud'), fn('openResultCardSource'), fn('openCodexThreadFromRailSearch'), fn('dismissAttentionNotice'), fn('openAttentionNotice'), fn('maximizeHudPeekAvailable'), fn('syncMaximizeHudEdge'), fn('openMaximizeHudPeek'), fn('peekChatForAttention'), fn('openChatForAgentChip'), fn('openMemoAskInChat'), 'state.peekChatForAttention = peekChatForAttention;',
    section('  const agentFirstRooms = new Map();', '  // What is saved of the Chat has no such room in it.'), fn('openAgentTalk'), fn('revealRequestedMessage'), fn('recordChatCard'), fn('revealRecordChatCard'), fn('revealChatAnswer'), fn('recordCameraSettleMs'), fn('applyChatAnswerReveal'),
    `const brief = { ${section('      onAskAboutBrief: (brief, prompt) => {', '      onOpenUrl:')} ${section('      attachHere: (card) => {', '    };\n\n    cardDragSnapRuntime = {')} };`, 'let sideDockChatScrollRaf = 0;', fn('scheduleSideDockChatScrollToLatest'),
    `function panelChanged(info) { ${section("        const reason = info?.reason || '';\n        if (info?.visible && (reason === 'select' || reason === 'expand')", "      },\n    });\n    window.addEventListener?.('unload'")} }`,
    fn('openAgentCreate'), fn('sideDockTabHidesWriting'), fn('transitionFocusForTargetCard'), 'function recordSideDockStep(card, docked) { if (!sideDockStepRunning) calls.push([\'moved\', docked]); }', section('  function pinCardToSideDock(', '  // Input Keycast HUD runtime controller'), fn('toggleSideDockFromUserAction'),
    `function pressDockChat() { ${pressChat.slice(pressChat.indexOf('{') + 1, pressChat.lastIndexOf('}'))} }`, `const qText = {}, panelChat = { ${panelChat.slice(0, panelChat.lastIndexOf('},'))} };`,
    'const deskSideDock = () => sideDockInstance;',
    `({ bridge: state.codexBridge, spawnCodexChatCard, writeInChatCard, chatCardRoom, chatCardsOnDesk, writtenChatCard, closeCanvasCard, toggleHUD, dockCodexChatToHud, openResultCardSource, openCodexThreadFromRailSearch, openChatForAgentChip, openMemoAskInChat, syncMaximizeHudEdge, openAgentCreate, layRoomOnDesk,
      pinCardToSideDock, sendChatCardToSideStack, popChatCardToCanvas, toggleSideDockFromUserAction, pressDockChat, panelChat, chatRoomBeside, talkStays: card => typeof talkStays === 'function' && talkStays(card), openAttentionNotice: model => { attentionModel = model; openAttentionNotice(); }, spawnSettingsCard, openTalkPlace: (...args) => openTalkPlace(...args),
      revealChatAnswer, openAgentTalk, brief, panelChanged, setPanel: panel => { sideDockInstance = panel; } })`,
  ].join('\n'), given, { filename: 'eg-desk-surface.uc.js (side place)' })
  const panel = SideDock.createSideDock({ window, document, el, deskIcon: () => el('span'), readPref: key => saved[key] ?? null, writePref: (key, value) => { saved[key] = plain(value) }, onRequestCanvasHost: () => canvas, staysInPanel: card => api.talkStays(card), onLayoutChange: info => api.panelChanged(info), onCardLeft: () => calls.push(['taken out']) })
  api.setPanel(panel)
  const select = api.bridge.selectThread
  api.bridge.selectThread = function (...args) { selects.push(args[0]); return select.apply(this, args) }
  const w = { ...api, state, codex: state.codex, calls, saved, panel, document, canvas, el, timers, selects,
    goTo(host) { far = host === 'virtual PC' },
    scrolled: card => card.querySelector('.egd-codex-messages').scrollTop,
    flush() { for (const fn of timers.splice(0)) fn() },
    type(card, text) { card.input.value = text; w.writeInChatCard(card); api.bridge.setDraft(text, api.chatCardRoom(card).id) },
    // What the person has before them: the rooms on the Desk and in the panel, whether the panel is open and the old one is not.
    look() {
      const rooms = kept => api.chatCardsOnDesk().filter(card => panel.isPinned(card) === kept).map(card => { const { id, view } = api.chatCardRoom(card); return view === 'list' ? '목록' : id })
      return { desk: rooms(false), panel: rooms(true), open: panel.isVisible(), old: state.hudOpen }
    },
    inPlace: () => api.chatCardsOnDesk().find(card => panel.isPinned(card)) || null,
    keysIn: () => api.chatCardsOnDesk().find(card => card.contains(document.activeElement)) || null,
  }
  for (const [id, where, view = 'conversation'] of cards) {
    Object.assign(state.codex, { activeThreadId: id, hudView: view })
    const card = api.spawnCodexChatCard(1, 1, { another: true })
    if (where === 'panel') { panel.pinCard(card); if (view === 'list') card._chatRoom.shown = id }
  }
  if (hud) { state.hudOpen = true; state.hudApp = 'chat'; hudNode.classList.remove('egd-hud-hidden') }
  timers.length = calls.length = selects.length = 0
  document.activeElement = null
  return w
}

const waits = id => SurfaceAttention.noteChatEvent(SurfaceAttention.emptyAttention(), { event: 'approval.required', conversationId: `conv-${id}`, runId: `run-${id}`, details: {} }, { chatVisible: false, agentName: '지안', roomId: id })
// Every way a conversation is asked for by itself.
const WAYS = {
  '⌘K와 기억 지도': (w, id) => w.openCodexThreadFromRailSearch(id),
  '결과 카드': (w, id) => { const thread = w.codex.threads.find(item => item.id === id); return w.openResultCardSource({ source: { conversationId: thread.conversationId, answerId: `m-${id}`, messageId: `m-${id}`, threadId: id } }) },
  '알림': (w, id) => w.openAttentionNotice(waits(id)),
  '메모의 대화에서 보기': (w, id) => w.openMemoAskInChat({ threadId: id }),
  '자료 넣기': (w, id) => w.bridge.addInputSources(id, [{ id: `s-${id}`, kind: 'memo', title: '자료' }]),
  '대화 방을 고르는 다른 자리': (w, id) => w.bridge.selectThread(id, { openConversation: true, beside: true }),
}

test('어느 길로 열어도 오른쪽 같은 자리에 열리고, 책상에 꺼내 둔 카드와 예전 패널은 그대로다', () => {
  for (const [way, open] of Object.entries(WAYS)) {
    const w = desk()
    open(w, 'b')
    same(w.look(), { desk: ['a'], panel: ['b'], open: true, old: false }, way)
    const place = w.inPlace()
    assert.equal(w.writtenChatCard(), place, `${way}: 말은 그 자리에 쓴다`)
    assert.equal(w.keysIn(), place, `${way}: 글쇠도 그 자리에 있다`)
    open(w, 'c')
    same(w.look(), { desk: ['a'], panel: ['c'], open: true, old: false }, way)
    assert.equal(w.inPlace(), place, `${way}: 새 자리를 만들지 않는다`)
    open(w, 'a')
    same(w.look(), { desk: ['a'], panel: ['c'], open: true, old: false }, `${way}: 책상에 놓인 대화는 그 카드로 간다`)
    assert.notEqual(w.writtenChatCard(), place, way)
    assert.ok(!w.calls.some(([what]) => what === 'old panel'), way)
  }
})

test('대화 카드가 하나도 없을 때도, 큰 화면으로 보고 있을 때도 같은 자리다', () => {
  for (const [way, open] of Object.entries(WAYS)) {
    const none = desk({ cards: [], active: 'c' })
    open(none, 'b')
    same(none.look(), { desk: [], panel: ['b'], open: true, old: false }, way)
    const large = desk()
    large.state.cardFullscreen = { cardId: 'some-file', mode: 'focus', hudMode: 'hidden' }
    open(large, 'b')
    same(large.look(), { desk: ['a'], panel: ['b'], open: true, old: false }, `${way}: 크게 볼 때`)
    assert.ok(large.state.cardFullscreen, `${way}: 크게 보던 것은 그대로`)
  }
})

test('스위치가 꺼져 있으면(목록만, 두 걸음만) 앞과 똑같이 책상에 카드가 놓인다', () => {
  for (const options of [{ on: false }, { on: false, lists: false }, { on: true, lists: false }]) for (const [way, open] of Object.entries(WAYS)) {
    if (way === '자료 넣기') continue
    if (way === '알림' && options.lists === false) continue
    const w = desk(options)
    open(w, 'b')
    same(w.look(), { desk: ['a', 'b'], panel: [], open: false, old: false }, `${way} ${JSON.stringify(options)}`)
    assert.ok(!Object.keys(w.saved).length, way)
  }
  const w = desk({ on: false, cards: [] })
  w.openCodexThreadFromRailSearch('b')
  same(w.look(), { desk: [], panel: [], open: false, old: true }, '카드가 없으면 예전 패널')
  const dock = desk({ on: false, cards: [] })
  dock.pressDockChat()
  same(dock.look(), { desk: ['a'], panel: [], open: false, old: false }, '아래 막대는 책상에 카드를 놓는다')
  const empty = desk({ on: false })
  empty.toggleSideDockFromUserAction()
  same([empty.panel.isEmptyOpen(), empty.look().panel], [true, []])
})

test('접혀 있던 자리는 펴지고, 다른 탭 뒤에 있던 자리는 앞으로 나온다', () => {
  for (const [way, open] of Object.entries(WAYS)) {
    const w = desk({ cards: [['a', 'desk'], ['b', 'panel']] }), memo = w.canvas.appendChild(w.el('div', { id: 'memo', class: 'egd-canvas-card' }))
    w.panel.pinCard(memo); w.panel.setCollapsed(true)
    open(w, 'b')
    assert.equal(w.panel.isVisible(), true, way)
    assert.equal(w.panel.activeEntry().card, w.inPlace(), way)
    same(w.look().panel, ['b'], way)
  }
})

test('Agent를 오가도 쓰다 만 글은 Agent마다 남는다', () => {
  const w = desk({ cards: [['b', 'panel']] }), place = w.inPlace()
  w.type(place, '쓰다 만 글')
  w.openAttentionNotice(waits('c'))
  same([w.look().panel, place.input.value], [['c'], ''], '부른 Agent의 대화가 바로 나온다')
  w.type(place, '둘째')
  w.openCodexThreadFromRailSearch('b')
  same([w.look().panel, place.input.value], [['b'], '쓰다 만 글'])
  w.openAttentionNotice(waits('c'))
  assert.equal(place.input.value, '둘째')
})

test('Agent 이름표를 누르면 그 Agent의 대화가 나온다', () => {
  const w = desk({ cards: [['a', 'desk'], ['c', 'panel']] }), place = w.inPlace()
  w.type(place, '쓰던 글')
  assert.ok(w.openChatForAgentChip('b'))
  same(w.look(), { desk: ['a'], panel: ['b'], open: true, old: false })
  w.openCodexThreadFromRailSearch('c')
  assert.equal(place.input.value, '쓰던 글')
  const off = desk({ on: false, cards: [['a', 'desk']] })
  off.openChatForAgentChip('b')
  same(off.look().desk, ['a'], '꺼져 있으면 보던 대화 그대로')
  assert.match(surface, /chip\._egdRoomId = view\.remember\?\.threadId \|\| null;/)
  assert.equal(surface.split('openChatForAgentChip(agentChipFrom(ev.target)._egdRoomId);').length, 3, '누르기와 글쇠가 같은 대화로 간다')
})

test('아래 막대의 대화: 자리에 있던 대화, 없으면 마지막에 보던 대화, 그것도 없으면 Agent 목록', () => {
  const there = desk({ cards: [['b', 'panel'], ['a', 'desk']] })
  there.panel.setCollapsed(true); there.pressDockChat()
  same(there.look(), { desk: ['a'], panel: ['b'], open: true, old: false })
  assert.equal(there.writtenChatCard(), there.inPlace())
  const key = AgentSidePlace.AGENT_SIDE_PLACE_PREF_KEY
  const last = desk({ prefs: { [key]: { threadId: 'c' } } }); last.pressDockChat()
  same(last.look(), { desk: ['a'], panel: ['c'], open: true, old: false })
  const none = desk({ cards: [], active: 'b' }); none.pressDockChat()
  same(none.look().panel, ['b'], '책상에 놓인 데가 없으면 지금 대화')
  for (const threadId of ['a', 'gone', 7]) {
    const w = desk({ prefs: { [key]: { threadId } } }); w.pressDockChat()
    same(w.look(), { desk: ['a'], panel: ['목록'], open: true, old: false }, `책상에 놓였거나 없어진 대화: ${threadId}`)
  }
  const again = desk({ cards: [['b', 'panel']] }), place = again.inPlace(); again.pressDockChat(); again.pressDockChat()
  assert.equal(again.inPlace(), place); assert.equal(again.look().open, true)
})

test('마지막에 보던 대화는 따로 적고, 사이드 패널의 저장 값에는 섞지 않는다', () => {
  const key = AgentSidePlace.AGENT_SIDE_PLACE_PREF_KEY, w = desk()
  assert.notEqual(key, SideDock.SIDE_DOCK_PREF_KEY)
  w.openCodexThreadFromRailSearch('b'); w.bridge.emit()
  same(w.saved[key], { threadId: 'b' })
  const writes = () => w.calls.filter(([what, at]) => what === 'saved' && at === key).length, before = writes()
  w.type(w.inPlace(), '글'); w.bridge.emit(); w.bridge.emit()
  assert.equal(writes(), before, '같은 대화이면 다시 적지 않는다')
  w.openCodexThreadFromRailSearch('c'); w.bridge.emit()
  same(w.saved[key], { threadId: 'c' })
  const dock = w.saved[SideDock.SIDE_DOCK_PREF_KEY]
  same(Object.keys(dock).sort(), Object.keys(SideDock.normalizeSideDockPrefs(dock, 1440)).sort())
  assert.ok(!JSON.stringify(dock).includes('threadId'))
  w.writeInChatCard(w.chatCardsOnDesk().find(card => !w.panel.isPinned(card))); w.bridge.emit()
  same(w.saved[key], { threadId: 'c' }, '책상 카드에 말하는 것은 자리를 바꾸지 않는다')
})

test('새 대화도 책상에 카드를 더하지 않고 그 자리에서 시작한다', () => {
  const w = desk()
  w.bridge.createThread('dm', { openConversation: true, agentProfileId: 'p-jian', profileEnabled: true })
  same([w.look().desk, w.look().panel.length, w.look().open], [['a'], 1, true])
  assert.equal(w.look().panel[0], w.codex.activeThreadId)
})

test('메모에서 물을 때는 메모에 그대로 있고, 접힌 패널은 저절로 펴지지 않는다', () => {
  const quiet = w => { const back = w.chatRoomBeside('b'); w.codex.hudView = 'conversation'; w.bridge.selectThread('b', { openConversation: true }); return back?.({ quiet: true }) }
  const none = desk(), memo = none.canvas.appendChild(none.el('div', { id: 'memo', class: 'egd-canvas-card' }))
  none.state.activeEntityId = 'memo'
  const made = quiet(none)
  same(none.look(), { desk: ['a'], panel: ['b'], open: false, old: false }); assert.equal(none.writtenChatCard(), made)
  same([none.document.activeElement, none.state.activeEntityId], [null, 'memo'], '글쇠와 고른 카드는 메모에 남는다')
  const folded = desk({ cards: [['a', 'desk'], ['c', 'panel']] }); folded.panel.setCollapsed(true); quiet(folded)
  same(folded.look(), { desk: ['a'], panel: ['b'], open: false, old: false })
  const behind = desk({ cards: [['a', 'desk'], ['c', 'panel']] }), note = behind.canvas.appendChild(behind.el('div', { id: 'note', class: 'egd-canvas-card' })); behind.panel.pinCard(note); quiet(behind)
  assert.equal(behind.panel.activeEntry().card, note, '보고 있던 탭이 앞에 남는다')
  assert.ok(memo.isConnected)
})

test('예전 패널을 열던 길은 모두 이 자리로 오고, 열려 있던 예전 패널은 닫힌다', () => {
  const w = desk({ cards: [], hud: true, active: 'b' })
  w.toggleHUD('chat', '대화', { preserveConversation: true })
  same(w.look(), { desk: [], panel: ['b'], open: true, old: false })
  const search = desk({ cards: [], hud: true, active: 'a' }); search.openCodexThreadFromRailSearch('b')
  same(search.look(), { desk: [], panel: ['b'], open: true, old: false })
  for (const on of [true, false]) { // 크게 볼 때 가장자리에서 예전 패널을 엿보던 길
    const large = desk({ on, cards: [], active: 'b' }), edge = large.canvas.appendChild(large.el('div', { id: 'egd-maximize-hud-edge' }))
    large.state.cardFullscreen = { cardId: 'x', mode: 'maximized', hudMode: 'hidden' }
    large.syncMaximizeHudEdge()
    assert.equal(edge.hidden === true, on)
    large.state.peekChatForAttention()
    same([large.look().old, large.look().panel], [!on, []])
  }
  const pc = desk({ cards: [], vpc: true }); pc.toggleHUD('chat', '대화', { preserveConversation: true })
  same([pc.look().old, pc.look().panel], [true, []], '가상 PC의 대화는 아직 제 화면에 있다')
})

test('패널에 아무것도 없을 때 패널을 열면 빈 안내가 아니라 대화가 나온다', () => {
  const w = desk({ cards: [['a', 'desk']] })
  w.toggleSideDockFromUserAction()
  same([w.panel.isEmptyOpen(), w.look()], [false, { desk: ['a'], panel: ['목록'], open: true, old: false }])
  w.toggleSideDockFromUserAction(); assert.equal(w.look().open, false)
  w.toggleSideDockFromUserAction(); same(w.look().panel, ['목록']); assert.equal(w.look().open, true)
  const quick = desk(); quick.panelChat.run()
  same(quick.look().desk, ['a'], '책상에 꺼내 둔 카드를 끌어오지 않는다')
})

test('두 번째 대화 카드를 고정하면 자리가 그 대화로 바뀌고, 앞의 대화는 쓰던 글과 함께 목록에 남는다', () => {
  for (const pin of [(w, card) => w.pinCardToSideDock(card), (w, card) => w.sendChatCardToSideStack(card), (w) => w.dockCodexChatToHud()]) {
    const w = desk({ cards: [['b', 'panel'], ['a', 'desk']] }), before = w.inPlace(), a = w.writtenChatCard()
    w.type(before, '지안에게 쓰던 글'); w.writeInChatCard(a)
    pin(w, a)
    same(w.look(), { desk: [], panel: ['a'], open: true, old: false })
    same([w.inPlace() === a, before.isConnected, w.panel.getLayoutMode()], [true, false, 'tabs'])
    assert.ok(w.calls.some(([what]) => what === 'together'), '⌘Z 한 번에 함께 돌아간다')
    w.openCodexThreadFromRailSearch('b')
    assert.equal(a.input.value, '지안에게 쓰던 글')
    w.popChatCardToCanvas(a)
    same(w.look().desk, ['b'], '캔버스로 꺼내면 책상의 카드가 된다')
  }
  const off = desk({ on: false, cards: [['b', 'panel'], ['a', 'desk']] }); off.pinCardToSideDock(off.writtenChatCard())
  same(off.look().panel, ['b', 'a'], '꺼져 있으면 두 카드가 함께 선다')
})

test('대화 칸은 패널의 첫 칸이다', () => {
  const w = desk(), memo = w.canvas.appendChild(w.el('div', { id: 'memo', class: 'egd-canvas-card' }))
  w.panel.pinCard(memo); w.openCodexThreadFromRailSearch('b')
  same(w.panel.listEntries().map(entry => entry.id), [w.inPlace().id, 'memo'])
  assert.equal(w.panel.activeEntry().card, w.inPlace())
})

test('Agent 편집은 그 자리에서 열리고, 돌아오면 보던 대화와 쓰던 글이 그대로다', () => {
  const w = desk({ cards: [['a', 'desk'], ['b', 'panel']] }), place = w.inPlace()
  w.type(place, '쓰다 만 글')
  const card = w.spawnSettingsCard({ tab: 'agents', profileId: 'p-jian' })
  same(w.calls.filter(([what]) => what === 'settings'), [['settings', 'agents', 'p-jian']])
  same([w.panel.isPinned(card), w.panel.activeEntry().card === card, w.look().panel], [true, true, ['b']])
  const back = card.querySelector('.egd-settings-back-to-talk')
  same([back.textContent, back.getAttribute('title')], ['← 대화로', '지안 대화로 돌아가기'])
  back.click()
  assert.equal(card.isConnected, false, '잠깐 빌린 설정은 책상에 남지 않는다')
  same([w.panel.activeEntry().card, w.writtenChatCard(), w.keysIn()].map(node => node === place), [true, true, true])
  assert.equal(place.input.value, '쓰다 만 글')
})

test('Agent 편집: 쓰던 칸이 있으면 닫지 않고, 책상에 있던 설정 카드는 제자리로 돌아간다', () => {
  const w = desk({ cards: [['b', 'panel']] }), made = { detail: 1 }
  const form = (w.openAgentCreate(made), w.document.querySelector('.egd-settings-card'))
  same([w.panel.isPinned(form), form.writing], [true, true])
  form.querySelector('.egd-settings-back-to-talk').click()
  same([form.isConnected, w.panel.isPinned(form), w.panel.activeEntry().card === w.inPlace()], [true, true, true], '쓰던 편집 칸은 옆 탭에 남는다')
  const lent = desk({ cards: [['b', 'panel']] }), own = lent.spawnSettingsCard({ tab: 'agents' }); lent.panel.unpinCard(own, { focus: false }); lent.calls.length = 0
  assert.equal(lent.spawnSettingsCard({ tab: 'agents', profileId: 'p' }), own)
  assert.equal(lent.panel.isPinned(own), true)
  assert.equal(own.querySelectorAll('.egd-settings-back-to-talk').length, 1)
  own.querySelector('.egd-settings-back-to-talk').click()
  same([own.isConnected, lent.panel.isPinned(own), own.querySelectorAll('.egd-settings-back-to-talk').length], [true, false, 0])
  assert.ok(!lent.calls.some(([what]) => what === 'moved'), '빌렸다 돌려준 것은 되돌릴 걸음이 아니다')
  const off = desk({ on: false, cards: [['b', 'panel']] }), old = off.spawnSettingsCard({ tab: 'agents', profileId: 'p' })
  same([off.panel.isPinned(old), old.querySelectorAll('.egd-settings-back-to-talk').length], [false, 0])
})

test('책상 카드의 대화에서 연 Agent 편집은 그 책상 카드로 돌아간다', () => {
  const w = desk({ cards: [['a', 'desk']] }), a = w.writtenChatCard(), card = w.spawnSettingsCard({ tab: 'agents', profileId: 'p' })
  assert.equal(w.panel.isPinned(card), true)
  card.querySelector('.egd-settings-back-to-talk').click()
  same([w.writtenChatCard() === a, w.look()], [true, { desk: ['a'], panel: [], open: false, old: false }])
})

// The place is there, and out of sight.
const HIDDEN = {
  '접힌 패널': w => w.panel.setCollapsed(true),
  '다른 탭 뒤': w => w.panel.pinCard(w.canvas.appendChild(w.el('div', { id: 'memo', class: 'egd-canvas-card' }))),
}
const settled = w => { for (let i = 0; i < 4; i++) w.flush(); return w }
const said = (id, more = {}) => ({ messages: [{ id: `m-${id}`, role: 'assistant', content: '답', answerId: `m-${id}`, conversationId: `conv-${id}`, at: 420, ...more }] })

test('책상 카드에 말하고 있을 때도, 가려진 패널의 대화를 부르면 한 번에 열리고 글쇠와 읽던 줄이 그 자리에 있다', () => {
  const ways = { ...WAYS, 'Agent 이름표': (w, id) => w.openChatForAgentChip(id) }
  for (const [hidden, hide] of Object.entries(HIDDEN)) for (const [way, open] of Object.entries(ways)) {
    const at = `${way}, ${hidden}`, w = desk({ cards: [['b', 'panel'], ['a', 'desk']] }), place = w.inPlace()
    place.kept.set('b', 120); hide(w); settled(w); w.selects.length = 0
    open(w, 'b'); settled(w)
    same(w.look(), { desk: ['a'], panel: ['b'], open: true, old: false }, at)
    same([w.panel.activeEntry().card === place, w.writtenChatCard() === place, w.keysIn() === place], [true, true, true], at)
    assert.equal(w.selects.length, way === '자료 넣기' ? 0 : 1, `${at}: 대화를 두 번 읽지 않는다`)
    assert.equal(w.scrolled(place), 120, `${at}: 맨 아래로 밀리지 않는다`)
  }
})

test('가려진 패널에서도 알림은 기다리는 물음으로, 찾은 말은 그 말로 간다', () => {
  for (const [hidden, hide] of Object.entries(HIDDEN)) for (const cards of [[['b', 'panel'], ['a', 'desk']], [['a', 'desk'], ['b', 'panel']]]) {
    const asks = desk({ cards, rooms: { b: said('b', { asks: 'run-b', at: 350 }) } }); hide(asks); settled(asks)
    asks.openAttentionNotice(waits('b')); settled(asks)
    assert.equal(asks.scrolled(asks.inPlace()), 334, `알림, ${hidden}`)
    const found = desk({ cards, rooms: { b: said('b', { at: 350 }) } }); hide(found); settled(found)
    found.codex.revealMessage = { threadId: 'b', messageId: 'm-b' }; found.openCodexThreadFromRailSearch('b'); settled(found)
    assert.equal(found.scrolled(found.inPlace()), 334, `⌘K로 찾은 말, ${hidden}`)
  }
})

test('전에 여러 대화를 고정해 두셨으면, 부른 대화가 그 탭에서 나온다', () => {
  const w = desk({ cards: [['b', 'panel'], ['c', 'panel'], ['a', 'desk']] }), [b, c] = w.chatCardsOnDesk().filter(card => w.panel.isPinned(card))
  same([w.chatCardRoom(b).id, w.panel.activeEntry().card === c], ['b', true])
  w.openCodexThreadFromRailSearch('b')
  same([w.look(), w.panel.activeEntry().card === b, w.keysIn() === b, w.selects], [{ desk: ['a'], panel: ['b', 'c'], open: true, old: false }, true, true, ['b']])
})

test('책상 카드의 목록에서 고른 대화가 가려진 패널에 있어도, 읽던 줄에서 나온다', () => {
  for (const [hidden, hide] of Object.entries(HIDDEN)) {
    const w = desk({ cards: [['b', 'panel'], ['a', 'desk']] }), place = w.inPlace()
    place.kept.set('b', 120); hide(w); settled(w)
    w.bridge.setHudView('list'); w.bridge.selectThread('b', { openConversation: true }); settled(w)
    same([w.look(), w.keysIn() === place, w.scrolled(place)], [{ desk: ['a'], panel: ['b'], open: true, old: false }, true, 120], hidden)
  }
})

test("기억 지도의 '답변으로 가기'는 가려져 있던 패널에서도 그 답변에 멈춘다", () => {
  const rooms = { b: said('b', { at: 700 }), c: { ...said('c'), agentProfileId: 'p-b' } } // c: another room of the same Agent, read in the same talk
  for (const [hidden, hide] of Object.entries({ ...HIDDEN, '보이는 패널': () => {} })) for (const cards of [[['a', 'desk'], ['b', 'panel']], [['b', 'panel'], ['a', 'desk']]]) for (const [id, at] of [['b', 700], ['c', 420]]) {
    const w = desk({ cards, rooms }), place = w.inPlace(), words = `${id}, ${hidden}, ${cards[1][1]}`
    place.kept.set('b', 100); place.kept.set('c', 100); hide(w); settled(w)
    assert.equal(w.revealChatAnswer({ conversationId: `conv-${id}`, answerId: `m-${id}` }), true)
    settled(w)
    assert.equal(w.scrolled(place), at, words)
    same([w.look().open, w.panel.activeEntry().card === place, w.keysIn() === place], [true, true, true], words)
  }
})

test('처음 말 거는 Agent의 얼굴을 눌러도 책상에 꺼내 둔 대화는 그대로고, 새 대화는 패널에서 열린다', () => {
  for (const cards of [[['a', 'desk']], [['b', 'panel'], ['a', 'desk']]]) {
    const w = desk({ cards }), a = w.writtenChatCard()
    w.openAgentTalk('p-new')
    const id = w.codex.activeThreadId, place = w.inPlace()
    assert.ok(!['a', 'b', 'c'].includes(id))
    same([w.look(), w.chatCardRoom(a).id, w.keysIn() === place], [{ desk: ['a'], panel: [id], open: true, old: false }, 'a', true])
  }
  const off = desk({ on: false }); off.openAgentTalk('p-new')
  same(off.look(), { desk: [off.codex.activeThreadId], panel: [], open: false, old: false }, '꺼져 있으면 앞과 같다')
})

test("설정을 따로 부르면 '← 대화로'가 남지 않고, 그 설정은 대화를 따라 닫히지 않는다", () => {
  const w = desk({ cards: [['b', 'panel']] }), card = w.spawnSettingsCard({ tab: 'agents', profileId: 'p' }), backs = () => card.querySelectorAll('.egd-settings-back-to-talk').length
  assert.equal(backs(), 1)
  w.openCodexThreadFromRailSearch('b')
  for (const options of [{ tab: 'account' }, undefined]) {
    assert.equal(w.spawnSettingsCard(options), card)
    same([backs(), w.panel.activeEntry().card === card], [0, true])
  }
  w.spawnSettingsCard({ tab: 'agents', profileId: 'p' })
  assert.equal(backs(), 1)
  card.querySelector('.egd-settings-back-to-talk').click()
  same([card.isConnected, w.panel.isPinned(card), backs()], [true, true, 0])
})

test('책상 대화에서 Agent 편집을 열어 펴진 패널은, 돌아오면 다시 접힌다', () => {
  for (const folded of [true, false]) {
    const w = desk({ cards: [['b', 'panel'], ['a', 'desk']] }), a = w.writtenChatCard()
    if (folded) w.panel.setCollapsed(true)
    w.spawnSettingsCard({ tab: 'agents', profileId: 'p' })
    const card = w.spawnSettingsCard({ tab: 'agents', profileId: 'q' }) // another Agent, from the same conversation
    assert.equal(w.look().open, true)
    card.querySelector('.egd-settings-back-to-talk').click()
    same([w.look(), w.writtenChatCard() === a], [{ desk: ['a'], panel: ['b'], open: !folded, old: false }, true])
  }
  const w = desk({ cards: [['a', 'desk'], ['b', 'panel']] }); w.panel.setCollapsed(true)
  w.spawnSettingsCard({ tab: 'agents' }).querySelector('.egd-settings-back-to-talk').click()
  assert.equal(w.look().open, true, '패널의 대화로 돌아올 때는 접지 않는다')
  const half = desk({ cards: [['b', 'panel'], ['a', 'desk']] }); half.panel.setCollapsed(true); half.openAgentCreate({ detail: 1 })
  half.document.querySelector('.egd-settings-back-to-talk').click()
  same([half.look().open, half.document.querySelector('.egd-settings-card').writing], [true, true], '쓰던 편집 칸은 접어 감추지 않는다')
})

test('목록이 떠 있을 때 브리핑에서 묻거나 카드를 넣으면, 쓸 수 있는 대화가 나와 거기에 들어간다', () => {
  const ask = w => { assert.equal(w.brief.onAskAboutBrief({ title: '표' }, '이 표를 설명해 주세요'), true); return w.writtenChatCard() }
  const put = w => { w.brief.attachHere(w.canvas.appendChild(w.el('div', { id: 'file', class: 'egd-canvas-card' }))); settled(w); return w.writtenChatCard() }
  const lists = {
    '대화 위에 연 목록': () => desk({ cards: [['b', 'panel', 'list']] }),
    '처음부터 목록': () => { const w = desk({ cards: [], active: 'b', rooms: { b: { messages: [] } } }); w.pressDockChat(); return w }, // nothing was said in it: the person chooses first
  }
  for (const [way, make] of Object.entries(lists)) {
    const asked = make(); same(asked.look().panel, ['목록'], way)
    const card = ask(asked)
    same([asked.look(), card === asked.inPlace(), card.input.value.trim()], [{ desk: [], panel: ['b'], open: true, old: false }, true, '이 표를 설명해 주세요'], way)
    const given = make(); put(given)
    same([given.look().panel, given.calls.filter(([what]) => what === 'attached')], [['b'], [['attached', 'file', true]]], way)
  }
  const lies = desk({ cards: [['a', 'desk']], ids: ['a'] }), a = lies.writtenChatCard(); lies.toggleSideDockFromUserAction()
  same(lies.look().panel, ['목록'])
  same([ask(lies) === a, a.input.value.trim(), lies.look().desk], [true, '이 표를 설명해 주세요', ['a']], '하나뿐인 대화가 책상에 있으면 그 카드에 쓴다')
  const over = desk({ cards: [['a', 'desk', 'list']], ids: ['a'] }), own = over.writtenChatCard(); own._chatRoom.shown = 'a'
  same([ask(over) === own, own.input.value.trim(), over.look()], [true, '이 표를 설명해 주세요', { desk: ['a'], panel: [], open: false, old: false }], '책상 카드의 목록 아래 있던 대화는 그 카드에 다시 나온다')
})

test('가상 PC를 보는 동안에도 패널에 선 대화의 탭과 머리는 그대로다', () => {
  const w = desk({ cards: [['b', 'panel']] }), close = () => w.document.querySelectorAll('[data-testid="side-dock-tab-close"]').length
  assert.equal(close(), 0)
  w.goTo('virtual PC'); w.panel.refreshTabs()
  assert.equal(close(), 0)
})

test('결과 카드와 메모에서 부른 대화가 패널에 서 있으면, 책상 카드처럼 올리거나 찾아가지 않는다', () => {
  for (const way of ['결과 카드', '메모의 대화에서 보기']) for (const hide of [() => {}, ...Object.values(HIDDEN)]) {
    const w = desk({ cards: [['b', 'panel'], ['a', 'desk']] }); hide(w); w.calls.length = 0
    WAYS[way](w, 'b'); settled(w)
    same(w.calls.filter(([what]) => what === 'camera' || what === 'lifted'), [], way)
    WAYS[way](w, 'a')
    same(w.calls.filter(([what]) => what === 'camera').at(-1), ['camera', 'desk'], `${way}: 책상의 대화는 앞처럼 보러 간다`)
  }
})

test("대화 카드 머리의 '오른쪽 패널로 옮기기'는 켜져 있는 동안만 비키고, '사이드 패널에 고정' 하나가 남는다", () => {
  const rule = section("      if (typeof agentSidePlaceOn === 'function' && typeof agentProjectsOn === 'function') { // EGDESK_AGENT_SIDE_PLACE: there is one panel", '      if (state.cardChromeLayer?.isCardChromeSubbar'), move = { style: { display: '' } }
  let tabs = 0
  const draw = on => { new Function('agentSidePlaceOn', 'agentProjectsOn', 'actions', 'sideDockInstance', rule)(on, () => true, { querySelector: sel => (sel === '[data-testid="chat-move-to-panel"]' ? move : null) }, { refreshTabs: () => { tabs += 1 } }); return move.style.display }
  same([draw(undefined), draw(() => false), draw(() => true), draw(() => true), draw(() => false)], ['', '', 'none', 'none', ''])
  assert.equal(tabs, 2, '스위치 값이 늦게 닿아도 탭은 그때 한 번 다시 그려진다')
})

test("자리에 선 대화 탭은 '사이드 패널에서 내리기'로 책상에 떨어지지 않는다", () => {
  const tabs = w => [...w.document.querySelectorAll('[data-testid="side-dock-tab"]')], down = tab => !!tab.querySelector('[data-testid="side-dock-tab-close"]')
  const w = desk({ cards: [['b', 'panel']] }), note = w.canvas.appendChild(w.el('div', { id: 'note', class: 'egd-canvas-card' })); w.panel.pinCard(note)
  same(tabs(w).map(down), [false, true], '옆에 고정한 다른 카드는 앞처럼 내린다')
  tabs(w)[0].dispatch('auxclick', { button: 1, preventDefault() {}, stopPropagation() {} })
  same(w.look().panel, ['b'], '가운데 단추로도 내려가지 않는다')
  w.panel.setLayoutMode('stack')
  same([...w.document.querySelectorAll('[data-testid="side-dock-stack-unpin"]')].map(button => button.hidden === true), [true, false])
  same(tabs(desk({ cards: [['a', 'panel'], ['b', 'panel']] })).map(down), [true, true], '전에 여러 장 고정해 두셨으면 한 장이 남을 때까지 내릴 수 있다')
  same(tabs(desk({ on: false, cards: [['b', 'panel']] })).map(down), [true])
})

test('목록에서 책상으로 끌어 놓은 대화는 앞처럼 카드가 된다', () => {
  const w = desk({ cards: [['c', 'panel']] }), place = w.inPlace()
  w.bridge.setHudView('list')
  w.layRoomOnDesk(() => { w.bridge.selectThread('b', { openConversation: true }); return 'b' }, { clientX: 300, clientY: 100 }, 'b', place.body)
  same(w.look(), { desk: ['b'], panel: ['c'], open: true, old: false })
})

test('스위치: 앞의 두 스위치와 함께일 때만 켜지고, 화면은 브리지가 알려 준 값만 본다', () => {
  const env = names => Object.fromEntries(names.map(name => [name, 'on'])), all = ['EGDESK_AGENT_CHAT_LIST', 'EGDESK_AGENT_PROJECTS', 'EGDESK_AGENT_SIDE_PLACE']
  same([[], all.slice(2), all.slice(0, 2), all.slice(1), [all[0], all[2]], all].map(names => Files.agentSidePlaceOn(env(names))), [false, false, false, false, false, true])
  assert.equal(Files.agentSidePlaceOn({ ...env(all), EGDESK_AGENT_SIDE_PLACE: '1' }), false)
  assert.match(read('../helper/codex-bridge-server.mjs'), /\.\.\.\(agentSidePlaceOn\(\) \? \{ agentSidePlace: true \} : \{\}\),/)
  assert.match(read('../helper/egdesk-real-engine-check.mjs'), /'EGDESK_AGENT_SIDE_PLACE',/)
  same([undefined, {}, { capabilities: { agentSidePlace: 'on' } }, { capabilities: { agentSidePlace: true } }].map(AgentSidePlace.agentSidePlaceEnabled), [false, false, false, true])
  assert.match(surface, /function agentSidePlaceOn\(\) \{ return agentProjectsOn\(\) && state\.codex\?\.agentSidePlaceUi === true; \}/)
  assert.match(surface, /agentSidePlaceUi: typeof AgentSidePlace !== 'undefined' && AgentSidePlace\.agentSidePlaceEnabled\(bridgeState\)/)
})

test('마지막에 보던 대화를 고르는 셈', () => {
  const pick = (saved, active, more = {}) => AgentSidePlace.talkToOpen({ saved, active, exists: id => id !== 'gone', lies: id => id === 'desk', empty: id => id === 'blank', ...more })
  same([pick({ threadId: 'x' }, 'y'), pick({ threadId: 'gone' }, 'y'), pick({ threadId: 'desk' }, 'y'), pick({ threadId: 'desk' }, 'desk'), pick(null, 'blank'), pick({ unreadable: true }, null)], ['x', 'y', 'y', null, null, null])
  assert.equal(pick(null, 'blank', { toWrite: true }), 'blank', '글을 쓰러 온 때는 빈 대화라도 연다')
})
