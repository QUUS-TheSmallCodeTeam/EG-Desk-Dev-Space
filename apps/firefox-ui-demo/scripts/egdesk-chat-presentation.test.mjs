import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as ThreadRouting from '../overlay/resources/EGDeskThreadRouting.sys.mjs';
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const between = (start, end) => {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `production block: ${start.trim()}`);
  return source.slice(a, b);
};

class Node {
  constructor(tag, props = {}, children = []) {
    this.tag = tag;
    this.props = props;
    this.children = children.filter(child => child != null);
    this.events = {};
  }
  addEventListener(type, fn) { this.events[type] = fn; }
  appendChild(node) { this.children.push(node); return node; }
  append(...nodes) { this.children.push(...nodes); }
}
const el = (tag, props = {}, ...children) => new Node(tag, props, children);
const descendants = node => typeof node === 'string' ? [] : [node, ...node.children.flatMap(descendants)];
const byClass = (node, name) => descendants(node).find(child => (child.props.class || '').split(' ').includes(name));
const text = node => typeof node === 'string' ? node : node.children.map(text).join('');

function threadSection(thread, profile = { label: 'Codex', name: 'Codex' }) {
  const block = between('      const renderThreadSection = ', '\n\n      threadRail.appendChild(renderThreadSection(');
  const keys = ['el', 'codex', 'activeThread', 'codexBridge', 'codexThreadRowLabel', 'bindChatRoomRowKeys',
    'openRoomFromKeyboard', 'formatRelativeTime', 'codexThreadKindMeta', 'codexThreadAgentProfile', 'ChatState',
    'engineContext', 'codexThreadSessionKey', 'buildCodexSessionBadge', 'renderEngineBadge', 'stripMarkdown', 'codexThreadPreview', 'renderThreadMenu', 'query', 'ThreadRouting',
    'buildCodexThreadKindBadge'];
  // A42: the production kind badge, so the row shows the real '대화' / '보드 스레드' words.
  const kindBadge = compileFunction(`${between('  function buildCodexThreadKindBadge(thread) {', '\n  }\n')}\n  }\nreturn buildCodexThreadKindBadge;`, ['el', 'ChatHistoryView'])(el, ChatHistoryView);
  const context = { auth: { isLoggedIn: true }, engines: [{ id: 'claude', label: 'Claude', status: 'ready' }] };
  const values = [el, { threadMenu: null }, thread, { selectThread() {} }, t => t.title, () => {}, () => {},
    () => '방금', type => ({ label: type === 'group' ? 'Board' : 'Codex' }), () => profile, ChatState,
    context, t => t.session || 'resumed', () => el('span', { class: 'egd-codex-session-badge' }, '로컬 기록'),
    t => el('span', { class: 'egd-codex-engine-badge' }, ChatState.chatEngineChipView(t, context).label),
    value => value, t => t.messages.at(-1)?.content || '', () => el('div'), '', ThreadRouting, kindBadge];
  const render = compileFunction(`${block}\nreturn renderThreadSection;`, keys)(...values);
  return render('전체', [thread]);
}

function chromeState(codex, activeEngine) {
  const block = between('      const bridgeNotice = codexBridgeNotice(codex);', '\n      const authCardNeeded =');
  const keys = ['codexBridgeNotice', 'codex', 'activeEngine', 'buildCodexBridgeNotice', 'codexBridge', 'el', 'codexAccessRow', 'codexAccessActions', 'isHudListView', 'activeThread'];
  const bridge = { startLogin() {}, refreshAuthStatus() {}, signOut() {} };
  const state = codex.connected ? 'online' : 'offline';
  // SUB-14 account access chip and its recovery chips, from their production definitions in mountCodexHUD.
  const accessRow = compileFunction(`${between('    const ACCESS_STATE_VALUES = ', "    // Recovery is the user's pick")}\nreturn codexAccessRow;`, [])();
  const accessActions = compileFunction(`${between('    let accessWaitKey = null;', '    const onMessageScrollGesture = ')}\nreturn codexAccessActions;`, ['codexBridge', 'el'])(bridge, el);
  return compileFunction(`${block}\nreturn { chromeRow, connectionNotice };`, keys)(
    () => ({ state }), codex, activeEngine, () => state === 'online' ? null : el('div', {}, '연결 확인'), bridge, el, accessRow, accessActions, true, null);
}

