import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('    const syncDesignBarClearance = () => {'), src.indexOf('    scheduleDesignBarClearance();\n    return bar;'));

function desk(width) {
  const frames = new Map(), listeners = new Map();
  let seq = 0, hover = false, focused = false, occupied = true;
  const bar = {
    isConnected: true, dataset: {}, style: { setProperty() {}, removeProperty() {} },
    setAttribute() {}, matches: selector => selector === ':hover' ? hover : selector === ':focus-within' && focused,
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: type => listeners.delete(type),
  };
  const window = {
    innerWidth: width, innerHeight: 800, addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(fn) { frames.set(++seq, fn); return seq; }, cancelAnimationFrame: id => frames.delete(id),
  };
  const card = { isConnected: true, getBoundingClientRect: () => ({ left: 130, top: 55, right: width + 10, bottom: 800, width: width - 120, height: 745 }) };
  const document = {
    documentElement: { getAttribute: () => '1', classList: { contains: () => false } },
    getElementById: () => null, querySelectorAll: q => occupied && q.includes('.egd-canvas-card') ? [card] : [],
    get activeElement() { return focused ? { matches: s => s === ':focus-visible' } : null; },
  };
  const state = { zoom: 1, pan: { x: 0, y: 0 } };
  Function('bar', 'state', 'window', 'document', 'getComputedStyle', `
    const syncBarState = () => {}, closeWidgetMenu = () => {}, onDesignBarKeyDown = () => {}, onToolsKeyDown = () => {};
    ${block}`)(bar, state, window, document, () => ({ display: 'flex', visibility: 'visible', opacity: '1' }));
  const api = state.canvasDesignBar;
  api.syncClearance();
  assert.equal(bar.dataset.egdAvoid, 'left-edge');
  return {
    api, side: () => bar.dataset.egdAvoid,
    clear() { occupied = false; state.pan.x += 100; },
    hover(on) { hover = on; listeners.get(on ? 'pointerenter' : 'pointerleave')?.(); },
    focus(on) { focused = on; listeners.get(on ? 'focusin' : 'focusout')?.(); },
    flush() { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(fn => fn()); },
    dispose() { api.dispose(); assert.equal(listeners.size, 0); },
  };
}

for (const width of [860, 1440]) {
  test(`${width}: a camera move after the memo click keeps the tools under the pointer until it leaves`, () => {
    const d = desk(width);
    d.hover(true); d.clear(); d.api.scheduleClearance(); d.flush();
    assert.equal(d.side(), 'left-edge');
    d.api.syncClearance();
    assert.equal(d.side(), 'left-edge');
    d.hover(false); d.flush();
    assert.equal(d.side(), undefined);
    d.dispose();
  });
  test(`${width}: a pending frame cannot displace the tools during keyboard use`, () => {
    const d = desk(width);
    d.clear(); d.api.scheduleClearance(); d.focus(true); d.flush();
    assert.equal(d.side(), 'left-edge');
    d.focus(false); d.flush();
    assert.equal(d.side(), undefined);
    d.dispose();
  });
}

test('leaving with a pointer still over the tools does not release the pending resize until both inputs leave', () => {
  const d = desk(860);
  d.focus(true); d.hover(true); d.clear();
  d.api.scheduleClearance({ immediate: true });
  assert.equal(d.side(), 'left-edge');
  d.focus(false); d.flush();
  assert.equal(d.side(), 'left-edge');
  d.hover(false); d.flush();
  assert.equal(d.side(), undefined);
  d.dispose();
});
