// Lane A11Y (임시 이름): keyboard and ARIA of the screen-fixed card chrome bar
// (overlay/resources/EGDeskCardChromeA11y.sys.mjs) and how the surface file wires it.
// A tiny DOM stands in for the browser: attributes, tree, a few selectors, focus and capture/bubble dispatch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as A11y from '../overlay/resources/EGDeskCardChromeA11y.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';

const surfaceJs = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const moduleSource = readFileSync(new URL('../overlay/resources/EGDeskCardChromeA11y.sys.mjs', import.meta.url), 'utf8');

// ------------------------------------------------------------------ tiny DOM

function createDom() {
  const observers = [];
  const win = {
    listeners: [],
    addEventListener(type, fn, capture = false) { this.listeners.push({ type, fn, capture: capture === true }); },
    removeEventListener(type, fn, capture = false) { this.listeners = this.listeners.filter(l => !(l.type === type && l.fn === fn && l.capture === (capture === true))); },
    MutationObserver: class FakeObserver {
      constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
      observe(target, options) { this.target = target; this.options = options; }
      disconnect() { this.disconnected = true; }
    },
  };
  const doc = { _active: null, byId: new Map(), listeners: [] };

  const parseCompound = (text) => {
    const out = { tag: null, id: null, classes: [], attrs: [] };
    const re = /^([a-z][a-z0-9-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/gi;
    let m;
    let used = 0;
    while ((m = re.exec(text))) {
      used += m[0].length;
      if (m[1]) out.tag = m[1].toLowerCase();
      else if (m[2]) out.id = m[2];
      else if (m[3]) out.classes.push(m[3]);
      else out.attrs.push([m[4], m[5] ?? null]);
    }
    if (used !== text.length) throw new Error(`tiny DOM cannot match ${text}`);
    return out;
  };
  const matchesSelector = (node, selector) => String(selector).split(',').some((part) => {
    const c = parseCompound(part.trim());
    if (c.tag && node.localName !== c.tag) return false;
    if (c.id && node.id !== c.id) return false;
    if (c.classes.some(cls => !node.classes.has(cls))) return false;
    return c.attrs.every(([name, value]) => (value === null ? node.hasAttribute(name) : node.getAttribute(name) === value));
  });

  class Node {
    constructor(tag) {
      this.localName = tag;
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.classes = new Set();
      this.listeners = [];
      this.textContent = '';
      this.focusCalls = 0;
      const self = this;
      this.classList = {
        contains: c => self.classes.has(c),
        add: (...names) => names.forEach(n => self.classes.add(n)),
        remove: (...names) => names.forEach(n => self.classes.delete(n)),
      };
    }
    get id() { return this.attrs.get('id') || ''; }
    get hidden() { return this.attrs.has('hidden'); }
    set hidden(v) { if (v) this.attrs.set('hidden', ''); else this.attrs.delete('hidden'); }
    get tabIndex() { return this.attrs.has('tabindex') ? Number(this.attrs.get('tabindex')) : (this.localName === 'button' ? 0 : -1); }
    set tabIndex(v) { this.attrs.set('tabindex', String(v)); }
    get ownerDocument() { return doc; }
    get isConnected() { for (let n = this; n; n = n.parentNode) if (n === doc.documentElement) return true; return false; }
    setAttribute(name, value) {
      const text = String(value);
      this.attrs.set(name, text);
      if (name === 'id') doc.byId.set(text, this);
      if (name === 'class') this.classes = new Set(text.split(/\s+/).filter(Boolean));
      if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = text;
    }
    getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
    hasAttribute(name) { return this.attrs.has(name); }
    removeAttribute(name) { this.attrs.delete(name); }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const at = ref ? this.children.indexOf(ref) : -1;
      if (at < 0) this.children.push(child); else this.children.splice(at, 0, child);
      return child;
    }
    removeChild(child) {
      const at = this.children.indexOf(child);
      if (at >= 0) this.children.splice(at, 1);
      child.parentNode = null;
      return child;
    }
    remove() { this.parentNode?.removeChild(this); }
    contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
    matches(selector) { return matchesSelector(this, selector); }
    closest(selector) { for (let n = this; n && n.localName; n = n.parentNode) if (matchesSelector(n, selector)) return n; return null; }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => { for (const child of node.children) { if (matchesSelector(child, selector)) out.push(child); walk(child); } };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type, fn, capture = false) { this.listeners.push({ type, fn, capture: capture === true }); }
    removeEventListener(type, fn, capture = false) { this.listeners = this.listeners.filter(l => !(l.type === type && l.fn === fn && l.capture === (capture === true))); }
    focus() {
      this.focusCalls += 1;
      if (!this.isConnected || this.closest('[hidden]')) return;
      doc._active = this;
      fire({ type: 'focusin', target: this, bubbles: true });
    }
  }

  const make = (tag, attrs = {}) => {
    const node = new Node(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };
  doc.documentElement = make('html');
  doc.body = make('body');
  doc.documentElement.append(doc.body);
  doc.getElementById = id => { const n = doc.byId.get(id); return n && n.isConnected ? n : null; };
  doc.addEventListener = (type, fn, capture = false) => doc.listeners.push({ type, fn, capture: capture === true });
  doc.removeEventListener = (type, fn, capture = false) => { doc.listeners = doc.listeners.filter(l => !(l.type === type && l.fn === fn && l.capture === (capture === true))); };
  Object.defineProperty(doc, 'activeElement', { get: () => (doc._active && doc._active.isConnected ? doc._active : doc.body) });

  function fire(event) {
    const path = [];
    for (let n = event.target; n; n = n.parentNode) path.unshift(n);
    const run = (list, type, capture) => { for (const l of [...list]) if (l.type === type && l.capture === capture) l.fn(event); };
    run(win.listeners, event.type, true);
    run(doc.listeners, event.type, true);
    for (const n of path) run(n.listeners, event.type, true);
    for (const n of [...path].reverse()) run(n.listeners, event.type, false);
    run(doc.listeners, event.type, false);
    run(win.listeners, event.type, false);
    return event;
  }

  const api = {
    win, doc, make, observers, fire,
    key(key, target = doc.activeElement) {
      const event = { type: 'keydown', key, target, bubbles: true, defaultPrevented: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
        preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
      return fire(event);
    },
    mouse(target = doc.body) { return fire({ type: 'mousedown', target, bubbles: true }); },
    async flush() {
      for (const o of observers) if (!o.disconnected) o.callback([]);
      await Promise.resolve();
      await Promise.resolve();
    },
  };
  return api;
}

const BUTTON_KEYS = ['maximize', 'pin', 'minimize', 'close'];

function buildScene(cardIds = ['card-a', 'card-b', 'card-c']) {
  const dom = createDom();
  const { make } = dom;
  const viewport = make('div', { id: 'egd-canvas-viewport' });
  const layer = make('div', { id: 'egd-canvas-layer' });
  const host = make('div', { id: 'egd-card-chrome-layer', 'aria-label': '카드 창 제어 층' });
  viewport.append(layer, host); // the order the chrome layer module creates
  dom.doc.body.append(viewport);
  const scene = { dom, viewport, layer, host, cards: {}, items: {}, titles: {} };
  for (const id of cardIds) addCard(scene, id, `제목 ${id}`);
  return scene;
}

function addChromeItem(scene, id, title) {
  const { make } = scene.dom;
  const item = make('div', { class: 'egd-card-chrome-item', 'data-card-id': id });
  const bar = make('div', { class: 'egd-card-chrome-bar', role: 'toolbar', 'aria-label': '창 제어' });
  const grip = make('div', { class: 'egd-card-chrome-grip', tabindex: '0', 'aria-label': '카드 이동' });
  const titleEl = make('div', { class: 'egd-card-chrome-title' });
  titleEl.textContent = title;
  const actions = make('div', { class: 'egd-card-chrome-actions' });
  const buttons = {};
  for (const key of BUTTON_KEYS) {
    const button = make('button', { class: `egd-card-chrome-btn egd-card-chrome-btn-${key}`, 'data-chrome-action': key, 'aria-label': `단추 ${key}` });
    if (key === 'maximize') button.setAttribute('aria-pressed', 'false');
    actions.append(button);
    buttons[key] = button;
  }
  bar.append(grip, titleEl, actions);
  item.append(bar);
  scene.host.append(item);
  scene.items[id] = { item, bar, grip, titleEl, buttons };
  return scene.items[id];
}

function addCard(scene, id, title) {
  const card = scene.dom.make('div', { id, class: 'egd-canvas-card' });
  scene.layer.append(card);
  scene.cards[id] = card;
  scene.titles[id] = title;
  return addChromeItem(scene, id, title);
}

function foldCard(scene, id) {
  const card = scene.cards[id];
  card.classes.add('egd-card-collapsed');
  const tile = scene.dom.make('div', { class: 'egd-minimized-tile', tabindex: '0', role: 'group' });
  const expand = scene.dom.make('button', { class: 'egd-minimized-tile-btn egd-minimized-tile-expand' });
  tile.append(expand);
  card.append(tile);
  scene.items[id].item.remove();
  delete scene.items[id];
  return { tile, expand };
}

function unfoldCard(scene, id, tile) {
  scene.cards[id].classes.delete('egd-card-collapsed');
  tile.hidden = true;
  return addChromeItem(scene, id, scene.titles[id]);
}

function attach(scene, extra = {}) {
  const clock = { t: 10_000 };
  const bound = [];
  const api = A11y.attachCardChromeA11y({
    window: scene.dom.win, document: scene.dom.doc, host: scene.host, layer: scene.layer,
    bindToolbar: (bar, options) => { bound.push({ bar, options }); },
    now: () => clock.t,
    ...extra,
  });
  return { api, clock, bound };
}

// ------------------------------------------------------------------ pure parts

test('strings the in-card window header already shows are the ones the grip gets', () => {
  assert.equal(A11y.CHROME_A11Y_GRIP_KEY_HINT, SurfaceKeys.WINDOW_HEADER_KEY_HINT);
  assert.match(surfaceJs, /header\.setAttribute\('aria-roledescription', '창 머리'\);/);
  assert.equal(A11y.CHROME_A11Y_GRIP_ROLE_DESCRIPTION, '창 머리');
  assert.equal(A11y.CHROME_A11Y_BAR_LABEL, '창 제어', 'the bar keeps its existing words');
});

test('chromeBarLabel puts the card title in front of the bar name and tolerates an empty title', () => {
  assert.equal(A11y.chromeBarLabel('화면 캡처 점검 대화'), '화면 캡처 점검 대화 창 제어');
  assert.equal(A11y.chromeBarLabel('  메모   3 '), '메모 3 창 제어');
  assert.equal(A11y.chromeBarLabel(''), '창 제어');
  assert.equal(A11y.chromeBarLabel(null), '창 제어');
});

test('decorateChromeGrip gives the move grip a role, a role description and the key hint, once and without renaming it', () => {
  const dom = createDom();
  const grip = dom.make('div', { class: 'egd-card-chrome-grip', tabindex: '0', 'aria-label': '카드 이동' });
  A11y.decorateChromeGrip(grip);
  A11y.decorateChromeGrip(grip);
  assert.equal(grip.getAttribute('role'), 'button');
  assert.equal(grip.getAttribute('aria-roledescription'), '창 머리');
  assert.equal(grip.getAttribute('aria-description'), SurfaceKeys.WINDOW_HEADER_KEY_HINT);
  assert.equal(grip.getAttribute('aria-label'), '카드 이동');
  assert.equal(grip.getAttribute('tabindex'), '0');
  const bare = dom.make('div', { class: 'egd-card-chrome-grip' });
  A11y.decorateChromeGrip(bare);
  assert.equal(bare.getAttribute('aria-label'), '카드 이동', 'a grip without a name gets the existing one');
  assert.doesNotThrow(() => A11y.decorateChromeGrip(null));
});

test('cardOrderIds reads the layer order; sortChromeItems follows it and keeps strangers at the end in their order', () => {
  const scene = buildScene(['card-a', 'card-b', 'card-c']);
  assert.deepEqual(A11y.cardOrderIds(scene.layer), ['card-a', 'card-b', 'card-c']);
  assert.deepEqual(A11y.cardOrderIds(scene.layer, ['card-z', 'card-a']), ['card-a', 'card-b', 'card-c', 'card-z']);
  const items = ['card-c', 'card-x', 'card-a', 'card-y'].map(id => ({ dataset: { cardId: id } }));
  assert.deepEqual(A11y.sortChromeItems(items, ['card-a', 'card-b', 'card-c']).map(i => i.dataset.cardId), ['card-a', 'card-c', 'card-x', 'card-y']);
});

test('focusIsLost: nothing, the page, a detached node, or the very control the layer just hid', () => {
  const scene = buildScene(['card-a']);
  const { doc } = scene.dom;
  assert.equal(A11y.focusIsLost(doc), true, 'nothing focused');
  const btn = scene.items['card-a'].buttons.minimize;
  btn.focus();
  assert.equal(A11y.focusIsLost(doc, btn), false);
  btn.hidden = true;
  assert.equal(doc.activeElement, btn, 'the browser has not moved focus yet');
  assert.equal(A11y.focusIsLost(doc, btn), true, 'hidden but still the active node');
  assert.equal(A11y.focusIsLost(doc, scene.items['card-a'].grip), false, 'another control is not "the one the layer hid"');
  btn.hidden = false;
  scene.items['card-a'].item.remove();
  assert.equal(A11y.focusIsLost(doc, btn), true, 'removed');
});

test('planFocusHandoff: the same control while it is (or is again) in the layer; a hidden control is not a way out', () => {
  const scene = buildScene(['card-a', 'card-b']);
  const { doc } = scene.dom;
  const plan = (cardId, key) => A11y.planFocusHandoff({ doc, host: scene.host, cardId, key, order: ['card-a', 'card-b'] });
  assert.deepEqual({ via: plan('card-b', 'close').via, same: plan('card-b', 'close').element === scene.items['card-b'].buttons.close }, { via: 'same-control', same: true });
  assert.equal(plan('card-b', 'grip').element, scene.items['card-b'].grip);
  scene.items['card-b'].buttons.pin.hidden = true;
  assert.equal(plan('card-b', 'pin'), null, 'the pin button is hidden on an open card: nowhere to go');
});

test('planFocusHandoff: a folded card goes to its tile; a tile that is not shown is no way out', () => {
  const scene = buildScene(['card-a', 'card-b']);
  const { doc } = scene.dom;
  const plan = () => A11y.planFocusHandoff({ doc, host: scene.host, cardId: 'card-b', key: 'minimize', order: ['card-a', 'card-b'] });
  const { tile } = foldCard(scene, 'card-b');
  const hit = plan();
  assert.deepEqual({ via: hit.via, returnKey: hit.returnKey, element: hit.element === tile }, { via: 'tile', returnKey: 'minimize', element: true });
  tile.hidden = true;
  assert.equal(plan(), null);
});

test('planFocusHandoff: a card pinned beside the canvas goes to the pin control the card shows there', () => {
  const scene = buildScene(['card-a', 'card-b']);
  const { doc } = scene.dom;
  scene.cards['card-b'].classes.add('egd-side-dock-card');
  const pin = scene.dom.make('button', { class: 'egd-desk-window-pin-side' });
  scene.cards['card-b'].append(pin);
  scene.items['card-b'].item.remove();
  const hit = A11y.planFocusHandoff({ doc, host: scene.host, cardId: 'card-b', key: 'pin', order: ['card-a', 'card-b'] });
  assert.deepEqual({ via: hit.via, element: hit.element === pin }, { via: 'side-dock-pin', element: true });
  pin.hidden = true;
  assert.equal(A11y.planFocusHandoff({ doc, host: scene.host, cardId: 'card-b', key: 'pin', order: ['card-a', 'card-b'] }), null);
});

test('planFocusHandoff: a card that is gone goes to the bar after it, else the one before, else nowhere', () => {
  const scene = buildScene(['card-a', 'card-b', 'card-c']);
  const { doc } = scene.dom;
  const plan = (cardId, order) => A11y.planFocusHandoff({ doc, host: scene.host, cardId, key: 'close', order });
  scene.cards['card-b'].remove();
  scene.items['card-b'].item.remove();
  assert.equal(plan('card-b', ['card-a', 'card-b', 'card-c']).element, scene.items['card-c'].grip, 'the bar after it first');
  scene.cards['card-c'].remove();
  scene.items['card-c'].item.remove();
  const last = plan('card-c', ['card-a', 'card-b', 'card-c']);
  assert.deepEqual({ via: last.via, element: last.element === scene.items['card-a'].grip }, { via: 'neighbor-grip', element: true }, 'no later bar: the earlier one');
  assert.equal(plan('card-q', ['card-a']), null, 'a card the order never knew');
  scene.items['card-a'].item.hidden = true;
  assert.equal(plan('card-c', ['card-a', 'card-b', 'card-c']), null, 'the only bar left is hidden');
  assert.equal(A11y.planFocusHandoff({ doc: null, host: scene.host, cardId: 'card-a', key: 'close' }), null);
});

test('planFocusHandoff: a card the app only hides counts as gone', () => {
  const scene = buildScene(['card-a', 'card-b']);
  scene.cards['card-a'].hidden = true;
  scene.items['card-a'].item.remove();
  const hit = A11y.planFocusHandoff({ doc: scene.dom.doc, host: scene.host, cardId: 'card-a', key: 'close', order: ['card-a', 'card-b'] });
  assert.deepEqual({ via: hit.via, element: hit.element === scene.items['card-b'].grip }, { via: 'neighbor-grip', element: true });
});

// ------------------------------------------------------------------ attached module

test('attach: the layer is a named group placed before the canvas layer; bars follow card order and are bound as toolbars named with the title', () => {
  const scene = buildScene(['card-a', 'card-b', 'card-c']);
  // out of order on purpose: a later card's bar sits first
  scene.host.insertBefore(scene.items['card-c'].item, scene.items['card-a'].item);
  const { api, bound } = attach(scene);
  assert.ok(api);
  assert.equal(scene.host.getAttribute('role'), 'group');
  assert.equal(scene.host.getAttribute('aria-label'), '카드 창 제어 층', 'the layer keeps its name');
  assert.deepEqual(scene.viewport.children, [scene.host, scene.layer], 'chrome layer first in the document, then the cards');
  assert.deepEqual(scene.host.children.map(i => i.dataset.cardId), ['card-a', 'card-b', 'card-c']);
  assert.deepEqual(bound.map(b => b.options.label), ['제목 card-a 창 제어', '제목 card-b 창 제어', '제목 card-c 창 제어']);
  assert.ok(bound.every(b => b.options.selector === '.egd-card-chrome-btn'), 'the selector stays the window buttons');
  // Lane N4FIX2 (임시 이름): the items are read by chromeBarRovingItems: the Board menu moved into the bar (lane N4FIX) plus the
  // window buttons, drawn ones only (IE2E 93cf4ab2: density CSS hides buttons with display:none); the grip is never one of them.
  assert.ok(bound.every(b => b.options.items === A11y.chromeBarRovingItems && b.options.itemKey === A11y.chromeBarRovingKey), 'the moved Board menu and the drawn window buttons are the toolbar items');
  for (const id of ['card-a', 'card-b', 'card-c']) {
    const { grip } = scene.items[id];
    assert.equal(grip.getAttribute('role'), 'button');
    assert.equal(grip.getAttribute('aria-roledescription'), '창 머리');
    assert.equal(grip.getAttribute('tabindex'), '0', 'the grip stays its own Tab stop');
  }
  api.destroy();
});

test('attach with the real toolbar binder: one Tab stop per bar, arrows and Home/End move between the window buttons, the grip is left alone', () => {
  const scene = buildScene(['card-a']);
  const { api } = A11y.attachCardChromeA11y && attach(scene, { bindToolbar: undefined });
  const { buttons, grip, bar } = scene.items['card-a'];
  assert.equal(bar.getAttribute('aria-label'), '제목 card-a 창 제어');
  assert.equal(bar.getAttribute('role'), 'toolbar');
  const stops = BUTTON_KEYS.map(k => buttons[k]).filter(b => b.tabIndex === 0);
  assert.deepEqual(stops, [buttons.maximize], 'one Tab stop for the five-or-fewer window buttons');
  assert.equal(grip.tabIndex, 0, 'the grip is not part of the roving group');
  buttons.maximize.focus();
  const right = scene.dom.key('ArrowRight');
  assert.equal(right.defaultPrevented, true);
  assert.equal(scene.dom.doc.activeElement, buttons.pin);
  scene.dom.key('End');
  assert.equal(scene.dom.doc.activeElement, buttons.close);
  scene.dom.key('ArrowRight');
  assert.equal(scene.dom.doc.activeElement, buttons.maximize, 'wraps');
  // a button that the layer hides never becomes the way in
  buttons.maximize.hidden = true;
  api.runPass();
  assert.equal(buttons.pin.tabIndex, 0);
  grip.focus();
  const arrowOnGrip = scene.dom.key('ArrowRight');
  assert.equal(arrowOnGrip.defaultPrevented, false, 'the toolbar does not take the grip\'s arrow keys; the surface moves the window');
  api.destroy();
});

test('the observer watches what changes which controls exist or show, not the per-frame style writes', () => {
  const scene = buildScene(['card-a']);
  const { api } = attach(scene);
  assert.equal(scene.dom.observers.length, 1);
  const [observer] = scene.dom.observers;
  assert.equal(observer.target, scene.host);
  // Lane N4FIX2 (임시 이름): the bar density decides which buttons are drawn (IE2E 93cf4ab2), so it is watched too; it changes only at
  // density steps, never with the per-frame style writes.
  assert.deepEqual(observer.options, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-pressed', 'data-chrome-density'], characterData: true });
  assert.equal(observer.options.attributeFilter.includes('style'), false, 'not the per-frame style writes');
  api.destroy();
  assert.equal(observer.disconnected, true);
  assert.equal(scene.dom.win.listeners.length, 0, 'window listeners are taken off');
  assert.equal(scene.dom.doc.listeners.length, 0, 'document listeners are taken off');
});

test('a new card\'s bar is decorated and ordered when the layer adds it', async () => {
  const scene = buildScene(['card-a']);
  const { api, bound } = attach(scene);
  bound.length = 0;
  addCard(scene, 'card-b', '둘째');
  await scene.dom.flush();
  assert.equal(scene.items['card-b'].grip.getAttribute('role'), 'button');
  assert.deepEqual(bound.map(b => b.options.label).sort(), ['둘째 창 제어', '제목 card-a 창 제어'].sort());
  // the title changes: the name follows
  scene.items['card-a'].titleEl.textContent = '새 이름';
  bound.length = 0;
  await scene.dom.flush();
  assert.ok(bound.some(b => b.options.label === '새 이름 창 제어'));
  api.destroy();
});

test('the order is fixed around the bar that holds focus: that bar is never moved, the others go before or after it', async () => {
  const scene = buildScene(['card-a', 'card-b', 'card-c']);
  const { api } = attach(scene);
  scene.items['card-b'].buttons.close.focus();
  const movedBar = scene.items['card-b'].item;
  const moves = [];
  const insertBefore = scene.host.insertBefore.bind(scene.host);
  const appendChild = scene.host.appendChild.bind(scene.host);
  scene.host.insertBefore = (child, ref) => { moves.push(child); return insertBefore(child, ref); };
  scene.host.appendChild = (child) => { moves.push(child); return appendChild(child); };
  // the layer wrote them in another order: c, b, a
  scene.host.children.reverse();
  await scene.dom.flush();
  assert.deepEqual(scene.host.children.map(i => i.dataset.cardId), ['card-a', 'card-b', 'card-c']);
  assert.equal(moves.includes(movedBar), false, 'the bar with focus was not taken out of the document');
  assert.equal(scene.dom.doc.activeElement, scene.items['card-b'].buttons.close);
  api.destroy();
});

test('the card shown full screen has the first bar; the others keep the card order after it', async () => {
  const scene = buildScene(['card-a', 'card-b', 'card-c']);
  scene.items['card-c'].item.setAttribute('data-fullscreen', '1');
  scene.items['card-c'].item.dataset.fullscreen = '1';
  const { api } = attach(scene);
  assert.deepEqual(scene.host.children.map(i => i.dataset.cardId), ['card-c', 'card-a', 'card-b']);
  scene.items['card-c'].item.dataset.fullscreen = '0';
  scene.items['card-b'].buttons.pin.hidden = true; // any host change runs a pass
  await scene.dom.flush();
  assert.deepEqual(scene.host.children.map(i => i.dataset.cardId), ['card-a', 'card-b', 'card-c'], 'back in card order when the view ends');
  api.destroy();
});

// ------------------------------------------------------------------ focus hand-off

test('keyboard fold: focus goes to the card\'s tile, and opening the tile again by keyboard brings it back to the bar', async () => {
  const scene = buildScene(['card-a', 'card-b']);
  const { api } = attach(scene);
  const { dom } = scene;
  scene.items['card-b'].buttons.minimize.focus();
  dom.key('Enter');
  const { tile } = foldCard(scene, 'card-b');
  await dom.flush();
  assert.equal(dom.doc.activeElement, tile, 'not the page');
  assert.deepEqual(api.getState().handoffs, [{ cardId: 'card-b', key: 'minimize', via: 'tile' }]);
  assert.equal(api.getState().hasReturnMemory, true);
  // Enter on the tile opens the card: the tile hides, the bar comes back
  dom.key('Enter');
  const back = unfoldCard(scene, 'card-b', tile);
  await dom.flush();
  assert.equal(dom.doc.activeElement, back.buttons.minimize, 'back to the fold button');
  assert.equal(api.getState().handoffs.at(-1).via, 'return-to-bar');
  assert.equal(api.getState().hasReturnMemory, false);
  api.destroy();
});

test('keyboard close: focus goes to the next bar\'s grip, or to the one before when the last card closed', async () => {
  const scene = buildScene(['card-a', 'card-b', 'card-c']);
  const { api } = attach(scene);
  const { dom } = scene;
  scene.items['card-b'].buttons.close.focus();
  dom.key('Enter');
  scene.cards['card-b'].remove();
  scene.items['card-b'].item.remove();
  await dom.flush();
  assert.equal(dom.doc.activeElement, scene.items['card-c'].grip);
  dom.key('Enter');
  scene.items['card-c'].grip.focus();
  scene.items['card-c'].buttons.close.focus();
  dom.key('Enter');
  scene.cards['card-c'].remove();
  scene.items['card-c'].item.remove();
  await dom.flush();
  assert.equal(dom.doc.activeElement, scene.items['card-a'].grip, 'no later card: the earlier one');
  api.destroy();
});

test('keyboard pin to the side: focus goes to the pin control the card shows there', async () => {
  const scene = buildScene(['card-a', 'card-b']);
  const { api } = attach(scene);
  const { dom } = scene;
  scene.items['card-a'].buttons.pin.focus();
  dom.key(' ');
  scene.cards['card-a'].classes.add('egd-side-dock-card');
  const pin = dom.make('button', { class: 'egd-desk-window-pin-side' });
  scene.cards['card-a'].append(pin);
  scene.items['card-a'].item.remove();
  await dom.flush();
  assert.equal(dom.doc.activeElement, pin);
  api.destroy();
});

test('a mouse press, an old memory, or a focus that went somewhere else do not move focus', async () => {
  // mouse: the press clears the keyboard flag
  let scene = buildScene(['card-a', 'card-b']);
  let { api } = attach(scene);
  scene.items['card-a'].buttons.close.focus();
  scene.dom.key('Enter');
  scene.dom.mouse(scene.items['card-a'].buttons.close);
  scene.cards['card-a'].remove();
  scene.items['card-a'].item.remove();
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, scene.dom.doc.body);
  assert.deepEqual(api.getState().handoffs, []);
  api.destroy();
  // old memory
  scene = buildScene(['card-a', 'card-b']);
  const second = attach(scene);
  scene.items['card-a'].buttons.close.focus();
  scene.dom.key('Enter');
  second.clock.t += A11y.CHROME_A11Y_FOCUS_MEMORY_MS + 1;
  scene.cards['card-a'].remove();
  scene.items['card-a'].item.remove();
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, scene.dom.doc.body, 'too long ago to say it was this press');
  second.api.destroy();
  // focus already went on: not stolen back
  scene = buildScene(['card-a', 'card-b']);
  const third = attach(scene);
  scene.items['card-a'].buttons.close.focus();
  scene.dom.key('Enter');
  const field = scene.dom.make('input');
  scene.dom.doc.body.append(field);
  field.focus();
  scene.cards['card-a'].remove();
  scene.items['card-a'].item.remove();
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, field);
  third.api.destroy();
});

