import test from 'node:test';
import assert from 'node:assert/strict';

import {
  VISUAL_AUDIT_MIN_FONT_PX,
  VISUAL_AUDIT_MAX_ELEMENTS,
  extractVisualElementInventory,
  auditVisualRegionGeometry,
  isPlaceholderText,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

import {
  VISUAL_AUDIT_DECISION_LIMIT,
  VISUAL_AUDIT_MAX_JUDGED_ELEMENTS,
  buildVisualAuditDecisionRequest,
  evaluateVisualAuditDecisions,
  runTwoLayerVisualAudit,
  sanitizeVisualAuditText,
  unjudgedHints,
} from '../helper/egdesk-visual-decision-audit.mjs';

import {
  DECISION_LIMITS,
  DecisionError,
  createDecisionClient,
  validateDecisionRequest,
} from '../helper/egdesk-decision-client.mjs';

import { GEMINI_DECISION_MODEL, GEMINI_DECISIONS_ENDPOINT } from '../helper/egdesk-decision-gemini.mjs';

// ---------------------------------------------------------------------------
// Lightweight mock DOM helper (supports HTML + SVGAnimatedString + computedStyle)
// ---------------------------------------------------------------------------
function makeEl(tag, opts = {}, children = []) {
  const {
    className = '',
    svgClass = false,
    attrs = {},
    rect = null,
    text = undefined,
    scrollWidth = 0,
    clientWidth = 0,
    scrollHeight = 0,
    clientHeight = 0,
    fontSizePx = undefined,
    style = {},
    computedStyle = undefined,
    hidden = false,
    zoom = undefined,
    cardId = undefined,
  } = opts;

  const attrMap = { ...attrs };
  if (className && !Object.hasOwn(attrMap, 'class')) {
    attrMap.class = className;
  }

  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    className: svgClass ? { baseVal: className, animVal: className } : className,
    style,
    computedStyle,
    hidden,
    scrollWidth,
    clientWidth,
    scrollHeight,
    clientHeight,
    fontSizePx,
    zoom,
    cardId,
    children,
    getAttribute(name) {
      return Object.hasOwn(attrMap, name) ? String(attrMap[name]) : null;
    },
    getBoundingClientRect() {
      if (!rect) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      const left = rect.left ?? rect.x ?? 0;
      const top = rect.top ?? rect.y ?? 0;
      const width = rect.width ?? ((rect.right ?? left) - left);
      const height = rect.height ?? ((rect.bottom ?? top) - top);
      return {
        left,
        top,
        width,
        height,
        right: rect.right ?? left + width,
        bottom: rect.bottom ?? top + height,
      };
    },
    get textContent() {
      if (text !== undefined) return text;
      return children.map((c) => c.textContent || '').filter(Boolean).join(' ');
    },
  };
  return node;
}

function choiceAns(choice, confidence = 0.92, runnerUp = null, runnerProb = 0.05) {
  const probabilities = [{ value: choice, probability: confidence }];
  if (runnerUp && runnerUp !== choice) {
    probabilities.push({ value: runnerUp, probability: runnerProb });
  }
  return {
    type: 'choice',
    choice,
    confidence,
    probabilities,
  };
}

function buildPassingAnswers(req) {
  const answers = {};
  for (const q of req.questions) {
    if (q.name.endsWith('_grounded')) answers[q.name] = choiceAns('grounded', 0.93, 'unclear', 0.05);
    else if (q.name.endsWith('_value')) answers[q.name] = choiceAns('essential', 0.91, 'redundant_or_filler', 0.06);
    else if (q.name.endsWith('_form')) answers[q.name] = choiceAns('visual_fit', 0.94, 'fragmented', 0.04);
    else if (q.name === 'board_placement') answers[q.name] = choiceAns('natural_contextual', 0.9, 'misplaced_or_cramped', 0.06);
    else if (q.name === 'comprehension_3s') answers[q.name] = choiceAns('clear_3s', 0.92, 'cluttered_or_scattered', 0.05);
  }
  return answers;
}

// ===========================================================================
// LAYER A TESTS: Deterministic Leaf-Element Geometry Inspector
// ===========================================================================

test('Layer A catches SVG diagram edge-label overlapping node box and node text, and passes once fixed', () => {
  const brokenCard = makeEl(
    'section',
    { attrs: { 'data-card-id': 'card-flow-1' }, rect: { left: 0, top: 0, width: 480, height: 220 } },
    [
      makeEl('h3', { className: 'egd-vw-title', rect: { left: 16, top: 12, width: 220, height: 24 }, text: 'API Request Flow', fontSizePx: 15 }),
      makeEl('svg', { rect: { left: 16, top: 44, width: 448, height: 160 } }, [
        makeEl('g', { svgClass: true, className: 'egd-vw-node', attrs: { 'data-node-id': 'gw' }, rect: { left: 20, top: 70, width: 120, height: 56 } }, [
          makeEl('rect', { className: 'egd-widget-flow-box', svgClass: true, rect: { left: 20, top: 70, width: 120, height: 56 } }),
          makeEl('text', { svgClass: true, rect: { left: 42, top: 88, width: 76, height: 18 }, text: 'Gateway', fontSizePx: 12 }),
        ]),
        makeEl('g', { svgClass: true, className: 'egd-vw-node', attrs: { 'data-node-id': 'db' }, rect: { left: 240, top: 70, width: 120, height: 56 } }, [
          makeEl('rect', { className: 'egd-widget-flow-box', svgClass: true, rect: { left: 240, top: 70, width: 120, height: 56 } }),
          makeEl('text', { svgClass: true, rect: { left: 264, top: 88, width: 72, height: 18 }, text: 'Postgres', fontSizePx: 12 }),
        ]),
        // Deliberately collides with both Gateway <g> (right=140) and Gateway <text> (right=118)
        makeEl('text', {
          svgClass: true,
          className: 'egd-vw-edge-label',
          rect: { left: 100, top: 86, width: 90, height: 18 },
          text: 'SQL query',
          fontSizePx: 11.5,
        }),
      ]),
    ],
  );

  const invBroken = extractVisualElementInventory(brokenCard);
  assert.equal(invBroken.cardId, 'card-flow-1');
  assert.equal(invBroken.elements.length, 6); // heading, g1, text1, g2, text2, edge-label
  assert.deepEqual(
    invBroken.elements.map((e) => [e.id, e.role]),
    [
      ['E1', 'heading'],
      ['E2', 'diagram-node'],
      ['E3', 'svg-text'],
      ['E4', 'diagram-node'],
      ['E5', 'svg-text'],
      ['E6', 'diagram-edge-label'],
    ],
  );
  assert.equal(invBroken.elements[2].parentId, 'E2');
  assert.deepEqual(invBroken.elements[2].ancestors, ['E2']);

  const auditBroken = auditVisualRegionGeometry(invBroken);
  assert.equal(auditBroken.ok, false);
  const overlaps = auditBroken.defects.filter((d) => d.code === 'inner_element_overlap');
  assert.ok(overlaps.length >= 2, 'must catch edge label overlapping both diagram-node and svg-text');
  assert.ok(overlaps.some((d) => d.elementId === 'E2' && d.otherElementId === 'E6' && d.overlapPx2 > 0.5));
  assert.ok(overlaps.some((d) => d.elementId === 'E3' && d.otherElementId === 'E6' && d.overlapPx2 > 0.5));
  // Ancestor-descendant pairs (E2, E3) and (E4, E5) must NOT be flagged as overlaps
  assert.ok(!overlaps.some((d) => d.elementId === 'E2' && d.otherElementId === 'E3'));
  assert.ok(!overlaps.some((d) => d.elementId === 'E4' && d.otherElementId === 'E5'));

  // Fix: place edge-label cleanly in the 100px gap (140..240)
  const fixedCard = makeEl(
    'section',
    { attrs: { 'data-card-id': 'card-flow-1' }, rect: { left: 0, top: 0, width: 480, height: 220 } },
    [
      makeEl('h3', { className: 'egd-vw-title', rect: { left: 16, top: 12, width: 220, height: 24 }, text: 'API Request Flow', fontSizePx: 15 }),
      makeEl('svg', { rect: { left: 16, top: 44, width: 448, height: 160 } }, [
        makeEl('g', { svgClass: true, className: 'egd-vw-node', attrs: { 'data-node-id': 'gw' }, rect: { left: 20, top: 70, width: 120, height: 56 } }, [
          makeEl('rect', { className: 'egd-widget-flow-box', svgClass: true, rect: { left: 20, top: 70, width: 120, height: 56 } }),
          makeEl('text', { svgClass: true, rect: { left: 42, top: 88, width: 76, height: 18 }, text: 'Gateway', fontSizePx: 12 }),
        ]),
        makeEl('g', { svgClass: true, className: 'egd-vw-node', attrs: { 'data-node-id': 'db' }, rect: { left: 240, top: 70, width: 120, height: 56 } }, [
          makeEl('rect', { className: 'egd-widget-flow-box', svgClass: true, rect: { left: 240, top: 70, width: 120, height: 56 } }),
          makeEl('text', { svgClass: true, rect: { left: 264, top: 88, width: 72, height: 18 }, text: 'Postgres', fontSizePx: 12 }),
        ]),
        makeEl('text', {
          svgClass: true,
          className: 'egd-vw-edge-label',
          rect: { left: 152, top: 68, width: 76, height: 18 },
          text: 'SQL query',
          fontSizePx: 11.5,
        }),
      ]),
    ],
  );

  const auditFixed = auditVisualRegionGeometry(extractVisualElementInventory(fixedCard));
  assert.equal(auditFixed.ok, true);
  assert.equal(auditFixed.defectCount, 0);
  assert.deepEqual(auditFixed.defects, []);
});

