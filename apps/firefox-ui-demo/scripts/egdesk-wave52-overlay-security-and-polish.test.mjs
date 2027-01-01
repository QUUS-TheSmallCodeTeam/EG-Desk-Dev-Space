/**
 * egdesk-wave52-overlay-security-and-polish.test.mjs
 *
 * Wave 52 Overlay — Comprehensive Red->Green regression suite for Blind Audit Findings:
 *   - #W52-1 & #W52-3 (Overlay RPC side):
 *       * audit_visual always returns active boardId, fails closed BOARD_NOT_PERMITTED when
 *         outside payload.vpcAllowedBoardIds, and excludes opaque/auth-opaque/private-DM/login-URL
 *         cards from auditedCardIds, geometryAudit, and topographySummary when payload.vpcMode===true.
 *       * Mutating RPC handlers (arrange, connect, annotate, choreograph) verify live active boardId
 *         against payload.vpcAllowedBoardIds BEFORE mutating canvas (fail-closed BOARD_NOT_PERMITTED)
 *         and include boardId in success responses.
 *   - #W52-2: Dedicated VPC chat sibling container #egd-hud-vpc-body inside #egd-hud isolated from
 *       #egd-hud-body (survives body.textContent = ''), bare-VM fallback preserved, and ALL 3 'chat'
 *       branches of toggleHUD (cached DRAWER-REUSE, fresh mountCodexHUD, offline !state.codexBridge)
 *       call state.vpcHost.chatView?.syncDrawer?.().
 *   - #W52-8: VPC Chat & Manager concurrency races (sendMessage stale host guard, handleSubmit
 *       in-flight double-submit lock + immediate clear + guarded draft restore, openSource monotonic
 *       seq guard, Manager actions calling syncFromBridge({ includeArchived: true })).
 *   - #W52-9: Fullscreen zoom snap & animateToTargets apply() exception recovery for
 *       syncCameraMotionFrostedBackdrop(false) and flushDeferredAttentionNotice().
 *   - #W52-10 + #VIS-W51-1 + #VIS-W51-2: VPC Manager Tab/Shift+Tab focus trap, ⌘K previousFocus
 *       triggerEl handoff (never refocuses .egd-rail-search-input), create tab preservation across
 *       in-flight/direct refreshManager(), initial focus on interactive control inside dialog +
 *       .egd-vpc-manager-panel:focus-visible CSS, and .egd-vpc-manager-select max-width: 240px.
 *   - #W52-11: buildVisualAuditRepairSuggestions includes non-endpoint connectorPills in blockers
 *       (no {dx:0,dy:0} or distant teleport), and runWidgetPostPlacementSelfAudit clamps only the
 *       expanding axis without ever shrinking an already-wide/tall card.
 *   - #W52-12: assignFlowDiagramRows restricts serpentine folding to linear 5+ rank chains
 *       (maxRankWidth === 1) while preserving layered rank rows for branching 5+ rank graphs;
 *       EGDeskEntityFrames clears measuredFrameSizes on destroy() and deletes frame entry on LOD change.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as RailSearchView from '../overlay/resources/EGDeskRailSearchView.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import * as VisualAudit from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const SURFACE_JS = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const SURFACE_CSS = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');

function extractFunctionSlice(src, signature) {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, `Could not locate ${signature}`);
  const headerLineEnd = src.indexOf('\n', start);
  const braceStart = src.lastIndexOf('{', headerLineEnd);
  assert.ok(braceStart > start, `Could not locate opening brace for ${signature}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inRegex = false;
  let inRegexClass = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  let lastNonWs = '{';
  for (let i = braceStart; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; i += 1; } continue; }
    if (escaped) { escaped = false; continue; }
    if (inRegex) {
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '[') { inRegexClass = true; continue; }
      if (ch === ']') { inRegexClass = false; continue; }
      if (!inRegexClass && ch === '/') { inRegex = false; lastNonWs = '/'; continue; }
      continue;
    }
    if (inSingle || inDouble || inTemplate) {
      if (ch === '\\') { escaped = true; continue; }
      if (inSingle && ch === "'") { inSingle = false; lastNonWs = "'"; }
      else if (inDouble && ch === '"') { inDouble = false; lastNonWs = '"'; }
      else if (inTemplate && ch === '`') { inTemplate = false; lastNonWs = '`'; }
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === '/' && '(=,:;[!&|?{};\n'.includes(lastNonWs)) { inRegex = true; inRegexClass = false; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
    if (!/\s/.test(ch)) lastNonWs = ch;
  }
  throw new Error(`Unclosed function block for ${signature}`);
}

function createStrictMockDom() {
  let activeElement = null;
  const windowListeners = new Map();
  const docListeners = new Map();

  function matchesSimpleSelector(node, sel) {
    const s = sel.trim();
    if (!s) return false;
    if (s.startsWith('#')) return node.id === s.slice(1);
    const attrMatch = s.match(/^([.a-zA-Z0-9_-]*)\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const [, base, attrName, attrVal] = attrMatch;
      if (base && !matchesSimpleSelector(node, base)) return false;
      const actual = node.getAttribute(attrName);
      if (attrVal === undefined) return actual !== null;
      return actual === attrVal;
    }
    if (s.startsWith('.')) {
      const classes = s.split('.').filter(Boolean);
      return classes.every((c) => node.classList.contains(c));
    }
    if (s.includes('.')) {
      const [tagPart, ...classes] = s.split('.');
      if (tagPart && node.localName !== tagPart.toLowerCase()) return false;
      return classes.every((c) => node.classList.contains(c));
    }
    return node.localName === s.toLowerCase();
  }

  function matchesSelector(node, selector) {
    const parts = selector.split(',').map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      // Handle direct child combinator '>' simply
      if (part.includes('>')) {
        const segs = part.split('>').map((x) => x.trim()).filter(Boolean);
        if (segs.length === 2) {
          if (matchesSimpleSelector(node, segs[1]) && node.parentNode && matchesSimpleSelector(node.parentNode, segs[0])) {
            return true;
          }
          continue;
        }
      }
      const tokens = part.split(/\s+/).filter(Boolean);
      if (tokens.length === 1) {
        if (matchesSimpleSelector(node, tokens[0])) return true;
      } else if (tokens.length >= 2) {
        if (!matchesSimpleSelector(node, tokens[tokens.length - 1])) continue;
        let cur = node.parentNode;
        let idx = tokens.length - 2;
        while (cur && idx >= 0) {
          if (matchesSimpleSelector(cur, tokens[idx])) idx -= 1;
          cur = cur.parentNode;
        }
        if (idx < 0) return true;
      }
    }
    return false;
  }

  function createElement(tag) {
    const localName = String(tag || 'div').toLowerCase();
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const dataset = {};
    let text = '';

    const classSet = () => new Set(String(node.className || '').split(/\s+/).filter(Boolean));

    const node = {
      nodeType: 1,
      localName,
      tagName: localName.toUpperCase(),
      id: '',
      className: '',
      type: localName === 'button' ? 'submit' : '',
      name: '',
      value: '',
      placeholder: '',
      rows: 1,
      checked: false,
      disabled: false,
      readOnly: false,
      required: false,
      hidden: false,
      selected: false,
      style: {},
      dataset,
      children,
      parentNode: null,
      get parentElement() { return node.parentNode; },
      ownerDocument: null,
      get nextSibling() {
        if (!node.parentNode) return null;
        const idx = node.parentNode.children.indexOf(node);
        return idx >= 0 ? (node.parentNode.children[idx + 1] || null) : null;
      },
      get isConnected() {
        let cur = node;
        while (cur) {
          if (cur === doc.documentElement || cur === doc.body) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      get firstChild() { return children[0] || null; },
      get textContent() {
        if (children.length === 0) return text;
        return children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
        text = String(v ?? '');
      },
      classList: {
        contains(c) { return classSet().has(c); },
        add(...cs) {
          const s = classSet();
          for (const c of cs) if (c) s.add(c);
          node.className = Array.from(s).join(' ');
        },
        remove(...cs) {
          const s = classSet();
          for (const c of cs) s.delete(c);
          node.className = Array.from(s).join(' ');
        },
        toggle(c, force) {
          const s = classSet();
          const has = s.has(c);
          const next = force !== undefined ? Boolean(force) : !has;
          if (next) s.add(c); else s.delete(c);
          node.className = Array.from(s).join(' ');
          return next;
        },
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'id') node.id = val;
        if (key === 'class') node.className = val;
        if (key === 'type') node.type = val;
        if (key === 'name') node.name = val;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          dataset[camel] = val;
        }
      },
      getAttribute(k) {
        const key = String(k);
        if (key === 'id' && node.id) return node.id;
        if (key === 'class' && node.className) return node.className;
        if (key === 'name' && node.name) return node.name;
        if (key === 'type' && node.type) return node.type;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          if (Object.hasOwn(dataset, camel)) return String(dataset[camel]);
        }
        return attrs.has(key) ? attrs.get(key) : null;
      },
      removeAttribute(k) {
        const key = String(k);
        attrs.delete(key);
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete dataset[camel];
        }
      },
      appendChild(ch) {
        if (ch.parentNode && typeof ch.remove === 'function') ch.remove();
        ch.parentNode = node;
        children.push(ch);
        return ch;
      },
      insertBefore(ch, ref) {
        if (ch.parentNode && typeof ch.remove === 'function') ch.remove();
        ch.parentNode = node;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, ch);
        else children.push(ch);
        return ch;
      },
      removeChild(ch) {
        const i = children.indexOf(ch);
        if (i >= 0) {
          children.splice(i, 1);
          ch.parentNode = null;
        }
        return ch;
      },
      replaceChildren(...next) {
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
        text = '';
        for (const ch of next) if (ch) node.appendChild(ch);
      },
      remove() {
        if (!node.parentNode) return;
        node.parentNode.removeChild(node);
      },
      replaceWith(next) {
        if (!node.parentNode) return;
        const p = node.parentNode;
        const i = p.children.indexOf(node);
        if (i >= 0) {
          next.parentNode = p;
          p.children.splice(i, 1, next);
          node.parentNode = null;
        }
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      closest(sel) {
        let cur = node;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      dispatchEvent(ev) {
        const eventObj = ev && typeof ev === 'object' ? ev : { type: String(ev) };
        if (!eventObj.target) eventObj.target = node;
        if (typeof eventObj.preventDefault !== 'function') {
          eventObj.defaultPrevented = false;
          eventObj.preventDefault = () => { eventObj.defaultPrevented = true; };
        }
        if (typeof eventObj.stopPropagation !== 'function') {
          eventObj._stopped = false;
          eventObj.stopPropagation = () => { eventObj._stopped = true; };
        }
        let cur = node;
        while (cur) {
          eventObj.currentTarget = cur;
          if (eventObj.type === 'click' && typeof cur.onclick === 'function') cur.onclick(eventObj);
          const handlers = cur._listeners?.get(eventObj.type) || [];
          for (const h of [...handlers]) h(eventObj);
          if (eventObj._stopped || !eventObj.bubbles) break;
          cur = cur.parentNode;
        }
        if (eventObj.bubbles && !eventObj._stopped) {
          doc.dispatchEvent(eventObj);
          if (!eventObj._stopped) win.dispatchEvent(eventObj);
        }
        return !eventObj.defaultPrevented;
      },
      click() {
        if (node.disabled) return;
        node.dispatchEvent({ type: 'click', bubbles: true, target: node });
        if (node.localName === 'button' && node.type === 'submit') {
          let cur = node.parentNode;
          while (cur && cur.localName !== 'form') cur = cur.parentNode;
          if (cur) cur.dispatchEvent({ type: 'submit', bubbles: true, target: cur });
        }
      },
      focus() { activeElement = node; },
      blur() { if (activeElement === node) activeElement = doc.body; },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = (parent) => {
          for (const c of parent.children || []) {
            if (matchesSelector(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      getBoundingClientRect() {
        const x = Number.parseFloat(node.style.left) || 0;
        const y = Number.parseFloat(node.style.top) || 0;
        const w = Number.parseFloat(node.style.width) || 0;
        const h = Number.parseFloat(node.style.height) || 0;
        return { left: x, top: y, right: x + w, bottom: y + h, width: w, height: h };
      },
      _listeners: listeners,
    };
    node.ownerDocument = doc;
    return node;
  }

  const doc = {
    documentElement: null,
    body: null,
    get activeElement() { return activeElement; },
    set activeElement(v) { activeElement = v; },
    createElement,
    getElementById(id) { return doc.documentElement.querySelector(`#${id}`); },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchEvent(ev) {
      for (const h of [...(docListeners.get(ev.type) || [])]) h(ev);
      return !ev.defaultPrevented;
    },
  };
  doc.documentElement = createElement('html');
  doc.body = createElement('body');
  doc.documentElement.appendChild(doc.body);
  activeElement = doc.body;

  const win = {
    document: doc,
    innerWidth: 1440,
    innerHeight: 900,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', fontSize: '13px' }),
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = windowListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchEvent(ev) {
      for (const h of [...(windowListeners.get(ev.type) || [])]) h(ev);
      return !ev.defaultPrevented;
    },
  };
  return { doc, win };
}

class MockCustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail;
    this.bubbles = Boolean(init.bubbles);
    this.defaultPrevented = false;
    this._stopped = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopPropagationCalled = true; this._stopped = true; }
}

function buildVpcOverlayRuntime({ doc, win, deskBridgeFetchJsonImpl = null, toggleHudSpy = null, stateExtra = {} } = {}) {
  const startMarker = '  // Calm Virtual PC host state & P15 provenance helper';
  const endMarker = '  async function syncVisualBriefFromBridge';
  const start = SURFACE_JS.indexOf(startMarker);
  const end = SURFACE_JS.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'state.vpcHost IIFE markers must exist');
  const vpcBlock = SURFACE_JS.slice(start, end);

  const state = { hudOpen: false, hudApp: null, agenda: { activeAgendaId: 'board-alpha' }, ...stateExtra };
  const ctx = {
    state,
    document: doc,
    window: win,
    CustomEvent: MockCustomEvent,
    sanitizeInspectText: (s) => TextSanitizer.redactLocalPathsInSnippet(TextSanitizer.redactSensitiveText(String(s || ''))),
    ...(deskBridgeFetchJsonImpl ? { deskBridgeFetchJson: deskBridgeFetchJsonImpl } : {}),
    ...(toggleHudSpy ? { toggleHUD: toggleHudSpy } : {}),
  };
  vm.runInNewContext(vpcBlock, ctx);
  return { state, vpcHost: state.vpcHost };
}

function buildDeskToolsRuntime({ activeAgendaId = 'board-alpha', customAudit = null } = {}) {
  const { doc, win } = createStrictMockDom();
  const canvasLayer = doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  doc.body.appendChild(canvasLayer);

  const mutations = {
    moved: [],
    spawnedMemos: [],
    spawnedWidgets: [],
    connectorsAdded: [],
    storylinesRegistered: [],
  };

  const state = {
    zoom: 1,
    pan: { x: 0, y: 0 },
    activeEntityId: null,
    agenda: activeAgendaId ? { activeAgendaId } : {},
    entityFrames: {
      listFrames: () => [],
      serialize: () => ({ frames: [] }),
    },
    canvasConnectors: {
      list: () => [],
      serialize: () => [],
      syncAll: () => {},
      add: (c) => { mutations.connectorsAdded.push(c); return { ok: true, connector: { id: 'conn-1', ...c } }; },
      remove: () => true,
      update: () => ({ ok: true, connector: {} }),
    },
    spatialStoryline: {
      isRegistered: () => false,
      register: (spec) => { mutations.storylinesRegistered.push(spec); return { ok: true, storyline: { id: 'st-1', ...spec }, entryChipLabel: '안내' }; },
    },
    recordAtomicUndoGroup: (id) => ({ undoGroupId: id }),
  };

  const sliceNames = [
    '  function isDeskCanvasCard(',
    '  function sanitizeInspectText(',
    '  function collectLiveDeskTopographyState(',
    '  function compactTopographySnapshot(',
    '  function buildLiveDeskInspectSnapshot(',
    '  function deskSurfaceObstruction(',
    '  function executeDeskToolCommand(',
    '  async function handleDeskCommandBridgeEvent(',
  ];
  const combined = sliceNames.map((sig) => extractFunctionSlice(SURFACE_JS, sig)).join('\n\n');

  const ctx = {
    document: doc,
    window: win,
    state,
    CanvasLayout,
    VisualAudit: customAudit || VisualAudit,
    VisualWidgets,
    TextSanitizer,
    URL,
    CSS: { escape: (s) => String(s) },
    cloneJson: (v) => JSON.parse(JSON.stringify(v ?? null)),
    isCardFullscreen: () => false,
    markAgendaDirty: () => {},
    refreshDeskMinimap: () => {},
    cardKindForPersistence: (card) => {
      if (card.classList.contains('egd-widget-card')) return 'widget';
      if (card.classList.contains('egd-browser-card')) return 'browser';
      if (card.classList.contains('egd-chat-card')) return 'chat';
      return 'memo';
    },
    persistentEntityGeometry: (card) => ({
      x: Number.parseFloat(card.style.left) || 0,
      y: Number.parseFloat(card.style.top) || 0,
      width: Number.parseFloat(card.style.width) || 400,
      height: Number.parseFloat(card.style.height) || 260,
    }),
    applyPersistentEntityGeometry: (card, geom) => {
      mutations.moved.push({ id: card.id, geom: { ...geom } });
      if (Number.isFinite(geom.x)) card.style.left = `${geom.x}px`;
      if (Number.isFinite(geom.y)) card.style.top = `${geom.y}px`;
      if (Number.isFinite(geom.width)) card.style.width = `${geom.width}px`;
      if (Number.isFinite(geom.height)) card.style.height = `${geom.height}px`;
    },
    spawnMemoCard: ({ text, point }) => {
      const m = doc.createElement('div');
      m.id = `memo-${mutations.spawnedMemos.length + 1}`;
      m.className = 'egd-canvas-card egd-memo-card';
      m.style.left = `${point?.x ?? 120}px`;
      m.style.top = `${point?.y ?? 120}px`;
      m.style.width = '280px';
      m.style.height = '180px';
      canvasLayer.appendChild(m);
      mutations.spawnedMemos.push({ id: m.id, text });
      return m;
    },
    spawnVisualWidgetCard: ({ id, spec, geometry }) => {
      const w = doc.createElement('div');
      w.id = id || `wgt-${mutations.spawnedWidgets.length + 1}`;
      w.className = 'egd-canvas-card egd-widget-card';
      w.style.left = `${geometry?.x ?? 180}px`;
      w.style.top = `${geometry?.y ?? 140}px`;
      w.style.width = `${geometry?.width ?? 460}px`;
      w.style.height = `${geometry?.height ?? 320}px`;
      w._widgetRecord = spec;
      const bodyEl = doc.createElement('div');
      bodyEl.className = 'egd-widget-card-body';
      bodyEl.clientHeight = 200;
      bodyEl.scrollHeight = 200;
      w.appendChild(bodyEl);
      canvasLayer.appendChild(w);
      mutations.spawnedWidgets.push(w);
      return w;
    },
    safeViewportRect: () => ({ left: 0, top: 44, right: 1440, bottom: 900, width: 1440, height: 856 }),
    CanvasConnectors: { validateAgentConnectorSpec: (s) => ({ ok: true, connector: s }) },
  };
  vm.runInNewContext(`${combined}\nthis.api = { executeDeskToolCommand, handleDeskCommandBridgeEvent };`, ctx);
  return { doc, win, canvasLayer, state, mutations, execute: ctx.api.executeDeskToolCommand, handleBridgeEvent: ctx.api.handleDeskCommandBridgeEvent };
}

// ============================================================================
// 1. #W52-1 & #W52-3: Overlay RPC boardId enforcement + vpcMode opaque exclusion
// ============================================================================

test('#W52-1 & #W52-3: audit_visual & mutating RPCs enforce vpcAllowedBoardIds, include boardId, and strip opaque/auth/private-DM cards in vpcMode', async () => {
  const rt = buildDeskToolsRuntime({ activeAgendaId: 'board-alpha' });
  const { doc, canvasLayer, mutations } = rt;

  const addCard = (id, { x, y, width = 360, height = 220, cls = 'egd-canvas-card egd-widget-card', title = id, extra = {} } = {}) => {
    const c = doc.createElement('div');
    c.id = id;
    c.className = cls;
    c.style.left = `${x}px`;
    c.style.top = `${y}px`;
    c.style.width = `${width}px`;
    c.style.height = `${height}px`;
    const t = doc.createElement('div');
    t.className = 'egd-widget-card-title';
    t.textContent = title;
    t.style.left = `${x + 12}px`;
    t.style.top = `${y + 12}px`;
    t.style.width = '180px';
    t.style.height = '22px';
    c.appendChild(t);
    Object.assign(c, extra);
    if (extra.dataset) Object.assign(c.dataset, extra.dataset);
    canvasLayer.appendChild(c);
    return c;
  };

  addCard('card-public-1', { x: 80, y: 80, title: '공개 분석 위젯' });
  addCard('card-opaque-ds', { x: 520, y: 80, title: '시크릿 데이터셋', extra: { dataset: { egdOpaque: '1' } } });
  addCard('card-opaque-prop', { x: 960, y: 80, title: '인증 오페이크', extra: { authOpaque: true } });
  addCard('card-private-dm', { x: 80, y: 380, title: '개인 DM 카드', extra: { privateDm: true } });
  addCard('card-auth-url', {
    x: 520,
    y: 380,
    cls: 'egd-canvas-card egd-browser-card',
    title: 'Claude Sign-in',
    extra: { url: 'https://claude.ai/login' },
  });
  addCard('card-login-url', {
    x: 960,
    y: 380,
    cls: 'egd-canvas-card egd-browser-card',
    title: 'Account Login',
    extra: { _sourceRef: { uri: 'https://accounts.google.com/signin/v2' } },
  });

  // (a) audit_visual ALWAYS includes active boardId even in non-VPC mode
  const ownerAudit = rt.execute('audit_visual', { cardId: 'card-public-1' });
  assert.equal(ownerAudit.ok, true);
  assert.equal(ownerAudit.result.boardId, 'board-alpha', 'audit_visual must always return active boardId');

  // (b) audit_visual with mismatched vpcAllowedBoardIds fails closed BOARD_NOT_PERMITTED
  const deniedAudit = rt.execute('audit_visual', {
    vpcMode: true,
    vpcAllowedBoardIds: ['board-beta'],
  });
  assert.equal(deniedAudit.ok, false);
  assert.equal(deniedAudit.code, 'BOARD_NOT_PERMITTED');
  assert.equal(deniedAudit.boardId, 'board-alpha');

  // (c) handleDeskCommandBridgeEvent forwards code & boardId over /v1/desk/respond
  const sentPayloads = [];
  const bridgeOk = await rt.handleBridgeEvent(
    { type: 'desk.command', requestId: 'req-w52-deny', op: 'audit_visual', payload: { vpcMode: true, vpcAllowedBoardIds: ['board-beta'] } },
    async (_path, opts) => { sentPayloads.push(JSON.parse(opts.body)); return { ok: true }; },
  );
  assert.equal(bridgeOk, false);
  assert.equal(sentPayloads[0].code, 'BOARD_NOT_PERMITTED');
  assert.equal(sentPayloads[0].boardId, 'board-alpha');

  // (d) audit_visual in vpcMode=true excludes ALL opaque/auth-opaque/private-DM/login-URL cards!
  const vpcAudit = rt.execute('audit_visual', {
    vpcMode: true,
    vpcAllowedBoardIds: ['board-alpha'],
  });
  assert.equal(vpcAudit.ok, true);
  assert.equal(vpcAudit.result.boardId, 'board-alpha');
  assert.deepEqual(Array.from(vpcAudit.result.auditedCardIds), ['card-public-1'], 'vpcMode must exclude all opaque/auth/private-DM cards from auditedCardIds');
  assert.equal(vpcAudit.result.topographySummary.cardCount, 1, 'topographySummary.cardCount must exclude opaque/private cards');
  for (const forbidden of ['card-opaque-ds', 'card-opaque-prop', 'card-private-dm', 'card-auth-url', 'card-login-url']) {
    const serialized = JSON.stringify(vpcAudit.result);
    assert.equal(serialized.includes(forbidden), false, `vpcMode audit_visual must never leak ${forbidden}`);
  }

  // (e) Explicitly targeting an opaque card in vpcMode=true fails closed
  const explicitOpaque = rt.execute('audit_visual', {
    cardId: 'card-opaque-ds',
    vpcMode: true,
    vpcAllowedBoardIds: ['board-alpha'],
  });
  assert.equal(explicitOpaque.ok, false, 'explicit opaque cardId must be denied in vpcMode');

  const explicitAuthUrl = rt.execute('audit_visual', {
    cardId: 'card-auth-url',
    vpcMode: true,
    vpcAllowedBoardIds: ['board-alpha'],
  });
  assert.equal(explicitAuthUrl.ok, false, 'explicit auth-opaque URL cardId must be denied in vpcMode');

  // (f) Mutating RPCs (arrange, connect, annotate, choreograph): fail closed BEFORE mutating when boardId mismatches
  const beforeMoves = mutations.moved.length;
  const beforeMemos = mutations.spawnedMemos.length;
  const beforeConns = mutations.connectorsAdded.length;
  const beforeStories = mutations.storylinesRegistered.length;

  const denyArrange = rt.execute('arrange', {
    vpcAllowedBoardIds: ['board-beta'],
    placements: [{ cardId: 'card-public-1', x: 300, y: 300 }],
  });
  assert.equal(denyArrange.ok, false);
  assert.equal(denyArrange.code, 'BOARD_NOT_PERMITTED');
  assert.equal(denyArrange.boardId, 'board-alpha');
  assert.equal(mutations.moved.length, beforeMoves, 'arrange must NOT mutate canvas when denied');

  const denyConnect = rt.execute('connect', {
    vpcAllowedBoardIds: ['board-beta'],
    from: 'card-public-1',
    to: 'card-public-1',
  });
  assert.equal(denyConnect.ok, false);
  assert.equal(denyConnect.code, 'BOARD_NOT_PERMITTED');
  assert.equal(denyConnect.boardId, 'board-alpha');
  assert.equal(mutations.connectorsAdded.length, beforeConns, 'connect must NOT mutate canvas when denied');

  const denyAnnotate = rt.execute('annotate', {
    vpcAllowedBoardIds: ['board-beta'],
    kind: 'memo',
    text: 'should not spawn',
  });
  assert.equal(denyAnnotate.ok, false);
  assert.equal(denyAnnotate.code, 'BOARD_NOT_PERMITTED');
  assert.equal(denyAnnotate.boardId, 'board-alpha');
  assert.equal(mutations.spawnedMemos.length, beforeMemos, 'annotate must NOT spawn cards when denied');

  const denyChoreograph = rt.execute('choreograph', {
    vpcAllowedBoardIds: ['board-beta'],
    title: 'Blocked story',
    steps: [],
  });
  assert.equal(denyChoreograph.ok, false);
  assert.equal(denyChoreograph.code, 'BOARD_NOT_PERMITTED');
  assert.equal(denyChoreograph.boardId, 'board-alpha');
  assert.equal(mutations.storylinesRegistered.length, beforeStories, 'choreograph must NOT register storyline when denied');

  // (g) Mutating RPCs when boardId IS permitted succeed and include result.boardId
  const okArrange = rt.execute('arrange', {
    vpcAllowedBoardIds: ['board-alpha'],
    placements: [{ cardId: 'card-public-1', x: 140, y: 120 }],
  });
  assert.equal(okArrange.ok, true);
  assert.equal(okArrange.result.boardId, 'board-alpha');

  const okConnect = rt.execute('connect', {
    vpcAllowedBoardIds: ['board-alpha'],
    from: 'card-public-1',
    to: 'card-public-1',
  });
  assert.equal(okConnect.ok, true);
  assert.equal(okConnect.result.boardId, 'board-alpha');

  const okAnnotate = rt.execute('annotate', {
    vpcAllowedBoardIds: ['board-alpha'],
    kind: 'memo',
    text: 'permitted memo',
  });
  assert.equal(okAnnotate.ok, true);
  assert.equal(okAnnotate.result.boardId, 'board-alpha');

  const okChoreograph = rt.execute('choreograph', {
    vpcAllowedBoardIds: ['board-alpha'],
    title: 'Allowed story',
    steps: [],
  });
  assert.equal(okChoreograph.ok, true);
  assert.equal(okChoreograph.result.boardId, 'board-alpha');
});

// ============================================================================
// 2. #W52-2: Dedicated #egd-hud-vpc-body sibling container + ALL toggleHUD branches
// ============================================================================

test('#W52-2: VPC chat mounts in dedicated sibling #egd-hud-vpc-body (surviving #egd-hud-body.textContent=""), and ALL 3 toggleHUD chat branches call syncDrawer', async () => {
  const { doc, win } = createStrictMockDom();
  const hud = doc.createElement('div');
  hud.id = 'egd-hud';
  const hudBody = doc.createElement('div');
  hudBody.id = 'egd-hud-body';
  hudBody.className = 'egd-hud-body';
  const ownerChat = doc.createElement('div');
  ownerChat.className = 'egd-codex-chat-main';
  ownerChat.textContent = '소유자 대화';
  hudBody.appendChild(ownerChat);
  hud.appendChild(hudBody);
  doc.body.appendChild(hud);

  const mockFetch = async (endpoint) => {
    if (endpoint.includes('/threads')) return { ok: true, status: 'active', threads: [] };
    return { ok: true, sessions: [{ vpcId: 'vpc:sib-1', label: '형제 컨테이너 VPC', status: 'active' }] };
  };
  const rt = buildVpcOverlayRuntime({ doc, win, deskBridgeFetchJsonImpl: mockFetch });
  await rt.vpcHost.syncFromBridge();

  // Switch to VPC host -> dedicated sibling #egd-hud-vpc-body created right after #egd-hud-body!
  rt.vpcHost.setActiveHost('vpc:sib-1');
  await new Promise((r) => setTimeout(r, 20));

  const vpcBody = doc.getElementById('egd-hud-vpc-body');
  assert.ok(vpcBody, '#egd-hud-vpc-body sibling container must be created inside #egd-hud');
  assert.equal(vpcBody.parentNode, hud, '#egd-hud-vpc-body must be a direct child of #egd-hud');
  assert.equal(hudBody.nextSibling, vpcBody, '#egd-hud-vpc-body must sit right after #egd-hud-body');
  assert.equal(hudBody.hidden, true, '#egd-hud-body must be hidden while VPC host is active');
  assert.equal(vpcBody.hidden, false, '#egd-hud-vpc-body must be visible while VPC host is active');
  assert.ok(vpcBody.querySelector('.egd-vpc-chat-overlay'), '.egd-vpc-chat-overlay must live inside #egd-hud-vpc-body');
  assert.equal(hudBody.querySelector('.egd-vpc-chat-overlay'), null, '.egd-vpc-chat-overlay must NOT be appended inside #egd-hud-body');

  // Simulate mountCodexHUD wiping #egd-hud-body via textContent = ''
  hudBody.textContent = '';
  assert.ok(vpcBody.querySelector('.egd-vpc-chat-overlay'), '.egd-vpc-chat-overlay in #egd-hud-vpc-body must survive hudBody.textContent = ""');
  assert.equal(rt.vpcHost.chatView.isMounted(), true);

  // Switch back to pc:owner -> vpcBody hidden, hudBody visible
  rt.vpcHost.setActiveHost('pc:owner');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(vpcBody.hidden, true, '#egd-hud-vpc-body must be hidden on pc:owner');
  assert.equal(hudBody.hidden, false, '#egd-hud-body must be visible on pc:owner');
  assert.equal(vpcBody.querySelector('.egd-vpc-chat-overlay'), null);

  // Verify ALL 3 'chat' branches of toggleHUD call state.vpcHost.chatView?.syncDrawer?.()
  const toggleSrc = extractFunctionSlice(SURFACE_JS, '  function toggleHUD(');
  for (const mode of ['cached-reuse', 'fresh-mount', 'offline-no-bridge']) {
    let syncCalls = 0;
    const tBody = {
      textContent: '',
      _drawerBridge: null,
      _drawerResume() {},
      _drawerPause() {},
      _drawerInvalidate() {},
      _codexCleanup() {},
      appendChild() {},
    };
    const tHud = {
      dataset: {},
      classList: { add() {}, remove() {}, contains: () => false },
      querySelector: () => ({ textContent: '' }),
    };
    const codexBridge = mode === 'offline-no-bridge' ? null : { openHudHome() {} };
    if (mode === 'cached-reuse') tBody._drawerBridge = codexBridge;
    const tState = {
      hudOpen: false,
      hudApp: null,
      codex: { hudView: 'list' },
      codexBridge,
      vpcHost: {
        OWNER_HOST_ID: 'pc:owner',
        getActiveHost: () => 'vpc:sib-1',
        chatView: { syncDrawer: () => { syncCalls += 1; } },
      },
    };
    const tCtx = {
      state: tState,
      document: { getElementById: (id) => (id === 'egd-hud' ? tHud : (id === 'egd-hud-body' ? tBody : null)) },
      revealPresentationHiddenHud: () => false,
      drawerReuseOn: () => mode === 'cached-reuse',
      syncHudViewportFit: () => {},
      syncMaximizeHudAfterToggle: () => {},
      getCodexThreadById: () => null,
      mountCodexHUD: () => {},
      el: (_t, _a, ...ch) => ({ ch }),
    };
    const toggleFn = vm.runInNewContext(`${toggleSrc}\ntoggleHUD`, tCtx);
    toggleFn('chat', '대화');
    assert.equal(syncCalls, 1, `toggleHUD('chat') branch "${mode}" must call state.vpcHost.chatView.syncDrawer()`);
  }
});

// ============================================================================
// 3. #W52-8: VPC Chat & Manager Concurrency Races
// ============================================================================

test('#W52-8: sendMessage stale-host guard, handleSubmit double-submit lock & guarded draft restore, openSource seq guard, and Manager includeArchived sync', async () => {
  const { doc, win } = createStrictMockDom();
  const rail = doc.createElement('div');
  rail.id = 'egd-desk-rail';
  const railLeft = doc.createElement('div');
  railLeft.className = 'egd-rail-left';
  rail.appendChild(railLeft);
  doc.body.appendChild(rail);

  const hud = doc.createElement('div');
  hud.id = 'egd-hud';
  const hudBody = doc.createElement('div');
  hudBody.id = 'egd-hud-body';
  hud.appendChild(hudBody);
  doc.body.appendChild(hud);

  const resolvers = [];
  const fetchCalls = [];
  let postMode = 'defer';
  let slowOpenSourceGate = null;

  const mockFetch = async (endpoint, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    fetchCalls.push({ method, endpoint, body: opts.body || null });
    if (endpoint.startsWith('/v1/vpc/sessions') && method === 'GET' && !endpoint.includes('/threads') && !endpoint.includes('/receipts')) {
      if (slowOpenSourceGate) {
        const p = slowOpenSourceGate;
        slowOpenSourceGate = null;
        await p;
      }
      return {
        ok: true,
        sessions: [
          { vpcId: 'vpc:alpha', label: '알파', status: 'active' },
          { vpcId: 'vpc:beta', label: '베타', status: 'active' },
          { vpcId: 'vpc:arch-keep', label: '보관함', status: 'archived' },
        ],
      };
    }
    if (endpoint.includes('/threads') && !endpoint.includes('/history')) {
      return { ok: true, status: 'active', threads: [] };
    }
    if (endpoint.includes('/chat/messages') && method === 'POST') {
      if (postMode === 'defer') {
        return await new Promise((resolve) => { resolvers.push(resolve); });
      }
      if (postMode === 'fail') {
        return { ok: false, status: 500, error: 'bridge-write-failed' };
      }
      return { ok: true, threadId: 'thr-new-1', messageId: 'm-1' };
    }
    if (endpoint.endsWith('/revoke') || endpoint.endsWith('/archive') || endpoint.endsWith('/lease') || endpoint.endsWith('/purge')) {
      return { ok: true };
    }
    if (endpoint === '/v1/vpc/sessions' && method === 'POST') {
      return { ok: true, session: { vpcId: 'vpc:created-1', label: '생성됨', status: 'active' } };
    }
    return { ok: true, receipts: [] };
  };

  const rt = buildVpcOverlayRuntime({ doc, win, deskBridgeFetchJsonImpl: mockFetch });
  await rt.vpcHost.syncFromBridge({ includeArchived: true });

  // (a) sendMessage stale-host guard: switch vpc:alpha -> vpc:beta while POST is in flight
  rt.vpcHost.setActiveHost('vpc:alpha');
  await new Promise((r) => setTimeout(r, 20));
  fetchCalls.length = 0;
  const inflightSend = rt.vpcHost.chatView.sendMessage('alpha message', { vpcId: 'vpc:alpha' });
  await new Promise((r) => setTimeout(r, 10));
  rt.vpcHost.setActiveHost('vpc:beta');
  await new Promise((r) => setTimeout(r, 20));
  const threadsCallsBeforeResolve = fetchCalls.filter((c) => c.endpoint.includes('vpc%3Aalpha/threads')).length;
  resolvers.shift()({ ok: true, threadId: 'thr-stale-alpha', messageId: 'm-stale' });
  const staleRes = await inflightSend;
  assert.equal(staleRes.ok, true);
  assert.equal(staleRes.stale, true);
  assert.equal(staleRes.vpcId, 'vpc:alpha');
  assert.notEqual(rt.vpcHost.chatView.getState().selectedThreadId, 'thr-stale-alpha', 'stale send must not clobber beta selectedThreadId');
  assert.equal(
    fetchCalls.filter((c) => c.endpoint.includes('vpc%3Aalpha/threads')).length,
    threadsCallsBeforeResolve,
    'stale send must not call loadThreads for alpha',
  );

  // (b) handleSubmit double-submit lock + immediate clear + guarded draft restore on error
  const overlay = doc.querySelector('.egd-vpc-chat-overlay');
  const input = overlay.querySelector('.egd-vpc-chat-input');
  const sendBtn = overlay.querySelector('.egd-vpc-chat-send-btn');
  const form = overlay.querySelector('.egd-vpc-chat-composer');
  fetchCalls.length = 0;
  input.value = '중복 방지 테스트';
  form.dispatchEvent({ type: 'submit', bubbles: true });
  assert.equal(input.value, '', 'input.value must clear immediately on submit');
  assert.equal(sendBtn.disabled, true, 'sendBtn must be disabled while POST is in flight');
  // Second submit while in flight must be ignored even if input gets text!
  input.value = '두번째 입력';
  form.dispatchEvent({ type: 'submit', bubbles: true });
  assert.equal(fetchCalls.filter((c) => c.endpoint.includes('/chat/messages')).length, 1, 'in-flight lock must prevent duplicate POST');
  // Reject first POST while user already typed '두번째 입력' -> must NOT overwrite user's new draft!
  resolvers.shift()({ ok: false, status: 500, error: 'temporary-error' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(input.value, '두번째 입력', 'failed POST must NOT clobber newly typed draft');
  assert.equal(sendBtn.disabled, false, 'sendBtn must re-enable after POST settles');

  // Now fail with empty input -> draft MUST be restored!
  postMode = 'fail';
  input.value = '복원되어야 할 초안';
  form.dispatchEvent({ type: 'submit', bubbles: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(input.value, '복원되어야 할 초안', 'failed POST must restore draft when input is still empty on same host');

  // (c) openSource monotonic sequence guard: slow openSource(alpha) must not hijack faster openSource(beta)
  postMode = 'ok';
  let releaseSlow = null;
  slowOpenSourceGate = new Promise((r) => { releaseSlow = r; });
  const slowJump = rt.vpcHost.chatView.openSource({ vpcId: 'vpc:alpha', threadId: 'thr-a' });
  const fastJump = rt.vpcHost.chatView.openSource({ vpcId: 'vpc:beta', threadId: 'thr-b' });
  const fastRes = await fastJump;
  assert.equal(fastRes.ok, true);
  assert.equal(rt.vpcHost.getActiveHost(), 'vpc:beta');
  releaseSlow();
  const slowRes = await slowJump;
  assert.equal(slowRes.stale, true, 'older slow openSource must abort as stale');
  assert.equal(rt.vpcHost.getActiveHost(), 'vpc:beta', 'older slow openSource must NOT hijack activeHost');

  // (d) Manager actions (create, lease, revoke, archive, purge) call syncFromBridge with includeArchived=1
  await rt.vpcHost.openManager({});
  const panel = doc.querySelector('.egd-vpc-manager-panel');
  assert.ok(panel);

  const assertSyncUsedIncludeArchived = (actionName, sinceIdx) => {
    const syncCalls = fetchCalls
      .slice(sinceIdx)
      .filter((c) => c.method === 'GET' && (c.endpoint === '/v1/vpc/sessions' || c.endpoint.startsWith('/v1/vpc/sessions?')));
    assert.ok(syncCalls.length >= 1, `${actionName} must trigger session sync`);
    assert.ok(
      syncCalls.every((c) => c.endpoint.includes('includeArchived=1')),
      `${actionName} must pass includeArchived=true to syncFromBridge (saw: ${JSON.stringify(syncCalls)})`,
    );
  };

  // lease save
  let mark = fetchCalls.length;
  panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:alpha"] button[data-vpc-action="edit-lease"]').click();
  panel.querySelector('.egd-vpc-lease-editor button[data-vpc-action="save-lease"]').click();
  await new Promise((r) => setTimeout(r, 25));
  assertSyncUsedIncludeArchived('lease', mark);

  // revoke
  mark = fetchCalls.length;
  panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:alpha"] button[data-vpc-action="revoke"]').click();
  await new Promise((r) => setTimeout(r, 25));
  assertSyncUsedIncludeArchived('revoke', mark);

  // archive
  mark = fetchCalls.length;
  panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:beta"] button[data-vpc-action="archive"]').click();
  await new Promise((r) => setTimeout(r, 25));
  assertSyncUsedIncludeArchived('archive', mark);

  // purge
  mark = fetchCalls.length;
  panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:beta"] button[data-vpc-action="purge"]').click();
  panel.querySelector('.egd-vpc-purge-confirm button[data-vpc-action="purge-confirm"]').click();
  await new Promise((r) => setTimeout(r, 25));
  assertSyncUsedIncludeArchived('purge', mark);

  // create
  mark = fetchCalls.length;
  panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]').click();
  const cForm = panel.querySelector('.egd-vpc-create-form');
  cForm.querySelector('input[name="label"]').value = '새 세션';
  cForm.querySelector('input[name="slug"]').value = 'created-1';
  cForm.dispatchEvent({ type: 'submit', bubbles: true });
  await new Promise((r) => setTimeout(r, 25));
  assertSyncUsedIncludeArchived('create', mark);
  rt.vpcHost.closeManager({ restoreFocus: false });
});

// ============================================================================
// 4. #W52-9: Fullscreen Zoom Snap & animateToTargets Exception Recovery
// ============================================================================

test('#W52-9: zoomCanvasByFactor fullscreen snap & animateToTargets apply() throw always restore frosted backdrop and flush deferred attention notice', () => {
  const panZoomStart = SURFACE_JS.indexOf('  function installCanvasPanZoom(viewport, layer) {');
  const animStart = SURFACE_JS.indexOf('    let frame = 0;\n    const animateToTargets = () => {', panZoomStart);
  const animEnd = SURFACE_JS.indexOf('    const setCanvasPanTarget =', animStart);
  const backdropStart = SURFACE_JS.indexOf('    const CAMERA_MOTION_FROSTED_IDS =', panZoomStart);
  const backdropEnd = SURFACE_JS.indexOf('    window.addEventListener?.(\'unload\', cleanupPanZoom', backdropStart);
  const zoomStart = SURFACE_JS.indexOf('    const zoomCanvasByFactor = (factor, cx, cy) => {', panZoomStart);
  const zoomEnd = SURFACE_JS.indexOf('    const zoomCanvasByWheel =', zoomStart);
  assert.ok(animStart > 0 && animEnd > animStart && backdropStart > 0 && zoomStart > 0);

  const hudEl = { id: 'egd-hud', hidden: false, style: { backdropFilter: 'blur(14px)', webkitBackdropFilter: 'blur(14px)' }, classList: { contains: () => false } };
  const attEl = { id: 'egd-attention-notice', isConnected: true };
  let positionedAttCount = 0;
  let shouldThrowInApply = false;
  const rafQueue = [];
  let nextRaf = 1;

  const state = {
    pan: { x: 0, y: 0 },
    panTarget: { x: 200, y: 100 },
    zoom: 1,
    zoomTarget: 1.4,
    cardFullscreen: null,
    surface: { initialBrowserFocus: false },
    _minimapGlideMoving: false,
  };

  const harnessCode = `
    let panZoomDisposed = false;
    const isCanvasCameraGliding = () => Boolean(frame);
    ${SURFACE_JS.slice(backdropStart, backdropEnd)}
    ${SURFACE_JS.slice(animStart, animEnd)}
    ${SURFACE_JS.slice(zoomStart, zoomEnd)}
    this.api = {
      animateToTargets,
      scheduleAnimate,
      zoomCanvasByFactor,
      scheduleAttentionNoticeSettle,
      getFrame: () => frame,
      setFrame: (v) => { frame = v; },
    };
  `;

  const ctx = {
    state,
    performance,
    ZOOM_MIN: 0.2,
    ZOOM_MAX: 2.5,
    PAN_SMOOTHING: 0.25,
    ZOOM_SMOOTHING: 0.25,
    viewport: { classList: { contains: () => false } },
    document: {
      getElementById: (id) => (id === 'egd-hud' ? hudEl : (id === 'egd-attention-notice' ? attEl : null)),
    },
    window: {
      requestAnimationFrame: (fn) => { const id = nextRaf++; rafQueue.push({ id, fn }); return id; },
      cancelAnimationFrame: (id) => { const i = rafQueue.findIndex((r) => r.id === id); if (i >= 0) rafQueue.splice(i, 1); },
    },
    apply: () => {
      if (shouldThrowInApply) throw new Error('simulated apply boom');
    },
    positionAttentionNoticeClearOfChrome: () => { positionedAttCount += 1; },
    exitCardFullscreen: () => { state.cardFullscreen = null; },
    enterLocalDesk: () => {},
  };
  vm.runInNewContext(harnessCode, ctx);

  // (a) Simulate !settled glide frame where apply() throws -> backdrop & attention notice MUST recover!
  ctx.api.scheduleAttentionNoticeSettle();
  shouldThrowInApply = true;
  assert.throws(() => ctx.api.animateToTargets(), /simulated apply boom/);
  assert.equal(hudEl.style.backdropFilter, 'blur(14px)', 'backdropFilter must restore after apply() throw on !settled frame');
  assert.equal(positionedAttCount, 1, 'deferred attention notice must flush after apply() throw');
  assert.equal(state._minimapGlideMoving, false);

  // (b) Simulate active glide cancelled by fullscreen zoom-in snap (factor > 1 while cardFullscreen active)
  shouldThrowInApply = false;
  positionedAttCount = 0;
  state.pan = { x: 0, y: 0 };
  state.panTarget = { x: 200, y: 100 };
  state.zoom = 1;
  state.zoomTarget = 1.4;
  ctx.api.animateToTargets(); // !settled -> pauses backdropFilter and schedules next rAF
  assert.equal(hudEl.style.backdropFilter, 'none', 'backdropFilter paused during active glide');
  assert.ok(ctx.api.getFrame() > 0, 'glide rAF scheduled');
  ctx.api.scheduleAttentionNoticeSettle();

  state.cardFullscreen = { cardId: 'card-fs-1' };
  ctx.api.zoomCanvasByFactor(1.15, 500, 400);
  assert.equal(ctx.api.getFrame(), 0, 'fullscreen snap cancels active glide frame');
  assert.equal(hudEl.style.backdropFilter, 'blur(14px)', 'fullscreen zoom snap must restore frosted backdrop');
  assert.equal(positionedAttCount, 1, 'fullscreen zoom snap must flush deferred attention notice');
});

// ============================================================================
// 5. #W52-10 + #VIS-W51-1 + #VIS-W51-2: Focus Trap, ⌘K Escape, Create Form, Polish
// ============================================================================

test('#W52-10 + #VIS-W51-1 + #VIS-W51-2: Manager focus trap, ⌘K triggerEl handoff, create-tab preservation, initial control focus & CSS polish', async () => {
  const { doc, win } = createStrictMockDom();
  const searchInput = doc.createElement('input');
  searchInput.className = 'egd-rail-search-input';
  const prevCardBtn = doc.createElement('button');
  prevCardBtn.className = 'egd-prev-focus-btn';
  doc.body.appendChild(searchInput);
  doc.body.appendChild(prevCardBtn);

  let releaseSlowRefresh = null;
  let refreshFetchCount = 0;
  const mockFetch = async () => {
    refreshFetchCount += 1;
    if (refreshFetchCount === 1 && releaseSlowRefresh === null) {
      await new Promise((r) => { releaseSlowRefresh = r; });
    }
    return { ok: true, sessions: [{ vpcId: 'vpc:m1', label: '세션1', status: 'active' }] };
  };
  const rt = buildVpcOverlayRuntime({ doc, win, deskBridgeFetchJsonImpl: mockFetch });

  // (a) #W52-10 + #VIS-W51-1: Open manager while refresh is slow -> focus lands on interactive control inside dialog (NOT outer panel!)
  const openPromise = rt.vpcHost.openManager({ triggerEl: prevCardBtn });
  const panel = doc.querySelector('.egd-vpc-manager-panel');
  assert.ok(panel);
  assert.notEqual(doc.activeElement, panel, '#VIS-W51-1: initial focus must be on interactive control inside dialog, not outer panel');
  assert.equal(panel.contains(doc.activeElement), true, 'initial focus must be inside manager dialog');

  // (b) Create-tab preservation: switch to 'create' while initial refreshManager() is STILL in flight, fill inputs, let refresh finish!
  const createTab = panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]');
  createTab.click();
  const labelInput = panel.querySelector('input[name="label"]');
  const slugInput = panel.querySelector('input[name="slug"]');
  labelInput.value = '작업 중인 VPC';
  slugInput.value = 'in-progress-01';
  releaseSlowRefresh();
  await openPromise;
  assert.equal(panel.querySelector('input[name="label"]').value, '작업 중인 VPC', 'in-flight refreshManager must NOT wipe create form');
  assert.equal(panel.querySelector('input[name="slug"]').value, 'in-progress-01', 'in-flight refreshManager must NOT wipe create slug');

  // Even a direct refreshManager() call while on 'create' tab must NOT wipe the form!
  await rt.vpcHost.refreshManager();
  assert.equal(panel.querySelector('input[name="label"]').value, '작업 중인 VPC', 'direct refreshManager on create tab must preserve form');

  // (c) Tab / Shift+Tab focus wrapping inside dialog!
  const closeBtn = panel.querySelector('.egd-vpc-manager-close');
  const submitBtn = panel.querySelector('.egd-vpc-create-form button[type="submit"]');
  assert.ok(closeBtn && submitBtn);

  submitBtn.focus();
  assert.equal(doc.activeElement, submitBtn);
  const tabEv = { type: 'keydown', key: 'Tab', shiftKey: false, bubbles: true };
  panel.dispatchEvent(tabEv);
  assert.equal(doc.activeElement, closeBtn, 'Tab on last focusable inside Manager must wrap to first focusable');

  const shiftTabEv = { type: 'keydown', key: 'Tab', shiftKey: true, bubbles: true };
  panel.dispatchEvent(shiftTabEv);
  assert.equal(doc.activeElement, submitBtn, 'Shift+Tab on first focusable inside Manager must wrap to last focusable');

  // (d) #VIS-W51-2: Receipts filter select carries .egd-vpc-manager-select
  panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="receipts"]').click();
  await new Promise((r) => setTimeout(r, 20));
  const selectEl = panel.querySelector('.egd-vpc-receipts-filter');
  assert.ok(selectEl, 'receipts filter select must exist');
  assert.equal(selectEl.classList.contains('egd-vpc-manager-select'), true, '#VIS-W51-2: receipts select must carry .egd-vpc-manager-select');

  rt.vpcHost.closeManager({ restoreFocus: false });

  // (e) ⌘K 'vpc-manager' handler passes previousFocus (never refocuses .egd-rail-search-input on Escape!)
  const quickFnSrc = extractFunctionSlice(SURFACE_JS, '  function buildRailSearchQuickActionResults(');
  const searchState = {
    railSearch: { previousFocus: null },
    vpcHost: rt.vpcHost,
  };
  const quickApi = vm.runInNewContext(`${quickFnSrc}\nbuildRailSearchQuickActionResults`, {
    state: searchState,
    RailSearchView,
  });

  // Case 1: previousFocus is null while .egd-rail-search-input is currently focused -> Escape must NOT refocus searchInput!
  searchInput.focus();
  assert.equal(doc.activeElement, searchInput);
  const rowNullPrev = quickApi('가상 PC').find((r) => r.key === 'action:vpc-manager');
  assert.ok(rowNullPrev);
  assert.equal(rowNullPrev.execute(), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(rt.vpcHost.isManagerOpen(), true);
  doc.querySelector('.egd-vpc-manager-panel').dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
  assert.equal(rt.vpcHost.isManagerOpen(), false);
  assert.notEqual(doc.activeElement, searchInput, 'Escape after ⌘K open must NEVER refocus .egd-rail-search-input');

  // Case 2: previousFocus is prevCardBtn -> Escape restores focus to prevCardBtn (not searchInput)!
  searchState.railSearch.previousFocus = prevCardBtn;
  searchInput.focus();
  const rowWithPrev = quickApi('가상 PC').find((r) => r.key === 'action:vpc-manager');
  assert.equal(rowWithPrev.execute(), true);
  await new Promise((r) => setTimeout(r, 20));
  doc.querySelector('.egd-vpc-manager-panel').dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
  assert.equal(rt.vpcHost.isManagerOpen(), false);
  assert.equal(doc.activeElement, prevCardBtn, 'Escape after ⌘K open must restore state.railSearch.previousFocus');

  // (f) CSS verification inside EGD-DESIGN-V9-VISQAFIX (#W52-2, #VIS-W51-1, #VIS-W51-2 + zero forbidden CSS)
  const visBegin = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visEnd = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  const c2Begin = SURFACE_CSS.indexOf('/* --- Track C2: VPC Chat Banner & Manager Panel --- */');
  assert.ok(visBegin > 0 && c2Begin > visBegin && visEnd > c2Begin);
  const c2Block = SURFACE_CSS.slice(c2Begin, visEnd);
  const bare = c2Block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b/i, 'zero raw hex');
  assert.doesNotMatch(bare, /\brgba?\s*\(|\bhsla?\s*\(/i, 'zero rgb/rgba/hsl');
  assert.doesNotMatch(bare, /!important/i, 'zero !important');
  assert.doesNotMatch(bare, /@container/i, 'zero @container');
  assert.doesNotMatch(bare, /outline\s*:\s*(?:none|0)\b/i, 'zero outline:none');
  assert.doesNotMatch(bare, /\b(?:backdrop-)?filter\s*:/i, 'zero filter/backdrop-filter');
  assert.doesNotMatch(bare, /overflow\s*:\s*hidden/, 'zero overflow:hidden clipping focus rings');

  const rules = readCssRules(c2Block);
  assert.ok(
    rules.some((r) => r.selectors.some((s) => s.includes('.egd-hud-vpc-body') && !s.includes('[hidden]'))),
    '#W52-2: CSS must style .egd-hud-vpc-body',
  );
  assert.ok(
    rules.some((r) => r.selectors.some((s) => s.includes('#egd-hud-body[hidden]') || s.includes('.egd-hud-vpc-body[hidden]'))
      && r.declarations.some(([k, v]) => k === 'display' && v === 'none')),
    '#W52-2: CSS must hide [hidden] HUD/VPC body containers despite display:flex',
  );
  assert.ok(
    rules.some((r) => r.selectors.some((s) => s.includes('.egd-vpc-manager-panel:focus-visible'))
      && r.declarations.some(([k, v]) => k === 'outline' && v.includes('--egd-focus-outline'))),
    '#VIS-W51-1: .egd-vpc-manager-panel:focus-visible must carry --egd-focus-outline',
  );
  assert.ok(
    rules.some((r) => r.selectors.some((s) => s.includes('.egd-vpc-manager-select'))
      && r.declarations.some(([k, v]) => k === 'max-width' && v === '240px')),
    '#VIS-W51-2: .egd-vpc-manager-select must have max-width: 240px',
  );
});

