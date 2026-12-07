// Round y O-16 regression tests (P2-01, P2-02, P2-07, P2-08):
// - P2-01: "이 답에 쓰인 기억" click must not scroll outer viewport (y=-261) and must expose all 8 used memories.
// - P2-02: 1280x720 ontology card width fits within safe viewport (no 50px right clipping of 디버그/x/evidence).
// - P2-07: reverted change quotes do not linger in human provenance; bottom buttons stay on one horizontal row.
// - P2-08: long receipt line truncates with ellipsis inside 420px chat card instead of overflowing past card edge.
// - Off-state byte/behavior identity vs pinned base commit B via git show (never HEAD or branch names; EGUARD-safe).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gitShowCached, resolveGitRepoRoot } from './egdesk-git-show-cache.support.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = resolveGitRepoRoot(APP_DIR) || path.resolve(APP_DIR, '../..');
const BASE_COMMIT = '4d3276677a715ec509ee598322fa62fe970f6c32';
const CANDIDATE_COMMIT = '231ef698c05644a8703ae81a0e3f820c70465f33';

function isGuardError(err) {
  return Boolean(err && (err.code === 'EGUARD' || String(err.message || '').includes('GUARD_BLOCKED')));
}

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
    this._scrollIntoViewCalls = [];
    this._focusCalls = [];
    this._rect = { top: 0, bottom: 40, left: 0, right: 120, width: 120, height: 40 };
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
  setAttribute(k, v) {
    if (k === 'class') { this.className = String(v); return; }
    if (k === 'hidden') this.hidden = true;
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    if (k === 'class') return this.className;
    return k in this.attrs ? this.attrs[k] : null;
  }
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
    return this.children.map((c) => (c.nodeType === 3 ? c.textContent : c.textContent)).join('');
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
  scrollIntoView(opts) { this._scrollIntoViewCalls.push(opts ?? null); }
  focus(opts) {
    this._focusCalls.push(opts ?? null);
    if (globalThis.document) globalThis.document.activeElement = this;
  }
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
function click(node) {
  const ev = { type: 'click', target: node, currentTarget: node, stopPropagation() {}, preventDefault() {} };
  node.dispatchEvent(ev);
}
function serializeTree(node) {
  if (!node) return null;
  if (node.nodeType === 3) return node.textContent;
  return {
    t: node.tagName,
    c: node.className || '',
    h: Boolean(node.hidden),
    d: Object.fromEntries(Object.entries(node.dataset || {}).sort()),
    a: Object.fromEntries(Object.entries(node.attrs || {}).sort()),
    x: node.children.length ? node.children.map(serializeTree) : node._text,
  };
}

