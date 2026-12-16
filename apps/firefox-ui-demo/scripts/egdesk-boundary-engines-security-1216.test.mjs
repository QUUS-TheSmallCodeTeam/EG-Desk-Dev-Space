// 임시 이름(승인 대기): Round 2026-12-16 Cycle AY Privileged Boundary .sys.mjs Engines
// Security & Reliability E2E Regression Suite (pure-Node, deterministic, zero Gecko launch).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto, randomUUID } from 'node:crypto';

if (typeof globalThis.JSWindowActorChild !== 'function') {
  globalThis.JSWindowActorChild = class JSWindowActorChild {};
}

const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs');
import { createBrowserCookieImporter } from '../overlay/resources/EGDeskBrowserCookieImport.sys.mjs';
import * as BriefRenderer from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import * as VisualBriefHost from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import * as JointBoardView from '../overlay/resources/EGDeskJointBoardView.sys.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as DebugInspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as RunResult from '../overlay/resources/EGDeskRunResult.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RES_DIR = path.resolve(__dirname, '../overlay/resources');

function makeMiniDom({ omitStyleSetProperty = false } = {}) {
  const allNodes = [];
  const docListeners = new Map();
  let rafSeq = 0;
  const pendingRafs = new Map();
  let timerSeq = 0;
  const pendingTimers = new Map();
  let intervalSeq = 0;
  const pendingIntervals = new Map();

  const makeEl = (tag, ns = null) => {
    const attrs = new Map();
    const listeners = new Map();
    const styleProps = new Map();
    const classSet = new Set();
    const childNodes = [];
    const rawStyle = {
      cssText: '',
      ...(omitStyleSetProperty ? {} : {
        setProperty(k, v) { styleProps.set(String(k), String(v)); },
        getPropertyValue(k) { return styleProps.get(String(k)) || ''; },
        removeProperty(k) { styleProps.delete(String(k)); },
      }),
    };
    const style = new Proxy(rawStyle, {
      get(t, p) {
        if (p in t) return t[p];
        return styleProps.get(String(p)) ?? '';
      },
      set(t, p, v) {
        if (p in t) { t[p] = v; return true; }
        styleProps.set(String(p), String(v ?? ''));
        return true;
      },
    });
    const dataset = new Proxy({}, {
      get(_, p) {
        const attr = 'data-' + String(p).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
        return attrs.has(attr) ? attrs.get(attr) : undefined;
      },
      set(_, p, v) {
        const attr = 'data-' + String(p).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
        attrs.set(attr, String(v));
        return true;
      },
      deleteProperty(_, p) {
        const attr = 'data-' + String(p).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
        attrs.delete(attr);
        return true;
      },
      has(_, p) {
        const attr = 'data-' + String(p).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
        return attrs.has(attr);
      },
      ownKeys() {
        return [...attrs.keys()]
          .filter(k => k.startsWith('data-'))
          .map(k => k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
      },
      getOwnPropertyDescriptor(_, p) {
        const attr = 'data-' + String(p).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
        if (!attrs.has(attr)) return undefined;
        return { configurable: true, enumerable: true, value: attrs.get(attr) };
      },
    });

    const node = {
      nodeType: 1,
      namespaceURI: ns,
      tagName: String(tag).toUpperCase(),
      localName: String(tag).toLowerCase(),
      parentNode: null,
      parentElement: null,
      ownerDocument: null,
      childNodes,
      get children() { return childNodes.filter(c => c && c.nodeType === 1); },
      style,
      dataset,
      attrs,
      listeners,
      hidden: false,
      disabled: false,
      value: '',
      tabIndex: 0,
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      _text: '',
      get isConnected() {
        let cur = this;
        let depth = 0;
        while (cur && depth++ < 64) {
          if (cur === doc.documentElement || cur === doc.body) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      get id() { return attrs.get('id') || ''; },
      set id(v) { attrs.set('id', String(v)); },
      get className() { return [...classSet].join(' '); },
      set className(v) {
        classSet.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classSet.add(c);
        attrs.set('class', [...classSet].join(' '));
      },
      classList: {
        add(...xs) { for (const x of xs) classSet.add(x); attrs.set('class', [...classSet].join(' ')); },
        remove(...xs) { for (const x of xs) classSet.delete(x); attrs.set('class', [...classSet].join(' ')); },
        contains(x) { return classSet.has(x); },
      },
      get textContent() {
        return this._text + childNodes.map(c => (typeof c === 'string' ? c : c.textContent ?? '')).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        for (const c of childNodes) { if (c && typeof c === 'object') { c.parentNode = null; c.parentElement = null; } }
        childNodes.length = 0;
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'class') this.className = val;
        if (key === 'tabindex') this.tabIndex = Number(val);
      },
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      hasAttribute(k) { return attrs.has(String(k)); },
      removeAttribute(k) { attrs.delete(String(k)); },
      appendChild(child) {
        if (!child) return child;
        if (typeof child === 'string') {
          const t = doc.createTextNode(child);
          t.parentNode = this;
          childNodes.push(t);
          return t;
        }
        if (child.parentNode && child.parentNode !== this) child.remove?.();
        child.parentNode = this;
        child.parentElement = this;
        childNodes.push(child);
        return child;
      },
      append(...items) { for (const it of items) if (it != null) this.appendChild(it); },
      replaceChildren(...items) {
        this._text = '';
        for (const c of childNodes) { if (c && typeof c === 'object') { c.parentNode = null; c.parentElement = null; } }
        childNodes.length = 0;
        this.append(...items);
      },
      remove() {
        if (this.parentNode?.childNodes) {
          const i = this.parentNode.childNodes.indexOf(this);
          if (i >= 0) this.parentNode.childNodes.splice(i, 1);
        }
        this.parentNode = null;
        this.parentElement = null;
      },
      contains(other) {
        if (other === this) return true;
        return childNodes.some(c => c && typeof c.contains === 'function' && c.contains(other));
      },
      focus() { doc.activeElement = this; },
      blur() { if (doc.activeElement === this) doc.activeElement = null; },
      click() { this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} }); },
      getBoundingClientRect() { return { left: 10, top: 10, width: 120, height: 32 }; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      dispatchEvent(ev) {
        const event = ev && typeof ev === 'object' ? ev : { type: String(ev) };
        if (!event.target) event.target = this;
        const list = [...(listeners.get(event.type) || [])];
        for (const fn of list) fn(event);
        return true;
      },
      matches(sel) {
        return String(sel).split(',').some(raw => {
          const s = raw.trim().replace(/^:scope\s*>\s*/, '');
          if (!s) return false;
          const parts = s.match(/(\[[^\]]+\]|\.[A-Za-z0-9_-]+|#[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)/g);
          if (!parts || parts.join('') !== s) return false;
          for (const part of parts) {
            if (part.startsWith('.')) { if (!classSet.has(part.slice(1))) return false; }
            else if (part.startsWith('#')) { if (this.id !== part.slice(1)) return false; }
            else if (part.startsWith('[')) {
              const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
              if (!m) return false;
              const val = this.getAttribute(m[1]);
              if (m[2] === undefined ? val == null : val !== m[2]) return false;
            } else if (this.localName !== part.toLowerCase()) return false;
          }
          return true;
        });
      },
      closest(sel) {
        let cur = this;
        let depth = 0;
        while (cur && depth++ < 64) {
          if (cur.nodeType === 1 && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      _walk() {
        const out = [];
        for (const c of childNodes) {
          if (c && c.nodeType === 1) { out.push(c); out.push(...c._walk()); }
        }
        return out;
      },
      querySelectorAll(sel) { return this._walk().filter(n => n.matches(sel)); },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    };
    node.ownerDocument = doc;
    allNodes.push(node);
    return node;
  };

  const winListeners = new Map();
  const win = {
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout(fn, ms) {
      const id = ++timerSeq;
      pendingTimers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) { pendingTimers.delete(id); },
    setInterval(fn, ms) {
      const id = ++intervalSeq;
      pendingIntervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) { pendingIntervals.delete(id); },
    requestAnimationFrame(fn) {
      const id = ++rafSeq;
      pendingRafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { pendingRafs.delete(id); },
    addEventListener(t, fn) {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener(t, fn) {
      const list = winListeners.get(t);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchEvent(ev) {
      const list = [...(winListeners.get(ev.type) || [])];
      for (const fn of list) fn(ev);
    },
    fetch: async () => { throw new Error('unexpected-fetch'); },
    AbortSignal: { timeout: () => new AbortController().signal },
    crypto: webcrypto,
  };

  const doc = {
    activeElement: null,
    defaultView: win,
    createElement(tag) { return makeEl(tag, null); },
    createElementNS(ns, tag) { return makeEl(tag, ns); },
    createTextNode(text) { return { nodeType: 3, nodeValue: String(text ?? ''), textContent: String(text ?? ''), parentNode: null }; },
    getElementById(id) { return doc.documentElement._walk().find(n => n.id === id) || null; },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
    addEventListener(t, fn) {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push(fn);
    },
    removeEventListener(t, fn) {
      const list = docListeners.get(t);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
  };
  doc.documentElement = makeEl('html');
  doc.body = makeEl('body');
  doc.documentElement.appendChild(doc.body);
  return { doc, win, pendingTimers, pendingRafs, pendingIntervals, winListeners, docListeners };
}

function makeBrowserActorFixture({ elements = [], textNodes = [], nodeFilter = { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 }, mutationObserverThrows = false } = {}) {
  const actor = new EGDeskBrowserAgentRuntimeChild();
  const doc = {
    nodeType: 9,
    title: 'Hostile Page',
    URL: 'https://shop.example.test/checkout',
    baseURI: 'https://shop.example.test/checkout',
    readyState: 'complete',
    location: { href: 'https://shop.example.test/checkout' },
    documentElement: { nodeType: 1, tagName: 'HTML' },
    body: { nodeType: 1, tagName: 'BODY' },
    activeElement: null,
    getElementById: () => null,
    querySelectorAll(sel) {
      if (sel === '*') return elements;
      return elements.filter(el => el._interactive !== false);
    },
    createTreeWalker(_root, _what, filterObj) {
      let i = 0;
      return {
        nextNode() {
          while (i < textNodes.length) {
            const n = textNodes[i++];
            if (filterObj.acceptNode(n) === 1) return n;
          }
          return null;
        },
      };
    },
  };
  const win = {
    location: { href: 'https://shop.example.test/checkout' },
    innerWidth: 1024,
    innerHeight: 768,
    devicePixelRatio: 1,
    NodeFilter: nodeFilter,
    MutationObserver: mutationObserverThrows
      ? function () { throw new Error('hostile-mo'); }
      : class { observe() {} disconnect() {} takeRecords() { return []; } },
    getComputedStyle(node) {
      if (node._throwStyle) throw new Error('hostile-style-getter');
      return { display: 'block', visibility: 'visible', opacity: '1', cursor: 'default', overflowY: 'visible', overflowX: 'visible' };
    },
  };
  doc.defaultView = win;
  for (const el of elements) {
    if (!Object.getOwnPropertyDescriptor(el, 'ownerDocument')) el.ownerDocument = doc;
  }
  actor.document = doc;
  actor.contentWindow = win;
  return { actor, doc, win };
}

function makeFakeControl({ tag = 'INPUT', attrs = {}, value = '', type = 'text', href = undefined } = {}) {
  const map = new Map(Object.entries(attrs));
  const node = {
    nodeType: 1,
    tagName: tag,
    type,
    value,
    isConnected: true,
    hidden: false,
    inert: false,
    disabled: false,
    readOnly: false,
    isContentEditable: false,
    parentElement: null,
    get id() { return map.get('id') || ''; },
    getAttribute(k) { return map.has(k) ? map.get(k) : null; },
    hasAttribute(k) { return map.has(k); },
    getBoundingClientRect() { return { left: 10, top: 10, width: 140, height: 30 }; },
    getRootNode() { return this.ownerDocument; },
    matches() { return true; },
    closest() { return null; },
  };
  if (href !== undefined) node.href = href;
  return node;
}

function makeElHelper(doc) {
  return (tag, attrs = {}, ...kids) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'data') { for (const [dk, dv] of Object.entries(v)) n.dataset[dk] = dv; }
      else if (k === 'onclick') n.addEventListener('click', v);
      else n.setAttribute(k, v);
    }
    n.append(...kids.filter(x => x != null));
    return n;
  };
}

// ============================================================================
// 1. EGDeskBrowserAgentRuntimeChild.sys.mjs
// ============================================================================
test('P01: BrowserAgentRuntimeChild masks cc-* autocomplete and Korean NFC/NFD sensitive inputs', () => {
  const ccName = makeFakeControl({ attrs: { autocomplete: 'cc-name' }, value: 'KIM MIN SOO' });
  const ccExp = makeFakeControl({ attrs: { autocomplete: 'cc-exp-month' }, value: '09' });
  const koPass = makeFakeControl({ attrs: { placeholder: '비밀번호 입력' }, value: 'KoPass#1' });
  const koOtpNfd = makeFakeControl({ attrs: { 'aria-label': '인증번호'.normalize('NFD') }, value: '482910' });
  const benign = makeFakeControl({ attrs: { placeholder: '검색어' }, value: 'hello' });
  const { actor } = makeBrowserActorFixture({ elements: [ccName, ccExp, koPass, koOtpNfd, benign] });
  const snap = actor.snapshot();
  assert.equal(snap.interactiveElements.length, 5);
  for (let i = 0; i < 4; i++) {
    assert.equal(snap.interactiveElements[i].value, '', `item ${i} leaked value`);
    assert.equal(snap.interactiveElements[i].label, 'Sensitive field', `item ${i} leaked label`);
    assert.equal(snap.interactiveElements[i].displayValueSafe, undefined, `item ${i} marked displayValueSafe`);
  }
  assert.equal(snap.interactiveElements[4].value, 'hello');
  assert.equal(snap.interactiveElements[4].displayValueSafe, true);
});

test('P02: BrowserAgentRuntimeChild survives hostile throwing getters, cross-origin SecurityError, clobbered NodeFilter/MO, and cyclic parent', () => {
  const safeBtn = makeFakeControl({ tag: 'BUTTON', attrs: { 'aria-label': 'Safe Submit' } });
  const hostileRect = {
    nodeType: 1, tagName: 'BUTTON', isConnected: true,
    getBoundingClientRect() { throw new Error('hostile-rect'); },
    getAttribute() { throw new Error('hostile-attr'); },
  };
  const hostileValue = makeFakeControl({ tag: 'INPUT', attrs: { 'aria-label': 'BadInput' } });
  Object.defineProperty(hostileValue, 'value', { get() { throw new Error('hostile-value'); } });
  const cyclic = makeFakeControl({ tag: 'BUTTON', attrs: { 'aria-label': 'Cyclic' } });
  cyclic.parentElement = cyclic;
  const xoriginIframe = {
    nodeType: 1, tagName: 'IFRAME', isConnected: true, hidden: false, inert: false,
    getAttribute(k) { return k === 'title' ? 'PayFrame' : null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 200 }; },
    contentDocument: {
      nodeType: 9,
      get location() { throw new DOMException('Blocked', 'SecurityError'); },
    },
  };
  const parentSpan = makeFakeControl({ tag: 'SPAN' });
  const txt = { nodeType: 3, nodeValue: 'Visible greeting text', parentElement: parentSpan };
  const { actor } = makeBrowserActorFixture({
    elements: [hostileRect, hostileValue, cyclic, xoriginIframe, safeBtn],
    textNodes: [txt],
    nodeFilter: null,
    mutationObserverThrows: true,
  });
  const snap = actor.snapshot();
  assert.ok(snap.interactiveElements.some(e => e.label === 'Safe Submit'));
  assert.ok(snap.inaccessibleFrames.some(f => f.reason === 'cross-origin'));
  assert.ok(snap.text.includes('Visible greeting text'));
});

test('P03: BrowserAgentRuntimeChild filters unsafe hrefs, unwraps SVGAnimatedString, matches Korean NFD/NFC, preserves surrogate pairs, and isolates watchTargetEvents', () => {
  const jsLink = makeFakeControl({ tag: 'A', attrs: { href: 'javascript:alert(1)' }, href: 'javascript:alert(1)' });
  const dataLink = makeFakeControl({ tag: 'A', attrs: { href: ' \tdata:text/html,<h1>x</h1>' }, href: ' \tdata:text/html,<h1>x</h1>' });
  const svgLink = makeFakeControl({ tag: 'A', attrs: {}, href: { baseVal: 'https://ok.test/svg' } });
  const parentSpan = makeFakeControl({ tag: 'SPAN' });
  const nfdText = { nodeType: 3, nodeValue: '저장 완료'.normalize('NFD'), parentElement: parentSpan };
  const { actor, doc } = makeBrowserActorFixture({ elements: [jsLink, dataLink, svgLink], textNodes: [nfdText] });
  const snap = actor.snapshot();
  assert.equal(snap.interactiveElements[0].href, '');
  assert.equal(snap.interactiveElements[1].href, '');
  assert.equal(snap.interactiveElements[2].href, 'https://ok.test/svg');
  assert.equal(actor.visibleTextMatches(doc, '저장 완료'), 1);
  const compacted = actor.compact('a'.repeat(16) + '😀xyz', 20);
  assert.equal(compacted.isWellFormed(), true);
  const fakeTarget = {
    fns: [],
    addEventListener(_n, fn) { this.fns.push(fn); },
    removeEventListener() {},
  };
  const watch = actor.watchTargetEvents(fakeTarget, ['click']);
  fakeTarget.fns[0]({ type: '__proto__', isTrusted: true });
  fakeTarget.fns[0]({ type: 'toString', isTrusted: true });
  fakeTarget.fns[0]({ type: 'click', isTrusted: true });
  assert.equal(Object.getPrototypeOf(watch.seen), null);
  assert.equal(watch.seen['__proto__'], undefined);
  assert.equal(watch.seen['toString'], undefined);
  assert.equal(watch.seen.click, true);
});

// ============================================================================
// 2. EGDeskBrowserCookieImport.sys.mjs
// ============================================================================
test('P04: BrowserCookieImport rejects IPv4 domain cookies, malformed DNS labels, RFC6265bis prefix/SameSite violations, and invalid names', async () => {
  const NOW = 1_900_000_000_123;
  const futureUtc = String(11644473600000000n + BigInt(NOW + 86400000) * 1000n);
  const baseRow = (over) => ({
    host_key: '.example.test', top_frame_site_key: '', has_cross_site_ancestor: 1,
    name: 'sid', value: 'v1', encrypted_value: new Uint8Array(),
    path: '/', expires_utc: futureUtc, is_secure: 1, is_httponly: 1,
    has_expires: 1, is_persistent: 1, samesite: 2, source_scheme: 2, source_port: 443,
    ...over,
  });
  const rows = [
    baseRow({ host_key: '.127.0.0.1', name: 'bad_ip_dom' }),
    baseRow({ host_key: '.a.-b.example.test', name: 'bad_hyphen' }),
    baseRow({ host_key: `.${'a'.repeat(64)}.example.test`, name: 'bad_label_len' }),
    baseRow({ host_key: '.example.test', name: '__Host-dom', is_secure: 1, path: '/' }),
    baseRow({ host_key: 'app.example.test', name: '__Host-path', is_secure: 1, path: '/sub' }),
    baseRow({ host_key: 'app.example.test', name: '__Secure-http', is_secure: 0, source_scheme: 1 }),
    baseRow({ host_key: '.example.test', name: 'none_insecure', is_secure: 0, samesite: 0 }),
    baseRow({ host_key: '.example.test', name: 'sid; Domain=evil.test' }),
    baseRow({ host_key: '127.0.0.1', name: 'ok_loopback', is_secure: 1, source_port: -1 }),
    baseRow({ host_key: '.example.test', name: 'ok_domain', is_secure: 1 }),
  ];
  const added = [];
  const recs = new Map([[7, { userContextId: 7, name: 'E', icon: 'fingerprint', color: 'blue', public: true }]]);
  const ids = [7];
  let nextId = 90;
  const adapter = {
    platform: 'macosx', crypto: webcrypto, randomUUID, now: () => NOW, checkAccess: () => true,
    readRoot: async () => [{ directory: 'Default', name: 'Synthetic' }],
    readSqlite: async () => ({ version: 24, rows, totalRows: rows.length }),
    getKeychainPassword: () => 'unused',
    getIdentityIds: () => [...ids],
    getIdentity: id => recs.get(id) ?? null,
    identityInUse: () => false,
    watchIdentity: () => () => {},
    getCookieCapacity: () => ({ current: 0, max: 3000 }),
    createIdentity: name => { const id = nextId++; const r = { userContextId: id, name, icon: 'fingerprint', color: 'blue', public: true }; ids.push(id); recs.set(id, r); return { ...r }; },
    removeIdentity: id => { recs.delete(id); return true; },
    cookies: {
      add(cookie, attrs) { added.push({ ...cookie, isPartitioned: false, originAttributes: { ...attrs } }); return true; },
      list: () => added,
      removeAll: () => { added.length = 0; },
    },
  };
  const importer = createBrowserCookieImporter({ profileImportPolicy: 'allow', privateBrowsingId: 0, adapter });
  const list = await importer.listProfiles({ explicitUserRequest: true });
  const res = await importer.importProfile({
    profileId: list.profiles[0].id,
    explicitUserConsent: true,
    scopeMode: 'standard-web',
    explicitScopeCompatibilityConsent: true,
  });
  assert.equal(res.status, 'partial');
  assert.equal(res.counts.imported, 2);
  assert.equal(res.counts.unsupported, 8);
  assert.deepEqual(added.map(c => c.name).sort(), ['ok_domain', 'ok_loopback']);
});

test('P05: BrowserCookieImport returns structured failure without leaking secrets when params have throwing getters', async () => {
  const adapter = {
    platform: 'macosx', crypto: webcrypto, randomUUID, now: () => 1_900_000_000_000, checkAccess: () => true,
    readRoot: async () => [], readSqlite: async () => ({ version: 24, rows: [] }),
    getKeychainPassword: () => '', getIdentityIds: () => [], getIdentity: () => null,
    identityInUse: () => false, watchIdentity: () => () => {}, getCookieCapacity: () => ({ current: 0, max: 100 }),
    createIdentity: () => null, removeIdentity: () => true,
    cookies: { add: () => true, list: () => [], removeAll: () => {} },
  };
  const importer = createBrowserCookieImporter({ profileImportPolicy: 'allow', privateBrowsingId: 0, adapter });
  const r1 = await importer.listProfiles({ get explicitUserRequest() { throw new Error('Cookie: sid=LEAK_999'); } });
  assert.equal(r1.supported, false);
  assert.doesNotMatch(JSON.stringify(r1), /LEAK_999/);
  const r2 = await importer.importProfile({ get profileId() { throw new Error('Bearer LEAK_SECRET_TOKEN'); } });
  assert.equal(r2.status, 'failed');
  assert.doesNotMatch(JSON.stringify(r2), /LEAK_SECRET_TOKEN/);
});

// ============================================================================
// 3. EGDeskBriefRenderer.sys.mjs
// ============================================================================
test('P06: BriefRenderer resists prototype-key lookups across timeline/approval/TOC/layout tables', () => {
  const { doc, win } = makeMiniDom();
  const html = BriefRenderer.briefToStandaloneHtml({
    id: 'raw-proto',
    title: 'Raw',
    source: { agent: 'constructor' },
    blocks: [
      { id: 't1', type: 'timeline', items: [{ id: 'i1', title: 'S', status: 'constructor' }] },
      { id: 'a1', type: 'approval-receipt', actionType: 'toString', status: 'valueOf', headline: 'H' },
    ],
  });
  assert.doesNotMatch(html, /function\s+\w+\(\)|\[native code\]/);

  const view = BriefRenderer.createVisualBriefView({
    document: doc,
    window: win,
    brief: {
      id: 'proto-brief-2',
      title: 'Proto 2',
      layout: 'story',
      blocks: [
        { id: 'b1', type: 'callout', title: 'One', body: 'a' },
        { id: 'b2', type: 'callout', title: 'Two', body: 'b' },
        { id: 'b3', type: 'callout', title: 'Three', body: 'c' },
        { id: 'b4', type: 'timeline', title: 'Four', items: [{ id: 'i1', title: 'Item', status: 'done' }] },
      ],
    },
  });
  const bRef = view.getBrief();
  bRef.layout = 'constructor';
  bRef.blocks[3].items[0].status = 'toString';
  bRef.blocks[0].type = 'constructor';
  bRef.blocks[0].title = '';
  view.setHostMode('side-dock');
  const serialized = JSON.stringify({
    text: view.element.textContent,
    attrs: view.element._walk().map(n => [...n.attrs.entries()]),
  });
  assert.doesNotMatch(serialized, /function\s+\w+\(\)|\[native code\]/);
  view.destroy();
});

test('P07: BriefRenderer guards NaN/null quadrant geometry, 15k-node flow stack-overflow DoS, and preserves Wave 12 flow invariants', () => {
  const q = BriefRenderer.computeQuadrantLayout({
    points: [null, { id: 'p1', label: 'A', x: NaN, y: Infinity }, { id: 'p2', label: 'B', x: undefined, y: -Infinity }],
  });
  assert.equal(q.points.length, 2);
  for (const pt of q.points) {
    assert.ok(Number.isFinite(pt.cx) && Number.isFinite(pt.cy) && Number.isFinite(pt.labelX) && Number.isFinite(pt.labelY));
  }
  const chainNodes = Array.from({ length: 15000 }, (_, i) => ({ id: `n${i}`, label: `N${i}` }));
  const chainEdges = Array.from({ length: 14999 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` }));
  const t0 = Date.now();
  const fl = BriefRenderer.computeFlowLayout({ nodes: [null, ...chainNodes], edges: [null, ...chainEdges] });
  assert.ok(Date.now() - t0 < 2000);
  assert.ok(Number.isFinite(fl.width) && Number.isFinite(fl.height));

  const compactFlow = BriefRenderer.computeFlowLayout({
    direction: 'horizontal',
    nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }, { id: 'd', label: 'D' }],
    edges: [{ from: 'a', to: 'b', label: 'step' }],
  }, { compact: true });
  assert.equal(compactFlow.direction, 'vertical');

  const src = fs.readFileSync(path.join(RES_DIR, 'EGDeskBriefRenderer.sys.mjs'), 'utf8');
  const nodesAppendIdx = src.indexOf('svg.appendChild(nodesGroup)');
  const edgeLabelsAppendIdx = src.indexOf('svg.appendChild(edgeLabelsGroup)');
  assert.ok(nodesAppendIdx > 0 && edgeLabelsAppendIdx > nodesAppendIdx, 'Wave 12: edgeLabelsGroup must be painted after nodesGroup');
});

test('P08: BriefRenderer destroy() clears root keydown & pending timers, sanitizes export filenames, and matches Korean NFD/NFC', async () => {
  const { doc, win, pendingTimers } = makeMiniDom();
  const view = BriefRenderer.createVisualBriefView({
    document: doc,
    window: win,
    onSaveAsMemo: () => true,
    brief: {
      id: 'leak-brief',
      title: 'Leak Test',
      blocks: [
        { id: 'b1', type: 'callout', title: '개요 섹션', body: '내용' },
        { id: 'b2', type: 'callout', title: '둘째', body: '둘째 내용' },
        { id: 'b3', type: 'callout', title: '셋째', body: '셋째 내용' },
        { id: 'b4', type: 'callout', title: '넷째', body: '넷째 내용' },
      ],
    },
  });
  const filterInput = view.element.querySelector('[data-testid="vbrief-toc-filter"]');
  filterInput.value = '개요'.normalize('NFD');
  filterInput.dispatchEvent({ type: 'input' });
  assert.equal(view.element.querySelector('[data-testid="vbrief-toc-chip"]').hidden, false);

  view.element.querySelector('[data-testid="vbrief-save-memo"]').click();
  view.element.querySelector('[data-testid="vbrief-copy-md"]').click();
  await Promise.resolve();
  assert.ok(pendingTimers.size >= 1);
  assert.ok((view.element.listeners.get('keydown') || []).length >= 1);
  view.destroy();
  assert.equal((view.element.listeners.get('keydown') || []).length, 0);
  assert.equal(pendingTimers.size, 0);

  const fname = BriefRenderer.buildBriefExportFilename({ id: '../..\u202efake' });
  assert.equal(/[\u202a-\u202e\u2066-\u2069]/.test(fname), false);
  assert.equal(fname.startsWith('.'), false);
  assert.equal(fname.includes('..'), false);

  const matched = BriefRenderer.resolveBriefTargetCard(
    { titleMatch: '회의록'.normalize('NFD') },
    [{ id: 'c1', type: 'memo', title: '회의록 정리' }],
  );
  assert.equal(matched?.id, 'c1');
});

// ============================================================================
// 4. EGDeskVisualBriefHost.sys.mjs
// ============================================================================
test('P09: VisualBriefHost blocks URL control-char/BiDi smuggling and open-file path traversal/BiDi', () => {
  assert.equal(VisualBriefHost.isSafeBriefExternalUrl('https://example.com\r\nX-Inject: 1'), false);
  assert.equal(VisualBriefHost.isSafeBriefExternalUrl('https://ex\tample.com/a'), false);
  assert.equal(VisualBriefHost.isSafeBriefExternalUrl('https://example.com/\u202eabc'), false);
  assert.equal(VisualBriefHost.isSafeBriefExternalUrl('https://example.com/ok'), true);
  const openedUrls = [];
  const openedFiles = [];
  const { doc, win } = makeMiniDom();
  const host = VisualBriefHost.createVisualBriefHost({
    document: doc,
    window: win,
    onOpenUrl: (u) => { openedUrls.push(u); return true; },
    onOpenFile: (p) => { openedFiles.push(p); return true; },
  });
  assert.equal(host.triggerAction({ type: 'open-url', url: 'https://example.com\r\n/evil' }), false);
  assert.equal(host.triggerAction({ type: 'open-file', path: '../../etc/passwd' }), false);
  assert.equal(host.triggerAction({ type: 'open-file', path: 'src/a/../b.js' }), false);
  assert.equal(host.triggerAction({ type: 'open-file', path: 'src/\u202etxt.js' }), false);
  assert.equal(host.triggerAction({ type: 'open-file', path: 'src/a\nb.js' }), false);
  assert.equal(host.triggerAction({ type: 'open-file', path: 'src/app.js' }), true);
  assert.deepEqual(openedUrls, []);
  assert.deepEqual(openedFiles, ['src/app.js']);
  host.dispose();
});

test('P10: VisualBriefHost keeps camera finite on NaN options, bounds briefCache, cancels rAF on dispose, tolerates null history, and preserves surrogates', async () => {
  const cam = VisualBriefHost.computeSpotlightCameraTarget(
    { x: 10, y: 20, width: 300, height: 200 },
    { left: 0, top: 0, width: 1200, height: 800 },
    { padding: NaN, minZoom: NaN, maxZoom: Infinity },
  );
  assert.ok(Number.isFinite(cam.pan.x) && Number.isFinite(cam.pan.y) && Number.isFinite(cam.zoom));

  const { doc, win, pendingRafs } = makeMiniDom();
  const tabLabels = [];
  const fakeDock = {
    isPinned: () => false,
    mountCustomTab: (spec) => { tabLabels.push(spec.label); return true; },
    removeTab: () => {},
    setCollapsed: () => {},
    selectTab: () => {},
    refreshTabLabel: (_id, label) => { tabLabels.push(label); },
  };
  const host = VisualBriefHost.createVisualBriefHost({ document: doc, window: win, getSideDock: () => fakeDock });
  const res0 = host.present({
    id: 'b-0',
    title: 'a'.repeat(17) + '😀xyz',
    blocks: [{ id: 'blk', type: 'callout', body: 'hi' }],
  }, { history: [null, { id: 'b-0', title: 'ok' }] });
  assert.equal(res0.ok, true);
  assert.equal(tabLabels[0].isWellFormed(), true);

  for (let i = 1; i <= 80; i++) {
    host.present({ id: `b-${i}`, title: `Brief ${i}`, blocks: [{ id: 'blk', type: 'callout', body: `body ${i}` }] });
  }
  assert.equal(await host.selectBrief('b-0'), false);
  assert.ok(pendingRafs.size > 0);
  host.dispose();
  assert.equal(pendingRafs.size, 0);
});

// ============================================================================
// 5. EGDeskVisualWidgets.sys.mjs
// ============================================================================
test('P11: VisualWidgets survives throwing getters, suppresses secret reflection in validation errors, and strips control/BiDi/surrogate splits', () => {
  assert.equal(VisualWidgets.validateVisualWidgetSpec({ get widgetType() { throw new Error('boom'); } }).ok, false);
  assert.equal(VisualWidgets.validateVisualWidgetSpec({
    widgetType: 'diagram',
    variant: 'artboard',
    svg: { get children() { throw new Error('svg-boom'); } },
  }).ok, false);
  const r3 = VisualWidgets.validateVisualWidgetSpec({ widgetType: 'sk-proj-LeakedSecretKey1234567890\r\n' });
  assert.equal(r3.ok, false);
  assert.doesNotMatch(r3.error, /LeakedSecretKey1234567890|\r|\n/);

  const r4 = VisualWidgets.validateVisualWidgetSpec({
    widgetType: 'chart',
    variant: 'bar',
    title: 'a'.repeat(78) + '😀end\x00\u202e',
    items: [{ label: 'item\u202e\x1b', value: 10 }],
  }, { now: NaN });
  assert.equal(r4.ok, true);
  assert.equal(r4.widget.title.isWellFormed(), true);
  assert.equal(/[\u0000-\u0008\u001b\u202e]/.test(r4.widget.title + r4.widget.items[0].label), false);
  assert.doesNotMatch(r4.widget.id, /NaN/);
});

test('P12: VisualWidgets rejects negative/zero SVG viewBox, handles missing style.setProperty, guards IME which===229, and stays zero-import', () => {
  const svg = VisualWidgets.sanitizeArtboardSvg({
    viewBox: '0 0 -100 -50',
    children: [{ tag: 'rect', attrs: { x: 0, y: 0, width: 20, height: 20 } }],
  });
  assert.equal(svg.viewBox, '0 0 360 240');

  const { doc } = makeMiniDom({ omitStyleSetProperty: true });
  const rendered = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'diagram',
    variant: 'artboard',
    title: 'Board',
    panels: [{ title: 'P1', svg: { viewBox: '0 0 100 100', children: [{ tag: 'rect', attrs: { x: 0, y: 0, width: 10, height: 10 } }] } }],
  });
  assert.equal(rendered.ok, true);

  let spotlighted = 0;
  const chartRes = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'chart',
    variant: 'bar',
    title: 'C',
    items: [{ label: 'Row', value: 50, cardId: 'c1' }],
  }, { onSpotlightCard: () => { spotlighted++; } });
  chartRes.element.querySelector('.egd-widget-bar-row')
    .dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13, which: 229, preventDefault() {} });
  assert.equal(spotlighted, 0);

  const src = fs.readFileSync(path.join(RES_DIR, 'EGDeskVisualWidgets.sys.mjs'), 'utf8');
  assert.equal(/^\s*import\s/m.test(src), false, 'EGDeskVisualWidgets.sys.mjs must stay zero-import for blob-URL Gecko loading');
});

// ============================================================================
// 6. EGDeskJointBoardView.sys.mjs
// ============================================================================
test('P13: JointBoardView ignores Array and inherited prototype entries from readLayout()', async () => {
  const { doc, win } = makeMiniDom();
  const INST = '11111111-1111-4111-8111-111111111111';
  const B1 = '22222222-2222-4222-8222-222222222222';
  const EP1 = '33333333-3333-4333-8333-333333333333';
  const C1 = '44444444-4444-4444-8444-444444444444';
  const A1 = '55555555-5555-4555-8555-555555555555';
  const ns = `${INST}/alice`;
  const proto = { [ns]: { inheritedEvil: { x: 1, y: 2 } } };
  const poisonedLocal = Object.create(proto);
  let written = null;
  const fakeViewPayload = {
    version: 1, instance: INST, self: { id: 'alice', name: 'Alice' }, appCatalog: [],
    boards: [{ id: B1, title: 'Board', epoch: EP1, role: 'founder', people: [], links: [],
      cards: [{ id: C1, access: A1, author: 'alice', title: 'Card', body: 'Body', kind: 'note', version: 1, layoutVersion: 0, own: true, grants: [], replies: [] }] }],
    singles: [], invites: [], sent: [],
  };
  win.fetch = async () => ({ ok: true, status: 200, json: async () => fakeViewPayload });
  const ui = JointBoardView.createUI({
    window: win, document: doc, el: makeElHelper(doc),
    readLayout: () => poisonedLocal,
    writeLayout: (l) => { written = l; },
    allProjections: () => [], byId: () => null, selected: () => null,
    makeWindow: () => ({ root: doc.createElement('div'), slots: { identity: doc.createElement('div'), content: doc.createElement('div') }, registerCleanup() {} }),
    geometry: () => ({ x: 10, y: 20, width: 300, height: 200, zIndex: 1 }),
    applyGeometry() {}, placeFree() {}, reveal() {}, dispose() {}, open() {}, reconcile() {},
    removeProjection() {}, refreshRegion() {}, select() {}, updateRows() {}, notice() {}, memos: () => [],
  });
  ui.panel('hub');
  doc.querySelector('[data-testid="joint-origin"]').value = 'https://joint.example.test';
  doc.querySelector('[data-testid="joint-key"]').value = 'jb1.' + 'a'.repeat(43);
  doc.querySelector('[data-testid="joint-connect"]').click();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(ui.rows().length, 1);
  assert.equal(Object.hasOwn(proto[ns], 'inheritedEvil'), true);
  assert.equal(written && Object.hasOwn(written, ns) ? Array.isArray(written[ns]) : false, false);
  win.dispatchEvent({ type: 'unload' });
});

test('P14: JointBoardView guards NaN geometry in pose(), out-of-range invite.expires, IME which===229, and unload cleanup', async () => {
  const { doc, win, pendingIntervals } = makeMiniDom();
  const INST = '11111111-1111-4111-8111-111111111111';
  const B1 = '22222222-2222-4222-8222-222222222222';
  const EP1 = '33333333-3333-4333-8333-333333333333';
  const C1 = '44444444-4444-4444-8444-444444444444';
  const A1 = '55555555-5555-4555-8555-555555555555';
  const INV1 = '66666666-6666-4666-8666-666666666666';
  const fakeViewPayload = {
    version: 1, instance: INST, self: { id: 'alice', name: 'Alice' }, appCatalog: [],
    boards: [{ id: B1, title: 'Board', epoch: EP1, role: 'founder', people: [], links: [],
      cards: [{ id: C1, access: A1, author: 'alice', title: 'Card', body: 'Body', kind: 'note', version: 1, layoutVersion: 0, own: true, grants: [], replies: [] }] }],
    singles: [],
    invites: [{ id: INV1, kind: 'join', title: 'Inv', from: 'bob', expires: 1e20 }],
    sent: [],
  };
  win.fetch = async () => ({ ok: true, status: 200, json: async () => fakeViewPayload });
  const savedLayouts = [];
  const ui = JointBoardView.createUI({
    window: win, document: doc, el: makeElHelper(doc),
    readLayout: () => ({}),
    writeLayout: (l) => { savedLayouts.push(JSON.parse(JSON.stringify(l))); },
    allProjections: () => [{ id: 'p1', boardId: `joint-${INST}-${B1}`, offset: { x: 10, y: 20 } }],
    byId: () => null, selected: () => null,
    makeWindow: () => ({ root: doc.createElement('div'), slots: { identity: doc.createElement('div'), content: doc.createElement('div') }, registerCleanup() {} }),
    geometry: () => ({ x: NaN, y: Infinity, width: 300, height: 200, zIndex: 1 }),
    applyGeometry() {}, placeFree() {}, reveal() {}, dispose() {}, open() {}, reconcile() {},
    removeProjection() {}, refreshRegion() {}, select() {}, updateRows() {}, notice() {}, memos: () => [],
  });
  ui.panel('hub');
  doc.querySelector('[data-testid="joint-origin"]').value = 'https://joint.example.test';
  doc.querySelector('[data-testid="joint-key"]').value = 'jb1.' + 'a'.repeat(43);
  doc.querySelector('[data-testid="joint-connect"]').click();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(ui.rows().length, 1);

  doc.querySelector('[data-testid="joint-invite-detail"]').click();
  await new Promise(r => setTimeout(r, 10));
  const panelEl = doc.getElementById('egd-joint-panel');
  assert.ok(panelEl);
  assert.doesNotMatch(panelEl.textContent, /Invalid Date/);
  panelEl.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: false, keyCode: 27, which: 229, repeat: false, preventDefault() {}, stopPropagation() {} });
  assert.ok(doc.getElementById('egd-joint-panel'));

  const cardRoot = doc.createElement('div');
  cardRoot.dataset.jointItem = C1;
  cardRoot.dataset.jointLease = A1;
  cardRoot.dataset.projectionId = 'p1';
  const beforeWrites = savedLayouts.length;
  ui.recordPose(cardRoot);
  assert.equal(savedLayouts.length, beforeWrites);

  win.dispatchEvent({ type: 'unload' });
  assert.equal(pendingIntervals.size, 0);
  assert.equal(doc.getElementById('egd-joint-panel'), null);
});

// ============================================================================
// 7. EGDeskFileView.sys.mjs
// ============================================================================
test('P15: FileView guards prototype keys and rejects BiDi/control chars in normalizeFileChangedEvent and showError targetName', async () => {
  assert.equal(await FileView.loadEGDeskFileViewPart('toString'), null);
  assert.equal(await FileView.loadEGDeskFileViewPart('constructor'), null);
  assert.equal(FileView.normalizeFileChangedEvent({ rootId: 'r1\r\n', relativePath: 'a.js' }), null);
  assert.equal(FileView.normalizeFileChangedEvent({ rootId: 'r1', relativePath: 'src/\u202etxt.js' }), null);

  const { doc } = makeMiniDom();
  const svc = {
    listDirectory: async () => ({ entries: [], nextCursor: null }),
    search: async () => { throw Object.assign(new Error('fail'), { details: { fileMayExist: true, created: true, targetName: 'evil\u202etxt.js' } }); },
    readFile: async () => ({}),
    createDraft: async () => ({}), updateDraft: async () => ({}), saveDraft: async () => ({}), saveAs: async () => ({}), diffDraft: async () => ({ hunks: [] }),
    gitChanges: async () => ({ available: true, isRepo: true, files: [{ status: 'toString', relativePath: 'a.js', changeId: 'c1' }] }),
    gitFileDiff: async () => ({ status: 'constructor', relativePath: 'a.js', hunks: [] }),
  };
  const fv = FileView.createEGDeskFileView({ document: doc, service: svc, loadCodeEditor: async () => null });
  await fv.openRoot({ rootId: 'r1', directoryId: 'd1', name: 'Repo' });
  await fv.refreshChanges();
  assert.equal(fv.element.querySelector('.egdesk-file-change-state')?.textContent, 'M');

  const searchInput = fv.element.querySelector('.egdesk-file-search-input');
  searchInput.value = 'q';
  fv.element.querySelector('.egdesk-file-search').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(/[\u202a-\u202e\u2066-\u2069]/.test(fv.element.querySelector('.egdesk-file-error').textContent), false);
  fv.destroySync();
});

test('P16: FileView guards NaN sizeBytes, redacts secrets in check summaries while preserving Gate 120, and handles null hunks', async () => {
  const { doc } = makeMiniDom();
  const secretSummary = `ok 13,579토큰: PG AIzaSyB1234567890abcdefghij12345 ya29.a0AfSecretToken12345678 ${'비밀번호'.normalize('NFD')}: SuperSecret9`;
  const svc = {
    listDirectory: async () => ({ entries: [{ id: 'f1', name: 'a.txt', kind: 'file' }], nextCursor: null }),
    search: async () => ({ matches: [] }),
    searchContents: async () => ({
      matches: [{
        fileId: 'f1', relativePath: 'a.txt', lineNumber: 1, lineContent: 'x'.repeat(20),
        matchRanges: Array.from({ length: 2000 }, () => ({ start: 0, end: 1 })),
      }],
    }),
    readFile: async () => ({ fileId: 'f1', name: 'a.txt', kind: 'text', size: NaN, sha256: 'abcdef0123456789', diskRevision: '1', text: 'hi' }),
    createDraft: async () => ({ id: 'dr1', fileId: 'f1', rootId: 'r1', text: 'hi', baseText: 'hi', head: '1', bufferRevision: 1, savedRevision: 1, savedHash: 'h' }),
    updateDraft: async () => ({}), saveDraft: async () => ({}), saveAs: async () => ({}), diffDraft: async () => ({ hunks: [] }),
    gitChanges: async () => ({ available: true, isRepo: true, files: [{ status: 'modified', relativePath: 'a.txt', changeId: 'c1' }] }),
    gitFileDiff: async () => ({ status: 'modified', relativePath: 'a.txt', hunks: [null, { baseStartLine: 1, baseLines: ['a'], currentStartLine: 1, currentLines: ['b'] }] }),
  };
  const fv = FileView.createEGDeskFileView({
    document: doc,
    service: svc,
    parts: { runResult: null, diffView: null, changeReview: null },
    runCheck: async () => ({ summary: secretSummary }),
    loadCodeEditor: async () => null,
  });
  await fv.openRoot({ rootId: 'r1', directoryId: 'd1', name: 'Repo' });
  await fv.openFile('f1');
  assert.doesNotMatch(fv.element.querySelector('.egdesk-file-meta').textContent, /NaN바이트/);
  await fv.check();
  const bodyText = fv.element.querySelector('.egdesk-file-check-body').textContent;
  assert.doesNotMatch(bodyText, /AIzaSyB1234567890|ya29\.a0AfSecretToken|SuperSecret9/);
  assert.match(bodyText, /13,579토큰: PG/);

  await fv.refreshChanges();
  fv.element.querySelector('.egdesk-file-change-row').click();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(fv.element.querySelector('.egdesk-file-error').hidden, true);
  fv.destroySync();
});

// ============================================================================
// 8. EGDeskDebugInspector.sys.mjs
// ============================================================================
test('P17: DebugInspector redacts ya29./1//0/PEM/AKIA/xoxb-/github_pat_/Korean NFC+NFD secrets while preserving Gate 120 token counts', () => {
  const samples = [
    ['oauth ya29.a0AfH6SMBxSecretToken12345678', /ya29\.a0AfH6SMBxSecretToken12345678/i],
    ['oauth YA29.A0AFH6SMBXSECRETTOKEN12345678', /YA29\.A0AFH6SMBXSECRETTOKEN12345678/i],
    ['refresh 1//0gAbCdEfGhIjKlMnOpQrStUvWxYz012345', /1\/\/0gAbCdEfGhIjKlMnOpQrStUvWxYz012345/],
    ['-----BEG' + 'IN RSA PRIVATE KEY-----\nMIIEowIBAAK\n-----END RSA PRIVATE KEY-----', /MIIEowIBAAK/],
    ['aws AK' + 'IAIOSFODNN7EXAMPLE', new RegExp('AK' + 'IAIOSFODNN7EXAMPLE')],
    ['slack xoxb-' + '1234567890-abcdef123456', new RegExp('xoxb-' + '1234567890-abcdef123456')],
    ['gh github_pat_11AAAAAA_bbbbbbbbbbbbbbbbbbbb', /github_pat_11AAAAAA_bbbbbbbbbbbbbbbbbbbb/],
    ['비밀번호: SecretPass99', /SecretPass99/],
    [`${'비밀번호'.normalize('NFD')}: SecretPassNfd`, /SecretPassNfd/],
    ['토큰: rawTok123', /rawTok123/],
  ];
  for (const [raw, leakRe] of samples) {
    assert.doesNotMatch(DebugInspector.sanitizeDebugText(raw, 400), leakRe);
  }
  assert.equal(DebugInspector.isSensitiveKey('비밀번호'), true);
  assert.equal(DebugInspector.isSensitiveKey('비밀번호'.normalize('NFD')), true);
  const gate120 = DebugInspector.sanitizeDebugText('요약 13,579토큰: PG / 3.4k토큰: PG / 10만토큰: PG', 300);
  assert.match(gate120, /13,579토큰: PG/);
  assert.match(gate120, /3\.4k토큰: PG/);
  assert.match(gate120, /10만토큰: PG/);
});

test('P18: DebugInspector survives throwing getters, strips proto keys, bounds object keys, clamps decimals, and strips BiDi/surrogate splits', () => {
  const s1 = DebugInspector.sanitizeDebugValue({ ok: 'yes', get boom() { throw new Error('getter-boom'); } });
  assert.equal(s1.ok, 'yes');

  const s2 = DebugInspector.sanitizeDebugValue(JSON.parse('{"__proto__":{"polluted":1},"constructor":"evil","prototype":"evil2","ok":"fine"}'));
  assert.equal(Object.hasOwn(s2, 'constructor'), false);
  assert.equal(Object.hasOwn(s2, 'prototype'), false);
  assert.equal(s2.ok, 'fine');

  const huge = {};
  for (let i = 0; i < 500; i++) huge[`k${i}`] = i;
  assert.ok(Object.keys(DebugInspector.sanitizeDebugValue(huge)).length <= 64);

  assert.equal(DebugInspector.formatMetricNumber(12.345, { decimals: 999 }).measured, true);
  assert.equal(DebugInspector.formatMetricNumber(12.345, { decimals: -5 }).measured, true);

  const t = DebugInspector.sanitizeDebugText('a'.repeat(18) + '\u202e' + '😀xyz', 21);
  assert.equal(/[\u202a-\u202e\u2066-\u2069]/.test(t), false);
  assert.equal(t.isWellFormed(), true);
});

// ============================================================================
// 9. EGDeskRunResult.sys.mjs
// ============================================================================
test('P19: RunResult.maskSecrets redacts AIza/aiza/ya29/1//0/SK-/Cookie/Bearer/Basic/PEM/URL-creds/Korean NFC+NFD while preserving Gate 120', () => {
  const cases = [
    ['AIzaSyD1234567890abcdefghij123456', /AIzaSyD1234567890/],
    ['aizasyb1234567890abcdefghij123456', /aizasyb1234567890/],
    ['ya29.a0AfSecretToken123456789', /ya29\.a0AfSecretToken/],
    ['YA29.A0AFSECRETTOKEN123456789', /YA29\.A0AFSECRETTOKEN/],
    ['1//0gAbCdEfGhIjKlMnOpQrStUvWxYz012345', /1\/\/0gAbCdEfGhIj/],
    ['SK-PROJ-AbCdEfGhIjKlMnOpQrSt', /SK-PROJ-AbCdEf/],
    ['GHP_AbCdEfGhIjKlMnOpQrStUv', /GHP_AbCdEfGhIj/],
    ['Cookie: session=superSecretCookieVal', /superSecretCookieVal/],
    ['Set-Cookie: sid=secret123; HttpOnly', /secret123/],
    ['Bearer superSecretToken998877', /superSecretToken998877/],
    ['Basic dXNlcjpzdXBlcnNlY3JldA==', /dXNlcjpzdXBlcnNlY3JldA==/],
    ['-----BEG' + 'IN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEA\n-----END OPENSSH PRIVATE KEY-----', /b3BlbnNzaC1rZXktdjEA/],
    ['https://deploy:MySecretPass@git.example.com/repo.git', /MySecretPass/],
    ['비밀번호: MyKoPass123', /MyKoPass123/],
    [`${'비밀번호'.normalize('NFD')}: MyKoPassNfd`, /MyKoPassNfd/],
    ['인증번호: 918273', /918273/],
    ['토큰: myKoTok99', /myKoTok99/],
  ];
  for (const [raw, leakRe] of cases) {
    assert.doesNotMatch(RunResult.maskSecrets(raw), leakRe);
  }
  const gate120 = RunResult.maskSecrets('사용량 13,579토큰: PG / 3.4k토큰: PG / 10만토큰: PG / Basic authentication failed');
  assert.match(gate120, /13,579토큰: PG/);
  assert.match(gate120, /3\.4k토큰: PG/);
  assert.match(gate120, /10만토큰: PG/);
  assert.match(gate120, /Basic authentication failed/);
});

test('P20: RunResult rejects BiDi paths, survives null/throwing inputs & null failure entries, and slices surrogate-safely', () => {
  assert.equal(RunResult.resolveOutputLocation('src/\u202etxt.js', 10, 1, { projectRoot: '/app' }), null);
  assert.equal(RunResult.summarizeRunResult(null).outcome, 'unknown');
  assert.equal(RunResult.normalizeRunOutput({ get tail() { throw new Error('boom'); } }).text, '');

  const { doc } = makeMiniDom();
  const card = RunResult.renderRunResultCard({
    document: doc,
    result: { outcome: 'failed', kind: 'test', label: '테스트', headline: '1 실패', failures: [null, { name: 't1', message: 'err' }] },
  });
  assert.equal(card.querySelectorAll('.egdesk-run-result-failure').length, 1);
  assert.equal(RunResult.commandDisplay('echo ' + 'a'.repeat(194) + '😀xyz').isWellFormed(), true);
  assert.equal(RunResult.summarizeRunResult({ command: 'npm test', exitCode: 1, output: '😀'.repeat(1200) }).tail.isWellFormed(), true);
});

// ============================================================================
// 10. Static boundary invariants across all 9 owned .sys.mjs engines
// ============================================================================
test('Static boundary guard: zero unsafe HTML sinks across all 9 owned .sys.mjs engines', () => {
  const owned = [
    'EGDeskBrowserAgentRuntimeChild.sys.mjs',
    'EGDeskBrowserCookieImport.sys.mjs',
    'EGDeskBriefRenderer.sys.mjs',
    'EGDeskVisualBriefHost.sys.mjs',
    'EGDeskVisualWidgets.sys.mjs',
    'EGDeskJointBoardView.sys.mjs',
    'EGDeskFileView.sys.mjs',
    'EGDeskDebugInspector.sys.mjs',
    'EGDeskRunResult.sys.mjs',
  ];
  for (const name of owned) {
    const src = fs.readFileSync(path.join(RES_DIR, name), 'utf8');
    assert.equal(/\.\s*(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(src), false, `${name} must not use unsafe HTML sinks`);
  }
});
