// End-to-end send routing for entrusted projects (design 3.3, 4.1, step 2-나):
// runs the production surface routing code (agentProjectRouteSend) against the real chat store,
// real file project store/HTTP adapter, real CodexChatRuntime (/chat/rooms/project + /chat/send), and a fake Codex engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs';
import * as AgentChatList from '../overlay/resources/EGDeskAgentChatList.sys.mjs';
import * as AgentProjects from '../overlay/resources/EGDeskAgentProjects.sys.mjs';
import * as AgentProjectRoute from '../overlay/resources/EGDeskAgentProjectRoute.sys.mjs';
import * as AgentTalkStream from '../overlay/resources/EGDeskAgentTalkStream.sys.mjs';
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs';
import { createCodexEngineAdapter } from '../helper/codex-engine-adapter.mjs';
import { createChatHttpHandler } from '../helper/codex-bridge-http.mjs';
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from '../helper/egdesk-file-http.mjs';
import { openChatStore } from '../helper/egdesk-chat-store.mjs';
import { openProfileStore } from '../helper/egdesk-profile-store.mjs';
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function cut(from, to) {
  const a = surface.indexOf(from);
  const b = surface.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `missing slice ${from}`);
  return surface.slice(a, b);
}

const routeHelpersSrc = cut('  const agentProjectManual = new Map();', '  function mountAgentProjectRoute(');
const firstRoomSrc = cut('  const agentFirstRooms = new Map();', '  // What is saved of the Chat has no such room in it.')
  + cut('  function chatRoomUnsaid(thread) {', '  // The empty conversation that waits already');
const routeSendMethodSrc = cut(
  '      async agentProjectRouteSend(options = {}) {',
  '      // Flag EGDESK_RUN_PROJECT_BY_TALK: the judgment sits right before the send',
);

async function temporary(t, name) {
  const dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), `egd-route-send-${name}-`)));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function createRig(t, { agentProjectsUi = true } = {}) {
  const base = await temporary(t, 'rig');
  const panelDir = path.join(base, 'panel');
  const wiringDir = path.join(base, 'wiring');
  await fsp.mkdir(panelDir);
  await fsp.mkdir(wiringDir);
  const picks = { panel: panelDir, wiring: wiringDir };

  const files = createEGDeskFileHttpAdapter({
    draftDirectory: path.join(base, 'drafts'),
    localOwnerScope: 'owner',
    agentProjects: true,
    resolveRootSelection: async ({ selectionId }) => picks[selectionId] ?? null,
  });
  t.after(() => files.close());

  const store = openChatStore({ dataDir: path.join(base, 'chat'), ownerScope: 'owner' });
  t.after(() => store.close());

  const profileDir = createPrivateQaTempDirectory('egdesk-route-send-profiles-');
  const profiles = openProfileStore({ dataDir: profileDir, ownerHash: 'owner' });
  t.after(() => { profiles.close(); return fsp.rm(profileDir, { recursive: true, force: true }); });

  const draft = profiles.createDraft({
    name: '지안', avatar: { kind: 'initial', value: '지' }, role: '견적·발주',
    personality: { tone: 'concise' }, expertise: [], instructions: '짧게 답한다.',
  });
  profiles.activate(draft.id, 1, null);
  const jianId = draft.id;

  const codexCalls = [];
  let seq = 0;
  const codex = createCodexEngineAdapter({
    request: async (method, params) => {
      codexCalls.push({ method, params: JSON.parse(JSON.stringify(params ?? {})) });
      if (method === 'thread/start') {
        const readOnly = params?.sandbox === 'read-only';
        return {
          thread: { id: `codex-t-${++seq}` },
          cwd: params?.cwd || '/neutral',
          sandbox: { type: readOnly ? 'readOnly' : 'workspaceWrite', networkAccess: !readOnly },
          approvalPolicy: params?.approvalPolicy || 'on-request',
        };
      }
      if (method === 'thread/resume') {
        const readOnly = params?.sandbox === 'read-only';
        return {
          thread: { id: params.threadId, turns: [] },
          cwd: params?.cwd || '/neutral',
          sandbox: { type: readOnly ? 'readOnly' : 'workspaceWrite', networkAccess: !readOnly },
          approvalPolicy: params?.approvalPolicy || 'on-request',
        };
      }
      if (method === 'turn/start') return { turn: { id: `codex-turn-${++seq}`, status: 'inProgress', items: [] } };
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' };
      if (method === 'config/read') return { config: { sandbox_mode: 'workspace-write' }, layers: [] };
      if (method === 'experimentalFeature/list') {
        return { data: [{ name: 'shell_tool', enabled: !params?.threadId, stage: 'stable' }], nextCursor: null };
      }
      if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null };
      throw new Error(`unexpected codex method: ${method}`);
    },
    respond: () => true,
  });

  const chat = new CodexChatRuntime({
    engines: [codex],
    store,
    requireStore: true,
    profiles,
    getOwnerKey: () => 'codex:owner',
    verifyFile: async () => null,
    resolveProjectWorkspace: scope => files.resolveProjectWorkspace({ ...scope, ownerScope: 'owner' }),
    agentProjects: {
      inspect: args => files.inspectAgentProject({ ...args, ownerScope: 'owner' }),
      bindRoom: args => files.bindAgentProjectRoom({ ...args, ownerScope: 'owner' }),
      unbindRoom: args => files.unbindAgentProjectRoom({ ...args, ownerScope: 'owner' }),
    },
    readMemoryGraph: () => ({ nodes: [], prohibitions: [], membrainLog: [] }), // nothing was forgotten: without a memory to read no word goes along
  });
  chat.setConnection('codex', true);

  const chatHttp = createChatHttpHandler(chat, async () => {});
  const postChat = async (pathname, body) => {
    const chunks = [Buffer.from(JSON.stringify(body))];
    const req = Object.assign((async function* () { for (const c of chunks) yield c; })(), {
      method: 'POST', url: pathname,
      headers: { host: '127.0.0.1:39218', 'content-type': 'application/json' },
      socket: { remoteAddress: '127.0.0.1' },
    });
    let status = 0, raw = '';
    const res = { writeHead(code) { status = code; }, end(data) { raw = String(data || ''); } };
    await chatHttp(req, res, new URL(`http://127.0.0.1:39218${pathname}`));
    return { status, body: JSON.parse(raw) };
  };
  const fileCall = async (op, body = {}) => {
    const res = await files.dispatch({ method: 'POST', pathname: EGDESK_FILE_ENDPOINTS[op], body, ownerScope: 'owner' });
    assert.equal(res.status, 200, `${op}: ${JSON.stringify(res)}`);
    return res.body.result;
  };

  // Surface-side harness running the real production agentProjectRouteSend + helpers.
  const firstRoom = {
    id: 'room-first', type: 'dm', title: 'Codex 1', participants: ['나', 'Codex'],
    profileEnabled: true, agentProfileId: jianId, engineId: 'codex',
    createdAt: 1000, updatedAt: 1000, messages: [], inputSources: [], briefingInputs: [],
  };
  const state = {
    boards: { projections: {} },
    codex: {
      agentListUi: agentProjectsUi,
      agentProjectsUi,
      activeThreadId: firstRoom.id,
      hudView: 'conversation',
      threads: [firstRoom],
      threadDrafts: { [firstRoom.id]: '' },
      draft: '',
      activityRoomGeneration: 1,
      chatCapabilities: [],
      authStatus: { isLoggedIn: true },
      connected: true,
      engines: [{ id: 'codex', ready: true, selectable: true }],
    },
  };
  const protocol = { runs: {}, streams: {}, requests: {} };
  const roomDefaults = new Map();
  const dispatched = [];
  let createdSeq = 0;

  const projectsService = {
    listProjects: () => fileCall('listProjects'),
    listAgentProjects: body => fileCall('listAgentProjects', body),
    entrustProject: body => fileCall('entrustProject', body),
    withdrawProject: body => fileCall('withdrawProject', body),
    renameProject: body => fileCall('renameProject', body),
  };
  const projectsCtrl = AgentProjects.createAgentProjects({ service: () => projectsService, prepareFolder: null });

  const getCodexThreadById = (codex, id) => codex.threads.find(item => item.id === id) || null;
  const getActiveCodexThread = codex => getCodexThreadById(codex, codex.activeThreadId);
  const getCodexThreadDraft = (codex, id) => (id && typeof codex.threadDrafts?.[id] === 'string' ? codex.threadDrafts[id] : '');
  const updateThreadById = (id, fn) => {
    state.codex.threads = state.codex.threads.map(item => (item.id === id ? fn(item) : item));
  };
  const setActiveThread = id => {
    if (!getCodexThreadById(state.codex, id)) return false;
    state.codex.activeThreadId = id;
    state.codex.draft = getCodexThreadDraft(state.codex, id);
    return true;
  };
  const finishRun = async (run, answerText = '확인했습니다.') => {
    chat.handleNotification({
      method: 'item/completed',
      params: { threadId: run.conversationId, turnId: run.runId, item: { id: `item-${run.runId}`, type: 'agentMessage', text: answerText } },
    });
    chat.handleNotification({
      method: 'turn/completed',
      params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [] } },
    });
    await chat.queue;
    const target = state.codex.threads.find(item => item.conversationId === run.conversationId);
    if (target) {
      target.messages.push({ id: `ans-${run.runId}`, role: 'assistant', content: answerText, createdAt: Date.now() });
    }
  };

  let msgSeq = 0;
  const context = {
    state,
    protocol,
    ChatState,
    InputContext,
    AgentChatList,
    AgentProjects,
    AgentProjectRoute,
    AgentTalkStream,
    SELF_MEMBER: '나',
    document: { getElementById: () => null },
    agentProjectsOn: () => state.codex.agentListUi === true && state.codex.agentProjectsUi === true,
    agentProjects: () => projectsCtrl,
    agentHasProjects: id => (state.codex.agentListUi && state.codex.agentProjectsUi ? AgentProjects.entrustedTo(projectsCtrl.projects(), id) : []),
    agentRoomEmpty: thread => !thread?.messages?.length,
    codexAgentProfile: () => ({ id: jianId, name: '지안', lifecycle: 'active' }),
    roomEngineName: () => 'Codex',
    chatCardShowing: () => null,
    chatRoomProjectState: thread => roomDefaults.get(thread?.id) || null,
    chatRoomProjectSendBlock: thread => {
      const entry = roomDefaults.get(thread?.id) || null;
      if (!entry) return null;
      if (entry.status === 'loading' || entry.status === 'saving') return '이 방의 기본 프로젝트를 확인하는 중입니다.';
      return entry.status !== 'ready' || !['none', 'connected'].includes(entry.value?.status) ? '이 방의 기본 프로젝트를 확인할 수 없습니다.' : null;
    },
    getCodexThreadById,
    getActiveCodexThread,
    getCodexThreadDraft,
    updateThreadById,
    setActiveThread,
    threadBusy: () => false,
    emit: () => {},
    createCodexThread: (type, title, subtitle, opts = {}) => ({
      id: `room-created-${++createdSeq}`, type, title, subtitle,
      participants: opts.participants || ['나', 'Codex'],
      profileEnabled: opts.profileEnabled === true,
      agentProfileId: opts.agentProfileId || null,
      engineId: 'codex', createdAt: Date.now(), updatedAt: Date.now(),
      messages: [], inputSources: [], briefingInputs: [],
    }),
    fetchJson: async (pathname, init = {}) => {
      const parsed = init.body ? JSON.parse(init.body) : {};
      const res = await postChat(pathname, parsed);
      if (res.status >= 400) {
        const err = new Error(res.body?.error?.message || res.body?.error || 'request failed');
        err.status = res.status;
        err.code = res.body?.code || res.body?.error?.code || null;
        throw err;
      }
      return res.body;
    },
  };

  const exportsObj = vm.runInNewContext(
    `${routeHelpersSrc}
    ${firstRoomSrc}
    const bridge = {
      ${routeSendMethodSrc}
      setDraft(val, id = state.codex.activeThreadId) {
        state.codex.threadDrafts[id] = val;
        if (id === state.codex.activeThreadId) state.codex.draft = val;
      },
      captureManualSendOwner(id) {
        const t = getCodexThreadById(state.codex, id);
        return { threadId: id, binding: ChatState.clientThreadBinding(t), roomGeneration: state.codex.activityRoomGeneration, release() {} };
      },
      setRequestProjectTarget(id, target) { updateThreadById(id, cur => ({ ...cur, requestProjectTarget: target })); },
      createThread(type, opts = {}) {
        const th = createCodexThread(type, 'Codex', '', opts);
        state.codex.threads = [th, ...state.codex.threads];
        state.codex.activeThreadId = th.id;
        state.codex.threadDrafts[th.id] = '';
        return th;
      },
      async readRoomProjectDefault(id) {
        const res = await __readRoomDefault(id);
        return res;
      },
      async sendMessage(options = {}) {
        if (agentProjectsOn() && options.agentProjectRouteDone !== true && !options.heldAnswer && !options.memoAskReservation) {
          return this.agentProjectRouteSend(options);
        }
        return __dispatchRealSend(options);
      },
    };
    ({ bridge, agentFirstRooms, agentProjectManual, agentProjectChooser, agentProjectRouteMounts, agentProjectRouteFor, clearAgentProjectRouteDraft,
      agentProjectRoomSendBlock: typeof agentProjectRoomSendBlock === 'function' ? agentProjectRoomSendBlock : null,
      agentProjectNativeSendHeld: typeof agentProjectNativeSendHeld === 'function' ? agentProjectNativeSendHeld : null })`,
    {
      ...context,
      __readRoomDefault: async id => {
        const ws = await files.resolveProjectWorkspace({ ownerScope: 'owner', roomId: id });
        const entry = {
          status: 'ready',
          value: ws ? { roomId: id, status: 'connected', source: ws.source, project: { projectId: ws.projectId, rootId: ws.rootId, displayPath: ws.absolutePath } }
            : { roomId: id, status: 'none', source: null, project: null },
        };
        roomDefaults.set(id, entry);
        return entry.value;
      },
      __dispatchRealSend: async options => {
        const target = getActiveCodexThread(state.codex);
        const text = getCodexThreadDraft(state.codex, target.id);
        const reqId = `req-${++msgSeq}`;
        const body = {
          clientThreadId: target.id,
          ...(target.conversationId ? { conversationId: target.conversationId } : {}),
          requestId: reqId,
          profileId: target.agentProfileId,
          message: text,
          ...(options.noPlaceBoard ? {} : { boardId: options.boardId }),
        };
        const res = await postChat('/chat/send', body);
        if (res.status >= 400) {
          updateThreadById(target.id, cur => ({ ...cur, sendError: res.body?.code || res.body?.error || 'FAILED' }));
          return { accepted: false, status: 'failed', code: res.body?.code, error: res.body?.error };
        }
        const now = Date.now() + msgSeq;
        updateThreadById(target.id, cur => ({
          ...cur,
          conversationId: res.body.conversationId,
          updatedAt: now,
          messages: [...cur.messages, { id: `u-${reqId}`, role: 'user', content: text, requestId: reqId, createdAt: now }],
        }));
        state.codex.threadDrafts[target.id] = '';
        state.codex.draft = '';
        dispatched.push({ threadId: target.id, text, inputSources: [...(target.inputSources || [])], run: res.body, noPlaceBoard: Boolean(options.noPlaceBoard) });
        return { accepted: true, requestId: reqId, run: res.body };
      },
    },
  );

  return {
    base, panelDir, wiringDir, files, store, jianId, codexCalls, state, dispatched, roomDefaults,
    projectsCtrl, fileCall, postChat, finishRun, ...exportsObj,
  };
}

