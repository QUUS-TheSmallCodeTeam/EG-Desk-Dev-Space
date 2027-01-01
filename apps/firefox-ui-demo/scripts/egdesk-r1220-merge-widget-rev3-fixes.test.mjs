import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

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

function makeTopicTopo(artTopic) {
  return CanvasLayout.computeBoardTopography({
    cards: [
      { id: 'a1', kind: 'file', x: 40, y: 80, width: 200, height: 140, title: 'A1' },
      { id: 'w-existing', kind: 'widget', x: 320, y: 80, width: 280, height: 180, title: 'Summary', topic: artTopic, anchorIds: ['a1'] },
    ],
    connectors: [{ id: 'c1', from: 'a1', to: 'w-existing', kind: 'causal' }],
    viewport: { x: 0, y: 0, width: 1600, height: 900, zoom: 1 },
  });
}

test('NEW-1A/1B/1C: single-char discriminators and stopwords still trigger topic conflict while pure reordering still matches', () => {
  const conflicts = [
    ['plan 1', 'plan 2', 'auto'],
    ['option a', 'option b', 'auto'],
    ['phase 1', 'phase 2', 'update-existing'],
    ['sales for team', 'sales by team', 'auto'],
    ['plan 1 summary', 'summary plan 2', 'auto'],
  ];
  for (const [artTopic, intentTopic, relation] of conflicts) {
    const res = CanvasLayout.resolveContextualPlacement(makeTopicTopo(artTopic), {
      anchorIds: ['a1'],
      title: 'Summary',
      topic: intentTopic,
      relation,
      size: { width: 280, height: 180 },
    });
    assert.equal(res.action, 'place', `expected place for "${artTopic}" vs "${intentTopic}" (${relation})`);
  }

  // Pure word-order difference with identical full raw token bag still matches (CE-4B preserved)
  const reordered = CanvasLayout.resolveContextualPlacement(makeTopicTopo('q3 sales summary'), {
    anchorIds: ['a1'],
    title: 'Summary',
    topic: 'sales q3 summary',
    relation: 'auto',
    size: { width: 280, height: 180 },
  });
  assert.equal(reordered.action, 'update-existing');
  assert.equal(reordered.updateExistingCandidate?.cardId, 'w-existing');
});

test('NEW-2C: applyAtomicUndoGroup fallback syncs data-egd-restore-geometry attribute when CardMinimize returns false', () => {
  const fnSrc = extractBalancedBlock(surfaceSource, 'state.applyAtomicUndoGroup = (payload) => {');
  const attrs = {
    'data-egd-restore-geometry': JSON.stringify({ left: '100px', top: '100px', width: '520px', height: '360px' }),
  };
  const card = {
    id: 'wgt-1',
    isConnected: true,
    classList: { contains: (c) => c === 'egd-card-collapsed', toggle() {} },
    _egdMinimizedRestoreGeometry: { left: '100px', top: '100px', width: '520px', height: '360px' },
    _renderWidgetRecord() {},
    getAttribute: (k) => attrs[k] ?? null,
    setAttribute: (k, v) => { attrs[k] = String(v); },
  };
  const state = {
    canvasConnectors: { syncAll() {} },
    cardChromeLayer: { syncNow() {} },
    edgeContextBar: { sync() {} },
    canvasDesignBar: { scheduleClearance() {} },
  };
  const run = new Function(
    'state', 'document', 'isDeskCanvasCard', 'CardMinimize', 'syncCardMinimizedTile',
    'markAgendaDirty', 'refreshDeskMinimap', 'scheduleDeskSessionSave', 'cloneJson',
    `${fnSrc}; return state.applyAtomicUndoGroup;`,
  )(
    state,
    { getElementById: (id) => (id === 'wgt-1' ? card : null) },
    () => true,
    { syncCollapsedCardRestoreSize: () => false },
    () => {},
    () => {},
    () => {},
    () => {},
    (v) => JSON.parse(JSON.stringify(v)),
  );
  run({
    atomicUndoGroup: true,
    direction: 'undo',
    restoreWidgets: [{ id: 'wgt-1', widget: { id: 'w1', title: 'Old' }, restoreSize: { width: 300, height: 180 } }],
  });
  const saved = JSON.parse(attrs['data-egd-restore-geometry']);
  assert.equal(saved.width, '300px');
  assert.equal(saved.height, '180px');
});

