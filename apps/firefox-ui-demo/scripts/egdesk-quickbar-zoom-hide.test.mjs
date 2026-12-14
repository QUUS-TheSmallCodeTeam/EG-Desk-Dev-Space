// 임시 이름 (Lane QBAR, 2026-12-15): Option B (EGDESK_QUICKBAR_HIDE_AT_1X, capability quickbarHideAtZoomOne, default off).
// Verifies:
//   1. Flag registration (strictly === 'on', default off) & untouched boundaries (EGDeskCardChromeLayer.sys.mjs, CSS, egdesk-desk-http.mjs)
//   2. Pure helpers (isQuickbarHideAtZoomOneCapEnabled, shouldHideQuickbarAtZoom)
//   3. Flag OFF byte-identical behavior compared directly against HEAD's EGDeskCardChromeOverlays.sys.mjs across 0.25x/0.4x/0.64x/1x/2x
//   4. Flag ON behavior + negative control (hidden at >= 1x, visible at < 1x, rings & scroll rail untouched, round-trip & live toggle)
//   5. Headless Gecko layout/computed-style proof for Option A (OFF) vs Option B (ON) at 0.4x / 0.64x / 1x / 2x
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { createDeskCardScrollRailController } from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appDir, '../..');
const bridgeSrc = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

function createMockDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const byId = new Map();
  const winListeners = new Map();

  class MockNode {
    constructor(tag) {
      this.localName = String(tag || 'div').toLowerCase();
      this.tagName = this.localName.toUpperCase();
      this._id = '';
      this._classes = new Set();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {
        setProperty(k, v) { this[k] = String(v); },
      };
      this.hidden = false;
      this.disabled = false;
      this.textContent = '';
      this.title = '';
      this.scrollTop = 0;
      this.scrollHeight = 0;
      this.clientHeight = 0;
      this.clientWidth = 0;
      this._offsetWidth = 0;
      this._offsetHeight = 0;
      this.listeners = new Map();
      const self = this;
      this.classList = {
        add(...cs) { for (const c of cs) if (c) self._classes.add(c); },
        remove(...cs) { for (const c of cs) self._classes.delete(c); },
        contains(c) { return self._classes.has(c); },
      };
    }
    get parentElement() { return this.parentNode; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get id() { return this._id; }
    set id(v) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(v || '');
      if (this._id) byId.set(this._id, this);
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get offsetLeft() { return parseFloat(this.style.left) || 0; }
    get offsetTop() { return parseFloat(this.style.top) || 0; }
    get offsetWidth() { return this._offsetWidth || parseFloat(this.style.width) || this.clientWidth || 0; }
    set offsetWidth(v) { this._offsetWidth = v; }
    get offsetHeight() { return this._offsetHeight || parseFloat(this.style.height) || this.clientHeight || 0; }
    set offsetHeight(v) { this._offsetHeight = v; }
    setAttribute(k, v) {
      const s = String(v);
      this.attrs.set(k, s);
      if (k === 'id') this.id = s;
      if (k === 'class') this.className = s;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = s;
      }
    }
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...kids) { for (const k of kids) this.appendChild(k); }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    matchesSimple(sel) {
      const s = sel.trim();
      if (s.startsWith(':scope > ')) return this.matchesSimple(s.slice(9));
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      if (s.startsWith('#')) return this.id === s.slice(1);
      const attr = s.match(/^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i);
      if (attr) {
        const val = this.getAttribute(attr[1]);
        return attr[2] === undefined ? val !== null : val === attr[2];
      }
      return this.localName === s.toLowerCase();
    }
    querySelectorAll(sel) {
      const parts = String(sel || '').split(',').map(p => p.trim()).filter(Boolean);
      const directOnly = parts.every(p => p.startsWith(':scope > '));
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (parts.some(p => c.matchesSimple(p))) out.push(c);
          if (!directOnly) walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatch(type, init = {}) {
      const ev = {
        type,
        button: 0,
        target: this,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        ...init,
      };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
      return ev;
    }
    getBoundingClientRect() {
      const l = parseFloat(this.style.left) || 0;
      const t = parseFloat(this.style.top) || 0;
      const w = parseFloat(this.style.width) || this.clientWidth || 0;
      const h = parseFloat(this.style.height) || this.clientHeight || 0;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    }
  }

  const doc = {
    documentElement: new MockNode('html'),
    createElement: (tag) => new MockNode(tag),
    getElementById: (id) => byId.get(id) || null,
  };
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight });
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  const chromeLayer = doc.createElement('div');
  chromeLayer.id = 'egd-card-chrome-layer';
  viewport.append(layer, chromeLayer);
  doc.documentElement.appendChild(viewport);

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    getComputedStyle: () => ({ overflowY: 'auto', display: 'block', visibility: 'visible' }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
  };
  return { doc, win, viewport, layer, chromeLayer };
}