function makeSampleGraph() {
  const convLive = '01a244cb-d17a-7700-932a-49a7fd3464b0';
  return {
    schemaVersion: 3,
    mapV2: true,
    factSplit: true,
    referenceEdges: [],
    nodes: [
      { id: 'company-server', type: 'subject', label: '회사 서버', layer: 'physical' },
      { id: 'orion-qa', type: 'subject', label: '오리온-QA', layer: 'virtual' },
      { id: 'computer', type: 'concept', label: '컴퓨터', layer: 'physical' },
      { id: 'macbook', type: 'concept', label: 'MacBook', layer: 'physical' },
      { id: 'cpu', type: 'concept', label: 'CPU', layer: 'physical' },
      { id: 'ram', type: 'concept', label: 'RAM', layer: 'physical' },
      { id: 'disk', type: 'concept', label: 'Disk', layer: 'physical' },
      { id: 'macos', type: 'concept', label: 'macOS', layer: 'virtual' },
      { id: 'windows-os', type: 'concept', label: 'Windows OS', layer: 'virtual' },
      {
        id: 'fact-ram-64',
        type: 'fact',
        label: '사무실 서버 메모리를 64GB로 늘렸어.',
        displayFact: '사무실 서버의 RAM을 64GB로 늘렸다.',
        subjectId: 'company-server',
        snapshotId: 'company-server@present',
        aboutConceptId: 'ram',
        timeSlice: 'present',
        layer: 'physical',
      },
      {
        id: 'fact-orion-color',
        type: 'fact',
        label: '오리온-QA 테스트 노트북 색상은 실버야.',
        displayFact: '오리온-QA 노트북 색상은 실버다.',
        subjectId: 'orion-qa',
        timeSlice: 'present',
        layer: 'virtual',
      },
    ],
    edges: [],
    snapshots: [
      {
        snapshotId: 'company-server@present',
        subjectId: 'company-server',
        timeSlice: 'present',
        label: '회사 서버 · 현재',
        rootRef: 'present.company-server',
      },
      {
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
      { refId: 'present.cpu', snapshotId: 'company-server@present', parentRef: 'present.company-server', conceptId: 'cpu', label: 'CPU', layer: 'physical', order: 3 },
      { refId: 'present.disk', snapshotId: 'company-server@present', parentRef: 'present.company-server', conceptId: 'disk', label: 'Disk', layer: 'physical', order: 4 },
      { refId: 'present.macos', snapshotId: 'company-server@present', parentRef: 'present.company-server', conceptId: 'macos', label: 'macOS', layer: 'virtual', order: 5 },
      { refId: 'future.company-server', snapshotId: 'company-server@future', conceptId: 'company-server', label: '회사 서버', layer: 'physical', order: 0 },
      { refId: 'future.windows', snapshotId: 'company-server@future', parentRef: 'future.company-server', conceptId: 'windows-os', label: 'Windows OS', layer: 'virtual', order: 1 },
    ],
    membrainLog: [
      {
        changeId: 'chg-ram-64',
        at: '2026-12-06T06:53:00.000Z',
        kind: 'fact',
        subjectId: 'company-server',
        snapshotId: 'company-server@present',
        aboutConceptId: 'ram',
        added: [{ collection: 'nodes', key: 'fact-ram-64', record: { id: 'fact-ram-64' } }],
        provenance: {
          conversationId: convLive,
          answerId: `${convLive}/ans-1`,
          roomName: 'Codex 236',
          messageSnippet: '사무실 서버 메모리를 64GB로 늘렸어.',
          evidence: [{ turnId: 't-1', quote: '사무실 서버 메모리를 64GB로 늘렸어.' }],
        },
      },
      {
        changeId: 'chg-orion-1',
        at: '2026-12-05T06:02:28.150Z',
        kind: 'fact',
        subjectId: 'orion-qa',
        added: [{ collection: 'nodes', key: 'fact-orion-color', record: { id: 'fact-orion-color' } }],
        provenance: {
          conversationId: convLive,
          answerId: `${convLive}/ans-0`,
          roomName: 'Codex 236',
          messageSnippet: '오리온-QA 테스트 노트북 색상은 실버야.',
          evidence: [{ turnId: 't-0', quote: '오리온-QA 테스트 노트북 색상은 실버야.' }],
        },
      },
      {
        changeId: 'chg-d925eaeb1fa68543',
        at: '2026-12-06T06:58:00.000Z',
        revertedAt: '2026-12-06T06:59:00.000Z',
        kind: 'replace',
        subjectId: 'company-server',
        snapshotId: 'company-server@future',
        changes: [{ collection: 'snapshots', key: 'company-server@future' }],
        provenance: {
          conversationId: convLive,
          answerId: `${convLive}/ans-3`,
          roomName: 'Codex 236',
          messageSnippet: '회사 서버 미래 계획 바꿀게. Windows OS 말고 Linux로 설치',
          evidence: [{ turnId: 't-3', quote: '회사 서버 미래 계획 바꿀게. Windows OS 말고 Linux로 설치' }],
        },
      },
    ],
  };
}

const FAKE_PROFILE = 'a'.repeat(64);
const FAKE_TOKEN = 'b'.repeat(64);

function okJsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => (String(k).toLowerCase() === 'x-egdesk-ontology-profile' ? FAKE_PROFILE : 'application/json') },
    json: async () => payload,
  };
}

async function mountOntologyCard(t, { graph, humanMapOn = true, worldLoopOn = true, width = 1224, fitCardToViewport = null } = {}) {
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
    ? okJsonResponse({ version: 1, profileId: FAKE_PROFILE, token: FAKE_TOKEN })
    : okJsonResponse(graph));
  globalThis.document = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  const identity = new FakeElement('div');
  const body = new FakeElement('div');
  body.clientWidth = width;
  const root = new FakeElement('div', { class: 'egd-ontology-card', style: { left: '106px', top: '638px', width: `${width}px`, height: '610px' } });
  root.clientWidth = width;
  root.appendChild(body);
  const cleanups = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
  const el = (tag, props = {}, ...kids) => {
    const node = new FakeElement(tag, props, kids);
    if (node.className === 'egd-ontology-stage') node.clientWidth = width;
    return node;
  };
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1/ontology/graph',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => humanMapOn,
      worldLoopOn: () => worldLoopOn,
      factSplitOn: () => true,
      roomNameFor: () => 'Codex 236',
      sourceExists: () => true,
      openSource: () => true,
      composeMemoryTalk: () => true,
      ...(fitCardToViewport ? { fitCardToViewport } : {}),
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 106, y: 74, width, height: 610 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
  });
  const card = zone.spawnOntologyMapCard();
  for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 5));
  return { card, body, root };
}

