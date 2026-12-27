// One message for several projects, words to another project while one is being answered, and a stop said in words (flag EGDESK_AGENT_MULTI_SEARCH), end to end:
// the surface's own send, busy rule, stop and routing code against the real chat runtime, chat store, project store and HTTP handler. Only the engine is made up. Every name and sentence is invented.
// The same for the search through what was said and past words put on the next message: what is asked of the bridge, where a press on a result leads, and what goes out.
// Below that, the same as the person sees it: the line over the composer, the question which task to stop, the stop beside each working bubble and the answer that came further up, drawn by the production source in headless Firefox.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs';
import * as AgentChatList from '../overlay/resources/EGDeskAgentChatList.sys.mjs';
import * as AgentProjects from '../overlay/resources/EGDeskAgentProjects.sys.mjs';
import * as AgentProjectRoute from '../overlay/resources/EGDeskAgentProjectRoute.sys.mjs';
import * as AgentTalkStream from '../overlay/resources/EGDeskAgentTalkStream.sys.mjs';
import * as AgentTalkSearch from '../overlay/resources/EGDeskAgentTalkSearch.sys.mjs';
import { ATTACHED_TALK_KEY } from '../helper/codex-chat-runtime.mjs';
import { createChatHttpHandler } from '../helper/codex-bridge-http.mjs';
import { EGDESK_FILE_ENDPOINTS } from '../helper/egdesk-file-http.mjs';
import { multiRig } from '../helper/egdesk-agent-multi.support.mjs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { openListPage } from './egdesk-agent-chat-list.support.mjs';
import { setUpProjects } from './egdesk-agent-projects.support.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const section = (from, to) => {
  const i = source.indexOf(from), j = source.indexOf(to, i + from.length);
  assert.ok(i >= 0 && j > i, `missing in the surface: ${from}`);
  return source.slice(i, j);
};
const line = from => section(from, '\n');
const AUTH = { isLoggedIn: true, authMode: 'chatgpt', accountId: 'made-up-account', accountEmail: 'made-up-login' };
const HANGING = '보관된 연결';
const plain = value => JSON.parse(JSON.stringify(value)); // lists made in the surface's own realm

/** The desk of one person: 지안 with two projects given to it, the talk open on an empty first room. */
async function desk(t, { on = true, withdrawn = false, more = {} } = {}) {
  const rig = await multiRig(t);
  const handler = createChatHttpHandler(rig.chat, async () => {});
  const http = async (pathname, { method = 'GET', body = null } = {}) => {
    const req = Object.assign((async function* () { if (body) yield Buffer.from(body); })(), {
      method, url: pathname, headers: { host: '127.0.0.1:39218', ...(body ? { 'content-type': 'application/json' } : {}) }, socket: { remoteAddress: '127.0.0.1' },
    });
    let status = 0, raw = '';
    const res = { setHeader() {}, writeHead(code) { status = code; }, end(data) { raw = String(data || ''); } };
    await handler(req, res, new URL(`http://127.0.0.1:39218${pathname}`));
    return { status, body: JSON.parse(raw) };
  };
  const files = async (op, body = {}) => {
    const res = await rig.files.dispatch({ method: 'POST', pathname: EGDESK_FILE_ENDPOINTS[op], body, ownerScope: 'owner' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.result;
  };
  const sky = await rig.entrust(rig.jian, 'panel', '하늘테크 제어반'), sea = await rig.entrust(rig.jian, 'wiring', '바다산업 배선');
  if (withdrawn) await rig.withdraw(rig.jian, sky.projectId);

  const protocol = ChatState.createChatProtocolState();
  const first = { id: 'room-first', type: 'dm', title: 'Codex 1', participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: rig.jian, engineId: 'codex', createdAt: 1000, updatedAt: 1000,
    unreadCount: 0, messages: [], inputSources: [], briefingInputs: [] };
  const accountKey = ChatState.codexAccountKey(AUTH);
  const codex = { agentListUi: true, agentProjectsUi: true, agentMultiSearchUi: on, threads: [first], activeThreadId: first.id, hudView: 'conversation', authStatus: AUTH, codexAccountKey: accountKey, connected: true,
    threadDrafts: {}, threadDraftRevisions: {}, draft: '', liveRevision: 0, chatProtocol: protocol, messageThreadMap: {}, activityRoomGeneration: 0, chatCapabilities: ['send', 'stream'],
    engines: [{ id: 'codex', status: 'ready', profiles: [{ id: 'codex-default', status: 'available', active: true, owned: false, auth: { status: 'signedIn', method: 'chatgpt', account: AUTH.accountEmail } }] }],
    profileEngines: new Map() };
  const state = { codex, boards: { projections: {} }, contextSuggest: { byThread: {} } };
  const calls = [], defaults = new Map(), captured = [], notices = [], hooks = { before: null };
  const projects = AgentProjects.createAgentProjects({ prepareFolder: null, service: () => ({
    listProjects: () => files('listProjects'), listAgentProjects: body => files('listAgentProjects', body), entrustProject: body => files('entrustProject', body),
    withdrawProject: body => files('withdrawProject', body), renameProject: body => files('renameProject', body),
  }) });
  await projects.read();

  const sandbox = { Date, Math, console, structuredClone, URL, setTimeout, state, protocol, ChatState, BoardThread, InputContext, AgentChatList, AgentProjects, AgentProjectRoute, AgentTalkStream, AgentTalkSearch, SELF_MEMBER: '나', URLSearchParams, AbortSignal, Proxy,
    cloneJson: value => JSON.parse(JSON.stringify(value)), findThreadIndexById: id => codex.threads.findIndex(item => item.id === id), memoReadWatches: new Map(), observeMemoReadWatch() {},
    markUserMessagesReadBy() {}, attachMemoRepliesFromRun() {}, memoAskSendReservations: new Map(), clearMemoManualSendNotice: () => false, showMemoManualSendNotice() {}, watchMemoRead: () => ({ current: () => true, release() {} }),
    scheduleDeskSessionSave() {}, boardNotice: words => notices.push(words), boardDoneNotice() {}, revokeBrowserToolRunImmediately() {},
    epochScope: { begin: (engine, profile) => ({ engine, profile, signal: null }), valid: () => true, finish() {} }, rootSseReady: () => ({ sourceReady: true, browserTransportId: 'transport' }),
    antigravityLiveDraft: () => false, omitAntigravityLiveContext() {}, expireContextSuggestions() {}, ensureNativeReadyForSend: async () => true, postScreenSnapshot: null, boardEarlyEvents: null, acceptBoardSend() {},
    captureThreadInputs: async (thread, inputs) => { captured.push([thread.id, inputs.map(input => input.id)]); return []; }, browserToolSelectedSources: () => [], browserToolOperateStands: () => false,
    chatRequestProjectDisplays: new Map(), chatRoomProjectState: thread => defaults.get(thread?.id) || null, normalizeChatRoomProjectDefault: value => value, snapshotChatRoomProjectExpectation: () => undefined,
    chatRoomProjectSendBlock: thread => { const entry = defaults.get(thread?.id); return !entry || ['none', 'connected'].includes(entry.value.status) ? null : '이 방의 기본 프로젝트를 확인할 수 없습니다.'; },
    CHAT_REQUEST_PROJECT_INVALID: '실행 프로젝트', CHAT_REQUEST_PROJECT_RESELECT: '프로젝트 다시 선택', CHAT_ROOM_PROJECT_UNAVAILABLE: '기본 프로젝트',
    createAcceptedReceiptWatch: () => ({ current: () => false, dispose() {}, stop() {}, release() {} }), rememberAcceptedInputReceipt() {}, codexThreadAgentProfile: () => ({ id: rig.jian, name: '지안' }),
    codexThreadRuntimeConfig: thread => ({ threadId: thread.id, ...(thread.agentProfileId ? { profileId: thread.agentProfileId } : {}) }), codexAgentProfile: () => ({ id: rig.jian, name: '지안', lifecycle: 'active' }),
    window: { setTimeout }, document: { getElementById: () => null, querySelectorAll: () => [] }, boardComposerInputState: () => null, chatSendEngineId: () => 'codex', agentRoomEmpty: thread => !thread?.messages?.length,
    agentProjects: () => projects, agentHasProjects: id => AgentProjects.entrustedTo(projects.projects(), id), roomEngineName: () => 'Codex', sameAgentStreamThreadIds: () => true, chatCardShowing: () => null,
    createCodexThread: (type, title, subtitle, more = {}) => ({ id: `made-${codex.threads.length}`, type, title, subtitle, participants: more.participants || ['나', 'Codex'], profileEnabled: more.profileEnabled === true,
      agentProfileId: more.agentProfileId || null, engineId: 'codex', createdAt: Date.now(), updatedAt: Date.now(), unreadCount: 0, messages: [], inputSources: [], briefingInputs: [] }),
    setActiveThread: id => { if (!codex.threads.some(thread => thread.id === id)) return false; codex.activeThreadId = id; codex.draft = codex.threadDrafts[id] || ''; return true; },
    fetchJson: async (pathname, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ pathname, body });
      await hooks.before?.(pathname, body);
      const answer = await http(pathname, init);
      if (answer.status < 400) return answer.body;
      throw Object.assign(new Error(answer.body?.error?.message || answer.body?.error || '거절'), { status: answer.status, code: answer.body?.code || answer.body?.error?.code || null, accepted: answer.body?.accepted, conversationId: answer.body?.conversationId });
    },
    readDefault: async id => {
      const found = await rig.files.resolveProjectWorkspace({ ownerScope: 'owner', roomId: id });
      const value = found ? { roomId: id, status: 'connected', source: found.source, project: { projectId: found.projectId } } : { roomId: id, status: 'none', project: null };
      defaults.set(id, { status: 'ready', value });
      return value;
    },
    prepareDefault: async () => ({ ok: true }),
    // The words of one room, read from the store as the window reads them.
    refreshLocalHistoryForThread: async thread => {
      const { status, body } = await http(`/chat/history?clientThreadId=${encodeURIComponent(thread.id)}&afterSeq=0&limit=100`);
      if (status !== 200) return false;
      const page = ChatState.normalizeLocalHistoryPage(body, thread.id);
      codex.threads = codex.threads.map(room => (room.id === thread.id ? ChatState.hydrateLocalChatThread(room, page, { liveFenceRevision: codex.liveRevision }) : room));
      return true;
    },
    emit() {},
    // What a room leaves behind when it is left or deleted, and the chips over a composer as far as their '빼기' goes.
    normalizeHudView: view => view, syncBoardMembers() {}, refreshConversation: async () => null, update() {}, ForgetQueue: () => ({ enqueue: () => true }), rememberMenuInView() {}, resolveFloatingMenuPlacement: () => ({ left: 0, top: 0 }), deskIcon: () => null, agentTalkName: () => '지안',
    el: (tag, attrs = {}) => ({ dataset: { ...attrs.data }, replaceChildren() {}, closest: () => null }), AgentTalkSearchView: { quotedTalkBar: (_, { onRemove }) => { hooks.takeOff = onRemove; return null; } },
    ...more, // names of a later step
  };
  const surface = vm.runInNewContext([
    section('  function getCodexThreadById(', '  function withCodexThread('), section('  function codexRuns(', '  // Chat status view model'), section('  function createCodexMessage(', '  function installCodexBridge('),
    'function agentListOn() { return state.codex.agentListUi === true; }', line('  function agentProjectsOn() {'), line('  function agentMultiSearchOn() {'),
    section('  const agentProjectManual = new Map();', '  function mountAgentProjectRoute('), section('  const agentFirstRooms = new Map();', '  // What is saved of the Chat has no such room in it.'),
    section('  function agentStreamActiveFor(', '  /** Whether a talk stands'), section('  function agentStreamLoadedSet(', '  // Back in the list:'),
    section('    function sendContext() {', '    const protocol = state.codex.chatProtocol;'), section('    const updateThreadById = (threadId, updater) => {', '    const resetThreadConversations ='),
    section('    function threadBusy(', '    async function requireClaudeContext('), 'async function requireClaudeContext() {}', section('  function detachedChatSend(', '  function toggleHUD('),
    section('  function openAgentProjectReask(', '  function closeAgentProjectReask('),
    'const bridge = { subscribe() { return () => {}; }, closeMessageMenu() {}, refreshRoomProjectDefault: async () => null, redrawForRunProjectTalk() {}, readRoomProjectDefault: id => readDefault(id), prepareRoomProjectSend: id => prepareDefault(id), setRequestProjectTarget() {},',
    'createThread(type, options) { const made = createCodexThread(type, "Codex 2", "", options); state.codex.threads = [made, ...state.codex.threads]; setActiveThread(made.id); return made; },',
    'captureManualSendOwner(id) { const room = getCodexThreadById(state.codex, id); return room ? { threadId: id, binding: ChatState.clientThreadBinding(room), roomGeneration: state.codex.activityRoomGeneration || 0, current: () => true, release() {} } : null; },',
    section('      async interrupt(', '      subscribe(listener) {'), section('      setDraft(draft,', '      captureManualSendOwner('), section('      roomComposerState(threadId) {', '      leaveRooms() {'),
    section('      async agentProjectRouteSend(options = {}) {', '      // Flag EGDESK_RUN_PROJECT_BY_TALK: the judgment sits right before the send'),
    section('      setHudView(view) {', '      toggleThreadMenu('), section('      selectThread(threadId, options = {}) {', '      detachBoardThread() {'), section('      detachBoardThread() {', '      renameThread('), section('      deleteThread(threadId) {', '      openFreshRoomAfterAccountHold('),
    section('      async resendMessage({', '      ...codexMessageSender(sendContext()),'), '...codexMessageSender(sendContext()) };',
    '({ bridge, syncProtocolRun, agentProjectManual, agentProjectExcluded, agentProjectChooser, agentStopChooser, agentProjectRouteFor, agentProjectRoomSendBlock, agentProjectNativeSendHeld, agentWordsElsewhere, agentRoomTroubleRows, agentQuotedTalk: () => agentQuotedTalk(), agentQuotesOf, agentQuotesRefused, mountAgentQuotes, agentProjectRouteMounts, clearAgentProjectRouteDraft, openAgentProjectReask, agentStreamLoadedSet })',
  ].join('\n'), sandbox, { filename: 'surface' });
  state.codexBridge = surface.bridge;
  rig.chat.emitEvent = event => {
    if (!ChatState.canAdmitChatEvent(protocol, codex.threads, event)) return;
    const run = ChatState.reduceChatEvent(protocol, event, ['codex']);
    if (run) surface.syncProtocolRun(run);
    // Whose account a conversation belongs to is proved elsewhere (egdesk-surface-state): here every one of them is this account's.
    codex.threads = codex.threads.map(thread => (thread.conversationId && thread.bindingState !== 'verified' ? { ...thread, bindingState: 'verified', bindingAccountKey: accountKey } : thread));
  };
  const { bridge } = surface, room = id => codex.threads.find(thread => thread.id === id);
  const d = { rig, codex, protocol, calls, captured, notices, hooks, sandbox, surface, bridge, sky: sky.projectId, sea: sea.projectId, projects, room,
    of: projectId => codex.threads.find(thread => thread.project?.projectId === projectId), active: () => room(codex.activeThreadId), draft: (id = codex.activeThreadId) => codex.threadDrafts[id] || '',
    write(words, more = {}) { bridge.setDraft(words, codex.activeThreadId); if (Object.keys(more).length) codex.threads = codex.threads.map(thread => (thread.id === codex.activeThreadId ? { ...thread, ...more } : thread)); },
    press() { return bridge.sendMessage({ manualOwner: bridge.captureManualSendOwner(codex.activeThreadId) }); },
    async say(words, more) { d.write(words, more); return d.press(); },
    /** Whether the composer of the open talk would let these words go. */
    goes(words) { const { isSending } = bridge.roomComposerState(codex.activeThreadId); return !isSending || surface.agentWordsElsewhere(d.active(), words)?.free === true; },
    sends: () => calls.filter(call => call.pathname === '/chat/send').map(call => call.body), stops: () => calls.filter(call => call.pathname === '/chat/interrupt').map(call => call.body),
    busy: projectId => bridge.roomComposerState(d.of(projectId)?.id).isSending, runOf: projectId => ChatState.runsForThread(protocol, d.of(projectId)).at(-1),
    async finish(projectId, words, status) { const run = d.runOf(projectId); await rig.finish({ conversationId: run.conversationId, runId: run.runId }, words, status); },
    said: projectId => plain(d.of(projectId).messages.map(message => [message.role, message.content])), troubles: () => plain(surface.agentRoomTroubleRows(rig.jian, codex.activeThreadId)),
    /** Puts a past message on the next one written in the open talk, as a press on '이번 말에 붙이기' does. */
    quote(clientThreadId, localMessageId, id = codex.activeThreadId) { return surface.agentQuotedTalk().add(id, { clientThreadId, localMessageId, role: 'user', snippet: '지난 말' }); },
    quotes: (id = codex.activeThreadId) => plain(surface.agentQuotesOf(id)).map(row => row.localMessageId),
    /** A press on the chip's own '빼기'. */
    unquote(localMessageId, id = codex.activeThreadId) { surface.mountAgentQuotes(room(id)); hooks.takeOff(surface.agentQuotesOf(id).find(row => row.localMessageId === localMessageId).key); },
    /** The bridge refuses what goes out (to the room `only`), after `meanwhile` happened in this window. */
    refuse(meanwhile = null, only = null) { hooks.before = (pathname, body) => { if (pathname !== '/chat/send' || only && body.clientThreadId !== only()) return; meanwhile?.(); throw Object.assign(new Error('잠시 뒤 다시 해 주세요.'), { status: 409, code: 'BUSY', accepted: false }); }; },
    failedIn: projectId => d.of(projectId).messages.findLast(message => message.status === 'failed'),
    again: projectId => bridge.resendMessage({ retryThreadId: d.of(projectId).id, retryMessageId: d.failedIn(projectId).id }) };
  return d;
}

