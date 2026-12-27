import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as Portable from '../overlay/resources/EGDeskPortableState.sys.mjs';
import * as Recovery from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import * as Surface from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEMO_ROOT = path.resolve(HERE, '..');
const SURFACE_JS = fs.readFileSync(path.join(DEMO_ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function extractFunction(name) {
  const patterns = [
    `  async function ${name}(`,
    `  function ${name}(`,
  ];
  let start = -1;
  for (const marker of patterns) {
    const idx = SURFACE_JS.indexOf(marker);
    if (idx >= 0) { start = idx; break; }
  }
  assert.ok(start >= 0, `function ${name} not found`);
  const nextBoundary = SURFACE_JS.slice(start + 1).search(/\n  (?:async )?function |\n  const deskHistory = |\n  let deskSaveTimer = /);
  const block = nextBoundary >= 0 ? SURFACE_JS.slice(start, start + 1 + nextBoundary) : SURFACE_JS.slice(start);
  let parenDepth = 0;
  let seenParams = false;
  let depth = 0;
  let started = false;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < block.length; i += 1) {
    const ch = block[i];
    const next = block[i + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; i += 1; } continue; }
    if (inSingle) { if (ch === '\\') i += 1; else if (ch === "'") inSingle = false; continue; }
    if (inDouble) { if (ch === '\\') i += 1; else if (ch === '"') inDouble = false; continue; }
    if (inTemplate) { if (ch === '\\') i += 1; else if (ch === '`') inTemplate = false; continue; }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (!started && !seenParams) {
      if (ch === '(') parenDepth += 1;
      else if (ch === ')') {
        parenDepth -= 1;
        if (parenDepth === 0) seenParams = true;
      }
      continue;
    }
    if (ch === '{') { depth += 1; started = true; }
    else if (ch === '}') {
      depth -= 1;
      if (started && depth === 0) return block.slice(0, i + 1);
    }
  }
  assert.fail(`unbalanced braces in ${name}`);
}

