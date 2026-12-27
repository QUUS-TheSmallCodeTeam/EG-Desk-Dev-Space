import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as SideDock from '../overlay/resources/EGDeskSideDock.sys.mjs';
import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function miniDOM() {
  const byId = new Map();
  class Node {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.listeners = new Map();
      this.style = {
        props: new Map(),
        setProperty(k, v) { this.props.set(k, String(v)); },
        getPropertyValue(k) { return this.props.get(k) || ''; },
      };
      this.hidden = false;
      this.textContent = '';
      this._classes = new Set();
      this.focused = 0;
      const self = this;
      this.classList = {
        add(...names) { for (const n of names) if (n) self._classes.add(n); },
        remove(...names) { for (const n of names) self._classes.delete(n); },
        contains(n) { return self._classes.has(n); },
        toggle(n, force) {
          const on = force === undefined ? !self._classes.has(n) : !!force;
          if (on) self._classes.add(n); else self._classes.delete(n);
          return on;
        },
      };
    }
    get isConnected() { return this === doc.documentElement || (this.parentNode?.isConnected ?? false); }
    set id(val) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = val;
      if (val) byId.set(val, this);
    }
    get id() { return this._id || ''; }
    set className(val) {
      this._classes = new Set(String(val || '').split(/\s+/).filter(Boolean));
    }
    get className() { return [...this._classes].join(' '); }
    setAttribute(k, v) {
      if (k === 'id') this.id = String(v);
      else if (k === 'class') this.className = String(v);
      else this.attrs.set(k, String(v));
    }
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    removeAttribute(k) {
      if (k === 'id') this.id = '';
      else if (k === 'class') this.className = '';
      else this.attrs.delete(k);
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) { this.children.splice(idx, 1); child.parentNode = null; }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) this.removeChild(c);
      for (const n of nodes.flat()) {
        if (n == null || n === false) continue;
        if (typeof n === 'string') { this.textContent += n; continue; }
        this.appendChild(n);
      }
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatch(type, init = {}) {
      const ev = {
        type,
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        ...init,
      };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
      return ev;
    }
    focus() {
      this.focused += 1;
      doc.activeElement = this;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (matches(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  function matches(node, sel) {
    if (sel.includes(',')) return sel.split(',').some(part => matches(node, part.trim()));
    if (sel === '[role="tab"]') return node.getAttribute('role') === 'tab';
    if (sel === '[aria-selected="true"]') return node.getAttribute('aria-selected') === 'true';
    const classAttr = /^\.([A-Za-z0-9_-]+)\[([a-z-]+)="([^"]+)"\]$/.exec(sel);
    if (classAttr) return node.classList.contains(classAttr[1]) && node.getAttribute(classAttr[2]) === classAttr[3];
    const testId = /^\[data-testid="([^"]+)"\]$/.exec(sel);
    if (testId) return node.dataset.testid === testId[1];
    if (sel.startsWith('.')) return node.classList.contains(sel.slice(1));
    if (sel.startsWith('#')) return node.id === sel.slice(1);
    return false;
  }
  const doc = {
    activeElement: null,
    documentElement: null,
    getElementById(id) { const n = byId.get(id); return n && n.isConnected ? n : null; },
  };
  doc.documentElement = new Node('html');
  const canvas = new Node('div');
  canvas.id = 'egd-canvas-layer';
  doc.documentElement.appendChild(canvas);

  const el = (tag, attrs = {}, ...children) => {
    const node = new Node(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'data' && typeof v === 'object') Object.assign(node.dataset, v);
      else if (k === 'hidden') node.hidden = Boolean(v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      if (typeof c === 'string') node.textContent += c;
      else node.appendChild(c);
    }
    return node;
  };
  return { doc, canvas, el };
}

test('EGDeskSideDock pure width clamping, prefs normalization, and roving tab index', () => {
  assert.equal(SideDock.clampSideDockWidth(200, 1440), 320);
  assert.equal(SideDock.clampSideDockWidth(440, 1440), 440);
  assert.equal(SideDock.clampSideDockWidth(900, 1440), 640);
  assert.equal(SideDock.clampSideDockWidth(600, 900), 450, 'clamped to 50% of 900px viewport');
  assert.deepEqual(SideDock.normalizeSideDockPrefs({ width: 510, collapsed: true, side: 'left', pinnedCardIds: ['c1', 'c1', '', 42], activeTabId: 'c1' }, 1440), {
    width: 510,
    collapsed: true,
    side: 'left',
    layoutMode: 'tabs',
    stackCollapsedIds: [],
    stackWeights: {},
    pinnedCardIds: ['c1'],
    pinnedCards: [{ id: 'c1', kind: '', sourceKey: null, memoId: null }],
    activeTabId: 'c1',
    activeCard: null,
  });
  assert.deepEqual(SideDock.normalizeSideDockPrefs({ side: 'invalid', layoutMode: 'stack', stackCollapsedIds: ['c2', 'c2', ''], stackWeights: { c1: 0.65, bad: -1 } }, 1440), {
    width: 420,
    collapsed: false,
    side: 'right',
    layoutMode: 'stack',
    stackCollapsedIds: ['c2'],
    stackWeights: { c1: 0.65 },
    pinnedCardIds: [],
    pinnedCards: [],
    activeTabId: null,
    activeCard: null,
  });
  assert.deepEqual(SideDock.normalizeSideDockPrefs(null, 1440), {
    width: 420,
    collapsed: false,
    side: 'right',
    layoutMode: 'tabs',
    stackCollapsedIds: [],
    stackWeights: {},
    pinnedCardIds: [],
    pinnedCards: [],
    activeTabId: null,
    activeCard: null,
  });
  assert.equal(SideDock.sideDockReservedWidth({ open: true, collapsed: false, width: 420, viewportWidth: 1440 }), 420);
  assert.equal(SideDock.sideDockReservedWidth({ open: true, collapsed: true, width: 420, viewportWidth: 1440 }), 0);
  assert.equal(SideDock.sideDockReservedWidth({ open: false, collapsed: false, width: 420, viewportWidth: 1440 }), 0);
  assert.equal(SideDock.nextSideDockTabIndex('ArrowRight', 0, 3), 1);
  assert.equal(SideDock.nextSideDockTabIndex('ArrowRight', 2, 3), 0);
  assert.equal(SideDock.nextSideDockTabIndex('ArrowLeft', 0, 3), 2);
  assert.equal(SideDock.nextSideDockTabIndex('Home', 2, 3), 0);
  assert.equal(SideDock.nextSideDockTabIndex('End', 0, 3), 2);
});

test('EGDeskSideDock pins live cards without losing coordinates, switches tabs, resizes, collapses, and unpins cleanly', () => {
  const { doc, canvas, el } = miniDOM();
  const winListeners = new Map();
  const win = {
    innerWidth: 1440,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    fire(type, ev) { for (const fn of [...(winListeners.get(type) || [])]) fn(ev); },
  };
  let savedPref = null;
  const layoutEvents = [];
  const unpinnedCards = [];
  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => ({ width: 420, collapsed: false }),
    writePref: (_key, value) => { savedPref = value; },
    onLayoutChange: (info) => layoutEvents.push(info),
    onUnpinCard: (card, meta) => unpinnedCards.push({ card, meta }),
  });

  // Create two live canvas cards with saved geometry
  const chatCard = el('div', { id: 'egd-chat-1', class: 'egd-canvas-card egd-chat-card' });
  Object.assign(chatCard.style, { left: '120px', top: '80px', width: '410px', height: '620px', maxHeight: '583px', zIndex: '101' });
  canvas.appendChild(chatCard);

  const memoCard = el('div', { id: 'egd-memo-1', class: 'egd-canvas-card egd-memo-card' });
  memoCard.dataset.deskWindowKind = 'memo';
  Object.assign(memoCard.style, { left: '600px', top: '200px', width: '320px', height: '280px', zIndex: '102' });
  canvas.appendChild(memoCard);

  // 1. Pin chatCard -> clears inline rect, preserves snapshot, sets root classes & CSS vars
  assert.equal(dock.pinCard(chatCard, { label: '대화', kind: 'chat' }), true);
  assert.equal(dock.isPinned(chatCard), true);
  assert.equal(dock.isVisible(), true);
  assert.equal(dock.reservedWidth(), 420);
  assert.deepEqual(chatCard._sideDockSnapshot, { left: '120px', top: '80px', width: '410px', height: '620px', minWidth: '', minHeight: '', maxWidth: '', maxHeight: '583px', zIndex: '101' });
  assert.equal(chatCard.style.left, '', 'inline left cleared for zero-!important CSS');
  assert.equal(chatCard.style.width, '', 'inline width cleared for zero-!important CSS');
  assert.equal(chatCard.style.maxHeight, '', 'inline maxHeight cleared so Chat fills Side-Dock height');
  assert.ok(chatCard.classList.contains('egd-side-dock-card'));
  assert.ok(doc.documentElement.classList.contains('egd-side-dock-open'));
  assert.equal(doc.documentElement.style.getPropertyValue('--egd-side-dock-width'), '420px');
  assert.equal(doc.documentElement.style.getPropertyValue('--egd-side-dock-offset'), '420px');

  // 2. Pin memoCard + mount custom Visual Brief tab -> inactive panes stay attached with hidden=true
  assert.equal(dock.pinCard(memoCard, { label: '메모', kind: 'memo' }), true);
  const briefNode = el('div', { class: 'egd-vbrief' }, 'Visual Brief');
  assert.equal(dock.mountCustomTab({ id: 'visual-brief', kind: 'brief', label: '브리프', node: briefNode }), true);
  assert.equal(dock.listEntries().length, 3);
  assert.equal(briefNode.hidden, false);
  assert.equal(chatCard.hidden, true, 'inactive card hidden without detaching DOM');
  assert.equal(memoCard.hidden, true);
  assert.equal(chatCard.parentNode, doc.getElementById('egd-side-dock').querySelector('[data-testid="side-dock-stage"]'));

  // 3. Keyboard arrow tab switching works
  const tabs = doc.getElementById('egd-side-dock').querySelectorAll('[role="tab"]');
  assert.equal(tabs.length, 3);
  tabs[2].dispatch('keydown', { key: 'ArrowLeft' });
  assert.equal(dock.activeEntry().id, 'egd-memo-1');
  assert.equal(memoCard.hidden, false);
  assert.equal(briefNode.hidden, true);

  // 4. Splitter drag + keyboard resize + double-click reset persists width
  const splitter = doc.getElementById('egd-side-dock').querySelector('[data-testid="side-dock-splitter"]');
  splitter.dispatch('mousedown', { button: 0, clientX: 1020 });
  win.fire('mousemove', { clientX: 940 });
  assert.equal(dock.reservedWidth(), 500);
  win.fire('mouseup', {});
  assert.equal(savedPref.width, 500);
  assert.equal(savedPref.collapsed, false);
  assert.deepEqual(savedPref.pinnedCardIds, ['egd-chat-1', 'egd-memo-1']);
  assert.equal(savedPref.activeTabId, 'egd-memo-1');
  assert.equal(savedPref.pinnedCards.length, 2);
  splitter.dispatch('keydown', { key: 'ArrowLeft' });
  assert.equal(dock.reservedWidth(), 524);
  splitter.dispatch('dblclick', {});
  assert.equal(dock.reservedWidth(), 420);

  // 5. Collapse hides panel, clears reservedWidth/offset, shows collapsed edge tab
  dock.setCollapsed(true);
  assert.equal(dock.isVisible(), false);
  assert.equal(dock.reservedWidth(), 0);
  assert.equal(doc.documentElement.classList.contains('egd-side-dock-collapsed'), true);
  assert.equal(doc.documentElement.style.getPropertyValue('--egd-side-dock-offset'), '0px');
  assert.equal(doc.getElementById('egd-side-dock-collapsed-tab').hidden, false);

  // 6. Expand & unpin chatCard restores exact canvas geometry back to #egd-canvas-layer
  doc.getElementById('egd-side-dock-collapsed-tab').dispatch('click');
  assert.equal(dock.isVisible(), true);
  assert.equal(dock.unpinCard(chatCard), true);
  assert.equal(chatCard.parentNode, canvas);
  assert.equal(chatCard.style.left, '120px');
  assert.equal(chatCard.style.top, '80px');
  assert.equal(chatCard.style.width, '410px');
  assert.equal(chatCard.style.height, '620px');
  assert.equal(chatCard.style.maxHeight, '583px');
  assert.equal(chatCard.style.zIndex, '101');
  assert.equal(chatCard._sideDockSnapshot, undefined);
  assert.equal(chatCard.classList.contains('egd-side-dock-card'), false);
  assert.equal(unpinnedCards.length, 1);

  dock.dispose();
  assert.equal(doc.getElementById('egd-side-dock'), null);
});

test('EGDeskFocusStage frames Focus Mode at native 1x scale (0px gutters), respects Side-Dock, and animates smoothly with reduced-motion bypass', () => {
  assert.equal(FocusStage.shouldUseCrispFocusStage({ mode: 'focus', initialBrowserFocus: false }), true);
  assert.equal(FocusStage.shouldUseCrispFocusStage({ mode: 'maximized', initialBrowserFocus: false }), true);
  assert.equal(FocusStage.shouldUseCrispFocusStage({ mode: 'focus', initialBrowserFocus: true }), false);
  assert.equal(FocusStage.shouldUseCrispFocusStage({ mode: 'maximized', initialBrowserFocus: true }), false);
  assert.equal(FocusStage.shouldUseCrispFocusStage({ mode: null, initialBrowserFocus: false }), false);

  // Full 1440x900 focus frame (no Side-Dock)
  const full = FocusStage.computeCrispFocusFrame({ x: 350, y: 180 }, { left: 0, top: 0, width: 1440, height: 900 });
  assert.deepEqual(full, { x: 350, y: 180, width: 1440, height: 900, camera: { pan: { x: -350, y: -180 }, zoom: 1 } });
  // Screen top-left check: pan.x + x * zoom === 0, pan.y + y * zoom === 0
  assert.equal(full.camera.pan.x + full.x * full.camera.zoom, 0);
  assert.equal(full.camera.pan.y + full.y * full.camera.zoom, 0);

  // Focus Mode split alongside 420px Side-Dock -> exact 1020x900 left pane at 1x
  const split = FocusStage.computeCrispFocusFrame({ x: 350, y: 180 }, { left: 0, top: 0, width: 1020, height: 900 });
  assert.deepEqual(split, { x: 350, y: 180, width: 1020, height: 900, camera: { pan: { x: -350, y: -180 }, zoom: 1 } });

  // Easing & interpolation monotonic
  assert.equal(FocusStage.easeOutCubic(0), 0);
  assert.equal(FocusStage.easeOutCubic(1), 1);
  assert.ok(FocusStage.easeOutCubic(0.5) > 0.5 && FocusStage.easeOutCubic(0.5) < 1);
  const mid = FocusStage.interpolateFocusCamera({ pan: { x: 0, y: 0 }, zoom: 0.5 }, { pan: { x: -350, y: -180 }, zoom: 1 }, 0.5);
  assert.ok(mid.zoom > 0.5 && mid.zoom < 1);

  // Animator respects reduced motion (0ms immediate) and runs rAF glide when motion allowed
  const { doc } = miniDOM();
  let reduced = true;
  const frames = [];
  const applied = [];
  let fakeNow = 0;
  const win = {
    performance: { now: () => fakeNow },
    requestAnimationFrame: (cb) => { frames.push(cb); return frames.length; },
    cancelAnimationFrame: () => {},
  };
  const animator = FocusStage.createFocusAnimator({
    window: win,
    document: doc,
    prefersReducedMotion: () => reduced,
    applyCamera: (cam) => applied.push(cam),
    durationMs: 200,
  });
  assert.equal(animator.animate({ pan: { x: 0, y: 0 }, zoom: 0.5 }, full.camera), false, 'reduced motion snaps immediately');
  assert.equal(applied.length, 1);
  assert.deepEqual(applied[0], full.camera);

  reduced = false;
  assert.equal(animator.animate({ pan: { x: 0, y: 0 }, zoom: 0.5 }, full.camera), true, 'motion enabled runs rAF glide');
  assert.equal(doc.documentElement.classList.contains(FocusStage.FOCUS_TRANSITION_CLASS), true);
  fakeNow = 100;
  frames.shift()(fakeNow);
  assert.equal(animator.isActive(), true);
  fakeNow = 220;
  frames.shift()(fakeNow);
  assert.equal(animator.isActive(), false);
  assert.equal(doc.documentElement.classList.contains(FocusStage.FOCUS_TRANSITION_CLASS), false);
  assert.deepEqual(applied.at(-1), full.camera);
});

