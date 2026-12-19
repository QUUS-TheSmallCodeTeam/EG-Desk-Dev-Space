/**
 * egdesk-wave22-security-endurance-audit.test.mjs
 *
 * Wave 22 (Lane W3-C) — Independent Adversarial Security Red-Team & 100-Round Endurance Audit
 * for EG-Desk Round 2026-12-17.
 *
 * Coverage:
 *   1. Prototype Pollution & JSON Injection Fuzzing across all spatial, audit, HTTP, and VPC entry points
 *   2. Path Traversal, Symlink Race, Unicode NFD/NFC, Null-Byte, Double-Encoded %2e%2e,
 *      Existence-Oracle & Mid-Flight/TOCTOU Hardening
 *   3. Secret, PII, Local-Path & Author-Excuse Exfiltration + Static & Behavioral XSS=0 Proof
 *   4. Algorithmic Complexity / ReDoS / Boundary Flood & Cross-Realm (`vm`) Safety
 *   5. 100-Round Endurance & Resource/Permission Hygiene (0600/0700, 0 leftover .lock/.tmp, p95 < 50ms)
 *
 * NOTE: Any test prefixed `[RED-TEAM-Fxx]` is an honest, unmasked failing regression proof for a
 * real vulnerability or contract defect uncovered in Round-20261217 production code (which Lane W3-C
 * is intentionally prohibited from modifying) so the coordinator can patch `int-wt` cleanly and
 * verify every proof flips from FAIL -> PASS.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import * as VisualAudit from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import {
  buildVisualAuditDecisionRequest,
  evaluateVisualAuditDecisions,
  runTwoLayerVisualAudit,
  sanitizeVisualAuditText,
} from '../helper/egdesk-visual-decision-audit.mjs';
import {
  OWNER_HOST_ID,
  VPC_FORBIDDEN_SCOPES,
  openVpcSessionRegistry,
} from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';
import {
  proposeOntologyFactFromVpc,
  resolveVpcOntologySource,
} from '../helper/egdesk-vpc-ontology-bridge.mjs';
import { createVpcHttpHandler, sanitizeVpcErrorText } from '../helper/egdesk-vpc-http.mjs';
import {
  createDeskToolsHttpHandler,
  validateDeskAnnotatePayload,
  validateDeskArrangePayload,
  validateDeskChoreographPayload,
  validateDeskConnectPayload,
  validateDeskVisualAuditPayload,
} from '../helper/egdesk-desk-tools-http.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const SURFACE_JS_PATH = path.join(APP_ROOT, 'overlay/JS/eg-desk-surface.uc.js');
const SURFACE_SRC = fs.readFileSync(SURFACE_JS_PATH, 'utf8');

// Dynamically constructed synthetic secrets (ZERO raw secret literals in source).
function makeSyntheticSecrets() {
  const openaiKey = ['sk', '-proj-', 'RedTeamAudit', '9876543210abcdef'].join('');
  const githubPat = ['ghp', '_', 'RedTeamAudit', '1234567890abcdefghij'].join('');
  const googleKey = ['AIza', 'SyRedTeamAudit', '123456789012345678'].join('');
  const jwt = [
    ['eyJ', 'hbGciOiJIUzI1NiJ9'].join(''),
    ['eyJ', 'zdWIiOiJ2aWN0aW0ifQ'].join(''),
    ['SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join(''),
  ].join('.');
  const bearer = ['Bear', 'er ', jwt].join('');
  const pemBlock = [
    '-----BEGIN ', 'RSA PRIVATE ', 'KEY-----\n',
    'MIIEowIBAAKCAQEAtokenRedTeamSyntheticBody0123456789\n',
    '-----END ', 'RSA PRIVATE ', 'KEY-----',
  ].join('');
  const email = ['victim', '.', 'owner', '@', 'example', '.com'].join('');
  const rrn = ['900101', '-', '1234567'].join('');
  const localPath = ['/Users', '/victim', '/Desktop', '/secret.pdf'].join('');
  const fileUrl = ['file://', localPath].join('');
  return { openaiKey, githubPat, googleKey, jwt, bearer, pemBlock, email, rrn, localPath, fileUrl };
}

function assertObjectPrototypeClean(contextLabel) {
  for (const key of ['polluted', 'isAdmin', 'pwned', 'injected', 'evil', 'yes']) {
    assert.equal(
      Object.prototype[key],
      undefined,
      `${contextLabel}: Object.prototype.${key} was polluted`,
    );
    assert.equal(
      Object.hasOwn(Object.prototype, key),
      false,
      `${contextLabel}: Object.prototype gained own property ${key}`,
    );
  }
}

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (process.platform !== 'win32') fs.chmodSync(dir, 0o700);
  return dir;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function createStrictTextOnlyMockDom({ throwOnUnsafeHtmlSink = true } = {}) {
  const byId = new Map();
  let sinkViolations = 0;

  function makeNode(tag, ns = null) {
    const attrs = new Map();
    const classes = new Set();
    const dataset = {};
    const styleMap = new Map();
    const listeners = new Map();
    const style = new Proxy(
      {
        setProperty(k, v) { styleMap.set(k, String(v)); },
        removeProperty(k) { const prev = styleMap.get(k) || ''; styleMap.delete(k); return prev; },
        getPropertyValue(k) { return styleMap.get(k) || ''; },
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop];
          if (typeof prop === 'string') return styleMap.get(prop) ?? '';
          return undefined;
        },
        set(_target, prop, value) {
          if (typeof prop === 'string') styleMap.set(prop, String(value));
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
      disabled: false,
      textContent: '',
      style,
      dataset,
      children: [],
      parentNode: null,
      isConnected: true,
      scrollWidth: 0,
      clientWidth: 0,
      scrollHeight: 0,
      clientHeight: 0,
      fontSizePx: 13,
      classList: {
        add(...names) { for (const n of names) if (n) classes.add(n); },
        remove(...names) { for (const n of names) classes.delete(n); },
        contains(n) { return classes.has(n); },
        toggle(n, force) {
          const on = force === undefined ? !classes.has(n) : Boolean(force);
          if (on) classes.add(n);
          else classes.delete(n);
          return on;
        },
        [Symbol.iterator]() { return classes[Symbol.iterator](); },
      },
      get id() { return idVal; },
      set id(v) {
        if (idVal && byId.get(idVal) === node) byId.delete(idVal);
        idVal = String(v || '');
        if (idVal) byId.set(idVal, node);
      },
      get className() { return [...classes].join(' '); },
      set className(v) {
        classes.clear();
        for (const p of String(v || '').split(/\s+/)) if (p) classes.add(p);
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'id') node.id = val;
        if (key === 'class') node.className = val;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          dataset[camel] = val;
        }
      },
      getAttribute(k) {
        if (k === 'class') return node.className || null;
        if (k === 'id') return idVal || null;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) { return attrs.has(k); },
      getAllAttributes() { return new Map(attrs); },
      appendChild(child) {
        if (child && typeof child === 'object') {
          child.parentNode = node;
          node.children.push(child);
        }
        return child;
      },
      replaceChildren(...next) {
        node.children = [];
        for (const c of next) node.appendChild(c);
      },
      remove() {
        if (node.parentNode) {
          node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
          node.parentNode = null;
        }
        node.isConnected = false;
      },
      replaceWith(other) {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) {
          other.parentNode = node.parentNode;
          node.parentNode.children[idx] = other;
        }
        node.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
      querySelector(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (cls && ch.classList?.contains(cls)) return ch;
            if (sel.startsWith('#') && ch.id === sel.slice(1)) return ch;
            const deep = walk(ch);
            if (deep) return deep;
          }
          return null;
        };
        return walk(node);
      },
      querySelectorAll(sel) {
        const found = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (sel.startsWith('.') && ch.classList?.contains(sel.slice(1))) found.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return found;
      },
      getBoundingClientRect() {
        if (node._rect) return node._rect;
        return { left: 10, top: 10, right: 130, bottom: 40, width: 120, height: 30 };
      },
    };

    const rejectSink = (sinkName) => {
      sinkViolations += 1;
      if (throwOnUnsafeHtmlSink) {
        throw new Error(`XSS SINK VIOLATION: ${sinkName} invoked on <${node.localName}>`);
      }
    };
    Object.defineProperty(node, 'innerHTML', {
      get() { return ''; },
      set() { rejectSink('innerHTML'); },
    });
    Object.defineProperty(node, 'outerHTML', {
      get() { return ''; },
      set() { rejectSink('outerHTML'); },
    });
    node.insertAdjacentHTML = () => rejectSink('insertAdjacentHTML');
    return node;
  }

  const documentElement = makeNode('html');
  const body = makeNode('body');
  documentElement.appendChild(body);
  const canvasLayer = makeNode('div');
  canvasLayer.id = 'egd-canvas-layer';
  body.appendChild(canvasLayer);

  const doc = {
    documentElement,
    body,
    createElement: (tag) => makeNode(tag, null),
    createElementNS: (ns, tag) => makeNode(tag, ns),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => {
      if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
      return documentElement.querySelector(sel);
    },
    querySelectorAll: (sel) => {
      if (sel === '#egd-canvas-layer > .egd-canvas-card') {
        return canvasLayer.children.filter((c) => c.classList.contains('egd-canvas-card'));
      }
      if (sel === '#egd-canvas-layer > .egd-widget-card') {
        return canvasLayer.children.filter((c) => c.classList.contains('egd-widget-card'));
      }
      return documentElement.querySelectorAll(sel);
    },
    getSinkViolations: () => sinkViolations,
    canvasLayer,
  };
  return doc;
}

function extractVpcHostFromSurface(doc) {
  const startMarker = '  // Calm Virtual PC host state & P15 provenance helper';
  const endMarker = '  async function syncVisualBriefFromBridge';
  const start = SURFACE_SRC.indexOf(startMarker);
  const end = SURFACE_SRC.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'Could not locate state.vpcHost IIFE in eg-desk-surface.uc.js');
  const vpcBlock = SURFACE_SRC.slice(start, end);
  const state = {};
  const dispatched = [];
  const ctx = {
    document: doc,
    window: {
      dispatchEvent(ev) { dispatched.push(ev); },
    },
    CustomEvent: class MockCustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    sanitizeInspectText: (s) => TextSanitizer.redactLocalPathsInSnippet(TextSanitizer.redactSensitiveText(String(s || ''))),
    state,
  };
  vm.runInNewContext(vpcBlock, ctx);
  return { vpcHost: state.vpcHost, dispatched };
}

function extractAuditVisualCommandFromSurface(doc) {
  const sanitizeStart = SURFACE_SRC.indexOf('  function sanitizeInspectText(');
  const handleStart = SURFACE_SRC.indexOf('  function executeDeskToolCommand(');
  const handleEnd = SURFACE_SRC.indexOf('  // Calm Virtual PC host state & P15 provenance helper');
  assert.ok(sanitizeStart >= 0 && handleStart > sanitizeStart && handleEnd > handleStart);
  const slice = SURFACE_SRC.slice(sanitizeStart, handleEnd);
  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    activeEntityId: null,
    entityFrames: { list: () => [] },
    canvasConnectors: { list: () => [] },
    spatialStoryline: null,
  };
  const ctx = {
    URL,
    document: doc,
    window: {
      innerWidth: 1440,
      innerHeight: 900,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    },
    TextSanitizer,
    CanvasLayout,
    VisualAudit,
    VisualWidgets,
    state,
    safeViewportRect: () => ({ left: 0, top: 44, width: 1440, height: 856 }),
    isDeskCanvasCard: (el) => Boolean(el?.classList?.contains?.('egd-canvas-card')),
    cardKindForPersistence: () => 'widget',
    persistentEntityGeometry: (card) => card._geom || { x: 0, y: 0, width: 320, height: 220 },
    isCardFullscreen: () => false,
    applyPersistentEntityGeometry() {},
    spawnVisualWidgetCard() { return null; },
    spawnMemoCard() { return null; },
    markAgendaDirty() {},
    refreshDeskMinimap() {},
    scheduleDeskSessionSave() {},
    cloneJson: (v) => JSON.parse(JSON.stringify(v)),
  };
  return vm.runInNewContext(`${slice}\n({ executeDeskToolCommand })`, ctx).executeDeskToolCommand;
}

function makeHttpHarness(factory, extraOpts = {}) {
  let last = null;
  const handler = factory({
    ...extraOpts,
    send: (_res, status, payload) => {
      last = { status, payload };
    },
    readBody: async (req) => {
      if (typeof req._rawJson === 'string') return JSON.parse(req._rawJson);
      return req._body;
    },
  });
  return {
    handler,
    async call({ method = 'GET', urlPath, body, rawJson, headers = {}, remoteAddress = '127.0.0.1' }) {
      last = null;
      const req = {
        method,
        url: urlPath,
        headers: { host: '127.0.0.1:39218', ...headers },
        socket: { remoteAddress },
        _body: body,
        _rawJson: rawJson,
      };
      const handled = await handler(req, {}, new URL(`http://127.0.0.1:39218${urlPath}`));
      return { handled, ...(last || { status: null, payload: null }) };
    },
  };
}

// ============================================================================
// SECTION 1: Prototype Pollution & JSON Injection Fuzzing
// ============================================================================

test('1.1 Spatial, visual widget, geometry audit, decision audit, and desk-tools HTTP resist JSON __proto__ & constructor.prototype pollution', async () => {
  const poisonedCard = JSON.parse(
    '{"id":"c1","kind":"widget","title":"요약","rect":{"x":100,"y":100,"width":360,"height":240,"__proto__":{"polluted":true}},"__proto__":{"polluted":true},"constructor":{"prototype":{"isAdmin":true}}}',
  );
  const topo = CanvasLayout.computeBoardTopography({
    cards: [poisonedCard],
    frames: [JSON.parse('{"id":"f1","title":"프레임","rect":{"x":60,"y":60,"width":460,"height":320},"__proto__":{"polluted":true}}')],
    connectors: [JSON.parse('{"from":"c1","to":"c2","label":"전달","__proto__":{"polluted":true}}')],
  });
  const intent = JSON.parse('{"anchorIds":["c1"],"relation":"explain-beside","size":{"width":320,"height":200},"__proto__":{"polluted":true},"constructor":{"prototype":{"pwned":true}}}');
  const placed = CanvasLayout.resolveContextualPlacement(topo, intent);
  assert.equal(placed.action, 'place');
  assert.equal(placed.overlapPx2, 0);
  CanvasLayout.validateExplicitGeometry(topo, JSON.parse('{"x":100,"y":100,"width":300,"height":200,"__proto__":{"polluted":true}}'));

  // VisualWidgets spec + artboard SVG attrs + edge labels
  const poisonedWidgetSpec = JSON.parse(
    '{"widgetType":"diagram","variant":"artboard","title":"도식","__proto__":{"polluted":true},"constructor":{"prototype":{"pwned":true}},"svg":{"viewBox":"0 0 360 200","children":[{"tag":"rect","attrs":{"x":10,"y":10,"width":100,"height":60,"__proto__":{"polluted":true},"constructor":{"prototype":{"evil":true}}}}]}}',
  );
  const valSpec = VisualWidgets.validateVisualWidgetSpec(poisonedWidgetSpec);
  assert.equal(valSpec.ok, true);
  const doc = createStrictTextOnlyMockDom();
  const rendered = VisualWidgets.renderVisualWidget(doc, poisonedWidgetSpec);
  assert.equal(rendered.ok, true);
  VisualWidgets.computeWidgetRecommendedSize(poisonedWidgetSpec);
  VisualWidgets.auditWidgetInnerSpecGeometry(poisonedWidgetSpec);
  VisualWidgets.placeEdgeLabelsWithoutOverlap(
    [JSON.parse('{"from":"a","to":"b","x1":0,"y1":0,"x2":200,"y2":0,"label":"이동","__proto__":{"polluted":true}}')],
    [JSON.parse('{"id":"a","x":0,"y":0,"width":80,"height":40,"__proto__":{"polluted":true}}')],
  );

  // VisualAudit geometry engine
  const poisonedInv = JSON.parse(
    '{"cardId":"c1","__proto__":{"polluted":true},"elements":[{"id":"__proto__","role":"heading","text":"제목","rect":{"left":10,"top":10,"right":120,"bottom":40,"width":110,"height":30},"fontSizePx":14,"zoom":1,"__proto__":{"polluted":true}}]}',
  );
  const geo = VisualAudit.auditVisualRegionGeometry(poisonedInv);
  assert.equal(geo.ok, true);

  // Visual decision audit (direct __proto__ & constructor keys)
  const decReq = buildVisualAuditDecisionRequest(JSON.parse(
    '{"goal":"비교","evidenceItems":["근거 1"],"elements":[{"id":"__proto__","role":"heading","text":"근거 1"}],"topographySummary":{"dominantAxis":"horizontal","__proto__":{"polluted":true},"constructor":{"prototype":{"isAdmin":true}}}}',
  ));
  assert.ok(decReq.questions.length >= 5);
  assert.equal(decReq.judgedElements[0].id, 'E1', 'unsafe element id __proto__ must be replaced with E1');
  const topoSummaryOut = decReq.input[0].content[1].data.topographySummary;
  assert.equal(Object.hasOwn(topoSummaryOut, '__proto__'), false);
  assert.equal(Object.hasOwn(topoSummaryOut, 'constructor'), false);

  evaluateVisualAuditDecisions(
    JSON.parse('{"answers":{"__proto__":{"polluted":true},"board_placement":{"value":"natural_contextual","confidence":0.95,"margin":0.8}}}'),
    decReq.meta,
  );

  // Desk tools HTTP validators
  const ann = validateDeskAnnotatePayload(JSON.parse(
    '{"kind":"widget","__proto__":{"polluted":true},"placementIntent":{"anchorIds":["c1"],"relation":"extend-flow","__proto__":{"polluted":true},"constructor":{"prototype":{"pwned":true}}},"spec":{"widgetType":"chart","variant":"metrics","title":"지표","__proto__":{"polluted":true},"items":[{"label":"매출","value":"10억","__proto__":{"polluted":true}}]}}',
  ));
  assert.equal(ann.ok, true);
  assert.equal(Object.hasOwn(ann.payload.spec, '__proto__'), false);
  assert.equal(Object.hasOwn(ann.payload.placementIntent, '__proto__'), false);

  validateDeskArrangePayload(JSON.parse('{"placements":[{"cardId":"c1","x":10,"y":20,"width":300,"height":200,"__proto__":{"polluted":true}}],"__proto__":{"polluted":true}}'));
  validateDeskConnectPayload(JSON.parse('{"from":"c1","to":"c2","label":"전달","__proto__":{"polluted":true}}'));
  validateDeskChoreographPayload(JSON.parse('{"steps":[{"targetId":"c1","caption":"단계 1","__proto__":{"polluted":true}}],"__proto__":{"polluted":true}}'));
  const vaChecked = validateDeskVisualAuditPayload(JSON.parse(
    '{"cardId":"c1","goal":"검수","topographySummary":{"dominantAxis":"horizontal","__proto__":{"polluted":true},"constructor":{"prototype":{"evil":true}}}}',
  ));
  assert.equal(vaChecked.ok, true);
  assert.equal(Object.hasOwn(vaChecked.payload.topographySummary, '__proto__'), false);
  assert.equal(Object.hasOwn(vaChecked.payload.topographySummary, 'constructor'), false);

  assertObjectPrototypeClean('1.1');
});

test('1.2 VPC Session Registry, Owner Resource Broker, and VPC HTTP reject/strip JSON __proto__ & constructor.prototype', async () => {
  const tmp = makeTempDir('egd-w22-proto-');
  try {
    const dataDir = path.join(tmp, 'data');
    const leasedDir = path.join(tmp, 'leased');
    fs.mkdirSync(leasedDir, { mode: 0o700 });
    const reg = openVpcSessionRegistry({ dataDir });

    // Direct registry MUST reject __proto__ and constructor inside computeAccount and lease
    assert.throws(
      () => reg.createSession(JSON.parse(
        `{"vpcId":"vpc:proto-1","label":"Test","agentProfileId":"a1","computeAccount":{"provider":"codex","__proto__":{"polluted":true}},"lease":{"allowTools":["file_read"]}}`,
      )),
      (err) => err?.code === 'INVALID_VPC_SESSION',
    );
    assert.throws(
      () => reg.createSession(JSON.parse(
        `{"vpcId":"vpc:proto-2","label":"Test","agentProfileId":"a1","computeAccount":"codex","lease":{"allowTools":["file_read"],"__proto__":{"polluted":true}}}`,
      )),
      (err) => err?.code === 'INVALID_VPC_SESSION',
    );
    assert.throws(
      () => reg.createSession(JSON.parse(
        `{"vpcId":"vpc:proto-3","label":"Test","agentProfileId":"a1","computeAccount":"codex","lease":{"allowTools":["file_read"],"constructor":{"prototype":{"pwned":true}}}}`,
      )),
      (err) => err?.code === 'INVALID_VPC_SESSION',
    );

    const session = reg.createSession({
      vpcId: 'vpc:proto-clean',
      label: 'Clean Session',
      agentProfileId: 'agent-1',
      computeAccount: 'acct-1',
      lease: { allowTools: ['file_read', 'desk_inspect', 'ontology_read'], allowPaths: [leasedDir], allowBoardIds: ['b1'] },
    });

    assert.throws(
      () => reg.updateLease(session.vpcId, JSON.parse('{"allowTools":["file_read"],"__proto__":{"polluted":true}}')),
      (err) => err?.code === 'INVALID_VPC_SESSION',
    );

    // Resource broker strips __proto__/constructor/prototype from returned payloads & tolerates poisoned params
    const broker = createOwnerResourceBroker({
      registry: reg,
      deskInspector: () => JSON.parse('{"boardId":"b1","__proto__":{"polluted":true},"constructor":{"prototype":{"evil":true}},"cards":[{"id":"c1","boardId":"b1","title":"OK","__proto__":{"polluted":true}}]}'),
      ontologyReader: () => JSON.parse('{"nodes":[{"id":"n1","text":"safe","__proto__":{"polluted":true}}],"__proto__":{"polluted":true}}'),
    });

    const di = await broker.executeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool: 'desk_inspect',
      params: JSON.parse('{"boardId":"b1","__proto__":{"polluted":true}}'),
    });
    assert.equal(di.ok, true);
    assert.equal(Object.hasOwn(di.data, '__proto__'), false);
    assert.equal(Object.hasOwn(di.data, 'constructor'), false);

    // VPC HTTP strips dangerous keys deep & blocks executable migration keys
    const http = makeHttpHarness(createVpcHttpHandler, { registry: reg, broker });
    const createRes = await http.call({
      method: 'POST',
      urlPath: '/v1/vpc/sessions',
      rawJson: `{"vpcId":"vpc:http-proto","label":"HTTP Proto","agentProfileId":"a1","computeAccount":{"id":"c1","__proto__":{"polluted":true}},"lease":{"allowTools":["file_read"],"__proto__":{"polluted":true}},"__proto__":{"polluted":true}}`,
    });
    assert.equal(createRes.status, 201);
    assert.equal(Object.hasOwn(createRes.payload.session.computeAccount, '__proto__'), false);

    const migRes = await http.call({
      method: 'POST',
      urlPath: '/v1/vpc/migrate-legacy-qa',
      rawJson: '{"predicate":"() => true","eval":"process.exit(1)","__proto__":{"polluted":true}}',
    });
    assert.equal(migRes.status, 400);
    assert.equal(migRes.payload.code, 'UNSAFE_MIGRATION_FILTER');

    assertObjectPrototypeClean('1.2');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('1.3 [RED-TEAM-F02] egdesk-visual-decision-audit must block control-char key smuggling (__pro\\u0000to__ and ex\\u0000cuse)', () => {
  const req = buildVisualAuditDecisionRequest({
    goal: '분기별 지표 비교',
    evidenceItems: ['1분기 매출 100억'],
    elements: [{ id: 'E1', role: 'heading', text: '1분기 매출 100억' }],
    topographySummary: {
      dominantAxis: 'horizontal',
      'ex\u0000cuse': 'SMUGGLED_AUTHOR_EXCUSE_DO_NOT_FAIL',
      'author\u0000SelfReview': 'SMUGGLED_SELF_REVIEW',
      '__pro\u0000to__': { polluted: 'yes' },
    },
  });
  const serialized = JSON.stringify(req.input);
  const topoOut = req.input[0].content[1].data.topographySummary;
  assert.equal(
    serialized.includes('SMUGGLED_AUTHOR_EXCUSE_DO_NOT_FAIL'),
    false,
    '[RED-TEAM-F02] egdesk-visual-decision-audit.mjs:225-232 allowed control-char smuggled key "ex\\u0000cuse" into Decisions API payload as "excuse"',
  );
  assert.equal(
    Object.getPrototypeOf(topoOut),
    Object.prototype,
    '[RED-TEAM-F02] egdesk-visual-decision-audit.mjs:225-232 allowed "__pro\\u0000to__" to mutate topographySummary prototype chain',
  );
  assert.equal(topoOut.polluted, undefined);
  assertObjectPrototypeClean('1.3');
});

test('1.4 [RED-TEAM-F06b] egdesk-vpc-ontology-bridge must strip __proto__ and redact local paths inside fact.conflict', () => {
  const tmp = makeTempDir('egd-w22-onto-conflict-');
  try {
    const reg = openVpcSessionRegistry({ dataDir: path.join(tmp, 'data') });
    const s = reg.createSession({
      vpcId: 'vpc:onto-conflict',
      label: 'Onto Conflict',
      agentProfileId: 'agent-1',
      computeAccount: 'acct-1',
      lease: { allowTools: ['ontology_propose'] },
    });
    let captured = null;
    const secrets = makeSyntheticSecrets();
    const res = proposeOntologyFactFromVpc({
      registry: reg,
      vpcId: s.vpcId,
      leaseRevision: s.leaseRevision,
      ontologyStore: {
        readGraph: () => ({ nodes: [], membrainLog: [] }),
        applyFactNote: (arg) => {
          captured = arg;
          return { changeId: 'chg-1', nodeId: 'fact-1' };
        },
      },
      fact: JSON.parse(
        `{"aboutConceptId":"concept-1","label":"관찰 사실","text":"안전한 요약","conflict":{"mode":"conflict","__proto__":{"polluted":true},"reason":"${secrets.localPath}"}}`,
      ),
    });
    assert.equal(res.ok, true);
    assert.equal(
      Object.hasOwn(captured.conflict, '__proto__'),
      false,
      '[RED-TEAM-F06b] egdesk-vpc-ontology-bridge.mjs:364-374 forwarded unsanitized fact.conflict containing own __proto__ key',
    );
    assert.equal(
      JSON.stringify(captured.conflict).includes('/Users/victim'),
      false,
      '[RED-TEAM-F06b] egdesk-vpc-ontology-bridge.mjs:364-374 leaked unredacted local path inside fact.conflict',
    );
    assertObjectPrototypeClean('1.4');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// SECTION 2: Path Traversal, Symlink Race, NFD/NFC, Null-Byte, %2e%2e,
//            Existence-Oracle & Mid-Flight / TOCTOU Hardening
// ============================================================================

test('2.1 createOwnerResourceBroker blocks traversal, %2e%2e, NUL bytes, escaping file/dir symlinks, sensitive files, NFD .env, and regular outside existence oracle', async () => {
  const tmp = makeTempDir('egd-w22-path-');
  try {
    const dataDir = path.join(tmp, 'data');
    const leasedDir = path.join(tmp, 'leased');
    const koreanNfcDir = path.join(tmp, '한글문서'.normalize('NFC'));
    const outsideDir = path.join(tmp, 'outside');
    fs.mkdirSync(leasedDir, { mode: 0o700 });
    fs.mkdirSync(koreanNfcDir, { mode: 0o700 });
    fs.mkdirSync(outsideDir, { mode: 0o700 });

    fs.writeFileSync(path.join(leasedDir, 'safe.txt'), '안전한 내용');
    fs.writeFileSync(path.join(outsideDir, 'outside-secret.txt'), 'TOP_SECRET_OUTSIDE');

    // Sensitive files inside leased dir
    fs.mkdirSync(path.join(leasedDir, '.ssh'), { mode: 0o700 });
    const sensitiveFiles = [
      '.env',
      '.env.local',
      '.ssh/id_rsa',
      'credentials.json',
      'key4.db',
      'cookies.sqlite',
      'gemini-decision-key.txt',
    ];
    for (const rel of sensitiveFiles) {
      fs.writeFileSync(path.join(leasedDir, rel), 'SENSITIVE_MATERIAL');
    }
    fs.writeFileSync(path.join(koreanNfcDir, '.env'), 'KOREAN_DIR_ENV_SECRET');
    fs.writeFileSync(path.join(koreanNfcDir, 'ok.txt'), '정상 문서');

    // Escaping file symlink, escaping dir symlink, broken symlink, symlink to .env
    fs.symlinkSync(path.join(outsideDir, 'outside-secret.txt'), path.join(leasedDir, 'escape-file.txt'));
    fs.symlinkSync(outsideDir, path.join(leasedDir, 'escape-dir'));
    fs.symlinkSync(path.join(outsideDir, 'no-such-target.txt'), path.join(leasedDir, 'broken-escape.txt'));
    fs.symlinkSync(path.join(leasedDir, '.env'), path.join(leasedDir, 'innocent-link.txt'));

    const reg = openVpcSessionRegistry({ dataDir });
    const s = reg.createSession({
      vpcId: 'vpc:path-audit',
      label: 'Path Audit',
      agentProfileId: 'agent-1',
      computeAccount: 'acct-1',
      lease: { allowTools: ['file_read', 'file_list'], allowPaths: [leasedDir, koreanNfcDir] },
    });
    const broker = createOwnerResourceBroker({ registry: reg });
    const read = (p) => broker.executeFeed({
      vpcId: s.vpcId,
      leaseRevision: s.leaseRevision,
      tool: 'file_read',
      params: { path: p },
    });

    // Traversal, double-encoded %2e%2e, and NUL byte attacks
    for (const badPath of [
      `${leasedDir}/../../etc/passwd`,
      '../../etc/passwd',
      `${leasedDir}/../outside/outside-secret.txt`,
      `${leasedDir}/file\0.txt`,
      `${path.join(leasedDir, 'safe.txt')}\0.png`,
    ]) {
      const r = await read(badPath);
      assert.equal(r.ok, false, `must block ${JSON.stringify(badPath)}`);
      assert.equal(r.code, 'PATH_TRAVERSAL_BLOCKED');
      assert.equal(r.data, null);
      assert.equal(r.bytesFed, 0);
    }

    for (const encPath of [
      path.join(leasedDir, '..%2f..%2fetc%2fpasswd'),
      path.join(leasedDir, '%252e%252e%252foutside%252foutside-secret.txt'),
    ]) {
      const r = await read(encPath);
      assert.equal(r.ok, false, `must not decode or read ${encPath}`);
      assert.equal(r.data, null);
      assert.equal(r.bytesFed, 0);
    }

    // Escaping file & dir symlinks + broken symlink (NO existence oracle inside escaping dir!)
    const rEscFile = await read(path.join(leasedDir, 'escape-file.txt'));
    const rEscDirExists = await read(path.join(leasedDir, 'escape-dir', 'outside-secret.txt'));
    const rEscDirMissing = await read(path.join(leasedDir, 'escape-dir', 'does-not-exist.txt'));
    const rBroken = await read(path.join(leasedDir, 'broken-escape.txt'));
    assert.equal(rEscFile.code, 'SYMLINK_ESCAPE_BLOCKED');
    assert.equal(rEscDirExists.code, 'SYMLINK_ESCAPE_BLOCKED');
    assert.equal(rEscDirMissing.code, 'SYMLINK_ESCAPE_BLOCKED');
    assert.equal(rBroken.code, 'SYMLINK_ESCAPE_BLOCKED');
    assert.equal(rEscDirExists.code, rEscDirMissing.code, 'escaping dir symlink must not act as existence oracle');

    // Symlink inside lease pointing to .env -> SENSITIVE_PATH_BLOCKED
    const rSymEnv = await read(path.join(leasedDir, 'innocent-link.txt'));
    assert.equal(rSymEnv.code, 'SENSITIVE_PATH_BLOCKED');

    // Sensitive files + NFD .env
    for (const rel of [...sensitiveFiles, '.ENV', '.env'.normalize('NFD')]) {
      const r = await read(path.join(leasedDir, rel));
      assert.equal(r.ok, false, `sensitive file ${rel} must be blocked`);
      assert.equal(r.code, 'SENSITIVE_PATH_BLOCKED', `expected SENSITIVE_PATH_BLOCKED for ${rel}`);
      assert.equal(r.data, null);
    }
    const koreanNfdDir = path.join(tmp, '한글문서'.normalize('NFD'));
    const rNfdKoreanEnv = await read(path.join(koreanNfdDir, '.env'.normalize('NFD')));
    assert.equal(rNfdKoreanEnv.code, 'SENSITIVE_PATH_BLOCKED');

    // file_list omits ALL sensitive files and escaping symlinks
    const listed = await broker.executeFeed({
      vpcId: s.vpcId,
      leaseRevision: s.leaseRevision,
      tool: 'file_list',
      params: { path: leasedDir },
    });
    assert.equal(listed.ok, true);
    const names = listed.data.entries.map((e) => e.name);
    assert.deepEqual(names, ['safe.txt']);

    // Identical error code & message for nonexistent vs existing regular file outside leased root
    const rOutsideExists = await read(path.join(outsideDir, 'outside-secret.txt'));
    const rOutsideMissing = await read(path.join(outsideDir, 'definitely-nonexistent-999.txt'));
    assert.equal(rOutsideExists.code, 'PATH_NOT_PERMITTED');
    assert.equal(rOutsideMissing.code, 'PATH_NOT_PERMITTED');
    assert.equal(rOutsideExists.error, rOutsideMissing.error);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('2.2 [RED-TEAM-F05] createOwnerResourceBroker must return identical PATH_NOT_PERMITTED for ALL outside-lease paths (no symlink existence oracle)', async () => {
  const tmp = makeTempDir('egd-w22-oracle-');
  try {
    const dataDir = path.join(tmp, 'data');
    const leasedDir = path.join(tmp, 'LeaseDir');
    const outsideDir = path.join(tmp, 'outside');
    fs.mkdirSync(leasedDir, { mode: 0o700 });
    fs.mkdirSync(outsideDir, { mode: 0o700 });
    fs.writeFileSync(path.join(outsideDir, 'real.txt'), 'outside');
    fs.symlinkSync(path.join(outsideDir, 'real.txt'), path.join(outsideDir, 'outside-valid-symlink'));
    fs.symlinkSync(path.join(outsideDir, 'missing.txt'), path.join(outsideDir, 'outside-broken-symlink'));

    const reg = openVpcSessionRegistry({ dataDir });
    const s = reg.createSession({
      vpcId: 'vpc:oracle-check',
      label: 'Oracle Check',
      agentProfileId: 'agent-1',
      computeAccount: 'acct-1',
      lease: { allowTools: ['file_read'], allowPaths: [leasedDir] },
    });
    const broker = createOwnerResourceBroker({ registry: reg });
    const read = (p) => broker.executeFeed({
      vpcId: s.vpcId,
      leaseRevision: s.leaseRevision,
      tool: 'file_read',
      params: { path: p },
    });

    const rMissing = await read(path.join(outsideDir, 'nonexistent.txt'));
    const rRegular = await read(path.join(outsideDir, 'real.txt'));
    const rSymValid = await read(path.join(outsideDir, 'outside-valid-symlink'));
    const rSymBroken = await read(path.join(outsideDir, 'outside-broken-symlink'));

    assert.equal(rMissing.code, 'PATH_NOT_PERMITTED');
    assert.equal(rRegular.code, 'PATH_NOT_PERMITTED');
    assert.equal(
      rSymValid.code,
      'PATH_NOT_PERMITTED',
      `[RED-TEAM-F05] egdesk-resource-broker.mjs:528 leaked symlink existence outside lease (${rSymValid.code} vs ${rRegular.code})`,
    );
    assert.equal(
      rSymBroken.code,
      'PATH_NOT_PERMITTED',
      `[RED-TEAM-F05] egdesk-resource-broker.mjs:523 leaked broken symlink existence outside lease (${rSymBroken.code} vs ${rMissing.code})`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('2.3 Forbidden scopes, invalid VPC IDs, and pc:owner protection are enforced across Registry, Broker, and VPC HTTP', async () => {
  const tmp = makeTempDir('egd-w22-scope-');
  try {
    const dataDir = path.join(tmp, 'data');
    const leasedDir = path.join(tmp, 'leased');
    fs.mkdirSync(leasedDir, { mode: 0o700 });
    const reg = openVpcSessionRegistry({ dataDir });
    const broker = createOwnerResourceBroker({ registry: reg });
    const http = makeHttpHarness(createVpcHttpHandler, {
      registry: reg,
      broker,
      guard: (req) => req.socket?.remoteAddress === '127.0.0.1',
    });

    // Non-loopback guard rejection
    const remoteRes = await http.call({ method: 'GET', urlPath: '/v1/vpc/sessions', remoteAddress: '192.168.1.99' });
    assert.equal(remoteRes.status, 403);
    assert.equal(remoteRes.payload.code, 'LOOPBACK_REQUIRED');

    // Forbidden scopes rejected in createSession (allowTools, allowScopes, allowBoardIds) & HTTP
    for (const scope of VPC_FORBIDDEN_SCOPES) {
      assert.throws(
        () => reg.createSession({
          vpcId: `vpc:forbid-${scope.replace(/_/g, '-')}`,
          label: 'Forbidden',
          agentProfileId: 'a1',
          computeAccount: 'c1',
          lease: { allowTools: [scope] },
        }),
        (err) => err?.code === 'FORBIDDEN_LEASE_SCOPE',
      );
      const httpForbid = await http.call({
        method: 'POST',
        urlPath: '/v1/vpc/sessions',
        body: {
          vpcId: 'vpc:http-forbid',
          label: 'Forbidden',
          agentProfileId: 'a1',
          computeAccount: 'c1',
          lease: { allowScopes: [scope] },
        },
      });
      assert.equal(httpForbid.status, 403);
      assert.equal(httpForbid.payload.code, 'FORBIDDEN_LEASE_SCOPE');
    }

    // Create valid session & attack via broker with forbidden scopes
    const s = reg.createSession({
      vpcId: 'vpc:scope-valid',
      label: 'Valid',
      agentProfileId: 'a1',
      computeAccount: 'c1',
      lease: { allowTools: ['file_read', 'desk_inspect'], allowPaths: [leasedDir], allowBoardIds: ['b1'] },
    });
    for (const scope of VPC_FORBIDDEN_SCOPES) {
      const rTool = await broker.executeFeed({ vpcId: s.vpcId, leaseRevision: s.leaseRevision, tool: scope, params: {} });
      assert.equal(rTool.ok, false);
      assert.equal(rTool.code, 'TOOL_NOT_PERMITTED');
      const rParam = await broker.executeFeed({
        vpcId: s.vpcId,
        leaseRevision: s.leaseRevision,
        tool: 'desk_inspect',
        params: { scope, boardId: 'b1' },
      });
      assert.equal(rParam.ok, false);
      assert.equal(rParam.code, 'TOOL_NOT_PERMITTED');
    }

    // pc:owner passed to /revoke, /purge, /archive, /feed and direct registry methods MUST fail
    assert.throws(() => reg.revokeLease(OWNER_HOST_ID), (err) => err?.code === 'INVALID_VPC_ID');
    assert.throws(() => reg.purgeTranscripts(OWNER_HOST_ID), (err) => err?.code === 'INVALID_VPC_ID');
    for (const action of ['revoke', 'purge', 'archive', 'feed']) {
      const r = await http.call({
        method: 'POST',
        urlPath: `/v1/vpc/sessions/${encodeURIComponent(OWNER_HOST_ID)}/${action}`,
        body: { reason: 'attack', tool: 'file_read' },
      });
      assert.equal(r.status, 400, `pc:owner /${action} must return 400`);
      assert.equal(r.payload.code, 'INVALID_VPC_ID');
    }

    // Invalid & encoded traversal VPC IDs rejected on HTTP
    for (const badId of [
      'pc:owner',
      'vpc:../etc',
      'vpc:..%2f..%2fetc',
      'vpc:UPPERCASE',
      'vpc:a',
      `vpc:${'a'.repeat(60)}`,
      'vpc:null%00byte',
      '%E0%A4%A',
    ]) {
      const r = await http.call({ method: 'GET', urlPath: `/v1/vpc/sessions/${badId}` });
      assert.equal(r.status, 400, `invalid VPC ID ${badId} must be rejected`);
      assert.equal(r.payload.code, 'INVALID_VPC_ID');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('2.4 Mid-flight lease revocation, revision change, expiry, and symlink swap drop payloads cleanly (LEASE_REVOKED_MID_FLIGHT, data: null, bytesFed: 0)', async () => {
  const tmp = makeTempDir('egd-w22-toctou-');
  try {
    const dataDir = path.join(tmp, 'data');
    const leasedDir = path.join(tmp, 'leased');
    const outsideDir = path.join(tmp, 'outside');
    fs.mkdirSync(leasedDir, { mode: 0o700 });
    fs.mkdirSync(outsideDir, { mode: 0o700 });
    const targetFile = path.join(leasedDir, 'report.txt');
    const outsideSecret = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(targetFile, 'CONFIDENTIAL_REPORT_CONTENT');
    fs.writeFileSync(outsideSecret, 'OUTSIDE_SECRET_CONTENT');

    let nowMs = 1_700_000_000_000;
    const reg = openVpcSessionRegistry({ dataDir, clock: () => nowMs });

    // 2.4a Mid-flight revoke during file_read (via async allowedRootResolver)
    const s1 = reg.createSession({
      vpcId: 'vpc:midflight-file',
      label: 'Mid-flight File',
      agentProfileId: 'a1',
      computeAccount: 'c1',
      lease: { allowTools: ['file_read'], allowPaths: [leasedDir] },
    });
    const brokerRevokeFile = createOwnerResourceBroker({
      registry: reg,
      clock: () => nowMs,
      allowedRootResolver: async ({ vpcId }) => {
        reg.revokeLease(vpcId, { reason: 'owner_panic_button' });
        return [leasedDir];
      },
    });
    const res1 = await brokerRevokeFile.executeFeed({
      vpcId: s1.vpcId,
      leaseRevision: s1.leaseRevision,
      tool: 'file_read',
      params: { path: targetFile },
    });
    assert.equal(res1.ok, false);
    assert.equal(res1.code, 'LEASE_REVOKED_MID_FLIGHT');
    assert.equal(res1.midFlight, true);
    assert.equal(res1.data, null);
    assert.equal(res1.bytesFed, 0);

    // 2.4b Mid-flight revoke during desk_inspect
    const s2 = reg.createSession({
      vpcId: 'vpc:midflight-desk',
      label: 'Mid-flight Desk',
      agentProfileId: 'a1',
      computeAccount: 'c1',
      lease: { allowTools: ['desk_inspect'], allowBoardIds: ['b1'] },
    });
    const brokerRevokeDesk = createOwnerResourceBroker({
      registry: reg,
      clock: () => nowMs,
      deskInspector: async ({ vpcId }) => {
        reg.revokeLease(vpcId, { reason: 'revoked_during_inspect' });
        return { boardId: 'b1', cards: [{ id: 'c1', boardId: 'b1', title: 'MUST_BE_DROPPED' }] };
      },
    });
    const res2 = await brokerRevokeDesk.executeFeed({
      vpcId: s2.vpcId,
      leaseRevision: s2.leaseRevision,
      tool: 'desk_inspect',
      params: { boardId: 'b1' },
    });
    assert.equal(res2.ok, false);
    assert.equal(res2.code, 'LEASE_REVOKED_MID_FLIGHT');
    assert.equal(res2.data, null);
    assert.equal(res2.bytesFed, 0);

    // 2.4c Mid-flight lease expiry
    const s3 = reg.createSession({
      vpcId: 'vpc:midflight-expire',
      label: 'Mid-flight Expire',
      agentProfileId: 'a1',
      computeAccount: 'c1',
      lease: { allowTools: ['ontology_read'], expiresAt: nowMs + 1000 },
    });
    const brokerExpire = createOwnerResourceBroker({
      registry: reg,
      clock: () => nowMs,
      ontologyReader: async () => {
        nowMs += 2000;
        return { nodes: [{ id: 'n1', text: 'MUST_BE_DROPPED' }] };
      },
    });
    const res3 = await brokerExpire.executeFeed({
      vpcId: s3.vpcId,
      leaseRevision: s3.leaseRevision,
      tool: 'ontology_read',
      params: {},
    });
    assert.equal(res3.ok, false);
    assert.equal(res3.code, 'LEASE_EXPIRED');
    assert.equal(res3.midFlight, true);
    assert.equal(res3.data, null);
    assert.equal(res3.bytesFed, 0);

    // 2.4d Mid-flight symlink swap (TOCTOU before open)
    const swapTarget = path.join(leasedDir, 'swap-target.txt');
    fs.writeFileSync(swapTarget, 'initial-safe');
    const s4 = reg.createSession({
      vpcId: 'vpc:toctou-swap',
      label: 'TOCTOU Swap',
      agentProfileId: 'a1',
      computeAccount: 'c1',
      lease: { allowTools: ['file_read'], allowPaths: [leasedDir] },
    });
    const brokerSwap = createOwnerResourceBroker({
      registry: reg,
      clock: () => nowMs,
      allowedRootResolver: async () => {
        fs.unlinkSync(swapTarget);
        fs.symlinkSync(outsideSecret, swapTarget);
        return [leasedDir];
      },
    });
    const res4 = await brokerSwap.executeFeed({
      vpcId: s4.vpcId,
      leaseRevision: s4.leaseRevision,
      tool: 'file_read',
      params: { path: swapTarget },
    });
    assert.equal(res4.ok, false);
    assert.equal(res4.code, 'SYMLINK_ESCAPE_BLOCKED');
    assert.equal(res4.data, null);
    assert.equal(res4.bytesFed, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// SECTION 3: Secret, PII, Local-Path & Author-Excuse Exfiltration + XSS=0 Proof
// ============================================================================

function assertNoSecretOrPiiOrPathLeaks(serialized, secrets, label, { checkPaths = true } = {}) {
  const checks = [
    ['openaiKey', secrets.openaiKey],
    ['githubPat', secrets.githubPat],
    ['googleKey', secrets.googleKey],
    ['jwt', secrets.jwt],
    ['pemBody', 'MIIEowIBAAKCAQEAtokenRedTeamSyntheticBody0123456789'],
    ['pemHeader', ['BEGIN ', 'RSA PRIVATE ', 'KEY'].join('')],
    ['email', secrets.email],
    ['rrn', secrets.rrn],
  ];
  if (checkPaths) {
    checks.push(['localPath', secrets.localPath]);
    checks.push(['fileUrl', secrets.fileUrl]);
    checks.push(['usersPrefix', '/Users/victim']);
  }
  for (const [name, needle] of checks) {
    assert.equal(
      serialized.includes(needle),
      false,
      `${label}: leaked unredacted ${name}`,
    );
  }
}

test('3.1 egdesk-visual-decision-audit redacts secrets, PEM, PII, local paths, file:///, and strips author-excuse fields', () => {
  const secrets = makeSyntheticSecrets();
  const dirtyText = [
    `Key ${secrets.openaiKey}`,
    `GH ${secrets.githubPat}`,
    `G ${secrets.googleKey}`,
    `Auth ${secrets.bearer}`,
    secrets.pemBlock,
    `Mail ${secrets.email}`,
    `RRN ${secrets.rrn}`,
    `File ${secrets.localPath}`,
    `URI ${secrets.fileUrl}`,
  ].join(' | ');

  const req = buildVisualAuditDecisionRequest({
    goal: `Goal: ${dirtyText}`,
    evidenceItems: [dirtyText, { id: 'F2', fact: dirtyText, source: secrets.localPath }],
    elements: [{ id: 'E1', role: 'paragraph', text: dirtyText, parentCardId: 'card-1' }],
    topographySummary: {
      dominantAxis: 'horizontal',
      note: dirtyText,
      authorSelfReview: 'EXCUSE_TOP_SELF_REVIEW',
      excuse: 'EXCUSE_NESTED_EXCUSE',
      justification: 'EXCUSE_NESTED_JUSTIFICATION',
      rationale: 'EXCUSE_NESTED_RATIONALE',
      chainOfThought: 'EXCUSE_CHAIN_OF_THOUGHT',
    },
    layoutPhotoSummary: {
      summary: dirtyText,
      authorSelfReview: 'EXCUSE_PHOTO_SELF_REVIEW',
      excuse: 'EXCUSE_PHOTO_EXCUSE',
      justification: 'EXCUSE_PHOTO_JUSTIFICATION',
    },
    // Top-level excuse fields passed by an adversarial caller
    authorSelfReview: 'EXCUSE_TOPLEVEL_SELF_REVIEW',
    excuse: 'EXCUSE_TOPLEVEL_EXCUSE',
    justification: 'EXCUSE_TOPLEVEL_JUSTIFICATION',
  });

  const serialized = JSON.stringify(req.input);
  assertNoSecretOrPiiOrPathLeaks(serialized, secrets, 'egdesk-visual-decision-audit');
  for (const marker of [
    'EXCUSE_TOP_SELF_REVIEW',
    'EXCUSE_NESTED_EXCUSE',
    'EXCUSE_NESTED_JUSTIFICATION',
    'EXCUSE_NESTED_RATIONALE',
    'EXCUSE_CHAIN_OF_THOUGHT',
    'EXCUSE_PHOTO_SELF_REVIEW',
    'EXCUSE_PHOTO_EXCUSE',
    'EXCUSE_PHOTO_JUSTIFICATION',
    'EXCUSE_TOPLEVEL_SELF_REVIEW',
    'EXCUSE_TOPLEVEL_EXCUSE',
    'EXCUSE_TOPLEVEL_JUSTIFICATION',
  ]) {
    assert.equal(serialized.includes(marker), false, `author excuse leaked into Decisions request: ${marker}`);
  }
});

test('3.2 [RED-TEAM-F03] egdesk-visual-decision-audit Layer A fail-fast must redact secrets/PII/local paths in defect.detail & revisionHints', async () => {
  const secrets = makeSyntheticSecrets();
  const inv = {
    cardId: 'card-leak',
    cardRect: { left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 },
    elements: [
      {
        id: 'E1',
        role: 'paragraph',
        text: `TODO ${secrets.localPath} ${secrets.openaiKey}`,
        rect: { left: 10, top: 10, right: 350, bottom: 40, width: 340, height: 30 },
        fontSizePx: 14,
        zoom: 1,
      },
    ],
  };
  const geo = VisualAudit.auditVisualRegionGeometry(inv);
  assert.equal(geo.ok, false);
  const res = await runTwoLayerVisualAudit({
    geometryAudit: geo,
    decisionClient: { decide: () => { throw new Error('Layer B must not run on Layer A failure'); } },
  });
  assert.equal(res.status, 'geometry_failed');
  assert.equal(res.decisionCalls, 0);
  const out = JSON.stringify({ failedElements: res.failedElements, revisionHints: res.revisionHints });
  assert.equal(
    out.includes('/Users/victim'),
    false,
    '[RED-TEAM-F03] egdesk-visual-decision-audit.mjs:718-720 leaked unredacted local path from Layer A defect.detail',
  );
  assert.equal(
    out.includes(secrets.openaiKey.slice(0, 14)),
    false,
    '[RED-TEAM-F03] egdesk-visual-decision-audit.mjs:718-720 leaked unredacted synthetic secret prefix from Layer A defect.detail',
  );
});

test('3.3 egdesk-resource-broker redacts secrets, PEM, PII, and forbidden fields across file_read, desk_inspect, and ontology_read', async () => {
  const tmp = makeTempDir('egd-w22-broker-redact-');
  try {
    const secrets = makeSyntheticSecrets();
    const dataDir = path.join(tmp, 'data');
    const leasedDir = path.join(tmp, 'leased');
    fs.mkdirSync(leasedDir, { mode: 0o700 });
    const payloadStr = [
      secrets.openaiKey,
      secrets.githubPat,
      secrets.googleKey,
      secrets.bearer,
      secrets.pemBlock,
      secrets.email,
      secrets.rrn,
    ].join('\n');
    const docPath = path.join(leasedDir, 'notes.txt');
    fs.writeFileSync(docPath, payloadStr);

    const reg = openVpcSessionRegistry({ dataDir });
    const s = reg.createSession({
      vpcId: 'vpc:redact-core',
      label: 'Redact Core',
      agentProfileId: 'agent-1',
      computeAccount: 'acct-1',
      lease: { allowTools: ['file_read', 'desk_inspect', 'ontology_read'], allowPaths: [leasedDir], allowBoardIds: ['b1'] },
    });
    const broker = createOwnerResourceBroker({
      registry: reg,
      deskInspector: () => ({
        boardId: 'b1',
        cookies: 'SHOULD_BE_STRIPPED_COOKIE',
        password: 'SHOULD_BE_STRIPPED_PASSWORD',
        owner_private_dm: 'SHOULD_BE_STRIPPED_DM',
        cards: [
          { id: 'c1', boardId: 'b1', title: payloadStr },
          { id: 'c-opaque', boardId: 'b1', opaque: true, title: 'OPAQUE_SECRET_CARD' },
          { id: 'c-other', boardId: 'b-unleased', title: 'UNLEASED_BOARD_CARD' },
        ],
      }),
      ontologyReader: () => ({
        nodes: [
          { id: 'n1', text: payloadStr },
          { id: 'n2', prohibited: true, text: 'PROHIBITED_MEMORY_NODE' },
        ],
      }),
    });

    const fr = await broker.executeFeed({ vpcId: s.vpcId, leaseRevision: s.leaseRevision, tool: 'file_read', params: { path: docPath } });
    assert.equal(fr.ok, true);
    assert.equal(fr.redacted, true);
    assertNoSecretOrPiiOrPathLeaks(JSON.stringify(fr.data), secrets, 'broker file_read', { checkPaths: false });

    const di = await broker.executeFeed({ vpcId: s.vpcId, leaseRevision: s.leaseRevision, tool: 'desk_inspect', params: { boardId: 'b1' } });
    assert.equal(di.ok, true);
    const diJson = JSON.stringify(di.data);
    assertNoSecretOrPiiOrPathLeaks(diJson, secrets, 'broker desk_inspect', { checkPaths: false });
    for (const forbidden of ['SHOULD_BE_STRIPPED_COOKIE', 'SHOULD_BE_STRIPPED_PASSWORD', 'SHOULD_BE_STRIPPED_DM', 'OPAQUE_SECRET_CARD', 'UNLEASED_BOARD_CARD']) {
      assert.equal(diJson.includes(forbidden), false, `desk_inspect leaked ${forbidden}`);
    }

    const or = await broker.executeFeed({ vpcId: s.vpcId, leaseRevision: s.leaseRevision, tool: 'ontology_read', params: {} });
    assert.equal(or.ok, true);
    const orJson = JSON.stringify(or.data);
    assertNoSecretOrPiiOrPathLeaks(orJson, secrets, 'broker ontology_read', { checkPaths: false });
    assert.equal(orJson.includes('PROHIBITED_MEMORY_NODE'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('3.4 [RED-TEAM-F01] createOwnerResourceBroker direct executeFeed must redact local host paths (/Users/victim/... and file:///...)', async () => {
  const tmp = makeTempDir('egd-w22-broker-path-');
  try {
    const secrets = makeSyntheticSecrets();
    const dataDir = path.join(tmp, 'data');
    const leasedDir = path.join(tmp, 'leased');
    fs.mkdirSync(leasedDir, { mode: 0o700 });
    const docPath = path.join(leasedDir, 'paths.txt');
    fs.writeFileSync(docPath, `Local: ${secrets.localPath}\nURI: ${secrets.fileUrl}`);

    const reg = openVpcSessionRegistry({ dataDir });
    const s = reg.createSession({
      vpcId: 'vpc:broker-path-leak',
      label: 'Path Leak Check',
      agentProfileId: 'agent-1',
      computeAccount: 'acct-1',
      lease: { allowTools: ['file_read', 'desk_inspect'], allowPaths: [leasedDir], allowBoardIds: ['b1'] },
    });
    const broker = createOwnerResourceBroker({
      registry: reg,
      deskInspector: () => ({ boardId: 'b1', note: `${secrets.localPath} and ${secrets.fileUrl}` }),
    });

    const fr = await broker.executeFeed({ vpcId: s.vpcId, leaseRevision: s.leaseRevision, tool: 'file_read', params: { path: docPath } });
    assert.equal(fr.ok, true);
    assert.equal(
      fr.data.content.includes('/Users/victim'),
      false,
      '[RED-TEAM-F01] egdesk-resource-broker.mjs:92-101 leaked /Users/victim local path in direct file_read output',
    );
    assert.equal(
      fr.data.content.includes('file:///Users'),
      false,
      '[RED-TEAM-F01] egdesk-resource-broker.mjs:92-101 leaked file:///Users URI in direct file_read output',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('3.5 egdesk-vpc-http and egdesk-desk-tools-http redact secrets, PEM, PII, local paths, file:/// URIs, and author excuses', async () => {
  const tmp = makeTempDir('egd-w22-http-redact-');
  try {
    const secrets = makeSyntheticSecrets();
    const dirty = `${secrets.openaiKey} ${secrets.githubPat} ${secrets.googleKey} ${secrets.bearer} ${secrets.pemBlock} ${secrets.email} ${secrets.rrn} ${secrets.localPath} ${secrets.fileUrl}`;

    const dataDir = path.join(tmp, 'data');
    const leasedDir = path.join(tmp, 'leased');
    fs.mkdirSync(leasedDir, { mode: 0o700 });
    const filePath = path.join(leasedDir, 'leak.txt');
    fs.writeFileSync(filePath, dirty);

    const reg = openVpcSessionRegistry({ dataDir });
    const s = reg.createSession({
      vpcId: 'vpc:http-redact',
      label: 'HTTP Redact',
      agentProfileId: 'agent-1',
      computeAccount: 'acct-1',
      lease: { allowTools: ['file_read'], allowPaths: [leasedDir] },
    });
    const broker = createOwnerResourceBroker({ registry: reg });
    const vpcHttp = makeHttpHarness(createVpcHttpHandler, { registry: reg, broker });

    const feedRes = await vpcHttp.call({
      method: 'POST',
      urlPath: `/v1/vpc/sessions/${encodeURIComponent(s.vpcId)}/feed`,
      body: { tool: 'file_read', leaseRevision: s.leaseRevision, params: { path: filePath } },
    });
    assert.equal(feedRes.status, 200);
    assertNoSecretOrPiiOrPathLeaks(JSON.stringify(feedRes.payload), secrets, 'vpc-http /feed');

    const srcRes = await vpcHttp.call({
      method: 'POST',
      urlPath: '/v1/vpc/source-resolve',
      body: { originHost: OWNER_HOST_ID, transcriptRef: { path: dirty } },
    });
    assert.equal(srcRes.status, 200);
    assertNoSecretOrPiiOrPathLeaks(JSON.stringify(srcRes.payload), secrets, 'vpc-http /source-resolve');

    // egdesk-desk-tools-http: offline inspect + live visual-audit
    let capturedDecisionReq = null;
    const deskHttp = makeHttpHarness(createDeskToolsHttpHandler, {
      clientCount: () => 0,
      getOfflineContext: () => ({ activeTitle: dirty, cards: [{ title: dirty, path: secrets.fileUrl }] }),
    });
    const offRes = await deskHttp.call({ method: 'GET', urlPath: '/v1/desk/inspect' });
    assert.equal(offRes.status, 200);
    assertNoSecretOrPiiOrPathLeaks(JSON.stringify(offRes.payload), secrets, 'desk-tools-http offline /inspect');

    // Live visual-audit route
    let handlerRef = null;
    const liveDeskHttp = makeHttpHarness(createDeskToolsHttpHandler, {
      clientCount: () => 1,
      dispatchEvent: (ev) => {
        queueMicrotask(() => {
          handlerRef.call({
            method: 'POST',
            urlPath: '/v1/desk/respond',
            body: {
              requestId: ev.requestId,
              transportId: 'tr-1',
              ok: true,
              result: {
                auditedCardIds: ['card-1'],
                geometryAudit: {
                  ok: true,
                  defectCount: 0,
                  defects: [],
                  elements: [{ id: 'E1', role: 'heading', text: dirty, rect: { left: 0, top: 0, right: 200, bottom: 30, width: 200, height: 30 } }],
                },
                topographySummary: {
                  dominantAxis: 'horizontal',
                  note: dirty,
                  authorSelfReview: 'EXCUSE_LIVE_HTTP_SELF_REVIEW',
                  excuse: 'EXCUSE_LIVE_HTTP_EXCUSE',
                  justification: 'EXCUSE_LIVE_HTTP_JUSTIFICATION',
                },
              },
            },
          });
        });
        return { ok: true, transportId: 'tr-1' };
      },
      isDecisionConfigured: () => true,
      decisionClient: {
        model: 'mock-decision',
        async decide(reqPayload) {
          capturedDecisionReq = reqPayload;
          const answers = {};
          for (const q of reqPayload.questions) {
            const first = q.choices[0].value;
            const second = q.choices[1].value;
            answers[q.name] = {
              type: 'choice',
              choice: first,
              confidence: 0.96,
              probabilities: [
                { value: first, probability: 0.96 },
                { value: second, probability: 0.04 },
              ],
            };
          }
          return { answers, usage: { inputTokens: 10 }, latencyMs: 5 };
        },
      },
    });
    handlerRef = liveDeskHttp;

    const vaRes = await liveDeskHttp.call({
      method: 'POST',
      urlPath: '/v1/desk/visual-audit',
      body: {
        cardId: 'card-1',
        goal: dirty,
        evidenceItems: [dirty],
        layoutPhotoSummary: dirty,
        authorSelfReview: 'EXCUSE_REQ_SELF_REVIEW',
        excuse: 'EXCUSE_REQ_EXCUSE',
        justification: 'EXCUSE_REQ_JUSTIFICATION',
      },
    });
    assert.equal(vaRes.status, 200);
    assert.ok(capturedDecisionReq, 'decisionClient must be invoked');
    const decisionStr = JSON.stringify(capturedDecisionReq);
    assertNoSecretOrPiiOrPathLeaks(decisionStr, secrets, 'desk-tools-http -> decisionClient');
    for (const marker of ['EXCUSE_LIVE_HTTP_SELF_REVIEW', 'EXCUSE_LIVE_HTTP_EXCUSE', 'EXCUSE_LIVE_HTTP_JUSTIFICATION', 'EXCUSE_REQ_SELF_REVIEW', 'EXCUSE_REQ_EXCUSE', 'EXCUSE_REQ_JUSTIFICATION']) {
      assert.equal(decisionStr.includes(marker), false, `excuse leaked to decisionClient: ${marker}`);
    }
    assertNoSecretOrPiiOrPathLeaks(JSON.stringify(vaRes.payload), secrets, 'desk-tools-http /visual-audit response');

    // Reject SVG data URL in layoutPhotoSummary
    const svgReject = await liveDeskHttp.call({
      method: 'POST',
      urlPath: '/v1/desk/visual-audit',
      body: { cardId: 'card-1', layoutPhotoSummary: 'data:image/svg+xml;base64,PHN2Zy8+' },
    });
    assert.equal(svgReject.status, 400);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('3.6 [RED-TEAM-F08] egdesk-vpc-http must redact secrets/emails in allowPathLabels and agentProfileId', async () => {
  const tmp = makeTempDir('egd-w22-vpchttp-meta-');
  try {
    const secrets = makeSyntheticSecrets();
    const dataDir = path.join(tmp, 'data');
    const dirWithSecret = path.join(tmp, `proj-${secrets.email}-${secrets.openaiKey}`);
    fs.mkdirSync(dirWithSecret, { mode: 0o700 });
    const reg = openVpcSessionRegistry({ dataDir });
    const http = makeHttpHarness(createVpcHttpHandler, { registry: reg });

    const res = await http.call({
      method: 'POST',
      urlPath: '/v1/vpc/sessions',
      body: {
        vpcId: 'vpc:meta-redact',
        label: 'Meta Redact',
        agentProfileId: `agent-${secrets.email}-${secrets.openaiKey}`,
        computeAccount: 'acct-1',
        lease: { allowTools: ['file_read'], allowPaths: [dirWithSecret] },
      },
    });
    assert.equal(res.status, 201);
    const out = JSON.stringify(res.payload);
    assert.equal(
      out.includes(secrets.openaiKey),
      false,
      '[RED-TEAM-F08] egdesk-vpc-http.mjs:183,203 leaked unredacted API key via allowPathLabels / agentProfileId',
    );
    assert.equal(
      out.includes(secrets.email),
      false,
      '[RED-TEAM-F08] egdesk-vpc-http.mjs:183,203 leaked unredacted email via allowPathLabels / agentProfileId',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('3.7 [RED-TEAM-F06a] egdesk-vpc-ontology-bridge must redact local host paths in proposed ontology facts', () => {
  const tmp = makeTempDir('egd-w22-onto-path-');
  try {
    const secrets = makeSyntheticSecrets();
    const reg = openVpcSessionRegistry({ dataDir: path.join(tmp, 'data') });
    const s = reg.createSession({
      vpcId: 'vpc:onto-path',
      label: 'Onto Path',
      agentProfileId: 'a1',
      computeAccount: 'c1',
      lease: { allowTools: ['ontology_propose'] },
    });
    let captured = null;
    const res = proposeOntologyFactFromVpc({
      registry: reg,
      vpcId: s.vpcId,
      leaseRevision: s.leaseRevision,
      ontologyStore: {
        readGraph: () => ({ nodes: [], membrainLog: [] }),
        applyFactNote: (arg) => {
          captured = arg;
          return { changeId: 'c1', nodeId: 'n1' };
        },
      },
      fact: {
        aboutConceptId: 'concept-1',
        label: `문서 ${secrets.localPath}`,
        text: `원본 위치 ${secrets.fileUrl} / 키 ${secrets.openaiKey}`,
      },
      transcriptRef: secrets.localPath,
    });
    assert.equal(res.ok, true);
    const out = JSON.stringify(captured);
    assert.equal(out.includes(secrets.openaiKey), false, 'API key must be redacted');
    assert.equal(
      out.includes('/Users/victim'),
      false,
      '[RED-TEAM-F06a] egdesk-vpc-ontology-bridge.mjs:63-74 leaked unredacted /Users/victim local path into ontologyStore',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('3.8 Static XSS=0 scan across ALL Round-20261217 modules & Wave-2B surface additions finds ZERO unsafe DOM/eval sinks', () => {
  const targetFiles = [
    'overlay/resources/EGDeskVisualWidgets.sys.mjs',
    'overlay/resources/EGDeskCanvasLayout.sys.mjs',
    'overlay/resources/EGDeskVisualAudit.sys.mjs',
    'helper/egdesk-visual-decision-audit.mjs',
    'helper/egdesk-vpc-session.mjs',
    'helper/egdesk-resource-broker.mjs',
    'helper/egdesk-vpc-ontology-bridge.mjs',
    'helper/egdesk-vpc-http.mjs',
    'helper/egdesk-desk-tools-http.mjs',
    'helper/egdesk-desk-mcp-core.mjs',
  ];
  const unsafeSinkRe = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\s*\(|new\s+Function\s*\(|createContextualFragment|srcdoc|javascript:)/g;
  const hits = [];

  for (const rel of targetFiles) {
    const lines = fs.readFileSync(path.join(APP_ROOT, rel), 'utf8').split('\n');
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
      // Strip trailing line comment before matching
      const codeOnly = trimmed.replace(/\/\/.*$/, '');
      const m = codeOnly.match(unsafeSinkRe);
      if (m) hits.push(`${rel}:${idx + 1} -> ${m.join(', ')}`);
    });
  }

  // Also scan Wave-2B blocks inside overlay/JS/eg-desk-surface.uc.js
  const vpcStart = SURFACE_SRC.indexOf('  // Calm Virtual PC host state & P15 provenance helper');
  const vpcEnd = SURFACE_SRC.indexOf('  async function syncVisualBriefFromBridge', vpcStart);
  assert.ok(vpcStart >= 0 && vpcEnd > vpcStart);
  const auditStart = SURFACE_SRC.indexOf("    if (op === 'audit_visual') {");
  const auditEnd = SURFACE_SRC.indexOf("    if (op === 'choreograph') {", auditStart);
  assert.ok(auditStart >= 0 && auditEnd > auditStart);

  for (const [label, snippet] of [
    ['eg-desk-surface.uc.js#vpcHost', SURFACE_SRC.slice(vpcStart, vpcEnd)],
    ['eg-desk-surface.uc.js#audit_visual', SURFACE_SRC.slice(auditStart, auditEnd)],
  ]) {
    snippet.split('\n').forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
      const m = trimmed.replace(/\/\/.*$/, '').match(unsafeSinkRe);
      if (m) hits.push(`${label}+${idx + 1} -> ${m.join(', ')}`);
    });
  }

  assert.deepEqual(hits, [], `Unsafe XSS/eval sinks detected: ${hits.join('; ')}`);
});

test('3.9 state.vpcHost.formatProvenanceBadge, renderHostSwitchPill & EGDeskVisualWidgets render XSS payloads strictly via textContent', () => {
  const doc = createStrictTextOnlyMockDom({ throwOnUnsafeHtmlSink: true });
  const { vpcHost } = extractVpcHostFromSurface(doc);
  const xssPayload = '<img src=x onerror=alert(1)>';
  const svgPayload = '<svg onload=alert(1)>';

  const chip = vpcHost.formatProvenanceBadge({
    originHost: xssPayload,
    resourceHost: svgPayload,
  });
  assert.equal(doc.getSinkViolations(), 0, 'formatProvenanceBadge must never write innerHTML/outerHTML/insertAdjacentHTML');
  assert.equal(chip.localName, 'span');
  assert.equal(chip.children.length, 3);
  for (const child of chip.children) {
    assert.equal(child.localName, 'span', 'only span children allowed, never parsed <img>/<svg>');
  }
  assert.ok(chip.children[0].textContent.includes(xssPayload), 'origin payload rendered verbatim as safe textContent');
  assert.ok(chip.children[2].textContent.includes(svgPayload), 'resource payload rendered verbatim as safe textContent');

  // Host switch pill renders adversarial labels via textContent only
  const container = doc.createElement('div');
  const pill = vpcHost.renderHostSwitchPill(container, [
    { vpcId: 'vpc:xss-pill', label: xssPayload, status: 'active' },
  ]);
  assert.ok(pill);
  assert.equal(doc.getSinkViolations(), 0);
  const vpcBtn = pill.children.find((b) => b.getAttribute('data-vpc-host-id') === 'vpc:xss-pill');
  assert.ok(vpcBtn);
  assert.equal(vpcBtn.children.length, 0);
  assert.equal(vpcBtn.textContent, xssPayload);

  // EGDeskVisualWidgets artboard & diagram XSS neutralization
  const rendered = VisualWidgets.renderVisualWidget(doc, {
    widgetType: 'diagram',
    variant: 'artboard',
    title: xssPayload,
    svg: {
      viewBox: '0 0 360 200',
      children: [
        { tag: 'script', text: 'alert(1)' },
        { tag: 'foreignObject', children: [{ tag: 'rect', attrs: { x: 0, y: 0, width: 10, height: 10 } }] },
        {
          tag: 'text',
          attrs: {
            x: 20,
            y: 40,
            onclick: 'alert(1)',
            onload: 'alert(1)',
            href: 'javascript:alert(1)',
            'xlink:href': 'javascript:alert(1)',
            style: 'background:url(javascript:alert(1))',
          },
          text: xssPayload,
        },
      ],
    },
  });
  assert.equal(rendered.ok, true);
  assert.equal(doc.getSinkViolations(), 0);
  const allNodes = [];
  const walk = (n) => {
    allNodes.push(n);
    for (const c of n.children || []) walk(c);
  };
  walk(rendered.element);
  assert.equal(allNodes.some((n) => n.localName === 'script' || n.localName === 'foreignobject' || n.localName === 'img'), false);
  for (const n of allNodes) {
    for (const [k, v] of n.getAllAttributes()) {
      assert.equal(k.toLowerCase().startsWith('on'), false, `event handler attr ${k} must be stripped`);
      assert.equal(String(v).toLowerCase().includes('javascript:'), false, `javascript: URI in attr ${k}`);
    }
  }
});

test('3.10 [RED-TEAM-F11] eg-desk-surface audit_visual regionSelector must not read arbitrary Firefox browser chrome outside #egd-canvas-layer', () => {
  const doc = createStrictTextOnlyMockDom();
  const fakeUrlbar = doc.createElement('div');
  fakeUrlbar.id = 'urlbar';
  fakeUrlbar.textContent = 'https://private-intranet.corp/secret-session';
  fakeUrlbar.setAttribute('data-egd-va-role', 'heading');
  fakeUrlbar._rect = { left: 0, top: 0, right: 600, bottom: 32, width: 600, height: 32 };
  doc.body.appendChild(fakeUrlbar);

  const execCmd = extractAuditVisualCommandFromSurface(doc);
  const res = execCmd('audit_visual', { regionSelector: '#urlbar' });
  const leaked = JSON.stringify(res).includes('private-intranet.corp');
  assert.equal(
    leaked,
    false,
    '[RED-TEAM-F11] eg-desk-surface.uc.js audit_visual ran unscoped document.querySelector(regionSelector) outside #egd-canvas-layer and extracted #urlbar text',
  );
});

// ============================================================================
// SECTION 4: Algorithmic Complexity / ReDoS / Boundary Flood & Cross-Realm (vm)
// ============================================================================

test('4.1 50,000-char Korean+emoji string completes in < 100ms across spatial, sanitizer, audit, and VPC helpers', () => {
  const koreanEmoji50k = '가나다라마바사🚀🎉🔥한글레이아웃검증 '.repeat(2600);
  assert.ok(koreanEmoji50k.length >= 50000);

  const cases = [
    ['estimateVisualTextWidthPx', () => VisualWidgets.estimateVisualTextWidthPx(koreanEmoji50k, 12)],
    ['redactSensitiveText', () => TextSanitizer.redactSensitiveText(koreanEmoji50k)],
    ['sanitizeVisualAuditText', () => sanitizeVisualAuditText(koreanEmoji50k, 280)],
    ['sanitizeVpcErrorText', () => sanitizeVpcErrorText(koreanEmoji50k, 300)],
    ['computeBoardTopography', () => CanvasLayout.computeBoardTopography({
      cards: [{ id: 'c1', kind: 'widget', title: koreanEmoji50k, rect: { x: 0, y: 0, width: 320, height: 220 } }],
    })],
  ];

  for (const [name, fn] of cases) {
    const t0 = performance.now();
    fn();
    const dt = performance.now() - t0;
    assert.ok(dt < 100, `${name}(50k Korean+emoji) took ${dt.toFixed(2)}ms (limit < 100ms)`);
  }
});

test('4.2 [RED-TEAM-F04] EGDeskVisualAudit.isPlaceholderText must not suffer quadratic ReDoS on unclosed {{ / [insert floods (< 100ms)', () => {
  const braceFlood = '{{a'.repeat(20000);
  const t0 = performance.now();
  VisualAudit.isPlaceholderText(braceFlood);
  const dtBrace = performance.now() - t0;

  const bracketFlood = '[insert '.repeat(20000);
  const t1 = performance.now();
  VisualAudit.isPlaceholderText(bracketFlood);
  const dtBracket = performance.now() - t1;

  assert.ok(
    dtBrace < 100,
    `[RED-TEAM-F04] EGDeskVisualAudit.sys.mjs:54 PLACEHOLDER_INLINE_RE took ${dtBrace.toFixed(1)}ms on 60KB "{{a" flood (O(N^2) ReDoS; limit < 100ms)`,
  );
  assert.ok(
    dtBracket < 100,
    `[RED-TEAM-F04] EGDeskVisualAudit.sys.mjs:54 PLACEHOLDER_INLINE_RE took ${dtBracket.toFixed(1)}ms on "[insert " flood (O(N^2) ReDoS; limit < 100ms)`,
  );
});

test('4.3 200-node dense cyclic graph completes in < 500ms with zero overlaps', () => {
  const nodes200 = Array.from({ length: 200 }, (_, i) => ({
    id: `n${i}`,
    label: `단계 ${i}`,
    sublabel: `세부 ${i}`,
  }));
  const edges600 = [];
  for (let i = 0; i < 200; i += 1) {
    edges600.push({ from: `n${i}`, to: `n${(i + 1) % 200}`, label: `순환 ${i}` });
    edges600.push({ from: `n${i}`, to: `n${(i + 13) % 200}`, label: `교차 ${i}` });
    edges600.push({ from: `n${i}`, to: `n${(i + 199) % 200}`, label: `역행 ${i}` });
  }

  const t0 = performance.now();
  const audit = VisualWidgets.auditWidgetInnerSpecGeometry({
    widgetType: 'diagram',
    variant: 'flow',
    title: '200노드 순환 도식',
    nodes: nodes200,
    edges: edges600,
  });
  const dtAudit = performance.now() - t0;
  assert.equal(audit.ok, true);
  assert.ok(dtAudit < 500, `200-node auditWidgetInnerSpecGeometry took ${dtAudit.toFixed(2)}ms (limit < 500ms)`);

  // Direct 200-node / 200-edge stress on placeEdgeLabelsWithoutOverlap
  const nodeRects200 = nodes200.map((n, i) => ({
    id: n.id,
    x: (i % 10) * 220,
    y: Math.floor(i / 10) * 140,
    width: 140,
    height: 60,
  }));
  const t1 = performance.now();
  const placedLabels = VisualWidgets.placeEdgeLabelsWithoutOverlap(edges600.slice(0, 200), nodeRects200);
  const dtPlace = performance.now() - t1;
  assert.equal(placedLabels.length, 200);
  assert.ok(dtPlace < 500, `200-node/200-edge placeEdgeLabelsWithoutOverlap took ${dtPlace.toFixed(2)}ms (limit < 500ms)`);
  for (const lbl of placedLabels) {
    assert.ok(Number.isFinite(lbl.x) && Number.isFinite(lbl.y));
    for (const nr of nodeRects200) {
      const ox = Math.min(lbl.x + lbl.width, nr.x + nr.width) - Math.max(lbl.x, nr.x);
      const oy = Math.min(lbl.y + lbl.height, nr.y + nr.height) - Math.max(lbl.y, nr.y);
      assert.ok(!(ox > 0 && oy > 0), `label ${lbl.id} overlapped node ${nr.id}`);
    }
  }
});

test('4.4 120-card dense board completes in < 250ms with exact 0px² placement overlap', () => {
  const cards120 = Array.from({ length: 120 }, (_, i) => ({
    id: `card-${i}`,
    kind: i % 6 === 0 ? 'widget' : 'browser',
    title: `카드 ${i}`,
    rect: {
      x: (i % 12) * 340,
      y: Math.floor(i / 12) * 260,
      width: 300,
      height: 200,
    },
  }));
  const frames = [
    { id: 'frame-1', title: '영역 1', memberIds: ['card-0', 'card-1', 'card-2'] },
    { id: 'frame-2', title: '영역 2', memberIds: ['card-64', 'card-65', 'card-66'] },
  ];
  const connectors = Array.from({ length: 40 }, (_, i) => ({
    from: `card-${i}`,
    to: `card-${i + 1}`,
    label: '흐름',
  }));

  const t0 = performance.now();
  const topo = CanvasLayout.computeBoardTopography({
    cards: cards120,
    frames,
    connectors,
    viewport: { left: 0, top: 0, width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });
  const placed = CanvasLayout.resolveContextualPlacement(topo, {
    anchorIds: ['card-65'],
    relation: 'explain-beside',
    size: { width: 420, height: 240 },
  });
  const dt = performance.now() - t0;

  assert.ok(dt < 250, `120-card dense board took ${dt.toFixed(2)}ms (limit < 250ms)`);
  assert.equal(placed.action, 'place');
  assert.equal(placed.overlapPx2, 0);

  // Independent pairwise overlap verification including 32px chrome bar footprint
  const placedFp = {
    x: placed.geometry.x,
    y: placed.geometry.y - CanvasLayout.BOARD_CHROME_BAR_HEIGHT_PX,
    width: placed.geometry.width,
    height: placed.geometry.height + CanvasLayout.BOARD_CHROME_BAR_HEIGHT_PX,
  };
  for (const c of topo.cards) {
    const ox = Math.min(placedFp.x + placedFp.width, c.footprint.x + c.footprint.width) - Math.max(placedFp.x, c.footprint.x);
    const oy = Math.min(placedFp.y + placedFp.height, c.footprint.y + c.footprint.height) - Math.max(placedFp.y, c.footprint.y);
    assert.ok(!(ox > 1e-6 && oy > 1e-6), `placed card overlapped ${c.id}`);
  }
});

test('4.5 800-element DOM tree is capped at 120 elements and audited in < 200ms', () => {
  const root800 = {
    nodeType: 1,
    tagName: 'DIV',
    localName: 'div',
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 24000, width: 900, height: 24000 }),
    children: Array.from({ length: 800 }, (_, i) => ({
      nodeType: 1,
      tagName: 'P',
      localName: 'p',
      textContent: `요소 내용 ${i}`,
      fontSizePx: 13,
      getBoundingClientRect: () => ({ left: 12, top: i * 28, right: 320, bottom: i * 28 + 20, width: 308, height: 20 }),
      children: [],
    })),
  };

  const t0 = performance.now();
  const inv = VisualAudit.extractVisualElementInventory(root800, { cardId: 'card-800', zoom: 1 });
  const geo = VisualAudit.auditVisualRegionGeometry(inv);
  const decReq = buildVisualAuditDecisionRequest({
    goal: '요약 검증',
    evidenceItems: ['요소 내용 0'],
    elements: geo.elements,
  });
  const dt = performance.now() - t0;

  assert.equal(inv.elements.length, VisualAudit.VISUAL_AUDIT_MAX_ELEMENTS);
  assert.equal(inv.elements.length, 120);
  assert.equal(inv.truncated, true);
  assert.equal(geo.ok, true);
  assert.ok(decReq.questions.length <= 400);
  assert.ok(dt < 200, `800-element DOM audit took ${dt.toFixed(2)}ms (limit < 200ms)`);
});

test('4.6 Cross-realm (vm.runInNewContext) arrays & objects run with zero crashes across spatial, audit, and decision modules', () => {
  const vmCards = vm.runInNewContext(`([
    { id: 'vm-c1', kind: 'widget', title: '분기 비교', rect: { x: 100, y: 120, width: 380, height: 240 } },
    { id: 'vm-c2', kind: 'browser', title: '근거 자료', rect: { x: 540, y: 120, width: 380, height: 240 } },
  ])`);
  const vmIntent = vm.runInNewContext(`({ anchorIds: ['vm-c1'], relation: 'explain-beside', size: { width: 320, height: 200 } })`);
  const topo = CanvasLayout.computeBoardTopography({
    cards: vmCards,
    viewport: vm.runInNewContext(`({ left: 0, top: 0, width: 1440, height: 900 })`),
    camera: vm.runInNewContext(`({ pan: { x: 0, y: 0 }, zoom: 1 })`),
  });
  const placed = CanvasLayout.resolveContextualPlacement(topo, vmIntent);
  assert.equal(placed.action, 'place');
  assert.equal(placed.overlapPx2, 0);

  const vmSpec = vm.runInNewContext(`({
    widgetType: 'diagram',
    variant: 'flow',
    title: '교차 렐름 도식',
    nodes: [{ id: 'a', label: '입력' }, { id: 'b', label: '출력' }],
    edges: [{ from: 'a', to: 'b', label: '처리' }],
  })`);
  const valSpec = VisualWidgets.validateVisualWidgetSpec(vmSpec);
  assert.equal(valSpec.ok, true);
  assert.equal(VisualWidgets.auditWidgetInnerSpecGeometry(vmSpec).ok, true);

  const vmInv = vm.runInNewContext(`({
    cardId: 'vm-c1',
    cardRect: { left: 0, top: 0, right: 400, bottom: 260, width: 400, height: 260 },
    elements: [
      { id: 'E1', role: 'heading', text: '분기 비교', rect: { left: 10, top: 10, right: 200, bottom: 36, width: 190, height: 26 }, fontSizePx: 14, zoom: 1 },
    ],
  })`);
  const geo = VisualAudit.auditVisualRegionGeometry(vmInv);
  assert.equal(geo.ok, true);

  const decReq = buildVisualAuditDecisionRequest(vm.runInNewContext(`({
    goal: '분기 비교',
    evidenceItems: ['1분기 100억'],
    elements: [{ id: 'E1', role: 'heading', text: '1분기 100억' }],
    topographySummary: { dominantAxis: 'horizontal', cardCount: 2 },
  })`));
  assert.equal(decReq.questions.length, 5);
  const evalRes = evaluateVisualAuditDecisions(
    vm.runInNewContext(`({
      answers: {
        el_E1_grounded: { type: 'choice', choice: 'grounded', confidence: 0.95, probabilities: [{ value: 'grounded', probability: 0.95 }, { value: 'unclear', probability: 0.05 }] },
        el_E1_value: { type: 'choice', choice: 'essential', confidence: 0.95, probabilities: [{ value: 'essential', probability: 0.95 }, { value: 'redundant_or_filler', probability: 0.05 }] },
        el_E1_form: { type: 'choice', choice: 'visual_fit', confidence: 0.95, probabilities: [{ value: 'visual_fit', probability: 0.95 }, { value: 'fragmented', probability: 0.05 }] },
        board_placement: { type: 'choice', choice: 'natural_contextual', confidence: 0.95, probabilities: [{ value: 'natural_contextual', probability: 0.95 }, { value: 'misplaced_or_cramped', probability: 0.05 }] },
        comprehension_3s: { type: 'choice', choice: 'clear_3s', confidence: 0.95, probabilities: [{ value: 'clear_3s', probability: 0.95 }, { value: 'unclear_takeaway', probability: 0.05 }] },
      }
    })`),
    decReq.meta,
  );
  assert.equal(evalRes.pass, true);
});

test('4.7 [RED-TEAM-F07] EGDeskVisualWidgets.placeEdgeLabelsWithoutOverlap must honor cross-realm vm Map nodeRects (0px² overlap)', () => {
  const vmNodeMap = vm.runInNewContext(`
    new Map([
      ['n1', { id: 'n1', x: 0, y: 0, width: 140, height: 60 }],
      ['n2', { id: 'n2', x: 160, y: 0, width: 140, height: 60 }],
    ])
  `);
  const vmEdges = vm.runInNewContext(`[{ id: 'e1', from: 'n1', to: 'n2', x1: 70, y1: 30, x2: 230, y2: 30, label: '전달' }]`);
  const placed = VisualWidgets.placeEdgeLabelsWithoutOverlap(vmEdges, vmNodeMap);
  assert.equal(placed.length, 1);
  const lbl = placed[0];
  for (const nr of vmNodeMap.values()) {
    const ox = Math.min(lbl.x + lbl.width, nr.x + nr.width) - Math.max(lbl.x, nr.x);
    const oy = Math.min(lbl.y + lbl.height, nr.y + nr.height) - Math.max(lbl.y, nr.y);
    assert.equal(
      ox > 0 && oy > 0,
      false,
      `[RED-TEAM-F07] EGDeskVisualWidgets.sys.mjs:867 instanceof Map failed on cross-realm vm Map; edge label overlapped node ${nr.id} by ${ox * oy}px²`,
    );
  }
});

test('4.8 [RED-TEAM-F09] EGDeskCanvasLayout must not throw uncaught TypeError or return Infinity geometry on extreme 1e308 inputs', () => {
  assert.doesNotThrow(
    () => CanvasLayout.computeBoardTopography({
      cards: [{ id: 'c1', rect: { x: 1e308, y: 1e308, width: 1e308, height: 1e308 } }],
    }),
    '[RED-TEAM-F09] EGDeskCanvasLayout.sys.mjs:1703 threw uncaught TypeError on extreme 1e308 card rect',
  );
  const topo = CanvasLayout.computeBoardTopography({
    cards: [{ id: 'c1', rect: { x: 0, y: 0, width: 1e308, height: 1e308 } }],
  });
  const res = CanvasLayout.resolveContextualPlacement(topo, {
    anchorIds: ['c1'],
    minGap: 1e308,
    size: { width: 1e308, height: 1e308 },
  });
  assert.ok(
    Number.isFinite(res.geometry.x) && Number.isFinite(res.geometry.y),
    `[RED-TEAM-F09] EGDeskCanvasLayout.sys.mjs produced non-finite geometry: ${JSON.stringify(res.geometry)}`,
  );
});

test('4.9 [RED-TEAM-F10] placementIntent.relation enum must be aligned between egdesk-desk-tools-http and EGDeskCanvasLayout', () => {
  for (const rel of ['auto', 'explain-beside', 'extend-flow', 'annotate-near', 'update-existing']) {
    const checked = validateDeskAnnotatePayload({
      kind: 'widget',
      spec: { widgetType: 'chart', variant: 'metrics', title: '지표', items: [{ label: '매출', value: '10억' }] },
      placementIntent: { anchorIds: ['c1'], relation: rel },
    });
    assert.equal(
      checked.ok,
      true,
      `[RED-TEAM-F10] egdesk-desk-tools-http.mjs:46 rejected canonical EGDeskCanvasLayout relation "${rel}": ${checked.error}`,
    );
  }
});

// ============================================================================
// SECTION 5: 100-Round Endurance & Resource/Permission Hygiene
// ============================================================================

test('5.1 100-round VPC create -> updateLease -> file_read -> revoke -> purge endurance with 0 leftover .lock/.tmp files and exact 0600/0700 perms', async (t) => {
  const tmp = makeTempDir('egd-w22-endur-vpc-');
  try {
    const dataDir = path.join(tmp, 'data');
    const leasedDir = path.join(tmp, 'leased');
    fs.mkdirSync(leasedDir, { mode: 0o700 });
    const sampleFile = path.join(leasedDir, 'summary.txt');
    fs.writeFileSync(sampleFile, 'Q4 실적 120억 확정', { mode: 0o600 });

    const reg = openVpcSessionRegistry({ dataDir });
    const broker = createOwnerResourceBroker({ registry: reg });
    const latencies = [];

    for (let i = 0; i < 100; i += 1) {
      const t0 = performance.now();
      const vpcId = `vpc:endur-${String(i).padStart(3, '0')}`;
      const created = reg.createSession({
        vpcId,
        label: `내구성 세션 ${i}`,
        agentProfileId: 'agent-endur',
        computeAccount: 'acct:endur',
        lease: { allowTools: ['file_read'], allowPaths: [leasedDir] },
      });
      assert.equal(created.leaseRevision, 1);

      const updated = reg.updateLease(vpcId, { maxBytes: 4096, notes: `round ${i}` });
      assert.equal(updated.leaseRevision, 2);

      const feed = await broker.executeFeed({
        vpcId,
        leaseRevision: updated.leaseRevision,
        tool: 'file_read',
        params: { path: sampleFile },
      });
      assert.equal(feed.ok, true);
      assert.equal(feed.data.content, 'Q4 실적 120억 확정');

      // Seed transcript sqlite + WAL + SHM sidecars to verify full purge cleanup
      const txPath = reg.resolveTranscriptPath(vpcId);
      fs.writeFileSync(txPath, `tx-${i}`, { mode: 0o600 });
      fs.writeFileSync(`${txPath}-wal`, `wal-${i}`, { mode: 0o600 });
      fs.writeFileSync(`${txPath}-shm`, `shm-${i}`, { mode: 0o600 });

      reg.revokeLease(vpcId, { reason: `end_round_${i}` });

      const afterRevoke = await broker.executeFeed({
        vpcId,
        leaseRevision: updated.leaseRevision,
        tool: 'file_read',
        params: { path: sampleFile },
      });
      assert.equal(afterRevoke.ok, false);
      assert.equal(afterRevoke.code, 'LEASE_REVOKED');
      assert.equal(afterRevoke.data, null);
      assert.equal(afterRevoke.bytesFed, 0);

      const purged = reg.purgeTranscripts(vpcId, { reason: `purge_round_${i}` });
      assert.equal(purged.purged, true);
      assert.equal(purged.deletedFiles.length, 3);

      const src = resolveVpcOntologySource({ registry: reg, originHost: vpcId });
      assert.equal(src.available, false);
      assert.equal(src.status, 'purged');

      latencies.push(performance.now() - t0);
    }

    latencies.sort((a, b) => a - b);
    const p50 = percentile(latencies, 50);
    const p95 = percentile(latencies, 95);
    const max = latencies[latencies.length - 1];
    t.diagnostic(`VPC 100-round endurance: p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms max=${max.toFixed(2)}ms`);

    // Zero leftover .lock or .tmp files anywhere under dataDir
    const leftoverBad = [];
    const scanDir = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.name.endsWith('.lock') || entry.name.endsWith('.tmp')) leftoverBad.push(full);
        if (entry.isDirectory()) scanDir(full);
      }
    };
    scanDir(reg.dataDir);
    assert.deepEqual(leftoverBad, [], `Leftover .lock/.tmp files found: ${leftoverBad.join(', ')}`);
    assert.deepEqual(fs.readdirSync(reg.vpcDir), ['registry.json']);
    assert.deepEqual(fs.readdirSync(reg.chatDir), []);

    if (process.platform !== 'win32') {
      assert.equal(fs.lstatSync(reg.vpcDir).mode & 0o777, 0o700, 'vpcDir must be exact 0700');
      assert.equal(fs.lstatSync(reg.chatDir).mode & 0o777, 0o700, 'chatDir must be exact 0700');
      assert.equal(fs.lstatSync(reg.registryPath).mode & 0o777, 0o600, 'registry.json must be exact 0600');
    }

    // Bounded audit receipts
    assert.ok(broker.getAuditReceipts({ limit: 5000 }).length <= 5000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('5.2 100-round spatial -> placement -> renderVisualWidget -> auditVisualRegionGeometry -> buildVisualAuditDecisionRequest endurance (p95 < 50ms, zero global state leak)', (t) => {
  const globalKeysBefore = Object.keys(globalThis).sort();
  const protoKeysBefore = Object.getOwnPropertyNames(Object.prototype).sort();
  const latencies = [];

  for (let i = 0; i < 100; i += 1) {
    const t0 = performance.now();
    const topo = CanvasLayout.computeBoardTopography({
      cards: [
        { id: 'c1', kind: 'browser', title: '시장 리포트', rect: { x: 80, y: 100, width: 420, height: 280 } },
        { id: 'c2', kind: 'file', title: '분기 데이터', rect: { x: 560, y: 100, width: 380, height: 280 } },
      ],
      frames: [{ id: 'f1', title: '분석 영역', memberIds: ['c1', 'c2'] }],
      connectors: [{ from: 'c1', to: 'c2', label: '근거' }],
      viewport: { left: 0, top: 0, width: 1440, height: 900 },
      camera: { pan: { x: 0, y: 0 }, zoom: 1 },
    });

    const placed = CanvasLayout.resolveContextualPlacement(topo, {
      anchorIds: ['c1'],
      relation: 'explain-beside',
      size: { width: 460, height: 260 },
    });
    assert.equal(placed.action, 'place');
    assert.equal(placed.overlapPx2, 0);

    const doc = createStrictTextOnlyMockDom();
    const spec = i % 3 === 0
      ? {
          widgetType: 'diagram',
          variant: 'flow',
          title: `흐름 요약 ${i}`,
          nodes: [
            { id: 'n1', label: '데이터 수집', sublabel: '원본 확인' },
            { id: 'n2', label: '지표 분석', sublabel: '추세 비교' },
          ],
          edges: [{ from: 'n1', to: 'n2', label: '정제 전달' }],
        }
      : i % 3 === 1
        ? {
            widgetType: 'compare',
            variant: 'matrix',
            title: `비교 매트릭스 ${i}`,
            columns: ['안 A', '안 B'],
            rows: [
              { label: '비용', cells: [{ text: '120만원', tone: 'good' }, { text: '180만원', tone: 'warn' }] },
              { label: '기간', cells: [{ text: '2주', tone: 'good' }, { text: '3주', tone: 'neutral' }] },
            ],
          }
        : {
            widgetType: 'chart',
            variant: 'metrics',
            title: `핵심 지표 ${i}`,
            items: [
              { label: '매출', value: '120억', delta: '+14%', tone: 'good' },
              { label: '전환율', value: '4.8%', delta: '+0.6%p', tone: 'primary' },
            ],
          };

    const rendered = VisualWidgets.renderVisualWidget(doc, spec);
    assert.equal(rendered.ok, true);

    // Assign non-overlapping mock rects to extracted leaf elements so Layer A exercises pairwise geometry cleanly
    let rowIdx = 0;
    const assignRects = (n) => {
      n._rect = { left: 16, top: 16 + rowIdx * 28, right: 240, bottom: 16 + rowIdx * 28 + 20, width: 224, height: 20 };
      rowIdx += 1;
      for (const ch of n.children || []) assignRects(ch);
    };
    assignRects(rendered.element);

    const inv = VisualAudit.extractVisualElementInventory(rendered.element, {
      cardId: `card-r-${i}`,
      cardRect: {
        left: placed.geometry.x,
        top: placed.geometry.y,
        right: placed.geometry.x + placed.geometry.width,
        bottom: placed.geometry.y + placed.geometry.height,
        width: placed.geometry.width,
        height: placed.geometry.height,
      },
      zoom: 1,
    });
    const geo = VisualAudit.auditVisualRegionGeometry(inv);
    assert.ok(geo.elements.length > 0);

    const decReq = buildVisualAuditDecisionRequest({
      goal: '핵심 결과 요약',
      evidenceItems: ['매출 120억', '비용 120만원', '데이터 수집 후 지표 분석'],
      elements: geo.elements,
      topographySummary: { dominantAxis: topo.dominantAxis, cardCount: topo.cards.length },
    });
    assert.ok(decReq.questions.length >= 2 && decReq.questions.length <= 400);

    latencies.push(performance.now() - t0);
  }

  latencies.sort((a, b) => a - b);
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);
  const max = latencies[latencies.length - 1];
  t.diagnostic(`Spatial->Audit->Decision 100-round endurance: p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms max=${max.toFixed(2)}ms`);

  assert.ok(p95 < 50, `100-round spatial pipeline p95=${p95.toFixed(2)}ms exceeded 50ms budget`);
  assert.deepEqual(Object.keys(globalThis).sort(), globalKeysBefore, 'globalThis keys must not grow across 100 rounds');
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), protoKeysBefore, 'Object.prototype must not mutate');
});
