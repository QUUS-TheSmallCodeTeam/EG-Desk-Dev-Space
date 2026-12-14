// 임시 이름 파일 (Lane A11YFOCUSKEEP): N4FIX2 남은 위험 4 회귀 시험.
// 포커스가 있던 크롬 바 단추가 줌/밀도 변경(compact/tight/narrow)으로 그려지지 않게(display:none) 되면,
// 키보드 사용자의 포커스가 그 바 안에 있었을 때만 같은 바의 가장 가까운 그려진 단추(새 정지점; narrow 에서는 손잡이)로 옮긴다.
// 다른 곳 포커스·명시적 blur·포인터 사용자는 건드리지 않는다. 가짜 DOM + Headless Gecko + 음성 대조(옮기기 제거 시 실패).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as A11y from '../overlay/resources/EGDeskCardChromeA11y.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = read('overlay/CSS/eg-desk-surface.uc.css');
const toDataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
const timerUrl = toDataUrl(read('overlay/resources/EGDeskSystemTimer.sys.mjs'));
const focusNavUrl = toDataUrl(read('overlay/resources/EGDeskFocusNavigation.sys.mjs').replace("'./EGDeskSystemTimer.sys.mjs'", JSON.stringify(timerUrl)));
const a11ySrc = read('overlay/resources/EGDeskCardChromeA11y.sys.mjs');
const a11yUrl = toDataUrl(a11ySrc.replace("'./EGDeskFocusNavigation.sys.mjs'", JSON.stringify(focusNavUrl)));
const a11yWithoutKeepSrc = a11ySrc.replace('      keepBarFocus();\n', '');
assert.notEqual(a11yWithoutKeepSrc, a11ySrc, 'negative control must strip keepBarFocus() call');
const a11yWithoutKeepUrl = toDataUrl(a11yWithoutKeepSrc.replace("'./EGDeskFocusNavigation.sys.mjs'", JSON.stringify(focusNavUrl)));
const chromeLayerUrl = toDataUrl(read('overlay/resources/EGDeskCardChromeLayer.sys.mjs'));

// ------------------------------------------------------------------ fake DOM

