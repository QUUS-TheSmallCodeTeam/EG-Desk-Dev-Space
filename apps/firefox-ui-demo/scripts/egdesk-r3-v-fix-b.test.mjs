// Regression tests and git-show off-path byte-identity proof for R3-v-fix-b:
// High #12..#19 and #21 behind existing default-off flags (zero new flags).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';

import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as ChatFirstComposer from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as DebugInspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as ProgressiveDisclosure from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as ShowNotTell from '../overlay/resources/EGDeskShowNotTell.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as MemoLink from '../overlay/resources/surface/EGDeskSurfaceMemoLink.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';
import {
  compositeOver, contrastRatio, readCssRules, readRootProperties, resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = 'e1debd10e26f10ac55fd3e29f482bf7a728a3bd6';
const CANDIDATE_COMMIT = process.env.R3_V_FIX_B_COMMIT || '86d39c42fc23d1eb95820fbc4d0b0884dcba7d8a';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const surfaceJsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
const surfaceCssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');

function isGuardError(err) {
  const msg = String(err?.message || err?.stderr || err || '');
  return err?.code === 'EGUARD' || msg.includes('EGUARD');
}

function gitShow(ref, relFromApp) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${relFromApp}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function extractJsBlock(src, tag) {
  const begin = src.indexOf(`  // EGD-DESIGN-V9-${tag}-JS-BEGIN`);
  const end = src.indexOf(`  // EGD-DESIGN-V9-${tag}-JS-END`);
  assert.ok(begin > 0 && end > begin, `missing JS section ${tag}`);
  return src.slice(begin, end);
}

function extractCssFlagBlock(src, flag) {
  const startMark = `/* EGD-FLAG-BEGIN ${flag} */`;
  const endMark = `/* EGD-FLAG-END ${flag} */`;
  const begin = src.indexOf(startMark);
  const end = src.indexOf(endMark);
  assert.ok(begin > 0 && end > begin, `missing CSS flag block ${flag}`);
  return src.slice(begin, end + endMark.length);
}

function stripCssFlagBlocks(src, flags) {
  let out = src;
  for (const flag of flags) {
    const re = new RegExp(`^/\\* EGD-FLAG-BEGIN ${flag} \\*/\\n[\\s\\S]*?^/\\* EGD-FLAG-END ${flag} \\*/\\n?`, 'gm');
    out = out.replace(re, '');
  }
  return out;
}

// ============================================================================
// Shared lightweight DOM helper for surface runtime regression tests
// ============================================================================

function matchesSelector(node, selector) {
  if (!node || typeof selector !== 'string') return false;
  for (const raw of selector.split(',')) {
    const sel = raw.trim();
    if (!sel) continue;
    if (sel.includes(' ')) {
      const parts = sel.split(/\s+/).filter(Boolean);
      const last = parts[parts.length - 1];
      if (!matchesSelector(node, last)) continue;
      let cur = node.parentNode;
      let ok = true;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        if (parts[i] === '>') continue;
        while (cur && !matchesSelector(cur, parts[i])) cur = cur.parentNode;
        if (!cur) { ok = false; break; }
        cur = cur.parentNode;
      }
      if (ok) return true;
      continue;
    }
    let rest = sel;
    let negHidden = false;
    if (rest.includes(':not([hidden])')) {
      negHidden = true;
      rest = rest.replace(/:not\(\[hidden\]\)/g, '');
    }
    let negId = null;
    const negIdM = /:not\(#([A-Za-z0-9_-]+)\)/.exec(rest);
    if (negIdM) {
      negId = negIdM[1];
      rest = rest.replace(negIdM[0], '');
    }
    if (negHidden && (node.hidden || node.hasAttribute?.('hidden'))) continue;
    if (negId && node.id === negId) continue;

    let ok = true;
    const idM = /#([A-Za-z0-9_-]+)/g;
    for (const m of rest.matchAll(idM)) {
      if (node.id !== m[1]) { ok = false; break; }
    }
    if (!ok) continue;
    const clsM = /\.([A-Za-z0-9_-]+)/g;
    for (const m of rest.matchAll(clsM)) {
      if (!node.classList?.contains?.(m[1])) { ok = false; break; }
    }
    if (!ok) continue;
    const attrM = /\[([A-Za-z0-9_-]+)(?:="([^"]*)")?\]/g;
    for (const m of rest.matchAll(attrM)) {
      const val = node.getAttribute?.(m[1]);
      if (m[2] === undefined ? val == null : val !== m[2]) { ok = false; break; }
    }
    if (!ok) continue;
    const tagM = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(rest);
    if (tagM && String(node.tagName || '').toLowerCase() !== tagM[1].toLowerCase()) continue;
    return true;
  }
  return false;
}

function makeNode(tag, props = {}, ...children) {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    id: '',
    isConnected: true,
    hidden: false,
    disabled: false,
    value: '',
    scrollTop: 0,
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    _ownerDoc: null,
    _focused: false,
    _rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    _text: '',
    get textContent() {
      if (!this.children.length) return this._text;
      return this._text + this.children.map(c => c.textContent || '').join('');
    },
    set textContent(v) {
      this._text = String(v ?? '');
      this.children = [];
    },
    get parentElement() { return this.parentNode; },
    get firstChild() { return this.children[0] || null; },
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 ? (this.parentNode.children[idx + 1] || null) : null;
    },
    classList: {
      add: (...cs) => cs.forEach(c => { if (c) classes.add(c); }),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      contains: c => classes.has(c),
    },
    setAttribute(k, v) {
      const s = String(v);
      attrs.set(k, s);
      if (k === 'id') this.id = s;
      if (k === 'class') { classes.clear(); s.split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); }
      if (k === 'hidden') this.hidden = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = s;
      }
    },
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return [...classes].join(' ');
      if (attrs.has(k)) return attrs.get(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return String(this.dataset[camel]);
      }
      return null;
    },
    hasAttribute(k) {
      if (k === 'hidden') return this.hidden || attrs.has('hidden');
      return this.getAttribute(k) !== null;
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'hidden') this.hidden = false;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    },
    appendChild(ch) {
      if (ch == null || ch === false) return ch;
      if (typeof ch === 'string' || typeof ch === 'number') {
        this._text += String(ch);
        return ch;
      }
      if (ch.parentNode) ch.remove();
      ch.parentNode = this;
      if (this._ownerDoc && !ch._ownerDoc) ch._ownerDoc = this._ownerDoc;
      this.children.push(ch);
      return ch;
    },
    insertBefore(ch, ref) {
      if (ch == null || ch === false) return ch;
      if (ch.parentNode) ch.remove();
      ch.parentNode = this;
      if (this._ownerDoc && !ch._ownerDoc) ch._ownerDoc = this._ownerDoc;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, ch);
      else this.children.push(ch);
      return ch;
    },
    replaceChildren(...items) {
      this.children = [];
      this._text = '';
      for (const item of items.flat()) this.appendChild(item);
    },
    replaceWith(next) {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) {
        next.parentNode = this.parentNode;
        this.parentNode.children[idx] = next;
        this.parentNode = null;
      }
    },
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
      this.isConnected = false;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const directOnly = sel.startsWith(':scope > ');
      const clean = directOnly ? sel.slice(':scope > '.length) : sel;
      const walk = (p, direct) => {
        for (const ch of p.children) {
          if (matchesSelector(ch, clean)) out.push(ch);
          if (!direct) walk(ch, false);
        }
      };
      walk(this, directOnly);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
      if (opts && typeof opts === 'object' && opts.signal && typeof opts.signal.addEventListener === 'function') {
        opts.signal.addEventListener('abort', () => this.removeEventListener(type, fn), { once: true });
      }
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    listenerCount(type) { return (listeners.get(type) || []).length; },
    dispatchEvent(ev) {
      const type = typeof ev === 'string' ? ev : ev?.type;
      let stopped = Boolean(ev?._stopped);
      const origStop = typeof ev === 'object' ? ev?.stopPropagation : null;
      const eventObj = typeof ev === 'string'
        ? { type, target: this, currentTarget: this, stopPropagation() { stopped = true; this._stopped = true; } }
        : { ...ev, target: ev.target || this, currentTarget: this, stopPropagation() { stopped = true; this._stopped = true; origStop?.call(ev); } };
      for (const fn of (listeners.get(type) || []).slice()) fn(eventObj);
      if (type === 'click' && typeof this.onclick === 'function') this.onclick(eventObj);
      if (type === 'keydown' && typeof this.onkeydown === 'function') this.onkeydown(eventObj);
      if (type === 'input' && typeof this.oninput === 'function') this.oninput(eventObj);
      if (!stopped && type === 'keydown' && this.parentNode && typeof this.parentNode.dispatchEvent === 'function') {
        this.parentNode.dispatchEvent(eventObj);
      }
      return true;
    },
    click() { this.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} }); },
    focus() {
      this._focused = true;
      if (this._ownerDoc) this._ownerDoc._activeElement = this;
    },
    setSelectionRange(a, b) { this._selection = [a, b]; },
    getBoundingClientRect() { return { ...this._rect }; },
  };
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null) continue;
    if (k === 'data' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv == null) continue;
        node.dataset[dk] = String(dv);
        attrs.set(`data-${dk.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(dv));
      }
    } else if (k === 'onclick' || k === 'onkeydown' || k === 'oninput') {
      node[k] = v;
    } else if (k === 'hidden') {
      node.hidden = Boolean(v);
      if (v) attrs.set('hidden', '');
    } else if (k === 'value') {
      node.value = String(v);
    } else {
      node.setAttribute(k, v);
    }
  }
  for (const ch of children.flat()) node.appendChild(ch);
  return node;
}

function makeFakeMutationObserverPool() {
  const pool = [];
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      this.target = null;
      pool.push(this);
    }
    observe(target) {
      this.target = target;
      this.active = true;
    }
    disconnect() {
      this.active = false;
    }
    trigger() {
      if (this.active) this.cb([{ type: 'attributes', attributeName: 'class', target: this.target }], this);
    }
  }
  return { FakeMutationObserver, pool };
}

// ============================================================================
// High #12: W11 contrast, polling skip, focus/scrollTop preserve, Escape layer, panel tabindex
// ============================================================================

test('High #12 (W11): Tab 1 ontology host inherits W2-dark-fix contrast rules passing WCAG AA in light and dark', () => {
  const w11Css = extractCssFlagBlock(surfaceCssSrc, 'EGDESK_UNIFIED_DEBUG_DRAWER');
  assert.match(
    w11Css,
    /#egd-unified-debug-drawer \.egd-ud-ontology-host \.egd-ontology-mapv2-layer-virtual > \.egd-ontology-mapv2-layer-tag/,
  );
  assert.match(
    w11Css,
    /#egd-unified-debug-drawer \.egd-ud-ontology-host \.egd-ontology-mapv2-superseded/,
  );
  assert.match(w11Css, /opacity:\s*initial;/);

  // Verify numeric WCAG AA (>= 4.5:1) contrast for both rules in light and dark themes
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(surfaceCssSrc, { scheme });
    const surfaceBg = resolveColor('var(--egd-surface-elevated)', props);
    const virtualTagBg = compositeOver(
      resolveColor('color-mix(in srgb, var(--egd-account) 16%, transparent)', props),
      surfaceBg,
    );
    const virtualTagFg = resolveColor('color-mix(in srgb, var(--egd-account) 40%, var(--egd-on-surface))', props);
    const virtualRatio = contrastRatio(virtualTagFg, virtualTagBg);
    assert.ok(virtualRatio >= 4.5, `${scheme} virtual layer tag contrast ${virtualRatio} >= 4.5`);

    const supersededFg = resolveColor('var(--egd-on-surface-variant)', props);
    const supersededRatio = contrastRatio(supersededFg, surfaceBg);
    assert.ok(supersededRatio >= 4.5, `${scheme} superseded item contrast ${supersededRatio} >= 4.5`);
  }
});

test('High #12 (W11): panel tabindex="0", unchanged polling skips rebuild, refresh preserves focus & scrollTop, Escape respects higher overlays', () => {
  let lookOn = true;
  let topEscapeLayer = null;
  const docListeners = [];
  const winListeners = [];
  const root = makeNode('html');
  const railRight = makeNode('div', { class: 'egd-rail-right' });
  const rail = makeNode('div', { id: 'egd-desk-rail' }, railRight);
  root.appendChild(rail);

  const doc = {
    documentElement: root,
    _activeElement: null,
    get activeElement() { return this._activeElement; },
    getElementById: id => (root.id === id ? root : root.querySelector(`#${id}`)),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    addEventListener: (type, fn, cap) => docListeners.push({ type, fn, cap: Boolean(cap) }),
    removeEventListener: (type, fn, cap) => {
      const idx = docListeners.findIndex(l => l.type === type && l.fn === fn && l.cap === Boolean(cap));
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  root._ownerDoc = doc;
  const el = (tag, props, ...children) => {
    const n = makeNode(tag, props, ...children);
    n._ownerDoc = doc;
    return n;
  };
  const win = {
    addEventListener: (type, fn) => winListeners.push({ type, fn }),
    removeEventListener: (type, fn) => {
      const idx = winListeners.findIndex(l => l.type === type && l.fn === fn);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };
  const state = {
    codex: {
      connected: true,
      activeThreadId: 'th-1',
      threads: [{ id: 'th-1', title: '테스트 방', inputSources: [], briefingInputs: [] }],
      engines: [{ id: 'codex', label: 'Codex', status: 'ready', version: '1.0.0' }],
      inheritedMcp: [],
      chatProtocol: { runs: {} },
      lastBridgeLatency: 12,
      bridgeFailures: 0,
    },
    boards: { activeBoardId: null, projections: {} },
    contextSuggest: { byThread: {} },
  };
  const block = extractJsBlock(surfaceJsSrc, 'UNIFIEDDEBUGDRAWER');
  const api = new Function(
    'ChromeUtils', 'state', 'document', 'window', 'el', 'designVirtualWatch', 'escapeLayers',
    'resourceGadget', 'recoveryStore', 'deskHistory', 'progressiveDisclosureOnSignal',
    'spawnOntologyMapCard', 'openDeskRecoveryEntry', 'TAG', 'console',
    `${block}\nreturn { bridgeUnifiedDebugDrawerField, openUnifiedDebugDrawer, closeUnifiedDebugDrawer, syncUnifiedDebugDrawerActive };`,
  )(
    { importESModule: () => DebugInspector }, state, doc, win, el,
    { isOn: () => lookOn },
    { top: () => topEscapeLayer },
    { _getSnapshot: () => null }, () => ({ list: () => [] }), { rows: [] },
    () => {}, () => {}, () => {}, '[test]', console,
  );

  api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true }, deskStorageReady: true });
  const trigger = doc.getElementById('egd-unified-debug-drawer-open');
  assert.ok(trigger);
  api.openUnifiedDebugDrawer({ tab: 'diagnostics', opener: trigger });

  const drawer = doc.getElementById('egd-unified-debug-drawer');
  assert.ok(drawer);
  const panelBefore = drawer.querySelector('.egd-ud-panel');
  assert.equal(panelBefore.getAttribute('tabindex'), '0', '.egd-ud-panel must be keyboard-focusable for scrolling');

  // Focus refresh button and scroll panel down
  const refreshBtnBefore = drawer.querySelector('[data-testid="unified-debug-refresh"]');
  refreshBtnBefore.focus();
  panelBefore.scrollTop = 180;

  // Unchanged poll must skip full DOM rebuild (exact same panel and button node instances)
  api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true }, deskStorageReady: true });
  assert.equal(drawer.querySelector('.egd-ud-panel'), panelBefore, 'unchanged poll skips DOM rebuild');
  assert.equal(panelBefore.scrollTop, 180);
  assert.equal(doc.activeElement, refreshBtnBefore);

  // Explicit refresh rebuilds DOM while restoring scrollTop and keyboard focus
  refreshBtnBefore.click();
  const panelAfterRefresh = drawer.querySelector('.egd-ud-panel');
  assert.notEqual(panelAfterRefresh, panelBefore, 'explicit refresh rebuilds panel');
  assert.equal(panelAfterRefresh.scrollTop, 180, 'scrollTop restored after refresh');
  assert.equal(doc.activeElement?.getAttribute('data-testid'), 'unified-debug-refresh', 'focus restored to refresh button');

  // Data change poll also preserves panel scrollTop and panel focus
  panelAfterRefresh.focus();
  panelAfterRefresh.scrollTop = 240;
  state.codex.lastBridgeLatency = 42;
  api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true }, deskStorageReady: true });
  const panelAfterData = drawer.querySelector('.egd-ud-panel');
  assert.equal(panelAfterData.scrollTop, 240, 'scrollTop preserved across data update');
  assert.equal(doc.activeElement, panelAfterData, 'focus restored to tabpanel across data update');

  // Escape yields when #egd-desk-history or a higher escapeLayer is open
  const historyPanel = makeNode('div', { id: 'egd-desk-history' });
  root.appendChild(historyPanel);
  const dispatchEscape = () => {
    const ev = { key: 'Escape', preventDefault() { ev.prevented = true; }, stopPropagation() { ev.stopped = true; } };
    for (const l of docListeners.slice()) if (l.type === 'keydown') l.fn(ev);
    return ev;
  };
  const escWithHistory = dispatchEscape();
  assert.notEqual(escWithHistory.prevented, true, 'Escape yields when #egd-desk-history is open');
  assert.ok(doc.getElementById('egd-unified-debug-drawer'), 'drawer stays open while #egd-desk-history handles Escape');

  historyPanel.remove();
  topEscapeLayer = { id: 'desk-menu', kind: 'menu' };
  const escWithLayer = dispatchEscape();
  assert.notEqual(escWithLayer.prevented, true, 'Escape yields when higher escapeLayers.top() is open');
  assert.ok(doc.getElementById('egd-unified-debug-drawer'));

  // Once higher overlay closes, Escape closes the drawer and restores focus to opener
  topEscapeLayer = null;
  trigger._focused = false;
  const escDrawer = dispatchEscape();
  assert.equal(escDrawer.prevented, true);
  assert.equal(doc.getElementById('egd-unified-debug-drawer'), null);
  assert.equal(trigger._focused, true);
});

