// 임시 이름 (Lane PERFXLATE, 2026-12-15): EGDESK_CARD_CHROME_TRANSLATE (default off) unit tests.
// Verifies:
//   - Flag registration & default-off gating (EGDESK_CARD_CHROME_TRANSLATE -> cardChromeTranslate).
//   - Flag OFF preserves exact left/top inline positioning with zero transform writes.
//   - Flag ON writes left:0px, top:0px, transform:translate3d(x, y, 0) for chrome items,
//     selection rings, quickbar, and Layer 2 scroll rail, with identical computed coordinates,
//     occlusion clip-path/data-chrome-occluded, and sameframe zero-read sync.
//   - Scroll rail syncNow (syncImmediate) and Overlays computeRailGeometry reuse precomputed
//     screen geometry instead of re-measuring getBoundingClientRect while camera/card are unchanged,
//     and invalidate cleanly on card/camera/viewport changes.
//   - Dynamic toggle OFF -> ON -> OFF cleans up inline transform and root attribute.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as CardChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import * as CardScrollRail from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeStyleProxy(counts = null) {
  const raw = {};
  return new Proxy(raw, {
    set(target, prop, value) {
      if (counts) counts[prop] = (counts[prop] || 0) + 1;
      target[prop] = value;
      return true;
    },
    get(target, prop) {
      if (prop === 'setProperty') {
        return (k, v) => {
          if (counts) counts[k] = (counts[k] || 0) + 1;
          target[k] = v;
        };
      }
      if (prop === 'getPropertyValue') {
        return (k) => target[k] || '';
      }
      return target[prop];
    },
  });
}

function makeClassList(el) {
  const set = new Set();
  const syncFromClassName = () => {
    set.clear();
    for (const token of String(el._className || '').split(/\s+/)) {
      if (token) set.add(token);
    }
  };
  const syncToClassName = () => {
    el._className = [...set].join(' ');
  };
  return {
    add(...names) { names.forEach(n => set.add(n)); syncToClassName(); },
    remove(...names) { names.forEach(n => set.delete(n)); syncToClassName(); },
    contains(name) { return set.has(name); },
    toggle(name, force) {
      const next = force === undefined ? !set.has(name) : Boolean(force);
      if (next) set.add(name);
      else set.delete(name);
      syncToClassName();
      return next;
    },
    _syncFromClassName: syncFromClassName,
  };
}