test('full 3.3 send routing: hold on first message with 2 projects, route to project room, switch by text/card, verbal re-ask keeps earlier answer, multiple names ask, and 프로젝트 없이 stays read-only', async (t) => {
  const r = await createRig(t);
  // Entrust two foldered projects tied to two Boards.
  await r.fileCall('attachProject', { boardId: 'b-sky', selectionId: 'panel', title: '하늘테크 제어반' });
  await r.fileCall('attachProject', { boardId: 'b-sea', selectionId: 'wiring', title: '바다산업 배선' });
  const listed0 = await r.fileCall('listProjects');
  const skyProj = listed0.projects.find(p => p.title === '하늘테크 제어반');
  const seaProj = listed0.projects.find(p => p.title === '바다산업 배선');
  await r.fileCall('entrustProject', { agentId: r.jianId, projectId: skyProj.projectId });
  await r.fileCall('entrustProject', { agentId: r.jianId, projectId: seaProj.projectId });
  await r.projectsCtrl.read();

  // 1) First message with 2 entrusted projects: Send holds, draft stays untouched, chooser opens!
  r.bridge.setDraft('납기 정리해 줘', 'room-first');
  const heldFirst = await r.bridge.sendMessage();
  assert.equal(heldFirst, undefined, 'must not send before user chooses');
  assert.equal(r.codexCalls.length, 0);
  assert.equal(r.state.codex.threadDrafts['room-first'], '납기 정리해 줘', 'typed draft stays intact');
  assert.equal(r.agentProjectChooser.get('room-first')?.mode, 'send');
  assert.deepEqual(
    new Set(r.agentProjectChooser.get('room-first')?.candidates.map(p => p.projectId)),
    new Set([skyProj.projectId, seaProj.projectId]),
  );

  // 2) User chooses 바다산업 배선 -> routes to '지안 · 바다산업 배선' room bound to wiringDir!
  r.agentProjectManual.set('room-first', { kind: 'project', projectId: seaProj.projectId });
  const sent1 = await r.bridge.sendMessage();
  assert.equal(sent1.accepted, true);
  assert.equal(r.dispatched.length, 1);
  const seaRoomId = r.dispatched[0].threadId;
  const seaRoom = r.state.codex.threads.find(item => item.id === seaRoomId);
  assert.equal(seaRoom.title, '지안 · 바다산업 배선');
  assert.equal(seaRoom.project.projectId, seaProj.projectId);
  assert.equal(r.codexCalls.find(c => c.method === 'thread/start').params.cwd, r.wiringDir);
  await r.finishRun(sent1.run, '바다산업 배선 납기는 1월 15일이에요.');

  // 3) Continuing in 바다산업 배선 (Step 5) stays in the exact same room.
  r.bridge.setDraft('설치비도 들어 있어?', seaRoomId);
  const sent2 = await r.bridge.sendMessage();
  assert.equal(sent2.accepted, true, JSON.stringify(sent2));
  assert.equal(r.dispatched.at(-1).threadId, seaRoomId);
  await r.finishRun(sent2.run, '네, 52만 원이 들어 있어요.');

  // 4) Verbal correction ('그거 말고 하늘테크') -> re-asks '설치비도 들어 있어?' in 하늘테크 제어반,
  //    WITHOUT deleting 바다산업 배선's earlier question or answer!
  r.bridge.setDraft('그거 말고 하늘테크', seaRoomId);
  const reask1 = await r.bridge.sendMessage();
  assert.equal(reask1.accepted, true);
  const skyRoomId = r.dispatched.at(-1).threadId;
  assert.notEqual(skyRoomId, seaRoomId);
  assert.equal(r.dispatched.at(-1).text, '설치비도 들어 있어?', 're-asked the immediately preceding question');
  assert.equal(r.state.codex.threadDrafts[seaRoomId], '', 'correction text cleared from composer');
  const seaRoomAfter = r.state.codex.threads.find(item => item.id === seaRoomId);
  assert.ok(seaRoomAfter.messages.some(m => m.content === '네, 52만 원이 들어 있어요.'), 'earlier answer is NOT deleted');
  const skyStart = r.codexCalls.filter(c => c.method === 'thread/start').at(-1);
  assert.equal(skyStart.params.cwd, r.panelDir, 're-asked in 하늘테크 제어반 folder');
  await r.finishRun(reask1.run, '하늘테크 제어반은 설치비 120만 원이에요.');

  // 5) Verbal correction back ('이건 바다산업 건이야') -> re-asks in 바다산업 배선, keeping 하늘테크 answer!
  r.bridge.setDraft('이건 바다산업 건이야', skyRoomId);
  const reask2 = await r.bridge.sendMessage();
  assert.equal(reask2.accepted, true);
  assert.equal(r.dispatched.at(-1).threadId, seaRoomId);
  assert.equal(r.dispatched.at(-1).text, '설치비도 들어 있어?');
  const skyRoomAfter = r.state.codex.threads.find(item => item.id === skyRoomId);
  assert.ok(skyRoomAfter.messages.some(m => m.content === '하늘테크 제어반은 설치비 120만 원이에요.'), 'sky answer kept');
  await r.finishRun(reask2.run, '다시 확인했어요.');

  // 6) Two project names in one message -> holds send & opens chooser with both projects, draft intact!
  r.bridge.setDraft('하늘테크랑 바다산업 둘 다 납기 정리해 줘', seaRoomId);
  const multiHeld = await r.bridge.sendMessage();
  assert.equal(multiHeld, undefined);
  assert.equal(r.state.codex.threadDrafts[seaRoomId], '하늘테크랑 바다산업 둘 다 납기 정리해 줘');
  assert.equal(r.agentProjectChooser.get(seaRoomId)?.mode, 'send');
  assert.deepEqual(
    new Set(r.agentProjectChooser.get(seaRoomId)?.candidates.map(p => p.projectId)),
    new Set([skyProj.projectId, seaProj.projectId]),
  );
  r.clearAgentProjectRouteDraft(seaRoomId);

  // 7) Attached card on 하늘테크 제어반 Board routes from seaRoom to skyRoom (moving the card along)!
  r.state.codex.threads = r.state.codex.threads.map(th => (
    th.id === seaRoomId ? { ...th, inputSources: [{ id: 'card-1', kind: 'browser', label: '하늘테크 견적서', sourceRef: { boardId: 'b-sky' } }] } : th
  ));
  r.bridge.setDraft('이 표 정리해 줘', seaRoomId);
  const cardSent = await r.bridge.sendMessage();
  assert.equal(cardSent.accepted, true);
  assert.equal(r.dispatched.at(-1).threadId, skyRoomId);
  assert.equal(r.dispatched.at(-1).inputSources[0]?.id, 'card-1');
  await r.finishRun(cardSent.run, '표 정리했습니다.');

  // 8) '프로젝트 없이' from skyRoom MUST NOT run in skyRoom's folder; runs read-only with shell off in a clean non-project room!
  r.agentProjectManual.set(skyRoomId, { kind: 'none' });
  r.bridge.setDraft('오늘 뭐부터 할까?', skyRoomId);
  const noProjSent = await r.bridge.sendMessage();
  assert.equal(noProjSent.accepted, true);
  const plainRoomId = r.dispatched.at(-1).threadId;
  assert.notEqual(plainRoomId, skyRoomId);
  assert.notEqual(plainRoomId, seaRoomId);
  const plainStart = r.codexCalls.filter(c => c.method === 'thread/start').at(-1);
  assert.notEqual(plainStart.params.cwd, r.panelDir);
  assert.notEqual(plainStart.params.cwd, r.wiringDir);
  assert.equal(plainStart.params.sandbox, 'read-only', 'never modifies files without knowing the project');
  assert.equal(plainStart.params.config?.features?.shell_tool, false);
  await r.finishRun(noProjSent.run, '오전에 견적 비교부터 하세요.');
});

