// 임시 이름(승인 대기): Wave 10 Live Headless Gecko P0/P1/P2 Responsive & Cold-Restart Fixes (W10-01..W10-09)
// Pure-Node regression suite (0 browser launches; supports EGDESK_W10_APP_DIR for positive vs negative control against base 962b1b73).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_DIR = process.env.EGDESK_W10_APP_DIR
  ? path.resolve(process.env.EGDESK_W10_APP_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const surfaceJs = readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

const { readCssRules } = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskDesignTokens.sys.mjs')).href);
const FocusStage = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskFocusStage.sys.mjs')).href);
const VisualBriefHost = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskVisualBriefHost.sys.mjs')).href);
const SurfaceFileCard = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceFileCard.mjs')).href);
const FileCardState = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskFileCardState.sys.mjs')).href);
const Connectors = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCanvasConnectors.sys.mjs')).href);
const CardChromeLayer = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs')).href);
const SurfaceState = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskSurfaceState.sys.mjs')).href);

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return src.slice(start, end);
}

function getWave10CssBlock() {
  const begin = '/* -- Wave 10 Responsive & Cold-Restart Fixes BEGIN -- */';
  const end = '/* -- Wave 10 Responsive & Cold-Restart Fixes END -- */';
  return sliceBetween(surfaceCss, begin, end);
}

function parseWave10CssRules() {
  return readCssRules(getWave10CssBlock()).map((r) => ({
    selectors: r.selectors || [],
    selectorText: (r.selectors || []).join(', '),
    decls: new Map(r.declarations || []),
  }));
}

