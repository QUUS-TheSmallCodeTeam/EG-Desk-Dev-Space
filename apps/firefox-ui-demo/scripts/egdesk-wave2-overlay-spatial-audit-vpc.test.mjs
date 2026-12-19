import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import * as VisualAudit from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import { runTwoLayerVisualAudit } from '../helper/egdesk-visual-decision-audit.mjs';
import { EGDESK_GUIDANCE_RULES_BUDGET_BYTES, loadEgdeskWorkingRules } from '../helper/egdesk-mcp-core.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '..', '..');
const SURFACE_JS_PATH = path.join(APP_ROOT, 'overlay/JS/eg-desk-surface.uc.js');
const SURFACE_CSS_PATH = path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css');
const SKILL_MD_PATH = path.join(APP_ROOT, 'docs/skills/egdesk-desk-briefing/SKILL.md');

const SURFACE_SRC = fs.readFileSync(SURFACE_JS_PATH, 'utf8');
const SURFACE_CSS = fs.readFileSync(SURFACE_CSS_PATH, 'utf8');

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
  // Advance past balanced parameter list (...) so default `{}` params aren't mistaken for body `{`.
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
      },
      setAttribute(k, v) {
        const str = String(v);
        attrs.set(k, str);
        if (k === 'id') node.id = str;
        else if (k === 'class') node.className = str;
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
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        node.children.push(child);
        const setConn = (n, connected) => {
          n.isConnected = connected;
          if (n.id) {
            if (connected) byId.set(n.id, n);
            else if (byId.get(n.id) === n) byId.delete(n.id);
          }
          for (const ch of n.children) setConn(ch, connected);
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
          for (const ch of n.children) setDisc(ch);
        };
        setDisc(child);
        return child;
      },
      replaceChildren(...items) {
        for (const ch of [...node.children]) node.removeChild(ch);
        for (const item of items) if (item) node.appendChild(item);
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
      },
      replaceWith(replacement) {
        if (!node.parentNode) return;
        const p = node.parentNode;
        const idx = p.children.indexOf(node);
        p.removeChild(node);
        p.appendChild(replacement);
        if (idx >= 0 && idx < p.children.length - 1) {
          p.children.pop();
          p.children.splice(idx, 0, replacement);
        }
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
      click() {
        const ev = { type: 'click', stopPropagation() {}, preventDefault() {} };
        for (const fn of [...(listeners.get('click') || [])]) fn(ev);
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
          if (sel.startsWith('#')) return node.id === sel.slice(1);
          if (sel.startsWith('.')) return classes.has(sel.slice(1));
          return node.localName === sel.toLowerCase();
        });
      },
      querySelectorAll(selector) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children) {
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

function buildDeskToolsRuntime({
  canvasLayout = CanvasLayout,
  visualAudit = VisualAudit,
  visualWidgets = VisualWidgets,
  viewportWidth = 1440,
  viewportHeight = 900,
} = {}) {
  const dom = createInteractiveMockDom({ viewportWidth, viewportHeight });
  const { doc, win, canvasLayer, CustomEvent: MockCustomEvent } = dom;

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
  let seq = 1;
  let dirtyLog = [];
  let sessionSaveCalls = 0;

  const persistentEntityGeometry = (el) => ({
    x: Number.parseFloat(el.style.left) || 0,
    y: Number.parseFloat(el.style.top) || 0,
    width: Number.parseFloat(el.style.width) || 320,
    height: Number.parseFloat(el.style.height) || 240,
  });

  const makeCard = ({ id, kind = 'file', title = 'Card', x = 100, y = 120, width = 380, height = 240, extraClasses = [] }) => {
    const card = doc.createElement('article');
    card.id = id || `card-${seq++}`;
    card.className = ['egd-canvas-card', `egd-${kind}-card`, ...extraClasses].join(' ');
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
    agentCameraFollow: {
      canAgentWriteCard: () => true,
    },
    canvasDesignBar: { scheduleClearance() {} },
  };

  const spawnVisualWidgetCard = ({ id, spec, geometry }) => {
    const validated = visualWidgets.validateVisualWidgetSpec(spec);
    if (!validated.ok) return null;
    const widget = validated.widget;
    const defSize = visualWidgets.computeWidgetRecommendedSize?.(widget) || { width: 460, height: 320 };
    const geom = {
      x: Number.isFinite(geometry?.x) ? geometry.x : 180,
      y: Number.isFinite(geometry?.y) ? geometry.y : 140,
      width: Number.isFinite(geometry?.width) ? geometry.width : defSize.width,
      height: Number.isFinite(geometry?.height) ? geometry.height : defSize.height,
    };
    const card = makeCard({
      id: id && !doc.getElementById(id) ? id : `egd-widget-card-${seq++}`,
      kind: 'widget',
      title: widget.title,
      ...geom,
      extraClasses: [
        `egd-widget-card-${widget.widgetType}`,
        ...(widget.variant === 'artboard' ? ['egd-widget-card-artboard'] : []),
      ],
    });
    const renderRecord = (nextSpec) => {
      const checked = visualWidgets.validateVisualWidgetSpec(nextSpec);
      if (!checked.ok) return false;
      card._widgetRecord = JSON.parse(JSON.stringify(checked.widget));
      card.dataset.widgetType = checked.widget.widgetType;
      card.dataset.widgetVariant = checked.widget.variant || '';
      card._titleEl.textContent = checked.widget.title;
      const rendered = visualWidgets.renderVisualWidget(doc, checked.widget);
      if (!rendered.ok) return false;
      card._contentEl.replaceChildren(rendered.element);
      return true;
    };
    card._renderWidgetRecord = renderRecord;
    renderRecord(widget);
    return card;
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
    CustomEvent: MockCustomEvent,
    document: doc,
    window: win,
    TextSanitizer,
    CanvasLayout: canvasLayout,
    VisualAudit: visualAudit,
    VisualWidgets: visualWidgets,
    history,
    cardZ: 10,
    state,
    persistentEntityGeometry,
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
    spawnVisualWidgetCard,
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
    `${applyGeomSrc}\n${updateShapeSrc}\n${zone2Src}\n${undoRecordSrc}\n${vpcSrc}\n({ buildLiveDeskInspectSnapshot, executeDeskToolCommand, applyPersistentEntityGeometry, state })`,
    ctx,
  );

  const runUndo = () => {
    const res = history.undo((id) => {
      const el = doc.getElementById(id);
      return el ? persistentEntityGeometry(el) : null;
    });
    if (res.status === 'undone') {
      for (const r of res.rects || []) {
        const el = doc.getElementById(r.id);
        if (el) api.applyPersistentEntityGeometry(el, r);
      }
      if (res.extra?.atomicUndoGroup) state.applyAtomicUndoGroup(res.extra);
    }
    return res;
  };

  const runRedo = () => {
    const res = history.redo((id) => {
      const el = doc.getElementById(id);
      return el ? persistentEntityGeometry(el) : null;
    });
    if (res.status === 'redone') {
      for (const r of res.rects || []) {
        const el = doc.getElementById(r.id);
        if (el) api.applyPersistentEntityGeometry(el, r);
      }
      if (res.extra?.atomicUndoGroup) state.applyAtomicUndoGroup(res.extra);
    }
    return res;
  };

  return {
    dom,
    state,
    api,
    makeCard,
    persistentEntityGeometry,
    dirtyLog,
    getSessionSaveCalls: () => sessionSaveCalls,
    runUndo,
    runRedo,
  };
}

function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

function overlapAreaPx2(a, b) {
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

// ============================================================================
// Test 1: Whole-Board-Aware buildLiveDeskInspectSnapshot
// ============================================================================

test('1. buildLiveDeskInspectSnapshot adds whole-board topography, contextual suggestedFreeAnchor, PII redaction, and fallback', () => {
  const rt = buildDeskToolsRuntime();
  const fakeTok = ['sk', 'projWave2Secret987654321'].join('-');
  const cardA = rt.makeCard({ id: 'card-src-1', kind: 'file', title: '매출 원본 데이터', x: 80, y: 120, width: 380, height: 240 });
  const cardB = rt.makeCard({ id: 'card-src-2', kind: 'browser', title: `정책 비교 ${fakeTok}`, x: 500, y: 120, width: 360, height: 240 });
  const widgetCard = rt.makeCard({ id: 'wgt-1', kind: 'widget', title: '요약 차트', x: 80, y: 420, width: 420, height: 220 });
  widgetCard._widgetRecord = { widgetType: 'chart', variant: 'bars', title: '요약 차트' };
  widgetCard._placementMeta = { topic: `pricing ${fakeTok}`, anchorIds: ['card-src-1'] };
  rt.state.activeEntityId = cardA.id;
  rt.state.entityFrames._frames.push({
    frameId: 'ef-1',
    subjectId: 'subj-q4',
    label: '4분기 분석',
    cardIds: ['card-src-1', 'card-src-2'],
    bounds: { x: 60, y: 80, width: 820, height: 300 },
  });
  rt.state.canvasConnectors._items.push({
    id: 'conn-1',
    from: 'card-src-1',
    to: 'card-src-2',
    label: '근거 자료',
    state: 'active',
    direction: 'forward',
  });

  const snap = rt.api.buildLiveDeskInspectSnapshot();

  // Existing fields 100% preserved
  assert.deepEqual(plain(snap.camera), { pan: { x: 0, y: 0 }, zoom: 1 });
  assert.equal(snap.cards.length, 3);
  assert.equal(snap.frames.length, 1);
  assert.equal(snap.connectors.length, 1);
  assert.equal(snap.storyline, null);
  assert.equal(Number.isFinite(snap.suggestedFreeAnchor.x), true);
  assert.equal(Number.isFinite(snap.suggestedFreeAnchor.y), true);

  // Additive topography contract
  assert.ok(snap.topography, 'snapshot must include additive topography');
  assert.ok(['horizontal', 'vertical', 'balanced'].includes(snap.topography.dominantAxis));
  assert.ok(snap.topography.boardBounds && snap.topography.boardBounds.width > 0);
  assert.ok(Array.isArray(snap.topography.clusters) && snap.topography.clusters.length >= 1);
  assert.ok(Array.isArray(snap.topography.existingArtifacts) && snap.topography.existingArtifacts.length === 1);
  assert.equal(snap.topography.existingArtifacts[0].cardId, 'wgt-1');
  assert.deepEqual(plain(snap.topography.existingArtifacts[0].anchorIds), ['card-src-1']);
  assert.ok(snap.topography.viewportWorldSafeRect && snap.topography.viewportWorldSafeRect.width > 0);

  // Secret/PII redaction in both cards and topography.existingArtifacts
  assert.equal(snap.cards[1].title.includes(fakeTok), false, 'card title must redact secret');
  assert.equal((snap.topography.existingArtifacts[0].topic || '').includes(fakeTok), false, 'topography artifact topic must redact secret');

  // Contextual suggestedFreeAnchor has exact 0px² overlap against every card + 32px chrome bar
  const probeRect = { x: snap.suggestedFreeAnchor.x, y: snap.suggestedFreeAnchor.y - 32, width: 460, height: 352 };
  for (const c of snap.cards) {
    const cFoot = { x: c.geometry.x, y: c.geometry.y - 32, width: c.geometry.width, height: c.geometry.height + 32 };
    assert.equal(overlapAreaPx2(probeRect, cFoot), 0, `suggestedFreeAnchor must not overlap ${c.id}`);
  }

  // Fallback when CanvasLayout is unavailable
  const fallbackRt = buildDeskToolsRuntime({ canvasLayout: null });
  fallbackRt.makeCard({ id: 'c-fb', x: 100, y: 120, width: 400, height: 200 });
  const fbSnap = fallbackRt.api.buildLiveDeskInspectSnapshot();
  assert.equal(fbSnap.topography, undefined);
  assert.deepEqual(plain(fbSnap.suggestedFreeAnchor), { x: 548, y: 120 });
});

// ============================================================================
// Test 2: Whole-Board-Aware annotate (placementIntent, update-in-place + Undo,
//         human mutex, autoAvoidOverlap, explicit geometry backward compat)
// ============================================================================

test('2. executeDeskToolCommand("annotate") solves contextual placement, updates in-place with 1-step Undo/Redo, enforces mutex, and preserves explicit geometry', () => {
  const rt = buildDeskToolsRuntime();
  rt.makeCard({ id: 'card-anchor-1', kind: 'file', title: '요금제 원본', x: 100, y: 140, width: 380, height: 240 });

  const flowSpecV1 = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '요금제 비교 흐름',
    nodes: [
      { id: 'n1', label: '기존 요금제', tone: 'neutral' },
      { id: 'n2', label: '신규 요금제', tone: 'primary' },
    ],
    edges: [{ from: 'n1', to: 'n2', label: '전환 검토' }],
  };

  // 2a. Contextual placement beside anchor (no explicit geometry)
  const firstRes = rt.api.executeDeskToolCommand('annotate', {
    kind: 'widget',
    undoGroupId: 'ugrp-place-1',
    placementIntent: {
      anchorIds: ['card-anchor-1'],
      relation: 'explain-beside',
      topic: 'q4-pricing',
    },
    spec: flowSpecV1,
  });
  assert.equal(firstRes.ok, true);
  assert.equal(Object.hasOwn(firstRes.result, 'warnings'), false, 'clean widget must not have warnings key');
  assert.equal(firstRes.result.placementDecision.action, 'place');
  assert.equal(firstRes.result.placementDecision.overlapPx2, 0);

  const firstId = firstRes.result.createdId;
  const firstCard = rt.dom.doc.getElementById(firstId);
  const firstGeom = rt.persistentEntityGeometry(firstCard);
  assert.equal(
    overlapAreaPx2(
      { x: firstGeom.x, y: firstGeom.y - 32, width: firstGeom.width, height: firstGeom.height + 32 },
      { x: 100, y: 108, width: 380, height: 272 },
    ),
    0,
    'contextual widget must not overlap anchor card or its chrome bar',
  );
  assert.equal(rt.dom.canvasLayer.querySelectorAll('.egd-widget-card').length, 1);

  // 2b. Update-in-place without duplicating + smooth size expansion + 1-step Undo/Redo
  const flowSpecV2 = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '요금제 비교 흐름 (확정안)',
    nodes: [
      { id: 'n1', label: '기존 요금제 분석', tone: 'neutral' },
      { id: 'n2', label: '신규 요금제 설계', tone: 'primary' },
      { id: 'n3', label: '고객 안내 반영', tone: 'good' },
      { id: 'n4', label: '정산 모니터링', tone: 'good' },
    ],
    edges: [
      { from: 'n1', to: 'n2', label: '차이 비교' },
      { from: 'n2', to: 'n3', label: '승인 통과' },
      { from: 'n3', to: 'n4', label: '지표 추적' },
    ],
  };

  const updateRes = rt.api.executeDeskToolCommand('annotate', {
    kind: 'widget',
    undoGroupId: 'ugrp-update-1',
    placementIntent: {
      anchorIds: ['card-anchor-1'],
      relation: 'update-existing',
      topic: 'q4-pricing',
    },
    spec: flowSpecV2,
  });
  assert.equal(updateRes.ok, true);
  assert.equal(updateRes.result.updatedExisting, true);
  assert.equal(updateRes.result.createdId, firstId, 'must update existing card ID in place');
  assert.equal(updateRes.result.placementDecision.action, 'update-existing');
  assert.equal(updateRes.result.placementDecision.updateCardId, firstId);
  assert.equal(rt.dom.canvasLayer.querySelectorAll('.egd-widget-card').length, 1, 'must NOT duplicate widget card');
  assert.equal(firstCard._widgetRecord.title, '요금제 비교 흐름 (확정안)');
  assert.equal(firstCard._widgetRecord.nodes.length, 4);
  const expandedGeom = rt.persistentEntityGeometry(firstCard);
  assert.ok(expandedGeom.width >= firstGeom.width, 'larger spec smoothly expands width when collision-free');
  assert.ok(rt.getSessionSaveCalls() >= 1, 'update-in-place must schedule session save');

  // 1-step Undo restores previous widget spec AND previous geometry
  const undoOutcome = rt.runUndo();
  assert.equal(undoOutcome.status, 'undone');
  assert.equal(firstCard._widgetRecord.title, '요금제 비교 흐름');
  assert.equal(firstCard._widgetRecord.nodes.length, 2);
  assert.deepEqual(rt.persistentEntityGeometry(firstCard), firstGeom);

  // 1-step Redo restores updated widget spec AND expanded geometry
  const redoOutcome = rt.runRedo();
  assert.equal(redoOutcome.status, 'redone');
  assert.equal(firstCard._widgetRecord.title, '요금제 비교 흐름 (확정안)');
  assert.equal(firstCard._widgetRecord.nodes.length, 4);
  assert.deepEqual(rt.persistentEntityGeometry(firstCard), expandedGeom);

  // 2c. Negative control: human interaction mutex blocks overwriting active card, spawns beside instead
  rt.state.agentCameraFollow.canAgentWriteCard = (id) => id !== firstId;
  const mutexRes = rt.api.executeDeskToolCommand('annotate', {
    kind: 'widget',
    placementIntent: {
      anchorIds: ['card-anchor-1'],
      relation: 'update-existing',
      topic: 'q4-pricing',
    },
    spec: flowSpecV1,
  });
  assert.equal(mutexRes.ok, true);
  assert.notEqual(mutexRes.result.createdId, firstId, 'human-locked card must never be overwritten');
  assert.equal(firstCard._widgetRecord.title, '요금제 비교 흐름 (확정안)', 'locked card content untouched');
  const mutexCardGeom = rt.persistentEntityGeometry(rt.dom.doc.getElementById(mutexRes.result.createdId));
  assert.equal(overlapAreaPx2(mutexCardGeom, expandedGeom), 0, 'fallback placement must avoid locked card');
  rt.state.agentCameraFollow.canAgentWriteCard = () => true;

  // 2d. Explicit geometry WITHOUT autoAvoidOverlap preserves exact coordinates (backward compat) + attaches non-breaking placementValidation
  const cleanCompareSpec = {
    widgetType: 'compare',
    title: '안 A vs 안 B',
    left: { heading: '안 A', points: ['빠른 적용'] },
    right: { heading: '안 B', points: ['낮은 위험'] },
  };
  const explicitRes = rt.api.executeDeskToolCommand('annotate', {
    kind: 'widget',
    geometry: { x: 110, y: 150, width: 420, height: 220 },
    spec: cleanCompareSpec,
  });
  assert.equal(explicitRes.ok, true);
  assert.equal(Object.hasOwn(explicitRes.result, 'warnings'), false, 'clean explicit widget has no warnings key');
  const explicitCard = rt.dom.doc.getElementById(explicitRes.result.createdId);
  assert.deepEqual(rt.persistentEntityGeometry(explicitCard), { x: 110, y: 150, width: 420, height: 220 });
  assert.equal(explicitRes.result.placementValidation?.ok, false, 'reports non-breaking collision telemetry');
  assert.ok(explicitRes.result.placementValidation.collisions.some((c) => c.cardId === 'card-anchor-1'));
  assert.ok(explicitRes.result.placementValidation.repairSuggestion?.geometry);

  // Explicit geometry WITH autoAvoidOverlap: true repairs collision automatically
  const repairedRes = rt.api.executeDeskToolCommand('annotate', {
    kind: 'widget',
    geometry: { x: 110, y: 150, width: 420, height: 220 },
    autoAvoidOverlap: true,
    spec: cleanCompareSpec,
  });
  assert.equal(repairedRes.ok, true);
  const repairedGeom = rt.persistentEntityGeometry(rt.dom.doc.getElementById(repairedRes.result.createdId));
  assert.notEqual(repairedGeom.x, 110, 'autoAvoidOverlap must move colliding card away from explicit collision');
  for (const existing of rt.dom.canvasLayer.querySelectorAll('.egd-canvas-card')) {
    if (existing.id === repairedRes.result.createdId) continue;
    const g = rt.persistentEntityGeometry(existing);
    assert.equal(
      overlapAreaPx2(
        { x: repairedGeom.x, y: repairedGeom.y - 32, width: repairedGeom.width, height: repairedGeom.height + 32 },
        { x: g.x, y: g.y - 32, width: g.width, height: g.height + 32 },
      ),
      0,
      `repaired card must not overlap ${existing.id}`,
    );
  }

  // 2e. Memo placementIntent & autoAvoidOverlap
  const memoRes = rt.api.executeDeskToolCommand('annotate', {
    kind: 'memo',
    text: '검토 메모',
    geometry: { x: 110, y: 150, width: 260, height: 160 },
    autoAvoidOverlap: true,
  });
  assert.equal(memoRes.ok, true);
  const memoGeom = rt.persistentEntityGeometry(rt.dom.doc.getElementById(memoRes.result.createdId));
  assert.equal(
    overlapAreaPx2(
      { x: memoGeom.x, y: memoGeom.y - 32, width: memoGeom.width, height: memoGeom.height + 32 },
      { x: 100, y: 108, width: 380, height: 272 },
    ),
    0,
    'memo with autoAvoidOverlap avoids anchor collision',
  );

  // 2f. Inner geometry audit warnings surface when defects exist, never when clean
  const warnRt = buildDeskToolsRuntime({
    visualWidgets: {
      ...VisualWidgets,
      auditWidgetInnerSpecGeometry: () => ({
        ok: false,
        warnings: [{ code: 'synthetic-inner-warning', message: '테스트 내부 여백 경고' }],
        defects: [],
      }),
    },
  });
  const warnRes = warnRt.api.executeDeskToolCommand('annotate', { kind: 'widget', spec: cleanCompareSpec });
  assert.equal(warnRes.ok, true);
  assert.equal(warnRes.result.warnings.length, 1);
  assert.equal(warnRes.result.warnings[0].code, 'synthetic-inner-warning');
});

