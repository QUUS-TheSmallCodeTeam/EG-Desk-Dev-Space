// Wave 64A: Obstacle-Avoiding Connector Routing, Hub Port Spreading, Caching,
// Editorial Storyline Templates (swimlane, hero-grid), Joint Collision Repair,
// desk_arrange Storyline Wiring (HTTP/MCP/CLI), and Entity Frame Zero-Reflow In-Place SVG Diffing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import * as Connectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import {
  createDeskToolsHttpHandler,
  validateDeskArrangePayload,
} from '../helper/egdesk-desk-tools-http.mjs';
import {
  DESK_MCP_TOOLS,
  createDeskMcpServer,
} from '../helper/egdesk-desk-mcp-core.mjs';
import {
  EGDESK_GUIDANCE_RULES_BUDGET_BYTES,
  loadEgdeskWorkingRules,
} from '../helper/egdesk-mcp-core.mjs';
import { runDeskCli } from './egdesk-desk-cli.mjs';

function rectOverlapPx2(a, b) {
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function segmentIntersectsRect(x1, y1, x2, y2, r, pad = 0) {
  const minX = r.x - pad;
  const maxX = r.x + r.width + pad;
  const minY = r.y - pad;
  const maxY = r.y + r.height + pad;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, x1 - minX) && clip(dx, maxX - x1) && clip(-dy, y1 - minY) && clip(dy, maxY - y1) && t0 <= t1;
}

function pointToPolylineDist(px, py, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2)) : 0;
    const cx = a.x + dx * t;
    const cy = a.y + dy * t;
    best = Math.min(best, Math.hypot(px - cx, py - cy));
  }
  return best;
}

function createInstrumentableDom() {
  const nodesById = new Map();
  let gbcrCalls = 0;
  let gcsCalls = 0;

  function makeNode(tag = 'div', ns = null) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      namespaceURI: ns,
      id: '',
      type: '',
      hidden: false,
      style: {},
      dataset: {},
      children: [],
      parentNode: null,
      _text: '',
      _rect: null,
      _gbcrCount: 0,
      _getAttrNamesCount: 0,
      _setAttrCount: 0,
      _removeAttrCount: 0,
      get firstChild() { return el.children[0] || null; },
      get nextSibling() {
        if (!el.parentNode) return null;
        const i = el.parentNode.children.indexOf(el);
        return i >= 0 ? (el.parentNode.children[i + 1] || null) : null;
      },
      get isConnected() {
        let cur = el;
        while (cur.parentNode) cur = cur.parentNode;
        return cur.tagName === 'HTML';
      },
      get textContent() { return el._text; },
      set textContent(v) { el._text = String(v ?? ''); },
      get className() { return Array.from(classes).join(' '); },
      set className(val) {
        classes.clear();
        for (const p of String(val || '').split(/\s+/).filter(Boolean)) classes.add(p);
      },
      classList: {
        add: (...cs) => { for (const c of cs) if (c) classes.add(c); },
        remove: (...cs) => { for (const c of cs) classes.delete(c); },
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
      },
      setAttribute(k, v) {
        el._setAttrCount += 1;
        const s = String(v);
        attrs.set(k, s);
        if (k === 'id') { el.id = s; nodesById.set(s, el); }
        if (k === 'class') el.className = s;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          el.dataset[camel] = s;
        }
      },
      getAttribute(k) {
        if (k === 'id') return el.id || null;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      getAttributeNames() {
        el._getAttrNamesCount += 1;
        return Array.from(attrs.keys());
      },
      removeAttribute(k) {
        el._removeAttrCount += 1;
        attrs.delete(k);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete el.dataset[camel];
        }
      },
      getBoundingClientRect() {
        gbcrCalls += 1;
        el._gbcrCount += 1;
        return el._rect || { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
      },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = el;
        el.children.push(child);
        if (child.id) nodesById.set(child.id, child);
        return child;
      },
      insertBefore(child, ref) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = el;
        const idx = ref ? el.children.indexOf(ref) : -1;
        if (idx >= 0) el.children.splice(idx, 0, child);
        else el.children.push(child);
        if (child.id) nodesById.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx >= 0) el.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      replaceChildren(...items) {
        for (const c of [...el.children]) c.parentNode = null;
        el.children.length = 0;
        for (const it of items) el.appendChild(it);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (sel.startsWith('.') && c.classList.contains(sel.slice(1))) out.push(c);
            else if (sel.startsWith('#') && c.id === sel.slice(1)) out.push(c);
            else if (sel.startsWith('[data-testid="') && c.getAttribute('data-testid') === sel.slice(14, -2)) out.push(c);
            else if (c.tagName.toLowerCase() === sel.toLowerCase()) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    };
    return el;
  }

  const documentElement = makeNode('html');
  const body = makeNode('body');
  documentElement.appendChild(body);

  const doc = {
    documentElement,
    body,
    createElement: (t) => makeNode(t),
    createElementNS: (ns, t) => makeNode(t, ns),
    getElementById: (id) => {
      const hit = nodesById.get(id);
      if (hit && hit.isConnected) return hit;
      return documentElement.querySelector(`#${id}`);
    },
    querySelector: (s) => documentElement.querySelector(s),
    querySelectorAll: (s) => documentElement.querySelectorAll(s),
  };

  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    getComputedStyle(el) {
      gcsCalls += 1;
      if (el?._throwOnGcs) throw new Error('Forbidden getComputedStyle() call on cached element');
      return { display: 'block', visibility: 'visible', opacity: '1' };
    },
    addEventListener() {},
    removeEventListener() {},
  };

  return {
    doc,
    win,
    documentElement,
    body,
    registerId(el) { if (el?.id) nodesById.set(el.id, el); },
    getMetrics: () => ({ gbcrCalls, gcsCalls }),
    resetMetrics: () => { gbcrCalls = 0; gcsCalls = 0; },
  };
}

function makeCliCapture() {
  let out = '';
  let err = '';
  return {
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
    getOut: () => out,
    getErr: () => err,
  };
}

