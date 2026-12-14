// 임시 이름 (Lane LOFIX): Look-off (EGDESK_DESIGN_VIRTUAL=off / egdesk.design.virtual=false)
// regression and Headless Gecko proof for Layer 2 card chrome, overlays, and legacy controls:
//   1. Surface script parses cleanly (guards against broken try/catch merge) and refreshes chrome layer on look flip
//   2. Overlays stay hidden and reject clicks when disabled (both initialEnabled: false and mid-session toggle), with look-on negative control
//   3. Headless Gecko proof across 1.0x and 0.45x:
//      - Look OFF (pref-style start & env-style mid-session flip): elementFromPoint never returns chrome layer / overlays / rings / quickbar / rail;
//        legacy window dot clicks (.egd-card-dot-max/min/close) and legacy header drags (.egd-chat-card-header / .egd-desk-window-titlebar) work.
//      - Look ON (negative control): chrome layer, overlays, rings, quickbar, and rail activate; legacy dot click and header drag are blocked while
//        Layer 2 chrome bar actions and grip drag work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJsPath = path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js');
const surfaceJs = readFileSync(surfaceJsPath, 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const chromeLayerModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8');
const chromeOverlaysModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8');
const timerModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskSystemTimer.sys.mjs'), 'utf8');
const scrollRailModuleSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardScrollRail.sys.mjs'), 'utf8');

const toDataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
const chromeLayerDataUrl = toDataUrl(chromeLayerModuleSrc);
const chromeOverlaysDataUrl = toDataUrl(chromeOverlaysModuleSrc);
const scrollRailDataUrl = toDataUrl(scrollRailModuleSrc.replace("from './EGDeskSystemTimer.sys.mjs'", `from '${toDataUrl(timerModuleSrc)}'`));

function createOverlayMockDom() {
  const byId = new Map();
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
      this.style = { setProperty(k, v) { this[k] = String(v); } };
      this.hidden = false;
      this.textContent = '';
      this.title = '';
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
      for (let cur = this; cur; cur = cur.parentNode) if (cur === doc.documentElement) return true;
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
    get offsetWidth() { return this._offsetWidth || parseFloat(this.style.width) || 0; }
    set offsetWidth(v) { this._offsetWidth = v; }
    get offsetHeight() { return this._offsetHeight || parseFloat(this.style.height) || 0; }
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
    getAttribute(k) { return k === 'id' ? (this.id || null) : (this.attrs.has(k) ? this.attrs.get(k) : null); }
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
  }

  const doc = {
    documentElement: new MockNode('html'),
    createElement: (tag) => new MockNode(tag),
    getElementById: (id) => byId.get(id) || null,
  };
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 });
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  const chromeLayer = doc.createElement('div');
  chromeLayer.id = 'egd-card-chrome-layer';
  viewport.append(layer, chromeLayer);
  doc.documentElement.appendChild(viewport);
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, win, viewport, layer, chromeLayer };
}

test('1. LOFIX surface hygiene: eg-desk-surface.uc.js parses cleanly, separates overlays/a11y try-catch, and refreshes chrome layer on look flip', () => {
  execFileSync(process.execPath, ['--check', surfaceJsPath], { encoding: 'utf8' });
  assert.match(
    surfaceJs,
    /console\.warn\(TAG, 'card chrome overlays init failed', err\);\n\s*\}\n\s*try \{\n\s*\/\/ Lane A11Y/,
    'card chrome a11y init sits in its own try/catch outside overlays catch',
  );
  assert.match(
    surfaceJs,
    /function bridgeDesignVirtualField\(bridgeState\)[\s\S]{0,600}state\.cardChromeLayer\?\.refreshLook\?\.\(\);/,
    'bridgeDesignVirtualField synchronously refreshes cardChromeLayer when look flips',
  );
});

