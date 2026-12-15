// 임시 이름(승인 대기): Undo/Redo, Reopen-Closed, Desk Save/Restore/Export Persistence & Card-to-Board Transfer Audit Regression Suite (round 20261216, lane urp-audit-1216).
// Pure Node only (zero Firefox launches). Every test reproduces a real defect found on base 3e41332a.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileFunction } from 'node:vm';

import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as TalkUndoLayout from '../overlay/resources/EGDeskTalkUndoLayout.sys.mjs';
import * as RestoreCard from '../overlay/resources/EGDeskRestoreCard.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import * as PortableState from '../overlay/resources/EGDeskPortableState.sys.mjs';
import * as BoardLifecycle from '../overlay/resources/EGDeskBoardLifecycle.sys.mjs';
import * as BoardMembership from '../overlay/resources/EGDeskBoardMembership.sys.mjs';
import { mergeBoardBodies, openDeskStore } from '../helper/egdesk-desk-store.mjs';
import { openPrivateJsonStore } from '../helper/egdesk-private-json-store.mjs';

const appDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const surfaceSource = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function extractFunction(src, name) {
  const markers = [`  async function ${name}(`, `  function ${name}(`];
  let start = -1;
  for (const m of markers) {
    start = src.indexOf(m);
    if (start >= 0) break;
  }
  assert.ok(start >= 0, `function ${name} found in eg-desk-surface.uc.js`);
  const end = src.indexOf('\n  }', start);
  assert.ok(end > start, `end of function ${name} found`);
  return src.slice(start, end + 4);
}

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix), { mode: 0o700 });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const defer = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

test('1. EGDeskCanvasLayout: Infinity grid/offset, huge-span overflow, large unionRect, null groups, NaN tolerance', () => {
  const items = [
    { id: 'c1', rect: { x: 100, y: 80, width: 300, height: 200 } },
    { id: 'c2', rect: { x: 120, y: 90, width: 280, height: 180 } },
  ];

  // grid: Infinity previously produced 0 * Infinity = NaN coordinates for every card.
  const arranged = CanvasLayout.arrangeWithoutOverlap({ items, grid: Infinity });
  assert.equal(arranged.placements.length, 2);
  for (const p of arranged.placements) {
    assert.ok([p.x, p.y, p.width, p.height].every(Number.isFinite), `finite placement for ${p.id}: ${JSON.stringify(p)}`);
  }

  const inView = CanvasLayout.arrangeInVisibleArea({
    items,
    grid: Infinity,
    visible: { left: 0, top: 0, right: 1200, bottom: 800 },
  });
  assert.equal(inView.placements.length, 2);
  for (const p of inView.placements) {
    assert.ok([p.x, p.y, p.width, p.height].every(Number.isFinite), `finite visible placement for ${p.id}: ${JSON.stringify(p)}`);
  }

  // toWorldRect overflow: right - left = Infinity must be rejected.
  assert.equal(CanvasLayout.toWorldRect({ left: -1e308, top: 0, right: 1e308, bottom: 100 }), null);

  // unionRect extreme span must return null (not width: Infinity) and large list must not stack-overflow.
  assert.equal(CanvasLayout.unionRect([
    { x: -1e308, y: 0, width: 100, height: 100 },
    { x: 1e308, y: 0, width: 100, height: 100 },
  ]), null);
  const many = Array.from({ length: 160_000 }, (_, i) => ({ x: i, y: 0, width: 10, height: 10 }));
  const u = CanvasLayout.unionRect(many);
  assert.deepEqual(u, { x: 0, y: 0, width: 160_009, height: 10 });

  // addProjectionMember with non-finite projection offset must not poison stored geometry with -Infinity/NaN.
  const projections = {
    p1: { id: 'p1', boardId: 'b1', offset: { x: Infinity, y: NaN }, members: [], idMap: {} },
  };
  const added = CanvasLayout.addProjectionMember(projections, {
    projectionId: 'p1',
    viewId: 'card-1',
    record: { id: 'card-1', type: 'memo', geometry: { x: 120, y: 240, width: 240, height: 160 } },
  });
  assert.equal(added.changed, true);
  assert.equal(added.member.record.geometry.x, 120);
  assert.equal(added.member.record.geometry.y, 240);

  // canvasRootGroup / canvasGroupLeaves must tolerate non-array groups without throwing.
  assert.equal(CanvasLayout.canvasRootGroup(null, { id: 'g1' }), null);
  assert.deepEqual(CanvasLayout.canvasGroupLeaves(null, 'g1'), []);

  // createLayoutHistory with NaN tolerance must fall back to safe default instead of marking every step stale.
  const hist = CanvasLayout.createLayoutHistory({ tolerance: NaN });
  const before = { x: 10, y: 20, width: 200, height: 150 };
  const after = { x: 60, y: 20, width: 200, height: 150 };
  assert.equal(hist.record({ label: 'move', items: [{ id: 'c1', before, after }] }), true);
  const undone = hist.undo(id => (id === 'c1' ? after : null));
  assert.equal(undone.status, 'undone');
  assert.equal(undone.rects[0].x, 10);
});

