import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EDGE_CONTEXT_BAR_ID,
  EDGE_CONTEXT_BAR_ROOT_ATTR,
  WORLD_FIXED_CANVAS_ROOT_ATTR,
  createEdgeContextBar,
} from '../overlay/resources/EGDeskEdgeContextBar.sys.mjs';

function makeEl(tag, doc, attrsInit = {}) {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const children = [];
  const el = {
    tagName: String(tag).toUpperCase(),
    id: attrsInit.id || '',
    className: '',
    textContent: '',
    title: '',
    type: '',
    placeholder: '',
    value: '',
    hidden: false,
    disabled: false,
    isConnected: true,
    parentNode: null,
    dataset: { ...(attrsInit.dataset || {}) },
    style: {},
    children,
    _doc: doc,
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      contains: (n) => classes.has(n),
    },
    get firstChild() { return children[0] || null; },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== el) child.parentNode.removeChild(child);
      children.push(child);
      child.parentNode = el;
      if (doc && el._inDom) markConnected(child, true);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      markConnected(child, false);
      return child;
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
      markConnected(el, false);
    },
    contains(other) {
      if (other === el) return true;
      for (const ch of children) {
        if (ch.contains?.(other)) return true;
      }
      return false;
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
  el._inDom = false;
  return el;
}

function markConnected(node, connected) {
  node.isConnected = connected;
  node._inDom = connected;
  for (const ch of node.children || []) markConnected(ch, connected);
}

function makeDom({ edgeBar = '1' } = {}) {
  const byId = new Map();
  const doc = {
    activeElement: null,
    createElement(tag) {
      return makeEl(tag, doc);
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    registerCard(id, opts = {}) {
      const card = makeEl('div', doc, { id, dataset: opts.dataset || { cardKind: 'widget' } });
      card.title = opts.title || id;
      card.url = opts.url || '';
      card.hidden = Boolean(opts.hidden);
      markConnected(card, true);
      byId.set(id, card);
      return card;
    },
    unregisterCard(id) {
      const card = byId.get(id);
      if (card) markConnected(card, false);
      byId.delete(id);
    },
  };
  const root = makeEl('html', doc);
  root._inDom = true;
  root.setAttribute(WORLD_FIXED_CANVAS_ROOT_ATTR, '1');
  if (edgeBar !== null) root.setAttribute(EDGE_CONTEXT_BAR_ROOT_ATTR, edgeBar);
  const body = makeEl('body', doc);
  root.appendChild(body);
  doc.documentElement = root;
  doc.body = body;
  return doc;
}

test('r1220 bar-target: stale close/min/focus/sidedock buttons do nothing after selection switches A -> B or A -> A+B', () => {
  const doc = makeDom();
  const cardA = doc.registerCard('card-a', { title: 'Card A' });
  const cardB = doc.registerCard('card-b', { title: 'Card B' });
  let selected = [cardA];
  const calls = [];
  const bar = createEdgeContextBar({
    document: doc,
    getHostParent: () => doc.body,
    getSelectedCards: () => selected,
    getTitle: (c) => c.title,
    canSideDock: () => true,
    actions: {
      onFocusToggle: (id) => calls.push(['focus', id]),
      onMinimize: (id) => calls.push(['min', id]),
      onSideDock: (id) => calls.push(['sidedock', id]),
      onClose: (id) => calls.push(['close', id]),
    },
  });

  bar.sync();
  const el = bar.getElement();
  const closeA = el.querySelector('[data-testid="egd-ecb-close"]');
  const minA = el.querySelector('[data-testid="egd-ecb-min"]');
  const focusA = el.querySelector('[data-testid="egd-ecb-focus"]');
  const dockA = el.querySelector('[data-testid="egd-ecb-sidedock"]');

  // Selection changes to B without bar.sync() having run yet.
  selected = [cardB];
  closeA.click();
  minA.click();
  focusA.click();
  dockA.click();
  assert.deepEqual(calls, [], 'stale A buttons must not act on A or redirect to B');
  assert.equal(el.getAttribute('data-card-id'), 'card-b', 'stale click must trigger re-sync to B');

  // Render fresh B buttons, then expand selection to [B, A] (group/multi) without bar.sync().
  const closeB = el.querySelector('[data-testid="egd-ecb-close"]');
  selected = [cardB, cardA];
  closeB.click();
  assert.deepEqual(calls, [], 'single button must not fire when live selection is multi');
  assert.equal(el.getAttribute('data-mode'), 'multi');
});

test('r1220 bar-target: stale browser buttons and URL Enter do nothing after selection changes or card is hidden/replaced', () => {
  const doc = makeDom();
  const brA = doc.registerCard('br-a', { url: 'https://a.example', dataset: { cardKind: 'browser' } });
  const brB = doc.registerCard('br-b', { url: 'https://b.example', dataset: { cardKind: 'browser' } });
  let selected = [brA];
  const calls = [];
  const bar = createEdgeContextBar({
    document: doc,
    getHostParent: () => doc.body,
    getSelectedCards: () => selected,
    getUrl: (c) => c.url,
    getBrowserState: () => ({ canBack: true, canForward: true }),
    actions: {
      onBack: (id) => calls.push(['back', id]),
      onForward: (id) => calls.push(['forward', id]),
      onReload: (id) => calls.push(['reload', id]),
      onNavigate: (id, url) => calls.push(['nav', id, url]),
    },
  });

  bar.sync();
  const el = bar.getElement();
  const backA = el.querySelector('[data-testid="egd-ecb-back"]');
  const fwdA = el.querySelector('[data-testid="egd-ecb-forward"]');
  const reloadA = el.querySelector('[data-testid="egd-ecb-reload"]');
  const urlA = el.querySelector('[data-testid="egd-ecb-url-input"]');

  // Replace br-a with a new DOM node reusing the same ID.
  doc.unregisterCard('br-a');
  const brANew = doc.registerCard('br-a', { url: 'https://new-a.example', dataset: { cardKind: 'browser' } });
  selected = [brANew];
  urlA.value = 'https://evil.example';
  urlA.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false });
  backA.click();
  fwdA.click();
  reloadA.click();
  assert.deepEqual(calls, [], 'stale browser controls must not fire against reused ID node');

  // Same node, but becomes hidden (e.g. frame collapsed).
  bar.sync();
  const reloadANew = el.querySelector('[data-testid="egd-ecb-reload"]');
  brANew.hidden = true;
  reloadANew.click();
  assert.deepEqual(calls, [], 'button must not fire when target card is hidden');

  // Selection moves to B: URL edit focus must NOT persist across different node IDs.
  brANew.hidden = false;
  selected = [brB];
  bar.sync();
  assert.equal(el.getAttribute('data-card-id'), 'br-b');
});