function createFakeDom() {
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
    if (used !== text.length) throw new Error(`fake DOM cannot match ${text}`);
    return out;
  };
  const matchesSelector = (node, selector) => String(selector).split(',').some((part) => {
    const c = parseCompound(part.trim());
    if (c.tag && node.localName !== c.tag) return false;
    if (c.id && node.id !== c.id) return false;
    if (c.classes.some(cls => !node.classes.has(cls))) return false;
    return c.attrs.every(([name, value]) => (value === null ? node.hasAttribute(name) : node.getAttribute(name) === value));
  });

  function fire(event) {
    const pathNodes = [];
    for (let n = event.target; n; n = n.parentNode) pathNodes.unshift(n);
    const run = (list, type, capture) => { for (const l of [...list]) if (l.type === type && l.capture === capture) l.fn(event); };
    run(win.listeners, event.type, true);
    run(doc.listeners, event.type, true);
    for (const n of pathNodes) run(n.listeners, event.type, true);
    for (const n of [...pathNodes].reverse()) run(n.listeners, event.type, false);
    run(doc.listeners, event.type, false);
    run(win.listeners, event.type, false);
    return event;
  }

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
      this._drawn = true;
      this.disabled = false;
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
    checkVisibility() {
      for (let n = this; n; n = n.parentNode) {
        if (n.hidden || n._drawn === false) return false;
      }
      return this.isConnected;
    }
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
      if (!this.isConnected || !this.checkVisibility() || this.disabled) return;
      const prev = doc._active;
      if (prev === this) return;
      doc._active = this;
      if (prev && prev.isConnected) fire({ type: 'focusout', target: prev, relatedTarget: this, bubbles: true });
      fire({ type: 'focusin', target: this, relatedTarget: prev, bubbles: true });
    }
    blur() {
      if (doc._active !== this) return;
      doc._active = null;
      fire({ type: 'focusout', target: this, relatedTarget: null, bubbles: true });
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

  return {
    win, doc, make, observers, fire,
    key(key, target = doc.activeElement) {
      const event = {
        type: 'keydown', key, target, bubbles: true, defaultPrevented: false,
        altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
        preventDefault() { this.defaultPrevented = true; }, stopPropagation() {},
      };
      return fire(event);
    },
    mouse(target = doc.body) {
      fire({ type: 'pointerdown', target, bubbles: true });
      return fire({ type: 'mousedown', target, bubbles: true });
    },
    dropFocusFromUndrawn(el) {
      if (doc._active === el) {
        doc._active = null;
        fire({ type: 'focusout', target: el, relatedTarget: null, bubbles: true });
      }
    },
    async flush() {
      for (const o of observers) if (!o.disconnected) o.callback([]);
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

const BUTTON_KEYS = ['maximize', 'pin', 'sidepanel', 'minimize', 'close'];

function buildScene(cardIds = ['card-a', 'card-b']) {
  const dom = createFakeDom();
  const { make } = dom;
  const viewport = make('div', { id: 'egd-canvas-viewport' });
  const layer = make('div', { id: 'egd-canvas-layer' });
  const host = make('div', { id: 'egd-card-chrome-layer', 'aria-label': '카드 창 제어 층' });
  viewport.append(host, layer);
  dom.doc.body.append(viewport);
  const scene = { dom, viewport, layer, host, cards: {}, items: {} };
  for (const id of cardIds) {
    const card = make('div', { id, class: 'egd-canvas-card' });
    layer.append(card);
    scene.cards[id] = card;
    const item = make('div', { class: 'egd-card-chrome-item', 'data-card-id': id, 'data-chrome-density': 'full' });
    const bar = make('div', { class: 'egd-card-chrome-bar', role: 'toolbar', 'aria-label': '창 제어' });
    const grip = make('div', { class: 'egd-card-chrome-grip', tabindex: '0', 'aria-label': '카드 이동' });
    const titleEl = make('div', { class: 'egd-card-chrome-title' });
    titleEl.textContent = `제목 ${id}`;
    const boardMenu = make('button', { class: 'egd-desk-window-board-menu', 'aria-label': '소속 없음' });
    const actions = make('div', { class: 'egd-card-chrome-actions' });
    const buttons = {};
    for (const key of BUTTON_KEYS) {
      const btn = make('button', { class: `egd-card-chrome-btn egd-card-chrome-btn-${key}`, 'data-chrome-action': key, 'aria-label': `단추 ${key}` });
      actions.append(btn);
      buttons[key] = btn;
    }
    bar.append(grip, titleEl, boardMenu, actions);
    item.append(bar);
    host.append(item);
    scene.items[id] = { item, bar, grip, titleEl, boardMenu, actions, buttons };
  }
  return scene;
}

function applyDensity(entry, density) {
  entry.item.setAttribute('data-chrome-density', density);
  entry.item.setAttribute('data-narrow', density === 'narrow' ? '1' : '0');
  entry.boardMenu._drawn = density !== 'tight' && density !== 'narrow';
  entry.buttons.maximize._drawn = density !== 'tight' && density !== 'narrow';
  entry.buttons.pin._drawn = density === 'full';
  entry.buttons.sidepanel._drawn = density === 'full';
  entry.buttons.minimize._drawn = density === 'full';
  entry.buttons.close._drawn = density !== 'narrow';
  entry.grip._drawn = true;
}

// ------------------------------------------------------------------ 1. pure helper

test('A11YFOCUSKEEP-1. findNearestDrawnBarControl picks nearest drawn roving button (compact/tight) and grip fallback (narrow)', () => {
  const scene = buildScene(['card-a']);
  const entry = scene.items['card-a'];
  applyDensity(entry, 'compact');
  assert.equal(A11y.findNearestDrawnBarControl(entry.bar, entry.buttons.pin), entry.buttons.maximize, 'compact: pin -> maximize (dist 1 vs close dist 3)');
  assert.equal(A11y.findNearestDrawnBarControl(entry.bar, entry.buttons.minimize), entry.buttons.close, 'compact: minimize -> close (dist 1)');
  assert.equal(A11y.findNearestDrawnBarControl(entry.bar, entry.buttons.sidepanel), entry.buttons.close, 'compact: sidepanel (dist 2 tie) -> after-first close');
  // Native disabled button is skipped
  entry.buttons.close.disabled = true;
  assert.equal(A11y.findNearestDrawnBarControl(entry.bar, entry.buttons.minimize), entry.buttons.maximize, 'skips native disabled button');
  entry.buttons.close.disabled = false;

  applyDensity(entry, 'tight');
  assert.equal(A11y.findNearestDrawnBarControl(entry.bar, entry.boardMenu), entry.buttons.close, 'tight: board-menu -> close');
  assert.equal(A11y.findNearestDrawnBarControl(entry.bar, entry.buttons.maximize), entry.buttons.close, 'tight: maximize -> close');

  applyDensity(entry, 'narrow');
  assert.equal(A11y.findNearestDrawnBarControl(entry.bar, entry.buttons.close), entry.grip, 'narrow: all buttons undrawn -> grip');

  entry.item.setAttribute('data-chrome-focus-excluded', '1');
  assert.equal(A11y.findNearestDrawnBarControl(entry.bar, entry.buttons.close), null, 'focus-excluded bar returns null');
});

// ------------------------------------------------------------------ 2. fake DOM scenarios

test('A11YFOCUSKEEP-2. fake DOM: keeps keyboard focus on nearest drawn stop across compact/tight/narrow (both MO-first and focusout-first timings)', async () => {
  const scene = buildScene(['card-a']);
  const clock = { t: 10_000 };
  const api = A11y.attachCardChromeA11y({ window: scene.dom.win, document: scene.dom.doc, host: scene.host, layer: scene.layer, now: () => clock.t });
  const entry = scene.items['card-a'];

  // Timing A: MutationObserver fires while activeElement is still the undrawn button (long dwell > 3000ms too).
  scene.dom.key('Tab');
  entry.buttons.pin.focus();
  clock.t += 60_000;
  applyDensity(entry, 'compact');
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, entry.buttons.maximize, 'compact: pin -> maximize');
  assert.deepEqual(A11y.chromeBarRovingItems(entry.bar).filter(el => el.tabIndex === 0), [entry.buttons.maximize], 'single drawn Tab stop on maximize');
  scene.dom.key('ArrowRight');
  assert.equal(scene.dom.doc.activeElement, entry.buttons.close, 'ArrowRight from new stop works');
  scene.dom.key('ArrowLeft');
  assert.equal(scene.dom.doc.activeElement, entry.buttons.maximize, 'ArrowLeft returns to maximize');

  // compact -> tight (focus on maximize -> close)
  applyDensity(entry, 'tight');
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, entry.buttons.close, 'tight: maximize -> close');
  assert.deepEqual(A11y.chromeBarRovingItems(entry.bar).filter(el => el.tabIndex === 0), [entry.buttons.close]);

  // tight -> narrow (focus on close -> grip)
  applyDensity(entry, 'narrow');
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, entry.grip, 'narrow: close -> grip');

  // Timing B: Browser already dropped activeElement to body and fired focusout while undrawn before pass runs.
  applyDensity(entry, 'full');
  await scene.dom.flush();
  scene.dom.key('Tab');
  entry.buttons.minimize.focus();
  applyDensity(entry, 'compact');
  scene.dom.dropFocusFromUndrawn(entry.buttons.minimize);
  assert.equal(scene.dom.doc.activeElement, scene.dom.doc.body, 'browser dropped focus to body before pass');
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, entry.buttons.close, 'focusout-first timing restores focus to nearest drawn close');
  assert.deepEqual(A11y.chromeBarRovingItems(entry.bar).filter(el => el.tabIndex === 0), [entry.buttons.close]);

  // board-menu focused -> tight -> close
  applyDensity(entry, 'full');
  await scene.dom.flush();
  scene.dom.key('Tab');
  entry.boardMenu.focus();
  applyDensity(entry, 'tight');
  scene.dom.dropFocusFromUndrawn(entry.boardMenu);
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, entry.buttons.close, 'board-menu hidden in tight -> close');

  api.destroy();
  assert.equal(scene.dom.doc.listeners.length, 0, 'all document listeners removed on destroy');
});

