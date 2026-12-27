import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function section(from, to) {
  const i = source.indexOf(from), j = source.indexOf(to, i + from.length);
  assert.ok(i >= 0 && j > i, from);
  return source.slice(i, j);
}
const AUTH = { isLoggedIn: true, authMode: 'chatgpt', accountId: 'verified-account', accountEmail: 'verified-login' };
const FILE = { id: 'file-1', kind: 'file', title: '견적서' };
const PICKED = { id: 'file-2', kind: 'file', title: '방금 고른 자료' };
const PROJECT = { boardId: 'board-1', projectId: 'project-1', rootId: 'root-1' };
const ATTACH = '고른 자료를 첨부하지 못해 보내지 않았습니다. 자료를 다시 붙여 주세요.';
const PICK_PROJECT = '이번 요청의 프로젝트 연결을 다시 선택하고 전체 위치를 확인하세요.';

// The real retry, resend, send, busy rule and run projection of one room. Only the HTTP answer, the capture reader and the room's resume are stand-ins.
function desk({ capture = inputs => inputs.map(input => ({ id: input.id, snapshotId: `snap-${input.id}` })), live = [], resume = async () => true } = {}) {
  const protocol = ChatState.createChatProtocolState();
  const thread = { id: 'dm', type: 'dm', title: '방', engineId: 'codex', profileEnabled: false, messages: [], unreadCount: 0, conversationId: 'c1',
    bindingState: 'verified', bindingAccountKey: ChatState.codexAccountKey(AUTH), inputSources: [], briefingInputs: [] };
  const codex = { threads: [thread, { ...thread, id: 'other', conversationId: 'c2', messages: [] }], activeThreadId: 'dm', authStatus: AUTH, codexAccountKey: ChatState.codexAccountKey(AUTH), connected: true,
    threadDrafts: {}, threadDraftRevisions: {}, draft: '', liveRevision: 0, chatProtocol: protocol, messageThreadMap: {}, activityRoomGeneration: 0, chatCapabilities: ['send', 'stream'],
    engines: [{ id: 'codex', status: 'ready', profiles: [{ id: 'codex-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'chatgpt', account: AUTH.accountEmail } }] }],
    profileEngines: new Map(), isSending: false };
  const state = { codex, contextSuggest: { byThread: {} } }, posts = [], notices = [], stand = { resume };
  let runs = 0, draws = 0;
  const sandbox = { Date, Math, console, structuredClone, state, protocol, ChatState, BoardThread, SELF_MEMBER: '나', cloneJson: value => JSON.parse(JSON.stringify(value)),
    findThreadIndexById: id => codex.threads.findIndex(item => item.id === id), memoReadWatches: new Map(), observeMemoReadWatch() {}, markUserMessagesReadBy() {}, attachMemoRepliesFromRun() {},
    memoAskSendReservations: new Map(), clearMemoManualSendNotice: () => false, showMemoManualSendNotice() {}, watchMemoRead: () => ({ current: () => true, release() {} }), scheduleDeskSessionSave() {}, boardNotice: text => notices.push(text),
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
    emit: () => { draws++; codex.isSending = bridge.busy(); },
  };
  state.codexBridge = { prepareRoomProjectSend: async () => ({ ok: true }) };
  const bridge = vm.runInNewContext([section('  function getCodexThreadById(', '  function withCodexThread('), section('  function codexRuns(', '  // Chat status view model'),
    section('  function createCodexMessage(', '  function installCodexBridge('), section('    function sendContext() {', '    const protocol = state.codex.chatProtocol;'),
    section('    const updateThreadById = (threadId, updater) => {', '    const resetThreadConversations ='), section('    function threadBusy(', '    async function requireClaudeContext('),
    section('  function detachedChatSend(', '  function toggleHUD('),
    '({ busy: () => threadBusy(getActiveCodexThread(state.codex)), subscribe() { return () => {}; }, closeMessageMenu() {},', section('      setDraft(draft,', '      captureManualSendOwner('), section(`      ${source.includes('      async resendMessage({') ? 'async ' : ''}resendMessage({`, '      ...codexMessageSender(sendContext()),'),
    '...codexMessageSender(sendContext()) })'].join('\n'), sandbox, { filename: 'surface' });
  const d = { codex, posts, notices, draws: () => draws, bridge, room: () => codex.threads[0], resumeWith: fn => { stand.resume = fn; },
    async send(text, extra = {}) {
      Object.assign(codex.threads[0], extra); codex.threadDrafts.dm = text; codex.draft = text;
      const result = await bridge.sendMessage(); assert.equal(result.accepted, true, codex.threads[0].sendError);
      return d.room().messages.find(message => message.requestId === result.requestId);
    },
    fail(message) { Object.values(protocol.runs).find(run => run.runId === message.runId).status = 'failed'; sandbox.emit(); return d.room().messages.find(row => row.id === message.id); },
    retry(message) { return bridge.retryRun('dm', message.runId); },
  };
  return d;
}

test('\'다시 시도\' on a request that had an attachment or its own project puts the words back with the reason, never out without them', async () => {
  for (const [extra, notice] of [
    [{ inputSources: [FILE] }, ATTACH],
    [{ requestProjectTarget: PROJECT }, PICK_PROJECT],
    [{ inputSources: [FILE], requestProjectTarget: PROJECT }, `${ATTACH} ${PICK_PROJECT}`],
  ]) {
    const d = desk();
    const prompt = d.fail(await d.send('첨부한 견적서를 정리해 줘', extra));
    Object.assign(d.room(), { inputSources: [PICKED], requestProjectTarget: null });
    const draws = d.draws();
    await d.retry(prompt);
    assert.equal(d.posts.length, 1, 'nothing is sent without what the request had');
    assert.equal(d.codex.threadDrafts.dm, '첨부한 견적서를 정리해 줘');
    assert.equal(d.room().sendError, notice);
    assert.deepEqual(d.room().inputSources.map(input => input.id), ['file-2'], 'what was picked since stays');
    assert.ok(d.draws() > draws, 'the composer is drawn with the words');
  }
});

test('\'다시 시도\' asks for nothing the composer still holds, and does not send a stored row that does not say what it had', async () => {
  const kept = desk();
  const prompt = kept.fail(await kept.send('이 화면을 봐 줘', { inputSources: [FILE] }));
  kept.room().inputSources = [FILE];
  const draws = kept.draws();
  await kept.retry(prompt);
  assert.equal(kept.posts.length, 1);
  assert.equal(kept.codex.threadDrafts.dm, '이 화면을 봐 줘');
  assert.equal(kept.room().sendError, null);
  assert.ok(kept.draws() > draws);

  const stored = desk();
  const { inputReferences, requestId, ...row } = stored.fail(await stored.send('어제 요청'));
  stored.room().messages[0] = { ...row, localHistory: true };
  const before = stored.draws();
  await stored.retry(row);
  assert.ok(stored.draws() > before);
  assert.equal(stored.posts.length, 1);
  assert.equal(stored.codex.threadDrafts.dm, '어제 요청');
});

test('attaching the same thing again is enough: \'다시 시도\' then sends the request with it, once', async () => {
  const captured = inputs => inputs.map(input => ({ id: input.id, snapshotId: `snap-${input.id}`, localSource: input }));
  const quote = id => ({ id, kind: 'file', label: '견적서.pdf', sourceRef: { path: '/자료/견적서.pdf' } });
  const d = desk({ capture: captured });
  const prompt = d.fail(await d.send('첨부한 견적서를 정리해 줘', { inputSources: [quote('input-1')] }));
  await d.retry(prompt);
  assert.equal(d.room().sendError, ATTACH);
  d.room().inputSources = [quote('input-2')];
  await d.retry(prompt);
  assert.equal(d.posts.length, 2, 'it goes out');
  assert.deepEqual([...d.posts[1].contextSnapshotIds], ['snap-input-2']);
  assert.equal(d.room().sendError, null);

  const other = desk({ capture: captured });
  const asked = other.fail(await other.send('첨부한 견적서를 정리해 줘', { inputSources: [quote('input-1')] }));
  await other.retry(asked);
  other.room().inputSources = [quote('input-2'), PICKED];
  await other.retry(asked);
  assert.equal(other.posts.length, 1, 'what was picked besides never rides along');
  assert.equal(other.room().sendError, null, 'and nothing is asked for that is already there');
});

test('\'다시 시도\' leaves what was picked for the next request out of the old one', async () => {
  for (const picked of [{ inputSources: [PICKED] }, { requestProjectTarget: PROJECT }, { briefingInputs: [PICKED] }]) {
    const d = desk();
    const prompt = d.fail(await d.send('납기 확인해 줘'));
    Object.assign(d.room(), picked);
    await Promise.all([d.retry(prompt), d.retry(prompt)]);
    assert.deepEqual(d.posts.map(post => post.message), ['납기 확인해 줘', '납기 확인해 줘'], 'once, however often it is pressed');
    assert.deepEqual([d.posts[1].contextSnapshotIds?.length || 0, d.posts[1].projectTarget ?? null], [0, null]);
    for (const [field, value] of Object.entries(picked)) assert.deepEqual(d.room()[field], value, `${field} stays for the next request`);
    assert.equal(d.codex.threadDrafts.dm, '');
  }
});

test('\'다시 시도\' sends plain words at once, and still stops for a draft', async () => {
  const d = desk();
  const prompt = d.fail(await d.send('납기 확인해 줘'));
  d.codex.threadDrafts.dm = '쓰던 초안';
  assert.equal(d.retry(prompt), null);
  assert.equal(d.posts.length, 1);
  assert.match(d.notices.at(-1), /입력 중인 내용이 있어/);
  d.codex.threadDrafts.dm = '';
  await Promise.all([d.retry(prompt), d.retry(prompt)]);
  assert.deepEqual(d.posts.map(post => post.message), ['납기 확인해 줘', '납기 확인해 줘']);
  assert.equal(d.room().sendError ?? null, null);
});

test('\'다시 시도\' in a room that cannot send says why', async () => {
  const d = desk();
  const prompt = d.fail(await d.send('납기 확인해 줘'));
  d.codex.connected = false;
  await d.retry(prompt);
  assert.equal(d.posts.length, 1);
  assert.equal(d.room().sendError, 'Codex 연결을 확인해 주세요');
});

test('\'다시 시도\' that cannot go out leaves its reason, and a second press never calls the words it put back a draft', async () => {
  for (const [block, reason] of [
    [d => { d.codex.authStatus = { isLoggedIn: false }; }, null],
    [d => { d.room().bindingState = 'unverified'; }, null],
    [d => d.resumeWith(async () => false), '아직 보낼 수 없습니다.'],
  ]) {
    const d = desk();
    const prompt = d.fail(await d.send('납기 확인해 줘'));
    block(d);
    for (const press of ['first', 'second']) {
      d.room().sendError = null;
      await d.retry(prompt);
      assert.equal(d.posts.length, 1);
      assert.equal(d.codex.threadDrafts.dm, '납기 확인해 줘');
      assert.ok(d.room().sendError, `the ${press} press says why`);
      if (reason) assert.equal(d.room().sendError, reason);
      assert.deepEqual(d.notices, [], `the ${press} press blames no draft`);
    }
  }
});

test('\'다시 시도\' sends the words it put back once the room can send again, once, and leaves none of them behind', async () => {
  for (const picked of [[], [PICKED]]) {
    const d = desk();
    const prompt = d.fail(await d.send('납기 확인해 줘'));
    d.resumeWith(async () => false);
    await d.retry(prompt);
    assert.equal(d.codex.threadDrafts.dm, '납기 확인해 줘');
    d.resumeWith(() => new Promise(resolve => setTimeout(resolve, 10, true)));
    d.room().inputSources = picked;
    await Promise.all([d.retry(prompt), d.retry(prompt)]);
    assert.deepEqual(d.posts.map(post => post.message), ['납기 확인해 줘', '납기 확인해 줘']);
    assert.equal(d.codex.threadDrafts.dm, '');
    assert.equal(d.room().sendError ?? null, null);
    assert.deepEqual([d.notices, d.room().inputSources], [[], picked]);
  }
});

test('an imported request keeps the empty attachment list it was saved with, so \'다시 시도\' sends it; one that does not say stays unsent', async () => {
  const imported = message => {
    const run = ChatState.legacyPublicChatSnapshot({ clientThreadId: 'dm', importId: 'import-1', threadSnapshot: { id: 'dm', conversationId: 'c1', messages: [message] } }).runs[0];
    return ChatState.normalizeLocalHistoryPage({ protocolVersion: 1, thread: { clientThreadId: 'dm', localConversationId: 'lc-1' }, messages: [], runs: [],
      events: run.messages.map((item, index) => ({ event: 'message.completed', seq: index + 1, localRunId: run.localRunId, details: { message: item } })) }, 'dm').messages[0];
  };
  for (const [change, sent] of [[{}, 2], [{ inputReferences: undefined }, 1], [{ inputSourceIds: ['tab-1'] }, 1], [{ requestProjectTarget: PROJECT }, 1]]) {
    const d = desk();
    const prompt = d.fail(await d.send('어제 요청'));
    const row = imported({ ...prompt, ...change });
    assert.equal(row.localHistory, true);
    d.room().messages[0] = row;
    await d.retry(prompt);
    assert.equal(d.posts.length, sent, JSON.stringify(change));
    assert.equal(d.codex.threadDrafts.dm, sent === 2 ? '' : '어제 요청');
  }
});

test('a room imported before the empty list was kept is still recognised as its own', () => {
  const message = { id: 'u1', role: 'user', content: '어제 요청', status: 'complete', requestId: 'q1', runId: 'r1', conversationId: 'c1', inputReferences: [] };
  const threadSnapshot = { id: 'dm', localConversationId: 'lc-old', conversationId: 'c1', messages: [message] };
  const record = { clientThreadId: 'dm', importId: 'firefox-pref:egdesk.deskSession.v1:dm', threadSnapshot };
  const runs = ChatState.legacyPublicChatSnapshot(record).runs;
  for (const old of [false, true]) {
    const stored = structuredClone(runs);
    if (old) for (const run of stored) for (const item of run.messages) delete item.inputReferences;
    const page = { protocolVersion: 1, thread: { clientThreadId: 'dm', localConversationId: 'lc-new', conversationId: 'c1' }, events: [
      { event: 'history.imported', seq: 1, details: { importId: record.importId, runCount: 1, truncated: true, historyComplete: false } },
      { event: 'run.imported', seq: 2, localRunId: stored[0].localRunId, runId: 'r1', details: { run: stored[0] } }] };
    assert.equal(ChatState.reconcileImportedLocalHistoryThread(structuredClone(threadSnapshot), page, record).localConversationId, 'lc-new');
  }
});

test('\'다시 보내기\' under a refused message sends plain words once and leaves one message; what had more, or a room that cannot send, stays as it was', async () => {
  const refuse = (d, message) => {
    delete d.codex.chatProtocol.runs[Object.keys(d.codex.chatProtocol.runs)[0]];
    const { runId, conversationId, ...row } = message;
    d.room().messages[0] = { ...row, status: 'failed' };
    return d.room().messages[0];
  };
  const press = (d, message) => d.bridge.resendMessage({ retryThreadId: 'dm', retryMessageId: message.id });
  const d = desk();
  const refused = refuse(d, await d.send('납기 확인해 줘'));
  d.codex.threadDrafts.dm = '쓰던 초안';
  await Promise.all([press(d, refused), press(d, refused)]);
  assert.deepEqual(d.posts.map(post => post.message), ['납기 확인해 줘', '납기 확인해 줘'], 'once, however often it is pressed');
  assert.deepEqual([...d.room().messages].map(row => [row.role, row.content, row.status === 'failed', row.id === refused.id]), [['user', '납기 확인해 줘', false, false]]);
  assert.equal(d.codex.threadDrafts.dm, '쓰던 초안');

  // The refusal had put the same words in the composer: they went out, so they leave it.
  const same = desk();
  const again = refuse(same, await same.send('설치비는 얼마야?'));
  same.codex.threadDrafts.dm = '설치비는 얼마야?';
  await press(same, again);
  assert.equal(same.posts.length, 2);
  assert.equal(same.codex.threadDrafts.dm, '', 'one more Enter would send it twice');

  const attached = desk();
  await press(attached, refuse(attached, await attached.send('첨부한 견적서를 정리해 줘', { inputSources: [FILE] })));
  assert.equal(attached.posts.length, 1);
  assert.equal(attached.room().sendError, ATTACH);

  const held = desk();
  const waiting = refuse(held, await held.send('납기 확인해 줘'));
  held.codex.connected = false;
  await press(held, waiting);
  assert.equal(held.posts.length, 1);
  assert.equal(held.room().sendError, 'Codex 연결을 확인해 주세요');
  assert.deepEqual([...held.room().messages].map(row => row.id), [waiting.id], 'the words stay where they were');
});
