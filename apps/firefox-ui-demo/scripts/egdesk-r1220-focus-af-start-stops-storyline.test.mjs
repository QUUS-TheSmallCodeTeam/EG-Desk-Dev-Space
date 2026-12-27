import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createStorylineController } from '../overlay/resources/EGDeskSpatialTour.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const surfaceSource = fs.readFileSync(SURFACE_JS, 'utf8');

function extractAfOnStart() {
  const start = surfaceSource.indexOf('  function installAgentCameraFollow(canvasViewport) {');
  assert.ok(start >= 0, 'installAgentCameraFollow must exist');
  const onStartIdx = surfaceSource.indexOf('      onStart: () => {', start);
  const onStopIdx = surfaceSource.indexOf('      onStop: () => {', onStartIdx);
  assert.ok(onStartIdx > 0 && onStopIdx > onStartIdx);
  const body = surfaceSource.slice(surfaceSource.indexOf('=> {', onStartIdx) + 4, surfaceSource.lastIndexOf('\n      },', onStopIdx));
  return new Function(
    'state',
    'preziArcPlayerInstance',
    'syncWorkingBubbleFollowState',
    `return () => {${body}\n};`,
  );
}

function makeFakeDocAndWin() {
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
      classList: { _set: new Set(), add(c) { this._set.add(c); }, remove(c) { this._set.delete(c); }, contains(c) { return this._set.has(c); } },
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
  let nextRaf = 1;
  const rafs = new Map();
  return {
    doc: {
      documentElement: root,
      activeElement: null,
      createElement: makeNode,
      getElementById: () => null,
      querySelectorAll: () => [],
    },
    win: {
      innerWidth: 1280,
      innerHeight: 800,
      performance: { now: () => 0 },
      requestAnimationFrame(fn) { const id = nextRaf++; rafs.set(id, fn); return id; },
      cancelAnimationFrame(id) { rafs.delete(id); },
      addEventListener() {},
      removeEventListener() {},
    },
    root,
    pendingRafCount: () => rafs.size,
  };
}

test('AgentCameraFollow onStart stops a playing spatialStoryline and cancels its rAF', () => {
  const { doc, win, root, pendingRafCount } = makeFakeDocAndWin();
  const storyline = createStorylineController({
    document: doc,
    window: win,
    mountHost: root,
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    applyCamera: () => {},
    getViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    resolveTarget: (id) => (id === 'card-1' ? { kind: 'card', id: 'card-1', rect: { x: 100, y: 100, width: 320, height: 220 }, element: null } : null),
    reducedMotion: () => false,
  });
  assert.equal(storyline.register({
    id: 'story-af',
    steps: [{ targetId: 'card-1', targetKind: 'card', zoom: 'micro', title: 'Card 1' }],
  }).ok, true);
  assert.equal(storyline.start(0), true);
  assert.equal(storyline.isPlaying(), true);
  assert.ok(pendingRafCount() > 0, 'storyline arc should be queued before AF starts');

  const state = { cameraFollowRevision: 0, spatialStoryline: storyline };
  let synced = 0;
  let cancelledPrezi = 0;
  const onStart = extractAfOnStart()(state, { cancel() { cancelledPrezi += 1; } }, () => { synced += 1; });
  onStart();

  assert.equal(storyline.isPlaying(), false, 'AF onStart must stop playing spatialStoryline');
  assert.equal(storyline.isRegistered(), true, 'AF onStart must keep storyline HUD registered');
  assert.equal(pendingRafCount(), 0, 'storyline rAF must be cancelled when AF starts');
  assert.equal(cancelledPrezi, 1);
  assert.equal(synced, 1);
  assert.equal(state.cameraFollowRevision, 1);
});

test('AgentCameraFollow onStart isolates stop errors and skips idle/absent storyline', () => {
  let stopCalls = 0;
  const stateIdle = {
    cameraFollowRevision: 0,
    spatialStoryline: { isPlaying: () => false, stop: () => { stopCalls += 1; } },
  };
  let synced = 0;
  extractAfOnStart()(stateIdle, { cancel() {} }, () => { synced += 1; })();
  assert.equal(stopCalls, 0);
  assert.equal(synced, 1);

  const stateThrow = {
    cameraFollowRevision: 0,
    spatialStoryline: { isPlaying: () => true, stop: () => { throw new Error('stop boom'); } },
  };
  assert.doesNotThrow(() => extractAfOnStart()(stateThrow, { cancel() {} }, () => { synced += 1; })());
  assert.equal(synced, 2);

  const stateAbsent = { cameraFollowRevision: 0 };
  assert.doesNotThrow(() => extractAfOnStart()(stateAbsent, { cancel() {} }, () => { synced += 1; })());
  assert.equal(synced, 3);
});
