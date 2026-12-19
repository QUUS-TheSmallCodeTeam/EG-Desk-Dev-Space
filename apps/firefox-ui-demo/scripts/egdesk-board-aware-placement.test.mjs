import test from 'node:test';
import assert from 'node:assert/strict';
import * as Layout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

const {
  BOARD_CHROME_BAR_HEIGHT_PX,
  DEFAULT_HUD_SAFE_INSETS,
  CONTEXTUAL_PLACEMENT_GAP_PX,
  computeBoardTopography,
  resolveContextualPlacement,
  validateExplicitGeometry,
} = Layout;

function deepFreeze(value) {
  if (!value || typeof value !== 'object') return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function footprintOf(rect, chromeless = false) {
  const chrome = chromeless ? 0 : BOARD_CHROME_BAR_HEIGHT_PX;
  return { x: rect.x, y: rect.y - chrome, width: rect.width, height: rect.height + chrome };
}

function overlapArea(a, b) {
  const x = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return x > 1e-6 && y > 1e-6 ? x * y : 0;
}

function edgeDistance(a, b) {
  const dx = Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width));
  const dy = Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height));
  return Math.hypot(dx, dy);
}

function assertZeroFootprintOverlap(placedRect, cards, { chromeless = false, excludeIds = [], minGap = 0 } = {}) {
  const excluded = new Set(excludeIds);
  const placedFp = footprintOf(placedRect, chromeless);
  for (const card of cards) {
    if (excluded.has(card.id)) continue;
    const cardFp = card.footprint || footprintOf(card.rect, card.chromeless);
    const area = overlapArea(placedFp, cardFp);
    assert.equal(area, 0, `placed footprint overlapped ${card.id} by ${area}px²`);
    if (minGap > 0) {
      const dist = edgeDistance(placedFp, cardFp);
      assert.ok(dist >= minGap - 1e-6, `placed footprint too close to ${card.id}: ${dist}px < ${minGap}px`);
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Exported constants & module contract

test('exports canonical constants and preserves existing layout exports', () => {
  assert.equal(BOARD_CHROME_BAR_HEIGHT_PX, 32);
  assert.equal(CONTEXTUAL_PLACEMENT_GAP_PX, 48);
  assert.deepEqual(DEFAULT_HUD_SAFE_INSETS, { top: 64, left: 96, right: 84, bottom: 84 });
  assert.equal(Object.isFrozen(DEFAULT_HUD_SAFE_INSETS), true);
  assert.equal(typeof computeBoardTopography, 'function');
  assert.equal(typeof resolveContextualPlacement, 'function');
  assert.equal(typeof validateExplicitGeometry, 'function');
  // Preserve pre-existing exports
  assert.equal(typeof Layout.snapCanvasRect, 'function');
  assert.equal(typeof Layout.arrangeInVisibleArea, 'function');
  assert.equal(typeof Layout.placeBesideOpener, 'function');
});

// ---------------------------------------------------------------------------
// 2. computeBoardTopography normalization, footprints, axes, clusters, artifacts, viewport

test('topography: normalizes visible cards with 32px chrome bar footprint and chromeless artboard exceptions', () => {
  const topo = computeBoardTopography({
    cards: [
      { id: 'c-file', kind: 'file', title: 'src/app.mjs', rect: { x: 100, y: 120, width: 320, height: 400 } },
      { id: 'c-art', kind: 'artboard', title: 'Architecture Map', rect: { x: 480, y: 120, width: 420, height: 300 } },
      { id: 'c-widget', kind: 'diagram', variant: 'artboard', title: 'Chromeless Diagram', rect: { x: 960, y: 120, width: 300, height: 220 } },
      { id: 'c-hidden', kind: 'browser', hidden: true, rect: { x: 0, y: 0, width: 300, height: 200 } },
      { id: 'c-invisible', kind: 'chat', visible: false, rect: { x: 0, y: 0, width: 300, height: 200 } },
      { id: 'c-minimized', kind: 'memo', minimized: true, rect: { x: 0, y: 0, width: 300, height: 200 } },
      { id: 'c-file', kind: 'file', title: 'duplicate ignored', rect: { x: 999, y: 999, width: 100, height: 100 } },
    ],
  });

  assert.deepEqual(topo.cards.map(c => c.id), ['c-file', 'c-art', 'c-widget']);
  const file = topo.cards[0];
  assert.equal(file.chromeless, false);
  assert.equal(file.isArtifact, false);
  assert.deepEqual(file.rect, { x: 100, y: 120, width: 320, height: 400 });
  assert.deepEqual(file.footprint, { x: 100, y: 88, width: 320, height: 432 });

  const art = topo.cards[1];
  assert.equal(art.chromeless, true);
  assert.equal(art.isArtifact, true);
  assert.deepEqual(art.footprint, { x: 480, y: 120, width: 420, height: 300 });

  const diagramArtboard = topo.cards[2];
  assert.equal(diagramArtboard.chromeless, true);
  assert.equal(diagramArtboard.isArtifact, true);

  assert.deepEqual(topo.boardBounds, { x: 100, y: 88, width: 1160, height: 432 });
  assert.equal(topo.dominantAxis, 'horizontal');
  assert.deepEqual(topo.existingArtifacts.map(a => a.cardId), ['c-art', 'c-widget']);
});

test('topography: clusters group by Entity Frame membership, proximity <= 120px, and connectors', () => {
  const topo = computeBoardTopography({
    cards: [
      { id: 'a1', kind: 'file', rect: { x: 100, y: 100, width: 200, height: 200 } },
      { id: 'a2', kind: 'chat', rect: { x: 410, y: 100, width: 200, height: 200 } }, // 110px gap <= 120px
      { id: 'b1', kind: 'browser', rect: { x: 1200, y: 100, width: 200, height: 200 } },
      { id: 'b2', kind: 'terminal', rect: { x: 1600, y: 100, width: 200, height: 200 } }, // 200px apart, united by frame
      { id: 'c1', kind: 'memo', rect: { x: 100, y: 900, width: 200, height: 180 } },
      { id: 'c2', kind: 'widget', rect: { x: 600, y: 900, width: 200, height: 180 } }, // 300px apart, united by connector
      { id: 'solo', kind: 'browser', rect: { x: 2400, y: 1400, width: 240, height: 200 } },
    ],
    frames: [
      { id: 'frame-b', title: 'Frame B', rect: { x: 1160, y: 40, width: 680, height: 300 }, memberIds: ['b1', 'b2'] },
    ],
    connectors: [
      { id: 'conn-1', from: { kind: 'card', id: 'c1' }, to: { kind: 'card', id: 'c2' }, kind: 'flow' },
    ],
  });

  assert.equal(topo.clusters.length, 4);
  const groups = topo.clusters.map(cl => cl.cardIds);
  assert.deepEqual(groups, [
    ['a1', 'a2'],
    ['b1', 'b2'],
    ['c1', 'c2'],
    ['solo'],
  ]);
  const widgetArt = topo.existingArtifacts.find(a => a.cardId === 'c2');
  assert.ok(widgetArt);
  assert.deepEqual(widgetArt.anchorIds, ['c1'], 'connector endpoints populate artifact connected anchorIds');
});

test('topography: infers dominantAxis from card spread and connector directions', () => {
  const vertical = computeBoardTopography({
    cards: [
      { id: 'v1', rect: { x: 100, y: 100, width: 500, height: 180 } },
      { id: 'v2', rect: { x: 100, y: 380, width: 500, height: 180 } },
      { id: 'v3', rect: { x: 100, y: 660, width: 500, height: 180 } },
    ],
  });
  assert.equal(vertical.dominantAxis, 'vertical');

  const gridHorizontalFlow = computeBoardTopography({
    cards: [
      { id: 'g1', rect: { x: 0, y: 0, width: 300, height: 240 } },
      { id: 'g2', rect: { x: 380, y: 0, width: 300, height: 240 } },
      { id: 'g3', rect: { x: 0, y: 340, width: 300, height: 240 } },
      { id: 'g4', rect: { x: 380, y: 340, width: 300, height: 240 } },
    ],
    connectors: [
      { fromId: 'g1', toId: 'g2' },
      { fromId: 'g3', toId: 'g4' },
    ],
  });
  assert.equal(gridHorizontalFlow.dominantAxis, 'horizontal');

  const balanced = computeBoardTopography({
    cards: [
      { id: 's1', rect: { x: 0, y: 0, width: 300, height: 300 } },
      { id: 's2', rect: { x: 400, y: 0, width: 300, height: 300 } },
      { id: 's3', rect: { x: 0, y: 400, width: 300, height: 300 } },
      { id: 's4', rect: { x: 400, y: 400, width: 300, height: 300 } },
    ],
  });
  assert.equal(balanced.dominantAxis, 'balanced');
});

test('topography: projects viewportWorldSafeRect across pan and zoom levels', () => {
  const t1 = computeBoardTopography({
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  assert.deepEqual(t1.viewportWorldSafeRect, { x: 96, y: 64, width: 1260, height: 752 });

  const tHalf = computeBoardTopography({
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: -200, y: -100 }, zoom: 0.5 },
  });
  assert.deepEqual(tHalf.viewportWorldSafeRect, { x: 592, y: 328, width: 2520, height: 1504 });

  const tZoomIn = computeBoardTopography({
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 96, y: 64 }, zoom: 1.5 },
  });
  assert.deepEqual(tZoomIn.viewportWorldSafeRect, { x: 0, y: 0, width: 840, height: 501.33 });
});

// ---------------------------------------------------------------------------
// 3. Empty board placement inside HUD safe viewport

test('empty board: places card centered inside HUD safe viewport with 32px chrome bar clearance', () => {
  const topo = computeBoardTopography({
    cards: [],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  assert.equal(topo.boardBounds, null);
  assert.equal(topo.dominantAxis, 'balanced');

  const placed = resolveContextualPlacement(topo, {
    title: '첫 브리핑 카드',
    size: { width: 480, height: 300 },
  });
  assert.equal(placed.action, 'place');
  assert.equal(placed.strategy, 'empty-board-center');
  assert.equal(placed.overlapPx2, 0);
  assert.equal(placed.viewportFitRatio, 1);
  assert.deepEqual(placed.anchorIdsResolved, []);
  assert.equal(placed.updateExistingCandidate, null);

  // Verify footprint (including 32px chrome bar) fits strictly inside safe area (96..1356, 64..816)
  const fp = footprintOf(placed.geometry, false);
  assert.ok(fp.x >= 96 && fp.x + fp.width <= 1356);
  assert.ok(fp.y >= 64 && fp.y + fp.height <= 816);
  const check = validateExplicitGeometry(topo, placed.geometry);
  assert.deepEqual(check, { ok: true, collisions: [], hudOverlapPx2: 0, repairSuggestion: null });

  // Chromeless artboard centers without extra 32px vertical offset
  const artboard = resolveContextualPlacement(topo, {
    kind: 'artboard',
    size: { width: 480, height: 300 },
  });
  assert.equal(artboard.geometry.y, placed.geometry.y - 16);
  assert.equal(artboard.viewportFitRatio, 1);

  // Empty board without viewport uses safe origin fallback
  const noVpTopo = computeBoardTopography({ cards: [] });
  const noVpPlaced = resolveContextualPlacement(noVpTopo, { size: { width: 400, height: 240 } });
  assert.equal(noVpPlaced.strategy, 'empty-board-origin');
  assert.equal(noVpPlaced.viewportFitRatio, null);
  assert.equal(noVpPlaced.geometry.x, DEFAULT_HUD_SAFE_INSETS.left);
  assert.equal(noVpPlaced.geometry.y, DEFAULT_HUD_SAFE_INSETS.top + BOARD_CHROME_BAR_HEIGHT_PX);
});

// ---------------------------------------------------------------------------
// 4. Real 6-card Dev-Space topology

function buildDevSpaceBoard({ rightFlankOpen = true } = {}) {
  const cards = [
    {
      id: 'card-dev-files',
      kind: 'file',
      title: 'EG-Desk-Dev-Space Files',
      rect: { x: 120, y: 120, width: 300, height: 380 },
    },
    {
      id: 'card-dev-chat',
      kind: 'chat',
      title: '이지데스크 개발 대화',
      active: true,
      rect: { x: 468, y: 120, width: 340, height: 380 },
    },
    {
      id: 'widget-dev-shared-model',
      kind: 'widget',
      title: 'Shared Domain Model',
      topic: 'shared-model',
      anchorIds: ['card-dev-files', 'card-dev-chat'],
      rect: rightFlankOpen
        ? { x: 120, y: 580, width: 340, height: 200 }
        : { x: 856, y: 120, width: 360, height: 200 },
    },
    {
      id: 'card-dev-browser',
      kind: 'browser',
      title: 'Local Docs Preview',
      rect: rightFlankOpen
        ? { x: 508, y: 580, width: 340, height: 200 }
        : { x: 856, y: 400, width: 360, height: 200 },
    },
    {
      id: 'card-dev-terminal',
      kind: 'terminal',
      title: 'Test Runner Terminal',
      rect: rightFlankOpen
        ? { x: 896, y: 580, width: 360, height: 200 }
        : { x: 120, y: 580, width: 320, height: 200 },
    },
    {
      id: 'memo-dev-notes',
      kind: 'memo',
      title: '릴리즈 체크리스트 메모',
      topic: 'release-checklist',
      rect: rightFlankOpen
        ? { x: 1304, y: 580, width: 300, height: 200 }
        : { x: 488, y: 580, width: 320, height: 200 },
    },
  ];
  const connectors = [
    { id: 'c1', from: { kind: 'card', id: 'card-dev-files' }, to: { kind: 'card', id: 'card-dev-chat' }, kind: 'reference' },
    { id: 'c2', from: { kind: 'card', id: 'card-dev-chat' }, to: { kind: 'card', id: 'widget-dev-shared-model' }, kind: 'deliverable' },
  ];
  return { cards, connectors };
}

test('Dev-Space 6-card topology: places new explanation right beside card-dev-files + card-dev-chat with 0px² overlap and 32px chrome clearance', () => {
  const { cards, connectors } = buildDevSpaceBoard({ rightFlankOpen: true });
  const originalSnapshot = JSON.stringify(cards);
  deepFreeze(cards);
  deepFreeze(connectors);

  const topo = computeBoardTopography({
    cards,
    connectors,
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });

  const placed = resolveContextualPlacement(topo, {
    anchorIds: ['card-dev-files', 'card-dev-chat'],
    title: '컨텍스트 배치 엔진 설명',
    topic: 'contextual-placement-engine',
    relation: 'explain-beside',
    size: { width: 420, height: 280 },
  });

  assert.equal(placed.action, 'place', 'different topic must place a new explanation, not overwrite Shared Domain Model');
  assert.equal(placed.strategy, 'beside-right');
  assert.equal(placed.overlapPx2, 0);
  assert.equal(placed.viewportFitRatio, 1);
  assert.deepEqual(placed.anchorIdsResolved, ['card-dev-files', 'card-dev-chat']);
  assert.equal(placed.geometry.x, 468 + 340 + CONTEXTUAL_PLACEMENT_GAP_PX);
  assert.equal(placed.geometry.y, 120);
  assert.ok(placed.candidates.length >= 1 && placed.candidates.length <= 5);
  assert.equal(placed.updateExistingCandidate?.cardId, 'widget-dev-shared-model',
    'still surfaces advisory updateExistingCandidate because anchors match');

  // Verify 0px² overlap & 48px gap against all 6 cards including 32px chrome bars
  assertZeroFootprintOverlap(placed.geometry, topo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });
  assert.equal(validateExplicitGeometry(topo, placed.geometry).ok, true);
  // Desk 경험 #1: zero mutation of existing cards
  assert.equal(JSON.stringify(cards), originalSnapshot);
});

test('Dev-Space 6-card topology (crowded immediate flanks): routes cleanly to cluster flank without wedging or overlapping', () => {
  const { cards, connectors } = buildDevSpaceBoard({ rightFlankOpen: false });
  const topo = computeBoardTopography({
    cards,
    connectors,
    viewport: { width: 1800, height: 1080 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });

  const placed = resolveContextualPlacement(topo, {
    anchorIds: ['card-dev-files', 'card-dev-chat'],
    title: 'API 라우팅 도식',
    topic: 'api-routing',
    relation: 'explain-beside',
    size: { width: 400, height: 240 },
  });

  assert.equal(placed.action, 'place');
  assert.equal(placed.overlapPx2, 0);
  assert.ok(['cluster-flank-right', 'cluster-flank-below', 'beside-right', 'spiral-open-pocket'].includes(placed.strategy));
  assertZeroFootprintOverlap(placed.geometry, topo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });
  assert.equal(validateExplicitGeometry(topo, placed.geometry).ok, true);
});

// ---------------------------------------------------------------------------
// 5. Anti-Duplication / Update-in-place detection

test('update-in-place: re-reporting same topic + anchor returns action update-existing with existing card geometry', () => {
  const { cards, connectors } = buildDevSpaceBoard({ rightFlankOpen: true });
  const topo = computeBoardTopography({
    cards,
    connectors,
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });

  const res = resolveContextualPlacement(topo, {
    anchorIds: ['card-dev-files', 'card-dev-chat'],
    topic: 'shared-model',
    title: 'Shared Domain Model v2',
    relation: 'auto',
    size: { width: 420, height: 240 },
  });

  assert.equal(res.action, 'update-existing');
  assert.equal(res.strategy, 'update-existing');
  assert.equal(res.overlapPx2, 0);
  assert.deepEqual(res.geometry, { x: 120, y: 580, width: 340, height: 200 });
  assert.equal(res.updateExistingCandidate?.cardId, 'widget-dev-shared-model');
  assert.equal(res.updateExistingCandidate?.reason, 'topic-and-anchor-match');
  assert.ok(res.updateExistingCandidate.matchScore >= 0.9);

  // Korean NFC vs NFD title match triggers update-existing when relation === 'update-existing'
  const nfdTitle = '릴리즈 체크리스트 메모'.normalize('NFD');
  const koUpdate = resolveContextualPlacement(topo, {
    title: nfdTitle,
    relation: 'update-existing',
    size: { width: 320, height: 200 },
  });
  assert.equal(koUpdate.action, 'update-existing');
  assert.equal(koUpdate.updateExistingCandidate?.cardId, 'memo-dev-notes');
  assert.deepEqual(koUpdate.geometry, { x: 1304, y: 580, width: 300, height: 200 });

  // Negative control: extend-flow bypasses update-existing even for identical topic + anchor
  const extended = resolveContextualPlacement(topo, {
    anchorIds: ['card-dev-files', 'card-dev-chat'],
    topic: 'shared-model',
    title: 'Shared Domain Model',
    relation: 'extend-flow',
    size: { width: 420, height: 240 },
  });
  assert.equal(extended.action, 'place');
  assert.equal(extended.updateExistingCandidate, null);
  assertZeroFootprintOverlap(extended.geometry, topo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });

  // Fallback when relation === 'update-existing' finds no matching artifact
  const noMatch = resolveContextualPlacement(topo, {
    title: '완전히 새로운 주제 XYZ',
    topic: 'completely-unmatched-topic',
    relation: 'update-existing',
    size: { width: 360, height: 220 },
  });
  assert.equal(noMatch.action, 'place');
  assert.equal(noMatch.updateExistingCandidate, null);
  assert.ok(noMatch.warnings.includes('no-matching-artifact-for-update'));
  assertZeroFootprintOverlap(noMatch.geometry, topo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });
});