test('Surface wiring preserves saved geometry, reserves Side-Dock width, auto-unpins before Focus, and keeps isolated test harnesses safe', () => {
  assert.match(surfaceSource, /const savedRect = fullscreenRect \|\| entity\?._sideDockSnapshot \|\| null;/);
  assert.match(surfaceSource, /if \(options\.avoidSideDock !== false && typeof sideDockReservedWidthNow === 'function'\)/);
  assert.match(surfaceSource, /if \(typeof focusStageSyncFrame === 'function' && focusStageSyncFrame\(card, fullscreen, safe\)\)/);
  assert.match(surfaceSource, /if \(typeof unpinCardBeforeFullscreen === 'function'\) unpinCardBeforeFullscreen\(card\);/);
  assert.match(surfaceSource, /if \(typeof focusStageCleanup === 'function'\) focusStageCleanup\(fullscreenCard, fullscreen\);\r?\n\s*state\.cardFullscreen = null;\r?\n\s*if \(typeof syncSideDockTriggers === 'function'\) syncSideDockTriggers\(\);/);
  assert.match(surfaceSource, /if \(card\.classList\?\.contains\?\.\('egd-side-dock-card'\) \|\| card\.dataset\?\.sideDockPinned === 'true'\) return false;/);
  assert.match(surfaceSource, /if \(card\.classList\.contains\('egd-card-fullscreen'\) \|\| card\.classList\.contains\('egd-side-dock-card'\)\)/);
  assert.match(surfaceSource, /if \(position && anchorState === 'attached' && root\.dataset\?\.sideDockPinned !== 'true'\)/);
  assert.match(surfaceSource, /if \(root\.dataset\?\.sideDockPinned !== 'true' && !\(typeof isCardFullscreen === 'function' && isCardFullscreen\(root\)\)\)/);
  assert.match(surfaceSource, /try \{ if \(typeof sideDockInstance !== 'undefined' && sideDockInstance\?\.isPinned\?\.\(card\)\) sideDockInstance\.removeTab\(card, \{ restoreCard: false \}\); \} catch \{\}/);
  assert.match(surfaceSource, /id: 'egd-side-dock-toggle'/);
  assert.match(surfaceSource, /egd-side-dock-count-badge/);
  assert.match(surfaceSource, /syncSideDockEmptyEscapeLayer/);
  assert.match(surfaceSource, /id: 'egd-focus-side-dock-toggle'/);
  assert.match(surfaceSource, /data: \{ testid: 'window-pin-side-dock', noWindowDrag: 'true' \}/);
  assert.match(surfaceSource, /if \(typeof transitionFocusForTargetCard === 'function' && transitionFocusForTargetCard\(card\)\) return;/);
  assert.match(surfaceSource, /restoreSideDockSession/);
  assert.match(surfaceSource, /ensureFocusCardSwitcher/);
  assert.match(surfaceSource, /function focusSwitcherCardTitle\(card\)/);
  assert.match(surfaceSource, /onCardLabel: \(card\) => \{\r?\n\s*const raw = typeof focusSwitcherCardTitle === 'function'/);
  assert.match(surfaceSource, /spawnMemoCard\(\{ point: computeFreeMemoPoint\(\), text: markdown \}\)/);
  assert.match(surfaceSource, /\bonOpenVisualBrief,/);
  // Phase 8: Side-Dock left/right insets, Focus 2-Pane Split View, and Cmd+K Quick-Pin
  assert.match(surfaceSource, /function sideDockReservedInsetsNow\(\)/);
  assert.match(surfaceSource, /function enterFocusSplit\(/);
  assert.match(surfaceSource, /function exitFocusSplit\(/);
  assert.match(surfaceSource, /function ensureFocusSplitControls\(/);
  assert.match(surfaceSource, /testid: 'rail-search-pin-card'/);
  assert.match(surfaceSource, /class: 'egd-rail-search-pin-btn'/);
  assert.match(surfaceSource, /function swapFocusSplit\(\)/);
  assert.match(surfaceSource, /function setFocusSplitActivePane\(/);
  assert.match(surfaceSource, /syncVisualBriefCalloutEscapeLayer/);
  assert.match(surfaceSource, /focusSplit\?\.swapBtnEl/);
  assert.match(surfaceSource, /id: 'egd-focus-capsule'/);
  assert.match(surfaceSource, /function toggleCardFocusView\(/);
  assert.match(surfaceSource, /isFocusTitlebarDblClickEligible/);
  assert.match(surfaceSource, /installCardHeaderFullscreenToggle\(root, header\)/);
  assert.match(surfaceSource, /const humanTitle = typeof focusSwitcherCardTitle === 'function'/);
  assert.match(surfaceSource, /exitCardFullscreen\(card, \{ deskRevealCommit: true \}\)/);
  assert.match(surfaceSource, /SideDock\.sideDockCycleKeyDelta\(ev\)/);
  assert.match(surfaceSource, /onExitPresentFocus:/);
  assert.match(surfaceSource, /spawnOntologyMapCard\(\{\}\)/);
  assert.match(surfaceSource, /unifiedDebugOpen = true;\r?\n\s*if \(state\.railSearch\?\.open && typeof closeRailSearchPanel === 'function'\) closeRailSearchPanel\(\{ restoreFocus: false \}\);/);
  assert.match(surfaceSource, /pane === 'side-dock'/);
  assert.match(surfaceSource, /onFocusSplit:/);
  assert.doesNotMatch(surfaceSource, /egd-focus-split-toggle[\s\S]{0,120}innerHTML/);
});

test('EGDeskSideDock persists and safely restores pinnedCardIds, activeTabId, width, and collapsed across sessions', () => {
  const { win, doc, el, canvas } = miniDOM();
  let prefStore = null;

  const chat = el('div', { id: 'egd-chat-s1', class: 'egd-canvas-card egd-chat-card' });
  Object.assign(chat.style, { left: '10px', top: '20px', width: '400px', height: '500px', zIndex: '1' });
  canvas.appendChild(chat);

  const onto = el('div', { id: 'egd-onto-s1', class: 'egd-canvas-card egd-ontology-card' });
  onto.dataset.deskWindowKind = 'ontology';
  Object.assign(onto.style, { left: '500px', top: '20px', width: '600px', height: '500px', zIndex: '2' });
  canvas.appendChild(onto);

  const dock1 = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => prefStore,
    writePref: (_k, v) => { prefStore = v; },
  });
  dock1.pinCard(chat, { label: '대화', kind: 'chat' });
  dock1.pinCard(onto, { label: '기억 지도', kind: 'ontology' });
  dock1.setWidth(480);
  dock1.selectTab('egd-chat-s1');
  assert.equal(prefStore.width, 480);
  assert.equal(prefStore.collapsed, false);
  assert.deepEqual(prefStore.pinnedCardIds, ['egd-chat-s1', 'egd-onto-s1']);
  assert.equal(prefStore.activeTabId, 'egd-chat-s1');
  assert.deepEqual(prefStore.pinnedCards.map(c => c.kind), ['chat', 'ontology']);
  dock1.dispose();

  // Simulate restart where a deleted card ID is also in prefs -> restored silently without errors
  prefStore = { ...prefStore, pinnedCardIds: ['egd-deleted-99', 'egd-chat-s1', 'egd-onto-s1'], collapsed: true };
  const dock2 = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => prefStore,
    writePref: (_k, v) => { prefStore = v; },
  });
  const res = dock2.restoreSavedSession({
    resolveCard: (id) => doc.getElementById(id),
  });
  assert.equal(res.restored, 2);
  assert.deepEqual(res.restoredIds, ['egd-chat-s1', 'egd-onto-s1']);
  assert.equal(dock2.activeEntry().id, 'egd-chat-s1');
  assert.equal(dock2.getWidth(), 480);
  assert.equal(dock2.isCollapsed(), true);
  assert.deepEqual(prefStore.pinnedCardIds, ['egd-chat-s1', 'egd-onto-s1']);

  // Fresh profile with null prefs never throws
  const dock3 = SideDock.createSideDock({ window: win, document: doc, el, readPref: () => null });
  assert.deepEqual(dock3.restoreSavedSession({ resolveCard: () => null }), { restored: 0, restoredIds: [], pending: 0 });

  dock2.dispose();
  dock3.dispose();
});

test('EGDeskSideDock cold-restart hydration matches cards across changed DOM IDs and bounded async retries', async () => {
  const { win, doc, el, canvas } = miniDOM();
  let prefStore = null;

  // Session 1: pin Chat (id=egd-chat-112), Ontology (id=egd-onto-115), Memo (id=egd-memo-118, stable memoId)
  const chat1 = el('div', { id: 'egd-chat-112', class: 'egd-canvas-card egd-chat-card' });
  Object.assign(chat1.style, { left: '10px', top: '20px', width: '400px', height: '500px', zIndex: '1' });
  const onto1 = el('div', { id: 'egd-onto-115', class: 'egd-canvas-card egd-ontology-card' });
  onto1.dataset.deskWindowKind = 'ontology';
  Object.assign(onto1.style, { left: '500px', top: '20px', width: '600px', height: '500px', zIndex: '2' });
  const memo1 = el('div', { id: 'egd-memo-118', class: 'egd-canvas-card egd-memo-card' });
  memo1.dataset.deskWindowKind = 'memo';
  memo1._memoRecord = { id: 'memo-uuid-99', text: '중요 메모' };
  Object.assign(memo1.style, { left: '100px', top: '200px', width: '300px', height: '240px', zIndex: '3' });
  canvas.appendChild(chat1);
  canvas.appendChild(onto1);
  canvas.appendChild(memo1);

  const dock1 = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => prefStore,
    writePref: (_k, v) => { prefStore = v; },
  });
  dock1.pinCard(chat1, { label: '대화', kind: 'chat' });
  dock1.pinCard(onto1, { label: '기억 지도', kind: 'ontology' });
  dock1.pinCard(memo1, { label: '메모', kind: 'memo' });
  dock1.setWidth(460);
  dock1.selectTab('egd-onto-115');
  dock1.dispose();

  // Session 2: cold restart with NEW sequential DOM IDs; Chat mounts immediately, Ontology & Memo mount asynchronously
  const { win: win2, doc: doc2, el: el2, canvas: canvas2 } = miniDOM();
  const chat2 = el2('div', { id: 'egd-chat-1', class: 'egd-canvas-card egd-chat-card' });
  Object.assign(chat2.style, { left: '10px', top: '20px', width: '400px', height: '500px', zIndex: '1' });
  canvas2.appendChild(chat2);

  const dock2 = SideDock.createSideDock({
    window: win2,
    document: doc2,
    el: el2,
    readPref: () => prefStore,
    writePref: (_k, v) => { prefStore = v; },
  });

  const initial = dock2.restoreSavedSession({
    resolveCard: (id) => doc2.getElementById(id),
    listCards: () => canvas2.querySelectorAll('.egd-canvas-card'),
    retryDelaysMs: [25, 60],
  });
  assert.equal(initial.restored, 1);
  assert.equal(initial.pending, 2);
  assert.deepEqual(initial.restoredIds, ['egd-chat-1']);

  // Mount Ontology & Memo asynchronously before first retry fires
  const onto2 = el2('div', { id: 'egd-onto-2', class: 'egd-canvas-card egd-ontology-card' });
  onto2.dataset.deskWindowKind = 'ontology';
  Object.assign(onto2.style, { left: '500px', top: '20px', width: '600px', height: '500px', zIndex: '2' });
  const memo2 = el2('div', { id: 'egd-memo-3', class: 'egd-canvas-card egd-memo-card' });
  memo2.dataset.deskWindowKind = 'memo';
  memo2._memoRecord = { id: 'memo-uuid-99', text: '중요 메모' };
  Object.assign(memo2.style, { left: '100px', top: '200px', width: '300px', height: '240px', zIndex: '3' });
  canvas2.appendChild(onto2);
  canvas2.appendChild(memo2);

  await new Promise(r => setTimeout(r, 50));
  assert.equal(dock2.tabCount(), 3);
  assert.equal(dock2.getWidth(), 460);
  assert.equal(dock2.activeEntry().id, 'egd-onto-2', 'restores active Ontology tab despite changed DOM ID');
  assert.deepEqual(dock2.listEntries().map(e => e.id), ['egd-chat-1', 'egd-onto-2', 'egd-memo-3']);

  dock2.dispose();
});

test('EGDeskFocusStage createFocusCardSwitcher supports menu open, keyboard nav, Escape restore, and switching cards', () => {
  const { win, doc, el } = miniDOM();
  const selected = [];
  const escapeStates = [];
  const switcher = FocusStage.createFocusCardSwitcher({
    window: win,
    document: doc,
    el,
    listCards: () => [
      { id: 'card-a', title: '브라우저', kindLabel: '브라우저', current: true },
      { id: 'card-b', title: '기억 지도', kindLabel: '기억 지도', current: false },
    ],
    onSelectCard: (entry) => selected.push(entry.id),
    onEscapeLayerSync: (isOpen) => escapeStates.push(isOpen),
  });
  doc.documentElement.appendChild(switcher.buttonEl);
  doc.documentElement.appendChild(switcher.menuEl);

  assert.equal(switcher.buttonEl.hidden, true);
  switcher.sync({ visible: true, currentTitle: '브라우저', sideDockOffsetPx: 420 });
  assert.equal(switcher.buttonEl.hidden, false);
  assert.equal(switcher.buttonEl.style.right, 'calc(256px + 420px)');

  // Open menu
  switcher.buttonEl.dispatch('click');
  assert.equal(switcher.isOpen(), true);
  assert.equal(switcher.menuEl.hidden, false);
  assert.deepEqual(escapeStates, [true]);

  const items = switcher.menuEl.querySelectorAll('.egd-focus-switcher-item');
  assert.equal(items.length, 2);
  assert.equal(items[0].getAttribute('aria-current'), 'true');
  assert.equal(items[1].getAttribute('aria-current'), 'false');

  // Escape closes menu cleanly
  switcher.menuEl.dispatch('keydown', { key: 'Escape' });
  assert.equal(switcher.isOpen(), false);
  assert.equal(switcher.menuEl.hidden, true);
  assert.deepEqual(escapeStates, [true, false]);

  // Re-open & click card-b
  switcher.buttonEl.dispatch('click');
  switcher.menuEl.querySelectorAll('.egd-focus-switcher-item')[1].dispatch('click');
  assert.deepEqual(selected, ['card-b']);
  assert.equal(switcher.isOpen(), false);

  switcher.sync({ visible: false });
  assert.equal(switcher.buttonEl.hidden, true);
  switcher.dispose();
});

test('EGDeskSideDock actionable empty state (#egd-side-dock-empty) opens, triggers quick-pin actions, and closes cleanly', () => {
  const { win, doc, el, canvas } = miniDOM();
  const clicked = [];
  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    quickActions: [
      { id: 'chat', label: '채팅 고정', icon: 'chat', run: () => clicked.push('chat') },
      { id: 'memo', label: '메모 고정', icon: 'note', run: () => clicked.push('memo') },
      { id: 'ontology', label: '기억 지도 고정', icon: 'ontology', run: () => clicked.push('ontology') },
      { id: 'brief', label: '최신 브리프 보기', icon: 'brief', run: () => clicked.push('brief') },
    ],
  });

  assert.equal(dock.isVisible(), false);
  assert.equal(dock.isEmptyOpen(), false);
  assert.equal(dock.tabCount(), 0);

  // Open empty quick-pin panel
  assert.equal(dock.openEmpty(), true);
  assert.equal(dock.isVisible(), true);
  assert.equal(dock.isEmptyOpen(), true);
  assert.equal(dock.reservedWidth(), SideDock.SIDE_DOCK_DEFAULT_WIDTH);
  const emptyBox = doc.getElementById('egd-side-dock-empty');
  assert.ok(emptyBox && emptyBox.hidden === false);
  const quickBtns = emptyBox.querySelectorAll('.egd-side-dock-quick-btn');
  assert.equal(quickBtns.length, 4);
  quickBtns[0].dispatch('click');
  quickBtns[3].dispatch('click');
  assert.deepEqual(clicked, ['chat', 'brief']);

  // Pinning a card automatically exits empty state and updates tabCount
  const card = el('div', { id: 'egd-memo-q1', class: 'egd-canvas-card egd-memo-card' });
  Object.assign(card.style, { left: '10px', top: '20px', width: '320px', height: '260px', zIndex: '10' });
  canvas.appendChild(card);
  dock.pinCard(card, { label: '메모', kind: 'memo' });
  assert.equal(dock.isEmptyOpen(), false);
  assert.equal(dock.tabCount(), 1);
  assert.equal(emptyBox.hidden, true);

  // Unpinning returns to closed state; re-opening empty & closing with the same switch hides cleanly
  dock.unpinCard(card);
  assert.equal(dock.tabCount(), 0);
  assert.equal(dock.isVisible(), false);
  dock.toggleCollapsed();
  assert.equal(dock.isEmptyOpen(), true);
  assert.equal(dock.isVisible(), true);
  dock.toggleCollapsed();
  assert.equal(dock.isEmptyOpen(), false);
  assert.equal(dock.isVisible(), false);
  assert.equal(dock.reservedWidth(), 0);

  dock.dispose();
});

test('Phase 8: EGDeskSideDock left/right toggle updates root classes, CSS insets, splitter direction, and persists across restart', () => {
  const { doc, canvas, el } = miniDOM();
  const winListeners = new Map();
  const win = {
    innerWidth: 1440,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    fire(type, ev) { for (const fn of [...(winListeners.get(type) || [])]) fn(ev); },
  };
  let prefStore = null;
  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => prefStore,
    writePref: (_k, v) => { prefStore = v; },
  });

  const card = el('div', { id: 'egd-chat-side', class: 'egd-canvas-card egd-chat-card' });
  Object.assign(card.style, { left: '10px', top: '20px', width: '400px', height: '500px', zIndex: '1' });
  canvas.appendChild(card);

  dock.pinCard(card, { label: '대화', kind: 'chat' });
  assert.equal(dock.getSide(), 'right');
  assert.deepEqual(dock.reservedInsets(), { left: 0, right: 420 });
  assert.equal(doc.documentElement.classList.contains('egd-side-dock-left'), false);
  assert.equal(doc.documentElement.style.getPropertyValue('--egd-side-dock-left-offset'), '0px');
  assert.equal(doc.documentElement.style.getPropertyValue('--egd-side-dock-right-offset'), '420px');

  // Click 1-click flip-side button -> switches to left side
  const flipBtn = doc.getElementById('egd-side-dock').querySelector('[data-testid="side-dock-flip-side"]');
  assert.ok(flipBtn, 'flip-side button must exist in Side-Dock header');
  flipBtn.dispatch('click');
  assert.equal(dock.getSide(), 'left');
  assert.equal(flipBtn.textContent.trim(), '오른쪽으로 옮기기', 'the button says where the panel goes next');
  assert.deepEqual(dock.reservedInsets(), { left: 420, right: 0 });
  assert.equal(doc.documentElement.classList.contains('egd-side-dock-left'), true);
  assert.equal(doc.getElementById('egd-side-dock').dataset.side, 'left');
  assert.equal(doc.documentElement.style.getPropertyValue('--egd-side-dock-left-offset'), '420px');
  assert.equal(doc.documentElement.style.getPropertyValue('--egd-side-dock-right-offset'), '0px');
  assert.equal(prefStore.side, 'left');

  // On left side, dragging splitter RIGHT widens the panel, and ArrowRight widens
  const splitter = doc.getElementById('egd-side-dock').querySelector('[data-testid="side-dock-splitter"]');
  splitter.dispatch('mousedown', { button: 0, clientX: 420 });
  win.fire('mousemove', { clientX: 480 });
  assert.equal(dock.reservedWidth(), 480);
  assert.deepEqual(dock.reservedInsets(), { left: 480, right: 0 });
  win.fire('mouseup', {});
  splitter.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(dock.reservedWidth(), 504);
  splitter.dispatch('keydown', { key: 'ArrowLeft' });
  assert.equal(dock.reservedWidth(), 480);

  dock.dispose();

  // Restart restores saved left side + width cleanly
  const dock2 = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => prefStore,
    writePref: (_k, v) => { prefStore = v; },
  });
  dock2.restoreSavedSession({ resolveCard: (id) => doc.getElementById(id) });
  assert.equal(dock2.getSide(), 'left');
  assert.deepEqual(dock2.reservedInsets(), { left: 480, right: 0 });
  assert.equal(doc.documentElement.classList.contains('egd-side-dock-left'), true);
  dock2.dispose();
});

