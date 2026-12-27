// Two windows share one Desk journal: what one window saved last stays in it, whoever saves next.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDeskStore } from '../helper/egdesk-desk-store.mjs';
import * as Recovery from '../overlay/resources/EGDeskRecoveryState.sys.mjs';

const memo = (id, text) => ({ id, type: 'memo', title: text, geometry: { x: 0, y: 0, width: 240, height: 180 }, runtimeState: { text } });
const deskOf = (...cards) => ({ version: 1, cards, shapes: [], desk: { pan: { x: 0, y: 0 }, zoom: 1 } });

function journal(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-two-windows-'));
  const clock = { now: Date.UTC(2026, 11, 22, 3) };
  const opened = [];
  const open = () => { const store = openDeskStore({ dataDir, ownerScope: 'test', now: () => clock.now }); opened.push(store); return store; };
  t.after(() => { for (const store of opened) { try { store.close(); } catch { /* Already closed. */ } } fs.rmSync(dataDir, { recursive: true, force: true }); });
  const holder = { store: open(), reopen() { this.store.close(); this.store = open(); } };
  const request = async (method, route, body) => {
    try {
      if (route === '/v1/boards') return { status: 200, body: holder.store.listBoards() };
      if (method === 'GET') return { status: 200, body: holder.store.current() };
      return { status: 201, body: holder.store.saveCurrent(body) };
    } catch (error) { return { status: error.httpStatus || 500, body: { code: error.code, error: error.message, generation: error.generation } }; }
  };
  const window = async () => { const sync = Recovery.createDeskStoreSync({ request, now: () => clock.now }); assert.equal((await sync.observeBridge({ deskStorageReady: true })).ready, true); return sync; };
  const texts = () => holder.store.generations().generations.map(item => holder.store.generation(item.generation).state.cards.map(card => card.runtimeState.text).join('+'));
  return { clock, holder, window, texts };
}
const saved = async (sync, state) => assert.equal((await sync.saveDesk(state)).stored, 'both');

test('a second window that opens and saves right away does not take the first window\'s last save out of the journal', async t => {
  const { clock, window, texts } = journal(t);
  const a = await window();
  await saved(a, deskOf(memo('a', '첫 창 메모')));
  clock.now += 5_000;
  const b = await window();
  await saved(b, deskOf(memo('b', '둘째 창 메모')));
  assert.deepEqual(texts(), ['둘째 창 메모', '첫 창 메모']);
  // Each window's own next edits still make one recovery point per minute.
  clock.now += 1_000;
  await saved(b, deskOf(memo('b', '둘째 창 메모 2')));
  assert.deepEqual(texts(), ['둘째 창 메모 2', '첫 창 메모']);
});

test('reopening on the other window\'s Desk within the minute keeps what the closed window saved last', async t => {
  const { clock, holder, window, texts } = journal(t);
  const a = await window(), b = await window();
  await saved(b, deskOf(memo('b', '둘째 창 메모')));
  clock.now += 2_000;
  await saved(a, deskOf(memo('a', '첫 창 메모')));
  clock.now += 3_000;
  holder.reopen();
  const again = await window();
  await saved(again, deskOf(memo('b', '둘째 창 메모'), memo('c', '다시 연 뒤')));
  assert.deepEqual(texts(), ['둘째 창 메모+다시 연 뒤', '첫 창 메모', '둘째 창 메모']);
});

test('the bridge\'s own reads for agents and snapshots do not add recovery points', async t => {
  const { clock, holder, window, texts } = journal(t);
  const a = await window();
  for (let edit = 1; edit <= 3; edit += 1) {
    await saved(a, deskOf(memo('a', `메모 ${edit}`)));
    assert.equal(holder.store.current({ forScreen: false }).state.cards[0].runtimeState.text, `메모 ${edit}`);
    clock.now += 1_000;
  }
  assert.deepEqual(texts(), ['메모 3']);
});
