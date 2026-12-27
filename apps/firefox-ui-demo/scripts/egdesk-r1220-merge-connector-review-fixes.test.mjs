import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCardChromeLayerController } from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import { createCanvasConnectorController, createCanvasConnectorStore } from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const SURFACE_JS = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const SURFACE_CSS = fs.readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');

function makeDomDoc() {
  let active = null;
  const isHiddenTree = (node) => {
    let cur = node;
    while (cur) {
      if (cur.hidden === true) return true;
      cur = cur.parentNode || null;
    }
    return false;
  };
  const docRef = {
    get activeElement() { return active; },
    set activeElement(v) { active = v; },
    body: null,
    documentElement: null,
    _byId: new Map(),
    getElementById(id) { return this._byId.get(id) || null; },
    createElement(tag) { return new FakeEl(tag); },
    createElementNS(_ns, tag) { return new FakeEl(tag); },
    querySelectorAll(sel) { return this.documentElement ? this.documentElement.querySelectorAll(sel) : []; },
    querySelector(sel) { return this.documentElement ? this.documentElement.querySelector(sel) : null; },
    addEventListener() {},
    removeEventListener() {},
  };
  class FakeEl {
    constructor(tag = 'div', id = '') {
      this.tagName = String(tag).toUpperCase();
      this.id = id;
      this.className = '';
      this.style = {
        setProperty(k, v) { this[k] = String(v); },
        getPropertyValue(k) { return this[k] || ''; },
        removeProperty(k) { delete this[k]; },
      };
      this.dataset = {};
      this.attrs = new Map();
      this.children = [];
      this.parentNode = null;
      this.hidden = false;
      this.isConnected = true;
      this._rect = { left: 0, top: 0, width: 200, height: 120, right: 200, bottom: 120 };
      this._listeners = new Map();
      if (id) docRef._byId.set(id, this);
    }
    get parentElement() { return this.parentNode; }
    get ownerDocument() { return docRef; }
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
    get classList() {
      const self = this;
      return {
        add(...ns) {
          const s = new Set(String(self.className || '').split(/\s+/).filter(Boolean));
          for (const n of ns) s.add(n);
          self.className = [...s].join(' ');
        },
        remove(...ns) {
          const s = new Set(String(self.className || '').split(/\s+/).filter(Boolean));
          for (const n of ns) s.delete(n);
          self.className = [...s].join(' ');
        },
        contains(n) { return String(self.className || '').split(/\s+/).includes(n); },
        toggle(n, force) {
          const has = this.contains(n);
          const next = force === undefined ? !has : Boolean(force);
          if (next) this.add(n); else this.remove(n);
          return next;
        },
      };
    }
    setAttribute(k, v) {
      const val = String(v);
      this.attrs.set(k, val);
      if (k === 'id') { this.id = val; docRef._byId.set(val, this); }
      if (k === 'class') this.className = val;
      if (k === 'hidden') this.hidden = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
        this.dataset[camel] = val;
      }
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k === 'hidden') this.hidden = false;
    }
    hasAttribute(k) { return this.attrs.has(k); }
    getAttributeNames() { return [...this.attrs.keys()]; }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      // Browser behavior: moving a focused node while its old or new tree is hidden drops focus to body
      if (active && (active === child || child.contains(active))) {
        active = docRef.body;
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      if (active && (active === child || child.contains(active))) {
        active = docRef.body;
      }
      child.parentNode = this;
      const ri = ref ? this.children.indexOf(ref) : -1;
      if (ri >= 0) this.children.splice(ri, 0, child);
      else this.children.push(child);
      return child;
    }
    remove() {
      if (active && (active === this || this.contains(active))) active = docRef.body;
      if (this.parentNode) {
        const i = this.parentNode.children.indexOf(this);
        if (i >= 0) this.parentNode.children.splice(i, 1);
        this.parentNode = null;
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode || null;
      }
      return false;
    }
    matches(sel) {
      return sel.split(',').some((part) => {
        const s = part.trim().replace(/^:scope\s*>\s*/, '').replace(/^>\s*/, '');
        if (!s) return false;
        const m = s.match(/^[a-z0-9-]*/i);
        const tag = m ? m[0] : '';
        if (tag && this.tagName.toLowerCase() !== tag.toLowerCase()) return false;
        for (const cm of s.matchAll(/\.([a-z0-9_-]+)/gi)) {
          if (!this.classList.contains(cm[1])) return false;
        }
        for (const im of s.matchAll(/#([a-z0-9_-]+)/gi)) {
          if (this.id !== im[1]) return false;
        }
        for (const am of s.matchAll(/\[([a-z0-9_-]+)(?:="([^"]*)")?\]/gi)) {
          if (am[2] === undefined ? !this.hasAttribute(am[1]) : this.getAttribute(am[1]) !== am[2]) return false;
        }
        return Boolean(tag || s.includes('.') || s.includes('#') || s.includes('['));
      });
    }
    querySelector(sel) {
      for (const c of this.children) {
        if (c.matches(sel)) return c;
        const found = c.querySelector(sel);
        if (found) return found;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentNode || null;
      }
      return null;
    }
    getBoundingClientRect() { return { ...this._rect }; }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    focus() {
      // Match real Gecko: cannot focus a node inside a hidden subtree
      if (isHiddenTree(this)) return;
      active = this;
    }
  }
  docRef.body = new FakeEl('body');
  docRef.documentElement = new FakeEl('html');
  docRef.documentElement.appendChild(docRef.body);
  active = docRef.body;
  return { doc: docRef, FakeEl };
}

