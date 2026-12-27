import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

const ID_1 = '11111111-1111-1111-1111-111111111111';
const ID_2 = '22222222-2222-2222-2222-222222222222';

test('publishedOutputs falls back to outer entry when versions holds only invalid version objects', () => {
  const v2 = {
    id: ID_2,
    outputKey: 'doc',
    version: 2,
    title: 'V2',
    versions: [{ id: 'not-a-uuid', version: 0 }],
  };
  const result = Chat.publishedOutputs([v2]);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, ID_2);
  assert.equal(result[0].version, 2);
});

test('upsertPublishedOutput sanitizes existing versions entries and drops extra fields', () => {
  const v1 = { id: ID_1, outputKey: 'doc', version: 1, title: 'V1' };
  const v2 = {
    id: ID_2,
    outputKey: 'doc',
    version: 2,
    title: 'V2',
    versions: [{ id: ID_2, version: 2, title: 'V2\u0000dirty', charCount: -5, createdAt: NaN, extra: 'leak' }],
  };
  const entry = Chat.upsertPublishedOutput([v2], v1)[0];
  assert.deepEqual(entry.versions[1], {
    id: ID_2,
    version: 2,
    title: 'V2 dirty',
    charCount: null,
    createdAt: null,
  });
});

test('upsertPublishedOutput sanitizes head from latest valid version when current itself is invalid', () => {
  const v1 = { id: ID_1, outputKey: 'doc', version: 1, title: 'V1' };
  const badCurrent = {
    id: 'bad-id',
    outputKey: 'doc',
    version: 2,
    title: 'DIRTY\u0000',
    extra: 'leak',
    versions: [{ id: ID_2, version: 2, title: 'V2', charCount: 10, createdAt: 200 }],
  };
  const out = Chat.upsertPublishedOutput([badCurrent], v1)[0];
  assert.equal(out.id, ID_2);
  assert.equal(out.title, 'V2');
  assert.equal(Object.hasOwn(out, 'extra'), false);
});