// ============================================================================
// 6. #W52-11: Connector-pill move_card blocker + Self-audit non-shrinking clamp
// ============================================================================

test('#W52-11: buildVisualAuditRepairSuggestions clears colliding connector pills without teleporting, and self-audit never shrinks already-wide/tall cards', () => {
  // (a1) Solo card colliding ONLY with a non-endpoint connector pill (formerly returned {dx:0, dy:0}!)
  const soloInv = {
    cardId: 'card-solo',
    cardRect: { left: 200, top: 200, right: 500, bottom: 380, width: 300, height: 180 },
    elements: [],
  };
  const pillRect = { left: 280, top: 210, right: 420, bottom: 242, width: 140, height: 32 };
  const soloAudit = VisualAudit.auditVisualRegionGeometry(soloInv, {
    cardRects: [{ id: 'card-solo', rect: soloInv.cardRect }],
    connectorPills: [{ id: 'pill-1', fromId: 'card-a', toId: 'card-b', rect: pillRect }],
    cardWorldRects: { 'card-solo': { x: 200, y: 200, width: 300, height: 180 } },
  });
  assert.equal(soloAudit.ok, false);
  const soloMove = soloAudit.repairSuggestions.find((s) => s.action === 'move_card' && s.cardId === 'card-solo');
  assert.ok(soloMove?.suggestedGeometry, 'solo colliding card must emit move_card suggestion');
  assert.ok(soloMove.suggestedGeometry.x !== 200 || soloMove.suggestedGeometry.y !== 200, 'solo card move_card must NOT return {dx:0, dy:0}');
  const sox = Math.min(soloMove.suggestedGeometry.x + soloMove.suggestedGeometry.width, pillRect.right) - Math.max(soloMove.suggestedGeometry.x, pillRect.left);
  const soy = Math.min(soloMove.suggestedGeometry.y + soloMove.suggestedGeometry.height, pillRect.bottom) - Math.max(soloMove.suggestedGeometry.y, pillRect.top);
  assert.ok(sox <= 0 || soy <= 0, 'solo moved card must clear colliding connector pill');

  // (a2) Card colliding ONLY with a non-endpoint connector pill + a tall distant card at x=1600, h=1800 (formerly teleported!)
  const inv = {
    cardId: 'card-mid',
    cardRect: { left: 200, top: 200, right: 500, bottom: 380, width: 300, height: 180 },
    elements: [],
  };
  const audit = VisualAudit.auditVisualRegionGeometry(inv, {
    cardRects: [
      { id: 'card-mid', rect: inv.cardRect },
      { id: 'card-far', rect: { left: 1600, top: 0, right: 1900, bottom: 1800, width: 300, height: 1800 } },
    ],
    connectorPills: [
      { id: 'pill-1', fromId: 'card-a', toId: 'card-b', rect: pillRect },
    ],
    cardWorldRects: {
      'card-mid': { x: 200, y: 200, width: 300, height: 180 },
      'card-far': { x: 1600, y: 0, width: 300, height: 1800 },
    },
  });
  assert.equal(audit.ok, false);
  assert.ok(audit.defects.some((d) => d.code === 'connector_pill_collision' && d.cardId === 'card-mid'));
  const moveSug = audit.repairSuggestions.find((s) => s.action === 'move_card' && s.cardId === 'card-mid');
  assert.ok(moveSug?.suggestedGeometry, 'must emit move_card suggestion for connector_pill_collision');
  const sg = moveSug.suggestedGeometry;
  assert.ok(sg.x !== 200 || sg.y !== 200, 'move_card must not return {dx:0, dy:0}');
  assert.ok(sg.x < 1200 && sg.y < 1000, `move_card must NOT teleport past distant card-far (got ${sg.x},${sg.y})`);
  // Verify moved card has 0 overlap with colliding pill!
  const ox = Math.min(sg.x + sg.width, pillRect.right) - Math.max(sg.x, pillRect.left);
  const oy = Math.min(sg.y + sg.height, pillRect.bottom) - Math.max(sg.y, pillRect.top);
  assert.ok(ox <= 0 || oy <= 0, `moved card (${sg.x},${sg.y},${sg.width}x${sg.height}) must clear pill`);

  // (b) runWidgetPostPlacementSelfAudit must clamp ONLY expanding axis and NEVER shrink an already-wide/tall card
  let customAuditPass = 0;
  const fakeAudit = {
    extractVisualElementInventory: (card) => ({ cardId: card.id, elements: [] }),
    auditVisualRegionGeometry: (invArg) => {
      customAuditPass += 1;
      if (invArg.cardId === 'wide-card' && customAuditPass === 1) {
        return {
          ok: false,
          defectCount: 1,
          defects: [{ code: 'text_clipping', cardId: 'wide-card', overflowHeightPx: 44 }],
          repairSuggestions: [{ action: 'resize_card', cardId: 'wide-card', deltaWidth: 0, deltaHeight: 60 }],
        };
      }
      if (invArg.cardId === 'tall-card' && customAuditPass === 3) {
        return {
          ok: false,
          defectCount: 1,
          defects: [{ code: 'text_clipping', cardId: 'tall-card', overflowWidthPx: 32 }],
          repairSuggestions: [{ action: 'resize_card', cardId: 'tall-card', deltaWidth: 48, deltaHeight: 0 }],
        };
      }
      return { ok: true, defectCount: 0, defects: [], repairSuggestions: [] };
    },
  };
  const rt = buildDeskToolsRuntime({ customAudit: fakeAudit });

  // Wide card (1400x300) expanding height +60 -> width MUST remain 1400 (NOT shrink to 1180!)
  const wideRes = rt.execute('annotate', {
    id: 'wide-card',
    kind: 'widget',
    geometry: { x: 100, y: 100, width: 1400, height: 300 },
    spec: { widgetType: 'approval', title: '넓은 승인 카드', status: 'pending', summary: '테스트' },
  });
  assert.equal(wideRes.ok, true);
  assert.equal(wideRes.result.autoRepaired, true);
  const wideCard = rt.doc.getElementById('wide-card');
  assert.equal(Number.parseFloat(wideCard.style.width), 1400, 'already-wide card must NEVER shrink to 1180 on vertical self-audit expand');
  assert.equal(Number.parseFloat(wideCard.style.height), 360, 'vertical axis expands cleanly');

  // Tall card (460x1100) expanding width +48 -> height MUST remain 1100 (NOT shrink to 960!)
  const tallRes = rt.execute('annotate', {
    id: 'tall-card',
    kind: 'widget',
    geometry: { x: 100, y: 600, width: 460, height: 1100 },
    spec: { widgetType: 'approval', title: '긴 승인 카드', status: 'pending', summary: '테스트' },
  });
  assert.equal(tallRes.ok, true);
  assert.equal(tallRes.result.autoRepaired, true);
  const tallCard = rt.doc.getElementById('tall-card');
  assert.equal(Number.parseFloat(tallCard.style.width), 508, 'horizontal axis expands cleanly');
  assert.equal(Number.parseFloat(tallCard.style.height), 1100, 'already-tall card must NEVER shrink to 960 on horizontal self-audit expand');
});