// ============================================================================
// High #13: W12 classifyCalmPlaceholderState & calmEmptyStateView recoveryNeeded
// ============================================================================

test('High #13 (W12 P7/P14): recoveryNeeded classifies as error instead of empty', () => {
  assert.equal(ShowNotTell.classifyCalmPlaceholderState({ empty: true, recoveryNeeded: true }), 'error');
  assert.equal(ShowNotTell.classifyCalmPlaceholderState({ empty: true, recoveryNeeded: false }), 'empty');
  assert.equal(ShowNotTell.classifyCalmPlaceholderState({ empty: true }), 'empty');

  const view = FirstRun.calmEmptyStateView('board', { recoveryNeeded: true });
  assert.equal(view.state, 'error');
  assert.equal(view.isError, true);
  assert.equal(view.isEmpty, false);
  assert.equal(view.role, 'alert');
  assert.equal(view.factLine, FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.recovery);

  const normalEmpty = FirstRun.calmEmptyStateView('board', {});
  assert.equal(normalEmpty.state, 'empty');
  assert.equal(normalEmpty.isEmpty, true);
  assert.equal(normalEmpty.isError, false);
});

// ============================================================================
// High #14: W13 isEngineInP7ErrorState parity & threadHasApprovalOrPermissionWait isolation
// ============================================================================

