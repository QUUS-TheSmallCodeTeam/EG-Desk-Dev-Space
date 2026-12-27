// The bridge died in the middle of an answer and a new one took its place: the room must not wait for that answer for ever.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

const thread = { id: 'room', type: 'dm', conversationId: 'thr' };
const event = (name, seq, extra = {}, details = {}) => ({ type: 'chat.event', v: 2, event: name, engineId: 'codex', streamId: 'old', seq, conversationId: 'thr', runId: 'turn', clientThreadId: 'room', details, ...extra });
const stored = (extra = {}) => ({ conversationId: 'thr', runId: 'turn', clientThreadId: 'room', localRunId: 'run-1', status: 'unknown', localHistory: true, error: { code: 'RUNTIME_RESTARTED' }, ...extra });
const working = () => {
  const state = Chat.createChatProtocolState();
  Chat.reduceChatEvent(state, event('run.started', 1));
  Chat.reduceChatEvent(state, event('message.delta', 2, {}, { messageId: 'm', delta: '반쯤 쓴 답' }));
  return state;
};
const busy = state => Chat.runsForThread(state, thread).some(Chat.isRunBusy);

test('a run the new bridge found unfinished ends on the screen as a lost one, and the words so far stay', () => {
  const state = working();
  assert.ok(busy(state));
  const lost = Chat.eventsForRunsLostWithBridge(state, [stored()]);
  assert.equal(lost.length, 1);
  for (const row of lost) assert.ok(Chat.canAdmitChatEvent(state, [thread], row) && Chat.reduceChatEvent(state, row));
  const [run] = Object.values(state.runs);
  assert.equal(busy(state), false, 'the next message can go out');
  assert.deepEqual([run.status, run.error.code, run.messages[0].content, run.messages[0].status], ['failed', 'RUNTIME_LOST', '반쯤 쓴 답', 'partial']);
  assert.deepEqual(Chat.eventsForRunsLostWithBridge(state, [stored()]), [], 'once');
  // The new bridge's own events are still taken in.
  assert.ok(Chat.reduceChatEvent(state, event('run.started', 0, { streamId: 'new', runId: 'next' })));
  assert.ok(busy(state));
});

test('a run that is still going, ended, or belongs elsewhere is left alone', () => {
  const state = working();
  for (const other of [stored({ status: 'running', error: null }), stored({ error: { code: 'OTHER' } }), stored({ runId: 'turn-2' }), stored({ conversationId: 'thr-2' }), stored({ clientThreadId: 'room-2' }), null]) {
    assert.deepEqual(Chat.eventsForRunsLostWithBridge(state, [other]), []);
  }
  Chat.reduceChatEvent(state, event('run.completed', 3, {}, { status: 'completed' }));
  assert.deepEqual(Chat.eventsForRunsLostWithBridge(state, [stored()]), []);
  assert.deepEqual(Chat.eventsForRunsLostWithBridge(null, undefined), []);
});
