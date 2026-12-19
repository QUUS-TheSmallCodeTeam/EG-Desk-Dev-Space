/**
 * egdesk-wave72b-audit16-flyfx-flap-preserve-and-polish.test.mjs
 *
 * Wave 72 Lane 72B Verification Suite — 16th Independent Blind Audit Overlay JS & CSS Hardening
 * + Wave 71 Visual/UX Polish:
 *   - W72B-1 [#A16-2]: Live always-on flyFx() mounts .egd-flyfx-token directly onto
 *                      document.documentElement (not document.body) to prevent Gecko
 *                      <html:body> contain:paint occlusion behind #egd-canvas-viewport,
 *                      falling back to document.body only if documentElement is absent.
 *   - W72B-2 [#A16-3]: VPC Chat Drawer "더 불러오기" guards re-entrancy & disables during
 *                      flight, preserves loaded threads/total/hasMore/loadMoreBtn on 503
 *                      and network errors with non-destructive Korean error notice;
 *                      loadThreads & loadThreadHistory preserve loaded state across
 *                      transient 503 flaps during background syncDrawer.
 *   - W72B-3 [#A16-9a]: Assistant "온톨로지 제안" button re-enables in finally on
 *                       context-race early return and on error, staying disabled ONLY
 *                       when a proposal commits cleanly.
 *   - W72B-4 [#A16-9b]: All 6 VPC Manager write actions (create, saveLease, revoke,
 *                       archive, purge, decideProposal) inspect refreshManager() return
 *                       value and show honest Korean partial-refresh error status when
 *                       refresh fails with 503 after a 200 mutation POST.
 *   - W72B-5 [W71 Polish #1]: Offline/5xx composer helper error banners auto-clear cleanly
 *                             when syncDrawer/loadThreads recovers after Bridge outage
 *                             while preserving active user drafts and NEVER clearing
 *                             non-offline validation or 403 policy errors.
 *   - W72B-6 [W71 Polish #2]: .egd-vpc-proposal-source gap & code pill CSS sits strictly
 *                             inside EGD-DESIGN-V9-VISQAFIX (> L44021, before Wave 68B
 *                             toast marker), preserves 0B Frozen Contract #1 diff,
 *                             resolves tokens across all 5 themes, and meets WCAG AA/AAA.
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
import * as FlyFx from '../overlay/resources/EGDeskFlyFx.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import {
  compositeOver,
  contrastRatio,
  mediaApplies,
  readCssRules,
  readRootProperties,
  resolveColor,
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

function flushMicrotasks(turns = 12) {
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
    const styleProps = new Map();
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
      style: {
        setProperty(k, v) { styleProps.set(k, String(v)); },
        getPropertyValue(k) { return styleProps.get(k) || ''; },
      },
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
          const form = node.closest('form');
          if (form) form.dispatchEvent({ type: 'submit', bubbles: true });
        }
      },
      focus() { activeElement = node; },
      blur() { if (activeElement === node) activeElement = null; },
    };
    return node;
  }

  const doc = {
    documentElement: null,
    body: null,
    get activeElement() { return activeElement; },
    createElement,
    getElementById(id) {
      const hit = byId.get(id);
      if (hit && hit.isConnected) return hit;
      return doc.documentElement?.querySelector(`#${id}`) || null;
    },
    querySelector(sel) { return doc.documentElement?.querySelector(sel) || null; },
    querySelectorAll(sel) { return doc.documentElement?.querySelectorAll(sel) || []; },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
  };

  doc.documentElement = createElement('html');
  doc.documentElement.id = 'main-window';
  doc.body = createElement('body');
  doc.documentElement.appendChild(doc.body);

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    document: doc,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail ?? null;
      }
    },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const set = windowListeners.get(ev?.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
      return true;
    },
  };

  return {
    doc,
    win,
    getSinkViolations: () => sinkViolations,
  };
}

function createVpcSandbox({ dom, fetchImpl }) {
  const vpcSlice = sliceBetween(
    SURFACE_JS,
    '  // Calm Virtual PC host state & P15 provenance helper',
    '  async function syncVisualBriefFromBridge',
  );
  const hud = dom.doc.createElement('div');
  hud.id = 'egd-hud';
  const hudBody = dom.doc.createElement('div');
  hudBody.id = 'egd-hud-body';
  hud.appendChild(hudBody);
  dom.doc.body.appendChild(hud);

  const rail = dom.doc.createElement('div');
  rail.id = 'egd-desk-rail';
  const railLeft = dom.doc.createElement('div');
  railLeft.className = 'egd-rail-left';
  rail.appendChild(railLeft);
  dom.doc.body.appendChild(rail);

  const state = {
    hudOpen: true,
    hudApp: 'chat',
    agenda: { activeAgendaId: 'agenda-default' },
    codex: { chatDockMode: 'drawer' },
    vpcHost: null,
  };

  const ctx = {
    document: dom.doc,
    window: dom.win,
    CustomEvent: dom.win.CustomEvent,
    navigator: {},
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    WeakSet,
    Promise,
    RegExp,
    encodeURIComponent,
    state,
    BRIDGE_PORT_MODULE: BridgePort,
    sanitizeInspectText: TextSanitizer.sanitizeInspectText,
    deskBridgeFetchJson: async (endpoint, opts) => fetchImpl(endpoint, opts),
    refreshOpenOntologyCards: () => {},
  };

  vm.runInNewContext(`${vpcSlice}\nglobalThis.__vpcHost = state.vpcHost;\n`, ctx);
  return { vpcHost: ctx.__vpcHost, state, hud, hudBody, railLeft };
}

// ============================================================================
// 1. W72B-1 [#A16-2]: Live Always-On flyFx() Mounts on documentElement First
// ============================================================================

test('W72B-1 [#A16-2]: Live flyFx() mounts .egd-flyfx-token directly under document.documentElement (not document.body), falling back to body only if absent', () => {
  const flySection = sliceBetween(
    SURFACE_JS,
    '  // EGD-DESIGN-V9-FLY-JS-BEGIN',
    '  // EGD-DESIGN-V9-FLY-JS-END',
  );
  assert.match(
    flySection,
    /\(document\.documentElement \|\| document\.body\)\.appendChild\(token\);/,
    'flyFx makeToken must prefer document.documentElement over document.body',
  );
  assert.equal(
    flySection.includes('(document.body || document.documentElement).appendChild(token)'),
    false,
    'legacy body-first appendChild must be gone',
  );

  // Execute the REAL extracted flyFx() section against real EGDeskFlyFx.sys.mjs
  const runFlyHarness = ({ hasDocumentElement = true } = {}) => {
    const dom = createStrictMockDom();
    const doc = hasDocumentElement
      ? dom.doc
      : { ...dom.doc, documentElement: null, body: dom.doc.body };
    const timers = [];
    const elHelper = (tag, attrs = {}) => {
      const node = dom.doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (k === 'class') node.className = v;
        else if (k === 'data' && v && typeof v === 'object') {
          for (const [dk, dv] of Object.entries(v)) {
            node.setAttribute(`data-${dk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(dv));
          }
        } else {
          node.setAttribute(k, String(v));
        }
      }
      return node;
    };
    const ctx = {
      TAG: '[test]',
      console,
      document: doc,
      window: {
        innerWidth: 1280,
        innerHeight: 800,
        setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
        clearTimeout: () => {},
        requestAnimationFrame: (fn) => fn(),
      },
      ChromeUtils: {
        importESModule: (uri) => {
          assert.equal(uri, 'chrome://userchrome/content/EGDeskFlyFx.sys.mjs');
          return FlyFx;
        },
      },
      designVirtualWatch: { isOn: () => true },
      prefersReducedMotion: () => false,
      el: elHelper,
      Array,
      Map,
      Set,
    };
    vm.runInNewContext(`${flySection}\nthis.api = { flyFx };`, ctx);
    const makeRectEl = (left, top) => ({
      getBoundingClientRect: () => ({ left, top, width: 48, height: 24 }),
      classList: { add() {}, remove() {}, contains() { return false; } },
    });
    const ok = ctx.api.flyFx().fly({
      from: makeRectEl(520, 260),
      to: makeRectEl(24, 380),
      kind: 'board',
    });
    assert.equal(ok, true, 'fly() should launch flight token');
    return { dom, timers };
  };

  // Primary path: documentElement exists -> token mounts on documentElement, NOT body!
  const primary = runFlyHarness({ hasDocumentElement: true });
  const rootTokens = primary.dom.doc.documentElement.children.filter((c) => c.className === FlyFx.FLY_TOKEN_CLASS);
  const bodyTokens = primary.dom.doc.body.children.filter((c) => c.className === FlyFx.FLY_TOKEN_CLASS);
  assert.equal(rootTokens.length, 1, 'token must be direct child of document.documentElement');
  assert.equal(bodyTokens.length, 0, 'token must NOT be mounted under html:body (contain:paint occlusion)');
  assert.equal(rootTokens[0].getAttribute('aria-hidden'), 'true');
  assert.equal(rootTokens[0].getAttribute('data-egd-fly'), 'board');
  assert.equal(primary.dom.getSinkViolations(), 0);

  // Fallback path: documentElement is null -> falls back safely to document.body
  const fallback = runFlyHarness({ hasDocumentElement: false });
  const fbBodyTokens = fallback.dom.doc.body.children.filter((c) => c.className === FlyFx.FLY_TOKEN_CLASS);
  assert.equal(fbBodyTokens.length, 1, 'fallback must append token to document.body when documentElement is null');
});

// ============================================================================
// 2. W72B-2 [#A16-3]: Preserve Loaded Threads & Messages Across loadMore & 503 Flaps
// ============================================================================

test('W72B-2 [#A16-3]: loadMoreBtn disables during flight, blocks double-click, preserves threads on 503/network flap, and background 503 preserves threads & messages', async () => {
  const dom = createStrictMockDom();
  const makeThreads = (start, count) => Array.from({ length: count }, (_, idx) => ({
    clientThreadId: `th-${start + idx}`,
    title: `격리 대화 ${start + idx}`,
    messageCount: 2,
    updatedAt: 1700000000000 + (start + idx) * 1000,
  }));

  let loadMoreDeferred = null;
  let loadMoreCalls = 0;
  let threadsMode = 'ok-page1';
  let historyMode = 'ok';

  const fetchImpl = async (endpoint) => {
    if (endpoint.startsWith('/v1/vpc/sessions') && !endpoint.includes('/threads')) {
      return {
        ok: true,
        sessions: [{
          vpcId: 'vpc:flap-1',
          label: '플랩 검증 세션',
          status: 'active',
          leaseRevision: 1,
          lease: { allowTools: ['ontology_read'] },
        }],
      };
    }
    if (endpoint.includes('/threads?') && endpoint.includes('offset=100')) {
      loadMoreCalls += 1;
      if (loadMoreDeferred) {
        const d = loadMoreDeferred;
        loadMoreDeferred = null;
        return await d.promise;
      }
      if (threadsMode === 'net-down') {
        return { ok: false, status: 0, code: 'BRIDGE_UNREACHABLE', error: 'vpc-bridge-unavailable' };
      }
      return {
        ok: true,
        status: 'active',
        total: 205,
        matchedTotal: 205,
        hasMore: true,
        threads: makeThreads(101, 100),
      };
    }
    if (endpoint.includes('/threads?')) {
      if (threadsMode === '503') {
        return { ok: false, status: 503, error: 'http-503' };
      }
      return {
        ok: true,
        status: 'active',
        total: 205,
        matchedTotal: 205,
        hasMore: true,
        threads: makeThreads(1, 100),
      };
    }
    if (endpoint.includes('/history')) {
      if (historyMode === '503') {
        return { ok: false, status: 503, error: 'http-503' };
      }
      return {
        ok: true,
        status: 'active',
        messages: [
          { role: 'user', text: '기존 사용자 질문입니다.', seq: 1 },
          { role: 'assistant', text: '기존 에이전트 답변입니다.', seq: 2 },
        ],
      };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:flap-1');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const loadMoreBtn = overlay.querySelector('.egd-vpc-chat-load-more-btn');
  const helper = overlay.querySelector('.egd-vpc-chat-composer-helper');

  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 100);
  assert.equal(loadMoreBtn.hidden, false);
  assert.equal(loadMoreBtn.disabled, false);

  // A) Click loadMoreBtn -> disabled immediately, double-click ignored, 503 preserves all 100 threads & loadMoreBtn
  const d503 = createDeferred();
  loadMoreDeferred = d503;
  loadMoreBtn.click();
  assert.equal(loadMoreBtn.disabled, true, 'loadMoreBtn must disable while in flight');
  loadMoreBtn.click(); // duplicate click must be ignored
  await flushMicrotasks(4);
  assert.equal(loadMoreCalls, 1, 're-entrant loadMoreBtn click must fire only 1 network request');

  d503.resolve({ ok: false, status: 503, error: 'http-503' });
  await flushMicrotasks(12);

  assert.equal(loadMoreBtn.disabled, false, 'loadMoreBtn must re-enable in finally after 503');
  assert.equal(loadMoreBtn.hidden, false, 'loadMoreBtn must stay visible after 503 so user can retry');
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 100, 'all 100 loaded threads MUST survive loadMore 503');
  assert.equal(vpcHost.chatView.getState().threadsCount, 100);
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true');
  assert.equal(helper.dataset.vpcOfflineNotice, '1');
  assert.match(helper.textContent, /[가-힣]/, 'helper must display honest Korean error notice');

  // B) Network error (status: 0) on loadMoreBtn -> also preserves all 100 threads & loadMoreBtn
  threadsMode = 'net-down';
  loadMoreBtn.click();
  await flushMicrotasks(12);
  assert.equal(loadMoreBtn.disabled, false);
  assert.equal(loadMoreBtn.hidden, false);
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 100, 'all 100 loaded threads MUST survive loadMore network error');
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true');
  assert.equal(helper.dataset.vpcOfflineNotice, '1');

  // C) Retry loadMoreBtn succeeds -> appends to 200 threads AND clears offline error banner!
  threadsMode = 'ok-page2';
  loadMoreBtn.click();
  await flushMicrotasks(12);
  assert.equal(loadMoreBtn.disabled, false);
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 200, 'retry loadMore must append next 100 threads');
  assert.equal(helper.getAttribute('data-vpc-send-error'), null, 'successful loadMore recovery clears offline error');
  assert.equal(helper.dataset.vpcOfflineNotice, undefined);

  // D) Background syncDrawer during transient 503 on GET /threads -> preserves 200 loaded threads!
  threadsMode = '503';
  await vpcHost.chatView.syncDrawer({ preserveScroll: true, fetchImpl, container: hudBody });
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 200, 'background 503 on /threads MUST NOT wipe loaded threads');
  assert.equal(vpcHost.chatView.getState().threadsCount, 200);
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true');
  assert.equal(helper.dataset.vpcOfflineNotice, '1');

  // E) Background syncDrawer during transient 503 on GET /history -> preserves 2 loaded messages!
  threadsMode = 'ok-page1';
  historyMode = '503';
  await vpcHost.chatView.syncDrawer({ preserveScroll: true, fetchImpl, container: hudBody });
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-message').length, 2, 'background 503 on /history MUST NOT wipe loaded messages');
  assert.equal(vpcHost.chatView.getState().messagesCount, 2);
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true');
  assert.equal(helper.dataset.vpcOfflineNotice, '1');
  assert.equal(dom.getSinkViolations(), 0);
});

// ============================================================================
// 3. W72B-3 [#A16-9a]: proposeBtn Never Stuck Disabled on Context-Race Return
// ============================================================================

test('W72B-3 [#A16-9a]: Assistant proposeBtn re-enables on context-race early return and error, staying disabled only when committed cleanly', async () => {
  const dom = createStrictMockDom();
  let proposeDeferred = null;
  let th2HistoryDeferred = null;

  const fetchImpl = async (endpoint) => {
    if (endpoint.startsWith('/v1/vpc/sessions') && !endpoint.includes('/threads') && !endpoint.includes('/ontology/propose')) {
      return {
        ok: true,
        sessions: [{
          vpcId: 'vpc:prop-1',
          label: '제안 레이스 세션',
          status: 'active',
          leaseRevision: 2,
          lease: { allowTools: ['ontology_propose'] },
        }],
      };
    }
    if (endpoint.includes('/ontology/propose')) {
      if (proposeDeferred) {
        const d = proposeDeferred;
        proposeDeferred = null;
        return await d.promise;
      }
      return { ok: true, proposalId: 'prop-ok-1' };
    }
    if (endpoint.includes('/threads?')) {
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
    if (endpoint.includes('/threads/th-2/history')) {
      if (th2HistoryDeferred) {
        const d = th2HistoryDeferred;
        th2HistoryDeferred = null;
        return await d.promise;
      }
      return {
        ok: true,
        status: 'active',
        messages: [{ role: 'assistant', text: '스레드 2 분석 결과입니다.', seq: 1 }],
      };
    }
    if (endpoint.includes('/history')) {
      return {
        ok: true,
        status: 'active',
        messages: [{ role: 'assistant', text: '스레드 1 분석 결과입니다.', seq: 1 }],
      };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:prop-1');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const helper = overlay.querySelector('.egd-vpc-chat-composer-helper');
  const proposeBtn = overlay.querySelector('.egd-vpc-msg-propose-btn');
  const th2Btn = overlay.querySelector('.egd-vpc-chat-thread-item[data-thread-id="th-2"]');
  assert.ok(proposeBtn && th2Btn);

  // A) Context-race early return while proposeBtn is STILL connected in DOM!
  const raceProposeD = createDeferred();
  const raceTh2HistoryD = createDeferred();
  proposeDeferred = raceProposeD;
  th2HistoryDeferred = raceTh2HistoryD;
  proposeBtn.click();
  assert.equal(proposeBtn.disabled, true, 'proposeBtn must disable while POST is in flight');
  await flushMicrotasks(4);

  // Click th-2 so chatContextSeq bumps, while th-2/history stays deferred (so proposeBtn stays connected!)
  th2Btn.click();
  await flushMicrotasks(2);
  assert.equal(proposeBtn.isConnected, true, 'proposeBtn is still connected while th-2 history is pending');
  const helperBefore = helper.textContent;

  // Resolve stale propose POST -> early return fires, finally MUST re-enable proposeBtn!
  raceProposeD.resolve({ ok: true, proposalId: 'stale-race' });
  await flushMicrotasks(16);
  assert.equal(proposeBtn.disabled, false, 'context-race early return MUST re-enable connected proposeBtn');
  assert.equal(proposeBtn.textContent, '온톨로지 제안', 'stale early return must not mark button committed');
  assert.equal(helper.textContent, helperBefore, 'stale early return must not clobber helper');

  // Finish th-2 history load
  raceTh2HistoryD.resolve({
    ok: true,
    status: 'active',
    messages: [{ role: 'assistant', text: '스레드 2 분석 결과입니다.', seq: 1 }],
  });
  await flushMicrotasks(16);

  // B) Error response (503) -> re-enables proposeBtn and marks offline error
  const th2ProposeBtn = overlay.querySelector('.egd-vpc-msg-propose-btn');
  const errProposeD = createDeferred();
  proposeDeferred = errProposeD;
  th2ProposeBtn.click();
  assert.equal(th2ProposeBtn.disabled, true);
  errProposeD.resolve({ ok: false, status: 503, error: 'http-503' });
  await flushMicrotasks(16);
  assert.equal(th2ProposeBtn.disabled, false, '503 error must re-enable proposeBtn');
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true');
  assert.equal(helper.dataset.vpcOfflineNotice, '1');

  // C) Clean commit -> stays disabled and updates label to '제안 등록됨'
  proposeDeferred = null;
  th2ProposeBtn.click();
  await flushMicrotasks(12);
  assert.equal(th2ProposeBtn.textContent, '제안 등록됨');
  assert.equal(th2ProposeBtn.disabled, true, 'committed proposeBtn stays disabled to prevent duplicates');
  assert.equal(helper.getAttribute('data-vpc-send-error'), null);
  assert.equal(helper.dataset.vpcOfflineNotice, undefined);
  assert.equal(dom.getSinkViolations(), 0);
});

// ============================================================================
// 4. W72B-4 [#A16-9b]: All 6 Manager Write Actions Preserve 503 Refresh Error
// ============================================================================

test('W72B-4 [#A16-9b]: All 6 Manager write actions (create, saveLease, revoke, archive, purge, decideProposal) show honest partial-refresh error when refreshManager returns 503', async () => {
  const dom = createStrictMockDom();
  let failSessionsRefresh = false;
  let failProposalsRefresh = false;

  const baseSessions = [
    {
      vpcId: 'vpc:mgr-1',
      label: '관리 검증 세션',
      status: 'active',
      leaseRevision: 1,
      lease: { allowTools: ['file_read', 'ontology_propose'], allowPaths: [], allowBoardIds: ['agenda-default'] },
    },
  ];
  const baseProposals = [
    {
      proposalId: 'prop-mgr-1',
      vpcId: 'vpc:mgr-1',
      vpcLabel: '관리 검증 세션',
      status: 'pending',
      candidateOnly: true,
      fact: { aboutConceptId: 'c-1', label: '검증 사실', text: '부분 새로고침 오류 확인' },
    },
  ];

  const fetchImpl = async (endpoint, opts = {}) => {
    const method = (opts?.method || 'GET').toUpperCase();
    if (method === 'POST') {
      if (endpoint === '/v1/vpc/sessions') return { ok: true, vpcId: 'vpc:mgr-new' };
      if (endpoint.endsWith('/lease')) return { ok: true, leaseRevision: 2 };
      if (endpoint.endsWith('/revoke')) return { ok: true };
      if (endpoint.endsWith('/archive')) return { ok: true };
      if (endpoint.endsWith('/purge')) return { ok: true, notice: '대화가 정리되었습니다.' };
      if (endpoint.endsWith('/approve') || endpoint.endsWith('/reject')) return { ok: true };
    }
    if (endpoint.startsWith('/v1/vpc/sessions')) {
      if (failSessionsRefresh) return { ok: false, status: 503, error: 'http-503' };
      return { ok: true, sessions: baseSessions };
    }
    if (endpoint.startsWith('/v1/vpc/proposals')) {
      if (failProposalsRefresh) return { ok: false, status: 503, error: 'http-503' };
      return { ok: true, pendingCount: baseProposals.length, proposals: baseProposals };
    }
    return { ok: true };
  };

  const { vpcHost } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.openManager({ tab: 'sessions', fetchImpl });

  const getStatusBanner = () => dom.doc.querySelector('.egd-vpc-manager-status');
  const assertPartialRefreshError = (label) => {
    const st = getStatusBanner();
    assert.ok(st, `${label}: status banner must exist`);
    assert.equal(st.hidden, false, `${label}: status banner must be visible`);
    assert.equal(st.getAttribute('data-error'), 'true', `${label}: MUST NOT overwrite error banner with green success`);
    assert.match(st.textContent, /변경은 반영되었으나 목록 새로고침에 실패/, `${label}: must show honest Korean partial-refresh error (got "${st.textContent}")`);
  };

  // 1) saveLease (200 POST + 503 refresh)
  dom.doc.querySelector('[data-vpc-action="edit-lease"]').click();
  failSessionsRefresh = true;
  dom.doc.querySelector('[data-vpc-action="save-lease"]').click();
  await flushMicrotasks(16);
  assertPartialRefreshError('saveLease');

  // Recover list for next action
  failSessionsRefresh = false;
  await vpcHost.refreshManager({ fetchImpl });

  // 2) revoke (200 POST + 503 refresh)
  failSessionsRefresh = true;
  dom.doc.querySelector('[data-vpc-action="revoke"]').click();
  await flushMicrotasks(16);
  assertPartialRefreshError('revoke');

  failSessionsRefresh = false;
  await vpcHost.refreshManager({ fetchImpl });

  // 3) archive (200 POST + 503 refresh)
  failSessionsRefresh = true;
  dom.doc.querySelector('[data-vpc-action="archive"]').click();
  await flushMicrotasks(16);
  assertPartialRefreshError('archive');

  failSessionsRefresh = false;
  await vpcHost.refreshManager({ fetchImpl });

  // 4) purge (200 POST + 503 refresh)
  dom.doc.querySelector('[data-vpc-action="purge"]').click();
  failSessionsRefresh = true;
  dom.doc.querySelector('[data-vpc-action="purge-confirm"]').click();
  await flushMicrotasks(16);
  assertPartialRefreshError('purge');

  failSessionsRefresh = false;
  await vpcHost.refreshManager({ fetchImpl });

  // 5) decideProposal (200 POST + 503 proposals refresh)
  dom.doc.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"]').click();
  await flushMicrotasks(12);
  failProposalsRefresh = true;
  dom.doc.querySelector('.egd-vpc-proposal-approve-btn').click();
  await flushMicrotasks(16);
  assertPartialRefreshError('decideProposal');

  // 6) create (200 POST + 503 sessions refresh)
  failProposalsRefresh = false;
  dom.doc.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]').click();
  await flushMicrotasks(6);
  const createForm = dom.doc.querySelector('.egd-vpc-create-form');
  createForm.querySelector('input[name="label"]').value = '신규 검증 세션';
  createForm.querySelector('input[name="slug"]').value = 'mgr-new';
  failSessionsRefresh = true;
  createForm.dispatchEvent({ type: 'submit', bubbles: true });
  await flushMicrotasks(16);
  assertPartialRefreshError('create');

  // 7) Happy path control: POST 200 + refresh 200 -> green success (data-error="false")
  failSessionsRefresh = false;
  await vpcHost.refreshManager({ fetchImpl });
  dom.doc.querySelector('[data-vpc-action="archive"]').click();
  await flushMicrotasks(32);
  assert.equal(getStatusBanner().getAttribute('data-error'), 'false', 'happy-path write + refresh keeps green success status');
  assert.match(getStatusBanner().textContent, /아카이브로 전환했습니다/);

  // 8) #A17-1: Stale post-mutation refresh ({ ok: false, stale: true }) must NEVER overwrite the new tab with a false error banner
  const applyStatusStart = SURFACE_JS.indexOf('const applyManagerMutationStatus = (refreshed, successMsg) => {');
  assert.ok(applyStatusStart > 0, 'applyManagerMutationStatus must exist');
  assert.match(
    SURFACE_JS.slice(applyStatusStart, applyStatusStart + 180),
    /if\s*\(refreshed\?\.stale\)\s*return;/,
    '#A17-1: applyManagerMutationStatus must bail out on stale refresh without showing false error banner',
  );
  assert.equal(dom.getSinkViolations(), 0);
});

// ============================================================================
// 5. W72B-5 [Wave 71 Polish #1]: Offline Banner Auto-Clear on Bridge Recovery
// ============================================================================

test('W72B-5 [Wave 71 Polish #1]: Offline helper notice auto-clears on syncDrawer recovery while preserving active draft and non-offline validation/policy errors', async () => {
  const dom = createStrictMockDom();
  let bridgeState = 'online';

  const fetchImpl = async (endpoint, opts = {}) => {
    const method = (opts?.method || 'GET').toUpperCase();
    if (bridgeState === 'offline') {
      return { ok: false, status: 0, code: 'BRIDGE_UNREACHABLE', error: 'vpc-bridge-unavailable' };
    }
    if (bridgeState === '503' && method === 'POST') {
      return { ok: false, status: 503, error: 'http-503' };
    }
    if (bridgeState === '403' && method === 'POST') {
      return { ok: false, status: 403, code: 'PATH_NOT_PERMITTED', error: '허용되지 않은 경로입니다.' };
    }
    if (endpoint.startsWith('/v1/vpc/sessions') && !endpoint.includes('/threads') && !endpoint.includes('/chat/')) {
      return {
        ok: true,
        sessions: [{
          vpcId: 'vpc:sse-1',
          label: '복구 검증 세션',
          status: 'active',
          leaseRevision: 1,
          lease: { allowTools: ['ontology_read', 'file_read'] },
        }],
      };
    }
    if (endpoint.includes('/threads?')) {
      return {
        ok: true,
        status: 'active',
        total: 1,
        matchedTotal: 1,
        hasMore: false,
        threads: [{ clientThreadId: 'th-1', title: '복구 스레드', messageCount: 1 }],
      };
    }
    if (endpoint.includes('/history')) {
      return {
        ok: true,
        status: 'active',
        messages: [{ role: 'user', text: '초기 메시지', seq: 1 }],
      };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:sse-1');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const input = overlay.querySelector('.egd-vpc-chat-input');
  const sendBtn = overlay.querySelector('.egd-vpc-chat-send-btn');
  const feedBtn = overlay.querySelector('.egd-vpc-feed-turn-btn');
  const helper = overlay.querySelector('.egd-vpc-chat-composer-helper');
  const defaultHelperText = helper.textContent;

  // A) Send fails during Bridge outage -> sets send-error + offline-notice & preserves active draft
  const DRAFT = '브리지 복구 후 보낼 소중한 초안';
  bridgeState = 'offline';
  input.value = DRAFT;
  sendBtn.click();
  await flushMicrotasks(12);
  assert.equal(input.value, DRAFT, 'active draft must be preserved after offline send failure');
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true');
  assert.equal(helper.getAttribute('data-vpc-offline-notice'), '1');
  assert.equal(helper.dataset.vpcOfflineNotice, '1');

  // Bridge recovers (SSE reconnect -> syncDrawer) -> offline banner clears cleanly while draft stays intact!
  bridgeState = 'online';
  await vpcHost.chatView.syncDrawer({ preserveScroll: true, fetchImpl, container: hudBody });
  assert.equal(helper.getAttribute('data-vpc-send-error'), null, 'offline send error must auto-clear on recovery');
  assert.equal(helper.getAttribute('data-vpc-offline-notice'), null, 'offline notice attr must auto-clear on recovery');
  assert.equal(helper.dataset.vpcOfflineNotice, undefined);
  assert.equal(helper.textContent, defaultHelperText, 'default helper text must be restored');
  assert.equal(input.value, DRAFT, 'active user draft MUST NEVER be cleared by recovery sync');

  // B) Feed-turn fails with 503 -> sets offline notice -> recovers cleanly via syncDrawer
  bridgeState = '503';
  feedBtn.click();
  await flushMicrotasks(12);
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true');
  assert.equal(helper.dataset.vpcOfflineNotice, '1');
  assert.equal(input.value, DRAFT);

  bridgeState = 'online';
  await vpcHost.chatView.syncDrawer({ preserveScroll: true, fetchImpl, container: hudBody });
  assert.equal(helper.getAttribute('data-vpc-send-error'), null);
  assert.equal(helper.dataset.vpcOfflineNotice, undefined);
  assert.equal(helper.textContent, defaultHelperText);
  assert.equal(input.value, DRAFT);

  // C) Non-offline validation error (empty feed-turn prompt) MUST NOT be cleared by background syncDrawer
  input.value = '';
  feedBtn.click();
  await flushMicrotasks(8);
  const validationMsg = helper.textContent;
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true');
  assert.equal(helper.getAttribute('data-vpc-offline-notice'), null);
  assert.equal(helper.dataset.vpcOfflineNotice, undefined);

  await vpcHost.chatView.syncDrawer({ preserveScroll: true, fetchImpl, container: hudBody });
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true', 'non-offline validation error must NOT be cleared by background sync');
  assert.equal(helper.textContent, validationMsg);

  // D) Non-offline 403 policy error MUST NOT be cleared by background syncDrawer
  bridgeState = '403';
  input.value = '정책 차단 테스트';
  feedBtn.click();
  await flushMicrotasks(12);
  const policyErrMsg = helper.textContent;
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true');
  assert.equal(helper.getAttribute('data-vpc-offline-notice'), null);
  assert.equal(helper.dataset.vpcOfflineNotice, undefined);

  bridgeState = 'online';
  await vpcHost.chatView.syncDrawer({ preserveScroll: true, fetchImpl, container: hudBody });
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true', 'non-offline 403 policy error must NOT be cleared by background sync');
  assert.equal(helper.textContent, policyErrMsg);
  assert.equal(input.value, '정책 차단 테스트');
  assert.equal(dom.getSinkViolations(), 0);
});

// ============================================================================
// 6. W72B-6 [Wave 71 Polish #2]: .egd-vpc-proposal-source CSS & 5-Theme Tokens
// ============================================================================

test('W72B-6 [Wave 71 Polish #2]: .egd-vpc-proposal-source gap & code pill CSS sit inside VISQAFIX (>L44021, before Wave 68B toast), preserve Frozen Contract #1, and pass 5-theme tokens + WCAG contrast', () => {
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

  // 2) Placement strictly inside EGD-DESIGN-V9-VISQAFIX > L44021 AND BEFORE Wave 68B toast marker
  const visBegin = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visEnd = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  const toastMarker = '/* Round 2026-12-17 Wave 68B P1-8: Purged VPC Source Toast Styling */';
  const toastIdx = SURFACE_CSS.indexOf(toastMarker);
  const srcRuleIdx = SURFACE_CSS.indexOf(':root.egd-design-virtual .egd-vpc-proposal-source {');
  const codeRuleIdx = SURFACE_CSS.indexOf(':root.egd-design-virtual .egd-vpc-proposal-source code {');

  assert.ok(visBegin > 0 && srcRuleIdx > visBegin && codeRuleIdx > srcRuleIdx && toastIdx > codeRuleIdx && visEnd > toastIdx,
    'proposal-source rules must sit inside VISQAFIX before Wave 68B toast marker');
  const srcLine = SURFACE_CSS.slice(0, srcRuleIdx).split('\n').length;
  assert.ok(srcLine > 44021, `proposal-source CSS must sit after L44021 (got L${srcLine})`);

  // 3) Inspect parsed declarations & strict hygiene
  const allRules = readCssRules(SURFACE_CSS);
  const srcRule = allRules.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-vpc-proposal-source'));
  const codeRule = allRules.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-vpc-proposal-source code'));
  assert.ok(srcRule && codeRule, 'both proposal-source and proposal-source code rules must parse cleanly');

  const srcDecl = Object.fromEntries(srcRule.declarations);
  assert.equal(srcDecl.display, 'inline-flex');
  assert.equal(srcDecl['align-items'], 'center');
  assert.equal(srcDecl.gap, '6px');
  assert.equal(srcDecl['flex-wrap'], 'wrap');

  const codeDecl = Object.fromEntries(codeRule.declarations);
  assert.equal(codeDecl.padding, '1px 6px');
  assert.equal(codeDecl['border-radius'], 'var(--egdv-radius-pill)');
  assert.equal(codeDecl.background, 'var(--egd-surface)');
  assert.equal(codeDecl.color, 'var(--egd-on-surface-variant)');
  assert.equal(codeDecl['font-size'], '11px');

  const ruleSlice = SURFACE_CSS.slice(srcRuleIdx, SURFACE_CSS.indexOf('}', codeRuleIdx) + 1);
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(ruleSlice), false, 'zero raw hex');
  assert.equal(/\brgba?\s*\(|\bhsla?\s*\(|\boklch\s*\(/i.test(ruleSlice), false, 'zero raw color functions');
  assert.equal(/!important|@container|prefers-color-scheme|outline\s*:\s*none|overflow\s*:\s*hidden|\.egd-rail-switcher/i.test(ruleSlice), false);

  // 4) Resolve all var(--...) tokens across all 5 themes AND verify WCAG AA/AAA contrast
  const referencedVars = new Set([...ruleSlice.matchAll(/\bvar\(\s*(--[a-zA-Z0-9_-]+)/g)].map((m) => m[1]));
  assert.ok(referencedVars.size >= 3);
  const envs = [
    { label: 'light', scheme: 'light' },
    { label: 'dark', scheme: 'dark' },
    { label: 'light+more', scheme: 'light', contrast: 'more' },
    { label: 'dark+more', scheme: 'dark', contrast: 'more' },
    { label: 'forced', scheme: 'light', forcedColors: true },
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
      assert.ok(Object.prototype.hasOwnProperty.call(props, tok), `token ${tok} must resolve in ${env.label}`);
    }
    if (!env.forcedColors) {
      const base = resolveColor('var(--egd-surface-elevated)', props);
      const bg = compositeOver(resolveColor(codeDecl.background, props), base);
      const fg = compositeOver(resolveColor(codeDecl.color, props), bg);
      const ratio = contrastRatio(fg, bg);
      const min = env.contrast === 'more' ? 7.0 : 4.5;
      assert.ok(ratio >= min, `${env.label} proposal-source code contrast ${ratio} < ${min}`);
    }
  }
});