test('High #14 (W13 P7): isEngineInP7ErrorState matches S11 on auth/permission/disconnect/expired and isolates approval waits per thread', () => {
  const cases = [
    ['codex authFailed', { id: 't1', engineId: 'codex' }, { connected: true, authStatus: { isLoggedIn: true, access: { state: 'authFailed' } } }, { ready: true, engineId: 'codex' }],
    ['codex permissionDenied', { id: 't1', engineId: 'codex' }, { connected: true, authStatus: { isLoggedIn: true, access: { state: 'permissionDenied' } } }, { ready: true, engineId: 'codex' }],
    ['engine disconnected', { id: 't1', engineId: 'claude' }, { connected: true, engines: [{ id: 'claude', status: 'disconnected' }] }, { ready: true, engineId: 'claude' }],
    ['engine decisionPending', { id: 't1', engineId: 'claude' }, { connected: true, engines: [{ id: 'claude', status: 'decisionPending' }] }, { ready: true, engineId: 'claude' }],
    ['profile expired', { id: 't1', engineId: 'antigravity' }, { connected: true, engines: [{ id: 'antigravity', status: 'ready', profiles: [{ active: true, auth: { status: 'expired' } }] }] }, { ready: true, engineId: 'antigravity' }],
    ['readiness permissionDenied', { id: 't1', engineId: 'codex' }, { connected: true, authStatus: { isLoggedIn: true } }, { ready: true, permissionDenied: true, engineId: 'codex' }],
  ];

  for (const [label, thread, codex, readiness] of cases) {
    assert.equal(
      ChatFirstComposer.isEngineInP7ErrorState(thread, codex, readiness),
      true,
      `W13 isEngineInP7ErrorState must detect ${label}`,
    );
    if (label !== 'engine decisionPending') {
      assert.equal(
        ProgressiveDisclosure.isEngineChipErrorState(thread, codex, readiness, thread.engineId),
        true,
        `S11 parity for ${label}`,
      );
    }
    const reveal = ChatFirstComposer.shouldRevealComposerControls(
      ChatFirstComposer.extractComposerControlSignals({ thread, codex, readiness }),
    );
    assert.equal(reveal.reveal, true, `${label}: must auto-reveal`);
    assert.equal(reveal.mode, 'p7', `${label}: must enter P7 mode`);
  }

  // Thread isolation: approval wait on thread A (via localThreadId or clientThreadId) must NOT leak to idle thread B
  const codexWithOtherThreadRun = {
    connected: true,
    authStatus: { isLoggedIn: true },
    engines: [{ id: 'codex', status: 'ready' }],
    chatProtocol: {
      runs: {
        'run-a': { localThreadId: 'thread-A', conversationId: 'conv-A', status: 'approval-required' },
        'run-c': { clientThreadId: 'thread-C', conversationId: 'conv-C', approvals: [{ status: 'pending' }] },
      },
    },
  };
  const sigA = ChatFirstComposer.extractComposerControlSignals({
    thread: { id: 'thread-A', conversationId: 'conv-A', inputSources: [] },
    codex: codexWithOtherThreadRun,
    readiness: { ready: true, engineId: 'codex' },
  });
  assert.equal(sigA.approvalRequired, true, 'thread A sees its own localThreadId approval wait');

  const sigC = ChatFirstComposer.extractComposerControlSignals({
    thread: { id: 'thread-C', conversationId: 'conv-C', inputSources: [] },
    codex: codexWithOtherThreadRun,
    readiness: { ready: true, engineId: 'codex' },
  });
  assert.equal(sigC.approvalRequired, true, 'thread C sees its own clientThreadId approval wait');

  const sigB = ChatFirstComposer.extractComposerControlSignals({
    thread: { id: 'thread-B', conversationId: 'conv-B', inputSources: [] },
    codex: codexWithOtherThreadRun,
    readiness: { ready: true, engineId: 'codex' },
  });
  assert.equal(sigB.approvalRequired, false, 'idle thread B must NOT inherit thread A/C approval wait');
  assert.equal(ChatFirstComposer.shouldRevealComposerControls(sigB).reveal, false);
});

// ============================================================================
// High #15: W13 x V9-COMPOSER2 CSS override, Board Thread hidden mention Escape, OFF->ON recovery
// ============================================================================

