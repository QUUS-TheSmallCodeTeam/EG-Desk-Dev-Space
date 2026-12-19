import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as VisualAudit from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import * as DecisionAudit from '../helper/egdesk-visual-decision-audit.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import * as OntologyMapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');

// Minimal spec-faithful mock DOM for HTML/SVG + computed styles + events
function createMockDom() {
  const byId = new Map();
  let activeElement = null;

  function makeStyle() {
    const map = new Map();
    const style = {
      setProperty(k, v) {
        if (v === '' || v === null || v === undefined) map.delete(k);
        else map.set(String(k), String(v));
      },
      removeProperty(k) {
        map.delete(String(k));
      },
      getPropertyValue(k) {
        return map.get(String(k)) || '';
      },
      keys() {
        return [...map.keys()];
      },
    };
    return new Proxy(style, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string') {
          const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          return map.get(prop) ?? map.get(kebab) ?? '';
        }
        return undefined;
      },
      set(target, prop, value) {
        if (typeof prop === 'string') {
          const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          if (value === '' || value === null || value === undefined) {
            map.delete(prop);
            map.delete(kebab);
          } else {
            map.set(kebab, String(value));
          }
          return true;
        }
        target[prop] = value;
        return true;
      },
    });
  }

  function makeNode(tag, ns = null) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const dataset = {};
    const style = makeStyle();
    let textContent = '';
    let value = '';

    const node = {
      nodeType: 1,
      ownerDocument: null,
      namespaceURI: ns,
      localName: String(tag).toLowerCase(),
      tagName: ns ? String(tag) : String(tag).toUpperCase(),
      children: [],
      parentNode: null,
      style,
      dataset,
      hidden: false,
      disabled: false,
      isConnected: false,
      clientWidth: 0,
      clientHeight: 0,
      scrollWidth: 0,
      scrollHeight: 0,
      _customRect: null,
      _computedStyle: null,
      get id() { return attrs.get('id') || ''; },
      set id(v) {
        const prev = attrs.get('id');
        if (prev && byId.get(prev) === node) byId.delete(prev);
        if (v) {
          attrs.set('id', String(v));
          if (node.isConnected) byId.set(String(v), node);
        } else {
          attrs.delete('id');
        }
      },
      get value() { return value; },
      set value(v) { value = String(v ?? ''); },
      get className() { return [...classes].join(' '); },
      set className(v) {
        classes.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
        attrs.set('class', [...classes].join(' '));
      },
      classList: {
        add: (...items) => { items.forEach((c) => c && classes.add(c)); attrs.set('class', [...classes].join(' ')); },
        remove: (...items) => { items.forEach((c) => classes.delete(c)); attrs.set('class', [...classes].join(' ')); },
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c);
          else classes.delete(c);
          attrs.set('class', [...classes].join(' '));
          return on;
        },
        [Symbol.iterator]: () => classes[Symbol.iterator](),
      },
      get textContent() {
        if (node.children.length === 0) return textContent;
        return textContent + node.children.map((ch) => ch.textContent).join('');
      },
      set textContent(v) {
        node.children.forEach((ch) => { ch.parentNode = null; });
        node.children = [];
        textContent = String(v ?? '');
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'class') {
          classes.clear();
          val.split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
        } else if (key === 'id') {
          if (node.isConnected) byId.set(val, node);
        } else if (key === 'hidden') {
          node.hidden = true;
        } else if (key === 'disabled') {
          node.disabled = true;
        } else if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          dataset[camel] = val;
        }
      },
      getAttribute(k) {
        const key = String(k);
        if (key === 'class') return attrs.has('class') ? attrs.get('class') : (classes.size ? [...classes].join(' ') : null);
        return attrs.has(key) ? attrs.get(key) : null;
      },
      hasAttribute(k) { return attrs.has(String(k)); },
      removeAttribute(k) {
        const key = String(k);
        attrs.delete(key);
        if (key === 'hidden') node.hidden = false;
        if (key === 'disabled') node.disabled = false;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete dataset[camel];
        }
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        node.children.push(child);
        const mark = (n, conn) => {
          n.isConnected = conn;
          if (n.id && conn) byId.set(n.id, n);
          for (const ch of n.children || []) mark(ch, conn);
        };
        mark(child, node.isConnected);
        return child;
      },
      removeChild(child) {
        const idx = node.children.indexOf(child);
        if (idx >= 0) node.children.splice(idx, 1);
        child.parentNode = null;
        return child;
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
        let cur = node;
        let stopped = false;
        const origStop = ev.stopPropagation?.bind(ev);
        ev.stopPropagation = () => {
          stopped = true;
          origStop?.();
        };
        while (cur) {
          const fns = [...(cur._listeners?.get(ev.type) || [])];
          for (const fn of fns) fn(ev);
          if (stopped || !ev.bubbles) break;
          cur = cur.parentNode;
        }
        return true;
      },
      _listeners: listeners,
      click() {
        if (node.disabled) return;
        let stopped = false;
        const ev = {
          type: 'click',
          bubbles: true,
          stopPropagation() { stopped = true; },
          preventDefault() {},
        };
        let cur = node;
        while (cur) {
          for (const fn of [...(cur._listeners?.get('click') || [])]) fn(ev);
          if (stopped) break;
          cur = cur.parentNode;
        }
      },
      focus() { activeElement = node; },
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
          if (sel.includes(' ')) {
            const tokens = sel.split(/\s+/).filter(Boolean);
            const leaf = tokens[tokens.length - 1];
            if (!node.matches(leaf)) return false;
            let anc = node.parentNode;
            let idx = tokens.length - 2;
            while (anc && idx >= 0) {
              if (anc.matches?.(tokens[idx])) idx -= 1;
              anc = anc.parentNode;
            }
            return idx < 0;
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
  const doc = {
    documentElement,
    body: documentElement,
    defaultView: {
      CustomEvent: globalThis.CustomEvent,
      getComputedStyle: (el) => ({
        display: el?._computedStyle?.display || el?.style?.display || 'block',
        visibility: el?._computedStyle?.visibility || el?.style?.visibility || 'visible',
        opacity: el?._computedStyle?.opacity || el?.style?.opacity || '1',
        fontSize: el?._computedStyle?.fontSize || el?.style?.fontSize || el?.getAttribute?.('font-size') || '12px',
        fontWeight: el?._computedStyle?.fontWeight || el?.style?.fontWeight || '400',
        color: el?._computedStyle?.color || el?.style?.color || '',
        backgroundColor: el?._computedStyle?.backgroundColor || el?.style?.backgroundColor || '',
        fill: el?._computedStyle?.fill || el?.style?.fill || '',
      }),
    },
    get activeElement() { return activeElement || documentElement; },
    createElement: (tag) => { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createElementNS: (ns, tag) => { const n = makeNode(tag, ns); n.ownerDocument = doc; return n; },
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    querySelector: (sel) => documentElement.querySelector(sel),
  };
  documentElement.ownerDocument = doc;

  return { doc, documentElement, makeNode };
}

// ============================================================================
// 1. Visual & Content Audit v2 (EGDeskVisualAudit.sys.mjs)
// ============================================================================

test('1.1 Expanded Korean/EN placeholder & runtime-leak detection catches junk copy with ZERO false positives', () => {
  const mustFlag = [
    '테스트 내용',
    '테스트 데이터',
    '테스트 내용입니다',
    '더미',
    '더미 데이터',
    '예시 텍스트',
    '샘플',
    '샘플 데이터',
    '임시값',
    '임시 값',
    'N/A',
    '점수: N/A',
    'null',
    'owner: null',
    'undefined',
    '값: undefined',
    'NaN',
    '변화율: NaN%',
    '[object Object]',
    '결과: [object Object]',
    'TODO확인',
    '기능TBD',
    'FIXME확인',
  ];
  for (const text of mustFlag) {
    assert.equal(VisualAudit.isPlaceholderText(text), true, `expected placeholder to be flagged: "${text}"`);
  }

  const mustAllow = [
    'nullable',
    '테스트 통과',
    '샘플링',
    '서류더미',
    'autotodo',
    'banana',
    'nanometer',
    'Q&A',
    '완료율 98% 달성',
    '분기 실적 요약',
  ];
  for (const text of mustAllow) {
    assert.equal(VisualAudit.isPlaceholderText(text), false, `false positive on real copy: "${text}"`);
  }

  const audit = VisualAudit.auditVisualRegionGeometry({
    elements: [
      { id: 'E1', role: 'memo-body', text: 'TODO확인 필요', fontSizePx: 13, rect: { left: 10, top: 10, width: 160, height: 24 } },
      { id: 'E2', role: 'card-title', text: '샘플링 전략 (테스트 통과)', fontSizePx: 14, rect: { left: 10, top: 44, width: 200, height: 24 } },
      { id: 'E3', role: 'label', text: '응답: [object Object]', fontSizePx: 12, rect: { left: 10, top: 78, width: 180, height: 20 } },
    ],
  });
  const placeholders = audit.defects.filter((d) => d.code === 'empty_placeholder');
  assert.deepEqual(placeholders.map((d) => d.elementId), ['E1', 'E3']);
});

test('1.2 Expanded classifyVisualElement classifies memo-body, card-title, frame-header/summary, shape-label, panel-eyebrow, widget-action & reads <textarea>.value', () => {
  const { doc, documentElement } = createMockDom();
  const root = doc.createElement('div');
  const ta = doc.createElement('textarea');
  ta.value = '임시값';
  ta._customRect = { left: 10, top: 10, width: 200, height: 60 };
  const title = doc.createElement('h3');
  title.className = 'egd-card-title';
  title.textContent = '카드 제목';
  title._customRect = { left: 10, top: 80, width: 180, height: 22 };
  const memoTitle = doc.createElement('div');
  memoTitle.className = 'egd-memo-title';
  memoTitle.textContent = '메모 제목';
  const resTitle = doc.createElement('div');
  resTitle.className = 'egd-result-card-title';
  resTitle.textContent = '결과 제목';
  const frameTitle = doc.createElement('div');
  frameTitle.className = 'egd-entity-frame-title';
  frameTitle.textContent = '프레임 헤더';
  const frameSummary = doc.createElement('div');
  frameSummary.className = 'egd-entity-frame-summary';
  frameSummary.textContent = '프레임 요약';
  const shapeLbl = doc.createElement('div');
  shapeLbl.className = 'egd-canvas-shape-label';
  shapeLbl.textContent = '도형 라벨';
  const eyebrow = doc.createElement('div');
  eyebrow.className = 'egd-artboard-panel-eyebrow';
  eyebrow.textContent = 'STEP 01';
  const approveBtn = doc.createElement('button');
  approveBtn.className = 'egd-widget-approval-approve';
  approveBtn.textContent = '승인';
  const cancelBtn = doc.createElement('button');
  cancelBtn.className = 'egd-widget-approval-cancel';
  cancelBtn.textContent = '반려';
  const jumpBtn = doc.createElement('button');
  jumpBtn.className = 'egd-widget-jump-btn';
  jumpBtn.textContent = '근거 보기';

  assert.equal(VisualAudit.classifyVisualElement(ta), 'memo-body');
  assert.equal(VisualAudit.classifyVisualElement(title), 'card-title');
  assert.equal(VisualAudit.classifyVisualElement(memoTitle), 'card-title');
  assert.equal(VisualAudit.classifyVisualElement(resTitle), 'card-title');
  assert.equal(VisualAudit.classifyVisualElement(frameTitle), 'frame-header');
  assert.equal(VisualAudit.classifyVisualElement(frameSummary), 'frame-summary');
  assert.equal(VisualAudit.classifyVisualElement(shapeLbl), 'shape-label');
  assert.equal(VisualAudit.classifyVisualElement(eyebrow), 'panel-eyebrow');
  assert.equal(VisualAudit.classifyVisualElement(approveBtn), 'widget-action');
  assert.equal(VisualAudit.classifyVisualElement(cancelBtn), 'widget-action');
  assert.equal(VisualAudit.classifyVisualElement(jumpBtn), 'widget-action');

  root.appendChild(ta);
  root.appendChild(title);
  documentElement.appendChild(root);

  const audit = VisualAudit.auditVisualDom(root);
  const memoEl = audit.elements.find((e) => e.role === 'memo-body');
  assert.ok(memoEl, 'textarea should be extracted as memo-body');
  assert.equal(memoEl.text, '임시값');
  assert.ok(audit.defects.some((d) => d.code === 'empty_placeholder' && d.elementId === memoEl.id));
});

test('1.3 selectBalancedVisualElements guarantees fair per-card quota so cards #5..12 are never starved', () => {
  const candidates = [];
  for (let cardIdx = 1; cardIdx <= 12; cardIdx += 1) {
    const count = cardIdx <= 4 ? 30 : 6;
    for (let i = 1; i <= count; i += 1) {
      candidates.push({
        id: `C${cardIdx}_E${i}`,
        cardId: `card-${cardIdx}`,
        role: 'label',
        text: `항목 ${cardIdx}-${i}`,
        rect: { left: cardIdx * 10, top: i * 10, width: 80, height: 18 },
      });
    }
  }
  // Total = 4*30 + 8*6 = 168 > default 120
  const balanced = VisualAudit.selectBalancedVisualElements(candidates, { maxElements: 120 });
  assert.equal(balanced.elementCount, 120);
  assert.equal(balanced.truncated, true);
  assert.equal(balanced.cardCount, 12);
  for (let cardIdx = 5; cardIdx <= 12; cardIdx += 1) {
    assert.equal(balanced.perCardCounts[`card-${cardIdx}`], 6, `card-${cardIdx} must keep all 6 elements without starvation`);
  }
  for (let cardIdx = 1; cardIdx <= 4; cardIdx += 1) {
    assert.equal(balanced.perCardCounts[`card-${cardIdx}`], 18, `card-${cardIdx} receives fair share of remaining slots`);
  }

  // Optional higher cap up to 240
  const expanded = VisualAudit.selectBalancedVisualElements(candidates, { maxElements: 200 });
  assert.equal(expanded.elementCount, 168);
  assert.equal(expanded.truncated, false);
  const clampedCap = VisualAudit.selectBalancedVisualElements(candidates, { maxElements: 999 });
  assert.equal(clampedCap.maxElements, VisualAudit.VISUAL_AUDIT_MAX_ELEMENTS_CAP);
  assert.equal(clampedCap.maxElements, 240);
});

test('1.4 WCAG contrast ratio check flags invisible (<1.5), severe (<3.0), normal-text AA (<4.5) while passing large text >= 3.0 and staying no-op without colors', () => {
  assert.equal(VisualAudit.computeWcagContrastRatio('#000000', '#ffffff'), 21);
  assert.equal(VisualAudit.computeWcagContrastRatio('rgb(255, 255, 255)', '#ffffff'), 1);
  assert.ok(VisualAudit.computeWcagContrastRatio('#767676', '#ffffff') >= 4.5);
  assert.ok(VisualAudit.computeWcagContrastRatio('#777777', '#ffffff') < 4.5);

  const audit = VisualAudit.auditVisualRegionGeometry({
    elements: [
      // Invisible same-color (<1.5) -> error
      { id: 'E1', role: 'label', text: '보이지 않는 텍스트', fontSizePx: 12, color: '#fefefe', backgroundColor: '#ffffff', rect: { left: 10, top: 10, width: 120, height: 20 } },
      // Severe low contrast (<3.0) -> error
      { id: 'E2', role: 'label', text: '흐린 텍스트', fontSizePx: 13, color: '#cccccc', backgroundColor: '#ffffff', rect: { left: 10, top: 40, width: 120, height: 20 } },
      // Normal text below 4.5 (~3.54:1) -> warning by default
      { id: 'E3', role: 'label', text: '보통 크기 경고', fontSizePx: 12, color: '#888888', backgroundColor: '#ffffff', rect: { left: 10, top: 70, width: 120, height: 20 } },
      // Large text (18px) at ~3.54:1 -> passes AA large (>=3.0)
      { id: 'E4', role: 'card-title', text: '큰 제목 통과', fontSizePx: 18, color: '#888888', backgroundColor: '#ffffff', rect: { left: 10, top: 100, width: 140, height: 28 } },
      // Bold 14px at ~3.54:1 -> passes AA large (>=3.0)
      { id: 'E5', role: 'card-title', text: '굵은 14px 통과', fontSizePx: 14, fontWeight: 700, color: '#888888', backgroundColor: '#ffffff', rect: { left: 10, top: 136, width: 140, height: 24 } },
      // Mock element without color -> safe no-op
      { id: 'E6', role: 'label', text: '색상 없는 모크', fontSizePx: 12, rect: { left: 10, top: 170, width: 120, height: 20 } },
    ],
  });

  const contrastDefects = audit.defects.filter((d) => d.code === 'low_contrast');
  const contrastWarnings = audit.warnings.filter((w) => w.code === 'low_contrast');
  assert.deepEqual(contrastDefects.map((d) => d.elementId), ['E1', 'E2']);
  assert.equal(contrastDefects[0].severity, 'error');
  assert.equal(contrastDefects[1].severity, 'error');
  assert.deepEqual(contrastWarnings.map((w) => w.elementId), ['E3']);
  assert.equal(contrastWarnings[0].severity, 'warning');

  // strictContrast promotes warning into defects
  const strictAudit = VisualAudit.auditVisualRegionGeometry({
    elements: [
      { id: 'E3', role: 'label', text: '엄격 검사', fontSizePx: 12, color: '#888888', backgroundColor: '#ffffff', rect: { left: 10, top: 70, width: 120, height: 20 } },
    ],
  }, { strictContrast: true });
  assert.equal(strictAudit.defects.filter((d) => d.code === 'low_contrast').length, 1);

  // Ancestor background walk via auditVisualDom
  const { doc, documentElement } = createMockDom();
  const card = doc.createElement('section');
  card.id = 'c-contrast';
  card._computedStyle = { backgroundColor: 'rgb(255, 255, 255)' };
  const span = doc.createElement('span');
  span.className = 'egd-card-title';
  span.textContent = '안보임';
  span._computedStyle = { color: 'rgb(245, 245, 245)', backgroundColor: 'rgba(0, 0, 0, 0)', fontSize: '13px' };
  span._customRect = { left: 10, top: 10, width: 100, height: 20 };
  card.appendChild(span);
  documentElement.appendChild(card);
  const domAudit = VisualAudit.auditVisualDom(card);
  assert.ok(domAudit.defects.some((d) => d.code === 'low_contrast'));
});

test('1.5 Empty/collapsed widgets & card-body vertical scroll overflow are detected in auditVisualDom and auditVisualSnapshot', () => {
  const { doc, documentElement } = createMockDom();
  const card = doc.createElement('section');
  card.id = 'card-collapsed';
  const body = doc.createElement('div');
  body.className = 'egd-widget-card-body';
  body.style.height = '0px';
  body._customRect = { left: 0, top: 0, width: 320, height: 0 };
  body.clientHeight = 200;
  body.scrollHeight = 360;
  const emptySvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  emptySvg.setAttribute('class', 'egd-widget-flow-svg');
  emptySvg._customRect = { left: 0, top: 0, width: 300, height: 180 };
  body.appendChild(emptySvg);
  card.appendChild(body);
  documentElement.appendChild(card);

  const domAudit = VisualAudit.auditVisualDom(card, { cardId: 'card-collapsed' });
  assert.ok(domAudit.defects.some((d) => d.code === 'empty_or_collapsed_widget'), 'zero-height body or empty SVG must emit empty_or_collapsed_widget');
  assert.ok(domAudit.defects.some((d) => d.code === 'widget_body_scroll_overflow'), 'overflowing widget-card-body must emit widget_body_scroll_overflow');
  assert.ok(domAudit.repairSuggestions.some((s) => s.action === 'resize_card' && s.defectCodes.includes('widget_body_scroll_overflow')));

  const snapAudit = VisualAudit.auditVisualSnapshot({
    cardId: 'card-snap',
    elements: [],
    widgetContainers: [
      { id: 'tbl-empty', kind: 'widget-table', rect: { left: 0, top: 0, width: 400, height: 0 }, contentItemCount: 0 },
    ],
    widgetBodies: [
      { id: 'body-ov', cardId: 'card-snap', scrollHeight: 420, clientHeight: 240 },
    ],
  });
  assert.ok(snapAudit.defects.some((d) => d.code === 'empty_or_collapsed_widget' && d.elementId === 'tbl-empty'));
  assert.ok(snapAudit.defects.some((d) => d.code === 'widget_body_scroll_overflow' && d.elementId === 'body-ov' && d.overflowHeightPx === 180));
});

test('1.6 SVG viewBox downscale computes effectiveFontPx and flags svg_text_scaled_too_small (< 9.5px)', () => {
  const { doc, documentElement } = createMockDom();
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'egd-widget-flow-svg');
  svg.setAttribute('viewBox', '0 0 1200 600');
  svg._customRect = { left: 0, top: 0, width: 480, height: 240 }; // scale = 0.4
  const txt = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
  txt.setAttribute('class', 'egd-widget-flow-label');
  txt.setAttribute('font-size', '14');
  txt.textContent = '축소된 노드 텍스트';
  txt._customRect = { left: 40, top: 40, width: 80, height: 14 };
  svg.appendChild(txt);
  documentElement.appendChild(svg);

  const shrunkAudit = VisualAudit.auditVisualDom(svg);
  const shrunkDefect = shrunkAudit.defects.find((d) => d.code === 'svg_text_scaled_too_small');
  assert.ok(shrunkDefect, '0.4 * 14 = 5.6px must flag svg_text_scaled_too_small');
  assert.equal(shrunkDefect.effectiveFontPx, 5.6);

  // At readable 0.85x scale (0.85 * 14 = 11.9px >= 9.5px) -> clean!
  svg._customRect = { left: 0, top: 0, width: 1020, height: 510 };
  const okAudit = VisualAudit.auditVisualDom(svg);
  assert.equal(okAudit.defects.some((d) => d.code === 'svg_text_scaled_too_small'), false);
});