test('2. EGDeskTalkUndoLayout: controller bounds entries map to prevent unbounded memory growth', () => {
  const ctrl = TalkUndoLayout.createTalkUndoLayoutController({
    fetch: async () => ({ ok: true, json: async () => ({ status: 'none' }) }),
  });
  for (let i = 0; i < 600; i += 1) {
    const key = `turn-${i}`;
    ctrl.watch(key);
    ctrl.skip(key);
  }
  assert.equal(ctrl.entry('turn-0'), null, 'oldest entry beyond cap must be evicted');
  assert.equal(ctrl.entry('turn-199'), null, 'entries beyond 400 cap must be evicted');
  assert.deepEqual(ctrl.entry('turn-599'), { status: 'none' }, 'newest entries remain');
  assert.deepEqual(ctrl.entry('turn-200'), { status: 'none' }, 'exact 400th newest entry remains');
});

test('3. EGDeskRestoreCard: prototype keys in type/reason never return Function objects or undefined line', () => {
  for (const protoKey of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty']) {
    const titleInfo = RestoreCard.restoreCardTitle({ type: protoKey });
    assert.equal(typeof titleInfo.title, 'string', `title must be string for type=${protoKey}`);
    const reasonKey = RestoreCard.restoreCardReasonKey(protoKey);
    assert.equal(reasonKey, 'failed', `reasonKey must fall back to failed for ${protoKey}`);
    const view = RestoreCard.restoreCardView({ type: protoKey }, protoKey);
    assert.equal(typeof view.title, 'string');
    assert.equal(typeof view.line, 'string');
    assert.equal(view.line, RestoreCard.RESTORE_CARD_TEXT.failed);
  }
});

