import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = source.indexOf("el('button', { 'aria-label': '활동 기록 열기', data: { testid: 'chat-activity-open'");
const end = source.indexOf('codexActivityButtonLabel(run))', start) + 'codexActivityButtonLabel(run))'.length;
function open(status) {
  const calls = [];
  const button = vm.runInNewContext(source.slice(start, end), {
    el: (tag, props) => props, activeThread: { id: 'room' }, status,
    run: { conversationId: 'conv', runId: 'current', status },
    codexActivityButtonLabel: () => '활동 보기', codexBridge: { openActivity: (...args) => calls.push(args) },
  });
  button.onclick();
  return JSON.parse(JSON.stringify(calls));
}
test('failure status opens activity at its own conversation and run; normal history keeps its scroll', () => {
  assert.deepEqual(open('failed'), [['room', { conversationId: 'conv', runId: 'current' }]]);
  for (const status of ['running', 'completed', 'interrupted']) assert.deepEqual(open(status), [['room']]);
});