test('1.7 Connector curve crossing-through-card (connector_crosses_card) & data-connector-occluded="true"', () => {
  const cards = [
    { id: 'c1', rect: { x: 0, y: 100, width: 200, height: 140 } },
    { id: 'c2', rect: { x: 300, y: 100, width: 200, height: 140 } },
    { id: 'c3', rect: { x: 600, y: 100, width: 200, height: 140 } },
  ];

  // Straight line c1 -> c3 pierces non-endpoint c2
  const badAudit = VisualAudit.auditVisualSnapshot({
    elements: [],
    cards,
    connectors: [
      {
        id: 'conn-bad',
        fromCardId: 'c1',
        toCardId: 'c3',
        pathPoints: [{ x: 200, y: 170 }, { x: 400, y: 170 }, { x: 600, y: 170 }],
      },
    ],
    connectorPills: [
      {
        id: 'pill-occluded-new',
        'data-connector-occluded': 'true',
        rect: { left: 320, top: 120, width: 70, height: 22 },
      },
      {
        id: 'pill-occluded-legacy',
        'data-pill-occluded': '1',
        rect: { left: 330, top: 130, width: 70, height: 22 },
      },
      {
        id: 'pill-visible-collision',
        rect: { left: 340, top: 140, width: 70, height: 22 },
      },
    ],
  });
  const crossDefect = badAudit.defects.find((d) => d.code === 'connector_crosses_card');
  assert.ok(crossDefect, 'straight connector piercing c2 must emit connector_crosses_card');
  assert.equal(crossDefect.elementId, 'conn-bad');
  assert.equal(crossDefect.cardId, 'c2');
  const pillCollisions = badAudit.defects.filter((d) => d.code === 'connector_pill_collision');
  assert.deepEqual(pillCollisions.map((d) => d.elementId), ['pill-visible-collision'], 'data-connector-occluded="true" and data-pill-occluded="1" must be skipped as occluded');

  // Detoured curve cleanly routing above c2 -> 0 crossing defects!
  const goodAudit = VisualAudit.auditVisualSnapshot({
    elements: [],
    cards,
    connectors: [
      {
        id: 'conn-good',
        fromCardId: 'c1',
        toCardId: 'c3',
        pathPoints: [{ x: 200, y: 120 }, { x: 400, y: 20 }, { x: 600, y: 120 }],
      },
    ],
  });
  assert.equal(goodAudit.defects.some((d) => d.code === 'connector_crosses_card'), false);
});

