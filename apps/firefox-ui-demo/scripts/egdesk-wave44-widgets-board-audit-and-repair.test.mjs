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
import {
  createDeskToolsHttpHandler,
  validateDeskAnnotatePayload,
  validateDeskVisualAuditPayload,
} from '../helper/egdesk-desk-tools-http.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const SURFACE_JS_PATH = path.join(APP_ROOT, 'overlay/JS/eg-desk-surface.uc.js');
const SURFACE_CSS_PATH = path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css');

const SURFACE_SRC = fs.readFileSync(SURFACE_JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const SURFACE_CSS = fs.readFileSync(SURFACE_CSS_PATH, 'utf8').replace(/\r\n/g, '\n');

// ---------------------------------------------------------------------------
// Test Helpers: Interactive Mock DOM + Overlay Slice Harness
// ---------------------------------------------------------------------------

function createMockDom({ viewportWidth = 1440, viewportHeight = 900 } = {}) {
  const byId = new Map();
  let activeElement = null;

  function makeNode(tag, ns = null) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const dataset = {};
    const styleMap = new Map();
    const style = new Proxy(
      {
        _map: styleMap,
        setProperty(k, v) {
          styleMap.set(k, String(v));
          const camel = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          styleMap.set(camel, String(v));
        },
        removeProperty(k) {
          const prev = styleMap.get(k) || '';
          styleMap.delete(k);
          const camel = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          styleMap.delete(camel);
          return prev;
        },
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
        [Symbol.iterator]() { return classes.values(); },
      },
      setAttribute(k, v) {
        const str = String(v);
        attrs.set(k, str);
        if (k === 'id') node.id = str;
        else if (k === 'class') node.className = str;
        else if (k === 'disabled') node.disabled = true;
        else if (k === 'hidden') node.hidden = true;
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
        else if (k === 'disabled') node.disabled = false;
        else if (k === 'hidden') node.hidden = false;
        else if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete dataset[camel];
        }
      },
      focus() { activeElement = node; },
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
      replaceChildren(...items) {
        for (const ch of [...node.children]) node.removeChild(ch);
        for (const item of items) if (item) node.appendChild(item);
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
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
        if (node.disabled) return;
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
        const parts = String(selector || '').split(',').map(s => s.trim()).filter(Boolean);
        return parts.some((sel) => {
          if (sel.includes(' > ')) {
            const [parentSel, childSel] = sel.split(' > ').map(s => s.trim());
            return Boolean(node.parentNode && node.parentNode.matches(parentSel) && node.matches(childSel));
          }
          if (sel.includes(' ')) {
            const tokens = sel.split(/\s+/).filter(Boolean);
            const leafSel = tokens[tokens.length - 1];
            if (!node.matches(leafSel)) return false;
            let anc = node.parentNode;
            let tIdx = tokens.length - 2;
            while (anc && tIdx >= 0) {
              if (anc.matches?.(tokens[tIdx])) tIdx -= 1;
              anc = anc.parentNode;
            }
            return tIdx < 0;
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
          const classMatches = [...rest.matchAll(/\.([\w-]+)/g)].map(m => m[1]);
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
    get activeElement() { return activeElement || documentElement; },
    createElement: (tag) => makeNode(tag),
    createElementNS: (ns, tag) => makeNode(tag, ns),
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    querySelector: (sel) => documentElement.querySelector(sel),
  };

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    getComputedStyle: (el) => ({
      display: el?.style?.display || 'block',
      visibility: el?.style?.visibility || 'visible',
      opacity: el?.style?.opacity || '1',
      fontSize: el?.style?.fontSize || el?.getAttribute?.('font-size') || '12px',
    }),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
  };

  return { doc, win, documentElement, canvasLayer, makeNode };
}

function rectOverlapPx2(a, b, margin = 0) {
  const ax1 = a.x ?? a.left ?? 0;
  const ay1 = a.y ?? a.top ?? 0;
  const ax2 = a.right ?? (ax1 + (a.width ?? 0));
  const ay2 = a.bottom ?? (ay1 + (a.height ?? 0));
  const bx1 = b.x ?? b.left ?? 0;
  const by1 = b.y ?? b.top ?? 0;
  const bx2 = b.right ?? (bx1 + (b.width ?? 0));
  const by2 = b.bottom ?? (by1 + (b.height ?? 0));
  const ox = Math.min(ax2 + margin, bx2) - Math.max(ax1 - margin, bx1);
  if (ox <= 0) return 0;
  const oy = Math.min(ay2 + margin, by2) - Math.max(ay1 - margin, by1);
  if (oy <= 0) return 0;
  return ox * oy;
}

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
        if (pDepth === 0) { scan += 1; break; }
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
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; idx += 1; } continue; }
    if (inStr) { if (ch === '\\') { idx += 1; continue; } if (ch === inStr) inStr = null; continue; }
    if (ch === '/' && next === '/') { inLineComment = true; idx += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; idx += 1; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, idx + 1);
    }
  }
  throw new Error(`unbalanced block for: ${startMarker}`);
}

function buildOverlayAnnotateAuditRuntime({ viewportWidth = 1440, viewportHeight = 900, onSpawnWidget = null } = {}) {
  const dom = createMockDom({ viewportWidth, viewportHeight });
  const { doc, win, canvasLayer } = dom;
  const zone2Src = sliceBetween(
    SURFACE_SRC,
    '  function isDeskCanvasCard(',
    '  async function handleDeskCommandBridgeEvent(',
  );
  const applyGeomSrc = extractBalancedBlock(SURFACE_SRC, '  function applyPersistentEntityGeometry(');

  let seq = 1;
  const persistentEntityGeometry = (el) => ({
    x: Number.parseFloat(el.style.left) || 0,
    y: Number.parseFloat(el.style.top) || 0,
    width: Number.parseFloat(el.style.width) || 320,
    height: Number.parseFloat(el.style.height) || 240,
  });

  const framesList = [];
  const connectorsList = [];

  const state = {
    zoom: 1,
    pan: { x: 0, y: 0 },
    activeEntity: null,
    activeAgendaId: 'board-main',
    entityFrames: {
      listFrames: () => framesList.map(f => ({ ...f, cardIds: [...f.cardIds] })),
      getFrameForCard: (cid) => framesList.find(f => f.cardIds.includes(cid)) || null,
    },
    canvasConnectors: {
      list: () => connectorsList.map(c => ({ ...c })),
      syncAll() {},
    },
    cardChromeLayer: { syncNow() {} },
    recordAtomicUndoGroup(undoGroupId) {
      return { undoGroupId: undoGroupId || `ugrp-${seq++}` };
    },
  };

  const spawnVisualWidgetCard = ({ id, spec, geometry } = {}) => {
    const card = doc.createElement('section');
    card.id = id || `wgt-${seq++}`;
    card.className = `egd-canvas-card egd-desk-window egd-widget-card egd-widget-card-${spec.widgetType}`;
    if (spec.variant === 'artboard') card.classList.add('egd-widget-card-artboard');
    card.dataset.widgetType = spec.widgetType;
    card.dataset.widgetVariant = spec.variant || '';
    card._widgetRecord = JSON.parse(JSON.stringify(spec));
    const g = geometry || { x: 180, y: 140, width: 460, height: 280 };
    card.style.left = `${g.x}px`;
    card.style.top = `${g.y}px`;
    card.style.width = `${g.width}px`;
    card.style.height = `${g.height}px`;
    const body = doc.createElement('div');
    body.className = 'egd-card-body egd-widget-card-body';
    const rendered = VisualWidgets.renderVisualWidget(doc, spec);
    if (rendered.ok) body.appendChild(rendered.element);
    card.appendChild(body);
    card._renderWidgetRecord = (nextSpec) => {
      card._widgetRecord = JSON.parse(JSON.stringify(nextSpec));
      const r = VisualWidgets.renderVisualWidget(doc, nextSpec);
      if (!r.ok) return false;
      body.replaceChildren(r.element);
      return true;
    };
    canvasLayer.appendChild(card);
    if (typeof onSpawnWidget === 'function') onSpawnWidget(card, body, spec);
    return card;
  };

  const sandbox = {
    window: win,
    document: doc,
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    JSON,
    RegExp,
    Error,
    CSS: { escape: (s) => String(s) },
    state,
    CanvasLayout,
    TextSanitizer,
    VisualAudit,
    VisualWidgets,
    cloneJson: (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))),
    canvasLayoutModule: () => CanvasLayout,
    persistentEntityGeometry,
    getCardTitle: (el) => el?._widgetRecord?.title || el?.title || el?.id || '',
    getCardKind: (el) => (el?.classList?.contains?.('egd-widget-card') ? 'widget' : 'browser'),
    cardKindForPersistence: (el) => (el?.classList?.contains?.('egd-widget-card') ? 'widget' : 'browser'),
    isCardFullscreen: () => false,
    isCardHumanLocked: () => false,
    focusCanvasCard: () => {},
    markAgendaDirty: () => {},
    refreshDeskMinimap: () => {},
    scheduleDeskSessionSave: () => {},
    syncCardChromeLayer: () => {},
    syncCanvasConnectors: () => {},
    spawnVisualWidgetCard,
    spawnMemoCard: () => null,
    createCanvasShape: () => null,
    updateCanvasShapeGeometry: () => {},
    serializeShapeState: () => null,
    retargetRestoredEntityId: () => {},
    cardDisplayName: (el) => el?.id || '',
    entityLayoutBounds: persistentEntityGeometry,
    canvasViewportRect: () => ({ left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight }),
    isCanvasLayerCard: (el) => Boolean(el && el.parentNode === canvasLayer && el.classList?.contains?.('egd-canvas-card')),
    readCardTitle: (el) => el?._widgetRecord?.title || el?.id || '',
    openBrowserCard: () => null,
    syncAllEntityFrames: () => {},
  };

  vm.runInNewContext(
    `${applyGeomSrc}\n${zone2Src}\nglobalThis.__execute = executeDeskToolCommand;\nglobalThis.__collectTopo = collectLiveDeskTopographyState;\n`,
    sandbox,
  );

  return {
    dom,
    state,
    framesList,
    connectorsList,
    execute: sandbox.__execute,
    collectTopo: sandbox.__collectTopo,
  };
}