function buildTwoCardDesk(mod, { initialHideQuickbarAtZoomOne } = {}) {
  const { doc, win, viewport, layer, chromeLayer } = createMockDom();
  const camera = { pan: { x: 100, y: 120 }, zoom: 0.4 };
  const state = { activeEntityId: 'card-chat', zoom: 0.4, pan: camera.pan, cardFullscreen: null, surface: {} };

  const chatCard = doc.createElement('section');
  chatCard.id = 'card-chat';
  chatCard.className = 'egd-canvas-card egd-chat-card egd-entity-active egd-entity-selected';
  Object.assign(chatCard.style, { left: '120px', top: '120px', width: '472px', height: '520px', zIndex: '40010' });
  chatCard.offsetWidth = 472;
  chatCard.offsetHeight = 520;
  chatCard.getBoundingClientRect = () => {
    const l = camera.pan.x + 120 * camera.zoom;
    const t = camera.pan.y + 120 * camera.zoom;
    const w = 472 * camera.zoom;
    const h = 520 * camera.zoom;
    return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
  };
  const header = doc.createElement('div');
  header.className = 'egd-chat-card-header';
  const scroller = doc.createElement('div');
  scroller.className = 'egd-codex-messages';
  scroller.scrollHeight = 1600;
  scroller.clientHeight = 360;
  scroller.clientWidth = 440;
  chatCard.append(header, scroller);

  const browserCard = doc.createElement('section');
  browserCard.id = 'card-browser';
  browserCard.className = 'egd-canvas-card egd-browser-card egd-entity-selected';
  Object.assign(browserCard.style, { left: '480px', top: '120px', width: '500px', height: '520px', zIndex: '40009' });
  browserCard.offsetWidth = 500;
  browserCard.offsetHeight = 520;
  browserCard.getBoundingClientRect = () => {
    const l = camera.pan.x + 480 * camera.zoom;
    const t = camera.pan.y + 120 * camera.zoom;
    const w = 500 * camera.zoom;
    const h = 520 * camera.zoom;
    return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
  };
  const bHeader = doc.createElement('div');
  bHeader.className = 'egd-card-header';
  browserCard.append(bHeader);

  layer.append(chatCard, browserCard);

  const actionLog = [];
  let syncGeomCount = 0;
  let overlays = null;
  const railCtrl = createDeskCardScrollRailController({
    document: doc,
    window: win,
    layer,
    state,
    isCanvasWheelInProgress: () => false,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (c) => overlays?.computeRailGeometry?.(c) || null,
  });

  const opts = {
    window: win,
    document: doc,
    viewport,
    layer,
    chromeLayerHost: chromeLayer,
    state,
    getCamera: () => camera,
    enterFocusView: (c) => actionLog.push(`focus:${c.id}`),
    pinToSideDock: (c) => actionLog.push(`side-dock:${c.id}`),
    closeCard: (c) => actionLog.push(`close:${c.id}`),
    onRailHostChange: () => { railCtrl.syncGeometry(); },
    onSyncGeometry: () => { syncGeomCount += 1; railCtrl.syncGeometry(); },
    initialEnabled: true,
  };
  if (initialHideQuickbarAtZoomOne !== undefined) {
    opts.initialHideQuickbarAtZoomOne = initialHideQuickbarAtZoomOne;
  }
  overlays = mod.createCardChromeOverlaysController(opts);

  const snapshot = (zoom) => {
    camera.zoom = zoom;
    state.zoom = zoom;
    overlays.syncNow();
    const qb = overlays.quickbar;
    const activeRing = overlays.getRingForCard('card-chat');
    const selectedRing = overlays.getRingForCard('card-browser');
    return {
      zoom,
      quickbar: {
        hidden: qb.hidden,
        ariaHidden: qb.getAttribute('aria-hidden'),
        dataCardId: qb.getAttribute('data-card-id'),
        datasetCardId: qb.dataset.cardId ?? null,
        placement: qb.getAttribute('data-placement'),
        left: qb.style.left ?? null,
        top: qb.style.top ?? null,
        zIndex: qb.style.zIndex ?? null,
        buttons: qb.children.map(b => ({
          action: b.getAttribute('data-action'),
          label: b.textContent,
          hidden: b.hidden,
        })),
      },
      rings: {
        count: overlays.getRingCount(),
        active: activeRing ? {
          state: activeRing.getAttribute('data-ring-state'),
          left: activeRing.style.left,
          top: activeRing.style.top,
          width: activeRing.style.width,
          height: activeRing.style.height,
        } : null,
        selected: selectedRing ? {
          state: selectedRing.getAttribute('data-ring-state'),
          left: selectedRing.style.left,
          top: selectedRing.style.top,
          width: selectedRing.style.width,
          height: selectedRing.style.height,
        } : null,
      },
      rail: overlays.computeRailGeometry(chatCard),
      railHostedInLayer2: chromeLayer.contains(railCtrl.element),
      syncGeomCount,
    };
  };

  return {
    doc, win, viewport, layer, chromeLayer, camera, state, chatCard, browserCard, scroller,
    overlays, railCtrl, actionLog, snapshot,
    dispose() { railCtrl.dispose(); overlays.destroy(); },
  };
}

