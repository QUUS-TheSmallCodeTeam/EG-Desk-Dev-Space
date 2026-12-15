// 임시 이름 (Lane PERFOCC, 2026-12-15): EGDESK_CARD_CHROME_OCCLUSION_CACHE (default off) unit tests.
// Verifies:
//   - Flag registration & default-off gating across Layer, Overlays, bridge, and uc.js.
//   - Flag OFF negative control: identical clip-path and data-chrome-occluded values vs reference,
//     full overlayOccluders rebuild, and full useFastCamera bypass on dirtyMetadataIds.
//   - Flag ON pure pan (30 & 60 cards, 0.3x & 1.0x, realistic sizes and fractional pan deltas):
//     0 layer computeChromeOcclusion calls, 0 overlayOccluders rebuilds, 0 overlay occlusion calls.
//   - Flag ON invalidation (>= 1 recomputation) on every condition:
//     zoom, card move, card resize, zIndex change, card open/close (add/remove), minimize,
//     focus view enter/exit, board switch, look on/off (default + keepInLookOff), layer detach/attach.
//   - Flag ON vs OFF exact final clip-path & data-chrome-occluded equivalence across chrome bars,
//     selection rings, viewport-origin scroll rail slot (including occluded rail pan), and quickbar
//     (including viewport-edge/dock clamping).
//   - Flag ON partial dirtyMetadataIds: updates only the dirty card while keeping useFastCamera
//     active (0 getBoundingClientRect) for all other clean cards.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as CardChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeElement(tagName, { id = '', className = '' } = {}) {
  const attrs = new Map();
  const classSet = new Set(String(className || '').split(/\s+/).filter(Boolean));
  const listeners = new Map();
  const el = {
    tagName: tagName.toUpperCase(),
    localName: tagName.toLowerCase(),
    id,
    hidden: false,
    dataset: {},
    style: {
      setProperty(k, v) { this[k] = v; },
      getPropertyValue(k) { return this[k] || ''; },
    },
    children: [],
    parentNode: null,
    get parentElement() { return this.parentNode; },
    isConnected: false,
    textContent: '',
    title: '',
    offsetWidth: 0,
    offsetHeight: 0,
    offsetLeft: 0,
    offsetTop: 0,
    get className() { return [...classSet].join(' '); },
    set className(v) {
      classSet.clear();
      for (const s of String(v || '').split(/\s+/)) if (s) classSet.add(s);
    },
    classList: {
      add(...names) { names.forEach(n => classSet.add(n)); },
      remove(...names) { names.forEach(n => classSet.delete(n)); },
      contains(name) { return classSet.has(name); },
      toggle(name, force) {
        const next = force === undefined ? !classSet.has(name) : Boolean(force);
        if (next) classSet.add(name);
        else classSet.delete(name);
        return next;
      },
    },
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
        if (part.startsWith('.')) return classSet.has(part.slice(1));
        if (part.startsWith('#')) return this.id === part.slice(1);
        if (part.startsWith('[data-testid="')) {
          return this.getAttribute('data-testid') === part.slice(14, -2);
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
  return el;
}

function createFakeMutationObserverClass() {
  const instances = [];
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.targets = [];
      instances.push(this);
    }
    observe(target, opts) {
      this.targets.push({ target, opts });
    }
    disconnect() {
      this.targets = [];
    }
  }
  const notify = (target, record = { type: 'attributes', attributeName: 'style', target }) => {
    const rec = { ...record, target: record.target || target };
    for (const inst of instances.slice()) {
      const match = inst.targets.some((t) => {
        if (t.target === target) return true;
        if (t.opts?.subtree && typeof t.target.contains === 'function' && t.target.contains(target)) return true;
        return false;
      });
      if (match) inst.cb([rec], inst);
    }
  };
  return { FakeMutationObserver, notify, instances };
}

