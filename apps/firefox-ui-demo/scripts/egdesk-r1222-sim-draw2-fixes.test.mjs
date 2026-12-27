import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as Connectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const source = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function desk({ tool = 'highlight', cards = [], zoom = 1 } = {}) {
  const listeners = [], shapes = [], undo = [], dirty = [];
  const on = (type, fn, capture) => listeners.push({ type, fn, capture: capture === true });
  const state = { activeTool: tool, panTarget: { x: 0, y: 0 }, zoomTarget: zoom, zoom,
    canvasConnectors: { isConnectMode: () => false }, recordAtomicUndoGroup: (...a) => undo.push(a) };
  const nodes = cards.map(([left, top, right, bottom]) => ({ isConnected: true, getBoundingClientRect: () => ({ left, top, right, bottom }) }));
  const layer = { appendChild: s => shapes.push(s), contains: () => true, querySelectorAll: () => nodes };
  const viewport = { addEventListener: on };
  const ctx = { state, Date, SurfaceState, layer, viewport, window: { addEventListener: on }, marquee: { style: {} },
    document: { documentElement: { dataset: {} }, querySelectorAll: () => [], getElementById: () => null },
    setActiveEntity() {}, finishCanvasLabelEdits() {}, resetWheelSession() {}, syncPanModeCursor() {}, shapeTypeForTool: () => tool,
    activeToolIsShape: () => tool !== 'pencil' && tool !== 'select', canvasMarquee: null,
    createCanvasShape: type => { const s = { type, id: 's', classList: { add() {}, remove() {} }, remove() { shapes.splice(shapes.indexOf(s), 1); } }; return s; },
    updateCanvasShapeGeometry: (s, start, current) => Object.assign(s, { start, current }),
    updateCanvasPathGeometry: (s, points) => Object.assign(s, { points }),
    serializeShapeState: s => ({ ...s }), markAgendaDirty: (...a) => dirty.push(a),
    viewportToCanvasPoint: (x, y) => ({ x: x / zoom, y: y / zoom }) };
  const slice = (from, to) => { const i = source.indexOf(from); assert.ok(i > 0, from); return source.slice(i, source.indexOf(to, i)); };
  vm.runInNewContext([
    slice('    const beginCanvasPan = (ev) => {', '    // Global wheel capture:'),
    slice("    window.addEventListener('blur', () => {\n      resetWheelSession();", '    // Space+drag canvas pan'),
  ].join('\n'), ctx);
  const fire = (type, x, y, extra = {}) => {
    const card = nodes.findLast(n => { const r = n.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
    const target = card ? { closest: s => s.includes('.egd-canvas-card') ? card : null } : viewport;
    const ev = { type, target, clientX: x, clientY: y, button: 0, buttons: 1, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
    for (const capture of [true, false]) if (capture || !ev.stopped) for (const l of listeners) if (l.type === type && l.capture === capture) l.fn(ev);
    return ev;
  };
  return { fire, shapes, undo, dirty, state };
}

const card = [100, 100, 350, 300];
const surfaces = [['highlight', [card], 'a card'], ['highlight', [], 'the empty desk'], ['rect', [], 'the empty desk'], ['pencil', [], 'the empty desk']];
const interruptions = {
  Escape: d => d.fire('keydown', 200, 200, { key: 'Escape' }),
  'leaving the window': d => d.fire('blur', 0, 0),
  'a move with the button already up': d => d.fire('mousemove', 500, 400, { buttons: 0 }),
};
for (const [tool, cards, where] of surfaces) for (const [name, interrupt] of Object.entries(interruptions)) {
  test(`${name} drops a ${tool} being drawn on ${where}, with no shape and no undo step`, () => {
    const d = desk({ tool, cards });
    d.fire('mousedown', 120, 200);
    d.fire('mousemove', 200, 240);
    d.fire('mousemove', 240, 220);
    assert.equal(d.shapes.length, 1);
    const ev = interrupt(d);
    assert.equal(d.shapes.length, 0);
    if (name === 'Escape') assert.ok(ev.defaultPrevented && ev.stopped);
    d.fire('mousemove', 600, 500, { buttons: 0 });
    d.fire('mouseup', 600, 500, { buttons: 0 });
    assert.deepEqual([d.shapes.length, d.undo.length, d.dirty.length], [0, 0, 0]);
    d.fire('mousedown', 120, 200);
    d.fire('mousemove', 400, 240);
    d.fire('mouseup', 400, 240, { buttons: 0 });
    assert.deepEqual([d.shapes.length, d.undo.length], [1, 1], 'the next stroke is ordinary');
  });
}

test('a composing Escape keeps the stroke and an idle Escape is left to its other owners', () => {
  const d = desk({ cards: [card] });
  assert.ok(!d.fire('keydown', 0, 0, { key: 'Escape' }).defaultPrevented);
  d.fire('mousedown', 120, 200);
  d.fire('keydown', 0, 0, { key: 'Escape', isComposing: true });
  assert.equal(d.shapes.length, 1);
});

const visiblePixels = (shape, cards, zoom) => {
  const [l, r] = [shape.start.x, shape.current.x].sort((a, b) => a - b), [t, b] = [shape.start.y, shape.current.y].sort((p, q) => p - q);
  let n = 0;
  for (let x = Math.ceil(l * zoom); x < r * zoom; x++) for (let y = Math.ceil(t * zoom); y < b * zoom; y++)
    if (!cards.some(c => x >= c[0] && x <= c[2] && y >= c[1] && y <= c[3])) n++;
  return n;
};
const stroke = (cards, from, to, zoom = 1) => {
  const d = desk({ cards, zoom });
  d.fire('mousedown', ...from); d.fire('mousemove', ...to); d.fire('mouseup', ...to, { buttons: 0 });
  assert.equal(d.shapes.length, 1);
  return d.shapes[0];
};
for (const zoom of [0.36, 1, 2]) test(`a highlight hidden between overlapping cards frames them at zoom ${zoom}`, () => {
  const cards = [[100, 100, 350, 300], [330, 90, 600, 310]];
  const shape = stroke(cards, [120, 200], [500, 250], zoom);
  assert.ok(visiblePixels(shape, cards, zoom) > 0);
  const near = (v, expected) => assert.ok(Math.abs(v - expected) < 0.01, `${v} ${expected}`);
  near(shape.start.x, 100 / zoom - 12); near(shape.start.y, 90 / zoom - 12);
  near(shape.current.x, 600 / zoom + 12); near(shape.current.y, 310 / zoom + 12);
});
test('a card the stroke only grazes is not framed', () => {
  const shape = stroke([[80, 280, 340, 400], [100, 100, 350, 300], [330, 90, 600, 310]], [120, 200], [500, 290]);
  assert.deepEqual([{ ...shape.start }, { ...shape.current }], [{ x: 88, y: 78 }, { x: 612, y: 322 }]);
});
test('a frame that lands under a third card grows again, and a visible stroke keeps the size drawn', () => {
  const cards = [[200, 200, 600, 500], [300, 300, 400, 400], [390, 300, 500, 400]];
  assert.ok(visiblePixels(stroke(cards, [310, 350], [450, 360]), cards, 1) > 0);
  const apart = [[100, 100, 350, 300], [380, 100, 600, 300]];
  const shape = stroke(apart, [120, 200], [500, 250]);
  assert.deepEqual([{ ...shape.start }, { ...shape.current }], [{ x: 120, y: 200 }, { x: 500, y: 250 }]);
});

const samples = d => {
  const n = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
  if (n.length !== 8) return Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]]);
  return Array.from({ length: 99 }, (_, i) => { const t = (i + 1) / 100, u = 1 - t;
    const at = k => n[k] * u ** 3 + 3 * n[k + 2] * t * u * u + 3 * n[k + 4] * t * t * u + n[k + 6] * t ** 3; return [at(0), at(1)]; });
};
function connect(from, to, others, zoom, chromeTopPx = 42 / zoom) {
  const neighbors = others.map(r => ({ ...r, chromeTopPx }));
  const geom = Connectors.computeCanvasConnectorPath(from, to, { obstacleRects: neighbors });
  const context = { fromRect: from, toRect: to, zoom, worldFixed: true, cardRects: [from, to, ...others], bridgeObstacleRects: neighbors };
  const pill = Connectors.resolveConnectorPillClearOfObstacles(Connectors.resolveConnectorPillPlacement(geom, geom.midpoint, context), geom, context);
  const drawn = pill.outerEscaped ? Connectors.buildNarrowGapOuterBridgeGeom(geom, pill, from, to, neighbors) : geom;
  const box = Connectors.computeConnectorPillWorldBox(pill, { zoom, worldFixed: true }), points = samples(drawn.d);
  const inside = ([x, y], r) => x > r.x + 1 && x < r.x + r.width - 1 && y > r.y + 1 && y < r.y + r.height - 1;
  return { side: pill.outerSide, hidden: points.filter(p => [from, to].some(r => inside(p, r))).length,
    away: Math.min(...points.map(([x, y]) => Math.hypot(Math.max(0, Math.abs(x - pill.x) - box.halfWidth), Math.max(0, Math.abs(y - pill.y) - box.halfHeight)))) * zoom };
}
const chart = { x: 1000, y: 200, width: 326, height: 230 }, memo = { x: 1000, y: 454, width: 252, height: 160 };
const beside = [{ x: 660, y: 100, width: 330, height: 700 }, { x: 1336, y: 100, width: 330, height: 700 }];
for (const zoom of [0.36, 1]) test(`stacked cards with both sides taken keep the short visible line at zoom ${zoom}`, () => {
  for (const [from, to] of [[chart, memo], [memo, chart]]) {
    const r = connect(from, to, beside, zoom);
    assert.equal(r.hidden, 0, JSON.stringify(r));
    assert.ok(r.away < 12, JSON.stringify(r));
  }
});
test('the pill stays on its line when a neighbor title bar takes the aisle', () => {
  let seed = 7, checked = 0;
  const rnd = (a, b) => { seed = (seed * 16807) % 2147483647; return a + (b - a) * (seed / 2147483647); };
  for (let i = 0; i < 3000; i++) {
    const zoom = [0.36, 0.6, 1, 1.5][i % 4];
    const a = { x: 1000, y: 200, width: rnd(250, 500), height: rnd(180, 500) };
    const b = { x: 1000 + rnd(-150, 150), y: a.y + a.height + rnd(0, 60), width: rnd(250, 500), height: rnd(160, 500) };
    const others = [];
    for (let k = 0; k < 5; k++) {
      const r = { x: rnd(200, 2000), y: rnd(-300, 1300), width: rnd(250, 450), height: rnd(180, 450) };
      if (![a, b, ...others].some(q => r.x < q.x + q.width + 20 && r.x + r.width + 20 > q.x && r.y < q.y + q.height + 50 && r.y + r.height + 50 > q.y)) others.push(r);
    }
    const r = connect(a, b, others, zoom);
    if (r.side) checked++;
    assert.ok(r.away <= 12, JSON.stringify({ zoom, a, b, others, r }));
  }
  assert.ok(checked > 100);
});