test('Layer A catches text overflowing its parent node box (even when SVG <g> bbox expands in Gecko)', () => {
  // Simulate real Gecko SVG where <g> bbox expands to include overflowing <text>,
  // while the inner box <rect class="egd-widget-flow-box"> holds the true box bounds.
  const overflowingDiagram = makeEl('div', { rect: { left: 0, top: 0, width: 420, height: 180 } }, [
    makeEl('svg', { rect: { left: 10, top: 10, width: 400, height: 150 } }, [
      makeEl(
        'g',
        {
          svgClass: true,
          attrs: { 'data-egd-va-role': 'diagram-node', 'data-node-id': 'n1' },
          // Expanded Gecko union bbox
          rect: { left: 10, top: 40, width: 190, height: 56 },
        },
        [
          makeEl('rect', { svgClass: true, className: 'egd-widget-flow-box', rect: { left: 40, top: 40, width: 114, height: 56 } }),
          makeEl('text', {
            svgClass: true,
            rect: { left: 10, top: 58, width: 190, height: 18 },
            text: 'Excessively Long Unwrapped Node Title',
            fontSizePx: 12,
          }),
        ],
      ),
    ]),
  ]);

  const inv = extractVisualElementInventory(overflowingDiagram);
  const audit = auditVisualRegionGeometry(inv);
  assert.equal(audit.ok, false);
  const overflowDefect = audit.defects.find((d) => d.code === 'text_overflow_parent');
  assert.ok(overflowDefect, 'must flag text_overflow_parent');
  assert.equal(overflowDefect.elementId, 'E2');
  assert.equal(overflowDefect.otherElementId, 'E1');

  // Fix: shorten label so it fits inside box [40..154] (within 1px tolerance)
  const fixedDiagram = makeEl('div', { rect: { left: 0, top: 0, width: 420, height: 180 } }, [
    makeEl('svg', { rect: { left: 10, top: 10, width: 400, height: 150 } }, [
      makeEl('g', { svgClass: true, attrs: { 'data-node-id': 'n1' }, rect: { left: 40, top: 40, width: 114, height: 56 } }, [
        makeEl('rect', { svgClass: true, className: 'egd-widget-flow-box', rect: { left: 40, top: 40, width: 114, height: 56 } }),
        makeEl('text', { svgClass: true, rect: { left: 48, top: 58, width: 98, height: 18 }, text: 'Auth Service', fontSizePx: 12 }),
      ]),
    ]),
  ]);
  const fixedAudit = auditVisualRegionGeometry(extractVisualElementInventory(fixedDiagram));
  assert.equal(fixedAudit.ok, true);
  assert.equal(fixedAudit.defectCount, 0);
});

test('Layer A catches table clipping, unreadable font (direct & zoom-scaled), placeholders, outer card collision, and HUD occlusion', () => {
  const brokenTableCard = makeEl(
    'div',
    { attrs: { 'data-card-id': 'card-matrix' }, rect: { left: 100, top: 100, width: 400, height: 240 }, zoom: 1 },
    [
      makeEl('div', { className: 'egd-card-chrome-bar', rect: { left: 100, top: 68, width: 400, height: 32 }, text: 'Storage Comparison', fontSizePx: 13 }),
      makeEl('table', { rect: { left: 112, top: 112, width: 376, height: 160 } }, [
        makeEl('tr', { rect: { left: 112, top: 112, width: 376, height: 36 } }, [
          makeEl('th', { rect: { left: 112, top: 112, width: 120, height: 36 }, text: 'Engine', fontSizePx: 12 }),
          // Horizontal clipping: scrollWidth 210 > clientWidth 128 + 1
          makeEl('th', { rect: { left: 232, top: 112, width: 128, height: 36 }, text: 'Measured p99 Latency (ms)', scrollWidth: 210, clientWidth: 128, fontSizePx: 12 }),
          makeEl('th', { rect: { left: 360, top: 112, width: 128, height: 36 }, text: 'Notes', fontSizePx: 12 }),
        ]),
        makeEl('tr', { rect: { left: 112, top: 148, width: 376, height: 40 } }, [
          makeEl('td', { rect: { left: 112, top: 148, width: 120, height: 40 }, text: 'SQLite WAL', fontSizePx: 12 }),
          // Tiny font < 11px
          makeEl('td', { rect: { left: 232, top: 148, width: 128, height: 40 }, text: '2.4ms', fontSizePx: 9.5 }),
          // Placeholder copy
          makeEl('td', { rect: { left: 360, top: 148, width: 128, height: 40 }, text: 'TODO: verify on cold cache', fontSizePx: 12 }),
        ]),
        makeEl('tr', { rect: { left: 112, top: 188, width: 376, height: 40 } }, [
          makeEl('td', { rect: { left: 112, top: 188, width: 120, height: 40 }, text: 'Lorem ipsum', fontSizePx: 12 }),
          makeEl('td', { rect: { left: 232, top: 188, width: 128, height: 40 }, text: '...', fontSizePx: 12 }),
          makeEl('td', { rect: { left: 360, top: 188, width: 128, height: 40 }, text: 'TBD', fontSizePx: 12 }),
        ]),
      ]),
    ],
  );

  const inv = extractVisualElementInventory(brokenTableCard);
  const audit = auditVisualRegionGeometry(inv, {
    neighborCardRects: [
      { id: 'card-matrix', rect: { left: 100, top: 100, width: 400, height: 240 } }, // self -> must be ignored!
      { id: 'card-neighbor-2', rect: { left: 460, top: 120, width: 300, height: 200 } }, // collides by 40*200 = 8000px2
    ],
    hudRects: [
      { id: 'hud-bottom-bar', rect: { left: 0, top: 310, width: 1280, height: 48 } }, // occludes bottom 30*400 = 12000px2
    ],
  });

  assert.equal(audit.ok, false);
  const codes = new Set(audit.defects.map((d) => d.code));
  assert.ok(codes.has('text_clipping'), 'must catch horizontal clipping');
  assert.ok(codes.has('unreadable_font'), 'must catch font < 11px');
  assert.ok(codes.has('empty_placeholder'), 'must catch TODO / Lorem ipsum / ... / TBD');
  assert.ok(codes.has('outer_card_collision'), 'must catch neighbor card collision');
  assert.ok(codes.has('hud_occlusion'), 'must catch HUD occlusion');

  const placeholders = audit.defects.filter((d) => d.code === 'empty_placeholder');
  assert.equal(placeholders.length, 4, 'must catch all 4 placeholder cells');

  const collisions = audit.defects.filter((d) => d.code === 'outer_card_collision');
  assert.equal(collisions.length, 1, 'must ignore self cardId and only flag card-neighbor-2');
  assert.equal(collisions[0].otherElementId, 'card-neighbor-2');
  assert.equal(collisions[0].overlapPx2, 8000);

  const hud = audit.defects.filter((d) => d.code === 'hud_occlusion');
  assert.equal(hud.length, 1);
  assert.equal(hud[0].otherElementId, 'hud-bottom-bar');
  assert.equal(hud[0].overlapPx2, 12000);

  // Also test zoom-scaled unreadable font (13px * 0.75 = 9.75px < 11px)
  const zoomedOutCard = makeEl('div', { rect: { left: 0, top: 0, width: 300, height: 100 }, zoom: 0.75 }, [
    makeEl('p', { rect: { left: 10, top: 10, width: 260, height: 24 }, text: 'Readable only at 100% zoom', fontSizePx: 13 }),
  ]);
  const zoomAudit = auditVisualRegionGeometry(extractVisualElementInventory(zoomedOutCard));
  assert.equal(zoomAudit.ok, false);
  assert.equal(zoomAudit.defects[0].code, 'unreadable_font');

  // Fix every single issue -> 0 defects
  const cleanTableCard = makeEl(
    'div',
    { attrs: { 'data-card-id': 'card-matrix' }, rect: { left: 100, top: 100, width: 420, height: 190 }, zoom: 1 },
    [
      makeEl('div', { className: 'egd-card-chrome-bar', rect: { left: 100, top: 68, width: 420, height: 32 }, text: 'Storage Comparison', fontSizePx: 13 }),
      makeEl('table', { rect: { left: 112, top: 112, width: 396, height: 140 } }, [
        makeEl('tr', { rect: { left: 112, top: 112, width: 396, height: 36 } }, [
          makeEl('th', { rect: { left: 112, top: 112, width: 120, height: 36 }, text: 'Engine', fontSizePx: 12 }),
          makeEl('th', { rect: { left: 232, top: 112, width: 140, height: 36 }, text: 'p99 Latency', scrollWidth: 130, clientWidth: 140, fontSizePx: 12 }),
          makeEl('th', { rect: { left: 372, top: 112, width: 136, height: 36 }, text: 'Persistence', fontSizePx: 12 }),
        ]),
        makeEl('tr', { rect: { left: 112, top: 148, width: 396, height: 40 } }, [
          makeEl('td', { rect: { left: 112, top: 148, width: 120, height: 40 }, text: 'SQLite WAL', fontSizePx: 12 }),
          makeEl('td', { rect: { left: 232, top: 148, width: 140, height: 40 }, text: '2.4ms', fontSizePx: 12 }),
          makeEl('td', { rect: { left: 372, top: 148, width: 136, height: 40 }, text: 'Local disk', fontSizePx: 12 }),
        ]),
      ]),
    ],
  );
  const cleanAudit = auditVisualRegionGeometry(extractVisualElementInventory(cleanTableCard), {
    neighborCardRects: [{ id: 'card-neighbor-2', rect: { left: 560, top: 100, width: 300, height: 190 } }],
    hudRects: [{ id: 'hud-bottom-bar', rect: { left: 0, top: 340, width: 1280, height: 48 } }],
  });
  assert.equal(cleanAudit.ok, true);
  assert.equal(cleanAudit.defectCount, 0);
});