test('the use of a control, not the moment it got focus, is what the hand-off remembers', async () => {
  const scene = buildScene(['card-a', 'card-b']);
  const { api, clock } = attach(scene);
  scene.items['card-a'].buttons.close.focus();
  clock.t += 60_000; // sat on the button for a minute
  scene.dom.key('Enter');
  scene.cards['card-a'].remove();
  scene.items['card-a'].item.remove();
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, scene.items['card-b'].grip);
  api.destroy();
});

test('the control the layer just hid is still the active node for a moment: the hand-off does not wait for the browser to drop it', async () => {
  const scene = buildScene(['card-a', 'card-b']);
  const { api } = attach(scene);
  const { dom } = scene;
  const button = scene.items['card-a'].buttons.minimize;
  button.focus();
  dom.key('Enter');
  const folded = foldCard(scene, 'card-a');
  // the layer hides the whole bar before it takes it out; the browser still reports the hidden button as active
  scene.dom.doc._active = button;
  scene.host.append(scene.dom.make('div', { class: 'egd-card-chrome-item', 'data-card-id': 'ghost' })); // a host mutation wakes the pass
  button.setAttribute('hidden', '');
  assert.equal(dom.doc.activeElement === button || dom.doc.activeElement === dom.doc.body, true);
  await dom.flush();
  assert.equal(dom.doc.activeElement, folded.tile);
  api.destroy();
});

