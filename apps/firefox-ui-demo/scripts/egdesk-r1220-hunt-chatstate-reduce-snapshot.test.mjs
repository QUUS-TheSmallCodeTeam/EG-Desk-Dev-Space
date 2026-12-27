import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

test('reduceChatEvent commentary with non-string messageId does not push null into run.activities', () => {
  const state = Chat.createChatProtocolState();
  const run = Chat.reduceChatEvent(state, {
    type: 'chat.event', v: 2, engineId: 'codex', streamId: 's1', seq: 1,
    conversationId: 'c1', runId: 'r1', event: 'message.started',
    details: { messageId: 123, phase: 'commentary', text: 'note' },
  });
  assert.ok(run);
  assert.deepEqual(run.activities, []);

  // Subsequent activity event must not crash on null activity entry.
  const next = Chat.reduceChatEvent(state, {
    type: 'chat.event', v: 2, engineId: 'codex', streamId: 's1', seq: 2,
    conversationId: 'c1', runId: 'r1', event: 'activity.updated',
    details: { id: 'a1', kind: 'tool' },
  });
  assert.equal(next.activities.length, 1);
  assert.equal(next.activities[0].id, 'a1');
});

test('reduceChatEvent does not poison stream.seen or stream.seq when ensureRun returns null', () => {
  const state = Chat.createChatProtocolState();
  const ignored = Chat.reduceChatEvent(state, {
    type: 'chat.event', v: 2, engineId: 'codex', streamId: 's1', seq: 5,
    conversationId: 'c1', event: 'run.started', details: {},
  });
  assert.equal(ignored, null);
  assert.equal(Object.hasOwn(state.streams, 's1'), false);

  // A valid event arriving later with the same seq is still accepted.
  const valid = Chat.reduceChatEvent(state, {
    type: 'chat.event', v: 2, engineId: 'codex', streamId: 's1', seq: 5,
    conversationId: 'c1', runId: 'r1', event: 'run.started', details: {},
  });
  assert.ok(valid);
  assert.equal(state.streams.s1.seq, 5);
});

test('mergeChatSnapshot ignores null entries in snapshot.runs without throwing', () => {
  const state = Chat.createChatProtocolState();
  const changed = Chat.mergeChatSnapshot(state, {
    conversationId: 'c1',
    runs: [null, undefined, { runId: 'r1', status: 'completed', messages: [] }],
  }, 't1');
  assert.equal(changed.length, 1);
  assert.equal(changed[0].runId, 'r1');
});
