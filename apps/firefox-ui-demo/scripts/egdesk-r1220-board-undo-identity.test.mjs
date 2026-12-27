import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as CardMinimize from '../overlay/resources/EGDeskCardMinimize.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_SRC = fs.readFileSync(
  path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js'),
  'utf8',
);

function buildUndoIdentityHarness() {
  const atomicStart = SURFACE_SRC.indexOf('    const atomicUndoSnapshots = new Map();');
  assert.notEqual(atomicStart, -1, 'must find atomicUndoSnapshots');
  const atomicEnd = SURFACE_SRC.indexOf('    const undoLayout = () =>', atomicStart);
  assert.notEqual(atomicEnd, -1, 'must find undoLayout');
  const atomicBlock = SURFACE_SRC.slice(atomicStart, atomicEnd);

  const applyGeomStart = SURFACE_SRC.indexOf('  function applyPersistentEntityGeometry(');
  assert.notEqual(applyGeomStart, -1, 'must find applyPersistentEntityGeometry');
  const applyGeomEnd = SURFACE_SRC.indexOf('  function cardKindForPersistence(', applyGeomStart);
  assert.notEqual(applyGeomEnd, -1, 'must find cardKindForPersistence');
  const applyGeomBlock = SURFACE_SRC.slice(applyGeomStart, applyGeomEnd);

  const cards = new Map();
  const closedIds = [];
  const makeCard = (id, kind, extra = {}) => {
    const classes = new Set(['egd-canvas-card', `egd-${kind}-card`]);
    const attrs = {};
    const node = {
      id,
      kind,
      isConnected: true,
      style: { left: '100px', top: '80px', width: '460px', height: '320px', zIndex: '1' },
      dataset: {},
      classList: {
        add: (...cs) => cs.forEach(c => classes.add(c)),
        remove: (...cs) => cs.forEach(c => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, f) => (f ? classes.add(c) : classes.delete(c), !!f),
      },
      setAttribute(k, v) {
        attrs[k] = String(v);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(v);
        }
      },
      getAttribute(k) { return Object.hasOwn(attrs, k) ? attrs[k] : null; },
      removeAttribute(k) {
        delete attrs[k];
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete this.dataset[camel];
        }
      },
      querySelector() { return null; },
      ...extra,
    };
    return node;
  };

  const doc = {
    getElementById: (id) => {
      const node = cards.get(id);
      return node && node.isConnected ? node : null;
    },
  };
  let cardZ = 1;
  const state = {
    activeEntityId: null,
    canvasConnectors: { list: () => [], syncAll: () => {} },
    entityFrames: { syncAll: () => {} },
    cardChromeLayer: { syncNow: () => {} },
    cardChromeOverlays: { scheduleSync: () => {} },
    canvasDesignBar: { scheduleClearance: () => {} },
  };
  const history = CanvasLayout.createLayoutHistory();

  const readLiveRect = (id) => {
    const c = doc.getElementById(id);
    if (!c) return null;
    return {
      x: parseFloat(c.style.left) || 0,
      y: parseFloat(c.style.top) || 0,
      width: parseFloat(c.style.width) || 0,
      height: parseFloat(c.style.height) || 0,
    };
  };

  let spawnSeq = 0;
  const factory = new Function(
    'state', 'history', 'CanvasLayout', 'CardMinimize', 'document', 'cloneJson', 'cardZ',
    'readLiveRect', 'isDeskCanvasCard', 'closeCanvasCard', 'reopenSpawnUndone',
    'spawnVisualWidgetCard', 'spawnMemoCard', 'retargetRestoredEntityId',
    'spawnBrowserCard', 'registerSourceRefCard',
    'restoreShapeFromState', 'markAgendaDirty', 'refreshDeskMinimap',
    'scheduleDeskSessionSave', 'applyHistoryStep', 'isCardFullscreen',
    'repinMemoCard', 'scheduleGroupFrames',
    `
    ${applyGeomBlock}
    ${atomicBlock}
    return {
      applyPersistentEntityGeometry,
      undo: () => runHistoryStep(history.undo(readLiveRect), '되돌릴'),
      redo: () => runHistoryStep(history.redo(readLiveRect), '다시 실행할'),
      history,
    };
    `,
  );

  const api = factory(
    state, history, CanvasLayout, CardMinimize, doc, (v) => JSON.parse(JSON.stringify(v)), cardZ,
    readLiveRect,
    (node) => Boolean(node && node.isConnected && node.classList?.contains?.('egd-canvas-card')),
    (card) => {
      closedIds.push(card.id);
      card.isConnected = false;
      if (cards.get(card.id) === card) cards.delete(card.id);
    },
    () => {},
    (opts) => {
      const id = opts?.id || `egd-widget-card-${++spawnSeq}`;
      const node = makeCard(id, 'widget', { _widgetRecord: opts?.spec || null });
      cards.set(id, node);
      return node;
    },
    (opts) => {
      const id = `egd-memo-card-${++spawnSeq}`;
      const node = makeCard(id, 'memo', { _memoRecord: { text: opts?.text || '' } });
      cards.set(id, node);
      return node;
    },
    (entity, savedId) => {
      if (cards.get(entity.id) === entity) cards.delete(entity.id);
      entity.id = savedId;
      cards.set(savedId, entity);
    },
    (url) => {
      const id = `egd-browser-card-${++spawnSeq}`;
      const node = makeCard(id, 'browser', { url });
      cards.set(id, node);
      return node;
    },
    () => {},
    () => {}, () => {}, () => {},
    () => {}, () => false, () => false,
    () => {}, () => {},
  );

  return { api, state, cards, closedIds, makeCard };
}

