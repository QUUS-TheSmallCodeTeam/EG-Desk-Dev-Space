import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createStorylineController } from '../overlay/resources/EGDeskSpatialTour.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const surfaceSource = fs.readFileSync(SURFACE_JS, 'utf8');

function extractOnBeforePlay() {
  const match = surfaceSource.match(/      onBeforePlay: \(\) => \{([\s\S]*?)\n      \},/);
  if (!match) return null;
  return new Function('state', `return () => {${match[1]}\n};`);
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
  const doc = {
    documentElement: root,
    activeElement: null,
    createElement: makeNode,
    getElementById: () => null,
    querySelectorAll: () => [],
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    performance: { now: () => 0 },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, win, root };
}

test('installSpatialStoryline yields active agentCameraFollow before storyline moves the camera', () => {
  const factory = extractOnBeforePlay();
  assert.ok(factory, 'installSpatialStoryline must wire onBeforePlay to yield active agentCameraFollow');

  const { doc, win, root } = makeFakeDocAndWin();
  const order = [];
  let following = true;
  const state = {
    agentCameraFollow: {
      isFollowing: () => following,
      onUserInput: (reason) => {
        order.push(`af-stop:${reason}`);
        following = false;
        return true;
      },
    },
  };
  const onBeforePlay = factory(state);
  const controller = createStorylineController({
    document: doc,
    window: win,
    mountHost: root,
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    applyCamera: () => order.push('storyline-apply-camera'),
    getViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    resolveTarget: (id) => (id === 'card-a' ? { kind: 'card', id: 'card-a', rect: { x: 100, y: 100, width: 320, height: 220 }, element: null } : null),
    reducedMotion: () => true,
    onBeforePlay,
  });

  // Registering must NOT stop active agentCameraFollow.
  assert.equal(controller.register({
    id: 'story-missing',
    steps: [{ targetId: 'missing-card', targetKind: 'card', zoom: 'micro', title: 'Missing' }],
  }).ok, true);
  assert.equal(following, true, 'register must not stop active agentCameraFollow');

  // Failing to start because all targets are missing must NOT stop active agentCameraFollow.
  assert.equal(controller.start(0), false);
  assert.equal(following, true, 'failed start must not stop active agentCameraFollow');

  // Starting a valid step MUST stop active agentCameraFollow before applying camera.
  assert.equal(controller.register({
    id: 'story-valid',
    steps: [{ targetId: 'card-a', targetKind: 'card', zoom: 'micro', title: 'Card A' }],
  }).ok, true);
  assert.equal(following, true, 're-register must not stop active agentCameraFollow');
  assert.equal(controller.start(0), true);
  assert.equal(following, false, 'valid start must yield active agentCameraFollow');
  assert.deepEqual(order, ['af-stop:zoom', 'storyline-apply-camera']);
});

test('onBeforePlay is a no-op when agentCameraFollow is idle and errors do not crash playback', () => {
  const factory = extractOnBeforePlay();
  assert.ok(factory, 'installSpatialStoryline must wire onBeforePlay');

  let calls = 0;
  const idleFn = factory({
    agentCameraFollow: {
      isFollowing: () => false,
      onUserInput: () => { calls += 1; },
    },
  });
  idleFn();
  assert.equal(calls, 0);

  const { doc, win, root } = makeFakeDocAndWin();
  const controller = createStorylineController({
    document: doc,
    window: win,
    mountHost: root,
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    applyCamera: () => {},
    getViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    resolveTarget: (id) => (id === 'card-b' ? { kind: 'card', id: 'card-b', rect: { x: 100, y: 100, width: 320, height: 220 }, element: null } : null),
    reducedMotion: () => true,
    onBeforePlay: () => { throw new Error('yield boom'); },
  });
  controller.register({
    id: 'story-err',
    steps: [{ targetId: 'card-b', targetKind: 'card', zoom: 'micro', title: 'Card B' }],
  });
  assert.doesNotThrow(() => {
    assert.equal(controller.start(0), true);
  });
});
