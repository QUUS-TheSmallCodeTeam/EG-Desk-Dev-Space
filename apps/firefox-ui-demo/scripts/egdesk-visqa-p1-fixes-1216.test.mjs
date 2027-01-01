// 임시 이름(승인 대기): Lane visqa-p1-fixes-1216
// Root-cause regression & strict negative-control proofs for Visual QA P1-1, P1-2, P1-3:
//   P1-1: Background connector pills covered by higher-z foreground non-minimized cards are occluded
//         (hidden + pointer-events disabled), while unoccluded, connect-mode, and inline-editing pills stay active.
//   P1-2: Narrow viewport (800x600, 0.72x) left rail #egd-preset-bag retreat clamps cleanly inside viewport
//         (left >= minVisibleLeftPx, 0px left clipping) without weakening any existing zoomRailCardClearance test.
//   P1-3: Low-zoom (0.4x, 0.25x) bottom board region headers use target counter-scaled screen size and
//         bottom-origin anchoring so they achieve 0 px² overlap against BOTH own member cards/landmark tiles
//         AND Layer 2 chrome bars (V2 preserved), while leaving 1.0x untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Connectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const connectorsSrc = readFileSync(path.join(appDir, 'overlay/resources/EGDeskCanvasConnectors.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');

function rectOverlapArea(a, b) {
  if (!a || !b) return 0;
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  return x1 > x0 && y1 > y0 ? (x1 - x0) * (y1 - y0) : 0;
}