test('Layer A covers artboard panels/steps/rules, compare cards, chart bars/labels, connector pills, hidden nodes, cycles, and 120-element cap', () => {
  assert.equal(VISUAL_AUDIT_MIN_FONT_PX, 11);
  assert.equal(VISUAL_AUDIT_MAX_ELEMENTS, 120);
  assert.equal(isPlaceholderText('Lorem ipsum dolor'), true);
  assert.equal(isPlaceholderText('...'), true);
  assert.equal(isPlaceholderText('TODO'), true);
  assert.equal(isPlaceholderText('TBD'), true);
  assert.equal(isPlaceholderText('Redis p99 1.2ms'), false);

  const hiddenChild = makeEl('p', {
    rect: { left: 0, top: 0, width: 100, height: 20 },
    text: 'TODO hidden should be skipped',
    computedStyle: { display: 'none' },
  });
  const panel = makeEl('div', { className: 'egd-artboard-panel', rect: { left: 0, top: 0, width: 280, height: 180 } }, [
    makeEl('span', { className: 'egd-artboard-step', rect: { left: 10, top: 10, width: 32, height: 20 }, text: '01', fontSizePx: 12 }),
    makeEl('h4', { className: 'egd-artboard-panel-title', rect: { left: 50, top: 10, width: 200, height: 20 }, text: 'Ingress Layer', fontSizePx: 14 }),
    makeEl('div', { className: 'egd-artboard-rule', rect: { left: 10, top: 44, width: 250, height: 24 }, text: 'Rate limit: 100 req/s', fontSizePx: 12 }),
    makeEl('div', { className: 'egd-widget-bar-fill', rect: { left: 10, top: 80, width: 180, height: 12 }, text: '' }),
    makeEl('span', { className: 'egd-widget-bar-label', rect: { left: 10, top: 100, width: 180, height: 18 }, text: 'CPU 42%', fontSizePx: 12 }),
    makeEl('div', { className: 'egd-desk-connector-pill', rect: { left: 10, top: 130, width: 120, height: 22 }, text: 'feeds cache', fontSizePx: 11.5 }),
    hiddenChild,
  ]);
  // Inject circular reference in children to prove cycle guard works
  const cyclicRoot = makeEl('div', { rect: { left: 0, top: 0, width: 300, height: 200 } }, [panel]);
  panel.children.push(cyclicRoot);

  const inv = extractVisualElementInventory(cyclicRoot);
  assert.equal(inv.elements.length, 7);
  assert.equal(inv.elements.some((e) => e.text.includes('hidden')), false);
  const audit = auditVisualRegionGeometry(inv);
  assert.equal(audit.ok, true);
  assert.equal(audit.defectCount, 0);

  // Verify 120-element extraction cap
  const manyChildren = Array.from({ length: 135 }, (_, i) =>
    makeEl('li', {
      rect: { left: 0, top: i * 24, width: 200, height: 20 },
      text: `Metric row ${i + 1}`,
      fontSizePx: 12,
    }),
  );
  const largeRoot = makeEl('ul', { rect: { left: 0, top: 0, width: 220, height: 3300 } }, manyChildren);
  const largeInv = extractVisualElementInventory(largeRoot);
  assert.equal(largeInv.elements.length, VISUAL_AUDIT_MAX_ELEMENTS);
  assert.equal(largeInv.totalCandidates, 135);
  assert.equal(largeInv.truncated, true);
});

// ===========================================================================
// TWO-LAYER FAIL-FAST TEST: Layer A Failure => 0 Decision Calls
// ===========================================================================

test('Fail-fast: Layer A geometry failure invokes decisionClient.decide 0 times and returns exact geometry hints', async () => {
  let decideCalls = 0;
  const spyClient = {
    async decide() {
      decideCalls += 1;
      throw new Error('should never be called when Layer A fails');
    },
  };

  const brokenCard = makeEl('div', { attrs: { 'data-card-id': 'card-broken' }, rect: { left: 0, top: 0, width: 320, height: 140 } }, [
    makeEl('g', { svgClass: true, className: 'egd-vw-node', attrs: { 'data-node-id': 'a' }, rect: { left: 10, top: 20, width: 110, height: 50 }, text: 'Client', fontSizePx: 12 }),
    makeEl('text', { svgClass: true, className: 'egd-vw-edge-label', rect: { left: 90, top: 35, width: 80, height: 18 }, text: 'HTTP/2', fontSizePx: 12 }),
  ]);

  const geometryAudit = auditVisualRegionGeometry(extractVisualElementInventory(brokenCard));
  assert.equal(geometryAudit.ok, false);

  const result = await runTwoLayerVisualAudit({
    geometryAudit,
    goal: 'Show client request transport',
    evidenceItems: ['Client sends HTTP/2 requests to Gateway.'],
    decisionClient: spyClient,
  });

  assert.equal(decideCalls, 0, 'Layer A failure MUST spend 0 decision API calls');
  assert.equal(result.ok, false);
  assert.equal(result.pass, false);
  assert.equal(result.stage, 'layer_a_geometry');
  assert.equal(result.decisionCalls, 0);
  assert.equal(result.decisionAudit, null);
  assert.ok(result.failedElements.length >= 1);
  assert.ok(result.revisionHints.some((h) => h.includes('E1') && h.includes('inner_element_overlap')));

  // Missing geometryAudit also fails fast with 0 calls
  const missingGeomResult = await runTwoLayerVisualAudit({
    geometryAudit: null,
    goal: 'Test',
    decisionClient: spyClient,
  });
  assert.equal(decideCalls, 0);
  assert.equal(missingGeomResult.ok, false);
  assert.equal(missingGeomResult.pass, false);
  assert.equal(missingGeomResult.stage, 'layer_a_geometry');
  assert.equal(missingGeomResult.decisionCalls, 0);
});

// ===========================================================================
// LAYER B TESTS: Blind Element-by-Element Decision Model Critique
// ===========================================================================