test('most recent room for a project is reused, folder errors preserve draft, and switch OFF sends unchanged', async (t) => {
  const r = await createRig(t);
  const sea = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();

  // Seed two historical rooms for (jian, sea) -> store.findAgentProjectRoom must pick the newer one.
  r.store.createConversation({ clientThreadId: 'sea-old', title: '지안 · 바다산업 배선', createdAt: 100 });
  r.store.setRoomAgent({ clientThreadId: 'sea-old', profileId: r.jianId, revision: 1, ts: 100 });
  r.store.setRoomProject({ clientThreadId: 'sea-old', projectId: sea.projectId, title: '바다산업 배선', ts: 100 });
  r.store.createConversation({ clientThreadId: 'sea-new', title: '지안 · 바다산업 배선', createdAt: 500 });
  r.store.setRoomAgent({ clientThreadId: 'sea-new', profileId: r.jianId, revision: 1, ts: 500 });
  r.store.setRoomProject({ clientThreadId: 'sea-new', projectId: sea.projectId, title: '바다산업 배선', ts: 500 });

  r.bridge.setDraft('바다산업 배선 확인해 줘', 'room-first');
  const sent = await r.bridge.sendMessage();
  assert.equal(sent.accepted, true);
  assert.equal(r.dispatched.at(-1).threadId, 'sea-new', 'routes to the most recent room for that project');
  await r.finishRun(sent.run, '확인했습니다.');

  // Folder disappears on disk -> refuses cleanly with Korean error and leaves draft intact!
  await fsp.rm(r.wiringDir, { recursive: true, force: true });
  r.bridge.setDraft('다시 확인해 줘', 'sea-new');
  const failed = await r.bridge.sendMessage();
  assert.equal(failed.accepted, false);
  assert.equal(r.state.codex.threadDrafts['sea-new'], '다시 확인해 줘', 'draft kept on folder error');
  assert.match(r.state.codex.threads.find(item => item.id === 'sea-new').sendError, /프로젝트 폴더를 다시 선택/);

  // Folderless (name-only) project routes cleanly to its own room and stays read-only with shell off.
  const hanbit = await r.fileCall('entrustProject', { agentId: r.jianId, title: '한빛전기 납품' });
  await r.projectsCtrl.read();
  r.bridge.setDraft('한빛전기 납품 일정 정리해 줘', 'sea-new');
  const folderlessSent = await r.bridge.sendMessage();
  assert.equal(folderlessSent.accepted, true);
  const hanbitRoomId = r.dispatched.at(-1).threadId;
  assert.notEqual(hanbitRoomId, 'sea-new');
  const hanbitRoom = r.state.codex.threads.find(item => item.id === hanbitRoomId);
  assert.equal(hanbitRoom.title, '지안 · 한빛전기 납품');
  assert.equal(hanbitRoom.project.projectId, hanbit.projectId);
  const hanbitStart = r.codexCalls.filter(c => c.method === 'thread/start').at(-1);
  assert.equal(hanbitStart.params.sandbox, 'read-only', 'folderless project cannot edit files');
  assert.equal(hanbitStart.params.config?.features?.shell_tool, false);
  await r.finishRun(folderlessSent.run, '정리했습니다.');

  // Withdrawn project refuses cleanly while keeping the written draft intact.
  await r.fileCall('withdrawProject', { agentId: r.jianId, projectId: hanbit.projectId });
  // Client cache still stale until refresh -> backend rejects with PROJECT_WITHDRAWN.
  r.bridge.setDraft('한빛전기 일정 다시 봐 줘', hanbitRoomId);
  const withdrawnRes = await r.bridge.sendMessage();
  assert.equal(withdrawnRes.accepted, false);
  assert.equal(r.state.codex.threadDrafts[hanbitRoomId], '한빛전기 일정 다시 봐 줘', 'draft kept on withdrawn error');
  assert.match(r.state.codex.threads.find(item => item.id === hanbitRoomId).sendError, /거둔 프로젝트/);

  // Switch OFF: bypasses project routing completely and sends directly in room-first.
  const off = await createRig(t, { agentProjectsUi: false });
  off.bridge.setDraft('그냥 질문', 'room-first');
  const direct = await off.bridge.sendMessage();
  assert.equal(direct.accepted, true);
  assert.equal(off.dispatched[0].threadId, 'room-first');
});

test('past-talk selection: nameless follow-up continues the bottom-most visible stream project instead of the hidden older selected room', async (t) => {
  const r = await createRig(t);
  const sky = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const sea = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();

  // First talk in 하늘테크 제어반 (older), then talk in 바다산업 배선 (newer -> bottom of unified stream).
  r.bridge.setDraft('하늘테크 제어반 견적 확인해 줘', 'room-first');
  const sentSky = await r.bridge.sendMessage();
  assert.equal(sentSky.accepted, true);
  const skyRoomId = r.dispatched.at(-1).threadId;
  await r.finishRun(sentSky.run, '하늘테크 제어반 견적 확인했어요.');

  r.bridge.setDraft('바다산업 배선 설치비 포함이야?', skyRoomId);
  const sentSea = await r.bridge.sendMessage();
  assert.equal(sentSea.accepted, true);
  const seaRoomId = r.dispatched.at(-1).threadId;
  assert.notEqual(seaRoomId, skyRoomId);
  await r.finishRun(sentSea.run, '바다산업 배선은 설치비 포함이에요.');

  // Simulate opening the older room (하늘테크 제어반) via '지난 대화'.
  // In the unified stream, 바다산업 배선 still stands at the bottom right above the composer.
  r.state.codex.activeThreadId = skyRoomId;
  const route = r.agentProjectRouteFor(r.state.codex.threads.find(th => th.id === skyRoomId), '설치 날짜 잡혀 있어?');
  assert.equal(route.status, 'resolved');
  assert.equal(route.project?.projectId, sea.projectId, 'nameless follow-up must target bottom-most room project (바다산업 배선)');

  r.bridge.setDraft('설치 날짜 잡혀 있어?', skyRoomId);
  const followUp = await r.bridge.sendMessage();
  assert.equal(followUp.accepted, true);
  assert.equal(r.dispatched.at(-1).threadId, seaRoomId, 'dispatched to 바다산업 배선, not hidden older 하늘테크 제어반');
  assert.equal(r.state.codex.activeThreadId, seaRoomId);
  await r.finishRun(followUp.run, '1월 15일로 잡혀 있어요.');
});

test('the line between two rooms of the talk says what the Agent really got with the next message', async (t) => {
  const r = await createRig(t), carried = () => JSON.stringify(r.codexCalls.filter(call => call.method === 'turn/start').at(-1).params).includes('egdesk-other-project-talk');
  const send = async (words, answer) => {
    r.bridge.setDraft(words, r.state.codex.activeThreadId);
    const sent = await r.bridge.sendMessage(), got = carried();
    assert.equal(sent.accepted, true);
    await r.finishRun(sent.run, answer);
    return got;
  };
  const last = () => AgentTalkStream.composeAgentStream({
    threads: r.state.codex.threads, agentId: r.jianId, activeThreadId: r.state.codex.activeThreadId, loadedRoomIds: new Set(r.state.codex.threads.map(room => room.id)),
  }).entries.filter(entry => entry.kind === 'room-boundary').at(-1).text;

  assert.equal(await send('오늘 일정 알려 줘', '오후에 회의가 있어요.'), false);
  await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read({ force: true });

  // From an ordinary room into a project: nothing goes over.
  assert.equal(await send('하늘테크 제어반 견적 알려 줘', '120만 원이에요.'), false);
  assert.equal(last(), '이전 대화 내용은 자동으로 옮겨지지 않습니다');
  // From one project into another, and from there into '프로젝트 없이': the last words go along.
  assert.equal(await send('바다산업 배선 설치비 알려 줘', '52만 원이에요.'), true);
  assert.equal(last(), '파일·허락은 따로이고, 최근 말 몇 마디만 이어집니다');
  r.agentProjectManual.set(r.state.codex.activeThreadId, { kind: 'none' });
  assert.equal(await send('오늘 뭐부터 할까?', '견적부터 보시죠.'), true);
  assert.equal(last(), '파일·허락은 따로이고, 최근 말 몇 마디만 이어집니다');
  // 바다산업 → 프로젝트 없이 → 하늘테크: the ordinary room in between does not keep the words about 바다산업 back.
  assert.equal(await send('하늘테크 제어반 납기 알려 줘', '3주예요.'), true);
  assert.equal(last(), '파일·허락은 따로이고, 최근 말 몇 마디만 이어집니다');
  // 하늘테크 → 프로젝트 없이 → 하늘테크: nothing of another project was said since.
  r.agentProjectManual.set(r.state.codex.activeThreadId, { kind: 'none' });
  assert.equal(await send('점심은 뭐가 좋을까?', '국수 어떠세요?'), true);
  assert.equal(await send('하늘테크 제어반 보증 기간은?', '1년이에요.'), false);
  assert.equal(last(), '이전 대화 내용은 자동으로 옮겨지지 않습니다');
});