test('one message for two projects goes to the room of each at once, under one batch, and neither waits for the other', async t => {
  const d = await desk(t), words = '하늘테크랑 바다산업 납기 정리해 줘';
  const picture = { id: 'pic-1', kind: 'file', label: '납기표.csv', sourceRef: { path: '/납기표.csv' } };
  d.write(words, { inputSources: [picture] });
  const sent = await d.press();
  assert.equal(sent.accepted, true, d.active().sendError);
  const [one, two] = d.sends();
  assert.deepEqual([one.message, two.message], [words, words]);
  assert.match(one.multiBatchId, /^[A-Za-z0-9._:-]{1,128}$/);
  assert.equal(one.multiBatchId, two.multiBatchId);
  assert.notEqual(one.requestId, two.requestId);
  assert.deepEqual(new Set([one.clientThreadId, two.clientThreadId]), new Set([d.of(d.sky).id, d.of(d.sea).id]));
  assert.deepEqual([d.busy(d.sky), d.busy(d.sea)], [true, true]);
  assert.deepEqual(d.captured.map(([room, ids]) => [room, ids]).toSorted(), [[d.of(d.sky).id, ['pic-1']], [d.of(d.sea).id, ['pic-1']]].toSorted(), 'what is attached goes to both');
  assert.deepEqual([d.codex.activeThreadId, d.draft(), d.active().inputSources.length, d.active().sendError ?? null], ['room-first', '', 0, null], 'the person stays where they were, with an empty composer');
  // Each answer comes in its own time, in its own folder.
  await d.finish(d.sea, '바다산업 배선은 1월 15일이에요.');
  assert.deepEqual([d.busy(d.sky), d.busy(d.sea)], [true, false]);
  await d.finish(d.sky, '하늘테크 제어반은 1월 20일이에요.');
  assert.deepEqual(d.said(d.sky), [['user', words], ['assistant', '하늘테크 제어반은 1월 20일이에요.']]);
  assert.deepEqual(d.said(d.sea), [['user', words], ['assistant', '바다산업 배선은 1월 15일이에요.']]);
  const folders = d.rig.calls.filter(call => call.method === 'thread/start').map(call => call.params.cwd);
  assert.equal(new Set(folders).size, 2, 'two rooms, two folders');
});

// Flag EGDESK_AGENT_REMINDERS (step 5): once a message is taken, the screen may ask whether it is to be said again at a time.
test('each message the bridge took is asked about once, where it was written, and one for several projects is not asked about in each', async t => {
  const asked = [], d = await desk(t, { more: { askAgentReminder: async (...given) => { asked.push(given); } } }), both = '하늘테크랑 바다산업 납기를 30일에 다시 말해 줘';
  assert.equal((await d.say(both)).accepted, true);
  const [first] = d.sends();
  assert.deepEqual(asked.splice(0), [[first.clientThreadId, both, first.requestId, 'room-first']]);
  // One of them refuses: the other took it.
  await d.finish(d.sky, '네.'); await d.finish(d.sea, '네.');
  d.refuse(null, () => d.of(d.sky).id);
  await d.say(both);
  assert.deepEqual(asked.splice(0).map(([room, words, , over]) => [room, words, over]), [[d.of(d.sea).id, both, 'room-first']]);
  await d.finish(d.sea, '네.');
  // Refused, nothing is asked. Taken, it is asked about in the room that is open by then.
  d.refuse();
  const one = '바다산업 납기를 30일에 다시 말해 줘';
  await d.say(one);
  assert.deepEqual(asked, []);
  d.hooks.before = null;
  assert.equal((await d.press()).accepted, true, d.active().sendError);
  assert.deepEqual(asked.splice(0), [[d.of(d.sea).id, one, d.sends().at(-1).requestId]]);
  assert.equal(d.codex.activeThreadId, d.of(d.sea).id);
});

