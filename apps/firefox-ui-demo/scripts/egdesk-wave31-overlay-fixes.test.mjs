import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import * as VisualAudit from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const SURFACE_JS_PATH = path.join(APP_ROOT, 'overlay/JS/eg-desk-surface.uc.js');
const SURFACE_CSS_PATH = path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css');

const SURFACE_SRC = fs.readFileSync(SURFACE_JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const SURFACE_CSS = fs.readFileSync(SURFACE_CSS_PATH, 'utf8').replace(/\r\n/g, '\n');

function sliceBetween(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, `start marker not found: ${startMarker}`);
  const e = src.indexOf(endMarker, s + startMarker.length);
  assert.ok(e > s, `end marker not found: ${endMarker}`);
  return src.slice(s, e);
}

function extractBalancedBlock(src, startMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `balanced block start not found: ${startMarker}`);
  let scan = src.indexOf('(', start);
  if (scan >= 0) {
    let pDepth = 0;
    for (; scan < src.length; scan += 1) {
      if (src[scan] === '(') pDepth += 1;
      else if (src[scan] === ')') {
        pDepth -= 1;
        if (pDepth === 0) {
          scan += 1;
          break;
        }
      }
    }
  } else {
    scan = start;
  }
  let idx = src.indexOf('{', scan);
  assert.ok(idx >= 0, `opening brace not found for: ${startMarker}`);
  let depth = 0;
  let inStr = null;
  let inLineComment = false;
  let inBlockComment = false;
  for (; idx < src.length; idx += 1) {
    const ch = src[idx];
    const next = src[idx + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        idx += 1;
      }
      continue;
    }
    if (inStr) {
      if (ch === '\\') {
        idx += 1;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      idx += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      idx += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, idx + 1);
    }
  }
  throw new Error(`unbalanced block for: ${startMarker}`);
}

function createInteractiveMockDom({ viewportWidth = 1440, viewportHeight = 900 } = {}) {
  const byId = new Map();
  const winListeners = new Map();

  function makeNode(tag, ns = null) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const dataset = {};
    const styleMap = new Map();
    const style = new Proxy(
      {
        setProperty(k, v) { styleMap.set(k, String(v)); },
        removeProperty(k) { const prev = styleMap.get(k) || ''; styleMap.delete(k); return prev; },
        getPropertyValue(k) { return styleMap.get(k) || ''; },
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop];
          if (typeof prop === 'string') {
            const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
            return styleMap.get(prop) ?? styleMap.get(kebab) ?? '';
          }
          return undefined;
        },
        set(_target, prop, value) {
          if (typeof prop === 'string') {
            const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
            styleMap.set(prop, String(value));
            styleMap.set(kebab, String(value));
          }
          return true;
        },
      },
    );

    let idVal = '';
    const node = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      localName: String(tag || 'div').toLowerCase(),
      namespaceURI: ns,
      hidden: false,
      disabled: false,
      title: '',
      textContent: '',
      style,
      dataset,
      children: [],
      parentNode: null,
      get parentElement() { return node.parentNode; },
      isConnected: false,
      scrollWidth: 0,
      clientWidth: 0,
      scrollHeight: 0,
      clientHeight: 0,
      _customRect: null,
      get id() { return idVal; },
      set id(next) {
        const clean = String(next || '');
        if (idVal && byId.get(idVal) === node) byId.delete(idVal);
        idVal = clean;
        if (clean && node.isConnected) byId.set(clean, node);
        if (clean) attrs.set('id', clean);
        else attrs.delete('id');
      },
      get className() { return Array.from(classes).join(' '); },
      set className(val) {
        classes.clear();
        for (const cls of String(val || '').split(/\s+/).filter(Boolean)) classes.add(cls);
        attrs.set('class', Array.from(classes).join(' '));
      },
      classList: {
        add(...list) { for (const c of list) if (c) classes.add(c); attrs.set('class', Array.from(classes).join(' ')); },
        remove(...list) { for (const c of list) classes.delete(c); attrs.set('class', Array.from(classes).join(' ')); },
        contains(c) { return classes.has(c); },
        toggle(c, force) {
          const next = force !== undefined ? Boolean(force) : !classes.has(c);
          if (next) classes.add(c);
          else classes.delete(c);
          attrs.set('class', Array.from(classes).join(' '));
          return next;
        },
      },
      setAttribute(k, v) {
        const str = String(v);
        attrs.set(k, str);
        if (k === 'id') node.id = str;
        else if (k === 'class') node.className = str;
        else if (k === 'title') node.title = str;
        else if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          dataset[camel] = str;
        }
      },
      getAttribute(k) {
        if (k === 'id') return idVal || null;
        if (k === 'class') return node.className || null;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) { return attrs.has(k) || (k === 'id' && Boolean(idVal)); },
      removeAttribute(k) {
        attrs.delete(k);
        if (k === 'id') node.id = '';
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        node.children.push(child);
        const setConn = (n, connected) => {
          n.isConnected = connected;
          if (n.id) {
            if (connected) byId.set(n.id, n);
            else if (byId.get(n.id) === n) byId.delete(n.id);
          }
          for (const ch of n.children || []) setConn(ch, connected);
        };
        setConn(child, node.isConnected);
        return child;
      },
      removeChild(child) {
        const idx = node.children.indexOf(child);
        if (idx >= 0) node.children.splice(idx, 1);
        child.parentNode = null;
        const setDisc = (n) => {
          n.isConnected = false;
          if (n.id && byId.get(n.id) === n) byId.delete(n.id);
          for (const ch of n.children || []) setDisc(ch);
        };
        setDisc(child);
        return child;
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
      },
      replaceWith(nextNode) {
        if (!node.parentNode) return;
        const parent = node.parentNode;
        const idx = parent.children.indexOf(node);
        parent.removeChild(node);
        if (nextNode) {
          if (nextNode.parentNode) nextNode.parentNode.removeChild(nextNode);
          nextNode.parentNode = parent;
          parent.children.splice(Math.max(0, idx), 0, nextNode);
          const setConn = (n, connected) => {
            n.isConnected = connected;
            if (n.id) {
              if (connected) byId.set(n.id, n);
              else if (byId.get(n.id) === n) byId.delete(n.id);
            }
            for (const ch of n.children || []) setConn(ch, connected);
          };
          setConn(nextNode, parent.isConnected);
        }
      },
      replaceChildren(...items) {
        for (const ch of [...node.children]) node.removeChild(ch);
        for (const item of items) if (item) node.appendChild(item);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const eventObj = { target: node, currentTarget: node, defaultPrevented: false, ...ev };
        if (typeof eventObj.preventDefault !== 'function') {
          eventObj.preventDefault = () => { eventObj.defaultPrevented = true; };
        }
        if (typeof eventObj.stopPropagation !== 'function') {
          eventObj.stopPropagation = () => {};
        }
        for (const fn of [...(listeners.get(eventObj.type) || [])]) fn(eventObj);
        return eventObj;
      },
      click() {
        return node.dispatchEvent({ type: 'click' });
      },
      getBoundingClientRect() {
        if (typeof node._customRect === 'function') return node._customRect();
        if (node._customRect) return node._customRect;
        const left = Number.parseFloat(style.left) || 0;
        const top = Number.parseFloat(style.top) || 0;
        const width = Number.parseFloat(style.width) || 0;
        const height = Number.parseFloat(style.height) || 0;
        return { left, top, width, height, right: left + width, bottom: top + height };
      },
      matches(selector) {
        const parts = String(selector || '').split(',').map((s) => s.trim()).filter(Boolean);
        return parts.some((sel) => {
          if (sel.includes(' > ')) {
            const [parentSel, childSel] = sel.split(' > ').map((s) => s.trim());
            return Boolean(node.parentNode && node.parentNode.matches(parentSel) && node.matches(childSel));
          }
          let rest = sel;
          const attrChecks = [];
          rest = rest.replace(/\[([^\]]+)\]/g, (_, inner) => {
            attrChecks.push(inner);
            return '';
          });
          const idMatch = rest.match(/#([\w-]+)/);
          if (idMatch && node.id !== idMatch[1]) return false;
          rest = rest.replace(/#[\w-]+/g, '');
          const classMatches = [...rest.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
          for (const cls of classMatches) if (!classes.has(cls)) return false;
          rest = rest.replace(/\.[\w-]+/g, '').trim();
          if (rest && rest !== '*' && node.localName !== rest.toLowerCase()) return false;
          for (const expr of attrChecks) {
            const eq = expr.indexOf('=');
            if (eq < 0) {
              if (!node.hasAttribute(expr.trim())) return false;
            } else {
              const k = expr.slice(0, eq).trim();
              const v = expr.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
              if (node.getAttribute(k) !== v) return false;
            }
          }
          return true;
        });
      },
      querySelectorAll(selector) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (ch.nodeType !== 1) continue;
            if (ch.matches(selector)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(selector) {
        return node.querySelectorAll(selector)[0] || null;
      },
    };
    return node;
  }

  const documentElement = makeNode('html');
  documentElement.isConnected = true;
  documentElement.classList.add('egd-design-virtual');
  const canvasLayer = makeNode('div');
  canvasLayer.id = 'egd-canvas-layer';
  documentElement.appendChild(canvasLayer);

  const doc = {
    documentElement,
    body: documentElement,
    createElement: (tag) => makeNode(tag),
    createElementNS: (ns, tag) => makeNode(tag, ns),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    querySelector: (sel) => documentElement.querySelector(sel),
  };

  const dispatchedEvents = [];
  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    getComputedStyle: (el) => ({
      display: el?.style?.display || 'block',
      visibility: el?.style?.visibility || 'visible',
      opacity: el?.style?.opacity || '1',
      fontSize: el?.style?.fontSize || el?.getAttribute?.('font-size') || '12px',
    }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      dispatchedEvents.push(ev);
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
  };

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail ?? null;
    }
  }

  return { doc, win, documentElement, canvasLayer, dispatchedEvents, CustomEvent: MockCustomEvent };
}

