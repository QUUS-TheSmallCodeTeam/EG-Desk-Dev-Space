/**
 * Wave 61: Power-Loss Torn JSONL Recovery, Corrupt Registry HTTP Hardening,
 * Bridge Timeout / Outage P7 Honesty, SSE Archived VPC Survival,
 * Async Race-Condition Guards, and Sanitizer Precision Hardening (#R61-1..#R61-7).
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';
import { createVpcHttpHandler } from '../helper/egdesk-vpc-http.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const SURFACE_JS = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function makePrivateTmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  return dir;
}

function extractBalancedBlock(source, marker, openChar = '{', closeChar = '}') {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `Marker not found: ${marker}`);
  const openIdx = source.indexOf(openChar, start);
  assert.ok(openIdx >= 0, `Open char ${openChar} not found after ${marker}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  for (let i = openIdx; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i += 1; }
      continue;
    }
    if (inSingle) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '\'') inSingle = false;
      continue;
    }
    if (inDouble) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === '\'') { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced block for ${marker}`);
}

function extractFunctionBody(source, signatureMarker) {
  const start = source.indexOf(signatureMarker);
  assert.ok(start >= 0, `Marker not found: ${signatureMarker}`);
  const openIdx = source.indexOf(') {', start);
  assert.ok(openIdx >= 0, `Function body open not found for: ${signatureMarker}`);
  const bodyBlock = extractBalancedBlock(source.slice(openIdx + 2), '{', '{', '}');
  return source.slice(start, openIdx + 2) + bodyBlock;
}

function extractVpcIife(source) {
  const marker = '  // Calm Virtual PC host state & P15 provenance helper (default pc:owner; zero visual clutter on default owner desk).\n  (() => {';
  const start = source.indexOf(marker);
  assert.ok(start >= 0, 'VPC host IIFE marker not found');
  const bodyStart = source.indexOf('{', start);
  const body = extractBalancedBlock(source.slice(bodyStart), '{', '{', '}');
  return `(() => ${body})();`;
}

function createFakeDom() {
  class FakeEl {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this._text = '';
      this.value = '';
      this.disabled = false;
      this.hidden = false;
      this.checked = false;
      this.type = '';
      this.rows = 0;
      this.placeholder = '';
      this.selected = false;
      this._classes = new Set();
      const self = this;
      this.classList = {
        add(...names) { for (const n of names) if (n) self._classes.add(n); },
        remove(...names) { for (const n of names) self._classes.delete(n); },
        contains(n) { return self._classes.has(n); },
        toggle(n, force) {
          const on = force === undefined ? !self._classes.has(n) : Boolean(force);
          if (on) self._classes.add(n); else self._classes.delete(n);
          return on;
        },
      };
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get firstChild() { return this.children[0] || null; }
    get id() { return this.attrs.get('id') || ''; }
    set id(v) { this.attrs.set('id', String(v || '')); }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this._text = String(v ?? '');
      this.children.length = 0;
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'class') this.className = String(v);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = String(v);
      }
    }
    getAttribute(k) {
      if (k === 'class') return this.className;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    }
    replaceChildren(...nodes) {
      for (const ch of [...this.children]) ch.parentNode = null;
      this.children.length = 0;
      this._text = '';
      for (const n of nodes) this.appendChild(n);
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceWith(node) {
      if (!this.parentNode) return;
      const p = this.parentNode;
      const idx = p.children.indexOf(this);
      if (idx >= 0) {
        if (node.parentNode) node.parentNode.removeChild(node);
        node.parentNode = p;
        p.children.splice(idx, 1, node);
        this.parentNode = null;
      }
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    focus() { doc.activeElement = this; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const arr = this.listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    }
    dispatch(type, ev = {}) {
      const event = { target: this, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
      if (type === 'click' && typeof this.onclick === 'function') this.onclick(event);
    }
    querySelectorAll(sel) {
      const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
      const out = [];
      const matchesOne = (node, s) => {
        if (s.includes(' ')) {
          const toks = s.split(/\s+/);
          if (!matchesOne(node, toks[toks.length - 1])) return false;
          let cur = node.parentNode;
          for (let i = toks.length - 2; i >= 0; i -= 1) {
            while (cur && !matchesOne(cur, toks[i])) cur = cur.parentNode;
            if (!cur) return false;
            cur = cur.parentNode;
          }
          return true;
        }
        if (s.includes('[')) {
          const base = s.slice(0, s.indexOf('['));
          if (base && !matchesOne(node, base)) return false;
          const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
          let m;
          let matchedAny = false;
          while ((m = attrRe.exec(s)) !== null) {
            matchedAny = true;
            const v = node.getAttribute(m[1]);
            if (m[2] === undefined ? v === null : v !== m[2]) return false;
          }
          return matchedAny;
        }
        if (s.startsWith('#')) return node.id === s.slice(1);
        if (s.startsWith('.')) return s.slice(1).split('.').every((c) => node.classList.contains(c));
        return node.tagName.toLowerCase() === s.toLowerCase();
      };
      const walk = (n) => {
        for (const ch of n.children) {
          if (parts.some((p) => matchesOne(ch, p))) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const root = new FakeEl('html');
  const body = new FakeEl('body');
  root.appendChild(body);
  const rail = new FakeEl('div');
  rail.id = 'egd-desk-rail';
  const railLeft = new FakeEl('div');
  railLeft.className = 'egd-rail-left';
  rail.appendChild(railLeft);
  body.appendChild(rail);
  const hud = new FakeEl('div');
  hud.id = 'egd-hud';
  hud.className = 'egd-hud-hidden';
  const hudBody = new FakeEl('div');
  hudBody.id = 'egd-hud-body';
  hud.appendChild(hudBody);
  body.appendChild(hud);

  const doc = {
    documentElement: root,
    body,
    activeElement: null,
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => root.querySelector(`#${id}`),
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
  };
  const winListeners = new Map();
  const win = {
    document: doc,
    setTimeout,
    clearTimeout,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(ev) {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
    },
  };
  return { doc, win, railLeft, hud, hudBody };
}

function buildVpcOverlayRuntime({ doc, win, deskBridgeFetchJsonImpl = null, fetchImpl = null, codexBridgeUrl = null, toggleHudSpy = null } = {}) {
  const iifeBody = extractVpcIife(SURFACE_JS);
  const state = {
    hudOpen: false,
    hudApp: 'chat',
    agenda: { activeAgendaId: 'board-w61' },
    _vpcOpenChatHud: toggleHudSpy || (() => {
      state.hudOpen = true;
      state.hudApp = 'chat';
      doc.getElementById('egd-hud')?.classList.remove('egd-hud-hidden');
    }),
  };
  const ctx = {
    document: doc,
    window: win,
    state,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    AbortController,
    setTimeout,
    clearTimeout,
    Date,
    Number,
    String,
    Array,
    Map,
    Set,
    Object,
    JSON,
    Math,
    encodeURIComponent,
    decodeURIComponent,
    console,
    sanitizeInspectText: (s) => String(s ?? '').trim(),
    ...(deskBridgeFetchJsonImpl ? { deskBridgeFetchJson: deskBridgeFetchJsonImpl } : {}),
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    ...(codexBridgeUrl ? { CODEX_BRIDGE_URL: codexBridgeUrl } : {}),
  };
  vm.runInNewContext(iifeBody, ctx);
  return { vpcHost: state.vpcHost, state };
}

function createMockReq(method, reqUrl, bodyObj = undefined) {
  const chunks = bodyObj === undefined ? [] : [Buffer.from(typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj), 'utf8')];
  const listeners = new Map();
  let ended = false;
  const req = {
    method,
    url: reqUrl,
    headers: { 'content-type': 'application/json' },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
      if (!ended && (ev === 'data' || ev === 'end')) {
        ended = true;
        queueMicrotask(() => {
          for (const ch of chunks) for (const f of listeners.get('data') || []) f(ch);
          for (const f of listeners.get('end') || []) f();
        });
      }
      return req;
    },
    destroy() {},
  };
  return req;
}

function createMockRes() {
  const out = { status: null, headers: {}, bodyText: '', json: null };
  const res = {
    writeHead(status, headers) { out.status = status; out.headers = headers || {}; },
    end(payload = '') {
      out.bodyText = String(payload || '');
      try { out.json = JSON.parse(out.bodyText); } catch {}
    },
  };
  return { res, out };
}

// ============================================================================
// #R61-1: Power-loss torn JSONL truncation auto-repair
// ============================================================================
test('#R61-1: broker repairs torn trailing JSONL without newline on cold boot so post-recovery receipts are never fused or dropped', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w61-r1-');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const vpc = registry.createSession({
    vpcId: 'vpc:w61-power',
    label: 'Power Loss Test VPC',
    agentProfileId: 'qa',
    computeAccount: 'acct:w61',
    lease: { allowTools: ['ontology_read'], allowOntologyScopes: ['project'] },
  });

  // Boot #1: record 2 valid receipts
  const broker1 = createOwnerResourceBroker({
    registry,
    ontologyReader: async () => ({ nodes: [{ id: 'n1', scope: 'project', label: 'ok' }] }),
  });
  const r1 = await broker1.executeFeed({ vpcId: vpc.vpcId, leaseRevision: vpc.leaseRevision, tool: 'ontology_read', params: {} });
  const r2 = await broker1.executeFeed({ vpcId: vpc.vpcId, leaseRevision: vpc.leaseRevision, tool: 'ontology_read', params: {} });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  const receiptsPath = path.join(dataDir, 'vpc-audit', 'audit-receipts.jsonl');
  assert.equal(fs.existsSync(receiptsPath), true);

  // Simulate sudden power loss mid-write: torn JSON fragment with NO trailing newline
  fs.appendFileSync(receiptsPath, '{"receiptId":"rcpt-torn-crash","vpcId":"vpc:w61-power","to', { encoding: 'utf8' });
  assert.equal(fs.readFileSync(receiptsPath, 'utf8').endsWith('\n'), false, 'setup: torn tail has no trailing newline');

  // Boot #2: broker repairs torn file atomically on boot, then records post-recovery receipt #3
  const broker2 = createOwnerResourceBroker({
    registry,
    ontologyReader: async () => ({ nodes: [{ id: 'n1', scope: 'project', label: 'ok' }] }),
  });
  assert.equal(broker2.getAuditReceipts().length, 2, 'Boot #2 loads the 2 intact receipts');
  const repairedOnDisk = fs.readFileSync(receiptsPath, 'utf8');
  assert.equal(repairedOnDisk.endsWith('\n'), true, 'repaired file must end with trailing newline');
  assert.equal(repairedOnDisk.includes('rcpt-torn-crash'), false, 'torn fragment must be removed by atomic repair');
  const st = fs.statSync(receiptsPath);
  assert.equal(st.mode & 0o777, 0o600, 'repaired audit-receipts.jsonl must keep 0600 permissions');
  const leftoverTmp = fs.readdirSync(path.dirname(receiptsPath)).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftoverTmp, [], 'atomic repair must leave zero .tmp files');

  const r3 = await broker2.executeFeed({ vpcId: vpc.vpcId, leaseRevision: vpc.leaseRevision, tool: 'ontology_read', params: {} });
  assert.equal(r3.ok, true);

  // Boot #3: verify post-recovery receipt #3 survived intact on disk!
  const broker3 = createOwnerResourceBroker({ registry });
  const survived = broker3.getAuditReceipts();
  assert.equal(survived.length, 3, 'ALL 3 valid receipts (including first post-recovery receipt) MUST survive next restart');
  assert.ok(survived.some((r) => r.receiptId === r3.receipt.receiptId), 'post-recovery receipt #3 must survive restart');

  // Also test purely-corrupt file (0 valid lines, no trailing newline)
  fs.writeFileSync(receiptsPath, '{"broken-only-line-no-newline', { mode: 0o600 });
  const broker4 = createOwnerResourceBroker({
    registry,
    ontologyReader: async () => ({ nodes: [] }),
  });
  assert.equal(broker4.getAuditReceipts().length, 0);
  const r4 = await broker4.executeFeed({ vpcId: vpc.vpcId, leaseRevision: vpc.leaseRevision, tool: 'ontology_read', params: {} });
  assert.equal(r4.ok, true);
  const broker5 = createOwnerResourceBroker({ registry });
  assert.equal(broker5.getAuditReceipts().length, 1, 'receipt appended after pure-corrupt repair must survive restart');
});

// ============================================================================
// #R61-2: Corrupt registry.json structured 500 across all 4 POST routes
// ============================================================================
test('#R61-2: handleVpcHttp returns structured 500 VPC_REGISTRY_CORRUPT (zero unhandled rejections) across all 4 POST routes when registry.json is corrupt', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w61-r2-');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const ownerDb = path.join(dataDir, 'chat', 'owner.sqlite');
  fs.mkdirSync(path.dirname(ownerDb), { mode: 0o700 });
  fs.writeFileSync(ownerDb, 'placeholder', { mode: 0o600 });

  const registry = openVpcSessionRegistry({ dataDir });
  // Create then corrupt registry.json
  registry.createSession({
    vpcId: 'vpc:w61-corrupt',
    label: 'Corrupt Test',
    agentProfileId: 'qa',
    computeAccount: 'acct:w61',
  });
  const regPath = registry.registryPath;
  assert.ok(regPath && fs.existsSync(regPath), `registryPath must exist: ${regPath}`);
  fs.writeFileSync(regPath, '{"version":1,"sessions":{"vpc:w61-corrupt":TRUNCATED', { mode: 0o600 });

  const broker = createOwnerResourceBroker({ registry });
  const handler = createVpcHttpHandler({
    registry,
    broker,
    dataDir,
    getOwnerChatDbPath: () => ownerDb,
    getOntologyStore: () => ({}),
    send: (res, status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    },
    readBody: async (req) => new Promise((resolve, reject) => {
      const bufs = [];
      req.on('data', (ch) => bufs.push(Buffer.from(ch)));
      req.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(bufs).toString('utf8') || '{}')); } catch (err) { reject(err); }
      });
    }),
  });

  const cases = [
    ['/v1/vpc/migrate-legacy-qa', { dryRun: false, confirmApply: true, vpcId: 'vpc:w61-corrupt', beforeIso: '2026-12-01T00:00:00.000Z' }],
    ['/v1/vpc/sessions/vpc:w61-corrupt/feed', { tool: 'ontology_read', params: {} }],
    ['/v1/vpc/sessions/vpc:w61-corrupt/ontology/propose', { fact: { subject: 's', predicate: 'p', object: 'o' } }],
    ['/v1/vpc/sessions/vpc:w61-corrupt/chat/messages', { role: 'user', text: '안녕' }],
  ];

  for (const [route, payload] of cases) {
    const req = createMockReq('POST', route, payload);
    const { res, out } = createMockRes();
    const handled = await (typeof handler === 'function'
      ? handler(req, res, new URL(`http://127.0.0.1:39218${route}`))
      : handler.handle(req, res, new URL(`http://127.0.0.1:39218${route}`)));
    assert.equal(handled, true, `${route} must be handled`);
    assert.equal(out.status, 500, `${route} must return HTTP 500 on corrupt registry`);
    assert.equal(out.json?.ok, false);
    assert.equal(out.json?.code, 'VPC_REGISTRY_CORRUPT', `${route} must preserve VPC_REGISTRY_CORRUPT error code`);
  }
});

// ============================================================================
// #R61-3: AbortController timeout on deskBridgeFetchJson & vpcBridgeFetch
// ============================================================================
test('#R61-3: deskBridgeFetchJson and vpcBridgeFetch abort hung Bridge sockets via AbortController timeout and handleSubmit restores Korean draft', async () => {
  const deskFetchSrc = extractFunctionBody(SURFACE_JS, '  async function deskBridgeFetchJson(');
  let sawSignal = false;
  let aborted = false;
  const hungFetch = (_url, init) => new Promise((_resolve, reject) => {
    sawSignal = Boolean(init?.signal);
    if (init?.signal) {
      init.signal.addEventListener('abort', () => {
        aborted = true;
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }
  });
  const ctx = {
    AbortController,
    setTimeout,
    clearTimeout,
    BRIDGE_PORT_MODULE: { DEFAULT_BRIDGE_PORT: 39218, bridgeOrigin: (p) => `http://127.0.0.1:${p}` },
    bridgePortOverride: 44123,
    fetch: hungFetch,
  };
  vm.runInNewContext(`${deskFetchSrc}\nthis.deskBridgeFetchJson = deskBridgeFetchJson;`, ctx);

  const t0 = Date.now();
  const timedRes = await ctx.deskBridgeFetchJson('/v1/vpc/sessions', { method: 'GET', timeoutMs: 40 });
  const elapsed = Date.now() - t0;
  assert.equal(sawSignal, true, 'deskBridgeFetchJson must pass AbortSignal to fetch()');
  assert.equal(aborted, true, 'hung fetch must be aborted on timeout');
  assert.equal(timedRes.ok, false);
  assert.equal(timedRes.timedOut, true);
  assert.equal(timedRes.code, 'BRIDGE_TIMEOUT');
  assert.ok(elapsed < 1000, `timeout must finish promptly (took ${elapsed}ms)`);

  // Verify handleSubmit restores Korean draft & clears in-flight lock when vpcBridgeFetch times out
  const dom = createFakeDom();
  let postTimedOut = false;
  const rt = buildVpcOverlayRuntime({
    doc: dom.doc,
    win: dom.win,
    deskBridgeFetchJsonImpl: async (endpoint, opts = {}) => {
      if (endpoint.startsWith('/v1/vpc/sessions') && (opts.method || 'GET') === 'GET' && !endpoint.includes('/threads')) {
        return { ok: true, sessions: [{ vpcId: 'vpc:w61-t', label: '타임아웃 테스트', status: 'active' }] };
      }
      if (endpoint.endsWith('/threads')) return { ok: true, status: 'active', threads: [] };
      if (endpoint.endsWith('/chat/messages')) {
        postTimedOut = true;
        return timedRes;
      }
      return { ok: true };
    },
  });
  await rt.vpcHost.syncFromBridge();
  rt.vpcHost.setActiveHost('vpc:w61-t');
  await rt.vpcHost.chatView.syncDrawer();
  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const input = overlay.querySelector('.egd-vpc-chat-input');
  const sendBtn = overlay.querySelector('.egd-vpc-chat-send-btn');
  const form = overlay.querySelector('.egd-vpc-chat-composer');
  input.value = '브리지 응답 지연 시 한국어 초안 보존 검증';
  form.dispatch('submit');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(postTimedOut, true);
  assert.equal(input.value, '브리지 응답 지연 시 한국어 초안 보존 검증', 'Korean draft MUST be restored after BRIDGE_TIMEOUT');
  assert.equal(sendBtn.disabled, false, 'send button MUST unlock after BRIDGE_TIMEOUT');
  assert.equal(overlay._chatSubmitInFlight, false, 'in-flight lock MUST clear after BRIDGE_TIMEOUT');
  const helperText = overlay.querySelector('.egd-vpc-chat-composer-helper')?.textContent || '';
  assert.match(helperText, /응답 시간이 초과/, `Helper must display honest Korean timeout notice, got: ${helperText}`);
});

// ============================================================================
// #R61-4: VPC Manager P7 honesty on outage + reconnect error banner clear
// ============================================================================
test('#R61-4: VPC Manager shows honest Korean error (never silent empty receipts or raw http-0/503) during Bridge outage and clears error banner on reconnect', async () => {
  const dom = createFakeDom();
  let mode = 'receipts-503';
  const mockBridge = async (endpoint) => {
    if (mode === 'outage-0') {
      return { ok: false, status: 0 };
    }
    if (mode === 'receipts-503') {
      if (endpoint.startsWith('/v1/vpc/sessions')) {
        return { ok: true, sessions: [{ vpcId: 'vpc:w61-m', label: '매니저 테스트', status: 'active' }] };
      }
      if (endpoint.includes('/receipts')) {
        // Simulates deskBridgeFetchJson non-JSON 503 with NO .error field
        return { ok: false, status: 503 };
      }
    }
    if (mode === 'healthy') {
      if (endpoint.startsWith('/v1/vpc/sessions')) {
        return { ok: true, sessions: [{ vpcId: 'vpc:w61-m', label: '매니저 테스트', status: 'active' }] };
      }
      if (endpoint.includes('/receipts')) {
        return {
          ok: true,
          receipts: [{ receiptId: 'rcpt-1', at: Date.now(), vpcId: 'vpc:w61-m', tool: 'file_read', ok: true, bytesFed: 128, redacted: true, targetLabel: 'spec.md' }],
        };
      }
    }
    return { ok: true };
  };

  const rt = buildVpcOverlayRuntime({ doc: dom.doc, win: dom.win, deskBridgeFetchJsonImpl: mockBridge });
  await rt.vpcHost.openManager({ tab: 'receipts' });
  const statusEl = dom.doc.querySelector('.egd-vpc-manager-status');
  const emptyEl = dom.doc.querySelector('.egd-vpc-manager-empty');
  assert.ok(statusEl.textContent.includes('감사 영수증을 불러오지 못했습니다'), `Receipts 503 must show honest Korean error banner, got: "${statusEl.textContent}"`);
  assert.equal(statusEl.textContent.includes('http-'), false, 'Status must never expose raw http-503');
  assert.equal(emptyEl.textContent.includes('없습니다'), false, 'Receipts tab must NOT lie that 0 receipts exist during 503 outage');
  assert.ok(emptyEl.textContent.includes('불러오지 못했습니다'), `Receipts body must show honest failure, got: "${emptyEl.textContent}"`);

  // Full Bridge disconnect (status 0)
  mode = 'outage-0';
  await rt.vpcHost.refreshManager();
  assert.ok(statusEl.textContent.includes('브리지에 연결할 수 없습니다'), `Outage status=0 must show friendly Korean error, got: "${statusEl.textContent}"`);
  assert.equal(statusEl.textContent.includes('http-0'), false, 'Must NEVER leak raw http-0');

  // Bridge reconnects cleanly -> stale red error banner MUST clear automatically!
  mode = 'healthy';
  await rt.vpcHost.refreshManager();
  assert.equal(statusEl.textContent, '', 'Recovered refreshManager MUST clear stale error banner');
  assert.equal(statusEl.classList.contains('is-error'), false, 'Recovered refreshManager MUST clear is-error class');
  assert.equal(dom.doc.querySelectorAll('.egd-vpc-receipts-table tbody tr').length, 1, 'Recovered receipts table must render');
});

// ============================================================================
// #R61-5: Bridge SSE reconnect preserves active archived VPC without flooding rail
// ============================================================================
test('#R61-5: syncFromBridge() with no options (SSE reconnect) preserves active archived VPC without flooding rail with unrelated archived VPCs', async () => {
  const dom = createFakeDom();
  const seenEndpoints = [];
  const allSessions = [
    { vpcId: 'vpc:live-1', label: '활성 VPC', status: 'active' },
    { vpcId: 'vpc:arch-viewing', label: '열람 보관함', status: 'archived', archivedAt: Date.now() - 1000 },
    { vpcId: 'vpc:arch-unrelated', label: '무관 보관함', status: 'archived', archivedAt: Date.now() - 2000 },
  ];
  const mockBridge = async (endpoint) => {
    seenEndpoints.push(endpoint);
    if (endpoint === '/v1/vpc/sessions?includeArchived=1') return { ok: true, sessions: allSessions };
    if (endpoint === '/v1/vpc/sessions') return { ok: true, sessions: allSessions.filter((s) => s.status === 'active') };
    if (endpoint.endsWith('/threads')) return { ok: true, status: 'archived', threads: [] };
    return { ok: true };
  };

  const rt = buildVpcOverlayRuntime({ doc: dom.doc, win: dom.win, deskBridgeFetchJsonImpl: mockBridge });
  await rt.vpcHost.syncFromBridge({ includeArchived: true, railIncludeArchived: true });
  rt.vpcHost.setActiveHost('vpc:arch-viewing');
  assert.equal(rt.vpcHost.getActiveHost(), 'vpc:arch-viewing');

  // Simulate SSE reconnect calling syncFromBridge() with ZERO options (L40486)
  await rt.vpcHost.syncFromBridge();
  assert.equal(rt.vpcHost.getActiveHost(), 'vpc:arch-viewing', 'SSE reconnect MUST NOT evict user from active archived VPC');
  const pillIds = Array.from(dom.railLeft.querySelectorAll('.egd-vpc-host-pill-btn')).map((b) => b.getAttribute('data-vpc-host-id'));
  assert.deepEqual(pillIds, ['pc:owner', 'vpc:live-1', 'vpc:arch-viewing'], 'Rail must keep active + currently viewed archived VPC, excluding unrelated archived VPCs');
});

// ============================================================================
// #R61-6: Async race condition guards (stale sync, purge vs openSource, archived openSource, ABA send, + 새 대화)
// ============================================================================
test('#R61-6: guards prevent stale pre-purge sync/openSource pill resurrection, archived-to-active openSource flash, ABA send clobber, and + 새 대화 race', async () => {
  const dom = createFakeDom();
  let releaseSlowSync = null;
  let releaseSlowOpenSource = null;
  let releaseSlowSend = null;
  let releaseSlowThreads = null;
  let purged = false;

  const mockBridge = async (endpoint, opts = {}) => {
    if (endpoint.startsWith('/v1/vpc/sessions') && (opts.method || 'GET') === 'GET' && !endpoint.includes('/threads')) {
      if (opts._slowTag === 'sync') {
        await new Promise((r) => { releaseSlowSync = r; });
        return { ok: true, sessions: [{ vpcId: 'vpc:race-a', label: 'Race A', status: 'active' }] };
      }
      if (releaseSlowOpenSource === 'ARM') {
        await new Promise((r) => { releaseSlowOpenSource = r; });
        return { ok: true, sessions: [{ vpcId: 'vpc:race-a', label: 'Race A', status: 'active' }] };
      }
      return {
        ok: true,
        sessions: purged
          ? [{ vpcId: 'vpc:race-a', label: 'Race A', status: 'purged', transcriptsPurgedAt: Date.now() }]
          : [
              { vpcId: 'vpc:race-a', label: 'Race A', status: 'active' },
              { vpcId: 'vpc:race-b', label: 'Race B', status: 'active' },
              { vpcId: 'vpc:race-arch', label: 'Race Arch', status: 'archived', archivedAt: Date.now() - 500 },
            ],
      };
    }
    if (endpoint.endsWith('/purge')) {
      purged = true;
      return { ok: true, status: 'purged', notice: '출처 가상 PC 기록이 정리됨' };
    }
    if (endpoint.endsWith('/threads')) {
      if (releaseSlowThreads === 'ARM') {
        await new Promise((r) => { releaseSlowThreads = r; });
        return { ok: true, status: 'active', threads: [{ clientThreadId: 'th-old', title: '오래된 스레드' }] };
      }
      return { ok: true, status: 'active', threads: [{ clientThreadId: 'th-1', title: '스레드 1' }] };
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'user', text: '기존 메시지' }] };
    }
    if (endpoint.endsWith('/chat/messages')) {
      if (releaseSlowSend === 'ARM') {
        await new Promise((r) => { releaseSlowSend = r; });
        return { ok: false, status: 500, error: '지연된 실패' };
      }
      return { ok: true, threadId: 'th-1', messageId: 'msg-ok' };
    }
    return { ok: true };
  };

  const rt = buildVpcOverlayRuntime({ doc: dom.doc, win: dom.win, deskBridgeFetchJsonImpl: mockBridge });

  // (a) Jumping via openSource from archived VPC -> active VPC MUST NOT flash pc:owner or self-invalidate openSourceSeq
  await rt.vpcHost.syncFromBridge({ includeArchived: true, railIncludeArchived: false });
  rt.vpcHost.setActiveHost('vpc:race-arch');
  const hostChangeLog = [];
  dom.win.addEventListener('egd-vpc-host-change', (ev) => hostChangeLog.push(ev.detail.hostId));
  const jumpRes = await rt.vpcHost.chatView.openSource({ vpcId: 'vpc:race-b', threadId: 'th-1' });
  assert.equal(jumpRes.ok, true, `openSource from archived VPC must succeed, got: ${JSON.stringify(jumpRes)}`);
  assert.equal(jumpRes.stale, undefined);
  assert.equal(rt.vpcHost.getActiveHost(), 'vpc:race-b');
  assert.equal(hostChangeLog.includes('pc:owner'), false, 'openSource from archived VPC must NOT flash through pc:owner');

  // (b) ABA host switch (vpc:race-b -> pc:owner -> vpc:race-b) during in-flight sendMessage must NOT inject stale error into overlay #2
  releaseSlowSend = 'ARM';
  const inflightSend = rt.vpcHost.chatView.sendMessage('ABA 메시지', { vpcId: 'vpc:race-b' });
  await new Promise((r) => setTimeout(r, 10));
  rt.vpcHost.setActiveHost('pc:owner');
  await rt.vpcHost.chatView.syncDrawer();
  rt.vpcHost.setActiveHost('vpc:race-b');
  await rt.vpcHost.chatView.syncDrawer();
  const overlay2 = dom.doc.querySelector('.egd-vpc-chat-overlay');
  releaseSlowSend();
  const sendRes = await inflightSend;
  assert.equal(sendRes.stale, true, 'ABA stale sendMessage must be marked stale');
  const helper2 = overlay2.querySelector('.egd-vpc-chat-composer-helper')?.textContent || '';
  assert.equal(helper2.includes('지연된 실패'), false, 'ABA stale send error must NOT leak into newly mounted overlay #2');

  // (c) Clicking "+ 새 대화" invalidates in-flight loadThreads so old messages never overwrite new-thread composer
  releaseSlowThreads = 'ARM';
  const slowLoad = rt.vpcHost.chatView.loadThreads('vpc:race-b');
  await new Promise((r) => setTimeout(r, 10));
  const newBtn = dom.doc.querySelector('.egd-vpc-chat-new-btn');
  newBtn.dispatch('click');
  releaseSlowThreads();
  const slowLoadRes = await slowLoad;
  assert.equal(slowLoadRes.stale, true, '+ 새 대화 click must invalidate in-flight loadThreads');
  assert.equal(rt.vpcHost.chatView.getState().selectedThreadId, null, 'selectedThreadId must stay null for new thread');

  // (d) Stale pre-purge syncFromBridge & openSource from pc:owner MUST NOT re-mount purged vpc:race-a pill
  rt.vpcHost.setActiveHost('pc:owner');
  await rt.vpcHost.chatView.syncDrawer();
  releaseSlowOpenSource = 'ARM';
  const staleOpenP = rt.vpcHost.chatView.openSource({ vpcId: 'vpc:race-a', threadId: 'th-1' });
  await new Promise((r) => setTimeout(r, 10));
  const staleSyncP = rt.vpcHost.syncFromBridge(async () => {
    await new Promise((r) => { releaseSlowSync = r; });
    return { ok: true, json: async () => ({ ok: true, sessions: [{ vpcId: 'vpc:race-a', label: 'Race A', status: 'active' }] }) };
  });
  await new Promise((r) => setTimeout(r, 10));

  // Execute purge via Manager UI
  await rt.vpcHost.openManager({ tab: 'sessions' });
  const purgeBtn = dom.doc.querySelector('[data-vpc-id="vpc:race-a"] [data-vpc-action="purge"]');
  assert.ok(purgeBtn, 'purge button must exist for vpc:race-a');
  purgeBtn.dispatch('click');
  const confirmBtn = dom.doc.querySelector('[data-vpc-action="purge-confirm"]');
  assert.ok(confirmBtn, 'purge confirm button must render');
  confirmBtn.dispatch('click');
  await new Promise((r) => setTimeout(r, 30));

  // Now release both stale pre-purge network responses!
  releaseSlowOpenSource();
  releaseSlowSync();
  const [staleOpenRes, staleSyncRes] = await Promise.all([staleOpenP, staleSyncP]);
  assert.equal(staleOpenRes.stale, true, 'in-flight openSource started from pc:owner must be invalidated by purge');
  assert.equal(staleSyncRes.stale, true, 'in-flight pre-purge syncFromBridge must be discarded as stale');
  assert.equal(rt.vpcHost.getActiveHost(), 'pc:owner', 'activeHost must remain pc:owner after purge');
  assert.equal(dom.railLeft.querySelector('[data-vpc-host-id="vpc:race-a"]'), null, 'purged vpc:race-a pill MUST NOT be re-mounted by stale responses');
});

// ============================================================================
// #R61-7: Sanitizer precision matrix (Korean label-hyphen / NBSP / +82 / floats / timestamps / years / UUIDs)
// ============================================================================
test('#R61-7: EGDeskTextSanitizer redacts Korean label-hyphen/NBSP/+82/foreign-RRN PII while preserving 10k floats, 10k UUIDs, timestamps, and Korean year sequences', () => {
  // 1. Real PII that MUST be redacted
  const mustRedact = [
    ['카드-4111-1111-1111-1111', '4111-1111-1111-1111'],
    ['카드번호는 4111-1111-1111-1111.', '4111-1111-1111-1111'],
    ['-4111-1111-1111-1111', '4111-1111-1111-1111'],
    ['4111\u00A01111\u00A01111\u00A01111', '4111'],
    ['4111\t1111\t1111\t1111', '4111'],
    ['4111  1111  1111  1111', '4111'],
    ['4111-1111 1111-1111', '4111'],
    ['4111-2222-3333-4444', '4111-2222-3333-4444'],
    ['5123456789012345', '5123456789012345'],
    ['9410-1234-5678-9012', '9410-1234-5678-9012'],
    ['연락처-010-1234-5678', '010-1234-5678'],
    ['홍길동-010-1234-5678', '010-1234-5678'],
    ['010-1234-5678-홍길동', '010-1234-5678'],
    ['-010-1234-5678', '010-1234-5678'],
    ['+82-010-1234-5678', '010-1234-5678'],
    ['010-12345678', '010-12345678'],
    ['0101234-5678', '0101234-5678'],
    ['010 1234 5678', '010 1234 5678'],
    ['010.1234.5678', '010.1234.5678'],
    ['주민번호-900101-1234567', '900101-1234567'],
    ['홍길동-900101-1234567', '900101-1234567'],
    ['-900101-1234567', '900101-1234567'],
    ['외국인 950505-5123456', '950505-5123456'],
  ];
  for (const [sample, secret] of mustRedact) {
    const out = TextSanitizer.redactSensitiveText(sample);
    assert.equal(out.includes(secret), false, `PII MUST be redacted in: ${JSON.stringify(sample)} -> ${JSON.stringify(out)}`);
    assert.ok(out.includes('[REDACTED]'), `Expected [REDACTED] for: ${JSON.stringify(sample)} -> ${JSON.stringify(out)}`);
  }

  // 2. Benign non-PII that MUST be preserved verbatim
  const mustPreserve = [
    String(1 / 3),
    String(2 / 3),
    '0.4779922374041127',
    'v0.01012345678',
    '1765953195123456',
    '2026121715331500',
    'https://example.com/trace/1765953195123456',
    'release.2026121715331500.tar.gz',
    '연도별 매출: 2023 2024 2025 2026 (단위: 억)',
    '총 1000 2000 3000 4000원 지출',
    '버전 2024-2025-2026-2027 계획',
    'https://example.com/orders/2026121700012345',
    'https://example.com/archive/202601-1234567',
    'msg-13579024-2468-4123-8ab1-90c456d1234e',
    '13579024-2468-4123-8ab1-90c456d1234e',
    '11111111-1111-4111-8111-111111111111',
    'req-4111-1111-1111-1111-rev2',
    'job-900101-1234567-ok',
    'evt-010-1234-5678-trace',
  ];
  for (const benign of mustPreserve) {
    assert.equal(TextSanitizer.redactSensitiveText(benign), benign, `Benign non-PII MUST NOT be corrupted: ${benign}`);
  }

  // 3. Fuzz 10,000 IEEE-754 floats in (0, 1) and 10,000 random RFC-4122 UUIDs -> 0 corruptions
  let floatCorrupted = 0;
  for (let i = 0; i < 10000; i += 1) {
    const f = String(Math.random());
    if (TextSanitizer.redactSensitiveText(f) !== f) floatCorrupted += 1;
  }
  assert.equal(floatCorrupted, 0, `IEEE-754 floats corrupted: ${floatCorrupted}/10000`);

  let uuidCorrupted = 0;
  for (let i = 0; i < 10000; i += 1) {
    const u = crypto.randomUUID();
    const pref = `msg-${u}`;
    if (TextSanitizer.redactSensitiveText(u) !== u || TextSanitizer.redactSensitiveText(pref) !== pref) {
      uuidCorrupted += 1;
    }
  }
  assert.equal(uuidCorrupted, 0, `Random UUIDs corrupted: ${uuidCorrupted}/10000`);
});

// ============================================================================
// #W61R-1..#W61R-5: 10th Blind Audit micro-fixes
// ============================================================================
test('#W61R-1..#W61R-5: revoked/>12 openSource jump, SSE sync during sendMessage, E.164/+82 & MC 2-series & dot-boundaries, and Manager stale/empty-outage polish', async () => {
  // 1. #W61R-1: openSource to a revoked (non-purged) VPC AND 13th active VPC preserves activeHost & renders transcript
  const dom1 = createFakeDom();
  const thirteenActive = Array.from({ length: 13 }, (_, i) => ({
    vpcId: `vpc:s-${i + 1}`,
    label: `세션 ${i + 1}`,
    status: 'active',
  }));
  const mock1 = async (endpoint) => {
    if (endpoint.startsWith('/v1/vpc/sessions') && !endpoint.includes('/threads')) {
      return {
        ok: true,
        sessions: [
          { vpcId: 'vpc:rev-1', label: '회수된 VPC', status: 'revoked', revokedAt: Date.now() - 1000 },
          ...thirteenActive,
        ],
      };
    }
    if (endpoint.includes('/vpc%3Arev-1/threads') && !endpoint.includes('/history')) {
      return { ok: true, status: 'revoked', threads: [{ clientThreadId: 'th-rev', title: '회수 근거' }] };
    }
    if (endpoint.includes('/vpc%3Arev-1/threads/th-rev/history')) {
      return { ok: true, status: 'revoked', readOnly: true, messages: [{ role: 'assistant', text: '증거 메시지' }] };
    }
    if (endpoint.includes('/vpc%3As-13/threads') && !endpoint.includes('/history')) {
      return { ok: true, status: 'active', threads: [{ clientThreadId: 'th-13', title: '13번째 대화' }] };
    }
    if (endpoint.includes('/vpc%3As-13/threads/th-13/history')) {
      return { ok: true, status: 'active', readOnly: false, messages: [{ role: 'user', text: '13번째 메시지' }] };
    }
    return { ok: true };
  };
  const rt1 = buildVpcOverlayRuntime({ doc: dom1.doc, win: dom1.win, deskBridgeFetchJsonImpl: mock1 });
  const revRes = await rt1.vpcHost.chatView.openSource({ vpcId: 'vpc:rev-1', threadId: 'th-rev' });
  assert.equal(revRes.ok, true);
  assert.equal(rt1.vpcHost.getActiveHost(), 'vpc:rev-1', 'openSource on revoked VPC MUST NOT revert to pc:owner');
  assert.equal(rt1.vpcHost.chatView.getState().mounted, true);
  assert.equal(rt1.vpcHost.chatView.getState().status, 'revoked');
  assert.ok(dom1.doc.querySelector('.egd-vpc-chat-messages')?.textContent.includes('증거 메시지'));

  const s13Res = await rt1.vpcHost.chatView.openSource({ vpcId: 'vpc:s-13', threadId: 'th-13' });
  assert.equal(s13Res.ok, true);
  assert.equal(rt1.vpcHost.getActiveHost(), 'vpc:s-13', 'openSource on 13th session MUST NOT revert to pc:owner');
  assert.ok(dom1.doc.querySelector('.egd-vpc-chat-messages')?.textContent.includes('13번째 메시지'));
  // Subsequent SSE syncFromBridge() MUST NOT evict active 13th session to pc:owner!
  await rt1.vpcHost.syncFromBridge();
  assert.equal(rt1.vpcHost.getActiveHost(), 'vpc:s-13', 'Subsequent syncFromBridge MUST keep active 13th session');
  assert.ok(dom1.railLeft.querySelector('[data-vpc-host-id="vpc:s-13"]'), 'Rail pill must include active 13th session');

  // 2. #W61R-2: background SSE syncFromBridge during in-flight sendMessage neither drops draft on error nor hides sent message on success
  const dom2 = createFakeDom();
  let releasePost = null;
  let postOutcome = 'fail';
  let serverMsgs = [{ role: 'user', text: '이전 메시지' }];
  const mock2 = async (endpoint, opts = {}) => {
    if (endpoint.startsWith('/v1/vpc/sessions') && (opts.method || 'GET') === 'GET' && !endpoint.includes('/threads')) {
      return { ok: true, sessions: [{ vpcId: 'vpc:live-sse', label: '실시간 VPC', status: 'active' }] };
    }
    if (endpoint.endsWith('/threads')) {
      return { ok: true, status: 'active', threads: [{ clientThreadId: 'th-sse', title: 'SSE 스레드' }] };
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [...serverMsgs] };
    }
    if (endpoint.endsWith('/chat/messages')) {
      await new Promise((r) => { releasePost = r; });
      if (postOutcome === 'fail') return { ok: false, status: 500, error: '일시적 오류' };
      serverMsgs = [...serverMsgs, { role: 'user', text: '방금 보낸 새 메시지' }];
      return { ok: true, threadId: 'th-sse', messageId: 'msg-new' };
    }
    return { ok: true };
  };
  const rt2 = buildVpcOverlayRuntime({ doc: dom2.doc, win: dom2.win, deskBridgeFetchJsonImpl: mock2 });
  await rt2.vpcHost.syncFromBridge();
  rt2.vpcHost.setActiveHost('vpc:live-sse');
  await rt2.vpcHost.chatView.syncDrawer();
  const ov2 = dom2.doc.querySelector('.egd-vpc-chat-overlay');
  const inp2 = ov2.querySelector('.egd-vpc-chat-input');
  const form2 = ov2.querySelector('.egd-vpc-chat-composer');

  // (a) POST fails after background SSE syncFromBridge -> draft MUST restore & error MUST show
  postOutcome = 'fail';
  inp2.value = 'SSE 중 전송 실패 초안';
  form2.dispatch('submit');
  await new Promise((r) => setTimeout(r, 10));
  await rt2.vpcHost.syncFromBridge();
  releasePost();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(inp2.value, 'SSE 중 전송 실패 초안', 'background SSE syncFromBridge must NOT drop unsent draft on POST failure');
  assert.ok((ov2.querySelector('.egd-vpc-chat-composer-helper')?.textContent || '').includes('일시적 오류'));

  // Clicking "+ 새 대화" clears pinned send error immediately
  ov2.querySelector('.egd-vpc-chat-new-btn').dispatch('click');
  assert.equal(ov2.querySelector('.egd-vpc-chat-composer-helper')?.getAttribute('data-vpc-send-error'), null, '+ 새 대화 must clear data-vpc-send-error');
  assert.equal((ov2.querySelector('.egd-vpc-chat-composer-helper')?.textContent || '').includes('일시적 오류'), false, '+ 새 대화 must reset helper error text');

  // (b) POST succeeds after background SSE syncFromBridge -> newly sent message MUST render in UI
  postOutcome = 'ok';
  inp2.value = '방금 보낸 새 메시지';
  form2.dispatch('submit');
  await new Promise((r) => setTimeout(r, 10));
  await rt2.vpcHost.syncFromBridge();
  releasePost();
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(ov2.querySelector('.egd-vpc-chat-messages')?.textContent.includes('방금 보낸 새 메시지'), 'newly sent message must appear after background SSE sync');

  // 3. #W61R-3 & #W61R-4: E.164 +82-10 & +82.10 phones, Mastercard 2-series BINs, and leading-dot/mixed-separator boundaries
  for (const [sample, secret] of [
    ['+82-10-1234-5678', '1234-5678'],
    ['+82 10-1234-5678', '1234-5678'],
    ['+82 10 1234 5678', '1234 5678'],
    ['+821012345678', '12345678'],
    ['+82.10.1234.5678', '1234.5678'],
    ['+82.010.1234.5678', '1234.5678'],
    ['2221-0000-0000-0009', '2221-0000-0000-0009'],
    ['2720 1234 5678 9012', '2720 1234 5678 9012'],
    ['2500123456789012', '2500123456789012'],
  ]) {
    const out = TextSanitizer.redactSensitiveText(sample);
    assert.equal(out.includes(secret), false, `Must redact: ${sample} -> ${out}`);
    assert.ok(out.includes('[REDACTED]'));
  }
  for (const benign of [
    'row 010 1234.5678 ms',
    '010\t1234.5678',
    '1.010.1234.5678',
    '010.1234.5678.90',
    '01012345678.5',
    '.01012345678',
    'x=.01012345678',
    '-.01012345678',
    '.3141592653589793',
    '-.4111222233334444',
    '.2500123456789012',
    '.3141 5926 5358 9793',
    '0.3141 5926 5358 9793',
    'ratio 1.4111 2222 3333 4444',
    '2023 2024 2025 2026',
  ]) {
    assert.equal(TextSanitizer.redactSensitiveText(benign), benign, `Must NOT corrupt: ${benign}`);
  }

  // 4. #W61R-5: Manager stale fetchSessions syncs from newer sessionsById (and still renders receipts!), sessions-tab outage P7 copy
  const dom3 = createFakeDom();
  let mode3 = 'outage';
  let releaseSlowMgr = null;
  let mgrCall = 0;
  const mock3 = async (endpoint) => {
    if (mode3 === 'outage') return { ok: false, status: 0 };
    if (mode3 === 'race' && endpoint.startsWith('/v1/vpc/sessions')) {
      mgrCall += 1;
      if (mgrCall === 1) {
        await new Promise((r) => { releaseSlowMgr = r; });
        return { ok: true, sessions: [{ vpcId: 'vpc:stale-p', label: 'Stale', status: 'active' }] };
      }
      return { ok: true, sessions: [{ vpcId: 'vpc:stale-p', label: 'Stale', status: 'purged', transcriptsPurgedAt: Date.now() }] };
    }
    if (endpoint.includes('/receipts')) return { ok: true, receipts: [{ receiptId: 'r-w61', at: Date.now(), vpcId: 'vpc:stale-p', tool: 'file_read', ok: true, bytesFed: 64, redacted: false, targetLabel: 'a.md' }] };
    return { ok: true, sessions: [] };
  };
  const rt3 = buildVpcOverlayRuntime({ doc: dom3.doc, win: dom3.win, deskBridgeFetchJsonImpl: mock3 });
  await rt3.vpcHost.openManager({ tab: 'sessions' });
  const emptySess = dom3.doc.querySelector('.egd-vpc-manager-empty');
  assert.ok(emptySess?.classList.contains('egd-vpc-manager-empty-error'), 'Sessions outage must render error empty state');
  assert.ok(emptySess?.textContent.includes('브리지에 연결할 수 없습니다'), `Expected honest sessions outage copy, got: ${emptySess?.textContent}`);

  // Switch to receipts while already open during outage -> close -> recover -> race stale fetchSessions vs syncFromBridge
  await rt3.vpcHost.openManager({ tab: 'receipts' });
  rt3.vpcHost.closeManager();
  mode3 = 'race';
  const slowMgrP = rt3.vpcHost.openManager({ tab: 'sessions' });
  await new Promise((r) => setTimeout(r, 10));
  // Concurrent newer syncFromBridge resolves with purged status BEFORE slowMgrP's fetchSessions resolves!
  await rt3.vpcHost.syncFromBridge({ includeArchived: true });
  releaseSlowMgr();
  const slowMgrRes = await slowMgrP;
  assert.equal(slowMgrRes.ok, true);
  assert.equal(dom3.doc.querySelector('[data-vpc-id="vpc:stale-p"][data-vpc-status="active"]'), null, 'Stale fetchSessions MUST NOT clobber Manager with pre-purge active session');
  assert.ok(dom3.doc.querySelector('[data-vpc-id="vpc:stale-p"][data-vpc-status="purged"]'), 'Manager MUST sync from newer winning sessionsById and render purged card');

  // 5. Same-host thread switch via syncDrawer({ threadId: 'th-2' }) clears pinned send error AND invalidates in-flight sendMessage on th-1
  postOutcome = 'fail';
  inp2.value = 'th-1 실패 후 동일 호스트 th-2 전환';
  form2.dispatch('submit');
  await new Promise((r) => setTimeout(r, 10));
  releasePost();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(ov2.querySelector('.egd-vpc-chat-composer-helper')?.getAttribute('data-vpc-send-error'), 'true');
  await rt2.vpcHost.chatView.syncDrawer({ threadId: 'th-2' });
  assert.equal(ov2.querySelector('.egd-vpc-chat-composer-helper')?.getAttribute('data-vpc-send-error'), null, 'same-host syncDrawer thread switch must clear pinned send error');
  assert.equal((ov2.querySelector('.egd-vpc-chat-composer-helper')?.textContent || '').includes('일시적 오류'), false);

  postOutcome = 'ok';
  const inflightTh1 = rt2.vpcHost.chatView.sendMessage('th-1 지연 전송', { vpcId: 'vpc:live-sse', threadId: 'th-sse' });
  await new Promise((r) => setTimeout(r, 10));
  await rt2.vpcHost.chatView.syncDrawer({ threadId: 'th-3' });
  releasePost();
  const th1Res = await inflightTh1;
  assert.equal(th1Res.stale, true, 'same-host syncDrawer({ threadId }) switch MUST invalidate in-flight sendMessage');
  assert.equal(rt2.vpcHost.chatView.getState().selectedThreadId, 'th-3', 'in-flight stale sendMessage MUST NOT hijack selectedThreadId back to th-sse');
});

test('W62-1: multi-VPC rail pill (>=4 buttons) shrinks/scrolls inside .egd-rail-left without colliding with .egd-rail-search and scrolls active pill into view', async () => {
  const cssPath = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
  const cssText = fs.readFileSync(cssPath, 'utf8');
  const cssLines = cssText.split('\n');
  const w62Idx = cssLines.findIndex((l) => l.includes('Wave 62 #W62-1'));
  assert.ok(w62Idx >= 17856, `Wave 62 CSS must be appended strictly after Frozen Contract L1..17856 (found at L${w62Idx + 1})`);
  const w62Tail = cssLines.slice(w62Idx).join('\n');
  assert.ok(w62Tail.includes('@media (min-width: 861px)'), 'must cover 861px+ desktop widths');
  assert.ok(w62Tail.includes('.egd-vpc-host-pill:has(.egd-vpc-host-pill-btn:nth-of-type(4))'), 'must only activate when >=3 VPCs (>=4 buttons) are mounted so 1-2 VPC rails keep overflow:visible focus rings');
  assert.ok(w62Tail.includes('flex: 0 1 auto;'), 'must allow pill to shrink inside .egd-rail-left');
  assert.ok(w62Tail.includes('overflow-x: auto;'), 'must scroll horizontally instead of spilling over .egd-rail-search');
  assert.ok(w62Tail.includes('scroll-padding-inline-end: 52px;'), 'must reserve right gutter so active pill is not obscured by sticky manage button');
  assert.ok(w62Tail.includes('position: sticky;'), 'manage button must stay pinned at right edge');
  assert.ok(w62Tail.includes('@media (min-width: 861px) and (max-width: 1199px)'), 'must cap .egd-rail-left on medium 861px..1199px flex band');
  assert.ok(w62Tail.includes('max-width: calc(100% - 424px);'), 'must leave room for .egd-rail-search + .egd-rail-right at 861px..1199px');

  // Behavioral check: when pill overflows horizontally (scrollWidth > clientWidth), renderRailPill & setActiveHost scroll the active button into view
  const sessions = Array.from({ length: 14 }, (_, i) => ({
    vpcId: `vpc:sess-${String(i + 1).padStart(2, '0')}`,
    label: `가상PC ${i + 1}`,
    status: 'active',
    resourceHost: 'pc:owner',
    agentHost: 'vpc:agent',
    leaseRevision: 1,
    lease: { allowTools: ['file_read'] },
  }));
  const deskBridgeFetchJsonImpl = async (endpoint) => {
    if (String(endpoint).includes('/v1/vpc/sessions')) {
      return { ok: true, sessions };
    }
    return { ok: true };
  };
  const dom = createFakeDom();
  const scrolledIds = [];
  const origCreateElement = dom.doc.createElement.bind(dom.doc);
  dom.doc.createElement = (tag) => {
    const el = origCreateElement(tag);
    el.scrollIntoView = (opts) => {
      scrolledIds.push({ id: el.getAttribute?.('data-vpc-host-id') || el.className, opts });
    };
    Object.defineProperty(el, 'scrollWidth', { get: () => (el.className === 'egd-vpc-host-pill' ? 960 : 80), configurable: true });
    Object.defineProperty(el, 'clientWidth', { get: () => (el.className === 'egd-vpc-host-pill' ? 280 : 80), configurable: true });
    return el;
  };
  const rt = buildVpcOverlayRuntime({ doc: dom.doc, win: dom.win, deskBridgeFetchJsonImpl });
  await rt.vpcHost.syncFromBridge({ includeArchived: true, railIncludeArchived: false });
  rt.vpcHost.setActiveHost('vpc:sess-14');
  await rt.vpcHost.syncFromBridge();
  assert.ok(scrolledIds.some((e) => e.id === 'vpc:sess-14' && e.opts?.inline === 'nearest'), `Expected vpc:sess-14 to scrollIntoView({ inline: 'nearest' }), got ${JSON.stringify(scrolledIds)}`);
});
