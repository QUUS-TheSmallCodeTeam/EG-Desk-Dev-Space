import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import * as BoardDraw from '../overlay/resources/EGDeskBoardDraw.sys.mjs';

const surfaceSrc = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function extractFn(name) {
  const prefixes = [`async function ${name}(`, `function ${name}(`];
  let start = -1;
  for (const prefix of prefixes) {
    start = surfaceSrc.indexOf(prefix);
    if (start >= 0) break;
  }
  assert.ok(start >= 0, `Could not find ${name} in eg-desk-surface.uc.js`);
  const end = surfaceSrc.indexOf('\n  }\n', start);
  assert.ok(end > start, `Could not find closing brace for ${name}`);
  return surfaceSrc.slice(start, end + 4);
}

function compileSurfaceFns(names, returnExpr, env) {
  const src = `${names.map(extractFn).join('\n')}\nreturn (${returnExpr});`;
  const keys = Object.keys(env);
  return new Function(...keys, src)(...keys.map(k => env[k]));
}

function createFakeDoc() {
  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      dataset: {},
      style: {},
      children: [],
      isConnected: true,
      textContent: '',
      parentNode: null,
      classList: {
        add() {},
        remove() {},
        contains() { return false; },
        toggle() { return false; },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      remove() {
        node.isConnected = false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
    };
    return node;
  };
  return {
    createElement: makeNode,
    createElementNS: (_ns, tag) => makeNode(tag),
    getElementById: () => null,
    body: makeNode('body'),
  };
}

function createStubRenderer() {
  return {
    createVisualBriefView(_doc, initialBrief) {
      let current = initialBrief;
      const root = createFakeDoc().createElement('div');
      return {
        element: root,
        updateBrief(next) { current = next; return { ok: true, brief: next }; },
        getBrief() { return current; },
        setHostMode() {},
        setSpatialExpanded() {},
        setPresenterMode() {},
        destroy() {},
      };
    },
    resolveBriefTargetCard() { return null; },
  };
}

function makeApprovalBrief(id, { title = '승인 요청', status = 'pending', createdAt = 1000, updatedAt = 1000, decidedAt = null } = {}) {
  return {
    id,
    version: '1.0',
    title,
    displayMode: 'side-dock',
    createdAt,
    updatedAt,
    blocks: [
      {
        id: 'receipt-1',
        type: 'approval-receipt',
        requestId: `req-${id}`,
        actionType: 'send-email',
        title: '외부 발송 승인',
        summary: '정산표 발송',
        status,
        ...(decidedAt != null ? { decidedAt } : {}),
        previewLines: ['수신자: 정산팀'],
      },
    ],
  };
}

test('Bug 5a (P0): handleVisualBriefBridgeEvent forwards brief.approval.updated to host', () => {
  const forwarded = [];
  let sideDockSynced = 0;
  const handle = compileSurfaceFns(
    ['handleVisualBriefBridgeEvent'],
    'handleVisualBriefBridgeEvent',
    {
      visualBriefLastCaps: { visualBrief: true },
      deskVisualBriefHost: () => ({
        handleBridgeEvent(ev) {
          forwarded.push(ev);
          return true;
        },
      }),
      syncSideDockTriggers() { sideDockSynced += 1; },
    }
  );
  const event = { type: 'brief.approval.updated', id: 'b-1', blockId: 'receipt-1', status: 'cancelled', seq: 4 };
  assert.equal(handle(event), true);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].type, 'brief.approval.updated');
  assert.equal(sideDockSynced, 1);
});

test('Bug 5b (P1): selectBrief single-item GET guards against ghost resurrection, focus theft, and stale receipt overwrite', async () => {
  const doc = createFakeDoc();
  const pending = [];
  const host = createVisualBriefHost({
    document: doc,
    window: { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout },
    renderer: createStubRenderer(),
    canUseSideDock: () => false,
    spawnCanvasBriefCard: () => createFakeDoc().createElement('div'),
    fetchJson: (url) => new Promise((resolve) => pending.push({ url, resolve })),
  });

  // 1) Ghost resurrection guard: dismiss arrives while selectBrief GET is in flight.
  const selectGhost = host.selectBrief('ghost-1');
  assert.equal(pending.length, 1);
  await host.dismiss('ghost-1', { remote: false });
  pending[0].resolve({ ok: true, seq: 3, brief: makeApprovalBrief('ghost-1', { status: 'pending', createdAt: 1000, updatedAt: 1000 }) });
  assert.equal(await selectGhost, false);
  assert.equal(host.getActive(), null);

  // 2) Focus theft guard: another selection wins before earlier GET finishes.
  const firstReq = host.selectBrief('slow-1');
  assert.equal(pending.length, 2);
  host.presentLocal(makeApprovalBrief('local-2', { title: '새 브리프', createdAt: 2000, updatedAt: 2000 }));
  assert.equal(host.getActive()?.id, 'local-2');
  pending[1].resolve({ ok: true, seq: 5, brief: makeApprovalBrief('slow-1', { title: '느린 브리프', createdAt: 1500, updatedAt: 1500 }) });
  assert.equal(await firstReq, false);
  assert.equal(host.getActive()?.id, 'local-2');

  // 3) Stale overwrite guard: live SSE brief arrives newer than in-flight GET -> prefer live cache.
  const staleReq = host.selectBrief('race-3');
  assert.equal(pending.length, 3);
  const newerBrief = makeApprovalBrief('race-3', { title: '최신 취소 상태', status: 'cancelled', createdAt: 3000, updatedAt: 3500, decidedAt: 3500 });
  host.handleBridgeEvent({ type: 'brief.presented', id: 'race-3', seq: 10, brief: newerBrief });
  pending[2].resolve({ ok: true, seq: 8, brief: makeApprovalBrief('race-3', { title: '구버전 대기', status: 'pending', createdAt: 3000, updatedAt: 3000 }) });
  assert.equal(await staleReq, true);
  assert.equal(host.getActive()?.blocks?.[0]?.status, 'cancelled');
  host.dispose();
});

