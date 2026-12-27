/**
 * egdesk-wave23-chaotic-journeys-e2e.test.mjs
 *
 * Wave 23B — Chaotic Real-World User-Journey & Cold-Restart Persistence E2E Suite (Lane D2-B):
 *
 *   Journey 1 — Korean IME Inline Widget Title Edit + Human Drag Mutex + Update-in-Place
 *               + 1-Step Atomic Undo/Redo (real `spawnVisualWidgetCard`, real IME handler,
 *               real `executeDeskToolCommand`, real `state.undoCanvasLayout`/`redoCanvasLayout`).
 *   Journey 2 — Multi-Board Isolation + Hidden/Collapsed/Side-Dock Card Filtering +
 *               30-Round Rapid VPC Host Switch Churn (zero phantom collisions, zero duplicate
 *               DOM pills, zero leaked listeners, XSS textContent escaping, calm hidden pill).
 *   Journey 3 — Live Isolated Bridge Cold-Restart Persistence (`SIGTERM` -> Fresh Bridge Boot
 *               on Same `dataDir`, different dynamic port; verifies sessions, leaseRevision=3,
 *               live broker feed, permanent revoke/purge P15 honesty, and ontology.sqlite survival).
 *   Journey 4 — Multi-Card Heterogeneous `audit_visual` Batch Merging + `<= 120` Element Cap
 *               + `<= 400` Decision Batch Compliance (6 diverse widgets across all 4 families
 *               totaling > 130 candidate visual elements).
 *   Journey 5 — Bounded `gemini-decision-2` Key Posture Audit (deterministic read-only check:
 *               default model/endpoint, `429` rate_limited retryable=true, `spend_limit_reached`
 *               retryable=false, honest P7 `decision_unavailable` / `pass: false`, zero key leak,
 *               zero external network calls).
 *
 * Guardrails:
 *   - NEVER touches port :39218 or `~/Library/Application Support/eg-desk/`.
 *   - All temp dirs strictly under TMPDIR (`$TMPDIR`), cleaned up in `finally`.
 *   - Zero synthetic secret literals (all test keys/tokens constructed dynamically via `.join('')`).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import * as VisualAudit from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';

import {
  DECISION_LIMITS,
  createDecisionClient,
  validateDecisionRequest,
} from '../helper/egdesk-decision-client.mjs';
import {
  GEMINI_DECISIONS_ENDPOINT,
  GEMINI_DECISION_MODEL,
} from '../helper/egdesk-decision-gemini.mjs';
import {
  VISUAL_AUDIT_DECISION_LIMIT,
  VISUAL_AUDIT_MAX_JUDGED_ELEMENTS,
  buildVisualAuditDecisionRequest,
  runTwoLayerVisualAudit,
} from '../helper/egdesk-visual-decision-audit.mjs';
import {
  OWNER_HOST_ID,
  VPC_ISOLATION_NOTICE,
  VPC_PURGED_SOURCE_NOTICE,
  openVpcSessionRegistry,
} from '../helper/egdesk-vpc-session.mjs';
import { createVpcHttpHandler } from '../helper/egdesk-vpc-http.mjs';
import {
  ontologyStoragePaths,
  prepareOntologyProfileBinding,
} from '../helper/egdesk-ontology-http.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');
const BRIDGE_SCRIPT = path.join(APP_ROOT, 'helper', 'codex-bridge-server.mjs');
const SURFACE_JS_PATH = path.join(APP_ROOT, 'overlay', 'JS', 'eg-desk-surface.uc.js');
const SURFACE_SRC = fs.readFileSync(SURFACE_JS_PATH, 'utf8');
const DEFAULT_ROUND_TMP = os.tmpdir();

// ============================================================================
// Shared Source Slicing, Interactive Mock DOM, Overlay VM, and Bridge Helpers
// ============================================================================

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

function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

function overlapAreaPx2(a, b) {
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function makeRect(left, top, width, height) {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  };
}

function createInteractiveMockDom({ viewportWidth = 1440, viewportHeight = 900 } = {}) {
  const byId = new Map();
  const winListeners = new Map();
  let activeElement = null;

  class MockElement {}

  function matchesSimpleSelector(node, sel) {
    const raw = String(sel || '').trim();
    if (!raw) return false;
    if (raw === '*') return true;
    // Attribute presence selector e.g. [hidden], [inert], [data-foo="bar"]
    const tokens = raw.match(/(?:#[^\s.#[\]]+|\.[^\s.#[\]]+|\[[^\]]+\]|[a-zA-Z][a-zA-Z0-9_-]*)/g);
    if (!tokens || tokens.join('') !== raw) return false;
    for (const tok of tokens) {
      if (tok.startsWith('#')) {
        if (node.id !== tok.slice(1)) return false;
      } else if (tok.startsWith('.')) {
        if (!node.classList.contains(tok.slice(1))) return false;
      } else if (tok.startsWith('[') && tok.endsWith(']')) {
        const inner = tok.slice(1, -1).trim();
        const eqIdx = inner.indexOf('=');
        if (eqIdx === -1) {
          if (inner === 'hidden') {
            if (!node.hidden && !node.hasAttribute('hidden')) return false;
          } else if (!node.hasAttribute(inner)) {
            return false;
          }
        } else {
          const attrName = inner.slice(0, eqIdx).trim();
          const expected = inner.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
          if (node.getAttribute(attrName) !== expected) return false;
        }
      } else if (node.localName !== tok.toLowerCase()) {
        return false;
      }
    }
    return true;
  }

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
            const kebab = prop.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
            return styleMap.get(prop) ?? styleMap.get(kebab) ?? '';
          }
          return undefined;
        },
        set(_target, prop, value) {
          if (typeof prop === 'string') {
            const kebab = prop.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
            styleMap.set(prop, String(value));
            styleMap.set(kebab, String(value));
          }
          return true;
        },
      },
    );

    let idVal = '';
    let ownText = '';
    let valueStr = '';
    const node = Object.create(MockElement.prototype);
    Object.assign(node, {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      localName: String(tag || 'div').toLowerCase(),
      namespaceURI: ns,
      hidden: false,
      disabled: false,
      title: '',
      style,
      dataset,
      children: [],
      childNodes: [],
      parentNode: null,
      isConnected: false,
      scrollWidth: 0,
      clientWidth: 0,
      scrollHeight: 0,
      clientHeight: 0,
      _customRect: null,
      _listeners: listeners,
      _focusCount: 0,
      _selectCount: 0,
    });

    Object.defineProperties(node, {
      parentElement: { get: () => node.parentNode },
      id: {
        get: () => idVal,
        set: (next) => {
          const clean = String(next || '');
          if (idVal && byId.get(idVal) === node) byId.delete(idVal);
          idVal = clean;
          if (clean && node.isConnected) byId.set(clean, node);
          if (clean) attrs.set('id', clean);
          else attrs.delete('id');
        },
      },
      value: {
        get: () => valueStr,
        set: (v) => { valueStr = String(v ?? ''); },
      },
      textContent: {
        get: () => {
          if (node.childNodes.length === 0) return ownText;
          return node.childNodes.map(ch => ch.textContent || '').join('');
        },
        set: (v) => {
          ownText = String(v ?? '');
          for (const ch of [...node.children]) node.removeChild(ch);
          node.childNodes = [];
        },
      },
      className: {
        get: () => Array.from(classes).join(' '),
        set: (val) => {
          classes.clear();
          for (const cls of String(val || '').split(/\s+/).filter(Boolean)) classes.add(cls);
          attrs.set('class', Array.from(classes).join(' '));
        },
      },
    });

    node.classList = {
      add(...list) { for (const c of list) if (c) classes.add(c); },
      remove(...list) { for (const c of list) classes.delete(c); },
      contains(c) { return classes.has(c); },
      toggle(c, force) {
        const next = force !== undefined ? Boolean(force) : !classes.has(c);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
      [Symbol.iterator]() { return classes.values(); },
    };

    node.setAttribute = (k, v) => {
      const str = String(v);
      attrs.set(k, str);
      if (k === 'id') node.id = str;
      else if (k === 'class') node.className = str;
      else if (k === 'value') valueStr = str;
      else if (k === 'title') node.title = str;
      else if (k === 'hidden') node.hidden = str !== 'false';
      else if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = str;
      }
    };
    node.getAttribute = (k) => {
      if (k === 'id') return idVal || null;
      if (k === 'class') return node.className || null;
      return attrs.has(k) ? attrs.get(k) : null;
    };
    node.hasAttribute = (k) => attrs.has(k) || (k === 'id' && Boolean(idVal));
    node.removeAttribute = (k) => {
      attrs.delete(k);
      if (k === 'id') node.id = '';
      if (k === 'hidden') node.hidden = false;
    };

    const setConn = (n, connected) => {
      if (!n || n.nodeType !== 1) return;
      n.isConnected = connected;
      if (n.id) {
        if (connected) byId.set(n.id, n);
        else if (byId.get(n.id) === n) byId.delete(n.id);
      }
      if (!connected && activeElement === n) activeElement = documentElement;
      for (const ch of n.children) setConn(ch, connected);
    };

    node.appendChild = (child) => {
      if (!child || typeof child !== 'object') return child;
      if (child.nodeType === 3) {
        child.parentNode = node;
        node.childNodes.push(child);
        return child;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = node;
      node.children.push(child);
      node.childNodes.push(child);
      setConn(child, node.isConnected);
      return child;
    };

    node.removeChild = (child) => {
      const idx = node.children.indexOf(child);
      if (idx >= 0) node.children.splice(idx, 1);
      const cnIdx = node.childNodes.indexOf(child);
      if (cnIdx >= 0) node.childNodes.splice(cnIdx, 1);
      child.parentNode = null;
      setConn(child, false);
      return child;
    };

    node.replaceChildren = (...items) => {
      for (const ch of [...node.children]) node.removeChild(ch);
      node.childNodes = [];
      ownText = '';
      for (const item of items) if (item) node.appendChild(item);
    };

    node.remove = () => {
      if (node.parentNode) node.parentNode.removeChild(node);
    };

    node.replaceWith = (replacement) => {
      if (!node.parentNode) return;
      const p = node.parentNode;
      const idx = p.children.indexOf(node);
      const cnIdx = p.childNodes.indexOf(node);
      p.removeChild(node);
      p.appendChild(replacement);
      if (idx >= 0 && idx < p.children.length - 1) {
        p.children.pop();
        p.children.splice(idx, 0, replacement);
      }
      if (cnIdx >= 0 && cnIdx < p.childNodes.length - 1) {
        p.childNodes.pop();
        p.childNodes.splice(cnIdx, 0, replacement);
      }
    };

    node.addEventListener = (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    };
    node.removeEventListener = (type, fn) => {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    };

    node.dispatchEvent = (rawEv) => {
      const ev = {
        bubbles: false,
        defaultPrevented: false,
        _stopped: false,
        target: node,
        currentTarget: node,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this._stopped = true; },
        stopImmediatePropagation() { this._stopped = true; },
        ...rawEv,
      };
      let cur = node;
      while (cur) {
        ev.currentTarget = cur;
        const list = [...(cur._listeners?.get(ev.type) || [])];
        for (const fn of list) fn(ev);
        if (ev._stopped || !ev.bubbles) break;
        cur = cur.parentNode;
      }
      return !ev.defaultPrevented;
    };

    node.click = () => node.dispatchEvent({ type: 'click', bubbles: true });
    node.focus = () => {
      node._focusCount += 1;
      activeElement = node;
    };
    node.blur = () => {
      if (activeElement === node) activeElement = documentElement;
      node.dispatchEvent({ type: 'blur' });
    };
    node.select = () => { node._selectCount += 1; };

    node.getBoundingClientRect = () => {
      if (typeof node._customRect === 'function') return node._customRect();
      if (node._customRect) return node._customRect;
      const left = Number.parseFloat(style.left) || 0;
      const top = Number.parseFloat(style.top) || 0;
      const width = Number.parseFloat(style.width) || 0;
      const height = Number.parseFloat(style.height) || 0;
      return { left, top, width, height, right: left + width, bottom: top + height };
    };

    node.matches = (selector) => {
      const parts = String(selector || '').split(',').map(s => s.trim()).filter(Boolean);
      return parts.some((sel) => {
        if (sel.includes(' > ')) {
          const [parentSel, childSel] = sel.split(' > ').map(s => s.trim());
          return Boolean(node.parentNode && node.parentNode.matches(parentSel) && node.matches(childSel));
        }
        return matchesSimpleSelector(node, sel);
      });
    };

    node.closest = (selector) => {
      let cur = node;
      let hops = 0;
      while (cur && hops < 128) {
        if (cur.matches?.(selector)) return cur;
        cur = cur.parentNode;
        hops += 1;
      }
      return null;
    };

    node.contains = (target) => {
      let cur = target;
      let hops = 0;
      while (cur && hops < 128) {
        if (cur === node) return true;
        cur = cur.parentNode;
        hops += 1;
      }
      return false;
    };

    node.querySelectorAll = (selector) => {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children) {
          if (ch.matches(selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    };
    node.querySelector = (selector) => node.querySelectorAll(selector)[0] || null;

    return node;
  }

  const documentElement = makeNode('html');
  documentElement.isConnected = true;
  documentElement.classList.add('egd-design-virtual');
  const canvasLayer = makeNode('div');
  canvasLayer.id = 'egd-canvas-layer';
  documentElement.appendChild(canvasLayer);
  activeElement = documentElement;

  const doc = {
    documentElement,
    body: documentElement,
    get activeElement() { return activeElement; },
    set activeElement(el) { activeElement = el || documentElement; },
    createElement: (tag) => makeNode(tag),
    createElementNS: (ns, tag) => makeNode(tag, ns),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text ?? ''), parentNode: null }),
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

  function countWindowListeners() {
    let total = 0;
    for (const list of winListeners.values()) total += list.length;
    return total;
  }

  function countSubtreeListeners(root) {
    let total = 0;
    const walk = (n) => {
      if (n._listeners) {
        for (const list of n._listeners.values()) total += list.length;
      }
      for (const ch of n.children || []) walk(ch);
    };
    walk(root);
    return total;
  }

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail ?? null;
    }
  }

  return {
    doc,
    win,
    Element: MockElement,
    documentElement,
    canvasLayer,
    dispatchedEvents,
    CustomEvent: MockCustomEvent,
    countWindowListeners,
    countSubtreeListeners,
  };
}

/**
 * Builds an overlay VM running the REAL production implementations of:
 *   - `el()`
 *   - `spawnVisualWidgetCard()` (including real Korean IME inline title editor)
 *   - `applyPersistentEntityGeometry()` / `updateCanvasShapeGeometry()`
 *   - `isDeskCanvasCard()` / `buildLiveDeskInspectSnapshot()` / `executeDeskToolCommand()`
 *   - `state.vpcHost`
 *   - `state.recordAtomicUndoGroup()` / `state.applyAtomicUndoGroup()` /
 *     `state.undoCanvasLayout()` / `state.redoCanvasLayout()`
 */
