import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';
import { createDeskCardScrollRailController } from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs';
import * as BriefingState from '../overlay/resources/EGDeskBriefingState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function section(from, to) {
  const i = source.indexOf(from), j = source.indexOf(to, i + from.length);
  assert.ok(i >= 0 && j > i, from);
  return source.slice(i, j);
}
function makeMockNode(tag, { id = '', className = '', style = {}, scrollHeight = 0, clientHeight = 0, clientWidth = 0, offsetWidth = 0, offsetHeight = 0 } = {}) {
  const classes = new Set(className.split(/\s+/).filter(Boolean));
  const listeners = new Map();
  const children = [];
  const attrs = new Map();
  const node = {
    localName: tag,
    tagName: tag.toUpperCase(),
    id,
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c); },
    classList: {
      contains: c => classes.has(c),
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
    },
    dataset: {},
    style: {
      ...style,
      setProperty(k, v) { this[k] = v; },
    },
    isConnected: true,
    hidden: false,
    disabled: false,
    scrollTop: 0,
    scrollHeight,
    clientHeight,
    clientWidth,
    offsetWidth: offsetWidth || clientWidth,
    offsetHeight: offsetHeight || clientHeight,
    textContent: '',
    children,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(child) { children.push(child); child.parentNode = node; return child; },
    append(...kids) { kids.forEach(k => node.appendChild(k)); },
    remove() { node.isConnected = false; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, ev = {}) {
      const event = {
        type,
        button: 0,
        target: node,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        ...ev,
      };
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
      return event;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: node.clientWidth || 14, height: node.clientHeight || 200 };
    },
    querySelector(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const walk = (n) => {
        for (const c of n.children) {
          if (cls && c.classList.contains(cls)) return c;
          if (!cls && sel === `${c.localName}.${c.className.split(/\s+/).join('.')}`) return c;
          const found = walk(c);
          if (found) return found;
        }
        return null;
      };
      return walk(node);
    },
    querySelectorAll() {
      const out = [];
      const walk = (n) => { for (const c of n.children) { out.push(c); walk(c); } };
      walk(node);
      return out;
    },
  };
  return node;
}

test('the rail beside a card: its thumb never outgrows the rail a zoom shortened, and it shows while the pointer is on the card', () => {
  const card = makeMockNode('div', { id: 'chat', className: 'egd-canvas-card egd-chat-card', clientWidth: 420, clientHeight: 600 });
  const log = makeMockNode('div', { className: 'egd-codex-messages', scrollHeight: 1200, clientHeight: 500, clientWidth: 400 });
  log.style.overflowY = 'auto'; card.appendChild(log);
  const layer = makeMockNode('div', { id: 'egd-canvas-layer' }), chrome = makeMockNode('div', { id: 'egd-card-chrome-layer' });
  const timers = []; let height = 600;
  const rail = createDeskCardScrollRailController({ layer, state: { activeEntityId: 'chat', zoom: 1, surface: {} }, getChromeHost: () => chrome,
    computeChromeGeometry: item => ({ cardId: item.id, left: 500, top: 60, height, width: 18, zIndex: 40060 }),
    document: { getElementById: id => id === 'chat' ? card : null, createElement: tag => makeMockNode(tag), documentElement: makeMockNode('html') },
    window: { getComputedStyle: item => ({ overflowY: item.style.overflowY || 'visible' }), setTimeout: fn => timers.push(fn), clearTimeout() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {} } });
  rail.syncImmediate();
  const bar = rail.element, thumb = bar.querySelector('.egd-card-scroll-rail-thumb');
  assert.equal(bar.dataset.visible, '1');
  height = 220; // what one zoom step writes: the new box only
  rail.syncGeometry({ cardId: 'chat', left: 700, top: 300, height, width: 18, zIndex: 40060 });
  assert.equal(bar.style.height, '220px');
  const top = Number(/translateY\((.*)px\)/.exec(thumb.style.transform)[1]);
  assert.ok(top + parseFloat(thumb.style.height) <= 220, `the thumb ends inside the rail (${thumb.style.height} at ${top})`);
  card.dispatch('pointerenter');
  assert.equal(bar.dataset.cardHover, '1', 'the pointer on the card shows it');
  card.dispatch('pointerleave');
  log.scrollTop = 250; log.dispatch('scroll');
  assert.deepEqual([bar.dataset.cardHover, bar.dataset.wheelActive], [undefined, undefined], 'an answer that moves the log with the pointer elsewhere does not');
  rail.dispose();
});

test('a rail at rest is not painted, but the pointer on its card or its place, the keyboard, a scroll and a drag paint it', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const rule = css.match(/#egd-card-scroll-rail\.egd-card-scroll-rail\[data-visible="1"\]:not\((.*)\) \{([^}]*)\}/);
  assert.match(rule?.[2] || '', /opacity: 0;/);
  assert.doesNotMatch(rule[2], /pointer-events|display|visibility/, 'its place still answers the pointer');
  assert.deepEqual(rule[1].split(', ').sort(), [':focus-within', ':has([aria-haspopup][aria-expanded="true"])', ':hover', '[data-card-hover="1"]', '[data-dragging="1"]', '[data-wheel-active="1"]']);
});

test('a redraw puts the new log where the person was before anything is painted', () => {
  const body = section('      const msgEl = body.querySelector(".egd-codex-messages");', '      if (focusOpenedRoom) {');
  class Log { constructor() { Object.assign(this, { dataset: { threadId: 'A', lastUserMessageId: 'u2', lastAnswerId: 'a1' }, scrollHeight: 3000, clientHeight: 300, scrollTop: 0, isConnected: true }); }
    getBoundingClientRect() { return { top: 0, bottom: 300, height: 300 }; } querySelectorAll() { return []; } querySelector() { return null; } appendChild() {} addEventListener() {} }
  const draw = messageState => {
    const log = new Log(), frames = [];
    vm.runInNewContext(`let pendingMessageScroll = null, newMessageNotice = null, askRevealThreadId = null, restoringComposerFocus = false; const taskScroll = null, inputState = null, activeThread = { id: 'A' };\n${body}`,
      { body: { querySelector: selector => selector === '.egd-codex-messages' ? log : null }, messageState, ChatHistoryView, buildCodexNewMessageButton: () => ({ remove() {} }),
        requestAnimationFrame: fn => frames.push(fn), state: { codex: {} }, Map, Set, Number, Array, Boolean });
    return { log, frames };
  };
  const newest = draw({ threadId: 'A', lastUserMessageId: 'u1', lastAnswerId: 'a1', top: 2700, atBottom: true, anchor: null });
  assert.ok(ChatHistoryView.atLogBottom(newest.log), `still at the newest message with ${newest.frames.length} frame waiting (top ${newest.log.scrollTop})`);
  const above = draw({ threadId: 'A', lastUserMessageId: 'u2', lastAnswerId: 'a1', top: 900, atBottom: false, anchor: null });
  assert.equal(above.log.scrollTop, 900, 'reading above keeps its place');
});

test('the attach window lists what is on the screen; the rest of the Board waits in one fold, and nothing is ticked before a hand ticks it', () => {
  const at = { page: [10, 10], note: [400, 10], away: [9000, 10], picked: [9000, 900] };
  const open = (ids, selected = [], inputSources = []) => {
    const el = (tag, props = {}, ...children) => ({ tag, props, children: children.flat().filter(child => child != null), appendChild(child) { this.children.push(child); return child; }, addEventListener() {}, remove() {}, querySelector: () => null });
    const panel = vm.runInNewContext(`${section('  function openChatInputPanel(', '\n  }\n')}\n  }\nopenChatInputPanel`, {
      el, coverCardsToAttach: () => () => {}, state: { codex: {} }, ChatState, getCodexThreadById: () => ({ id: 'dm', title: '방', inputSources }), InputContext: { inputSourceLocation: () => null }, window: { innerWidth: 1440, innerHeight: 900 },
      SurfaceState: { contextVisibleArea: (box, view) => Number(!!box && box.left < view.width && box.top < view.height) }, chatInputSources: list => list.map(id => ({ id: `s-${id}`, label: id, kind: 'file', sourceRef: { viewId: id } })),
      document: { getElementById: id => id === 'chat' ? { querySelector: () => ({}) } : at[id] ? { getBoundingClientRect: () => ({ left: at[id][0], top: at[id][1] }) } : null, documentElement: el('html'),
        querySelectorAll: selector => (selector === '.egd-entity-selected' ? selected : ids).map(id => ({ id })) } })('dm');
    const body = panel.children[1], names = node => node.children.filter(child => child.tag === 'label').map(child => child.children[0].props.data.viewId);
    const fold = body.children.find(child => child.tag === 'details');
    return { said: body.children.filter(child => child.tag === 'p' && child.props.data?.testid !== 'chat-attach-hint').map(child => child.children[0]), here: names(body), fold: fold && [fold.children[0].children[0], ...names(fold)], open: fold?.props.open,
      ticked: [...body.children, ...(fold?.children || [])].filter(child => child.tag === 'label' && child.children[0].checked).map(child => child.children[0].props.data.viewId) };
  };
  assert.deepEqual(open(['page', 'away', 'note', 'picked'], ['picked']), { said: [], here: ['page', 'note', 'picked'], fold: ['화면 밖 1개', 'away'], open: null, ticked: [] }, 'what was selected on the desk stays in sight, not ticked');
  assert.deepEqual(open(['away']).open, 'true', 'nothing on the screen: the fold is open');
  const kept = browserToolPermission => open(['page', 'away', 'note'], [], [{ kind: 'browser', sourceRef: { viewId: 'away' }, browserToolPermission }]);
  assert.deepEqual(kept('interact').here, ['page', 'away', 'note'], 'a page this conversation may operate is said in sight, wherever the page stands');
  assert.deepEqual(kept('observe').fold, ['화면 밖 1개', 'away'], 'looking at a page is no such leave');
  assert.deepEqual(open(['page']).fold, undefined);
  assert.deepEqual(open([]).said, ['열린 자료가 없습니다.']);
  assert.deepEqual(open(['page'], ['chat']).said, [], 'the chat card being written in is not a material left out');
  assert.deepEqual(open(['page'], ['gone']).said, ['선택한 요소 중 1개는 첨부할 수 없습니다.']);
});