test('1.8 Narrative reading-order check flags jarring reversals while permitting vertical swimlanes, multi-row wrap, and serpentine', () => {
  // Reversed flow: A (left) -> B (far right, lower) -> C (far left, higher!)
  const reversed = VisualAudit.auditVisualSnapshot({
    elements: [],
    cards: [
      { id: 'A', rect: { x: 60, y: 260, width: 200, height: 120 } },
      { id: 'B', rect: { x: 640, y: 420, width: 200, height: 120 } },
      { id: 'C', rect: { x: 80, y: 80, width: 200, height: 120 } },
    ],
    connectors: [
      { id: 'e1', from: 'A', to: 'B' },
      { id: 'e2', from: 'B', to: 'C' },
    ],
  });
  assert.ok(reversed.defects.some((d) => d.code === 'narrative_order_reversed'), 'R->L + upward reversal must be flagged');

  // Allowed 1: clean vertical swimlane
  const vertical = VisualAudit.auditVisualSnapshot({
    elements: [],
    cards: [
      { id: 'V1', rect: { x: 100, y: 60, width: 220, height: 120 } },
      { id: 'V2', rect: { x: 100, y: 240, width: 220, height: 120 } },
      { id: 'V3', rect: { x: 100, y: 420, width: 220, height: 120 } },
    ],
    connectors: [
      { id: 'v1', from: 'V1', to: 'V2' },
      { id: 'v2', from: 'V2', to: 'V3' },
    ],
  });
  assert.equal(vertical.defects.some((d) => d.code === 'narrative_order_reversed'), false, 'vertical swimlane must be allowed');

  // Allowed 2: clean multi-row reading wrap (Row 1 L->R wraps down to Row 2 L->R)
  const multiRowWrap = VisualAudit.auditVisualSnapshot({
    elements: [],
    cards: [
      { id: 'R1', rect: { x: 60, y: 60, width: 200, height: 120 } },
      { id: 'R2', rect: { x: 340, y: 60, width: 200, height: 120 } },
      { id: 'R3', rect: { x: 60, y: 260, width: 200, height: 120 } },
      { id: 'R4', rect: { x: 340, y: 260, width: 200, height: 120 } },
    ],
    connectors: [
      { id: 'm1', from: 'R1', to: 'R2' },
      { id: 'm2', from: 'R2', to: 'R3' },
      { id: 'm3', from: 'R3', to: 'R4' },
    ],
  });
  assert.equal(multiRowWrap.defects.some((d) => d.code === 'narrative_order_reversed'), false, 'multi-row L->R wrap must be allowed');
});

