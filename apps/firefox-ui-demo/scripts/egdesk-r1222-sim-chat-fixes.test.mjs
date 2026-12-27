import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function section(start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return source.slice(i, j);
}
function draw(body, value, status = 'running', runId = 'one', id = 'room') {
  const handlers = {};
  const input = { value, isConnected: true, addEventListener(type, fn) { handlers[type] = fn; } };
  const blockedSend = { textContent: '' }, sendButton = {};
  const run = { runId, status, conversationId: 'conversation', localThreadId: id };
  const activeThread = { id };
  const ctx = { input, body, run, activeThread, ChatState: { ...ChatState, chatThreadReadiness: () => ({ ready: true }) },
    codex: { isSending: ChatState.isRunBusy(run), chatProtocol: { runs: { [runId]: run } } }, blockedSend, sendButton, chatRoomProjectSendBlock: () => null,
    compositionInProgress: false, boardDestination: null, boardPreview: null, choice: { sync() {} },
    composerViewport: { cancel() {} }, codexBridge: { setDraft() {} }, submitComposer: () => assert.fail('unexpected send') };
  vm.runInNewContext([
    'function resizeComposer() {',
    section('              const readiness = ChatState.chatThreadReadiness(activeThread, codex);', '            };\n            choice.attach'),
    '} resizeComposer();',
    section("            input.addEventListener('input', ev => {\n              if (typeof body", "            input.addEventListener('keyup', (ev) => {"),
  ].join('\n'), ctx);
  return { input, blockedSend, sendButton, edit() { handlers.input({}); }, enter() { handlers.keydown({ key: 'Enter', preventDefault() {} }); } };
}

test('the blocked Enter status survives redraws of the same working run until an edit or completion', () => {
  const body = {}, draft = '납기도 봐 줘';
  const a = draw(body, draft);
  assert.equal(a.blockedSend.textContent, '');
  a.enter();
  assert.equal(a.blockedSend.textContent, '답이 끝난 뒤 보낼 수 있습니다.');
  const b = draw(body, draft);
  assert.equal(b.blockedSend.textContent, a.blockedSend.textContent);
  b.input.value += '요'; b.edit();
  assert.equal(b.blockedSend.textContent, '');
  assert.equal(draw(body, draft).blockedSend.textContent, '');
  draw(body, draft).enter();
  const ready = draw(body, draft, 'completed');
  assert.equal(ready.blockedSend.textContent, '');
  assert.equal(ready.sendButton.disabled, false);
  assert.equal(ready.input.value, draft);
  for (const args of [[draft, 'running', 'two'], [draft, 'running', 'one', 'other'], ['changed']]) {
    draw(body, draft).enter();
    assert.equal(draw(body, ...args).blockedSend.textContent, '');
  }
});
