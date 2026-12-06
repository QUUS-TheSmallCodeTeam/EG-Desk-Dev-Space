// Round y O-28 acceptance & regression tests (P2-01, NEW-01, NEW-02):
// - P2-01: clicking "이 답에 쓰인 기억" keeps ontology card top below the top rail (y >= 0),
//          never double-panning to y=-254.7 when focusin fires mid-animation during reload,
//          and reveals an open ontology card whose top is clipped above safe.top.
// - NEW-01: "이 답에 쓰인 기억 · N건" deduplicates repeated concepts (same conceptId / snapshot doc /
//           normalized label) so each concept shows once and the badge count matches rendered chips.
// - NEW-02: after talk_undo in a conversation, recording a new-thing fact in the same conversation
//           succeeds (clean fresh internal turn isolated from egdesk_memory_action_result, undo-control
//           turns excluded from recent context, observation-only place_topics drift does not fail fact job).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { createMembrainOntology } from '../helper/egdesk-membrain-ontology.mjs';
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');

function readApp(rel) {
  return fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
}

function makeClassList(node) {
  const split = () => String(node.className || '').split(/\s+/).filter(Boolean);
  return {
    add(...names) {
      const s = new Set(split());
      for (const n of names) if (n) s.add(n);
      node.className = [...s].join(' ');
    },
    remove(...names) {
      const s = new Set(split());
      for (const n of names) s.delete(n);
      node.className = [...s].join(' ');
    },
    contains(name) { return split().includes(name); },
    toggle(name, force) {
      const has = split().includes(name);
      const want = force === undefined ? !has : Boolean(force);
      if (want) this.add(name); else this.remove(name);
      return want;
    },
  };
}

class FakeElement {
  constructor(tagName, props = {}, children = []) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.className = '';
    this.dataset = {};
    this.attrs = {};
    this.style = {};
    this.children = [];
    this.listeners = new Map();
    this.parentNode = null;
    this.isConnected = true;
    this.hidden = false;
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.scrollHeight = 800;
    this.clientHeight = 400;
    this.clientWidth = 1150;
    this._text = '';
    this._rect = { left: 0, top: 0, right: 120, bottom: 40, width: 120, height: 40 };
    this.classList = makeClassList(this);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null) continue;
      if (k === 'class') this.className = String(v);
      else if (k === 'data' && typeof v === 'object') Object.assign(this.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(this.style, v);
      else if (k === 'id') { this.id = String(v); this.attrs.id = String(v); }
      else if (k.startsWith('on') && typeof v === 'function') this.addEventListener(k.slice(2).toLowerCase(), v);
      else this.setAttribute(k, v);
    }
    for (const child of children.flat()) this.appendChild(child);
  }
  getBoundingClientRect() { return { ...this._rect }; }
  setRect(r) { this._rect = { ...r }; }
  setAttribute(k, v) {
    if (k === 'class') { this.className = String(v); return; }
    if (k === 'hidden') this.hidden = true;
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    if (k === 'class') return this.className;
    return k in this.attrs ? this.attrs[k] : null;
  }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) {
    if (k === 'hidden') this.hidden = false;
    delete this.attrs[k];
  }
  addEventListener(type, fn) {
    let list = this.listeners.get(type);
    if (!list) { list = []; this.listeners.set(type, list); }
    list.push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev) {
    const list = this.listeners.get(ev.type) || [];
    for (const fn of list) fn(ev);
    return true;
  }
  appendChild(child) {
    if (child === null || child === undefined || child === false) return child;
    if (typeof child === 'string' || typeof child === 'number') {
      this.children.push({ nodeType: 3, textContent: String(child), parentNode: this });
      return child;
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...kids) { for (const k of kids) this.appendChild(k); }
  insertBefore(child, ref) {
    if (!child) return child;
    child.parentNode = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, child);
    else this.children.push(child);
    return child;
  }
  get textContent() {
    if (!this.children.length) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this.children = [];
    this._text = String(v ?? '');
  }
  closest(sel) {
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    for (let cur = this; cur; cur = cur.parentNode) {
      if (cls && cur.classList?.contains?.(cls)) return cur;
    }
    return null;
  }
  contains(node) {
    for (let cur = node; cur; cur = cur.parentNode) if (cur === this) return true;
    return false;
  }
  querySelectorAll(sel) {
    const out = [];
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    const walk = (n) => {
      if (!n || n.nodeType === 3) return;
      if (cls && n.classList?.contains?.(cls)) out.push(n);
      for (const c of n.children || []) walk(c);
    };
    for (const c of this.children) walk(c);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  focus() { if (globalThis.document) globalThis.document.activeElement = this; }
}

