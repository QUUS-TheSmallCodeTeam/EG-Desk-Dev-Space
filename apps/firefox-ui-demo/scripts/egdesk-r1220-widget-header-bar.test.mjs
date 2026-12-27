import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EDGE_CONTEXT_BAR_ROOT_ATTR,
  WORLD_FIXED_CANVAS_ROOT_ATTR,
  createEdgeContextBar,
} from '../overlay/resources/EGDeskEdgeContextBar.sys.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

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
    remove() { if (el.parentNode) el.parentNode.removeChild(el); el.isConnected = false; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    dispatchEvent(ev) {
      ev.preventDefault ||= () => {};
      ev.stopPropagation ||= () => {};
      (listeners.get(ev.type) || []).forEach(fn => fn(ev));
    },
    click() { el.dispatchEvent({ type: 'click' }); },
    querySelectorAll(sel) {
      const out = [];
      const selectors = sel.split(',').map(s => s.trim()).filter(Boolean);
      const matchOne = (node, s) => {
        if (s.startsWith('.')) return String(node.className || '').split(/\s+/).includes(s.slice(1));
        if (s.startsWith('[data-testid="')) return node.getAttribute('data-testid') === s.slice(14, -2);
        return false;
      };
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (selectors.some(s => matchOne(ch, s))) out.push(ch);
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

function makeFakeDoc() {
  const root = makeFakeElement('html');
  root.setAttribute(WORLD_FIXED_CANVAS_ROOT_ATTR, '1');
  root.setAttribute(EDGE_CONTEXT_BAR_ROOT_ATTR, '1');
  const body = makeFakeElement('body');
  root.appendChild(body);
  return {
    documentElement: root,
    body,
    activeElement: null,
    createElement(tag) { return makeFakeElement(tag); },
  };
}

test('edge context bar getTitle extracts .egd-widget-card-title and .egd-result-card-title instead of falling back to card id', () => {
  const match = surfaceSource.match(/getTitle:\s*\(card\)\s*=>\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(match, 'getTitle must exist in ensureOption1EdgeContextBar');
  const getTitle = new Function('card', match[1]);

  const widgetCard = makeFakeElement('article');
  widgetCard.id = 'egd-widget-card-7';
  const widgetTitle = makeFakeElement('span');
  widgetTitle.className = 'egd-widget-card-title';
  widgetTitle.textContent = '분기 매출 비교 v2';
  widgetCard.appendChild(widgetTitle);
  assert.equal(getTitle(widgetCard), '분기 매출 비교 v2', 'must read .egd-widget-card-title instead of card id');

  const resultCard = makeFakeElement('article');
  resultCard.id = 'egd-result-card-9';
  const resultTitle = makeFakeElement('strong');
  resultTitle.className = 'egd-result-card-title';
  resultTitle.textContent = '3분기 보고서 v3';
  resultCard.appendChild(resultTitle);
  assert.equal(getTitle(resultCard), '3분기 보고서 v3', 'must read .egd-result-card-title instead of card id');
});

test('edge context bar updates title in place without replacing action buttons when only card title changes', () => {
  const doc = makeFakeDoc();
  const card = { id: 'wgt-1', title: '초안 v1', dataset: { cardKind: 'widget' } };
  const calls = [];
  const bar = createEdgeContextBar({
    document: doc,
    getHostParent: () => doc.body,
    getSelectedCards: () => [card],
    getTitle: (c) => c.title,
    canSideDock: () => true,
    actions: {
      onMinimize: (id) => calls.push(['min', id]),
    },
  });

  bar.sync();
  const barEl = bar.getElement();
  const titleSpanBefore = barEl.querySelector('[data-testid="egd-ecb-title"]');
  const minBtnBefore = barEl.querySelector('[data-testid="egd-ecb-min"]');
  assert.equal(titleSpanBefore.textContent, '초안 v1');
  assert.equal(titleSpanBefore.title, '초안 v1');

  // Rename card title (e.g. blur from inline editor or chat room switch) while user is pressing minimize button
  card.title = '확정 v2';
  bar.sync();

  const titleSpanAfter = barEl.querySelector('[data-testid="egd-ecb-title"]');
  const minBtnAfter = barEl.querySelector('[data-testid="egd-ecb-min"]');
  assert.equal(titleSpanAfter.textContent, '확정 v2');
  assert.equal(titleSpanAfter.title, '확정 v2');
  assert.strictEqual(minBtnAfter, minBtnBefore, 'action buttons must not be destroyed and recreated on title-only update');
  minBtnBefore.click();
  assert.deepEqual(calls, [['min', 'wgt-1']]);
});

test('chat frame title change, widget rename, and result card redraw notify edgeContextBar.sync', () => {
  const chatTitleIdx = surfaceSource.indexOf('const name = ChatFrame.chatFrameTitle(');
  assert.ok(chatTitleIdx > 0);
  const chatSlice = surfaceSource.slice(chatTitleIdx, chatTitleIdx + 480);
  assert.match(chatSlice, /state\.edgeContextBar\?\.sync\?\.\(\)/, 'chat room switch/rename must sync edgeContextBar');

  const renameIdx = surfaceSource.indexOf("markAgendaDirty('widget-rename', shell.root);");
  assert.ok(renameIdx > 0);
  const renameSlice = surfaceSource.slice(renameIdx, renameIdx + 240);
  assert.match(renameSlice, /state\.edgeContextBar\?\.sync\?\.\(\)/, 'widget rename must sync edgeContextBar');

  const resultIdx = surfaceSource.indexOf("title.textContent = shown.title; title.setAttribute('title', shown.title);");
  assert.ok(resultIdx > 0);
  const resultSlice = surfaceSource.slice(resultIdx, resultIdx + 240);
  assert.match(resultSlice, /state\.edgeContextBar\?\.sync\?\.\(\)/, 'result card redraw must sync edgeContextBar');
});