test('2. LOFIX overlays disabled guard + negative control: hidden containers and zero clicks while disabled, interactive when enabled', () => {
  const { doc, win, viewport, layer, chromeLayer } = createOverlayMockDom();
  const camera = { pan: { x: 40, y: 68 }, zoom: 0.45 };
  const state = { activeEntityId: 'card-chat', zoom: 0.45, pan: camera.pan, cardFullscreen: null, surface: {} };

  const chatCard = doc.createElement('section');
  chatCard.id = 'card-chat';
  chatCard.className = 'egd-canvas-card egd-chat-card egd-entity-active';
  Object.assign(chatCard.style, { left: '80px', top: '80px', width: '420px', height: '420px', zIndex: '40010' });
  chatCard.offsetWidth = 420;
  chatCard.offsetHeight = 420;
  const header = doc.createElement('div');
  header.className = 'egd-chat-card-header';
  chatCard.appendChild(header);
  layer.appendChild(chatCard);

  const actions = [];
  const overlays = ChromeOverlays.createCardChromeOverlaysController({
    window: win,
    document: doc,
    viewport,
    layer,
    chromeLayerHost: chromeLayer,
    state,
    getCamera: () => camera,
    enterFocusView: (c) => actions.push(`focus:${c.id}`),
    pinToSideDock: (c) => actions.push(`side-dock:${c.id}`),
    closeCard: (c) => actions.push(`close:${c.id}`),
    initialEnabled: false,
  });

  // Start OFF (pref path): every overlay container is hidden and clicks do nothing.
  assert.equal(overlays.isEnabled(), false);
  assert.equal(overlays.host.hidden, true);
  assert.equal(overlays.ringsHost.hidden, true);
  assert.equal(overlays.railSlot.hidden, true);
  assert.equal(overlays.quickbar.hidden, true);
  assert.equal(overlays.quickbar.getAttribute('aria-hidden'), 'true');
  assert.equal(overlays.getRingCount(), 0);
  assert.equal(overlays.getRailHost(), null);
  for (const btn of overlays.quickbar.children) {
    const downEv = btn.dispatch('pointerdown');
    assert.equal(downEv.propagationStopped, false, 'disabled quickbar does not swallow pointerdown');
    btn.dispatch('click');
  }
  assert.deepEqual(actions, [], 'disabled quickbar triggers zero actions');

  // Negative control (look ON): overlays turn on and quickbar actions fire normally.
  overlays.setEnabled(true);
  overlays.syncNow();
  assert.equal(overlays.isEnabled(), true);
  assert.equal(overlays.host.hidden, false);
  assert.equal(overlays.ringsHost.hidden, false);
  assert.equal(overlays.railSlot.hidden, false);
  assert.equal(overlays.quickbar.hidden, false);
  assert.equal(overlays.quickbar.getAttribute('aria-hidden'), 'false');
  assert.equal(overlays.getRingCount(), 1);
  assert.equal(overlays.getRailHost(), overlays.railSlot);
  overlays.quickbar.querySelector('[data-action="focus"]').dispatch('click');
  overlays.quickbar.querySelector('[data-action="side-dock"]').dispatch('click');
  overlays.quickbar.querySelector('[data-action="close"]').dispatch('click');
  assert.deepEqual(actions, ['focus:card-chat', 'side-dock:card-chat', 'close:card-chat']);

  // Flip back OFF (env path / mid-session look off): clears rings, hides all containers, blocks actions.
  actions.length = 0;
  overlays.setEnabled(false);
  overlays.syncNow();
  assert.equal(overlays.isEnabled(), false);
  assert.equal(overlays.host.hidden, true);
  assert.equal(overlays.ringsHost.hidden, true);
  assert.equal(overlays.railSlot.hidden, true);
  assert.equal(overlays.quickbar.hidden, true);
  assert.equal(overlays.quickbar.getAttribute('aria-hidden'), 'true');
  assert.equal(overlays.getRingCount(), 0);
  assert.equal(overlays.getRailHost(), null);
  for (const btn of overlays.quickbar.children) btn.dispatch('click');
  assert.deepEqual(actions, [], 're-disabled quickbar triggers zero actions');
  overlays.destroy();
});