test('1. Flag registration (default off) and untouched boundaries (EGDeskCardChromeLayer, CSS, egdesk-desk-http)', () => {
  const line = `...(process.env.EGDESK_QUICKBAR_HIDE_AT_1X === 'on' ? { quickbarHideAtZoomOne: true } : {}),`;
  assert.ok(bridgeSrc.includes(line), 'bridge capability spread must gate quickbarHideAtZoomOne on === "on"');
  const spread = (env) => new Function('process', `return { ${line.replace(/,$/, '')} };`)({ env });
  assert.deepEqual(spread({}), {}, 'unset omits capability');
  for (const v of ['', 'off', '0', 'false', 'no', 'disabled', '1', 'true', 'ON', 'yes']) {
    assert.deepEqual(spread({ EGDESK_QUICKBAR_HIDE_AT_1X: v }), {}, `EGDESK_QUICKBAR_HIDE_AT_1X=${JSON.stringify(v)} stays off`);
  }
  assert.deepEqual(spread({ EGDESK_QUICKBAR_HIDE_AT_1X: 'on' }), { quickbarHideAtZoomOne: true }, 'only === "on" enables capability');

  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_QUICKBAR_HIDE_AT_1X'),
    'BRIDGE_COMPOSITION.notReproduced.flags must register EGDESK_QUICKBAR_HIDE_AT_1X',
  );
  assert.match(surfaceJs, /quickbarHideAtZoomOneCapEnabled/);
  assert.match(surfaceJs, /setHideQuickbarAtZoomOne/);
  assert.match(surfaceJs, /initialHideQuickbarAtZoomOne/);

  // Scope guards: egdesk-desk-http.mjs remains untouched in working tree;
  // The QBAR lane commit itself left EGDeskCardChromeLayer.sys.mjs and eg-desk-surface.uc.css untouched
  // (later lanes P1F-d e8199f27, PERF, N4FIX & N3OPT-D intentionally edit them).
  // 임시 이름 (R4-H1): find the lane commit by its exact subject in HEAD history instead of a fixed hash (was c12744c6), so the check
  // survives the pre-push history rewrite of unpublished round commits (GH013 fixture substitution); it still fails if the commit is gone.
  const QBAR_LANE_SUBJECT = 'round 20261215 lane quickbar-hide-1x'; // 임시 이름 (R4-H1)
  const qbarLaneCommits = execFileSync('git', ['log', '--format=%H %s', '--fixed-strings', `--grep=${QBAR_LANE_SUBJECT}`, 'HEAD'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n').filter(entry => entry.slice(41) === QBAR_LANE_SUBJECT).map(entry => entry.slice(0, 40));
  assert.equal(qbarLaneCommits.length, 1, `exactly one commit titled "${QBAR_LANE_SUBJECT}" is in HEAD history`);
  for (const rel of [
    'apps/firefox-ui-demo/overlay/resources/EGDeskCardChromeLayer.sys.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
  ]) {
    const qbarDiff = execFileSync('git', ['diff', `${qbarLaneCommits[0]}~1`, qbarLaneCommits[0], '--', rel], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(qbarDiff, '', `the QBAR lane commit must leave ${rel} byte-for-byte untouched`);
  }
  for (const rel of [
    'apps/firefox-ui-demo/helper/egdesk-desk-http.mjs',
  ]) {
    const diff = execFileSync('git', ['diff', '--', rel], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(diff, '', `${rel} must remain byte-for-byte untouched`);
  }
});

test('2. Pure helpers: isQuickbarHideAtZoomOneCapEnabled and shouldHideQuickbarAtZoom boundary table', () => {
  assert.equal(ChromeOverlays.CARD_CHROME_QUICKBAR_HIDE_AT_1X_FLAG, 'EGDESK_QUICKBAR_HIDE_AT_1X');
  assert.equal(ChromeOverlays.CARD_CHROME_QUICKBAR_HIDE_AT_1X_CAPABILITY, 'quickbarHideAtZoomOne');
  assert.equal(ChromeOverlays.CARD_CHROME_QUICKBAR_HIDE_ZOOM_THRESHOLD, 1);

  for (const bs of [undefined, null, {}, { capabilities: {} }, { capabilities: { quickbarHideAtZoomOne: false } }, { capabilities: { quickbarHideAtZoomOne: 'on' } }, { capabilities: { quickbarHideAtZoomOne: 1 } }]) {
    assert.equal(ChromeOverlays.isQuickbarHideAtZoomOneCapEnabled(bs), false);
  }
  assert.equal(ChromeOverlays.isQuickbarHideAtZoomOneCapEnabled({ capabilities: { quickbarHideAtZoomOne: true } }), true);

  // Flag OFF: never hides at any zoom
  for (const z of [0.25, 0.4, 0.64, 0.99, 1, 1.5, 2, 3]) {
    assert.equal(ChromeOverlays.shouldHideQuickbarAtZoom(z, { enabled: false }), false, `OFF zoom ${z}`);
    assert.equal(ChromeOverlays.shouldHideQuickbarAtZoom(z), false, `default OFF zoom ${z}`);
  }

  // Flag ON: visible strictly below 1, hidden at >= 1
  for (const z of [0.25, 0.4, 0.64, 0.65, 0.99, 0.999]) {
    assert.equal(ChromeOverlays.shouldHideQuickbarAtZoom(z, { enabled: true }), false, `ON zoom ${z} stays visible`);
  }
  for (const z of [1, 1.0, 1.001, 1.5, 2, 3]) {
    assert.equal(ChromeOverlays.shouldHideQuickbarAtZoom(z, { enabled: true }), true, `ON zoom ${z} hides quickbar`);
  }
  for (const bad of [NaN, undefined, null, 'abc']) {
    assert.equal(ChromeOverlays.shouldHideQuickbarAtZoom(bad, { enabled: true }), false, `invalid zoom ${String(bad)} does not hide`);
  }
});

test('3. Flag OFF parity: byte-for-byte identical snapshot vs HEAD EGDeskCardChromeOverlays.sys.mjs across 0.25x / 0.4x / 0.64x / 1x / 2x', async () => {
  const headSrc = execFileSync(
    'git',
    ['show', 'HEAD:apps/firefox-ui-demo/overlay/resources/EGDeskCardChromeOverlays.sys.mjs'],
    { cwd: repoRoot, encoding: 'utf8', maxBuffer: 5 * 1024 * 1024 },
  );
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'qbar-head-parity-'));
  const headModPath = path.join(tmpDir, 'EGDeskCardChromeOverlays.head.mjs');
  writeFileSync(headModPath, headSrc, 'utf8');
  try {
    const HeadMod = await import(pathToFileURL(headModPath).href);
    const zooms = [0.25, 0.4, 0.64, 1.0, 2.0, 0.4];

    const baseDesk = buildTwoCardDesk(HeadMod);
    const offDefaultDesk = buildTwoCardDesk(ChromeOverlays);
    const offExplicitDesk = buildTwoCardDesk(ChromeOverlays, { initialHideQuickbarAtZoomOne: false });

    try {
      await baseDesk.railCtrl.syncImmediate();
      await offDefaultDesk.railCtrl.syncImmediate();
      await offExplicitDesk.railCtrl.syncImmediate();

      const baseSeq = zooms.map(z => baseDesk.snapshot(z));
      const offDefaultSeq = zooms.map(z => offDefaultDesk.snapshot(z));
      const offExplicitSeq = zooms.map(z => offExplicitDesk.snapshot(z));

      assert.equal(JSON.stringify(offDefaultSeq), JSON.stringify(baseSeq), 'default OFF matches HEAD byte-for-byte');
      assert.equal(JSON.stringify(offExplicitSeq), JSON.stringify(baseSeq), 'explicit false matches HEAD byte-for-byte');
      assert.equal(offDefaultDesk.overlays.isHideQuickbarAtZoomOne(), false);

      // Verify quickbar stays visible at 1x and 2x when flag is OFF
      assert.equal(offDefaultSeq[3].quickbar.hidden, false, 'OFF at 1x: quickbar visible');
      assert.equal(offDefaultSeq[4].quickbar.hidden, false, 'OFF at 2x: quickbar visible');
    } finally {
      baseDesk.dispose();
      offDefaultDesk.dispose();
      offExplicitDesk.dispose();
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. Flag ON behavior + negative control: hides quickbar at >= 1x, keeps < 1x visible, preserves rings & rail, and round-trips cleanly', async () => {
  const desk = buildTwoCardDesk(ChromeOverlays, { initialHideQuickbarAtZoomOne: true });
  try {
    await desk.railCtrl.syncImmediate();
    assert.equal(desk.overlays.isHideQuickbarAtZoomOne(), true);

    // Below 1x (0.4x and 0.64x): quickbar stays visible and interactive
    for (const z of [0.4, 0.64, 0.99]) {
      const s = desk.snapshot(z);
      assert.equal(s.quickbar.hidden, false, `ON at ${z}x: quickbar visible`);
      assert.equal(s.quickbar.ariaHidden, 'false', `ON at ${z}x: aria-hidden=false`);
      assert.equal(s.quickbar.dataCardId, 'card-chat', `ON at ${z}x: data-card-id bound`);
      assert.equal(s.rings.count, 2, `ON at ${z}x: rings intact`);
      assert.equal(s.railHostedInLayer2, true, `ON at ${z}x: rail hosted in Layer 2`);
    }

    // Action clicks at 0.64x work cleanly
    desk.snapshot(0.64);
    desk.overlays.quickbar.querySelector('[data-action="focus"]').dispatch('click');
    desk.overlays.quickbar.querySelector('[data-action="side-dock"]').dispatch('click');
    assert.deepEqual(desk.actionLog, ['focus:card-chat', 'side-dock:card-chat']);

    // At >= 1x (1x and 2x): quickbar HIDDEN, while negative controls (rings, scroll rail, onSyncGeometry) remain active!
    for (const z of [1.0, 2.0]) {
      const prevSyncCount = desk.snapshot(0.64).syncGeomCount;
      const s = desk.snapshot(z);
      assert.equal(s.quickbar.hidden, true, `ON at ${z}x: quickbar hidden`);
      assert.equal(s.quickbar.ariaHidden, 'true', `ON at ${z}x: aria-hidden=true`);
      assert.equal(s.quickbar.dataCardId, null, `ON at ${z}x: data-card-id cleared`);
      assert.equal(s.quickbar.datasetCardId, null, `ON at ${z}x: dataset.cardId cleared`);

      // Negative control (음성 대조): selection rings & scroll rail are NOT hidden or detached!
      assert.equal(s.rings.count, 2, `ON at ${z}x negative control: 2 selection rings still rendered`);
      assert.equal(s.rings.active?.state, 'active', `ON at ${z}x negative control: active ring intact`);
      assert.equal(s.rings.selected?.state, 'selected', `ON at ${z}x negative control: selected ring intact`);
      assert.equal(s.railHostedInLayer2, true, `ON at ${z}x negative control: scroll rail still in Layer 2`);
      assert.equal(s.rail?.width, ChromeOverlays.CARD_CHROME_RAIL_WIDTH_PX, `ON at ${z}x negative control: rail width 18px`);
      assert.ok(s.syncGeomCount > prevSyncCount, `ON at ${z}x negative control: onSyncGeometry still called`);

      // Scroll rail wheel scrolling still works at 1x/2x while quickbar is hidden
      const beforeScroll = desk.scroller.scrollTop;
      const ev = desk.railCtrl.element.dispatch('wheel', { deltaY: 60 });
      assert.equal(ev.defaultPrevented, true);
      assert.equal(desk.scroller.scrollTop, beforeScroll + 60, `ON at ${z}x negative control: rail scrolling works`);
    }

    // Round-trip back from 2x -> 0.64x -> 0.4x must cleanly restore quickbar + data-card-id
    for (const z of [0.64, 0.4]) {
      const s = desk.snapshot(z);
      assert.equal(s.quickbar.hidden, false, `round-trip back to ${z}x: quickbar restored`);
      assert.equal(s.quickbar.ariaHidden, 'false', `round-trip back to ${z}x: aria-hidden=false`);
      assert.equal(s.quickbar.dataCardId, 'card-chat', `round-trip back to ${z}x: data-card-id restored`);
    }
    desk.overlays.quickbar.querySelector('[data-action="close"]').dispatch('click');
    assert.deepEqual(desk.actionLog, ['focus:card-chat', 'side-dock:card-chat', 'close:card-chat']);

    // Live runtime toggle at 1x: turning flag OFF restores quickbar immediately, ON hides it again
    desk.snapshot(1.0);
    assert.equal(desk.overlays.quickbar.hidden, true);
    desk.overlays.setHideQuickbarAtZoomOne(false);
    assert.equal(desk.overlays.quickbar.hidden, false, 'toggle OFF at 1x restores quickbar');
    assert.equal(desk.overlays.quickbar.getAttribute('data-card-id'), 'card-chat');
    desk.overlays.setHideQuickbarAtZoomOne(true);
    assert.equal(desk.overlays.quickbar.hidden, true, 'toggle ON at 1x hides quickbar again');
  } finally {
    desk.dispose();
  }
});

test('5. Headless Gecko proof: Option A (OFF) vs Option B (ON) real CSS display & layout at 0.4x / 0.64x / 1x / 2x', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'qbar-zoom-hide-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const moduleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8')
    .replace(/^export\s+/gm, '');

  const result = await gecko.eval(`(() => {
    ${moduleSrc}
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.documentElement.classList.add('egd-design-virtual');
    document.documentElement.setAttribute('data-egd-card-chrome-layer', '1');

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0;';
    const chromeLayer = document.createElement('div');
    chromeLayer.id = 'egd-card-chrome-layer';
    chromeLayer.className = 'egd-card-chrome-layer';
    viewport.append(layer, chromeLayer);
    document.body.appendChild(viewport);

    const chatCard = document.createElement('div');
    chatCard.id = 'meas-chat';
    chatCard.className = 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active egd-entity-selected';
    chatCard.style.cssText = 'position:absolute; left:160px; top:140px; width:472px; height:520px; z-index:40010;';
    chatCard.innerHTML = '<div class="egd-chat-card-head"><div class="egd-chat-card-header"></div></div><div class="egd-chat-card-body"></div>';
    layer.appendChild(chatCard);

    const camera = { pan: { x: 120, y: 100 }, zoom: 0.4 };
    const state = { activeEntityId: 'meas-chat', zoom: 0.4, pan: camera.pan, cardFullscreen: null, surface: {} };
    const ctrl = createCardChromeOverlaysController({
      window,
      document,
      viewport,
      layer,
      chromeLayerHost: chromeLayer,
      state,
      getCamera: () => camera,
      enterFocusView: () => {},
      pinToSideDock: () => {},
      closeCard: () => {},
      initialEnabled: true,
      initialHideQuickbarAtZoomOne: false,
    });

    const sampleForMode = (hideAt1x) => {
      ctrl.setHideQuickbarAtZoomOne(hideAt1x);
      const rows = [];
      for (const z of [0.4, 0.64, 1.0, 2.0]) {
        camera.zoom = z;
        state.zoom = z;
        layer.style.transform = 'translate(120px, 100px) scale(' + z + ')';
        viewport.style.setProperty('--egd-camera-zoom', String(z));
        ctrl.syncNow();
        const qbCs = getComputedStyle(ctrl.quickbar);
        const qbRect = ctrl.quickbar.getBoundingClientRect();
        const ringEl = ctrl.getRingForCard('meas-chat');
        const ringRect = ringEl ? ringEl.getBoundingClientRect() : null;
        rows.push({
          zoom: z,
          quickbarHiddenAttr: ctrl.quickbar.hidden,
          quickbarDisplay: qbCs.display,
          quickbarWidth: Math.round(qbRect.width * 100) / 100,
          quickbarHeight: Math.round(qbRect.height * 100) / 100,
          quickbarPlacement: ctrl.quickbar.getAttribute('data-placement'),
          ringPresent: Boolean(ringEl),
          ringWidth: ringRect ? Math.round(ringRect.width * 100) / 100 : 0,
        });
      }
      return rows;
    };

    const optionA = sampleForMode(false);
    const optionB = sampleForMode(true);
    ctrl.destroy();
    return { optionA, optionB };
  })()`);

  // Option A (flag OFF): quickbar visible at all 4 zooms (position:absolute blockifies inline-flex -> flex)
  for (const row of result.optionA) {
    assert.equal(row.quickbarHiddenAttr, false, `Option A ${row.zoom}x: not hidden`);
    assert.equal(row.quickbarDisplay, 'flex', `Option A ${row.zoom}x: display flex`);
    assert.equal(row.quickbarHeight, 36, `Option A ${row.zoom}x: 36px height`);
    assert.equal(row.ringPresent, true, `Option A ${row.zoom}x: ring present`);
  }

  // Option B (flag ON): visible at 0.4x & 0.64x, display:none at 1x & 2x, ring stays present at all 4 zooms
  for (const row of result.optionB) {
    assert.equal(row.ringPresent, true, `Option B ${row.zoom}x negative control: ring present`);
    assert.ok(row.ringWidth > 0, `Option B ${row.zoom}x negative control: ring has positive width`);
    if (row.zoom < 1) {
      assert.equal(row.quickbarHiddenAttr, false, `Option B ${row.zoom}x: visible`);
      assert.equal(row.quickbarDisplay, 'flex', `Option B ${row.zoom}x: flex`);
      assert.equal(row.quickbarHeight, 36, `Option B ${row.zoom}x: 36px height`);
    } else {
      assert.equal(row.quickbarHiddenAttr, true, `Option B ${row.zoom}x: hidden`);
      assert.equal(row.quickbarDisplay, 'none', `Option B ${row.zoom}x: display none`);
      assert.equal(row.quickbarWidth, 0, `Option B ${row.zoom}x: zero layout width`);
      assert.equal(row.quickbarHeight, 0, `Option B ${row.zoom}x: zero layout height`);
    }
  }
});