test('room row prioritizes title, latest message and time without duplicate Codex labels', () => {
  const thread = { id: 'one', type: 'dm', title: 'Codex', profileEnabled: false,
    engineId: 'codex', messages: [{ content: '최근 메시지', createdAt: 1 }] };
  const row = threadSection(thread);
  const body = byClass(row, 'egd-codex-thread-item-body');
  assert.deepEqual(body.children.map(child => child.props.class),
    ['egd-codex-thread-item-top', 'egd-codex-thread-item-bottom']);
  assert.equal(text(byClass(row, 'egd-codex-thread-title')), 'Codex');
  assert.equal(text(byClass(row, 'egd-codex-thread-preview')), '최근 메시지');
  assert.equal(text(byClass(row, 'egd-codex-thread-time')), '방금');
  // A42: the kind sits beside the title, so a plain room stays two lines tall.
  assert.deepEqual(byClass(row, 'egd-codex-thread-item-top').children.map(child => child.props.class),
    ['egd-codex-thread-title', 'egd-codex-thread-kind egd-codex-thread-kind-dm', 'egd-codex-thread-time']);
  assert.equal(text(byClass(row, 'egd-codex-thread-kind')), '대화');
  assert.equal(byClass(row, 'egd-codex-thread-meta-row'), undefined);
  assert.equal(byClass(row, 'egd-codex-engine-badge'), undefined);
  assert.equal(byClass(row, 'egd-codex-agent-profile-chip'), undefined);
  assert.equal(byClass(row, 'egd-codex-session-badge'), undefined);
});

test('room avatar uses an approved tone class for its room and no inline colour', () => {
  const thread = { id: 'one', type: 'dm', title: 'codex', profileEnabled: false, engineId: 'codex', messages: [] };
  const avatar = byClass(threadSection(thread), 'egd-codex-thread-avatar');
  assert.equal(avatar.props.class, `egd-codex-thread-avatar egd-profile-avatar-tone-${ChatState.roomAvatarTone('one')}`);
  assert.equal(avatar.props.style, undefined);
  assert.equal(text(avatar), 'C');
});

test('distinct Board, Agent and provider identities remain visible', () => {
  const thread = { id: 'board', type: 'group', title: '회의 준비', profileEnabled: true,
    engineId: 'claude', messages: [{ content: '다음 단계', createdAt: 1 }] };
  const row = threadSection(thread, { label: 'Rio', name: 'Rio Agent' });
  assert.equal(text(byClass(row, 'egd-codex-thread-kind')), '보드 스레드');
  assert.equal(byClass(row, 'egd-codex-thread-kind').props.class, 'egd-codex-thread-kind egd-codex-thread-kind-group');
  assert.equal(byClass(byClass(row, 'egd-codex-thread-meta-row'), 'egd-codex-thread-kind'), undefined, 'the kind is shown once, beside the title');
  assert.equal(text(byClass(row, 'egd-codex-agent-profile-chip')), 'Rio');
  assert.equal(text(byClass(row, 'egd-codex-engine-badge')), 'Claude');
  assert.equal(text(byClass(row, 'egd-codex-thread-preview')), '다음 단계');
});

test('a profile matching the title is not repeated, and default Codex stays implicit', () => {
  const thread = { id: 'rio', type: 'dm', title: 'rio', profileEnabled: true,
    engineId: 'codex', messages: [{ content: '메시지', createdAt: 1 }] };
  const row = threadSection(thread, { label: 'Rio', name: 'Rio Agent' });
  assert.equal(byClass(row, 'egd-codex-agent-profile-chip'), undefined);
  assert.equal(byClass(row, 'egd-codex-engine-badge'), undefined);
});

test('plain local-only rooms retain their important binding status without an Agent badge', () => {
  const thread = { id: 'local', type: 'dm', title: '기록', profileEnabled: false, session: 'local',
    engineId: 'codex', messages: [{ content: '메시지', createdAt: 1 }] };
  const row = threadSection(thread);
  assert.equal(text(byClass(row, 'egd-codex-session-badge')), '로컬 기록');
  assert.equal(text(byClass(row, 'egd-codex-thread-kind')), '대화');
  assert.equal(byClass(row, 'egd-codex-engine-badge'), undefined);
});

test('healthy connection chips are absent; login, offline and engine problems remain visible', () => {
  const signedIn = { connected: true, error: null, authStatus: { isLoggedIn: true } };
  assert.equal(chromeState(signedIn, { engineId: 'codex', ready: true }).chromeRow, null);
  const login = chromeState({ ...signedIn, authStatus: { isLoggedIn: false } }, { engineId: 'codex', ready: false });
  assert.match(text(login.chromeRow), /로그인 필요/);
  assert.match(text(login.chromeRow), /로그인/);
  assert.doesNotMatch(text(login.chromeRow), /연결됨/);
  const offline = chromeState({ ...signedIn, connected: false }, { engineId: 'codex', ready: false });
  assert.ok(offline.connectionNotice);
  const claude = chromeState(signedIn, { engineId: 'claude', ready: false, reason: 'Claude 연결 확인' });
  assert.equal(text(claude.chromeRow), 'Claude 연결 확인');
});