// ============================================================================
// Test 3: Live Layer A DOM Inspector op === 'audit_visual' + Layer B bridge
// ============================================================================

test('3. executeDeskToolCommand("audit_visual") inspects live DOM/SVG geometry (PASS + overlap/HUD/chrome-bar FAIL + Layer B integration)', async () => {
  const rt = buildDeskToolsRuntime();
  const { doc, canvasLayer } = rt.dom;

  // Add visible HUD rail along top (0..44) and dock along bottom (840..900)
  const rail = doc.createElement('div');
  rail.id = 'egd-desk-rail';
  rail._customRect = { left: 0, top: 0, width: 1440, height: 44, right: 1440, bottom: 44 };
  rt.dom.documentElement.appendChild(rail);

  const dock = doc.createElement('div');
  dock.id = 'egd-dock';
  dock._customRect = { left: 520, top: 840, width: 400, height: 60, right: 920, bottom: 900 };
  rt.dom.documentElement.appendChild(dock);

  // 3a. Clean widget card (no overlaps, >= 11px font, real copy, clear of HUD)
  const cleanCard = rt.makeCard({ id: 'wgt-clean', kind: 'widget', title: '분기 매출 비교', x: 120, y: 120, width: 480, height: 260 });
  cleanCard._widgetRecord = { widgetType: 'diagram', variant: 'flow', title: '분기 매출 비교' };
  cleanCard._titleEl._customRect = { left: 136, top: 132, width: 220, height: 24, right: 356, bottom: 156 };
  cleanCard._titleEl.style.fontSize = '14px';

  const nodeA = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
  nodeA.setAttribute('class', 'egd-widget-flow-node');
  nodeA.setAttribute('data-node-id', 'n1');
  nodeA._customRect = { left: 140, top: 190, width: 140, height: 56, right: 280, bottom: 246 };
  const textA = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
  textA.textContent = '1분기 매출 12억';
  textA.style.fontSize = '12px';
  textA._customRect = { left: 152, top: 208, width: 116, height: 20, right: 268, bottom: 228 };
  nodeA.appendChild(textA);

  const edgeLbl = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
  edgeLbl.setAttribute('class', 'egd-widget-flow-edge-label');
  edgeLbl.textContent = '+25% 성장';
  edgeLbl.style.fontSize = '11px';
  edgeLbl._customRect = { left: 294, top: 208, width: 82, height: 20, right: 376, bottom: 228 };

  const nodeB = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
  nodeB.setAttribute('class', 'egd-widget-flow-node');
  nodeB.setAttribute('data-node-id', 'n2');
  nodeB._customRect = { left: 392, top: 190, width: 140, height: 56, right: 532, bottom: 246 };
  const textB = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
  textB.textContent = '2분기 매출 15억';
  textB.style.fontSize = '12px';
  textB._customRect = { left: 404, top: 208, width: 116, height: 20, right: 520, bottom: 228 };
  nodeB.appendChild(textB);

  cleanCard._contentEl.appendChild(nodeA);
  cleanCard._contentEl.appendChild(edgeLbl);
  cleanCard._contentEl.appendChild(nodeB);

  const cleanAudit = rt.api.executeDeskToolCommand('audit_visual', { cardId: 'wgt-clean' });
  assert.equal(cleanAudit.ok, true);
  assert.deepEqual(plain(cleanAudit.result.auditedCardIds), ['wgt-clean']);
  assert.equal(cleanAudit.result.geometryAudit.ok, true, JSON.stringify(cleanAudit.result.geometryAudit.defects));
  assert.equal(cleanAudit.result.geometryAudit.defects.length, 0);
  assert.equal(cleanAudit.result.geometryAudit.issues.length, 0);
  assert.ok(cleanAudit.result.geometryAudit.elements.length >= 4);
  assert.ok(cleanAudit.result.topographySummary && cleanAudit.result.topographySummary.cardCount === 1);

  // Feed directly into real Layer B runTwoLayerVisualAudit -> PASS
  let decisionCalls = 0;
  const twoLayerPass = await runTwoLayerVisualAudit({
    geometryAudit: cleanAudit.result.geometryAudit,
    goal: '1분기 대비 2분기 매출 성장 흐름을 한눈에 보여준다',
    evidenceItems: ['1분기 매출은 12억원이다', '2분기 매출은 15억원으로 25% 성장했다'],
    topographySummary: cleanAudit.result.topographySummary,
    decisionClient: {
      model: 'gemini-decision-2',
      async decide({ questions }) {
        decisionCalls += 1;
        const answers = {};
        for (const q of questions) {
          const val = q.name === 'board_placement'
            ? 'natural_contextual'
            : q.name === 'comprehension_3s'
              ? 'clear_3s'
              : q.name.endsWith('_grounded')
                ? 'grounded'
                : q.name.endsWith('_value')
                  ? 'essential'
                  : 'visual_fit';
          answers[q.name] = {
            type: 'choice',
            choice: val,
            confidence: 0.96,
            probabilities: [{ value: val, probability: 0.96 }],
          };
        }
        return { answers, latencyMs: 12 };
      },
    },
  });
  assert.equal(twoLayerPass.ok, true);
  assert.equal(twoLayerPass.pass, true);
  assert.equal(twoLayerPass.status, 'pass');
  assert.equal(decisionCalls, 1);

  // 3b. Negative control: overlapping inner edge label + tiny font + placeholder + HUD occlusion -> FAIL & Layer B fail-fast (0 API calls)
  const brokenCard = rt.makeCard({ id: 'wgt-broken', kind: 'widget', title: '깨진 도식', x: 120, y: 20, width: 480, height: 200 });
  brokenCard._widgetRecord = { widgetType: 'diagram', variant: 'flow', title: '깨진 도식' };
  brokenCard._titleEl._customRect = { left: 136, top: 28, width: 120, height: 22, right: 256, bottom: 50 };
  brokenCard._titleEl.style.fontSize = '13px';

  const bNode = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
  bNode.setAttribute('class', 'egd-widget-flow-node');
  bNode.setAttribute('data-node-id', 'bn1');
  bNode._customRect = { left: 150, top: 80, width: 140, height: 50, right: 290, bottom: 130 };
  const bText = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
  bText.textContent = 'TODO';
  bText.style.fontSize = '9px';
  bText._customRect = { left: 160, top: 94, width: 80, height: 16, right: 240, bottom: 110 };
  bNode.appendChild(bText);

  const collidingEdgeLbl = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
  collidingEdgeLbl.setAttribute('class', 'egd-widget-flow-edge-label');
  collidingEdgeLbl.textContent = '겹친 라벨';
  collidingEdgeLbl.style.fontSize = '11px';
  collidingEdgeLbl._customRect = { left: 200, top: 90, width: 100, height: 24, right: 300, bottom: 114 };

  brokenCard._contentEl.appendChild(bNode);
  brokenCard._contentEl.appendChild(collidingEdgeLbl);

  const brokenAudit = rt.api.executeDeskToolCommand('audit_visual', { cardId: 'wgt-broken' });
  assert.equal(brokenAudit.ok, true);
  assert.equal(brokenAudit.result.geometryAudit.ok, false);
  const codes = new Set(brokenAudit.result.geometryAudit.defects.map((d) => d.code));
  assert.equal(codes.has('inner_element_overlap'), true, 'must catch inner edge-label/node overlap');
  assert.equal(codes.has('unreadable_font'), true, 'must catch 9px unreadable font');
  assert.equal(codes.has('empty_placeholder'), true, 'must catch TODO placeholder copy');
  assert.equal(codes.has('hud_occlusion'), true, 'must catch top HUD rail occlusion');

  // Fail-fast: Layer B spends 0 API calls when Layer A fails
  let failFastCalls = 0;
  const twoLayerFail = await runTwoLayerVisualAudit({
    geometryAudit: brokenAudit.result.geometryAudit,
    goal: '도식 검증',
    evidenceItems: ['근거'],
    decisionClient: {
      async decide() {
        failFastCalls += 1;
        return { answers: {} };
      },
    },
  });
  assert.equal(twoLayerFail.ok, false);
  assert.equal(twoLayerFail.status, 'geometry_failed');
  assert.equal(failFastCalls, 0, 'Layer B must spend 0 decision calls when Layer A fails');

  // 3c. Multi-card audit merges elements with unique E1..En and remaps defect IDs
  const multiRes = rt.api.executeDeskToolCommand('audit_visual', { cardIds: ['wgt-clean', 'wgt-broken'] });
  assert.equal(multiRes.ok, true);
  assert.deepEqual(plain(multiRes.result.auditedCardIds), ['wgt-clean', 'wgt-broken']);
  const ids = multiRes.result.geometryAudit.elements.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'merged multi-card element IDs must be unique');
  assert.equal(multiRes.result.geometryAudit.ok, false);

  // 3d. Chrome bar 32px collision awareness: non-artboard vs artboard at 16px vertical gap
  const chromeRt = buildDeskToolsRuntime();
  const chromeLayer = chromeRt.dom.doc.createElement('div');
  chromeLayer.id = 'egd-card-chrome-layer';
  chromeRt.dom.documentElement.appendChild(chromeLayer);
  chromeRt.dom.documentElement.dataset.egdCardChromeLayer = '1';

  const topCard = chromeRt.makeCard({ id: 'top-1', kind: 'file', title: '상단 카드', x: 100, y: 100, width: 320, height: 200 });
  topCard._titleEl._customRect = { left: 112, top: 110, width: 120, height: 20, right: 232, bottom: 130 };
  const belowStd = chromeRt.makeCard({ id: 'below-std', kind: 'widget', title: '일반 위젯', x: 100, y: 316, width: 320, height: 180 });
  belowStd._widgetRecord = { widgetType: 'compare', title: '일반 위젯' };
  belowStd._titleEl._customRect = { left: 112, top: 326, width: 120, height: 20, right: 232, bottom: 346 };

  const stdAudit = chromeRt.api.executeDeskToolCommand('audit_visual', { cardId: 'below-std' });
  assert.equal(stdAudit.result.geometryAudit.ok, false, 'non-artboard 32px chrome bar must collide at 16px vertical gap');
  assert.ok(stdAudit.result.geometryAudit.defects.some((d) => d.code === 'outer_card_collision'));

  belowStd.remove();
  const belowArt = chromeRt.makeCard({
    id: 'below-art',
    kind: 'widget',
    title: '크롬리스 아트보드',
    x: 100,
    y: 316,
    width: 320,
    height: 180,
    extraClasses: ['egd-widget-card-artboard'],
  });
  belowArt._widgetRecord = { widgetType: 'diagram', variant: 'artboard', title: '크롬리스 아트보드' };
  belowArt._titleEl._customRect = { left: 112, top: 326, width: 140, height: 20, right: 252, bottom: 346 };
  const artAudit = chromeRt.api.executeDeskToolCommand('audit_visual', { cardId: 'below-art' });
  assert.equal(artAudit.result.geometryAudit.ok, true, 'chromeless artboard at 16px vertical gap has 0px² outer collision');

  // 3e. Missing card 404 & unavailable VisualAudit 503
  assert.equal(rt.api.executeDeskToolCommand('audit_visual', { cardId: 'no-such-card' }).status, 404);
  const noAuditRt = buildDeskToolsRuntime({ visualAudit: null });
  assert.equal(noAuditRt.api.executeDeskToolCommand('audit_visual', {}).status, 503);
  assert.ok(canvasLayer.isConnected);
});