test('a project taken out of the line gets nothing; put back, it does again', async t => {
  const d = await desk(t), words = '하늘테크랑 바다산업 납기 정리해 줘';
  d.write(words);
  const route = () => d.surface.agentProjectRouteFor(d.active(), words);
  assert.deepEqual([route().status, route().projects.length], ['multi', 2]);
  d.surface.agentProjectExcluded.set('room-first', new Set([d.sky]));
  assert.deepEqual([route().status, route().project.projectId], ['resolved', d.sea]);
  d.surface.agentProjectExcluded.delete('room-first');
  assert.equal(route().status, 'multi');
  d.surface.agentProjectExcluded.set('room-first', new Set([d.sky]));
  assert.equal((await d.press()).accepted, true);
  assert.deepEqual(d.sends().map(body => [body.clientThreadId, body.multiBatchId ?? null]), [[d.of(d.sea).id, null]]);
  assert.equal(d.surface.agentProjectExcluded.size, 0, 'the next message begins with everything in it');
});

test('one of the projects cannot take it: nothing goes to any, the words and what is attached stay, and the line says which and why', async t => {
  const words = '하늘테크랑 바다산업 납기 정리해 줘', card = { id: 'card-1', kind: 'browser', label: '발주 화면', selectedByUser: true, browserToolPermission: 'interact', sourceRef: { viewId: 'v', uri: 'https://shop.test/orders' } };
  // at work
  let d = await desk(t);
  await d.say('하늘테크 단가표 만들어 줘');
  assert.equal(d.busy(d.sky), true);
  d.codex.activeThreadId = 'room-first';
  assert.equal((await d.say(words)).accepted, false);
  assert.deepEqual([d.sends().length, d.draft(), d.active().sendError], [1, words, '하늘테크 제어반: 그 프로젝트에서 답변을 작성 중입니다. 끝난 뒤 다시 보내 주세요.']);
  // its folder is gone
  d = await desk(t);
  d.hooks.before = (pathname, body) => { if (pathname === '/chat/rooms/project' && body.projectId === d.sea) throw Object.assign(new Error('gone'), { status: 409, code: 'PROJECT_RECONNECT_REQUIRED' }); };
  assert.equal((await d.say(words)).accepted, false);
  assert.deepEqual([d.sends().length, d.draft()], [0, words]);
  assert.match(d.active().sendError, /^바다산업 배선: 프로젝트 폴더를 찾을 수 없거나 바뀌었습니다/);
  assert.equal(ChatState.chatOperationalNotice(d.active().sendError).detail, null, 'said in full, not folded away');
  // what was given to one conversation
  d = await desk(t);
  assert.equal((await d.say(words, { inputSources: [card] })).accepted, false);
  assert.deepEqual([d.sends().length, d.draft(), d.active().inputSources.length], [0, words, 1]);
  assert.match(d.active().sendError, /웹 카드/);
  // taken back
  d = await desk(t, { withdrawn: true });
  assert.equal((await d.say(words)).accepted, false);
  assert.deepEqual([d.sends().length, d.draft()], [0, words]);
  assert.match(d.active().sendError, /거둔 프로젝트/);
});

test('refused by one of them after all: the other goes on, the refused room alone says why, and its words go out again from there', async t => {
  const d = await desk(t), words = '하늘테크랑 바다산업 납기 정리해 줘';
  d.hooks.before = (pathname, body) => { if (pathname === '/chat/send' && body.clientThreadId === d.of(d.sea).id) throw Object.assign(new Error('잠시 뒤 다시 해 주세요.'), { status: 409, code: 'BUSY', accepted: false }); };
  const sent = await d.say(words);
  assert.equal(sent.accepted, true);
  assert.deepEqual([d.busy(d.sky), d.busy(d.sea)], [true, false]);
  assert.deepEqual([d.of(d.sky).sendError ?? null, d.draft(), d.active().sendError ?? null, d.codex.activeThreadId], [null, '', null, 'room-first']);
  assert.ok(d.of(d.sea).sendError);
  assert.deepEqual(d.troubles().map(row => [row.threadId, row.title]), [[d.of(d.sea).id, '바다산업 배선']], 'it is said in the talk, although that room is not the open one');
  const failed = d.of(d.sea).messages.find(message => message.status === 'failed');
  assert.equal(failed.content, words, 'the refused message still holds the words');
  d.hooks.before = null;
  const again = await d.bridge.resendMessage({ retryThreadId: d.of(d.sea).id, retryMessageId: failed.id });
  assert.equal(again.accepted, true, d.of(d.sea).sendError);
  assert.deepEqual([d.busy(d.sea), d.codex.activeThreadId, d.troubles().length], [true, 'room-first', 0]);
  assert.equal(d.sends().at(-1).clientThreadId, d.of(d.sea).id);
});

test('refused by all: the words and what is attached stand where they were written', async t => {
  const d = await desk(t), words = '하늘테크랑 바다산업 납기 정리해 줘', file = { id: 'file-1', kind: 'file', label: '납기표.csv', sourceRef: { path: '/납기표.csv' } };
  d.hooks.before = pathname => { if (pathname === '/chat/send') throw Object.assign(new Error('잠시 뒤 다시 해 주세요.'), { status: 409, code: 'BUSY', accepted: false }); };
  assert.equal((await d.say(words, { inputSources: [file] })).accepted, false);
  assert.deepEqual([d.draft(), d.active().inputSources.map(input => input.id), d.codex.activeThreadId], [words, ['file-1'], 'room-first']);
  assert.equal(d.troubles().length, 2);
});

test('while one project is being answered: words for another go out, words for the same one wait', async t => {
  const d = await desk(t);
  assert.equal((await d.say('하늘테크 단가표 만들어 줘')).accepted, true);
  assert.equal(d.codex.activeThreadId, d.of(d.sky).id);
  assert.deepEqual(['바다산업 납기 알려 줘', '하늘테크 납기도 알려 줘', '납기도 알려 줘', ''].map(d.goes), [true, false, false, false]);
  // the same project: nothing is sent, and the words stay
  await d.say('납기도 알려 줘');
  assert.deepEqual([d.sends().length, d.draft()], [1, '납기도 알려 줘']);
  // the other: at once, beside it
  assert.equal((await d.say('바다산업 납기 알려 줘')).accepted, true);
  assert.deepEqual([d.busy(d.sky), d.busy(d.sea), d.sends().length], [true, true, 2]);
  // both at work now: the message for both waits, and pressed it says so
  assert.equal(d.goes('하늘테크랑 바다산업 다 됐어?'), false);
});

test('switched off, several names are a question and a busy talk takes nothing, as before', async t => {
  const d = await desk(t, { on: false });
  assert.equal(await d.say('하늘테크랑 바다산업 납기 정리해 줘'), undefined);
  assert.deepEqual([d.sends().length, d.surface.agentProjectChooser.get('room-first')?.mode], [0, 'send']);
  d.surface.agentProjectChooser.clear();
  assert.equal((await d.say('하늘테크 단가표 만들어 줘')).accepted, true);
  assert.equal(Object.hasOwn(d.sends()[0], 'multiBatchId'), false);
  assert.deepEqual(['바다산업 납기 알려 줘', '그만'].map(d.goes), [false, false]);
  await d.say('바다산업 납기 알려 줘');
  await d.say('그만');
  assert.deepEqual([d.sends().length, d.stops().length, d.draft()], [1, 0, '그만']);
});

test('a stop said in words: the one it can mean stops at once; of two nothing stops before one is picked', async t => {
  const d = await desk(t);
  await d.say('하늘테크 단가표 만들어 줘');
  const skyRun = d.runOf(d.sky).runId;
  assert.equal(d.goes('그건 그만하고'), true);
  assert.equal((await d.say('그건 그만하고')).accepted, true);
  assert.deepEqual([d.stops().map(body => body.runId), d.draft(), d.sends().length], [[skyRun], '', 1], 'stopped, and the words were sent to no one');
  await d.finish(d.sky, '', 'interrupted');
  assert.equal(d.busy(d.sky), false);

  // two at work, side by side
  assert.equal((await d.say('하늘테크랑 바다산업 납기 정리해 줘')).accepted, true);
  assert.deepEqual([d.busy(d.sky), d.busy(d.sea)], [true, true]);
  const open = d.codex.activeThreadId;
  assert.equal(await d.say('그만'), undefined);
  assert.equal(d.stops().length, 1, 'nothing more was stopped');
  assert.deepEqual([d.surface.agentStopChooser.get(open).candidates.map(row => row.title).toSorted(), d.draft()], [['바다산업 배선', '하늘테크 제어반'], '그만']);
  // picked
  await d.bridge.agentStopRooms(open, [d.of(d.sea).id], '그만');
  assert.deepEqual([d.stops().length, d.stops().at(-1).runId, d.draft()], [2, d.runOf(d.sea).runId, '']);
  await d.finish(d.sea, '', 'interrupted');
  assert.deepEqual([d.busy(d.sky), d.busy(d.sea)], [true, false], 'the other goes on');
  // named, but nothing is being done there
  assert.equal((await d.say('바다산업 그만')).accepted, false);
  assert.deepEqual([d.stops().length, d.active().sendError, d.draft()], [2, '지금 하고 있는 일이 없는 프로젝트입니다: 바다산업 배선', '바다산업 그만']);
  // named and at work
  assert.equal((await d.say('하늘테크 그만')).accepted, true);
  assert.equal(d.stops().at(-1).runId, d.runOf(d.sky).runId);
});

test('a stop that did not arrive gives the words back and is said in the talk', async t => {
  const d = await desk(t);
  await d.say('하늘테크랑 바다산업 납기 정리해 줘');
  d.hooks.before = pathname => { if (pathname === '/chat/interrupt') throw Object.assign(new Error('연결 끊김'), { status: 0 }); };
  assert.equal((await d.say('하늘테크 그만')).accepted, false);
  assert.equal(d.draft(), '하늘테크 그만');
  assert.deepEqual(d.troubles().map(row => row.title), ['하늘테크 제어반']);
  assert.equal(d.busy(d.sky), true);
});

test('work that takes words in between: what names no project goes into it, what names another goes there', async t => {
  const d = await desk(t);
  await d.say('하늘테크 단가표 만들어 줘');
  const sky = d.of(d.sky).id;
  // The open talk's run takes a message in between (EGDESK_INRUN_MESSAGES), as ChatState.inRunMessageRunForThread tells it.
  const open = ChatState.inRunMessageRunForThread;
  d.sandbox.ChatState = { ...ChatState, inRunMessageRunForThread: (protocol, thread, capabilities) => (thread?.id === sky ? d.runOf(d.sky) : open(protocol, thread, capabilities)) };
  await d.say('배송비도 넣어 줘');
  assert.deepEqual([d.sends().at(-1).clientThreadId, d.sends().at(-1).inRunMessageTo], [sky, d.runOf(d.sky).runId]);
  d.write('바다산업 납기 알려 줘');
  await d.press();
  assert.deepEqual([d.sends().at(-1).clientThreadId, d.sends().at(-1).inRunMessageTo ?? null], [d.of(d.sea).id, null]);
});