test('High #15 (W13): CSS keeps collapsed suggestion in-flow when tray hidden, hidden mention menu allows Escape, OFF->ON restores toggle & listeners cleanly', () => {
  // 1. CSS override sits inside EGDESK_CHAT_FIRST_COMPOSER (pre-look) with higher specificity than V9-COMPOSER2
  const w13Css = extractCssFlagBlock(surfaceCssSrc, 'EGDESK_CHAT_FIRST_COMPOSER');
  const rules = readCssRules(w13Css);
  const suggestSel = ':root.egd-chat-first-composer[data-egd-chat-first-composer="on"] .egd-codex-footer > .egd-context-suggest[data-collapsed="true"]:has(+ .egd-codex-input-row[data-egd-composer-revealed] > .egd-chat-input-tray)';
  const rowRule = rules.find(r => r.selectors.includes(suggestSel));
  assert.ok(rowRule, 'W13 must override folded suggestion layout when tray is collapsed');
  const rowDecls = Object.fromEntries(rowRule.declarations);
  assert.equal(rowDecls.position, 'static');
  assert.equal(rowDecls['block-size'], 'auto');

  const headRule = rules.find(r => r.selectors.includes(`${suggestSel} > .egd-context-suggest-head`));
  assert.ok(headRule, 'W13 must override folded suggestion head positioning when tray is collapsed');
  const headDecls = Object.fromEntries(headRule.declarations);
  assert.equal(headDecls.position, 'static');
  assert.equal(headDecls['pointer-events'], 'auto');

  // 2. Runtime: Board Thread hidden mention menu + OFF -> ON toggle recovery
  let lookOn = true;
  const { FakeMutationObserver, pool } = makeFakeMutationObserverPool();
  const root = makeNode('html');
  const footer = makeNode('div', { class: 'egd-codex-footer' });
  const mentionMenu = makeNode('div', { class: 'egd-codex-mention-menu', hidden: true });
  const inputRow = makeNode('div', { class: 'egd-codex-input-row' });
  const tray = makeNode('div', { class: 'egd-chat-input-tray' },
    makeNode('button', { type: 'button', data: { testid: 'chat-attach-open' } }, '+ 첨부'),
    makeNode('button', { type: 'button', data: { testid: 'chat-project-open' } }, '실행 프로젝트'),
  );
  const input = makeNode('textarea', { class: 'egd-codex-input', data: { threadId: 'board-th-1' } });
  inputRow.appendChild(tray);
  inputRow.appendChild(input);
  footer.appendChild(mentionMenu);
  footer.appendChild(inputRow);
  root.appendChild(footer);

  const thread = { id: 'board-th-1', inputSources: [], briefingInputs: [] };
  const state = {
    codex: {
      connected: true,
      activeThreadId: 'board-th-1',
      threads: [thread],
      authStatus: { isLoggedIn: true },
      engines: [{ id: 'codex', status: 'ready' }],
    },
  };
  const doc = {
    documentElement: root,
    activeElement: null,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const win = {
    MutationObserver: FakeMutationObserver,
    addEventListener() {},
    removeEventListener() {},
  };
  const block = extractJsBlock(surfaceJsSrc, 'CHATFIRSTCOMPOSER');
  const api = new Function(
    'ChromeUtils', 'state', 'document', 'window', 'el', 'designVirtualWatch',
    'ChatState', 'ChatStatusView', 'codexRuns', 'chatRequestProjectSelection',
    'chatRoomProjectState', 'openChatInputPanel', 'openChatRequestProjectPanel', 'TAG', 'console',
    `${block}\nreturn { bridgeChatFirstComposerField, syncChatFirstComposerActive, chatFirstComposerEnhance, chatFirstComposerOn };`,
  )(
    { importESModule: () => ChatFirstComposer }, state, doc, win, makeNode,
    { isOn: () => lookOn },
    { chatThreadReadiness: () => ({ ready: true, engineId: 'codex' }) },
    { waitingAskCount: () => 0 },
    () => [],
    () => ({ target: null, invalid: false }),
    () => ({ status: 'ready', value: { status: 'none' } }),
    () => {}, () => {}, '[test]', console,
  );

  api.bridgeChatFirstComposerField({ capabilities: { chatFirstComposer: true } });
  api.chatFirstComposerEnhance({ footer, thread, codex: state.codex });

  // Open tools manually, then press Escape while Board Thread's mention menu is mounted-but-hidden
  const toggle1 = inputRow.querySelector('.egd-cfc-toggle');
  assert.ok(toggle1);
  toggle1.click();
  assert.equal(inputRow.dataset.egdComposerRevealed, 'true');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(inputRow.dataset.egdComposerRevealed, 'false', 'Escape must collapse manual tools when mention menu is hidden');

  // When mention menu is actually open (hidden=false), Escape must NOT collapse tools
  toggle1.click();
  assert.equal(inputRow.dataset.egdComposerRevealed, 'true');
  mentionMenu.hidden = false;
  mentionMenu.removeAttribute('hidden');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(inputRow.dataset.egdComposerRevealed, 'true', 'Escape yields when mention menu is visible');
  mentionMenu.setAttribute('hidden', '');

  // Runtime designVirtual OFF -> tears down toggle and removes all input/tray listeners cleanly
  lookOn = false;
  pool[0].trigger();
  assert.equal(inputRow.querySelector('.egd-cfc-toggle'), null, 'toggle removed when look turns OFF');
  assert.equal(footer.listenerCount('keydown'), 0, 'footer keydown listener cleaned up on OFF');
  assert.equal(input.listenerCount('keydown'), 0, 'input keydown listener cleaned up on OFF');
  assert.equal(tray.listenerCount('focusin'), 0, 'tray focusin listener cleaned up on OFF');
  assert.equal(input._egdCfcBound, undefined);

  // Runtime designVirtual OFF -> ON restores toggle and fresh single listeners
  lookOn = true;
  pool[0].trigger();
  const toggle2 = inputRow.querySelector('.egd-cfc-toggle');
  assert.ok(toggle2, 'toggle button recovered when look flips back ON');
  assert.equal(inputRow.dataset.egdComposerRevealed, 'false');
  assert.equal(footer.listenerCount('keydown'), 1, 'exactly one footer keydown listener bound after recovery');
  assert.equal(input.listenerCount('keydown'), 0, 'no duplicate input keydown listener bound after recovery');
  assert.equal(tray.listenerCount('focusin'), 1, 'exactly one focusin listener bound after recovery');
  toggle2.click();
  assert.equal(inputRow.dataset.egdComposerRevealed, 'true', 'recovered toggle opens controls cleanly');
});

// ============================================================================
// High #16: W7, W11, W12, S11 runtime designVirtual toggle observer & bridgeDesignVirtualField sync
// ============================================================================

test('High #16 (W7/W11/W12/S11): bridgeDesignVirtualField hooks and MutationObservers tear down cleanly on runtime designVirtual OFF', () => {
  const b1 = surfaceJsSrc.indexOf('  function bridgeDesignVirtualField(bridgeState) {');
  const e1 = surfaceJsSrc.indexOf('\n  }', b1);
  const dvBlock = surfaceJsSrc.slice(b1, e1 + 4);
  for (const fnName of [
    'syncProgressiveDisclosureActive',
    'syncOntologyWorldLoopActive',
    'syncUnifiedDebugDrawerActive',
    'syncFirstRunCalmOnboardingActive',
  ]) {
    assert.ok(dvBlock.includes(fnName), `bridgeDesignVirtualField must call ${fnName}`);
  }

  // 1. W7 MutationObserver runtime teardown when designVirtual flips OFF
  {
    let lookOn = true;
    let ontoRenders = 0;
    const { FakeMutationObserver, pool } = makeFakeMutationObserverPool();
    const root = makeNode('html');
    const ontoCard = makeNode('div', { class: 'egd-ontology-card' });
    ontoCard._ontologyGraph = { mapV2: true };
    ontoCard._ontologyRender = () => { ontoRenders += 1; };
    const receipts = makeNode('div', { class: 'egd-codex-receipts' },
      makeNode('div', { class: 'egd-ontology-loop-used-row' }, 'used'),
    );
    const input = makeNode('textarea', { class: 'egd-codex-input' });
    input.dataset.memoryLoopAction = 'correct';
    root.appendChild(ontoCard);
    root.appendChild(receipts);
    root.appendChild(input);
    const doc = {
      documentElement: root,
      querySelectorAll: sel => root.querySelectorAll(sel),
    };
    const winListeners = [];
    const win = {
      MutationObserver: FakeMutationObserver,
      setTimeout: fn => { fn(); return 1; },
      addEventListener: (t, fn) => winListeners.push({ t, fn }),
      removeEventListener: (t, fn) => {
        const idx = winListeners.findIndex(l => l.t === t && l.fn === fn);
        if (idx >= 0) winListeners.splice(idx, 1);
      },
    };
    const block = extractJsBlock(surfaceJsSrc, 'ONTOWORLDLOOP');
    const api = new Function(
      'state', 'document', 'window', 'el', 'designVirtualWatch', 'ontologyMapV2Module',
      'recordChatCard', 'recordWindowPlacement', 'spawnOntologyMapCard', 'ontologyRecordLinks',
      'persistentEntityGeometry', 'safeViewportWorldRect', 'focusCanvasEntity',
      `${block}\nreturn { bridgeOntologyWorldLoopField, ontologyWorldLoopOn };`,
    )(
      { codex: {} }, doc, win, makeNode, { isOn: () => lookOn },
      () => null, () => null, () => null, () => null, {}, () => null, () => null, () => {},
    );

    api.bridgeOntologyWorldLoopField({ capabilities: { ontologyWorldLoop: true } });
    assert.equal(api.ontologyWorldLoopOn(), true);
    assert.equal(pool.length, 1);
    assert.equal(pool[0].active, true);

    lookOn = false;
    pool[0].trigger();
    assert.equal(api.ontologyWorldLoopOn(), false);
    assert.ok(ontoRenders >= 2, 'ontology card re-rendered on designVirtual OFF');
    assert.equal(root.querySelector('.egd-ontology-loop-used-row'), null, 'W7 receipt row removed on look OFF');
    assert.equal(input.dataset.memoryLoopAction, undefined, 'W7 composer dataset cleared on look OFF');

    // Unload disconnects observer cleanly
    for (const l of winListeners.slice()) if (l.t === 'unload') l.fn();
    assert.equal(pool[0].active, false);
  }

  // 2. W11 MutationObserver runtime teardown when designVirtual flips OFF
  {
    let lookOn = true;
    const { FakeMutationObserver, pool } = makeFakeMutationObserverPool();
    const root = makeNode('html');
    const rail = makeNode('div', { id: 'egd-desk-rail' }, makeNode('div', { class: 'egd-rail-right' }));
    root.appendChild(rail);
    const docListeners = [];
    const doc = {
      documentElement: root,
      activeElement: null,
      getElementById: id => root.querySelector(`#${id}`),
      querySelector: sel => root.querySelector(sel),
      querySelectorAll: sel => root.querySelectorAll(sel),
      addEventListener: (t, fn, cap) => docListeners.push({ t, fn, cap: Boolean(cap) }),
      removeEventListener: (t, fn, cap) => {
        const idx = docListeners.findIndex(l => l.t === t && l.fn === fn && l.cap === Boolean(cap));
        if (idx >= 0) docListeners.splice(idx, 1);
      },
    };
    const winListeners = [];
    const win = {
      MutationObserver: FakeMutationObserver,
      addEventListener: (t, fn) => winListeners.push({ t, fn }),
      removeEventListener: (t, fn) => {
        const idx = winListeners.findIndex(l => l.t === t && l.fn === fn);
        if (idx >= 0) winListeners.splice(idx, 1);
      },
    };
    const block = extractJsBlock(surfaceJsSrc, 'UNIFIEDDEBUGDRAWER');
    const api = new Function(
      'ChromeUtils', 'state', 'document', 'window', 'el', 'designVirtualWatch',
      'resourceGadget', 'recoveryStore', 'deskHistory', 'progressiveDisclosureOnSignal',
      'spawnOntologyMapCard', 'openDeskRecoveryEntry', 'TAG', 'console',
      `${block}\nreturn { bridgeUnifiedDebugDrawerField, openUnifiedDebugDrawer, unifiedDebugDrawerOn };`,
    )(
      { importESModule: () => DebugInspector },
      { codex: { threads: [], engines: [], inheritedMcp: [], chatProtocol: { runs: {} } }, boards: { projections: {} } },
      doc, win, makeNode, { isOn: () => lookOn },
      null, () => ({ list: () => [] }), { rows: [] }, () => {}, () => {}, () => {}, '[test]', console,
    );

    api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true } });
    api.openUnifiedDebugDrawer({ tab: 'runtime' });
    assert.ok(doc.getElementById('egd-unified-debug-drawer'));
    assert.equal(root.classList.contains('egd-unified-debug-drawer'), true);
    assert.equal(pool.length, 1);

    lookOn = false;
    pool[0].trigger();
    assert.equal(api.unifiedDebugDrawerOn(), false);
    assert.equal(doc.getElementById('egd-unified-debug-drawer'), null, 'open drawer closed on look OFF');
    assert.equal(root.classList.contains('egd-unified-debug-drawer'), false, 'root class removed on look OFF');
    assert.equal(docListeners.length, 0, 'global keydown listener removed on look OFF');

    for (const l of winListeners.slice()) if (l.t === 'unload') l.fn();
    assert.equal(pool[0].active, false);
  }

  // 3. W12 MutationObserver runtime teardown when designVirtual flips OFF
  {
    let lookOn = true;
    const { FakeMutationObserver, pool } = makeFakeMutationObserverPool();
    const root = makeNode('html');
    const doc = {
      documentElement: root,
      getElementById: id => root.querySelector(`#${id}`),
      querySelector: sel => root.querySelector(sel),
      querySelectorAll: sel => root.querySelectorAll(sel),
    };
    const winListeners = [];
    const win = {
      MutationObserver: FakeMutationObserver,
      addEventListener: (t, fn, cap) => winListeners.push({ t, fn, cap: Boolean(cap) }),
      removeEventListener: (t, fn, cap) => {
        const idx = winListeners.findIndex(l => l.t === t && l.fn === fn && l.cap === Boolean(cap));
        if (idx >= 0) winListeners.splice(idx, 1);
      },
      setTimeout: fn => 1,
      clearTimeout() {},
    };
    const block = extractJsBlock(surfaceJsSrc, 'FIRSTRUNCALMONBOARDING');
    const api = new Function(
      'ChromeUtils', 'FirstRun', 'ShowNotTell', 'state', 'document', 'window', 'el', 'designVirtualWatch',
      'progressiveDisclosureModule', 'progressiveDisclosureOnSignal', 'progressiveDisclosureEnsureState',
      'prefersReducedMotion', 'recoveryStore', 'TAG', 'console',
      `${block}\nreturn { bridgeFirstRunCalmOnboardingField, firstRunCalmOn };`,
    )(
      { importESModule: () => FirstRun }, FirstRun, ShowNotTell,
      { codex: { threads: [], engines: [] } }, doc, win, makeNode, { isOn: () => lookOn },
      () => ProgressiveDisclosure, () => {}, () => ProgressiveDisclosure.DEFAULT_PROGRESSIVE_STATE,
      () => false, () => ({ list: () => [] }), '[test]', console,
    );

    api.bridgeFirstRunCalmOnboardingField({ capabilities: { firstRunCalmOnboarding: true } });
    assert.equal(api.firstRunCalmOn(), true);
    assert.equal(root.classList.contains('egd-first-run-calm-onboarding'), true);
    assert.equal(winListeners.filter(l => l.t === 'keydown').length, 1);
    assert.equal(pool.length, 1);

    lookOn = false;
    pool[0].trigger();
    assert.equal(api.firstRunCalmOn(), false);
    assert.equal(root.classList.contains('egd-first-run-calm-onboarding'), false, 'W12 root class removed on look OFF');
    assert.equal(root.hasAttribute('data-egd-calm-onboarding'), false, 'W12 root attr removed on look OFF');
    assert.equal(winListeners.filter(l => l.t === 'keydown').length, 0, 'W12 window keydown listener removed on look OFF');

    for (const l of winListeners.slice()) if (l.t === 'unload') l.fn();
    assert.equal(pool[0].active, false);
  }
});