test('with the attach window open a press on a card of the desk attaches it with what was ticked by hand, not with what was selected on the desk, closes the window and leaves nothing on the cards', () => {
  const made = (tag, props = {}, ...children) => {
    const node = { tag, props, style: {}, children: [], listeners: {}, appendChild(child) { child.parent = node; node.children.push(child); return child; },
      addEventListener(type, handler) { (node.listeners[type] ||= []).push(handler); }, remove() { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); }, querySelector: () => null, focus() { node.focused = true; } };
    for (const child of children.flat()) if (child != null) node.children.push(child);
    return node;
  };
  const card = (id, head) => Object.assign(made('div'), { id, querySelector: selector => selector === ':scope > .egd-card-header' && head ? { offsetHeight: head } : null, getBoundingClientRect: () => ({ left: 10, top: 10 }) });
  const cards = [card('page', 36), card('memo', 0), card('blocked', 36)], input = Object.assign(made('textarea'), { dataset: { threadId: 'dm' } }), sent = [];
  let composers = [input];
  const root = made('html'), codex = { activeThreadId: 'dm' }, sourceOf = view => view.id === 'blocked' ? null : { id: `s-${view.id}`, label: view.id, kind: 'file', sourceRef: { viewId: view.id } };
  const open = vm.runInNewContext(`${section('  function coverCardsToAttach(', '  function openChatInputPanel(')}${section('  function openChatInputPanel(', '\n  }\n')}\n  }\nopenChatInputPanel`, {
    el: made, state: { codex, codexBridge: { addInputSources: (id, sources) => sent.push([id, sources.map(source => source.label)]) } }, ChatState, getCodexThreadById: () => ({ id: 'dm', title: '방', inputSources: [] }),
    InputContext: { inputSourceLocation: () => null }, window: { innerWidth: 1440, innerHeight: 900 }, SurfaceState: { contextVisibleArea: () => 1 }, chatInputSourceForView: sourceOf,
    userSelectedChatSources: (id, sources) => [...sources], chatInputSources: ids => cards.filter(view => ids.includes(view.id)).map(sourceOf).filter(Boolean),
    document: { getElementById: id => cards.find(view => view.id === id) || null, documentElement: root,
      querySelectorAll: selector => selector === '.egd-entity-selected' ? [cards[0]] : selector === '.egd-codex-input' ? composers : cards } });
  const panel = open('dm'), covers = () => cards.flatMap(view => view.children);
  assert.deepEqual(cards.map(view => view.children.map(cover => cover.style.top)), [['36px'], ['0px'], []], 'the head of a card stays free, and a card that cannot be attached stays as it is');
  let stopped = 0;
  for (const type of ['pointerdown', 'mousedown', 'dblclick']) covers()[1].listeners[type][0]({ stopPropagation: () => { stopped++; } });
  assert.equal(stopped, 3, 'the press neither moves the card nor opens anything under it');
  const nodes = node => [node, ...(node.children || []).flatMap(nodes)], by = (root, id) => nodes(root).filter(node => node.props?.data?.testid === id);
  assert.deepEqual(by(panel, 'chat-attach-source').map(box => box.checked), [false, false], 'a card selected on the desk before is not ticked here');
  assert.equal(by(panel, 'chat-attach-confirm')[0].disabled, true, 'nothing is ticked yet');
  covers()[1].props.onclick({ stopPropagation() {} });
  assert.deepEqual(sent, [['dm', ['memo']]]);
  assert.deepEqual([covers().length, root.children.includes(panel), input.focused], [0, false, true]);
  const again = open('dm'), box = by(again, 'chat-attach-source')[0];
  box.checked = true; box.listeners.change[0]();
  assert.equal(by(again, 'chat-attach-confirm')[0].disabled, false);
  covers()[1].props.onclick({ stopPropagation() {} });
  assert.deepEqual(sent[1], ['dm', ['page', 'memo']], 'what was ticked by hand goes along');
  input.focused = false;
  open('dm').children[0].children[1].props.onclick();
  assert.equal(covers().length, 0, 'closing the window clears the cards too');
  assert.equal(input.focused, true, 'and the keys are back in the composer');
  assert.equal(sent.length, 2);
  // A Board's own '대화에 첨부' names its cards itself, and a press on one card still takes only that one.
  const board = open('dm', { viewIds: ['page', 'memo'] });
  assert.deepEqual(by(board, 'chat-attach-source').map(row => row.checked), [true, true]);
  covers()[1].props.onclick({ stopPropagation() {} });
  assert.deepEqual(sent[2], ['dm', ['memo']]);
  open('dm', { viewIds: ['page'] });
  covers()[1].props.onclick({ stopPropagation() {} });
  assert.deepEqual(sent[3], ['dm', ['page', 'memo']], "'대화에 첨부' pressed on one card: that card goes along with the next one pressed");
  const left = open('dm');
  left._closeAwayFromRoom();
  assert.equal(root.children.includes(left), true, 'still in its room');
  codex.activeThreadId = 'other';
  left._closeAwayFromRoom();
  assert.deepEqual([root.children.includes(left), covers().length], [false, 0], 'gone to another room, the window does not stay to attach in this one');
  codex.activeThreadId = 'dm';
  const kept = open('dm');
  kept._closeWithChat();
  assert.equal(root.children.includes(kept), true, 'another chat card was closed: this conversation is still written in');
  composers = [];
  kept._closeWithChat();
  assert.deepEqual([root.children.includes(kept), covers().length], [false, 0], 'its own chat card was closed: no card of the desk stays covered');
  const menu = open('dm', { viewIds: ['page'] });
  menu._closeWithChat();
  assert.equal(root.children.includes(menu), true, "a Board's '대화에 첨부' needs no chat card on the desk");
});

test('the run tag stays off the conversation that already shows the run, and back on when that conversation is not in view', () => {
  const run = (card, view = {}) => {
    const mark = { isConnected: true, hidden: false, dataset: {}, style: {}, getBoundingClientRect: () => ({ width: 200, height: 24 }) };
    const sync = vm.runInNewContext(`${section('  function agentOnsiteSaidInChat(', '  function agentOnsiteSyncAllBadgeInsets(')}\nagentOnsiteSyncBadgeInset`, {
      agentOnsitePresenceOn: () => true, AgentOn, state: { zoom: 1, codex: {} }, window: { innerWidth: 1440, innerHeight: 900 }, agentOnsiteReadRect: () => null,
      AGENT_ONSITE_INSET_LAYOUT: { badgeOutsetPx: 30, railGapPx: 8, insetPadPx: 6 }, document: { getElementById: () => null, documentElement: null }, Number, Math, Boolean });
    const log = { dataset: { threadId: view.showing || 'dm' }, getBoundingClientRect: () => ({ left: 900, right: 1300, top: 100, bottom: view.bottom || 600, height: 500 }) };
    sync({ isConnected: true, dataset: {}, classList: { contains: name => name === card }, _egdOnsiteThreadId: card === 'egd-chat-card' ? 'dm' : undefined,
      querySelector: selector => selector === '.egd-codex-messages' && card === 'egd-chat-card' && !view.list ? log : null, getBoundingClientRect: () => ({ left: 900, top: 60, right: 1300, bottom: 640, width: 400, height: 580 }) }, mark);
    return mark.dataset.egdOnsiteInChat === 'true';
  };
  assert.equal(run('egd-chat-card'), true, 'the conversation is on screen');
  assert.equal(run('egd-chat-card', { bottom: 1100 }), false, 'its newest line is below the window');
  assert.equal(run('egd-chat-card', { showing: 'other' }), false, 'the card shows another conversation');
  assert.equal(run('egd-chat-card', { list: true }), false, 'the card shows the list');
  assert.equal(run('egd-browser-card'), false, 'work on another card keeps its tag');
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  assert.match(css, /\.egd-chat-card > \.egd-agent-onsite\[data-egd-onsite-in-chat="true"\] \{ visibility: hidden; \}/);
});

const AUTH = { isLoggedIn: true, authMode: 'chatgpt', accountId: 'verified-account', accountEmail: 'verified-login' };
const PICK_PROJECT = '이번 요청의 프로젝트 연결을 다시 선택하고 전체 위치를 확인하세요.';