test('a held connection of one project holds the message for both, before the press', async t => {
  const d = await desk(t), words = '하늘테크랑 바다산업 납기 정리해 줘';
  await d.say('하늘테크 단가표 만들어 줘');
  await d.finish(d.sky, '만들었어요.');
  assert.equal(d.surface.agentProjectNativeSendHeld(d.active(), words), false);
  d.codex.threads = d.codex.threads.map(thread => (thread.id === d.of(d.sky).id ? { ...thread, bindingAccountKey: 'another-account' } : thread));
  assert.equal(d.surface.agentProjectNativeSendHeld(d.active(), words), true);
  d.codex.activeThreadId = 'room-first';
  assert.equal((await d.say(words)).accepted, false);
  assert.deepEqual([d.sends().length, d.draft()], [1, words]);
  assert.ok(d.active().sendError.includes(HANGING), d.active().sendError);
});

// ---- past words put on the next message, and the search they are found with ----

/** An old talk of 지안 that this window knows only by name: its words are in the store. */
async function oldTalk(d, id = 'old-talk') {
  d.rig.plainRoom(id, { title: '지난 발주' });
  const place = d.rig.write(id, 'old-1', 'user', '제어반 납기는 1월 20일로 하자');
  d.rig.write(id, 'old-2', 'assistant', '1월 20일로 적어 두었어요.');
  d.codex.threads = [...d.codex.threads, { ...d.room('room-first'), id, title: '지난 발주', messages: [], localConversationId: d.rig.store.getConversation(id)?.localConversationId ?? `local-${id}`, createdAt: 10, updatedAt: 20 }];
  return place;
}

test('past words put on a message go along by their place alone, reach the Agent, and are off the composer once they went', async t => {
  const d = await desk(t);
  await oldTalk(d);
  assert.deepEqual([d.quote('old-talk', 'old-1'), d.quote('old-talk', 'old-1'), d.quotes()], ['added', 'already', ['old-1']]);
  assert.equal((await d.say('하늘테크 이대로 발주해 줘')).accepted, true, d.active().sendError);
  const [body] = d.sends();
  assert.deepEqual(body.referencedTalk, [{ clientThreadId: 'old-talk', localMessageId: 'old-1' }]);
  assert.doesNotMatch(JSON.stringify(body), /지난 말/, 'only the place: the words are read again by the bridge');
  assert.match(d.rig.contextOf('하늘테크 이대로 발주해 줘', ATTACHED_TALK_KEY), /제어반 납기는 1월 20일로 하자/);
  assert.deepEqual([d.quotes('room-first'), d.quotes(d.of(d.sky).id)], [[], []]);
  await d.finish(d.sky, '발주했어요.');
  await d.say('하늘테크 고마워');
  assert.equal(Object.hasOwn(d.sends()[1], 'referencedTalk'), false, 'the next message is without them');
});

test('past words that may not be used: nothing goes out, words and chips stay with the reason, and without the chip it goes', async t => {
  const d = await desk(t);
  await oldTalk(d);
  d.quote('nobody', 'nothing');
  assert.equal((await d.say('하늘테크 안녕')).accepted, false);
  const { id } = d.active();
  assert.deepEqual([d.draft(), d.quotes()], ['하늘테크 안녕', ['nothing']]);
  assert.match(d.active().sendError, /지난 말/);
  assert.deepEqual([/[A-Za-z]/.test(d.active().sendError), ChatState.chatOperationalNotice(d.active().sendError).detail], [false, null], 'in the words of the screen, in full');
  d.surface.agentQuotedTalk().clear(id);
  assert.equal((await d.press()).accepted, true, d.active().sendError);
  assert.equal(Object.hasOwn(d.sends().at(-1), 'referencedTalk'), false);
});

test('refused in the room of a project: the past words stand where the words do', async t => {
  const refuse = d => { d.hooks.before = pathname => { if (pathname === '/chat/send') throw Object.assign(new Error('잠시 뒤 다시 해 주세요.'), { status: 409, code: 'BUSY', accepted: false }); }; };
  // nothing else is written there: the person is in that room now, with the words and what was put on them
  let d = await desk(t);
  await oldTalk(d);
  d.quote('old-talk', 'old-1');
  refuse(d);
  assert.equal((await d.say('하늘테크 이대로 발주해 줘')).accepted, false);
  assert.equal(d.codex.activeThreadId, d.of(d.sky).id);
  assert.deepEqual([d.draft(), d.quotes(), d.quotes('room-first')], ['하늘테크 이대로 발주해 줘', ['old-1'], []]);
  // sent again from the message that was refused, they go along once more and are off the composer with its words
  d.hooks.before = null;
  const failed = d.active().messages.find(message => message.status === 'failed');
  assert.equal((await d.bridge.resendMessage({ retryThreadId: d.active().id, retryMessageId: failed.id })).accepted, true, d.active().sendError);
  assert.deepEqual([d.sends().at(-1).referencedTalk.map(place => place.localMessageId), d.draft(), d.quotes()], [['old-1'], '', []]);
  // something is written in that room already: everything returns to where it was written
  d = await desk(t);
  await oldTalk(d);
  await d.say('하늘테크 단가표 만들어 줘');
  await d.finish(d.sky, '만들었어요.');
  d.write('쓰다 만 말');
  d.codex.activeThreadId = 'room-first';
  d.quote('old-talk', 'old-1');
  refuse(d);
  assert.equal((await d.say('하늘테크 이대로 발주해 줘')).accepted, false);
  assert.deepEqual([d.codex.activeThreadId, d.draft(), d.quotes(), d.quotes(d.of(d.sky).id), d.draft(d.of(d.sky).id)], ['room-first', '하늘테크 이대로 발주해 줘', ['old-1'], [], '쓰다 만 말']);
});

test('on a message for two projects they go to both; refused by both they are back, refused by one they go with its message again', async t => {
  const words = '하늘테크랑 바다산업 이대로 발주해 줘';
  let d = await desk(t);
  await oldTalk(d);
  d.quote('old-talk', 'old-1');
  assert.equal((await d.say(words)).accepted, true);
  assert.deepEqual(d.sends().map(body => body.referencedTalk.length), [1, 1]);
  assert.deepEqual(d.quotes(), []);

  d = await desk(t);
  await oldTalk(d);
  d.quote('old-talk', 'old-1');
  let only = null;
  d.hooks.before = (pathname, body) => { if (pathname === '/chat/send' && (!only || only === body.clientThreadId)) throw Object.assign(new Error('잠시 뒤 다시 해 주세요.'), { status: 409, code: 'BUSY', accepted: false }); };
  assert.equal((await d.say(words)).accepted, false);
  assert.deepEqual([d.draft(), d.quotes()], [words, ['old-1']]);
  only = d.of(d.sea).id;
  assert.equal((await d.press()).accepted, true);
  assert.deepEqual([d.draft(), d.quotes()], ['', []]);
  d.hooks.before = null;
  const failed = d.of(d.sea).messages.findLast(message => message.status === 'failed');
  assert.equal((await d.bridge.resendMessage({ retryThreadId: d.of(d.sea).id, retryMessageId: failed.id })).accepted, true);
  assert.deepEqual([d.sends().at(-1).clientThreadId, d.sends().at(-1).referencedTalk?.length], [d.of(d.sea).id, 1]);
});

test('past words never go into work that is going on: the message waits, and another project takes it only when it is free', async t => {
  const d = await desk(t);
  await oldTalk(d);
  await d.say('하늘테크 단가표 만들어 줘');
  const sky = d.of(d.sky).id, open = ChatState.inRunMessageRunForThread;
  d.sandbox.ChatState = { ...ChatState, inRunMessageRunForThread: (protocol, thread, capabilities) => (thread?.id === sky ? d.runOf(d.sky) : open(protocol, thread, capabilities)) };
  d.codex.activeThreadId = 'room-first';
  d.quote('old-talk', 'old-1');
  assert.equal((await d.say('하늘테크 이것도 봐 줘')).accepted, false);
  assert.deepEqual([d.sends().length, d.draft(), d.quotes()], [1, '하늘테크 이것도 봐 줘', ['old-1']]);
  assert.equal((await d.say('바다산업 이것도 봐 줘')).accepted, true);
  assert.deepEqual([d.sends().at(-1).referencedTalk.length, d.sends().at(-1).inRunMessageTo ?? null], [1, null]);
});

/** 지안 with an old talk of four sentences to quote from. */
async function quoting(t) {
  const d = await desk(t);
  await oldTalk(d);
  d.rig.write('old-talk', 'old-3', 'user', '단가는 작년과 같게');
  d.rig.write('old-talk', 'old-4', 'user', '배송은 오전에');
  return d;
}
/** The room of 하늘테크 with something begun in it, and the open talk back on the first room. */
async function begunInSky(d) {
  await d.say('하늘테크 단가표 만들어 줘');
  await d.finish(d.sky, '만들었어요.');
  d.write('쓰다 만 말');
  d.codex.activeThreadId = 'room-first';
}
const ORDER = '하늘테크 이대로 발주해 줘', BOTH = '하늘테크랑 바다산업 이대로 발주해 줘';

test('refused on its way: only what went with the words goes to that room with them, and what was put on the next message meanwhile stays', async t => {
  const d = await quoting(t);
  d.quote('old-talk', 'old-1');
  d.refuse(() => d.quote('old-talk', 'old-2', 'room-first'));
  assert.equal((await d.say(ORDER)).accepted, false);
  const sky = d.of(d.sky).id;
  assert.deepEqual([d.codex.activeThreadId, d.draft(sky), d.quotes(sky), d.quotes('room-first')], [sky, ORDER, ['old-1'], ['old-2']]);
  // Taken off while it was on its way: it does not come back, and neither does it go when the message is sent again.
  const e = await quoting(t);
  e.quote('old-talk', 'old-1');
  e.quote('old-talk', 'old-2');
  e.refuse(() => e.unquote('old-1', 'room-first'));
  assert.equal((await e.say(ORDER)).accepted, false);
  assert.deepEqual([e.quotes(), e.quotes('room-first')], [['old-2'], []]);
  e.hooks.before = null;
  assert.equal((await e.again(e.sky)).accepted, true, e.active().sendError);
  assert.deepEqual(e.sends().at(-1).referencedTalk.map(place => place.localMessageId), ['old-2']);
});

