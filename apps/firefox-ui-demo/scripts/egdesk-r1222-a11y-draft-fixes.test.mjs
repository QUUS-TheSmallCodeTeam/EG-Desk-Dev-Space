import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = source.indexOf('  function buildCanvasDesignBar(');
const build = source.slice(start, source.indexOf('\n  }', start) + 4);
function desk() {
  const window = { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} };
  function el(type, attrs = {}, ...children) {
    const props = new Map();
    return { ...attrs, children, tagName: type, isConnected: true, dataset: attrs.data || {}, hidden: false,
      classList: { toggle() {}, contains: () => false, remove() {} },
      style: { setProperty: (k, v) => props.set(k, v), removeProperty: k => props.delete(k), getPropertyValue: k => props.get(k) || '' },
      appendChild(c) { children.push(c); }, setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k] ?? null; },
      addEventListener() {}, contains(e) { return children.includes(e); }, focus() { document.activeElement = this; },
      getBoundingClientRect() { const [left, y, width, height] = this.bounds || [0, 0, 10, 10];
        const top = y + (parseFloat(props.get('--egd-rail-offset-y')) || 0);
        return { left, right: left + width, width, top, bottom: top + height, height }; },
    };
  }
  const bag = el('aside', { bounds: [14,79,84,182] });
  const nav = el('button', { bounds: [22,157,22,22] });
  const browser = el('div', { bounds: [14,121,1165,656] });
  browser.querySelectorAll = () => [nav];
  browser.classList.contains = c => ['egd-canvas-card','egd-browser-card'].includes(c);
  const document = { documentElement: el('html'), getElementById: id => id === 'egd-preset-bag' ? bag : null,
    querySelectorAll: s => s.includes('nav-btn') ? [nav] : s.includes('egd-canvas-layer') ? [browser] : [],
    addEventListener() {}, removeEventListener() {} };
  const state = { pan: { x: 0, y: 0 }, zoom: .85 };
  const ctx = { window, document, el, state };
  vm.runInNewContext(`${build}\nglobalThis.bar = buildCanvasDesignBar();`, ctx);
  return { bag, nav, browser, bar: ctx.bar, state, window, document, sync: () => state.canvasDesignBar.syncClearance() };
}

test('the rail clears navigation, stays still on repeated layout and returns when clear', () => {
  const {bag, nav, browser, state, sync} = desk();
  const top = () => bag.getBoundingClientRect().top;
  assert.equal(top(), 187);
  sync(); sync(); assert.equal(top(), 187);
  nav.bounds[0] = 125; sync(); assert.equal(top(), 79);
  assert.deepEqual(browser.bounds, [14,121,1165,656]);
  assert.deepEqual(state.pan, { x: 0, y: 0 }); assert.equal(state.zoom, .85);
});
test('a full height rail cannot be pushed below the window', () => {
  const {bag, sync} = desk(); bag.bounds[3] = 740; sync();
  assert.equal(bag.getBoundingClientRect().top, 79);
});

test('a crowded small desk gets one toggle, opens and folds, then restores the wide toolbar', () => {
  const { bar, browser, window, sync } = desk();
  const visible = () => bar.children.filter(e => !e.hidden);
  const original = visible().map(e => e['aria-label']);
  assert.equal(original.length, 5);
  window.innerWidth = 800; window.innerHeight = 600;
  browser.bounds = [0,0,800,600]; sync();
  assert.equal(visible().length, 1);
  const toggle = visible()[0];
  assert.equal(toggle['aria-expanded'], 'false');
  toggle.onclick({ stopPropagation() {} });
  assert.equal(toggle['aria-expanded'], 'true');
  assert.equal(visible().length, 6);
  sync(); assert.equal(visible().length, 6);
  toggle.onclick({ stopPropagation() {} });
  assert.equal(visible().length, 1);
  window.innerWidth = 1440; window.innerHeight = 900;
  browser.bounds = [0,0,1440,900]; sync();
  assert.deepEqual(visible().map(e => e['aria-label']), original);
});

test('a clear right edge keeps all tools on a small desk', () => {
  const { bar, browser, window, sync } = desk();
  window.innerWidth = 800; window.innerHeight = 600;
  browser.bounds = [125,100,400,380]; sync();
  assert.equal(bar.children.filter(e => !e.hidden).length, 5);
});

test('a folded left control never consumes the chat composer row or the right edge', () => {
  const { bar, browser, window, document, sync } = desk();
  window.innerWidth = 800; window.innerHeight = 600;
  browser.bounds = [0,0,800,600]; sync();
  const begin = source.indexOf('  function safeViewportRect(');
  const safe = vm.runInNewContext(`(${source.slice(begin, source.indexOf('\n  }', begin) + 4)})`, { window, document });
  const before = safe();
  const get = document.getElementById;
  document.getElementById = id => id === 'egd-canvas-design-bar' ? bar : get(id);
  bar.bounds = [12,488,64,44];
  assert.equal(safe().bottom, before.bottom);
  bar.children.at(-1).onclick({ stopPropagation() {} });
  bar.bounds = [12,318,64,214];
  assert.equal(safe().right, before.right);
  assert.equal(safe().left, before.left);
});