function findAll(root, pred, out = []) {
  if (!root || root.nodeType === 3) return out;
  if (pred(root)) out.push(root);
  for (const c of root.children || []) findAll(c, pred, out);
  return out;
}
function byTest(root, testid) {
  return findAll(root, (n) => n.dataset?.testid === testid);
}

// ============================================================================
// P2-01: "이 답에 쓰인 기억" click focus must keep card top >= 0 (no y=-254.7)
// ============================================================================

test('P2-01: ambientChromeEnsureCardClearance during animated pan does not double-subtract dy to y < 0', () => {
  const src = readApp('overlay/JS/eg-desk-surface.uc.js');
  const start = src.indexOf('// EGD-DESIGN-V9-AMBIENTCHROME-JS-BEGIN');
  const end = src.indexOf('// EGD-DESIGN-V9-AMBIENTCHROME-JS-END');
  assert.ok(start >= 0 && end > start, 'ambient chrome block must exist');
  const block = src.slice(start, end);

  const root = new FakeElement('html');
  const rail = new FakeElement('div', { id: 'egd-desk-rail' });
  rail.setRect({ left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 });
  const bag = new FakeElement('div', { id: 'egd-preset-bag' });
  bag.setRect({ left: 14, top: 78, right: 78, bottom: 395, width: 64, height: 317 });
  const dock = new FakeElement('div', { id: 'egd-dock' });
  dock.setRect({ left: 465, top: 662, right: 815, bottom: 710, width: 350, height: 48 });
  const zoom = new FakeElement('div', { id: 'egd-zoom-indicator' });
  zoom.setRect({ left: 16, top: 669, right: 240, bottom: 707, width: 224, height: 38 });
  const card = new FakeElement('div', { id: 'egd-ontology-card-1', class: 'egd-canvas-card egd-ontology-card' });

  // Simulate mid-animation state from O-18:
  // Card world y=420, height=586 (at 96% zoom). Reveal pan already set panTarget.y = -329
  // so the card will land at y = 420 - 329 = 91 (safely below top rail 52+12=64).
  // Meanwhile state.pan is still animating at y=0, so getBoundingClientRect().top is still 403, bottom 989 (overlapping dock).
  const worldTop = 403;
  const cardHeight = 586;
  const state = {
    activeEntityId: card.id,
    cardFullscreen: null,
    panModifier: false,
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: -329 },
    zoom: 0.96,
    zoomTarget: 0.96,
    surface: { restoring: false },
    agenda: { restoreInProgress: false, switcherOpen: false },
    codex: {},
    setCanvasPanTarget: (p) => { state.panTarget = { ...p }; },
  };
  card.getBoundingClientRect = () => ({
    left: 106 + state.pan.x,
    top: worldTop + state.pan.y,
    right: 106 + 1150 + state.pan.x,
    bottom: worldTop + cardHeight + state.pan.y,
    width: 1150,
    height: cardHeight,
  });

  const byId = new Map([
    ['egd-desk-rail', rail],
    ['egd-preset-bag', bag],
    ['egd-dock', dock],
    ['egd-zoom-indicator', zoom],
    [card.id, card],
  ]);
  const doc = {
    documentElement: root,
    activeElement: null,
    getElementById: (id) => byId.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: () => 1,
    clearTimeout() {},
  };

  const api = new Function('state', 'document', 'window', 'Element', 'designVirtualWatch', `${block}
    return { bridgeAmbientDeskChromeField, ambientChromeEnsureCardClearance };`)(
    state, doc, win, Object, { isOn: () => true },
  );
  api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } });

  // Focus restoration fires focusin -> ambientChromeEnsureCardClearance while camera is still gliding.
  api.ambientChromeEnsureCardClearance(card);

  // Settle camera to panTarget and verify final screen top >= safeTop (64) and NEVER < 0 (was -254.7).
  const finalTop = worldTop + state.panTarget.y;
  assert.ok(finalTop >= 64, `card top after mid-animation focus clearance must stay below top rail (>=64), got ${finalTop}`);
  assert.ok(finalTop >= 0, `card top must never escape above viewport (y < 0), got ${finalTop}`);

  // Also test two synchronous back-to-back calls (focusCanvasCard + immediate focusin on jumpTarget) from rest:
  state.pan = { x: 0, y: 0 };
  state.panTarget = { x: 0, y: 0 };
  api.ambientChromeEnsureCardClearance(card);
  api.ambientChromeEnsureCardClearance(card);
  const doubleCallTop = worldTop + state.panTarget.y;
  assert.ok(doubleCallTop >= 64, `back-to-back clearance calls must not double-pan above top rail, got ${doubleCallTop}`);
});