function buildFullOverlayRuntime({
  canvasLayout = CanvasLayout,
  visualAudit = VisualAudit,
  visualWidgets = VisualWidgets,
  viewportWidth = 1440,
  viewportHeight = 900,
} = {}) {
  const dom = createInteractiveMockDom({ viewportWidth, viewportHeight });
  const { doc, win, canvasLayer, CustomEvent: MockCustomEvent, Element: MockElement } = dom;

  const elSrc = extractBalancedBlock(SURFACE_SRC, '  function el(');
  const spawnWidgetSrc = extractBalancedBlock(SURFACE_SRC, '  function spawnVisualWidgetCard(');
  const applyGeomSrc = extractBalancedBlock(SURFACE_SRC, '  function applyPersistentEntityGeometry(');
  const updateShapeSrc = extractBalancedBlock(SURFACE_SRC, '  function updateCanvasShapeGeometry(');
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
  const undoBlockSrc = sliceBetween(
    SURFACE_SRC,
    '    const applyHistoryStep = (result, verb) => {',
    '    window.addEventListener(\'keydown\', ev => {',
  );

  const history = CanvasLayout.createLayoutHistory();
  let seq = 1;
  const dirtyLog = [];
  const notices = [];
  let sessionSaveCalls = 0;

  const persistentEntityGeometry = (el) => ({
    x: Number.parseFloat(el.style.left) || 0,
    y: Number.parseFloat(el.style.top) || 0,
    width: Number.parseFloat(el.style.width) || 320,
    height: Number.parseFloat(el.style.height) || 240,
  });

  const rectOf = (el) => (el && el.isConnected ? persistentEntityGeometry(el) : null);

  const makeCard = ({
    id,
    kind = 'file',
    title = 'Card',
    x = 100,
    y = 120,
    width = 380,
    height = 240,
    hidden = false,
    extraClasses = [],
  }) => {
    const card = doc.createElement('article');
    card.id = id || `card-${seq++}`;
    card.className = ['egd-canvas-card', `egd-${kind}-card`, ...extraClasses].join(' ');
    card.hidden = Boolean(hidden);
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;
    const titleEl = doc.createElement('strong');
    titleEl.className = kind === 'widget' ? 'egd-widget-card-title' : 'egd-card-title';
    titleEl.textContent = title;
    const contentEl = doc.createElement('div');
    contentEl.className = 'egd-card-body';
    card.appendChild(titleEl);
    card.appendChild(contentEl);
    card._titleEl = titleEl;
    card._contentEl = contentEl;
    canvasLayer.appendChild(card);
    return card;
  };

  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    activeEntityId: null,
    canvasGroups: [],
    canvasLayoutHistory: history,
    entityFrames: {
      _frames: [],
      listFrames() { return this._frames; },
      serialize() { return JSON.parse(JSON.stringify(this._frames)); },
      hydrate(next) { this._frames = JSON.parse(JSON.stringify(next || [])); },
      syncAll() {},
    },
    canvasConnectors: {
      _items: [],
      list() { return this._items; },
      serialize() { return JSON.parse(JSON.stringify(this._items)); },
      hydrate(next) { this._items = JSON.parse(JSON.stringify(next || [])); },
      syncAll() {},
      update() {},
    },
    agentCameraFollow: {
      canAgentWriteCard: () => true,
    },
    canvasDesignBar: { scheduleClearance() {} },
    cardChromeLayer: { syncNow() {} },
    cardChromeOverlays: { scheduleSync() {} },
  };

  const spawnDeskWindowShell = (options = {}) => {
    const root = doc.createElement('div');
    root.id = options.id || `egd-window-${seq++}`;
    root.className = ['egd-canvas-card', 'egd-desk-window', options.className].filter(Boolean).join(' ');
    for (const [k, v] of Object.entries(options.style || {})) {
      root.style[k] = v;
    }
    const header = doc.createElement('div');
    header.className = 'egd-card-header';
    const identity = doc.createElement('div');
    identity.className = 'egd-card-identity';
    header.appendChild(identity);
    const content = doc.createElement('div');
    content.className = options.bodyClassName || 'egd-card-body';
    root.appendChild(header);
    root.appendChild(content);
    canvasLayer.appendChild(root);
    return { root, slots: { header, identity, content } };
  };

  const spawnMemoCard = ({ text = '', point }) => {
    const card = makeCard({
      id: `egd-memo-${seq++}`,
      kind: 'memo',
      title: text.slice(0, 32) || '메모',
      x: Number.isFinite(point?.x) ? point.x : 180,
      y: Number.isFinite(point?.y) ? point.y : 140,
      width: 280,
      height: 180,
    });
    card._memoRecord = { text };
    return card;
  };

  const closeCanvasCard = (card) => {
    card.remove();
  };

  const ctx = {
    URL,
    Date,
    Element: MockElement,
    CustomEvent: MockCustomEvent,
    document: doc,
    window: win,
    TextSanitizer,
    CanvasLayout: canvasLayout,
    VisualAudit: visualAudit,
    VisualWidgets: visualWidgets,
    history,
    cardSeq: 0,
    cardZ: 10,
    state,
    arrangeUI: null,
    groupableCards: () => [],
    boardNotice: (msg) => notices.push(msg),
    scheduleGroupFrames() {},
    resolveCanvasCardPlacement: (_kind, size) => ({ x: 180, y: 140, width: size?.width || 460, height: size?.height || 320 }),
    revealPlacedCanvasCard() {},
    focusCanvasCard() {},
    revealOpenCanvasCard() {},
    spawnDeskWindowShell,
    persistentEntityGeometry,
    rectOf,
    cardKindForPersistence: (card) => {
      if (card.classList.contains('egd-widget-card')) return 'widget';
      if (card.classList.contains('egd-memo-card')) return 'memo';
      if (card.classList.contains('egd-browser-card')) return 'browser';
      return 'file';
    },
    safeViewportRect: () => ({ left: 0, top: 44, width: viewportWidth, height: viewportHeight - 44 }),
    isCardFullscreen: () => false,
    markAgendaDirty: (reason, card) => dirtyLog.push({ reason, id: card?.id || null }),
    refreshDeskMinimap() {},
    scheduleDeskSessionSave: () => { sessionSaveCalls += 1; },
    cloneJson: (v) => JSON.parse(JSON.stringify(v)),
    spawnMemoCard,
    closeCanvasCard,
    retargetRestoredEntityId: (entity, id) => { entity.id = id; },
    createCanvasShape: (kind) => {
      const s = doc.createElement('div');
      s.id = `shape-${seq++}`;
      s.className = 'egd-canvas-shape';
      s.dataset.shapeType = kind;
      return s;
    },
    serializeShapeState: (s) => ({ id: s.id }),
    restoreShapeFromState() {},
  };

  const api = vm.runInNewContext(
    `${elSrc}\n${applyGeomSrc}\n${updateShapeSrc}\n${spawnWidgetSrc}\n${zone2Src}\n${vpcSrc}\n${undoBlockSrc}\n({ buildLiveDeskInspectSnapshot, executeDeskToolCommand, spawnVisualWidgetCard, applyPersistentEntityGeometry, state })`,
    ctx,
  );

  return {
    dom,
    state,
    api,
    history,
    makeCard,
    persistentEntityGeometry,
    dirtyLog,
    notices,
    getSessionSaveCalls: () => sessionSaveCalls,
  };
}

// ============================================================================
// Live Isolated Bridge Subprocess Helpers (Strictly Temp-Dir, Zero Live Touch)
// ============================================================================

function resolvePrivateTmpBase() {
  const candidates = [process.env.TMPDIR, DEFAULT_ROUND_TMP, os.tmpdir()].filter(
    v => typeof v === 'string' && v.trim(),
  );
  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return fs.realpathSync.native(dir);
      }
    } catch {}
  }
  return fs.realpathSync.native(os.tmpdir());
}

function createPrivateTmpDir(prefix = 'wave23b-e2e-') {
  const base = resolvePrivateTmpBase();
  const raw = fs.mkdtempSync(path.join(base, prefix));
  const canonical = fs.realpathSync.native(raw);
  fs.chmodSync(canonical, 0o700);
  return canonical;
}

function cleanupPrivateTmpDir(dir, prefix = 'wave23b-e2e-') {
  if (!dir) return;
  try {
    const canonical = fs.realpathSync.native(dir);
    if (path.basename(canonical).startsWith(prefix)) {
      fs.rmSync(canonical, { recursive: true, force: true });
    }
  } catch {}
}

function reserveFreeLoopbackPort(excludePorts = new Set()) {
  const attempt = () => new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(err => (err ? reject(err) : resolve(port)));
    });
  });
  return (async () => {
    for (let i = 0; i < 16; i += 1) {
      const port = await attempt();
      if (port > 0 && port !== 39218 && port !== 39219 && !excludePorts.has(port)) return port;
    }
    throw new Error('Failed to reserve an isolated free loopback port');
  })();
}

function buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile = null } = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(?:GEMINI|GOOGLE|OPENAI|ANTHROPIC)_.*(?:KEY|TOKEN)$/i.test(key)
      || /^EGDESK_(?:GEMINI|OPENAI)_DECISION_KEY/i.test(key)
      || key === 'EGDESK_DECISION_FALLBACK'
      || key === 'EGDESK_DECISION_PROVIDER_AUTO'
      || key === 'EGDESK_FIREFOX_PROFILE'
    ) {
      delete env[key];
    }
  }
  env.EGDESK_DATA_DIR = dataDir;
  env.EGDESK_BRIDGE_PORT = String(bridgePort);
  env.EGDESK_APP_SERVER_PORT = String(appServerPort);
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave23b-codex';
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave23b-claude';
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off';
  env.EGDESK_GRACEFUL_EXIT = 'on';
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on';
  env.EGDESK_DESK_TOOLS = 'on';
  env.EGDESK_VPC = 'on';
  env.EGDESK_DECISION_PROVIDER = 'gemini';
  if (firefoxProfile) {
    env.EGDESK_FIREFOX_PROFILE = firefoxProfile;
  }
  return env;
}

async function spawnIsolatedBridge({
  dataDir,
  firefoxProfile = null,
  excludePorts = new Set(),
  bootTimeoutMs = 15000,
} = {}) {
  const bridgePort = await reserveFreeLoopbackPort(excludePorts);
  const appServerPort = await reserveFreeLoopbackPort(new Set([...excludePorts, bridgePort]));
  assert.notEqual(bridgePort, 39218, 'Isolated test bridge MUST NEVER bind live port 39218');
  assert.notEqual(appServerPort, 39219, 'Isolated test app-server MUST NEVER bind live port 39219');

  const env = buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile });
  const child = spawn(process.execPath, [BRIDGE_SCRIPT], {
    cwd: APP_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdoutTail = '';
  let stderrTail = '';
  child.stdout.on('data', chunk => { stdoutTail = (stdoutTail + String(chunk)).slice(-4000); });
  child.stderr.on('data', chunk => { stderrTail = (stderrTail + String(chunk)).slice(-4000); });

  const baseUrl = `http://127.0.0.1:${bridgePort}`;

  async function stop() {
    if (child.exitCode !== null) return { code: child.exitCode, signal: child.signalCode };
    try { child.kill('SIGTERM'); } catch {}
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        resolve({ code: child.exitCode, signal: 'SIGKILL' });
      }, 6000);
      timer.unref?.();
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
  }

  let health = null;
  const deadline = Date.now() + bootTimeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Isolated codex-bridge-server exited prematurely (code=${child.exitCode}): ${stderrTail}`);
    }
    try {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
      });
      if (res.ok) {
        health = await res.json();
        break;
      }
    } catch {}
    await new Promise(r => setTimeout(r, 80));
  }

  if (!health) {
    await stop();
    throw new Error(`Isolated codex-bridge-server /health timed out (${bootTimeoutMs}ms): ${stderrTail}`);
  }

  return {
    child,
    port: bridgePort,
    appServerPort,
    baseUrl,
    health,
    stop,
    getLogs: () => ({ stdout: stdoutTail, stderr: stderrTail }),
  };
}

async function bridgeJsonRequest(baseUrl, method, pathname, body = undefined, extraHeaders = {}) {
  const headers = {
    Origin: baseUrl,
    'Sec-Fetch-Site': 'same-origin',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...extraHeaders,
  };
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, ok: res.ok, text, json };
}

// ============================================================================
// JOURNEY 1: Korean IME Inline Widget Title Edit + Human Drag Mutex
//            + Update-in-Place + 1-Step Atomic Undo/Redo
// ============================================================================

test('Journey 1: Korean IME inline widget title edit + Escape focus restore + human drag mutex + update-in-place + 1-step Undo/Redo', () => {
  const rt = buildFullOverlayRuntime();
  const { doc, canvasLayer } = rt.dom;

  // 1a. Spawn anchor card & place contextual widget with explain-anchor relation + topic '실반영'
  const anchor = rt.makeCard({
    id: 'card-anchor-release',
    kind: 'file',
    title: '실반영 배포 체크리스트',
    x: 80,
    y: 120,
    width: 360,
    height: 240,
  });
  rt.state.activeEntityId = anchor.id;

  const specV1 = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '실반영 초안 흐름',
    nodes: [
      { id: 's1', label: '검증 수집', tone: 'neutral' },
      { id: 's2', label: '최종 배포', tone: 'primary' },
    ],
    edges: [{ from: 's1', to: 's2', label: '승인 통과' }],
  };

  const placeRes = rt.api.executeDeskToolCommand('annotate', {
    kind: 'widget',
    undoGroupId: 'ugrp-j1-place',
    placementIntent: {
      anchorIds: [anchor.id],
      relation: 'explain-anchor',
      topic: '실반영',
    },
    spec: specV1,
  });
  assert.equal(placeRes.ok, true);
  assert.equal(placeRes.result.placementDecision.action, 'place');
  assert.equal(placeRes.result.placementDecision.overlapPx2, 0);

  const originalCardId = placeRes.result.createdId;
  const widgetCard = doc.getElementById(originalCardId);
  assert.ok(widgetCard, 'Contextual widget card must be mounted on canvas');
  const geomV1 = rt.persistentEntityGeometry(widgetCard);

  // 1b. Open inline title editor via dblclick on .egd-widget-card-title and drive Korean IME sequence
  const titleEl = widgetCard.querySelector('.egd-widget-card-title');
  assert.ok(titleEl, 'Widget card must expose .egd-widget-card-title');
  assert.equal(titleEl.textContent, '실반영 초안 흐름');

  titleEl.dispatchEvent({ type: 'dblclick', bubbles: true });
  const input = widgetCard.querySelector('.egd-widget-title-input');
  assert.ok(input && input.isConnected, 'dblclick must mount inline .egd-widget-title-input');
  assert.equal(titleEl.hidden, true, 'Original title element hides while editing');
  assert.equal(input.value, '실반영 초안 흐름');
  assert.equal(doc.activeElement, input, 'Inline title input must receive focus');

  // Step IME-1: compositionstart -> keydown Enter (isComposing: true, keyCode: 229) MUST NOT close or commit!
  input.dispatchEvent({ type: 'compositionstart' });
  input.value = '실반영 온톨로지';
  input.dispatchEvent({
    type: 'keydown',
    key: 'Enter',
    code: 'Enter',
    isComposing: true,
    keyCode: 229,
    which: 229,
  });
  assert.equal(input.isConnected, true, 'IME composing Enter (keyCode 229) MUST NOT close inline editor');
  assert.equal(widgetCard._widgetRecord.title, '실반영 초안 흐름', 'Composing Enter MUST NOT commit prematurely');
  assert.equal(titleEl.hidden, true);

  // Also verify Process key during composition does not close editor
  input.dispatchEvent({
    type: 'keydown',
    key: 'Process',
    isComposing: true,
    keyCode: 229,
    which: 229,
  });
  assert.equal(input.isConnected, true);

  // Step IME-2: compositionend -> immediate keydown Enter (< 60ms macOS Safari/Firefox IME Enter echo!) MUST NOT commit!
  input.dispatchEvent({ type: 'compositionend' });
  input.dispatchEvent({
    type: 'keydown',
    key: 'Enter',
    code: 'Enter',
    isComposing: false,
    keyCode: 13,
    which: 13,
  });
  assert.equal(input.isConnected, true, 'Immediate post-compositionend (<60ms) Enter echo MUST NOT prematurely commit');
  assert.equal(widgetCard._widgetRecord.title, '실반영 초안 흐름', 'Title must remain uncommitted after IME echo');

  // Step IME-3: keyup Enter clears grace -> update input.value -> real keydown Enter commits cleanly!
  input.dispatchEvent({ type: 'keyup', key: 'Enter', code: 'Enter', keyCode: 13 });
  input.value = '실반영 온톨로지 최종본';
  const savesBeforeCommit = rt.getSessionSaveCalls();
  input.dispatchEvent({
    type: 'keydown',
    key: 'Enter',
    code: 'Enter',
    isComposing: false,
    keyCode: 13,
    which: 13,
  });
  assert.equal(input.isConnected, false, 'Real Enter after IME grace must close editor');
  assert.equal(titleEl.hidden, false, 'Title element must reappear after commit');
  assert.equal(widgetCard._widgetRecord.title, '실반영 온톨로지 최종본', '_widgetRecord.title updated cleanly');
  assert.equal(titleEl.textContent, '실반영 온톨로지 최종본', 'DOM title textContent updated cleanly');
  assert.ok(rt.dirtyLog.some(d => d.reason === 'widget-rename' && d.id === originalCardId));
  assert.ok(rt.getSessionSaveCalls() > savesBeforeCommit, 'Title rename must schedule session save');

  // Step IME-4: Escape during composition is ignored; Escape outside composition cancels cleanly and restores focus!
  const headerEl = widgetCard.querySelector('.egd-card-header');
  assert.ok(headerEl);
  headerEl.focus();
  assert.equal(doc.activeElement, headerEl);

  titleEl.dispatchEvent({ type: 'dblclick', bubbles: true });
  const input2 = widgetCard.querySelector('.egd-widget-title-input');
  assert.ok(input2 && input2.isConnected);
  assert.equal(doc.activeElement, input2);
  input2.value = '취소되어야 하는 임시 입력';
  // Escape while composing (keyCode 229) MUST NOT close editor
  input2.dispatchEvent({ type: 'compositionstart' });
  input2.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: true, keyCode: 229, which: 229 });
  assert.equal(input2.isConnected, true, 'Escape during IME composition must not close editor');
  input2.dispatchEvent({ type: 'compositionend' });
  // Real Escape cancels cleanly and restores focus
  input2.dispatchEvent({ type: 'keydown', key: 'Escape', code: 'Escape', keyCode: 27 });
  // Subsequent blur fired by DOM removal must be an idempotent no-op
  input2.dispatchEvent({ type: 'blur' });
  assert.equal(input2.isConnected, false, 'Escape must remove inline input');
  assert.equal(titleEl.hidden, false, 'Escape must reveal original title');
  assert.equal(widgetCard._widgetRecord.title, '실반영 온톨로지 최종본', 'Escape must NOT overwrite _widgetRecord.title');
  assert.equal(titleEl.textContent, '실반영 온톨로지 최종본', 'Escape must NOT overwrite DOM title');
  assert.equal(doc.activeElement, headerEl, 'Escape must restore focus back to prior focused element');

  // 1c. Active human drag mutex (canAgentWriteCard() === false) blocks update-existing & spawns collision-free pocket
  rt.state.agentCameraFollow.canAgentWriteCard = (id) => id !== originalCardId;

  const mutexAttemptSpec = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '드래그 중 덮어쓰기 시도',
    nodes: [
      { id: 'm1', label: '대체 노드 1', tone: 'neutral' },
      { id: 'm2', label: '대체 노드 2', tone: 'primary' },
    ],
    edges: [{ from: 'm1', to: 'm2', label: '우회 배치' }],
  };

  const mutexRes = rt.api.executeDeskToolCommand('annotate', {
    kind: 'widget',
    undoGroupId: 'ugrp-j1-mutex',
    placementIntent: {
      anchorIds: [anchor.id],
      relation: 'update-existing',
      topic: '실반영',
    },
    spec: mutexAttemptSpec,
  });
  assert.equal(mutexRes.ok, true);
  assert.notEqual(mutexRes.result.updatedExisting, true, 'Mutex-locked card must NOT be updated in place');
  assert.notEqual(mutexRes.result.createdId, originalCardId, 'Agent must spawn a fallback card instead of clobbering');
  assert.equal(widgetCard._widgetRecord.title, '실반영 온톨로지 최종본', 'Human-dragged card title untouched');
  assert.equal(titleEl.textContent, '실반영 온톨로지 최종본', 'Human-dragged card DOM untouched');

  const fallbackCard = doc.getElementById(mutexRes.result.createdId);
  assert.ok(fallbackCard);
  const fallbackGeom = rt.persistentEntityGeometry(fallbackCard);
  assert.equal(mutexRes.result.placementDecision.overlapPx2, 0, 'Mutex fallback decision reports 0px² overlap');
  // Verify exact 0px² overlap (including 32px chrome bar) against BOTH anchor and locked widgetCard
  const fallbackFoot = { x: fallbackGeom.x, y: fallbackGeom.y - 32, width: fallbackGeom.width, height: fallbackGeom.height + 32 };
  for (const peer of [anchor, widgetCard]) {
    const pg = rt.persistentEntityGeometry(peer);
    const peerFoot = { x: pg.x, y: pg.y - 32, width: pg.width, height: pg.height + 32 };
    assert.equal(overlapAreaPx2(fallbackFoot, peerFoot), 0, `Fallback card must not overlap ${peer.id}`);
  }

  // 1d. Release drag mutex -> re-run update-existing -> verify updatedExisting: true & 1-step Undo/Redo!
  rt.state.agentCameraFollow.canAgentWriteCard = () => true;

  const specV2 = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '실반영 온톨로지 최종 확정 흐름',
    nodes: [
      { id: 'u1', label: '변경 수집', tone: 'neutral' },
      { id: 'u2', label: '기하 감사', tone: 'primary' },
      { id: 'u3', label: '블라인드 비평', tone: 'primary' },
      { id: 'u4', label: '실반영 완료', tone: 'good' },
    ],
    edges: [
      { from: 'u1', to: 'u2', label: '1계층' },
      { from: 'u2', to: 'u3', label: '2계층' },
      { from: 'u3', to: 'u4', label: '최종 승인' },
    ],
  };

  const updateRes = rt.api.executeDeskToolCommand('annotate', {
    kind: 'widget',
    undoGroupId: 'ugrp-j1-update',
    placementIntent: {
      anchorIds: [anchor.id],
      relation: 'update-existing',
      topic: '실반영',
    },
    spec: specV2,
  });
  assert.equal(updateRes.ok, true);
  assert.equal(updateRes.result.updatedExisting, true, 'Must update existing card in place after mutex release');
  assert.equal(updateRes.result.createdId, originalCardId, 'createdId MUST equal originalCardId');
  assert.equal(widgetCard._widgetRecord.title, '실반영 온톨로지 최종 확정 흐름');
  assert.equal(widgetCard._widgetRecord.nodes.length, 4);
  assert.equal(titleEl.textContent, '실반영 온톨로지 최종 확정 흐름');
  const geomV2 = rt.persistentEntityGeometry(widgetCard);
  assert.ok(
    geomV2.width > geomV1.width || geomV2.height > geomV1.height,
    `Larger 4-node specV2 should expand card geometry cleanly (V1=${JSON.stringify(geomV1)}, V2=${JSON.stringify(geomV2)})`,
  );
  assert.equal(canvasLayer.querySelectorAll('.egd-widget-card').length, 2, 'Update-in-place must NOT create a 3rd widget');

  // 1-step Undo via REAL state.undoCanvasLayout restores previous widget spec, IME-edited title, AND geometry!
  assert.equal(typeof rt.state.undoCanvasLayout, 'function');
  assert.equal(typeof rt.state.redoCanvasLayout, 'function');
  const undoOk = rt.state.undoCanvasLayout();
  assert.equal(undoOk, true, '1-step state.undoCanvasLayout must succeed');
  assert.equal(widgetCard._widgetRecord.title, '실반영 온톨로지 최종본', 'Undo must restore Korean IME edited title');
  assert.equal(titleEl.textContent, '실반영 온톨로지 최종본', 'Undo must restore DOM title textContent');
  assert.equal(widgetCard._widgetRecord.nodes.length, 2, 'Undo must restore previous 2-node spec');
  assert.deepEqual(rt.persistentEntityGeometry(widgetCard), geomV1, 'Undo must restore previous geometry');

  // 1-step Redo via REAL state.redoCanvasLayout re-applies updated widget spec, title, AND geometry!
  const redoOk = rt.state.redoCanvasLayout();
  assert.equal(redoOk, true, '1-step state.redoCanvasLayout must succeed');
  assert.equal(widgetCard._widgetRecord.title, '실반영 온톨로지 최종 확정 흐름', 'Redo must re-apply updated title');
  assert.equal(titleEl.textContent, '실반영 온톨로지 최종 확정 흐름', 'Redo must re-apply DOM title textContent');
  assert.equal(widgetCard._widgetRecord.nodes.length, 4, 'Redo must re-apply 4-node spec');
  assert.deepEqual(rt.persistentEntityGeometry(widgetCard), geomV2, 'Redo must re-apply updated geometry');
});

// ============================================================================
// JOURNEY 2: Multi-Board Isolation + Hidden/Collapsed/Side-Dock Card Filtering
//            + 30-Round Rapid VPC Host Switch Churn
// ============================================================================

test('Journey 2: Multi-board isolation (hidden/collapsed/side-dock filtering) + 30-round rapid VPC host switch churn', () => {
  const rt = buildFullOverlayRuntime({ viewportWidth: 1440, viewportHeight: 900 });
  const { doc, documentElement } = rt.dom;

  // 2a. Populate #egd-canvas-layer with Board A visible cards (card-a1..a4), hidden Board B cards,
  //     a collapsed card (.egd-card-collapsed), and a side-docked card (.egd-side-dock-card).
  rt.makeCard({ id: 'card-a1', kind: 'file', title: 'Board A 문서 1', x: 80, y: 180, width: 320, height: 200 });
  rt.makeCard({ id: 'card-a2', kind: 'file', title: 'Board A 문서 2', x: 80, y: 480, width: 320, height: 200 });
  rt.makeCard({ id: 'card-a3', kind: 'memo', title: 'Board A 메모 3', x: 448, y: 480, width: 300, height: 180 });
  rt.makeCard({
    id: 'card-a4-collapsed',
    kind: 'browser',
    title: 'Board A 접힌 카드',
    x: 980,
    y: 180,
    width: 480,
    height: 420,
    extraClasses: ['egd-card-collapsed'],
  });

  // Hidden Board B cards planted directly in the prime right-of-a1 pocket (x: 448..920, y: 180..400)!
  rt.makeCard({ id: 'card-b1-hidden', kind: 'file', title: 'Board B 비공개 1', x: 448, y: 180, width: 480, height: 240, hidden: true });
  rt.makeCard({ id: 'card-b2-hidden', kind: 'widget', title: 'Board B 비공개 2', x: 520, y: 190, width: 460, height: 260, hidden: true });

  // Side-docked card planted directly in the same pocket!
  rt.makeCard({
    id: 'card-sidedock-1',
    kind: 'browser',
    title: '사이드 도크 고정 카드',
    x: 448,
    y: 180,
    width: 500,
    height: 260,
    extraClasses: ['egd-side-dock-card'],
  });

  const snap = rt.api.buildLiveDeskInspectSnapshot();
  const visibleIds = plain(snap.cards.map(c => c.id));
  assert.deepEqual(
    visibleIds,
    ['card-a1', 'card-a2', 'card-a3', 'card-a4-collapsed'],
    'buildLiveDeskInspectSnapshot MUST include only Board A visible/collapsed cards and strictly exclude hidden & side-docked cards',
  );
  assert.equal(visibleIds.includes('card-b1-hidden'), false, 'Hidden Board B card 1 MUST be excluded');
  assert.equal(visibleIds.includes('card-b2-hidden'), false, 'Hidden Board B card 2 MUST be excluded');
  assert.equal(visibleIds.includes('card-sidedock-1'), false, 'Side-docked card MUST be excluded');

  const collapsedSnap = snap.cards.find(c => c.id === 'card-a4-collapsed');
  assert.equal(collapsedSnap.collapsed, true);

  // Verify direct computeBoardTopography excludes hidden cards and uses collapsed tile footprint (240x48)
  const directTopo = CanvasLayout.computeBoardTopography({
    cards: [
      ...snap.cards,
      { id: 'card-b1-hidden', kind: 'file', hidden: true, geometry: { x: 430, y: 110, width: 480, height: 240 } },
      { id: 'card-b2-hidden', kind: 'widget', visible: false, geometry: { x: 520, y: 120, width: 460, height: 260 } },
    ],
    viewport: { left: 0, top: 44, width: 1440, height: 856 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const topoCardIds = directTopo.cards.map(c => c.id);
  assert.equal(topoCardIds.includes('card-b1-hidden'), false, 'computeBoardTopography MUST drop hidden=true cards');
  assert.equal(topoCardIds.includes('card-b2-hidden'), false, 'computeBoardTopography MUST drop visible=false cards');
  const collapsedTopoCard = directTopo.cards.find(c => c.id === 'card-a4-collapsed');
  assert.deepEqual(
    { width: collapsedTopoCard.rect.width, height: collapsedTopoCard.rect.height },
    { width: CanvasLayout.COLLAPSED_VIEW_SIZE.width, height: CanvasLayout.COLLAPSED_VIEW_SIZE.height },
    'Collapsed card must use compact 240x48 collision tile, not full 480x420 expanded bounds',
  );

  // Place a contextual widget right beside card-a1 -> MUST land cleanly in the pocket occupied by hidden Board B / side-dock cards (ZERO phantom collisions!)
  const besideRes = rt.api.executeDeskToolCommand('annotate', {
    kind: 'widget',
    placementIntent: {
      anchorIds: ['card-a1'],
      relation: 'explain-anchor',
      preferredSide: 'right',
      topic: 'board-a-isolation',
    },
    spec: {
      widgetType: 'compare',
      title: 'Board A 비교 요약',
      left: { heading: '현재', points: ['기준 지표 유지'] },
      right: { heading: '개선', points: ['격리 검증 완료'] },
    },
  });
  assert.equal(besideRes.ok, true);
  assert.equal(besideRes.result.placementDecision.overlapPx2, 0);
  const placedGeom = rt.persistentEntityGeometry(doc.getElementById(besideRes.result.createdId));
  assert.equal(
    besideRes.result.placementDecision.strategy,
    'beside-right',
    `Expected clean beside-right placement without phantom Board B collisions, got ${besideRes.result.placementDecision.strategy} at (${placedGeom.x},${placedGeom.y})`,
  );
  // Placed widget overlaps the coordinates where hidden card-b1-hidden sits — proving zero phantom obstacle from Board B!
  assert.ok(
    overlapAreaPx2(placedGeom, { x: 448, y: 180, width: 480, height: 240 }) > 0,
    'Hidden Board B card MUST NOT act as a phantom obstacle blocking Board A placement',
  );
  // Also verify placing a memo in the uncollapsed tail area below collapsed card-a4-collapsed (y=320..500) succeeds with 0px² collision!
  const tailVal = CanvasLayout.validateExplicitGeometry(
    directTopo,
    { x: 980, y: 320, width: 260, height: 160 },
    { chromeless: false },
  );
  assert.equal(tailVal.ok, true, 'Area below collapsed card 240x48 tile must be collision-free');

  // 2b. 30-round rapid VPC host switch churn across valid + invalid attack inputs
  const vpc = rt.state.vpcHost;
  assert.ok(vpc, 'state.vpcHost must exist');
  assert.equal(vpc.getActiveHost(), 'pc:owner');

  const pillContainer = doc.createElement('div');
  pillContainer.id = 'egd-vpc-pill-slot';
  documentElement.appendChild(pillContainer);

  const sessionsFixture = [
    { vpcId: 'vpc:dev-a', label: '개발 워크스페이스 A', status: 'active' },
    { vpcId: 'vpc:legacy-qa-202611', label: '레거시 QA 보관함', status: 'archived' },
    { vpcId: 'vpc:retired-purged', label: '정리된 세션', status: 'purged' },
    { vpcId: 'vpc:XSS-BAD', label: '<img onerror=alert(1)>', status: 'active' },
  ];

  const validSequence = ['pc:owner', 'vpc:dev-a', 'vpc:legacy-qa-202611'];
  const attackInputs = ['../evil', 'vpc:UPPER', '<img onerror=alert(1)>'];
  const winListenersBefore = rt.dom.countWindowListeners();
  const containerListenersBefore = rt.dom.countSubtreeListeners(pillContainer);

  let validSwitches = 0;
  let rejectedAttacks = 0;

  for (let round = 0; round < 30; round += 1) {
    const nextValid = validSequence[round % validSequence.length];
    const okRes = vpc.setActiveHost(nextValid);
    assert.equal(okRes.ok, true, `Round ${round}: valid host ${nextValid} must succeed`);
    assert.equal(vpc.getActiveHost(), nextValid);
    assert.equal(documentElement.dataset.egdVpcHost, nextValid);
    validSwitches += 1;

    // Immediately hammer with an invalid attack hostId -> MUST reject without mutating state!
    const attackId = attackInputs[round % attackInputs.length];
    const badRes = vpc.setActiveHost(attackId);
    assert.equal(badRes.ok, false, `Round ${round}: invalid attack host "${attackId}" must be rejected`);
    assert.equal(vpc.getActiveHost(), nextValid, 'Rejected attack MUST NOT mutate activeHost');
    assert.equal(documentElement.dataset.egdVpcHost, nextValid, 'Rejected attack MUST NOT mutate DOM dataset');
    rejectedAttacks += 1;

    // Re-render host switch pill every cycle -> MUST replace cleanly with 0 duplicate pills & bounded listeners
    const pill = vpc.renderHostSwitchPill(pillContainer, sessionsFixture);
    assert.ok(pill, `Round ${round}: pill should render with active sessions`);
    const allPills = pillContainer.querySelectorAll('.egd-vpc-host-pill');
    assert.equal(allPills.length, 1, `Round ${round}: MUST have 0 duplicate pill DOM nodes`);
    const btns = pill.querySelectorAll('.egd-vpc-host-pill-btn');
    assert.equal(btns.length, 3, 'Must render exactly pc:owner + vpc:dev-a + vpc:legacy-qa-202611 (filtering purged & invalid)');
    assert.equal(
      rt.dom.countSubtreeListeners(pillContainer),
      containerListenersBefore + 3,
      `Round ${round}: live listener count inside container MUST stay strictly bounded at 3 (0 leaked listeners)`,
    );
    const pressedIds = btns.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.getAttribute('data-vpc-host-id'));
    assert.deepEqual(pressedIds, [nextValid], `Round ${round}: exactly active host button must be aria-pressed=true`);

    // Render provenance badges for live, archived, purged, and XSS attack inputs
    const liveBadge = vpc.formatProvenanceBadge({
      originHost: 'vpc:dev-a',
      resourceHost: 'pc:owner',
      status: 'live',
    });
    assert.equal(liveBadge.getAttribute('data-origin-host'), 'vpc:dev-a');
    assert.equal(liveBadge.getAttribute('data-resource-host'), 'pc:owner');
    assert.equal(liveBadge.children.map(c => c.textContent).join(' '), '출처 vpc:dev-a · 리소스 pc:owner');

    const archivedBadge = vpc.formatProvenanceBadge({
      originHost: 'vpc:legacy-qa-202611',
      resourceHost: 'pc:owner',
      status: 'archived',
    });
    assert.equal(archivedBadge.getAttribute('data-origin-host'), 'vpc:legacy-qa-202611');
    assert.equal(archivedBadge.children.map(c => c.textContent).join(' '), '출처 vpc:legacy-qa-202611 · 리소스 pc:owner');
    assert.equal(archivedBadge.classList.contains('egd-vpc-purged-notice'), false);

    const purgedBadge = vpc.formatProvenanceBadge({
      originHost: 'vpc:legacy-qa-202611',
      resourceHost: 'pc:owner',
      status: 'purged',
    });
    assert.equal(purgedBadge.classList.contains('egd-vpc-purged-notice'), true);
    assert.equal(purgedBadge.getAttribute('data-vpc-provenance-status'), 'purged');
    assert.equal(purgedBadge.textContent, '출처 가상 PC 기록이 정리됨');

    const xssBadge = vpc.formatProvenanceBadge({
      originHost: '<img onerror=alert(1)>',
      resourceHost: '<script>alert(2)</script>',
      status: 'live',
    });
    assert.equal(xssBadge.querySelectorAll('img').length, 0, 'XSS <img> must NEVER be parsed as DOM');
    assert.equal(xssBadge.querySelectorAll('script').length, 0, 'XSS <script> must NEVER be parsed as DOM');
  }

  assert.equal(validSwitches, 30);
  assert.equal(rejectedAttacks, 30);
  assert.equal(rt.dom.countWindowListeners(), winListenersBefore, '30-round churn MUST leak 0 window listeners');

  const vpcEvents = rt.dom.dispatchedEvents.filter(e => e.type === 'egd-vpc-host-change');
  assert.equal(vpcEvents.length, 30, 'Exactly 30 valid host-change events (0 events from rejected attacks)');

  // Return to pc:owner and clear session list -> calm hidden pill (returns null and removes DOM node)
  assert.equal(vpc.setActiveHost('pc:owner').ok, true);
  const hiddenPill = vpc.renderHostSwitchPill(pillContainer, []);
  assert.equal(hiddenPill, null, 'Empty session list on pc:owner MUST return null');
  assert.equal(pillContainer.querySelectorAll('.egd-vpc-host-pill').length, 0, 'Existing pill DOM node MUST be removed');
  assert.equal(rt.dom.countSubtreeListeners(pillContainer), containerListenersBefore, '0 listeners remain when pill is removed');
});

// ============================================================================
// JOURNEY 3: Live Isolated Bridge Cold-Restart Persistence
//            (`SIGTERM` -> Fresh Bridge Boot on Same `dataDir`)
// ============================================================================

test('Journey 3: Live isolated bridge cold-restart persistence (SIGTERM -> fresh bridge on same dataDir)', async (t) => {
  const tempRoot = createPrivateTmpDir('wave23b-j3-');
  const dataDir = path.join(tempRoot, 'data');
  const profileDir = path.join(tempRoot, 'firefox-profile');
  const workspaceDir = path.join(tempRoot, 'leased-workspace');

  fs.mkdirSync(dataDir, { mode: 0o700 });
  fs.mkdirSync(profileDir, { mode: 0o700 });
  fs.mkdirSync(workspaceDir, { mode: 0o700 });

  // Prepare isolated dedicated Firefox profile marker + ontology profile binding
  fs.writeFileSync(
    path.join(profileDir, '.egdesk-dedicated-firefox-profile'),
    'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n',
    { mode: 0o600 },
  );
  const ontologyBinding = prepareOntologyProfileBinding({ profilePath: profileDir, dataDir });

  // Sample leased .md file with dynamically constructed synthetic Bearer token
  const syntheticTok = ['egdPersistTok', 'Alpha99887766'].join('');
  const sampleMdPath = path.join(workspaceDir, 'cold-restart-brief.md');
  fs.writeFileSync(
    sampleMdPath,
    `# Cold Restart Verification\nStatus: active-lease-rev3\nAuth: ${['Bearer ', syntheticTok].join('')}\n`,
    { mode: 0o600 },
  );

  let bridge1 = null;
  let bridge2 = null;

  try {
    // ── Phase A: Boot Bridge #1 ──
    bridge1 = await spawnIsolatedBridge({ dataDir, firefoxProfile: profileDir, bootTimeoutMs: 15000 });
    const bridge1Port = bridge1.port;
    assert.equal(bridge1.health.ok, true);
    assert.deepEqual(bridge1.health.vpc, { ready: true, api: '/v1/vpc' });
    assert.equal(bridge1.health.ontology?.ready, true, 'Bridge #1 ontology store MUST be active');

    // Create vpc:persist-live (leased to workspaceDir) and vpc:persist-revoked
    const createLive = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions', {
      vpcId: 'vpc:persist-live',
      label: '콜드 리스타트 라이브 세션',
      agentProfileId: 'persist-agent-live',
      computeAccount: { provider: 'local-persist', tier: 'isolated' },
      lease: {
        allowTools: ['file_read', 'file_list', 'ontology_propose'],
        allowPaths: [workspaceDir],
        allowBoardIds: ['board-persist-1'],
        maxBytes: 16384,
      },
    });
    assert.equal(createLive.status, 201, `create vpc:persist-live failed: ${createLive.text}`);
    assert.equal(createLive.json.session.leaseRevision, 1);

    const createRevoked = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions', {
      vpcId: 'vpc:persist-revoked',
      label: '콜드 리스타트 폐기 세션',
      agentProfileId: 'persist-agent-revoked',
      computeAccount: 'local:revoked-test',
      lease: {
        allowTools: ['file_read'],
        allowPaths: [workspaceDir],
        maxBytes: 8192,
      },
    });
    assert.equal(createRevoked.status, 201, `create vpc:persist-revoked failed: ${createRevoked.text}`);
    assert.equal(createRevoked.json.session.leaseRevision, 1);

    // Bump vpc:persist-live lease twice -> leaseRevision === 3
    const bump1 = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Apersist-live/lease', {
      maxBytes: 32768,
      notes: 'bump-1-before-restart',
    });
    assert.equal(bump1.status, 200, `lease bump 1 failed: ${bump1.text}`);
    assert.equal(bump1.json.session.leaseRevision, 2);

    const bump2 = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Apersist-live/lease', {
      maxBytes: 65536,
      notes: 'bump-2-before-restart',
    });
    assert.equal(bump2.status, 200, `lease bump 2 failed: ${bump2.text}`);
    assert.equal(bump2.json.session.leaseRevision, 3);

    // Negative control: stale leaseRevision 2 MUST be rejected with 403 LEASE_REVISION_MISMATCH
    const staleFeed = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Apersist-live/feed', {
      tool: 'file_read',
      leaseRevision: 2,
      params: { path: sampleMdPath },
    });
    assert.equal(staleFeed.status, 403);
    assert.equal(staleFeed.json.code, 'LEASE_REVISION_MISMATCH');

    // Verify broker file_read works at leaseRevision 3 (HTTP 200, secret redacted)
    const feedBefore = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Apersist-live/feed', {
      tool: 'file_read',
      leaseRevision: 3,
      params: { path: sampleMdPath },
    });
    assert.equal(feedBefore.status, 200, `pre-restart file_read failed: ${feedBefore.text}`);
    assert.equal(feedBefore.json.feed.ok, true);
    assert.equal(feedBefore.json.feed.redacted, true);
    assert.ok(feedBefore.json.feed.data.content.includes('active-lease-rev3'));
    assert.equal(feedBefore.text.includes(syntheticTok), false, 'Synthetic token MUST NOT leak in feed response');

    // Propose an ontology fact from vpc:persist-live at leaseRevision 3
    const transcriptRef = {
      vpcId: 'vpc:persist-live',
      threadId: 'thr-cold-restart-01',
      seq: 3,
    };
    const proposeRes = await bridgeJsonRequest(
      bridge1.baseUrl,
      'POST',
      '/v1/vpc/sessions/vpc%3Apersist-live/ontology/propose',
      {
        leaseRevision: 3,
        transcriptRef,
        fact: {
          newConcept: {
            label: '콜드 리스타트 영속성',
            body: '브리지 재기동 이후에도 유지되어야 하는 가상 PC 온톨로지 검증 개념',
          },
          label: '재기동 생존 사실 확인',
          text: 'vpc:persist-live 리스 개정 3에서 제안된 사실은 SIGTERM 재기동 뒤에도 보존됩니다.',
          displayFact: 'vpc:persist-live 리스 v3 온톨로지 수렴 확인',
        },
      },
    );
    assert.equal(proposeRes.status, 200, `ontology/propose failed: ${proposeRes.text}`);
    assert.equal(proposeRes.json.ok, true);
    assert.equal(proposeRes.json.provenance.originHost, 'vpc:persist-live');
    assert.equal(proposeRes.json.provenance.resourceHost, OWNER_HOST_ID);
    assert.equal(proposeRes.json.provenance.leaseRevision, 3);
    assert.deepEqual(proposeRes.json.provenance.transcriptRef, transcriptRef);
    const persistedNodeId = proposeRes.json.nodeId;
    const persistedChangeId = proposeRes.json.changeId;
    assert.ok(persistedNodeId);
    assert.ok(persistedChangeId);

    // Seed an isolated transcript file for vpc:persist-revoked, then revoke & purge it
    const revokedTranscriptPath = path.join(dataDir, 'chat', 'vpc-persist-revoked.sqlite');
    fs.writeFileSync(revokedTranscriptPath, Buffer.from('SQLite format 3\0cold-restart-purge-test'), { mode: 0o600 });

    const revokeRes = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Apersist-revoked/revoke', {
      reason: 'cold_restart_revoke_proof',
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.json.leaseActive.active, false);
    assert.equal(revokeRes.json.leaseActive.code, 'LEASE_REVOKED');
    assert.equal(revokeRes.json.session.leaseRevision, 2);

    const purgeRes = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Apersist-revoked/purge', {
      reason: 'cold_restart_purge_proof',
    });
    assert.equal(purgeRes.status, 200);
    assert.equal(purgeRes.json.purged, true);
    assert.equal(purgeRes.json.deletedCount, 1);
    assert.equal(purgeRes.json.notice, VPC_PURGED_SOURCE_NOTICE);
    assert.equal(fs.existsSync(revokedTranscriptPath), false, 'Purged transcript file must be deleted from disk');

    const sourceBeforeRestart = await bridgeJsonRequest(
      bridge1.baseUrl,
      'GET',
      '/v1/vpc/sessions/vpc%3Apersist-revoked/source?transcriptRef=thr-revoked%231',
    );
    assert.equal(sourceBeforeRestart.status, 200);
    assert.equal(sourceBeforeRestart.json.source.available, false);
    assert.equal(sourceBeforeRestart.json.source.status, 'purged');
    assert.equal(sourceBeforeRestart.json.source.notice, '출처 가상 PC 기록이 정리됨');

    // ── Phase B: Clean SIGTERM Shutdown of Bridge #1 ──
    const exitInfo = await bridge1.stop();
    bridge1 = null;
    assert.notEqual(exitInfo.signal, 'SIGKILL', 'Bridge #1 MUST exit cleanly on SIGTERM without requiring SIGKILL');

    // ── Phase C: Boot Fresh Bridge #2 on EXACT SAME dataDir (Different Dynamic Port!) ──
    bridge2 = await spawnIsolatedBridge({
      dataDir,
      firefoxProfile: profileDir,
      excludePorts: new Set([bridge1Port]),
      bootTimeoutMs: 15000,
    });
    assert.notEqual(bridge2.port, bridge1Port, 'Bridge #2 must bind a fresh dynamic port');
    assert.equal(bridge2.health.ok, true);
    assert.deepEqual(bridge2.health.vpc, { ready: true, api: '/v1/vpc' });
    assert.equal(bridge2.health.ontology?.ready, true, 'Bridge #2 ontology store MUST come up ready');

    // 1. GET /v1/vpc/sessions lists BOTH sessions with exact revisions & statuses!
    const listAfter = await bridgeJsonRequest(bridge2.baseUrl, 'GET', '/v1/vpc/sessions');
    assert.equal(listAfter.status, 200);
    assert.equal(listAfter.json.ok, true);
    const byIdAfter = new Map(listAfter.json.sessions.map(s => [s.vpcId, s]));
    assert.equal(byIdAfter.has('vpc:persist-live'), true, 'vpc:persist-live must survive cold restart');
    assert.equal(byIdAfter.has('vpc:persist-revoked'), true, 'vpc:persist-revoked must survive cold restart');

    const liveAfter = byIdAfter.get('vpc:persist-live');
    assert.equal(liveAfter.leaseRevision, 3, 'vpc:persist-live leaseRevision=3 must survive restart');
    assert.equal(liveAfter.status, 'active');
    assert.equal(liveAfter.revokedAt, null);
    assert.equal(liveAfter.transcriptsPurgedAt, null);
    assert.equal(liveAfter.lease.maxBytes, 65536);
    assert.equal(liveAfter.lease.notes, 'bump-2-before-restart');

    const revokedAfter = byIdAfter.get('vpc:persist-revoked');
    assert.equal(revokedAfter.leaseRevision, 2, 'vpc:persist-revoked leaseRevision=2 must survive restart');
    assert.ok(Number.isFinite(revokedAfter.revokedAt), 'revokedAt timestamp must survive restart');
    assert.ok(Number.isFinite(revokedAfter.transcriptsPurgedAt), 'transcriptsPurgedAt timestamp must survive restart');

    // 2. vpc:persist-live (leaseRevision === 3) immediately serves POST /feed (file_read) after restart!
    // Also confirm stale leaseRevision 2 is STILL rejected after restart
    const staleFeedAfter = await bridgeJsonRequest(bridge2.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Apersist-live/feed', {
      tool: 'file_read',
      leaseRevision: 2,
      params: { path: sampleMdPath },
    });
    assert.equal(staleFeedAfter.status, 403);
    assert.equal(staleFeedAfter.json.code, 'LEASE_REVISION_MISMATCH');

    const feedAfter = await bridgeJsonRequest(bridge2.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Apersist-live/feed', {
      tool: 'file_read',
      leaseRevision: 3,
      params: { path: sampleMdPath },
    });
    assert.equal(feedAfter.status, 200, `post-restart file_read failed: ${feedAfter.text}`);
    assert.equal(feedAfter.json.feed.ok, true);
    assert.equal(feedAfter.json.feed.redacted, true);
    assert.ok(feedAfter.json.feed.data.content.includes('Cold Restart Verification'));
    assert.equal(feedAfter.text.includes(syntheticTok), false);

    // Confirm ?includePurged=false excludes vpc:persist-revoked cleanly after restart
    const nonPurgedList = await bridgeJsonRequest(bridge2.baseUrl, 'GET', '/v1/vpc/sessions?includePurged=false');
    assert.equal(nonPurgedList.status, 200);
    assert.deepEqual(nonPurgedList.json.sessions.map(s => s.vpcId), ['vpc:persist-live']);

    // 3. vpc:persist-revoked stays permanently revoked & purged!
    // 3a) Attempt to un-revoke via POST /lease MUST be rejected with 409 LEASE_REVOKED
    const unrevokeAttempt = await bridgeJsonRequest(
      bridge2.baseUrl,
      'POST',
      '/v1/vpc/sessions/vpc%3Apersist-revoked/lease',
      { maxBytes: 16384, notes: 'attempt-unrevoke-after-restart' },
    );
    assert.equal(unrevokeAttempt.status, 409, `Un-revoke attempt must be rejected with 409, got ${unrevokeAttempt.status}`);
    assert.equal(unrevokeAttempt.json.code, 'LEASE_REVOKED');

    // 3b) POST /feed on vpc:persist-revoked MUST return 403 LEASE_REVOKED
    const revokedFeedAfter = await bridgeJsonRequest(
      bridge2.baseUrl,
      'POST',
      '/v1/vpc/sessions/vpc%3Apersist-revoked/feed',
      { tool: 'file_read', leaseRevision: 2, params: { path: sampleMdPath } },
    );
    assert.equal(revokedFeedAfter.status, 403);
    assert.equal(revokedFeedAfter.json.code, 'LEASE_REVOKED');

    // 3c) GET /source & POST /source-resolve on vpc:persist-revoked STILL return exact P15 "출처 가상 PC 기록이 정리됨"
    const sourceAfterRestart = await bridgeJsonRequest(
      bridge2.baseUrl,
      'GET',
      '/v1/vpc/sessions/vpc%3Apersist-revoked/source?transcriptRef=thr-revoked%231',
    );
    assert.equal(sourceAfterRestart.status, 200);
    assert.equal(sourceAfterRestart.json.source.available, false);
    assert.equal(sourceAfterRestart.json.source.status, 'purged');
    assert.equal(sourceAfterRestart.json.source.notice, '출처 가상 PC 기록이 정리됨');

    const sourceResolveAfter = await bridgeJsonRequest(
      bridge2.baseUrl,
      'POST',
      '/v1/vpc/source-resolve',
      { provenance: { originHost: 'vpc:persist-revoked', transcriptRef: { vpcId: 'vpc:persist-revoked', threadId: 'thr-revoked', seq: 1 } } },
    );
    assert.equal(sourceResolveAfter.status, 200);
    assert.equal(sourceResolveAfter.json.source.available, false);
    assert.equal(sourceResolveAfter.json.source.status, 'purged');
    assert.equal(sourceResolveAfter.json.source.notice, '출처 가상 PC 기록이 정리됨');

    // 4. Converged ontology fact + full provenance survives cold restart BOTH over live Bridge #2 HTTP AND in ontology.sqlite!
    const liveGraphRes = await bridgeJsonRequest(
      bridge2.baseUrl,
      'GET',
      '/ontology/graph',
      undefined,
      {
        'x-egdesk-ontology-profile': ontologyBinding.profileId,
        'x-egdesk-ontology-token': ontologyBinding.token,
      },
    );
    assert.equal(liveGraphRes.status, 200, `GET /ontology/graph failed on Bridge #2: ${liveGraphRes.text}`);
    const liveNode = (liveGraphRes.json?.nodes || []).find(n => n.id === persistedNodeId);
    assert.ok(liveNode, 'Converged fact MUST appear in Bridge #2 live /ontology/graph after cold restart');
    assert.equal(liveNode.label, '재기동 생존 사실 확인');

    // Cleanly stop Bridge #2 and verify directly on disk in ontology.sqlite
    await bridge2.stop();
    bridge2 = null;

    const { dbPath: ontologyDbPath } = ontologyStoragePaths({
      dataDir,
      profileId: ontologyBinding.profileId,
    });
    const ontologyStore = openOntologyStore({ dbPath: ontologyDbPath });
    try {
      const graph = ontologyStore.readGraph();
      const diskNode = graph.nodes.find(n => n.id === persistedNodeId);
      assert.ok(diskNode, 'Converged fact MUST persist in ontology.sqlite');
      assert.equal(diskNode.type, 'fact');
      assert.equal(diskNode.label, '재기동 생존 사실 확인');

      const diskLog = (graph.membrainLog || []).find(e => e.changeId === persistedChangeId);
      assert.ok(diskLog, 'membrainLog entry with full VPC provenance MUST persist in ontology.sqlite');
      assert.equal(diskLog.provenance.originHost, 'vpc:persist-live');
      assert.equal(diskLog.provenance.resourceHost, OWNER_HOST_ID);
      assert.equal(diskLog.provenance.leaseRevision, 3);
      assert.deepEqual(diskLog.provenance.transcriptRef, transcriptRef);
    } finally {
      ontologyStore.close();
    }

    t.diagnostic(
      `[Journey 3 Cold-Restart Proof] bridge1Port=${bridge1Port} -> SIGTERM clean exit -> `
      + `liveLeaseRev=3 survived, revokedPurgedP15 survived, ontologyNode=${persistedNodeId} survived`,
    );
  } finally {
    await bridge1?.stop();
    await bridge2?.stop();
    cleanupPrivateTmpDir(tempRoot, 'wave23b-j3-');
  }
});