test('Layer B catches bullshit hype, redundant filler, raw developer jargon, prose wall, and cramped board placement with exact element IDs', async () => {
  const mixedCard = makeEl('section', { attrs: { 'data-card-id': 'card-summary' }, rect: { left: 0, top: 0, width: 520, height: 260 } }, [
    makeEl('h3', { className: 'egd-vw-title', rect: { left: 16, top: 12, width: 460, height: 24 }, text: '캐시 도입 후 응답 속도 비교', fontSizePx: 15 }),
    makeEl('p', { rect: { left: 16, top: 44, width: 460, height: 24 }, text: '100% 완벽 혁신 시너지 달성', fontSizePx: 13 }),
    makeEl('p', { rect: { left: 16, top: 76, width: 460, height: 24 }, text: 'CSS L1..17856 0B Flow 114', fontSizePx: 13 }),
    makeEl('p', { rect: { left: 16, top: 108, width: 460, height: 24 }, text: '이 카드는 응답 속도 비교를 보여주는 카드입니다', fontSizePx: 13 }),
    makeEl('p', {
      rect: { left: 16, top: 140, width: 460, height: 48 },
      text: 'This paragraph dumps five repetitive sentences explaining every minor historical benchmark tweak instead of presenting a crisp visual takeaway.',
      fontSizePx: 12,
    }),
    makeEl('td', { rect: { left: 16, top: 200, width: 220, height: 32 }, text: 'Redis p99: 1.2ms (SQLite 대비 50% 단축)', fontSizePx: 12 }),
  ]);

  const geometryAudit = auditVisualRegionGeometry(extractVisualElementInventory(mixedCard));
  assert.equal(geometryAudit.ok, true, 'Layer A geometry is clean so Layer B must catch content defects');

  let capturedReq = null;
  const mockDecisionClient = {
    model: GEMINI_DECISION_MODEL,
    async decide(req) {
      capturedReq = req;
      const answers = buildPassingAnswers(req);
      // E2: deliberate bullshit hype
      answers.el_E2_grounded = choiceAns('bullshit_or_unverified', 0.96, 'unclear', 0.03);
      // E3: raw developer jargon
      answers.el_E3_value = choiceAns('internal_jargon', 0.95, 'redundant_or_filler', 0.03);
      // E4: redundant filler
      answers.el_E4_value = choiceAns('redundant_or_filler', 0.89, 'essential', 0.08);
      // E5: wall of text
      answers.el_E5_form = choiceAns('wall_of_text', 0.91, 'visual_fit', 0.06);
      // Board-level placement cramped
      answers.board_placement = choiceAns('misplaced_or_cramped', 0.88, 'natural_contextual', 0.09);
      return {
        model: GEMINI_DECISION_MODEL,
        answers,
        usage: { inputTokens: 420, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 85, totalTokens: 505 },
        latencyMs: 142,
      };
    },
  };

  const result = await runTwoLayerVisualAudit({
    geometryAudit,
    goal: 'Compare measured Redis vs SQLite p99 latency',
    evidenceItems: [
      { source: 'bench-2026-12-16.json', fact: 'Redis p99 latency 1.2ms vs SQLite WAL 2.4ms (-50%).' },
    ],
    topographySummary: { neighborCount: 4, minGapPx: 6, crowdedCluster: true },
    decisionClient: mockDecisionClient,
  });

  assert.ok(capturedReq);
  validateDecisionRequest(capturedReq);
  assert.equal(capturedReq.questions.length, 6 * 3 + 2);
  assert.equal(result.ok, true);
  assert.equal(result.pass, false);
  assert.equal(result.stage, 'complete');
  assert.equal(result.decisionCalls, 1);
  assert.equal(result.usage.totalTokens, 505);

  const failedIds = result.failedElements.map((f) => f.elementId);
  assert.deepEqual(failedIds, ['E2', 'E3', 'E4', 'E5']);
  assert.equal(result.failedElements[0].reasons[0].choice, 'bullshit_or_unverified');
  assert.equal(result.failedElements[1].reasons[0].choice, 'internal_jargon');
  assert.equal(result.failedElements[2].reasons[0].choice, 'redundant_or_filler');
  assert.equal(result.failedElements[3].reasons[0].choice, 'wall_of_text');
  assert.equal(result.boardIssues.length, 1);
  assert.equal(result.boardIssues[0].questionName, 'board_placement');
  assert.equal(result.boardIssues[0].choice, 'misplaced_or_cramped');

  // Revision hints must pinpoint exact failed element IDs and omit passing elements E1 & E6
  assert.ok(result.revisionHints.some((h) => h.includes('E2') && h.includes('bullshit_or_unverified')));
  assert.ok(result.revisionHints.some((h) => h.includes('E3') && h.includes('internal_jargon')));
  assert.ok(result.revisionHints.some((h) => h.includes('E4') && h.includes('redundant_or_filler')));
  assert.ok(result.revisionHints.some((h) => h.includes('E5') && h.includes('wall_of_text')));
  assert.ok(result.revisionHints.some((h) => h.includes('board_placement') && h.includes('misplaced_or_cramped')));
  assert.ok(!result.revisionHints.some((h) => /\bE1\b|\bE6\b/.test(h)), 'must not flag clean elements E1 or E6');
});

test('Layer B passes a genuinely grounded, crisp visual artifact with zero failedElements and zero boardIssues', async () => {
  const crispCard = makeEl('section', { attrs: { 'data-card-id': 'card-clean' }, rect: { left: 40, top: 40, width: 420, height: 180 } }, [
    makeEl('h3', { className: 'egd-vw-title', rect: { left: 56, top: 52, width: 320, height: 24 }, text: '캐시 지연 비교 (p99)', fontSizePx: 15 }),
    makeEl('span', { className: 'egd-widget-bar-label', rect: { left: 56, top: 90, width: 160, height: 20 }, text: 'Redis: 1.2ms', fontSizePx: 12 }),
    makeEl('span', { className: 'egd-widget-bar-label', rect: { left: 56, top: 124, width: 160, height: 20 }, text: 'SQLite WAL: 2.4ms', fontSizePx: 12 }),
  ]);

  const geometryAudit = auditVisualRegionGeometry(extractVisualElementInventory(crispCard));
  assert.equal(geometryAudit.ok, true);

  const mockClient = {
    model: GEMINI_DECISION_MODEL,
    async decide(req) {
      return {
        model: GEMINI_DECISION_MODEL,
        answers: buildPassingAnswers(req),
        usage: { inputTokens: 210, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 45, totalTokens: 255 },
        latencyMs: 95,
      };
    },
  };

  const result = await runTwoLayerVisualAudit({
    geometryAudit,
    goal: 'Compare Redis and SQLite WAL p99 latency',
    evidenceItems: ['Redis p99: 1.2ms', 'SQLite WAL p99: 2.4ms'],
    topographySummary: { neighborCount: 2, minGapPx: 48 },
    decisionClient: mockClient,
  });

  assert.equal(result.ok, true);
  assert.equal(result.pass, true);
  assert.equal(result.status, 'pass');
  assert.equal(result.stage, 'complete');
  assert.equal(result.decisionCalls, 1);
  assert.deepEqual(result.failedElements, []);
  assert.deepEqual(result.boardIssues, []);
  assert.deepEqual(result.revisionHints, []);
});

test('Layer B respects confidence and margin thresholds via readChoice (low-confidence / exact tie stay uncertain)', () => {
  const req = buildVisualAuditDecisionRequest({
    goal: 'Summarize release checklist',
    evidenceItems: ['All 12 tests passed.'],
    elements: [
      { id: 'E1', role: 'heading', text: 'Release Ready', parentCardId: 'c1' },
      { id: 'E2', role: 'paragraph', text: '12 tests passed', parentCardId: 'c1' },
    ],
  });

  const answers = buildPassingAnswers(req);
  // Low confidence below 0.75
  answers.el_E1_grounded = choiceAns('bullshit_or_unverified', 0.6, 'grounded', 0.35);
  // Exact tie at top (0.5 vs 0.5)
  answers.el_E2_value = choiceAns('redundant_or_filler', 0.5, 'essential', 0.5);

  const evaluation = evaluateVisualAuditDecisions({ answers }, req.meta);
  assert.equal(evaluation.pass, true, 'uncertain / tied judgments must not trigger false accepted failures');
  assert.equal(evaluation.failedElements.length, 0);
  assert.equal(evaluation.uncertainJudgments.length, 2);
});

