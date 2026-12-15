// 임시 이름 (Lane P7CHROME-A, EGDESK_CARD_CHROME_SUBBAR, default off):
// Verifies Layer 2 screen-fixed subbar relocation for Browser 2nd-row toolbar (.egd-desk-window-toolbar, 32px)
// and Memo targetbar (.egd-memo-targetbar / .egd-memo-anchor, 28px), with <= 40% active/selected/hover-only
// visibility (Decision 43-3 / rule #23), intact URL input/focus & memo button actions, clean restoration on
// toggle-off/destroy, and 100% identity to aa4f71a5 when the flag is OFF.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeSrc = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8').replace(/\r\n/g, '\n');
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
        contains(n) { return self._classes.has(n); },
      };
    }
    get parentElement() { return this.parentNode; }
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

  function makeBrowserCard({ id = 'card-browser', left = 80, top = 80, width = 560, height = 540, url = 'https://example.com', active = false, semanticLevel = 'detail' } = {}) {
    const card = doc.createElement('div');
    card.id = id;
    card.className = `egd-canvas-card egd-desk-window egd-browser-card${active ? ' egd-entity-active' : ''}`;
    card.dataset.deskWindowKind = 'browser';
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
    const closeBtn = doc.createElement('button');
    closeBtn.className = 'egd-card-dot egd-card-dot-close';
    titlebar.appendChild(closeBtn);
    const toolbar = doc.createElement('div');
    toolbar.className = 'egd-card-toolbar egd-desk-window-toolbar';
    const omnibox = doc.createElement('div');
    omnibox.className = 'egd-card-omnibox';
    const urlInput = doc.createElement('input');
    urlInput.className = 'egd-card-url';
    urlInput.value = url;
    omnibox.appendChild(urlInput);
    toolbar.appendChild(omnibox);
    const progress = doc.createElement('div');
    progress.className = 'egd-card-progress egd-desk-window-progress';
    header.appendChild(titlebar);
    header.appendChild(toolbar);
    header.appendChild(progress);
    const body = doc.createElement('div');
    body.className = 'egd-card-body';
    card.appendChild(header);
    card.appendChild(body);
    let resizeNotified = 0;
    card._deskWindowShell = {
      slots: { header, topbar: titlebar, toolbar, progress, content: body },
      resizeHits: [doc.createElement('div')],
      notifyResize: () => { resizeNotified += 1; },
      getResizeCount: () => resizeNotified,
    };
    layer.appendChild(card);
    return { card, header, titlebar, toolbar, progress, urlInput };
  }

  function makeMemoCard({ id = 'card-memo', left = 680, top = 80, width = 320, height = 280, active = false, semanticLevel = 'detail', anchorState = 'free' } = {}) {
    const card = doc.createElement('div');
    card.id = id;
    card.className = `egd-canvas-card egd-desk-window egd-memo-card${active ? ' egd-entity-active' : ''}`;
    card.dataset.deskWindowKind = 'memo';
    card.setAttribute('data-memo-anchor', anchorState);
    if (semanticLevel) card.setAttribute('data-egd-semantic-level', semanticLevel);
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;
    card.style.zIndex = '40012';

    const header = doc.createElement('div');
    header.className = 'egd-card-header egd-desk-window-header';
    const titlebar = doc.createElement('div');
    titlebar.className = 'egd-card-topbar egd-desk-window-titlebar';
    const title = doc.createElement('strong');
    title.className = 'egd-memo-title';
    title.textContent = '메모 #1';
    titlebar.appendChild(title);
    const targetbar = doc.createElement('div');
    targetbar.className = 'egd-card-toolbar egd-desk-window-toolbar egd-memo-targetbar';
    const anchor = doc.createElement('span');
    anchor.className = 'egd-memo-anchor';
    anchor.textContent = anchorState === 'missing' ? '대상 없음' : '위치 고정';
    const actions = doc.createElement('div');
    actions.className = 'egd-desk-window-actions';
    let resolveClicks = 0;
    let toggleClicks = 0;
    const resolveBtn = doc.createElement('button');
    resolveBtn.className = 'egd-memo-resolve egd-desk-window-action';
    resolveBtn.textContent = '해결';
    resolveBtn.addEventListener('click', () => { resolveClicks += 1; });
    const toggleBtn = doc.createElement('button');
    toggleBtn.className = 'egd-memo-toggle egd-desk-window-action';
    toggleBtn.textContent = '접기';
    toggleBtn.addEventListener('click', () => { toggleClicks += 1; });
    actions.appendChild(resolveBtn);
    actions.appendChild(toggleBtn);
    targetbar.appendChild(anchor);
    targetbar.appendChild(actions);
    header.appendChild(titlebar);
    header.appendChild(targetbar);
    const body = doc.createElement('div');
    body.className = 'egd-card-body';
    card.appendChild(header);
    card.appendChild(body);
    card._deskWindowShell = {
      slots: { header, topbar: titlebar, toolbar: targetbar, actions, content: body },
      resizeHits: [],
      notifyResize: () => {},
    };
    layer.appendChild(card);
    return {
      card, header, titlebar, targetbar, anchor, resolveBtn, toggleBtn,
      getClicks: () => ({ resolve: resolveClicks, toggle: toggleClicks }),
    };
  }

  return {
    doc,
    win,
    rootEl,
    viewport,
    layer,
    makeBrowserCard,
    makeMemoCard,
    getInteractiveListenerCounts: () => ({ attached: interactiveListenersAttached, detached: interactiveListenersDetached }),
  };
}