test('Defect Proof #2 (Cross-Layer VPC Switcher): overlay state.vpcHost.fetchSessions + renderHostSwitchPill must omit revoked/purged sessions from live GET /v1/vpc/sessions', async () => {
  const tempRoot = createPrivateTmpDir('wave23b-vpc-pill-');
  const dataDir = path.join(tempRoot, 'data');
  const allowedDir = path.join(tempRoot, 'docs');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  fs.mkdirSync(allowedDir, { mode: 0o700 });

  try {
    const registry = openVpcSessionRegistry({ dataDir });
    registry.createSession({
      vpcId: 'vpc:live-active',
      label: '활성 세션',
      agentProfileId: 'agent-a',
      computeAccount: 'local:a',
      lease: { allowTools: ['file_read'], allowPaths: [allowedDir] },
    });
    registry.createSession({
      vpcId: 'vpc:revoked-purged',
      label: '폐기 정리된 세션',
      agentProfileId: 'agent-b',
      computeAccount: 'local:b',
      lease: { allowTools: ['file_read'], allowPaths: [allowedDir] },
    });
    registry.revokeLease('vpc:revoked-purged', { reason: 'done' });
    registry.purgeTranscripts('vpc:revoked-purged', { reason: 'cleaned' });

    // Invoke REAL createVpcHttpHandler GET /v1/vpc/sessions
    let statusCode = 0;
    let httpPayload = null;
    const handler = createVpcHttpHandler({
      registry,
      dataDir,
      send: (_res, status, body) => { statusCode = status; httpPayload = body; },
      readBody: async () => ({}),
    });
    const handled = await handler(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:49999/v1/vpc/sessions'),
    );
    assert.equal(handled, true);
    assert.equal(statusCode, 200);

    // Feed real bridge JSON into real overlay state.vpcHost.fetchSessions -> renderHostSwitchPill
    const overlayRt = buildFullOverlayRuntime();
    const fetched = await overlayRt.state.vpcHost.fetchSessions(async () => ({
      json: async () => httpPayload,
    }));
    assert.equal(fetched.ok, true);
    const slot = overlayRt.dom.doc.createElement('div');
    overlayRt.dom.documentElement.appendChild(slot);
    const pill = overlayRt.state.vpcHost.renderHostSwitchPill(slot, fetched.sessions);
    assert.ok(pill);

    const renderedHostIds = pill
      .querySelectorAll('.egd-vpc-host-pill-btn')
      .map(b => b.getAttribute('data-vpc-host-id'));
    assert.deepEqual(
      renderedHostIds,
      ['pc:owner', 'vpc:live-active'],
      `Revoked+purged session vpc:revoked-purged leaked into host switcher pill (got ${JSON.stringify(renderedHostIds)}) because eg-desk-surface.uc.js:48704-48709 drops revokedAt/transcriptsPurgedAt and L48756 only checks s.status !== 'purged'`,
    );
  } finally {
    cleanupPrivateTmpDir(tempRoot, 'wave23b-vpc-pill-');
  }
});