// ---- P2-01: used-memory click camera runaway (y=-261) + remaining 7 memories ----

test('P2-01: world-loop jump never calls outer scrollIntoView, focuses with preventScroll, and exposes all 8 used memories across subjects', async (t) => {
  const graph = makeSampleGraph();
  const run = {
    conversationId: '01a244cb-d17a-7700-932a-49a7fd3464b0',
    runId: 'run-1',
    answerId: '01a244cb-d17a-7700-932a-49a7fd3464b0/ans-1',
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [
          { id: 'ontology-snapshot:company-server@present', snapshotId: 'company-server@present', title: '회사 서버 · 현재' },
          { id: 'ontology-snapshot:company-server@future', snapshotId: 'company-server@future', title: '회사 서버 · 미래' },
          { id: 'ontology:fact-ram-64', nodeId: 'fact-ram-64', kind: 'fact', title: '사무실 서버의 RAM을 64GB로 늘렸다.' },
          { id: 'ontology:ram', nodeId: 'ram', title: 'RAM' },
          { id: 'ontology:macbook', nodeId: 'macbook', title: 'MacBook' },
          { id: 'ontology:cpu', nodeId: 'cpu', title: 'CPU' },
          { id: 'ontology:macos', nodeId: 'macos', title: 'macOS' },
          { id: 'ontology:fact-orion-color', nodeId: 'fact-orion-color', kind: 'fact', title: '오리온-QA 노트북 색상은 실버다.' },
        ],
      },
    }],
  };
  const receipt = MapV2.buildUsedMemoryReceipt(run, { graph });
  assert.ok(receipt);
  assert.equal(receipt.text, '이 답에 쓰인 기억 · 회사 서버 · 현재 외 7건');
  assert.equal(receipt.items.length, 8);

  const { card, body } = await mountOntologyCard(t, { graph, humanMapOn: true, worldLoopOn: true });
  Object.defineProperty(card._ontologyState, 'pendingWorldLoopFocus', {
    enumerable: false,
    writable: true,
    configurable: true,
    value: {
      factIds: receipt.factIds,
      snapshotIds: receipt.snapshotIds,
      usedItems: receipt.items,
      conversationId: run.conversationId,
      answerId: run.answerId,
    },
  });
  card._ontologyRender();

  // 1. No element anywhere in the ontology card called native scrollIntoView (which scrolls outer viewport -> y=-261)
  const scrolled = findAll(body, (n) => Array.isArray(n._scrollIntoViewCalls) && n._scrollIntoViewCalls.length > 0);
  assert.equal(scrolled.length, 0, 'world-loop jump must not call scrollIntoView on canvas-transformed elements');

  // 2. Focus restoration must pass { preventScroll: true } so browser focus-scroll never shifts viewport
  const focused = findAll(body, (n) => Array.isArray(n._focusCalls) && n._focusCalls.length > 0);
  assert.ok(focused.length >= 1, 'jump target should still receive keyboard focus');
  for (const node of focused) {
    for (const opts of node._focusCalls) {
      assert.deepEqual(opts, { preventScroll: true }, 'focus must use preventScroll: true');
    }
  }

  // 3. Remaining 7 memories (all 8 items) are exposed and navigable in the used-memory list
  const usedList = byTest(body, 'ontology-loop-used-list')[0];
  assert.ok(usedList, 'used-memory list must render when >1 memories were used');
  assert.match(usedList.textContent, /이 답에 쓰인 기억 · 8건/);
  const usedChips = byTest(usedList, 'ontology-loop-used-item');
  assert.equal(usedChips.length, 8, 'all 8 used memories must be accessible');

  // 4. Snapshot and part items used by the answer are highlighted (not only plain facts)
  const highlighted = findAll(body, (n) => n.dataset?.worldLoopHighlight === 'true');
  assert.ok(highlighted.length >= 2, 'used snapshot/parts/facts must all receive world-loop highlight');

  // 5. Clicking the 8th memory on another subject (오리온-QA) switches subject tab & opens its provenance while keeping the 8-item list
  const orionChip = usedChips.find((c) => c.textContent.includes('오리온-QA'));
  assert.ok(orionChip, 'used-memory list must include memory from second subject 오리온-QA');
  click(orionChip);
  const titleNow = byTest(body, 'ontology-human-topic-title')[0];
  assert.equal(titleNow.textContent, '오리온-QA');
  const provTitle = byTest(body, 'ontology-human-provenance-title')[0];
  assert.match(provTitle.textContent, /실버/);
  assert.equal(byTest(body, 'ontology-loop-used-item').length, 8, 'used-memory list remains available while stepping through memories');
});