test('refused after something new was begun in that room: that is left as it is, and the words stand with what was put on them where they were written', async t => {
  const file = { id: 'file-1', kind: 'file', label: '납기표.csv', sourceRef: { path: '/납기표.csv' } };
  for (const [begin, left, attached = 0] of [
    [d => d.bridge.setDraft('새로 쓰는 말', d.of(d.sky).id), ['새로 쓰는 말', []]],
    [d => d.quote('old-talk', 'old-3', d.of(d.sky).id), ['', ['old-3']]],
    [d => { d.bridge.setDraft('새로 쓰는 말', d.of(d.sky).id); d.quote('old-talk', 'old-3', d.of(d.sky).id); }, ['새로 쓰는 말', ['old-3']]],
    [d => { d.codex.threads = d.codex.threads.map(room => (room.id === d.of(d.sky).id ? { ...room, inputSources: [{ ...file, id: 'file-2', label: '도면.pdf' }] } : room)); }, ['', []], 1],
  ]) {
    const d = await quoting(t);
    d.quote('old-talk', 'old-1');
    d.refuse(() => begin(d));
    assert.equal((await d.say(ORDER, { inputSources: [file] })).accepted, false);
    const sky = d.of(d.sky).id;
    assert.deepEqual([d.codex.activeThreadId, d.draft(sky), d.quotes(sky), d.room(sky).inputSources.length], [sky, ...left, attached], 'the person goes on there undisturbed');
    assert.ok(d.room(sky).sendError, 'and sees that it did not go');
    assert.deepEqual([d.draft('room-first'), d.quotes('room-first'), d.room('room-first').inputSources.map(input => input.id)], [ORDER, ['old-1'], ['file-1']]);
    d.hooks.before = null;
    d.codex.activeThreadId = 'room-first';
    assert.equal((await d.press()).accepted, true, d.active().sendError);
    assert.deepEqual([d.sends().at(-1).referencedTalk.map(place => place.localMessageId), d.draft(sky), d.quotes(sky), d.quotes('room-first')], [['old-1'], ...left, []]);
  }
});

test('refused and back in the room it was written in: a chip taken off there stays off when the message is sent again, and once it went nothing of it is left', async t => {
  let d = await quoting(t);
  await begunInSky(d);
  d.quote('old-talk', 'old-1');
  d.quote('old-talk', 'old-2');
  d.refuse();
  assert.equal((await d.say(ORDER)).accepted, false);
  assert.deepEqual([d.codex.activeThreadId, d.draft(), d.quotes()], ['room-first', ORDER, ['old-1', 'old-2']]);
  d.unquote('old-1');
  // Refused again it is the same message still, and so it is where nothing left the window.
  assert.equal((await d.again(d.sky)).accepted, false);
  assert.deepEqual([d.draft(), d.quotes()], [ORDER, ['old-2']]);
  const prepare = d.sandbox.prepareDefault;
  d.sandbox.prepareDefault = async () => null;
  assert.notEqual((await d.again(d.sky))?.accepted, true);
  d.sandbox.prepareDefault = prepare;
  d.hooks.before = null;
  assert.equal((await d.again(d.sky)).accepted, true, d.of(d.sky).sendError);
  assert.deepEqual(d.sends().at(-1).referencedTalk.map(place => place.localMessageId), ['old-2']);
  assert.deepEqual([d.draft(), d.quotes(), d.active().sendError ?? null, d.draft(d.of(d.sky).id)], ['', [], null, '쓰다 만 말']);

  // Other words are written there by then: they keep what stands over them.
  d = await quoting(t);
  await begunInSky(d);
  d.quote('old-talk', 'old-1');
  d.refuse();
  await d.say(ORDER);
  d.write('하늘테크 이대로 말고 내일 발주해 줘');
  d.hooks.before = null;
  assert.equal((await d.again(d.sky)).accepted, true, d.of(d.sky).sendError);
  assert.deepEqual([d.draft(), d.quotes()], ['하늘테크 이대로 말고 내일 발주해 줘', ['old-1']]);
  // A chip put on a later message there has nothing to do with the refused one any more.
  await d.finish(d.sky, '발주했어요.');
  d.refuse();
  await d.press();
  d.hooks.before = null;
  assert.equal((await d.press()).accepted, true, d.active().sendError);
  d.quote('old-talk', 'old-1', 'room-first');
  d.unquote('old-1', 'room-first');
  await d.finish(d.sky, '발주했어요.');
  assert.equal((await d.again(d.sky)).accepted, true, d.of(d.sky).sendError);
  assert.deepEqual(d.sends().at(-1).referencedTalk.map(place => place.localMessageId), ['old-1']);
});

test('refused by one of two whose room holds something for its next message: that stays as it is, and the words wait where they were written, for that project alone', async t => {
  const file = { id: 'file-1', kind: 'file', label: '납기표.csv', sourceRef: { path: '/납기표.csv' } }, other = { id: 'file-2', kind: 'file', label: '도면.pdf', sourceRef: { path: '/도면.pdf' } };
  for (const [wait, left] of [
    [d => { d.quote('old-talk', 'old-3', d.of(d.sea).id); d.quote('old-talk', 'old-4', d.of(d.sea).id); }, ['', [], ['old-3', 'old-4']]],
    [d => { d.codex.threads = d.codex.threads.map(room => (room.id === d.of(d.sea).id ? { ...room, inputSources: [other] } : room)); }, ['', ['file-2'], []]],
    [d => d.bridge.setDraft('쓰다 만 말', d.of(d.sea).id), ['쓰다 만 말', [], []]],
  ]) {
    const d = await quoting(t), there = () => [d.draft(d.of(d.sea).id), d.of(d.sea).inputSources.map(input => input.id), d.quotes(d.of(d.sea).id)];
    await d.say('바다산업 납기 알려 줘');
    await d.finish(d.sea, '1월 15일이에요.');
    wait(d);
    d.codex.activeThreadId = 'room-first';
    d.quote('old-talk', 'old-1');
    d.quote('old-talk', 'old-2');
    d.refuse(null, () => d.of(d.sea).id);
    assert.equal((await d.say(BOTH, { inputSources: [file] })).accepted, true);
    assert.deepEqual(there(), left);
    assert.deepEqual([d.draft('room-first'), d.room('room-first').inputSources.map(input => input.id), d.quotes('room-first')], [BOTH, ['file-1'], ['old-1', 'old-2']]);
    d.hooks.before = null;
    const before = d.sends().length;
    assert.equal((await d.press()).accepted, true, d.active().sendError);
    assert.deepEqual(d.sends().slice(before).map(body => [body.clientThreadId, body.referencedTalk.length]), [[d.of(d.sea).id, 2]], 'not to the one that took it');
    assert.deepEqual(there(), left);
  }
});

test('refused by both after something new was put over the composer: it is not mixed in, and the words are in their rooms', async t => {
  const file = { id: 'file-1', kind: 'file', label: '납기표.csv', sourceRef: { path: '/납기표.csv' } };
  const d = await quoting(t);
  for (const id of ['old-1', 'old-2']) d.quote('old-talk', id);
  d.refuse(() => { for (const id of ['old-3', 'old-4']) d.quote('old-talk', id, 'room-first'); });
  assert.equal((await d.say(BOTH, { inputSources: [file] })).accepted, false);
  assert.deepEqual([d.draft('room-first'), d.quotes('room-first'), d.room('room-first').inputSources.length], ['', ['old-3', 'old-4'], 0]);
  for (const id of [d.sky, d.sea].map(project => d.of(project).id)) assert.deepEqual([d.draft(id), d.quotes(id), d.room(id).inputSources.map(input => input.id)], [BOTH, ['old-1', 'old-2'], ['file-1']]);
});

test('refused before it was a message, with both composers taken: the words are never lost, and stand in one place for each project', async t => {
  const meanwhile = (d, act, only = null) => { let asked = 0; d.sandbox.prepareDefault = async id => { if (!asked++) act(); return only && id !== only ? { ok: true } : null; }; };
  // Both rooms are there, with something waiting in their composers since before.
  const waiting = async () => {
    const d = await quoting(t);
    for (const [words, project] of [['하늘테크 단가표 만들어 줘', d.sky], ['바다산업 납기 알려 줘', d.sea]]) {
      await d.say(words);
      await d.finish(project, '했어요.');
      d.codex.activeThreadId = 'room-first';
    }
    for (const project of [d.sky, d.sea]) d.bridge.setDraft('쓰다 만 말', d.of(project).id);
    d.sent = d.sends().length;
    return d;
  };
  const file = { id: 'file-1', kind: 'file', label: '납기표.csv', sourceRef: { path: '/납기표.csv' } };
  {
    // Those are left alone, and the words stand above what is being written where they came from.
    const d = await waiting();
    for (const id of ['old-1', 'old-2']) d.quote('old-talk', id);
    meanwhile(d, () => d.bridge.setDraft('새로 쓰는 말', 'room-first'));
    assert.equal((await d.say(BOTH, { inputSources: [file] })).accepted, false);
    assert.equal(d.sends().length, d.sent);
    assert.deepEqual([d.draft('room-first'), d.quotes('room-first'), d.room('room-first').inputSources.map(input => input.id)], [`${BOTH}\n새로 쓰는 말`, ['old-1', 'old-2'], ['file-1']]);
    for (const project of [d.sky, d.sea]) assert.deepEqual([d.draft(d.of(project).id), d.quotes(d.of(project).id)], ['쓰다 만 말', []]);
  }
  {
    // One of them took it: what stands there again is for the other alone.
    const d = await waiting();
    d.quote('old-talk', 'old-1');
    meanwhile(d, () => d.bridge.setDraft('새로 쓰는 말', 'room-first'), d.of(d.sea).id);
    assert.equal((await d.say(BOTH)).accepted, true);
    assert.deepEqual([d.draft('room-first'), d.quotes('room-first')], [`${BOTH}\n새로 쓰는 말`, ['old-1']]);
    d.sandbox.prepareDefault = async () => ({ ok: true });
    assert.equal((await d.press()).accepted, true, d.active().sendError);
    assert.deepEqual(d.sends().slice(d.sent).map(body => [body.clientThreadId, body.referencedTalk.length]), [[d.of(d.sky).id, 1], [d.of(d.sea).id, 1]], 'not twice to the one that took it');
  }
  {
    // No room for them there: they are named, and what is there now is not touched.
    const d = await waiting();
    for (const id of ['old-1', 'old-2']) d.quote('old-talk', id);
    meanwhile(d, () => { for (const id of ['old-3', 'old-4']) d.quote('old-talk', id, 'room-first'); });
    const notices = d.notices.length;
    assert.equal((await d.say(BOTH)).accepted, false);
    assert.deepEqual([d.draft('room-first'), d.quotes('room-first')], [BOTH, ['old-3', 'old-4']]);
    assert.match(d.notices.slice(notices).join(), /붙였던 지난 말은 자리가 없어 떼었습니다/);
  }
  {
    // Written there while the words were on their way: those came back in front of it already, so nowhere else, and what was put on them is with them.
    const d = await quoting(t);
    d.quote('old-talk', 'old-1');
    meanwhile(d, () => d.bridge.setDraft('쓰다 만 말', d.of(d.sky).id));
    assert.equal((await d.say(BOTH)).accepted, false);
    assert.deepEqual([d.sky, d.sea].map(project => d.of(project).id).concat('room-first').map(id => [d.draft(id), d.quotes(id)]), [[`${BOTH}\n쓰다 만 말`, ['old-1']], [BOTH, ['old-1']], ['', []]]);
  }
});

test('refused by both, then sent again from each: the composer keeps the words until the last of them went', async t => {
  const d = await quoting(t);
  d.quote('old-talk', 'old-1');
  d.refuse();
  assert.equal((await d.say(BOTH)).accepted, false);
  assert.deepEqual([d.draft(), d.quotes()], [BOTH, ['old-1']]);
  d.hooks.before = null;
  assert.equal((await d.again(d.sky)).accepted, true);
  assert.deepEqual([d.draft(), d.quotes()], [BOTH, ['old-1']], '바다산업 did not get it yet');
  assert.equal((await d.again(d.sea)).accepted, true);
  assert.deepEqual([d.draft(), d.quotes(), d.sends().slice(-2).map(body => body.referencedTalk.length)], ['', [], [1, 1]]);
});