test('operational notices retain original details and never turn uncertainty into failure or success', () => {
  assert.deepEqual(ChatState.chatOperationalNotice('권한이 부족합니다.'), { text: '권한이 부족합니다.', detail: null });
  const raw = '  Error: unavailable\nstack and provider detail  ';
  assert.deepEqual(ChatState.chatOperationalNotice(raw, { run: true }),
    { text: '실행을 마치지 못했습니다. 활동에서 확인해 주세요.', detail: raw });
  assert.deepEqual(ChatState.chatOperationalNotice(raw), { text: '문제가 발생했습니다. 자세히를 확인해 주세요.', detail: raw });
  assert.equal(ChatState.chatOperationalNotice('  '), null);
});

test('old failed requests do not relabel later stop or history errors; unconfirmed stays separate', () => {
  const block = between('        const threadRequests = Object.values(codex.chatProtocol.requests)', '\n        const status =');
  const select = compileFunction(`${block}\nreturn pending;`, ['codex', 'ChatState', 'activeThread']);
  const noticeBlock = between('        const operateBlocked = activeThread.sendError', "\n        if (typeof settleChatNotices === 'function')");
  const renderNotice = compileFunction(`${noticeBlock}\nreturn conversation;`,
    ['activeThread', 'ChatState', 'conversation', 'el', 'sendNoticeDetailsThreadId', 'memoManualSendNotices', 'chatEditedDraftNotices', 'codex']);
  const memoManualSendNotices = new Map();
  const chatEditedDraftNotices = new Map();
  const room = { id: 'room' };
  const state = requests => select({ chatProtocol: { requests } }, ChatState, room);
  const oldFailed = { localThreadId: 'room', status: 'failed' };
  assert.equal(state({ a: oldFailed }), undefined);
  for (const error of ['중지 여부를 확인하지 못했습니다: timeout', '상태를 확인하지 못했습니다: history unavailable',
    'Error: history refresh failed\nprovider detail']) {
    const conversation = el('div');
    renderNotice({ ...room, sendError: error }, ChatState, conversation, el, null, memoManualSendNotices, chatEditedDraftNotices);
    const notice = conversation.children[0];
    assert.doesNotMatch(text(notice), /메시지를 보내지 못했습니다/);
    assert.ok(text(notice).includes(error), 'the original error remains visible or expandable');
  }
  assert.equal(oldFailed.status, 'failed', 'the original request state is not changed');
  const unknown = { localThreadId: 'room', status: 'unconfirmed' };
  assert.equal(state({ a: oldFailed, b: unknown }), unknown);
  const unrelated = el('div');
  renderNotice({ ...room, sendError: 'Error: stop request failed' }, ChatState, unrelated, el, null, memoManualSendNotices, chatEditedDraftNotices);
  assert.equal(text(unrelated.children[0].children[0]), '문제가 발생했습니다. 자세히를 확인해 주세요.');
  assert.match(source, /pending\?\.status === 'unconfirmed'[\s\S]*?testid: 'chat-reconcile'/);
  assert.match(source, /\['error', 'failed'\]\.includes\(message\.status\) \? 'egd-codex-bubble-error'/);
  assert.match(source, /unconfirmed: '접수 미확인', failed: '전송 거절됨'/);
});

test('a current memo-send notice stays distinct from the original room error', () => {
  const block = between('        const operateBlocked = activeThread.sendError', "\n        if (typeof settleChatNotices === 'function')");
  const render = compileFunction(`${block}\nreturn conversation;`,
    ['activeThread', 'ChatState', 'conversation', 'el', 'sendNoticeDetailsThreadId', 'memoManualSendNotices', 'chatEditedDraftNotices', 'codex']);
  const error = 'Error: history refresh failed\nprovider detail';
  const room = { id: 'room', sendError: error };
  const chatEditedDraftNotices = new Map();
  const check = notices => render(room, ChatState, el('div'), el, null, notices, chatEditedDraftNotices);
  const shown = check(new Map([['room', { current: () => true }]]));
  assert.equal(shown.children.length, 2);
  assert.equal(shown.children[0].props.role, 'alert');
  assert.equal(shown.children[0].props.data.testid, 'chat-send-notice');
  assert.ok(text(shown.children[0]).includes(error), 'the original error details remain available');
  assert.equal(shown.children[1].props.role, 'status');
  assert.equal(shown.children[1].props.data.testid, 'chat-memo-send-blocked');
  assert.match(text(shown.children[1]), /보내지 않았습니다.*초안은 그대로입니다/);
  for (const notices of [new Map([['other-room', { current: () => true }]]),
    new Map([['room', { current: () => false }]])]) {
    const hidden = check(notices);
    assert.equal(hidden.children.length, 1, 'another room or expired notice is not displayed');
    assert.ok(text(hidden.children[0]).includes(error));
  }
  assert.equal(room.sendError, error);
});

