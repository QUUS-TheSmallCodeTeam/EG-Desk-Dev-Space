// 임시 이름 (Lane P7CHROME-B, EGDESK_CARD_CHROME_SUBBAR, default off):
// Verifies Layer 2 screen-fixed relocation for Ontology lens row (.egd-ontology-header-lens, 22px),
// Chat conversation header (.egd-codex-conversation-hud-head, 40px), and Minimized tile (.egd-minimized-tile, 96x96px),
// with <= 40% active/selected/hover/focus-only visibility (Decision 43-3 / rule #23), intact interactions,
// clean restoration on toggle-off/expand/re-render/destroy, and zero changes when the flag is OFF.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import { syncMinimizedCardTileDom } from '../overlay/resources/EGDeskCardMinimize.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const polishTestSrc = readFileSync(path.join(appDir, 'scripts/egdesk-design-v9-detail-polish.test.mjs'), 'utf8').replace(/\r\n/g, '\n');

function createMiniDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const byId = new Map();
  let interactiveListenersAttached = 0;
  let interactiveListenersDetached = 0;

  function matchesSimple(node, sel) {
    const s = sel.trim();
    if (!s || !node) return false;
    if (s.startsWith(':scope > ')) return matchesSimple(node, s.slice(9));
    if (s.includes(' ')) {
      const parts = s.split(/\s+/);
      if (!matchesSimple(node, parts[parts.length - 1])) return false;
      let cur = node.parentNode;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentNode;
        if (!cur) return false;
        cur = cur.parentNode;
      }
      return true;
    }
    if (s.startsWith('#')) return node.id === s.slice(1);
    if (s.startsWith('.')) return node.classList.contains(s.slice(1));
    const attrMatch = s.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const val = node.getAttribute(attrMatch[1]);
      return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
    }
    return node.tagName.toLowerCase() === s.toLowerCase();
  }
  const matchesAny = (node, selector) => String(selector || '').split(',').map(s => s.trim()).filter(Boolean).some(p => matchesSimple(node, p));

  class MiniElement {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.hidden = false;
      this.textContent = '';
      this.value = '';
      this.title = '';
      this.listeners = new Map();
      this.captureListeners = new Map();
      this._id = '';
      this._classes = new Set();
      this._focused = false;
      const self = this;
      this.classList = {
        add(...names) { for (const n of names) if (n) self._classes.add(n); },
        remove(...names) { for (const n of names) self._classes.delete(n); },
        toggle(n, force) {
          const want = force === undefined ? !self._classes.has(n) : Boolean(force);
          if (want) self._classes.add(n);
          else self._classes.delete(n);
          return want;
        },
        contains(n) { return self._classes.has(n); },
      };
    }
    get parentElement() { return this.parentNode; }
    get firstChild() { return this.children[0] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.children.indexOf(this);
      return i >= 0 && i + 1 < this.parentNode.children.length ? this.parentNode.children[i + 1] : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.children.indexOf(this);
      return i > 0 ? this.parentNode.children[i - 1] : null;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get id() { return this._id; }
    set id(v) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(v || '');
      if (this._id) byId.set(this._id, this);
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get offsetLeft() { return parseFloat(this.style.left) || 0; }
    get offsetTop() { return parseFloat(this.style.top) || 0; }
    get offsetWidth() { return parseFloat(this.style.width) || 0; }
    get offsetHeight() { return parseFloat(this.style.height) || 0; }
    focus() { this._focused = true; doc.activeElement = this; }
    setAttribute(k, v) {
      const str = String(v);
      this.attrs.set(k, str);
      if (k === 'id') this.id = str;
      if (k === 'class') this.className = str;
      if (k === 'title') this.title = str;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className;
      if (k === 'title') return this.title || this.attrs.get('title') || null;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesAny(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    querySelectorAll(selector) {
      const out = [];
      const directOnly = String(selector).trim().startsWith(':scope > ');
      const walk = (node) => {
        for (const c of node.children) {
          if (matchesAny(c, selector)) out.push(c);
          if (!directOnly) walk(c);
        }
      };
      walk(this);
      return out;
    }
    addEventListener(type, fn, capture = false) {
      const bag = capture ? this.captureListeners : this.listeners;
      if (!bag.has(type)) bag.set(type, new Set());
      if (!bag.get(type).has(fn)) {
        bag.get(type).add(fn);
        if (['mouseover', 'mouseout', 'focusin', 'focusout'].includes(type)) interactiveListenersAttached += 1;
      }
    }
    removeEventListener(type, fn, capture = false) {
      const bag = capture ? this.captureListeners : this.listeners;
      if (bag.get(type)?.delete(fn)) {
        if (['mouseover', 'mouseout', 'focusin', 'focusout'].includes(type)) interactiveListenersDetached += 1;
      }
    }
    dispatch(type, ev = {}) {
      const event = {
        type,
        target: this,
        currentTarget: this,
        button: 0,
        bubbles: true,
        preventDefault() {},
        stopPropagation() {},
        stopImmediatePropagation() {},
        ...ev,
      };
      let cur = this;
      while (cur) {
        for (const fn of cur.listeners.get(type) || []) fn({ ...event, currentTarget: cur });
        if (!event.bubbles) break;
        cur = cur.parentNode;
      }
    }
  }

  const rootEl = new MiniElement('html');
  rootEl.className = 'egd-design-virtual';
  const viewport = new MiniElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight });
  const layer = new MiniElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  rootEl.appendChild(viewport);

  const doc = {
    documentElement: rootEl,
    activeElement: null,
    createElement: (tag) => new MiniElement(tag),
    getElementById: (id) => byId.get(id) || null,
  };
  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    addEventListener() {},
    removeEventListener() {},
    setTimeout: () => 1,
    clearTimeout() {},
  };

  function makeOntologyCard({ id = 'card-onto', left = 60, top = 80, width = 520, height = 420, active = false, semanticLevel = 'detail' } = {}) {
    const card = doc.createElement('div');
    card.id = id;
    card.className = `egd-canvas-card egd-desk-window egd-ontology-card${active ? ' egd-entity-active' : ''}`;
    card.dataset.deskWindowKind = 'ontology';
    if (semanticLevel) card.setAttribute('data-egd-semantic-level', semanticLevel);
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;
    card.style.zIndex = '40010';

    const header = doc.createElement('div');
    header.className = 'egd-card-header egd-desk-window-header';
    const titlebar = doc.createElement('div');
    titlebar.className = 'egd-card-topbar egd-desk-window-titlebar';
    const identity = doc.createElement('div');
    identity.className = 'egd-desk-window-identity egd-ontology-titlebar-identity';
    const title = doc.createElement('div');
    title.className = 'egd-ontology-title';
    title.textContent = '기억 지도';
    const lens = doc.createElement('div');
    lens.className = 'egd-ontology-header-lens';
    lens.textContent = '과거 · 현재 · 미래  /  가상 · 물리';
    identity.appendChild(title);
    identity.appendChild(lens);
    titlebar.appendChild(identity);
    header.appendChild(titlebar);
    const body = doc.createElement('div');
    body.className = 'egd-card-body egd-ontology-body';
    card.appendChild(header);
    card.appendChild(body);
    let resizeNotified = 0;
    card._deskWindowShell = {
      slots: { header, topbar: titlebar, identity, content: body },
      resizeHits: [doc.createElement('div')],
      notifyResize: () => { resizeNotified += 1; },
      getResizeCount: () => resizeNotified,
    };
    layer.appendChild(card);
    return { card, header, titlebar, identity, lens, body };
  }

  function makeChatCard({ id = 'card-chat', left = 620, top = 80, width = 460, height = 460, active = false, semanticLevel = 'detail', threadTitle = '개발 채팅' } = {}) {
    const card = doc.createElement('div');
    card.id = id;
    card.className = `egd-canvas-card egd-chat-card${active ? ' egd-entity-active' : ''}`;
    card.dataset.deskWindowKind = 'chat';
    if (semanticLevel) card.setAttribute('data-egd-semantic-level', semanticLevel);
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;
    card.style.zIndex = '40012';

    const headWrap = doc.createElement('div');
    headWrap.className = 'egd-chat-card-head';
    const header = doc.createElement('div');
    header.className = 'egd-chat-card-header';
    const titleEl = doc.createElement('div');
    titleEl.className = 'egd-chat-card-title';
    titleEl.textContent = '';
    header.appendChild(titleEl);
    headWrap.appendChild(header);
    const body = doc.createElement('div');
    body.className = 'egd-chat-card-body';

    let backClicks = 0;
    let menuClicks = 0;
    const renderConversation = (titleText = threadTitle) => {
      while (body.firstChild) body.removeChild(body.firstChild);
      const pane = doc.createElement('div');
      pane.className = 'egd-codex-conversation-pane';
      const convHead = doc.createElement('div');
      convHead.className = 'egd-codex-conversation-hud-head';
      convHead.setAttribute('data-kind', 'dm');
      const backBtn = doc.createElement('button');
      backBtn.className = 'egd-codex-conversation-back';
      backBtn.addEventListener('click', () => { backClicks += 1; });
      const center = doc.createElement('div');
      center.className = 'egd-codex-conversation-hud-center';
      const h2 = doc.createElement('h2');
      h2.className = 'egd-codex-conversation-hud-title';
      h2.textContent = titleText;
      center.appendChild(h2);
      const menuBtn = doc.createElement('button');
      menuBtn.className = 'egd-codex-conversation-menu-trigger';
      menuBtn.addEventListener('click', () => { menuClicks += 1; });
      convHead.appendChild(backBtn);
      convHead.appendChild(center);
      convHead.appendChild(menuBtn);
      const messages = doc.createElement('div');
      messages.className = 'egd-codex-messages';
      pane.appendChild(convHead);
      pane.appendChild(messages);
      body.appendChild(pane);
      return { pane, convHead, backBtn, menuBtn, h2 };
    };
    const renderList = () => {
      while (body.firstChild) body.removeChild(body.firstChild);
      const listPane = doc.createElement('div');
      listPane.className = 'egd-codex-thread-list';
      body.appendChild(listPane);
      return listPane;
    };

    const initial = renderConversation(threadTitle);
    card.appendChild(headWrap);
    card.appendChild(body);
    layer.appendChild(card);
    return {
      card,
      headWrap,
      header,
      body,
      ...initial,
      renderConversation,
      renderList,
      getClicks: () => ({ back: backClicks, menu: menuClicks }),
    };
  }

  function makeCollapsedCard({ id = 'card-min', left = 120, top = 540, width = 96, height = 96, active = false } = {}) {
    const card = doc.createElement('div');
    card.id = id;
    card.className = `egd-canvas-card egd-desk-window egd-file-card egd-card-collapsed${active ? ' egd-entity-active' : ''}`;
    card.dataset.deskWindowKind = 'file';
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;
    card.style.zIndex = '40014';

    const header = doc.createElement('div');
    header.className = 'egd-card-header egd-desk-window-header';
    const titlebar = doc.createElement('div');
    titlebar.className = 'egd-card-topbar egd-desk-window-titlebar';
    const titleEl = doc.createElement('span');
    titleEl.className = 'egd-file-card-title';
    titleEl.textContent = 'README.md';
    titlebar.appendChild(titleEl);
    header.appendChild(titlebar);
    const body = doc.createElement('div');
    body.className = 'egd-card-body';
    card.appendChild(header);
    card.appendChild(body);
    layer.appendChild(card);

    let expandCalls = 0;
    let closeCalls = 0;
    syncMinimizedCardTileDom(card, doc, {
      collapsed: true,
      onExpand: () => {
        expandCalls += 1;
        card.classList.remove('egd-card-collapsed');
        syncMinimizedCardTileDom(card, doc, { collapsed: false });
      },
      onClose: () => { closeCalls += 1; },
    });
    const tile = card.querySelector('.egd-minimized-tile');
    return {
      card,
      header,
      titlebar,
      body,
      tile,
      getCounts: () => ({ expand: expandCalls, close: closeCalls }),
    };
  }

  return {
    doc,
    win,
    rootEl,
    viewport,
    layer,
    makeOntologyCard,
    makeChatCard,
    makeCollapsedCard,
    getInteractiveListenerCounts: () => ({ attached: interactiveListenersAttached, detached: interactiveListenersDetached }),
  };
}

