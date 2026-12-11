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
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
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
      try { if (!event.target) event.target = this; } catch {}
      try { event.currentTarget = this; } catch {}
      try { event.stopPropagation ||= () => { event._stopped = true; }; } catch {}
      try { event.preventDefault ||= () => { event.defaultPrevented = true; }; } catch {}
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

  const fnBody = `let cardDragSnapRuntime = null;\n${extractDeclaration('findSurfaceChatDropTarget')}\n${extractDeclaration('installCardDragSnapAndEdgePan')}\nreturn installCardDragSnapAndEdgePan;`;
  const install = new Function(
    'window', 'document', 'state', 'DragSnap', 'EdgePan', 'TextSanitizer', 'CanvasLayout',
    'isCardFullscreen', 'persistentEntityGeometry', 'applyPersistentEntityGeometry',
    'enterCardFocusView', 'pinCardToSideDock', 'sideDockReservedInsetsNow',
    fnBody,
  )(
    win, doc, state, DragSnap, EdgePan, TextSanitizer, { expandCanvasGroupSelection: (_g, ids) => ids },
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

test('6. Universal Canvas Card Drag-to-Chat (Browser, File, Memo, Entity Frame) with Edge Drag-to-Snap priority', () => {
  const { doc, win } = createFakeDom();
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  doc.documentElement.appendChild(viewport);

  // Standalone Chat card on the left-bottom of canvas (x: 80..440, y: 520..820)
  const chatCard = doc.createElement('article');
  chatCard.id = 'egd-chat-card-1';
  chatCard.className = 'egd-canvas-card egd-chat-card';
  chatCard.getBoundingClientRect = () => ({ left: 80, top: 520, right: 440, bottom: 820, width: 360, height: 300 });
  const chatHeader = doc.createElement('div');
  chatHeader.className = 'egd-chat-card-header';
  const chatInput = doc.createElement('textarea');
  chatInput.className = 'egd-codex-input';
  let chatInputFocusCount = 0;
  let chatInputEventCount = 0;
  chatInput.focus = () => { chatInputFocusCount += 1; };
  chatInput.setSelectionRange = () => {};
  chatInput.addEventListener('input', () => { chatInputEventCount += 1; });
  chatCard.appendChild(chatHeader);
  chatCard.appendChild(chatInput);
  layer.appendChild(chatCard);

  // Side-Dock on the right edge (x: 1020..1440, y: 0..900) with an active visible docked Chat pane inside
  const sideDockEl = doc.createElement('aside');
  sideDockEl.id = 'egd-side-dock';
  sideDockEl.getBoundingClientRect = () => ({ left: 1020, top: 0, right: 1440, bottom: 900, width: 420, height: 900 });
  const dockChatCard = doc.createElement('article');
  dockChatCard.id = 'egd-chat-card-dock';
  dockChatCard.className = 'egd-canvas-card egd-chat-card egd-side-dock-card egd-side-dock-active-pane';
  dockChatCard.getBoundingClientRect = () => ({ left: 1020, top: 40, right: 1440, bottom: 900, width: 420, height: 860 });
  const dockInput = doc.createElement('textarea');
  dockInput.className = 'egd-codex-input';
  let dockFocusCount = 0;
  dockInput.focus = () => { dockFocusCount += 1; };
  dockInput.setSelectionRange = () => {};
  dockChatCard.appendChild(dockInput);
  sideDockEl.appendChild(dockChatCard);
  sideDockEl.contains = (node) => node === sideDockEl || node === dockChatCard || node === dockInput;
  doc.documentElement.appendChild(sideDockEl);

  // Browser card
  const browserCard = doc.createElement('article');
  browserCard.id = 'egd-browser-card-chat';
  browserCard.className = 'egd-canvas-card egd-browser-card';
  browserCard.style.left = '240px';
  browserCard.style.top = '140px';
  browserCard.style.width = '640px';
  browserCard.style.height = '420px';
  browserCard._browserState = { title: 'Release Checklist', url: 'https://docs.example.test/release' };
  const browserHeader = doc.createElement('div');
  browserHeader.className = 'egd-card-header';
  browserCard.appendChild(browserHeader);
  layer.appendChild(browserCard);

  // File card
  const fileCard = doc.createElement('article');
  fileCard.id = 'egd-file-card-chat';
  fileCard.className = 'egd-canvas-card egd-file-card';
  fileCard.style.left = '300px';
  fileCard.style.top = '180px';
  fileCard.style.width = '520px';
  fileCard.style.height = '380px';
  fileCard._fileTitle = 'deploy.yaml';
  fileCard._filePath = 'infra/deploy.yaml';
  fileCard._fileSnippet = 'replicas: 3';
  const fileHeader = doc.createElement('div');
  fileHeader.className = 'egd-card-header';
  fileCard.appendChild(fileHeader);
  layer.appendChild(fileCard);

  // Memo card
  const memoCard = doc.createElement('article');
  memoCard.id = 'egd-memo-card-chat';
  memoCard.className = 'egd-canvas-card egd-memo-card';
  memoCard.style.left = '480px';
  memoCard.style.top = '160px';
  memoCard.style.width = '300px';
  memoCard.style.height = '220px';
  const fakeSecret = ['sk', 'secret123456789012345678'].join('-');
  memoCard._memoRecord = { text: `점검 사항 \u2014 토큰 ${fakeSecret} 확인` };
  const memoHeader = doc.createElement('div');
  memoHeader.className = 'egd-card-header';
  const memoTitle = doc.createElement('span');
  memoTitle.className = 'egd-memo-title';
  memoTitle.textContent = '메모 #2';
  memoHeader.appendChild(memoTitle);
  memoCard.appendChild(memoHeader);
  layer.appendChild(memoCard);

  let sideDockVisible = true;
  const calls = { focus: [], sideDock: [], cancelDrag: 0 };
  for (const c of [browserCard, fileCard, memoCard, chatCard]) {
    c._egdCancelDrag = () => { calls.cancelDrag += 1; };
  }

  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    panModifier: false,
    canvasGroups: [],
    cardFullscreen: null,
    codex: { chatCardEntityId: chatCard.id },
    setCanvasPanTarget: (nextPan) => { state.pan = { ...nextPan }; },
    sideDock: {
      getElement: () => sideDockEl,
      getSide: () => 'right',
      reservedWidth: () => (sideDockVisible ? 420 : 0),
      isVisible: () => sideDockVisible,
      listEntries: () => (sideDockVisible ? [{ id: 'chat-tab', kind: 'chat' }] : []),
      setCollapsed: () => {},
      selectTab: () => {},
    },
    entityFrames: {
      getFrame: (fid) => (fid === 'ef-1' ? { frameId: 'ef-1', cardIds: [browserCard.id, fileCard.id] } : null),
      setDropHighlight: () => {},
      updateDropTargetForCard: () => {},
    },
    agentCameraFollow: { onUserInput: () => {} },
  };

  const fnBody = `let cardDragSnapRuntime = null;\n${extractDeclaration('findSurfaceChatDropTarget')}\n${extractDeclaration('installCardDragSnapAndEdgePan')}\nreturn installCardDragSnapAndEdgePan;`;
  const install = new Function(
    'window', 'document', 'state', 'DragSnap', 'EdgePan', 'TextSanitizer', 'CanvasLayout',
    'isCardFullscreen', 'persistentEntityGeometry', 'applyPersistentEntityGeometry',
    'enterCardFocusView', 'pinCardToSideDock', 'sideDockReservedInsetsNow',
    fnBody,
  )(
    win, doc, state, DragSnap, EdgePan, TextSanitizer, { expandCanvasGroupSelection: (_g, ids) => ids },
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
    () => (sideDockVisible ? { left: 0, right: 420 } : { left: 0, right: 0 }),
  );
  install(viewport, layer);

  // 1. Drag Browser card over standalone .egd-chat-card -> glows .egd-chat-drop-active -> returns to start & prefills Chat + focuses!
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: browserHeader, clientX: 300, clientY: 160 });
  browserCard.style.left = '120px';
  browserCard.style.top = '560px';
  win.dispatchEvent({ type: 'pointermove', clientX: 200, clientY: 640, altKey: false });
  assert.equal(chatCard.classList.contains('egd-chat-drop-active'), true, 'standalone .egd-chat-card glows during Browser card hover');
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false);

  win.dispatchEvent({ type: 'pointerup', clientX: 200, clientY: 640 });
  assert.equal(chatCard.classList.contains('egd-chat-drop-active'), false, '.egd-chat-drop-active clears after drop');
  assert.equal(browserCard.style.left, '240px', 'Browser card returns gently to pre-drag X');
  assert.equal(browserCard.style.top, '140px', 'Browser card returns gently to pre-drag Y');
  assert.ok(chatInput.value.includes('Release Checklist'), 'Chat composer prefilled with Browser title');
  assert.ok(chatInput.value.includes('https://docs.example.test/release'), 'Chat composer prefilled with Browser URL');
  assert.equal(chatInputEventCount, 1, 'input event dispatched on Chat composer');
  assert.ok(chatInputFocusCount >= 1, 'Chat composer focused immediately on drop');
  win.flushRaf(16);
  assert.ok(chatInputFocusCount >= 2, 'Chat composer focused again after animation frame');

  // 2. Drag File card over open #egd-side-dock body (x=1150, NOT in right edge Drag-to-Snap band!) -> glows #egd-side-dock & prefills dock Chat!
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: fileHeader, clientX: 360, clientY: 200 });
  fileCard.style.left = '900px';
  fileCard.style.top = '260px';
  win.dispatchEvent({ type: 'pointermove', clientX: 1150, clientY: 320, altKey: false });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), true, '#egd-side-dock glows during File card hover away from snap edge');
  assert.equal(state.dragSnap.isActive(), false, 'edge Drag-to-Snap stays inactive in Side-Dock interior');

  win.dispatchEvent({ type: 'pointerup', clientX: 1150, clientY: 320 });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false);
  assert.equal(fileCard.style.left, '300px', 'File card returns gently to pre-drag X');
  assert.equal(fileCard.style.top, '180px', 'File card returns gently to pre-drag Y');
  assert.ok(dockInput.value.includes('deploy.yaml'), 'Side-Dock Chat prefilled with File title');
  assert.ok(dockInput.value.includes('infra/deploy.yaml'), 'Side-Dock Chat prefilled with File path');
  assert.ok(dockInput.value.includes('replicas: 3'), 'Side-Dock Chat prefilled with File snippet');
  assert.ok(dockFocusCount >= 1);

  // 3. Edge Drag-to-Snap Priority: dragging into far-right edge (x=1430) prefers Side-Dock snap over Drag-to-Chat!
  const dockValueBeforeSnap = dockInput.value;
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: browserHeader, clientX: 300, clientY: 160 });
  win.dispatchEvent({ type: 'pointermove', clientX: 1150, clientY: 320, altKey: false });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), true);
  win.dispatchEvent({ type: 'pointermove', clientX: 1430, clientY: 320, altKey: false });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false, 'entering edge Drag-to-Snap zone clears .egd-chat-drop-active');
  assert.equal(state.dragSnap.isActive(), true, 'edge Drag-to-Snap takes priority at viewport edge');
  win.dispatchEvent({ type: 'pointerup', clientX: 1430, clientY: 320 });
  assert.deepEqual(calls.sideDock, [browserCard.id], 'dropping at far-right edge snaps to Side-Dock');
  assert.equal(dockInput.value, dockValueBeforeSnap, 'edge snap must NOT prefill Chat composer');

  // 4. Drag Memo card over standalone Chat -> sanitizes secrets & em-dash, appends cleanly to existing draft
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: memoHeader, clientX: 520, clientY: 180 });
  win.dispatchEvent({ type: 'pointermove', clientX: 200, clientY: 640, altKey: false });
  assert.equal(chatCard.classList.contains('egd-chat-drop-active'), true);
  win.dispatchEvent({ type: 'pointerup', clientX: 200, clientY: 640 });
  assert.ok(chatInput.value.includes('[메모: 메모 #2]'), 'Memo context appended to Chat composer');
  assert.equal(chatInput.value.includes(fakeSecret), false, 'secret token redacted from Memo prompt');
  assert.equal(chatInput.value.includes('\u2014'), false, 'zero em-dash in card prompt');

  // 5. Dragging a Chat card itself NEVER triggers Drag-to-Chat; Escape clears glow cleanly
  const dockValueBeforeChatSelf = dockInput.value;
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: chatHeader, clientX: 200, clientY: 540 });
  win.dispatchEvent({ type: 'pointermove', clientX: 1150, clientY: 320, altKey: false });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false, 'Chat card is never eligible for Drag-to-Chat');
  win.dispatchEvent({ type: 'pointerup', clientX: 1150, clientY: 320 });
  assert.equal(dockInput.value, dockValueBeforeChatSelf);

  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: memoHeader, clientX: 520, clientY: 180 });
  win.dispatchEvent({ type: 'pointermove', clientX: 200, clientY: 640, altKey: false });
  assert.equal(chatCard.classList.contains('egd-chat-drop-active'), true);
  const escEv = { type: 'keydown', key: 'Escape' };
  win.dispatchEvent(escEv);
  assert.equal(chatCard.classList.contains('egd-chat-drop-active'), false, 'Escape clears .egd-chat-drop-active');
  assert.equal(escEv.defaultPrevented, true);
  win.dispatchEvent({ type: 'pointerup', clientX: 200, clientY: 640 });

  // 6. Entity Frame prompt & installEntityFrames Drag-to-Chat wiring
  const frameEl = doc.createElement('section');
  frameEl.className = 'egd-entity-frame';
  frameEl.setAttribute('data-frame-id', 'ef-1');
  const frameTitleEl = doc.createElement('span');
  frameTitleEl.className = 'egd-entity-frame-title';
  frameTitleEl.textContent = '배포 준비';
  frameEl.appendChild(frameTitleEl);
  layer.appendChild(frameEl);

  const entityPrompt = state.cardDragToChat.buildCardPrompt(frameEl, { frameId: 'ef-1' });
  assert.ok(entityPrompt.includes('[주제 프레임: 배포 준비]'), 'Entity Frame builds Korean subject context');
  assert.ok(entityPrompt.includes('Release Checklist') && entityPrompt.includes('deploy.yaml'), 'Entity Frame prompt includes member card titles');

  const entityFramesSrc = extractDeclaration('installEntityFrames');
  assert.ok(entityFramesSrc.includes('state.cardDragToChat?.findChatDropTarget'), 'installEntityFrames checks Chat drop target on drag');
  assert.ok(entityFramesSrc.includes('state.cardDragToChat?.discussCardInChat'), 'installEntityFrames invokes discussCardInChat on drop');
  assert.ok(entityFramesSrc.includes('store.moveFrameWithCards(drag.frameId, undoDx, undoDy)'), 'installEntityFrames gently returns frame & members on Chat drop');
});