test('past words over the composer of the working room itself: nothing leaves for its run, no message fails, and both stay', async t => {
  for (const of of ['inRunMessageRunForThread', 'replyRunForThread']) {
    const d = await quoting(t);
    await d.say('하늘테크 단가표 만들어 줘');
    const { id } = d.of(d.sky), open = ChatState[of], sent = d.sends().length, rows = d.active().messages.length;
    d.sandbox.ChatState = { ...ChatState, [of]: (protocol, thread, ...more) => (thread?.id === id ? d.runOf(d.sky) : open(protocol, thread, ...more)) };
    d.quote('old-talk', 'old-1');
    assert.equal(await d.say('배송비도 넣어 줘'), undefined, of);
    assert.deepEqual([d.sends().length, d.active().messages.length, d.draft(), d.quotes(), d.active().sendError ?? null], [sent, rows, '배송비도 넣어 줘', ['old-1'], null], of);
    d.unquote('old-1');
    await d.press();
    assert.deepEqual([d.sends().length, d.sends().at(-1)[of === 'replyRunForThread' ? 'inRunReplyTo' : 'inRunMessageTo']], [sent + 1, d.runOf(d.sky).runId], 'without them it goes in');
  }
});

test('past words waiting over the composer of a working room do not hold back words for it that come from another room', async t => {
  const d = await quoting(t);
  await d.say('하늘테크 단가표 만들어 줘');
  const { id } = d.of(d.sky), open = ChatState.inRunMessageRunForThread;
  d.sandbox.ChatState = { ...ChatState, inRunMessageRunForThread: (protocol, thread, ...more) => (thread?.id === id ? d.runOf(d.sky) : open(protocol, thread, ...more)) };
  d.quote('old-talk', 'old-3', id);
  d.codex.activeThreadId = 'room-first';
  await d.say('하늘테크 배송비도 넣어 줘');
  assert.deepEqual([d.sends().length, d.sends().at(-1).inRunMessageTo, d.sends().at(-1).referencedTalk ?? null, d.quotes(id)], [2, d.runOf(d.sky).runId, null, ['old-3']], 'they are for the next message there');
});

test('refused in its own room while the next message is being written there: past words stay with the message they were put on', async t => {
  const d = await quoting(t);
  await d.say('하늘테크 단가표 만들어 줘');
  await d.finish(d.sky, '만들었어요.');
  d.quote('old-talk', 'old-1');
  d.refuse(() => { d.write('새로 쓰는 말'); d.quote('old-talk', 'old-3'); });
  assert.equal((await d.say(ORDER)).accepted, false);
  assert.deepEqual([d.draft(), d.quotes()], ['새로 쓰는 말', ['old-3']]);
  d.hooks.before = null;
  assert.equal((await d.again(d.sky)).accepted, true, d.active().sendError);
  assert.deepEqual([d.sends().at(-1).referencedTalk.map(place => place.localMessageId), d.draft(), d.quotes()], [['old-1'], '새로 쓰는 말', ['old-3']]);
});

test('the question which task to stop is over once the talk is left, whichever way', async t => {
  const d = await desk(t);
  await d.say(BOTH);
  const { sky, sea } = { sky: d.of(d.sky).id, sea: d.of(d.sea).id };
  const ways = {
    'another room': () => d.bridge.selectThread(sea), 'the list': () => d.bridge.setHudView('list'), 'the list from its button': () => d.bridge.openHudHome(), 'no room': () => d.bridge.detachBoardThread(),
    'asked again elsewhere': () => d.surface.openAgentProjectReask(d.room(sky), { id: 'answer-1' }), 'the message begun again': () => d.surface.clearAgentProjectRouteDraft(sky),
  };
  for (const [name, leave] of Object.entries(ways)) {
    d.codex.activeThreadId = sky;
    d.codex.hudView = 'conversation';
    await d.say('그만');
    assert.equal(d.surface.agentStopChooser.size, 1, name);
    await leave();
    assert.equal(d.surface.agentStopChooser.size, 0, name);
  }
  assert.equal(d.stops().length, 0);
});

test('what is kept for messages that did not go out has an end, and goes with their room', async t => {
  const d = await quoting(t);
  d.refuse();
  d.quote('old-talk', 'old-1');
  for (let i = 0; i < 66; i += 1) await d.say(ORDER);
  assert.equal(d.surface.agentQuotesRefused.size, 64);
  assert.ok(d.surface.agentQuotesRefused.has(d.failedIn(d.sky).requestId), 'the newest are the ones kept');
  // The composer is in another room than the message: with that one gone, the message still has them.
  const e = await quoting(t);
  await begunInSky(e);
  e.quote('old-talk', 'old-1');
  e.refuse();
  await e.say(ORDER);
  e.hooks.before = null;
  e.bridge.deleteThread('room-first', { confirmed: true });
  assert.deepEqual([e.quotes('room-first'), e.surface.agentQuotesRefused.size], [[], 1]);
  e.codex.activeThreadId = e.of(e.sky).id;
  assert.equal((await e.again(e.sky)).accepted, true, e.active().sendError);
  assert.deepEqual([e.sends().at(-1).referencedTalk.length, e.surface.agentQuotesRefused.size], [1, 0]);
  await e.finish(e.sky, '발주했어요.');
  e.quote('old-talk', 'old-1');
  e.refuse();
  await e.press();
  assert.equal(e.surface.agentQuotesRefused.size, 1);
  e.bridge.deleteThread(e.of(e.sky).id, { confirmed: true });
  assert.equal(e.surface.agentQuotesRefused.size, 0);
});

test('switched off, nothing is put on a message', async t => {
  const d = await desk(t, { on: false });
  d.quote('old-talk', 'old-1');
  assert.deepEqual(d.quotes(), []);
  assert.equal((await d.say('하늘테크 안녕')).accepted, true);
  assert.equal(Object.hasOwn(d.sends()[0], 'referencedTalk'), false);
});

test('the search asks the bridge for this Agent, and a press leads to words that were not read yet', async t => {
  const d = await desk(t), host = { isConnected: true };
  await oldTalk(d);
  const page = await d.bridge.searchAgentTalk({ agentId: d.rig.jian, query: '제어반 납기', limit: 30, cursor: null });
  assert.deepEqual(page.results.map(row => [row.clientThreadId, row.localMessageId, row.attachable]), [['old-talk', 'old-1', true]]);
  assert.match(d.calls.at(-1).pathname, /^\/chat\/history\/search\?agentId=[^&]+&q=[^&]+&limit=30$/);
  assert.equal(await d.bridge.openAgentTalkPlace({ ...page.results[0], threadId: null, messageId: 'old-1' }, host, d.rig.jian), true);
  const reveal = d.codex.revealMessage, message = d.room('old-talk').messages.find(row => row.id === reveal.messageId);
  assert.deepEqual([reveal.threadId, message.localMessageId ?? message.id, message.content], ['old-talk', 'old-1', '제어반 납기는 1월 20일로 하자']);
  assert.deepEqual([[...d.surface.agentStreamLoadedSet(host, d.rig.jian)], d.codex.activeThreadId], [['old-talk'], 'room-first'], 'drawn in the open talk, which stays the open one');
});

/** What the search lists for these words: what the bridge keeps, and what this window has loaded of the same talk. */
async function found(d, query) {
  const stored = await d.bridge.searchAgentTalk({ agentId: d.rig.jian, query, limit: 30, cursor: null });
  const loaded = AgentTalkSearch.loadedTalkResults(d.codex.threads, query, { agentId: d.rig.jian, textOf: message => message.content });
  return AgentTalkSearch.mergeTalkResults({ loaded, stored: stored.results, complete: !stored.nextCursor }).map(row => [row.role, row.clientThreadId, row.attachable]);
}

test('a message that was just sent is found once, and can be put on the next one, however it went out', async t => {
  const d = await desk(t), said = projectId => ['user', d.of(projectId).id, true], names = projectId => plain(d.of(projectId).messages.filter(message => message.role === 'user').map(message => typeof message.localMessageId));
  // to one project, while it is being answered and after
  assert.equal((await d.say('하늘테크 단가표 만들어 줘')).accepted, true);
  assert.deepEqual(await found(d, '단가표'), [said(d.sky)]);
  await d.finish(d.sky, '만들었어요.');
  assert.deepEqual([await found(d, '단가표'), names(d.sky)], [[said(d.sky)], ['string']]);
  assert.deepEqual(await found(d, '만들었어요'), [['assistant', d.of(d.sky).id, true]]);
  // to two at once: neither room is the open one
  d.codex.activeThreadId = 'room-first';
  assert.equal((await d.say('하늘테크랑 바다산업 납기 정리해 줘')).accepted, true);
  assert.deepEqual((await found(d, '납기 정리')).toSorted(), [said(d.sky), said(d.sea)].toSorted());
  await d.finish(d.sky, '네.'); await d.finish(d.sea, '네.');
  assert.deepEqual((await found(d, '납기 정리')).toSorted(), [said(d.sky), said(d.sea)].toSorted());
  // with past words on it, and sent again after it was refused
  await oldTalk(d);
  d.codex.activeThreadId = d.of(d.sea).id;
  d.quote('old-talk', 'old-1');
  assert.equal((await d.say('발주 수량도 알려 줘')).accepted, true, d.active().sendError);
  assert.deepEqual(await found(d, '발주 수량'), [said(d.sea)]);
  await d.finish(d.sea, '네.');
  d.refuse();
  await d.say('검수 날짜도 알려 줘');
  assert.deepEqual([await found(d, '검수 날짜'), d.failedIn(d.sea).localMessageId ?? null], [[], null], 'refused, it was stored nowhere and has no name');
  d.hooks.before = null;
  assert.equal((await d.again(d.sea)).accepted, true, d.active().sendError);
  assert.deepEqual(await found(d, '검수 날짜'), [said(d.sea)]);
  // each name belongs to one message
  const all = d.codex.threads.flatMap(thread => thread.messages.map(message => message.localMessageId)).filter(Boolean);
  assert.equal(new Set(all).size, all.length);
});