function makeFakeNode(tag = 'div', attrs = {}) {
  const attrMap = new Map(Object.entries(attrs));
  const styleProps = new Map();
  const classSet = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean));
  const listeners = new Map();
  const children = [];
  const style = new Proxy({
    setProperty: (k, v) => styleProps.set(String(k), String(v)),
    getPropertyValue: (k) => styleProps.get(String(k)) || '',
    removeProperty: (k) => styleProps.delete(String(k)),
  }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return styleProps.get(String(prop)) ?? '';
    },
    set(target, prop, value) {
      if (prop in target) { target[prop] = value; return true; }
      styleProps.set(String(prop), String(value));
      return true;
    },
  });
  const node = {
    tagName: String(tag).toUpperCase(),
    id: attrs.id || '',
    hidden: Boolean(attrs.hidden),
    isConnected: true,
    parentNode: null,
    parentElement: null,
    children,
    dataset: {},
    style,
    textContent: '',
    title: '',
    clientWidth: 0,
    clientHeight: 0,
    offsetWidth: 0,
    offsetHeight: 0,
    offsetLeft: 0,
    offsetTop: 0,
    classList: {
      add: (...cls) => cls.forEach((c) => classSet.add(c)),
      remove: (...cls) => cls.forEach((c) => classSet.delete(c)),
      contains: (c) => classSet.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classSet.has(c)) { classSet.delete(c); return false; }
          classSet.add(c); return true;
        }
        if (force) classSet.add(c); else classSet.delete(c);
        return Boolean(force);
      },
    },
    get className() { return [...classSet].join(' '); },
    set className(val) { classSet.clear(); String(val || '').split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c)); },
    setAttribute(k, v) {
      const sv = String(v);
      attrMap.set(String(k), sv);
      if (k === 'id') this.id = sv;
      if (k === 'class') this.className = sv;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = sv;
      }
    },
    getAttribute(k) { return attrMap.has(String(k)) ? attrMap.get(String(k)) : null; },
    removeAttribute(k) {
      attrMap.delete(String(k));
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        delete this.dataset[camel];
      }
    },
    hasAttribute(k) { return attrMap.has(String(k)); },
    appendChild(child) {
      if (child) {
        if (child.parentNode && child.parentNode !== this) child.parentNode.removeChild?.(child);
        child.parentNode = this;
        child.parentElement = this;
        children.push(child);
      }
      return child;
    },
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode && child.parentNode !== this) child.parentNode.removeChild?.(child);
      child.parentNode = this;
      child.parentElement = this;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      if (child) { child.parentNode = null; child.parentElement = null; }
      return child;
    },
    append(...items) { for (const c of items) if (c && typeof c === 'object') this.appendChild(c); },
    replaceChildren(...items) { children.length = 0; this.append(...items); },
    remove() {
      this.isConnected = false;
      if (this.parentNode?.children) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    contains(other) {
      if (!other) return false;
      if (other === this) return true;
      return children.some((c) => c === other || c.contains?.(other));
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const parts = String(sel || '').split(',').map((p) => p.trim()).filter(Boolean);
      const matchesOne = (c, rawPart) => {
        const p = rawPart.startsWith(':scope > ') ? rawPart.slice(9).trim() : rawPart;
        if (p.startsWith('.')) return c.classList?.contains(p.slice(1));
        if (p.startsWith('#')) return c.id === p.slice(1);
        const am = p.match(/^\[([^=\]]+)="([^"]*)"\]$/);
        if (am) return c.getAttribute?.(am[1]) === am[2];
        return c.tagName === p.toUpperCase();
      };
      const walk = (n) => {
        for (const c of n.children || []) {
          if (parts.some((p) => matchesOne(c, p))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel.startsWith('#') && cur.id === sel.slice(1)) return cur;
        if (sel.startsWith('.') && cur.classList?.contains(sel.slice(1))) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
  };
  return node;
}

// ---------------------------------------------------------------------------
// 1. W10-01 [P0]: 640x720 Focus Capsule Containment & Compact Wrapping
// ---------------------------------------------------------------------------
test('W10-01 [P0]: Focus Capsule clamps strictly within narrow Focus stage width and enables wrap/compact containment', () => {
  const layout640 = FocusStage.computeFocusCapsuleLayout(640, { left: 0, right: 300 });
  assert.equal(layout640.compact, true, '340px stage triggers compact capsule flag');
  assert.ok(layout640.safeRightPx <= 340, 'capsule safeRight stays inside Focus stage (<= 340)');
  assert.ok(layout640.maxWidthPx <= 340 - 16, 'capsule maxWidth fits inside stage width');

  const layoutTight = FocusStage.computeFocusCapsuleLayout(500, { left: 0, right: 300 });
  assert.equal(layoutTight.compact, true);
  assert.ok(layoutTight.maxWidthPx <= 200 - 16, 'ultra-tight 200px stage never inflates capsule maxWidth past available stage');
  assert.ok(layoutTight.safeRightPx <= 200);

  const layoutWide = FocusStage.computeFocusCapsuleLayout(1440, { left: 0, right: 420 });
  assert.equal(layoutWide.compact, false, '1020px wide stage stays single-row non-compact');

  // Verify look-off CSS wraps & constrains switcher button
  const lookOffCss = FocusStage.buildFocusLookOffCss();
  assert.match(lookOffCss, /#egd-focus-capsule \{[^}]*flex-wrap:\s*wrap/i);
  assert.match(lookOffCss, /#egd-focus-capsule \{[^}]*overflow:\s*hidden/i);

  // Verify Wave 10 CSS rules wrap #egd-focus-capsule, clip overflow, shrink #egd-focus-switcher-btn, and compact buttons
  const rules = parseWave10CssRules();
  const capRule = rules.find((r) => r.selectors.includes(':root.egd-design-virtual #egd-focus-capsule'));
  assert.ok(capRule, 'Wave 10 #egd-focus-capsule containment rule exists');
  assert.equal(capRule.decls.get('flex-wrap'), 'wrap');
  assert.equal(capRule.decls.get('box-sizing'), 'border-box');
  assert.equal(capRule.decls.get('overflow'), 'hidden');

  const switcherRule = rules.find((r) => r.selectorText.includes('#egd-focus-capsule > #egd-focus-switcher-btn'));
  assert.ok(switcherRule, 'Wave 10 shrinkable #egd-focus-switcher-btn rule exists');
  assert.equal(switcherRule.decls.get('min-width'), '0');
  assert.equal(switcherRule.decls.get('text-overflow'), 'ellipsis');

  // Verify syncSideDockTriggers projects --egd-focus-stage-w and data-egd-capsule-compact on narrow stages
  const triggerSrc = sliceBetween(surfaceJs, '    const focusCapsule = document.getElementById(\'egd-focus-capsule\');', '    const focusToggle = document.getElementById(\'egd-focus-side-dock-toggle\');');
  const capsule = makeFakeNode('div', { id: 'egd-focus-capsule' });
  const runSync = new Function('document', 'window', 'inFocus', 'leftInset', 'rightInset', triggerSrc);
  runSync({ getElementById: (id) => (id === 'egd-focus-capsule' ? capsule : null) }, { innerWidth: 640 }, true, 0, 300);
  assert.equal(capsule.getAttribute('data-egd-capsule-compact'), '1');
  assert.equal(capsule.style.getPropertyValue('--egd-focus-stage-w'), '340px');
  runSync({ getElementById: (id) => (id === 'egd-focus-capsule' ? capsule : null) }, { innerWidth: 1440 }, true, 0, 420);
  assert.equal(capsule.getAttribute('data-egd-capsule-compact'), null);
});

// ---------------------------------------------------------------------------
// 2. W10-02 [P1]: 640x720 2-Split Secondary Pane Never Exceeds safeRect.width
// ---------------------------------------------------------------------------
test('W10-02 [P1]: computeCrispFocusSplitFrames respects narrow safeRect.width (340px) with 0px Side-Dock overlap', () => {
  const safe340 = { left: 0, top: 32, width: 340, height: 630 };
  const frames = FocusStage.computeCrispFocusSplitFrames({ x: 80, y: 90 }, safe340, 0.5, 8);
  const primaryRight = frames.primary.x + frames.camera.pan.x + frames.primary.width;
  const secondaryLeft = frames.secondary.x + frames.camera.pan.x;
  const secondaryRight = secondaryLeft + frames.secondary.width;
  assert.equal(frames.primary.width + frames.divider.width + frames.secondary.width, 340, 'total split width equals safeRect.width (340px)');
  assert.equal(frames.divider.left, primaryRight, 'divider sits flush after primary');
  assert.equal(secondaryLeft, frames.divider.left + frames.divider.width, 'secondary sits flush after divider');
  assert.equal(secondaryRight, 340, 'secondary right edge never extends behind Side-Dock at x=340');
  assert.ok(frames.primary.width >= 160 && frames.secondary.width >= 160);

  // Even narrower 300px stage stays strictly bounded
  const frames300 = FocusStage.computeCrispFocusSplitFrames({ x: 0, y: 0 }, { left: 0, top: 0, width: 300, height: 600 }, 0.5, 8);
  assert.equal(frames300.primary.width + frames300.divider.width + frames300.secondary.width, 300);
});

// ---------------------------------------------------------------------------
// 3. W10-03 [P1]: Minimap Never Collapses to 1x1 Dot When Hidden During Resize Thrash
// ---------------------------------------------------------------------------
test('W10-03 [P1]: minimapWorldModel/renderDeskMinimapWorld skip unmeasured 0x0 layout and re-render at full scale on show', () => {
  const minimapFns = sliceBetween(
    surfaceJs,
    '  function minimapWorldModel(map) {',
    '\n  function worldRectToMinimapStyle(',
  ) + '\n' + sliceBetween(
    surfaceJs,
    '  function renderDeskMinimapWorld(panel) {',
    '\n    const prevBoardNodes = map._egdeskMinimapBoardNodes;',
  ) + '\n    return model;\n  }';

  const panel = makeFakeNode('div', { id: 'egd-desk-minimap' });
  const map = makeFakeNode('div', { class: 'egd-minimap-map' });
  panel.appendChild(map);
  map.clientWidth = 257;
  map.clientHeight = 179;

  const modelBase = {
    bounds: { left: 0, top: 0, width: 1600, height: 1000 },
    viewport: { left: 0, top: 0, width: 1440, height: 900 },
    entities: [{ entity: { id: 'c1', style: { zIndex: '10' }, dataset: {} }, rect: { left: 80, top: 90, width: 360, height: 360 } }],
    regions: [],
    spreadRatio: 1,
    sparsity: 0.2,
  };
  const state = {
    zoom: 0.85,
    zoomTarget: 0.85,
    activeEntityId: 'c1',
    cardFullscreen: null,
    boards: { activeProjectionId: null },
    _minimapGlideCache: null,
  };

  const api = new Function(
    'state', 'window', 'SurfaceState', 'minimapDeskBounds', 'applyMinimapDynamicSizing',
    'minimapEntityTitle', 'worldRectToMinimapStyle',
    `${minimapFns}\nreturn { minimapWorldModel, renderDeskMinimapWorld };`,
  )(
    state,
    { innerWidth: 1440, innerHeight: 900 },
    SurfaceState,
    () => modelBase,
    () => ({ panelWidth: 280, mapHeight: 179, zoom: 0.85 }),
    () => 'Card',
    (r, m) => ({ left: '0px', top: '0px', width: '20px', height: '20px' }),
  );

  // 1) Initial visible render at 257x179
  const initial = api.renderDeskMinimapWorld(panel);
  assert.equal(initial.mapWidth, 257);
  assert.equal(initial.mapHeight, 179);
  assert.equal(map._egdeskMinimapModel.mapWidth, 257);

  // 2) Hidden during resize thrash (display:none => clientWidth=0, clientHeight=0)
  map.clientWidth = 0;
  map.clientHeight = 0;
  const hiddenModel = api.renderDeskMinimapWorld(panel);
  assert.equal(hiddenModel.unmeasured, true, 'hidden 0x0 map flagged unmeasured');
  assert.equal(map._egdeskMinimapModel.mapWidth, 257, 'previous valid 257px model is NOT clobbered to 1px');
  assert.equal(map._egdeskMinimapClientSize, undefined, 'degenerate 1x1 size is NOT cached');
  assert.equal(map._egdeskMinimapSignature, undefined, 'signature invalidated so re-show forces full repaint');

  // 3) Re-shown at 257x179 => repaints at full 257x179 scale!
  map.clientWidth = 257;
  map.clientHeight = 179;
  const recovered = api.renderDeskMinimapWorld(panel);
  assert.equal(recovered.mapWidth, 257);
  assert.equal(recovered.mapHeight, 179);
  assert.equal(map._egdeskMinimapModel.mapWidth, 257);
  assert.ok(map._egdeskMinimapModel.scale > 0.1, `recovered scale (${map._egdeskMinimapModel.scale}) is full scale`);

  // Verify ResizeObserver + cleanup hook installed in toggleDeskMinimap / closeDeskMinimap
  assert.match(surfaceJs, /_disposeMinimapResizeObserver/, 'toggleDeskMinimap wires ResizeObserver with cleanup');
});

// ---------------------------------------------------------------------------
// 4. W10-04 [P1]: Cold-Restart Spatial Brief Hydration Preserves Saved Camera
// ---------------------------------------------------------------------------
test('W10-04 [P1]: Spatial Brief startup hydration suppresses camera glide while interactive present still glides', async () => {
  // (a) Verify expandSpatialBriefOnCanvas suppresses glideCameraWithPreziArc when ctx.skipCamera / isHydrate / restoreInProgress is set
  const expandSrc = sliceBetween(surfaceJs, '  function expandSpatialBriefOnCanvas(', '\n  function collapseSpatialBriefOnCanvas(');
  const glideCalls = [];
  const makeExpand = (restoreInProgress = false) => new Function(
    'state', 'syncingSpatialChecklist', 'ensureSpatialBriefController', 'collectOpenCardsForSpatialBrief',
    'computeSpatialBriefOrigin', 'spatialBriefBoardByBriefId', 'syncEmptyCanvasHint', 'glideCameraWithPreziArc',
    `${expandSrc}\nreturn expandSpatialBriefOnCanvas;`,
  )(
    { zoom: 0.72, agenda: { activeAgendaId: 'b1', restoreInProgress }, surface: { restoring: false } },
    false,
    () => ({ expand: () => ({ plan: { frame: { x: 1400, y: 80, width: 600, height: 420 } } }), update: () => ({}) }),
    () => [],
    () => ({ originX: 1400, originY: 80 }),
    new Map(),
    () => {},
    (frame, opts) => glideCalls.push({ frame, opts }),
  );

  const brief = { id: 'brief-w10', displayMode: 'spatial-canvas', title: 'Test', blocks: [] };
  makeExpand(false)(brief, { skipCamera: true, isHydrate: true });
  assert.equal(glideCalls.length, 0, 'startup hydration (skipCamera/isHydrate) must NOT glide camera');

  makeExpand(true)(brief, {});
  assert.equal(glideCalls.length, 0, 'restoreInProgress must NOT glide camera');

  makeExpand(false)(brief, {});
  assert.equal(glideCalls.length, 1, 'interactive user/live Spatial Brief present STILL glides camera');

  // (b) Verify EGDeskVisualBriefHost.syncFromBridge({ skipCamera: true }) threads skipCamera into onSpatialExpand
  const expandedCtxs = [];
  const doc = {
    documentElement: makeFakeNode('html'),
    createElement: (tag) => makeFakeNode(tag),
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  };
  const host = VisualBriefHost.createVisualBriefHost({
    window: { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout },
    document: doc,
    el: (tag, attrs = {}, ...kids) => {
      const n = makeFakeNode(tag, attrs);
      for (const k of kids) if (k && typeof k === 'object') n.appendChild(k);
      return n;
    },
    initialEnabled: true,
    fetchJson: async () => ({
      ok: true,
      seq: 1,
      brief: {
        id: 'brief-cold-1',
        schemaVersion: 2,
        title: 'Cold Brief',
        displayMode: 'spatial-canvas',
        blocks: [{ id: 'b1', type: 'hero', headline: 'Hello' }],
      },
      history: [],
    }),
    onSpatialExpand: (_b, ctx) => expandedCtxs.push(ctx),
    spawnCanvasBriefCard: (_brief, viewEl, { cardId }) => {
      const card = makeFakeNode('div', { id: cardId || 'brief-card', class: 'egd-canvas-card egd-visual-brief-card' });
      if (viewEl) card.appendChild(viewEl);
      return card;
    },
  });
  await host.syncFromBridge({ skipCamera: true, isHydrate: true });
  assert.equal(expandedCtxs.length, 1);
  assert.equal(expandedCtxs[0].skipCamera, true, 'syncFromBridge forwards skipCamera=true to onSpatialExpand');
  host.dispose();

  // (c) Verify startup SSE connect in eg-desk-surface.uc.js passes skipCamera: true
  assert.match(surfaceJs, /syncVisualBriefFromBridge\(\{\s*skipCamera:\s*true/);
});

// ---------------------------------------------------------------------------
// 5. W10-05 [P1]: Cold-Restart File Card & Board-Project Recovery Never Dirties Clean Board or Spawns Duplicate Over Spatial Brief
// ---------------------------------------------------------------------------
test('W10-05 [P1]: Restored dirty File Card & async board-project hydration keep boardDirty=false and deduplicate/compact recovery card', async () => {
  const dirtyCalls = [];
  const docRoot = makeFakeNode('body');
  const cards = [];
  const existingCard = makeFakeNode('div', { id: 'egd-file-card-3', class: 'egd-canvas-card egd-file-card' });
  existingCard.style.left = '860px';
  existingCard.style.top = '90px';
  existingCard.style.width = '360px';
  existingCard.style.height = '270px';
  docRoot.appendChild(existingCard);

  const briefFrame = makeFakeNode('div', { id: 'spatial-frame-1' });
  briefFrame.setAttribute('data-testid', 'spatial-brief-frame');
  briefFrame.style.left = '1320px';
  briefFrame.style.top = '90px';
  briefFrame.style.width = '560px';
  briefFrame.style.height = '380px';
  docRoot.appendChild(briefFrame);

  const fakeDoc = {
    body: docRoot,
    querySelector: (sel) => docRoot.querySelector(sel),
    querySelectorAll: (sel) => {
      if (sel.includes('.egd-file-card')) return cards;
      if (sel.includes('spatial-brief-frame')) return [briefFrame, ...cards];
      return cards;
    },
  };
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const savedCU = Object.getOwnPropertyDescriptor(globalThis, 'ChromeUtils');
  const savedWin = Object.getOwnPropertyDescriptor(globalThis, 'window');

  let viewCounter = 0;
  const fakeFileModule = {
    createEGDeskFileServiceCallbacks: () => ({
      openProject: async () => ({
        source: 'board',
        project: { status: 'connected', projectId: 'proj-1', rootId: 'root-new', directoryId: 'dir-new', title: 'wave10-workspace', name: 'wave10-workspace', displayPath: '/tmp/w10', scripts: [] },
      }),
      readDraft: async () => ({ draftId: 'draft-1', rootId: 'root-old', fileId: 'file-1', content: 'dirty text' }),
    }),
    createEGDeskNativeFilePickers: () => ({}),
    createEGDeskFileView: ({ onState }) => {
      const id = ++viewCounter;
      let snap = { rootId: null, projectId: null, fileId: null, draftId: null, dirty: false, sourceConnection: 'disconnected' };
      const elNode = makeFakeNode('div', { class: 'egdesk-file-view' });
      return {
        element: elNode,
        snapshot: () => ({ ...snap }),
        // Being typed in right after the start: the case that still keeps the old card apart and opens the project beside it.
        hasInput: () => true,
        openRoot: async () => { throw Object.assign(new Error('expired'), { code: 'ROOT_EXPIRED' }); },
        restoreDraft: async () => {
          snap = { ...snap, fileId: 'file-1', draftId: 'draft-1', dirty: true, sourceConnection: 'reconnect-required' };
          onState?.(snap);
        },
        openProject: async (proj) => {
          snap = { ...snap, rootId: proj.rootId, projectId: proj.projectId, rootName: proj.title, sourceConnection: 'connected' };
          onState?.(snap);
          return true;
        },
        destroySync() {},
        close: async () => true,
        _id: id,
      };
    },
  };

  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: fakeDoc });
  Object.defineProperty(globalThis, 'ChromeUtils', { configurable: true, writable: true, value: { importESModule: () => fakeFileModule } });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { setTimeout, clearTimeout } });

  try {
    let seq = 0;
    const spawnedShellOpts = [];
    const zone = SurfaceFileCard.createFileCardZone({
      FileCardState,
      allocCardSeq: () => ++seq,
      boardNotice() {},
      chatBindingNonce: () => String(seq),
      chatInputSourceForView() {},
      cloneJson: structuredClone,
      el: (tag, attrs = {}, ...kids) => {
        const n = makeFakeNode(tag, attrs);
        for (const k of kids) if (k && typeof k === 'object') n.appendChild(k);
        return n;
      },
      focusCanvasCard() {},
      getCodexThreadById() {},
      getProjectTarget: () => ({ boardId: 'board-w10', title: 'Board' }),
      markAgendaDirty: (reason, c) => dirtyCalls.push({ reason, id: c?.id }),
      openChatInputPanel() {},
      resolveCanvasCardPlacement: () => ({ x: 1632, y: 46, width: 720, height: 640 }),
      revealPlacedCanvasCard() {},
      spawnDeskWindowShell: (opts) => {
        spawnedShellOpts.push(opts);
        const root = makeFakeNode('div', { id: opts.id, class: `egd-canvas-card ${opts.className || ''}` });
        if (opts.style) Object.assign(root.style, opts.style);
        const identity = makeFakeNode('div');
        const actions = makeFakeNode('div');
        const content = makeFakeNode('div');
        root.append(identity, actions, content);
        cards.push(root);
        if (!opts.quietDirty) dirtyCalls.push({ reason: opts.createDirtyReason || 'create-file-window', id: root.id });
        return { root, slots: { identity, actions, content }, onResize() {}, registerCleanup() {} };
      },
      spawnTerminalCard() {},
      state: { codex: {} },
    });

    const record = {
      version: 1,
      root: { rootId: 'root-old', directoryId: 'dir-old', name: 'wave10-workspace' },
      fileId: 'file-1',
      draftId: 'draft-1',
      project: { boardId: 'board-w10', projectId: 'proj-1' },
    };

    // Simulate cold-restart restore of dirty File Card with saved compact geometry
    const first = zone.spawnFileCard({ restore: true, record });
    first.style.left = '860px';
    first.style.top = '90px';
    first.style.width = '360px';
    first.style.height = '270px';
    await first._fileReady;

    assert.equal(dirtyCalls.length, 0, `restoring dirty file card + recovery project must emit 0 markAgendaDirty calls, got ${JSON.stringify(dirtyCalls)}`);
    assert.equal(cards.length, 2, 'security invariant preserved: old dirty draft isolated + verified project opened separately');
    const recovery = cards[1];
    assert.equal(recovery.style.width, '360px', 'recovery card matches compact original width (NOT giant 720px)');
    assert.equal(recovery.style.height, '270px', 'recovery card matches compact original height (NOT giant 640px)');
    assert.ok(parseFloat(recovery.style.left) + parseFloat(recovery.style.width) <= 1320 || parseFloat(recovery.style.top) >= 470, 'recovery card does not cover Spatial Brief');
    assert.equal(spawnedShellOpts[1].quietDirty, true);
    assert.equal(spawnedShellOpts[1].activate, false);

    // Restoring a second dirty card for the SAME verified project deduplicates and spawns 0 extra recovery cards!
    const countBefore = cards.length;
    const second = zone.spawnFileCard({ restore: true, record: { ...record, draftId: 'draft-2' } });
    await second._fileReady;
    assert.equal(cards.length, countBefore + 1, 'already-open verified project card is reused instead of spawning another duplicate');
    assert.equal(dirtyCalls.length, 0, 'second restore also emits 0 markAgendaDirty calls');
  } finally {
    if (savedDoc) Object.defineProperty(globalThis, 'document', savedDoc); else delete globalThis.document;
    if (savedCU) Object.defineProperty(globalThis, 'ChromeUtils', savedCU); else delete globalThis.ChromeUtils;
    if (savedWin) Object.defineProperty(globalThis, 'window', savedWin); else delete globalThis.window;
  }

  // Also verify async refreshBoardProject initiated during restore does NOT dirty clean board after restoreInProgress clears
  const bpSrc = sliceBetween(
    surfaceJs,
    '  function adoptBoardProjectReference(',
    '\n  function buildBoardRegionProjectChip(',
  );
  const bpDirty = [];
  const state = {
    agenda: { restoreInProgress: true },
    surface: { restoring: false },
    boards: { projections: { p1: { id: 'p1', boardId: 'board-w10', project: null } } },
  };
  let resolveOpen;
  const openPromise = new Promise((r) => { resolveOpen = r; });
  const refreshBoardProject = new Function(
    'state', 'SurfaceState', 'boardProjectReads', 'boardProjectPresentations',
    'boardProjectService', 'boardProjectionsFor', 'boardProjectPresentation',
    'followBoardProjectInFileCards', 'syncBoardRegionProject', 'markAgendaDirty', 'document',
    `${bpSrc}\nreturn refreshBoardProject;`,
  )(
    state,
    { boardProjectReference: (v) => v },
    new Map(),
    new Map(),
    () => ({ service: { openProject: () => openPromise } }),
    () => [state.boards.projections.p1],
    () => ({ status: 'connected', projectId: 'proj-1', name: 'wave10-workspace' }),
    async () => {},
    () => {},
    (reason) => bpDirty.push(reason),
    { getElementById: () => null },
  );
  const inflight = refreshBoardProject('board-w10');
  // Restore finishes synchronously BEFORE async openProject resolves!
  state.agenda.restoreInProgress = false;
  resolveOpen({ source: 'board', project: { status: 'connected', projectId: 'proj-1', name: 'wave10-workspace' } });
  await inflight;
  assert.deepEqual(bpDirty, [], 'async refreshBoardProject started during restore must NOT mark clean board dirty');
  assert.equal(state.boards.projections.p1.project?.projectId, 'proj-1', 'projection still quietly adopts project reference');
});

// ---------------------------------------------------------------------------
// 6. W10-06 [P1]: retargetRestoredEntityId Updates state.activeEntityId
// ---------------------------------------------------------------------------
test('W10-06 [P1]: retargetRestoredEntityId updates state.activeEntityId & focus IDs when renaming temp ID to saved ID', () => {
  const fnSrc = sliceBetween(surfaceJs, '  function retargetRestoredEntityId(', '\n  async function clearCanvasEntitiesForRestore(');
  const entity = makeFakeNode('div', { id: 'egd-chat-card-8', class: 'egd-canvas-card egd-chat-card' });
  const state = {
    activeEntityId: 'egd-chat-card-8',
    codex: { chatCardEntityId: 'egd-chat-card-8' },
    cardFullscreen: { cardId: 'egd-chat-card-8', split: null },
  };
  const retarget = new Function(
    'document', 'state', 'cardSeq', 'unregisterSourceRefCard', 'allocateRestoredEntityId', 'syncDeskWindowBoardMetadata',
    `${fnSrc}\nreturn retargetRestoredEntityId;`,
  )(
    { getElementById: (id) => (id === entity.id ? entity : null) },
    state,
    8,
    () => {},
    () => 'egd-card-99',
    () => {},
  );
  retarget(entity, 'card-w10-chat');
  assert.equal(entity.id, 'card-w10-chat');
  assert.equal(state.activeEntityId, 'card-w10-chat', 'state.activeEntityId retargeted from temp ID to restored ID');
  assert.equal(state.codex.chatCardEntityId, 'card-w10-chat');
  assert.equal(state.cardFullscreen.cardId, 'card-w10-chat');
});

// ---------------------------------------------------------------------------
// 7. W10-07 [P2]: Anchored Memo Drag + repinMemoCard Commits Final Repinned Rect Before History Entry
// ---------------------------------------------------------------------------
test('W10-07 [P2]: move gesture history wrapper invokes memo _egdOnChromeDragEnd (repinMemoCard) BEFORE committing history so Cmd+Z succeeds', async () => {
  const CanvasLayout = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCanvasLayout.sys.mjs')).href);
  const historyInitSrc = sliceBetween(
    surfaceJs,
    '    const history = CanvasLayout.createLayoutHistory();',
    '\n    const worldBox = client => {',
  );
  const endGestureSrc = sliceBetween(
    surfaceJs,
    '    const endGesture = ev => {',
    '\n    window.addEventListener(\'pointerdown\',',
  );

  const memo = makeFakeNode('div', { id: 'egd-memo-card-4', class: 'egd-canvas-card egd-memo-card' });
  memo._memoRecord = { id: 'm1', anchor: { id: 'card-a' } };
  memo.style.left = '1404px';
  memo.style.top = '220px';

  let repinCount = 0;
  let dragActive = true;
  // Simulate repinMemoCard snapping memo geometry on drop (e.g. aligning to nearby anchor card)
  memo._egdOnChromeDragEnd = () => {
    if (!dragActive) return;
    dragActive = false;
    repinCount += 1;
    memo.style.left = '1392px';
    memo.style.top = '212px';
  };

  let cancelRepinCount = 0;
  const memo2 = makeFakeNode('div', { id: 'egd-memo-cancel', class: 'egd-canvas-card egd-memo-card' });
  memo2._memoRecord = { id: 'm2' };
  memo2.style.left = '500px';
  memo2.style.top = '200px';
  memo2._egdOnChromeDragEnd = () => { cancelRepinCount += 1; };

  const nodesById = new Map([[memo.id, memo], [memo2.id, memo2]]);
  const winListeners = [];
  const fakeWindow = {
    addEventListener(type, fn, capture = false) { winListeners.push({ type, fn, capture: !!capture }); },
    dispatch(ev) {
      for (const l of winListeners) if (l.type === ev.type) l.fn(ev);
    },
  };
  const fakeDoc = {
    documentElement: makeFakeNode('html'),
    getElementById: (id) => nodesById.get(id) || null,
  };
  const fakeState = { canvasGroups: [] };
  const fakeLayer = makeFakeNode('div', { id: 'egd-canvas-layer' });

  const env = new Function(
    'window', 'document', 'state', 'layer', 'CanvasLayout', 'el', 'persistentEntityGeometry',
    'gestureObserver', 'applyGestureSnap', 'markAgendaDirty', 'scheduleGroupFrames', 'fadeGuides', 'focusViewBar',
    `let gesture = null;\n${historyInitSrc}\n${endGestureSrc}\n`
    + `for (const type of ['pointerup', 'pointercancel', 'mouseup']) window.addEventListener(type, endGesture, true);\n`
    + `window.addEventListener('blur', endGesture);\n`
    + `return { history, rectOf, setGesture: (g) => { gesture = g; }, endGesture };`,
  )(
    fakeWindow,
    fakeDoc,
    fakeState,
    fakeLayer,
    CanvasLayout,
    (tag, attrs = {}) => makeFakeNode(tag, attrs),
    (n) => ({ x: parseFloat(n.style.left), y: parseFloat(n.style.top), width: 320, height: 180 }),
    { takeRecords: () => [], disconnect() {} },
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
  );

  // Start move gesture from (1264, 140), drag to (1404, 220), then release via pointerup
  const step1 = env.history.startGesture('move', [{ id: memo.id, rect: { x: 1264, y: 140, width: 320, height: 180 } }]);
  env.setGesture({ card: memo, mode: 'move', members: [], step: step1 });
  fakeWindow.dispatch({ type: 'pointerup' });

  assert.equal(repinCount, 1, 'repin ran once before history commit');
  // Subsequent bubble-phase _egdOnChromeDragEnd call is a safe idempotent no-op
  memo._egdOnChromeDragEnd();
  assert.equal(repinCount, 1);

  // Immediate Cmd+Z MUST succeed (status === 'undone', NOT 'stale') and restore pre-drag (1264, 140)
  const undoResult = env.history.undo((id) => env.rectOf(nodesById.get(id)));
  assert.equal(undoResult.status, 'undone', 'immediate Cmd+Z after anchored memo drag succeeds instead of stale-skip');
  assert.equal(undoResult.rects[0].x, 1264);
  assert.equal(undoResult.rects[0].y, 140);

  // pointercancel must NOT run repinMemoCard
  const step2 = env.history.startGesture('move', [{ id: memo2.id, rect: { x: 400, y: 180, width: 320, height: 180 } }]);
  env.setGesture({ card: memo2, mode: 'move', members: [], step: step2 });
  fakeWindow.dispatch({ type: 'pointercancel' });
  assert.equal(cancelRepinCount, 0, 'pointercancel never triggers repinMemoCard');
});

// ---------------------------------------------------------------------------
// 8. W10-08 [P2]: 640x720 #egd-canvas-design-bar Avoidance + Minimap Offset Awareness
// ---------------------------------------------------------------------------
test('W10-08 [P2]: syncDesignBarClearance yields to left-edge at 640x720 (0px² overlap) and accounts for minimap 86px offset', () => {
  const designBarSrc = sliceBetween(
    surfaceJs,
    '    const syncDesignBarClearance = () => {',
    '    let designBarClearanceRaf = 0;',
  );

  // Scenario A: 640x720 populated desk (Browser + Memo on right, Chat + File center, Preset Bag top-left)
  const bar = makeFakeNode('div', { id: 'egd-canvas-design-bar' });
  const cards640 = [
    { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 110, top: 72, width: 340, height: 420, right: 450, bottom: 492 }) },
    { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 470, top: 72, width: 364, height: 264, right: 834, bottom: 336 }) },
    { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 110, top: 432, width: 364, height: 264, right: 474, bottom: 696 }) },
    { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 514, top: 480, width: 264, height: 184, right: 778, bottom: 664 }) },
  ];
  const hudById640 = {
    'egd-dock': { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 179, top: 662, width: 282, height: 46, right: 461, bottom: 708 }) },
    'egd-preset-bag': { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 10, top: 79, width: 72, height: 178, right: 82, bottom: 257 }) },
    'egd-zoom-indicator': { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 88, top: 611, width: 234, height: 41, right: 322, bottom: 652 }) },
    'egd-desk-rail': { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 52, right: 640, bottom: 52 }) },
  };
  const run640 = new Function(
    'bar', 'window', 'document', 'getComputedStyle',
    `${designBarSrc}\nreturn syncDesignBarClearance;`,
  )(
    bar,
    { innerWidth: 640, innerHeight: 720 },
    { getElementById: (id) => hudById640[id] || null, querySelectorAll: (sel) => (sel.includes('.egd-canvas-card') ? cards640 : []) },
    () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
  );
  run640();
  assert.equal(bar.dataset.egdAvoid, 'left-edge', '640x720 yields to left-edge below preset-bag for 0px² overlap');
  assert.equal(bar.style.getPropertyValue('--egd-design-bar-avoid-top'), '269px', 'clears #egd-preset-bag bottom (257+12=269)');

  // Scenario B: Minimap visible on right top -> top-right/top-row blocked by minimap!
  const barMini = makeFakeNode('div', { id: 'egd-canvas-design-bar' });
  const cardsMini = [
    { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 950, top: 580, width: 460, height: 240, right: 1410, bottom: 820 }) },
  ];
  const hudMini = {
    'egd-desk-minimap': { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 1140, top: 60, width: 280, height: 240, right: 1420, bottom: 300 }) },
    'egd-dock': { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 520, top: 840, width: 400, height: 46, right: 920, bottom: 886 }) },
    'egd-preset-bag': { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 10, top: 79, width: 72, height: 178, right: 82, bottom: 257 }) },
  };
  const runMini = new Function(
    'bar', 'window', 'document', 'getComputedStyle',
    `${designBarSrc}\nreturn syncDesignBarClearance;`,
  )(
    barMini,
    { innerWidth: 1440, innerHeight: 900 },
    { getElementById: (id) => hudMini[id] || null, querySelectorAll: (sel) => (sel.includes('.egd-canvas-card') ? cardsMini : []) },
    () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
  );
  runMini();
  assert.notEqual(barMini.dataset.egdAvoid, 'top-row', 'minimap obstacle prevents top-row collision');
  assert.notEqual(barMini.dataset.egdAvoid, 'top-right', 'minimap obstacle prevents top-right collision');
});