// ============================================================================
// 7. #W52-12: Branching 5+ rank flow preservation + EntityFrames measuredFrameSizes
// ============================================================================

test('#W52-12: assignFlowDiagramRows preserves rank rows for branching 5+ rank graphs (serpentine only for linear chains) & EntityFrames clears measuredFrameSizes on LOD change / destroy', () => {
  // (a) Linear 6-stage chain (maxRankWidth === 1) STILL folds into 2 serpentine bands (L->R then R->L)
  const linear6 = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '6단계 선형 파이프라인',
    nodes: [
      { id: 's1', label: '1단계' },
      { id: 's2', label: '2단계' },
      { id: 's3', label: '3단계' },
      { id: 's4', label: '4단계' },
      { id: 's5', label: '5단계' },
      { id: 's6', label: '6단계' },
    ],
    edges: [
      { from: 's1', to: 's2' },
      { from: 's2', to: 's3' },
      { from: 's3', to: 's4' },
      { from: 's4', to: 's5' },
      { from: 's5', to: 's6' },
    ],
  };
  const linAudit = VisualWidgets.auditWidgetInnerSpecGeometry(linear6);
  assert.equal(linAudit.ok, true);
  const linYs = [...new Set(linAudit.nodeRects.map((n) => n.y))].sort((a, b) => a - b);
  assert.equal(linYs.length, 2, 'linear 6-stage chain keeps 2 serpentine bands');
  const linById = new Map(linAudit.nodeRects.map((n) => [n.id, n]));
  assert.ok(linById.get('s4').x > linById.get('s5').x && linById.get('s5').x > linById.get('s6').x, 'linear band 1 flows R->L');

  // (b) Branching 6-rank DAG (maxRankWidth > 1) MUST preserve 6 layered rank rows with strict y(u) < y(v)!
  const branching6 = {
    widgetType: 'diagram',
    variant: 'graph',
    title: '6계층 분기 그래프',
    nodes: [
      { id: 'r0', label: '요청 수신' },
      { id: 'r1a', label: '인증 검증' },
      { id: 'r1b', label: '캐시 조회' },
      { id: 'r2', label: '오케스트레이터' },
      { id: 'r3a', label: 'DB 저장' },
      { id: 'r3b', label: '감사 로그' },
      { id: 'r4', label: '이벤트 발행' },
      { id: 'r5', label: '완료 알림' },
    ],
    edges: [
      { from: 'r0', to: 'r1a' },
      { from: 'r0', to: 'r1b' },
      { from: 'r1a', to: 'r2' },
      { from: 'r1b', to: 'r2' },
      { from: 'r2', to: 'r3a' },
      { from: 'r2', to: 'r3b' },
      { from: 'r3a', to: 'r4' },
      { from: 'r3b', to: 'r4' },
      { from: 'r4', to: 'r5' },
    ],
  };
  const brAudit = VisualWidgets.auditWidgetInnerSpecGeometry(branching6);
  assert.equal(brAudit.ok, true, `branching 6-rank DAG failed inner audit: ${JSON.stringify(brAudit.defects)}`);
  const brYs = [...new Set(brAudit.nodeRects.map((n) => n.y))].sort((a, b) => a - b);
  assert.equal(brYs.length, 6, 'branching 6-rank DAG must preserve 6 rank rows instead of serpentine flattening');
  const brById = new Map(brAudit.nodeRects.map((n) => [n.id, n]));
  for (const edge of branching6.edges) {
    assert.ok(
      brById.get(edge.from).y < brById.get(edge.to).y,
      `branching forward edge ${edge.from}->${edge.to} must strictly flow top-to-bottom`,
    );
  }

  // (c) EGDeskEntityFrames: measuredFrameSizes invalidated on LOD change in syncZoomLod (0 layout reads!) and cleared on destroy()
  let throwingLayoutReads = false;
  let forcedReads = 0;
  const { doc } = createStrictMockDom();
  const origCreate = doc.createElement;
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el._mockOffsetW = 640;
    el._mockOffsetH = 520;
    Object.defineProperty(el, 'offsetWidth', {
      get() {
        if (throwingLayoutReads) { forcedReads += 1; throw new Error('forced layout read during syncZoomLod!'); }
        return el._mockOffsetW;
      },
      configurable: true,
    });
    Object.defineProperty(el, 'offsetHeight', {
      get() {
        if (throwingLayoutReads) { forcedReads += 1; throw new Error('forced layout read during syncZoomLod!'); }
        return el._mockOffsetH;
      },
      configurable: true,
    });
    return el;
  };
  doc.createElementNS = (_ns, tag) => doc.createElement(tag);

  const store = EntityFrames.createEntityFrameStore();
  store.hydrate({
    frames: [
      { frameId: 'f1', label: '첫째', bounds: { x: 100, y: 100, width: 300, height: 180 }, cardIds: ['c1'] },
      { frameId: 'f2', label: '둘째', bounds: { x: 800, y: 100, width: 300, height: 180 }, cardIds: ['c2'] },
    ],
    conceptLinks: [{ fromFrameId: 'f1', toFrameId: 'f2', label: '흐름' }],
  });
  const ctrl = EntityFrames.createEntityFrameController(doc, { store, container: doc.body });

  // Initial syncAll measures offsetWidth=640 (larger than bounds.width=300), so edge starts at x=100+640=740
  ctrl.syncAll();
  const edgesBeforeLod = ctrl.syncFlowEdges({ skipLayoutReads: true });
  assert.equal(edgesBeforeLod.length, 1);
  assert.ok(edgesBeforeLod[0].from.x >= 700, `before LOD change, cached measured width 640 anchors from.x near 740 (got ${edgesBeforeLod[0].from.x})`);

  // Transition LOD from meso (1.0) -> macro (0.35): must invalidate measuredFrameSizes for f1/f2 with ZERO layout reads!
  throwingLayoutReads = true;
  assert.doesNotThrow(() => ctrl.syncZoomLod(0.35), 'syncZoomLod(0.35) must trigger 0 layout reads');
  assert.equal(forcedReads, 0);
  const edgesAfterLod = ctrl.syncFlowEdges({ skipLayoutReads: true });
  assert.equal(edgesAfterLod.length, 1);
  assert.ok(
    edgesAfterLod[0].from.x < 500,
    `after LOD change invalidates measuredFrameSizes, edge must anchor on frame.bounds width 300 (x~400), not stale 640 (got ${edgesAfterLod[0].from.x})`,
  );

  // Verify destroy() clears measuredFrameSizes (source & runtime check)
  throwingLayoutReads = false;
  ctrl.syncAll();
  ctrl.destroy();
  const efSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskEntityFrames.sys.mjs'), 'utf8');
  assert.match(efSrc, /measuredFrameSizes\.clear\(\)/, 'EntityFrames destroy/clear must call measuredFrameSizes.clear()');
  assert.match(efSrc, /measuredFrameSizes\.delete\(frame\.frameId\)/, 'EntityFrames syncZoomLod must delete measuredFrameSizes on LOD change');
});