test('only the answer to that very message names it, and naming it never holds the send up', async () => {
  const words = section('  function chatSendNamed(', '  // The Board under the card the words are written on');
  const send = async ({ on = true, change = {}, messages = [], body = { requestId: 'r-2', clientThreadId: 'talk' }, broken = false } = {}) => {
    const state = { codex: { threads: [{ id: 'other', messages: [{ id: 'm-0', role: 'user', requestId: 'r-2' }] }, { id: 'talk', messages: [{ id: 'm-1', role: 'user', requestId: 'r-1', localMessageId: 'taken' }, { id: 'm-2', role: 'user', requestId: 'r-2' }, { id: 'm-3', role: 'assistant', requestId: 'r-2' }, ...messages] }] } };
    const answer = { accepted: true, requestId: 'r-2', clientThreadId: 'talk', localMessageId: 'mine', ...change }, given = Promise.resolve(answer);
    const context = { state, fetchJson: () => given, updateThreadById: (id, update) => { if (broken) throw new Error('gone'); state.codex.threads = state.codex.threads.map(room => (room.id === id ? update(room) : room)); } };
    const named = vm.runInNewContext(`const agentMultiOn = () => ${on};\n${words}\nchatSendNamed`, { ChatState })(context), before = state.codex.threads;
    const sent = named.fetchJson('/chat/send', { body: JSON.stringify(body) });
    assert.equal(sent === given, !on, 'switched off, the answer is handed on as it came');
    assert.equal(await sent, answer);
    assert.equal(named.fetchJson('/chat/interrupt', {}), given, 'nothing else is looked at');
    return state.codex.threads === before ? 'untouched' : plain(state.codex.threads.flatMap(room => room.messages.map(message => message.localMessageId ?? null)));
  };
  assert.deepEqual(await send(), [null, 'taken', 'mine', null]);
  for (const [why, more] of Object.entries({ 'switched off': { on: false }, 'not taken': { change: { accepted: false } }, 'another request': { change: { requestId: 'r-1' } }, 'another talk': { change: { clientThreadId: 'other' } },
    'not stored': { change: { localMessageId: null } }, 'an empty name': { change: { localMessageId: '' } }, 'the name of another message': { change: { localMessageId: 'taken' } },
    'two messages with that request': { messages: [{ id: 'm-4', role: 'user', requestId: 'r-2' }] }, 'the room is gone': { broken: true } })) assert.equal(await send(more), 'untouched', why);
});

test('switched off, a message that was taken is left as it was', async t => {
  const d = await desk(t, { on: false });
  assert.equal((await d.say('하늘테크 단가표 만들어 줘')).accepted, true);
  await d.finish(d.sky, '만들었어요.');
  assert.equal(d.of(d.sky).messages.some(message => message.role === 'user' && Object.hasOwn(message, 'localMessageId')), false);
});

test('a press that cannot lead there says so, only the last press counts, and leaving the talk ends it', async t => {
  const d = await desk(t), host = { isConnected: true }, row = { clientThreadId: 'old-talk', localMessageId: 'old-1', threadId: null, messageId: 'old-1' };
  assert.equal(await d.bridge.openAgentTalkPlace(row, host, d.rig.jian), false);
  assert.equal(d.notices.length, 1, 'no such talk here');
  await oldTalk(d);
  assert.equal(await d.bridge.openAgentTalkPlace({ ...row, localMessageId: 'gone', messageId: 'gone' }, host, d.rig.jian), false);
  assert.equal(d.notices.length, 2, 'the talk is there, the words are not');
  d.codex.threads = d.codex.threads.map(room => (room.id === 'old-talk' ? { ...room, messages: [] } : room));
  d.codex.connected = false;
  assert.equal(await d.bridge.openAgentTalkPlace(row, host, d.rig.jian), false);
  assert.match(d.notices[2], /불러오지 못했습니다/);
  assert.equal(new Set(d.notices).size, 2);
  await assert.rejects(d.bridge.searchAgentTalk({ agentId: d.rig.jian, query: '납기', limit: 30 }), 'away from the bridge nothing is asked: the loaded words stand in');
  d.codex.connected = true;
  // two presses: the first is slower
  const first = d.bridge.openAgentTalkPlace(row, host, d.rig.jian), second = d.bridge.openAgentTalkPlace({ ...row, localMessageId: 'old-2', messageId: 'old-2' }, host, d.rig.jian);
  assert.deepEqual(await Promise.all([first, second]), [false, true]);
  assert.equal(d.room('old-talk').messages.find(message => message.id === d.codex.revealMessage.messageId).content, '1월 20일로 적어 두었어요.');
  // gone back to the list meanwhile
  d.codex.revealMessage = null;
  d.codex.threads = d.codex.threads.map(room => (room.id === 'old-talk' ? { ...room, messages: [] } : room));
  const late = d.bridge.openAgentTalkPlace(row, host, d.rig.jian);
  d.codex.hudView = 'list';
  assert.deepEqual([await late, d.codex.revealMessage, d.notices.length], [false, null, 3]);
});

// ---- as it is drawn ----
const NOW = Date.now();
const profiles = [{ id: 'p-jian', name: '지안', role: '견적·발주', lifecycle: 'active', origin: 'user', activeRevision: 1, headRevision: 1, avatar: null }];
const project = (projectId, title) => ({ projectId, title, name: title, displayPath: `/일/${title}`, boardIds: [], roomIds: [], agents: [{ agentId: 'p-jian', entrustedAt: 1 }], withdrawn: [] });
const msg = (id, role, content, createdAt, more = {}) => ({ id, role, content, createdAt, status: 'complete', ...more });
const talk = (id, projectId, title, messages = []) => ({ id, type: 'dm', title: `지안 · ${title}`, participants: ['나', 'Codex'], participantRoles: {}, profileEnabled: true, agentProfileId: 'p-jian', conversationId: `c-${id}`,
  createdAt: NOW - 90000, updatedAt: NOW - 1000, unreadCount: 0, pinned: false, messages, inputSources: [], project: { projectId, title, setAt: NOW - 90000 } });
const work = (threadId, status = 'running', more = {}) => ({ conversationId: `c-${threadId}`, runId: `run-${threadId}`, localThreadId: threadId, status, submittedAt: NOW - 5000, startedAt: NOW - 5000, ...more });