// The real send, busy rule and run projection of one room. Only the HTTP answer, the project check and the room's resume are stand-ins.
function desk({ capture = inputs => inputs.map(input => ({ id: input.id, snapshotId: `snap-${input.id}` })), live = [], resume = async () => true, project = async () => ({ ok: true }), reply = null, composers = [], assertScope = () => {}, cards = {}, selected = () => live, more = {} } = {}) {
  const protocol = ChatState.createChatProtocolState();
  const thread = { id: 'dm', type: 'dm', title: '방', engineId: 'codex', profileEnabled: false, messages: [], unreadCount: 0, conversationId: 'c1',
    bindingState: 'verified', bindingAccountKey: ChatState.codexAccountKey(AUTH), inputSources: [], briefingInputs: [] };
  const codex = { threads: [thread, { ...thread, id: 'other', conversationId: 'c2', messages: [] }], activeThreadId: 'dm', authStatus: AUTH, codexAccountKey: ChatState.codexAccountKey(AUTH), connected: true,
    threadDrafts: {}, threadDraftRevisions: {}, draft: '', liveRevision: 0, chatProtocol: protocol, messageThreadMap: {}, activityRoomGeneration: 0, chatCapabilities: ['send', 'stream'],
    engines: [{ id: 'codex', status: 'ready', profiles: [{ id: 'codex-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'chatgpt', account: AUTH.accountEmail } }] }],
    profileEngines: new Map(), isSending: false };
  const state = { codex, boards: { projections: {} }, contextSuggest: { byThread: {} } }, posts = [], notices = [], stand = { resume };
  let runs = 0, draws = 0;
  const sandbox = { Date, Math, console, structuredClone, state, protocol, ChatState, BoardThread, SELF_MEMBER: '나', cloneJson: value => JSON.parse(JSON.stringify(value)),
    findThreadIndexById: id => codex.threads.findIndex(item => item.id === id), memoReadWatches: new Map(), observeMemoReadWatch() {}, markUserMessagesReadBy() {}, attachMemoRepliesFromRun() {},
    memoAskSendReservations: new Map(), clearMemoManualSendNotice: () => false, showMemoManualSendNotice() {}, watchMemoRead: () => ({ current: () => true, release() {} }), scheduleDeskSessionSave() {}, boardNotice: text => notices.push(text),
    epochScope: { begin: (engine, profile) => ({ engine, profile, signal: null }), valid: () => true, finish() {} }, rootSseReady: () => ({ sourceReady: true, browserTransportId: 'transport' }),
    requireClaudeContext() {}, antigravityLiveDraft: () => false, omitAntigravityLiveContext() {}, expireContextSuggestions() {}, captureThreadInputs: async (_, inputs) => capture(inputs), browserToolSelectedSources: selected, browserToolOperateStands: (id, input) => selected(id, [input]).some(row => row.id === input.id),
    ensureNativeReadyForSend: (...args) => stand.resume(...args), postScreenSnapshot: null, boardEarlyEvents: null, acceptBoardSend() {}, chatRequestProjectDisplays: new Map(),
    chatRoomProjectSendBlock: () => null, chatRoomProjectState: () => null, normalizeChatRoomProjectDefault: value => value, snapshotChatRoomProjectExpectation: () => ({ roomId: 'dm' }),
    CHAT_REQUEST_PROJECT_INVALID: '실행 프로젝트', CHAT_REQUEST_PROJECT_RESELECT: PICK_PROJECT, CHAT_ROOM_PROJECT_UNAVAILABLE: '기본 프로젝트', InputContext: { assertInputContextScope: assertScope, addInputSources: (a, b) => [...(a || []), ...(b || [])] },
    createAcceptedReceiptWatch: () => ({ current: () => false, dispose() {}, stop() {}, release() {} }), codexThreadRuntimeConfig: item => ({ threadId: item.id }), rememberAcceptedInputReceipt() {},
    window: { setTimeout }, document: { getElementById: id => cards[id] || null, querySelectorAll: () => composers }, boardComposerInputState: () => null, chatSendEngineId: () => 'codex',
    boardComposerDelivery: (thread, message, codex, wire) => ({ intent: BoardThread.boardDeliveryIntent(thread, message, { ...wire }), key: 'k', routeKey: 'r', browserSourcesKey: '', options: {} }), boardBrowserSourcesKey: () => '',
    fetchJson: async (path, options) => {
      const body = JSON.parse(options.body); posts.push(body);
      const answered = reply ? await reply(body) : {};
      return { accepted: true, requestId: body.requestId, clientThreadId: body.clientThreadId, conversationId: 'c1', runId: `run-${++runs}`, status: 'running', engineId: 'codex', ...answered };
    },
    emit: () => { draws++; codex.isSending = bridge.busy(); }, ...more,
  };
  state.codexBridge = { prepareRoomProjectSend: () => project() };
  const bridge = vm.runInNewContext([section('  function getCodexThreadById(', '  function withCodexThread('), section('  function codexRuns(', '  // Chat status view model'),
    section('  function createCodexMessage(', '  function installCodexBridge('), section('    function sendContext() {', '    const protocol = state.codex.chatProtocol;'),
    section('    const updateThreadById = (threadId, updater) => {', '    const resetThreadConversations ='), section('    function threadBusy(', '    async function requireClaudeContext('),
    section('  function detachedChatSend(', '  function toggleHUD('),
    '({ busy: () => threadBusy(getActiveCodexThread(state.codex)), subscribe() { return () => {}; }, closeMessageMenu() {},', section('      setDraft(draft,', '      captureManualSendOwner('), section(`      ${source.includes('      async resendMessage({') ? 'async ' : ''}resendMessage({`, '      ...codexMessageSender(sendContext()),'),
    '...codexMessageSender(sendContext()) })'].join('\n'), sandbox, { filename: 'surface' });
  const d = { codex, boards: state.boards, posts, notices, draws: () => draws, bridge, room: () => codex.threads[0], resumeWith: fn => { stand.resume = fn; },
    async send(text, extra = {}) {
      Object.assign(codex.threads[0], extra); codex.threadDrafts.dm = text; codex.draft = text;
      const result = await bridge.sendMessage(); assert.equal(result.accepted, true, codex.threads[0].sendError);
      return d.room().messages.find(message => message.requestId === result.requestId);
    },
    fail(message) { Object.values(protocol.runs).find(run => run.runId === message.runId).status = 'failed'; sandbox.emit(); return d.room().messages.find(row => row.id === message.id); },
  };
  return d;
}

test('an answer to a stopped command or file goes without the web card, which stays in the composer; only an answer about a web page takes it along', async () => {
  const card = { id: 'card-1', kind: 'browser', label: '발주 화면', selectedByUser: true, browserToolPermission: 'interact', sourceRef: { viewId: 'v', uri: 'https://shop.test/orders' } };
  const file = { id: 'file-1', kind: 'file', label: '견적.md', sourceRef: { path: '/견적.md' } }, image = { id: 'image-1', kind: 'image', label: '도면.png', sourceRef: { path: '/도면.png' } };
  const world = (kind = null, more = {}) => {
    const d = desk({ selected: (_, inputs) => inputs.filter(input => input.kind === 'browser'), ...more }), protocol = d.codex.chatProtocol;
    Object.assign(d.codex.threads[0], { inputSources: [card, file, image] });
    if (kind) { protocol.streams.s = { generation: protocol.streamGeneration }; protocol.runs['c1/asked'] = { runId: 'asked', conversationId: 'c1', clientThreadId: 'dm', localThreadId: 'dm', streamId: 's', status: 'completed', activities: [], messages: [], heldAsk: { askId: 'held-1', state: 'waiting', kind, text: 'x', whole: true } }; }
    const left = () => d.room().inputSources.map(input => input.id), went = () => { const body = d.posts.at(-1); return [body.message, (body.selectedSources ?? []).map(input => input.id), body.contextSnapshotIds ?? [], body.executionPolicy?.mode ?? null]; };
    const owner = () => ({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
    return { d, left, went, write: (text, options = owner()) => { d.bridge.setDraft(text, 'dm'); return d.bridge.sendMessage(options); }, press: (words, extra = {}) => d.bridge.sendMessage({ heldAnswer: { askId: 'held-1', decision: 'accept', words, ...extra } }) };
  };
  const all = ['card-1', 'file-1', 'image-1'];
  for (const kind of ['command', 'delete', 'overwrite']) {
    // pressed: nothing of the composer goes, and all of it stays
    let w = world(kind); w.d.bridge.setDraft('쓰던 글', 'dm');
    assert.equal((await w.press('이번만 허용')).accepted, true, w.d.room().sendError);
    assert.deepEqual(w.went(), ['이번만 허용', [], [], null], kind); assert.deepEqual([w.left(), w.d.codex.threadDrafts.dm], [all, '쓰던 글']);
    // written: the card stays, the files go with the words and are named on the message
    for (const words of ['네', '응, 실행해 줘.', '아니요']) {
      w = world(kind); assert.equal((await w.write(words)).accepted, true, w.d.room().sendError);
      assert.deepEqual(w.went(), [words, [], ['snap-file-1', 'snap-image-1'], null], words); assert.deepEqual([w.left(), w.d.codex.threadDrafts.dm], [['card-1'], '']);
      assert.deepEqual(w.d.room().messages.findLast(message => message.role === 'user').inputReferences.map(row => row.id), ['file-1', 'image-1']);
    }
    w = world(kind); assert.equal((await w.write('네', {})).accepted, true); assert.deepEqual([w.left(), w.d.codex.threadDrafts.dm], [['card-1'], ''], 'also when it was not drawn as sent at once');
  }
  // refused: the words and everything attached are there again
  let w = world('command', { reply: async () => { throw Object.assign(new Error('거절'), { status: 409, accepted: false, code: 'HELD_ASK_GONE' }); } });
  assert.equal((await w.write('네')).accepted, false); assert.deepEqual([[...w.left()].sort(), w.d.codex.threadDrafts.dm], [all, '네']);
  // a question about a web page: its answer takes the card along, pressed or written; the files of a press stay
  w = world('press'); await w.press('이번만 허용', { page: true }); assert.deepEqual(w.went(), ['이번만 허용', ['card-1'], [], 'browserBounded']); assert.deepEqual(w.left(), all);
  w = world('press'); await w.write('네'); assert.deepEqual(w.went(), ['네', ['card-1'], ['snap-file-1', 'snap-image-1'], 'browserBounded']); assert.deepEqual(w.left(), ['card-1']);
  // the time the card was lent for is over: a no asks nothing of the page and goes without it (the card stays, to be allowed again), a yes needs it and says so
  const over = { ...card, id: 'card-2' }, lent = { selected: (_, inputs) => inputs.filter(input => input.kind === 'browser' && input.id !== 'card-2') };
  for (const [cards, sent] of [[[over], []], [[card, over], ['card-1']]]) {
    w = world('press', lent); w.d.codex.threads[0].inputSources = [...cards, file];
    assert.equal((await w.press('거절', { page: true, decision: 'decline' }))?.accepted, true, w.d.room().sendError);
    assert.deepEqual(w.went(), ['거절', sent, [], sent.length ? 'browserBounded' : null]); assert.deepEqual(w.left(), [...cards, file].map(input => input.id));
    w = world('press', lent); w.d.codex.threads[0].inputSources = [...cards, file];
    assert.notEqual((await w.press('이번만 허용', { page: true }))?.accepted, true); assert.deepEqual([w.d.posts.length, w.d.room().sendError === ChatState.browserOperateEndedText([{ name: '발주 화면' }])], [0, true]);
  }
  // words that ask for something, and a yes with no question waiting: as every message
  w = world('command'); await w.write('이 카드에서 주문을 열어 줘'); assert.deepEqual(w.went()[1], ['card-1']);
  w = world(); await w.write('네'); assert.deepEqual(w.went()[1], ['card-1']);
});

test('a yes written under a question that stands on the screen goes with the number of that very question, whatever the words and whatever is attached; pressed or not', async () => {
  const card = { id: 'card-1', kind: 'browser', label: '발주 화면', selectedByUser: true, browserToolPermission: 'interact', sourceRef: { viewId: 'v', uri: 'https://shop.test/orders' } };
  // the question as the helper told it (run.heldAsk), drawn and read by the surface's own code
  const room = (state, ask = {}, live = true) => {
    const logs = [], screen = vm.runInNewContext(`${section('  const approvalAskShown = new Map();', '\n  // Sub-agent rows stay quietly')}; ({ codexHeldAsk, heldAsksOnScreen })`, { ChatState, Date, state: { codex: {}, codexBridge: { readApprovalText() {} } },
      el: (tag, props) => Object.assign(makeMockNode(tag), { dataset: { ...props?.data } }), document: { querySelectorAll: selector => (selector === '.egd-codex-messages' ? logs : []) } });
    const d = desk({ selected: (_, inputs) => inputs.filter(input => input.kind === 'browser'), more: { heldAsksOnScreen: screen.heldAsksOnScreen } }), protocol = d.codex.chatProtocol;
    protocol.streams.s = { generation: protocol.streamGeneration };
    const run = protocol.runs['c1/asked'] = { runId: 'asked', conversationId: 'c1', clientThreadId: 'dm', localThreadId: 'dm', streamId: 's', status: 'completed', activities: [], messages: [], heldAsk: { askId: 'held-1', state, kind: 'command', text: 'git push --force', whole: true, ...ask } };
    const drawn = screen.codexHeldAsk(run, ChatState.heldAskView(protocol, run), { canAnswer: true });
    if (live) logs.push({ dataset: { threadId: 'dm' }, isConnected: true, querySelectorAll: selector => { assert.equal(selector, '[data-testid="chat-held-ask"][data-status="waiting"]'); return [drawn].filter(node => node.dataset.testid === 'chat-held-ask' && node.dataset.status === 'waiting'); } });
    return { d, shown: () => d.posts.at(-1).heldAsksShown ?? null, write: (text, options) => { d.bridge.setDraft(text, 'dm'); return d.bridge.sendMessage(options); },
      owner: () => ({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } }) };
  };
  for (const words of ['네', '응 실행해', '네, 그렇게 해 주세요', '그 폴더는 지워도 괜찮아요, 진행해요', '아니요']) for (const inputSources of [[], [card]]) for (const drawnAtOnce of [true, false]) {
    const w = room('waiting'); w.d.codex.threads[0].inputSources = inputSources;
    assert.equal((await w.write(words, drawnAtOnce ? w.owner() : {})).accepted, true, w.d.room().sendError); assert.deepEqual([w.d.posts.at(-1).message, [...w.shown()]], [words, ['held-1']]);
  }
  let w = room('waiting'); await w.d.bridge.sendMessage({ heldAnswer: { askId: 'held-1', decision: 'accept', words: '이번만 허용' } }); assert.deepEqual([[...w.shown()], { ...w.d.posts.at(-1).heldAnswer }], [['held-1'], { askId: 'held-1', decision: 'accept' }]);
  // answered already, never drawn here, or its masked words not read yet: no number goes, and the helper asks again
  for (const [state, ask, live] of [['approved', {}, true], ['closed', {}, true], ['waiting', {}, false], ['waiting', { text: 'git push -u [REDACTED]', masked: true }, true]]) { w = room(state, ask, live); await w.write('네', w.owner()); assert.equal(w.shown(), null, JSON.stringify([state, ask, live])); }
});

test('Enter: the words are a message and the box is empty before the bridge answers; a refusal gives them back', async () => {
  let answer;
  const d = desk({ project: () => new Promise(resolve => { answer = resolve; }) });
  const text = '하늘테크 설치비가 합계에 들어 있어?';
  const press = () => { d.bridge.setDraft(text, 'dm'); return d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } }); };
  const words = () => [...d.room().messages].map(message => [message.content, message.status]);
  let sent = press();
  assert.deepEqual(words(), [[text, 'submitting']], 'drawn in the same turn as the key');
  assert.ok(d.draws() > 0);
  assert.equal(d.codex.sendingDrafts.dm.typed, '', 'the box shows nothing');
  await new Promise(resolve => setImmediate(resolve));
  d.bridge.setDraft('납기도', 'dm');
  assert.equal(d.codex.threadDrafts.dm, text, 'the draft being sent is not touched by the next words');
  await d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
  assert.deepEqual([words().length, d.codex.sendingDrafts.dm.typed], [1, '납기도'], 'a second Enter meanwhile neither sends nor eats them');
  answer({ ok: true });
  assert.equal((await sent).accepted, true, d.room().sendError);
  assert.equal(d.posts.length, 1);
  assert.equal(words().length, 1, 'one message, not two');
  assert.equal(d.codex.threadDrafts.dm, '납기도', 'the words typed meanwhile are the next draft');
  assert.equal(d.codex.sendingDrafts.dm, undefined);

  const refused = desk({ project: () => new Promise(resolve => { answer = resolve; }) });
  refused.bridge.setDraft(text, 'dm');
  sent = refused.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(refused.room()), roomGeneration: 0 } });
  await new Promise(resolve => setImmediate(resolve));
  answer(false); await sent;
  assert.equal(refused.posts.length, 0);
  assert.equal(refused.room().messages.length, 0, 'no message that was never sent stays');
  assert.equal(refused.codex.threadDrafts.dm, text, 'the words are back in the box');
  assert.equal(refused.codex.sendingDrafts.dm, undefined);
  assert.equal(refused.room().sendError, '아직 보낼 수 없습니다.', 'the message that went away says why');
});

