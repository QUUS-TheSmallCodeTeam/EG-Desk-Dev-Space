// 임시 이름 (Lane MEMODRAG): 회귀 시험 — 메모 카드 크롬 드래그 취소 경로(_memoDragging 정리, 위치 동기화 복구, 정상 놓기 불변)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Memo from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS_PATH = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const surfaceSource = fs.readFileSync(SURFACE_JS_PATH, 'utf8');

function extractSurfaceFunction(name) {
  const start = surfaceSource.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, `surface function ${name} must exist`);
  const end = surfaceSource.indexOf('\n  }', start);
  assert.ok(end > start, `surface function ${name} must have a complete body`);
  return surfaceSource.slice(start, end + 4);
}

function createFakeDom() {
  class MiniClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...names) { for (const n of names) if (n) this._set.add(n); }
    remove(...names) { for (const n of names) this._set.delete(n); }
    contains(name) { return this._set.has(name); }
    toggle(name, force) {
      const next = force === undefined ? !this._set.has(name) : Boolean(force);
      if (next) this._set.add(name); else this._set.delete(name);
      return next;
    }
    toString() { return [...this._set].join(' '); }
  }

  class MiniElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.localName = this.tagName.toLowerCase();
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attrs = new Map();
      this.dataset = {};
      this.style = {
        setProperty: (k, v) => { this.style[k] = v; },
        removeProperty: (k) => { delete this.style[k]; },
      };
      this.classList = new MiniClassList(this);
      this.listeners = new Map();
      this.hidden = false;
      this.value = '';
      this.textContent = '';
      this.disabled = false;
      this._rect = null;
    }
    get id() { return this.attrs.get('id') || ''; }
    set id(v) { this.attrs.set('id', String(v || '')); }
    get className() { return this.classList.toString(); }
    set className(v) { this.classList._syncFromString(v); }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get offsetLeft() { return Number.parseFloat(this.style.left) || 0; }
    get offsetTop() { return Number.parseFloat(this.style.top) || 0; }
    get offsetWidth() { return Number.parseFloat(this.style.width) || 240; }
    get offsetHeight() { return Number.parseFloat(this.style.height) || 160; }
    get clientWidth() { return this.offsetWidth; }
    get clientHeight() { return this.offsetHeight; }
    setAttribute(k, v) {
      const sv = String(v);
      this.attrs.set(k, sv);
      if (k === 'class') this.className = sv;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = sv;
      }
    }
    getAttribute(k) {
      if (k === 'class') return this.className;
      if (this.attrs.has(k)) return this.attrs.get(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (camel in this.dataset) return String(this.dataset[camel]);
      }
      return null;
    }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        delete this.dataset[camel];
      }
    }
    hasAttribute(k) { return this.getAttribute(k) !== null; }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.children.indexOf(ref);
      child.parentNode = this;
      if (idx < 0) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) c.parentNode = null;
      this.children = [];
      for (const n of nodes) if (n && typeof n === 'object') this.appendChild(n);
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    matches(sel) {
      return String(sel || '').split(',').some((part) => {
        const s = part.trim().replace(/^:scope\s*>\s*/, '');
        if (!s) return false;
        if (s.startsWith('#')) return this.id === s.slice(1);
        if (s.startsWith('.')) return this.classList.contains(s.slice(1));
        const attrEq = s.match(/^\[([^=\]]+)="([^"]*)"\]$/);
        if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
        const attrOnly = s.match(/^\[([^\]]+)\]$/);
        if (attrOnly) return this.hasAttribute(attrOnly[1]);
        const clsAttr = s.match(/^\.([^[\s]+)\[([^=\]]+)="([^"]*)"\]$/);
        if (clsAttr) return this.classList.contains(clsAttr[1]) && this.getAttribute(clsAttr[2]) === clsAttr[3];
        return this.localName === s.toLowerCase();
      });
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (typeof cur.matches === 'function' && cur.matches(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const directOnly = String(sel || '').trim().startsWith(':scope >');
      const walk = (node) => {
        for (const c of node.children) {
          if (c.matches(sel)) out.push(c);
          if (!directOnly) walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push({ fn, capture });
    }
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatch(type, init = {}) {
      const ev = {
        type,
        target: this,
        currentTarget: this,
        button: 0,
        isPrimary: true,
        clientX: 0,
        clientY: 0,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        stopImmediatePropagation() { this.propagationStopped = true; },
        ...init,
      };
      const chain = [];
      let cur = this;
      while (cur) { chain.push(cur); cur = cur.parentNode; }
      for (let i = chain.length - 1; i >= 0 && !ev.propagationStopped; i -= 1) {
        const node = chain[i];
        for (const h of [...(node.listeners.get(type) || [])]) {
          if (!h.capture) continue;
          ev.currentTarget = node;
          h.fn(ev);
          if (ev.propagationStopped) break;
        }
      }
      for (let i = 0; i < chain.length && !ev.propagationStopped; i += 1) {
        const node = chain[i];
        for (const h of [...(node.listeners.get(type) || [])]) {
          if (h.capture) continue;
          ev.currentTarget = node;
          h.fn(ev);
          if (ev.propagationStopped) break;
        }
      }
      return ev;
    }
    getBoundingClientRect() {
      if (this._rect) return { ...this._rect };
      const left = this.offsetLeft;
      const top = this.offsetTop;
      const width = this.offsetWidth;
      const height = this.offsetHeight;
      return { left, top, width, height, right: left + width, bottom: top + height };
    }
    focus() { this.ownerDocument.activeElement = this; }
    click() { this.dispatch('click'); }
  }

  const doc = {
    documentElement: null,
    activeElement: null,
    createElement(tag) { return new MiniElement(tag, doc); },
    createElementNS(_ns, tag) { return new MiniElement(tag, doc); },
    getElementById(id) {
      if (!this.documentElement) return null;
      const walk = (n) => {
        if (n.id === id) return n;
        for (const c of n.children) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(this.documentElement);
    },
    querySelectorAll(sel) { return this.documentElement ? this.documentElement.querySelectorAll(sel) : []; },
    querySelector(sel) { return this.documentElement ? this.documentElement.querySelector(sel) : null; },
  };
  doc.documentElement = new MiniElement('html', doc);
  doc.documentElement.classList.add('egd-design-virtual');

  const winListeners = new Map();
  let rafSeq = 0;
  const rafQueue = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    document: doc,
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push({ fn, capture });
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchWindow(type, init = {}) {
      const ev = {
        type,
        target: init.target || doc.documentElement,
        button: 0,
        isPrimary: true,
        clientX: 0,
        clientY: 0,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        stopImmediatePropagation() {},
        ...init,
      };
      const list = [...(winListeners.get(type) || [])];
      for (const h of list) if (h.capture) h.fn(ev);
      for (const h of list) if (!h.capture) h.fn(ev);
      return ev;
    },
    requestAnimationFrame(fn) {
      const id = ++rafSeq;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { rafQueue.delete(id); },
    flushRaf() {
      const pending = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, fn] of pending) fn();
    },
    setTimeout(fn) { return fn; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {},
    getComputedStyle(node) {
      return {
        display: node.style.display || 'block',
        visibility: node.style.visibility || 'visible',
        width: `${node.offsetWidth}px`,
        height: `${node.offsetHeight}px`,
        left: `${node.offsetLeft}px`,
        top: `${node.offsetTop}px`,
        zIndex: node.style.zIndex || '1',
      };
    },
  };

  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport._rect = { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  doc.documentElement.appendChild(viewport);

  return { doc, win, viewport, layer };
}

function makeElHelper(doc) {
  return function el(tag, attrs = {}, ...children) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null) continue;
      if (k === 'class') node.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
      } else if (k === 'hidden') node.hidden = Boolean(v);
      else if (k === 'disabled') node.disabled = Boolean(v);
      else if (k.startsWith('on') && typeof v === 'function') node[k] = v;
      else node.setAttribute(k, String(v));
    }
    for (const child of children) {
      if (typeof child === 'string') node.textContent += child;
      else if (child && typeof child === 'object') node.appendChild(child);
    }
    return node;
  };
}