function buildOverlayWave31Runtime({ viewportWidth = 1440, viewportHeight = 900 } = {}) {
  const dom = createInteractiveMockDom({ viewportWidth, viewportHeight });
  const { doc, win, canvasLayer, CustomEvent: MockCustomEvent } = dom;

  const spawnWidgetSrc = extractBalancedBlock(SURFACE_SRC, '  function spawnVisualWidgetCard(');
  const isCardFullscreenSrc = extractBalancedBlock(SURFACE_SRC, '  function isCardFullscreen(');
  const zone2Src = sliceBetween(
    SURFACE_SRC,
    '  function isDeskCanvasCard(',
    '  async function handleDeskCommandBridgeEvent(',
  );
  const vpcSrc = sliceBetween(
    SURFACE_SRC,
    '  state.deskTools = {',
    '  async function syncVisualBriefFromBridge(',
  );
  const applyGeomSrc = extractBalancedBlock(SURFACE_SRC, '  function applyPersistentEntityGeometry(');
  const updateShapeSrc = extractBalancedBlock(SURFACE_SRC, '  function updateCanvasShapeGeometry(');
  const undoRecordSrc = sliceBetween(
    SURFACE_SRC,
    '    const atomicUndoSnapshots = new Map();',
    '    const runHistoryStep = (result, verb) => {',
  );

  const history = CanvasLayout.createLayoutHistory();
  let cardSeq = 1;
  let cardZ = 10;
  let chromeSyncCalls = 0;

  const elHelper = (tag, props = {}, ...children) => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
      } else if (k === 'style' && typeof v === 'object') {
        for (const [sk, sv] of Object.entries(v)) node.style[sk] = String(sv);
      } else {
        node.setAttribute(k, String(v));
      }
    }
    for (const ch of children) {
      if (ch === undefined || ch === null) continue;
      if (typeof ch === 'string' || typeof ch === 'number') node.textContent += String(ch);
      else node.appendChild(ch);
    }
    return node;
  };

  const spawnDeskWindowShell = ({ id, kind, className = '', bodyClassName = '', style = {} }) => {
    const root = doc.createElement('article');
    root.id = id;
    root.className = ['egd-canvas-card', className].filter(Boolean).join(' ');
    root.dataset.cardKind = kind || 'widget';
    for (const [k, v] of Object.entries(style || {})) root.style[k] = String(v);
    const header = doc.createElement('div');
    header.className = 'egd-card-header';
    const identity = doc.createElement('div');
    identity.className = 'egd-desk-window-identity';
    header.appendChild(identity);
    const content = doc.createElement('div');
    content.className = bodyClassName || 'egd-card-body';
    root.appendChild(header);
    root.appendChild(content);
    canvasLayer.appendChild(root);
    return { root, slots: { header, identity, content } };
  };

  const persistentEntityGeometry = (el) => ({
    x: Number.parseFloat(el.style.left) || 0,
    y: Number.parseFloat(el.style.top) || 0,
    width: Number.parseFloat(el.style.width) || 320,
    height: Number.parseFloat(el.style.height) || 240,
  });

  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    activeEntityId: null,
    cardFullscreen: null,
    entityFrames: {
      _frames: [],
      listFrames() { return this._frames; },
      serialize() { return JSON.parse(JSON.stringify(this._frames)); },
      hydrate(next) { this._frames = JSON.parse(JSON.stringify(next || [])); },
    },
    canvasConnectors: {
      _items: [],
      list() { return this._items; },
      serialize() { return JSON.parse(JSON.stringify(this._items)); },
      hydrate(next) { this._items = JSON.parse(JSON.stringify(next || [])); },
      syncAll() {},
    },
    cardChromeLayer: {
      syncNow() { chromeSyncCalls += 1; },
      scheduleSync() {},
    },
    agentCameraFollow: {
      canAgentWriteCard: () => true,
    },
    canvasDesignBar: { scheduleClearance() {} },
  };

  const context = {
    console,
    URL,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    JSON,
    RegExp,
    Error,
    document: doc,
    window: win,
    CustomEvent: MockCustomEvent,
    state,
    CanvasLayout,
    TextSanitizer,
    VisualAudit,
    VisualWidgets,
    el: elHelper,
    spawnDeskWindowShell,
    cardKindForPersistence: (card) => {
      if (card.classList.contains('egd-widget-card')) return 'widget';
      if (card.classList.contains('egd-memo-card')) return 'memo';
      if (card.classList.contains('egd-browser-card')) return 'browser';
      return 'file';
    },
    safeViewportRect: () => ({ left: 0, top: 44, width: viewportWidth, height: viewportHeight - 44 }),
    resolveCanvasCardPlacement: (_kind, size) => ({ x: 180, y: 140, width: size?.width || 460, height: size?.height || 320 }),
    revealPlacedCanvasCard: () => {},
    focusCanvasCard: () => {},
    revealOpenCanvasCard: () => {},
    boardNotice: () => {},
    progressiveDisclosureOnSignal: undefined,
    cloneJson: (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))),
    persistentEntityGeometry,
    history,
    markAgendaDirty: () => {},
    scheduleDeskSessionSave: () => {},
    refreshDeskMinimap: () => {},
    closeCanvasCard: (card) => { card?.remove?.(); },
    spawnMemoCard: () => null,
    spawnBrowserCard: () => null,
    retargetRestoredEntityId: () => {},
    registerSourceRefCard: () => {},
    restoreShapeFromState: () => {},
    getCardSeq: () => ++cardSeq,
    getCardZ: () => ++cardZ,
    setGeometryApplied: () => {},
    clampCanvasRect: (r) => r,
    parseFloat,
    isFinite: Number.isFinite,
    NumberIsFinite: Number.isFinite,
  };

  const scriptBody = `
    let cardSeq = 1;
    let cardZ = 10;
    ${isCardFullscreenSrc}
    ${applyGeomSrc}
    ${updateShapeSrc}
    ${spawnWidgetSrc}
    ${undoRecordSrc}
    ${zone2Src}
    ${vpcSrc}
    return {
      state,
      history,
      spawnVisualWidgetCard,
      executeDeskToolCommand,
      isCardFullscreen,
      applyPersistentEntityGeometry,
      buildLiveDeskInspectSnapshot,
    };
  `;

  const fn = vm.runInNewContext(`(function() {\n${scriptBody}\n})`, context);
  const exportsObj = fn();
  return {
    dom,
    ...exportsObj,
    getChromeSyncCalls: () => chromeSyncCalls,
    resetChromeSyncCalls: () => { chromeSyncCalls = 0; },
  };
}

