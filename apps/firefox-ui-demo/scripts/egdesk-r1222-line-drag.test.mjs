// While a card is dragged its line keeps to one side; let go, it takes the side it has at rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import { createCanvasConnectorController } from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

class Node {
  constructor(tag) { Object.assign(this, { tagName: tag, children: [], attrs: {}, dataset: {}, style: { setProperty() {}, removeProperty() {} }, className: '', textContent: '', isConnected: true, parentNode: null }); }
  get classList() { return { contains: name => this.className.split(' ').includes(name), add() {}, remove() {}, toggle() {} }; }
  get firstChild() { return this.children[0] || null; }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  hasAttribute(key) { return key in this.attrs; }
  removeAttribute(key) { delete this.attrs[key]; }
  appendChild(node) { node.remove(); node.parentNode = this; this.children.push(node); return node; }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  insertBefore(node, before) { node.remove(); node.parentNode = this; const at = this.children.indexOf(before); this.children.splice(at < 0 ? this.children.length : at, 0, node); return node; }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(node => node !== this); this.parentNode = null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  contains() { return false; }
  addEventListener() {}
  removeEventListener() {}
}
const find = (node, test) => (test(node) ? node : node.children.map(child => find(child, test)).find(Boolean));

// Two joined windows and two more around them; b is the one the person drags.
const desk = (rects, zoom = 1, isLayoutHeld = null, { attrs = {}, animate = null, direction, window = null } = {}) => {
  const root = new Node('html'), layer = new Node('div'), state = { moving: false };
  Object.assign(root.attrs, attrs);
  const make = tag => Object.assign(new Node(tag), animate ? { animate(frames, timing) { return animate(this, frames, timing); } } : {});
  const document = { documentElement: root, body: new Node('body'), createElement: make, createElementNS: (ns, tag) => make(tag),
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} };
  const controller = createCanvasConnectorController({ document, window, canvasLayer: layer, getZoom: () => zoom, isCardMoving: () => state.moving, isLayoutHeld,
    getTargetRect: (kind, id) => rects[id] || null, listTargets: () => Object.entries(rects).map(([id, rect]) => ({ kind: 'card', id, rect })) });
  controller.store.addConnector({ id: 'link', from: { kind: 'card', id: 'a' }, to: { kind: 'card', id: 'b' }, label: '검토', ...(direction ? { direction } : {}) });
  const side = () => { controller.syncAll(); const seat = find(layer, node => node._egdPillPlacement)._egdPillPlacement; return seat.outerEscaped ? seat.outerSide : 'straight'; };
  return { state, side };
};
const SCENE = { dx: -0.376, dy: 1.382, rects: { a: { x: 0, y: 0, width: 396.57, height: 301.46 }, b: { x: 416.16, y: 130.47, width: 419.75, height: 350.5 }, o1: { x: 359.27, y: 564.6, width: 393.94, height: 384.44 }, o2: { x: -440.77, y: -439.13, width: 217.21, height: 199.14 } } };
const at = (step, dx = SCENE.dx, dy = SCENE.dy) => ({ ...SCENE.rects, b: { ...SCENE.rects.b, x: SCENE.rects.b.x + dx * step, y: SCENE.rects.b.y + dy * step } });
const drag = (zoom, steps, dx, dy) => {
  const rects = at(0), w = desk(rects, zoom), sides = [w.side()];
  w.state.moving = true;
  for (let step = 1; step <= steps; step += 1) { rects.b = at(step, dx, dy).b; sides.push(w.side()); }
  w.state.moving = false;
  return { held: sides.at(-1), rest: w.side(), sides };
};

test('카드를 끄는 동안 선이 위아래로 되튀지 않는다', () => {
  for (const zoom of [0.6, 1]) {
    const runs = drag(zoom, 60).sides.filter((side, i, all) => side !== all[i - 1]);
    assert.equal(new Set(runs).size, runs.length, `at ${zoom} it comes back to a side it left: ${runs.join(' ')}`);
  }
});

test('놓은 뒤에는 끌지 않았을 때와 같은 쪽이고, 배율이 달라도 같다', () => {
  for (const steps of [1, 3, 7, 12, 20, 45, 60]) {
    const want = desk(at(steps)).side();
    for (const zoom of [0.6, 1, 1.7]) assert.equal(drag(zoom, steps).rest, want, `${steps} steps at ${zoom}`);
  }
});