// ============================================================================
// DELIVERABLE 1.1: compare:table / compare:matrix Long Korean Header Wrapping
// ============================================================================

test('D1.1 compare:matrix wraps long 20–40 char Korean headers cleanly, accounts for height, and overrides matrix-label 42% in VISQAFIX', () => {
  const shortSpec = {
    widgetType: 'compare',
    variant: 'matrix',
    title: '짧은 헤더 표',
    columns: ['속도', '안정성', '비용'],
    rows: [
      { label: '안 A', recommended: true, cells: [{ text: '빠름', tone: 'good' }, { text: '높음', tone: 'good' }, { text: '낮음', tone: 'good' }] },
      { label: '안 B', cells: [{ text: '보통', tone: 'neutral' }, { text: '보통', tone: 'neutral' }, { text: '보통', tone: 'neutral' }] },
    ],
  };

  const longHeaderSpec = {
    widgetType: 'compare',
    variant: 'table',
    title: '긴 한국어 헤더 비교 매트릭스',
    columns: [
      '실시간 게코 시각 검증 및 다중 보드 격리 자동 점검 결과',
      '엔터프라이즈 보안 정책 준수 및 민감정보 마스킹 범위',
      '운영 자동화 전환 후 주간 평균 처리 시간 단축 효과',
    ],
    rows: shortSpec.rows,
  };

  const shortRec = VisualWidgets.computeWidgetRecommendedSize(shortSpec);
  const longRec = VisualWidgets.computeWidgetRecommendedSize(longHeaderSpec);
  assert.ok(
    longRec.height > shortRec.height,
    `Wrapped multi-line Korean headers must increase recommended height (${longRec.height} > ${shortRec.height})`,
  );

  const dom = createMockDom();
  const shortRendered = VisualWidgets.renderVisualWidget(dom.doc, shortSpec);
  const longRendered = VisualWidgets.renderVisualWidget(dom.doc, longHeaderSpec);
  assert.equal(shortRendered.ok, true);
  assert.equal(longRendered.ok, true);

  // Short headers still stay single-line nowrap
  const shortThs = shortRendered.element.querySelectorAll('thead th');
  for (const th of shortThs) {
    assert.equal(th.style.getPropertyValue('white-space'), 'nowrap');
  }

  // Long 20-40 char Korean headers wrap cleanly (NOT nowrap!)
  const longThs = longRendered.element.querySelectorAll('thead th');
  assert.equal(longThs.length, 4);
  for (let i = 1; i < longThs.length; i += 1) {
    const th = longThs[i];
    assert.equal(th.style.getPropertyValue('white-space'), 'normal', `long Korean header col ${i} must NOT force nowrap`);
    assert.equal(th.style.getPropertyValue('word-break'), 'keep-all');
    assert.equal(th.style.getPropertyValue('overflow-wrap'), 'break-word');
    assert.equal(th.style.getPropertyValue('line-height'), '1.3');
  }

  // VISQAFIX CSS overrides conflicting .egd-widget-matrix-label { width: 42% } when colgroup governs geometry
  const visStart = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visEnd = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  const visBlock = SURFACE_CSS.slice(visStart, visEnd);
  assert.match(visBlock, /Track A2: Visual Widgets Polish/);
  assert.match(visBlock, /\.egd-widget-matrix:has\([^)]*colgroup[^)]*\)\s+\.egd-widget-matrix-label\s*\{[^}]*width:\s*auto;/s);
});

// ============================================================================
// DELIVERABLE 1.2: chart:kpi Alias + Dynamic Multi-Line KPI Height
// ============================================================================

