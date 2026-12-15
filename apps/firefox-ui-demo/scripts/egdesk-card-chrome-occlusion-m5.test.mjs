// Lane M5 (Round 20261216): Layer-2 chrome occlusion alignment regression tests.
// Covers the 2 reproducible defects fixed from M5 audit:
//   1. Focus Split 8px divider gap vs 16px occlusion outset (EGDeskCardChromeLayer.sys.mjs):
//      prevents false occluded="1" on split panes and spurious BACKBARDIM+TOPCLAMP dim clones,
//      while preserving 16px resize-handle outset in Desk mode and real-overlap occlusion in Split.
//   2. Narrow front card (< 120px) & low-zoom rail front chrome bar occluder geometry
//      (EGDeskCardChromeOverlays.sys.mjs): aligns synthetic front bar occluder with rendered
//      32x32 narrow grip pill (margin-bottom: 2px) and centered N3OPT-D rail pill, eliminating
//      phantom click-loss holes over back card quickbar/ring/rail in empty air.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const layerSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');
const overlaysSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');
const layerDataUrl = `data:text/javascript;base64,${Buffer.from(layerSrc, 'utf8').toString('base64')}`;
const overlaysDataUrl = `data:text/javascript;base64,${Buffer.from(overlaysSrc, 'utf8').toString('base64')}`;

