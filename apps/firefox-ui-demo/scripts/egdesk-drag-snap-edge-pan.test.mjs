import test from 'node:test';
import assert from 'node:assert/strict';

import * as DragSnap from '../overlay/resources/EGDeskDragSnap.sys.mjs';
import * as EdgePan from '../overlay/resources/EGDeskEdgePan.sys.mjs';
import * as CardMinimize from '../overlay/resources/EGDeskCardMinimize.sys.mjs';
import * as ZoomCraft from '../overlay/resources/EGDeskZoomTileRailCraft.sys.mjs';

// Minimal cross-realm DOM fake for testing DOM controllers in Node without browser globals.
function createFakeDocument({ reducedMotion = false } = {}) {
  const byId = new Map();

  function makeClassList(el) {
    const set = new Set();
    return {
      add(...names) { for (const n of names) if (n) set.add(n); },
      remove(...names) { for (const n of names) set.delete(n); },
      contains(name) { return set.has(name); },
      toggle(name, force) {
        if (force === undefined) {
          if (set.has(name)) { set.delete(name); return false; }
          set.add(name);
          return true;
        }
        if (force) set.add(name);
        else set.delete(name);
        return !!force;
      },
      toArray() { return Array.from(set); },
    };
  }

  function createElement(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const classList = makeClassList();
    let idVal = '';
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      style: {},
      dataset: {},
      hidden: false,
      textContent: '',
      value: undefined,
      parentNode: null,
      isConnected: true,
      children,
      childNodes: children,
      classList,
      get firstChild() { return children[0] || null; },
      get id() { return idVal; },
      set id(val) {
        if (idVal && byId.get(idVal) === el) byId.delete(idVal);
        idVal = String(val || '');
        if (idVal) byId.set(idVal, el);
      },
      get className() { return classList.toArray().join(' '); },
      set className(val) {
        for (const existing of classList.toArray()) classList.remove(existing);
        for (const part of String(val || '').split(/\s+/).filter(Boolean)) classList.add(part);
      },
      setAttribute(name, value) {
        const key = String(name);
        const str = String(value);
        attrs.set(key, str);
        if (key === 'id') el.id = str;
        if (key === 'class') el.className = str;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          el.dataset[camel] = str;
        }
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null;
      },
      removeAttribute(name) {
        const key = String(name);
        attrs.delete(key);
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete el.dataset[camel];
        }
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && child.parentNode !== el) {
          child.parentNode.removeChild(child);
        }
        if (!children.includes(child)) children.push(child);
        child.parentNode = el;
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        if (child) child.parentNode = null;
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
        if (idVal && byId.get(idVal) === el) byId.delete(idVal);
        el.isConnected = false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event = {}) {
        const list = listeners.get(type) || [];
        for (const fn of list) fn(event);
      },
      querySelector(selector) {
        const parts = String(selector || '').split(',').map(s => s.trim()).filter(Boolean);
        const matchesOne = (node, sel) => {
          if (sel.startsWith('.')) return node.classList.contains(sel.slice(1));
          if (sel.startsWith('#')) return node.id === sel.slice(1);
          return node.tagName.toLowerCase() === sel.toLowerCase();
        };
        const queue = [...children];
        while (queue.length) {
          const next = queue.shift();
          if (parts.some(sel => matchesOne(next, sel))) return next;
          queue.push(...next.children);
        }
        return null;
      },
    };
    return el;
  }

  const body = createElement('body');
  const documentElement = createElement('html');
  documentElement.appendChild(body);

  return {
    body,
    documentElement,
    createElement,
    getElementById(id) { return byId.get(id) || null; },
    defaultView: {
      matchMedia(query) {
        return {
          matches: query.includes('prefers-reduced-motion: reduce') ? reducedMotion : false,
        };
      },
    },
  };
}

// ============================================================================
// 1. EGDeskDragSnap.sys.mjs tests
// ============================================================================