function createDeskFixture({
  cardCount = 30,
  zoom = 0.3,
  occlusionCache = false,
  keepInLookOff = false,
  realisticSizes = true,
  activeCardIdx = 0,
  overlapActiveRail = false,
} = {}) {
  const { FakeMutationObserver, notify } = createFakeMutationObserverClass();
  const root = makeElement('html', { className: 'egd-design-virtual' });
  root.isConnected = true;

  const viewport = makeElement('div', { id: 'egd-canvas-viewport' });
  const layer = makeElement('div', { id: 'egd-canvas-layer' });
  const dock = makeElement('div', { id: 'egd-dock' });
  root.appendChild(viewport);
  root.appendChild(dock);
  viewport.appendChild(layer);

  const camera = { pan: { x: 160, y: 160 }, zoom };
  const setLayerTransform = () => {
    layer.style.transform = `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.zoom})`;
  };
  setLayerTransform();

  const gbcrCounts = { viewport: 0, cards: 0, byCardId: new Map(), dock: 0 };
  const vpSize = { w: 1280, h: 720 };
  viewport.getBoundingClientRect = () => {
    gbcrCounts.viewport += 1;
    return { left: 0, top: 0, width: vpSize.w, height: vpSize.h, right: vpSize.w, bottom: vpSize.h };
  };
  dock.getBoundingClientRect = () => {
    gbcrCounts.dock += 1;
    return { left: 440, top: vpSize.h - 64, width: 400, height: 48, right: 840, bottom: vpSize.h - 16 };
  };

  const byId = new Map([
    ['egd-canvas-viewport', viewport],
    ['egd-canvas-layer', layer],
    ['egd-dock', dock],
  ]);

  const doc = {
    documentElement: root,
    head: root,
    createElement(tag) {
      const node = makeElement(tag);
      return node;
    },
    getElementById(id) {
      if (byId.has(id)) return byId.get(id);
      const walk = (n) => {
        if (n.id === id) return n;
        for (const ch of n.children || []) {
          const f = walk(ch);
          if (f) return f;
        }
        return null;
      };
      return walk(root);
    },
  };

  const rafQueue = [];
  let nextRaf = 1;
  const win = {
    get innerWidth() { return vpSize.w; },
    get innerHeight() { return vpSize.h; },
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame(cb) {
      const id = nextRaf++;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame(id) {
      const idx = rafQueue.findIndex(r => r.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    getComputedStyle(el) {
      return {
        visibility: el?.style?.visibility || 'visible',
        opacity: el?.style?.opacity ?? '1',
        zIndex: el?.style?.zIndex || 'auto',
      };
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const makeCard = (id, { x, y, w, h, z, active = false, selected = false, titleText = id } = {}) => {
    const cls = ['egd-canvas-card'];
    if (active) cls.push('egd-entity-active');
    if (selected) cls.push('egd-entity-selected');
    const card = makeElement('div', { id, className: cls.join(' ') });
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
    card.style.width = `${w}px`;
    card.style.height = `${h}px`;
    card.style.zIndex = String(z);
    const hdr = makeElement('div', { className: 'egd-card-header' });
    const title = makeElement('span', { className: 'egd-desk-window-identity' });
    title.textContent = titleText;
    hdr.appendChild(title);
    card.appendChild(hdr);
    card._titleEl = title;
    card._headerEl = hdr;
    card.getBoundingClientRect = () => {
      gbcrCounts.cards += 1;
      gbcrCounts.byCardId.set(card.id, (gbcrCounts.byCardId.get(card.id) || 0) + 1);
      if (card.hidden || card.style.display === 'none') {
        return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
      }
      const wx = parseFloat(card.style.left) || 0;
      const wy = parseFloat(card.style.top) || 0;
      const ww = parseFloat(card.style.width) || 0;
      const wh = parseFloat(card.style.height) || 0;
      const l = wx * camera.zoom + camera.pan.x;
      const t = wy * camera.zoom + camera.pan.y;
      const rw = ww * camera.zoom;
      const rh = wh * camera.zoom;
      return { left: l, top: t, width: rw, height: rh, right: l + rw, bottom: t + rh };
    };
    return card;
  };

  const cols = Math.ceil(Math.sqrt(cardCount));
  const cards = [];
  for (let i = 0; i < cardCount; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const w = realisticSizes ? (420 + (i % 7)) : 420;
    const h = realisticSizes ? (280 + (i % 5)) : 280;
    let x = col * 320 + (row % 2) * 35 + (realisticSizes ? (i % 3) : 0);
    let y = row * 210 + (col % 2) * 25;
    // Optionally place card-1 directly overlapping card-0's right-side scroll rail and chrome bar.
    if (overlapActiveRail && i === 1 && cards[0]) {
      x = parseFloat(cards[0].style.left) + parseFloat(cards[0].style.width) - 80;
      y = parseFloat(cards[0].style.top) - 20;
    }
    const card = makeCard(`card-${i}`, {
      x,
      y,
      w,
      h,
      z: 10 + i,
      active: i === activeCardIdx,
      selected: i === activeCardIdx,
      titleText: `Card ${i}`,
    });
    layer.appendChild(card);
    byId.set(card.id, card);
    cards.push(card);
  }

  let lookOnState = true;
  const state = {
    activeEntityId: `card-${activeCardIdx}`,
    pan: camera.pan,
    zoom: camera.zoom,
    cardFullscreen: null,
    boards: { activeProjectionId: 'board-a', projections: {} },
    boardSelectionRevision: 1,
  };

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => camera,
    initialEnabled: true,
    initialOcclusionCache: occlusionCache,
    initialKeepInLookOff: keepInLookOff,
    isLookOn: () => lookOnState,
    onActiveChange: (active) => { overlays?.setEnabled?.(active); },
  });

  const overlays = CardChromeOverlays.createCardChromeOverlaysController({
    window: win,
    document: doc,
    viewport,
    layer,
    chromeLayerHost: ctrl.host,
    state,
    getCamera: () => camera,
    initialEnabled: true,
    initialOcclusionCache: occlusionCache,
    isLookOn: () => lookOnState,
    occlusionHelpers: {
      computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
      collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
      outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX,
      attr: CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR,
    },
  });

  ctrl.setSyncPartner(overlays);
  overlays.setFrameCoordinator(ctrl);

  const flushRaf = () => {
    while (rafQueue.length > 0) {
      const next = rafQueue.shift();
      next.cb();
    }
  };

  const resetGbcr = () => {
    gbcrCounts.viewport = 0;
    gbcrCounts.cards = 0;
    gbcrCounts.byCardId.clear();
    gbcrCounts.dock = 0;
  };

  const snapshotOcclusionDom = () => {
    const items = {};
    for (const c of cards) {
      const item = ctrl.getItemForCard(c.id);
      if (!item || item.hidden) continue;
      items[c.id] = {
        clipPath: item.style.clipPath || '',
        occluded: item.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR) || '0',
      };
    }
    const rings = {};
    for (const c of cards) {
      const ring = overlays.getRingForCard(c.id);
      if (!ring) continue;
      rings[c.id] = {
        clipPath: ring.style.clipPath || '',
        occluded: ring.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR) || '0',
      };
    }
    const rail = {
      clipPath: overlays.railSlot.style.clipPath || '',
      occluded: overlays.railSlot.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR) || '0',
    };
    const quickbar = {
      hidden: Boolean(overlays.quickbar.hidden),
      clipPath: overlays.quickbar.style.clipPath || '',
      occluded: overlays.quickbar.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR) || '0',
    };
    return { items, rings, rail, quickbar };
  };

  const setLookOn = (next) => {
    lookOnState = Boolean(next);
    root.classList.toggle('egd-design-virtual', lookOnState);
    ctrl.refreshLook();
  };

  return {
    root,
    viewport,
    layer,
    dock,
    doc,
    win,
    camera,
    state,
    cards,
    byId,
    ctrl,
    overlays,
    gbcrCounts,
    vpSize,
    makeCard,
    setLayerTransform,
    notify,
    flushRaf,
    resetGbcr,
    snapshotOcclusionDom,
    setLookOn,
    destroy() {
      overlays.destroy();
      ctrl.destroy();
    },
  };
}

test('1. PERFOCC flag registration, exports, and default-off gating', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_OCCLUSION_CACHE_FLAG, 'EGDESK_CARD_CHROME_OCCLUSION_CACHE');
  assert.equal(CardChromeLayer.CARD_CHROME_OCCLUSION_CACHE_CAPABILITY, 'cardChromeOcclusionCache');
  assert.equal(CardChromeOverlays.CARD_CHROME_OCCLUSION_CACHE_FLAG, 'EGDESK_CARD_CHROME_OCCLUSION_CACHE');
  assert.equal(CardChromeOverlays.CARD_CHROME_OCCLUSION_CACHE_CAPABILITY, 'cardChromeOcclusionCache');

  for (const offVal of [undefined, null, {}, { capabilities: {} }, { capabilities: { cardChromeOcclusionCache: false } }, { capabilities: { cardChromeOcclusionCache: 'on' } }, { capabilities: { cardChromeOcclusionCache: 1 } }]) {
    assert.equal(CardChromeLayer.isCardChromeOcclusionCacheCapEnabled(offVal), false);
    assert.equal(CardChromeOverlays.isCardChromeOcclusionCacheCapEnabled(offVal), false);
  }
  assert.equal(CardChromeLayer.isCardChromeOcclusionCacheCapEnabled({ capabilities: { cardChromeOcclusionCache: true } }), true);
  assert.equal(CardChromeOverlays.isCardChromeOcclusionCacheCapEnabled({ capabilities: { cardChromeOcclusionCache: true } }), true);

  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_CARD_CHROME_OCCLUSION_CACHE'), 'BRIDGE_COMPOSITION.notReproduced.flags includes EGDESK_CARD_CHROME_OCCLUSION_CACHE');

  const bridgeSrc = fs.readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8');
  assert.match(bridgeSrc, /process\.env\.EGDESK_CARD_CHROME_OCCLUSION_CACHE === 'on' \? \{ cardChromeOcclusionCache: true \} : \{\}/);

  const ucSrc = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.match(ucSrc, /cardChromeOcclusionCacheCapEnabled/);
  assert.match(ucSrc, /setOcclusionCacheEnabled/);
  assert.match(ucSrc, /initialOcclusionCache/);
});

