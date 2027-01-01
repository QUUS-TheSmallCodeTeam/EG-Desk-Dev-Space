/**
 * egdesk-wave68a-audit14-security-and-resources-fixes.test.mjs
 *
 * Wave 68 Lane 68A — Comprehensive Verification Suite for 14th Independent Blind Audit:
 *   1. P0-1 + P2-6 (`EGDeskVisualAudit.sys.mjs`):
 *      - Linear-time `parseCssColor` + 128-char guard defeats ReDoS in < 5ms.
 *      - WCAG contrast check uses rendered effective font size (`effectiveFontSizePx` /
 *        `effectiveFontPx` / `fontSizePx * svgScale * zoom`) so downscaled SVG text requires 4.5:1.
 *   2. P1-3 + P2-1 + P2-8c (`egdesk-vpc-ontology-bridge.mjs`):
 *      - `expectedGraphHash` and `aboutConceptId` strict validation (reject traversal, secrets,
 *        unbounded/non-string values; allow ASCII + Korean concept slugs).
 *      - `readStateUnlocked()` verifies `fstat.nlink === 1 && isOwnedAndPrivate(..., 0o077)` on the
 *        opened `fd` and strips `__proto__` / `constructor` / `prototype` from loaded JSON.
 *      - `approveProposal()` refreshes `candidateOnly` and `linkedHumanFactIds` from live commit result.
 *   3. P1-4 + P2-2 (`egdesk-desk-cli.mjs` + `egdesk-vpc-http.mjs`):
 *      - CLI `vpc-proposal-approve --note` sends `body.reason` (and preserves `body.note`).
 *      - HTTP `/v1/vpc/proposals/:id/(approve|reject)` accepts `reason` or `note`, prioritizing `reason`.
 *      - HTTP `feed-turn` sanitizes explicit `title` via `sanitizeSnippetString` before SQLite write.
 *   4. P2-3a/d (`egdesk-desk-tools-http.mjs` + `egdesk-desk-mcp-core.mjs`):
 *      - Storyline `dryRun: true` preserves `ok: false` with HTTP 400 when `buildStorylineDryPlan` fails.
 *      - `desk_arrange` MCP schema exposes `frames.items.properties.layerDescription`, keeps 7 tools & <= 8000B rules.
 *   5. P2-5 (`EGDeskCanvasConnectors.sys.mjs`):
 *      - `routeDetourAroundObstacles` pins all 4 outer envelope tracks so dense boards (>= 8 obstacles) detour cleanly.
 *      - Top-side horizontal detours clear an obstacle card's top chrome band when chrome is present.
 *      - `readSafeChromeInsetsCached` stays zero-reflow when unchanged and invalidates on chrome layout changes.
 *   6. P2-8b (`EGDeskCanvasLayout.sys.mjs`):
 *      - `planJointCardCollisionRepair` preserves `pinnedMember` exact coordinates without grid-snapping away.
 *   7. P1-6 (part 1) + P2-7c (`EGDeskEntityFrames.sys.mjs`):
 *      - Collapsed-frame click guard suppresses delayed post-drag clicks via `egdJustDraggedAt` (< 260ms) and clears it.
 *      - Keyboard Enter/Space expand moves focus to `collapseBtn` (`{ preventScroll: true }`).
 *   8. P1-7 (part 1) (`EGDeskLayerStack.sys.mjs`):
 *      - Standing multi-step layers returning `'step'` report `dismissed: true` without dropping the layer.
 *   9. P2-7b (`EGDeskVisualWidgets.sys.mjs`):
 *      - Clickable `.egd-widget-bar-row[role="button"]` inside `.egd-widget-bar-list[role="list"]` is wrapped in `role="listitem"`.
 *  10. P2-8a (`EGDeskOntologyMapV2.sys.mjs`):
 *      - `buildOntologyHumanModel` populates `extractVpcViewMeta(partProv)` on snapshot & world `parts`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import * as VisualAudit from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import * as Connectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as LayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import * as OntologyMapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

import {
  openVpcOntologyProposalStore,
  prepareOntologyProposalFromVpc,
  proposeOntologyFactFromVpc,
} from '../helper/egdesk-vpc-ontology-bridge.mjs';
import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import {
  createLocalLoopbackBrokerTransport,
  createOwnerResourceBroker,
} from '../helper/egdesk-resource-broker.mjs';
import { createVpcHttpHandler } from '../helper/egdesk-vpc-http.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { guardBridgeRequest, readJsonBody, sendJson } from '../helper/codex-bridge-http.mjs';
import { createDeskToolsHttpHandler } from '../helper/egdesk-desk-tools-http.mjs';
import { DESK_MCP_TOOLS } from '../helper/egdesk-desk-mcp-core.mjs';
import {
  EGDESK_GUIDANCE_RULES_BUDGET_BYTES,
  loadEgdeskWorkingRules,
} from '../helper/egdesk-mcp-core.mjs';
import { runDeskCli } from './egdesk-desk-cli.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const BUNDLED_ONTOLOGY_GRAPH = JSON.parse(
  fs.readFileSync(path.join(APP_DIR, 'overlay', 'resources', 'ontology', 'graph.json'), 'utf8'),
);

function makePrivateTmpDir(t, prefix = 'egdesk-w68a-') {
  const baseRoot = process.env.TMPDIR && fs.existsSync(process.env.TMPDIR) ? process.env.TMPDIR : os.tmpdir();
  const raw = fs.mkdtempSync(path.join(baseRoot, prefix));
  const canonical = fs.realpathSync.native(raw);
  fs.chmodSync(canonical, 0o700);
  t.after(() => {
    try {
      const real = fs.existsSync(canonical) ? fs.realpathSync.native(canonical) : canonical;
      assert.ok(path.basename(real).startsWith(prefix));
      fs.rmSync(real, { recursive: true, force: true });
    } catch {}
  });
  return canonical;
}

function makeSeededOntologyStore(t, root) {
  const dbPath = path.join(root, 'ontology.sqlite');
  const store = openOntologyStore({ dbPath });
  store.importGraph(BUNDLED_ONTOLOGY_GRAPH, { replace: true });
  t.after(() => {
    try { store.close(); } catch {}
  });
  return store;
}

async function startVpcServer(t, handlerOpts) {
  let port = 0;
  const handler = createVpcHttpHandler({
    enabled: () => true,
    port: () => port,
    guard: (req) => guardBridgeRequest(req, port),
    send: sendJson,
    readBody: readJsonBody,
    ...handlerOpts,
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    Promise.resolve(handler(req, res, url)).then((handled) => {
      if (!handled && !res.headersSent) {
        sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Not found' });
      }
    }).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, code: 'UNHANDLED', error: String(err?.message || err) });
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  async function request(method, pathname, body = undefined, extraHeaders = {}) {
    const headers = {
      Origin: baseUrl,
      'Sec-Fetch-Site': 'same-origin',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders,
    };
    const rawBody = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers,
      ...(rawBody !== undefined ? { body: rawBody } : {}),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: res.status, ok: res.ok, text, json };
  }
  return { server, port, baseUrl, request };
}

function createRichMockDom({ withResizeObserver = false } = {}) {
  const nodesById = new Map();
  let activeElement = null;
  let gbcrCalls = 0;
  const roInstances = [];

  function makeNode(tag = 'div', ns = null) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const el = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      localName: String(tag || 'div').toLowerCase(),
      namespaceURI: ns,
      id: '',
      type: '',
      hidden: false,
      style: {},
      dataset: {},
      children: [],
      parentNode: null,
      _text: '',
      _rect: null,
      _gbcrCount: 0,
      _focusCalls: [],
      get parentElement() { return el.parentNode; },
      get childElementCount() { return el.children.length; },
      get firstChild() { return el.children[0] || null; },
      get firstElementChild() { return el.children[0] || null; },
      get nextSibling() {
        if (!el.parentNode) return null;
        const i = el.parentNode.children.indexOf(el);
        return i >= 0 ? (el.parentNode.children[i + 1] || null) : null;
      },
      get isConnected() {
        let cur = el;
        while (cur.parentNode) cur = cur.parentNode;
        return cur.tagName === 'HTML';
      },
      get textContent() { return el._text; },
      set textContent(v) { el._text = String(v ?? ''); },
      get className() { return Array.from(classes).join(' '); },
      set className(val) {
        classes.clear();
        for (const p of String(val || '').split(/\s+/).filter(Boolean)) classes.add(p);
      },
      classList: {
        add: (...cs) => { for (const c of cs) if (c) classes.add(c); },
        remove: (...cs) => { for (const c of cs) classes.delete(c); },
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
      },
      setAttribute(k, v) {
        const s = String(v);
        attrs.set(k, s);
        if (k === 'id') { el.id = s; nodesById.set(s, el); }
        if (k === 'class') el.className = s;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          el.dataset[camel] = s;
        }
      },
      getAttribute(k) {
        if (k === 'id') return el.id || null;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k) || (k === 'id' && Boolean(el.id));
      },
      getAttributeNames() { return Array.from(attrs.keys()); },
      removeAttribute(k) {
        attrs.delete(k);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete el.dataset[camel];
        }
      },
      getBoundingClientRect() {
        gbcrCalls += 1;
        el._gbcrCount += 1;
        return el._rect || { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
      },
      focus(opts) {
        activeElement = el;
        el._focusCalls.push(opts ?? null);
      },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = el;
        el.children.push(child);
        if (child.id) nodesById.set(child.id, child);
        return child;
      },
      insertBefore(child, ref) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = el;
        const idx = ref ? el.children.indexOf(ref) : -1;
        if (idx >= 0) el.children.splice(idx, 0, child);
        else el.children.push(child);
        if (child.id) nodesById.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx >= 0) el.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      replaceChildren(...items) {
        for (const c of [...el.children]) c.parentNode = null;
        el.children.length = 0;
        for (const it of items) el.appendChild(it);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const eventObj = {
          target: el,
          currentTarget: el,
          defaultPrevented: false,
          propagationStopped: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this.propagationStopped = true; },
          ...ev,
        };
        let cur = el;
        while (cur && !eventObj.propagationStopped) {
          const fns = cur._listeners?.get(eventObj.type) || [];
          for (const fn of [...fns]) fn(eventObj);
          cur = cur.parentNode;
        }
        return eventObj;
      },
      _listeners: listeners,
      closest(sel) {
        const parts = sel.split(',').map((s) => s.trim().toLowerCase());
        let cur = el;
        while (cur) {
          for (const p of parts) {
            if (p.startsWith('.') && cur.classList.contains(p.slice(1))) return cur;
            if (cur.tagName.toLowerCase() === p) return cur;
          }
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (sel.startsWith('.') && c.classList.contains(sel.slice(1))) out.push(c);
            else if (sel.startsWith('#') && c.id === sel.slice(1)) out.push(c);
            else if (sel.startsWith('[data-testid="') && c.getAttribute('data-testid') === sel.slice(14, -2)) out.push(c);
            else if (c.tagName.toLowerCase() === sel.toLowerCase()) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    };
    return el;
  }

  const documentElement = makeNode('html');
  const body = makeNode('body');
  documentElement.appendChild(body);

  const doc = {
    documentElement,
    body,
    get activeElement() { return activeElement; },
    set activeElement(v) { activeElement = v; },
    createElement: (t) => makeNode(t),
    createElementNS: (ns, t) => makeNode(t, ns),
    getElementById: (id) => {
      const hit = nodesById.get(id);
      if (hit && hit.isConnected) return hit;
      return documentElement.querySelector(`#${id}`);
    },
    querySelector: (s) => documentElement.querySelector(s),
    querySelectorAll: (s) => documentElement.querySelectorAll(s),
  };

  class MockResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = new Set();
      this.disconnected = false;
      roInstances.push(this);
    }
    observe(target) { this.observed.add(target); }
    unobserve(target) { this.observed.delete(target); }
    disconnect() { this.observed.clear(); this.disconnected = true; }
    trigger(entries = []) { if (!this.disconnected) this.cb(entries, this); }
  }

  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    ...(withResizeObserver ? { ResizeObserver: MockResizeObserver } : {}),
    getComputedStyle() { return { display: 'block', visibility: 'visible', opacity: '1' }; },
    addEventListener() {},
    removeEventListener() {},
  };

  return {
    doc,
    win,
    body,
    documentElement,
    roInstances,
    registerId(el) { if (el?.id) nodesById.set(el.id, el); },
    getGbcrCalls: () => gbcrCalls,
    resetGbcrCalls: () => { gbcrCalls = 0; },
  };
}

function segmentIntersectsRect(x1, y1, x2, y2, r, pad = 0) {
  const minX = r.x - pad;
  const maxX = r.x + r.width + pad;
  const minY = r.y - pad;
  const maxY = r.y + r.height + pad;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, x1 - minX) && clip(dx, maxX - x1) && clip(-dy, y1 - minY) && clip(dy, maxY - y1) && t0 <= t1;
}

// ============================================================================
// 1. P0-1 + P2-6 (`EGDeskVisualAudit.sys.mjs`)
// ============================================================================
test('W68A-1 [P0-1 + P2-6]: parseCssColor defeats ReDoS in < 5ms and WCAG contrast uses rendered effective font size', () => {
  // P0-1: Adversarial ReDoS payloads (>128 chars AND <=128 chars exercising regex directly)
  const payloads = [
    `rgb(1${' '.repeat(400)}1${' '.repeat(400)}1!)`,
    `rgb(1${' '.repeat(50)}1${' '.repeat(50)}1!)`,
    `rgba(255${' '.repeat(40)},${' '.repeat(40)}0 0!)`,
    `rgb(1${' '.repeat(35)}2${' '.repeat(35)}3${' '.repeat(30)}!)`,
    'rgb(1, 2, 3)'.padEnd(500, ' '),
    'a'.repeat(5000),
  ];
  for (const evil of payloads) {
    const t0 = performance.now();
    const ratio = VisualAudit.computeWcagContrastRatio(evil, '#ffffff');
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 5, `parseCssColor ReDoS payload took ${elapsedMs.toFixed(2)}ms (must be < 5ms)`);
    if (evil.includes('!')) {
      assert.equal(ratio, null, 'malformed ReDoS input must return null');
    }
  }

  // Valid CSS color formats remain 100% intact
  assert.equal(VisualAudit.computeWcagContrastRatio('#000', '#fff'), 21);
  assert.equal(VisualAudit.computeWcagContrastRatio('rgb(0, 0, 0)', 'rgb(255 255 255)'), 21);
  assert.equal(VisualAudit.computeWcagContrastRatio('rgba(0, 0, 0, 1)', 'rgb(100%, 100%, 100%)'), 21);
  assert.equal(VisualAudit.computeWcagContrastRatio('rgb(0 0 0 / 50%)', '#ffffff'), 3.98);
  assert.equal(VisualAudit.computeWcagContrastRatio(12345, '#ffffff'), null);

  // P2-6: 18px SVG <text> downscaled to 10px at ~3.54:1 contrast (#888888 on #ffffff)
  // MUST require 4.5:1 (normal text), NOT 3.0:1 (large text)!
  const ratioCheck = VisualAudit.computeWcagContrastRatio('#888888', '#ffffff');
  assert.ok(ratioCheck >= 3.0 && ratioCheck < 4.5, `expected mid-contrast 3.0..4.5, got ${ratioCheck}`);

  // (a) Inventory with explicit effectiveFontSizePx: 10
  const downscaledAuditA = VisualAudit.auditVisualRegionGeometry([
    {
      id: 'svg-t1',
      role: 'svg-text',
      tag: 'text',
      text: '축소된 SVG 텍스트',
      rect: { left: 10, top: 10, width: 120, height: 14 },
      fontSizePx: 18,
      svgScale: 0.5556,
      effectiveFontSizePx: 10,
      color: '#888888',
      backgroundColor: '#ffffff',
    },
  ], { strictContrast: true });
  const lowA = downscaledAuditA.defects.find((d) => d.code === 'low_contrast' && d.elementId === 'svg-t1');
  assert.ok(lowA, 'downscaled 18px->10px SVG text (effectiveFontSizePx) MUST fail 4.5:1');
  assert.equal(lowA.requiredRatio, 4.5);

  // (b) Inventory with effectiveFontPx: 10 (alternate field name)
  const downscaledAuditB = VisualAudit.auditVisualRegionGeometry([
    {
      id: 'svg-t2',
      role: 'svg-text',
      tag: 'text',
      text: '축소된 라벨',
      rect: { left: 10, top: 10, width: 120, height: 14 },
      fontSizePx: 18,
      effectiveFontPx: 10,
      color: '#888888',
      backgroundColor: '#ffffff',
    },
  ], { strictContrast: true });
  const lowB = downscaledAuditB.defects.find((d) => d.code === 'low_contrast' && d.elementId === 'svg-t2');
  assert.ok(lowB, 'downscaled 18px->10px SVG text (effectiveFontPx) MUST fail 4.5:1');
  assert.equal(lowB.requiredRatio, 4.5);

  // (c) Inventory with fontSizePx: 18 + svgScale: 0.55 (no precomputed effective field)
  const downscaledAuditC = VisualAudit.auditVisualRegionGeometry([
    {
      id: 'svg-t3',
      role: 'svg-text',
      tag: 'text',
      text: '스케일 계산 텍스트',
      rect: { left: 10, top: 10, width: 120, height: 14 },
      fontSizePx: 18,
      svgScale: 0.55,
      color: '#888888',
      backgroundColor: '#ffffff',
    },
  ], { strictContrast: true });
  assert.ok(
    downscaledAuditC.defects.some((d) => d.code === 'low_contrast' && d.elementId === 'svg-t3' && d.requiredRatio === 4.5),
    'fontSizePx * svgScale downscaled below 18px MUST require 4.5:1',
  );

  // (d) Control: true unscaled 18px text at 3.54:1 STILL passes WCAG AA large-text (>= 3.0:1)
  const trueLargeAudit = VisualAudit.auditVisualRegionGeometry([
    {
      id: 'large-h1',
      role: 'heading',
      tag: 'h2',
      text: '진짜 큰 제목',
      rect: { left: 10, top: 10, width: 160, height: 26 },
      fontSizePx: 18,
      zoom: 1,
      color: '#888888',
      backgroundColor: '#ffffff',
    },
  ], { strictContrast: true });
  assert.equal(
    trueLargeAudit.defects.filter((d) => d.code === 'low_contrast').length,
    0,
    'genuine unscaled 18px text at 3.54:1 must still pass large-text threshold (3.0:1)',
  );
});

// ============================================================================
// 2. P1-3 + P2-1 + P2-8c (`helper/egdesk-vpc-ontology-bridge.mjs`)
// ============================================================================
test('W68A-2 [P1-3 + P2-1 + P2-8c]: ontology bridge validates expectedGraphHash/aboutConceptId, hardens readStateUnlocked fstat+proto, and refreshes candidateOnly/linkedHumanFactIds on approve', (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w68a-bridge-');
  const dataDir = path.join(root, 'data');
  const registry = openVpcSessionRegistry({ dataDir });
  const ontologyStore = makeSeededOntologyStore(t, root);

  const vpc = registry.createSession({
    vpcId: 'vpc:w68a-onto-01',
    label: 'Wave 68A Bridge VPC',
    agentProfileId: 'agent-w68a',
    computeAccount: 'acct:w68a',
    lease: { allowTools: ['ontology_propose'] },
  });

  // Seed a concept with Korean slug ID (e.g. 'w68a-한국어-개념')
  const created = ontologyStore.applyFactNote({
    newConcept: { label: 'W68A 한국어 개념', body: '한국어 슬러그 검증용' },
    label: '자동 초안',
    text: '자동 수집된 초기 사실',
    provenance: { confirmationId: 'w68a-auto-1', auto: true },
  });
  const koreanConceptId = created.aboutConceptId;
  assert.ok(/[^\x00-\x7f]/.test(koreanConceptId), `expected Korean slug concept ID, got ${koreanConceptId}`);

  // P1-3: valid Korean concept ID + valid expectedGraphHash succeeds
  const validPrep = prepareOntologyProposalFromVpc({
    registry,
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    ontologyStore,
    fact: {
      aboutConceptId: ` ${koreanConceptId} `,
      label: '정상 제안',
      text: '정상적인 사실 관찰',
      expectedGraphHash: 'sha256:0123456789abcdef_.-',
    },
  });
  assert.equal(validPrep.ok, true, `expected valid Korean concept ID & hash to pass: ${validPrep.error}`);
  assert.equal(validPrep.cleanAboutConceptId, koreanConceptId);
  assert.equal(validPrep.sanitizedFact.expectedGraphHash, 'sha256:0123456789abcdef_.-');

  // P1-3: invalid expectedGraphHash rejected with 400 INVALID_FACT
  const fakeSecret = `sk-ant-api03-${'A'.repeat(32)}`;
  for (const badHash of [
    { nested: 'object' },
    ['array'],
    12345,
    '',
    'a'.repeat(129),
    'bad hash with spaces',
    'hash\nnewline',
    fakeSecret,
  ]) {
    const res = prepareOntologyProposalFromVpc({
      registry,
      vpcId: vpc.vpcId,
      leaseRevision: vpc.leaseRevision,
      ontologyStore,
      fact: {
        aboutConceptId: koreanConceptId,
        label: '해시 검증',
        text: '본문',
        expectedGraphHash: badHash,
      },
    });
    assert.equal(res.ok, false, `must reject bad expectedGraphHash=${JSON.stringify(badHash)}`);
    assert.equal(res.code, 'INVALID_FACT');
    assert.equal(res.httpStatus, 400);
  }

  // P1-3: invalid aboutConceptId rejected with 400 INVALID_FACT
  for (const badId of [
    '../etc/passwd',
    'concept/slash',
    'concept\\backslash',
    'concept..dots',
    'has space',
    'ctrl\x07char',
    'x'.repeat(129),
    '__proto__',
    'constructor',
    'prototype',
    fakeSecret,
    { evil: 1 },
  ]) {
    const res = prepareOntologyProposalFromVpc({
      registry,
      vpcId: vpc.vpcId,
      leaseRevision: vpc.leaseRevision,
      ontologyStore,
      fact: {
        aboutConceptId: badId,
        label: '아이디 검증',
        text: '본문',
      },
    });
    assert.equal(res.ok, false, `must reject bad aboutConceptId=${JSON.stringify(badId)}`);
    assert.equal(res.code, 'INVALID_FACT');
    assert.equal(res.httpStatus, 400);
  }

  // P2-1: readStateUnlocked() strips prototype pollution keys AND enforces fstat nlink===1 + 0600
  const proposalStore = openVpcOntologyProposalStore({ dataDir });
  const enq = proposalStore.enqueueProposal({
    vpcId: vpc.vpcId,
    vpcLabel: vpc.label,
    leaseRevision: vpc.leaseRevision,
    candidateOnly: false,
    linkedHumanFactIds: [],
    fact: validPrep.sanitizedFact,
  });
  assert.equal(enq.candidateOnly, false);
  assert.deepEqual(enq.linkedHumanFactIds, []);

  // Inject __proto__ / constructor / prototype directly into JSON on disk (0600)
  const rawDisk = JSON.parse(fs.readFileSync(proposalStore.storePath, 'utf8'));
  const poisonedJson = JSON.stringify(rawDisk, null, 2).replace(
    '"status": "pending"',
    '"status": "pending", "__proto__": {"polluted": true}, "constructor": {"prototype": {"x": 1}}, "prototype": {"y": 2}',
  );
  fs.writeFileSync(proposalStore.storePath, poisonedJson, { mode: 0o600 });
  const loadedProp = proposalStore.getProposal(enq.proposalId);
  assert.ok(loadedProp);
  assert.equal(Object.hasOwn(loadedProp, '__proto__'), false, '__proto__ must be stripped on read');
  assert.equal(Object.hasOwn(loadedProp, 'constructor'), false, 'constructor must be stripped on read');
  assert.equal(Object.hasOwn(loadedProp, 'prototype'), false, 'prototype must be stripped on read');
  assert.equal(({}).polluted, undefined, 'Object.prototype must never be polluted');

  // Hardlink (nlink === 2) rejected fail-closed with INVALID_STORE_SCOPE
  const hardlinkPath = path.join(path.dirname(proposalStore.storePath), 'hardlink-copy.json');
  fs.linkSync(proposalStore.storePath, hardlinkPath);
  assert.throws(
    () => proposalStore.listProposals(),
    (err) => err?.code === 'INVALID_STORE_SCOPE' && err?.httpStatus === 403,
    'hardlinked proposal store (nlink > 1) must be rejected',
  );
  fs.unlinkSync(hardlinkPath);

  // Loose permission (0644) rejected fail-closed with INVALID_STORE_SCOPE
  fs.chmodSync(proposalStore.storePath, 0o644);
  assert.throws(
    () => proposalStore.listProposals(),
    (err) => err?.code === 'INVALID_STORE_SCOPE' && err?.httpStatus === 403,
    'world-readable proposal store (0644) must be rejected',
  );
  fs.chmodSync(proposalStore.storePath, 0o600);

  // P2-8c: Add a human-authored fact to koreanConceptId BETWEEN enqueue and approve!
  const midHuman = ontologyStore.applyFactNote({
    aboutConceptId: koreanConceptId,
    label: '사람 확정 사실',
    text: '배포 창구는 화요일 10시다',
    provenance: { confirmationId: 'w68a-human-mid', auto: false },
  });
  const humanFactId = midHuman.nodeId;

  // Now approve the earlier proposal (queued without expectedGraphHash conflict)
  const enq2 = proposalStore.enqueueProposal({
    vpcId: vpc.vpcId,
    vpcLabel: vpc.label,
    leaseRevision: vpc.leaseRevision,
    candidateOnly: false,
    linkedHumanFactIds: [],
    fact: {
      aboutConceptId: koreanConceptId,
      label: '승인 전 사람 사실 추가 테스트',
      text: '가상 PC 관찰 내용',
    },
  });
  assert.equal(enq2.candidateOnly, false);
  assert.deepEqual(enq2.linkedHumanFactIds, []);

  const approved = proposalStore.approveProposal(enq2.proposalId, {
    reason: '최신 상태 반영 승인',
    applyFn: (pending) => proposeOntologyFactFromVpc({
      registry,
      vpcId: pending.vpcId,
      leaseRevision: pending.leaseRevision,
      ontologyStore,
      fact: pending.fact,
      transcriptRef: pending.transcriptRef,
      bypassActiveLeaseCheck: true,
    }),
  });
  assert.equal(approved.ok, true);
  assert.equal(approved.proposal.candidateOnly, true, 'approved proposal must update candidateOnly from live commit');
  assert.deepEqual(approved.proposal.linkedHumanFactIds, [humanFactId], 'approved proposal must update linkedHumanFactIds from live commit');

  // Verify cold reload preserves updated candidateOnly & linkedHumanFactIds
  const reloadedStore = openVpcOntologyProposalStore({ dataDir });
  const reloadedProp = reloadedStore.getProposal(enq2.proposalId);
  assert.equal(reloadedProp.candidateOnly, true);
  assert.deepEqual(reloadedProp.linkedHumanFactIds, [humanFactId]);
});

// ============================================================================
// 3. P1-4 + P2-2 (`scripts/egdesk-desk-cli.mjs` + `helper/egdesk-vpc-http.mjs`)
// ============================================================================
test('W68A-3 [P1-4 + P2-2]: CLI vpc-proposal-approve sends reason, HTTP accepts reason|note (prioritizing reason), and feed-turn sanitizes title before SQLite', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w68a-http-');
  const dataDir = path.join(root, 'data');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(projectDir, { recursive: true, mode: 0o700 });
  const allowedDoc = path.join(projectDir, 'report.txt');
  fs.writeFileSync(allowedDoc, '매출 보고서 요약: 정상 운영 중', { mode: 0o600 });

  const registry = openVpcSessionRegistry({ dataDir });
  const ontologyStore = makeSeededOntologyStore(t, root);
  const broker = createOwnerResourceBroker({ registry });
  const brokerTransport = createLocalLoopbackBrokerTransport(broker);

  const vpc = registry.createSession({
    vpcId: 'vpc:w68a-http-01',
    label: 'Wave 68A HTTP VPC',
    agentProfileId: 'agent-http',
    computeAccount: 'acct:http',
    lease: {
      allowTools: ['ontology_propose', 'file_read'],
      allowPaths: [projectDir],
    },
  });

  const concept = ontologyStore.applyFactNote({
    newConcept: { label: 'W68A HTTP 개념', body: 'HTTP 테스트 개념' },
    label: '초기값',
    text: '테스트 초기 사실',
    provenance: { confirmationId: 'w68a-http-seed', auto: true },
  });

  const srv = await startVpcServer(t, {
    registry,
    broker,
    brokerTransport,
    dataDir,
    getOntologyStore: () => ontologyStore,
  });

  // Helper to enqueue a proposal via HTTP
  const enqueueProp = async (label) => {
    const res = await srv.request('POST', `/v1/vpc/sessions/${encodeURIComponent(vpc.vpcId)}/ontology/proposals`, {
      fact: { aboutConceptId: concept.aboutConceptId, label, text: `${label} 내용` },
    });
    assert.equal(res.status, 202);
    return res.json.proposal.proposalId;
  };

  // (a) CLI unit test: vpc-proposal-approve --note sends body.reason (and preserves body.note)
  const captured = [];
  const mockFetch = async (url, init) => {
    captured.push({ url, method: init?.method, body: init?.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
  };
  let out = '';
  let err = '';
  const rc = await runDeskCli(
    ['vpc-proposal-approve', '--proposal', 'prop-12345678', '--note', 'CLI 검토 완료', '--port', '39218'],
    { stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, fetchImpl: mockFetch },
  );
  assert.equal(rc, 0, `CLI exited ${rc}: ${err}`);
  assert.equal(captured[0].body.reason, 'CLI 검토 완료', 'CLI must send body.reason');
  assert.equal(captured[0].body.note, 'CLI 검토 완료', 'CLI preserves body.note for backward compatibility');

  // (b) Live HTTP round-trip: CLI vpc-proposal-approve --note persists decisionReason via real HTTP handler
  const pCli = await enqueueProp('CLI 라운드트립 제안');
  let liveOut = '';
  const rcLive = await runDeskCli(
    ['vpc-proposal-approve', '--proposal', pCli, '--note', '실제 서버 승인 메모', '--port', String(srv.port)],
    { stdout: { write: (s) => { liveOut += s; } }, stderr: { write: () => {} } },
  );
  assert.equal(rcLive, 0);
  const parsedLive = JSON.parse(liveOut);
  assert.equal(parsedLive.proposal.decisionReason, '실제 서버 승인 메모');

  // (c) HTTP approve with ONLY body.note
  const pNoteOnly = await enqueueProp('노트 단독 승인');
  const noteOnlyRes = await srv.request('POST', `/v1/vpc/proposals/${encodeURIComponent(pNoteOnly)}/approve`, {
    note: '노트 필드 승인',
  });
  assert.equal(noteOnlyRes.status, 200);
  assert.equal(noteOnlyRes.json.proposal.decisionReason, '노트 필드 승인');

  // (d) HTTP approve with BOTH body.reason and body.note -> prioritizes body.reason
  const pBoth = await enqueueProp('사유 우선 승인');
  const bothRes = await srv.request('POST', `/v1/vpc/proposals/${encodeURIComponent(pBoth)}/approve`, {
    reason: '우선 사유',
    note: '보조 노트',
  });
  assert.equal(bothRes.status, 200);
  assert.equal(bothRes.json.proposal.decisionReason, '우선 사유');

  // (e) HTTP approve rejects non-string / NUL note or reason with 400 INVALID_PROPOSAL_ACTION
  const pBad = await enqueueProp('잘못된 입력 검증');
  const badNoteRes = await srv.request('POST', `/v1/vpc/proposals/${encodeURIComponent(pBad)}/approve`, {
    note: { bad: true },
  });
  assert.equal(badNoteRes.status, 400);
  assert.equal(badNoteRes.json.code, 'INVALID_PROPOSAL_ACTION');

  const badReasonNul = await srv.request('POST', `/v1/vpc/proposals/${encodeURIComponent(pBad)}/approve`, {
    reason: 'bad\0nul',
  });
  assert.equal(badReasonNul.status, 400);
  assert.equal(badReasonNul.json.code, 'INVALID_PROPOSAL_ACTION');

  // (f) P2-2: feed-turn sanitizes explicit rawBody.title BEFORE persisting to SQLite!
  const fakeKey = `sk-ant-api03-${'Z'.repeat(32)}`;
  const rawHostPath = '/Users/secretuser/private/keys.pem';
  const feedRes = await srv.request('POST', `/v1/vpc/sessions/${encodeURIComponent(vpc.vpcId)}/chat/feed-turn`, {
    prompt: '보고서 요약해줘',
    tool: 'file_read',
    params: { path: allowedDoc },
    title: `긴급 점검 ${fakeKey} ${rawHostPath}`,
  });
  assert.equal(feedRes.status, 201, `expected 201, got ${feedRes.status}: ${feedRes.text}`);
  assert.equal(feedRes.json.thread.title.includes(fakeKey), false, 'HTTP thread.title must redact secret');
  assert.equal(feedRes.json.thread.title.includes(rawHostPath), false, 'HTTP thread.title must redact host path');

  // Verify raw SQLite row in isolated VPC DB also never stored the unredacted secret or path!
  const db = new DatabaseSync(vpc.transcriptStorePath, { readOnly: true });
  try {
    const row = db
      .prepare('SELECT title FROM threads WHERE client_thread_id = ? OR local_conversation_id = ?')
      .get(feedRes.json.threadId, feedRes.json.threadId);
    assert.ok(row && typeof row.title === 'string');
    assert.equal(row.title.includes(fakeKey), false, 'SQLite threads.title must NOT contain raw secret');
    assert.equal(row.title.includes(rawHostPath), false, 'SQLite threads.title must NOT contain raw host path');
    assert.ok(row.title.includes('[REDACTED]') || row.title.includes('[local-path]'), `expected redaction markers in SQLite title: ${row.title}`);
  } finally {
    db.close();
  }
});

// ============================================================================
// 4. P2-3a/d (`helper/egdesk-desk-tools-http.mjs` + `helper/egdesk-desk-mcp-core.mjs`)
// ============================================================================
test('W68A-4 [P2-3a/d]: storyline dryRun preserves ok:false with HTTP 400 and desk_arrange schema exposes layerDescription', async (t) => {
  // P2-3d: MCP schema check + 7-tool freeze + working rules budget <= 8,000 B
  assert.equal(DESK_MCP_TOOLS.length, 7, 'DESK_MCP_TOOLS must stay frozen at 7 tools');
  const arrangeTool = DESK_MCP_TOOLS.find((tool) => tool.name === 'desk_arrange');
  assert.ok(arrangeTool);
  assert.deepEqual(
    arrangeTool.inputSchema.properties.frames.items.properties.layerDescription,
    { type: 'string' },
    'desk_arrange frames schema must include layerDescription: { type: "string" }',
  );
  const rules = loadEgdeskWorkingRules();
  const rulesTextBytes = rules.sections.reduce((sum, s) => sum + Buffer.byteLength(s.text, 'utf8'), 0);
  const rulesJsonBytes = Buffer.byteLength(JSON.stringify(rules), 'utf8');
  assert.ok(
    rulesTextBytes <= Math.min(8000, EGDESK_GUIDANCE_RULES_BUDGET_BYTES) && rulesJsonBytes <= 8000,
    `loadEgdeskWorkingRules() text=${rulesTextBytes} B, json=${rulesJsonBytes} B (must be <= 8,000 B)`,
  );

  // P2-3a: HTTP /v1/desk/arrange storyline dryRun:true
  let port = 0;
  const handler = createDeskToolsHttpHandler({
    enabled: () => true,
    port: () => port,
    guard: (req) => guardBridgeRequest(req, port),
    send: sendJson,
    readBody: readJsonBody,
    clientCount: () => 0,
    sendAndAwait: async () => ({ ok: true }),
    getOfflineSnapshot: () => ({ cards: [], frames: [], viewport: { width: 1440, height: 900 } }),
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    Promise.resolve(handler(req, res, url)).then((handled) => {
      if (!handled && !res.headersSent) sendJson(res, 404, { ok: false });
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  const postArrange = async (payload) => {
    const res = await fetch(`${baseUrl}/v1/desk/arrange`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        'Sec-Fetch-Site': 'same-origin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    return { status: res.status, json };
  };

  // Failing dryRun (mode:'storyline', dryRun:true with frames only & 0 items/cardIds -> buildStorylineDryPlan returns ok:false)
  const badDry = await postArrange({
    mode: 'storyline',
    template: 'row',
    dryRun: true,
    frames: [{ action: 'collapse', frameId: 'f1' }],
  });
  assert.equal(badDry.status, 400, 'failed storyline dryPlan must return HTTP 400, not 200');
  assert.equal(badDry.json.ok, false, 'failed storyline dryPlan must preserve ok: false');
  assert.equal(badDry.json.dryRun, true);
  assert.equal(badDry.json.live, false);

  // Valid dryRun still returns HTTP 200 & ok: true
  const goodDry = await postArrange({
    mode: 'storyline',
    template: 'row',
    dryRun: true,
    cardIds: ['card-1', 'card-2'],
  });
  assert.equal(goodDry.status, 200);
  assert.equal(goodDry.json.ok, true);
  assert.equal(goodDry.json.dryRun, true);
});

// ============================================================================
// 5. P2-5 (`overlay/resources/EGDeskCanvasConnectors.sys.mjs`)
// ============================================================================
test('W68A-5 [P2-5]: dense >=8 obstacles keep pinned outer envelope tracks, top-side detours clear top chrome band, and safeChromeCache invalidates cleanly', () => {
  // (a) Dense wall of 10 obstacles between Card A and Card C so ALL interior tracks are closer to midRef than outer envelope!
  const cardA = { x: 80, y: 400, width: 220, height: 140 };
  const cardC = { x: 820, y: 400, width: 220, height: 140 };
  const wallObstacles = [];
  // 10 stacked/tightly-spaced obstacle cards spanning y=50..950 between x=360..760
  for (let i = 0; i < 10; i += 1) {
    wallObstacles.push({
      x: 380 + (i % 2) * 140,
      y: 60 + i * 86,
      width: 220,
      height: 82,
    });
  }
  const denseDetour = Connectors.computeCanvasConnectorPath(cardA, cardC, {
    obstacleRects: wallObstacles,
  });
  assert.equal(denseDetour.detoured, true, 'dense 10-obstacle board MUST find outer-envelope detour');
  assert.ok(Array.isArray(denseDetour.pathPoints) && denseDetour.pathPoints.length >= 4);
  for (let i = 0; i < denseDetour.pathPoints.length - 1; i += 1) {
    const p1 = denseDetour.pathPoints[i];
    const p2 = denseDetour.pathPoints[i + 1];
    for (const obs of wallObstacles) {
      assert.equal(
        segmentIntersectsRect(p1.x, p1.y, p2.x, p2.y, obs, 1),
        false,
        `dense detour segment (${p1.x},${p1.y})->(${p2.x},${p2.y}) must not intersect obstacle (${obs.x},${obs.y})`,
      );
    }
  }

  // (b) Top-side horizontal detour avoids obstacle card's top chrome band (32px above card.y) when chrome is present!
  const leftCard = { x: 80, y: 200, width: 220, height: 140 };
  const rightCard = { x: 760, y: 200, width: 220, height: 140 };
  const blockingCard = { x: 400, y: 210, width: 260, height: 160 }; // top chrome sits at y=[178, 210]
  // Put a lower blocker so the connector MUST go OVER the top of blockingCard
  const bottomBlocker = { x: 380, y: 390, width: 300, height: 220 };
  const chromeTopBand = { x: blockingCard.x, y: blockingCard.y - 32, width: blockingCard.width, height: 32 };

  const chromeDetour = Connectors.computeCanvasConnectorPath(leftCard, rightCard, {
    obstacleRects: [blockingCard, bottomBlocker],
    obstacleTopChromePx: 32,
  });
  assert.equal(chromeDetour.detoured, true);
  for (let i = 0; i < chromeDetour.pathPoints.length - 1; i += 1) {
    const p1 = chromeDetour.pathPoints[i];
    const p2 = chromeDetour.pathPoints[i + 1];
    assert.equal(
      segmentIntersectsRect(p1.x, p1.y, p2.x, p2.y, chromeTopBand, 0.5),
      false,
      `top-side detour segment (${p1.x},${p1.y})->(${p2.x},${p2.y}) must clear obstacle top chrome band [178..210]`,
    );
  }

  // (c) Live controller with Layer-2 chrome bar ALSO clears top chrome band AND invalidates safeChromeCache on chrome layout changes
  const dom = createRichMockDom({ withResizeObserver: true });
  const canvasLayer = dom.doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  dom.body.appendChild(canvasLayer);

  const rail = dom.doc.createElement('div');
  rail.id = 'egd-desk-rail';
  rail._rect = { left: 0, top: 0, width: 1440, height: 52, right: 1440, bottom: 52 };
  dom.body.appendChild(rail);
  dom.registerId(rail);

  // Mount Layer-2 card chrome for blockingCard ('cb')
  const l2 = dom.doc.createElement('div');
  l2.id = 'egd-card-chrome-layer';
  const chromeItem = dom.doc.createElement('div');
  chromeItem.className = 'egd-card-chrome-item';
  chromeItem.setAttribute('data-card-id', 'cb');
  const chromeBar = dom.doc.createElement('div');
  chromeBar.className = 'egd-card-chrome-bar';
  chromeItem.appendChild(chromeBar);
  l2.appendChild(chromeItem);
  dom.body.appendChild(l2);
  dom.registerId(l2);

  const elA = dom.doc.createElement('div'); elA.id = 'ca'; canvasLayer.appendChild(elA);
  const elB = dom.doc.createElement('div'); elB.id = 'cb'; canvasLayer.appendChild(elB);
  const elBot = dom.doc.createElement('div'); elBot.id = 'cbot'; canvasLayer.appendChild(elBot);
  const elC = dom.doc.createElement('div'); elC.id = 'cc'; canvasLayer.appendChild(elC);

  const targets = [
    { kind: 'card', id: 'ca', element: elA, rect: leftCard },
    { kind: 'card', id: 'cb', element: elB, rect: blockingCard },
    { kind: 'card', id: 'cbot', element: elBot, rect: bottomBlocker },
    { kind: 'card', id: 'cc', element: elC, rect: rightCard },
  ];
  const ctrl = Connectors.createCanvasConnectorController({
    document: dom.doc,
    window: dom.win,
    canvasLayer,
    getTargetRect: (_k, id) => targets.find((x) => x.id === id)?.rect || null,
    listTargets: () => targets,
    getZoom: () => 1,
    clientToWorld: (x, y) => ({ x, y }),
  });
  ctrl.store.addConnector({ id: 'live-chrome', from: 'ca', to: 'cc', label: '크롬 회피', state: 'active' });
  ctrl.syncAll();

  // Verify live controller path cleared blockingCard's 32px top chrome bar
  const liveD = canvasLayer.querySelector('.egd-desk-connector-path').getAttribute('d');
  const ysInPath = [...liveD.matchAll(/[ML]\s+[-+]?\d+(?:\.\d+)?\s+([-+]?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  const minYInPath = Math.min(...ysInPath);
  assert.ok(minYInPath <= blockingCard.y - 32 - 20, `expected live top detour Y (${minYInPath}) <= ${blockingCard.y - 52} to clear 32px chrome`);

  // Verify safeChromeCache zero-reflow when unchanged
  rail._gbcrCount = 0;
  for (let i = 0; i < 5; i += 1) ctrl.syncAll();
  assert.equal(rail._gbcrCount, 0, 'unchanged ticks perform 0 rail getBoundingClientRect() calls');

  // Mutating rail child count invalidates cache ONCE
  rail._rect = { left: 0, top: 0, width: 1440, height: 84, right: 1440, bottom: 84 };
  rail.appendChild(dom.doc.createElement('button'));
  ctrl.syncAll();
  assert.equal(rail._gbcrCount, 1, 'rail childElementCount change re-measures rail once');
  ctrl.syncAll();
  assert.equal(rail._gbcrCount, 1, 'stays cached after re-measure');

  // ResizeObserver firing invalidates cache ONCE
  assert.ok(dom.roInstances.length >= 1, 'ResizeObserver attached when available');
  dom.roInstances[0].trigger([]);
  ctrl.syncAll();
  assert.equal(rail._gbcrCount, 2, 'ResizeObserver callback invalidates safeChromeCache once');
  ctrl.syncAll();
  assert.equal(rail._gbcrCount, 2);

  // Explicit invalidateSafeChromeCache() invalidates cache ONCE
  ctrl.invalidateSafeChromeCache();
  ctrl.syncAll();
  assert.equal(rail._gbcrCount, 3, 'invalidateSafeChromeCache() re-measures rail once');

  ctrl.dispose();
  assert.equal(dom.roInstances[0].disconnected, true, 'dispose() disconnects ResizeObserver');
});

// ============================================================================
// 6. P2-8b (`overlay/resources/EGDeskCanvasLayout.sys.mjs`)
// ============================================================================
test('W68A-6 [P2-8b]: planJointCardCollisionRepair preserves exact pinnedMember coordinate without grid-snapping away', () => {
  const repairedRow = CanvasLayout.planJointCardCollisionRepair([
    { id: 'pinned-a', x: 103, y: 123, width: 260, height: 180 },
    { id: 'free-b', x: 503, y: 126, width: 260, height: 180 },
  ], {
    gap: 24,
    grid: 8,
    alignTolerance: 16,
    pinnedIds: ['pinned-a'],
  });
  const byId = new Map(repairedRow.placements.map((c) => [c.id, c]));
  assert.equal(byId.get('pinned-a').y, 123, 'pinned card never moves');
  assert.equal(byId.get('free-b').y, 123, 'unpinned row peer aligns to exact pinned y=123 (NOT grid-snapped to 120)');
  assert.equal(byId.get('free-b').x, 504, 'non-pinned-aligned x axis still snaps cleanly to 8px grid');

  const repairedCol = CanvasLayout.planJointCardCollisionRepair([
    { id: 'pinned-top', x: 117, y: 80, width: 260, height: 160 },
    { id: 'free-bot', x: 121, y: 325, width: 260, height: 160 },
  ], {
    gap: 24,
    grid: 8,
    alignTolerance: 16,
    pinnedIds: ['pinned-top'],
  });
  const colById = new Map(repairedCol.placements.map((c) => [c.id, c]));
  assert.equal(colById.get('pinned-top').x, 117);
  assert.equal(colById.get('free-bot').x, 117, 'unpinned column peer aligns to exact pinned x=117 (NOT grid-snapped to 120)');
  assert.equal(colById.get('free-bot').y, 328, 'non-pinned-aligned y axis still snaps to 8px grid');
});

// ============================================================================
// 7. P1-6 (part 1) + P2-7c (`overlay/resources/EGDeskEntityFrames.sys.mjs`)
// ============================================================================
test('W68A-7 [P1-6 + P2-7c]: collapsed-frame click guard uses egdJustDraggedAt (<260ms, cleared on first suppress) and Enter/Space expand focuses collapseBtn', () => {
  const dom = createRichMockDom();
  const container = dom.doc.createElement('div');
  dom.body.appendChild(container);

  const store = EntityFrames.createEntityFrameStore();
  store.hydrate({
    frames: [
      {
        frameId: 'ef-w68a',
        subjectId: 'subj:w68a',
        label: '키보드 및 드래그 가드 프레임',
        bounds: { x: 100, y: 100, width: 320, height: 220 },
        cardIds: ['c1'],
        collapsed: true,
      },
    ],
  });

  const ctrl = EntityFrames.createEntityFrameController(dom.doc, {
    container,
    store,
    autoMacroFold: false,
  });
  ctrl.syncAll();

  const rootEl = container.querySelector('.egd-entity-frame');
  const summaryEl = container.querySelector('.egd-entity-frame-summary');
  const collapseBtn = container.querySelector('.egd-entity-frame-collapse-btn');
  assert.ok(rootEl && summaryEl && collapseBtn);

  // P1-6: Delayed trailing click within < 260ms after egdJustDragged already cleared
  rootEl.dataset.egdJustDraggedAt = String(Date.now() - 40);
  summaryEl.dispatchEvent({ type: 'click' });
  assert.equal(store.getFrame('ef-w68a').collapsed, true, 'click within 260ms of egdJustDraggedAt must be suppressed');
  assert.equal(rootEl.dataset.egdJustDraggedAt, undefined, 'egdJustDraggedAt must be cleared on first suppressed click');

  // Immediate next genuine click expands cleanly
  summaryEl.dispatchEvent({ type: 'click' });
  assert.equal(store.getFrame('ef-w68a').collapsed, false, 'next genuine click expands collapsed frame');

  // Stale egdJustDraggedAt (>= 260ms ago) does NOT suppress a genuine click
  ctrl.toggleCollapse('ef-w68a', true);
  rootEl.dataset.egdJustDraggedAt = String(Date.now() - 500);
  summaryEl.dispatchEvent({ type: 'click' });
  assert.equal(store.getFrame('ef-w68a').collapsed, false, 'stale egdJustDraggedAt (>= 260ms) must allow genuine click');
  assert.equal(rootEl.dataset.egdJustDraggedAt, undefined);

  // P2-7c: Keyboard Enter on collapsed root moves focus cleanly to collapseBtn with { preventScroll: true }
  ctrl.toggleCollapse('ef-w68a', true);
  rootEl.focus();
  collapseBtn._focusCalls.length = 0;
  const enterEv = rootEl.dispatchEvent({ type: 'keydown', key: 'Enter' });
  assert.equal(enterEv.defaultPrevented, true);
  assert.equal(store.getFrame('ef-w68a').collapsed, false);
  assert.equal(dom.doc.activeElement, collapseBtn, 'Enter expand must move focus to collapseBtn');
  assert.deepEqual(collapseBtn._focusCalls, [{ preventScroll: true }]);

  // P2-7c: Keyboard Space on collapsed root ALSO moves focus to collapseBtn
  ctrl.toggleCollapse('ef-w68a', true);
  rootEl.focus();
  collapseBtn._focusCalls.length = 0;
  const spaceEv = rootEl.dispatchEvent({ type: 'keydown', key: ' ' });
  assert.equal(spaceEv.defaultPrevented, true);
  assert.equal(store.getFrame('ef-w68a').collapsed, false);
  assert.equal(dom.doc.activeElement, collapseBtn, 'Space expand must move focus to collapseBtn');
  assert.deepEqual(collapseBtn._focusCalls, [{ preventScroll: true }]);

  ctrl.destroy();
});

// ============================================================================
// 8. P1-7 (part 1) (`overlay/resources/EGDeskLayerStack.sys.mjs`)
// ============================================================================
test('W68A-8 [P1-7]: standing multi-step layer returning "step" reports dismissed:true without dropping layer while false stays refused', () => {
  const stack = LayerStack.createLayerStack({ rank: LayerStack.escapeRank });
  const expandedFrames = ['frame-1', 'frame-2'];

  stack.push({
    id: 'entity-frame-expand',
    kind: 'entity-frame-expand',
    isOpen: () => expandedFrames.length > 0,
    dismiss() {
      expandedFrames.pop();
      return expandedFrames.length > 0 ? 'step' : true;
    },
  });

  const mkEsc = () => ({
    key: 'Escape',
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
  });

  // Step 1: closes frame-2, leaves frame-1 open, returns 'step'
  const r1 = stack.handleEscape(mkEsc());
  assert.equal(r1.handled, true);
  assert.equal(r1.dismissed, true, 'returning "step" must report dismissed: true');
  assert.equal(r1.reason, 'dismissed');
  assert.equal(r1.id, 'entity-frame-expand');
  assert.deepEqual(expandedFrames, ['frame-1']);
  assert.equal(stack.has('entity-frame-expand'), true, 'standing multi-step layer must NOT be dropped');
  assert.equal(stack.size(), 1);

  // Step 2: closes frame-1, now empty, stays registered as standing layer
  const r2 = stack.handleEscape(mkEsc());
  assert.equal(r2.handled, true);
  assert.equal(r2.dismissed, true);
  assert.equal(r2.reason, 'dismissed');
  assert.deepEqual(expandedFrames, []);
  assert.equal(stack.has('entity-frame-expand'), true);
  assert.equal(stack.size(), 0);

  // Step 3: nothing open
  const r3 = stack.handleEscape(mkEsc());
  assert.equal(r3.handled, false);
  assert.equal(r3.reason, 'empty');

  // Verify pop() also returns publicLayer on 'step'
  expandedFrames.push('frame-a', 'frame-b');
  const popped = stack.pop('programmatic');
  assert.deepEqual(popped, { id: 'entity-frame-expand', kind: 'entity-frame-expand' });
  assert.deepEqual(expandedFrames, ['frame-a']);
  assert.equal(stack.has('entity-frame-expand'), true);

  // Control: returning false remains strictly refused (dismissed: false)
  stack.push({
    id: 'refusing-dialog',
    kind: 'confirm',
    isOpen: () => true,
    dismiss: () => false,
  });
  const refused = stack.handleEscape(mkEsc());
  assert.equal(refused.handled, true);
  assert.equal(refused.dismissed, false);
  assert.equal(refused.reason, 'refused');
  assert.equal(stack.has('refusing-dialog'), true);
  stack.remove('refusing-dialog');

  // Control: broken standing layer returning undefined while still open IS still dropped
  stack.push({
    id: 'broken-panel',
    kind: 'panel',
    isOpen: () => true,
    dismiss: () => undefined,
  });
  const broken = stack.handleEscape(mkEsc());
  assert.equal(broken.handled, true);
  assert.equal(broken.dismissed, false);
  assert.equal(broken.reason, 'still-open');
  assert.equal(stack.has('broken-panel'), false, 'broken standing layer must still be dropped');
});

// ============================================================================
// 9. P2-7b (`overlay/resources/EGDeskVisualWidgets.sys.mjs`)
// ============================================================================
test('W68A-9 [P2-7b]: clickable bar rows inside .egd-widget-bar-list[role="list"] have valid listitem > button ARIA hierarchy', () => {
  const dom = createRichMockDom();
  const spotlighted = [];

  const rendered = VisualWidgets.renderVisualWidget(dom.doc, {
    widgetType: 'chart',
    variant: 'bar',
    title: '혼합 클릭 막대 차트',
    unit: '%',
    items: [
      { label: '클릭 가능 항목', value: 78, cardId: 'card-alpha' },
      { label: '정적 항목', value: 42 },
    ],
  }, {
    onSpotlightCard: (cid) => spotlighted.push(cid),
  });
  assert.equal(rendered.ok, true);

  const list = rendered.element.querySelector('.egd-widget-bar-list');
  assert.ok(list);
  assert.equal(list.getAttribute('role'), 'list');
  assert.equal(list.children.length, 2);

  // EVERY direct child of role="list" MUST have role="listitem" (zero direct role="button" children!)
  for (let i = 0; i < list.children.length; i += 1) {
    assert.equal(
      list.children[i].getAttribute('role'),
      'listitem',
      `bar-list child[${i}] must have role="listitem"`,
    );
  }

  // Clickable row keeps .egd-widget-bar-row, role="button", tabindex="0", data-clickable="true", and click/keyboard handlers
  const rows = rendered.element.querySelectorAll('.egd-widget-bar-row');
  assert.equal(rows.length, 2);
  const clickableRow = rows[0];
  const staticRow = rows[1];

  assert.equal(clickableRow.getAttribute('role'), 'button');
  assert.equal(clickableRow.getAttribute('tabindex'), '0');
  assert.equal(clickableRow.getAttribute('data-clickable'), 'true');
  assert.equal(clickableRow.parentNode.getAttribute('role'), 'listitem');
  assert.equal(staticRow.getAttribute('role'), 'listitem');

  clickableRow.dispatchEvent({ type: 'click' });
  clickableRow.dispatchEvent({ type: 'keydown', key: 'Enter' });
  clickableRow.dispatchEvent({ type: 'keydown', key: ' ' });
  assert.deepEqual(spotlighted, ['card-alpha', 'card-alpha', 'card-alpha']);
});

// ============================================================================
// 10. P2-8a (`overlay/resources/EGDeskOntologyMapV2.sys.mjs`)
// ============================================================================
test('W68A-10 [P2-8a]: buildOntologyHumanModel includes extractVpcViewMeta (candidateOnly, recordKind) on snapshot & world parts', () => {
  const vpcMetaProv = {
    originHost: 'vpc:w68a-part-01',
    resourceHost: 'pc:owner',
    candidateOnly: true,
    recordKind: 'vpc_candidate_observation',
    transcriptRef: { threadId: 'thr-part-1', seq: 4 },
  };
  const graph = {
    schemaVersion: 1,
    nodes: [
      { id: 'subj-with-snap', type: 'concept_handle', layer: 'physical', label: '테스트 서버' },
      { id: 'part-gpu', type: 'concept_handle', layer: 'physical', label: 'GPU 모듈', provenance: vpcMetaProv },
      { id: 'subj-no-snap', type: 'world_subject', layer: 'physical', label: '독립 장비' },
      { id: 'fact-no-snap', type: 'world_fact', subjectId: 'subj-no-snap', layer: 'physical', label: '구성 사실', value: '센서 포함' },
      { id: 'part-sensor', type: 'world_part', subjectId: 'subj-no-snap', layer: 'virtual', label: '센서 에이전트', provenance: vpcMetaProv },
    ],
    edges: [
      { id: 'e-no-snap', source: 'fact-no-snap', target: 'part-sensor', relation: 'includes-part', provenance: vpcMetaProv },
    ],
    snapshots: [
      {
        id: 'snap-present-1',
        snapshotId: 'snap-present-1',
        subjectId: 'subj-with-snap',
        timeSlice: 'present',
        status: 'active',
        label: '현재 구성',
        rootRef: 'ref-root',
      },
    ],
    occurrences: [
      { refId: 'ref-root', conceptId: 'subj-with-snap', snapshotId: 'snap-present-1', layer: 'physical' },
      { refId: 'ref-gpu', conceptId: 'part-gpu', snapshotId: 'snap-present-1', parentRef: 'ref-root', layer: 'physical', provenance: vpcMetaProv },
    ],
    referenceEdges: [],
    membrainLog: [
      {
        changeId: 'chg-vpc-part-1',
        at: '2026-12-17T10:00:00.000Z',
        kind: 'part_add',
        aboutConceptId: 'part-gpu',
        provenance: vpcMetaProv,
        added: [{ collection: 'nodes', key: 'part-gpu' }],
      },
      {
        changeId: 'chg-vpc-part-2',
        at: '2026-12-17T10:01:00.000Z',
        kind: 'part_add',
        aboutConceptId: 'part-sensor',
        provenance: vpcMetaProv,
        added: [{ collection: 'nodes', key: 'part-sensor' }],
      },
    ],
  };

  // (a) Snapshot parts in buildOntologyHumanModel match buildOntologyWorldLoopModel
  const humanSnap = OntologyMapV2.buildOntologyHumanModel(graph, { subjectId: 'subj-with-snap' });
  const loopSnap = OntologyMapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'subj-with-snap' });

  const hSnapEntry = humanSnap.focusedTopic.slices.find((s) => s.slice === 'present').entries.find((e) => e.kind === 'snapshot');
  const lSnapEntry = loopSnap.focusedTopic.slices.find((s) => s.slice === 'present').entries.find((e) => e.kind === 'snapshot');
  assert.ok(hSnapEntry && hSnapEntry.parts.length === 1);
  assert.ok(lSnapEntry && lSnapEntry.parts.length === 1);

  assert.equal(hSnapEntry.parts[0].candidateOnly, true, 'human model snapshot part must expose candidateOnly');
  assert.equal(hSnapEntry.parts[0].recordKind, 'vpc_candidate_observation', 'human model snapshot part must expose recordKind');
  assert.equal(hSnapEntry.parts[0].candidateOnly, lSnapEntry.parts[0].candidateOnly);
  assert.equal(hSnapEntry.parts[0].recordKind, lSnapEntry.parts[0].recordKind);
  assert.equal(humanSnap.itemsByKey.get(hSnapEntry.parts[0].itemKey).candidateOnly, true);
  assert.equal(humanSnap.itemsByKey.get(hSnapEntry.parts[0].itemKey).recordKind, 'vpc_candidate_observation');

  // (b) World parts (subject without snapshots) in buildOntologyHumanModel also expose VPC view meta
  const humanNoSnap = OntologyMapV2.buildOntologyHumanModel(graph, { subjectId: 'subj-no-snap' });
  const hPartsEntry = humanNoSnap.focusedTopic.slices.find((s) => s.slice === 'present').entries.find((e) => e.kind === 'parts');
  assert.ok(hPartsEntry && hPartsEntry.parts.length === 1);
  assert.equal(hPartsEntry.parts[0].candidateOnly, true, 'human model world part must expose candidateOnly');
  assert.equal(hPartsEntry.parts[0].recordKind, 'vpc_candidate_observation', 'human model world part must expose recordKind');
  assert.equal(humanNoSnap.itemsByKey.get(hPartsEntry.parts[0].itemKey).candidateOnly, true);

  // (c) 후보 표시만 자리로 옮긴다. 개념을 말한 글은 그 자리의 근거가 아니다.
  const partWith = (membrainLog) => OntologyMapV2.buildOntologyHumanModel({ ...graph, membrainLog }, { subjectId: 'subj-with-snap' })
    .focusedTopic.slices.find((s) => s.slice === 'present').entries.find((e) => e.kind === 'snapshot').parts[0];
  const created = { ...graph.membrainLog[0], provenance: { ...vpcMetaProv, messageSnippet: 'GPU를 달자는 말', conversationId: 'conv-1' } };
  const marked = partWith([created]);
  assert.equal(marked.candidateOnly, true);
  assert.equal(marked.provenance.isSeed, false, 'a candidate must not read as built-in knowledge');
  assert.doesNotMatch(JSON.stringify(marked.provenance), /GPU를 달자는 말|conv-1/);
  // 이미 있던 개념에 붙은 후보 사실, 되돌린 기록, 뒤이은 확인 기록, 자리를 직접 적은 기록은 후보로 만들지 않는다
  const verified = { changeId: 'chg-verified', kind: 'fact_note', aboutConceptId: 'part-gpu', provenance: { ...vpcMetaProv, candidateOnly: false }, added: [] };
  const placed = { changeId: 'chg-placed', kind: 'person_edit', provenance: { roomName: '장비실' }, added: [{ collection: 'occurrences', key: 'ref-gpu' }] };
  for (const [name, log] of Object.entries({
    aboutOnly: [{ ...created, added: [{ collection: 'nodes', key: 'fact-other' }] }],
    reverted: [{ ...created, revertedAt: '2026-12-18T10:00:00.000Z' }],
    verified: [created, verified],
    placed: [created, placed],
  })) assert.equal(partWith(log).candidateOnly, undefined, name);
});
