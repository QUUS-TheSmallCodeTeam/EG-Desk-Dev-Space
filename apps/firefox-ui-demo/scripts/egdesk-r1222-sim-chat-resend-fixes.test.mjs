import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';
const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function menu(status, overrides = {}) {
  const run = { localThreadId: 'room', runId: 'one', conversationId: 'A', requestId: 'request-main', status };
  const message = { ...run, role: 'user', content: '납기 확인', status: 'sent', id: 'first', ...overrides };
  const thread = { id: 'room', type: 'dm', messages: [message] };
  const events = [], input = { value: '기존 초안', dispatchEvent(e) { events.push(e.type); }, focus() { events.push('focus'); }, setSelectionRange() {} };
  const body = { querySelector: () => input };
  const script = source.slice(source.indexOf('  function restoreCodexMessageToComposer('), source.indexOf('  function codexResultChipKind('))
    + source.slice(source.indexOf('      const renderMessageMenu = (thread, message) =>'), source.indexOf('      const messageMenuAvailable ='))
    + '\nrenderMessageMenu(thread, message)';
  const node = vm.runInNewContext(script, { ChatState, ChatHistoryView, thread, message, codex: { chatProtocol: { runs: { one: run } } }, body, Event,
    renderMoveMenuItems: () => [], renderForkMenuItems: () => [],
    codexBridge: { closeMessageMenu: () => events.push('close') }, el: (tag, props, ...children) => ({ tag, props, children }) });
  return { action: node.children.find(n => n?.children.includes(ChatHistoryView.RESEND_LABEL)), input, events };
}

test('the failed prompt menu returns text to the composer without sending or replacing a draft', () => {
  const { action, input, events } = menu('failed');
  assert.ok(action);
  action.props.onclick({ stopPropagation() {} });
  assert.equal(input.value, '기존 초안\n\n납기 확인');
  assert.deepEqual(events, ['close', 'input', 'focus']);
  for (const status of ['completed', 'running', 'interrupted', 'unavailable']) assert.equal(menu(status).action, undefined);
  for (const props of [{ role: 'assistant' }, { conversationId: 'B' }, { requestId: 'request-extra' }, { status: 'unconfirmed' }, { content: '' }]) {
    assert.equal(menu('failed', props).action, undefined);
  }
});
