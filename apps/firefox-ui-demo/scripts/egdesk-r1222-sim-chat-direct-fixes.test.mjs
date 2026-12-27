import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';
const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function section(a, b) {
  const i = source.indexOf(a), j = source.indexOf(b, i);
  assert.ok(i >= 0 && j > i);
  return source.slice(i, j);
}
function open(isSending, draft) {
  const run = { runId: 'r', conversationId: 'c', requestId: 'request-main', localThreadId: 'room', status: 'failed' };
  const message = { ...run, id: 'first', role: 'user', status: 'complete', content: '실패한 원문', inputReferences: [] };
  const thread = { id: 'room', type: 'dm', messages: [message] };
  const events = [], input = { value: draft, dispatchEvent() {}, focus() {}, setSelectionRange() {} };
  const codex = { activeThreadId: 'room', chatProtocol: { runs: { r: run } }, isSending, authStatus: { isLoggedIn: true }, connected: true };
  const bridge = { closeMessageMenu: () => events.push('closed'), resendMessage: opts => events.push(opts) };
  const script = section('  function codexSendHeldReason(', '  // Chat status view model')
    + section('  function restoreCodexMessageToComposer(', '  function codexResultChipKind(')
    + section('      const renderMessageMenu = (thread, message) =>', '      const messageMenuAvailable =') + '\nrenderMessageMenu(thread, message)';
  const node = vm.runInNewContext(script, { ChatState, ChatHistoryView, thread, message, codex, body: { querySelector: () => input }, Event,
    renderMoveMenuItems: () => [], renderForkMenuItems: () => [], codexBridge: bridge,
    el: (tag, props, ...children) => ({ props, children }) });
  return { action: node.children.find(n => n?.children.includes(ChatHistoryView.RESEND_LABEL)), events, input };
}
test('the failed request menu sends once by identity without touching any draft', () => {
  for (const draft of ['', '작성 중', '실패한 원문']) {
    const { action, events, input } = open(false, draft);
    action.props.onclick({ stopPropagation() {} });
    assert.equal(events.length, 2);
    assert.equal(events[1].retryMessageId, 'first');
    assert.equal(events[1].retryThreadId, 'room');
    assert.equal(input.value, draft);
    assert.notEqual(action.props.title, ChatHistoryView.RESEND_HINT);
  }
});
test('a busy room disables immediate retry and does not turn it into a follow-up', () => {
  const { action, events, input } = open(true, '초안');
  assert.ok(action.props.disabled);
  action.props.onclick({ stopPropagation() {} });
  assert.equal(events.length, 0);
  assert.equal(input.value, '초안');
});

test('a detached send keeps the live room and all composer selections, even for equal text', () => {
  const room = { id: 'room', inputSources: [{ id: 'picked' }], briefingInputs: [{ id: 'brief' }], requestProjectTarget: { id: 'next' } };
  const codex = { activeThreadId: 'room', threads: [room], threadDrafts: { room: '실패한 원문' }, draft: '실패한 원문', threadDraftRevisions: { room: 4 } };
  const state = { codex, contextSuggest: { byThread: { room: { picked: ['private'] } } } };
  const context = { state, chatRequestProjectDisplays: new Map([['room', 'target']]),
    updateThreadById(id, update) { codex.threads[0] = update(codex.threads[0]); } };
  const detach = vm.runInNewContext(section('  function getCodexThreadById(', '  function withCodexThread(')
    + section('  function detachedChatSend(', '  function codexMessageSender(') + '\ndetachedChatSend');
  const retry = detach(context, 'room', '실패한 원문');
  const request = retry.getActiveCodexThread(retry.state.codex);
  const draft = ChatState.snapshotChatDraft(request, retry.state.codex.threadDrafts.room);
  assert.equal(draft.text, '실패한 원문');
  assert.equal(draft.inputSources.length + draft.briefingInputs.length, 0);
  assert.equal(draft.requestProjectTarget, null);
  assert.equal(retry.state.contextSuggest, null);
  retry.updateThreadById('room', item => ({ ...item, preparingInput: true }));
  assert.equal(codex.threads[0].preparingInput, true);
  codex.threadDrafts.room = '계속 작성 중';
  retry.state.codex.threadDrafts = { room: '' };
  retry.state.codex.draft = '';
  retry.chatRequestProjectDisplays.delete('room');
  assert.equal(codex.threadDrafts.room, '계속 작성 중');
  assert.equal(codex.draft, '실패한 원문');
  assert.equal(context.chatRequestProjectDisplays.get('room'), 'target');
  assert.deepEqual(codex.threads[0], { ...room, preparingInput: true });
  codex.activeThreadId = 'other';
  assert.equal(retry.state.codex.activeThreadId, 'other');
});

