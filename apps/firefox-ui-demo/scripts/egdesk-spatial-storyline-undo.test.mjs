import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeStoryline,
  createStorylineController,
} from '../overlay/resources/EGDeskSpatialTour.sys.mjs';
import { createLayoutHistory } from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

function createFakeDom() {
  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      id: '',
      className: '',
      type: '',
      hidden: false,
      textContent: '',
      children: [],
      parentNode: null,
      isConnected: true,
      get firstChild() { return node.children[0] || null; },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') node.id = String(v); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = node.children.indexOf(child);
        if (idx >= 0) node.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      replaceChildren(...items) {
        for (const c of node.children) c.parentNode = null;
        node.children = [];
        for (const item of items) node.appendChild(item);
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
        node.isConnected = false;
      },
      contains(target) {
        if (target === node) return true;
        return node.children.some(c => c.contains(target));
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, ev = {}) {
        const event = { type, preventDefault() {}, stopPropagation() {}, ...ev };
        for (const fn of [...(listeners.get(type) || [])]) fn(event);
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (sel.startsWith('[data-testid="') && c.getAttribute('data-testid') === sel.slice(14, -2)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    };
    return node;
  };
  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, ev = {}) {
      const event = { type, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of [...(winListeners.get(type) || [])]) fn(event);
    },
  };
  const documentElement = makeNode('html');
  const doc = { createElement: makeNode, documentElement, body: documentElement };
  return { doc, win, documentElement };
}