test('P7CHROME-B-1. pure: constants, heights (22/40px), minimized tile size (96px), and <=40% visibility rules', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_ONTOLOGY_SUBBAR_HEIGHT_PX, 22);
  assert.equal(CardChromeLayer.CARD_CHROME_CHAT_SUBBAR_HEIGHT_PX, 40);
  assert.equal(CardChromeLayer.CARD_CHROME_MINIMIZED_TILE_SIZE_PX, 96);

  assert.equal(CardChromeLayer.resolveCardChromeSubbarHeight('ontology'), 22);
  assert.equal(CardChromeLayer.resolveCardChromeSubbarHeight('chat'), 40);
  assert.equal(CardChromeLayer.resolveCardChromeSubbarHeight('settings'), 0);

  // Subbar state for ontology & chat
  for (const zoom of [0.5, 1, 2]) {
    for (const interactive of [false, true]) {
      assert.deepEqual(
        CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'ontology', zoom, interactive }),
        { active: true, visible: true, height: 22, mode: 'visible' },
      );
      assert.deepEqual(
        CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'chat', zoom, interactive }),
        { active: true, visible: true, height: 40, mode: 'visible' },
      );
    }
  }
  for (const zoom of [0.25, 0.4]) {
    assert.deepEqual(
      CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'ontology', zoom, interactive: false }),
      { active: true, visible: false, height: 0, mode: 'hidden' },
    );
    assert.deepEqual(
      CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'chat', zoom, interactive: false }),
      { active: true, visible: false, height: 0, mode: 'hidden' },
    );
    assert.deepEqual(
      CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'ontology', zoom, interactive: true }),
      { active: true, visible: true, height: 22, mode: 'visible' },
    );
    assert.deepEqual(
      CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'chat', zoom, interactive: true }),
      { active: true, visible: true, height: 40, mode: 'visible' },
    );
  }

  // Minimized tile state
  assert.deepEqual(
    CardChromeLayer.resolveCardChromeMinimizedTileState({ enabled: false, collapsed: true, zoom: 1, interactive: true }),
    { active: false, visible: false, size: 0, mode: 'off' },
  );
  assert.deepEqual(
    CardChromeLayer.resolveCardChromeMinimizedTileState({ enabled: true, collapsed: false, zoom: 1, interactive: true }),
    { active: false, visible: false, size: 0, mode: 'none' },
  );
  assert.deepEqual(
    CardChromeLayer.resolveCardChromeMinimizedTileState({ enabled: true, collapsed: true, fullscreen: true, zoom: 1, interactive: true }),
    { active: false, visible: false, size: 0, mode: 'none' },
  );
  for (const zoom of [0.5, 1, 2]) {
    for (const interactive of [false, true]) {
      assert.deepEqual(
        CardChromeLayer.resolveCardChromeMinimizedTileState({ enabled: true, collapsed: true, zoom, interactive }),
        { active: true, visible: true, size: 96, mode: 'visible' },
      );
    }
  }
  for (const zoom of [0.25, 0.4]) {
    assert.deepEqual(
      CardChromeLayer.resolveCardChromeMinimizedTileState({ enabled: true, collapsed: true, zoom, interactive: false }),
      { active: true, visible: false, size: 0, mode: 'hidden' },
    );
    assert.deepEqual(
      CardChromeLayer.resolveCardChromeMinimizedTileState({ enabled: true, collapsed: true, zoom, interactive: true }),
      { active: true, visible: true, size: 96, mode: 'visible' },
    );
  }
});