function makeMiniEl(tag, props = {}, ...children) {
  const attrs = {};
  const dataset = {};
  const listeners = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    id: props.id || '',
    className: props.class || '',
    hidden: false,
    disabled: false,
    dataset,
    children: [],
    isConnected: true,
    value: '',
    textContent: '',
    style: {},
    setAttribute(k, v) { attrs[k] = String(v); if (k === 'id') this.id = String(v); },
    getAttribute(k) { return attrs[k] ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    appendChild(child) { this.children.push(child); return child; },
    replaceChildren(...items) { this.children = items; },
    remove() { this.isConnected = false; },
    focus() {},
    click() {
      for (const fn of listeners.get('click') || []) fn({ target: this });
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    contains() { return false; },
    closest() { return null; },
  };
  for (const [k, v] of Object.entries(props)) {
    if (k === 'data' && v && typeof v === 'object') Object.assign(dataset, v);
    else if (k === 'onclick') node.addEventListener('click', v);
    else if (k !== 'id' && k !== 'class' && v != null) attrs[k] = String(v);
  }
  for (const child of children) {
    if (child == null) continue;
    if (typeof child === 'string') node.textContent += child;
    else node.children.push(child);
  }
  return node;
}

test('close-recovery §9: retryDeskRecovery on backup K must not clear recoveryProtected for unpreserved primary A', () => {
  const primaryRaw = '{ broken primary A';
  const backupKRaw = JSON.stringify({ agenda: { id: 'old-k', title: 'Old K' }, cards: [], shapes: [] });
  const records = new Map([['egdesk.deskRecovery.v1.k', JSON.stringify({ version: 1, raw: backupKRaw, reason: 'old', savedAt: 100 })]]);
  const store = Recovery.createDeskRecoveryStore({
    read: key => records.get(key) ?? null,
    write: (key, val) => { records.set(key, val); },
    listKeys: () => [...records.keys()],
    makeId: () => 'new-backup',
  });
  const state = {
    activeEntityId: null,
    surface: { restoring: false, recoveryProtected: true, recoveryBackupKey: null, recoveryReason: '원본 보존 실패', recoveryAcknowledged: false },
  };
  const notices = [];
  let persistCalls = 0;
  const retryDeskRecovery = new Function(
    'state', 'recoveryStore', 'rawDeskRecord', 'boardNotice', 'restoreDeskSession',
    'setActiveEntity', 'document', 'persistDeskSession', 'renderDeskRecoveryNotice',
    `${extractFunction('retryDeskRecovery')}\nreturn retryDeskRecovery;`,
  )(
    state, () => store, () => primaryRaw, msg => notices.push(msg), () => true,
    () => {}, { getElementById: () => null }, () => { persistCalls += 1; }, () => {},
  );

  retryDeskRecovery('egdesk.deskRecovery.v1.k');

  assert.equal(state.surface.recoveryProtected, true, 'primary A is still unpreserved so protection must remain enabled');
  assert.equal(persistCalls, 0, 'must not call persistDeskSession while primary A remains protected');
  assert.equal(store.list().some(r => r.raw === primaryRaw), false, 'test premise: primary A is not in recovery store');
});

test('close-recovery §9: retryDeskRecovery clears recoveryProtected when primary A itself is preserved', () => {
  const primaryRaw = '{ broken primary A';
  const records = new Map();
  const store = Recovery.createDeskRecoveryStore({
    read: key => records.get(key) ?? null,
    write: (key, val) => { records.set(key, val); },
    listKeys: () => [...records.keys()],
    makeId: () => 'saved-a',
  });
  const state = {
    activeEntityId: null,
    surface: { restoring: false, recoveryProtected: true, recoveryBackupKey: null, recoveryReason: '원본 보존 실패', recoveryAcknowledged: false },
  };
  let persistCalls = 0;
  const retryDeskRecovery = new Function(
    'state', 'recoveryStore', 'rawDeskRecord', 'boardNotice', 'restoreDeskSession',
    'setActiveEntity', 'document', 'persistDeskSession', 'renderDeskRecoveryNotice',
    `${extractFunction('retryDeskRecovery')}\nreturn retryDeskRecovery;`,
  )(
    state, () => store, () => primaryRaw, () => {}, () => false,
    () => {}, { getElementById: () => null }, () => { persistCalls += 1; }, () => {},
  );

  retryDeskRecovery(null);

  assert.equal(state.surface.recoveryProtected, false, 'protection clears after primary A itself is archived');
  assert.equal(store.list().some(r => r.raw === primaryRaw), true, 'primary A was archived');
  assert.equal(persistCalls, 1, 'persist runs after primary A protection clears');
});

test('portable-state §9: holdDeskForImport refuses desk replacement when recoveryProtected or restoring is true', async () => {
  const makeHarness = (surface) => {
    let saveCalls = 0;
    const sync = {
      status: () => ({ ready: true }),
      saveDesk: async () => { saveCalls += 1; return { stored: 'both' }; },
    };
    const api = new Function(
      'deskStoreSync', 'SurfaceState', 'state', 'serializeDeskSnapshot',
      `let portableImportHold = false;\n${extractFunction('holdDeskForImport')}\nreturn { holdDeskForImport, held: () => portableImportHold };`,
    )(() => sync, Surface, { surface }, () => ({ agenda: { id: 'desk' }, cards: [] }));
    return { api, saveCalls: () => saveCalls };
  };

  const protectedCase = makeHarness({ restoring: false, recoveryProtected: true });
  assert.deepEqual(await protectedCase.api.holdDeskForImport({ replacesDesk: true }), { ok: false });
  assert.equal(protectedCase.api.held(), false);
  assert.equal(protectedCase.saveCalls(), 0);
  assert.deepEqual(await protectedCase.api.holdDeskForImport({ replacesDesk: false }), { ok: true }, 'board-only import is not blocked');

  const restoringCase = makeHarness({ restoring: true, recoveryProtected: false });
  assert.deepEqual(await restoringCase.api.holdDeskForImport({ replacesDesk: true }), { ok: false });
  assert.equal(restoringCase.api.held(), false);
  assert.equal(restoringCase.saveCalls(), 0);

  let racedSurface;
  const racedSync = {
    status: () => ({ ready: true }),
    saveDesk: async () => { racedSurface.recoveryProtected = true; return { stored: 'both' }; },
  };
  racedSurface = { restoring: false, recoveryProtected: false };
  const raced = new Function(
    'deskStoreSync', 'SurfaceState', 'state', 'serializeDeskSnapshot',
    `let portableImportHold = false;\n${extractFunction('holdDeskForImport')}\nreturn { holdDeskForImport, held: () => portableImportHold };`,
  )(() => racedSync, Surface, { surface: racedSurface }, () => ({ agenda: { id: 'desk' }, cards: [] }));
  assert.deepEqual(await raced.holdDeskForImport({ replacesDesk: true }), { ok: false });
  assert.equal(raced.held(), false);
});

test('portable-state §8: releaseDeskAfterImport skips persistDeskSession when desk import committed but redraw failed', async () => {
  const summary = { encrypted: false, locked: false, bytes: 10, scope: 'desk', exportedAt: 1, desk: true, boards: 0, cards: 1, chats: 0, profiles: 0 };
  const request = async (_method, reqPath) => {
    if (reqPath === '/v1/portable/inspect') return { status: 200, body: summary };
    if (reqPath === '/v1/portable/import') return { status: 201, body: { mode: 'asNew', verified: true, contents: summary, desk: { generation: 5 }, boards: [], chats: [], profiles: [] } };
    return { status: 404, body: null };
  };
  const surface = { restoring: true, recoveryProtected: false };
  let persistCalls = 0;
  let afterArg = 'UNSET';
  const release = new Function(
    'state', 'persistDeskSession',
    `let portableImportHold = true;\n${extractFunction('releaseDeskAfterImport')}\nreturn { releaseDeskAfterImport, held: () => portableImportHold };`,
  )({ surface }, () => { persistCalls += 1; });

  const flow = Portable.createPortableFlow({
    request,
    beforeImport: async () => ({ ok: true }),
    applyImported: async () => ({ redrawn: false }),
    afterImport: (outcome) => { afterArg = outcome; release.releaseDeskAfterImport(outcome); },
  });
  await flow.openImport({ exportsList: false });
  await flow.chooseExport({ fileRef: { exportFile: 'desk.egdesk' } });
  const done = await flow.confirmImport();

  assert.equal(done.step, 'done');
  assert.deepEqual(afterArg, { deskImported: true, redrawn: false });
  assert.equal(release.held(), false, 'import hold is released so the app is not permanently locked');
  assert.equal(surface.restoring, false, 'restoring flag is cleared');
  assert.equal(persistCalls, 0, 'must not immediately persist stale/partial screen over newly imported desk B');
});

test('close-recovery §10.2: restoreGeneration detects intervening write between POST restore and GET current', async () => {
  const deskB = { version: 1, agenda: { id: 'desk', title: 'B' }, cards: [{ id: 'c-b', type: 'memo' }], shapes: [] };
  const deskC = { version: 1, agenda: { id: 'desk', title: 'C' }, cards: [{ id: 'c-c', type: 'memo' }], shapes: [] };
  let currentCalls = 0;
  const request = async (method, reqPath) => {
    if (method === 'GET' && reqPath === '/v1/boards') {
      return { status: 200, body: { boards: [] } };
    }
    if (method === 'GET' && reqPath === '/v1/desk/current') {
      currentCalls += 1;
      return currentCalls === 1
        ? { status: 200, body: { generation: 6, state: deskB } }
        : { status: 200, body: { generation: 8, state: deskC } };
    }
    if (method === 'POST' && reqPath === '/v1/desk/restore') {
      return { status: 201, body: { generation: 7, unchanged: false } };
    }
    return { status: 404, body: null };
  };
  const sync = Recovery.createDeskStoreSync({ request, readRawDesk: () => null, readAgendaStore: () => null });
  await sync.observeBridge({ deskStorageReady: true });
  assert.equal(sync.status().ready, true, 'test premise: store connected');
  const result = await sync.restoreGeneration(2);

  assert.equal(result.restored, undefined, 'must not report restored:true when GET returned a different generation C than POST published G');
  assert.equal(result.conflict, true, 'must report conflict when another write intervened');
  assert.equal(result.generation, 8);
  assert.equal(sync.status().generation, 8);
});

test('close-recovery §10.2: restoreGeneration still fails closed with UNSUPPORTED_COMPACT_VERSION before conflict check', async () => {
  const badV2 = { version: 1, _deskCompact: { v: 2 }, agenda: { id: 'desk', title: 'X' }, cards: [], shapes: [] };
  const request = async (method, reqPath) => {
    if (method === 'GET' && reqPath === '/v1/boards') return { status: 200, body: { boards: [] } };
    if (method === 'GET' && reqPath === '/v1/desk/current') return { status: 200, body: { generation: 5, lastImport: { at: 1 }, state: badV2 } };
    if (method === 'POST' && reqPath === '/v1/desk/restore') return { status: 201, body: { generation: 6, unchanged: false } };
    return { status: 404, body: null };
  };
  const sync = Recovery.createDeskStoreSync({ request, readRawDesk: () => null, readAgendaStore: () => null });
  await sync.observeBridge({ deskStorageReady: true });
  assert.deepEqual(await sync.restoreGeneration(5), { error: 'UNSUPPORTED_COMPACT_VERSION' });
});

test('close-recovery §10.3: openDeskHistoryPanel preserves busy flag across close/reopen', async () => {
  const deskHistory = { rows: [], generations: [], page: null, selected: null, record: null, confirming: false, busy: true, loading: false, message: null, failed: false };
  const doc = {
    activeElement: null,
    documentElement: makeMiniEl('html'),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const openDeskHistoryPanel = new Function(
    'closeDeskHistoryPanel', 'dismissTransientDeskPopovers', 'document', 'el', 'deskHistory',
    'renderDeskHistoryPanel', 'requestDeskHistoryPage', 'drawerReuseOn', 'closeUnifiedDebugDrawer', 'closeJointPanelIfOpen',
    `${extractFunction('openDeskHistoryPanel')}\nreturn openDeskHistoryPanel;`,
  )(
    () => {}, () => {}, doc, makeMiniEl, deskHistory,
    () => {}, async () => {}, () => false, () => {}, () => {},
  );
  await openDeskHistoryPanel();
  assert.equal(deskHistory.busy, true, 'reopening panel while restore is in flight must keep busy:true');
});

test('close-recovery §10.3: restoreDeskGeneration skips persist on failure and does not clear external restoring hold', async () => {
  let persistCalls = 0;
  const state = { surface: { restoring: false, recoveryProtected: false } };
  const history2 = { rows: [], generations: [], page: null, selected: 1, record: null, confirming: true, busy: false, loading: false, message: null, failed: false };
  const restoreDeskGeneration = new Function(
    'deskHistory', 'renderDeskHistoryPanel', 'SurfaceState', 'state', 'deskStoreSync',
    'serializeDeskSnapshot', 'boardNotice', 'redrawDeskFromState', 'persistDeskSession', 'document', 'loadDeskHistoryPage',
    `${extractFunction('restoreDeskGeneration')}\nreturn restoreDeskGeneration;`,
  )(
    history2, () => {}, Surface, state,
    () => ({ saveDesk: async () => ({ stored: 'both' }), restoreGeneration: async () => ({ conflict: true }) }),
    () => ({ agenda: { id: 'desk' }, cards: [] }), () => {}, async () => true,
    () => { persistCalls += 1; }, { getElementById: () => null }, async () => {},
  );
  const ok = await restoreDeskGeneration(1);
  assert.equal(ok, false);
  assert.equal(persistCalls, 0, 'failed/conflicting restore must not call persistDeskSession over the newer desk');
  assert.equal(state.surface.restoring, false);
  assert.equal(history2.busy, false);

  const heldState = { surface: { restoring: true, recoveryProtected: false } };
  const history3 = { rows: [], generations: [], page: null, selected: 1, record: null, confirming: true, busy: false, loading: false, message: null, failed: false };
  const restoreWhileHeld = new Function(
    'deskHistory', 'renderDeskHistoryPanel', 'SurfaceState', 'state', 'deskStoreSync',
    'serializeDeskSnapshot', 'boardNotice', 'redrawDeskFromState', 'persistDeskSession', 'document', 'loadDeskHistoryPage',
    `${extractFunction('restoreDeskGeneration')}\nreturn restoreDeskGeneration;`,
  )(
    history3, () => {}, Surface, heldState,
    () => ({ saveDesk: async () => assert.fail('must not save'), restoreGeneration: async () => assert.fail('must not restore') }),
    () => ({ agenda: { id: 'desk' }, cards: [] }), () => {}, async () => true,
    () => { assert.fail('must not persist'); }, { getElementById: () => null }, async () => {},
  );
  assert.equal(await restoreWhileHeld(1), false);
  assert.equal(heldState.surface.restoring, true, 'must not clear external restoring hold');
});

test('close-recovery §11: mergeDeskGeneration reports actually mounted view count instead of pre-counted candidates', async () => {
  const runMerge = async (mountIds) => {
    const views = [{ id: 'existing-1' }];
    const notices = [];
    let persistCalls = 0;
    const snapshot = {
      agenda: { id: 'desk' },
      cards: [{ id: 'broken-widget', type: 'widget' }],
      shapes: [{ id: 'shape-1', type: 'rect' }],
    };
    const deskHistory = { busy: false, record: { generation: 2, state: snapshot } };
    const doc = {
      getElementById: () => null,
      querySelectorAll: () => views,
    };
    const mergeDeskGeneration = new Function(
      'deskHistory', 'renderDeskHistoryPanel', 'deskStoreSync', 'boardNotice', 'canRestoreDeskSnapshotIdentity',
      'document', 'RecoveryState', 'state', 'restoreDeskSession', 'setActiveEntity', 'persistDeskSession', 'loadDeskHistoryPage',
      `${extractFunction('mergeDeskGeneration')}\nreturn mergeDeskGeneration;`,
    )(
      deskHistory, () => {}, () => ({}), msg => notices.push(msg), () => true,
      doc, Recovery, { activeEntityId: null, codex: { chatCardEntityId: null }, surface: { restoring: false, recoveryProtected: false } },
      () => { for (const id of mountIds) views.push({ id }); return true; },
      () => {}, () => { persistCalls += 1; }, async () => {},
    );
    const result = await mergeDeskGeneration(2);
    return { result, notices, persistCalls };
  };

  // Partial mount: 1 shape mounted, 1 invalid widget skipped -> must report 1 added, not 2
  const partial = await runMerge(['shape-1']);
  assert.equal(partial.result, true);
  assert.equal(partial.persistCalls, 1);
  assert.match(partial.notices[0], /화면 1개를 더했습니다/);
  assert.doesNotMatch(partial.notices[0], /화면 2개/);
  assert.match(partial.notices[0], /1개는 열지 못했습니다/);

  // Zero mounted: 0 added -> must report failure, return false, and not persist
  const zero = await runMerge([]);
  assert.equal(zero.result, false);
  assert.equal(zero.persistCalls, 0);
  assert.doesNotMatch(zero.notices[0], /더했습니다/);
});

test('portable-state §5.2: applyPortableImport preserves existing non-empty local threadDrafts and active draft', async () => {
  const state = {
    boards: { projections: {}, activeProjectionId: null },
    codex: {
      activeThreadId: 'room-a',
      draft: '작성 중인 로컬 문장',
      threadDrafts: { 'room-a': '작성 중인 로컬 문장' },
    },
    codexBridge: { loadLocalHistory: async () => true, loadProfiles: () => {} },
  };
  const sync = {
    reloadAfterImport: async () => ({
      reloaded: true,
      state: {
        agenda: { id: 'desk' },
        cards: [],
        chat: { threadDrafts: { 'room-a': '가져온 덮어쓰기 후보', 'room-new': '새 방 초안' } },
      },
    }),
    latestBoard: async () => null,
  };
  const applyPortableImport = new Function(
    'invalidateReviewContext', 'forgetReviewBoards', 'deskStoreSync', 'coerceAgendaStore', 'cloneJson',
    'writeAgendaStoreAndSync', 'redrawDeskFromState', 'state', 'document', 'syncRestoredMemoReferences',
    'syncViewportAgendaRail',
    `${extractFunction('applyPortableImport')}\nreturn applyPortableImport;`,
  )(
    () => {}, () => {}, () => sync, () => ({ agendas: {}, meta: {} }), v => JSON.parse(JSON.stringify(v)),
    () => true, async () => true, state, { querySelectorAll: () => [] }, () => {}, () => {},
  );

  await applyPortableImport({ desk: { generation: 2 }, boards: [], chats: [], profiles: [] });

  assert.equal(state.codex.threadDrafts['room-a'], '작성 중인 로컬 문장', 'existing non-empty local draft must not be overwritten');
  assert.equal(state.codex.draft, '작성 중인 로컬 문장', 'active non-empty draft must not be overwritten');
  assert.equal(state.codex.threadDrafts['room-new'], '새 방 초안', 'new room draft is still hydrated');
});

test('rev-portable-2 #1: renderDeskRecoveryNotice and retryDeskRecovery ignore stale recoveryBackupKey while recoveryProtected is true', () => {
  const primaryRaw = '{ unpreserved primary A';
  const oldKRaw = JSON.stringify({ agenda: { id: 'old-k', title: 'Old K' }, cards: [], shapes: [] });
  const records = new Map([['egdesk.deskRecovery.v1.old-k', JSON.stringify({ version: 1, raw: oldKRaw, reason: 'old', savedAt: 1 })]]);
  const store = Recovery.createDeskRecoveryStore({
    read: key => records.get(key) ?? null,
    write: (key, val) => { records.set(key, val); },
    listKeys: () => [...records.keys()],
    makeId: () => 'saved-primary-a',
  });
  const state = {
    activeEntityId: null,
    surface: { restoring: false, recoveryProtected: true, recoveryBackupKey: 'egdesk.deskRecovery.v1.old-k', recoveryReason: '보호됨', recoveryAcknowledged: false },
  };
  let retriedArg = 'UNSET';
  let mountedPanel = null;
  const doc = {
    getElementById: () => null,
    documentElement: { appendChild(n) { mountedPanel = n; } },
  };
  const renderDeskRecoveryNotice = new Function(
    'recoveryStore', 'document', 'deskStoreSync', 'state', 'el', 'retryDeskRecovery', 'continueDeskRecovery',
    `${extractFunction('renderDeskRecoveryNotice')}\nreturn renderDeskRecoveryNotice;`,
  )(
    () => store, doc, () => ({ status: () => ({ ready: false }) }), state, makeMiniEl,
    arg => { retriedArg = arg; }, () => {},
  );
  renderDeskRecoveryNotice(true);
  assert.equal(mountedPanel.dataset.backupKey, '', 'notice must not bind stale backup key while primary is protected');
  const retryBtn = mountedPanel.children.find(c => c?.dataset?.testid === 'recovery-retry');
  retryBtn.click();
  assert.equal(retriedArg, null, 'retry button must pass null to retry current primary A');

  // When currentRaw is null and key points to unrelated backup K, protection must remain true
  let persistCalls = 0;
  const nullState = {
    activeEntityId: null,
    surface: { restoring: false, recoveryProtected: true, recoveryBackupKey: 'egdesk.deskRecovery.v1.old-k', recoveryReason: '보호됨', recoveryAcknowledged: false },
  };
  const retryWithNullPrimary = new Function(
    'state', 'recoveryStore', 'rawDeskRecord', 'boardNotice', 'restoreDeskSession',
    'setActiveEntity', 'document', 'persistDeskSession', 'renderDeskRecoveryNotice',
    `${extractFunction('retryDeskRecovery')}\nreturn retryDeskRecovery;`,
  )(
    nullState, () => store, () => null, () => {}, () => true,
    () => {}, { getElementById: () => null }, () => { persistCalls += 1; }, () => {},
  );
  retryWithNullPrimary('egdesk.deskRecovery.v1.old-k');
  assert.equal(nullState.surface.recoveryProtected, true, 'must keep protection when currentRaw is null and K was retried');
  assert.equal(persistCalls, 0);

  // External restoring hold must not be cleared by retryDeskRecovery
  const heldState = {
    activeEntityId: null,
    surface: { restoring: true, recoveryProtected: false, recoveryBackupKey: null, recoveryReason: '', recoveryAcknowledged: false },
  };
  const retryWhileHeld = new Function(
    'state', 'recoveryStore', 'rawDeskRecord', 'boardNotice', 'restoreDeskSession',
    'setActiveEntity', 'document', 'persistDeskSession', 'renderDeskRecoveryNotice',
    `${extractFunction('retryDeskRecovery')}\nreturn retryDeskRecovery;`,
  )(
    heldState, () => store, () => primaryRaw, () => {}, () => true,
    () => {}, { getElementById: () => null }, () => {}, () => {},
  );
  assert.equal(retryWhileHeld(null), false);
  assert.equal(heldState.surface.restoring, true);
});

test('rev-portable-2 #2 & 3.2: PORTABLE_IMPORT_PARTIAL with written.desk and pending deskSaveTimer do not persist stale screen', async () => {
  const summary = { encrypted: false, locked: false, bytes: 10, scope: 'desk', exportedAt: 1, desk: true, boards: 0, cards: 1, chats: 0, profiles: 0 };
  const request = async (_method, reqPath) => {
    if (reqPath === '/v1/portable/inspect') return { status: 200, body: summary };
    if (reqPath === '/v1/portable/import') {
      return {
        status: 500,
        body: { code: 'PORTABLE_IMPORT_PARTIAL', message: 'partial', written: { desk: { generation: 5 } } },
      };
    }
    return { status: 404, body: null };
  };
  const surface = { restoring: true, recoveryProtected: false };
  let persistCalls = 0;
  let cleared = 0;
  let afterArg = 'UNSET';
  const api = new Function(
    'state', 'persistDeskSession', 'window',
    `let portableImportHold = true; let deskSaveTimer = 123;\n${extractFunction('releaseDeskAfterImport')}\nreturn { releaseDeskAfterImport, timer: () => deskSaveTimer };`,
  )({ surface }, () => { persistCalls += 1; }, { clearTimeout() { cleared += 1; } });

  const flow = Portable.createPortableFlow({
    request,
    beforeImport: async () => ({ ok: true }),
    applyImported: async () => ({ redrawn: true }),
    afterImport: outcome => { afterArg = outcome; api.releaseDeskAfterImport(outcome); },
  });
  await flow.openImport({ exportsList: false });
  await flow.chooseExport({ fileRef: { exportFile: 'desk.egdesk' } });
  await flow.confirmImport();

  assert.deepEqual(afterArg, { deskImported: true, redrawn: false });
  assert.equal(persistCalls, 0);
  assert.equal(cleared, 1, 'pending deskSaveTimer must be cancelled on release');
  assert.equal(api.timer(), null);
});

test('rev-portable-2 #3: restoreGeneration conflict keeps lastLayout so next unchanged autosave does not clobber C', async () => {
  const deskA = { version: 1, agenda: { id: 'desk', title: 'A' }, cards: [{ id: 'c-a', type: 'memo' }], shapes: [] };
  const deskC = { version: 1, agenda: { id: 'desk', title: 'C' }, cards: [{ id: 'c-c', type: 'memo' }], shapes: [] };
  let currentCalls = 0;
  const puts = [];
  const request = async (method, reqPath, body) => {
    if (method === 'GET' && reqPath === '/v1/boards') return { status: 200, body: { boards: [] } };
    if (method === 'GET' && reqPath === '/v1/desk/current') {
      currentCalls += 1;
      return currentCalls === 1
        ? { status: 200, body: { generation: 6, state: deskA } }
        : { status: 200, body: { generation: 8, state: deskC } };
    }
    if (method === 'PUT' && reqPath === '/v1/desk/current') {
      puts.push(body);
      return { status: 201, body: { generation: body.parentGeneration + 1, unchanged: false } };
    }
    if (method === 'POST' && reqPath === '/v1/desk/restore') {
      return { status: 201, body: { generation: 7, unchanged: false } };
    }
    return { status: 404, body: null };
  };
  const sync = Recovery.createDeskStoreSync({ request, readRawDesk: () => null, readAgendaStore: () => null });
  await sync.observeBridge({ deskStorageReady: true });
  await sync.saveDesk(deskA, { reason: 'explicit' });
  puts.length = 0;
  const res = await sync.restoreGeneration(2);
  assert.equal(res.conflict, true);
  assert.equal(res.generation, 8);
  const nextAuto = await sync.saveDesk(deskA, { reason: 'autosave' });
  assert.equal(puts.length, 0, 'unchanged autosave of A must not be sent on top of intervening generation C');
  assert.equal(nextAuto.skipped, 'same-layout');
});

test('rev-portable-2 #8: reloadAfterImport detects intervening write when expectedGeneration mismatches', async () => {
  const deskC = { version: 1, agenda: { id: 'desk', title: 'C' }, cards: [{ id: 'c-c', type: 'memo' }], shapes: [] };
  let currentCalls = 0;
  const request = async (method, reqPath) => {
    if (method === 'GET' && reqPath === '/v1/boards') return { status: 200, body: { boards: [] } };
    if (method === 'GET' && reqPath === '/v1/desk/current') {
      currentCalls += 1;
      return currentCalls === 1
        ? { status: 200, body: { generation: 4, state: { version: 1, agenda: { id: 'desk' }, cards: [], shapes: [] } } }
        : { status: 200, body: { generation: 6, state: deskC } };
    }
    return { status: 404, body: null };
  };
  const sync = Recovery.createDeskStoreSync({ request, readRawDesk: () => null, readAgendaStore: () => null });
  await sync.observeBridge({ deskStorageReady: true });
  const reloaded = await sync.reloadAfterImport({ desk: true, expectedGeneration: 5 });
  assert.equal(reloaded.conflict, true);
  assert.equal(reloaded.generation, 6);
  assert.equal(reloaded.expectedGeneration, 5);
});

test('rev-portable-2 #4 & #5: restoreDeskGeneration preserves portableImportHold on saveDesk throw and mergeDeskGeneration respects restoring hold', async () => {
  const surface = { restoring: false, recoveryProtected: false };
  const history = { busy: false, selected: 1, record: null, confirming: true };
  let setHold;
  const restore = new Function(
    'deskHistory', 'renderDeskHistoryPanel', 'SurfaceState', 'state', 'deskStoreSync',
    'serializeDeskSnapshot', 'boardNotice', 'redrawDeskFromState', 'persistDeskSession', 'document', 'loadDeskHistoryPage', 'onSetHold',
    `let portableImportHold = false; onSetHold(v => { portableImportHold = v; });\n${extractFunction('restoreDeskGeneration')}\nreturn restoreDeskGeneration;`,
  )(
    history, () => {}, Surface, { surface },
    () => ({
      saveDesk: async () => { setHold(true); surface.restoring = true; throw new Error('network'); },
      restoreGeneration: async () => ({ restored: false }),
    }),
    () => ({ agenda: { id: 'desk' }, cards: [] }), () => {}, async () => true,
    () => {}, { getElementById: () => null }, async () => {}, fn => { setHold = fn; },
  );
  await assert.rejects(() => restore(1));
  assert.equal(surface.restoring, true, 'must not release portableImportHold on saveDesk throw');

  const mergeSurface = { restoring: true, recoveryProtected: false };
  const mergeHistory = { busy: false, record: { generation: 1, state: { agenda: { id: 'desk' }, cards: [{ id: 'c1', type: 'memo' }], shapes: [] } } };
  const mergeDeskGeneration = new Function(
    'deskHistory', 'renderDeskHistoryPanel', 'deskStoreSync', 'boardNotice', 'canRestoreDeskSnapshotIdentity',
    'document', 'RecoveryState', 'state', 'restoreDeskSession', 'setActiveEntity', 'persistDeskSession', 'loadDeskHistoryPage',
    `${extractFunction('mergeDeskGeneration')}\nreturn mergeDeskGeneration;`,
  )(
    mergeHistory, () => {}, () => ({}), () => {}, () => true,
    { getElementById: () => null, querySelectorAll: () => [] }, Recovery,
    { activeEntityId: null, codex: { chatCardEntityId: null }, surface: mergeSurface, boards: { projections: {} } },
    () => true, () => {}, () => {}, async () => {},
  );
  assert.equal(await mergeDeskGeneration(1), false);
  assert.equal(mergeSurface.restoring, true, 'mergeDeskGeneration must not clear external restoring hold');
});

test('rev-portable-2 #7: mergeDeskGeneration distinguishes .egd-board-missing fallback cards and reverts added projections on zero mount', async () => {
  const views = [];
  const notices = [];
  const state = { activeEntityId: null, codex: { chatCardEntityId: null }, surface: { restoring: false, recoveryProtected: false }, boards: { projections: {} } };
  const snapshot = { agenda: { id: 'desk' }, cards: [{ id: 'c1', type: 'file' }], shapes: [] };
  const mergeFallback = new Function(
    'deskHistory', 'renderDeskHistoryPanel', 'deskStoreSync', 'boardNotice', 'canRestoreDeskSnapshotIdentity',
    'document', 'RecoveryState', 'state', 'restoreDeskSession', 'setActiveEntity', 'persistDeskSession', 'loadDeskHistoryPage',
    `${extractFunction('mergeDeskGeneration')}\nreturn mergeDeskGeneration;`,
  )(
    { busy: false, record: { generation: 2, state: snapshot } }, () => {}, () => ({}), msg => notices.push(msg), () => true,
    { getElementById: () => null, querySelectorAll: () => views }, Recovery, state,
    () => { views.push({ id: 'c1', className: 'egd-canvas-card egd-board-missing' }); return true; },
    () => {}, () => {}, async () => {},
  );
  assert.equal(await mergeFallback(2), true);
  assert.match(notices[0], /화면 0개를 더했습니다 \(연결 확인 1개\)/);

  const stateZero = { activeEntityId: null, codex: { chatCardEntityId: null }, surface: { restoring: false, recoveryProtected: false }, boards: { projections: {} } };
  const mergeZero = new Function(
    'deskHistory', 'renderDeskHistoryPanel', 'deskStoreSync', 'boardNotice', 'canRestoreDeskSnapshotIdentity',
    'document', 'RecoveryState', 'state', 'restoreDeskSession', 'setActiveEntity', 'persistDeskSession', 'loadDeskHistoryPage',
    `${extractFunction('mergeDeskGeneration')}\nreturn mergeDeskGeneration;`,
  )(
    { busy: false, record: { generation: 2, state: snapshot } }, () => {}, () => ({}), () => {}, () => true,
    { getElementById: () => null, querySelectorAll: () => [] }, Recovery, stateZero,
    () => { stateZero.boards.projections.p1 = { id: 'p1' }; return true; },
    () => {}, () => {}, async () => {},
  );
  assert.equal(await mergeZero(2), false);
  assert.deepEqual(Object.keys(stateZero.boards.projections), [], 'orphan projection added during zero-mount merge must be reverted');
});

test('rev-portable-2 #6: applyPortableImport preserves unsynced active state.codex.draft, skips drafts on redraw failure, and ignores array drafts', async () => {
  const inputDom = { value: '' };
  const state = {
    boards: { projections: {}, activeProjectionId: null },
    codex: { activeThreadId: 'room-a', draft: '방금 타이핑 중인 문장', threadDrafts: {} },
    codexBridge: { loadLocalHistory: async () => true, loadProfiles: () => {} },
  };
  const sync = {
    reloadAfterImport: async () => ({
      reloaded: true,
      state: { agenda: { id: 'desk' }, cards: [], chat: { threadDrafts: { 'room-a': '가져온 초안' } } },
    }),
    latestBoard: async () => null,
  };
  const apply = new Function(
    'invalidateReviewContext', 'forgetReviewBoards', 'deskStoreSync', 'coerceAgendaStore', 'cloneJson',
    'writeAgendaStoreAndSync', 'redrawDeskFromState', 'state', 'document', 'syncRestoredMemoReferences',
    'syncViewportAgendaRail',
    `${extractFunction('applyPortableImport')}\nreturn applyPortableImport;`,
  )(
    () => {}, () => {}, () => sync, () => ({ agendas: {}, meta: {} }), v => JSON.parse(JSON.stringify(v)),
    () => true, async () => true, state,
    { querySelectorAll: sel => sel.includes('egd-codex-input') ? [inputDom] : [] },
    () => {}, () => {},
  );
  await apply({ desk: { generation: 2 }, boards: [], chats: [], profiles: [] });
  assert.equal(state.codex.threadDrafts['room-a'], '방금 타이핑 중인 문장');
  assert.equal(inputDom.value, '방금 타이핑 중인 문장');

  // Array importedDrafts ignored and redraw failure skips draft hydration
  const stateFail = {
    boards: { projections: {}, activeProjectionId: null },
    codex: { activeThreadId: null, draft: '', threadDrafts: {} },
    codexBridge: { loadLocalHistory: async () => true, loadProfiles: () => {} },
  };
  const applyFail = new Function(
    'invalidateReviewContext', 'forgetReviewBoards', 'deskStoreSync', 'coerceAgendaStore', 'cloneJson',
    'writeAgendaStoreAndSync', 'redrawDeskFromState', 'state', 'document', 'syncRestoredMemoReferences',
    'syncViewportAgendaRail',
    `${extractFunction('applyPortableImport')}\nreturn applyPortableImport;`,
  )(
    () => {}, () => {}, () => ({ reloadAfterImport: async () => ({ reloaded: true, state: { agenda: { id: 'desk' }, cards: [], chat: { threadDrafts: { 'room-x': 'x' } } } }), latestBoard: async () => null }),
    () => ({ agendas: {}, meta: {} }), v => JSON.parse(JSON.stringify(v)),
    () => true, async () => false, stateFail, { querySelectorAll: () => [] }, () => {}, () => {},
  );
  await applyFail({ desk: { generation: 2 }, boards: [], chats: [], profiles: [] });
  assert.deepEqual(stateFail.codex.threadDrafts, {}, 'failed redraw must not hydrate imported drafts');

  const stateArr = {
    boards: { projections: {}, activeProjectionId: null },
    codex: { activeThreadId: null, draft: '', threadDrafts: {} },
    codexBridge: { loadLocalHistory: async () => true, loadProfiles: () => {} },
  };
  const applyArr = new Function(
    'invalidateReviewContext', 'forgetReviewBoards', 'deskStoreSync', 'coerceAgendaStore', 'cloneJson',
    'writeAgendaStoreAndSync', 'redrawDeskFromState', 'state', 'document', 'syncRestoredMemoReferences',
    'syncViewportAgendaRail',
    `${extractFunction('applyPortableImport')}\nreturn applyPortableImport;`,
  )(
    () => {}, () => {}, () => ({ reloadAfterImport: async () => ({ reloaded: true, state: { agenda: { id: 'desk' }, cards: [], chat: { threadDrafts: ['unexpected'] } } }), latestBoard: async () => null }),
    () => ({ agendas: {}, meta: {} }), v => JSON.parse(JSON.stringify(v)),
    () => true, async () => true, stateArr, { querySelectorAll: () => [] }, () => {}, () => {},
  );
  await applyArr({ desk: { generation: 2 }, boards: [], chats: [], profiles: [] });
  assert.deepEqual(stateArr.codex.threadDrafts, {}, 'array importedDrafts must be ignored');
});

test('rev-portable-3 3A: reloadAfterImport fails closed when expectedGeneration is given and current generation is non-integer', async () => {
  let currentCalls = 0;
  const request = async (method, reqPath) => {
    if (method === 'GET' && reqPath === '/v1/boards') return { status: 200, body: { boards: [] } };
    if (method === 'GET' && reqPath === '/v1/desk/current') {
      currentCalls += 1;
      return currentCalls === 1
        ? { status: 200, body: { generation: 4, state: { version: 1, agenda: { id: 'desk' }, cards: [], shapes: [] } } }
        : { status: 200, body: { generation: null, state: { version: 1, agenda: { id: 'desk', title: 'C' }, cards: [{ id: 'c', type: 'memo' }], shapes: [] } } };
    }
    return { status: 404, body: null };
  };
  const sync = Recovery.createDeskStoreSync({ request, readRawDesk: () => null, readAgendaStore: () => null });
  await sync.observeBridge({ deskStorageReady: true });
  const reloaded = await sync.reloadAfterImport({ desk: true, expectedGeneration: 5 });
  assert.deepEqual(reloaded, { error: 'DESK_GENERATION_CONFLICT' });
});

test('rev-portable-3 3B: reloadAfterImport still refreshes board heads when desk generation conflicts', async () => {
  let currentCalls = 0;
  let boardCalls = 0;
  const request = async (method, reqPath) => {
    if (method === 'GET' && reqPath === '/v1/boards') {
      boardCalls += 1;
      return boardCalls === 1
        ? { status: 200, body: { boards: [] } }
        : { status: 200, body: { boards: [{ boardId: 'agenda-imp-1', headRevision: 3 }] } };
    }
    if (method === 'GET' && reqPath === '/v1/desk/current') {
      currentCalls += 1;
      return currentCalls === 1
        ? { status: 200, body: { generation: 4, state: { version: 1, agenda: { id: 'desk' }, cards: [], shapes: [] } } }
        : { status: 200, body: { generation: 6, state: { version: 1, agenda: { id: 'desk', title: 'C' }, cards: [], shapes: [] } } };
    }
    return { status: 404, body: null };
  };
  const sync = Recovery.createDeskStoreSync({ request, readRawDesk: () => null, readAgendaStore: () => null });
  await sync.observeBridge({ deskStorageReady: true });
  const reloaded = await sync.reloadAfterImport({ desk: true, expectedGeneration: 5 });
  assert.equal(reloaded.conflict, true);
  assert.equal(reloaded.generation, 6);
  assert.equal(sync.knownHead('agenda-imp-1'), 3, 'imported board head must be recorded even on desk conflict');
});

test('rev-portable-3 4A: holdDeskForImport refuses desk replacement while deskHistory.busy is true (before and after saveDesk)', async () => {
  const surface = { restoring: false, recoveryProtected: false };
  const deskHistory = { busy: true };
  let saveCalls = 0;
  const sync = {
    status: () => ({ ready: true }),
    saveDesk: async () => { saveCalls += 1; deskHistory.busy = true; return { stored: 'both' }; },
  };
  const api = new Function(
    'deskStoreSync', 'SurfaceState', 'state', 'serializeDeskSnapshot', 'deskHistory',
    `let portableImportHold = false;\n${extractFunction('holdDeskForImport')}\nreturn { holdDeskForImport, held: () => portableImportHold };`,
  )(() => sync, Surface, { surface }, () => ({ agenda: { id: 'desk' }, cards: [] }), deskHistory);

  assert.deepEqual(await api.holdDeskForImport({ replacesDesk: true }), { ok: false });
  assert.equal(saveCalls, 0);
  assert.equal(api.held(), false);

  deskHistory.busy = false;
  assert.deepEqual(await api.holdDeskForImport({ replacesDesk: true }), { ok: false }, 'must re-check deskHistory.busy after saveDesk');
  assert.equal(saveCalls, 1);
  assert.equal(api.held(), false);
  assert.equal(surface.restoring, false);
});

test('rev-portable-3 2A: confirmImport treats uncertain timeout/5xx on desk replacement as potentially committed', async () => {
  const summary = { encrypted: false, locked: false, bytes: 10, scope: 'desk', exportedAt: 1, desk: true, boards: 0, cards: 1, chats: 0, profiles: 0 };
  const request = async (_method, reqPath) => {
    if (reqPath === '/v1/portable/inspect') return { status: 200, body: summary };
    if (reqPath === '/v1/portable/import') return { status: 0, body: null };
    return { status: 404, body: null };
  };
  let afterArg = 'UNSET';
  const flow = Portable.createPortableFlow({
    request,
    beforeImport: async () => ({ ok: true }),
    applyImported: async () => ({ redrawn: true }),
    afterImport: outcome => { afterArg = outcome; },
  });
  await flow.openImport({ exportsList: false });
  await flow.chooseExport({ fileRef: { exportFile: 'desk.egdesk' } });
  await flow.confirmImport();
  assert.deepEqual(afterArg, { deskImported: true, redrawn: false });
});

test('rev-portable-3 5A: zero-mount merge rollback removes orphan .egd-board-region DOM and restores mutated card datasets', async () => {
  let disposed = false;
  let regionConnected = true;
  let railSynced = 0;
  let minimapRefreshed = 0;
  const region = {
    id: 'egd-board-99',
    className: 'egd-board-region',
    classList: { contains: cls => cls === 'egd-board-region' },
    _disposeBoardCanvasExport() { disposed = true; },
    remove() { regionConnected = false; },
  };
  const existingCard = {
    id: 'card-1',
    className: 'egd-canvas-card',
    dataset: { boardId: 'old-b', projectionId: 'old-p', memberId: 'old-m' },
  };
  const state = {
    activeEntityId: null,
    codex: { chatCardEntityId: null },
    surface: { restoring: false, recoveryProtected: false },
    boards: { projections: { 'old-p': { id: 'old-p' } } },
  };
  const doc = {
    getElementById: id => (id === 'egd-board-99' && regionConnected ? region : null),
    querySelectorAll: () => [existingCard],
  };
  const snapshot = { agenda: { id: 'desk' }, cards: [{ id: 'c-new', type: 'widget' }], shapes: [] };
  const mergeDeskGeneration = new Function(
    'deskHistory', 'renderDeskHistoryPanel', 'deskStoreSync', 'boardNotice', 'canRestoreDeskSnapshotIdentity',
    'document', 'RecoveryState', 'state', 'restoreDeskSession', 'setActiveEntity', 'persistDeskSession', 'loadDeskHistoryPage',
    'syncViewportAgendaRail', 'refreshDeskMinimap',
    `${extractFunction('mergeDeskGeneration')}\nreturn mergeDeskGeneration;`,
  )(
    { busy: false, record: { generation: 2, state: snapshot } }, () => {}, () => ({}), () => {}, () => true,
    doc, Recovery, state,
    () => {
      state.boards.projections['egd-board-99'] = { id: 'egd-board-99' };
      existingCard.dataset.boardId = 'new-b';
      existingCard.dataset.projectionId = 'egd-board-99';
      existingCard.dataset.memberId = 'new-m';
      return true;
    },
    () => {}, () => {}, async () => {},
    () => { railSynced += 1; },
    () => { minimapRefreshed += 1; },
  );

  assert.equal(await mergeDeskGeneration(2), false);
  assert.equal(Object.hasOwn(state.boards.projections, 'egd-board-99'), false);
  assert.equal(disposed, true, 'orphan board region must be disposed');
  assert.equal(regionConnected, false, 'orphan board region must be removed from DOM');
  assert.deepEqual(existingCard.dataset, { boardId: 'old-b', projectionId: 'old-p', memberId: 'old-m' });
  assert.equal(railSynced, 1);
  assert.equal(minimapRefreshed, 1);
});

test('rev-portable-3 6A: applyPortableImport prefers newer unsynced state.codex.draft over stale threadDrafts[activeTid]', async () => {
  const inputDom = { value: '' };
  const state = {
    boards: { projections: {}, activeProjectionId: null },
    codex: {
      activeThreadId: 'room-a',
      draft: '방금 타이핑한 최신 로컬 문장',
      threadDrafts: { 'room-a': '예전 저장 초안' },
    },
    codexBridge: { loadLocalHistory: async () => true, loadProfiles: () => {} },
  };
  const sync = {
    reloadAfterImport: async () => ({
      reloaded: true,
      state: { agenda: { id: 'desk' }, cards: [], chat: { threadDrafts: { 'room-a': '가져온 초안' } } },
    }),
    latestBoard: async () => null,
  };
  const apply = new Function(
    'invalidateReviewContext', 'forgetReviewBoards', 'deskStoreSync', 'coerceAgendaStore', 'cloneJson',
    'writeAgendaStoreAndSync', 'redrawDeskFromState', 'state', 'document', 'syncRestoredMemoReferences',
    'syncViewportAgendaRail',
    `${extractFunction('applyPortableImport')}\nreturn applyPortableImport;`,
  )(
    () => {}, () => {}, () => sync, () => ({ agendas: {}, meta: {} }), v => JSON.parse(JSON.stringify(v)),
    () => true, async () => true, state,
    { querySelectorAll: sel => sel.includes('egd-codex-input') ? [inputDom] : [] },
    () => {}, () => {},
  );
  await apply({ desk: { generation: 2 }, boards: [], chats: [], profiles: [] });
  assert.equal(state.codex.draft, '방금 타이핑한 최신 로컬 문장');
  assert.equal(state.codex.threadDrafts['room-a'], '방금 타이핑한 최신 로컬 문장');
  assert.equal(inputDom.value, '방금 타이핑한 최신 로컬 문장');
});

test('rev-portable-4 4A: applyPortableImport does not overwrite room-b local draft when redraw switches activeThreadId from room-a to room-b', async () => {
  const inputDom = { value: '' };
  const state = {
    boards: { projections: {}, activeProjectionId: null },
    codex: {
      activeThreadId: 'room-a',
      draft: 'room-a의 비밀 초안',
      threadDrafts: { 'room-b': 'room-b 기존 로컬 초안' },
    },
    codexBridge: { loadLocalHistory: async () => true, loadProfiles: () => {} },
  };
  const sync = {
    reloadAfterImport: async () => ({
      reloaded: true,
      state: { agenda: { id: 'desk' }, cards: [], chat: { threadDrafts: { 'room-b': '가져온 room-b 초안' } } },
    }),
    latestBoard: async () => null,
  };
  const apply = new Function(
    'invalidateReviewContext', 'forgetReviewBoards', 'deskStoreSync', 'coerceAgendaStore', 'cloneJson',
    'writeAgendaStoreAndSync', 'redrawDeskFromState', 'state', 'document', 'syncRestoredMemoReferences',
    'syncViewportAgendaRail',
    `${extractFunction('applyPortableImport')}\nreturn applyPortableImport;`,
  )(
    () => {}, () => {}, () => sync, () => ({ agendas: {}, meta: {} }), v => JSON.parse(JSON.stringify(v)),
    () => true,
    async () => { state.codex.activeThreadId = 'room-b'; return true; },
    state,
    { querySelectorAll: sel => sel.includes('egd-codex-input') ? [inputDom] : [] },
    () => {}, () => {},
  );
  await apply({ desk: { generation: 2 }, boards: [], chats: [], profiles: [] });
  assert.equal(state.codex.threadDrafts['room-a'], 'room-a의 비밀 초안', 'room-a draft preserved');
  assert.equal(state.codex.threadDrafts['room-b'], 'room-b 기존 로컬 초안', 'room-b local draft must not be overwritten by room-a');
  assert.equal(state.codex.draft, 'room-b 기존 로컬 초안');
  assert.equal(inputDom.value, 'room-b 기존 로컬 초안');
});

test('rev-portable-4 4B: applyPortableImport preserves unsynced active draft even when redraw/loadLocalHistory runs normalizeThreads()', async () => {
  const inputDom = { value: '' };
  const state = {
    boards: { projections: {}, activeProjectionId: null },
    codex: {
      activeThreadId: 'room-a',
      draft: '방금 타이핑한 최신 로컬 문장',
      threadDrafts: { 'room-a': '예전 저장 초안' },
    },
    codexBridge: {
      loadLocalHistory: async () => {
        state.codex.draft = state.codex.threadDrafts[state.codex.activeThreadId] || '';
        return true;
      },
      loadProfiles: () => {},
    },
  };
  const sync = {
    reloadAfterImport: async () => ({
      reloaded: true,
      state: { agenda: { id: 'desk' }, cards: [], chat: { threadDrafts: { 'room-a': '가져온 초안' } } },
    }),
    latestBoard: async () => null,
  };
  const apply = new Function(
    'invalidateReviewContext', 'forgetReviewBoards', 'deskStoreSync', 'coerceAgendaStore', 'cloneJson',
    'writeAgendaStoreAndSync', 'redrawDeskFromState', 'state', 'document', 'syncRestoredMemoReferences',
    'syncViewportAgendaRail',
    `${extractFunction('applyPortableImport')}\nreturn applyPortableImport;`,
  )(
    () => {}, () => {}, () => sync, () => ({ agendas: {}, meta: {} }), v => JSON.parse(JSON.stringify(v)),
    () => true,
    async () => {
      state.codex.draft = state.codex.threadDrafts[state.codex.activeThreadId] || '';
      return true;
    },
    state,
    { querySelectorAll: sel => sel.includes('egd-codex-input') ? [inputDom] : [] },
    () => {}, () => {},
  );
  await apply({ desk: { generation: 2 }, boards: [], chats: [{ clientThreadId: 'room-a' }], profiles: [] });
  assert.equal(state.codex.draft, '방금 타이핑한 최신 로컬 문장');
  assert.equal(state.codex.threadDrafts['room-a'], '방금 타이핑한 최신 로컬 문장');
  assert.equal(inputDom.value, '방금 타이핑한 최신 로컬 문장');
});

test('rev-portable-4 1B & 1C: reloadAfterImport refreshes board heads on desk HTTP 500/unreadable and avoids generation regression', async () => {
  for (const mode of ['http500', 'compactV2']) {
    let currentCalls = 0;
    let boardCalls = 0;
    const request = async (method, reqPath) => {
      if (method === 'GET' && reqPath === '/v1/boards') {
        boardCalls += 1;
        return boardCalls === 1
          ? { status: 200, body: { boards: [] } }
          : { status: 200, body: { boards: [{ boardId: 'agenda-imp-1', headRevision: 4 }] } };
      }
      if (method === 'GET' && reqPath === '/v1/desk/current') {
        currentCalls += 1;
        if (currentCalls === 1) return { status: 200, body: { generation: 4, state: { version: 1, agenda: { id: 'desk' }, cards: [], shapes: [] } } };
        return mode === 'http500'
          ? { status: 500, body: { code: 'INTERNAL_ERROR' } }
          : { status: 200, body: { generation: 5, state: { version: 1, _deskCompact: { v: 2 }, agenda: { id: 'desk' }, cards: [], shapes: [] } } };
      }
      return { status: 404, body: null };
    };
    const sync = Recovery.createDeskStoreSync({ request, readRawDesk: () => null, readAgendaStore: () => null });
    await sync.observeBridge({ deskStorageReady: true });
    const res = await sync.reloadAfterImport({ desk: true, expectedGeneration: 5 });
    assert.deepEqual(res, mode === 'http500' ? { error: 'INTERNAL_ERROR' } : { error: 'UNSUPPORTED_COMPACT_VERSION' });
    assert.equal(sync.knownHead('agenda-imp-1'), 4, `${mode} must still refresh board head`);
  }

  let calls = 0;
  const syncReg = Recovery.createDeskStoreSync({
    request: async (method, reqPath) => {
      if (method === 'GET' && reqPath === '/v1/boards') return { status: 200, body: { boards: [] } };
      if (method === 'GET' && reqPath === '/v1/desk/current') {
        calls += 1;
        return calls === 1
          ? { status: 200, body: { generation: 10, state: { version: 1, agenda: { id: 'desk' }, cards: [], shapes: [] } } }
          : { status: 200, body: { generation: 6, state: { version: 1, agenda: { id: 'desk' }, cards: [], shapes: [] } } };
      }
      return { status: 404, body: null };
    },
    readRawDesk: () => null,
    readAgendaStore: () => null,
  });
  await syncReg.observeBridge({ deskStorageReady: true });
  const conflict = await syncReg.reloadAfterImport({ desk: true, expectedGeneration: 5 });
  assert.equal(conflict.conflict, true);
  assert.equal(syncReg.status().generation, 10, 'status.generation must not regress from 10 to 6');
});

test('rev-portable-4 3A & 3B: zero-mount merge rollback removes region by projection.id and resyncs window board metadata', async () => {
  let disposed = false;
  let regionConnected = true;
  let metaSynced = 0;
  const region = {
    id: 'actual-region-id',
    className: 'egd-board-region',
    classList: { contains: cls => cls === 'egd-board-region' },
    _disposeBoardCanvasExport() { disposed = true; },
    remove() { regionConnected = false; },
  };
  const card = { id: 'card-1', className: 'egd-canvas-card', dataset: {} };
  const state = { activeEntityId: null, codex: { chatCardEntityId: null }, surface: { restoring: false, recoveryProtected: false }, boards: { projections: {} } };
  const doc = {
    getElementById: id => (id === 'actual-region-id' && regionConnected ? region : null),
    querySelectorAll: () => [card],
  };
  const snapshot = { agenda: { id: 'desk' }, cards: [{ id: 'c-new', type: 'widget' }], shapes: [] };
  const merge = new Function(
    'deskHistory', 'renderDeskHistoryPanel', 'deskStoreSync', 'boardNotice', 'canRestoreDeskSnapshotIdentity',
    'document', 'RecoveryState', 'state', 'restoreDeskSession', 'setActiveEntity', 'persistDeskSession', 'loadDeskHistoryPage',
    'syncViewportAgendaRail', 'refreshDeskMinimap', 'syncAllDeskWindowBoardMetadata',
    `${extractFunction('mergeDeskGeneration')}\nreturn mergeDeskGeneration;`,
  )(
    { busy: false, record: { generation: 2, state: snapshot } }, () => {}, () => ({}), () => {}, () => true,
    doc, Recovery, state,
    () => {
      state.boards.projections['map-key-mismatch'] = { id: 'actual-region-id' };
      card.dataset.projectionId = 'actual-region-id';
      card.dataset.boardId = 'b';
      card.dataset.memberId = 'm';
      return true;
    },
    () => {}, () => {}, async () => {},
    () => {}, () => {}, () => { metaSynced += 1; },
  );
  assert.equal(await merge(2), false);
  assert.equal(disposed, true);
  assert.equal(regionConnected, false);
  assert.deepEqual(card.dataset, {});
  assert.equal(metaSynced, 1);
});