test('r1220 bar-target: stale multi deselect button does nothing when selection set changed', () => {
  const doc = makeDom();
  const a = doc.registerCard('a');
  const b = doc.registerCard('b');
  const c = doc.registerCard('c');
  let selected = [a, b];
  let deselected = 0;
  const bar = createEdgeContextBar({
    document: doc,
    getHostParent: () => doc.body,
    getSelectedCards: () => selected,
    actions: { onDeselectAll: () => { deselected += 1; } },
  });

  bar.sync();
  const el = bar.getElement();
  const btn = el.querySelector('[data-testid="egd-ecb-deselect"]');
  selected = [a, c];
  btn.click();
  assert.equal(deselected, 0, 'deselect must not clear a different selection set of the same count');

  // Fresh button for [a, c] works.
  el.querySelector('[data-testid="egd-ecb-deselect"]').click();
  assert.equal(deselected, 1);
});

test('r1220 bar-target: A03 partial render failure and detached inner node recover on next same-key sync', () => {
  const doc = makeDom();
  const a = doc.registerCard('a', { title: 'A' });
  let selected = [a];
  let failOnce = true;
  const bar = createEdgeContextBar({
    document: doc,
    getHostParent: () => doc.body,
    getSelectedCards: () => selected,
    getTitle: (c) => c.title,
    canSideDock: () => {
      if (failOnce) {
        failOnce = false;
        throw new Error('injected failure');
      }
      return false;
    },
    actions: { onClose: () => {} },
  });

  // First sync throws while building/evaluating model -> second sync must render fully.
  assert.throws(() => bar.sync(), /injected failure/);
  bar.sync();
  const el = bar.getElement();
  assert.ok(el.querySelector('[data-testid="egd-ecb-close"]'));

  // Simulate detached inner container while outer barEl remains connected.
  const inner = el.querySelector('.egd-ecb-inner');
  el.removeChild(inner);
  bar.sync();
  assert.ok(el.querySelector('.egd-ecb-inner'), 'detached inner must be rebuilt');
  assert.ok(el.querySelector('[data-testid="egd-ecb-close"]'), 'controls must be rebuilt after inner detach');
});