test('withdrawing a project and then naming it in the composer blocks sending instead of routing to the remaining entrusted folder', async (t) => {
  const r = await createRig(t);
  const sky = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const sea = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();

  // Start in 바다산업 배선.
  r.bridge.setDraft('바다산업 배선 설치비 확인해 줘', 'room-first');
  const sentSea = await r.bridge.sendMessage();
  assert.equal(sentSea.accepted, true);
  const seaRoomId = r.dispatched.at(-1).threadId;
  await r.finishRun(sentSea.run, '52만 원입니다.');

  // Withdraw 하늘테크 제어반 and refresh project list (just like EGDeskAgentProjects.withdraw does).
  await r.fileCall('withdrawProject', { agentId: r.jianId, projectId: sky.projectId });
  await r.projectsCtrl.read();

  const callsBefore = r.codexCalls.length;
  const dispatchedBefore = r.dispatched.length;
  const draft = '하늘테크 제어반 견적서 수정해 줘';
  const route = r.agentProjectRouteFor(r.state.codex.threads.find(th => th.id === seaRoomId), draft);
  assert.equal(route.status, 'withdrawn');
  assert.equal(route.project?.projectId, sky.projectId);

  r.bridge.setDraft(draft, seaRoomId);
  const blocked = await r.bridge.sendMessage();
  assert.equal(blocked.accepted, false);
  assert.equal(blocked.code, 'PROJECT_WITHDRAWN');
  assert.equal(r.dispatched.length, dispatchedBefore, 'must NEVER dispatch into 바다산업 배선 folder');
  assert.equal(r.codexCalls.length, callsBefore, 'must NEVER start or resume any Codex turn');
  assert.equal(r.state.codex.threadDrafts[seaRoomId], draft, 'written draft must remain intact');
  assert.match(r.state.codex.threads.find(th => th.id === seaRoomId).sendError, /거둔 프로젝트/);

  // Where the composer of this room stands, its line above says the same: the talk does not say it a second time. Nothing goes out either way.
  r.agentProjectRouteMounts.add({ threadId: seaRoomId, connected: () => true, closeChooser() {}, paintNow() {}, repaintIfIdle() {} });
  const again = await r.bridge.sendMessage();
  assert.deepEqual([again.accepted, again.code], [false, 'PROJECT_WITHDRAWN']);
  assert.equal(r.state.codex.threads.find(th => th.id === seaRoomId).sendError, null);
  assert.equal(r.dispatched.length, dispatchedBefore);
  assert.equal(r.state.codex.threadDrafts[seaRoomId], draft);
});

test('nameless follow-up after withdrawing the bottom-most project blocks instead of silently routing to the sole remaining entrusted project', async (t) => {
  const r = await createRig(t);
  const sky = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const sea = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();

  // First talk in 바다산업 배선, then in 하늘테크 제어반 so 하늘테크 제어반 sits at the bottom of the stream.
  r.bridge.setDraft('바다산업 배선 설치비 확인해 줘', 'room-first');
  const sentSea = await r.bridge.sendMessage();
  assert.equal(sentSea.accepted, true);
  const seaRoomId = r.dispatched.at(-1).threadId;
  await r.finishRun(sentSea.run, '52만 원입니다.');

  r.bridge.setDraft('하늘테크 제어반 견적 확인해 줘', seaRoomId);
  const sentSky = await r.bridge.sendMessage();
  assert.equal(sentSky.accepted, true);
  const skyRoomId = r.dispatched.at(-1).threadId;
  await r.finishRun(sentSky.run, '하늘테크 제어반은 120만 원입니다.');

  // Withdraw 하늘테크 제어반 so only 바다산업 배선 remains entrusted.
  await r.fileCall('withdrawProject', { agentId: r.jianId, projectId: sky.projectId });
  await r.projectsCtrl.read();

  const callsBefore = r.codexCalls.length;
  const dispatchedBefore = r.dispatched.length;
  const followUpDraft = '설치 날짜 잡혀 있어?';
  const route = r.agentProjectRouteFor(r.state.codex.threads.find(th => th.id === skyRoomId), followUpDraft);
  assert.equal(route.status, 'withdrawn');
  assert.equal(route.project?.projectId, sky.projectId);
  assert.equal(route.showLine, true);

  r.bridge.setDraft(followUpDraft, skyRoomId);
  const blocked = await r.bridge.sendMessage();
  assert.equal(blocked.accepted, false);
  assert.equal(blocked.code, 'PROJECT_WITHDRAWN');
  assert.equal(r.dispatched.length, dispatchedBefore, 'must NEVER silently route to sole remaining 바다산업 배선');
  assert.equal(r.codexCalls.length, callsBefore, 'must NEVER start or resume any Codex turn');
  assert.equal(r.state.codex.threadDrafts[skyRoomId], followUpDraft, 'draft must stay intact');
  assert.match(r.state.codex.threads.find(th => th.id === skyRoomId).sendError, /거둔 프로젝트/);

  // Explicit manual choice ('바꾸기' -> 바다산업 배선) unblocks and sends to 바다산업 배선.
  r.agentProjectManual.set(skyRoomId, { kind: 'project', projectId: sea.projectId });
  const sentManual = await r.bridge.sendMessage();
  assert.equal(sentManual.accepted, true);
  assert.equal(r.dispatched.at(-1).threadId, seaRoomId);
  await r.finishRun(sentManual.run, '1월 15일입니다.');
});

test('cross-room dispatch failure restores the user draft instead of leaving stale/empty text or hiding it in the previous room', async (t) => {
  const r = await createRig(t);
  const sky = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const sea = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();

  r.bridge.setDraft('바다산업 배선 납기 알려 줘', 'room-first');
  const sentSea = await r.bridge.sendMessage();
  assert.equal(sentSea.accepted, true);
  const seaRoomId = r.dispatched.at(-1).threadId;
  await r.finishRun(sentSea.run, '1월 15일입니다.');

  // Simulate sendMessage failing when verbally re-asking in 하늘테크 제어반 ('그거 말고 하늘테크').
  const origSend = r.bridge.sendMessage;
  r.bridge.sendMessage = async function (opts = {}) {
    if (opts.agentProjectRouteDone === true) return { accepted: false, status: 'failed' };
    return origSend.call(this, opts);
  };
  r.bridge.setDraft('그거 말고 하늘테크', seaRoomId);
  const failedReask = await r.bridge.sendMessage();
  assert.equal(failedReask.accepted, false);
  const activeId = r.state.codex.activeThreadId;
  assert.equal(r.state.codex.threadDrafts[activeId], '그거 말고 하늘테크', 'failed verbal re-ask must restore what user typed instead of previous question text');
  assert.equal(r.state.codex.draft, '그거 말고 하늘테크');

  // Also when a non-reask cross-room send fails with an empty target draft, the user's draft stays visible in the active composer.
  r.bridge.setDraft('하늘테크 제어반 설치비 알려 줘', seaRoomId);
  r.state.codex.activeThreadId = seaRoomId;
  r.bridge.sendMessage = async function (opts = {}) {
    if (opts.agentProjectRouteDone === true) {
      // Suppose the inner send cleared or failed before returning.
      this.setDraft('', r.state.codex.activeThreadId);
      return undefined;
    }
    return origSend.call(this, opts);
  };
  await r.bridge.sendMessage();
  assert.equal(r.state.codex.threadDrafts[r.state.codex.activeThreadId], '하늘테크 제어반 설치비 알려 줘');
  assert.equal(r.state.codex.draft, '하늘테크 제어반 설치비 알려 줘');
});

