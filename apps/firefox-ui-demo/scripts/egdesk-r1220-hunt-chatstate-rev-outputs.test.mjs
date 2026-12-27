import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

const ID_1 = '11111111-1111-1111-1111-111111111111';
const ID_2 = '22222222-2222-2222-2222-222222222222';

test('upsertPublishedOutput preserves newer legacy entry even when versions contains only null', () => {
  const v2 = { id: ID_2, outputKey: 'doc', version: 2, title: 'V2', charCount: 20, createdAt: 200, versions: [null] };
  const v1 = { id: ID_1, outputKey: 'doc', version: 1, title: 'V1', charCount: 10, createdAt: 100 };
  const result = Chat.upsertPublishedOutput([v2], v1);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, ID_2);
  assert.equal(result[0].version, 2);
  assert.deepEqual(result[0].versions.map(v => v.version), [1, 2]);
});

test('publishedOutputs falls back to outer entry when versions contains only null', () => {
  const v2 = { id: ID_2, outputKey: 'doc', version: 2, title: 'V2', versions: [null] };
  const result = Chat.publishedOutputs([v2]);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, ID_2);
  assert.equal(result[0].version, 2);
});

test('upsertPublishedOutput sanitizes legacy head fields when keeping current entry', () => {
  const v2 = {
    id: ID_2,
    outputKey: 'doc',
    version: 2,
    title: 'V2\u0000dirty',
    conversationId: 'bad\u0000cid',
    extra: 'leak',
  };
  const v1 = { id: ID_1, outputKey: 'doc', version: 1, title: 'V1' };
  const head = Chat.upsertPublishedOutput([v2], v1)[0];
  assert.equal(head.title, 'V2 dirty');
  assert.equal(head.conversationId, null);
  assert.equal(Object.hasOwn(head, 'extra'), false);

  // Also when current already has a valid versions array.
  const v2WithVersions = { ...v2, versions: [{ id: ID_2, version: 2, title: 'V2\u0000dirty', charCount: null, createdAt: null }] };
  const head2 = Chat.upsertPublishedOutput([v2WithVersions], v1)[0];
  assert.equal(head2.title, 'V2 dirty');
  assert.equal(head2.conversationId, null);
  assert.equal(Object.hasOwn(head2, 'extra'), false);
});