test('DragSnap: top edge triggers Focus snap and respects open Side-Dock inset (right & left)', () => {
  const closed = DragSnap.resolveDragSnapZone({
    clientX: 700,
    clientY: 20,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'right',
    sideDockWidth: 420,
    sideDockOpen: false,
  });
  assert.ok(closed);
  assert.equal(closed.zone, 'focus');
  assert.equal(closed.label, '전체 화면');
  assert.equal('cancelHint' in closed, false);
  assert.deepEqual(closed.previewRect, { left: 10, top: 10, width: 1420, height: 880 });
  assert.equal(closed.sideDockReservedPx, 0);

  const openRight = DragSnap.resolveDragSnapZone({
    clientX: 700,
    clientY: 28,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'right',
    sideDockWidth: 420,
    sideDockOpen: true,
  });
  assert.ok(openRight);
  assert.equal(openRight.zone, 'focus');
  assert.equal(openRight.sideDockReservedPx, 420);
  assert.deepEqual(openRight.previewRect, { left: 10, top: 10, width: 1000, height: 880 });

  const openLeft = DragSnap.resolveDragSnapZone({
    clientX: 700,
    clientY: 12,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'left',
    sideDockWidth: 400,
    sideDockOpen: true,
  });
  assert.ok(openLeft);
  assert.equal(openLeft.zone, 'focus');
  assert.equal(openLeft.sideDockReservedPx, 400);
  assert.deepEqual(openLeft.previewRect, { left: 410, top: 10, width: 1020, height: 880 });
});

test('DragSnap: right and left edges trigger Side-Dock snap matching sideDockSide and stack label when open', () => {
  const rightSnap = DragSnap.resolveDragSnapZone({
    clientX: 1412,
    clientY: 450,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'right',
    sideDockWidth: 420,
    sideDockOpen: false,
  });
  assert.ok(rightSnap);
  assert.equal(rightSnap.zone, 'side-dock');
  assert.equal(rightSnap.side, 'right');
  assert.equal(rightSnap.label, '오른쪽 고정');
  assert.equal('cancelHint' in rightSnap, false);
  assert.deepEqual(rightSnap.previewRect, { left: 1010, top: 10, width: 420, height: 880 });

  // Opposite (left) edge must NOT trigger side-dock when sideDockSide === 'right'.
  const wrongSide = DragSnap.resolveDragSnapZone({
    clientX: 10,
    clientY: 450,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'right',
    sideDockWidth: 420,
  });
  assert.equal(wrongSide, null);

  const leftSnap = DragSnap.resolveDragSnapZone({
    clientX: 32,
    clientY: 450,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'left',
    sideDockWidth: 380,
    sideDockOpen: false,
  });
  assert.ok(leftSnap);
  assert.equal(leftSnap.zone, 'side-dock');
  assert.equal(leftSnap.side, 'left');
  assert.equal(leftSnap.label, '왼쪽 고정');
  assert.equal('cancelHint' in leftSnap, false);
  assert.deepEqual(leftSnap.previewRect, { left: 10, top: 10, width: 380, height: 880 });

  // When Side-Dock is already open, snapping to the dock edge shows crisp stack copy.
  const stackSnap = DragSnap.resolveDragSnapZone({
    clientX: 1420,
    clientY: 450,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'right',
    sideDockWidth: 420,
    sideDockOpen: true,
  });
  assert.ok(stackSnap);
  assert.equal(stackSnap.zone, 'side-dock');
  assert.equal(stackSnap.label, '스택에 추가');
  assert.equal('cancelHint' in stackSnap, false);
});

test('DragSnap: hysteresis prevents edge flicker, releases past +18px, and honors Alt/eligibility', () => {
  // Outside entry (28px), without activeZone -> null.
  assert.equal(DragSnap.resolveDragSnapZone({
    clientX: 700,
    clientY: 40,
    viewportWidth: 1440,
    viewportHeight: 900,
  }), null);

  // Inside hysteresis band (28 + 18 = 46px) with activeZone: 'focus' -> holds 'focus'.
  const heldFocus = DragSnap.resolveDragSnapZone({
    clientX: 700,
    clientY: 46,
    viewportWidth: 1440,
    viewportHeight: 900,
    activeZone: 'focus',
  });
  assert.equal(heldFocus?.zone, 'focus');

  // Past hysteresis margin (47px) -> releases cleanly.
  assert.equal(DragSnap.resolveDragSnapZone({
    clientX: 700,
    clientY: 47,
    viewportWidth: 1440,
    viewportHeight: 900,
    activeZone: 'focus',
  }), null);

  // Side-dock hysteresis: right edge 1440 - (32 + 18) = 1390 holds, 1389 releases.
  const heldSide = DragSnap.resolveDragSnapZone({
    clientX: 1390,
    clientY: 450,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'right',
    activeZone: 'side-dock',
  });
  assert.equal(heldSide?.zone, 'side-dock');

  assert.equal(DragSnap.resolveDragSnapZone({
    clientX: 1389,
    clientY: 450,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'right',
    activeZone: 'side-dock',
  }), null);

  // Alt key cancels immediately even inside entry zone and with activeZone set.
  assert.equal(DragSnap.resolveDragSnapZone({
    clientX: 700,
    clientY: 8,
    viewportWidth: 1440,
    viewportHeight: 900,
    altKey: true,
    activeZone: 'focus',
  }), null);

  // Eligibility gates block ineligible zones.
  assert.equal(DragSnap.resolveDragSnapZone({
    clientX: 700,
    clientY: 10,
    viewportWidth: 1440,
    viewportHeight: 900,
    cardEligibleForFocus: false,
  }), null);

  assert.equal(DragSnap.resolveDragSnapZone({
    clientX: 1430,
    clientY: 400,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'right',
    cardEligibleForSideDock: false,
  }), null);
});