test('P2-01 surface ordering: openOntologyWorldLoopUsedMemories renders and fits card width BEFORE revealOpenCanvasCard', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const block = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/)?.[0];
  assert.ok(block);

  const events = [];
  const fakeCard = {
    className: 'egd-ontology-card',
    dataset: { ontologyHumanMap: 'true', ontologyMapV2: 'true' },
    style: { left: '106px', top: '638px', width: '1224px', height: '610px' },
    _ontologyState: {},
    _ontologyRender() { events.push('render'); },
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
    { module: () => ({ recordCardShown: () => false }) },
    () => ({ x: 106, y: 638, width: 1224, height: 610 }),
    () => ({ left: 106, top: 74, right: 1256, bottom: 636 }),
    () => { events.push('reveal'); },
    () => { events.push('fit'); return true; },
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

  assert.ok(events.includes('render') && events.includes('reveal') && events.includes('fit'), `expected render, fit, reveal; got ${JSON.stringify(events)}`);
  assert.ok(events.indexOf('render') < events.indexOf('reveal'), `render must run before revealOpenCanvasCard so focus cannot race reveal pan: ${JSON.stringify(events)}`);
  assert.ok(events.indexOf('fit') < events.indexOf('reveal'), `fit must run before revealOpenCanvasCard so revealRectPan uses clamped width: ${JSON.stringify(events)}`);
  assert.equal(fakeCard._ontologyState.pendingWorldLoopFocus.usedItems.length, 2);
});

// ---- P2-02: 1280x720 right-edge 50px clipping ----

test('P2-02: fitOntologyCardWidth clamps 1224px ontology card to 1150px at 1280x720 so revealRectPan keeps right <= 1280', () => {
  assert.equal(typeof MapV2.fitOntologyCardWidth, 'function', 'MapV2.fitOntologyCardWidth must be exported');
  // 1280x720 with left rail (#egd-preset-bag right=82) and margin=24 -> safe={left:106, right:1256, width:1150}
  const safe = { left: 106, top: 74, right: 1256, bottom: 636, width: 1150, height: 562 };
  const oversized = { x: 106, y: 74, width: 1224, height: 610 };

  const clamped = MapV2.fitOntologyCardWidth(oversized, safe, { zoom: 1, minWidth: 680 });
  assert.equal(clamped, 1150);

  const pan = SurfaceState.revealRectPan({ ...oversized, width: clamped }, safe, { pan: { x: 0, y: 0 }, zoom: 1 });
  const screenLeft = oversized.x + pan.x;
  const screenRight = screenLeft + clamped;
  assert.equal(screenLeft, 106);
  assert.ok(screenRight <= 1280, `card right (${screenRight}) must stay inside 1280px viewport`);
  assert.equal(screenRight, 1256);

  // Already-fitting card is untouched; narrow window respects minWidth=680
  assert.equal(MapV2.fitOntologyCardWidth({ x: 0, y: 0, width: 900, height: 500 }, safe, { zoom: 1, minWidth: 680 }), null);
  assert.equal(MapV2.fitOntologyCardWidth({ x: 0, y: 0, width: 900, height: 500 }, { left: 106, right: 700, width: 594 }, { zoom: 1, minWidth: 680 }), 680);
  // Zoomed out (0.5x): 1150 / 0.5 = 2300 world px -> 1224 fits without shrinking
  assert.equal(MapV2.fitOntologyCardWidth(oversized, safe, { zoom: 0.5, minWidth: 680 }), null);
});