test('a message refused in another project\'s room goes back to where it was written, and what was being written in that room stays there', async (t) => {
  const r = await createRig(t);
  await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();
  const codex = r.state.codex, room = id => codex.threads.find(item => item.id === id), send = r.bridge.sendMessage;
  for (const words of ['바다산업 배선 납기 알려 줘', '하늘테크 제어반 견적 알려 줘']) {
    r.bridge.setDraft(words, codex.activeThreadId);
    const sent = await r.bridge.sendMessage();
    assert.equal(sent.accepted, true);
    await r.finishRun(sent.run, '확인했어요.');
  }
  const [sea, sky] = r.dispatched.map(item => item.threadId), WHY = '실행 프로젝트 연결이 바뀌었거나 사용할 수 없습니다.';
  const file = (id, label) => ({ id, kind: 'file', label, sourceRef: { fileId: id, viewId: `card-${id}` } });
  const labels = id => (room(id).inputSources || []).map(source => source.label);
  // What the real send leaves behind: refused, the words and what was attached are in that room again with the reason; stopped before it went, they never left; or it broke off.
  const endings = {
    refused(target) { codex.threads = codex.threads.map(item => (item.id === target ? { ...item, sendError: WHY } : item)); return { accepted: false, status: 'failed' }; },
    stopped() { return undefined; },
    emptied(target) { this.setDraft('', target); return { accepted: false, status: 'failed' }; },
    broken() { throw new Error('연결이 끊겼습니다.'); },
  };
  const press = async (words, how, { meanwhile = () => {}, pick = null } = {}) => {
    codex.threads = codex.threads.map(item => ({ ...item, sendError: null, inputSources: item.id === sea ? [file('f-new', '납기표')] : item.id === sky ? [file('f-old', '계산서')] : [] }));
    codex.activeThreadId = sea; codex.hudView = 'conversation';
    r.bridge.setDraft('세금계산서 날짜도 적어 줘', sky);
    r.bridge.setDraft(words, sea);
    if (pick) r.agentProjectManual.set(sea, pick);
    let went = null;
    r.bridge.sendMessage = async function (opts = {}) {
      if (opts.agentProjectRouteDone !== true) return send.call(this, opts);
      went = [codex.activeThreadId, codex.threadDrafts[codex.activeThreadId]];
      meanwhile();
      return endings[how].call(this, sky);
    };
    try { await r.bridge.sendMessage(); } catch (error) { if (how !== 'broken') throw error; } finally { r.bridge.sendMessage = send; }
    return went;
  };

  for (const how of Object.keys(endings)) {
    assert.deepEqual(await press('하늘테크 제어반 설치비 알려 줘', how), [sky, '하늘테크 제어반 설치비 알려 줘'], how);
    assert.equal(codex.activeThreadId, sea, how);
    assert.deepEqual([codex.threadDrafts[sea], codex.draft, codex.threadDrafts[sky]], ['하늘테크 제어반 설치비 알려 줘', '하늘테크 제어반 설치비 알려 줘', '세금계산서 날짜도 적어 줘'], how);
    assert.deepEqual([labels(sea), labels(sky)], [['납기표'], ['계산서']], `${how}: what was attached goes with its own words`);
    assert.deepEqual([room(sea).sendError, room(sky).sendError], [how === 'refused' ? WHY : null, null], `${how}: the reason is said where the words are`);
  }
  // Corrected in words, it is what the person wrote that comes back, not the question that was asked again.
  await press('그거 말고 하늘테크', 'refused');
  assert.deepEqual([codex.activeThreadId, codex.threadDrafts[sea], codex.threadDrafts[sky]], [sea, '그거 말고 하늘테크', '세금계산서 날짜도 적어 줘']);
  // A project picked for these words is still picked for them: sent once more they do not go to the project of the room they stand in.
  const skyProject = room(sky).project.projectId;
  await press('설치비 알려 줘', 'refused', { pick: { kind: 'project', projectId: skyProject } });
  assert.equal(codex.threadDrafts[sea], '설치비 알려 줘');
  assert.equal(r.agentProjectRouteFor(room(sea), '설치비 알려 줘').project.projectId, skyProject);
  // Typed on while it was on its way: that stays under the words it was typed after.
  await press('하늘테크 제어반 설치비 알려 줘', 'refused', { meanwhile: () => r.bridge.setDraft('하늘테크 제어반 설치비 알려 줘\n부가세도', sky) });
  assert.deepEqual([codex.threadDrafts[sea], codex.threadDrafts[sky]], ['하늘테크 제어반 설치비 알려 줘\n부가세도', '세금계산서 날짜도 적어 줘']);
  // Gone on to another talk meanwhile, the person is not taken away from it.
  await press('하늘테크 제어반 설치비 알려 줘', 'refused', { meanwhile: () => { codex.activeThreadId = 'room-first'; codex.draft = ''; } });
  assert.deepEqual([codex.activeThreadId, codex.draft, codex.threadDrafts[sea], codex.threadDrafts[sky]], ['room-first', '', '하늘테크 제어반 설치비 알려 줘', '세금계산서 날짜도 적어 줘']);

  // Sent again from there, it goes; what was being written in the other room is still there after it.
  codex.activeThreadId = sea; r.bridge.setDraft('하늘테크 제어반 설치비 알려 줘', sea);
  const again = await r.bridge.sendMessage();
  assert.equal(again.accepted, true);
  assert.deepEqual([r.dispatched.at(-1).threadId, r.dispatched.at(-1).text], [sky, '하늘테크 제어반 설치비 알려 줘']);
  assert.deepEqual([codex.activeThreadId, codex.threadDrafts[sky], codex.threadDrafts[sea]], [sky, '세금계산서 날짜도 적어 줘', '']);
});

test('words without a project name, refused in the room of the project picked for them, go to that project when they are sent again', async (t) => {
  const r = await createRig(t);
  await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();
  const codex = r.state.codex, room = id => codex.threads.find(item => item.id === id), send = r.bridge.sendMessage;
  for (const words of ['하늘테크 제어반 견적 알려 줘', '바다산업 배선 납기 알려 줘']) {
    r.bridge.setDraft(words, codex.activeThreadId);
    const sent = await r.bridge.sendMessage();
    assert.equal(sent.accepted, true);
    await r.finishRun(sent.run, '확인했어요.');
  }
  // The last answer in the talk is of 바다산업 배선: words that name no project go there.
  const [sky, sea] = r.dispatched.map(item => item.threadId), pickOf = id => ({ kind: 'project', projectId: room(id).project.projectId });
  const WORDS = '설치비 알려 줘';
  // Nothing of the refused message stays in the talk.
  const endings = {
    refused() { return { accepted: false, status: 'failed' }; },
    stopped() { return undefined; },
    emptied() { this.setDraft('', codex.activeThreadId); return { accepted: false, status: 'failed' }; },
    broken() { throw new Error('연결이 끊겼습니다.'); },
  };
  const press = async (how, meanwhile = () => {}) => {
    r.bridge.sendMessage = async function (opts = {}) {
      if (opts.agentProjectRouteDone !== true) return send.call(this, opts);
      meanwhile();
      return endings[how].call(this);
    };
    try { return await r.bridge.sendMessage(); } catch (error) { if (how !== 'broken') throw error; } finally { r.bridge.sendMessage = send; }
  };
  const write = (words, { at = sea, pick = null, there = null } = {}) => {
    r.agentProjectManual.clear();
    codex.activeThreadId = at; codex.hudView = 'conversation';
    r.bridge.setDraft('', sky); r.bridge.setDraft('', sea); r.bridge.setDraft(words, at);
    if (pick) r.agentProjectManual.set(at, pick);
    if (there) r.agentProjectManual.set(sky, there);
  };
  const goesTo = () => { const route = r.agentProjectRouteFor(room(codex.activeThreadId), codex.draft); return route.status === 'none' ? null : route.project?.projectId; };

  for (const how of Object.keys(endings)) {
    write(WORDS, { pick: pickOf(sky) });
    await press(how);
    assert.deepEqual([codex.activeThreadId, codex.draft], [sky, WORDS], how);
    assert.equal(goesTo(), pickOf(sky).projectId, `${how}: sent again, they go where they were meant to`);
    if (how === 'emptied') continue;
    await press(how); // and refused once more there, in the room they stand in now
    assert.deepEqual([codex.activeThreadId, codex.draft], [sky, WORDS], how);
    assert.equal(goesTo(), pickOf(sky).projectId, `${how}: also after the second time`);
  }
  // The pick is for those words: where they are gone it does not wait for the next ones.
  await press('emptied');
  assert.deepEqual([codex.activeThreadId, codex.draft, r.agentProjectManual.has(sky)], [sky, '', false]);
  write(WORDS, { pick: pickOf(sky) });
  await press('refused');
  const before = r.dispatched.length, again = await r.bridge.sendMessage();
  assert.equal(again.accepted, true);
  assert.deepEqual(r.dispatched.slice(before).map(item => [item.threadId, item.text]), [[sky, WORDS]]);
  assert.equal(r.agentProjectManual.has(sky), false, 'once they are out, the pick is spent');
  await r.finishRun(again.run, '120만 원이에요.');
  r.bridge.setDraft('바다산업 배선 납기 다시 알려 줘', sky);
  await r.finishRun((await r.bridge.sendMessage()).run, '1월 15일이에요.');

  // Words that may have gone out are not in the composer again, and neither is their pick.
  write(WORDS, { pick: pickOf(sky) });
  endings.unconfirmed = function () { this.setDraft('', codex.activeThreadId); return { accepted: false, status: 'unconfirmed' }; };
  await press('unconfirmed');
  assert.deepEqual([codex.activeThreadId, codex.draft, r.agentProjectManual.has(sky)], [sky, '', false]);
  // The words name the project themselves; another one picked in that room before, for nothing that is written there, does not take them away.
  write('하늘테크 제어반 설치비 알려 줘', { there: pickOf(sea) });
  await press('refused');
  assert.deepEqual([codex.activeThreadId, goesTo()], [sky, pickOf(sky).projectId]);
  // Picked anew while they were on their way: the newer pick stands.
  write(WORDS, { pick: pickOf(sky) });
  await press('refused', () => r.agentProjectManual.set(sky, { kind: 'none' }));
  assert.equal(goesTo(), null);
  // '프로젝트 없이' is a pick like any other: refused in the talk without a project, the words do not go to the project of the last answer.
  write('오늘 뭐부터 할까?', { pick: { kind: 'none' } });
  await press('refused');
  assert.equal([sky, sea].includes(codex.activeThreadId), false);
  assert.deepEqual([codex.draft, goesTo()], ['오늘 뭐부터 할까?', null]);
});