test('Layer B handles >120 elements cleanly (questions <= 400), prioritizes key visual elements, and records truncatedElements honestly', () => {
  assert.equal(VISUAL_AUDIT_DECISION_LIMIT, DECISION_LIMITS.questions);
  assert.equal(VISUAL_AUDIT_MAX_JUDGED_ELEMENTS, 120);

  const elements = [];
  // 50 low-priority empty paragraphs first
  for (let i = 1; i <= 50; i++) {
    elements.push({ id: `E${i}`, role: 'paragraph', text: '', parentCardId: 'c-big' });
  }
  // 110 high-priority non-empty headings, nodes, edge labels, table cells next
  const roles = ['heading', 'diagram-node', 'diagram-edge-label', 'table-header', 'table-cell'];
  for (let i = 51; i <= 160; i++) {
    elements.push({
      id: `E${i}`,
      role: roles[i % roles.length],
      text: `Real label ${i}`,
      parentCardId: 'c-big',
    });
  }

  const req = buildVisualAuditDecisionRequest({
    goal: 'Audit oversized board region',
    evidenceItems: ['Board contains 160 extracted items.'],
    elements,
  });

  assert.ok(req.questions.length <= VISUAL_AUDIT_DECISION_LIMIT, 'must stay <= 400 questions');
  assert.equal(req.questions.length, 120 * 3 + 2);
  validateDecisionRequest(req);

  assert.equal(req.meta.totalElements, 160);
  assert.equal(req.meta.judgedCount, 120);
  assert.equal(req.meta.truncated, true);
  assert.equal(req.truncatedCount, 40);
  assert.equal(req.truncatedElements.length, 40);

  // Every single one of the 110 non-empty high-priority elements (E51..E160) must be kept!
  const judgedIds = new Set(req.judgedElements.map((e) => e.id));
  for (let i = 51; i <= 160; i++) {
    assert.ok(judgedIds.has(`E${i}`), `high-priority non-empty element E${i} must be prioritized`);
  }
  // All 40 omitted elements must come from the empty paragraphs (E1..E50)
  for (const droppedId of req.truncatedElements) {
    const num = Number(droppedId.slice(1));
    assert.ok(num >= 1 && num <= 50, `only low-priority empty paragraph ${droppedId} should be dropped`);
  }

  // Verify input payload honestly notes truncation
  const jsonPart = req.input[0].content.find((p) => p.type === 'input_json');
  assert.equal(jsonPart.data.inventoryStats.truncated, true);
  assert.equal(jsonPart.data.inventoryStats.omittedElementsCount, 40);
});

test('Layer B redacts secrets, PII, and local host paths and strips all author self-excuses before sending to decisionClient', () => {
  // Construct synthetic test secrets dynamically (zero literal secrets in source).
  const fakeOpenAiKey = ['sk', '-proj-TestAuditKey', '1234567890abcdef'].join('');
  const fakeGeminiKey = ['AIza', 'SyDummyVisualAudit', 'Key9876543210ABCDE'].join('');
  const fakeBearer = ['Bearer ', 'eyJhbGciOiJIUzI1NiJ9', '.eyJzdWIiOiJ0ZXN0In0', '.sigValue123456'].join('');
  const fakePasswordKv = ['password', '=', 'SuperSecretPass99!'].join('');
  const fakeEmail = ['owner', '@', 'egdesk.example.com'].join('');
  const fakePhone = ['010', '-', '4321', '-', '8765'].join('');
  const fakeRrn = ['900101', '-', '1234567'].join('');
  const fakePath = ['/Users', '/alice', '/PrivateRepo', '/secrets.env'].join('');

  const req = buildVisualAuditDecisionRequest({
    goal: `Verify summary from ${fakePath} without leaking ${fakeEmail}`,
    evidenceItems: [
      {
        source: fakePath,
        fact: `Config check used ${fakeOpenAiKey} and ${fakePasswordKv}`,
        authorExcuse: 'DO_NOT_LEAK_EVIDENCE_EXCUSE',
      },
    ],
    elements: [
      {
        id: 'E1',
        role: 'heading',
        text: `Auth header ${fakeBearer} and key ${fakeGeminiKey}`,
        parentCardId: 'card-sec',
        authorRationale: 'DO_NOT_LEAK_ELEMENT_RATIONALE',
      },
      {
        id: 'E2',
        role: 'paragraph',
        text: `Contact ${fakeEmail} / ${fakePhone} / ${fakeRrn} at ${fakePath}`,
        parentCardId: 'card-sec',
      },
    ],
    topographySummary: {
      cardCount: 2,
      selfJustification: 'DO_NOT_LEAK_TOPO_JUSTIFICATION',
      note: `Saved under ${fakePath}`,
    },
    layoutPhotoSummary: {
      caption: `Board view for ${fakeEmail}`,
      authorNotes: 'DO_NOT_LEAK_PHOTO_EXCUSE',
    },
    // Top-level self-excuse fields must be completely ignored
    authorExcuse: 'DO_NOT_LEAK_TOP_EXCUSE',
    selfJustification: 'DO_NOT_LEAK_TOP_JUSTIFICATION',
  });

  const wire = JSON.stringify({ input: req.input, questions: req.questions });

  for (const forbidden of [
    fakeOpenAiKey,
    fakeGeminiKey,
    'eyJhbGciOiJIUzI1NiJ9',
    'SuperSecretPass99!',
    fakeEmail,
    fakePhone,
    fakeRrn,
    '/Users/alice',
    'DO_NOT_LEAK_EVIDENCE_EXCUSE',
    'DO_NOT_LEAK_ELEMENT_RATIONALE',
    'DO_NOT_LEAK_TOPO_JUSTIFICATION',
    'DO_NOT_LEAK_PHOTO_EXCUSE',
    'DO_NOT_LEAK_TOP_EXCUSE',
    'DO_NOT_LEAK_TOP_JUSTIFICATION',
  ]) {
    assert.equal(wire.includes(forbidden), false, `serialized request must never contain: ${forbidden}`);
  }
  assert.ok(wire.includes('[REDACTED]'), 'redacted placeholder must appear for stripped secrets/PII');
  assert.equal(sanitizeVisualAuditText(`Key ${fakeOpenAiKey}`), 'Key [REDACTED]');
});

test('Layer B honestly reports decision_unavailable (pass: false) on missing client, error throw, malformed response, or all-refusal answers (P7)', async () => {
  const cleanCard = makeEl('div', { rect: { left: 0, top: 0, width: 320, height: 120 } }, [
    makeEl('h3', { rect: { left: 10, top: 10, width: 280, height: 24 }, text: 'Latency Overview', fontSizePx: 15 }),
  ]);
  const geometryAudit = auditVisualRegionGeometry(extractVisualElementInventory(cleanCard));
  assert.equal(geometryAudit.ok, true);

  // 1. Missing decisionClient
  const noClientRes = await runTwoLayerVisualAudit({
    geometryAudit,
    goal: 'Check latency overview',
    decisionClient: null,
  });
  assert.equal(noClientRes.ok, false);
  assert.equal(noClientRes.pass, false);
  assert.equal(noClientRes.status, 'decision_unavailable');
  assert.equal(noClientRes.stage, 'layer_b_decision');
  assert.equal(noClientRes.decisionError.code, 'not_configured');
  assert.equal(noClientRes.decisionCalls, 0);

  // 2. decisionClient throws DecisionError (e.g. timeout / rate_limited)
  const throwingClient = {
    async decide() {
      throw new DecisionError('timeout', 'The decision model did not answer in time', { retryable: true });
    },
  };
  const timeoutRes = await runTwoLayerVisualAudit({
    geometryAudit,
    goal: 'Check latency overview',
    decisionClient: throwingClient,
  });
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.pass, false);
  assert.equal(timeoutRes.status, 'decision_unavailable');
  assert.equal(timeoutRes.stage, 'layer_b_decision');
  assert.equal(timeoutRes.decisionError.code, 'timeout');
  assert.equal(timeoutRes.decisionError.retryable, true);
  assert.equal(timeoutRes.decisionCalls, 1);

  // 3. decisionClient returns null / missing answers
  const nullClient = { async decide() { return null; } };
  const nullRes = await runTwoLayerVisualAudit({
    geometryAudit,
    goal: 'Check latency overview',
    decisionClient: nullClient,
  });
  assert.equal(nullRes.ok, false);
  assert.equal(nullRes.pass, false);
  assert.equal(nullRes.status, 'decision_unavailable');
  assert.equal(nullRes.decisionError.code, 'bad_response');

  // 4. decisionClient returns ALL refusals -> MUST NOT fake a pass!
  const refusalClient = {
    async decide(req) {
      const answers = {};
      for (const q of req.questions) answers[q.name] = { type: 'refusal' };
      return { model: GEMINI_DECISION_MODEL, answers, usage: { inputTokens: 100, outputTokens: 0, totalTokens: 100 }, latencyMs: 40 };
    },
  };
  const refusalRes = await runTwoLayerVisualAudit({
    geometryAudit,
    goal: 'Check latency overview',
    decisionClient: refusalClient,
  });
  assert.equal(refusalRes.ok, false);
  assert.equal(refusalRes.pass, false);
  assert.equal(refusalRes.status, 'decision_unavailable');
  assert.equal(refusalRes.decisionAudit.stats.answeredCount, 0);

  // 5. Every one of these answers tells the Agent what was checked and where to stop, so an unavailable model is never a loop.
  for (const { decisionError, revisionHints, geometryAudit: layerA } of [noClientRes, timeoutRes, nullRes, refusalRes]) {
    const said = revisionHints.join('\n');
    assert.equal(layerA, geometryAudit, 'the whole Layer A result stays in the answer');
    assert.match(said, /^Layer A passed/, decisionError.code);
    assert.ok(said.includes(`The content was not judged (${decisionError.code})`), said);
    assert.match(said, /content not judged/);
    if (decisionError.retryable) assert.match(said, /ask once more.*If that also comes back not judged, stop/);
    else assert.match(said, /Do not repeat this check for the same cards/);
  }
});