test('A11YFOCUSKEEP-3. fake DOM guards: never steals outside focus, explicit blur, pointer users, widget input, or card fold handoff', async () => {
  // (a) Focus on outside input is untouched
  let scene = buildScene(['card-a', 'card-b']);
  let api = A11y.attachCardChromeA11y({ window: scene.dom.win, document: scene.dom.doc, host: scene.host, layer: scene.layer });
  const input = scene.dom.make('input');
  scene.dom.doc.body.append(input);
  scene.dom.key('Tab');
  input.focus();
  applyDensity(scene.items['card-a'], 'compact');
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, input, 'outside input untouched');
  assert.deepEqual(api.getState().handoffs, []);

  // (b) Focus in another card's bar is untouched
  scene.items['card-b'].buttons.close.focus();
  applyDensity(scene.items['card-a'], 'tight');
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, scene.items['card-b'].buttons.close, 'other bar untouched');
  assert.deepEqual(api.getState().handoffs, []);

  // (c) Explicit blur before zoom does not pull focus back into the bar
  applyDensity(scene.items['card-a'], 'full');
  await scene.dom.flush();
  scene.items['card-a'].buttons.pin.focus();
  scene.items['card-a'].buttons.pin.blur();
  assert.equal(scene.dom.doc.activeElement, scene.dom.doc.body);
  applyDensity(scene.items['card-a'], 'compact');
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, scene.dom.doc.body, 'explicit blur stays on body');
  assert.deepEqual(api.getState().handoffs, []);

  // (d) Pointer user (mousedown/pointerdown) does not get programmatic focus jump
  applyDensity(scene.items['card-a'], 'full');
  await scene.dom.flush();
  scene.dom.mouse(scene.items['card-a'].buttons.pin);
  scene.items['card-a'].buttons.pin.focus();
  applyDensity(scene.items['card-a'], 'compact');
  scene.dom.dropFocusFromUndrawn(scene.items['card-a'].buttons.pin);
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, scene.dom.doc.body, 'pointer user: no focus jump');
  assert.deepEqual(api.getState().handoffs, []);
  // Subsequent keydown does not revive the already-cleared pointer hide
  scene.dom.key('Shift');
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, scene.dom.doc.body, 'stale pointer hide stays cleared');

  // (e) Widget title input inside the chrome bar is untouched
  applyDensity(scene.items['card-a'], 'full');
  await scene.dom.flush();
  const titleInput = scene.dom.make('input', { class: 'egd-widget-title-input' });
  scene.items['card-a'].bar.append(titleInput);
  scene.dom.key('Tab');
  titleInput.focus();
  applyDensity(scene.items['card-a'], 'compact');
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, titleInput, 'widget title input inside bar untouched');
  api.destroy();

  // (f) Card fold still hands focus to minimized tile (not hijacked by keepBarFocus)
  scene = buildScene(['card-a', 'card-b']);
  api = A11y.attachCardChromeA11y({ window: scene.dom.win, document: scene.dom.doc, host: scene.host, layer: scene.layer });
  scene.dom.key('Tab');
  scene.items['card-a'].buttons.minimize.focus();
  scene.dom.key('Enter');
  scene.cards['card-a'].classList.add('egd-card-collapsed');
  const tile = scene.dom.make('div', { class: 'egd-minimized-tile', tabindex: '0', role: 'group' });
  scene.cards['card-a'].append(tile);
  scene.items['card-a'].item.remove();
  await scene.dom.flush();
  assert.equal(scene.dom.doc.activeElement, tile, 'folded card hands off to tile');
  assert.equal(api.getState().handoffs.at(-1).via, 'tile');
  api.destroy();
});

