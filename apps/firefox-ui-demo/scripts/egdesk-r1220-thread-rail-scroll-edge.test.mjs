import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ucJsPath = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const ucJs = fs.readFileSync(ucJsPath, 'utf8');

class FakeElement {}

class FakeSearchInput extends FakeElement {
  constructor(rail) {
    super();
    this._rail = rail;
  }
  closest(sel) {
    if (sel === '.egd-codex-thread-rail') return this._rail;
    if (sel.includes('input')) return this;
    return null;
  }
}

class FakeRail extends FakeElement {
  constructor({ scope, scrollTop = 0, scrollHeight = 1200, clientHeight = 300, railTop = 0, stickyHeight = 90, rows = [] }) {
    super();
    this.dataset = { scrollScope: scope };
    this._top = scrollTop;
    this.scrollHeight = scrollHeight;
    this.clientHeight = clientHeight;
    this._railTop = railTop;
    this._stickyHeight = stickyHeight;
    this._rows = rows;
    this.isConnected = true;
  }
  get scrollTop() { return this._top; }
  set scrollTop(v) { this._top = v; }
  getBoundingClientRect() {
    return { top: this._railTop, bottom: this._railTop + this.clientHeight, height: this.clientHeight };
  }
  querySelector(sel) {
    if (sel === '.egd-codex-thread-home-fixed') {
      return { getBoundingClientRect: () => ({ top: this._railTop, bottom: this._railTop + this._stickyHeight, height: this._stickyHeight }) };
    }
    return null;
  }
  querySelectorAll() { return this._rows; }
  closest(sel) { return sel === '.egd-codex-thread-rail' ? this : null; }
}

function makeHarness() {
  const mountMatch = ucJs.match(/  function mountCodexHUD\(body, codexBridge, options = \{\}\) \{([\s\S]*?)\n  \}/);
  assert.ok(mountMatch, 'mountCodexHUD must exist');
  const mount = mountMatch[1];
  const helperMatch = mount.match(/    const sampleThreadRailScroll = [\s\S]*?\n    \};(?=\n    const onThreadRailScrollGesture)/);
  const gestureMatch = mount.match(/    const onThreadRailScrollGesture = \(ev\) => \{[\s\S]*?\n    \};(?=\n    const onDocumentMouseDown)/);
  const sampleMatch = mount.match(/      const oldThreadRail = body\.querySelector\('\.egd-codex-thread-rail'\);[\s\S]*?body\._egdPendingThreadRailScroll = [^\n]*\n/);
  const restoreMatch = mount.match(/      const newThreadRail = body\.querySelector\('\.egd-codex-thread-rail'\);[\s\S]*?(?=\n      const msgEl = body\.querySelector\("\.egd-codex-messages"\);)/);
  assert.ok(helperMatch && gestureMatch && sampleMatch && restoreMatch);

  const ctx = { rail: null, frames: [] };
  const body = {
    querySelector: (sel) => (sel === '.egd-codex-thread-rail' ? ctx.rail : null),
    contains: (node) => node === ctx.rail || node?._rail === ctx.rail,
  };
  const api = new Function(
    'body', 'requestAnimationFrame', 'Element', 'ctx',
    `${helperMatch[0]}
     ${gestureMatch[0]}
     const render = (nextRail) => {
       ${sampleMatch[0]}
       ctx.rail = nextRail;
       ${restoreMatch[0]}
     };
     return { render, gesture: onThreadRailScrollGesture, placeThreadRailScroll, pending: () => body._egdPendingThreadRailScroll };`,
  )(body, (cb) => ctx.frames.push(cb), FakeElement, ctx);

  return {
    mount,
    ctx,
    render: api.render,
    gesture: api.gesture,
    place: api.placeThreadRailScroll,
    pending: api.pending,
    frame: () => { const q = ctx.frames.splice(0); for (const cb of q) cb(); },
  };
}

test('typing Space/Arrow keys inside thread search input does not trigger or cancel pending thread rail scroll', () => {
  const h = makeHarness();
  const scope = 'hud\0\0all\0u@test';
  h.ctx.rail = new FakeRail({ scope, scrollTop: 320, scrollHeight: 1200, clientHeight: 300 });
  const nextRail = new FakeRail({ scope, scrollTop: 0, scrollHeight: 1200, clientHeight: 300 });
  h.render(nextRail);

  const searchInput = new FakeSearchInput(nextRail);
  h.gesture({ type: 'keydown', key: ' ', target: searchInput });
  h.gesture({ type: 'keydown', key: 'ArrowDown', target: searchInput });
  assert.ok(h.pending() !== null, 'search input keystrokes must not consume pending scroll intent');
  assert.equal(nextRail.scrollTop, 0, 'search input keystrokes must not prematurely place scroll');

  h.frame();
  assert.equal(nextRail.scrollTop, 320, 'rAF still restores rail scroll cleanly');
});

test('placeThreadRailScroll clamps to 0 when list shrinks so scrollHeight <= clientHeight (maxScroll === 0)', () => {
  const h = makeHarness();
  const shortRail = new FakeRail({ scope: 'hud\0\0all\0u@test', scrollTop: 0, scrollHeight: 300, clientHeight: 500 });
  h.place(shortRail, { scope: 'hud\0\0all\0u@test', top: 400, atTop: false, anchors: [] });
  assert.equal(shortRail.scrollTop, 0, 'must clamp to 0 when scrollHeight <= clientHeight');
});

test('direct scrollbar scroll cancels pending rAF without snapping back, and touchstart/scroll listeners are wired and cleaned up', () => {
  const h = makeHarness();
  const scope = 'hud\0\0all\0u@test';
  h.ctx.rail = new FakeRail({ scope, scrollTop: 400, scrollHeight: 1200, clientHeight: 300 });
  const nextRail = new FakeRail({ scope, scrollTop: 0, scrollHeight: 1200, clientHeight: 300 });
  h.render(nextRail);

  // User drags scrollbar to 120 before rAF fires -> scroll event cancels pending restore
  nextRail.scrollTop = 120;
  h.gesture({ type: 'scroll', target: nextRail });
  assert.equal(h.pending(), null, 'direct scroll must cancel pending restore');
  h.frame();
  assert.equal(nextRail.scrollTop, 120, 'rAF must not snap scrollbar drag back to 400');

  assert.match(h.mount, /body\.addEventListener\('touchstart',\s*onThreadRailScrollGesture/);
  assert.match(h.mount, /body\.addEventListener\('scroll',\s*onThreadRailScrollGesture,\s*true\)/);
  assert.match(h.mount, /body\.removeEventListener\('touchstart',\s*onThreadRailScrollGesture,\s*true\)/);
  assert.match(h.mount, /body\.removeEventListener\('scroll',\s*onThreadRailScrollGesture,\s*true\)/);
});