test('2. PERFOCC OFF negative control vs ON pure pan (30 & 60 cards, 0.3x & 1.0x): ON does 0 recomputations while matching OFF clip-path and data-chrome-occluded', () => {
  const configs = [
    { name: '30c z=0.3 frac-pan', cardCount: 30, zoom: 0.3, panDx: 18.3, panDy: 12.7 },
    { name: '60c z=0.3 frac-pan', cardCount: 60, zoom: 0.3, panDx: 18.3, panDy: 12.7 },
    { name: '30c z=1.0 frac-pan', cardCount: 30, zoom: 1.0, panDx: 22.3, panDy: 14.7 },
    { name: '60c z=1.0 frac-pan', cardCount: 60, zoom: 1.0, panDx: 22.3, panDy: 14.7 },
  ];

  for (const cfg of configs) {
    const offFx = createDeskFixture({ cardCount: cfg.cardCount, zoom: cfg.zoom, occlusionCache: false, overlapActiveRail: true });
    const onFx = createDeskFixture({ cardCount: cfg.cardCount, zoom: cfg.zoom, occlusionCache: true, overlapActiveRail: true });
    try {
      assert.equal(offFx.ctrl.isOcclusionCacheEnabled(), false);
      assert.equal(onFx.ctrl.isOcclusionCacheEnabled(), true);

      // Warmup full sync + 1 initial pan sweep to ensure all cards seen during back-and-forth pan are evaluated.
      offFx.ctrl.syncNow();
      onFx.ctrl.syncNow();

      // Confirm initial occlusion state matches byte-for-byte and active card actually has occlusion.
      const initOff = offFx.snapshotOcclusionDom();
      const initOn = onFx.snapshotOcclusionDom();
      assert.deepEqual(initOn, initOff, `${cfg.name}: initial occlusion matches`);
      assert.equal(initOn.rail.occluded, '1', `${cfg.name}: active card rail is occluded so viewport-origin rail translation is exercised`);

      // For 1.0x pan where offscreen cards can enter during forward pan, do a small pure-pan loop keeping same visible set
      // (or full 60f round trip for 0.3x where all cards stay in view).
      const smallStep = cfg.zoom === 1.0;
      const dx = smallStep ? 3.3 : cfg.panDx;
      const dy = smallStep ? 2.7 : cfg.panDy;

      offFx.ctrl.resetOcclusionCacheStats();
      offFx.overlays.resetOcclusionCacheStats();
      onFx.ctrl.resetOcclusionCacheStats();
      onFx.overlays.resetOcclusionCacheStats();

      const frames = 60;
      for (let f = 0; f < frames; f += 1) {
        const dir = f < 30 ? 1 : -1;
        for (const fx of [offFx, onFx]) {
          fx.camera.pan.x += dx * dir;
          fx.camera.pan.y += dy * dir;
          fx.setLayerTransform();
          fx.ctrl.syncCameraNow();
        }
      }

      const offL = offFx.ctrl.getOcclusionCacheStats();
      const offO = offFx.overlays.getOcclusionCacheStats();
      const onL = onFx.ctrl.getOcclusionCacheStats();
      const onO = onFx.overlays.getOcclusionCacheStats();

      // OFF negative control: still recomputes every frame on non-dyadic / fractional pan and rebuilds overlayOccluders every frame.
      assert.ok(offL.layerComputeCalls > 0, `${cfg.name}: OFF still computes layer occlusion (${offL.layerComputeCalls})`);
      assert.equal(offO.overlayOccludersBuildCount, frames, `${cfg.name}: OFF rebuilds overlayOccluders every frame`);
      assert.ok(offO.overlayComputeCalls >= frames, `${cfg.name}: OFF computes overlay occlusion every frame`);

      // ON: 0 layer recomputations, 0 overlayOccluders rebuilds, 0 overlay occlusion recomputations during pure pan!
      assert.equal(onL.layerComputeCalls, 0, `${cfg.name}: ON has 0 layer computeChromeOcclusion calls during pure pan`);
      assert.ok(onL.layerReuseHits > 0, `${cfg.name}: ON reused layer occlusion (${onL.layerReuseHits})`);
      assert.equal(onO.overlayOccludersBuildCount, 0, `${cfg.name}: ON has 0 overlayOccluders rebuilds during pure pan`);
      assert.equal(onO.overlayComputeCalls, 0, `${cfg.name}: ON has 0 overlay occlusion recomputations during pure pan`);
      assert.ok(onO.overlayReuseHits > 0, `${cfg.name}: ON reused overlay occlusion (${onO.overlayReuseHits})`);

      // Final occlusion DOM matches OFF byte-for-byte (including occluded rail clipPath and quickbar).
      assert.deepEqual(onFx.snapshotOcclusionDom(), offFx.snapshotOcclusionDom(), `${cfg.name}: final occlusion matches OFF`);
    } finally {
      offFx.destroy();
      onFx.destroy();
    }
  }
});