// ------------------------------------------------------------------ focus view return

test('a focus view opened and closed by keyboard puts focus back on the maximize button (the camera exit skips the surface restore)', async () => {
  const scene = buildScene(['card-a']);
  const { api } = attach(scene);
  const { dom } = scene;
  const max = scene.items['card-a'].buttons.maximize;
  max.focus();
  dom.key('Enter');
  max.setAttribute('aria-pressed', 'true');
  await dom.flush();
  // inside the focus view the person tabs on, then presses Escape
  scene.items['card-a'].buttons.pin.focus();
  dom.key('Escape');
  max.setAttribute('aria-pressed', 'false');
  await dom.flush();
  assert.equal(dom.doc.activeElement, max);
  assert.deepEqual(api.getState().handoffs.at(-1), { cardId: 'card-a', key: 'maximize', via: 'focus-view-exit' });
  api.destroy();
});

test('focus view: nothing moves when the mouse opened or closed it, or focus is already on the button', async () => {
  const scene = buildScene(['card-a']);
  const { api } = attach(scene);
  const { dom } = scene;
  const max = scene.items['card-a'].buttons.maximize;
  // opened by mouse
  dom.mouse(max);
  max.setAttribute('aria-pressed', 'true');
  await dom.flush();
  scene.items['card-a'].buttons.pin.focus();
  dom.key('Escape');
  max.setAttribute('aria-pressed', 'false');
  await dom.flush();
  assert.equal(dom.doc.activeElement, scene.items['card-a'].buttons.pin);
  // opened by keyboard, closed by mouse
  max.focus();
  dom.key('Enter');
  max.setAttribute('aria-pressed', 'true');
  await dom.flush();
  scene.items['card-a'].buttons.pin.focus();
  dom.mouse(scene.dom.doc.body);
  max.setAttribute('aria-pressed', 'false');
  await dom.flush();
  assert.equal(dom.doc.activeElement, scene.items['card-a'].buttons.pin);
  // keyboard both ways with focus still on the button: no extra focus call
  max.focus();
  const calls = max.focusCalls;
  dom.key('Enter');
  max.setAttribute('aria-pressed', 'true');
  await dom.flush();
  dom.key('Enter');
  max.setAttribute('aria-pressed', 'false');
  await dom.flush();
  assert.equal(max.focusCalls, calls, 'focus was never taken away, so it is not set again');
  api.destroy();
});

