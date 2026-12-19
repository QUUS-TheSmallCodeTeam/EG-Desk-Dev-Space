import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  extractVisualElementInventory,
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import { renderVisualWidget } from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import {
  computeCanvasConnectorPath,
  buildNarrowGapOuterBridgeGeom,
  deconflictConnectorPillPlacements,
  createCanvasConnectorController,
} from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OVERLAY_JS_PATH = path.resolve(HERE, '../overlay/JS/eg-desk-surface.uc.js');

function createMockNode(tagName, {
  id = '',
  className = '',
  attrs = {},
  style = {},
  rect = { left: 0, top: 0, width: 100, height: 24 },
  textContent = '',
  children = [],
  hidden = false,
} = {}) {
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
  if (id) attrMap.set('id', id);
  if (className) attrMap.set('class', className);
  const classSet = new Set(String(className || '').split(/\s+/).filter(Boolean));
  let _className = String(className || '');
  const node = {
    tagName: String(tagName || 'div').toUpperCase(),
    nodeName: String(tagName || 'div').toUpperCase(),
    nodeType: 1,
    id,
    hidden,
    get className() { return _className; },
    set className(val) {
      _className = String(val || '');
      attrMap.set('class', _className);
      classSet.clear();
      for (const tok of _className.split(/\s+/).filter(Boolean)) classSet.add(tok);
    },
    textContent,
    style: {
      ...style,
      setProperty(prop, val) {
        this[prop] = String(val);
        const camel = String(prop).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this[camel] = String(val);
      },
    },
    dataset: {},
    children: [],
    childNodes: [],
    parentElement: null,
    parentNode: null,
    isConnected: true,
    classList: {
      contains: (c) => classSet.has(c),
      add: (c) => classSet.add(c),
      remove: (c) => classSet.delete(c),
      [Symbol.iterator]: () => classSet[Symbol.iterator](),
    },
    getAttribute: (name) => (attrMap.has(name) ? attrMap.get(name) : null),
    setAttribute: (name, val) => {
      attrMap.set(name, String(val));
      if (name === 'id') node.id = String(val);
      if (name === 'class') {
        node.className = String(val);
        classSet.clear();
        for (const tok of String(val).split(/\s+/).filter(Boolean)) classSet.add(tok);
      }
    },
    removeAttribute: (name) => attrMap.delete(name),
    getAttributeNames: () => [...attrMap.keys()],
    getBoundingClientRect: () => ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
    }),
    appendChild: (ch) => {
      ch.parentElement = node;
      ch.parentNode = node;
      node.children.push(ch);
      node.childNodes.push(ch);
      return ch;
    },
    insertBefore: (ch, ref) => {
      ch.parentElement = node;
      ch.parentNode = node;
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) {
        node.children.splice(idx, 0, ch);
        node.childNodes.splice(idx, 0, ch);
      } else {
        node.children.push(ch);
        node.childNodes.push(ch);
      }
      return ch;
    },
    remove: () => {
      if (node.parentNode) {
        const p = node.parentNode;
        p.children = p.children.filter(c => c !== node);
        p.childNodes = p.childNodes.filter(c => c !== node);
        node.parentNode = null;
        node.parentElement = null;
      }
    },
    querySelector: (sel) => {
      const all = node.querySelectorAll(sel);
      return all[0] || null;
    },
    querySelectorAll: (sel) => {
      const results = [];
      const matchOne = (el, s) => {
        const clean = s.trim();
        if (clean.startsWith('#')) return el.id === clean.slice(1);
        if (clean.startsWith('.')) return el.classList.contains(clean.slice(1));
        return el.tagName.toLowerCase() === clean.toLowerCase();
      };
      const walk = (el) => {
        for (const ch of el.children) {
          if (matchOne(ch, sel)) results.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return results;
    },
    closest: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  for (const ch of children) node.appendChild(ch);
  return node;
}

test('W74-1: Quadrant scatter dot & non-enclosing sibling shapes do not spoof SVG text background, while enclosing boxes still catch low contrast', () => {
  const dot = createMockNode('circle', {
    className: 'egd-widget-quad-dot',
    attrs: { fill: '#2D6A4F' },
    rect: { left: 120, top: 120, width: 14, height: 14 },
  });
  const labelBesideDot = createMockNode('text', {
    id: 'quad-label-1',
    className: 'egd-widget-quadrant-label',
    rect: { left: 142, top: 118, width: 88, height: 18 },
    textContent: '우선순위 과제',
  });
  const quadGroup = createMockNode('g', {
    rect: { left: 110, top: 110, width: 130, height: 32 },
    children: [dot, labelBesideDot],
  });

  // Positive control: enclosing box with truly low contrast against dark text MUST still fail.
  const darkBox = createMockNode('rect', {
    className: 'egd-widget-flow-box',
    attrs: { fill: '#2D6A4F' },
    rect: { left: 260, top: 100, width: 140, height: 48 },
  });
  const lowContrastText = createMockNode('text', {
    id: 'low-contrast-inside-box',
    rect: { left: 280, top: 114, width: 96, height: 18 },
    textContent: '낮은 대비 라벨',
  });
  const boxGroup = createMockNode('g', {
    rect: { left: 260, top: 100, width: 140, height: 48 },
    children: [darkBox, lowContrastText],
  });

  const svg = createMockNode('svg', {
    attrs: { viewBox: '0 0 460 220' },
    rect: { left: 0, top: 0, width: 460, height: 220 },
    children: [quadGroup, boxGroup],
  });
  const card = createMockNode('div', {
    id: 'card-quad-w74',
    rect: { left: 0, top: 0, width: 480, height: 260 },
    children: [svg],
  });

  const styleReader = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el === card) return { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(20, 26, 22)', fontSize: '14px' };
    if (el === dot || el === darkBox) return { display: 'inline', visibility: 'visible', opacity: '1', fill: 'rgb(45, 106, 79)', color: 'rgb(20, 26, 22)', fontSize: '14px' };
    if (tag === 'text') return { display: 'inline', visibility: 'visible', opacity: '1', fill: 'rgb(20, 26, 22)', color: 'rgb(20, 26, 22)', fontSize: '13px', fontWeight: '500' };
    return { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(20, 26, 22)', fontSize: '14px' };
  };

  const inv = extractVisualElementInventory(card, { cardId: 'card-quad-w74', getComputedStyle: styleReader });
  const quadEl = inv.elements.find(e => e.text === '우선순위 과제');
  const boxEl = inv.elements.find(e => e.text === '낮은 대비 라벨');
  assert.ok(quadEl && boxEl, 'Both SVG text elements must be extracted into inventory');
  const audit = auditVisualRegionGeometry(inv, { cardId: 'card-quad-w74' });
  const contrastDefects = audit.defects.filter(d => d.code === 'low_contrast');
  assert.equal(
    contrastDefects.some(d => d.elementId === quadEl.id),
    false,
    `Quadrant label beside dark dot must resolve card background, not dot fill; got: ${JSON.stringify(contrastDefects)}`,
  );
  assert.equal(
    contrastDefects.some(d => d.elementId === boxEl.id),
    true,
    `Text centered inside dark enclosing box MUST still report low_contrast; got: ${JSON.stringify(contrastDefects)}`,
  );
});

test('W74-2: diagram:graph >420px stage floor, svg_text_scaled_too_small defect-vs-warning split, and staggered narrative tolerance', () => {
  const mockDoc = {
    createElement: (tag) => createMockNode(tag),
    createElementNS: (_ns, tag) => createMockNode(tag),
  };
  const rendered = renderVisualWidget(mockDoc, {
    id: 'w74-graph',
    widgetType: 'diagram',
    variant: 'graph',
    title: '중형 그래프 테스트',
    nodes: [
      { id: 'n1', label: '수집 노드', sublabel: '입력 단계', tone: 'primary' },
      { id: 'n2', label: '처리 노드', sublabel: '변환 단계', tone: 'neutral' },
      { id: 'n3', label: '검증 노드', sublabel: '감사 단계', tone: 'good' },
    ],
    edges: [
      { from: 'n1', to: 'n2', label: '전달' },
      { from: 'n2', to: 'n3', label: '확인' },
    ],
  });
  const rootEl = rendered?.element || rendered?.bodyEl || rendered?.root || rendered;
  const stage = rootEl?.querySelector?.('.egd-widget-flow-stage');
  assert.ok(stage, 'diagram:graph must render .egd-widget-flow-stage');
  const minW = Number.parseFloat(String(stage.style.minWidth || stage.style['min-width'] || '0'));
  assert.ok(minW >= 260, `diagram:graph (>420px viewBox) must enforce readable 0.72x min-width floor (got min-width=${stage.style.minWidth})`);

  // Severe (< 7.5px) vs mild compact (7.5..9.5px) SVG downscale split
  const svgAudit = auditVisualRegionGeometry({
    cardId: 'card-svg-scale',
    cardRect: { left: 0, top: 0, right: 360, bottom: 260, width: 360, height: 260 },
    elements: [
      {
        id: 'svg-mild-compact',
        role: 'svg-text',
        text: '보조 라벨',
        rect: { left: 20, top: 40, right: 90, bottom: 54, width: 70, height: 14 },
        fontSizePx: 11,
        svgScale: 0.75, // 8.25px -> advisory warning (not blocking defect)
        zoom: 1,
        fg: { r: 20, g: 24, b: 22, a: 1 },
        bg: { r: 255, g: 255, b: 255, a: 1 },
      },
      {
        id: 'svg-severe-tiny',
        role: 'svg-text',
        text: '초소형 깨짐',
        rect: { left: 20, top: 90, right: 90, bottom: 102, width: 70, height: 12 },
        fontSizePx: 10,
        svgScale: 0.56, // 5.6px -> blocking defect
        zoom: 1,
        fg: { r: 20, g: 24, b: 22, a: 1 },
        bg: { r: 255, g: 255, b: 255, a: 1 },
      },
    ],
  }, { cardId: 'card-svg-scale' });
  assert.equal(
    svgAudit.defects.some(d => d.code === 'svg_text_scaled_too_small' && d.elementId === 'svg-severe-tiny'),
    true,
    '5.6px SVG downscale must remain a blocking defect',
  );
  assert.equal(
    svgAudit.defects.some(d => d.code === 'svg_text_scaled_too_small' && d.elementId === 'svg-mild-compact'),
    false,
    '8.25px mild compact SVG downscale must not be a blocking defect',
  );
  assert.equal(
    svgAudit.warnings.some(w => w.code === 'svg_text_scaled_too_small' && w.elementId === 'svg-mild-compact'),
    true,
    '8.25px mild compact SVG downscale must be recorded in warnings',
  );

  // Staggered vertically-overlapping 3-card chain vs true sharp left+upward reversal chain
  const staggeredAudit = auditVisualRegionGeometry({
    cardId: 'card-s1',
    cardRect: { left: 0, top: 200, right: 300, bottom: 440, width: 300, height: 240 },
    elements: [],
  }, {
    cardId: 'card-s1',
    cards: [
      // Staggered 3-card chain: s1 -> s2 (right) -> s3 (left but vertically overlapping s2: should NOT flag sharpUp)
      { id: 'card-s1', rect: { left: 0, top: 200, right: 300, bottom: 440, width: 300, height: 240 } },
      { id: 'card-s2', rect: { left: 400, top: 200, right: 700, bottom: 440, width: 300, height: 240 } },
      { id: 'card-s3', rect: { left: 100, top: 80, right: 400, bottom: 320, width: 300, height: 240 } },
      // True reversed 3-card chain: r1 -> r2 -> r3 (sharply left AND strictly above r2)
      { id: 'card-r1', rect: { left: 900, top: 440, right: 1200, bottom: 640, width: 300, height: 200 } },
      { id: 'card-r2', rect: { left: 1300, top: 440, right: 1600, bottom: 640, width: 300, height: 200 } },
      { id: 'card-r3', rect: { left: 900, top: 20, right: 1200, bottom: 220, width: 300, height: 200 } },
    ],
    connectors: [
      { id: 'conn-s1-s2', fromId: 'card-s1', toId: 'card-s2' },
      { id: 'conn-staggered', fromId: 'card-s2', toId: 'card-s3' },
      { id: 'conn-r1-r2', fromId: 'card-r1', toId: 'card-r2' },
      { id: 'conn-reversed', fromId: 'card-r2', toId: 'card-r3' },
    ],
  });
  const revIds = staggeredAudit.defects.filter(d => d.code === 'narrative_order_reversed').map(d => d.elementId);
  assert.equal(revIds.includes('card-s2'), false, `Vertically overlapping staggered flow must not false-positive; got: ${JSON.stringify(revIds)}`);
  assert.equal(revIds.includes('card-r2'), true, `True sharp left+upward reversal must still flag; got: ${JSON.stringify(revIds)}`);
});

test('W74-3: buildNarrowGapOuterBridgeGeom refuses obstacle-piercing bridges & tight-corridor routing avoids facing obstacles', () => {
  const fromRect = { x: 100, y: 200, width: 220, height: 140 };
  const toRect = { x: 640, y: 200, width: 220, height: 140 };
  const blocker = { x: 350, y: 180, width: 260, height: 190 };

  const routed = computeCanvasConnectorPath(fromRect, toRect, {
    obstacleRects: [blocker],
    obstacleTopChromePx: 32,
  });
  assert.equal(routed.detoured, true, 'Connector blocked by middle card must detour');

  // If outer-escape pill tries to force a raw cubic bridge directly through blocker, it must keep the clean routed geom
  const rejectedBridge = buildNarrowGapOuterBridgeGeom(
    routed,
    { x: 480, y: 270, outerEscaped: true, outerSide: 'bottom' },
    fromRect,
    toRect,
    [blocker],
  );
  assert.equal(rejectedBridge, routed, 'buildNarrowGapOuterBridgeGeom must refuse a cubic bridge that pierces non-endpoint obstacles');

  // Tight corridor (gap = 20px < M + 8): stubPoint must pick corridor midpoint without entering the facing obstacle
  const tightFrom = { x: 100, y: 200, width: 200, height: 120 };
  const tightTo = { x: 600, y: 200, width: 200, height: 120 };
  const tightBlocker = { x: 320, y: 160, width: 260, height: 220 }; // only 20px gap on both sides!
  const tightRouted = computeCanvasConnectorPath(tightFrom, tightTo, {
    obstacleRects: [tightBlocker],
    obstacleTopChromePx: 32,
  });
  assert.equal(tightRouted.detoured, true, 'Tight 20px corridor must still detour around facing obstacle');
  const pts = tightRouted.pathPoints || [];
  assert.ok(pts.length >= 4, 'Detoured path must include waypoint vertices');
  for (let i = 1; i < pts.length - 1; i += 1) {
    const inside = pts[i].x > tightBlocker.x && pts[i].x < tightBlocker.x + tightBlocker.width
      && pts[i].y > tightBlocker.y && pts[i].y < tightBlocker.y + tightBlocker.height;
    assert.equal(inside, false, `Detour waypoint #${i} (${pts[i].x},${pts[i].y}) must never pierce tightBlocker`);
  }

  // Audit #19 P1-1 & Audit #20 P1-1: <32px AND (topChrome, topChrome+8) vertical gaps + 10px tight corridor MUST detour
  const vertTight = computeCanvasConnectorPath(
    { x: 200, y: 100, width: 220, height: 100 },
    { x: 200, y: 440, width: 220, height: 100 },
    { obstacleRects: [{ x: 180, y: 220, width: 260, height: 160 }], obstacleTopChromePx: 32 },
  );
  assert.equal(vertTight.detoured, true, '20px vertical gap under 32px topChrome must still detour');

  const vertDeadZone1x = computeCanvasConnectorPath(
    { x: 200, y: 100, width: 220, height: 100 },
    { x: 200, y: 440, width: 220, height: 100 },
    { obstacleRects: [{ x: 180, y: 234, width: 260, height: 160 }], obstacleTopChromePx: 32 },
  );
  assert.equal(vertDeadZone1x.detoured, true, '34px vertical gap in (topChrome, topChrome+8) at 1.0x must still detour');

  const vertDefault24At135x = computeCanvasConnectorPath(
    { x: 200, y: 100, width: 220, height: 100 },
    { x: 200, y: 440, width: 220, height: 100 },
    { obstacleRects: [{ x: 180, y: 224, width: 260, height: 160 }], obstacleTopChromePx: 32 / 1.35 },
  );
  assert.equal(vertDefault24At135x.detoured, true, 'Default 24px vertical gap at 1.35x zoom (chromeTop=23.7px) must still detour');

  const tight10pxH = computeCanvasConnectorPath(
    { x: 100, y: 200, width: 200, height: 100 },
    { x: 600, y: 200, width: 200, height: 100 },
    { obstacleRects: [{ x: 310, y: 160, width: 260, height: 180 }] },
  );
  assert.equal(tight10pxH.detoured, true, '10px horizontal gap must detour via gap*0.5 without entering obstacle');

  // Audit #19 P1-2 & Audit #20 P3-2: pocket-below-to chromeTopPx-band-only guard + deconflictConnectorPillPlacements forwarding
  const pocketChromeBlocker = { x: 320, y: 230, width: 120, height: 100, chromeTopPx: 32 }; // expanded y=[198..330], disjoint from toRect y=[120..190]
  const pocketRejected = buildNarrowGapOuterBridgeGeom(
    routed,
    { x: 380, y: 215, outerEscaped: true, outerSide: 'pocket-below-to' },
    { x: 100, y: 100, width: 200, height: 220 },
    { x: 400, y: 120, width: 120, height: 70 },
    [pocketChromeBlocker],
  );
  assert.equal(pocketRejected, routed, 'pocket-below-to must refuse cubic bridge piercing non-overlapping obstacle chromeTopPx band');

  const deconflictEntries = [
    {
      item: { id: 'c1', label: '라벨 A' },
      geom: routed,
      fromRect,
      toRect,
      _routingObstacles: [blocker],
      resolvedPlacement: { x: 480, y: 270, outerEscaped: true, outerSide: 'bottom', placement: 'center', tight: false },
      occluded: false,
    },
    {
      item: { id: 'c2', label: '라벨 B' },
      geom: routed,
      fromRect,
      toRect,
      _routingObstacles: [blocker],
      resolvedPlacement: { x: 480, y: 270, outerEscaped: true, outerSide: 'bottom', placement: 'center', tight: false },
      occluded: false,
    },
  ];
  deconflictConnectorPillPlacements(deconflictEntries, { zoom: 1 });
  assert.equal(deconflictEntries[1].geom, routed, 'deconflictConnectorPillPlacements must forward _routingObstacles and keep detoured path');
});

test('W74-4: Off-screen viewport-culled Layer-2 chrome item still reserves its arithmetic 32px chrome-bar band (zero pill drop on pan)', () => {
  const l2Layer = createMockNode('div', { id: 'egd-card-chrome-layer' });
  // Card B sits between A and C; its chrome item is viewport-culled (hidden=true) when panned away at 1.35x.
  const culledBar = createMockNode('div', { className: 'egd-card-chrome-bar' });
  const culledItem = createMockNode('div', {
    className: 'egd-card-chrome-item',
    attrs: { 'data-card-id': 'card-mid' },
    hidden: true,
    children: [culledBar],
  });
  l2Layer.appendChild(culledItem);

  const canvasLayer = createMockNode('div', { id: 'egd-canvas-layer', rect: { left: 0, top: 0, width: 1440, height: 900 } });
  const root = createMockNode('html', {
    className: 'egd-design-virtual',
    attrs: { 'data-egd-card-chrome-layer': '1' },
    children: [canvasLayer, l2Layer],
  });
  const doc = {
    documentElement: root,
    getElementById: (id) => (id === 'egd-card-chrome-layer' ? l2Layer : (id === 'egd-canvas-layer' ? canvasLayer : null)),
    createElement: (tag) => createMockNode(tag),
    createElementNS: (_ns, tag) => createMockNode(tag),
  };

  const targets = [
    { kind: 'card', id: 'card-a', rect: { x: 590, y: 373, width: 280, height: 180 } },
    { kind: 'card', id: 'card-mid', rect: { x: 918, y: 373, width: 420, height: 290 } },
    { kind: 'card', id: 'card-c', rect: { x: 1441, y: 373, width: 470, height: 553 } },
  ];
  const byId = new Map(targets.map(t => [t.id, t.rect]));

  const ctrl = createCanvasConnectorController({
    document: doc,
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    canvasLayer,
    getZoom: () => 1.35,
    listTargets: () => targets,
    getTargetRect: (ep) => byId.get(ep?.id) || null,
  });
  ctrl.store.addConnector({ id: 'conn-a-c', from: { kind: 'card', id: 'card-a' }, to: { kind: 'card', id: 'card-c' }, label: '메모 근거' });
  ctrl.syncAll();

  const pillWrap = canvasLayer.querySelector('.egd-desk-connector-pill');
  assert.ok(pillWrap, 'Connector pill must be rendered');
  const pillY = Number.parseFloat(pillWrap.style.top);
  const pillX = Number.parseFloat(pillWrap.style.left);
  const pillOccluded = pillWrap.getAttribute('data-connector-occluded') === 'true' || pillWrap.hidden;
  // Mid card chrome bar at 1.35x spans world y = [373 - 32/1.35, 373] = [349.3, 373], x = [918, 1338].
  // Pill must either clear the chrome bar band (bottom < 349.3 or outside x range) OR be cleanly marked occluded.
  if (!pillOccluded && pillX >= 918 - 40 && pillX <= 1338 + 40) {
    const pillBottom = pillY + 12;
    assert.ok(
      pillBottom <= 349.5 || pillY - 12 >= 663,
      `Visible pill at (${pillX}, ${pillY}) must clear culled card-mid 32px chrome bar band [349.3..373]`,
    );
  }
});

test('W74-5: Overlay desk_audit_visual syncs connectors, schedules zoom sync, and uses getScreenCTM + absolute d-path parsing', () => {
  const src = fs.readFileSync(OVERLAY_JS_PATH, 'utf8');
  assert.match(src, /try\s*\{\s*state\.canvasConnectors\?\.syncAll\?\.\(\);\s*\}\s*catch\s*\{\}/, 'desk_audit_visual must sync connectors before sampling');
  assert.match(src, /if\s*\(zoomChanged\s*&&\s*state\.canvasConnectors\?\.scheduleSyncAll\)/, 'apply() must schedule connector sync when zoomChanged');
  assert.match(src, /typeof pathEl\.getScreenCTM === 'function'/, 'sampleConnectorSvgPoints must prefer pathEl.getScreenCTM()');
  assert.match(src, /\/\^\[MLQCZ\\s,\\d\.eE\+-\]\+\$\/\.test\(dAttr\)/, 'Absolute d-path parser must guard against lowercase/arc commands and fall back to getPointAtLength');
  assert.match(src, /const steps = 48;/, 'getPointAtLength fallback must sample 48 steps');
});