test('3. PERFOCC ON: every invalidation condition triggers >= 1 recomputation and matches OFF final occlusion', () => {
  const offFx = createDeskFixture({ cardCount: 16, zoom: 0.3, occlusionCache: false, overlapActiveRail: true });
  const onFx = createDeskFixture({ cardCount: 16, zoom: 0.3, occlusionCache: true, overlapActiveRail: true });

  const primePurePan = () => {
    for (const fx of [offFx, onFx]) {
      fx.camera.pan.x += 5.3;
      fx.camera.pan.y += 3.7;
      fx.setLayerTransform();
      fx.ctrl.syncCameraNow();
    }
    onFx.ctrl.resetOcclusionCacheStats();
    onFx.overlays.resetOcclusionCacheStats();
  };

  const assertInvalidatedAndEquivalent = (label, { expectOverlay = true } = {}) => {
    const onL = onFx.ctrl.getOcclusionCacheStats();
    const onO = onFx.overlays.getOcclusionCacheStats();
    assert.ok(onL.layerComputeCalls >= 1, `${label}: layer occlusion recomputed >= 1 (got ${onL.layerComputeCalls})`);
    if (expectOverlay) {
      assert.ok(onO.overlayOccludersBuildCount >= 1, `${label}: overlayOccluders rebuilt >= 1 (got ${onO.overlayOccludersBuildCount})`);
      assert.ok(onO.overlayComputeCalls >= 1, `${label}: overlay occlusion recomputed >= 1 (got ${onO.overlayComputeCalls})`);
    }
    assert.deepEqual(onFx.snapshotOcclusionDom(), offFx.snapshotOcclusionDom(), `${label}: ON and OFF occlusion match`);
  };

  try {
    offFx.ctrl.syncNow();
    onFx.ctrl.syncNow();

    // (a) Zoom change
    primePurePan();
    for (const fx of [offFx, onFx]) {
      fx.camera.zoom = 0.6;
      fx.state.zoom = 0.6;
      fx.setLayerTransform();
      fx.ctrl.syncCameraNow();
    }
    assertInvalidatedAndEquivalent('zoom change');

    // (b) Card move
    primePurePan();
    for (const fx of [offFx, onFx]) {
      const c = fx.cards[2];
      c.style.left = `${parseFloat(c.style.left) + 95}px`;
      c.style.top = `${parseFloat(c.style.top) + 45}px`;
      fx.notify(c, { type: 'attributes', attributeName: 'style', target: c });
      fx.ctrl.syncCameraNow();
    }
    assertInvalidatedAndEquivalent('card move');

    // (c) Card resize
    primePurePan();
    for (const fx of [offFx, onFx]) {
      const c = fx.cards[3];
      c.style.width = `${parseFloat(c.style.width) + 120}px`;
      c.style.height = `${parseFloat(c.style.height) + 80}px`;
      fx.notify(c, { type: 'attributes', attributeName: 'style', target: c });
      fx.ctrl.syncCameraNow();
    }
    assertInvalidatedAndEquivalent('card resize');

    // (d) zIndex change
    primePurePan();
    for (const fx of [offFx, onFx]) {
      const c = fx.cards[0];
      c.style.zIndex = '999';
      fx.notify(c, { type: 'attributes', attributeName: 'style', target: c });
      fx.ctrl.syncCameraNow();
    }
    assertInvalidatedAndEquivalent('zIndex change');

    // Restore card-0 zIndex so card-1 occludes it again for subsequent checks
    for (const fx of [offFx, onFx]) {
      fx.cards[0].style.zIndex = '10';
      fx.notify(fx.cards[0], { type: 'attributes', attributeName: 'style', target: fx.cards[0] });
      fx.ctrl.syncNow();
    }

    // (e1) Card open (add)
    primePurePan();
    for (const fx of [offFx, onFx]) {
      const added = fx.makeCard('card-added', { x: 140, y: 80, w: 360, h: 240, z: 500, titleText: 'Added' });
      fx.layer.appendChild(added);
      fx.byId.set(added.id, added);
      fx.cards.push(added);
      fx.notify(fx.layer, { type: 'childList', target: fx.layer });
      fx.ctrl.syncNow();
    }
    assertInvalidatedAndEquivalent('card open (add)');

    // (e2) Card close (remove)
    primePurePan();
    for (const fx of [offFx, onFx]) {
      const removed = fx.cards.pop();
      removed.remove();
      fx.byId.delete(removed.id);
      fx.notify(fx.layer, { type: 'childList', target: fx.layer });
      fx.ctrl.syncNow();
    }
    assertInvalidatedAndEquivalent('card close (remove)');

    // (f) Card minimize (collapse)
    primePurePan();
    for (const fx of [offFx, onFx]) {
      const c = fx.cards[1];
      c.classList.add('egd-card-collapsed');
      c.style.height = '44px';
      fx.notify(c, { type: 'attributes', attributeName: 'class', target: c });
      fx.ctrl.syncCameraNow();
    }
    assertInvalidatedAndEquivalent('card minimize');
    // Un-minimize for next checks
    for (const fx of [offFx, onFx]) {
      const c = fx.cards[1];
      c.classList.remove('egd-card-collapsed');
      c.style.height = '281px';
      fx.notify(c, { type: 'attributes', attributeName: 'class', target: c });
      fx.ctrl.syncNow();
    }

    // (g) Focus view enter & exit
    primePurePan();
    for (const fx of [offFx, onFx]) {
      fx.state.cardFullscreen = { cardId: 'card-0', mode: 'focus', split: false };
      fx.cards[0].classList.add('egd-card-fullscreen');
      fx.ctrl.syncCameraNow();
    }
    assertInvalidatedAndEquivalent('focus view enter');

    primePurePan();
    for (const fx of [offFx, onFx]) {
      fx.state.cardFullscreen = null;
      fx.cards[0].classList.remove('egd-card-fullscreen');
      fx.ctrl.syncCameraNow();
    }
    assertInvalidatedAndEquivalent('focus view exit');

    // (h) Board switch
    primePurePan();
    for (const fx of [offFx, onFx]) {
      fx.state.boards.activeProjectionId = 'board-b';
      fx.state.boardSelectionRevision += 1;
      fx.cards[4].hidden = true;
      fx.ctrl.syncCameraNow();
    }
    assertInvalidatedAndEquivalent('board switch');
    for (const fx of [offFx, onFx]) {
      fx.cards[4].hidden = false;
      fx.ctrl.syncNow();
    }

    // (i) Look off -> Look on (default mode: disables layer & overlays, clears cache, then re-enables)
    primePurePan();
    for (const fx of [offFx, onFx]) {
      fx.setLookOn(false);
      fx.flushRaf();
    }
    assert.equal(onFx.ctrl.isEnabled(), false);
    for (const fx of [offFx, onFx]) {
      fx.setLookOn(true);
      fx.flushRaf();
    }
    assert.equal(onFx.ctrl.isEnabled(), true);
    assertInvalidatedAndEquivalent('look off/on');

    // (j) Layer detach -> attach (setEnabled false -> true)
    primePurePan();
    for (const fx of [offFx, onFx]) {
      fx.ctrl.setEnabled(false);
      fx.flushRaf();
      fx.ctrl.setEnabled(true);
      fx.flushRaf();
    }
    assertInvalidatedAndEquivalent('layer detach/attach');
  } finally {
    offFx.destroy();
    onFx.destroy();
  }
});

test('4. PERFOCC ON: look toggle with keepInLookOff=true still invalidates occlusion cache', () => {
  const offFx = createDeskFixture({ cardCount: 10, zoom: 0.4, occlusionCache: false, keepInLookOff: true, overlapActiveRail: true });
  const onFx = createDeskFixture({ cardCount: 10, zoom: 0.4, occlusionCache: true, keepInLookOff: true, overlapActiveRail: true });
  try {
    offFx.ctrl.syncNow();
    onFx.ctrl.syncNow();
    for (const fx of [offFx, onFx]) {
      fx.camera.pan.x += 4.5;
      fx.setLayerTransform();
      fx.ctrl.syncCameraNow();
    }
    onFx.ctrl.resetOcclusionCacheStats();
    onFx.overlays.resetOcclusionCacheStats();

    for (const fx of [offFx, onFx]) {
      fx.setLookOn(false);
      fx.flushRaf();
    }
    assert.equal(onFx.ctrl.isEnabled(), true);
    assert.ok(onFx.ctrl.getOcclusionCacheStats().layerComputeCalls >= 1, 'layer recomputed on look-off with keepInLookOff');
    assert.ok(onFx.overlays.getOcclusionCacheStats().overlayOccludersBuildCount >= 1, 'overlays rebuilt on look-off with keepInLookOff');
    assert.deepEqual(onFx.snapshotOcclusionDom(), offFx.snapshotOcclusionDom());
  } finally {
    offFx.destroy();
    onFx.destroy();
  }
});

test('5. PERFOCC ON: quickbar viewport/dock clamping mid-pan automatically invalidates quickbar occlusion and matches OFF', () => {
  const offFx = createDeskFixture({ cardCount: 8, zoom: 0.5, occlusionCache: false, overlapActiveRail: true });
  const onFx = createDeskFixture({ cardCount: 8, zoom: 0.5, occlusionCache: true, overlapActiveRail: true });
  try {
    offFx.ctrl.syncNow();
    onFx.ctrl.syncNow();
    onFx.overlays.resetOcclusionCacheStats();

    // Pan strongly upward so active card moves near top safe Y and quickbar flips/clamps relative to card-0.
    for (let f = 0; f < 20; f += 1) {
      for (const fx of [offFx, onFx]) {
        fx.camera.pan.y -= 16;
        fx.setLayerTransform();
        fx.ctrl.syncCameraNow();
      }
      assert.deepEqual(onFx.snapshotOcclusionDom(), offFx.snapshotOcclusionDom(), `frame ${f}: clamped quickbar matches OFF`);
    }
    assert.ok(onFx.overlays.getOcclusionCacheStats().overlayComputeCalls >= 1, 'quickbar clamp triggered overlay recompute');
  } finally {
    offFx.destroy();
    onFx.destroy();
  }
});

