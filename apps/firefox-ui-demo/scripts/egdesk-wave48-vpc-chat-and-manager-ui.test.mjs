/**
 * egdesk-wave48-vpc-chat-and-manager-ui.test.mjs
 *
 * Wave 48 Track C2 Verification:
 *   1. Non-destructive Phase 3 Prep Coupling #1:
 *      - Standalone `deskBridgeFetchJson` (pure BRIDGE_PORT_MODULE origin, ZERO VisualBriefHost dep, ZERO raw :39218)
 *      - Thin `briefFetchJson` delegator preserving first body line
 *      - `handleDeskCommandBridgeEvent` repointed to `deskBridgeFetchJson`
 *      - `state.vpcHost.vpcBridgeFetch` prefers `deskBridgeFetchJson` with `briefFetchJson` fallback (wave30 sandbox compat)
 *   2. Calm Owner Default & ⌘K Palette Entry:
 *      - 0 VPC sessions -> 0 `.egd-vpc-host-pill` elements
 *      - ⌘K queries ('가상', 'vpc', '격리', '관리', '브로커', '영수증') surface '가상 PC 관리' & open manager even at 0 VPCs
 *      - >=1 VPC session -> rail pill mounts compact `.egd-vpc-host-manage-btn` ('관리') opening manager
 *   3. Calm, WCAG-Accessible Virtual PC Management Panel (`.egd-vpc-manager-panel`):
 *      - Full end-to-end lifecycle against REAL `createVpcHttpHandler` + `openVpcSessionRegistry` + `createOwnerResourceBroker`
 *      - Create -> List (5-axis) -> Update Lease -> Audit Receipts -> Archive -> Revoke -> Purge (with P15 notice)
 *      - Strict XSS neutralization (throwing innerHTML/outerHTML/insertAdjacentHTML sinks -> 0 violations)
 *      - IME-safe Escape (`isComposing` / `keyCode: 229` ignored) + plain Escape closes & restores prior focus
 *   4. VPC Isolated Chat Drawer / Thread List / Transcript Viewer / Composer Routing:
 *      - `pc:owner` keeps owner chat 100% undisturbed
 *      - Archived VPC (`vpc:legacy-qa-202611`) shows isolation banner + threads + transcript + locked read-only composer
 *      - Active VPC submits strictly to `POST /v1/vpc/sessions/:id/chat/messages` (0 `/chat/send` calls)
 *      - Purged VPC renders exact P15 `'출처 가상 PC 기록이 정리됨'`
 *      - Wave 47 `'egd-vpc-open-source'` event syncs bridge, switches host, opens HUD drawer & loads exact thread transcript
 *   5. Track C2 CSS hygiene & frozen contract invariants.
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
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as RailSearchView from '../overlay/resources/EGDeskRailSearchView.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import {
  OWNER_HOST_ID,
  VPC_ISOLATION_NOTICE,
  VPC_PURGED_SOURCE_NOTICE,
  openVpcSessionRegistry,
} from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';
import { createVpcHttpHandler } from '../helper/egdesk-vpc-http.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');
const SURFACE_JS = fs.readFileSync(path.join(APP_ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const SURFACE_CSS = fs.readFileSync(path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');

function createPrivateTmpDir(prefix) {
  const base = process.env.TMPDIR && fs.existsSync(process.env.TMPDIR) ? process.env.TMPDIR : os.tmpdir();
  const dir = path.join(base, `${prefix}${Date.now()}-${crypto.randomUUID().slice(0, 8)}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function createStrictMockDom({ throwOnUnsafeHtmlSink = true } = {}) {
  let sinkViolations = 0;
  let activeElement = null;
  const windowListeners = new Map();
  const docListeners = new Map();
  const dispatchedWindowEvents = [];

  const failSink = (kind) => {
    sinkViolations += 1;
    if (throwOnUnsafeHtmlSink) {
      throw new Error(`Unsafe HTML sink invoked: ${kind}`);
    }
  };

  function matchesSimpleSelector(node, sel) {
    const s = sel.trim();
    if (!s) return false;
    if (s.startsWith('#')) return node.id === s.slice(1);
    const attrMatch = s.match(/^([.a-zA-Z0-9_-]*)\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const [, base, attrName, attrVal] = attrMatch;
      if (base && !matchesSimpleSelector(node, base)) return false;
      const actual = node.getAttribute(attrName);
      if (attrVal === undefined) return actual !== null;
      return actual === attrVal;
    }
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
          const next = force !== undefined ? Boolean(force) : !has;
          if (next) s.add(c); else s.delete(c);
          node.className = Array.from(s).join(' ');
          return next;
        },
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'id') node.id = val;
        if (key === 'class') node.className = val;
        if (key === 'type') node.type = val;
        if (key === 'name') node.name = val;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          dataset[camel] = val;
        }
      },
      getAttribute(k) {
        const key = String(k);
        if (key === 'id' && node.id) return node.id;
        if (key === 'class' && node.className) return node.className;
        if (key === 'name' && node.name) return node.name;
        return attrs.has(key) ? attrs.get(key) : null;
      },
      removeAttribute(k) {
        const key = String(k);
        attrs.delete(key);
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete dataset[camel];
        }
      },
      appendChild(ch) {
        if (ch.parentNode && typeof ch.remove === 'function') ch.remove();
        ch.parentNode = node;
        children.push(ch);
        return ch;
      },
      removeChild(ch) {
        const i = children.indexOf(ch);
        if (i >= 0) {
          children.splice(i, 1);
          ch.parentNode = null;
        }
        return ch;
      },
      replaceChildren(...next) {
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
        text = '';
        for (const ch of next) {
          if (ch) node.appendChild(ch);
        }
      },
      remove() {
        if (!node.parentNode) return;
        node.parentNode.removeChild(node);
      },
      replaceWith(next) {
        if (!node.parentNode) return;
        const p = node.parentNode;
        const i = p.children.indexOf(node);
        if (i >= 0) {
          next.parentNode = p;
          p.children.splice(i, 1, next);
          node.parentNode = null;
        }
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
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
        const eventObj = ev && typeof ev === 'object' ? ev : { type: String(ev) };
        if (!eventObj.target) eventObj.target = node;
        if (typeof eventObj.preventDefault !== 'function') {
          eventObj.defaultPrevented = false;
          eventObj.preventDefault = () => { eventObj.defaultPrevented = true; };
        }
        if (typeof eventObj.stopPropagation !== 'function') {
          eventObj._stopped = false;
          eventObj.stopPropagation = () => { eventObj._stopped = true; };
        }
        let cur = node;
        while (cur) {
          eventObj.currentTarget = cur;
          if (eventObj.type === 'click' && typeof cur.onclick === 'function') cur.onclick(eventObj);
          const handlers = cur._listeners?.get(eventObj.type) || [];
          for (const h of [...handlers]) h(eventObj);
          if (eventObj._stopped || !eventObj.bubbles) break;
          cur = cur.parentNode;
        }
        if (eventObj.bubbles && !eventObj._stopped) {
          doc.dispatchEvent(eventObj);
          if (!eventObj._stopped) win.dispatchEvent(eventObj);
        }
        return !eventObj.defaultPrevented;
      },
      click() {
        if (node.disabled) return;
        node.dispatchEvent({ type: 'click', bubbles: true, target: node });
        if (node.localName === 'button' && node.type === 'submit') {
          let cur = node.parentNode;
          while (cur && cur.localName !== 'form') cur = cur.parentNode;
          if (cur) cur.dispatchEvent({ type: 'submit', bubbles: true, target: cur });
        }
      },
      focus() {
        activeElement = node;
      },
      blur() {
        if (activeElement === node) activeElement = doc.body;
      },
      querySelector(sel) {
        return node.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (parent) => {
          for (const c of parent.children || []) {
            if (matchesSelector(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      _listeners: listeners,
    };
    node.ownerDocument = doc;
    return node;
  }

  const doc = {
    documentElement: null,
    body: null,
    get activeElement() { return activeElement; },
    set activeElement(v) { activeElement = v; },
    createElement,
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
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchEvent(ev) {
      for (const h of [...(docListeners.get(ev.type) || [])]) h(ev);
      return !ev.defaultPrevented;
    },
    getSinkViolations() { return sinkViolations; },
  };
  doc.documentElement = createElement('html');
  doc.body = createElement('body');
  doc.documentElement.appendChild(doc.body);
  activeElement = doc.body;

  const win = {
    document: doc,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = windowListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchEvent(ev) {
      dispatchedWindowEvents.push(ev);
      for (const h of [...(windowListeners.get(ev.type) || [])]) h(ev);
      return !ev.defaultPrevented;
    },
    dispatchedEvents: dispatchedWindowEvents,
  };

  return { doc, win };
}

class MockCustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail;
    this.bubbles = Boolean(init.bubbles);
    this.defaultPrevented = false;
    this._stopped = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stopped = true; }
}

function extractFunctionSlice(src, signature) {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, `Could not locate ${signature}`);
  const headerLineEnd = src.indexOf('\n', start);
  const braceStart = src.lastIndexOf('{', headerLineEnd);
  assert.ok(braceStart > start, `Could not locate body opening brace for ${signature}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = braceStart; i < src.length; i += 1) {
    const ch = src[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (!inDouble && !inTemplate && ch === "'") { inSingle = !inSingle; continue; }
    if (!inSingle && !inTemplate && ch === '"') { inDouble = !inDouble; continue; }
    if (!inSingle && !inDouble && ch === '`') { inTemplate = !inTemplate; continue; }
    if (inSingle || inDouble || inTemplate) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function block for ${signature}`);
}

function buildVpcOverlayRuntime({
  doc,
  win,
  deskBridgeFetchJsonImpl = null,
  briefFetchJsonImpl = null,
  toggleHudSpy = null,
  escapeLayers = null,
  stateExtra = {},
} = {}) {
  const startMarker = '  // Calm Virtual PC host state & P15 provenance helper';
  const endMarker = '  async function syncVisualBriefFromBridge';
  const start = SURFACE_JS.indexOf(startMarker);
  const end = SURFACE_JS.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'Could not locate state.vpcHost IIFE in eg-desk-surface.uc.js');
  const vpcBlock = SURFACE_JS.slice(start, end);

  const state = { hudOpen: false, hudApp: null, ...stateExtra };
  const ctx = {
    state,
    document: doc,
    window: win,
    CustomEvent: MockCustomEvent,
    sanitizeInspectText: (s) => TextSanitizer.redactLocalPathsInSnippet(TextSanitizer.redactSensitiveText(String(s || ''))),
    ...(deskBridgeFetchJsonImpl ? { deskBridgeFetchJson: deskBridgeFetchJsonImpl } : {}),
    ...(briefFetchJsonImpl ? { briefFetchJson: briefFetchJsonImpl } : {}),
    ...(toggleHudSpy ? { toggleHUD: toggleHudSpy } : {}),
    ...(escapeLayers ? { escapeLayers } : {}),
  };
  vm.runInNewContext(vpcBlock, ctx);
  return { state, vpcHost: state.vpcHost };
}

function makeInProcessVpcBridgeFetcher(handler) {
  const calls = [];
  const fetchImpl = async (endpoint, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    const rawBody = options.body === undefined
      ? undefined
      : (typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    calls.push({ method, endpoint, body: rawBody ? JSON.parse(rawBody) : null });

    let statusCode = 500;
    let payload = null;
    const req = {
      method,
      url: endpoint,
      headers: { host: '127.0.0.1:49999', ...(options.headers || {}) },
    };
    const res = {};
    const url = new URL(`http://127.0.0.1:49999${endpoint}`);
    const handled = await handler(req, res, url, {
      send: (_r, code, data) => { statusCode = code; payload = data; },
      readBody: async () => (rawBody ? JSON.parse(rawBody) : {}),
    });
    assert.equal(handled, true, `VPC HTTP handler must handle ${method} ${endpoint}`);
    return {
      ok: statusCode >= 200 && statusCode < 300,
      status: statusCode,
      json: async () => payload,
    };
  };
  return { fetchImpl, calls };
}

function createBoundVpcHandler({ registry, broker, dataDir }) {
  let activeSend = null;
  let activeReadBody = null;
  const handler = createVpcHttpHandler({
    enabled: () => true,
    port: 49999,
    guard: () => true,
    send: (res, code, data) => activeSend(res, code, data),
    readBody: async (req, opts) => activeReadBody(req, opts),
    registry,
    broker,
    dataDir,
  });
  return async (req, res, url, io) => {
    activeSend = io.send;
    activeReadBody = io.readBody;
    return handler(req, res, url);
  };
}

// ============================================================================
// W48-1: Non-Destructive deskBridgeFetchJson + briefFetchJson + wave30 compat
// ============================================================================

test('W48-1: deskBridgeFetchJson resolves pure BRIDGE_PORT_MODULE origin with zero VisualBriefHost dep, briefFetchJson delegates, handleDeskCommandBridgeEvent repointed, wave30 compat preserved', async () => {
  const deskFetchSrc = extractFunctionSlice(SURFACE_JS, '  async function deskBridgeFetchJson(');
  const briefFetchSrc = extractFunctionSlice(SURFACE_JS, '  async function briefFetchJson(');
  const cmdHandlerSrc = extractFunctionSlice(SURFACE_JS, '  async function handleDeskCommandBridgeEvent(');

  assert.equal(deskFetchSrc.includes('VisualBriefHost'), false, 'deskBridgeFetchJson MUST have zero VisualBriefHost reference');
  assert.equal(deskFetchSrc.includes(':39218'), false, 'deskBridgeFetchJson MUST have zero raw :39218 literal');
  assert.match(briefFetchSrc, /deskBridgeFetchJson\(path,\s*options\)/, 'briefFetchJson must delegate to deskBridgeFetchJson');
  assert.match(cmdHandlerSrc, /deskBridgeFetchJson\('\/v1\/desk\/respond'/, 'handleDeskCommandBridgeEvent must use deskBridgeFetchJson');
  assert.equal(cmdHandlerSrc.includes('briefFetchJson'), false, 'handleDeskCommandBridgeEvent must no longer call briefFetchJson');

  // Execute in VM WITHOUT VisualBriefHost defined!
  const fetchedUrls = [];
  const runBridgeHarness = (portOverride) => {
    const ctx = {
      BRIDGE_PORT_MODULE: BridgePort,
      bridgePortOverride: portOverride,
      bridgeUrl: (u) => BridgePort.rebaseBridgeUrl(u, portOverride),
      fetch: async (url, init) => {
        fetchedUrls.push({ url, init });
        if (url.endsWith('/v1/fail')) {
          return { ok: false, status: 403, json: async () => ({ ok: false, code: 'FORBIDDEN', error: 'denied' }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, url }) };
      },
      executeDeskToolCommand: () => ({ ok: true, status: 200, result: { pong: true } }),
      deskSurfaceObstruction: () => null,
    };
    vm.runInNewContext(`${deskFetchSrc}\n${briefFetchSrc}\n${cmdHandlerSrc}\nthis.api = { deskBridgeFetchJson, briefFetchJson, handleDeskCommandBridgeEvent };`, ctx);
    return ctx.api;
  };

  // Default bridge port via BRIDGE_PORT_MODULE.DEFAULT_BRIDGE_PORT
  const apiDefault = runBridgeHarness(null);
  const defaultRes = await apiDefault.deskBridgeFetchJson('/v1/vpc/sessions');
  assert.equal(defaultRes.ok, true);
  assert.equal(fetchedUrls[0].url, `${BridgePort.bridgeOrigin(BridgePort.DEFAULT_BRIDGE_PORT)}/v1/vpc/sessions`);

  // Explicit override port via bridgePortOverride
  const apiOverride = runBridgeHarness(44123);
  const overrideRes = await apiOverride.briefFetchJson('/v1/vpc/sessions', { method: 'GET' });
  assert.equal(overrideRes.ok, true);
  assert.equal(fetchedUrls[1].url, 'http://127.0.0.1:44123/v1/vpc/sessions');

  // Non-2xx error preserves ok=false, status, code, error
  const failRes = await apiOverride.deskBridgeFetchJson('/v1/fail');
  assert.equal(failRes.ok, false);
  assert.equal(failRes.status, 403);
  assert.equal(failRes.code, 'FORBIDDEN');
  assert.equal(failRes.error, 'denied');

  // handleDeskCommandBridgeEvent posts to /v1/desk/respond via deskBridgeFetchJson
  const cmdOk = await apiOverride.handleDeskCommandBridgeEvent({
    type: 'desk.command',
    requestId: 'req-w48-1',
    op: 'inspect',
    payload: {},
  });
  assert.equal(cmdOk, true);
  assert.equal(fetchedUrls[3].url, 'http://127.0.0.1:44123/v1/desk/respond');
  assert.equal(fetchedUrls[3].init.method, 'POST');

  // vpcBridgeFetch prefers deskBridgeFetchJson, falls back to briefFetchJson (wave30 compat!)
  const { doc, win } = createStrictMockDom();
  const seen = [];
  const rtPrimary = buildVpcOverlayRuntime({
    doc,
    win,
    deskBridgeFetchJsonImpl: async (p) => { seen.push(['desk', p]); return { ok: true, sessions: [] }; },
    briefFetchJsonImpl: async (p) => { seen.push(['brief', p]); return { ok: true, sessions: [] }; },
  });
  await rtPrimary.vpcHost.fetchSessions();
  assert.deepEqual(seen, [['desk', '/v1/vpc/sessions']], 'must prefer deskBridgeFetchJson when present');

  const seenFallback = [];
  const rtFallback = buildVpcOverlayRuntime({
    doc,
    win,
    briefFetchJsonImpl: async (p) => { seenFallback.push(['brief', p]); return { ok: false, status: 503 }; },
  });
  const fbRes = await rtFallback.vpcHost.fetchSessions();
  assert.deepEqual(seenFallback, [['brief', '/v1/vpc/sessions']], 'must fall back to briefFetchJson for wave30 sandbox compat');
  assert.equal(fbRes.ok, false);
  assert.equal(fbRes.error, 'http-503');
});

// ============================================================================
// W48-2: Calm Owner Default (0 VPCs -> 0 rail pills) + ⌘K Search Palette Entry
// ============================================================================

test('W48-2: Calm Owner Default renders 0 rail pills at 0 VPCs, while ⌘K surfaces "가상 PC 관리" and opens manager panel', async () => {
  const { doc, win } = createStrictMockDom();
  const rail = doc.createElement('div');
  rail.id = 'egd-desk-rail';
  const railLeft = doc.createElement('div');
  railLeft.className = 'egd-rail-left';
  rail.appendChild(railLeft);
  doc.body.appendChild(rail);

  const emptyBridge = async () => ({ ok: true, sessions: [] });
  const rt = buildVpcOverlayRuntime({ doc, win, deskBridgeFetchJsonImpl: emptyBridge });

  // Calm Owner Default: 0 sessions -> 0 .egd-vpc-host-pill elements
  const syncZero = await rt.vpcHost.syncFromBridge();
  assert.equal(syncZero.ok, true);
  assert.equal(syncZero.mounted, false);
  assert.equal(doc.querySelectorAll('.egd-vpc-host-pill').length, 0);

  // Compile real buildRailSearchQuickActionResults + buildRailSearchResults from eg-desk-surface.uc.js
  const quickFnSrc = extractFunctionSlice(SURFACE_JS, '  function buildRailSearchQuickActionResults(');
  const resultsFnSrc = extractFunctionSlice(SURFACE_JS, '  function buildRailSearchResults(');
  const searchState = {
    railSearch: { query: '', scope: 'all', activeIndex: 0, visibleLimit: 6, moreCount: 0 },
    vpcHost: rt.vpcHost,
  };
  const searchCtx = {
    state: searchState,
    RailSearchView,
    railSearchQuery: (q) => String(q || '').trim(),
    buildRailSearchAgendaResults: () => [],
    buildRailSearchCardResults: () => [],
    buildRailSearchHistoryResults: () => [],
    buildRailSearchFileResults: () => [],
    buildRailSearchThreadResults: () => [],
    buildRailSearchWebResult: () => null,
    buildRailSearchAskResult: () => null,
    railSearchLooksLikeNavigation: () => false,
  };
  vm.runInNewContext(`${quickFnSrc}\n${resultsFnSrc}\nthis.api = { buildRailSearchQuickActionResults, buildRailSearchResults };`, searchCtx);

  for (const kw of ['가상', '가상 PC', 'vpc', 'VPC', '격리', '관리', '브로커', '영수증']) {
    const rows = searchCtx.api.buildRailSearchResults(kw);
    const match = rows.find((r) => r.key === 'action:vpc-manager');
    assert.ok(match, `⌘K query "${kw}" must surface action:vpc-manager`);
    assert.equal(match.title, '가상 PC 관리');
  }

  // Non-VPC queries & narrowed scopes must NOT be polluted
  for (const unrelated of ['', '카드', '메모', '프로젝트', '견적서 정리해줘']) {
    const rows = searchCtx.api.buildRailSearchResults(unrelated);
    assert.equal(rows.some((r) => r.key === 'action:vpc-manager'), false, `unrelated query "${unrelated}" must not inject vpc-manager`);
  }
  searchState.railSearch.scope = 'canvas';
  assert.equal(searchCtx.api.buildRailSearchResults('가상 PC').some((r) => r.key === 'action:vpc-manager'), false);
  searchState.railSearch.scope = 'all';

  // Executing ⌘K entry opens `.egd-vpc-manager-panel` even when 0 VPCs exist!
  const cmdRow = searchCtx.api.buildRailSearchResults('가상 PC').find((r) => r.key === 'action:vpc-manager');
  assert.equal(cmdRow.execute(), true);
  // Wait microtasks for refreshManager
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(rt.vpcHost.isManagerOpen(), true);
  assert.ok(doc.querySelector('.egd-vpc-manager-panel'));
  assert.equal(doc.querySelectorAll('.egd-vpc-host-pill').length, 0, 'opening manager at 0 VPCs still leaves 0 rail pills');

  rt.vpcHost.closeManager();
  assert.equal(rt.vpcHost.isManagerOpen(), false);

  // Once >=1 active session exists, rail pill renders compact accessible '관리' button (NOT .egd-vpc-host-pill-btn)
  const pill = rt.vpcHost.renderHostSwitchPill(railLeft, [
    { vpcId: 'vpc:alpha-1', label: '알파 세션', status: 'active' },
  ]);
  assert.ok(pill);
  assert.deepEqual(
    pill.querySelectorAll('.egd-vpc-host-pill-btn').map((b) => b.getAttribute('data-vpc-host-id')),
    [OWNER_HOST_ID, 'vpc:alpha-1'],
  );
  const manageBtn = pill.querySelector('.egd-vpc-host-manage-btn');
  assert.ok(manageBtn, 'mounted rail pill must include compact .egd-vpc-host-manage-btn');
  assert.equal(manageBtn.getAttribute('aria-label'), '가상 PC 관리');
  assert.equal(manageBtn.textContent, '관리');
  manageBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(rt.vpcHost.isManagerOpen(), true);
  rt.vpcHost.closeManager();
});

// ============================================================================
// W48-3: Full Manager Panel Lifecycle against REAL VPC HTTP Handler + XSS + IME Escape
// ============================================================================

test('W48-3: Manager Panel full lifecycle (Create -> List -> Update Lease -> Receipts -> Archive -> Revoke -> Purge P15), XSS=0 & IME-safe Escape focus restore', async () => {
  const tempRoot = createPrivateTmpDir('wave48-mgr-');
  const dataDir = path.join(tempRoot, 'data');
  const docsDir = path.join(tempRoot, 'docs');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  fs.mkdirSync(docsDir, { mode: 0o700 });
  const sampleFile = path.join(docsDir, 'notes.txt');
  fs.writeFileSync(sampleFile, 'hello broker receipt test\n', { mode: 0o600 });

  try {
    const registry = openVpcSessionRegistry({ dataDir });
    const broker = createOwnerResourceBroker({ registry, dataDir });
    const boundHandler = createBoundVpcHandler({ registry, broker, dataDir });
    const { fetchImpl, calls } = makeInProcessVpcBridgeFetcher(boundHandler);

    const { doc, win } = createStrictMockDom({ throwOnUnsafeHtmlSink: true });
    const rail = doc.createElement('div');
    rail.id = 'egd-desk-rail';
    const railLeft = doc.createElement('div');
    railLeft.className = 'egd-rail-left';
    rail.appendChild(railLeft);
    const triggerBtn = doc.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.textContent = '트리거';
    doc.body.appendChild(rail);
    doc.body.appendChild(triggerBtn);
    triggerBtn.focus();
    assert.equal(doc.activeElement, triggerBtn);

    const rt = buildVpcOverlayRuntime({
      doc,
      win,
      deskBridgeFetchJsonImpl: async (endpoint, opts) => {
        const res = await fetchImpl(endpoint, opts);
        const body = await res.json();
        return res.ok ? body : { ok: false, status: res.status, code: body?.code || null, error: body?.error || null };
      },
    });

    // 1. Open manager panel & verify ARIA + P7 honesty banner
    await rt.vpcHost.openManager({ triggerEl: triggerBtn, fetchImpl });
    const panel = doc.querySelector('.egd-vpc-manager-panel');
    assert.ok(panel);
    assert.equal(panel.getAttribute('role'), 'dialog');
    assert.equal(panel.getAttribute('aria-modal'), 'true');
    assert.equal(panel.getAttribute('aria-label'), '가상 PC 관리');
    const noticeText = panel.querySelector('.egd-vpc-manager-notice')?.textContent || '';
    assert.ok(noticeText.includes('논리적 격리(앱 계층) · OS 커널 샌드박스 아님'));
    assert.ok(noticeText.includes(VPC_ISOLATION_NOTICE));

    // 2. Create VPC via "+ 새 가상 PC" tab (with adversarial XSS payload in label!)
    const xssLabel = '리서치 <img src=x onerror=alert(1)>';
    const createTab = panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]');
    createTab.click();
    const form = panel.querySelector('.egd-vpc-create-form');
    assert.ok(form);
    form.querySelector('input[name="label"]').value = xssLabel;
    form.querySelector('input[name="slug"]').value = 'research-01';
    form.querySelector('input[name="agentProfileId"]').value = 'agent:research';
    form.querySelector('input[name="computeProvider"]').value = 'local:codex';
    for (const cb of form.querySelectorAll('input[name="allowTools"]')) {
      cb.checked = ['file_read', 'desk_inspect', 'ontology_propose'].includes(cb.value);
    }
    form.dispatchEvent({ type: 'submit', bubbles: true });
    await new Promise((r) => setTimeout(r, 30));

    // Verify POST /v1/vpc/sessions created session, switched back to sessions tab, mounted rail pill, and XSS=0
    assert.ok(calls.some((c) => c.method === 'POST' && c.endpoint === '/v1/vpc/sessions'));
    assert.equal(panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="sessions"]').getAttribute('aria-selected'), 'true');
    const card = panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:research-01"]');
    assert.ok(card, 'created session card must render in sessions tab');
    assert.equal(card.querySelector('.egd-vpc-session-label').textContent, xssLabel);
    assert.equal(doc.querySelectorAll('img').length, 0, 'XSS <img> tag must never be parsed');
    assert.equal(doc.getSinkViolations(), 0, 'ZERO unsafe HTML sink writes allowed');
    assert.equal(doc.querySelectorAll('.egd-vpc-host-pill').length, 1, 'rail pill auto-mounts after creation');

    // 3. Edit Lease -> add ontology_read -> POST /v1/vpc/sessions/vpc%3Aresearch-01/lease
    card.querySelector('button[data-vpc-action="edit-lease"]').click();
    const editor = panel.querySelector('.egd-vpc-lease-editor');
    assert.ok(editor);
    const ontoReadCb = editor.querySelectorAll('input').find((cb) => cb.value === 'ontology_read');
    assert.ok(ontoReadCb);
    ontoReadCb.checked = true;
    editor.querySelector('button[data-vpc-action="save-lease"]').click();
    await new Promise((r) => setTimeout(r, 30));

    const updatedSession = registry.getSession('vpc:research-01');
    assert.ok(updatedSession.lease.allowTools.includes('ontology_read'), 'updated lease must include ontology_read');
    assert.ok(updatedSession.leaseRevision >= 2, 'leaseRevision must increment after update');

    // 4. Generate real broker audit receipts (allowed + denied) via real HTTP /feed & inspect Audit Receipts tab
    registry.updateLease('vpc:research-01', { allowPaths: [docsDir] });
    const revNow = registry.getSession('vpc:research-01').leaseRevision;
    const feedOk = await fetchImpl('/v1/vpc/sessions/vpc%3Aresearch-01/feed', {
      method: 'POST',
      body: { leaseRevision: revNow, tool: 'file_read', params: { path: sampleFile } },
    });
    assert.equal(feedOk.ok, true);
    const feedDenied = await fetchImpl('/v1/vpc/sessions/vpc%3Aresearch-01/feed', {
      method: 'POST',
      body: { leaseRevision: revNow, tool: 'file_read', params: { path: '/etc/passwd' } },
    });
    assert.equal(feedDenied.ok, false);

    const sessionsTab = panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="sessions"]');
    const receiptsTab = panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="receipts"]');
    const createTabBtn = panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]');
    receiptsTab.click();
    await new Promise((r) => setTimeout(r, 30));
    // #VQA-3: Clicking a tab moves focus & roving tabindex cleanly onto the clicked tab
    assert.equal(doc.activeElement, receiptsTab, '#VQA-3: clicking receiptsTab must transfer focus to receiptsTab');
    assert.equal(receiptsTab.getAttribute('tabindex'), '0');
    assert.equal(sessionsTab.getAttribute('tabindex'), '-1');
    assert.equal(createTabBtn.getAttribute('tabindex'), '-1');
    const receiptRows = panel.querySelectorAll('.egd-vpc-receipts-table tbody tr');
    assert.equal(receiptRows.length, 2, 'audit receipts tab must display both allowed and denied broker receipts');
    assert.ok(receiptRows[0].textContent.includes('vpc:research-01'));
    assert.ok(receiptRows[0].textContent.includes('file_read'));
    assert.equal(receiptRows[0].getAttribute('data-receipt-ok'), 'true');
    assert.equal(receiptRows[1].getAttribute('data-receipt-ok'), 'false');

    // Filter receipts to vpc:research-01 -> hits GET /v1/vpc/sessions/:id/receipts?limit=50
    const filterSel = panel.querySelector('.egd-vpc-receipts-filter');
    assert.ok(filterSel);
    assert.equal(filterSel.style.border, '1px solid var(--egd-outline)', '#VQA-6: select filter must set token border to beat Firefox global-shared.css border:none');
    filterSel.value = 'vpc:research-01';
    filterSel.dispatchEvent({ type: 'change', bubbles: true });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(calls.some((c) => c.method === 'GET' && c.endpoint === '/v1/vpc/sessions/vpc%3Aresearch-01/receipts?limit=50'));
    assert.equal(panel.querySelectorAll('.egd-vpc-receipts-table tbody tr').length, 2);

    // #A7-5: Modifier chords (Cmd/Alt/Ctrl + Arrow/Home/End) MUST NOT hijack roving tab focus
    for (const chord of [
      { key: 'ArrowLeft', metaKey: true },
      { key: 'ArrowRight', metaKey: true },
      { key: 'ArrowRight', altKey: true },
      { key: 'Home', ctrlKey: true },
      { key: 'End', ctrlKey: true },
      { key: 'End', metaKey: true },
    ]) {
      let prevented = false;
      let stopped = false;
      receiptsTab.dispatchEvent({
        type: 'keydown',
        bubbles: true,
        ...chord,
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; },
      });
      assert.equal(prevented, false, `#A7-5: modifier chord ${JSON.stringify(chord)} must NOT call preventDefault`);
      assert.equal(stopped, false, `#A7-5: modifier chord ${JSON.stringify(chord)} must NOT call stopPropagation`);
      assert.equal(doc.activeElement, receiptsTab, `#A7-5: modifier chord ${JSON.stringify(chord)} must keep focus on receiptsTab`);
      assert.equal(receiptsTab.getAttribute('aria-selected'), 'true', `#A7-5: modifier chord ${JSON.stringify(chord)} must keep receiptsTab selected`);
      assert.equal(receiptsTab.getAttribute('tabindex'), '0');
    }

    // #VQA-3: ArrowLeft roving focus switches back from receiptsTab -> sessionsTab and moves focus
    receiptsTab.dispatchEvent({ type: 'keydown', key: 'ArrowLeft', bubbles: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(doc.activeElement, sessionsTab, '#VQA-3: ArrowLeft from receiptsTab must focus sessionsTab');
    assert.equal(sessionsTab.getAttribute('aria-selected'), 'true');
    assert.equal(sessionsTab.getAttribute('tabindex'), '0');
    assert.equal(receiptsTab.getAttribute('tabindex'), '-1');

    // 5. Create second session directly in registry, refresh, then Revoke via UI button
    registry.createSession({
      vpcId: 'vpc:revoke-demo',
      label: '회수 대상',
      agentProfileId: 'agent:test',
      computeAccount: { provider: 'local:codex' },
      lease: { allowTools: ['file_read'] },
    });
    await rt.vpcHost.refreshManager({ fetchImpl });
    const revokeCard = panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:revoke-demo"]');
    assert.ok(revokeCard);
    revokeCard.querySelector('button[data-vpc-action="revoke"]').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.notEqual(registry.getSession('vpc:revoke-demo').revokedAt, null);
    assert.equal(registry.isLeaseActive('vpc:revoke-demo').active, false);
    assert.equal(
      panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:revoke-demo"] .egd-vpc-status-badge').textContent,
      '임대 회수됨',
    );

    // 6. Archive vpc:research-01 via UI button
    panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:research-01"] button[data-vpc-action="archive"]').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(registry.getSession('vpc:research-01').status, 'archived');
    assert.equal(
      panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:research-01"] .egd-vpc-status-badge').textContent,
      '읽기 전용 아카이브',
    );

    // 7. Purge vpc:research-01 with inline P15 confirmation
    panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:research-01"] button[data-vpc-action="purge"]').click();
    const confirmBox = panel.querySelector('.egd-vpc-purge-confirm');
    assert.ok(confirmBox);
    assert.equal(confirmBox.getAttribute('role'), 'alertdialog');
    assert.ok(
      confirmBox.textContent.includes("가상 PC 대화만 삭제되며 내 PC 온톨로지 사실은 '출처 가상 PC 기록이 정리됨'으로 유지됩니다."),
      'purge confirmation must display exact P15 Korean honesty copy',
    );
    confirmBox.querySelector('button[data-vpc-action="purge-confirm"]').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.notEqual(registry.getSession('vpc:research-01').transcriptsPurgedAt, null);
    assert.equal(
      panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:research-01"] .egd-vpc-status-badge').textContent,
      '정리됨',
    );
    assert.equal(doc.querySelectorAll('.egd-vpc-host-pill').length, 0, 'with all sessions revoked/purged, rail pill vanishes (Calm Owner Default)');

    // 8. Escape during IME composition MUST NOT close panel
    panel.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: true, keyCode: 229, bubbles: true });
    assert.equal(rt.vpcHost.isManagerOpen(), true, 'IME isComposing Escape must not close VPC manager');
    panel.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: false, keyCode: 229, bubbles: true });
    assert.equal(rt.vpcHost.isManagerOpen(), true, 'IME keyCode=229 Escape must not close VPC manager');

    // 9. Plain Escape closes panel & restores focus to triggerBtn
    panel.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: false, keyCode: 27, bubbles: true });
    assert.equal(rt.vpcHost.isManagerOpen(), false, 'plain Escape must close VPC manager');
    assert.equal(doc.activeElement, triggerBtn, 'Escape must restore keyboard focus to opener button');
    assert.equal(doc.getSinkViolations(), 0);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

// ============================================================================
// W48-4: VPC Isolated Chat Drawer, Read-Only Enforcement, Active Routing & Open-Source Event
// ============================================================================

test('W48-4: Isolated VPC Chat Drawer handles pc:owner, archived read-only, active /chat/messages routing (0 /chat/send), purged P15, and egd-vpc-open-source', async () => {
  const tempRoot = createPrivateTmpDir('wave48-chat-');
  const dataDir = path.join(tempRoot, 'data');
  fs.mkdirSync(dataDir, { mode: 0o700 });

  try {
    const registry = openVpcSessionRegistry({ dataDir });
    const broker = createOwnerResourceBroker({ registry, dataDir });
    const boundHandler = createBoundVpcHandler({ registry, broker, dataDir });
    const { fetchImpl, calls } = makeInProcessVpcBridgeFetcher(boundHandler);

    // Seed 3 real sessions: active, archived (with real isolated messages), and purged
    registry.createSession({
      vpcId: 'vpc:work-active',
      label: '활성 분석 VPC',
      agentProfileId: 'agent:analyst',
      computeAccount: { provider: 'local:codex' },
      lease: { allowTools: ['file_read'] },
    });
    registry.createSession({
      vpcId: 'vpc:legacy-qa-202611',
      label: 'Legacy QA Archive',
      agentProfileId: 'agent:qa',
      computeAccount: { provider: 'local:codex' },
      lease: { allowTools: ['file_read'] },
    });
    // Append isolated chat turns into vpc:legacy-qa-202611 BEFORE archiving!
    const seedRes1 = await fetchImpl('/v1/vpc/sessions/vpc%3Alegacy-qa-202611/chat/messages', {
      method: 'POST',
      body: { threadId: 'thr-legacy-1', title: 'QA 격리 로그', role: 'user', text: '질문 <script>alert(1)</script>' },
    });
    assert.equal(seedRes1.ok, true);
    const seedRes2 = await fetchImpl('/v1/vpc/sessions/vpc%3Alegacy-qa-202611/chat/messages', {
      method: 'POST',
      body: { threadId: 'thr-legacy-1', role: 'assistant', text: '격리 보관 응답입니다.' },
    });
    assert.equal(seedRes2.ok, true);
    registry.archiveSession('vpc:legacy-qa-202611', { reason: 'qa_archived' });

    registry.createSession({
      vpcId: 'vpc:purged-01',
      label: '정리된 VPC',
      agentProfileId: 'agent:qa',
      computeAccount: { provider: 'local:codex' },
      lease: { allowTools: [] },
    });
    registry.purgeTranscripts('vpc:purged-01', { reason: 'owner_purged' });
    calls.length = 0;

    // Build mock HUD chat drawer with owner chat children
    const { doc, win } = createStrictMockDom({ throwOnUnsafeHtmlSink: true });
    const rail = doc.createElement('div');
    rail.id = 'egd-desk-rail';
    const railLeft = doc.createElement('div');
    railLeft.className = 'egd-rail-left';
    rail.appendChild(railLeft);
    doc.body.appendChild(rail);

    const hud = doc.createElement('div');
    hud.id = 'egd-hud';
    hud.className = 'egd-edge egd-hud-hidden';
    const hudBody = doc.createElement('div');
    hudBody.id = 'egd-hud-body';
    hudBody.className = 'egd-hud-body';
    const ownerChatRoot = doc.createElement('div');
    ownerChatRoot.className = 'egd-codex-chat-main';
    ownerChatRoot.textContent = '소유자 기본 대화';
    hudBody.appendChild(ownerChatRoot);
    hud.appendChild(hudBody);
    doc.body.appendChild(hud);

    let toggleHudCalls = 0;
    const rt = buildVpcOverlayRuntime({
      doc,
      win,
      deskBridgeFetchJsonImpl: async (endpoint, opts) => {
        const res = await fetchImpl(endpoint, opts);
        const body = await res.json();
        return res.ok ? body : { ok: false, status: res.status, code: body?.code || null, error: body?.error || null };
      },
      toggleHudSpy: (appId) => {
        toggleHudCalls += 1;
        if (appId === 'chat') {
          hud.classList.remove('egd-hud-hidden');
          rt.state.hudOpen = true;
          rt.state.hudApp = 'chat';
        }
      },
    });

    // 1. Default pc:owner: 0 VPC overlay, owner chat untouched
    await rt.vpcHost.syncFromBridge({ includeArchived: true });
    assert.equal(hud.querySelectorAll('.egd-vpc-chat-overlay').length, 0);
    assert.equal(hudBody.hidden, false);
    assert.equal(ownerChatRoot.hidden, false);

    // 2. Switch to archived vpc:legacy-qa-202611 -> banner + thread + transcript + read-only locked composer
    rt.vpcHost.setActiveHost('vpc:legacy-qa-202611');
    await new Promise((r) => setTimeout(r, 40));
    const vpcBody = doc.getElementById('egd-hud-vpc-body');
    assert.ok(vpcBody, 'dedicated #egd-hud-vpc-body sibling container must mount inside #egd-hud');
    assert.equal(hudBody.hidden, true, '#egd-hud-body must be hidden in VPC mode while keeping owner chat untouched');
    assert.equal(vpcBody.hidden, false, '#egd-hud-vpc-body must be visible in VPC mode');
    const archOverlay = vpcBody.querySelector('.egd-vpc-chat-overlay');
    assert.ok(archOverlay);
    assert.equal(archOverlay.querySelector('.egd-vpc-chat-banner-label').textContent, 'Legacy QA Archive');
    assert.equal(archOverlay.querySelector('.egd-vpc-chat-banner-id').textContent, 'vpc:legacy-qa-202611');
    assert.equal(archOverlay.querySelector('.egd-vpc-chat-status-badge').textContent, '읽기 전용 아카이브');
    assert.equal(archOverlay.querySelector('.egd-vpc-chat-banner-notice').textContent, '논리적 격리(앱 계층) · OS 커널 샌드박스 아님');

    const archThreads = archOverlay.querySelectorAll('.egd-vpc-chat-thread-item');
    assert.equal(archThreads.length, 1);
    assert.ok(archThreads[0].textContent.includes('QA 격리 로그'));

    const archMsgs = archOverlay.querySelectorAll('.egd-vpc-chat-message');
    assert.equal(archMsgs.length, 2);
    assert.equal(archMsgs[0].querySelector('.egd-vpc-chat-msg-text').textContent, '질문 <script>alert(1)</script>');
    assert.equal(archMsgs[1].querySelector('.egd-vpc-chat-msg-text').textContent, '격리 보관 응답입니다.');
    assert.equal(doc.querySelectorAll('script').length, 0, 'XSS <script> must never be parsed');

    const archInput = archOverlay.querySelector('.egd-vpc-chat-input');
    const archSend = archOverlay.querySelector('.egd-vpc-chat-send-btn');
    assert.equal(archInput.disabled, true);
    assert.equal(archInput.readOnly, true);
    assert.equal(archSend.disabled, true);
    assert.ok(archOverlay.querySelector('.egd-vpc-chat-composer-helper').textContent.includes('아카이브된 가상 PC 세션은 읽기 전용입니다'));
    const blockedSend = await rt.vpcHost.chatView.sendMessage('should be blocked');
    assert.equal(blockedSend.ok, false);

    // 3. Switch to active vpc:work-active -> send message strictly to /v1/vpc/sessions/:id/chat/messages (0 /chat/send!)
    calls.length = 0;
    rt.vpcHost.setActiveHost('vpc:work-active');
    await new Promise((r) => setTimeout(r, 40));
    const activeOverlay = vpcBody.querySelector('.egd-vpc-chat-overlay');
    assert.ok(activeOverlay);
    assert.equal(activeOverlay.querySelector('.egd-vpc-chat-status-badge').textContent, '활성');
    assert.ok(activeOverlay.querySelector('.egd-vpc-chat-empty').textContent.includes('이 가상 PC에 기록된 대화가 없습니다.'));

    const activeInput = activeOverlay.querySelector('.egd-vpc-chat-input');
    assert.equal(activeInput.disabled, false);
    activeInput.value = '격리 활성 메시지 <img onerror=alert(1)>';
    activeOverlay.querySelector('.egd-vpc-chat-composer').dispatchEvent({ type: 'submit', bubbles: true });
    await new Promise((r) => setTimeout(r, 50));

    assert.ok(
      calls.some((c) => c.method === 'POST' && c.endpoint === '/v1/vpc/sessions/vpc%3Awork-active/chat/messages'),
      'active VPC message must post strictly to /v1/vpc/sessions/:id/chat/messages',
    );
    assert.equal(
      calls.some((c) => c.endpoint.includes('/chat/send')),
      false,
      'VPC composer must NEVER call /chat/send',
    );
    const activeMsgs = activeOverlay.querySelectorAll('.egd-vpc-chat-message');
    assert.equal(activeMsgs.length, 1);
    assert.equal(activeMsgs[0].querySelector('.egd-vpc-chat-msg-text').textContent, '격리 활성 메시지 <img onerror=alert(1)>');
    assert.equal(doc.querySelectorAll('img').length, 0);

    // 4. Switch to purged vpc:purged-01 -> displays exact P15 notice
    rt.vpcHost.setActiveHost('vpc:purged-01');
    await new Promise((r) => setTimeout(r, 40));
    const purgedOverlay = vpcBody.querySelector('.egd-vpc-chat-overlay');
    assert.ok(purgedOverlay);
    assert.equal(purgedOverlay.querySelector('.egd-vpc-chat-status-badge').textContent, '정리됨');
    assert.ok(purgedOverlay.querySelector('.egd-vpc-chat-purged-notice').textContent.includes(VPC_PURGED_SOURCE_NOTICE));
    assert.equal(purgedOverlay.querySelector('.egd-vpc-chat-input').disabled, true);
    assert.equal(purgedOverlay.querySelector('.egd-vpc-chat-composer-helper').textContent, VPC_PURGED_SOURCE_NOTICE);

    // 5. Click "내 PC로 돌아가기" -> restores pc:owner & owner chat 100%
    purgedOverlay.querySelector('.egd-vpc-chat-return-btn').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(rt.vpcHost.getActiveHost(), OWNER_HOST_ID);
    assert.equal(hud.querySelectorAll('.egd-vpc-chat-overlay').length, 0);
    assert.equal(vpcBody.hidden, true, '#egd-hud-vpc-body must hide on return to pc:owner');
    assert.equal(hudBody.hidden, false, '#egd-hud-body must be restored on return to pc:owner');
    assert.equal(ownerChatRoot.hidden, false, 'owner chat children must be restored on return to pc:owner');

    // 6. Wave 47 'egd-vpc-open-source' event: opens closed HUD drawer, switches host & loads target thread transcript!
    hud.classList.add('egd-hud-hidden');
    rt.state.hudOpen = false;
    const chip = doc.createElement('button');
    doc.body.appendChild(chip);
    chip.dispatchEvent(new MockCustomEvent('egd-vpc-open-source', {
      bubbles: true,
      detail: { vpcId: 'vpc:legacy-qa-202611', threadId: 'thr-legacy-1' },
    }));
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(rt.vpcHost.getActiveHost(), 'vpc:legacy-qa-202611');
    assert.ok(toggleHudCalls >= 1, 'egd-vpc-open-source must open chat drawer when closed');
    assert.equal(hud.classList.contains('egd-hud-hidden'), false);
    const jumpedOverlay = vpcBody.querySelector('.egd-vpc-chat-overlay');
    assert.ok(jumpedOverlay);
    assert.equal(rt.vpcHost.chatView.getState().selectedThreadId, 'thr-legacy-1');
    assert.equal(jumpedOverlay.querySelectorAll('.egd-vpc-chat-message').length, 2);
    assert.equal(doc.getSinkViolations(), 0);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

// ============================================================================
// W48-5: Track C2 CSS & Surface JS Contract Hygiene
// ============================================================================

test('W48-5: Track C2 CSS lives strictly inside EGD-DESIGN-V9-VISQAFIX (> L17856), passes token/focus/hygiene checks, and JS preserves invariants', () => {
  const visBegin = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visEnd = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  const c2Begin = SURFACE_CSS.indexOf('/* --- Track C2: VPC Chat Banner & Manager Panel --- */');
  assert.ok(visBegin > 0 && c2Begin > visBegin && visEnd > c2Begin, 'Track C2 CSS must sit strictly inside EGD-DESIGN-V9-VISQAFIX');

  const c2StartLine = SURFACE_CSS.slice(0, c2Begin).split('\n').length;
  assert.ok(c2StartLine > 17856, `Track C2 CSS must start strictly > L17856 (at L${c2StartLine})`);

  const c2Block = SURFACE_CSS.slice(c2Begin, visEnd);
  const bare = c2Block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b/i, 'Track C2 CSS must have ZERO raw #hex');
  assert.doesNotMatch(bare, /\brgba?\s*\(|\bhsla?\s*\(/i, 'Track C2 CSS must have ZERO rgb()/rgba()/hsl()');
  assert.doesNotMatch(bare, /!important/i, 'Track C2 CSS must have ZERO !important');
  assert.doesNotMatch(bare, /@container/i, 'Track C2 CSS must have ZERO @container');
  assert.doesNotMatch(bare, /outline\s*:\s*(?:none|0)\b/i, 'Track C2 CSS must have ZERO outline:none');
  assert.doesNotMatch(bare, /\b(?:backdrop-)?filter\s*:/i, 'Track C2 CSS must have ZERO filter/backdrop-filter');
  assert.doesNotMatch(bare, /\.egd-rail-switcher/, 'Track C2 CSS must never hide or override .egd-rail-switcher');
  assert.doesNotMatch(bare, /overflow\s*:\s*hidden/, 'Track C2 CSS must not use overflow:hidden that clips focus rings');

  const rules = readCssRules(c2Block);
  assert.ok(rules.length >= 25, `Expected comprehensive Track C2 CSS rules (got ${rules.length})`);
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.match(sel, /^:root\.egd-design-virtual(?![\w-])/, `Track C2 selector must be scoped under :root.egd-design-virtual: ${sel}`);
    }
  }
  assert.ok(
    rules.some((r) => r.selectors.some((s) => s.includes(':focus-visible'))
      && r.declarations.some(([k, v]) => k === 'outline' && v.includes('--egd-focus-outline'))),
    'Track C2 interactive controls must style :focus-visible with --egd-focus-outline',
  );

  // Surface JS invariants: zero raw :39218 in deskBridgeFetchJson/briefFetchJson/vpcHost, zero unsafe sinks in vpcHost
  const deskFetchSrc = extractFunctionSlice(SURFACE_JS, '  async function deskBridgeFetchJson(');
  const briefFetchSrc = extractFunctionSlice(SURFACE_JS, '  async function briefFetchJson(');
  const vpcStart = SURFACE_JS.indexOf('  // Calm Virtual PC host state & P15 provenance helper');
  const vpcEnd = SURFACE_JS.indexOf('  async function syncVisualBriefFromBridge', vpcStart);
  const vpcBlock = SURFACE_JS.slice(vpcStart, vpcEnd);
  assert.equal(deskFetchSrc.includes('39218'), false, 'deskBridgeFetchJson must contain ZERO raw 39218 literals');
  assert.equal(briefFetchSrc.includes('39218'), false, 'briefFetchJson must contain ZERO raw 39218 literals');
  assert.equal(vpcBlock.includes(':39218'), false, 'state.vpcHost must contain ZERO raw :39218 literals');
  assert.doesNotMatch(
    vpcBlock,
    /\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\s*\(|new\s+Function\s*\(|createContextualFragment|srcdoc|javascript:)/,
    'state.vpcHost block must have ZERO unsafe XSS/eval sinks',
  );
});