function makeElement(tagName, { id = '', className = '', styleCounts = null } = {}) {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    tagName: tagName.toUpperCase(),
    localName: tagName.toLowerCase(),
    id,
    _className: className,
    get className() { return this._className; },
    set className(v) { this._className = String(v || ''); this.classList._syncFromClassName(); },
    hidden: false,
    dataset: {},
    style: makeStyleProxy(styleCounts),
    children: [],
    parentNode: null,
    get parentElement() { return this.parentNode; },
    isConnected: false,
    textContent: '',
    title: '',
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    clientWidth: 0,
    offsetWidth: 0,
    offsetHeight: 0,
    offsetLeft: 0,
    offsetTop: 0,
    setAttribute(k, v) {
      const s = String(v);
      attrs.set(k, s);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = s;
      }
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
      if (child.parentNode && child.parentNode !== this) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      if (!this.children.includes(child)) this.children.push(child);
      child.parentNode = this;
      const setConn = (n, conn) => {
        n.isConnected = conn;
        for (const ch of n.children || []) setConn(ch, conn);
      };
      setConn(child, this.isConnected);
      return child;
    },
    append(...nodes) {
      for (const n of nodes) if (n) this.appendChild(n);
    },
    insertBefore(child, ref) {
      if (child.parentNode) {
        const prevIdx = child.parentNode.children.indexOf(child);
        if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1);
      }
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      child.parentNode = this;
      child.isConnected = this.isConnected;
      return child;
    },
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.isConnected = false;
    },
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    matches(sel) {
      return sel.split(',').map(s => s.trim()).some((part) => {
        if (part.startsWith('.')) return this.classList.contains(part.slice(1));
        if (part.startsWith('#')) return this.id === part.slice(1);
        if (part.startsWith('[data-testid="')) {
          const val = part.slice(14, -2);
          return this.getAttribute('data-testid') === val;
        }
        return this.localName === part.toLowerCase();
      });
    },
    querySelector(sel) {
      for (const ch of this.children) {
        if (ch.matches(sel)) return ch;
        const found = ch.querySelector(sel);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll(sel) {
      const s = String(sel || '').trim();
      if (s.startsWith(':scope > ')) {
        const rest = s.slice(':scope > '.length).trim();
        return this.children.filter(ch => ch.matches(rest));
      }
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch.matches(s)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (typeof cur.matches === 'function' && cur.matches(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
  };
  el.classList = makeClassList(el);
  el.classList._syncFromClassName();
  return el;
}

function createMockEnv({ camera = { pan: { x: 40, y: 60 }, zoom: 1 }, winWidth = 1280, winHeight = 720 } = {}) {
  const root = makeElement('html');
  root.isConnected = true;
  root.classList.add('egd-design-virtual');

  const viewport = makeElement('div', { id: 'egd-canvas-viewport' });
  const layer = makeElement('div', { id: 'egd-canvas-layer' });
  const dock = makeElement('div', { id: 'egd-dock' });
  root.appendChild(viewport);
  root.appendChild(dock);
  viewport.appendChild(layer);

  let gbcrCounts = { viewport: 0, cards: 0, dock: 0, quickbar: 0 };
  const vpRect = { left: 0, top: 0, width: winWidth, height: winHeight, right: winWidth, bottom: winHeight };
  viewport.getBoundingClientRect = () => {
    gbcrCounts.viewport += 1;
    return { ...vpRect };
  };
  dock.getBoundingClientRect = () => {
    gbcrCounts.dock += 1;
    return { left: 440, top: winHeight - 64, width: 400, height: 48, right: 840, bottom: winHeight - 16 };
  };

  const byId = new Map([
    ['egd-canvas-viewport', viewport],
    ['egd-canvas-layer', layer],
    ['egd-dock', dock],
  ]);

  const doc = {
    documentElement: root,
    createElement(tag) {
      const node = makeElement(tag);
      const origAppend = node.appendChild.bind(node);
      node.appendChild = (ch) => {
        const r = origAppend(ch);
        if (ch?.id) byId.set(ch.id, ch);
        return r;
      };
      return node;
    },
    getElementById(id) {
      const walk = (n) => {
        if (n.id === id) return n;
        for (const ch of n.children || []) {
          const hit = walk(ch);
          if (hit) return hit;
        }
        return null;
      };
      return walk(root) || byId.get(id) || null;
    },
  };

  let rafSeq = 0;
  const rafQueue = new Map();
  const win = {
    innerWidth: winWidth,
    innerHeight: winHeight,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle(node) {
      return {
        display: node?.style?.display || 'block',
        visibility: 'visible',
        opacity: '1',
        overflowY: node?.dataset?.overflowY || 'auto',
        zIndex: node?.style?.zIndex || 'auto',
      };
    },
    requestAnimationFrame(fn) {
      const id = ++rafSeq;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      rafQueue.delete(id);
    },
    flushRaf() {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, fn] of entries) fn();
    },
    MutationObserver: class FakeMutationObserver {
      constructor(cb) { this.cb = cb; }
      observe() {}
      disconnect() {}
    },
  };

  const syncLayerTransform = () => {
    layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;
  };
  syncLayerTransform();

  const addCard = ({ id, x, y, width, height, zIndex = 40010, title = '테스트 카드', active = false, selected = false, scrollable = true }) => {
    const card = makeElement('div', { id, className: 'egd-canvas-card egd-file-card' });
    if (active) card.classList.add('egd-entity-active');
    if (selected) card.classList.add('egd-entity-selected');
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;
    card.style.zIndex = String(zIndex);
    card.offsetLeft = x;
    card.offsetTop = y;
    card.offsetWidth = width;
    card.offsetHeight = height;

    const header = makeElement('div', { className: 'egd-card-header' });
    const titlebar = makeElement('div', { className: 'egd-desk-window-titlebar' });
    const titleNode = makeElement('div', { className: 'egd-card-title' });
    titleNode.textContent = title;
    titlebar.appendChild(titleNode);
    header.appendChild(titlebar);
    card.appendChild(header);

    const body = makeElement('div', { className: 'egd-card-body' });
    body.clientHeight = scrollable ? 300 : 300;
    body.scrollHeight = scrollable ? 900 : 300;
    body.scrollTop = 0;
    card.appendChild(body);

    card.getBoundingClientRect = () => {
      gbcrCounts.cards += 1;
      const sx = parseFloat(card.style.left);
      const sy = parseFloat(card.style.top);
      const sw = parseFloat(card.style.width);
      const sh = parseFloat(card.style.height);
      const left = camera.pan.x + sx * camera.zoom;
      const top = camera.pan.y + sy * camera.zoom;
      const w = sw * camera.zoom;
      const h = sh * camera.zoom;
      return { left, top, width: w, height: h, right: left + w, bottom: top + h };
    };

    layer.appendChild(card);
    byId.set(id, card);
    return card;
  };

  return {
    root,
    viewport,
    layer,
    dock,
    doc,
    win,
    camera,
    syncLayerTransform,
    addCard,
    gbcrCounts,
    resetGbcrCounts() {
      gbcrCounts.viewport = 0;
      gbcrCounts.cards = 0;
      gbcrCounts.dock = 0;
      gbcrCounts.quickbar = 0;
    },
  };
}

function parseTranslate3d(str) {
  const m = /^translate3d\((-?\d+(?:\.\d+)?)px,\s*(-?\d+(?:\.\d+)?)px,\s*0(?:px)?\)$/.exec(String(str || '').trim());
  if (!m) return null;
  return { x: Number(m[1]), y: Number(m[2]) };
}

test('1. Flag registration (default OFF): EGDESK_CARD_CHROME_TRANSLATE strictly gated on === "on" and wired across bridge, surface, and CSS', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_TRANSLATE_FLAG, 'EGDESK_CARD_CHROME_TRANSLATE');
  assert.equal(CardChromeLayer.CARD_CHROME_TRANSLATE_CAPABILITY, 'cardChromeTranslate');
  assert.equal(CardChromeLayer.CARD_CHROME_TRANSLATE_ROOT_ATTR, 'data-egd-card-chrome-translate');
  assert.equal(CardChromeOverlays.CARD_CHROME_TRANSLATE_FLAG, 'EGDESK_CARD_CHROME_TRANSLATE');
  assert.equal(CardChromeOverlays.CARD_CHROME_TRANSLATE_CAPABILITY, 'cardChromeTranslate');

  // Strict default-off predicate
  for (const offState of [
    null,
    undefined,
    {},
    { capabilities: {} },
    { capabilities: { cardChromeTranslate: false } },
    { capabilities: { cardChromeTranslate: 'on' } },
    { capabilities: { cardChromeTranslate: 1 } },
  ]) {
    assert.equal(CardChromeLayer.isCardChromeTranslateCapEnabled(offState), false);
    assert.equal(CardChromeOverlays.isCardChromeTranslateCapEnabled(offState), false);
  }
  assert.equal(CardChromeLayer.isCardChromeTranslateCapEnabled({ capabilities: { cardChromeTranslate: true } }), true);
  assert.equal(CardChromeOverlays.isCardChromeTranslateCapEnabled({ capabilities: { cardChromeTranslate: true } }), true);

  // Registered in BRIDGE_COMPOSITION.notReproduced.flags
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_CARD_CHROME_TRANSLATE'),
    'BRIDGE_COMPOSITION.notReproduced.flags must register EGDESK_CARD_CHROME_TRANSLATE',
  );
  assert.equal(
    BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_CARD_CHROME_TRANSLATE').length,
    1,
    'EGDESK_CARD_CHROME_TRANSLATE registered once',
  );

  // Bridge strict === 'on' check
  const bridgeSrc = fs.readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8');
  assert.match(
    bridgeSrc,
    /process\.env\.EGDESK_CARD_CHROME_TRANSLATE === 'on' \? \{ cardChromeTranslate: true \} : \{\}/,
  );

  // Surface wiring to all 3 controllers
  const surfaceSrc = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.match(surfaceSrc, /let cardChromeTranslateCapEnabled = false;/);
  assert.match(surfaceSrc, /state\.cardChromeLayer\?\.setTranslatePositionEnabled\?\.\(cardChromeTranslateCapEnabled\)/);
  assert.match(surfaceSrc, /state\.cardChromeOverlays\?\.setTranslatePositionEnabled\?\.\(cardChromeTranslateCapEnabled\)/);
  assert.match(surfaceSrc, /state\.cardScrollRail\?\.setTranslatePositionEnabled\?\.\(cardChromeTranslateCapEnabled\)/);

  // CSS block scoped under :root.egd-design-virtual[data-egd-card-chrome-translate="1"]
  const cssSrc = fs.readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  assert.match(cssSrc, /\/\* EGD-DESIGN-V9-PERFXLATE-BEGIN \*\/[\s\S]*?:root\.egd-design-virtual\[data-egd-card-chrome-translate="1"\][\s\S]*?transition-property:\s*opacity,\s*width,\s*border-color,\s*box-shadow;[\s\S]*?\/\* EGD-DESIGN-V9-PERFXLATE-END \*\//);
});