test('7. Night Audit Drag-to-Chat Security, Non-Chat Side-Dock Guard, Alt/Snap Exclusivity & Dragged Card Elevation', () => {
  const { doc, win } = createFakeDom();
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  doc.documentElement.appendChild(viewport);

  // Side-Dock on the right edge (x: 1020..1440, y: 0..900) with BOTH a Brief tab (active) and a hidden Chat tab (inactive)
  const sideDockEl = doc.createElement('aside');
  sideDockEl.id = 'egd-side-dock';
  sideDockEl.getBoundingClientRect = () => ({ left: 1020, top: 0, right: 1440, bottom: 900, width: 420, height: 900 });

  const dockBriefPane = doc.createElement('article');
  dockBriefPane.id = 'egd-brief-dock';
  dockBriefPane.className = 'egd-visual-brief-card egd-side-dock-card egd-side-dock-active-pane';
  dockBriefPane.getBoundingClientRect = () => ({ left: 1020, top: 40, right: 1440, bottom: 900, width: 420, height: 860 });

  const dockChatCard = doc.createElement('article');
  dockChatCard.id = 'egd-chat-card-dock-sec';
  dockChatCard.className = 'egd-canvas-card egd-chat-card egd-side-dock-card';
  dockChatCard.hidden = true;
  dockChatCard.setAttribute('hidden', '');
  dockChatCard.getBoundingClientRect = () => ({ left: 1020, top: 40, right: 1440, bottom: 900, width: 420, height: 860 });
  const dockInput = doc.createElement('textarea');
  dockInput.className = 'egd-codex-input';
  dockInput.focus = () => {};
  dockInput.setSelectionRange = () => {};
  dockChatCard.appendChild(dockInput);

  sideDockEl.appendChild(dockBriefPane);
  sideDockEl.appendChild(dockChatCard);
  sideDockEl.contains = (node) => node === sideDockEl || node === dockBriefPane || node === dockChatCard || node === dockInput;
  doc.documentElement.appendChild(sideDockEl);

  const browserCard = doc.createElement('article');
  browserCard.id = 'egd-browser-card-sec';
  browserCard.className = 'egd-canvas-card egd-browser-card';
  browserCard.style.left = '200px';
  browserCard.style.top = '120px';
  browserCard.style.width = '640px';
  browserCard.style.height = '420px';
  browserCard.style.zIndex = '18';
  const browserHeader = doc.createElement('div');
  browserHeader.className = 'egd-card-header';
  browserCard.appendChild(browserHeader);
  layer.appendChild(browserCard);

  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    panModifier: false,
    canvasGroups: [],
    cardFullscreen: null,
    codex: { chatCardEntityId: dockChatCard.id },
    setCanvasPanTarget: (nextPan) => { state.pan = { ...nextPan }; },
    sideDock: {
      getElement: () => sideDockEl,
      getSide: () => 'right',
      reservedWidth: () => 420,
      isVisible: () => true,
      listEntries: () => [{ id: 'brief-tab', kind: 'brief' }, { id: 'chat-tab', kind: 'chat' }],
      setCollapsed: () => {},
      selectTab: () => {},
    },
    entityFrames: {
      setDropHighlight: () => {},
      updateDropTargetForCard: () => {},
    },
    agentCameraFollow: { onUserInput: () => {} },
  };

  const fnBody = `let cardDragSnapRuntime = null;\n${extractDeclaration('findSurfaceChatDropTarget')}\n${extractDeclaration('installCardDragSnapAndEdgePan')}\nreturn installCardDragSnapAndEdgePan;`;
  const install = new Function(
    'window', 'document', 'state', 'DragSnap', 'EdgePan', 'TextSanitizer', 'CanvasLayout',
    'isCardFullscreen', 'persistentEntityGeometry', 'applyPersistentEntityGeometry',
    'enterCardFocusView', 'pinCardToSideDock', 'sideDockReservedInsetsNow',
    fnBody,
  )(
    win, doc, state, DragSnap, EdgePan, TextSanitizer, { expandCanvasGroupSelection: (_g, ids) => ids },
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
    () => {},
    () => {},
    () => ({ left: 0, right: 420 }),
  );
  install(viewport, layer);

  // 1. Side-Dock showing Brief tab (even though hidden Chat tab exists in DOM & listEntries) returns null
  assert.equal(
    state.cardDragToChat.findChatDropTarget({ clientX: 1180, clientY: 320, draggedCard: browserCard }),
    null,
    'Side-Dock showing Brief tab must return null from findChatDropTarget',
  );
  // Switch Brief tab to Ontology tab -> still null
  dockBriefPane.className = 'egd-ontology-card egd-side-dock-card egd-side-dock-active-pane';
  assert.equal(
    state.cardDragToChat.findChatDropTarget({ clientX: 1180, clientY: 320, draggedCard: browserCard }),
    null,
    'Side-Dock showing Ontology tab must return null from findChatDropTarget',
  );

  // Switch Side-Dock to active visible Chat tab -> now matches #egd-side-dock
  dockBriefPane.hidden = true;
  dockBriefPane.setAttribute('hidden', '');
  dockBriefPane.className = 'egd-ontology-card egd-side-dock-card';
  dockChatCard.hidden = false;
  dockChatCard.removeAttribute('hidden');
  dockChatCard.className = 'egd-canvas-card egd-chat-card egd-side-dock-card egd-side-dock-active-pane';
  assert.equal(
    state.cardDragToChat.findChatDropTarget({ clientX: 1180, clientY: 320, draggedCard: browserCard }),
    sideDockEl,
    'Side-Dock showing active visible Chat pane matches #egd-side-dock',
  );
  // Pointer over Side-Dock header strip above active Chat pane (y=16 < pane top=40) returns null
  assert.equal(
    state.cardDragToChat.findChatDropTarget({ clientX: 1180, clientY: 16, draggedCard: browserCard }),
    null,
    'Pointer outside active Chat pane rect returns null',
  );

  // 2. Full Secret & PII Redaction: Browser URL strips user:pass@, ?token=&api_key=&code=, and #fragment
  browserCard._browserState = {
    title: 'OAuth Callback',
    url: 'https://alice:supersecret@app.example.test/auth/callback?token=tok12345&api_key=key98765&code=oauth42#access_token=frag99',
  };
  const browserPrompt = state.cardDragToChat.buildCardPrompt(browserCard);
  assert.ok(browserPrompt.includes('https://app.example.test/auth/callback'), 'clean origin + pathname preserved');
  assert.equal(browserPrompt.includes('alice:supersecret'), false, 'URL credentials stripped');
  assert.equal(browserPrompt.includes('tok12345'), false, 'URL token query param stripped');
  assert.equal(browserPrompt.includes('key98765'), false, 'URL api_key query param stripped');
  assert.equal(browserPrompt.includes('oauth42'), false, 'URL code query param stripped');
  assert.equal(browserPrompt.includes('frag99'), false, 'URL hash fragment stripped');

  // Redact Bearer, AKIA, xoxb, gho_, github_pat_, unclosed PEM to EOF, key/secret/password, email, RRN, phone, card
  const fakeBearer = `Bearer ${'AbCdEf0123456789xyz'.repeat(2)}`;
  const fakeAkia = `AKIA${'1234567890ABCDEF'}`;
  const fakeSlack = ['xoxb', '1234567890', 'abcdef12345'].join('-');
  const fakeGho = ['gho', '1234567890abcdefghij1234'].join('_');
  const fakeGhPat = ['github', 'pat', '11ABCDEF0123456789abcdef'].join('_');
  const fakeEmail = ['ops.admin', 'corp.example'].join('@');
  const fakeRrn = ['900101', '1234567'].join('-');
  const fakePhone = ['010', '9876', '5432'].join('-');
  const fakeCard = ['4111', '2222', '3333', '4444'].join('-');
  const fakePem = ['-----BEGIN RSA PRIVATE', 'KEY-----\nMIIEpAIBAAKCAQEAunclosedSecretBody'].join(' ');

  const secMemo = doc.createElement('article');
  secMemo.className = 'egd-canvas-card egd-memo-card';
  secMemo.dataset.title = '보안 점검';
  const checkRedacted = (rawText, secretNeedle, label) => {
    secMemo._memoRecord = { text: rawText };
    const out = state.cardDragToChat.buildCardPrompt(secMemo);
    assert.equal(out.includes(secretNeedle), false, `${label} must be redacted from card prompt`);
    assert.ok(out.includes('[REDACTED]'), `${label} replaced with [REDACTED]`);
  };
  checkRedacted(`헤더 ${fakeBearer} 확인`, 'AbCdEf0123456789xyz', 'Bearer token');
  checkRedacted(`AWS ${fakeAkia} 키`, fakeAkia, 'AKIA key');
  checkRedacted(`Slack ${fakeSlack} 토큰`, fakeSlack, 'xoxb token');
  checkRedacted(`GitHub ${fakeGho} 토큰`, fakeGho, 'gho_ token');
  checkRedacted(`GitHub ${fakeGhPat} 토큰`, fakeGhPat, 'github_pat_ token');
  checkRedacted(`설정 api_key=my_secret_val_99 password="pw_secret_88" secret:shh77`, 'my_secret_val_99', 'key/secret/password assignment');
  checkRedacted(`연락처 ${fakeEmail} 문의`, fakeEmail, 'email PII');
  checkRedacted(`주민번호 ${fakeRrn} 확인`, fakeRrn, 'Korean RRN PII');
  checkRedacted(`전화 ${fakePhone} 연락`, fakePhone, 'Korean phone PII');
  checkRedacted(`카드 ${fakeCard} 결제`, fakeCard, 'payment card PII');
  checkRedacted(`키 ${fakePem}`, 'MIIEpAIBAAKCAQEAunclosedSecretBody', 'unclosed PEM private key to EOF');

  // 3. Dragged card elevates with .egd-card-dragging-over-chat (zIndex 100060) over #egd-side-dock and cleans up on Alt, blur & drop
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: browserHeader, clientX: 260, clientY: 160 });
  win.dispatchEvent({ type: 'pointermove', clientX: 1180, clientY: 320, altKey: false });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), true);
  assert.equal(browserCard.classList.contains('egd-card-dragging-over-chat'), true, 'card gets .egd-card-dragging-over-chat while hovering Side-Dock Chat');
  assert.equal(browserCard.style.zIndex, '100060', 'dragged card elevates to z-index 100060 above Side-Dock');

  // Pressing Alt activates free-drag and immediately clears BOTH .egd-chat-drop-active AND .egd-card-dragging-over-chat
  win.dispatchEvent({ type: 'keydown', key: 'Alt' });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false, 'Alt free-drag clears .egd-chat-drop-active');
  assert.equal(browserCard.classList.contains('egd-card-dragging-over-chat'), false, 'Alt free-drag clears .egd-card-dragging-over-chat');
  assert.equal(browserCard.style.zIndex, '18', 'card z-index restored when leaving chat hover');

  // Releasing with Alt held MUST NOT drop to Chat
  const dockValueBeforeAlt = dockInput.value;
  win.dispatchEvent({ type: 'pointerup', clientX: 1180, clientY: 320, altKey: true });
  assert.equal(dockInput.value, dockValueBeforeAlt, 'Alt free-drag release must NOT drop to Chat');

  // 4. Simultaneous Drag-to-Snap + Drag-to-Chat prevention on Alt release at far-right edge
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: browserHeader, clientX: 260, clientY: 160, altKey: true });
  win.dispatchEvent({ type: 'pointermove', clientX: 1430, clientY: 320, altKey: true });
  assert.equal(state.dragSnap.isActive(), false, 'Alt held suppresses snap at edge');
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false, 'Alt held suppresses chat glow at edge');
  win.dispatchEvent({ type: 'keyup', key: 'Alt' });
  assert.equal(state.dragSnap.isActive(), true, 'Releasing Alt at edge activates Drag-to-Snap');
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false, 'Simultaneous Snap + Chat glow must NEVER occur on Alt keyup');
  assert.equal(browserCard.classList.contains('egd-card-dragging-over-chat'), false);
  win.dispatchEvent({ type: 'pointercancel', clientX: 1430, clientY: 320 });

  // 5. window.blur cleans up .egd-card-dragging-over-chat and restores z-index
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: browserHeader, clientX: 260, clientY: 160 });
  win.dispatchEvent({ type: 'pointermove', clientX: 1180, clientY: 320, altKey: false });
  assert.equal(browserCard.classList.contains('egd-card-dragging-over-chat'), true);
  win.dispatchEvent({ type: 'blur' });
  assert.equal(browserCard.classList.contains('egd-card-dragging-over-chat'), false, 'window.blur cleans up .egd-card-dragging-over-chat');
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false, 'window.blur cleans up .egd-chat-drop-active');
  assert.equal(browserCard.style.zIndex, '18');
});