// ============================================================================
// 8. #S59-8: Opaque-Only Entity Frame Filtering in audit_visual (vpcMode: true)
// ============================================================================

test('#S59-8: audit_visual in vpcMode:true strips opaque-only Entity Frames from frameHeaders, topographySummary.frameCount, and clusterCount without leaking metadata', () => {
  const rt = buildDeskToolsRuntime({ activeAgendaId: 'board-alpha' });
  const { doc, canvasLayer, state } = rt;

  const addCard = (id, { x, y, width = 320, height = 200, cls = 'egd-canvas-card egd-widget-card', title = id, extra = {} } = {}) => {
    const c = doc.createElement('div');
    c.id = id;
    c.className = cls;
    c.style.left = `${x}px`;
    c.style.top = `${y}px`;
    c.style.width = `${width}px`;
    c.style.height = `${height}px`;
    const t = doc.createElement('div');
    t.className = 'egd-widget-card-title';
    t.textContent = title;
    t.style.left = `${x + 12}px`;
    t.style.top = `${y + 12}px`;
    t.style.width = '180px';
    t.style.height = '22px';
    c.appendChild(t);
    Object.assign(c, extra);
    if (extra.dataset) Object.assign(c.dataset, extra.dataset);
    canvasLayer.appendChild(c);
    return c;
  };

  // Cluster 1: public card + public frame
  addCard('card-pub-1', { x: 80, y: 80, title: '공개 분석 카드' });
  // Cluster 2: mixed frame (1 public + 1 opaque card)
  addCard('card-pub-2', { x: 1100, y: 80, title: '혼합 프레임 공개 카드' });
  addCard('card-opaque-mix', { x: 1480, y: 80, title: '혼합 프레임 비밀 카드', extra: { dataset: { egdOpaque: '1' } } });
  // Cluster 3 (far away so CanvasLayout places it in its own cluster): opaque-only private cards + opaque-only frame
  addCard('card-priv-1', { x: 2600, y: 80, title: '비밀 인증 카드 1', extra: { authOpaque: true } });
  addCard('card-priv-2', { x: 2980, y: 80, title: '개인 DM 카드 2', extra: { privateDm: true } });

  const framesList = [
    { frameId: 'frame-public-only', label: '공개 프레임', cardIds: ['card-pub-1'], bounds: { x: 60, y: 40, width: 360, height: 260 } },
    { frameId: 'frame-mixed-pub-priv', label: '혼합 프레임', cardIds: ['card-pub-2', 'card-opaque-mix'], bounds: { x: 1080, y: 40, width: 760, height: 260 } },
    { frameId: 'frame-secret-opaque-only', label: '비밀 전용 프레임', cardIds: ['card-priv-1', 'card-priv-2'], bounds: { x: 2580, y: 40, width: 760, height: 260 } },
  ];
  state.entityFrames = {
    listFrames: () => framesList,
    serialize: () => ({ frames: framesList }),
  };

  // Mount DOM frame headers (deliberately place frame-secret-opaque-only header overlapping card-pub-1 to prove it is skipped!)
  const framesLayer = doc.createElement('div');
  framesLayer.id = 'egd-entity-frames-layer';
  doc.body.appendChild(framesLayer);
  const mountFrameHeader = (frameId, left, top, width, height) => {
    const fEl = doc.createElement('div');
    fEl.className = 'egd-entity-frame';
    fEl.setAttribute('data-frame-id', frameId);
    const hEl = doc.createElement('div');
    hEl.className = 'egd-entity-frame-header';
    hEl.setAttribute('data-frame-id', frameId);
    hEl.style.left = `${left}px`;
    hEl.style.top = `${top}px`;
    hEl.style.width = `${width}px`;
    hEl.style.height = `${height}px`;
    fEl.appendChild(hEl);
    framesLayer.appendChild(fEl);
  };
  mountFrameHeader('frame-public-only', 60, 40, 220, 28);
  mountFrameHeader('frame-mixed-pub-priv', 1080, 40, 220, 28);
  mountFrameHeader('frame-secret-opaque-only', 90, 90, 240, 32);

  // Owner mode (vpcMode: false) sees all 3 frames and all 3 clusters
  const ownerAudit = rt.execute('audit_visual', { vpcMode: false });
  assert.equal(ownerAudit.ok, true);
  assert.equal(ownerAudit.result.topographySummary.frameCount, 3, 'Owner mode must report all 3 frames');
  assert.equal(ownerAudit.result.topographySummary.clusterCount, 3, 'Owner mode must report all 3 clusters');

  // VPC mode (vpcMode: true) MUST exclude opaque-only frame from frameHeaders, frameCount, and clusterCount!
  const vpcAudit = rt.execute('audit_visual', {
    vpcMode: true,
    vpcAllowedBoardIds: ['board-alpha'],
  });
  assert.equal(vpcAudit.ok, true);
  assert.deepEqual(Array.from(vpcAudit.result.auditedCardIds).sort(), ['card-pub-1', 'card-pub-2']);
  assert.equal(
    vpcAudit.result.topographySummary.frameCount,
    2,
    '#S59-8: vpcMode topographySummary.frameCount must exclude opaque-only frame (keep public + mixed frames)',
  );
  assert.equal(
    vpcAudit.result.topographySummary.clusterCount,
    2,
    '#S59-8: vpcMode topographySummary.clusterCount must exclude opaque-only cluster',
  );
  const serialized = JSON.stringify(vpcAudit.result);
  assert.equal(
    serialized.includes('frame-secret-opaque-only'),
    false,
    '#S59-8: opaque-only frame ID must NEVER leak in frameHeaders defects or audit output',
  );
  for (const forbidden of ['card-opaque-mix', 'card-priv-1', 'card-priv-2']) {
    assert.equal(serialized.includes(forbidden), false, `#S59-8: opaque card ${forbidden} must never leak`);
  }
});