// ============================================================================
// 2. Layer B Decision Audit (helper/egdesk-visual-decision-audit.mjs)
// ============================================================================

test('2.1 Layer B preserves compact per-element geometry & topography cards/connectors (with secret/path redaction) and treats grounded="unclear" strictly', async () => {
  let capturedReq = null;

  const choiceAns = (choice, confidence = 0.94, runnerUp = null) => ({
    type: 'choice',
    choice,
    confidence,
    probabilities: [
      { value: choice, probability: confidence },
      ...(runnerUp ? [{ value: runnerUp, probability: 0.04 }] : []),
    ],
  });

  const mockDecisionClient = {
    async decide(req) {
      capturedReq = req;
      const answers = {};
      for (const q of req.questions) {
        if (q.name === 'el_E2_grounded') {
          answers[q.name] = choiceAns('unclear', 0.92, 'grounded');
        } else if (q.name.endsWith('_value')) {
          answers[q.name] = choiceAns('essential', 0.96, 'redundant_or_filler');
        } else if (q.name.endsWith('_grounded')) {
          answers[q.name] = choiceAns('grounded', 0.96, 'unclear');
        } else if (q.name.endsWith('_form')) {
          answers[q.name] = choiceAns('visual_fit', 0.96, 'fragmented');
        } else if (q.name === 'board_placement') {
          answers[q.name] = choiceAns('natural_contextual', 0.96, 'misplaced_or_cramped');
        } else if (q.name === 'comprehension_3s') {
          answers[q.name] = choiceAns('clear_3s', 0.96, 'unclear_takeaway');
        }
      }
      return {
        model: DecisionAudit.GEMINI_DECISION_MODEL,
        answers,
        usage: { inputTokens: 200, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 40, totalTokens: 240 },
        latencyMs: 55,
      };
    },
  };

  const result = await DecisionAudit.runTwoLayerVisualAudit({
    geometryAudit: {
      ok: true,
      defectCount: 0,
      defects: [],
      elements: [
        {
          id: 'E1',
          role: 'card-title',
          text: 'Q4 매출 120억',
          rect: { left: 120, top: 80, width: 240, height: 28 },
          fontSizePx: 14,
          effectiveFontSizePx: 11.2,
          truncated: false,
        },
        {
          id: 'E2',
          role: 'chart-label',
          text: '목표 달성률 99%',
          rect: { left: 120, top: 120, width: 180, height: 20 },
          fontSizePx: 12,
          effectiveFontPx: 9.6,
          truncated: true,
        },
      ],
    },
    goal: 'Q4 매출 요약',
    evidenceItems: ['Q4 매출 120억 확정'],
    topographySummary: {
      cards: [
        { id: 'card-1', kind: 'widget', title: '매출 요약 sk-secret1234567890123456', rect: { x: 100, y: 60, width: 420, height: 260 } },
        { id: 'card-2', kind: 'memo', title: '메모 /Users/alice/private.txt', rect: { x: 580, y: 60, width: 320, height: 220 } },
      ],
      connectors: [
        { id: 'conn-1', fromCardId: 'card-1', toCardId: 'card-2', label: '근거 연결' },
      ],
      viewport: { width: 1440, height: 900 },
    },
    decisionClient: mockDecisionClient,
  });

  assert.ok(capturedReq, 'Layer B must invoke decisionClient.decide');
  const userContent = capturedReq.input?.[0]?.content || [];
  const jsonPart = userContent.find((p) => p?.type === 'input_json');
  const payload = jsonPart?.data;
  assert.ok(payload, 'decision request must carry input_json payload');
  const serializedInput = JSON.stringify(payload);
  assert.deepEqual(payload.elements[0].rect, { x: 120, y: 80, width: 240, height: 28 });
  assert.equal(payload.elements[0].fontSizePx, 14);
  assert.equal(payload.elements[0].effectiveFontSizePx, 11.2);
  assert.equal(payload.elements[1].effectiveFontSizePx, 9.6);
  assert.equal(payload.elements[1].truncated, true);
  assert.equal(payload.topographySummary.cards.length, 2);
  assert.deepEqual(payload.topographySummary.cards[0].rect, { x: 100, y: 60, width: 420, height: 260 });
  assert.deepEqual(payload.topographySummary.connectors, [{ id: 'conn-1', from: 'card-1', to: 'card-2', label: '근거 연결' }]);
  assert.equal(serializedInput.includes('sk-secret1234567890123456'), false, 'secrets inside topography card titles must be redacted');
  assert.equal(serializedInput.includes('/Users/alice/private.txt'), false, 'local paths inside topography card titles must be redacted');

  // Strict grounding: grounded='unclear' fails by default
  assert.equal(result.ok, true);
  assert.equal(result.pass, false, 'grounded="unclear" must fail pass by default in strict mode');
  assert.equal(result.unclearGrounded.length, 1);
  assert.equal(result.unclearGrounded[0].elementId, 'E2');
  assert.equal(result.decisionAudit.stats.unclearGroundedCount, 1);
  assert.ok(result.failedElements.some((f) => f.elementId === 'E2'));

  // Opt-out mode: failOnUnclearGrounded: false passes while exposing unclearGrounded & warnings
  const lenientReq = DecisionAudit.buildVisualAuditDecisionRequest({
    goal: 'Q4 매출 요약',
    elements: [{ id: 'E2', role: 'chart-label', text: '목표 달성률 99%' }],
  });
  const lenient = DecisionAudit.evaluateVisualAuditDecisions(
    {
      answers: {
        el_E2_value: choiceAns('essential', 0.96, 'redundant_or_filler'),
        el_E2_grounded: choiceAns('unclear', 0.92, 'grounded'),
        el_E2_form: choiceAns('visual_fit', 0.96, 'fragmented'),
        board_placement: choiceAns('natural_contextual', 0.96, 'misplaced_or_cramped'),
        comprehension_3s: choiceAns('clear_3s', 0.96, 'unclear_takeaway'),
      },
    },
    lenientReq,
    { failOnUnclearGrounded: false },
  );
  assert.equal(lenient.pass, true);
  assert.equal(lenient.unclearGrounded.length, 1);
  assert.ok(lenient.warnings.length >= 1);
});