function mountMemoAndObserver({ doc, win, layer, chromeLayerEnabled = true }) {
  const el = makeElHelper(doc);
  const repinCalls = [];
  const syncPosCalls = [];
  const cleanups = [];
  let observedCallback = null;
  const observerFrames = [];

  const anchorCard = doc.createElement('div');
  anchorCard.id = 'egd-anchor-card-1';
  anchorCard.className = 'egd-canvas-card egd-desk-window egd-chat-card';
  anchorCard.dataset.deskWindowKind = 'chat';
  anchorCard.style.left = '100px';
  anchorCard.style.top = '100px';
  anchorCard.style.width = '400px';
  anchorCard.style.height = '300px';
  layer.appendChild(anchorCard);

  const anchorCandidates = () => [{
    id: anchorCard.id,
    label: 'Anchor',
    rect: { x: anchorCard.offsetLeft, y: anchorCard.offsetTop, width: anchorCard.offsetWidth, height: anchorCard.offsetHeight },
  }];

  const memoRoots = [];
  const scope = {
    document: doc,
    window: win,
    el,
    MemoState: Memo,
    cardChromeLayerOn: () => chromeLayerEnabled,
    state: { codex: {}, boards: { projections: {} } },
    memoCards: () => memoRoots.filter((r) => r.isConnected && r._memoRecord),
    memoAnchorCandidates: anchorCandidates,
    ensureMemoAnchorObserver: null,
    syncMemoCardFrame() {},
    renderMemoCard() {},
    syncMemoCardPosition(root) {
      syncPosCalls.push({ id: root.id, memoDragging: Boolean(root._memoDragging) });
      const pos = Memo.memoPosition(root._memoRecord, anchorCandidates());
      if (pos && root._memoRecord.anchor.kind === 'card') {
        root.style.left = `${Math.round(pos.x)}px`;
        root.style.top = `${Math.round(pos.y)}px`;
      }
    },
    syncMemoLinkUi() {},
    syncMemoTether() {},
    repinMemoCard(root) {
      repinCalls.push({ id: root.id, left: root.offsetLeft, top: root.offsetTop });
      root._memoRecord = Memo.moveMemo(root._memoRecord, { x: root.offsetLeft, y: root.offsetTop }, anchorCandidates());
    },
    updateMemoRecord(root, next) { root._memoRecord = next; },
    markAgendaDirty() {},
    codexAgentProfileChoices: () => [],
    MutationObserver: class {
      constructor(cb) { observedCallback = cb; }
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame(cb) { observerFrames.push(cb); return observerFrames.length; },
    spawnDeskWindowShell(options) {
      const root = doc.createElement('div');
      root.id = options.id;
      root.className = `egd-canvas-card egd-desk-window ${options.className || ''}`.trim();
      root.dataset.deskWindowKind = options.kind || 'memo';
      Object.assign(root.style, options.style || {});
      const header = doc.createElement('div');
      header.className = 'egd-card-header';
      const topbar = doc.createElement('div');
      const identity = doc.createElement('div');
      const actions = doc.createElement('div');
      const toolbar = doc.createElement('div');
      const content = doc.createElement('div');
      topbar.appendChild(identity);
      topbar.appendChild(actions);
      header.appendChild(topbar);
      header.appendChild(toolbar);
      root.appendChild(header);
      root.appendChild(content);
      layer.appendChild(root);

      // Mirrors spawnDeskWindowShell's cancelWindowDrag hook extracted from surfaceSource
      const shellBody = extractSurfaceFunction('spawnDeskWindowShell');
      const hasCancelHook = shellBody.includes('root._egdOnChromeDragCancel?.()');
      let drag = null;
      let resize = null;
      const cancelWindowDrag = () => {
        drag = null;
        resize = null;
        if (hasCancelHook) { try { root._egdOnChromeDragCancel?.(); } catch {} }
      };
      root._egdCancelDrag = cancelWindowDrag;
      win.addEventListener('blur', cancelWindowDrag);
      cleanups.push(() => win.removeEventListener('blur', cancelWindowDrag));

      return {
        root,
        slots: { header, topbar, identity, actions, toolbar, content },
        resizeHits: [],
        registerCleanup(fn) { cleanups.push(fn); },
      };
    },
  };

  const fnEnsure = Function(
    ...Object.keys(scope),
    `let memoAnchorObserver = null;\n${extractSurfaceFunction('ensureMemoAnchorObserver')}\nreturn ensureMemoAnchorObserver;`,
  )(...Object.values(scope));
  scope.ensureMemoAnchorObserver = fnEnsure;

  const fnSpawnMemo = Function(
    ...Object.keys(scope),
    `let cardSeq = 0;\nlet cardZ = 10;\nlet memoRelink = null;\n${extractSurfaceFunction('bindMemoTextHistory')}\n${extractSurfaceFunction('bindMemoSaveFeedback')}\n${extractSurfaceFunction('spawnMemoCard')}\nreturn spawnMemoCard;`,
  )(...Object.values(scope));

  const memoRoot = fnSpawnMemo({
    point: { x: 524, y: 120 },
    target: anchorCandidates()[0],
    text: '테스트 메모',
  });
  memoRoots.push(memoRoot);

  const flushAnchorObserverForAnchorMove = () => {
    assert.ok(observedCallback, 'ensureMemoAnchorObserver must register MutationObserver');
    observedCallback([{ type: 'attributes', attributeName: 'style', target: anchorCard }]);
    while (observerFrames.length) observerFrames.shift()();
  };

  return {
    anchorCard,
    memoRoot,
    repinCalls,
    syncPosCalls,
    flushAnchorObserverForAnchorMove,
    runCleanups: () => { for (const fn of cleanups) fn(); },
  };
}

test('negative control (inline baseline snippet): pre-fix cancel path leaks _memoDragging, blocks syncMemoCardPosition, and triggers stale repin on later mouseup', () => {
  // Inline baseline snippet representing pre-MEMODRAG behavior (no git show)
  const root = { offsetLeft: 524, offsetTop: 120, isConnected: true };
  let dragFrom = null;
  let repinCount = 0;
  let activeDrag = { card: root };
  const baselineCancelWindowDrag = () => {};
  const baselineOnDrop = () => {
    if (!dragFrom) return;
    const moved = root.offsetLeft !== dragFrom.left || root.offsetTop !== dragFrom.top;
    dragFrom = null;
    delete root._memoDragging;
    if (moved) repinCount += 1;
  };
  root._egdOnChromeDragStart = () => { dragFrom = { left: root.offsetLeft, top: root.offsetTop }; root._memoDragging = true; };
  root._egdOnChromeDragEnd = baselineOnDrop;
  root._egdCancelDrag = () => {
    if (activeDrag && activeDrag.card === root) activeDrag = null;
    baselineCancelWindowDrag();
  };

  // Start chrome drag and move card
  root._egdLayerChromeDragActive = true;
  root._egdOnChromeDragStart();
  root.offsetLeft = 600;
  root.offsetTop = 180;

  // Cancel path invokes _egdCancelDrag() without mouseup
  root._egdCancelDrag();

  // Baseline fails to clear _memoDragging and _egdLayerChromeDragActive
  assert.equal(root._memoDragging, true, 'baseline leaks _memoDragging=true after cancel');
  assert.equal(root._egdLayerChromeDragActive, true, 'baseline leaks _egdLayerChromeDragActive=true after cancel');
  let synced = false;
  if (!root._memoDragging) synced = true;
  assert.equal(synced, false, 'baseline skips syncMemoCardPosition while _memoDragging is leaked');

  // Later unrelated mouseup fires stale onDrop and erroneously repins
  baselineOnDrop();
  assert.equal(repinCount, 1, 'baseline erroneously triggers repinMemoCard on a later unrelated mouseup');
});

test('MEMODRAG chrome cancel (_egdCancelDrag / pointercancel / Esc shapeRide): clears _memoDragging & chrome flag, unblocks position sync, and keeps subsequent drag + drop working', () => {
  const { doc, win, viewport, layer } = createFakeDom();
  const { anchorCard, memoRoot, repinCalls, syncPosCalls, flushAnchorObserverForAnchorMove, runCleanups } = mountMemoAndObserver({
    doc, win, layer, chromeLayerEnabled: true,
  });
  const dirtyReasons = [];
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state: { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: null, cardFullscreen: null },
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    markAgendaDirty: (reason) => dirtyReasons.push(reason),
  });
  ctrl.syncNow();

  const item = ctrl.getItemForCard(memoRoot.id);
  assert.ok(item, 'memo card gets Layer 2 chrome item');
  const grip = item.querySelector('.egd-card-chrome-grip');
  assert.ok(grip, 'memo chrome grip exists');

  // 1. Start chrome drag and move memo
  grip.dispatch('mousedown', { button: 0, clientX: 540, clientY: 100 });
  win.dispatchWindow('mousemove', { clientX: 620, clientY: 160 });
  assert.equal(memoRoot._memoDragging, true, '_memoDragging is true during chrome drag');
  assert.equal(memoRoot._egdLayerChromeDragActive, true, '_egdLayerChromeDragActive is true during chrome drag');

  // 2. Cancel via _egdCancelDrag() (called by pointercancel, shapeRide Esc, snap-commit)
  memoRoot._egdCancelDrag();
  assert.equal(Boolean(memoRoot._memoDragging), false, '_memoDragging cleared to 0/false immediately on cancel');
  assert.equal('_memoDragging' in memoRoot, false, '_memoDragging property deleted on cancel');
  assert.equal(Boolean(memoRoot._egdLayerChromeDragActive), false, '_egdLayerChromeDragActive cleared on cancel');
  assert.equal(repinCalls.length, 0, 'cancel does not trigger repinMemoCard');

  // 3. A later unrelated mouseup must NOT fire stale repinMemoCard
  win.dispatchWindow('mouseup', { button: 0, clientX: 620, clientY: 160 });
  assert.equal(repinCalls.length, 0, 'unrelated mouseup after cancel does not repin');

  // 4. Moving anchor card immediately resumes syncMemoCardPosition
  syncPosCalls.length = 0;
  anchorCard.style.left = '220px';
  anchorCard.style.top = '140px';
  flushAnchorObserverForAnchorMove();
  assert.equal(syncPosCalls.length, 1, 'syncMemoCardPosition runs after cancel when anchor moves');
  assert.equal(memoRoot.style.left, '644px', 'memo left follows anchor (+120px)');
  assert.equal(memoRoot.style.top, '160px', 'memo top follows anchor (+40px)');

  // 5. Subsequent drag + normal drop works identically to baseline
  grip.dispatch('mousedown', { button: 0, clientX: 660, clientY: 140 });
  assert.equal(memoRoot._memoDragging, true, 'next drag sets _memoDragging again');
  win.dispatchWindow('mousemove', { clientX: 700, clientY: 190 });
  win.dispatchWindow('mouseup', { button: 0, clientX: 700, clientY: 190 });
  assert.equal('_memoDragging' in memoRoot, false, 'normal drop deletes _memoDragging');
  assert.equal(Boolean(memoRoot._egdLayerChromeDragActive), false, 'normal drop clears _egdLayerChromeDragActive');
  assert.equal(repinCalls.length, 1, 'normal drop calls repinMemoCard once');
  assert.deepEqual(dirtyReasons, ['move-card'], 'normal drop marks agenda dirty once');

  // 6. Anchor sync continues working after normal drop
  syncPosCalls.length = 0;
  anchorCard.style.left = '260px';
  flushAnchorObserverForAnchorMove();
  assert.equal(syncPosCalls.length, 1, 'position sync continues working after normal drop');

  ctrl.destroy();
  runCleanups();
});