test('2. Flag OFF (default) keeps left/top positioning and never writes transform on items, rings, quickbar, or rail', async () => {
  const env = createMockEnv({ camera: { pan: { x: 42.3, y: 58.7 }, zoom: 0.6 } });
  const c1 = env.addCard({ id: 'card-a', x: 100, y: 120, width: 420, height: 320, zIndex: 40020, active: true });
  const c2 = env.addCard({ id: 'card-b', x: 380, y: 160, width: 380, height: 300, zIndex: 40010, selected: true });
  const state = { pan: env.camera.pan, zoom: env.camera.zoom, activeEntityId: c1.id };

  let overlays = null;
  let scrollRail = null;
  const layerCtrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state,
    getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
    initialEnabled: true,
    // initialTranslatePosition omitted -> default OFF
  });
  scrollRail = CardScrollRail.createDeskCardScrollRailController({
    document: env.doc,
    window: env.win,
    layer: env.layer,
    state,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (card) => overlays?.computeRailGeometry?.(card) || null,
  });
  overlays = CardChromeOverlays.createCardChromeOverlaysController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    chromeLayerHost: layerCtrl.host,
    state,
    getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
    pinToSideDock: () => {},
    onSyncGeometry: (geom) => scrollRail.syncGeometry(geom),
    occlusionHelpers: {
      computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
      collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
      outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX,
      attr: CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR,
    },
    initialEnabled: true,
  });
  overlays.setFrameCoordinator(layerCtrl);
  layerCtrl.setSyncPartner(overlays);

  assert.equal(layerCtrl.isTranslatePositionEnabled(), false);
  assert.equal(overlays.isTranslatePositionEnabled(), false);
  assert.equal(scrollRail.isTranslatePositionEnabled(), false);
  assert.equal(env.root.hasAttribute(CardChromeLayer.CARD_CHROME_TRANSLATE_ROOT_ATTR), false);

  layerCtrl.syncNow();
  await scrollRail.syncImmediate();

  const itemA = layerCtrl.getItemForCard(c1.id);
  const itemB = layerCtrl.getItemForCard(c2.id);
  const ringA = overlays.getRingForCard(c1.id);
  const ringB = overlays.getRingForCard(c2.id);

  // Expected rounded coords:
  // c1: left = 42.3 + 100 * 0.6 = 102.3, top = 58.7 + 120 * 0.6 = 130.7
  // c2: left = 42.3 + 380 * 0.6 = 270.3, top = 58.7 + 160 * 0.6 = 154.7
  assert.equal(itemA.style.left, '102.3px');
  assert.equal(itemA.style.top, '130.7px');
  assert.equal(itemA.style.transform, undefined);

  assert.equal(itemB.style.left, '270.3px');
  assert.equal(itemB.style.top, '154.7px');
  assert.equal(itemB.style.transform, undefined);

  assert.equal(ringA.style.left, '102.3px');
  assert.equal(ringA.style.top, '130.7px');
  assert.equal(ringA.style.transform, undefined);

  assert.equal(ringB.style.left, '270.3px');
  assert.equal(ringB.style.top, '154.7px');
  assert.equal(ringB.style.transform, undefined);

  assert.match(overlays.quickbar.style.left, /^-?\d+px$/);
  assert.match(overlays.quickbar.style.top, /^-?\d+px$/);
  assert.equal(overlays.quickbar.style.transform, undefined);

  assert.match(scrollRail.element.style.left, /^-?\d+px$/);
  assert.match(scrollRail.element.style.top, /^-?\d+px$/);
  assert.equal(scrollRail.element.style.transform, undefined);

  overlays.destroy();
  layerCtrl.destroy();
  scrollRail.dispose();
});