// ============================================================================
// High #17 & #18: W10 CSS [hidden], follow-up ask merge + input event, Escape jumpBackAnswerId, global returnView
// ============================================================================

test('High #17 (W10 CSS): [hidden] briefing action buttons stay display:none instead of being forced inline-flex', () => {
  const w10Css = extractCssFlagBlock(surfaceCssSrc, 'EGDESK_CANVAS_ANSWER_BRIEFING');
  const rules = readCssRules(w10Css);
  const visibleActionRule = rules.find(r =>
    r.selectors.includes(':root.egd-canvas-answer-briefing .egd-canvas-briefing-action:not([hidden])'),
  );
  assert.ok(visibleActionRule, 'display: inline-flex must be scoped to :not([hidden])');
  assert.equal(Object.fromEntries(visibleActionRule.declarations).display, 'inline-flex');

  const hiddenActionRule = rules.find(r =>
    r.selectors.includes(':root.egd-canvas-answer-briefing .egd-canvas-briefing-action[hidden]'),
  );
  assert.ok(hiddenActionRule, 'explicit [hidden] { display: none; } safeguard must exist');
  assert.equal(Object.fromEntries(hiddenActionRule.declarations).display, 'none');

  // Ensure no unscoped .egd-canvas-briefing-action rule sets display: inline-flex
  const bareInlineFlex = rules.find(r =>
    r.selectors.includes(':root.egd-canvas-answer-briefing .egd-canvas-briefing-action')
    && Object.fromEntries(r.declarations).display === 'inline-flex',
  );
  assert.equal(bareInlineFlex, undefined);
});