test('what waits attached in another project\'s room does not go out with words sent there from this one, and waits there still after them', async (t) => {
  const r = await createRig(t);
  await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();
  const codex = r.state.codex, room = id => codex.threads.find(item => item.id === id), send = r.bridge.sendMessage;
  for (const words of ['하늘테크 제어반 견적 알려 줘', '바다산업 배선 납기 알려 줘']) {
    r.bridge.setDraft(words, codex.activeThreadId);
    const sent = await r.bridge.sendMessage();
    assert.equal(sent.accepted, true);
    await r.finishRun(sent.run, '확인했어요.');
  }
  const [sky, sea] = r.dispatched.map(item => item.threadId), WORDS = '하늘테크 제어반 설치비 알려 줘', WHY = '실행 프로젝트 연결이 바뀌었거나 사용할 수 없습니다.';
  const file = (id, label, fileId = id) => ({ id, kind: 'file', label, sourceRef: { fileId, viewId: `card-${fileId}` } });
  const page = (id, label) => ({ id, kind: 'browser', label, selectedByUser: true, browserToolPermission: 'interact', sourceRef: { viewId: `card-${id}`, uri: 'https://example.test/' } });
  const note = id => ({ sourceId: id, snapshotId: `snap-${id}`, kind: 'briefing' });
  const ids = id => Array.from(room(id).inputSources || [], source => source.id), notes = id => Array.from(room(id).briefingInputs || [], reference => reference.sourceId);
  // As the real send does it: what went leaves the composer, and what was refused stays or comes back there.
  let went = null;
  const spend = () => { codex.threads = codex.threads.map(item => (item.id === sky ? ChatState.withoutSentInputs(item, went.draft, inputs => inputs.filter(input => input.kind === 'browser')) : item)); };
  const endings = {
    accepted() { spend(); this.setDraft('', sky); return { accepted: true }; },
    unconfirmed() { spend(); this.setDraft('', sky); return { accepted: false, status: 'unconfirmed' }; },
    refused() { codex.threads = codex.threads.map(item => (item.id === sky ? { ...item, sendError: WHY } : item)); return { accepted: false, status: 'failed' }; },
    stopped() { return undefined; },
    broken() { throw new Error('연결이 끊겼습니다.'); },
  };
  const press = async (how, { words = WORDS, there = '', attached = [file('f-new', '납기표')], waiting = [file('f-old', '계산서'), page('p-old', '세금계산서 화면')], meanwhile = () => {} } = {}) => {
    codex.threads = codex.threads.map(item => ({ ...item, sendError: null, briefingInputs: item.id === sky ? [note('b-old')] : [],
      inputSources: item.id === sea ? attached : item.id === sky ? waiting : [] }));
    codex.activeThreadId = sea; codex.hudView = 'conversation';
    r.bridge.setDraft(there, sky); r.bridge.setDraft(words, sea);
    went = null;
    r.bridge.sendMessage = async function (opts = {}) {
      if (opts.agentProjectRouteDone !== true) return send.call(this, opts);
      went = { room: codex.activeThreadId, ids: ids(codex.activeThreadId), notes: notes(codex.activeThreadId), draft: ChatState.snapshotChatDraft(room(codex.activeThreadId), codex.draft) };
      meanwhile();
      return endings[how].call(this);
    };
    try { await r.bridge.sendMessage(); } catch (error) { if (how !== 'broken') throw error; } finally { r.bridge.sendMessage = send; }
    return [went.room, went.ids, went.notes];
  };

  for (const there of ['', '세금계산서 날짜도 적어 줘']) for (const how of Object.keys(endings)) {
    const said = `${how}, ${there ? 'with' : 'without'} words waiting there`, out = ['accepted', 'unconfirmed'].includes(how);
    assert.deepEqual(await press(how, { there }), [sky, ['f-new'], []], `${said}: only what was attached to these words goes`);
    assert.deepEqual([ids(sky), notes(sky), codex.threadDrafts[sky]], [['f-old', 'p-old'], ['b-old'], there], `${said}: what waited there waits there again`);
    // Refused, the words and what was attached to them are where they were written: sent again from there, they do not take along what waits in the other room.
    assert.deepEqual([codex.activeThreadId, codex.threadDrafts[sea], ids(sea)], out ? [sky, '', []] : [sea, WORDS, ['f-new']], said);
    if (how === 'refused') assert.deepEqual([room(sea).sendError, room(sky).sendError], [WHY, null], said);
  }
  // Asked again in words ('그거 말고 하늘테크'), it is the earlier question that goes: with nothing of either room.
  assert.deepEqual(await press('accepted', { words: '그거 말고 하늘테크' }), [sky, [], []]);
  assert.deepEqual([ids(sky), notes(sky), ids(sea)], [['f-old', 'p-old'], ['b-old'], ['f-new']]);
  // The same file in both rooms: it goes with these words, and the one that waited there is still there, whichever way it ends.
  for (const how of Object.keys(endings)) {
    assert.deepEqual(await press(how, { attached: [file('f-new', '계산서', 'f-old')] }), [sky, ['f-new'], []], how);
    assert.deepEqual(ids(sky), ['f-old', 'p-old'], how);
  }
  // A page the Agent goes on working on stays in the talk after the send, beside what waited there; so does what is attached there meanwhile.
  const add = () => { codex.threads = codex.threads.map(item => (item.id === sky ? { ...item, inputSources: InputContext.addInputSources(item.inputSources, [file('f-next', '도면')]) } : item)); };
  await press('accepted', { attached: [{ ...page('p-new', '견적 화면'), sourceRef: { viewId: 'card-p-new', uri: 'https://example.test/quote' } }], meanwhile: add });
  assert.deepEqual(went.ids, ['p-new']);
  assert.deepEqual(new Set(ids(sky)), new Set(['p-new', 'f-next', 'f-old', 'p-old']));
  // The room they came from was deleted meanwhile: nothing is lost, the words and all that was attached stand in the room that is left.
  const seaRoom = room(sea);
  await press('refused', { meanwhile: () => { codex.threads = codex.threads.filter(item => item.id !== sea); } });
  assert.deepEqual([codex.threadDrafts[sky], new Set(ids(sky)), notes(sky)], [WORDS, new Set(['f-new', 'f-old', 'p-old']), ['b-old']]);
  codex.threads = [seaRoom, ...codex.threads];

  // Through the real chat store: the message goes out with its own file alone, and the next one from that room takes what waited there.
  codex.threads = codex.threads.map(item => ({ ...item, sendError: null, briefingInputs: [], inputSources: item.id === sea ? [file('f-new', '납기표')] : item.id === sky ? [file('f-old', '계산서')] : [] }));
  codex.activeThreadId = sea; r.bridge.setDraft('', sky); r.bridge.setDraft(WORDS, sea);
  assert.equal((await r.bridge.sendMessage()).accepted, true);
  assert.deepEqual([r.dispatched.at(-1).threadId, Array.from(r.dispatched.at(-1).inputSources, source => source.id)], [sky, ['f-new']]);
  assert.equal(ids(sky).includes('f-old'), true);
});

test('the first words to an Agent, refused in a project\'s room where something else is being written, find the talk they were written in again', async (t) => {
  const r = await createRig(t), codex = r.state.codex, send = r.bridge.sendMessage;
  await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  await r.projectsCtrl.read();
  r.bridge.setDraft('하늘테크 제어반 견적 알려 줘', 'room-first');
  const sent = await r.bridge.sendMessage(), sky = codex.activeThreadId;
  assert.equal(sent.accepted, true); await r.finishRun(sent.run, '120만 원이에요.');
  // The talk nobody has written in yet: it is on the screen only, and gives its place up when another room is opened.
  Object.assign(codex.threads.find(item => item.id === 'room-first'), { engineId: null });
  r.agentFirstRooms.set(r.jianId, 'room-first');
  const press = async (answer) => {
    codex.activeThreadId = 'room-first'; r.bridge.setDraft('세금계산서 날짜도 적어 줘', sky); r.bridge.setDraft('하늘테크 제어반 설치비 알려 줘', 'room-first');
    r.bridge.sendMessage = async function (opts = {}) { if (opts.agentProjectRouteDone !== true) return send.call(this, opts); this.setDraft('', codex.activeThreadId); return answer; };
    try { await r.bridge.sendMessage(); } finally { r.bridge.sendMessage = send; }
    return [codex.activeThreadId, codex.threads.some(item => item.id === 'room-first'), codex.threadDrafts['room-first'], codex.threadDrafts[sky]];
  };
  assert.deepEqual(await press({ accepted: false, status: 'failed' }), ['room-first', true, '하늘테크 제어반 설치비 알려 줘', '세금계산서 날짜도 적어 줘']);
  assert.deepEqual(await press({ accepted: true }), [sky, false, '', '세금계산서 날짜도 적어 줘'], 'once they are out, it gives its place up as ever');
});

test('same-room follow-up and picking the already-open project from the send chooser survive readRoomProjectDefault redraws', async (t) => {
  const r = await createRig(t);
  const sky = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const sea = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();

  // First send creates and opens 바다산업 배선.
  r.bridge.setDraft('바다산업 배선 설치비 포함이야?', 'room-first');
  const first = await r.bridge.sendMessage();
  assert.equal(first.accepted, true);
  const seaRoomId = r.dispatched.at(-1).threadId;
  await r.finishRun(first.run, '52만 원 포함이에요.');

  // Wire production-faithful manualOwner lifecycle:
  // captureManualSendOwner tracks live/released state; readRoomProjectDefault triggers a redraw that releases the composer's owner;
  // inner sendMessage enforces owner.current() just like eg-desk-surface.uc.js:49505.
  let composerOwner = null;
  let ownerEpoch = 1;
  const makeOwner = (id) => {
    const t0 = r.state.codex.threads.find(item => item.id === id);
    let alive = true;
    const myEpoch = ownerEpoch;
    return {
      threadId: id,
      binding: ChatState.clientThreadBinding(t0),
      roomGeneration: r.state.codex.activityRoomGeneration,
      current: () => alive && ownerEpoch === myEpoch,
      release: () => { alive = false; },
    };
  };
  r.bridge.captureManualSendOwner = makeOwner;
  const origReadRoomDefault = r.bridge.readRoomProjectDefault;
  r.bridge.readRoomProjectDefault = async function (id, opts) {
    try {
      return await origReadRoomDefault.call(this, id, opts);
    } finally {
      // Production eg-desk-surface.uc.js:46403 calls emit() -> :39517 releases body._codexManualSendOwner!
      composerOwner?.release();
      composerOwner = makeOwner(r.state.codex.activeThreadId);
    }
  };
  const origSend = r.bridge.sendMessage;
  const blocked = [];
  r.bridge.sendMessage = async function (options = {}) {
    if (options.agentProjectRouteDone === true) {
      const owner = options.manualOwner;
      const active = r.state.codex.threads.find(item => item.id === r.state.codex.activeThreadId);
      if (owner && (r.state.codex.activeThreadId !== owner.threadId || active?.id !== owner.threadId
          || ChatState.clientThreadBinding(active) !== owner.binding
          || r.state.codex.activityRoomGeneration !== owner.roomGeneration
          || (typeof owner.current === 'function' && !owner.current()))) {
        options.onBlocked?.('stale-owner');
        return undefined;
      }
    }
    return origSend.call(this, options);
  };

  // (1) Continuing in the ALREADY-OPEN 바다산업 배선 room: must send cleanly, never silently drop!
  composerOwner = makeOwner(seaRoomId);
  r.bridge.setDraft('설치 날짜 잡혀 있어?', seaRoomId);
  const followUp = await r.bridge.sendMessage({ manualOwner: composerOwner, onBlocked: why => blocked.push(why) });
  assert.equal(followUp?.accepted, true, `same-room follow-up should succeed, blocked=${JSON.stringify(blocked)}`);
  assert.equal(r.dispatched.at(-1).threadId, seaRoomId);
  assert.equal(r.dispatched.at(-1).text, '설치 날짜 잡혀 있어?');
  assert.deepEqual(blocked, []);
  await r.finishRun(followUp.run, '1월 15일로 잡혀 있어요.');

  // (2) Two-project mention opens chooser; picking the ALREADY-OPEN project (바다산업 배선) must ALSO send!
  composerOwner = makeOwner(seaRoomId);
  r.bridge.setDraft('하늘테크하고 바다산업 둘 다 정리해 줘', seaRoomId);
  const held = await r.bridge.sendMessage({ manualOwner: composerOwner, onBlocked: why => blocked.push(why) });
  assert.equal(held, undefined);
  assert.equal(r.agentProjectChooser.get(seaRoomId)?.mode, 'send');
  r.agentProjectManual.set(seaRoomId, { kind: 'project', projectId: sea.projectId });
  composerOwner = makeOwner(seaRoomId);
  const pickedSame = await r.bridge.sendMessage({ manualOwner: composerOwner, onBlocked: why => blocked.push(why) });
  assert.equal(pickedSame?.accepted, true, `chooser pick of same open room should succeed, blocked=${JSON.stringify(blocked)}`);
  assert.equal(r.dispatched.at(-1).threadId, seaRoomId);
  assert.deepEqual(blocked, []);
  await r.finishRun(pickedSame.run, '바다산업 기준으로 정리했어요.');

  // (3) Safety check: if account/epoch ACTUALLY changes while readRoomProjectDefault awaits, send MUST still be refused!
  composerOwner = makeOwner(seaRoomId);
  const origRead2 = r.bridge.readRoomProjectDefault;
  r.bridge.readRoomProjectDefault = async function (id, opts) {
    ownerEpoch += 1;
    return origRead2.call(this, id, opts);
  };
  r.bridge.setDraft('계정이 바뀐 뒤의 말', seaRoomId);
  const refusedAfterAccountChange = await r.bridge.sendMessage({ manualOwner: composerOwner, onBlocked: why => blocked.push(why) });
  assert.equal(refusedAfterAccountChange, undefined, 'genuine account/epoch change must still refuse send');
  assert.deepEqual(blocked, ['stale-owner']);
});