test('6. PERFOCC ON: partial dirtyMetadataIds keeps useFastCamera active for clean cards and updates only dirty cards', () => {
  const offFx = createDeskFixture({ cardCount: 60, zoom: 0.3, occlusionCache: false });
  const onFx = createDeskFixture({ cardCount: 60, zoom: 0.3, occlusionCache: true });
  try {
    offFx.ctrl.syncNow();
    onFx.ctrl.syncNow();

    offFx.resetGbcr();
    onFx.resetGbcr();
    offFx.ctrl.resetOcclusionCacheStats();
    onFx.ctrl.resetOcclusionCacheStats();

    // Case A: Header title mutation on 1 card (card-1) during pan.
    for (const fx of [offFx, onFx]) {
      fx.cards[1]._titleEl.textContent = 'Updated Streaming Title';
      fx.notify(fx.cards[1]._titleEl, { type: 'characterData', target: fx.cards[1]._titleEl });
      fx.camera.pan.x += 12.3;
      fx.camera.pan.y += 8.7;
      fx.setLayerTransform();
      fx.ctrl.syncCameraNow();
    }

    // OFF: bypassed fastCamera and re-measured viewport + all 60 cards.
    assert.equal(offFx.gbcrCounts.viewport, 1, 'OFF re-reads viewport gBCR on 1 dirty card');
    assert.equal(offFx.gbcrCounts.cards, 60, 'OFF re-reads all 60 cards gBCR on 1 dirty card');

    // ON: kept fastCamera for 59 clean cards, re-measured ONLY card-1 (1 gBCR, 0 viewport gBCR),
    // and STILL updated card-1 title + reused occlusion (0 layer compute calls)!
    assert.equal(onFx.gbcrCounts.viewport, 0, 'ON skips viewport gBCR on partial dirtyMetadataIds');
    assert.equal(onFx.gbcrCounts.cards, 1, 'ON re-measures ONLY the 1 dirty card');
    assert.equal(onFx.gbcrCounts.byCardId.get('card-1'), 1, 'ON measured card-1');
    assert.equal(onFx.ctrl.getOcclusionCacheStats().partialDirtyFastCameraFrames, 1);
    assert.equal(onFx.ctrl.getOcclusionCacheStats().layerComputeCalls, 0, 'header-only mutation preserves occlusion reuse');
    const onItem1 = onFx.ctrl.getItemForCard('card-1');
    const offItem1 = offFx.ctrl.getItemForCard('card-1');
    assert.equal(onItem1.querySelector('.egd-card-chrome-title').textContent, 'Updated Streaming Title');
    assert.equal(offItem1.querySelector('.egd-card-chrome-title').textContent, 'Updated Streaming Title');
    const onSnapA = onFx.snapshotOcclusionDom();
    const offSnapA = offFx.snapshotOcclusionDom();
    assert.deepEqual(onSnapA.items, offSnapA.items, 'Case A: all 60 chrome items match OFF byte-for-byte');
    assert.deepEqual(onSnapA.rings, offSnapA.rings, 'Case A: selection rings match OFF byte-for-byte');
    assert.deepEqual(onSnapA.rail, offSnapA.rail, 'Case A: scroll rail matches OFF byte-for-byte');
    assert.equal(onSnapA.quickbar.occluded, offSnapA.quickbar.occluded, 'Case A: quickbar occluded state matches OFF');

    // Case B: Card geometry attribute mutation on 2 cards during pan.
    offFx.resetGbcr();
    onFx.resetGbcr();
    onFx.ctrl.resetOcclusionCacheStats();
    for (const fx of [offFx, onFx]) {
      fx.cards[2].style.left = `${parseFloat(fx.cards[2].style.left) + 50}px`;
      fx.cards[5].style.zIndex = '500';
      fx.notify(fx.cards[2], { type: 'attributes', attributeName: 'style', target: fx.cards[2] });
      fx.notify(fx.cards[5], { type: 'attributes', attributeName: 'style', target: fx.cards[5] });
      fx.camera.pan.x += 10.5;
      fx.setLayerTransform();
      fx.ctrl.syncCameraNow();
    }

    assert.equal(offFx.gbcrCounts.cards, 60, 'OFF re-reads all 60 cards on 2 dirty cards');
    assert.equal(onFx.gbcrCounts.viewport, 0, 'ON keeps vpRectCache on 2 dirty cards');
    assert.equal(onFx.gbcrCounts.cards, 2, 'ON re-measures ONLY the 2 dirty cards');
    assert.equal(onFx.gbcrCounts.byCardId.get('card-2'), 1);
    assert.equal(onFx.gbcrCounts.byCardId.get('card-5'), 1);
    assert.ok(onFx.ctrl.getOcclusionCacheStats().layerComputeCalls >= 1, 'card geometry/z mutation invalidates occlusion');
    assert.deepEqual(onFx.snapshotOcclusionDom(), offFx.snapshotOcclusionDom(), 'Case B: full DOM including quickbar matches OFF byte-for-byte');
  } finally {
    offFx.destroy();
    onFx.destroy();
  }
});

test('7. PERFOCC dynamic toggle OFF -> ON -> OFF cleans caches and restores exact OFF behavior', () => {
  const fx = createDeskFixture({ cardCount: 20, zoom: 0.3, occlusionCache: false, overlapActiveRail: true });
  try {
    fx.ctrl.syncNow();
    assert.equal(fx.ctrl.isOcclusionCacheEnabled(), false);
    assert.equal(fx.overlays.isOcclusionCacheEnabled(), false);

    // Enable dynamically
    fx.ctrl.setOcclusionCacheEnabled(true);
    fx.overlays.setOcclusionCacheEnabled(true);
    fx.flushRaf();
    fx.ctrl.resetOcclusionCacheStats();
    fx.overlays.resetOcclusionCacheStats();

    for (let i = 0; i < 10; i += 1) {
      fx.camera.pan.x += 7.3;
      fx.setLayerTransform();
      fx.ctrl.syncCameraNow();
    }
    assert.equal(fx.ctrl.getOcclusionCacheStats().layerComputeCalls, 0);
    assert.equal(fx.overlays.getOcclusionCacheStats().overlayOccludersBuildCount, 0);

    // Disable dynamically
    fx.ctrl.setOcclusionCacheEnabled(false);
    fx.overlays.setOcclusionCacheEnabled(false);
    fx.flushRaf();
    fx.ctrl.resetOcclusionCacheStats();
    fx.overlays.resetOcclusionCacheStats();

    for (let i = 0; i < 5; i += 1) {
      fx.camera.pan.x += 7.3;
      fx.setLayerTransform();
      fx.ctrl.syncCameraNow();
    }
    assert.ok(fx.ctrl.getOcclusionCacheStats().layerComputeCalls > 0);
    assert.equal(fx.overlays.getOcclusionCacheStats().overlayOccludersBuildCount, 5);
  } finally {
    fx.destroy();
  }
});

test('8. PERFOCC standalone Overlays pure-pan cache reuse and invalidation without coordinator', () => {
  const offFx = createDeskFixture({ cardCount: 12, zoom: 0.4, occlusionCache: false, overlapActiveRail: true });
  const onFx = createDeskFixture({ cardCount: 12, zoom: 0.4, occlusionCache: true, overlapActiveRail: true });
  try {
    // Detach coordinator so Overlays runs standalone readWithContext(null).
    offFx.overlays.setFrameCoordinator(null);
    onFx.overlays.setFrameCoordinator(null);
    offFx.ctrl.setSyncPartner(null);
    onFx.ctrl.setSyncPartner(null);

    offFx.overlays.syncNow();
    onFx.overlays.syncNow();
    assert.deepEqual(onFx.snapshotOcclusionDom().rings, offFx.snapshotOcclusionDom().rings);
    assert.deepEqual(onFx.snapshotOcclusionDom().rail, offFx.snapshotOcclusionDom().rail);

    offFx.overlays.resetOcclusionCacheStats();
    onFx.overlays.resetOcclusionCacheStats();
    for (let f = 0; f < 20; f += 1) {
      const dir = f < 10 ? 1 : -1;
      for (const fx of [offFx, onFx]) {
        fx.camera.pan.x += 9.5 * dir;
        fx.camera.pan.y += 6.5 * dir;
        fx.setLayerTransform();
        fx.overlays.syncNow();
      }
    }
    assert.equal(offFx.overlays.getOcclusionCacheStats().overlayOccludersBuildCount, 20);
    assert.equal(onFx.overlays.getOcclusionCacheStats().overlayOccludersBuildCount, 0, 'standalone ON rebuilds 0 times on pure pan');
    assert.equal(onFx.overlays.getOcclusionCacheStats().overlayComputeCalls, 0, 'standalone ON computes 0 times on pure pan');
    assert.deepEqual(onFx.snapshotOcclusionDom().rings, offFx.snapshotOcclusionDom().rings);
    assert.deepEqual(onFx.snapshotOcclusionDom().rail, offFx.snapshotOcclusionDom().rail);

    // Trigger zoom invalidation in standalone mode
    onFx.overlays.resetOcclusionCacheStats();
    for (const fx of [offFx, onFx]) {
      fx.camera.zoom = 0.8;
      fx.state.zoom = 0.8;
      fx.setLayerTransform();
      fx.overlays.syncNow();
    }
    assert.ok(onFx.overlays.getOcclusionCacheStats().overlayOccludersBuildCount >= 1, 'standalone ON invalidates on zoom');
    assert.ok(onFx.overlays.getOcclusionCacheStats().overlayComputeCalls >= 1);
    assert.deepEqual(onFx.snapshotOcclusionDom().rings, offFx.snapshotOcclusionDom().rings);
    assert.deepEqual(onFx.snapshotOcclusionDom().rail, offFx.snapshotOcclusionDom().rail);
  } finally {
    offFx.destroy();
    onFx.destroy();
  }
});