test('P2-02 surface integration: ontologyFitCardWidthToViewport clamps oversized mapV2/humanMap card and is no-op when flags are off', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const humanBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/)?.[0];
  assert.ok(humanBlock);

  const runFit = ({ humanFlag, dataset, width = 1224, fullscreen = false }) => {
    const card = new FakeElement('div', {
      class: 'egd-ontology-card',
      data: dataset,
      style: { left: '106px', top: '74px', width: `${width}px`, height: '610px' },
    });
    const api = new Function(
      'state', 'document', 'window', 'ontologyMapV2Module', 'isCardFullscreen', 'persistentEntityGeometry', 'safeViewportRect',
      `${humanBlock}\nreturn { ontologyFitCardWidthToViewport };`,
    )(
      { codex: { ontologyHumanMapUi: humanFlag }, zoomTarget: 1, zoom: 1 },
      { querySelectorAll: () => [] },
      { setTimeout() {} },
      () => MapV2,
      () => fullscreen,
      (el) => ({ x: 106, y: 74, width: Number.parseInt(el.style.width, 10), height: 610 }),
      () => ({ left: 106, top: 74, right: 1256, bottom: 636, width: 1150, height: 562 }),
    );
    const changed = api.ontologyFitCardWidthToViewport(card);
    return { changed, width: card.style.width };
  };

  // Flags on -> clamps 1224px to 1150px
  assert.deepEqual(runFit({ humanFlag: true, dataset: { ontologyHumanMap: 'true' } }), { changed: true, width: '1150px' });
  assert.deepEqual(runFit({ humanFlag: false, dataset: { ontologyMapV2: 'true' } }), { changed: true, width: '1150px' });
  // Fullscreen -> untouched
  assert.deepEqual(runFit({ humanFlag: true, dataset: { ontologyHumanMap: 'true' }, fullscreen: true }), { changed: false, width: '1224px' });
  // All ontology flags off -> untouched (off-path identity)
  assert.deepEqual(runFit({ humanFlag: false, dataset: {} }), { changed: false, width: '1224px' });

  // Edge-dot camera jump (moveCameraToMinimapNode) preserves exitCardFullscreen -> rect ordering
  // and updates rect.width when clamping an oversized ontology card.
  const minimapFn = surfaceSrc.slice(surfaceSrc.indexOf('function moveCameraToMinimapNode('), surfaceSrc.indexOf('function focusBoardFromMinimap('));
  assert.match(minimapFn, /if \(state\.cardFullscreen && state\.cardFullscreen\.cardId !== node\?\.id\) exitCardFullscreen\([^)]*\);[^\n]*\s*const rect = persistentEntityGeometry\(node\)/, 'maximize-hud ordering must stay intact');
  assert.match(minimapFn, /ontologyFitCardWidthToViewport\(node\)\) rect\.width = persistentEntityGeometry\(node\)\.width/, 'edge-dot jump must update rect.width after fitting ontology card');
  assert.doesNotMatch(minimapFn, /ontologyFitCardWidthToViewport[^\n]*default off/, 'EGDESK_ONTOLOGY_HUMAN_MAP hook comment must not claim default off');
});

// ---- P2-07: reverted quote removed + bottom provenance buttons on one horizontal row ----