// ============================================================================
// Test 4: Calm Virtual PC Host State (state.vpcHost) & P15 Provenance Helper
// ============================================================================

test('4. state.vpcHost enforces calm pc:owner default, host validation, XSS-safe DOM provenance, and P15 purged notice', async () => {
  const rt = buildDeskToolsRuntime();
  const vpc = rt.state.vpcHost;
  assert.ok(vpc, 'state.vpcHost must be initialized');
  assert.equal(vpc.OWNER_HOST_ID, 'pc:owner');
  assert.equal(vpc.getActiveHost(), 'pc:owner');
  assert.equal(vpc.PURGED_SOURCE_NOTICE, '출처 가상 PC 기록이 정리됨');
  assert.match(vpc.ISOLATION_NOTICE, /OS VM 격리 아님/);

  // Calm default owner desk: zero visible host-switch pill when no active VPC sessions exist
  const hostSlot = rt.dom.doc.createElement('div');
  rt.dom.documentElement.appendChild(hostSlot);
  assert.equal(vpc.renderHostSwitchPill(hostSlot, []), null);
  assert.equal(hostSlot.children.length, 0);

  // Invalid host IDs rejected without mutating state or DOM dataset
  for (const badId of ['../escape', 'vpc:UPPER', 'vpc:a', '__proto__', '', null, 'pc:other']) {
    const badRes = vpc.setActiveHost(badId);
    assert.equal(badRes.ok, false, `must reject invalid hostId: ${String(badId)}`);
    assert.equal(vpc.getActiveHost(), 'pc:owner');
  }
  assert.equal(rt.dom.documentElement.dataset.egdVpcHost, undefined);

  // Valid VPC switch updates state, dataset, and dispatches egd-vpc-host-change event
  const okSwitch = vpc.setActiveHost('vpc:work-alpha');
  assert.equal(okSwitch.ok, true);
  assert.equal(vpc.getActiveHost(), 'vpc:work-alpha');
  assert.equal(rt.dom.documentElement.dataset.egdVpcHost, 'vpc:work-alpha');
  const hostEv = rt.dom.dispatchedEvents.find((e) => e.type === 'egd-vpc-host-change');
  assert.ok(hostEv && hostEv.detail.hostId === 'vpc:work-alpha' && hostEv.detail.isOwner === false);

  // Active provenance badge: strictly DOM textContent (zero innerHTML), XSS payload neutralised
  const activeBadge = vpc.formatProvenanceBadge({
    originHost: 'vpc:work-alpha',
    resourceHost: 'pc:owner',
    status: 'active',
  });
  assert.equal(activeBadge.getAttribute('data-vpc-provenance-status'), 'active');
  assert.equal(activeBadge.getAttribute('data-origin-host'), 'vpc:work-alpha');
  assert.equal(activeBadge.getAttribute('data-resource-host'), 'pc:owner');
  assert.equal(activeBadge.children.map((c) => c.textContent).join(' '), '출처 vpc:work-alpha · 리소스 pc:owner');

  const xssBadge = vpc.formatProvenanceBadge({
    originHost: '<img src=x onerror=alert(1)>',
    resourceHost: 'pc:owner',
    status: 'active',
  });
  assert.equal(xssBadge.querySelectorAll('img').length, 0, 'provenance badge must NEVER parse HTML');

  // P15 purged provenance notice: honest notice without exposing purged data
  const purgedBadge = vpc.formatProvenanceBadge({
    originHost: 'vpc:retired-01',
    resourceHost: 'pc:owner',
    status: 'purged',
  });
  assert.equal(purgedBadge.classList.contains('egd-vpc-purged-notice'), true);
  assert.equal(purgedBadge.getAttribute('data-vpc-provenance-status'), 'purged');
  assert.equal(purgedBadge.textContent, '출처 가상 PC 기록이 정리됨');

  // Host switch pill renders calm owner + active sessions and ignores purged/invalid entries
  vpc.setActiveHost('pc:owner');
  const pill = vpc.renderHostSwitchPill(hostSlot, [
    { vpcId: 'vpc:work-alpha', label: '리서치 세션', status: 'active' },
    { vpcId: 'vpc:purged-old', label: '삭제됨', status: 'purged' },
    { vpcId: 'bad-id', label: '무시', status: 'active' },
  ]);
  assert.ok(pill);
  const btns = pill.querySelectorAll('.egd-vpc-host-pill-btn');
  assert.equal(btns.length, 2, 'only pc:owner + 1 active valid VPC session');
  assert.equal(btns[0].getAttribute('aria-pressed'), 'true');
  assert.equal(btns[1].getAttribute('aria-pressed'), 'false');
  btns[1].click();
  assert.equal(vpc.getActiveHost(), 'vpc:work-alpha');
  assert.equal(btns[1].getAttribute('aria-pressed'), 'true');

  // fetchSessions filters invalid entries and handles failure gracefully
  const fetched = await vpc.fetchSessions(async () => ({
    json: async () => ({
      sessions: [
        { vpcId: 'vpc:team-01', label: '팀 분석', status: 'active' },
        { vpcId: 'invalid/id', label: 'bad', status: 'active' },
      ],
    }),
  }));
  assert.equal(fetched.ok, true);
  assert.equal(fetched.sessions.length, 1);
  assert.equal(fetched.sessions[0].vpcId, 'vpc:team-01');

  const failedFetch = await vpc.fetchSessions(async () => { throw new Error('offline'); });
  assert.equal(failedFetch.ok, false);
  assert.deepEqual(plain(failedFetch.sessions), []);
});