test('DragSnap: createDragSnapPreview manages #egd-drag-snap-preview DOM and prefers-reduced-motion', () => {
  const doc = createFakeDocument({ reducedMotion: true });
  const preview = DragSnap.createDragSnapPreview(doc);
  assert.equal(preview.isVisible(), false);
  assert.equal(preview.element, null);

  const snap = DragSnap.resolveDragSnapZone({
    clientX: 1425,
    clientY: 300,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'right',
    sideDockWidth: 420,
  });

  assert.equal(preview.show(snap), true);
  assert.equal(preview.isVisible(), true);
  assert.equal(preview.getCurrent()?.zone, 'side-dock');

  const root = doc.getElementById(DragSnap.DRAG_SNAP_PREVIEW_ID);
  assert.ok(root);
  assert.equal(root.hidden, false);
  assert.equal(root.getAttribute('aria-hidden'), 'false');
  assert.equal(root.getAttribute('data-zone'), 'side-dock');
  assert.equal(root.getAttribute('data-side'), 'right');
  assert.equal(root.getAttribute('data-reduced-motion'), 'true');
  assert.equal(root.classList.contains('egd-drag-snap-preview-visible'), true);

  const rectEl = root.querySelector('.egd-drag-snap-preview-rect');
  const pillEl = root.querySelector('.egd-drag-snap-preview-pill');
  const pillLabelEl = pillEl.querySelector('.egd-drag-snap-preview-label');
  const pillHintEl = pillEl.querySelector('.egd-drag-snap-preview-hint');
  assert.equal(rectEl.style.left, '1010px');
  assert.equal(rectEl.style.width, '420px');
  assert.equal(rectEl.style.transition, 'none');
  assert.equal(pillLabelEl.textContent, '오른쪽 고정');
  assert.equal(pillHintEl, null, '1-gesture physical snap renders zero keyboard-combo hint');

  preview.hide();
  assert.equal(preview.isVisible(), false);
  assert.equal(root.hidden, true);
  assert.equal(root.getAttribute('aria-hidden'), 'true');
  assert.equal(root.getAttribute('data-zone'), null);

  preview.destroy();
  assert.equal(preview.element, null);
  assert.equal(doc.getElementById(DragSnap.DRAG_SNAP_PREVIEW_ID), null);
});

// ============================================================================
// 2. EGDeskEdgePan.sys.mjs tests
// ============================================================================

