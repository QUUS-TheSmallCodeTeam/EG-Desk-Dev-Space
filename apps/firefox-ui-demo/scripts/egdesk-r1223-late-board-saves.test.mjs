// A Board saved while the connection was down reaches the version history after the reconnect, once, and never over another window's version.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';
import { handleDeskHttp } from '../helper/egdesk-desk-http.mjs';
import { openDeskStore } from '../helper/egdesk-desk-store.mjs';
import * as BoardAgentAsk from '../overlay/resources/EGDeskBoardAgentAsk.sys.mjs';
import * as BoardAgents from '../overlay/resources/EGDeskBoardAgents.sys.mjs';
import * as BoardConsent from '../overlay/resources/EGDeskBoardConsent.sys.mjs';
import { createDeskStoreSync } from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs';

const source = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const fn = name => {
  const start = source.search(new RegExp(`  (async )?function ${name}\\(`));
  assert.ok(start >= 0, `missing ${name}`);
  return source.slice(start, source.indexOf('\n  }\n', start) + 5);
};
const tick = async (times = 40) => { for (let i = 0; i < times; i += 1) await new Promise(resolve => setImmediate(resolve)); };

// The real store and its HTTP rules. Each window has its own store client and its own connection; the Board list is shared.
function profile(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1223-late-');
  let clock = Date.UTC(2026, 11, 23), stamp = 0;
  const store = openDeskStore({ dataDir, ownerScope: 'late', now: () => (clock += 600000), utcOffsetMinutes: 0 });
  t.after(() => { store.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const list = { agendas: {}, meta: {} };
  let marks = null, run = { claims: new Map() };
  const windows = new Set();
  const versions = () => store.listBoards().boards.map(board => [board.boardId, board.headRevision]);
  const open = async ({ down: startDown = false } = {}) => {
    const w = { down: startDown, holdReply: null, loseReply: false, puts: 0, asked: [], closed: false };
    windows.add(w);
    const request = async (method, path, body) => {
      if (w.down || (w.failReads && method === 'GET' && path === '/v1/boards/b1')) throw new Error('down');
      let reply;
      if (method === 'PUT' && path.startsWith('/v1/boards/')) {
        w.puts += 1;
        if (made.refuse) return { status: 413, body: { code: 'BOARD_BODY_TOO_LARGE' } };
      }
      await handleDeskHttp({ method, url: path, headers: { host: '127.0.0.1:39218' } }, new URL(path, 'http://127.0.0.1:39218'),
        { store, readJson: async () => structuredClone(body), send: (status, value) => { reply = { status, body: JSON.parse(JSON.stringify(value)) }; } });
      if (method === 'PUT' && w.holdReply) await w.holdReply;
      if (method === 'PUT' && w.loseReply) throw new Error('timeout');
      return reply;
    };
    w.sync = createDeskStoreSync({ request, readAgendaStore: () => list, now: () => stamp,
      readBoardMarks: () => JSON.parse(marks), writeBoardMarks: next => { if (!w.closed) marks = JSON.stringify(next); }, boardClaims: run.claims, isOpen: () => !w.closed });
    const context = { deskStoreSync: () => w.sync, BoardAgentAsk, persistDeskSession() {}, syncDeskStoreNotice() {}, syncDeskHistoryOpener() {}, syncBoardCanvasExport() {},
      coerceAgendaStore: () => list, BoardLifecycle: { isBoardTrashed: meta => !!meta?.trashedAt }, boardTitleFor: id => list.meta[id].title,
      showBoardConflict: conflict => { w.asked.push(conflict); }, document: { getElementById: () => null }, console, TAG: 'test' };
    const observed = runInNewContext(`${fn('deskStoreBridgeObserved')}\ndeskStoreBridgeObserved`, context);
    w.cut = () => { w.down = true; w.sync.markOffline(); };
    w.reconnect = async () => { w.down = false; await observed({ deskStorageReady: true }); await tick(); };
    w.save = (id, card, title = '견적', from = undefined) => {
      const body = { version: 1, savedAt: ++stamp, agenda: { id, title }, cards: [{ id: card, type: 'memo', geometry: { x: 0, y: 0 } }], shapes: [] };
      list.agendas[id] = body;
      list.meta[id] = { id, title };
      return w.sync.saveBoard(id, body, { title, from });
    };
    w.close = () => { w.closed = true; w.down = true; windows.delete(w); };
    if (!startDown) await w.reconnect();
    return w;
  };
  // Quit and start again: every window goes, the Board list and the marks stay.
  const restart = async options => { for (const w of [...windows]) w.close(); run = { claims: new Map() }; return open(options); };
  // A build from before the marks: it keeps the Board list and the store, and leaves the marks as they were.
  const olderBuild = async work => {
    for (const w of [...windows]) w.close();
    const kept = marks; marks = null;
    const w = await open();
    await work(w); w.close(); marks = kept;
  };
  const top = async (w, id = 'b1') => { const latest = await w.sync.latestBoard(id); return [latest.headRevision, latest.body?.cards[0].id, latest.title]; };
  // A Board the store holds that no window saved, as after a file import.
  const create = (id, card, title) => store.saveBoard(id, { body: { version: 1, agenda: { id, title }, cards: [{ id: card, type: 'memo', geometry: { x: 0, y: 0 } }], shapes: [] }, expectedRevision: null, title });
  const made = { stamp: () => ++stamp, create, open, restart, olderBuild, top, list, versions, refuse: false,
    history: () => store.boardRevisions('b1').revisions.map(row => ({ rev: row.revision, c: store.boardRevision('b1', row.revision).body.cards[0].id })).sort((a, b) => a.rev - b.rev) };
  return made;
}

test('끊긴 동안 여러 번 저장한 보드는 다시 연결되면 마지막 것만 한 번 버전 기록에 올라간다', async t => {
  const p = profile(t), w = await p.open();
  await w.save('b1', 'before');
  w.cut();
  for (const card of ['x', 'y', 'last']) assert.equal((await w.save('b1', card)).stored, 'prefs');
  await w.save('new', 'n'); // a Board made while the connection was down
  await w.reconnect();
  assert.deepEqual([await p.top(w), await p.top(w, 'new')], [[2, 'last', '견적'], [1, 'n', '견적']]);
  const { puts } = w;
  for (let i = 0; i < 3; i += 1) { w.cut(); await w.reconnect(); }
  assert.equal(w.puts, puts, 'nothing is sent again');
  assert.equal((await w.save('b1', 'after')).revision, 3);
});

test('그사이 다른 창이 바꾼 보드는 덮어쓰지 않는다', async t => {
  const p = profile(t), w = await p.open();
  await w.save('b1', 'before');
  const other = await p.open();
  w.cut();
  await w.save('b1', 'mine');
  assert.equal((await other.save('b1', 'theirs')).revision, 2);
  await w.reconnect();
  w.cut();
  await w.reconnect();
  assert.deepEqual(await p.top(w), [2, 'theirs', '견적']);
  // This window still has not seen their version when the connection drops again.
  w.cut();
  await w.save('b1', 'mine again');
  await w.reconnect();
  assert.deepEqual(await p.top(w), [2, 'theirs', '견적']);
});

test('두 창이 함께 끊겼으면 마지막에 저장한 것 하나만 올라간다', async t => {
  const p = profile(t), w = await p.open();
  await w.save('b1', 'before');
  const other = await p.open();
  w.cut(); other.cut();
  await w.save('b1', 'first');
  await other.save('b1', 'last');
  await w.reconnect();
  await other.reconnect();
  assert.deepEqual(await p.top(w), [2, 'last', '견적']);
});

test('올리는 도중 또 끊겨도 같은 것이 두 번 올라가지 않는다', async t => {
  const p = profile(t), w = await p.open();
  await w.save('b1', 'before');
  w.cut();
  await w.save('b1', 'late');
  w.loseReply = true; // it reaches the store, the answer does not come back
  await w.reconnect();
  w.loseReply = false;
  await w.reconnect();
  assert.deepEqual(await p.top(w), [2, 'late', '견적']);
  // The version on top holds exactly what was sent, so the next late save goes on from it.
  w.cut();
  await w.save('b1', 'next');
  await w.reconnect();
  assert.deepEqual(await p.top(w), [3, 'next', '견적']);
  const { puts } = w;
  // The answer comes only after another reconnect.
  w.cut();
  await w.save('b1', 'later');
  let release;
  w.holdReply = new Promise(resolve => { release = resolve; });
  await w.reconnect();
  w.cut();
  await w.reconnect();
  release();
  await tick();
  assert.deepEqual(await p.top(w), [4, 'later', '견적']);
  assert.equal(w.puts, puts + 1);
});

test('저장이 가는 중에 끊기고 그 뒤 또 저장했으면, 앞선 저장 위에 마지막 것이 올라간다', async t => {
  const p = profile(t), w = await p.open();
  await w.save('b1', 'before');
  let release;
  w.holdReply = new Promise(resolve => { release = resolve; });
  const first = w.save('b1', 'sent');
  await tick();
  w.cut();
  await w.save('b1', 'x');
  await w.save('b1', 'last');
  await w.reconnect();
  assert.equal(w.puts, 2, 'the first answer comes first');
  w.holdReply = null;
  release();
  assert.equal((await first).stored, 'both');
  await tick();
  assert.deepEqual(await p.top(w), [3, 'last', '견적']);
});

test('끊긴 동안 이름을 바꾸면 바꾼 이름으로 올라가고, 목록에서 없앤 보드는 올라가지 않는다', async t => {
  const p = profile(t), w = await p.open();
  await w.save('b1', 'before');
  w.cut();
  await w.save('b1', 'late');
  await w.save('gone', 'g');
  p.list.agendas.b1 = { ...p.list.agendas.b1, savedAt: 999, agenda: { id: 'b1', title: '새 이름' } };
  p.list.meta.b1.title = '새 이름';
  delete p.list.agendas.gone;
  await w.reconnect();
  assert.deepEqual(await p.top(w), [2, 'late', '새 이름']);
  assert.deepEqual(p.versions(), [['b1', 2]]);
});

test('보드를 휴지통으로 옮기는 중이면 올리지 않는다', async t => {
  const p = profile(t), w = await p.open();
  await w.save('b1', 'before');
  w.cut();
  await w.save('b1', 'late');
  const release = BoardAgentAsk.claimBoardAskLifecycle(['b1']);
  await w.reconnect();
  assert.deepEqual(await p.top(w), [1, 'before', '견적']);
  release();
});

test('충돌 창에서 최신 버전을 연 뒤 저장하면 그 위에 이어지고, 그 뒤 다른 창이 또 바꿨으면 충돌이다', async t => {
  for (const again of [false, true]) {
    const p = profile(t), w = await p.open();
    await w.save('b1', 'before');
    const other = await p.open();
    assert.equal((await other.save('b1', 'theirs')).revision, 2);
    const conflict = await w.save('b1', 'mine');
    assert.equal(conflict.conflict, true);
    // The real conflict panel: 최신 버전 보기, then 최신 버전으로 열기.
    let actions, opened;
    const panel = { isConnected: true, remove() {}, replaceChildren() {}, querySelector: () => null, addEventListener() {} };
    const context = { document: { getElementById: () => null, documentElement: { appendChild() {} } }, el: () => panel, deskStoreSync: () => w.sync,
      boardConflictView: (_conflict, handlers) => { actions = handlers; return {}; }, boardTitleFor: () => '견적', boardDoneNotice() {}, boardNotice() {},
      applyBoardBodyLocally: async (_id, body) => { opened = body; return true; } };
    runInNewContext(`${fn('showBoardConflict')}\nshowBoardConflict`, context)({ boardId: 'b1', snapshot: {}, title: '견적', headRevision: conflict.headRevision });
    await actions.onShowLatest();
    if (again) {
      assert.equal((await other.save('b1', 'theirs again')).revision, 3);
      w.cut();
      await w.reconnect(); // the store list now names a version this window has not opened
    }
    await actions.onOpenLatest();
    assert.equal(opened.cards[0].id, 'theirs');
    const saved = await w.save('b1', 'on top');
    assert.deepEqual([saved.stored, saved.revision, saved.conflict], again ? ['prefs', undefined, true] : ['both', 3, undefined]);
    assert.equal((await p.top(w))[1], again ? 'theirs again' : 'on top');
  }
});

test('답을 못 받은 저장이 저장소에 있으면 내 것으로 알아보고, 다른 창의 것이면 그대로 둔다', async t => {
  for (const other of [false, true]) {
    const p = profile(t), w = await p.open();
    await w.save('b1', 'before');
    w.loseReply = true;
    assert.equal((await w.save('b1', 'sent')).stored, 'prefs');
    w.loseReply = false;
    if (other) assert.equal((await (await p.open()).save('b1', 'theirs', '견적', p.list.agendas.b1)).revision, 3);
    await w.save('b1', 'x'); // still down, and saved twice more
    await w.save('b1', 'last');
    await w.reconnect();
    assert.deepEqual(await p.top(w), other ? [3, 'theirs', '견적'] : [3, 'last', '견적']);
  }
});

test('다시 연결된 창에서 직접 저장해도, 그사이 다른 창이 바꾼 보드는 충돌로 묻는다', async t => {
  const p = profile(t), w = await p.open();
  await w.save('b1', 'before');
  const other = await p.open();
  w.cut();
  assert.equal((await other.save('b1', 'theirs')).revision, 2);
  await w.reconnect();
  for (const card of ['mine', 'mine again']) {
    const saved = await w.save('b1', card);
    assert.deepEqual([saved.conflict, saved.headRevision], [true, 2], card);
  }
  // Only looking at the version list is not opening that version either.
  await w.sync.boardRevisions('b1');
  assert.equal((await w.save('b1', 'mine still')).conflict, true);
  assert.deepEqual(await p.top(w), [2, 'theirs', '견적']);
  // The person answers the panel: 내 구성을 새 버전으로 저장. After that nothing is asked again.
  assert.equal((await w.sync.saveBoardAsNewVersion('b1', p.list.agendas.b1, { headRevision: 2 })).revision, 3);
  assert.equal((await w.save('b1', 'after')).revision, 4);
});

test('다른 창이 저장한 보드를 목록에서 연 뒤 저장하면 충돌이 아니다', async t => {
  const p = profile(t), w = await p.open();
  await w.save('b1', 'before');
  const other = await p.open();
  await other.save('b1', 'theirs');
  const from = p.list.agendas.b1; // opened from the shared Board list
  w.cut();
  await w.reconnect();
  const saved = await w.save('b1', 'on top', '견적', from);
  assert.deepEqual([saved.stored, saved.revision], ['both', 3]);
});

test('한 창에서 끊김, 다시 연결, 잇단 저장, 답 못 받음, 껐다 켜기를 섞어도 충돌은 0번이고 마지막 저장이 남는다', async t => {
  let seed = 20261224;
  const rand = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  let conflicts = 0, saves = 0;
  for (let round = 0; round < 12; round += 1) {
    const p = profile(t);
    let w = await p.open();
    const running = [];
    let asked = 0;
    let last = null;
    for (let step = 0; step < 24; step += 1) {
      const act = rand(9);
      if (act < 4) {
        const from = p.list.agendas.b1;
        last = `c${round}-${step}`;
        saves += 1;
        running.push(w.save('b1', last, '견적', from));
        if (act < 2) await running.at(-1);
      } else if (act === 4) w.cut();
      else if (act === 5) await w.reconnect();
      else if (act === 6) w.loseReply = !w.loseReply;
      else if (act === 7) { asked += w.asked.length; w = await p.restart({ down: rand(2) === 1 }); }
      else await tick(rand(4));
    }
    w.loseReply = false;
    await w.reconnect();
    conflicts += (await Promise.all(running)).filter(save => save.conflict).length + asked + w.asked.length;
    if (!last) continue;
    w.cut();
    await w.reconnect();
    assert.equal((await p.top(w))[1], last, `round ${round}`);
  }
  assert.ok(saves > 100);
  assert.equal(conflicts, 0);
});

test('끊긴 동안 저장하고 앱을 껐다 켜면, 연결될 때 마지막 것이 한 번 올라간다', async t => {
  const p = profile(t);
  let w = await p.open();
  await w.save('b1', 'before');
  w.cut();
  await w.save('b1', 'x');
  await w.save('b1', 'last');
  await w.save('new', 'n');
  w = await p.restart();
  assert.deepEqual([await p.top(w), await p.top(w, 'new')], [[2, 'last', '견적'], [1, 'n', '견적']]);
  w = await p.restart();
  assert.equal(w.puts, 0, 'nothing is left to send');
  // Started without a connection, and saved there.
  w = await p.restart({ down: true });
  await w.save('b1', 'before the first connection');
  await w.reconnect();
  assert.deepEqual(await p.top(w), [3, 'before the first connection', '견적']);
  assert.equal((await w.save('b1', 'after')).revision, 4);
  assert.deepEqual(w.asked, []);
});

test('앱을 끄기 전에 다른 창이 바꾼 보드는 켠 뒤 한 창에서만 묻고 덮어쓰지 않는다', async t => {
  const p = profile(t), w = await p.open();
  await w.save('b1', 'before');
  const other = await p.open();
  w.cut();
  assert.equal((await other.save('b1', 'theirs')).revision, 2);
  await w.save('b1', 'mine');
  const first = await p.restart(), second = await p.open();
  assert.deepEqual([first, second].map(item => item.asked.map(ask => [ask.boardId, ask.snapshot.cards[0].id, ask.headRevision])), [[['b1', 'mine', 2]], []]);
  first.cut();
  await first.reconnect();
  assert.equal(first.asked.length, 1, 'a reconnect does not ask again');
  assert.equal((await first.save('b1', 'mine again')).conflict, true);
  assert.deepEqual(await p.top(first), [2, 'theirs', '견적']);
  // Not answered: the next start asks again. Answered: never again.
  let again = await p.restart();
  assert.equal(again.asked.length, 1);
  assert.equal((await again.sync.saveBoardAsNewVersion('b1', again.asked[0].snapshot, { headRevision: 2 })).revision, 3);
  again = await p.restart();
  assert.deepEqual([again.asked, again.puts], [[], 0]);
});

test('답을 못 받고 앱을 꺼도 켠 뒤 내 것으로 알아본다', async t => {
  const p = profile(t);
  let w = await p.open();
  await w.save('b1', 'before');
  w.loseReply = true;
  await w.save('b1', 'sent');
  w = await p.restart();
  assert.deepEqual([await p.top(w), w.asked], [[2, 'sent', '견적'], []]);
  w.loseReply = true;
  await w.save('b1', 'sent again');
  await w.save('b1', 'last');
  w = await p.restart();
  assert.deepEqual([await p.top(w), w.asked], [[4, 'last', '견적'], []]);
});

test('저장하지 못한 창을 닫고 새 창을 열어도 이어서 올린다', async t => {
  const p = profile(t), w = await p.open();
  await w.save('b1', 'before');
  w.cut();
  await w.save('b1', 'late');
  const beside = await p.open();
  assert.deepEqual(await p.top(beside), [1, 'before', '견적'], 'the window that saved is still open');
  w.close();
  const next = await p.open();
  assert.deepEqual(await p.top(next), [2, 'late', '견적']);
  assert.deepEqual([...beside.asked, ...next.asked], []);
});

test('잇달아 저장한 것이 가는 중에 앱을 꺼도, 켠 뒤 마지막 것이 묻지 않고 올라간다', async t => {
  const p = profile(t);
  let w = await p.open();
  await w.save('b1', 'before');
  w.holdReply = new Promise(() => {}); // the first one reaches the store, no answer comes
  void w.save('b1', 'sent');
  await tick();
  void w.save('b1', 'last');
  await tick();
  w = await p.restart();
  assert.deepEqual([await p.top(w), w.asked], [[3, 'last', '견적'], []]);
});

test('늦게 온 옛 저장은 답을 기다리는 더 새 저장 위에 쓰지 않는다', async () => {
  const store = { head: 1, card: 'start' }, waiting = new Map(), written = [];
  let puts = 0;
  const board = card => ({ version: 1, agenda: { id: 'b1' }, cards: [{ id: card }], shapes: [] });
  const sync = createDeskStoreSync({ request: async (method, path, body) => {
    if (path === '/v1/desk/current') return { status: 200, body: { generation: 1 } };
    if (path === '/v1/boards') return { status: 200, body: { boards: [{ boardId: 'b1', headRevision: 1 }] } };
    if (method === 'GET') return { status: 200, body: { headRevision: store.head, head: { revision: store.head, body: board(store.card) } } };
    const card = body.body.cards[0].id, first = puts++ < 3;
    if (first) await new Promise(resolve => waiting.set(card, resolve));
    if (card === 'c') return { status: 413, body: { code: 'BODY_TOO_LARGE' } };
    if (body.expectedRevision !== store.head) return { status: 409, body: { code: 'BOARD_REVISION_CONFLICT', headRevision: store.head } };
    Object.assign(store, { head: store.head + 1, card });
    written.push(card);
    const revision = store.head;
    if (first && card === 'b') await new Promise(resolve => waiting.set('b answer', resolve));
    return { status: 200, body: { revision } };
  } });
  await sync.observeBridge({ deskStorageReady: true });
  const saves = ['a', 'b', 'c'].map(card => sync.saveBoard('b1', board(card)));
  for (const step of ['b', 'a', 'c', 'b answer']) { await tick(); waiting.get(step)(); }
  await Promise.all(saves);
  assert.deepEqual(written, ['b'], 'a is older than b and stays out');
});

test('너무 커서 거절된 보드는 앱을 켤 때마다 다시 보내지 않는다', async t => {
  const p = profile(t);
  let w = await p.open();
  await w.save('b1', 'before');
  p.refuse = true;
  assert.equal((await w.save('b1', 'big')).error, 'BOARD_BODY_TOO_LARGE');
  w = await p.restart();
  assert.deepEqual([w.puts, w.asked, await p.top(w)], [0, [], [1, 'before', '견적']]);
  p.refuse = false;
  assert.equal((await w.save('b1', 'small')).revision, 2);
});

test('맨 위 판을 읽지 못하면 다른 창이 바꿨다고 하지 않고, 다시 연결될 때 가린다', async t => {
  for (const theirs of [false, true]) {
    const p = profile(t), w = await p.open();
    await w.save('b1', 'before');
    await (await p.open()).save('b1', 'other window');
    const from = p.list.agendas.b1; // opened from the Board list
    w.failReads = true;
    const saved = await w.save('b1', 'on top', '견적', theirs ? undefined : from);
    assert.deepEqual([saved.stored, saved.conflict], ['prefs', theirs ? true : undefined]);
    w.failReads = false;
    w.cut();
    await w.reconnect();
    assert.deepEqual(await p.top(w), theirs ? [2, 'other window', '견적'] : [3, 'on top', '견적']);
  }
});

test('답을 못 받은 저장이 있는 채로 끄고, 켜서 연결되기 전에 또 저장해도 묻지 않는다', async t => {
  const p = profile(t);
  let w = await p.open();
  await w.save('b1', 'before');
  w.loseReply = true;
  await w.save('b1', 'sent');
  await w.save('b1', 'x');
  w = await p.restart({ down: true });
  const saved = await w.save('b1', 'last', '견적', p.list.agendas.b1);
  assert.equal(saved.stored, 'prefs');
  await w.reconnect();
  assert.deepEqual([await p.top(w), w.asked], [[3, 'last', '견적'], []]);
});

test('닫힌 창의 저장을 대신 올린 창이 옛 보드를 저장하면, 본 적 없는 판이므로 묻는다', async t => {
  const p = profile(t), a = await p.open();
  await a.save('b1', 'before');
  const b = await p.open(), old = p.list.agendas.b1;
  a.cut();
  await a.save('b1', 'from a');
  a.close();
  b.cut();
  await b.reconnect();
  assert.deepEqual(await p.top(b), [2, 'from a', '견적'], 'nothing is lost');
  const saved = await b.save('b1', 'from b', '견적', old);
  assert.deepEqual([saved.conflict, saved.headRevision], [true, 2]);
  assert.deepEqual(await p.top(b), [2, 'from a', '견적']);
});

test('연결되기 전에 다른 창이 저장한 보드는, 늦게 연결된 창이 본 것으로 치지 않고 묻는다', async t => {
  const p = profile(t);
  let a = await p.open();
  await a.save('b1', 'before');
  a = await p.restart();
  const b = await p.open({ down: true }), old = p.list.agendas.b1;
  await a.save('b1', 'from a', '견적', old);
  await b.reconnect();
  const saved = await b.save('b1', 'from b', '견적', old);
  assert.deepEqual([saved.conflict, saved.headRevision], [true, 2]);
  assert.deepEqual(await p.top(b), [2, 'from a', '견적']);
});

test('다른 창이 만든 보드를 열어 둔 창이 다시 연결돼도, 그사이 바뀐 버전을 본 것으로 치지 않는다', async t => {
  const p = profile(t), a = await p.open(), b = await p.open();
  await a.save('b1', 'before');
  const old = p.list.agendas.b1; // b opens it from the Board list
  b.cut();
  await a.save('b1', 'from a', '견적', old);
  await b.reconnect();
  const saved = await b.save('b1', 'from b', '견적', old);
  assert.deepEqual([saved.conflict, saved.headRevision], [true, 2]);
  const seen = await a.save('b1', 'next', '견적', p.list.agendas.b1);
  assert.deepEqual([seen.stored, seen.revision], ['both', 3], 'the window that made it goes on');
});

const saving = ['followBoardRename', 'renameAgenda', 'saveCurrentAgendaState'].filter(name => source.includes(`  function ${name}(`));
// The production save paths of one window, over its real store client.
function screen(p, w, boardId, extra = []) {
  const projection = { id: 'r1', boardId, title: p.list.meta[boardId]?.title, source: null, members: [] }, sends = [];
  const cloneJson = value => JSON.parse(JSON.stringify(value));
  let cards = [];
  const context = { state: { boards: { projections: { r1: projection }, activeProjectionId: 'r1' }, surface: {}, codex: {}, agenda: {} }, deskStoreSync: () => w.sync, coerceAgendaStore: () => p.list, cloneJson,
    writeAgendaStoreAndSync: next => Boolean(Object.assign(p.list, { agendas: next.agendas, meta: next.meta })), ensureAgendaMeta: (store, id) => store.meta[id], boardAgentsOn: () => true, boardConsentOn: () => true, boardTopicOn: () => false,
    BoardConsent,
    BoardAgentAsk: { trackBoardAskLifecycleSave: (_id, save) => { const sent = Promise.resolve().then(save); sends.push(sent); return sent; }, boardAskLifecycleBusy: () => false },
    syncBoardCanvasExport() {}, showBoardConflict: conflict => { w.asked.push(conflict); }, invalidateReviewContext() {}, forgetReviewBoards() {}, syncViewportAgendaRail() {},
    document: { getElementById: () => null }, refreshBoardRegion() {}, selectBoardProjection() {}, scheduleDeskSessionSave() {}, normalizeAgendaTitle: name => name, safeLocalBoardSnapshot: cloneJson, Date: { now: p.stamp },
    serializeAgendaSnapshot: () => ({ version: 1, savedAt: p.stamp(), agenda: { ...projection.source?.agenda, id: boardId, title: projection.title }, cards, shapes: [] }) };
  const api = new Function(...Object.keys(context), `${['syncBoardToStore', 'commitBoardAgents', 'commitBoardConsent', 'applyPortableImport', ...extra].map(fn).join('\n')}
    return { commitBoardAgents, commitBoardConsent, applyPortableImport${extra.map(name => `, ${name}`).join('')} };`)(...Object.values(context));
  return { import: api.applyPortableImport, projection, rename: name => api.renameAgenda(boardId, name),
    save: (...ids) => { cards = ids.map(id => ({ id, type: 'memo', geometry: { x: 0, y: 0 } })); assert.ok(api.saveCurrentAgendaState()); },
    openFromList: () => { cards = cloneJson(p.list.agendas[boardId].cards); projection.source = cloneJson(p.list.agendas[boardId]); projection.title = p.list.meta[boardId].title; },
    agent: name => assert.ok(api.commitBoardAgents(projection, saved => BoardAgents.addAgent(saved, `profile-${name}`)).changed),
    consent: () => { const [feature] = BoardConsent.enableableFeatures(); assert.ok(api.commitBoardConsent(projection, feature, !BoardConsent.consentFeaturesOf(p.list.agendas[boardId]).includes(feature)).changed); },
    settled: async () => { const all = await Promise.all(sends.splice(0)); await tick(); return all.map(row => [row.stored, row.conflict === true, ...(row.error ? [row.error] : [])]); } };
}

test('파일로 가져온 보드를 열고 Agent를 놓거나 동의 설정이나 이름을 바꿔도 묻지 않는다', async t => {
  for (const act of ['agent', 'consent', 'rename']) {
    const p = profile(t), w = await p.open();
    p.create('b1', 'imported', '가져온 보드');
    const s = screen(p, w, 'b1', saving);
    await s.import({ boards: [{ boardId: 'b1', title: '가져온 보드' }] });
    s.openFromList();
    if (act === 'rename') assert.equal((await w.save('b1', 'imported', '새 이름')).conflict, undefined, act);
    else { s[act]('a'); assert.deepEqual(await s.settled(), [['both', false]], act); }
    assert.deepEqual([(await p.top(w))[0], w.asked.length], [2, 0], act);
  }
});

test('다른 창이 저장한 보드를 목록에서 열고 바로 Agent를 놓거나 동의 설정을 바꿔도 묻지 않고, 그 뒤 바뀐 것은 묻는다', async t => {
  for (const act of ['agent', 'consent']) {
    const p = profile(t), a = await p.open(), b = await p.open();
    await a.save('b1', 'from a');
    const s = screen(p, b, 'b1', saving);
    p.list.meta.b1.title = p.list.agendas.b1.agenda.title = '새 이름'; // renamed in the Board list
    s.openFromList();
    s[act]('a');
    s[act]('b');
    assert.equal((await s.settled()).some(([, conflict]) => conflict), false, act);
    assert.deepEqual(b.asked, [], act);
    const old = p.list.agendas.b1;
    await a.save('b1', 'a again', '새 이름', old);
    s[act]('c');
    assert.deepEqual(await s.settled(), [['prefs', true]], act);
    assert.equal(b.asked.length, 1, act);
  }
});

// Two windows show the same saved Board.
async function twoScreens(t) {
  const p = profile(t), windows = [await p.open(), await p.open()];
  p.list.meta.b1 = { id: 'b1', title: '견적' };
  const [a, b] = windows.map(w => screen(p, w, 'b1', saving));
  a.projection.source = { agenda: { id: 'b1', title: '견적' } };
  a.save('one');
  assert.deepEqual(await a.settled(), [['both', false]]);
  for (const s of [a, b]) s.openFromList();
  const names = async () => { const { title, body } = await windows[0].sync.latestBoard('b1'); return [title, body.agenda.title, p.list.meta.b1.title, p.list.agendas.b1.agenda.title]; };
  return { p, a, b, windows, names };
}

test('한 창에서 보드 이름만 바꾸면, 다른 창의 다음 저장은 묻지 않고 새 이름을 따라간다', async t => {
  for (const stored of [true, false]) for (const act of ['save', 'agent', 'consent']) {
    const { a, b, windows, names } = await twoScreens(t), label = `${act} ${stored}`;
    a.rename('새 이름');
    if (stored) { a.save('one'); await a.settled(); }
    if (act === 'save') b.save('one', 'two'); else b[act]('x');
    assert.deepEqual(await b.settled(), [['both', false]], label);
    assert.deepEqual(await names(), Array(4).fill('새 이름'), label);
    assert.equal(b.projection.title, '새 이름', label);
    a.rename('또 새 이름'); // named again: still nothing to ask
    b.save('one', 'two', 'three');
    assert.deepEqual(await b.settled(), [['both', false]], label);
    assert.deepEqual(await names(), Array(4).fill('또 새 이름'), label);
    assert.deepEqual(windows.map(w => w.asked.length), [0, 0], label);
  }
});

test('두 창에서 보드 이름을 서로 다르게 바꿨으면 덮지 않고 묻는다', async t => {
  for (const act of ['save', 'agent']) {
    const { a, b, windows, names } = await twoScreens(t);
    b.rename('b 이름');
    a.rename('a 이름');
    a.save('one');
    await a.settled();
    if (act === 'save') b.save('one', 'two'); else b.agent('x');
    assert.deepEqual(await b.settled(), [['prefs', true]], act);
    assert.equal((await names())[1], 'a 이름', act);
    assert.deepEqual(windows.map(w => w.asked.length), [0, 1], act);
  }
});

test('이름을 바꿔 저장한 창은, 다른 창이 그 뒤 이름을 또 바꿔도 묻지 않고 따라간다', async t => {
  for (const act of ['save', 'agent']) {
    const { a, b, windows, names } = await twoScreens(t);
    b.rename('b 이름');
    if (act === 'save') b.save('one'); else b.agent('x');
    assert.deepEqual(await b.settled(), [['both', false]], act);
    a.openFromList();
    a.rename('a 이름');
    a.save('one');
    assert.deepEqual(await a.settled(), [['both', false]], act);
    b.save('one', 'two');
    assert.deepEqual(await b.settled(), [['both', false]], act);
    assert.deepEqual(await names(), Array(4).fill('a 이름'), act);
    assert.deepEqual(windows.map(w => w.asked.length), [0, 0], act);
  }
});

test('옛 판에서 저장한 보드를 새 판에서 열지 않고 저장해도 묻지 않고, 그 뒤 다른 창이 바꾼 것은 묻는다', async t => {
  const p = profile(t), first = await p.open();
  await first.save('b1', 'new build');
  await p.olderBuild(async w => { await w.save('b1', 'older build'); await w.save('b1', 'older build again'); });
  const again = await p.restart();
  assert.equal((await again.save('b1', 'new build again')).stored, 'both');
  assert.deepEqual([(await p.top(again)).slice(0, 2), again.asked.length], [[4, 'new build again'], 0]);
  // Saved by the older build, then changed by a window this one has not heard from.
  await p.olderBuild(w => w.save('b1', 'older build once more'));
  const third = await p.restart({ down: true }), other = await p.open();
  await other.save('b1', 'other window');
  await third.reconnect();
  assert.equal((await third.save('b1', 'mine')).conflict, true);
  assert.deepEqual((await p.top(other)).slice(0, 2), [6, 'other window']);
});

test('끊긴 채 저장하고 끈 보드를 옛 판에서 다시 저장했으면, 새 판을 켤 때 묻지 않는다', async t => {
  const p = profile(t), first = await p.open();
  await first.save('b1', 'saved');
  first.cut(); await first.save('b1', 'not sent');
  await p.olderBuild(w => w.save('b1', 'older build'));
  const again = await p.restart(); await tick();
  assert.equal(again.asked.length, 0);
  assert.deepEqual(await p.top(again), [2, 'older build', '견적']);
  assert.equal((await again.save('b1', 'after')).stored, 'both');
});