// ============================================================================
// #W31-4 (P1): World-Px vs Screen-Px Chrome Bar Mismatch at Zoom < 1
// ============================================================================

test('#W31-4: EGDeskCanvasLayout accounts for screen-px Layer-2 chrome bar height at zoom < 1 while preserving zoom >= 1', () => {
  const anchorRect = { x: 200, y: 200, width: 400, height: 220 };
  const artboardRect = { x: 700, y: 200, width: 400, height: 220 };

  // 1) zoom = 0.50 -> 32 screen px = 64 world px
  const topoHalf = CanvasLayout.computeBoardTopography({
    cards: [
      { id: 'c-anchor', kind: 'widget', title: 'Anchor Card', rect: anchorRect },
      { id: 'c-art', kind: 'artboard', title: 'Chromeless Artboard', rect: artboardRect },
    ],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 0.5 },
  });

  const anchorHalf = topoHalf.cards.find((c) => c.id === 'c-anchor');
  const artHalf = topoHalf.cards.find((c) => c.id === 'c-art');
  assert.equal(anchorHalf.chromeTop, 64, 'At zoom=0.5, 32-screen-px chrome bar consumes 64 world px');
  assert.deepEqual(anchorHalf.footprint, { x: 200, y: 136, width: 400, height: 284 });
  assert.equal(artHalf.chromeTop, 0, 'Chromeless artboard stays 0 chromeTop at zoom=0.5');
  assert.deepEqual(artHalf.footprint, artboardRect);

  // Contextual placement below anchor at zoom=0.5 must reserve >= 64 world px for the lower card's chrome bar
  const placedBelow = CanvasLayout.resolveContextualPlacement(topoHalf, {
    anchorIds: ['c-anchor'],
    preferredSide: 'below',
    relation: 'extend-flow',
    size: { width: 400, height: 200 },
    minGap: 48,
  });
  assert.equal(placedBelow.action, 'place');
  assert.equal(placedBelow.strategy, 'below-aligned');
  const anchorBottom = anchorRect.y + anchorRect.height; // 420
  assert.ok(
    placedBelow.geometry.y >= anchorBottom + 48 + 64,
    `At zoom=0.5, below-aligned y (${placedBelow.geometry.y}) must clear anchorBottom(420) + gap(48) + chromeTop(64) = 532`,
  );
  assert.equal(CanvasLayout.validateExplicitGeometry(topoHalf, placedBelow.geometry).ok, true);

  // Explicit geometry validator at zoom=0.5 MUST catch a card whose 64-world-px chrome bar collides with anchor!
  // Placing y = anchorBottom + 40 = 460 leaves only 40 world px; at zoom=0.5 chrome bar reaches y = 396 -> 24px vertical collision!
  const collidingBelow = CanvasLayout.validateExplicitGeometry(topoHalf, {
    x: 200,
    y: anchorBottom + 40,
    width: 400,
    height: 200,
  });
  assert.equal(collidingBelow.ok, false, 'At zoom=0.5, 40 world px gap MUST collide with 64-world-px chrome bar');
  assert.deepEqual(collidingBelow.collisions, [{ cardId: 'c-anchor', overlapPx2: 400 * 24 }]);

  // Explicit geometry validator at zoom=0.5 MUST catch chrome bar intruding into top HUD safe inset (safeRect.y = 64/0.5 = 128)
  const safeTopHalf = topoHalf.viewportWorldSafeRect.y; // 128
  const hudClipHalf = CanvasLayout.validateExplicitGeometry(topoHalf, {
    x: 1300,
    y: safeTopHalf + 40, // footprint top = 168 - 64 = 104 < 128 -> 24px into top HUD!
    width: 300,
    height: 200,
  });
  assert.equal(hudClipHalf.ok, false, 'At zoom=0.5, chrome bar protruding 24 world px into top HUD must fail');
  assert.equal(hudClipHalf.hudOverlapPx2, 300 * 24);

  const hudClearHalf = CanvasLayout.validateExplicitGeometry(topoHalf, {
    x: 1300,
    y: safeTopHalf + 64,
    width: 300,
    height: 200,
  });
  assert.equal(hudClearHalf.ok, true, 'At zoom=0.5, y = safeTop + 64 clears top HUD cleanly');

  // 2) zoom = 0.75 -> ceil(32 / 0.75) = 43 world px
  const topo075 = CanvasLayout.computeBoardTopography({
    cards: [{ id: 'c1', kind: 'widget', rect: anchorRect }],
    camera: { pan: { x: 0, y: 0 }, zoom: 0.75 },
  });
  assert.equal(topo075.cards[0].chromeTop, 43);

  // 3) zoom = 1.0 -> exact 32 world px (100% invariant)
  const topoUnity = CanvasLayout.computeBoardTopography({
    cards: [{ id: 'c1', kind: 'widget', rect: anchorRect }],
    camera: { pan: { x: 0, y: 0 }, zoom: 1.0 },
  });
  assert.equal(topoUnity.cards[0].chromeTop, 32);

  // 4) zoom = 1.5 -> clamped at minimum 32 world px (safe when zooming back to 1.0x)
  const topoZoomIn = CanvasLayout.computeBoardTopography({
    cards: [{ id: 'c1', kind: 'widget', rect: anchorRect }],
    camera: { pan: { x: 0, y: 0 }, zoom: 1.5 },
  });
  assert.equal(topoZoomIn.cards[0].chromeTop, 32);

  // 5) extreme low zoom (0.05) clamped at zoom=0.1 -> 320 world px; invalid zoom falls back to 32
  const topoTiny = CanvasLayout.computeBoardTopography({
    cards: [{ id: 'c1', kind: 'widget', rect: anchorRect }],
    camera: { pan: { x: 0, y: 0 }, zoom: 0.05 },
  });
  assert.equal(topoTiny.cards[0].chromeTop, 320);

  const topoInvalid = CanvasLayout.computeBoardTopography({
    cards: [{ id: 'c1', kind: 'widget', rect: anchorRect }],
    camera: { pan: { x: 0, y: 0 }, zoom: -0.5 },
  });
  assert.equal(topoInvalid.cards[0].chromeTop, 32);
});