test('3. Flag ON uses translate3d(x, y, 0) with exact coordinate parity against Flag OFF across zooms 0.3/0.6/1/2, pans, occlusion, and sameframe', async () => {
  const poses = [
    { zoom: 0.3, panX: 120, panY: 80 },
    { zoom: 0.6, panX: -35.4, panY: 44.2 },
    { zoom: 1.0, panX: 15.5, panY: 22.5 },
    { zoom: 2.0, panX: -240, panY: -90 },
  ];

  async function snapshotForMode(translateOn) {
    const env = createMockEnv({ camera: { pan: { x: 120, y: 80 }, zoom: 0.3 } });
    // Overlapping pair so occlusion clip-path and data-chrome-occluded are exercised
    const cFront = env.addCard({ id: 'card-front', x: 120, y: 100, width: 420, height: 340, zIndex: 40020, active: true });
    const cBack = env.addCard({ id: 'card-back', x: 300, y: 140, width: 400, height: 320, zIndex: 40010, selected: true });
    const state = { pan: env.camera.pan, zoom: env.camera.zoom, activeEntityId: cFront.id };

    let overlays = null;
    const layerCtrl = CardChromeLayer.createCardChromeLayerController({
      window: env.win,
      document: env.doc,
      viewport: env.viewport,
      layer: env.layer,
      state,
      getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
      initialEnabled: true,
      initialTranslatePosition: translateOn,
    });
    const scrollRail = CardScrollRail.createDeskCardScrollRailController({
      document: env.doc,
      window: env.win,
      layer: env.layer,
      state,
      getChromeHost: () => overlays?.getRailHost?.() || null,
      computeChromeGeometry: (card) => overlays?.computeRailGeometry?.(card) || null,
      initialTranslatePosition: translateOn,
    });
    overlays = CardChromeOverlays.createCardChromeOverlaysController({
      window: env.win,
      document: env.doc,
      viewport: env.viewport,
      layer: env.layer,
      chromeLayerHost: layerCtrl.host,
      state,
      getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
      pinToSideDock: () => {},
      onSyncGeometry: (geom) => scrollRail.syncGeometry(geom),
      occlusionHelpers: {
        computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
        collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
        outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX,
        attr: CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR,
      },
      initialEnabled: true,
      initialTranslatePosition: translateOn,
    });
    overlays.setFrameCoordinator(layerCtrl);
    layerCtrl.setSyncPartner(overlays);

    assert.equal(
      env.root.getAttribute(CardChromeLayer.CARD_CHROME_TRANSLATE_ROOT_ATTR),
      translateOn ? '1' : null,
    );

    layerCtrl.syncNow();
    await scrollRail.syncImmediate();

    const extractPos = (el) => {
      if (translateOn) {
        assert.equal(el.style.left, '0px');
        assert.equal(el.style.top, '0px');
        const parsed = parseTranslate3d(el.style.transform);
        assert.ok(parsed, `expected translate3d(...) on element, got ${JSON.stringify(el.style.transform)}`);
        return parsed;
      }
      assert.equal(el.style.transform, undefined);
      return { x: parseFloat(el.style.left), y: parseFloat(el.style.top) };
    };

    const results = [];
    for (const pose of poses) {
      env.camera.pan.x = pose.panX;
      env.camera.pan.y = pose.panY;
      env.camera.zoom = pose.zoom;
      env.syncLayerTransform();
      env.resetGbcrCounts();

      // Same-frame camera sync path
      layerCtrl.syncCameraNow();
      assert.equal(env.gbcrCounts.cards, 0, `sameframe zero-read card GBCR at zoom=${pose.zoom}`);
      assert.equal(env.gbcrCounts.viewport, 0, `sameframe zero-read viewport GBCR at zoom=${pose.zoom}`);

      const itemFront = layerCtrl.getItemForCard(cFront.id);
      const itemBack = layerCtrl.getItemForCard(cBack.id);
      const ringFront = overlays.getRingForCard(cFront.id);
      const ringBack = overlays.getRingForCard(cBack.id);

      results.push({
        pose,
        itemFront: {
          ...extractPos(itemFront),
          w: itemFront.style.width,
          h: itemFront.style.height,
          clip: itemFront.style.clipPath || '',
          occ: itemFront.getAttribute('data-chrome-occluded'),
        },
        itemBack: {
          ...extractPos(itemBack),
          w: itemBack.style.width,
          h: itemBack.style.height,
          clip: itemBack.style.clipPath || '',
          occ: itemBack.getAttribute('data-chrome-occluded'),
        },
        ringFront: {
          ...extractPos(ringFront),
          w: ringFront.style.width,
          h: ringFront.style.height,
          clip: ringFront.style.clipPath || '',
          occ: ringFront.getAttribute('data-chrome-occluded'),
        },
        ringBack: {
          ...extractPos(ringBack),
          w: ringBack.style.width,
          h: ringBack.style.height,
          clip: ringBack.style.clipPath || '',
          occ: ringBack.getAttribute('data-chrome-occluded'),
        },
        quickbar: {
          ...extractPos(overlays.quickbar),
          clip: overlays.quickbar.style.clipPath || '',
          occ: overlays.quickbar.getAttribute('data-chrome-occluded'),
        },
        rail: {
          ...extractPos(scrollRail.element),
          h: scrollRail.element.style.height,
          z: scrollRail.element.style.zIndex,
          slotClip: overlays.railSlot.style.clipPath || '',
          slotOcc: overlays.railSlot.getAttribute('data-chrome-occluded'),
        },
      });
    }

    overlays.destroy();
    layerCtrl.destroy();
    scrollRail.dispose();
    return results;
  }

  const offRes = await snapshotForMode(false);
  const onRes = await snapshotForMode(true);
  assert.deepEqual(onRes, offRes, 'Flag ON coordinates, sizes, and occlusion clip-paths must match Flag OFF identically');
  // Ensure occlusion actually triggered on the back card so occlusion parity is non-vacuous
  assert.equal(onRes[2].itemBack.occ, '1');
  assert.match(onRes[2].itemBack.clip, /^polygon\(evenodd, /);
});

test('4. Flag ON pure pan writes ONLY transform (zero left/top/width/height style mutations after initial frame)', async () => {
  const env = createMockEnv({ camera: { pan: { x: 50, y: 50 }, zoom: 1 } });
  const c1 = env.addCard({ id: 'card-pan', x: 100, y: 100, width: 420, height: 320, zIndex: 40020, active: true });
  const state = { pan: env.camera.pan, zoom: env.camera.zoom, activeEntityId: c1.id };

  let overlays = null;
  const layerCtrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state,
    getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
    initialEnabled: true,
    initialTranslatePosition: true,
  });
  const scrollRail = CardScrollRail.createDeskCardScrollRailController({
    document: env.doc,
    window: env.win,
    layer: env.layer,
    state,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (card) => overlays?.computeRailGeometry?.(card) || null,
    initialTranslatePosition: true,
  });
  overlays = CardChromeOverlays.createCardChromeOverlaysController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    chromeLayerHost: layerCtrl.host,
    state,
    getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
    pinToSideDock: () => {},
    onSyncGeometry: (geom) => scrollRail.syncGeometry(geom),
    initialEnabled: true,
    initialTranslatePosition: true,
  });
  overlays.setFrameCoordinator(layerCtrl);
  layerCtrl.setSyncPartner(overlays);

  layerCtrl.syncNow();
  await scrollRail.syncImmediate();

  // Instrument style writes on item, ring, quickbar, rail during 10 pure pan frames.
  const item = layerCtrl.getItemForCard(c1.id);
  const ring = overlays.getRingForCard(c1.id);
  const qb = overlays.quickbar;
  const rail = scrollRail.element;

  const counts = { item: {}, ring: {}, qb: {}, rail: {} };
  const wrapStyle = (node, bucket) => {
    const prev = node.style;
    const next = makeStyleProxy(bucket);
    Object.assign(next, prev);
    for (const k of Object.keys(bucket)) delete bucket[k];
    node.style = next;
  };
  wrapStyle(item, counts.item);
  wrapStyle(ring, counts.ring);
  wrapStyle(qb, counts.qb);
  wrapStyle(rail, counts.rail);

  for (let i = 1; i <= 10; i += 1) {
    env.camera.pan.x = 50 + i * 12;
    env.camera.pan.y = 50 + i * 7;
    env.syncLayerTransform();
    layerCtrl.syncCameraNow();
  }

  for (const [name, bucket] of Object.entries(counts)) {
    assert.equal(bucket.left || 0, 0, `${name}: zero left writes during pure pan`);
    assert.equal(bucket.top || 0, 0, `${name}: zero top writes during pure pan`);
    assert.equal(bucket.width || 0, 0, `${name}: zero width writes during pure pan`);
    assert.equal(bucket.height || 0, 0, `${name}: zero height writes during pure pan`);
    assert.equal(bucket.transform, 10, `${name}: 10 transform writes across 10 pan frames`);
  }

  overlays.destroy();
  layerCtrl.destroy();
  scrollRail.dispose();
});