test('MEMODRAG end-to-end with real installCardDragSnapAndEdgePan: pointercancel and snap-commit clean up _memoDragging', () => {
  const { doc, win, viewport, layer } = createFakeDom();
  const { anchorCard, memoRoot, repinCalls, syncPosCalls, flushAnchorObserverForAnchorMove, runCleanups } = mountMemoAndObserver({
    doc, win, layer, chromeLayerEnabled: true,
  });

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state: { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: null, cardFullscreen: null },
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
  });
  ctrl.syncNow();

  let focusCalls = 0;
  const dragSnapScope = {
    window: win,
    document: doc,
    state: { pan: { x: 0, y: 0 }, zoom: 1, sideDock: null, entityFrames: null, agentCameraFollow: null, canvasGroups: [] },
    DragSnap: {
      DRAG_SNAP_DEFAULT_SIDE_DOCK_WIDTH: 360,
      createDragSnapPreviewController: () => ({
        show() {}, hide() {}, isVisible: () => false, getCurrent: () => null, destroy() {},
      }),
      resolveDragSnapZone: ({ clientY }) => (clientY <= 12 ? { zone: 'focus' } : null),
    },
    EdgePan: {
      createEdgePanLoop: () => ({ start() {}, stop() {}, isRunning: () => false }),
      computeEdgePanVelocity: () => null,
    },
    CanvasLayout: { expandCanvasGroupSelection: (_g, ids) => ids },
    EntityFrames: null,
    cardChromeLayerOn: () => true,
    cardChromeLayerModule: CardChromeLayer,
    isCardFullscreen: () => false,
    persistentEntityGeometry: (card) => ({ x: card.offsetLeft, y: card.offsetTop, width: card.offsetWidth, height: card.offsetHeight }),
    applyPersistentEntityGeometry: (card, g) => {
      if (Number.isFinite(g?.x)) card.style.left = `${g.x}px`;
      if (Number.isFinite(g?.y)) card.style.top = `${g.y}px`;
    },
    enterCardFocusView: () => { focusCalls += 1; },
    pinCardToSideDock: () => {},
    scheduleSpatialBriefCardEdgesRefresh: () => {},
    cardLabelForViewportRail: () => '메모',
    spawnCodexChatCard: () => null,
    focusCanvasCard: () => {},
    findSurfaceChatDropTarget: () => null,
  };
  const installDragSnap = Function(
    ...Object.keys(dragSnapScope),
    `let cardDragSnapRuntime = null;\n${extractSurfaceFunction('installCardDragSnapAndEdgePan')}\nreturn installCardDragSnapAndEdgePan;`,
  )(...Object.values(dragSnapScope));
  const dragSnapRt = installDragSnap(viewport, layer);

  const item = ctrl.getItemForCard(memoRoot.id);
  const grip = item.querySelector('.egd-card-chrome-grip');

  // Path 1: pointercancel on window
  win.dispatchWindow('pointerdown', { target: grip, button: 0, isPrimary: true, clientX: 540, clientY: 100 });
  grip.dispatch('mousedown', { button: 0, clientX: 540, clientY: 100 });
  win.dispatchWindow('pointermove', { target: grip, button: 0, isPrimary: true, clientX: 600, clientY: 150 });
  win.dispatchWindow('mousemove', { clientX: 600, clientY: 150 });
  assert.equal(memoRoot._memoDragging, true);
  assert.equal(memoRoot._egdLayerChromeDragActive, true);

  win.dispatchWindow('pointercancel', { target: grip, button: 0, isPrimary: true, clientX: 600, clientY: 150 });
  assert.equal('_memoDragging' in memoRoot, false, 'pointercancel cleans _memoDragging');
  assert.equal(Boolean(memoRoot._egdLayerChromeDragActive), false, 'pointercancel cleans _egdLayerChromeDragActive');
  assert.equal(repinCalls.length, 0, 'pointercancel does not call repinMemoCard');

  syncPosCalls.length = 0;
  anchorCard.style.left = '150px';
  flushAnchorObserverForAnchorMove();
  assert.equal(syncPosCalls.length, 1, 'anchor position sync runs after pointercancel');

  // Path 2: snap-to-focus commit via pointerup (followed by mouseup)
  win.dispatchWindow('pointerdown', { target: grip, button: 0, isPrimary: true, clientX: 540, clientY: 100 });
  grip.dispatch('mousedown', { button: 0, clientX: 540, clientY: 100 });
  win.dispatchWindow('pointermove', { target: grip, button: 0, isPrimary: true, clientX: 540, clientY: 5 });
  win.dispatchWindow('mousemove', { clientX: 540, clientY: 5 });
  assert.equal(memoRoot._memoDragging, true);
  win.dispatchWindow('pointerup', { target: grip, button: 0, isPrimary: true, clientX: 540, clientY: 5 });
  assert.equal(focusCalls, 1, 'snap zone entered focus view');
  assert.equal('_memoDragging' in memoRoot, false, 'snap-commit clears _memoDragging even before mouseup');
  assert.equal(Boolean(memoRoot._egdLayerChromeDragActive), false, 'snap-commit clears _egdLayerChromeDragActive');
  win.dispatchWindow('mouseup', { button: 0, clientX: 540, clientY: 5 });
  assert.equal(repinCalls.length, 0, 'following mouseup after snap-commit does not spuriously repin memo');

  dragSnapRt.destroy();
  ctrl.destroy();
  runCleanups();
});