// ============================================================================
// W48-6 (#S59-6): Korean IME 60ms Post-compositionend Grace Guard & Nested Escape Unwind
// ============================================================================

test('W48-6 (#S59-6): VPC chat & Create-form 4 inputs enforce 60ms post-compositionend guard, and Escape unwinds lease-editor / alertdialog before closing Manager', async () => {
  const { doc, win } = createStrictMockDom({ throwOnUnsafeHtmlSink: true });
  const rail = doc.createElement('div');
  rail.id = 'egd-desk-rail';
  const railLeft = doc.createElement('div');
  railLeft.className = 'egd-rail-left';
  rail.appendChild(railLeft);
  doc.body.appendChild(rail);

  const hud = doc.createElement('div');
  hud.id = 'egd-hud';
  const hudBody = doc.createElement('div');
  hudBody.id = 'egd-hud-body';
  hud.appendChild(hudBody);
  doc.body.appendChild(hud);

  const triggerBtn = doc.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.textContent = '열기';
  doc.body.appendChild(triggerBtn);
  triggerBtn.focus();

  const sentChatPosts = [];
  const mockFetch = async (endpoint, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    if (endpoint.startsWith('/v1/vpc/sessions') && method === 'GET' && !endpoint.includes('/threads')) {
      return {
        ok: true,
        sessions: [
          { vpcId: 'vpc:ime-test', label: '한글 입력 테스트', status: 'active', leaseRevision: 1, lease: { allowTools: ['file_read'] } },
        ],
      };
    }
    if (endpoint.includes('/threads') && !endpoint.includes('/history')) {
      return { ok: true, status: 'active', threads: [] };
    }
    if (endpoint.includes('/chat/messages') && method === 'POST') {
      sentChatPosts.push({ endpoint, body: opts.body });
      return { ok: true, threadId: 'thr-ime-1', messageId: `m-${sentChatPosts.length}` };
    }
    return { ok: true };
  };

  // Use REAL EGDeskLayerStack to certify return false keeps vpc-manager registered on the stack!
  const realEscapeStack = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  const rt = buildVpcOverlayRuntime({
    doc,
    win,
    deskBridgeFetchJsonImpl: mockFetch,
    escapeLayers: realEscapeStack,
  });

  // (a) .egd-vpc-chat-input: compositionstart -> Enter(isComposing) -> compositionend -> immediate Enter (<20ms) MUST NOT submit; after 80ms Enter submits once
  await rt.vpcHost.syncFromBridge();
  rt.vpcHost.setActiveHost('vpc:ime-test');
  await new Promise((r) => setTimeout(r, 25));

  const chatInput = doc.querySelector('.egd-vpc-chat-input');
  assert.ok(chatInput, '.egd-vpc-chat-input must mount');
  chatInput.value = '가상';
  chatInput.dispatchEvent({ type: 'compositionstart', bubbles: true });
  chatInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: true, keyCode: 229, bubbles: true });
  chatInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13, bubbles: true });
  assert.equal(sentChatPosts.length, 0, 'Enter during active composition must NOT submit VPC chat');

  chatInput.dispatchEvent({ type: 'compositionend', data: '가상', bubbles: true });
  chatInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13, bubbles: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(sentChatPosts.length, 0, 'Enter within 60ms post-compositionend grace window must NOT submit VPC chat');

  await new Promise((r) => setTimeout(r, 70));
  chatInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13, bubbles: true });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(sentChatPosts.length, 1, 'Clean Enter after 60ms grace window must submit VPC chat exactly once');
  assert.equal(sentChatPosts[0].body.text, '가상');

  // (b) All 4 Create-form text inputs enforce compositionstart/compositionend + 60ms grace guard calling ev.preventDefault() on Enter
  await rt.vpcHost.openManager({ triggerEl: triggerBtn });
  const panel = doc.querySelector('.egd-vpc-manager-panel');
  assert.ok(panel);
  panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]').click();

  for (const fieldName of ['label', 'slug', 'agentProfileId', 'computeProvider']) {
    const inp = panel.querySelector(`input[name="${fieldName}"]`);
    assert.ok(inp, `Create form input[name="${fieldName}"] must exist`);
    inp.focus();

    inp.dispatchEvent({ type: 'compositionstart', bubbles: true });
    const duringCompEv = { type: 'keydown', key: 'Enter', isComposing: true, keyCode: 229, bubbles: true };
    inp.dispatchEvent(duringCompEv);
    assert.equal(duringCompEv.defaultPrevented, true, `input[name="${fieldName}"] must preventDefault Enter during composition`);

    // Escape during composition inside input must keep Manager open via realEscapeStack
    const imeEscDuring = { type: 'keydown', key: 'Escape', isComposing: false, keyCode: 27, target: inp, bubbles: true };
    const escDuringRes = realEscapeStack.handleEscape(imeEscDuring);
    assert.equal(escDuringRes.dismissed, false, `Escape while composing in ${fieldName} must be refused`);
    assert.equal(rt.vpcHost.isManagerOpen(), true, `Manager must stay open during composition Escape in ${fieldName}`);

    inp.dispatchEvent({ type: 'compositionend', data: '한글', bubbles: true });
    const postCompEnter = { type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13, bubbles: true };
    inp.dispatchEvent(postCompEnter);
    assert.equal(postCompEnter.defaultPrevented, true, `input[name="${fieldName}"] must preventDefault Enter within 60ms of compositionend`);

    const postCompEsc = { type: 'keydown', key: 'Escape', isComposing: false, keyCode: 27, target: inp, bubbles: true };
    const escPostRes = realEscapeStack.handleEscape(postCompEsc);
    assert.equal(escPostRes.dismissed, false, `Escape within 60ms of compositionend in ${fieldName} must be refused`);
    assert.equal(rt.vpcHost.isManagerOpen(), true, `Manager must stay open within 60ms of compositionend in ${fieldName}`);

    await new Promise((r) => setTimeout(r, 70));
    const cleanEnter = { type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13, bubbles: true };
    inp.dispatchEvent(cleanEnter);
    assert.equal(cleanEnter.defaultPrevented, false, `input[name="${fieldName}"] must allow clean Enter after 60ms grace window`);
  }

  // (c) Multi-level Escape unwind via real EGDeskLayerStack: lease editor -> stays open -> alertdialog -> stays open -> closes Manager
  panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="sessions"]').click();
  await new Promise((r) => setTimeout(r, 25));

  // Open inline lease editor -> Escape unwinds ONLY lease editor, returns false to EGDeskLayerStack, restores focus to edit-lease button
  const editBtn = panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:ime-test"] button[data-vpc-action="edit-lease"]');
  assert.ok(editBtn);
  editBtn.focus();
  editBtn.click();
  assert.ok(panel.querySelector('.egd-vpc-lease-editor'), 'lease editor must open');

  const escLease = realEscapeStack.handleEscape({ type: 'keydown', key: 'Escape', isComposing: false, keyCode: 27 });
  assert.equal(escLease.handled, true);
  assert.equal(escLease.dismissed, false, 'Escape while lease editor is open must return false so EGDeskLayerStack keeps vpc-manager');
  assert.equal(realEscapeStack.has('vpc-manager'), true, 'vpc-manager layer must remain registered on EGDeskLayerStack');
  assert.equal(rt.vpcHost.isManagerOpen(), true, 'VPC Manager must stay open after cancelling lease editor via Escape');
  assert.equal(panel.querySelector('.egd-vpc-lease-editor'), null, 'inline lease editor must close on first Escape');
  assert.equal(doc.activeElement?.getAttribute?.('data-vpc-action'), 'edit-lease', 'focus must restore cleanly to owning card edit-lease button');

  // Open inline P15 purge alertdialog -> Escape unwinds ONLY alertdialog, returns false, restores focus to purge button
  const purgeBtn = panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:ime-test"] button[data-vpc-action="purge"]');
  assert.ok(purgeBtn);
  purgeBtn.focus();
  purgeBtn.click();
  assert.ok(panel.querySelector('.egd-vpc-purge-confirm[role="alertdialog"]'), 'purge alertdialog must open');

  const escPurge = realEscapeStack.handleEscape({ type: 'keydown', key: 'Escape', isComposing: false, keyCode: 27 });
  assert.equal(escPurge.handled, true);
  assert.equal(escPurge.dismissed, false, 'Escape while purge alertdialog is open must return false so EGDeskLayerStack keeps vpc-manager');
  assert.equal(realEscapeStack.has('vpc-manager'), true, 'vpc-manager layer must stay registered after cancelling purge alertdialog');
  assert.equal(rt.vpcHost.isManagerOpen(), true, 'VPC Manager must stay open after cancelling purge alertdialog via Escape');
  assert.equal(panel.querySelector('.egd-vpc-purge-confirm'), null, 'purge alertdialog must close on Escape');
  assert.equal(doc.activeElement?.getAttribute?.('data-vpc-action'), 'purge', 'focus must restore cleanly to owning card purge button');

  // Next Escape closes VPC Manager cleanly & restores triggerBtn focus!
  const escClose = realEscapeStack.handleEscape({ type: 'keydown', key: 'Escape', isComposing: false, keyCode: 27 });
  assert.equal(escClose.handled, true);
  assert.equal(escClose.dismissed, true, 'Escape with no inner editor/dialog must close VPC Manager');
  assert.equal(rt.vpcHost.isManagerOpen(), false);
  assert.equal(doc.activeElement, triggerBtn, 'closing Manager via Escape must restore opener focus');

  // (d) Also verify fallback !hasEscapeStack path unwinds inner layers one-by-one without double-closing
  const rtNoStack = buildVpcOverlayRuntime({ doc, win, deskBridgeFetchJsonImpl: mockFetch });
  await rtNoStack.vpcHost.openManager({ triggerEl: triggerBtn });
  const fallbackPanel = doc.querySelector('.egd-vpc-manager-panel');
  fallbackPanel.querySelector('button[data-vpc-action="purge"]').click();
  assert.ok(fallbackPanel.querySelector('.egd-vpc-purge-confirm'));
  fallbackPanel.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
  assert.equal(rtNoStack.vpcHost.isManagerOpen(), true, 'fallback Escape must close alertdialog first without closing Manager');
  assert.equal(fallbackPanel.querySelector('.egd-vpc-purge-confirm'), null);
  fallbackPanel.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
  assert.equal(rtNoStack.vpcHost.isManagerOpen(), false, 'second fallback Escape must close Manager');
});