test('5. Cause 3: Flag ON reuses precomputed rail screen geometry in syncNow() and computeRailGeometry() with zero getBoundingClientRect, and invalidates on card/camera change', async () => {
  const env = createMockEnv({ camera: { pan: { x: 40, y: 60 }, zoom: 1 } });
  const c1 = env.addCard({ id: 'card-scroll', x: 100, y: 120, width: 420, height: 340, zIndex: 40020, active: true, scrollable: true });
  const state = { pan: env.camera.pan, zoom: env.camera.zoom, activeEntityId: c1.id };

  let computeCalls = 0;
  let overlays = null;
  const layerCtrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state,
    getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
    initialEnabled: true,
    initialTranslatePosition: true,
  });
  const scrollRail = CardScrollRail.createDeskCardScrollRailController({
    document: env.doc,
    window: env.win,
    layer: env.layer,
    state,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (card) => {
      computeCalls += 1;
      return overlays?.computeRailGeometry?.(card) || null;
    },
    initialTranslatePosition: true,
  });
  overlays = CardChromeOverlays.createCardChromeOverlaysController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    chromeLayerHost: layerCtrl.host,
    state,
    getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
    pinToSideDock: () => {},
    onSyncGeometry: (geom) => scrollRail.syncGeometry(geom),
    initialEnabled: true,
    initialTranslatePosition: true,
  });
  overlays.setFrameCoordinator(layerCtrl);
  layerCtrl.setSyncPartner(overlays);

  // Phase 1/2 sync pushes precomputed railGeometry into scrollRail BEFORE syncNow even runs.
  layerCtrl.syncNow();
  env.resetGbcrCounts();
  computeCalls = 0;

  // syncNow (syncImmediate) must reuse precomputed geometry with 0 computeChromeGeometry and 0 GBCR!
  await scrollRail.syncImmediate();
  assert.equal(computeCalls, 0, 'syncNow reuses precomputed rail geometry without calling computeChromeGeometry');
  assert.equal(env.gbcrCounts.cards, 0, 'syncNow triggers 0 card getBoundingClientRect calls');
  assert.equal(env.gbcrCounts.viewport, 0, 'syncNow triggers 0 viewport getBoundingClientRect calls');
  // Expected: left = 40 + 100 + 420 + 8 = 568, top = 60 + 120 = 180
  assert.equal(scrollRail.element.style.left, '0px');
  assert.equal(scrollRail.element.style.top, '0px');
  assert.equal(scrollRail.element.style.transform, 'translate3d(568px, 180px, 0)');

  // Direct overlays.computeRailGeometry(c1) also reuses Phase 1 snapshot with 0 GBCR!
  const directGeom = overlays.computeRailGeometry(c1);
  assert.equal(directGeom.left, 568);
  assert.equal(directGeom.top, 180);
  assert.equal(env.gbcrCounts.cards, 0);
  assert.equal(env.gbcrCounts.viewport, 0);

  // Pan camera via sameframe syncCameraNow -> rail updates & caches new coords -> syncNow still 0 GBCR!
  env.camera.pan.x = 70;
  env.camera.pan.y = 90;
  env.syncLayerTransform();
  layerCtrl.syncCameraNow();
  env.resetGbcrCounts();
  computeCalls = 0;

  await scrollRail.syncImmediate();
  assert.equal(computeCalls, 0, 'syncNow after sameframe pan still reuses precomputed geometry');
  assert.equal(env.gbcrCounts.cards, 0);
  assert.equal(env.gbcrCounts.viewport, 0);
  assert.equal(scrollRail.element.style.transform, 'translate3d(598px, 210px, 0)');

  // Mutate card inline geometry WITHOUT calling syncGeometry -> cache MUST invalidate and re-measure!
  c1.style.left = '150px';
  c1.offsetLeft = 150;
  await scrollRail.syncImmediate();
  assert.equal(computeCalls, 1, 'card inline style change invalidates cache and calls computeChromeGeometry');
  assert.equal(scrollRail.element.style.transform, 'translate3d(648px, 210px, 0)');

  overlays.destroy();
  layerCtrl.destroy();
  scrollRail.dispose();
});

test('6. Dynamic runtime toggle (OFF -> ON -> OFF) and Layer 1 rail fallback clean up inline transform cleanly', async () => {
  const env = createMockEnv({ camera: { pan: { x: 20, y: 30 }, zoom: 1 } });
  const c1 = env.addCard({ id: 'card-toggle', x: 80, y: 90, width: 400, height: 300, zIndex: 40020, active: true });
  const state = { pan: env.camera.pan, zoom: env.camera.zoom, activeEntityId: c1.id };

  let overlays = null;
  const layerCtrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state,
    getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
    initialEnabled: true,
    initialTranslatePosition: false,
  });
  const scrollRail = CardScrollRail.createDeskCardScrollRailController({
    document: env.doc,
    window: env.win,
    layer: env.layer,
    state,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (card) => overlays?.computeRailGeometry?.(card) || null,
    initialTranslatePosition: false,
  });
  overlays = CardChromeOverlays.createCardChromeOverlaysController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    chromeLayerHost: layerCtrl.host,
    state,
    getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
    pinToSideDock: () => {},
    onSyncGeometry: (geom) => scrollRail.syncGeometry(geom),
    initialEnabled: true,
    initialTranslatePosition: false,
  });
  overlays.setFrameCoordinator(layerCtrl);
  layerCtrl.setSyncPartner(overlays);

  // Start OFF
  layerCtrl.syncNow();
  await scrollRail.syncImmediate();
  const item = layerCtrl.getItemForCard(c1.id);
  const ring = overlays.getRingForCard(c1.id);
  assert.equal(item.style.left, '100px');
  assert.equal(item.style.top, '120px');
  assert.equal(item.style.transform, undefined);

  // Toggle ON
  layerCtrl.setTranslatePositionEnabled(true);
  overlays.setTranslatePositionEnabled(true);
  scrollRail.setTranslatePositionEnabled(true);
  env.win.flushRaf();
  assert.equal(env.root.getAttribute(CardChromeLayer.CARD_CHROME_TRANSLATE_ROOT_ATTR), '1');
  assert.equal(item.style.left, '0px');
  assert.equal(item.style.top, '0px');
  assert.equal(item.style.transform, 'translate3d(100px, 120px, 0)');
  assert.equal(ring.style.left, '0px');
  assert.equal(ring.style.top, '0px');
  assert.equal(ring.style.transform, 'translate3d(100px, 120px, 0)');
  assert.equal(overlays.quickbar.style.left, '0px');
  assert.equal(overlays.quickbar.style.top, '0px');
  assert.ok(parseTranslate3d(overlays.quickbar.style.transform));
  assert.equal(scrollRail.element.style.left, '0px');
  assert.equal(scrollRail.element.style.top, '0px');
  assert.equal(scrollRail.element.style.transform, 'translate3d(508px, 120px, 0)');

  // Disable chrome layer while translate is ON -> rail falls back to Layer 1 world coords and clears inline transform!
  overlays.setEnabled(false);
  layerCtrl.setEnabled(false);
  assert.equal(env.root.hasAttribute(CardChromeLayer.CARD_CHROME_TRANSLATE_ROOT_ATTR), false);
  await scrollRail.syncImmediate();
  assert.equal(scrollRail.element.parentNode, env.layer);
  assert.equal(scrollRail.element.style.transform, '');
  assert.equal(scrollRail.element.style.left, '488px'); // world 80 + 400 + 8
  assert.equal(scrollRail.element.style.top, '90px');

  // Re-enable chrome layer, then toggle translate OFF -> left/top restored and inline transform cleared!
  layerCtrl.setEnabled(true);
  overlays.setEnabled(true);
  env.win.flushRaf();
  layerCtrl.setTranslatePositionEnabled(false);
  overlays.setTranslatePositionEnabled(false);
  scrollRail.setTranslatePositionEnabled(false);
  env.win.flushRaf();
  assert.equal(env.root.hasAttribute(CardChromeLayer.CARD_CHROME_TRANSLATE_ROOT_ATTR), false);
  const itemAfter = layerCtrl.getItemForCard(c1.id);
  const ringAfter = overlays.getRingForCard(c1.id);
  assert.equal(itemAfter.style.transform, '');
  assert.equal(itemAfter.style.left, '100px');
  assert.equal(itemAfter.style.top, '120px');
  assert.equal(ringAfter.style.transform, '');
  assert.equal(ringAfter.style.left, '100px');
  assert.equal(ringAfter.style.top, '120px');
  assert.equal(overlays.quickbar.style.transform, '');
  assert.equal(scrollRail.element.style.transform, '');
  assert.equal(scrollRail.element.style.left, '508px');
  assert.equal(scrollRail.element.style.top, '120px');

  overlays.destroy();
  layerCtrl.destroy();
  scrollRail.dispose();
});