test('the rendered pill touches its rendered line when neighbors have title bars', async () => {
  const module = fs.readFileSync(new URL('../overlay/resources/EGDeskCanvasConnectors.sys.mjs', import.meta.url), 'utf8').replace(/^export /gm, '');
  const far = await withHeadlessGecko(session => session.call(code => {
    const { createCanvasConnectorController } = new Function(`${code}\nreturn { createCanvasConnectorController };`)();
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    document.body.append(layer);
    let rects = {}, seed = 7;
    const rnd = (a, b) => { seed = (seed * 16807) % 2147483647; return a + (b - a) * (seed / 2147483647); };
    const controller = createCanvasConnectorController({ document, window, canvasLayer: layer, getZoom: () => 1,
      getTargetRect: (kind, id) => rects[id] || null,
      listTargets: () => Object.entries(rects).map(([id, rect]) => ({ kind: 'card', id, rect, chromeTopPx: 42 })) });
    controller.store.addConnector({ id: 'link', from: { kind: 'card', id: 'a' }, to: { kind: 'card', id: 'b' } });
    const out = [];
    for (let i = 0; i < 800; i++) {
      const a = { x: 1000, y: 200, width: rnd(250, 500), height: rnd(180, 500) };
      const b = { x: 1000 + rnd(-150, 150), y: a.y + a.height + rnd(0, 40), width: rnd(250, 500), height: rnd(160, 500) };
      const others = [];
      for (let k = 0; k < 5; k++) {
        const r = { x: rnd(200, 2000), y: rnd(-300, 1300), width: rnd(250, 450), height: rnd(180, 450) };
        if (![a, b, ...others].some(q => r.x < q.x + q.width + 20 && r.x + r.width + 20 > q.x && r.y < q.y + q.height + 50 && r.y + r.height + 50 > q.y)) others.push(r);
      }
      rects = { a, b, ...others };
      controller.syncAll();
      const pill = layer.querySelector('.egd-desk-connector-pill'), path = layer.querySelector('.egd-desk-connector-path');
      const x = parseFloat(pill.style.left), y = parseFloat(pill.style.top), length = path.getTotalLength();
      let near = Infinity;
      for (let s = 0; s <= 100; s++) { const p = path.getPointAtLength(length * s / 100); near = Math.min(near, Math.hypot(Math.max(0, Math.abs(p.x - x) - 28), Math.max(0, Math.abs(p.y - y) - 12))); }
      if (near > 24) out.push([i, Math.round(near)]);
    }
    controller.dispose();
    return out;
  }, module), { prefix: 'connector-pill-line-', timeoutMs: 60000 });
  assert.deepEqual(far, []);
});