test('High #18 (W10): follow-up ask updates non-empty composer + dispatches input, Escape preserves jumpBackAnswerId, animated glide records global returnView', () => {
  // 1. Pure state machine: Escape preserves jumpBackAnswerId and canJumpBack
  const origin = { pan: { x: 0, y: 0 }, zoom: 1 };
  const geometries = new Map([
    ['c1', { x: 1200, y: 800, width: 420, height: 320 }],
    ['c2', { x: 2000, y: 800, width: 420, height: 320 }],
  ]);
  const started = BriefingFlow.startBriefingFlow({
    answerId: 'ans-18',
    threadId: 'th-18',
    steps: [
      { id: 's1', stepNumber: 1, stepIndex: 0, targetCardId: 'c1', cardTitle: '매출표', label: '매출표', note: '1분기', annotationType: 'box' },
      { id: 's2', stepNumber: 2, stepIndex: 1, targetCardId: 'c2', cardTitle: '리포트', label: '리포트', note: '요약', annotationType: 'box' },
    ],
    stepIndex: 0,
    originCamera: origin,
    currentCamera: origin,
    cardGeometries: geometries,
    safeRect: { left: 100, top: 64, right: 1240, bottom: 680, width: 1140, height: 616 },
    reducedMotion: false,
    now: 1000,
  });
  assert.equal(started.state.jumpBackAnswerId, 'ans-18');
  const escaped = BriefingFlow.interruptBriefingFlow(started.state, { reason: 'escape' });
  assert.equal(escaped.state.status, 'idle');
  assert.equal(escaped.state.canJumpBack, true);
  assert.equal(escaped.state.jumpBackAnswerId, 'ans-18');

  // 2. Surface runtime: non-empty composer merge + input event, Escape keeps jumpBackBtn visible, animated glide populates global returnView
  const root = makeNode('html');
  const canvasLayer = makeNode('div', { id: 'egd-canvas-layer' });
  const c1 = makeNode('div', { id: 'c1', class: 'egd-canvas-card egd-file-card', data: { title: '매출표' } });
  const c2 = makeNode('div', { id: 'c2', class: 'egd-canvas-card egd-file-card', data: { title: '리포트' } });
  canvasLayer.appendChild(c1);
  canvasLayer.appendChild(c2);
  const composer = makeNode('textarea', { class: 'egd-codex-input', data: { threadId: 'th-18' }, value: '기존 초안 내용' });
  let inputEvents = 0;
  composer.addEventListener('input', () => { inputEvents += 1; });
  const msgStack = makeNode('div', { class: 'egd-codex-message-stack' });
  root.appendChild(canvasLayer);
  root.appendChild(composer);
  root.appendChild(msgStack);

  const returnView = ViewportExtras.createReturnView();
  const winListeners = new Map();
  let rafId = 1;
  const rafs = new Map();
  const state = {
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    zoom: 1,
    zoomTarget: 1,
    surface: {},
    cardFullscreen: null,
    codex: { activeThreadId: 'th-18' },
    codexBridge: { setDraft(text) { composer._bridgeDraft = text; } },
    setCanvasViewportTarget(cam) {
      state.panTarget = { ...cam.pan };
      state.pan = { ...cam.pan };
      state.zoomTarget = cam.zoom;
      state.zoom = cam.zoom;
    },
    rememberCanvasReturnView(options) {
      if (options?.from && options?.to) {
        return returnView.rememberIfMoved(options.from, options.to);
      }
      const before = { pan: { ...state.panTarget }, zoom: state.zoomTarget };
      Promise.resolve().then(() => {
        returnView.rememberIfMoved(before, { pan: { ...state.panTarget }, zoom: state.zoomTarget });
      });
      return true;
    },
  };
  const doc = {
    documentElement: root,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 760,
    requestAnimationFrame: fn => { const id = rafId++; rafs.set(id, fn); return id; },
    cancelAnimationFrame: id => rafs.delete(id),
    addEventListener: (t, fn) => { if (!winListeners.has(t)) winListeners.set(t, []); winListeners.get(t).push(fn); },
    removeEventListener: (t, fn) => {
      const list = winListeners.get(t);
      if (list) { const idx = list.indexOf(fn); if (idx >= 0) list.splice(idx, 1); }
    },
  };

  const block = extractJsBlock(surfaceJsSrc, 'CANVASBRIEFING');
  const api = new Function(
    'ChromeUtils', 'state', 'document', 'window', 'el', 'designVirtualWatch',
    'prefersReducedMotion', 'safeViewportRect', 'persistentEntityGeometry',
    'minimapEntityTitle', 'getCodexThreadDraft', 'performance', 'TAG', 'console',
    `${block}\nreturn { bridgeCanvasAnswerBriefingField, canvasAnswerBriefingPlaceChips, canvasAnswerBriefingJumpBack, getFlow: () => canvasAnswerBriefingFlow };`,
  )(
    { importESModule: () => BriefingFlow }, state, doc, win, makeNode,
    { isOn: () => true }, () => false,
    () => ({ left: 100, top: 64, right: 1240, bottom: 680, width: 1140, height: 616 }),
    card => geometries.get(card.id) || null,
    card => card.dataset.title,
    () => '',
    { now: () => 1000 }, '[test]', console,
  );

  api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });
  const row = api.canvasAnswerBriefingPlaceChips(msgStack, { id: 'th-18' }, {
    id: 'msg-18',
    role: 'assistant',
    status: 'completed',
    answerId: 'ans-18',
    briefing: {
      steps: [
        { targetCardId: 'c1', label: '매출표', note: '1분기' },
        { targetCardId: 'c2', label: '리포트', note: '요약' },
      ],
    },
  }, null);
  assert.ok(row);

  // Click step 1 -> starts animated glide; BEFORE any RAF ticks, global returnView already recorded origin!
  const stepBtn = row.querySelector('[data-testid="canvas-briefing-step"]');
  stepBtn.click();
  assert.equal(api.getFlow().status, 'gliding');
  assert.equal(
    returnView.available({ pan: { x: 1200, y: 800 }, zoom: 1 }),
    true,
    'global returnView must record departure camera directly for animated glide',
  );

  // Follow-up ask merges with existing non-empty composer.value and dispatches input event
  const askBtn = row.querySelector('[data-testid="canvas-briefing-ask"]');
  assert.equal(askBtn.hidden, false);
  askBtn.click();
  for (const [id, fn] of [...rafs.entries()]) {
    rafs.delete(id);
    fn(1016);
  }
  assert.match(composer.value, /^기존 초안 내용\n\[브리핑 1단계 · 매출표\]/, 'existing draft merged into non-empty composer.value');
  assert.equal(inputEvents, 1, 'input event dispatched on composer');

  // Escape interrupts briefing: annotations clear, status becomes idle, but jumpBackBtn stays visible!
  const backBtn = row.querySelector('[data-testid="canvas-briefing-jumpback"]');
  for (const fn of (winListeners.get('keydown') || []).slice()) {
    fn({ key: 'Escape', isComposing: false });
  }
  assert.equal(api.getFlow().status, 'idle');
  assert.equal(api.getFlow().jumpBackAnswerId, 'ans-18');
  assert.equal(backBtn.hidden, false, '출발 시점으로 button stays visible after Escape interrupt');

  // Clicking jumpBack restores originCamera and hides backBtn
  state.panTarget = { x: 900, y: 600 };
  backBtn.click();
  assert.deepEqual(state.panTarget, origin.pan);
  assert.equal(backBtn.hidden, true);
});

// ============================================================================
// High #19: W8 1:N chat/result/evidence fields & Place Switcher listitem + sibling buttons + focus preserve
// ============================================================================

