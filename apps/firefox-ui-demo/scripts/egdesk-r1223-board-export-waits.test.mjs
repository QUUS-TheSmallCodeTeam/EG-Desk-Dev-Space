// A Board file holds the save the person just made, even while that save is still on its way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as BoardAgentAsk from '../overlay/resources/EGDeskBoardAgentAsk.sys.mjs';
import { createDeskStoreSync } from '../overlay/resources/EGDeskRecoveryState.sys.mjs';

const source = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const fn = name => {
  const start = source.search(new RegExp(`  (async )?function ${name}\\(`));
  assert.ok(start >= 0, `missing ${name}`);
  return source.slice(start, source.indexOf('\n  }\n', start) + 5);
};
const tick = () => new Promise(resolve => setImmediate(resolve));
const board = text => ({ version: 1, agenda: { id: 'b1' }, cards: [{ id: 'a', type: 'memo', runtimeState: { text } }], shapes: [] });

// The real export hook, Board save and store client; saves wait until let go.
async function desk({ dirty = false } = {}) {
  const stored = { head: 1, text: '처음' };
  const waiting = [];
  let refuse = false, down = false;
  const sync = createDeskStoreSync({ request: async (method, path, body) => {
    if (down) throw new Error('down');
    if (path === '/v1/desk/current') return { status: 200, body: { generation: 1 } };
    if (path === '/v1/boards') return { status: 200, body: { boards: [{ boardId: 'b1', headRevision: stored.head }] } };
    await new Promise(resolve => waiting.push(resolve));
    if (refuse) return { status: 413, body: { code: 'BODY_TOO_LARGE' } };
    if (body.expectedRevision !== stored.head) return { status: 409, body: { code: 'BOARD_REVISION_CONFLICT', headRevision: stored.head } };
    stored.text = body.body.cards[0].runtimeState.text;
    return { status: 200, body: { revision: ++stored.head } };
  } });
  await sync.observeBridge({ deskStorageReady: true });
  const projection = { id: 'p1', boardId: 'b1', dirty };
  const state = { boards: { projections: { p1: projection } }, surface: {} };
  const context = { state, BoardAgentAsk, deskStoreSync: () => sync, document: { getElementById: () => null }, syncBoardCanvasExport() {}, showBoardConflict() {} };
  const api = runInNewContext(`${fn('syncBoardToStore')}\n${fn('savePortableExportSource')}\n({ syncBoardToStore, savePortableExportSource })`, context);
  const save = text => { projection.dirty = false; void api.syncBoardToStore('b1', board(text), '견적'); return true; };
  context.saveCurrentAgendaState = () => save('바뀐 글');
  const exported = () => {
    const file = { text: null, saved: null };
    void api.savePortableExportSource({ scope: 'board', boardId: 'b1' }).then(result => Object.assign(file, { text: stored.text, saved: result.saved }));
    return file;
  };
  return { sync, state, stored, save, exported, refuse: (on = true) => { refuse = on; }, cut: on => { down = on; },
    letGo: async () => { for (let i = 0; i < 6; i += 1) { await tick(); waiting.splice(0).forEach(resolve => resolve()); } } };
}

test('바뀐 보드를 내보내면 먼저 한 저장이 끝난 뒤의 내용이 담긴다', async () => {
  const d = await desk({ dirty: true });
  const file = d.exported();
  await tick();
  assert.equal(file.saved, null, 'the file waits');
  await d.letGo();
  assert.deepEqual(file, { text: '바뀐 글', saved: true });
});

test('방금 저장한 보드를 내보내면 가는 중인 저장을 기다리고, 닫은 보드도 같다', async () => {
  for (const closed of [false, true]) {
    const d = await desk();
    d.save('방금 저장한 글');
    if (closed) d.state.boards.projections = {};
    const file = d.exported();
    await d.letGo();
    assert.deepEqual(file, { text: '방금 저장한 글', saved: true }, closed ? 'closed' : 'open');
  }
});

test('가는 중이던 저장이 거절되면 저장하지 못했다고 알린다', async () => {
  const d = await desk();
  d.save('너무 큰 보드');
  d.refuse();
  const file = d.exported();
  await d.letGo();
  assert.deepEqual(file, { text: '처음', saved: false });
});

test('충돌 뒤 내 구성을 새 버전으로 저장하는 동안에도 기다린다', async () => {
  const d = await desk();
  void d.sync.saveBoardAsNewVersion('b1', board('내 구성'), { headRevision: 1 });
  const file = d.exported();
  await d.letGo();
  assert.deepEqual(file, { text: '내 구성', saved: true });
});

test('이미 실패하고 끝난 저장은 내보내기 직전에 한 번 더 저장하고, 그래도 안 되면 알린다', async () => {
  for (const again of [true, false]) {
    const d = await desk();
    d.refuse();
    d.save('실패한 글');
    await d.letGo();
    d.refuse(!again);
    const file = d.exported();
    await d.letGo();
    assert.deepEqual(file, again ? { text: '실패한 글', saved: true } : { text: '처음', saved: false });
  }
});

test('끊겨서 실패한 저장도 다시 연결된 뒤 내보내면 담긴다', async () => {
  const d = await desk();
  d.cut(true);
  d.save('끊긴 동안의 글');
  await d.letGo();
  d.cut(false);
  await d.sync.observeBridge({ deskStorageReady: true });
  const file = d.exported();
  await d.letGo();
  assert.deepEqual(file, { text: '끊긴 동안의 글', saved: true });
  assert.equal(d.stored.head, 2);
});

test('다른 창이 바꾼 보드는 내보내기 때문에 덮어쓰지 않고, 최신 버전을 열거나 내 구성을 저장한 뒤에는 알리지 않는다', async () => {
  for (const choice of ['none', 'latest', 'mine']) {
    const d = await desk();
    Object.assign(d.stored, { head: 2, text: '다른 창의 글' });
    d.save('내 글');
    await d.letGo();
    if (choice === 'latest') d.sync.openedLatestBoard('b1', 2);
    if (choice === 'mine') { void d.sync.saveBoardAsNewVersion('b1', board('내 글'), { headRevision: 2 }); await d.letGo(); }
    const file = d.exported();
    await d.letGo();
    assert.deepEqual(file, { text: choice === 'mine' ? '내 글' : '다른 창의 글', saved: choice !== 'none' }, choice);
  }
});