test('NEW-2D: collapsed widget without saved restore geometry does not record phantom afterRestoreSize', () => {
  const updateStart = surfaceSource.indexOf("const updateCardId = placementDecision?.action === 'update-existing'");
  const updateEnd = surfaceSource.indexOf('const decisionWithId = { ...placementDecision, updateCardId: existingCard.id };', updateStart);
  const bodySlice = surfaceSource.slice(updateStart, updateEnd);
  let bal = 0;
  for (const ch of bodySlice) { if (ch === '{') bal += 1; else if (ch === '}') bal -= 1; }
  const snippet = bodySlice + '\nreturn { ok: true, undoRes };\n' + '}'.repeat(Math.max(0, bal));
  const auditFnSrc = extractBalancedBlock(surfaceSource, 'const runWidgetPostPlacementSelfAudit = (');
  let recorded = null;
  const card = {
    id: 'wgt-no-restore',
    isConnected: true,
    style: { left: '100px', top: '100px', width: '96px', height: '96px' },
    _widgetRecord: { id: 'w1', title: 'Old' },
    _egdMinimizedRestoreGeometry: null,
    classList: { contains: (c) => c === 'egd-card-collapsed', toggle() {} },
    getAttribute: () => null,
    setAttribute() {},
    _renderWidgetRecord() { return true; },
  };
  const runner = new Function(
    'placementDecision', 'document', 'isDeskCanvasCard', 'isCardHumanLocked', 'cloneJson',
    'persistentEntityGeometry', 'validated', 'chromeless', 'isCardFullscreen', 'recommendedSize',
    'liveTopography', 'layoutMod', 'applyPersistentEntityGeometry', 'VisualAudit', 'skipAutoAudit',
    'cleanIntent', 'CardMinimize', 'syncCardMinimizedTile', 'markAgendaDirty', 'state',
    'refreshDeskMinimap', 'scheduleDeskSessionSave', 'undoGroupId', 'targetCardId', 'rollbackBoardId',
    `const hand = null, agent = null, whereLaid = () => ({});\n${auditFnSrc}\n${snippet}`,
  );
  runner(
    { action: 'update-existing', updateCardId: 'wgt-no-restore' },
    { getElementById: (id) => (id === 'wgt-no-restore' ? card : null) },
    () => true,
    () => false,
    (v) => JSON.parse(JSON.stringify(v)),
    () => ({ x: 100, y: 100, width: 96, height: 96 }),
    { widget: { id: 'w1', title: 'New' } },
    false,
    () => false,
    { width: 520, height: 360 },
    null,
    CanvasLayout,
    () => {},
    undefined,
    true,
    { topic: 't1', anchorIds: [] },
    { syncCollapsedCardRestoreSize: () => false },
    () => {},
    () => {},
    { canvasConnectors: { syncAll() {} }, cardChromeLayer: { syncNow() {} }, edgeContextBar: { sync() {} }, recordAtomicUndoGroup: (id, p) => { recorded = p; return { ok: true }; } },
    () => {},
    () => {},
    'grp-nd',
    null,
    'board-1',
  );
  assert.equal(recorded.after.updatedWidgets[0].restoreSize, undefined);
});

test('NEW-4: getTitle preserves numeric _widgetRecord.title instead of falling back to card id', () => {
  const match = surfaceSource.match(/getTitle:\s*\(card\)\s*=>\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(match);
  const getTitle = new Function('card', match[1]);
  assert.equal(getTitle({ id: 'wgt-num', _widgetRecord: { title: 42 }, querySelector: () => null }), '42');
});
