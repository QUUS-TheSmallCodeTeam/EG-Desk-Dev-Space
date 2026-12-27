import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function body(name) {
  const start = source.indexOf(`  function ${name}(`);
  assert.notEqual(start, -1);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}
const desk = id => ({ savedAt: 100, agenda: { id: 'A' }, cards: [{ type: 'memo', id }], shapes: [] });
function profile() {
  let primary = JSON.stringify(desk('original'));
  const copies = new Map(), db = [], notices = [];
  const recovery = RecoveryState.createDeskRecoveryStore({
    read: k => copies.get(k) ?? null, write: (k, v) => copies.set(k, v), listKeys: () => [...copies.keys()],
  });
  const open = () => {
    const ctx = {
      RecoveryState, rawDeskRecord: () => primary, recoveryStore: () => recovery, DESK_SESSION_PREF: 'desk',
      writeSurfacePref: (_, v) => { primary = JSON.stringify(v); return true; },
      serializeDeskSnapshot: () => ctx.local, SurfaceState: { canPersistDeskSession: () => true },
      state: { surface: {}, codex: {} }, document: { getElementById: () => ({}) }, noteDeskRecord() {},
      syncDeskHistoryOpener() {}, syncBoardCanvasExport() {}, boardNotice: msg => { notices.push(msg); },
      deskStoreRequest: async (method, path, body) => {
        if (method !== 'GET') db.push(body.state);
        return { status: 200, body: { generation: 1 + db.length } };
      },
    };
    const api = runInNewContext(`let deskStoreSyncRef = null;\n${body('deskStoreSync')}\n${body('persistDeskSession')}\n({store:deskStoreSync(),persist:persistDeskSession})`, ctx);
    return { ...api, async ready() { await api.store.observeBridge({ deskStorageReady: true }); },
      save(snapshot, options) { ctx.local = snapshot; return api.persist(options); } };
  };
  return { open, db, notices, recovery, primary: () => JSON.parse(primary) };
}

test('another window saves first: a stale autosave, explicit save and unload never publish to either destination', async () => {
  const p = profile(), a = p.open(), b = p.open();
  await Promise.all([a.ready(), b.ready()]);
  const latest = { ...desk('chat'), chat: { threadDrafts: { d: 'unsent' } } };
  assert.equal(b.save(latest), true);
  assert.equal(a.save(desk('note')), false);
  assert.equal(a.save(desk('edited'), { reason: 'explicit' }), false);
  assert.equal(a.save(desk('edited'), { type: 'unload' }), false);
  assert.deepEqual(p.primary(), latest);
  assert.deepEqual(p.db, [latest]);
  assert.equal(p.notices.length, 1);
  const restart = p.open();
  const [copy] = p.recovery.list();
  assert.equal(p.recovery.list().length, 1);
  assert.deepEqual(JSON.parse(copy.raw), desk('edited'));
  assert.equal(restart.save(desk('next')), true);
  assert.equal(b.save(latest), false);
  assert.deepEqual(p.primary(), desk('next'));
});

test('a stale window cannot bypass the guard with a direct export save or restore', async () => {
  const p = profile(), a = p.open(), b = p.open();
  await Promise.all([a.ready(), b.ready()]);
  b.save(desk('new'));
  assert.equal((await a.store.saveDesk(desk('old'), { reason: 'explicit' })).conflict, true);
  assert.equal((await a.store.restoreGeneration(1)).conflict, true);
  assert.deepEqual(p.db, [desk('new')]);
});

test('a restart offers only window copies as merge candidates and never rewrites preserved originals', () => {
  const p = profile(), a = p.open(), b = p.open();
  const original = p.recovery.preserve(JSON.stringify(desk('same')), 'legacy');
  b.save(desk('new'));
  a.save(desk('same'));
  a.save(desk('last'));
  const guard = p.open().store.windowGuard;
  const candidates = guard.rows();
  assert.equal(candidates.length, 1);
  assert.equal(guard.record(original.key), null);
  assert.equal(p.recovery.get(original.key).raw, original.raw);
  const copy = guard.record(candidates[0].generation);
  assert.equal(copy.local, true);
  assert.deepEqual(RecoveryState.missingDeskRecoveryViews(copy.state, ['new']).cards, desk('last').cards);
});

test('a backup write failure never allows the stale desktop to replace the latest one', () => {
  let raw = 'before';
  const warnings = [];
  const guard = RecoveryState.createDeskWindowGuard({ read: () => raw,
    recovery: { saveWindowCopy() { throw Error('full'); } }, notify: ok => warnings.push(ok) });
  raw = 'after';
  assert.equal(guard.protect(desk('lost')), true);
  assert.equal(guard.current(), false);
  assert.deepEqual(warnings, [false]);
});

test('a queued journal write checks again after another window takes over', async () => {
  let release, current = true;
  const writes = [];
  const store = RecoveryState.createDeskStoreSync({ canPublish: () => current, request: async (method, path, body) => {
    if (method !== 'GET') {
      writes.push(body.state);
      await new Promise(resolve => { release = resolve; });
    }
    return { status: 200, body: { generation: 1 } };
  } });
  await store.observeBridge({ deskStorageReady: true });
  const first = store.saveDesk(desk('first'));
  const next = store.saveDesk(desk('next'));
  current = false;
  release();
  await first;
  assert.equal((await next).conflict, true);
  assert.deepEqual(writes, [desk('first')]);
});