// ============================================================================
// #W31-6 (P1): Keyboard-Reachable Interactive SVG Flow Diagram Nodes (WCAG 2.1.1)
// ============================================================================

test('#W31-6: interactive SVG flow diagram nodes expose tabindex/role/aria-label/cursor & clean VISQAFIX focus-visible CSS', () => {
  const dom = createInteractiveMockDom();
  const spotlightCalls = [];
  const spec = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '파이프라인 흐름',
    nodes: [
      { id: 'n1', label: '매출 리포트', cardId: 'card-alpha', tone: 'primary' },
      { id: 'n2', label: '집계 단계', tone: 'neutral' },
    ],
    edges: [{ from: 'n1', to: 'n2', label: '집계' }],
  };

  const rendered = VisualWidgets.renderVisualWidget(dom.doc, spec, {
    onSpotlightCard: (id) => spotlightCalls.push(id),
  });
  assert.equal(rendered.ok, true);

  const nodes = rendered.element.querySelectorAll('.egd-widget-flow-node');
  assert.equal(nodes.length, 2);

  const interactiveNode = nodes.find((n) => n.getAttribute('data-egd-va-id') === 'n1');
  const staticNode = nodes.find((n) => n.getAttribute('data-egd-va-id') === 'n2');
  assert.ok(interactiveNode && staticNode);

  // Interactive node must be keyboard-reachable with accessible button semantics
  assert.equal(interactiveNode.getAttribute('tabindex'), '0');
  assert.equal(interactiveNode.getAttribute('role'), 'button');
  assert.equal(interactiveNode.getAttribute('aria-label'), '매출 리포트 카드로 이동');
  assert.equal(interactiveNode.classList.contains('egd-widget-flow-node-interactive'), true);
  assert.equal(interactiveNode.style.cursor, 'pointer');

  // Keyboard activation via Enter and Space
  const enterEv = interactiveNode.dispatchEvent({ type: 'keydown', key: 'Enter' });
  assert.equal(enterEv.defaultPrevented, true);
  const spaceEv = interactiveNode.dispatchEvent({ type: 'keydown', key: ' ' });
  assert.equal(spaceEv.defaultPrevented, true);
  assert.deepEqual(spotlightCalls, ['card-alpha', 'card-alpha']);

  // Negative IME control: composing Enter must NOT trigger spotlight
  interactiveNode.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: true });
  interactiveNode.dispatchEvent({ type: 'keydown', key: 'Enter', keyCode: 229 });
  assert.equal(spotlightCalls.length, 2);

  // Negative control: non-interactive node MUST NOT become a keyboard tab stop
  assert.equal(staticNode.getAttribute('tabindex'), null);
  assert.equal(staticNode.getAttribute('role'), null);
  assert.equal(staticNode.getAttribute('aria-label'), null);
  assert.equal(staticNode.classList.contains('egd-widget-flow-node-interactive'), false);
  assert.notEqual(staticNode.style.cursor, 'pointer');

  // Negative control: without onSpotlightCard callback, even a node with cardId stays non-interactive
  const renderedNoCb = VisualWidgets.renderVisualWidget(dom.doc, spec, {});
  assert.equal(renderedNoCb.ok, true);
  const n1NoCb = renderedNoCb.element.querySelectorAll('.egd-widget-flow-node')
    .find((n) => n.getAttribute('data-egd-va-id') === 'n1');
  assert.equal(n1NoCb.getAttribute('tabindex'), null);
  assert.equal(n1NoCb.getAttribute('role'), null);
  assert.equal(n1NoCb.classList.contains('egd-widget-flow-node-interactive'), false);

  // CSS contract verification: rule strictly inside EGD-DESIGN-V9-VISQAFIX (> line 17856), token-only
  const visqafixStart = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visqafixEnd = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  assert.ok(visqafixStart > 0 && visqafixEnd > visqafixStart);
  const visqafixStartLine = SURFACE_CSS.slice(0, visqafixStart).split('\n').length;
  assert.ok(visqafixStartLine > 17856, `VISQAFIX must sit strictly > L17856 (got L${visqafixStartLine})`);
  const visqafixBlock = SURFACE_CSS.slice(visqafixStart, visqafixEnd);
  assert.match(
    visqafixBlock,
    /:root\.egd-design-virtual\s+\*\|\*\.egd-widget-flow-node-interactive:focus-visible\s*\{[^}]*outline:\s*var\(--egd-focus-outline\);[^}]*outline-offset:\s*var\(--egd-focus-outline-offset\);[^}]*\}/s,
    'VISQAFIX must style :root.egd-design-virtual *|*.egd-widget-flow-node-interactive:focus-visible with canonical focus tokens',
  );
  // Token-only hygiene check inside the Wave 31 #W31-6 CSS block
  const w31CssIdx = visqafixBlock.indexOf('egd-widget-flow-node-interactive');
  const w31Slice = visqafixBlock.slice(Math.max(0, w31CssIdx - 120));
  assert.doesNotMatch(w31Slice, /#[0-9a-f]{3,8}\b|rgba?\(|!important|outline\s*:\s*none|backdrop-filter|\bfilter\s*:/i);
});