// ============================================================================
// Test 5: Opt-in EGDESK_NATIVE_MACOS_TRAFFIC_LIGHTS (default OFF) + Headless Gecko CSS/Audit proof
// ============================================================================

test('5. EGDESK_NATIVE_MACOS_TRAFFIC_LIGHTS defaults OFF and sets data-egd-native-traffic-lights="1" only when opt-in ON', () => {
  const blockSrc = sliceBetween(
    SURFACE_SRC,
    '  function isNativeMacOSTrafficLightsEnabled(',
    '  // Four compact host-resource readouts',
  );
  const runFlag = (envVal) => {
    const dom = createInteractiveMockDom();
    const el = (tag, attrs = {}, ...kids) => {
      const n = dom.doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'class') n.className = v;
        else if (k === 'onclick') n.addEventListener('click', v);
        else n.setAttribute(k, v);
      }
      for (const ch of kids) if (ch) n.appendChild(ch);
      return n;
    };
    const ctx = {
      document: dom.doc,
      el,
      handleWindowControl() {},
      globalThis: { Services: { env: { get: (k) => (k === 'EGDESK_NATIVE_MACOS_TRAFFIC_LIGHTS' ? envVal : '') } } },
    };
    const api = vm.runInNewContext(`${blockSrc}\n({ isNativeMacOSTrafficLightsEnabled, syncNativeMacOSTrafficLightsFlag, buildWindowControls })`, ctx);
    const controls = api.buildWindowControls();
    return {
      enabled: api.isNativeMacOSTrafficLightsEnabled(),
      attr: dom.documentElement.dataset.egdNativeTrafficLights,
      controlsId: controls.id,
      buttonCount: controls.children.length,
    };
  };

  // Default OFF
  const offDefault = runFlag('');
  assert.equal(offDefault.enabled, false);
  assert.equal(offDefault.attr, undefined);
  assert.equal(offDefault.controlsId, 'egd-window-controls');
  assert.equal(offDefault.buttonCount, 3);

  // Explicit off
  assert.equal(runFlag('off').enabled, false);
  assert.equal(runFlag('off').attr, undefined);

  // Opt-in ON
  const onOptIn = runFlag('on');
  assert.equal(onOptIn.enabled, true);
  assert.equal(onOptIn.attr, '1');
});

