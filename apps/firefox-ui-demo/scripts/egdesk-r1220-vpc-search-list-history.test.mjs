import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as BridgePort from '../overlay/resources/EGDeskBridgePort.sys.mjs';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const SURFACE_JS = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');

function flushMicrotasks(turns = 10) {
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
        evt.preventDefault = evt.preventDefault || (() => { evt.defaultPrevented = true; });
        evt.stopPropagation = evt.stopPropagation || (() => { evt._stopped = true; });
        const set = listeners.get(evt.type);
        if (set) {
          for (const fn of Array.from(set)) fn(evt);
        }
        if (evt.bubbles && node.parentNode && !evt._stopped) {
          node.parentNode.dispatchEvent(evt);
        }
        return !evt.defaultPrevented;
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
    escapeLayers: escapeStack,
  };

  vm.runInNewContext(vpcSlice, sandbox);
  return { vpcHost: state.vpcHost, state, hud, hudBody, railLeft };
}

test('R1220-VPC-1a: compositionstart cancels pending debounced thread search and triggerThreadSearch does not fire mid-IME', async () => {
  const dom = createStrictMockDom();
  const scheduledTimers = new Map();
  let nextTimerId = 1;
  const searchCalls = [];

  const sessions = [{ vpcId: 'vpc:ime-01', label: 'IME VPC', status: 'active', leaseRevision: 1 }];
  const fetchImpl = async (endpoint) => {
    if (endpoint.startsWith('/v1/vpc/sessions?') || endpoint === '/v1/vpc/sessions') {
      return { ok: true, sessions };
    }
    if (endpoint.includes('/threads?')) {
      searchCalls.push(endpoint);
      return {
        ok: true,
        status: 'active',
        total: 5,
        matchedTotal: 5,
        hasMore: false,
        threads: [
          { clientThreadId: 'th-1', title: 'Alpha 1', messageCount: 1 },
          { clientThreadId: 'th-2', title: 'Alpha 2', messageCount: 1 },
          { clientThreadId: 'th-3', title: 'Alpha 3', messageCount: 1 },
          { clientThreadId: 'th-4', title: 'Alpha 4', messageCount: 1 },
        ],
      };
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'ok', seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({
    dom,
    fetchImpl,
    setTimeoutImpl: (fn) => {
      const id = nextTimerId++;
      scheduledTimers.set(id, fn);
      return id;
    },
    clearTimeoutImpl: (id) => {
      scheduledTimers.delete(id);
    },
  });

  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:ime-01');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const searchInput = overlay.querySelector('.egd-vpc-chat-search-input');
  const callsBefore = searchCalls.length;

  // User types ASCII 'a' (schedules 120ms debounce) then immediately starts Korean IME composition.
  searchInput.value = 'a';
  searchInput.dispatchEvent({ type: 'input' });
  assert.equal(scheduledTimers.size, 1, 'ASCII input scheduled debounce timer');

  searchInput.dispatchEvent({ type: 'compositionstart' });
  searchInput.value = 'aㅎ';
  assert.equal(scheduledTimers.size, 0, 'compositionstart must cancel pending debounce search timer');

  // Even if a lingering callback somehow ran while composing, no search fires during IME.
  for (const [, fn] of Array.from(scheduledTimers.entries())) fn();
  await flushMicrotasks();
  assert.equal(searchCalls.length, callsBefore, 'No search request may fire during active IME composition');
  assert.equal(dom.getSinkViolations(), 0);
});

test('R1220-VPC-1b: clicking Load More during in-flight search B cannot hijack B first page or mix A rows with B matchedTotal=0', async () => {
  const dom = createStrictMockDom();
  const threadCalls = [];
  const searchBFirstPage = createDeferred();

  const sessions = [{ vpcId: 'vpc:search-race', label: 'Search Race', status: 'active', leaseRevision: 1 }];
  const fetchImpl = async (endpoint) => {
    if (endpoint.startsWith('/v1/vpc/sessions?') || endpoint === '/v1/vpc/sessions') {
      return { ok: true, sessions };
    }
    if (endpoint.includes('/threads?')) {
      threadCalls.push(endpoint);
      const u = new URL(`http://local${endpoint}`);
      const q = u.searchParams.get('q') || '';
      const offset = Number(u.searchParams.get('offset') || '0');
      if (q === '' && offset === 0) {
        return {
          ok: true,
          status: 'active',
          total: 120,
          matchedTotal: 120,
          offset: 0,
          hasMore: true,
          threads: [
            { clientThreadId: 'th-a1', title: 'A 대화 1', messageCount: 1 },
            { clientThreadId: 'th-a2', title: 'A 대화 2', messageCount: 1 },
            { clientThreadId: 'th-a3', title: 'A 대화 3', messageCount: 1 },
            { clientThreadId: 'th-a4', title: 'A 대화 4', messageCount: 1 },
          ],
        };
      }
      if (q === 'B-none' && offset === 0) {
        return await searchBFirstPage.promise;
      }
      // If a stale append request for B-none at offset>0 slipped through:
      if (q === 'B-none' && offset > 0) {
        return {
          ok: true,
          status: 'active',
          total: 120,
          matchedTotal: 0,
          offset,
          hasMore: false,
          threads: [],
        };
      }
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'user', text: 'hi', seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:search-race');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const searchInput = overlay.querySelector('.egd-vpc-chat-search-input');
  const loadMoreBtn = overlay.querySelector('.egd-vpc-chat-load-more-btn');
  assert.equal(loadMoreBtn.hidden, false);
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 4);

  // Start new search B-none (in-flight)
  searchInput.value = 'B-none';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks(2);

  // Attempt clicking old Load More button while search B first page is in flight
  loadMoreBtn.click();
  // Also try direct programmatic stale append while full load is in flight
  const staleAppend = await vpcHost.chatView.loadThreads('vpc:search-race', {
    q: 'B-none',
    offset: 4,
    append: true,
    preserveExisting: true,
    preserveScroll: true,
  });
  assert.equal(staleAppend.stale, true, 'Stale append during in-flight full search must be rejected without stealing seq');

  // Now resolve search B first page (0 matches)
  searchBFirstPage.resolve({
    ok: true,
    status: 'active',
    total: 120,
    matchedTotal: 0,
    offset: 0,
    hasMore: false,
    threads: [],
  });
  await flushMicrotasks(12);

  assert.equal(
    threadCalls.some((ep) => ep.includes('q=B-none') && ep.includes('offset=')),
    false,
    'No offset>0 append request may be sent for uncommitted search B-none',
  );
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 0, 'Old A rows must NOT remain under B-none (0 matches)');
  assert.ok(
    overlay.querySelector('.egd-vpc-chat-threads-list').textContent.includes('검색 조건에 맞는 대화가 없습니다.'),
    'Empty search result message must appear for B-none',
  );
  assert.equal(dom.getSinkViolations(), 0);
});

test('R1220-VPC-1c: list and history loads use separate seqs so clicking old row does not cancel search B and Load More does not cancel B history', async () => {
  const dom = createStrictMockDom();
  const searchBList = createDeferred();
  const historyB1 = createDeferred();
  const loadMoreB = createDeferred();

  const sessions = [{ vpcId: 'vpc:seq-split', label: 'Seq Split', status: 'active', leaseRevision: 1 }];
  const fetchImpl = async (endpoint) => {
    if (endpoint.startsWith('/v1/vpc/sessions?') || endpoint === '/v1/vpc/sessions') {
      return { ok: true, sessions };
    }
    if (endpoint.includes('/threads?')) {
      const u = new URL(`http://local${endpoint}`);
      const q = u.searchParams.get('q') || '';
      const offset = Number(u.searchParams.get('offset') || '0');
      if (q === '' && offset === 0) {
        return {
          ok: true,
          status: 'active',
          total: 10,
          matchedTotal: 10,
          offset: 0,
          hasMore: false,
          threads: [
            { clientThreadId: 'th-a1', title: 'A1', messageCount: 1 },
            { clientThreadId: 'th-a2', title: 'A2', messageCount: 1 },
            { clientThreadId: 'th-a3', title: 'A3', messageCount: 1 },
            { clientThreadId: 'th-a4', title: 'A4', messageCount: 1 },
          ],
        };
      }
      if (q === 'B' && offset === 0) return await searchBList.promise;
      if (q === 'B' && offset > 0) return await loadMoreB.promise;
    }
    if (endpoint.includes('/threads/th-b1/history')) {
      return await historyB1.promise;
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: `history:${endpoint}`, seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:seq-split');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const searchInput = overlay.querySelector('.egd-vpc-chat-search-input');

  // 1) Start search B; while B list is in flight, click old row th-a2 -> B list MUST NOT be discarded!
  searchInput.value = 'B';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks(2);

  const rowA2 = overlay.querySelector('.egd-vpc-chat-thread-item[data-thread-id="th-a2"]');
  assert.ok(rowA2);
  rowA2.click();
  await flushMicrotasks(4);

  // Resolve search B list (hasMore: true, selects th-b1 and starts th-b1 history)
  searchBList.resolve({
    ok: true,
    status: 'active',
    total: 10,
    matchedTotal: 6,
    offset: 0,
    hasMore: true,
    threads: [{ clientThreadId: 'th-b1', title: 'B1', messageCount: 1 }],
  });
  await flushMicrotasks(4);

  const itemsAfterB = overlay.querySelectorAll('.egd-vpc-chat-thread-item');
  assert.equal(itemsAfterB.length, 1, 'Search B list must NOT be cancelled by clicking old row th-a2');
  assert.equal(itemsAfterB[0].getAttribute('data-thread-id'), 'th-b1');

  // 2) While th-b1 history is still in flight, click Load More -> th-b1 history MUST NOT be discarded!
  const loadMoreBtn = overlay.querySelector('.egd-vpc-chat-load-more-btn');
  assert.equal(loadMoreBtn.hidden, false);
  loadMoreBtn.click();
  await flushMicrotasks(2);

  loadMoreB.resolve({
    ok: true,
    status: 'active',
    total: 10,
    matchedTotal: 6,
    offset: 1,
    hasMore: false,
    threads: [{ clientThreadId: 'th-b2', title: 'B2', messageCount: 1 }],
  });
  await flushMicrotasks(4);

  historyB1.resolve({
    ok: true,
    status: 'active',
    messages: [{ role: 'assistant', text: 'B1 본문 정상 도착', seq: 1 }],
  });
  await flushMicrotasks(8);

  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 2, 'Load More appended th-b2');
  assert.ok(
    overlay.querySelector('.egd-vpc-chat-messages').textContent.includes('B1 본문 정상 도착'),
    'th-b1 history must NOT be discarded when Load More ran concurrently',
  );
  assert.equal(dom.getSinkViolations(), 0);
});

test('R1220-VPC-1d: host switch with explicit threadId clears previous VPC search query and stale list; auto-select clears old highlightSeq and supports conversationId', async () => {
  const dom = createStrictMockDom();
  const threadEndpoints = [];
  const sessions = [
    { vpcId: 'vpc:host-x', label: 'Host X', status: 'active', leaseRevision: 1 },
    { vpcId: 'vpc:host-y', label: 'Host Y', status: 'active', leaseRevision: 1 },
  ];
  const fetchImpl = async (endpoint) => {
    if (endpoint.startsWith('/v1/vpc/sessions?') || endpoint === '/v1/vpc/sessions') {
      return { ok: true, sessions };
    }
    if (endpoint.includes('/threads?')) {
      threadEndpoints.push(endpoint);
      if (endpoint.includes('vpc%3Ahost-x')) {
        const u = new URL(`http://local${endpoint}`);
        const q = u.searchParams.get('q') || '';
        if (q === 'conv-only') {
          return {
            ok: true,
            status: 'active',
            total: 5,
            matchedTotal: 1,
            hasMore: false,
            threads: [{ conversationId: 'conv-only-9', title: 'Conv Only Thread', messageCount: 2 }],
          };
        }
        return {
          ok: true,
          status: 'active',
          total: 5,
          matchedTotal: 5,
          hasMore: false,
          threads: [
            { clientThreadId: 'th-x1', title: 'X1', messageCount: 2 },
            { clientThreadId: 'th-x2', title: 'X2', messageCount: 2 },
            { clientThreadId: 'th-x3', title: 'X3', messageCount: 2 },
            { clientThreadId: 'th-x4', title: 'X4', messageCount: 2 },
          ],
        };
      }
      if (endpoint.includes('vpc%3Ahost-y')) {
        return {
          ok: true,
          status: 'active',
          total: 2,
          matchedTotal: 2,
          hasMore: false,
          threads: [{ clientThreadId: 'th-y1', title: 'Y1', messageCount: 1 }],
        };
      }
    }
    if (endpoint.includes('/history')) {
      return {
        ok: true,
        status: 'active',
        messages: [
          { role: 'user', text: 'm1', seq: 1 },
          { role: 'assistant', text: 'm2', seq: 2 },
        ],
      };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });

  // Open vpc:host-x on th-x1 with highlightSeq=2
  await vpcHost.chatView.openSource({ vpcId: 'vpc:host-x', threadId: 'th-x1', seq: 2 }, { fetchImpl, container: hudBody });
  let overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  assert.ok(overlay.querySelector('.egd-vpc-chat-message[data-vpc-msg-highlight="true"][data-msg-seq="2"]'));

  // Search for 'conv-only' (excludes th-x1, returns thread with only conversationId)
  const searchInput = overlay.querySelector('.egd-vpc-chat-search-input');
  searchInput.value = 'conv-only';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks(12);

  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'conv-only-9', 'Auto-select must recognize conversationId fallback');
  assert.equal(
    overlay.querySelector('.egd-vpc-chat-message[data-vpc-msg-highlight="true"]'),
    null,
    'Auto-selecting a different thread must clear stale chatHighlightSeq from previous thread',
  );

  // Now switch to vpc:host-y WITH explicit threadId (openSource) while 'conv-only' query was active on host-x!
  threadEndpoints.length = 0;
  await vpcHost.chatView.openSource({ vpcId: 'vpc:host-y', threadId: 'th-y1' }, { fetchImpl, container: hudBody });
  overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');

  assert.equal(overlay.querySelector('.egd-vpc-chat-search-input').value, '', 'Host switch with threadId must clear previous VPC search input');
  assert.equal(
    threadEndpoints.some((ep) => ep.includes('q=conv-only')),
    false,
    'Host switch with threadId must NOT send previous VPC search query to new host',
  );
  assert.equal(dom.getSinkViolations(), 0);
});