// ============================================================================
// #W31-7 (P2): Revoked/Purged Active VPC Auto-Fallback & setActiveHost Sync
// ============================================================================

test('#W31-7: revoking/purging active VPC falls back to pc:owner and programmatic setActiveHost syncs aria-pressed', () => {
  const rt = buildOverlayWave31Runtime();
  const vpc = rt.state.vpcHost;
  const slot = rt.dom.doc.createElement('div');
  rt.dom.documentElement.appendChild(slot);

  // Render active VPC switcher with worker-1 + worker-2 + archived session
  assert.equal(vpc.setActiveHost('vpc:worker-1').ok, true);
  const pill1 = vpc.renderHostSwitchPill(slot, [
    { vpcId: 'vpc:worker-1', label: '워커 1', status: 'active' },
    { vpcId: 'vpc:worker-2', label: '워커 2', status: 'active' },
    { vpcId: 'vpc:archive-01', label: '보관 세션', status: 'archived' },
  ]);
  assert.ok(pill1);
  const pressedIds = (root) => root
    .querySelectorAll('.egd-vpc-host-pill-btn')
    .filter((b) => b.getAttribute('aria-pressed') === 'true')
    .map((b) => b.getAttribute('data-vpc-host-id'));

  assert.deepEqual(pressedIds(pill1), ['vpc:worker-1']);

  // Programmatic setActiveHost MUST immediately sync aria-pressed on connected pill buttons without re-render!
  assert.equal(vpc.setActiveHost('vpc:worker-2').ok, true);
  assert.deepEqual(
    pressedIds(pill1),
    ['vpc:worker-2'],
    'Programmatic setActiveHost must sync aria-pressed on already-rendered pill buttons',
  );

  // Active archived session stays valid (Wave 23B contract preserved)
  assert.equal(vpc.setActiveHost('vpc:archive-01').ok, true);
  const pillArchived = vpc.renderHostSwitchPill(slot, [
    { vpcId: 'vpc:worker-1', label: '워커 1', status: 'active' },
    { vpcId: 'vpc:archive-01', label: '보관 세션', status: 'archived' },
  ]);
  assert.equal(vpc.getActiveHost(), 'vpc:archive-01');
  assert.deepEqual(pressedIds(pillArchived), ['vpc:archive-01']);

  // Revoking the active host while another session stays alive -> auto-fallback to pc:owner with aria-pressed="true"
  assert.equal(vpc.setActiveHost('vpc:worker-2').ok, true);
  const eventsBeforeFallback = rt.dom.dispatchedEvents.length;
  const pillAfterRevoke = vpc.renderHostSwitchPill(slot, [
    { vpcId: 'vpc:worker-1', label: '워커 1', status: 'active' },
    { vpcId: 'vpc:worker-2', label: '워커 2', status: 'revoked', revokedAt: Date.now() },
  ]);
  assert.ok(pillAfterRevoke, 'Other active session remains, so pill stays rendered');
  assert.equal(vpc.getActiveHost(), 'pc:owner', 'Revoked active host must auto-fallback to pc:owner');
  assert.equal(rt.dom.documentElement.dataset.egdVpcHost, 'pc:owner');
  assert.deepEqual(
    pressedIds(pillAfterRevoke),
    ['pc:owner'],
    'pc:owner button must be aria-pressed="true" after active VPC revoke fallback',
  );
  const fallbackEv = rt.dom.dispatchedEvents.slice(eventsBeforeFallback).find((e) => e.type === 'egd-vpc-host-change');
  assert.ok(fallbackEv && fallbackEv.detail.hostId === 'pc:owner' && fallbackEv.detail.isOwner === true);

  // Purging the last active host -> auto-fallback to pc:owner BEFORE empty-pill check so pill cleanly disappears!
  assert.equal(vpc.setActiveHost('vpc:worker-1').ok, true);
  const pillAfterPurgeAll = vpc.renderHostSwitchPill(slot, [
    { vpcId: 'vpc:worker-1', label: '워커 1', status: 'purged', transcriptsPurgedAt: Date.now() },
  ]);
  assert.equal(vpc.getActiveHost(), 'pc:owner', 'Purged last active host must auto-fallback to pc:owner');
  assert.equal(pillAfterPurgeAll, null, 'With 0 remaining valid sessions, pill must vanish (Calm Owner Default)');
  assert.equal(slot.querySelectorAll('.egd-vpc-host-pill').length, 0);
});

// ============================================================================
// #W31-8 (P2): Widget Update-In-Place Badge, CSS Class, Fullscreen & Chrome Sync
// ============================================================================

