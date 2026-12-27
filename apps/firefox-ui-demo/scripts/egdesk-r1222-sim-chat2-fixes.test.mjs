import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function section(from, to) {
  const i = source.indexOf(from), j = source.indexOf(to, i + from.length);
  assert.ok(i >= 0 && j > i, from);
  return source.slice(i, j);
}
const AUTH = { isLoggedIn: true, authMode: 'chatgpt', accountId: 'verified-account', accountEmail: 'verified-login' };
const FILE = { id: 'file-1', kind: 'file', title: '견적서' };
const BROWSER = { id: 'browser-1', kind: 'browser', title: '견적 페이지', selectedByUser: true, browserToolPermission: 'observe' };
const PROJECT = { boardId: 'board-1', projectId: 'project-1', rootId: 'root-1' };
const ATTACH = '고른 자료를 첨부하지 못해 보내지 않았습니다. 자료를 다시 붙여 주세요.';
const PICK_PROJECT = '이번 요청의 프로젝트 연결을 다시 선택하고 전체 위치를 확인하세요.';

// The real menu, resend, send, busy rule and run projection of one room. Only the HTTP answer, the capture reader and the room's resume are stand-ins.
function desk({ capture = inputs => inputs.map(input => ({ id: input.id, snapshotId: `snap-${input.id}` })), live = [], resume = async () => true } = {}) {
  const protocol = ChatState.createChatProtocolState();
  const thread = { id: 'dm', type: 'dm', title: '방', engineId: 'codex', profileEnabled: false, messages: [], unreadCount: 0, conversationId: 'c1',
    bindingState: 'verified', bindingAccountKey: ChatState.codexAccountKey(AUTH), inputSources: [], briefingInputs: [] };
  const codex = { threads: [thread, { ...thread, id: 'other', conversationId: 'c2', messages: [] }], activeThreadId: 'dm', authStatus: AUTH, codexAccountKey: ChatState.codexAccountKey(AUTH), connected: true,
    threadDrafts: {}, threadDraftRevisions: {}, draft: '', liveRevision: 0, chatProtocol: protocol, messageThreadMap: {}, activityRoomGeneration: 0, chatCapabilities: ['send', 'stream'],
    engines: [{ id: 'codex', status: 'ready', profiles: [{ id: 'codex-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'chatgpt', account: AUTH.accountEmail } }] }],
    profileEngines: new Map(), isSending: false };
  const state = { codex, contextSuggest: { byThread: {} } }, posts = [], stand = { resume };
  let runs = 0;
  const sandbox = { Date, Math, console, structuredClone, state, protocol, ChatState, ChatHistoryView, BoardThread, SELF_MEMBER: '나', cloneJson: value => JSON.parse(JSON.stringify(value)),
    findThreadIndexById: id => codex.threads.findIndex(item => item.id === id), memoReadWatches: new Map(), observeMemoReadWatch() {}, markUserMessagesReadBy() {}, attachMemoRepliesFromRun() {},
    memoAskSendReservations: new Map(), clearMemoManualSendNotice: () => false, showMemoManualSendNotice() {}, watchMemoRead: () => ({ current: () => true, release() {} }), scheduleDeskSessionSave() {}, boardNotice() {},
    epochScope: { begin: (engine, profile) => ({ engine, profile, signal: null }), valid: () => true, finish() {} }, rootSseReady: () => ({ sourceReady: true, browserTransportId: 'transport' }),
    requireClaudeContext() {}, antigravityLiveDraft: () => false, omitAntigravityLiveContext() {}, expireContextSuggestions() {}, captureThreadInputs: async (_, inputs) => capture(inputs), browserToolSelectedSources: () => live,
    ensureNativeReadyForSend: (...args) => stand.resume(...args), postScreenSnapshot: null, boardEarlyEvents: null, acceptBoardSend() {}, chatRequestProjectDisplays: new Map(),
    chatRoomProjectSendBlock: () => null, chatRoomProjectState: () => null, normalizeChatRoomProjectDefault: value => value, snapshotChatRoomProjectExpectation: () => null,
    CHAT_REQUEST_PROJECT_INVALID: '실행 프로젝트', CHAT_REQUEST_PROJECT_RESELECT: PICK_PROJECT, CHAT_ROOM_PROJECT_UNAVAILABLE: '기본 프로젝트', InputContext: { assertInputContextScope() {}, addInputSources: (a, b) => [...(a || []), ...(b || [])] },
    createAcceptedReceiptWatch: () => ({ current: () => false, dispose() {}, stop() {}, release() {} }), codexThreadRuntimeConfig: item => ({ threadId: item.id }), rememberAcceptedInputReceipt() {},
    document: { getElementById: () => null }, boardComposerInputState: () => null, chatSendEngineId: () => 'codex',
    fetchJson: async (path, options) => {
      const body = JSON.parse(options.body); posts.push(body);
      return { accepted: true, requestId: body.requestId, clientThreadId: body.clientThreadId, conversationId: 'c1', runId: `run-${++runs}`, status: 'running', engineId: 'codex' };
    },
    emit: () => { codex.isSending = bridge.busy(); },
  };
  state.codexBridge = { prepareRoomProjectSend: async () => ({ ok: true }) };
  const bridge = vm.runInNewContext([section('  function getCodexThreadById(', '  function withCodexThread('), section('  function codexRuns(', '  // Chat status view model'),
    section('  function createCodexMessage(', '  function installCodexBridge('), section('    function sendContext() {', '    const protocol = state.codex.chatProtocol;'),
    section('    const updateThreadById = (threadId, updater) => {', '    const resetThreadConversations ='), section('    function threadBusy(', '    async function requireClaudeContext('),
    section('  function detachedChatSend(', '  function toggleHUD('),
    '({ busy: () => threadBusy(getActiveCodexThread(state.codex)), subscribe() { return () => {}; }, closeMessageMenu() {},', section(`      ${source.includes('      async resendMessage({') ? 'async ' : ''}resendMessage({`, '      ...codexMessageSender(sendContext()),'),
    '...codexMessageSender(sendContext()) })'].join('\n'), sandbox, { filename: 'surface' });
  const d = { state, codex, posts, bridge, room: () => codex.threads[0], resumeWith: fn => { stand.resume = fn; },
    async send(text, extra = {}) {
      Object.assign(codex.threads[0], extra); codex.threadDrafts.dm = text; codex.draft = text;
      const result = await bridge.sendMessage(); assert.equal(result.accepted, true, codex.threads[0].sendError);
      return d.room().messages.find(message => message.requestId === result.requestId);
    },
    fail(message) { Object.values(protocol.runs).find(run => run.runId === message.runId).status = 'failed'; sandbox.emit(); return d.room().messages.find(row => row.id === message.id); },
    menu(message) {
      const input = { value: codex.threadDrafts.dm || '', dispatchEvent() { codex.threadDrafts.dm = this.value; }, focus() { this.focused = true; }, setSelectionRange() {} };
      const pending = [];
      const node = vm.runInNewContext([section('  function codexRuns(', '  // Chat status view model'), section('  function restoreCodexMessageToComposer(', '  function codexResultChipKind('),
        section('      const renderMessageMenu = (thread, message) =>', '      const messageMenuAvailable ='), 'renderMessageMenu(thread, message)'].join('\n'), {
        ChatState, ChatHistoryView, state, codex, thread: d.room(), message, body: { querySelector: () => input }, Event, renderMoveMenuItems: () => [], renderForkMenuItems: () => [],
        codexBridge: { closeMessageMenu() {}, resendMessage: options => { const p = bridge.resendMessage(options); pending.push(p); return p; } }, el: (tag, props, ...children) => ({ tag, props, children }) });
      const item = node.children.find(child => child?.children?.includes(ChatHistoryView.RESEND_LABEL));
      const note = node.children[node.children.indexOf(item) + 1];
      return { item, input, note: note?.props?.role === 'note' ? note.children[0] : null,
        async press() { item.props.onclick({ stopPropagation() {}, currentTarget: { disabled: !!item.props.disabled } }); await Promise.all(pending); } };
    } };
  return d;
}

test('a failed request that had an attachment or its own project goes back to the composer with the reason, never out without them', async () => {
  for (const [extra, options, notice] of [
    [{ inputSources: [FILE] }, {}, ATTACH],
    [{ requestProjectTarget: PROJECT }, {}, PICK_PROJECT],
    [{ inputSources: [FILE], requestProjectTarget: PROJECT }, {}, `${ATTACH} ${PICK_PROJECT}`],
    [{ inputSources: [BROWSER] }, { capture: () => [], live: [BROWSER] }, ATTACH],
  ]) {
    const d = desk(options);
    const prompt = d.fail(await d.send('첨부한 견적서를 정리해 줘', extra));
    Object.assign(d.room(), { inputSources: [], requestProjectTarget: null });
    d.codex.threadDrafts.dm = '쓰던 초안';
    const menu = d.menu(prompt);
    await menu.press();
    assert.equal(d.posts.length, 1, 'nothing is sent without what the request had');
    assert.equal(d.codex.threadDrafts.dm, '쓰던 초안\n\n첨부한 견적서를 정리해 줘');
    assert.equal(menu.input.focused, true);
    assert.equal(d.room().sendError, notice);
    assert.equal(menu.item.props.title, ChatHistoryView.RESEND_HINT);
    assert.deepEqual(ChatState.chatOperationalNotice(notice), { text: notice, detail: null }, 'the notice shows its own words');
  }
});

test("'다시 보내기' under refused words: what went beside them and is not back in the composer is said, and nothing is sent from there", async () => {
  const picture = { pictureId: 'pic-1', name: '현장.png', mediaType: 'image/png', width: 6, height: 4, byteSize: 90 };
  for (const [had, held, pictures, notice] of [
    [[FILE], [], [picture], ATTACH],
    [[FILE], [], [], ATTACH],
    [[FILE], [FILE], [picture], null],
    [[], [], [picture], null],
  ]) {
    const d = desk(), row = { id: 'refused', role: 'user', status: 'failed', content: '사진과 일정 봐 줘', inputReferences: had, pictures };
    Object.assign(d.room(), { messages: [row], inputSources: held });
    d.codex.isSending = !had.length; // words with only a picture come back while another answer is being written
    const back = [], press = vm.runInNewContext(`${section('              const resend = buildCodexResendButton(message', '              if (resend) messageStack')}\nresend`, {
      ChatState, codex: d.codex, codexBridge: d.bridge, thread: d.room(), message: row, body: 'body',
      restoreCodexMessageToComposer: (...args) => back.push(args), buildCodexResendButton: (message, onPress, direct) => () => onPress(message, direct) });
    press();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([back, d.posts.length], [[['body', row]], 0], 'back in the composer, and only there');
    assert.equal(d.room().sendError ?? null, notice, JSON.stringify([had, held, pictures.length]));
  }
});

test('an attachment the composer still holds is not asked for again, and a stored row that does not say what it had is not sent blind', async () => {
  const kept = desk();
  const prompt = kept.fail(await kept.send('이 화면을 봐 줘', { inputSources: [FILE] }));
  Object.assign(kept.room(), { inputSources: [FILE] });
  await kept.menu(prompt).press();
  assert.equal(kept.posts.length, 1);
  assert.equal(kept.codex.threadDrafts.dm, '이 화면을 봐 줘');
  assert.equal(kept.room().sendError, null);

  const stored = desk();
  const { inputReferences, ...row } = stored.fail(await stored.send('어제 요청'));
  stored.room().messages[0] = row;
  await stored.menu(row).press();
  assert.equal(stored.posts.length, 1);
  assert.equal(stored.codex.threadDrafts.dm, '어제 요청');
});

test('a words-only request still goes at once, once however often it is pressed, and leaves the draft alone', async () => {
  const d = desk();
  const prompt = d.fail(await d.send('납기 확인해 줘'));
  d.codex.threadDrafts.dm = '쓰던 초안'; d.room().inputSources = [FILE];
  d.resumeWith(() => new Promise(resolve => setTimeout(resolve, 5, true)));
  const press = () => d.bridge.resendMessage({ retryThreadId: 'dm', retryMessageId: prompt.id });
  await Promise.all([d.menu(prompt).press(), press(), press()]);
  assert.deepEqual(d.posts.map(post => post.message), ['납기 확인해 줘', '납기 확인해 줘']);
  assert.equal(d.posts[1].contextSnapshotIds?.length || 0, 0);
  assert.equal(d.codex.threadDrafts.dm, '쓰던 초안');
  assert.equal(d.room().inputSources[0].id, 'file-1');
  assert.equal(d.room().sendError, null, 'the extra presses do not report a failure over a request on its way');
});

test('a room that cannot send disables the resend with its reason, and a late refusal is said in the room', async () => {
  for (const [lose, reason] of [
    [d => { d.codex.connected = false; }, 'Codex 연결을 확인해 주세요'],
    [d => { d.codex.authStatus = { isLoggedIn: false }; }, 'Codex 연결 후 전송할 수 있습니다'],
    [d => { d.room().bindingAccountKey = 'codex:chatgpt:another-account'; }, '보관된 연결을 현재 계정에 자동 연결하지 않습니다'],
  ]) {
    const d = desk();
    const prompt = d.fail(await d.send('납기 확인해 줘'));
    const open = d.menu(prompt);
    assert.equal(open.item.props.disabled, null);
    assert.equal(open.note, null);
    lose(d);
    await open.press();
    assert.equal(d.posts.length, 1);
    assert.equal(d.room().sendError, reason, 'lost while the menu was open');
    const late = d.menu(prompt);
    assert.equal(late.item.props.disabled, 'true');
    assert.equal(late.note, reason);
    assert.equal(late.item.props.title, reason);
  }
  const d = desk();
  const prompt = d.fail(await d.send('납기 확인해 줘'));
  d.resumeWith(async () => false);
  await d.menu(prompt).press();
  assert.equal(d.posts.length, 1);
  assert.equal(d.room().sendError, '아직 보낼 수 없습니다.');
  d.resumeWith(async () => { d.codex.connected = false; return true; });
  await d.menu(prompt).press();
  assert.equal(d.room().sendError, 'Codex 연결을 확인해 주세요');
  d.codex.connected = true; d.resumeWith(async () => true);
  await d.menu(prompt).press();
  assert.equal(d.posts.length, 2);
  assert.equal(d.room().sendError, null);
});

function composer(d, body, { value = '다음 질문', active = d.room() } = {}) {
  const handlers = {}, blockedSend = { textContent: '' }, sendButton = {};
  const input = { value, isConnected: true, addEventListener(type, fn) { handlers[type] = fn; } };
  vm.runInNewContext([section('  function codexRuns(', '  // Chat status view model'), 'const run = codexCurrentRun(activeThread); function resizeComposer() {',
    section('              const readiness = ChatState.chatThreadReadiness(activeThread, codex);', '            };\n            choice.attach'), '} resizeComposer();',
    section("            input.addEventListener('input', ev => {\n              if (typeof body", "            input.addEventListener('keyup', (ev) => {")].join('\n'), {
    state: d.state, codex: d.codex, ChatState, activeThread: active, input, body, blockedSend, sendButton, chatRoomProjectSendBlock: () => null, CHAT_REQUEST_PROJECT_INVALID: '', compositionInProgress: false,
    boardDestination: null, boardPreview: null, choice: { sync() {} }, composerViewport: { cancel() {} }, codexBridge: { setDraft() {} }, submitComposer: () => assert.fail('unexpected send') });
  return { notice: () => blockedSend.textContent, sendButton, enter: () => handlers.keydown({ key: 'Enter', preventDefault() {} }), edit() { input.value += '요'; handlers.input({}); } };
}

test('the notice of an Enter pressed before the last request was accepted stays until the room can send, an edit, or another room', async () => {
  const start = async () => {
    const d = desk(), body = {}, gate = Promise.withResolvers();
    await d.send('지난 질문').then(message => { Object.values(d.codex.chatProtocol.runs).find(run => run.runId === message.runId).status = 'completed'; });
    d.resumeWith(() => gate.promise);
    d.codex.threadDrafts.dm = '첫 질문';
    const sending = d.bridge.sendMessage();
    // The room is marked busy as the real preparation does.
    d.room().preparingInput = true; d.codex.isSending = d.bridge.busy();
    const first = composer(d, body); first.enter();
    return { d, body, gate, sending, first };
  };
  const { d, body, gate, sending, first } = await start();
  assert.equal(first.notice(), '첨부를 준비하는 중입니다.');
  assert.equal(composer(d, body).notice(), '첨부를 준비하는 중입니다.', 'a redraw keeps it');
  d.room().preparingInput = false; gate.resolve(true); await sending;
  assert.equal(composer(d, body).notice(), '답이 끝난 뒤 보낼 수 있습니다.', 'accepted: still blocked, still said');
  assert.equal(composer(d, body).notice(), '답이 끝난 뒤 보낼 수 있습니다.');
  Object.values(d.codex.chatProtocol.runs).at(-1).status = 'completed'; d.codex.isSending = d.bridge.busy();
  const free = composer(d, body);
  assert.equal(free.notice(), ''); assert.equal(free.sendButton.disabled, false);

  const edited = await start();
  const again = composer(edited.d, edited.body); again.edit();
  assert.equal(again.notice(), ''); assert.equal(composer(edited.d, edited.body).notice(), '');
  const moved = await start();
  assert.equal(composer(moved.d, moved.body, { active: moved.d.codex.threads[1] }).notice(), '');
  for (const item of [edited, moved]) { item.d.room().preparingInput = false; item.gate.resolve(true); await item.sending; }
});

test('a request being submitted keeps the notice over the redraw, and so does a room that lost its connection', () => {
  const d = desk(), body = {};
  ChatState.registerChatRequest(d.codex.chatProtocol, { requestId: 'q', clientThreadId: 'dm', localThreadId: 'dm', conversationId: 'c1' }, AUTH, 'codex');
  d.codex.isSending = d.bridge.busy();
  composer(d, body).enter();
  assert.equal(composer(d, body).notice(), '요청을 보내는 중입니다.');
  const lost = desk(), other = {}; lost.codex.connected = false;
  composer(lost, other).enter();
  assert.equal(composer(lost, other).notice(), 'Codex 연결을 확인해 주세요');
  lost.codex.connected = true;
  assert.equal(composer(lost, other).notice(), '');
});

function marks(run, messages, workingRun = null) {
  const labels = [];
  vm.runInNewContext([section('  function codexRunLabel(', '  function codexActivityButtonLabel('),
    section('            const displayKey = item => ChatState.displayRunKey(', '            // AGENT-05: every busy run of this room'),
    'for (const message of thread.messages) { const bubble = { appendChild: label => labels.push(`${message.content}: ${label}`) };',
    section('              const pastRun = message.role', "              if (message.status === 'streaming' && message.role === 'assistant'"), '}'].join('\n'), {
    ChatState, thread: { type: 'dm', messages }, roomRuns: [run], workingRun, labels, el: (_, props, label) => label });
  return labels;
}
const ask = (content, requestId, extra) => ({ role: 'user', content, runId: 'one', conversationId: 'A', requestId, ...extra });
const say = content => ({ id: content, role: 'assistant', content, runId: 'one', conversationId: 'A' });

test('the outcome mark sits on the one bubble whose request stopped', () => {
  const run = { status: 'interrupted', runId: 'one', conversationId: 'A', requestId: 'q1' }, own = ask('원래 요청', 'q1'), extra = ask('덧붙인 말', 'q2');
  assert.deepEqual(marks(run, [own, extra]), ['원래 요청: 중지됨']);
  assert.deepEqual(marks(run, [own, say('어느 환경인가요?'), extra]), ['원래 요청: 중지됨']);
  assert.deepEqual(marks(run, [own, say('읽고 있어요.')]), ['원래 요청: 중지됨'], 'an interim word is not an answer to a stopped request');
  assert.deepEqual(marks(run, [{ ...own, requestId: undefined, clientId: 'q1' }, { ...extra, requestId: undefined, clientId: 'q2' }]), ['원래 요청: 중지됨'], 'restored rows');
  assert.deepEqual(marks({ ...run, requestId: null }, [ask('원래 요청'), ask('덧붙인 말')]), ['원래 요청: 중지됨'], 'no request ids: the first message of the run');
  assert.deepEqual(marks(run, [extra]), [], 'a reply alone never takes the mark of the request it joined');
  assert.deepEqual(marks(run, [own], run), [], 'the current run is said by the footer');
  assert.deepEqual(marks({ ...run, status: 'failed' }, [own, extra]), ['원래 요청: 실행 실패']);
  for (const status of ['completed', 'running', 'stopping', 'cancelled']) assert.deepEqual(marks({ ...run, status }, [own]), []);
});