// ============================================================================
// 1. Obstacle-Avoiding Connector Routing (`EGDeskCanvasConnectors.sys.mjs`)
// ============================================================================
test('Wave 64A-1: computeCanvasConnectorPath routes cleanly around intervening obstacles (0px² intersection, >=24px margin, pill on curve)', () => {
  const cardA = { x: 80, y: 200, width: 260, height: 180 };
  const cardB = { x: 420, y: 190, width: 280, height: 200 }; // directly blocking A -> C
  const cardC = { x: 780, y: 200, width: 260, height: 180 };

  // Without obstacleRects: classic direct Bezier preserved
  const direct = Connectors.computeCanvasConnectorPath(cardA, cardC);
  assert.match(direct.d, /^M 340 290 C /);
  assert.equal(direct.detoured, undefined);

  // With intervening obstacleRects: detours cleanly around cardB
  const detoured = Connectors.computeCanvasConnectorPath(cardA, cardC, {
    obstacleRects: [cardB],
  });
  assert.equal(detoured.detoured, true, 'must flag detoured: true when direct Bezier hits obstacle');
  assert.match(detoured.d, /^M 340 290 L .* Q .* L 780 290$/, `expected rounded-orthogonal detour path, got: ${detoured.d}`);
  assert.ok(Array.isArray(detoured.pathPoints) && detoured.pathPoints.length >= 6, 'returns sampled pathPoints');
  assert.equal(detoured.pillX, detoured.midpoint.x);
  assert.equal(detoured.pillY, detoured.midpoint.y);

  // Every segment of the detoured path has 0px² intersection with cardB AND maintains >= 23.5px margin
  for (let i = 0; i < detoured.pathPoints.length - 1; i += 1) {
    const p1 = detoured.pathPoints[i];
    const p2 = detoured.pathPoints[i + 1];
    assert.equal(
      segmentIntersectsRect(p1.x, p1.y, p2.x, p2.y, cardB, 23),
      false,
      `detour segment (${p1.x},${p1.y})->(${p2.x},${p2.y}) must clear blocking cardB by >= 24px`,
    );
  }

  // Detoured pill lies ON the detoured path (0px detachment) AND has 0px² overlap with cardB
  const distToPath = pointToPolylineDist(detoured.pillX, detoured.pillY, detoured.pathPoints);
  assert.ok(distToPath <= 0.5, `detoured pill (${detoured.pillX},${detoured.pillY}) must lie directly on routed path (dist=${distToPath})`);
  const pillBox = Connectors.computeConnectorPillWorldBox({ x: detoured.pillX, y: detoured.pillY }, { label: '근거 전달' });
  const pillRect = {
    x: pillBox.x - pillBox.halfWidth,
    y: pillBox.y - pillBox.halfHeight,
    width: pillBox.halfWidth * 2,
    height: pillBox.halfHeight * 2,
  };
  assert.equal(rectOverlapPx2(pillRect, cardB), 0, 'detoured pill must have 0px² overlap with blocking cardB');

  // Vertical skip-card obstacle detour (Card Top -> [Card Mid] -> Card Bottom)
  const vTop = { x: 200, y: 60, width: 260, height: 140 };
  const vMid = { x: 200, y: 260, width: 260, height: 160 };
  const vBot = { x: 200, y: 480, width: 260, height: 140 };
  const vDetour = Connectors.computeCanvasConnectorPath(vTop, vBot, { obstacleRects: [vMid] });
  assert.equal(vDetour.detoured, true);
  for (let i = 0; i < vDetour.pathPoints.length - 1; i += 1) {
    const p1 = vDetour.pathPoints[i];
    const p2 = vDetour.pathPoints[i + 1];
    assert.equal(segmentIntersectsRect(p1.x, p1.y, p2.x, p2.y, vMid, 23), false, 'vertical detour clears middle card by >= 24px');
  }
  assert.ok(pointToPolylineDist(vDetour.pillX, vDetour.pillY, vDetour.pathPoints) <= 0.5, 'vertical detoured pill sits on curve');

  // Negative control: clear corridor with far-away obstacle stays direct cubic Bezier
  const clearPath = Connectors.computeCanvasConnectorPath(cardA, cardC, {
    obstacleRects: [{ x: 420, y: 700, width: 260, height: 180 }],
  });
  assert.equal(clearPath.detoured, undefined);
  assert.match(clearPath.d, /^M 340 290 C /);

  // Negative control: live controller routes open-card connector around intervening 3rd card
  const dom = createInstrumentableDom();
  const canvasLayer = dom.doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  dom.body.appendChild(canvasLayer);
  const elA = dom.doc.createElement('div'); elA.id = 'card-a'; canvasLayer.appendChild(elA);
  const elB = dom.doc.createElement('div'); elB.id = 'card-b'; canvasLayer.appendChild(elB);
  const elC = dom.doc.createElement('div'); elC.id = 'card-c'; canvasLayer.appendChild(elC);
  const targetList = [
    { kind: 'card', id: 'card-a', element: elA, rect: cardA },
    { kind: 'card', id: 'card-b', element: elB, rect: cardB },
    { kind: 'card', id: 'card-c', element: elC, rect: cardC },
  ];
  const ctrl = Connectors.createCanvasConnectorController({
    document: dom.doc,
    window: dom.win,
    canvasLayer,
    getTargetRect: (_k, id) => targetList.find(t => t.id === id)?.rect || null,
    listTargets: () => targetList,
    getZoom: () => 1,
  });
  ctrl.store.addConnector({ id: 'skip-ac', from: 'card-a', to: 'card-c', label: '건너뛴 연결', state: 'active' });
  assert.equal(ctrl.syncAll(), 1);
  const pathEl = canvasLayer.querySelector('.egd-desk-connector-path');
  const pillEl = canvasLayer.querySelector('.egd-desk-connector-pill');
  assert.match(pathEl.getAttribute('d'), /^M 340 290 L .* Q .* L 780 290$/);
  const renderedPillY = Number.parseFloat(pillEl.style.top);
  assert.ok(renderedPillY <= cardB.y - 24 || renderedPillY >= cardB.y + cardB.height + 24,
    `live detoured pill Y (${renderedPillY}) clears blocking cardB [${cardB.y}, ${cardB.y + cardB.height}]`);
  ctrl.dispose();
});

