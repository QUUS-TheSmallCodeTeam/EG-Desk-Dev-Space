// End-to-end verification for Step 2-나:
// - clicking reply project name re-asks in another entrusted project (or '프로젝트 없이') via real /chat/rooms/project + real store + fake Codex engine
// - earlier answer and unsent composer draft stay intact
// - withdrawn project re-ask fails cleanly in Korean without losing draft
// - display-only stitching: SQLite rooms/messages are NEVER merged or moved; restart & switch off/on keep rooms, projects, and drafts intact
// - unread count clears across ordinary stream rooms (not forked/stateless), and sibling room live replies do not inflate unread while stream is open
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
const streamHelpersSrc = cut('  function agentStreamActiveFor(', '  function openAgentProjectReask(');
const reaskMethodSrc = cut('      async loadOlderRoomHistory(threadId) {', '      // Flag EGDESK_RUN_PROJECT_BY_TALK:');
const markReadSrc = cut('    const markThreadRead = (threadId) => {', '    let preserveThreadUpdatedAt = false;');

async function temporary(t, name) {
  const dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), `egd-stream-e2e-${name}-`)));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function createRig(t) {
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

  const chatDir = path.join(base, 'chat');
  const store = openChatStore({ dataDir: chatDir, ownerScope: 'owner' });
  t.after(() => store.close());

  const profileDir = createPrivateQaTempDirectory('egdesk-stream-e2e-profiles-');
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

  const state = {
    boards: { projections: {} },
    codex: {
      agentListUi: true,
      agentProjectsUi: true,
      activeThreadId: null,
      hudView: 'conversation',
      threads: [],
      threadDrafts: {},
      draft: '',
      activityRoomGeneration: 1,
      chatCapabilities: [],
      authStatus: { isLoggedIn: true },
      connected: true,
      engines: [{ id: 'codex', ready: true, selectable: true }],
    },
  };
  const notices = [];
  const hydratedCalls = [];
  const dispatched = [];
  let createdSeq = 0;
  let msgSeq = 0;

  const projectsService = {
    listProjects: () => fileCall('listProjects'),
    listAgentProjects: body => fileCall('listAgentProjects', body),
    entrustProject: body => fileCall('entrustProject', body),
    withdrawProject: body => fileCall('withdrawProject', body),
    renameProject: body => fileCall('renameProject', body),
  };
  const projectsCtrl = AgentProjects.createAgentProjects({ service: () => projectsService, prepareFolder: null });

  const findThreadIndexById = id => state.codex.threads.findIndex(item => item.id === id);
  const getCodexThreadById = (codex, id) => codex.threads.find(item => item.id === id) || null;
  const getActiveCodexThread = codex => getCodexThreadById(codex, codex.activeThreadId);
  const getCodexThreadDraft = (codex, id) => (id && typeof codex.threadDrafts?.[id] === 'string' ? codex.threadDrafts[id] : '');
  const withPreservedThreadUpdatedAt = fn => fn();
  const updateThreadById = (id, fn) => {
    state.codex.threads = state.codex.threads.map(item => (item.id === id ? fn(item) : item));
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
      target.messages.push({ id: `ans-${run.runId}`, role: 'assistant', content: answerText, createdAt: Date.now(), runId: run.runId });
    }
  };

  const context = {
    state,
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
    chatRoomProjectState: () => null,
    findThreadIndexById,
    getCodexThreadById,
    getActiveCodexThread,
    getCodexThreadDraft,
    withPreservedThreadUpdatedAt,
    updateThreadById,
    threadBusy: () => false,
    boardNotice: text => notices.push(text),
    emit: () => {},
    refreshLocalHistoryForThread: async (thread) => {
      hydratedCalls.push(thread.id);
      const saved = store.getConversation(thread.localConversationId || thread.conversationId);
      if (saved) {
        updateThreadById(thread.id, cur => ({
          ...cur,
          messages: saved.messages || cur.messages,
          localHistoryCoverage: { status: 'complete' },
        }));
      }
      return true;
    },
    createCodexThread: (type, title, subtitle, opts = {}) => ({
      id: `room-created-${++createdSeq}`, type, title, subtitle,
      participants: opts.participants || ['나', 'Codex'],
      profileEnabled: opts.profileEnabled === true,
      agentProfileId: opts.agentProfileId || null,
      engineId: 'codex', createdAt: Date.now(), updatedAt: Date.now(),
      unreadCount: 0, pinned: false, messages: [], inputSources: [], briefingInputs: [],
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
    ${streamHelpersSrc}
    ${markReadSrc}
    const bridge = {
      ${reaskMethodSrc}
      setDraft(val, id = state.codex.activeThreadId) {
        state.codex.threadDrafts[id] = val;
        if (id === state.codex.activeThreadId) state.codex.draft = val;
      },
      createThread(type, opts = {}) {
        const made = createCodexThread(type, 'Codex', '', opts);
        state.codex.threads = [made, ...state.codex.threads];
        setActiveThread(made.id);
        return made;
      },
      async readRoomProjectDefault() {},
      captureManualSendOwner(id) { return { threadId: id, release() {} }; },
      async sendMessage(opts = {}) {
        const thread = getActiveCodexThread(state.codex);
        const text = getCodexThreadDraft(state.codex, thread.id).trim();
        const res = await postChat('/chat/send', {
          clientThreadId: thread.id,
          ...(thread.conversationId ? { conversationId: thread.conversationId } : {}),
          requestId: 'req-' + (++msgSeq),
          profileId: thread.agentProfileId,
          message: text,
        });
        if (res.status >= 400) return { accepted: false, status: 'failed', error: res.body };
        const run = res.body;
        thread.conversationId = run.conversationId;
        thread.localConversationId = run.conversationId;
        thread.messages.push({ id: 'u-' + (++msgSeq), role: 'user', content: text, createdAt: Date.now(), runId: run.runId });
        this.setDraft('', thread.id);
        dispatched.push({ threadId: thread.id, text, run, noPlaceBoard: opts.noPlaceBoard === true });
        return { accepted: true, run };
      },
    };
    ({ bridge, markThreadRead, setActiveThread, sameAgentStreamThreadIds, agentStreamActiveFor });`,
    { ...context, postChat, dispatched, msgSeq },
  );

  return {
    jianId, panelDir, wiringDir, chatDir, fileCall, postChat, projectsCtrl,
    store, chat, state, notices, hydratedCalls, dispatched, codexCalls, finishRun,
    ...exportsObj,
  };
}

test('reaskMessageInProject routes through /chat/rooms/project, keeps prior answer & unsent draft, and supports 프로젝트 없이', async (t) => {
  const rig = await createRig(t);
  const panel = await rig.fileCall('entrustProject', { agentId: rig.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const wiring = await rig.fileCall('entrustProject', { agentId: rig.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await rig.projectsCtrl.read({ force: true });

  // First ensure & send a prompt in 바다산업 배선.
  const ensuredSea = await rig.postChat('/chat/rooms/project', { agentId: rig.jianId, projectId: wiring.projectId });
  assert.equal(ensuredSea.status, 200);
  const seaThread = {
    id: ensuredSea.body.thread.clientThreadId,
    type: 'dm', title: ensuredSea.body.thread.title,
    participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: rig.jianId,
    engineId: 'codex', localConversationId: ensuredSea.body.thread.localConversationId,
    conversationId: ensuredSea.body.thread.conversationId || null,
    createdAt: Date.now() - 5000, updatedAt: Date.now() - 4000,
    unreadCount: 0, pinned: false, messages: [], inputSources: [], briefingInputs: [],
    project: ensuredSea.body.thread.project,
  };
  rig.state.codex.threads.push(seaThread);
  rig.setActiveThread(seaThread.id);
  rig.bridge.setDraft('납기 일정과 설치비 포함 여부 알려 줘', seaThread.id);
  const sent1 = await rig.bridge.sendMessage();
  assert.equal(sent1.accepted, true);
  await rig.finishRun(sent1.run, '바다산업 배선은 2주 납기, 설치비 포함입니다.');

  // User types an unsent draft in the composer, then clicks 바다산업 배선 above the reply to re-ask in 하늘테크 제어반!
  rig.bridge.setDraft('아직 쓰던 메모', seaThread.id);
  const seaAnswer = seaThread.messages.find(m => m.role === 'assistant');
  const reaskSky = await rig.bridge.reaskMessageInProject({
    sourceThreadId: seaThread.id,
    messageId: seaAnswer.id,
    target: { kind: 'project', project: panel },
  });
  assert.equal(reaskSky.accepted, true);
  await rig.finishRun(reaskSky.run, '하늘테크 제어반은 3주 납기, 설치비 별도입니다.');

  // Earlier answer in seaThread is UNTOUCHED!
  assert.equal(seaThread.messages.length, 2);
  assert.match(seaThread.messages[1].content, /바다산업 배선/);

  // New answer landed in skyThread with exact original prompt, and composer kept the user's unsent draft!
  const skyThread = rig.state.codex.threads.find(th => th.project?.projectId === panel.projectId);
  assert.ok(skyThread, 'sky room created & bound');
  assert.notEqual(skyThread.id, seaThread.id);
  assert.equal(rig.dispatched.at(-1).text, '납기 일정과 설치비 포함 여부 알려 줘');
  assert.equal(rig.state.codex.activeThreadId, skyThread.id);
  assert.equal(rig.state.codex.threadDrafts[skyThread.id], '아직 쓰던 메모', 'unsent composer draft preserved across re-ask');

  // Re-asking with '프로젝트 없이' sends into a projectless room with noPlaceBoard: true!
  const reaskNone = await rig.bridge.reaskMessageInProject({
    sourceThreadId: seaThread.id,
    messageId: seaAnswer.id,
    target: { kind: 'none' },
  });
  assert.equal(reaskNone.accepted, true);
  assert.equal(rig.dispatched.at(-1).noPlaceBoard, true);
  assert.equal(rig.dispatched.at(-1).text, '납기 일정과 설치비 포함 여부 알려 줘');
  const noneThread = rig.state.codex.threads.find(th => th.id === rig.dispatched.at(-1).threadId);
  assert.equal(noneThread.project, undefined, 'projectless room stays projectless');
  await rig.finishRun(reaskNone.run, '일반 기준으로 정리해 드릴게요.');

  // Display-only stitching & persistence: SQLite still holds separate rooms (never merged or moved)!
  const storedConvs = rig.store.listConversations().threads;
  const seaStored = storedConvs.find(c => c.clientThreadId === seaThread.id);
  const skyStored = storedConvs.find(c => c.clientThreadId === skyThread.id);
  assert.ok(seaStored && skyStored);
  assert.equal(seaStored.project?.projectId, wiring.projectId);
  assert.equal(skyStored.project?.projectId, panel.projectId);
  assert.notEqual(seaStored.conversationId, skyStored.conversationId);

  // Toggling EGDESK_AGENT_PROJECTS off -> on preserves all rooms, messages, projects, and drafts intact!
  const beforeThreads = JSON.stringify(rig.state.codex.threads.map(th => ({ id: th.id, project: th.project, count: th.messages.length })));
  const beforeDrafts = JSON.stringify(rig.state.codex.threadDrafts);
  rig.state.codex.agentProjectsUi = false;
  assert.equal(rig.agentStreamActiveFor(skyThread), null);
  rig.state.codex.agentProjectsUi = true;
  assert.equal(rig.agentStreamActiveFor(skyThread), rig.jianId);
  assert.equal(JSON.stringify(rig.state.codex.threads.map(th => ({ id: th.id, project: th.project, count: th.messages.length }))), beforeThreads);
  assert.equal(JSON.stringify(rig.state.codex.threadDrafts), beforeDrafts);

  // Reopening SQLite store after simulated restart preserves both project rooms and their immutable project tags!
  const reopened = openChatStore({ dataDir: rig.chatDir, ownerScope: 'owner' });
  t.after(() => reopened.close());
  const persisted = reopened.listConversations().threads;
  assert.equal(persisted.find(c => c.clientThreadId === seaThread.id)?.project?.title, '바다산업 배선');
  assert.equal(persisted.find(c => c.clientThreadId === skyThread.id)?.project?.title, '하늘테크 제어반');
});

test('withdrawn project re-ask shows Korean error and keeps earlier answer and draft; markThreadRead clears only stream rooms', async (t) => {
  const rig = await createRig(t);
  const panel = await rig.fileCall('entrustProject', { agentId: rig.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const wiring = await rig.fileCall('entrustProject', { agentId: rig.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await rig.projectsCtrl.read({ force: true });

  const rSea = {
    id: 'r-sea', type: 'dm', title: '바다산업 배선',
    participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: rig.jianId,
    engineId: 'codex', createdAt: 1000, updatedAt: 4000, unreadCount: 2, pinned: false,
    project: { projectId: wiring.projectId, title: '바다산업 배선', setAt: 900 },
    messages: [
      { id: 'u1', role: 'user', content: '배선 단가?', createdAt: 1000 },
      { id: 'a1', role: 'assistant', content: '1,150만 원입니다.', createdAt: 2000 },
    ],
    inputSources: [], briefingInputs: [],
  };
  const rSky = {
    id: 'r-sky', type: 'dm', title: '하늘테크 제어반',
    participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: rig.jianId,
    engineId: 'codex', createdAt: 500, updatedAt: 3000, unreadCount: 3, pinned: false,
    project: { projectId: panel.projectId, title: '하늘테크 제어반', setAt: 400 },
    messages: [{ id: 'u0', role: 'user', content: '제어반?', createdAt: 500 }],
    inputSources: [], briefingInputs: [],
  };
  const rFork = {
    id: 'r-fork', type: 'dm', title: '분기 검토',
    participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: rig.jianId,
    engineId: 'codex', createdAt: 2000, updatedAt: 5000, unreadCount: 4, pinned: false,
    forkedFrom: { conversationId: 'conv-1', runId: 'run-1' },
    messages: [{ id: 'uf', role: 'user', content: '분기', createdAt: 2000 }],
    inputSources: [], briefingInputs: [],
  };
  rig.state.codex.threads.push(rSea, rSky, rFork);

  // markThreadRead on rSea clears unread on BOTH rSea and rSky, but NEVER touches forked room rFork!
  rig.setActiveThread('r-sea', { markRead: true });
  assert.equal(rig.state.codex.threads.find(x => x.id === 'r-sea').unreadCount, 0);
  assert.equal(rig.state.codex.threads.find(x => x.id === 'r-sky').unreadCount, 0);
  assert.equal(rig.state.codex.threads.find(x => x.id === 'r-fork').unreadCount, 4, 'forked room keeps its own unreadCount');

  // Withdraw panel, then attempt reaskMessageInProject into withdrawn panel -> Korean notice + draft & answer preserved!
  await rig.fileCall('withdrawProject', { agentId: rig.jianId, projectId: panel.projectId });
  rig.bridge.setDraft('보존할 초안', 'r-sea');
  const fail = await rig.bridge.reaskMessageInProject({
    sourceThreadId: 'r-sea',
    messageId: 'a1',
    target: { kind: 'project', project: panel },
  });
  assert.equal(fail.accepted, false);
  assert.ok(rig.notices.some(n => /거둔 프로젝트|맡긴 프로젝트/.test(n)), `got notices: ${JSON.stringify(rig.notices)}`);
  assert.equal(rig.state.codex.threadDrafts['r-sea'], '보존할 초안');
  assert.equal(rig.state.codex.threads.find(x => x.id === 'r-sea').messages.length, 2);

  // loadOlderRoomHistory hydrates summary room via refreshLocalHistoryForThread.
  const liveSky = rig.state.codex.threads.find(x => x.id === 'r-sky');
  liveSky.localConversationId = 'conv-hydrate-test';
  liveSky.messages = [];
  const ok = await rig.bridge.loadOlderRoomHistory('r-sky');
  assert.equal(ok, true);
  assert.deepEqual(rig.hydratedCalls, ['r-sky']);
});

test('reaskMessageInProject loses neither of two drafts: written in both rooms each stays in its own, written in one it goes along, and a refused one keeps them too', async (t) => {
  const rig = await createRig(t);
  const panel = await rig.fileCall('entrustProject', { agentId: rig.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const wiring = await rig.fileCall('entrustProject', { agentId: rig.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await rig.projectsCtrl.read({ force: true });

  const ensuredSky = await rig.postChat('/chat/rooms/project', { agentId: rig.jianId, projectId: panel.projectId });
  const ensuredSea = await rig.postChat('/chat/rooms/project', { agentId: rig.jianId, projectId: wiring.projectId });
  const skyThread = {
    id: ensuredSky.body.thread.clientThreadId, type: 'dm', title: ensuredSky.body.thread.title,
    participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: rig.jianId,
    engineId: 'codex', localConversationId: ensuredSky.body.thread.localConversationId,
    conversationId: null, createdAt: 1000, updatedAt: 2000, unreadCount: 0, pinned: false,
    messages: [], inputSources: [], briefingInputs: [], project: ensuredSky.body.thread.project,
  };
  const seaThread = {
    id: ensuredSea.body.thread.clientThreadId, type: 'dm', title: ensuredSea.body.thread.title,
    participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: rig.jianId,
    engineId: 'codex', localConversationId: ensuredSea.body.thread.localConversationId,
    conversationId: null, createdAt: 1100, updatedAt: 2100, unreadCount: 0, pinned: false,
    messages: [], inputSources: [], briefingInputs: [], project: ensuredSea.body.thread.project,
  };
  rig.state.codex.threads.push(skyThread, seaThread);
  rig.setActiveThread(skyThread.id);
  rig.bridge.setDraft('제어반 설치비 포함이야?', skyThread.id);
  const sent1 = await rig.bridge.sendMessage();
  assert.equal(sent1.accepted, true);
  await rig.finishRun(sent1.run, '하늘테크 제어반 설치비는 별도예요.');
  const skyAnswer = skyThread.messages.find(m => m.role === 'assistant');

  // Case 1: Target room (seaThread) has an OLD leftover draft, while the user is actively writing a NEW draft in skyThread!
  rig.bridge.setDraft('예전에 남긴 낡은 초안', seaThread.id);
  rig.bridge.setDraft('지금 열심히 쓰던 중요한 초안', skyThread.id);
  const reaskOk = await rig.bridge.reaskMessageInProject({
    sourceThreadId: skyThread.id,
    messageId: skyAnswer.id,
    target: { kind: 'project', project: wiring },
  });
  assert.equal(reaskOk.accepted, true);
  assert.equal(rig.state.codex.activeThreadId, seaThread.id);
  assert.equal(rig.state.codex.threadDrafts[skyThread.id], '지금 열심히 쓰던 중요한 초안', 'what was being written stays in the room it was written in');
  assert.equal(rig.state.codex.threadDrafts[seaThread.id], '예전에 남긴 낡은 초안', 'and does not take the place of what was written in the other room');
  assert.equal(rig.state.codex.draft, '예전에 남긴 낡은 초안');
  assert.equal(rig.dispatched.at(-1).text, '제어반 설치비 포함이야?');
  await rig.finishRun(reaskOk.run, '바다산업 배선은 설치비 포함이에요.');

  // Case 2: sendMessage fails (returns accepted: false) during re-ask -> active composer STILL keeps the user's draft (not emptied, not replaced by question text)!
  const origSend = rig.bridge.sendMessage;
  rig.bridge.sendMessage = async () => ({ accepted: false, status: 'failed' });
  rig.bridge.setDraft('실패해도 지켜야 할 초안', seaThread.id);
  rig.bridge.setDraft('', skyThread.id);
  const reaskFail = await rig.bridge.reaskMessageInProject({
    sourceThreadId: skyThread.id,
    messageId: skyAnswer.id,
    target: { kind: 'project', project: panel },
  });
  rig.bridge.sendMessage = origSend;
  assert.equal(reaskFail.accepted, false);
  assert.equal(rig.state.codex.activeThreadId, skyThread.id);
  assert.equal(rig.state.codex.threadDrafts[skyThread.id], '실패해도 지켜야 할 초안', 'failed re-ask must still show user draft in active composer');
  assert.equal(rig.state.codex.draft, '실패해도 지켜야 할 초안');

  // Case 3: written in both rooms and refused, or broken off: nothing was asked, so the person is back at what they were writing, and is told why.
  for (const how of ['refused', 'broken']) {
    rig.setActiveThread(skyThread.id);
    rig.bridge.setDraft('예전에 남긴 낡은 초안', seaThread.id);
    rig.bridge.setDraft('지금 열심히 쓰던 중요한 초안', skyThread.id);
    rig.bridge.sendMessage = async () => {
      if (how === 'broken') throw new Error('연결이 끊겼습니다.');
      rig.state.codex.threads = rig.state.codex.threads.map(item => (item.id === seaThread.id ? { ...item, sendError: '프로젝트 폴더를 찾을 수 없습니다.' } : item));
      return { accepted: false, status: 'failed' };
    };
    const asked = rig.bridge.reaskMessageInProject({ sourceThreadId: skyThread.id, messageId: skyAnswer.id, target: { kind: 'project', project: wiring } });
    if (how === 'broken') await assert.rejects(asked, /연결이 끊겼습니다/); else assert.equal((await asked).accepted, false);
    rig.bridge.sendMessage = origSend;
    assert.deepEqual([rig.state.codex.activeThreadId, rig.state.codex.draft, rig.state.codex.threadDrafts[skyThread.id], rig.state.codex.threadDrafts[seaThread.id]],
      [skyThread.id, '지금 열심히 쓰던 중요한 초안', '지금 열심히 쓰던 중요한 초안', '예전에 남긴 낡은 초안'], how);
    if (how === 'refused') assert.deepEqual([skyThread.id, seaThread.id].map(id => rig.state.codex.threads.find(item => item.id === id).sendError || null), ['프로젝트 폴더를 찾을 수 없습니다.', null]);
  }
  // Case 4: it may have gone out: the person stays where it was asked, and neither draft is lost.
  rig.bridge.sendMessage = async function () { this.setDraft('', seaThread.id); return { accepted: false, status: 'unconfirmed' }; };
  await rig.bridge.reaskMessageInProject({ sourceThreadId: skyThread.id, messageId: skyAnswer.id, target: { kind: 'project', project: wiring } });
  rig.bridge.sendMessage = origSend;
  assert.deepEqual([rig.state.codex.activeThreadId, rig.state.codex.threadDrafts[skyThread.id], rig.state.codex.threadDrafts[seaThread.id]], [seaThread.id, '지금 열심히 쓰던 중요한 초안', '예전에 남긴 낡은 초안']);
});

test('a question asked again in another project takes nothing along that waits attached in that room, and leaves it waiting there', async (t) => {
  const rig = await createRig(t);
  const panel = await rig.fileCall('entrustProject', { agentId: rig.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const wiring = await rig.fileCall('entrustProject', { agentId: rig.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await rig.projectsCtrl.read({ force: true });
  const room = (id, project, messages) => ({
    id, type: 'dm', title: project.title, participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: rig.jianId, engineId: 'codex',
    conversationId: null, createdAt: 1000, updatedAt: 2000, unreadCount: 0, pinned: false, messages, inputSources: [], briefingInputs: [],
    project: { projectId: project.projectId, title: project.title, setAt: 900 },
  });
  const ids = {};
  for (const [key, project] of [['sky', panel], ['sea', wiring]]) {
    ids[key] = (await rig.postChat('/chat/rooms/project', { agentId: rig.jianId, projectId: project.projectId })).body.thread.clientThreadId;
    rig.state.codex.threads.push(room(ids[key], project, key === 'sky' ? [
      { id: 'u1', role: 'user', content: '설치비 포함이야?', createdAt: 1000 }, { id: 'a1', role: 'assistant', content: '별도예요.', createdAt: 1100 }] : []));
  }
  const codex = rig.state.codex, live = id => codex.threads.find(item => item.id === id), attached = id => Array.from(live(id).inputSources, source => source.id), notes = id => Array.from(live(id).briefingInputs, reference => reference.sourceId);
  const file = id => ({ id, kind: 'file', label: id, sourceRef: { fileId: id, viewId: `card-${id}` } }), send = rig.bridge.sendMessage;
  const ask = async (how, { active = ids.sky, here = '', there = '' } = {}) => {
    codex.threads = codex.threads.map(item => ({ ...item, sendError: null, inputSources: item.id === ids.sky ? [file('f-here')] : item.id === ids.sea ? [file('f-there')] : [],
      briefingInputs: item.id === ids.sea ? [{ sourceId: 'b-there', snapshotId: 's1' }] : [] }));
    rig.setActiveThread(active); rig.bridge.setDraft(there, ids.sea); rig.bridge.setDraft(here, active);
    let went = null;
    rig.bridge.sendMessage = async function () {
      went = [codex.activeThreadId, codex.draft, attached(codex.activeThreadId), notes(codex.activeThreadId)];
      if (how === 'broken') throw new Error('연결이 끊겼습니다.');
      if (how !== 'refused') this.setDraft('', codex.activeThreadId);
      return { accepted: how === 'accepted', status: how === 'refused' ? 'failed' : how };
    };
    const asked = rig.bridge.reaskMessageInProject({ sourceThreadId: ids.sky, messageId: 'a1', target: { kind: 'project', project: wiring } });
    try { if (how === 'broken') await assert.rejects(asked, /연결이 끊겼습니다/); else await asked; } finally { rig.bridge.sendMessage = send; }
    return went;
  };
  for (const how of ['accepted', 'unconfirmed', 'refused', 'broken']) {
    for (const words of [{}, { there: '세금계산서 날짜도 적어 줘' }, { here: '아직 쓰던 메모' }, { here: '아직 쓰던 메모', there: '세금계산서 날짜도 적어 줘' }, { active: ids.sea, here: '아직 쓰던 메모' }]) {
      const said = `${how} ${JSON.stringify(words)}`;
      assert.deepEqual(await ask(how, words), [ids.sea, '설치비 포함이야?', [], []], said);
      assert.deepEqual([attached(ids.sky), attached(ids.sea), notes(ids.sea)], [['f-here'], ['f-there'], ['b-there']], said);
      // What is being written in the one room does not come to stand over what waits in the other.
      const here = words.here || '', there = words.active ? here : words.there || '';
      assert.deepEqual([codex.threadDrafts[ids.sky], codex.threadDrafts[ids.sea]], [words.active ? codex.threadDrafts[ids.sky] : here, there], said);
    }
  }
});

test('reaskMessageInProject aborts if user switches rooms while preparing target room, but still succeeds when only the unrelated composer draft changes', async (t) => {
  const rig = await createRig(t);
  const panel = await rig.fileCall('entrustProject', { agentId: rig.jianId, selectionId: 'panel', title: '하늘테크 제어반' });
  const wiring = await rig.fileCall('entrustProject', { agentId: rig.jianId, selectionId: 'wiring', title: '바다산업 배선' });
  await rig.projectsCtrl.read({ force: true });

  const ensuredSky = await rig.postChat('/chat/rooms/project', { agentId: rig.jianId, projectId: panel.projectId });
  const ensuredSea = await rig.postChat('/chat/rooms/project', { agentId: rig.jianId, projectId: wiring.projectId });
  const skyThread = {
    id: ensuredSky.body.thread.clientThreadId, type: 'dm', title: ensuredSky.body.thread.title,
    participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: rig.jianId,
    engineId: 'codex', localConversationId: ensuredSky.body.thread.localConversationId,
    conversationId: null, createdAt: 1000, updatedAt: 2000, unreadCount: 0, pinned: false,
    messages: [], inputSources: [], briefingInputs: [], project: ensuredSky.body.thread.project,
  };
  const seaThread = {
    id: ensuredSea.body.thread.clientThreadId, type: 'dm', title: ensuredSea.body.thread.title,
    participants: ['나', 'Codex'], profileEnabled: true, agentProfileId: rig.jianId,
    engineId: 'codex', localConversationId: ensuredSea.body.thread.localConversationId,
    conversationId: null, createdAt: 1100, updatedAt: 2100, unreadCount: 0, pinned: false,
    messages: [], inputSources: [], briefingInputs: [], project: ensuredSea.body.thread.project,
  };
  const otherThread = {
    id: 'room-other-reask', type: 'dm', title: '다른 대화방',
    participants: ['나', 'Codex'], profileEnabled: false, agentProfileId: null,
    engineId: 'codex', createdAt: 1200, updatedAt: 2200, unreadCount: 0, pinned: false,
    messages: [], inputSources: [], briefingInputs: [],
  };
  rig.state.codex.threads.push(skyThread, seaThread, otherThread);
  rig.setActiveThread(skyThread.id);
  rig.bridge.setDraft('제어반 설치비 포함이야?', skyThread.id);
  const sent1 = await rig.bridge.sendMessage();
  assert.equal(sent1.accepted, true);
  await rig.finishRun(sent1.run, '하늘테크 제어반 설치비는 별도예요.');
  const skyAnswer = skyThread.messages.find(m => m.role === 'assistant');

  const origRead = rig.bridge.readRoomProjectDefault;
  let hookRead = null;
  rig.bridge.readRoomProjectDefault = async function (id, opts) {
    await origRead.call(this, id, opts);
    if (hookRead) {
      const fn = hookRead;
      hookRead = null;
      fn(id);
    }
  };

  // (1) User switches to another room while readRoomProjectDefault awaits -> MUST abort without hijacking room or sending!
  const beforeSwitch = rig.dispatched.length;
  rig.setActiveThread(skyThread.id);
  rig.bridge.setDraft('쓰던 메모', skyThread.id);
  hookRead = () => {
    rig.setActiveThread(otherThread.id);
  };
  const aborted = await rig.bridge.reaskMessageInProject({
    sourceThreadId: skyThread.id,
    messageId: skyAnswer.id,
    target: { kind: 'project', project: wiring },
  });
  assert.equal(aborted, undefined, 'reask must abort when user switches rooms during async preparation');
  assert.equal(rig.dispatched.length, beforeSwitch, 'must NOT dispatch after room switch');
  assert.equal(rig.state.codex.activeThreadId, otherThread.id, 'must stay in the room user switched to');

  // (2) User stays in the same room and keeps typing an unrelated composer draft -> explicit question re-ask STILL sends and keeps the new composer draft!
  rig.setActiveThread(skyThread.id);
  rig.bridge.setDraft('쓰던 메모', skyThread.id);
  hookRead = () => {
    rig.bridge.setDraft('쓰던 메모 계속 입력 중', skyThread.id);
  };
  const ok = await rig.bridge.reaskMessageInProject({
    sourceThreadId: skyThread.id,
    messageId: skyAnswer.id,
    target: { kind: 'project', project: wiring },
  });
  assert.equal(ok?.accepted, true, 'explicit question re-ask must still succeed when only unrelated composer draft changed');
  assert.equal(rig.dispatched.at(-1).text, '제어반 설치비 포함이야?');
  assert.equal(rig.state.codex.activeThreadId, seaThread.id);
  assert.equal(rig.state.codex.threadDrafts[seaThread.id], '쓰던 메모 계속 입력 중', 'updated unrelated composer draft preserved');
  await rig.finishRun(ok.run, '바다산업 배선 설치비 포함이에요.');
});

test('composer focus stays inside textarea when sending routes to a sibling project room of the same Agent, and does not steal focus across different Agents', async (t) => {
  const rig = await createRig(t);
  const focusRestoreSrc = cut(
    "      const newInput = body.querySelector('.egd-codex-input');",
    '      // A draw made inside a frame gets its rAF only in the next one:',
  );
  const skyRoom = {
    id: 'room-sky', type: 'dm', title: '지안 · 하늘테크 제어반',
    profileEnabled: true, agentProfileId: rig.jianId, engineId: 'codex',
    project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: 1000 },
    messages: [], inputSources: [], briefingInputs: [],
  };
  const seaRoom = {
    id: 'room-sea', type: 'dm', title: '지안 · 바다산업 배선',
    profileEnabled: true, agentProfileId: rig.jianId, engineId: 'codex',
    project: { projectId: 'p-sea', title: '바다산업 배선', setAt: 1000 },
    messages: [], inputSources: [], briefingInputs: [],
  };
  const doyunRoom = {
    id: 'room-doyun', type: 'dm', title: '도윤',
    profileEnabled: true, agentProfileId: 'agent-doyun', engineId: 'codex',
    messages: [], inputSources: [], briefingInputs: [],
  };
  rig.state.codex.threads = [skyRoom, seaRoom, doyunRoom];

  const runRestore = ({ fromThreadId, toThread, focused = true, newValue = '' }) => {
    let focusedCount = 0;
    let range = null;
    const newInput = {
      value: newValue,
      focus() { focusedCount += 1; },
      setSelectionRange(a, b, d) { range = [a, b, d]; },
      _syncMention() {},
    };
    const body = { querySelector: sel => (sel === '.egd-codex-input' ? newInput : null) };
    let restoringComposerFocus = false;
    vm.runInNewContext(focusRestoreSrc, {
      body,
      activeThread: toThread,
      inputState: { threadId: fromThreadId, focused, start: 2, end: 2, direction: 'forward' },
      restoringComposerFocus,
      composerViewport: { restore() {} },
      sameAgentStreamThreadIds: rig.sameAgentStreamThreadIds,
    });
    return { focused: focusedCount > 0, range };
  };

  // Same Agent sibling project room switch (sky -> sea) while focused MUST keep focus in newInput!
  const sibling = runRestore({ fromThreadId: 'room-sky', toThread: seaRoom, focused: true, newValue: '' });
  assert.equal(sibling.focused, true, 'focus must stay in composer across same-Agent project room switch');
  assert.deepEqual(sibling.range?.slice(0, 2), [0, 0]);

  // Different Agent (jian -> doyun) MUST NOT carry composer focus across unrelated rooms!
  const otherAgent = runRestore({ fromThreadId: 'room-sky', toThread: doyunRoom, focused: true, newValue: '' });
  assert.equal(otherAgent.focused, false);

  // Switch OFF: sameAgentStreamThreadIds returns false for distinct rooms, preserving legacy behavior!
  rig.state.codex.agentProjectsUi = false;
  const switchOff = runRestore({ fromThreadId: 'room-sky', toThread: seaRoom, focused: true, newValue: '' });
  assert.equal(switchOff.focused, false);
});

test('plan card file gate shows real folder name (not generic 연결된 폴더) in both single room and multi-room stream', () => {
  const planSlice = cut(
    '            const planPlacement = ChatState.planProposalPlacement(',
    '            const controlNotices = ChatState.browserUserControlNoticesFor(',
  );
  const makePlanEntry = (planId, root, relativeGlob) => ({
    planId,
    title: '입고 확인 계획',
    status: 'proposed',
    steps: [{
      taskId: 'step-1',
      title: '파일 확인',
      dependsOn: [],
      gates: [{ gateId: 'g-file', kind: 'file', root, relativeGlob, status: 'waiting' }],
    }],
    detail: 'idle',
    openSteps: [],
    decision: null,
  });

  const runAppend = ({ thread, entries, roomProjects, fileCards }) => {
    const views = [];
    const connectedFolderName = (rootId) => fileCards[rootId] || null;
    const waitFolderSrc = cut('  function waitFolderName(thread, rootId) {', '  // Answers live only in this UI closure');
    const chatRoomProjectState = (th) => roomProjects[th.id] || null;
    const renderChatPlanCard = (entry, _actions, folderName) => {
      const view = ChatState.planProposalView(entry, { folderName });
      views.push(view);
      return view;
    };
    const appendPlanCards = vm.runInNewContext(`(() => {\n${waitFolderSrc}\n${planSlice}\nreturn appendPlanCards;\n})()`, {
      ChatState,
      codex: { planProposals: {} },
      codexBridge: {},
      thread,
      chatRoomProjectState,
      connectedFolderName,
      renderChatPlanCard,
    });
    const appended = [];
    appendPlanCards({ appendChild: (card) => appended.push(card) }, entries);
    return views;
  };

  const skyThread = { id: 'room-sky', messages: [] };
  const seaThread = { id: 'room-sea', messages: [] };

  // Case 1: File card on desk + room project state having .name (and .title) -> must pass a function so taskGateView resolves file card folder name, not '연결된 폴더'
  const singleViews = runAppend({
    thread: skyThread,
    entries: [makePlanEntry('plan-1', 'root-sky', '*.csv')],
    roomProjects: {
      'room-sky': { status: 'ready', value: { status: 'connected', project: { projectId: 'p-sky', name: '하늘테크 제어반', title: '하늘테크 제어반', rootId: 'root-sky' } } },
    },
    fileCards: { 'root-sky': '견적서 폴더' },
  });
  assert.deepEqual(singleViews[0].steps[0].waits, ['견적서 폴더/*.csv 도착 대기']);

  // Case 2: Multi-room stream with no desk File card -> each room resolves its own connected project's folder name for matching rootId, and falls back to '연결된 폴더' for unrelated rootId
  const roomProjects = {
    'room-sky': { status: 'ready', value: { status: 'connected', project: { projectId: 'p-sky', title: '하늘테크 제어반', rootId: 'root-sky' } } },
    'room-sea': { status: 'ready', value: { status: 'connected', project: { projectId: 'p-sea', title: '바다산업 배선', rootId: 'root-sea' } } },
  };
  const skyStreamViews = runAppend({
    thread: skyThread,
    entries: [makePlanEntry('plan-sky', 'root-sky', 'estimate.xlsx'), makePlanEntry('plan-other', 'root-unknown', 'other.csv')],
    roomProjects,
    fileCards: {},
  });
  const seaStreamViews = runAppend({
    thread: seaThread,
    entries: [makePlanEntry('plan-sea', 'root-sea', 'wiring.pdf')],
    roomProjects,
    fileCards: {},
  });
  assert.deepEqual(skyStreamViews[0].steps[0].waits, ['하늘테크 제어반/estimate.xlsx 도착 대기']);
  assert.deepEqual(skyStreamViews[1].steps[0].waits, ['연결된 폴더/other.csv 도착 대기']);
  assert.deepEqual(seaStreamViews[0].steps[0].waits, ['바다산업 배선/wiring.pdf 도착 대기']);
});

test('side panel collapsed/hidden unread guard: switch-OFF parity, multi-card .some() visibility, and HUD open view', () => {
  const cardVisibilitySrc = cut(
    '  function chatCardRoom(card) {',
    "  // The card that is 'this conversation' for a room:",
  );
  const runViewedSrc = cut(
    "            const canvasOpen = state.codex.chatDockMode === 'canvas' || !!state.codex.chatCardEntityId;",
    '            if (!alreadySeen && keys.length > 0 && !isViewed) unreadIncrement = 1;',
  );
  const appendSrc = cut(
    '    const appendMessageToThread = (threadId, message, { countUnread = false } = {}) => {',
    '    const bindMessageToThread = (messageId, threadId) => {',
  );

  function evaluate({ projectsOn, hudOpen = false, hudApp = 'chat', hudView = 'conversation', activeThreadId = 'room-1', threadId = 'room-1', cards = [], activeCardId = null, dockVisible = false, dockLayout = 'tab', dockActiveCard = null, sameStream = false }) {
    const state = {
      hudOpen,
      hudApp,
      codex: {
        chatDockMode: activeCardId ? 'canvas' : 'hud',
        chatCardEntityId: activeCardId,
        activeThreadId,
        hudView,
        liveRevision: 0,
        threads: [
          { id: 'room-1', unreadCount: 0, messages: [] },
          { id: 'room-2', unreadCount: 0, messages: [] },
        ],
      },
    };
    const byId = new Map(cards.map(c => [c.id, c]));
    const pinnedSet = new Set(cards.filter(c => c._pinned).map(c => c));
    const sideDockInstance = {
      isPinned: (card) => pinnedSet.has(card),
      isVisible: () => dockVisible,
      getPlace: () => ({ layoutMode: dockLayout }),
      activeEntry: () => (dockActiveCard ? { card: dockActiveCard } : null),
    };
    const ctx = {
      state,
      document: { getElementById: id => byId.get(id) || null },
      sideDockInstance,
      normalizeHudView: v => (v === 'list' ? 'list' : 'conversation'),
      chatCardsOnDesk: () => cards,
      agentProjectsOn: () => projectsOn,
      sameAgentStreamThreadIds: (a, b) => (a === b ? true : (projectsOn && sameStream)),
      updateThreadById: (id, fn) => {
        state.codex.threads = state.codex.threads.map(t => (t.id === id ? fn(t) : t));
        return state.codex.threads.find(t => t.id === id);
      },
      threadId,
    };
    const script = `(() => {
      ${cardVisibilitySrc}
      ${appendSrc}
      const isViewedRun = (() => {
        ${runViewedSrc}
        return isViewed;
      })();
      const appended = appendMessageToThread(threadId, { id: 'm1', role: 'assistant', content: 'hi' }, { countUnread: true });
      return {
        visiblyShowing: chatCardVisiblyShowing(threadId),
        isViewedRun: Boolean(isViewedRun),
        appendedUnread: appended.unreadCount,
      };
    })()`;
    return vm.runInNewContext(script, ctx);
  }

  // (a) Switch OFF: active card pinned & collapsed in side dock -> MUST match legacy b76e515ce (no unread increment!)
  const dockCard1 = { id: 'card-1', _pinned: true, _chatRoom: { id: 'room-1', view: 'conversation' } };
  const offCollapsedActive = evaluate({
    projectsOn: false, hudOpen: false, activeThreadId: 'room-1', threadId: 'room-1',
    cards: [dockCard1], activeCardId: 'card-1', dockVisible: false, dockActiveCard: dockCard1,
  });
  assert.equal(offCollapsedActive.isViewedRun, true, 'switch OFF: collapsed pinned active card must still count as viewed (b76e515ce parity)');
  assert.equal(offCollapsedActive.visiblyShowing, true, 'switch OFF: chatCardVisiblyShowing falls back to chatCardShowing');

  // Switch OFF: secondary card pinned & behind another tab in side dock -> appendMessageToThread must NOT add unread
  const otherDockCard = { id: 'card-other', _pinned: true };
  const dockCard2 = { id: 'card-2', _pinned: true, _chatRoom: { id: 'room-2', view: 'conversation' } };
  const offHiddenOtherTab = evaluate({
    projectsOn: false, hudOpen: false, activeThreadId: 'room-1', threadId: 'room-2',
    cards: [dockCard2], activeCardId: 'card-1', dockVisible: true, dockLayout: 'tab', dockActiveCard: otherDockCard,
  });
  assert.equal(offHiddenOtherTab.visiblyShowing, true, 'switch OFF: hidden tab card still matches chatCardShowing');
  assert.equal(offHiddenOtherTab.isViewedRun, true, 'switch OFF: syncProtocolRun treats secondary card as viewed');
  assert.equal(offHiddenOtherTab.appendedUnread, 0, 'switch OFF: appendMessageToThread treats secondary card as viewed');

  // (b) Switch ON: 2 cards for the same room: first is collapsed in side dock, second is open on desk -> MUST be visible!
  const deskCard1 = { id: 'card-desk', _pinned: false, _chatRoom: { id: 'room-1', view: 'conversation' } };
  const onTwoCards = evaluate({
    projectsOn: true, hudOpen: false, activeThreadId: 'room-1', threadId: 'room-1',
    cards: [dockCard1, deskCard1], activeCardId: 'card-1', dockVisible: false, dockActiveCard: dockCard1,
  });
  assert.equal(onTwoCards.visiblyShowing, true, 'switch ON: second visible desk card must make chatCardVisiblyShowing true even if first card is hidden in dock');
  assert.equal(onTwoCards.isViewedRun, true, 'switch ON: syncProtocolRun sees room via second visible desk card');

  // Same for non-active room with 2 cards (first hidden in dock, second open on desk)
  const deskCard2 = { id: 'card-desk-2', _pinned: false, _chatRoom: { id: 'room-2', view: 'conversation' } };
  const onTwoCardsSecondary = evaluate({
    projectsOn: true, hudOpen: false, activeThreadId: 'room-1', threadId: 'room-2',
    cards: [dockCard2, deskCard2], activeCardId: 'card-1', dockVisible: false, dockActiveCard: dockCard2,
  });
  assert.equal(onTwoCardsSecondary.visiblyShowing, true, 'switch ON: secondary room visible via second card');
  assert.equal(onTwoCardsSecondary.appendedUnread, 0, 'switch ON: appendMessageToThread must not add unread when second card is visible');

  // Switch ON: ONLY collapsed dock card (no desk card, HUD closed) -> MUST NOT be viewed (unread increments!)
  const onOnlyCollapsed = evaluate({
    projectsOn: true, hudOpen: false, activeThreadId: 'room-1', threadId: 'room-1',
    cards: [dockCard1], activeCardId: 'card-1', dockVisible: false, dockActiveCard: dockCard1,
  });
  assert.equal(onOnlyCollapsed.visiblyShowing, false, 'switch ON: only collapsed dock card is not visibly showing');
  assert.equal(onOnlyCollapsed.isViewedRun, false, 'switch ON: collapsed dock card with HUD closed counts as unread');

  // (c) Switch ON: HUD chat IS open on the active room while pinned side-dock card is collapsed -> MUST be viewed!
  const onHudOpen = evaluate({
    projectsOn: true, hudOpen: true, hudApp: 'chat', activeThreadId: 'room-1', threadId: 'room-1',
    cards: [dockCard1], activeCardId: 'card-1', dockVisible: false, dockActiveCard: dockCard1,
  });
  assert.equal(onHudOpen.isViewedRun, true, 'switch ON: HUD showing active chat must count as viewed even when pinned dock card is collapsed');
});

test('revealChatAnswer does not redraw (which resets scroll) when revealing an answer in the already-active room, while still redrawing for a sibling stream room', () => {
  const revealSrc = cut(
    '  function revealChatAnswer(source) {',
    '  function recordCameraSettleMs() {',
  );
  const runReveal = ({ projectsOn, activeThreadId, targetConversationId, targetAnswerId }) => {
    let redrawCalls = 0;
    let spawnCalls = 0;
    let openedThreadId = null;
    let applied = 0;
    const threads = [
      { id: 'room-sky', type: 'dm', conversationId: 'conv-sky', profileEnabled: true, agentProfileId: 'p-jian', messages: [] },
      { id: 'room-sea', type: 'dm', conversationId: 'conv-sea', profileEnabled: true, agentProfileId: 'p-jian', messages: [] },
    ];
    const state = {
      hudOpen: false,
      hudApp: 'chat',
      codex: {
        activeThreadId,
        hudView: 'conversation',
        threads,
      },
      codexBridge: {
        redrawForRunProjectTalk() { redrawCalls += 1; },
      },
    };
    const ctx = {
      state,
      AgentChatList,
      AgentTalkStream,
      agentProjectsOn: () => projectsOn,
      getCodexThreadById: (codex, id) => codex.threads.find(t => t.id === id) || null,
      agentRoomEmpty: () => false,
      recordChatCard: () => ({ id: 'chat-card-1' }),
      spawnCodexChatCard: () => { spawnCalls += 1; },
      openCodexThreadFromRailSearch: (id) => { openedThreadId = id; },
      revealRecordChatCard: () => false,
      recordCameraSettleMs: () => 420,
      applyChatAnswerReveal: () => { applied += 1; },
      dismissChatReturnCue: () => {},
      window: { setTimeout: () => 1 },
    };
    const ok = vm.runInNewContext(`(() => {\n${streamHelpersSrc}\n${revealSrc}\nreturn revealChatAnswer({ conversationId: ${JSON.stringify(targetConversationId)}, answerId: ${JSON.stringify(targetAnswerId)} });\n})()`, ctx);
    return { ok, redrawCalls, spawnCalls, openedThreadId, applied };
  };

  // Already-open room with switch OFF: MUST NOT call redrawForRunProjectTalk (would trigger rAF scroll reset to bottom)
  const offSameRoom = runReveal({ projectsOn: false, activeThreadId: 'room-sky', targetConversationId: 'conv-sky', targetAnswerId: 'ans-1' });
  assert.equal(offSameRoom.ok, true);
  assert.equal(offSameRoom.spawnCalls, 1);
  assert.equal(offSameRoom.applied, 1);
  assert.equal(offSameRoom.redrawCalls, 0, 'switch OFF: already-open room must not redrawForRunProjectTalk');
  assert.equal(offSameRoom.openedThreadId, null);

  // Already-open room with switch ON: same active room MUST NOT redraw either
  const onSameRoom = runReveal({ projectsOn: true, activeThreadId: 'room-sky', targetConversationId: 'conv-sky', targetAnswerId: 'ans-1' });
  assert.equal(onSameRoom.ok, true);
  assert.equal(onSameRoom.redrawCalls, 0, 'switch ON: already-open active room must not redrawForRunProjectTalk');

  // Sibling room in same Agent stream with switch ON: MUST redraw so stream renders the sibling room answer
  const onSibling = runReveal({ projectsOn: true, activeThreadId: 'room-sea', targetConversationId: 'conv-sky', targetAnswerId: 'ans-1' });
  assert.equal(onSibling.ok, true);
  assert.equal(onSibling.redrawCalls, 1, 'switch ON: sibling stream room must trigger redrawForRunProjectTalk');
  assert.equal(onSibling.openedThreadId, null);

  // Sibling room with switch OFF: opens via rail search without redrawForRunProjectTalk
  const offSibling = runReveal({ projectsOn: false, activeThreadId: 'room-sea', targetConversationId: 'conv-sky', targetAnswerId: 'ans-1' });
  assert.equal(offSibling.ok, true);
  assert.equal(offSibling.redrawCalls, 0);
  assert.equal(offSibling.openedThreadId, 'room-sky');
});

// ── A talk without an Agent (Codex, Claude, Antigravity) goes on as one stream ──
const directRoom = (id, at, more = {}) => ({
  id, type: 'dm', title: id, participants: ['나', 'Codex'], profileEnabled: false, agentProfileId: null, engineId: 'codex',
  createdAt: at, updatedAt: at + 100, unreadCount: 0, pinned: false, inputSources: [], briefingInputs: [],
  messages: [{ id: `${id}-u`, role: 'user', content: '질문', createdAt: at }, { id: `${id}-a`, role: 'assistant', content: '답', createdAt: at + 100 }], ...more,
});

test('Codex and Claude talks are one stream and are read together; forks and Agents are not in it; with either switch off every room stands alone', async (t) => {
  const rig = await createRig(t);
  const { codex } = rig.state;
  const rooms = () => [
    directRoom('r-codex', 1000, { unreadCount: 2 }), directRoom('r-claude', 2000, { engineId: 'claude', unreadCount: 1 }), directRoom('r-now', 3000),
    directRoom('r-fork', 1500, { forkedFrom: { conversationId: 'c1' }, unreadCount: 3 }),
    directRoom('r-jian', 1600, { profileEnabled: true, agentProfileId: rig.jianId, unreadCount: 4 }),
  ];
  const unread = () => codex.threads.map(room => room.unreadCount);

  codex.threads = rooms();
  assert.equal(rig.agentStreamActiveFor(codex.threads[0]), AgentTalkStream.DIRECT_TALK);
  assert.equal(rig.agentStreamActiveFor(codex.threads[1]), AgentTalkStream.DIRECT_TALK);
  assert.equal(rig.agentStreamActiveFor(codex.threads[3]), null, 'a branch stands alone');
  assert.equal(rig.agentStreamActiveFor(codex.threads[4]), rig.jianId);
  assert.equal(rig.agentStreamActiveFor({ ...codex.threads[0], type: 'group' }), null);
  assert.equal(rig.sameAgentStreamThreadIds('r-codex', 'r-claude'), true);
  assert.equal(rig.sameAgentStreamThreadIds('r-codex', 'r-fork'), false);
  assert.equal(rig.sameAgentStreamThreadIds('r-codex', 'r-jian'), false);
  rig.setActiveThread('r-now', { markRead: true });
  assert.deepEqual(unread(), [0, 0, 0, 3, 4]);

  for (const [list, projects] of [[false, false], [true, false], [false, true]]) {
    Object.assign(codex, { agentListUi: list, agentProjectsUi: projects, threads: rooms() });
    assert.deepEqual(codex.threads.map(rig.agentStreamActiveFor), [null, null, null, null, null]);
    assert.equal(rig.sameAgentStreamThreadIds('r-codex', 'r-claude'), false);
    rig.setActiveThread('r-now', { markRead: true });
    assert.deepEqual(unread(), [2, 1, 0, 3, 4], 'only the room that is opened is read');
  }
});

test('an Agent talked to without projects asks the bridge for none, and a room with words saved on this computer is not an empty one', () => {
  const asked = [];
  const line = surface.match(/^  const agentHasProjects = [^\n]*;$/m)?.[0], empty = surface.match(/^  function agentRoomEmpty\(thread\) \{[^\n]*\}$/m)?.[0];
  assert.ok(line && empty);
  const pieces = on => vm.runInNewContext(`${line}\n${empty}\n({ has: agentHasProjects, isEmpty: agentRoomEmpty })`, {
    AgentTalkStream, agentProjectsOn: () => on, AgentProjects: { entrustedTo: (_, id) => { asked.push(id); return [{ projectId: 'p-1' }]; } },
    agentProjects: () => ({ need: () => { asked.push('read'); return { projects: () => [] }; } }), chatRoomUnsaid: thread => !thread.conversationId && !thread.title,
  });
  const { has, isEmpty } = pieces(true);
  assert.deepEqual([...has(AgentTalkStream.DIRECT_TALK)], []);
  assert.deepEqual([...has(null)], []);
  assert.deepEqual(asked, []);
  assert.equal(has('p-jian').length, 1);
  assert.deepEqual(asked, ['read', 'p-jian']);
  assert.equal(isEmpty({ messages: [] }), true);
  assert.equal(isEmpty({ messages: [], localConversationId: 'local-1' }), false, 'its words are only not read yet');
  assert.equal(pieces(false).isEmpty({ messages: [], localConversationId: 'local-1' }), true, 'with the switch off the list judges it as before');
});

// The part of the source that reads rooms behind the log, with a store that answers when the test says so.
function readingRig(rooms) {
  const waiting = [], state = { codex: { threads: rooms, connected: true, localHistoryStatus: 'ready', _localHistoryScanSeq: 1, agentListUi: true, agentProjectsUi: true } };
  const redraws = [];
  const { bridge, readRooms } = vm.runInNewContext(`${streamHelpersSrc}
    const bridge = { ${cut('      async loadOlderRoomHistory(threadId', '      // What is attached in a room and not sent yet')} redrawForRunProjectTalk() { redraws.push(1); } };
    ({ bridge, readRooms: readAgentStreamRooms })`, {
    state, redraws, AgentTalkStream, AgentChatList, agentProjectsOn: () => true, agentRoomEmpty: () => false,
    getCodexThreadById: (codex, id) => codex.threads.find(room => room.id === id) || null,
    refreshLocalHistoryForThread: thread => new Promise((done, fail) => waiting.push({ id: thread.id, thread, done, fail })),
  });
  const settle = () => new Promise(done => setImmediate(done));
  const answer = async (words) => {
    const next = waiting.shift();
    if (words instanceof Error) next.fail(words);
    else { if (words) next.thread.messages = words; next.done(!!words); }
    await settle();
  };
  return { state, bridge, waiting, redraws, answer, settle, read: (openId = null) => [...readRooms(state.codex.threads, bridge, openId)].map(room => room.id) };
}
const unreadRoom = (id, at) => directRoom(id, at, { messages: [], localConversationId: `local-${id}` });

test('rooms in the middle of the stream are read behind it, the newest first and two at a time, each once', async () => {
  const rig = readingRig([unreadRoom('r1', 1000), directRoom('r2', 2000), unreadRoom('r3', 3000), unreadRoom('r4', 4000), { ...unreadRoom('r5', 5000), resuming: true }]);
  assert.deepEqual(rig.read(), ['r1', 'r3', 'r4'], 'these are said to be on their way');
  assert.deepEqual(rig.waiting.map(item => item.id), ['r4', 'r3']);
  assert.deepEqual(rig.read(), ['r1', 'r3', 'r4']);
  assert.equal(rig.waiting.length, 2, 'drawn again meanwhile: nothing is asked twice');
  await rig.answer([{ id: 'm', role: 'user', content: '말', createdAt: 4000 }]);
  assert.deepEqual(rig.waiting.map(item => item.id), ['r3', 'r1']);
  await rig.answer(null); // nothing could be read
  assert.ok(rig.redraws.length > 0, 'the line that said it was on its way goes');
  assert.deepEqual(rig.read(), ['r1']);
  await rig.answer(new Error('store'));
  assert.deepEqual(rig.read(), []);
  assert.equal(rig.waiting.length, 0, 'not asked again by itself');
  rig.state.codex._localHistoryScanSeq = 2; // the rooms were read again
  assert.deepEqual(rig.read(), ['r1', 'r3']);
});

test('what was asked for is remembered for the last reading of the rooms only, however often they are read again', async () => {
  const rig = readingRig([unreadRoom('r1', 1000), unreadRoom('r2', 2000), unreadRoom('r3', 3000)]);
  for (let scan = 1; scan <= 5; scan += 1) {
    rig.state.codex._localHistoryScanSeq = scan;
    assert.deepEqual(rig.read(), ['r1', 'r2', 'r3'], `reading ${scan}: each is asked for again`);
    while (rig.waiting.length) await rig.answer(null);
    assert.deepEqual([rig.read(), rig.waiting.length], [[], 0], `reading ${scan}: once`);
    assert.deepEqual([...rig.bridge._olderHistoryAttempted].sort(), ['r1', 'r2', 'r3'].map(id => `${id}:local-${id}:${scan}`));
  }
});

test('the talk that was opened is read before the others, also when they were waiting already', async () => {
  const rig = readingRig(Array.from({ length: 6 }, (_, i) => unreadRoom(`r${i + 1}`, (i + 1) * 1000)));
  rig.read('r2');
  assert.deepEqual(rig.waiting.map(item => item.id), ['r2', 'r6']);
  rig.read('r1'); // another one was opened meanwhile
  await rig.answer(null);
  assert.deepEqual(rig.waiting.map(item => item.id), ['r6', 'r1']);
});

test('a room that could not be read is known as such until it is read, or the rooms are read again; the one that waits longest comes first', async () => {
  const rig = readingRig([unreadRoom('r1', 1000), unreadRoom('r2', 2000)]), { bridge } = rig, missed = () => [...bridge.missedRoomHistory()];
  assert.deepEqual(missed(), []);
  const press = async (id, words) => { const read = bridge.loadOlderRoomHistory(id); await rig.answer(words); return read; };
  assert.equal(await press('r2', null), false);
  assert.equal(await press('r1', new Error('store')), false);
  assert.deepEqual(missed(), ['r2', 'r1']);
  await press('r2', null);
  assert.deepEqual(missed(), ['r1', 'r2'], 'asked for again in turn');
  assert.equal(await press('r1', [{ id: 'm', role: 'user', content: '말', createdAt: 1000 }]), true);
  assert.deepEqual(missed(), ['r2']);
  rig.state.codex._localHistoryScanSeq = 2;
  assert.deepEqual(missed(), []);
  rig.state.codex.connected = false;
  assert.equal(await bridge.loadOlderRoomHistory('r2'), false);
  assert.deepEqual(missed(), [], 'without the bridge nothing was asked for');
  rig.state.codex.connected = true;
  rig.read();
  await rig.answer(null);
  assert.deepEqual(missed(), ['r2'], 'one read behind the log is known the same way');
});

test('opening a talk marks its stream as read; which rooms had something new is kept for the draw that follows', () => {
  const rooms = () => [directRoom('r1', 1000), directRoom('r2', 2000, { unreadCount: 1 }), directRoom('r3', 3000, { unreadCount: 2 }), directRoom('r-fork', 4000, { forkedFrom: { conversationId: 'c' }, unreadCount: 1 })];
  const codex = { threads: rooms(), agentListUi: true, agentProjectsUi: true };
  const rig = vm.runInNewContext(`${streamHelpersSrc}\n${markReadSrc}\n({ markThreadRead, drawnAgentStreamNews, forgetAgentStreamRooms })`, {
    state: { codex }, AgentTalkStream, AgentChatList, agentProjectsOn: () => codex.agentProjectsUi, agentRoomEmpty: () => false,
    getCodexThreadById: (from, id) => from.threads.find(room => room.id === id) || null, withPreservedThreadUpdatedAt: run => run(),
    updateThreadById: (id, change) => { codex.threads = codex.threads.map(room => (room.id === id ? change(room) : room)); },
  });
  const drawn = id => [...rig.drawnAgentStreamNews(id)];
  rig.markThreadRead('r1');
  assert.deepEqual(codex.threads.map(room => room.unreadCount), [0, 0, 0, 1]);
  rig.markThreadRead('r1'); // seen once more before it was drawn
  assert.deepEqual(drawn('r1'), ['r2', 'r3']);
  assert.deepEqual(drawn('r1'), ['r2', 'r3'], 'and for a second place that shows it');
  assert.deepEqual(drawn('r2'), []);
  rig.markThreadRead('r1');
  assert.deepEqual(drawn('r1'), [], 'opened again later: nothing is new');
  // Back in the list, what was drawn is let go: the way back from there shows the talk without the far ones. What nobody has seen drawn is kept.
  const card = { isConnected: true }, other = { isConnected: true }, drawnIn = (id, body) => [...rig.drawnAgentStreamNews(id, body)];
  const opened = () => { codex.threads = rooms(); rig.markThreadRead('r1'); };
  opened(); rig.forgetAgentStreamRooms(card);
  assert.deepEqual(drawnIn('r1', card), ['r2', 'r3'], 'not drawn yet');
  rig.forgetAgentStreamRooms(card);
  assert.deepEqual(drawnIn('r1', card), []);
  opened(); drawn('r1'); rig.forgetAgentStreamRooms({});
  assert.deepEqual(drawn('r1'), [], 'also where the place it was drawn in is not told');
  // A second card shows its list and is drawn again with every step: the talk on the first one keeps what it shows.
  opened(); drawnIn('r1', card); rig.forgetAgentStreamRooms(other); rig.forgetAgentStreamRooms(other);
  assert.deepEqual(drawnIn('r1', card), ['r2', 'r3']);
  drawnIn('r-fork', card); rig.forgetAgentStreamRooms(other);
  assert.deepEqual(drawnIn('r1', card), [], 'the first one went on to another talk');
  opened(); drawnIn('r1', card); card.isConnected = false; rig.forgetAgentStreamRooms(other);
  assert.deepEqual(drawnIn('r1', other), [], 'the card that showed it is closed');
  Object.assign(codex, { threads: rooms(), agentProjectsUi: false });
  rig.markThreadRead('r3');
  assert.deepEqual(drawn('r3'), [], 'with the switch off nothing is kept');
});

test('while the rooms are being read anyway, or nothing can be read, the log asks for nothing by itself; a press asks again, and two presses ask once', async () => {
  const rig = readingRig([unreadRoom('r1', 1000)]);
  for (const now of [{ localHistoryStatus: 'loading' }, { localHistoryStatus: 'unsupported' }, { connected: false }]) {
    Object.assign(rig.state.codex, { localHistoryStatus: 'ready', connected: true }, now);
    assert.deepEqual(rig.read(), []);
    await rig.settle();
    assert.equal(rig.waiting.length, 0);
  }
  Object.assign(rig.state.codex, { localHistoryStatus: 'error', connected: true });
  assert.deepEqual(rig.read(), ['r1'], 'the list of rooms failed, the words of one may still be there');
  await rig.answer(null);
  assert.deepEqual(rig.read(), []);

  const first = rig.bridge.loadOlderRoomHistory('r1'), second = rig.bridge.loadOlderRoomHistory('r1');
  assert.equal(rig.waiting.length, 1);
  await rig.answer([{ id: 'm', role: 'user', content: '말', createdAt: 1000 }]);
  assert.deepEqual([await first, await second], [true, true]);
  assert.equal(await rig.bridge.loadOlderRoomHistory('nowhere'), false);
});
