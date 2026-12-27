import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ucJsPath = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const ucJs = fs.readFileSync(ucJsPath, 'utf8');

class FakeElement {}

class FakeRow extends FakeElement {
  constructor(focusKey, top, height = 56) {
    super();
    this.dataset = { focusKey };
    this._top = top;
    this._height = height;
  }
  getBoundingClientRect() {
    return { top: this._top, bottom: this._top + this._height, height: this._height };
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
  set scrollTop(v) {
    const max = Math.max(0, this.scrollHeight - this.clientHeight);
    this._top = Math.max(0, Math.min(v, max));
  }
  getBoundingClientRect() {
    return { top: this._railTop, bottom: this._railTop + this.clientHeight, height: this.clientHeight };
  }
  querySelector(sel) {
    if (sel === '.egd-codex-thread-home-fixed') {
      return { getBoundingClientRect: () => ({ top: this._railTop, bottom: this._railTop + this._stickyHeight, height: this._stickyHeight }) };
    }
    return null;
  }
  querySelectorAll(sel) {
    if (sel === '.egd-codex-thread-item') return this._rows;
    return [];
  }
  closest(sel) {
    return sel === '.egd-codex-thread-rail' ? this : null;
  }
}

function makeRailHarness() {
  const mountMatch = ucJs.match(/  function mountCodexHUD\(body, codexBridge, options = \{\}\) \{([\s\S]*?)\n  \}/);
  assert.ok(mountMatch, 'mountCodexHUD must exist');
  const mount = mountMatch[1];

  const helperMatch = mount.match(/    const sampleThreadRailScroll = [\s\S]*?\n    \};(?=\n    const onThreadRailScrollGesture)/);
  assert.ok(helperMatch, 'sampleThreadRailScroll/placeThreadRailScroll helpers must exist');
  const gestureMatch = mount.match(/    const onThreadRailScrollGesture = \(ev\) => \{[\s\S]*?\n    \};(?=\n    const onDocumentMouseDown)/);
  assert.ok(gestureMatch, 'onThreadRailScrollGesture must exist');
  const sampleMatch = mount.match(/      const oldThreadRail = body\.querySelector\('\.egd-codex-thread-rail'\);[\s\S]*?body\._egdPendingThreadRailScroll = [^\n]*\n/);
  assert.ok(sampleMatch, 'threadRail sampling block must exist');
  const restoreMatch = mount.match(/      const newThreadRail = body\.querySelector\('\.egd-codex-thread-rail'\);[\s\S]*?(?=\n      const msgEl = body\.querySelector\("\.egd-codex-messages"\);)/);
  assert.ok(restoreMatch, 'threadRail restore block must exist');

  const ctx = { rail: null, frames: [] };
  const body = {
    querySelector: (sel) => (sel === '.egd-codex-thread-rail' ? ctx.rail : null),
    contains: (node) => node === ctx.rail,
  };
  const fn = new Function(
    'body', 'requestAnimationFrame', 'Element', 'ctx',
    `${helperMatch[0]}
     ${gestureMatch[0]}
     const render = (nextRail) => {
       ${sampleMatch[0]}
       ctx.rail = nextRail;
       ${restoreMatch[0]}
     };
     return { render, gesture: onThreadRailScrollGesture, pending: () => body._egdPendingThreadRailScroll };`,
  );
  const api = fn(body, (cb) => ctx.frames.push(cb), FakeElement, ctx);
  return {
    ctx,
    render: (nextRail) => api.render(nextRail),
    gesture: (type = 'wheel') => api.gesture({ type, target: ctx.rail, deltaY: 40, ctrlKey: false, metaKey: false }),
    frame: () => { const q = ctx.frames.splice(0); for (const cb of q) cb(); },
    pending: () => api.pending(),
  };
}