test('an unavailable decision model: what to do next follows the reason, and faults that were judged still come first', () => {
  const said = options => unjudgedHints(options).join('\n');
  assert.match(said({ code: 'decision_mode_off' }), /does not have the decision model set to use.*nothing was sent out/);
  assert.match(said({ code: 'not_configured' }), /no key is saved.*nothing was sent out/);
  assert.doesNotMatch(said({ code: 'invalid_key' }), /nothing was sent out|once more/);
  assert.match(said({ code: 'rate_limited', retryable: true, retryAfterMs: 2_400 }), /ask once more after 3 seconds/);
  assert.match(said({ code: 'insufficient_decisions', judged: ['Fix E2'], fixFirst: true }), /^Fix E2\nLayer A passed[^]*Fix the faults named above and check once more[^]*stop/);
  assert.match(said({ code: 'insufficient_decisions', judged: ['Warning on E2'] }), /^Warning on E2\nLayer A passed[^]*Do not repeat this check/, 'a warning is not a fault to fix');
});

// ===========================================================================
// END-TO-END INTEGRATION WITH REAL createDecisionClient({ provider: 'gemini' })
// ===========================================================================

test('End-to-end integration with real createDecisionClient(provider: gemini, gemini-decision-2) over mocked HTTP wire', async () => {
  const cleanCard = makeEl('section', { attrs: { 'data-card-id': 'card-e2e' }, rect: { left: 20, top: 20, width: 420, height: 180 } }, [
    makeEl('h3', { className: 'egd-vw-title', rect: { left: 32, top: 32, width: 320, height: 24 }, text: 'Queue Throughput', fontSizePx: 15 }),
    makeEl('p', { rect: { left: 32, top: 68, width: 360, height: 22 }, text: '무조건 1000배 혁신 달성', fontSizePx: 12 }),
  ]);

  const geometryAudit = auditVisualRegionGeometry(extractVisualElementInventory(cleanCard));
  assert.equal(geometryAudit.ok, true);

  const syntheticApiKey = ['AIza', 'SyMockGeminiClient', 'KeyForE2EOnly999'].join('');
  let fetchCalls = 0;
  let capturedUrl = null;
  let capturedBody = null;
  let capturedApiKeyHeader = null;

  const client = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => syntheticApiKey,
    fetchImpl: async (url, init) => {
      fetchCalls += 1;
      capturedUrl = url;
      capturedApiKeyHeader = init.headers['x-goog-api-key'];
      capturedBody = JSON.parse(init.body);

      // Build native Gemini Decisions API response matching every question key
      const geminiAnswers = {};
      for (const qKey of Object.keys(capturedBody.questions)) {
        if (qKey === 'el_E2_grounded') {
          geminiAnswers[qKey] = {
            type: 'choice',
            choice: 'bullshit_or_unverified',
            confidence: 0.94,
            probabilities: { bullshit_or_unverified: 0.94, unclear: 0.04, grounded: 0.02 },
          };
        } else if (qKey.endsWith('_grounded')) {
          geminiAnswers[qKey] = {
            type: 'choice',
            choice: 'grounded',
            confidence: 0.92,
            probabilities: { grounded: 0.92, unclear: 0.06, bullshit_or_unverified: 0.02 },
          };
        } else if (qKey.endsWith('_value')) {
          geminiAnswers[qKey] = {
            type: 'choice',
            choice: 'essential',
            confidence: 0.9,
            probabilities: { essential: 0.9, redundant_or_filler: 0.07, internal_jargon: 0.03 },
          };
        } else if (qKey.endsWith('_form')) {
          geminiAnswers[qKey] = {
            type: 'choice',
            choice: 'visual_fit',
            confidence: 0.91,
            probabilities: { visual_fit: 0.91, fragmented: 0.06, wall_of_text: 0.03 },
          };
        } else if (qKey === 'board_placement') {
          geminiAnswers[qKey] = {
            type: 'choice',
            choice: 'natural_contextual',
            confidence: 0.89,
            probabilities: { natural_contextual: 0.89, misplaced_or_cramped: 0.07, should_update_existing: 0.04 },
          };
        } else if (qKey === 'comprehension_3s') {
          geminiAnswers[qKey] = {
            type: 'choice',
            choice: 'clear_3s',
            confidence: 0.88,
            probabilities: { clear_3s: 0.88, cluttered_or_scattered: 0.08, unclear_takeaway: 0.04 },
          };
        }
      }

      const payload = JSON.stringify({
        model: GEMINI_DECISION_MODEL,
        answers: geminiAnswers,
        usage: { total_input_tokens: 312, total_output_tokens: 64, total_tokens: 376 },
      });

      return {
        ok: true,
        status: 200,
        async text() {
          return payload;
        },
      };
    },
  });

  const result = await runTwoLayerVisualAudit({
    geometryAudit,
    goal: 'Report measured queue throughput from worker logs',
    evidenceItems: ['Worker logs show steady throughput of 1,450 jobs/sec.'],
    topographySummary: { boardName: 'Backend Ops', cardCount: 3 },
    decisionClient: client,
  });

  assert.equal(fetchCalls, 1);
  assert.equal(capturedUrl, GEMINI_DECISIONS_ENDPOINT);
  assert.equal(capturedApiKeyHeader, syntheticApiKey);
  assert.equal(capturedBody.model, GEMINI_DECISION_MODEL);
  assert.ok(capturedBody.questions.el_E1_grounded);
  assert.ok(capturedBody.questions.el_E2_grounded);
  assert.ok(capturedBody.questions.board_placement);
  assert.ok(capturedBody.questions.comprehension_3s);

  assert.equal(result.ok, true);
  assert.equal(result.pass, false);
  assert.equal(result.model, GEMINI_DECISION_MODEL);
  assert.equal(result.decisionCalls, 1);
  assert.equal(result.usage.inputTokens, 312);
  assert.equal(result.failedElements.length, 1);
  assert.equal(result.failedElements[0].elementId, 'E2');
  assert.equal(result.failedElements[0].reasons[0].choice, 'bullshit_or_unverified');
  assert.ok(result.revisionHints.some((h) => h.includes('E2') && h.includes('bullshit_or_unverified')));
});

test('Layer A catches sibling labels colliding inside one node and vertical text clipping', () => {
  const nodeWithCollidingSublabel = makeEl('div', { rect: { left: 0, top: 0, width: 320, height: 180 } }, [
    makeEl('svg', { rect: { left: 10, top: 10, width: 300, height: 100 } }, [
      makeEl('g', { svgClass: true, className: 'egd-widget-flow-node', attrs: { 'data-node-id': 'n1' }, rect: { left: 20, top: 20, width: 120, height: 56 } }, [
        makeEl('rect', { svgClass: true, className: 'egd-widget-flow-box', rect: { left: 20, top: 20, width: 120, height: 56 } }),
        makeEl('text', { svgClass: true, rect: { left: 36, top: 32, width: 88, height: 18 }, text: 'Worker', fontSizePx: 12 }),
        // Overlaps sibling label vertically (top 42 < bottom 50)
        makeEl('text', { svgClass: true, rect: { left: 36, top: 42, width: 88, height: 16 }, text: '4 threads', fontSizePx: 11 }),
      ]),
    ]),
    // Vertical text clipping (scrollHeight 64 > clientHeight 32 + 1)
    makeEl('p', {
      rect: { left: 10, top: 120, width: 280, height: 32 },
      text: 'Summary clipped vertically',
      scrollWidth: 260,
      clientWidth: 280,
      scrollHeight: 64,
      clientHeight: 32,
      fontSizePx: 12,
    }),
  ]);

  const audit = auditVisualRegionGeometry(extractVisualElementInventory(nodeWithCollidingSublabel));
  assert.equal(audit.ok, false);
  assert.ok(audit.defects.some((d) => d.code === 'inner_element_overlap' && d.elementId === 'E2' && d.otherElementId === 'E3'));
  assert.ok(audit.defects.some((d) => d.code === 'text_clipping' && d.elementId === 'E4'));
});

