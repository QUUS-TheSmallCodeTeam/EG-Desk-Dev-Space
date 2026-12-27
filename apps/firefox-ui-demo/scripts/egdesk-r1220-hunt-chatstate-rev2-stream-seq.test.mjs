import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

test('reduceChatEvent rejects negative seq even for a brand-new streamId without creating a stream', () => {
  const state = Chat.createChatProtocolState();
  for (const seq of [-1, -5]) {
    const res = Chat.reduceChatEvent(state, {
      type: 'chat.event', v: 2, engineId: 'codex', streamId: 's-neg', seq,
      conversationId: 'c1', runId: 'r1', event: 'run.started', details: {},
    });
    assert.equal(res, null);
    assert.equal(Object.hasOwn(state.streams, 's-neg'), false);
    assert.equal(state.streamGeneration, 0);
  }

  // seq 0 is still accepted on the new streamId.
  const ok = Chat.reduceChatEvent(state, {
    type: 'chat.event', v: 2, engineId: 'codex', streamId: 's-neg', seq: 0,
    conversationId: 'c1', runId: 'r1', event: 'run.started', details: {},
  });
  assert.ok(ok);
  assert.equal(ok.seq, 0);
});