// ============================================================================
// W48-7 (#S59-7): Archived Rail Isolation Under All 6 Manager Actions & In-Flight Locks
// ============================================================================

test('W48-7 (#S59-7): Manager actions never flood rail pill with unrelated archived sessions and enforce in-flight locks against rapid double-click/double-submit', async () => {
  const { doc, win } = createStrictMockDom({ throwOnUnsafeHtmlSink: true });
  const rail = doc.createElement('div');
  rail.id = 'egd-desk-rail';
  const railLeft = doc.createElement('div');
  railLeft.className = 'egd-rail-left';
  rail.appendChild(railLeft);
  doc.body.appendChild(rail);

  const postCalls = [];
  const pendingResolvers = [];
  let deferPosts = false;
  let sessions = [
    { vpcId: 'vpc:active-1', label: '활성 세션 1', status: 'active', leaseRevision: 1, lease: { allowTools: ['file_read'] } },
    { vpcId: 'vpc:active-2', label: '활성 세션 2', status: 'active', leaseRevision: 1, lease: { allowTools: ['file_read'] } },
    { vpcId: 'vpc:arch-hidden', label: '숨겨진 아카이브', status: 'archived', archivedAt: 1700000000000, leaseRevision: 1, lease: { allowTools: [] } },
  ];

  const mockFetch = async (endpoint, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    if (method === 'GET' && endpoint.startsWith('/v1/vpc/sessions')) {
      const includeArch = endpoint.includes('includeArchived=1');
      const list = includeArch ? sessions : sessions.filter((s) => s.status !== 'archived' && s.archivedAt == null);
      return { ok: true, sessions: list.map((s) => ({ ...s })) };
    }
    if (method === 'POST') {
      postCalls.push({ endpoint, body: opts.body || null });
      if (deferPosts) {
        await new Promise((resolve) => pendingResolvers.push(resolve));
      }
      if (endpoint === '/v1/vpc/sessions') {
        const created = {
          vpcId: opts.body.vpcId,
          label: opts.body.label,
          status: 'active',
          leaseRevision: 1,
          lease: opts.body.lease || { allowTools: [] },
        };
        sessions = [...sessions, created];
        return { ok: true, session: created };
      }
      if (endpoint.endsWith('/lease')) {
        return { ok: true };
      }
      if (endpoint.endsWith('/revoke')) {
        const id = decodeURIComponent(endpoint.split('/')[4]);
        sessions = sessions.map((s) => (s.vpcId === id ? { ...s, status: 'revoked', revokedAt: Date.now() } : s));
        return { ok: true };
      }
      if (endpoint.endsWith('/archive')) {
        const id = decodeURIComponent(endpoint.split('/')[4]);
        sessions = sessions.map((s) => (s.vpcId === id ? { ...s, status: 'archived', archivedAt: Date.now() } : s));
        return { ok: true };
      }
      if (endpoint.endsWith('/purge')) {
        const id = decodeURIComponent(endpoint.split('/')[4]);
        sessions = sessions.map((s) => (s.vpcId === id ? { ...s, status: 'purged', transcriptsPurgedAt: Date.now() } : s));
        return { ok: true, notice: VPC_PURGED_SOURCE_NOTICE };
      }
    }
    return { ok: true, receipts: [] };
  };

  const rt = buildVpcOverlayRuntime({ doc, win, deskBridgeFetchJsonImpl: mockFetch });
  await rt.vpcHost.syncFromBridge();
  const railIds = () => railLeft.querySelectorAll('.egd-vpc-host-pill-btn').map((b) => b.getAttribute('data-vpc-host-id'));
  assert.deepEqual(railIds(), [OWNER_HOST_ID, 'vpc:active-1', 'vpc:active-2']);

  await rt.vpcHost.openManager({});
  const panel = doc.querySelector('.egd-vpc-manager-panel');
  assert.ok(panel);

  // (a) Rapid double-submit on Create form fires EXACTLY 1 POST /v1/vpc/sessions and NEVER floods rail with vpc:arch-hidden!
  deferPosts = true;
  panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]').click();
  const createForm = panel.querySelector('.egd-vpc-create-form');
  createForm.querySelector('input[name="label"]').value = '새 격리 PC';
  createForm.querySelector('input[name="slug"]').value = 'created-lock';
  const submitBtn = createForm.querySelector('.egd-vpc-btn-primary');
  assert.ok(submitBtn, 'create submit button must exist');
  createForm.dispatchEvent({ type: 'submit', bubbles: true });
  assert.equal(submitBtn.disabled, true, 'submit button must disable while create POST is in flight');
  createForm.dispatchEvent({ type: 'submit', bubbles: true });
  assert.equal(postCalls.filter((c) => c.endpoint === '/v1/vpc/sessions').length, 1, 'rapid double-submit must fire EXACTLY 1 POST /v1/vpc/sessions');
  while (pendingResolvers.length) pendingResolvers.shift()();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(railIds().includes('vpc:arch-hidden'), false, 'Create action must NOT flood rail pill with unrelated archived session');
  assert.equal(railIds().includes('vpc:created-lock'), true, 'Newly created active session must appear on rail pill');

  // (b) Rapid double-click on Save Lease fires EXACTLY 1 POST /lease and NEVER floods rail with vpc:arch-hidden!
  postCalls.length = 0;
  panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:active-1"] button[data-vpc-action="edit-lease"]').click();
  const saveLeaseBtn = panel.querySelector('.egd-vpc-lease-editor button[data-vpc-action="save-lease"]');
  saveLeaseBtn.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(saveLeaseBtn.disabled, true, 'save-lease button must disable while POST is in flight');
  saveLeaseBtn.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(postCalls.filter((c) => c.endpoint.endsWith('/lease')).length, 1, 'rapid double-click on save-lease must fire EXACTLY 1 POST');
  while (pendingResolvers.length) pendingResolvers.shift()();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(railIds().includes('vpc:arch-hidden'), false, 'Save lease must NOT flood rail pill with unrelated archived session');

  // (c) Rapid double-click on Revoke fires EXACTLY 1 POST /revoke and NEVER floods rail with vpc:arch-hidden!
  postCalls.length = 0;
  const revokeBtn = panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:active-2"] button[data-vpc-action="revoke"]');
  revokeBtn.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(revokeBtn.disabled, true, 'revoke button must disable while POST is in flight');
  revokeBtn.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(postCalls.filter((c) => c.endpoint.endsWith('/revoke')).length, 1, 'rapid double-click on revoke must fire EXACTLY 1 POST');
  while (pendingResolvers.length) pendingResolvers.shift()();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(railIds().includes('vpc:arch-hidden'), false, 'Revoke must NOT flood rail pill with unrelated archived session');

  // (d) Rapid double-click on Archive fires EXACTLY 1 POST /archive and NEVER floods rail with vpc:arch-hidden or newly archived non-active session!
  postCalls.length = 0;
  const archiveBtn = panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:created-lock"] button[data-vpc-action="archive"]');
  archiveBtn.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(archiveBtn.disabled, true, 'archive button must disable while POST is in flight');
  archiveBtn.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(postCalls.filter((c) => c.endpoint.endsWith('/archive')).length, 1, 'rapid double-click on archive must fire EXACTLY 1 POST');
  while (pendingResolvers.length) pendingResolvers.shift()();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(railIds().includes('vpc:arch-hidden'), false, 'Archive must NOT flood rail pill with unrelated archived session');
  assert.equal(railIds().includes('vpc:created-lock'), false, 'Archiving inactive session must remove it from top rail pill');

  // (e) Rapid double-click on Purge Confirm fires EXACTLY 1 POST /purge and NEVER floods rail with vpc:arch-hidden!
  postCalls.length = 0;
  panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:created-lock"] button[data-vpc-action="purge"]').click();
  const purgeConfirmBtn = panel.querySelector('.egd-vpc-purge-confirm button[data-vpc-action="purge-confirm"]');
  purgeConfirmBtn.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(purgeConfirmBtn.disabled, true, 'purge-confirm button must disable while POST is in flight');
  purgeConfirmBtn.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(postCalls.filter((c) => c.endpoint.endsWith('/purge')).length, 1, 'rapid double-click on purge-confirm must fire EXACTLY 1 POST');
  while (pendingResolvers.length) pendingResolvers.shift()();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(railIds().includes('vpc:arch-hidden'), false, 'Purge must NOT flood rail pill with unrelated archived session');

  // (f) Switch to active session keeps vpc:arch-hidden off rail; switch explicitly to vpc:arch-hidden shows ONLY active + vpc:arch-hidden!
  deferPosts = false;
  panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:active-1"] button[data-vpc-action="switch"]').click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(rt.vpcHost.getActiveHost(), 'vpc:active-1');
  assert.equal(railIds().includes('vpc:arch-hidden'), false, 'Switching to active session must NOT flood rail with unrelated archived session');

  panel.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:arch-hidden"] button[data-vpc-action="switch"]').click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(rt.vpcHost.getActiveHost(), 'vpc:arch-hidden');
  assert.equal(railIds().includes('vpc:arch-hidden'), true, 'Switching directly to archived session must include activeHost in rail pill');

  // #A8-3: Switching tabs mid-IME composition on Create tab clears managerImeComposing so Escape still closes modal!
  panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]').click();
  const labelInput = panel.querySelector('input[name="label"]');
  assert.ok(labelInput, 'create tab label input must exist');
  labelInput.dispatchEvent({ type: 'compositionstart', bubbles: true });
  panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="sessions"]').click();
  panel.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
  assert.equal(rt.vpcHost.isManagerOpen(), false, '#A8-3: Escape must close manager cleanly after switching away from mid-composition create input');
});

test('W48-8 (#A8-1): design-bar right-anchored avoidance CSS uses --egd-design-bar-avoid-right and JS sets it for open right Side-Dock', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const css = fs.readFileSync(path.resolve(dir, '../overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  for (const mode of ['top-row', 'bottom-row', 'top-right', 'bottom-right']) {
    const rx = new RegExp(`\\[data-egd-avoid="${mode}"\\][\\s\\S]{0,220}right:\\s*var\\(--egd-design-bar-avoid-right,\\s*14px\\);`);
    assert.match(css, rx, `CSS [data-egd-avoid="${mode}"] must honor --egd-design-bar-avoid-right`);
  }
  const js = fs.readFileSync(path.resolve(dir, '../overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.match(js, /--egd-design-bar-avoid-right/, 'syncDesignBarClearance must manage --egd-design-bar-avoid-right');
});
