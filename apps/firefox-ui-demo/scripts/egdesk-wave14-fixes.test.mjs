// Wave 14 Overlay Fixes (Cycle AR Fix) regression suite + mutation/negative controls.
// Covers W14-01..W14-10 strictly under default production flags (zero default-off flags flipped ON).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as Markdown from '../overlay/resources/EGDeskMarkdown.sys.mjs';
import * as ThreadRouting from '../overlay/resources/EGDeskThreadRouting.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEMO_DIR = path.resolve(HERE, '..');
const surfaceJs = fs.readFileSync(path.join(DEMO_DIR, 'overlay', 'JS', 'eg-desk-surface.uc.js'), 'utf8');
const surfaceCss = fs.readFileSync(path.join(DEMO_DIR, 'overlay', 'CSS', 'eg-desk-surface.uc.css'), 'utf8');
const ontologySrc = fs.readFileSync(path.join(DEMO_DIR, 'overlay', 'resources', 'surface', 'EGDeskSurfaceOntology.mjs'), 'utf8');

function sliceBetween(src, startMark, endMark) {
  const from = src.indexOf(startMark);
  assert.ok(from >= 0, `found start marker: ${startMark}`);
  const to = src.indexOf(endMark, from + startMark.length);
  assert.ok(to > from, `found end marker: ${endMark}`);
  return src.slice(from, to);
}

function makeMiniDOM() {
  const createTextNode = (text) => ({ nodeType: 3, textContent: String(text), parentNode: null });
  const createElement = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const node = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      dataset: {},
      style: {},
      children: [],
      childNodes: [],
      parentNode: null,
      isConnected: true,
      hidden: false,
      classList: {
        add: (...names) => { for (const n of names) if (n) classes.add(n); },
        remove: (...names) => { for (const n of names) classes.delete(n); },
        contains: (n) => classes.has(n),
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); for (const n of String(v || '').split(/\s+/)) if (n) classes.add(n); },
      setAttribute(k, v) {
        if (k === 'class') this.className = v;
        else if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.dataset[camel] = String(v);
        }
        attrs.set(k, String(v));
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) {
        attrs.delete(k);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          delete this.dataset[camel];
        }
      },
      appendChild(child) {
        if (!child) return child;
        child.parentNode = this;
        this.childNodes.push(child);
        if (child.nodeType === 1) this.children.push(child);
        return child;
      },
      replaceChildren(...items) {
        this.children = [];
        this.childNodes = [];
        for (const item of items) this.appendChild(typeof item === 'string' ? createTextNode(item) : item);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      fire(type, ev = {}) {
        for (const fn of (listeners.get(type) || []).slice()) fn(ev);
      },
      get textContent() {
        return this.childNodes.map(c => c.textContent).join('');
      },
      set textContent(v) {
        this.childNodes = [];
        this.children = [];
        if (v !== '' && v != null) this.appendChild(createTextNode(String(v)));
      },
      all(matchTag) {
        const out = [];
        const target = matchTag.toUpperCase();
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.tagName === target) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        const walk = (n) => {
          for (const c of n.children || []) {
            if (cls && c.classList.contains(cls)) return c;
            const nested = walk(c);
            if (nested) return nested;
          }
          return null;
        };
        return walk(this);
      },
      remove() { this.isConnected = false; },
      focus() {},
    };
    node.ownerDocument = { createElement, createTextNode };
    return node;
  };
  const el = (tag, attrs = {}, ...children) => {
    const node = createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) if (dv != null) node.dataset[dk] = String(dv);
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(node.style, v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2), v);
      } else {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children) {
      if (c == null || c === false) continue;
      node.appendChild(typeof c === 'string' ? createTextNode(c) : c);
    }
    return node;
  };
  return { createElement, createTextNode, el };
}