test('끄는 중에도 다른 쪽이 뚜렷하게 나으면 옮겨 간다', () => {
  const far = drag(1, 200, 0, 3);
  assert.equal(far.held, desk(at(200, 0, 3)).side());
  assert.notEqual(far.held, far.sides[0]);
});

test('옮기기를 시작할 때만 쪽을 지키고, 놓거나 취소하면 선을 다시 놓는다', () => {
  const start = surface.indexOf('    let gestureCancelPending = false;');
  const code = surface.slice(start, surface.indexOf('    const worldBox = client', start));
  const history = CanvasLayout.createLayoutHistory();
  let redraws = 0;
  const state = { canvasConnectors: { scheduleSyncAll() { redraws += 1; } } };
  new Function('history', 'state', 'window', 'document', 'rectOf', code)(history, state, { addEventListener() {} }, { getElementById: () => null }, () => null);
  const rect = { x: 0, y: 0, width: 100, height: 80 };
  history.startGesture('resize', [{ id: 'b', rect }]);
  assert.ok(!state.cardMoving);
  for (const end of ['commit', 'cancel']) {
    const step = history.startGesture('move', [{ id: 'b', rect }]);
    assert.equal(state.cardMoving, true);
    step[end]([{ id: 'b', rect: { ...rect, x: 40 } }]);
    assert.equal(state.cardMoving, false, end);
  }
  assert.equal(redraws, 2);
  assert.match(surface, /\n      isCardMoving: \(\) => state\.cardMoving === true,\n/);
});

// The step code of the surface, run on its own: what it tells the lines while a hand is on a card.
const steps = () => {
  const start = surface.indexOf('    let gestureCancelPending = false;');
  const code = surface.slice(start, surface.indexOf('    const worldBox = client', start));
  const history = CanvasLayout.createLayoutHistory();
  const state = { redraws: 0, canvasConnectors: { scheduleSyncAll() { state.redraws += 1; } } };
  new Function('history', 'state', 'window', 'document', 'rectOf', code)(history, state, { addEventListener() {} }, { getElementById: () => null }, () => null);
  const items = (...ids) => ids.map(id => ({ id, rect: { x: 0, y: 0, width: 100, height: 80 } }));
  return { history, state, items };
};

test('도형을 데리고 끄느라 걸음을 새로 잡아도 끄는 동안 쪽을 지킨다', () => {
  for (const end of ['commit', 'cancel']) {
    const { history, state, items } = steps();
    const first = history.startGesture('move', items('b'));
    const both = history.startGesture('move', items('b', 'shape'));
    first.cancel();
    assert.equal(state.cardMoving, true, 'the step it replaced must not let the line go');
    both[end](items('b', 'shape'));
    assert.equal(state.cardMoving, false);
    assert.equal(state.redraws, 1);
  }
});

test('크기를 바꾸는 동안과 묶음째 끄는 동안에도 쪽을 지키고, 놓으면 푼다', () => {
  for (const end of ['commit', 'cancel']) {
    const { history, state, items } = steps();
    const step = history.startGesture('resize', items('b'));
    assert.equal(state.cardResizing, true);
    assert.ok(!state.cardMoving);
    step[end](items('b'));
    assert.equal(state.cardResizing, false, end);
    assert.equal(state.redraws, 1);
  }
  const { history, state, items } = steps();
  const resize = history.startGesture('resize', items('b'));
  assert.equal(resize.commit([{ id: 'b', rect: { x: 0, y: 0, width: 160, height: 80 } }]), true, 'the undo step is still written');
  const wired = surface.match(/\n      isLayoutHeld: (\(\) => .+),\n/)?.[1];
  assert.ok(wired, 'the lines are told');
  const held = new Function('state', `return (${wired})()`);
  assert.equal(held({ cardResizing: true }), true);
  assert.equal(held({ entityFrames: { isDragging: () => true } }), true);
  assert.equal(held({ cardResizing: false, entityFrames: { isDragging: () => false } }), false);
  assert.equal(held({}), false);
  assert.equal(state.cardResizing, false);
});

test('카드 크기를 바꿀 때도, 묶음이 통째로 갈 때도 떠난 쪽으로 되돌아오지 않는다', () => {
  const rects = at(38), layout = { on: false }, w = desk(rects, 1, () => layout.on);
  const sides = [w.side()];
  layout.on = true;
  // The hand trembles by a few px around the size where the two sides are alike.
  for (let step = 0; step < 60; step += 1) { rects.b = { ...rects.b, height: rects.b.height + (Math.floor(step / 5) % 2 ? -3 : 3) }; sides.push(w.side()); }
  const runs = sides.filter((side, i, all) => side !== all[i - 1]);
  assert.equal(new Set(runs).size, runs.length, runs.join(' '));
  layout.on = false;
  assert.equal(w.side(), desk(rects).side());
});

