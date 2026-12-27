// Grouping, folding or marking alone also reaches the recovery history.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { handleDeskHttp } from '../helper/egdesk-desk-http.mjs';
import { openDeskStore } from '../helper/egdesk-desk-store.mjs';
import { createDeskStoreSync } from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs';

// The real store and its HTTP rules, without a network.
async function connected(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1223-recovery-');
  let clock = Date.UTC(2026, 11, 23);
  const store = openDeskStore({ dataDir, ownerScope: 'recovery', now: () => (clock += 600000), utcOffsetMinutes: 0 });
  t.after(() => { store.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const notices = [];
  const request = async (method, path, body) => {
    let reply;
    await handleDeskHttp({ method, url: path, headers: { host: '127.0.0.1:39218' } }, new URL(path, 'http://127.0.0.1:39218'),
      { store, readJson: async () => structuredClone(body), send: (status, value) => { reply = { status, body: JSON.parse(JSON.stringify(value)) }; } });
    return reply;
  };
  const sync = createDeskStoreSync({ request, onNotice: message => notices.push(message) });
  assert.equal((await sync.observeBridge({ deskStorageReady: true })).connected, true);
  return { sync, notices };
}

test('묶기만 하거나 접기만 하거나 표시만 달아도 복구 기록에 남고, 화면만 옮긴 것은 남지 않는다', async t => {
  const { sync } = await connected(t);
  const desk = { version: 1, savedAt: 1, desk: { pan: { x: 0, y: 0 }, zoom: 1, collapsedViewIds: [] }, agenda: { id: 'desk' },
    cards: ['a', 'b'].map(id => ({ id, type: 'memo', geometry: { x: 0, y: 0 } })), shapes: [], annotations: [], groups: [] };
  await sync.saveDesk(desk);
  for (const change of [{ groups: [{ id: 'g', viewIds: ['a', 'b'] }] }, { annotations: [{ id: 'n', text: '확인' }] }, { desk: { ...desk.desk, collapsedViewIds: ['a'] } }]) {
    const saved = await sync.saveDesk({ ...desk, ...change }), [name] = Object.keys(change);
    assert.equal(saved.stored, 'both', name);
    assert.deepEqual((await sync.generation(saved.generation)).state[name], change[name]);
    assert.equal((await sync.saveDesk({ ...desk, ...change, desk: { ...(change.desk || desk.desk), pan: { x: 90, y: 0 } } })).skipped, 'same-layout', name);
  }
});