// ---------------------------------------------------------------------------
// 1. W14-01 [P0]: parsePlacementInput rejects <=0 sizes & accepts minCardSize {width,height}/{minWidth,minHeight}
// ---------------------------------------------------------------------------
test('W14-01 [P0]: parsePlacementInput rejects zero/negative dimensions and respects minCardSize {width,height} & {minWidth,minHeight}', () => {
  // Reject negative & zero width/height so cards NEVER collapse to 12px or wedge Undo
  assert.deepEqual(CanvasLayout.parsePlacementInput({ width: '-200', height: '380' }, { minWidth: 320, minHeight: 420 }),
    { ok: false, field: 'width', rect: null });
  assert.deepEqual(CanvasLayout.parsePlacementInput({ width: '360', height: '0' }, { minWidth: 320, minHeight: 420 }),
    { ok: false, field: 'height', rect: null });
  assert.deepEqual(CanvasLayout.parsePlacementInput({ width: '360', height: '-50' }, { width: 320, height: 420 }),
    { ok: false, field: 'height', rect: null });

  // Both { width, height } and { minWidth, minHeight } enforce card minimum size
  assert.deepEqual(CanvasLayout.parsePlacementInput({ width: '100', height: '120' }, { width: 320, height: 420 }),
    { ok: true, field: null, rect: { width: 320, height: 420 } });
  assert.deepEqual(CanvasLayout.parsePlacementInput({ width: '100', height: '120' }, { minWidth: 320, minHeight: 420 }),
    { ok: true, field: null, rect: { width: 320, height: 420 } });

  // Production minCardSize(card) returns BOTH { width, height } and { minWidth, minHeight }
  const minCardSrc = sliceBetween(surfaceJs, '    const minCardSize = card => {', '    // 임시 이름 (Lane KBRESIZE');
  const minCardSize = new Function('window', 'parsePxNumber', `${minCardSrc}\nreturn minCardSize;`)(
    { getComputedStyle: () => ({ minWidth: '320px', minHeight: '420px' }) },
    (raw, fb) => { const n = parseFloat(raw); return Number.isFinite(n) ? n : fb; },
  );
  const min = minCardSize({ _deskWindowShell: { minSize: { width: 320, height: 250 } } });
  assert.deepEqual(min, { width: 320, height: 420, minWidth: 320, minHeight: 420 });
  assert.deepEqual(CanvasLayout.parsePlacementInput({ width: '100', height: '100' }, min),
    { ok: true, field: null, rect: { width: 320, height: 420 } });

  // Negative/mutation control: legacy parsePlacementInput without <=0 rejection & width fallback would collapse -200 to 1
  const legacyParse = (values, { minWidth = 1, minHeight = 1 } = {}) => ({
    ok: true,
    rect: { width: Math.max(minWidth, Math.round(Number(values.width))), height: Math.max(minHeight, Math.round(Number(values.height))) },
  });
  assert.equal(legacyParse({ width: '-200', height: '380' }, { width: 320, height: 420 }).rect.width, 1,
    'negative control confirms pre-fix key mismatch + missing <=0 check collapsed width to 1px');
});