test('P7CHROME-A-1. pure: constants, default-off capability predicate, heights, and <=40% active/selected/hover rule', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_SUBBAR_FLAG, 'EGDESK_CARD_CHROME_SUBBAR');
  assert.equal(CardChromeLayer.CARD_CHROME_SUBBAR_CAPABILITY, 'cardChromeSubbar');
  assert.equal(CardChromeLayer.CARD_CHROME_SUBBAR_ROOT_ATTR, 'data-egd-card-chrome-subbar');
  assert.equal(CardChromeLayer.CARD_CHROME_SUBBAR_LOWZOOM_THRESHOLD, 0.405);
  assert.equal(CardChromeLayer.CARD_CHROME_BROWSER_SUBBAR_HEIGHT_PX, 32);
  assert.equal(CardChromeLayer.CARD_CHROME_MEMO_SUBBAR_HEIGHT_PX, 28);

  assert.equal(CardChromeLayer.isCardChromeSubbarCapEnabled(null), false);
  assert.equal(CardChromeLayer.isCardChromeSubbarCapEnabled({}), false);
  assert.equal(CardChromeLayer.isCardChromeSubbarCapEnabled({ capabilities: {} }), false);
  assert.equal(CardChromeLayer.isCardChromeSubbarCapEnabled({ capabilities: { cardChromeSubbar: false } }), false);
  assert.equal(CardChromeLayer.isCardChromeSubbarCapEnabled({ capabilities: { cardChromeSubbar: 'on' } }), false);
  assert.equal(CardChromeLayer.isCardChromeSubbarCapEnabled({ capabilities: { cardChromeSubbar: true } }), true);

  assert.equal(CardChromeLayer.resolveCardChromeSubbarHeight('browser'), 32);
  assert.equal(CardChromeLayer.resolveCardChromeSubbarHeight('memo'), 28);
  assert.equal(CardChromeLayer.resolveCardChromeSubbarHeight('ontology'), 22);
  assert.equal(CardChromeLayer.resolveCardChromeSubbarHeight('chat'), 40);
  assert.equal(CardChromeLayer.resolveCardChromeSubbarHeight('settings'), 0);

  // Flag OFF -> always off
  assert.deepEqual(
    CardChromeLayer.resolveCardChromeSubbarState({ enabled: false, kind: 'browser', zoom: 1, interactive: true }),
    { active: false, visible: false, height: 0, mode: 'off' },
  );
  // Unsupported card kind -> none
  assert.deepEqual(
    CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'settings', zoom: 1, interactive: true }),
    { active: false, visible: false, height: 0, mode: 'none' },
  );
  // > 40% (1.0x, 2.0x): visible for both active and inactive
  for (const zoom of [0.5, 1, 2]) {
    for (const interactive of [false, true]) {
      assert.deepEqual(
        CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'browser', zoom, interactive }),
        { active: true, visible: true, height: 32, mode: 'visible' },
      );
      assert.deepEqual(
        CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'memo', zoom, interactive }),
        { active: true, visible: true, height: 28, mode: 'visible' },
      );
    }
  }
  // <= 40% (0.4x, 0.25x): hidden when inactive, visible when interactive or fullscreen
  for (const zoom of [0.25, 0.4]) {
    assert.deepEqual(
      CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'browser', zoom, interactive: false }),
      { active: true, visible: false, height: 0, mode: 'hidden' },
    );
    assert.deepEqual(
      CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'memo', zoom, interactive: false }),
      { active: true, visible: false, height: 0, mode: 'hidden' },
    );
    assert.deepEqual(
      CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'browser', zoom, interactive: true }),
      { active: true, visible: true, height: 32, mode: 'visible' },
    );
    assert.deepEqual(
      CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'memo', zoom, interactive: true }),
      { active: true, visible: true, height: 28, mode: 'visible' },
    );
    assert.deepEqual(
      CardChromeLayer.resolveCardChromeSubbarState({ enabled: true, kind: 'browser', zoom, interactive: false, fullscreen: true }),
      { active: true, visible: true, height: 32, mode: 'visible' },
    );
  }
});

