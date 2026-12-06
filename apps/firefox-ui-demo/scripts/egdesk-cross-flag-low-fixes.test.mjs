// Regression and off-path byte-identity test suite for cross-flag audit Low items F-06 and F-07.
// All fixes live strictly behind existing default-off flags (zero new flags, zero display copy edits,
// zero overlap with F-01..F-05 or F-08).
// Off-path identity compares fixed BASE_COMMIT (a46276211db7e439fac8c1915a900fe3d76ac14f)
// vs pinned CANDIDATE_COMMIT via `git show` (never HEAD or branch names; EGUARD-safe for guard.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as DebugInspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as ChatFirstComposer from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as ResourceReadout from '../overlay/resources/EGDeskResourceReadout.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const BASE_COMMIT = 'a46276211db7e439fac8c1915a900fe3d76ac14f';
const CANDIDATE_COMMIT = 'bed5a1fde04359023b0d36a9d8bb03cac6e6ee18';

const SURFACE_JS = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');

function extractJsBlock(src, name) {
  const begin = `// EGD-DESIGN-V9-${name}-JS-BEGIN`;
  const end = `// EGD-DESIGN-V9-${name}-JS-END`;
  const i = src.indexOf(begin);
  const j = src.indexOf(end, i);
  assert.ok(i >= 0 && j > i, `missing JS block ${name}`);
  return src.slice(i, j + end.length);
}

function extractBetween(src, startMarker, endMarker) {
  const i = src.indexOf(startMarker);
  const j = src.indexOf(endMarker, i + startMarker.length);
  assert.ok(i >= 0 && j > i, `missing range ${startMarker} .. ${endMarker}`);
  return src.slice(i, j);
}