test('#W31-8: widget update-in-place updates badge & type class, guards fullscreen geometry, and syncs Layer-2 chrome on update & undo', () => {
  const rt = buildOverlayWave31Runtime();
  const chartSpec = {
    widgetType: 'chart',
    variant: 'bar',
    title: '분기 성과 지표',
    items: [
      { label: 'Q1', value: 40 },
      { label: 'Q2', value: 65 },
    ],
  };
  const diagramSpec = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '분기 성과 지표',
    nodes: [
      { id: 's1', label: '수집 단계', tone: 'primary' },
      { id: 's2', label: '검증 단계', tone: 'good' },
      { id: 's3', label: '보고 단계', tone: 'neutral' },
    ],
    edges: [
      { from: 's1', to: 's2', label: '전달' },
      { from: 's2', to: 's3', label: '승인' },
    ],
  };
  const compareSpec = {
    widgetType: 'compare',
    variant: 'side-by-side',
    title: '분기 성과 지표',
    left: { heading: '현재안', points: ['안정성 우수', '낮은 변경 위험', '기존 파이프라인 호환'] },
    right: { heading: '신규안', points: ['처리 속도 2배', '자동 확장 지원', '실시간 검증 포함'] },
  };

  // Spawn real chart widget card at compact geometry
  const card = rt.spawnVisualWidgetCard({
    id: 'w31-upd-card',
    spec: chartSpec,
    geometry: { x: 180, y: 140, width: 360, height: 200 },
  });
  assert.ok(card);
  const badgeEl = card.querySelector('.egd-widget-card-kind-badge');
  assert.equal(badgeEl.textContent, '차트');
  assert.equal(card.classList.contains('egd-widget-card-chart'), true);
  assert.equal(card.classList.contains('egd-widget-card-diagram'), false);

  // 1) Update-in-place: chart -> diagram (non-fullscreen)
  rt.resetChromeSyncCalls();
  const updRes = rt.executeDeskToolCommand('annotate', {
    kind: 'widget',
    spec: diagramSpec,
    placementIntent: {
      relation: 'update-existing',
      updateExistingCandidate: card.id,
      topic: '분기 성과',
    },
  });
  assert.equal(updRes.ok, true);
  assert.equal(updRes.result.updatedExisting, true);
  assert.equal(updRes.result.createdId, card.id);
  assert.equal(badgeEl.textContent, '도식', 'Badge label must update from 차트 -> 도식');
  assert.equal(card.classList.contains('egd-widget-card-chart'), false, 'Old egd-widget-card-chart class must be removed');
  assert.equal(card.classList.contains('egd-widget-card-diagram'), true, 'New egd-widget-card-diagram class must be added');
  assert.ok(rt.getChromeSyncCalls() >= 1, 'cardChromeLayer.syncNow() must be called after update-in-place');

  // 2) Undo & redo restoration via applyAtomicUndoGroup -> badge, CSS class, and chrome bar must all restore!
  const readLiveRect = (id) => {
    const el = rt.dom.doc.getElementById(id);
    if (!el) return null;
    return {
      x: Number.parseFloat(el.style.left) || 0,
      y: Number.parseFloat(el.style.top) || 0,
      width: Number.parseFloat(el.style.width) || 320,
      height: Number.parseFloat(el.style.height) || 240,
    };
  };
  const undoStep = rt.history.undo(readLiveRect);
  assert.equal(undoStep.status, 'undone');
  for (const r of undoStep.rects || []) {
    const el = rt.dom.doc.getElementById(r.id);
    if (el) rt.applyPersistentEntityGeometry(el, r);
  }
  rt.resetChromeSyncCalls();
  const appliedUndo = rt.state.applyAtomicUndoGroup(undoStep.extra);
  assert.equal(appliedUndo, true);
  assert.equal(badgeEl.textContent, '차트', 'Undo must restore badge label to 차트');
  assert.equal(card.classList.contains('egd-widget-card-diagram'), false, 'Undo must remove egd-widget-card-diagram');
  assert.equal(card.classList.contains('egd-widget-card-chart'), true, 'Undo must restore egd-widget-card-chart');
  assert.ok(rt.getChromeSyncCalls() >= 1, 'cardChromeLayer.syncNow() must be called after undo restoration');

  const redoStep = rt.history.redo(readLiveRect);
  assert.equal(redoStep.status, 'redone');
  for (const r of redoStep.rects || []) {
    const el = rt.dom.doc.getElementById(r.id);
    if (el) rt.applyPersistentEntityGeometry(el, r);
  }
  rt.resetChromeSyncCalls();
  assert.equal(rt.state.applyAtomicUndoGroup(redoStep.extra), true);
  assert.equal(badgeEl.textContent, '도식', 'Redo must restore badge label to 도식');
  assert.equal(card.classList.contains('egd-widget-card-diagram'), true, 'Redo must restore egd-widget-card-diagram');
  assert.equal(card.classList.contains('egd-widget-card-chart'), false, 'Redo must remove egd-widget-card-chart');
  assert.ok(rt.getChromeSyncCalls() >= 1, 'cardChromeLayer.syncNow() must be called after redo restoration');

  // Restore back to chart before testing fullscreen protection
  const undoBack = rt.history.undo(readLiveRect);
  assert.equal(undoBack.status, 'undone');
  assert.equal(rt.state.applyAtomicUndoGroup(undoBack.extra), true);

  // 3) Fullscreen geometry protection: never call applyPersistentEntityGeometry resize while card is fullscreen!
  card.style.left = '180px';
  card.style.top = '140px';
  card.style.width = '340px';
  card.style.height = '180px';
  rt.state.cardFullscreen = { cardId: card.id };
  assert.equal(rt.isCardFullscreen(card), true);

  rt.resetChromeSyncCalls();
  const fsUpdRes = rt.executeDeskToolCommand('annotate', {
    kind: 'widget',
    spec: compareSpec,
    placementIntent: {
      relation: 'update-existing',
      updateExistingCandidate: card.id,
      topic: '분기 성과',
    },
  });
  assert.equal(fsUpdRes.ok, true);
  assert.equal(fsUpdRes.result.updatedExisting, true);
  assert.equal(card.style.width, '340px', 'Fullscreen card width must NOT be overwritten by update-in-place resize');
  assert.equal(card.style.height, '180px', 'Fullscreen card height must NOT be overwritten by update-in-place resize');
  assert.equal(badgeEl.textContent, '비교', 'Widget badge still updates cleanly in fullscreen');
  assert.equal(card.classList.contains('egd-widget-card-compare'), true);
  assert.equal(card.classList.contains('egd-widget-card-chart'), false);
  assert.ok(rt.getChromeSyncCalls() >= 1);

  // 4) Non-fullscreen control: once fullscreen exits, expanding geometry IS allowed
  rt.state.cardFullscreen = null;
  const nonFsUpdRes = rt.executeDeskToolCommand('annotate', {
    kind: 'widget',
    spec: diagramSpec,
    placementIntent: {
      relation: 'update-existing',
      updateExistingCandidate: card.id,
      topic: '분기 성과',
    },
  });
  assert.equal(nonFsUpdRes.ok, true);
  assert.ok(
    Number.parseFloat(card.style.width) > 340 || Number.parseFloat(card.style.height) > 180,
    'Non-fullscreen card should still auto-expand to recommended size when space is available',
  );
});

// ============================================================================
// #W31-9 (P2): Layer A Visual Audit — 24 cardIds Cap, #egd-side-dock, Edge-Label Pill Overflow
// ============================================================================

