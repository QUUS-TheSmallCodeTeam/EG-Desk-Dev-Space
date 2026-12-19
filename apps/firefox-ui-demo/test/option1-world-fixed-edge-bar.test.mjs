import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EDGE_CONTEXT_BAR_ID,
  EDGE_CONTEXT_BAR_ROOT_ATTR,
  WORLD_FIXED_CANVAS_ROOT_ATTR,
  describeSelectedCardKind,
  resolveEdgeContextBarModel,
  isWorldFixedCanvasActive,
  isEdgeContextBarActive,
  createEdgeContextBar,
} from '../overlay/resources/EGDeskEdgeContextBar.sys.mjs';

import {
  screenLabelsActive,
} from '../overlay/resources/EGDeskScreenLabels.sys.mjs';

import {
  computeConnectorPillWorldBox,
  deconflictConnectorPillPlacements,
} from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

function makeFakeElement(tag) {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const children = [];
  const el = {
    tagName: String(tag).toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    title: '',
    type: '',
    placeholder: '',
    value: '',
    hidden: false,
    disabled: false,
    isConnected: true,
    dataset: {},
    style: {},
    children,
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      contains: (n) => classes.has(n),
    },
    get firstChild() { return children[0] || null; },
    appendChild(child) { children.push(child); child.parentNode = el; return child; },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
      el.isConnected = false;
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      const list = listeners.get(ev.type) || [];
      ev.preventDefault ||= () => {};
      ev.stopPropagation ||= () => {};
      list.forEach(fn => fn(ev));
    },
    click() { el.dispatchEvent({ type: 'click' }); },
    blur() { if (el._doc?.activeElement === el) el._doc.activeElement = null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (sel.startsWith('.') && String(ch.className || '').split(/\s+/).includes(sel.slice(1))) {
            out.push(ch);
          } else if (sel.startsWith('[data-testid="') && ch.getAttribute('data-testid') === sel.slice(14, -2)) {
            out.push(ch);
          }
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
  };
  return el;
}

function makeFakeDoc({ worldFixed = true, edgeBar = true } = {}) {
  const root = makeFakeElement('html');
  root.classList.add('egd-design-virtual');
  root.setAttribute('data-egd-card-chrome-layer', '1');
  if (worldFixed) root.setAttribute(WORLD_FIXED_CANVAS_ROOT_ATTR, '1');
  if (edgeBar) root.setAttribute(EDGE_CONTEXT_BAR_ROOT_ATTR, '1');
  const body = makeFakeElement('body');
  root.appendChild(body);
  const doc = {
    documentElement: root,
    body,
    activeElement: null,
    createElement(tag) {
      const el = makeFakeElement(tag);
      el._doc = doc;
      return el;
    },
  };
  return doc;
}

test('Option 1: world-fixed canvas disables inverse-zoom screenLabelsActive', () => {
  const fixedDoc = makeFakeDoc({ worldFixed: true });
  assert.equal(isWorldFixedCanvasActive(fixedDoc.documentElement), true);
  assert.equal(screenLabelsActive(fixedDoc.documentElement), false);

  const legacyDoc = makeFakeDoc({ worldFixed: false });
  assert.equal(isWorldFixedCanvasActive(legacyDoc.documentElement), false);
  assert.equal(screenLabelsActive(legacyDoc.documentElement), true);
});

test('Option 1: computeConnectorPillWorldBox keeps constant world size across zooms when worldFixed=true', () => {
  const placement = { x: 400, y: 200, tight: false, placement: 'center' };
  const z100 = computeConnectorPillWorldBox(placement, { label: '흐름 연결', zoom: 1, screenLabels: true, worldFixed: true });
  const z040 = computeConnectorPillWorldBox(placement, { label: '흐름 연결', zoom: 0.4, screenLabels: true, worldFixed: true });
  const z180 = computeConnectorPillWorldBox(placement, { label: '흐름 연결', zoom: 1.8, screenLabels: true, worldFixed: true });

  assert.deepEqual(z040, z100);
  assert.deepEqual(z180, z100);

  // Legacy comparison: without worldFixed, 0.4x zoom inflates pill world box by 2.5x.
  const legacy040 = computeConnectorPillWorldBox(placement, { label: '흐름 연결', zoom: 0.4, screenLabels: true, worldFixed: false });
  assert.ok(legacy040.halfWidth > z040.halfWidth * 2);
});

test('Option 1: deconflictConnectorPillPlacements uses world-unit spacing when worldFixed=true', () => {
  const a = { item: { id: 'c1', label: 'A' }, resolvedPlacement: { x: 100, y: 100 } };
  const b = { item: { id: 'c2', label: 'B' }, resolvedPlacement: { x: 102, y: 100 } };
  const nudged = deconflictConnectorPillPlacements([a, b], { zoom: 0.35, screenLabels: false, worldFixed: true });
  assert.equal(nudged, 1);
  assert.ok(Math.abs(a.resolvedPlacement.y - b.resolvedPlacement.y) < 120);
});

