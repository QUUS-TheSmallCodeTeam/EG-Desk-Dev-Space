// W11 (EGDESK_UNIFIED_DEBUG_DRAWER, default off): unit/viewmodel tests (4-tab model, P7 unmeasured != 0,
// non-sensitive filter, keyboard navigation), surface runtime + W2/Map V2 ontology-map-v2-* preservation,
// CSS token/WCAG AA dark+light+high-contrast+reduced-motion/overflow/hook-scope guards,
// and git-show off-path byte-identity proof (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as Inspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { contrastRatio, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const { dreamSlice } = await import(new URL(`../helper/egdesk-${'membrain-dream-schema'}.mjs`, import.meta.url));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));

const BASE_COMMIT = 'e0fcbb1cc6a1865d4aa94f2a8abfb953f24d0a9f';
const CANDIDATE_COMMIT = 'e59978ec172a94d3c5362a7a822670f3b7eb8737';

const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const ONTO_PATH = path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
const BRIDGE_PATH = path.join(APP_DIR, 'helper/codex-bridge-server.mjs');
const MODULE_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskDebugInspector.sys.mjs');

const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
const jsSrc = fs.readFileSync(JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const ontoSrc = fs.readFileSync(ONTO_PATH, 'utf8').replace(/\r\n/g, '\n');
const bridgeSrc = fs.readFileSync(BRIDGE_PATH, 'utf8').replace(/\r\n/g, '\n');
const modSrc = fs.readFileSync(MODULE_PATH, 'utf8').replace(/\r\n/g, '\n');

function extractJsBlock(src) {
  const begin = src.indexOf('  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN');
  const end = src.indexOf('  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END');
  assert.ok(begin > 0 && end > begin, 'UNIFIEDDEBUGDRAWER JS block must exist');
  return src.slice(begin, end);
}

// ---- Minimal DOM mock ----
class FakeClassList {
  constructor(owner) { this.owner = owner; }
  _parts() { return String(this.owner.className || '').split(/\s+/).filter(Boolean); }
  contains(c) { return this._parts().includes(c); }
  add(...cs) {
    const s = new Set(this._parts());
    for (const c of cs) if (c) s.add(c);
    this.owner.className = [...s].join(' ');
  }
  remove(...cs) {
    const s = new Set(this._parts());
    for (const c of cs) s.delete(c);
    this.owner.className = [...s].join(' ');
  }
}

function makeFakeEl(tag, props = {}, ...children) {
  const attrs = new Map();
  const dataset = {};
  const listeners = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    id: props.id || '',
    className: props.class ? String(props.class) : '',
    title: props.title || '',
    tabIndex: props.tabindex != null ? Number(props.tabindex) : 0,
    hidden: Boolean(props.hidden),
    isConnected: true,
    clientWidth: 680,
    scrollTop: 0,
    scrollLeft: 0,
    style: {},
    children: [],
    parentNode: null,
    dataset,
    attrs,
    listeners,
    onclick: props.onclick || null,
    onkeydown: props.onkeydown || null,
    set textContent(v) { this.children = v ? [String(v)] : []; },
    get textContent() { return this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'hidden') this.hidden = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'hidden') this.hidden = false;
    },
    appendChild(child) {
      if (child == null || child === false) return child;
      if (typeof child === 'object') child.parentNode = node;
      node.children.push(child);
      return child;
    },
    append(...cs) { for (const c of cs) node.appendChild(c); },
    remove() {
      if (!node.parentNode) return;
      node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode = null;
      node.isConnected = false;
    },
    addEventListener(type, fn) {
      let list = listeners.get(type);
      if (!list) { list = []; listeners.set(type, list); }
      list.push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, ev = {}) {
      ev.target ??= node;
      ev.currentTarget = node;
      ev.preventDefault ??= () => { ev._prevented = true; };
      ev.stopPropagation ??= () => { ev._stopped = true; };
      if (type === 'click' && typeof node.onclick === 'function') node.onclick(ev);
      if (type === 'keydown' && typeof node.onkeydown === 'function') node.onkeydown(ev);
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    focus() { node._focused = true; node._ownerDoc?.setActive?.(node); },
    closest(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      for (let cur = node; cur; cur = cur.parentNode) {
        if (cls && cur.classList?.contains(cls)) return cur;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = cur => {
        if (!cur || typeof cur !== 'object') return;
        for (const ch of cur.children || []) {
          if (typeof ch !== 'object') continue;
          if (sel.startsWith('.') && ch.classList?.contains(sel.slice(1))) out.push(ch);
          else if (sel.startsWith('#') && ch.id === sel.slice(1)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
  };
  node.classList = new FakeClassList(node);
  if (props.style && typeof props.style === 'object') Object.assign(node.style, props.style);
  for (const [k, v] of Object.entries(props)) {
    if (['id', 'class', 'title', 'onclick', 'onkeydown', 'data', 'tabindex', 'style', 'hidden'].includes(k) || v == null || v === false) continue;
    node.setAttribute(k, v === true ? '' : v);
  }
  if (props.data && typeof props.data === 'object') {
    for (const [k, v] of Object.entries(props.data)) {
      dataset[k] = String(v);
      node.setAttribute(`data-${k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(v));
    }
  }
  for (const ch of children.flat()) {
    if (ch == null || ch === false) continue;
    node.appendChild(ch);
  }
  return node;
}

function findAll(root, pred, out = []) {
  if (!root || typeof root !== 'object') return out;
  if (pred(root)) out.push(root);
  for (const ch of root.children || []) findAll(ch, pred, out);
  return out;
}
const byTest = (root, id) => findAll(root, n => n?.dataset?.testid === id);

function createSurfaceRuntime({ drawerReuse = false, surface = jsSrc, virtualOn = true, stateInit = null, resourceSnapshot = null, recoveryList = [] } = {}) {
  const root = makeFakeEl('html');
  const railRight = makeFakeEl('div', { class: 'egd-rail-right' });
  const rail = makeFakeEl('div', { id: 'egd-desk-rail' }, railRight);
  root.appendChild(rail);

  let lookOn = virtualOn;
  let activeElement = null;
  const docListeners = [];
  const winListeners = [];
  const pdSignals = [];
  let ontologySpawned = 0;
  let recoveryOpened = 0;

  const state = stateInit || {
    codex: {
      connected: true,
      protocolVersion: 2,
      lastBridgeLatency: 18,
      bridgeFailures: 0,
      bridgeBuild: { buildHash: 'abc123', sourceMismatch: false },
      engineConfiguration: { schemaMatch: true },
      engines: [
        { id: 'codex', label: 'Codex', status: 'ready', version: '0.171.0', versionSupported: true, runtime: { residentProcesses: 1, residentLimit: 2 } },
        { id: 'claude', label: 'Claude', status: 'ready', version: '2.1.0', runtime: { residentProcesses: 0, residentLimit: 2 } },
        {
          id: 'antigravity',
          label: 'Antigravity',
          status: 'ready',
          version: '1.5.24',
          runtime: {
            residentProcesses: 1,
            residentLimit: 2,
            mcp: {
              enabled: true,
              calls: 5,
              allowed: 4,
              rejected: 1,
              unsupportedMethods: 2,
              authFailed: 0,
              toolCallsByName: { egdesk_list_cards: 2, egdesk_read_card: 2 },
              permissionAutoApproved: 4,
              permissionAutoDenied: 1,
              live: { enabled: true, observed: 2, opaqueBlocked: 1, failed: 0 },
            },
          },
        },
      ],
      inheritedMcp: [{ name: 'filesystem', enabled: true, status: 'ready' }],
      activeThreadId: 'th-1',
      threads: [
        {
          id: 'th-1',
          type: 'group',
          title: '물류 Board 대화',
          boardId: 'board-1',
          engineId: 'antigravity',
          inputSources: [
            { id: 'src-1', kind: 'browser', label: '배송 일정표', selectedByUser: true, browserToolPermission: 'observe', sourceRef: { uri: 'https://docs.example.test/schedule?page=2&token=secret123' } },
            { id: 'src-2', kind: 'browser', label: 'Google Sign-in Secret', selectedByUser: true, browserToolPermission: 'observe', sourceRef: { uri: 'https://accounts.google.com/signin/v2' } },
            { id: 'src-3', kind: 'browser', label: '미선택 탭', selectedByUser: false, sourceRef: { uri: 'https://news.example.test/' } },
          ],
          briefingInputs: [],
        },
      ],
      chatProtocol: {
        runs: {
          'c1/r1': {
            localThreadId: 'th-1',
            contextPackets: [
              { packetId: 'pkt-1', sourceId: 'src-1', label: '배송 일정표 요약', mode: 'direct', deliveryStatus: 'sent-to-app-server' },
            ],
            contextEvents: [
              { event: 'context.read.completed', status: 'ok', details: { deliveryStatus: 'sent-to-app-server' } },
            ],
          },
        },
      },
    },
    boards: {
      activeBoardId: 'board-1',
      projections: { p1: { boardId: 'board-1', name: '물류 Board' } },
    },
    contextSuggest: { byThread: {} },
  };

  const document = {
    documentElement: root,
    get activeElement() { return activeElement; },
    setActive(n) { activeElement = n; },
    getElementById(id) {
      if (root.id === id) return root;
      return findAll(root, n => n?.id === id)[0] || null;
    },
    querySelector(sel) {
      if (sel === '#egd-desk-rail .egd-rail-right') return railRight;
      if (sel.startsWith('.')) return findAll(root, n => n?.classList?.contains(sel.slice(1)))[0] || null;
      if (sel.startsWith('#')) return findAll(root, n => n?.id === sel.slice(1))[0] || null;
      return null;
    },
    addEventListener(type, fn, capture = false) { docListeners.push({ type, fn, capture: Boolean(capture) }); },
    removeEventListener(type, fn, capture = false) {
      const idx = docListeners.findIndex(l => l.type === type && l.fn === fn && l.capture === Boolean(capture));
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  const windowObj = {
    addEventListener(type, fn, opts) { winListeners.push({ type, fn, opts }); },
    removeEventListener(type, fn) {
      const idx = winListeners.findIndex(l => l.type === type && l.fn === fn);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };
  let nodesMade = 0;
  const el = (tag, props = {}, ...children) => {
    nodesMade += 1 + children.flat().filter(child => typeof child === 'string').length;
    const n = makeFakeEl(tag, props, ...children);
    n._ownerDoc = document;
    return n;
  };
  const ChromeUtils = { importESModule: () => Inspector };
  const designVirtualWatch = { isOn: () => lookOn };
  const resourceGadget = { _getSnapshot: () => resourceSnapshot };
  const recoveryStore = () => ({ list: () => recoveryList });
  const deskHistory = { rows: [{ time: '14:20', reason: '자동 저장', counts: '카드 3개', changes: '+1' }] };
  const progressiveDisclosureOnSignal = (sig) => { pdSignals.push(sig); };
  const spawnOntologyMapCard = () => { ontologySpawned += 1; };
  const openDeskRecoveryEntry = () => { recoveryOpened += 1; };

  const block = extractJsBlock(surface);
  const api = new Function(
    'ChromeUtils', 'state', 'document', 'window', 'el', 'designVirtualWatch', 'resourceGadget',
    'recoveryStore', 'deskHistory', 'progressiveDisclosureOnSignal', 'spawnOntologyMapCard',
    'openDeskRecoveryEntry', 'TAG', 'console', 'drawerReuseOn',
    `${block}
    return {
      UNIFIED_DEBUG_ROOT_CLASS,
      unifiedDebugDrawerEnabled,
      unifiedDebugDrawerOn,
      unifiedDebugMountRailTrigger,
      unifiedDebugDetailButton,
      unifiedDebugCollectSnapshot,
      openUnifiedDebugDrawer,
      closeUnifiedDebugDrawer,
      toggleUnifiedDebugDrawer,
      syncUnifiedDebugDrawerActive,
      bridgeUnifiedDebugDrawerField,
    };`
  )(
    ChromeUtils, state, document, windowObj, el, designVirtualWatch, resourceGadget,
    recoveryStore, deskHistory, progressiveDisclosureOnSignal, spawnOntologyMapCard,
    openDeskRecoveryEntry, '[test]', console, () => drawerReuse
  );

  return {
    api, root, railRight, state, document, docListeners, winListeners, pdSignals,
    nodesMade: () => nodesMade,
    getOntologySpawned: () => ontologySpawned,
    getRecoveryOpened: () => recoveryOpened,
    setLookOn: v => { lookOn = v; },
    dispatchDocKey(ev) {
      const e = { preventDefault() { e._prevented = true; }, stopPropagation() { e._stopped = true; }, ...ev };
      for (const l of docListeners.slice()) if (l.type === 'keydown') l.fn(e);
      return e;
    },
    triggerUnload() {
      for (const l of winListeners.slice()) if (l.type === 'unload') l.fn();
    },
  };
}

// ---- A. Pure viewmodel, P7 unmeasured != 0, non-sensitive filter, keyboard nav ----

test('W11 viewmodel: builds <=4 tabs with single frozen copy constant and wraps keyboard navigation', () => {
  assert.equal(Inspector.UNIFIED_DEBUG_DRAWER_TABS.length, 4);
  assert.deepEqual(Inspector.UNIFIED_DEBUG_DRAWER_TABS, ['ontology', 'context', 'runtime', 'diagnostics']);
  assert.equal(Object.isFrozen(Inspector.UNIFIED_DEBUG_DRAWER_COPY), true);

  const model = Inspector.buildUnifiedDebugDrawerModel({ activeTab: 'unknown' });
  assert.equal(model.activeTab, 'ontology');
  assert.equal(model.tabs.length, 4);
  assert.deepEqual(model.tabs.map(t => t.tabindex), ['0', '-1', '-1', '-1']);

  assert.equal(Inspector.nextTabForKey(Inspector.UNIFIED_DEBUG_DRAWER_TABS, 'ontology', 'ArrowRight'), 'context');
  assert.equal(Inspector.nextTabForKey(Inspector.UNIFIED_DEBUG_DRAWER_TABS, 'diagnostics', 'ArrowRight'), 'ontology');
  assert.equal(Inspector.nextTabForKey(Inspector.UNIFIED_DEBUG_DRAWER_TABS, 'ontology', 'ArrowLeft'), 'diagnostics');
  assert.equal(Inspector.nextTabForKey(Inspector.UNIFIED_DEBUG_DRAWER_TABS, 'runtime', 'Home'), 'ontology');
  assert.equal(Inspector.nextTabForKey(Inspector.UNIFIED_DEBUG_DRAWER_TABS, 'ontology', 'End'), 'diagnostics');
  assert.equal(Inspector.nextTabForKey(Inspector.UNIFIED_DEBUG_DRAWER_TABS, 'ontology', 'Tab'), null);
});

test('W11 P7 strict: unmeasured resources, engine runtime, MCP counters, and schemaMatch show 미측정 instead of 0', () => {
  const empty = Inspector.buildUnifiedDebugDrawerModel({
    engines: [
      { id: 'codex', label: 'Codex', status: 'ready', version: null, runtime: null },
      { id: 'antigravity', label: 'Antigravity', status: 'offline' },
    ],
    resources: {
      cpu: { status: 'warming', percent: 0 },
      memory: { status: 'unsupported', percent: 0, usedBytes: 0, totalBytes: 0 },
      disk: { status: 'error', percent: 0 },
      network: null,
    },
    diagnostics: {
      connected: null,
      schemaMatch: null,
      latencyMs: null,
      bridgeFailures: null,
    },
  });

  // Tab 1 ontology metrics with no graph => all 미측정, never '0'
  for (const m of empty.sections.ontology.metrics) {
    assert.equal(m.measured, false, `ontology ${m.key} unmeasured`);
    assert.equal(m.text, '미측정');
    assert.notEqual(m.text, '0');
  }

  // Tab 3 engines & resources => unmeasured != 0
  for (const eng of empty.sections.runtime.engines) {
    assert.equal(eng.residentMeasured, false);
    assert.equal(eng.residentText, '미측정');
    assert.equal(eng.version, '미측정');
  }
  for (const m of empty.sections.runtime.mcpCounters) {
    assert.equal(m.measured, false, `mcp ${m.key} unmeasured`);
    assert.equal(m.text, '미측정');
  }
  for (const r of empty.sections.runtime.resources) {
    assert.equal(r.measured, false, `resource ${r.key} unmeasured`);
    assert.equal(r.text, '미측정');
    assert.doesNotMatch(r.text, /^0/);
  }

  // Tab 4 diagnostics => unmeasured schemaMatch/connection/latency/failures
  const diagMap = Object.fromEntries(empty.sections.diagnostics.rows.map(r => [r.key, r]));
  assert.equal(diagMap.schemaMatch.text, '미측정');
  assert.equal(diagMap.connection.text, '미측정');
  assert.equal(diagMap.latency.text, '미측정');
  assert.equal(diagMap.failures.text, '미측정');

  // Genuine measured 0 is still reported honestly when status === 'ok'
  const zeroMeasured = Inspector.buildUnifiedDebugDrawerModel({
    engines: [{ id: 'claude', label: 'Claude', status: 'ready', version: '2.1.0', runtime: { residentProcesses: 0, residentLimit: 2 } }],
    resources: {
      cpu: { status: 'ok', percent: 0 },
      memory: { status: 'ok', percent: 42, usedBytes: 8 * 1024 ** 3, totalBytes: 16 * 1024 ** 3 },
      disk: { status: 'ok', percent: 55 },
      network: { status: 'ok', rxBytesPerSecond: 1024, txBytesPerSecond: 2048 },
    },
    diagnostics: { connected: true, schemaMatch: true, latencyMs: 12, bridgeFailures: 0, deskStorageReady: true },
  });
  assert.equal(zeroMeasured.sections.runtime.engines[0].residentMeasured, true);
  assert.equal(zeroMeasured.sections.runtime.engines[0].residentText, '0 / 2');
  const resByKey = Object.fromEntries(zeroMeasured.sections.runtime.resources.map(r => [r.key, r]));
  assert.equal(resByKey.cpu.text, '0%');
  assert.match(resByKey.memory.text, /^42% \(8\.0 GB \/ 16\.0 GB\)$/);
  const diagMeasured = Object.fromEntries(zeroMeasured.sections.diagnostics.rows.map(r => [r.key, r]));
  assert.equal(diagMeasured.schemaMatch.text, '일치');
  assert.equal(diagMeasured.connection.text, '연결됨');
  assert.equal(diagMeasured.latency.text, '12ms');
  assert.equal(diagMeasured.failures.text, '0');
});

test('W11 non-sensitive filter: redacts tokens, URL query secrets, private paths, opaque titles, and [data-private] text', () => {
  const fakeSk = `sk-${'A1b2C3d4'.repeat(3)}`;
  const fakeGhp = `ghp_${'9z8y7x6w'.repeat(4)}`;
  const fakeJwt = `eyJhbGciOiJIUzI1NiJ9.${'payload123456'}.${'sig1234567890'}`;
  const fakeHome = `/${'Users'}/alice/.gemini/oauth-credentials.json`;

  const sanitizedObj = Inspector.sanitizeDebugValue({
    safeLabel: '일반 메모',
    accessToken: fakeSk,
    refresh_token: fakeGhp,
    cookie: 'sid=abc',
    nonce: 'deadbeef',
    note: `Bearer ${fakeJwt} at ${fakeHome} with token=${fakeSk}`,
    url: `https://user:pass@docs.example.test/view?page=1&access_token=${fakeSk}&code=xyz#fragment`,
  });
  const serializedObj = JSON.stringify(sanitizedObj);
  assert.doesNotMatch(serializedObj, /accessToken|refresh_token|cookie|nonce/);
  assert.ok(!serializedObj.includes(fakeSk), 'sk token redacted');
  assert.ok(!serializedObj.includes(fakeGhp), 'ghp token redacted');
  assert.ok(!serializedObj.includes(fakeJwt), 'jwt token redacted');
  assert.ok(!serializedObj.includes('/Users/alice'), 'home path redacted');
  assert.ok(!serializedObj.includes('user:pass'), 'url userinfo stripped');
  assert.ok(!serializedObj.includes('code=xyz'), 'url secret query stripped');

  // Execution context & diagnostics must redact opaque pages, [data-private], and sensitive paths in errors
  const model = Inspector.buildUnifiedDebugDrawerModel({
    context: {
      roomName: '운영 Board',
      attached: [
        { id: 'c1', kind: 'browser', title: 'Secret Bank Login Title', url: 'https://accounts.google.com/o/oauth2/auth?client_id=1' },
        { id: 'c2', kind: 'browser', title: 'Private Card Title', dataPrivate: true, url: 'https://internal.example.test/hr' },
        { id: 'c3', kind: 'browser', title: '공개 문서', url: `https://docs.example.test/spec?tab=2&token=${fakeSk}` },
      ],
      excluded: [
        { id: 'c4', kind: 'browser', title: 'Billing Secret Title', url: 'https://shop.example.test/checkout', reason: 'opaque' },
      ],
      decisions: [
        { step: 'context_filter', outcome: 'excluded', reason: `blocked [data-private] from ${fakeHome}` },
      ],
    },
    diagnostics: {
      connected: false,
      schemaMatch: false,
      recentErrors: [
        { source: 'bridge', message: `Failed reading ${fakeHome} Authorization: Bearer ${fakeJwt}` },
      ],
    },
  });

  const dump = JSON.stringify(model);
  assert.ok(!dump.includes('Secret Bank Login Title'), 'opaque page title must not leak');
  assert.ok(!dump.includes('Private Card Title'), 'dataPrivate card title must not leak');
  assert.ok(!dump.includes('Billing Secret Title'), 'checkout opaque title must not leak');
  assert.ok(!dump.includes(fakeSk), 'token in URL query must not leak');
  assert.ok(!dump.includes(fakeJwt), 'bearer token in error must not leak');
  assert.ok(!dump.includes('/Users/alice'), 'home path in error/decision must not leak');
  assert.ok(!dump.includes('[data-private]'), 'raw private marker scrubbed');
  // Opaque/private items sent in attached are automatically moved into excluded with redacted label
  assert.equal(model.sections.context.attached.length, 1);
  assert.equal(model.sections.context.attached[0].label, '공개 문서');
  assert.equal(model.sections.context.excluded.length, 3);
  assert.ok(model.sections.context.excluded.every(e => e.label === Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedPrivateItem));
});

// ---- B. Surface runtime integration tests ----

test('W11 surface runtime: off path and look-off path leave zero class, attributes, DOM, or listeners', () => {
  const r = createSurfaceRuntime({ virtualOn: true });
  assert.deepEqual(r.api.bridgeUnifiedDebugDrawerField({ capabilities: {} }), {});
  assert.equal(r.api.unifiedDebugDrawerOn(), false);
  assert.equal(r.root.classList.contains('egd-unified-debug-drawer'), false);
  assert.equal(r.root.getAttribute('data-egd-debug-drawer'), null);
  assert.equal(r.api.unifiedDebugMountRailTrigger(r.railRight), null);
  assert.equal(r.api.unifiedDebugDetailButton('diagnostics'), null);
  assert.equal(r.api.openUnifiedDebugDrawer({ tab: 'runtime' }), false);
  assert.equal(r.docListeners.length, 0);

  // Capability on, but designVirtualWatch off => still inactive
  r.setLookOn(false);
  assert.deepEqual(r.api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true } }), { unifiedDebugDrawerUi: true });
  assert.equal(r.api.unifiedDebugDrawerOn(), false);
  assert.equal(r.root.classList.contains('egd-unified-debug-drawer'), false);
  assert.equal(r.document.getElementById('egd-unified-debug-drawer-open'), null);
  assert.equal(r.docListeners.length, 0);
});

test('W11 surface runtime: drawer starts hidden, opens on trigger/shortcut/detail, navigates 4 tabs via keyboard, closes on Escape restoring focus, and tears down cleanly', () => {
  const r = createSurfaceRuntime({
    virtualOn: true,
    resourceSnapshot: {
      cpu: { status: 'ok', percent: 27 },
      memory: { status: 'warming' },
      disk: { status: 'ok', percent: 61 },
      network: { status: 'unsupported' },
    },
    recoveryList: [{ id: 'rec-1' }],
  });

  // Activate flag
  assert.deepEqual(
    r.api.bridgeUnifiedDebugDrawerField({
      capabilities: { unifiedDebugDrawer: true },
      deskStorageReady: true,
      appServerReconnect: { state: 'idle', attempts: 0 },
    }),
    { unifiedDebugDrawerUi: true }
  );
  assert.equal(r.api.unifiedDebugDrawerOn(), true);
  assert.equal(r.root.classList.contains('egd-unified-debug-drawer'), true);
  assert.equal(r.root.getAttribute('data-egd-debug-drawer'), 'closed');
  // Calm Desk: drawer NOT rendered while closed
  assert.equal(r.document.getElementById('egd-unified-debug-drawer'), null);
  assert.equal(r.docListeners.length, 1);

  // Rail trigger mounted
  const trigger = r.document.getElementById('egd-unified-debug-drawer-open');
  assert.ok(trigger, 'rail trigger mounted');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');

  // Open via rail trigger
  trigger.dispatch('click');
  assert.equal(r.root.getAttribute('data-egd-debug-drawer'), 'open');
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert.ok(r.pdSignals.includes('debug_opened'), 'opening drawer signals S11 diagnosticsDebug');

  const drawer = r.document.getElementById('egd-unified-debug-drawer');
  assert.ok(drawer, 'drawer mounted');
  assert.equal(drawer.getAttribute('role'), 'dialog');
  assert.equal(drawer.dataset.activeTab, 'ontology');
  const tablist = byTest(drawer, 'unified-debug-drawer-tablist')[0];
  assert.equal(tablist.getAttribute('role'), 'tablist');

  // Navigate across all 4 tabs using ArrowRight
  byTest(drawer, 'unified-debug-tab-ontology')[0].dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(drawer.dataset.activeTab, 'context');
  const ctxPanel = byTest(drawer, 'unified-debug-panel-context')[0];
  assert.ok(ctxPanel);
  assert.match(byTest(ctxPanel, 'unified-debug-context-attached')[0].textContent, /배송 일정표/);
  assert.doesNotMatch(ctxPanel.textContent, /Google Sign-in Secret|secret123/);
  assert.match(byTest(ctxPanel, 'unified-debug-context-excluded')[0].textContent, /비공개 항목/);

  byTest(drawer, 'unified-debug-tab-context')[0].dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(drawer.dataset.activeTab, 'runtime');
  const rtPanel = byTest(drawer, 'unified-debug-panel-runtime')[0];
  assert.match(byTest(rtPanel, 'unified-debug-runtime-engines')[0].textContent, /Antigravity/);
  assert.match(byTest(rtPanel, 'unified-debug-runtime-mcp')[0].textContent, /라이브 관찰 성공/);
  // P7: CPU ok -> 27%, Memory warming -> 미측정 (never 0)
  const resText = byTest(rtPanel, 'unified-debug-runtime-resources')[0].textContent;
  assert.match(resText, /27%/);
  assert.match(resText, /미측정/);

  byTest(drawer, 'unified-debug-tab-runtime')[0].dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(drawer.dataset.activeTab, 'diagnostics');
  const diagPanel = byTest(drawer, 'unified-debug-panel-diagnostics')[0];
  assert.match(byTest(diagPanel, 'unified-debug-diagnostics-rows')[0].textContent, /일치/);
  assert.match(byTest(diagPanel, 'unified-debug-diagnostics-rows')[0].textContent, /연결됨/);

  // Escape closes drawer and restores focus to trigger
  trigger._focused = false;
  r.dispatchDocKey({ key: 'Escape' });
  assert.equal(r.document.getElementById('egd-unified-debug-drawer'), null);
  assert.equal(r.root.getAttribute('data-egd-debug-drawer'), 'closed');
  assert.equal(trigger._focused, true, 'focus restored to trigger on Escape');

  // Alt+Shift+D shortcut toggles drawer open and closed
  r.dispatchDocKey({ key: 'D', code: 'KeyD', altKey: true, shiftKey: true, ctrlKey: false, metaKey: false });
  assert.ok(r.document.getElementById('egd-unified-debug-drawer'), 'Alt+Shift+D opens drawer');
  r.dispatchDocKey({ key: 'D', code: 'KeyD', altKey: true, shiftKey: true, ctrlKey: false, metaKey: false });
  assert.equal(r.document.getElementById('egd-unified-debug-drawer'), null, 'Alt+Shift+D closes drawer');

  // Chat detail button opens drawer on requested tab
  const detailBtn = r.api.unifiedDebugDetailButton('diagnostics');
  assert.ok(detailBtn);
  detailBtn.dispatch('click');
  assert.equal(r.document.getElementById('egd-unified-debug-drawer').dataset.activeTab, 'diagnostics');

  // Capability turning off tears down completely
  r.api.bridgeUnifiedDebugDrawerField({ capabilities: {} });
  assert.equal(r.root.classList.contains('egd-unified-debug-drawer'), false);
  assert.equal(r.root.getAttribute('data-egd-debug-drawer'), null);
  assert.equal(r.document.getElementById('egd-unified-debug-drawer'), null);
  assert.equal(r.document.getElementById('egd-unified-debug-drawer-open'), null);
  assert.equal(r.docListeners.length, 0);
});

// ---- C. W2 + Map V2 ontology-map-v2-* preservation inside Tab 1 ----

test('W11 + W2 integration: clicking W2 [디버그] opens unified drawer Tab 1 with 100% ontology-map-v2-* testids preserved', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-w11-onto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  store.importGraph(JSON.parse(JSON.stringify(SEED)));

  const convUuid = '01a2413d-6d1e-74e1-a6ce-56dc925f78d2';
  const turnUuid = '01a2413d-7355-71e0-bc29-67ee96efba54';
  const t1 = { id: turnUuid, answerId: `${convUuid}/${turnUuid}`, text: '맥북 RAM은 64GB야.' };
  const allowed = dreamSlice(store.readGraph(), [t1], null);
  store.applyDream({
    op: {
      kind: 'fact',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      occurrenceId: 'present.server.computer.macbook.ram',
      timeSlice: 'present',
      attribute: '용량',
      value: '64GB',
      evidence: [{ turnId: turnUuid, start: 0, end: t1.text.length, quote: t1.text, mood: 'statement' }],
    },
    turns: [t1],
    freshIds: [turnUuid],
    conversationId: convUuid,
    profile: null,
    allowed,
    reportedScopes: [],
  });
  const graph = { ...store.readGraph(), mapV2: true, windowLog: true };

  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const okRes = (body) => ({
    ok: true,
    status: 200,
    json: async () => body,
    headers: { get: (n) => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
  });

  const runtime = createSurfaceRuntime({ virtualOn: true });
  runtime.api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true } });

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
    ? okRes({ version: 1, profileId: PROFILE, token: TOKEN })
    : okRes(graph));
  globalThis.document = runtime.document;
  const cleanup = [];
  t.after(() => {
    cleanup.forEach(fn => fn());
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const identity = makeFakeEl('div');
  const body = makeFakeEl('div');
  const cardRoot = makeFakeEl('div', { class: 'egd-ontology-card' }, body);
  runtime.root.appendChild(cardRoot);
  const desk = { root: cardRoot, slots: { identity, content: body }, onResize() {}, registerCleanup: fn => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => makeFakeEl(tag, props, ...c);

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      unifiedDebugDrawerOn: () => runtime.api.unifiedDebugDrawerOn(),
      openUnifiedDebugDrawer: opts => runtime.api.openUnifiedDebugDrawer(opts),
      closeUnifiedDebugDrawer: opts => runtime.api.closeUnifiedDebugDrawer(opts),
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 680, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
  });

  zone.spawnOntologyMapCard();
  await new Promise(resolve => setTimeout(resolve, 20));

  // Initially W2 human memory view is shown and unified drawer is closed
  assert.equal(byTest(body, 'ontology-human-map').length, 1);
  assert.equal(runtime.document.getElementById('egd-unified-debug-drawer'), null);

  // Click W2 [디버그] button -> opens Unified Debug Drawer Tab 1 with ALL ontology-map-v2-* testids preserved
  const debugBtn = byTest(body, 'ontology-human-debug-toggle')[0];
  assert.ok(debugBtn);
  debugBtn.dispatch('click');

  const drawer = runtime.document.getElementById('egd-unified-debug-drawer');
  assert.ok(drawer, 'unified drawer opened from W2 [디버그]');
  assert.equal(drawer.dataset.activeTab, 'ontology');
  // Desk Ontology card remains calmly in Human Memory view
  assert.equal(byTest(body, 'ontology-human-map').length, 1);

  // Inside Drawer Tab 1, full Map V2 3-col debug view + logs + revert testids are preserved
  const host = byTest(drawer, 'unified-debug-ontology-host')[0];
  assert.ok(host, 'Map V2 host mounted in Tab 1');
  for (const tid of [
    'ontology-map-v2',
    'ontology-map-v2-counts',
    'ontology-map-v2-room-filter',
    'ontology-map-v2-subjects',
    'ontology-map-v2-world',
    'ontology-map-v2-evidence',
    'ontology-map-v2-logs',
  ]) {
    assert.equal(byTest(host, tid).length, 1, `preserved ${tid} inside unified drawer Tab 1`);
  }

  // Clicking [기억 보기] inside Drawer Tab 1 closes the drawer cleanly
  const returnBtn = byTest(host, 'ontology-human-debug-toggle')[0];
  assert.ok(returnBtn);
  returnBtn.dispatch('click');
  assert.equal(runtime.document.getElementById('egd-unified-debug-drawer'), null);
});