// Run the production project-recheck callback, notice lifetime and notice
// renderer together. The project reply, clock and authority scopes are local
// fixtures; this does not run a provider or exercise a browser send button.
function editedDraftNoticeFixture() {
  const error = 'Error: history refresh failed\nprovider detail';
  const room = { id: 'room', clientBindingId: 'wire-room', inputSources: [], briefingInputs: [], messages: [], sendError: error };
  const other = { id: 'other-room', clientBindingId: 'wire-other', inputSources: [], briefingInputs: [], messages: [], sendError: '다른 방 오류' };
  const state = { codex: { threads: [room, other], activeThreadId: room.id, activityRoomGeneration: 0,
    threadDrafts: { [room.id]: '원래 초안', [other.id]: '다른 초안' }, threadDraftRevisions: { [room.id]: 1, [other.id]: 1 } } };
  const memoManualSendNotices = new Map(), chatEditedDraftNotices = new Map(), timers = new Map(), watches = [];
  const flags = { owner: true, scope: true, watch: true, editedWatch: true };
  let nextTimer = 0, reads = 0, emissions = 0, onEdited = 0, releaseRead;
  const pendingRead = new Promise(resolve => { releaseRead = resolve; });
  const value = { roomId: 'wire-room', status: 'none', source: null, inheritance: null, override: null, project: null };
  const window = { setTimeout: (fn, ms) => { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id) };
  const scope = () => ({ signal: { aborted: false }, current: () => flags.scope, finish() {} });
  const lookup = compileFunction(`${between('  function getCodexThreadById(', '\n  function getActiveCodexThread(')}\nreturn getCodexThreadById;`, [])();
  const watchMemoRead = (threadId, options) => {
    watches.push({ threadId, options });
    return { current: () => flags.watch && (options?.includeAccess !== true || flags.editedWatch), release() {} };
  };
  const emit = () => { emissions++; };
  const noticeBlock = between('    const clearMemoManualSendNotice = ', '\n\n    connect();');
  const notices = compileFunction(`${noticeBlock}\nreturn { showMemoManualSendNotice, clearMemoManualSendNotice };`,
    ['memoManualSendNotices', 'chatEditedDraftNotices', 'window', 'state', 'createChatProjectScope', 'epochScope',
      'watchMemoRead', 'ChatState', 'getCodexThreadById', 'emit'])(memoManualSendNotices, chatEditedDraftNotices,
    window, state, scope, {}, watchMemoRead, ChatState, lookup, emit);
  const defaults = new Map(), actions = new Map();
  const roomState = compileFunction(`${between('  function chatRoomProjectState(', '\n  function createChatProjectScope(')}\nreturn chatRoomProjectState;`,
    ['chatRoomProjectDefaults', 'ChatState'])(defaults, ChatState);
  const targetsMatch = compileFunction(`${between('  function chatRoomProjectTargetsMatch(', '\n  function observeFileProjectAssociation(')}\nreturn chatRoomProjectTargetsMatch;`, [])();
  const prepareBlock = between('      async prepareRoomProjectSend(', '\n      async saveRoomProjectDefault(');
  const deps = { state, ChatState, getCodexThreadById: lookup, chatProjectDraftActions: actions, emit,
    normalizeChatRoomProjectDefault: () => assert.fail('no previous project is used in this fixture'),
    chatRoomProjectState: roomState, chatRoomProjectTargetsMatch: targetsMatch,
    chatRoomProjectExpectation: () => assert.fail('an edited draft must not reach dispatch preparation'),
    updateThreadById: () => assert.fail('the existing error must not be overwritten'),
    CHAT_ROOM_PROJECT_UNAVAILABLE: '프로젝트 확인 실패', CHAT_REQUEST_PROJECT_INVALID: '프로젝트 선택 오류' };
  const bridge = compileFunction(`return { ${prepareBlock} };`, Object.keys(deps))(...Object.values(deps));
  bridge.createProjectScope = () => scope();
  bridge.readRoomProjectDefault = async (threadId, options) => {
    assert.equal(threadId, room.id); assert.deepEqual(options, { force: true, supersede: true }); reads++;
    const result = await pendingRead;
    defaults.set(room.id, { binding: room.clientBindingId, scope: scope(), status: 'ready', value: result });
    return result;
  };
  const renderBlock = between('        const operateBlocked = activeThread.sendError', "\n        if (typeof settleChatNotices === 'function')");
  const render = compileFunction(`${renderBlock}\nreturn conversation;`,
    ['activeThread', 'ChatState', 'conversation', 'el', 'sendNoticeDetailsThreadId', 'memoManualSendNotices', 'chatEditedDraftNotices', 'codex']);
  return { state, room, other, error, flags, timers, watches, memoManualSendNotices, chatEditedDraftNotices,
    reads: () => reads, emissions: () => emissions, editedCallbacks: () => onEdited,
    start: () => bridge.prepareRoomProjectSend(room.id, null, () => flags.owner,
      () => { onEdited++; notices.showMemoManualSendNotice(room, 'draft-edited'); }),
    resolve: () => releaseRead(value),
    edit: text => { state.codex.threadDrafts[room.id] = text; state.codex.threadDraftRevisions[room.id]++; },
    showMemo: () => notices.showMemoManualSendNotice(room),
    render: thread => render(thread, ChatState, el('div'), el, null, memoManualSendNotices, chatEditedDraftNotices) };
}