test('EGDeskSpatialTour: normalizeStoryline validates steps and maps macro/meso/micro altitudes', () => {
  assert.equal(normalizeStoryline({ title: 'empty', steps: [] }).ok, false);
  const res = normalizeStoryline({
    title: '정산 검토 흐름',
    steps: [
      { targetId: 'ef-1', targetKind: 'frame', zoom: 'macro', caption: '전체 정산 묶음' },
      { targetId: 'card-file-1', zoom: 'micro', caption: '세부 엑셀 확인' },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.storyline.steps[0].level, 'board');
  assert.equal(res.storyline.steps[1].level, 'card');
});

test('EGDeskSpatialTour: Storyline enforces opt-in camera (Philosophy #5), auto-unfolds collapsed EntityFrame, and cancels on human input', () => {
  const { doc, win, documentElement } = createFakeDom();
  let camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  let cameraApplyCount = 0;

  const frameState = { id: 'ef-budget', frameId: 'ef-budget', collapsed: true, pinnedOpen: false, bounds: { x: 100, y: 100, width: 700, height: 420 } };
  const entityFrames = {
    getFrame: (id) => (id === 'ef-budget' ? frameState : null),
    getFrameForCard: (cid) => (cid === 'card-sheet' ? frameState : null),
    toggleCollapse: (id, force) => {
      if (id === 'ef-budget') frameState.collapsed = force !== undefined ? Boolean(force) : !frameState.collapsed;
    },
  };

  const targets = {
    'ef-budget': { kind: 'frame', id: 'ef-budget', rect: { x: 100, y: 100, width: 700, height: 420 } },
    'card-sheet': { kind: 'card', id: 'card-sheet', rect: { x: 140, y: 160, width: 420, height: 280 } },
    'card-approval': { kind: 'card', id: 'card-approval', rect: { x: 980, y: 180, width: 420, height: 320 } },
  };

  const ctrl = createStorylineController({
    document: doc,
    window: win,
    mountHost: documentElement,
    getCamera: () => camera,
    applyCamera: (next) => { camera = next; cameraApplyCount += 1; },
    getViewport: () => ({ left: 0, top: 44, width: 1280, height: 766 }),
    resolveTarget: (id) => targets[id] || null,
    getEntityFrames: () => entityFrames,
    reducedMotion: true,
  });

  // 1) Register NEVER steals camera focus
  const reg = ctrl.register({
    title: '결재 전 확인',
    steps: [
      { targetId: 'ef-budget', targetKind: 'frame', zoom: 'macro', caption: '전체 개요' },
      { targetId: 'card-sheet', zoom: 'micro', caption: '접힌 프레임 속 시트 확인' },
      { targetId: 'card-approval', zoom: 'micro', caption: '최종 승인 카드' },
    ],
  });
  assert.equal(reg.ok, true);
  assert.equal(reg.cameraMoved, false);
  assert.equal(cameraApplyCount, 0);
  assert.equal(ctrl.isRegistered(), true);
  assert.equal(ctrl.isPlaying(), false);

  const hud = documentElement.querySelector('[data-testid="storyline-hud"]');
  assert.equal(hud.hidden, false);

  // 2) Clicking [흐름 따라가기 ▶] plays step 0 (macro overview)
  hud.querySelector('[data-testid="storyline-play"]').dispatch('click');
  assert.equal(ctrl.isPlaying(), true);
  assert.equal(ctrl.getStepIndex(), 0);
  assert.equal(cameraApplyCount, 1);
  assert.ok(camera.zoom <= 0.58, 'macro step should stay in board/macro zoom band');

  // 3) Next -> step 1 auto-unfolds collapsed Entity Frame!
  hud.querySelector('[data-testid="storyline-next"]').dispatch('click');
  assert.equal(ctrl.getStepIndex(), 1);
  assert.equal(frameState.collapsed, false);
  assert.equal(cameraApplyCount, 2);

  // 4) Next -> step 2 outside ef-budget cleanly re-folds auto-unfolded frame
  hud.querySelector('[data-testid="storyline-next"]').dispatch('click');
  assert.equal(ctrl.getStepIndex(), 2);
  assert.equal(frameState.collapsed, true);

  // 5) Human wheel immediately yields playback control while preserving HUD
  win.dispatch('wheel');
  assert.equal(ctrl.isPlaying(), false);
  assert.equal(hud.hidden, false);

  // 6) Replay then Escape immediately stops
  ctrl.start(1);
  assert.equal(ctrl.isPlaying(), true);
  assert.equal(frameState.collapsed, false);
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(ctrl.isPlaying(), false);
  assert.equal(frameState.collapsed, true);

  ctrl.dismiss();
  assert.equal(ctrl.isRegistered(), false);
  assert.equal(hud.hidden, true);
  ctrl.dispose();
});

test('Atomic undoGroupId: createLayoutHistory supports 1-step compound extra undo/redo rollback', () => {
  const history = createLayoutHistory();
  const liveRects = new Map([
    ['card-1', { x: 100, y: 120, width: 320, height: 220 }],
  ]);

  const before = { atomicUndoGroup: true, direction: 'undo', removeCardIds: ['wgt-1'], connectors: { connectors: [] } };
  const after = { atomicUndoGroup: true, direction: 'redo', createdCards: [{ id: 'wgt-1', kind: 'widget' }], connectors: { connectors: [{ id: 'c1' }] } };

  liveRects.set('card-1', { x: 420, y: 160, width: 320, height: 220 });
  assert.equal(history.record({
    label: 'arrange',
    items: [{ id: 'card-1', before: { x: 100, y: 120, width: 320, height: 220 }, after: { x: 420, y: 160, width: 320, height: 220 } }],
    extra: { before, after },
    token: 'ugrp-agent-1',
  }), true);

  const undone = history.undo((id) => liveRects.get(id));
  assert.equal(undone.status, 'undone');
  assert.equal(undone.token, 'ugrp-agent-1');
  assert.equal(undone.rects[0].x, 100);
  assert.deepEqual(undone.extra.removeCardIds, ['wgt-1']);
  liveRects.set('card-1', { x: 100, y: 120, width: 320, height: 220 });

  const redone = history.redo((id) => liveRects.get(id));
  assert.equal(redone.status, 'redone');
  assert.equal(redone.rects[0].x, 420);
  assert.equal(redone.extra.createdCards[0].id, 'wgt-1');
});