test('9. PERFOCC ON + PERFXLATE ON compose cleanly on 60 cards 0.3x pan', () => {
  const offFx = createDeskFixture({ cardCount: 60, zoom: 0.3, occlusionCache: false, overlapActiveRail: true });
  const onFx = createDeskFixture({ cardCount: 60, zoom: 0.3, occlusionCache: true, overlapActiveRail: true });
  try {
    offFx.ctrl.setTranslatePositionEnabled(true);
    offFx.overlays.setTranslatePositionEnabled(true);
    onFx.ctrl.setTranslatePositionEnabled(true);
    onFx.overlays.setTranslatePositionEnabled(true);

    offFx.ctrl.syncNow();
    onFx.ctrl.syncNow();
    onFx.ctrl.resetOcclusionCacheStats();
    onFx.overlays.resetOcclusionCacheStats();

    for (let f = 0; f < 30; f += 1) {
      const dir = f < 15 ? 1 : -1;
      for (const fx of [offFx, onFx]) {
        fx.camera.pan.x += 18 * dir;
        fx.camera.pan.y += 12 * dir;
        fx.setLayerTransform();
        fx.ctrl.syncCameraNow();
      }
    }

    assert.equal(onFx.ctrl.getOcclusionCacheStats().layerComputeCalls, 0);
    assert.equal(onFx.overlays.getOcclusionCacheStats().overlayOccludersBuildCount, 0);
    assert.equal(onFx.overlays.getOcclusionCacheStats().overlayComputeCalls, 0);
    assert.deepEqual(onFx.snapshotOcclusionDom(), offFx.snapshotOcclusionDom());
    assert.match(onFx.ctrl.getItemForCard('card-0').style.transform, /^translate3d\(/);
  } finally {
    offFx.destroy();
    onFx.destroy();
  }
});

test('10. PERFOCC ON one-way pure pan (non-round-trip): 0 recomputations and exact clip-path parity with OFF at displaced endpoint', () => {
  const offFx = createDeskFixture({ cardCount: 60, zoom: 0.3, occlusionCache: false, overlapActiveRail: true });
  const onFx = createDeskFixture({ cardCount: 60, zoom: 0.3, occlusionCache: true, overlapActiveRail: true });
  try {
    offFx.ctrl.syncNow();
    onFx.ctrl.syncNow();
    onFx.ctrl.resetOcclusionCacheStats();
    onFx.overlays.resetOcclusionCacheStats();

    for (let f = 0; f < 25; f += 1) {
      for (const fx of [offFx, onFx]) {
        fx.camera.pan.x += 12;
        fx.camera.pan.y += 8;
        fx.setLayerTransform();
        fx.ctrl.syncCameraNow();
      }
    }

    assert.equal(onFx.ctrl.getOcclusionCacheStats().layerComputeCalls, 0);
    assert.equal(onFx.overlays.getOcclusionCacheStats().overlayOccludersBuildCount, 0);
    assert.equal(onFx.overlays.getOcclusionCacheStats().overlayComputeCalls, 0);
    assert.deepEqual(onFx.snapshotOcclusionDom(), offFx.snapshotOcclusionDom(), 'displaced endpoint matches OFF byte-for-byte');
  } finally {
    offFx.destroy();
    onFx.destroy();
  }
});

// ---- 임시 이름 (Lane R10L3): R10 검토 낮음 L3 (가)(나)(다) 회귀 시험 ----
// 음성 대조는 시험 안에 고치기 전 코드 조각(R10L3_BASELINE_*)을 두고 같은 입력으로 돌려, 그 조각이 같은 단언에 걸리는지로 확인한다.
const R10L3_LAYER_SRC = fs.readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');
const R10L3_OVERLAYS_SRC = fs.readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');

// 고치기 전(perfocc 병합본) sameTopologyBase 식
const R10L3_BASELINE_LAYER_TOPOLOGY = `
      !occTopologyDirty
      && prevOcc
      && prevOcc.zoom === camera.zoom
      && prevOcc.vpLeft === vpLeftNum
      && prevOcc.vpTop === vpTopNum
      && prevOcc.directCards.length === directCount
      && (!occlusionCacheEnabled || (
        prevOcc.vpW === viewportWidth
        && prevOcc.vpH === viewportHeight
        && prevOcc.boardKey === currentBoardKey
        && prevOcc.fullscreenKey === currentFullscreenKey
        && prevOcc.lookOn === currentLookOn
      ))`;
// 고치기 전 prevOverlayOccCache 재사용 키 식
const R10L3_BASELINE_OVERLAY_KEY = `occlusionCacheEnabled && prevOverlayOccCache
          && prevOverlayOccCache.zoom === camera.zoom
          && prevOverlayOccCache.vpLeft === vpRect.left
          && prevOverlayOccCache.vpTop === vpRect.top
          && prevOverlayOccCache.vpW === vpW
          && prevOverlayOccCache.vpH === vpH
          && prevOverlayOccCache.fullscreenKey === currentFullscreenKey
          && prevOverlayOccCache.boardKey === currentBoardKey
          && prevOverlayOccCache.lookOn === currentLookOn
          && prevOverlayOccCache.occOutset === occOutset
          && prevOverlayOccCache.baseCount === baseOccluders.length`;
// 고치기 전 railEntry 기록 조각
const R10L3_BASELINE_RAIL_ENTRY = `prevOverlayOccCache.railEntry = {
                card: railCard,
                z: railStack.z,
                order: railStack.order,
                outset: occOutset,
                l0: railRect.left - totalDx,
                t0: railRect.top - totalDy,
                lAtCompute: railRect.left,
                tAtCompute: railRect.top,
                w: railRect.width,
                h: railRect.height,
                panDx0: totalDx,
                panDy0: totalDy,
                occ: railOcclusion,
              };`;
// 고치기 전 isCameraSynced 첫 줄 조건(perfchrome 병합본, lightDirtyIds 포함)
const R10L3_BASELINE_CAMERA_SYNCED_GUARD = 'destroyed || !enabled || pendingFullSync || dirtyMetadataIds.size > 0 || lightDirtyIds.size > 0';

const r10l3Between = (src, startMarker, endMarker, label) => {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, `${label}: start marker found`);
  const e = src.indexOf(endMarker, s + startMarker.length);
  assert.ok(e > s, `${label}: end marker found`);
  return src.slice(s + startMarker.length, e);
};
const r10l3StripLineComments = (code) => code.replace(/\/\/[^\n]*/g, '');
const r10l3Eval = (expr, ctx) => {
  const names = Object.keys(ctx);
  // eslint-disable-next-line no-new-func
  return Boolean(new Function(...names, `return (${r10l3StripLineComments(expr)});`)(...names.map((n) => ctx[n])));
};