// ============================================================================
// 3. 4 Shared Visual Widgets Mastery (EGDeskVisualWidgets.sys.mjs)
// ============================================================================

test('3.1 compare:matrix pads short rows, raises Korean height cap to 8 lines, and wires row.cardId click-to-spotlight; compare:side-by-side supports 3 columns', () => {
  const { doc } = createMockDom();
  const spotlighted = [];
  const tallKo = '가나다라마바사아자차카타파하 '.repeat(12).trim();
  const matrixSpec = {
    widgetType: 'compare',
    variant: 'matrix',
    title: '전략 비교 매트릭스',
    columns: ['비용', '속도', '안정성'],
    rows: [
      { label: '안 A', recommended: true, cardId: 'card-opt-a', cells: ['낮음'] }, // Short row (1 of 3 cells)
      { label: '안 B', cells: [tallKo, '보통', '높음'] },
    ],
  };

  const rendered = VisualWidgets.renderVisualWidget(doc, matrixSpec, {
    onSpotlightCard: (cid) => spotlighted.push(cid),
  });
  assert.equal(rendered.ok, true);
  assert.equal(rendered.widget.rows[0].cells.length, 3, 'short row must be padded to columns.length');
  assert.equal(rendered.widget.rows[0].cells[1].text, '-');
  assert.equal(rendered.widget.rows[0].cells[2].text, '-');

  const trs = rendered.element.querySelectorAll('tbody tr');
  assert.equal(trs.length, 2);
  assert.equal(trs[0].querySelectorAll('td').length, 3, 'rendered DOM row must have full 3 cells');
  assert.equal(trs[0].getAttribute('data-card-id'), 'card-opt-a');
  trs[0].click();
  assert.deepEqual(spotlighted, ['card-opt-a']);

  // Tall Korean cell height estimation allows >4 lines (up to 8 lines) via computeWidgetRecommendedSize
  const fourLineKo = '가나다라마바사아자차카타파하가나다라마바사아자차'; // ~24 Korean chars
  const eightLineKo = '가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다'; // 62 Korean chars
  const make6Col = (cellText) => ({
    widgetType: 'compare',
    variant: 'matrix',
    title: '6열 한글 높이 검증',
    columns: ['열1', '열2', '열3', '열4', '열5', '열6'],
    rows: [
      { label: '행 1', cells: [cellText, '보통', '보통', '보통', '보통', '보통'] },
      { label: '행 2', cells: [cellText, '보통', '보통', '보통', '보통', '보통'] },
      { label: '행 3', cells: [cellText, '보통', '보통', '보통', '보통', '보통'] },
    ],
  });
  const midRec = VisualWidgets.computeWidgetRecommendedSize(make6Col(fourLineKo));
  const tallRec = VisualWidgets.computeWidgetRecommendedSize(make6Col(eightLineKo));
  assert.ok(tallRec.height > midRec.height, `62-char Korean cell height must exceed shorter multi-line cell (mid=${midRec.height}, tall=${tallRec.height})`);

  // 3-column side-by-side
  const sbs3 = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'compare',
    variant: 'side-by-side',
    title: '3안 비교',
    left: { heading: '안 A', points: ['빠른 출시'] },
    center: { heading: '안 B', points: ['균형 설계'] },
    right: { heading: '안 C', points: ['장기 확장'] },
  });
  assert.equal(sbs3.ok, true);
  const grid3 = sbs3.element.querySelector('.egd-widget-compare-grid');
  assert.equal(grid3.getAttribute('data-cols'), '3');
  assert.equal(grid3.querySelectorAll('.egd-widget-compare-col').length, 3);
});