function createMockDom({ vpW = 1280, vpH = 720 } = {}) {
  const byId = new Map();
  class MockEl {
    constructor(tag) {
      this.localName = String(tag || 'div').toLowerCase();
      this.tagName = this.localName.toUpperCase();
      this._id = '';
      this._classes = new Set();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = { setProperty(k, v) { this[k] = String(v); } };
      this.hidden = false;
      this.textContent = '';
      this.title = '';
      this._rect = null;
      const self = this;
      this.classList = {
        add(...cs) { for (const c of cs) if (c) self._classes.add(c); },
        remove(...cs) { for (const c of cs) self._classes.delete(c); },
        contains(c) { return self._classes.has(c); },
      };
    }
    get parentElement() { return this.parentNode; }
    get firstChild() { return this.children[0] || null; }
    get isConnected() {
      let p = this;
      while (p) { if (p === doc.documentElement) return true; p = p.parentNode; }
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
      if (k === 'id') return this._id || null;
      if (k === 'class') return this.className;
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
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
    insertBefore(c, ref) {
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, c);
      else this.children.push(c);
      return c;
    }
    removeChild(c) { const idx = this.children.indexOf(c); if (idx >= 0) this.children.splice(idx, 1); c.parentNode = null; return c; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); if (this._id && byId.get(this._id) === this) byId.delete(this._id); }
    addEventListener() {}
    removeEventListener() {}
    contains(other) { let p = other; while (p) { if (p === this) return true; p = p.parentNode; } return false; }
    matches(sel) {
      return String(sel || '').split(',').map(s => s.trim().replace(/^:scope\s*>\s*/, '')).some((part) => {
        if (part.startsWith('.')) return this._classes.has(part.slice(1));
        if (part.startsWith('#')) return this._id === part.slice(1);
        const am = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (am) return am[2] === undefined ? this.attrs.has(am[1]) : this.attrs.get(am[1]) === am[2];
        return this.localName === part;
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const direct = sel.startsWith(':scope > ');
      const inner = direct ? sel.slice(9) : sel;
      const walk = (n) => {
        for (const ch of n.children) {
          if (ch.matches(inner)) out.push(ch);
          if (!direct) walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    getBoundingClientRect() {
      if (this._rect) return { ...this._rect };
      const l = parseFloat(this.style.left) || 0;
      const t = parseFloat(this.style.top) || 0;
      const w = parseFloat(this.style.width) || 0;
      const h = parseFloat(this.style.height) || 0;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    }
  }
  const root = new MockEl('html');
  root.classList.add('egd-design-virtual');
  const viewport = new MockEl('div');
  viewport.id = 'egd-canvas-viewport';
  viewport._rect = { left: 0, top: 0, width: vpW, height: vpH, right: vpW, bottom: vpH };
  const layer = new MockEl('div');
  layer.id = 'egd-canvas-layer';
  layer.style.transform = 'translate(0px, 0px) scale(1)';
  viewport.appendChild(layer);
  root.appendChild(viewport);
  const doc = {
    documentElement: root,
    body: viewport,
    createElement: (t) => new MockEl(t),
    createElementNS: (_ns, t) => new MockEl(t),
    getElementById: (id) => byId.get(id) || null,
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    innerWidth: vpW,
    innerHeight: vpH,
    devicePixelRatio: 1,
    getComputedStyle: (el) => ({
      display: el?.style?.display || 'block',
      visibility: el?.style?.visibility || 'visible',
      opacity: el?.style?.opacity || '1',
      zIndex: el?.style?.zIndex || '0',
    }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame() {},
  };
  const makeCard = ({ id, kind = 'browser', left, top, width, height, zIndex = 40010, active = false, selected = false, fullscreen = false, secondary = false, withToolbar = false, camera = null }) => {
    const card = doc.createElement('div');
    card.id = id;
    card.className = `egd-canvas-card egd-desk-window egd-${kind}-card`;
    if (active) card.classList.add('egd-entity-active');
    if (selected) card.classList.add('egd-entity-selected');
    if (fullscreen) card.classList.add('egd-card-fullscreen');
    if (secondary) card.classList.add('egd-card-focus-split-secondary');
    card.dataset.deskWindowKind = kind;
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;
    card.style.zIndex = String(zIndex);
    card.getBoundingClientRect = () => {
      const z = camera ? camera.zoom : 1;
      const px = camera ? camera.pan.x : 0;
      const py = camera ? camera.pan.y : 0;
      const l = px + (parseFloat(card.style.left) || 0) * z;
      const t = py + (parseFloat(card.style.top) || 0) * z;
      const w = (parseFloat(card.style.width) || 0) * z;
      const h = (parseFloat(card.style.height) || 0) * z;
      return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h };
    };
    const header = doc.createElement('div');
    header.className = kind === 'chat' ? 'egd-chat-card-header' : 'egd-card-header';
    const title = doc.createElement('span');
    title.className = kind === 'chat' ? 'egd-chat-card-title' : 'egd-card-page-title';
    title.textContent = id;
    header.appendChild(title);
    if (withToolbar) {
      const tb = doc.createElement('div');
      tb.className = 'egd-desk-window-toolbar';
      header.appendChild(tb);
    }
    const closeBtn = doc.createElement('button');
    closeBtn.className = 'egd-card-dot-close';
    header.appendChild(closeBtn);
    const hit = doc.createElement('div');
    hit.className = 'egd-card-resize-hit';
    card.appendChild(header);
    card.appendChild(hit);
    layer.appendChild(card);
    return card;
  };
  return { doc, win, viewport, layer, makeCard };
}

test('1. M5 Case 1: Focus Split 8px divider gap avoids false occluded="1" & spurious BACKBARDIM+TOPCLAMP dim clones, while Desk 8px gap and genuine overlap still occlude', () => {
  for (const occCache of [false, true]) {
    const { doc, win, viewport, layer, makeCard } = createMockDom();
    const leftPane = makeCard({
      id: 'split-left', kind: 'chat', left: 0, top: 32, width: 636, height: 630, zIndex: 40050,
      active: true, selected: true, fullscreen: true,
    });
    const rightPane = makeCard({
      id: 'split-right', kind: 'browser', left: 644, top: 32, width: 636, height: 630, zIndex: 40050,
      secondary: true,
    });
    const state = {
      pan: { x: 0, y: 0 },
      zoom: 1,
      activeEntityId: 'split-left',
      cardFullscreen: { cardId: 'split-left', mode: 'focus', split: { cardId: 'split-right', ratio: 0.5 } },
    };
    const ctrl = CardChromeLayer.createCardChromeLayerController({
      window: win, document: doc, viewport, layer, state,
      getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
      initialEnabled: true,
      initialOcclusionCache: occCache,
    });
    ctrl.syncNow();

    const leftItem = ctrl.getItemForCard('split-left');
    const rightItem = ctrl.getItemForCard('split-right');
    assert.equal(leftItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0', `cache=${occCache}: left split pane is not occluded across 8px gap`);
    assert.equal(leftItem.style.clipPath, '', `cache=${occCache}: left split pane has no bogus clip-path`);
    assert.equal(rightItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0', `cache=${occCache}: right split pane is not occluded`);

    // BACKBARDIM + TOPCLAMP at y=0: zero spurious dim clone on left split pane
    leftPane.style.top = '0px';
    rightPane.style.top = '0px';
    ctrl.setOccludedBarDim(true);
    ctrl.setTopClampEnabled(true);
    ctrl.syncNow();
    assert.equal(leftItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0', `cache=${occCache}: top-clamped left split pane stays unoccluded`);
    const dims = ctrl.host.querySelectorAll('.egd-card-chrome-dim-item');
    assert.equal(dims.length, 0, `cache=${occCache}: zero spurious dim clones in Focus Split with BACKBARDIM+TOPCLAMP`);

    // Symmetric z-order: primary higher z than secondary -> right pane also stays unoccluded across 8px gap
    leftPane.style.top = '32px';
    rightPane.style.top = '32px';
    leftPane.style.zIndex = '40051';
    ctrl.setTopClampEnabled(false);
    ctrl.syncNow();
    assert.equal(leftItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0');
    assert.equal(rightItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '0', `cache=${occCache}: right split pane stays unoccluded when left has higher z`);

    // Negative control 1: genuine overlapping higher-z painted card STILL occludes split pane
    const intruder = makeCard({
      id: 'split-intruder', kind: 'browser', left: 500, top: 0, width: 220, height: 300, zIndex: 40099,
    });
    ctrl.syncNow();
    assert.equal(leftItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', `cache=${occCache}: genuine overlap still occludes left split pane`);
    assert.match(leftItem.style.clipPath, /500px/, `cache=${occCache}: clip-path cuts genuine intruder at x=500`);
    assert.equal(rightItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', `cache=${occCache}: genuine overlap still occludes right split pane`);
    intruder.remove();

    // Negative control 2: exiting Focus Split back to Desk mode restores 16px resize-handle outset (8px gap occludes back card)
    leftPane.classList.remove('egd-card-fullscreen');
    rightPane.classList.remove('egd-card-focus-split-secondary');
    leftPane.style.zIndex = '40010';
    rightPane.style.zIndex = '40050';
    state.cardFullscreen = null;
    ctrl.syncNow();
    assert.equal(leftItem.getAttribute(CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR), '1', `cache=${occCache}: Desk mode 8px gap preserves 16px resize-handle occlusion`);
    assert.match(leftItem.style.clipPath, /652px/, `cache=${occCache}: Desk mode outer clip region preserves full 636+16=652px`);

    ctrl.destroy();
  }
});

test('2. M5 Case 3: narrow front card (< 120px) & low-zoom rail bar occluders align with rendered CSS bar geometry (including PERFOCC parity & boundaries)', () => {
  for (const occCache of [false, true]) {
    const { doc, win, viewport, layer, makeCard } = createMockDom();
    const camera = { pan: { x: 0, y: 0 }, zoom: 0.3 };
    layer.style.transform = 'translate(0px, 0px) scale(0.3)';
    const state = { pan: camera.pan, zoom: 0.3, activeEntityId: 'back-active', cardFullscreen: null, surface: {} };

    // Back active card: screen left=120, top=220.2, width=270, height=180 -> quickbar centered around x=255 -> left=149, top=144
    makeCard({
      id: 'back-active', kind: 'chat', left: 400, top: 734, width: 900, height: 600, zIndex: 40010,
      active: true, selected: true, camera,
    });
    // Back selected ring sitting in empty air [215..395] x [160..310], to the RIGHT of front's 32px narrow grip [180..212]
    makeCard({
      id: 'back-ring', kind: 'file', left: 716.67, top: 533.33, width: 600, height: 500, zIndex: 40005,
      selected: true, camera,
    });
    // Narrow front card: world width=360 * 0.3 = 108px (< 120px -> narrow 32x32 grip pill at [180..212] x [146..178])
    const narrowFront = makeCard({
      id: 'narrow-front', kind: 'browser', left: 600, top: 600, width: 360, height: 500, zIndex: 40050,
      withToolbar: true, camera,
    });

    const layerCtrl = CardChromeLayer.createCardChromeLayerController({
      window: win, document: doc, viewport, layer, state,
      getCamera: () => camera,
      initialEnabled: true,
      initialOcclusionCache: occCache,
    });
    const overlaysCtrl = ChromeOverlays.createCardChromeOverlaysController({
      window: win, document: doc, viewport, layer,
      chromeLayerHost: layerCtrl.host, state,
      getCamera: () => camera,
      pinToSideDock: () => {},
      occlusionHelpers: {
        computeChromeOcclusion: CardChromeLayer.computeChromeOcclusion,
        collectChromeOccluders: CardChromeLayer.collectChromeOccluders,
        outset: CardChromeLayer.CARD_CHROME_OCCLUSION_OUTSET_PX,
        attr: CardChromeLayer.CARD_CHROME_OCCLUDED_ATTR,
      },
      initialEnabled: true,
      initialOcclusionCache: occCache,
    });
    overlaysCtrl.quickbar.getBoundingClientRect = () => {
      const l = parseFloat(overlaysCtrl.quickbar.style.left) || 0;
      const t = parseFloat(overlaysCtrl.quickbar.style.top) || 0;
      return { left: l, top: t, width: 204, height: 36, right: l + 204, bottom: t + 36 };
    };
    overlaysCtrl.setFrameCoordinator(layerCtrl);
    layerCtrl.setSyncPartner(overlaysCtrl);
    layerCtrl.syncNow();
    layerCtrl.syncNow(); // after measured quickbar width=204 -> left=153, top=144

    // Normal narrow (108px < 120px): quickbar hole over bar row [y=2..34] spans ONLY [27..59] (180..212), NOT [27..135] (180..288)!
    const qbClipNarrow = overlaysCtrl.quickbar.style.clipPath;
    assert.ok(qbClipNarrow.includes('27px 2px, 59px 2px, 59px 34px, 27px 34px'), `cache=${occCache}: narrow front bar hole is 32x32 at [27..59]x[2..34] (got ${qbClipNarrow})`);
    assert.ok(!qbClipNarrow.includes('135px 4px'), `cache=${occCache}: no phantom 108px bar hole in empty air (got ${qbClipNarrow})`);

    // Back ring at left=215, top=160: front card body starts at y=180 (local y=20), front grip ends at x=212 (< 215),
    // so top strip y=[0..20] of back-ring MUST NOT be clipped!
    const ringClipNarrow = overlaysCtrl.getRingForCard('back-ring').style.clipPath;
    assert.ok(ringClipNarrow.includes('0px 20px, 73px 20px'), `cache=${occCache}: back-ring top [0..20] stays unclipped in empty air right of 32px grip (got ${ringClipNarrow})`);

    // Boundary: widening front card to world 400 (400 * 0.3 = 120px -> data-narrow="0") restores full 120px bar occlusion!
    narrowFront.style.width = '400px';
    layerCtrl.syncNow();
    const qbClip120 = overlaysCtrl.quickbar.style.clipPath;
    assert.ok(qbClip120.includes('27px 4px, 147px 4px'), `cache=${occCache}: width=120px (non-narrow) restores full 120px bar occlusion (got ${qbClip120})`);
    narrowFront.style.width = '360px';

    // N3OPT-D rail mode (barH=6, barMinW=28): back-active bar becomes 24px compact so quickbar shifts down 8px to top=152;
    // front centered 48x6 rail is [210..258] x [174..180] -> quickbar local [57..105] x [22..28] (and body below y=28)
    layerCtrl.setLowZoomGripHybrid(true);
    layerCtrl.syncNow();
    const qbClipRail = overlaysCtrl.quickbar.style.clipPath;
    assert.ok(qbClipRail.includes('27px 28px, 57px 28px') && qbClipRail.includes('57px 22px, 105px 22px') && qbClipRail.includes('105px 28px, 135px 28px'), `cache=${occCache}: rail mode bar hole is centered 48x6 at [57..105]x[22..28] with [27..57] & [105..135] unclipped above body y=28 (got ${qbClipRail})`);

    // N3OPT-D compact mode (active/selected narrow front, barH=24, barMinW=104): full min-width >= 104px preserved!
    narrowFront.style.width = '270px'; // 81px screen (< 104px compact min-width)
    narrowFront.classList.add('egd-entity-selected');
    layerCtrl.syncNow();
    const qbClipCompact = overlaysCtrl.quickbar.style.clipPath;
    // Front card body is [27..108]x[28..52], compact bar (min-width 104px) overhangs [108..131]x[4..28]
    assert.ok(
      qbClipCompact.includes('27px 4px, 108px 4px') && qbClipCompact.includes('108px 4px, 131px 4px, 131px 28px, 108px 28px'),
      `cache=${occCache}: compact mode preserves 104px min-width bar occlusion overhang (got ${qbClipCompact})`,
    );

    // SUBBAR visible on narrow front card (barH = 32 + 32 = 64): keeps full card width (not shrunk to 32px)
    layerCtrl.setLowZoomGripHybrid(false);
    narrowFront.style.width = '360px'; // 108px screen, still selected -> subbar visible
    layerCtrl.setCardChromeSubbar(true);
    layerCtrl.syncNow();
    const qbClipSubbar = overlaysCtrl.quickbar.style.clipPath;
    assert.ok(qbClipSubbar.includes('27px -16px, 135px -16px'), `cache=${occCache}: visible subbar keeps full 108px occlusion width (got ${qbClipSubbar})`);

    overlaysCtrl.destroy();
    layerCtrl.destroy();
  }
});

test('3. Headless Gecko real-DOM proof: Focus Split 8px gap unoccluded & narrow front card (< 120px) zero phantom quickbar click loss', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-occ-m5-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const res = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.body.style.margin = '0';
    document.documentElement.classList.add('egd-design-virtual');
    document.documentElement.setAttribute('data-egd-card-chrome-layer', '1');

    const layerMod = await import(${JSON.stringify(layerDataUrl)});
    const overlaysMod = await import(${JSON.stringify(overlaysDataUrl)});

    const resetStage = (transform) => {
      document.body.innerHTML = '';
      document.documentElement.className = 'egd-design-virtual';
      document.documentElement.setAttribute('data-egd-card-chrome-layer', '1');
      document.documentElement.removeAttribute('data-egd-n3opt-d');
      document.documentElement.removeAttribute('data-egd-chrome-occluded-bar-dim');
      document.documentElement.removeAttribute('data-egd-chrome-top-clamp');
      const viewport = document.createElement('div');
      viewport.id = 'egd-canvas-viewport';
      viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
      const layer = document.createElement('div');
      layer.id = 'egd-canvas-layer';
      layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform:' + transform + ';';
      viewport.appendChild(layer);
      document.body.appendChild(viewport);
      return { viewport, layer };
    };

    const mkCard = (layer, { id, cls, left, top, width, height, z, title = id }) => {
      const card = document.createElement('div');
      card.id = id;
      card.className = cls;
      card.style.cssText = 'position:absolute; box-sizing:border-box; left:' + left + 'px; top:' + top + 'px; width:' + width + 'px; height:' + height + 'px; z-index:' + z + '; background: var(--egd-surface-elevated);';
      card.innerHTML = cls.includes('egd-chat-card')
        ? '<div class="egd-chat-card-head"><div class="egd-chat-card-header"><span class="egd-chat-card-title">' + title + '</span></div></div><div class="egd-chat-card-body"></div>'
        : '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar"><strong class="egd-card-page-title">' + title + '</strong></div></div>';
      const hit = document.createElement('div');
      hit.className = 'egd-card-resize-hit';
      card.appendChild(hit);
      layer.appendChild(card);
      return card;
    };

    const hitTag = (x, y) => {
      const el = document.elementFromPoint(x, y);
      if (!el) return 'none';
      const item = el.closest?.('.egd-card-chrome-item');
      if (item && el.closest?.('.egd-card-chrome-bar')) return 'chrome-bar:' + item.getAttribute('data-card-id');
      if (el.closest?.('#egd-card-chrome-quickbar')) return 'quickbar:' + (el.closest?.('button')?.getAttribute('data-action') || 'bar');
      const card = el.closest?.('.egd-canvas-card');
      if (card) return 'card:' + card.id;
      return el.id || el.tagName;
    };

    // Part A: Case 1 Focus Split 8px gap
    const st1 = resetStage('translate(0px, 0px) scale(1)');
    document.documentElement.classList.add('egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-split', 'egd-card-focus-stage');
    const p1 = mkCard(st1.layer, {
      id: 'split-left', cls: 'egd-canvas-card egd-desk-window egd-chat-card egd-card-fullscreen egd-card-focus-framed egd-entity-active',
      left: 0, top: 32, width: 636, height: 630, z: 40050,
    });
    const p2 = mkCard(st1.layer, {
      id: 'split-right', cls: 'egd-canvas-card egd-desk-window egd-browser-card egd-card-focus-split-secondary',
      left: 644, top: 32, width: 636, height: 630, z: 40050,
    });
    const s1 = { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: 'split-left', cardFullscreen: { cardId: 'split-left', mode: 'focus', split: { cardId: 'split-right', ratio: 0.5 } }, surface: {} };
    const c1 = layerMod.createCardChromeLayerController({
      window, document, viewport: st1.viewport, layer: st1.layer, state: s1,
      getCamera: () => ({ pan: s1.pan, zoom: 1 }), isLookOn: () => layerMod.isCardChromeLookOn(document), initialEnabled: true,
    });
    c1.syncNow();
    const splitDefault = {
      leftOccluded: c1.getItemForCard('split-left').getAttribute('data-chrome-occluded'),
      leftClip: c1.getItemForCard('split-left').style.clipPath,
      rightOccluded: c1.getItemForCard('split-right').getAttribute('data-chrome-occluded'),
    };
    p1.style.top = '0px'; p2.style.top = '0px';
    c1.setOccludedBarDim(true);
    c1.setTopClampEnabled(true);
    c1.syncNow();
    const splitDimTopClampCount = document.querySelectorAll('.egd-card-chrome-dim-item').length;
    c1.destroy();

    // Part B: Case 3 Narrow front card (< 120px) + back active quickbar
    const st3 = resetStage('translate(0px, 0px) scale(0.3)');
    mkCard(st3.layer, {
      id: 'narrow-back', cls: 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active egd-entity-selected',
      left: 400, top: 734, width: 900, height: 600, z: 40010,
    });
    mkCard(st3.layer, {
      id: 'narrow-front', cls: 'egd-canvas-card egd-desk-window egd-browser-card',
      left: 600, top: 600, width: 360, height: 500, z: 40050,
    });
    const cam3 = { pan: { x: 0, y: 0 }, zoom: 0.3 };
    const s3 = { pan: cam3.pan, zoom: 0.3, activeEntityId: 'narrow-back', cardFullscreen: null, surface: {} };
    const c3 = layerMod.createCardChromeLayerController({
      window, document, viewport: st3.viewport, layer: st3.layer, state: s3,
      getCamera: () => cam3, isLookOn: () => layerMod.isCardChromeLookOn(document), initialEnabled: true,
    });
    const o3 = overlaysMod.createCardChromeOverlaysController({
      window, document, viewport: st3.viewport, layer: st3.layer, chromeLayerHost: c3.host, state: s3,
      getCamera: () => cam3, pinToSideDock: () => {},
      occlusionHelpers: {
        computeChromeOcclusion: layerMod.computeChromeOcclusion,
        collectChromeOccluders: layerMod.collectChromeOccluders,
        outset: layerMod.CARD_CHROME_OCCLUSION_OUTSET_PX,
        attr: layerMod.CARD_CHROME_OCCLUDED_ATTR,
      },
      initialEnabled: true,
    });
    o3.setFrameCoordinator(c3);
    c3.setSyncPartner(o3);
    c3.syncNow();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    c3.syncNow();

    const frontBarRect = c3.getItemForCard('narrow-front').querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const qbRect = o3.quickbar.getBoundingClientRect();
    const sideBtnRect = o3.quickbar.querySelector('[data-action="side-dock"]').getBoundingClientRect();
    const midY = Math.round((qbRect.top + qbRect.bottom) / 2);

    const normalNarrow = {
      frontBarWidth: Math.round(frontBarRect.width),
      frontBarTop: Math.round(frontBarRect.top),
      frontBarBottom: Math.round(frontBarRect.bottom),
      gripHit: hitTag(195, midY),
      gripTop2pxHit: hitTag(195, 147),
      sideBtnCenterHit: hitTag((sideBtnRect.left + sideBtnRect.right) / 2, midY),
      emptyAirHits: [215, 235, 255, 275].map(x => hitTag(x, midY)),
    };

    // Rail mode at 0.3x: centered 48x6 bar at [210..258] x [174..180]
    c3.setLowZoomGripHybrid(true);
    c3.syncNow();
    const railBarRect = c3.getItemForCard('narrow-front').querySelector('.egd-card-chrome-bar').getBoundingClientRect();
    const railMode = {
      railLeft: Math.round(railBarRect.left),
      railWidth: Math.round(railBarRect.width),
      leftOfRailHit: hitTag(195, 177),
      onRailHit: hitTag(234, 177),
      rightOfRailHit: hitTag(270, 177),
    };

    o3.destroy();
    c3.destroy();
    return { splitDefault, splitDimTopClampCount, normalNarrow, railMode };
  })()`);

  assert.equal(res.splitDefault.leftOccluded, '0');
  assert.equal(res.splitDefault.leftClip, '');
  assert.equal(res.splitDefault.rightOccluded, '0');
  assert.equal(res.splitDimTopClampCount, 0);

  assert.equal(res.normalNarrow.frontBarWidth, 32);
  assert.equal(res.normalNarrow.frontBarTop, 146);
  assert.equal(res.normalNarrow.frontBarBottom, 178);
  assert.equal(res.normalNarrow.gripHit, 'chrome-bar:narrow-front', 'front 32px grip keeps pointer priority (0 click theft)');
  assert.equal(res.normalNarrow.gripTop2pxHit, 'chrome-bar:narrow-front', 'top 2px of margin-bottom:2px grip keeps pointer priority');
  assert.equal(res.normalNarrow.sideBtnCenterHit, 'quickbar:side-dock', 'uncovered side-dock button in empty air is clickable');
  assert.ok(
    res.normalNarrow.emptyAirHits.every(h => h.startsWith('quickbar:')),
    `every point across 76px empty air hits quickbar (got ${JSON.stringify(res.normalNarrow.emptyAirHits)})`,
  );

  assert.equal(res.railMode.railLeft, 210);
  assert.equal(res.railMode.railWidth, 48);
  assert.equal(res.railMode.leftOfRailHit, 'quickbar:focus');
  assert.equal(res.railMode.onRailHit, 'chrome-bar:narrow-front');
  assert.equal(res.railMode.rightOfRailHit, 'quickbar:side-dock');
});