test('P7CHROME-A-2. flag OFF (default): byte/DOM identity to aa4f71a5 (zero relocation, zero root/item attrs, zero extra listeners)', () => {
  const dom = createMiniDom();
  const browser = dom.makeBrowserCard({ id: 'b1', active: true });
  const memo = dom.makeMemoCard({ id: 'm1', active: false });
  const state = { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: 'b1' };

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
  assert.equal(browser.toolbar.parentNode, browser.header, 'browser toolbar stays in card header when OFF');
  assert.equal(memo.targetbar.parentNode, memo.header, 'memo targetbar stays in card header when OFF');
  assert.equal(ctrl.getItemForCard('b1').getAttribute('data-chrome-subbar'), null);
  assert.equal(ctrl.getItemForCard('m1').getAttribute('data-chrome-subbar'), null);
  assert.equal(ctrl.getItemForCard('b1').querySelector('.egd-card-chrome-subbar'), null);
  assert.equal(ctrl.getItemForCard('m1').querySelector('.egd-card-chrome-subbar'), null);
  assert.equal(dom.getInteractiveListenerCounts().attached, 0, 'zero hover/focus listeners attached when both flags OFF');
  ctrl.destroy();
});

test('P7CHROME-A-3. flag ON: relocates browser toolbar & memo targetbar, enforces <=40% active/hover visibility, preserves input/focus & memo actions, and restores on toggle OFF', () => {
  const dom = createMiniDom();
  const browser = dom.makeBrowserCard({ id: 'b1', active: false, url: 'https://egdesk.local/test' });
  const memo = dom.makeMemoCard({ id: 'm1', active: false, anchorState: 'missing' });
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
    initialCardChromeSubbar: true,
  });
  ctrl.setSyncPartner({
    readWithContext: (ctx) => { lastPartnerHeights = ctx.chromeBarHeights; return null; },
    writeWithContext: () => {},
  });

  // 1.0x: both inactive cards show subbar in Layer 2
  ctrl.syncNow();
  assert.equal(ctrl.isCardChromeSubbar(), true);
  assert.equal(dom.rootEl.getAttribute('data-egd-card-chrome-subbar'), '1');
  const bItem = ctrl.getItemForCard('b1');
  const mItem = ctrl.getItemForCard('m1');
  const bSlot = bItem.querySelector('.egd-card-chrome-subbar');
  const mSlot = mItem.querySelector('.egd-card-chrome-subbar');
  assert.ok(bSlot && mSlot, 'subbar slots created for browser and memo');
  assert.equal(browser.toolbar.parentNode, bSlot, 'browser toolbar relocated to Layer 2 subbar');
  assert.equal(memo.targetbar.parentNode, mSlot, 'memo targetbar relocated to Layer 2 subbar');
  assert.equal(bItem.getAttribute('data-chrome-subbar'), 'visible');
  assert.equal(mItem.getAttribute('data-chrome-subbar'), 'visible');
  assert.equal(bSlot.hidden, false);
  assert.equal(mSlot.hidden, false);
  assert.equal(mSlot.getAttribute('data-memo-anchor'), 'missing', 'memo missing anchor state mirrored to subbar');
  assert.equal(lastPartnerHeights.get('b1'), 64, 'quickbar partner sees 32 + 32px for visible browser subbar');
  assert.equal(lastPartnerHeights.get('m1'), 60, 'quickbar partner sees 32 + 28px for visible memo subbar');

  // Verify URL input focus & value + extractCardTitle fallback while relocated
  browser.urlInput.focus();
  assert.equal(dom.doc.activeElement, browser.urlInput, 'URL input keeps focus in Layer 2');
  browser.urlInput.value = 'https://updated.local/path';
  assert.equal(CardChromeLayer.extractCardTitle(browser.card, 'browser'), 'https://updated.local/path', 'extractCardTitle finds relocated URL input');

  // Verify memo buttons still work while relocated + mousedown focuses card
  memo.resolveBtn.dispatch('click');
  memo.toggleBtn.dispatch('click');
  assert.deepEqual(memo.getClicks(), { resolve: 1, toggle: 1 }, 'memo action buttons stay clickable in Layer 2');
  bSlot.dispatch('mousedown', { button: 0 });
  assert.deepEqual(focusedCards, ['b1'], 'clicking relocated subbar focuses its card');

  // 0.4x: inactive cards hide subbar; active/hovered card shows subbar
  state.zoom = 0.4;
  ctrl.syncNow();
  assert.equal(bItem.getAttribute('data-chrome-subbar'), 'hidden');
  assert.equal(mItem.getAttribute('data-chrome-subbar'), 'hidden');
  assert.equal(bSlot.hidden, true);
  assert.equal(mSlot.hidden, true);
  assert.equal(lastPartnerHeights.get('b1'), 32, 'hidden browser subbar contributes 0 extra height');
  assert.equal(lastPartnerHeights.get('m1'), 32, 'hidden memo subbar contributes 0 extra height');

  // Hover on memo at 0.4x reveals memo subbar while browser stays hidden
  memo.card.dispatch('mouseover', { target: memo.card });
  ctrl.syncNow();
  assert.equal(mItem.getAttribute('data-chrome-subbar'), 'visible');
  assert.equal(mSlot.hidden, false);
  assert.equal(bItem.getAttribute('data-chrome-subbar'), 'hidden');
  memo.card.dispatch('mouseout', { target: memo.card, relatedTarget: null });
  ctrl.syncNow();
  assert.equal(mItem.getAttribute('data-chrome-subbar'), 'hidden');

  // 0.25x with outline/marker semantic levels: inactive hidden, active revealed!
  state.zoom = 0.25;
  browser.card.setAttribute('data-egd-semantic-level', 'outline');
  memo.card.setAttribute('data-egd-semantic-level', 'marker');
  ctrl.syncNow();
  assert.equal(ctrl.getItemForCard('b1'), null, 'inactive outline browser stays out of Layer 2 when N3OPTD is OFF');
  assert.equal(ctrl.getItemForCard('m1'), null, 'inactive marker memo stays out of Layer 2 when N3OPTD is OFF');
  assert.equal(browser.toolbar.parentNode, browser.header, 'inactive outline restores browser toolbar cleanly');

  // Activate browser & select memo at 0.25x -> both appear in Layer 2 with visible subbar
  browser.card.classList.add('egd-entity-active');
  memo.card.classList.add('egd-entity-selected');
  ctrl.syncNow();
  assert.equal(ctrl.getItemForCard('b1')?.getAttribute('data-chrome-subbar'), 'visible');
  assert.equal(ctrl.getItemForCard('m1')?.getAttribute('data-chrome-subbar'), 'visible');
  assert.equal(browser.toolbar.parentNode, ctrl.getItemForCard('b1').querySelector('.egd-card-chrome-subbar'));
  assert.equal(memo.targetbar.parentNode, ctrl.getItemForCard('m1').querySelector('.egd-card-chrome-subbar'));

  // Toggle flag OFF -> restores both toolbars to exact original sibling order & detaches listeners
  browser.card.setAttribute('data-egd-semantic-level', 'detail');
  memo.card.setAttribute('data-egd-semantic-level', 'detail');
  state.zoom = 1;
  ctrl.syncNow();
  assert.equal(ctrl.setCardChromeSubbar(false), false);
  ctrl.syncNow();
  assert.equal(dom.rootEl.getAttribute('data-egd-card-chrome-subbar'), null);
  assert.equal(browser.toolbar.parentNode, browser.header, 'browser toolbar restored to card header');
  assert.equal(browser.header.children[1], browser.toolbar, 'browser toolbar restored before progress sibling');
  assert.equal(browser.header.children[2], browser.progress, 'browser progress sibling order preserved');
  assert.equal(memo.targetbar.parentNode, memo.header, 'memo targetbar restored to card header');
  assert.equal(ctrl.getItemForCard('b1').getAttribute('data-chrome-subbar'), null);
  assert.equal(ctrl.getItemForCard('m1').getAttribute('data-chrome-subbar'), null);
  const counts = dom.getInteractiveListenerCounts();
  assert.equal(counts.detached, counts.attached, 'all hover/focus listeners detached after flag turned OFF');

  ctrl.destroy();
});