test('R1220 merge-connector 3A: minimized tile keeps focus when slot transitions from hidden to visible', () => {
  const { doc, FakeEl } = makeDomDoc();
  doc.documentElement.classList.add('egd-design-virtual');
  doc.documentElement.setAttribute('data-egd-card-chrome-layer', '1');
  doc.documentElement.setAttribute('data-egd-card-chrome-subbar', '1');
  const viewport = doc.body.appendChild(new FakeEl('div', 'egd-canvas-viewport'));
  const canvas = viewport.appendChild(new FakeEl('div', 'egd-canvas-layer'));
  const card = canvas.appendChild(new FakeEl('div', 'card-min-1'));
  card.className = 'egd-canvas-card egd-card-collapsed';
  card.style.left = '100px';
  card.style.top = '100px';
  card.style.width = '96px';
  card.style.height = '96px';
  const tile = card.appendChild(new FakeEl('div'));
  tile.className = 'egd-minimized-tile';
  const tileBtn = tile.appendChild(new FakeEl('button'));
  tileBtn.className = 'egd-minimized-tile-btn';

  let zoom = 0.25;
  const ctrl = createCardChromeLayerController({
    document: doc,
    window: {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      requestAnimationFrame: (fn) => { fn(); return 1; },
      cancelAnimationFrame() {},
      getComputedStyle: (el) => ({ display: el.hidden ? 'none' : 'block', visibility: 'visible', opacity: '1', zIndex: '1', pointerEvents: 'auto' }),
      addEventListener() {},
      removeEventListener() {},
    },
    viewport,
    layer: canvas,
    state: { activeEntityId: null },
    getCamera: () => ({ zoom, pan: { x: 0, y: 0 } }),
    initialEnabled: true,
    initialCardChromeSubbar: true,
  });

  // Step 1: low zoom 0.25 creates minimizedSlot with hidden=true
  ctrl.syncNow();
  assert.equal(tile.parentNode, card, 'at 0.25 minimized tile stays on card');

  // Step 2: focus the button inside the minimized tile, then raise zoom to 0.45 (slot unhides)
  tileBtn.focus();
  assert.equal(doc.activeElement, tileBtn, 'button focused before zoom rise');
  zoom = 0.45;
  ctrl.syncNow();

  assert.notEqual(tile.parentNode, card, 'at 0.45 minimized tile is reparented into slot');
  assert.equal(doc.activeElement, tileBtn, 'focus must be preserved after minimizedSlot unhides and reparents tile');
  ctrl.destroy();
});