test('P2-07: reverted change quotes do not appear in buildHumanProvenance or rendered provenance pane', async (t) => {
  const graph = makeSampleGraph();

  // 1. Model level: company-server@future has ONLY reverted chg-d925eaeb1fa68543 -> must revert to clean seed provenance with 0 quotes
  const hvm = MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'company-server', resolveRoomName: () => 'Codex 236' });
  const futureSlice = hvm.focusedTopic.slices.find((s) => s.slice === 'future');
  const futureEntry = futureSlice.entries[0];
  assert.ok(futureEntry);
  assert.deepEqual(futureEntry.provenance.quotes, [], 'reverted change quote must not linger in provenance.quotes');
  assert.equal(futureEntry.provenance.isSeed, true, 'item with only reverted log entries must return to seed origin');
  assert.equal(futureEntry.provenance.canJump, false, 'reverted-only item must not link to reverted turn');

  // 2. Mixed active + reverted entries: active quote stays, reverted quote is excluded
  const mixedProv = MapV2.buildHumanProvenance({
    quotes: [{ quote: 'reverted quote' }, { quote: 'active quote' }],
    messageSnippets: ['reverted quote', 'active quote'],
    conversationId: 'c-reverted',
    answerId: 'a-reverted',
    roomName: 'Reverted Room',
    logEntries: [
      {
        changeId: 'chg-rev',
        at: '2026-12-06T07:00:00.000Z',
        reverted: true,
        revertedAt: '2026-12-06T07:01:00.000Z',
        conversationId: 'c-reverted',
        answerId: 'a-reverted',
        roomName: 'Reverted Room',
        messageSnippet: 'reverted quote',
        evidence: [{ quote: 'reverted quote' }],
      },
      {
        changeId: 'chg-act',
        at: '2026-12-06T06:50:00.000Z',
        reverted: false,
        revertedAt: null,
        conversationId: 'c-active',
        answerId: 'a-active',
        roomName: 'Active Room',
        messageSnippet: 'active quote',
        evidence: [{ quote: 'active quote' }],
      },
    ],
  });
  assert.deepEqual(mixedProv.quotes, ['active quote']);
  assert.equal(mixedProv.conversationId, 'c-active');
  assert.equal(mixedProv.answerId, 'a-active');
  assert.equal(mixedProv.roomLabel, 'Active Room');

  // 3. DOM level: clicking 회사 서버 · 미래 shows zero reverted quote; clicking 64GB fact puts all 3 action buttons inside one .egd-ontology-human-prov-actions row
  const { body } = await mountOntologyCard(t, { graph, humanMapOn: true, worldLoopOn: true });
  const futureBtn = byTest(body, 'ontology-human-entry').find((n) => n.dataset?.timeSlice === 'future');
  assert.ok(futureBtn);
  click(futureBtn);
  const provPane = byTest(body, 'ontology-human-provenance')[0];
  assert.equal(byTest(provPane, 'ontology-human-provenance-quote').length, 0, 'reverted quote must not render in provenance pane');
  assert.equal(provPane.textContent.includes('Windows OS 말고 Linux'), false);

  // Click active 64GB fact (has canJump + worldLoop talk actions) -> all 3 buttons share one single .egd-ontology-human-prov-actions row
  const ramBtn = byTest(body, 'ontology-human-entry').find((n) => n.dataset?.factId === 'fact-ram-64');
  assert.ok(ramBtn);
  click(ramBtn);
  const actionsRow = provPane.querySelector('.egd-ontology-human-prov-actions');
  assert.ok(actionsRow, 'provenance actions row must exist');
  assert.ok(byTest(actionsRow, 'ontology-human-jump-source').length === 1, '원래 대화로 가기 must be inside actions row');
  assert.ok(byTest(actionsRow, 'ontology-loop-correct-talk').length === 1, '대화로 고치기 must share the same actions row');
  assert.ok(byTest(actionsRow, 'ontology-loop-forbid-talk').length === 1, '이건 기억하지 마 must share the same actions row');
  // Verify CSS keeps nested talk-actions inline-flex and bounds provenance height
  const css = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const w7Css = css.match(/\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_WORLD_LOOP \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ONTOLOGY_WORLD_LOOP \*\//)?.[0] || '';
  assert.match(w7Css, /\.egd-ontology-human-prov-actions\s*>\s*\.egd-ontology-loop-talk-actions\s*\{[^}]*display:\s*inline-flex;/);
});

// ---- P2-08: long receipt line truncation inside 420px chat card ----

test('P2-08: RCPTONELINE CSS constrains chat-receipts and receipt row to max-width: 100% / min-width: 0 so ellipsis works inside 420px card', () => {
  const css = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const b = css.indexOf('/* EGD-DESIGN-V9-RCPTONELINE-BEGIN */');
  const e = css.indexOf('/* EGD-DESIGN-V9-RCPTONELINE-END */');
  const r = css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */');
  assert.ok(b > 0 && e > b && r > e, 'RCPTONELINE block must remain before REVEAL');
  const block = css.slice(b, e + '/* EGD-DESIGN-V9-RCPTONELINE-END */'.length);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = bare.split('}').map((s) => s.split('{')[0].trim()).filter(Boolean);
  assert.ok(selectors.length >= 3, 'RCPTONELINE must constrain receipts container, receipt row, and text span');
  assert.ok(selectors.every((s) => s.startsWith(':root.egd-design-virtual')), 'every selector must be scoped under :root.egd-design-virtual');
  assert.match(bare, /\.egd-codex-receipts\[data-testid="chat-receipts"\]:has\(>\s*\[data-testid="chat-membrain-receipt"\]\[data-receipt-value="true"\]\)\s*\{[^}]*max-width:\s*100%;[^}]*min-width:\s*0;/);
  assert.match(bare, /\[data-testid="chat-membrain-receipt"\]\[data-receipt-value="true"\]\s*\{[^}]*max-width:\s*100%;[^}]*min-width:\s*0;/);
  assert.match(bare, /\[data-testid="chat-membrain-receipt"\]\[data-receipt-value="true"\]\s*>\s*span\s*\{[^}]*white-space:\s*nowrap;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/);
  assert.doesNotMatch(block, /outline-offset|\u2014|\/Users\//);
});