test('MEMODRAG blur paths: legacy header drag blur clears _memoDragging, and Layer 2 chrome blur keeps existing behavior', () => {
  // 1. Legacy header drag (cardChromeLayerOn() === false) + window blur
  {
    const { doc, win, layer } = createFakeDom();
    const { anchorCard, memoRoot, repinCalls, syncPosCalls, flushAnchorObserverForAnchorMove, runCleanups } = mountMemoAndObserver({
      doc, win, layer, chromeLayerEnabled: false,
    });
    const header = memoRoot.querySelector('.egd-card-header');
    header.dispatch('mousedown', { button: 0, clientX: 540, clientY: 130 });
    assert.equal(memoRoot._memoDragging, true, 'legacy header mousedown sets _memoDragging');

    memoRoot.style.left = '600px';
    win.dispatchWindow('blur');
    assert.equal('_memoDragging' in memoRoot, false, 'window blur clears _memoDragging via cancelWindowDrag');
    assert.equal(repinCalls.length, 0, 'legacy blur cancels without repinning');

    win.dispatchWindow('mouseup', { button: 0 });
    assert.equal(repinCalls.length, 0, 'later mouseup after legacy blur does not repin');

    syncPosCalls.length = 0;
    anchorCard.style.left = '180px';
    flushAnchorObserverForAnchorMove();
    assert.equal(syncPosCalls.length, 1, 'position sync works after legacy blur');
    runCleanups();
  }

  // 2. Layer 2 chrome drag + window blur (real boot order: CardChromeLayer created at boot BEFORE spawnMemoCard)
  {
    const { doc, win, viewport, layer } = createFakeDom();
    const ctrl = CardChromeLayer.createCardChromeLayerController({
      window: win,
      document: doc,
      viewport,
      layer,
      state: { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: null, cardFullscreen: null },
      getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    });
    const { memoRoot, repinCalls, runCleanups } = mountMemoAndObserver({
      doc, win, layer, chromeLayerEnabled: true,
    });
    ctrl.syncNow();
    const grip = ctrl.getItemForCard(memoRoot.id).querySelector('.egd-card-chrome-grip');
    grip.dispatch('mousedown', { button: 0, clientX: 540, clientY: 100 });
    win.dispatchWindow('mousemove', { clientX: 600, clientY: 140 });
    assert.equal(memoRoot._memoDragging, true);

    win.dispatchWindow('blur');
    assert.equal('_memoDragging' in memoRoot, false, 'chrome blur leaves _memoDragging cleared');
    assert.equal(Boolean(memoRoot._egdLayerChromeDragActive), false, 'chrome blur leaves _egdLayerChromeDragActive cleared');
    assert.equal(repinCalls.length, 1, 'chrome blur preserves existing save behavior when CardChromeLayer blur runs first');

    ctrl.destroy();
    runCleanups();
  }
});