test('Redo into an occupied card ID is rejected as stale so next Undo cannot close another existing card', () => {
  const { api, state, cards, closedIds, makeCard } = buildUndoIdentityHarness();

  // Create widget B with ID 'egd-memo-card-7' and record its creation in undo history
  const widgetB = makeCard('egd-memo-card-7', 'widget', { _widgetRecord: { widgetType: 'compare', title: 'B' } });
  cards.set(widgetB.id, widgetB);
  state.recordAtomicUndoGroup('ugrp-create-b', {
    before: { frames: null, connectors: null },
    after: {
      frames: null,
      connectors: null,
      createdCards: [{ id: widgetB.id, kind: 'widget', widget: { widgetType: 'compare', title: 'B' }, geometry: { x: 100, y: 80, width: 460, height: 320 } }],
      createdShapes: [],
    },
    movedItems: [],
  });

  // Undo removes widget B cleanly
  assert.equal(api.undo(), true);
  assert.equal(cards.has('egd-memo-card-7'), false);
  assert.deepEqual(closedIds, ['egd-memo-card-7']);

  // Another card (e.g. reopened closed memo A') now occupies 'egd-memo-card-7'
  const memoA = makeCard('egd-memo-card-7', 'memo', { _memoRecord: { id: 'memo-orig', text: '중요한 원본 메모' } });
  cards.set(memoA.id, memoA);

  // Redo of B must fail as stale (cannot recreate into occupied ID) and must NOT push B onto undo stack
  const redoOk = api.redo();
  assert.equal(redoOk, false, 'Redo into an occupied ID must fail as stale');
  assert.equal(cards.get('egd-memo-card-7'), memoA, 'existing memo A must remain untouched');

  // Subsequent Undo must NOT close memo A!
  api.undo();
  assert.equal(memoA.isConnected, true, 'next Undo must NOT close innocent occupant memo A');
  assert.equal(cards.get('egd-memo-card-7'), memoA);
});

