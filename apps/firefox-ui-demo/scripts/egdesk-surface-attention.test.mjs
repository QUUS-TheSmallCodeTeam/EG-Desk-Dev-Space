import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as Attention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs';
import * as Keys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardAgents from '../overlay/resources/EGDeskBoardAgents.sys.mjs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = read('../overlay/JS/eg-desk-surface.uc.js');
const css = read('../overlay/CSS/eg-desk-surface.uc.css');
const ev = (event, runId, details = {}) => ({ v: 2, event, runId, details });

test('UX-06 attention: only events that need the person', () => {
  assert.equal(Attention.attentionReason(ev('approval.required', 'r1')), 'approval');
  assert.equal(Attention.attentionReason(ev('userInput.required', 'r1')), 'input');
  assert.equal(Attention.attentionReason(ev('run.completed', 'r1', { status: 'blocked' }), { chatVisible: true }), 'blocked');
  assert.equal(Attention.attentionReason(ev('run.completed', 'r1'), { chatVisible: false }), 'finished');
  assert.equal(Attention.attentionReason(ev('run.completed', 'r1', { status: 'failed' }), { chatVisible: false }), 'failed');
  assert.equal(Attention.attentionReason(ev('run.completed', 'r1'), { chatVisible: true }), null);
  assert.equal(Attention.attentionReason(ev('message.delta', 'r1')), null);
  assert.equal(Attention.attentionReason(ev('run.completed', 'r1', { status: 'cancelled' }), { chatVisible: false }), null);
});

test('UX-06 attention: dedupe per run, one notice with a count, dismiss clears', () => {
  let model = Attention.emptyAttention();
  assert.equal(Attention.attentionNotice(model), null);
  model = Attention.noteChatEvent(model, ev('approval.required', 'r1'), { agentName: '리서치' });
  model = Attention.noteChatEvent(model, ev('approval.required', 'r1'), { agentName: '리서치' });
  assert.equal(Attention.attentionNotice(model).count, 1);
  const same = Attention.noteChatEvent(model, ev('message.delta', 'r1'));
  assert.equal(same, model, 'unrelated events leave the model as is');
  model = Attention.noteChatEvent(model, ev('run.completed', 'r2'), { chatVisible: false });
  const notice = Attention.attentionNotice(model);
  assert.equal(notice.count, 2);
  assert.equal(notice.agentName, 'Agent');
  assert.equal(notice.line, '작업을 마쳤습니다.');
  assert.match(notice.label, /외 1건/);
  model = Attention.noteChatEvent(model, ev('approval.resolved', 'r1'));
  assert.equal(Attention.attentionNotice(model).count, 1);
  assert.equal(Attention.noteChatEvent(model, { event: 'approval.required' }), model, 'no run id, no notice');
  assert.equal(Attention.attentionNotice(Attention.dismissAttention()), null);
});