test('3.2 compare:quadrant adds native SVG <title> on truncated labels & point.cardId click-to-spotlight', () => {
  const { doc } = createMockDom();
  const spotlighted = [];
  const longLabel = '아주긴사분면항목라벨이름테스트확인';
  const rendered = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'compare',
    variant: 'quadrant',
    title: '우선순위 사분면',
    points: [
      { id: 'p1', label: longLabel, x: 80, y: 85, tone: 'good', cardId: 'card-quad-1' },
      { id: 'p2', label: '짧음', x: 20, y: 30, tone: 'neutral' },
    ],
  }, {
    onSpotlightCard: (cid) => spotlighted.push(cid),
  });
  assert.equal(rendered.ok, true);

  const groups = rendered.element.querySelectorAll('.egd-widget-quad-point');
  assert.equal(groups.length, 2);
  const titleEl = groups[0].querySelector('title');
  assert.ok(titleEl, 'truncated quadrant label must attach SVG <title> inside <g>');
  assert.equal(titleEl.textContent, longLabel);
  // Ensure <title> is NOT inside <text> (preserves clean <text>.textContent)
  assert.equal(groups[0].querySelector('text title'), null);
  assert.equal(groups[0].getAttribute('data-card-id'), 'card-quad-1');
  groups[0].click();
  assert.deepEqual(spotlighted, ['card-quad-1']);
});

test('3.3 chart:metrics keeps delta & caption distinct, supports cardId spotlight, ARIA list/listitem, and cap 8 with +N overflow summary', () => {
  const { doc } = createMockDom();
  const spotlighted = [];
  const items = Array.from({ length: 10 }, (_, idx) => ({
    label: `지표 ${idx + 1}`,
    value: `${(idx + 1) * 10}%`,
    delta: idx === 0 ? '+4%p' : '',
    caption: idx === 0 ? '전월 대비 성장' : `설명 ${idx + 1}`,
    tone: 'good',
    cardId: idx === 0 ? 'card-kpi-1' : '',
  }));

  const rendered = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'chart',
    variant: 'kpi',
    title: '핵심 성과 지표',
    items,
  }, {
    onSpotlightCard: (cid) => spotlighted.push(cid),
  });
  assert.equal(rendered.ok, true);
  assert.equal(rendered.widget.items.length, 8, 'cap raised from 6 to 8');
  assert.equal(rendered.widget.overflowCount, 2);

  const grid = rendered.element.querySelector('.egd-widget-metrics-grid');
  assert.equal(grid.getAttribute('role'), 'list');
  const tiles = rendered.element.querySelectorAll('.egd-widget-metric-tile');
  assert.equal(tiles.length, 8);
  assert.equal(tiles[0].getAttribute('role'), 'listitem');
  assert.equal(tiles[0].querySelector('.egd-widget-metric-delta').textContent, '+4%p');
  assert.equal(tiles[0].querySelector('.egd-widget-metric-caption').textContent, '전월 대비 성장');
  // Single-field fallback preserved for tile 1 (only caption supplied -> goes to delta)
  assert.equal(tiles[1].querySelector('.egd-widget-metric-delta').textContent, '설명 2');
  assert.equal(tiles[1].querySelector('.egd-widget-metric-caption'), null);

  assert.equal(tiles[0].getAttribute('data-card-id'), 'card-kpi-1');
  tiles[0].click();
  assert.deepEqual(spotlighted, ['card-kpi-1']);

  const overflowEl = rendered.element.querySelector('.egd-widget-metrics-overflow');
  assert.ok(overflowEl);
  assert.equal(overflowEl.textContent, '+2개 지표 더 있음');
});

test('3.4 chart:bar renders diverging negative/positive bars with zero baseline & data-bar-sign="negative", while keeping all-positive bars identical', () => {
  const { doc } = createMockDom();
  const negRendered = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'chart',
    variant: 'bar',
    title: '전년 대비 증감',
    unit: '%',
    items: [
      { label: '마케팅비', value: -40, tone: 'bad' },
      { label: '영업이익', value: 80, tone: 'good' },
      { label: '고정비', value: 0, tone: 'neutral' },
    ],
  });
  assert.equal(negRendered.ok, true);
  assert.equal(negRendered.widget.items[0].value, -40, 'negative value must NOT be clamped to 0');
  const list = negRendered.element.querySelector('.egd-widget-bar-list');
  assert.equal(list.getAttribute('data-diverging'), 'true');
  assert.equal(negRendered.element.querySelectorAll('.egd-widget-bar-zero-line').length, 3);
  const fills = negRendered.element.querySelectorAll('.egd-widget-bar-fill');
  assert.equal(fills[0].getAttribute('data-bar-sign'), 'negative');
  assert.equal(fills[0].style.width, '25%'); // 40/80 * 50%
  assert.equal(fills[0].style.left, '25%');  // 50% - 25%
  assert.equal(fills[1].getAttribute('data-bar-sign'), 'positive');
  assert.equal(fills[1].style.width, '50%');
  assert.equal(fills[1].style.left, '50%');

  // Extreme ±1e308 fuzz values never produce NaN or Infinity
  const extreme = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'chart',
    variant: 'bar',
    title: '극단값 테스트',
    items: [
      { label: '최소', value: -1e308 },
      { label: '최대', value: 1e308 },
    ],
  });
  assert.equal(extreme.ok, true);
  const exFills = extreme.element.querySelectorAll('.egd-widget-bar-fill');
  assert.equal(exFills[0].style.width, '50%');
  assert.equal(exFills[0].style.left, '0%');

  // All-positive bar chart stays 100% identical (no diverging attribute or zero line)
  const posRendered = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'chart',
    variant: 'bar',
    title: '양수 차트',
    items: [{ label: '달성', value: 75 }],
  });
  assert.equal(posRendered.element.querySelector('.egd-widget-bar-list').getAttribute('data-diverging'), null);
  assert.equal(posRendered.element.querySelector('.egd-widget-bar-zero-line'), null);
});