test('#W31-9a: audit_visual honors up to 24 cardIds (matching HTTP/MCP schema) and caps > 24 at 24', () => {
  const rt = buildOverlayWave31Runtime();
  const ids = [];
  for (let i = 0; i < 28; i += 1) {
    const card = rt.dom.doc.createElement('article');
    card.id = `w31-batch-card-${i + 1}`;
    card.className = 'egd-canvas-card egd-widget-card';
    card.style.left = `${(i % 7) * 200}px`;
    card.style.top = `${Math.floor(i / 7) * 200}px`;
    card.style.width = '160px';
    card.style.height = '140px';
    const heading = rt.dom.doc.createElement('h3');
    heading.textContent = `카드 ${i + 1}`;
    heading.style.fontSize = '14px';
    heading._customRect = {
      left: (i % 7) * 200 + 8,
      top: Math.floor(i / 7) * 200 + 8,
      width: 120,
      height: 20,
      right: (i % 7) * 200 + 128,
      bottom: Math.floor(i / 7) * 200 + 28,
    };
    card.appendChild(heading);
    rt.dom.canvasLayer.appendChild(card);
    ids.push(card.id);
  }

  const res24 = rt.executeDeskToolCommand('audit_visual', { cardIds: ids.slice(0, 24) });
  assert.equal(res24.ok, true);
  assert.equal(
    res24.result.auditedCardIds.length,
    24,
    'audit_visual must audit all 24 requested cardIds instead of truncating at 16',
  );

  const res28 = rt.executeDeskToolCommand('audit_visual', { cardIds: ids });
  assert.equal(res28.ok, true);
  assert.equal(res28.result.auditedCardIds.length, 24, 'audit_visual must cap cardIds cleanly at 24');
});

test('#W31-9b: audit_visual detects hud_occlusion against open #egd-side-dock and ignores hidden/closed #egd-side-dock', () => {
  const rt = buildOverlayWave31Runtime();
  const sideDock = rt.dom.doc.createElement('aside');
  sideDock.id = 'egd-side-dock';
  sideDock.style.left = '1080px';
  sideDock.style.top = '52px';
  sideDock.style.width = '360px';
  sideDock.style.height = '848px';
  rt.dom.documentElement.appendChild(sideDock);

  const card = rt.dom.doc.createElement('article');
  card.id = 'w31-dock-overlap-card';
  card.className = 'egd-canvas-card egd-widget-card';
  card.style.left = '960px';
  card.style.top = '140px';
  card.style.width = '320px';
  card.style.height = '200px';
  const heading = rt.dom.doc.createElement('h3');
  heading.textContent = '사이드 독 겹침 카드';
  heading.style.fontSize = '14px';
  heading._customRect = { left: 972, top: 152, width: 180, height: 20, right: 1152, bottom: 172 };
  card.appendChild(heading);
  rt.dom.canvasLayer.appendChild(card);

  // Open side dock -> MUST flag hud_occlusion against egd-side-dock
  const openRes = rt.executeDeskToolCommand('audit_visual', { cardId: card.id });
  assert.equal(openRes.ok, true);
  const sideDockDefect = openRes.result.geometryAudit.defects.find(
    (d) => d.code === 'hud_occlusion' && d.otherElementId === 'egd-side-dock',
  );
  assert.ok(
    sideDockDefect,
    `Open #egd-side-dock overlapping card must be caught as hud_occlusion; got: ${JSON.stringify(openRes.result.geometryAudit.defects)}`,
  );

  // Negative control: hidden / collapsed side dock -> ZERO hud_occlusion
  sideDock.hidden = true;
  const hiddenRes = rt.executeDeskToolCommand('audit_visual', { cardId: card.id });
  assert.equal(hiddenRes.ok, true);
  assert.equal(
    hiddenRes.result.geometryAudit.defects.filter((d) => d.code === 'hud_occlusion').length,
    0,
    'Hidden #egd-side-dock must produce 0 hud_occlusion defects',
  );

  sideDock.hidden = false;
  sideDock.style.display = 'none';
  const displayNoneRes = rt.executeDeskToolCommand('audit_visual', { cardId: card.id });
  assert.equal(displayNoneRes.ok, true);
  assert.equal(
    displayNoneRes.result.geometryAudit.defects.filter((d) => d.code === 'hud_occlusion').length,
    0,
    'display:none #egd-side-dock must produce 0 hud_occlusion defects',
  );
});

test('#W31-9c: EGDeskVisualAudit resolves .egd-widget-flow-edge-pill box rect to catch overflowing edge-label text', () => {
  const dom = createInteractiveMockDom();
  const root = dom.doc.createElement('div');
  root.id = 'w31-flow-card';
  root._customRect = { left: 0, top: 0, width: 460, height: 240, right: 460, bottom: 240 };

  const svg = dom.doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const lblG = dom.doc.createElementNS('http://www.w3.org/2000/svg', 'g');
  lblG.setAttribute('class', 'egd-widget-flow-edge-label-group');
  lblG.setAttribute('data-egd-va-role', 'diagram-edge-label');
  lblG.setAttribute('data-egd-va-id', 'edge-0');
  // Mimic real browser SVG <g>.getBoundingClientRect(): expands to union of pill + overflowing text!
  lblG._customRect = { left: 80, top: 100, width: 120, height: 24, right: 200, bottom: 124 };

  const pillRect = dom.doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
  pillRect.setAttribute('class', 'egd-widget-flow-edge-pill');
  pillRect._customRect = { left: 100, top: 100, width: 60, height: 24, right: 160, bottom: 124 };

  const textEl = dom.doc.createElementNS('http://www.w3.org/2000/svg', 'text');
  textEl.setAttribute('class', 'egd-widget-flow-edge-label');
  textEl.textContent = '매우 긴 엣지 라벨 텍스트';
  textEl.style.fontSize = '11px';
  textEl._customRect = { left: 80, top: 104, width: 120, height: 16, right: 200, bottom: 120 };

  lblG.appendChild(pillRect);
  lblG.appendChild(textEl);
  svg.appendChild(lblG);
  root.appendChild(svg);

  const invOverflow = VisualAudit.extractVisualElementInventory(root, { cardId: root.id });
  const auditOverflow = VisualAudit.auditVisualRegionGeometry(invOverflow);
  const overflowDefect = auditOverflow.defects.find((d) => d.code === 'text_overflow_parent');
  assert.ok(
    overflowDefect,
    `Overflowing edge-label <text> inside .egd-widget-flow-edge-pill MUST be caught as text_overflow_parent; got: ${JSON.stringify(auditOverflow.defects)}`,
  );

  // Negative control: text fitting cleanly inside pill -> 0 defects
  textEl.textContent = '승인';
  textEl._customRect = { left: 112, top: 104, width: 36, height: 16, right: 148, bottom: 120 };
  lblG._customRect = { left: 100, top: 100, width: 60, height: 24, right: 160, bottom: 124 };

  const invClean = VisualAudit.extractVisualElementInventory(root, { cardId: root.id });
  const auditClean = VisualAudit.auditVisualRegionGeometry(invClean);
  assert.equal(auditClean.ok, true, `Clean edge label inside pill must have 0 defects; got: ${JSON.stringify(auditClean.defects)}`);
});