test('P2-01: openOntologyWorldLoopUsedMemories reveals an already-open card whose top edge is above safe.top', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const block = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/)?.[0];
  assert.ok(block);

  const revealed = [];
  const fakeCard = {
    className: 'egd-ontology-card',
    dataset: { ontologyHumanMap: 'true', ontologyMapV2: 'true' },
    style: { left: '106px', top: '-40px', width: '1150px', height: '610px' },
    _ontologyState: {},
    _ontologyRender() {},
  };
  const fakeDoc = {
    querySelectorAll: (sel) => (sel === '.egd-ontology-card' ? [fakeCard] : []),
    querySelector: () => fakeCard,
  };
  const api = new Function(
    'state', 'designVirtualWatch', 'window', 'document', 'el', 'Event',
    'ontologyMapV2Module', 'recordChatCard', 'recordWindowPlacement', 'spawnOntologyMapCard',
    'ontologyRecordLinks', 'persistentEntityGeometry', 'safeViewportWorldRect', 'revealOpenCanvasCard',
    'ontologyFitCardWidthToViewport',
    `${block}\nreturn { openOntologyWorldLoopUsedMemories };`,
  )(
    { codex: { ontologyWorldLoopUi: true } },
    { isOn: () => true },
    { setTimeout: (fn) => fn() },
    fakeDoc,
    (tag, props, ...c) => new FakeElement(tag, props, c),
    function FakeEvent(type) { this.type = type; },
    () => MapV2,
    () => ({ id: 'chat-1' }),
    () => null,
    () => fakeCard,
    // Even if recordCardShown returns true (e.g. >=75% height in view), top is clipped (y=-40 < safe.top=74)
    { module: () => ({ recordCardShown: () => true }) },
    () => ({ x: 106, y: -40, width: 1150, height: 610 }),
    () => ({ left: 106, top: 74, right: 1256, bottom: 636 }),
    (card) => { revealed.push(card); },
    () => false,
  );

  api.openOntologyWorldLoopUsedMemories({
    factIds: ['fact-ram-64'],
    snapshotIds: ['company-server@present'],
    items: [
      { id: 'ontology-snapshot:company-server@present', snapshotId: 'company-server@present', title: '회사 서버 · 현재' },
      { id: 'ontology:fact-ram-64', nodeId: 'fact-ram-64', title: 'RAM 64GB' },
    ],
    primaryTarget: { conceptId: null, snapshotId: 'company-server@present' },
  }, { conversationId: 'c1', answerId: 'a1' });

  assert.equal(revealed.length, 1, 'open ontology card clipped above safe.top must trigger revealOpenCanvasCard');
});