test('EdgePan: dead zone in interior, smooth monotonic scaling near edges, and world card lock', () => {
  const center = EdgePan.computeEdgePanVelocity({
    clientX: 720,
    clientY: 450,
    viewportWidth: 1440,
    viewportHeight: 900,
    zoom: 0.5,
  });
  assert.equal(center.active, false);
  assert.equal(center.dxPan, 0);
  assert.equal(center.dyPan, 0);
  assert.equal(center.dxWorld, 0);
  assert.equal(center.dyWorld, 0);

  // Near bottom edge: shallow intrusion vs deep intrusion scales smoothly from 4 to 18.
  const shallowBottom = EdgePan.computeEdgePanVelocity({
    clientX: 720,
    clientY: 856, // 4px into 48px margin
    viewportWidth: 1440,
    viewportHeight: 900,
    zoom: 0.5,
  });
  const deepBottom = EdgePan.computeEdgePanVelocity({
    clientX: 720,
    clientY: 900, // 48px into 48px margin (at border)
    viewportWidth: 1440,
    viewportHeight: 900,
    zoom: 0.5,
  });

  assert.equal(shallowBottom.active, true);
  assert.equal(shallowBottom.edges.bottom, true);
  assert.equal(deepBottom.active, true);
  // Panning toward +worldY shifts pan negative (dyPan < 0), card shifts +dyWorld = -dyPan / zoom.
  assert.ok(shallowBottom.dyPan < -4 && shallowBottom.dyPan > -6);
  assert.ok(Math.abs(deepBottom.dyPan - -18) < 1e-6);
  assert.ok(Math.abs(deepBottom.dyPan) > Math.abs(shallowBottom.dyPan));
  assert.ok(Math.abs(deepBottom.dyWorld - 36) < 1e-6); // -(-18) / 0.5 = 36

  // Left edge (non-dock side when right dock): shifts pan positive, card moves negative world X.
  const leftEdge = EdgePan.computeEdgePanVelocity({
    clientX: 0,
    clientY: 450,
    viewportWidth: 1440,
    viewportHeight: 900,
    zoom: 2,
  });
  assert.equal(leftEdge.active, true);
  assert.equal(leftEdge.edges.left, true);
  assert.ok(Math.abs(leftEdge.dxPan - 18) < 1e-6);
  assert.ok(Math.abs(leftEdge.dxWorld - -9) < 1e-6); // -18 / 2 = -9
});

test('EdgePan: yields cleanly to active focus/side-dock snap zones and clamps frame delta spikes', () => {
  const yieldedFocus = EdgePan.computeEdgePanVelocity({
    clientX: 700,
    clientY: 10,
    viewportWidth: 1440,
    viewportHeight: 900,
    zoom: 1,
    snapZoneActive: 'focus',
  });
  assert.equal(yieldedFocus.active, false);
  assert.equal(yieldedFocus.yieldedToSnap, true);
  assert.equal(yieldedFocus.dyPan, 0);

  const yieldedSide = EdgePan.computeEdgePanVelocity({
    clientX: 1430,
    clientY: 400,
    viewportWidth: 1440,
    viewportHeight: 900,
    zoom: 1,
    snapZoneActive: { zone: 'side-dock', side: 'right' },
  });
  assert.equal(yieldedSide.active, false);
  assert.equal(yieldedSide.yieldedToSnap, true);
  assert.equal(yieldedSide.dxPan, 0);

  // Frame delta spike (500ms lag) must clamp to maxFrameDeltaMs (50ms -> 3x 60fps step = 54px max).
  const spiked = EdgePan.computeEdgePanVelocity({
    clientX: 1440,
    clientY: 450,
    viewportWidth: 1440,
    viewportHeight: 900,
    zoom: 1,
    frameDeltaMs: 500,
    maxFrameDeltaMs: 50,
  });
  assert.equal(spiked.active, true);
  assert.ok(Math.abs(spiked.dxPan - -54) < 1e-6);
  assert.ok(Math.abs(spiked.dxWorld - 54) < 1e-6);
});

test('EdgePan: createEdgePanLoop runs steps, stops cleanly, and honors screen-card lock invariant', () => {
  const scheduled = [];
  const steps = [];
  let pointer = { clientX: 1435, clientY: 895, viewportWidth: 1440, viewportHeight: 900, zoom: 0.75 };

  const loop = EdgePan.createEdgePanLoop({
    getState: () => pointer,
    onStep: v => steps.push(v),
    requestFrame: fn => { scheduled.push(fn); return scheduled.length; },
    cancelFrame: () => {},
  });

  loop.start();
  assert.equal(loop.isRunning(), true);
  assert.equal(scheduled.length, 1);

  scheduled[0](1000);
  assert.equal(steps.length, 1);
  // Invariant: world + pan/zoom shift keeps pointer screen coord constant.
  const v = steps[0];
  assert.ok(Math.abs(v.dxPan + v.dxWorld * pointer.zoom) < 1e-9);
  assert.ok(Math.abs(v.dyPan + v.dyWorld * pointer.zoom) < 1e-9);

  // Return null state -> loop stops automatically.
  pointer = null;
  scheduled[1](1016.67);
  assert.equal(loop.isRunning(), false);
  assert.equal(steps.length, 1);
});