test('High #19 (W8): placeOntologyCardDescriptor fills chat/result/evidence refs and Place Switcher uses role="listitem" + sibling buttons with focus retention', () => {
  const root = makeNode('html');
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  const chatCard = makeNode('div', {
    id: 'chat-card-1',
    class: 'egd-canvas-card egd-chat-card',
    data: { deskWindowKind: 'chat', projectionId: 'proj-a', boardId: 'board-a', threadId: 'th-1' },
  });
  const fileCard = makeNode('div', {
    id: 'file-card-1',
    class: 'egd-canvas-card egd-file-card',
    data: { deskWindowKind: 'file', projectionId: 'proj-b', boardId: 'board-b' },
  });
  fileCard._fileView = { openFilePath: () => '/docs/spec.md' };
  const resultCard = makeNode('div', {
    id: 'result-card-1',
    class: 'egd-canvas-card egd-result-card',
    data: { deskWindowKind: 'result', projectionId: 'proj-b', boardId: 'board-b' },
  });
  resultCard._resultRecord = { source: { threadId: 'th-1' }, artifacts: [{ target: { path: '/docs/spec.md' } }] };
  const evidenceCard = makeNode('div', {
    id: 'evidence-card-1',
    class: 'egd-canvas-card egd-browser-card',
    data: { deskWindowKind: 'browser', projectionId: 'proj-b', boardId: 'board-b' },
  });
  evidenceCard._inputReference = { threadId: 'th-1', localSource: { sourceRef: { viewId: 'file-card-1' } } };

  layer.appendChild(chatCard);
  layer.appendChild(fileCard);
  layer.appendChild(resultCard);
  layer.appendChild(evidenceCard);
  root.appendChild(layer);

  const doc = {
    documentElement: root,
    _activeElement: null,
    get activeElement() { return this._activeElement; },
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  root._ownerDoc = doc;
  const el = (tag, props, ...children) => {
    const n = makeNode(tag, props, ...children);
    n._ownerDoc = doc;
    return n;
  };
  const state = {
    activeEntityId: 'chat-card-1',
    agenda: { switcherQuery: '', switcherFilter: 'all' },
    codex: {
      chatCardEntityId: 'chat-card-1',
      activeThreadId: 'th-1',
      threads: [{
        id: 'th-1',
        inputSources: [{ sourceRef: { viewId: 'file-card-1', path: '/docs/spec.md' } }],
        briefingInputs: [],
        messages: [{ artifacts: [{ target: { path: '/docs/out.md' } }] }],
      }],
    },
    boards: {
      projections: {
        'proj-a': { id: 'proj-a', boardId: 'board-a', title: '작업실 A', members: [{ viewId: 'chat-card-1' }] },
        'proj-b': { id: 'proj-b', boardId: 'board-b', title: '회의실 B', members: [{ viewId: 'file-card-1' }, { viewId: 'result-card-1' }, { viewId: 'evidence-card-1' }] },
      },
    },
  };
  const block = extractJsBlock(surfaceJsSrc, 'PLACEONTOLOGY');
  const api = new Function(
    'state', 'document', 'window', 'el', 'SurfaceState', 'MemoLink', 'MemoState', 'BoardLifecycle',
    'designVirtualWatch', 'persistentEntityGeometry', 'isCardFullscreen', 'prefersReducedMotion',
    'agendaListEntries', 'agendaFilterCounts', 'coerceAgendaStore', 'startBoardDraw', 'saveBoardWithNotice',
    'jointUI', 'deskIcon', 'switchAgenda', 'beginAgendaRename', 'duplicateAgenda', 'setAgendaArchived',
    'deleteAgenda', 'closeAgendaSwitcher', 'createNewAgenda', 'restoreAgendaFromTrash', 'purgeAgendaFromTrash',
    'renderAgendaSwitcherPanel',
    `${block}\nreturn { bridgePlaceObjectOntologyField, placeOntologyCardDescriptor, placeOntologyRenderSwitcher };`,
  )(
    state, doc, { innerWidth: 1280, innerHeight: 720, addEventListener() {}, removeEventListener() {}, requestAnimationFrame: fn => { fn(); return 1; }, cancelAnimationFrame() {} },
    el, SurfaceState, MemoLink, MemoState, { trashedBoardEntries: () => [], boardArchiveAction: () => ({ archive: true, label: '보관' }) },
    { isOn: () => true }, () => ({ x: 0, y: 0, width: 300, height: 220 }), () => false, () => false,
    () => [
      { id: 'board-a', title: '작업실 A', current: true, count: 2 },
      { id: 'board-b', title: '회의실 B', current: false, count: 3 },
    ],
    () => ({ all: 2, recent: 1, closed: 0, archived: 0 }),
    () => ({}), () => {}, () => {}, () => ({ panel() {} }), () => makeNode('span'),
    () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {},
  );

  api.bridgePlaceObjectOntologyField({ capabilities: { placeObjectOntology: true } });

  // 1. Descriptor fills 1:N chat/result/evidence fields
  const chatDesc = api.placeOntologyCardDescriptor(chatCard, layer);
  assert.deepEqual(chatDesc.chatAttachedViewIds, ['file-card-1']);
  assert.deepEqual(chatDesc.chatArtifactPaths, ['/docs/spec.md', '/docs/out.md']);

  const resultDesc = api.placeOntologyCardDescriptor(resultCard, layer);
  assert.equal(resultDesc.resultChatCardId, 'chat-card-1');

  const evidenceDesc = api.placeOntologyCardDescriptor(evidenceCard, layer);
  assert.equal(evidenceDesc.evidenceChatCardId, 'chat-card-1');

  // Verify 1:N cross-place resolution works through chat attachment!
  const refs = SurfaceState.resolveCardPlaceReferences(chatDesc, {
    projections: state.boards.projections,
    cards: [chatDesc, api.placeOntologyCardDescriptor(fileCard, layer), resultDesc, evidenceDesc],
  });
  assert.equal(refs.isMultiPlace, true);
  assert.ok(refs.references.some(r => r.projectionId === 'proj-b'));

  // 2. Place Switcher structure: role="listitem" + sibling <button> (zero nested buttons) + focus preservation
  const panel = el('div', { id: 'egd-agenda-switcher' });
  root.appendChild(panel);
  assert.equal(api.placeOntologyRenderSwitcher(panel), true);

  const list = panel.querySelector('.egd-agenda-switch-list');
  assert.equal(list.getAttribute('role'), 'list');
  const rows = panel.querySelectorAll('.egd-place-switch-row');
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(r.getAttribute('role'), 'listitem', 'row container must have role="listitem", not role="button"');
    const openBtn = r.querySelector('.egd-place-switch-row-open');
    const moreBtn = r.querySelector('.egd-place-row-more');
    assert.equal(openBtn.tagName, 'BUTTON');
    assert.equal(moreBtn.tagName, 'BUTTON');
    assert.equal(openBtn.contains(moreBtn), false, 'row more button must be a sibling, never nested inside row open button');
  }

  // Clicking row-more preserves focus on that row's more button and mounts sibling drawer
  const firstMore = panel.querySelector('.egd-place-row-more');
  firstMore.click();
  assert.equal(doc.activeElement?.getAttribute('data-testid'), 'place-row-more', 'focus preserved on row-more button');
  assert.equal(doc.activeElement?.dataset?.boardId, 'board-a');
  const drawer = panel.querySelector('[data-testid="place-row-drawer"]');
  assert.ok(drawer);
  assert.equal(panel.querySelector('.egd-place-switch-row-open').contains(drawer), false, 'drawer is a sibling, not nested');

  // Clicking [더보기] preserves focus on more toggle button
  const switcherMore = panel.querySelector('.egd-place-switch-more-btn');
  switcherMore.click();
  assert.equal(doc.activeElement?.getAttribute('data-testid'), 'place-switcher-more', 'focus preserved on more toggle');

  // Clicking a filter preserves focus on that filter button
  const recentFilter = panel.querySelectorAll('.egd-agenda-switch-filter').find(b => b.dataset.filter === 'recent');
  assert.ok(recentFilter);
  recentFilter.click();
  assert.equal(doc.activeElement?.dataset?.filter, 'recent', 'focus preserved on clicked filter button');
});

// ============================================================================
// High #21: W4 agentOnsiteVisibleCardRects (outline + W4 tag + board head) & Pass A topCardGap
// ============================================================================