class MiniNode {
  constructor(tag = 'div', { id = '', className = '' } = {}) {
    this.localName = String(tag).toLowerCase();
    this.tagName = this.localName.toUpperCase();
    this.id = id;
    this.className = className;
    this.children = [];
    this.parentNode = null;
    this.attrs = new Map();
    this.dataset = {};
    this.hidden = false;
    this.textContent = '';
    this.listeners = new Map();
    this._offsetWidth = 0;
    this._offsetHeight = 0;
    this._rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    const props = new Map();
    this.style = {
      setProperty(k, v) { props.set(k, String(v)); this[k] = String(v); },
      getPropertyValue(k) { return props.get(k) ?? this[k] ?? ''; },
      removeProperty(k) { props.delete(k); delete this[k]; },
    };
  }
  get parentElement() { return this.parentNode; }
  get isConnected() {
    let cur = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur.localName === 'html';
  }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return i >= 0 ? (this.parentNode.children[i + 1] || null) : null;
  }
  get offsetWidth() { return this._offsetWidth; }
  set offsetWidth(v) { this._offsetWidth = v; }
  get offsetHeight() { return this._offsetHeight; }
  set offsetHeight(v) { this._offsetHeight = v; }
  get offsetLeft() { return this._rect.left; }
  get offsetTop() { return this._rect.top; }
  setRect(r) {
    const left = r.left ?? r.x ?? 0;
    const top = r.top ?? r.y ?? 0;
    const width = r.width ?? r.w ?? 0;
    const height = r.height ?? r.h ?? 0;
    this._rect = { left, top, width, height, right: left + width, bottom: top + height };
    return this;
  }
  getBoundingClientRect() { return { ...this._rect }; }
  get classList() {
    const self = this;
    const list = () => String(self.className || '').split(/\s+/).filter(Boolean);
    return {
      add: (...cs) => { self.className = [...new Set([...list(), ...cs.filter(Boolean)])].join(' '); },
      remove: (...cs) => { self.className = list().filter((c) => !cs.includes(c)).join(' '); },
      contains: (c) => list().includes(c),
    };
  }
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
    if (k === 'class') return this.className;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      if (camel in this.dataset) return String(this.dataset[camel]);
    }
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  getAttributeNames() { return [...this.attrs.keys()]; }
  hasAttribute(k) { return this.getAttribute(k) !== null; }
  removeAttribute(k) {
    this.attrs.delete(k);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }
  appendChild(c) {
    if (!c) return c;
    c.remove();
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  insertBefore(c, ref) {
    if (!c) return c;
    c.remove();
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c);
    else this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; }
    return c;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceChildren(...nodes) {
    for (const c of [...this.children]) c.remove();
    for (const n of nodes) this.appendChild(n);
  }
  contains(node) {
    let cur = node;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  matches(selector) {
    return String(selector).split(',').map((s) => s.trim()).some((s) => {
      if (!s) return false;
      const parts = s.split(/(?=[.#\[])/);
      for (const p of parts) {
        if (p.startsWith('.')) { if (!this.classList.contains(p.slice(1))) return false; }
        else if (p.startsWith('#')) { if (this.id !== p.slice(1)) return false; }
        else if (p.startsWith('[')) {
          const m = p.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (!m) return false;
          const val = this.getAttribute(m[1]);
          if (m[2] !== undefined ? val !== m[2] : val == null) return false;
        } else if (p && this.localName !== p.toLowerCase()) return false;
      }
      return true;
    });
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function makeFakeDoc({ chromeLayer = true, chromeLayerPill = false } = {}) {
  const html = new MiniNode('html');
  html.classList.add('egd-design-virtual');
  if (chromeLayer) html.setAttribute('data-egd-card-chrome-layer', '1');
  if (chromeLayerPill) html.setAttribute('data-egd-chrome-layer-pill', '1');
  const viewport = new MiniNode('div', { id: 'egd-canvas-viewport' });
  const layer = new MiniNode('div', { id: 'egd-canvas-layer' });
  layer.style.transform = 'translate(0px, 0px) scale(1)';
  viewport.appendChild(layer);
  const layer2 = new MiniNode('div', { id: 'egd-card-chrome-layer' });
  viewport.appendChild(layer2);
  html.appendChild(viewport);
  const doc = {
    documentElement: html,
    createElement: (tag) => new MiniNode(tag),
    createElementNS: (_ns, tag) => new MiniNode(tag),
    getElementById: (id) => html.querySelector(`#${id}`),
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
  };
  return { doc, html, viewport, layer, layer2 };
}

test('P1-1: Background connector pill covered by higher-z foreground card is occluded (08-settings-or-vbrief), works with CHROME_LAYER_PILL OFF/ON, and restores on raise/close/connect/edit', () => {
  assert.equal(typeof Connectors.isConnectorPillOccluded, 'function', 'isConnectorPillOccluded exported');
  assert.equal(typeof Connectors.computeConnectorPillWorldBox, 'function', 'computeConnectorPillWorldBox exported');
  assert.equal(Connectors.CANVAS_CONNECTOR_OCCLUDED_ATTR, 'data-connector-occluded');

  // Exact 08-settings-or-vbrief coordinates from telemetry.json
  const fileRect = { x: 462, y: 88, width: 414, height: 260 };
  const browserRect = { x: 932, y: 88, width: 328, height: 260 };
  const memoRect = { x: 108, y: 548, width: 324, height: 164 };
  const boardB0Rect = { x: 108, y: 820, width: 496, height: 248 };
  const settingsRect = { x: 722, y: 90, width: 470, height: 558 };

  for (const chromeLayerPill of [false, true]) {
    const dom = makeFakeDoc({ chromeLayer: true, chromeLayerPill });
    const makeCard = (id, rect, zIndex) => {
      const c = new MiniNode('div', { id, className: 'egd-canvas-card' });
      c.style.zIndex = String(zIndex);
      dom.layer.appendChild(c);
      return { kind: 'card', id, element: c, rect };
    };
    const tFile = makeCard('card-qa-file', fileRect, 40020);
    const tBrowser = makeCard('card-qa-browser', browserRect, 40018);
    const tMemo = makeCard('card-qa-memo', memoRect, 40016);
    const tBoardB0 = makeCard('proj-board-b-member-0', boardB0Rect, 40010);
    const tSettings = makeCard('egd-settings-card-10', settingsRect, 40081);
    const targets = [tFile, tBrowser, tMemo, tBoardB0, tSettings];

    const ctrl = Connectors.createCanvasConnectorController({
      document: dom.doc,
      window: {},
      canvasLayer: dom.layer,
      getTargetRect: (_kind, id) => targets.find((t) => t.id === id)?.rect || null,
      listTargets: () => targets.filter((t) => !t.element.hidden && t.element.isConnected),
      getZoom: () => 1,
    });

    ctrl.store.addConnector({
      id: 'conn-qa-1',
      from: { kind: 'card', id: 'card-qa-file', side: 'right' },
      to: { kind: 'card', id: 'card-qa-browser', side: 'left' },
      label: '핵심 근거',
      state: 'active',
    });
    ctrl.store.addConnector({
      id: 'conn-qa-2',
      from: { kind: 'card', id: 'card-qa-memo', side: 'bottom' },
      to: { kind: 'card', id: 'proj-board-b-member-0', side: 'top' },
      label: '층 비교 참조',
      state: 'idle',
    });
    ctrl.syncAll();

    const getPill = (id) => dom.html.querySelectorAll('.egd-desk-connector-pill').find((p) => p.getAttribute('data-connector-id') === id);
    const p1 = getPill('conn-qa-1');
    const p2 = getPill('conn-qa-2');
    assert.ok(p1 && p2, `chromeLayerPill=${chromeLayerPill}: both pills mounted`);

    // 1. conn-qa-1 (endpoints z:40020/40018) covered by Settings (z:40081) -> occluded!
    assert.equal(p1.getAttribute('data-connector-occluded'), 'true', `chromeLayerPill=${chromeLayerPill}: conn-qa-1 occluded behind Settings`);
    assert.equal(p1.getAttribute('aria-hidden'), 'true');
    assert.equal(p1.hidden, true);
    // 2. Unoccluded conn-qa-2 untouched (no extra attributes!)
    assert.equal(p2.getAttribute('data-connector-occluded'), null, `chromeLayerPill=${chromeLayerPill}: unoccluded conn-qa-2 untouched`);
    assert.equal(p2.getAttribute('aria-hidden'), null);
    assert.equal(p2.hidden, false);

    // 3. Connect Mode reveals occluded pills so user can inspect/remove connectors; leaving Connect Mode re-occludes
    ctrl.setConnectMode(true);
    assert.equal(p1.getAttribute('data-connector-occluded'), null, 'connect mode reveals pill');
    assert.equal(p1.hidden, false);
    ctrl.setConnectMode(false);
    assert.equal(p1.getAttribute('data-connector-occluded'), 'true', 'exiting connect mode re-occludes pill');

    // 4. Actively editing inline label keeps pill visible
    const editForm = dom.doc.createElement('div');
    editForm.className = 'egd-conn-inline-edit';
    editForm.setAttribute('data-connector-id', 'conn-qa-1');
    (ctrl.pillLayerEditHost?.() || ctrl.ensureLayer()).appendChild(editForm);
    ctrl.syncPillOcclusion();
    assert.equal(p1.getAttribute('data-connector-occluded'), null, 'inline editing keeps pill visible');
    editForm.remove();
    ctrl.syncPillOcclusion();
    assert.equal(p1.getAttribute('data-connector-occluded'), 'true', 'closing editor re-occludes pill');

    // 5. Minimizing/collapsing foreground Settings card un-occludes conn-qa-1
    tSettings.element.classList.add('egd-card-collapsed');
    ctrl.syncPillOcclusion();
    assert.equal(p1.getAttribute('data-connector-occluded'), null, 'collapsed foreground card does not occlude pill');
    tSettings.element.classList.remove('egd-card-collapsed');
    ctrl.syncPillOcclusion();
    assert.equal(p1.getAttribute('data-connector-occluded'), 'true');

    // 6. Wave 2 P1-3 contract fix: connector SVG paths render behind all cards (z-index: 4), so raising ONE
    //    endpoint (card-qa-file z:40082 > Settings z:40081) while non-endpoint Settings still physically covers
    //    the pill MUST keep conn-qa-1 occluded (zero bleed-through onto Settings); moving Settings clear restores it.
    tFile.element.style.zIndex = '40082';
    ctrl.syncPillOcclusion();
    assert.equal(p1.getAttribute('data-connector-occluded'), 'true', 'raising one endpoint keeps pill occluded while 3rd card still covers it');
    tSettings.rect = { ...settingsRect, x: 1000 };
    ctrl.syncPillOcclusion();
    assert.equal(p1.getAttribute('data-connector-occluded'), null, 'moving 3rd card clear of pill restores pill');
    tSettings.rect = settingsRect;
    tFile.element.style.zIndex = '40020';
    ctrl.syncPillOcclusion();
    assert.equal(p1.getAttribute('data-connector-occluded'), 'true');

    // 7. Removing/closing foreground Settings card restores conn-qa-1 immediately
    tSettings.element.remove();
    ctrl.syncPillOcclusion();
    assert.equal(p1.getAttribute('data-connector-occluded'), null, 'closing foreground card restores pill');
    assert.equal(p1.hidden, false);

    ctrl.dispose();
  }

  // CSS rule inside EGD-DESIGN-V9-VISQAFIX (after L41454) hides & disables pointer-events cleanly
  const begin = '/* EGD-DESIGN-V9-VISQAFIX-BEGIN */';
  const end = '/* EGD-DESIGN-V9-VISQAFIX-END */';
  const bIdx = surfaceCss.indexOf(begin);
  const eIdx = surfaceCss.indexOf(end);
  assert.ok(bIdx > 0 && eIdx > bIdx);
  const visqaCss = surfaceCss.slice(bIdx, eIdx + end.length);
  const rules = readCssRules(visqaCss);
  const occRule = rules.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-desk-connector-pill[data-connector-occluded="true"]'));
  assert.ok(occRule, 'EGD-DESIGN-V9-VISQAFIX declares occluded connector pill rule');
  const occDecl = Object.fromEntries(occRule.declarations);
  assert.equal(occDecl.display, 'none');
  assert.equal(occDecl['pointer-events'], 'none');

  // Surface wiring triggers syncPillOcclusion on card focus/activation/close/drag
  assert.match(surfaceJs, /syncPillOcclusion:\s*\(\)\s*=>\s*controller\.syncPillOcclusion\?\.\(\)/);
  for (const name of ['focusCanvasCard', 'setActiveEntity']) {
    const from = surfaceJs.indexOf(`  function ${name}(`), body = surfaceJs.slice(from, surfaceJs.indexOf('\n  }\n', from));
    assert.ok(from > 0, name);
    assert.match(body, /state\.canvasConnectors\?\.syncPillOcclusion\?\.\(\)/, name);
  }
});

test('P1-2: Narrow viewport (800x600, 0.72x) clamps #egd-preset-bag retreat so rail never clips off left edge (vpOverflow.left === 0)', () => {
  // Exact 06-narrow-800x600.png telemetry: rail home left=14, width=72, card-qa-chat left=76.3
  const railRect = { left: 14, top: 92.2, width: 72, height: 440 };
  const narrowCards = [
    { id: 'card-qa-chat', x: 76.3, y: 63.4, width: 230.4, height: 302.4 },
    { id: 'card-qa-memo', x: 77.77, y: 394.57, width: 233.28, height: 118.08 },
  ];

  // 1. Even without explicit minVisibleLeftPx, minShiftPx must NOT gratuitously push rail off-screen
  const bare = SurfaceState.computeZoomRailCardClearanceState({
    zoom: 0.72,
    railRect,
    cardRects: narrowCards,
  });
  assert.equal(bare.yielded, true);
  assert.ok(railRect.left + bare.shiftX >= 0, `rail left (${railRect.left + bare.shiftX}) must never go negative (got shiftX=${bare.shiftX})`);

  // 2. With minVisibleLeftPx: 4 (what runtime passes), rail keeps >= 4px margin and still clears card-qa-chat (71.68 < 76.3)
  const clamped = SurfaceState.computeZoomRailCardClearanceState({
    zoom: 0.72,
    railRect,
    cardRects: narrowCards,
    config: { minVisibleLeftPx: 4 },
  });
  assert.equal(clamped.yielded, true);
  assert.equal(clamped.shiftX, -10, 'clamps retreat to floor(14 - 4) = 10px');
  assert.equal(railRect.left + clamped.shiftX, 4, 'left edge sits cleanly at +4px');
  assert.ok(clamped.effectiveRailRight <= 76.3, `effectiveRailRight (${clamped.effectiveRailRight}) clears card-qa-chat (76.3)`);
  assert.equal(clamped.clearedFully, true);

  // 3. Even with a card deeply under the rail (x: 4), minVisibleLeftPx: 4 never slices rail off-screen
  const deepClamped = SurfaceState.computeZoomRailCardClearanceState({
    zoom: 0.35,
    railRect,
    cardRects: [{ id: 'card-deep', x: 4, y: 120, width: 280, height: 180 }],
    config: { minVisibleLeftPx: 4 },
  });
  assert.equal(deepClamped.yielded, true);
  assert.equal(deepClamped.shiftX, -10);
  assert.equal(railRect.left + deepClamped.shiftX, 4);

  // 4. Ultra-narrow rail already at left=2 with minVisibleLeftPx=4 stays >= 0 (shiftX=0, no negative slide)
  const ultraNarrow = SurfaceState.computeZoomRailCardClearanceState({
    zoom: 0.72,
    railRect: { left: 2, top: 92, width: 72, height: 400 },
    cardRects: [{ id: 'c', x: 40, y: 100, width: 200, height: 180 }],
    config: { minVisibleLeftPx: 4 },
  });
  assert.equal(ultraNarrow.yielded, true);
  assert.equal(ultraNarrow.shiftX, 0);
  assert.ok(2 + ultraNarrow.shiftX >= 0);

  // 5. Runtime zoomRailCardClearanceSync from eg-desk-surface.uc.js wires minVisibleLeftPx and keeps left >= 4px
  const railBlockMatch = surfaceJs.match(/\/\/ EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-END/);
  assert.ok(railBlockMatch, 'ZOOMRAILCLEARANCE JS block exists');
  const root = new MiniNode('html');
  root.classList.add('egd-design-virtual');
  const bag = new MiniNode('div', { id: 'egd-preset-bag' }).setRect({ left: 14, top: 92.2, width: 72, height: 440 });
  bag.offsetWidth = 72;
  bag.offsetHeight = 440;
  root.appendChild(bag);
  const doc = {
    documentElement: root,
    activeElement: null,
    getElementById: (id) => (id === 'egd-preset-bag' ? bag : null),
  };
  const win = {
    innerWidth: 800,
    innerHeight: 600,
    getComputedStyle: () => ({ transform: 'none' }),
    addEventListener() {},
    removeEventListener() {},
  };
  const state = { zoom: 0.72, codex: {}, cardFullscreen: null };
  const api = new Function(
    'state', 'document', 'window', 'SurfaceState', 'designVirtualWatch',
    `${railBlockMatch[0]}\nreturn { bridgeZoomRailCardClearanceField, zoomRailCardClearanceSync };`,
  )(state, doc, win, SurfaceState, { isOn: () => true });

  api.bridgeZoomRailCardClearanceField({ capabilities: { zoomRailCardClearance: true } });
  const chatCard = new MiniNode('div', { id: 'card-qa-chat', className: 'egd-canvas-card' });
  root.appendChild(chatCard);
  const entries = new Map([[chatCard, { card: chatCard, level: 'detail', inView: true, rect: { x: 76.3, y: 63.4, width: 230.4, height: 302.4 } }]]);
  const res = api.zoomRailCardClearanceSync({ entries, zoom: 0.72 });
  assert.equal(res.yielded, true);
  assert.equal(res.shiftX, -10, 'runtime sync clamps shiftX to -10px (not -24px)');
  assert.ok(14 + res.shiftX >= 4, 'runtime #egd-preset-bag stays >= 4px inside viewport');
  assert.equal(bag.style.getPropertyValue('--egd-zoom-rail-shift-x'), '-10px');
});

test('P1-3: Low-zoom (0.4x, 0.25x) bottom board headers achieve 0 px² overlap against own member cards/landmark tiles AND Layer 2 chrome bars even when --egd-board-label-scale updates after renderSemanticProjections (1.0x untouched)', () => {
  const w14Match = surfaceJs.match(/\/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-FOCUSQUIETCHROME-JS-END/);
  const w6Match = surfaceJs.match(/\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/);
  assert.ok(w14Match && w6Match, 'W14 and W6 blocks found');

  // Gecko-faithful simulation of apply() order:
  //   1. layer.style.transform = scale(newZoom)
  //   2. renderSemanticProjections -> W6 + W14 run WHILE --egd-board-label-scale STILL holds oldScale!
  //   3. layer.style.setProperty('--egd-board-label-scale', String(1 / newZoom)) runs AFTER W14!
  //   4. head has CSS bottom: 100%, transform-origin: 0 100%, and offset padding shrinks height 42 -> 32!
  function runGeckoCameraSequence({ w14Enabled = true, w6Enabled = true } = {}) {
    const dom = makeFakeDoc({ chromeLayer: true });
    const win = {
      innerWidth: 1280,
      innerHeight: 720,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
      addEventListener() {},
      removeEventListener() {},
    };
    const state = {
      codex: {},
      activeEntityId: 'card-qa-chat',
      cardFullscreen: null,
      refreshSemanticProjections() {},
    };

    // Board B world coords + row of cards above Board B from qa-post48 telemetry
    // (blocks moving Board B head upward, forcing bottom placement exactly like 02-desk-04x & 03-desk-025x!):
    //   memo:     { x: 108, y: 548, w: 324, h: 164 }
    //   termMiss: { x: 468, y: 448, w: 320, h: 250 }
    //   termLive: { x: 806, y: 448, w: 404, h: 304 }
    //   member-0: { x: 108, y: 820, w: 496, h: 248 }
    //   member-1: { x: 636, y: 820, w: 496, h: 254 }
    //   region:   { x: 84, y: 760, w: 1072, h: 338 }
    const memoWorld = { x: 108, y: 548, width: 324, height: 164 };
    const termMissWorld = { x: 468, y: 448, width: 320, height: 250 };
    const termLiveWorld = { x: 806, y: 448, width: 404, height: 304 };
    const member0World = { x: 108, y: 820, width: 496, height: 248 };
    const member1World = { x: 636, y: 820, width: 496, height: 254 };
    const regionWorld = { x: 84, y: 760, width: 1072, height: 338 };

    let curZoom = 1.0;
    let curPan = { x: 0, y: 0 };
    let appliedLabelScale = 1.0; // starts at 1.0x!
    dom.layer.style.setProperty('--egd-board-label-scale', '1');

    const proj = (w) => ({
      x: curPan.x + w.x * curZoom,
      y: curPan.y + w.y * curZoom,
      width: w.width * curZoom,
      height: w.height * curZoom,
    });

    const makeCard = (id, cls, worldRect) => {
      const c = new MiniNode('section', { id, className: `egd-canvas-card ${cls}` });
      const hdr = new MiniNode('div', { className: 'egd-card-header' });
      c.appendChild(hdr);
      c.getBoundingClientRect = () => {
        const s = proj(worldRect);
        return { left: s.x, top: s.y, width: s.width, height: s.height, right: s.x + s.width, bottom: s.y + s.height };
      };
      dom.layer.appendChild(c);
      return c;
    };
    const memoCard = makeCard('card-qa-memo', 'egd-memo-card', memoWorld);
    const termMissCard = makeCard('card-qa-terminal-missing', 'egd-board-missing', termMissWorld);
    const termLiveCard = makeCard('egd-terminal-card-9', 'egd-terminal-card', termLiveWorld);
    const member0 = makeCard('proj-board-b-member-0', 'egd-widget-card', member0World);
    const member1 = makeCard('proj-board-b-member-1', 'egd-browser-card', member1World);

    const region = new MiniNode('section', { id: 'proj-board-b', className: 'egd-board-region' });
    region.getBoundingClientRect = () => {
      const s = proj(regionWorld);
      return { left: s.x, top: s.y, width: s.width, height: s.height, right: s.x + s.width, bottom: s.y + s.height };
    };
    const head = new MiniNode('div', { className: 'egd-board-region-head' });
    const title = new MiniNode('button', { className: 'egd-board-region-title' });
    title.textContent = '보드 B · 층 비교';
    head.appendChild(title);
    region.appendChild(head);
    dom.layer.appendChild(region);

    // Gecko layout metrics: unoffset padding: 0 0 10px -> 42px; offset pill padding: 2px 8px + border -> 32px
    Object.defineProperty(head, 'offsetWidth', {
      get: () => 144.52,
      configurable: true,
    });
    Object.defineProperty(head, 'offsetHeight', {
      get: () => (head.dataset.egdFocusQuietLabelOffset === 'true' ? 32 : 42),
      configurable: true,
    });
    // Exact Gecko getBoundingClientRect() with bottom: 100%, transform-origin: 0 100%,
    // transform: translate(tx, ty) scale(--egd-board-label-scale) inside layer scale(curZoom)!
    head.getBoundingClientRect = () => {
      const r = region.getBoundingClientRect();
      const tx = head.dataset.egdFocusQuietLabelOffset === 'true'
        ? (parseFloat(head.style.getPropertyValue('--egd-focus-quiet-label-tx')) || 0)
        : (head.dataset.egdLandmarkLabelOffset === 'true'
          ? (parseFloat(head.style.getPropertyValue('--egd-landmark-label-tx')) || 0)
          : 0);
      const ty = head.dataset.egdFocusQuietLabelOffset === 'true'
        ? (parseFloat(head.style.getPropertyValue('--egd-focus-quiet-label-ty')) || 0)
        : (head.dataset.egdLandmarkLabelOffset === 'true'
          ? (parseFloat(head.style.getPropertyValue('--egd-landmark-label-ty')) || 0)
          : 0);
      const eff = curZoom * appliedLabelScale;
      const w = head.offsetWidth * eff;
      const h = head.offsetHeight * eff;
      const left = r.left + tx * curZoom;
      const bottom = r.top + ty * curZoom;
      const top = bottom - h;
      return { left, top, width: w, height: h, right: left + w, bottom };
    };

    const screenLabelsBoardScale = (z) => ({ far: true, scale: 1 / z });
    const w6Api = new Function(
      'state', 'document', 'window', 'el', 'deskIcon', 'SurfaceState', 'ScreenshotMask', 'designVirtualWatch',
      'prefersReducedMotion', 'BROWSER_AGENT_ACTOR_NAME', 'ensureBrowserAgentActor', 'ChromeUtils', 'console', 'TAG', 'screenLabelsBoardScale',
      `${w6Match[0]}\nreturn { bridgeZoomContentLandmarksField, zoomLandmarksResolveOverlaps, zoomLandmarksResetHead };`,
    )(
      state, dom.doc, win, (t) => new MiniNode(t), () => new MiniNode('i'), SurfaceState,
      null, { isOn: () => true }, () => false, '', () => false, { importESModule: () => null }, console, 'test', screenLabelsBoardScale,
    );
    const w14Api = new Function(
      'state', 'document', 'window', 'SurfaceState', 'designVirtualWatch', 'screenLabelsBoardScale', 'zoomLandmarksResetHead',
      `${w14Match[0]}\nreturn { bridgeFocusViewQuietChromeField, focusViewQuietChromeResolveBoardLabels };`,
    )(
      state, dom.doc, win, SurfaceState, { isOn: () => true }, screenLabelsBoardScale, w6Api.zoomLandmarksResetHead,
    );

    if (w6Enabled) w6Api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } });
    if (w14Enabled) w14Api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });

    const stepCamera = (zoom, pan, { level = 'detail', proxyExtraBottom = 0 } = {}) => {
      curZoom = zoom;
      curPan = pan;
      // Notice appliedLabelScale is STILL the OLD scale during renderSemanticProjections (exact apply() order!)
      const memoRect = proj(memoWorld);
      const termMissRect = proj(termMissWorld);
      const termLiveRect = proj(termLiveWorld);
      const m0Rect = proj(member0World);
      const m1Rect = proj(member1World);
      const proxyMemo = new MiniNode('button', { className: 'egd-semantic-proxy' });
      const proxyTM = new MiniNode('button', { className: 'egd-semantic-proxy' });
      const proxyTL = new MiniNode('button', { className: 'egd-semantic-proxy' });
      const proxy0 = new MiniNode('button', { className: 'egd-semantic-proxy' });
      const proxy1 = new MiniNode('button', { className: 'egd-semantic-proxy' });
      for (const p of [proxyMemo, proxyTM, proxyTL, proxy0, proxy1]) p.hidden = level === 'detail';
      if (level === 'outline') {
        proxyMemo._egdSemanticPlacement = `0,0,${memoRect.width.toFixed(2)},${memoRect.height.toFixed(2)},${(1 / zoom).toFixed(4)}`;
        proxyTM._egdSemanticPlacement = `0,0,${termMissRect.width.toFixed(2)},${termMissRect.height.toFixed(2)},${(1 / zoom).toFixed(4)}`;
        proxyTL._egdSemanticPlacement = `0,0,${termLiveRect.width.toFixed(2)},${termLiveRect.height.toFixed(2)},${(1 / zoom).toFixed(4)}`;
        proxy0._egdSemanticPlacement = `0,0,${m0Rect.width.toFixed(2)},${(m0Rect.height + proxyExtraBottom).toFixed(2)},${(1 / zoom).toFixed(4)}`;
        proxy1._egdSemanticPlacement = `0,0,${m1Rect.width.toFixed(2)},${m1Rect.height.toFixed(2)},${(1 / zoom).toFixed(4)}`;
        proxyMemo.setRect({ left: memoRect.x, top: memoRect.y, width: memoRect.width, height: memoRect.height });
        proxyTM.setRect({ left: termMissRect.x, top: termMissRect.y, width: termMissRect.width, height: termMissRect.height });
        proxyTL.setRect({ left: termLiveRect.x, top: termLiveRect.y, width: termLiveRect.width, height: termLiveRect.height });
        proxy0.setRect({ left: m0Rect.x, top: m0Rect.y, width: m0Rect.width, height: m0Rect.height + proxyExtraBottom });
        proxy1.setRect({ left: m1Rect.x, top: m1Rect.y, width: m1Rect.width, height: m1Rect.height });
      }
      const entries = new Map([
        [memoCard, { card: memoCard, proxy: proxyMemo, level, inView: true, rect: memoRect }],
        [termMissCard, { card: termMissCard, proxy: proxyTM, level, inView: true, rect: termMissRect }],
        [termLiveCard, { card: termLiveCard, proxy: proxyTL, level, inView: true, rect: termLiveRect }],
        [member0, { card: member0, proxy: proxy0, level, inView: true, rect: m0Rect }],
        [member1, { card: member1, proxy: proxy1, level, inView: true, rect: m1Rect }],
      ]);

      if (w6Enabled) {
        w6Api.zoomLandmarksResolveOverlaps({ entries, clusterButtons: new Map(), layer: dom.layer, pan, zoom, place: () => {} });
      }
      if (w14Enabled) {
        w14Api.focusViewQuietChromeResolveBoardLabels({ entries, clusterButtons: new Map(), layer: dom.layer, zoom });
      }

      // NOW apply() line 57579 updates --egd-board-label-scale to 1 / zoom!
      appliedLabelScale = 1 / zoom;
      dom.layer.style.setProperty('--egd-board-label-scale', String(appliedLabelScale));

      const hr = head.getBoundingClientRect();
      const headBox = { x: hr.left, y: hr.top, width: hr.width, height: hr.height };
      const bar0 = level === 'detail' ? { x: m0Rect.x, y: m0Rect.y - 32, width: m0Rect.width, height: 32 } : null;
      const bar1 = level === 'detail' ? { x: m1Rect.x, y: m1Rect.y - 32, width: m1Rect.width, height: 32 } : null;
      const proxy0Box = level === 'outline' ? { x: m0Rect.x, y: m0Rect.y, width: m0Rect.width, height: m0Rect.height + proxyExtraBottom } : null;
      return {
        headBox,
        m0Rect,
        m1Rect,
        w14Offset: head.dataset.egdFocusQuietLabelOffset || null,
        w6Offset: head.dataset.egdLandmarkLabelOffset || null,
        cardOverlapPx2: rectOverlapArea(headBox, m0Rect) + rectOverlapArea(headBox, m1Rect),
        proxyOverlapPx2: proxy0Box ? rectOverlapArea(headBox, proxy0Box) : 0,
        barOverlapPx2: (bar0 ? rectOverlapArea(headBox, bar0) : 0) + (bar1 ? rectOverlapArea(headBox, bar1) : 0),
      };
    };

    return { stepCamera };
  }

  // 1. Default W6+W14 sequence: 1.0x -> 0.4x -> 0.25x (with landmark tiles)
  const sim = runGeckoCameraSequence({ w14Enabled: true, w6Enabled: true });

  // 1.0x stays untouched (0 overlap, no offset needed because head sits 28px above 32px chrome bar)
  const r1x = sim.stepCamera(1.0, { x: 0, y: 0 }, { level: 'detail' });
  assert.equal(r1x.cardOverlapPx2, 0);
  assert.equal(r1x.barOverlapPx2, 0);
  assert.equal(r1x.w14Offset, null, '1.0x board head stays completely untouched');

  // 1.0x -> 0.4x jump (exact 02-desk-04x scenario)
  const r04 = sim.stepCamera(0.4, { x: 96, y: 84 }, { level: 'detail' });
  assert.equal(r04.barOverlapPx2, 0, '0.4x V2 preserved: 0 px² overlap with Layer 2 chrome bars');
  assert.equal(r04.cardOverlapPx2, 0, `0.4x P1-3: 0 px² overlap with own member cards (head.y=${r04.headBox.y.toFixed(1)}, m1.b=${(r04.m1Rect.y + r04.m1Rect.height).toFixed(1)})`);
  assert.ok(r04.headBox.y >= r04.m1Rect.y + r04.m1Rect.height + 5, '0.4x bottom head sits cleanly below bottom-most member card');

  // 0.4x -> 0.25x jump with outline landmark tiles (exact 03-desk-025x scenario, plus taller proxy edge case)
  const r025 = sim.stepCamera(0.25, { x: 240, y: 150 }, { level: 'outline', proxyExtraBottom: 14 });
  assert.equal(r025.barOverlapPx2, 0);
  assert.equal(r025.cardOverlapPx2, 0, `0.25x P1-3: 0 px² overlap with own member cards (head.y=${r025.headBox.y.toFixed(1)})`);
  assert.equal(r025.proxyOverlapPx2, 0, `0.25x P1-3: 0 px² overlap with protruding landmark tile proxy (head.y=${r025.headBox.y.toFixed(1)})`);

  // 2. W6 standalone (W14 OFF, W6 ON): 1.0x -> 0.4x also achieves 0 px² overlap!
  const simW6 = runGeckoCameraSequence({ w14Enabled: false, w6Enabled: true });
  simW6.stepCamera(1.0, { x: 0, y: 0 }, { level: 'detail' });
  const rW604 = simW6.stepCamera(0.4, { x: 96, y: 84 }, { level: 'detail' });
  assert.equal(rW604.barOverlapPx2, 0, 'W6 standalone: 0 px² chrome bar overlap');
  assert.equal(rW604.cardOverlapPx2, 0, 'W6 standalone: 0 px² member card overlap');
});

test('Hygiene: zero instanceof, zero bare timers, zero live bridge literal in new connector occlusion code', () => {
  const start = connectorsSrc.indexOf('export const CANVAS_CONNECTOR_OCCLUDED_ATTR');
  assert.ok(start > 0);
  const occBlock = connectorsSrc.slice(start, connectorsSrc.indexOf('export function createCanvasConnectorStore', start));
  assert.doesNotMatch(occBlock, /\binstanceof\b/, 'no cross-realm instanceof');
  assert.doesNotMatch(occBlock, /\b(?:setTimeout|setInterval)\s*\(/, 'no bare timers');
  assert.doesNotMatch(occBlock, /127\.0\.0\.1:39218/, 'no live bridge port literal');
});