// ============================================================================
// NEW-01: "이 답에 쓰인 기억 · N건" deduplicates repeated concepts and counts
// ============================================================================

function makeDuplicateEvidenceGraph() {
  return {
    schemaVersion: 3,
    mapV2: true,
    factSplit: true,
    referenceEdges: [],
    nodes: [
      { id: 'company-server', type: 'subject', label: '회사 서버', layer: 'physical' },
      { id: 'snapshot.company_server.present', type: 'snapshot_doc', label: '회사 서버 · 현재', subjectId: 'company-server', snapshotId: 'company-server@present', timeSlice: 'present', layer: 'physical' },
      { id: 'macbook', type: 'concept', label: 'MacBook', layer: 'physical' },
      { id: 'ram', type: 'concept', label: 'RAM', layer: 'physical' },
      { id: 'windows-os', type: 'concept', label: 'Windows OS', layer: 'virtual' },
    ],
    edges: [],
    snapshots: [
      {
        id: 'snapshot.company_server.present',
        snapshotId: 'company-server@present',
        subjectId: 'company-server',
        timeSlice: 'present',
        label: '회사 서버 · 현재',
        rootRef: 'present.company-server',
      },
      {
        id: 'snapshot.company_server.future',
        snapshotId: 'company-server@future',
        subjectId: 'company-server',
        timeSlice: 'future',
        label: '회사 서버 · 미래',
        rootRef: 'future.company-server',
      },
    ],
    occurrences: [
      { refId: 'present.company-server', snapshotId: 'company-server@present', conceptId: 'company-server', label: '회사 서버', layer: 'physical', order: 0 },
      { refId: 'present.macbook', snapshotId: 'company-server@present', parentRef: 'present.company-server', conceptId: 'macbook', label: 'MacBook', layer: 'physical', order: 1 },
      { refId: 'present.ram', snapshotId: 'company-server@present', parentRef: 'present.company-server', conceptId: 'ram', label: 'RAM', layer: 'physical', order: 2 },
      { refId: 'future.company-server', snapshotId: 'company-server@future', conceptId: 'company-server', label: '회사 서버', layer: 'physical', order: 0 },
      { refId: 'future.ram', snapshotId: 'company-server@future', parentRef: 'future.company-server', conceptId: 'ram', label: 'RAM', layer: 'physical', order: 1 },
      { refId: 'future.windows', snapshotId: 'company-server@future', parentRef: 'future.company-server', conceptId: 'windows-os', label: 'Windows OS', layer: 'virtual', order: 2 },
    ],
    membrainLog: [],
  };
}