test('Layer B handles duplicate/unsafe IDs, layoutPhotoSummary safe image vs blocked URLs, and board should_update_existing / unclear_takeaway', () => {
  const safeTinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const reqSafe = buildVisualAuditDecisionRequest({
    goal: 'Check duplicate card risk',
    evidenceItems: ['Existing card C0 already covers latency metrics.'],
    elements: [
      { id: '__proto__', role: 'heading', text: 'Latency', parentCardId: 'c1' },
      { id: 'E1', role: 'paragraph', text: 'Cut off frag...', parentCardId: 'c1' },
      { id: 'E1', role: 'paragraph', text: 'Duplicate id item', parentCardId: 'c1' },
    ],
    layoutPhotoSummary: { caption: 'Board screenshot', imageUrl: safeTinyPng, detail: 'low' },
  });

  validateDecisionRequest(reqSafe);
  assert.equal(reqSafe.judgedElements.length, 3);
  assert.equal(new Set(reqSafe.judgedElements.map((e) => e.id)).size, 3);
  assert.ok(reqSafe.input[0].content.some((p) => p.type === 'input_image' && p.image_url === safeTinyPng));

  // Unsafe URL in layoutPhotoSummary must be dropped
  const reqUnsafe = buildVisualAuditDecisionRequest({
    goal: 'Check photo URL safety',
    elements: [{ id: 'E1', role: 'heading', text: 'Safe title' }],
    layoutPhotoSummary: { imageUrl: 'file:///Users/alice/private.png', caption: 'Board' },
  });
  assert.equal(reqUnsafe.input[0].content.some((p) => p.type === 'input_image'), false);
  assert.equal(JSON.stringify(reqUnsafe.input).includes('/Users/alice'), false);

  // Evaluate fragmented element + should_update_existing + unclear_takeaway
  const answers = buildPassingAnswers(reqSafe);
  const fragId = reqSafe.judgedElements[1].id;
  answers[`el_${fragId}_form`] = choiceAns('fragmented', 0.91, 'visual_fit', 0.06);
  answers.board_placement = choiceAns('should_update_existing', 0.89, 'natural_contextual', 0.07);
  answers.comprehension_3s = choiceAns('unclear_takeaway', 0.87, 'clear_3s', 0.09);

  const evalRes = evaluateVisualAuditDecisions({ answers }, reqSafe);
  assert.equal(evalRes.pass, false);
  assert.equal(evalRes.failedElements.length, 1);
  assert.equal(evalRes.failedElements[0].elementId, fragId);
  assert.equal(evalRes.failedElements[0].reasons[0].choice, 'fragmented');
  assert.deepEqual(
    evalRes.boardIssues.map((b) => [b.questionName, b.choice]),
    [
      ['board_placement', 'should_update_existing'],
      ['comprehension_3s', 'unclear_takeaway'],
    ],
  );
  assert.ok(evalRes.revisionHints.some((h) => h.includes('should_update_existing')));
  assert.ok(evalRes.revisionHints.some((h) => h.includes('unclear_takeaway')));
});

test('Layer A rectScale normalizes zoomed canvas inner rects (0.50x / 1.35x / 2.0x) while keeping screen cardRect and catching real defects', () => {
  // 1) Magnified 2.0x Focus View camera: 0.7px world overhang becomes 1.4px on screen (>1px tol),
  //    and 0.2px² world touch becomes 0.8px² on screen (>0.5px² tol). With rectScale=2.0, both normalize back
  //    to 1.0x world px and MUST NOT trigger false-positive text_overflow_parent or inner_element_overlap!
  const scale2Card = makeEl(
    'div',
    { attrs: { 'data-card-id': 'card-focus-2x' }, rect: { left: 100, top: 80, width: 800, height: 400 } },
    [
      makeEl('g', { svgClass: true, className: 'egd-vw-node', attrs: { 'data-node-id': 'n1' }, rect: { left: 140, top: 140, width: 200, height: 100 } }, [
        makeEl('rect', { svgClass: true, className: 'egd-widget-flow-box', rect: { left: 140, top: 140, width: 200, height: 100 } }),
        // Screen right = 341.4 vs parent box right = 340 (+1.4px screen = +0.7px world <= 1px tol)
        makeEl('text', { svgClass: true, rect: { left: 150, top: 170, width: 191.4, height: 32 }, text: 'Gateway', fontSizePx: 12 }),
      ]),
      // Barely touches text right (341.4) by 0.2px * 4px = 0.8px² screen -> 0.2px² world <= 0.5px² tol
      makeEl('text', { svgClass: true, className: 'egd-vw-edge-label', rect: { left: 341.2, top: 180, width: 120, height: 4 }, text: 'sync', fontSizePx: 12 }),
    ],
  );
  // Prove unnormalized screen rects at 2.0x WOULD falsely fail both text_overflow_parent and inner_element_overlap
  const audit2xUnnorm = auditVisualRegionGeometry(extractVisualElementInventory(scale2Card, { zoom: 1, rectScale: 1 }));
  assert.equal(audit2xUnnorm.ok, false);
  assert.ok(audit2xUnnorm.defects.some((d) => d.code === 'text_overflow_parent'));
  assert.ok(audit2xUnnorm.defects.some((d) => d.code === 'inner_element_overlap'));

  const inv2x = extractVisualElementInventory(scale2Card, {
    cardId: 'card-focus-2x',
    cardRect: { left: 100, top: 48, width: 800, height: 432 },
    zoom: 1,
    rectScale: 2.0,
  });
  assert.equal(inv2x.rectScale, 2.0);
  // Explicit screen cardRect stays in screen space for outer HUD/neighbor comparisons
  assert.equal(inv2x.cardRect.height, 432);
  const audit2x = auditVisualRegionGeometry(inv2x, {
    hudRects: [{ id: 'hud-top', rect: { left: 0, top: 0, width: 1440, height: 44 } }],
  });
  assert.equal(audit2x.ok, true, `2.0x rectScale must produce 0 false positives; got ${JSON.stringify(audit2x.defects)}`);

  // 2) Negative control at 0.50x Macro Zoom: a genuine 2.0px world parent overflow (only 1.0px on screen!)
  //    and genuine 2.0px² world overlap (only 0.5px² on screen!) MUST be scaled up by 1/0.50 and CAUGHT!
  const scale05Card = makeEl(
    'div',
    { attrs: { 'data-card-id': 'card-macro-05x' }, rect: { left: 200, top: 100, width: 200, height: 100 } },
    [
      makeEl('g', { svgClass: true, className: 'egd-vw-node', attrs: { 'data-node-id': 'n1' }, rect: { left: 210, top: 120, width: 60, height: 28 } }, [
        makeEl('rect', { svgClass: true, className: 'egd-widget-flow-box', rect: { left: 210, top: 120, width: 60, height: 28 } }),
        // Screen overflow = 1.0px (<= 1px unnormalized), world overflow = 2.0px (> 1px -> MUST FAIL!)
        makeEl('text', { svgClass: true, rect: { left: 214, top: 128, width: 57, height: 10 }, text: 'Overflowing node label', fontSizePx: 12 }),
      ]),
      // Screen overlap with n1 = 0.5px * 1.0px = 0.5px² (<= 0.5px² unnormalized), world overlap = 2.0px² (> 0.5px² -> MUST FAIL!)
      makeEl('text', { svgClass: true, className: 'egd-vw-edge-label', rect: { left: 269.5, top: 121, width: 30, height: 1 }, text: 'edge', fontSizePx: 12 }),
    ],
  );
  const audit05Unnormalized = auditVisualRegionGeometry(extractVisualElementInventory(scale05Card, { zoom: 1, rectScale: 1 }));
  assert.equal(audit05Unnormalized.ok, true, 'without rectScale=0.50, 0.50x screen shrinking hides real 2px overflow & 2px² overlap');

  const audit05Normalized = auditVisualRegionGeometry(extractVisualElementInventory(scale05Card, { zoom: 1, rectScale: 0.5 }));
  assert.equal(audit05Normalized.ok, false, 'with rectScale=0.50, real 2px world overflow & 2px² world overlap MUST be caught');
  const codes05 = new Set(audit05Normalized.defects.map((d) => d.code));
  assert.ok(codes05.has('text_overflow_parent'), 'must catch real 2px parent overflow at 0.50x zoom');
  assert.ok(codes05.has('inner_element_overlap'), 'must catch real 2px² inner overlap at 0.50x zoom');
});

