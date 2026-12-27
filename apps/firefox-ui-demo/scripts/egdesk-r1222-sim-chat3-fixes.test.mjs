import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function section(from, to) {
  const i = source.indexOf(from), j = source.indexOf(to, i + from.length);
  assert.ok(i >= 0 && j > i, from);
  return source.slice(i, j);
}
// Just enough of a document for the two real drawing functions.
class Node {
  constructor(tag) { Object.assign(this, { tag, children: [], dataset: {}, className: '', on: {}, props: {} }); }
  appendChild(node) { this.children.push(node); return node; }
  replaceChildren(...nodes) { this.children = nodes.filter(node => node != null); }
  addEventListener(type, fn) { this.on[type] = fn; }
  contains() { return false; } querySelector() { return null; } querySelectorAll() { return []; }
  get all() { return this.children.flatMap(node => node instanceof Node ? [node, ...node.all] : []); }
  get text() { return this.children.map(node => node instanceof Node ? ` ${node.text} ` : String(node)).join('').replace(/ {2,}/g, ' ').trim(); }
}
function el(tag, props = {}, ...children) {
  const node = new Node(tag);
  Object.assign(node, { props, className: props.class || '', dataset: { ...props.data } });
  node.children = children.filter(child => child != null);
  return node;
}
const own = (run, content, extra = {}) => ({ id: `m-${run.runId}`, role: 'user', status: 'complete', content, runId: run.runId, conversationId: 'c', requestId: run.requestId, inputReferences: [], ...extra });
const turn = (runId, status, extra = {}) => ({ runId, conversationId: 'c', requestId: `q-${runId}`, status, activities: [], computerControl: { policy: 'inherit' }, ...extra });
const memo = (status, text) => ({ id: 'work-note:1', kind: 'workNote', title: '작업 메모', status, detail: text ? { text } : {} });

function record(runs, messages) {
  const thread = { id: 't', type: 'dm', conversationId: 'c', messages };
  const state = { codex: { activityThreadId: 't', chatProtocol: { histories: {} }, threads: [thread], connected: true }, codexBridge: {} };
  let panel = null;
  const document = { createTextNode: text => text, getElementById: () => panel, activeElement: null, documentElement: { appendChild(node) { panel = node; } } };
  vm.runInNewContext(`let activityPanelComposing = false, activityPanelDeferred = false;
    ${section('  function codexRunLabel(', '  function codexActivityButtonLabel(')}
    ${section('  function codexThreadPreview(', '\n  function ')}
    ${section('  function memoAskShownText(', '  // Lane n-v9-status')}
    ${section('  function renderCodexActivityPanel(', '  function closeCodexActivityPanel(')}
    renderCodexActivityPanel();`, { ChatState, state, document, el, thread, pruneUserInputDrafts() {}, getCodexThreadById: () => thread, codexRuns: () => runs,
    createCodexActivityDetailsView: () => ({ activity: () => null, approval: () => null, restoreScroll() {} }), replaceCodexActivityDetails() {}, contextResolverRecordSection: () => null,
    codexSubAgentSection: () => null, codexCommandInfo: () => null, stripMarkdown: text => text, formatMessageTime: () => '15:30', queueMicrotask });
  return { heads: panel.all.filter(node => node.tag === 'h4').map(node => node.text), rows: panel.all.filter(node => node.tag === 'article'),
    computer: panel.all.filter(node => node.dataset.testid === 'chat-run-computer-use'), all: panel.all, text: panel.text };
}