test('a text-only edit renders its own notice beside the original error and memo conflict', async () => {
  const h = editedDraftNoticeFixture(), checking = h.start();
  assert.equal(h.reads(), 1);
  h.edit('사용자가 고친 초안'); h.resolve();
  assert.equal(await checking, false);
  assert.equal(h.editedCallbacks(), 1);
  assert.equal(h.state.codex.threadDrafts.room, '사용자가 고친 초안');
  assert.deepEqual(h.room.inputSources, []); assert.deepEqual(h.room.briefingInputs, []); assert.deepEqual(h.room.messages, []);
  assert.equal(h.room.sendError, h.error);
  assert.equal(h.memoManualSendNotices.has('room'), false, 'text editing is not a memo conflict');
  assert.deepEqual(h.watches[0], { threadId: 'room', options: { includeAccess: true } });

  h.showMemo();
  const shown = h.render(h.room);
  assert.deepEqual(shown.children.map(node => [node.props.data.testid, node.props.role]),
    [['chat-send-notice', 'alert'], ['chat-memo-send-blocked', 'status'], ['chat-edited-draft-notice', 'status']]);
  assert.ok(text(shown.children[0]).includes(h.error), 'the original error details remain intact');
  assert.match(text(shown.children[1]), /메모 질문.*보내지 않았습니다.*초안은 그대로입니다/);
  assert.match(text(shown.children[2]), /입력이 바뀌어.*보내지 않았습니다.*직접 다시 보내세요/);
  assert.doesNotMatch(text(shown.children[2]), /메모|예약/);
  assert.equal(h.room.sendError, h.error); assert.equal(h.state.codex.threadDrafts.room, '사용자가 고친 초안');
  assert.ok(h.emissions() > 0);

  h.flags.editedWatch = false;
  const stale = h.render(h.room);
  assert.deepEqual(stale.children.map(node => node.props.data.testid), ['chat-send-notice', 'chat-memo-send-blocked']);
  assert.ok(text(stale.children[0]).includes(h.error));
  h.flags.editedWatch = true; // Isolate the independent room-generation fence below.
  h.state.codex.activeThreadId = h.other.id; h.state.codex.activityRoomGeneration++;
  const other = h.render(h.other);
  assert.equal(other.children.length, 1); assert.equal(text(other.children[0]), '다른 방 오류');
  assert.equal(h.render(h.room).children.length, 1, 'the inactive room has no live status');
  h.state.codex.activeThreadId = h.room.id; h.state.codex.activityRoomGeneration++;
  assert.equal(h.render(h.room).children.length, 1, 'an old notice does not revive after a room round trip');
  assert.equal(h.room.sendError, h.error);
});

test('only a current text-only project recheck creates an edited-draft notice', async t => {
  for (const change of ['attachment', 'same-text', 'other-room', 'stale-owner']) await t.test(change, async () => {
    const h = editedDraftNoticeFixture(), checking = h.start();
    assert.equal(h.reads(), 1);
    h.edit(change === 'same-text' ? '원래 초안' : '사용자가 고친 초안');
    if (change === 'attachment') h.room.inputSources = [{ id: 'new-attachment', kind: 'file' }];
    if (change === 'other-room') { h.state.codex.activeThreadId = h.other.id; h.state.codex.activityRoomGeneration++; }
    if (change === 'stale-owner') h.flags.owner = false;
    h.resolve(); assert.equal(await checking, false);
    assert.equal(h.editedCallbacks(), 0); assert.equal(h.chatEditedDraftNotices.size, 0);
    assert.equal(h.memoManualSendNotices.size, 0); assert.equal(h.room.sendError, h.error);
  });
});

// A tiny tree with DOM-style reparenting, enough for the production notice code.
const treeNode = (tag, props = {}, ...children) => {
  const node = { tag, props, dataset: { ...(props?.data || {}) }, children: [], parent: null,
    get firstChild() { return this.children[0] || null; },
    get nextSibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] || null; },
    remove() { if (this.parent) { this.parent.children = this.parent.children.filter(item => item !== this); this.parent = null; } },
    insertBefore(child, before) {
      if (child && typeof child === 'object') { child.remove?.(); child.parent = this; }
      const at = before ? this.children.indexOf(before) : this.children.length;
      this.children.splice(at, 0, child); return child;
    },
    appendChild(child) { return this.insertBefore(child, null); } };
  for (const child of children.filter(child => child != null)) node.appendChild(child);
  return node;
};
const settleNotices = compileFunction(`${between('  const CHAT_NOTICES_TOP = ', "\n  // '응답 완료 / 활동 기록'")}\nreturn settleChatNotices;`,
  ['codexRequestOfRun'])((thread, run) => thread.messages.find(message => message.requestId === run.requestId));