test('3.5 diagram:flow multi-blocker detour, <title> tooltips, 0.72x stage min-width, artboard rule tooltips, and diagram:layers spotlight/ARIA', () => {
  const { doc } = createMockDom();
  const spotlighted = [];

  // 4-col chain with a long-jump edge n1 -> n4 over 2 blocking nodes (n2, n3) + truncated long node label
  const flowSpec = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '멀티 블로커 우회 흐름도',
    nodes: [
      { id: 'n1', label: '초기 단계 업무 처리 노드', sublabel: '가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마', cardId: 'card-n1' },
      { id: 'n2', label: '중간 처리 A' },
      { id: 'n3', label: '중간 처리 B' },
      { id: 'n4', label: '최종 완료' },
    ],
    edges: [
      { from: 'n1', to: 'n2' },
      { from: 'n2', to: 'n3' },
      { from: 'n3', to: 'n4' },
      { from: 'n1', to: 'n4', label: '직행 경로' },
    ],
  };

  const flowRendered = VisualWidgets.renderVisualWidget(doc, flowSpec);
  assert.equal(flowRendered.ok, true);

  // Inspect actual rendered SVG viewBox, node rects, and Bezier edge path for n1 -> n4
  const svg = flowRendered.element.querySelector('.egd-widget-flow-svg');
  const vbParts = svg.getAttribute('viewBox').split(/\s+/).map(Number);
  const layoutWidth = vbParts[2];
  const nodeRectsById = new Map();
  for (const g of flowRendered.element.querySelectorAll('.egd-widget-flow-node')) {
    const id = g.getAttribute('data-egd-va-id');
    const r = g.querySelector('rect');
    nodeRectsById.set(id, {
      id,
      x: Number(r.getAttribute('x')),
      y: Number(r.getAttribute('y')),
      width: Number(r.getAttribute('width')),
      height: Number(r.getAttribute('height')),
    });
  }
  const edgePaths = flowRendered.element.querySelectorAll('path.egd-widget-flow-edge');
  assert.equal(edgePaths.length, 4, 'all 4 edges must render');
  const longPathEl = edgePaths[3]; // 4th edge: n1 -> n4
  const m = longPathEl.getAttribute('d').match(/M\s+([-\d.]+)\s+([-\d.]+)\s+Q\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/);
  assert.ok(m, `unexpected Bezier d attribute: ${longPathEl.getAttribute('d')}`);
  const [, x1, y1, cx, cy, x2, y2] = m.map(Number);
  const blockers = [nodeRectsById.get('n2'), nodeRectsById.get('n3')];
  for (let i = 1; i < 20; i += 1) {
    const t = i / 20;
    const inv = 1 - t;
    const bx = inv * inv * x1 + 2 * inv * t * cx + t * t * x2;
    const by = inv * inv * y1 + 2 * inv * t * cy + t * t * y2;
    for (const blk of blockers) {
      const inside = bx > blk.x + 2 && bx < blk.x + blk.width - 2 && by > blk.y + 2 && by < blk.y + blk.height - 2;
      assert.equal(inside, false, `long-jump curve pierced blocker ${blk.id} at t=${t}`);
    }
  }

  // Truncated node gets <title> inside <g>
  const firstNodeG = flowRendered.element.querySelector('.egd-widget-flow-node');
  assert.ok(firstNodeG.querySelector('title'), 'truncated flow node must carry native SVG <title>');
  // Downscale floor: layoutWidth > 720 -> .egd-widget-flow-stage sets min-width >= 0.72x while <svg> preserves <=1148 rule
  if (layoutWidth > 720) {
    const stage = flowRendered.element.querySelector('.egd-widget-flow-stage');
    const stageMinW = Number.parseFloat(stage.style.minWidth);
    assert.ok(stageMinW >= Math.ceil(layoutWidth * 0.72), `flow stage min-width must enforce >= 0.72x floor (got ${stageMinW} for ${layoutWidth})`);
    if (layoutWidth <= 1148) {
      assert.equal(svg.style.minWidth, '', 'svg minWidth remains omitted for <= 1148 (Wave 52R compatibility)');
    }
  }

  // diagram:artboard rule tooltips
  const artRendered = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'diagram',
    variant: 'artboard',
    title: '아트보드 툴팁',
    panels: [
      {
        title: '패널 1',
        rules: [{ key: '핵심 지표 규칙', value: '응답 지연 120ms 이하 유지' }],
      },
    ],
  });
  assert.equal(artRendered.ok, true);
  assert.equal(artRendered.element.querySelector('.egd-artboard-rule-k').getAttribute('title'), '핵심 지표 규칙');
  assert.equal(artRendered.element.querySelector('.egd-artboard-rule-v').getAttribute('title'), '응답 지연 120ms 이하 유지');

  // diagram:layers ARIA list/listitem + cardId click-to-spotlight
  const layersRendered = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'diagram',
    variant: 'layers',
    title: '아키텍처 계층',
    layers: [
      { id: 'l1', title: '표현 계층', items: ['HUD', 'Canvas'], cardId: 'card-layer-1' },
      { id: 'l2', title: '저장 계층', items: ['SQLite'] },
    ],
  }, {
    onSpotlightCard: (cid) => spotlighted.push(cid),
  });
  assert.equal(layersRendered.ok, true);
  const stack = layersRendered.element.querySelector('.egd-widget-layers');
  assert.equal(stack.getAttribute('role'), 'list');
  const bands = layersRendered.element.querySelectorAll('.egd-widget-layer-band');
  assert.equal(bands[0].getAttribute('role'), 'listitem');
  assert.equal(bands[0].getAttribute('data-card-id'), 'card-layer-1');
  bands[0].click();
  assert.deepEqual(spotlighted, ['card-layer-1']);
});

test('3.6 approval unifies reject copy, supports optional .egd-widget-approval-reason input & sourceCardId jump link', () => {
  const { doc } = createMockDom();
  const decisions = [];
  const spotlighted = [];

  const rendered = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'approval',
    actionType: 'send-email',
    headline: '외부 고객사 메일 발송 승인',
    targetLabel: 'ops@partner.invalid',
    rejectMode: true,
    sourceCardId: 'card-evidence-9',
  }, {
    onDecision: (payload) => { decisions.push(payload); return { ok: true }; },
    onSpotlightCard: (cid) => spotlighted.push(cid),
  });
  assert.equal(rendered.ok, true);

  const sourceBtn = rendered.element.querySelector('[data-testid="wgt-approval-source-link"]');
  assert.ok(sourceBtn, 'sourceCardId must render source evidence jump link');
  sourceBtn.click();
  assert.deepEqual(spotlighted, ['card-evidence-9']);

  const approveBtn = rendered.element.querySelector('[data-testid="wgt-approval-approve"]');
  const cancelBtn = rendered.element.querySelector('[data-testid="wgt-approval-cancel"]');
  assert.equal(approveBtn.getAttribute('data-action'), 'approve');
  assert.equal(cancelBtn.getAttribute('data-action'), 'cancel');
  assert.equal(cancelBtn.textContent, '반려');

  const reasonInput = rendered.element.querySelector('.egd-widget-approval-reason');
  assert.ok(reasonInput, 'rejectMode/allowRejectReason must render .egd-widget-approval-reason input');
  reasonInput.value = '수신자 명단 재검토 필요';
  cancelBtn.click();

  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].decision, 'cancel');
  assert.equal(decisions[0].reason, '수신자 명단 재검토 필요');
  assert.equal(rendered.element.querySelector('[data-testid="wgt-approval-status"]').textContent, '반려됨');
  assert.equal(cancelBtn.textContent, '✕ 반려됨');
  assert.ok(rendered.element.querySelector('[data-testid="wgt-approval-consequence"]').textContent.includes('수신자 명단 재검토 필요'));

  // Default approval without rejectMode preserves '실행 취소됨' backward compatibility
  const legacyRendered = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'approval',
    headline: '기본 취소 호환성',
  });
  legacyRendered.element.querySelector('[data-testid="wgt-approval-cancel"]').click();
  assert.equal(legacyRendered.element.querySelector('[data-testid="wgt-approval-status"]').textContent, '실행 취소됨');
  assert.equal(legacyRendered.element.querySelector('[data-testid="wgt-approval-cancel"]').textContent, '✕ 취소됨');
});

// ============================================================================
// 4. Ontology Map & Surface Ontology Provenance Polish
// ============================================================================