test('Phase 8: EGDeskFocusStage 2-Pane Split View pure framing and interactive controls', () => {
  assert.equal(FocusStage.clampFocusSplitRatio(0.1), FocusStage.FOCUS_SPLIT_MIN_RATIO);
  assert.equal(FocusStage.clampFocusSplitRatio(0.9), FocusStage.FOCUS_SPLIT_MAX_RATIO);
  assert.equal(FocusStage.clampFocusSplitRatio('bad'), FocusStage.FOCUS_SPLIT_DEFAULT_RATIO);

  // Full 1440x900 2-pane split at 50/50 with 8px divider
  const frames = FocusStage.computeCrispFocusSplitFrames(
    { x: 200, y: 100 },
    { left: 0, top: 0, width: 1440, height: 900 },
    0.5,
    8
  );
  assert.equal(frames.camera.zoom, 1);
  assert.deepEqual(frames.camera.pan, { x: -200, y: -100 });
  assert.deepEqual(frames.primary, { x: 200, y: 100, width: 716, height: 900 });
  assert.deepEqual(frames.secondary, { x: 200 + 716 + 8, y: 100, width: 716, height: 900 });
  assert.deepEqual(frames.divider, { left: 716, top: 0, width: 8, height: 900 });

  // 3-pane workbench with Left Side-Dock (420px inset): safeRect starts at left=420, width=1020
  const leftDockFrames = FocusStage.computeCrispFocusSplitFrames(
    { x: 300, y: 50 },
    { left: 420, top: 0, width: 1020, height: 900 },
    0.5,
    8
  );
  assert.equal(leftDockFrames.camera.zoom, 1);
  assert.equal(leftDockFrames.camera.pan.x + leftDockFrames.primary.x, 420, 'primary left aligns to left Side-Dock edge');
  assert.equal(leftDockFrames.divider.left, 420 + leftDockFrames.primary.width);

  // Interactive controls: menu open, keyboard nav, Escape focus restore, pick companion, divider drag/keys/dblclick, close split
  const { doc, el } = miniDOM();
  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    fire(type, ev) { for (const fn of [...(winListeners.get(type) || [])]) fn(ev); },
  };
  const picked = [];
  let closedCount = 0;
  const ratios = [];
  const escapeStates = [];
  const split = FocusStage.createFocusSplitControls({
    window: win,
    document: doc,
    el,
    listCandidates: () => [
      { id: 'card-memo', title: '회의 메모', kindLabel: '메모' },
      { id: 'card-onto', title: '기억 지도', kindLabel: '기억 지도' },
    ],
    onPickSplit: (entry) => picked.push(entry.id),
    onCloseSplit: () => { closedCount += 1; },
    onRatioChange: (r) => ratios.push(r),
    onEscapeLayerSync: (open) => escapeStates.push(open),
  });
  doc.documentElement.appendChild(split.buttonEl);
  doc.documentElement.appendChild(split.menuEl);
  doc.documentElement.appendChild(split.dividerEl);

  split.sync({ visible: true, isSplit: false, rightOffsetPx: 420 });
  assert.equal(split.buttonEl.hidden, false);
  assert.equal(split.buttonEl.textContent, FocusStage.FOCUS_STAGE_TEXT.splitOpenLabel);
  assert.equal(split.buttonEl.style.right, 'calc(432px + 420px)');
  assert.equal(split.dividerEl.hidden, true);

  // Click "+ 분할 보기" opens menu and focuses first candidate
  split.buttonEl.dispatch('click');
  assert.equal(split.isMenuOpen(), true);
  assert.equal(split.menuEl.hidden, false);
  assert.deepEqual(escapeStates, [true]);
  const items = split.menuEl.querySelectorAll('.egd-focus-switcher-item');
  assert.equal(items.length, 2);

  // Escape closes menu and restores focus to toggle button
  split.menuEl.dispatch('keydown', { key: 'Escape' });
  assert.equal(split.isMenuOpen(), false);
  assert.equal(doc.activeElement, split.buttonEl);
  assert.deepEqual(escapeStates, [true, false]);

  // Re-open & pick second candidate
  split.buttonEl.dispatch('click');
  split.menuEl.querySelectorAll('.egd-focus-switcher-item')[1].dispatch('click');
  assert.deepEqual(picked, ['card-onto']);
  assert.equal(split.isMenuOpen(), false);

  // Enter active split state -> button flips to "분할 닫기" and divider appears
  split.sync({
    visible: true,
    isSplit: true,
    splitRatio: 0.5,
    dividerRect: { left: 716, top: 0, width: 8, height: 900 },
    safeRect: { left: 0, top: 0, width: 1440, height: 900 },
    rightOffsetPx: 0,
  });
  assert.equal(split.buttonEl.textContent, FocusStage.FOCUS_STAGE_TEXT.splitCloseLabel);
  assert.equal(split.buttonEl.getAttribute('aria-pressed'), 'true');
  assert.equal(split.dividerEl.hidden, false);

  // Divider mouse drag, keyboard resize, and double-click reset to 0.5
  split.dividerEl.dispatch('mousedown', { button: 0, clientX: 716 });
  assert.equal(split.dividerEl.dataset.resizing, 'true');
  win.fire('mousemove', { clientX: 860 });
  assert.ok(ratios.at(-1) > 0.55);
  win.fire('mouseup', {});
  assert.equal(split.dividerEl.dataset.resizing, undefined);

  split.dividerEl.dispatch('keydown', { key: 'ArrowLeft' });
  assert.ok(ratios.at(-1) < ratios.at(-2));
  split.dividerEl.dispatch('dblclick', {});
  assert.equal(ratios.at(-1), 0.5);

  // Clicking "분할 닫기" triggers onCloseSplit
  split.buttonEl.dispatch('click');
  assert.equal(closedCount, 1);

  split.dispose();
});

test('Phase 9: Focus Split Swap button + Left Side-Dock 1024x768 clamping (zero overflow)', () => {
  // 1024x768 with Left Side-Dock at 420px -> safeRect width 604px, starts at x=420
  const compactLeft = FocusStage.computeCrispFocusSplitFrames(
    { x: 120, y: 40 },
    { left: 420, top: 0, width: 604, height: 768 },
    0.5,
    8
  );
  assert.equal(compactLeft.camera.zoom, 1);
  assert.equal(compactLeft.camera.pan.x + compactLeft.primary.x, 420);
  assert.equal(compactLeft.primary.width + compactLeft.divider.width + compactLeft.secondary.width, 604);
  assert.equal(compactLeft.divider.left, 420 + compactLeft.primary.width);

  // 1024x768 with max 50% (512px) Left Side-Dock -> safeRect width 512px, exact fit zero overflow
  const extremeLeft = FocusStage.computeCrispFocusSplitFrames(
    { x: 100, y: 20 },
    { left: 512, top: 0, width: 512, height: 768 },
    0.5,
    8
  );
  assert.equal(extremeLeft.primary.width + extremeLeft.divider.width + extremeLeft.secondary.width, 512);
  assert.equal(extremeLeft.primary.width, 252);
  assert.equal(extremeLeft.secondary.width, 252);
  assert.equal(extremeLeft.divider.left, 512 + 252);

  // Swap button visibility, right-offset shift, and callback
  const { doc, el } = miniDOM();
  let swaps = 0;
  const split = FocusStage.createFocusSplitControls({
    window: { addEventListener() {}, removeEventListener() {} },
    document: doc,
    el,
    onSwapSplit: () => { swaps += 1; },
  });
  doc.documentElement.appendChild(split.swapBtnEl);
  doc.documentElement.appendChild(split.buttonEl);

  assert.equal(split.swapBtnEl.hidden, true);
  split.sync({ visible: true, isSplit: false, rightOffsetPx: 420 });
  assert.equal(split.swapBtnEl.hidden, true, 'swap button hidden before split activates');

  // Right Side-Dock open -> shifts left by rightOffsetPx
  split.sync({
    visible: true,
    isSplit: true,
    splitRatio: 0.5,
    dividerRect: { left: 500, top: 0, width: 8, height: 768 },
    safeRect: { left: 0, top: 0, width: 1020, height: 768 },
    rightOffsetPx: 420,
  });
  assert.equal(split.swapBtnEl.hidden, false);
  assert.equal(split.swapBtnEl.dataset.testid, 'focus-split-swap');
  assert.equal(split.swapBtnEl.style.right, 'calc(532px + 420px)');

  // Left Side-Dock open -> rightOffsetPx = 0
  split.sync({
    visible: true,
    isSplit: true,
    splitRatio: 0.5,
    dividerRect: { left: 718, top: 0, width: 8, height: 768 },
    safeRect: { left: 420, top: 0, width: 604, height: 768 },
    rightOffsetPx: 0,
  });
  assert.equal(split.swapBtnEl.style.right, 'calc(532px + 0px)');
  split.swapBtnEl.dispatch('click');
  assert.equal(swaps, 1);

  split.dispose();
  assert.equal(doc.getElementById('egd-focus-split-swap'), null);
});

test('Phase 10: Focus Split active-pane tracking, IME/macOS-safe Alt+1/Alt+2 key target, and focusBestElementInCard', () => {
  // Alt+1 / Alt+2 including macOS Option+1 ('¡') / Option+2 ('™') via ev.code
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: true, code: 'Digit1', key: '¡' }), 'primary');
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: true, code: 'Digit2', key: '™' }), 'secondary');
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: true, key: '1' }), 'primary');
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: true, key: '2' }), 'secondary');
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: true, metaKey: true, code: 'Digit1' }), null);
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: true, isComposing: true, code: 'Digit1' }), null);
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: true, keyCode: 229, code: 'Digit2' }), null);
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: false, code: 'Digit1' }), null);

  const { doc, canvas, el } = miniDOM();
  const primaryCard = el('div', { id: 'card-p10-1', class: 'egd-canvas-card egd-card-focus-framed' });
  const secondaryCard = el('div', { id: 'card-p10-2', class: 'egd-canvas-card egd-card-focus-split-secondary' });
  const chatInput = el('textarea', { class: 'egd-codex-input' });
  secondaryCard.appendChild(chatInput);
  canvas.appendChild(primaryCard);
  canvas.appendChild(secondaryCard);

  // Sync active pane attribute cleanly
  FocusStage.syncFocusSplitActivePane(primaryCard, secondaryCard, 'primary');
  assert.equal(primaryCard.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), 'true');
  assert.equal(secondaryCard.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null);

  FocusStage.syncFocusSplitActivePane(primaryCard, secondaryCard, 'secondary');
  assert.equal(primaryCard.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null);
  assert.equal(secondaryCard.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), 'true');

  // focusBestElementInCard focuses preferred editor inside secondary card
  assert.equal(FocusStage.focusBestElementInCard(secondaryCard), true);
  assert.equal(doc.activeElement, chatInput);

  // Clearing removes attribute from both panes
  FocusStage.syncFocusSplitActivePane(primaryCard, secondaryCard, null);
  assert.equal(primaryCard.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null);
  assert.equal(secondaryCard.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null);
});

// Exercise the registered capture listener, not just the two shortcut resolvers.
function splitShortcutFixture(os) {
  const { doc, canvas, el } = miniDOM();
  const win = Object.assign(el('window'), { innerWidth: 1440, innerHeight: 900 });
  const dock = SideDock.createSideDock({ window: win, document: doc, el });
  const card = id => {
    const input = el('textarea', { id: `${id}-edit`, class: 'egd-codex-input' });
    const node = el('section', { id }, input);
    node.contains = target => target === input || target === node;
    return node;
  };
  const primary = canvas.appendChild(card('primary'));
  const secondary = canvas.appendChild(card('secondary'));
  for (const id of ['a', 'b', 'c']) dock.mountCustomTab({ id, node: card(id) });
  const state = { cardFullscreen: { mode: 'focus', cardId: primary.id } };
  const section = (start, end) => {
    const a = surfaceSource.indexOf(start), b = surfaceSource.indexOf(end, a + 1);
    assert.ok(a >= 0 && b > a, start);
    return surfaceSource.slice(a, b);
  };
  const env = {
    window: win, document: doc, state, FocusStage, SideDock, sideDockInstance: dock,
    deskSideDock: () => dock, servicesRef: () => ({ appinfo: { OS: os } }),
    getCardRect: () => ({}), applyCardRect() {}, syncCardFullscreenLayout() {}, setActiveEntity() {}, syncSideDockTriggers() {},
  };
  new Function(...Object.keys(env), [
    section('  function enterFocusSplit(', '  function swapFocusSplit('),
    section('  function setFocusSplitActivePane(', '  function ensureFocusSplitControls('),
    section('  function toggleSideDockFromUserAction(', '  state.sideDock = {'),
    section('  state.focusSplit = {', '  // ============ Visual Brief v2 Surface Host'),
  ].join('\n'))(...Object.values(env));
  assert.equal(state.focusSplit.enter(secondary), true);
  const focus = id => {
    const target = doc.getElementById(`${id}-edit`);
    target.focus();
    win.dispatch('focusin', { target });
    assert.equal(state.focusSplit.getState().activePane, id);
  };
  const press = fields => {
    let prevented = 0, stopped = 0;
    win.dispatch('keydown', { target: doc.activeElement, ...fields,
      preventDefault() { this.defaultPrevented = true; prevented++; }, stopPropagation() { stopped++; } });
    return [state.focusSplit.getState().activePane, doc.activeElement.id, dock.activeEntry().id, dock.isVisible(), prevented, stopped];
  };
  return { focus, press, dispose() { state.focusSplit.exit(); dock.dispose(); } };
}

for (const [label, key, expected, os = 'Darwin'] of [
  ['primary', { altKey: true, key: '1', code: 'Digit1' }, ['primary', 'primary-edit', 'c', true]],
  ['secondary', { altKey: true, key: '™', code: 'Digit2' }, ['secondary', 'secondary-edit', 'c', true]],
  ['dock', { altKey: true, key: '3', code: 'Digit3' }, ['side-dock', 'c-edit', 'c', true]],
  ['previous tab', { altKey: true, key: '[', code: 'BracketLeft' }, ['primary', 'primary-edit', 'b', true]],
  ['next tab', { altKey: true, key: '‘', code: 'BracketRight' }, ['primary', 'primary-edit', 'a', true]],
  ['toggle Mac', { metaKey: true, shiftKey: true, key: '|', code: 'Backslash' }, ['primary', 'primary-edit', 'c', false]],
  ['toggle PC', { ctrlKey: true, shiftKey: true, key: '|', code: 'Backslash' }, ['primary', 'primary-edit', 'c', false], 'WINNT'],
]) {
  for (const ime of [{ which: 229 }, { key: 'Process' }]) {
    test(`Registered split shortcut preserves IME focus and consumption: ${label}, ${ime.key || 'which=229'}`, t => {
      const fixture = splitShortcutFixture(os);
      t.after(() => fixture.dispose());
      const start = label === 'primary' ? 'secondary' : 'primary';
      fixture.focus(start);
      const unchanged = [start, `${start}-edit`, 'c', true, 0, 0];
      for (const text of ['e', 'ㄷ', '한']) assert.deepEqual(fixture.press({ key: text, code: 'KeyE' }), unchanged);
      for (const marker of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }, ime]) {
        assert.deepEqual(fixture.press({ ...key, ...marker }), unchanged, JSON.stringify(marker));
      }
      assert.deepEqual(fixture.press(key), [...expected, 1, 1]);
      assert.deepEqual(fixture.press({ ...key, repeat: true }), [...expected, 0, 0]);
      if (label.startsWith('toggle')) {
        assert.deepEqual(fixture.press({ ...key, ...ime }), [...expected, 0, 0]);
        assert.deepEqual(fixture.press(key), ['primary', 'primary-edit', 'c', true, 1, 1]);
      }
    });
  }
}

test('Phase 11 Studio Craft: unified #egd-focus-capsule clears child inline right offsets & Side-Dock actions stay icon-only', () => {
  const { doc, el } = miniDOM();
  const capsule = el('div', { id: FocusStage.FOCUS_CAPSULE_ID, class: 'egd-focus-capsule' });
  doc.documentElement.appendChild(capsule);

  const switcher = FocusStage.createFocusCardSwitcher({
    window: { addEventListener() {}, removeEventListener() {} },
    document: doc,
    el,
    listCards: () => [{ id: 'c1', title: '브라우저', current: true }],
  });
  const split = FocusStage.createFocusSplitControls({
    window: { addEventListener() {}, removeEventListener() {} },
    document: doc,
    el,
  });
  capsule.appendChild(split.swapBtnEl);
  capsule.appendChild(split.buttonEl);
  capsule.appendChild(switcher.buttonEl);
  doc.documentElement.appendChild(switcher.menuEl);
  doc.documentElement.appendChild(split.menuEl);

  switcher.sync({ visible: true, currentTitle: '브라우저', sideDockOffsetPx: 420 });
  split.sync({
    visible: true,
    isSplit: true,
    splitRatio: 0.5,
    dividerRect: { left: 500, top: 0, width: 8, height: 900 },
    safeRect: { left: 0, top: 0, width: 1020, height: 900 },
    rightOffsetPx: 420,
  });

  // Inside #egd-focus-capsule: flex container owns positioning -> children have empty inline right!
  assert.equal(switcher.buttonEl.style.right, '');
  assert.equal(split.buttonEl.style.right, '');
  assert.equal(split.swapBtnEl.style.right, '');
  // Popover menus stay cleanly aligned to right edge + Side-Dock offset
  assert.equal(switcher.menuEl.style.right, 'calc(18px + 420px)');
  assert.equal(split.menuEl.style.right, 'calc(18px + 420px)');

  // Side-Dock header: opening and closing is the top bar's button and its shortcut, so there is no second one here.
  const dock = SideDock.createSideDock({ window: { innerWidth: 1440, addEventListener() {}, removeEventListener() {} }, document: doc, el });
  dock.openEmpty();
  const unpin = doc.getElementById('egd-side-dock').querySelector('[data-testid="side-dock-unpin"]');
  const flip = doc.getElementById('egd-side-dock').querySelector('[data-testid="side-dock-flip-side"]');
  assert.ok(unpin && flip);
  assert.equal(doc.getElementById('egd-side-dock').querySelector('[data-testid="side-dock-collapse"]'), null);
  assert.equal(flip.textContent.trim(), '왼쪽으로 옮기기', 'its picture was the one of the button above it');
  assert.equal(flip.getAttribute('aria-label'), '왼쪽으로 옮기기', 'what is read out is what is seen');
  assert.equal(flip.getAttribute('title'), '사이드 패널을 왼쪽으로 옮깁니다');
  assert.equal(unpin.textContent.trim(), '', 'unpin action stays icon-only with tooltip/aria-label');
  assert.ok(unpin.getAttribute('aria-label'));

  switcher.dispose();
  split.dispose();
  dock.dispose();
});