// ---------------------------------------------------------------------------
// 9. W10-09a [P2]: Connector Label Pill Avoids .egd-entity-frame-header Obstacle
// ---------------------------------------------------------------------------
test('W10-09a [P2]: Connector label pill dodges .egd-entity-frame-header with 0px² overlap', () => {
  const fromRect = { x: 90, y: 90, width: 400, height: 420 };
  const toRect = { x: 530, y: 90, width: 420, height: 340 };
  const geom = Connectors.computeCanvasConnectorPath(fromRect, toRect);
  const rawPos = geom.midpoint;
  const pillPlacement = Connectors.resolveConnectorPillPlacement(geom, rawPos, {
    label: '결제 현황 연결',
    cardRects: [fromRect, toRect],
  });

  // Simulate Entity Frame header directly above Browser card overlapping the first top escape level
  const frameHeaderObstacle = { x: 500, y: 12, width: 320, height: 38 };
  const chromeBarObstacles = [
    { x: 90, y: 58, width: 400, height: 32 },
    { x: 530, y: 58, width: 420, height: 32 },
  ];
  const resolved = Connectors.resolveConnectorPillClearOfObstacles(pillPlacement, geom, {
    fromRect,
    toRect,
    cardRects: [fromRect, toRect, { x: 90, y: 550, width: 440, height: 310 }, { x: 470, y: 480, width: 340, height: 220 }],
    obstacleRects: [...chromeBarObstacles, frameHeaderObstacle],
    label: '결제 현황 연결',
    zoom: 0.9,
  });

  const box = Connectors.computeConnectorPillWorldBox(resolved, { label: '결제 현황 연결', zoom: 0.9 });
  const boxLeft = box.x - box.halfWidth;
  const boxRight = box.x + box.halfWidth;
  const boxTop = box.y - box.halfHeight;
  const boxBottom = box.y + box.halfHeight;
  const overlapWithHeader = Math.max(0, Math.min(boxRight, frameHeaderObstacle.x + frameHeaderObstacle.width) - Math.max(boxLeft, frameHeaderObstacle.x))
    * Math.max(0, Math.min(boxBottom, frameHeaderObstacle.y + frameHeaderObstacle.height) - Math.max(boxTop, frameHeaderObstacle.y));
  assert.equal(overlapWithHeader, 0, 'connector pill achieves 0px² overlap with Entity Frame header');
  assert.equal(resolved.outerSide, 'top', 'connector pill routes cleanly above corridor rather than looping behind Chat');

  // Verify live controller collects #egd-entity-frames-layer .egd-entity-frame-header into obstacle rects
  const connSrc = readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskCanvasConnectors.sys.mjs'), 'utf8');
  assert.match(connSrc, /egd-entity-frames-layer/);
  assert.match(connSrc, /\.egd-entity-frame-header/);
});