// ============================================================================
// Live Headless Gecko Verification (#W31-6 SVG :focus-visible + #W31-9c Edge-Pill Overflow)
// ============================================================================

test('Live Headless Gecko: #W31-6 SVG flow node keyboard focus-visible outline & #W31-9c real edge-label pill overflow', async (t) => {
  const skip = geckoSkipReason();
  if (skip) {
    t.skip(skip);
    return;
  }

  const widgetsSrc = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/EGDeskVisualWidgets.sys.mjs'), 'utf8');
  const auditSrc = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/EGDeskVisualAudit.sys.mjs'), 'utf8');

  const gecko = await launchHeadlessGecko();
  t.after(async () => { await gecko.close(); });
  await gecko.setViewport(1280, 760);

  const res = await gecko.call(async (cssText, widgetsText, auditText) => {
    const style = document.createElement('style');
    style.textContent = cssText;
    document.head.append(style);
    document.documentElement.classList.add('egd-design-virtual');
    document.body.style.margin = '0';

    const importMod = async (src) => {
      const blob = new Blob([src], { type: 'text/javascript' });
      const url = URL.createObjectURL(blob);
      try {
        return await import(url);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    const [Widgets, Audit] = await Promise.all([importMod(widgetsText), importMod(auditText)]);

    const spotlightCalls = [];
    const flowSpec = {
      widgetType: 'diagram',
      variant: 'flow',
      title: '실제 Gecko 포커스 및 엣지 필 감사',
      nodes: [
        { id: 'n-link', label: '결산 원장', cardId: 'card-ledger', tone: 'primary' },
        { id: 'n-static', label: '검증 단계', tone: 'good' },
      ],
      edges: [{ from: 'n-link', to: 'n-static', label: '정상 전달' }],
    };

    const rec = Widgets.computeWidgetRecommendedSize(flowSpec);
    const card = document.createElement('section');
    card.id = 'gecko-w31-flow';
    card.className = 'egd-canvas-card egd-widget-card egd-widget-card-diagram';
    card.style.cssText = `position:fixed; left:40px; top:80px; width:${rec.width}px; height:${rec.height}px;`;
    card.append(Widgets.renderVisualWidget(document, flowSpec, {
      onSpotlightCard: (cid) => spotlightCalls.push(cid),
    }).element);
    document.body.append(card);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    // 1) Verify #W31-6 real Gecko keyboard focus + :focus-visible outline under @namespace xhtml
    const linkNode = card.querySelector('.egd-widget-flow-node[data-egd-va-id="n-link"]');
    const staticNode = card.querySelector('.egd-widget-flow-node[data-egd-va-id="n-static"]');
    linkNode.focus();
    const focusedActive = document.activeElement === linkNode;
    const cs = getComputedStyle(linkNode);
    linkNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    // 2) Verify #W31-9c clean edge label passes, then sabotage pill width -> real Gecko <g> expands, VisualAudit catches overflow!
    const cleanAudit = Audit.auditVisualRegionGeometry(
      Audit.extractVisualElementInventory(card, { cardId: card.id, zoom: 1 }),
    );
    const edgeGroup = card.querySelector('.egd-widget-flow-edge-label-group');
    const pillRectEl = edgeGroup.querySelector('.egd-widget-flow-edge-pill');
    const edgeTextEl = edgeGroup.querySelector('.egd-widget-flow-edge-label');
    pillRectEl.setAttribute('width', '20');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const groupBboxW = Math.round(edgeGroup.getBoundingClientRect().width);
    const pillBboxW = Math.round(pillRectEl.getBoundingClientRect().width);
    const textBboxW = Math.round(edgeTextEl.getBoundingClientRect().width);
    const sabotagedAudit = Audit.auditVisualRegionGeometry(
      Audit.extractVisualElementInventory(card, { cardId: card.id, zoom: 1 }),
    );

    return {
      focusedActive,
      tabindex: linkNode.getAttribute('tabindex'),
      role: linkNode.getAttribute('role'),
      ariaLabel: linkNode.getAttribute('aria-label'),
      staticTabindex: staticNode.getAttribute('tabindex'),
      cursor: cs.cursor,
      matchesFocusVisible: linkNode.matches(':focus-visible'),
      outlineStyle: cs.outlineStyle,
      outlineWidth: cs.outlineWidth,
      outlineOffset: cs.outlineOffset,
      spotlightCalls,
      cleanOk: cleanAudit.ok,
      cleanDefects: cleanAudit.defects,
      groupBboxW,
      pillBboxW,
      textBboxW,
      sabotagedOk: sabotagedAudit.ok,
      sabotagedOverflowDefects: sabotagedAudit.defects.filter((d) => d.code === 'text_overflow_parent'),
    };
  }, SURFACE_CSS, widgetsSrc, auditSrc);

  assert.equal(res.focusedActive, true, 'Interactive SVG flow node <g> must accept real Gecko focus()');
  assert.equal(res.tabindex, '0');
  assert.equal(res.role, 'button');
  assert.equal(res.ariaLabel, '결산 원장 카드로 이동');
  assert.equal(res.staticTabindex, null, 'Non-interactive SVG flow node must not have tabindex');
  assert.equal(res.cursor, 'pointer');
  assert.equal(res.matchesFocusVisible, true, 'Focused SVG node must match :focus-visible in real Gecko');
  assert.equal(res.outlineStyle, 'solid', 'VISQAFIX *|*.egd-widget-flow-node-interactive:focus-visible must apply under @namespace xhtml');
  assert.equal(res.outlineWidth, '2px');
  assert.equal(res.outlineOffset, '2px');
  assert.deepEqual(res.spotlightCalls, ['card-ledger']);

  assert.equal(res.cleanOk, true, `Clean flow diagram must pass VisualAudit in real Gecko: ${JSON.stringify(res.cleanDefects)}`);
  assert.ok(res.textBboxW > res.pillBboxW + 4, `Sabotaged text (${res.textBboxW}px) must overflow shrunk pill (${res.pillBboxW}px)`);
  assert.ok(res.groupBboxW >= res.textBboxW - 1, `Real Gecko <g> bbox (${res.groupBboxW}px) expands to match text (${res.textBboxW}px)`);
  assert.equal(res.sabotagedOk, false, 'Sabotaged edge-label pill overflow must fail VisualAudit in real Gecko');
  assert.ok(
    res.sabotagedOverflowDefects.length >= 1,
    `Real Gecko must report text_overflow_parent on sabotaged edge-label pill`,
  );
});
