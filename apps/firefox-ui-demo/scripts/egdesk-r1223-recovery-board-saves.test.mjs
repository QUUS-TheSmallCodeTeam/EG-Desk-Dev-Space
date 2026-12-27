// Two saves of one Board in a row are this window's own work, not a conflict.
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

test('보드를 잇달아 저장해도 마지막 것까지 버전 기록에 남고, 다른 곳에서 바꾼 것만 충돌이다', async t => {
  const { sync, notices } = await connected(t);
  assert.equal((await sync.saveBoard('b1', board('b1', 'a'))).revision, 1);
  const saves = await Promise.all([['a', 'b'], ['a', 'b', 'c'], ['a', 'b', 'c', 'd']].map(cards => sync.saveBoard('b1', board('b1', ...cards))));
  assert.deepEqual(saves.map(save => [save.stored, save.revision]), [['both', 2], ['both', 3], ['both', 4]]);
  assert.deepEqual((await sync.latestBoard('b1')).body.cards.map(card => card.id), ['a', 'b', 'c', 'd']);
  assert.equal(sync.pendingBoardSave('b1'), null);
  assert.deepEqual(notices, []);
});

test('다른 창이 먼저 저장했으면 잇달아 저장해도 그 위에 덮어쓰지 않는다', async () => {
  let head = 1;
  const sync = createDeskStoreSync({ request: async (method, path, body) => {
    if (path === '/v1/desk/current') return { status: 200, body: { generation: 1 } };
    if (path === '/v1/boards') return { status: 200, body: { boards: [{ boardId: 'b1', headRevision: 1 }] } };
    if (method === 'GET') return { status: 200, body: { headRevision: head, head: { revision: head, body: board('b1', 'theirs') } } };
    if (head === 1) head = 2; // the other window
    if (body.expectedRevision !== head) return { status: 409, body: { code: 'BOARD_REVISION_CONFLICT', headRevision: head } };
    return { status: 200, body: { revision: ++head } };
  } });
  await sync.observeBridge({ deskStorageReady: true });
  const saves = await Promise.all([sync.saveBoard('b1', board('b1', 'a')), sync.saveBoard('b1', board('b1', 'b'))]);
  assert.deepEqual(saves.map(save => [save.conflict, save.headRevision]), [[true, 2], [true, 2]]);
  assert.equal(head, 2);
});

test('잇달아 저장하는 도중 연결이 끊기면 다른 곳에서 바뀐 것이 아니라 끊긴 것으로 끝난다', async t => {
  const { sync } = await connected(t);
  await sync.saveBoard('b1', board('b1', 'a'));
  const saves = ['b', 'c', 'd'].map(card => sync.saveBoard('b1', board('b1', card)));
  sync.markOffline();
  assert.deepEqual((await Promise.all(saves)).map(save => [save.stored, save.conflict, save.offline]),
    [['both', undefined, undefined], ['prefs', undefined, true], ['prefs', undefined, true]]);
  assert.equal((await sync.observeBridge({ deskStorageReady: true })).connected, true);
  assert.deepEqual((await sync.latestBoard('b1')).body.cards.map(card => card.id), ['b'], 'nothing is sent by itself');
  assert.equal((await sync.saveBoard('b1', board('b1', 'd'))).revision, 3);
});

test('가운데 저장이 거절돼도 그 뒤의 저장은 내 앞선 저장 위에 이어진다', async () => {
  let head = 1;
  const sync = createDeskStoreSync({ request: async (method, path, body) => {
    if (path === '/v1/desk/current') return { status: 200, body: { generation: 1 } };
    if (path === '/v1/boards') return { status: 200, body: { boards: [{ boardId: 'b1', headRevision: 1 }] } };
    if (body.body.cards[0].id === 'big') return { status: 413, body: { code: 'BODY_TOO_LARGE' } };
    if (body.expectedRevision !== head) return { status: 409, body: { code: 'BOARD_REVISION_CONFLICT', headRevision: head } };
    return { status: 200, body: { revision: ++head } };
  } });
  await sync.observeBridge({ deskStorageReady: true });
  const saves = await Promise.all(['a', 'big', 'c'].map(card => sync.saveBoard('b1', board('b1', card))));
  assert.deepEqual(saves.map(save => [save.stored, save.revision, save.conflict]), [['both', 2, undefined], ['prefs', undefined, undefined], ['both', 3, undefined]]);
});

test('잇단 저장이 뒤바뀐 순서로 닿아도 저장소 최신은 마지막에 저장한 내용이다', async () => {
  // Three saves in a row: the first is refused, the third (small) lands before the second (large).
  for (const [order, refused] of [[['c', 'a', 'b'], 'a'], [['c', 'b', 'a'], 'a'], [['a', 'c', 'b'], 'a'], [['c', 'b', 'a'], null], [['b', 'c', 'a'], null], [['c', 'a', 'b'], null]]) {
    const store = { head: 1, card: 'start', puts: 0 }, waiting = new Map();
    const sync = createDeskStoreSync({ request: async (method, path, body) => {
      if (path === '/v1/desk/current') return { status: 200, body: { generation: 1 } };
      if (path === '/v1/boards') return { status: 200, body: { boards: [{ boardId: 'b1', headRevision: 1 }] } };
      const card = body.body.cards[0].id;
      if (store.puts++ < 3) await new Promise(resolve => waiting.set(card, resolve));
      if (card === refused) return { status: 413, body: { code: 'BODY_TOO_LARGE' } };
      if (body.expectedRevision !== store.head) return { status: 409, body: { code: 'BOARD_REVISION_CONFLICT', headRevision: store.head } };
      store.card = card;
      return { status: 200, body: { revision: ++store.head } };
    } });
    await sync.observeBridge({ deskStorageReady: true });
    const saves = ['a', 'b', 'c'].map(card => sync.saveBoard('b1', board('b1', card)));
    await Promise.resolve();
    for (const card of order) { waiting.get(card)(); for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve)); }
    const done = await Promise.all(saves), name = `${order} ${refused}`;
    assert.equal(store.card, 'c', name);
    assert.equal(done[2].stored, 'both', name);
    assert.deepEqual(done.map(save => save.conflict), [undefined, undefined, undefined], name);
  }
});
