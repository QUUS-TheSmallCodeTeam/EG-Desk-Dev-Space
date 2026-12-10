// Wave 9 macOS spatial physics & ergonomics polish verification:
// 1. Edge Pan Guard (4px drag threshold, Focus/Split bail, overlay/elementFromPoint pause, Side-Dock inset viewport);
// 2. Agent Camera Follow Focus-Mode hygiene (yield on focus, exit focus on follow toggle, hidden pill, pure Korean labels);
// 3. Minimized 96x96 tile keyboard accessibility, pre-collapse geometry snapshot order, favicon onerror fallback, focusable actions CSS;
// 4. Drag-to-Snap window.blur teardown, snap-commit _egdCancelDrag, Escape consume, macOS Option hint & side copy;
// 5. Continue-in-chat composer post-frame auto-focus via requestAnimationFrame.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as DragSnap from '../overlay/resources/EGDeskDragSnap.sys.mjs';
import * as EdgePan from '../overlay/resources/EGDeskEdgePan.sys.mjs';
import * as CardMinimize from '../overlay/resources/EGDeskCardMinimize.sys.mjs';
import * as AgentCameraFollow from '../overlay/resources/EGDeskAgentCameraFollow.sys.mjs';
import * as PreziTour from '../overlay/resources/EGDeskPreziTour.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const surfaceSource = readFileSync(
  new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