// ------------------------------------------------------------------ 3. negative control (fake DOM)

test('A11YFOCUSKEEP-4. negative control (fake DOM): removing keepBarFocus() fails to retain focus on density hide', async () => {
  const withoutKeep = await import(a11yWithoutKeepUrl);
  const runCase = async (mod) => {
    const scene = buildScene(['card-a']);
    const api = mod.attachCardChromeA11y({ window: scene.dom.win, document: scene.dom.doc, host: scene.host, layer: scene.layer });
    const entry = scene.items['card-a'];
    scene.dom.key('Tab');
    entry.buttons.pin.focus();
    applyDensity(entry, 'compact');
    scene.dom.dropFocusFromUndrawn(entry.buttons.pin);
    await scene.dom.flush();
    const active = scene.dom.doc.activeElement;
    api.destroy();
    return { keptOnMaximize: active === entry.buttons.maximize, droppedToBody: active === scene.dom.doc.body };
  };
  const withFix = await runCase(A11y);
  const withoutFix = await runCase(withoutKeep);
  assert.deepEqual(withFix, { keptOnMaximize: true, droppedToBody: false }, 'with fix: focus moves to maximize');
  assert.deepEqual(withoutFix, { keptOnMaximize: false, droppedToBody: true }, 'without fix: focus drops to body (negative control)');
});