test('Phase 13: isFocusTitlebarDblClickEligible and Alt+1/Alt+2/Alt+3 Side-Dock workbench routing', () => {
  const { canvas, el } = miniDOM();
  const card = el('div', { id: 'card-p13-1', class: 'egd-canvas-card' });
  const header = el('div', { class: 'egd-card-header' });
  const titleSpan = el('span', { class: 'egd-desk-window-title' }, '문서');
  const closeBtn = el('button', { class: 'egd-card-dot' });
  const renameInput = el('input', { class: 'egd-desk-window-title-input' });
  const noDragEl = el('span', { data: { noWindowDrag: 'true' } });
  const omniboxEl = el('div', { class: 'egd-card-omnibox' });
  const gadgetEl = el('div', { class: 'egd-resource-gadget' });
  header.appendChild(titleSpan);
  header.appendChild(closeBtn);
  header.appendChild(renameInput);
  header.appendChild(noDragEl);
  header.appendChild(omniboxEl);
  header.appendChild(gadgetEl);
  card.appendChild(header);
  canvas.appendChild(card);

  // Add simple closest() helper to mock nodes for predicate test
  const attachClosest = (node, blocked) => {
    node.closest = () => (blocked ? node : null);
  };
  attachClosest(header, false);
  attachClosest(titleSpan, false);
  attachClosest(closeBtn, true);
  attachClosest(renameInput, true);
  attachClosest(noDragEl, true);
  attachClosest(omniboxEl, true);
  attachClosest(gadgetEl, true);

  assert.equal(FocusStage.isFocusTitlebarDblClickEligible(header, card), true);
  assert.equal(FocusStage.isFocusTitlebarDblClickEligible(titleSpan, card), true);
  assert.equal(FocusStage.isFocusTitlebarDblClickEligible(closeBtn, card), false);
  assert.equal(FocusStage.isFocusTitlebarDblClickEligible(renameInput, card), false);
  assert.equal(FocusStage.isFocusTitlebarDblClickEligible(noDragEl, card), false);
  assert.equal(FocusStage.isFocusTitlebarDblClickEligible(omniboxEl, card), false);
  assert.equal(FocusStage.isFocusTitlebarDblClickEligible(gadgetEl, card), false);

  // Pinned Side-Dock card and Board Region are never eligible
  card.classList.add('egd-side-dock-card');
  assert.equal(FocusStage.isFocusTitlebarDblClickEligible(header, card), false);
  card.classList.remove('egd-side-dock-card');
  card.dataset.sideDockPinned = 'true';
  assert.equal(FocusStage.isFocusTitlebarDblClickEligible(header, card), false);
  delete card.dataset.sideDockPinned;
  card.classList.add('egd-board-region');
  assert.equal(FocusStage.isFocusTitlebarDblClickEligible(header, card), false);

  // Alt+3 (including macOS Option+3 '£' via Digit3) routes cleanly to 'side-dock'
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: true, code: 'Digit3', key: '£' }), 'side-dock');
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: true, key: '3' }), 'side-dock');
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: true, isComposing: true, code: 'Digit3' }), null);

  // syncFocusSplitActivePane tracks primary / secondary / side-dock cleanly
  const primary = el('div', { id: 'p13-p' });
  const secondary = el('div', { id: 'p13-s' });
  const sideDockPanel = el('aside', { id: 'egd-side-dock' });
  FocusStage.syncFocusSplitActivePane(primary, secondary, 'side-dock', sideDockPanel);
  assert.equal(primary.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null);
  assert.equal(secondary.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null);
  assert.equal(sideDockPanel.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), 'true');

  FocusStage.syncFocusSplitActivePane(primary, secondary, 'primary', sideDockPanel);
  assert.equal(primary.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), 'true');
  assert.equal(sideDockPanel.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null);
});

test('Phase 14: Cmd+K rail search displays real Browser/File/Memo titles (still searchable by kind) and header dblclick toggles 1x Focus', () => {
  const extractFn = (src, name) => {
    const start = src.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, `expected function ${name}`);
    let depth = 0;
    let i = src.indexOf('{', src.indexOf(')', start));
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') {
        depth--;
        if (depth === 0) return src.slice(start, i + 1);
      }
    }
    throw new Error(`unclosed function ${name}`);
  };

  const { doc, canvas, el } = miniDOM();
  const browser1 = el('div', { id: 'egd-browser-1', class: 'egd-canvas-card egd-browser-card' },
    el('div', { class: 'egd-card-page-title' }, 'The Internet'),
    Object.assign(el('input', { class: 'egd-card-url' }), { value: 'https://the-internet.herokuapp.com/' }),
  );
  const browser2 = el('div', { id: 'egd-browser-2', class: 'egd-canvas-card egd-browser-card' },
    Object.assign(el('input', { class: 'egd-card-url' }), { value: 'https://example.com/docs' }),
  );
  const fileCard = el('div', { id: 'egd-file-1', class: 'egd-canvas-card egd-file-card' },
    el('button', { class: 'egdesk-file-tab is-active', 'aria-selected': 'true' }, 'app.js ×'),
  );
  fileCard._fileRecord = { path: '/tmp/demo-workspace/app.js', root: { name: 'demo-workspace', displayPath: '/tmp/demo-workspace' } };
  const memoCard = el('div', { id: 'egd-memo-1', class: 'egd-canvas-card egd-memo-card' },
    el('strong', { class: 'egd-memo-title' }, '메모'),
  );
  memoCard._memoRecord = { text: '# Sprint 14 체크리스트\n상세 내용' };
  canvas.appendChild(browser1);
  canvas.appendChild(browser2);
  canvas.appendChild(fileCard);
  canvas.appendChild(memoCard);

  doc.querySelectorAll = (sel) => doc.documentElement.querySelectorAll(sel);
  const compiledSearch = new Function(
    'document', 'state', 'SurfaceState', 'railSearchMatches',
    [
      extractFn(surfaceSource, 'cardLabelForViewportRail'),
      extractFn(surfaceSource, 'cardSubtitleForRailSearch'),
      extractFn(surfaceSource, 'railSearchUrlTitle'),
      extractFn(surfaceSource, 'focusSwitcherCardTitle'),
      extractFn(surfaceSource, 'buildRailSearchCardResults'),
      'return { buildRailSearchCardResults };',
    ].join('\n'),
  )(
    doc,
    { activeEntityId: 'egd-browser-1', boards: { projections: {} }, codex: {} },
    { railSearchSectionLabel: () => '열린 카드' },
    (q, fields) => !q || fields.some(f => String(f || '').toLowerCase().includes(String(q).toLowerCase())),
  );

  const all = compiledSearch.buildRailSearchCardResults('');
  assert.deepEqual(all.map(r => r.title), ['The Internet', 'example.com/docs', 'app.js', '메모 · Sprint 14 체크리스트']);

  assert.deepEqual(compiledSearch.buildRailSearchCardResults('상세').map(r => r.key), ['card:egd-memo-1'], 'a memo is found by any of its lines');

  // Searching Korean kind name "브라우저" still matches both Browser cards even with real page titles!
  const browsers = compiledSearch.buildRailSearchCardResults('브라우저');
  assert.deepEqual(browsers.map(r => r.title), ['The Internet', 'example.com/docs']);

  // Header dblclick invokes toggleCardFocusView on quiet header, ignores blocked targets & pinned cards
  const focused = [];
  const toggled = [];
  const compiledDbl = new Function(
    'FocusStage', 'sideDockInstance', 'focusCanvasCard', 'toggleCardFocusView', 'toggleCardFullscreen',
    `${extractFn(surfaceSource, 'installCardHeaderFullscreenToggle')}\nreturn installCardHeaderFullscreenToggle;`,
  )(
    FocusStage,
    { isPinned: (c) => c.dataset?.sideDockPinned === 'true' },
    (c) => focused.push(c.id),
    (c) => toggled.push(c.id),
    () => { throw new Error('should prefer toggleCardFocusView over maximized toggleCardFullscreen'); },
  );

  const header = el('div', { class: 'egd-card-header egd-desk-window-header' });
  header.closest = () => null;
  const omnibox = el('div', { class: 'egd-card-omnibox' });
  omnibox.closest = () => omnibox;
  header.appendChild(omnibox);
  browser1.appendChild(header);
  compiledDbl(browser1, header);

  header.dispatch('dblclick', { button: 0, target: header });
  assert.deepEqual(toggled, ['egd-browser-1']);
  assert.deepEqual(focused, ['egd-browser-1']);

  // Double-clicking inside URL omnibox does NOT toggle Focus Mode
  header.dispatch('dblclick', { button: 0, target: omnibox });
  assert.deepEqual(toggled, ['egd-browser-1']);

  // Double-clicking a Side-Dock pinned card does NOT toggle Focus Mode
  browser1.dataset.sideDockPinned = 'true';
  header.dispatch('dblclick', { button: 0, target: header });
  assert.deepEqual(toggled, ['egd-browser-1']);
});

test('Phase 15: header dblclick toggles 1x Focus ON then OFF cleanly (deskRevealCommit) and rail-search Escape/drawer auto-close', () => {
  const extractFn = (src, name) => {
    const start = src.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, `expected function ${name}`);
    let depth = 0;
    let i = src.indexOf('{', src.indexOf(')', start));
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') {
        depth--;
        if (depth === 0) return src.slice(start, i + 1);
      }
    }
    throw new Error(`unclosed function ${name}`);
  };

  // 1. Toggle ON -> Toggle OFF via toggleCardFocusView passes deskRevealCommit: true
  const { doc, canvas, el } = miniDOM();
  const card = el('div', { id: 'egd-browser-p15', class: 'egd-canvas-card egd-browser-card' });
  const header = el('div', { class: 'egd-card-header egd-desk-window-header' });
  header.closest = () => null;
  card.appendChild(header);
  canvas.appendChild(card);

  const st = { cardFullscreen: null };
  const exitCalls = [];
  const api = new Function(
    'state', 'FocusStage', 'sideDockInstance', 'focusCanvasCard', 'enterCardFocusView', 'exitCardFullscreen',
    [
      extractFn(surfaceSource, 'isCardFullscreen'),
      extractFn(surfaceSource, 'isCardFocusView'),
      extractFn(surfaceSource, 'toggleCardFocusView'),
      extractFn(surfaceSource, 'installCardHeaderFullscreenToggle'),
      'return { installCardHeaderFullscreenToggle };',
    ].join('\n'),
  )(
    st,
    FocusStage,
    { isPinned: () => false },
    () => {},
    (c) => { st.cardFullscreen = { cardId: c.id, mode: 'focus' }; return true; },
    (c, opts) => { exitCalls.push({ cardId: c?.id || null, opts }); st.cardFullscreen = null; return true; },
  );

  api.installCardHeaderFullscreenToggle(card, header);
  // 1st dblclick -> enters 1x Focus Mode
  header.dispatch('dblclick', { button: 0, target: header });
  assert.equal(st.cardFullscreen?.mode, 'focus');
  assert.equal(st.cardFullscreen?.cardId, 'egd-browser-p15');
  // 2nd dblclick -> exits 1x Focus Mode immediately with deskRevealCommit: true
  header.dispatch('dblclick', { button: 0, target: header });
  assert.equal(st.cardFullscreen, null);
  assert.equal(exitCalls.length, 1);
  assert.equal(exitCalls[0].opts?.deskRevealCommit, true);

  // 2. Rail-search focuses input on open and closes on window Escape even when focus moved out of input
  const winListeners = new Map();
  const win = {
    innerWidth: 1440,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    fire(type, ev) { for (const fn of [...(winListeners.get(type) || [])]) fn(ev); },
  };
  const searchWrap = el('div', { class: 'egd-rail-search' });
  const searchInput = el('input', { class: 'egd-rail-search-input' });
  searchWrap.appendChild(searchInput);
  doc.documentElement.appendChild(searchWrap);
  doc.querySelector = (sel) => doc.documentElement.querySelector(sel);

  const rsState = { railSearch: { open: false, query: '', previousFocus: null }, agenda: { switcherOpen: false } };
  const rsApi = new Function(
    'window', 'document', 'el', 'state', 'renderRailSearchPanel',
    [
      extractFn(surfaceSource, 'closeRailSearchPanel'),
      extractFn(surfaceSource, 'openRailSearchPanel'),
      'return { openRailSearchPanel, closeRailSearchPanel };',
    ].join('\n'),
  )(win, doc, el, rsState, () => {});

  rsApi.openRailSearchPanel();
  assert.equal(rsState.railSearch.open, true);
  assert.equal(doc.activeElement, searchInput, 'opening rail search focuses search input');
  assert.ok(doc.getElementById('egd-rail-search-results'));

  // Move focus outside input and dispatch Escape -> panel closes cleanly!
  doc.activeElement = doc.documentElement;
  let prevented = false;
  win.fire('keydown', {
    key: 'Escape',
    target: { closest: () => null },
    preventDefault() { prevented = true; },
    stopPropagation() {},
  });
  assert.equal(prevented, true);
  assert.equal(rsState.railSearch.open, false);
  assert.equal(doc.getElementById('egd-rail-search-results'), null);
});

test('Phase 16: Side-Dock inline tab unpin × + middle-click unpin without tab-switch, and Focus Split popover viewport clamp', () => {
  const { doc, canvas, el } = miniDOM();
  const win = { innerWidth: 1024, innerHeight: 768, addEventListener() {}, removeEventListener() {} };
  const dock = SideDock.createSideDock({ window: win, document: doc, el });

  const chatCard = el('div', { id: 'egd-chat-p16', class: 'egd-canvas-card egd-chat-card' });
  Object.assign(chatCard.style, { left: '140px', top: '90px', width: '400px', height: '540px', zIndex: '10' });
  const memoCard = el('div', { id: 'egd-memo-p16', class: 'egd-canvas-card egd-memo-card' });
  Object.assign(memoCard.style, { left: '620px', top: '120px', width: '320px', height: '280px', zIndex: '11' });
  canvas.appendChild(chatCard);
  canvas.appendChild(memoCard);

  dock.pinCard(chatCard, { label: '대화', kind: 'chat' });
  dock.pinCard(memoCard, { label: '메모', kind: 'memo' });
  // Active tab is memoCard; chatCard is inactive
  assert.equal(dock.activeEntry().id, 'egd-memo-p16');

  // 1. Clicking inline × on inactive chatCard tab unpins chatCard cleanly to exact canvas rect WITHOUT switching away from memoCard!
  const closeBtns = doc.getElementById('egd-side-dock').querySelectorAll('[data-testid="side-dock-tab-close"]');
  assert.equal(closeBtns.length, 2);
  assert.equal(closeBtns[0].getAttribute('aria-label'), SideDock.SIDE_DOCK_TEXT.tabUnpinTitle);
  closeBtns[0].dispatch('click');
  assert.equal(dock.isPinned(chatCard), false);
  assert.equal(chatCard.parentNode, canvas);
  assert.equal(chatCard.style.left, '140px');
  assert.equal(chatCard.style.top, '90px');
  assert.equal(dock.activeEntry().id, 'egd-memo-p16', 'active tab stays memoCard without flickering');

  // 2. Middle-clicking (auxclick button 1) memoCard tab unpins memoCard cleanly back to canvas
  const remainingTabs = doc.getElementById('egd-side-dock').querySelectorAll('[role="tab"]');
  assert.equal(remainingTabs.length, 1);
  remainingTabs[0].dispatch('auxclick', { button: 1 });
  assert.equal(dock.isPinned(memoCard), false);
  assert.equal(memoCard.parentNode, canvas);
  assert.equal(memoCard.style.left, '620px');
  assert.equal(dock.isVisible(), false);

  // 3. Focus Split popover viewport clamp at 1024x768 + 420px Right Side-Dock (0px clipping!)
  const clampNarrow = FocusStage.computeFocusPopoverClamp(1024, 768, 420);
  assert.equal(clampNarrow.rightPx, 438);
  assert.equal(clampNarrow.bottomPx, 58);
  assert.ok(clampNarrow.maxWidth <= 320 && clampNarrow.rightPx + clampNarrow.maxWidth <= 1024);
  assert.ok(clampNarrow.maxHeight <= 320 && clampNarrow.bottomPx + clampNarrow.maxHeight <= 768);

  const capsule = el('div', { id: FocusStage.FOCUS_CAPSULE_ID, class: 'egd-focus-capsule' });
  doc.documentElement.appendChild(capsule);
  const split = FocusStage.createFocusSplitControls({
    window: win,
    document: doc,
    el,
    listCandidates: () => [
      { id: 'b1', title: 'The Internet', tooltip: 'The Internet · https://the-internet.herokuapp.com/', kindLabel: '브라우저' },
      { id: 'f1', title: 'app.js', tooltip: 'app.js · /tmp/app.js', kindLabel: '파일' },
    ],
  });
  capsule.appendChild(split.buttonEl);
  doc.documentElement.appendChild(split.menuEl);
  split.sync({ visible: true, isSplit: false, rightOffsetPx: 420 });
  assert.equal(split.menuEl.style.bottom, '58px');
  assert.equal(split.menuEl.style.maxWidth, `${clampNarrow.maxWidth}px`);
  assert.equal(split.menuEl.style.maxHeight, `${clampNarrow.maxHeight}px`);
  split.openMenu();
  const items = split.menuEl.querySelectorAll('.egd-focus-switcher-item');
  assert.equal(items.length, 2);
  assert.equal(items[0].getAttribute('title'), 'The Internet · https://the-internet.herokuapp.com/');

  split.dispose();
  dock.dispose();
});

