/**
 * egdesk-wave68b-audit14-overlay-races-and-toast-fixes.test.mjs
 *
 * Wave 68 Lane 68B Verification Suite — 14th Independent Blind Audit Overlay JS & CSS Fixes:
 *   - W68B-1 [P1-1]: rectOf cache bypass for auto-sized cards (!hasInlineW || !hasInlineH),
 *                    (styleW, styleH, collapsed) exact cache hit key, _egdRectSizeDirty
 *                    invalidation in applyPersistentEntityGeometry and collapse toggles,
 *                    0 forced layout reads across 15 pure drag ticks, and W15-01 Chat clamp.
 *   - W68B-2 [P1-2]: Module-scope chatSearchDebounceTimer cleared on setActiveHost,
 *                    chatView.unmount, and overlay replacement; triggerThreadSearch guards
 *                    activeHost, chatOverlayEl, and searchInput.isConnected.
 *   - W68B-3 [P1-5]: Receipts tab respects explicit order=asc ('기록순') even when ok/tool
 *                    filters are active, and sends order=desc ONLY when order === 'desc'.
 *   - W68B-4 [P1-6p2]: Collapsed entity frame 4px drag threshold prevents 1–3px click jitter
 *                    from shifting frame without undo; >=4px drag moves cleanly and writes
 *                    egdJustDragged + egdJustDraggedAt cleared after 260ms.
 *   - W68B-5 [P1-7p2]: selectBoardProjection clears expandedByActionFrameIds on board switch
 *                    (preserves on same-board focus); installEscapeLayers entity-frame-expand
 *                    dismiss() returns 'step' when more expanded frames remain and true when
 *                    the last expanded frame collapses.
 *   - W68B-6 [P2-3b/c]: Live desk_arrange storyline clamps planned cards to >= 240x150 before
 *                    planJointCardCollisionRepair (0 post-apply overlaps) and recomputes
 *                    storylineMeta.bounds + lanes from final post-shift/post-repair placements.
 *   - W68B-7 [P2-4]: Staleness guard (activeHost + chatOverlayEl + chatContextSeq) on
 *                    assistant "온톨로지 제안" button AND handleFeedTurn post-loadThreads
 *                    helper.textContent updates.
 *   - W68B-8 [P1-8]: .egd-vpc-source-toast and [hidden] CSS strictly after L17856 inside
 *                    EGD-DESIGN-V9-VISQAFIX, 0B Frozen Contract #1 diff, 100% DSN-03 tokens.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as BridgePort from '../overlay/resources/EGDeskBridgePort.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import * as VisualAudit from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import {
  mediaApplies,
  readCssRules,
  readRootProperties,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const SURFACE_JS = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const SURFACE_CSS = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

function sliceBetween(src, startMark, endMark) {
  const from = src.indexOf(startMark);
  assert.ok(from >= 0, `start marker missing: ${startMark}`);
  const to = src.indexOf(endMark, from + startMark.length);
  assert.ok(to > from, `end marker missing: ${endMark}`);
  return src.slice(from, to);
}

function extractBalancedBlock(src, startPrefix) {
  const start = src.indexOf(startPrefix);
  assert.ok(start >= 0, `prefix missing: ${startPrefix}`);
  let i = src.indexOf('(', start);
  assert.ok(i > start, `paren missing for: ${startPrefix}`);
  let pDepth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === '(') pDepth += 1;
    else if (src[i] === ')') {
      pDepth -= 1;
      if (pDepth === 0) { i += 1; break; }
    }
  }
  i = src.indexOf('{', i);
  assert.ok(i > start, `brace missing for: ${startPrefix}`);
  let depth = 0;
  let inStr = null;
  let esc = false;
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i);
      i = nl < 0 ? src.length : nl;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed block: ${startPrefix}`);
}

function flushMicrotasks(turns = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < turns; i += 1) p = p.then(() => {});
  return p;
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createStrictMockDom() {
  let sinkViolations = 0;
  let activeElement = null;
  const byId = new Map();
  const windowListeners = new Map();

  const failSink = (kind) => {
    sinkViolations += 1;
    throw new Error(`Unsafe HTML sink invoked: ${kind}`);
  };

  function matchesSimple(node, sel) {
    let s = sel.trim();
    if (!s) return false;
    if (s.startsWith('#')) return node.id === s.slice(1);
    const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
    let m;
    while ((m = attrRe.exec(s))) {
      const [, attrName, attrVal] = m;
      const actual = attrName === 'type'
        ? (node.type || node.getAttribute('type'))
        : (attrName === 'value' ? (node.value || node.getAttribute('value')) : node.getAttribute(attrName));
      if (attrVal === undefined) {
        if (actual === null || actual === undefined) return false;
      } else if (actual !== attrVal) {
        return false;
      }
    }
    s = s.replace(attrRe, '');
    if (!s) return true;
    if (s.startsWith('.')) {
      return s.split('.').filter(Boolean).every((c) => node.classList.contains(c));
    }
    if (s.includes('.')) {
      const [tagPart, ...classes] = s.split('.');
      if (tagPart && node.localName !== tagPart.toLowerCase()) return false;
      return classes.every((c) => node.classList.contains(c));
    }
    return node.localName === s.toLowerCase();
  }

  function matchesSelector(node, selector) {
    const parts = selector.split(',').map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      const directChild = part.includes('>');
      if (directChild) {
        const segs = part.split('>').map((p) => p.trim()).filter(Boolean);
        if (segs.length === 2) {
          if (matchesSimple(node, segs[1]) && node.parentNode && matchesSimple(node.parentNode, segs[0])) {
            return true;
          }
          continue;
        }
      }
      const tokens = part.split(/\s+/).filter(Boolean);
      if (tokens.length === 1) {
        if (matchesSimple(node, tokens[0])) return true;
      } else if (tokens.length >= 2) {
        if (!matchesSimple(node, tokens[tokens.length - 1])) continue;
        let cur = node.parentNode;
        let idx = tokens.length - 2;
        while (cur && idx >= 0) {
          if (matchesSimple(cur, tokens[idx])) idx -= 1;
          cur = cur.parentNode;
        }
        if (idx < 0) return true;
      }
    }
    return false;
  }

  function createElement(tag) {
    const localName = String(tag || 'div').toLowerCase();
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const dataset = {};
    let text = '';
    const classSet = () => new Set(String(node.className || '').split(/\s+/).filter(Boolean));

    const node = {
      nodeType: 1,
      localName,
      tagName: localName.toUpperCase(),
      id: '',
      className: '',
      type: localName === 'button' ? 'submit' : '',
      name: '',
      value: '',
      placeholder: '',
      rows: 1,
      checked: false,
      disabled: false,
      readOnly: false,
      hidden: false,
      selected: false,
      title: '',
      scrollTop: 0,
      scrollHeight: 400,
      clientHeight: 200,
      style: {},
      dataset,
      children,
      parentNode: null,
      get parentElement() { return this.parentNode; },
      ownerDocument: null,
      get isConnected() {
        let cur = node;
        while (cur) {
          if (cur === doc.documentElement || cur === doc.body) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      get firstChild() { return children[0] || null; },
      get textContent() {
        if (children.length === 0) return text;
        return children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
        text = String(v ?? '');
      },
      get innerHTML() { return ''; },
      set innerHTML(_v) { failSink('innerHTML'); },
      get outerHTML() { return ''; },
      set outerHTML(_v) { failSink('outerHTML'); },
      insertAdjacentHTML() { failSink('insertAdjacentHTML'); },
      classList: {
        contains(c) { return classSet().has(c); },
        add(...cs) {
          const s = classSet();
          for (const c of cs) if (c) s.add(c);
          node.className = Array.from(s).join(' ');
        },
        remove(...cs) {
          const s = classSet();
          for (const c of cs) s.delete(c);
          node.className = Array.from(s).join(' ');
        },
        toggle(c, force) {
          const s = classSet();
          const next = force === undefined ? !s.has(c) : Boolean(force);
          if (next) s.add(c); else s.delete(c);
          node.className = Array.from(s).join(' ');
          return next;
        },
      },
      setAttribute(name, val) {
        const str = String(val);
        attrs.set(name, str);
        if (name === 'id') { node.id = str; byId.set(str, node); }
        if (name === 'class') node.className = str;
        if (name === 'title') node.title = str;
        if (name === 'hidden') node.hidden = true;
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          dataset[camel] = str;
        }
      },
      getAttribute(name) {
        if (name === 'id') return node.id || null;
        if (name === 'class') return node.className || null;
        if (name === 'title') return node.title || attrs.get('title') || null;
        return attrs.has(name) ? attrs.get(name) : null;
      },
      hasAttribute(name) {
        if (name === 'id') return Boolean(node.id);
        return attrs.has(name);
      },
      removeAttribute(name) {
        attrs.delete(name);
        if (name === 'id') { byId.delete(node.id); node.id = ''; }
        if (name === 'hidden') node.hidden = false;
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete dataset[camel];
        }
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        child.ownerDocument = doc;
        children.push(child);
        if (child.id) byId.set(child.id, child);
        if (localName === 'select' && child.localName === 'option') {
          if (child.selected || !node.value) node.value = child.value;
        }
        return child;
      },
      insertBefore(child, ref) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        child.ownerDocument = doc;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, child);
        else children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) {
          children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
      },
      replaceChildren(...next) {
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
        for (const ch of next) node.appendChild(ch);
      },
      contains(target) {
        if (target === node) return true;
        return children.some((c) => c.contains?.(target));
      },
      matches(sel) { return matchesSelector(node, sel); },
      closest(sel) {
        let cur = node;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (matchesSelector(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        const evt = ev && typeof ev === 'object' ? ev : { type: String(ev || '') };
        evt.target = evt.target || node;
        evt.currentTarget = node;
        let prevented = false;
        evt.preventDefault = evt.preventDefault || (() => { prevented = true; evt.defaultPrevented = true; });
        evt.stopPropagation = evt.stopPropagation || (() => { evt._stopped = true; });
        const set = listeners.get(evt.type);
        if (set) {
          for (const fn of Array.from(set)) fn(evt);
        }
        if (evt.bubbles && node.parentNode && !evt._stopped) {
          node.parentNode.dispatchEvent(evt);
        }
        return !prevented;
      },
      click() {
        if (node.disabled) return;
        node.dispatchEvent({ type: 'click', bubbles: true });
        if (localName === 'button' && node.type === 'submit') {
          let cur = node.parentNode;
          while (cur) {
            if (cur.localName === 'form') {
              cur.dispatchEvent({ type: 'submit', bubbles: true });
              break;
            }
            cur = cur.parentNode;
          }
        }
      },
      focus() { activeElement = node; },
      scrollIntoView() {},
      getBoundingClientRect() {
        return {
          left: Number.parseFloat(node.style.left) || 0,
          top: Number.parseFloat(node.style.top) || 0,
          width: Number.parseFloat(node.style.width) || 320,
          height: Number.parseFloat(node.style.height) || 200,
        };
      },
    };
    return node;
  }

  let doc = null;
  const documentElement = createElement('html');
  const body = createElement('body');
  doc = {
    documentElement,
    body,
    get activeElement() { return activeElement; },
    set activeElement(el) { activeElement = el; },
    createElement,
    createElementNS: (_ns, tag) => createElement(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    getElementById: (id) => {
      const hit = byId.get(id);
      if (hit && hit.isConnected) return hit;
      return documentElement.querySelector(`#${id}`);
    },
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  documentElement.ownerDocument = doc;
  body.ownerDocument = doc;
  documentElement.appendChild(body);

  class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  const win = {
    document: doc,
    CustomEvent,
    navigator: { clipboard: { writeText: async () => {} } },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { windowListeners.get(type)?.delete(fn); },
    dispatchEvent(ev) {
      for (const fn of Array.from(windowListeners.get(ev.type) || [])) fn(ev);
      return true;
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    requestAnimationFrame: (fn) => { fn(Date.now()); return 1; },
    cancelAnimationFrame() {},
  };
  doc.defaultView = win;

  return { doc, win, body, documentElement, getSinkViolations: () => sinkViolations };
}

function createVpcSandbox({ dom, fetchImpl, setTimeoutImpl, clearTimeoutImpl }) {
  const vpcStart = SURFACE_JS.indexOf('  // Calm Virtual PC host state & P15 provenance helper');
  const vpcEnd = SURFACE_JS.indexOf('  async function syncVisualBriefFromBridge', vpcStart);
  assert.ok(vpcStart > 0 && vpcEnd > vpcStart);
  const vpcSlice = SURFACE_JS.slice(vpcStart, vpcEnd);

  const hud = dom.doc.createElement('div');
  hud.setAttribute('id', 'egd-hud');
  const hudBody = dom.doc.createElement('div');
  hudBody.setAttribute('id', 'egd-hud-body');
  hud.appendChild(hudBody);
  dom.body.appendChild(hud);

  const rail = dom.doc.createElement('div');
  rail.setAttribute('id', 'egd-desk-rail');
  const railLeft = dom.doc.createElement('div');
  railLeft.className = 'egd-rail-left';
  rail.appendChild(railLeft);
  dom.body.appendChild(rail);

  const state = {
    hudOpen: true,
    hudApp: 'chat',
    activeAgendaId: 'agenda-default',
    codex: { chatDockMode: 'drawer' },
  };
  const escapeStack = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });

  const sandbox = {
    window: dom.win,
    document: dom.doc,
    navigator: dom.win.navigator,
    CustomEvent: dom.win.CustomEvent,
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Promise,
    JSON,
    RegExp,
    Error,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout: setTimeoutImpl || ((fn, ms) => {
      const h = globalThis.setTimeout(fn, ms);
      h?.unref?.();
      return h;
    }),
    clearTimeout: clearTimeoutImpl || globalThis.clearTimeout,
    state,
    BRIDGE_PORT_MODULE: BridgePort,
    ESCAPE_LAYER_STACK: EscapeLayerStack,
    TextSanitizer,
    deskBridgeFetchJson: async (endpoint, opts = {}) => {
      const f = opts.fetchImpl || fetchImpl;
      return f(endpoint, opts);
    },
    boardNotice: () => {},
    registerEscapeLayer: (layer) => {
      const id = escapeStack.push(layer);
      return () => escapeStack.remove(id);
    },
    unregisterEscapeLayer: (id) => escapeStack.remove(id),
    activeAgendaRecord: () => ({ id: state.activeAgendaId }),
  };

  vm.runInNewContext(`${vpcSlice}\nglobalThis.__vpcHost = state.vpcHost;\n`, sandbox);
  return { vpcHost: sandbox.__vpcHost, state, hud, hudBody, railLeft };
}

// ============================================================================
// 1. W68B-1 [P1-1]: rectOf Cache Invalidation & Auto-Height / Collapse Accuracy
// ============================================================================

test('W68B-1 [P1-1]: rectOf bypasses cache for auto-sized cards, keys cache on (styleW, styleH, collapsed), invalidates on geometry/collapse changes, and preserves 0-reflow drag + Chat 420px clamp', () => {
  const rectOfSrc = sliceBetween(SURFACE_JS, '    const rectOf = node => {', '    // W10-07:');
  const applyGeomSrc = extractBalancedBlock(SURFACE_JS, '  function applyPersistentEntityGeometry(');

  let layoutReads = 0;
  const persistentEntityGeometry = (node) => ({
    x: Number.parseFloat(node.style.left) || 0,
    y: Number.parseFloat(node.style.top) || 0,
    width: Number.parseFloat(node.style.width) || 260,
    height: Number.parseFloat(node.style.height) || 120,
  });

  const { rectOf, applyPersistentEntityGeometry } = new Function(
    'persistentEntityGeometry',
    'isCardFullscreen',
    'CanvasLayout',
    `let cardZ = 10;\n${applyGeomSrc}\n${rectOfSrc}\nreturn { rectOf, applyPersistentEntityGeometry };`,
  )(persistentEntityGeometry, () => false, CanvasLayout);

  const makeCard = ({ id, x = 100, y = 100, styleW = '360px', styleH = '240px', ow = 360, oh = 240, boxSizing = 'border-box', collapsed = false }) => {
    let liveOw = ow;
    let liveOh = oh;
    const classes = new Set(['egd-canvas-card']);
    if (collapsed) classes.add('egd-card-collapsed');
    const card = {
      id,
      isConnected: true,
      style: { left: `${x}px`, top: `${y}px`, width: styleW, height: styleH },
      classList: {
        contains: (c) => classes.has(c),
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, f) => {
          const on = f === undefined ? !classes.has(c) : Boolean(f);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
      },
      get offsetWidth() { layoutReads += 1; return liveOw; },
      get offsetHeight() { layoutReads += 1; return liveOh; },
      setLiveSize(w, h) { liveOw = w; liveOh = h; },
      ownerDocument: {
        defaultView: {
          getComputedStyle: () => {
            layoutReads += 1;
            return {
              boxSizing,
              borderLeftWidth: '1px',
              borderRightWidth: '1px',
              borderTopWidth: '1px',
              borderBottomWidth: '1px',
              paddingLeft: '0px',
              paddingRight: '0px',
              paddingTop: '0px',
              paddingBottom: '0px',
            };
          },
        },
      },
    };
    return card;
  };

  // A) Auto-height memo/approval card (style.height = '' or 'auto') bypasses cache completely
  const autoMemo = makeCard({ id: 'memo-auto', styleW: '300px', styleH: '', ow: 300, oh: 180 });
  assert.equal(rectOf(autoMemo).height, 180);
  assert.equal(autoMemo._egdCachedRectSize, undefined, 'auto-height card must NOT populate _egdCachedRectSize');
  autoMemo.setLiveSize(300, 390);
  assert.equal(rectOf(autoMemo).height, 390, 'growing auto-height card reads fresh height immediately');
  autoMemo.style.height = 'auto';
  autoMemo.setLiveSize(300, 520);
  assert.equal(rectOf(autoMemo).height, 520, 'height:auto card bypasses cache and tracks growth to 520px');

  // B) Transitioning from fixed inline size -> auto-height deletes stale cache
  const fixedToAuto = makeCard({ id: 'card-trans', styleW: '360px', styleH: '260px', ow: 360, oh: 260 });
  assert.equal(rectOf(fixedToAuto).height, 260);
  assert.equal(fixedToAuto._egdCachedRectSize.collapsed, false);
  fixedToAuto.style.height = '';
  fixedToAuto.setLiveSize(360, 440);
  assert.equal(rectOf(fixedToAuto).height, 440, 'switching from fixed to auto-height clears stale cache');
  assert.equal(fixedToAuto._egdCachedRectSize, undefined);

  // C) Fixed inline card caches (styleW, styleH, collapsed): 0 forced reads across 15 X/Y drag ticks
  const dragCard = makeCard({ id: 'card-drag', styleW: '400px', styleH: '260px', ow: 400, oh: 260 });
  assert.equal(rectOf(dragCard).width, 400);
  assert.equal(dragCard._egdCachedRectSize.collapsed, false);
  layoutReads = 0;
  for (let i = 1; i <= 15; i += 1) {
    applyPersistentEntityGeometry(dragCard, { x: 100 + i * 10, y: 120 + i * 4, width: 400, height: 260 });
    const r = rectOf(dragCard);
    assert.equal(r.x, 100 + i * 10);
    assert.equal(r.width, 400);
    assert.equal(r.height, 260);
  }
  assert.equal(layoutReads, 0, 'pure drag with unchanged inline width/height performs 0 forced layout reads');

  // D) Collapse toggle invalidates cache even when inline styleW/styleH unchanged
  dragCard.classList.add('egd-card-collapsed');
  dragCard.setLiveSize(400, 310);
  layoutReads = 0;
  const collapsedRect = rectOf(dragCard);
  assert.ok(layoutReads > 0, 'toggling .egd-card-collapsed forces cache miss and fresh read');
  assert.equal(collapsedRect.height, 310);
  assert.equal(dragCard._egdCachedRectSize.collapsed, true);

  // Expanding back also forces cache miss
  dragCard.classList.remove('egd-card-collapsed');
  dragCard.setLiveSize(400, 260);
  layoutReads = 0;
  const expandedRect = rectOf(dragCard);
  assert.ok(layoutReads > 0, 'removing .egd-card-collapsed forces cache miss');
  assert.equal(expandedRect.height, 260);
  assert.equal(dragCard._egdCachedRectSize.collapsed, false);

  // E) applyPersistentEntityGeometry width/height changes invalidate rectOf cache via styleW/styleH mismatch (while keeping base off-identity body intact)
  layoutReads = 0;
  applyPersistentEntityGeometry(dragCard, { width: 440 });
  dragCard.setLiveSize(440, 260);
  assert.equal(rectOf(dragCard).width, 440);
  assert.ok(layoutReads > 0, 'changing inline width via applyPersistentEntityGeometry forces rectOf cache miss');
  assert.equal(dragCard._egdCachedRectSize.styleW, 440, 'rectOf updates cached styleW after resize');

  // F) W15-01 border-box Chat 420px min-height clamp preserved
  const chatCard = makeCard({ id: 'chat-clamp', styleW: '360px', styleH: '380px', ow: 360, oh: 420, boxSizing: 'border-box' });
  assert.equal(rectOf(chatCard).height, 420);

  // G) Static parity: all 4 collapse-toggle sites in surface JS mark _egdRectSizeDirty = true
  const dirtyMatches = SURFACE_JS.match(/_egdRectSizeDirty\s*=\s*true/g) || [];
  assert.ok(dirtyMatches.length >= 4, `expected >= 4 _egdRectSizeDirty collapse-toggle invalidation sites (got ${dirtyMatches.length})`);
});

// ============================================================================
// 2. W68B-2 [P1-2]: Orphaned VPC Chat searchDebounceTimer Race
// ============================================================================

test('W68B-2 [P1-2]: Orphaned VPC chat searchDebounceTimer is cancelled on host switch & unmount and triggerThreadSearch guards detached/stale overlays', async () => {
  const dom = createStrictMockDom();
  const requests = [];
  const pendingTimers = new Map();
  let nextTimerId = 1;

  const fakeSetTimeout = (fn, ms) => {
    const id = nextTimerId++;
    pendingTimers.set(id, { fn, ms, cleared: false });
    return id;
  };
  const fakeClearTimeout = (id) => {
    const entry = pendingTimers.get(id);
    if (entry) {
      entry.cleared = true;
      pendingTimers.delete(id);
    }
  };
  const flushTimers = () => {
    for (const [id, entry] of Array.from(pendingTimers.entries())) {
      pendingTimers.delete(id);
      if (!entry.cleared) entry.fn();
    }
  };

  const sessions = [
    { vpcId: 'vpc:alpha', label: 'Alpha VPC', status: 'active' },
    { vpcId: 'vpc:beta', label: 'Beta VPC', status: 'active' },
  ];
  const fetchImpl = async (endpoint) => {
    requests.push(endpoint);
    if (endpoint.startsWith('/v1/vpc/sessions?')) return { ok: true, sessions };
    if (endpoint === '/v1/vpc/sessions') return { ok: true, sessions };
    if (endpoint.includes('/threads?')) {
      const m = endpoint.match(/\/v1\/vpc\/sessions\/([^/]+)\/threads/);
      const vid = decodeURIComponent(m[1]);
      return {
        ok: true,
        status: 'active',
        total: 1,
        matchedTotal: 1,
        hasMore: false,
        threads: [{ clientThreadId: `${vid}-th-1`, title: `${vid} thread`, messageCount: 1 }],
      };
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'hello', seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({
    dom,
    fetchImpl,
    setTimeoutImpl: fakeSetTimeout,
    clearTimeoutImpl: fakeClearTimeout,
  });

  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:alpha');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const alphaOverlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const alphaSearch = alphaOverlay.querySelector('.egd-vpc-chat-search-input');
  assert.ok(alphaSearch, 'alpha search input mounted');

  // 1) Schedule 120ms debounce on vpc:alpha, then switch to vpc:beta before it fires!
  requests.length = 0;
  alphaSearch.value = 'leaked-alpha-query';
  alphaSearch.dispatchEvent({ type: 'input', bubbles: true });
  assert.equal(pendingTimers.size, 1, 'debounce timer scheduled on input');

  vpcHost.setActiveHost('vpc:beta');
  assert.equal(pendingTimers.size, 0, 'setActiveHost clears pending chatSearchDebounceTimer immediately');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  // Flush any remaining timers -> zero alpha search queries may fire!
  flushTimers();
  await flushMicrotasks();
  assert.equal(
    requests.some((r) => r.includes('leaked-alpha-query')),
    false,
    'switching host cancels alpha search debounce (0 leaked search requests)',
  );

  // Even if stale Enter is dispatched on detached alphaSearch, guard blocks it completely!
  requests.length = 0;
  alphaSearch.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true });
  await flushMicrotasks();
  assert.equal(requests.length, 0, 'detached alphaSearch Enter is blocked by activeHost/overlay/isConnected guard');

  // 2) Active host debounce works normally when still mounted on vpc:beta
  const betaOverlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const betaSearch = betaOverlay.querySelector('.egd-vpc-chat-search-input');
  betaSearch.value = 'beta-filter';
  betaSearch.dispatchEvent({ type: 'input', bubbles: true });
  assert.equal(pendingTimers.size, 1);
  flushTimers();
  await flushMicrotasks();
  assert.ok(
    requests.some((r) => r.includes('vpc%3Abeta/threads') && r.includes('q=beta-filter')),
    'connected active host search debounce fires cleanly',
  );

  // 3) Unmounting mid-debounce clears the timer so zero orphan requests fire after unmount
  requests.length = 0;
  betaSearch.value = 'orphan-after-unmount';
  betaSearch.dispatchEvent({ type: 'input', bubbles: true });
  assert.equal(pendingTimers.size, 1);
  vpcHost.chatView.unmount();
  assert.equal(pendingTimers.size, 0, 'chatView.unmount() cancels chatSearchDebounceTimer');
  flushTimers();
  await flushMicrotasks();
  assert.equal(requests.length, 0, '0 search requests fire after unmount');
  assert.equal(dom.getSinkViolations(), 0);
});

// ============================================================================
// 3. W68B-3 [P1-5]: Receipts Tab Explicit order=asc Respected With Filters
// ============================================================================

test('W68B-3 [P1-5]: Receipts tab respects explicit order=asc ("기록순") with ok/tool filters and sends order=desc only when desc is selected', async () => {
  const dom = createStrictMockDom();
  const receiptQueries = [];

  const fetchImpl = async (endpoint) => {
    if (endpoint.includes('/receipts')) receiptQueries.push(endpoint);
    if (endpoint.startsWith('/v1/vpc/sessions')) {
      return { ok: true, sessions: [{ vpcId: 'vpc:rcpt-1', label: 'Receipt VPC', status: 'active' }] };
    }
    if (endpoint.startsWith('/v1/vpc/proposals')) {
      return { ok: true, proposals: [], pendingCount: 0 };
    }
    if (endpoint.includes('/receipts')) {
      return {
        ok: true,
        receipts: [
          { ts: 1000, vpcId: 'vpc:rcpt-1', tool: 'file_read', ok: false, code: 'PATH_NOT_PERMITTED', bytesFed: 0 },
          { ts: 2000, vpcId: 'vpc:rcpt-1', tool: 'file_read', ok: true, bytesFed: 120 },
        ],
        summary: { total: 2, allowed: 1, denied: 1, redacted: 0, totalBytes: 120 },
      };
    }
    return { ok: true };
  };

  const { vpcHost } = createVpcSandbox({ dom, fetchImpl });

  // 1) Open Receipts tab with explicit order='asc' (default '기록순') and NO filters
  await vpcHost.openManager({ tab: 'receipts', receiptsOrder: 'asc', fetchImpl });
  assert.equal(receiptQueries.at(-1), '/v1/vpc/receipts?limit=100', 'unfiltered asc keeps backward-compatible /v1/vpc/receipts?limit=100');

  const panel = dom.doc.querySelector('.egd-vpc-manager-panel');
  assert.ok(panel);

  // 2) Filter by ok=false while order is still 'asc' -> MUST send order=asc (NEVER order=desc!)
  const outcomeSel = panel.querySelector('.egd-vpc-receipts-outcome-filter');
  outcomeSel.value = 'false';
  outcomeSel.dispatchEvent({ type: 'change' });
  await flushMicrotasks();
  const q1 = receiptQueries.at(-1);
  assert.ok(q1.includes('ok=false'), `expected ok=false in ${q1}`);
  assert.ok(q1.includes('order=asc'), `explicit asc with ok filter must send order=asc (got ${q1})`);
  assert.equal(q1.includes('order=desc'), false, `explicit asc must NEVER be inverted to order=desc (got ${q1})`);

  // 3) Also filter by tool=file_read while order is 'asc' -> STILL order=asc!
  const toolSel = panel.querySelector('.egd-vpc-receipts-tool-filter');
  toolSel.value = 'file_read';
  toolSel.dispatchEvent({ type: 'change' });
  await flushMicrotasks();
  const q2 = receiptQueries.at(-1);
  assert.ok(q2.includes('ok=false') && q2.includes('tool=file_read'), `expected both filters in ${q2}`);
  assert.ok(q2.includes('order=asc'), `expected order=asc in ${q2}`);
  assert.equal(q2.includes('order=desc'), false, `expected no order=desc in ${q2}`);

  // 4) Explicitly switch order selector to 'desc' -> sends order=desc
  const orderSel = panel.querySelector('.egd-vpc-receipts-order-filter');
  orderSel.value = 'desc';
  orderSel.dispatchEvent({ type: 'change' });
  await flushMicrotasks();
  const q3 = receiptQueries.at(-1);
  assert.ok(q3.includes('order=desc') && q3.includes('ok=false') && q3.includes('tool=file_read'), `expected desc + filters in ${q3}`);

  // 5) Switch order selector BACK to 'asc' -> reverts to order=asc even with filters active!
  const orderSel2 = dom.doc.querySelector('.egd-vpc-receipts-order-filter');
  orderSel2.value = 'asc';
  orderSel2.dispatchEvent({ type: 'change' });
  await flushMicrotasks();
  const q4 = receiptQueries.at(-1);
  assert.ok(q4.includes('order=asc'), `switching back to 기록순 restores order=asc (got ${q4})`);
  assert.equal(q4.includes('order=desc'), false, `no order=desc after switching back to asc (got ${q4})`);
  assert.equal(dom.getSinkViolations(), 0);
});

// ============================================================================
// 4. W68B-4 [P1-6 part 2]: Collapsed Entity Frame 4px Drag Threshold & Timestamp Guard
// ============================================================================

test('W68B-4 [P1-6p2]: Collapsed entity frame ignores 1–3px click jitter (0 stepFrameDrag calls, 0px shift) and >=4px drag sets egdJustDragged + egdJustDraggedAt (260ms cleanup)', () => {
  const dom = createStrictMockDom();
  const container = dom.doc.createElement('div');
  dom.body.appendChild(container);

  const rects = new Map([['c1', { x: 120, y: 120, width: 320, height: 220 }]]);
  const store = EntityFrames.createEntityFrameStore({
    getCardRect: (cid) => rects.get(cid) || null,
    setCardPosition: (cid, x, y) => {
      const cur = rects.get(cid);
      if (cur) rects.set(cid, { ...cur, x, y });
    },
  });
  store.promoteSubjectToFrame({
    frameId: 'ef-w68b-drag',
    subjectId: 'subj-drag',
    label: '접힌 프레임 드래그',
    cardIds: ['c1'],
    layerDescription: '클릭 지터 방어 검증',
    bounds: { x: 100, y: 100, width: 420, height: 280 },
  });

  const ctrl = EntityFrames.createEntityFrameController(dom.doc, { store, container });
  ctrl.syncAll();
  ctrl.toggleCollapse('ef-w68b-drag', true);

  let stepCalls = 0;
  const wrappedCtrl = {
    ...ctrl,
    stepFrameDrag(...args) {
      stepCalls += 1;
      return ctrl.stepFrameDrag(...args);
    },
  };

  const scheduledTimers = [];
  const frameDragSlice = sliceBetween(
    SURFACE_JS,
    '    let draggingFrame = null;',
    "\n    framesLayer.addEventListener('pointerdown', onFramePointerDown);",
  );
  const state = { zoom: 1, canvasConnectors: null, cardDragToChat: null, canvasLayoutHistory: null };
  const dragApi = new Function(
    'document', 'state', 'store', 'controller', 'CanvasLayout',
    'persistentEntityGeometry', 'persistEntityFrames', 'scheduleSpatialBriefCardEdgesRefresh',
    'setTimeout',
    `let destroyed = false;\n${frameDragSlice}\nreturn { onFramePointerDown, onFramePointerMove, onFramePointerUp };`,
  )(
    dom.doc,
    state,
    store,
    wrappedCtrl,
    null,
    () => ({ x: 120, y: 120, width: 320, height: 220 }),
    () => {},
    () => {},
    (fn, ms) => {
      scheduledTimers.push({ fn, ms });
      return { unref() {} };
    },
  );

  const rootEl = ctrl.getElement('ef-w68b-drag');
  const summaryEl = rootEl.querySelector('[data-testid="entity-frame-summary"]');
  const initialBounds = { ...store.getFrame('ef-w68b-drag').bounds };

  // 1) 1–3px click jitter on collapsed frame: 0 stepFrameDrag calls, 0px shift, no egdJustDraggedAt
  dragApi.onFramePointerDown({ button: 0, clientX: 200, clientY: 200, target: summaryEl, altKey: false, preventDefault() {}, stopPropagation() {} });
  dragApi.onFramePointerMove({ clientX: 202, clientY: 201, altKey: false }); // dist = 2.24px < 4
  dragApi.onFramePointerMove({ clientX: 203, clientY: 202, altKey: false }); // dist = 3.61px < 4
  dragApi.onFramePointerUp({ type: 'pointerup' });
  assert.equal(stepCalls, 0, '1–3px jitter on collapsed frame must NOT invoke stepFrameDrag');
  assert.deepEqual(store.getFrame('ef-w68b-drag').bounds, initialBounds, 'collapsed frame shifted 0px on click jitter');
  assert.equal(rootEl.dataset.egdJustDragged, undefined);
  assert.equal(rootEl.dataset.egdJustDraggedAt, undefined);

  // Genuine click expands collapsed frame
  summaryEl.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(store.getFrame('ef-w68b-drag').collapsed, false, 'genuine click expands after <4px jitter');

  // 2) Re-collapse & drag >= 4px -> shifts cleanly from startClientX/Y and sets egdJustDragged + egdJustDraggedAt (260ms)
  ctrl.toggleCollapse('ef-w68b-drag', true);
  stepCalls = 0;
  const beforeDrag = { ...store.getFrame('ef-w68b-drag').bounds };
  dragApi.onFramePointerDown({ button: 0, clientX: 300, clientY: 300, target: summaryEl, altKey: false, preventDefault() {}, stopPropagation() {} });
  dragApi.onFramePointerMove({ clientX: 302, clientY: 301, altKey: false }); // < 4px -> ignored
  assert.equal(stepCalls, 0, 'still 0 stepFrameDrag before crossing 4px threshold');
  dragApi.onFramePointerMove({ clientX: 345, clientY: 330, altKey: false }); // dist >= 4 -> moves!
  assert.equal(stepCalls, 1, 'stepFrameDrag called once threshold crossed');
  const tBefore = Date.now();
  dragApi.onFramePointerUp({ type: 'pointerup' });
  const tAfter = Date.now();

  assert.equal(store.getFrame('ef-w68b-drag').bounds.x, beforeDrag.x + 45, 'exact +45px shift from pointerdown origin');
  assert.equal(store.getFrame('ef-w68b-drag').bounds.y, beforeDrag.y + 30, 'exact +30px shift from pointerdown origin');
  assert.equal(rootEl.dataset.egdJustDragged, '1');
  const stampedAt = Number(rootEl.dataset.egdJustDraggedAt);
  assert.ok(Number.isFinite(stampedAt) && stampedAt >= tBefore && stampedAt <= tAfter, 'egdJustDraggedAt records valid Date.now() timestamp');
  assert.equal(scheduledTimers.length, 1);
  assert.equal(scheduledTimers[0].ms, 260, 'cleanup timer uses 260ms window matching Lane 68A timestamp guard');

  // Trailing click right after pointerup is suppressed
  summaryEl.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(store.getFrame('ef-w68b-drag').collapsed, true, 'trailing click after >=4px drag never expands frame');

  // Running the 260ms cleanup timer removes BOTH egdJustDragged and egdJustDraggedAt
  scheduledTimers[0].fn();
  assert.equal(rootEl.dataset.egdJustDragged, undefined);
  assert.equal(rootEl.dataset.egdJustDraggedAt, undefined);

  // 3) Expanded frame header drag moves immediately without 4px lock
  ctrl.toggleCollapse('ef-w68b-drag', false);
  const headerEl = rootEl.querySelector('.egd-entity-frame-header');
  stepCalls = 0;
  dragApi.onFramePointerDown({ button: 0, clientX: 100, clientY: 100, target: headerEl, altKey: false, preventDefault() {}, stopPropagation() {} });
  dragApi.onFramePointerMove({ clientX: 102, clientY: 101, altKey: false });
  dragApi.onFramePointerUp({ type: 'pointerup' });
  assert.equal(stepCalls, 1, 'expanded frame header drag remains responsive immediately');

  ctrl.destroy();
});

// ============================================================================
// 5. W68B-5 [P1-7 part 2]: expandedByActionFrameIds Board-Switch Scope & Escape 'step'
// ============================================================================

test('W68B-5 [P1-7p2]: selectBoardProjection clears expandedByActionFrameIds on board switch and entity-frame-expand dismiss() returns "step" then true', () => {
  // Part A: Production selectBoardProjection
  const selectSrc = extractBalancedBlock(SURFACE_JS, '  function selectBoardProjection(');
  const state = {
    boardSelectionRevision: 0,
    expandedByActionFrameIds: ['ef-board-a-1', 'ef-board-a-2'],
    boards: {
      activeProjectionId: 'proj-a',
      projections: {
        'proj-a': { id: 'proj-a', boardId: 'board-a', title: 'Board A', dirty: false },
        'proj-b': { id: 'proj-b', boardId: 'board-b', title: 'Board B', dirty: false },
      },
    },
    agenda: { activeAgendaId: 'board-a', activeTitle: 'Board A', dirty: false, hasSavedState: true },
    agentCameraFollow: { onUserInput() {} },
    spatialStoryline: null,
  };
  const selectBoardProjection = new Function(
    'state',
    'invalidateReviewContext',
    'bindActiveBoardProjection',
    'BoardAgents',
    'jointDesk',
    'recentBoardProjectionIds',
    'clearSpatialBriefsForBoard',
    'syncActiveBoardChrome',
    'syncBoardFocusHighlights',
    'focusBoardProjection',
    'scheduleViewportBoardSync',
    'refreshDeskMinimap',
    'scheduleDeskSessionSave',
    'syncRailAgendaSummary',
    'syncBoardHistoryPanel',
    'renderBoardSwitcher',
    'syncViewportAgendaRail',
    `${selectSrc}\nreturn selectBoardProjection;`,
  )(
    state,
    () => {},
    (proj) => { state.boards.activeProjectionId = proj.id; state.agenda.activeAgendaId = proj.boardId; },
    undefined,
    undefined,
    [],
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
  );

  // Re-selecting Board A (boardChanged === false) keeps expandedByActionFrameIds intact
  selectBoardProjection('proj-a', { focus: false });
  assert.deepEqual(state.expandedByActionFrameIds, ['ef-board-a-1', 'ef-board-a-2'], 'same-board re-select preserves expandedByActionFrameIds');

  // Switching to Board B (boardChanged === true) clears expandedByActionFrameIds
  selectBoardProjection('proj-b', { focus: false });
  assert.deepEqual(state.expandedByActionFrameIds, [], 'switching to Board B clears Board A expandedByActionFrameIds');

  // Part B: Production installEscapeLayers entity-frame-expand dismiss() returns 'step' then true
  const escStart = SURFACE_JS.indexOf('  function installEscapeLayers() {');
  const escEnd = SURFACE_JS.indexOf('\n  installEscapeLayers();', escStart);
  const zoneSrc = extractBalancedBlock(SURFACE_JS, '  function canvasEscSelectionZone(');
  const frames = new Map([
    ['f1', { frameId: 'f1', collapsed: false }],
    ['f2', { frameId: 'f2', collapsed: false }],
    ['f3', { frameId: 'f3', collapsed: true }],
  ]);
  const collapsedLog = [];
  const escState = {
    cardFullscreen: null,
    surface: { initialBrowserFocus: false },
    railSearch: { open: false },
    agenda: { switcherOpen: false },
    codex: { threadMenu: null, memberMenu: null, engineMenu: null, messageMenu: null, agentPeek: null },
    codexBridge: {
      closeThreadMenu() {}, closeMemberMenu() {}, closeEngineMenu() {}, closeMessageMenu() {}, closeAgentPeek() {},
    },
    expandedByActionFrameIds: ['f1', 'f2'],
    entityFrames: {
      getFrame: (fid) => frames.get(fid) || null,
      toggleCollapse: (fid, force, opts) => {
        const f = frames.get(fid);
        if (f) f.collapsed = Boolean(force);
        collapsedLog.push({ fid, force, reason: opts?.reason });
      },
    },
  };

  let capturedEntityFrameLayer = null;
  const stepAwareStack = {
    layers: [],
    push(layer) {
      this.layers.push(layer);
      if (layer.id === 'entity-frame-expand') capturedEntityFrameLayer = layer;
      return layer.id;
    },
    remove(id) { this.layers = this.layers.filter((l) => l.id !== id); },
    top() { return this.layers.find((l) => l.isOpen?.()) || null; },
    topContains() { return false; },
    handleEscape() {},
  };

  const noop = () => {};
  new Function(
    'window', 'document', 'state', 'EscapeLayerStack', 'escapeLayers', 'registerEscapeLayer',
    'boardRegionMenu', 'deskMenu', 'closeBoardRegionMenu', 'closeDeskMenu', 'closeMinimapStack',
    'closeAgendaCloseGuard', 'closeRailSearchPanel', 'closeAgendaSwitcher', 'closeBoardHistoryPanel',
    'closeDeskHistoryPanel', 'closeDeskMinimap', 'setHudPresentationHidden', 'exitCardFullscreen',
    'SurfaceKeys', 'closeMaximizeHudPeek', 'memoRelink', 'forwardingEscape', 'closeBoardAgentAsk',
    'KeyboardEvent', 'closeReviewDialog',
    `${zoneSrc}\n${SURFACE_JS.slice(escStart, escEnd)}\ninstallEscapeLayers();`,
  )(
    { addEventListener: noop },
    { activeElement: null, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
    escState,
    EscapeLayerStack,
    stepAwareStack,
    (l) => { const id = stepAwareStack.push(l); return () => stepAwareStack.remove(id); },
    null, null, noop, noop, noop,
    noop, noop, noop, noop,
    noop, noop, noop, noop,
    SurfaceKeys, noop, null, false, noop,
    class { constructor(t, i) { Object.assign(this, { type: t, ...i }); } }, noop,
  );

  assert.ok(capturedEntityFrameLayer, 'entity-frame-expand layer registered');
  assert.equal(capturedEntityFrameLayer.isOpen(), true);

  // 1st dismiss: collapses f2, f1 still open -> MUST return 'step' (NOT false, NOT dropping layer!)
  const r1 = capturedEntityFrameLayer.dismiss('escape', null);
  assert.equal(r1, 'step', '1st Escape with remaining expanded frames returns "step"');
  assert.equal(frames.get('f2').collapsed, true);
  assert.equal(frames.get('f1').collapsed, false);
  assert.equal(capturedEntityFrameLayer.isOpen(), true);

  // 2nd dismiss: collapses last frame f1 -> MUST return true (isOpen now false so standing layer stays!)
  const r2 = capturedEntityFrameLayer.dismiss('escape', null);
  assert.equal(r2, true, 'final Escape collapsing last frame returns true');
  assert.equal(frames.get('f1').collapsed, true);
  assert.equal(capturedEntityFrameLayer.isOpen(), false);
  assert.deepEqual(escState.expandedByActionFrameIds, []);

  // 3rd dismiss when empty -> returns false
  assert.equal(capturedEntityFrameLayer.dismiss('escape', null), false);

  // Re-expanding f3 works seamlessly because standing layer stays registered
  frames.get('f3').collapsed = false;
  escState.expandedByActionFrameIds.push('f3');
  assert.equal(capturedEntityFrameLayer.isOpen(), true);
  assert.equal(capturedEntityFrameLayer.dismiss('escape', null), true);
  assert.equal(frames.get('f3').collapsed, true);

  // Part C: Integration with REAL EGDeskLayerStack ('step' keeps standing layer & reports dismissed: true)
  const realStack = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  realStack.push(capturedEntityFrameLayer);
  frames.get('f1').collapsed = false;
  frames.get('f2').collapsed = false;
  escState.expandedByActionFrameIds.splice(0, escState.expandedByActionFrameIds.length, 'f1', 'f2');
  const step1 = realStack.handleEscape({ key: 'Escape', defaultPrevented: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(step1.handled, true);
  assert.equal(step1.dismissed, true, 'real EGDeskLayerStack reports dismissed:true on "step"');
  assert.equal(realStack.has('entity-frame-expand'), true, 'standing layer remains registered after 1st Escape');
  assert.equal(frames.get('f2').collapsed, true);
  assert.equal(frames.get('f1').collapsed, false);
  const step2 = realStack.handleEscape({ key: 'Escape', defaultPrevented: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(step2.handled, true);
  assert.equal(step2.dismissed, true);
  assert.equal(realStack.has('entity-frame-expand'), true, 'standing layer remains registered after collapsing last frame');
  assert.equal(frames.get('f1').collapsed, true);
});

// ============================================================================
// 6. W68B-6 [P2-3b/c]: Live desk_arrange Storyline Min Size 240x150 & Final bounds/lanes
// ============================================================================

test('W68B-6 [P2-3b/c]: Live desk_arrange storyline clamps cards to >=240x150 before collision repair (0 overlaps) and recomputes bounds & lanes from final shifted/repaired placements', () => {
  const dom = createStrictMockDom();
  const canvasLayer = dom.doc.createElement('div');
  canvasLayer.setAttribute('id', 'egd-canvas-layer');
  dom.body.appendChild(canvasLayer);

  const applyGeomSrc = extractBalancedBlock(SURFACE_JS, '  function applyPersistentEntityGeometry(');
  const z2Start = SURFACE_JS.indexOf('  function isDeskCanvasCard(');
  const z2End = SURFACE_JS.indexOf('  async function handleDeskCommandBridgeEvent(', z2Start);
  const zone2Src = SURFACE_JS.slice(z2Start, z2End);

  const persistentEntityGeometry = (el) => ({
    x: Number.parseFloat(el?.style?.left) || 0,
    y: Number.parseFloat(el?.style?.top) || 0,
    width: Number.parseFloat(el?.style?.width) || 180,
    height: Number.parseFloat(el?.style?.height) || 100,
  });

  const state = {
    canvasLayer,
    zoom: 1,
    pan: { x: 0, y: 0 },
    activeEntity: null,
    activeAgendaId: 'board-storyline',
    entityFrames: { listFrames: () => [], getFrameForCard: () => null },
    canvasConnectors: { list: () => [], syncAll() {} },
    cardChromeLayer: { syncNow() {} },
    agentCameraFollow: { canAgentWriteCard: () => true },
    recordAtomicUndoGroup: () => ({ undoGroupId: 'ugrp-story' }),
  };

  const sandbox = {
    window: dom.win,
    document: dom.doc,
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    JSON,
    RegExp,
    Error,
    CSS: { escape: (s) => String(s) },
    state,
    CanvasLayout,
    TextSanitizer,
    VisualAudit,
    VisualWidgets,
    cloneJson: (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))),
    canvasLayoutModule: () => CanvasLayout,
    persistentEntityGeometry,
    getCardTitle: (el) => el?.id || '',
    getCardKind: () => 'memo',
    cardKindForPersistence: () => 'memo',
    isCardFullscreen: () => false,
    isCardHumanLocked: () => false,
    focusCanvasCard: () => {},
    markAgendaDirty: () => {},
    refreshDeskMinimap: () => {},
    scheduleDeskSessionSave: () => {},
    syncCardChromeLayer: () => {},
    syncCanvasConnectors: () => {},
    spawnVisualWidgetCard: () => null,
    spawnMemoCard: () => null,
    createCanvasShape: () => null,
    updateCanvasShapeGeometry: () => {},
    serializeShapeState: () => null,
    retargetRestoredEntityId: () => {},
    cardDisplayName: (el) => el?.id || '',
    entityLayoutBounds: persistentEntityGeometry,
    canvasViewportRect: () => ({ left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900 }),
    isCanvasLayerCard: (el) => Boolean(el && el.parentNode === canvasLayer && el.classList?.contains?.('egd-canvas-card')),
    readCardTitle: (el) => el?.id || '',
    openBrowserCard: () => null,
    syncAllEntityFrames: () => {},
  };

  vm.runInNewContext(`let cardZ = 10;\n${applyGeomSrc}\n${zone2Src}\nglobalThis.__execute = executeDeskToolCommand;\n`, sandbox);

  const makeCard = (id, x, y, w, h) => {
    const c = dom.doc.createElement('section');
    c.setAttribute('id', id);
    c.className = 'egd-canvas-card egd-desk-window egd-memo-card';
    c.style.left = `${x}px`;
    c.style.top = `${y}px`;
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
    canvasLayer.appendChild(c);
    return c;
  };

  // Small sub-minimum cards (160x100) + a pinned obstacle card right at the requested anchor!
  const obstacle = makeCard('card-obstacle', 640, 420, 320, 220);
  const s1 = makeCard('card-s1', 80, 80, 160, 100);
  const s2 = makeCard('card-s2', 90, 90, 170, 110);
  const s3 = makeCard('card-s3', 100, 100, 150, 95);
  const s4 = makeCard('card-s4', 110, 110, 180, 105);

  const payload = {
    mode: 'storyline',
    template: 'swimlane',
    gap: 24,
    anchor: { x: 640, y: 420 },
    repairOverlaps: true,
    items: [
      { id: 'card-s1', width: 150, height: 90, lane: 'Discover' },
      { id: 'card-s2', width: 160, height: 100, lane: 'Discover' },
      { id: 'card-s3', width: 140, height: 85, lane: 'Deliver' },
      { id: 'card-s4', width: 170, height: 110, lane: 'Deliver' },
    ],
  };

  // 1) Dry run must also compute clamped >=240x150 sizes and final post-shift/repair bounds & lanes
  const dry = sandbox.__execute('arrange', { ...payload, dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.result.placements.length, 4);
  for (const p of dry.result.placements) {
    assert.ok(p.width >= 240, `dryRun placement ${p.cardId} width ${p.width} must be >= 240`);
    assert.ok(p.height >= 150, `dryRun placement ${p.cardId} height ${p.height} must be >= 150`);
  }

  // 2) Live run applies placements with 0 overlaps (including against pinned obstacle!)
  const live = sandbox.__execute('arrange', payload);
  assert.equal(live.ok, true);
  assert.equal(live.result.placements.length, 4);

  const applied = [obstacle, s1, s2, s3, s4].map((c) => ({
    id: c.id,
    x: Number.parseFloat(c.style.left),
    y: Number.parseFloat(c.style.top),
    width: Number.parseFloat(c.style.width),
    height: Number.parseFloat(c.style.height),
  }));
  for (const cardRect of applied.slice(1)) {
    assert.ok(cardRect.width >= 240, `${cardRect.id} DOM width >= 240`);
    assert.ok(cardRect.height >= 150, `${cardRect.id} DOM height >= 150`);
  }
  for (let i = 0; i < applied.length; i += 1) {
    for (let j = i + 1; j < applied.length; j += 1) {
      const a = applied[i];
      const b = applied[j];
      const overlap = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
      assert.equal(overlap, false, `applied cards ${a.id} and ${b.id} must have 0px overlap after >=240x150 clamp & repair`);
    }
  }

  // 3) storylineMeta.bounds matches exact union of final post-shift/post-repair placements!
  const unionOf = (rects) => {
    const minX = Math.min(...rects.map((r) => r.x));
    const minY = Math.min(...rects.map((r) => r.y));
    const maxX = Math.max(...rects.map((r) => r.x + r.width));
    const maxY = Math.max(...rects.map((r) => r.y + r.height));
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  };
  const expectedBounds = unionOf(live.result.placements);
  assert.deepEqual({ ...live.result.bounds }, expectedBounds, 'storylineMeta.bounds equals exact union of final shifted/repaired placements');
  assert.deepEqual({ ...dry.result.bounds }, unionOf(dry.result.placements), 'dryRun storylineMeta.bounds also equals exact final union');

  // 4) storylineMeta.lanes bounds/y/height match each lane's final shifted/repaired cards!
  assert.ok(Array.isArray(live.result.lanes) && live.result.lanes.length === 2, 'swimlane returns 2 lanes');
  const byId = new Map(live.result.placements.map((p) => [p.cardId, p]));
  for (const ln of live.result.lanes) {
    const laneExpected = unionOf(ln.cardIds.map((id) => byId.get(id)));
    assert.equal(ln.x, laneExpected.x, `lane ${ln.name} x matches final shifted/repaired cards`);
    assert.equal(ln.y, laneExpected.y, `lane ${ln.name} y matches final shifted/repaired cards`);
    assert.equal(ln.width, laneExpected.width, `lane ${ln.name} width matches final shifted/repaired cards`);
    assert.equal(ln.height, laneExpected.height, `lane ${ln.name} height matches final shifted/repaired cards`);
    assert.deepEqual({ ...ln.bounds }, laneExpected, `lane ${ln.name} bounds matches final union`);
  }
});

// ============================================================================
// 7. W68B-7 [P2-4]: Staleness Guard on Assistant 온톨로지 제안 & handleFeedTurn
// ============================================================================

test('W68B-7 [P2-4]: Stale assistant "온톨로지 제안" and handleFeedTurn completions never overwrite helper text after thread/new-chat/host switch', async () => {
  const dom = createStrictMockDom();
  let proposeDeferred = null;
  let feedTurnDeferred = null;
  let postFeedThreadsDeferred = null;
  let postFeedThreadsStarted = null;

  const sessions = [
    { vpcId: 'vpc:s1', label: 'Session 1', status: 'active', leaseRevision: 1, lease: { allowTools: ['ontology_propose', 'ontology_read'], allowBoardIds: ['agenda-default'] } },
    { vpcId: 'vpc:s2', label: 'Session 2', status: 'active', leaseRevision: 1, lease: { allowTools: ['ontology_propose', 'ontology_read'], allowBoardIds: ['agenda-default'] } },
  ];

  const fetchImpl = async (endpoint) => {
    if (endpoint.startsWith('/v1/vpc/sessions?')) return { ok: true, sessions };
    if (endpoint === '/v1/vpc/sessions') return { ok: true, sessions };
    if (endpoint.includes('/ontology/propose')) {
      return proposeDeferred ? await proposeDeferred.promise : { ok: true, proposalId: 'p-1' };
    }
    if (endpoint.includes('/chat/feed-turn')) {
      return feedTurnDeferred ? await feedTurnDeferred.promise : {
        ok: true,
        threadId: 'th-1',
        feedSummary: { targetLabel: '온톨로지 요약', bytesFed: 256 },
      };
    }
    if (endpoint.includes('/threads?')) {
      if (postFeedThreadsDeferred) {
        const d = postFeedThreadsDeferred;
        postFeedThreadsDeferred = null;
        postFeedThreadsStarted?.resolve();
        return await d.promise;
      }
      return {
        ok: true,
        status: 'active',
        total: 2,
        matchedTotal: 2,
        hasMore: false,
        threads: [
          { clientThreadId: 'th-1', title: '스레드 1', messageCount: 1 },
          { clientThreadId: 'th-2', title: '스레드 2', messageCount: 1 },
        ],
      };
    }
    if (endpoint.includes('/history')) {
      const tid = endpoint.includes('th-2') ? 'th-2' : 'th-1';
      return {
        ok: true,
        status: 'active',
        messages: [{ role: 'assistant', text: `${tid}의 분석 결과입니다.`, seq: 1 }],
      };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:s1');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const helper = overlay.querySelector('.egd-vpc-chat-composer-helper');
  const originalHelperText = helper.textContent;

  // A) Assistant "온톨로지 제안" clicked on th-1 -> switch to th-2 before POST resolves -> helper untouched!
  proposeDeferred = createDeferred();
  const proposeBtn = overlay.querySelector('.egd-vpc-msg-propose-btn');
  assert.ok(proposeBtn);
  proposeBtn.click();
  await flushMicrotasks(2);

  // Switch to th-2 while propose POST is in-flight
  const th2Btn = overlay.querySelector('.egd-vpc-chat-thread-item[data-thread-id="th-2"]');
  assert.ok(th2Btn);
  th2Btn.click();
  await flushMicrotasks();
  const th2HelperBefore = helper.textContent;

  // Now resolve the stale th-1 propose POST with success -> MUST NOT mutate th-2 helper!
  proposeDeferred.resolve({ ok: true, proposalId: 'stale-prop' });
  await flushMicrotasks();
  assert.equal(helper.textContent, th2HelperBefore, 'stale propose success must NOT clobber th-2 helper text');
  assert.equal(helper.getAttribute('data-vpc-send-error'), null);

  // Also test stale propose ERROR after switching to "+ 새 대화"
  proposeDeferred = createDeferred();
  const proposeBtn2 = overlay.querySelector('.egd-vpc-msg-propose-btn');
  proposeBtn2.click();
  await flushMicrotasks(2);
  overlay.querySelector('.egd-vpc-chat-new-btn').click();
  await flushMicrotasks();
  const newChatHelper = helper.textContent;
  proposeDeferred.resolve({ ok: false, code: 'LEASE_EXPIRED', error: '임대 만료' });
  await flushMicrotasks();
  assert.equal(helper.textContent, newChatHelper, 'stale propose error must NOT clobber new-chat helper text');
  assert.equal(helper.getAttribute('data-vpc-send-error'), null);

  // B) handleFeedTurn: POST succeeds, then during awaited loadThreads user clicks "+ 새 대화" -> helper untouched!
  const input = overlay.querySelector('.egd-vpc-chat-input');
  const feedBtn = overlay.querySelector('.egd-vpc-feed-turn-btn');
  const feedD = createDeferred();
  const threadsD = createDeferred();
  feedTurnDeferred = feedD;
  postFeedThreadsDeferred = threadsD;
  postFeedThreadsStarted = createDeferred();
  input.value = '피드 질의 테스트';
  feedBtn.click();
  await flushMicrotasks(4);

  // Resolve POST /chat/feed-turn -> wait deterministically until handleFeedTurn enters loadThreads(...)
  feedD.resolve({
    ok: true,
    threadId: 'th-1',
    feedSummary: { targetLabel: 'stale-feed-target', bytesFed: 512 },
  });
  await postFeedThreadsStarted.promise;

  // User clicks "+ 새 대화" STRICTLY while loadThreads is in-flight!
  overlay.querySelector('.egd-vpc-chat-new-btn').click();
  await flushMicrotasks(4);
  const helperAfterNewChat = helper.textContent;

  // Now resolve the in-flight loadThreads -> handleFeedTurn resumes after await -> MUST NOT overwrite helper!
  threadsD.resolve({
    ok: true,
    status: 'active',
    total: 2,
    matchedTotal: 2,
    hasMore: false,
    threads: [{ clientThreadId: 'th-1', title: '스레드 1', messageCount: 2 }],
  });
  await flushMicrotasks(24);
  assert.equal(helper.textContent, helperAfterNewChat, 'stale handleFeedTurn post-loadThreads must NOT clobber helper text');
  assert.equal(helper.textContent.includes('브로커 피드 완료'), false);

  // C) Happy path: when context does NOT change, both feedTurn and propose STILL update helper text!
  feedTurnDeferred = null;
  postFeedThreadsDeferred = null;
  postFeedThreadsStarted = null;
  proposeDeferred = null;
  input.value = '정상 피드 질의';
  feedBtn.click();
  await flushMicrotasks(32);
  assert.ok(helper.textContent.includes('브로커 피드 완료'), `happy-path feedTurn updates helper text (got "${helper.textContent}")`);

  const liveProposeBtn = overlay.querySelector('.egd-vpc-msg-propose-btn');
  assert.ok(liveProposeBtn);
  liveProposeBtn.click();
  await flushMicrotasks(24);
  assert.ok(helper.textContent.includes('온톨로지 제안 대기열에 등록했습니다'), `happy-path propose updates helper text (got "${helper.textContent}")`);
  assert.ok(typeof originalHelperText === 'string');
  assert.equal(dom.getSinkViolations(), 0);
});

// ============================================================================
// 8. W68B-8 [P1-8]: .egd-vpc-source-toast CSS & Frozen Contract #1 Parity
// ============================================================================

test('W68B-8 [P1-8]: .egd-vpc-source-toast CSS sits strictly inside EGD-DESIGN-V9-VISQAFIX (>L17856), preserves 0B Frozen Contract #1 diff, and passes DSN-03 token resolution across all 5 themes', () => {
  // 1) Frozen Contract #1 (L1..17856) exact SHA-256 parity with 03443a69
  const currentFrozen = SURFACE_CSS.split('\n').slice(0, 17856).join('\n');
  const baselineRaw = execFileSync('git', ['show', '03443a69:apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  }).replace(/\r\n/g, '\n');
  const baselineFrozen = baselineRaw.split('\n').slice(0, 17856).join('\n');
  const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
  assert.equal(sha(currentFrozen), sha(baselineFrozen), 'Frozen Contract #1 L1..17856 must have 0B diff');

  // 2) Placement strictly inside EGD-DESIGN-V9-VISQAFIX after L17856
  const visBegin = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visEnd = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  const toastMarker = '/* Round 2026-12-17 Wave 68B P1-8:';
  const toastStart = SURFACE_CSS.indexOf(toastMarker);
  assert.ok(visBegin > 0 && toastStart > visBegin && visEnd > toastStart, 'P1-8 toast CSS sits strictly inside EGD-DESIGN-V9-VISQAFIX');
  const toastStartLine = SURFACE_CSS.slice(0, toastStart).split('\n').length;
  assert.ok(toastStartLine > 17856, `toast CSS must start after L17856 (got L${toastStartLine})`);

  const toastBlock = SURFACE_CSS.slice(toastStart, visEnd);
  const bare = toastBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(bare), false, 'zero raw hex');
  assert.equal(/\brgba?\s*\(|\bhsla?\s*\(|\boklch\s*\(/i.test(bare), false, 'zero raw rgb/rgba/hsl/oklch');
  assert.equal(/prefers-color-scheme|@container|!important|overflow\s*:\s*hidden/i.test(bare), false, 'zero forbidden CSS constructs');

  const rules = readCssRules(toastBlock);
  assert.equal(rules.length, 2, 'exactly 2 rules (.egd-vpc-source-toast and [hidden])');
  for (const r of rules) {
    for (const sel of r.selectors) {
      assert.match(sel, /^:root\.egd-design-virtual\s+\.egd-vpc-source-toast/);
    }
  }
  const mainDecls = Object.fromEntries(rules[0].declarations);
  assert.equal(mainDecls.position, 'fixed');
  assert.equal(mainDecls.left, '50%');
  assert.equal(mainDecls.bottom, '72px');
  assert.equal(mainDecls.transform, 'translateX(-50%)');
  assert.ok(Number(mainDecls['z-index']) >= 100040, `z-index must sit above overlay chrome (>=100040, got ${mainDecls['z-index']})`);
  assert.equal(mainDecls['max-width'], 'min(520px, calc(100vw - 32px))');
  assert.equal(mainDecls.padding, '8px 14px');
  assert.equal(mainDecls['border-radius'], 'var(--egdv-radius-pill)');
  assert.equal(mainDecls.border, '1px solid var(--egd-outline)');
  assert.equal(mainDecls.background, 'var(--egd-surface-elevated)');
  assert.equal(mainDecls.color, 'var(--egd-on-surface)');
  assert.equal(mainDecls['font-family'], 'var(--egd-font)');
  assert.equal(mainDecls['font-size'], '12px');
  assert.equal(mainDecls['line-height'], '1.4');
  assert.match(mainDecls['box-shadow'], /color-mix\(in srgb, var\(--egd-on-surface\) 18%, transparent\)/);
  assert.equal(mainDecls['pointer-events'], 'none');

  const hiddenDecls = Object.fromEntries(rules[1].declarations);
  assert.equal(hiddenDecls.display, 'none');

  // 3) Every referenced var(--...) resolves cleanly in all 5 environments
  const allRules = readCssRules(SURFACE_CSS);
  const referencedVars = new Set([...bare.matchAll(/\bvar\(\s*(--[a-zA-Z0-9_-]+)/g)].map((m) => m[1]));
  const envs = [
    { scheme: 'light' },
    { scheme: 'dark' },
    { scheme: 'light', contrast: 'more' },
    { scheme: 'dark', contrast: 'more' },
    { scheme: 'light', forcedColors: true },
  ];
  for (const env of envs) {
    const props = Object.assign(Object.create(null), readRootProperties(SURFACE_CSS, env));
    for (const rule of allRules) {
      if (!mediaApplies(rule.media, env)) continue;
      if (rule.selectors.includes(':root.egd-design-virtual')) {
        for (const [k, v] of rule.declarations) {
          if (k.startsWith('--')) props[k] = v;
        }
      }
    }
    for (const tok of referencedVars) {
      assert.ok(Object.prototype.hasOwnProperty.call(props, tok), `token ${tok} must resolve in ${JSON.stringify(env)}`);
    }
  }
});