// ---- Static rules, zero new flags, zero new copy, V9 hook scope ----

test('O-16 static guards: zero new flags, zero new copy keys, V9 hook scope clean, hygiene clean', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const { problems } = scopeProblems(surfaceSrc);
  assert.deepEqual(problems, [], 'egdesk-v9-hook-scope must have 0 problems');
  // No new UI copy keys added to ONTOLOGY_HUMAN_MAP_TEXT or ONTOLOGY_WORLD_LOOP_COPY (prohibitedEntryLabel removed per Z-S1 G1-05 P4/P15)
  assert.equal(Object.hasOwn(MapV2.ONTOLOGY_WORLD_LOOP_COPY, 'prohibitedEntryLabel'), false);
  assert.deepEqual(Object.keys(MapV2.ONTOLOGY_WORLD_LOOP_COPY), [
    'usedMemoryPrefix', 'usedMemoryLine', 'usedMemoryMore', 'usedMemoryCount', 'usedMemoryOpenHint',
    'asOfSource', 'sourceDeleted', 'conflictNewValue', 'conflictOldValue', 'conflictUndecided',
    'conflictCompare', 'humanDecisionProtected', 'correctionChain',
    'correctByTalk', 'forbidByTalk', 'composerUnavailable', 'correctPrompt', 'forbidPrompt',
  ]);
});

// ---- Off-state byte/behavior identity vs pinned BASE_COMMIT via git show (never HEAD or branch names) ----