// ------------------------------------------------------------------ 4. Headless Gecko (real CSS + real modules + negative control)

const geckoPageScript = ({ cssText, layerUrl, a11yModuleUrl, withoutKeepUrl }) => `(async () => {
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(cssText)};
  document.head.appendChild(style);
  document.body.style.margin = '0';
  document.documentElement.classList.add('egd-design-virtual');
  const layerMod = await import(${JSON.stringify(layerUrl)});
  const a11yMod = await import(${JSON.stringify(a11yModuleUrl)});
  const noKeepMod = await import(${JSON.stringify(withoutKeepUrl)});
  const frames = (n = 2) => new Promise(resolve => { const step = (k) => k <= 0 ? resolve() : requestAnimationFrame(() => step(k - 1)); step(n); });
  const tick = () => new Promise(r => setTimeout(r, 0));

  const runScenario = async (mod, fullChecks) => {
    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform: translate(0px, 0px) scale(1);';
    viewport.appendChild(layer);
    const outsideInput = document.createElement('input');
    outsideInput.type = 'text';
    outsideInput.id = 'outside-input';
    document.body.append(viewport, outsideInput);

    const card = document.createElement('div');
    card.id = 'fk-card';
    card.className = 'egd-canvas-card egd-desk-window egd-file-card';
    card.style.cssText = 'position:absolute; left:40px; top:80px; width:420px; height:300px; z-index:40010; display:flex; flex-direction:column; background: Canvas;';
    card.innerHTML =
      '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar">' +
        '<div class="egd-card-dots-shell"><div class="egd-card-dots">' +
          '<button type="button" class="egd-card-dot egd-card-dot-close" aria-label="카드 닫기"></button>' +
          '<button type="button" class="egd-card-dot egd-card-dot-min" aria-label="카드 접기"></button>' +
          '<button type="button" class="egd-card-dot egd-card-dot-max" aria-label="집중 보기"></button></div></div>' +
        '<span class="egd-window-grip" aria-hidden="true"></span>' +
        '<div class="egd-desk-window-identity"><strong class="egd-file-card-title">AGENTS.md</strong></div>' +
        '<span class="egd-desk-window-board" role="note" hidden></span>' +
        '<button type="button" class="egd-desk-window-board-menu" title="소속 없음" aria-label="소속 없음">소속 없음</button>' +
        '<div class="egd-desk-window-actions"><button type="button" class="egd-desk-window-pin-side" aria-label="사이드 고정"></button><button type="button" data-testid="chat-move-to-panel" aria-label="패널로"></button></div>' +
      '</div></div><div class="egd-card-body">body</div>';
    layer.appendChild(card);

    const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: null, cardFullscreen: null, surface: {} };
    const ctrl = layerMod.createCardChromeLayerController({ window, document, viewport, layer, state, getCamera: () => camera, isLookOn: () => true, initialEnabled: true });
    viewport.insertBefore(ctrl.host, layer);
    const a11y = mod.attachCardChromeA11y({ window, document, host: ctrl.host, layer });

    const setZoom = async (z) => {
      camera.zoom = z; state.zoom = z;
      camera.pan.x = 1180 - (card.offsetLeft + card.offsetWidth) * z;
      camera.pan.y = 150 - card.offsetTop * z;
      layer.style.transform = 'translate(' + camera.pan.x + 'px, ' + camera.pan.y + 'px) scale(' + z + ')';
      await frames(2);
      ctrl.syncNow();
      await frames(2);
      await tick();
    };
    const nameOf = (el) => {
      if (!el) return null;
      if (el === outsideInput) return 'outside-input';
      if (el.classList?.contains('egd-card-chrome-grip')) return 'grip';
      if (el.classList?.contains('egd-desk-window-board-menu')) return 'board-menu';
      return el.dataset?.chromeAction || el.tagName;
    };
    const drawnStops = (bar) => [...bar.querySelectorAll('.egd-desk-window-board-menu, .egd-card-chrome-btn')].filter(el => el.tabIndex === 0 && el.checkVisibility()).map(nameOf);
    const key = (target, k) => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); };

    await setZoom(1);
    const item = ctrl.getItemForCard(card.id);
    const bar = item.querySelector('.egd-card-chrome-bar');
    const pin = bar.querySelector('[data-chrome-action="pin"]');
    const minBtn = bar.querySelector('[data-chrome-action="minimize"]');
    const boardMenu = bar.querySelector('.egd-desk-window-board-menu');

    // Core case: zoom 1 -> keyboard focus pin -> zoom 0.4 (compact hides pin)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    pin.focus();
    await tick();
    await setZoom(0.4);
    const pinToCompact = {
      density: item.dataset.chromeDensity,
      pinDrawn: pin.checkVisibility(),
      active: nameOf(document.activeElement),
      activeDrawn: Boolean(document.activeElement?.checkVisibility?.()),
      stops: drawnStops(bar),
    };

    const out = { pinToCompact };
    if (fullChecks) {
      // Arrow key continues cleanly from the new stop
      key(document.activeElement, 'ArrowRight');
      await tick();
      out.arrowAfterCompact = nameOf(document.activeElement);

      // compact -> tight (420 * 0.32 = 134.4px -> tight: focus on maximize -> close)
      bar.querySelector('[data-chrome-action="maximize"]').focus();
      await tick();
      await setZoom(0.32);
      out.maxToTight = {
        density: item.dataset.chromeDensity,
        active: nameOf(document.activeElement),
        activeDrawn: Boolean(document.activeElement?.checkVisibility?.()),
        stops: drawnStops(bar),
      };

      // tight -> narrow (420 * 0.25 = 105px -> narrow: focus on close -> grip)
      await setZoom(0.25);
      out.closeToNarrow = {
        density: item.dataset.chromeDensity,
        narrow: item.dataset.narrow,
        active: nameOf(document.activeElement),
        activeDrawn: Boolean(document.activeElement?.checkVisibility?.()),
      };

      // zoom 1 -> minimize focused -> zoom 0.4 (compact) -> nearest drawn is close
      await setZoom(1);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      minBtn.focus();
      await tick();
      await setZoom(0.4);
      out.minToCompact = {
        density: item.dataset.chromeDensity,
        active: nameOf(document.activeElement),
        stops: drawnStops(bar),
      };

      // zoom 1 -> board-menu focused -> zoom 0.32 (tight) -> close
      await setZoom(1);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      boardMenu.focus();
      await tick();
      await setZoom(0.32);
      out.boardMenuToTight = {
        density: item.dataset.chromeDensity,
        active: nameOf(document.activeElement),
        stops: drawnStops(bar),
      };

      // Guard 1: focus on outside input stays on outside input across zoom 1 -> 0.4
      await setZoom(1);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      outsideInput.focus();
      await tick();
      await setZoom(0.4);
      out.outsideGuard = nameOf(document.activeElement);

      // Guard 2: explicit blur on pin before zoom 1 -> 0.4 stays on BODY
      await setZoom(1);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      pin.focus();
      await tick();
      pin.blur();
      await tick();
      await setZoom(0.4);
      out.blurGuard = nameOf(document.activeElement);

      // Guard 3: pointer interaction before zoom 1 -> 0.4 does not move focus
      await setZoom(1);
      window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      window.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      pin.focus();
      await tick();
      await setZoom(0.4);
      out.pointerGuard = nameOf(document.activeElement);
    }

    a11y.destroy();
    ctrl.destroy();
    viewport.remove();
    outsideInput.remove();
    return out;
  };

  const withFix = await runScenario(a11yMod, true);
  const withoutFix = await runScenario(noKeepMod, false);
  return { withFix, withoutFix };
})()`;