// ============================================================================
// JOURNEY 4: Multi-Card Heterogeneous `audit_visual` Batch Merging
//            + `<= 120` Element Cap + `<= 400` Decision Batch Compliance
// ============================================================================

/**
 * Assigns non-overlapping client bounding rects to every element inside a rendered
 * widget card so REAL `EGDeskVisualAudit.extractVisualElementInventory` extracts
 * every authentic rendered visual element across heterogeneous widget families.
 */
function hydrateRenderedWidgetRects(cardEl, cardGeom) {
  cardEl._customRect = makeRect(cardGeom.x, cardGeom.y, cardGeom.width, cardGeom.height);
  let cursorY = cardGeom.y + 8;
  const padX = 12;
  const innerW = Math.max(120, cardGeom.width - padX * 2);

  const assignTree = (node, parentBox, depth) => {
    const tag = node.localName;
    if (tag === 'col' || tag === 'colgroup') return;

    if (depth === 0) {
      for (const ch of node.children) assignTree(ch, cardEl._customRect, 1);
      return;
    }

    const rowH = 18;
    const indent = Math.min(24, depth * 4);
    const left = parentBox.left + indent;
    const width = Math.max(40, innerW - indent * 2);
    const top = cursorY;

    if (node.children.length === 0) {
      node._customRect = makeRect(left, top, width, rowH);
      node.style.fontSize = '12px';
      node.clientWidth = width;
      node.scrollWidth = width;
      node.clientHeight = rowH;
      node.scrollHeight = rowH;
      cursorY += rowH + 4;
      return;
    }

    const startY = cursorY;
    // Reserve space for container's own box and lay out descendants cleanly inside
    cursorY += 2;
    for (const ch of node.children) {
      assignTree(ch, makeRect(left, startY, width, 10000), depth + 1);
    }
    const endY = Math.max(cursorY + 2, startY + rowH);
    node._customRect = makeRect(left, startY, width, endY - startY);
    node.style.fontSize = '12px';
    node.clientWidth = width;
    node.scrollWidth = width;
    node.clientHeight = endY - startY;
    node.scrollHeight = endY - startY;
    cursorY = endY + 4;
  };

  assignTree(cardEl, cardEl._customRect, 0);
  // Expand card rect bottom so every rendered leaf sits cleanly inside its card bounds
  const finalH = Math.max(cardGeom.height, cursorY - cardGeom.y + 12);
  cardEl.style.height = `${finalH}px`;
  cardEl._customRect = makeRect(cardGeom.x, cardGeom.y, cardGeom.width, finalH);
}