test('6. Headless Gecko: token-only Wave 2B CSS, live rendered widget VisualAudit PASS, VPC pills, and opt-in traffic lights', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'wave2b-overlay-gecko-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const widgetsSrc = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/EGDeskVisualWidgets.sys.mjs'), 'utf8');
  const auditSrc = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/EGDeskVisualAudit.sys.mjs'), 'utf8');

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

    // 1) Window controls visibility toggle under data-egd-native-traffic-lights
    const winControls = document.createElement('div');
    winControls.id = 'egd-window-controls';
    winControls.innerHTML = '<button class="egd-window-control egd-window-control-close"></button>';
    document.body.append(winControls);
    const controlsDisplayDefault = getComputedStyle(winControls).display;
    document.documentElement.dataset.egdNativeTrafficLights = '1';
    const controlsDisplayNativeOn = getComputedStyle(winControls).display;
    delete document.documentElement.dataset.egdNativeTrafficLights;

    // 2) VPC host pill & P15 purged notice token resolution
    const pill = document.createElement('div');
    pill.className = 'egd-vpc-host-pill';
    const btnOwner = document.createElement('button');
    btnOwner.className = 'egd-vpc-host-pill-btn';
    btnOwner.setAttribute('aria-pressed', 'true');
    btnOwner.textContent = '내 PC';
    pill.append(btnOwner);
    const purged = document.createElement('span');
    purged.className = 'egd-vpc-provenance-chip egd-vpc-purged-notice';
    purged.textContent = '출처 가상 PC 기록이 정리됨';
    document.body.append(pill, purged);

    // 3) Render live compare matrix & flow diagram widgets and run real Layer A VisualAudit in Gecko
    const matrixSpec = {
      widgetType: 'compare',
      variant: 'matrix',
      title: '실반영 검증 매트릭스',
      columns: ['현재 상태', '목표 기준', '검증 결과'],
      rows: [
        { label: '표 여백', cells: [{ text: '가로 스크롤 보호' }, { text: '최소 96px 열' }, { text: '통과', tone: 'good' }], recommended: true },
        { label: '라벨 크기', cells: [{ text: '11px 이상' }, { text: '겹침 0px²' }, { text: '통과', tone: 'good' }] },
      ],
    };
    const flowSpec = {
      widgetType: 'diagram',
      variant: 'flow',
      title: '시각 자기검증 2계층 흐름',
      nodes: [
        { id: 'a', label: '1계층 기하 감사', tone: 'primary' },
        { id: 'b', label: '2계층 블라인드 비평', tone: 'good' },
      ],
      edges: [{ from: 'a', to: 'b', label: '통과 시 전달' }],
    };

    const matrixRec = Widgets.computeWidgetRecommendedSize(matrixSpec);
    const matrixCard = document.createElement('section');
    matrixCard.id = 'gecko-matrix';
    matrixCard.className = 'egd-canvas-card egd-widget-card egd-widget-card-compare';
    matrixCard.style.cssText = `position:fixed; left:40px; top:80px; width:${matrixRec.width}px; height:${matrixRec.height}px;`;
    matrixCard.append(Widgets.renderVisualWidget(document, matrixSpec).element);

    const flowRec = Widgets.computeWidgetRecommendedSize(flowSpec);
    const flowCard = document.createElement('section');
    flowCard.id = 'gecko-flow';
    flowCard.className = 'egd-canvas-card egd-widget-card egd-widget-card-diagram';
    flowCard.style.cssText = `position:fixed; left:${60 + matrixRec.width}px; top:80px; width:${flowRec.width}px; height:${flowRec.height}px;`;
    flowCard.append(Widgets.renderVisualWidget(document, flowSpec).element);

    document.body.append(matrixCard, flowCard);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const wrap = matrixCard.querySelector('.egd-widget-matrix-wrap');
    const wrapCS = getComputedStyle(wrap);
    const edgeLabel = flowCard.querySelector('.egd-widget-flow-edge-label');
    const edgeLabelCS = getComputedStyle(edgeLabel);

    const flowInv = Audit.extractVisualElementInventory(flowCard, { cardId: 'gecko-flow', zoom: 1 });
    const flowAudit = Audit.auditVisualRegionGeometry(flowInv, {
      neighborCardRects: [{ id: 'gecko-matrix', rect: matrixCard.getBoundingClientRect() }],
    });

    const rawMatrixInv = Audit.extractVisualElementInventory(matrixCard, { cardId: 'gecko-matrix', zoom: 1 });
    // Mirror overlay audit_visual's non-visual <col> filter
    const filteredMatrixEls = rawMatrixInv.elements.filter((item) => item.tag !== 'col' && item.role !== 'table-col');
    const matrixAudit = Audit.auditVisualRegionGeometry(
      { ...rawMatrixInv, elements: filteredMatrixEls, elementCount: filteredMatrixEls.length },
      { neighborCardRects: [{ id: 'gecko-flow', rect: flowCard.getBoundingClientRect() }] },
    );

    return {
      controlsDisplayDefault,
      controlsDisplayNativeOn,
      pillBg: getComputedStyle(pill).backgroundColor,
      purgedBg: getComputedStyle(purged).backgroundColor,
      wrapOverflowX: wrapCS.overflowX,
      wrapBoxSizing: wrapCS.boxSizing,
      edgeLabelFontSizePx: parseFloat(edgeLabelCS.fontSize),
      flowAuditOk: flowAudit.ok,
      flowAuditDefects: flowAudit.defects,
      flowAuditElements: flowAudit.elements.length,
      matrixAuditOk: matrixAudit.ok,
      matrixAuditDefects: matrixAudit.defects,
      matrixAuditElements: matrixAudit.elements.length,
    };
  }, SURFACE_CSS, widgetsSrc, auditSrc);

  assert.notEqual(res.controlsDisplayDefault, 'none', '#egd-window-controls stays visible by default');
  assert.equal(res.controlsDisplayNativeOn, 'none', '#egd-window-controls hides when data-egd-native-traffic-lights="1"');
  assert.notEqual(res.pillBg, 'rgba(0, 0, 0, 0)', '.egd-vpc-host-pill resolves solid token background');
  assert.notEqual(res.purgedBg, 'rgba(0, 0, 0, 0)', '.egd-vpc-purged-notice resolves solid token background');
  assert.equal(res.wrapOverflowX, 'auto');
  assert.equal(res.wrapBoxSizing, 'border-box');
  assert.ok(res.edgeLabelFontSizePx >= 11, `diagram edge label font size must be >= 11px, got ${res.edgeLabelFontSizePx}`);
  assert.equal(res.flowAuditOk, true, `live Gecko flow audit defects: ${JSON.stringify(res.flowAuditDefects)}`);
  assert.ok(res.flowAuditElements >= 3);
  assert.equal(res.matrixAuditOk, true, `live Gecko matrix audit defects: ${JSON.stringify(res.matrixAuditDefects)}`);
  assert.ok(res.matrixAuditElements >= 6);
});