test('7. FOCUSTAB offscreen parking uses translate3d when translate flag is ON and left/top when OFF', () => {
  const env = createMockEnv({ camera: { pan: { x: 0, y: 0 }, zoom: 1 } });
  // Place card far offscreen so layout.visible === false
  const cOff = env.addCard({ id: 'card-off', x: 3000, y: 2000, width: 400, height: 300, zIndex: 40010 });
  const state = { pan: env.camera.pan, zoom: env.camera.zoom, activeEntityId: null };

  const layerCtrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state,
    getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
    initialEnabled: true,
    initialFocusTabPolicyEnabled: true,
    initialTranslatePosition: true,
  });

  layerCtrl.syncNow();
  const item = layerCtrl.getItemForCard(cOff.id);
  assert.equal(item.getAttribute('data-chrome-offscreen'), '1');
  assert.equal(item.style.left, '0px');
  assert.equal(item.style.top, '0px');
  assert.equal(item.style.transform, `translate3d(0px, ${CardChromeLayer.CARD_CHROME_OFFSCREEN_PARK_TOP_PX}px, 0)`);

  layerCtrl.setTranslatePositionEnabled(false);
  env.win.flushRaf();
  assert.equal(item.style.transform, '');
  assert.equal(item.style.left, '0px');
  assert.equal(item.style.top, `${CardChromeLayer.CARD_CHROME_OFFSCREEN_PARK_TOP_PX}px`);

  layerCtrl.destroy();
});

// ---------------------------------------------------------------------------------------------
// 임시 이름 (Lane XLATESNAP, 2026-12-15): translate 켜짐에서 크롬 항목·선택 링·빠른 작업 막대의 translate 값을
// 창의 devicePixelRatio 격자(Math.round(v * dpr) / dpr)에 맞추는 시험. 꺼짐은 이전과 값이 같아야 한다(음성 대조).
// ---------------------------------------------------------------------------------------------

function installMockDevicePixelRatio(win, initial) {
  let dpr = initial;
  let reads = 0;
  const queries = [];
  Object.defineProperty(win, 'devicePixelRatio', {
    configurable: true,
    get() { reads += 1; return dpr; },
  });
  win.matchMedia = (text) => {
    const q = {
      text,
      matches: true,
      listeners: new Set(),
      addEventListener(type, fn) { if (type === 'change') q.listeners.add(fn); },
      removeEventListener(type, fn) { if (type === 'change') q.listeners.delete(fn); },
    };
    queries.push(q);
    return q;
  };
  return {
    set(v) { dpr = v; },
    reads: () => reads,
    queries,
    liveListeners: () => queries.reduce((n, q) => n + q.listeners.size, 0),
    fireChange() {
      // 순회 중 새 구독(새 DPR 질의)이 늘어나므로 시작 시점의 목록만 돈다.
      for (const q of [...queries]) for (const fn of [...q.listeners]) fn({ matches: false });
    },
  };
}

function mountSnapStack(env, { translateOn, wired = true }) {
  // 겹치는 카드 두 장: 뒤 카드는 가림 clip-path 가 걸린다.
  const cFront = env.addCard({ id: 'card-front', x: 100.3, y: 80.9, width: 420, height: 340, zIndex: 40020, active: true });
  const cBack = env.addCard({ id: 'card-back', x: 303.7, y: 140.4, width: 400, height: 320, zIndex: 40010, selected: true });
  const state = { pan: env.camera.pan, zoom: env.camera.zoom, activeEntityId: cFront.id };
  let overlays = null;
  const layerCtrl = CardChromeLayer.createCardChromeLayerController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    state,
    getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
    initialEnabled: true,
    initialTranslatePosition: translateOn,
  });
  const scrollRail = CardScrollRail.createDeskCardScrollRailController({
    document: env.doc,
    window: env.win,
    layer: env.layer,
    state,
    getChromeHost: () => overlays?.getRailHost?.() || null,
    computeChromeGeometry: (card) => overlays?.computeRailGeometry?.(card) || null,
    initialTranslatePosition: translateOn,
  });
  overlays = CardChromeOverlays.createCardChromeOverlaysController({
    window: env.win,
    document: env.doc,
    viewport: env.viewport,
    layer: env.layer,
    chromeLayerHost: layerCtrl.host,
    state,
    getCamera: () => ({ pan: { x: env.camera.pan.x, y: env.camera.pan.y }, zoom: env.camera.zoom }),
    pinToSideDock: () => {},
    onSyncGeometry: (geom) => scrollRail.syncGeometry(geom),
    occlusionHelpers: {
      computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
      collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
      outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX,
      attr: CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR,
    },
    initialEnabled: true,
    initialTranslatePosition: translateOn,
  });
  if (wired) {
    // wired=false: 층과 오버레이가 서로의 동기화를 대신 일으키지 못하게 따로 둔다(각자의 감시자만 시험한다).
    overlays.setFrameCoordinator(layerCtrl);
    layerCtrl.setSyncPartner(overlays);
  }
  return {
    cFront,
    cBack,
    layerCtrl,
    overlays,
    scrollRail,
    destroy() {
      overlays.destroy();
      layerCtrl.destroy();
      scrollRail.dispose();
    },
  };
}

// 한 장면에서 위치·크기·가림 값을 모은다(꺼짐이면 left/top, 켜짐이면 translate3d 의 x/y).
function collectSnapSnapshot(stack, translateOn) {
  const { layerCtrl, overlays, cFront, cBack } = stack;
  const pos = (el) => {
    if (translateOn) {
      assert.equal(el.style.left, '0px');
      assert.equal(el.style.top, '0px');
      const parsed = parseTranslate3d(el.style.transform);
      assert.ok(parsed, `expected translate3d(...), got ${JSON.stringify(el.style.transform)}`);
      return parsed;
    }
    return { x: parseFloat(el.style.left), y: parseFloat(el.style.top) };
  };
  const rest = (el) => ({
    w: el.style.width,
    h: el.style.height,
    clip: el.style.clipPath || '',
    occ: el.getAttribute('data-chrome-occluded'),
  });
  const out = {};
  for (const [name, el] of [
    ['itemFront', layerCtrl.getItemForCard(cFront.id)],
    ['itemBack', layerCtrl.getItemForCard(cBack.id)],
    ['ringFront', overlays.getRingForCard(cFront.id)],
    ['ringBack', overlays.getRingForCard(cBack.id)],
  ]) {
    out[name] = { ...pos(el), ...rest(el) };
  }
  out.quickbar = { ...pos(overlays.quickbar), clip: overlays.quickbar.style.clipPath || '' };
  return out;
}

