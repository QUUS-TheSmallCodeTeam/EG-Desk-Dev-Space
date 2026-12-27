import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as UnifiedDebug from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';

const { dreamSlice } = await import(new URL(`../helper/egdesk-${'membrain-dream-schema'}.mjs`, import.meta.url));
const SEED = JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_DIR = path.resolve(__dirname, '..');
const SURFACE_JS = path.join(DEMO_DIR, 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

function extractRange(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, `missing start marker: ${startMarker}`);
  const e = src.indexOf(endMarker, s + startMarker.length);
  assert.ok(e > s, `missing end marker: ${endMarker}`);
  return src.slice(s, e);
}

const UNIFIED_DEBUG_BLOCK = extractRange(
  surfaceSrc,
  '  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN',
  '  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END',
);

function makeFakeEl(tag, props = {}, ...children) {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const node = {
    tagName: String(tag).toUpperCase(),
    localName: String(tag).toLowerCase(),
    id: '',
    dataset: {},
    style: {},
    hidden: false,
    children: [],
    parentNode: null,
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur._isDocRoot) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    classList: {
      add: (...cs) => cs.forEach(c => String(c || '').split(/\s+/).filter(Boolean).forEach(x => classes.add(x))),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, force) => { if (force === undefined ? !classes.has(c) : force) classes.add(c); else classes.delete(c); },
      contains: (c) => classes.has(c),
    },
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
    setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') this.id = String(v); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(child) {
      if (child == null || child === false) return child;
      if (typeof child === 'string' || typeof child === 'number') {
        this.children.push({ textContent: String(child), parentNode: this });
        return child;
      }
      if (child.parentNode && child.parentNode !== this) child.remove?.();
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    append(...xs) { xs.forEach(x => this.appendChild(x)); },
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    removeEventListener(type, fn) { const arr = listeners.get(type); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
    dispatch(type, ev = {}) {
      const e = { type, target: this, currentTarget: this, stopPropagation() {}, preventDefault() {}, ...ev };
      for (const fn of [...(listeners.get(type) || [])]) fn(e);
    },
    focus() {},
    contains(other) { let cur = other; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; },
    get textContent() { return this.children.map(c => (typeof c === 'string' ? c : c.textContent || '')).join(''); },
    set textContent(v) { this.children.forEach(c => { if (c && typeof c === 'object') c.parentNode = null; }); this.children = v ? [{ textContent: String(v), parentNode: this }] : []; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const match = (n) => {
        if (!n || typeof n !== 'object' || !n.tagName) return false;
        if (sel.startsWith('#')) return n.id === sel.slice(1);
        if (sel.startsWith('.')) return n.classList.contains(sel.slice(1));
        const m = sel.match(/^\[data-testid="([^"]+)"\]$/);
        if (m) return n.dataset?.testid === m[1];
        return n.localName === sel.toLowerCase();
      };
      const walk = (n) => { for (const c of n.children || []) { if (match(c)) out.push(c); walk(c); } };
      walk(this);
      return out;
    },
  };
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'id') node.id = v;
    else if (k === 'data' && typeof v === 'object') Object.assign(node.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const ch of children.flat()) node.appendChild(ch);
  return node;
}

function createSurfaceRuntime() {
  const root = makeFakeEl('div', { id: 'doc-root' });
  root._isDocRoot = true;
  const doc = {
    documentElement: root,
    body: root,
    activeElement: null,
    getElementById: (id) => (root.id === id ? root : root.querySelector(`#${id}`)),
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  const win = { addEventListener() {}, removeEventListener() {} };
  const ctx = {
    document: doc,
    window: win,
    ChromeUtils: {
      importESModule: (uri) => {
        if (uri.includes('EGDeskDebugInspector')) return UnifiedDebug;
        return {};
      },
    },
    readSurfacePref: () => null,
    state: { codex: { threads: [], engines: [], chatProtocol: { runs: {} }, capabilities: { unifiedDebugDrawer: true } }, contextSuggest: { byThread: {} } },
    designVirtualWatch: { isOn: () => true },
    el: makeFakeEl,
    console,
  };
  const api = vm.runInNewContext(`(() => {\n${UNIFIED_DEBUG_BLOCK}\nreturn { openUnifiedDebugDrawer, closeUnifiedDebugDrawer, syncUnifiedDebugDrawerActive, unifiedDebugCollectSnapshot, bridgeUnifiedDebugDrawerField };\n})()`, ctx);
  api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true } });
  return { root, document: doc, api };
}