// ============================================================================
// Test 7: Wiring, SKILL.md rules budget, and Frozen Contract 0B Proof
// ============================================================================

test('7. Overlay VisualAudit import, SKILL.md budget/content, and frozen contracts 0B diff', () => {
  // VisualAudit module cleanly imported next to VisualWidgets
  assert.match(SURFACE_SRC, /EGDeskVisualAudit\.sys\.mjs/);

  // SKILL.md documents placementIntent & desk_audit_visual while staying within 8000B rules budget
  const skillMd = fs.readFileSync(SKILL_MD_PATH, 'utf8');
  assert.match(skillMd, /placementIntent/);
  assert.match(skillMd, /desk_audit_visual/);
  assert.match(skillMd, /POST \/v1\/desk\/visual-audit/);
  assert.match(skillMd, /gemini-decision-2/);

  const rules = loadEgdeskWorkingRules();
  const totalBytes = rules.sections.reduce((sum, s) => sum + Buffer.byteLength(s.text, 'utf8'), 0);
  assert.ok(
    totalBytes <= EGDESK_GUIDANCE_RULES_BUDGET_BYTES,
    `extracted working rules (${totalBytes}B) must stay <= ${EGDESK_GUIDANCE_RULES_BUDGET_BYTES}B`,
  );

  // Frozen contracts have 0B diff
  for (const frozenPath of [
    'apps/firefox-ui-demo/helper/egdesk-desk-http.mjs',
    'apps/firefox-ui-demo/helper/egdesk-mcp-stdio.mjs',
    'apps/firefox-ui-demo/overlay/resources/EGDeskBrowserChrome.sys.mjs',
  ]) {
    const diff = execFileSync('git', ['diff', '--', frozenPath], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(diff, '', `${frozenPath} must have 0B diff`);
  }
  const cssHunks = execFileSync('git', ['diff', '--unified=0', '--', 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  for (const m of cssHunks.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    assert.ok(Number(m[1]) > 17856, `CSS hunk at L${m[1]} violates frozen L1..17856`);
  }
});
