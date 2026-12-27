import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function marker(status, { current = false, answer = false, role = 'user', conversationId = 'A' } = {}) {
  const run = { status, runId: 'one', conversationId: 'A' };
  const message = { role, runId: 'one', conversationId };
  const displayKey = m => ChatState.displayRunKey(m, true), key = displayKey(run);
  const loop = source.indexOf('            const requestOfRun = new Map();');
  const labels = [];
  vm.runInNewContext(source.slice(loop, source.indexOf('            // AGENT-05: every busy run', loop)) + source.slice(source.indexOf('  function codexRunLabel('), source.indexOf('  function codexActivityButtonLabel('))
    + source.slice(source.indexOf('              const pastRun = message.role'), source.indexOf("              if (message.status === 'streaming'", source.indexOf('              const pastRun = message.role'))), {
    ChatState, message, thread: { messages: [message] }, workingRun: current ? run : null, displayKey, runsByKey: new Map([[key, run]]),
    lastAnswerOfRun: answer ? new Map([[key, 'answer']]) : new Map(),
    el: (_, props, label) => label, bubble: { appendChild: label => labels.push(label) },
  });
  return labels;
}
test('an older interrupted request gains its stopped marker even after an interim answer, without changing the failed marker', () => {
  assert.deepEqual(marker('interrupted'), ['중지됨']);
  assert.deepEqual(marker('interrupted', { answer: true }), ['중지됨']);
  assert.deepEqual(marker('failed'), ['실행 실패']);
  assert.deepEqual(marker('failed', { answer: true }), []);
  for (const opts of [{ current: true }, { role: 'assistant' }, { conversationId: 'B' }]) {
    assert.deepEqual(marker('interrupted', opts), []);
  }
  for (const status of ['completed', 'running', 'stopping', 'cancelled']) assert.deepEqual(marker(status), []);
});