test('NEW-01: buildUsedMemoryReceipt and buildOntologyWorldLoopModel deduplicate repeated concepts across snapshots and doc nodes', async (t) => {
  const graph = makeDuplicateEvidenceGraph();
  // Reproduce O-18 NEW-01: same snapshot appears as both snapshotId and doc nodeId,
  // and RAM / 회사 서버 appear in both present and future snapshots.
  const run = {
    conversationId: 'c-o28',
    runId: 'r-1',
    answerId: 'c-o28/a-1',
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [
          { id: 'ontology-snapshot:company-server@present', snapshotId: 'company-server@present', title: '회사 서버 · 현재' },
          { id: 'ontology:snapshot.company_server.present', nodeId: 'snapshot.company_server.present', title: '회사 서버 · 현재' },
          { id: 'ontology:company-server', nodeId: 'company-server', title: '회사 서버' },
          { id: 'ontology:ram', nodeId: 'ram', title: 'RAM' },
          { id: 'ontology:macbook', nodeId: 'macbook', title: 'MacBook' },
        ],
      },
    }],
  };

  const receipt = MapV2.buildUsedMemoryReceipt(run, { graph });
  assert.ok(receipt);
  // snapshot.company_server.present and company-server@present are the same snapshot -> 4 unique items, not 5
  assert.equal(receipt.items.length, 4, `expected 4 unique receipt items, got ${JSON.stringify(receipt.items)}`);
  assert.equal(receipt.text, '이 답에 쓰인 기억 · 회사 서버 · 현재 외 3건');

  const hvm = MapV2.buildOntologyWorldLoopModel(graph, {
    pendingFactIds: receipt.factIds,
    pendingSnapshotIds: receipt.snapshotIds,
    pendingUsedItems: receipt.items,
  });
  const labels = hvm.usedMemories.map((m) => m.label);
  assert.equal(new Set(labels).size, labels.length, `usedMemories must have no duplicate labels, got ${JSON.stringify(labels)}`);
  assert.deepEqual(labels, ['회사 서버 · 현재', '회사 서버', 'RAM', 'MacBook']);
  // Both present and future occurrences of RAM should still be highlighted even though chip is deduplicated
  assert.ok(hvm.highlightedKeys.includes('part:present.ram'), 'present RAM occurrence highlighted');
  assert.ok(hvm.highlightedKeys.includes('part:future.ram'), 'future RAM occurrence highlighted');

  // Verify rendered UI chip list count and labels match deduplicated list
  const FAKE_PROFILE = 'a'.repeat(64);
  const FAKE_TOKEN = 'b'.repeat(64);
  const okJson = (payload) => ({
    ok: true,
    status: 200,
    headers: { get: (k) => (String(k).toLowerCase() === 'x-egdesk-ontology-profile' ? FAKE_PROFILE : 'application/json') },
    json: async () => payload,
  });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
    ? okJson({ version: 1, profileId: FAKE_PROFILE, token: FAKE_TOKEN })
    : okJson(graph));
  globalThis.document = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  const identity = new FakeElement('div');
  const body = new FakeElement('div');
  body.clientWidth = 1150;
  const root = new FakeElement('div', { class: 'egd-ontology-card', style: { left: '106px', top: '74px', width: '1150px', height: '610px' } });
  root.clientWidth = 1150;
  root.appendChild(body);
  const cleanups = [];
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1/ontology/graph',
    allocCardSeq: () => 1,
    el: (tag, props = {}, ...kids) => {
      const node = new FakeElement(tag, props, kids);
      if (node.className === 'egd-ontology-stage') node.clientWidth = 1150;
      return node;
    },
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      factSplitOn: () => true,
      roomNameFor: () => 'Codex 235',
      sourceExists: () => true,
      openSource: () => true,
      composeMemoryTalk: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 106, y: 74, width: 1150, height: 610 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({ root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) }),
    svgEl: (tag, props, ...kids) => new FakeElement(tag, props, kids),
    syncOntologyPresentationState() {},
  });
  const card = zone.spawnOntologyMapCard();
  for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 5));
  Object.defineProperty(card._ontologyState, 'pendingWorldLoopFocus', {
    enumerable: false,
    writable: true,
    configurable: true,
    value: { factIds: receipt.factIds, snapshotIds: receipt.snapshotIds, usedItems: receipt.items, conversationId: 'c-o28', answerId: 'c-o28/a-1' },
  });
  card._ontologyRender();

  const usedList = byTest(body, 'ontology-loop-used-list')[0];
  assert.ok(usedList);
  assert.match(usedList.textContent, /이 답에 쓰인 기억 · 4건/);
  const renderedLabels = byTest(usedList, 'ontology-loop-used-item').map((n) => n.textContent);
  assert.deepEqual(renderedLabels, ['회사 서버 · 현재', '회사 서버', 'RAM', 'MacBook']);
});

// ============================================================================
// NEW-02: after talk_undo, recording new-thing facts in the same conversation
//         must succeed cleanly (no "기억하려 했지만 남기지 못했어요" failure)
// ============================================================================

