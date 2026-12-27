import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createStorylineController } from '../overlay/resources/EGDeskSpatialTour.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const surfaceSource = fs.readFileSync(SURFACE_JS, 'utf8');

function extractOnToggleCollapse() {
  const match = surfaceSource.match(/      onToggleCollapse: \(frame, collapsed, meta = \{\}\) => \{([\s\S]*?)\n      \},/);
  assert.ok(match, 'onToggleCollapse must be extractable from eg-desk-surface.uc.js');
  return new Function('state', `return (frame, collapsed, meta = {}) => {${match[1]}\n};`);
}

function makeFakeDocAndWin() {
  const listeners = new Map();
  const makeNode = (tag) => {
    const attrs = new Map();
    const children = [];
    const node = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      style: {},
      dataset: {},
      children,
      isConnected: true,
      parentNode: null,
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        contains(c) { return this._set.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(child) { child.parentNode = node; children.push(child); return child; },
      removeChild(child) { const i = children.indexOf(child); if (i >= 0) children.splice(i, 1); child.parentNode = null; },
      remove() { if (node.parentNode) node.parentNode.removeChild(node); },
      contains(t) { return t === node || children.some(c => c.contains?.(t)); },
      addEventListener() {},
      removeEventListener() {},
      get firstChild() { return children[0] || null; },
      get textContent() { return node._text || ''; },
      set textContent(v) { node._text = String(v); },
    };
    return node;
  };
  const root = makeNode('html');
  const doc = {
    documentElement: root,
    activeElement: null,
    createElement: makeNode,
    getElementById: () => null,
    querySelectorAll: () => [],
  };
  let nextRaf = 1;
  const rafs = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    performance: { now: () => 0 },
    requestAnimationFrame(fn) { const id = nextRaf++; rafs.set(id, fn); return id; },
    cancelAnimationFrame(id) { rafs.delete(id); },
    addEventListener(type, fn, capture) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    },
    removeEventListener(type, fn, capture) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      const arr = listeners.get(key);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEscape() {
      const ev = {
        key: 'Escape',
        target: root,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 27,
        which: 27,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
      };
      for (const fn of [...(listeners.get('keydown:cap') || [])]) fn(ev);
      return ev;
    },
    pendingRafCount: () => rafs.size,
  };
  return { doc, win, root };
}

test('first Esc stops storyline and collapses auto-unfolded frame instead of yielding to entity-frame-expand', () => {
  const { doc, win, root } = makeFakeDocAndWin();
  const state = { expandedByActionFrameIds: [] };
  const onToggleCollapse = extractOnToggleCollapse()(state);

  const frame = { frameId: 'f-collapsed', id: 'f-collapsed', collapsed: true, pinnedOpen: false, bounds: { x: 100, y: 100, width: 400, height: 300 }, cardIds: ['card-1'] };
  const frames = {
    getFrame: (id) => (id === frame.frameId ? frame : null),
    getFrameForCard: (cid) => (cid === 'card-1' ? frame : null),
    isMacroFolded: () => false,
    isPinnedOpen: () => frame.pinnedOpen,
    toggleCollapse(fid, nextCollapsed, opts = {}) {
      if (fid !== frame.frameId) return { frame: null };
      frame.collapsed = Boolean(nextCollapsed);
      const reason = opts.reason || (frame.collapsed ? 'action-collapse' : 'action-expand');
      onToggleCollapse(frame, frame.collapsed, { reason });
      return { frame, collapsed: frame.collapsed };
    },
  };

  let cameraCalls = 0;
  const controller = createStorylineController({
    document: doc,
    window: win,
    mountHost: root,
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    applyCamera: () => { cameraCalls += 1; },
    getViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    resolveTarget: (id) => (id === 'card-1' ? { kind: 'card', id: 'card-1', rect: { x: 120, y: 140, width: 320, height: 220 }, element: null } : null),
    getEntityFrames: () => frames,
    reducedMotion: () => false,
    hasHigherOverlay: () => state.expandedByActionFrameIds.some((fid) => {
      const live = frames.getFrame(fid);
      return live && live.collapsed !== true;
    }),
  });

  const reg = controller.register({
    id: 'story-1',
    steps: [{ targetId: 'card-1', targetKind: 'card', zoom: 'micro', title: 'Step 1' }],
  });
  assert.equal(reg.ok, true);
  assert.equal(controller.start(0), true);
  assert.equal(controller.isPlaying(), true);
  assert.equal(frame.collapsed, false, 'storyline auto-unfolds collapsed enclosing frame');
  assert.equal(state.expandedByActionFrameIds.includes('f-collapsed'), false, 'storyline auto-unfold must not enter expandedByActionFrameIds');
  assert.ok(win.pendingRafCount() > 0, 'arc animation should be queued before Escape');

  const ev = win.dispatchEscape();
  assert.equal(ev.defaultPrevented, true);
  assert.equal(controller.isPlaying(), false, 'first Esc must stop storyline');
  assert.equal(frame.collapsed, true, 'first Esc must restore auto-unfolded frame to collapsed');
  assert.equal(win.pendingRafCount(), 0, 'arc animation must be cancelled');
  assert.equal(cameraCalls, 0);
});

test('manual expand still records in expandedByActionFrameIds and Escape yields to it', () => {
  const { doc, win, root } = makeFakeDocAndWin();
  const state = { expandedByActionFrameIds: [] };
  const onToggleCollapse = extractOnToggleCollapse()(state);

  const manualFrame = { frameId: 'f-manual', id: 'f-manual', collapsed: true, pinnedOpen: false, bounds: { x: 0, y: 0, width: 200, height: 200 }, cardIds: [] };
  const cardFrame = { frameId: 'f-open', id: 'f-open', collapsed: false, pinnedOpen: false, bounds: { x: 100, y: 100, width: 400, height: 300 }, cardIds: ['card-2'] };
  const frames = {
    getFrame: (id) => (id === manualFrame.frameId ? manualFrame : id === cardFrame.frameId ? cardFrame : null),
    getFrameForCard: (cid) => (cid === 'card-2' ? cardFrame : null),
    isMacroFolded: () => false,
    isPinnedOpen: () => false,
    toggleCollapse(fid, nextCollapsed, opts = {}) {
      const target = frames.getFrame(fid);
      if (!target) return { frame: null };
      target.collapsed = Boolean(nextCollapsed);
      const reason = opts.reason || (target.collapsed ? 'action-collapse' : 'action-expand');
      onToggleCollapse(target, target.collapsed, { reason });
      return { frame: target, collapsed: target.collapsed };
    },
  };

  frames.toggleCollapse('f-manual', false);
  assert.deepEqual(state.expandedByActionFrameIds, ['f-manual']);

  const controller = createStorylineController({
    document: doc,
    window: win,
    mountHost: root,
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    applyCamera: () => {},
    getViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    resolveTarget: (id) => (id === 'card-2' ? { kind: 'card', id: 'card-2', rect: { x: 120, y: 140, width: 320, height: 220 }, element: null } : null),
    getEntityFrames: () => frames,
    reducedMotion: () => false,
    hasHigherOverlay: () => state.expandedByActionFrameIds.some((fid) => {
      const live = frames.getFrame(fid);
      return live && live.collapsed !== true;
    }),
  });

  controller.register({
    id: 'story-2',
    steps: [{ targetId: 'card-2', targetKind: 'card', zoom: 'micro', title: 'Step 1' }],
  });
  assert.equal(controller.start(0), true);
  win.dispatchEscape();
  assert.equal(controller.isPlaying(), true, 'Esc must yield to manually expanded frame');
});