test('High #21 (W4): agentOnsiteVisibleCardRects includes card outline, W4 tag protrusion, and board region headers; Pass A enforces topCardGap', () => {
  // 1. DOM rect collection in agentOnsiteVisibleCardRects
  const root = makeNode('html');
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  const card = makeNode('div', { id: 'card-w4', class: 'egd-canvas-card' });
  card._rect = { left: 200, top: 100, right: 500, bottom: 340, width: 300, height: 240 };
  const tag = makeNode('div', { class: 'egd-agent-onsite' });
  tag._rect = { left: 200, top: 70, right: 320, bottom: 96, width: 120, height: 26 };
  card.appendChild(tag);

  const boardRegion = makeNode('div', { class: 'egd-board-region' });
  const boardHead = makeNode('div', { class: 'egd-board-region-head' });
  boardHead._rect = { left: 560, top: 64, right: 780, bottom: 90, width: 220, height: 26 };
  boardRegion.appendChild(boardHead);

  layer.appendChild(card);
  layer.appendChild(boardRegion);
  root.appendChild(layer);

  const doc = {
    documentElement: root,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const win = {
    getComputedStyle: node => (node === card ? { outlineStyle: 'solid', outlineWidth: '2px', outlineOffset: '4px' } : { outlineStyle: 'none' }),
  };
  const block = extractJsBlock(surfaceJsSrc, 'ONSITEPRESENCE');
  const api = new Function(
    'AgentOn', 'state', 'document', 'window', 'designVirtualWatch', 'safeViewportRect',
    `${block}\nreturn { agentOnsiteVisibleCardRects };`,
  )(
    AgentOn, { zoom: 1, codex: {} }, doc, win, { isOn: () => true }, () => ({ left: 0, top: 0, right: 1280, bottom: 720 }),
  );

  const rects = api.agentOnsiteVisibleCardRects();
  assert.equal(rects.length, 3, 'must include expanded card rect, protruding W4 tag rect, and board region header rect');
  const cardOut = rects[0];
  assert.equal(cardOut.left, 194, 'outline (2px) + offset (4px) = 6px expanded on left');
  assert.equal(cardOut.right, 506, '6px expanded on right');
  assert.equal(cardOut.top, 94, '6px expanded on top');
  assert.equal(cardOut.bottom, 346, '6px expanded on bottom');
  const tagOut = rects[1];
  assert.deepEqual(tagOut, { left: 200, top: 70, right: 320, bottom: 96, width: 120, height: 26 }, 'protruding W4 .egd-agent-onsite tag rect included');
  const headOut = rects[2];
  assert.deepEqual(headOut, { left: 560, top: 64, right: 780, bottom: 90, width: 220, height: 26 });

  // 2. Pass A applies topCardGap vertically so top pill keeps >= topCardGap clearance above card/outline/header
  const viewport = { width: 1280, height: 720 };
  const rail = { left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };
  const topCardGap = AgentOn.AGENT_ONSITE_EDGE_LAYOUT.topCardGap;
  assert.ok(topCardGap >= 2);

  // Card top at 80: default minTopY=58 -> 58+22=80 touches card top with 0px gap.
  // With Pass A topCardGap, pill must lift so rect.bottom <= 80 - topCardGap (78).
  const cardTop80 = { left: 100, top: 80, right: 1200, bottom: 500, width: 1100, height: 420 };
  const rawDot = [{ key: 'view:chat-1', type: 'view', side: 'top', id: 'chat-1', x: 600, y: 58, text: '', label: 'Agent' }];
  const laid = AgentOn.layoutOnsiteEdgeDots(rawDot, {
    isOnsite: () => true,
    measure: () => ({ width: 120, height: 22 }),
    viewport,
    safe,
    avoidTop: [rail],
    avoidCards: [cardTop80],
  });
  const pillRect = AgentOn.onsiteEdgeDotRect(laid[0], { width: 120, height: 22 }, true);
  assert.ok(pillRect.top >= rail.bottom + 1, `clears top rail (${pillRect.top} >= ${rail.bottom + 1})`);
  assert.ok(pillRect.bottom <= cardTop80.top - topCardGap, `Pass A enforces topCardGap (${pillRect.bottom} <= ${cardTop80.top - topCardGap})`);
});

// ============================================================================
// Rules, invariants, and git-show off-path byte-identity proof (BASE vs CANDIDATE)
// ============================================================================

test('R3-v-fix-b rules & invariants: V9 hook scope, onCodexChange first line, zero new flags, hygiene', () => {
  assert.deepEqual(scopeProblems(surfaceJsSrc).problems, []);
  assert.match(surfaceJsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);
  assert.ok(BRIDGE_COMPOSITION && typeof BRIDGE_COMPOSITION === 'object');
});

test('R3-v-fix-b off-path byte-identity (git show BASE e1debd10 vs pinned CANDIDATE_COMMIT): flags off match B byte-for-byte', (t) => {
  if (/^0{40}$/.test(CANDIDATE_COMMIT)) {
    return t.skip('CANDIDATE_COMMIT is pinned immediately after implementation commit');
  }
  let baseCss, candCss, baseJs, candJs, baseBridge, candBridge, baseCheck, candCheck;
  try {
    baseCss = gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    candCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    baseBridge = gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
    candBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
    baseCheck = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
    candCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git subprocess blocked by gate-d guard.mjs (EGUARD)');
    return t.skip(`git show unavailable (${err?.code || 'skipped'})`);
  }

  // 1. Zero new flags: bridge server and BRIDGE_COMPOSITION are byte-identical to B
  assert.equal(candBridge, baseBridge, 'codex-bridge-server.mjs must be byte-identical to B');
  assert.equal(candCheck, baseCheck, 'egdesk-real-engine-check.mjs must be byte-identical to B');

  // 2. CSS outside the 4 touched existing flag blocks is byte-identical to B
  const touchedCssFlags = [
    'EGDESK_PLACE_OBJECT_ONTOLOGY',
    'EGDESK_CANVAS_ANSWER_BRIEFING',
    'EGDESK_UNIFIED_DEBUG_DRAWER',
    'EGDESK_CHAT_FIRST_COMPOSER',
  ];
  assert.equal(
    stripCssFlagBlocks(candCss, touchedCssFlags),
    stripCssFlagBlocks(baseCss, touchedCssFlags),
    'CSS outside existing touched flag blocks must be byte-identical to B',
  );

  // 3. JS outside the touched existing V9 flag blocks and default-off sync hooks is byte-identical to B
  const stripTouchedJs = src => {
    let out = src;
    for (const tag of [
      'ONTOWORLDLOOP',
      'ONSITEPRESENCE',
      'PROGRESSIVEDISCLOSURE',
      'PLACEONTOLOGY',
      'CANVASBRIEFING',
      'UNIFIEDDEBUGDRAWER',
      'FIRSTRUNCALMONBOARDING',
      'CHATFIRSTCOMPOSER',
    ]) {
      const re = new RegExp(`\\n  // EGD-DESIGN-V9-${tag}-JS-BEGIN[\\s\\S]*?\\n  // EGD-DESIGN-V9-${tag}-JS-END`, 'g');
      out = out.replace(re, '');
    }
    out = out
      .replace(/\n        if \(typeof syncOntologyWorldLoopActive === 'function'\) syncOntologyWorldLoopActive\(\); \/\/ EGDESK_ONTOLOGY_WORLD_LOOP \(default off\)/g, '')
      .replace(/\n        if \(typeof syncFirstRunCalmOnboardingActive === 'function'\) syncFirstRunCalmOnboardingActive\(\); \/\/ EGDESK_FIRST_RUN_CALM_ONBOARDING \(default off\)/g, '')
      .replace(/\n      if \(options\?\.from && options\?\.to\) \{ \/\/ EGDESK_CANVAS_ANSWER_BRIEFING \(default off\)[\s\S]*?\n      \}/g, '');
    return out;
  };
  assert.equal(
    stripTouchedJs(candJs),
    stripTouchedJs(baseJs),
    'eg-desk-surface.uc.js outside touched existing flag blocks must be byte-identical to B',
  );

  // 4. Runtime off-path comparison: flag OFF produces identical results and zero DOM writes in both B and CANDIDATE
  const runOffPath = src => {
    const out = {};
    for (const [tag, fnName] of [
      ['ONTOWORLDLOOP', 'bridgeOntologyWorldLoopField'],
      ['UNIFIEDDEBUGDRAWER', 'bridgeUnifiedDebugDrawerField'],
      ['FIRSTRUNCALMONBOARDING', 'bridgeFirstRunCalmOnboardingField'],
      ['CHATFIRSTCOMPOSER', 'bridgeChatFirstComposerField'],
      ['PLACEONTOLOGY', 'bridgePlaceObjectOntologyField'],
      ['CANVASBRIEFING', 'bridgeCanvasAnswerBriefingField'],
    ]) {
      const writes = [];
      const rootEl = {
        classList: { add: c => writes.push(`+${c}`), remove: c => writes.push(`-${c}`), contains: () => false },
        setAttribute: (k, v) => writes.push(`${k}=${v}`),
        hasAttribute: () => false,
        removeAttribute: k => writes.push(`-${k}`),
      };
      const block = extractJsBlock(src, tag);
      const res = new Function(
        'ChromeUtils', 'FirstRun', 'ShowNotTell', 'SurfaceState', 'MemoLink', 'MemoState',
        'state', 'document', 'window', 'designVirtualWatch', 'TAG', 'console',
        `${block}\nreturn ${fnName}({ capabilities: {} });`,
      )(
        { importESModule: () => ({}) }, FirstRun, ShowNotTell, SurfaceState, MemoLink, MemoState,
        { codex: {}, boards: { projections: {} } },
        { documentElement: rootEl, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => writes.push('doc+') },
        { addEventListener: () => writes.push('win+'), setTimeout: () => 1 },
        { isOn: () => true }, '[test]', console,
      );
      out[tag] = { res, writes };
    }
    return JSON.stringify(out);
  };
  assert.equal(runOffPath(candJs), runOffPath(baseJs), 'all touched flags OFF behave identically to B');
});