test('R1220 merge-connector 3B: Option 1 CSS preserves ontology, chat, and memo subbar resize handle offsets', () => {
  const begin = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-R1220-CONNECTOR-BEGIN */');
  const end = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-R1220-CONNECTOR-END */');
  assert.ok(begin >= 0 && end > begin, 'connector CSS block exists');
  const block = SURFACE_CSS.slice(begin, end);

  const expectRule = (kind, handle, topVal) => {
    const escapedKind = kind.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(
      `#egd-card-chrome-layer \\.egd-card-chrome-item\\[data-card-kind="${escapedKind}"\\]\\[data-chrome-subbar="visible"\\] > \\.egd-card-chrome-resize-${handle}[^{]*\\{[^}]*\\btop:\\s*${topVal};`,
    );
    assert.match(block, re, `Option 1 ${kind} subbar resize-${handle} must have top: ${topVal}`);
  };

  expectRule('browser', 'n', '-40px');
  expectRule('browser', 'nw', '-42px');
  expectRule('ontology', 'n', '-30px');
  expectRule('ontology', 'w', '-18px');
  expectRule('ontology', 'nw', '-32px');
  expectRule('chat', 'n', '-48px');
  expectRule('chat', 'w', '-36px');
  expectRule('chat', 'nw', '-50px');
  expectRule('memo', 'n', '-36px');
  expectRule('memo', 'w', '-24px');
  expectRule('memo', 'nw', '-38px');
});

test('R1220 merge-connector 1A & D: outerEscaped preserves raw base midpoint and 0px top is not falsy', () => {
  const { doc, FakeEl } = makeDomDoc();
  doc.documentElement.setAttribute('data-egd-world-fixed-canvas', '1');
  const canvasLayer = doc.documentElement.appendChild(new FakeEl('div', 'egd-canvas-layer'));
  const store = createCanvasConnectorStore();
  const c1 = store.addConnector({ from: { kind: 'card', id: 'A' }, to: { kind: 'card', id: 'B' }, label: '긴전달물라벨테스트' });
  const rects = {
    A: { x: 100, y: 200, width: 220, height: 160 },
    B: { x: 350, y: 200, width: 220, height: 160 },
  };
  const ctrl = createCanvasConnectorController({
    document: doc,
    window: { addEventListener() {}, removeEventListener() {} },
    canvasLayer,
    store,
    getTargetRect: (_k, id) => rects[id],
    listTargets: () => Object.entries(rects).map(([id, rect]) => ({ kind: 'card', id, rect })),
    getZoom: () => 1,
  });

  ctrl.syncAll();
  const pill = canvasLayer.querySelector('.egd-desk-connector-pill');
  assert.ok(pill, 'pill rendered');
  assert.equal(pill._egdPillPlacement?.outerEscaped, true, 'narrow-gap connector uses outerEscaped');
  const savedMid = pill._egdPillBaseMidpoint;
  assert.ok(savedMid, 'saved base midpoint present');
  assert.equal(Math.round(savedMid.y), 280, `expected raw pre-bridge midpoint.y === 280, got ${savedMid.y}`);

  // Inline editor top when pillWrap.style.top is explicitly '0px' must be 18px (not resolvedPlacement.y + 18)
  const cid = pill.getAttribute('data-connector-id');
  const editForm = new FakeEl('form');
  editForm.className = 'egd-conn-inline-edit';
  editForm.setAttribute('data-connector-id', cid);
  const layerHost = canvasLayer.querySelector('.egd-canvas-connectors-layer') || canvasLayer.children[0] || canvasLayer;
  layerHost.appendChild(editForm);
  let pillTopOverride = '0px';
  Object.defineProperty(pill.style, 'top', {
    configurable: true,
    get: () => pillTopOverride,
    set: () => {},
  });
  ctrl.syncAll();
  assert.equal(editForm.style.top, '18px', `0px pill top must yield 18px edit top, got ${editForm.style.top}`);
  ctrl.destroy?.();
});