test('the reply is late: what is typed after Enter is the next message, also in a room with several and with Claude', async () => {
  const text = '견적 봐 줘', settle = () => new Promise(resolve => setImmediate(resolve));
  for (const extra of [{ type: 'group', title: '여럿', participants: ['나'] }, { type: 'dm', engineId: 'claude', engineProfileId: 'claude-default' }]) {
    const start = async (words = text) => {
      let answer; const d = desk({ reply: () => new Promise((yes, no) => { answer = { yes, no }; }) });
      if (extra.engineId) d.codex.engines.push({ id: 'claude', status: 'ready', profiles: [{ id: 'claude-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'claudeAi' } }] });
      Object.assign(d.codex.threads[0], extra); d.bridge.setDraft(words, 'dm');
      const press = () => d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
      const sent = press(); for (let i = 0; i < 5; i++) await settle();
      assert.equal(d.posts.length, 1, `${extra.type} ${d.room().sendError}`);
      return { d, press, sent, answer };
    };
    const name = extra.engineId || extra.type, box = d => d.codex.sendingDrafts?.dm?.typed ?? d.codex.threadDrafts.dm;
    const mine = d => [...d.room().messages].filter(message => message.role === 'user').map(message => [message.content, message.status]);
    let { d, press, sent, answer } = await start();
    assert.deepEqual(mine(d), [[text, 'submitting']], name);
    assert.equal(box(d), '', `${name}: the box is empty while the reply is awaited`);
    d.bridge.setDraft('납기도', 'dm'); await press();
    assert.deepEqual([d.posts.length, box(d)], [1, '납기도'], `${name}: Enter meanwhile neither sends nor eats them`);
    // A file added meanwhile belongs to the next message; the words that went are still not kept.
    d.codex.threads[0] = { ...d.codex.threads[0], inputSources: [{ id: 'file-1', kind: 'file' }] };
    answer.yes(extra.engineId ? { engineId: 'claude', engineProfileId: 'claude-default' } : {}); assert.equal((await sent)?.accepted, true, d.room().sendError);
    assert.equal(d.codex.threadDrafts.dm, '납기도', `${name}: only the new words are the next draft`);
    assert.deepEqual([d.codex.threads[0].inputSources.length, d.codex.sendingDrafts.dm], [1, undefined]);

    ({ d, sent, answer } = await start()); d.bridge.setDraft('납기도', 'dm');
    answer.no(Object.assign(new Error('refused'), { status: 409, accepted: false, dispatchStatus: 'rejected' })); await sent;
    assert.deepEqual(mine(d), [], `${name}: refused`);
    assert.equal(d.codex.threadDrafts.dm, `${text}\n납기도`, `${name}: a refusal gives the words back before the new ones`);
    assert.equal(d.codex.sendingDrafts.dm, undefined);
  }
  // Nobody knows whether it went: the message says so, and no room offers it again.
  for (const extra of [{}, { type: 'group', participants: ['나'] }, { engineId: 'claude', engineProfileId: 'claude-default' }]) for (const typed of ['납기도', '']) {
    let answer; const d = desk({ reply: () => new Promise((yes, no) => { answer = no; }) });
    if (extra.engineId) d.codex.engines.push({ id: 'claude', status: 'ready', profiles: [{ id: 'claude-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'claudeAi' } }] });
    Object.assign(d.codex.threads[0], extra, { inputSources: [{ id: 'file-1', kind: 'file' }] }); d.bridge.setDraft(text, 'dm');
    const sent = d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
    for (let i = 0; i < 5; i++) await settle();
    if (typed) d.bridge.setDraft(typed, 'dm'); answer(new Error('lost')); await sent;
    assert.deepEqual([d.room().messages.at(-1).status, d.codex.threadDrafts.dm, d.room().inputSources.length], ['unconfirmed', typed, 0], extra.engineId || extra.type || 'codex');
  }
});

test('a file or Claude: what is typed while the send is being prepared is the next message, and nothing is said twice', async () => {
  const text = '견적 봐 줘', file = { id: 'file-1', kind: 'file' }, settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  const claude = { engineId: 'claude', engineProfileId: 'claude-default' };
  const rooms = { 'a file': { inputSources: [file] }, Claude: claude, 'Claude, first message': { ...claude, conversationId: null, bindingState: null, bindingAccountKey: null },
    'Claude with a file': { ...claude, inputSources: [file] }, 'several and a file': { type: 'group', participants: ['나'], inputSources: [file] } };
  for (const [name, extra] of Object.entries(rooms)) {
    const start = async () => {
      let go, wait = new Promise((yes, no) => { go = { yes, no }; });
      const d = desk({ resume: () => wait, capture: async inputs => { if (go.refuse) throw new Error('못 읽음'); return inputs.map(input => ({ id: input.id, snapshotId: 'snap-' + input.id })); },
        reply: () => { if (go.deny) throw Object.assign(new Error('refused'), { status: 409, accepted: false, dispatchStatus: 'rejected' }); return extra.engineId ? claude : {}; } });
      if (extra.engineId) d.codex.engines.push({ id: 'claude', status: 'ready', profiles: [{ id: 'claude-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'claudeAi' } }] });
      Object.assign(d.codex.threads[0], extra); d.bridge.setDraft(text, 'dm');
      const press = () => d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
      const sent = press(); await settle();
      return { d, press, sent, go };
    };
    const box = d => d.codex.sendingDrafts?.dm?.typed ?? d.codex.threadDrafts.dm, mine = d => [...d.room().messages].filter(row => row.role === 'user').map(row => [row.content, row.status]);
    let { d, press, sent, go } = await start();
    assert.deepEqual([d.posts.length, mine(d), box(d)], [0, [[text, 'submitting']], ''], name + ': drawn as sent, the box is free');
    d.bridge.setDraft('납기도', 'dm'); await press();
    assert.equal(box(d), '납기도', name + ': a second Enter neither sends nor eats them');
    go.yes(true); assert.equal((await sent)?.accepted, true, name + ' ' + d.room().sendError);
    assert.deepEqual(d.posts.map(post => [post.message, [...(post.contextSnapshotIds || [])]]), [[text, extra.inputSources ? ['snap-file-1'] : []]], name);
    assert.deepEqual([mine(d).map(row => row[0]), d.codex.threadDrafts.dm, d.codex.sendingDrafts.dm], [[text], '납기도', undefined], name + ': only the new words are left');
    assert.deepEqual([...d.room().inputSources], [], name + ': the file went with its message');

    // A file attached meanwhile is the next message's: it does not bring the words that went back to the box.
    const later = { id: 'file-2', kind: 'file' }, ids = d => [...d.room().inputSources].map(input => input.id).sort(), went = (extra.inputSources || []).map(input => input.id);
    for (const attached of [[...(extra.inputSources || []), later], extra.inputSources || []]) {
      ({ d, sent, go } = await start()); d.codex.threads[0] = { ...d.codex.threads[0], inputSources: attached }; d.bridge.setDraft('납기도', 'dm');
      go.yes(true); assert.equal((await sent)?.accepted, true, name + ' ' + d.room().sendError);
      assert.deepEqual(d.posts.map(post => [post.message, [...(post.contextSnapshotIds || [])]]), [[text, went.map(id => 'snap-' + id)]], name);
      assert.deepEqual([mine(d).map(row => row[0]), d.codex.threadDrafts.dm, ids(d)], [[text], '납기도', attached.includes(later) ? ['file-2'] : []], name + ': only what is new is left');
    }
    // The file taken out before the request goes: nothing goes, and the words are back once with what is left.
    if (extra.inputSources) for (const attached of [[later], []]) {
      ({ d, sent, go } = await start()); d.codex.threads[0] = { ...d.codex.threads[0], inputSources: attached }; d.bridge.setDraft('납기도', 'dm'); go.yes(true); await sent;
      assert.deepEqual([d.posts.length, mine(d), d.codex.threadDrafts.dm, ids(d), /포함 범위가 바뀌어/.test(d.room().sendError)], [0, [], text + '\n납기도', attached.map(input => input.id), true], name + ': taken out');
    }
    // Refused after all: the words and their file are back beside the new one.
    ({ d, sent, go } = await start()); d.codex.threads[0] = { ...d.codex.threads[0], inputSources: [...(extra.inputSources || []), later] };
    go.deny = true; go.yes(true); await sent;
    assert.deepEqual([d.posts.length, d.codex.threadDrafts.dm, ids(d)], [1, text, [...went, 'file-2']], name + ': refused');

    // Nothing left the room: the words go back in front of the new ones, and the file is still attached.
    for (const how of extra.inputSources ? ['resume', 'capture'] : ['resume']) {
      ({ d, sent, go } = await start()); d.bridge.setDraft('납기도', 'dm');
      go.refuse = how === 'capture'; go.yes(how === 'capture'); await sent;
      assert.deepEqual([d.posts.length, mine(d), d.codex.threadDrafts.dm, d.codex.sendingDrafts.dm], [0, [], text + '\n납기도', undefined], name + ' ' + how);
      assert.equal(d.room().inputSources.length, (extra.inputSources || []).length); if (how === 'capture') assert.match(d.room().sendError, /못 읽음/); assert.ok(!d.room().preparingInput);
    }
    // The person took it as sent: leaving the room meanwhile does not stop it, and it goes to the room and the engine it was pressed for.
    const other = d => d.codex.threads.find(thread => thread.id === 'other'), leave = d => { d.codex.activeThreadId = 'other'; d.codex.activityRoomGeneration++; d.codex.recentEngineId = 'antigravity'; };
    ({ d, sent, go } = await start()); leave(d); d.bridge.setDraft('다른 방 글', 'other');
    go.yes(true); assert.equal((await sent)?.accepted, true, name + ' left ' + d.room().sendError);
    assert.deepEqual(d.posts.map(post => [post.message, post.clientThreadId, post.engineId, [...(post.contextSnapshotIds || [])]]), [[text, 'dm', extra.engineId || 'codex', went.map(id => 'snap-' + id)]], name + ': left');
    assert.deepEqual([mine(d).map(row => row[0]), d.codex.threadDrafts.dm, d.room().inputSources.length], [[text], '', 0], name + ': left');
    assert.deepEqual([other(d).messages.length, d.codex.threadDrafts.other, d.codex.draft, d.codex.activeThreadId], [0, '다른 방 글', '다른 방 글', 'other'], name + ': the other room is as it was');
    // Not sent after all: the words and the reason are in the room they were pressed in.
    ({ d, sent, go } = await start()); leave(d); go.yes(false); await sent;
    assert.deepEqual([d.posts.length, mine(d), d.codex.threadDrafts.dm, d.room().sendError, other(d).sendError], [0, [], text, '아직 보낼 수 없습니다.', undefined], name + ': left, held');
    // Its conversation or engine changed meanwhile: it stops rather than go anywhere else.
    ({ d, sent, go } = await start()); leave(d); d.codex.threads[0] = { ...d.codex.threads[0], engineId: extra.engineId ? 'codex' : 'claude' }; go.yes(true); await sent;
    assert.deepEqual([d.posts.length, d.codex.threadDrafts.dm, !!d.room().sendError], [0, text, true], name + ': another engine');
  }
});

test('an attachment taken out while the attachments are being prepared does not go: the words are back at once, and the next press sends what is left', async () => {
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); }, claude = { engineId: 'claude', engineProfileId: 'claude-default' };
  const file = id => ({ id, kind: 'file', label: id, sourceRef: { path: `/${id}` } }), evidence = { sourceId: 'e1', snapshotId: 'e1' };
  const rooms = { Codex: {}, Claude: claude, several: { type: 'group', participants: ['나'] }, 'with evidence': { briefingInputs: [evidence] }, 'its own project': { requestProjectTarget: { boardId: 'b', projectId: 'p', rootId: 'r', title: '견적' } } };
  for (const [name, extra] of Object.entries(rooms)) for (const how of ['still reading', 'could not read', 'read']) {
    let go; const d = desk({ capture: inputs => new Promise((yes, no) => { go = { yes: () => yes(inputs.map(input => ({ id: input.id, snapshotId: 'snap-' + input.id }))), no: () => no(new Error('못 읽음')) }; }),
      reply: () => extra.engineId ? claude : {} });
    if (extra.engineId) d.codex.engines.push({ id: 'claude', status: 'ready', profiles: [{ id: 'claude-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'claudeAi' } }] });
    const room = () => d.codex.threads[0];
    const own = vm.runInNewContext(`({ ${section('      removeInputSource(threadId, sourceId) {', '      async captureInputs(')} ${section('      removeBriefingInput(threadId, sourceId) {', '      createBriefingComments(')} })`, {
      state: { codex: d.codex }, ChatState, InputContext, browserToolUserSelections: new Map(), getCodexThreadById: (codex, id) => codex.threads.find(thread => thread.id === id),
      updateThreadById: (id, update) => { d.codex.threads = d.codex.threads.map(thread => thread.id === id ? update(thread) : thread); }, emit() {} });
    Object.assign(d.bridge, own, { prepareBriefingInputSend: async () => ({ current: () => true, dispose() {} }) });
    Object.assign(d.codex.threads[0], extra, { inputSources: [file('봉급.md'), file('견적.md')] });
    d.bridge.setDraft('이 자료 봐 줘', 'dm');
    const press = () => d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(room()), roomGeneration: 0 } });
    const label = `${name}, ${how}`, sent = press(); let over = false; void sent.then(() => { over = true; }); await settle();
    assert.equal(room().preparingInput, true, label);
    if (how === 'read') { go.yes(); d.bridge.removeInputSource('dm', '봉급.md'); }
    else { d.bridge.removeInputSource('dm', '봉급.md'); if (how === 'could not read') go.no(); }
    await settle();
    assert.equal(over, true, label + ': it does not wait for the rest to be read'); go.yes(); await settle();
    assert.deepEqual([d.posts.length, d.codex.threadDrafts.dm, room().messages.length, [...room().inputSources].map(input => input.id), !!room().preparingInput, d.codex.readingInputs.size],
      [0, '이 자료 봐 줘', 0, ['견적.md'], false, 0], label);
    assert.equal(room().sendError, '답변 대상이나 포함 범위가 바뀌어 보내지 않았습니다. 초안을 확인하고 다시 보내세요.', label);
    const next = press(); await settle(); go.yes(); assert.equal((await next)?.accepted, true, label + ' ' + room().sendError);
    assert.deepEqual(d.posts.map(post => [post.message, [...post.contextSnapshotIds]]), [['이 자료 봐 줘', ['snap-견적.md', ...(extra.briefingInputs ? ['e1'] : [])]]], label);
    if (!extra.briefingInputs) continue;
    d.fail(room().messages.find(message => message.requestId === d.posts[0].requestId));
    Object.assign(d.codex.threads[0], { inputSources: [file('견적.md')], briefingInputs: [evidence] }); d.bridge.setDraft('근거 빼고', 'dm');
    const third = press(); await settle(); d.bridge.removeBriefingInput('dm', 'e1'); await settle(); go.yes(); await third;
    assert.deepEqual([d.posts.length, d.codex.threadDrafts.dm, room().briefingInputs.length], [1, '근거 빼고', 0], label + ': its evidence taken out');
  }
});

test('Briefing evidence is checked in its open room: leaving it stops the send, and the room says why', async () => {
  for (const left of [true, false]) {
    let ready; const d = desk(), evidence = [{ snapshotId: 's1', sourceId: 's1' }];
    d.bridge.prepareBriefingInputSend = () => new Promise(resolve => { ready = () => resolve({ current: () => true, dispose() {} }); });
    d.codex.threads[0] = { ...d.codex.threads[0], briefingInputs: evidence }; d.bridge.setDraft('이 근거로 봐 줘', 'dm');
    const sent = d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
    await new Promise(resolve => setImmediate(resolve));
    if (left) { d.codex.activeThreadId = 'other'; d.codex.activityRoomGeneration++; }
    ready(); await sent;
    assert.equal(d.posts.length, left ? 0 : 1, d.room().sendError);
    if (left) assert.deepEqual([d.codex.threadDrafts.dm, d.room().briefingInputs.length, /^대화방을 옮겨 보내지 않았습니다/.test(d.room().sendError)], ['이 근거로 봐 줘', 1, true]);
  }
});

test('another card pressed while the words wait: they carry the Board of the card they were written on, with their own web card, folder and members', async () => {
  const file = { id: 'file-1', kind: 'file' }, web = { id: 'web-1', kind: 'browser', selectedByUser: true, browserToolPermission: 'interact' }, folder = { boardId: 'b', projectId: 'p', rootId: 'r' };
  const waits = ['resume', 'capture', 'project'];
  for (const extra of [{}, { inputSources: [file, web] }, { requestProjectTarget: folder }, { type: 'group', participants: ['나'] }]) for (const wait of waits) for (const refused of [false, true]) {
    if (wait === 'capture' && !extra.inputSources || wait === 'project' && extra.requestProjectTarget) continue;
    const gates = {}, hold = (name, value) => name === wait ? new Promise(resolve => { gates.go = () => resolve(value); }) : value;
    const cards = { a: { isConnected: true, dataset: { projectionId: 'pa' } }, b: { isConnected: true, dataset: { projectionId: 'pb' } } }, asked = [];
    const d = desk({ cards, resume: async () => hold('resume', true), project: () => hold('project', { ok: true }), capture: inputs => hold('capture', inputs.map(input => ({ id: input.id, snapshotId: 'snap-' + input.id }))),
      selected: (id, inputs) => { asked.push(id); return inputs.filter(input => input.kind === 'browser'); },
      reply: () => { if (refused) throw Object.assign(new Error('refused'), { status: 409, accepted: false, dispatchStatus: 'rejected' }); return {}; } });
    Object.assign(d.codex, { placeContextUi: true, chatDockMode: 'canvas', chatCardEntityId: 'a' });
    d.boards.projections = { pa: { boardId: 'board-a' }, pb: { boardId: 'board-b' } };
    Object.assign(d.codex.threads[0], extra); d.bridge.setDraft('견적 봐 줘', 'dm');
    const sent = d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
    for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));
    const label = JSON.stringify([extra, wait, refused]);
    assert.deepEqual([d.posts.length, typeof gates.go], [0, 'function'], label);
    Object.assign(d.codex, { chatCardEntityId: 'b', activeThreadId: 'other' }); d.codex.activityRoomGeneration++; d.bridge.setDraft('다른 글', 'other');
    gates.go(); await sent;
    assert.deepEqual(d.posts.map(post => [post.clientThreadId, post.placeBoardId]), [['dm', 'board-a']], label + ' ' + d.room().sendError);
    const [post] = d.posts, other = d.codex.threads.find(thread => thread.id === 'other');
    assert.deepEqual([post.projectTarget?.projectId, (post.selectedSources || []).map(source => source.id), new Set(asked)], [extra.requestProjectTarget?.projectId, extra.inputSources ? ['web-1'] : [], new Set(['dm'])], label);
    assert.deepEqual([other.messages.length, d.codex.threadDrafts.other, !!other.sendError], [0, '다른 글', false], label);
    assert.deepEqual([d.codex.threadDrafts.dm, !!d.room().sendError], refused ? ['견적 봐 줘', true] : ['', false], label + ': given back where they were written');
  }
});

test('the folder was asked first and another card was pressed meanwhile: the send still takes the room and the Board of the press', async () => {
  const cards = { b: { isConnected: true, dataset: { projectionId: 'pb' } } }, d = desk({ cards });
  Object.assign(d.codex, { placeContextUi: true, chatDockMode: 'canvas', chatCardEntityId: 'b', activeThreadId: 'other' }); d.codex.activityRoomGeneration = 3;
  d.boards.projections = { pb: { boardId: 'board-b' } }; d.bridge.setDraft('견적 봐 줘', 'dm'); d.bridge.setDraft('다른 글', 'other');
  const owner = { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 }, refused = [];
  await d.bridge.sendMessage({ manualOwner: owner, onBlocked: why => refused.push(why) });
  assert.deepEqual([d.posts.length, refused], [0, ['stale-owner']], 'without that press the room in front decides, as before');
  const result = await d.bridge.sendMessage({ manualOwner: owner, pressed: { threadId: 'dm', placeBoardId: 'board-a' } });
  assert.equal(result?.accepted, true, d.room().sendError);
  assert.deepEqual(d.posts.map(post => [post.message, post.clientThreadId, post.placeBoardId]), [['견적 봐 줘', 'dm', 'board-a']]);
  assert.deepEqual([d.codex.threadDrafts.dm, d.codex.threadDrafts.other, d.codex.draft, d.codex.activeThreadId], ['', '다른 글', '다른 글', 'other']);
});

test("'다시 시도' or a saved procedure that waits when the person goes to another card: nothing goes, and its room says why", async () => {
  let go; const d = desk({ resume: () => new Promise(resolve => { go = resolve; }) }); d.bridge.setDraft('다시 봐 줘', 'dm');
  const sent = d.bridge.sendMessage(); await new Promise(resolve => setImmediate(resolve));
  d.codex.activeThreadId = 'other'; d.codex.activityRoomGeneration++; go(true); await sent;
  assert.deepEqual([d.posts.length, d.codex.threadDrafts.dm, d.codex.threads[1].sendError], [0, '다시 봐 줘', undefined]);
  assert.match(d.room().sendError, /^대화방을 옮겨 보내지 않았습니다/);
});

test('a new room that picked no engine keeps the recent one while its first words are on their way', async () => {
  for (const recent of ['claude', 'antigravity', 'codex']) {
    let go; const d = desk({ resume: () => new Promise(resolve => { go = resolve; }), reply: () => ({ engineId: recent, engineProfileId: recent + '-default' }) });
    for (const id of ['claude', 'antigravity']) d.codex.engines.push({ id, status: 'ready', profiles: [{ id: id + '-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'oauth' } }] });
    Object.assign(d.codex.threads[0], { engineId: null, conversationId: null, bindingState: null, bindingAccountKey: null }); d.codex.recentEngineId = recent;
    const engine = () => ChatState.chatThreadEngineId(d.room(), { recentEngineId: d.codex.recentEngineId, engines: d.codex.engines });
    assert.equal(engine(), recent);
    d.bridge.setDraft('첫 말', 'dm');
    const sent = d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([d.room().messages.length, engine()], [1, recent], 'the words drawn as sent do not choose an engine');
    go(true); await sent;
    assert.deepEqual([d.posts.length, d.room().engineId], [1, recent], recent + ' ' + d.room().sendError);
  }
});

test('another room sending to another engine meanwhile does not hold or move the first words of a room that picked none', async () => {
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  for (const [recent, next] of [['claude', 'codex'], ['antigravity', 'claude'], ['codex', 'antigravity']]) for (const [wait, goes] of [['resume', true], ['resume', false], ['file', true]]) {
    let go; const waits = () => new Promise(resolve => { go = resolve; }), name = [recent, next, wait, goes].join(' ');
    const d = desk({ ...(wait === 'resume' ? { resume: waits } : { capture: inputs => waits().then(() => inputs.map(input => ({ id: input.id, snapshotId: 'snap', contextScope: { engineId: recent } }))) }),
      assertScope: (reference, scope) => assert.equal(scope.engineId, reference.contextScope.engineId), reply: () => ({ engineId: recent, engineProfileId: recent + '-default' }) });
    for (const id of ['claude', 'antigravity']) d.codex.engines.push({ id, status: 'ready', profiles: [{ id: id + '-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'oauth' } }] });
    Object.assign(d.codex.threads[0], { engineId: null, conversationId: null, bindingState: null, bindingAccountKey: null, inputSources: wait === 'file' ? [{ id: 'f', kind: 'file' }] : [] }); d.codex.recentEngineId = recent;
    const engine = () => ChatState.chatThreadEngineId(d.room(), d.codex);
    d.bridge.setDraft('첫 말', 'dm');
    const sent = d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
    await settle();
    d.codex.recentEngineId = next; // the other room's words went out
    assert.equal(engine(), recent, name);
    go(goes); await sent;
    if (goes) assert.deepEqual([d.posts.map(post => post.engineId), d.room().engineId, d.room().sendError], [[recent], recent, null], name);
    // Not sent: the room has still picked no engine, and the words are back.
    else assert.deepEqual([d.posts.length, d.room().engineId, d.room().messages.length, engine(), d.codex.threadDrafts.dm], [0, null, 0, next, '첫 말'], name);
  }
});

test('a refusal while a syllable is being composed: the words sent, then the ones typed, once each, and the caret stays in its word', async () => {
  const text = '견적 봐 줘', settle = () => new Promise(resolve => setImmediate(resolve));
  for (const place of ['project', 'reply']) for (const composing of [true, false]) {
    let refuse;
    const input = { dataset: { threadId: 'dm' }, isConnected: true, value: '', selectionStart: 0, selectionEnd: 0, setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } };
    const write = (value, _egdComposing) => { Object.assign(input, { value, selectionStart: value.length, selectionEnd: value.length, _egdComposing }); };
    const d = desk({ composers: [input], ...(place === 'project' ? { project: () => new Promise(resolve => { refuse = () => resolve(false); }) }
      : { reply: () => new Promise((yes, no) => { refuse = () => no(Object.assign(new Error('refused'), { status: 409, accepted: false, dispatchStatus: 'rejected' })); }) }) });
    Object.assign(d.codex.threads[0], { type: 'group', participants: ['나'] }); d.bridge.setDraft(text, 'dm');
    const sent = d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
    for (let i = 0; i < 5; i++) await settle();
    // As the composer does: a syllable is not in the draft until it ends, then the whole box is written there.
    d.bridge.setDraft('납기', 'dm'); write(composing ? '납기ㄷ' : '납기', composing);
    refuse(); for (let i = 0; i < 5; i++) await settle();
    if (composing) { write('납기도', false); d.bridge.setDraft(input.value, 'dm'); }
    await sent;
    const box = `${text}\n${composing ? '납기도' : '납기'}`;
    assert.deepEqual([d.codex.threadDrafts.dm, d.codex.sendingDrafts.dm, d.room().messages.length], [box, undefined, 0], `${place} ${composing}`);
    assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], [box, box.length, box.length]);
  }
});

test('Enter, then another room and Enter there: both go out, and neither room shows the words twice', async () => {
  const answers = [];
  const d = desk({ project: () => new Promise(resolve => answers.push(resolve)) });
  const room = id => d.codex.threads.find(thread => thread.id === id);
  const go = id => { d.codex.activeThreadId = id; d.codex.activityRoomGeneration++; };
  const press = (id, text) => { d.bridge.setDraft(text, id); return d.bridge.sendMessage({ manualOwner: { threadId: id, binding: ChatState.clientThreadBinding(room(id)), roomGeneration: d.codex.activityRoomGeneration } }); };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const first = press('dm', '첫째 방 질문'); await settle();
  go('other');
  const second = press('other', '둘째 방 질문'); await settle();
  go('dm');
  assert.deepEqual([d.codex.sendingDrafts.dm.typed, d.codex.sendingDrafts.other.typed], ['', ''], 'each room keeps its own');
  d.bridge.setDraft('이어서', 'dm');
  assert.equal(d.codex.threadDrafts.dm, '첫째 방 질문', 'the words on their way are not edited');
  go('other');
  for (const answer of answers) answer({ ok: true });
  assert.deepEqual([(await first)?.accepted, (await second)?.accepted], [true, true], 'leaving the room does not take back what was drawn as sent');
  assert.deepEqual(d.posts.map(post => post.message), ['첫째 방 질문', '둘째 방 질문']);
  assert.deepEqual(['dm', 'other'].map(id => [...room(id).messages].map(message => message.content)), [['첫째 방 질문'], ['둘째 방 질문']]);
  assert.deepEqual({ ...d.codex.threadDrafts }, { dm: '이어서', other: '' });
});

test('Enter in a room with several: the line says at once that the request is on its way, and stops saying it when the send ends', async () => {
  const line = codex => {
    const start = source.indexOf("        const pending = threadRequests.find("), end = source.indexOf(';\n', start);
    return vm.runInNewContext(`${source.slice(start, end)}; pending?.status`, { threadRequests: [], codex, activeThread: { id: 'dm' } });
  };
  for (const [answer, accepted] of [[{ ok: true }, true], [false, false]]) {
    let release;
    const d = desk({ project: () => new Promise(resolve => { release = resolve; }) });
    d.room().type = 'group';
    d.bridge.setDraft('운송비 봐 줘', 'dm');
    const before = d.draws();
    const sent = d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
    assert.equal(line(d.codex), 'submitting', 'said in the same turn as the key');
    assert.ok(d.draws() > before);
    assert.equal(d.codex.threadDrafts.dm, '운송비 봐 줘', 'the words stay in the composer until who gets them is settled');
    await new Promise(resolve => setImmediate(resolve));
    release(answer);
    assert.equal((await sent)?.accepted === true, accepted, d.room().sendError);
    assert.equal(line(d.codex), undefined, 'the line goes with the send');
    assert.equal(d.posts.length, accepted ? 1 : 0);
  }
});

test('a message still on its way is not saved with the desk: after a restart only the words in the composer are left', () => {
  const start = source.indexOf('        threads: cloneJson(state.codex.threads.map('), end = source.indexOf('        activeThreadId: state.codex.activeThreadId,', start);
  assert.ok(start > 0 && end > start);
  const save = codex => vm.runInNewContext(`({${source.slice(start, end)}})`, { state: { codex }, ChatState, deskRecordBridgeBacked: true, normalizeChatRequestProjectDraft: thread => thread, cloneJson: value => JSON.parse(JSON.stringify(value)) }).threads[0].messages.map(message => message.id);
  const threads = [{ id: 'dm', messages: [{ id: 'old', role: 'user', content: '앞' }, { id: 'going', role: 'user', content: '지금' }] }];
  assert.deepEqual([...save({ threads, sendingDrafts: { dm: { threadId: 'dm', messageId: 'going', typed: '' } } })], ['old']);
  assert.deepEqual([...save({ threads })], ['old', 'going']);
});

test('opening the room or the card again does not cut off the project read a message on its way waits for', async () => {
  const reads = [], codex = { activeThreadId: 'dm', threads: [{ id: 'dm', messages: [] }], threadDrafts: { dm: '질문' }, threadDraftRevisions: { dm: 0 }, sendingDrafts: {} };
  const scope = () => { const controller = new AbortController(); return { signal: controller.signal, abort: () => controller.abort(), finish() {}, current: () => true }; };
  const none = { roomId: 'dm', status: 'none' }, defaults = new Map();
  const bridge = vm.runInNewContext(`({ ${section('      createProjectScope(threadId) {', '      createMemoAskScope(')}${section('      async readRoomProjectDefault(', '      invalidateRoomProjectDefaults(')}${section('      async prepareRoomProjectSend(', '      async saveRoomProjectDefault(')} })`, {
    state: { codex }, ChatState: { clientThreadBinding: thread => thread?.id, nativeBindingHeld: () => false, snapshotChatDraft: ChatState.snapshotChatDraft, chatDraftMatches: ChatState.chatDraftMatches },
    getCodexThreadById: (current, id) => current.threads.find(thread => thread.id === id), updateThreadById: (id, update) => { codex.threads = codex.threads.map(update); }, epochScope: {}, emit() {},
    createChatProjectScope: scope, chatRoomProjectDefaults: defaults, chatRoomProjectState: thread => defaults.get(thread?.id), chatProjectDraftActions: new Map(), chatRequestProjectSelection: () => ({ target: null }),
    normalizeChatRoomProjectDefault: value => value, chatRoomProjectTargetsMatch: () => true, chatRoomProjectExpectation: value => ({ roomId: value.roomId }), CHAT_ROOM_PROJECT_UNAVAILABLE: '기본 프로젝트', CHAT_REQUEST_PROJECT_INVALID: '실행 프로젝트',
    watchMemoRead: () => ({ current: () => true, release() {} }), window: { setTimeout: () => 0, clearTimeout() {} },
    fetchJson: (path, { signal }) => new Promise((resolve, reject) => { reads.push(() => resolve({ ok: true, result: none })); signal.addEventListener('abort', () => reject(new Error('aborted'))); }),
  }, { filename: 'surface' });
  codex.sendingDrafts.dm = { threadId: 'dm', messageId: 'going', typed: '' };
  const send = bridge.prepareRoomProjectSend('dm', none);
  const opened = bridge.refreshRoomProjectDefault('dm');
  codex.threads[0] = { ...codex.threads[0], inputSources: [{ id: 'file-2', kind: 'file' }] }; // attached for the next message
  for (const answer of reads) answer();
  assert.equal((await send)?.roomId, 'dm', 'the message goes out');
  await opened; assert.equal(reads.length, 1);
  delete codex.sendingDrafts.dm;
  const plain = bridge.readRoomProjectDefault('dm', { force: true }).catch(error => error.message);
  const newer = bridge.refreshRoomProjectDefault('dm');
  for (const answer of reads) answer();
  assert.equal(await plain, 'aborted', 'with nothing on its way the newest read still wins');
  await newer; assert.equal(codex.threads[0].sendError, undefined);
});

test('coming back to a room whose request is still being taken is not told as a failure', async () => {
  const open = async (code, requests) => {
    const codex = { authStatus: AUTH, threads: [{ id: 'dm', conversationId: 'c1', engineId: 'codex', messages: [] }] }, protocol = { ...ChatState.createChatProtocolState(), requests };
    const refresh = vm.runInNewContext(`${section('    function threadBusy(', '    function syncProtocolRun(')}${section('    async function refreshConversation(', '    const syncPristineDefaultRoomTitle = ')}; refreshConversation`, {
      state: { codex }, protocol, ChatState: { ...ChatState, canResumeNativeThread: () => true }, refreshing: new Map(), emit() {}, watchMemoRead: () => ({ current: () => true, release() {} }),
      epochScope: { begin: () => ({ signal: { aborted: false } }), valid: () => true, finish() {} }, getCodexThreadById: (current, id) => current.threads.find(thread => thread.id === id),
      updateThreadById: (id, update) => { codex.threads = codex.threads.map(update); }, fetchJson: async () => { throw Object.assign(new Error('Conversation request is still starting'), { status: 409, code }); } });
    await refresh(codex.threads[0], true);
    return [codex.threads[0].sendError ?? null, codex.threads[0].resuming];
  };
  const waiting = { r: { requestId: 'r', localThreadId: 'dm', clientThreadId: 'dm', conversationId: 'c1', status: 'submitting' } };
  assert.deepEqual(await open('RUN_STARTING', waiting), [null, false], 'the line already says the request is on its way');
  // Sent from somewhere else: said as what it is.
  assert.deepEqual(await open('RUN_STARTING', {}), ['실행을 시작하는 중입니다. 잠시 뒤 다시 시도해 주세요.', false]);
  assert.match((await open('SOMETHING_ELSE', waiting))[0], /^상태를 확인하지 못했습니다: /, 'a real failure is still told');
});

test('words apart from the composer: a file may be added meanwhile, but what they carry stays as it was', () => {
  const file = { id: 'f', kind: 'file' }, card = { id: 'b', kind: 'browser', browserToolPermission: 'interact' }, more = { id: 'n', kind: 'file' };
  const sent = ChatState.snapshotChatDraft({ inputSources: [file, card] }, '글', 1), stands = (inputSources, apart = true, extra = {}) => ChatState.chatDraftMatches({ inputSources, ...extra }, '글', 1, sent, apart);
  for (const inputs of [[file, card], [file, card, more]]) assert.equal(stands(inputs), true);
  for (const inputs of [[file], [card], [file, { ...card, browserToolPermission: null }], [{ ...file, title: 'x' }, card]]) assert.equal(stands(inputs), false);
  assert.equal(stands([file, card], true, { requestProjectTarget: { boardId: 'b1', projectId: 'p1', rootId: 'r1' } }), false);
  assert.equal(stands([file, card, more], false), false, 'words still in the composer: as before');
});

test("no '1' (one has not read it) stands under my words: an Agent that is not asked never reads, so it never went away", () => {
  const meta = vm.runInNewContext(`${section('  function codexMessageTimeMeta(', '  // Chat history (A18')}; codexMessageTimeMeta`, { el: (tag, props, ...kids) => ({ ...props, kids }), formatMessageTime: () => '오전 9:41', ChatState });
  const thread = { type: 'group', participants: ['me', 'Codex', '검토 담당'] };
  for (const status of ['complete', 'unconfirmed', 'submitting', 'failed']) assert.equal(meta({ role: 'user', status, readBy: ['me', 'Codex'] }, thread), null);
  assert.equal(meta({ role: 'user', status: 'complete', readBy: ['me'], createdAt: 1 }, thread).kids.length, 1, 'only the time');
});

test('the line \'요청 보내는 중\' lies over the foot of the log, which keeps that much room on the desk too, so the newest time is not cut', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const room = [...css.matchAll(/([^{}]*#egd-canvas-layer > \.egd-chat-card [^{},]*\.egd-codex-messages) \{([^}]*padding-bottom:[^}]*)\}/g)].at(-1);
  const line = css.match(/\+ \[data-testid="chat-run-status"\]:is\(\[data-status="restoring"\][^{]*\{\s*height: ([^;]+);/)[1];
  assert.match(room[1], /:not\(\[data-task-answer-space="true"\]\)/);
  assert.equal(room[2].match(/padding-bottom: ([^;]+);/)[1], line);
});

// The file picker's own IDs come with 24e17cde2; without them there is nothing to pick again.
test('a picked file that changed, or whose pick is over, is told in Korean; words and file stay, and picking it again while attached sends', { skip: !source.includes('  function grantPickedChatFiles(') }, async t => {
  const fs = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
  const { createEGDeskFileHttpAdapter } = await import('../helper/egdesk-file-http.mjs'), { ImmutableContextStore } = await import('../helper/egdesk-context-store.mjs');
  const FileView = await import('../overlay/resources/EGDeskFileView.sys.mjs'), InputContext = await import('../overlay/resources/EGDeskInputContext.sys.mjs');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-picked-send-')), root = path.join(temp, 'connected'), file = path.join(temp, '견적.md');
  await fs.mkdir(root); await fs.writeFile(file, '첫 내용');
  let now = Date.now(), picks = 0; const adapter = createEGDeskFileHttpAdapter({ draftDirectory: path.join(temp, 'drafts'), now: () => now });
  t.after(async () => { await adapter.close(); await fs.rm(temp, { recursive: true, force: true }); });
  const store = new ImmutableContextStore({ dataDir: path.join(temp, 'context'), allowedRoots: [root], managedFileView: { resolvePickedFile: input => adapter.resolvePickedFile({ ownerScope: 'egdesk-local', ...input }) } });
  const d = desk({ capture: inputs => { scope.sources = inputs; return vm.runInContext('captureThreadInputs(getCodexThreadById(), sources, token)', scope); } });
  const scope = vm.createContext({ console, Date, Map, state: { codex: d.codex }, InputContext, getCodexThreadById: () => d.room(), epochScope: { valid: () => true }, token: { scope: 'codex' },
    ChromeUtils: { importESModule: () => FileView }, window: { AbortController, setTimeout, clearTimeout }, bridgeUrl: url => url, ErrorText: { extractErrorText: error => error, extractErrorCode: packet => packet?.code },
    ChatState: { clientThreadBinding: room => room.id, chatContextRequestScope: () => ({ engineId: 'codex', engineProfileId: 'p', clientThreadId: 'dm' }) },
    fetch: async (url, { body, headers }) => {
      const res = { headersSent: false, setHeader() {}, writeHead(status) { this.status = status; this.headersSent = true; }, end(text) { this.body = JSON.parse(text); } };
      const req = Object.assign((await import('node:stream')).Readable.from([Buffer.from(body)]), { method: 'POST', url: new URL(url, 'http://127.0.0.1').pathname, socket: { remoteAddress: '127.0.0.1' }, headers: Object.fromEntries(Object.entries({ host: '127.0.0.1:39218', ...headers }).map(([key, value]) => [key.toLowerCase(), value])) });
      await adapter.handle(req, res); return { ok: res.status === 200, status: res.status, json: async () => res.body };
    },
    fetchJson: async (_route, { body }) => ({ captures: await store.captureAttachments('owner', JSON.parse(body)) }) });
  vm.runInContext([section('  const pickedChatFiles = new Map();', '  async function captureManagedFileInput('), section('  const BOARD_PROJECT_PATHS = new Set(', '  let boardProjectActionBusy'),
    section('  function boardProjectService(current) {', '  // What the head shows: the saved reference'), section('    async function captureThreadInputs(', '    // CTX-03: ask the helper which sources fit')].join('\n'), scope);
  const pick = () => {
    scope.additions = [{ id: 'pick-' + ++picks, kind: 'file', label: '견적.md', sourceRef: { path: file } }];
    vm.runInContext("grantPickedChatFiles('dm', additions)", scope);
    d.codex.threads[0] = { ...d.room(), inputSources: InputContext.addInputSources(d.room().inputSources, scope.additions) };
  };
  const press = () => d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
  const refused = async want => {
    await press();
    assert.equal(ChatState.chatOperationalNotice(d.room().sendError).text, want, d.room().sendError);
    assert.deepEqual([d.posts.length, d.room().messages.filter(message => message.status === 'submitting').length, d.codex.threadDrafts.dm, d.room().inputSources.map(input => input.id)], [sent, 0, '견적 봐 줘', ['pick-' + first]]);
  };
  let sent = 0, first;
  for (const [change, want] of [[() => fs.writeFile(file, '고친 내용'), '고른 뒤 파일이 바뀌었습니다. 다시 골라 주세요.'],
    [async () => { await fs.rename(file, file + '.old'); await fs.writeFile(file, '새 파일'); }, '고른 뒤 파일이 바뀌었습니다. 다시 골라 주세요.'],
    [() => { now += 61 * 60_000; }, '연결한 폴더 밖의 파일입니다. 폴더를 연결하거나 파일을 다시 골라 주세요.'],
    [() => { vm.runInContext('pickedChatFiles.clear()', scope); }, '연결한 폴더 밖의 파일입니다. 폴더를 연결하거나 파일을 다시 골라 주세요.']]) {
    d.bridge.setDraft('견적 봐 줘', 'dm'); pick(); first = picks; await vm.runInContext('Promise.all(pickedChatFiles.values())', scope); await change();
    await refused(want); pick();
    assert.deepEqual(d.room().inputSources.map(input => input.id), ['pick-' + first], 'still the same one attachment');
    assert.equal((await press()).accepted, true, d.room().sendError);
    const post = d.posts.at(-1); assert.deepEqual([d.posts.length, post.message, post.contextSnapshotIds.length], [++sent, '견적 봐 줘', 1]);
    assert.deepEqual([d.codex.threadDrafts.dm, d.room().inputSources.length, d.room().sendError ?? null], ['', 0, null]);
    d.fail(d.room().messages.find(message => message.requestId === post.requestId));
  }
});

// One room whose send is out and waits for its answer, and what the person attaches for the next message: the real send, the real attach and choose actions, the real desk record and its reopening.
const fileAt = (id, path) => ({ id, kind: 'file', label: path, sourceRef: { path } }), evidenceOf = id => ({ sourceId: id, snapshotId: id, hash: 'h-' + id }), projectOf = id => ({ boardId: 'b', projectId: id, rootId: 'r', title: id });
async function awaitingRoom(extra, { file, evidence, project }) {
  const claude = extra.engineId === 'claude' ? { engineId: 'claude', engineProfileId: 'claude-default' } : {};
  let answer; const d = desk({ reply: () => new Promise((yes, no) => { answer = { yes: () => yes(claude), no: () => no(Object.assign(new Error('refused'), { status: 409, accepted: false, dispatchStatus: 'rejected' })) }; }) });
  if (claude.engineId) d.codex.engines.push({ id: 'claude', status: 'ready', profiles: [{ id: 'claude-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'claudeAi' } }] });
  const updateThreadById = (id, update) => { d.codex.threads = d.codex.threads.map(thread => thread.id === id ? update(thread) : thread); };
  const own = vm.runInNewContext(`({ ${section('      addInputSources(threadId, sources', "      // CTX-03 '이것도 붙일까요?'.")} ${section('      removeInputSource(threadId, sourceId) {', '      async captureInputs(')}
    ${section('      setRequestProjectTarget(threadId, target) {', '      setThreadQuery(')} ${section('      attachBriefingComment(threadId, comment', '      // CHAT-05: take one saved comment')} })`, {
    state: { codex: d.codex, hudOpen: true }, ChatState, InputContext, BriefingState, updateThreadById, getCodexThreadById: (codex, id) => codex.threads.find(thread => thread.id === id), getCodexThreadDraft: (codex, id) => codex.threadDrafts[id] || '',
    browserToolUserSelections: new Map(), chatRequestProjectDisplays: new Map(), chatRequestProjectDisplayScopes: new Map(), createChatProjectScope: () => null, epochScope: {}, emit() {}, Map, Error, Array });
  Object.assign(d.bridge, own, { prepareBriefingInputSend: async () => ({ current: () => true, dispose() {} }) });
  Object.assign(d.codex.threads[0], extra, claude, { inputSources: file ? [file] : [], briefingInputs: evidence ? [evidence] : [], ...(project && { requestProjectTarget: project }) });
  d.bridge.setDraft('견적 봐 줘', 'dm');
  const sent = d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
  for (let i = 0; i < 40 && !answer; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(d.posts.length, 1, d.room().sendError);
  return { d, sent, answer };
}
const comment = (id, text) => ({ commentId: 'c-' + id, commentSeq: 1, briefingId: 'b1', stepId: 's1', text, contextSnapshotIds: [id] });
const heldFor = (thread, draft) => [draft, [...thread.inputSources].map(input => input.sourceRef.path), [...thread.briefingInputs].map(input => input.snapshotId), thread.requestProjectTarget?.projectId ?? null];
function closedAndOpened(codex) {
  const record = JSON.parse(JSON.stringify({ chat: { threads: codex.threads, threadDrafts: ChatState.draftsForRecord(codex), activeThreadId: 'dm' } }));
  new Function('state', 'snapshot', 'ChatState', section('    const draftsInFlight = state.codex.draftsBeingSent', '    snapshot = ChatState.compactDeskChatForRecord(snapshot'))({ codex }, record, ChatState);
  const opened = { threads: [], authStatus: {}, chatProtocol: { requests: {} } };
  new Function('snapshot', 'state', 'ChatState', 'normalizeChatRequestProjectDraft', 'chatBindingNonce', 'priorById', 'priorByConv', section('        const restoreSnapshotThreadDraft = (thread) => {', '        state.codex.hudView = snapshot.chat.hudView'))(
    JSON.parse(JSON.stringify(record)), { codex: opened }, ChatState, row => ({ ...row }), () => 'n1', new Map(), new Map());
  return opened;
}
const WAITING_ROOMS = { Claude: { engineId: 'claude' }, several: { type: 'group', participants: ['나'] } };

test('closed while the answer is awaited: what was attached and chosen for the next message is still there, and nothing that went is', async () => {
  for (const [name, extra] of Object.entries(WAITING_ROOMS)) {
    const carried = { file: fileAt('f1', '/보낸.md'), evidence: extra.engineId ? null : evidenceOf('e1'), project: projectOf('sent') };
    const reopened = async act => { const { d, sent, answer } = await awaitingRoom(extra, carried); act(d); const opened = closedAndOpened(d.codex); answer.yes(); await sent; return [heldFor(opened.threads[0], opened.threadDrafts.dm), heldFor(d.room(), d.codex.threadDrafts.dm)]; };
    const next = d => { d.bridge.setDraft('납기도', 'dm'); d.bridge.addInputSources('dm', [fileAt('f2', '/다음.md')]); d.bridge.attachBriefingComment('dm', comment('e2', '이 근거로'), [evidenceOf('e2')], () => true); d.bridge.setRequestProjectTarget('dm', projectOf('next')); };
    // The room that stays open and the one opened again hold the same.
    const want = ['납기도\n\n이 근거로', ['/다음.md'], ['e2'], 'next'];
    assert.deepEqual(await reopened(next), [want, want], name);
    // Nothing chosen since: nothing of the message that went comes back.
    assert.deepEqual(await reopened(d => d.bridge.setDraft('납기도', 'dm')), [['납기도', [], [], null], ['납기도', [], [], null]], name + ': only words');
    assert.deepEqual(await reopened(() => {}), [['', [], [], null], ['', [], [], null]], name + ': nothing');
  }
});

test('the same file attached again while the answer is awaited: the send takes its own, the next message keeps the other', async () => {
  const path = '/견적.md', ids = thread => [...thread.inputSources].map(input => input.id);
  for (const [name, extra] of Object.entries(WAITING_ROOMS)) {
    const run = async (act, how = 'yes') => { const { d, sent, answer } = await awaitingRoom(extra, { file: fileAt('f1', path) }); act(d);
      const chips = ids(d.room()), opened = closedAndOpened(d.codex); answer[how](); await sent; return { d, chips, opened: ids(opened.threads[0]), left: ids(d.room()) }; };
    const again = d => d.bridge.addInputSources('dm', [fileAt('f2', path)]), out = id => d => d.bridge.removeInputSource('dm', id), all = (...acts) => d => acts.forEach(act => act(d));
    let { d, chips, opened, left } = await run(all(d => d.bridge.setDraft('이것도 봐 줘', 'dm'), again));
    assert.deepEqual([chips, opened, left, d.codex.threadDrafts.dm], [['f1'], ['f2'], ['f2'], '이것도 봐 줘'], name + ': one chip, and it stays for the next message');
    // The first answer is over: the next message carries the file.
    d.fail(d.room().messages.find(message => message.requestId === d.posts[0].requestId));
    const next = d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } });
    for (let i = 0; i < 40 && d.posts.length < 2; i++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(d.posts.map(post => [post.message, [...post.contextSnapshotIds]]), [['견적 봐 줘', ['snap-f1']], ['이것도 봐 줘', ['snap-f2']]], name + ' ' + d.room().sendError);
    void next;
    // Taken out after that, or taken out and put back: the last thing done counts.
    assert.deepEqual((({ opened, left }) => [opened, left])(await run(all(again, out('f1')))), [[], []], name + ': taken out');
    assert.deepEqual((({ opened, left }) => [opened, left])(await run(all(out('f1'), again))), [['f2'], ['f2']], name + ': out, then picked');
    assert.deepEqual((({ opened, left }) => [opened, left])(await run(all(out('f1'), d => d.bridge.addInputSources('dm', [fileAt('f1', path)])))), [['f1'], ['f1']], name + ': out, then undone');
    // Refused: the words are back with the file once.
    ({ d, left } = await run(again, 'no')); assert.deepEqual([left, d.codex.threadDrafts.dm], [['f1'], '견적 봐 줘'], name + ': refused');
    // Not attached again: it went with its message.
    assert.deepEqual((({ opened, left }) => [opened, left])(await run(() => {})), [[], []], name + ': once');
  }
});

test('a file picked again while a send carries it: the pick is good for the one the next message keeps', () => {
  const grants = [], scope = vm.createContext({ Map, thread: { id: 'dm', inputSources: [fileAt('f1', '/견적.md')] }, ChatState: { clientThreadBinding: room => room.id },
    getCodexThreadById: () => scope.thread, boardProjectService: () => ({ service: {}, fileModule: { createEGDeskNativeFilePickers: () => ({ grantChatFile: async ({ attachmentId }) => { grants.push(attachmentId); } }) } }),
    state: { codex: { draftsBeingSent: { dm: { requestId: 'r', draft: { inputSources: [fileAt('f1', '/견적.md')] } } } } }, additions: [fileAt('f2', '/견적.md')] });
  vm.runInContext(section('  const pickedChatFiles = new Map();', '  async function captureManagedFileInput('), scope);
  const pick = () => { grants.length = 0; vm.runInContext("grantPickedChatFiles('dm', additions)", scope); return [...grants].sort(); };
  assert.deepEqual(pick(), ['f1', 'f2'], 'the first keeps its pick too: a refusal gives it back');
  delete scope.state.codex.draftsBeingSent.dm; assert.deepEqual(pick(), ['f1'], 'no send: still the same one attachment');
});

// The card let go on the conversation, as the hand does it: attachCardToChat with the room's own bridge.
const attachByHand = d => new Function('state', 'chatInputSourceForView', 'resolveChatComposerForTarget', 'getCodexThreadById', 'InputContext', 'userSelectedChatSources',
  `${section('    const sameChatSource =', '    const discussCanvasCardInChat =')} return attachCardToChat;`)(
  { codex: d.codex, codexBridge: d.bridge }, card => card.now(), () => ({ closest: () => ({ querySelector: () => ({ dataset: { threadId: 'dm' } }) }) }), (codex, id) => codex.threads.find(thread => thread.id === id), InputContext, (_id, list) => list);
const cardOf = (kind, ref, more = {}) => { let n = 0; const card = { id: 'card', ref, now: () => ({ id: `c${++n}`, kind, label: '견적', sourceRef: { viewId: 'card', boardId: null, ...card.ref }, ...more }) }; return card; };

test('a file let go on the conversation leaves a picture that was put on from the same card before', async () => {
  const card = cardOf('file', { fileId: 'svg', draftId: 'd' }), { d, sent, answer } = await awaitingRoom({}, { file: card.now() });
  answer.yes(); await sent;
  d.room().inputSources = [ChatState.pictureInput({ pictureId: 'pic-1', name: 'a.png' }, { id: 'p1', viewId: 'card' })];
  attachByHand(d)(card);
  assert.deepEqual([...d.room().inputSources].map(input => input.kind), ['picture', 'file']);
});

test('the same card let go on the conversation again while the answer is awaited goes with the next message too', async () => {
  for (const [kind, ref] of [['file', { fileId: 'f', draftId: 'd' }], ['board-element', {}]]) for (const [name, extra] of Object.entries(WAITING_ROOMS)) {
    const card = cardOf(kind, ref), first = card.now(), { d, sent, answer } = await awaitingRoom(extra, { file: first });
    const id = attachByHand(d)(card);
    assert.deepEqual([...d.room().inputSources].map(input => input.id), [id], `${name} ${kind}: one attachment on screen`);
    answer.yes(); await sent;
    assert.deepEqual([...d.room().inputSources].map(input => input.sourceRef.viewId), ['card'], `${name} ${kind}: the next message has its own`);
    assert.notEqual(d.room().inputSources[0].id, first.id);
  }
});

test('a card whose working copy, page or account is another one now takes the place of its earlier attachment; unchanged, it stays as it was chosen', () => {
  const run = (kind, before, after, more = {}, moreAfter = more) => {
    const old = { ...cardOf(kind, before, more).now(), id: 'old', browserToolPermission: 'interact' }, room = { id: 'dm', inputSources: [old] }, codex = { threads: [room] };
    const bridge = { removeInputSource: (_id, id) => { room.inputSources = InputContext.removeInputSource(room.inputSources, id); }, addInputSources: (_id, list) => { room.inputSources = InputContext.addInputSources(room.inputSources, list); } };
    const given = attachByHand({ codex, bridge })(cardOf(kind, after, moreAfter));
    assert.deepEqual(room.inputSources.map(input => input.id), [given], 'one attachment, and it is the one pointed at');
    return room.inputSources[0];
  };
  assert.equal(run('file', { fileId: 'f', draftId: 'd1' }, { fileId: 'f', draftId: 'd2' }).sourceRef.draftId, 'd2', 'what "현재 파일을 다시 첨부해 주세요" asks for');
  assert.equal(run('browser', { uri: 'https://a.invalid/' }, { uri: 'https://b.invalid/' }).sourceRef.uri, 'https://b.invalid/');
  assert.equal(run('browser', { uri: 'https://a.invalid/', accountId: '1' }, { uri: 'https://a.invalid/', accountId: '2' }).sourceRef.accountId, '2');
  assert.equal(run('browser', { uri: 'https://a.invalid/' }, { uri: 'https://a.invalid/' }, { browserToolIdentity: { cardEpoch: 1 } }, { browserToolIdentity: { cardEpoch: 2 } }).browserToolIdentity.cardEpoch, 2);
  assert.deepEqual((({ id, browserToolPermission }) => [id, browserToolPermission])(run('browser', { uri: 'https://a.invalid/' }, { uri: 'https://a.invalid/' })), ['old', 'interact']);
});

// ---- pictures on a message ----
const pictureRow = (letter, name) => ({ pictureId: 'pic-' + letter.repeat(64), name, mediaType: 'image/png', width: 40, height: 20, byteSize: 100 });
const PHOTO = pictureRow('a', '현장.png'), PLAN = pictureRow('b', '도면.png');
const pictureDesk = (options = {}, room = {}) => {
  const d = desk(options);
  d.codex.chatCapabilities = ['send', 'stream', 'pictures'];
  Object.assign(d.codex.threads[0], room);
  d.attach = (...rows) => { d.codex.threads[0].inputSources = rows.map(row => ChatState.pictureInput(row, { viewId: 'card' })); };
  d.press = text => { d.bridge.setDraft(text, 'dm'); return d.bridge.sendMessage({ manualOwner: { threadId: 'dm', binding: ChatState.clientThreadBinding(d.room()), roomGeneration: 0 } }); };
  d.chips = () => [...d.room().inputSources].map(input => input.picture?.pictureId || input.id);
  return d;
};
const plainRows = rows => rows && JSON.parse(JSON.stringify(rows));

test('a picture goes with the words it was put on, is drawn under them at once, and leaves the composer', async () => {
  let captured = null;
  const d = pictureDesk({ capture: inputs => { captured = [...inputs].map(input => input.id); return []; } });
  d.attach(PHOTO, PLAN);
  const sent = d.press('이 현장 어때?');
  assert.deepEqual(plainRows(d.room().messages[0].pictures), [PHOTO, PLAN], 'drawn in the same turn as the key');
  assert.equal((await sent).accepted, true, d.room().sendError);
  assert.deepEqual(d.posts.map(post => post.pictures), [[{ pictureId: PHOTO.pictureId, name: '현장.png' }, { pictureId: PLAN.pictureId, name: '도면.png' }]], 'by ID and name, once');
  assert.deepEqual(captured, [], 'nothing is captured for a picture');
  assert.deepEqual([d.chips(), d.codex.threadDrafts.dm, plainRows(d.room().messages[0].pictures)], [[], '', [PHOTO, PLAN]]);
  // The next message carries none: only what was put on goes.
  d.fail(d.room().messages[0]);
  assert.equal((await d.press('고마워')).accepted, true, d.room().sendError);
  assert.equal(d.posts[1].pictures, undefined); assert.equal(d.room().messages.at(-1).pictures, undefined);
});

test('an engine or an older app part that takes no pictures: nothing goes, and the words and the pictures stay', async () => {
  for (const [room, capabilities, why] of [[{ engineId: 'antigravity' }, ['pictures'], /이 대화의 AI 엔진에는 그림을 보낼 수 없습니다/], [{}, ['send'], /EG-Desk를 다시 켠 뒤/]]) {
    const d = pictureDesk({}, room);
    d.codex.chatCapabilities = capabilities;
    if (room.engineId) d.codex.engines.push({ id: 'antigravity', status: 'ready', profiles: [{ id: 'antigravity-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn' } }] });
    d.attach(PHOTO); d.codex.threads[0].conversationId = null;
    await d.press('이 현장 어때?');
    assert.equal(d.posts.length, 0);
    assert.deepEqual([d.chips(), d.codex.threadDrafts.dm, d.room().messages.length], [[PHOTO.pictureId], '이 현장 어때?', 0]);
    assert.match(d.room().sendError, why);
  }
});

test('refused because of a picture: words and pictures are back once, and without that picture the rest goes', async () => {
  let no = true;
  const d = pictureDesk({ reply: () => { if (no) throw Object.assign(new Error('그림이 남아 있지 않습니다'), { code: 'CHAT_PICTURE_MISSING', status: 409, accepted: false, dispatchStatus: 'rejected' }); return {}; } });
  d.attach(PHOTO, PLAN);
  assert.equal((await d.press('이 현장 어때?')).accepted, false);
  assert.deepEqual([d.chips(), d.codex.threadDrafts.dm], [[PHOTO.pictureId, PLAN.pictureId], '이 현장 어때?']);
  no = false; d.attach(PLAN);
  assert.equal((await d.press('이 현장 어때?')).accepted, true, d.room().sendError);
  assert.deepEqual(d.posts.map(post => post.pictures.length), [2, 1]);
  assert.deepEqual(d.chips(), []);
});

test('sent again from a refused message: the same pictures go once more in one request, and none waits in the composer to go twice', async () => {
  let no = true;
  const d = pictureDesk({ reply: () => { if (no) throw Object.assign(new Error('refused'), { status: 409, accepted: false, dispatchStatus: 'rejected' }); return {}; } });
  d.attach(PHOTO);
  await d.press('이 현장 어때?');
  const refused = d.room().messages.find(message => message.status === 'failed');
  assert.deepEqual(plainRows(refused.pictures), [PHOTO]);
  no = false;
  const result = await d.bridge.resendMessage({ retryThreadId: 'dm', retryMessageId: refused.id });
  assert.equal(result?.accepted, true, d.room().sendError);
  assert.deepEqual(d.posts.map(post => post.pictures.map(picture => picture.pictureId)), [[PHOTO.pictureId], [PHOTO.pictureId]]);
  assert.notEqual(d.posts[0].requestId, d.posts[1].requestId);
  assert.deepEqual([d.chips(), d.codex.threadDrafts.dm], [[], '']);
  assert.deepEqual([...d.room().messages].filter(message => message.role === 'user').map(message => plainRows(message.pictures)), [[PHOTO]], 'one message, with its picture');
});

test('a run that failed is asked again with its pictures; another picture put on meanwhile stays for the next message', async () => {
  const d = pictureDesk();
  d.attach(PHOTO);
  const { requestId } = await d.press('이 현장 어때?');
  const asked = d.fail(d.room().messages.find(message => message.requestId === requestId));
  d.attach(PLAN);
  const again = await d.bridge.retryRun('dm', asked.runId);
  assert.equal(again?.accepted, true, d.room().sendError);
  assert.deepEqual(d.posts.map(post => post.pictures.map(picture => picture.pictureId)), [[PHOTO.pictureId], [PHOTO.pictureId]]);
  assert.deepEqual(d.chips(), [PLAN.pictureId]);
});

test('another engine chosen before the send: the pictures go to it, in the one request', async () => {
  const d = pictureDesk({ reply: () => ({ engineId: 'claude', engineProfileId: 'claude-default' }) }, { engineId: 'claude', engineProfileId: 'claude-default', conversationId: null });
  d.codex.engines.push({ id: 'claude', status: 'ready', profiles: [{ id: 'claude-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'claudeAi' } }] });
  d.attach(PHOTO);
  assert.equal((await d.press('이 현장 어때?')).accepted, true, d.room().sendError);
  assert.deepEqual([d.posts.length, d.posts[0].pictures.length, d.posts[0].contextSnapshotIds.length], [1, 1, 0]);
  assert.deepEqual(d.chips(), []);
});