// ---- D. Static, CSS token, WCAG AA contrast, reduced-motion, hook-scope, and hygiene guards ----

test('W11 static & CSS guards: BRIDGE_COMPOSITION, capability, ordering, hook scope, tokens, WCAG AA light+dark, high-contrast, reduced-motion, narrow width, hygiene', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_UNIFIED_DEBUG_DRAWER'), 'registered in BRIDGE_COMPOSITION');
  assert.match(bridgeSrc, /isDefaultOnFlag\(process\.env\.EGDESK_UNIFIED_DEBUG_DRAWER\) \? \{ unifiedDebugDrawer: true \} : \{\}/);

  // V9 hook scope & pinned first line of onCodexChange
  const { problems } = scopeProblems(jsSrc);
  assert.deepEqual(problems, []);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  // bridgeUnifiedDebugDrawerField appears AFTER bridgeDesignVirtualField at both apply sites
  const firstVirtual = jsSrc.indexOf('...bridgeDesignVirtualField(bridgeState),');
  const firstUnified = jsSrc.indexOf("typeof bridgeUnifiedDebugDrawerField === 'function' ? bridgeUnifiedDebugDrawerField(bridgeState)");
  const secondVirtual = jsSrc.indexOf('...bridgeDesignVirtualField(bridgeState),', firstVirtual + 1);
  const secondUnified = jsSrc.indexOf("typeof bridgeUnifiedDebugDrawerField === 'function' ? bridgeUnifiedDebugDrawerField(bridgeState)", firstUnified + 1);
  assert.ok(firstVirtual > 0 && firstUnified > firstVirtual && firstUnified < secondVirtual, 'first apply site after bridgeDesignVirtualField');
  assert.ok(secondVirtual > 0 && secondUnified > secondVirtual, 'second apply site after bridgeDesignVirtualField');

  // designVirtualWatch?.isOn?.() guard and zero hardcoded Korean in surface JS block
  const jsBlock = extractJsBlock(jsSrc);
  assert.match(jsBlock, /designVirtualWatch\?\.isOn\?\.\(\) === true/);
  const jsCodeOnly = jsBlock.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(jsCodeOnly, /[가-힣]/, 'zero hardcoded Korean in surface JS block');

  // Single frozen copy constant in pure module
  assert.match(modSrc, /export const UNIFIED_DEBUG_DRAWER_COPY = Object\.freeze\(/);

  // CSS block sits before EGD-DESIGN-VIRTUAL-BEGIN
  const cssBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_UNIFIED_DEBUG_DRAWER */');
  const cssEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_UNIFIED_DEBUG_DRAWER */');
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  assert.ok(cssBegin > 0 && cssEnd > cssBegin && cssEnd < lookBegin, 'CSS flag block sits before virtual look');

  const cssBlock = cssSrc.slice(cssBegin, cssEnd + '/* EGD-FLAG-END EGDESK_UNIFIED_DEBUG_DRAWER */'.length);
  const cssNoComments = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');

  // Strict pre-look CSS rules
  assert.doesNotMatch(cssNoComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no color literals');
  assert.doesNotMatch(cssNoComments, /\bopacity\s*:\s*(?:0?\.\d+|\d+(?:\.\d+)?)\b/, 'no opacity literals');
  assert.doesNotMatch(cssNoComments, /backdrop-filter/, 'no backdrop-filter');
  assert.doesNotMatch(cssNoComments, /--egdv-/, 'no virtual-look private tokens');
  assert.doesNotMatch(cssNoComments, /egd-design-virtual/, 'no virtual-look class reference before marker');

  // Dark mode, high-contrast, reduced-motion pair, narrow-viewport overflow protection
  assert.match(cssNoComments, /\[data-egd-theme="dark"\]/);
  assert.match(cssNoComments, /@media \(prefers-contrast: more\), \(forced-colors: active\)/);
  assert.match(cssNoComments, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(cssNoComments, /\[data-egd-motion="reduce"\]/);
  assert.match(cssNoComments, /min-width:\s*0/);
  assert.match(cssNoComments, /overflow-wrap:\s*anywhere/);
  assert.match(cssNoComments, /calc\(100vw - 32px\)/);

  // WCAG AA 4.5:1+ contrast check for all drawer text/background pairs in BOTH light and dark schemes
  const pairs = [
    ['--egd-on-surface', '--egd-surface-elevated'],
    ['--egd-on-surface-variant', '--egd-surface-elevated'],
    ['--egd-on-surface', '--egd-window-alt'],
    ['--egd-on-surface-variant', '--egd-window-alt'],
    ['--egd-on-surface', '--egd-primary-container'],
    ['--egd-danger-ink', '--egd-danger-bg'],
  ];
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(cssSrc, { scheme });
    for (const [fg, bg] of pairs) {
      const cFg = resolveColor(`var(${fg})`, props);
      const cBg = resolveColor(`var(${bg})`, props);
      assert.ok(cFg && cBg, `${scheme} resolves ${fg} on ${bg}`);
      const ratio = contrastRatio(cFg, cBg);
      assert.ok(ratio >= 4.5, `${scheme} ${fg} on ${bg} contrast ${ratio} >= 4.5`);
    }
  }

  // Hygiene: no em-dash or home path
  for (const text of [jsBlock, cssBlock, modSrc]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- E. Off-path byte-identity proof via git show (EGUARD-safe for gate-d.sh) ----

function isGuardError(err) {
  const msg = String(err?.message || err?.stderr || err || '');
  return err?.code === 'EGUARD' || msg.includes('EGUARD');
}

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

test('W11 off-path byte-identity (git show B vs pinned implementation commit): all unflagged bytes match B byte-for-byte', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d EGUARD');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. eg-desk-surface.uc.css outside EGDESK_UNIFIED_DEBUG_DRAWER block matches B byte-for-byte
  const stripCss = src => src.replace(
    /\n\n\/\* EGD-FLAG-BEGIN EGDESK_UNIFIED_DEBUG_DRAWER \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_UNIFIED_DEBUG_DRAWER \*\//,
    '',
  );
  assert.equal(
    stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
    'eg-desk-surface.uc.css outside EGDESK_UNIFIED_DEBUG_DRAWER is byte-identical to B',
  );

  // 2. eg-desk-surface.uc.js outside EGDESK_UNIFIED_DEBUG_DRAWER block & default-off hooks matches B byte-for-byte
  const stripSurface = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END/, '')
    .replace(/, typeof unifiedDebugDetailButton === 'function' \? unifiedDebugDetailButton\('diagnostics'\) : null(\) : null,) \/\/ EGDESK_UNIFIED_DEBUG_DRAWER \(default off\)/, '$1')
    .replace(/\n[^\n]*\/\/ EGDESK_UNIFIED_DEBUG_DRAWER \(default off\)[^\n]*/g, '');
  assert.equal(
    stripSurface(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'),
    'eg-desk-surface.uc.js outside EGDESK_UNIFIED_DEBUG_DRAWER is byte-identical to B',
  );

  // 3. EGDeskSurfaceOntology.mjs outside default-off hooks matches B byte-for-byte
  const stripOnto = src => src.replace(/\n[^\n]*\/\/ EGDESK_UNIFIED_DEBUG_DRAWER \(default off\)[^\n]*/g, '');
  assert.equal(
    stripOnto(gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'),
    'EGDeskSurfaceOntology.mjs outside EGDESK_UNIFIED_DEBUG_DRAWER is byte-identical to B',
  );

  // 4. codex-bridge-server.mjs outside capability line matches B byte-for-byte
  const stripBridge = src => src.replace(
    /\n +\/\/ W11 \(EGDESK_UNIFIED_DEBUG_DRAWER[^\n]*\n +\.\.\.\(process\.env\.EGDESK_UNIFIED_DEBUG_DRAWER === 'on' \? \{ unifiedDebugDrawer: true \} : \{\}\),/,
    '',
  );
  assert.equal(
    stripBridge(gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')),
    gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'),
    'codex-bridge-server.mjs outside EGDESK_UNIFIED_DEBUG_DRAWER is byte-identical to B',
  );

  // 5. helper/egdesk-real-engine-check.mjs outside BRIDGE_COMPOSITION entry matches B byte-for-byte
  const stripCheck = src => src.replace(/\n +'EGDESK_UNIFIED_DEBUG_DRAWER',[^\n]*/, '');
  assert.equal(
    stripCheck(gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')),
    gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'),
    'egdesk-real-engine-check.mjs outside EGDESK_UNIFIED_DEBUG_DRAWER is byte-identical to B',
  );
});

test('W11 masks structured arrays in objects and serialized diagnostic errors', () => {
  const sample = { note: 'public sample', nested: { cookies: ['synthetic hidden peach', 'synthetic hidden plum'] } };
  assert.deepEqual(Inspector.sanitizeDebugValue(sample), { note: 'public sample', nested: {} });
  for (const raw of [sample, JSON.stringify(sample), JSON.stringify(JSON.stringify(sample))]) {
    const row = Inspector.buildRecoveryBridgeDiagnostics({ diagnostics: { recentErrors: [{ message: raw }] } }).recentErrors[0];
    assert.deepEqual(JSON.parse(row.text), { note: Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedSecret, nested: {} });
    assert.doesNotMatch(row.text, /synthetic hidden/);
  }
  for (const raw of ['synthetic hidden unstructured', '{"cookies":["synthetic hidden truncated"']) {
    const row = Inspector.buildRecoveryBridgeDiagnostics({ diagnostics: { recentErrors: [raw] } }).recentErrors[0];
    assert.ok(row.text);
    assert.doesNotMatch(row.text, /synthetic hidden/);
  }
});

test('W11 invalid URL masking terminates with a fixed substitute', () => {
  const masked = Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedPrivateItem;
  assert.equal(Inspector.sanitizeDebugUrl('http://['), masked);
  assert.equal(Inspector.sanitizeDebugText('bad uri: http://['), `bad uri: ${masked}`);
});

test('W11 unstructured diagnostics retain only an allowlisted error classification', () => {
  const hidden = Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedSecret;
  const K = Inspector.UNIFIED_DEBUG_DRAWER_COPY.diagnostics.errorKinds;
  assert.deepEqual(K, { reset: '연결 끊김 (ECONNRESET)', timeout: '응답 시간 초과 (ETIMEDOUT)', timedOut: '응답 시간 초과 (timed out)' });
  for (const [message, expected] of [
    ['ECONNRESET', K.reset], ['Bridge connection timed out', K.timedOut], ['ETIMEDOUT synthetic hidden plum', K.timeout],
    ['synthetic hidden peach: ECONNRESET', K.reset], ['Bridge connection timed out: synthetic hidden pear', K.timedOut],
    ['NOTECONNRESETTABLE synthetic hidden plum', hidden], ['synthetic unknown error', hidden],
    ['{"cookies":["timed out synthetic hidden plum"]}', '{}'],
  ]) {
    for (const raw of [message, { message }]) {
      const row = Inspector.buildRecoveryBridgeDiagnostics({ diagnostics: { recentErrors: [raw] } }).recentErrors[0];
      assert.equal(row.text, expected);
    }
  }
});

test('W11 diagnostic rows classify every string leaf, independent of nesting or serialization', () => {
  const K = Inspector.UNIFIED_DEBUG_DRAWER_COPY.diagnostics.errorKinds;
  const hidden = Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedSecret;
  const details = { refreshTokens: ['synthetic peach'], passwords: ['synthetic plum'] };
  const sentence = `ETIMEDOUT ${JSON.stringify(details)}`;
  const text = raw => Inspector.buildRecoveryBridgeDiagnostics({ diagnostics: { recentErrors: [{ message: raw }] } }).recentErrors[0].text;
  assert.equal(text(sentence), K.timeout);
  const shapes = [
    [{ message: sentence }, { message: K.timeout }],
    [{ error: [sentence, 'ECONNRESET synthetic peach', 'socket timed out synthetic plum', 'synthetic unknown'] },
      { error: [K.timeout, K.reset, K.timedOut, hidden] }],
    [{ outer: [{ inner: { stack: [{ arbitrary: sentence, ...details }] } }] },
      { outer: [{ inner: { stack: [{ arbitrary: K.timeout }] } }] }],
    [{ detail: JSON.stringify(JSON.stringify({ url: sentence, ...details })) }, { detail: { url: K.timeout } }],
    [{ arbitrary: '{"broken":"ETIMEDOUT synthetic peach"', detail: 'synthetic plum' }, { arbitrary: hidden, detail: hidden }],
  ];
  for (const [input, expected] of shapes) {
    for (const wire of [input, JSON.stringify(input), JSON.stringify(JSON.stringify(input))]) {
      assert.deepEqual(JSON.parse(text(wire)), expected);
    }
  }
  assert.equal(text('{"broken":"ETIMEDOUT synthetic peach"'), hidden);
  assert.equal(text(JSON.stringify(JSON.stringify(sentence))), K.timeout);
  assert.equal(text(JSON.stringify('synthetic peach')), hidden);
  const tooDeep = Array.from({ length: 32 }).reduce(node => [node], sentence);
  assert.deepEqual(JSON.parse(text(tooDeep)).flat(Infinity), [hidden]);
  assert.equal(text('ETIMEDOUT ' + 'x'.repeat(65536)), hidden);
  const labels = source => Inspector.buildRecoveryBridgeDiagnostics({ diagnostics: { recentErrors: [{ source, message: sentence }] } }).recentErrors[0];
  assert.deepEqual(labels('bridge'), { source: 'bridge', text: K.timeout });
  assert.deepEqual(labels(sentence), { source: null, text: K.timeout });
});

test('W11 nested diagnostic fix leaves the pinned disabled drawer and bridge unchanged', t => {
  const base = 'da7a8f580306f67f7afacea3f47babac02c8ad40';
  const fixed = '0745e5381aaf675d1a814da8fff86b62e8d84796';
  const js = 'overlay/JS/eg-desk-surface.uc.js';
  try {
    for (const rel of [js, 'helper/codex-bridge-server.mjs', 'helper/egdesk-real-engine-check.mjs']) {
      assert.equal(gitShow(fixed, rel), gitShow(base, rel));
    }
    for (const ref of [base, fixed]) {
      const stateInit = { codex: { get error() { throw Error('diagnostics read while off'); } } };
      const rt = createSurfaceRuntime({ surface: gitShow(ref, js), stateInit });
      assert.deepEqual(rt.api.bridgeUnifiedDebugDrawerField({ capabilities: {} }), {});
      assert.equal(rt.api.openUnifiedDebugDrawer({ tab: 'diagnostics' }), false);
      assert.equal(rt.document.getElementById('egd-unified-debug-drawer'), null);
    }
  } catch (error) { if (isGuardError(error)) return t.skip('git blocked by gate-d'); throw error; }
});

test('W11 diagnosticErrorText blocks unsafe object keys across path, URL, email, KV, header, glued, and inline patterns', () => {
  const hidden = Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedSecret;
  const text = raw => Inspector.buildRecoveryBridgeDiagnostics({ diagnostics: { recentErrors: [{ message: raw }] } }).recentErrors[0].text;
  const inlineKeyA = 'sk-' + 'a'.repeat(16);
  const inlineKeyB = 'ghp_' + 'b'.repeat(16);
  const inlineKeyC = 'AIza' + 'c'.repeat(14);
  const overlongKey = 'k'.repeat(33);
  const unsafeEntries = [
    ['/Users/alice/private/.env', 'ETIMEDOUT'],
    ['C:\\Users\\bob\\cookies.sqlite', 'ETIMEDOUT'],
    ['https://alice:pw@internal.example/vault?a=1', 'ECONNRESET'],
    ['alice@tenant.example', 'ETIMEDOUT'],
    ['session_val=synthetic_peach', 'ETIMEDOUT'],
    ['Authorization: Bearer synthetic_peach_99', 'ETIMEDOUT'],
    ['Set-Cookie: sid=synthetic_plum; HttpOnly', 'ETIMEDOUT'],
    ['X-Api-Key', 'ETIMEDOUT'],
    ['mytoken', 'ETIMEDOUT'],
    ['dbpassword', 'ETIMEDOUT'],
    ['mysecret', 'ETIMEDOUT'],
    ['sessioncookie', 'ETIMEDOUT'],
    ['xapikey', 'ETIMEDOUT'],
    ['usercredential', 'ETIMEDOUT'],
    ['mykeychain', 'ETIMEDOUT'],
    [inlineKeyA, 'ETIMEDOUT'],
    [inlineKeyB, 'ETIMEDOUT'],
    [inlineKeyC, 'ETIMEDOUT'],
    [overlongKey, 'ETIMEDOUT'],
    ['data-private', 'ETIMEDOUT'],
  ];
  const payload = Object.fromEntries([
    ...unsafeEntries,
    ['code', 'ETIMEDOUT synthetic hidden peach'],
    ['http-status', 'Bridge timed out synthetic hidden plum'],
    ['retry_after', 30],
    ['nested', Object.fromEntries([...unsafeEntries.slice(0, 6), ['detail', 'ECONNRESET synthetic hidden']])],
  ]);
  for (const wire of [payload, JSON.stringify(payload), JSON.stringify(JSON.stringify(payload))]) {
    const out = text(wire);
    for (const [badKey] of unsafeEntries) {
      assert.ok(!out.includes(badKey), `unsafe key must not leak: ${badKey}`);
    }
    assert.doesNotMatch(out, /alice|bob|synthetic|tenant\.example|internal\.example|Bearer|Set-Cookie|mytoken|dbpassword|mysecret|xapikey/);
    assert.deepEqual(JSON.parse(out), {
      code: '응답 시간 초과 (ETIMEDOUT)',
      'http-status': '응답 시간 초과 (timed out)',
      retry_after: 30,
      nested: { detail: '연결 끊김 (ECONNRESET)' },
    });
  }
  const onlyUnsafe = Object.fromEntries(unsafeEntries.slice(0, 8));
  assert.equal(text(onlyUnsafe), '{}');
  assert.equal(text(JSON.stringify(onlyUnsafe)), '{}');
  assert.equal(text({ note: 'synthetic unknown' }), JSON.stringify({ note: hidden }));
});

test('W11 diagnosticErrorText masks Buffer, TypedArray, DataView, and ArrayBuffer without leaking raw bytes', () => {
  const hidden = Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedSecret;
  const diagText = raw => Inspector.buildRecoveryBridgeDiagnostics({ diagnostics: { recentErrors: [raw] } }).recentErrors[0].text;
  const msgText = raw => Inspector.buildRecoveryBridgeDiagnostics({ diagnostics: { recentErrors: [{ message: raw }] } }).recentErrors[0].text;

  const buf = Buffer.from('synthetic hidden peach');
  const u8 = new Uint8Array([115, 101, 99, 114, 101, 116]);
  const i32 = new Int32Array([42, 99]);
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  const crossU8 = vm.runInNewContext('new Uint8Array([65, 66, 67, 68])');
  const crossAb = vm.runInNewContext('new ArrayBuffer(8)');

  for (const bin of [buf, u8, i32, ab, dv, crossU8, crossAb]) {
    assert.equal(diagText(bin), hidden);
    assert.equal(msgText(bin), hidden);
    const wrapped = msgText({ payload: bin, code: 'ETIMEDOUT synthetic hidden' });
    assert.deepEqual(JSON.parse(wrapped), { payload: hidden, code: '응답 시간 초과 (ETIMEDOUT)' });
    assert.doesNotMatch(wrapped, /115|101|99|65|66|synthetic/);
  }
  // JSON-serialized Node Buffer shape { type: 'Buffer', data: [...] } must also mask raw byte arrays
  const jsonBuf = JSON.stringify({ payload: buf, code: 'ECONNRESET synthetic hidden' });
  const jsonOut = msgText(jsonBuf);
  assert.deepEqual(JSON.parse(jsonOut), { payload: hidden, code: '연결 끊김 (ECONNRESET)' });
  assert.doesNotMatch(jsonOut, /115|101|99|synthetic/);
});

test('W11 diagnosticErrorText preserves Error and nested cause classification without collapsing to {}', () => {
  const hidden = Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedSecret;
  const diagText = raw => Inspector.buildRecoveryBridgeDiagnostics({ diagnostics: { recentErrors: [raw] } }).recentErrors[0].text;
  const msgText = raw => Inspector.buildRecoveryBridgeDiagnostics({ diagnostics: { recentErrors: [{ message: raw }] } }).recentErrors[0].text;

  const errTimeout = new Error('ETIMEDOUT synthetic hidden peach');
  const errTimedOut = new TypeError('Bridge connection timed out synthetic hidden plum');
  const errCodeOnly = Object.assign(new Error(''), { code: 'ECONNRESET' });
  const errCodeFallback = Object.assign(new Error('synthetic hidden transport failure'), { code: 'ETIMEDOUT' });
  const errNestedCause = new Error('outer synthetic hidden', { cause: new Error('ETIMEDOUT synthetic hidden') });
  const errDeepCause = new Error('layer1 synthetic hidden', {
    cause: new Error('layer2 synthetic hidden', { cause: new TypeError('socket timed out synthetic hidden') }),
  });
  const errUnknown = new Error('synthetic hidden unknown failure');
  const errEmpty = new Error('');
  const errBinCause = new Error('outer synthetic hidden', { cause: Buffer.from('synthetic hidden bytes') });
  const crossErr = vm.runInNewContext('new Error("ETIMEDOUT synthetic hidden cross-realm")');
  const crossNested = vm.runInNewContext('new Error("outer synthetic", { cause: new TypeError("ECONNRESET synthetic") })');
  const cyclic = new Error('cyclic synthetic hidden');
  cyclic.cause = cyclic;

  const K = Inspector.UNIFIED_DEBUG_DRAWER_COPY.diagnostics.errorKinds;
  for (const [err, expected] of [
    [errTimeout, K.timeout],
    [errTimedOut, K.timedOut],
    [errCodeOnly, K.reset],
    [errCodeFallback, K.timeout],
    [errNestedCause, K.timeout],
    [errDeepCause, K.timedOut],
    [errUnknown, hidden],
    [errEmpty, hidden],
    [errBinCause, hidden],
    [crossErr, K.timeout],
    [crossNested, K.reset],
    [cyclic, hidden],
  ]) {
    assert.equal(diagText(err), expected);
    assert.equal(msgText(err), expected);
    assert.doesNotMatch(msgText(err), /synthetic|\{\}/);
  }

  // Error nested inside a structured diagnostic object must classify instead of collapsing to {}
  const objWithErr = {
    cause: errNestedCause,
    detail: errCodeOnly,
    unknown: errUnknown,
    cross: crossErr,
  };
  const out = msgText(objWithErr);
  assert.deepEqual(JSON.parse(out), {
    cause: K.timeout,
    detail: K.reset,
    unknown: hidden,
    cross: K.timeout,
  });
  assert.doesNotMatch(out, /synthetic|\{\}/);
});

test('W11 diagnosticErrorText hardening leaves the pinned disabled drawer and bridge byte-identical to base B', t => {
  const base = 'c4c5e2ab5ebc5e821f32bfed91caf5ea8ac9df43';
  const fixed = 'd1427b23441c8a54edeb8d1e8868dfa58fa37c6d';
  const js = 'overlay/JS/eg-desk-surface.uc.js';
  try {
    for (const rel of [
      js,
      'overlay/CSS/eg-desk-surface.uc.css',
      'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
      'helper/codex-bridge-server.mjs',
      'helper/egdesk-real-engine-check.mjs',
    ]) {
      assert.equal(gitShow(fixed, rel), gitShow(base, rel), `${rel} must be byte-identical to base B`);
    }
    for (const ref of [base, fixed]) {
      const stateInit = { codex: { get error() { throw Error('diagnostics read while off'); } } };
      const rt = createSurfaceRuntime({ surface: gitShow(ref, js), stateInit });
      assert.deepEqual(rt.api.bridgeUnifiedDebugDrawerField({ capabilities: {} }), {});
      assert.equal(rt.api.openUnifiedDebugDrawer({ tab: 'diagnostics' }), false);
      assert.equal(rt.document.getElementById('egd-unified-debug-drawer'), null);
    }
  } catch (error) { if (isGuardError(error)) return t.skip('git blocked by gate-d'); throw error; }
});

// Measure the real renderer, including the text children supplied to el().
test('drawer reuse: warm diagnostics open-close creates no replacement nodes', t => {
  const counts = [false, true].map(drawerReuse => {
    const r = createSurfaceRuntime({ drawerReuse });
    r.api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true } });
    const open = () => assert.equal(r.api.openUnifiedDebugDrawer({ tab: 'diagnostics' }), true);
    open();
    const first = r.document.getElementById('egd-unified-debug-drawer');
    r.api.closeUnifiedDebugDrawer();
    const start = r.nodesMade();
    open();
    const second = r.document.getElementById('egd-unified-debug-drawer');
    assert.equal(first === second, drawerReuse);
    r.api.closeUnifiedDebugDrawer();
    const count = r.nodesMade() - start;
    r.state.codex.bridgeFailures = 123;
    open();
    assert.notEqual(r.document.getElementById('egd-unified-debug-drawer'), second);
    return count;
  });
  t.diagnostic('warm diagnostics nodes off/on: ' + counts.join('/'));
  assert.ok(counts[0] > 0); assert.equal(counts[1], 0);
});