test('A11YFOCUSKEEP-5. Headless Gecko: real CSS compact/tight/narrow retains keyboard focus in the same bar, guards outside/blur/pointer, and fails when keepBarFocus is removed', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-a11yfocuskeep-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);
  const { withFix, withoutFix } = await gecko.eval(
    geckoPageScript({ cssText: surfaceCss, layerUrl: chromeLayerUrl, a11yModuleUrl: a11yUrl, withoutKeepUrl: a11yWithoutKeepUrl }),
  );

  // Positive assertions
  assert.deepEqual(withFix.pinToCompact, {
    density: 'compact',
    pinDrawn: false,
    active: 'maximize',
    activeDrawn: true,
    stops: ['maximize'],
  }, `pin -> compact should move focus to maximize (${JSON.stringify(withFix.pinToCompact)})`);
  assert.equal(withFix.arrowAfterCompact, 'close', 'ArrowRight from maximize moves to close');
  assert.deepEqual(withFix.maxToTight, {
    density: 'tight',
    active: 'close',
    activeDrawn: true,
    stops: ['close'],
  }, `maximize -> tight should move focus to close (${JSON.stringify(withFix.maxToTight)})`);
  assert.deepEqual(withFix.closeToNarrow, {
    density: 'narrow',
    narrow: '1',
    active: 'grip',
    activeDrawn: true,
  }, `close -> narrow should fall back to grip in same bar (${JSON.stringify(withFix.closeToNarrow)})`);
  assert.deepEqual(withFix.minToCompact, {
    density: 'compact',
    active: 'close',
    stops: ['close'],
  }, `minimize -> compact should move focus to nearest drawn close (${JSON.stringify(withFix.minToCompact)})`);
  assert.deepEqual(withFix.boardMenuToTight, {
    density: 'tight',
    active: 'close',
    stops: ['close'],
  }, `board-menu -> tight should move focus to close (${JSON.stringify(withFix.boardMenuToTight)})`);

  // Guards
  assert.equal(withFix.outsideGuard, 'outside-input', 'outside focus untouched');
  assert.equal(withFix.blurGuard, 'BODY', 'explicit blur untouched');
  assert.equal(withFix.pointerGuard, 'BODY', 'pointer user untouched');

  // Negative control in real Headless Gecko
  assert.equal(withoutFix.pinToCompact.density, 'compact');
  assert.equal(withoutFix.pinToCompact.pinDrawn, false);
  assert.equal(withoutFix.pinToCompact.active, 'BODY', `negative control: without keepBarFocus, Gecko drops focus to BODY (${JSON.stringify(withoutFix.pinToCompact)})`);
});