const surfaceCss = readFileSync(
  new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

function extractDeclaration(name) {
  const re = new RegExp(`^  function ${name}\\b`, 'm');
  const m = surfaceSource.match(re);
  assert.ok(m, `expected function ${name} in eg-desk-surface.uc.js`);
  const start = m.index;
  let i = surfaceSource.indexOf('(', start);
  let pDepth = 0;
  for (; i < surfaceSource.length; i++) {
    const ch = surfaceSource[i];
    if (ch === '(') pDepth++;
    else if (ch === ')') {
      pDepth--;
      if (pDepth === 0) { i++; break; }
    }
  }
  i = surfaceSource.indexOf('{', i);
  let depth = 0;
  let inStr = null;
  let escaped = false;
  for (; i < surfaceSource.length; i++) {
    const ch = surfaceSource[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '/' && surfaceSource[i + 1] === '/') {
      const nl = surfaceSource.indexOf('\n', i);
      i = nl < 0 ? surfaceSource.length : nl;
      continue;
    }
    if (ch === '/' && surfaceSource[i + 1] === '*') {
      const end = surfaceSource.indexOf('*/', i + 2);
      i = end < 0 ? surfaceSource.length : end + 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return surfaceSource.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

function createFakeDom() {
  class FakeClassList {
    constructor() { this._set = new Set(); }
    _sync(str) { this._set = new Set(String(str || '').split(/\s+/).filter(Boolean)); }
    add(...names) { for (const n of names) if (n) this._set.add(n); }
    remove(...names) { for (const n of names) this._set.delete(n); }
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) { this._set.delete(name); return false; }
        this._set.add(name); return true;
      }
      if (force) { this._set.add(name); return true; }
      this._set.delete(name); return false;
    }
    contains(name) { return this._set.has(name); }
    toString() { return Array.from(this._set).join(' '); }
  }

  const byId = new Map();

  class FakeNode {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.nodeType = 1;
      this._id = '';
      this.classList = new FakeClassList();
      this.attrs = new Map();
      this.dataset = new Proxy({}, {
        get: (_, key) => {
          const attr = 'data-' + String(key).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          return this.attrs.has(attr) ? this.attrs.get(attr) : undefined;
        },
        set: (_, key, val) => {
          const attr = 'data-' + String(key).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          if (val === undefined) this.attrs.delete(attr);
          else this.attrs.set(attr, String(val));
          return true;
        },
        deleteProperty: (_, key) => {
          const attr = 'data-' + String(key).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          this.attrs.delete(attr);
          return true;
        },
      });
      this.style = {};
      this.children = [];
      this.parentNode = null;
      this.hidden = false;
      this.disabled = false;
      this.open = false;
      this.textContent = '';
      this.value = '';
      this.listeners = new Map();
    }
    get id() { return this._id; }
    set id(val) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(val || '');
      if (this._id) byId.set(this._id, this);
    }
    get className() { return this.classList.toString(); }
    set className(val) { this.classList._sync(val); }
    get firstChild() { return this.children[0] || null; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    setAttribute(k, v) {
      if (k === 'id') { this.id = v; return; }
      if (k === 'class') { this.className = v; return; }
      this.attrs.set(k, String(v));
    }
    getAttribute(k) {
      if (k === 'id') return this._id || null;
      if (k === 'class') return this.className || null;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      if (child._id) byId.set(child._id, child);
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
    }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push({ fn, capture: opts === true || opts?.capture === true });
    }
    removeEventListener(type, fn) {
      const arr = this.listeners.get(type);
      if (!arr) return;
      this.listeners.set(type, arr.filter(item => item.fn !== fn));
    }
    dispatchEvent(ev) {
      const event = ev && typeof ev === 'object' ? ev : { type: String(ev) };
      if (!event.target) event.target = this;
      event.currentTarget = this;
      event.stopPropagation ||= () => { event._stopped = true; };
      event.preventDefault ||= () => { event.defaultPrevented = true; };
      for (const item of [...(this.listeners.get(event.type) || [])]) item.fn(event);
      return !event.defaultPrevented;
    }
    matches(selector) {
      return String(selector || '').split(',').map(s => s.trim()).some(part => {
        if (!part) return false;
        const segs = part.split(/(?=[.#\[])/).filter(Boolean);
        return segs.every(seg => {
          if (seg.startsWith('#')) return this._id === seg.slice(1);
          if (seg.startsWith('.')) return this.classList.contains(seg.slice(1));
          if (seg.startsWith('[')) {
            const m = seg.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
            if (!m) return false;
            const val = this.getAttribute(m[1]);
            return m[2] === undefined ? val !== null : val === m[2];
          }
          return this.tagName === seg.toUpperCase();
        });
      });
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches?.(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }

  const winListeners = new Map();
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (fn) => {
      const id = ++win._rafSeq;
      win._rafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame: (id) => { win._rafs.delete(id); },
    _rafSeq: 0,
    _rafs: new Map(),
    flushRaf(ts = 16) {
      const batch = Array.from(win._rafs.entries());
      win._rafs.clear();
      for (const [, fn] of batch) fn(ts);
    },
    addEventListener(type, fn, opts) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push({ fn, capture: opts === true || opts?.capture === true });
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (!arr) return;
      winListeners.set(type, arr.filter(item => item.fn !== fn));
    },
    dispatchEvent(ev) {
      const event = ev && typeof ev === 'object' ? ev : { type: String(ev) };
      event.stopPropagation ||= () => { event._stopped = true; };
      event.preventDefault ||= () => { event.defaultPrevented = true; };
      for (const item of [...(winListeners.get(event.type) || [])]) item.fn(event);
      return !event.defaultPrevented;
    },
  };

  let hitTestEl = null;
  const doc = {
    documentElement: null,
    body: null,
    defaultView: win,
    createElement: (tag) => new FakeNode(tag),
    getElementById: (id) => {
      const hit = byId.get(id);
      return hit && hit.isConnected ? hit : null;
    },
    querySelectorAll: (sel) => doc.documentElement.querySelectorAll(sel),
    querySelector: (sel) => doc.documentElement.querySelector(sel),
    elementFromPoint: () => hitTestEl,
    setHitTestEl: (el) => { hitTestEl = el; },
  };
  doc.documentElement = new FakeNode('html');
  doc.body = new FakeNode('body');
  doc.documentElement.appendChild(doc.body);

  return { doc, win };
}

test('1. Edge Pan Guard: requires >= 4px drag, bails in Focus/Split, pauses over overlays/hit chrome, and insets by Side-Dock', () => {
  const { doc, win } = createFakeDom();
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  doc.documentElement.appendChild(viewport);

  const card = doc.createElement('article');
  card.id = 'egd-browser-card-w9';
  card.className = 'egd-canvas-card egd-browser-card';
  card.style.left = '200px';
  card.style.top = '150px';
  card.style.width = '720px';
  card.style.height = '540px';
  const header = doc.createElement('div');
  header.className = 'egd-card-header';
  card.appendChild(header);
  layer.appendChild(card);

  const sideDockEl = doc.createElement('aside');
  sideDockEl.id = 'egd-side-dock';
  doc.documentElement.appendChild(sideDockEl);

  const dialogEl = doc.createElement('section');
  dialogEl.setAttribute('role', 'dialog');
  dialogEl.hidden = true;
  doc.documentElement.appendChild(dialogEl);

  let insets = { left: 0, right: 0 };
  const calls = { focus: [], sideDock: [], cancelDrag: 0 };
  card._egdCancelDrag = () => { calls.cancelDrag += 1; };

  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    panModifier: false,
    canvasGroups: [],
    cardFullscreen: null,
    setCanvasPanTarget: (nextPan) => { state.pan = { ...nextPan }; },
    sideDock: {
      getSide: () => (insets.left > 0 ? 'left' : 'right'),
      reservedWidth: () => insets.left || insets.right || 420,
      isVisible: () => insets.left > 0 || insets.right > 0,
    },
    entityFrames: {},
    agentCameraFollow: { onUserInput: () => {} },
  };

  const fnBody = `let cardDragSnapRuntime = null;\n${extractDeclaration('installCardDragSnapAndEdgePan')}\nreturn installCardDragSnapAndEdgePan;`;
  const install = new Function(
    'window', 'document', 'state', 'DragSnap', 'EdgePan', 'CanvasLayout',
    'isCardFullscreen', 'persistentEntityGeometry', 'applyPersistentEntityGeometry',
    'enterCardFocusView', 'pinCardToSideDock', 'sideDockReservedInsetsNow',
    fnBody,
  )(
    win, doc, state, DragSnap, EdgePan, { expandCanvasGroupSelection: (_g, ids) => ids },
    () => false,
    (node) => ({
      x: Number.parseFloat(node.style.left) || 0,
      y: Number.parseFloat(node.style.top) || 0,
      width: Number.parseFloat(node.style.width) || 400,
      height: Number.parseFloat(node.style.height) || 300,
    }),
    (node, geom) => {
      if (geom.x !== undefined) node.style.left = `${geom.x}px`;
      if (geom.y !== undefined) node.style.top = `${geom.y}px`;
    },
    (c) => calls.focus.push(c.id),
    (c) => calls.sideDock.push(c.id),
    () => insets,
  );
  install(viewport, layer);

  // Plain click near viewport edge (0px and 2px jitter) NEVER starts edgePanLoop or pans canvas
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: header, clientX: 12, clientY: 300 });
  assert.equal(state.edgePan.isRunning(), false, '0px pointerdown near edge must not start edge pan');
  win.dispatchEvent({ type: 'pointermove', clientX: 14, clientY: 301, altKey: false });
  assert.equal(state.edgePan.isRunning(), false, '<4px pointer jitter must not start edge pan');
  win.flushRaf(32);
  assert.deepEqual(state.pan, { x: 0, y: 0 });
  win.dispatchEvent({ type: 'pointerup', clientX: 14, clientY: 301 });

  // Focus Mode active -> pointerdown bails completely
  doc.documentElement.classList.add('egd-card-focus-active');
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: header, clientX: 12, clientY: 300 });
  win.dispatchEvent({ type: 'pointermove', clientX: 2, clientY: 300, altKey: false });
  assert.equal(state.edgePan.isRunning(), false, 'Focus Mode active blocks drag/edge pan');
  doc.documentElement.classList.remove('egd-card-focus-active');

  // Focus split secondary card -> pointerdown bails completely
  card.classList.add('egd-card-focus-split-secondary');
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: header, clientX: 12, clientY: 300 });
  win.dispatchEvent({ type: 'pointermove', clientX: 2, clientY: 300, altKey: false });
  assert.equal(state.edgePan.isRunning(), false, 'Focus split secondary blocks drag/edge pan');
  card.classList.remove('egd-card-focus-split-secondary');

  // Open modal dialog pauses edge pan
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: header, clientX: 100, clientY: 300 });
  win.dispatchEvent({ type: 'pointermove', clientX: 10, clientY: 300, altKey: false });
  assert.equal(state.edgePan.isRunning(), true);
  dialogEl.hidden = false;
  win.flushRaf(16);
  assert.deepEqual(state.pan, { x: 0, y: 0 }, 'open dialog returns null from getState and stops pan');
  assert.equal(state.edgePan.isRunning(), false);
  dialogEl.hidden = true;
  win.dispatchEvent({ type: 'pointerup', clientX: 10, clientY: 300 });

  // elementFromPoint hitting #egd-side-dock pauses edge pan
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: header, clientX: 100, clientY: 300 });
  win.dispatchEvent({ type: 'pointermove', clientX: 10, clientY: 300, altKey: false });
  doc.setHitTestEl(sideDockEl);
  win.flushRaf(16);
  assert.deepEqual(state.pan, { x: 0, y: 0 }, 'elementFromPoint over Side-Dock pauses edge pan');
  assert.equal(state.edgePan.isRunning(), false);
  doc.setHitTestEl(null);
  win.dispatchEvent({ type: 'pointerup', clientX: 10, clientY: 300 });

  // Right Side-Dock reserved inset (420px): effective pan viewport is [0, 1020]
  insets = { left: 0, right: 420 };
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: header, clientX: 800, clientY: 300 });
  win.dispatchEvent({ type: 'pointermove', clientX: 1010, clientY: 300, altKey: false });
  win.flushRaf(16);
  assert.ok(state.pan.x < 0, 'dragging 10px left of right Side-Dock boundary pans right');
  // Moving inside reserved Side-Dock area (> 1020) pauses pan
  const panBeforeDock = state.pan.x;
  win.dispatchEvent({ type: 'pointermove', clientX: 1100, clientY: 300, altKey: false });
  win.flushRaf(32);
  assert.equal(state.pan.x, panBeforeDock, 'pointer inside Side-Dock reserved band does not pan');
  win.dispatchEvent({ type: 'pointerup', clientX: 1100, clientY: 300 });

  // Escape consumes event when cancelling active snap/pan, and window.blur + snap commit call _egdCancelDrag
  insets = { left: 0, right: 0 };
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: header, clientX: 500, clientY: 300 });
  win.dispatchEvent({ type: 'pointermove', clientX: 500, clientY: 12, altKey: false });
  const escEv = { type: 'keydown', key: 'Escape' };
  win.dispatchEvent(escEv);
  assert.equal(escEv.defaultPrevented, true, 'Escape calls preventDefault when cancelling active snap/pan');
  assert.equal(escEv._stopped, true, 'Escape calls stopPropagation when cancelling active snap/pan');
  win.dispatchEvent({ type: 'blur' });
  assert.equal(calls.cancelDrag, 1, 'window blur invokes card._egdCancelDrag');

  // Snap commit invokes card._egdCancelDrag before entering Focus Mode
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: header, clientX: 500, clientY: 300 });
  win.dispatchEvent({ type: 'pointermove', clientX: 500, clientY: 10, altKey: false });
  win.dispatchEvent({ type: 'pointerup', clientX: 500, clientY: 10 });
  assert.equal(calls.cancelDrag, 2, 'snap commit invokes card._egdCancelDrag to prevent stale mouseup');
  assert.deepEqual(calls.focus, ['egd-browser-card-w9']);
});