test('11. R10L3 (가) PERFOCC ON: devicePixelRatio change without resize invalidates layer + overlay occlusion caches (coordinated and standalone), steady DPR still reuses, OFF never reads DPR; baseline key fragments miss it', () => {
  // (1) 코드 조각: 지금 식은 DPR 만 다를 때 재사용을 거부하고, 고치기 전 조각은 재사용한다(결함)
  const layerExpr = r10l3Between(R10L3_LAYER_SRC, 'const sameTopologyBase = Boolean(', '\n    );\n', 'sameTopologyBase').replace(/,\s*$/, '');
  const prevOcc = { zoom: 0.3, vpLeft: 0, vpTop: 0, directCards: [1, 2], vpW: 1280, vpH: 720, boardKey: 'b', fullscreenKey: 'f', lookOn: true, dpr: 1 };
  const layerCtx = (dpr, enabled = true) => ({ occTopologyDirty: false, prevOcc, camera: { zoom: 0.3 }, vpLeftNum: 0, vpTopNum: 0, directCount: 2, occlusionCacheEnabled: enabled, viewportWidth: 1280, viewportHeight: 720, currentBoardKey: 'b', currentFullscreenKey: 'f', currentLookOn: true, currentDpr: enabled ? dpr : 1 });
  assert.equal(r10l3Eval(layerExpr, layerCtx(1)), true, 'current: same DPR keeps the topology base');
  assert.equal(r10l3Eval(layerExpr, layerCtx(2)), false, 'current: DPR 1 -> 2 drops the topology base');
  assert.equal(r10l3Eval(R10L3_BASELINE_LAYER_TOPOLOGY, layerCtx(2)), true, 'baseline fragment: DPR change alone still reused (the L3 (가) gap)');
  assert.equal(r10l3Eval(layerExpr, layerCtx(2, false)), r10l3Eval(R10L3_BASELINE_LAYER_TOPOLOGY, layerCtx(2, false)), 'OFF: current equals baseline');

  const overlayExpr = r10l3Between(R10L3_OVERLAYS_SRC, 'if (occlusionCacheEnabled && prevOverlayOccCache\n', ') {\n          let geomOk = false;', 'overlay key');
  const prevOverlayOccCache = { zoom: 0.3, vpLeft: 0, vpTop: 0, vpW: 1280, vpH: 720, fullscreenKey: 'f', boardKey: 'b', lookOn: true, dpr: 1, occOutset: 2, baseCount: 3 };
  const overlayCtx = (dpr) => ({ occlusionCacheEnabled: true, prevOverlayOccCache, camera: { zoom: 0.3 }, vpRect: { left: 0, top: 0 }, vpW: 1280, vpH: 720, currentFullscreenKey: 'f', currentBoardKey: 'b', currentLookOn: true, currentDpr: dpr, occOutset: 2, baseOccluders: [1, 2, 3] });
  const overlayCurrent = (dpr) => r10l3Eval(`occlusionCacheEnabled && prevOverlayOccCache\n${overlayExpr}`, overlayCtx(dpr));
  assert.equal(overlayCurrent(1), true, 'current overlay key: same DPR reusable');
  assert.equal(overlayCurrent(2), false, 'current overlay key: DPR change not reusable');
  assert.equal(r10l3Eval(R10L3_BASELINE_OVERLAY_KEY, overlayCtx(2)), true, 'baseline overlay fragment: DPR change still reusable (the L3 (가) gap)');

  // (2) 실행: 가림 캐시 켬 픽스처에서 DPR 만 바꾸고 순수 팬 1틱
  const offFx = createDeskFixture({ cardCount: 16, zoom: 0.3, occlusionCache: false, overlapActiveRail: true });
  const onFx = createDeskFixture({ cardCount: 16, zoom: 0.3, occlusionCache: true, overlapActiveRail: true });
  const dprReads = { off: 0, on: 0 };
  const installDpr = (fx, key) => {
    let dpr = 1;
    Object.defineProperty(fx.win, 'devicePixelRatio', { configurable: true, get() { dprReads[key] += 1; return dpr; } });
    return (next) => { dpr = next; };
  };
  const setOffDpr = installDpr(offFx, 'off');
  const setOnDpr = installDpr(onFx, 'on');
  const pan = (fxs, dx, dy, sync) => {
    for (const fx of fxs) {
      fx.camera.pan.x += dx;
      fx.camera.pan.y += dy;
      fx.setLayerTransform();
      sync(fx);
    }
  };
  try {
    offFx.ctrl.syncNow();
    onFx.ctrl.syncNow();
    pan([offFx, onFx], 12, 8, (fx) => fx.ctrl.syncCameraNow());
    onFx.ctrl.resetOcclusionCacheStats();
    onFx.overlays.resetOcclusionCacheStats();
    pan([offFx, onFx], 12, 8, (fx) => fx.ctrl.syncCameraNow());
    assert.equal(onFx.ctrl.getOcclusionCacheStats().layerComputeCalls, 0, 'steady DPR: pure pan reuses the layer cache');
    assert.equal(onFx.overlays.getOcclusionCacheStats().overlayComputeCalls, 0, 'steady DPR: pure pan reuses the overlay cache');

    setOffDpr(2);
    setOnDpr(2);
    onFx.ctrl.resetOcclusionCacheStats();
    onFx.overlays.resetOcclusionCacheStats();
    pan([offFx, onFx], 12, 8, (fx) => fx.ctrl.syncCameraNow());
    assert.ok(onFx.ctrl.getOcclusionCacheStats().layerComputeCalls >= 1, `DPR 1 -> 2: layer occlusion recomputed (got ${onFx.ctrl.getOcclusionCacheStats().layerComputeCalls})`);
    assert.ok(onFx.overlays.getOcclusionCacheStats().overlayOccludersBuildCount >= 1, 'DPR 1 -> 2: overlay occluders rebuilt');
    assert.ok(onFx.overlays.getOcclusionCacheStats().overlayComputeCalls >= 1, 'DPR 1 -> 2: overlay occlusion recomputed');
    assert.deepEqual(onFx.snapshotOcclusionDom(), offFx.snapshotOcclusionDom(), 'DPR change: ON matches OFF');

    onFx.ctrl.resetOcclusionCacheStats();
    onFx.overlays.resetOcclusionCacheStats();
    pan([offFx, onFx], 12, 8, (fx) => fx.ctrl.syncCameraNow());
    assert.equal(onFx.ctrl.getOcclusionCacheStats().layerComputeCalls, 0, 'steady DPR 2: reuse resumes (key is stable, not always invalidating)');
    assert.equal(onFx.overlays.getOcclusionCacheStats().overlayComputeCalls, 0, 'steady DPR 2: overlay reuse resumes');
    assert.deepEqual(onFx.snapshotOcclusionDom(), offFx.snapshotOcclusionDom());

    // 단독 Overlays(코디네이터 없음)도 자기 키로 무효화
    for (const fx of [offFx, onFx]) {
      fx.overlays.setFrameCoordinator(null);
      fx.ctrl.setSyncPartner(null);
      fx.overlays.syncNow();
    }
    pan([offFx, onFx], 12, 8, (fx) => fx.overlays.syncNow());
    onFx.overlays.resetOcclusionCacheStats();
    pan([offFx, onFx], 12, 8, (fx) => fx.overlays.syncNow());
    assert.equal(onFx.overlays.getOcclusionCacheStats().overlayOccludersBuildCount, 0, 'standalone steady DPR: reuse');
    setOffDpr(1);
    setOnDpr(1);
    onFx.overlays.resetOcclusionCacheStats();
    pan([offFx, onFx], 12, 8, (fx) => fx.overlays.syncNow());
    assert.ok(onFx.overlays.getOcclusionCacheStats().overlayOccludersBuildCount >= 1, 'standalone DPR 2 -> 1: overlay occluders rebuilt');
    assert.ok(onFx.overlays.getOcclusionCacheStats().overlayComputeCalls >= 1, 'standalone DPR 2 -> 1: overlay occlusion recomputed');
    assert.deepEqual(onFx.snapshotOcclusionDom().rings, offFx.snapshotOcclusionDom().rings);
    assert.deepEqual(onFx.snapshotOcclusionDom().rail, offFx.snapshotOcclusionDom().rail);

    // 꺼짐 경로는 DPR 을 한 번도 읽지 않는다(꺼짐 = 기준과 같음)
    assert.equal(dprReads.off, 0, 'OFF never reads devicePixelRatio');
    assert.ok(dprReads.on > 0, 'ON reads devicePixelRatio for the cache key');
  } finally {
    offFx.destroy();
    onFx.destroy();
  }
});