// ---------------------------------------------------------------------------
// 6. Relation & flow direction semantics

test('relation semantics: extend-flow continues connector direction (vertical vs horizontal) and falls back to active cluster', () => {
  const verticalTopo = computeBoardTopography({
    cards: [
      { id: 'step-1', kind: 'file', rect: { x: 200, y: 120, width: 340, height: 180 } },
      { id: 'step-2', kind: 'chat', rect: { x: 200, y: 380, width: 340, height: 180 } },
    ],
    connectors: [{ fromId: 'step-1', toId: 'step-2', kind: 'flow' }],
    viewport: { width: 1440, height: 1100 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });

  const nextVert = resolveContextualPlacement(verticalTopo, {
    anchorIds: ['step-2'],
    relation: 'extend-flow',
    size: { width: 340, height: 180 },
  });
  assert.equal(nextVert.strategy, 'below-aligned');
  assert.equal(nextVert.geometry.x, 200);
  assert.equal(nextVert.geometry.y, 380 + 180 + CONTEXTUAL_PLACEMENT_GAP_PX + BOARD_CHROME_BAR_HEIGHT_PX);
  assertZeroFootprintOverlap(nextVert.geometry, verticalTopo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });

  // Active cluster fallback when anchorIds omitted
  const twoClusterTopo = computeBoardTopography({
    cards: [
      { id: 'idle-1', kind: 'browser', rect: { x: 100, y: 100, width: 260, height: 200 } },
      { id: 'active-1', kind: 'chat', active: true, rect: { x: 100, y: 600, width: 260, height: 200 } },
    ],
    viewport: { width: 1440, height: 1000 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const byActive = resolveContextualPlacement(twoClusterTopo, { size: { width: 300, height: 200 } });
  assert.deepEqual(byActive.anchorIdsResolved, ['active-1']);
  assert.equal(byActive.geometry.y, 600);
  assertZeroFootprintOverlap(byActive.geometry, twoClusterTopo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });
});

// ---------------------------------------------------------------------------
// 7. Dense 12-card packed board spiral fallback & sequential placement stress

test('dense 12-card packed board: spiral fallback guarantees 0px² overlap near inner anchor without stranding', () => {
  // 4x3 tightly packed grid (12 cards) plus 4 outer perimeter guards blocking immediate cluster flanks
  const cards = [];
  const colPitch = 340 + 48; // 388
  const rowPitch = 200 + 32 + 48; // 280
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      cards.push({
        id: `grid-${row}-${col}`,
        kind: (row + col) % 2 === 0 ? 'file' : 'browser',
        title: `Card ${row}-${col}`,
        rect: { x: 120 + col * colPitch, y: 120 + row * rowPitch, width: 340, height: 200 },
      });
    }
  }
  const initialSnapshot = JSON.stringify(cards);
  deepFreeze(cards);

  const topo = computeBoardTopography({
    cards,
    viewport: { width: 1920, height: 1200 },
    camera: { pan: { x: 0, y: 0 }, zoom: 0.75 },
  });

  // Anchor is completely boxed in on all 4 immediate sides
  const placed = resolveContextualPlacement(topo, {
    anchorIds: ['grid-1-1'],
    relation: 'explain-beside',
    size: { width: 340, height: 200 },
  });

  assert.equal(placed.action, 'place');
  assert.equal(placed.overlapPx2, 0);
  assertZeroFootprintOverlap(placed.geometry, topo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });
  assert.equal(validateExplicitGeometry(topo, placed.geometry).ok, true);

  // Must remain reasonably close to the anchor cluster (never stranded 2000px off-screen)
  const anchorFp = topo.cards.find(c => c.id === 'grid-1-1').footprint;
  const dist = edgeDistance(footprintOf(placed.geometry), anchorFp);
  assert.ok(dist < 1200, `placed card should stay near cluster, got edge distance ${dist}px`);
  assert.equal(JSON.stringify(cards), initialSnapshot);

  // Force pure spiral-open-pocket by placing separate-cluster perimeter guards (>120px away)
  // that directly block all 4 cluster-flank-* pockets of the 12-card cluster.
  const clusterRight = 120 + 3 * colPitch + 340;
  const clusterBottom = 120 + 2 * rowPitch + 200;
  const clusterTopFp = 120 - BOARD_CHROME_BAR_HEIGHT_PX;
  const fortified = [
    ...cards.map(c => ({ ...c, rect: { ...c.rect } })),
    { id: 'wall-r', kind: 'browser', rect: { x: clusterRight + 160, y: 120, width: 340, height: 760 } },
    { id: 'wall-l', kind: 'browser', rect: { x: 120 - 160 - 340, y: 120, width: 340, height: 760 } },
    { id: 'wall-b', kind: 'browser', rect: { x: 120, y: clusterBottom + 160 + BOARD_CHROME_BAR_HEIGHT_PX, width: 1500, height: 220 } },
    { id: 'wall-t', kind: 'browser', rect: { x: 120, y: clusterTopFp - 160 - 200, width: 1500, height: 200 } },
  ];
  const fortifiedTopo = computeBoardTopography({ cards: fortified });
  assert.equal(fortifiedTopo.clusters.length, 5, 'perimeter guards remain separate clusters (>120px)');
  const spiralRes = resolveContextualPlacement(fortifiedTopo, {
    anchorIds: ['grid-1-1'],
    size: { width: 340, height: 200 },
  });
  assert.equal(spiralRes.action, 'place');
  assert.equal(spiralRes.strategy, 'spiral-open-pocket');
  assert.equal(spiralRes.overlapPx2, 0);
  assertZeroFootprintOverlap(spiralRes.geometry, fortifiedTopo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });
});