test('4. EGDeskSurfaceState: recoverDeskSnapshot rejects corrupt record.geometry, desk camera, duplicate IDs, and malformed projections; planBoardProjection/snapshotBoardProjection/boardRegionRect/nearestFreeCanvasSpot edge cases', () => {
  const baseCard = (id, extra = {}) => ({ id, type: 'memo', geometry: { x: 10, y: 20, width: 240, height: 160 }, ...extra });
  const badSnapshots = [
    // record.geometry corrupt values (real EG-Desk card schema!)
    { agenda: { id: 'a1' }, cards: [baseCard('c1', { geometry: { x: NaN, y: 0, width: 240, height: 160 } })], shapes: [] },
    { agenda: { id: 'a1' }, cards: [baseCard('c1', { geometry: { x: 0, y: Infinity, width: 240, height: 160 } })], shapes: [] },
    { agenda: { id: 'a1' }, cards: [baseCard('c1', { geometry: { x: 0, y: 0, width: -10, height: 160 } })], shapes: [] },
    { agenda: { id: 'a1' }, cards: [baseCard('c1', { geometry: { x: 0, y: 0, width: 240, height: 160, zIndex: Infinity } })], shapes: [] },
    { agenda: { id: 'a1' }, cards: [baseCard('c1', { geometry: 'corrupt' })], shapes: [] },
    { agenda: { id: 'a1' }, cards: [baseCard('c1', { geometry: [] })], shapes: [] },
    // snapshot.desk camera corrupt values (real Desk schema!)
    { agenda: { id: 'a1' }, cards: [baseCard('c1')], shapes: [], desk: { pan: { x: NaN, y: 0 }, zoom: 1 } },
    { agenda: { id: 'a1' }, cards: [baseCard('c1')], shapes: [], desk: { pan: { x: 0, y: 0 }, zoom: 0 } },
    { agenda: { id: 'a1' }, cards: [baseCard('c1')], shapes: [], desk: { pan: { x: 0, y: 0 }, zoom: Infinity } },
    // duplicate IDs within cards or across cards/shapes
    { agenda: { id: 'a1' }, cards: [baseCard('dup'), baseCard('dup')], shapes: [] },
    { agenda: { id: 'a1' }, cards: [baseCard('dup')], shapes: [{ id: 'dup', type: 'rect', geometry: { x: 0, y: 0, width: 50, height: 50 } }] },
    // malformed boardProjections (array idMap, non-finite offset, primitive member.record)
    {
      agenda: { id: 'a1' }, cards: [], shapes: [],
      boardProjections: { projections: { p1: { id: 'p1', boardId: 'b1', source: { agenda: { id: 'b1' } }, idMap: [], members: [] } } },
    },
    {
      agenda: { id: 'a1' }, cards: [], shapes: [],
      boardProjections: { projections: { p1: { id: 'p1', boardId: 'b1', source: { agenda: { id: 'b1' } }, idMap: {}, offset: { x: NaN, y: 0 }, members: [] } } },
    },
    {
      agenda: { id: 'a1' }, cards: [], shapes: [],
      boardProjections: { projections: { p1: { id: 'p1', boardId: 'b1', source: { agenda: { id: 'b1' } }, idMap: { s1: 'v1' }, members: [{ viewId: 'v1', sourceId: 's1', record: 123 }] } } },
    },
  ];
  for (const [idx, bad] of badSnapshots.entries()) {
    let called = false;
    const res = SurfaceState.recoverDeskSnapshot(bad, () => { called = true; return true; });
    assert.equal(called, false, `case ${idx}: restore must not run`);
    assert.equal(res.restored, false, `case ${idx}: restored=false`);
    assert.equal(res.protected, true, `case ${idx}: protected=true`);
  }

  // planBoardProjection absent memo anchor '__proto__' must be defined as own key on idMap.
  const plan = SurfaceState.planBoardProjection({
    agenda: { id: 'b1', memberCardIds: ['m1'] },
    cards: [{ id: 'm1', type: 'memo', runtimeState: { anchor: { kind: 'card', cardId: '__proto__' } } }],
    shapes: [],
  }, 'proj-proto');
  assert.equal(Object.hasOwn(plan.idMap, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(plan.idMap), Object.prototype);
  assert.equal(plan.idMap['__proto__'], 'proj-proto-missing-anchor-0');

  // snapshotBoardProjection must not throw when a member record is null and no live record exists.
  const snap = SurfaceState.snapshotBoardProjection({
    id: 'p1', boardId: 'b1', title: 'B',
    source: { agenda: { id: 'b1' } },
    idMap: { s1: 'v1' },
    members: [{ sourceId: 's1', viewId: 'v1', kind: 'card', record: null }],
    bindings: [],
  }, {});
  assert.equal(snap.cards.length, 1);
  assert.equal(snap.cards[0].id, 's1');
  assert.equal(snap.cards[0].type, 'missing');

  // boardRegionRect must ignore negative-size member rects (never produce negative region width/height).
  const reg = SurfaceState.boardRegionRect([{ x: 100, y: 100, width: -500, height: -200 }]);
  assert.ok(reg.width > 0 && reg.height > 0, `positive region dimensions: ${JSON.stringify(reg)}`);

  // nearestFreeCanvasSpot must reject negative gap.
  const negSpot = SurfaceState.nearestFreeCanvasSpot({
    width: 200, height: 150, target: { x: 0, y: 0 }, occupied: [{ x: 0, y: 0, width: 200, height: 150 }], gap: -500,
  });
  assert.equal(negSpot, null);
});

test('5. EGDeskRecoveryState: stale in-flight/queued autosave cannot retry-overwrite a restored Desk generation', async () => {
  const put1Gate = defer();
  let putCalls = 0;
  let serverGen = 5;
  let serverState = { agenda: { id: 'a' }, cards: [{ id: 'c-old', type: 'memo' }], shapes: [] };
  const restoredState = { agenda: { id: 'a' }, cards: [{ id: 'c-restored', type: 'memo' }], shapes: [] };

  const request = async (method, reqPath, body) => {
    if (method === 'GET' && reqPath === '/v1/desk/current') {
      return { status: 200, body: { generation: serverGen, state: serverState, lastImport: { importId: 'i1' } } };
    }
    if (method === 'GET' && reqPath === '/v1/boards') return { status: 200, body: { boards: [] } };
    if (method === 'PUT' && reqPath === '/v1/desk/current') {
      putCalls += 1;
      if (putCalls === 1) await put1Gate.promise;
      if (body.parentGeneration !== serverGen) {
        return { status: 409, body: { code: 'DESK_GENERATION_CONFLICT', generation: serverGen } };
      }
      serverGen += 1;
      serverState = body.state;
      return { status: 200, body: { generation: serverGen, unchanged: false } };
    }
    if (method === 'POST' && reqPath === '/v1/desk/restore') {
      serverGen += 1;
      serverState = restoredState;
      return { status: 200, body: { generation: serverGen, unchanged: false } };
    }
    throw new Error(`unexpected ${method} ${reqPath}`);
  };

  const sync = RecoveryState.createDeskStoreSync({ request });
  await sync.observeBridge({ deskStorageReady: true });

  // Start slow autosave #1 and queue stale autosave #2 behind it.
  const stale1 = sync.saveDesk({ agenda: { id: 'a' }, cards: [{ id: 'c-stale-1', type: 'memo' }], shapes: [] });
  const stale2 = sync.saveDesk({ agenda: { id: 'a' }, cards: [{ id: 'c-stale-2', type: 'memo' }], shapes: [] });

  // Restore generation 2 while stale1 is still in flight -> server becomes gen 6 with restoredState.
  const restored = await sync.restoreGeneration(2);
  assert.equal(restored.restored, true);
  assert.equal(restored.generation, 6);

  // Release stale1 -> gets 409; MUST NOT auto-retry with parentGeneration 6 and overwrite restoredState!
  put1Gate.resolve();
  await Promise.all([stale1, stale2]);

  assert.equal(serverGen, 6, 'restored generation must remain head (no stale overwrite)');
  assert.deepEqual(serverState, restoredState, 'server state must still be the restored Desk');
  assert.equal(putCalls, 1, 'no 409 retry and no stale queued PUT may fire after restore');
});

test('6. EGDeskRecoveryState: queued explicit save is never downgraded to autosave by a later autosave', async () => {
  const put1Gate = defer();
  const puts = [];
  let gen = 1;
  const request = async (method, reqPath, body) => {
    if (method === 'GET' && reqPath === '/v1/desk/current') return { status: 200, body: { generation: gen, state: null, lastImport: { importId: 'i1' } } };
    if (method === 'GET' && reqPath === '/v1/boards') return { status: 200, body: { boards: [] } };
    if (method === 'PUT' && reqPath === '/v1/desk/current') {
      puts.push({ reason: body.reason, cards: body.state.cards.length });
      if (puts.length === 1) await put1Gate.promise;
      gen += 1;
      return { status: 200, body: { generation: gen, unchanged: false } };
    }
    throw new Error(`unexpected ${method} ${reqPath}`);
  };
  const sync = RecoveryState.createDeskStoreSync({ request });
  await sync.observeBridge({ deskStorageReady: true });

  const deskA = { agenda: { id: 'a' }, cards: [{ id: 'c1', type: 'memo' }], shapes: [] };
  const p1 = sync.saveDesk(deskA, { reason: 'autosave' });
  // Queue explicit save while p1 is in flight, then an autosave with the SAME layout arrives!
  const pExplicit = sync.saveDesk(deskA, { reason: 'explicit' });
  const pAuto = sync.saveDesk(deskA, { reason: 'autosave' });
  put1Gate.resolve();
  const [, rExplicit, rAuto] = await Promise.all([p1, pExplicit, pAuto]);

  assert.equal(puts.length, 2, 'explicit save must not be skipped as same-layout autosave');
  assert.equal(puts[1].reason, 'explicit', 'coalesced queued write must preserve reason=explicit');
  assert.equal(rExplicit.stored, 'both');
  assert.equal(rAuto.stored, 'both');
});

test('7. EGDeskRecoveryState: prototype keys, preserve() colliding makeId, missingDeskRecoveryViews null/dups, deskImportBody NaN order', () => {
  // Prototype keys in preview and generation rows
  const preview = RecoveryState.deskStatePreview({ cards: [{ type: 'constructor' }, { type: 'toString' }, { type: 'browser' }] });
  assert.equal(preview.kinds, '브라우저 1');
  const rows = RecoveryState.deskGenerationRows({
    head: 1,
    generations: [{ generation: 1, reason: 'toString', createdAt: 0, cardCount: 1, shapeCount: 0 }],
  });
  assert.equal(rows[0].reason, '저장');

  // hydrateCompactedDeskSnapshot must not resolve inherited prototype key on projections
  const hydrated = RecoveryState.hydrateCompactedDeskSnapshot(JSON.parse(
    '{"_deskCompact":{"v":1,"projections":{"__proto__":{"members":{}}}},"boardProjections":{"projections":{}},"cards":[],"shapes":[]}',
  ));
  assert.equal(hydrated.unreadable, true);

  // createDeskRecoveryStore.preserve must not infinite-loop on deterministic colliding makeId
  const mem = new Map();
  let makeIdCalls = 0;
  const store = RecoveryState.createDeskRecoveryStore({
    read: k => mem.get(k) ?? null,
    write: (k, v) => mem.set(k, v),
    listKeys: p => [...mem.keys()].filter(k => k.startsWith(p)),
    now: () => 1000,
    makeId: () => {
      makeIdCalls += 1;
      if (makeIdCalls > 100) throw new Error('INFINITE_COLLISION_LOOP');
      return 'same-id';
    },
  });
  const first = store.preserve('{"a":1}', 'r1');
  const second = store.preserve('{"a":2}', 'r2');
  assert.notEqual(first.key, second.key);
  assert.equal(second.raw, '{"a":2}');

  // missingDeskRecoveryViews tolerates null snapshot/records and deduplicates repeated IDs
  assert.deepEqual(RecoveryState.missingDeskRecoveryViews(null, []), { cards: [], shapes: [] });
  const missing = RecoveryState.missingDeskRecoveryViews({
    cards: [null, { id: 'c1', type: 'memo' }, { id: 'c1', type: 'memo' }, { id: 'c2', type: 'memo' }],
    shapes: [undefined, { id: 's1', type: 'rect' }, { id: 's1', type: 'rect' }],
  }, ['c2']);
  assert.deepEqual(missing.cards.map(c => c.id), ['c1']);
  assert.deepEqual(missing.shapes.map(s => s.id), ['s1']);
});

test('8. helper/egdesk-desk-store: mergeBoardBodies & mergeBoard handle prototype keys (toString/constructor/__proto__) without injecting Functions or crashing', t => {
  // Inherited Object.prototype key deleted on one side must be treated as deletion, never Object.prototype.toString!
  const deletedProto = mergeBoardBodies({
    base: { cards: [], toString: 'base', agenda: { title: 'T', constructor: 'old' } },
    mine: { cards: [], agenda: { title: 'T' } },
    theirs: { cards: [], toString: 'theirs', agenda: { title: 'T', constructor: 'old' } },
    prefer: 'mine',
  });
  assert.equal(deletedProto.body.toString, 'theirs', 'deletion must not beat edit via inherited Function');
  assert.equal(deletedProto.conflicts[0].reason, 'mine-deleted');
  assert.equal(deletedProto.conflicts[0].mine, null);
  assert.equal(Object.hasOwn(deletedProto.body.agenda, 'constructor'), false, 'deleted agenda.constructor must stay absent, not Object Function');

  // Own JSON "__proto__" key must stay an own data property without mutating prototype
  const protoMine = JSON.parse('{"cards":[],"__proto__":{"tag":"mine"}}');
  const protoTheirs = JSON.parse('{"cards":[]}');
  const mergedProto = mergeBoardBodies({ base: { cards: [] }, mine: protoMine, theirs: protoTheirs });
  assert.equal(Object.getPrototypeOf(mergedProto.body), Object.prototype);
  assert.equal(Object.hasOwn(mergedProto.body, '__proto__'), true);
  assert.deepEqual(mergedProto.body['__proto__'], { tag: 'mine' });

  // End-to-end against real SQLite DeskStore.mergeBoard()
  const dir = makeTempDir(t, 'urp-desk-store-');
  const store = openDeskStore({ dataDir: dir, ownerScope: 'urp-test' });
  t.after(() => store.close());
  store.saveBoard('b-proto', { body: { cards: [], toString: 'v1', agenda: { title: 'T', constructor: 'c1' } }, expectedRevision: null });
  store.saveBoard('b-proto', { body: { cards: [], toString: 'v2', agenda: { title: 'T', constructor: 'c1' } }, expectedRevision: 1 });
  const merged = store.mergeBoard('b-proto', {
    baseRevision: 1,
    body: { cards: [], agenda: { title: 'T' } },
    prefer: 'mine',
  });
  assert.equal(merged.body.toString, 'v2');
  assert.equal(Object.hasOwn(merged.body.agenda, 'constructor'), false);
});

test('9. helper/egdesk-private-json-store: save() enforces canonical store version over stale version field returned by normalize()', t => {
  const dir = makeTempDir(t, 'urp-json-store-');
  const open = () => openPrivateJsonStore({
    dataDir: dir,
    file: 'settings.json',
    version: 1,
    maxBytes: 4096,
    empty: () => ({ items: [] }),
    // Caller normalize that spreads input and retains an unexpected version field
    normalize: input => ({ ...input, items: Array.isArray(input?.items) ? input.items : [] }),
    log: () => {},
  });
  const s1 = open();
  assert.equal(s1.save({ version: 999, items: ['keep-me'] }), true);
  const s2 = open();
  assert.equal(s2.status, 'saved', 'reopen must not become unsupported/corrupt due to clobbered version');
  assert.deepEqual(s2.data.items, ['keep-me']);
});

test('10. EGDeskPortableState: prototype keys in omitted/error lookup + close() during beforeImport fences POST /v1/portable/import', async () => {
  // Prototype keys
  assert.deepEqual(
    PortableState.portableOmittedNotes({ attachments: [{ reason: 'toString' }, { reason: 'constructor' }] }),
    ['첨부 2개는 빼고 저장했습니다.'],
  );
  const errText = PortableState.portableErrorText({ code: 'toString', status: 500 });
  assert.equal(typeof errText, 'string');
  assert.doesNotMatch(errText, /native code/);

  // Close dialog while beforeImport() is pending -> MUST NOT send POST /v1/portable/import!
  const beforeGate = defer();
  const requests = [];
  let afterCalls = 0;
  const flow = PortableState.createPortableFlow({
    request: async (method, reqPath, body) => {
      requests.push({ method, reqPath, body });
      if (reqPath === '/v1/portable/inspect') {
        return { status: 200, body: { scope: 'desk', desk: true, boards: 1, cards: 2, chats: 0, exportedAt: 1000 } };
      }
      return { status: 201, body: { desk: true, boards: [], chats: [], contents: { scope: 'desk', boards: 1, cards: 2, chats: 0 } } };
    },
    beforeImport: () => beforeGate.promise,
    afterImport: () => { afterCalls += 1; },
  });
  await flow.openImport({ exportsList: false });
  await flow.chooseExport({ fileRef: { exportFile: 'test.egdesk' } });
  assert.equal(flow.snapshot().step, 'preview');

  const confirming = flow.confirmImport();
  flow.close();
  beforeGate.resolve({ ok: true });
  await confirming;

  assert.equal(requests.filter(r => r.reqPath === '/v1/portable/import').length, 0, 'closed flow must never fire import POST');
  assert.equal(afterCalls, 1, 'afterImport cleanup must still run');
});

test('11. EGDeskBoardLifecycle: 80-char Korean title uniqueness/restore, NFD/NFC dedup, surrogate-safe truncation, invalid now, Infinity count, __proto__ & circular snapshot', () => {
  const long80 = '가'.repeat(80);
  // Suggested Save-As name for 80-char title must fit within 80 chars and pass boardSaveAsName!
  const suggested = BoardLifecycle.uniqueBoardTitle(`${long80} 사본`, [long80]);
  assert.ok(Array.from(suggested).length <= 80, `suggested length ${Array.from(suggested).length} <= 80`);
  assert.notEqual(suggested, long80);
  assert.equal(BoardLifecycle.boardSaveAsName(suggested, [long80]).ok, true, 'suggested name must be accepted by boardSaveAsName');

  // NFD vs NFC Korean duplicate detection
  const nfd = '한글 보드'.normalize('NFD');
  const nfc = '한글 보드'.normalize('NFC');
  assert.equal(BoardLifecycle.boardSaveAsName(nfd, [nfc]).ok, false, 'NFD duplicate of NFC live board must be rejected');

  // restoreBoard with colliding 80-char title must produce <= 80 code point distinct title
  const store = {
    version: 2,
    activeAgendaId: null,
    agendas: { live: { agenda: { id: 'live', title: long80 }, cards: [] }, old: { agenda: { id: 'old', title: long80 }, cards: [] } },
    meta: { live: { id: 'live', title: long80 }, old: { id: 'old', title: long80, deletedAt: 100 } },
  };
  const restored = BoardLifecycle.restoreBoard(store, 'old', 200);
  assert.equal(restored.ok, true);
  assert.ok(Array.from(restored.title).length <= 80, `restored title length ${Array.from(restored.title).length} <= 80`);
  assert.notEqual(restored.title, long80);
  assert.equal(BoardLifecycle.liveBoardTitles(restored.store).filter(t => t === long80).length, 1, 'live titles remain distinct after cleanTitle');

  // Surrogate pair (emoji) truncation must never emit unpaired surrogate
  const emojiLong = 'a' + '😀'.repeat(85);
  const renamed = BoardLifecycle.boardRenameResult('old', emojiLong);
  assert.equal(renamed.ok, true);
  assert.equal(Array.from(renamed.title).length, 80);
  assert.equal(renamed.title.isWellFormed(), true, 'no lone surrogate');

  // trashBoard / archiveBoard with invalid/non-positive now must still mark board trashed/archived
  const liveStore = { version: 2, activeAgendaId: null, agendas: { b1: { agenda: { id: 'b1', title: 'B1' }, cards: [] } }, meta: { b1: { id: 'b1', title: 'B1' } } };
  const trashed = BoardLifecycle.trashBoard(liveStore, 'b1', 0);
  assert.equal(trashed.ok, true);
  assert.equal(BoardLifecycle.isBoardTrashed(trashed.store.meta.b1), true);
  const archived = BoardLifecycle.archiveBoard(liveStore, 'b1', NaN);
  assert.equal(archived.ok, true);
  assert.equal(BoardLifecycle.isBoardArchived(archived.store.meta.b1), true);

  // wholeCount(Infinity) must not leak "Infinity" into copy
  const delPrompt = BoardLifecycle.boardDeletePrompt({ title: 'B1', count: Infinity });
  assert.doesNotMatch(delPrompt.lines.join(' '), /Infinity/);

  // __proto__ newId and circular snapshot in saveBoardAs
  const protoRes = BoardLifecycle.saveBoardAs(liveStore, { snapshot: { cards: [] }, newId: '__proto__', title: 'P' });
  assert.equal(protoRes.ok, false);
  const circular = { cards: [] };
  circular.self = circular;
  const circRes = BoardLifecycle.saveBoardAs(liveStore, { snapshot: circular, newId: 'b2', title: 'C' });
  assert.equal(circRes.ok, false);
});

test('12. eg-desk-surface.uc.js: syncExistingBoardProjectionInPlace updates idMap/bindings & clearCanvasEntitiesForRestore clears canvasLayoutHistory', async () => {
  // 13a: compile real syncExistingBoardProjectionInPlace + canRestoreDeskSnapshotIdentity
  const syncFnSrc = extractFunction(surfaceSource, 'syncExistingBoardProjectionInPlace');
  const canRestoreFnSrc = extractFunction(surfaceSource, 'canRestoreDeskSnapshotIdentity');

  const card1 = { id: 'egd-card-1', dataset: {} };
  const doc = {
    getElementById: id => (id === 'egd-card-1' ? card1 : null),
    querySelectorAll: () => [],
  };
  const state = {
    boards: {
      projections: {
        'egd-board-1': {
          id: 'egd-board-1',
          boardId: 'agenda-empty',
          title: '빈 보드',
          source: { agenda: { id: 'agenda-empty', title: '빈 보드', memberCardIds: [], contextBindings: [] }, cards: [], shapes: [] },
          idMap: {},
          bindings: [],
          members: [],
          offset: { x: 40, y: 80 },
          dirty: false,
        },
      },
    },
    codex: { chatCardEntityId: null },
  };
  const compiled = compileFunction(
    `${syncFnSrc}\n${canRestoreFnSrc}\nreturn { syncExistingBoardProjectionInPlace, canRestoreDeskSnapshotIdentity };`,
    ['state', 'document', 'BoardMembership', 'unbindViewFromBoard', 'applyBoardMembershipPatches',
      'markBoardMembershipDirty', 'dismissBoardMembershipSuggestion', 'bindViewToBoard', 'refreshBoardRegion'],
  )(
    state, doc, BoardMembership,
    () => {}, () => {}, () => {}, () => {},
    (v, p, m) => { v.dataset.projectionId = p.id; v.dataset.boardId = p.boardId; v.dataset.memberId = m.sourceId; },
    () => {},
  );

  const populatedSnapshot = {
    agenda: {
      id: 'agenda-empty',
      title: '채워진 보드',
      memberCardIds: ['egd-card-1'],
      contextBindings: [{ cardId: 'egd-card-1', resourceId: 'res-1' }],
    },
    cards: [{ id: 'egd-card-1', type: 'memo', geometry: { x: 100, y: 120, width: 240, height: 160 } }],
    shapes: [],
  };
  const updated = compiled.syncExistingBoardProjectionInPlace(populatedSnapshot);
  assert.ok(updated);
  assert.equal(updated.idMap['egd-card-1'], 'egd-card-1', 'idMap must be updated to match new in-place members');
  assert.deepEqual(updated.bindings, [{ cardId: 'egd-card-1', resourceId: 'res-1' }], 'bindings must be updated');

  // Verify canRestoreDeskSnapshotIdentity(merge: true) succeeds with the saved projection!
  const deskSnapshot = {
    agenda: { id: 'desk-1' },
    cards: [{ id: 'egd-card-1', type: 'memo' }],
    shapes: [],
    boardProjections: { projections: { 'egd-board-1': structuredClone(updated) } },
  };
  assert.equal(compiled.canRestoreDeskSnapshotIdentity(deskSnapshot, { merge: true }), true,
    'synced projection must pass canRestoreDeskSnapshotIdentity');

  // 13b: compile real clearCanvasEntitiesForRestore and prove canvasLayoutHistory is cleared
  const clearFnSrc = extractFunction(surfaceSource, 'clearCanvasEntitiesForRestore');
  const hist = CanvasLayout.createLayoutHistory();
  hist.record({ label: 'group', items: [], groups: { before: [], after: [{ id: 'g1', viewIds: ['c1', 'c2'] }] } });
  assert.equal(hist.canUndo(), true);
  const clearState = {
    cardFullscreen: null,
    sourceRefs: { cardsByKey: Object.create(null) },
    activeEntityId: 'c1',
    codex: { chatCardEntityId: 'chat-1', chatDockMode: 'card' },
    canvasLayoutHistory: hist,
  };
  const clearDoc = { querySelectorAll: () => [] };
  const clearFn = compileFunction(
    `${clearFnSrc}\nreturn clearCanvasEntitiesForRestore;`,
    ['document', 'state', 'boardNotice', 'ErrorText', 'exitFocusSplit', 'isCardFullscreen', 'exitCardFullscreen', 'unregisterSourceRefCard'],
  )(clearDoc, clearState, () => {}, { extractErrorText: () => '' }, () => {}, () => false, () => {}, () => {});

  const ok = await clearFn();
  assert.equal(ok, true);
  assert.equal(hist.canUndo(), false, 'clearCanvasEntitiesForRestore must clear stale layout undo history');
  assert.deepEqual(hist.size(), { undo: 0, redo: 0 });
});