test('Phase 17: Side-Dock Alt+[/Alt+] tab cycling (IME/macOS-safe) & fresh-board empty-state 2x2 quick-pin spawning', () => {
  // 1. sideDockCycleKeyDelta handles BracketLeft/BracketRight (including macOS Option+[ / Option+]) and blocks IME/extra mods
  assert.equal(SideDock.sideDockCycleKeyDelta({ altKey: true, code: 'BracketLeft', key: '“' }), -1);
  assert.equal(SideDock.sideDockCycleKeyDelta({ altKey: true, code: 'BracketRight', key: '‘' }), 1);
  assert.equal(SideDock.sideDockCycleKeyDelta({ altKey: true, key: '[' }), -1);
  assert.equal(SideDock.sideDockCycleKeyDelta({ altKey: true, key: ']' }), 1);
  assert.equal(SideDock.sideDockCycleKeyDelta({ altKey: true, metaKey: true, code: 'BracketLeft' }), 0);
  assert.equal(SideDock.sideDockCycleKeyDelta({ altKey: true, isComposing: true, code: 'BracketRight' }), 0);
  assert.equal(SideDock.sideDockCycleKeyDelta({ altKey: false, code: 'BracketRight' }), 0);

  // 2. cycleTab wraps cleanly across 3 pinned tabs and no-ops when collapsed or <2 tabs
  const { doc, canvas, el } = miniDOM();
  const win = { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} };
  const spawned = [];
  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    quickActions: [
      { id: 'chat', label: '채팅 고정', run: () => { const c = el('div', { id: 'fresh-chat', class: 'egd-canvas-card' }); canvas.appendChild(c); spawned.push('chat'); dock.pinCard(c, { label: '대화', kind: 'chat' }); } },
      { id: 'memo', label: '메모 고정', run: () => { const c = el('div', { id: 'fresh-memo', class: 'egd-canvas-card' }); canvas.appendChild(c); spawned.push('memo'); dock.pinCard(c, { label: '메모', kind: 'memo' }); } },
      { id: 'ontology', label: '기억 지도 고정', run: () => { const c = el('div', { id: 'fresh-onto', class: 'egd-canvas-card' }); canvas.appendChild(c); spawned.push('ontology'); dock.pinCard(c, { label: '기억 지도', kind: 'ontology' }); } },
      { id: 'brief', label: '최신 브리프 보기', run: () => { spawned.push('brief'); dock.mountCustomTab({ id: 'visual-brief', label: '브리프', kind: 'brief', node: el('div') }); } },
    ],
  });

  // Fresh board empty-state 2x2 grid: all 4 quick-pin buttons spawn & pin cleanly
  dock.openEmpty();
  const btns = doc.getElementById('egd-side-dock-empty').querySelectorAll('.egd-side-dock-quick-btn');
  assert.equal(btns.length, 4);
  btns[0].dispatch('click');
  assert.equal(dock.cycleTab(1), null, 'single tab does not cycle');
  btns[1].dispatch('click');
  btns[2].dispatch('click');
  btns[3].dispatch('click');
  assert.deepEqual(spawned, ['chat', 'memo', 'ontology', 'brief']);
  assert.equal(dock.tabCount(), 4);
  assert.equal(dock.activeEntry().id, 'visual-brief');

  // Cycle forward wraps to first tab; cycle backward returns to last tab
  assert.equal(dock.cycleTab(1), 'fresh-chat');
  assert.equal(dock.cycleTab(1), 'fresh-memo');
  assert.equal(dock.cycleTab(-1), 'fresh-chat');
  assert.equal(dock.cycleTab(-1), 'visual-brief');

  // Collapsed Side-Dock does not cycle
  dock.setCollapsed(true);
  assert.equal(dock.cycleTab(1), null);

  dock.dispose();
});

test('Phase 18: Cold-boot stale-ID pruning, 1024x768 & narrow width clamping, and rapid Focus/Side-Dock transition stress', async () => {
  // 1. Width clamping leaves >=360px canvas room at narrow widths and caps 512px at 1024x768
  assert.equal(SideDock.clampSideDockWidth(640, 1024), 512);
  assert.equal(SideDock.clampSideDockWidth(640, 700), 340);
  assert.equal(SideDock.clampSideDockWidth(640, 640), 320);

  // 2. Cold boot where ALL saved card IDs are stale/deleted -> prunes prefs cleanly, 0 blank tabs, not visible
  const { doc, canvas, el } = miniDOM();
  const winListeners = new Map();
  const win = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    fire(type, ev) { for (const fn of [...(winListeners.get(type) || [])]) fn(ev); },
  };

  let prefStore = {
    width: 640,
    collapsed: true,
    side: 'left',
    pinnedCardIds: ['deleted-card-1', 'deleted-card-2'],
    pinnedCards: [
      { id: 'deleted-card-1', kind: 'browser', sourceKey: 'https://gone.example', memoId: null },
      { id: 'deleted-card-2', kind: 'memo', sourceKey: null, memoId: 'memo-gone' },
    ],
    activeTabId: 'deleted-card-1',
  };

  const dockStale = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => prefStore,
    writePref: (_k, v) => { prefStore = v; },
  });
  const staleRes = dockStale.restoreSavedSession({
    resolveCard: () => null,
    listCards: () => [],
    retryDelaysMs: [15],
  });
  assert.equal(staleRes.restored, 0);
  assert.equal(staleRes.pending, 2);
  await new Promise(r => setTimeout(r, 35));
  assert.equal(dockStale.tabCount(), 0);
  assert.equal(dockStale.isVisible(), false);
  assert.equal(dockStale.reservedWidth(), 0);
  assert.deepEqual(prefStore.pinnedCardIds, [], 'stale IDs pruned after retries settle');
  assert.equal(prefStore.side, 'left', 'saved side preserved');
  assert.equal(prefStore.width, 512, 'width clamped safely for 1024x768');
  assert.equal(prefStore.collapsed, false, 'no ghost collapsed state when 0 tabs');
  dockStale.dispose();

  // 3. Partial stale restore (deleted activeTabId + surviving card) + live resize clamp + rapid flip/collapse stress
  const liveCard = el('div', { id: 'egd-live-p18', class: 'egd-canvas-card egd-chat-card' });
  Object.assign(liveCard.style, { left: '80px', top: '60px', width: '400px', height: '520px', zIndex: '10' });
  canvas.appendChild(liveCard);

  let prefStore2 = {
    width: 640,
    collapsed: false,
    side: 'right',
    pinnedCardIds: ['deleted-active', 'egd-live-p18'],
    activeTabId: 'deleted-active',
  };
  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => prefStore2,
    writePref: (_k, v) => { prefStore2 = v; },
  });
  const partialRes = dock.restoreSavedSession({ resolveCard: (id) => doc.getElementById(id) });
  assert.equal(partialRes.restored, 1);
  assert.equal(dock.activeEntry().id, 'egd-live-p18', 'falls back to surviving tab when saved activeTabId is stale');
  assert.equal(dock.reservedWidth(), 512, 'clamped to 512px on 1024x768');
  assert.deepEqual(prefStore2.pinnedCardIds, ['egd-live-p18']);

  // Live window resize shrinks width further to 340px at 700px viewport
  win.innerWidth = 700;
  win.fire('resize', {});
  assert.equal(dock.reservedWidth(), 340);
  win.innerWidth = 1440;
  win.fire('resize', {});

  // Rapid Left/Right flip + collapse/expand + Focus Split active-pane cycles leave zero corrupted state
  const paneA = el('div', { id: 'p18-a', class: 'egd-canvas-card egd-card-focus-framed' });
  const paneB = el('div', { id: 'p18-b', class: 'egd-canvas-card egd-card-focus-split-secondary' });
  for (let i = 0; i < 4; i++) {
    dock.toggleSide();
    dock.toggleCollapsed();
    dock.toggleCollapsed();
    FocusStage.syncFocusSplitActivePane(paneA, paneB, i % 2 === 0 ? 'primary' : 'secondary', dock.getElement());
    FocusStage.syncFocusSplitActivePane(paneA, paneB, 'side-dock', dock.getElement());
  }
  assert.equal(dock.getSide(), 'right');
  assert.equal(dock.isVisible(), true);
  FocusStage.syncFocusSplitActivePane(paneA, paneB, null, dock.getElement());
  assert.equal(paneA.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null);
  assert.equal(paneB.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null);
  assert.equal(dock.getElement().getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null);

  // Unpin restores exact original saved canvas rect
  dock.unpinCard(liveCard);
  assert.equal(liveCard.style.left, '80px');
  assert.equal(liveCard.style.top, '60px');
  assert.equal(liveCard.style.width, '400px');
  assert.equal(liveCard.style.height, '520px');
  dock.dispose();
});

test('Phase 19: Focus Capsule popovers support full Arrow/Home/End/Enter/Escape keyboard nav with [data-active="true"]', () => {
  const { doc, el } = miniDOM();
  const win = { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} };

  // 1. Focus Switcher menu: ArrowDown/Up/Home/End moves [data-active="true"], Enter selects, Escape restores focus
  const switched = [];
  const switcher = FocusStage.createFocusCardSwitcher({
    window: win,
    document: doc,
    el,
    listCards: () => [
      { id: 'c1', title: 'The Internet', kindLabel: '브라우저', current: true },
      { id: 'c2', title: 'app.js', kindLabel: '파일', current: false },
      { id: 'c3', title: '기억 지도', kindLabel: '기억 지도', current: false },
    ],
    onSelectCard: (entry) => switched.push(entry.id),
  });
  doc.documentElement.appendChild(switcher.buttonEl);
  doc.documentElement.appendChild(switcher.menuEl);
  switcher.sync({ visible: true, currentTitle: 'The Internet' });

  // Pressing ArrowDown on opener button opens menu and highlights current item [data-active="true"]
  switcher.buttonEl.dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(switcher.isOpen(), true);
  let swItems = switcher.menuEl.querySelectorAll('.egd-focus-menu-item');
  assert.equal(swItems.length, 3);
  assert.equal(swItems[0].getAttribute('data-active'), 'true');
  assert.equal(doc.activeElement, swItems[0]);

  // ArrowDown -> item 1, End -> item 2, Home -> item 0, ArrowUp wraps -> item 2, Enter selects c3
  switcher.menuEl.dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(swItems[1].getAttribute('data-active'), 'true');
  assert.equal(swItems[0].getAttribute('data-active'), 'false');
  switcher.menuEl.dispatch('keydown', { key: 'End' });
  assert.equal(swItems[2].getAttribute('data-active'), 'true');
  switcher.menuEl.dispatch('keydown', { key: 'Home' });
  assert.equal(swItems[0].getAttribute('data-active'), 'true');
  switcher.menuEl.dispatch('keydown', { key: 'ArrowUp' });
  assert.equal(swItems[2].getAttribute('data-active'), 'true');
  switcher.menuEl.dispatch('keydown', { key: 'Enter' });
  assert.deepEqual(switched, ['c3']);
  assert.equal(switcher.isOpen(), false);

  // Re-open and press Escape -> restores focus to opener button
  switcher.open();
  switcher.menuEl.dispatch('keydown', { key: 'Escape' });
  assert.equal(switcher.isOpen(), false);
  assert.equal(doc.activeElement, switcher.buttonEl);
  switcher.dispose();

  // 2. Focus Split menu: ArrowDown/End/Enter picks companion, Escape restores focus to opener
  const picked = [];
  const split = FocusStage.createFocusSplitControls({
    window: win,
    document: doc,
    el,
    listCandidates: () => [
      { id: 'f1', title: 'app.js', kindLabel: '파일' },
      { id: 'm1', title: '회의 메모', kindLabel: '메모' },
    ],
    onPickSplit: (entry) => picked.push(entry.id),
  });
  doc.documentElement.appendChild(split.buttonEl);
  doc.documentElement.appendChild(split.menuEl);
  split.sync({ visible: true, isSplit: false });

  split.buttonEl.dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(split.isMenuOpen(), true);
  const spItems = split.menuEl.querySelectorAll('.egd-focus-menu-item');
  assert.equal(spItems.length, 2);
  assert.equal(spItems[0].getAttribute('data-active'), 'true');
  split.menuEl.dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(spItems[1].getAttribute('data-active'), 'true');
  split.menuEl.dispatch('keydown', { key: 'Enter' });
  assert.deepEqual(picked, ['m1']);
  assert.equal(split.isMenuOpen(), false);

  split.openMenu();
  split.menuEl.dispatch('keydown', { key: 'Escape' });
  assert.equal(split.isMenuOpen(), false);
  assert.equal(doc.activeElement, split.buttonEl);
  split.dispose();
});

test('Phase 20: #egd-side-dock-splitter dblclick resets to 420px persisted and Arrow/Shift+Arrow resize in 24px/64px steps with aria-valuenow sync', () => {
  const { doc, canvas, el } = miniDOM();
  const winListeners = new Map();
  const win = {
    innerWidth: 1440,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    fire(type, ev) { for (const fn of [...(winListeners.get(type) || [])]) fn(ev); },
  };
  let savedPref = null;
  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => ({ width: 420, collapsed: false, side: 'right' }),
    writePref: (_key, value) => { savedPref = value; },
  });

  const card = el('div', { id: 'egd-p20-card', class: 'egd-canvas-card egd-memo-card' });
  Object.assign(card.style, { left: '100px', top: '80px', width: '360px', height: '280px', zIndex: '10' });
  canvas.appendChild(card);
  dock.pinCard(card, { label: '메모', kind: 'memo' });

  const splitter = doc.getElementById('egd-side-dock-splitter');
  assert.ok(splitter, '#egd-side-dock-splitter mounted with explicit id');
  assert.equal(splitter.getAttribute('role'), 'separator');
  assert.equal(splitter.getAttribute('tabindex'), '0');
  assert.equal(splitter.getAttribute('aria-orientation'), 'vertical');
  assert.equal(splitter.getAttribute('aria-valuemin'), '320');
  assert.equal(splitter.getAttribute('aria-valuemax'), '640');
  assert.equal(splitter.getAttribute('aria-valuenow'), '420');
  assert.equal(SideDock.SIDE_DOCK_SPLITTER_STEP_PX, 24);
  assert.equal(SideDock.SIDE_DOCK_SPLITTER_SHIFT_STEP_PX, 64);

  // Right-docked: ArrowLeft widens +24px, Shift+ArrowLeft widens +64px, Shift+ArrowRight narrows -64px, ArrowRight narrows -24px
  splitter.dispatch('keydown', { key: 'ArrowLeft' });
  assert.equal(dock.getWidth(), 444);
  assert.equal(splitter.getAttribute('aria-valuenow'), '444');
  assert.equal(savedPref.width, 444);

  splitter.dispatch('keydown', { key: 'ArrowLeft', shiftKey: true });
  assert.equal(dock.getWidth(), 508);
  assert.equal(splitter.getAttribute('aria-valuenow'), '508');
  assert.equal(savedPref.width, 508);

  // IME composition events must not hijack width
  splitter.dispatch('keydown', { key: 'ArrowLeft', isComposing: true });
  assert.equal(dock.getWidth(), 508);

  splitter.dispatch('keydown', { key: 'ArrowRight', shiftKey: true });
  assert.equal(dock.getWidth(), 444);
  assert.equal(splitter.getAttribute('aria-valuenow'), '444');

  splitter.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(dock.getWidth(), 420);
  assert.equal(splitter.getAttribute('aria-valuenow'), '420');

  // Home / End clamp cleanly and dblclick resets smoothly to default 420px (persisted, resizing class cleared)
  splitter.dispatch('keydown', { key: 'End' });
  assert.equal(dock.getWidth(), 640);
  assert.equal(splitter.getAttribute('aria-valuenow'), '640');
  splitter.dispatch('mousedown', { button: 0, clientX: 800 });
  assert.equal(doc.getElementById('egd-side-dock').classList.contains('egd-side-dock-resizing'), true);
  splitter.dispatch('dblclick', {});
  assert.equal(dock.getWidth(), 420);
  assert.equal(splitter.getAttribute('aria-valuenow'), '420');
  assert.equal(savedPref.width, 420);
  assert.equal(doc.getElementById('egd-side-dock').classList.contains('egd-side-dock-resizing'), false);

  // Left-docked: ArrowRight widens +24px, Shift+ArrowRight widens +64px, Shift+ArrowLeft narrows -64px, dblclick resets to 420px
  dock.setSide('left');
  splitter.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(dock.getWidth(), 444);
  assert.equal(splitter.getAttribute('aria-valuenow'), '444');
  splitter.dispatch('keydown', { key: 'ArrowRight', shiftKey: true });
  assert.equal(dock.getWidth(), 508);
  assert.equal(splitter.getAttribute('aria-valuenow'), '508');
  splitter.dispatch('keydown', { key: 'ArrowLeft', shiftKey: true });
  assert.equal(dock.getWidth(), 444);
  splitter.dispatch('keydown', { key: 'Home' });
  assert.equal(dock.getWidth(), 320);
  assert.equal(splitter.getAttribute('aria-valuenow'), '320');
  splitter.dispatch('dblclick', {});
  assert.equal(dock.getWidth(), 420);
  assert.equal(splitter.getAttribute('aria-valuenow'), '420');
  assert.equal(savedPref.side, 'left');
  assert.equal(savedPref.width, 420);

  dock.dispose();
});