test('2. Agent Camera Follow Focus-Mode hygiene, pure Korean fallback labels, and zero-!important pill hiding', () => {
  const { doc, win } = createFakeDom();
  const browserCard = doc.createElement('article');
  browserCard.id = 'egd-browser-card-follow';
  browserCard.className = 'egd-canvas-card egd-browser-card';
  browserCard.style.left = '200px';
  browserCard.style.top = '150px';
  browserCard.style.width = '720px';
  browserCard.style.height = '540px';
  doc.body.appendChild(browserCard);

  let exitedFocus = 0;
  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    cardFullscreen: { cardId: browserCard.id, mode: 'focus' },
    setCanvasViewportTarget: () => {},
  };
  doc.documentElement.classList.add('egd-card-focus-active');

  const fnBody = `
    let preziConnectorsLayer = null;
    let preziArcPlayerInstance = null;
    let agentCameraFollowInstance = null;
    ${extractDeclaration('renderPreziHierarchyConnectors')}
    ${extractDeclaration('glideCameraWithPreziArc')}
    ${extractDeclaration('syncWorkingBubbleFollowState')}
    ${extractDeclaration('toggleAgentCameraFollow')}
    ${extractDeclaration('routeBrowserAgentActionToFollow')}
    ${extractDeclaration('installAgentCameraFollow')}
    return { installAgentCameraFollow, toggleAgentCameraFollow, routeBrowserAgentActionToFollow };
  `;
  const { installAgentCameraFollow, toggleAgentCameraFollow, routeBrowserAgentActionToFollow } = new Function(
    'window', 'document', 'state', 'AgentCameraFollow', 'PreziTour',
    'safeViewportRect', 'prefersReducedMotion', 'persistentEntityGeometry', 'exitCardFullscreen',
    fnBody,
  )(
    win, doc, state, AgentCameraFollow, PreziTour,
    () => ({ left: 0, top: 0, width: 1440, height: 900 }),
    () => false,
    () => ({ x: 200, y: 150, width: 720, height: 540 }),
    () => {
      exitedFocus += 1;
      state.cardFullscreen = null;
      doc.documentElement.classList.remove('egd-card-focus-active');
    },
  );

  installAgentCameraFollow(null);

  // Toggling follow ON while in Focus Mode exits Focus Mode cleanly first
  toggleAgentCameraFollow({ agentName: 'Codex', runId: 'run-w9' });
  assert.equal(exitedFocus, 1, 'toggleAgentCameraFollow exits Focus Mode when turning follow on');
  assert.equal(state.agentCameraFollow.isFollowing(), true);

  // Raw English action types without title/summary MUST use pure Korean defaultStepLabels
  routeBrowserAgentActionToFollow({ cardId: browserCard.id, runId: 'run-w9', action: { type: 'click' } });
  const pill = doc.getElementById('egd-agent-follow-pill');
  const pillLabel = pill.querySelector('.egd-agent-follow-pill-label').textContent;
  assert.ok(pillLabel.includes('요소 클릭 중'), `expected Korean default click label, got: ${pillLabel}`);
  assert.equal(/\bclick\b/i.test(pillLabel), false, 'raw English click must not leak into pill');

  routeBrowserAgentActionToFollow({ cardId: browserCard.id, runId: 'run-w9', action: { type: 'scroll', deltaY: 120 } });
  const scrollLabel = pill.querySelector('.egd-agent-follow-pill-label').textContent;
  assert.ok(scrollLabel.includes('페이지 스크롤 중'), `expected Korean default scroll label, got: ${scrollLabel}`);
  assert.equal(/\bscroll\b/i.test(scrollLabel), false, 'raw English scroll must not leak into pill');

  // Static wiring: enterCardFocusView & focus-mode enterCardFullscreen both yield follow with 'focus'
  const enterFocusSrc = extractDeclaration('enterCardFocusView');
  const enterFsSrc = extractDeclaration('enterCardFullscreen');
  assert.ok(enterFocusSrc.includes("state.agentCameraFollow?.onUserInput?.('focus')"), 'enterCardFocusView yields agent follow');
  assert.ok(enterFsSrc.includes("state.agentCameraFollow?.onUserInput?.('focus')"), 'enterCardFullscreen focusView yields agent follow');

  // CSS inside EVEMESSYCRAFT hides #egd-agent-follow-pill in focus mode without !important
  const craftStart = surfaceCss.indexOf('/* EGD-DESIGN-V9-EVEMESSYCRAFT-BEGIN */');
  const craftEnd = surfaceCss.indexOf('/* EGD-DESIGN-V9-EVEMESSYCRAFT-END */');
  const craftBlock = surfaceCss.slice(craftStart, craftEnd);
  assert.ok(
    craftBlock.includes(':root.egd-design-virtual:is(.egd-card-focus-active, .egd-card-focus-stage) #egd-agent-follow-pill'),
    'EVEMESSYCRAFT hides agent follow pill in Focus Mode',
  );
  assert.equal(craftBlock.includes('!important'), false, 'zero !important in EVEMESSYCRAFT');
});

