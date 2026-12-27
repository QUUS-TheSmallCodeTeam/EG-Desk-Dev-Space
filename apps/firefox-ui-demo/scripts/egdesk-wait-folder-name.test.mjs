// A plan and the task list say which folder they wait on. With no File card open that is the folder of the project the conversation runs in, by its own name on the disk:
// a project may be called something else. The project value is the one the server makes, passed through the screen's own check.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const text = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const source = text('../overlay/JS/eg-desk-surface.uc.js'), server = text('../helper/egdesk-file-http.mjs');
const cut = (from, to, of = source) => {
  const i = of.indexOf(from), j = of.indexOf(to, i + from.length);
  assert.ok(i >= 0 && j > i, from);
  return of.slice(i, j);
};
const projectView = new Function('path', `${cut('  const projectView = (', '  async function roomDefaultView(', server)}\nreturn projectView;`)(path);
const folders = cut('  // A file condition names its folder as the File card that connected it does.', '  // Answers live only in this UI closure');
const plans = cut('            const planPlacement = ChatState.planProposalPlacement(', '            const controlNotices = ChatState.browserUserControlNoticesFor(');
const list = cut('        const taskBoard = renderChatTaskBoard(', '        if (taskBoard) {');
const check = vm.runInNewContext(`const CHAT_ROOM_PROJECT_UNAVAILABLE = 'unavailable'; ${cut('  function normalizeChatRoomProjectDefault(value, roomId) {', '  function chatRoomProjectSendBlock(thread) {')}; normalizeChatRoomProjectDefault`, {});

// The room's project as GET .../room-default answers it, then as the screen keeps it.
const roomProject = ({ title = '하늘테크 제어반', folder = '/일/하늘테크 제어반', status = 'connected' } = {}) => check({ roomId: 'room-sky', status, source: 'room', inheritance: null, override: { projectId: 'p-sky' },
  project: projectView({ id: 'p-sky', title, workspaceRoot: folder, scripts: [] }, 'room', status === 'connected'
    ? { status, root: { rootId: 'root-sky', directoryId: 'd', displayPath: folder, saveAsAvailable: true, capability: 'rw' } } : { status, reason: 'moved' }) }, 'room-sky');
const gate = root => ({ gateId: 'file', kind: 'file', root, relativeGlob: '배선도/*.pdf', status: 'waiting' });
const board = root => ChatState.taskBoardWithState(null, { graph: { graphId: 'graph-a', requestId: 'q', runId: 'r', parentTaskId: null, requestedBy: 'agent-plan', activated: true, cancelRequested: false, recoveryHold: false,
  tasks: [{ taskId: 'wiring', ownerId: 'agent', dependsOn: [], status: 'waiting-on-dependency', gates: [gate(root)] }] } });

// What the plan card and the task list each say of the wait, drawn by the lines of the screen that hand them the folder's name.
function says({ value = null, card = null, root = 'root-sky' } = {}) {
  const said = {}, thread = { id: 'room-sky', messages: [] };
  const context = { ChatState, codex: { planProposals: {}, taskBoard: board(root) }, codexBridge: {}, thread, activeThread: thread, conversation: { appendChild() {} },
    document: { querySelectorAll: selector => (selector === '.egd-file-card' && card ? [{ _fileRecord: { root: card } }] : []) }, chatRoomProjectState: room => (value && room?.id === 'room-sky' ? { status: 'ready', value } : null),
    renderChatPlanCard: (entry, _actions, folderName) => { said.plan = ChatState.planProposalView(entry, { folderName }).steps[0].waits[0]; return {}; },
    renderChatTaskBoard: (codex, _actions, folderName) => { said.list = ChatState.taskBoardView(codex.taskBoard, { folderName }).groups[0].tasks[0].conditions[0].text; return {}; } };
  const plan = { planId: 'plan-1', title: '배선 확인', status: 'proposed', detail: 'idle', openSteps: [], decision: null, steps: [{ taskId: 'wiring', title: '배선도 확인', dependsOn: [], gates: [gate(root)] }] };
  vm.runInNewContext(`${folders}\n{ ${plans}\nappendPlanCards({ appendChild() {} }, [plan]); }\n{ ${list} }`, { ...context, plan });
  return said;
}
const both = words => ({ plan: words, list: words });

test('the folder is called what it is called on the disk, also when its project was given another name', () => {
  assert.deepEqual(says({ value: roomProject() }), both('하늘테크 제어반/배선도/*.pdf 도착 대기'));
  assert.deepEqual(says({ value: roomProject({ title: '하늘 3분기 견적' }) }), both('하늘테크 제어반/배선도/*.pdf 도착 대기'), 'no such folder as 하늘 3분기 견적');
  assert.deepEqual(says({ value: roomProject({ title: '배선', folder: '/일/바다산업/' }) }), both('바다산업/배선도/*.pdf 도착 대기'));
  assert.deepEqual(says({ value: roomProject({ title: '컴퓨터 전체', folder: '/' }) }), both('컴퓨터 전체/배선도/*.pdf 도착 대기'), 'a folder without a name of its own: the project says it');
});

test('an open File card names its folder first; a folder that is not known here is named plainly', () => {
  const renamed = roomProject({ title: '하늘 3분기 견적' });
  assert.deepEqual(says({ value: renamed, card: { rootId: 'root-sky', name: '견적서 폴더' } }), both('견적서 폴더/배선도/*.pdf 도착 대기'));
  const plain = both('연결된 폴더/배선도/*.pdf 도착 대기');
  assert.deepEqual(says({ value: renamed, root: 'root-else' }), plain, 'another folder than the one of this project');
  assert.deepEqual(says(), plain, 'the project of the conversation has not been read');
  assert.deepEqual(says({ value: roomProject({ status: 'unavailable' }) }), plain, 'a project whose folder cannot be reached');
});