function mountSixDiverseWidgetsOver130Elements() {
  const rt = buildFullOverlayRuntime({ viewportWidth: 3600, viewportHeight: 2400 });

  // 6 genuinely diverse widgets across all 4 widget families (compare x2, chart x2, diagram, approval)
  // totaling > 130 candidate visual elements!
  const diverseSpecs = [
    {
      id: 'wgt-j4-matrix',
      geom: { x: 60, y: 120, width: 520, height: 340 },
      spec: {
        widgetType: 'compare',
        variant: 'matrix',
        title: '릴리즈 검증 매트릭스',
        columns: ['기준치', '현재값', '변화량', '판정'],
        rows: [
          { label: '공간 겹침', cells: ['0px²', '0px²', '유지', { text: '통과', tone: 'good' }], recommended: true },
          { label: '글꼴 크기', cells: ['11px 이상', '12px', '+1px', { text: '통과', tone: 'good' }] },
          { label: '응답 지연', cells: ['200ms 이하', '92ms', '-18ms', { text: '통과', tone: 'good' }] },
          { label: '세션 격리', cells: ['완전 분리', '확인됨', '유지', { text: '통과', tone: 'good' }] },
          { label: '백업 검증', cells: ['SHA-256', '일치', '유지', { text: '통과', tone: 'good' }] },
        ],
      },
    },
    {
      id: 'wgt-j4-side',
      geom: { x: 640, y: 120, width: 500, height: 320 },
      spec: {
        widgetType: 'compare',
        variant: 'side-by-side',
        title: '배치 전략 비교',
        left: {
          heading: '기존 고정 배치',
          badge: '기존',
          summary: '좌표 충돌 위험이 남음',
          points: ['겹침 수동 조정', 'HUD 가림 발생', '중복 카드 누적', '흐름 단절', '여백 불균일'],
        },
        right: {
          heading: '맥락 기반 배치',
          badge: '권장',
          tone: 'good',
          summary: '전체 보드 지형 분석 기반',
          points: ['0px² 무충돌 보장', 'HUD 안전 여백 준수', '기존 카드 제자리 갱신', '단일 되돌리기 지원', '시각 감사 연동'],
        },
        verdict: '맥락 기반 배치가 가독성과 안전성에서 우세합니다.',
      },
    },
    {
      id: 'wgt-j4-bars',
      geom: { x: 1200, y: 120, width: 480, height: 360 },
      spec: {
        widgetType: 'chart',
        variant: 'bar',
        title: '모듈별 테스트 통과율',
        unit: '%',
        max: 100,
        items: [
          { label: '캔버스 지형 계산', value: 100, valueText: '100%', caption: '충돌 0건', tone: 'good' },
          { label: '위젯 내부 기하', value: 100, valueText: '100%', caption: '노드 여백 통과', tone: 'good' },
          { label: '시각 감사 1계층', value: 100, valueText: '100%', caption: '리프 검사 완료', tone: 'good' },
          { label: '블라인드 비평 2계층', value: 98, valueText: '98%', caption: '교정 완료', tone: 'primary' },
          { label: '가상 PC 세션 격리', value: 100, valueText: '100%', caption: '리스 검증 통과', tone: 'good' },
          { label: '리소스 브로커 마스킹', value: 100, valueText: '100%', caption: '비밀 유출 0건', tone: 'good' },
          { label: '온톨로지 수렴 기록', value: 100, valueText: '100%', caption: '출처 보존 완료', tone: 'good' },
          { label: '콜드 리스타트 복구', value: 100, valueText: '100%', caption: '상태 100% 복원', tone: 'good' },
        ],
      },
    },
    {
      id: 'wgt-j4-metrics',
      geom: { x: 1740, y: 120, width: 460, height: 300 },
      spec: {
        widgetType: 'chart',
        variant: 'metrics',
        title: '실반영 핵심 지표',
        items: [
          { label: '카드 충돌 면적', value: '0px²', delta: '목표 달성', tone: 'good' },
          { label: '최소 가독 글꼴', value: '12px', delta: '+1px 여유', tone: 'good' },
          { label: '배치 질문 상한', value: '362건', delta: '400건 이내', tone: 'primary' },
          { label: '리스 개정 보존', value: '3회', delta: '재기동 유지', tone: 'good' },
          { label: '민감정보 마스킹', value: '100%', delta: '누출 0건', tone: 'good' },
          { label: '단일 되돌리기', value: '1단계', delta: '원자적 복원', tone: 'primary' },
        ],
      },
    },
    {
      id: 'wgt-j4-timeline',
      geom: { x: 2260, y: 120, width: 480, height: 340 },
      spec: {
        widgetType: 'diagram',
        variant: 'timeline',
        title: '실반영 검증 타임라인',
        items: [
          { time: '1단계', title: '보드 지형 분석', detail: '클러스터와 안전 여백 계산', status: 'done' },
          { time: '2단계', title: '위젯 렌더링', detail: '6종 공용 위젯 배치 완료', status: 'done' },
          { time: '3단계', title: '1계층 기하 감사', detail: '리프 겹침 및 글꼴 검사', status: 'done' },
          { time: '4단계', title: '2계층 블라인드 비평', detail: '근거 일치 및 불필요 문구 점검', status: 'active' },
          { time: '5단계', title: '가상 PC 격리 확인', detail: '리스 폐기 및 기록 정리 검증', status: 'pending' },
          { time: '6단계', title: '최종 배포 승인', detail: '소유자 확인 후 반영 완료', status: 'pending' },
        ],
      },
    },
    {
      id: 'wgt-j4-approval',
      geom: { x: 2800, y: 120, width: 460, height: 300 },
      spec: {
        widgetType: 'approval',
        actionType: 'shared-write',
        title: '실반영 승인 영수증',
        headline: '검증 통과 보드 스냅샷을 공유 문서에 저장합니다',
        targetLabel: '운영 배포 리포트',
        previewLines: [
          '포함 항목: 6종 시각 위젯 및 기하 감사 결과',
          '충돌 면적: 0px² 확인 완료',
          '민감 정보: 자동 마스킹 적용',
          '되돌리기: 1단계 원자적 복원 가능',
        ],
        consequence: '승인 즉시 공유 문서에 최신 검증 요약이 기록됩니다.',
      },
    },
  ];

  const cardIds = [];
  let sumPerCardElements = 0;

  for (const item of diverseSpecs) {
    const card = rt.api.spawnVisualWidgetCard({
      id: item.id,
      spec: item.spec,
      geometry: item.geom,
      quietReveal: true,
      activate: false,
    });
    assert.ok(card, `Failed to spawn ${item.id}`);
    hydrateRenderedWidgetRects(card, item.geom);
    const singleInv = VisualAudit.extractVisualElementInventory(card, { cardId: card.id, zoom: 1 });
    sumPerCardElements += singleInv.elements.length;
    cardIds.push(card.id);
  }

  assert.equal(cardIds.length, 6, 'Must mount all 6 diverse widgets');
  assert.ok(
    sumPerCardElements > 130,
    `Test fixture must total > 130 candidate visual elements across 6 widgets (got ${sumPerCardElements})`,
  );

  // Run multi-card audit_visual across all 6 heterogeneous widgets
  const multiAudit = rt.api.executeDeskToolCommand('audit_visual', { cardIds });
  assert.equal(multiAudit.ok, true, `Multi-card audit_visual failed: ${multiAudit.error || ''}`);
  assert.deepEqual(plain(multiAudit.result.auditedCardIds), cardIds);

  return { rt, cardIds, sumPerCardElements, multiAudit };
}