test('3. Minimized 96x96 tiles: keyboard tabindex/Enter/Space, favicon onerror fallback, pre-collapse snapshot order, and focusable actions CSS', () => {
  const { doc } = createFakeDom();
  const card = doc.createElement('article');
  card.id = 'egd-browser-card-min';
  card.className = 'egd-canvas-card egd-browser-card';
  card.style.left = '120px';
  card.style.top = '90px';
  card.style.width = '700px';
  card.style.height = '500px';
  card._browserState = {
    title: 'Broken Icon Docs',
    url: 'https://docs.example.test/guide',
    faviconUrl: 'https://docs.example.test/missing.ico',
  };
  doc.body.appendChild(card);

  let expandCalls = 0;
  let glyphCalls = 0;
  CardMinimize.syncMinimizedCardTileDom(card, doc, {
    collapsed: true,
    onExpand: () => { expandCalls += 1; },
    onClose: () => {},
    createKindGlyph: (iconName) => {
      glyphCalls += 1;
      const g = doc.createElement('span');
      g.className = 'egd-minimized-tile-glyph-svg';
      g.setAttribute('data-icon', iconName);
      return g;
    },
  });

  const tile = card.querySelector('.egd-minimized-tile');
  assert.ok(tile);
  assert.equal(tile.getAttribute('tabindex'), '0', 'minimized tile is keyboard focusable');

  // Enter and Space on the tile itself restore the card
  const enterEv = { type: 'keydown', key: 'Enter', target: tile };
  tile.dispatchEvent(enterEv);
  assert.equal(expandCalls, 1);
  assert.equal(enterEv.defaultPrevented, true);

  const spaceEv = { type: 'keydown', key: ' ', target: tile };
  tile.dispatchEvent(spaceEv);
  assert.equal(expandCalls, 2);
  assert.equal(spaceEv.defaultPrevented, true);

  // Enter/Space originating from a child button inside the tile must NOT trigger tile expand
  const closeBtn = tile.querySelector('.egd-minimized-tile-close');
  tile.dispatchEvent({ type: 'keydown', key: 'Enter', target: closeBtn });
  assert.equal(expandCalls, 2, 'child button keydown is ignored by tile container');

  // Broken favicon triggers fallback to createKindGlyph and removes broken <img>
  const img = tile.querySelector('.egd-minimized-tile-favicon');
  assert.ok(img && typeof img.onerror === 'function', 'favicon img attaches onerror handler');
  img.onerror();
  assert.equal(tile.querySelector('.egd-minimized-tile-favicon'), null, 'broken favicon img removed');
  assert.equal(glyphCalls, 1, 'fallback glyph created on favicon error');
  assert.ok(tile.querySelector('.egd-minimized-tile-glyph-svg'), 'fallback glyph mounted in icon wrap');

  // Static check: all 3 setCollapsed sites call syncTile() BEFORE adding egd-card-collapsed on collapse
  const collapseBlocks = [...surfaceSource.matchAll(/if \(next\) \{\n\s*syncTile\(\);\n\s*(?:card|root)\.classList\.add\('egd-card-collapsed'\);/g)];
  const chatPreCollapseSync = surfaceSource.match(/if \(next && !wasFullscreen\) syncTile\(\);[\s\S]{0,180}card\.classList\.toggle\('egd-card-collapsed', next\);/);
  assert.equal(collapseBlocks.length, 2, 'DeskWindowShell and Settings setCollapsed call sites snapshot before adding egd-card-collapsed');
  assert.ok(chatPreCollapseSync, 'Chat setCollapsed snapshots pre-collapse geometry before toggling egd-card-collapsed');

  // CSS inside EVEMESSYCRAFT keeps .egd-minimized-tile-actions focusable (no display:none / no opacity:0 / no visibility:hidden)
  const craftStart = surfaceCss.indexOf('/* EGD-DESIGN-V9-EVEMESSYCRAFT-BEGIN */');
  const craftEnd = surfaceCss.indexOf('/* EGD-DESIGN-V9-EVEMESSYCRAFT-END */');
  const craftRules = readCssRules(surfaceCss.slice(craftStart, craftEnd));
  const restingActions = craftRules.find(
    r => r.media.length === 0
      && r.selectors.includes(':root.egd-design-virtual .egd-canvas-card.egd-card-collapsed:not(.egd-card-fullscreen) > .egd-minimized-tile .egd-minimized-tile-actions'),
  );
  assert.ok(restingActions, 'EVEMESSYCRAFT defines focusable resting minimized tile actions');
  const decls = Object.fromEntries(restingActions.declarations);
  assert.equal(decls.display, 'inline-flex');
  assert.equal(decls['pointer-events'], 'none');
  assert.equal(decls['clip-path'], 'inset(50%)');
});

test('4. Drag-to-Snap pure 1-gesture physical labels (zero keyboard hint) and blur teardown across all 3 card drag loops', () => {
  assert.equal('cancelHint' in DragSnap.DRAG_SNAP_LABELS, false, 'zero mid-drag keyboard cancelHint in labels');
  assert.equal(DragSnap.DRAG_SNAP_LABELS.focus, '전체 화면');
  assert.equal(DragSnap.DRAG_SNAP_LABELS.sideDockLeft, '왼쪽 고정');
  assert.equal(DragSnap.DRAG_SNAP_LABELS.sideDockRight, '오른쪽 고정');
  assert.equal(DragSnap.DRAG_SNAP_LABELS.sideDockStack, '스택에 추가');

  const { doc } = createFakeDom();
  const preview = DragSnap.createDragSnapPreview(doc);
  const focusSnap = DragSnap.resolveDragSnapZone({
    clientX: 700,
    clientY: 12,
    viewportWidth: 1440,
    viewportHeight: 900,
  });
  preview.show(focusSnap);
  const root = doc.getElementById(DragSnap.DRAG_SNAP_PREVIEW_ID);
  assert.equal(root.querySelector('.egd-drag-snap-preview-label').textContent, '전체 화면');
  assert.equal(root.querySelector('.egd-drag-snap-preview-hint'), null, 'no keyboard-combo hint rendered in pill');

  // Pulling the card physically back out past the hysteresis band cancels snap without any key
  const pulledOut = DragSnap.resolveDragSnapZone({
    clientX: 700,
    clientY: 80,
    viewportWidth: 1440,
    viewportHeight: 900,
    activeZone: focusSnap,
  });
  assert.equal(pulledOut, null, 'pulling card out of snap zone cancels purely physically');

  const stackSnap = DragSnap.resolveDragSnapZone({
    clientX: 1425,
    clientY: 360,
    viewportWidth: 1440,
    viewportHeight: 900,
    sideDockSide: 'right',
    sideDockOpen: true,
  });
  preview.show(stackSnap);
  assert.equal(root.querySelector('.egd-drag-snap-preview-label').textContent, '스택에 추가');

  // All 3 card drag loops expose _egdCancelDrag and bind/unbind window blur
  const cancelDragDecls = surfaceSource.match(/\._egdCancelDrag\s*=/g) || [];
  assert.equal(cancelDragDecls.length, 3, 'all 3 card drag loops expose _egdCancelDrag');
  assert.ok(surfaceSource.includes("window.addEventListener('blur', cancelChatWindowDrag);"));
  assert.ok(surfaceSource.includes("window.removeEventListener('blur', cancelChatWindowDrag);"));
  assert.ok(surfaceSource.includes("window.addEventListener('blur', cancelWindowDrag);"));
  assert.ok(surfaceSource.includes("window.removeEventListener('blur', cancelWindowDrag);"));
  assert.ok(surfaceSource.includes("window.addEventListener('blur', cancelSettingsDrag);"));
  assert.ok(surfaceSource.includes("window.removeEventListener('blur', cancelSettingsDrag);"));
});

test('5. Continue-in-chat schedules post-frame requestAnimationFrame focus on Codex composer', () => {
  const onContinueIdx = surfaceSource.indexOf('onContinueInChat: (brief, prompt) => {');
  assert.ok(onContinueIdx > 0, 'onContinueInChat handler present');
  const onContinueSlice = surfaceSource.slice(onContinueIdx, onContinueIdx + 1200);
  assert.ok(onContinueSlice.includes('window.requestAnimationFrame('), 'onContinueInChat schedules rAF composer focus');
  assert.ok(onContinueSlice.includes('composerInput.focus?.({ preventScroll: true })'), 'onContinueInChat focuses composerInput');

  const onAskIdx = surfaceSource.indexOf('onAskAboutBrief: (brief, prompt) => {');
  assert.ok(onAskIdx > 0, 'onAskAboutBrief handler present');
  const onAskSlice = surfaceSource.slice(onAskIdx, onAskIdx + 2200);
  assert.ok(onAskSlice.includes('window.requestAnimationFrame('), 'onAskAboutBrief schedules rAF composer focus');
  assert.ok(onAskSlice.includes('composerInput.focus?.({ preventScroll: true })'), 'onAskAboutBrief focuses composerInput');
});