test('Phase 20: Left-docked Side-Dock + 2-Pane Focus Split geometry has zero overlap across primary, divider, secondary, capsule, and popovers', () => {
  const { doc, canvas, el } = miniDOM();
  const winListeners = new Map();
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    fire(type, ev) { for (const fn of [...(winListeners.get(type) || [])]) fn(ev); },
  };
  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => ({ width: 420, collapsed: false, side: 'left' }),
    writePref: () => {},
  });
  const pinnedCard = el('div', { id: 'egd-p20-docked', class: 'egd-canvas-card egd-chat-card' });
  canvas.appendChild(pinnedCard);
  dock.pinCard(pinnedCard, { label: '대화', kind: 'chat' });

  const auditLeftDockSplit = (vw, vh, requestedDockW) => {
    win.innerWidth = vw;
    win.innerHeight = vh;
    dock.setWidth(requestedDockW, { persist: false });
    win.fire('resize', {});
    const insets = dock.reservedInsets();
    assert.equal(insets.right, 0);
    assert.ok(insets.left >= SideDock.SIDE_DOCK_MIN_WIDTH && insets.left <= Math.floor(vw * 0.5));
    assert.equal(doc.documentElement.classList.contains('egd-side-dock-left'), true);
    assert.equal(doc.documentElement.style.getPropertyValue('--egd-side-dock-left-offset'), `${insets.left}px`);
    assert.equal(doc.documentElement.style.getPropertyValue('--egd-side-dock-right-offset'), '0px');

    const safe = { left: insets.left, top: 0, right: vw, bottom: vh, width: vw - insets.left, height: vh };
    for (const ratio of [0.25, 0.5, 0.75]) {
      const worldOrigin = { x: 240, y: 120 };
      const frames = FocusStage.computeCrispFocusSplitFrames(worldOrigin, safe, ratio);
      const primaryScreenLeft = frames.primary.x + frames.camera.pan.x;
      const primaryScreenRight = primaryScreenLeft + frames.primary.width;
      const dividerLeft = frames.divider.left;
      const dividerRight = dividerLeft + frames.divider.width;
      const secondaryScreenLeft = frames.secondary.x + frames.camera.pan.x;
      const secondaryScreenRight = secondaryScreenLeft + frames.secondary.width;

      assert.equal(frames.camera.zoom, 1);
      assert.equal(primaryScreenLeft, insets.left, `primary starts flush after left Side-Dock (${vw}x${vh}, ratio=${ratio})`);
      assert.equal(dividerLeft, primaryScreenRight, `divider sits flush after primary (${vw}x${vh}, ratio=${ratio})`);
      assert.equal(secondaryScreenLeft, dividerRight, `secondary sits flush after divider (${vw}x${vh}, ratio=${ratio})`);
      assert.equal(secondaryScreenRight, vw, `secondary ends flush at right viewport edge (${vw}x${vh}, ratio=${ratio})`);
      assert.ok(frames.primary.width >= 240 && frames.secondary.width >= 240);
    }

    const capsule = FocusStage.computeFocusCapsuleLayout(vw, insets);
    assert.equal(capsule.rightPx, 18);
    assert.ok(capsule.safeLeftPx >= insets.left + 18, `capsule stays clear of left Side-Dock (${vw}x${vh})`);
    assert.equal(capsule.safeRightPx, vw - 18);
    assert.equal(capsule.maxWidthPx, Math.max(200, vw - insets.left - 36));
  };

  // Audit standard desktop 1440x900 (420px left dock) and narrow 1024x768 (512px left dock)
  auditLeftDockSplit(1440, 900, 420);
  auditLeftDockSplit(1024, 768, 640);

  // Narrow viewport popover clamp respects leftOffsetPx so menus never collide with left Side-Dock
  const narrowPopover = FocusStage.computeFocusPopoverClamp(680, 720, 0, 320);
  assert.equal(narrowPopover.rightPx, 18);
  assert.ok(narrowPopover.maxWidth <= 680 - 320 - 36, 'popover maxWidth clears left Side-Dock');

  // Interactive Focus Split divider drag & switcher/split popover sync under Left Side-Dock
  win.innerWidth = 1440;
  win.innerHeight = 900;
  dock.setWidth(420, { persist: false });
  const safe1440 = { left: 420, top: 0, width: 1020, height: 900 };
  const initialFrames = FocusStage.computeCrispFocusSplitFrames({ x: 100, y: 50 }, safe1440, 0.5);
  const ratioUpdates = [];
  const capsuleEl = el('div', { id: FocusStage.FOCUS_CAPSULE_ID });
  doc.documentElement.appendChild(capsuleEl);
  const splitCtrl = FocusStage.createFocusSplitControls({
    window: win,
    document: doc,
    el,
    onRatioChange: (r) => ratioUpdates.push(r),
  });
  capsuleEl.appendChild(splitCtrl.buttonEl);
  capsuleEl.appendChild(splitCtrl.swapBtnEl);
  doc.documentElement.appendChild(splitCtrl.menuEl);
  doc.documentElement.appendChild(splitCtrl.dividerEl);

  splitCtrl.sync({
    visible: true,
    isSplit: true,
    splitRatio: 0.5,
    dividerRect: initialFrames.divider,
    safeRect: safe1440,
    rightOffsetPx: 0,
    leftOffsetPx: 420,
  });
  assert.equal(splitCtrl.dividerEl.style.left, '926px');
  assert.equal(splitCtrl.dividerEl.getAttribute('aria-valuenow'), '50');
  // Dragging divider to clientX = 420 + 253 (25% of 1012px avail) maps cleanly to ratio 0.25
  splitCtrl.dividerEl.dispatch('mousedown', { button: 0, clientX: 926 });
  win.fire('mousemove', { clientX: 673 });
  win.fire('mouseup', {});
  assert.equal(ratioUpdates.at(-1), 0.25);

  // Narrow sync updates popover maxWidth respecting leftOffsetPx
  win.innerWidth = 680;
  splitCtrl.sync({
    visible: true,
    isSplit: false,
    rightOffsetPx: 0,
    leftOffsetPx: 320,
  });
  assert.equal(splitCtrl.menuEl.style.maxWidth, '320px');
  win.innerWidth = 640;
  splitCtrl.sync({
    visible: true,
    isSplit: false,
    rightOffsetPx: 0,
    leftOffsetPx: 320,
  });
  assert.equal(splitCtrl.menuEl.style.maxWidth, '284px');

  // Surface wiring passes leftOffsetPx and clamps #egd-focus-capsule maxWidth by left+right insets
  assert.match(surfaceSource, /leftOffsetPx:\s*leftInset/);
  assert.match(surfaceSource, /focusCapsule\.style\.maxWidth\s*=\s*`calc\(100vw - \$\{leftInset \+ rightInset \+ 36\}px\)`/);

  splitCtrl.dispose();
  dock.dispose();
});