test('12. R10L3 (나) railEntry keeps only fields that the reuse check reads: panDx0/panDy0 removed (baseline fragment had 2 unread fields), rail reuse unchanged', () => {
  const unreadKeys = (entryLiteral, reuseBlock) => {
    const body = r10l3StripLineComments(entryLiteral.slice(entryLiteral.indexOf('{') + 1, entryLiteral.lastIndexOf('}')));
    const keys = [...body.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*:/gm)].map((m) => m[1]);
    assert.ok(keys.length >= 5, `entry keys parsed (${keys.join(',')})`);
    return keys.filter((k) => !new RegExp(`\\bcached\\.${k}\\b`).test(reuseBlock));
  };
  const reuseBlock = r10l3Between(R10L3_OVERLAYS_SRC, 'const cached = prevOverlayOccCache.railEntry;', 'if (!reused) {', 'rail reuse block');
  const entryStart = R10L3_OVERLAYS_SRC.indexOf('prevOverlayOccCache.railEntry = {');
  assert.ok(entryStart > 0, 'railEntry literal found');
  const entryLiteral = R10L3_OVERLAYS_SRC.slice(entryStart, R10L3_OVERLAYS_SRC.indexOf('};', entryStart) + 2);
  assert.deepEqual(unreadKeys(entryLiteral, reuseBlock), [], 'current railEntry: every field is read by the reuse check');
  assert.deepEqual(unreadKeys(R10L3_BASELINE_RAIL_ENTRY, reuseBlock), ['panDx0', 'panDy0'], 'baseline fragment: panDx0/panDy0 were written but never read');
  assert.doesNotMatch(R10L3_OVERLAYS_SRC, /panD[xy]0/, 'no panDx0/panDy0 left in Overlays');
  assert.doesNotMatch(R10L3_LAYER_SRC, /panD[xy]0/, 'no panDx0/panDy0 in Layer');

  // 실행: 순수 팬에서 레일 가림 재사용과 결과는 그대로
  const offFx = createDeskFixture({ cardCount: 16, zoom: 0.3, occlusionCache: false, overlapActiveRail: true });
  const onFx = createDeskFixture({ cardCount: 16, zoom: 0.3, occlusionCache: true, overlapActiveRail: true });
  try {
    offFx.ctrl.syncNow();
    onFx.ctrl.syncNow();
    onFx.overlays.resetOcclusionCacheStats();
    for (let f = 0; f < 8; f += 1) {
      for (const fx of [offFx, onFx]) {
        fx.camera.pan.x += 12;
        fx.camera.pan.y += 8;
        fx.setLayerTransform();
        fx.ctrl.syncCameraNow();
      }
      assert.deepEqual(onFx.snapshotOcclusionDom().rail, offFx.snapshotOcclusionDom().rail, `frame ${f}: rail occlusion ON = OFF`);
    }
    assert.ok(onFx.overlays.getOcclusionCacheStats().overlayReuseHits >= 1, 'rail/ring reuse still hits on pure pan');
    assert.equal(onFx.overlays.getOcclusionCacheStats().overlayComputeCalls, 0, 'pure pan: no overlay recomputation');
  } finally {
    offFx.destroy();
    onFx.destroy();
  }
});

test('13. R10L3 (다) isCameraSynced is false while a partial dirty-card sync is pending (PERFOCC ON) and true again after the flush; OFF unchanged; baseline guard missed it', () => {
  // (1) 코드 조각
  const guardBlock = r10l3Between(R10L3_LAYER_SRC, 'const isCameraSynced = () => {', ') return false;', 'isCameraSynced guard');
  const guardExpr = r10l3StripLineComments(guardBlock).replace(/^[\s\S]*?\bif\s*\(/, '');
  const ctx = (over = {}) => ({ destroyed: false, enabled: true, pendingFullSync: false, pendingDirtyCardSync: false, occlusionCacheEnabled: true, dirtyMetadataIds: new Set(), lightDirtyIds: new Set(), ...over });
  assert.equal(r10l3Eval(guardExpr, ctx()), false, 'current: clean state passes the guard');
  assert.equal(r10l3Eval(guardExpr, ctx({ pendingDirtyCardSync: true })), true, 'current: pending dirty-card sync (ON) is not synced');
  assert.equal(r10l3Eval(R10L3_BASELINE_CAMERA_SYNCED_GUARD, ctx({ pendingDirtyCardSync: true })), false, 'baseline guard: pending dirty-card sync slipped through (the L3 (다) gap)');
  for (const over of [{}, { pendingFullSync: true }, { dirtyMetadataIds: new Set(['card-1']) }, { lightDirtyIds: new Set(['card-2']) }, { destroyed: true }, { enabled: false }, { occlusionCacheEnabled: false, pendingDirtyCardSync: true }]) {
    assert.equal(r10l3Eval(guardExpr, ctx(over)), r10l3Eval(R10L3_BASELINE_CAMERA_SYNCED_GUARD, ctx(over)), `same as baseline for ${JSON.stringify(Object.keys(over))}`);
  }

  // (2) 실행
  const onFx = createDeskFixture({ cardCount: 8, zoom: 0.5, occlusionCache: true });
  const offFx = createDeskFixture({ cardCount: 8, zoom: 0.5, occlusionCache: false });
  try {
    for (const fx of [onFx, offFx]) {
      fx.ctrl.syncNow();
      fx.flushRaf();
      assert.equal(fx.ctrl.isCameraSynced(), true, 'synced after a flush');
    }
    onFx.ctrl.scheduleDirtyCardSync();
    assert.equal(onFx.ctrl.isCameraSynced(), false, 'ON: pending partial dirty-card sync -> not synced');
    onFx.flushRaf();
    assert.equal(onFx.ctrl.isCameraSynced(), true, 'ON: synced again after the queued flush');

    offFx.ctrl.scheduleDirtyCardSync();
    assert.equal(offFx.ctrl.isCameraSynced(), true, 'OFF: unchanged from before (the flag-off path never sets this pending state itself)');
    offFx.flushRaf();
    assert.equal(offFx.ctrl.isCameraSynced(), true);
  } finally {
    onFx.destroy();
    offFx.destroy();
  }
});