test('R1220 merge-connector 4A: sampleThreadRailScroll and placeThreadRailScroll stay stable at z=0.55', () => {
  const sampleMatch = SURFACE_JS.match(/    const sampleThreadRailScroll = \(rail\) => \{[\s\S]*?\n    \};/);
  const placeMatch = SURFACE_JS.match(/    const placeThreadRailScroll = \(rail, target\) => \{[\s\S]*?\n    \};/);
  assert.ok(sampleMatch && placeMatch, 'thread rail scroll helpers exist');

  const zoom = 0.55;
  class ScaledRail {
    constructor(top) {
      this.dataset = { scrollScope: 'hud\0\0all\0' };
      this.scrollHeight = 1200;
      this.clientHeight = 300;
      this.offsetHeight = 300;
      this._top = top;
      this.isConnected = true;
      this._items = [
        { dataset: { focusKey: 'room-1' }, internalTop: 0, internalHeight: 120 },
        { dataset: { focusKey: 'room-2' }, internalTop: 120, internalHeight: 120 },
        { dataset: { focusKey: 'room-3' }, internalTop: 240, internalHeight: 120 },
      ];
    }
    get scrollTop() { return this._top; }
    set scrollTop(v) { this._top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); }
    getBoundingClientRect() {
      return { top: 50, height: this.offsetHeight * zoom, bottom: 50 + this.offsetHeight * zoom };
    }
    querySelector() { return null; }
    querySelectorAll(sel) {
      if (sel !== '.egd-codex-thread-item') return [];
      const self = this;
      return this._items.map(it => ({
        dataset: it.dataset,
        getBoundingClientRect() {
          const top = 50 + (it.internalTop - self.scrollTop) * zoom;
          return { top, bottom: top + it.internalHeight * zoom, height: it.internalHeight * zoom };
        },
      }));
    }
  }

  const { sampleThreadRailScroll, placeThreadRailScroll } = new Function(
    `${sampleMatch[0]}\n${placeMatch[0]}\nreturn { sampleThreadRailScroll, placeThreadRailScroll };`,
  )();

  const oldRail = new ScaledRail(200);
  const state = sampleThreadRailScroll(oldRail);
  const newRail = new ScaledRail(0);
  placeThreadRailScroll(newRail, state);
  assert.ok(Math.abs(newRail.scrollTop - 200) < 0.5, `expected rail scrollTop ~200 at z=0.55, got ${newRail.scrollTop}`);
});