test('3. LOFIX Headless Gecko proof: look OFF (pref start & env mid-session flip) at 1.0x/0.45x never returns layer/overlays from elementFromPoint and keeps legacy dots + header drag working, with look ON negative control', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-lofix-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const result = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.body.style.margin = '0';

    const layerMod = await import(${JSON.stringify(chromeLayerDataUrl)});
    const overlaysMod = await import(${JSON.stringify(chromeOverlaysDataUrl)});
    const railMod = await import(${JSON.stringify(scrollRailDataUrl)});

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.transform = 'translate(40px, 68px) scale(1)';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    const makeCard = ({ id, cls, headerHtml, left, top, width, height, z }) => {
      const card = document.createElement('section');
      card.id = id;
      card.className = 'egd-canvas-card egd-desk-window ' + cls;
      card.style.cssText = 'position:absolute; left:' + left + 'px; top:' + top + 'px; width:' + width + 'px; height:' + height + 'px; z-index:' + z + '; background: Canvas;';
      card.innerHTML = headerHtml
        + '<div class="egd-card-body"><div class="egd-codex-messages" style="height:260px; overflow-y:auto;"><div style="height:1200px; flex:none;">content</div></div></div>'
        + '<div class="egd-card-resize-hit egd-card-resize-hit-se"></div>';
      layer.appendChild(card);
      return card;
    };

    const chatCard = makeCard({
      id: 'card-chat',
      cls: 'egd-chat-card egd-entity-active',
      left: 80, top: 80, width: 420, height: 420, z: 40010,
      headerHtml:
        '<div class="egd-chat-card-head"><div class="egd-chat-card-header" style="height:34px; display:flex; align-items:center;">'
        + '<span class="egd-card-dot egd-card-dot-close" style="display:inline-block;width:12px;height:12px;"></span>'
        + '<span class="egd-card-dot egd-card-dot-min" style="display:inline-block;width:12px;height:12px;"></span>'
        + '<span class="egd-card-dot egd-card-dot-max" style="display:inline-block;width:12px;height:12px;"></span>'
        + '<span class="egd-chat-card-title">대화 창</span>'
        + '</div></div>',
    });
    const browserCard = makeCard({
      id: 'card-browser',
      cls: 'egd-browser-card',
      left: 640, top: 80, width: 480, height: 420, z: 40009,
      headerHtml:
        '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar" style="height:32px; display:flex; align-items:center;">'
        + '<span class="egd-card-dot egd-card-dot-close" style="display:inline-block;width:12px;height:12px;"></span>'
        + '<span class="egd-card-dot egd-card-dot-min" style="display:inline-block;width:12px;height:12px;"></span>'
        + '<span class="egd-card-dot egd-card-dot-max" style="display:inline-block;width:12px;height:12px;"></span>'
        + '<strong class="egd-card-page-title">브라우저 창</strong>'
        + '</div></div>',
    });

    const camera = { pan: { x: 40, y: 68 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-chat', cardFullscreen: null, surface: {} };
    let chromeLayer = null;
    let overlays = null;
    let rail = null;
    const isChromeOn = () => Boolean(chromeLayer?.isEnabled?.());

    // Wire legacy dot clicks & legacy header drag (matching eg-desk-surface.uc.js gating)
    const dotCounts = { max: 0, min: 0, close: 0 };
    browserCard.querySelector('.egd-card-dot-max').addEventListener('click', () => { dotCounts.max += 1; });
    browserCard.querySelector('.egd-card-dot-min').addEventListener('click', () => { dotCounts.min += 1; });
    browserCard.querySelector('.egd-card-dot-close').addEventListener('click', () => { dotCounts.close += 1; });

    const bindLegacyHeaderDrag = (card, headerSel) => {
      const header = card.querySelector(headerSel);
      let drag = null;
      header.addEventListener('mousedown', (ev) => {
        if (ev.button !== 0 || ev.target.closest('.egd-card-dot')) return;
        if (isChromeOn()) return;
        drag = { sx: ev.clientX, sy: ev.clientY, left: parseFloat(card.style.left) || 0, top: parseFloat(card.style.top) || 0 };
        ev.preventDefault();
      });
      window.addEventListener('mousemove', (ev) => {
        if (!drag) return;
        card.style.left = (drag.left + (ev.clientX - drag.sx) / camera.zoom) + 'px';
        card.style.top = (drag.top + (ev.clientY - drag.sy) / camera.zoom) + 'px';
      });
      window.addEventListener('mouseup', () => { drag = null; });
    };
    bindLegacyHeaderDrag(chatCard, '.egd-chat-card-header');
    bindLegacyHeaderDrag(browserCard, '.egd-desk-window-titlebar');

    chromeLayer = layerMod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => layerMod.isCardChromeLookOn(document),
      onActiveChange: (active) => {
        overlays?.setEnabled?.(active);
        rail?.syncGeometry?.();
        rail?.sync?.();
      },
      initialEnabled: true,
    });
    overlays = overlaysMod.createCardChromeOverlaysController({
      window, document, viewport, layer, chromeLayerHost: chromeLayer.host, state,
      getCamera: () => camera,
      initialEnabled: chromeLayer.isEnabled(),
    });
    rail = railMod.createDeskCardScrollRailController({
      document, window, layer, state,
      getChromeHost: () => overlays?.getRailHost?.() || null,
      computeChromeGeometry: (c) => overlays?.computeRailGeometry?.(c) || null,
      isLookOn: () => layerMod.isCardChromeLookOn(document),
    });

    const frames = (n = 3) => new Promise(resolve => {
      const step = (k) => (k <= 0 ? resolve() : requestAnimationFrame(() => step(k - 1)));
      step(n);
    });
    const setZoom = async (zoom, panX, panY) => {
      camera.zoom = zoom;
      camera.pan.x = panX;
      camera.pan.y = panY;
      state.zoom = zoom;
      viewport.style.setProperty('--egd-camera-zoom', String(zoom));
      layer.style.transform = 'translate(' + panX + 'px, ' + panY + 'px) scale(' + zoom + ')';
      chromeLayer.syncNow();
      overlays.syncNow();
      await rail.syncImmediate();
      await frames(2);
    };

    const probePoints = [
      [16, 80], [95, 95], [32, 389], [100, 389], [156, 389], [15, 430], [15, 474], [95, 455],
    ];
    const inspectHits = () => probePoints.map(([x, y]) => {
      const el = document.elementFromPoint(x, y);
      return {
        x, y,
        id: el?.id || null,
        cls: typeof el?.className === 'string' ? el.className : null,
        hitsChromeOrOverlay: Boolean(el?.closest?.('#egd-card-chrome-layer, #egd-card-chrome-overlays, .egd-card-chrome-ring, #egd-card-chrome-quickbar, #egd-card-scroll-rail')),
      };
    });

    const testDrag = (node, card, dx, dy) => {
      const beforeL = parseFloat(card.style.left) || 0;
      const beforeT = parseFloat(card.style.top) || 0;
      const r = node.getBoundingClientRect();
      const sx = Math.round(r.left + r.width / 2);
      const sy = Math.round(r.top + r.height / 2);
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: sx, clientY: sy });
      node.dispatchEvent(down);
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: sx + dx, clientY: sy + dy }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, buttons: 0, clientX: sx + dx, clientY: sy + dy }));
      const afterL = parseFloat(card.style.left) || 0;
      const afterT = parseFloat(card.style.top) || 0;
      card.style.left = beforeL + 'px';
      card.style.top = beforeT + 'px';
      return { dx: Math.round(afterL - beforeL), dy: Math.round(afterT - beforeT), downDefaultPrevented: down.defaultPrevented };
    };

    const runPhase = async (label) => {
      await setZoom(1.0, 40, 68);
      const hits1x = inspectHits();
      const containers1x = {
        layerHidden: chromeLayer.host.hidden,
        layerDisplay: getComputedStyle(chromeLayer.host).display,
        overlaysHidden: overlays.host.hidden,
        overlaysDisplay: getComputedStyle(overlays.host).display,
        ringsHidden: overlays.ringsHost.hidden,
        railSlotHidden: overlays.railSlot.hidden,
        quickbarHidden: overlays.quickbar.hidden,
        quickbarDisplay: getComputedStyle(overlays.quickbar).display,
        railHidden: rail.element.hidden,
        railDisplay: getComputedStyle(rail.element).display,
        ringCount: overlays.getRingCount(),
        chromeItems: chromeLayer.getEntryCount(),
      };

      const maxBefore = dotCounts.max;
      const minBefore = dotCounts.min;
      const closeBefore = dotCounts.close;
      const maxEv = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      const minEv = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      const closeEv = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      browserCard.querySelector('.egd-card-dot-max').dispatchEvent(maxEv);
      browserCard.querySelector('.egd-card-dot-min').dispatchEvent(minEv);
      browserCard.querySelector('.egd-card-dot-close').dispatchEvent(closeEv);
      const legacyDots = {
        maxDelta: dotCounts.max - maxBefore,
        minDelta: dotCounts.min - minBefore,
        closeDelta: dotCounts.close - closeBefore,
        maxPrevented: maxEv.defaultPrevented,
      };

      const legacyChatDrag = testDrag(chatCard.querySelector('.egd-chat-card-header'), chatCard, 60, 40);
      const legacyBrowserDrag = testDrag(browserCard.querySelector('.egd-desk-window-titlebar'), browserCard, 60, 40);

      let chromeMaxDelta = null;
      let chromeGripDrag = null;
      if (chromeLayer.isEnabled()) {
        const chromeBtnMax = chromeLayer.getItemForCard('card-browser')?.querySelector('.egd-card-chrome-btn-max');
        const beforeChromeMax = dotCounts.max;
        chromeBtnMax?.click();
        chromeMaxDelta = dotCounts.max - beforeChromeMax;
        const chromeGrip = chromeLayer.getItemForCard('card-chat')?.querySelector('.egd-card-chrome-grip');
        if (chromeGrip) chromeGripDrag = testDrag(chromeGrip, chatCard, 50, 30);
      }

      await setZoom(0.45, 370, 210);
      const hits045 = inspectHits();
      const quickbar045 = {
        hidden: overlays.quickbar.hidden,
        display: getComputedStyle(overlays.quickbar).display,
        rectWidth: Math.round(overlays.quickbar.getBoundingClientRect().width),
      };

      return { label, enabled: chromeLayer.isEnabled(), containers1x, hits1x, hits045, quickbar045, legacyDots, legacyChatDrag, legacyBrowserDrag, chromeMaxDelta, chromeGripDrag };
    };

    // Phase A: Look OFF from start (pref path)
    const prefOff = await runPhase('pref-look-off');

    // Phase B: Look ON (negative control)
    document.documentElement.classList.add('egd-design-virtual');
    await Promise.resolve();
    await frames(3);
    const lookOn = await runPhase('look-on-control');

    // Phase C: Look flipped OFF mid-session (env path)
    document.documentElement.classList.remove('egd-design-virtual');
    await Promise.resolve();
    await frames(3);
    const envFlipOff = await runPhase('env-flip-look-off');

    rail.dispose();
    overlays.destroy();
    chromeLayer.destroy();
    return { prefOff, lookOn, envFlipOff };
  })()`);

  for (const phase of [result.prefOff, result.envFlipOff]) {
    assert.equal(phase.enabled, false, `${phase.label}: chrome layer effectively off`);
    assert.equal(phase.containers1x.layerHidden, true, `${phase.label}: layer host hidden`);
    assert.equal(phase.containers1x.layerDisplay, 'none', `${phase.label}: layer display none`);
    assert.equal(phase.containers1x.overlaysHidden, true, `${phase.label}: overlays host hidden`);
    assert.equal(phase.containers1x.overlaysDisplay, 'none', `${phase.label}: overlays display none`);
    assert.equal(phase.containers1x.ringsHidden, true, `${phase.label}: ringsHost hidden`);
    assert.equal(phase.containers1x.railSlotHidden, true, `${phase.label}: railSlot hidden`);
    assert.equal(phase.containers1x.quickbarHidden, true, `${phase.label}: quickbar hidden at 1x`);
    assert.equal(phase.containers1x.quickbarDisplay, 'none', `${phase.label}: quickbar display none at 1x`);
    assert.equal(phase.containers1x.railHidden, true, `${phase.label}: scroll rail hidden`);
    assert.equal(phase.containers1x.railDisplay, 'none', `${phase.label}: scroll rail display none`);
    assert.equal(phase.containers1x.ringCount, 0, `${phase.label}: zero rings`);
    assert.equal(phase.containers1x.chromeItems, 0, `${phase.label}: zero chrome items`);
    assert.equal(phase.quickbar045.hidden, true, `${phase.label}: quickbar hidden at 0.45x`);
    assert.equal(phase.quickbar045.display, 'none', `${phase.label}: quickbar display none at 0.45x`);
    assert.equal(phase.quickbar045.rectWidth, 0, `${phase.label}: quickbar 0px box at 0.45x`);

    for (const h of [...phase.hits1x, ...phase.hits045]) {
      assert.equal(h.hitsChromeOrOverlay, false, `${phase.label}: elementFromPoint(${h.x},${h.y}) must not hit chrome/overlays/rail (got ${h.id || h.cls})`);
    }

    assert.equal(phase.legacyDots.maxDelta, 1, `${phase.label}: legacy dot-max click works`);
    assert.equal(phase.legacyDots.minDelta, 1, `${phase.label}: legacy dot-min click works`);
    assert.equal(phase.legacyDots.closeDelta, 1, `${phase.label}: legacy dot-close click works`);
    assert.equal(phase.legacyDots.maxPrevented, false, `${phase.label}: legacy dot-max not prevented`);
    assert.deepEqual({ dx: phase.legacyChatDrag.dx, dy: phase.legacyChatDrag.dy }, { dx: 60, dy: 40 }, `${phase.label}: legacy chat header drag moves card`);
    assert.deepEqual({ dx: phase.legacyBrowserDrag.dx, dy: phase.legacyBrowserDrag.dy }, { dx: 60, dy: 40 }, `${phase.label}: legacy browser titlebar drag moves card`);
  }

  // Negative control (Look ON): Layer 2 chrome & overlays active; legacy dot & header drag blocked; Layer 2 chrome actions work.
  const on = result.lookOn;
  assert.equal(on.enabled, true, 'look-on: chrome layer active');
  assert.equal(on.containers1x.layerHidden, false, 'look-on: layer visible');
  assert.equal(on.containers1x.overlaysHidden, false, 'look-on: overlays visible');
  assert.equal(on.containers1x.ringsHidden, false, 'look-on: ringsHost visible');
  assert.equal(on.containers1x.railSlotHidden, false, 'look-on: railSlot visible');
  assert.equal(on.containers1x.ringCount, 1, 'look-on: active selection ring present');
  assert.equal(on.containers1x.chromeItems, 2, 'look-on: 2 chrome bar items rendered');
  assert.equal(on.quickbar045.hidden, false, 'look-on: quickbar visible at 0.45x');
  assert.ok(on.quickbar045.rectWidth > 80, `look-on: quickbar rendered width (${on.quickbar045.rectWidth}px)`);
  assert.equal(on.legacyDots.maxDelta, 0, 'look-on: legacy dot-max click blocked');
  assert.equal(on.legacyDots.minDelta, 0, 'look-on: legacy dot-min click blocked');
  assert.equal(on.legacyDots.closeDelta, 0, 'look-on: legacy dot-close click blocked');
  assert.equal(on.legacyDots.maxPrevented, true, 'look-on: legacy dot-max defaultPrevented');
  assert.equal(on.legacyChatDrag.dx, 0, 'look-on: legacy chat header drag blocked');
  assert.equal(on.legacyBrowserDrag.dx, 0, 'look-on: legacy browser titlebar drag blocked');
  assert.equal(on.chromeMaxDelta, 1, 'look-on: Layer 2 chrome maximize button dispatches underlying action');
  assert.deepEqual({ dx: on.chromeGripDrag?.dx, dy: on.chromeGripDrag?.dy }, { dx: 50, dy: 30 }, 'look-on: Layer 2 chrome grip drag moves card');
});