test('P7CHROME-B-2. flag OFF (default): baseline HEAD parity (zero Layer 2 relocation for ontology lens, chat head, minimized tile)', () => {
  const dom = createMiniDom();
  const onto = dom.makeOntologyCard({ id: 'o1', active: false });
  const chat = dom.makeChatCard({ id: 'c1', active: true });
  const min = dom.makeCollapsedCard({ id: 'm1', active: false });
  const state = { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: 'c1' };

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    state,
    initialEnabled: true,
    // initialCardChromeSubbar omitted -> default false
  });
  ctrl.syncNow();

  assert.equal(ctrl.isCardChromeSubbar(), false);
  assert.equal(dom.rootEl.getAttribute('data-egd-card-chrome-subbar'), null);
  // N4FIX relocates ontology lens to .egd-card-header (Layer 1) when flag is OFF
  assert.equal(onto.lens.parentNode, onto.header, 'ontology lens stays in Layer 1 card header via N4FIX when OFF');
  assert.equal(chat.convHead.parentNode, chat.pane, 'chat conversation head stays in Layer 1 conversation pane when OFF');
  assert.equal(min.tile.parentNode, min.card, 'minimized tile stays in Layer 1 collapsed card when OFF');
  assert.equal(ctrl.getItemForCard('m1'), null, 'collapsed card has no Layer 2 item when OFF');
  assert.equal(min.card.getAttribute('data-egd-min-tile-host'), null);
  assert.equal(ctrl.getItemForCard('o1').getAttribute('data-chrome-subbar'), null);
  assert.equal(ctrl.getItemForCard('c1').getAttribute('data-chrome-subbar'), null);
  assert.equal(dom.getInteractiveListenerCounts().attached, 0, 'zero hover/focus listeners attached when OFF');

  ctrl.destroy();
  assert.equal(onto.lens.parentNode, onto.identity, 'destroy restores N4FIX lens back to identity');
});