test('쪽이 바뀌면 선과 이름표가 전 자리에서 옮겨 가고, 움직임을 줄인 책상에서는 바로 바뀐다', () => {
  const flips = (attrs, held) => {
    const rects = at(0), layout = { on: false }, moves = [];
    const w = desk(rects, 1, () => layout.on, { attrs, animate(node, frames, timing) { moves.push([node.attrs.class || node.className, Object.keys(frames[0])[0], timing.duration]); } });
    const before = w.side();
    assert.equal(moves.length, 0, 'the first drawing stands still');
    layout.on = held;
    rects.b = at(200, 0, 3).b;
    assert.notEqual(w.side(), before);
    const first = moves.length;
    w.side();
    assert.equal(moves.length, first, 'once for one change');
    return moves;
  };
  const swung = flips({}, true);
  assert.deepEqual(swung.map(move => move[0]).sort(), ['egd-desk-connector-arrow', 'egd-desk-connector-path', 'egd-desk-connector-pill']);
  assert.ok(swung.every(move => move[2] > 0 && move[2] <= 200));
  assert.equal(flips({ 'data-egd-motion': 'reduce' }, true).length, 0);
  assert.equal(flips({}, false).length, 0, 'a desk being restored or arranged does not swing its lines');

  const rects = at(0), layout = { on: true }, moves = [];
  const w = desk(rects, 1, () => layout.on, { animate(node) { moves.push(node); } });
  w.side();
  for (let step = 1; step <= 60; step += 1) {
    rects.b = at(step).b;
    const held = w.side();
    if (held === desk(rects).side()) continue;
    moves.length = 0;
    layout.on = false;
    assert.notEqual(w.side(), held);
    assert.equal(moves.length, 3, 'the change on letting go is shown too');
    return;
  }
  assert.fail('this drag never holds a side the desk would not take at rest');
});

test('양쪽 화살표 선은 쪽이 바뀔 때 두 화살촉이 함께 옮겨 간다', () => {
  const rects = at(0), moves = [];
  const w = desk(rects, 1, () => true, { direction: 'bidirectional', animate(node, frames) { moves.push([node.attrs.class || node.className, frames[0].transform || '']); } });
  const before = w.side();
  rects.b = at(200, 0, 3).b;
  assert.notEqual(w.side(), before);
  const heads = moves.filter(([name]) => name === 'egd-desk-connector-arrow');
  assert.equal(heads.length, 2, 'the start head goes with the line, not ahead of it');
  for (const [, transform] of heads) assert.match(transform, /^translate\(-?[\d.]+px, -?[\d.]+px\)$/);
});

test('옮겨 가는 도중에 쪽이 또 바뀌면 보이던 자리에서 이어 간다', () => {
  const rects = at(0), runs = [];
  const shown = { 'egd-desk-connector-path': { d: 'path("M 1 2 C 3 4, 5 6, 7 8")' }, 'egd-desk-connector-arrow': { transform: 'matrix(1, 0, 0, 1, 11, -7)' }, 'egd-desk-connector-pill': { left: '33px', top: '44px' } };
  const name = node => node.attrs.class || node.className;
  const w = desk(rects, 1, () => true, { window: { getComputedStyle: node => shown[name(node)] }, animate(node, frames) {
    const run = { node, start: frames[0], playState: 'running', cancel() { this.playState = 'idle'; } };
    runs.push(run); return run;
  } });
  const first = w.side();
  rects.b = at(200, 0, 3).b;
  assert.notEqual(w.side(), first);
  const before = runs.splice(0);
  rects.b = at(0).b;
  w.side();
  assert.equal(runs.length, 3, 'it turns back on the way');
  assert.equal(runs.find(run => name(run.node) === 'egd-desk-connector-path').start.d, 'path("M 1 2 C 3 4, 5 6, 7 8")');
  const pill = runs.find(run => name(run.node) === 'egd-desk-connector-pill').start;
  assert.deepEqual([pill.left, pill.top], ['33px', '44px']);
  assert.ok(before.every(run => run.playState === 'idle'), 'the first way is dropped');
});