test('Phase 21: Side-Dock pinned Chat popovers clamp strictly inside #egd-side-dock (Right, Left, and Narrow 320px) with 0px Canvas spill', () => {
  // 1. Pure helper computeSideDockMenuBounds
  assert.deepEqual(
    SideDock.computeSideDockMenuBounds({ left: 1020, right: 1440, top: 0, bottom: 900, width: 420, height: 900 }, { viewportWidth: 1440, viewportHeight: 900 }),
    { left: 1028, right: 1432, top: 8, bottom: 892, width: 404, height: 884 },
  );
  assert.deepEqual(
    SideDock.computeSideDockMenuBounds({ left: 0, right: 420, top: 0, bottom: 900, width: 420, height: 900 }, { viewportWidth: 1440, viewportHeight: 900 }),
    { left: 8, right: 412, top: 8, bottom: 892, width: 404, height: 884 },
  );
  assert.equal(SideDock.computeSideDockMenuBounds(null), null);

  // 2. Compile real placeChatMenusInView from EGD-DESIGN-V9-MENUVIEW-JS and verify 0px Canvas spill
  const sectionMatch = surfaceSource.match(/^  \/\/ EGD-DESIGN-V9-MENUVIEW-JS-BEGIN[\s\S]*?^  \/\/ EGD-DESIGN-V9-MENUVIEW-JS-END\n/m);
  assert.ok(sectionMatch, 'EGD-DESIGN-V9-MENUVIEW-JS section exists');

  const runMenuPlacement = ({ dockRect, canvasSafe, anchorRect, menuWidth = 240, menuHeight = 160, kind = 'messageMenu' }) => {
    const state = { codex: { menuInViewUi: true } };
    const doc = { documentElement: { classList: { contains: () => true } } };
    const designVirtualWatch = { isOn: () => true };
    const api = new Function('state', 'document', 'safeViewportRect', 'designVirtualWatch', `${sectionMatch[0]}\nreturn { rememberMenuInView, placeChatMenusInView };`)(
      state,
      doc,
      () => canvasSafe,
      designVirtualWatch,
    );
    const sideDockEl = dockRect ? { getBoundingClientRect: () => dockRect } : null;
    const card = { id: 'egd-chat-1' };
    const menu = {
      isConnected: true,
      style: { left: '0px', top: '0px' },
      closest: (sel) => (sel === '#egd-side-dock' ? sideDockEl : null),
      showPopover() { this.raised = true; },
      getBoundingClientRect() {
        const w = Math.min(menuWidth, parseFloat(this.style.maxWidth) || menuWidth);
        const h = Math.min(menuHeight, parseFloat(this.style.maxHeight) || menuHeight);
        return {
          left: parseFloat(this.style.left) || 0,
          top: parseFloat(this.style.top) || 0,
          width: w,
          height: h,
        };
      },
    };
    const body = {
      closest: (sel) => (sel === '.egd-canvas-card' ? card : sel === '#egd-side-dock' ? sideDockEl : null),
      querySelector: () => menu,
    };
    api.rememberMenuInView(kind, body, anchorRect);
    api.placeChatMenusInView(body, { [kind]: {} });
    return { menu, rect: menu.getBoundingClientRect() };
  };

  // Right-docked Side-Dock (1020..1440): canvasSafe stops at 1012, yet Chat turn menu MUST stay inside [1028, 1432]
  const rightDock = { left: 1020, right: 1440, top: 0, bottom: 900, width: 420, height: 900 };
  const rightCanvasSafe = { left: 8, right: 1012, top: 44, bottom: 892, width: 1004, height: 848 };
  for (const kind of ['messageMenu', 'threadMenu', 'memberMenu', 'boardMove']) {
    const { rect } = runMenuPlacement({
      dockRect: rightDock,
      canvasSafe: rightCanvasSafe,
      anchorRect: { left: 1060, right: 1090, top: 420, bottom: 444 },
      menuWidth: 240,
      menuHeight: 160,
      kind,
    });
    assert.ok(rect.left >= rightDock.left + 8, `${kind} left (${rect.left}) never spills left onto Canvas (< 1028)`);
    assert.ok(rect.left + rect.width <= rightDock.right - 8, `${kind} right (${rect.left + rect.width}) stays inside right dock (<= 1432)`);
  }

  // Left-docked Side-Dock (0..420): canvasSafe starts at 428, yet Chat turn menu MUST stay inside [8, 412]
  const leftDock = { left: 0, right: 420, top: 0, bottom: 900, width: 420, height: 900 };
  const leftCanvasSafe = { left: 428, right: 1432, top: 44, bottom: 892, width: 1004, height: 848 };
  const leftRes = runMenuPlacement({
    dockRect: leftDock,
    canvasSafe: leftCanvasSafe,
    anchorRect: { left: 370, right: 398, top: 420, bottom: 444 },
    menuWidth: 240,
    menuHeight: 160,
  });
  assert.ok(leftRes.rect.left >= 8, `left-dock menu left (${leftRes.rect.left}) >= 8`);
  assert.ok(leftRes.rect.left + leftRes.rect.width <= leftDock.right - 8, `left-dock menu right (${leftRes.rect.left + leftRes.rect.width}) never spills onto Canvas (> 412)`);

  // Narrow 320px Side-Dock: oversized 360px menu shrinks maxWidth to 304px and stays strictly inside [1128, 1432]
  const narrowDock = { left: 1120, right: 1440, top: 0, bottom: 900, width: 320, height: 900 };
  const narrowRes = runMenuPlacement({
    dockRect: narrowDock,
    canvasSafe: { left: 8, right: 1112, top: 44, bottom: 892, width: 1104, height: 848 },
    anchorRect: { left: 1380, right: 1410, top: 300, bottom: 324 },
    menuWidth: 360,
    menuHeight: 160,
  });
  assert.equal(narrowRes.menu.style.maxWidth, '304px');
  assert.equal(narrowRes.rect.left, 1128);
  assert.equal(narrowRes.rect.left + narrowRes.rect.width, 1432);

  // Canvas Chat card (dockRect = null) still uses canvasSafe untouched
  const canvasRes = runMenuPlacement({
    dockRect: null,
    canvasSafe: rightCanvasSafe,
    anchorRect: { left: 950, right: 980, top: 300, bottom: 324 },
    menuWidth: 240,
    menuHeight: 160,
  });
  assert.equal(canvasRes.rect.left, 740);

  // 3. Fallback resolveFloatingMenuPlacement also honors optional boundsRect (Right & Left Side-Dock)
  const fnStart = surfaceSource.indexOf('  function resolveFloatingMenuPlacement(');
  const fnEnd = surfaceSource.indexOf('\n  // EGD-DESIGN-V9-MEMQUIET-JS-BEGIN', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const resolveFn = new Function('window', `${surfaceSource.slice(fnStart, fnEnd)}\nreturn resolveFloatingMenuPlacement;`)({ innerWidth: 1440, innerHeight: 900 });
  const fbRight = resolveFn({ left: 1040, right: 1068, top: 400, bottom: 424 }, 230, 120, rightDock);
  assert.equal(fbRight.left, 1028, 'fallback placement clamps right-docked anchor to dock left + 8');
  const fbLeft = resolveFn({ left: 370, right: 410, top: 400, bottom: 424 }, 230, 120, leftDock);
  assert.ok(fbLeft.left >= 8 && fbLeft.left + 230 <= 412, 'fallback placement keeps left-docked menu inside [8, 412]');
});

test('Phase 21: Focus Mode all-6-card-types audit (Browser, File, Chat, Ontology, Memo, Terminal) verifies framing, focus routing, capsule clearance, and Escape/split guards', () => {
  const { doc, el } = miniDOM();
  const cssSource = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');

  const cardSpecs = [
    { kind: 'browser', cls: 'egd-browser-card', focusTag: 'browser', focusCls: '' },
    { kind: 'file', cls: 'egd-file-card', focusTag: 'div', focusCls: 'cm-content', attrs: { contenteditable: 'true' } },
    { kind: 'chat', cls: 'egd-chat-card', focusTag: 'textarea', focusCls: 'egd-codex-input' },
    { kind: 'ontology', cls: 'egd-ontology-card', focusTag: 'input', focusCls: 'egd-ontology-search-input' },
    { kind: 'memo', cls: 'egd-memo-card', focusTag: 'textarea', focusCls: 'egd-memo-text' },
    { kind: 'terminal', cls: 'egd-terminal-card', focusTag: 'textarea', focusCls: 'xterm-helper-textarea' },
  ];

  // Extend miniDOM card querySelector matching for tag/attribute selectors used by focusBestElementInCard
  const safe1440 = { left: 0, top: 0, width: 1440, height: 900 };
  for (const spec of cardSpecs) {
    const card = el('div', { id: `egd-audit-${spec.kind}`, class: `egd-canvas-card ${spec.cls}` });
    card.dataset.deskWindowKind = spec.kind;
    const header = el('div', { class: 'egd-card-header' });
    const titleSpan = el('span', { class: 'egd-desk-window-title' }, spec.kind);
    const btn = el('button', { type: 'button' }, 'x');
    header.appendChild(titleSpan);
    header.appendChild(btn);
    card.appendChild(header);

    const target = el(spec.focusTag, { class: spec.focusCls, ...(spec.attrs || {}) });
    card.appendChild(target);
    doc.documentElement.appendChild(card);

    // Override querySelector on card to resolve CSS compound selectors accurately in Node test
    card.querySelector = (sel) => {
      if (sel.includes('.cm-content') && spec.kind === 'file') return target;
      if (sel.includes('.egd-codex-input') && spec.kind === 'chat') return target;
      if (sel.includes('.xterm-helper-textarea') && spec.kind === 'terminal') return target;
      if (sel.startsWith('textarea') && spec.kind === 'memo') return target;
      if (sel === 'browser' && spec.kind === 'browser') return target;
      if (sel.startsWith('input') && spec.kind === 'ontology') return target;
      return null;
    };

    // 1. Quiet titlebar double-click eligible; buttons blocked
    titleSpan.closest = () => null;
    btn.closest = (s) => (s.includes('button') ? btn : null);
    assert.equal(FocusStage.isFocusTitlebarDblClickEligible(titleSpan, card), true, `${spec.kind} titlebar dblclick eligible`);
    assert.equal(FocusStage.isFocusTitlebarDblClickEligible(btn, card), false, `${spec.kind} button dblclick ignored`);

    // 2. Crisp 1.0x framing with zero gutters
    const frame = FocusStage.computeCrispFocusFrame({ x: 180, y: 90 }, safe1440);
    assert.equal(frame.camera.zoom, 1, `${spec.kind} Focus zoom is crisp 1.0x`);
    assert.equal(frame.width, 1440, `${spec.kind} fills full viewport width`);
    assert.equal(frame.height, 900, `${spec.kind} fills full viewport height`);

    // 3. focusBestElementInCard lands on natural interactive editor/input
    assert.equal(FocusStage.focusBestElementInCard(card), true, `${spec.kind} focuses primary interactive element`);
    assert.equal(doc.activeElement, target, `${spec.kind} activeElement is ${spec.focusTag}.${spec.focusCls}`);
  }

  // 4. Capsule bottom clearance CSS covers all non-browser cards (.egd-card-body & .egd-chat-card-body)
  assert.match(cssSource, /\.egd-canvas-card:not\(\.egd-browser-card\):is\(\.egd-card-focus-framed,\s*\.egd-card-focus-split-secondary\)\s*>\s*:is\(\.egd-card-body,\s*\.egd-chat-card-body\)\s*\{\s*padding-bottom:\s*58px;/);

  // 5. Surface Focus Mode guards across all card types:
  //    - collapsed card unfolds on enterCardFocusView
  //    - secondary split pane blocks window drag/resize and Memo frame reset
  //    - focus-view Escape layer exits cleanly via exitCardFullscreen()
  assert.match(surfaceSource, /function enterCardFocusView\(card\) \{\r?\n\s*if \(!card \|\| !card\.isConnected\) return false;\r?\n\s*if \(card\._deskWindowShell\?\.isCollapsed\?\.\(\)\)/);
  assert.match(surfaceSource, /root\.classList\.contains\('egd-side-dock-card'\) \|\| root\.classList\.contains\('egd-card-focus-split-secondary'\)/);
  assert.match(surfaceSource, /function syncMemoCardFrame\(root\)[\s\S]{0,300}!root\.classList\?\.contains\?\.\('egd-card-focus-split-secondary'\)/);
  assert.match(surfaceSource, /id: 'focus-view', kind: 'focus',[\s\S]{0,160}dismiss: \(\) => exitCardFullscreen\(\),/);
});

test('Wave 3-B: EGDeskSideDock pure vertical stack helpers (max-3 window, weights normalization, pair resize)', () => {
  // Visible stack window keeps up to 3 items in order and slides to include activeId
  assert.deepEqual(SideDock.computeSideDockStackVisibleIds(['a', 'b'], 'a'), ['a', 'b']);
  assert.deepEqual(SideDock.computeSideDockStackVisibleIds(['a', 'b', 'c'], 'b'), ['a', 'b', 'c']);
  assert.deepEqual(SideDock.computeSideDockStackVisibleIds(['a', 'b', 'c', 'd'], 'a'), ['a', 'b', 'c']);
  assert.deepEqual(SideDock.computeSideDockStackVisibleIds(['a', 'b', 'c', 'd'], 'd'), ['b', 'c', 'd']);

  // Weight normalization sums to 1.0 and respects min floor
  const w2 = SideDock.normalizeSideDockStackWeights(['a', 'b'], {});
  assert.deepEqual(w2, { a: 0.5, b: 0.5 });
  const wFloor = SideDock.normalizeSideDockStackWeights(['a', 'b', 'c'], { a: 0.01, b: 0.98, c: 0.01 });
  assert.ok(wFloor.a >= SideDock.SIDE_DOCK_STACK_MIN_RATIO);
  assert.ok(wFloor.c >= SideDock.SIDE_DOCK_STACK_MIN_RATIO);
  assert.ok(Math.abs(wFloor.a + wFloor.b + wFloor.c - 1) < 0.001);

  // Pair resize conserves pair sum and clamps cleanly
  const resized = SideDock.resizeSideDockStackPair({ a: 0.5, b: 0.5 }, 'a', 'b', 0.2);
  assert.equal(resized.a, 0.7);
  assert.equal(resized.b, 0.3);
  const clamped = SideDock.resizeSideDockStackPair({ a: 0.5, b: 0.5 }, 'a', 'b', 0.9);
  assert.equal(clamped.a, 0.85);
  assert.equal(clamped.b, 0.15);
});

test('Wave 3-B: EGDeskSideDock KakaoTalk-style vertical stack mode (max 3 panes, accordion headers, resizers, safe unpin, cold-boot persistence)', () => {
  const { doc, canvas, el } = miniDOM();
  const winListeners = new Map();
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    fire(type, ev) { for (const fn of [...(winListeners.get(type) || [])]) fn(ev); },
  };
  let prefStore = null;
  const layoutEvents = [];
  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => prefStore,
    writePref: (_k, val) => { prefStore = val; },
    onLayoutChange: (info) => layoutEvents.push(info),
  });

  const chatCard = el('div', { id: 'egd-stack-chat', class: 'egd-canvas-card egd-chat-card' });
  Object.assign(chatCard.style, { left: '100px', top: '80px', width: '400px', height: '540px', zIndex: '10' });
  const memoCard = el('div', { id: 'egd-stack-memo', class: 'egd-canvas-card egd-memo-card' });
  memoCard.dataset.deskWindowKind = 'memo';
  memoCard._memoRecord = { id: 'memo-stack-1', text: '회의 메모' };
  Object.assign(memoCard.style, { left: '540px', top: '120px', width: '320px', height: '260px', zIndex: '11' });
  const ontoCard = el('div', { id: 'egd-stack-onto', class: 'egd-canvas-card egd-ontology-card' });
  ontoCard.dataset.deskWindowKind = 'ontology';
  Object.assign(ontoCard.style, { left: '900px', top: '140px', width: '480px', height: '420px', zIndex: '12' });
  const briefNode = el('div', { class: 'egd-vbrief' }, 'Visual Brief');
  canvas.appendChild(chatCard);
  canvas.appendChild(memoCard);
  canvas.appendChild(ontoCard);

  // Default layoutMode is 'tabs' when pinning first card
  dock.pinCard(chatCard, { label: '빠른 대화', kind: 'chat' });
  assert.equal(dock.getLayoutMode(), 'tabs');
  const panel = doc.getElementById('egd-side-dock');
  const controls = panel.querySelector('.egd-side-dock-controls');
  assert.ok(controls, '.egd-side-dock-controls exists');
  const layoutToggle = controls.querySelector('[data-testid="side-dock-layout-toggle"]');
  assert.ok(layoutToggle, '[data-testid="side-dock-layout-toggle"] exists inside .egd-side-dock-controls');
  assert.equal(layoutToggle.hidden, false);
  assert.equal(layoutToggle.textContent, '스택 보기');
  assert.equal(layoutToggle.getAttribute('aria-pressed'), null);
  assert.equal(layoutToggle.dataset.layoutMode, 'tabs');
  assert.equal(panel.dataset.layout, 'tabs');
  const stackSummary = panel.querySelector('[data-testid="side-dock-stack-summary"]');
  assert.ok(stackSummary, '[data-testid="side-dock-stack-summary"] exists in Side-Dock header');
  assert.equal(stackSummary.hidden, true, 'stack summary stays hidden in tabs mode');

  // Pin Memo + Brief (3 total), then 1-click toggle into 'stack' mode
  dock.pinCard(memoCard, { label: '회의 메모', kind: 'memo' });
  dock.mountCustomTab({ id: 'visual-brief', kind: 'brief', label: '일일 브리프', node: briefNode });
  layoutToggle.dispatch('click');

  assert.equal(dock.getLayoutMode(), 'stack');
  assert.equal(layoutToggle.textContent, '탭 보기');
  assert.equal(layoutToggle.getAttribute('aria-pressed'), null);
  assert.equal(layoutToggle.dataset.layoutMode, 'stack');
  assert.equal(panel.dataset.layout, 'stack');
  assert.equal(stackSummary.hidden, false, 'stack summary shows in stack mode');
  assert.equal(stackSummary.textContent, '사이드 패널 · 3');
  assert.equal(stackSummary.dataset.count, '3');
  assert.equal(stackSummary.dataset.visibleCount, '3');
  assert.equal(stackSummary.getAttribute('role'), null);
  assert.equal(panel.querySelector('[data-testid="side-dock-unpin"]').hidden, true, 'header unpin stays hidden in stack mode');
  assert.equal(doc.documentElement.classList.contains('egd-side-dock-stack'), true);
  assert.equal(prefStore.layoutMode, 'stack');

  // All 3 cards render simultaneously stacked vertically with 2 resizers between them
  const stage = panel.querySelector('[data-testid="side-dock-stage"]');
  assert.equal(stage.dataset.layout, 'stack');
  let stackItems = stage.querySelectorAll('.egd-side-dock-stack-item');
  let resizers = stage.querySelectorAll('.egd-side-dock-stack-resizer');
  assert.equal(stackItems.length, 3);
  assert.equal(resizers.length, 2);
  assert.equal(chatCard.hidden, false);
  assert.equal(memoCard.hidden, false);
  assert.equal(briefNode.hidden, false);
  assert.equal(stackItems[0].querySelector('.egd-side-dock-stack-kind').textContent, '대화');
  assert.equal(stackItems[0].querySelector('.egd-side-dock-stack-title').textContent, '빠른 대화');
  assert.equal(stackItems[0].querySelector('.egd-side-dock-stack-toggle').textContent, '▾');
  assert.equal(stackItems[1].querySelector('.egd-side-dock-stack-kind').textContent, '메모');
  assert.equal(stackItems[2].querySelector('.egd-side-dock-stack-kind').textContent, '브리프');

  // Pinning a 4th card caps visible stack at 3 while showing an actionable overflow indicator
  dock.pinCard(ontoCard, { label: '기억 지도', kind: 'ontology' });
  assert.equal(dock.tabCount(), 4);
  assert.equal(stackSummary.textContent, '사이드 패널 · 3/4 (+1 숨김)');
  assert.equal(stackSummary.dataset.count, '4');
  assert.equal(stackSummary.dataset.visibleCount, '3');
  assert.equal(stackSummary.dataset.overflowCount, '1');
  assert.equal(stackSummary.getAttribute('role'), 'button');
  assert.equal(stackSummary.getAttribute('tabindex'), '0');
  assert.deepEqual(dock.getStackVisibleIds(), ['egd-stack-memo', 'visual-brief', 'egd-stack-onto']);
  assert.equal(stage.querySelectorAll('.egd-side-dock-stack-item').length, 3);
  assert.equal(chatCard.hidden, true);
  assert.equal(chatCard.parentNode, stage, 'overflowed 4th card stays attached in stage');

  // Clicking overflow summary switches smoothly to Tab view, then return to Stack view
  stackSummary.dispatch('click');
  assert.equal(dock.getLayoutMode(), 'tabs');
  assert.equal(stackSummary.hidden, true);
  dock.setLayoutMode('stack', { persist: true });
  assert.equal(dock.getLayoutMode(), 'stack');
  assert.equal(stackSummary.textContent, '사이드 패널 · 3/4 (+1 숨김)');

  // Selecting the 1st tab brings chatCard back into the 3-slot stack window
  dock.selectTab('egd-stack-chat');
  assert.deepEqual(dock.getStackVisibleIds(), ['egd-stack-chat', 'egd-stack-memo', 'visual-brief']);
  assert.equal(chatCard.hidden, false);
  assert.equal(ontoCard.hidden, true);

  // Clicking a stack header collapses that pane cleanly (chevron flips to ▸), clicking again expands it smoothly
  stackItems = stage.querySelectorAll('.egd-side-dock-stack-item');
  const memoHead = stackItems[1].querySelector('[data-testid="side-dock-stack-head"]');
  memoHead.dispatch('click');
  assert.equal(dock.isStackItemCollapsed('egd-stack-memo'), true);
  assert.equal(stackItems[1].dataset.collapsed, 'true');
  assert.equal(stackItems[1].querySelector('[data-testid="side-dock-stack-body"]').hidden, true);
  assert.equal(stackItems[1].querySelector('[data-testid="side-dock-stack-toggle"]').textContent, '▸');
  assert.equal(memoCard.hidden, true);
  // Remaining two expanded panes (chat + brief) still have 1 resizer between them
  resizers = stage.querySelectorAll('.egd-side-dock-stack-resizer');
  assert.equal(resizers.length, 1);
  assert.equal(resizers[0].dataset.upperId, 'egd-stack-chat');
  assert.equal(resizers[0].dataset.lowerId, 'visual-brief');

  // Drag vertical split handle between chat and brief (stageHeight defaults to 900 via win.innerHeight)
  resizers[0].dispatch('mousedown', { button: 0, clientY: 300 });
  assert.equal(resizers[0].dataset.resizing, 'true');
  assert.equal(panel.classList.contains('egd-side-dock-stack-resizing'), true);
  win.fire('mousemove', { clientY: 480 }); // +180 / 900 = +0.2
  win.fire('mouseup', {});
  assert.equal(panel.classList.contains('egd-side-dock-stack-resizing'), false);
  const weightsAfterDrag = dock.getStackWeights();
  assert.equal(weightsAfterDrag['egd-stack-chat'], 0.7);
  assert.equal(weightsAfterDrag['visual-brief'], 0.3);
  assert.equal(resizers[0].getAttribute('aria-valuenow'), '70');

  // Keyboard resize & double-click equal reset
  resizers[0].dispatch('keydown', { key: 'ArrowUp' });
  assert.equal(dock.getStackWeights()['egd-stack-chat'], 0.65);
  resizers[0].dispatch('keydown', { key: 'ArrowUp', isComposing: true });
  assert.equal(dock.getStackWeights()['egd-stack-chat'], 0.65, 'IME composition ignored');
  resizers[0].dispatch('dblclick', {});
  assert.equal(dock.getStackWeights()['egd-stack-chat'], 0.5);
  assert.equal(dock.getStackWeights()['visual-brief'], 0.5);

  // Clicking collapsed memo header expands it smoothly
  memoHead.dispatch('click');
  assert.equal(dock.isStackItemCollapsed('egd-stack-memo'), false);
  assert.equal(memoCard.hidden, false);
  assert.equal(dock.activeEntry().id, 'egd-stack-memo');

  // Collapse chatCard, then click inline × on memoCard -> memoCard restores exact canvas coords WITHOUT disturbing chatCard's collapsed state
  dock.setStackItemCollapsed('egd-stack-chat', true);
  assert.equal(dock.isStackItemCollapsed('egd-stack-chat'), true);
  const memoUnpinBtn = stage.querySelectorAll('.egd-side-dock-stack-item')[1].querySelector('[data-testid="side-dock-stack-unpin"]');
  memoUnpinBtn.dispatch('click');
  assert.equal(dock.isPinned(memoCard), false);
  assert.equal(memoCard.parentNode, canvas);
  assert.equal(memoCard.style.left, '540px');
  assert.equal(memoCard.style.top, '120px');
  assert.equal(memoCard.style.width, '320px');
  assert.equal(memoCard.style.height, '260px');
  assert.equal(memoCard.style.zIndex, '11');
  assert.equal(dock.isStackItemCollapsed('egd-stack-chat'), true, 'unpinning memo does not disturb chat collapsed state');
  assert.equal(dock.getLayoutMode(), 'stack');

  // Persist stack state (chat collapsed, onto expanded with custom weight) and verify cold-boot restore with changed DOM IDs!
  dock.removeTab('visual-brief');
  dock.setStackWeights({ 'egd-stack-onto': 0.62 }, { persist: true });
  assert.equal(prefStore.layoutMode, 'stack');
  assert.deepEqual(prefStore.stackCollapsedIds, ['egd-stack-chat']);
  dock.dispose();

  const { doc: doc2, canvas: canvas2, el: el2 } = miniDOM();
  const chatReborn = el2('div', { id: 'egd-chat-reborn', class: 'egd-canvas-card egd-chat-card' });
  Object.assign(chatReborn.style, { left: '100px', top: '80px', width: '400px', height: '540px', zIndex: '10' });
  const ontoReborn = el2('div', { id: 'egd-onto-reborn', class: 'egd-canvas-card egd-ontology-card' });
  ontoReborn.dataset.deskWindowKind = 'ontology';
  Object.assign(ontoReborn.style, { left: '900px', top: '140px', width: '480px', height: '420px', zIndex: '12' });
  canvas2.appendChild(chatReborn);
  canvas2.appendChild(ontoReborn);

  const dock2 = SideDock.createSideDock({
    window: win,
    document: doc2,
    el: el2,
    readPref: () => prefStore,
    writePref: (_k, val) => { prefStore = val; },
  });
  const restored = dock2.restoreSavedSession({
    resolveCard: (id) => doc2.getElementById(id),
    listCards: () => canvas2.querySelectorAll('.egd-canvas-card'),
  });
  assert.equal(restored.restored, 2);
  assert.equal(dock2.getLayoutMode(), 'stack');
  assert.equal(dock2.isStackItemCollapsed('egd-chat-reborn'), true, 'remaps collapsed stack state across changed DOM ID');
  assert.equal(doc2.getElementById('egd-side-dock').dataset.layout, 'stack');

  // Switching back to tabs mode restores direct-child stage DOM cleanly
  dock2.setLayoutMode('tabs');
  assert.equal(dock2.getLayoutMode(), 'tabs');
  assert.equal(doc2.getElementById('egd-side-dock').querySelector('[data-testid="side-dock-stack-summary"]').hidden, true);
  const stage2 = doc2.getElementById('egd-side-dock').querySelector('[data-testid="side-dock-stage"]');
  assert.equal(stage2.querySelectorAll('.egd-side-dock-stack-item').length, 0);
  assert.equal(chatReborn.parentNode, stage2);
  assert.equal(ontoReborn.parentNode, stage2);

  dock2.dispose();
});

test('P0 #2 & P2 #9: Side-Dock auto-scrolls Chat transcript via rAF on mount and tabs<->stack toggle, and marks overflow summary with data-overflow-action="switch-tabs"', () => {
  const { doc, canvas, el } = miniDOM();
  const rafQueue = [];
  let cancelledRafId = 0;
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(fn) {
      rafQueue.push(fn);
      return rafQueue.length;
    },
    cancelAnimationFrame(id) {
      cancelledRafId = id;
    },
  };
  const flushRaf = () => {
    while (rafQueue.length) {
      const fn = rafQueue.shift();
      fn();
    }
  };

  const makeChatCard = (id) => {
    const messages = el('div', { class: 'egd-codex-messages' });
    messages.scrollTop = 12;
    messages.scrollHeight = 840;
    const card = el('div', { id, class: 'egd-canvas-card egd-chat-card' },
      el('div', { class: 'egd-chat-card-title' }, '배포 점검'),
      messages);
    Object.assign(card.style, { left: '120px', top: '90px', width: '400px', height: '520px', zIndex: '10' });
    canvas.appendChild(card);
    return { card, messages };
  };
  const makeFileCard = (id, title) => {
    const card = el('div', { id, class: 'egd-canvas-card egd-file-card' },
      el('div', { class: 'egd-desk-window-title' }, title));
    card.dataset.deskWindowKind = 'file';
    Object.assign(card.style, { left: '540px', top: '90px', width: '380px', height: '420px', zIndex: '11' });
    canvas.appendChild(card);
    return card;
  };

  const { card: chatCard, messages: chatMessages } = makeChatCard('egd-chat-scroll-1');
  const file1 = makeFileCard('egd-file-scroll-1', 'deploy-notes.md');
  const file2 = makeFileCard('egd-file-scroll-2', 'release-checklist.md');
  const file3 = makeFileCard('egd-file-scroll-3', 'postmortem.md');

  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => null,
    writePref: () => {},
  });

  // 1. Pin Chat card -> schedules rAF and scrolls transcript cleanly to scrollHeight
  dock.pinCard(chatCard, { kind: 'chat', activate: true });
  assert.ok(rafQueue.length >= 1, 'pinning Chat card schedules requestAnimationFrame');
  flushRaf();
  assert.equal(chatMessages.scrollTop, 840, 'Chat transcript scrolls to latest reply on Side-Dock mount');

  // 2. Pin 2 more cards in Stack mode and switch tabs <-> stack -> auto-scrolls Chat transcript again
  dock.pinCard(file1, { kind: 'file', preferStack: true });
  dock.pinCard(file2, { kind: 'file', preferStack: true });
  assert.equal(dock.getLayoutMode(), 'stack');
  const summaryEl = doc.getElementById('egd-side-dock').querySelector('[data-testid="side-dock-stack-summary"]');
  assert.equal(summaryEl.getAttribute('data-overflow-action'), null, 'no overflow action when 3/3 fit in stack');

  chatMessages.scrollTop = 40;
  chatMessages.scrollHeight = 1120;
  dock.setLayoutMode('tabs');
  dock.selectTab(chatCard.id);
  flushRaf();
  assert.equal(chatMessages.scrollTop, 1120, 'tabs mode scrolls active Chat card to latest reply');

  chatMessages.scrollTop = 0;
  chatMessages.scrollHeight = 1380;
  dock.setLayoutMode('stack');
  assert.ok(rafQueue.length >= 1, 'switching tabs -> stack schedules rAF auto-scroll');
  flushRaf();
  assert.equal(chatMessages.scrollTop, 1380, 'stack mode scrolls visible Chat card to latest reply');

  // 3. Pin 4th card in stack mode -> overflow summary gets data-overflow-action="switch-tabs"
  dock.pinCard(file3, { kind: 'file', preferStack: true });
  assert.equal(summaryEl.getAttribute('data-overflow-action'), 'switch-tabs');
  assert.equal(summaryEl.dataset.overflowAction, 'switch-tabs');
  assert.equal(summaryEl.getAttribute('role'), 'button');
  assert.match(summaryEl.textContent, /3\/4 \(\+1 숨김\)/);

  // Unpin 4th card -> clears data-overflow-action cleanly
  dock.unpinCard(file3, { focus: false });
  assert.equal(summaryEl.getAttribute('data-overflow-action'), null);
  assert.equal(summaryEl.dataset.overflowAction, undefined);

  // Dispose cancels any queued rAF cleanly
  dock.setLayoutMode('tabs');
  dock.dispose();
  assert.ok(cancelledRafId >= 0);
});