/** Runs in the page: a conversation on the Desk with its log and its composer, as far as this feature draws in them. */
function setUpTalk(people, workingRow) {
  window.give({ getCodexThreadById: (codex, id) => codex.threads.find(thread => thread.id === id) || null, codexAgentProfile: () => people[0] });
  const own = window.inside(`(function (activeThread, thread, streamPlan) { const codexBridge = state.codexBridge, roomProfile = null, roomEngineLabel = 'Codex', currentWorkingRow = null, working = null, workingRun = null, workingAskProps = () => ({}); ${workingRow} return appendWorkingRow; })`);
  const stops = window.stops = [];
  window.talk = {
    async show({ threads, active, runs = [], on = true, width = 420, height = 420, dark = false }) {
      const root = document.documentElement;
      root.dataset.egdTheme = dark ? 'dark' : 'light';
      document.getElementById('body').parentElement.style.display = 'none'; // the list has a card of its own
      const state = window.inside('state');
      state.codex.agentMultiSearchUi = on;
      await window.projectScreen.show({ on: true, threads, profiles: people, active, runs });
      state.codex.agentMultiSearchUi = on;
      state.codexBridge.agentStopRooms = (open, ids, words = '') => { stops.push([open, ids, words]); };
      await window.inside('agentProjects')().read();
      this.active = threads.find(thread => thread.id === active);
      const el = window.inside('el');
      document.getElementById('talk-card')?.remove();
      const log = this.log = el('div', { class: 'egd-codex-messages', data: { threadId: active, streamAgentId: 'p-jian' } });
      const input = this.input = el('textarea', { class: 'egd-codex-input', rows: '1' });
      this.route = window.inside('mountAgentProjectRoute')(this.active, input, { onPickSend() {}, resizeComposer() {} });
      const footer = el('div', { class: 'egd-codex-footer' }, this.route.node, el('div', { class: 'egd-codex-input-row' }, input));
      const card = this.card = el('div', { class: 'egd-canvas-card egd-chat-card', id: 'talk-card' }, el('div', { class: 'egd-chat-card-body egd-codex-chat-shell egd-codex-chat-shell-canvas' },
        el('div', { class: 'egd-codex-chat-main egd-codex-chat-main-conversation', data: { kind: 'dm' } }, el('div', { class: 'egd-codex-conversation-pane' }, log, footer))));
      Object.assign(card.style, { position: 'absolute', left: '20px', top: '20px', width: `${width}px`, height: `${height}px` });
      document.getElementById('egd-canvas-layer').append(card);
      this.route.attachFooter(footer);
      input.addEventListener('input', () => this.route.paint(input.value));
      this.draw();
    },
    // One drawing of the log: what the conversations say now, with the working bubbles, and then what the render does at its end.
    draw({ at = 'end' } = {}) {
      const { state, el, Stream, runsOf } = window.inside('({ state, el, Stream: AgentTalkStream, runsOf: codexRuns })');
      const rooms = state.codex.threads, log = this.log, top = log.scrollTop;
      const plan = Stream.composeAgentStream({ threads: rooms, agentId: 'p-jian', activeThreadId: this.active.id, runsByThreadId: new Map(rooms.map(room => [room.id, runsOf(room)])),
        entrustedIds: rooms.map(room => room.project.projectId), loadedRoomIds: new Set(rooms.map(room => room.id)), now: Date.now() });
      log.replaceChildren();
      log._egdStreamThreadIds = new Set(rooms.map(room => room.id));
      for (const entry of plan.entries.filter(item => item.kind === 'turn')) {
        for (const { message } of entry.messages) log.append(el('div', { class: `egd-codex-message-row egd-codex-message-row-${message.role}`, data: { testid: 'chat-message', messageId: message.id, threadId: entry.threadId } },
          el('div', { class: 'egd-codex-message-stack' }, el('div', { class: `egd-codex-bubble egd-codex-bubble-${message.role}` }, message.content))));
        const run = runsOf(entry.thread).find(row => row.status === 'running' || row.status === 'stopping');
        if (run) own(this.active, entry.thread, plan)(log, { state: 'thinking', text: '생각하고 있어요', name: '지안', avatar: null, showName: true }, run, { replyProject: entry.thread.project });
      }
      log.scrollTop = at === 'end' ? log.scrollHeight : top;
      window.inside('noteLateStreamAnswers')(this.card, 'p-jian', plan);
      window.inside('showLateStreamAnswers')(log, this.card);
    },
    type(words) { this.input.focus(); this.input.value = words; this.input.dispatchEvent(new Event('input')); },
    find: (testid, within = document) => [...within.querySelectorAll(`[data-testid="${testid}"]`)],
    words: testid => window.talk.find(testid).map(node => node.textContent),
    // Buttons too small to press, words cut or standing outside the card.
    wrong(...roots) {
      const out = [], card = this.card.getBoundingClientRect();
      for (const root of roots) {
        const part = document.querySelector(root);
        if (!part) { out.push(['missing', root]); continue; }
        for (const node of [part, ...part.querySelectorAll('*')]) {
          const at = node.getBoundingClientRect(), style = getComputedStyle(node);
          if (!at.width || !at.height) continue;
          if (at.left < card.left - 1 || at.right > card.right + 1) out.push(['outside', node.className, node.textContent]);
          if (style.display !== 'inline' && node.scrollWidth > node.clientWidth + 1 && node.clientWidth) out.push(['cut', node.className, node.textContent]);
          if (node.matches('button') && (at.width < 24 || at.height < 24)) out.push(['small', node.className, at.width, at.height]);
        }
      }
      return out;
    },
  };
}
async function onTheDesk(t, projects, run) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egd-multi-draw-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  try {
    await withHeadlessGecko(async session => {
      await openListPage(session, dir, { width: 520, height: 760 });
      await session.call(setUpProjects, projects);
      await session.call(setUpTalk, profiles, section('            const appendWorkingRow = (', '            const appendMessage = ('));
      await run((code, ...args) => session.call(new Function('...args', `const { talk } = window; return (async () => (${code}))();`), ...args));
    }, { prefix: 'egdesk-multi-draw-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (!reason) throw error;
    t.skip(reason);
  }
}
const sky = project('p-sky', '하늘테크 제어반'), sea = project('p-sea', '바다산업 배선');

test('drawn: each project of the message can be left out and put back, and the next Enter sends', async t => {
  const long = '구름상사 2026년 상반기 덕트 교체 공사와 전기 안전 점검', cloud = project('p-cloud', long);
  await onTheDesk(t, [sky, sea, cloud], async page => {
    const rooms = [talk('r-sky', 'p-sky', sky.title), talk('r-sea', 'p-sea', sea.title)], line = '[data-testid="chat-agent-project-route"]', words = `하늘테크랑 바다산업이랑 ${long} 납기 정리해 줘`;
    for (const dark of [false, true]) for (const width of [320, 420]) {
      await page('talk.show(args[0])', { threads: rooms, active: 'r-sky', width, dark });
      await page('talk.type(args[0])', words);
      assert.deepEqual(await page('talk.find("chat-agent-project-target").map(node => node.firstChild.textContent)'), [sky.title, sea.title, long], `${width} ${dark}`);
      assert.match(await page(`document.querySelector('${line}').textContent`), /일로 각각 보내요바꾸기$/);
      assert.deepEqual(await page('talk.wrong(args[0])', line), [], `${width} ${dark}`);
    }
    await page('talk.find("chat-agent-project-exclude")[2].click()');
    assert.deepEqual(await page('[talk.find("chat-agent-project-target").length, talk.words("chat-agent-project-include"), document.activeElement === talk.input, talk.input.value]'), [2, ['다시 넣기'], true, words]);
    await page('talk.find("chat-agent-project-exclude")[0].click()');
    assert.equal(await page(`document.querySelector('${line}').textContent`), `${sea.title} 일로 보내요바꾸기다시 넣기`);
    assert.deepEqual(await page('talk.wrong(args[0])', line), []);
    await page('talk.find("chat-agent-project-include")[0].click()');
    assert.deepEqual(await page('[talk.find("chat-agent-project-target").length, talk.words("chat-agent-project-include")]'), [3, []]);
    // Written anew, everything is in it again.
    await page('talk.find("chat-agent-project-exclude")[0].click()');
    await page('talk.type("")');
    await page('talk.type(args[0])', words);
    assert.equal(await page('talk.find("chat-agent-project-target").length'), 3);
    // Switched off it is the question it was.
    await page('talk.show(args[0])', { threads: rooms, active: 'r-sky', on: false });
    await page('talk.type(args[0])', words);
    assert.deepEqual(await page('talk.find("chat-agent-project-target").length + talk.find("chat-agent-project-include").length'), 0);
  });
});

test('drawn: which of two tasks a stop means is asked over the composer, and nothing stops before one is picked', async t => {
  await onTheDesk(t, [sky, sea], async page => {
    const show = more => page('talk.show(args[0])', { threads: [talk('r-sky', 'p-sky', sky.title), talk('r-sea', 'p-sea', sea.title)], active: 'r-sky', runs: [work('r-sky'), work('r-sea')], ...more });
    const ask = () => page('(talk.type("그만"), window.inside("openAgentStopChooser")("r-sky", "그만", args[0]))', [{ threadId: 'r-sky', title: sky.title }, { threadId: 'r-sea', title: sea.title }]);
    for (const dark of [false, true]) for (const width of [320, 420]) {
      await show({ width, dark });
      const before = await page('talk.input.getBoundingClientRect().top');
      assert.equal(await ask(), true);
      assert.deepEqual(await page('[...document.querySelectorAll(\'[data-testid="chat-agent-stop-chooser"] button\')].map(node => node.textContent)'), [sky.title, sea.title, '둘 다', '닫기']);
      assert.deepEqual(await page('talk.wrong(\'[data-testid="chat-agent-stop-chooser"]\')'), []);
      assert.equal(await page('talk.input.getBoundingClientRect().top'), before, 'the words being written do not move');
      assert.ok(await page('talk.find("chat-agent-stop-chooser")[0].getBoundingClientRect().bottom <= talk.input.getBoundingClientRect().top'));
      assert.equal(await page('document.activeElement.dataset.threadId'), 'r-sky');
    }
    await page('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))');
    assert.deepEqual(await page('[talk.find("chat-agent-stop-chooser").length, document.activeElement === talk.input, talk.input.value, window.stops]'), [0, true, '그만', []]);
    await ask();
    await page('window.inside("closeAgentStopChooser")()'); // a press elsewhere (closeFloatingMenus)
    assert.equal(await page('talk.find("chat-agent-stop-chooser").length'), 0);
    await ask();
    await page('talk.type("그만큼 더 주문해 줘")');
    assert.deepEqual(await page('[talk.find("chat-agent-stop-chooser").length, window.stops]'), [0, []], 'other words are not a stop');
    await ask();
    await page('talk.find("chat-agent-stop-one")[1].click()');
    assert.deepEqual(await page('[window.stops, talk.find("chat-agent-stop-chooser").length]'), [[['r-sky', ['r-sea'], '그만']], 0]);
  });
});

test('drawn: every working bubble has its own stop, and switched off none has', async t => {
  await onTheDesk(t, [sky, sea], async page => {
    const threads = [talk('r-sky', 'p-sky', sky.title, [msg('u1', 'user', '단가표 만들어 줘', NOW - 5000, { runId: 'run-r-sky' })]), talk('r-sea', 'p-sea', sea.title, [msg('u2', 'user', '납기 알려 줘', NOW - 4000, { runId: 'run-r-sea' })])];
    for (const dark of [false, true]) for (const width of [320, 420]) {
      await page('talk.show(args[0])', { threads, active: 'r-sky', runs: [work('r-sky'), work('r-sea')], width, dark });
      assert.deepEqual(await page('talk.find("chat-agent-working-stop").map(node => [node.textContent, node.getAttribute("aria-label"), node.disabled])'), [['중지', `${sky.title} 중지`, false], ['중지', `${sea.title} 중지`, false]]);
      assert.deepEqual(await page('talk.wrong(".egd-codex-messages")'), [], `${width} ${dark}`);
      assert.ok(await page('talk.find("chat-agent-working").every(row => { const bubble = row.querySelector(".egd-codex-working-bubble").getBoundingClientRect(), stop = row.querySelector(".egd-codex-multi-work-stop").getBoundingClientRect(); return stop.left >= bubble.right && Math.abs(stop.top + stop.height / 2 - bubble.top - bubble.height / 2) < 1; })'), 'beside the bubble');
    }
    await page('talk.find("chat-agent-working-stop")[1].click()');
    assert.deepEqual(await page('window.stops'), [['r-sky', ['r-sea'], '']], 'only the one that was pressed');
    await page('talk.show(args[0])', { threads, active: 'r-sky', runs: [work('r-sky', 'running', { stopRequested: true }), work('r-sea')] });
    assert.deepEqual(await page('talk.find("chat-agent-working-stop").map(node => [node.textContent, node.disabled])'), [['중지 요청 중', true], ['중지', false]]);
    await page('talk.show(args[0])', { threads, active: 'r-sky', runs: [work('r-sky'), work('r-sea')], on: false });
    assert.deepEqual(await page('[talk.find("chat-agent-working").length, talk.find("chat-agent-working-stop").length, document.querySelectorAll("[class*=egd-codex-multi]").length]'), [2, 0, 0]);
  });
});

test('drawn: an answer that comes further up is said at the foot of the talk, and one press leads to it', async t => {
  await onTheDesk(t, [sky, sea], async page => {
    const lines = '납기를 확인하고 있어요. '.repeat(60), answer = '제어반은 1월 20일이에요.';
    const threads = done => [talk('r-sky', 'p-sky', sky.title, [msg('u1', 'user', '단가표 만들어 줘', NOW - 9000, { runId: 'run-r-sky' }), ...(done ? [msg('a1', 'assistant', answer, NOW, { runId: 'run-r-sky', conversationId: 'c-r-sky' })] : [])]),
      talk('r-sea', 'p-sea', sea.title, [msg('u2', 'user', '납기 알려 줘', NOW - 8000, { runId: 'run-0' }), msg('a2', 'assistant', lines, NOW - 7000, { runId: 'run-0', conversationId: 'c-r-sea' }), msg('u3', 'user', '설치 일정은?', NOW - 4000, { runId: 'run-r-sea' })])];
    const comes = (status = 'completed', at = 'end') => page(`(() => { const { codex } = window.inside('state'); codex.threads = args[0]; codex.chatProtocol.runs['run-r-sky'] = { ...codex.chatProtocol.runs['run-r-sky'], status: args[1] }; talk.draw({ at: args[2] }); })()`, threads(true), status, at);
    const late = 'talk.words("chat-late-answer")';
    for (const width of [320, 420]) {
      await page('talk.show(args[0])', { threads: threads(false), active: 'r-sea', runs: [work('r-sky'), work('r-sea')], width });
      assert.deepEqual(await page(late), []);
      await comes();
      assert.deepEqual(await page(late), [`${sky.title} 새 답변`]);
      assert.deepEqual(await page('talk.wrong(".egd-codex-multi-late")'), []);
      assert.deepEqual(await page(`(() => { const log = talk.log.getBoundingClientRect(), at = talk.find("chat-late-answer")[0].getBoundingClientRect(), last = talk.find("chat-agent-working").at(-1).getBoundingClientRect();
        return [at.bottom <= log.bottom && at.top >= log.top, talk.log.scrollTop + talk.log.clientHeight >= talk.log.scrollHeight - 1, at.top >= last.bottom]; })()`), [true, true, true], 'at the foot, still at the end of the talk, over nothing');
      await page('talk.draw()');
      assert.equal((await page(late)).length, 1, 'it stays until the answer was seen');
      await page('talk.find("chat-late-answer")[0].click()');
      assert.deepEqual(await page(`[${late}, (() => { const log = talk.log.getBoundingClientRect(), row = talk.log.querySelector('[data-message-id="a1"]').getBoundingClientRect(); return row.top >= log.top && row.bottom <= log.bottom; })()]`), [[], true]);
      await page('talk.draw()');
      assert.deepEqual(await page(late), [], 'seen is seen');
    }
    // One that was stopped is no news, one in sight needs no button, and switched off there is none.
    for (const [status, height, on] of [['interrupted', 420, true], ['completed', 5000, true], ['completed', 420, false]]) {
      await page('talk.show(args[0])', { threads: threads(false), active: 'r-sea', runs: [work('r-sky'), work('r-sea')], height, on });
      await comes(status);
      assert.deepEqual(await page(late), [], `${status} ${height} ${on}`);
    }
  });
});