test('Option 1: describeSelectedCardKind classifies card types', () => {
  assert.equal(describeSelectedCardKind({ id: 'card-1', classList: { contains: c => c === 'egd-browser-card' } }), 'browser');
  assert.equal(describeSelectedCardKind({ id: 'card-dev-chat', classList: { contains: () => false } }), 'chat');
  assert.equal(describeSelectedCardKind({ id: 'card-dev-files', classList: { contains: () => false } }), 'files');
  assert.equal(describeSelectedCardKind({ id: 'widget-dev-status', classList: { contains: () => false } }), 'widget');
});

test('Option 1: resolveEdgeContextBarModel covers hidden, multi, general, and browser cards', () => {
  assert.equal(resolveEdgeContextBarModel([]).open, false);
  assert.equal(resolveEdgeContextBarModel([]).mode, 'hidden');

  const multi = resolveEdgeContextBarModel([{ id: 'a' }, { id: 'b' }]);
  assert.equal(multi.open, true);
  assert.equal(multi.mode, 'multi');
  assert.equal(multi.count, 2);

  const general = resolveEdgeContextBarModel(
    [{ id: 'widget-1', dataset: { cardKind: 'widget' } }],
    { getTitle: () => '상태 위젯', canSideDock: () => true },
  );
  assert.equal(general.mode, 'single');
  assert.equal(general.kind, 'widget');
  assert.equal(general.title, '상태 위젯');
  assert.equal(general.canSideDock, true);

  const browserNoState = resolveEdgeContextBarModel(
    [{ id: 'br-0', dataset: { cardKind: 'browser' } }],
  );
  assert.equal(browserNoState.canBack, false);
  assert.equal(browserNoState.canForward, false);

  const browser = resolveEdgeContextBarModel(
    [{ id: 'br-1', dataset: { cardKind: 'browser' } }],
    { getUrl: () => 'https://example.com', getBrowserState: () => ({ canBack: true, canForward: false }) },
  );
  assert.equal(browser.mode, 'single');
  assert.equal(browser.kind, 'browser');
  assert.equal(browser.url, 'https://example.com');
  assert.equal(browser.canBack, true);
  assert.equal(browser.canForward, false);
  assert.equal(browser.canSideDock, false);
});

test('Option 1: createEdgeContextBar toggles visibility, triggers actions, and guards IME Enter', () => {
  const doc = makeFakeDoc({ worldFixed: true, edgeBar: true });
  assert.equal(isEdgeContextBarActive(doc.documentElement), true);

  let selected = [];
  const calls = [];
  const bar = createEdgeContextBar({
    document: doc,
    getHostParent: () => doc.body,
    getSelectedCards: () => selected,
    getTitle: (c) => c.title,
    getUrl: (c) => c.url,
    getBrowserState: () => ({ canBack: true, canForward: false }),
    canSideDock: () => true,
    actions: {
      onFocusToggle: (id) => calls.push(['focus', id]),
      onMinimize: (id) => calls.push(['min', id]),
      onSideDock: (id) => calls.push(['sidedock', id]),
      onClose: (id) => calls.push(['close', id]),
      onBack: (id) => calls.push(['back', id]),
      onReload: (id) => calls.push(['reload', id]),
      onNavigate: (id, url) => calls.push(['nav', id, url]),
      onDeselectAll: () => calls.push(['deselect']),
    },
  });

  // 0 selected -> hidden
  bar.sync();
  const el = bar.getElement();
  assert.ok(el);
  assert.equal(el.id, EDGE_CONTEXT_BAR_ID);
  assert.equal(el.hidden, true);

  // 1 general card -> visible with title & actions
  selected = [{ id: 'w-1', title: '온톨로지 흐름', dataset: { cardKind: 'widget' } }];
  bar.sync();
  assert.equal(el.hidden, false);
  assert.equal(el.getAttribute('data-mode'), 'single');
  el.querySelector('[data-testid="egd-ecb-focus"]').click();
  el.querySelector('[data-testid="egd-ecb-min"]').click();
  el.querySelector('[data-testid="egd-ecb-sidedock"]').click();
  el.querySelector('[data-testid="egd-ecb-close"]').click();
  assert.deepEqual(calls, [
    ['focus', 'w-1'],
    ['min', 'w-1'],
    ['sidedock', 'w-1'],
    ['close', 'w-1'],
  ]);

  // 1 browser card -> nav + URL input with IME composition guard
  calls.length = 0;
  selected = [{ id: 'br-1', title: 'Browser', url: 'https://example.com', dataset: { cardKind: 'browser' } }];
  bar.sync();
  assert.equal(el.getAttribute('data-card-kind'), 'browser');
  const urlInput = el.querySelector('[data-testid="egd-ecb-url-input"]');
  assert.ok(urlInput);
  assert.equal(urlInput.value, 'https://example.com');
  urlInput.value = '한글검색';
  urlInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: true });
  assert.equal(calls.length, 0);
  urlInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false });
  assert.deepEqual(calls, [['nav', 'br-1', '한글검색']]);

  // 2 cards -> multi badge + deselect
  calls.length = 0;
  selected = [{ id: 'a' }, { id: 'b' }];
  bar.sync();
  assert.equal(el.getAttribute('data-mode'), 'multi');
  el.querySelector('[data-testid="egd-ecb-deselect"]').click();
  assert.deepEqual(calls, [['deselect']]);

  // Back to 0 -> hidden
  selected = [];
  bar.sync();
  assert.equal(el.hidden, true);
  bar.destroy();
});