test('D1.2 chart:kpi / metric / kpi-grid aliases normalize to metrics and compute dynamic multi-line KPI height', () => {
  for (const alias of ['kpi', 'metric', 'kpi-grid', 'KPI']) {
    const checked = VisualWidgets.validateVisualWidgetSpec({
      widgetType: 'chart',
      variant: alias,
      title: '핵심 운영 KPI',
      items: [
        { label: '시각 감사 통과율', value: '99.4%', delta: '+3.1%p', tone: 'good' },
        { label: '평균 배치 응답', value: '14ms', delta: '-6ms', tone: 'primary' },
      ],
    });
    assert.equal(checked.ok, true, `variant "${alias}" must validate`);
    assert.equal(checked.widget.variant, 'metrics', `variant "${alias}" must normalize to "metrics" (never bar!)`);
    assert.equal(checked.widget.items[0].value, '99.4%', 'string KPI value must never degrade to numeric 0');
  }

  // Dynamic multi-line KPI height: long multi-line Korean labels/values/deltas grow taller than 1-line KPI tiles
  const shortKpi = {
    widgetType: 'chart',
    variant: 'kpi',
    title: '단일 줄 KPI',
    items: [
      { label: '통과율', value: '100%', delta: '+1%p' },
      { label: '지연', value: '12ms', delta: '-2ms' },
      { label: '오류', value: '0건', delta: '유지' },
      { label: '커버리지', value: '98%', delta: '+2%p' },
    ],
  };
  const tallMultiLineKpi = {
    widgetType: 'chart',
    variant: 'kpi',
    title: '장문 다중 줄 KPI 지표',
    items: [
      { label: '주간 자동화 시각 자기검증 전체 통과율 추이 지표', value: '12,480,000원 (전월 대비 달성)', delta: '+18.4%p 목표 초과 달성 기록' },
      { label: '다중 보드 격리 세션 평균 전환 지연 시간 측정값', value: '14.2ms / 99th 28.5ms', caption: '기존 대비 42% 단축 확인 완료' },
      { label: '엔터프라이즈 감사 로그 무결성 검증 완료 건수', value: '1,248,920건 정상 처리', delta: '누락 0건 · 실시간 동기화' },
      { label: '외부 공유 승인 영수증 사용자 확인 응답 평균', value: '평균 4.8초 내 확정 완료', delta: '반려 후 재시도 100% 복구' },
    ],
  };

  const shortRec = VisualWidgets.computeWidgetRecommendedSize(shortKpi);
  const tallRec = VisualWidgets.computeWidgetRecommendedSize(tallMultiLineKpi);
  assert.ok(
    tallRec.height > shortRec.height + 40,
    `Multi-line KPI cards must grow dynamically beyond fixed 88px/row (${tallRec.height} vs ${shortRec.height})`,
  );

  // Caption fallback on KPI items is preserved onto delta
  const checkedTall = VisualWidgets.validateVisualWidgetSpec(tallMultiLineKpi);
  assert.equal(checkedTall.ok, true);
  assert.ok(checkedTall.widget.items[1].delta.includes('42%'), 'caption fallback should populate KPI delta');

  // CSS rules inside EGD-DESIGN-V9-VISQAFIX prevent overflow on metric tiles & values
  const visBlock = SURFACE_CSS.slice(
    SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */'),
    SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */'),
  );
  assert.match(visBlock, /\.egd-widget-metric-tile[^{]*\{[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere;/s);
  assert.match(visBlock, /\.egd-widget-metric-value[^{]*\{[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere;/s);
});

// ============================================================================
// DELIVERABLE 1.3: diagram:flow / diagram:graph 5+ Rank Topology & Readable Font
// ============================================================================

test('D1.3 diagram:flow / diagram:graph preserves 5–8 rank topological order without backwards diagonal tangles and never shrinks SVG text below 11px', () => {
  // 1) Scrambled 6-stage linear pipeline: topological serpentine MUST put s1->s2->s3 (L->R) then s4->s5->s6 (R->L)
  const scrambled6Chain = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '6단계 배포 파이프라인',
    nodes: [
      { id: 's5', label: '5단계 카나리', sublabel: '10% 트래픽' },
      { id: 's2', label: '2단계 빌드', sublabel: '아티팩트 생성' },
      { id: 's6', label: '6단계 전면 반영', sublabel: '모니터링 완료' },
      { id: 's1', label: '1단계 명세', sublabel: '요구사항 확정' },
      { id: 's4', label: '4단계 시각 감사', sublabel: '게코 0결함' },
      { id: 's3', label: '3단계 통합 검증', sublabel: '회귀 테스트' },
    ],
    edges: [
      { from: 's1', to: 's2', label: '명세 확정' },
      { from: 's2', to: 's3', label: '빌드 산출물' },
      { from: 's3', to: 's4', label: '검증 통과' },
      { from: 's4', to: 's5', label: '감사 승인' },
      { from: 's5', to: 's6', label: '안정화 확인' },
    ],
  };

  const chainAudit = VisualWidgets.auditWidgetInnerSpecGeometry(scrambled6Chain);
  assert.equal(chainAudit.ok, true, `6-stage chain audit failed: ${JSON.stringify(chainAudit.defects)}`);
  const byId = new Map(chainAudit.nodeRects.map(n => [n.id, n]));

  // Band 0 (top row): s1 < s2 < s3 horizontally
  assert.equal(byId.get('s1').y, byId.get('s2').y);
  assert.equal(byId.get('s2').y, byId.get('s3').y);
  assert.ok(byId.get('s1').x < byId.get('s2').x && byId.get('s2').x < byId.get('s3').x, 'Band 0 flows left-to-right s1->s2->s3');
  // Band 1 (bottom row): serpentine right-to-left s4 (below s3!) -> s5 -> s6
  assert.ok(byId.get('s4').y > byId.get('s3').y, 's4 drops cleanly below s3');
  assert.equal(byId.get('s4').y, byId.get('s5').y);
  assert.equal(byId.get('s5').y, byId.get('s6').y);
  assert.ok(byId.get('s4').x > byId.get('s5').x && byId.get('s5').x > byId.get('s6').x, 'Band 1 serpentine flows right-to-left s4->s5->s6 (no diagonal cross-back!)');
  // Turn edge s3 -> s4 stays on the right side (not diagonal across the whole chart)
  assert.ok(Math.abs((byId.get('s3').x + byId.get('s3').width / 2) - (byId.get('s4').x + byId.get('s4').width / 2)) < 80);

  // 2) Scrambled 6-rank branching DAG: EVERY forward edge u -> v MUST satisfy y(u) < y(v)
  const branching6RankDag = {
    widgetType: 'diagram',
    variant: 'graph',
    title: '6계층 분기 아키텍처',
    nodes: [
      { id: 'r5_done', label: '최종 감사 완료' },
      { id: 'r2_core', label: '코어 오케스트레이터' },
      { id: 'r0_in', label: '사용자 요청 수신' },
      { id: 'r3_db', label: '영속 저장소 기록' },
      { id: 'r1_auth', label: '권한 정책 검증' },
      { id: 'r4_emit', label: '실시간 이벤트 발행' },
      { id: 'r1_cache', label: '캐시 컨텍스트 조회' },
      { id: 'r3_audit', label: '보안 감사 로거' },
    ],
    edges: [
      { from: 'r0_in', to: 'r1_auth', label: '토큰 검증' },
      { from: 'r0_in', to: 'r1_cache', label: '캐시 조회' },
      { from: 'r1_auth', to: 'r2_core', label: '허가 완료' },
      { from: 'r1_cache', to: 'r2_core', label: '맥락 전달' },
      { from: 'r2_core', to: 'r3_db', label: '트랜잭션' },
      { from: 'r2_core', to: 'r3_audit', label: '기록 요청' },
      { from: 'r3_db', to: 'r4_emit', label: '커밋 완료' },
      { from: 'r3_audit', to: 'r4_emit', label: '로그 확정' },
      { from: 'r4_emit', to: 'r5_done', label: '알림 완료' },
    ],
  };

  const dagAudit = VisualWidgets.auditWidgetInnerSpecGeometry(branching6RankDag);
  assert.equal(dagAudit.ok, true, `6-rank branching graph failed: ${JSON.stringify(dagAudit.defects)}`);
  const dagById = new Map(dagAudit.nodeRects.map(n => [n.id, n]));
  const distinctYs = [...new Set(dagAudit.nodeRects.map(n => n.y))].sort((a, b) => a - b);
  assert.equal(distinctYs.length, 6, '8-node 6-rank branching graph preserves 6 distinct topological rank rows');
  for (const edge of branching6RankDag.edges) {
    const a = dagById.get(edge.from);
    const b = dagById.get(edge.to);
    assert.ok(
      a.y < b.y,
      `Topological edge ${edge.from}->${edge.to} must strictly advance top-to-bottom across branching rank rows`,
    );
  }
  // And explicit variant:'layered' preserves strict vertical top-to-bottom rank rows y(u) < y(v)
  const layeredDagAudit = VisualWidgets.auditWidgetInnerSpecGeometry({ ...branching6RankDag, variant: 'layered' });
  assert.equal(layeredDagAudit.ok, true, `6-rank layered DAG failed: ${JSON.stringify(layeredDagAudit.defects)}`);
  const layeredById = new Map(layeredDagAudit.nodeRects.map(n => [n.id, n]));
  for (const edge of branching6RankDag.edges) {
    assert.ok(layeredById.get(edge.from).y < layeredById.get(edge.to).y, `layered ${edge.from}->${edge.to} strictly top-to-bottom`);
  }

  // 3) Very wide diagram (> 1180px): card width clamped at 1180px while inner SVG minWidth keeps effective font >= 11px inside scrollable wrap
  const wideDiagram = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '초광폭 4노드 긴 한글 라벨 파이프라인',
    nodes: [
      { id: 'w1', label: '초광폭 첫 번째 데이터 수집 노드', sublabel: '원본 스키마 정규화' },
      { id: 'w2', label: '초광폭 두 번째 정책 검증 노드', sublabel: '보안·민감정보 필터' },
      { id: 'w3', label: '초광폭 세 번째 변환 처리 노드', sublabel: '분산 워커 병렬 실행' },
      { id: 'w4', label: '초광폭 네 번째 최종 영속 노드', sublabel: '감사 로그·스냅샷' },
    ],
    edges: [
      { from: 'w1', to: 'w2', label: '초광폭 첫 번째 구간 전달물 라벨' },
      { from: 'w2', to: 'w3', label: '초광폭 두 번째 구간 전달물 라벨' },
      { from: 'w3', to: 'w4', label: '초광폭 세 번째 구간 전달물 라벨' },
    ],
  };

  const wideRec = VisualWidgets.computeWidgetRecommendedSize(wideDiagram);
  assert.ok(wideRec.diagramBounds.width > 1180, `test diagram must exceed 1180px (got ${wideRec.diagramBounds.width})`);
  assert.equal(wideRec.width, 1180, 'outer card recommended width must clamp at 1180px');

  const dom = createMockDom();
  const wideRendered = VisualWidgets.renderVisualWidget(dom.doc, wideDiagram);
  assert.equal(wideRendered.ok, true);
  const flowWrap = wideRendered.element.querySelector('.egd-widget-flow-wrap');
  const svg = wideRendered.element.querySelector('.egd-widget-flow-svg');
  assert.equal(flowWrap.style.getPropertyValue('overflow-x'), 'auto', 'flow wrap must enable horizontal scroll');
  const svgMinW = Number.parseFloat(svg.style.getPropertyValue('min-width'));
  const scale = svgMinW / wideRec.diagramBounds.width;
  const effectiveMinFont = VisualWidgets.INNER_SPATIAL_TOKENS.minFontPx * scale;
  assert.ok(
    effectiveMinFont >= VisualAudit.VISUAL_AUDIT_MIN_FONT_PX - 1e-6,
    `SVG minWidth (${svgMinW}px / ${wideRec.diagramBounds.width}px) must keep effective font >= 11px (got ${effectiveMinFont.toFixed(2)}px)`,
  );
});

// ============================================================================
// DELIVERABLE 1.4: approval Card P7-Honest Async Decision + decidedAt + A11y
// ============================================================================

test('D1.4 approval card handles async pending/commit/rollback (P7 honesty), renders decidedAt, has aria-live="polite", and moves focus cleanly', async () => {
  const baseSpec = {
    widgetType: 'approval',
    title: '외부 공유 승인',
    actionType: 'send-email',
    headline: '주간 보고서를 외부 파트너에게 발송합니다',
    targetLabel: 'partner@example.invalid',
    previewLines: ['첨부: weekly-summary.pdf'],
    consequence: '발송 후 회수할 수 없습니다.',
    approveLabel: '승인하고 발송',
    cancelLabel: '반려',
  };

  // (A) Async resolve -> pending state ('처리 중...') -> settled '✓ 승인 완료됨' + decidedAt + focus move
  {
    const dom = createMockDom();
    let resolveDecision;
    let callCount = 0;
    const rendered = VisualWidgets.renderVisualWidget(dom.doc, baseSpec, {
      onDecision: () => {
        callCount += 1;
        return new Promise((resolve) => { resolveDecision = resolve; });
      },
    });
    assert.equal(rendered.ok, true);
    dom.documentElement.appendChild(rendered.element);

    const statusEl = rendered.element.querySelector('[data-testid="wgt-approval-status"]');
    const statusLive = rendered.element.querySelector('[aria-live="polite"]');
    const approveBtn = rendered.element.querySelector('[data-testid="wgt-approval-approve"]');
    const cancelBtn = rendered.element.querySelector('[data-testid="wgt-approval-cancel"]');
    assert.ok(statusLive, 'approval status container must have aria-live="polite"');
    assert.equal(statusEl.getAttribute('tabindex'), '-1', 'status element must be focusable via tabindex="-1"');

    approveBtn.focus();
    approveBtn.click();

    // While Promise is in-flight: disabled, '처리 중...', NOT yet flipped to approved!
    assert.equal(callCount, 1);
    assert.equal(approveBtn.disabled, true);
    assert.equal(cancelBtn.disabled, true);
    assert.equal(approveBtn.textContent, '처리 중...');
    assert.equal(rendered.widget.status, 'pending', 'P7: widget.status stays pending until async resolves');
    // Double-click while in-flight is ignored
    approveBtn.click();
    assert.equal(callCount, 1);

    const decidedTs = Date.UTC(2026, 11, 17, 9, 42, 0);
    resolveDecision({ ok: true, decidedAt: decidedTs });
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(rendered.widget.status, 'approved');
    assert.equal(rendered.widget.decidedAt, decidedTs);
    assert.equal(approveBtn.textContent, '✓ 승인 완료됨');
    assert.equal(statusEl.textContent, '승인 완료');
    const decidedAtEl = rendered.element.querySelector('[data-testid="wgt-approval-decided-at"]');
    assert.ok(decidedAtEl && !decidedAtEl.hidden && decidedAtEl.textContent.trim().length >= 5, 'decidedAt timestamp rendered');
    assert.equal(dom.doc.activeElement, statusEl, 'keyboard focus moves cleanly to status element when buttons disable');
  }

  // (B) Async reject AND { ok: false } -> P7 rollback to active buttons + inline error + retry succeeds with '✕ 반려됨'
  {
    const dom = createMockDom();
    let attempt = 0;
    const rendered = VisualWidgets.renderVisualWidget(dom.doc, baseSpec, {
      onDecision: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('network failed');
        if (attempt === 2) return { ok: false };
        return { ok: true };
      },
    });
    dom.documentElement.appendChild(rendered.element);
    const approveBtn = rendered.element.querySelector('[data-testid="wgt-approval-approve"]');
    const cancelBtn = rendered.element.querySelector('[data-testid="wgt-approval-cancel"]');
    const errorEl = rendered.element.querySelector('[data-testid="wgt-approval-error"]');

    // Attempt 1: rejects -> rolls back cleanly
    approveBtn.click();
    await new Promise(r => setImmediate(r));
    assert.equal(rendered.widget.status, 'pending');
    assert.equal(rendered.widget.decidedAt, null);
    assert.equal(approveBtn.disabled, false);
    assert.equal(cancelBtn.disabled, false);
    assert.equal(approveBtn.textContent, '승인하고 발송');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, '처리 실패 — 다시 시도해 주세요');

    // Attempt 2: returns { ok: false } -> rolls back cleanly
    cancelBtn.click();
    await new Promise(r => setImmediate(r));
    assert.equal(rendered.widget.status, 'pending');
    assert.equal(approveBtn.disabled, false);
    assert.equal(cancelBtn.disabled, false);
    assert.equal(cancelBtn.textContent, '반려');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, '처리 실패 — 다시 시도해 주세요');

    // Attempt 3: succeeds -> settles to '✕ 반려됨', clears error
    cancelBtn.click();
    await new Promise(r => setImmediate(r));
    assert.equal(rendered.widget.status, 'cancelled');
    assert.ok(Number.isFinite(rendered.widget.decidedAt));
    assert.equal(cancelBtn.textContent, '✕ 반려됨');
    assert.equal(approveBtn.hidden, true);
    assert.equal(errorEl.hidden, true);
  }
});

// ============================================================================
// DELIVERABLE 2: Board-Level Audit Checks + 1-Shot repairSuggestions + HUD_IDS
// ============================================================================

test('D2 Board-level audit detects connector_pill_collision, frame_header_overlap, card_misalignment, and emits 1-shot repairSuggestions', async () => {
  // 1) connector_pill_collision + frame_header_overlap + card_misalignment + text_clipping + placeholder + unreadable_font
  const card = {
    cardId: 'card-a',
    cardRect: { left: 100, top: 100, right: 500, bottom: 320, width: 400, height: 220 },
    elements: [
      {
        id: 'E1',
        role: 'table-header',
        tag: 'th',
        text: '긴 헤더 클리핑 테스트',
        rect: { left: 112, top: 112, right: 300, bottom: 140, width: 188, height: 28 },
        scrollWidth: 240,
        clientWidth: 188,
        scrollHeight: 28,
        clientHeight: 28,
        fontSizePx: 12,
        zoom: 1,
        cardId: 'card-a',
      },
      {
        id: 'E2',
        role: 'paragraph',
        tag: 'p',
        text: 'TODO',
        rect: { left: 112, top: 156, right: 260, bottom: 176, width: 148, height: 20 },
        fontSizePx: 9,
        zoom: 1,
        cardId: 'card-a',
      },
    ],
  };

  const neighborCards = [
    // Slightly top-misaligned by +14px (within 4..28px slop range!)
    { id: 'card-b', rect: { left: 548, top: 114, width: 380, height: 220 } },
    // Perfectly aligned neighbor (delta 0px -> must NOT flag misalignment)
    { id: 'card-c', rect: { left: 100, top: 380, width: 400, height: 200 } },
    // Non-endpoint card hit by connector pill below
    { id: 'card-mid', rect: { left: 548, top: 380, width: 380, height: 200 } },
  ];

  const connectorPills = [
    // Overlaps non-endpoint card-mid by 80*24 = 1920px² -> MUST flag!
    { id: 'conn-1', fromId: 'card-a', toId: 'card-c', rect: { left: 600, top: 410, width: 80, height: 24 } },
    // Overlaps its own endpoint card-a -> MUST ignore!
    { id: 'conn-2', fromId: 'card-a', toId: 'card-b', rect: { left: 460, top: 180, width: 80, height: 24 } },
  ];

  const frameHeaders = [
    // Overlaps member card-c top by 200*18 = 3600px² -> MUST flag!
    { id: 'ef-header-1', frameId: 'ef-1', memberIds: ['card-c'], rect: { left: 100, top: 370, width: 200, height: 28 } },
  ];

  const hudRects = [
    { id: 'egd-preset-bag', rect: { left: 90, top: 90, width: 40, height: 40 } },
  ];

  // Default mode (strictAlignment: false): card_misalignment is reported in warnings + repairSuggestions without inflating blocking defectCount!
  const auditDefault = VisualAudit.auditVisualRegionGeometry(card, {
    neighborCardRects: neighborCards,
    connectorPills,
    frameHeaders,
    hudRects,
  });
  assert.equal(auditDefault.ok, false);
  const codes = new Set(auditDefault.defects.map(d => d.code));
  assert.ok(codes.has('connector_pill_collision'), 'must detect connector_pill_collision on non-endpoint card');
  assert.equal(
    auditDefault.defects.filter(d => d.code === 'connector_pill_collision').length,
    1,
    'must ignore connector pill touching its own endpoint card',
  );
  assert.ok(codes.has('frame_header_overlap'), 'must detect frame_header_overlap on member card');
  assert.equal(codes.has('card_misalignment'), false, 'non-strict mode keeps card_misalignment out of blocking defects');
  assert.ok(Array.isArray(auditDefault.warnings));
  assert.ok(
    auditDefault.warnings.some(w => w.code === 'card_misalignment' && w.severity === 'warning' && w.axis === 'y' && w.deltaPx === 14),
    'must emit structured card_misalignment warning',
  );

  // Strict alignment mode promotes card_misalignment into defects
  const alignedCleanCard = {
    cardId: 'card-x',
    cardRect: { left: 100, top: 100, width: 400, height: 200 },
    elements: [
      { id: 'E1', role: 'heading', tag: 'h3', text: '정렬 검사', rect: { left: 112, top: 112, width: 200, height: 24 }, fontSizePx: 14, zoom: 1, cardId: 'card-x' },
    ],
  };
  const nonStrictStagger = VisualAudit.auditVisualRegionGeometry(alignedCleanCard, {
    neighborCardRects: [{ id: 'card-y', rect: { left: 548, top: 112, width: 400, height: 200 } }],
  });
  assert.equal(nonStrictStagger.ok, true, 'non-strict mode preserves ok: true for slightly staggered siblings');
  assert.equal(nonStrictStagger.defectCount, 0);
  assert.equal(nonStrictStagger.warnings.length, 1);

  const strictStagger = VisualAudit.auditVisualRegionGeometry(alignedCleanCard, {
    neighborCardRects: [{ id: 'card-y', rect: { left: 548, top: 112, width: 400, height: 200 } }],
    strictAlignment: true,
  });
  assert.equal(strictStagger.ok, false, 'strictAlignment: true fails on 12px stagger');
  assert.ok(strictStagger.defects.some(d => d.code === 'card_misalignment'));

  // Machine-readable 1-shot repairSuggestions check
  assert.ok(Array.isArray(auditDefault.repairSuggestions) && auditDefault.repairSuggestions.length >= 4);
  const resizeRec = auditDefault.repairSuggestions.find(r => r.action === 'resize_card');
  const moveRec = auditDefault.repairSuggestions.find(r => r.action === 'move_card');
  const alignRec = auditDefault.repairSuggestions.find(r => r.action === 'align_cards');
  const specRec = auditDefault.repairSuggestions.find(r => r.action === 'update_widget_spec');

  assert.ok(resizeRec && resizeRec.tool === 'desk_arrange' && resizeRec.deltaWidth > 0 && Array.isArray(resizeRec.args?.placements));
  assert.ok(moveRec && moveRec.tool === 'desk_arrange' && moveRec.suggestedGeometry && Array.isArray(moveRec.args?.placements));
  assert.ok(alignRec && alignRec.tool === 'desk_arrange' && alignRec.axis === 'y' && alignRec.targetCoord === 100 && Array.isArray(alignRec.args?.placements));
  assert.ok(specRec && specRec.tool === 'desk_annotate' && specRec.cardId === 'card-a' && specRec.reason);

  // 2) Overlay audit_visual HUD_IDS includes #egd-preset-bag & #egd-zoom-indicator AND propagates repairSuggestions through HTTP handler!
  const rt = buildOverlayAnnotateAuditRuntime();
  const presetBag = rt.dom.doc.createElement('div');
  presetBag.id = 'egd-preset-bag';
  presetBag._customRect = { left: 16, top: 120, right: 80, bottom: 420, width: 64, height: 300 };
  rt.dom.documentElement.appendChild(presetBag);
  const zoomIndicator = rt.dom.doc.createElement('div');
  zoomIndicator.id = 'egd-zoom-indicator';
  zoomIndicator._customRect = { left: 1260, top: 820, right: 1420, bottom: 870, width: 160, height: 50 };
  rt.dom.documentElement.appendChild(zoomIndicator);

  const card1 = rt.dom.doc.createElement('section');
  card1.id = 'wgt-hud-hit';
  card1.className = 'egd-canvas-card egd-widget-card';
  card1.style.left = '40px';
  card1.style.top = '140px';
  card1.style.width = '400px';
  card1.style.height = '220px';
  rt.dom.canvasLayer.appendChild(card1);

  const auditRes = rt.execute('audit_visual', { cardId: 'wgt-hud-hit' });
  assert.equal(auditRes.ok, true);
  assert.ok(
    auditRes.result.geometryAudit.defects.some(d => d.code === 'hud_occlusion' && d.otherElementId === 'egd-preset-bag'),
    'overlay audit_visual must detect #egd-preset-bag HUD occlusion',
  );
  assert.ok(
    auditRes.result.geometryAudit.repairSuggestions.some(r => r.action === 'move_card' && r.cardId === 'wgt-hud-hit'),
    'overlay audit_visual must emit repairSuggestions',
  );

  // HTTP /v1/desk/visual-audit propagation + strictAlignment validation
  assert.equal(validateDeskVisualAuditPayload({ strictAlignment: true }).payload.strictAlignment, true);
  assert.equal(validateDeskVisualAuditPayload({ strictAlignment: 'yes' }).ok, false);

  let sentStatus = 0;
  let sentBody = null;
  const httpHandler = createDeskToolsHttpHandler({
    enabled: () => true,
    send: (_res, status, data) => { sentStatus = status; sentBody = data; },
    readBody: async (req) => req._body || {},
    clientCount: () => 1,
    dispatchEvent: (ev) => {
      setImmediate(() => {
        httpHandler(
          { method: 'POST', _body: { requestId: ev.requestId, transportId: 't1', ok: true, result: auditRes.result } },
          {},
          new URL('http://127.0.0.1:39218/v1/desk/respond'),
        );
      });
      return { ok: true, transportId: 't1' };
    },
  });

  await httpHandler(
    { method: 'POST', _body: { cardId: 'wgt-hud-hit', runDecisionAudit: false } },
    {},
    new URL('http://127.0.0.1:39218/v1/desk/visual-audit'),
  );
  assert.equal(sentStatus, 200);
  assert.ok(Array.isArray(sentBody.audit.repairSuggestions) && sentBody.audit.repairSuggestions.length >= 1, 'HTTP visual-audit propagates repairSuggestions');
  httpHandler.dispose();
});

// ============================================================================
// DELIVERABLE 3.1: planStorylineSequenceLayout (4 Patterns, 0px² Collision)
// ============================================================================

test('D3.1 planStorylineSequenceLayout supports row, grid, hub-and-spoke, and compare-pair with 0px² overlap against cards, frames, and HUD', () => {
  assert.equal(typeof CanvasLayout.planStorylineSequenceLayout, 'function', 'planStorylineSequenceLayout must be exported');

  const topography = CanvasLayout.computeBoardTopography({
    cards: [
      { id: 'anchor-1', kind: 'browser', title: '기준 카드', rect: { x: 80, y: 120, width: 380, height: 260 } },
      { id: 'existing-2', kind: 'widget', title: '기존 위젯', rect: { x: 80, y: 460, width: 380, height: 240 } },
    ],
    frames: [
      { id: 'ef-open', title: '열린 프레임', rect: { x: 520, y: 100, width: 340, height: 260 }, memberIds: [] },
      { id: 'ef-closed', title: '접힌 프레임', rect: { x: 520, y: 420, width: 340, height: 240 }, collapsed: true, memberIds: [] },
    ],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });

  const items = [
    { id: 'story-1', width: 420, height: 220 },
    { id: 'story-2', width: 420, height: 240 },
    { id: 'story-3', width: 400, height: 220 },
    { id: 'story-4', width: 400, height: 220 },
  ];

  for (const pattern of ['row', 'grid', 'hub-and-spoke', 'compare-pair']) {
    const plan = CanvasLayout.planStorylineSequenceLayout({
      items,
      pattern,
      topography,
      anchorId: 'anchor-1',
      gap: 48,
    });

    assert.equal(plan.ok, true, `pattern "${pattern}" must succeed`);
    assert.equal(plan.pattern, pattern);
    assert.equal(plan.placements.length, items.length);
    assert.equal(plan.overlapPx2, 0, `pattern "${pattern}" must have 0px² overlap`);
    assert.equal(plan.hudOverlapPx2, 0, `pattern "${pattern}" must have 0px² HUD overlap`);

    // Exhaustive pairwise 0px² overlap (including 32px chrome bars!)
    const footprints = plan.placements.map(p => ({
      id: p.id,
      x: p.x,
      y: p.y - 32,
      width: p.width,
      height: p.height + 32,
    }));
    for (let i = 0; i < footprints.length; i += 1) {
      for (let j = i + 1; j < footprints.length; j += 1) {
        assert.equal(
          rectOverlapPx2(footprints[i], footprints[j]),
          0,
          `pattern "${pattern}" items ${footprints[i].id} and ${footprints[j].id} overlap`,
        );
      }
      // 0px² overlap against existing cards AND frames
      for (const existing of topography.cards) {
        assert.equal(rectOverlapPx2(footprints[i], existing.footprint), 0, `pattern "${pattern}" collided with existing card ${existing.id}`);
      }
      for (const frame of topography.frames) {
        assert.equal(rectOverlapPx2(footprints[i], frame.reservedRect || frame.rect), 0, `pattern "${pattern}" intruded into frame ${frame.id}`);
      }
    }

    // Pattern-specific geometric signatures
    if (pattern === 'row') {
      const ys = new Set(plan.placements.map(p => p.y));
      assert.equal(ys.size, 1, 'row pattern must top-align all cards on a single y coordinate');
      for (let i = 1; i < plan.placements.length; i += 1) {
        assert.ok(plan.placements[i].x >= plan.placements[i - 1].x + plan.placements[i - 1].width + 48);
      }
    } else if (pattern === 'grid') {
      assert.equal(plan.placements[0].y, plan.placements[1].y, 'grid row 0 top-aligned');
      assert.equal(plan.placements[2].y, plan.placements[3].y, 'grid row 1 top-aligned');
      assert.equal(plan.placements[0].x, plan.placements[2].x, 'grid col 0 left-aligned');
    } else if (pattern === 'compare-pair') {
      assert.equal(plan.placements[0].y, plan.placements[1].y, 'compare-pair first pair side-by-side');
      assert.ok(plan.placements[1].x >= plan.placements[0].x + plan.placements[0].width + 48);
      assert.ok(plan.placements[2].y > plan.placements[0].y + plan.placements[0].height);
    } else if (pattern === 'hub-and-spoke') {
      // Hub (item 0) sits centrally with spokes around it (at least 2 distinct sides relative to hub)
      const hub = plan.placements[0];
      const sides = new Set(plan.placements.slice(1).map((s) => {
        if (s.x >= hub.x + hub.width) return 'right';
        if (s.x + s.width <= hub.x) return 'left';
        if (s.y >= hub.y + hub.height) return 'below';
        return 'above';
      }));
      assert.ok(sides.size >= 2, `hub-and-spoke must fan spokes across multiple sides (got ${[...sides].join(',')})`);
    }
  }
});

// ============================================================================
// DELIVERABLE 3.2: desk_annotate Post-Placement Micro-Audit & Bounded Auto-Nudge
// ============================================================================

test('D3.2 desk_annotate runs post-placement micro-audit, auto-expands minor overflow, auto-nudges HUD graze, and refuses unsafe collisions', () => {
  // Verify HTTP validator accepts optional skipAutoAudit / autoSelfAudit while preserving legacy shape
  const legacy = validateDeskAnnotatePayload({ kind: 'widget', spec: { widgetType: 'chart', items: [{ label: 'A', value: 10 }] } });
  assert.equal(legacy.ok, true);
  assert.equal('skipAutoAudit' in legacy.payload, false);
  const withSkip = validateDeskAnnotatePayload({ kind: 'widget', spec: { widgetType: 'chart', items: [{ label: 'A', value: 10 }] }, skipAutoAudit: true });
  assert.equal(withSkip.ok, true);
  assert.equal(withSkip.payload.skipAutoAudit, true);
  assert.equal(validateDeskAnnotatePayload({ kind: 'widget', spec: { widgetType: 'chart', items: [{ label: 'A', value: 10 }] }, skipAutoAudit: 'yes' }).ok, false);

  const sampleChartSpec = {
    widgetType: 'chart',
    variant: 'kpi',
    title: '자가 점검 위젯',
    items: [
      { label: '완료율', value: '98%', delta: '+2%p', tone: 'good' },
      { label: '지연', value: '12ms', delta: '-3ms', tone: 'primary' },
    ],
  };

  // (A) Minor vertical body overflow (+60px <= 240px) on clear canvas -> bounded 1-pass auto-expand succeeds!
  {
    const rt = buildOverlayAnnotateAuditRuntime({
      onSpawnWidget: (card, body) => {
        // Simulate Gecko body overflow until card height grows by >= 60px
        const initialH = Number.parseFloat(card.style.height) || 240;
        const syncOverflow = () => {
          const curH = Number.parseFloat(card.style.height) || 240;
          const reqH = initialH + 60;
          body.clientHeight = curH - 22;
          body.scrollHeight = Math.max(curH - 22, reqH - 22);
        };
        syncOverflow();
        const origSetProp = card.style.setProperty;
        card.style.setProperty = function (k, v) {
          origSetProp.call(this, k, v);
          if (k === 'height') syncOverflow();
        };
        const labelEl = card.querySelector('.egd-widget-metric-label');
        if (labelEl) {
          Object.defineProperty(labelEl, 'clientHeight', { get: () => 20 });
          Object.defineProperty(labelEl, 'scrollHeight', {
            get: () => ((Number.parseFloat(card.style.height) || 0) >= initialH + 60 ? 20 : 80),
          });
          labelEl._customRect = () => ({ left: 200, top: 180, width: 120, height: 20, right: 320, bottom: 200 });
        }
      },
    });

    const res = rt.execute('annotate', {
      kind: 'widget',
      spec: sampleChartSpec,
      geometry: { x: 200, y: 160, width: 420, height: 220 },
    });
    assert.equal(res.ok, true);
    assert.equal(res.result.autoRepaired, true, 'minor <=240px vertical overflow on open space must trigger 1-pass auto-expand');
    assert.equal(res.result.selfAudit.ok, true);
    assert.equal(res.result.selfAudit.defectCount, 0);
    const card = rt.dom.doc.getElementById(res.result.createdId);
    assert.ok(Number.parseFloat(card.style.height) >= 280, `card height must have expanded (got ${card.style.height})`);
    assert.equal(res.result.geometry.height, Number.parseFloat(card.style.height), 'the caller is told the size the card ended up with');
  }

  // (B) Minor overflow blocked by an existing card right below -> MUST NOT collide (autoRepaired: false, honest selfAudit)
  {
    const rt = buildOverlayAnnotateAuditRuntime({
      onSpawnWidget: (card) => {
        const labelEl = card.querySelector('.egd-widget-metric-label');
        if (labelEl) {
          labelEl.clientHeight = 20;
          labelEl.scrollHeight = 80;
          labelEl._customRect = { left: 200, top: 180, width: 120, height: 20, right: 320, bottom: 200 };
        }
      },
    });
    // Place blocker card right below (y=416; chrome top = 384; our card at y=160, h=220 reaches y=380 -> only 4px room!)
    const blocker = rt.dom.doc.createElement('section');
    blocker.id = 'card-blocker-below';
    blocker.className = 'egd-canvas-card';
    blocker.style.left = '200px';
    blocker.style.top = '416px';
    blocker.style.width = '420px';
    blocker.style.height = '200px';
    rt.dom.canvasLayer.appendChild(blocker);

    const res = rt.execute('annotate', {
      kind: 'widget',
      spec: sampleChartSpec,
      geometry: { x: 200, y: 160, width: 420, height: 220 },
    });
    assert.equal(res.ok, true);
    assert.equal(res.result.autoRepaired, false, 'must refuse auto-expand when expansion would collide with neighbor card');
    assert.equal(res.result.selfAudit.ok, false);
    assert.ok(res.result.selfAudit.repairSuggestions.some(r => r.action === 'resize_card'));
  }

  // (C) Grazing #egd-preset-bag HUD -> bounded 1-pass auto-nudge moves card clear of HUD
  {
    const rt = buildOverlayAnnotateAuditRuntime();
    const presetBag = rt.dom.doc.createElement('div');
    presetBag.id = 'egd-preset-bag';
    presetBag._customRect = { left: 16, top: 120, right: 92, bottom: 440, width: 76, height: 320 };
    rt.dom.documentElement.appendChild(presetBag);

    const res = rt.execute('annotate', {
      kind: 'widget',
      spec: sampleChartSpec,
      geometry: { x: 60, y: 160, width: 420, height: 220 },
    });
    assert.equal(res.ok, true);
    assert.equal(res.result.autoRepaired, true, 'grazing #egd-preset-bag must trigger bounded 1-pass auto-nudge');
    assert.equal(res.result.selfAudit.ok, true);
    const card = rt.dom.doc.getElementById(res.result.createdId);
    assert.ok(Number.parseFloat(card.style.left) >= 92, `nudged card must clear #egd-preset-bag right=92 (got ${card.style.left})`);
    assert.equal(res.result.geometry.x, Number.parseFloat(card.style.left), 'the caller is told where the card ended up');
  }

  // (D) skipAutoAudit: true skips micro-audit cleanly
  {
    const rt = buildOverlayAnnotateAuditRuntime();
    const res = rt.execute('annotate', {
      kind: 'widget',
      spec: sampleChartSpec,
      geometry: { x: 200, y: 160, width: 420, height: 220 },
      skipAutoAudit: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.result.selfAudit, undefined);
    assert.equal(res.result.autoRepaired, false);
  }
});

// ============================================================================
// HEADLESS GECKO LIVE VERIFICATION: All 4 Visual Widget Fixes in Real Firefox
// ============================================================================

test('Headless Gecko real DOM verification of all 4 Wave 44 widget fixes (0px clipping, >=11px fonts, focus move)', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'wave44-widgets-gecko-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const widgetsSrc = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/EGDeskVisualWidgets.sys.mjs'), 'utf8');
  const auditSrc = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/EGDeskVisualAudit.sys.mjs'), 'utf8');

  await gecko.setViewport(1440, 960);
  const report = await gecko.call(async (cssText, widgetsText, auditText) => {
    const style = document.createElement('style');
    style.textContent = cssText;
    document.head.append(style);
    document.documentElement.classList.add('egd-design-virtual');
    document.body.style.margin = '0';

    const wUrl = URL.createObjectURL(new Blob([widgetsText], { type: 'text/javascript' }));
    const aUrl = URL.createObjectURL(new Blob([auditText], { type: 'text/javascript' }));
    const Widgets = await import(wUrl);
    const Audit = await import(aUrl);
    URL.revokeObjectURL(wUrl);
    URL.revokeObjectURL(aUrl);

    const mountCard = (id, spec, left, top, callbacks = {}) => {
      const rec = Widgets.computeWidgetRecommendedSize(spec);
      const card = document.createElement('section');
      card.id = id;
      card.className = `egd-canvas-card egd-desk-window egd-widget-card egd-widget-card-${spec.widgetType}`;
      card.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:${rec.width}px;height:${rec.height}px;`;
      const body = document.createElement('div');
      body.className = 'egd-card-body egd-desk-window-body egd-widget-card-body';
      const rendered = Widgets.renderVisualWidget(document, spec, callbacks);
      body.append(rendered.element);
      card.append(body);
      document.body.append(card);
      return { card, body, rec, rendered };
    };

    // 1) Long 30–38 char Korean header matrix
    const matrixSpec = {
      widgetType: 'compare',
      variant: 'table',
      title: '긴 한국어 헤더 매트릭스',
      columns: [
        '실시간 게코 시각 검증 및 다중 보드 격리 자동 점검 완료 결과',
        '엔터프라이즈 보안 정책 준수 및 민감정보 마스킹 전체 적용 범위',
        '운영 자동화 파이프라인 전환 이후 주간 평균 처리 시간 단축 효과',
      ],
      rows: [
        { label: '게코 실측 파이프라인', recommended: true, cells: [{ text: '0px² 겹침', tone: 'good' }, { text: '전수 마스킹', tone: 'good' }, { text: '42% 단축', tone: 'good' }] },
        { label: '수동 검수 절차', cells: [{ text: '편차 큼', tone: 'warn' }, { text: '부분 점검', tone: 'warn' }, { text: '변동 없음', tone: 'neutral' }] },
      ],
    };
    const m1 = mountCard('w44-matrix', matrixSpec, 20, 20);

    // 2) chart:kpi with multi-line Korean tiles
    const kpiSpec = {
      widgetType: 'chart',
      variant: 'kpi',
      title: '다중 줄 KPI 지표 카드',
      items: [
        { label: '주간 자동화 시각 검증 통과율', value: '12,480,000원 (달성)', delta: '+18.4%p 초과 달성', tone: 'good' },
        { label: '다중 보드 세션 평균 전환 지연', value: '14.2ms / p99 28ms', caption: '기존 대비 42% 단축', tone: 'primary' },
        { label: '감사 로그 무결성 검증 건수', value: '1,248,920건 처리', delta: '누락 0건 동기화', tone: 'good' },
        { label: '승인 영수증 확인 응답 평균', value: '평균 4.8초 확정', delta: '재시도 100% 복구', tone: 'neutral' },
      ],
    };
    const k1 = mountCard('w44-kpi', kpiSpec, 20, 340);

    // 3) 6-stage serpentine flow diagram
    const flowSpec = {
      widgetType: 'diagram',
      variant: 'flow',
      title: '6단계 직렬 배포 파이프라인',
      nodes: [
        { id: 'n1', label: '1단계 명세', sublabel: '범위 확정' },
        { id: 'n2', label: '2단계 구현', sublabel: '격리 레인' },
        { id: 'n3', label: '3단계 테스트', sublabel: '유닛·통합' },
        { id: 'n4', label: '4단계 시각 감사', sublabel: '게코 검증' },
        { id: 'n5', label: '5단계 카나리', sublabel: '점진 배포' },
        { id: 'n6', label: '6단계 완료', sublabel: '운영 전환' },
      ],
      edges: [
        { from: 'n1', to: 'n2', label: '명세 전달' },
        { from: 'n2', to: 'n3', label: '빌드 산출' },
        { from: 'n3', to: 'n4', label: '검증 통과' },
        { from: 'n4', to: 'n5', label: '감사 승인' },
        { from: 'n5', to: 'n6', label: '전면 반영' },
      ],
    };
    const f1 = mountCard('w44-flow6', flowSpec, 760, 20);

    // 4) Approval card with async settlement + focus verification
    const apprSpec = {
      widgetType: 'approval',
      title: '외부 공유 최종 승인',
      actionType: 'send-email',
      headline: '검증 보고서를 파트너에게 발송합니다',
      targetLabel: 'partner@example.invalid',
      previewLines: ['첨부: wave44-report.pdf'],
      consequence: '발송 후 회수 불가',
    };
    let resolveAppr;
    const a1 = mountCard('w44-appr', apprSpec, 760, 480, {
      onDecision: () => new Promise(r => { resolveAppr = r; }),
    });

    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const matrixThs = [...m1.card.querySelectorAll('thead th')].slice(1);
    const matrixThMetrics = matrixThs.map(th => ({
      scrollW: th.scrollWidth,
      clientW: th.clientWidth,
      height: Math.round(th.getBoundingClientRect().height),
      whiteSpace: getComputedStyle(th).whiteSpace,
    }));
    const matrixAudit = Audit.auditVisualRegionGeometry(Audit.extractVisualElementInventory(m1.card, { cardId: 'w44-matrix' }));
    const kpiAudit = Audit.auditVisualRegionGeometry(Audit.extractVisualElementInventory(k1.card, { cardId: 'w44-kpi' }));
    const kpiBodyClipY = Math.max(0, k1.body.scrollHeight - k1.body.clientHeight);
    const flowAudit = Audit.auditVisualRegionGeometry(Audit.extractVisualElementInventory(f1.card, { cardId: 'w44-flow6' }));

    // Click approval button, verify pending, then resolve & check focus + decidedAt + audit
    const apprBtn = a1.card.querySelector('[data-testid="wgt-approval-approve"]');
    apprBtn.focus();
    apprBtn.click();
    const pendingText = apprBtn.textContent.trim();
    resolveAppr({ ok: true, decidedAt: Date.UTC(2026, 11, 17, 10, 15, 0) });
    await new Promise(r => setTimeout(r, 30));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const statusEl = a1.card.querySelector('[data-testid="wgt-approval-status"]');
    const decidedAtEl = a1.card.querySelector('[data-testid="wgt-approval-decided-at"]');
    const apprAudit = Audit.auditVisualRegionGeometry(Audit.extractVisualElementInventory(a1.card, { cardId: 'w44-appr' }));

    return {
      matrixThMetrics,
      matrixAuditOk: matrixAudit.ok,
      matrixDefects: matrixAudit.defects,
      kpiAuditOk: kpiAudit.ok,
      kpiDefects: kpiAudit.defects,
      kpiBodyClipY,
      flowAuditOk: flowAudit.ok,
      flowDefects: flowAudit.defects,
      pendingText,
      apprFocusedStatus: document.activeElement === statusEl,
      apprDecidedAtText: decidedAtEl?.textContent?.trim() || '',
      apprDecidedAtFontPx: decidedAtEl ? parseFloat(getComputedStyle(decidedAtEl).fontSize) : 0,
      apprAuditOk: apprAudit.ok,
      apprDefects: apprAudit.defects,
    };
  }, SURFACE_CSS, widgetsSrc, auditSrc);

  for (const th of report.matrixThMetrics) {
    assert.equal(th.whiteSpace, 'normal', 'long Korean header must wrap cleanly in Gecko');
    assert.ok(th.scrollW <= th.clientW + 2, `long Korean header must have 0 horizontal clipping (${th.scrollW} <= ${th.clientW})`);
    assert.ok(th.height >= 36, `long Korean header should wrap across 2+ lines (height=${th.height}px)`);
  }
  assert.equal(report.matrixAuditOk, true, `matrix Gecko audit defects: ${JSON.stringify(report.matrixDefects)}`);
  assert.equal(report.kpiAuditOk, true, `KPI Gecko audit defects: ${JSON.stringify(report.kpiDefects)}`);
  assert.equal(report.kpiBodyClipY, 0, `multi-line KPI card body must have 0 vertical clip (got +${report.kpiBodyClipY}px)`);
  assert.equal(report.flowAuditOk, true, `6-stage flow Gecko audit defects: ${JSON.stringify(report.flowDefects)}`);
  assert.equal(report.pendingText, '처리 중...');
  assert.equal(report.apprFocusedStatus, true, 'focus must move to approval status element after settlement');
  assert.ok(report.apprDecidedAtText.length >= 5, `decidedAt must render concisely (got "${report.apprDecidedAtText}")`);
  assert.ok(report.apprDecidedAtFontPx >= 11, `decidedAt font must be >= 11px (got ${report.apprDecidedAtFontPx}px)`);
  assert.equal(report.apprAuditOk, true, `approval Gecko audit defects: ${JSON.stringify(report.apprDefects)}`);
});

// ============================================================================
// CSS HYGIENE & TOKEN CONTRACT CHECK (Track A2 block inside VISQAFIX)
// ============================================================================

test('Track A2 CSS block lives strictly inside EGD-DESIGN-V9-VISQAFIX and obeys all token/hygiene invariants', () => {
  const visBegin = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visEnd = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  const a2Begin = SURFACE_CSS.indexOf('/* --- Track A2: Visual Widgets Polish --- */');
  assert.ok(visBegin > 0 && visEnd > visBegin, 'EGD-DESIGN-V9-VISQAFIX markers must exist');
  assert.ok(a2Begin > visBegin && a2Begin < visEnd, 'Track A2 CSS block must live strictly inside EGD-DESIGN-V9-VISQAFIX');

  const nextTrack = SURFACE_CSS.indexOf('/* --- Track ', a2Begin + 10);
  const a2End = (nextTrack > a2Begin && nextTrack < visEnd) ? nextTrack : visEnd;
  const a2Block = SURFACE_CSS.slice(a2Begin, a2End);
  assert.doesNotMatch(a2Block, /#[0-9a-fA-F]{3,8}\b/, 'Track A2 CSS must use approved --egd-* tokens (no raw hex colors)');
  assert.doesNotMatch(a2Block, /\brgba?\s*\(/i, 'Track A2 CSS must not use raw rgb()/rgba()');
  assert.doesNotMatch(a2Block, /\bhsla?\s*\(/i, 'Track A2 CSS must not use raw hsl()/hsla()');
  assert.doesNotMatch(a2Block, /!important/i, 'Track A2 CSS must not use !important');
  assert.doesNotMatch(a2Block, /@container\b/i, 'Track A2 CSS must not use @container');
  assert.doesNotMatch(a2Block, /outline\s*:\s*none/i, 'Track A2 CSS must not suppress focus rings with outline:none');
  assert.doesNotMatch(a2Block, /\bfilter\s*:/i, 'Track A2 CSS must not use filter:');
  assert.doesNotMatch(a2Block, /overflow\s*:\s*hidden/i, 'Track A2 CSS must not clip focus rings with overflow:hidden');

  const selectors = a2Block
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\{[^}]*\}/)
    .map(s => s.trim())
    .filter(Boolean);
  assert.ok(selectors.length >= 6, 'Track A2 block must define widget polish selectors');
  for (const sel of selectors) {
    assert.ok(sel.startsWith(':root.egd-design-virtual'), `Track A2 selector must be scoped to :root.egd-design-virtual: ${sel}`);
  }
});