test('4.1 EGDeskOntologyMapV2 preserves string transcriptRef (blocking raw paths) and surfaces candidateOnly & recordKind in view models', () => {
  const graph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      { id: 'subj-1', type: 'world_subject', label: '배포 파이프라인', layer: 'virtual' },
      { id: 'fact-str', type: 'fact', about: 'subj-1', label: '스테이징 자동 검증', value: '활성', timeSlice: 'present' },
      { id: 'fact-path', type: 'fact', about: 'subj-1', label: '보안 경로 차단 확인', value: '검증', timeSlice: 'present' },
    ],
    edges: [
      { id: 'e-1', source: 'fact-str', target: 'subj-1', relation: 'about', kind: 'fact' },
      { id: 'e-2', source: 'fact-path', target: 'subj-1', relation: 'about', kind: 'fact' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [
      {
        changeId: 'chg-str-ref',
        kind: 'fact_note',
        at: '2026-12-17T08:10:00Z',
        aboutConceptId: 'subj-1',
        added: [{ collection: 'nodes', key: 'fact-str', record: { id: 'fact-str', type: 'fact' } }],
        changes: [],
        provenance: {
          originHost: 'vpc:qa-lab',
          resourceHost: 'pc:owner',
          transcriptRef: 'thread-str-only-42',
          candidateOnly: true,
          recordKind: 'vpc_candidate_fact',
        },
      },
      {
        changeId: 'chg-path-ref',
        kind: 'fact_note',
        at: '2026-12-17T08:15:00Z',
        aboutConceptId: 'subj-1',
        added: [{ collection: 'nodes', key: 'fact-path', record: { id: 'fact-path', type: 'fact' } }],
        changes: [],
        provenance: {
          originHost: 'vpc:qa-lab',
          resourceHost: 'pc:owner',
          transcriptRef: '/Users/alice/secret/chat.db',
          candidateOnly: false,
          recordKind: 'vpc_verified_fact',
        },
      },
    ],
  };

  const humanModel = OntologyMapV2.buildOntologyHumanModel(graph, {
    focusedTopicId: 'subj-1',
    vpcSources: { 'vpc:qa-lab': { status: 'active', label: 'QA 랩' } },
  });
  const allHumanEntries = humanModel.focusedTopic.slices.flatMap((s) => s.entries);
  const strEntry = allHumanEntries.find((e) => e.factId === 'fact-str');
  const pathEntry = allHumanEntries.find((e) => e.factId === 'fact-path');

  assert.ok(strEntry, 'fact with string transcriptRef must be present');
  assert.deepEqual(strEntry.provenance.vpcProvenance.transcriptRef, { threadId: 'thread-str-only-42', seq: null });
  assert.equal(strEntry.candidateOnly, true);
  assert.equal(strEntry.recordKind, 'vpc_candidate_fact');

  assert.ok(pathEntry, 'fact with raw path transcriptRef must still render safely');
  assert.equal(pathEntry.provenance.vpcProvenance.transcriptRef, null, 'raw filesystem path transcriptRef must be dropped');
  assert.equal(pathEntry.candidateOnly, false);
  assert.equal(pathEntry.recordKind, 'vpc_verified_fact');

  const loopModel = OntologyMapV2.buildOntologyWorldLoopModel(graph, {
    focusedTopicId: 'subj-1',
    vpcSources: { 'vpc:qa-lab': { status: 'active', label: 'QA 랩' } },
  });
  const loopEntry = loopModel.focusedTopic.slices.flatMap((s) => s.entries).find((e) => e.factId === 'fact-str');
  assert.equal(loopEntry.candidateOnly, true);
  assert.equal(loopEntry.recordKind, 'vpc_candidate_fact');
  assert.deepEqual(loopEntry.provenance.vpcProvenance.transcriptRef, { threadId: 'thread-str-only-42', seq: null });
});

test('4.2 EGDeskSurfaceOntology preserves seq in egd-vpc-open-source (Wave 47 deepEqual-compatible), renders .egd-vpc-candidate-badge, and enables keyboard Enter/Space on span chip', () => {
  const { doc, documentElement } = createMockDom();
  const zone = createOntologyZone({});
  const { renderVpcProvenanceChip, renderVpcCandidateBadge } = zone.spawnOntologyMapCard;

  const receivedCallbacks = [];
  const receivedEvents = [];
  const parentClicks = [];

  const parentBtn = doc.createElement('button');
  parentBtn.addEventListener('click', () => parentClicks.push('parent'));
  parentBtn.addEventListener('egd-vpc-open-source', (ev) => receivedEvents.push(ev));

  const vpcProv = {
    originHost: 'vpc:qa-lab',
    resourceHost: 'pc:owner',
    status: 'active',
    label: 'QA 랩',
    transcriptRef: { threadId: 'thr-901', seq: 17 },
    candidateOnly: true,
    recordKind: 'vpc_candidate_fact',
  };

  // Span mode (inside fact-row humanBtn): keeps tagName === 'SPAN' AND becomes keyboard operable
  const spanChip = renderVpcProvenanceChip(doc, vpcProv, {
    asSpan: true,
    onOpenSource: (detail) => receivedCallbacks.push(detail),
  });
  const candBadge = renderVpcCandidateBadge(doc, vpcProv);
  parentBtn.appendChild(spanChip);
  parentBtn.appendChild(candBadge);
  documentElement.appendChild(parentBtn);

  assert.equal(spanChip.tagName, 'SPAN', 'preserves SPAN tagName for Wave 47 compatibility');
  assert.equal(spanChip.getAttribute('role'), 'button');
  assert.equal(spanChip.getAttribute('tabindex'), '0');
  assert.equal(spanChip.getAttribute('data-vpc-transcript-seq'), '17');

  assert.ok(candBadge);
  assert.equal(candBadge.className, 'egd-vpc-candidate-badge');
  assert.equal(candBadge.textContent, '검토 후보');
  assert.equal(candBadge.getAttribute('data-vpc-record-kind'), 'vpc_candidate_fact');

  // Non-candidate omits badge
  assert.equal(renderVpcCandidateBadge(doc, { ...vpcProv, candidateOnly: false }), null);

  // Keyboard Enter triggers open-source jump without bubbling click to parentBtn
  let prevented = false;
  let stopped = false;
  spanChip.dispatchEvent({
    type: 'keydown',
    key: 'Enter',
    bubbles: true,
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(parentClicks.length, 0);
  assert.equal(receivedCallbacks.length, 1);
  assert.equal(receivedEvents.length, 1);

  // Wave 47 compatibility: assert.deepEqual(detail, { vpcId, threadId }) STILL PASSES AND detail.seq === 17!
  assert.deepEqual(receivedEvents[0].detail, { vpcId: 'vpc:qa-lab', threadId: 'thr-901' });
  assert.equal(receivedEvents[0].detail.seq, 17);
  assert.equal(receivedCallbacks[0].seq, 17);

  // IME composing keydown must be ignored
  spanChip.dispatchEvent({
    type: 'keydown',
    key: 'Enter',
    isComposing: true,
    keyCode: 229,
    bubbles: true,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(receivedEvents.length, 1, 'IME composing Enter must NOT trigger open-source');

  // Keyboard Space also triggers open-source
  spanChip.dispatchEvent({
    type: 'keydown',
    key: ' ',
    bubbles: true,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(receivedEvents.length, 2);
  assert.equal(receivedEvents[1].detail.seq, 17);

  // Static hygiene: zero em-dash in both ontology files
  const mapV2Src = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs'), 'utf8');
  const surfOntSrc = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8');
  assert.equal(mapV2Src.includes('\u2014'), false, 'zero em-dashes in EGDeskOntologyMapV2.sys.mjs');
  assert.equal(surfOntSrc.includes('\u2014'), false, 'zero em-dashes in EGDeskSurfaceOntology.mjs');
});
