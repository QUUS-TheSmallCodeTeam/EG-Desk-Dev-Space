import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = rel => readFileSync(new URL(`../overlay/${rel}`, import.meta.url), 'utf8');
const source = read('JS/eg-desk-surface.uc.js');
const start = source.indexOf('  function buildCanvasDesignBar(');
const build = source.slice(start, source.indexOf('\n  }', start) + 4);

// Boxes are the ones measured on the running desk: a side panel is open and one approval card stands on the board.
function desk({ size, dock: dockBox, zoom, side, buttonTop, hover = false }) {
  const window = { innerWidth: size[0], innerHeight: size[1], addEventListener() {}, removeEventListener() {} };
  function el(type, attrs = {}, ...children) {
    const props = new Map();
    const listeners = new Map();
    return { ...attrs, children, tagName: type, isConnected: true, dataset: attrs.data || {}, hidden: false, listeners,
      classList: { toggle() {}, contains: c => (attrs.class || '').split(' ').includes(c), remove() {} },
      style: { setProperty: (k, v) => props.set(k, v), removeProperty: k => props.delete(k), getPropertyValue: k => props.get(k) || '' },
      appendChild(c) { children.push(c); }, setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k] ?? null; },
      addEventListener(n, f) { listeners.set(n, f); }, contains(e) { return children.includes(e); }, focus() {},
      getBoundingClientRect() {
        const [l, t, width, height] = this.bounds || [0, 0, 10, 10];
        const left = l + (parseFloat(props.get('--egd-dock-offset-x')) || 0);
        const top = t + (parseFloat(props.get('--egd-dock-offset-y')) || 0);
        return { left, right: left + width, width, top, bottom: top + height, height };
      } };
  }
  const dock = el('nav', { bounds: dockBox });
  dock.hover = hover;
  dock.matches = s => s === ':hover' && dock.hover;
  const byId = { 'egd-dock': dock, 'egd-zoom-indicator': el('div', { bounds: zoom }), 'egd-side-dock': el('aside', { bounds: side }) };
  const reason = el('input', { class: 'egd-widget-approval-reason', bounds: [155, buttonTop - 42, 390, 32] });
  const approve = el('button', { class: 'egd-widget-approval-approve', bounds: [155, buttonTop, 335, 32] });
  const reject = el('button', { class: 'egd-widget-approval-cancel', bounds: [498, buttonTop, 47, 32] });
  const controls = [reason, approve, reject];
  const document = { documentElement: el('html'), getElementById: id => byId[id] || null,
    querySelectorAll: s => s.includes('egd-widget-approval') ? controls : [],
    addEventListener() {}, removeEventListener() {} };
  const state = { pan: { x: 0, y: 0 }, zoom: 1 };
  const ctx = { window, document, el, state };
  vm.runInNewContext(`${build}\nbuildCanvasDesignBar();`, ctx);
  const box = e => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
  const free = (a, b) => a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1];
  return { dock, reject, controls, state, box, byId, sync: () => state.canvasDesignBar.syncClearance(),
    clear: () => [...controls, byId['egd-side-dock'], byId['egd-zoom-indicator']].every(e => free(box(dock), box(e))) };
}
const D1280 = { size: [1280, 720], dock: [412, 662, 293, 46], zoom: [14, 665, 156, 41], side: [860, 52, 420, 668], buttonTop: 663 };
const D1100 = { size: [1100, 700], dock: [432, 648, 236, 40], zoom: [12, 645, 125, 41], side: [680, 52, 420, 648], buttonTop: 643 };

test('at 1280x720 the dock steps beside the approval buttons, holds still, and goes home', () => {
  const d = desk(D1280);
  d.sync();
  assert.equal(d.clear(), true);
  assert.deepEqual(d.box(d.dock), [553, 662, 846, 708]);
  d.sync();
  assert.deepEqual(d.box(d.dock), [553, 662, 846, 708]);
  for (const c of d.controls) c.bounds[1] -= 160;
  d.sync();
  assert.deepEqual(d.box(d.dock), [412, 662, 705, 708]);
  assert.deepEqual(d.state.pan, { x: 0, y: 0 });
});

test('at 1100x700 the row is full, so the dock stands above the reason and the buttons', () => {
  const d = desk(D1100);
  d.sync();
  assert.equal(d.clear(), true);
  assert.deepEqual(d.box(d.dock), [432, 553, 668, 593]);
});

test('the dock stays under the hand and steps aside once the pointer leaves', () => {
  const d = desk({ ...D1280, hover: true });
  d.sync();
  assert.equal(d.box(d.dock)[0], 412);
  d.dock.hover = false;
  d.dock.listeners.get('pointerleave')();
  assert.equal(d.clear(), true);
});

test('covering only the reason field, or having no free place, leaves the dock at home', () => {
  const reasonOnly = desk({ ...D1280, buttonTop: 712 });
  reasonOnly.sync();
  assert.equal(reasonOnly.box(reasonOnly.dock)[0], 412);
  const full = desk({ ...D1100, size: [1100, 1200] });
  full.sync();
  assert.deepEqual(full.box(full.dock), [432, 648, 668, 688]);
});

test('the sheet reads both offsets', () => {
  assert.match(read('CSS/eg-desk-surface.uc.css'), /#egd-dock \{ translate: var\(--egd-dock-offset-x, 0px\) var\(--egd-dock-offset-y, 0px\); \}/);
});