// ---------------------------------------------------------------------------
// 10. W10-09b [P2]: Side-Dock [초대] Button No-Squish & Narrow Split File/Browser Toolbar Wrap
// ---------------------------------------------------------------------------
test('W10-09b [P2]: Wave 10 CSS protects Side-Dock [초대] button aspect & wraps narrow File/Browser split toolbars', () => {
  const rules = parseWave10CssRules();
  const inviteRule = rules.find((r) => r.selectorText.includes('.egd-codex-thread-invite-trigger'));
  assert.ok(inviteRule, 'Side-Dock [초대] button rule present');
  assert.equal(inviteRule.decls.get('flex-shrink'), '0');
  assert.equal(inviteRule.decls.get('white-space'), 'nowrap');
  assert.equal(inviteRule.decls.get('min-width'), 'max-content');

  const fileConnRule = rules.find((r) => r.selectorText.includes('.egd-file-card-narrow .egdesk-file-toolbar .egdesk-file-connections'));
  assert.ok(fileConnRule, 'narrow File toolbar connections wrap rule present');
  assert.equal(fileConnRule.decls.get('flex-wrap'), 'wrap');

  const fileBtnRule = rules.find((r) => r.selectorText.includes('.egd-file-card-narrow .egdesk-file-toolbar button'));
  assert.ok(fileBtnRule, 'narrow File toolbar button overflow guard present');
  assert.equal(fileBtnRule.decls.get('max-width'), '100%');
  assert.equal(fileBtnRule.decls.get('text-overflow'), 'ellipsis');
});