// ============================================================================
// 3. EGDeskCardMinimize.sys.mjs tests
// ============================================================================

test('CardMinimize: resolves real page title/hostname/filename/memo snippet and never generic 브라우저', () => {
  // Browser card with generic title '브라우저' + real URL -> falls back to crisp hostname/path!
  const genericBrowser = {
    id: 'card-browser-1',
    classList: { contains: name => name === 'egd-browser-card' },
    _browserState: {
      title: '브라우저',
      url: 'https://www.github.com/openai/codex',
      faviconUrl: 'https://github.com/favicon.ico',
    },
    style: { left: '120px', top: '80px', width: '720px', height: '540px' },
  };
  const browserTile = CardMinimize.resolveMinimizedCardTile(genericBrowser);
  assert.equal(browserTile.kind, 'browser');
  assert.equal(browserTile.iconName, 'browser');
  assert.equal(browserTile.tileSizePx, 96);
  assert.notEqual(browserTile.title, '브라우저');
  assert.equal(browserTile.title, 'github.com/openai');
  assert.equal(browserTile.faviconUrl, 'https://github.com/favicon.ico');
  assert.equal(browserTile.restoreGeometry.width, '720px');
  assert.equal(browserTile.restoreGeometry.height, '540px');

  // Browser card with real page title keeps crisp page title.
  const namedBrowser = {
    id: 'card-browser-2',
    classList: { contains: name => name === 'egd-browser-card' },
    _browserState: {
      title: 'EG-Desk Architecture Roadmap',
      url: 'https://docs.example.test/roadmap',
      faviconUrl: 'javascript:alert(1)', // unsafe scheme must be stripped!
    },
    style: { width: '640px', height: '480px' },
  };
  const namedTile = CardMinimize.resolveMinimizedCardTile(namedBrowser);
  assert.equal(namedTile.title, 'EG-Desk Architecture Roadmap');
  assert.equal(namedTile.faviconUrl, '');

  // File card extracts basename.
  const fileCard = {
    id: 'card-file-1',
    classList: { contains: name => name === 'egd-file-card' },
    _fileRecord: { root: { displayPath: '/projects/egdesk/README.md' } },
    style: { width: '560px', height: '420px' },
  };
  const fileTile = CardMinimize.resolveMinimizedCardTile(fileCard);
  assert.equal(fileTile.kind, 'file');
  assert.equal(fileTile.title, 'README.md');

  // Memo card extracts first line snippet and protects sensitive memos.
  const memoCard = {
    id: 'card-memo-1',
    classList: { contains: name => name === 'egd-memo-card' },
    _memoRecord: { text: 'Wave 3 spatial physics checklist\nSecond line details' },
    style: { width: '320px', height: '240px' },
  };
  const memoTile = CardMinimize.resolveMinimizedCardTile(memoCard);
  assert.equal(memoTile.kind, 'memo');
  assert.equal(memoTile.title, 'Wave 3 spatial physics checklist');

  const sensitiveMemo = {
    id: 'card-memo-secret',
    classList: { contains: name => name === 'egd-memo-card' },
    dataset: { sensitive: 'true' },
    _memoRecord: { text: 'Top secret credentials' },
  };
  const sensitiveTile = CardMinimize.resolveMinimizedCardTile(sensitiveMemo);
  assert.equal(sensitiveTile.sensitive, true);
  assert.equal(sensitiveTile.title, '보호된 메모');
});