// ============================================================================
// 2. Hub Fan-Out / Fan-In Port Spreading (`EGDeskCanvasConnectors.sys.mjs`)
// ============================================================================
test('Wave 64A-2: Hub fan-out distributes 4 same-side connectors across middle 60% in monotonic orthogonal peer order', () => {
  const dom = createInstrumentableDom();
  const canvasLayer = dom.doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  dom.body.appendChild(canvasLayer);

  const hubRect = { x: 80, y: 200, width: 260, height: 300 }; // right edge x=340, middle 60% Y = [260, 440]
  const targets = [
    { id: 'hub', rect: hubRect },
    // Intentionally insert in scrambled Y order to prove peer-Y sorting!
    { id: 't3', rect: { x: 520, y: 400, width: 240, height: 120 } }, // centerY = 460
    { id: 't1', rect: { x: 520, y: 80, width: 240, height: 120 } },  // centerY = 140
    { id: 't4', rect: { x: 520, y: 560, width: 240, height: 120 } }, // centerY = 620
    { id: 't2', rect: { x: 520, y: 240, width: 240, height: 120 } }, // centerY = 300
  ].map((entry) => {
    const el = dom.doc.createElement('div');
    el.id = entry.id;
    canvasLayer.appendChild(el);
    return { kind: 'card', id: entry.id, element: el, rect: entry.rect };
  });

  const ctrl = Connectors.createCanvasConnectorController({
    document: dom.doc,
    window: dom.win,
    canvasLayer,
    getTargetRect: (_k, id) => targets.find(t => t.id === id)?.rect || null,
    listTargets: () => targets,
    getZoom: () => 1,
  });

  ctrl.store.addConnector({ id: 'e-t3', from: { kind: 'card', id: 'hub', side: 'right' }, to: { kind: 'card', id: 't3', side: 'left' }, label: '분기 3' });
  ctrl.store.addConnector({ id: 'e-t1', from: { kind: 'card', id: 'hub', side: 'right' }, to: { kind: 'card', id: 't1', side: 'left' }, label: '분기 1' });
  ctrl.store.addConnector({ id: 'e-t4', from: { kind: 'card', id: 'hub', side: 'right' }, to: { kind: 'card', id: 't4', side: 'left' }, label: '분기 4' });
  ctrl.store.addConnector({ id: 'e-t2', from: { kind: 'card', id: 'hub', side: 'right' }, to: { kind: 'card', id: 't2', side: 'left' }, label: '분기 2' });
  assert.equal(ctrl.syncAll(), 4);

  const startYById = new Map();
  for (const g of canvasLayer.querySelectorAll('.egd-desk-connector-group')) {
    const cid = g.getAttribute('data-connector-id');
    const d = g.querySelector('.egd-desk-connector-path').getAttribute('d');
    const m = /^M\s+([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)/.exec(d);
    assert.ok(m, `valid path start for ${cid}: ${d}`);
    assert.equal(Number(m[1]), 340, `${cid} exits right edge x=340`);
    startYById.set(cid, Number(m[2]));
  }

  const orderedYs = [startYById.get('e-t1'), startYById.get('e-t2'), startYById.get('e-t3'), startYById.get('e-t4')];
  assert.equal(new Set(orderedYs).size, 4, `all 4 hub ports must be distinct (got ${orderedYs.join(',')})`);
  for (let i = 1; i < orderedYs.length; i += 1) {
    assert.ok(orderedYs[i] > orderedYs[i - 1], `hub ports must be strictly monotonically increasing by peer Y: ${orderedYs.join(' < ')}`);
  }
  const minY = hubRect.y + hubRect.height * 0.2;
  const maxY = hubRect.y + hubRect.height * 0.8;
  assert.equal(orderedYs[0], minY, `top port anchors at 20% (${minY})`);
  assert.equal(orderedYs[3], maxY, `bottom port anchors at 80% (${maxY})`);
  // Even spacing: (440 - 260) / 3 = 60px
  assert.equal(orderedYs[1] - orderedYs[0], 60);
  assert.equal(orderedYs[2] - orderedYs[1], 60);
  assert.equal(orderedYs[3] - orderedYs[2], 60);

  ctrl.dispose();
});

// ============================================================================
// 3. `syncAll()` Performance Caching & Pill Attribute Dirty-Check
// ============================================================================
test('Wave 64A-3: syncAll caches safe chrome rects, avoids frame-header reflows, and dirty-checks unchanged pills', () => {
  const dom = createInstrumentableDom();
  const canvasLayer = dom.doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  dom.body.appendChild(canvasLayer);

  const rail = dom.doc.createElement('div');
  rail.id = 'egd-desk-rail';
  rail._rect = { left: 0, top: 0, width: 1440, height: 52, right: 1440, bottom: 52 };
  dom.body.appendChild(rail);
  dom.registerId(rail);

  const hud = dom.doc.createElement('div');
  hud.id = 'egd-hud';
  hud._rect = { left: 1080, top: 0, width: 360, height: 52, right: 1440, bottom: 52 };
  dom.body.appendChild(hud);
  dom.registerId(hud);

  const bag = dom.doc.createElement('div');
  bag.id = 'egd-preset-bag';
  bag._rect = { left: 12, top: 64, width: 80, height: 320, right: 92, bottom: 384 };
  dom.body.appendChild(bag);
  dom.registerId(bag);

  // Mount an Entity Frame with header that THROWS on getBoundingClientRect / getComputedStyle
  const efLayer = dom.doc.createElement('div');
  efLayer.id = 'egd-entity-frames-layer';
  const frameEl = dom.doc.createElement('div');
  frameEl.className = 'egd-entity-frame';
  frameEl.setAttribute('data-frame-id', 'ef-1');
  frameEl.style.left = '80px';
  frameEl.style.top = '120px';
  frameEl.style.width = '360px';
  const headerEl = dom.doc.createElement('div');
  headerEl.className = 'egd-entity-frame-header';
  headerEl._throwOnGcs = true;
  headerEl.getBoundingClientRect = () => { throw new Error('Forbidden getBoundingClientRect() on entity-frame-header'); };
  frameEl.appendChild(headerEl);
  efLayer.appendChild(frameEl);
  canvasLayer.appendChild(efLayer);
  dom.registerId(efLayer);

  const cardA = dom.doc.createElement('div'); cardA.id = 'c-a'; canvasLayer.appendChild(cardA);
  const cardB = dom.doc.createElement('div'); cardB.id = 'c-b'; canvasLayer.appendChild(cardB);
  const rects = {
    'c-a': { x: 140, y: 200, width: 260, height: 180 },
    'c-b': { x: 520, y: 200, width: 260, height: 180 },
  };
  const ctrl = Connectors.createCanvasConnectorController({
    document: dom.doc,
    window: dom.win,
    canvasLayer,
    getTargetRect: (_k, id) => rects[id] || null,
    listTargets: () => [
      { kind: 'card', id: 'c-a', element: cardA, rect: rects['c-a'] },
      { kind: 'card', id: 'c-b', element: cardB, rect: rects['c-b'] },
      { kind: 'frame', id: 'ef-1', element: frameEl, rect: { x: 80, y: 120, width: 360, height: 300 } },
    ],
    getZoom: () => 1,
    clientToWorld: (x, y) => ({ x, y }),
  });

  ctrl.store.addConnector({ id: 'conn-cache', from: 'c-a', to: 'c-b', label: '캐시 검증', state: 'idle' });
  assert.doesNotThrow(() => ctrl.syncAll(), 'initial syncAll must not trigger throwing header layout queries');

  const pillEl = canvasLayer.querySelector('.egd-desk-connector-pill');
  assert.ok(pillEl);
  assert.equal(dom.getMetrics().gcsCalls, 0, '0 getComputedStyle() calls on entity-frame-header');
  assert.equal(rail._gbcrCount, 1, 'safe chrome rail measured once on cold cache');
  assert.equal(bag._gbcrCount, 1, 'safe chrome bag measured once on cold cache');

  // Reset counters and run 10 unchanged syncAll() ticks
  dom.resetMetrics();
  rail._gbcrCount = 0;
  bag._gbcrCount = 0;
  pillEl._getAttrNamesCount = 0;
  pillEl._setAttrCount = 0;
  pillEl._removeAttrCount = 0;

  for (let i = 0; i < 10; i += 1) {
    ctrl.syncAll();
  }

  assert.equal(rail._gbcrCount, 0, 'cached safe-bar rail executes 0 getBoundingClientRect() across 10 unchanged ticks');
  assert.equal(bag._gbcrCount, 0, 'cached safe-bar bag executes 0 getBoundingClientRect() across 10 unchanged ticks');
  assert.equal(dom.getMetrics().gbcrCalls, 0, '0 total getBoundingClientRect() calls across 10 unchanged ticks');
  assert.equal(dom.getMetrics().gcsCalls, 0, '0 total getComputedStyle() calls across 10 unchanged ticks');
  assert.equal(pillEl._getAttrNamesCount, 0, 'unchanged pill skips getAttributeNames() completely');
  assert.equal(pillEl._setAttrCount, 0, 'unchanged pill executes 0 setAttribute() calls');
  assert.equal(pillEl._removeAttrCount, 0, 'unchanged pill executes 0 removeAttribute() calls');

  // Viewport resize invalidates safe-chrome cache exactly once
  dom.win.innerWidth = 1280;
  ctrl.syncAll();
  assert.equal(rail._gbcrCount, 1, 'viewport resize re-measures rail once');
  ctrl.syncAll();
  assert.equal(rail._gbcrCount, 1, 'subsequent tick at new viewport stays cached');

  // Mutating connector state updates pill cleanly once, then stays dirty-clean
  ctrl.store.updateConnector('conn-cache', { state: 'done' });
  ctrl.syncAll();
  assert.equal(pillEl.getAttribute('data-connector-state'), 'done');
  pillEl._getAttrNamesCount = 0;
  pillEl._setAttrCount = 0;
  ctrl.syncAll();
  assert.equal(pillEl._getAttrNamesCount, 0);
  assert.equal(pillEl._setAttrCount, 0);

  ctrl.dispose();
});

// ============================================================================
// 4. Editorial Storyline Templates + Crossing Penalty + Joint Collision Repair
// ============================================================================
test('Wave 64A-4: planStorylineSequenceLayout swimlane & hero-grid, hub-and-spoke >4 clockwise order, stronger crossing penalty, and planJointCardCollisionRepair', () => {
  assert.deepEqual(
    CanvasLayout.STORYLINE_LAYOUT_PATTERNS,
    ['row', 'grid', 'hub-and-spoke', 'compare-pair', 'swimlane', 'hero-grid'],
  );

  const topo = CanvasLayout.computeBoardTopography({
    cards: [
      { id: 'existing-anchor', kind: 'browser', title: '기준', rect: { x: 60, y: 120, width: 320, height: 220 } },
    ],
    frames: [
      { id: 'ef-existing', title: '기존 프레임', rect: { x: 60, y: 420, width: 320, height: 200 }, memberIds: [] },
    ],
    viewport: { width: 1600, height: 960 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });

  // (a) swimlane template with explicit chapter grouping & uneven heights
  const swimItems = [
    { id: 's1', width: 320, height: 180, chapter: '수집' },
    { id: 's2', width: 360, height: 240, chapter: '수집' },
    { id: 's3', width: 300, height: 200, chapter: '검증' },
    { id: 's4', width: 340, height: 260, chapter: '검증' },
    { id: 's5', width: 320, height: 190, chapter: '승인' },
  ];
  const swimPlan = CanvasLayout.planStorylineSequenceLayout({
    items: swimItems,
    template: 'swimlane',
    topography: topo,
    anchorId: 'existing-anchor',
    gap: 32, // must enforce >= 48px connector aisles in swimlane!
  });
  assert.equal(swimPlan.ok, true);
  assert.equal(swimPlan.pattern, 'swimlane');
  assert.equal(swimPlan.overlapPx2, 0);
  assert.equal(swimPlan.hudOverlapPx2, 0);
  assert.equal(swimPlan.placements.length, 5);
  assert.equal(swimPlan.lanes.length, 3);

  const byId = new Map(swimPlan.placements.map(p => [p.id, p]));
  // Row baseline alignment within each swimlane (no ragged uneven bottoms!)
  assert.equal(byId.get('s1').y, byId.get('s2').y, 'lane 1 top-aligned');
  assert.equal(byId.get('s1').height, byId.get('s2').height, 'lane 1 height-normalized');
  assert.equal(byId.get('s1').y + byId.get('s1').height, byId.get('s2').y + byId.get('s2').height, 'lane 1 bottom baseline aligned');
  assert.equal(byId.get('s3').y, byId.get('s4').y, 'lane 2 top-aligned');
  assert.equal(byId.get('s3').height, byId.get('s4').height, 'lane 2 height-normalized');
  // Column tracks aligned across swimlanes
  assert.equal(byId.get('s1').x, byId.get('s3').x, 'column 0 aligned across lanes');
  assert.equal(byId.get('s1').x, byId.get('s5').x, 'column 0 aligned to lane 3');
  assert.equal(byId.get('s2').x, byId.get('s4').x, 'column 1 aligned across lanes');
  // >= 48px horizontal & vertical connector aisles (including 32px chrome top bar!)
  assert.ok(byId.get('s2').x - (byId.get('s1').x + byId.get('s1').width) >= 48, 'swimlane horizontal aisle >= 48px');
  assert.ok((byId.get('s3').y - 32) - (byId.get('s1').y + byId.get('s1').height) >= 48, 'swimlane vertical aisle >= 48px');

  // Exhaustive 0px² pairwise & board overlap check
  const swimFps = swimPlan.placements.map(p => ({ x: p.x, y: p.y - 32, width: p.width, height: p.height + 32 }));
  for (let i = 0; i < swimFps.length; i += 1) {
    for (let j = i + 1; j < swimFps.length; j += 1) {
      assert.equal(rectOverlapPx2(swimFps[i], swimFps[j]), 0);
    }
    for (const c of topo.cards) assert.equal(rectOverlapPx2(swimFps[i], c.footprint), 0);
    for (const f of topo.frames) assert.equal(rectOverlapPx2(swimFps[i], f.rect), 0);
  }

  // (b) hero-grid template (top hero + height-normalized supporting grid below)
  const heroItems = [
    { id: 'hero', width: 520, height: 260 },
    { id: 'sup-1', width: 300, height: 180 },
    { id: 'sup-2', width: 320, height: 230 },
    { id: 'sup-3', width: 290, height: 200 },
    { id: 'sup-4', width: 310, height: 210 },
  ];
  const heroPlan = CanvasLayout.planStorylineSequenceLayout({
    items: heroItems,
    pattern: 'hero-grid',
    topography: topo,
    gap: 24, // enforced >= 48px
  });
  assert.equal(heroPlan.ok, true);
  assert.equal(heroPlan.pattern, 'hero-grid');
  assert.equal(heroPlan.overlapPx2, 0);
  assert.equal(heroPlan.hudOverlapPx2, 0);
  const hById = new Map(heroPlan.placements.map(p => [p.id, p]));
  const hero = hById.get('hero');
  const sup1 = hById.get('sup-1');
  const sup2 = hById.get('sup-2');
  const sup3 = hById.get('sup-3');
  const sup4 = hById.get('sup-4');
  // Hero sits above supporting grid and spans full grid width
  assert.ok((sup1.y - 32) - (hero.y + hero.height) >= 48, 'hero-to-grid vertical aisle >= 48px');
  assert.equal(hero.x, sup1.x, 'hero left-aligned with grid col 0');
  assert.equal(hero.x + hero.width, sup2.x + sup2.width, 'hero right-aligned with grid col 1');
  // Supporting rows have identical baselines & >= 48px aisles
  assert.equal(sup1.y, sup2.y);
  assert.equal(sup1.height, sup2.height, 'supporting row 0 height-normalized');
  assert.equal(sup3.y, sup4.y);
  assert.equal(sup3.height, sup4.height, 'supporting row 1 height-normalized');
  assert.ok(sup2.x - (sup1.x + sup1.width) >= 48, 'hero-grid horizontal aisle >= 48px');
  assert.ok((sup3.y - 32) - (sup1.y + sup1.height) >= 48, 'hero-grid vertical aisle >= 48px');

  // (b2) hero-grid left hero mode
  const heroLeftPlan = CanvasLayout.planStorylineSequenceLayout({
    items: heroItems.slice(0, 3),
    pattern: 'hero-grid',
    heroPosition: 'left',
    topography: { cards: [], frames: [], viewport: { width: 1600, height: 960 } },
    gap: 48,
  });
  assert.equal(heroLeftPlan.ok, true);
  assert.ok(heroLeftPlan.placements[1].x >= heroLeftPlan.placements[0].x + heroLeftPlan.placements[0].width + 48);

  // (c) hub-and-spoke with 6 spokes (> 4): strictly clockwise reading order & 0px² overlaps
  const hubItems = Array.from({ length: 7 }, (_, i) => ({
    id: i === 0 ? 'center-hub' : `spoke-${i}`,
    width: i === 0 ? 320 : 240,
    height: i === 0 ? 200 : 160,
  }));
  const hubPlan = CanvasLayout.planStorylineSequenceLayout({
    items: hubItems,
    pattern: 'hub-and-spoke',
    topography: { cards: [], frames: [], viewport: { width: 1600, height: 1000 } },
    gap: 48,
  });
  assert.equal(hubPlan.ok, true);
  assert.equal(hubPlan.overlapPx2, 0);
  const hubFps = hubPlan.placements.map(p => ({ x: p.x, y: p.y - 32, width: p.width, height: p.height + 32 }));
  for (let i = 0; i < hubFps.length; i += 1) {
    for (let j = i + 1; j < hubFps.length; j += 1) {
      assert.equal(rectOverlapPx2(hubFps[i], hubFps[j]), 0, `hub-and-spoke ${i} and ${j} must not overlap`);
    }
  }
  const hCenter = {
    x: hubPlan.placements[0].x + hubPlan.placements[0].width / 2,
    y: hubPlan.placements[0].y + hubPlan.placements[0].height / 2,
  };
  // Clockwise angle starting at 12 o'clock (0..360 deg):
  const clockwiseDeg = (p) => {
    const rad = Math.atan2((p.y + p.height / 2) - hCenter.y, (p.x + p.width / 2) - hCenter.x);
    return (rad * (180 / Math.PI) + 90 + 360) % 360;
  };
  const spokeAngles = hubPlan.placements.slice(1).map(clockwiseDeg);
  for (let i = 1; i < spokeAngles.length; i += 1) {
    assert.ok(
      spokeAngles[i] > spokeAngles[i - 1],
      `>4 spokes must advance strictly clockwise from 12 o'clock: ${spokeAngles.map(a => a.toFixed(1)).join(' < ')}`,
    );
  }

  // (d) Stronger crossing penalty (-28 per crossing, capped -84) in resolveContextualPlacement
  // Anchor card A sits on left; connector B -> C crosses directly through the right-hand pocket of A!
  const crossTopo = CanvasLayout.computeBoardTopography({
    cards: [
      { id: 'card-anchor', kind: 'browser', title: '기준', rect: { x: 100, y: 260, width: 260, height: 180 } },
      { id: 'wire-top', kind: 'memo', title: '상단', rect: { x: 460, y: 80, width: 180, height: 100 } },
      { id: 'wire-bot', kind: 'memo', title: '하단', rect: { x: 460, y: 520, width: 180, height: 100 } },
    ],
    connectors: [
      { id: 'cross-1', from: 'wire-top', to: 'wire-bot', label: '세로 흐름 1' },
      { id: 'cross-2', from: 'wire-bot', to: 'wire-top', label: '세로 흐름 2' },
    ],
    viewport: { width: 1600, height: 960 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const placed = CanvasLayout.resolveContextualPlacement(crossTopo, {
    anchorIds: ['card-anchor'],
    relation: 'explain-beside',
    size: { width: 280, height: 180 },
    minGap: 48,
  });
  assert.equal(placed.action, 'place');
  // The right-hand pocket (x=408..688, y=260..440) crosses the vertical connector at x=550; crossing-free pocket (below/left) must win!
  const chosenFp = { x: placed.geometry.x, y: placed.geometry.y - 32, width: placed.geometry.width, height: placed.geometry.height + 32 };
  const crossesWire = segmentIntersectsRect(550, 130, 550, 570, chosenFp, 0);
  assert.equal(crossesWire, false, `crossing-free pocket must beat connector-crossing pocket (placed at ${JSON.stringify(placed.geometry)})`);

  // (e) planJointCardCollisionRepair resolves 4 colliding cards jointly with 0 residual collisions
  assert.equal(typeof CanvasLayout.planJointCardCollisionRepair, 'function');
  const colliding4 = [
    { id: 'c1', x: 120, y: 140, width: 300, height: 200 },
    { id: 'c2', x: 150, y: 152, width: 300, height: 200 },
    { id: 'c3', x: 180, y: 160, width: 300, height: 200 },
    { id: 'c4', x: 120, y: 140, width: 300, height: 200 }, // exact duplicate overlap with c1
  ];
  const repaired = CanvasLayout.planJointCardCollisionRepair(colliding4, { gap: 48, grid: 24, pinnedIds: ['c1'] });
  assert.equal(repaired.ok, true);
  assert.equal(repaired.residualCollisions, 0, '0 residual collisions across all 4 cards');
  assert.equal(repaired.overlapPx2, 0, '0px² pairwise footprint overlap');
  assert.equal(repaired.placements.length, 4);
  // Pinned c1 stays anchored
  const rById = new Map(repaired.placements.map(p => [p.id, p]));
  assert.equal(rById.get('c1').x, 120);
  assert.equal(rById.get('c1').y, 140);
  // Exhaustive pairwise check across all C(4,2) = 6 pairs: >= 48px footprint clearance!
  const repFps = repaired.placements.map(p => ({ id: p.id, x: p.x, y: p.y - 32, width: p.width, height: p.height + 32 }));
  for (let i = 0; i < repFps.length; i += 1) {
    for (let j = i + 1; j < repFps.length; j += 1) {
      assert.equal(rectOverlapPx2(repFps[i], repFps[j]), 0, `${repFps[i].id} and ${repFps[j].id} overlap after joint repair`);
      const padA = { x: repFps[i].x - 24, y: repFps[i].y - 24, width: repFps[i].width + 48, height: repFps[i].height + 48 };
      assert.equal(rectOverlapPx2(padA, repFps[j]), 0, `${repFps[i].id} and ${repFps[j].id} maintain >= 48px aisle`);
    }
  }
});

// ============================================================================
// 5. `desk_arrange` Storyline Wiring (HTTP + MCP + CLI) & Frozen 7-Tool / Budget Guards
// ============================================================================
test('Wave 64A-5: desk_arrange mode:storyline validation, live/dryRun HTTP+MCP routing, CLI --storyline & vpc-proposals, 7-tool freeze, and working rules <= 8,000 B', async () => {
  // (a) Frozen 7-tool MCP surface unchanged & working rules strictly <= 8,000 B
  assert.equal(DESK_MCP_TOOLS.length, 7, 'MCP tool count MUST remain strictly 7');
  assert.deepEqual(
    DESK_MCP_TOOLS.map(t => t.name),
    ['desk_inspect', 'desk_arrange', 'desk_connect', 'desk_annotate', 'desk_choreograph', 'desk_resource_posture', 'desk_audit_visual'],
  );
  const arrangeTool = DESK_MCP_TOOLS.find(t => t.name === 'desk_arrange');
  assert.deepEqual(arrangeTool.inputSchema.properties.mode.enum, ['manual', 'storyline']);
  assert.deepEqual(
    arrangeTool.inputSchema.properties.template.enum,
    ['row', 'grid', 'hub-and-spoke', 'compare-pair', 'swimlane', 'hero-grid'],
  );
  assert.ok(arrangeTool.inputSchema.properties.cardIds);
  assert.ok(arrangeTool.inputSchema.properties.laneMap);

  const rules = loadEgdeskWorkingRules();
  const rulesTextBytes = rules.sections.reduce((sum, s) => sum + Buffer.byteLength(s.text, 'utf8'), 0);
  const rulesJsonBytes = Buffer.byteLength(JSON.stringify(rules), 'utf8');
  assert.ok(rulesTextBytes <= 8000, `loadEgdeskWorkingRules text bytes (${rulesTextBytes}) must be <= 8000 B`);
  assert.ok(rulesJsonBytes <= 8000, `loadEgdeskWorkingRules JSON bytes (${rulesJsonBytes}) must be <= 8000 B`);
  assert.ok(rulesTextBytes <= EGDESK_GUIDANCE_RULES_BUDGET_BYTES);

  // (b) validateDeskArrangePayload unit assertions (storyline + backward compat + fail-closed)
  const legacy = validateDeskArrangePayload({ placements: [{ cardId: 'c1', x: 10, y: 20 }] });
  assert.equal(legacy.ok, true);
  assert.equal('mode' in legacy.payload, false, 'legacy payload shape unchanged');

  const validStory = validateDeskArrangePayload({
    mode: 'storyline',
    template: 'swimlane',
    cardIds: ['c1', 'c2', 'c3', 'c4'],
    anchor: { x: 100, y: 160 },
    gap: 56,
    laneMap: { c1: '도입', c2: '도입', c3: '분석', c4: '분석', __proto__: 'evil' },
    dryRun: true,
  });
  assert.equal(validStory.ok, true);
  assert.equal(validStory.payload.mode, 'storyline');
  assert.equal(validStory.payload.template, 'swimlane');
  assert.deepEqual(validStory.payload.cardIds, ['c1', 'c2', 'c3', 'c4']);
  assert.deepEqual(validStory.payload.anchor, { x: 100, y: 160 });
  assert.equal(validStory.payload.gap, 56);
  assert.equal(validStory.payload.laneMap.c1, '도입');
  assert.equal(Object.hasOwn(validStory.payload.laneMap, '__proto__'), false);

  assert.equal(validateDeskArrangePayload({ mode: 'storyline', template: 'nonexistent', cardIds: ['c1'] }).ok, false);
  assert.equal(validateDeskArrangePayload({ template: 'swimlane', cardIds: ['c1'] }).ok, false, 'template without mode:storyline rejected');
  assert.equal(validateDeskArrangePayload({ mode: 'storyline', cardIds: ['__proto__'] }).ok, false);
  assert.equal(validateDeskArrangePayload({ mode: 'storyline', cardIds: ['c1'], gap: 'not-num' }).ok, false);
  assert.equal(validateDeskArrangePayload({ mode: 'storyline', cardIds: [] }).ok, false);

  // (c) Live + Offline dryRun HTTP & MCP integration round-trip
  let online = true;
  const seenEvents = [];
  let baseUrl = '';
  const readJsonBody = async (req) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks).toString('utf8');
    return raw ? JSON.parse(raw) : {};
  };
  const sendJson = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  };
  const handler = createDeskToolsHttpHandler({
    enabled: () => true,
    send: sendJson,
    readBody: readJsonBody,
    clientCount: () => (online ? 1 : 0),
    getOfflineContext: () => ({
      cards: [
        { id: 'c1', geometry: { x: 0, y: 0, width: 320, height: 200 } },
        { id: 'c2', geometry: { x: 0, y: 0, width: 320, height: 240 } },
        { id: 'c3', geometry: { x: 0, y: 0, width: 320, height: 180 } },
      ],
    }),
    rpcTimeoutMs: 500,
    broadcast(ev) {
      seenEvents.push(ev);
      if (ev.op === 'arrange') {
        setImmediate(() => {
          void fetch(`${baseUrl}/v1/desk/respond`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              requestId: ev.requestId,
              ok: true,
              result: {
                undoGroupId: ev.payload.undoGroupId,
                mode: ev.payload.mode,
                template: ev.payload.template,
                movedCount: ev.payload.placements?.length || 0,
              },
            }),
          });
        });
      }
    },
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (await handler(req, res, url)) return;
    sendJson(res, 404, { ok: false });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const mcp = createDeskMcpServer({ baseUrl });

    // Live storyline arrange via MCP forwards mode/template/cardIds AND precomputed placements!
    const liveRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 101,
      method: 'tools/call',
      params: {
        name: 'desk_arrange',
        arguments: {
          mode: 'storyline',
          template: 'hero-grid',
          cardIds: ['c1', 'c2', 'c3'],
          gap: 48,
          undoGroupId: 'ugrp-story-1',
        },
      },
    });
    assert.equal(liveRes.result.isError, undefined);
    const liveBody = JSON.parse(liveRes.result.content[0].text);
    assert.equal(liveBody.ok, true);
    assert.equal(liveBody.mode, 'storyline');
    assert.equal(liveBody.template, 'hero-grid');
    assert.equal(liveBody.movedCount, 3);
    assert.equal(seenEvents.length, 1);
    assert.equal(seenEvents[0].payload.mode, 'storyline');
    assert.equal(seenEvents[0].payload.template, 'hero-grid');
    assert.equal(seenEvents[0].payload.placements.length, 3);

    // Offline deterministic dryRun via MCP returns 200 plan without touching surface
    online = false;
    const dryRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 102,
      method: 'tools/call',
      params: {
        name: 'desk_arrange',
        arguments: {
          mode: 'storyline',
          template: 'swimlane',
          cardIds: ['c1', 'c2', 'c3'],
          laneMap: { c1: '1단계', c2: '1단계', c3: '2단계' },
          anchor: { x: 200, y: 180 },
          dryRun: true,
        },
      },
    });
    assert.equal(dryRes.result.isError, undefined);
    const dryBody = JSON.parse(dryRes.result.content[0].text);
    assert.equal(dryBody.ok, true);
    assert.equal(dryBody.dryRun, true);
    assert.equal(dryBody.live, false);
    assert.equal(dryBody.template, 'swimlane');
    assert.equal(dryBody.placements.length, 3);
    assert.equal(dryBody.overlapPx2, 0);
    assert.equal(dryBody.bounds.x, 200);
    assert.equal(dryBody.bounds.y, 180);

    // MCP fail-closed rejects unknown storyline template before hitting bridge
    const badMcp = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 103,
      method: 'tools/call',
      params: { name: 'desk_arrange', arguments: { mode: 'storyline', template: 'chaos', cardIds: ['c1'] } },
    });
    assert.equal(badMcp.result.isError, true);
  } finally {
    handler.dispose();
    await new Promise(resolve => server.close(resolve));
  }

  // (d) CLI --storyline & vpc-proposals subcommands + fail-closed security guards
  const cliCalls = [];
  const mockFetch = async (url, init = {}) => {
    cliCalls.push({
      url,
      method: init.method || 'GET',
      headers: init.headers || {},
      body: init.body ? JSON.parse(init.body) : null,
    });
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, dryRun: true }) };
  };

  const cap1 = makeCliCapture();
  assert.equal(
    await runDeskCli([
      'arrange',
      '--storyline', 'swimlane',
      '--cards', 'c1,c2,c3,c4',
      '--lanes', 'c1:도입,c2:도입,c3:결론,c4:결론',
      '--anchor', '120,160',
      '--gap', '56',
      '--dry-run',
      '--vpc', 'vpc:story-agent',
      '--port', '39218',
    ], { ...cap1, fetchImpl: mockFetch, env: {} }),
    0,
  );
  assert.equal(cliCalls[0].url, 'http://127.0.0.1:39218/v1/desk/arrange');
  assert.equal(cliCalls[0].headers['X-EGDesk-VPC-Id'], 'vpc:story-agent');
  assert.equal(cliCalls[0].body.mode, 'storyline');
  assert.equal(cliCalls[0].body.template, 'swimlane');
  assert.deepEqual(cliCalls[0].body.cardIds, ['c1', 'c2', 'c3', 'c4']);
  assert.deepEqual(cliCalls[0].body.anchor, { x: 120, y: 160 });
  assert.equal(cliCalls[0].body.gap, 56);
  assert.equal(cliCalls[0].body.dryRun, true);
  assert.equal(cliCalls[0].body.laneMap.c1, '도입');
  assert.equal(cliCalls[0].body.laneMap.c4, '결론');

  // vpc-proposals / approve / reject CLI subcommands
  const capProp = makeCliCapture();
  assert.equal(await runDeskCli(['vpc-proposals', '--vpc', 'vpc:story-agent', '--status', 'pending', '--limit', '10', '--port', '39218'], { ...capProp, fetchImpl: mockFetch }), 0);
  assert.equal(cliCalls[1].url, 'http://127.0.0.1:39218/v1/vpc/proposals?vpcId=vpc%3Astory-agent&status=pending&limit=10');

  const capApp = makeCliCapture();
  assert.equal(await runDeskCli(['vpc-proposal-approve', '--proposal', 'prop-42', '--note', '검토 완료', '--port', '39218'], { ...capApp, fetchImpl: mockFetch }), 0);
  assert.equal(cliCalls[2].url, 'http://127.0.0.1:39218/v1/vpc/proposals/prop-42/approve');
  assert.equal(cliCalls[2].body.note, '검토 완료');

  const capRej = makeCliCapture();
  assert.equal(await runDeskCli(['vpc-proposal-reject', '--proposal', 'prop-43', '--reason', '근거 부족', '--port', '39218'], { ...capRej, fetchImpl: mockFetch }), 0);
  assert.equal(cliCalls[3].url, 'http://127.0.0.1:39218/v1/vpc/proposals/prop-43/reject');
  assert.equal(cliCalls[3].body.reason, '근거 부족');

  // Fail-closed CLI rejections (0 extra fetch calls)
  const callsBeforeNeg = cliCalls.length;
  assert.equal(await runDeskCli(['arrange', '--storyline', 'invalid-tpl', '--cards', 'c1', '--port', '39218'], { ...makeCliCapture(), fetchImpl: mockFetch }), 1);
  assert.equal(await runDeskCli(['arrange', '--storyline', 'hero-grid', '--cards', '__proto__', '--port', '39218'], { ...makeCliCapture(), fetchImpl: mockFetch }), 1);
  assert.equal(await runDeskCli(['vpc-proposal-approve', '--proposal', '../escape', '--port', '39218'], { ...makeCliCapture(), fetchImpl: mockFetch }), 1);
  assert.equal(await runDeskCli(['vpc-proposals', '--bridge', 'https://evil.example.com:39218'], { ...makeCliCapture(), fetchImpl: mockFetch }), 1);
  assert.equal(cliCalls.length, callsBeforeNeg, 'rejected CLI commands must make 0 network requests');
});