test('R1220 merge-connector 4B & C: stale detached composer keyup and compositionend do not disturb active composer', () => {
  const start = SURFACE_JS.indexOf("            const input = el('textarea', {");
  const end = SURFACE_JS.indexOf('            let composerWidth = 0;', start);
  assert.ok(start >= 0 && end > start);
  const composerSlice = SURFACE_JS.slice(start, end);

  let nowMs = 1000;
  let submits = 0;
  let deferredRenders = 0;
  const drafts = {};
  const body = { isConnected: true };
  class FakeDate { static now() { return nowMs; } }

  const makeComposer = (initialDeferred = null) => {
    let createdInput = null;
    let createdSendBtn = null;
    const makeNode = (tag, props = {}) => {
      const listeners = new Map();
      const node = {
        tag,
        value: '',
        isConnected: true,
        style: {},
        scrollHeight: 40,
        offsetHeight: 40,
        disabled: Boolean(props.disabled),
        title: props.title || '',
        textContent: '',
        ownerDocument: { defaultView: { getComputedStyle: () => ({ maxHeight: '240', minHeight: '35', marginTop: '0', marginBottom: '0', paddingTop: '0', paddingBottom: '0', borderTopWidth: '0', borderBottomWidth: '0' }) } },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatch(type, ev = {}) {
          const event = { preventDefault() {}, ...ev };
          for (const fn of listeners.get(type) || []) fn(event);
        },
        closest() { return null; },
        focus() {},
      };
      if (tag === 'textarea') createdInput = node;
      if (tag === 'button') createdSendBtn = node;
      return node;
    };
    const codexBridge = {
      setDraft(val, tid) { drafts[tid] = val; },
      sendMessage() { submits += 1; },
      chatChoiceScope() { return null; },
    };
    new Function(
      'activeThread', 'codex', 'ChatState', 'el', 'deskIcon', 'getCodexThreadDraft', 'composerViewport',
      'codexBridge', 'body', 'activeIdentity', 'choice', 'Date', 'mountBoardComposerDestination', 'boardComposerInputState',
      'chatRoomProjectSendBlock', 'queueMicrotask', 'render',
      `let compositionInProgress = false, deferredCodex = ${initialDeferred ? '{}' : 'null'}, finishBoardComposition = null;
       ${composerSlice}`,
    )(
      { id: 'dm-1', type: 'dm', engineId: 'codex', messages: [] },
      { threads: [], threadDrafts: drafts, connected: true, authStatus: { loggedIn: true }, engines: [{ id: 'codex', ready: true }] },
      {
        chatThreadReadiness: () => ({ ready: true, reason: '' }),
        nativeBindingHeld: () => false,
        canResumeNativeThread: () => true,
        normalizeRequestProjectTarget: () => null,
      },
      makeNode,
      () => ({}),
      (_c, tid) => drafts[tid] || '',
      { cancel() {}, snapshot: () => null, resized() {} },
      codexBridge,
      body,
      { composerLabel: '입력' },
      { panel: null, trigger: null, questionHint: null, attach() {}, sync() {}, reset() {} },
      FakeDate,
      () => null,
      () => null,
      () => null,
      (fn) => fn(),
      () => { deferredRenders += 1; },
    );
    createdSendBtn.disabled = false;
    return { input: createdInput, sendButton: createdSendBtn };
  };

  const c1 = makeComposer({ pending: true });
  const c2 = makeComposer();
  c2.input.value = '한글';
  c2.input.dispatch('compositionstart');
  c2.input.dispatch('compositionend', { data: '글' });
  const activeGuard = body._egdLastCompositionEndedByThread?.get('dm-1');
  assert.equal(activeGuard, 1000);

  // Stale c1 receives late keyup(Enter) and late compositionend 10ms later
  nowMs = 1010;
  c1.input.value = '낡은값';
  c1.input.dispatch('keyup', { key: 'Enter', keyCode: 13 });
  assert.equal(body._egdLastCompositionEndedByThread?.get('dm-1'), 1000, 'stale keyup(Enter) must not clear active IME guard');

  c1.input.dispatch('compositionend', { data: '낡' });
  assert.equal(body._egdLastCompositionEndedByThread?.get('dm-1'), 1000, 'stale compositionend must not overwrite active IME guard');
  assert.equal(drafts['dm-1'], '한글', 'stale compositionend must not overwrite draft');
  assert.equal(deferredRenders, 0, 'stale compositionend must not flush deferredCodex render');

  // 15ms after c2 compositionend, c3 replaces c2 and receives ghost Enter -> must still be blocked
  nowMs = 1015;
  const c3 = makeComposer();
  c3.input.value = '한글';
  c3.input.dispatch('keydown', { key: 'Enter', isComposing: false, keyCode: 13, repeat: false });
  assert.equal(submits, 0, 'ghost Enter after stale keyup/compositionend must stay blocked within 60ms');
});

test('R1220 merge-connector B: placeholder P cleanup does not hijack activeThreadId to unrelated thread outside summaries', () => {
  const blockStart = SURFACE_JS.indexOf('            if (hadOnlyPlaceholderBeforeBatch');
  const blockEnd = SURFACE_JS.indexOf('\n          }\n          state.codex.boardMemberHistoryPartialRooms = partialRooms;', blockStart);
  assert.ok(blockStart >= 0 && blockEnd > blockStart);
  const cleanupSrc = SURFACE_JS.slice(blockStart, blockEnd);

  const state = {
    codex: {
      activeThreadId: 'P',
      threads: [
        { id: 'P', type: 'dm', messages: [], conversationId: null, localConversationId: null, inputSources: [], briefingInputs: [] },
        { id: 'T2-user-created', type: 'dm', messages: [], conversationId: null, localConversationId: null, inputSources: [], briefingInputs: [] },
      ],
      threadDrafts: {},
    },
  };
  const summaries = [{ clientThreadId: 'R-failed-detail' }];

  new Function(
    'state', 'initialDefaultThreadId', 'hadOnlyPlaceholderBeforeBatch', 'summaries', 'getCodexThreadDraft',
    cleanupSrc,
  )(state, 'P', true, summaries, (c, id) => c.threadDrafts[id] || '');

  assert.ok(state.codex.threads.some(t => t.id === 'P'), 'P must remain when no summary thread was actually restored');
  assert.equal(state.codex.activeThreadId, 'P', 'activeThreadId must not switch to unrelated T2');
});