test('sequential placement stress: 6 successive contextual placements onto 12-card board maintain 0px² pairwise overlap and never move originals', () => {
  const cards = [];
  for (let i = 0; i < 12; i += 1) {
    cards.push({
      id: `orig-${i}`,
      kind: 'file',
      rect: { x: 120 + (i % 4) * 380, y: 120 + Math.floor(i / 4) * 280, width: 320, height: 190 },
    });
  }
  const origCoords = cards.map(c => ({ id: c.id, rect: { ...c.rect } }));
  let currentCards = cards.map(c => ({ ...c, rect: { ...c.rect } }));

  for (let step = 0; step < 6; step += 1) {
    const topo = computeBoardTopography({
      cards: currentCards,
      viewport: { width: 1600, height: 1000 },
      camera: { pan: { x: 0, y: 0 }, zoom: 0.7 },
    });
    const res = resolveContextualPlacement(topo, {
      anchorIds: [`orig-${step % 6}`],
      title: `Briefing Artifact #${step}`,
      topic: `topic-unique-${step}`,
      size: { width: 360, height: 210 },
    });
    assert.equal(res.action, 'place');
    assert.equal(res.overlapPx2, 0);
    assertZeroFootprintOverlap(res.geometry, topo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });
    currentCards = [
      ...currentCards,
      { id: `new-${step}`, kind: 'widget', title: `Briefing Artifact #${step}`, topic: `topic-unique-${step}`, rect: res.geometry },
    ];
  }

  // Pairwise 0px² check across all 18 footprints (including 32px chrome bars)
  for (let i = 0; i < currentCards.length; i += 1) {
    for (let j = i + 1; j < currentCards.length; j += 1) {
      const ov = overlapArea(footprintOf(currentCards[i].rect), footprintOf(currentCards[j].rect));
      assert.equal(ov, 0, `${currentCards[i].id} and ${currentCards[j].id} overlapped by ${ov}px²`);
    }
  }
  // Original 12 cards untouched
  for (const orig of origCoords) {
    assert.deepEqual(currentCards.find(c => c.id === orig.id).rect, orig.rect);
  }
});