test('cross-project send evaluates nativeBindingHeld/canResumeNativeThread on the target room, not a held activeThread', async (t) => {
  const r = await createRig(t);
  const sky = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const sea = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();

  // Active room is 바다산업 배선, held by an archived foreign-account binding (retainedNativeBinding).
  const heldSeaRoom = {
    id: 'room-sea-held', type: 'dm', title: '지안 · 바다산업 배선',
    participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: r.jianId, engineId: 'codex',
    conversationId: null,
    bindingState: 'quarantined',
    bindingAccountKey: null,
    retainedNativeBinding: { conversationId: 'foreign-cid', clientThreadId: 'room-sea-held', accountKey: 'codex:chatgpt:other\x40example.test', reason: 'identity-mismatch' },
    project: { projectId: sea.projectId, title: '바다산업 배선', setAt: 1000 },
    createdAt: 1000, updatedAt: 2000,
    messages: [{ id: 'm1', role: 'user', content: '바다산업 옛 질문', createdAt: 1000 }],
    inputSources: [], briefingInputs: [],
  };
  r.state.codex.threads = [heldSeaRoom];
  r.state.codex.activeThreadId = heldSeaRoom.id;
  assert.equal(ChatState.nativeBindingHeld(heldSeaRoom), true);
  assert.equal(typeof r.agentProjectNativeSendHeld, 'function', 'agentProjectNativeSendHeld helper must exist');

  // Staying on held 바다산업 배선 MUST remain blocked!
  assert.equal(r.agentProjectNativeSendHeld(heldSeaRoom, '설치 날짜 잡혀 있어?', r.state.codex), true);

  // Naming another entrusted project (하늘테크 제어반, no held room) MUST NOT be blocked by 바다산업 배선's hold!
  assert.equal(r.agentProjectNativeSendHeld(heldSeaRoom, '하늘테크 제어반 설치비 포함이야?', r.state.codex), false);

  // Sending the 하늘테크 제어반 message routes out of the held room into a fresh 하늘테크 제어반 room!
  r.bridge.setDraft('하늘테크 제어반 설치비 포함이야?', heldSeaRoom.id);
  const sentSky = await r.bridge.sendMessage();
  assert.equal(sentSky.accepted, true);
  assert.notEqual(r.dispatched.at(-1).threadId, heldSeaRoom.id);
  const skyRoom = r.state.codex.threads.find(item => item.id === r.dispatched.at(-1).threadId);
  assert.equal(skyRoom.project?.projectId, sky.projectId);
  await r.finishRun(sentSky.run, '하늘테크 제어반은 설치비 별도예요.');

  // If the target room (하늘테크 제어반) ITSELF is held, routing to it MUST still be blocked!
  skyRoom.conversationId = null;
  skyRoom.retainedNativeBinding = { conversationId: 'foreign-sky', clientThreadId: skyRoom.id, accountKey: 'codex:chatgpt:other\x40example.test', reason: 'identity-mismatch' };
  r.state.codex.activeThreadId = heldSeaRoom.id;
  assert.equal(r.agentProjectNativeSendHeld(heldSeaRoom, '하늘테크 제어반 다시 확인해 줘', r.state.codex), true);
});

test('cross-room send aborts without switching or sending if user switches room, changes generation, or edits draft during async preparation', async (t) => {
  const r = await createRig(t);
  const sky = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const sea = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();

  // Seed 바다산업 배선 (active) and another unrelated room to switch into.
  r.bridge.setDraft('바다산업 배선 설치비 포함이야?', 'room-first');
  const first = await r.bridge.sendMessage();
  assert.equal(first.accepted, true);
  const seaRoomId = r.dispatched.at(-1).threadId;
  await r.finishRun(first.run, '52만 원 포함이에요.');

  const otherRoom = {
    id: 'room-other', type: 'dm', title: '다른 대화방',
    participants: ['나', 'Codex'], profileEnabled: false, agentProfileId: null, engineId: 'codex',
    createdAt: 1000, updatedAt: 1000, messages: [], inputSources: [], briefingInputs: [],
  };
  r.state.codex.threads.push(otherRoom);
  r.state.codex.threadDrafts[otherRoom.id] = '';

  const origReadRoomDefault = r.bridge.readRoomProjectDefault;
  let hookRead = null;
  r.bridge.readRoomProjectDefault = async function (id, opts) {
    const res = await origReadRoomDefault.call(this, id, opts);
    if (hookRead) {
      const fn = hookRead;
      hookRead = null;
      fn(id);
    }
    return res;
  };

  // (1) User switches to another room while readRoomProjectDefault awaits for target project room -> MUST abort!
  const before1 = r.dispatched.length;
  const blocked1 = [];
  r.state.codex.activeThreadId = seaRoomId;
  r.bridge.setDraft('하늘테크 제어반 설치비 알려 줘', seaRoomId);
  hookRead = () => {
    r.state.codex.activeThreadId = otherRoom.id;
    r.state.codex.activityRoomGeneration += 1;
  };
  const res1 = await r.bridge.sendMessage({ onBlocked: why => blocked1.push(why) });
  assert.equal(res1, undefined, 'must abort cross-room send after user switched rooms during readRoomProjectDefault');
  assert.equal(r.dispatched.length, before1, 'must NOT dispatch to 하늘테크 제어반');
  assert.equal(r.state.codex.activeThreadId, otherRoom.id, 'must NOT hijack active room away from where user moved');
  assert.equal(r.state.codex.threadDrafts[seaRoomId], '하늘테크 제어반 설치비 알려 줘', 'original draft stays untouched');
  assert.deepEqual(blocked1, ['stale-owner']);

  // (2) User leaves and returns (activityRoomGeneration advances) during readRoomProjectDefault -> MUST abort!
  const before2 = r.dispatched.length;
  r.state.codex.activeThreadId = seaRoomId;
  r.bridge.setDraft('하늘테크 제어반 납기 알려 줘', seaRoomId);
  hookRead = () => {
    r.state.codex.activityRoomGeneration += 1;
  };
  const res2 = await r.bridge.sendMessage();
  assert.equal(res2, undefined, 'must abort when roomGeneration moved during readRoomProjectDefault');
  assert.equal(r.dispatched.length, before2);
  assert.equal(r.state.codex.activeThreadId, seaRoomId);
  assert.equal(r.state.codex.threadDrafts[seaRoomId], '하늘테크 제어반 납기 알려 줘');

  // (3) User edits the draft while readRoomProjectDefault awaits -> MUST abort and keep edited draft!
  const before3 = r.dispatched.length;
  r.state.codex.activeThreadId = seaRoomId;
  r.bridge.setDraft('하늘테크 제어반 납기 알려 줘', seaRoomId);
  hookRead = () => {
    r.bridge.setDraft('하늘테크 말고 바다산업 납기 알려 줘', seaRoomId);
  };
  const res3 = await r.bridge.sendMessage();
  assert.equal(res3, undefined, 'must abort when draft changed during readRoomProjectDefault');
  assert.equal(r.dispatched.length, before3);
  assert.equal(r.state.codex.activeThreadId, seaRoomId);
  assert.equal(r.state.codex.threadDrafts[seaRoomId], '하늘테크 말고 바다산업 납기 알려 줘', 'edited draft must be preserved');

  // (4) Verbal correction ('그거 말고 하늘테크'):
  // (4a) Editing the correction draft during readRoomProjectDefault aborts cleanly.
  const before4a = r.dispatched.length;
  r.state.codex.activeThreadId = seaRoomId;
  r.bridge.setDraft('그거 말고 하늘테크', seaRoomId);
  hookRead = () => {
    r.bridge.setDraft('그거 말고 취소할게', seaRoomId);
  };
  const res4a = await r.bridge.sendMessage();
  assert.equal(res4a, undefined, 'edited verbal correction must abort');
  assert.equal(r.dispatched.length, before4a);
  assert.equal(r.state.codex.threadDrafts[seaRoomId], '그거 말고 취소할게');

  // (4b) Unchanged verbal correction draft still succeeds (even though textToSend differs from composer draftText!).
  r.state.codex.activeThreadId = seaRoomId;
  r.bridge.setDraft('그거 말고 하늘테크', seaRoomId);
  const res4b = await r.bridge.sendMessage();
  assert.equal(res4b?.accepted, true, 'unchanged verbal correction must still re-ask in 하늘테크 제어반');
  assert.equal(r.dispatched.at(-1).text, '바다산업 배선 설치비 포함이야?');
  const skyRoomId = r.dispatched.at(-1).threadId;
  await r.finishRun(res4b.run, '하늘테크 제어반 설치비는 별도예요.');

  // (5) Projectless route ('프로젝트 없이') switching to an existing plain room:
  // switching rooms or editing draft during readRoomProjectDefault MUST abort!
  const plainRoom = {
    id: 'room-plain-existing', type: 'dm', title: 'Codex 일반',
    participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: r.jianId, engineId: 'codex',
    createdAt: 2000, updatedAt: 2000, messages: [], inputSources: [], briefingInputs: [],
  };
  r.state.codex.threads.push(plainRoom);
  r.state.codex.threadDrafts[plainRoom.id] = '';

  const before5a = r.dispatched.length;
  r.state.codex.activeThreadId = skyRoomId;
  r.agentProjectManual.set(skyRoomId, { kind: 'none' });
  r.bridge.setDraft('오늘 뭐부터 할까?', skyRoomId);
  hookRead = () => {
    r.state.codex.activeThreadId = otherRoom.id;
    r.state.codex.activityRoomGeneration += 1;
  };
  const res5a = await r.bridge.sendMessage();
  assert.equal(res5a, undefined, '프로젝트 없이 cross-room send must abort on room switch during readRoomProjectDefault');
  assert.equal(r.dispatched.length, before5a);
  assert.equal(r.state.codex.activeThreadId, otherRoom.id);
  assert.equal(r.state.codex.threadDrafts[skyRoomId], '오늘 뭐부터 할까?');

  const before5b = r.dispatched.length;
  r.state.codex.activeThreadId = skyRoomId;
  r.agentProjectManual.set(skyRoomId, { kind: 'none' });
  r.bridge.setDraft('오늘 뭐부터 할까?', skyRoomId);
  hookRead = () => {
    r.bridge.setDraft('잠깐, 다른 일 먼저 물어볼게', skyRoomId);
  };
  const res5b = await r.bridge.sendMessage();
  assert.equal(res5b, undefined, '프로젝트 없이 cross-room send must abort on draft edit during readRoomProjectDefault');
  assert.equal(r.dispatched.length, before5b);
  assert.equal(r.state.codex.activeThreadId, skyRoomId);
  assert.equal(r.state.codex.threadDrafts[skyRoomId], '잠깐, 다른 일 먼저 물어볼게');
  r.clearAgentProjectRouteDraft(skyRoomId);

  // (6) Projectless route ('프로젝트 없이') creating a brand-new plain room when none exists:
  // switching rooms or typing in the new room during readRoomProjectDefault MUST abort!
  r.state.codex.threads = r.state.codex.threads.filter(th => th.id !== plainRoom.id && th.id !== 'room-first');
  const before6 = r.dispatched.length;
  r.state.codex.activeThreadId = skyRoomId;
  r.agentProjectManual.set(skyRoomId, { kind: 'none' });
  r.bridge.setDraft('새 일반 방 질문', skyRoomId);
  hookRead = (targetId) => {
    r.bridge.setDraft('내가 새로 쓰기 시작한 말', targetId);
  };
  const res6 = await r.bridge.sendMessage();
  assert.equal(res6, undefined, 'newly created plain room send must abort if user typed into it during readRoomProjectDefault');
  assert.equal(r.dispatched.length, before6);
  assert.equal(r.state.codex.threadDrafts[skyRoomId], '새 일반 방 질문');
});