test('O-16 off-state byte/behavior identity (git show BASE_COMMIT vs pinned CANDIDATE_COMMIT)', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT pinned after implementation commit');
  const show = (ref, rel) => {
    assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
    return gitShowCached(ref, `apps/firefox-ui-demo/${rel}`, { cwd: APP_DIR, repoRoot: REPO_ROOT });
  };
  let baseBridge;
  let candBridge;
  try {
    baseBridge = show(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
    candBridge = show(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by guard.mjs (EGUARD)');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable: ${err.message}`);
  }

  // 1. Bridge & BRIDGE_COMPOSITION are byte-identical (zero new flags / zero default changes)
  assert.equal(candBridge, baseBridge, 'codex-bridge-server.mjs must be byte-identical to BASE_COMMIT');
  assert.equal(
    show(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs'),
    show(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'),
    'egdesk-real-engine-check.mjs must be byte-identical to BASE_COMMIT',
  );

  // 1b. Structural byte-identity outside existing ontology/receipt flag blocks
  const stripCssFlags = (src) => src
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_WORLD_LOOP \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ONTOLOGY_WORLD_LOOP \*\//, '')
    .replace(/\/\* EGD-DESIGN-V9-RCPTONELINE-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-RCPTONELINE-END \*\//, '');
  assert.equal(
    stripCssFlags(show(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCssFlags(show(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'CSS outside existing W7 and RCPTONELINE flag blocks must be byte-identical to BASE_COMMIT',
  );
  const stripMapV2Flags = (src) => src
    .replace(/\/\/ EGDESK_ONTOLOGY_HUMAN_MAP-BEGIN[\s\S]*?\/\/ EGDESK_ONTOLOGY_HUMAN_MAP-END/, '')
    .replace(/\/\/ EGDESK_ONTOLOGY_WORLD_LOOP-BEGIN[\s\S]*?\/\/ EGDESK_ONTOLOGY_WORLD_LOOP-END/, '');
  assert.equal(
    stripMapV2Flags(show(CANDIDATE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')),
    stripMapV2Flags(show(BASE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')),
    'EGDeskOntologyMapV2.sys.mjs outside existing W2/W7 blocks must be byte-identical to BASE_COMMIT',
  );
  const stripSurfaceFlags = (src) => src
    .replace(/\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/, '')
    .replace(/\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/, '')
    .replace(/\n[^\n]*ontologyFitCardWidthToViewport[^\n]*/g, '');
  assert.equal(
    stripSurfaceFlags(show(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurfaceFlags(show(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside existing W2/W7 blocks and guarded hooks must be byte-identical to BASE_COMMIT',
  );
  const stripOntoFlags = (src) => src
    .replace(/\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/, '')
    .replace(/\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/, '')
    .replace(/\n      recordLinks\?\.fitCardToViewport\?\.\(card\);/g, '');
  assert.equal(
    stripOntoFlags(show(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    stripOntoFlags(show(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    'EGDeskSurfaceOntology.mjs outside existing W2/W7 blocks and Map V2 width-fit hook must be byte-identical to BASE_COMMIT',
  );

  // 2. Runtime DOM byte-identity when all ontology flags are OFF (mapV2=false, humanMapOn=false, worldLoopOn=false)
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'o16-off-id-'));
  t.after(() => fs.rmSync(tmpBase, { recursive: true, force: true }));
  const files = [
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ];
  const materialize = (ref, sub) => {
    const dir = path.join(tmpBase, sub);
    for (const rel of files) {
      const dest = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, show(ref, rel), 'utf8');
    }
    return dir;
  };
  const baseDir = materialize(BASE_COMMIT, 'base');
  const candDir = materialize(CANDIDATE_COMMIT, 'cand');

  const renderFlagOff = async (dir, { mapV2, humanMapOn, worldLoopOn }) => {
    const mapMod = await import(pathToFileURL(path.join(dir, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')));
    const zoneMod = await import(pathToFileURL(path.join(dir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));
    const oldFetch = globalThis.fetch;
    const oldDoc = globalThis.document;
    const graph = { ...makeSampleGraph(), mapV2, factSplit: false };
    // Keep only non-reverted entries for pure off-path parity
    graph.membrainLog = graph.membrainLog.filter((e) => !e.revertedAt);
    globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
      ? okJsonResponse({ version: 1, profileId: FAKE_PROFILE, token: FAKE_TOKEN })
      : okJsonResponse(graph));
    globalThis.document = { activeElement: null, addEventListener() {}, removeEventListener() {} };
    const identity = new FakeElement('div');
    const body = new FakeElement('div');
    body.clientWidth = 1000;
    const root = new FakeElement('div', { class: 'egd-ontology-card', style: { left: '106px', top: '74px', width: '1000px', height: '610px' } });
    root.clientWidth = 1000;
    root.appendChild(body);
    const cleanups = [];
    const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
    const el = (tag, props = {}, ...kids) => {
      const node = new FakeElement(tag, props, kids);
      if (node.className === 'egd-ontology-stage') node.clientWidth = 1000;
      return node;
    };
    try {
      const zone = zoneMod.createOntologyZone({
        ONTOLOGY_GRAPH_URL: 'http://127.0.0.1/ontology/graph',
        allocCardSeq: () => 1,
        el,
        focusCanvasCard() {},
        focusOpenSourceCard: () => null,
        ontologyRecordLinks: {
          mapV2Module: () => mapMod,
          designOn: () => false,
          humanMapOn: () => humanMapOn,
          worldLoopOn: () => worldLoopOn,
          roomNameFor: () => 'Codex 236',
        },
        raiseCardZ: () => 1,
        resolveCanvasCardPlacement: () => ({ x: 106, y: 74, width: 1000, height: 610 }),
        revealPlacedCanvasCard() {},
        singletonSourceRef: () => ({}),
        spawnDeskWindowShell: () => desk,
        svgEl: el,
        syncOntologyPresentationState() {},
      });
      zone.spawnOntologyMapCard();
      for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 5));
      return JSON.stringify(serializeTree(body));
    } finally {
      for (const fn of cleanups) try { fn(); } catch {}
      globalThis.fetch = oldFetch;
      globalThis.document = oldDoc;
    }
  };

  assert.equal(
    await renderFlagOff(candDir, { mapV2: false, humanMapOn: false, worldLoopOn: false }),
    await renderFlagOff(baseDir, { mapV2: false, humanMapOn: false, worldLoopOn: false }),
    'all ontology flags off: rendered DOM must match BASE_COMMIT byte-for-byte',
  );
  assert.equal(
    await renderFlagOff(candDir, { mapV2: true, humanMapOn: false, worldLoopOn: false }),
    await renderFlagOff(baseDir, { mapV2: true, humanMapOn: false, worldLoopOn: false }),
    'humanMap off & worldLoop off: Map V2 debug DOM must match BASE_COMMIT byte-for-byte',
  );
  assert.equal(
    await renderFlagOff(candDir, { mapV2: true, humanMapOn: true, worldLoopOn: false }),
    await renderFlagOff(baseDir, { mapV2: true, humanMapOn: true, worldLoopOn: false }),
    'worldLoop off: W2 human map DOM must match BASE_COMMIT byte-for-byte',
  );
});