test('each run in the record says which request it answers, in the words the person sent', () => {
  const a = turn('a', 'completed'), b = turn('b', 'interrupted'), c = turn('c', 'completed'), d = turn('d', 'completed');
  const long = '긴 요청 '.repeat(80);
  const view = record([a, b, c, d], [own(a, '견적 두 개\n비교해 줘'), own(b, '덧붙인 말', { requestId: 'q-extra' }), own(b, '천천히 정리해 줘'), own(c, long)]);
  assert.deepEqual(view.heads.slice(0, 2), ['응답 완료 · 견적 두 개 비교해 줘', '중지됨 · 천천히 정리해 줘'], 'a reply sent into the run is not its request');
  assert.ok(view.heads[2].length < 90, 'a long request is cut to its beginning');
  assert.equal(view.heads[3], '응답 완료', 'an unknown request is not guessed');
  const joined = record([b], [own(b, '덧붙인 말', { requestId: 'q-extra' })]);
  assert.deepEqual(joined.heads, ['중지됨']);
  const restored = record([a], [own(a, '어제 요청', { requestId: undefined, clientId: 'q-a' })]);
  assert.deepEqual(restored.heads, ['응답 완료 · 어제 요청']);
});

test('the record warns about computer control only when some happened, and still says when it was off', () => {
  const quiet = record([turn('a', 'completed'), turn('b', 'running')], []);
  assert.equal(quiet.computer.length, 0);
  assert.doesNotMatch(quiet.text, /기록된 조작 없음/);
  const used = record([turn('a', 'completed', { computerUse: { calls: 3, lastAt: 1, servers: ['cua_repl'], active: false } })], []);
  assert.deepEqual(used.computer.map(node => [node.className, node.text]), [['egd-codex-run-computer', '컴퓨터 조작 3번 · 마지막 15:30 · cua_repl']]);
  const off = record([turn('a', 'completed', { computerControl: { policy: 'off' } })], []);
  assert.deepEqual(off.computer.map(node => [node.className, node.text]), [['egd-codex-run-ceiling', '컴퓨터 조작 끈 채로 실행']], 'a fact, not a warning');
});

test('a written work note is not called finished work, and a stopped run has no note still under way', () => {
  const stopped = record([turn('a', 'interrupted', { activities: [memo('completed', '견적서 두 개를\n읽고 있어요.')] })], []);
  assert.equal(stopped.rows.length, 1);
  assert.doesNotMatch(stopped.text, /완료/);
  const words = stopped.rows[0].all.find(node => node.text.startsWith('견적서'));
  assert.equal(words.tag, 'p', 'words, not code');
  assert.equal(words.children[0], '견적서 두 개를\n읽고 있어요.');
  assert.doesNotMatch(record([turn('a', 'interrupted', { activities: [memo('inProgress')] })], []).text, /진행 중/);
  assert.equal(record([turn('a', 'running', { activities: [memo('inProgress')] })], []).rows.length, 0, 'nothing is written yet, so there is nothing to read');
  assert.doesNotMatch(stopped.text, /작업 메모/, 'the words stand without a name (가6)');
  assert.match(record([turn('a', 'interrupted', { activities: [memo('interrupted', '견적서 두')] })], []).text, /중단됨/);
  const command = record([turn('a', 'interrupted', { activities: [{ id: 'x', kind: 'commandExecution', title: 'ls', status: 'completed' }, { id: 'y', kind: 'mcp', title: '값', status: 'completed', detail: { cwd: '/x' } }] })], []);
  assert.match(command.text, /명령 완료/);
  assert.ok(command.all.some(node => node.tag === 'pre' && node.text === 'cwd: /x'), 'values keep the code face');
});