// ---------------------------------------------------------------------------
// 11. W10-09c [P2]: Top-Clamped Layer-2 Chrome Bar Projects Card Inner Header Inset Clearance
// ---------------------------------------------------------------------------
test('W10-09c [P2]: Top-clamped Layer-2 chrome bar projects --egd-hud-chrome-inset on card and clears when below HUD', () => {
  const root = makeFakeNode('html');
  root.classList.add('egd-design-virtual');
  const viewport = makeFakeNode('div', { id: 'egd-canvas-viewport' });
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 720, right: 640, bottom: 720 });
  const layer = makeFakeNode('div', { id: 'egd-canvas-layer' });
  viewport.appendChild(layer);
  const rail = makeFakeNode('div', { id: 'egd-desk-rail' });
  rail.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 52, right: 640, bottom: 52 });

  const card = makeFakeNode('section', { id: 'card-top72', class: 'egd-canvas-card egd-browser-card' });
  card.style.left = '86px';
  card.style.top = '72px';
  card.style.width = '360px';
  card.style.height = '260px';
  card.style.zIndex = '10';
  const hdr = makeFakeNode('div', { class: 'egd-card-header' });
  card.appendChild(hdr);
  layer.appendChild(card);

  const byId = new Map([[viewport.id, viewport], [layer.id, layer], [card.id, card], [rail.id, rail]]);
  const doc = {
    documentElement: root,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => makeFakeNode(tag),
  };
  const win = {
    innerWidth: 640,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  const state = { zoom: 1, pan: { x: 0, y: 0 }, activeEntityId: card.id, cardFullscreen: null, surface: {} };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win, document: doc, viewport, layer, state, initialEnabled: true, initialHudTopClamp: true,
  });

  // Card at top=72 below rail bottom=52 -> bar clamps to 52..84 -> overlap=12px -> inset=12px
  ctrl.syncNow();
  assert.equal(ctrl.getItemForCard(card.id).getAttribute('data-egd-hud-top-clamped'), '1');
  assert.equal(card.getAttribute('data-egd-hud-chrome-inset'), '1', 'card marks hud chrome inset attr');
  assert.equal(card.style.getPropertyValue('--egd-hud-chrome-inset'), '12px', 'exact 12px clearance matches 84 - 72');

  // Move card down to y=96 -> bar 64..96 clears rail -> inset clears completely
  card.style.top = '96px';
  ctrl.syncNow();
  assert.equal(ctrl.getItemForCard(card.id).getAttribute('data-egd-hud-top-clamped'), null);
  assert.equal(card.getAttribute('data-egd-hud-chrome-inset'), null, 'inset attr cleared');
  assert.equal(card.style.getPropertyValue('--egd-hud-chrome-inset'), '', 'inset CSS var cleared');

  // Destroy cleans up inset even if currently clamped
  card.style.top = '66px';
  ctrl.syncNow();
  assert.equal(card.getAttribute('data-egd-hud-chrome-inset'), '1');
  ctrl.destroy();
  assert.equal(card.getAttribute('data-egd-hud-chrome-inset'), null, 'destroy clears inset attr');

  // Wave 10 CSS rule applies margin-top: var(--egd-hud-chrome-inset, 0px)
  const rules = parseWave10CssRules();
  const insetRule = rules.find((r) => r.selectorText.includes('data-egd-hud-chrome-inset="1"'));
  assert.ok(insetRule, 'Wave 10 hud-chrome-inset CSS rule present');
  assert.equal(insetRule.decls.get('margin-top'), 'var(--egd-hud-chrome-inset, 0px)');
});