const chatRow = (id, role, more = {}) => treeNode('div', { data: { testid: 'chat-message', messageId: id, role, ...more } });
const order = log => log.children.map(node => node.dataset.messageId || node.dataset.testid);

test('the edited-draft status stands beside independent memo and error notices, each readable without a box', () => {
  const block = between('        const operateBlocked = activeThread.sendError', "\n        if (typeof settleChatNotices === 'function')");
  const render = compileFunction(`${block}\nreturn conversation;`,
    ['activeThread', 'ChatState', 'conversation', 'el', 'sendNoticeDetailsThreadId', 'memoManualSendNotices', 'chatEditedDraftNotices', 'codex']);
  const room = { id: 'room', sendError: 'Error: original detail', messages: [] }, current = { current: () => true };
  const result = render(room, ChatState, treeNode('div'), treeNode, null, new Map([['room', current]]), new Map([['room', current]]));
  const log = treeNode('div'); settleNotices(result, log, { thread: room });
  assert.equal(result.children.length, 0, 'nothing is left in a box outside the log');
  const notices = new Map(log.children.map(node => [node.dataset.testid, node]));
  assert.deepEqual([...notices].map(([id, node]) => [id, node.props.role]).sort(),
    [['chat-edited-draft-notice', 'status'], ['chat-memo-send-blocked', 'status'], ['chat-send-notice', 'alert']]);
  assert.match(text(notices.get('chat-send-notice')), /Error: original detail/);
  assert.match(text(notices.get('chat-memo-send-blocked')), /메모 질문/); assert.match(text(notices.get('chat-edited-draft-notice')), /입력이 바뀌어/);
});

