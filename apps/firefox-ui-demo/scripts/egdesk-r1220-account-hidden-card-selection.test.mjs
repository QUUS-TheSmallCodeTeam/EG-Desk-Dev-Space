import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

function extractFn(name) {
  const sig = `  function ${name}(`;
  const start = surfaceSrc.indexOf(sig);
  assert.ok(start >= 0, `missing function ${name}`);
  const openBrace = surfaceSrc.indexOf('{', start);
  let depth = 0;
  let i = openBrace;
  for (; i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '{') depth += 1;
    else if (surfaceSrc[i] === '}') {
      depth -= 1;
      if (depth === 0) return surfaceSrc.slice(start, i + 1);
    }
  }
  assert.fail(`unclosed function ${name}`);
}

test('expandCanvasSelection and selectGroupMembers exclude frame-hidden cards when expanding a layout group', () => {
  const start = surfaceSrc.indexOf('    // --- selection follows groups ---');
  const end = surfaceSrc.indexOf('    let preservedSelection = null;', start);
  assert.ok(start >= 0 && end > start);
  const block = surfaceSrc.slice(start, end);

  const makeCard = (id, hidden) => {
    const classes = new Set();
    return {
      id,
      hidden,
      isConnected: true,
      dataset: hidden ? { egdEntityFrameHidden: 'true' } : {},
      classList: {
        add: c => classes.add(c),
        contains: c => classes.has(c),
      },
    };
  };
  const visibleY = makeCard('card-y', false);
  const hiddenX = makeCard('card-x', true);
  const nodes = { 'card-y': visibleY, 'card-x': hiddenX };
  const state = { canvasGroups: [{ id: 'g1', memberIds: ['card-x', 'card-y'] }] };

  const api = new Function(
    'state', 'document', 'mayGroup', 'CanvasLayout',
    `${block}\nreturn { selectGroupMembers, expandCanvasSelection: state.expandCanvasSelection };`,
  )(
    state,
    { getElementById: id => nodes[id] || null },
    () => true,
    { expandCanvasGroupSelection: (_groups, ids) => (ids.includes('card-y') ? ['card-y', 'card-x'] : ids) },
  );

  const expanded = api.expandCanvasSelection([visibleY]);
  assert.deepEqual(
    expanded.map(n => n.id),
    ['card-y'],
    'expandCanvasSelection must not pull frame-hidden card-x into marquee selection',
  );

  api.selectGroupMembers(visibleY);
  assert.equal(
    hiddenX.classList.contains('egd-entity-selected'),
    false,
    'selectGroupMembers must not mark frame-hidden card-x as selected',
  );
});

test('buildRailSearchCardResults excludes frame-hidden cards so top search cannot select an invisible widget', () => {
  const fnSrc = extractFn('buildRailSearchCardResults');
  const visibleCard = {
    id: 'card-visible',
    hidden: false,
    dataset: { projectionId: '' },
    classList: { contains: () => false },
    querySelector: () => null,
    _sourceRef: {},
  };
  const hiddenCard = {
    id: 'card-hidden-x',
    hidden: true,
    dataset: { projectionId: '', egdEntityFrameHidden: 'true' },
    classList: { contains: () => false },
    querySelector: () => null,
    _sourceRef: {},
  };
  const buildRailSearchCardResults = new Function(
    'document', 'state', 'cardLabelForViewportRail', 'cardSubtitleForRailSearch', 'railSearchMatches', 'SurfaceState',
    `${fnSrc}\nreturn buildRailSearchCardResults;`,
  )(
    { querySelectorAll: () => [visibleCard, hiddenCard] },
    { boards: { projections: {} }, activeEntityId: null },
    card => (card.id === 'card-hidden-x' ? '숨은위젯X' : '보이는카드'),
    () => '위젯',
    (q, fields) => !q || fields.some(f => typeof f === 'string' && f.includes(q)),
    { railSearchSectionLabel: () => '카드' },
  );

  const results = buildRailSearchCardResults('숨은위젯X');
  assert.equal(
    results.some(r => r.key === 'card:card-hidden-x'),
    false,
    'frame-hidden card must not appear in rail search card results',
  );
});

test('deleteSelectedEntities refuses to close a hidden card even if it carries egd-entity-selected', () => {
  const fnSrc = extractFn('deleteSelectedEntities');
  const closed = [];
  const hiddenCard = {
    id: 'card-hidden-x',
    hidden: true,
    dataset: { egdEntityFrameHidden: 'true' },
    classList: { contains: c => c === 'egd-canvas-card' },
    _deskWindowShell: { requestClose: () => closed.push('card-hidden-x') },
  };
  const visibleCard = {
    id: 'card-visible-y',
    hidden: false,
    dataset: {},
    classList: { contains: c => c === 'egd-canvas-card' },
    _deskWindowShell: { requestClose: () => closed.push('card-visible-y') },
  };
  const deleteSelectedEntities = new Function(
    'document', 'closeCanvasCard', 'markAgendaDirty', 'setActiveEntity',
    `${fnSrc}\nreturn deleteSelectedEntities;`,
  )(
    { querySelectorAll: () => [hiddenCard, visibleCard] },
    card => closed.push(card.id),
    () => {},
    () => {},
  );

  deleteSelectedEntities();
  assert.deepEqual(
    closed,
    ['card-visible-y'],
    'deleteSelectedEntities must skip hidden cards instead of closing them via bottom dock',
  );
});