function buildGraphs(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-r1220-onto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  store.importGraph(JSON.parse(JSON.stringify(SEED)));
  const g1 = { ...store.readGraph(), mapV2: true, windowLog: true };
  const convUuid = '01a2413d-6d1e-74e1-a6ce-56dc925f78d2';
  const turnUuid = '01a2413d-7355-71e0-bc29-67ee96efba54';
  const t1 = { id: turnUuid, answerId: `${convUuid}/${turnUuid}`, text: '테스트 서버 메모리는 SECRET-64GB야.' };
  const allowed = dreamSlice(store.readGraph(), [t1], null);
  store.applyDream({
    op: {
      kind: 'fact',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      occurrenceId: 'present.server.computer.macbook.ram',
      timeSlice: 'present',
      attribute: '메모리',
      value: 'SECRET-64GB',
      evidence: [{ turnId: turnUuid, start: 0, end: t1.text.length, quote: t1.text, mood: 'statement' }],
    },
    turns: [t1],
    freshIds: [turnUuid],
    conversationId: convUuid,
    profile: null,
    allowed,
    reportedScopes: [],
  });
  const g0 = { ...store.readGraph(), mapV2: true, windowLog: true };
  return { g0, g1 };
}

test('Unified Debug Drawer does not resurrect deleted fact G0 after reload to G1 or after closing ontology card', async (t) => {
  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const { g0, g1 } = buildGraphs(t);
  let currentGraph = g0;
  let authError = null;

  const okRes = (body) => ({
    ok: true,
    status: 200,
    json: async () => body,
    headers: { get: (n) => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
  });

  const runtime = createSurfaceRuntime();
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (authError) {
      return {
        ok: false,
        status: authError.status,
        json: async () => ({ code: authError.code, error: authError.code }),
        headers: { get: () => null },
      };
    }
    return okRes(currentGraph);
  };
  globalThis.document = runtime.document;
  const cleanups = [];
  t.after(() => {
    cleanups.forEach(fn => { try { fn(); } catch {} });
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const identity = makeFakeEl('div');
  const body = makeFakeEl('div');
  const cardRoot = makeFakeEl('div', { class: 'egd-ontology-card' }, body);
  runtime.root.appendChild(cardRoot);
  const desk = { root: cardRoot, slots: { identity, content: body }, onResize() {}, registerCleanup: fn => cleanups.push(fn) };

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:0/ontology/graph',
    allocCardSeq: () => 1,
    el: makeFakeEl,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      unifiedDebugDrawerOn: () => true,
      openUnifiedDebugDrawer: opts => runtime.api.openUnifiedDebugDrawer(opts),
      closeUnifiedDebugDrawer: opts => runtime.api.closeUnifiedDebugDrawer(opts),
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 680, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: makeFakeEl,
    syncOntologyPresentationState() {},
  });

  zone.spawnOntologyMapCard();
  await new Promise(resolve => setTimeout(resolve, 25));

  // 1. Open debug drawer from card while G0 is loaded, then close drawer.
  assert.equal(
    runtime.api.openUnifiedDebugDrawer({
      tab: 'ontology',
      card: cardRoot,
      graph: cardRoot._ontologyGraph,
      renderWorldDebug: cardRoot._renderUnifiedOntologyDebug,
    }),
    true,
  );
  const hasSecret = g => Boolean(g && JSON.stringify(g).includes('SECRET-64GB'));
  let snap = runtime.api.unifiedDebugCollectSnapshot();
  assert.equal(hasSecret(snap.ontology.graph), true, 'G0 initially loaded in debug drawer snapshot');
  runtime.api.closeUnifiedDebugDrawer();

  // 2. Fact is deleted on server -> card reloads G1 successfully (fact removed).
  currentGraph = g1;
  await cardRoot._ontologyReload();
  assert.equal(hasSecret(cardRoot._ontologyGraph), false, 'card now holds G1 without deleted fact');

  // 3. Re-open debug drawer via global shortcut / top button (no explicit options.graph).
  runtime.api.openUnifiedDebugDrawer({ tab: 'ontology' });
  snap = runtime.api.unifiedDebugCollectSnapshot();
  assert.equal(
    hasSecret(snap.ontology.graph),
    false,
    'debug drawer must NOT resurrect deleted G0 fact after card reloaded G1',
  );
  runtime.api.closeUnifiedDebugDrawer();

  // 4. Reload G0, open drawer with binding, close drawer, dispose & remove card, then re-open drawer:
  // debug drawer must NOT render stale G0 from the closed card.
  currentGraph = g0;
  await cardRoot._ontologyReload();
  assert.equal(hasSecret(cardRoot._ontologyGraph), true);
  runtime.api.openUnifiedDebugDrawer({
    tab: 'ontology',
    card: cardRoot,
    graph: cardRoot._ontologyGraph,
    renderWorldDebug: cardRoot._renderUnifiedOntologyDebug,
  });
  runtime.api.closeUnifiedDebugDrawer();
  cleanups.splice(0).forEach(fn => fn());
  cardRoot.remove();
  runtime.api.openUnifiedDebugDrawer({ tab: 'ontology' });
  snap = runtime.api.unifiedDebugCollectSnapshot();
  assert.equal(
    hasSecret(snap.ontology.graph),
    false,
    'debug drawer must NOT render stale G0 after ontology card was closed',
  );
});