test('filters, history warnings, activity and expandable error details remain separately wired', () => {
  assert.match(source, /codexBridge\.setThreadFilter\(filterDef\.key\)/);
  assert.match(source, /\{ key: 'dm', label: '대화' \}/);
  assert.match(source, /codexBridge\.setThreadQuery\(threadSearch\.value\)/);
  for (const id of ['chat-local-history-coverage', 'chat-local-history-error', 'chat-binding-held', 'chat-agent-unavailable', 'chat-activity-open']) {
    assert.ok(source.includes(id), id);
  }
  assert.match(source, /class: 'egd-codex-notice-details'[\s\S]*?notice\.detail/);
  assert.match(source, /sendNoticeDetailsThreadId === activeThread\.id/);
  assert.match(css, /\.egd-codex-notice-details\[open\][^{]*\{[^}]*overflow:\s*auto/);
});

test('each notice stands where it belongs: missing history on top, a failure under its own message, the room at the end', () => {
  const notice = (id, more = {}) => treeNode('div', { data: { testid: id, ...more } });
  const thread = { id: 'room', messages: [{ id: 'q1', role: 'user', status: 'accepted', requestId: 'r1' }, { id: 'a1', role: 'assistant' },
    { id: 'q2', role: 'user', status: 'accepted', requestId: 'r2' }] };
  const make = () => treeNode('div', {}, chatRow('q1', 'user'), chatRow('a1', 'assistant', { runId: 'run1', conversationId: 'c' }), chatRow('q2', 'user'));
  const log = make(), pane = treeNode('div', {}, notice('chat-local-history-coverage'), notice('chat-run-error'), notice('chat-binding-held'), notice('chat-run-status', { status: 'failed' }));
  settleNotices(pane, log, { thread, run: { runId: 'run1', conversationId: 'c', requestId: 'r1' } });
  assert.deepEqual(order(log), ['chat-local-history-coverage', 'q1', 'a1', 'chat-run-status', 'chat-run-error', 'q2', 'chat-binding-held']);
  assert.equal(pane.children.length, 0);
  // With no failure to explain, the state of the room stands at the end.
  const calm = make(); settleNotices(treeNode('div', {}, notice('chat-run-status', { status: 'waiting-approval' })), calm, { thread, run: { runId: 'run1', conversationId: 'c' } });
  assert.deepEqual(order(calm), ['q1', 'a1', 'q2', 'chat-run-status']);
  // A run that failed before any answer explains itself under the request.
  const early = make(); settleNotices(treeNode('div', {}, notice('chat-run-error')), early, { thread, run: { runId: 'run2', conversationId: 'c', requestId: 'r2' } });
  assert.deepEqual(order(early), ['q1', 'a1', 'q2', 'chat-run-error']); assert.equal(early.children[3].dataset.chatNotice, 'message');
  // An unconfirmed request keeps its check button right under the words it is about.
  for (const status of ['unconfirmed', 'failed']) {
    const asked = { id: 'room', messages: [...thread.messages.slice(0, 2), { id: 'q2', role: 'user', status }] }, own = make();
    settleNotices(treeNode('div', {}, notice('chat-binding-held'), notice('chat-reconcile'), notice('chat-send-notice')), own, { thread: asked });
    assert.deepEqual(order(own), ['q1', 'a1', 'q2', 'chat-reconcile', 'chat-send-notice', 'chat-binding-held'], status);
  }
  // A new request nobody can vouch for says so under its own words; the failure before it keeps only its reason.
  const doubt = { id: 'room', messages: [...thread.messages.slice(0, 2), { id: 'q2', role: 'user', status: 'unconfirmed' }] }, both = make();
  settleNotices(treeNode('div', {}, notice('chat-run-error'), notice('chat-run-status', { status: 'unconfirmed' }), notice('chat-reconcile')), both, { thread: doubt, run: { runId: 'run1', conversationId: 'c', requestId: 'r1' } });
  assert.deepEqual(order(both), ['q1', 'a1', 'chat-run-error', 'q2', 'chat-run-status', 'chat-reconcile']);
  // No message to stand under: still shown, at the end. No known notice is dropped.
  const lost = make(); settleNotices(treeNode('div', {}, notice('chat-run-error'), notice('chat-send-notice')), lost, { thread, run: { runId: 'gone', requestId: 'gone' } });
  assert.deepEqual(order(lost).slice(3).sort(), ['chat-run-error', 'chat-send-notice']);
  // The short states keep their band under the log.
  for (const status of ['restoring', 'submitting', 'preparing-input']) {
    const band = treeNode('div', {}, notice('chat-run-status', { status })); settleNotices(band, make(), { thread }); assert.equal(band.children.length, 1, status);
  }
  for (const id of ['board-chat-route-outcome', 'chat-edited-draft-notice', 'chat-local-history-coverage', 'chat-local-history-error', 'chat-board-member-history-partial', 'chat-binding-held',
    'chat-agent-unavailable', 'chat-run-rate-limit', 'chat-run-error', 'chat-reconcile', 'chat-send-notice', 'chat-memo-send-blocked']) {
    const all = make(); settleNotices(treeNode('div', {}, notice(id)), all, { thread }); assert.ok(order(all).includes(id), id);
  }
});

test('a failure is said once: the way into the record joins its reason, and the line that only said it failed is gone', () => {
  const thread = { id: 'room', messages: [{ id: 'q1', role: 'user', status: 'accepted', requestId: 'r1' }] };
  const draw = ({ status = 'failed', why = 'chat-run-error', level, code, scope = false } = {}) => {
    const record = treeNode('button', { data: { testid: 'chat-activity-open' } });
    const line = treeNode('div', { data: { testid: 'chat-run-status', status } }, record);
    line.querySelector = sel => (sel.includes('chat-activity-open') ? record : scope && sel.includes('chat-run-scope') ? {} : null);
    const reason = why ? treeNode('div', { data: { testid: why, ...(level ? { level } : {}) } }) : null, log = treeNode('div', {}, chatRow('q1', 'user'));
    settleNotices(treeNode('div', {}, line, reason), log, { thread, run: { runId: 'run1', conversationId: 'c', requestId: 'r1', ...(code ? { error: { code } } : {}) } });
    return { rows: order(log), joined: reason?.children.includes(record) === true };
  };
  assert.deepEqual(draw(), { rows: ['q1', 'chat-run-error'], joined: true });
  assert.deepEqual(draw({ why: 'chat-run-rate-limit', level: 'limit' }), { rows: ['q1', 'chat-run-rate-limit'], joined: true });
  // Where the line says something the reason does not, both stay: no reason, only a warning, a lost connection, work that came back in part, another state.
  assert.deepEqual(draw({ why: null }), { rows: ['q1', 'chat-run-status'], joined: false });
  for (const more of [{ why: 'chat-run-rate-limit', level: 'warning' }, { code: 'RUNTIME_LOST' }, { scope: true }, { status: 'interrupted' }]) {
    const kept = draw(more); assert.equal(kept.joined, false, JSON.stringify(more)); assert.ok(kept.rows.includes('chat-run-status'), JSON.stringify(more));
  }
});

test('the names the bridge gives its own rows in the record are read in Korean, also in records already saved', () => {
  assert.equal(ChatState.activityTitle({ kind: 'fileChange', title: 'File changes (3)' }), '파일 변경 3건');
  assert.equal(ChatState.activityTitle({ kind: 'summary', title: 'Summary' }), '요약');
  assert.equal(ChatState.activityTitle({ kind: 'plan', title: 'Plan' }), '계획');
  // What the Agent ran, and any other name, is shown as it is.
  assert.equal(ChatState.activityTitle({ kind: 'commandExecution', title: 'ls "File changes (1)"' }), 'ls "File changes (1)"');
  assert.equal(ChatState.activityTitle({ kind: 'mcpToolCall', title: 'docs / Plan' }), 'docs / Plan');
  assert.equal(ChatState.activityTitle(null), '');
});

test('work that waits for an approval stands under its answer while that is the last word, and over the composer once more is said', () => {
  const waits = open => treeNode('div', { data: { testid: 'chat-task-board', open: String(open), line: 'true' } }, treeNode('button', { data: { testid: 'chat-task-approve' } }));
  const place = (rows, { open = false, taskRuns = ['run1'] } = {}) => {
    const log = treeNode('div', {}, ...rows), board = waits(open), pane = treeNode('div', {}, log, board);
    settleNotices(pane, log, { thread: { id: 'room', messages: [] }, taskRuns });
    assert.equal(board.children.length, 1, 'its button comes along');
    return board.parent === log ? order(log) : board.parent === pane && pane.children.at(-1) === board ? 'over the composer' : 'lost';
  };
  const q1 = () => chatRow('q1', 'user', { runId: 'run1' }), a1 = () => chatRow('a1', 'assistant', { runId: 'run1' }), q2 = () => chatRow('q2', 'user', { runId: 'run2' }), a2 = () => chatRow('a2', 'assistant', { runId: 'run2' });
  assert.deepEqual(place([q1(), a1()]), ['q1', 'a1', 'chat-task-board']);
  assert.equal(place([q1(), a1(), q2()]), 'over the composer', 'one more question was asked');
  assert.equal(place([q1(), a1(), q2(), a2()]), 'over the composer', 'and answered');
  assert.deepEqual(place([q1(), a1(), q2(), a2()], { taskRuns: ['run1', 'run2'] }), ['q1', 'a1', 'q2', 'a2', 'chat-task-board'], 'the last word waits as well');
  assert.equal(place([q2(), a2()]), 'over the composer', 'the answer it came from is not in this part of the conversation');
  assert.equal(place([q1(), a1()], { open: true }), 'over the composer', 'the unfolded list has one place');
  assert.deepEqual(place([]), ['chat-task-board'], 'no words yet: still shown');
});

test('DM label names the real recipient, including a long saved name, while Board does not point at one agent', () => {
  const src = between('  function chatConversationIdentity(', '\n  function usageMeter(');
  const identity = compileFunction(`${src}\nreturn chatConversationIdentity;`, ['ChatState'])(ChatState);
  const title = '전시회 준비'.repeat(20);
  const name = '자료 정리 담당'.repeat(20);
  const dm = identity({ type: 'dm', title }, { name }, { label: 'Claude' });
  assert.equal(dm.title, title);
  assert.equal(dm.recipient, name);
  assert.equal(dm.showRecipient, true);
  assert.equal(dm.composerLabel, `메시지 입력: ${title} · 받는 사람 ${name}`);
  assert.equal(identity({ type: 'dm', title: 'Claude' }, null, { label: 'Claude' }).showRecipient, false);
  assert.equal(identity({ type: 'dm', title }, { name: '없는 Agent', lifecycle: 'missing' }, { label: 'Codex' }).recipient, null);
  assert.equal(identity({ type: 'group', title }, { name }, { label: 'Claude' }).composerLabel, `메시지 입력: ${title}`);
});

test('the DM composer responds to its pane width, keeping scope and controls on separate tracks when needed', () => {
  assert.match(css, /container: egd-dm-chat \/ inline-size/);
  assert.match(css, /@container egd-dm-chat \(max-width: 480px\) \{[^{}]*\.egd-codex-input-row[^{}]*\{\s*grid-template-areas: "attachments attachments attachments" "draft draft actions"/);
  assert.match(css, /\.egd-codex-input-row:has\([^{}]+\.egd-chat-send-scope\) \{\s*grid-template-areas: "attachments attachments attachments" "draft draft actions"/);
  assert.match(css, /\.egd-codex-conversation-recipient \{[^}]*min-width: 0;[^}]*text-overflow: ellipsis/);
});


test('DM login has exactly one recovery control in either the empty prompt or the active auth card', () => {
  const card = between('      const authCard = authCardNeeded', "\n      const query = (codex.threadQuery");
  const render = compileFunction(card+'\nreturn authCard;', ['el','authCardNeeded','authUsesDeviceCode','authLaunchUrl','isHudConversationView','activeThread','codexBridge']);
  let refreshed = 0;
  const active = render(el, true, false, null, true, { type: 'dm' }, { refreshAuthStatus: () => refreshed++ });
  const refresh = descendants(active).filter(node => node.props.data?.testid === 'chat-auth-refresh');
  assert.equal(refresh.length, 1);
  refresh[0].props.onclick();
  assert.equal(refreshed, 1);
  const empty = between("        if (!hasConversation && activeThread.type === 'dm')", '        } else if (!hasConversation) {');
  assert.match(empty, /needsLogin && !authCard \? el/);
});