test('thread rail preserves anchor position across rerender even when sticky header height changes and rows shift', () => {
  const h = makeRailHarness();
  const scope = 'hud\0\0all\0user\x40example.test';
  // Initial rail scrolled to 250; sticky bottom = 90; anchor room-c top = 78 (offset = -12)
  const initialRail = new FakeRail({
    scope,
    scrollTop: 250,
    scrollHeight: 1000,
    clientHeight: 300,
    railTop: 0,
    stickyHeight: 90,
    rows: [
      new FakeRow('room-a', 10, 56),
      new FakeRow('room-b', 20, 56),
      new FakeRow('room-c', 78, 56),
      new FakeRow('room-d', 134, 56),
    ],
  });
  h.ctx.rail = initialRail;

  // Rerender: new sticky bottom = 110, room-c now sits at top = 310 when scrollTop = 0
  // Expected: 0 + (310 - 110) - (-12) = 212, clamped to maxScroll = 500 - 300 = 200 -> wait use scrollHeight 470 -> maxScroll 170
  const nextRail = new FakeRail({
    scope,
    scrollTop: 0,
    scrollHeight: 470,
    clientHeight: 300,
    railTop: 0,
    stickyHeight: 110,
    rows: [
      new FakeRow('room-new', 110, 56),
      new FakeRow('room-c', 310, 56),
      new FakeRow('room-d', 366, 56),
    ],
  });
  h.render(nextRail);
  h.frame();
  assert.equal(nextRail.scrollTop, 170, 'clamps anchor offset calculation (212) to maxScroll (170)');

  // With ample scrollHeight, exact 212 is applied
  h.ctx.rail = initialRail;
  const roomyRail = new FakeRail({
    scope,
    scrollTop: 0,
    scrollHeight: 1000,
    clientHeight: 300,
    railTop: 0,
    stickyHeight: 110,
    rows: [
      new FakeRow('room-new', 110, 56),
      new FakeRow('room-c', 310, 56),
    ],
  });
  h.render(roomyRail);
  h.frame();
  assert.equal(roomyRail.scrollTop, 212, 'applies exact anchor calculation when within scroll range');
});

test('consecutive rerenders before rAF carry pending intent, and first wheel gesture applies place() before scrolling', () => {
  const h = makeRailHarness();
  const scope = 'hud\0\0all\0user\x40example.test';
  h.ctx.rail = new FakeRail({
    scope,
    scrollTop: 400,
    scrollHeight: 1200,
    clientHeight: 300,
    stickyHeight: 90,
    rows: [new FakeRow('room-x', 100, 56)],
  });

  // First rerender before rAF runs
  const r1 = new FakeRail({ scope, scrollTop: 0, scrollHeight: 1200, clientHeight: 300, stickyHeight: 90, rows: [new FakeRow('room-x', 500, 56)] });
  h.render(r1);
  assert.equal(r1.scrollTop, 0, 'not yet placed before rAF');

  // Second rerender before rAF runs must carry the pending intent instead of sampling r1.scrollTop === 0
  const r2 = new FakeRail({ scope, scrollTop: 0, scrollHeight: 1200, clientHeight: 300, stickyHeight: 90, rows: [new FakeRow('room-x', 500, 56)] });
  h.render(r2);

  // User wheels on r2 before rAF: place() runs immediately so gesture starts at 400, not 0
  h.gesture('wheel');
  assert.equal(r2.scrollTop, 400, 'first wheel gesture places pending anchor before user scroll');
  assert.equal(h.pending(), null, 'pending intent is consumed by gesture');

  // Later rAF must not overwrite user's scrolled position
  r2.scrollTop = 440;
  h.frame();
  assert.equal(r2.scrollTop, 440, 'stale rAF does not clobber user wheel position');
});

test('changing search query or filter scope resets scroll to top instead of forcing old position', () => {
  const h = makeRailHarness();
  h.ctx.rail = new FakeRail({
    scope: 'hud\0\0all\0user\x40example.test',
    scrollTop: 400,
    scrollHeight: 1200,
    clientHeight: 300,
    rows: [new FakeRow('room-x', 100, 56)],
  });

  const filteredRail = new FakeRail({
    scope: 'hud\0foo\0all\0user\x40example.test',
    scrollTop: 0,
    scrollHeight: 1200,
    clientHeight: 300,
    rows: [new FakeRow('room-x', 500, 56)],
  });
  h.render(filteredRail);
  h.frame();
  assert.equal(filteredRail.scrollTop, 0, 'different query scope does not restore old scrollTop');
});