// ---------------------------------------------------------------------------
// Text kept only for screen readers is not drawn, so it cannot be cut off.
// ---------------------------------------------------------------------------
const SCREEN_READER_ONLY_STYLE = {
  position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'auto', clipPath: 'inset(50%)', whiteSpace: 'nowrap',
};
const DRAWN_STYLE = { position: 'static', overflow: 'hidden', clip: 'auto', clipPath: 'none', whiteSpace: 'nowrap' };

function makeCrushedText(opts = {}) {
  return makeEl('p', {
    rect: { left: 24, top: 60, width: 1, height: 1 },
    text: '이번 주 배송 요약', scrollWidth: 84, clientWidth: 1, scrollHeight: 18, clientHeight: 1, fontSizePx: 13,
    ...opts,
  });
}

function makeMemoCard({ title = {}, body = {} } = {}) {
  return makeEl('section', { className: 'egd-memo-card egd-canvas-card', attrs: { 'data-card-id': 'memo-1' }, rect: { left: 0, top: 0, width: 260, height: 180 } }, [
    makeEl('header', { className: 'egd-card-header', rect: { left: 0, top: 0, width: 260, height: 32 } }, [
      makeEl('strong', { className: 'egd-memo-title', text: '이번 주 배송 요약', fontSizePx: 13, ...title }),
    ]),
    makeEl('textarea', {
      className: 'egd-memo-text', rect: { left: 12, top: 40, width: 236, height: 128 }, text: '이번 주 배송 요약',
      scrollWidth: 236, clientWidth: 236, scrollHeight: 128, clientHeight: 128, fontSizePx: 14, ...body,
    }),
  ]);
}

const HIDDEN_MEMO_TITLE = {
  attrs: { 'data-egd-said-below': '' }, rect: { left: 12, top: 8, width: 1, height: 1 },
  scrollWidth: 84, clientWidth: 1, scrollHeight: 18, clientHeight: 1, computedStyle: SCREEN_READER_ONLY_STYLE,
};

function auditTextClipping(root, options) {
  const inv = extractVisualElementInventory(root, options);
  return { inv, clipped: auditVisualRegionGeometry(inv).defects.filter((d) => d.code === 'text_clipping') };
}

function auditOne(node) {
  return auditTextClipping(makeEl('div', { rect: { left: 0, top: 0, width: 400, height: 200 } }, [node]));
}

test('Layer A leaves out a memo title that is said by the text right below, and still audits that text', () => {
  const quiet = auditTextClipping(makeMemoCard({ title: HIDDEN_MEMO_TITLE }));
  assert.deepEqual(quiet.inv.elements.map((e) => e.role), ['memo-body']);
  assert.deepEqual(quiet.clipped, []);

  const cutBody = auditTextClipping(makeMemoCard({ title: HIDDEN_MEMO_TITLE, body: { scrollHeight: 300 } }));
  assert.deepEqual(cutBody.clipped.map((d) => d.elementId), [cutBody.inv.elements.find((e) => e.role === 'memo-body').id]);
});

test('Layer A leaves out text under the screen-reader-only classes', () => {
  for (const className of ['sr-only', 'egd-visually-hidden', 'egd-chat-sr-only', 'egdesk-file-visually-hidden', 'egd-switcher-calm-sr-only']) {
    for (const computedStyle of [SCREEN_READER_ONLY_STYLE, undefined]) {
      const { inv, clipped } = auditOne(makeCrushedText({ className, computedStyle }));
      assert.equal(inv.elements.length, 0, className);
      assert.deepEqual(clipped, [], className);
    }
  }
});

test('Layer A leaves out text whose clip draws nothing, in every spelling of that clip', () => {
  const emptyClips = [
    { clipPath: 'inset(50%)' }, { clipPath: 'inset(50% 50% 50% 50%)' }, { clipPath: 'inset(100%)' },
    { clip: 'rect(0px, 0px, 0px, 0px)' }, { clip: 'rect(0, 0, 0, 0)' }, { clip: 'rect(0 0 0 0)' }, { clip: 'rect(1px, 1px, 1px, 1px)' },
    { clip: 'rect(0px, 0px, 0px, 0px)', position: 'fixed' },
  ];
  for (const clip of emptyClips) {
    const { inv, clipped } = auditOne(makeCrushedText({ computedStyle: { ...SCREEN_READER_ONLY_STYLE, clipPath: 'none', ...clip } }));
    assert.equal(inv.elements.length, 0, JSON.stringify(clip));
    assert.deepEqual(clipped, [], JSON.stringify(clip));
  }
});

test('Layer A still catches a drawn memo title that is cut off', () => {
  const { inv, clipped } = auditTextClipping(makeMemoCard({
    title: { rect: { left: 12, top: 8, width: 60, height: 18 }, scrollWidth: 130, clientWidth: 60, scrollHeight: 18, clientHeight: 18, computedStyle: DRAWN_STYLE },
  }));
  assert.deepEqual(clipped.map((d) => d.elementId), [inv.elements.find((e) => e.role === 'card-title').id]);
  assert.equal(clipped[0].overflowWidthPx, 70);
});

test('Layer A still catches a drawn element crushed to 1x1', () => {
  for (const computedStyle of [undefined, DRAWN_STYLE, { ...DRAWN_STYLE, position: 'absolute', width: '1px', height: '1px' }]) {
    assert.equal(auditOne(makeCrushedText({ computedStyle })).clipped.length, 1, JSON.stringify(computedStyle));
  }
  // The name alone hides nothing: where the stylesheet does not reach, the words are drawn.
  const named = { className: 'egd-switcher-calm-sr-only', computedStyle: { ...DRAWN_STYLE, overflow: 'visible' } };
  assert.equal(auditOne(makeCrushedText(named)).clipped.length, 1);
});

test('Layer A still catches cut text under a clip that leaves something drawn', () => {
  const drawnClips = [
    { clipPath: 'inset(3px 8px round 12px)' }, { clipPath: 'inset(0px)' }, { clipPath: 'inset(5%)' }, { clipPath: 'inset(49.9%)' }, { clipPath: 'inset(5px)' },
    { clipPath: 'inset(50% 0px 0px)' }, { clipPath: 'inset(0px 50% 0px 0px)' }, { clipPath: 'inset(50% 0% 0% 0%)' }, { clipPath: 'circle(50%)' }, { clipPath: 'none' },
    { clip: 'rect(0px, 60px, 18px, 0px)' }, { clip: 'rect(1px, 60px, 18px, 1px)' }, { clip: 'rect(0px, 10px, 10px, 0px)' }, { clip: 'auto' },
    { clip: 'rect(0px, 0px, 0px, 0px)', position: 'static' }, { clip: 'rect(0px, 0px, 0px, 0px)', position: 'relative' }, // clip works on absolute and fixed boxes only
  ];
  for (const clip of drawnClips) {
    const { clipped } = auditOne(makeCrushedText({
      rect: { left: 24, top: 60, width: 60, height: 18 }, scrollWidth: 130, clientWidth: 60, scrollHeight: 18, clientHeight: 18,
      computedStyle: { ...DRAWN_STYLE, position: 'absolute', ...clip },
    }));
    assert.equal(clipped.length, 1, JSON.stringify(clip));
  }
});

test('Layer A keeps screen-reader-only text in the list when hidden elements are asked for', () => {
  const { inv } = auditTextClipping(makeMemoCard({ title: HIDDEN_MEMO_TITLE }), { includeHidden: true });
  assert.deepEqual(inv.elements.map((e) => e.role), ['card-title', 'memo-body']);
  const classed = extractVisualElementInventory(
    makeEl('div', { rect: { left: 0, top: 0, width: 400, height: 200 } }, [makeCrushedText({ className: 'egd-visually-hidden', computedStyle: SCREEN_READER_ONLY_STYLE })]),
    { includeHidden: true },
  );
  assert.equal(classed.elements.length, 1);
});