test('plain room with unread/loading roomDefault (status === undefined) keeps send button locked and native hold active', async (t) => {
  const r = await createRig(t);
  await r.projectsCtrl.read(); // 0 entrusted projects -> route.status === 'none'

  const plainRoom = r.state.codex.threads.find(th => th.id === 'room-first');
  assert.equal(typeof r.agentProjectRoomSendBlock, 'function');

  // (1) roomDefault is loading with value: null (value?.status === undefined):
  // MUST stay blocked (never treat undefined !== 'none' as a project-bound room!).
  r.roomDefaults.set(plainRoom.id, { status: 'loading', value: null });
  assert.equal(
    r.agentProjectRoomSendBlock(plainRoom, '안녕'),
    '이 방의 기본 프로젝트를 확인하는 중입니다.',
    'loading plain room must keep send blocked',
  );

  // (2) roomDefault failed with value: null (value?.status === undefined): MUST stay blocked.
  r.roomDefaults.set(plainRoom.id, { status: 'error', value: null });
  assert.equal(
    r.agentProjectRoomSendBlock(plainRoom, '안녕'),
    '이 방의 기본 프로젝트를 확인할 수 없습니다.',
    'failed plain room default must keep send blocked',
  );

  // (3) Held plain room with unread (null) or loading (value: null) roomDefault:
  // MUST remain held (not bypass to a non-existent projectless room)!
  const heldPlain = {
    id: 'room-plain-held', type: 'dm', title: '지안',
    participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: r.jianId, engineId: 'codex',
    conversationId: null, bindingState: 'quarantined', bindingAccountKey: null,
    retainedNativeBinding: { conversationId: 'foreign-plain', clientThreadId: 'room-plain-held', accountKey: 'codex:chatgpt:other\x40example.test', reason: 'identity-mismatch' },
    createdAt: 1000, updatedAt: 2000, messages: [], inputSources: [], briefingInputs: [],
  };
  r.state.codex.threads = [heldPlain];
  r.state.codex.activeThreadId = heldPlain.id;
  r.roomDefaults.delete(heldPlain.id);
  assert.equal(r.agentProjectNativeSendHeld(heldPlain, '안녕', r.state.codex), true, 'unread plain room must keep native hold');
  r.roomDefaults.set(heldPlain.id, { status: 'loading', value: null });
  assert.equal(r.agentProjectNativeSendHeld(heldPlain, '안녕', r.state.codex), true, 'loading plain room must keep native hold');

  // (4) Confirmed project-bound room (status: 'reconnect-required' or 'connected'):
  // sending '프로젝트 없이' (route.status === 'none') WILL route to a clean room, so send block & hold clear for it!
  r.roomDefaults.set(heldPlain.id, {
    status: 'ready',
    value: { roomId: heldPlain.id, status: 'reconnect-required', source: 'room', project: { projectId: 'p-old', status: 'reconnect-required', source: 'room' } },
  });
  assert.equal(r.agentProjectRoomSendBlock(heldPlain, '안녕'), null, 'confirmed bound room unblocks when routing to none');
  assert.equal(r.agentProjectNativeSendHeld(heldPlain, '안녕', r.state.codex), false, 'confirmed bound room routes away from held room when routing to none');
});

test('unconfirmed cross-room send does not restore draft to composer, and !route branch awaits sendMessage before finally releases owner/inFlight', async (t) => {
  const r = await createRig(t);
  const sky = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const sea = await r.fileCall('entrustProject', { agentId: r.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await r.projectsCtrl.read();

  r.bridge.setDraft('바다산업 배선 납기 알려 줘', 'room-first');
  const sentSea = await r.bridge.sendMessage();
  assert.equal(sentSea.accepted, true);
  const seaRoomId = r.dispatched.at(-1).threadId;
  await r.finishRun(sentSea.run, '1월 15일입니다.');

  // (1) Cross-room send ending in 'unconfirmed' must NOT put draft back in composer (prevents accidental double-send).
  const origSend = r.bridge.sendMessage;
  r.bridge.sendMessage = async function (opts = {}) {
    if (opts.agentProjectRouteDone === true) {
      this.setDraft('', r.state.codex.activeThreadId);
      return { requestId: 'req-unc-1', accepted: false, status: 'unconfirmed' };
    }
    return origSend.call(this, opts);
  };
  r.state.codex.activeThreadId = seaRoomId;
  r.bridge.setDraft('하늘테크 제어반 설치비 알려 줘', seaRoomId);
  const uncNormal = await r.bridge.sendMessage();
  assert.equal(uncNormal?.status, 'unconfirmed');
  const skyRoomId = r.state.codex.activeThreadId;
  assert.notEqual(skyRoomId, seaRoomId);
  assert.equal(r.state.codex.threadDrafts[skyRoomId], '', 'unconfirmed cross-room send must keep composer empty');
  assert.equal(r.state.codex.draft, '', 'active draft must stay empty on unconfirmed');

  // Words written in that room before are not what was sent: they come back. The words that may have gone out do not, also when the same were written there.
  for (const [before, after] of [['세금계산서 날짜도 적어 줘', '세금계산서 날짜도 적어 줘'], ['하늘테크 제어반 설치비 알려 줘', '']]) {
    r.state.codex.activeThreadId = seaRoomId;
    r.bridge.setDraft(before, skyRoomId);
    r.bridge.setDraft('하늘테크 제어반 설치비 알려 줘', seaRoomId);
    assert.equal((await r.bridge.sendMessage())?.status, 'unconfirmed');
    assert.equal(r.state.codex.activeThreadId, skyRoomId);
    assert.equal(r.state.codex.threadDrafts[skyRoomId], after);
    assert.equal(r.state.codex.threadDrafts[seaRoomId], '');
  }
  r.bridge.setDraft('', skyRoomId);

  // Verbal correction ending in 'unconfirmed' also must NOT restore correction text into composer.
  r.state.codex.activeThreadId = seaRoomId;
  r.bridge.setDraft('그거 말고 하늘테크', seaRoomId);
  const uncReask = await r.bridge.sendMessage();
  assert.equal(uncReask?.status, 'unconfirmed');
  assert.equal(r.state.codex.threadDrafts[r.state.codex.activeThreadId], '', 'unconfirmed verbal re-ask must keep composer empty');
  assert.equal(r.state.codex.draft, '');

  // (2) !route fallback inside agentProjectRouteSend must await sendMessage before finally runs
  // (keeping routeOwner alive and inFlight locked until sendMessage resolves).
  const r2 = await createRig(t);
  let releaseSend = null;
  const sendStarted = new Promise(resolve => {
    r2.bridge.sendMessage = async function (opts = {}) {
      if (opts.agentProjectRouteDone === true) {
        resolve(opts);
        await new Promise(done => { releaseSend = done; });
        return { accepted: true, status: 'accepted' };
      }
      return this.agentProjectRouteSend(opts);
    };
  });
  const capturedOwners = [];
  r2.bridge.captureManualSendOwner = (id) => {
    let alive = true;
    const owner = {
      threadId: id,
      binding: ChatState.clientThreadBinding(r2.state.codex.threads.find(x => x.id === id)),
      roomGeneration: r2.state.codex.activityRoomGeneration,
      current: () => alive,
      release: () => { alive = false; },
    };
    capturedOwners.push(owner);
    return owner;
  };
  // Switch off agentProjectsUi during store.read() so agentProjectRouteFor returns null (!route).
  const origStoreRead = r2.projectsCtrl.read.bind(r2.projectsCtrl);
  r2.projectsCtrl.read = async (...args) => {
    const res = await origStoreRead(...args);
    r2.state.codex.agentProjectsUi = false;
    return res;
  };
  const callerOwner = r2.bridge.captureManualSendOwner('room-first');
  r2.bridge.setDraft('일반 질문', 'room-first');
  const pendingSend = r2.bridge.sendMessage({ manualOwner: callerOwner });
  const innerOpts = await sendStarted;
  // Let microtasks flush; without `return await`, finally would have ALREADY released routeOwner and cleared inFlight!
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(innerOpts.manualOwner?.current(), true, 'routeOwner must stay alive while !route sendMessage is still awaiting');
  assert.equal(r2.bridge._agentProjectRouteSending?.has('room-first'), true, 'inFlight must stay locked until !route sendMessage finishes');
  releaseSend();
  const doneRes = await pendingSend;
  assert.equal(doneRes?.accepted, true);
  assert.equal(innerOpts.manualOwner?.current(), false, 'routeOwner is released in finally after sendMessage settles');
  assert.equal(r2.bridge._agentProjectRouteSending?.has('room-first'), false, 'inFlight is cleared after sendMessage settles');
});