test('Auto-ID allocation in spawnVisualWidgetCard bumps cardSeq and avoids colliding with explicit DOM IDs', () => {
  const start = SURFACE_SRC.indexOf('  function spawnVisualWidgetCard(');
  const end = SURFACE_SRC.indexOf('    const shell = spawnDeskWindowShell(', start);
  const snippet = SURFACE_SRC.slice(start, end);
  // Extract the cardId allocation logic and verify explicit numeric suffix bumps cardSeq and auto-ID checks DOM
  assert.match(snippet, /while\s*\(\s*document\.getElementById\(/, 'auto-ID generation must skip already-occupied DOM IDs');
  assert.match(snippet, /Math\.max\(\s*cardSeq/, 'explicit numeric-suffixed widget ID must advance cardSeq');
});

test('Memo and widget creation Redo preserves _placementMeta (topic and anchorIds)', () => {
  const { api, state, cards, makeCard } = buildUndoIdentityHarness();

  const memo = makeCard('egd-memo-meta-1', 'memo', {
    _memoRecord: { text: '메모 본문' },
    _placementMeta: { topic: '정산', anchorIds: ['card-anchor-1'] },
  });
  cards.set(memo.id, memo);
  state.recordAtomicUndoGroup('ugrp-memo-meta', {
    before: { frames: null, connectors: null },
    after: {
      frames: null,
      connectors: null,
      createdCards: [{
        id: memo.id,
        kind: 'memo',
        text: '메모 본문',
        geometry: { x: 200, y: 120, width: 280, height: 180 },
        placementMeta: { topic: '정산', anchorIds: ['card-anchor-1'] },
      }],
      createdShapes: [],
    },
    movedItems: [],
  });

  assert.equal(api.undo(), true);
  assert.equal(cards.has('egd-memo-meta-1'), false);
  assert.equal(api.redo(), true);

  const recreated = cards.get('egd-memo-meta-1');
  assert.ok(recreated, 'memo must be recreated on Redo');
  assert.deepEqual(recreated._placementMeta, { topic: '정산', anchorIds: ['card-anchor-1'] }, 'Redo must restore _placementMeta');

  // Also verify annotate memo creation path includes placementMeta in createdCards.push
  const memoCreateStart = SURFACE_SRC.indexOf("else if (safePayload.kind === 'memo') {");
  const memoCreateEnd = SURFACE_SRC.indexOf("else if (safePayload.kind === 'highlight'", memoCreateStart);
  const memoCreateSlice = SURFACE_SRC.slice(memoCreateStart, memoCreateEnd);
  assert.match(memoCreateSlice, /placementMeta/, 'annotate memo createdCards must include placementMeta');
});

test('Undoing a widget resize while minimized updates saved restore geometry so expanding restores size A instead of stale B', () => {
  const { api, state, cards, makeCard } = buildUndoIdentityHarness();

  // Widget starts at A (460x320) and is updated/resized in-place to B (640x480)
  const widget = makeCard('egd-widget-min-1', 'widget', {
    _widgetRecord: { widgetType: 'compare', title: 'B' },
    _renderWidgetRecord(w) { this._widgetRecord = w; },
  });
  widget.style.left = '100px';
  widget.style.top = '80px';
  widget.style.width = '640px';
  widget.style.height = '480px';
  cards.set(widget.id, widget);

  state.recordAtomicUndoGroup('ugrp-resize-min', {
    before: {
      frames: null,
      connectors: null,
      updatedWidgets: [{ id: widget.id, widget: { widgetType: 'compare', title: 'A' }, placementMeta: null }],
    },
    after: {
      frames: null,
      connectors: null,
      createdCards: [],
      createdShapes: [],
      updatedWidgets: [{ id: widget.id, widget: { widgetType: 'compare', title: 'B' }, placementMeta: null }],
    },
    movedItems: [{
      id: widget.id,
      before: { x: 100, y: 80, width: 460, height: 320 },
      after: { x: 100, y: 80, width: 640, height: 480 },
    }],
  });

  // User collapses (minimizes) the widget while at size B (640x480)
  CardMinimize.syncMinimizedCardTileDom(widget, null, { collapsed: true });
  widget.classList.add('egd-card-collapsed');
  assert.equal(widget._egdMinimizedRestoreGeometry.width, '640px');
  assert.equal(widget._egdMinimizedRestoreGeometry.height, '480px');

  // While collapsed, user runs Undo (reverts to A: 460x320)
  assert.equal(api.undo(), true);
  assert.equal(widget._widgetRecord.title, 'A');
  assert.equal(widget.style.width, '460px');
  assert.equal(widget.style.height, '320px');

  // Now user expands the minimized widget: it MUST restore A's 460x320, NOT stale B's 640x480!
  widget.classList.remove('egd-card-collapsed');
  CardMinimize.syncMinimizedCardTileDom(widget, null, { collapsed: false });
  assert.equal(widget.style.width, '460px', 'expanding after collapsed Undo must keep A width 460px');
  assert.equal(widget.style.height, '320px', 'expanding after collapsed Undo must keep A height 320px');

  // And subsequent Redo back to B must still pass geometry validation and succeed!
  assert.equal(api.redo(), true);
  assert.equal(widget._widgetRecord.title, 'B');
  assert.equal(widget.style.width, '640px');
  assert.equal(widget.style.height, '480px');
});