// ============================================================================
// 6. Entity Frame Drag Zero-Reflow + In-Place SVG Edge Diffing
// ============================================================================
test('Wave 64A-6: EGDeskEntityFrames stepFrameDrag performs 0 layout reads and syncFlowEdges reuses <path> and <span> DOM nodes in place', () => {
  const dom = createInstrumentableDom();
  const baseCreate = dom.doc.createElement;
  let throwOnLayoutRead = false;
  let layoutReadCount = 0;

  const instrumentNode = (node) => {
    for (const prop of ['offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight']) {
      Object.defineProperty(node, prop, {
        configurable: true,
        get() {
          layoutReadCount += 1;
          if (throwOnLayoutRead) {
            throw new Error(`Forced synchronous layout read ${prop} on <${node.tagName} class="${node.className}"> during stepFrameDrag!`);
          }
          if (node.tagName === 'SPAN') return prop.endsWith('Width') ? 96 : 26;
          return prop.endsWith('Width') ? 320 : 200;
        },
      });
    }
    return node;
  };
  dom.doc.createElement = (tag) => instrumentNode(baseCreate(tag));
  dom.doc.createElementNS = (ns, tag) => instrumentNode(baseCreate(tag, ns));

  const container = dom.doc.createElement('div');
  dom.body.appendChild(container);

  const store = EntityFrames.createEntityFrameStore();
  store.hydrate({
    frames: [
      { frameId: 'f1', subjectId: 'subj:1', label: '설계', bounds: { x: 100, y: 120, width: 320, height: 200 }, cardIds: ['c1'] },
      { frameId: 'f2', subjectId: 'subj:2', label: '검증', bounds: { x: 560, y: 120, width: 320, height: 200 }, cardIds: ['c2'] },
      { frameId: 'f3', subjectId: 'subj:3', label: '배포', bounds: { x: 560, y: 420, width: 320, height: 200 }, cardIds: ['c3'] },
    ],
    conceptLinks: [
      { id: 'edge-1-2', fromFrameId: 'f1', toFrameId: 'f2', kind: 'causal', label: '설계 전달' },
    ],
  });

  const ctrl = EntityFrames.createEntityFrameController(dom.doc, { store, container });
  ctrl.syncAll();

  const findPathById = (id) => container.querySelectorAll('.egd-entity-frame-flow-path').find(n => n.getAttribute('data-edge-id') === id);
  const findLabelById = (id) => container.querySelectorAll('.egd-entity-frame-flow-label').find(n => n.getAttribute('data-edge-id') === id);

  const pathBeforeDrag = findPathById('edge-1-2');
  const labelBeforeDrag = findLabelById('edge-1-2');
  assert.ok(pathBeforeDrag && labelBeforeDrag, 'initial flow <path> and <span> rendered');
  const initialD = pathBeforeDrag.getAttribute('d');

  // Enable strict throwing layout-read guard during drag!
  layoutReadCount = 0;
  throwOnLayoutRead = true;

  assert.equal(ctrl.beginFrameDrag('f1', 100, 120), true);
  for (let step = 1; step <= 10; step += 1) {
    const res = ctrl.stepFrameDrag(100 + step * 15, 120 + step * 9, { zoom: 1 });
    assert.equal(res.moved, true);
    // Exact DOM node identity preserved on EVERY drag tick!
    assert.strictEqual(findPathById('edge-1-2'), pathBeforeDrag, `drag tick ${step}: <path> node reused in place`);
    assert.strictEqual(findLabelById('edge-1-2'), labelBeforeDrag, `drag tick ${step}: <span> label node reused in place`);
  }
  ctrl.endFrameDrag();

  assert.equal(layoutReadCount, 0, 'stepFrameDrag must trigger 0 offsetWidth/offsetHeight/clientWidth/clientHeight reads');
  assert.notEqual(pathBeforeDrag.getAttribute('d'), initialD, '<path> d attribute updated in place as frame dragged');

  // Diff test: add a 2nd edge -> existing edge-1-2 nodes keep identity, only edge-2-3 is created
  throwOnLayoutRead = false;
  ctrl.setConceptLinks([
    { id: 'edge-1-2', fromFrameId: 'f1', toFrameId: 'f2', kind: 'causal', label: '설계 전달' },
    { id: 'edge-2-3', fromFrameId: 'f2', toFrameId: 'f3', kind: 'depends', label: '배포 의존' },
  ]);
  assert.strictEqual(findPathById('edge-1-2'), pathBeforeDrag, 'adding edge-2-3 preserves edge-1-2 <path> identity');
  assert.strictEqual(findLabelById('edge-1-2'), labelBeforeDrag, 'adding edge-2-3 preserves edge-1-2 <span> identity');
  const path23 = findPathById('edge-2-3');
  const label23 = findLabelById('edge-2-3');
  assert.ok(path23 && label23, 'new edge-2-3 <path> and <span> created');

  // Diff test: remove edge-1-2 -> edge-2-3 keeps identity, only stale edge-1-2 removed
  ctrl.setConceptLinks([
    { id: 'edge-2-3', fromFrameId: 'f2', toFrameId: 'f3', kind: 'depends', label: '배포 의존' },
  ]);
  assert.equal(findPathById('edge-1-2'), undefined, 'stale edge-1-2 <path> removed');
  assert.equal(findLabelById('edge-1-2'), undefined, 'stale edge-1-2 <span> removed');
  assert.strictEqual(findPathById('edge-2-3'), path23, 'surviving edge-2-3 <path> reused in place');
  assert.strictEqual(findLabelById('edge-2-3'), label23, 'surviving edge-2-3 <span> reused in place');

  ctrl.destroy();
});