// ---------------------------------------------------------------------------
// 2. W14-02 [P1]: Highlight shape renders in backdrop z-band below cards (39980) with optional label editing
// ---------------------------------------------------------------------------
test('W14-02 [P1]: highlight shapes stay in backdrop z-band (39980 < 40001+) across create, click-drag, and restore, with safe inline label editing', () => {
  const { el } = makeMiniDOM();
  let cardZ = 40005;
  let cardSeq = 10;
  const createSrc = sliceBetween(surfaceJs, '  const CANVAS_SHAPE_TITLES = {', '  function updateCanvasShapeGeometry(');
  const interactSrc = sliceBetween(surfaceJs, '  function installShapeInteractions(shape) {', '  const spawnOntologyMapCard =');
  const restoreSrc = sliceBetween(surfaceJs, '  function restoreShapeFromState(shapeState, options = {}) {', '  function restoreAgendaSnapshot(');
  const labelSrc = sliceBetween(surfaceJs, '  function beginCanvasLabelEdit(shape, { created = false } = {}) {', '  function installShapeInteractions(');

  const winListeners = [];
  const win = {
    addEventListener: (t, fn) => winListeners.push([t, fn]),
    removeEventListener: () => {},
    setTimeout: fn => fn(),
    getSelection: () => null,
  };
  let active = null;
  const dirty = [];
  const env = new Function(
    'el', 'svgEl', 'SurfaceState', 'makeSourceRef', 'state', 'window', 'document',
    'setActiveEntity', 'markAgendaDirty', 'canvasZoom', 'retargetRestoredEntityId',
    'applyPersistentEntityGeometry', 'renderCanvasPath', 'getCardZ', 'setCardZ', 'nextSeq',
    `let cardZ = getCardZ();
     let cardSeq = nextSeq();
     ${createSrc.replace(/\+\+cardZ/g, '(cardZ = setCardZ(cardZ + 1))').replace(/\+\+cardSeq/g, '(cardSeq = nextSeq())')}
     ${labelSrc}
     ${interactSrc.replace(/\+\+cardZ/g, '(cardZ = setCardZ(cardZ + 1))')}
     ${restoreSrc}
     return { createCanvasShape, restoreShapeFromState, beginCanvasLabelEdit };`,
  )(
    el, () => el('svg'), SurfaceState, (kind, f) => ({ kind, ...f }),
    { agenda: { activeAgendaId: 'desk' }, panModifier: false, activeEntityId: null },
    win, { getElementById: () => ({ appendChild: () => {} }), documentElement: null, querySelectorAll: () => [] },
    node => { active = node; }, (reason, node) => dirty.push([reason, node.id]), () => 1,
    (node, id) => { if (id) node.id = id; },
    (node, g) => { if (g?.zIndex > 0) node.style.zIndex = String(g.zIndex); },
    () => {}, () => cardZ, v => { cardZ = v; return cardZ; }, () => ++cardSeq,
  );

  // Create highlight -> backdrop zIndex 39980 (below cards 40006+), cardZ untouched
  const hl = env.createCanvasShape('highlight');
  assert.equal(hl.style.zIndex, '39980');
  assert.equal(cardZ, 40005, 'creating highlight does not bump cardZ');
  assert.ok(hl.querySelector('.egd-canvas-shape-label-text'), 'highlight carries optional label span');

  // Clicking highlight does NOT raise zIndex above cards, whereas clicking rect DOES
  hl.fire('mousedown', { button: 0, clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} });
  assert.equal(hl.style.zIndex, '39980', 'highlight remains behind cards on click/drag');
  assert.equal(active, hl);

  const rect = env.createCanvasShape('rect');
  assert.ok(Number(rect.style.zIndex) > 40005, 'non-highlight shapes still layer above cards');

  // Restoring legacy highlight with stale high zIndex clamps back to 39980 & restores label text
  const restored = env.restoreShapeFromState({
    id: 'hl-legacy',
    type: 'highlight',
    geometry: { x: 10, y: 20, width: 300, height: 200, zIndex: 40099 },
    runtimeState: SurfaceState.canvasShapeRuntime('highlight', { text: '운영 영역' }),
  });
  assert.equal(restored.style.zIndex, '39980');
  assert.equal(restored._labelText, '운영 영역');

  // Clearing label text on highlight does NOT remove the highlight shape (negative guard vs label shape)
  assert.equal(env.beginCanvasLabelEdit(hl), true);
  assert.equal(hl.dataset.editing, 'true');
  const lbl = hl.querySelector('.egd-canvas-shape-label-text');
  lbl.innerText = '   ';
  lbl.fire('keydown', { key: 'Enter', shiftKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(hl.isConnected, true, 'emptying highlight caption never deletes the highlight shape');
});

// ---------------------------------------------------------------------------
// 3. W14-03 [P1]: arrangeInVisibleArea + rectOf guarantee 0px² body AND Layer-2 chrome-bar overlap
// ---------------------------------------------------------------------------
test('W14-03 [P1]: arrangeInVisibleArea respects chromeTopInset/rowGap and rectOf measures CSS-clamped offsetHeight', () => {
  const visible = { left: 100, top: 60, right: 1360, bottom: 840, chromeTopInset: 32 };
  const items = [
    { id: 'chat', x: 180, y: 120, width: 360, height: 420 },
    { id: 'file', x: 260, y: 150, width: 382, height: 342 },
    { id: 'browser', x: 220, y: 200, width: 382, height: 302 },
  ];
  // Wrap to 2 rows (width ~ 820)
  const narrowVisible = { left: 100, top: 60, right: 980, bottom: 900, chromeTopInset: 32 };
  const arranged = CanvasLayout.arrangeInVisibleArea({ items, visible: narrowVisible, obstacles: [] });
  assert.equal(arranged.placements.length, 3);
  const byId = new Map(arranged.placements.map(p => [p.id, p]));
  const chat = byId.get('chat');
  const file = byId.get('file');
  const browser = byId.get('browser');
  // Row 1 top respects top + chromeTopInset (32px) so row 1 chrome bar stays below safe top
  assert.ok(chat.y - 32 >= narrowVisible.top, `row 1 chrome bar top (${chat.y - 32}) >= safe top (${narrowVisible.top})`);
  // Row 2 chrome bar (browser.y - 32) stays strictly below Row 1 bottom (chat.y + chat.height) by >= 24px!
  assert.ok(browser.y - 32 >= chat.y + chat.height + 24,
    `row 2 chrome bar top (${browser.y - 32}) clears row 1 bottom (${chat.y + chat.height}) by >=24px`);
  assert.ok(file.x >= chat.x + chat.width + 24, 'row 1 cards clear horizontally by >=24px');

  // Negative/mutation control: without chromeTopInset (default 0), row 2 chrome bar overlaps row 1 by 8px!
  const legacyVisible = { left: 100, top: 60, right: 980, bottom: 900 };
  const legacyArranged = CanvasLayout.arrangeInVisibleArea({ items, visible: legacyVisible, obstacles: [] });
  const lChat = legacyArranged.placements.find(p => p.id === 'chat');
  const lBrowser = legacyArranged.placements.find(p => p.id === 'browser');
  assert.equal(lBrowser.y - (lChat.y + lChat.height), 24, 'default pure API stays byte-identical at 24px');
  assert.ok(lBrowser.y - 32 < lChat.y + lChat.height, 'negative control proves 24px row gap causes 8px chrome-bar overlap without chromeTopInset');

  // Production rectOf expands inline 380px up to CSS-clamped offsetHeight 420px (while leaving collapsed cards intact)
  const rectOfSrc = sliceBetween(surfaceJs, '    const rectOf = node => {', '    // W10-07:');
  const rectOf = new Function('persistentEntityGeometry', 'isCardFullscreen', 'CanvasLayout', `${rectOfSrc}\nreturn rectOf;`)(
    node => ({ x: 100, y: 100, width: node._inlineW, height: node._inlineH }),
    () => false,
    CanvasLayout,
  );
  const clampedChat = { isConnected: true, classList: { contains: c => c === 'egd-canvas-card' }, _inlineW: 360, _inlineH: 380, offsetWidth: 360, offsetHeight: 420 };
  assert.equal(rectOf(clampedChat).height, 420, 'CSS min-height clamped card measures actual 420px height');
  const collapsedCard = { isConnected: true, classList: { contains: c => c === 'egd-canvas-card' }, _inlineW: 360, _inlineH: 380, offsetWidth: 360, offsetHeight: 34 };
  assert.equal(rectOf(collapsedCard).height, 380, 'collapsed card preserves expanded height');
});

// ---------------------------------------------------------------------------
// 4. W14-04 [P1]: Design-Bar authoring actions (강조 / 묶기 / 위젯) wired to Cmd+Z / Cmd+Shift+Z
// ---------------------------------------------------------------------------
test('W14-04 [P1]: Design-Bar highlight, frame, and widget authoring record atomic undo steps and viewBarHasFocus accepts design bar buttons', () => {
  // Structural wiring checks on all 3 authoring paths
  const frameHandler = sliceBetween(surfaceJs, "    const groupBtn = makeToolBtn({", "    const memoBtn = makeToolBtn({");
  assert.match(frameHandler, /const beforeFrames = state\.entityFrames\?\.serialize\?\.\(\) \|\| null;/);
  assert.match(frameHandler, /state\.recordAtomicUndoGroup\?\.\(`design-frame-/);

  const widgetHandler = sliceBetween(surfaceJs, "    const widgetBtn = el('button', {", "    bar.appendChild(connectBtn);");
  assert.match(widgetHandler, /const spawnedCard = spawnVisualWidgetCard\(\{ widgetType: item\.type \}\);/);
  assert.match(widgetHandler, /state\.recordAtomicUndoGroup\?\.\(`design-widget-/);

  const shapeUpHandler = sliceBetween(surfaceJs, '      if (shapeDraw) {\n        const draw = shapeDraw;', '      if (!marqueeSel) return;');
  assert.match(shapeUpHandler, /state\.recordAtomicUndoGroup\?\.\(`design-shape-/);

  // Behavioral check on viewBarHasFocus: design bar buttons allow Cmd+Z, while open widget menu / text inputs do NOT
  const focusSrc = sliceBetween(surfaceJs, '    const viewBarHasFocus = () => {', '    const applyHistoryStep =');
  let activeEl = null;
  const viewBarHasFocus = new Function('document', 'viewport', 'VIEW_BAR_FOCUS_SELECTOR', `${focusSrc}\nreturn viewBarHasFocus;`)(
    { get activeElement() { return activeEl; }, body: {}, documentElement: {} },
    {},
    '.egd-card-chrome-grip',
  );
  activeEl = { closest: sel => sel.includes('#egd-canvas-design-bar') ? {} : null, classList: { contains: () => false } };
  assert.equal(viewBarHasFocus(), true, 'Cmd+Z works immediately after clicking a Design-Bar tool button');
  activeEl = { closest: sel => sel.includes('#egd-canvas-widget-menu') || sel.includes('#egd-canvas-design-bar') ? {} : null, classList: { contains: () => false } };
  assert.equal(viewBarHasFocus(), false, 'Cmd+Z yields while widget menu popover is open');
  activeEl = { closest: sel => sel.includes('input') ? {} : null, classList: { contains: () => false } };
  assert.equal(viewBarHasFocus(), false, 'Cmd+Z never hijacks text input undo');
});

// ---------------------------------------------------------------------------
// 5. W14-05 [P1]: syncDesignBarClearance avoids #egd-board-notice & CSS offsets notice clear of top-row/top-right
// ---------------------------------------------------------------------------
test('W14-05 [P1]: syncDesignBarClearance treats #egd-board-notice as HUD obstacle and CSS offsets notice clear of top-row/top-right', () => {
  const syncSrc = sliceBetween(surfaceJs, '    const syncDesignBarClearance = () => {', '    let designBarClearanceRaf = 0;');
  const makeBar = () => {
    const attrs = new Map();
    const styles = new Map();
    return {
      isConnected: true,
      hidden: false,
      dataset: {},
      style: { setProperty: (k, v) => styles.set(k, v), removeProperty: k => styles.delete(k) },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) || null,
    };
  };
  const rightCard = { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 935, top: 150, width: 490, height: 540, right: 1425, bottom: 690 }) };
  const noticeEl = { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 1137, top: 64, width: 287, height: 52, right: 1424, bottom: 116 }) };
  const dockEl = { isConnected: true, hidden: false, getBoundingClientRect: () => ({ left: 340, top: 842, width: 760, height: 46, right: 1100, bottom: 888 }) };

  const bar = makeBar();
  const runSync = new Function('bar', 'window', 'document', 'getComputedStyle', `${syncSrc}\nreturn syncDesignBarClearance;`)(
    bar,
    { innerWidth: 1440, innerHeight: 900 },
    {
      getElementById: id => id === 'egd-board-notice' ? noticeEl : (id === 'egd-dock' ? dockEl : null),
      querySelectorAll: sel => sel.includes('.egd-canvas-card') ? [rightCard] : [],
    },
    () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
  );
  runSync();
  assert.notEqual(bar.dataset.egdAvoid, 'top-row', 'must NOT place design bar into top-row on top of visible #egd-board-notice');

  // Negative/mutation control: stripping noticeRect from hudObstacles causes direct collision in top-row!
  const mutatedSrc = syncSrc.replace('railRect, noticeRect', 'railRect');
  const badBar = makeBar();
  new Function('bar', 'window', 'document', 'getComputedStyle', `${mutatedSrc}\nreturn syncDesignBarClearance;`)(
    badBar,
    { innerWidth: 1440, innerHeight: 900 },
    {
      getElementById: id => id === 'egd-board-notice' ? noticeEl : (id === 'egd-dock' ? dockEl : null),
      querySelectorAll: sel => sel.includes('.egd-canvas-card') ? [rightCard] : [],
    },
    () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
  )();
  assert.equal(badBar.dataset.egdAvoid, 'top-row', 'negative control proves removing noticeRect regresses into top-row collision');

  // CSS offset when design bar is already in top-row or top-right before notice fires
  const w14Css = sliceBetween(surfaceCss, '/* -- Wave 14 Overlay Fixes BEGIN -- */', '/* -- Wave 14 Overlay Fixes END -- */');
  assert.match(w14Css, /:root\.egd-design-virtual:has\(> #egd-canvas-design-bar\[data-egd-avoid="top-row"\]:not\(\[hidden\]\)\) #egd-board-notice#egd-board-notice\s*\{\s*top:\s*112px;/);
  assert.match(w14Css, /:root\.egd-design-virtual:has\(> #egd-canvas-design-bar\[data-egd-avoid="top-right"\]:not\(\[hidden\]\)\) #egd-board-notice#egd-board-notice\s*\{\s*right:\s*84px;/);
});

// ---------------------------------------------------------------------------
// 6. W14-06 [P2]: focusViewBar focuses visible Layer-2 .egd-card-chrome-grip when inner header is display:none
// ---------------------------------------------------------------------------
test('W14-06 [P2]: focusViewBar focuses visible Layer-2 chrome grip under Layer-2 chrome instead of dropping focus to body', () => {
  const focusViewSrc = sliceBetween(surfaceJs, '    const focusViewBar = (card, how = {}) => {', '    // --- guide lines');
  let focusedNode = null;
  const hiddenHeader = {
    isConnected: true, hidden: false, disabled: false,
    closest: () => null,
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    contains: () => false,
    hasAttribute: () => true,
    focus() { focusedNode = this; },
  };
  const visibleGrip = {
    isConnected: true, hidden: false, disabled: false,
    closest: () => null,
    getBoundingClientRect: () => ({ width: 220, height: 32 }),
    contains: () => false,
    hasAttribute: () => true,
    focus() { focusedNode = this; },
  };
  const card = {
    id: 'egd-chat-card-7',
    isConnected: true,
    querySelector: () => hiddenHeader,
  };
  const focusViewBar = new Function('document', 'getComputedStyle', 'HEADER_SELECTOR', `${focusViewSrc}\nreturn focusViewBar;`)(
    {
      activeElement: null,
      querySelector: sel => sel.includes('egd-chat-card-7') && sel.includes('.egd-card-chrome-grip') ? visibleGrip : null,
    },
    node => node === hiddenHeader ? { display: 'none', visibility: 'visible' } : { display: 'flex', visibility: 'visible' },
    '.egd-card-header',
  );
  focusViewBar(card);
  assert.equal(focusedNode, visibleGrip, 'focusViewBar lands on visible Layer-2 chrome grip');

  // When Layer-2 chrome is absent and legacy header is visible, falls back cleanly to legacy header
  focusedNode = null;
  const visibleHeader = { ...visibleGrip };
  const focusLegacy = new Function('document', 'getComputedStyle', 'HEADER_SELECTOR', `${focusViewSrc}\nreturn focusViewBar;`)(
    { activeElement: null, querySelector: () => null },
    () => ({ display: 'flex', visibility: 'visible' }),
    '.egd-card-header',
  );
  focusLegacy({ id: 'c2', isConnected: true, querySelector: () => visibleHeader });
  assert.equal(focusedNode, visibleHeader, 'falls back to visible inner header when Layer-2 chrome is off');
});

// ---------------------------------------------------------------------------
// 7. W14-07 [P2] & W14-08 [P2]: Group/Board ⋯ menu enabled for completed text messages; quarantine contract preserved
// ---------------------------------------------------------------------------
test('W14-07 [P2] & W14-08 [P2]: group/board completed messages expose ⋯ menu; canKeepResultCard quarantine contract preserved', () => {
  const menuBlock = sliceBetween(
    surfaceJs,
    '      const messageMenuAvailable = (thread, message) =>',
    '      // CHAT-03: where the chosen bubbles go',
  );
  const { el } = makeMiniDOM();
  const { messageMenuAvailable, renderMessageMenuTrigger } = new Function(
    'codex', 'ChatState', 'ThreadRouting', 'el', 'codexBridge',
    `${menuBlock}\nreturn { messageMenuAvailable, renderMessageMenuTrigger };`,
  )(
    { messageMenu: null },
    ChatState,
    ThreadRouting,
    el,
    { toggleMessageMenu: () => {} },
  );

  const groupThread = { id: 'grp-1', type: 'group', title: '결제API v2 배포 점검방', messages: [] };
  const completedMsg = { id: 'gm1', role: 'assistant', content: '카나리 25% 게이트 통과 확인', status: 'completed' };
  assert.equal(messageMenuAvailable(groupThread, completedMsg), true, 'group thread completed text message exposes ⋯ menu');
  assert.ok(renderMessageMenuTrigger(groupThread, completedMsg), 'trigger button renders in group thread');

  // Streaming / failed / empty messages without fork point stay hidden
  assert.equal(messageMenuAvailable(groupThread, { id: 'gm2', role: 'assistant', content: '중간...', status: 'streaming' }), false);
  assert.equal(messageMenuAvailable(groupThread, { id: 'gm3', role: 'assistant', content: '실패', status: 'failed' }), false);
  assert.equal(messageMenuAvailable(groupThread, { id: 'gm4', role: 'assistant', content: '   ', status: 'completed' }), false);
  assert.equal(messageMenuAvailable(groupThread, { id: 'gm5', role: 'assistant' }), false);

  // W14-08: Verify intentional quarantine contract pinned by egdesk-surface-state.test.mjs:19390-19395 stays intact
  const heldThread = { id: 'room-held', type: 'dm', conversationId: null, retainedNativeBinding: { conversationId: 'conv-old' } };
  const okThread = { id: 'room-ok', type: 'dm', conversationId: 'conv-ok' };
  const ans = { id: 'a1', role: 'assistant', answerId: 'conv-ok/r1', content: '완료된 답변', status: 'completed' };
  assert.equal(ChatState.canKeepResultCard(heldThread, ans), false, 'W14-08 intentional quarantine contract preserved');
  assert.equal(ChatState.canKeepResultCard(okThread, ans), true, 'un-quarantined thread keeps 카드로 보기 enabled');
});

// ---------------------------------------------------------------------------
// 8. W14-09 [P2]: Nested Markdown bullet lists (2-space & 4-space) in Chat AND promoted Result Card
// ---------------------------------------------------------------------------
test('W14-09 [P2]: appendChatAnswerBlocks & spawnResultCard render 2-space and 4-space nested lists without raw "- " text or XSS', () => {
  const { createElement, el } = makeMiniDOM();
  const blockSrc = sliceBetween(surfaceJs, '  function appendChatAnswerBlocks(container, text, context, depth = 0) {', '  function formatMessageTime(');
  const appendChatAnswerBlocks = new Function('el', 'Markdown', `${blockSrc}\nreturn appendChatAnswerBlocks;`)(el, Markdown);

  const md = [
    '- 카나리 배포 게이트 검증 (`EGDESK_CANARY_WEIGHT=25`)',
    '  - 서울 리전 응답 지표: `P95 <= 36ms`',
    '    - 멱등성 중복 차단 헤더 `--idempotency-key` <script>alert(1)</script>',
    '  - 이상 감지 시 즉시 롤백 절차',
    '- 실시간 감사 대시보드:',
    '  - https://observability.internal.egdesk.example/dashboards/payments-v2-canary-rollout-metrics-20261216',
  ].join('\n');

  const chatRoot = createElement('div');
  appendChatAnswerBlocks(chatRoot, md, {});
  assert.equal(chatRoot.children.filter(c => c.tagName === 'UL').length, 1, 'single unified top-level <ul>');
  assert.equal(chatRoot.all('ul').length, 4, '1 root <ul> + 2 level-2 <ul> + 1 level-3 <ul>');
  assert.equal(chatRoot.all('li').length, 6, 'all 6 list items rendered as <li>');
  assert.equal(chatRoot.all('p').filter(p => /^\s*[-+*]\s/.test(p.textContent)).length, 0, 'zero raw "- " paragraphs');
  assert.equal(chatRoot.all('script').length, 0, 'raw HTML stays escaped text');
  // Verify exact 3-level nesting tree: root ul -> li[0] -> ul -> li[0] -> ul -> li[0]
  const topUl = chatRoot.children[0];
  const lvl2Ul = topUl.children[0].children.find(c => c.tagName === 'UL');
  assert.ok(lvl2Ul, 'level-2 nested <ul> inside first top-level <li>');
  const lvl3Ul = lvl2Ul.children[0].children.find(c => c.tagName === 'UL');
  assert.ok(lvl3Ul, 'level-3 nested <ul> inside first level-2 <li>');
  assert.match(lvl3Ul.children[0].textContent, /멱등성 중복 차단 헤더/);

  // Mixed nested list: - outer -> 1. inner -> 2. inner
  const mixedRoot = createElement('div');
  appendChatAnswerBlocks(mixedRoot, '- 항목\n  1. 첫째\n  2. 둘째\n- 다음 항목', {});
  assert.equal(mixedRoot.all('ul').length, 1);
  assert.equal(mixedRoot.all('ol').length, 1);
  assert.equal(mixedRoot.children[0].children[0].children.find(c => c.tagName === 'OL')?.children.length, 2);

  // Production spawnResultCard uses appendChatAnswerBlocks when present in scope!
  const spawnSrc = sliceBetween(surfaceJs, '  function spawnResultCard(options = {}) {', '  // Phase 1 (Briefing-as-Principle):');
  const spawnResultCard = new Function(
    'ChatState', 'makeSourceRef', 'focusOpenSourceCard', 'revealOpenCanvasCard',
    'resolveCanvasCardPlacement', 'spawnDeskWindowShell', 'cardSeq', 'revealPlacedCanvasCard',
    'formatMessageTime', 'el', 'Markdown', 'appendChatAnswerBlocks', 'openCodexResultLink',
    'openUrlInBrowserCard', 'deskIcon', 'openResultCardSource',
    `${spawnSrc}\nreturn spawnResultCard;`,
  )(
    ChatState, (k, f) => ({ k, ...f }), () => null, () => {},
    () => ({ x: 0, y: 0, width: 560, height: 560 }),
    opts => {
      const root = el('div', { id: opts.id });
      const shell = { root, slots: { identity: el('div'), content: el('div') } };
      root._deskWindowShell = shell;
      return shell;
    },
    0, () => {}, () => '오후 5:20', el, Markdown, appendChatAnswerBlocks,
    () => {}, () => {}, () => el('span'), () => {},
  );
  const record = ChatState.resultCardRecord(
    { id: 't1', type: 'dm', title: '결제아키텍트', conversationId: 'c1' },
    { id: 'm1', role: 'assistant', answerId: 'c1/r1', runId: 'r1', conversationId: 'c1', content: md, status: 'completed' },
  );
  const card = spawnResultCard({ record });
  const resultText = card._deskWindowShell.slots.content.querySelector('.egd-result-card-text');
  assert.ok(resultText);
  assert.equal(resultText.all('ul').length, 4, 'promoted Result Card renders all 3 levels of nested <ul>');
  assert.equal(resultText.all('p').filter(p => /^\s*[-+*]\s/.test(p.textContent)).length, 0, 'zero raw "- " text in Result Card');
});

// ---------------------------------------------------------------------------
// 9. W14-10 [P2]: Ontology V2 List View mutually exclusive drawers, 0px overflow, & M3 Perf key preserved
// ---------------------------------------------------------------------------
test('W14-10 [P2]: Ontology V2 List View drawers are mutually exclusive, M3 computeRenderKey preserved, and Wave 14 CSS obeys token/freeze hygiene', () => {
  // Mutual exclusivity in EGDeskSurfaceOntology.mjs
  const selectItemSlice = sliceBetween(ontologySrc, '        const selectHumanItem = (itemKey, ev) => {', '        const hlText = (text) => {');
  assert.match(selectItemSlice, /if \(nextKey && v2\.humanLogsOpen\) \{[\s\S]*v2\.humanLogsOpen = false;/,
    'selecting a fact auto-closes 변경 로그 drawer');

  const logToggleSlice = sliceBetween(ontologySrc, '        const humanLogToggleBtn = recentChanges.length > 0', '        const openBriefHandler =');
  assert.match(logToggleSlice, /if \(v2\.humanLogsOpen\) v2\.humanSelectedKey = null;/,
    'opening 변경 로그 drawer auto-closes provenance drawer');

  // M3 Perf Wave 2 render key preserved
  const renderKeySlice = sliceBetween(ontologySrc, '        const computeRenderKey = () => {', '        const computedRenderKey = computeRenderKey();');
  assert.match(renderKeySlice, /v2\._lastGraphClickAt \|\| 0/, 'M3 Perf Wave 2 _lastGraphClickAt render key preserved');

  // Wave 14 CSS hygiene & frozen-region integrity
  const w14Css = sliceBetween(surfaceCss, '/* -- Wave 14 Overlay Fixes BEGIN -- */', '/* -- Wave 14 Overlay Fixes END -- */');
  assert.match(w14Css, /\.egd-ontology-card > \.egd-desk-port-right\s*\{\s*right:\s*0;/);
  assert.match(w14Css, /\.egd-ontology-human-provenance\s*\{[^}]*max-height:/);
  assert.match(w14Css, /\.egd-ontology-human-log-drawer\s*\{[^}]*max-height:/);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(w14Css), false, 'Wave 14 CSS uses zero raw hex literals');
  assert.equal(/\brgba?\s*\(/.test(w14Css), false, 'Wave 14 CSS uses zero raw rgb/rgba literals');
  assert.equal(/forced-color-adjust\s*:\s*none/.test(w14Css), false, 'Wave 14 CSS uses zero forced-color-adjust:none');
  // Every selector in Wave 14 CSS block is properly scoped under :root.egd-design-virtual
  const bare = w14Css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...bare.matchAll(/([^{}]+)\{[^{}]*\}/g)].map(m => m[1].trim());
  assert.ok(selectors.length >= 10);
  const splitTopLevelCommas = (sel) => {
    const parts = [];
    let depth = 0, cur = '';
    for (const ch of sel) {
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  };
  for (const sel of selectors) {
    for (const part of splitTopLevelCommas(sel)) {
      assert.ok(part.startsWith(':root.egd-design-virtual'), `selector scoped under :root.egd-design-virtual: ${part}`);
    }
  }
  // R2-L11 pin preserved
  assert.match(surfaceCss, /--egd-primary-hover/, '--egd-primary-hover preserved intact');
});