test('UX-06 attention: wired into the surface through the peek hook and the Esc registry', () => {
  assert.match(surfaceJs, /ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/surface\/EGDeskSurfaceAttention\.mjs', \{ global: 'current' \}\)/);
  assert.match(surfaceJs, /if \(run\) \{ syncProtocolRun\(run\); emit\(\); \}\n\s+state\.noteChatAttention\?\.\(event, run\);/);
  assert.match(surfaceJs, /state\.peekChatForAttention\?\.\(\)/);
  assert.match(surfaceJs, /registerEscapeLayer\(\{ id: 'attention-notice', kind: 'popover',/);
  assert.equal(Keys.escapeLayerSpec('attention-notice').kind, 'popover');
  const block = surfaceJs.slice(surfaceJs.indexOf('let attentionModel'), surfaceJs.indexOf("id: 'attention-notice'"));
  assert.doesNotMatch(block, /\.focus\(|Audio|play\(|localStorage|Services\.prefs|setStringPref/, 'no focus steal, sound or storage');
  assert.ok(css.indexOf('#egd-attention-notice {') > 0 && css.indexOf('#egd-attention-notice {') < css.indexOf(':root.egd-maximize-hud-peek #egd-hud {'),
    'CSS sits next to the Chat peek rules');
});

test('UX-06 attention: Agent name from the run, room members or room profile; top from the top bar', () => {
  assert.equal(Attention.attentionAgentName({ run: { agentName: ' Mina ' } }), 'Mina');
  const members = [{ kind: 'user', role: 'owner' }, { kind: 'agent', profileId: 'p-a', label: 'Ara' }, { kind: 'agent', profileId: 'p-b', label: 'Bo' }];
  assert.equal(Attention.attentionAgentName({ run: { agentProfileId: 'p-b' }, members }), 'Bo');
  assert.equal(Attention.attentionAgentName({ run: {}, members: [{ kind: 'agent', label: 'Solo' }] }), 'Solo');
  assert.equal(Attention.attentionAgentName({ run: {}, members, roomProfile: { name: 'Room' } }), 'Room');
  assert.equal(Attention.attentionAgentName({ run: null }), 'Agent');
  assert.equal(Attention.attentionNoticeTop({ bottom: 44.4 }), 52);
  assert.equal(Attention.attentionNoticeTop({ bottom: 60 }), 68);
  assert.equal(Attention.attentionNoticeTop(null), 52);
  assert.match(surfaceJs, /agentName: attentionAgentNameFor\(run\)/);
  assert.match(surfaceJs, /node\.style\.top = `\$\{SurfaceAttention\.attentionNoticeTop\(document\.getElementById\('egd-desk-rail'\)\?\.getBoundingClientRect\(\)\)\}px`/);
});

test('the notice says what is asked, in the words the list of conversations has for it', () => {
  const said = (event, context) => Attention.attentionNotice(Attention.noteChatEvent(Attention.emptyAttention(), event, { agentName: '도윤', roomId: 'room-1', chatVisible: false, ...context }));
  const mail = said(ev('approval.required', 'r1'), { asked: '방문 견적을 부탁하는 메일을 보내려고 합니다.' });
  assert.deepEqual([mail.line, mail.label], ['승인 대기: 방문 견적을 부탁하는 메일을 보내려고 합니다.', '도윤: 승인 대기: 방문 견적을 부탁하는 메일을 보내려고 합니다. 대화 열기']);
  assert.equal(said(ev('userInput.required', 'r1'), { asked: '부가세를\n  넣을까요?' }).line, '답변 대기: 부가세를 넣을까요?');
  assert.equal(said(ev('run.completed', 'r1'), { heldAsk: true, asked: '표.xlsx 지우기' }).line, '승인 대기: 표.xlsx 지우기', 'a run that ended with a question');
  for (const none of [undefined, null, '', ' \n', 7]) assert.equal(said(ev('approval.required', 'r1'), { asked: none }).line, '승인을 기다리고 있습니다.', 'asked without words');
  for (const [status, line] of [['completed', '작업을 마쳤습니다.'], ['failed', '작업이 실패했습니다.'], ['blocked', '작업이 막혀 확인이 필요합니다.']]) {
    assert.equal(said(ev('run.completed', 'r1', { status }), { asked: '부가세를 넣을까요?' }).line, line, 'how it ended is no question');
  }
  assert.match(surfaceJs, /asked: attentionAskedBy\(run\),/);
  assert.match(surfaceJs, /return run && typeof codexRunAsked === 'function' \? sanitizeInspectText\(stripMarkdown\(codexRunAsked\(run\)\)\) : '';/, 'masked like all words shown away from where they were said');
});

const cut = name => surfaceJs.match(new RegExp(`^  function ${name}\\([^]*?^  \\}`, 'm'))[0];

test('going to a Board that waits for the person, the notice says what is asked there; a question that is in sight already says itself', () => {
  const question = (runId, room, words) => ({ runId, localThreadId: room, status: 'running', pendingUserInputs: [{ userInputId: `q-${runId}`, status: 'pending', questions: [{ questionId: 'q1', question: words }] }] });
  const runs = { r1: question('r1', 'bank', '어느 은행 내역으로 맞출까요?'), r2: question('r2', 'sheet', '부가세를 넣을까요?'), r3: question('r3', 'elsewhere', '몇 시로 잡을까요?'), r4: { runId: 'r4', localThreadId: 'busy', status: 'running' } };
  runs.r5 = { runId: 'r5', localThreadId: 'mail', status: 'running', pendingApprovals: [{ approvalId: 'a', status: 'pending', command: '메일 보내기' }] };
  const boards = { bank: 'close', sheet: 'close', busy: 'close', elsewhere: 'move', mail: 'mail' };
  const threads = Object.fromEntries(Object.entries(boards).map(([id, boardId]) => [id, { id, type: 'dm', conversationId: `c-${id}`, boardId }]));
  const words = { r1: '어느 은행 내역으로 맞출까요?', r2: '부가세를 넣을까요?', r3: '몇 시로 잡을까요?', r5: '메일 보내기' };
  const go = (boardId, drawn = {}) => {
    const asks = Object.entries(drawn).map(([runId, over]) => { const ask = { dataset: { runId }, getBoundingClientRect: () => ({ left: 10, top: 10, width: 200, height: 90 }), contains: node => node === ask, over }; return ask; });
    const document = { querySelectorAll: () => asks, elementFromPoint: () => asks.find(ask => !ask.over) || null };
    return new Function('SurfaceAttention', 'ChatState', 'BoardAgents', 'state', 'getCodexThreadById', 'attentionAgentNameFor', 'attentionAskedBy', 'document', 'boardId', `let attentionModel = SurfaceAttention.emptyAttention(), shown;
      const renderAttentionNotice = () => { shown = SurfaceAttention.attentionNotice(attentionModel); }; ${cut('talksAtWork')} ${cut('sayBoardWaits')} sayBoardWaits(boardId); return { shown, next: SurfaceAttention.nextAttention(attentionModel) };`)(
      Attention, ChatState, BoardAgents, { codex: { connected: true, chatProtocol: { runs } } }, (_codex, id) => threads[id] || null, () => 'Codex', run => words[run.runId], document, boardId);
  };
  const both = go('close');
  assert.deepEqual([both.shown.line, both.shown.count, both.next.roomId, both.next.asks], ['답변 대기: 부가세를 넣을까요?', 2, 'sheet', true], 'two talks wait there, and one is only at work');
  const move = go('move');
  assert.deepEqual([move.shown.line, move.shown.count, move.next.runId], ['답변 대기: 몇 시로 잡을까요?', 1, 'r3']);
  assert.equal(go('mail').shown.line, '승인 대기: 메일 보내기');
  assert.equal(go('quiet').shown, null, 'nothing waits there');
  assert.equal(go('close', { r2: false }).shown.line, '답변 대기: 어느 은행 내역으로 맞출까요?', 'the one in sight is left out');
  assert.equal(go('move', { r3: true }).shown.line, '답변 대기: 몇 시로 잡을까요?', 'under another card it is not in sight');
});

test('pointed at, the notice shows where it is asked: the Board of that talk and the cards it works with', () => {
  const threads = { bank: { id: 'bank', type: 'dm', boardId: 'close' }, loose: { id: 'loose', type: 'dm' } }, cards = { bank: [{ id: 'sheet' }, { id: 'memo' }], loose: [] };
  const node = { dataset: {}, style: {}, childNodes: [], append() {}, setAttribute() {}, remove() { node.dataset = { egdLeads: 'gone' }; } }, drawn = [];
  const document = { getElementById: id => (id === 'egd-attention-notice' ? node : null), createElement: () => ({}) };
  const draw = model => new Function('SurfaceAttention', 'BoardAgents', 'state', 'getCodexThreadById', 'talkRoomCards', 'document', 'attentionModel', 'deskTouchLinks', `${cut('talkLeads')} ${cut('renderAttentionNotice')} renderAttentionNotice();`)(
    Attention, BoardAgents, { codex: {} }, (_codex, id) => threads[id] || null, id => cards[id] || [], document, model, { refresh: () => drawn.push(node.dataset.egdLeads) });
  const leads = (roomId) => {
    draw(Attention.noteChatEvent(Attention.emptyAttention(), ev('userInput.required', 'r1'), { agentName: 'Codex', roomId, asked: '어느 은행 내역으로 맞출까요?' }));
    return node.dataset.egdLeads;
  };
  assert.equal(leads('bank'), 'board:close card:sheet card:memo');
  assert.equal(leads('loose'), undefined, 'a talk that is tied to nothing leads nowhere, whatever stood there before');
  assert.equal(leads(null), undefined);
  draw(Attention.emptyAttention());
  assert.deepEqual(drawn, ['board:close card:sheet card:memo', undefined, undefined, 'gone'], 'what the Desk shows of it follows each time, and goes with the notice');
});

// A plan of three steps on the Board 'hire': the second asks something, the third waits for a sign-in, the first is done.
const gate = (gateId, kind, more = {}) => ({ gateId, kind, status: 'waiting', ...more });
const planned = (steps, more = {}) => ({ seen: 1, graphs: [{ graphId: 'plan-hire', order: 1, boardId: 'hire', titles: { a: '질문 모으기', b: '면접 순서 정하기', c: '시간 알리기' }, planTitle: '면접 준비', approvals: [], stateRev: 1, rev: 1,
  graph: { graphId: 'plan-hire', runId: 'r', activated: true, cancelRequested: false, recoveryHold: false, tasks: Object.entries(steps).map(([taskId, gates]) => ({ taskId, status: gates ? 'waiting-on-dependency' : 'completed', approvalRequested: false, gates: gates || [] })) }, ...more }] });
const ASKS = { a: null, b: [gate('pick', 'userAction', { label: '누구부터 볼까요?' })], c: [gate('in', 'oauth', { origin: 'https://mail.example.com' })] };
const plans = (taskBoard, more = {}) => {
  const threads = [{ id: 'chat', type: 'dm', conversationId: 'c-chat' }, { id: 'hiring', type: 'dm', conversationId: 'c-hiring' }];
  const state = { codex: { connected: true, threads, activeThreadId: 'chat', chatProtocol: { runs: {} }, taskBoard, planProposals: { plans: [{ planId: 'p', graphId: 'plan-hire', conversationId: 'c-hiring', order: 1 }] }, ...more } };
  const document = { querySelectorAll: () => more.rows || [], elementFromPoint: () => more.rows?.[0] || null }, opened = [], drawn = [];
  const byId = (codex, id) => codex.threads.find(thread => thread.id === id) || null;
  const desk = new Function('SurfaceAttention', 'ChatState', 'BoardAgents', 'TaskSlips', 'state', 'getCodexThreadById', 'getActiveCodexThread', 'sanitizeInspectText', 'attentionAgentNameFor', 'attentionAskedBy', 'agentListOn', 'openCodexThreadFromRailSearch', 'openAttentionNotice', 'document', 'drawn', `let attentionModel = SurfaceAttention.emptyAttention();
    const notice = () => SurfaceAttention.attentionNotice(attentionModel), renderAttentionNotice = () => drawn.push(notice()?.line || null);
    ${['chatTaskLine', 'talksAtWork', 'stepRunId', 'stepsWaiting', 'dropAnsweredSteps', 'showAsked', 'pressAttentionNotice', 'sayBoardWaits'].map(cut).join('\n')}
    return { sayBoardWaits, pressAttentionNotice, dropAnsweredSteps, notice };`)(
    Attention, ChatState, BoardAgents, { openAtStep: step => opened.push(step.taskId) }, state, byId, codex => byId(codex, codex.activeThreadId), text => text, () => 'Codex', () => '', () => more.agentList === true, room => opened.push(room), () => opened.push('as it was left'), document, drawn);
  return { ...desk, codex: state.codex, opened, drawn };
};

test('going to a Board where only a planned step waits, the notice says what it asks, in the words of the list of steps', () => {
  const desk = plans(planned(ASKS));
  desk.sayBoardWaits('close');
  assert.equal(desk.notice(), null, 'nothing waits on that Board');
  desk.sayBoardWaits('hire');
  assert.deepEqual([desk.notice().agentName, desk.notice().line, desk.notice().count], ['면접 준비', '로그인 완료 대기 · mail.example.com', 2]);
  const one = plans(planned({ ...ASKS, c: [gate('after', 'task', { taskId: 'b' })] }));
  one.sayBoardWaits('hire');
  assert.deepEqual([one.notice().line, one.notice().label], ['확인 대기 · 누구부터 볼까요?', '면접 준비: 확인 대기 · 누구부터 볼까요? 대화 열기'], 'a step that waits for another step asks nothing');
  const board = planned({ a: null, b: [gate('yes', 'approval')] }, { approvals: [{ approvalId: 'ok', taskId: 'b', status: 'pending' }] });
  Object.assign(board.graphs[0].graph.tasks[1], { status: 'approval-required', approvalRequested: true });
  const approval = plans(board);
  approval.sayBoardWaits('hire');
  assert.equal(approval.notice().line, '승인 대기: 면접 순서 정하기');
  const row = { _egdSlip: { graphId: 'plan-hire', taskId: 'b' }, dataset: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 60 }), contains: node => node === row };
  const seen = plans(planned({ ...ASKS, c: null }), { rows: [row] });
  seen.sayBoardWaits('hire');
  assert.equal(seen.notice(), null, 'the list of steps is in sight and says it already');
});

test('a press on what a planned step asks opens the talk its plan came from, with the list of steps at that step', () => {
  for (const agentList of [false, true]) {
    const desk = plans(planned(ASKS), { agentList });
    desk.sayBoardWaits('hire');
    desk.pressAttentionNotice();
    assert.deepEqual([desk.opened, desk.codex.taskBoardOpen, desk.codex.revealMessage, desk.notice().line], [['c', 'hiring'], true, null, '확인 대기 · 누구부터 볼까요?'], 'what else waits keeps its line');
  }
  const line = plans(planned({ ...ASKS, c: null }));
  line.sayBoardWaits('hire');
  line.pressAttentionNotice();
  assert.deepEqual([line.opened, line.codex.taskBoardOpen, line.notice()], [['hiring'], false, null], 'one question with nothing to write stands in the folded line, with its answer');
  const bare = plans(planned(ASKS), { planProposals: { plans: [] } });
  bare.sayBoardWaits('hire');
  bare.pressAttentionNotice();
  assert.deepEqual(bare.opened, ['c', 'chat'], 'a plan of no known talk: the list stands in every talk');
});

test('a planned step that was answered leaves the notice; a question of a talk stays', () => {
  const desk = plans(planned(ASKS));
  desk.sayBoardWaits('hire');
  desk.dropAnsweredSteps();
  assert.deepEqual([desk.notice().count, desk.drawn.length], [2, 1], 'nothing was answered, and nothing is drawn');
  desk.codex.connected = false;
  desk.dropAnsweredSteps();
  assert.deepEqual([desk.notice().line, desk.notice().count], ['로그인 완료 대기 · mail.example.com', 2], 'a lost connection does not clear unanswered step notices');
  desk.codex.connected = true;
  desk.dropAnsweredSteps();
  assert.deepEqual([desk.notice().line, desk.notice().count], ['로그인 완료 대기 · mail.example.com', 2], 'reconnecting keeps still-waiting step notices');
  desk.codex.taskBoard = planned({ ...ASKS, c: null });
  desk.dropAnsweredSteps();
  assert.deepEqual([desk.notice().line, desk.notice().count], ['확인 대기 · 누구부터 볼까요?', 1]);
  desk.codex.taskBoard = planned({ a: null, b: null, c: null });
  desk.dropAnsweredSteps();
  assert.equal(desk.notice(), null);
  assert.match(surfaceJs, /if \(typeof dropAnsweredSteps === 'function'\) dropAnsweredSteps\(\);/);
});

test('with the virtual look off, a visible task row or folded one-line wait suppresses duplicate board notices via dataset.runId', () => {
  const makeNode = (tag, props = {}, ...children) => {
    const node = {
      tag,
      className: props.class || '',
      dataset: { ...(props.data || {}) },
      children: children.flat().filter(child => child != null),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 60 }),
      contains: target => target === node,
    };
    return node;
  };
  const renderTaskBoard = new Function('ChatState', 'el', 'deskIcon', 'pictureLookOn', 'stepRunId',
    `${cut('chatTaskLine')}\n${cut('renderChatTaskBoard')}\nreturn renderChatTaskBoard;`)(
    ChatState, makeNode, () => makeNode('svg'), () => false, new Function(`${cut('stepRunId')}\nreturn stepRunId;`)());
  const all = (node, pred) => (node && typeof node === 'object' ? [...(pred(node) ? [node] : []), ...(node.children || []).flatMap(child => all(child, pred))] : []);
  const oneWait = planned({ ...ASKS, c: null });
  const noopActions = new Proxy({}, { get: () => () => {} });

  const openBoard = renderTaskBoard({ taskBoard: oneWait, taskBoardOpen: true, activeThreadId: 'chat' }, noopActions, () => null);
  const openRows = all(openBoard, node => node.className.split(/\s+/).includes('egd-task-row'));
  const waitingRow = openRows.find(row => row.dataset.runId === 'step:plan-hire:b');
  assert.ok(waitingRow, 'open task row carries dataset.runId without TaskSlips');
  assert.equal(waitingRow._egdSlip, undefined);
  const openSeen = plans(oneWait, { rows: [waitingRow] });
  openSeen.sayBoardWaits('hire');
  assert.equal(openSeen.notice(), null, 'visible open task row suppresses duplicate notice when virtual look is off');

  const lineBoard = renderTaskBoard({ taskBoard: oneWait, taskBoardOpen: false, activeThreadId: 'chat' }, noopActions, () => null);
  assert.equal(lineBoard.dataset.line, 'true');
  assert.equal(lineBoard.dataset.runId, 'step:plan-hire:b', 'folded one-line wait carries dataset.runId');
  assert.equal(lineBoard._egdSlip, undefined);
  assert.match(cut('sayBoardWaits'), /\.egd-task-board\[data-run-id\]/, 'sayBoardWaits queries folded one-line task waits');
  const lineSeen = plans(oneWait, { rows: [lineBoard] });
  lineSeen.sayBoardWaits('hire');
  assert.equal(lineSeen.notice(), null, 'visible folded one-line wait suppresses duplicate notice when virtual look is off');

  const multiBoard = renderTaskBoard({ taskBoard: planned(ASKS), taskBoardOpen: false, activeThreadId: 'chat' }, noopActions, () => null);
  assert.equal(multiBoard.dataset.runId, undefined, 'collapsed summary without a single-line wait carries no runId');
});

test('only someone who goes there hears it: a Board opened behind their back, or not opened at all, says nothing', async () => {
  const said = (options, opened = { id: 'board-1' }) => {
    const heard = [];
    const result = new Function('coerceAgendaStore', 'BoardLifecycle', 'boardNotice', 'closeAgendaSwitcher', 'openBoardSnapshot', 'sayBoardWaits', `${cut('switchAgenda')} return switchAgenda;`)(
      () => ({ agendas: { close: {} }, meta: {} }), { isBoardTrashed: () => false }, () => {}, () => {}, () => opened, id => heard.push(id))('close', options);
    return [heard, result === opened];
  };
  assert.deepEqual(said(), [['close'], true]);
  assert.deepEqual([said({ focus: false }), said({ preserveSelection: true }), said({}, false)], [[[], true], [[], true], [[], true]]);
  // A Board shared with others opens a little later. What waits there is said then.
  const shared = async (options, opened = { id: 'shared' }) => {
    const heard = [], jointDesk = { hasBoard: id => id === 'ours', openBoard: async () => { heard.push('open'); return opened; } };
    const result = await new Function('jointDesk', 'closeAgendaSwitcher', 'sayBoardWaits', `${cut('switchAgenda')} return switchAgenda;`)(jointDesk, () => {}, id => heard.push(id))('ours', options);
    return [heard, result === opened];
  };
  assert.deepEqual(await shared(), [['open', 'ours'], true]);
  assert.deepEqual([await shared({ focus: false }), await shared({}, null)], [[['open'], true], [['open'], true]]);
});

test('what the notice speaks of last is where a press goes; what else waits stays on it', () => {
  let model = Attention.emptyAttention();
  assert.equal(Attention.nextAttention(model), null);
  model = Attention.noteChatEvent(model, ev('approval.required', 'r1'), { agentName: '도윤', roomId: 'room-1' });
  model = Attention.noteChatEvent(model, ev('run.completed', 'r2', { status: 'failed' }), { agentName: '서연', roomId: 'room-2' });
  const last = Attention.nextAttention(model);
  assert.deepEqual([last.roomId, last.runId, last.asks], ['room-2', 'r2', false]);
  const before = Attention.nextAttention(last.rest);
  assert.deepEqual([before.roomId, before.runId, before.asks, before.rest.items.length], ['room-1', 'r1', true, 0]);
  assert.equal(model.items.length, 2);
  assert.equal(Attention.nextAttention(Attention.noteChatEvent(model, ev('userInput.required', 'r3'), {})), null, 'a run of no known talk');
});

import { test as attentionScopeTest } from 'node:test';
import attentionScopeAssert from 'node:assert/strict';
import { readFileSync as attentionScopeRead } from 'node:fs';
attentionScopeTest('attention notice never calls the escape-layer-scoped byId helper', () => {
  const surface = attentionScopeRead(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const start = surface.indexOf('function renderAttentionNotice'), hook = surface.indexOf('state.noteChatAttention =');
  attentionScopeAssert.ok(start > 0 && hook > start, 'attention notice block');
  const block = surface.slice(start - 600, hook + 1500);
  attentionScopeAssert.doesNotMatch(block, /(^|[^\w.])byId\(/m, 'byId exists only inside installEscapeLayers; chat.event would throw');
});

test('stopping a run that waits takes its question off the notice, for every engine', () => {
  const ask = { event: 'approval.required', runId: 'run-a', engineId: 'codex', details: { approvalId: 'one' } };
  const other = { event: 'userInput.required', runId: 'run-b', engineId: 'codex', details: {} };
  let model = Attention.noteChatEvent(Attention.noteChatEvent(Attention.emptyAttention(), ask, { chatVisible: true }), other, { chatVisible: true });
  model = Attention.noteChatEvent(model, { event: 'run.completed', runId: 'run-a', engineId: 'codex', details: { status: 'interrupted' } }, { chatVisible: true });
  assert.deepEqual(model.items.map(item => item.runId), ['run-b'], 'only the run that ended leaves');
  assert.equal(Attention.noteChatEvent(model, { event: 'run.unavailable', runId: 'run-b', engineId: 'codex' }, {}), model, 'a lost connection is not an answer');
});