function isGuardError(err) {
  const msg = String(err?.message || err?.stderr || err || '');
  return err?.code === 'EGUARD' || msg.includes('EGUARD');
}

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit hash, got ${ref}`);
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function createMiniDom() {
  const docListeners = new Map();
  const winListeners = new Map();
  const doc = {
    hidden: false,
    visibilityState: 'visible',
    activeElement: null,
    documentElement: null,
    hasFocus: () => true,
    createElement(tag) { return makeNode(tag); },
    createTextNode(text) { return { nodeType: 3, textContent: String(text), parentNode: null, remove() {} }; },
    getElementById(id) { return doc.documentElement?.querySelector(`#${id}`) || null; },
    querySelector(sel) { return doc.documentElement?.querySelector(sel) || null; },
    querySelectorAll(sel) { return doc.documentElement?.querySelectorAll(sel) || []; },
    addEventListener(t, fn, cap) {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push({ fn, cap: Boolean(cap) });
    },
    removeEventListener(t, fn, cap) {
      const list = docListeners.get(t);
      if (list) docListeners.set(t, list.filter(x => !(x.fn === fn && x.cap === Boolean(cap))));
    },
    dispatch(t, ev = {}) {
      for (const entry of [...(docListeners.get(t) || [])]) entry.fn({ type: t, ...ev });
    },
    listenerCount(t) { return t ? (docListeners.get(t) || []).length : [...docListeners.values()].reduce((s, l) => s + l.length, 0); },
  };
  let nextTimerId = 1;
  const timers = new Map();
  const win = {
    isFullyOccluded: false,
    STATE_MINIMIZED: 2,
    windowState: 1,
    addEventListener(t, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push({ fn, cap });
    },
    removeEventListener(t, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const list = winListeners.get(t);
      if (list) winListeners.set(t, list.filter(x => !(x.fn === fn && x.cap === cap)));
    },
    dispatch(t, ev = {}) {
      for (const entry of [...(winListeners.get(t) || [])]) entry.fn({ type: t, ...ev });
    },
    listenerCount(t) { return t ? (winListeners.get(t) || []).length : [...winListeners.values()].reduce((s, l) => s + l.length, 0); },
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      timers.set(id, { id, fn, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
  };
  function matchesCompound(node, compound) {
    let rest = compound.trim();
    const nots = [];
    rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner) => { nots.push(inner.trim()); return ''; });
    for (const inner of nots) if (matchesCompound(node, inner)) return false;
    const tagM = /^[a-z][a-z0-9-]*/i.exec(rest);
    if (tagM && node.tagName !== tagM[0].toLowerCase()) return false;
    for (const m of rest.matchAll(/#([\w-]+)/g)) if (node.id !== m[1]) return false;
    for (const m of rest.matchAll(/\.([\w-]+)/g)) if (!node.classList.contains(m[1])) return false;
    for (const m of rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
      const k = m[1];
      if (k === 'hidden') {
        if (!node.hidden && !node.attrs.has('hidden')) return false;
        continue;
      }
      const camel = k.startsWith('data-') ? k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) : null;
      const has = camel ? (Object.prototype.hasOwnProperty.call(node.dataset, camel) || node.attrs.has(k)) : node.attrs.has(k);
      if (!has) return false;
      if (m[2] !== undefined) {
        const val = camel ? (node.dataset[camel] ?? node.attrs.get(k)) : node.attrs.get(k);
        if (String(val) !== m[2]) return false;
      }
    }
    return true;
  }
  function matchesDescendant(node, sel, scope) {
    const parts = sel.split(/\s+/).filter(Boolean);
    if (!parts.length || !matchesCompound(node, parts[parts.length - 1])) return false;
    let cur = node.parentNode;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (cur && cur !== scope.parentNode && !matchesCompound(cur, parts[i])) cur = cur.parentNode;
      if (!cur || cur === scope.parentNode) return false;
      cur = cur.parentNode;
    }
    return true;
  }
  function makeNode(tag) {
    const classSet = new Set();
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      nodeType: 1,
      tagName: String(tag).toLowerCase(),
      localName: String(tag).toLowerCase(),
      ownerDocument: doc,
      id: '',
      value: '',
      disabled: false,
      hidden: false,
      inert: false,
      style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
      dataset: {},
      attrs,
      children: [],
      parentNode: null,
      get isConnected() {
        let cur = this;
        while (cur) { if (cur === doc.documentElement) return true; cur = cur.parentNode; }
        return false;
      },
      get className() { return [...classSet].join(' '); },
      set className(v) { classSet.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) classSet.add(c); },
      classList: {
        add(...cs) { cs.forEach(c => classSet.add(c)); },
        remove(...cs) { cs.forEach(c => classSet.delete(c)); },
        contains(c) { return classSet.has(c); },
        toggle(c, force) {
          const on = force === undefined ? !classSet.has(c) : Boolean(force);
          if (on) classSet.add(c); else classSet.delete(c);
          return on;
        },
      },
      get textContent() { return this.children.map(c => c.textContent || '').join(''); },
      set textContent(v) { this.children = v ? [doc.createTextNode(v)] : []; },
      get firstChild() { return this.children[0] || null; },
      get nextSibling() {
        if (!this.parentNode) return null;
        const i = this.parentNode.children.indexOf(this);
        return i >= 0 ? this.parentNode.children[i + 1] || null : null;
      },
      setAttribute(k, v) {
        if (k === 'id') this.id = String(v);
        else if (k === 'class') this.className = String(v);
        else if (k === 'hidden') this.hidden = true;
        else if (k === 'disabled') this.disabled = true;
        else if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        if (k === 'id') return this.id || null;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return String(this.dataset[camel]);
        }
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) { return k === 'hidden' ? (this.hidden || attrs.has('hidden')) : attrs.has(k); },
      removeAttribute(k) {
        if (k === 'hidden') this.hidden = false;
        if (k === 'disabled') this.disabled = false;
        if (k.startsWith('data-')) delete this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())];
        attrs.delete(k);
      },
      appendChild(child) {
        if (!child) return null;
        if (child.parentNode) child.remove();
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (!child) return null;
        if (child.parentNode) child.remove();
        child.parentNode = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx < 0) this.children.push(child);
        else this.children.splice(idx, 0, child);
        return child;
      },
      remove() {
        if (!this.parentNode) return;
        const i = this.parentNode.children.indexOf(this);
        if (i >= 0) this.parentNode.children.splice(i, 1);
        this.parentNode = null;
      },
      replaceChildren(...nodes) {
        for (const old of [...this.children]) old.parentNode = null;
        this.children = [];
        for (const n of nodes) if (n) this.appendChild(typeof n === 'string' ? doc.createTextNode(n) : n);
      },
      contains(target) {
        let cur = target;
        while (cur) { if (cur === this) return true; cur = cur.parentNode; }
        return false;
      },
      matches(sel) { return sel.split(',').some(p => matchesCompound(this, p)); },
      closest(sel) {
        for (let cur = this; cur && cur.nodeType === 1; cur = cur.parentNode) {
          if (cur.matches(sel)) return cur;
        }
        return null;
      },
      querySelectorAll(sel) {
        const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
        const out = [];
        const walk = n => {
          for (const ch of n.children || []) {
            if (ch.nodeType !== 1) continue;
            if (parts.some(p => matchesDescendant(ch, p, this))) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      focus() { doc.activeElement = this; },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      removeEventListener(t, fn) { const l = listeners.get(t); if (l) listeners.set(t, l.filter(x => x !== fn)); },
      dispatchEvent(ev) {
        const e = { target: this, currentTarget: this, ...ev };
        for (const fn of [...(listeners.get(e.type) || [])]) fn(e);
        return e;
      },
    };
    return node;
  }
  const root = makeNode('html');
  doc.documentElement = root;
  function el(tag, props = {}, ...children) {
    const node = makeNode(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'id') node.id = String(v);
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv != null) {
            node.dataset[dk] = String(dv);
            node.attrs.set(`data-${dk.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(dv));
          }
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const ch of children.flat()) {
      if (ch == null || ch === false) continue;
      node.appendChild(typeof ch === 'string' ? doc.createTextNode(ch) : ch);
    }
    return node;
  }
  return { doc, win, root, el, timers };
}

// =========================================================================
// 1. F-06 Part 1 (W11 + EGDESK_PERF_DRAWER_REUSE):
//    clear unifiedDebugRenderDrawer.cache on deactivation and unload when already closed
// =========================================================================
test('F-06 (W11 + DRAWER_REUSE): clears unifiedDebugRenderDrawer.cache on W11/look deactivation and unload even when drawer is already closed', () => {
  const { doc, win, root, el } = createMiniDom();
  const railRight = el('div', { class: 'egd-rail-right' });
  const rail = el('div', { id: 'egd-desk-rail' }, railRight);
  root.appendChild(rail);

  let lookOn = true;
  const w11Block = extractJsBlock(SURFACE_JS, 'UNIFIEDDEBUGDRAWER');
  const api = new Function(
    'document', 'window', 'state', 'el', 'designVirtualWatch',
    'ChromeUtils', 'drawerReuseOn', 'console', 'TAG',
    `${w11Block}
     return {
       bridgeUnifiedDebugDrawerField,
       openUnifiedDebugDrawer,
       closeUnifiedDebugDrawer,
       syncUnifiedDebugDrawerActive,
       unifiedDebugOnUnload,
       getCache: () => unifiedDebugRenderDrawer.cache,
     };`,
  )(
    doc, win, { codex: { threads: [], engines: [] }, surface: {}, agenda: {} }, el,
    { isOn: () => lookOn },
    { importESModule: () => DebugInspector },
    () => true,
    { warn() {} },
    'f06-w11-test',
  );

  // Activate W11, open diagnostics tab, then close -> DRAWER_REUSE caches detached drawer
  api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true } });
  assert.equal(api.openUnifiedDebugDrawer({ tab: 'diagnostics' }), true);
  assert.equal(api.closeUnifiedDebugDrawer({ restoreFocus: false }), true);
  assert.ok(api.getCache()?.drawer, 'closed diagnostics drawer is cached under DRAWER_REUSE');

  // Deactivate W11 while already closed (wasOpen === false) -> cache must be released
  api.bridgeUnifiedDebugDrawerField({ capabilities: {} });
  assert.equal(api.getCache(), undefined, 'F-06: unifiedDebugRenderDrawer.cache cleared on W11 capability OFF');

  // Re-activate, cache again, then flip designVirtual OFF -> cache must be released
  api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true } });
  assert.equal(api.openUnifiedDebugDrawer({ tab: 'diagnostics' }), true);
  assert.equal(api.closeUnifiedDebugDrawer({ restoreFocus: false }), true);
  assert.ok(api.getCache()?.drawer, 're-cached after second open/close');
  lookOn = false;
  api.syncUnifiedDebugDrawerActive();
  assert.equal(api.getCache(), undefined, 'F-06: unifiedDebugRenderDrawer.cache cleared on designVirtual OFF');

  // Unload while already closed also releases cache
  lookOn = true;
  api.syncUnifiedDebugDrawerActive();
  assert.equal(api.openUnifiedDebugDrawer({ tab: 'diagnostics' }), true);
  assert.equal(api.closeUnifiedDebugDrawer({ restoreFocus: false }), true);
  assert.ok(api.getCache()?.drawer);
  api.unifiedDebugOnUnload();
  assert.equal(api.getCache(), undefined, 'F-06: unifiedDebugRenderDrawer.cache cleared on unload');
});

// =========================================================================
// 2. F-06 Part 2 (W13 + EGDESK_PERF_DRAWER_REUSE):
//    syncChatFirstComposerActive skips paused reusable #egd-hud-body footers and invalidates instead
// =========================================================================
test('F-06 (W13 + DRAWER_REUSE): syncChatFirstComposerActive skips paused #egd-hud-body footer and invalidates it instead of syncing stale closure', () => {
  const { doc, win, root, el } = createMiniDom();
  let hudPaused = true;
  let hudInvalidations = 0;
  let hudSyncCalls = 0;
  let canvasSyncCalls = 0;

  const hudFooter = el('div', { class: 'egd-codex-footer' });
  hudFooter._egdCfcSync = () => { hudSyncCalls += 1; };
  const hudBody = el('div', { id: 'egd-hud-body' }, hudFooter);
  hudBody._drawerIsPaused = () => hudPaused;
  hudBody._drawerInvalidate = () => { hudInvalidations += 1; };

  const canvasFooter = el('div', { class: 'egd-codex-footer' });
  canvasFooter._egdCfcSync = () => { canvasSyncCalls += 1; };
  const canvasCard = el('div', { class: 'egd-chat-card' }, canvasFooter);

  root.appendChild(hudBody);
  root.appendChild(canvasCard);

  const w13Block = extractJsBlock(SURFACE_JS, 'CHATFIRSTCOMPOSER');
  const api = new Function(
    'document', 'window', 'state', 'el', 'designVirtualWatch',
    'ChromeUtils', 'console', 'TAG',
    `${w13Block}
     return {
       bridgeChatFirstComposerField,
       syncChatFirstComposerActive,
     };`,
  )(
    doc, win, { codex: { threads: [] } }, el,
    { isOn: () => true },
    { importESModule: () => ChatFirstComposer },
    { warn() {} },
    'f06-w13-test',
  );

  // W13 ON while HUD body is paused: skip stale _egdCfcSync on paused HUD, invalidate it, sync active canvas footer
  api.bridgeChatFirstComposerField({ capabilities: { chatFirstComposer: true } });
  assert.equal(hudSyncCalls, 0, 'F-06: paused HUD footer _egdCfcSync is skipped');
  assert.equal(hudInvalidations, 1, 'F-06: paused HUD body is invalidated for fresh render on resume');
  assert.equal(canvasSyncCalls, 1, 'active canvas chat footer still syncs normally');

  // Unpaused HUD body syncs normally
  hudPaused = false;
  api.syncChatFirstComposerActive();
  assert.equal(hudSyncCalls, 1, 'unpaused HUD footer syncs normally');
  assert.equal(canvasSyncCalls, 2);

  // Turning W13 OFF while HUD is paused invalidates paused HUD body alongside cleanup
  hudPaused = true;
  api.bridgeChatFirstComposerField({ capabilities: {} });
  assert.equal(hudInvalidations, 2, 'F-06: paused HUD body invalidated on W13 OFF cleanup');
});

// =========================================================================
// 3. F-07 Part 1 (EGDESK_IDLE_QUIET_POLLING):
//    runtime OFF wakes dormant EventSource(39217) immediately and resets long backoff / wake cooldown
// =========================================================================
test('F-07 (EventSource 39217): runtime idleQuietPolling OFF immediately wakes dormant EventSource, resets long backoff, and clears cooldown guard', () => {
  const v9Block = extractJsBlock(SURFACE_JS, 'IDLEQUIET');
  const helperStart = SURFACE_JS.indexOf('    let source = null;\n    let retryTimer = null;\n    let lastLatency = null;');
  const helperEnd = SURFACE_JS.indexOf('    connect();\n  }', helperStart);
  assert.ok(helperStart > 0 && helperEnd > helperStart, 'located EventSource(39217) block');
  const helperBody = SURFACE_JS.slice(helperStart, helperEnd + '    connect();'.length);

  const { doc, win, el, timers } = createMiniDom();
  let now = 1_000_000;
  let prefSlow = false;
  const sources = [];
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.onopen = null;
      this.onerror = null;
      this.onmessage = null;
      sources.push(this);
    }
    addEventListener() {}
    close() { this.closed = true; }
  }

  const status = el('div', { class: 'egd-helper-status' });
  const ctx = {
    SurfaceState,
    state: { codex: {} },
    readSurfacePref: () => (prefSlow ? 'on' : 'off'),
    document: doc,
    window: win,
    EventSource: FakeEventSource,
    Date: class FakeDate extends Date { static now() { return now; } },
    status,
    console: { warn() {} },
    TAG: 'f07-sse-test',
  };
  runInNewContext(
    `${v9Block}
     function mountHelper() {
       ${helperBody}
     }
     globalThis.mountHelper = mountHelper;
     globalThis.applyBridge = bridgeIdleQuietPollingField;`,
    ctx,
  );

  // Enable quiet polling and fail 7 times -> enters dormant state with 0 timers
  ctx.applyBridge({ capabilities: { idleQuietPolling: true } });
  ctx.mountHelper();
  assert.equal(sources.length, 1);

  for (let i = 0; i < 6; i += 1) {
    sources.at(-1).onerror();
    assert.equal(timers.size, 1);
    const t = [...timers.values()][0];
    timers.clear();
    now += t.delay;
    t.fn();
  }
  // 7th failure enters dormant (0 pending timers, wake listeners bound)
  sources.at(-1).onerror();
  assert.equal(timers.size, 0, 'dormant state has 0 pending timers');
  assert.equal(win.listenerCount('focus'), 1, 'wake focus listener bound while dormant');
  const countBeforeDeactivate = sources.length;

  // Runtime flag OFF -> dormant EventSource wakes immediately without waiting 60s cooldown
  now += 500;
  ctx.applyBridge({ capabilities: { idleQuietPolling: false } });
  assert.equal(sources.length, countBeforeDeactivate + 1, 'F-07: runtime OFF wakes dormant EventSource immediately');
  assert.equal(win.listenerCount('focus'), 0, 'F-07: dormant wake listeners unbound on OFF');

  // Subsequent failure while OFF uses normal 1200ms timer (not backoff/dormant)
  sources.at(-1).onerror();
  assert.deepEqual([...timers.values()].map(t => t.delay), [1200], 'normal 1200ms reconnect restored after OFF');
  { const t = [...timers.values()][0]; timers.clear(); now += t.delay; t.fn(); }

  // Case B: long backoff timer pending (4th failure = 10000ms) -> turning OFF resets timer to 1200ms
  ctx.applyBridge({ capabilities: { idleQuietPolling: true } });
  for (let i = 0; i < 4; i += 1) {
    if (i > 0) {
      const t = [...timers.values()][0];
      timers.clear();
      now += t.delay;
      t.fn();
    }
    sources.at(-1).onerror();
  }
  assert.deepEqual([...timers.values()].map(t => t.delay), [10000], '4th failure scheduled 10000ms backoff');
  ctx.applyBridge({ capabilities: { idleQuietPolling: false } });
  assert.deepEqual([...timers.values()].map(t => t.delay), [1200], 'F-07: long backoff timer reset to 1200ms on OFF');
  { const t = [...timers.values()][0]; timers.clear(); now += t.delay; t.fn(); }

  // Case C: pref-driven quiet polling enters dormant, pref flips off -> onWakeRetry bypasses 60s cooldown
  prefSlow = true;
  for (let i = 0; i < 7; i += 1) {
    if (i > 0) {
      const t = [...timers.values()][0];
      timers.clear();
      now += t.delay;
      t.fn();
    }
    sources.at(-1).onerror();
  }
  assert.equal(timers.size, 0, 'dormant via pref');
  const countBeforePrefWake = sources.length;
  prefSlow = false;
  now += 100; // far under 60s cooldown
  win.dispatch('focus');
  assert.equal(sources.length, countBeforePrefWake + 1, 'F-07: onWakeRetry bypasses 60s cooldown when quiet polling is OFF');
});

// =========================================================================
// 4. F-07 Part 2 (EGDESK_IDLE_QUIET_POLLING):
//    runtime OFF resumes occluded-paused buildResourceGadget polling and unbinds occlusion listener
// =========================================================================
test('F-07 (buildResourceGadget): runtime idleQuietPolling OFF unbinds occlusionstatechange and restarts paused polling at normal pollMs', async () => {
  const v9Block = extractJsBlock(SURFACE_JS, 'IDLEQUIET');
  const gadgetBlock = extractBetween(SURFACE_JS, '  // Four compact host-resource readouts', '  // ============ Top: Viewport Agenda Rail');

  const { doc, win, el, timers } = createMiniDom();
  let now = 2_000_000;
  let prefSlow = false;
  let fetches = 0;
  const payload = {
    version: 1,
    scope: 'host',
    sampledAt: new Date(now).toISOString(),
    cpu: { status: 'ok', percent: 20, basis: 'all-logical-cores', intervalMs: 1000 },
    memory: { status: 'ok', usedBytes: 500, totalBytes: 1000, percent: 50, basis: 'total-minus-os-free' },
    disk: { status: 'ok', usedBytes: 500, totalBytes: 1000, percent: 50, target: 'profile-volume', sampledAt: new Date(now).toISOString() },
    diskIo: { status: 'ok', readBytesPerSecond: 100, writeBytesPerSecond: 100, intervalMs: 1000 },
    network: { status: 'ok', interface: 'en0', rxBytesPerSecond: 100, txBytesPerSecond: 100, intervalMs: 1000 },
  };

  const ctx = {
    SurfaceState,
    state: { codex: {} },
    bridgeUrl: u => u,
    readSurfacePref: () => (prefSlow ? 'on' : 'off'),
    document: doc,
    window: win,
    performance: { now: () => now },
    Date: class FakeDate extends Date { static now() { return now; } },
    AbortController,
    ChromeUtils: { importESModule: () => ResourceReadout },
    el,
    fetch: async () => {
      fetches += 1;
      return { ok: true, json: async () => payload };
    },
  };

  runInNewContext(
    `${v9Block}\n${gadgetBlock}\nglobalThis.makeGadget = buildResourceGadget; globalThis.applyBridge = bridgeIdleQuietPollingField;`,
    ctx,
  );

  // Activate quiet polling and pause via occlusion (document.hidden stays false)
  ctx.applyBridge({ capabilities: { idleQuietPolling: true } });
  ctx.makeGadget();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetches, 1);
  assert.equal(win.listenerCount('occlusionstatechange'), 1, 'occlusion listener bound while ON');
  assert.deepEqual([...timers.values()].map(t => t.delay), [5000]);

  win.isFullyOccluded = true;
  win.dispatch('occlusionstatechange');
  assert.equal(timers.size, 0, 'occluded quiet polling paused with 0 timers');

  // If pref is also on while capability flips off, quiet polling remains active (no premature deactivate)
  prefSlow = true;
  ctx.applyBridge({ capabilities: { idleQuietPolling: false } });
  assert.equal(timers.size, 0, 'pref keeps quiet polling active when capability turns off');
  assert.equal(win.listenerCount('occlusionstatechange'), 1);

  // Re-enable capability, turn pref off, then turn capability off -> resumes normal 1000ms polling immediately
  ctx.applyBridge({ capabilities: { idleQuietPolling: true } });
  prefSlow = false;
  ctx.applyBridge({ capabilities: { idleQuietPolling: false } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(win.listenerCount('occlusionstatechange'), 0, 'F-07: occlusion listener removed on OFF');
  assert.equal(fetches, 2, 'F-07: paused resource polling immediately resumed on OFF');
  assert.deepEqual([...timers.values()].map(t => t.delay), [1000], 'F-07: normal 1000ms pollMs timer restored on OFF');
});

// =========================================================================
// 5. Rules & Off-Path Byte-Identity via git show (a4627621 vs pinned CANDIDATE_COMMIT, EGUARD-safe)
// =========================================================================
test('Rules check: V9 hook scope clean, onCodexChange first line intact, no new flags', () => {
  assert.deepEqual(scopeProblems(SURFACE_JS).problems, []);
  assert.match(SURFACE_JS, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/);
  assert.ok(Array.isArray(BRIDGE_COMPOSITION.notReproduced.flags));
});

test('Off-path byte-identity via git show (a4627621 vs pinned implementation commit, EGUARD-safe)', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned in Stage 2 commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by guard.mjs EGUARD');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  let changed;
  try {
    changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim().split('\n').filter(Boolean);
  } catch (err) {
    if (isGuardError(err)) return t.skip('git diff blocked by guard.mjs EGUARD');
    throw err;
  }

  // 1. Only eg-desk-surface.uc.js changed among production files (zero CSS/helper/resource/F-01..F-05/F-08 edits)
  const prodChanged = changed.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, ['apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js']);

  // 2. Unchanged files touched by other cross-flag items remain byte-identical to B
  for (const rel of [
    'overlay/CSS/eg-desk-surface.uc.css',
    'overlay/resources/EGDeskSurfaceState.sys.mjs',
    'helper/egdesk-real-engine-check.mjs',
    'helper/codex-bridge-server.mjs',
  ]) {
    assert.equal(gitShow(CANDIDATE_COMMIT, rel), gitShow(BASE_COMMIT, rel), `${rel} byte-identical to B`);
  }

  // 3. eg-desk-surface.uc.js outside W11, W13, IDLEQUIET blocks and IDLEQUIET hook lines is 100% byte-identical to B
  const stripSurfaceJs = s => {
    let out = s;
    for (const name of ['UNIFIEDDEBUGDRAWER', 'CHATFIRSTCOMPOSER', 'IDLEQUIET']) {
      out = out.replace(new RegExp(`\\/\\/ EGD-DESIGN-V9-${name}-JS-BEGIN[\\s\\S]*?\\/\\/ EGD-DESIGN-V9-${name}-JS-END`, 'g'), '');
    }
    out = out
      .replace(/\n\n    const unbindWakeListeners = \(\) => \{[\s\S]*?\n    if \(typeof idleQuietPollingOn === 'function' && idleQuietPollingOn\(\)\) bindUnloadQuiet\(\); \/\/ EGDESK_IDLE_QUIET_POLLING \(default off\)/, '')
      .replace(/\n[^\n]*\/\/ EGDESK_IDLE_QUIET_POLLING \(default off\)[^\n]*/g, '');
    return out;
  };
  assert.equal(
    stripSurfaceJs(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurfaceJs(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside W11/W13/IDLEQUIET default-off blocks and hooks is 100% byte-identical to B',
  );
});