// ---------------------------------------------------------------------------
// 8. Viewport & zoom matrix (640x720 narrow, 1440x900 wide, 0.5x, 1.5x)

test('viewport & zoom matrix: adapts cleanly across narrow 640x720, wide 1440x900, 0.5x and 1.5x zoom', () => {
  // Narrow 640x720: safe rect = { x: 96, y: 64, width: 460, height: 572 }
  const narrowTopo = computeBoardTopography({
    cards: [{ id: 'narrow-anchor', kind: 'chat', rect: { x: 110, y: 110, width: 420, height: 200 } }],
    viewport: { width: 640, height: 720 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const narrowPlaced = resolveContextualPlacement(narrowTopo, {
    anchorIds: ['narrow-anchor'],
    size: { width: 420, height: 200 },
  });
  assert.equal(narrowPlaced.strategy, 'below-aligned', 'narrow viewport stacks below instead of overflowing off right edge');
  assert.equal(narrowPlaced.viewportFitRatio, 1);
  assert.equal(narrowPlaced.overlapPx2, 0);
  assert.equal(validateExplicitGeometry(narrowTopo, narrowPlaced.geometry).ok, true);

  // Wide 1440x900 with anchor near right edge -> flips to beside-left inside safe viewport
  const rightEdgeTopo = computeBoardTopography({
    cards: [{ id: 'right-anchor', kind: 'browser', rect: { x: 960, y: 120, width: 360, height: 260 } }],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const flipped = resolveContextualPlacement(rightEdgeTopo, {
    anchorIds: ['right-anchor'],
    size: { width: 380, height: 240 },
  });
  assert.ok(['beside-left', 'below-aligned'].includes(flipped.strategy));
  assert.equal(flipped.viewportFitRatio, 1);
  assert.equal(validateExplicitGeometry(rightEdgeTopo, flipped.geometry).ok, true);

  // Zoomed out 0.5x with pan: wide artifact fits beside anchor inside expanded world safe rect
  const zoomOutTopo = computeBoardTopography({
    cards: [{ id: 'z-anchor', kind: 'file', rect: { x: 650, y: 400, width: 500, height: 320 } }],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: -200, y: -100 }, zoom: 0.5 },
  });
  const zoomOutPlaced = resolveContextualPlacement(zoomOutTopo, {
    anchorIds: ['z-anchor'],
    size: { width: 640, height: 320 },
  });
  assert.equal(zoomOutPlaced.strategy, 'beside-right');
  assert.equal(zoomOutPlaced.viewportFitRatio, 1);
  assert.equal(validateExplicitGeometry(zoomOutTopo, zoomOutPlaced.geometry).ok, true);

  // Zoomed in 1.5x: compact world safe rect (840 x 501.33) keeps new card visible & HUD-free
  const zoomInTopo = computeBoardTopography({
    cards: [{ id: 'zi-anchor', kind: 'chat', rect: { x: 40, y: 60, width: 340, height: 200 } }],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 96, y: 64 }, zoom: 1.5 },
  });
  const zoomInPlaced = resolveContextualPlacement(zoomInTopo, {
    anchorIds: ['zi-anchor'],
    size: { width: 360, height: 200 },
  });
  assert.equal(zoomInPlaced.viewportFitRatio, 1);
  assert.equal(zoomInPlaced.overlapPx2, 0);
  assert.equal(validateExplicitGeometry(zoomInTopo, zoomInPlaced.geometry).ok, true);

  // preferViewportVisible: false stays right beside an offscreen anchor
  const offscreenTopo = computeBoardTopography({
    cards: [{ id: 'far-card', kind: 'file', rect: { x: 3000, y: 2000, width: 320, height: 240 } }],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const offscreenPlaced = resolveContextualPlacement(offscreenTopo, {
    anchorIds: ['far-card'],
    preferViewportVisible: false,
    size: { width: 320, height: 240 },
  });
  assert.equal(offscreenPlaced.strategy, 'beside-right');
  assert.equal(offscreenPlaced.geometry.x, 3000 + 320 + CONTEXTUAL_PLACEMENT_GAP_PX);
  assert.equal(offscreenPlaced.viewportFitRatio, 0);
});

// ---------------------------------------------------------------------------
// 9. Entity Frame boundary avoidance

test('Entity Frame cleanliness: avoids unrelated Entity Frames and never straddles anchor frame border', () => {
  // Unrelated Entity Frame directly to the right of anchor
  const unrelatedTopo = computeBoardTopography({
    cards: [
      { id: 'src-card', kind: 'file', rect: { x: 120, y: 120, width: 320, height: 220 } },
      { id: 'other-card', kind: 'browser', frameId: 'frame-unrelated', rect: { x: 860, y: 140, width: 260, height: 200 } },
    ],
    frames: [
      { id: 'frame-unrelated', title: 'Other Project', rect: { x: 480, y: 60, width: 680, height: 340 }, memberIds: ['other-card'] },
    ],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const avoided = resolveContextualPlacement(unrelatedTopo, {
    anchorIds: ['src-card'],
    size: { width: 340, height: 200 },
  });
  assert.equal(avoided.overlapPx2, 0);
  assert.equal(overlapArea(footprintOf(avoided.geometry), unrelatedTopo.frames[0].rect), 0,
    'placed card must not intrude into or straddle unrelated Entity Frame');

  // Anchor's own Entity Frame border would be straddled by beside-right -> chooses clean outside flank
  const straddleTopo = computeBoardTopography({
    cards: [
      { id: 'member-1', kind: 'chat', frameId: 'frame-own', rect: { x: 120, y: 120, width: 320, height: 220 } },
    ],
    frames: [
      { id: 'frame-own', title: 'Own Frame', rect: { x: 96, y: 68, width: 520, height: 300 }, memberIds: ['member-1'] },
    ],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const cleanOwn = resolveContextualPlacement(straddleTopo, {
    anchorIds: ['member-1'],
    relation: 'explain-beside',
    size: { width: 380, height: 220 },
  });
  const ownFp = footprintOf(cleanOwn.geometry);
  const ownFrame = straddleTopo.frames[0].rect;
  const ov = overlapArea(ownFp, ownFrame);
  const fpArea = ownFp.width * ownFp.height;
  assert.ok(ov === 0 || Math.abs(ov - fpArea) < 1e-3,
    `candidate must either sit cleanly outside or fully inside own frame, not straddle (overlap=${ov}/${fpArea})`);
  assertZeroFootprintOverlap(cleanOwn.geometry, straddleTopo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });
});

// ---------------------------------------------------------------------------
// 10. validateExplicitGeometry: body collisions, 32px chrome bar traps, HUD overlap, round-trip repair

test('validateExplicitGeometry: catches body overlap, 32px chrome-bar-only overlap, and HUD overlap, and provides 0-overlap repairSuggestion', () => {
  const topo = computeBoardTopography({
    cards: [
      { id: 'card-a', kind: 'file', rect: { x: 200, y: 200, width: 400, height: 240 } },
    ],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });

  // 1) Direct body overlap
  const direct = validateExplicitGeometry(topo, { x: 300, y: 250, width: 400, height: 240 });
  assert.equal(direct.ok, false);
  assert.equal(direct.collisions.length, 1);
  assert.equal(direct.collisions[0].cardId, 'card-a');
  assert.ok(direct.collisions[0].overlapPx2 > 0);
  assert.ok(direct.repairSuggestion);
  assert.equal(direct.repairSuggestion.action, 'place');
  assert.equal(direct.repairSuggestion.overlapPx2, 0);
  assert.equal(validateExplicitGeometry(topo, direct.repairSuggestion.geometry).ok, true,
    'round-trip validation of repairSuggestion must succeed');

  // 2) Negative control: 0px² body overlap, BUT new card's 32px chrome bar collides with card-a's bottom!
  const chromeBelow = validateExplicitGeometry(topo, { x: 200, y: 440, width: 400, height: 200 });
  assert.equal(chromeBelow.ok, false);
  assert.deepEqual(chromeBelow.collisions, [{ cardId: 'card-a', overlapPx2: 400 * BOARD_CHROME_BAR_HEIGHT_PX }]);
  assert.ok(chromeBelow.repairSuggestion);
  assert.equal(validateExplicitGeometry(topo, chromeBelow.repairSuggestion.geometry).ok, true);

  // Chromeless artboard at the exact same flush position has 0px² overlap
  const chromelessBelow = validateExplicitGeometry(topo, { x: 200, y: 440, width: 400, height: 200 }, { chromeless: true });
  assert.equal(chromelessBelow.ok, true);
  assert.deepEqual(chromelessBelow.collisions, []);
  assert.equal(chromelessBelow.repairSuggestion, null);

  // 3) Negative control: card above card-a has 0px² body overlap, BUT clips 12px of card-a's 32px chrome bar!
  // card-a footprint top = 200 - 32 = 168. Placing body y = -20, height = 200 -> bottom = 180 -> 12px chrome bar overlap.
  const chromeAbove = validateExplicitGeometry(topo, { x: 200, y: 180 - 100, width: 400, height: 100 });
  assert.equal(chromeAbove.ok, false);
  assert.deepEqual(chromeAbove.collisions, [{ cardId: 'card-a', overlapPx2: 400 * 12 }]);

  // 4) HUD overlap via 32px chrome bar reaching into top 64px HUD bar even when card body y = 80 >= 64
  const topHudClip = validateExplicitGeometry(topo, { x: 700, y: 80, width: 300, height: 200 });
  assert.equal(topHudClip.ok, false);
  assert.deepEqual(topHudClip.collisions, []);
  assert.equal(topHudClip.hudOverlapPx2, 300 * 16, 'chrome bar top 48..64 overlaps top HUD by 16px');
  assert.ok(topHudClip.repairSuggestion);
  assert.equal(validateExplicitGeometry(topo, topHudClip.repairSuggestion.geometry).ok, true);

  // 5) HUD overlap on left #egd-desk-rail (x: 20..96)
  const leftRailClip = validateExplicitGeometry(topo, { x: 20, y: 520, width: 300, height: 200 });
  assert.equal(leftRailClip.ok, false);
  assert.equal(leftRailClip.hudOverlapPx2, 76 * (200 + BOARD_CHROME_BAR_HEIGHT_PX));
  assert.equal(validateExplicitGeometry(topo, leftRailClip.repairSuggestion.geometry).ok, true);

  // 6) excludeCardIds allows validating an existing card's own geometry without self-collision
  const selfValid = validateExplicitGeometry(topo, { x: 200, y: 200, width: 400, height: 240 }, { excludeCardIds: ['card-a'] });
  assert.deepEqual(selfValid, { ok: true, collisions: [], hudOverlapPx2: 0, repairSuggestion: null });

  // 7) Invalid geometry handled gracefully without throwing
  assert.deepEqual(validateExplicitGeometry(topo, null), { ok: false, collisions: [], hudOverlapPx2: 0, repairSuggestion: null });
  assert.deepEqual(validateExplicitGeometry(topo, { x: 0, y: 0, width: -10, height: 100 }),
    { ok: false, collisions: [], hudOverlapPx2: 0, repairSuggestion: null });
});

// ---------------------------------------------------------------------------
// 11. Defensive resilience & immutability on malformed / negative-coordinate boards

test('resilience: handles negative coordinates, missing anchors, malformed inputs, and frozen inputs without mutating', () => {
  const input = deepFreeze({
    cards: [
      { id: 'neg-card', kind: 'chat', title: 'Negative Space', rect: { x: -900, y: -600, width: 360, height: 240 } },
      { id: 'bad-card', rect: { x: NaN, y: 0, width: 100, height: 100 } },
      null,
    ],
    frames: [{ id: 'bad-frame', rect: { x: 0, y: 0, width: 0, height: 0 } }],
    connectors: [{ fromId: 'neg-card', toId: 'neg-card' }, { fromId: 'neg-card', toId: 'ghost' }, null],
    viewport: { width: 1280, height: 800 },
    camera: { pan: { x: 1100, y: 760 }, zoom: 1 },
  });

  const topo = computeBoardTopography(input);
  assert.equal(topo.cards.length, 1);
  assert.equal(topo.connectors.length, 1);

  const res = resolveContextualPlacement(topo, deepFreeze({
    anchorIds: ['does-not-exist'],
    size: { width: -5, height: NaN },
  }));
  assert.equal(res.action, 'place');
  assert.equal(res.overlapPx2, 0);
  assert.ok(res.warnings.includes('anchors-not-found'));
  assert.ok(res.warnings.includes('invalid-size-defaulted'));
  assertZeroFootprintOverlap(res.geometry, topo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });
});

test('multi-collision sorting, leftward flow continuation, and raw-input tolerance', () => {
  // Multi-collision sorting descending by overlapPx2
  const multiTopo = computeBoardTopography({
    cards: [
      { id: 'left-card', kind: 'file', rect: { x: 100, y: 120, width: 300, height: 200 } },
      { id: 'right-card', kind: 'chat', rect: { x: 460, y: 120, width: 300, height: 200 } },
    ],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const spanCollision = validateExplicitGeometry(multiTopo, { x: 350, y: 120, width: 300, height: 200 });
  assert.equal(spanCollision.ok, false);
  assert.equal(spanCollision.collisions.length, 2);
  assert.equal(spanCollision.collisions[0].cardId, 'right-card', 'larger overlap sorted first');
  assert.equal(spanCollision.collisions[1].cardId, 'left-card');
  assert.ok(spanCollision.collisions[0].overlapPx2 > spanCollision.collisions[1].overlapPx2);
  assert.equal(validateExplicitGeometry(multiTopo, spanCollision.repairSuggestion.geometry).ok, true);

  // Leftward connector chain + extend-flow continues leftward
  const leftFlowTopo = computeBoardTopography({
    cards: [
      { id: 'origin', kind: 'file', rect: { x: 960, y: 160, width: 300, height: 200 } },
      { id: 'next', kind: 'chat', rect: { x: 560, y: 160, width: 300, height: 200 } },
    ],
    connectors: [{ fromId: 'origin', toId: 'next', kind: 'flow' }],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const leftNext = resolveContextualPlacement(leftFlowTopo, {
    anchorIds: ['next'],
    relation: 'extend-flow',
    size: { width: 300, height: 200 },
  });
  assert.equal(leftNext.strategy, 'beside-left');
  assert.equal(leftNext.geometry.x, 560 - CONTEXTUAL_PLACEMENT_GAP_PX - 300);
  assert.equal(leftNext.viewportFitRatio, 1);

  // Raw un-normalized object passed directly to resolveContextualPlacement / validateExplicitGeometry
  const rawRes = resolveContextualPlacement({
    cards: [{ id: 'raw-1', rect: { x: 120, y: 120, width: 300, height: 200 } }],
    viewport: { width: 1440, height: 900 },
  }, { anchorIds: ['raw-1'], size: { width: 300, height: 200 } });
  assert.equal(rawRes.action, 'place');
  assert.equal(rawRes.overlapPx2, 0);
  assert.equal(rawRes.geometry.x, 120 + 300 + CONTEXTUAL_PLACEMENT_GAP_PX);
});

test('collapsed Entity Frame anchor resolution & hard obstacle reservation prevent post-expand collisions', () => {
  const expandedBounds = { x: 100, y: 120, width: 620, height: 340 };
  const collapsedPill = { x: 100, y: 120, width: 240, height: 84 };
  const topo = computeBoardTopography({
    // Member cards of ef-core are hidden while ef-core is collapsed; only W3 is visible.
    cards: [
      { id: 'w3-peer', kind: 'widget', title: '보조 위젯', rect: { x: 100, y: 540, width: 360, height: 220 } },
    ],
    frames: [
      {
        id: 'ef-core',
        label: '핵심 분석 묶음',
        collapsed: true,
        rect: expandedBounds,
        displayRect: collapsedPill,
        cardIds: ['w1-hidden', 'w2-hidden'],
      },
    ],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });

  assert.equal(topo.frames.length, 1);
  assert.equal(topo.frames[0].collapsed, true);
  assert.deepEqual(topo.frames[0].displayRect, collapsedPill);
  assert.deepEqual(topo.frames[0].reservedRect, expandedBounds);

  // 1) Anchoring directly to the collapsed Entity Frame ID resolves cleanly without anchors-not-found
  const placed = resolveContextualPlacement(topo, {
    anchorIds: ['ef-core'],
    relation: 'explain-beside',
    size: { width: 420, height: 260 },
  });
  assert.equal(placed.action, 'place');
  assert.equal(placed.overlapPx2, 0);
  assert.ok(placed.anchorIdsResolved.includes('ef-core'), 'anchorIdsResolved must include ef-core');
  assert.ok(!placed.warnings.includes('anchors-not-found'), 'must not emit anchors-not-found for Entity Frame ID');

  // Footprint must have 0px² overlap against BOTH the collapsed pill AND the expanded bounds (future restored members!)
  const fp = footprintOf(placed.geometry);
  assert.equal(overlapArea(fp, collapsedPill), 0, '0px² overlap against collapsed frame pill');
  assert.equal(overlapArea(fp, expandedBounds), 0, '0px² overlap against expanded frame bounds so expand never collides');
  assertZeroFootprintOverlap(placed.geometry, topo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });

  // 2) Negative control: explicit geometry overlapping the collapsed frame's reserved area is rejected + repaired
  const badExplicit = validateExplicitGeometry(topo, { x: 380, y: 160, width: 300, height: 200 });
  assert.equal(badExplicit.ok, false, 'explicit geometry inside collapsed frame reserved bounds must fail');
  assert.ok(badExplicit.collisions.some((c) => c.cardId === 'ef-core'));
  assert.ok(badExplicit.repairSuggestion?.geometry);
  assert.equal(validateExplicitGeometry(topo, badExplicit.repairSuggestion.geometry).ok, true);

  // 3) Collapsed-frame-only board (0 visible cards) must NOT drop new card onto empty-board-center over the collapsed frame
  const onlyCollapsedTopo = computeBoardTopography({
    cards: [],
    frames: [
      {
        id: 'ef-solo',
        label: '단독 접힌 프레임',
        collapsed: true,
        rect: { x: 460, y: 260, width: 520, height: 320 },
        displayRect: { x: 460, y: 260, width: 240, height: 84 },
      },
    ],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const soloPlaced = resolveContextualPlacement(onlyCollapsedTopo, {
    relation: 'auto',
    size: { width: 380, height: 240 },
  });
  assert.equal(soloPlaced.overlapPx2, 0);
  assert.equal(overlapArea(footprintOf(soloPlaced.geometry), onlyCollapsedTopo.frames[0].reservedRect), 0);
});

test('Wave 38 Defect #3: Step 6a spiral fallback evaluates safe-clamped anchor-aligned pockets instead of slamming tall cards to bottom of viewport', () => {
  // Anchor H1 sits at y=120 while top HUD inset pushes safeRect.y to 108 (minY = 108 + 32 = 140).
  // Separate human Entity Frame below-right blocks immediate beside-right (x=576).
  // Previously Step 6a only clamped box.y (456 -> 289), pushing a 589px-tall widget down to y=289..878.
  const topo = computeBoardTopography({
    cards: [
      { id: 'h1-browser', kind: 'browser', rect: { x: 108, y: 120, width: 420, height: 240 } },
      { id: 'h2-memo', kind: 'memo', rect: { x: 120, y: 520, width: 268, height: 212 } },
      { id: 'h3-chart', kind: 'widget', rect: { x: 424, y: 520, width: 344, height: 212 } },
    ],
    frames: [
      {
        id: 'human-frame',
        label: '핵심 개발 진행',
        rect: { x: 96, y: 424, width: 696, height: 336 },
        cardIds: ['h2-memo', 'h3-chart'],
      },
    ],
    viewport: { width: 1600, height: 960 },
    hudInsets: { top: 108, left: 104, right: 112, bottom: 82 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });

  const decision = resolveContextualPlacement(topo, {
    anchorIds: ['h1-browser'],
    relation: 'explain-anchor',
    size: { width: 470, height: 589 },
  });

  assert.equal(decision.action, 'place');
  assert.equal(decision.overlapPx2, 0);
  assert.equal(decision.viewportFitRatio, 1);
  // Must stay top-aligned at clamped anchor y=140 (NOT slammed down to y=289!)
  assert.equal(decision.geometry.y, 140, `Expected safe-clamped anchor y=140, got y=${decision.geometry.y}`);
  assert.equal(overlapArea(footprintOf(decision.geometry), topo.frames[0].rect), 0, '0px² overlap with unrelated human Entity Frame');
  assertZeroFootprintOverlap(decision.geometry, topo.cards, { minGap: CONTEXTUAL_PLACEMENT_GAP_PX });
});
