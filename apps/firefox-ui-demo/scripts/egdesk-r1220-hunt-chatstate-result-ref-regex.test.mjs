import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

const VALID_ID = '11111111-1111-1111-1111-111111111111';

test('publishedOutputRecord rejects consecutive IDs containing unsafe control chars', () => {
  const out = Chat.publishedOutputRecord({
    id: VALID_ID,
    outputKey: 'doc-1',
    version: 1,
    title: '제목',
    conversationId: 'bad\u0000id',
    runId: 'bad\u0000id',
    answerId: 'bad\u0000id',
  });
  assert.ok(out);
  assert.equal(out.conversationId, null);
  assert.equal(out.runId, null);
  assert.equal(out.answerId, null);
});

test('publishedOutputRecord rejects consecutive IDs containing lone surrogates', () => {
  const out = Chat.publishedOutputRecord({
    id: VALID_ID,
    outputKey: 'doc-2',
    version: 1,
    title: '제목',
    conversationId: '\ud800',
    runId: '\ud800',
    answerId: '\ud800',
  });
  assert.ok(out);
  assert.equal(out.conversationId, null);
  assert.equal(out.runId, null);
  assert.equal(out.answerId, null);
});

test('resultProvenance rejects consecutive fields with unsafe control chars', () => {
  const prov = Chat.resultProvenance({
    version: 1,
    creator: 'agent',
    agentId: 'a\u0000b',
    runId: 'r\u0000b',
    answerId: 'x\u0000b',
  });
  assert.ok(prov);
  assert.equal(prov.agentId, null);
  assert.equal(prov.runId, null);
  assert.equal(prov.answerId, null);
});

test('publishedOutputRecord rejection does not leak regex state into restoreResultCardRecord', () => {
  const out = Chat.publishedOutputRecord({
    id: VALID_ID,
    outputKey: 'doc-3',
    version: 1,
    title: '제목',
    answerId: 'a\u0000x',
  });
  assert.equal(out?.answerId, null);
  const card = Chat.restoreResultCardRecord({
    version: 1,
    text: '본문',
    source: { threadId: 't\u0000x', messageId: 'm1' },
  });
  assert.equal(card, null);
});