test('Journey 4a: Multi-card heterogeneous audit_visual unique E1..En remapping, cardId preservation, and <= 400 Decisions API batch compliance', () => {
  const { cardIds, multiAudit } = mountSixDiverseWidgetsOver130Elements();
  const mergedElements = multiAudit.result.geometryAudit.elements;
  assert.ok(Array.isArray(mergedElements) && mergedElements.length > 0);

  const seenIds = new Set();
  for (let i = 0; i < mergedElements.length; i += 1) {
    const elItem = mergedElements[i];
    assert.equal(elItem.id, `E${i + 1}`, `Element index ${i} must have sequential remapped ID E${i + 1}`);
    assert.equal(seenIds.has(elItem.id), false, `Duplicate remapped ID: ${elItem.id}`);
    seenIds.add(elItem.id);
    assert.ok(
      typeof elItem.cardId === 'string' && cardIds.includes(elItem.cardId),
      `Element ${elItem.id} must preserve valid cardId (got ${String(elItem.cardId)})`,
    );
  }

  // Feed directly into buildVisualAuditDecisionRequest -> valid Decisions API request (<= 400 questions, passes validateDecisionRequest)
  const decisionReq = buildVisualAuditDecisionRequest({
    goal: '6종 다중 위젯의 실반영 시각 품질 일괄 검증',
    evidenceItems: [
      '6종 위젯 모두 충돌 면적 0px²를 유지한다',
      '최소 글꼴 크기는 12px로 11px 기준을 충족한다',
      '콜드 리스타트 이후 리스 개정 3이 보존된다',
    ],
    elements: mergedElements,
    topographySummary: multiAudit.result.topographySummary,
  });

  assert.ok(decisionReq.judgedElements.length <= VISUAL_AUDIT_MAX_JUDGED_ELEMENTS);
  assert.ok(
    decisionReq.questions.length <= VISUAL_AUDIT_DECISION_LIMIT && decisionReq.questions.length <= DECISION_LIMITS.questions,
    `Batch question count (${decisionReq.questions.length}) must be <= ${DECISION_LIMITS.questions}`,
  );
  assert.doesNotThrow(
    () => validateDecisionRequest({ input: decisionReq.input, questions: decisionReq.questions }),
    'buildVisualAuditDecisionRequest output MUST pass validateDecisionRequest',
  );
});

