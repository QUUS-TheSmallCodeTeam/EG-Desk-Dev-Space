import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

test('F7: switchRoomAccount refuses with STALE_SWITCH if room becomes busy or pref turns off during await', async () => {
  const start = surfaceSrc.indexOf('      async switchRoomAccount(threadId, engineProfileId) {');
  const end = surfaceSrc.indexOf('      forkAvailability(', start);
  assert.ok(start >= 0 && end > start, 'switchRoomAccount must exist');
  const methodSrc = surfaceSrc.slice(start, end);

  let prefValue = 'on';
  let busy = false;
  let resolvePost;
  const state = {
    codex: {
      threads: [{
        id: 'room-1',
        type: 'dm',
        engineId: 'codex',
        engineProfileId: 'codex-default',
        conversationId: 'conv-live',
        clientBindingId: 'room-1',
      }],
    },
  };
  const api = new Function(
    'readSurfacePref', 'getCodexThreadById', 'state', 'threadBusy', 'ChatState',
    'fetchJson', 'updateThreadById', 'emit',
    `return { ${methodSrc} };`,
  )(
    () => prefValue,
    (codex, id) => codex.threads.find(t => t.id === id) || null,
    state,
    () => busy,
    ChatState,
    () => new Promise(r => { resolvePost = r; }),
    (id, fn) => { state.codex.threads = state.codex.threads.map(t => (t.id === id ? fn(t) : t)); },
    () => {},
  );

  // Case 1: room becomes busy during await.
  const p1 = api.switchRoomAccount('room-1', 'codex-work');
  await new Promise(r => setTimeout(r, 0));
  busy = true;
  resolvePost({ status: 'unchanged' });
  const r1 = await p1;
  assert.deepEqual(r1, { status: 'refused', code: 'STALE_SWITCH' });
  assert.equal(state.codex.threads[0].conversationId, 'conv-live');

  // Case 2: pref turns off during await.
  busy = false;
  const p2 = api.switchRoomAccount('room-1', 'codex-work');
  await new Promise(r => setTimeout(r, 0));
  prefValue = 'off';
  resolvePost({ status: 'switched' });
  const r2 = await p2;
  assert.deepEqual(r2, { status: 'refused', code: 'STALE_SWITCH' });
  assert.equal(state.codex.threads[0].conversationId, 'conv-live');
});