// ------------------------------------------------------------------ the surface file

test('surface wiring: the move grip takes the window-header keys, the bar counts as the View bar for undo, the module is attached and let go', () => {
  assert.match(surfaceJs, /const MOVE_KEY_TARGET_SELECTOR = `\$\{HEADER_SELECTOR\}, \.egd-card-chrome-grip`;/);
  assert.match(surfaceJs, /const VIEW_BAR_FOCUS_SELECTOR = `\$\{HEADER_SELECTOR\}, \.egd-card-chrome-bar`;/);
  assert.match(surfaceJs, /if \(ev\.defaultPrevented \|\| !header\?\.matches\?\.\(MOVE_KEY_TARGET_SELECTOR\)\) return;/);
  assert.match(surfaceJs, /return !!active\.closest\?\.\(VIEW_BAR_FOCUS_SELECTOR\) \|\| !!active\.classList\?\.contains\('egd-canvas-card'\);/);
  assert.match(surfaceJs, /chromeA11yModule\.attachCardChromeA11y\(\{ window, document, host: state\.cardChromeLayer\.host, layer \}\)/);
  assert.ok(surfaceJs.indexOf('state.cardChromeLayerA11y?.destroy?.()') > 0 && surfaceJs.indexOf('state.cardChromeLayerA11y?.destroy?.()') < surfaceJs.indexOf('state.cardChromeLayer?.destroy?.()'),
    'the side module goes first, then the layer');
  // the in-card header path is as it was: the placement gesture still starts from the bar selectors alone
  assert.ok(surfaceJs.includes("      const header = ev.target.closest(HEADER_SELECTOR);\n      if (header && card.contains(header)) {"));
  assert.ok(surfaceJs.includes("    const HEADER_SELECTOR = '.egd-card-header, .egd-chat-card-header';"));
});