test('P7CHROME-B-3. flag ON: ontology lens, chat conversation head, and minimized tile relocate to Layer 2, obey <=40% active/hover rule, handle dynamic updates, and restore cleanly on OFF', () => {
  const dom = createMiniDom();
  const onto = dom.makeOntologyCard({ id: 'o1', active: false });
  const chat = dom.makeChatCard({ id: 'c1', active: false, threadTitle: '디자인 리뷰' });
  const min = dom.makeCollapsedCard({ id: 'm1', active: false });
  const state = { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: null };
  const focusedCards = [];
  let lastPartnerHeights = null;

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    state,
    focusCard: (card) => { focusedCards.push(card.id); },
    initialEnabled: true,
    initialCardChromeSubbar: false, // start OFF first to test dynamic OFF -> ON transition (including N4FIX handoff!)
  });
  ctrl.setSyncPartner({
    readWithContext: (ctx) => { lastPartnerHeights = ctx.chromeBarHeights; return null; },
    writeWithContext: () => {},
  });

  // Start OFF: N4FIX places ontology lens in header
  ctrl.syncNow();
  assert.equal(onto.lens.parentNode, onto.header);

  // Dynamically turn ON at 1.0x
  assert.equal(ctrl.setCardChromeSubbar(true), true);
  ctrl.syncNow();
  assert.equal(dom.rootEl.getAttribute('data-egd-card-chrome-subbar'), '1');

  const oItem = ctrl.getItemForCard('o1');
  const cItem = ctrl.getItemForCard('c1');
  const mItem = ctrl.getItemForCard('m1');
  assert.ok(oItem && cItem && mItem, 'Layer 2 items created for ontology, chat, and collapsed card');

  const oSlot = oItem.querySelector('.egd-card-chrome-subbar');
  const cSlot = cItem.querySelector('.egd-card-chrome-subbar');
  const mSlot = mItem.querySelector('.egd-card-chrome-minimized-tile');
  assert.ok(oSlot && cSlot && mSlot, 'Layer 2 slots created for all three elements');

  assert.equal(onto.lens.parentNode, oSlot, 'ontology lens relocated to Layer 2 subbar');
  assert.equal(chat.convHead.parentNode, cSlot, 'chat conversation head relocated to Layer 2 subbar');
  assert.equal(min.tile.parentNode, mSlot, 'minimized tile relocated to Layer 2 tile slot');
  assert.equal(oItem.getAttribute('data-chrome-subbar'), 'visible');
  assert.equal(cItem.getAttribute('data-chrome-subbar'), 'visible');
  assert.equal(mItem.getAttribute('data-chrome-minimized'), 'visible');
  assert.equal(mItem.querySelector('.egd-card-chrome-bar').hidden, true, 'chrome bar hidden for minimized tile item');
  assert.equal(min.card.getAttribute('data-egd-min-tile-host'), 'visible');
  assert.equal(lastPartnerHeights.get('o1'), 54, 'quickbar partner sees 32 + 22px for ontology');
  assert.equal(lastPartnerHeights.get('c1'), 72, 'quickbar partner sees 32 + 40px for chat');
  assert.equal(lastPartnerHeights.has('m1'), false, 'minimized tile does not report chrome bar height');

  // Verify title fallback & interactive buttons while relocated
  assert.equal(CardChromeLayer.extractCardTitle(chat.card, 'chat'), '디자인 리뷰', 'extractCardTitle finds relocated chat title');
  chat.backBtn.dispatch('click');
  chat.menuBtn.dispatch('click');
  assert.deepEqual(chat.getClicks(), { back: 1, menu: 1 }, 'chat head back/menu buttons stay clickable in Layer 2');
  assert.equal(CardChromeLayer.isChromeDragHandleTarget(min.tile), true, 'relocated minimized tile body is a drag handle');
  const closeBtn = min.tile.querySelector('.egd-minimized-tile-close');
  assert.equal(CardChromeLayer.isChromeDragHandleTarget(closeBtn), false, 'minimized tile close button is not a drag handle');
  closeBtn.dispatch('click');
  assert.deepEqual(min.getCounts(), { expand: 0, close: 1 }, 'minimized tile close button works in Layer 2');

  // Dynamic chat re-render replaces conversation head without leaving stale node; switching to list hides subbar
  const rerendered = chat.renderConversation('새 대화방');
  ctrl.syncNow();
  assert.equal(rerendered.convHead.parentNode, cSlot, 'freshly rendered chat head replaces stale node in Layer 2');
  assert.equal(cSlot.children.length, 1, 'no duplicate chat head nodes after re-render');
  chat.renderList();
  ctrl.syncNow();
  assert.equal(cItem.getAttribute('data-chrome-subbar'), null, 'list view removes chat subbar attribute');
  assert.equal(cItem.querySelector('.egd-card-chrome-subbar'), null, 'list view removes chat subbar slot');
  const restoredChat = chat.renderConversation('다시 연 대화');
  ctrl.syncNow();
  assert.equal(restoredChat.convHead.parentNode, cItem.querySelector('.egd-card-chrome-subbar'));

  // 0.4x: inactive hides all three; hover/active reveals only the hovered/active one
  state.zoom = 0.4;
  ctrl.syncNow();
  assert.equal(oItem.getAttribute('data-chrome-subbar'), 'hidden');
  assert.equal(cItem.getAttribute('data-chrome-subbar'), 'hidden');
  assert.equal(mItem.getAttribute('data-chrome-minimized'), 'hidden');
  assert.equal(oSlot.hidden, true);
  assert.equal(cItem.querySelector('.egd-card-chrome-subbar').hidden, true);
  assert.equal(mSlot.hidden, true);
  assert.equal(min.card.getAttribute('data-egd-min-tile-host'), 'hidden');

  // Hover on minimized card at 0.4x reveals 96x96 Layer 2 tile while ontology & chat stay hidden
  min.card.dispatch('mouseover', { target: min.card });
  ctrl.syncNow();
  assert.equal(mItem.getAttribute('data-chrome-minimized'), 'visible');
  assert.equal(mSlot.hidden, false);
  assert.equal(min.card.getAttribute('data-egd-min-tile-host'), 'visible');
  assert.equal(oItem.getAttribute('data-chrome-subbar'), 'hidden');
  min.card.dispatch('mouseout', { target: min.card, relatedTarget: null });
  ctrl.syncNow();
  assert.equal(mItem.getAttribute('data-chrome-minimized'), 'hidden');

  // 0.25x with outline semantic level: inactive out of Layer 2 for ontology/chat, active revealed!
  state.zoom = 0.25;
  onto.card.setAttribute('data-egd-semantic-level', 'outline');
  chat.card.setAttribute('data-egd-semantic-level', 'outline');
  ctrl.syncNow();
  assert.equal(ctrl.getItemForCard('o1'), null, 'inactive outline ontology out of Layer 2 when N3OPTD OFF');
  assert.equal(ctrl.getItemForCard('c1'), null, 'inactive outline chat out of Layer 2 when N3OPTD OFF');
  assert.equal(mItem.getAttribute('data-chrome-minimized'), 'hidden', 'inactive minimized tile hidden at 0.25x');

  onto.card.classList.add('egd-entity-active');
  chat.card.classList.add('egd-entity-selected');
  min.card.classList.add('egd-entity-selected');
  ctrl.syncNow();
  assert.equal(ctrl.getItemForCard('o1')?.getAttribute('data-chrome-subbar'), 'visible');
  assert.equal(ctrl.getItemForCard('c1')?.getAttribute('data-chrome-subbar'), 'visible');
  assert.equal(ctrl.getItemForCard('m1')?.getAttribute('data-chrome-minimized'), 'visible');

  // Clicking '+' expand on Layer 2 minimized tile expands card and restores tile back inside card (hidden)
  const expandBtn = min.tile.querySelector('.egd-minimized-tile-expand');
  expandBtn.dispatch('click');
  ctrl.syncNow();
  assert.equal(min.getCounts().expand, 1);
  assert.equal(min.card.classList.contains('egd-card-collapsed'), false);
  assert.equal(min.tile.parentNode, min.card, 'expanded card restores minimized tile back inside card');
  assert.equal(min.tile.hidden, true, 'expanded card hides restored minimized tile');
  assert.equal(min.card.getAttribute('data-egd-min-tile-host'), null);
  assert.equal(ctrl.getItemForCard('m1')?.querySelector('.egd-card-chrome-bar')?.hidden, false, 'expanded card shows chrome bar again');

  // Re-collapse m1 then toggle flag OFF -> everything restores cleanly to baseline
  syncMinimizedCardTileDom(min.card, dom.doc, { collapsed: true });
  min.card.classList.add('egd-card-collapsed');
  state.zoom = 1;
  onto.card.setAttribute('data-egd-semantic-level', 'detail');
  chat.card.setAttribute('data-egd-semantic-level', 'detail');
  ctrl.syncNow();
  assert.equal(min.tile.parentNode, ctrl.getItemForCard('m1')?.querySelector('.egd-card-chrome-minimized-tile'));

  assert.equal(ctrl.setCardChromeSubbar(false), false);
  ctrl.syncNow();
  assert.equal(dom.rootEl.getAttribute('data-egd-card-chrome-subbar'), null);
  assert.equal(onto.lens.parentNode, onto.header, 'toggle OFF hands ontology lens back to N4FIX card header');
  assert.equal(restoredChat.convHead.parentNode, restoredChat.pane, 'toggle OFF restores chat head to conversation pane');
  assert.equal(min.tile.parentNode, min.card, 'toggle OFF restores minimized tile back to collapsed card');
  assert.equal(ctrl.getItemForCard('m1'), null, 'toggle OFF removes Layer 2 item for collapsed card');
  assert.equal(min.card.getAttribute('data-egd-min-tile-host'), null);
  const counts = dom.getInteractiveListenerCounts();
  assert.equal(counts.detached, counts.attached, 'all hover/focus listeners detached when flag OFF');

  // Destroy restores ontology lens all the way back to original .egd-desk-window-identity
  ctrl.destroy();
  assert.equal(onto.lens.parentNode, onto.identity, 'destroy restores ontology lens all the way back to identity');
});