test('P7CHROME-A-4. wiring & CSS invariants: bridge default-off, BRIDGE_COMPOSITION, surface.uc.js, V9 CHROMESUBBAR block', () => {
  assert.match(bridgeSrc, /process\.env\.EGDESK_CARD_CHROME_SUBBAR === 'on' \? \{ cardChromeSubbar: true \} : \{\}/);
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_CARD_CHROME_SUBBAR'), 'BRIDGE_COMPOSITION.notReproduced.flags registers EGDESK_CARD_CHROME_SUBBAR');
  assert.match(surfaceJs, /let cardChromeSubbarCapEnabled = false;/);
  assert.match(surfaceJs, /setCardChromeSubbar\?\.\(cardChromeSubbarCapEnabled\)/);
  assert.match(surfaceJs, /initialCardChromeSubbar:/);

  const begin = '/* EGD-DESIGN-V9-CHROMESUBBAR-BEGIN */';
  const end = '/* EGD-DESIGN-V9-CHROMESUBBAR-END */';
  const i = surfaceCss.indexOf(begin);
  const j = surfaceCss.indexOf(end);
  const vEnd = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
  assert.ok(i > 0 && j > i && j < vEnd, 'CHROMESUBBAR block sits before EGD-DESIGN-VIRTUAL-END');
  assert.equal(surfaceCss.indexOf(begin, i + 1), -1, 'single BEGIN marker');
  assert.equal(surfaceCss.slice(j + end.length, j + end.length + 2), '\n\n', 'blank line follows CHROMESUBBAR block');
  assert.match(polishTestSrc, /EXTRA_STRIP_BLOCK_NAMES[\s\S]*?'CHROMESUBBAR'/, 'registered in EXTRA_STRIP_BLOCK_NAMES');

  const block = surfaceCss.slice(i, j + end.length);
  assert.match(block, /임시 이름/);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, 'zero color literals');
  assert.doesNotMatch(bare, /outline\s*:\s*(none|0)\b/i, 'zero outline:none');
  assert.doesNotMatch(bare, /!important/i, 'zero !important');
  assert.doesNotMatch(bare, /var\(--egdv-/i, 'uses --egd-* tokens only');
  const rules = readCssRules(block);
  assert.ok(rules.length >= 20, `expected >= 20 rules, got ${rules.length}`);
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.match(sel, /^:root\.egd-design-virtual\[(?:data-egd-n3opt-d="1"\]\[)?data-egd-card-chrome-subbar="1"\]/, `scoped & flag-gated selector: ${sel}`);
    }
  }
});