// ---------------------------------------------------------------------------
// 12. Wave 10 CSS Design-Token Hygiene & Display-Yield Guard
// ---------------------------------------------------------------------------
test('Wave 10 CSS tail obeys design-token rules (zero raw colors, zero forced-color-adjust:none, zero display override on design-bar avoid)', () => {
  const w10Css = getWave10CssBlock();
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(w10Css), false, 'no raw hex color literals in Wave 10 CSS');
  assert.equal(/\brgba?\s*\(/.test(w10Css), false, 'no raw rgb/rgba color literals in Wave 10 CSS');
  assert.equal(/forced-color-adjust\s*:\s*none/.test(w10Css), false, 'no forced-color-adjust: none in Wave 10 CSS');
  const rules = parseWave10CssRules();
  assert.ok(rules.length >= 12, 'Wave 10 CSS block contains all expected override rules');
  for (const r of rules) {
    for (const sel of r.selectors) {
      assert.ok(sel.startsWith(':root.egd-design-virtual'), `selector must be scoped to :root.egd-design-virtual: ${sel}`);
    }
    if (r.selectorText.includes('#egd-canvas-design-bar[data-egd-avoid=')) {
      assert.equal(r.decls.has('display'), false, `${r.selectorText} must not override display`);
    }
  }
});
