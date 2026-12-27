import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (start, end) => { const i = source.indexOf(start), j = source.indexOf(end, i); assert.ok(i >= 0 && j > i, start); return source.slice(i, j); };
const node = (tag, props = {}, ...children) => ({ tag, props: props || {}, dataset: { ...(props?.data || {}) }, children: children.filter(child => child != null) });
const words = value => typeof value === 'string' ? value : (value?.children || []).map(words).join('');
const find = (value, id) => value && typeof value === 'object' ? [...(value.dataset?.testid === id ? [value] : []), ...value.children.flatMap(child => find(child, id))] : [];

test('the press that sends goes to the end of the log, where a held-back send says why; a press that sends nothing moves nothing', () => {
  const block = between('            const submitComposer = () => {', '            const sendButton = el(');
  const press = composing => {
    const log = { scrollTop: 40, scrollHeight: 900 }, seen = [];
    new Function('compositionInProgress', 'boardInputState', 'input', 'choice', 'body', 'codexBridge', 'manualOwner', 'boardPreview', 'pendingMessageScroll', `${block}\nsubmitComposer();`)(
      composing, null, { value: '보내 줘' }, { reset() {}, sync() {} }, { querySelector: () => log }, { sendMessage: () => seen.push(log.scrollTop) }, {}, null, { place() {} });
    return { top: log.scrollTop, seen };
  };
  assert.deepEqual(press(false), { top: 900, seen: [900] });
  assert.deepEqual(press(true), { top: 40, seen: [] });
});

test('a room that could not be deleted says so in its own words, without an account button; account trouble stays out of a Claude room', () => {
  const block = `${between('      const roomTrouble = ', '      const statusBridge =')}${between('      const troubleText = ', '      const allowComposer =')}return engineTrouble;`;
  const draw = ({ error, roomError = null, engineId = 'codex', list = false, id = 'room', state = 'online' }) =>
    new Function('codex', 'isHudListView', 'activeThread', 'activeEngine', 'bridgeNotice', 'ChatState', 'el', 'spawnSettingsCard', block)(
      { error, roomError }, list, { id }, { engineId }, { state }, ChatState, node, () => {});
  for (const text of ['최소 1개의 대화방은 남아 있어야 합니다.', '대화방을 삭제하지 못했습니다.']) for (const engineId of ['codex', 'claude']) {
    const roomError = { threadId: 'room', text };
    assert.equal(words(draw({ error: text, roomError, engineId })), text);
    assert.equal(words(draw({ error: text, roomError, engineId, list: true, id: 'other' })), text, 'the list says it too');
    assert.equal(draw({ error: text, roomError, engineId, id: 'other' }), null, 'another room is not blamed');
  }
  assert.equal(words(draw({ error: 'Codex 로그인이 완료되지 않았습니다.' })), 'Codex 로그인이 완료되지 않았습니다.계정 설정');
  assert.equal(words(draw({ error: 'fetch failed: ENOENT' })), 'Codex 점검 필요계정 설정');
  assert.equal(draw({ error: 'fetch failed: ENOENT', engineId: 'claude' }), null);
  assert.equal(draw({ error: 'fetch failed: ENOENT', state: 'offline' }), null, 'the connection line already says it');
  assert.equal(draw({ error: null, roomError: { threadId: 'room', text: '대화방을 삭제하지 못했습니다.' } }), null);
});

const board = tasks => ({ graphs: [{ graphId: 'g', order: 1, boardId: 'b', titles: { t1: '발주서 쓰기', t2: '메일 보내기' }, planTitle: null,
  approvals: [{ approvalId: 'ap', taskId: 't1', status: 'pending' }], scope: null,
  graph: { graphId: 'g', runId: 'run1', activated: true, cancelRequested: false, recoveryHold: false, tasks } }], seen: 1 });
const waiting = (taskId, gate) => ({ taskId, status: gate.kind === 'approval' ? 'approval-required' : 'queued', approvalRequested: gate.kind === 'approval', gates: [{ gateId: `${taskId}-g`, status: 'waiting', ...gate }] });
const drawBoard = codex => new Function('ChatState', 'el', 'deskIcon', 'codex', `${between('  function chatTaskLine(view) {', '  // CHAT-06 Await: an Agent\'s plan waits')}\nreturn renderChatTaskBoard(codex, new Proxy({}, { get: () => () => {} }), () => null);`)(
  ChatState, node, () => node('svg'), codex);

test('one thing to decide is one line with its buttons; several, or an answer to write, stay in the list', () => {
  const one = drawBoard({ taskBoard: board([waiting('t1', { kind: 'userAction', label: '금액' })]) });
  assert.equal(one.dataset.line, 'true'); assert.equal(find(one, 'chat-task-list').length, 0);
  assert.match(words(one), /^발주서 쓰기확인 대기 · 금액계속/); assert.equal(find(one, 'chat-task-continue').length, 1);
  assert.equal(find(one, 'chat-task-mine').length, 0, 'the line itself is the one thing to decide');
  const two = drawBoard({ taskBoard: board([waiting('t1', { kind: 'userAction' }), waiting('t2', { kind: 'userAction' })]) });
  assert.equal(two.dataset.line, undefined); assert.match(words(two), /내 확인 2건/);
  const question = drawBoard({ taskBoard: board([waiting('t1', { kind: 'userAction', response: { kind: 'text' } })]) });
  assert.equal(question.dataset.line, undefined); assert.match(words(question), /내 확인 1건/);
});

test('an answer sent here is shown as the words chosen; a secret one never is', () => {
  const input = { questions: [{ questionId: 'a', options: [{ label: '하늘테크' }, { label: '바다산업' }] }, { questionId: 'b', options: null }, { questionId: 'c', options: null, isSecret: true },
    { questionId: 'd', options: [{ label: '금액' }, { label: '납기' }, { label: '설치비' }], multiSelect: true }] };
  assert.deepEqual(ChatState.userInputSaid(input, [{ questionId: 'a', optionIndex: 1 }, { questionId: 'b', text: '내일까지' }, { questionId: 'c', text: 'PRIVATE' }, { questionId: 'd', optionIndices: [0, 2] }]),
    { a: '바다산업', b: '내일까지', d: '금액, 설치비' });
});