function failure(error, { message = {}, codex: more = {}, draft = '', sendError = null } = {}) {
  const run = { runId: 'r', conversationId: 'c', requestId: 'q-r', localThreadId: 't', status: 'failed', error };
  const prompt = own(run, '견적서 정리해 줘', message), reply = own(run, '덧붙인 말', { id: 'reply', requestId: 'q-extra' });
  const activeThread = { id: 't', type: 'dm', conversationId: null, engineId: 'codex', messages: [prompt, reply], sendError };
  const codex = { activeThreadId: 't', threadDrafts: { t: draft }, chatProtocol: { runs: { r: run } }, isSending: false, authStatus: { isLoggedIn: true }, connected: true, ...more };
  const conversation = new Node('div'), calls = [], input = { value: draft, dispatchEvent() {}, focus() {}, setSelectionRange() {} };
  vm.runInNewContext([section('  function codexRuns(', '  // Chat status view model'), section('  function codexRunLabel(', '  function codexActivityButtonLabel('),
    section('  function restoreCodexMessageToComposer(', '  function codexResultChipKind('), section('      const renderResendMenuItems =', '      const messageMenuAvailable ='),
    section("        const runError = run?.status === 'failed'", "        if (pending?.status === 'unconfirmed') conversation")].join('\n'), {
    ChatState, ChatHistoryView, state: { codex }, codex, run, activeThread, conversation, el, Event, rateLimit: null, body: { querySelector: () => input },
    getCodexThreadDraft: (codex, id) => codex.threadDrafts[id] || '',
    codexBridge: { closeMessageMenu() {}, resendMessage: options => calls.push(options), retryRun() {}, startLogin() {} } });
  const buttons = conversation.all.filter(node => node.tag === 'button');
  return { labels: buttons.map(node => node.text), button: buttons[0], text: conversation.text, calls, input,
    press() { buttons[0].props.onclick({ stopPropagation() {}, currentTarget: { disabled: !!buttons[0].props.disabled } }); } };
}

test('while newer words were refused and wait in the composer, the failure line does not offer to send the older ones', () => {
  // The one step on the screen sent the request before, not the words that had just been refused.
  for (const [error, step] of [[{ message: 'the model request failed' }, '다시 보내기'], [{ message: 'x', kind: 'network' }, '다시 보내기']]) {
    const before = failure(error, { draft: '운송비 봐 줘' });
    assert.ok(before.labels.includes(step), 'nothing newer was refused');
    const refused = failure(error, { draft: '운송비 봐 줘', sendError: 'Codex thread could not be started' });
    assert.deepEqual(refused.labels, []);
    assert.equal(refused.text, before.text.slice(0, before.text.lastIndexOf(step)).trim(), 'the failure is still said');
    assert.ok(failure(error, { sendError: '첨부가 필요합니다' }).labels.includes(step), 'no words wait: the step stays');
  }
});

test('the failure line offers the same resend as the menu, for the request that failed', () => {
  const plain = failure({ message: 'the model request failed' }, { draft: '쓰던 초안' });
  assert.match(plain.text, /실행을 마치지 못했습니다\. 활동에서 확인해 주세요\./);
  assert.deepEqual(plain.labels, ['다시 보내기']);
  plain.press();
  assert.deepEqual(plain.calls.map(call => ({ ...call })), [{ retryThreadId: 't', retryMessageId: 'm-r' }]);
  assert.equal(plain.input.value, '쓰던 초안');

  const attached = failure({ message: 'x' }, { message: { inputReferences: [{ id: 'file-1' }] }, draft: '쓰던 초안' });
  assert.equal(attached.button.props.title, ChatHistoryView.RESEND_HINT);
  attached.press();
  assert.equal(attached.input.value, '쓰던 초안\n\n견적서 정리해 줘', 'words with an attachment go back to the composer');

  for (const more of [{ connected: false }, { isSending: true }]) {
    const held = failure({ message: 'x' }, { codex: more });
    assert.equal(held.button.props.disabled, 'true');
    held.press();
    assert.deepEqual(held.calls, []);
  }
});

test('one failure has one next step, and none that must fail again', () => {
  assert.deepEqual(failure({ kind: 'network', message: 'x' }).labels, ['다시 보내기']);
  assert.deepEqual(failure({ kind: 'auth', message: 'x' }).labels, ['로그인']);
  for (const kind of ['quota', 'permission']) assert.deepEqual(failure({ kind, message: 'x' }).labels, []);
  assert.deepEqual(failure({ message: 'x' }, { message: { runId: 'another' } }).labels, [], 'without its request there is nothing to send again');
});
