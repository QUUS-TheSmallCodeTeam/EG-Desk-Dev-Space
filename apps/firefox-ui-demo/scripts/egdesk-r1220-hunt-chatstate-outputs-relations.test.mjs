import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

const ID_1 = '11111111-1111-1111-1111-111111111111';
const ID_2 = '22222222-2222-2222-2222-222222222222';

test('upsertPublishedOutput preserves newer legacy entry without versions when an older version arrives', () => {
  const v2 = { id: ID_2, outputKey: 'doc', version: 2, title: 'V2', charCount: 20, createdAt: 200 };
  const v1 = { id: ID_1, outputKey: 'doc', version: 1, title: 'V1', charCount: 10, createdAt: 100 };
  const result = Chat.upsertPublishedOutput([v2], v1);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, ID_2);
  assert.equal(result[0].version, 2);
  assert.equal(result[0].title, 'V2');
  assert.deepEqual(result[0].versions.map(v => v.version), [1, 2]);
});

test('upsertPublishedOutput and publishedOutputs ignore null entries safely', () => {
  const v1 = { id: ID_1, outputKey: 'doc', version: 1, title: 'V1', charCount: 10, createdAt: 100 };
  const upserted = Chat.upsertPublishedOutput([null, undefined, 'bad'], v1);
  assert.equal(upserted.length, 1);
  assert.equal(upserted[0].id, ID_1);

  const normalized = Chat.publishedOutputs([{ ...v1, versions: [null, 'bad', { id: ID_2, version: 2, title: 'V2', createdAt: 200 }] }]);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].version, 2);
  assert.deepEqual(normalized[0].versions.map(v => v.id), [ID_2]);
});

test('projectLocalRunRelations ignores non-array context.briefings without throwing', () => {
  const messages = [{ id: 'm1', role: 'assistant', localRunId: 'lr1', content: 'hi' }];
  const projected = Chat.projectLocalRunRelations(messages, [{ localRunId: 'lr1', context: { briefings: { invalid: true } } }]);
  assert.equal(projected.length, 1);
  assert.equal(projected[0].content, 'hi');
});