const seedGraph = JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'));
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 });
const choice = (value, confidence = 0.95) => ({
  type: 'choice',
  choice: value,
  confidence,
  probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }],
});

const PRINTER_MSG = '내 테스트 프린터 모델은 블루젯-900이야.';
const CANCEL_PRINTER_MSG = '방금 프린터 기록한 거 취소해줘.';
const CANCEL_MISSING_MSG = '방금 없는 스캐너 기록 취소해줘.';
const SCANNER_MSG = '내 테스트 스캐너 모델은 스캔프로-500이야.';

async function waitJob(m, jobId) {
  for (let i = 0; i < 200; i += 1) {
    const j = m.job(jobId);
    if (j && j.status !== 'running') return j;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('job did not finish');
}

test('NEW-02a: after talk_undo in a conversation, membrainText runs on a clean fresh thread instead of forking undo-contaminated thread history', async (t) => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-o28-rt-')));
  const empty = path.join(dir, 'empty');
  fs.mkdirSync(empty, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const calls = [];
  let threadSeq = 0;
  let turnSeq = 0;
  let runtime = null;

  const request = async (method, params) => {
    calls.push([method, params]);
    if (method === 'thread/start') {
      const id = `thr-${++threadSeq}`;
      return { thread: { id, ephemeral: params?.ephemeral === true }, cwd: params?.cwd || dir, model: 'test-model' };
    }
    if (method === 'thread/fork') {
      return { thread: { id: `fork-${++threadSeq}`, forkedFromId: params.threadId, ephemeral: true } };
    }
    if (method === 'turn/start') {
      const turnId = `turn-${++turnSeq}`;
      const threadId = params.threadId;
      const isFork = threadId.startsWith('fork-');
      queueMicrotask(() => {
        // Simulate real Codex behavior: a forked thread contaminated by prior egdesk_memory_action_result
        // produces a multi-line explanation (rejected by checkConceptName), whereas a clean fresh thread
        // returns only the requested short concept name.
        const reply = isFork
          ? '방금 취소된 기록이 있어서 다시 저장할 수 있는지 확인이 필요합니다.\n테스트 프린터'
          : (String(params.input?.[0]?.text || '').includes('스캔프로-500') ? '테스트 스캐너' : '테스트 프린터');
        runtime.handleNotification({ method: 'item/completed', params: { threadId, turnId, item: { id: `i-${turnSeq}`, type: 'agentMessage', phase: 'final_answer', text: reply } } });
        runtime.handleNotification({ method: 'turn/completed', params: { threadId, turnId, turn: { id: turnId, status: 'completed', items: [] } } });
      });
      return { turn: { id: turnId, status: 'inProgress', items: [] } };
    }
    if (method === 'config/read') return { config: { model: 'test-model' } };
    if (method === 'mcpServerStatus/list') return { data: [] };
    return {};
  };

  let preTurnAction = null;
  runtime = new CodexChatRuntime({
    decisionContext: { mode: () => 'on', configured: () => true },
    request,
    respond: () => {},
    emit: () => {},
    emitLegacy: () => {},
    getOwnerKey: () => 'codex:o28',
    ownTools: { mode: () => 'on', neutralFolder: () => empty },
    membrainPreTurn: async () => preTurnAction,
  });
  runtime.setConnection(true);

  // Turn 1: ordinary send (no memory action yet)
  const s1 = await runtime.send({ message: PRINTER_MSG, clientThreadId: 'ui', requestId: 'req-1', cwd: dir });
  const cid = s1.conversationId;
  await new Promise((r) => setTimeout(r, 20));

  // Turn 2: talk_undo executes via membrainPreTurn and injects egdesk_memory_action_result into thread
  preTurnAction = {
    status: 'reverted',
    action: 'revert',
    contextBlock: 'EG-Desk verified host result for this turn: reverted 테스트 프린터.',
  };
  await runtime.send({ message: CANCEL_PRINTER_MSG, conversationId: cid, clientThreadId: 'ui', requestId: 'req-2', cwd: dir });
  await new Promise((r) => setTimeout(r, 20));

  // Turn 3: new-thing fact in the same conversation right after talk_undo
  preTurnAction = null;
  const s3 = await runtime.send({ message: SCANNER_MSG, conversationId: cid, clientThreadId: 'ui', requestId: 'req-3', cwd: dir });
  await new Promise((r) => setTimeout(r, 20));
  const run3 = runtime.runFor(s3);

  const forksBefore = calls.filter(([m]) => m === 'thread/fork').length;
  const name = await runtime.membrainText(run3, 'Reply with only the short name.\n\n[the fact]\n' + SCANNER_MSG, { timeoutMs: 5000 });
  const forksAfter = calls.filter(([m]) => m === 'thread/fork').length;

  assert.equal(forksAfter, forksBefore, 'membrainText after talk_undo must use a clean fresh ephemeral thread, not thread/fork');
  assert.equal(name, '테스트 스캐너', 'clean fresh thread returns valid short concept name');
});

test('NEW-02b: full talk_undo -> honest failed undo -> re-record printer + new scanner succeeds even with recent undo messages and concurrent place_topics observation', async (t) => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-o28-onto-')));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  store.importGraph(JSON.parse(JSON.stringify(seedGraph)));
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const history = [];
  const decisionCalls = [];
  const client = {
    decide: async (request) => {
      decisionCalls.push(request);
      const answers = Object.create(null);
      const input = String(request.input || '');
      for (const q of request.questions) {
        if (q.name === 'membrain_correction') {
          answers[q.name] = choice(input.includes(CANCEL_PRINTER_MSG) ? 'cancel' : 'keep');
        } else if (q.name === 'membrain_forbid_intent') {
          answers[q.name] = choice(input.includes('취소해줘') ? 'forbid' : 'none');
        } else if (q.name === 'membrain_forbid_target') {
          answers[q.name] = choice('목록에 없음');
        } else if (q.name === 'membrain_fact_kind') {
          const isFact = input.startsWith(`Message:\n${PRINTER_MSG}`) || input.startsWith(`Message:\n${SCANNER_MSG}`);
          answers[q.name] = choice(isFact ? 'fact' : 'other');
        } else if (q.name === 'membrain_fact_target') {
          answers[q.name] = choice('목록에 없음');
        } else if (q.name === 'membrain_fact_new_thing') {
          answers[q.name] = choice('real');
        } else if (q.name === 'membrain_fact_things') {
          answers[q.name] = choice('one');
        } else if (q.name === 'statement') {
          answers[q.name] = choice('neither');
        } else if (q.name === 'plan') {
          answers[q.name] = choice(q.choices.map((c) => c.value).find((v) => v === 'no listed plan') ?? q.choices[0].value);
        } else {
          answers[q.name] = choice(q.choices[0].value);
        }
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 };
    },
  };

  let injectObservationDuringWrite = false;
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    factSplit: () => true,
    factTargets: () => true,
    changeFact: () => true,
    newThing: () => true,
    factRecent: () => true,
    multiThing: () => true,
    auto: () => true,
    failLine: () => true,
    store: () => store,
    client,
    recentOf: async () => history.slice(-3),
    writeText: async ({ prompt }) => {
      if (injectObservationDuringWrite) {
        injectObservationDuringWrite = false;
        // Simulate concurrent Board place_topics observation landing while MemBrain awaits engine naming
        store.applyPlaceObservations({
          boardId: 'board-logistics',
          boardTitle: '물류 Board',
          topics: [{ conceptId: 'server' }],
          turnId: `obs-${Date.now()}`,
          at: Date.now(),
        });
      }
      if (prompt.includes('Separate the factual proposition')) {
        if (prompt.includes(SCANNER_MSG)) {
          return JSON.stringify({ displayFact: '테스트 스캐너 모델은 스캔프로-500이다.', quote: SCANNER_MSG });
        }
        return JSON.stringify({ displayFact: '테스트 프린터 모델은 블루젯-900이다.', quote: PRINTER_MSG });
      }
      if (prompt.includes(SCANNER_MSG)) return '테스트 스캐너';
      return '테스트 프린터';
    },
  });

  const turnN = (n) => ({ conversationId: 'conv-o28', runId: `r-${n}`, answerId: `a-${n}` });

  // 1. Initial printer fact recorded
  history.push(PRINTER_MSG);
  await m.handlePreTurn({ message: PRINTER_MSG, turn: turnN(1), requestId: 'req-1' });
  const p1 = await m.propose({ message: PRINTER_MSG, turn: turnN(1) });
  assert.equal(p1.status, 'proposal');
  const j1 = await waitJob(m, p1.jobId);
  assert.equal(j1.status, 'done');

  // 2. Talk undo succeeds
  history.push(CANCEL_PRINTER_MSG);
  const pre2 = await m.handlePreTurn({ message: CANCEL_PRINTER_MSG, turn: turnN(2), requestId: 'req-2' });
  assert.equal(pre2?.status, 'reverted');
  const p2 = await m.propose({ message: CANCEL_PRINTER_MSG, turn: turnN(2) });
  assert.equal(p2.status, 'reverted');

  // 3. Honest failed undo for nonexistent scanner
  history.push(CANCEL_MISSING_MSG);
  const pre3 = await m.handlePreTurn({ message: CANCEL_MISSING_MSG, turn: turnN(3), requestId: 'req-3' });
  assert.equal(pre3?.status, 'forbid_failed');
  const p3 = await m.propose({ message: CANCEL_MISSING_MSG, turn: turnN(3) });
  assert.equal(p3.status, 'forbid_failed');

  // 4. Re-send printer fact right after undo (with concurrent place_topics observation)
  decisionCalls.length = 0;
  injectObservationDuringWrite = true;
  history.push(PRINTER_MSG);
  const pre4 = await m.handlePreTurn({ message: PRINTER_MSG, turn: turnN(4), requestId: 'req-4' });
  assert.equal(pre4, null, 're-sent printer fact is not treated as cancel/forbid');
  const p4 = await m.propose({ message: PRINTER_MSG, turn: turnN(4) });
  assert.equal(p4.status, 'proposal', `expected proposal on printer re-record, got ${JSON.stringify(p4)}`);
  const j4 = await waitJob(m, p4.jobId);
  assert.equal(j4.status, 'done', `printer re-record job must succeed, got ${JSON.stringify(j4)}`);

  // Verify recent context passed to planFact did NOT include prior undo-control turns
  const factCall4 = decisionCalls.find((c) => c.questions.some((q) => q.name === 'membrain_fact_kind'));
  assert.ok(factCall4);
  assert.doesNotMatch(factCall4.input, /취소해줘/, 'prior undo-control messages must not pollute recent context for new fact judgment');

  // 5. Record brand-new scanner fact in the same conversation
  history.push(SCANNER_MSG);
  const pre5 = await m.handlePreTurn({ message: SCANNER_MSG, turn: turnN(5), requestId: 'req-5' });
  assert.equal(pre5, null);
  const p5 = await m.propose({ message: SCANNER_MSG, turn: turnN(5) });
  assert.equal(p5.status, 'proposal', `expected proposal on scanner fact, got ${JSON.stringify(p5)}`);
  const j5 = await waitJob(m, p5.jobId);
  assert.equal(j5.status, 'done', `scanner fact job must succeed, got ${JSON.stringify(j5)}`);

  const g = store.readGraph();
  assert.ok(g.nodes.some((n) => n.label === '테스트 프린터'), '테스트 프린터 recorded');
  assert.ok(g.nodes.some((n) => n.label === '테스트 스캐너'), '테스트 스캐너 recorded');
  assert.equal(store.integrity().ok, true);
});