test('Night W12 UX: KakaoTalk Stack header deduplication (Ontology prefix strip + live File card workspace/filename over generic 파일)', () => {
  // 1. Direct unit checks for formatSideDockStackHeaderTitle
  assert.equal(
    SideDock.formatSideDockStackHeaderTitle('기억 지도 · 과거 · 현재 · 미래', 'ontology'),
    '과거 · 현재 · 미래',
    'strips redundant leading kindLabel + separator on Ontology stack headers',
  );
  assert.equal(
    SideDock.formatSideDockStackHeaderTitle('메모 · Sprint 14 체크리스트', 'memo'),
    'Sprint 14 체크리스트',
    'strips redundant leading kindLabel + separator on Memo stack headers',
  );
  assert.equal(
    SideDock.formatSideDockStackHeaderTitle('회의 메모', 'memo'),
    '회의 메모',
    'preserves non-prefixed titles unchanged',
  );
  assert.equal(
    SideDock.formatSideDockStackHeaderTitle('기억 지도', 'ontology'),
    '',
    'avoids rendering identical duplicate kindLabel side-by-side for non-file cards',
  );
  assert.equal(
    SideDock.formatSideDockStackHeaderTitle('파일', 'file'),
    '폴더 연결 전',
    'shows calm unmounted state instead of duplicate 파일 파일',
  );

  // 2. Live DOM check: File card with real EGDeskFileView mode tab ("파일") + workspace + open file
  const { win, doc, el, canvas } = miniDOM();
  const extractFn = (src, name) => {
    const start = src.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, `expected function ${name}`);
    let depth = 0;
    let i = src.indexOf('{', src.indexOf(')', start));
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') {
        depth--;
        if (depth === 0) return src.slice(start, i + 1);
      }
    }
    throw new Error(`unclosed function ${name}`);
  };
  const focusSwitcherCardTitle = new Function(
    `${extractFn(surfaceSource, 'focusSwitcherCardTitle')}\nreturn focusSwitcherCardTitle;`,
  )();

  const fileCardTitleEl = el('strong', { class: 'egd-file-card-title' }, '파일');
  const fileViewTitleEl = el('h2', { class: 'egdesk-file-title' }, '');
  const modeFilesTab = el('button', { class: 'egdesk-file-tab', 'aria-selected': 'true', data: { tab: 'files' } }, '파일');
  const fileCard = el('div', { id: 'egd-file-w12', class: 'egd-canvas-card egd-file-card', data: { deskWindowKind: 'file' } },
    fileCardTitleEl,
    modeFilesTab,
    fileViewTitleEl);
  canvas.appendChild(fileCard);

  const ontoIdentity = el('div', { class: 'egd-desk-window-identity' },
    el('strong', { class: 'egd-ontology-title' }, '기억 지도'),
    el('span', { class: 'egd-ontology-sub' }, '과거 · 현재 · 미래'));
  ontoIdentity.childNodes = ontoIdentity.children;
  const ontoCard = el('div', { id: 'egd-onto-w12', class: 'egd-canvas-card egd-ontology-card', data: { deskWindowKind: 'ontology' } },
    ontoIdentity);
  canvas.appendChild(ontoCard);

  const chatCard = el('div', { id: 'egd-chat-w12', class: 'egd-canvas-card egd-chat-card' },
    el('div', { class: 'egd-chat-card-title' }, 'Codex'));
  canvas.appendChild(chatCard);

  // Unmounted File card -> focusSwitcherCardTitle returns '파일' (never crashes or loops)
  assert.equal(focusSwitcherCardTitle(fileCard), '파일');

  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    readPref: () => null,
    writePref: () => {},
    onCardLabel: (card) => {
      const raw = focusSwitcherCardTitle(card);
      return raw && raw.length > 22 ? `${raw.slice(0, 21).trimEnd()}…` : raw;
    },
  });

  dock.pinCard(chatCard, { kind: 'chat' });
  dock.pinCard(ontoCard, { kind: 'ontology', preferStack: true });
  dock.pinCard(fileCard, { kind: 'file', preferStack: true });
  assert.equal(dock.getLayoutMode(), 'stack');

  const panel = doc.getElementById('egd-side-dock');
  const getStackHeaders = () => [...panel.querySelectorAll('.egd-side-dock-stack-item')].map(item => ({
    kind: item.querySelector('.egd-side-dock-stack-kind').textContent,
    title: item.querySelector('.egd-side-dock-stack-title').textContent,
  }));

  // Unmounted state: Ontology stripped to '과거 · 현재 · 미래', File shows '폴더 연결 전' (NOT '파일 파일')
  assert.deepEqual(getStackHeaders(), [
    { kind: '대화', title: 'Codex' },
    { kind: '기억 지도', title: '과거 · 현재 · 미래' },
    { kind: '파일', title: '폴더 연결 전' },
  ]);

  // Mount workspace folder eg-qa-nsim11-ws (mode tab still says '파일'!)
  fileCardTitleEl.textContent = 'eg-qa-nsim11-ws';
  fileViewTitleEl.textContent = 'eg-qa-nsim11-ws';
  fileCard._fileRecord = { root: { name: 'eg-qa-nsim11-ws' } };
  assert.equal(focusSwitcherCardTitle(fileCard), 'eg-qa-nsim11-ws', 'ignores mode tab "파일" and picks workspace title');
  dock.refreshTabLabel(fileCard, focusSwitcherCardTitle(fileCard));
  assert.deepEqual(getStackHeaders()[2], { kind: '파일', title: 'eg-qa-nsim11-ws' });
  assert.equal(
    panel.querySelectorAll('.egd-side-dock-tab-label')[2].textContent,
    'eg-qa-nsim11-ws',
    'Tab label also shows workspace folder name instead of generic 파일',
  );

  // Open release-plan.md inside workspace -> both Stack header and Tab label update live to release-plan.md
  fileViewTitleEl.textContent = 'release-plan.md';
  assert.equal(focusSwitcherCardTitle(fileCard), 'release-plan.md', 'prefers active open filename over folder root');
  dock.refreshTabLabel(fileCard, focusSwitcherCardTitle(fileCard));
  assert.deepEqual(getStackHeaders()[2], { kind: '파일', title: 'release-plan.md' });
  assert.equal(panel.querySelectorAll('.egd-side-dock-tab-label')[2].textContent, 'release-plan.md');

  dock.dispose();
});

test('⌘K finds a card behind a tab, in a folded side panel or in a folded frame, and choosing it brings it out', () => {
  const extractFn = (name) => {
    const start = surfaceSource.indexOf(`  function ${name}(`);
    return surfaceSource.slice(start, surfaceSource.indexOf('\n  }\n', start) + 5);
  };
  const { doc, canvas, el } = miniDOM();
  const memo = (id, title) => {
    const card = el('div', { id, class: 'egd-canvas-card egd-memo-card' }, el('strong', { class: 'egd-memo-title' }, title));
    canvas.appendChild(card);
    return card;
  };
  const [behind, front, framed, gone] = [memo('m-1', '견적'), memo('m-2', '일정'), memo('m-3', '계약'), memo('m-4', '숨음')];
  const dock = SideDock.createSideDock({ document: doc, el, window: { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} },
    readPref: () => ({ width: 420, collapsed: false }), writePref: () => {} });
  dock.pinCard(behind); dock.pinCard(front); dock.setCollapsed(true);
  assert.equal(behind.hidden, true);
  framed.hidden = true; framed.dataset.egdEntityFrameHidden = 'true';
  gone.hidden = true; // hidden by something search cannot undo
  const calls = [];
  const state = { activeEntityId: null, boards: { projections: {} }, codex: {}, entityFrames: {
    getFrameForCard: id => (id === 'm-3' ? { frameId: 'f-1', collapsed: true } : null),
    toggleCollapse: (id, folded) => { calls.push(`${id}:${folded}`); framed.hidden = folded; if (!folded) delete framed.dataset.egdEntityFrameHidden; },
  } };
  doc.querySelectorAll = sel => doc.documentElement.querySelectorAll(sel);
  const search = new Function('document', 'state', 'sideDockInstance', 'SurfaceState', 'railSearchMatches', 'cardLabelForViewportRail', 'cardSubtitleForRailSearch',
    'pinCardToSideDock', 'syncSideDockTriggers', 'focusCanvasCard', 'isCardFullscreen', 'moveCameraToMinimapNode',
    `${extractFn('transitionFocusForTargetCard')}\n${extractFn('buildRailSearchCardResults')}\nreturn buildRailSearchCardResults;`)(
    doc, state, dock, { railSearchSectionLabel: () => '열린 카드' }, (q, fields) => fields.some(f => String(f || '').includes(q)),
    card => card.querySelector('.egd-memo-title').textContent, () => '메모', card => calls.push(`pin:${card.id}:${card.hidden}`), () => {},
    card => calls.push(`focus:${card.id}:${card.hidden}`), () => false, card => calls.push(`camera:${card.id}`));

  const [row, ...rest] = search('견적');
  assert.equal(row?.key, 'card:m-1');
  assert.equal(rest.length, 0);
  row.execute();
  assert.equal(dock.isCollapsed(), false);
  assert.equal(behind.hidden, false);
  assert.deepEqual(calls, [], 'a card in the side panel moves neither the camera nor the Desk');

  search('계약')[0].execute();
  assert.deepEqual(calls, ['f-1:false', 'focus:m-3:false', 'camera:m-3']);
  assert.deepEqual(search('숨음'), []);

  // The pin on the row brings the card out of the folded frame as choosing it does: the side panel never opens empty.
  calls.length = 0; framed.hidden = true; framed.dataset.egdEntityFrameHidden = 'true';
  search('계약')[0]._pinAction();
  assert.deepEqual(calls, ['f-1:false', 'pin:m-3:false']);
  dock.dispose();
});

test('⌘K finds a memo in a saved Board that is closed, and choosing it opens the Board at that memo', () => {
  const start = surfaceSource.indexOf('  function buildRailSearchSavedMemoResults(');
  const source = surfaceSource.slice(start, surfaceSource.indexOf('\n  }\n', start) + 5);
  const card = (id, text, type = 'memo') => ({ id, type, runtimeState: { id: `note-${id}`, text } });
  const board = (title, ...cards) => ({ agenda: { title }, cards });
  const store = { agendas: { closed: board('견적', card('m-1', '# 바다산업\n설치비 확인'), card('w-1', '설치비', 'widget')),
    trash: board('버림', card('m-2', '설치비')), opened: board('열림', card('m-3', '설치비')), copy: board('사본', card('m-4', '설치비')) }, meta: {} };
  const state = { boards: { projections: { p: { boardId: 'opened', members: [] } } } };
  const calls = [];
  const views = { 'view-1': { id: 'view-1' } };
  const search = new Function('state', 'coerceAgendaStore', 'BoardLifecycle', 'SurfaceState', 'railSearchQuery', 'railSearchMatches', 'document',
    'switchAgenda', 'focusCanvasCard', 'moveCameraToMinimapNode', `${source}\nreturn buildRailSearchSavedMemoResults;`)(
    state, () => store, { isBoardTrashed: meta => meta === store.agendas.trash }, { railSearchSectionLabel: () => '저장한 보드' },
    q => q.trim(), (q, fields) => fields.some(field => field.includes(q)),
    { querySelectorAll: () => [{ _memoRecord: { id: 'note-m-4' } }], getElementById: id => views[id] || null },
    id => { calls.push(`open:${id}`); state.boards.projections.q = { boardId: id, members: [{ sourceId: 'm-1', viewId: 'view-1' }] }; },
    view => calls.push(`focus:${view.id}`), view => calls.push(`camera:${view.id}`));
  store.meta.trash = store.agendas.trash;
  const rows = search('설치비');
  assert.deepEqual(rows.map(row => [row.title, row.subtitle, row.type]), [['바다산업', '견적 · 메모 카드', 'history']]);
  rows[0].execute();
  assert.deepEqual(calls, ['open:closed', 'focus:view-1', 'camera:view-1']);
  assert.match(surfaceSource, /\.\.\.buildRailSearchHistoryResults\(q\),\n +\.\.\.\(typeof buildRailSearchSavedMemoResults/);
});

test('a chart in a closed Board is found by its title, and one already on the Desk is not listed twice', () => {
  const start = surfaceSource.indexOf('  function buildRailSearchSavedMemoResults(');
  const source = surfaceSource.slice(start, surfaceSource.indexOf('\n  }\n', start) + 5);
  const chart = (id, title, record = 'chart-1') => ({ id, type: 'widget', runtimeState: { id: record, widgetType: 'chart', title } });
  const file = { id: 'f-1', type: 'file', runtimeState: { version: 1, root: { name: '견적 폴더' }, fileId: 'file-1' } };
  const store = { agendas: { a: { agenda: { title: '하늘' }, cards: [chart('c-1', '월별 견적'), file] },
    b: { agenda: { title: '바다' }, cards: [chart('c-2', '분기 견적')] } }, meta: {} };
  const state = { boards: { projections: {} } }, calls = [];
  const search = new Function('state', 'coerceAgendaStore', 'BoardLifecycle', 'SurfaceState', 'VisualWidgets', 'railSearchQuery', 'railSearchMatches', 'document',
    'switchAgenda', 'focusCanvasCard', 'moveCameraToMinimapNode', `${source}\nreturn buildRailSearchSavedMemoResults;`)(
    state, () => store, { isBoardTrashed: () => false }, { railSearchSectionLabel: () => '저장한 보드' }, { VISUAL_WIDGET_LABELS: { chart: '차트' } },
    q => q.trim(), (q, fields) => fields.some(field => field.includes(q)),
    { querySelectorAll: selector => (selector === '.egd-widget-card' ? [{ _widgetRecord: { id: 'chart-1', title: '분기 견적' } }] : []), getElementById: id => ({ id }) },
    id => { calls.push(`open:${id}`); state.boards.projections.q = { boardId: id, members: [{ sourceId: 'c-1', viewId: 'view-1' }] }; },
    view => calls.push(`focus:${view.id}`), view => calls.push(`camera:${view.id}`));
  const rows = search('견적');
  assert.deepEqual(rows.map(row => [row.title, row.subtitle]), [['월별 견적', '하늘 · 차트 위젯 카드']], 'same record id, other title: still another chart');
  rows[0].execute();
  assert.deepEqual(calls, ['open:a', 'focus:view-1', 'camera:view-1']);
});

test('folding a frame leaves its card in the side panel in sight, and taking the card out opens the frame', () => {
  const between = (from, to) => { const start = surfaceSource.indexOf(from); return surfaceSource.slice(start, surfaceSource.indexOf(to, start)); };
  const card = id => ({ id, hidden: false, isConnected: true, dataset: {} });
  const cards = { panel: card('panel'), tab: { ...card('tab'), hidden: true }, desk: card('desk') };
  const pinned = new Set(['panel', 'tab']), folds = [], focused = [];
  const state = { entityFrames: { getFrameForCard: () => ({ frameId: 'f', collapsed: true }), toggleCollapse: (...call) => folds.push(call) } };
  const callbacks = new Function('document', 'state', 'sideDockInstance', 'focusCanvasCard', 'revealOpenCanvasCard', 'markAgendaDirty',
    `return { ${between('      onCardVisibilityChange: (cardId, collapsed) => {', '      onLayoutOrVisibilityChange: () => {')}
      ${between('      onUnpinCard: (card, { focus }) => {', '      onLayoutChange: (info = {}) => {')} };`)(
    { getElementById: id => cards[id] }, state, { isPinned: item => pinned.has(item.id) }, item => focused.push(item.id), () => {}, () => {});
  for (const id of Object.keys(cards)) callbacks.onCardVisibilityChange(id, true);
  assert.deepEqual(Object.values(cards).map(item => [item.hidden, item.dataset.egdEntityFrameHidden]), [[false, undefined], [true, undefined], [true, 'true']]);
  for (const id of Object.keys(cards)) callbacks.onCardVisibilityChange(id, false);
  assert.deepEqual(Object.values(cards).map(item => item.hidden), [false, true, false], 'a tab behind another stays behind it');
  callbacks.onUnpinCard(cards.panel, { focus: false });
  assert.deepEqual(folds, [], 'an undo puts it back as it was');
  callbacks.onUnpinCard(cards.panel, { focus: true });
  assert.deepEqual([folds, focused], [[['f', false]], ['panel']]);
});
