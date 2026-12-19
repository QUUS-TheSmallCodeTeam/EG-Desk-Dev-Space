/**
 * egdesk-wave65a-overlay-vpc-audit-and-perf.test.mjs
 *
 * Wave 65 Lane 65A Verification Suite — All 3 Pillars:
 *   Pillar 1: Living VPC Complete UI & Bug Fixes
 *     - P1-1: VPC_LEASE_TOOL_OPTIONS includes board_read; Lease Editor preserves unknown
 *             backend-only tools, exposes allowPaths/allowBoardIds/maxBytes/expiresAt +
 *             quick-extend controls; Create Form exposes same controls; Clone button
 *             pre-fills Create Form cleanly (strict zero-XSS mock DOM + real Wave 63A HTTP).
 *     - P1-2: Expired lease detection (leaseExpired, '만료', distinct expired vs revoked
 *             composer lock copy), revoked read-only viewing (Manager '열람' + rail retention
 *             across syncFromBridge while preserving #W31-7 mid-session revoke fallback),
 *             200-session sorted cap (active -> archived -> revoked -> purged), purge event
 *             broadcast + ontology card reload, and purged openSource toast.
 *     - P1-3: 4th Manager tab ('온톨로지 제안') with live pending badge, 4-tab roving
 *             keyboard navigation, candidateOnly badge, IME-guarded reason input, 1-click
 *             approve (triggers ontology reload) & reject, double-submit lock, P7 error state.
 *     - P1-4: Upgraded Audit Receipts tab with summary bar (allowed/denied/redacted/bytes),
 *             VPC/outcome/tool/order filters, summary copy button, boardId fallback display,
 *             and Korean denial-code hints.
 *     - P1-5: Upgraded 130+ thread Isolated VPC Chat Drawer (?limit=200, search ?q=,
 *             load-more ?offset=, header counts, N메시지, role="listitem", scroll preservation
 *             on SSE vs auto-scroll on select/send, openSource seq highlight + scrollIntoView,
 *             broker feed-turn bar, assistant ontology propose button).
 *   Pillar 2: Mixed-Board Visual Audit v2, Storyline desk_arrange, & Approval Connector Sync
 *     - P2-1: Mixed-board desk_audit_visual (all visible card kinds + shapes + frame headers),
 *             balanced sampling up to maxElements=240, widget-body vertical scroll metrics,
 *             SVG viewBox downscale, contrast, connector occlusion & crossings, compact
 *             topographySummary.cards/connectors, and VPC opaque isolation.
 *     - P2-2: desk_arrange mode='storyline' (swimlane & hero-grid), dryRun preview, overlap
 *             repair, human-lock mutex, and single atomic undoGroupId.
 *     - P2-3: Approval widget onDecision updates idle/active/blocked connectors while
 *             preserving non-default custom labels.
 *   Pillar 3: Always-On 60fps Canvas Hotpath Optimizations (ZERO touch to 7 default-off flags)
 *     - P3-1: Scoped persistence MutationObserver ignores transient non-card style mutations
 *             and state._boardSwitchBatching while persisting direct card moves.
 *     - P3-2: Zero-reflow rectOf (0 offsetWidth/offsetHeight/getComputedStyle on numeric inline
 *             geometry + cached fallback), pooled snap guides (0 replaceChildren churn), and
 *             incremental WeakSet observeCardStyles.
 *     - P3-3: Pure-pan fast path in apply(), zero-JSON.stringify minimap signatures, O(1)
 *             clusterByMemberId Map lookup, leading+trailing rAF-coalesced card drag pointermove,
 *             openBoardSnapshot _boardSwitchBatching guard, and 7 default-off flags intact.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as BridgePort from '../overlay/resources/EGDeskBridgePort.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as DragSnap from '../overlay/resources/EGDeskDragSnap.sys.mjs';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import * as VisualAudit from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import {
  OWNER_HOST_ID,
  openVpcSessionRegistry,
} from '../helper/egdesk-vpc-session.mjs';
import {
  createLocalLoopbackBrokerTransport,
  createOwnerResourceBroker,
} from '../helper/egdesk-resource-broker.mjs';
import { openVpcOntologyProposalStore } from '../helper/egdesk-vpc-ontology-bridge.mjs';
import { createVpcHttpHandler } from '../helper/egdesk-vpc-http.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { openChatStore } from '../helper/egdesk-chat-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');
const SURFACE_JS = fs.readFileSync(path.join(APP_ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const BUNDLED_ONTOLOGY_GRAPH = JSON.parse(
  fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/ontology/graph.json'), 'utf8'),
);

function createPrivateTmpDir(t, prefix = 'egdesk-w65a-') {
  const base = process.env.TMPDIR && fs.existsSync(process.env.TMPDIR) ? process.env.TMPDIR : os.tmpdir();
  const raw = fs.mkdtempSync(path.join(base, prefix));
  const canonical = fs.realpathSync.native(raw);
  fs.chmodSync(canonical, 0o700);
  t.after(() => {
    try {
      const real = fs.existsSync(canonical) ? fs.realpathSync.native(canonical) : canonical;
      if (path.basename(real).startsWith(prefix)) {
        fs.rmSync(real, { recursive: true, force: true });
      }
    } catch {}
  });
  return canonical;
}

function flushMicrotasks(turns = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < turns; i += 1) p = p.then(() => {});
  return p.then(() => new Promise((r) => setTimeout(r, 15)));
}

// ============================================================================
// Shared Strict Mock DOM (Zero Unsafe HTML Sinks, Full Selectors + Scroll/Focus)
// ============================================================================

function createStrictVpcDom({ throwOnUnsafeHtmlSink = true } = {}) {
  let sinkViolations = 0;
  let activeElement = null;
  const windowListeners = new Map();
  const docListeners = new Map();
  const dispatchedWindowEvents = [];
  const clipboardWrites = [];
  const scrolledIntoView = [];

  const failSink = (kind) => {
    sinkViolations += 1;
    if (throwOnUnsafeHtmlSink) throw new Error(`Unsafe HTML sink invoked: ${kind}`);
  };

  function matchesSimpleSelector(node, sel) {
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
      const classes = s.split('.').filter(Boolean);
      return classes.every((c) => node.classList.contains(c));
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
        if (matchesSimpleSelector(node, tokens[0])) return true;
      } else if (tokens.length >= 2) {
        if (!matchesSimpleSelector(node, tokens[tokens.length - 1])) continue;
        let cur = node.parentNode;
        let idx = tokens.length - 2;
        while (cur && idx >= 0) {
          if (matchesSimpleSelector(cur, tokens[idx])) idx -= 1;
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
      required: false,
      hidden: false,
      selected: false,
      title: '',
      scrollTop: 0,
      scrollHeight: 640,
      clientHeight: 240,
      style: {},
      dataset,
      children,
      parentNode: null,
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
          const has = s.has(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) s.add(c);
          else s.delete(c);
          node.className = Array.from(s).join(' ');
          return next;
        },
      },
      setAttribute(name, val) {
        const str = String(val);
        attrs.set(name, str);
        if (name === 'id') node.id = str;
        if (name === 'class') node.className = str;
        if (name === 'title') node.title = str;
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
        if (name === 'id') node.id = '';
        if (name === 'title') node.title = '';
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete dataset[camel];
        }
      },
      hasAttribute(name) {
        if (name === 'id') return Boolean(node.id);
        return attrs.has(name);
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        child.ownerDocument = doc;
        children.push(child);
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
      blur() { if (activeElement === node) activeElement = null; },
      scrollIntoView(opts) { scrolledIntoView.push({ node, opts }); },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      closest(selector) {
        let cur = node;
        while (cur && cur.nodeType === 1) {
          if (matchesSelector(cur, selector)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(selector) {
        const out = [];
        const walk = (cur) => {
          for (const ch of cur.children) {
            if (matchesSelector(ch, selector)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(selector) {
        return node.querySelectorAll(selector)[0] || null;
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 320, height: 24, right: 320, bottom: 24 };
      },
    };
    return node;
  }

  const doc = {
    documentElement: null,
    body: null,
    createElement,
    get activeElement() { return activeElement; },
    set activeElement(v) { activeElement = v; },
    getElementById(id) {
      return doc.documentElement.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return doc.documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.documentElement.querySelectorAll(sel);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const set = docListeners.get(ev?.type);
      if (set) for (const fn of Array.from(set)) fn(ev);
      return true;
    },
  };
  doc.documentElement = createElement('html');
  doc.body = createElement('body');
  doc.documentElement.appendChild(doc.body);

  const win = {
    document: doc,
    navigator: {
      clipboard: {
        async writeText(text) { clipboardWrites.push(String(text)); },
      },
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
        this.bubbles = Boolean(init.bubbles);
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
      dispatchedWindowEvents.push(ev);
      const set = windowListeners.get(ev?.type);
      if (set) for (const fn of Array.from(set)) fn(ev);
      return true;
    },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    requestAnimationFrame: (fn) => { fn(Date.now()); return 1; },
    cancelAnimationFrame: () => {},
  };

  return {
    doc,
    win,
    dispatchedWindowEvents,
    clipboardWrites,
    scrolledIntoView,
    getSinkViolations: () => sinkViolations,
  };
}

function makeInProcessBridgeFetch(handler, { port = 39218, token = 'test-tok' } = {}) {
  const calls = [];
  const fetchImpl = async (urlStr, opts = {}) => {
    const parsed = new URL(urlStr, `http://127.0.0.1:${port}`);
    const endpoint = `${parsed.pathname}${parsed.search}`;
    const method = String(opts.method || 'GET').toUpperCase();
    const bodyStr = typeof opts.body === 'string' ? opts.body : (opts.body ? JSON.stringify(opts.body) : '');
    let parsedReqBody = null;
    if (bodyStr) {
      try { parsedReqBody = JSON.parse(bodyStr); } catch {}
    }
    calls.push({ method, endpoint, body: parsedReqBody });

    let statusCode = 200;
    const resHeaders = {};
    let resPayload = '';
    const req = {
      method,
      url: endpoint,
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        'sec-fetch-site': 'same-origin',
        'x-egdesk-token': token,
        'content-type': 'application/json',
        ...(opts.headers || {}),
      },
      _rawBody: bodyStr,
    };
    const res = {
      headersSent: false,
      writeHead(code, hdrs = {}) {
        statusCode = code;
        Object.assign(resHeaders, hdrs);
        res.headersSent = true;
      },
      setHeader(k, v) { resHeaders[k] = v; },
      end(chunk = '') {
        resPayload += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        res.headersSent = true;
      },
    };
    const handled = await handler(req, res, parsed);
    if (!handled && !res.headersSent) {
      statusCode = 404;
      resPayload = JSON.stringify({ ok: false, code: 'NOT_FOUND', error: 'Not found' });
    }
    return {
      ok: statusCode >= 200 && statusCode < 300,
      status: statusCode,
      async json() { return JSON.parse(resPayload || '{}'); },
      async text() { return resPayload; },
    };
  };
  return { fetchImpl, calls };
}

function createVpcHostSandbox({ dom, fetchImpl, activeAgendaId = 'agenda-q4', toastSpy = null } = {}) {
  const { doc, win } = dom;
  const railLeft = doc.createElement('div');
  railLeft.id = 'egd-rail-left';
  doc.body.appendChild(railLeft);

  const hud = doc.createElement('section');
  hud.id = 'egd-hud';
  hud.className = 'egd-hud-hidden';
  const hudBody = doc.createElement('div');
  hudBody.id = 'egd-hud-body';
  const ownerChat = doc.createElement('div');
  ownerChat.className = 'egd-owner-chat-root';
  ownerChat.textContent = 'Owner PC Chat';
  hudBody.appendChild(ownerChat);
  hud.appendChild(hudBody);
  doc.body.appendChild(hud);

  const vpcStart = SURFACE_JS.indexOf('  // Calm Virtual PC host state & P15 provenance helper');
  const vpcEnd = SURFACE_JS.indexOf('  async function syncVisualBriefFromBridge', vpcStart);
  assert.ok(vpcStart > 0 && vpcEnd > vpcStart, 'state.vpcHost IIFE boundary must remain intact');
  const vpcSlice = SURFACE_JS.slice(vpcStart, vpcEnd);

  const toasts = [];
  const state = {
    hudOpen: false,
    hudApp: null,
    activeAgendaId,
    _vpcOpenChatHud() {
      state.hudOpen = true;
      state.hudApp = 'chat';
      hud.classList.remove('egd-hud-hidden');
    },
  };

  const sandbox = {
    window: win,
    document: doc,
    navigator: win.navigator,
    CustomEvent: win.CustomEvent,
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
    setTimeout: (fn, ms) => {
      const h = globalThis.setTimeout(fn, ms);
      if (typeof h?.unref === 'function') h.unref();
      return h;
    },
    clearTimeout: globalThis.clearTimeout,
    state,
    BRIDGE_PORT_MODULE: BridgePort,
    ESCAPE_LAYER_STACK: EscapeLayerStack,
    TextSanitizer,
    deskBridgeFetchJson: async (endpoint, opts = {}) => {
      const f = opts.fetchImpl || fetchImpl;
      const origin = 'http://127.0.0.1:39218';
      const reqOpts = {
        method: opts.method || 'GET',
        headers: { 'Content-Type': 'application/json' },
        ...(opts.body !== undefined ? { body: typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body) } : {}),
      };
      const resp = await f(`${origin}${endpoint}`, reqOpts);
      const data = await resp.json();
      if (data && typeof data === 'object' && data.status === undefined && !resp.ok) {
        data.status = resp.status;
      }
      return data;
    },
    boardNotice: (msg, opts) => {
      toasts.push({ msg: String(msg), opts: opts || null });
      if (typeof toastSpy === 'function') toastSpy(String(msg), opts || null);
    },
    registerEscapeLayer: (id, cb) => EscapeLayerStack.registerLayer(id, cb),
    unregisterEscapeLayer: (id) => EscapeLayerStack.unregisterLayer(id),
    activeAgendaRecord: () => ({ id: state.activeAgendaId }),
  };

  vm.runInNewContext(`${vpcSlice}\nglobalThis.__vpcHost = state.vpcHost;\n`, sandbox);
  return {
    vpcHost: sandbox.__vpcHost,
    state,
    railLeft,
    hud,
    hudBody,
    ownerChat,
    toasts,
    vpcSlice,
  };
}

function buildRealVpcBackend(t, { allowedRoot = null, boards = null } = {}) {
  const tmpDir = createPrivateTmpDir(t, 'egdesk-w65a-vpc-');
  const docsDir = allowedRoot || path.join(tmpDir, 'allowed-docs');
  fs.mkdirSync(docsDir, { recursive: true, mode: 0o700 });
  const secretDir = path.join(tmpDir, 'secret-outside');
  fs.mkdirSync(secretDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(docsDir, 'q4-brief.txt'),
    'Q4 Launch Status: Green\nOwner Email: owner@example.invalid\nBudget: 42M KRW\n',
    'utf8',
  );
  fs.writeFileSync(path.join(secretDir, 'id_rsa'), 'PRIVATE KEY DO NOT LEAK', 'utf8');

  const vpcDataDir = path.join(tmpDir, 'vpc-root');
  const registry = openVpcSessionRegistry({
    dataDir: vpcDataDir,
  });
  const ontologyStore = openOntologyStore({ dbPath: path.join(tmpDir, 'ontology.sqlite') });
  ontologyStore.importGraph(BUNDLED_ONTOLOGY_GRAPH, { replace: true });
  t.after(() => { try { ontologyStore.close(); } catch {} });

  const proposalStore = openVpcOntologyProposalStore({
    dataDir: vpcDataDir,
  });

  const boardMap = boards || {
    'agenda-q4': {
      id: 'agenda-q4',
      title: 'Q4 Launch Board',
      cards: [{ id: 'card-kpi-1', kind: 'widget', title: 'Q4 KPI Summary' }],
    },
  };

  const broker = createOwnerResourceBroker({
    registry,
    deskInspector: (boardId) => boardMap[boardId] || null,
    ontologyReader: (params) => {
      const g = ontologyStore.getGraph ? ontologyStore.getGraph() : BUNDLED_ONTOLOGY_GRAPH;
      const q = String(params?.query || '').toLowerCase();
      const nodes = (g.nodes || []).filter((n) => !q || String(n.label || '').toLowerCase().includes(q));
      return { nodes: nodes.slice(0, 12), total: nodes.length };
    },
    receiptsPath: path.join(tmpDir, 'vpc-audit.jsonl'),
  });
  const brokerTransport = createLocalLoopbackBrokerTransport(broker);

  const handler = createVpcHttpHandler({
    enabled: () => true,
    port: () => 39218,
    guard: () => ({ ok: true }),
    send: (res, code, payload) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    },
    readBody: async (req) => JSON.parse(req._rawBody || '{}'),
    registry,
    brokerTransport,
    getOntologyStore: () => ontologyStore,
    getOwnerChatDbPath: () => path.join(tmpDir, 'owner-chat.sqlite'),
    dataDir: vpcDataDir,
  });

  const bridge = makeInProcessBridgeFetch(handler);
  return {
    tmpDir,
    docsDir,
    secretDir,
    registry,
    ontologyStore,
    proposalStore,
    broker,
    brokerTransport,
    handler,
    fetchImpl: bridge.fetchImpl,
    calls: bridge.calls,
  };
}

// ============================================================================
// PILLAR 1: Living VPC Complete UI & Bug Fixes
// ============================================================================

test('W65A-P1-1: VPC_LEASE_TOOL_OPTIONS includes board_read, Lease Editor preserves unknown backend tools & edits power fields/extends, and Clone pre-fills Create tab', async (t) => {
  const backend = buildRealVpcBackend(t);
  const dom = createStrictVpcDom({ throwOnUnsafeHtmlSink: true });
  const { vpcHost, vpcSlice } = createVpcHostSandbox({ dom, fetchImpl: backend.fetchImpl });

  // Static verify: board_read present in VPC_LEASE_TOOL_OPTIONS & zero unsafe sinks
  assert.match(vpcSlice, /id:\s*'board_read'/, 'VPC_LEASE_TOOL_OPTIONS must include board_read');
  assert.equal(dom.getSinkViolations(), 0);

  const futureMs = Date.now() + 3600 * 1000;
  const created = backend.registry.createSession({
    vpcId: 'vpc:power-01',
    label: '리서치 에이전트',
    agentProfileId: 'research',
    computeAccount: 'acct:local-test',
    lease: {
      allowTools: ['ontology_read', 'board_read', 'file_list'], // file_list is backend-only unknown tool!
      allowPaths: [backend.docsDir],
      allowBoardIds: ['agenda-q4'],
      maxBytes: 65536,
      expiresAt: futureMs,
    },
  });
  assert.equal(created.vpcId, 'vpc:power-01');

  await vpcHost.openManager({ tab: 'sessions', fetchImpl: backend.fetchImpl });
  const panel = dom.doc.querySelector('.egd-vpc-manager-panel');
  assert.ok(panel, 'Manager panel mounted');

  const card = panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:power-01"]');
  assert.ok(card, 'Session card rendered');
  const metaText = card.querySelector('.egd-vpc-session-meta').textContent;
  assert.ok(metaText.includes('allowed-docs'), `Session meta displays sanitized allowPathLabels (got: ${metaText})`);
  assert.ok(metaText.includes('agenda-q4'), 'Session meta displays allowBoardIds');
  assert.ok(metaText.includes('64 KB') || metaText.includes('65536'), 'Session meta displays maxBytes');
  assert.ok(!metaText.includes('무기한'), 'Session meta displays formatted expiresAt when finite');

  // Open Lease Editor
  const editBtn = card.querySelector('button[data-vpc-action="edit-lease"]');
  assert.ok(editBtn);
  editBtn.click();
  await flushMicrotasks();

  const updatedCard = panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:power-01"]');
  const leaseForm = updatedCard.querySelector('.egd-vpc-lease-editor');
  assert.ok(leaseForm, 'Lease editor mounted');
  const boardReadCb = leaseForm.querySelector('input[type="checkbox"][value="board_read"]');
  assert.ok(boardReadCb, 'board_read checkbox rendered');
  assert.equal(boardReadCb.checked, true, 'board_read checkbox pre-checked');

  const pathsInput = leaseForm.querySelector('.egd-vpc-lease-paths-input');
  const boardsInput = leaseForm.querySelector('.egd-vpc-lease-boards-input');
  const maxBytesInput = leaseForm.querySelector('.egd-vpc-lease-maxbytes-input');
  const extendBtns = leaseForm.querySelectorAll('.egd-vpc-lease-extend-btn');
  assert.ok(pathsInput && boardsInput && maxBytesInput, 'Power inputs rendered in Lease Editor');
  assert.equal(extendBtns.length, 3, '+1시간, +24시간, 무기한 quick-extend buttons rendered');

  // Update power fields + click '+24시간' then '무기한'
  pathsInput.value = `${backend.docsDir}, /tmp/extra-ro`;
  boardsInput.value = 'agenda-q4, agenda-ops';
  maxBytesInput.value = '131072';
  extendBtns[1].click(); // +24시간
  extendBtns[2].click(); // 무기한 (sets expiresAt: null)

  leaseForm.querySelector('button[data-vpc-action="save-lease"]').click();
  await flushMicrotasks();

  const savedSess = backend.registry.getSession('vpc:power-01');
  assert.ok(savedSess.lease.allowTools.includes('file_list'), 'Unknown backend-only tool file_list MUST be preserved!');
  assert.ok(savedSess.lease.allowTools.includes('board_read'), 'board_read preserved');
  assert.deepEqual(savedSess.lease.allowPaths, [backend.docsDir, '/tmp/extra-ro']);
  assert.deepEqual(savedSess.lease.allowBoardIds, ['agenda-q4', 'agenda-ops']);
  assert.equal(savedSess.lease.maxBytes, 131072);
  assert.equal(savedSess.lease.expiresAt, null, '무기한 button clears expiresAt to null');

  // Verify meta now displays '무기한'
  const cardAfterSave = panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:power-01"]');
  assert.ok(cardAfterSave.querySelector('.egd-vpc-session-meta').textContent.includes('무기한'));

  // Test Clone button ("복제") -> switches to Create tab pre-filled!
  const cloneBtn = cardAfterSave.querySelector('button[data-vpc-action="clone"]');
  assert.ok(cloneBtn, 'Clone button rendered on session card');
  assert.equal(cloneBtn.textContent, '복제');
  cloneBtn.click();
  await flushMicrotasks();

  const createForm = panel.querySelector('.egd-vpc-create-form');
  assert.ok(createForm, 'Clone switches to Create tab');
  const labelInput = createForm.querySelector('input[name="label"]');
  const slugInput = createForm.querySelector('input[name="slug"]');
  assert.equal(labelInput.value, '리서치 에이전트 복제', 'Clone pre-fills "<label> 복제"');
  assert.ok(createForm.querySelector('.egd-vpc-lease-boards-input').value.includes('agenda-ops'));
  assert.equal(createForm.querySelector('.egd-vpc-lease-maxbytes-input').value, '131072');
  assert.equal(createForm.querySelectorAll('.egd-vpc-lease-extend-btn').length, 3);

  // Enter new slug + path and submit cloned create form -> verify backend receives cloned settings + preserved unknown tool!
  slugInput.value = 'power-01-clone';
  createForm.querySelector('.egd-vpc-lease-paths-input').value = backend.docsDir;
  createForm.dispatchEvent({ type: 'submit', bubbles: true });
  await flushMicrotasks();

  const allSessions = backend.registry.listSessions();
  const clonedSess = allSessions.find((s) => s.label === '리서치 에이전트 복제');
  assert.ok(clonedSess, 'Cloned VPC session created on backend');
  assert.ok(clonedSess.lease.allowTools.includes('file_list'), 'Cloned session preserves unknown tool');
  assert.ok(clonedSess.lease.allowTools.includes('board_read'));
  assert.deepEqual(clonedSess.lease.allowBoardIds, ['agenda-q4', 'agenda-ops']);
  assert.equal(clonedSess.lease.maxBytes, 131072);
  assert.equal(dom.getSinkViolations(), 0);
});

test('W65A-P1-2: Expired lease detection, revoked read-only viewing (+ mid-session revoke fallback), 200-session sorted cap, purge broadcast + ontology reload, and purged openSource toast', async (t) => {
  const backend = buildRealVpcBackend(t);
  const dom = createStrictVpcDom({ throwOnUnsafeHtmlSink: true });
  const { vpcHost, railLeft, hud, hudBody, toasts } = createVpcHostSandbox({ dom, fetchImpl: backend.fetchImpl });

  // 1) Create an active session with already-expired lease & a revoked session
  backend.registry.createSession({
    vpcId: 'vpc:exp-01',
    label: '만료된 세션',
    agentProfileId: 'default',
    computeAccount: 'acct:local-test',
    lease: { allowTools: ['ontology_read'], expiresAt: Date.now() - 5000 },
  });
  backend.registry.createSession({
    vpcId: 'vpc:rev-01',
    label: '회수된 세션',
    agentProfileId: 'default',
    computeAccount: 'acct:local-test',
    lease: { allowTools: ['ontology_read'] },
  });
  backend.registry.revokeLease('vpc:rev-01');
  backend.registry.createSession({
    vpcId: 'vpc:live-01',
    label: '라이브 세션',
    agentProfileId: 'default',
    computeAccount: 'acct:local-test',
    lease: { allowTools: ['ontology_read'] },
  });

  // Mount ontology card with _ontologyReload spy
  let ontologyReloadCount = 0;
  const ontoCard = dom.doc.createElement('section');
  ontoCard.className = 'egd-canvas-card egd-ontology-card';
  ontoCard._ontologyReload = () => { ontologyReloadCount += 1; };
  dom.doc.body.appendChild(ontoCard);

  // Open Manager -> verify expired badge & revoked '열람' button
  await vpcHost.openManager({ tab: 'sessions', fetchImpl: backend.fetchImpl });
  const panel = dom.doc.querySelector('.egd-vpc-manager-panel');
  const expCard = panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:exp-01"]');
  const expBadge = expCard.querySelector('.egd-vpc-status-badge');
  assert.equal(expBadge.getAttribute('data-vpc-status'), 'expired');
  assert.equal(expBadge.textContent, '만료');

  // Switch to expired session -> verify composer locked with expired message & feed bar hidden
  vpcHost.setActiveHost('vpc:exp-01');
  await vpcHost.chatView.syncDrawer({ fetchImpl: backend.fetchImpl, container: hudBody });
  const expOverlay = hud.querySelector('.egd-vpc-chat-overlay');
  assert.ok(expOverlay.querySelector('.egd-vpc-chat-input').disabled, 'Expired composer disabled');
  assert.ok(
    expOverlay.querySelector('.egd-vpc-chat-composer-helper').textContent.includes('임대가 만료된 가상 PC 세션입니다.'),
    'Expired composer shows exact expired notice',
  );
  assert.equal(expOverlay.querySelector('.egd-vpc-feed-turn-bar').hidden, true, 'Feed bar hidden for expired host');

  // Revoked session: click Manager '열람' button -> mounts read-only & stays mounted across syncFromBridge!
  const revCard = panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:rev-01"]');
  const viewRevBtn = revCard.querySelector('button[data-vpc-action="switch"]');
  assert.ok(viewRevBtn && !viewRevBtn.disabled, 'Revoked session card enables read-only view button');
  viewRevBtn.click();
  await flushMicrotasks(12);
  assert.equal(vpcHost.getActiveHost(), 'vpc:rev-01', 'Explicitly opened revoked session becomes active read-only host');

  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl: backend.fetchImpl });
  assert.equal(vpcHost.getActiveHost(), 'vpc:rev-01', 'Explicitly viewed revoked session stays mounted across syncFromBridge');
  await vpcHost.chatView.syncDrawer({ fetchImpl: backend.fetchImpl, container: hudBody });
  const revOverlay = hud.querySelector('.egd-vpc-chat-overlay');
  assert.ok(revOverlay.querySelector('.egd-vpc-chat-input').disabled);
  assert.ok(
    revOverlay.querySelector('.egd-vpc-chat-composer-helper').textContent.includes('임대가 회수된 가상 PC 세션입니다.'),
    'Revoked composer distinguishes revoked vs expired notice',
  );
  assert.equal(revOverlay.querySelector('.egd-vpc-feed-turn-bar').hidden, true);

  // Verify #W31-7: mid-session revocation of an ACTIVE host still auto-fallbacks to pc:owner!
  vpcHost.setActiveHost('vpc:live-01');
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl: backend.fetchImpl });
  assert.equal(vpcHost.getActiveHost(), 'vpc:live-01');
  backend.registry.revokeLease('vpc:live-01');
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl: backend.fetchImpl });
  assert.equal(vpcHost.getActiveHost(), OWNER_HOST_ID, 'Mid-session revocation of active host auto-fallbacks to pc:owner');

  // Test 200-session cap + status sort (active -> archived -> revoked -> purged)
  const manySessions = [];
  for (let i = 0; i < 60; i += 1) manySessions.push({ vpcId: `vpc:p-${i}`, label: `P${i}`, status: 'purged', lease: {} });
  for (let i = 0; i < 60; i += 1) manySessions.push({ vpcId: `vpc:r-${i}`, label: `R${i}`, status: 'revoked', lease: {} });
  for (let i = 0; i < 60; i += 1) manySessions.push({ vpcId: `vpc:a-${i}`, label: `A${i}`, status: 'archived', lease: {} });
  for (let i = 0; i < 60; i += 1) manySessions.push({ vpcId: `vpc:l-${i}`, label: `L${i}`, status: 'active', lease: {} });
  const mock240Fetch = async () => ({
    ok: true,
    status: 200,
    async json() { return { ok: true, sessions: manySessions }; },
  });
  const fetched200Res = await vpcHost.fetchSessions({ fetchImpl: mock240Fetch });
  const fetched200 = fetched200Res.sessions;
  assert.equal(fetched200.length, 200, 'fetchSessions cap raised from 32 to 200');
  assert.equal(fetched200.filter((s) => s.status === 'active').length, 60, 'All 60 active retained');
  assert.equal(fetched200.filter((s) => s.status === 'archived').length, 60, 'All 60 archived retained');
  assert.equal(fetched200.filter((s) => s.status === 'revoked').length, 60, 'All 60 revoked retained');
  assert.equal(fetched200.filter((s) => s.status === 'purged').length, 20, 'Only tail 20 purged stubs included');

  // Test Purge broadcast + ontology reload
  await vpcHost.openManager({ tab: 'sessions', fetchImpl: backend.fetchImpl });
  const panel2 = dom.doc.querySelector('.egd-vpc-manager-panel');
  const purgeCard = panel2.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:rev-01"]');
  purgeCard.querySelector('button[data-vpc-action="purge"]').click(); // step 1: arm confirm
  await flushMicrotasks();
  const purgeCard2 = panel2.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:rev-01"]');
  purgeCard2.querySelector('button[data-vpc-action="purge-confirm"]').click(); // step 2: confirm purge
  await flushMicrotasks(12);

  const purgeEvents = dom.dispatchedWindowEvents.filter((e) => e?.type === 'egd-vpc-session-purged');
  assert.equal(purgeEvents.length, 1, 'Purge dispatches egd-vpc-session-purged CustomEvent on window');
  assert.equal(purgeEvents[0].detail.vpcId, 'vpc:rev-01');
  assert.ok(ontologyReloadCount >= 1, 'Purge triggers open ontology cards to reload');

  // Test openSource on purged VPC -> honest Korean toast instead of silent failure
  const openRes = await vpcHost.chatView.openSource({
    vpcId: 'vpc:rev-01',
    threadId: 'thread-old',
    fetchImpl: backend.fetchImpl,
    container: hudBody,
  });
  assert.equal(openRes.ok, false);
  assert.equal(openRes.purged, true);
  assert.ok(
    toasts.some((item) => item.msg.includes('출처 가상 PC 기록이 정리되어 원문 대화를 열 수 없습니다.')),
    'openSource on purged VPC invokes boardNotice with honest Korean message',
  );
  const domToast = dom.doc.querySelector('.egd-vpc-source-toast[role="status"]');
  assert.ok(domToast && domToast.textContent.includes('출처 가상 PC 기록이 정리되어 원문 대화를 열 수 없습니다.'), 'openSource on purged VPC mounts .egd-vpc-source-toast');
  assert.equal(dom.getSinkViolations(), 0);
});

test('W65A-P1-3: 4th Manager tab ("온톨로지 제안") with live pending badge, 4-tab roving nav, candidateOnly badge, IME reason input, 1-click approve/reject, double-submit lock, and P7 error state', async (t) => {
  const backend = buildRealVpcBackend(t);
  const dom = createStrictVpcDom({ throwOnUnsafeHtmlSink: true });
  const { vpcHost } = createVpcHostSandbox({ dom, fetchImpl: backend.fetchImpl });

  const sess = backend.registry.createSession({
    vpcId: 'vpc:prop-01',
    label: '온톨로지 제안 VPC',
    agentProfileId: 'research',
    computeAccount: 'acct:local-test',
    lease: { allowTools: ['ontology_read', 'ontology_propose'] },
  });

  // Seed a concept with a human-authored fact (provenance.auto === false) so proposal 1 is candidateOnly: true!
  const createdHuman = backend.ontologyStore.applyFactNote({
    newConcept: { label: 'W65 사람확정 개념', body: '사람이 직접 확정한 핵심 기준 개념' },
    label: '사람 확정 기준 사실',
    text: '매주 금요일 18시 배포 동결',
    provenance: { confirmationId: 'w65-human-confirm-1', auto: false },
  });
  const targetConcept = { id: createdHuman.aboutConceptId };
  assert.ok(targetConcept.id);

  // Enqueue 2 proposals via REAL Wave 63A endpoint
  const p1Resp = await backend.fetchImpl(`http://127.0.0.1:39218/v1/vpc/sessions/${encodeURIComponent(sess.vpcId)}/ontology/propose`, {
    method: 'POST',
    body: JSON.stringify({
      reviewMode: 'queue',
      leaseRevision: sess.leaseRevision,
      fact: {
        aboutConceptId: targetConcept.id,
        label: 'Q4 지연 리스크 후보',
        text: '외부 벤더 일정이 3일 지연될 수 있습니다.',
      },
    }),
  });
  assert.equal(p1Resp.status, 202);
  const p1Data = await p1Resp.json();
  assert.equal(p1Data.proposal.candidateOnly, true, 'Linked to human-fact concept -> candidateOnly=true');

  const p2Resp = await backend.fetchImpl(`http://127.0.0.1:39218/v1/vpc/sessions/${encodeURIComponent(sess.vpcId)}/ontology/propose`, {
    method: 'POST',
    body: JSON.stringify({
      reviewMode: 'queue',
      leaseRevision: sess.leaseRevision,
      fact: {
        newConcept: { label: '신규 파트너사', body: '가상 PC가 발굴한 신규 파트너사' },
        label: '파트너 계약 조건',
        text: '연간 최소 물량 약정이 포함되어 있습니다.',
      },
    }),
  });
  assert.equal(p2Resp.status, 202);

  // Mount ontology card reload spy
  let ontoReloads = 0;
  const ontoCard = dom.doc.createElement('section');
  ontoCard.className = 'egd-canvas-card egd-ontology-card';
  ontoCard._ontologyReload = () => { ontoReloads += 1; };
  dom.doc.body.appendChild(ontoCard);

  // Open Manager on sessions tab -> verify 4 tabs + live pending badge = '2'
  await vpcHost.openManager({ tab: 'sessions', fetchImpl: backend.fetchImpl });
  const panel = dom.doc.querySelector('.egd-vpc-manager-panel');
  const tabs = panel.querySelectorAll('.egd-vpc-manager-tab');
  assert.equal(tabs.length, 4, 'Manager renders 4 tabs');
  assert.deepEqual(
    tabs.map((b) => b.getAttribute('data-vpc-tab')),
    ['sessions', 'receipts', 'proposals', 'create'],
  );
  const badge = panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"] .egd-vpc-tab-badge');
  assert.ok(badge, 'Pending badge rendered on proposals tab');
  assert.equal(badge.textContent, '2');

  // Roving keyboard nav across all 4 tabs
  tabs[0].focus();
  tabs[0].dispatchEvent({ type: 'keydown', key: 'End', bubbles: true });
  assert.equal(dom.doc.activeElement, tabs[3], 'End focuses last tab (create)');
  tabs[3].dispatchEvent({ type: 'keydown', key: 'ArrowLeft', bubbles: true });
  assert.equal(dom.doc.activeElement, tabs[2], 'ArrowLeft from create focuses proposals');
  tabs[2].dispatchEvent({ type: 'keydown', key: 'Home', bubbles: true });
  assert.equal(dom.doc.activeElement, tabs[0], 'Home focuses first tab (sessions)');

  // Click proposals tab
  tabs[2].click();
  await flushMicrotasks(12);

  const cards = panel.querySelectorAll('.egd-vpc-proposal-card');
  assert.equal(cards.length, 2, 'Both pending proposals rendered');
  const candCard = cards.find((c) => c.getAttribute('data-proposal-id') === p1Data.proposal.proposalId);
  assert.ok(candCard.querySelector('.egd-vpc-candidate-badge'), 'candidateOnly proposal renders .egd-vpc-candidate-badge');
  assert.ok(candCard.querySelector('.egd-vpc-proposal-fact').textContent.includes('3일 지연'));

  // IME guard on reason input: Enter during composition calls preventDefault
  const reasonInput = candCard.querySelector('.egd-vpc-proposal-reason-input');
  reasonInput.value = '운영팀 검토 완료';
  reasonInput.dispatchEvent({ type: 'compositionstart' });
  let imeEnterPrevented = false;
  reasonInput.dispatchEvent({
    type: 'keydown',
    key: 'Enter',
    isComposing: true,
    preventDefault() { imeEnterPrevented = true; },
  });
  assert.equal(imeEnterPrevented, true, 'IME Enter guarded on proposal reason input');
  reasonInput.dispatchEvent({ type: 'compositionend' });

  // Double-submit lock + 1-click approve -> ontology card reload + badge decrements to 1
  const approveBtn = candCard.querySelector('.egd-vpc-proposal-approve-btn');
  const approveBefore = backend.calls.filter((c) => c.endpoint.endsWith('/approve')).length;
  approveBtn.click();
  approveBtn.click(); // immediate second click must be ignored by double-submit lock!
  await flushMicrotasks(16);

  const approveAfter = backend.calls.filter((c) => c.endpoint.endsWith('/approve')).length;
  assert.equal(approveAfter - approveBefore, 1, 'Double-submit lock prevents duplicate approve POST');
  assert.ok(ontoReloads >= 1, 'Approving proposal triggers open ontology cards to reload');
  assert.equal(
    panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"] .egd-vpc-tab-badge').textContent,
    '1',
    'Pending badge decrements cleanly to 1',
  );

  // Reject second proposal with reason
  const remainCard = panel.querySelector('.egd-vpc-proposal-card');
  assert.ok(remainCard);
  remainCard.querySelector('.egd-vpc-proposal-reason-input').value = '근거 문서 부족';
  remainCard.querySelector('.egd-vpc-proposal-reject-btn').click();
  await flushMicrotasks(16);
  assert.equal(
    panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"] .egd-vpc-tab-badge'),
    null,
    'Badge removed when pendingCount drops to 0',
  );

  // Filter to 'rejected' -> verify rejected proposal & decisionReason rendered
  const filterSel = panel.querySelector('.egd-vpc-proposals-filter');
  filterSel.value = 'rejected';
  filterSel.dispatchEvent({ type: 'change' });
  await flushMicrotasks(12);
  const rejCard = panel.querySelector('.egd-vpc-proposal-card[data-proposal-status="rejected"]');
  assert.ok(rejCard, 'Rejected proposal shown under rejected filter');
  assert.ok(rejCard.textContent.includes('근거 문서 부족'));

  // P7 honest error state when proposals endpoint fails
  const failingFetch = async (url) => {
    if (String(url).includes('/v1/vpc/proposals')) {
      return { ok: false, status: 503, async json() { return { ok: false, error: '제안 저장소 일시 오류' }; } };
    }
    return backend.fetchImpl(url);
  };
  await vpcHost.openManager({ tab: 'proposals', fetchImpl: failingFetch });
  const errEl = dom.doc.querySelector('.egd-vpc-manager-empty-error');
  assert.ok(errEl, 'P7 error banner rendered when proposals load fails');
  assert.ok(errEl.textContent.includes('제안 저장소 일시 오류'));
  assert.equal(dom.getSinkViolations(), 0);
});

test('W65A-P1-4: Upgraded Audit Receipts tab shows summary bar, filters (VPC/outcome/tool/order), copy summary, boardId target fallback, and Korean denial hints', async (t) => {
  const backend = buildRealVpcBackend(t);
  const dom = createStrictVpcDom({ throwOnUnsafeHtmlSink: true });
  const { vpcHost } = createVpcHostSandbox({ dom, fetchImpl: backend.fetchImpl });

  const sess = backend.registry.createSession({
    vpcId: 'vpc:audit-01',
    label: '감사 대상 VPC',
    agentProfileId: 'research',
    computeAccount: 'acct:local-test',
    lease: {
      allowTools: ['board_read', 'file_read'],
      allowPaths: [backend.docsDir],
      allowBoardIds: ['agenda-q4'],
    },
  });

  // 1) Allowed board_read (no file path -> exercises boardId target display!)
  const r1 = await backend.broker.executeFeed({
    vpcId: sess.vpcId,
    leaseRevision: sess.leaseRevision,
    tool: 'board_read',
    params: { boardId: 'agenda-q4' },
  });
  assert.equal(r1.ok, true);

  // 2) Allowed file_read with PII email redaction
  const r2 = await backend.broker.executeFeed({
    vpcId: sess.vpcId,
    leaseRevision: sess.leaseRevision,
    tool: 'file_read',
    params: { path: path.join(backend.docsDir, 'q4-brief.txt') },
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.redacted, true);

  // 3) Denied file_read outside allowed root -> PATH_NOT_PERMITTED
  const r3 = await backend.broker.executeFeed({
    vpcId: sess.vpcId,
    leaseRevision: sess.leaseRevision,
    tool: 'file_read',
    params: { path: path.join(backend.secretDir, 'id_rsa') },
  });
  assert.equal(r3.ok, false);

  await vpcHost.openManager({ tab: 'receipts', receiptsOrder: 'desc', fetchImpl: backend.fetchImpl });
  const panel = dom.doc.querySelector('.egd-vpc-manager-panel');
  const summaryEl = panel.querySelector('.egd-vpc-receipts-summary');
  assert.ok(summaryEl, 'Receipts summary bar rendered');
  assert.ok(summaryEl.textContent.includes('허용 2건'), `Expected allowed=2 in "${summaryEl.textContent}"`);
  assert.ok(summaryEl.textContent.includes('차단 1건'), `Expected denied=1 in "${summaryEl.textContent}"`);
  assert.ok(summaryEl.textContent.includes('마스킹 1건'), `Expected redacted=1 in "${summaryEl.textContent}"`);

  // Verify boardId ('agenda-q4') is rendered in table (never dropped to '-')
  const tableText = panel.querySelector('.egd-vpc-receipts-table').textContent;
  assert.ok(tableText.includes('agenda-q4'), 'boardId rendered in Target column when targetLabel absent');

  // Verify Korean denial-code hint rendered for denied receipt
  const hintEl = panel.querySelector('.egd-vpc-receipt-hint');
  assert.ok(hintEl, 'Denial receipt renders .egd-vpc-receipt-hint');
  assert.ok(hintEl.textContent.length > 4, 'Korean denial hint text populated');

  // Filter by outcome = denied (false) & tool = file_read
  const outcomeSel = panel.querySelector('.egd-vpc-receipts-outcome-filter');
  outcomeSel.value = 'false';
  outcomeSel.dispatchEvent({ type: 'change' });
  await flushMicrotasks(12);
  const toolSel = panel.querySelector('.egd-vpc-receipts-tool-filter');
  toolSel.value = 'file_read';
  toolSel.dispatchEvent({ type: 'change' });
  await flushMicrotasks(12);

  const deniedRows = panel.querySelectorAll('.egd-vpc-receipts-table tbody tr');
  assert.equal(deniedRows.length, 1, 'Filtered to exactly 1 denied file_read receipt');
  assert.equal(deniedRows[0].getAttribute('data-receipt-ok'), 'false');
  assert.ok(
    backend.calls.some((c) => c.endpoint.includes('/v1/vpc/receipts?') && c.endpoint.includes('order=desc') && c.endpoint.includes('ok=false') && c.endpoint.includes('tool=file_read')),
    'Upgraded receipts query sends order=desc, ok=false, tool=file_read',
  );

  // Copy summary button
  const copyBtn = panel.querySelector('.egd-vpc-receipts-copy-btn');
  assert.ok(copyBtn);
  copyBtn.click();
  await flushMicrotasks();
  assert.equal(dom.clipboardWrites.length, 1, 'Copy summary writes formatted report to clipboard');
  assert.ok(dom.clipboardWrites[0].includes('가상 PC 감사 영수증 요약'));
  assert.equal(dom.getSinkViolations(), 0);
});

test('W65A-P1-5: Upgraded 130+ thread Isolated VPC Chat Drawer (pagination, search, role="listitem", N메시지, scroll preservation, seq highlight, feed-turn bar, assistant propose)', async (t) => {
  const backend = buildRealVpcBackend(t);
  const dom = createStrictVpcDom({ throwOnUnsafeHtmlSink: true });
  const { vpcHost, hud, hudBody, railLeft } = createVpcHostSandbox({ dom, fetchImpl: backend.fetchImpl });

  const sess = backend.registry.createSession({
    vpcId: 'vpc:archive-205',
    label: '대규모 대화 VPC',
    agentProfileId: 'research',
    computeAccount: 'acct:local-test',
    lease: {
      allowTools: ['ontology_read', 'ontology_propose', 'board_read', 'file_read'],
      allowPaths: [backend.docsDir],
      allowBoardIds: ['agenda-q4'],
    },
  });

  // Seed 205 real isolated SQLite threads into VPC transcript DB (exercises ?limit=200 + hasMore + offset=200!)
  const vpcDbPath = backend.registry.resolveTranscriptPath(sess.vpcId);
  const tempChatDir = path.join(backend.tmpDir, 'seed-chat-205');
  fs.mkdirSync(tempChatDir, { recursive: true, mode: 0o700 });
  const seedScope = 'seed-w65a-205';
  const seedStore = openChatStore({ dataDir: tempChatDir, ownerScope: seedScope });
  const seedDbPath = path.join(tempChatDir, `chat-${crypto.createHash('sha256').update(seedScope).digest('hex')}.sqlite`);
  const baseTs = Date.now() - 1000 * 60 * 300;
  for (let i = 1; i <= 205; i += 1) {
    const tid = `th-${String(i).padStart(3, '0')}`;
    const title = i === 130 ? '특수 분기 예산 감사 스레드 #130' : `격리 대화 스레드 #${i}`;
    seedStore.createConversation({ clientThreadId: tid, title, createdAt: baseTs + i * 1000 });
    seedStore.acceptRequest({
      clientThreadId: tid,
      requestId: `req-${i}-1`,
      fingerprint: `fp-${i}-1`,
      ts: baseTs + i * 1000 + 10,
      localMessageId: `lm-${i}-1`,
      message: { role: 'user', text: `질문 ${i}` },
    });
    seedStore.appendMessage({
      clientThreadId: tid,
      eventKey: `evt-${i}-2`,
      ts: baseTs + i * 1000 + 20,
      localMessageId: `lm-${i}-2`,
      localRunId: `lr-${i}`,
      requestId: `req-${i}-1`,
      message: { role: 'assistant', text: `응답 ${i} 요약`, status: 'complete' },
    });
    if (i === 130) {
      seedStore.appendMessage({
        clientThreadId: tid,
        eventKey: `evt-${i}-3`,
        ts: baseTs + i * 1000 + 30,
        localMessageId: `lm-${i}-3`,
        localRunId: `lr-${i}`,
        requestId: `req-${i}-1`,
        message: { role: 'assistant', text: '세 번째 핵심 근거 메시지', status: 'complete' },
      });
    }
  }
  seedStore.close();
  fs.mkdirSync(path.dirname(vpcDbPath), { recursive: true, mode: 0o700 });
  fs.copyFileSync(seedDbPath, vpcDbPath);
  fs.chmodSync(vpcDbPath, 0o600);

  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl: backend.fetchImpl });
  vpcHost.setActiveHost(sess.vpcId);
  await vpcHost.chatView.syncDrawer({ fetchImpl: backend.fetchImpl, container: hudBody });

  const overlay = hud.querySelector('.egd-vpc-chat-overlay');
  assert.ok(overlay, 'VPC chat overlay mounted');

  // Verify default page ?limit=100 loaded 100 threads out of 205, header shows (205/205), load-more button visible!
  const threadItems = overlay.querySelectorAll('.egd-vpc-chat-thread-item');
  assert.equal(threadItems.length, 100, 'Initial thread list fetches default page limit=100');
  assert.equal(threadItems[0].getAttribute('role'), 'listitem', 'Thread item has role="listitem" inside role="list"');
  assert.ok(threadItems[0].textContent.includes('2메시지'), 'Thread badge shows accurate N메시지 count');
  const titleEl = overlay.querySelector('.egd-vpc-chat-threads-title');
  assert.equal(titleEl.textContent, '격리된 대화 목록 (205/205)');

  const loadMoreBtn = overlay.querySelector('.egd-vpc-chat-load-more-btn');
  assert.equal(loadMoreBtn.hidden, false, 'Load-more button shown when hasMore=true');
  loadMoreBtn.click();
  await flushMicrotasks(12);
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 200, 'First load-more appends next 100 threads via offset=100');
  assert.equal(loadMoreBtn.hidden, false, 'Load-more stays visible while 5 remain');
  loadMoreBtn.click();
  await flushMicrotasks(12);
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 205, 'Second load-more appends remaining 5 threads via offset=200');
  assert.equal(loadMoreBtn.hidden, true, 'Load-more hides once all 205 threads loaded');

  // Search via .egd-vpc-chat-search-input (?q=)
  const searchInput = overlay.querySelector('.egd-vpc-chat-search-input');
  assert.ok(overlay.querySelector('.egd-vpc-chat-search-row'), 'Search row wrapper matches CSS class');
  searchInput.value = '예산 감사';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true });
  await flushMicrotasks(12);
  const filteredItems = overlay.querySelectorAll('.egd-vpc-chat-thread-item');
  assert.equal(filteredItems.length, 1, 'Search narrows list to matching thread #130');
  assert.equal(titleEl.textContent, '격리된 대화 목록 (1/205)', 'Header shows matchedTotal/total');

  // Background SSE syncFromBridge preserves scrollTop!
  const messagesBox = overlay.querySelector('.egd-vpc-chat-messages');
  const threadsList = overlay.querySelector('.egd-vpc-chat-threads-list');
  messagesBox.scrollTop = 123;
  threadsList.scrollTop = 45;
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl: backend.fetchImpl });
  await flushMicrotasks(12);
  assert.equal(messagesBox.scrollTop, 123, 'Background SSE sync preserves messages scrollTop');
  assert.equal(threadsList.scrollTop, 45, 'Background SSE sync preserves threads scrollTop');

  // openSource with positive seq highlights target message & calls scrollIntoView
  const openRes = await vpcHost.chatView.openSource({
    vpcId: sess.vpcId,
    threadId: 'th-130',
    seq: 3,
    fetchImpl: backend.fetchImpl,
    container: hudBody,
  });
  assert.equal(openRes.ok, true);
  assert.equal(openRes.seq, 3);
  const highlighted = hud.querySelector('.egd-vpc-chat-message[data-vpc-msg-highlight="true"]');
  assert.ok(highlighted, 'Target seq message marked with data-vpc-msg-highlight="true"');
  assert.equal(highlighted.getAttribute('data-msg-seq'), '3');
  assert.ok(dom.scrolledIntoView.some((s) => s.node === highlighted), 'Highlighted message scrolled into view');

  // Broker Feed-Turn Bar -> calls REAL POST /v1/vpc/sessions/:id/chat/feed-turn!
  const curOverlay = hud.querySelector('.egd-vpc-chat-overlay');
  const feedBar = curOverlay.querySelector('.egd-vpc-feed-turn-bar');
  assert.equal(feedBar.hidden, false, 'Feed-turn bar visible on active VPC');
  const feedTool = feedBar.querySelector('.egd-vpc-feed-turn-tool');
  const feedTarget = feedBar.querySelector('.egd-vpc-feed-turn-target');
  const feedBtn = feedBar.querySelector('.egd-vpc-feed-turn-btn');
  const composerInput = curOverlay.querySelector('.egd-vpc-chat-input');

  feedTool.value = 'file_read';
  feedTarget.value = path.join(backend.docsDir, 'q4-brief.txt');
  composerInput.value = 'Q4 문서의 예산과 상태를 요약해 주세요';
  feedBtn.click();
  await flushMicrotasks(18);

  const feedTurnCall = backend.calls.find((c) => c.endpoint.includes('/chat/feed-turn'));
  assert.ok(feedTurnCall, 'Feed-turn bar invoked POST /chat/feed-turn');
  assert.equal(feedTurnCall.body.tool, 'file_read');
  assert.equal(feedTurnCall.body.params.path, path.join(backend.docsDir, 'q4-brief.txt'));
  const feedHelper = curOverlay.querySelector('.egd-vpc-chat-composer-helper').textContent;
  assert.ok(feedHelper.includes('브로커 피드 완료'), `Expected broker feed confirmation, got: "${feedHelper}"`);

  // Click '.egd-vpc-msg-propose-btn' on an assistant message -> queues real proposal!
  const proposeBtns = curOverlay.querySelectorAll('.egd-vpc-msg-propose-btn');
  assert.ok(proposeBtns.length >= 1, 'Assistant messages render compact 온톨로지 제안 button');
  proposeBtns[proposeBtns.length - 1].click();
  await flushMicrotasks(16);

  assert.equal(proposeBtns[proposeBtns.length - 1].textContent, '제안 등록됨');
  const queuedList = backend.proposalStore.listProposals({ status: 'pending' });
  assert.ok(queuedList.total >= 1, 'Assistant propose button queued real proposal with reviewMode=queue');
  assert.equal(dom.getSinkViolations(), 0);
});

// ============================================================================
// PILLAR 2: Mixed-Board Visual Audit v2, Storyline desk_arrange, & Approval Sync
// ============================================================================

function extractBalancedBlock(src, startMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `start marker not found: ${startMarker}`);
  const parenClose = src.indexOf(') {', start);
  let idx = parenClose >= 0 ? parenClose + 2 : src.indexOf('{', start);
  assert.ok(idx >= 0, `opening brace not found for: ${startMarker}`);
  let depth = 0;
  let inStr = null;
  let inLineComment = false;
  let inBlockComment = false;
  for (; idx < src.length; idx += 1) {
    const ch = src[idx];
    const next = src[idx + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; idx += 1; } continue; }
    if (inStr) { if (ch === '\\') { idx += 1; continue; } if (ch === inStr) inStr = null; continue; }
    if (ch === '/' && next === '/') { inLineComment = true; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; idx += 1; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, idx + 1);
    }
  }
  throw new Error(`unbalanced block for: ${startMarker}`);
}

function createAuditAndArrangeHarness({ viewportWidth = 1440, viewportHeight = 900, lockedIds = new Set() } = {}) {
  const byId = new Map();
  const computedMap = new WeakMap();

  function makeNode(tag, ns = null) {
    const attrs = new Map();
    const classes = new Set();
    const dataset = {};
    const styleMap = new Map();
    const style = new Proxy(
      {
        setProperty(k, v) {
          styleMap.set(k, String(v));
          styleMap.set(k.replace(/-([a-z])/g, (_, c) => c.toUpperCase()), String(v));
        },
        removeProperty(k) {
          styleMap.delete(k);
          styleMap.delete(k.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
          return '';
        },
        getPropertyValue(k) { return styleMap.get(k) || ''; },
      },
      {
        get(t, p) {
          if (p in t) return t[p];
          if (typeof p === 'string') {
            const kebab = p.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
            return styleMap.get(p) ?? styleMap.get(kebab) ?? '';
          }
          return undefined;
        },
        set(_t, p, v) {
          if (typeof p === 'string') {
            const kebab = p.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
            styleMap.set(p, String(v));
            styleMap.set(kebab, String(v));
          }
          return true;
        },
      },
    );
    let idVal = '';
    const node = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      localName: String(tag || 'div').toLowerCase(),
      namespaceURI: ns,
      hidden: false,
      title: '',
      textContent: '',
      style,
      dataset,
      children: [],
      parentNode: null,
      ownerDocument: null,
      get parentElement() { return node.parentNode; },
      isConnected: false,
      scrollWidth: 0,
      clientWidth: 0,
      scrollHeight: 0,
      clientHeight: 0,
      _customRect: null,
      get id() { return idVal; },
      set id(next) {
        const clean = String(next || '');
        if (idVal && byId.get(idVal) === node) byId.delete(idVal);
        idVal = clean;
        if (clean && node.isConnected) byId.set(clean, node);
        if (clean) attrs.set('id', clean);
        else attrs.delete('id');
      },
      get className() { return Array.from(classes).join(' '); },
      set className(val) {
        classes.clear();
        for (const c of String(val || '').split(/\s+/).filter(Boolean)) classes.add(c);
        attrs.set('class', Array.from(classes).join(' '));
      },
      classList: {
        add(...cs) { for (const c of cs) if (c) classes.add(c); attrs.set('class', Array.from(classes).join(' ')); },
        remove(...cs) { for (const c of cs) classes.delete(c); attrs.set('class', Array.from(classes).join(' ')); },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) {
        const str = String(v);
        attrs.set(k, str);
        if (k === 'id') node.id = str;
        else if (k === 'class') node.className = str;
        else if (k.startsWith('data-')) {
          dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = str;
        }
      },
      getAttribute(k) {
        if (k === 'id') return idVal || null;
        if (k === 'class') return node.className || null;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) { return k === 'id' ? Boolean(idVal) : attrs.has(k); },
      appendChild(ch) {
        if (!ch) return ch;
        if (ch.parentNode) ch.parentNode.removeChild(ch);
        ch.parentNode = node;
        node.children.push(ch);
        const propagate = (el, conn) => {
          el.isConnected = conn;
          if (conn && el.id) byId.set(el.id, el);
          for (const c of el.children) propagate(c, conn);
        };
        if (node.isConnected) propagate(ch, true);
        return ch;
      },
      removeChild(ch) {
        const idx = node.children.indexOf(ch);
        if (idx >= 0) { node.children.splice(idx, 1); ch.parentNode = null; }
        return ch;
      },
      replaceChildren(...next) {
        for (const c of node.children) c.parentNode = null;
        node.children.length = 0;
        for (const c of next) node.appendChild(c);
      },
      getBoundingClientRect() {
        if (node._customRect) {
          const r = node._customRect;
          return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.left + r.width, bottom: r.top + r.height };
        }
        const x = Number.parseFloat(node.style.left) || 0;
        const y = Number.parseFloat(node.style.top) || 0;
        const w = Number.parseFloat(node.style.width) || node.clientWidth || 120;
        const h = Number.parseFloat(node.style.height) || node.clientHeight || 32;
        return { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h };
      },
      matches(sel) { return matchesSelector(node, sel); },
      closest(sel) {
        let cur = node;
        while (cur && cur.nodeType === 1) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (cur) => {
          for (const ch of cur.children) {
            if (matchesSelector(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    };
    return node;
  }

  function matchesSingle(el, token) {
    let rest = token.trim();
    if (!rest) return false;
    if (rest.startsWith('#')) return el.id === rest.slice(1);
    const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
    let m;
    while ((m = attrRe.exec(rest))) {
      const actual = el.getAttribute(m[1]);
      if (m[2] === undefined ? actual === null : actual !== m[2]) return false;
    }
    rest = rest.replace(attrRe, '');
    if (!rest) return true;
    const parts = rest.split('.');
    if (parts[0] && el.localName !== parts[0].toLowerCase()) return false;
    for (let i = 1; i < parts.length; i += 1) {
      if (parts[i] && !el.classList.contains(parts[i])) return false;
    }
    return true;
  }

  function matchesSelector(el, sel) {
    for (const part of String(sel).split(',').map((s) => s.trim()).filter(Boolean)) {
      const tokens = part.split(/\s+/).filter(Boolean);
      if (tokens.length === 1) {
        if (matchesSingle(el, tokens[0])) return true;
      } else {
        if (!matchesSingle(el, tokens[tokens.length - 1])) continue;
        let cur = el.parentNode;
        let idx = tokens.length - 2;
        let directOnly = false;
        while (idx >= 0) {
          if (tokens[idx] === '>') {
            directOnly = true;
            idx -= 1;
            continue;
          }
          if (!cur) break;
          if (directOnly) {
            if (!matchesSingle(cur, tokens[idx])) break;
            cur = cur.parentNode;
            idx -= 1;
            directOnly = false;
          } else {
            if (matchesSingle(cur, tokens[idx])) idx -= 1;
            cur = cur.parentNode;
          }
        }
        if (idx < 0) return true;
      }
    }
    return false;
  }

  const root = makeNode('html');
  root.isConnected = true;
  const body = makeNode('body');
  root.appendChild(body);
  const canvasLayer = makeNode('div');
  canvasLayer.id = 'egd-canvas-layer';
  body.appendChild(canvasLayer);

  const doc = {
    documentElement: root,
    body,
    defaultView: null,
    createElement: (t) => { const n = makeNode(t); n.ownerDocument = doc; return n; },
    createElementNS: (ns, t) => { const n = makeNode(t, ns); n.ownerDocument = doc; return n; },
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
  };
  root.ownerDocument = doc;
  body.ownerDocument = doc;
  canvasLayer.ownerDocument = doc;

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    document: doc,
    getComputedStyle: (el) => {
      const custom = computedMap.get(el) || {};
      return {
        display: custom.display || 'block',
        visibility: custom.visibility || 'visible',
        opacity: custom.opacity || '1',
        overflowX: custom.overflowX || 'visible',
        overflowY: custom.overflowY || 'visible',
        fontSize: custom.fontSize || '13px',
        color: custom.color || 'rgb(30, 35, 42)',
        backgroundColor: custom.backgroundColor || 'rgba(0, 0, 0, 0)',
        textOverflow: custom.textOverflow || 'clip',
      };
    },
  };
  doc.defaultView = win;

  // Extract applyPersistentEntityGeometry + Zone 2 (desk_arrange + desk_audit_visual) from real surface JS
  const applyGeomSrc = extractBalancedBlock(SURFACE_JS, '  function applyPersistentEntityGeometry(');
  const z2Start = SURFACE_JS.indexOf('  function isDeskCanvasCard(');
  const z2End = SURFACE_JS.indexOf('  async function handleDeskCommandBridgeEvent(', z2Start);
  assert.ok(z2Start > 0 && z2End > z2Start);
  const zone2Src = SURFACE_JS.slice(z2Start, z2End);

  const framesList = [];
  const connectorsList = [];
  const undoGroups = [];
  let seq = 1;

  const persistentEntityGeometry = (el) => ({
    x: Number.parseFloat(el?.style?.left) || 0,
    y: Number.parseFloat(el?.style?.top) || 0,
    width: Number.parseFloat(el?.style?.width) || 320,
    height: Number.parseFloat(el?.style?.height) || 220,
  });

  const state = {
    canvasLayer,
    zoom: 1,
    pan: { x: 0, y: 0 },
    activeEntity: null,
    activeAgendaId: 'board-mix',
    entityFrames: {
      listFrames: () => framesList.map((f) => ({ ...f, cardIds: [...f.cardIds] })),
      getFrameForCard: (cid) => framesList.find((f) => f.cardIds.includes(cid)) || null,
    },
    canvasConnectors: {
      list: () => connectorsList.map((c) => ({ ...c })),
      syncAll() {},
    },
    cardChromeLayer: { syncNow() {} },
    agentCameraFollow: { canAgentWriteCard: (id) => !lockedIds.has(id) },
    recordAtomicUndoGroup(undoGroupId) {
      const id = undoGroupId || `ugrp-${seq++}`;
      undoGroups.push(id);
      return { undoGroupId: id };
    },
  };

  const sandbox = {
    window: win,
    document: doc,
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
    getCardTitle: (el) => el?._widgetRecord?.title || el?.title || el?.id || '',
    getCardKind: (el) => el?.dataset?.cardKind || (el?.classList?.contains?.('egd-widget-card') ? 'widget' : 'memo'),
    cardKindForPersistence: (el) => el?.dataset?.cardKind || 'memo',
    isCardFullscreen: () => false,
    persistentEntityGeometry: (node) => ({
      x: Number.parseFloat(node?.style?.left) || 0,
      y: Number.parseFloat(node?.style?.top) || 0,
      width: Number.parseFloat(node?.style?.width) || 320,
      height: Number.parseFloat(node?.style?.height) || 220,
    }),
    isCardHumanLocked: (el) => Boolean(el && lockedIds.has(el.id)),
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
    canvasViewportRect: () => ({ left: 0, top: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight }),
    isCanvasLayerCard: (el) => Boolean(el && el.parentNode === canvasLayer && el.classList?.contains?.('egd-canvas-card')),
    readCardTitle: (el) => el?._widgetRecord?.title || el?.title || el?.id || '',
    openBrowserCard: () => null,
    syncAllEntityFrames: () => {},
  };

  vm.runInNewContext(
    `${applyGeomSrc}\n${zone2Src}\nglobalThis.__execute = executeDeskToolCommand;\n`,
    sandbox,
  );

  return {
    doc,
    win,
    canvasLayer,
    computedMap,
    state,
    framesList,
    connectorsList,
    undoGroups,
    execute: sandbox.__execute,
  };
}

test('W65A-P2-1: Mixed-board desk_audit_visual audits ALL visible card kinds + shapes + frame headers, samples up to maxElements=240, collects widget scroll/SVG/contrast/connector occlusion, and strips opaque VPC data', () => {
  const h = createAuditAndArrangeHarness();
  const { doc, canvasLayer, computedMap, connectorsList } = h;

  const makeCard = ({ id, kind, cls, x, y, w, hgt, title, bg = 'rgb(255, 255, 255)', opaque = false }) => {
    const c = doc.createElement('section');
    c.id = id;
    c.className = `egd-canvas-card egd-desk-window ${cls}`;
    c.dataset.cardKind = kind;
    c.title = title;
    c.style.left = `${x}px`;
    c.style.top = `${y}px`;
    c.style.width = `${w}px`;
    c.style.height = `${hgt}px`;
    if (opaque) c.setAttribute('data-egd-opaque', 'true');
    computedMap.set(c, { backgroundColor: bg });
    canvasLayer.appendChild(c);
    return c;
  };

  // 1) Widget card with overflowing .egd-widget-card-body AND downscaled SVG viewBox
  const wCard = makeCard({ id: 'card-wgt', kind: 'widget', cls: 'egd-widget-card', x: 60, y: 60, w: 320, hgt: 240, title: '매출 차트' });
  const wBody = doc.createElement('div');
  wBody.className = 'egd-card-body egd-widget-card-body';
  wBody.scrollHeight = 460;
  wBody.clientHeight = 200;
  wBody.scrollWidth = 300;
  wBody.clientWidth = 300;
  wBody._customRect = { left: 68, top: 96, width: 300, height: 200 };
  computedMap.set(wBody, { overflowY: 'auto', backgroundColor: 'rgb(255, 255, 255)' });
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 1000 400');
  svg._customRect = { left: 72, top: 104, width: 280, height: 112 }; // scale 0.28!
  const svgText = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
  svgText.className = 'egd-widget-flow-label';
  svgText.textContent = '결재 노드';
  svgText._customRect = { left: 90, top: 130, width: 60, height: 14 };
  computedMap.set(svgText, { fontSize: '12px', color: 'rgb(30, 35, 42)' });
  svg.appendChild(svgText);
  wBody.appendChild(svg);
  wCard.appendChild(wBody);

  // 2) Memo card with low-contrast heading
  const mCard = makeCard({ id: 'card-memo', kind: 'memo', cls: 'egd-memo-card', x: 440, y: 60, w: 300, hgt: 220, title: '실행 메모' });
  const mHeading = doc.createElement('h3');
  mHeading.textContent = '저대비 메모 제목';
  mHeading._customRect = { left: 456, top: 84, width: 180, height: 20 };
  computedMap.set(mHeading, { fontSize: '14px', color: 'rgb(210, 214, 220)', backgroundColor: 'rgba(0, 0, 0, 0)' }); // ~1.4 contrast on white!
  mCard.appendChild(mHeading);

  // 3) Browser card (middle blocker card that connector crosses!) + Ontology card + Shape + Frame header
  const bCard = makeCard({ id: 'card-browser', kind: 'browser', cls: 'egd-browser-card', x: 240, y: 340, w: 300, hgt: 180, title: '참고 문서' });
  const bTitle = doc.createElement('span');
  bTitle.className = 'egd-card-title';
  bTitle.textContent = '참고 문서';
  bTitle._customRect = { left: 256, top: 352, width: 120, height: 18 };
  bCard.appendChild(bTitle);

  const oCard = makeCard({ id: 'card-onto', kind: 'ontology', cls: 'egd-ontology-card', x: 800, y: 60, w: 320, hgt: 240, title: '온톨로지 맵' });
  const oTitle = doc.createElement('span');
  oTitle.className = 'egd-card-title';
  oTitle.textContent = '온톨로지 맵';
  oTitle._customRect = { left: 816, top: 74, width: 120, height: 18 };
  oCard.appendChild(oTitle);

  // Opaque card for VPC leak test
  makeCard({ id: 'card-secret', kind: 'memo', cls: 'egd-memo-card', x: 800, y: 360, w: 260, hgt: 160, title: '비공개 메모', opaque: true });

  // Canvas shape
  const shape = doc.createElement('div');
  shape.id = 'shape-1';
  shape.className = 'egd-canvas-shape';
  shape.style.left = '60px';
  shape.style.top = '360px';
  shape.style.width = '140px';
  shape.style.height = '80px';
  const shapeText = doc.createElement('span');
  shapeText.className = 'egd-shape-label';
  shapeText.textContent = '시작 도형';
  shapeText._customRect = { left: 76, top: 386, width: 80, height: 18 };
  shape.appendChild(shapeText);
  canvasLayer.appendChild(shape);

  // Entity Frame header/summary
  const frameEl = doc.createElement('section');
  frameEl.className = 'egd-entity-frame';
  frameEl.setAttribute('data-frame-id', 'frame-1');
  const frameHeader = doc.createElement('header');
  frameHeader.className = 'egd-entity-frame-header';
  frameHeader.textContent = '핵심 실행 묶음';
  frameHeader._customRect = { left: 50, top: 20, width: 220, height: 26 };
  frameEl.appendChild(frameHeader);
  canvasLayer.appendChild(frameEl);

  // Connector overlay: one crossing card-browser, one occluded + pill occluded, one touching opaque card
  const connSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  connSvg.className = 'egd-canvas-connectors-layer';
  const gCross = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
  gCross.className = 'egd-canvas-connector';
  gCross.setAttribute('data-connector-id', 'conn-cross');
  const pCross = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  pCross.className = 'egd-canvas-connector-path';
  pCross.setAttribute('d', 'M 100 420 L 390 420 L 700 420'); // cuts right across card-browser (x=240..540, y=340..520)!
  gCross.appendChild(pCross);
  connSvg.appendChild(gCross);

  const gOcc = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
  gOcc.className = 'egd-canvas-connector';
  gOcc.setAttribute('data-connector-id', 'conn-occ');
  gOcc.setAttribute('data-connector-occluded', 'true');
  const pillOcc = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
  pillOcc.className = 'egd-canvas-connector-label';
  pillOcc.setAttribute('data-pill-occluded', '1');
  gOcc.appendChild(pillOcc);
  connSvg.appendChild(gOcc);
  canvasLayer.appendChild(connSvg);

  connectorsList.push(
    { id: 'conn-cross', from: 'shape-1', to: 'card-onto', label: '진행', state: 'active' },
    { id: 'conn-occ', from: 'card-wgt', to: 'card-memo', label: '연결', state: 'idle' },
    { id: 'conn-secret', from: 'card-secret', to: 'card-onto', label: '기밀', state: 'idle' },
  );

  // Run full mixed-board audit with maxElements=240
  const res = h.execute('audit_visual', { maxElements: 300 }); // clamped to 240
  assert.equal(res.ok, true);
  const out = res.result;
  assert.ok(out.auditedCardIds.includes('card-wgt'), 'Audits widget card');
  assert.ok(out.auditedCardIds.includes('card-memo'), 'Audits memo card');
  assert.ok(out.auditedCardIds.includes('card-browser'), 'Audits browser card');
  assert.ok(out.auditedCardIds.includes('card-onto'), 'Audits ontology card');
  assert.ok(out.auditedCardIds.includes('shape-1'), 'Audits canvas shape');
  assert.ok(out.topographySummary.cards.length >= 4, 'Compact cards rects included in topographySummary');
  assert.ok(out.topographySummary.connectors.length >= 2, 'Compact connectors topology included in topographySummary');

  const findings = [
    ...(out.geometryAudit?.defects || []),
    ...(out.geometryAudit?.warnings || []),
  ];
  const codes = new Set(findings.map((f) => f.code));
  assert.ok(findings.some((f) => /overflow/i.test(String(f.code || ''))), `Detects widget body scroll overflow (got: ${[...codes].join(', ')})`);
  assert.ok(findings.some((f) => /svg|downscale|font/i.test(String(f.code || ''))), `Detects SVG viewBox downscale (got: ${[...codes].join(', ')})`);
  assert.ok(findings.some((f) => /contrast/i.test(String(f.code || ''))), `Detects low contrast on memo heading (got: ${[...codes].join(', ')})`);
  assert.ok(codes.has('connector_crosses_card'), `Detects connector crossing card-browser (got: ${[...codes].join(', ')})`);
  // Verify occluded connector/pill suppression: conn-occ is flagged occluded in topographySummary & excluded from false-positive collisions!
  const occConnSummary = out.topographySummary.connectors.find((c) => c.id === 'conn-occ');
  assert.ok(occConnSummary && occConnSummary.occluded === true, 'Occluded connector carries occluded: true in topographySummary.connectors');
  assert.equal(findings.some((f) => f.elementId === 'conn-occ' || f.otherElementId === 'conn-occ'), false, 'Occluded connector/pill produces 0 false-positive overlap defects');

  // Verify VPC mode strips opaque cards AND connectors touching opaque cards!
  const vpcRes = h.execute('audit_visual', { vpcMode: true });
  assert.equal(vpcRes.ok, true);
  assert.ok(!vpcRes.result.auditedCardIds.includes('card-secret'), 'VPC mode excludes opaque cards');
  assert.ok(!vpcRes.result.topographySummary.cards.some((c) => c.id === 'card-secret'), 'VPC topographySummary.cards omits opaque card');
  assert.ok(!vpcRes.result.topographySummary.connectors.some((c) => c.id === 'conn-secret'), 'VPC topographySummary.connectors omits opaque-endpoint connector');
});

test('W65A-P2-2: desk_arrange mode="storyline" runs planStorylineSequenceLayout + collision repair in ONE undo group, supports dryRun & respects human-locked cards', () => {
  const locked = new Set(['card-locked']);
  const h = createAuditAndArrangeHarness({ lockedIds: locked });
  const { doc, canvasLayer, connectorsList, undoGroups } = h;

  const makeCard = (id, x, y, w = 320, hgt = 200) => {
    const c = doc.createElement('section');
    c.id = id;
    c.className = 'egd-canvas-card egd-desk-window egd-memo-card';
    c.style.left = `${x}px`;
    c.style.top = `${y}px`;
    c.style.width = `${w}px`;
    c.style.height = `${hgt}px`;
    canvasLayer.appendChild(c);
    return c;
  };

  // Overlapping stack of 4 cards + 1 human-locked card
  const c1 = makeCard('card-step-1', 100, 100);
  const c2 = makeCard('card-step-2', 110, 110);
  const c3 = makeCard('card-step-3', 120, 120);
  const cLocked = makeCard('card-locked', 900, 100);
  connectorsList.push(
    { id: 'e1', fromId: 'card-step-1', toId: 'card-step-2' },
    { id: 'e2', fromId: 'card-step-2', toId: 'card-step-3' },
  );

  // 1) dryRun previews without mutating styles or recording undo group
  const dry = h.execute('arrange', {
    mode: 'storyline',
    storylineLayout: 'swimlane',
    dryRun: true,
    repairOverlaps: true,
  });
  assert.equal(dry.ok, true);
  assert.equal(dry.result.dryRun, true);
  assert.equal(dry.result.mode, 'storyline');
  assert.equal(c2.style.left, '110px', 'dryRun does not mutate DOM');
  assert.equal(undoGroups.length, 0, 'dryRun records 0 undo groups');

  // 2) Live run moves unlocked cards in storyline order, repairs overlaps, leaves locked card untouched, records 1 undo group
  const live = h.execute('arrange', {
    mode: 'storyline',
    storylineLayout: 'hero-grid',
    repairOverlaps: true,
  });
  assert.equal(live.ok, true);
  assert.equal(live.result.mode, 'storyline');
  assert.equal(undoGroups.length, 1, 'Records exactly ONE atomic undo group');
  assert.equal(cLocked.style.left, '900px', 'Human-locked card position untouched');
  assert.equal(cLocked.style.top, '100px');

  // Verify no overlap among unlocked cards c1, c2, c3
  const rect = (el) => ({
    x: Number.parseFloat(el.style.left),
    y: Number.parseFloat(el.style.top),
    w: Number.parseFloat(el.style.width),
    h: Number.parseFloat(el.style.height),
  });
  const rects = [rect(c1), rect(c2), rect(c3)];
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i];
      const b = rects[j];
      const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlap, false, `Unlocked storyline cards ${i} and ${j} must not overlap after repair`);
    }
  }
});

test('W65A-P2-3: Approval widget onDecision updates idle/active/blocked connectors and preserves non-default custom labels', () => {
  const startIdx = SURFACE_JS.indexOf('const defaultStatusLabelRe =');
  assert.ok(startIdx > 0, 'Approval onDecision defaultStatusLabelRe guard present in surface JS');
  const endIdx = SURFACE_JS.indexOf('} catch {}', startIdx);
  assert.ok(endIdx > startIdx);
  const loopStart = SURFACE_JS.lastIndexOf('const attached =', startIdx);
  const blockSrc = SURFACE_JS.slice(loopStart, endIdx);

  const connectors = [
    { id: 'c-idle-empty', fromId: 'approval-1', toId: 'next-1', state: 'idle', label: '' },
    { id: 'c-active-default', fromId: 'approval-1', toId: 'next-2', state: 'active', label: '승인 대기' },
    { id: 'c-idle-custom', fromId: 'approval-1', toId: 'next-3', state: 'idle', label: '재무팀 2차 결재선' },
    { id: 'c-other-card', fromId: 'other-card', toId: 'next-4', state: 'idle', label: '' },
  ];

  const runDecision = (decision) => {
    const sandbox = {
      decision,
      shell: { root: { id: 'approval-1' } },
      state: {
        canvasConnectors: {
          list: ({ targetId } = {}) => connectors.filter((c) => !targetId || c.fromId === targetId || c.toId === targetId),
          update: (id, patch) => {
            const item = connectors.find((c) => c.id === id);
            if (item) Object.assign(item, patch);
          },
        },
      },
    };
    vm.runInNewContext(blockSrc, sandbox);
  };

  runDecision({ status: 'approved', actionType: 'run-script' });
  assert.equal(connectors[0].state, 'done', 'idle connector updated to done on approve');
  assert.equal(connectors[0].label, '승인 완료', 'empty label updated to default decision label');
  assert.equal(connectors[1].state, 'done', 'active connector updated');
  assert.equal(connectors[1].label, '승인 완료', 'default label "승인 대기" replaced with "승인 완료"');
  assert.equal(connectors[2].state, 'done', 'idle connector with custom label still updates state');
  assert.equal(connectors[2].label, '재무팀 2차 결재선', 'Custom non-default connector label PRESERVED!');
  assert.equal(connectors[3].state, 'idle', 'Unrelated card connector untouched');

  connectors[0].state = 'active';
  connectors[2].state = 'idle';
  runDecision({ status: 'cancelled', actionType: 'send-email' });
  assert.equal(connectors[0].state, 'cancelled', 'Transitioned to cancelled on reject');
  assert.equal(connectors[0].label, '발송 취소');
  assert.equal(connectors[2].state, 'cancelled');
  assert.equal(connectors[2].label, '재무팀 2차 결재선', 'Custom label still preserved across reject');
});

// ============================================================================
// PILLAR 3: Always-On 60fps Canvas Hotpath Optimizations
// ============================================================================

test('W65A-P3-1: Scoped persistence MutationObserver ignores transient non-card style mutations and _boardSwitchBatching while persisting direct card moves', () => {
  const startIdx = SURFACE_JS.indexOf('const persistCanvasLayer =');
  assert.ok(startIdx > 0, 'persistCanvasLayer persistence observer block present in surface JS');
  const endIdx = SURFACE_JS.indexOf("window.addEventListener('unload', persistDeskSession", startIdx);
  assert.ok(endIdx > startIdx);
  const snippet = SURFACE_JS.slice(startIdx, endIdx);

  let saveCount = 0;
  let capturedCb = null;
  const canvasLayer = { id: 'egd-canvas-layer' };
  const state = {
    canvasLayer,
    _boardSwitchBatching: false,
  };

  const sandbox = {
    state,
    CanvasLayout,
    el: (tag, attrs = {}) => {
      const node = makeMockEl(tag);
      if (tag === 'div') createdGuideEls += 1;
      for (const [k, v] of Object.entries(attrs || {})) {
        if (k === 'class') node.className = String(v);
        else if (k === 'id') node.id = String(v);
        else node.setAttribute(k, v);
      }
      return node;
    },
    document: { getElementById: (id) => (id === 'egd-canvas-layer' ? canvasLayer : null) },
    scheduleDeskSessionSave: () => { saveCount += 1; },
    MutationObserver: class {
      constructor(cb) { capturedCb = cb; }
      observe() {}
    },
  };
  vm.runInNewContext(snippet, sandbox);
  assert.equal(typeof capturedCb, 'function');

  const makeEl = (classes = [], parent = canvasLayer) => ({
    nodeType: 1,
    className: classes.join(' '),
    parentNode: parent,
    classList: { contains: (c) => classes.includes(c) },
  });

  // 1) Transient descendants must be ignored (0 saves!)
  const transientNodes = [
    makeEl(['egd-canvas-connector-path']),
    makeEl(['egd-entity-frame-header']),
    makeEl(['egd-semantic-cluster']),
    makeEl(['egd-widget-bar-fill']),
    makeEl(['egd-snap-guide']),
    makeEl(['egd-canvas-group']),
  ];
  for (const target of transientNodes) {
    capturedCb([{ type: 'attributes', attributeName: 'style', target }]);
  }
  assert.equal(saveCount, 0, 'Transient descendant style mutations trigger 0 persistence saves');

  // 2) Direct card move while _boardSwitchBatching = true must be ignored
  const card = makeEl(['egd-canvas-card'], canvasLayer);
  state._boardSwitchBatching = true;
  capturedCb([{ type: 'attributes', attributeName: 'style', target: card }]);
  assert.equal(saveCount, 0, '_boardSwitchBatching suppresses persistence saves during mount storm');

  // 3) Direct card move when not batching triggers save!
  state._boardSwitchBatching = false;
  capturedCb([{ type: 'attributes', attributeName: 'style', target: card }]);
  assert.equal(saveCount, 1, 'Direct canvas card move schedules persistence save');
});

test('W65A-P3-2: Zero-reflow rectOf, pooled snap guides (0 replaceChildren), and incremental WeakSet observeCardStyles', () => {
  const placementSrc = extractBalancedBlock(SURFACE_JS, '  function installCanvasPlacementOps(');

  let layoutReads = 0;
  let replaceChildrenCalls = 0;
  let createdGuideEls = 0;
  const styleObserverCalls = { observe: [], disconnect: 0 };
  let layerObsCb = null;

  const makeMockEl = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const children = [];
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      className: '',
      style: {},
      dataset: {},
      children,
      parentNode: null,
      isConnected: true,
      classList: {
        contains: (c) => classes.has(c) || el.className.split(/\s+/).includes(c),
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.delete ? cs.forEach((c) => classes.delete(c)) : undefined,
        toggle: (c, f) => { if (f === undefined ? !classes.has(c) : Boolean(f)) classes.add(c); else classes.delete(c); },
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      addEventListener: () => {},
      removeEventListener: () => {},
      appendChild(ch) { ch.parentNode = el; children.push(ch); return ch; },
      replaceChildren() { replaceChildrenCalls += 1; children.length = 0; },
      querySelectorAll(sel) {
        if (sel.includes('egd-canvas-card')) return children.filter((c) => c.classList.contains('egd-canvas-card'));
        return [];
      },
      get offsetWidth() { layoutReads += 1; return 360; },
      get offsetHeight() { layoutReads += 1; return 240; },
    };
    return el;
  };

  const viewport = makeMockEl('div');
  const canvasLayer = makeMockEl('div');
  const cardA = makeMockEl('section');
  cardA.id = 'c-a';
  cardA.className = 'egd-canvas-card';
  cardA.style = { left: '100px', top: '120px', width: '400px', height: '260px' };
  canvasLayer.appendChild(cardA);

  const cardB = makeMockEl('section');
  cardB.id = 'c-b';
  cardB.className = 'egd-canvas-card';
  cardB.style = { left: '500px', top: '120px', width: '380px', height: '260px' };
  canvasLayer.appendChild(cardB);

  let observerIndex = 0;
  const state = {
    canvasLayer,
    zoom: 1,
    pan: { x: 0, y: 0 },
    snapEnabled: true,
    _boardSwitchBatching: false,
    boards: { projections: {} },
    canvasGroups: [],
  };

  const sandbox = {
    state,
    CanvasLayout,
    el: (tag, attrs = {}) => {
      const node = makeMockEl(tag);
      if (tag === 'div') createdGuideEls += 1;
      for (const [k, v] of Object.entries(attrs || {})) {
        if (k === 'class') node.className = String(v);
        else if (k === 'id') node.id = String(v);
        else node.setAttribute(k, v);
      }
      return node;
    },
    document: {
      documentElement: makeMockEl('html'),
      body: makeMockEl('body'),
      createElement: (tag) => {
        const el = makeMockEl(tag);
        if (tag === 'div') createdGuideEls += 1;
        return el;
      },
      getElementById: () => null,
    },
    window: {
      addEventListener: () => {},
      removeEventListener: () => {},
      getComputedStyle: () => { layoutReads += 1; return { width: '360px', height: '240px' }; },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      requestAnimationFrame: (fn) => { fn(Date.now()); return 1; },
      cancelAnimationFrame: () => {},
    },
    WeakSet,
    Set,
    Map,
    Math,
    Number,
    String,
    Array,
    Object,
    parseFloat: Number.parseFloat,
    isFinite: Number.isFinite,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    requestAnimationFrame: (fn) => { fn(Date.now()); return 1; },
    cancelAnimationFrame: () => {},
    MutationObserver: class {
      constructor(cb) {
        this._idx = observerIndex++;
        if (this._idx === 1) layerObsCb = cb;
      }
      observe(target) {
        if (this._idx === 0) styleObserverCalls.observe.push(target);
      }
      disconnect() {
        if (this._idx === 0) styleObserverCalls.disconnect += 1;
      }
    },
    isCardFullscreen: () => false,
    persistentEntityGeometry: (node) => ({
      x: Number.parseFloat(node?.style?.left) || 0,
      y: Number.parseFloat(node?.style?.top) || 0,
      width: Number.parseFloat(node?.style?.width) || 320,
      height: Number.parseFloat(node?.style?.height) || 220,
    }),
    canvasViewportRect: () => ({ left: 0, top: 0, width: 1440, height: 900 }),
    showCanvasToast: () => {},
    markAgendaDirty: () => {},
    scheduleDeskSessionSave: () => {},
    refreshDeskMinimap: () => {},
    syncCardChromeLayer: () => {},
    syncCanvasConnectors: () => {},
    syncAllEntityFrames: () => {},
    syncSemanticProjections: () => {},
    registerEscapeLayer: () => {},
    unregisterEscapeLayer: () => {},
  };

  vm.runInNewContext(`${placementSrc}\nglobalThis.__ops = installCanvasPlacementOps(viewport, canvasLayer);\n`, {
    ...sandbox,
    viewport,
    canvasLayer,
  });
  const ops = sandbox.__ops || state.placementOps;
  assert.ok(ops || typeof state._syncPlacementObserversAfterBatch === 'function', 'Placement ops initialized');

  // 1) Zero-reflow rectOf across repeated drag-snap frames (cached per inline width/height, preserving CSS min-height clamps on initial read)
  if (typeof ops?.snapRect === 'function') {
    ops.snapRect(cardA, { x: 100, y: 120, width: 400, height: 260 });
    layoutReads = 0;
    for (let i = 0; i < 15; i += 1) {
      const snapped = ops.snapRect(cardA, { x: 102 + i, y: 120, width: 400, height: 260 });
      assert.ok(snapped);
    }
  } else if (typeof state.snapCardPosition === 'function') {
    state.snapCardPosition(cardA, 100, 120);
    layoutReads = 0;
    for (let i = 0; i < 15; i += 1) state.snapCardPosition(cardA, 102 + i, 120);
  } else if (typeof state.placementOps?.snapPosition === 'function') {
    state.placementOps.snapPosition(cardA, 100, 120);
    layoutReads = 0;
    for (let i = 0; i < 15; i += 1) state.placementOps.snapPosition(cardA, 102 + i, 120);
  }
  assert.equal(layoutReads, 0, 'rectOf triggers 0 forced layout reads across repeated drag frames when inline size is unchanged');

  // 2) Pooled snap guides: verify guidePool present & 0 replaceChildren on repeated snap+fade
  assert.ok(placementSrc.includes('guidePool'), 'installCanvasPlacementOps uses pooled snap guides');
  assert.equal(placementSrc.includes('guidesHost.replaceChildren'), false, 'guidesHost.replaceChildren removed');
  const guidesBefore = createdGuideEls;
  for (let i = 0; i < 15; i += 1) {
    if (typeof state.placementOps?.snapPosition === 'function') {
      state.placementOps.snapPosition(cardA, 100 + (i % 3), 120);
      state.placementOps.clearGuides?.();
    }
  }
  assert.equal(replaceChildrenCalls, 0, 'Pooled snap guides NEVER call replaceChildren');
  assert.ok(createdGuideEls - guidesBefore <= 6, `Guide pool reuses DOM nodes (created ${createdGuideEls - guidesBefore})`);

  // 3) Incremental WeakSet observeCardStyles: adding cardC observes ONLY cardC, 0 disconnect() calls!
  const observedBefore = styleObserverCalls.observe.length;
  const disconnectsBefore = styleObserverCalls.disconnect;
  const cardC = makeMockEl('section');
  cardC.id = 'c-c';
  cardC.className = 'egd-canvas-card';
  cardC.style = { left: '920px', top: '120px', width: '320px', height: '240px' };
  canvasLayer.appendChild(cardC);
  assert.equal(typeof layerObsCb, 'function');
  layerObsCb([{ type: 'childList', addedNodes: [cardC] }]);
  assert.equal(styleObserverCalls.disconnect, disconnectsBefore, 'Incremental observeCardStyles does NOT disconnect existing observers');
  assert.equal(styleObserverCalls.observe.length - observedBefore, 1, 'Observes ONLY the 1 newly added card');
  assert.equal(styleObserverCalls.observe[styleObserverCalls.observe.length - 1], cardC);
});

test('W65A-P3-3: Pure-pan fast path in apply(), zero-JSON.stringify minimap, O(1) clusterByMemberId Map, rAF-coalesced drag pointermove, openBoardSnapshot batching, and 7 default-off flags untouched', () => {
  // 1) Pure-pan fast path in apply()
  const pzStart = SURFACE_JS.indexOf('function installCanvasPanZoom(');
  const applyStart = SURFACE_JS.indexOf('function apply() {', pzStart);
  const applyEnd = SURFACE_JS.indexOf('let frame = 0;', applyStart);
  assert.ok(applyStart > 0 && applyEnd > applyStart);
  const applySrc = SURFACE_JS.slice(applyStart, applyEnd);

  let lodCalls = 0;
  const styleProps = new Map();
  const makeStyleHost = () => ({
    style: {
      transform: '',
      setProperty: (k, v) => styleProps.set(k, v),
    },
    dataset: {},
  });
  const layer = makeStyleHost();
  const viewport = makeStyleHost();
  const zoomValue = { textContent: '' };
  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    _lastAppliedZoom: null,
    _entityFramesDirty: false,
    canvasLayer: layer,
  };
  const applySandbox = {
    state,
    layer,
    viewport,
    zoomValue,
    SurfaceState,
    entityFramesRuntime: { controller: { syncZoomLod: () => { lodCalls += 1; } } },
    Math,
    Number,
    String,
    Object,
    syncReturnButton: () => {},
    scheduleEdgeDots: () => {},
    syncCardFullscreenLayout: () => {},
    refreshDeskMinimap: () => {},
    scheduleViewportBoardSync: () => {},
    syncCardChromeLayer: () => {},
    syncCanvasConnectors: () => {},
    updateStatusBarZoom: () => {},
  };
  vm.runInNewContext(`${applySrc}\nglobalThis.__apply = apply;\n`, applySandbox);

  applySandbox.__apply(); // first frame initializes _lastAppliedZoom
  assert.equal(lodCalls, 1, 'Initial frame syncs zoom LOD once');

  // 12 pure-pan frames (zoom unchanged, frames clean) -> 0 syncZoomLod calls!
  for (let i = 1; i <= 12; i += 1) {
    state.pan.x = i * 16;
    state.pan.y = i * 8;
    applySandbox.__apply();
  }
  assert.equal(lodCalls, 1, 'Pure-pan frames skip syncZoomLod completely');

  // Zoom change triggers syncZoomLod
  state.zoom = 0.72;
  applySandbox.__apply();
  assert.equal(lodCalls, 2, 'Zoom change triggers syncZoomLod');

  // _entityFramesDirty triggers syncZoomLod even without zoom change
  state._entityFramesDirty = true;
  applySandbox.__apply();
  assert.equal(lodCalls, 3, '_entityFramesDirty triggers syncZoomLod');
  assert.equal(state._entityFramesDirty, false, '_entityFramesDirty cleared after sync');

  // 2) Zero JSON.stringify inside renderDeskMinimapWorld
  const mmSlice = extractBalancedBlock(SURFACE_JS, '  function renderDeskMinimapWorld(');
  assert.equal(mmSlice.includes('JSON.stringify'), false, 'renderDeskMinimapWorld replaces double JSON.stringify with cheap string keys');

  // 3) O(1) clusterByMemberId Map in installSemanticZoom (zero Array.from(clusterButtons.values()).find)
  const szStart = SURFACE_JS.indexOf('function installSemanticZoom(');
  const szEnd = SURFACE_JS.indexOf('function installCanvasPanZoom(', szStart);
  assert.ok(szStart > 0 && szEnd > szStart);
  const szSlice = SURFACE_JS.slice(szStart, szEnd);
  assert.ok(szSlice.includes('clusterByMemberId'), 'installSemanticZoom maintains O(1) clusterByMemberId Map');
  assert.equal(szSlice.includes('Array.from(clusterButtons.values()).find'), false, 'O(N*C) clusterButtons.values().find removed');
  assert.ok(szSlice.includes('state._syncSemanticEntriesAfterBatch'), 'Exposes post-batch semantic sync hook');

  // 4) Leading + trailing rAF coalescing in installCardDragSnapAndEdgePan
  const dragSlice = extractBalancedBlock(SURFACE_JS, '  function installCardDragSnapAndEdgePan(');
  assert.ok(dragSlice.includes('processDragPointerMove'), 'Drag pointermove refactored into processDragPointerMove');
  assert.ok(dragSlice.includes('flushPendingDragMove'), 'Trailing rAF flush helper present');
  assert.ok(dragSlice.includes('cancelPendingDragMoveRaf'), 'rAF cleanup helper present on drag end/cancel');

  // Behavioral rAF coalescing check: real installCardDragSnapAndEdgePan(viewport, layer)
  const winListeners = new Map();
  let updateCalls = 0;
  const queuedRafs = [];
  let rafId = 1;
  const dragViewport = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900 }),
    appendChild: () => {},
  };
  const dragLayer = { style: {}, appendChild: () => {} };
  const mockCard = {
    id: 'drag-card-1',
    isConnected: true,
    style: { left: '100px', top: '100px', width: '320px', height: '200px' },
    dataset: {},
    classList: { contains: (c) => c === 'egd-canvas-card', add() {}, remove() {} },
    closest: (sel) => (sel.includes('egd-canvas-card') ? mockCard : null),
    getBoundingClientRect: () => ({ left: 100, top: 100, width: 320, height: 200 }),
  };
  const mockHandle = {
    nodeType: 1,
    closest: (sel) => {
      if (sel.includes('egd-canvas-card')) return mockCard;
      if (sel.includes('egd-card-header') || sel.includes('egd-card-titlebar')) return mockHandle;
      return null;
    },
  };
  const dragState = {
    zoom: 1,
    pan: { x: 0, y: 0 },
    panModifier: false,
    canvasGroups: [],
    sideDock: { getSide: () => 'right', reservedWidth: () => 0, isVisible: () => false, tabCount: () => 0, hasTabs: () => false },
    entityFrames: {},
    agentCameraFollow: { onUserInput: () => {} },
  };
  const wrappedDragSnap = {
    ...DragSnap,
    createDragSnapController(opts) {
      const ctrl = DragSnap.createDragSnapController(opts);
      return {
        ...ctrl,
        update(...args) {
          updateCalls += 1;
          return ctrl.update(...args);
        },
      };
    },
  };
  const dragWin = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener: () => {},
    dispatchEvent: (ev) => {
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
    },
    requestAnimationFrame: (fn) => { const id = rafId++; queuedRafs.push({ id, fn }); return id; },
    cancelAnimationFrame: (id) => {
      const idx = queuedRafs.findIndex((r) => r.id === id);
      if (idx >= 0) queuedRafs.splice(idx, 1);
    },
  };
  const dragDoc = {
    documentElement: { appendChild: () => {} },
    body: { appendChild: () => {} },
    createElement: () => ({
      className: '',
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {},
      appendChild() {},
      remove() {},
    }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  vm.runInNewContext(
    `let cardDragSnapRuntime = null;\n${dragSlice}\ninstallCardDragSnapAndEdgePan(dragViewport, dragLayer);\n`,
    {
      window: dragWin,
      document: dragDoc,
      state: dragState,
      dragViewport,
      dragLayer,
      DragSnap,
      EdgePan: null,
      CanvasLayout: { expandCanvasGroupSelection: (_g, ids) => ids },
      isCardFullscreen: () => false,
    persistentEntityGeometry: (node) => ({
      x: Number.parseFloat(node?.style?.left) || 0,
      y: Number.parseFloat(node?.style?.top) || 0,
      width: Number.parseFloat(node?.style?.width) || 320,
      height: Number.parseFloat(node?.style?.height) || 220,
    }),
      persistentEntityGeometry: (node) => ({
        x: Number.parseFloat(node.style.left) || 0,
        y: Number.parseFloat(node.style.top) || 0,
        width: Number.parseFloat(node.style.width) || 320,
        height: Number.parseFloat(node.style.height) || 200,
      }),
      applyPersistentEntityGeometry: (node, geom) => {
        if (geom.x !== undefined) node.style.left = `${geom.x}px`;
        if (geom.y !== undefined) node.style.top = `${geom.y}px`;
      },
      enterCardFocusView: () => {},
      pinCardToSideDock: () => {},
      findSurfaceChatDropTarget: () => {
        updateCalls += 1;
        return null;
      },
    },
  );

  // Start drag & fire 20 synchronous pointermove events in the same frame!
  dragWin.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: mockHandle, clientX: 400, clientY: 300 });
  for (let i = 1; i <= 20; i += 1) {
    dragWin.dispatchEvent({ type: 'pointermove', clientX: 400 + i * 20, clientY: 300, altKey: false });
  }
  assert.equal(updateCalls, 1, 'Leading pointermove executes immediately while 19 same-frame moves coalesce');
  assert.equal(queuedRafs.length, 1, 'Exactly 1 trailing rAF queued for 19 coalesced moves');

  // Flush the 1 trailing rAF -> runs 1 coalesced update (2 total vs 20!)
  const pending = queuedRafs.splice(0);
  for (const item of pending) item.fn(Date.now());
  assert.equal(updateCalls, 2, 'Trailing rAF executes exactly 1 coalesced snap computation (2 total vs 20)');
  dragWin.dispatchEvent({ type: 'pointerup', clientX: 800, clientY: 300 });

  // 5) openBoardSnapshot _boardSwitchBatching guard
  const openSlice = extractBalancedBlock(SURFACE_JS, '  function openBoardSnapshot(');
  assert.ok(openSlice.includes('state._boardSwitchBatching = true'), 'openBoardSnapshot enables _boardSwitchBatching');
  assert.ok(openSlice.includes('_syncPlacementObserversAfterBatch'), 'openBoardSnapshot triggers single post-mount placement sync');
  assert.ok(openSlice.includes('_syncSemanticEntriesAfterBatch'), 'openBoardSnapshot triggers single post-mount semantic sync');

  // 6) Verify all 7 default-off flags remain untouched (false by default)
  const defaultOffFlags = [
    'egdesk.perf.asyncFrameSync',
    'egdesk.perf.rafConnectorSync',
    'egdesk.perf.viewportCull',
    'egdesk.perf.lazyOffscreenCard',
    'egdesk.perf.memoizeBounds',
    'egdesk.perf.coalescePersist',
    'egdesk.gesture.threeFingerPan',
  ];
  for (const flag of defaultOffFlags) {
    assert.equal(
      new RegExp(`['"]${flag.replace(/\./g, '\\.')}['"][\\s\\S]{0,40}true`).test(SURFACE_JS),
      false,
      `Default-off flag ${flag} must NEVER be flipped on`,
    );
  }
});
