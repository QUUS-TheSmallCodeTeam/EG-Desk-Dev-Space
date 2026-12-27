import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ucJsPath = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const ucJs = fs.readFileSync(ucJsPath, 'utf8');

function extractRange(startMarker, endMarker) {
  const start = ucJs.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = ucJs.indexOf(endMarker, start);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return ucJs.slice(start, end);
}

test('markUserMessagesReadBy skips no-op writes and preserves updatedAt', () => {
  const src = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const oldTs = 1700000100000;
  const state = {
    codex: {
      activeThreadId: 't1',
      conversationId: null,
      threads: [
        {
          id: 't1',
          title: 'DM',
          updatedAt: oldTs,
          messages: [{ id: 'u1', role: 'user', content: 'hi', readBy: ['나', 'Codex'] }],
        },
        {
          id: 't2',
          title: 'DM2',
          updatedAt: oldTs,
          messages: [{ id: 'u2', role: 'user', content: 'hello', readBy: ['나'] }],
        },
      ],
    },
  };
  const memoReadWatches = new Map();
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const observeMemoReadWatch = () => {};

  const api = new Function(
    'state', 'memoReadWatches', 'findThreadIndexById', 'observeMemoReadWatch', 'SELF_MEMBER',
    `${src}\nreturn { markUserMessagesReadBy };`,
  )(state, memoReadWatches, findThreadIndexById, observeMemoReadWatch, '나');

  const threadsRefBefore = state.codex.threads;
  api.markUserMessagesReadBy('t1', 'Codex');
  assert.equal(state.codex.threads, threadsRefBefore, 'no-op markUserMessagesReadBy must not mutate threads array');
  assert.equal(state.codex.threads[0].updatedAt, oldTs, 'no-op markUserMessagesReadBy must preserve updatedAt');

  api.markUserMessagesReadBy('t2', 'Codex');
  assert.deepEqual(state.codex.threads[1].messages[0].readBy, ['나', 'Codex'], 'missing reader is added');
  assert.equal(state.codex.threads[1].updatedAt, oldTs, 'read-receipt update must preserve updatedAt');
});