test('the module reads and decorates the chrome layer only: no card content, no move or resize of its own, no CSS', () => {
  assert.doesNotMatch(moduleSource, /startDrag|startResize|style\.(left|top|width|height)|getComputedStyle|innerHTML|\.click\(\)/);
  assert.doesNotMatch(moduleSource, /outline|#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  assert.equal((moduleSource.match(/임시 이름/g) || []).length >= 2, true, 'new identifiers carry the temporary-name note');
});

// ------------------------------------------------------------------ focus ring and Escape

test('focus ring: the grip and the window buttons use the shared focus tokens, and nothing in the bar block removes the outline', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const from = css.indexOf('/* EGD-DESIGN-V9-CHROMELAYER-BEGIN */');
  const to = css.indexOf('/* EGD-DESIGN-V9-CHROMELAYER-END */');
  assert.ok(from > 0 && to > from);
  const block = css.slice(from, to);
  for (const selector of ['.egd-card-chrome-grip:focus-visible', '.egd-card-chrome-btn:focus-visible']) {
    const at = block.indexOf(`:root.egd-design-virtual ${selector} {`);
    assert.ok(at > 0, selector);
    const rule = block.slice(at, block.indexOf('}', at));
    assert.match(rule, /outline: var\(--egd-focus-outline\);/, selector);
    assert.match(rule, /outline-offset: var\(--egd-focus-outline-offset\);/, selector);
  }
  assert.doesNotMatch(block, /outline:\s*none|outline-width:\s*0/);
});

test('Escape: the focus view is an escape layer that ends it, and the chrome layer module adds no Escape handler of its own', () => {
  assert.match(surfaceJs, /id: 'focus-view', kind: 'focus',\n\s+isOpen: \(\) => fullscreenView\(\) && state\.cardFullscreen\.mode === 'focus',\n\s+dismiss: \(\) => exitCardFullscreen\(\),/);
  assert.doesNotMatch(moduleSource, /Escape/);
});