test('P7CHROME-B-4. CSS V9 CHROMESUBBARB block & wiring invariants', () => {
  const begin = '/* EGD-DESIGN-V9-CHROMESUBBARB-BEGIN */';
  const end = '/* EGD-DESIGN-V9-CHROMESUBBARB-END */';
  const i = surfaceCss.indexOf(begin);
  const j = surfaceCss.indexOf(end);
  const vEnd = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
  assert.ok(i > 0 && j > i && j < vEnd, 'CHROMESUBBARB block sits before EGD-DESIGN-VIRTUAL-END');
  assert.equal(surfaceCss.indexOf(begin, i + 1), -1, 'single BEGIN marker');
  assert.equal(surfaceCss.slice(j + end.length, j + end.length + 2), '\n\n', 'blank line follows CHROMESUBBARB block');
  assert.match(polishTestSrc, /EXTRA_STRIP_BLOCK_NAMES[\s\S]*?'CHROMESUBBARB'/, 'registered in EXTRA_STRIP_BLOCK_NAMES');

  const block = surfaceCss.slice(i, j + end.length);
  assert.match(block, /임시 이름/);
  assert.equal(/\u2014/.test(block), false, 'zero em-dash');
  assert.doesNotMatch(block, /\/Users\//, 'zero home paths');
  assert.doesNotMatch(block, /\.egd-card-security\b/, 'does not touch .egd-card-security');

  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, 'zero color literals');
  assert.doesNotMatch(bare, /outline\s*:\s*(none|0)\b/i, 'zero outline:none');
  assert.doesNotMatch(bare, /!important/i, 'zero !important');
  assert.doesNotMatch(bare, /opacity\s*:\s*0(?:\.0+)?\b/i, 'zero opacity:0');
  assert.doesNotMatch(bare, /visibility\s*:\s*hidden\b/i, 'zero visibility:hidden');
  assert.doesNotMatch(bare, /var\(--egdv-/i, 'uses --egd-* tokens only');

  const rules = readCssRules(block);
  assert.ok(rules.length >= 25, `expected >= 25 rules, got ${rules.length}`);
  let hasContrastPair = false;
  for (const rule of rules) {
    if (rule.media.includes('(prefers-contrast: more), (forced-colors: active)')) hasContrastPair = true;
    for (const sel of rule.selectors) {
      assert.match(sel, /^:root\.egd-design-virtual\[(?:data-egd-n3opt-d="1"\]\[)?data-egd-card-chrome-subbar="1"\]/, `scoped & flag-gated selector: ${sel}`);
    }
  }
  assert.equal(hasContrastPair, true, 'includes high-contrast / forced-colors media pair');
  assert.match(surfaceJs, /isCardChromeSubbar\?\.\(\) === true\) state\.cardChromeLayer\?\.scheduleSync\?\.\(\)/);
});

