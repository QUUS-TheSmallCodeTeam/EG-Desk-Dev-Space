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
for (const source of ['search input', 'rail', 'none', 'search key']) {
  test(`pending scroll restore with ${source}`, () => {
    const h = makeHarness();
    const scope = source === 'search key' ? 'hud\0\0all\0u' : 'hud\0\0all\0user';
    h.ctx.rail = new FakeRail({ scope, scrollTop: 320 });
    const next = new FakeRail({ scope });
    const input = new FakeSearchInput(next);
    h.render(next);
    const intent = h.pending();
    assert.ok(intent);
    if (source === 'search input') {
      input.scrollLeft = 120;
      h.gesture({ type: 'scroll', target: input });
    } else if (source === 'rail') {
      next.scrollTop = 125;
      h.gesture({ type: 'scroll', target: next });
    } else if (source === 'search key') {
      h.gesture({ type: 'keydown', target: input, key: 'Home' });
    }
    const pendingBeforeFrame = h.pending();
    h.frame();
    assert.equal(next.scrollTop, source === 'rail' ? 125 : 320);
    assert.equal(pendingBeforeFrame, source === 'rail' ? null : intent);
    if (source === 'search input') assert.equal(input.scrollLeft, 120);
    assert.equal(h.pending(), null);
  });
}
