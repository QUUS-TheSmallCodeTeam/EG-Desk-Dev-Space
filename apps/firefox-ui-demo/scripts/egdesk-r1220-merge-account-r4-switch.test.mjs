import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

test('R4: switchRoomAccount refuses with STALE_SWITCH if room engine switches to claude during await', async () => {
  const fnStart = surfaceSrc.indexOf('      async switchRoomAccount(threadId, engineProfileId) {');
  const fnEnd = surfaceSrc.indexOf('      forkAvailability(', fnStart);
  assert.ok(fnStart >= 0 && fnEnd > fnStart);
  const fnBody = surfaceSrc.slice(fnStart, fnEnd).trim();
  const state = {
    codex: {
      threads: [{
        id: 't1',
        type: 'dm',
        engineId: 'codex',
        engineProfileId: 'codex-a',
        clientBindingId: 'bind-1',
        conversationId: 'conv-1',
      }],
    },
  };
  let resolveFetch;
  const api = new Function(
    'state', 'ChatState', 'readSurfacePref', 'getCodexThreadById', 'threadBusy', 'fetchJson', 'updateThreadById', 'emit',
    `return { ${fnBody} };`,
  )(
    state, ChatState, () => 'on',
    (c, id) => c.threads.find(t => t.id === id),
    () => false,
    () => new Promise((r) => { resolveFetch = r; }),
    (id, fn) => { const i = state.codex.threads.findIndex(t => t.id === id); if (i >= 0) state.codex.threads[i] = fn(state.codex.threads[i]); },
    () => {},
  );
  const p = api.switchRoomAccount('t1', 'codex-b');
  state.codex.threads[0] = { ...state.codex.threads[0], engineId: 'claude', conversationId: 'claude-conv-99' };
  resolveFetch({ status: 'switched' });
  const out = await p;
  assert.deepEqual(out, { status: 'refused', code: 'STALE_SWITCH' });
  assert.equal(state.codex.threads[0].engineId, 'claude');
  assert.equal(state.codex.threads[0].engineProfileId, 'codex-a');
  assert.equal(state.codex.threads[0].conversationId, 'claude-conv-99');
});