// Main 16:15 (lane radiuspill): DECVIS2 found var(--egd-radius-pill) defined nowhere, so border-radius
// computed to 0 in the SUBBAR on-path (default off). These blocks must use --egd-* tokens only (see -4),
// and the --egd-* scale has no pill step, so the pill value 999px (same as --egdv-radius-pill and the
// W14 fix in egdesk-a11y-med-fixes.test.mjs) is written directly; no new token name is introduced.
test('P7CHROME-B-5. CHROMESUBBAR / CHROMESUBBARB blocks use only defined radius tokens', () => {
  assert.doesNotMatch(surfaceCss, /--egd-radius-pill\s*:/, '--egd-radius-pill has no definition anywhere');
  for (const name of ['CHROMESUBBAR', 'CHROMESUBBARB']) {
    const begin = `/* EGD-DESIGN-V9-${name}-BEGIN */`;
    const end = `/* EGD-DESIGN-V9-${name}-END */`;
    const i = surfaceCss.indexOf(begin);
    const j = surfaceCss.indexOf(end);
    assert.ok(i > 0 && j > i, `${name} block markers`);
    const block = surfaceCss.slice(i, j);
    assert.doesNotMatch(block, /var\(--egd-radius-pill\)/, `${name} does not use the undefined --egd-radius-pill token`);
    assert.equal((block.match(/border-radius: 999px;/g) || []).length, 2, `${name}: the two pill rules use 999px`);
    const tokens = new Set([...block.matchAll(/var\((--[a-z0-9-]*radius[a-z0-9-]*)\s*\)/g)].map((m) => m[1]));
    for (const token of tokens) {
      assert.ok(new RegExp(`${token.replace(/-/g, '\\-')}\\s*:`).test(surfaceCss), `${name}: radius token ${token} is defined`);
    }
  }
});