const SNAP_POSES = [
  { zoom: 0.7, panX: 13.37, panY: 22.61 },
  { zoom: 1.0, panX: 15.5, panY: 22.5 },
  { zoom: 0.3, panX: -35.4, panY: 44.2 },
  { zoom: 1.3, panX: 7.77, panY: -9.13 },
];

async function runSnapScene({ translateOn, dpr, pose }) {
  const env = createMockEnv({ camera: { pan: { x: pose.panX, y: pose.panY }, zoom: pose.zoom } });
  const dprMock = dpr === undefined ? null : installMockDevicePixelRatio(env.win, dpr);
  const stack = mountSnapStack(env, { translateOn });
  stack.layerCtrl.syncNow();
  await stack.scrollRail.syncImmediate();
  const snapshot = collectSnapSnapshot(stack, translateOn);
  const info = { reads: dprMock ? dprMock.reads() : 0, queries: dprMock ? dprMock.queries.length : 0 };
  stack.destroy();
  return { snapshot, info };
}

test('8. XLATESNAP negative control: Flag OFF values are identical with or without a devicePixelRatio, and devicePixelRatio is never read nor watched', async () => {
  for (const pose of SNAP_POSES) {
    const bare = await runSnapScene({ translateOn: false, dpr: undefined, pose });
    for (const dpr of [1, 1.25, 1.5, 2]) {
      const withDpr = await runSnapScene({ translateOn: false, dpr, pose });
      assert.deepEqual(withDpr.snapshot, bare.snapshot, `Flag OFF must not depend on devicePixelRatio (dpr=${dpr}, zoom=${pose.zoom})`);
      assert.equal(withDpr.info.reads, 0, `Flag OFF must not read devicePixelRatio (dpr=${dpr})`);
      assert.equal(withDpr.info.queries, 0, `Flag OFF must not create a matchMedia watcher (dpr=${dpr})`);
    }
  }
  // 분수 위치가 실제로 나왔는지(꺼짐 값이 정수가 아님)도 확인해 시험이 공허하지 않게 한다.
  const probe = await runSnapScene({ translateOn: false, dpr: 1.5, pose: SNAP_POSES[0] });
  assert.equal(probe.snapshot.itemFront.x, 83.6);
  assert.equal(probe.snapshot.itemFront.y, 79.2);
});