test('retry rechecks the failed run, never replays old captures or new grants, and does not send a request without the captures it had', () => {
  const run = { runId: 'r', conversationId: 'c', status: 'failed', requestId: 'original' };
  const prompt = { ...run, id: 'first', role: 'user', status: 'complete', content: '원문', inputReferences: [{ snapshotId: 'old' }] };
  const room = { id: 'room', type: 'dm', messages: [prompt], inputSources: [{ kind: 'browser', browserToolPermission: 'interact' }] };
  const state = { codex: { activeThreadId: room.id, threads: [room], threadDrafts: { room: '다른 글' }, authStatus: { isLoggedIn: true }, connected: true } };
  const sent = [];
  const script = section('  function codexSendHeldReason(', '  // Chat status view model') + section('  function getCodexThreadById(', '  function withCodexThread(')
    + section('  function detachedChatSend(', '  function codexMessageSender(')
    + '\n({' + section('      async resendMessage({ retryThreadId, retryMessageId })', '      ...codexMessageSender(sendContext())') + '})';
  const bridge = vm.runInNewContext(script, { ChatState, state, sendContext: () => ({ state }), codexRuns: () => [run], threadBusy: () => false, emit() {},
    updateThreadById: (id, update) => { state.codex.threads[0] = update(state.codex.threads[0]); },
    codexMessageSender(context) { return { sendMessage() {
      const target = context.getActiveCodexThread(context.state.codex);
      sent.push(ChatState.snapshotChatDraft(target, context.state.codex.threadDrafts[target.id]));
    } }; } });
  const identity = { retryThreadId: room.id, retryMessageId: prompt.id };
  bridge.resendMessage(identity);
  assert.equal(sent.length, 0, 'its old capture is neither replayed nor dropped unsaid');
  prompt.inputReferences = [];
  bridge.resendMessage(identity);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, '원문');
  assert.equal(sent[0].inputSources.length + sent[0].briefingInputs.length, 0);
  assert.equal(state.codex.threadDrafts.room, '다른 글');
  bridge.resendMessage({ ...identity, retryThreadId: 'other' });
  run.status = 'completed';
  bridge.resendMessage(identity);
  assert.equal(sent.length, 1);
});

test('words that may or may not have gone can be copied from their message in every room and engine, and are not offered to be sent again', () => {
  for (const type of ['dm', 'group']) for (const engineId of ['codex', 'claude', 'antigravity']) {
    const codex = { activeThreadId: 'room', chatProtocol: { runs: {} }, authStatus: { isLoggedIn: true }, connected: true }, copied = [];
    const message = { id: 'mine', role: 'user', status: 'unconfirmed', requestId: 'request-a', content: '갔는지 모르는 말', inputReferences: [] };
    const thread = { id: 'room', type, engineId, messages: [message] };
    const flat = node => !node ? [] : typeof node === 'string' ? [node] : [node, ...node.children.flat(Infinity).flatMap(flat)];
    const [trigger, menu, others] = vm.runInNewContext(section('  function codexSendHeldReason(', '  // Chat status view model')
      + section('      const renderMessageMenu = (thread, message) =>', '      // CHAT-03: where the chosen bubbles go')
      + '\n[renderMessageMenuTrigger(thread, message), renderMessageMenu(thread, message), others.map(other => messageMenuAvailable(thread, other))]', {
      ChatState, ChatHistoryView, ThreadRouting: { shareableMessage: () => false }, thread, message, codex, renderMoveMenuItems: () => [], renderForkMenuItems: () => [],
      others: [{ ...message, status: 'submitting' }, { ...message, role: 'assistant' }, { ...message, content: ' ' }],
      codexBridge: { resendMessage() {}, closeMessageMenu() {} }, window: { setTimeout() {} }, copyPlainText: text => copied.push(text),
      el: (tag, props, ...children) => ({ tag, props, children }) });
    assert.equal(trigger?.props['aria-label'], '메시지 메뉴', type + ' ' + engineId);
    assert.deepEqual([...others], [false, true, false]); // an answer opens as a card from the same menu
    const buttons = flat(menu).filter(node => node.tag === 'button');
    assert.deepEqual(buttons.map(button => button.props.data.testid), ['chat-message-copy']);
    assert.ok(flat(menu).includes('메시지 복사')); buttons[0].props.onclick({ stopPropagation() {}, currentTarget: {} });
    assert.deepEqual(copied, ['갔는지 모르는 말']);
  }
});
