import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import { findResultCardMessage } from '../overlay/resources/EGDeskChatState.sys.mjs';
import { createPresentationController } from '../overlay/resources/EGDeskJointPresentation.sys.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as ChangeReview from '../overlay/resources/EGDeskChangeReview.mjs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from '../helper/egdesk-file-http.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_PATH = path.join(HERE, '../overlay/JS/eg-desk-surface.uc.js');
const surfaceSource = fs.readFileSync(SURFACE_PATH, 'utf8');

function extractBalancedBlock(source, startMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `marker not found: ${startMarker}`);
  const braceStart = source.indexOf('{', start);
  assert.ok(braceStart >= 0, `opening brace not found after: ${startMarker}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (!inDouble && !inTemplate && ch === "'") { inSingle = !inSingle; continue; }
    if (!inSingle && !inTemplate && ch === '"') { inDouble = !inDouble; continue; }
    if (!inSingle && !inDouble && ch === '`') { inTemplate = !inTemplate; continue; }
    if (inSingle || inDouble || inTemplate) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated block for ${startMarker}`);
}

function makeCollapsedUpdateHarness({ tileW = 96, tileH = 96, restoreW = 300, restoreH = 180, recW = 520, recH = 360, selfAuditRepair = false, restoreAttrOnly = false, targetCardId = null }) {
  const updateStart = surfaceSource.indexOf("const updateCardId = placementDecision?.action === 'update-existing'");
  const updateEnd = surfaceSource.indexOf('const decisionWithId = { ...placementDecision, updateCardId: existingCard.id };', updateStart);
  assert.ok(updateStart > 0 && updateEnd > updateStart);
  const bodySlice = surfaceSource.slice(updateStart, updateEnd);
  let bal = 0;
  for (const ch of bodySlice) { if (ch === '{') bal += 1; else if (ch === '}') bal -= 1; }
  const snippet = bodySlice + '\nreturn { ok: true, undoRes };\n' + '}'.repeat(Math.max(0, bal));

  const auditFnSrc = extractBalancedBlock(surfaceSource, 'const runWidgetPostPlacementSelfAudit = (');
  const history = CanvasLayout.createLayoutHistory();

  const savedRestore = { left: '100px', top: '100px', width: `${restoreW}px`, height: `${restoreH}px` };
  const attrs = restoreAttrOnly ? { 'data-egd-restore-geometry': JSON.stringify(savedRestore) } : {};
  const card = {
    id: 'wgt-c1',
    isConnected: true,
    style: { left: '100px', top: '100px', width: `${tileW}px`, height: `${tileH}px` },
    _widgetRecord: { id: 'w1', title: 'Old' },
    _placementMeta: null,
    _egdMinimizedRestoreGeometry: restoreAttrOnly ? null : { ...savedRestore },
    classList: {
      set: new Set(['egd-card-collapsed']),
      contains(c) { return this.set.has(c); },
      toggle() {},
    },
    getAttribute(k) { return attrs[k] ?? null; },
    setAttribute(k, v) { attrs[k] = String(v); },
    _renderWidgetRecord(w) { this._widgetRecord = JSON.parse(JSON.stringify(w)); return true; },
  };
  const persistentEntityGeometry = (el) => ({
    x: parseFloat(el.style.left),
    y: parseFloat(el.style.top),
    width: parseFloat(el.style.width),
    height: parseFloat(el.style.height),
  });
  let lastRecorded = null;
  const state = {
    canvasConnectors: { syncAll() {} },
    cardChromeLayer: { syncNow() {} },
    edgeContextBar: { sync() {} },
    recordAtomicUndoGroup(groupId, payload) {
      lastRecorded = payload;
      history.record({
        label: 'arrange',
        items: payload.movedItems || [],
        extra: { before: payload.before, after: payload.after },
      });
      return { ok: true, undoGroupId: groupId };
    },
  };
  const CardMinimize = {
    syncCollapsedCardRestoreSize(c, { width, height }) {
      const prev = c._egdMinimizedRestoreGeometry || (attrs['data-egd-restore-geometry'] ? JSON.parse(attrs['data-egd-restore-geometry']) : null);
      if (!prev) return false;
      const next = { ...prev, width: `${Math.round(width)}px`, height: `${Math.round(height)}px` };
      c._egdMinimizedRestoreGeometry = next;
      attrs['data-egd-restore-geometry'] = JSON.stringify(next);
      return true;
    },
  };
  const VisualAudit = selfAuditRepair
    ? {
      extractVisualElementInventory: () => [{ id: 'x' }],
      auditVisualRegionGeometry: () => ({ ok: false, issues: [{ code: 'hud_occlusion' }], repairedGeometry: { x: 120, y: 120, width: 400, height: 300 } }),
    }
    : undefined;

  const runner = new Function(
    'placementDecision', 'document', 'isDeskCanvasCard', 'isCardHumanLocked', 'cloneJson',
    'persistentEntityGeometry', 'validated', 'chromeless', 'isCardFullscreen', 'recommendedSize',
    'liveTopography', 'layoutMod', 'applyPersistentEntityGeometry', 'VisualAudit', 'skipAutoAudit',
    'cleanIntent', 'CardMinimize', 'syncCardMinimizedTile', 'markAgendaDirty', 'state',
    'refreshDeskMinimap', 'scheduleDeskSessionSave', 'undoGroupId', 'targetCardId', 'rollbackBoardId',
    `const hand = null, agent = null, whereLaid = () => ({});\n${auditFnSrc}\n${snippet}`,
  );
  runner(
    { action: 'update-existing', updateCardId: 'wgt-c1' },
    { getElementById: (id) => (id === 'wgt-c1' ? card : null) },
    () => true,
    () => false,
    (v) => JSON.parse(JSON.stringify(v)),
    persistentEntityGeometry,
    { widget: { id: 'w1', title: 'New' } },
    false,
    () => false,
    { width: recW, height: recH },
    null,
    CanvasLayout,
    (el, g) => {
      el.style.left = `${Math.round(g.x)}px`;
      el.style.top = `${Math.round(g.y)}px`;
      el.style.width = `${Math.round(g.width)}px`;
      el.style.height = `${Math.round(g.height)}px`;
    },
    VisualAudit,
    !selfAuditRepair,
    { topic: 't1', anchorIds: [] },
    CardMinimize,
    () => {},
    () => {},
    state,
    () => {},
    () => {},
    'grp-1',
    targetCardId,
    'board-1',
  );
  return { card, history, lastRecorded, persistentEntityGeometry };
}

test('Gate-1: codexSourceWorkScreenButton preserves its pinned first body line for board-switcher-calm', () => {
  const fnSrc = extractBalancedBlock(surfaceSource, 'function codexSourceWorkScreenButton(reference) {');
  const firstBodyLine = fnSrc.split('\n')[1];
  assert.equal(firstBodyLine, '    const viewId = reference?.localSource?.sourceRef?.viewId;');
});

test('Blocker-1 / CE-0: designScene() strips internal entityKey from folds entries', () => {
  const ctrl = createPresentationController({
    read: () => ({
      revision: 'rev-1',
      ready: true,
      viewport: { x: 0, y: 0, width: 1200, height: 800 },
      camera: { x: 0, y: 0, zoom: 1, minZoom: 0.2, maxZoom: 3 },
      topZ: 3,
      obstacles: [],
      links: [],
      folds: [{ id: 'res-old', entityKey: 'ek-3', collapsed: false }],
      cards: [{ id: 'vA', entityKey: 'ek-1', visible: true, canRead: true, revision: 'cr-1', rect: { x: 0, y: 0, width: 200, height: 100 }, z: 1, kind: 'note', maySendDescriptor: true, movable: true, pinned: false, inFrame: false, collapsed: false, minWidth: 100, minHeight: 80 }],
    }),
  });
  const scene = ctrl.designScene('@desk');
  assert.deepEqual(scene.folds, [{ id: 'res-old', collapsed: false }]);
});

test('Blocker-2 / CE-1A/1B: collapsed widget update keeps movedItems empty so immediate Undo is not stale and expanded Undo never squashes to 96x96', () => {
  const { card, history, lastRecorded, persistentEntityGeometry } = makeCollapsedUpdateHarness({
    tileW: 96, tileH: 96, restoreW: 300, restoreH: 180, recW: 520, recH: 360,
  });
  assert.deepEqual(lastRecorded.movedItems, []);
  const undoImmediate = history.undo(() => persistentEntityGeometry(card));
  assert.equal(undoImmediate.status, 'undone');

  // Re-run and simulate user expanding to 520x360 before Undo
  const second = makeCollapsedUpdateHarness({
    tileW: 96, tileH: 96, restoreW: 300, restoreH: 180, recW: 520, recH: 360,
  });
  second.card.classList.set.delete('egd-card-collapsed');
  second.card.style.width = '520px';
  second.card.style.height = '360px';
  const undoExpanded = second.history.undo(() => second.persistentEntityGeometry(second.card));
  assert.equal(undoExpanded.status, 'undone');
  assert.deepEqual(undoExpanded.rects, []);

  // Negative control: verify createLayoutHistory actually rejects mismatched items as stale
  const neg = CanvasLayout.createLayoutHistory();
  neg.record({ label: 'arrange', items: [{ id: 'wgt-c1', before: { x: 100, y: 100, width: 96, height: 96 }, after: { x: 100, y: 100, width: 520, height: 360 } }] });
  assert.equal(neg.undo(() => ({ x: 100, y: 100, width: 96, height: 96 })).status, 'stale');
});

test('Blocker-2 / CE-1C: collapsed widget with larger prior restoreSize (800x600) is never shrunk to smaller recommendedSize (460x320)', () => {
  const { card } = makeCollapsedUpdateHarness({
    tileW: 96, tileH: 96, restoreW: 800, restoreH: 600, recW: 460, recH: 320,
  });
  assert.equal(card._egdMinimizedRestoreGeometry.width, '800px');
  assert.equal(card._egdMinimizedRestoreGeometry.height, '600px');

  // Also when restore geometry only lives in data-egd-restore-geometry attribute
  const attrCase = makeCollapsedUpdateHarness({
    tileW: 96, tileH: 96, restoreW: 800, restoreH: 600, recW: 460, recH: 320, restoreAttrOnly: true,
  });
  const saved = JSON.parse(attrCase.card.getAttribute('data-egd-restore-geometry'));
  assert.equal(saved.width, '800px');
  assert.equal(saved.height, '600px');
});

test('CE-1D: runWidgetPostPlacementSelfAudit skips collapsed widgets', () => {
  const auditFnSrc = extractBalancedBlock(surfaceSource, 'const runWidgetPostPlacementSelfAudit = (');
  let called = false;
  const runAudit = new Function('isCardFullscreen', 'skipAutoAudit', 'VisualAudit', `${auditFnSrc}; return runWidgetPostPlacementSelfAudit;`)(
    () => false,
    false,
    {
      extractVisualElementInventory: () => { called = true; return []; },
      auditVisualRegionGeometry: () => { called = true; return { ok: true }; },
    },
  );
  const res = runAudit({ isConnected: true, classList: { contains: (c) => c === 'egd-card-collapsed' } }, false);
  assert.equal(called, false);
  assert.deepEqual(res, { selfAudit: null, autoRepaired: false });
});

test('Blocker-3 / CE-3: openVerifiedRunReview returns unavailable for non-delete row with only a relative path instead of fake deletionsOnly:true', async (t) => {
  const temp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'egd-ce3-')));
  t.after(async () => { await fsp.rm(temp, { recursive: true, force: true }); });
  const rootDir = path.join(temp, 'proj');
  await fsp.mkdir(rootDir);
  const adapter = createEGDeskFileHttpAdapter({
    draftDirectory: path.join(temp, 'drafts'),
    localOwnerScope: 'ce3-local',
    resolveRootSelection: async () => rootDir,
  });
  await adapter.dispatch({ method: 'POST', pathname: EGDESK_FILE_ENDPOINTS.attachProject, body: { boardId: 'b1', selectionId: 'p1' }, ownerScope: 'ce3-local' });
  const ws = await adapter.resolveProjectWorkspace({ ownerScope: 'ce3-local', boardId: 'b1' });
  const originRes = await adapter.resolveRunProjectOrigin({
    ownerScope: 'ce3-local',
    origin: { project: { projectId: ws.projectId, source: 'board', boardId: ws.boardId, roomId: ws.roomId, fileOwnerScope: 'ce3-local', startCwd: ws.absolutePath, fsIdentity: ws.identity } },
  });
  const target = { conversationId: 'conv-ce3', runId: 'run-ce3', itemId: 'item-ce3' };
  const zone = createFileCardZone({
    FileCardState,
    state: { boards: { projections: {} } },
    el: () => ({}),
    allocCardSeq: () => 1,
    cloneJson: (v) => JSON.parse(JSON.stringify(v)),
    bridgeUrl: () => 'http://127.0.0.1:0',
    chatBindingNonce: () => 'nonce',
    chatInputSourceForView: () => null,
    getCodexThreadById: () => null,
    getProjectTarget: () => null,
    openChatInputPanel: () => {},
    spawnTerminalCard: () => null,
    spawnDeskWindowShell: () => ({ root: { id: 'c1', dataset: {}, style: {}, setAttribute() {}, querySelector() { return null; } }, slots: { identity: { append() {} }, actions: { appendChild() {} }, content: { append() {} } }, controls: { setCloseGuard() {} }, setCloseGuard() {}, requestClose() {} }),
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 640, height: 480 }),
    revealPlacedCanvasCard: () => {},
    focusCanvasCard: () => {},
    markAgendaDirty: () => {},
    boardNotice: () => {},
  });
  const res = await zone.openVerifiedRunReview({
    target,
    changes: [{ path: 'relative/not-absolute.txt', kind: 'update' }],
    readOrigin: async () => ({ protocolVersion: 1, ...target, ...originRes }),
    isCurrent: () => true,
  });
  assert.deepEqual(res, { status: 'unavailable' });
});

test('CE-2: findResultCardMessage fallback never returns a user message', () => {
  const userMsg = { id: 'msg-u1', role: 'user', text: 'hello' };
  const thread = { id: 't1', conversationId: 'c1', messages: [userMsg] };
  const found = findResultCardMessage([thread], { threadId: 't1', conversationId: 'c1', messageId: 'msg-u1' });
  assert.equal(found?.message, null);
});

test('CE-4A/4B: non-conflicting same-anchor card beats conflicting card under update-existing, and reordered identical topic tokens match', () => {
  // CE-4A
  const topoA = CanvasLayout.computeBoardTopography({
    cards: [
      { id: 'a1', kind: 'file', x: 40, y: 80, width: 200, height: 140, title: 'A1' },
      { id: 'a2', kind: 'file', x: 40, y: 260, width: 200, height: 140, title: 'A2' },
      { id: 'w-conflict', kind: 'widget', x: 320, y: 80, width: 280, height: 180, title: 'Sales', topic: 'sales', anchorIds: ['a1', 'a2'] },
      { id: 'w-neutral', kind: 'widget', x: 320, y: 300, width: 280, height: 180, title: 'Summary', topic: '', anchorIds: ['a1', 'a2'] },
    ],
    connectors: [
      { id: 'c1', from: 'a1', to: 'w-conflict', kind: 'causal' },
      { id: 'c2', from: 'a2', to: 'w-conflict', kind: 'causal' },
      { id: 'c3', from: 'a1', to: 'w-neutral', kind: 'causal' },
    ],
    viewport: { x: 0, y: 0, width: 1600, height: 900, zoom: 1 },
  });
  const resA = CanvasLayout.resolveContextualPlacement(topoA, {
    anchorIds: ['a1', 'a2'],
    topic: 'hiring',
    title: 'Hiring Summary',
    relation: 'update-existing',
    size: { width: 280, height: 180 },
  });
  assert.equal(resA.action, 'update-existing');
  assert.equal(resA.updateExistingCandidate?.cardId, 'w-neutral');

  // CE-4B
  const topoB = CanvasLayout.computeBoardTopography({
    cards: [
      { id: 'a1', kind: 'file', x: 40, y: 80, width: 200, height: 140, title: 'A1' },
      { id: 'w-sales', kind: 'widget', x: 320, y: 80, width: 280, height: 180, title: 'Q3 Sales Summary', topic: 'q3 sales summary', anchorIds: ['a1'] },
    ],
    connectors: [{ id: 'c1', from: 'a1', to: 'w-sales', kind: 'causal' }],
    viewport: { x: 0, y: 0, width: 1600, height: 900, zoom: 1 },
  });
  const resB = CanvasLayout.resolveContextualPlacement(topoB, {
    anchorIds: ['a1'],
    topic: 'sales q3 summary',
    title: 'Q3 Sales Summary',
    relation: 'auto',
    size: { width: 280, height: 180 },
  });
  assert.equal(resB.action, 'update-existing');
  assert.equal(resB.updateExistingCandidate?.cardId, 'w-sales');
});

test('CE-5: getTitle falls back to DOM title when _widgetRecord.title is whitespace-only', () => {
  const match = surfaceSource.match(/getTitle:\s*\(card\)\s*=>\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(match);
  const getTitle = new Function('card', match[1]);
  const card = {
    id: 'wgt-ws',
    _widgetRecord: { title: '   ' },
    querySelector: (sel) => (sel === '.egd-widget-card-title' ? { textContent: '보이는 제목' } : null),
  };
  assert.equal(getTitle(card), '보이는 제목');
});