test('9. XLATESNAP Flag ON: fractional positions land on the device pixel grid (Math.round(v * dpr) / dpr) for items, rings, and quickbar at DPR 1/1.25/1.5/2; size and occlusion are unchanged', async () => {
  let checkedAligned = 0;
  let sawMovedValue = 0;
  for (const dpr of [1, 1.25, 1.5, 2]) {
    for (const pose of SNAP_POSES) {
      const off = (await runSnapScene({ translateOn: false, dpr, pose })).snapshot;
      const on = (await runSnapScene({ translateOn: true, dpr, pose })).snapshot;
      for (const name of Object.keys(off)) {
        const expectedX = Math.round(off[name].x * dpr) / dpr;
        const expectedY = Math.round(off[name].y * dpr) / dpr;
        assert.equal(on[name].x, expectedX, `${name}.x at dpr=${dpr} zoom=${pose.zoom}`);
        assert.equal(on[name].y, expectedY, `${name}.y at dpr=${dpr} zoom=${pose.zoom}`);
        assert.ok(Math.abs(on[name].x * dpr - Math.round(on[name].x * dpr)) < 1e-9, `${name}.x on grid`);
        assert.ok(Math.abs(on[name].y * dpr - Math.round(on[name].y * dpr)) < 1e-9, `${name}.y on grid`);
        assert.ok(Math.abs(on[name].x - off[name].x) <= 0.5 / dpr + 1e-9, `${name}.x moves at most half a device pixel`);
        assert.ok(Math.abs(on[name].y - off[name].y) <= 0.5 / dpr + 1e-9, `${name}.y moves at most half a device pixel`);
        checkedAligned += 2;
        if (on[name].x !== off[name].x || on[name].y !== off[name].y) sawMovedValue += 1;
        // 크기·가림은 그대로(꺼짐과 같다). 빠른 작업 막대는 폭·높이를 비교 대상에서 뺀다(모의 창에서 측정되지 않음).
        for (const key of ['w', 'h', 'clip', 'occ']) {
          if (key in off[name]) assert.equal(on[name][key], off[name][key], `${name}.${key} unchanged at dpr=${dpr} zoom=${pose.zoom}`);
        }
      }
    }
  }
  assert.ok(checkedAligned > 100, 'many aligned values checked');
  assert.ok(sawMovedValue > 0, 'at least one fractional value was actually moved onto the grid (non-vacuous)');
  // 가림이 실제로 걸린 장면에서 확인한다(비공허).
  const occScene = (await runSnapScene({ translateOn: true, dpr: 1.5, pose: SNAP_POSES[1] })).snapshot;
  assert.equal(occScene.itemBack.occ, '1');
  assert.match(occScene.itemBack.clip, /^polygon\(evenodd, /);
});

test('10. XLATESNAP re-snaps when devicePixelRatio changes (matchMedia change), and removes its watchers on toggle OFF and destroy', async () => {
  const env = createMockEnv({ camera: { pan: { x: 13.37, y: 22.61 }, zoom: 0.7 } });
  const dprMock = installMockDevicePixelRatio(env.win, 1);
  const stack = mountSnapStack(env, { translateOn: true });
  stack.layerCtrl.syncNow();
  await stack.scrollRail.syncImmediate();
  const itemFront = stack.layerCtrl.getItemForCard(stack.cFront.id);
  const ringFront = stack.overlays.getRingForCard(stack.cFront.id);
  assert.equal(parseTranslate3d(itemFront.style.transform).x, Math.round(83.6 * 1) / 1);
  // 층과 오버레이가 각각 해상도 변화를 구독한다(DPR 1).
  assert.deepEqual(dprMock.queries.map(q => q.text), ['(resolution: 1dppx)', '(resolution: 1dppx)']);
  assert.equal(dprMock.liveListeners(), 2);

  dprMock.set(1.5);
  dprMock.fireChange();
  env.win.flushRaf();
  const expectedX = Math.round(83.6 * 1.5) / 1.5;
  const expectedY = Math.round(79.2 * 1.5) / 1.5;
  assert.equal(itemFront.style.transform, `translate3d(${expectedX}px, ${expectedY}px, 0)`);
  assert.equal(ringFront.style.transform, `translate3d(${expectedX}px, ${expectedY}px, 0)`);
  // 새 DPR 로 다시 구독하고 옛 구독은 지운다(리스너 수 2 유지).
  assert.equal(dprMock.queries.length, 4);
  assert.deepEqual(dprMock.queries.slice(2).map(q => q.text), ['(resolution: 1.5dppx)', '(resolution: 1.5dppx)']);
  assert.equal(dprMock.liveListeners(), 2);

  // 켬 -> 끔: 구독이 없어지고 left/top 으로 복귀, devicePixelRatio 를 더 읽지 않는다.
  stack.layerCtrl.setTranslatePositionEnabled(false);
  stack.overlays.setTranslatePositionEnabled(false);
  stack.scrollRail.setTranslatePositionEnabled(false);
  env.win.flushRaf();
  assert.equal(dprMock.liveListeners(), 0);
  assert.equal(itemFront.style.transform, '');
  assert.equal(itemFront.style.left, '83.6px');
  assert.equal(itemFront.style.top, '79.2px');
  const readsAfterOff = dprMock.reads();
  stack.layerCtrl.syncNow();
  env.win.flushRaf();
  assert.equal(dprMock.reads(), readsAfterOff, 'Flag OFF never reads devicePixelRatio again');

  // 다시 켬 -> 구독이 다시 생기고, destroy 하면 모두 사라진다.
  stack.layerCtrl.setTranslatePositionEnabled(true);
  stack.overlays.setTranslatePositionEnabled(true);
  assert.equal(dprMock.liveListeners(), 2);
  stack.destroy();
  assert.equal(dprMock.liveListeners(), 0);
});

test('10b. XLATESNAP the layer and the overlays each re-snap through their own watcher when only devicePixelRatio changes (not wired to each other, no resize event)', async () => {
  const env = createMockEnv({ camera: { pan: { x: 13.37, y: 22.61 }, zoom: 0.7 } });
  const dprMock = installMockDevicePixelRatio(env.win, 1);
  const stack = mountSnapStack(env, { translateOn: true, wired: false });
  stack.layerCtrl.syncNow();
  stack.overlays.syncNow();
  env.win.flushRaf();
  const itemFront = stack.layerCtrl.getItemForCard(stack.cFront.id);
  const ringFront = stack.overlays.getRingForCard(stack.cFront.id);
  assert.equal(itemFront.style.transform, `translate3d(${Math.round(83.6 * 1) / 1}px, ${Math.round(79.2 * 1) / 1}px, 0)`);
  assert.equal(ringFront.style.transform, `translate3d(${Math.round(83.6 * 1) / 1}px, ${Math.round(79.2 * 1) / 1}px, 0)`);

  // 해상도 변화 알림만 보낸다(창 resize 이벤트는 보내지 않는다). 각 모듈의 감시자가 스스로 다시 맞춰야 한다.
  dprMock.set(1.5);
  dprMock.fireChange();
  env.win.flushRaf();
  const expectedX = Math.round(83.6 * 1.5) / 1.5;
  const expectedY = Math.round(79.2 * 1.5) / 1.5;
  assert.equal(itemFront.style.transform, `translate3d(${expectedX}px, ${expectedY}px, 0)`, 'layer watcher re-syncs by itself');
  assert.equal(ringFront.style.transform, `translate3d(${expectedX}px, ${expectedY}px, 0)`, 'overlays watcher re-syncs by itself');
  stack.destroy();
  assert.equal(dprMock.liveListeners(), 0);
});

test('11. XLATESNAP leaves values unsnapped when devicePixelRatio is missing or not a finite positive number; pure formatters agree between Layer and Overlays', () => {
  assert.equal(CardChromeLayer.formatCardChromeTranslate3d(1.234, 5.678), 'translate3d(1.234px, 5.678px, 0)');
  assert.equal(CardChromeOverlays.formatOverlayTranslate3d(1.234, 5.678), 'translate3d(1.234px, 5.678px, 0)');
  for (const bad of [undefined, null, 0, -1, NaN, Infinity, '1.5']) {
    assert.equal(CardChromeLayer.formatCardChromeTranslate3d(1.234, 5.678, bad), 'translate3d(1.234px, 5.678px, 0)', `layer dpr=${String(bad)}`);
    assert.equal(CardChromeOverlays.formatOverlayTranslate3d(1.234, 5.678, bad), 'translate3d(1.234px, 5.678px, 0)', `overlay dpr=${String(bad)}`);
  }
  assert.equal(CardChromeLayer.formatCardChromeTranslate3d(1.234, 5.678, 2), 'translate3d(1px, 5.5px, 0)');
  assert.equal(CardChromeLayer.formatCardChromeTranslate3d(1.234, 5.678, 1.5), 'translate3d(1.3333333333333333px, 6px, 0)');
  assert.equal(CardChromeLayer.formatCardChromeTranslate3d(NaN, Infinity, 1.5), 'translate3d(0px, 0px, 0)');
  for (const dpr of [1, 1.25, 1.5, 1.75, 2, 3]) {
    for (const [x, y] of [[0, 0], [83.6, 79.2], [-35.4, 44.2], [1234.5, -9.13], [0.1, 0.9]]) {
      assert.equal(
        CardChromeOverlays.formatOverlayTranslate3d(x, y, dpr),
        CardChromeLayer.formatCardChromeTranslate3d(x, y, dpr),
        `formatters agree at dpr=${dpr} (${x}, ${y})`,
      );
    }
  }
  assert.equal(CardChromeLayer.readCardChromeDevicePixelRatio({ devicePixelRatio: 1.5 }), 1.5);
  assert.equal(CardChromeLayer.readCardChromeDevicePixelRatio({}), null);
  assert.equal(CardChromeLayer.readCardChromeDevicePixelRatio({ devicePixelRatio: 0 }), null);
  assert.equal(CardChromeLayer.snapCardChromeValueToDevicePixel(83.6, 1.5), 125 / 1.5);
  assert.equal(CardChromeLayer.snapCardChromeValueToDevicePixel(83.6, 0), 83.6);
});

test('12. XLATESNAP Flag ON without a usable devicePixelRatio writes the same unsnapped values as before (mock window without devicePixelRatio)', async () => {
  for (const pose of SNAP_POSES) {
    const off = (await runSnapScene({ translateOn: false, dpr: undefined, pose })).snapshot;
    const on = (await runSnapScene({ translateOn: true, dpr: undefined, pose })).snapshot;
    for (const name of Object.keys(off)) {
      assert.equal(on[name].x, off[name].x, `${name}.x parity without dpr (zoom=${pose.zoom})`);
      assert.equal(on[name].y, off[name].y, `${name}.y parity without dpr (zoom=${pose.zoom})`);
    }
  }
});