test('Bug 5c (P2): brief.presented recreated after history click is foregrounded even with older dismissed syncFromBridge GET in flight', async () => {
  const doc = createFakeDoc();
  const pending = [];
  const host = createVisualBriefHost({
    document: doc,
    window: { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout },
    renderer: createStubRenderer(),
    canUseSideDock: () => false,
    spawnCanvasBriefCard: () => createFakeDoc().createElement('div'),
    fetchJson: (url) => new Promise((resolve) => pending.push({ url, resolve })),
  });

  const now = Date.now();
  const briefA = makeApprovalBrief('brief-a', { title: 'A v1', createdAt: now - 5000, updatedAt: now - 5000 });
  const briefB = makeApprovalBrief('brief-b', { title: 'B', createdAt: now - 4000, updatedAt: now - 4000 });
  host.handleBridgeEvent({ type: 'brief.presented', id: 'brief-a', seq: 1, brief: briefA });
  host.handleBridgeEvent({ type: 'brief.presented', id: 'brief-b', seq: 2, brief: briefB });

  // Start syncFromBridge GET while brief-a is in cache, then dismiss brief-a (marking request.get('brief-a') = null).
  const inFlightSync = host.syncFromBridge();
  await host.dismiss('brief-a', { remote: false });

  // User clicks brief-b in history menu.
  assert.equal(await host.selectBrief('brief-b'), true);
  assert.equal(host.getActive()?.id, 'brief-b');

  // Case 1: Old pre-choice catching-up presentation stays background.
  const oldCatchup = makeApprovalBrief('brief-a', { title: 'A old catchup', createdAt: now - 4500, updatedAt: now - 4500 });
  host.handleBridgeEvent({ type: 'brief.presented', id: 'brief-a', seq: 3, brief: oldCatchup });
  assert.equal(host.getActive()?.id, 'brief-b');

  // Case 2: Brand-new brief-a recreated strictly AFTER the history menu click takes foreground cleanly.
  const recreated = makeApprovalBrief('brief-a', { title: 'A v2 recreated', createdAt: Date.now() + 500, updatedAt: Date.now() + 500 });
  host.handleBridgeEvent({ type: 'brief.presented', id: 'brief-a', seq: 4, brief: recreated });
  assert.equal(host.getActive()?.id, 'brief-a');
  assert.equal(host.getActive()?.title, 'A v2 recreated');

  pending[0].resolve({ ok: true, seq: 2, brief: briefB, history: [] });
  await inFlightSync;
  host.dispose();
});