test('CardMinimize: syncMinimizedCardTileDom preserves geometry across collapse/drag/restore and wires expand/close', () => {
  const doc = createFakeDocument();
  const card = doc.createElement('div');
  card.id = 'card-browser-99';
  card.className = 'egd-canvas-card egd-browser-card';
  card.style.left = '200px';
  card.style.top = '150px';
  card.style.width = '760px';
  card.style.height = '580px';
  card._browserState = {
    title: 'Linear Workspace',
    url: 'https://linear.app/team',
    faviconUrl: 'https://linear.app/favicon.ico',
  };

  let expandCalls = 0;
  let closeCalls = 0;
  const tileMeta = CardMinimize.syncMinimizedCardTileDom(card, doc, {
    collapsed: true,
    onExpand: () => { expandCalls += 1; },
    onClose: () => { closeCalls += 1; },
  });

  assert.equal(tileMeta.title, 'Linear Workspace');
  const tileEl = card.querySelector('.egd-minimized-tile');
  assert.ok(tileEl);
  assert.equal(tileEl.hidden, false);
  assert.equal(tileEl.getAttribute('data-kind'), 'browser');
  assert.equal(tileEl.querySelector('.egd-minimized-tile-title').textContent, 'Linear Workspace');
  assert.equal(tileEl.querySelector('.egd-minimized-tile-favicon').getAttribute('src'), 'https://linear.app/favicon.ico');

  // Simulate CSS collapsing the box to 96x96 and user dragging the minimized tile to a new spot.
  card.style.width = '96px';
  card.style.height = '96px';
  card.style.left = '540px';
  card.style.top = '320px';

  // Repeated sync while already collapsed must NOT overwrite the saved 760x580 snapshot!
  const secondMeta = CardMinimize.syncMinimizedCardTileDom(card, doc, {
    collapsed: true,
    onExpand: () => { expandCalls += 1; },
    onClose: () => { closeCalls += 1; },
  });
  assert.equal(secondMeta.restoreGeometry.width, '760px');
  assert.equal(secondMeta.restoreGeometry.height, '580px');

  // Double-click and button actions trigger callbacks.
  tileEl.dispatch('dblclick', { stopPropagation() {} });
  tileEl.querySelector('.egd-minimized-tile-expand').dispatch('click', { stopPropagation() {} });
  tileEl.querySelector('.egd-minimized-tile-close').dispatch('click', { stopPropagation() {} });
  assert.equal(expandCalls, 2);
  assert.equal(closeCalls, 1);

  // Expanding restores 760x580 at the new dragged position (540px, 320px).
  CardMinimize.syncMinimizedCardTileDom(card, doc, { collapsed: false });
  assert.equal(tileEl.hidden, true);
  assert.equal(card.style.width, '760px');
  assert.equal(card.style.height, '580px');
  assert.equal(card.style.left, '540px');
  assert.equal(card.style.top, '320px');
});

// ============================================================================
// 4. EGDeskZoomTileRailCraft.sys.mjs zoom-out usable card controls tests
// ============================================================================

test('ZoomCraft: computeZoomOutControlScale compensates below 0.65 and clamps to [1, 2.2]', () => {
  assert.equal(ZoomCraft.ZOOM_OUT_CONTROL_THRESHOLD, 0.65);
  assert.equal(ZoomCraft.computeZoomOutControlScale(1.0), 1);
  assert.equal(ZoomCraft.computeZoomOutControlScale(0.65), 1);
  assert.equal(ZoomCraft.computeZoomOutControlScale(0.64), 1.5625);
  assert.equal(ZoomCraft.computeZoomOutControlScale(0.5), 2);
  assert.equal(ZoomCraft.computeZoomOutControlScale(0.45), 2.2);
  assert.equal(ZoomCraft.computeZoomOutControlScale(0.2), 2.2);
  assert.equal(ZoomCraft.computeZoomOutControlScale(0), 1);
  assert.equal(ZoomCraft.computeZoomOutControlScale(-0.5), 1);
  assert.equal(ZoomCraft.computeZoomOutControlScale(Number.NaN), 1);
});

test('ZoomCraft: resolveZoomOutCardControls exposes 집중 보기, 사이드 고정, 닫기 descriptors', () => {
  const normal = ZoomCraft.resolveZoomOutCardControls({ zoom: 0.85 });
  assert.equal(normal.active, false);
  assert.equal(normal.scale, 1);

  const zoomedOut = ZoomCraft.resolveZoomOutCardControls({ zoom: 0.5 });
  assert.equal(zoomedOut.active, true);
  assert.equal(zoomedOut.scale, 2);
  assert.equal(zoomedOut.cssScaleValue, '2');
  assert.deepEqual(
    zoomedOut.actions.map(a => a.label),
    ['집중 보기', '사이드 고정', '닫기'],
  );
  assert.deepEqual(
    zoomedOut.actions.map(a => a.id),
    ['focus', 'side-dock', 'close'],
  );

  // Capability filtering removes ineligible controls cleanly.
  const restricted = ZoomCraft.resolveZoomOutCardControls({
    zoom: 0.4,
    canFocus: true,
    canSideDock: false,
    canClose: true,
  });
  assert.equal(restricted.scale, 2.2);
  assert.deepEqual(
    restricted.actions.map(a => a.label),
    ['집중 보기', '닫기'],
  );
});
