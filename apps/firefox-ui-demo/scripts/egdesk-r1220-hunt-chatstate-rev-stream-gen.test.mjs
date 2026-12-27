import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

test('reduceChatEvent invalid event with new streamId does not allocate a stream or advance streamGeneration', () => {
  const state = Chat.createChatProtocolState();
  Chat.mergeChatSnapshot(state, { conversationId: 'c1', streamId: 'real-s1', seq: 1, connection: 'ready', runs: [] }, 't1');
  const genBefore = state.streamGeneration;

  const ignored = Chat.reduceChatEvent(state, {
    type: 'chat.event', v: 2, engineId: 'codex', streamId: 'bogus-s2', seq: 1,
    conversationId: 'c1', event: 'run.started', details: {},
  });
  assert.equal(ignored, null);
  assert.equal(Object.hasOwn(state.streams, 'bogus-s2'), false);
  assert.equal(state.streamGeneration, genBefore);

  // Active stream must still be able to update state.connection via snapshot.
  state.connection = 'offline';
  Chat.mergeChatSnapshot(state, { conversationId: 'c1', streamId: 'real-s1', seq: 2, connection: 'ready', runs: [] }, 't1');
  assert.equal(state.connection, 'ready');
});