test('Bug 4b-1 (P1): superseded side/main board saves and renames never trigger stale HTTP 409 conflict dialogs', async () => {
  const snapshot = (id, title) => ({ agenda: { id, title }, savedAt: 10, cards: [] });
  const pending = new Map();
  const requests = [];
  const conflicts = [];
  let store = {
    activeAgendaId: 'b1',
    agendas: { b1: snapshot('b1', '초기') },
    meta: { b1: { id: 'b1', title: '초기', createdAt: 1, updatedAt: 1 } },
  };
  const state = {
    codex: { boardDrawUi: true },
    boards: { activeProjectionId: 'p1', projections: { p1: { id: 'p1', boardId: 'b1', title: '초기', members: [] } } },
    agenda: { activeAgendaId: 'b1', activeTitle: '초기', dirty: false },
  };

  const api = compileSurfaceFns(
    ['syncBoardToStore', 'renameAgenda'],
    '{ syncBoardToStore, renameAgenda }',
    {
      state,
      boardDrawPending: pending,
      BoardDraw,
      coerceAgendaStore: () => structuredClone(store),
      normalizeAgendaTitle: (next, fb) => (typeof next === 'string' && next.trim() ? next.trim() : fb),
      writeAgendaStoreAndSync(next) { store = structuredClone(next); return true; },
      BoardAgentAsk: { trackBoardAskLifecycleSave: (_id, run) => run(), boardAskLifecycleBusy: () => false },
      deskStoreSync: () => ({ saveBoard: (id, body, opts) => new Promise((resolve) => requests.push({ id, body, opts, resolve })) }),
      syncBoardCanvasExport() {},
      showBoardConflict: (c) => conflicts.push(c),
      boardDrawStoreRejected: () => false,
      refreshBoardRegion() {},
      syncViewportAgendaRail() {},
      document: { getElementById: () => null },
    }
  );

  // Path 1: Side save (no boardDrawPending) starts first, newer save starts second; first returns 409 -> must NOT pop conflict.
  const sideSave = api.syncBoardToStore('b1', snapshot('b1', 'side-old'), 'side-old');
  const newerSave = api.syncBoardToStore('b1', snapshot('b1', 'newer'), 'newer');
  assert.equal(requests.length, 2);
  requests[1].resolve({ stored: 'both', revision: 2 });
  await newerSave;
  requests[0].resolve({ stored: 'prefs', conflict: true, headRevision: 2 });
  await sideSave;
  assert.equal(conflicts.length, 0);

  // Path 2: Main save starts, then renameAgenda updates board locally; earlier main save returns 409 -> must NOT pop conflict.
  const mainSave = api.syncBoardToStore('b1', snapshot('b1', 'before-rename'), 'before-rename');
  assert.equal(api.renameAgenda('b1', '새 보드 이름'), '새 보드 이름');
  requests[2].resolve({ stored: 'prefs', conflict: true, headRevision: 3 });
  await mainSave;
  assert.equal(conflicts.length, 0);

  // Path 3: Unsuperseded latest save returning 409 still shows conflict dialog as expected.
  const latestSave = api.syncBoardToStore('b1', snapshot('b1', 'latest'), 'latest');
  requests[3].resolve({ stored: 'prefs', conflict: true, headRevision: 4 });
  await latestSave;
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].title, 'latest');
});

test('Bug 4b-2 (P1): boardDrawStoreRejected preserves newer archive/close/trash meta and passes activeProjection', () => {
  const priorSnapshot = { agenda: { id: 'b1', title: '이전' }, savedAt: 10, cards: [] };
  const writtenSnapshot = { agenda: { id: 'b1', title: '거절될 저장' }, savedAt: 20, cards: [] };
  const store = {
    activeAgendaId: 'b1',
    agendas: { b1: writtenSnapshot },
    meta: {
      b1: {
        id: 'b1',
        title: '거절될 저장',
        createdAt: 1,
        updatedAt: 30,
        archivedAt: 25,
        closedAt: 28,
        trashedAt: 30,
        trashedFromTitle: '거절될 저장',
      },
    },
  };
  const writeCalls = [];
  const state = {
    boards: { activeProjectionId: null, projections: {} },
    agenda: { activeAgendaId: null, activeTitle: '책상', dirty: false },
  };

  const rejected = compileSurfaceFns(
    ['boardDrawStoreRejected'],
    'boardDrawStoreRejected',
    {
      state,
      BoardDraw,
      coerceAgendaStore: () => structuredClone(store),
      writeAgendaStoreAndSync(next, opts) {
        writeCalls.push({ next, opts });
        return true;
      },
      removeViewFromBoard() {},
      addViewToBoard() {},
      selectBoardProjection() {},
      refreshBoardRegion() {},
      syncViewportAgendaRail() {},
      scheduleDeskSessionSave() {},
      boardNotice() {},
      document: { getElementById: () => null },
    }
  );

  const ok = rejected(
    'b1',
    { stored: 'prefs', error: 'BOARD_PARENT_CYCLE' },
    {
      snapshot: priorSnapshot,
      meta: { id: 'b1', title: '이전', createdAt: 1, updatedAt: 10 },
      written: writtenSnapshot,
      activeAgendaId: 'b1',
      activeProjectionId: 'p1',
    }
  );

  assert.equal(ok, true);
  assert.equal(writeCalls.length, 1);
  // Preserves newer lifecycle metadata instead of clobbering with prior.meta.
  assert.equal(writeCalls[0].next.meta.b1.title, '이전');
  assert.equal(writeCalls[0].next.meta.b1.archivedAt, 25);
  assert.equal(writeCalls[0].next.meta.b1.closedAt, 28);
  assert.equal(writeCalls[0].next.meta.b1.trashedAt, 30);
  assert.equal(writeCalls[0].next.meta.b1.trashedFromTitle, '거절될 저장');
  // Passes explicit { activeProjection: undefined } so empty Desk stays '책상'.
  assert.ok(Object.prototype.hasOwnProperty.call(writeCalls[0].opts || {}, 'activeProjection'));
  assert.equal(writeCalls[0].opts.activeProjection, undefined);
});