test('r1220 bar-target: A03 partial DOM append failure does not freeze lastRenderKey', () => {
  const doc = makeDom();
  const a = doc.registerCard('a', { title: 'A' });
  let selected = [a];
  let throwOnCloseBtn = true;
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    const origSetAttr = el.setAttribute.bind(el);
    el.setAttribute = (k, v) => {
      if (throwOnCloseBtn && k === 'data-testid' && v === 'egd-ecb-close') {
        throwOnCloseBtn = false;
        throw new Error('partial build failure');
      }
      return origSetAttr(k, v);
    };
    return el;
  };
  const bar = createEdgeContextBar({
    document: doc,
    getHostParent: () => doc.body,
    getSelectedCards: () => selected,
    getTitle: (c) => c.title,
    actions: { onClose: () => {} },
  });

  assert.throws(() => bar.sync(), /partial build failure/);
  // Next sync with identical selection/key must retry and complete.
  bar.sync();
  const el = bar.getElement();
  assert.ok(el.querySelector('[data-testid="egd-ecb-close"]'), 'close button must exist after retry');
});

test('r1220 bar-target: A03 disable clears stale buttons so hiding/re-attaching never leaves dead controls', () => {
  const doc = makeDom({ edgeBar: '1' });
  const a = doc.registerCard('a', { title: 'A' });
  let selected = [a];
  let calls = 0;
  const bar = createEdgeContextBar({
    document: doc,
    getHostParent: () => doc.body,
    getSelectedCards: () => selected,
    getTitle: (c) => c.title,
    actions: { onClose: () => { calls += 1; } },
  });

  bar.sync();
  const oldClose = bar.getElement().querySelector('[data-testid="egd-ecb-close"]');
  doc.documentElement.setAttribute(EDGE_CONTEXT_BAR_ROOT_ATTR, '0');
  bar.sync();
  oldClose.click();
  assert.equal(calls, 0, 'disabled bar button must not fire');

  // Re-enable after detaching outer element -> rebuilds fresh controls.
  bar.getElement().remove();
  doc.documentElement.setAttribute(EDGE_CONTEXT_BAR_ROOT_ATTR, '1');
  bar.sync();
  assert.ok(bar.getElement().querySelector('[data-testid="egd-ecb-close"]'));
  bar.getElement().querySelector('[data-testid="egd-ecb-close"]').click();
  assert.equal(calls, 1);
});

test('r1220 bar-target: URL editing focus is NOT preserved across same-ID node replacement', () => {
  const doc = makeDom();
  const brOld = doc.registerCard('br-same', { url: 'https://old.example', dataset: { cardKind: 'browser' } });
  let selected = [brOld];
  const bar = createEdgeContextBar({
    document: doc,
    getHostParent: () => doc.body,
    getSelectedCards: () => selected,
    getUrl: (c) => c.url,
    getBrowserState: () => ({ canBack: false, canForward: false }),
  });

  bar.sync();
  const urlOld = bar.getElement().querySelector('[data-testid="egd-ecb-url-input"]');
  doc.activeElement = urlOld;
  urlOld.value = 'https://typing-old.example';

  // Same ID replaced by a different DOM node.
  doc.unregisterCard('br-same');
  const brNew = doc.registerCard('br-same', { url: 'https://new.example', dataset: { cardKind: 'browser' } });
  selected = [brNew];
  bar.sync();
  const urlNow = bar.getElement().querySelector('[data-testid="egd-ecb-url-input"]');
  assert.notEqual(urlNow, urlOld, 'input element must be rebuilt for a new DOM node reusing the same ID');
  assert.equal(urlNow.value, 'https://new.example');
});