test('Journey 4b (Defect Proof #1): multi-card audit_visual merged geometryAudit.elements must enforce <= 120 element cap & summary.truncated=true', () => {
  const { sumPerCardElements, multiAudit } = mountSixDiverseWidgetsOver130Elements();
  const mergedElements = multiAudit.result.geometryAudit.elements;

  assert.ok(
    mergedElements.length <= VisualAudit.VISUAL_AUDIT_MAX_ELEMENTS,
    `Multi-card audit_visual merged geometryAudit.elements (${mergedElements.length}) MUST be capped at <= ${VisualAudit.VISUAL_AUDIT_MAX_ELEMENTS} (totalCandidates across 6 cards = ${sumPerCardElements}; defect at eg-desk-surface.uc.js:48484-48572)`,
  );
  assert.equal(
    multiAudit.result.geometryAudit.summary.truncated,
    true,
    'summary.truncated MUST be true when > 120 candidate elements were merged across multiple cards',
  );
});

// ============================================================================
// JOURNEY 5: Bounded `gemini-decision-2` Key Posture Audit (Read-Only, Zero Spend)
// ============================================================================

test('Journey 5: Bounded gemini-decision-2 key posture audit (default model/endpoint, 429 rate_limited vs spend_limit_reached, P7 honesty, zero key leak)', async () => {
  // Dynamically construct synthetic key (ZERO hardcoded secret literals)
  const syntheticGeminiKey = ['AI', 'zaSy', 'Wave23BPostureAudit', '000011112222'].join('');

  // Verify default Gemini provider model & endpoint
  const defaultStubClient = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => syntheticGeminiKey,
    fetchImpl: async () => { throw new Error('must not be called during posture inspection'); },
  });
  assert.equal(defaultStubClient.provider, 'gemini');
  assert.equal(defaultStubClient.model, 'gemini-decision-2');
  assert.equal(defaultStubClient.model, GEMINI_DECISION_MODEL);
  assert.equal(defaultStubClient.endpoint, 'https://generativelanguage.googleapis.com/v1beta/decisions');
  assert.equal(defaultStubClient.endpoint, GEMINI_DECISIONS_ENDPOINT);

  // Clean Layer-A geometryAudit input so Stage 2 (Layer B) executes
  const cleanGeometryAudit = {
    ok: true,
    defectCount: 0,
    defects: [],
    elements: [
      { id: 'E1', role: 'heading', text: '실반영 검증 요약', cardId: 'wgt-posture-1' },
      { id: 'E2', role: 'diagram-node', text: '단위 테스트 전원 통과', cardId: 'wgt-posture-1' },
    ],
    summary: { cardId: 'wgt-posture-1', elementCount: 2, defectCount: 0, byCode: {}, truncated: false, totalCandidates: 2 },
  };

  // Helper to build a deterministic mock Response (ZERO external network calls)
  const makeMockJsonResponse = (status, body) => {
    const raw = JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => raw,
    };
  };

  // 5a. Per-minute HTTP 429 RESOURCE_EXHAUSTED -> retryable: true, code: 'rate_limited', honest P7 decision_unavailable
  const rateLimitCalls = [];
  const rateLimitedClient = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => syntheticGeminiKey,
    fetchImpl: async (url, init) => {
      rateLimitCalls.push({ url: String(url), headers: init.headers, body: init.body });
      return makeMockJsonResponse(429, {
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          message: `Per-minute quota exceeded for key ${syntheticGeminiKey}`,
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
              violations: [{ quotaId: 'GenerateRequestsPerMinutePerProject' }],
            },
          ],
        },
      });
    },
  });

  const rateLimitAudit = await runTwoLayerVisualAudit({
    geometryAudit: cleanGeometryAudit,
    goal: '실반영 요약 점검',
    evidenceItems: ['단위 테스트 전원 통과'],
    decisionClient: rateLimitedClient,
  });

  assert.equal(rateLimitCalls.length, 1);
  assert.equal(rateLimitCalls[0].url, GEMINI_DECISIONS_ENDPOINT);
  assert.equal(rateLimitCalls[0].headers['x-goog-api-key'], syntheticGeminiKey);
  assert.equal(rateLimitCalls[0].headers.authorization, undefined);
  assert.equal(rateLimitCalls[0].body.includes(syntheticGeminiKey), false, 'API key MUST NEVER enter request body');

  assert.equal(rateLimitAudit.ok, false);
  assert.equal(rateLimitAudit.pass, false, 'P7: 429 rate limit MUST NEVER fake pass');
  assert.equal(rateLimitAudit.status, 'decision_unavailable');
  assert.equal(rateLimitAudit.stage, 'layer_b_decision');
  assert.equal(rateLimitAudit.decisionCalls, 1);
  assert.equal(rateLimitAudit.decisionError.code, 'rate_limited');
  assert.equal(rateLimitAudit.decisionError.retryable, true);
  assert.equal(rateLimitAudit.decisionError.status, 429);
  assert.equal(rateLimitAudit.decisionError.apiCode, 'resource_exhausted');
  assert.equal(
    JSON.stringify(rateLimitAudit).includes(syntheticGeminiKey),
    false,
    'P7: rate-limit error result MUST NEVER leak API key',
  );

  // 5b. Daily/spend HTTP 429 RESOURCE_EXHAUSTED (PerDay + RetryInfo) -> retryable: false, code: 'spend_limit_reached'
  const spendLimitCalls = [];
  const spendLimitedClient = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => syntheticGeminiKey,
    fetchImpl: async (url, init) => {
      spendLimitCalls.push({ url: String(url), headers: init.headers, body: init.body });
      return makeMockJsonResponse(429, {
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          message: `Daily spend cap exhausted for key ${syntheticGeminiKey}`,
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
              violations: [{ quotaId: 'GenerateRequestsPerDayPerProject' }],
            },
            {
              '@type': 'type.googleapis.com/google.rpc.RetryInfo',
              retryDelay: '3600s',
            },
          ],
        },
      });
    },
  });

  const spendLimitAudit = await runTwoLayerVisualAudit({
    geometryAudit: cleanGeometryAudit,
    goal: '실반영 요약 점검',
    evidenceItems: ['단위 테스트 전원 통과'],
    decisionClient: spendLimitedClient,
  });

  assert.equal(spendLimitCalls.length, 1);
  assert.equal(spendLimitCalls[0].url, GEMINI_DECISIONS_ENDPOINT);
  assert.equal(spendLimitAudit.ok, false);
  assert.equal(spendLimitAudit.pass, false, 'P7: spend_limit_reached MUST NEVER fake pass');
  assert.equal(spendLimitAudit.status, 'decision_unavailable');
  assert.equal(spendLimitAudit.stage, 'layer_b_decision');
  assert.equal(spendLimitAudit.decisionCalls, 1);
  assert.equal(spendLimitAudit.decisionError.code, 'spend_limit_reached');
  assert.equal(spendLimitAudit.decisionError.retryable, false);
  assert.equal(spendLimitAudit.decisionError.status, 429);
  assert.equal(spendLimitAudit.decisionError.retryAfterMs, 3600000);
  assert.equal(
    JSON.stringify(spendLimitAudit).includes(syntheticGeminiKey),
    false,
    'P7: spend-limit error result MUST NEVER leak API key',
  );

  // 5c. Negative control: unconfigured key -> zero fetch calls, honest P7 not_configured
  let unconfiguredFetches = 0;
  const unconfiguredClient = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => null,
    fetchImpl: async () => {
      unconfiguredFetches += 1;
      return makeMockJsonResponse(200, { answers: {} });
    },
  });
  const unconfiguredAudit = await runTwoLayerVisualAudit({
    geometryAudit: cleanGeometryAudit,
    goal: '실반영 요약 점검',
    evidenceItems: ['단위 테스트 전원 통과'],
    decisionClient: unconfiguredClient,
  });
  assert.equal(unconfiguredFetches, 0, 'Missing key must make 0 outbound requests');
  assert.equal(unconfiguredAudit.ok, false);
  assert.equal(unconfiguredAudit.pass, false);
  assert.equal(unconfiguredAudit.status, 'decision_unavailable');
  assert.equal(unconfiguredAudit.decisionError.code, 'not_configured');
  assert.equal(unconfiguredAudit.decisionError.retryable, false);

  // 5d. Negative control: HTTP 400 API_KEY_INVALID -> invalid_key, retryable: false, zero key leak
  const badKeyClient = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => syntheticGeminiKey,
    fetchImpl: async () => makeMockJsonResponse(400, {
      error: {
        code: 400,
        status: 'INVALID_ARGUMENT',
        message: `API key not valid: ${syntheticGeminiKey}`,
        details: [{ reason: 'API_KEY_INVALID' }],
      },
    }),
  });
  const badKeyAudit = await runTwoLayerVisualAudit({
    geometryAudit: cleanGeometryAudit,
    goal: '실반영 요약 점검',
    evidenceItems: ['단위 테스트 전원 통과'],
    decisionClient: badKeyClient,
  });
  assert.equal(badKeyAudit.ok, false);
  assert.equal(badKeyAudit.pass, false);
  assert.equal(badKeyAudit.status, 'decision_unavailable');
  assert.equal(badKeyAudit.decisionError.code, 'invalid_key');
  assert.equal(badKeyAudit.decisionError.retryable, false);
  assert.equal(JSON.stringify(badKeyAudit).includes(syntheticGeminiKey), false);

  // 5e. Negative control: 200 with prompt_feedback.block_reason (empty answers) -> honest P7 decision_unavailable
  const blockedPromptClient = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => syntheticGeminiKey,
    fetchImpl: async () => makeMockJsonResponse(200, {
      prompt_feedback: { block_reason: 'safety' },
      usage: { total_input_tokens: 120, total_output_tokens: 0, total_tokens: 120 },
    }),
  });
  const blockedAudit = await runTwoLayerVisualAudit({
    geometryAudit: cleanGeometryAudit,
    goal: '실반영 요약 점검',
    evidenceItems: ['단위 테스트 전원 통과'],
    decisionClient: blockedPromptClient,
  });
  assert.equal(blockedAudit.ok, false);
  assert.equal(blockedAudit.pass, false);
  assert.equal(blockedAudit.status, 'decision_unavailable');
  assert.equal(blockedAudit.decisionError.code, 'invalid_request');
  assert.equal(blockedAudit.decisionError.retryable, false);
  assert.equal(JSON.stringify(blockedAudit).includes(syntheticGeminiKey), false);
});
