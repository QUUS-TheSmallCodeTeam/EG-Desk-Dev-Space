// A Board name is judged by itself, not by the name checked before it.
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

const board = (id, ...cards) => ({ version: 1, agenda: { id, title: '견적' }, cards: cards.map(name => ({ id: name, type: 'memo', geometry: { x: 0, y: 0 } })), shapes: [] });

test('이름에 줄바꿈이 섞인 보드를 잇달아 저장해도 모두 버전 기록에 남는다', async t => {
  const { sync, notices } = await connected(t);
  for (const [id, title] of [['b1', '가나다라\n마'], ['b2', '바\n사'], ['b3', '아자차카\ud800'], ['b4', '타\ud800'], ['b5', '정상']]) {
    assert.equal((await sync.saveBoard(id, board(id, 'a'), { title })).stored, 'both', id);
  }
  assert.deepEqual(notices, []);
});