test('MEMODRAG normal drop invariance, stationary click, cleanup mid-drag, and repeated cancel without initial _egdCancelDrag', () => {
  // 1. Stationary click does not repin, and cleanup mid-drag clears _memoDragging
  {
    const { doc, win, viewport, layer } = createFakeDom();
    const { memoRoot, repinCalls, runCleanups } = mountMemoAndObserver({
      doc, win, layer, chromeLayerEnabled: true,
    });
    const ctrl = CardChromeLayer.createCardChromeLayerController({
      window: win,
      document: doc,
      viewport,
      layer,
      state: { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: null, cardFullscreen: null },
      getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    });
    ctrl.syncNow();
    const grip = ctrl.getItemForCard(memoRoot.id).querySelector('.egd-card-chrome-grip');

    // Stationary click (no movement)
    grip.dispatch('mousedown', { button: 0, clientX: 540, clientY: 100 });
    assert.equal(memoRoot._memoDragging, true);
    win.dispatchWindow('mouseup', { button: 0, clientX: 540, clientY: 100 });
    assert.equal('_memoDragging' in memoRoot, false);
    assert.equal(repinCalls.length, 0, 'stationary click does not call repinMemoCard');

    // Cleanup while dragging
    grip.dispatch('mousedown', { button: 0, clientX: 540, clientY: 100 });
    assert.equal(memoRoot._memoDragging, true);
    runCleanups();
    assert.equal('_memoDragging' in memoRoot, false, 'shell cleanup clears _memoDragging if closed mid-drag');
    ctrl.destroy();
  }

  // 2. Repeated chrome drag + cancel on a card with no initial _egdCancelDrag does not recurse infinitely
  {
    const { doc, win, viewport, layer } = createFakeDom();
    const card = doc.createElement('div');
    card.id = 'bare-memo-card';
    card.className = 'egd-canvas-card egd-desk-window egd-memo-card';
    card.dataset.deskWindowKind = 'memo';
    card.style.left = '100px';
    card.style.top = '100px';
    card.style.width = '240px';
    card.style.height = '160px';
    const header = doc.createElement('div');
    header.className = 'egd-card-header';
    card.appendChild(header);
    let cancelCount = 0;
    card._egdOnChromeDragStart = () => { card._memoDragging = true; };
    card._egdOnChromeDragCancel = () => { cancelCount += 1; delete card._memoDragging; };
    layer.appendChild(card);

    const ctrl = CardChromeLayer.createCardChromeLayerController({
      window: win,
      document: doc,
      viewport,
      layer,
      state: { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: null, cardFullscreen: null },
      getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    });
    ctrl.syncNow();
    const grip = ctrl.getItemForCard(card.id).querySelector('.egd-card-chrome-grip');

    for (let i = 1; i <= 3; i += 1) {
      grip.dispatch('mousedown', { button: 0, clientX: 120, clientY: 90 });
      assert.equal(card._memoDragging, true);
      assert.equal(card._egdLayerChromeDragActive, true);
      card._egdCancelDrag();
      assert.equal('_memoDragging' in card, false);
      assert.equal(Boolean(card._egdLayerChromeDragActive), false);
      assert.equal(cancelCount, i);
    }
    ctrl.destroy();
  }

  // 3. Guardrail: surface JS keeps exact 3 ._egdCancelDrag = declarations
  const cancelDragDecls = surfaceSource.match(/\._egdCancelDrag\s*=/g) || [];
  assert.equal(cancelDragDecls.length, 3, 'all 3 card drag loops keep _egdCancelDrag declaration count = 3');
});
