// Round y O-17 (P2-03, P2-04, P2-05, P2-06):
// - P2-03: camera reveal on EGDESK_MEMORY_SHOW_BY_TALK (partial/corner ontology card) and
//          W7 talk-compose handoff ("이건 기억하지 마" / "대화로 고치기" when chat card is behind left rail)
// - P2-04: Map V2 duplicate "Codex" room filter disambiguation and active-only log counts after revert
// - P2-05: Map V2 displayFact rendering when EGDESK_MEMBRAIN_FACT_SPLIT=on, and physical layer classification for RAM facts
// - P2-06: Ontology window text search input/filter in Human Map and Map V2, and EGDESK_ONTOLOGY_SINCE marks in Human Map / Map V2
// - Off-path byte-identity comparison (git show pinned baseline B vs pinned candidate commit)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { recordCardShown } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));

// Baseline B is the starting origin/main commit before O-17 changes.
const BASE_COMMIT = '1c71cc5d8ef23b52d690443e2466c120d4b6ceaf';
const CANDIDATE_COMMIT = process.env.EGDESK_O17_COMMIT || 'e94dab19dbdc83b0e8c8854e5755a8983c3724c5';

const PROFILE = 'a'.repeat(64);
const TOKEN = 'b'.repeat(64);

class ClassList {
  constructor(owner) { this.owner = owner; }
  _parts() { return String(this.owner.className || '').split(/\s+/).filter(Boolean); }
  contains(c) { return this._parts().includes(c); }
  add(...cs) { const s = new Set(this._parts()); cs.forEach((c) => c && s.add(c)); this.owner.className = [...s].join(' '); }
  remove(...cs) { const s = new Set(this._parts()); cs.forEach((c) => s.delete(c)); this.owner.className = [...s].join(' '); }
}

class Element {
  constructor(tag, props = {}, children = []) {
    this.tagName = String(tag).toUpperCase();
    this.tag = String(tag).toLowerCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.dataset = {};
    this.style = { setProperty() {}, removeProperty() {} };
    this.className = '';
    this.classList = new ClassList(this);
    this.listeners = new Map();
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.clientWidth = 960;
    this.clientHeight = 640;
    this.hidden = false;
    this.isConnected = true;
    this.value = '';
    this.focused = false;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.ownerDocument = null;
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') this.className = String(v);
      else if (k === 'data') Object.assign(this.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(this.style, v);
      else if (k === 'value') this.value = String(v);
      else if (k.startsWith('on') && typeof v === 'function') this.addEventListener(k.slice(2).toLowerCase(), v);
      else this.attrs[k] = v === true ? '' : String(v);
    }
    for (const child of children.flat()) this.appendChild(child);
  }
  set textContent(v) { this.children = v ? [String(v)] : []; }
  get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  appendChild(c) {
    if (c == null || c === false) return c;
    if (typeof c === 'object') {
      c.parentNode = this;
      if (this.ownerDocument && !c.ownerDocument) c._setOwnerDoc(this.ownerDocument);
    }
    this.children.push(c);
    return c;
  }
  _setOwnerDoc(doc) {
    this.ownerDocument = doc;
    for (const c of this.children) if (c && typeof c === 'object' && typeof c._setOwnerDoc === 'function') c._setOwnerDoc(doc);
  }
  append(...cs) { cs.forEach((c) => this.appendChild(c)); }
  remove() {
    if (!this.parentNode) return;
    const i = this.parentNode.children.indexOf(this);
    if (i >= 0) this.parentNode.children.splice(i, 1);
    this.parentNode = null;
  }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
  removeAttribute(k) { delete this.attrs[k]; if (k === 'hidden') this.hidden = false; }
  getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
  addEventListener(t, fn) {
    let list = this.listeners.get(t);
    if (!list) { list = []; this.listeners.set(t, list); }
    list.push(fn);
  }
  removeEventListener(t, fn) {
    const list = this.listeners.get(t);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatchEvent(ev) {
    const event = { target: this, currentTarget: this, stopPropagation() {}, preventDefault() {}, ...ev };
    for (const fn of (this.listeners.get(event.type) || []).slice()) fn(event);
    return true;
  }
  focus() { this.focused = true; }
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
  getClientRects() { return [{ width: 300, height: 40 }]; }
  getBoundingClientRect() { return { width: this.clientWidth, height: this.clientHeight, left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight }; }
  closest(sel) {
    const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
    let cur = this;
    while (cur) {
      if (parts.some((p) => cur._matchesSimple(p))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  _matchesSimple(sel) {
    if (!sel) return false;
    const tagMatch = /^([a-z][a-z0-9-]*)/i.exec(sel);
    if (tagMatch && this.tag !== tagMatch[1].toLowerCase()) return false;
    for (const m of sel.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
      if (!this.classList.contains(m[1])) return false;
    }
    for (const m of sel.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
      const attr = m[1];
      const want = m[2];
      let val = null;
      if (attr.startsWith('data-')) {
        const camel = attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        val = Object.hasOwn(this.dataset, camel) ? String(this.dataset[camel]) : null;
      } else {
        val = this.getAttribute(attr);
      }
      if (val === null) return false;
      if (want !== undefined && val !== want) return false;
    }
    return true;
  }
  contains(node) {
    let cur = node;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  find(pred, out = []) {
    if (pred(this)) out.push(this);
    for (const c of this.children) if (c instanceof Element) c.find(pred, out);
    return out;
  }
  querySelectorAll(sel) {
    const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
    return this.find((node) => node !== this && parts.some((p) => node._matchesSimple(p)));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

const byTest = (root, id) => root.find((e) => e.dataset?.testid === id);
const click = (node) => node.dispatchEvent({ type: 'click' });
const inputText = (node, val) => {
  node.value = val;
  node.selectionStart = val.length;
  node.selectionEnd = val.length;
  node.dispatchEvent({ type: 'input', target: node });
};
const okRes = (body) => ({
  ok: true,
  status: 200,
  json: async () => body,
  headers: { get: (n) => (n.toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
});
const settled = () => new Promise((r) => setImmediate(r));

function mountCard(t, {
  graph,
  humanMapOn = true,
  designOn = true,
  factSplitOn = false,
  sinceOn = false,
  cardShown = () => true,
  roomNameFor = null,
  registerSinceSettled = null,
  mapV2Mod = MapV2,
  zoneMod = { createOntologyZone },
} = {}) {
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  let activeGraph = graph;
  globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
    ? okRes({ version: 1, profileId: PROFILE, token: TOKEN })
    : okRes(activeGraph));
  const docEl = new Element('html', { class: designOn ? 'egd-design-virtual' : '' });
  const fakeDoc = {
    documentElement: docEl,
    defaultView: { getComputedStyle: () => ({ getPropertyValue: () => '0ms' }) },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = fakeDoc;

  const identity = new Element('div');
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root._setOwnerDoc(fakeDoc);
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const node = new Element(tag, props, c);
    node._setOwnerDoc(fakeDoc);
    return node;
  };
  const zone = zoneMod.createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      text: () => ({}),
      flashMs: () => 1600,
      settleMs: () => 420,
      mapV2Module: () => mapV2Mod,
      designOn: () => designOn,
      humanMapOn: () => humanMapOn,
      factSplitOn: () => factSplitOn,
      sinceOn: () => sinceOn,
      cardShown,
      ...(registerSinceSettled ? { registerSinceSettled } : {}),
      ...(roomNameFor ? { roomNameFor } : {}),
    },
  });
  const card = zone.spawnOntologyMapCard();
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    globalThis.document = fakeDoc;
    cleanup.forEach((fn) => fn());
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  };
  t.after(dispose);
  return {
    card,
    body,
    fakeDoc,
    setGraph: (next) => { activeGraph = next; },
    dispose,
  };
}

function buildAuditGraph(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-o17-graph-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({
    dbPath: path.join(dir, 'ontology.sqlite'),
    now: () => Date.parse('2026-12-06T06:50:00.000Z'),
  });
  store.importGraph(JSON.parse(JSON.stringify(SEED)));
  t.after(() => store.close());

  const convA = '01a244cb-1111-4111-8111-111111111111';
  const convB = '01a24a21-2222-4222-8222-222222222222';

  // Turn 1 in convA: RAM 64GB fact with displayFact and generic roomName "Codex"
  const r1 = store.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM · 사실',
    text: '사무실 서버 메모리를 64GB로 늘렸어.',
    displayFact: '사무실 서버의 RAM을 64GB로 늘렸다.',
    provenance: {
      confirmationId: 'conf-a1',
      conversationId: convA,
      roomName: 'Codex',
      answerId: 'ans-a1',
      turn: { conversationId: convA, runId: 'run-a1', answerId: 'ans-a1' },
      messageSnippet: '사무실 서버 메모리를 64GB로 늘렸어.',
      evidence: [{ turnId: 'run-a1', quote: '사무실 서버 메모리를 64GB로 늘렸어.' }],
    },
  });

  // Turn 2 in convA: new printer fact with generic roomName "Codex"
  const r2 = store.applyFactNote({
    newConcept: { label: '테스트 프린터', body: '사용자 테스트 프린터' },
    label: '테스트 프린터 · 사실',
    text: '내 테스트 프린터 모델은 블루젯-900이야.',
    displayFact: '사용자의 테스트 프린터 모델은 블루젯-900이다.',
    provenance: {
      confirmationId: 'conf-a2',
      conversationId: convA,
      roomName: 'Codex',
      answerId: 'ans-a2',
      turn: { conversationId: convA, runId: 'run-a2', answerId: 'ans-a2' },
      messageSnippet: '내 테스트 프린터 모델은 블루젯-900이야.',
      evidence: [{ turnId: 'run-a2', quote: '내 테스트 프린터 모델은 블루젯-900이야.' }],
    },
  });

  // Turn 3 in convB: another fact with generic roomName "Codex"
  const r3 = store.applyFactNote({
    aboutConceptId: 'macos',
    label: 'macOS · 사실',
    text: '회사 서버 OS는 macOS 15로 올렸어.',
    displayFact: '회사 서버 OS는 macOS 15이다.',
    provenance: {
      confirmationId: 'conf-b1',
      conversationId: convB,
      roomName: 'Codex',
      answerId: 'ans-b1',
      turn: { conversationId: convB, runId: 'run-b1', answerId: 'ans-b1' },
      messageSnippet: '회사 서버 OS는 macOS 15로 올렸어.',
      evidence: [{ turnId: 'run-b1', quote: '회사 서버 OS는 macOS 15로 올렸어.' }],
    },
  });

  return { store, convA, convB, r1, r2, r3 };
}

// ---- P2-03: Camera reveal for EGDESK_MEMORY_SHOW_BY_TALK & W7 forbid/correct composer handoff ----

test('P2-03a: recordCardShown treats corner/half-clipped ontology and chat cards as not shown so camera pans into safe view', () => {
  const safe = { left: 96, top: 64, right: 1268, bottom: 656 };
  // Wholly visible card -> already shown
  assert.equal(recordCardShown({ x: 200, y: 100, width: 600, height: 420 }, safe), true);
  // Corner sliver at bottom-right (audit P2-03: x:1086, y:644) -> NOT shown
  assert.equal(recordCardShown({ x: 1086, y: 644, width: 1224, height: 600 }, safe), false);
  // Half-clipped ontology card (only ~61% of width visible, ~40% cut off right) -> NOT shown
  assert.equal(recordCardShown({ x: 520, y: 100, width: 1224, height: 600 }, safe), false);
  // Chat card half-hidden behind left rail (x:-100, width:420, safe.left:96 -> 53% visible) -> NOT shown
  assert.equal(recordCardShown({ x: -100, y: 80, width: 420, height: 560 }, safe), false);
});

test('P2-03b: W7 ontologyWorldLoopComposeTalk ("이건 기억하지 마") reveals and focuses off-screen/rail-clipped chat card', () => {
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const block = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/)?.[0];
  assert.ok(block);

  const chatCard = new Element('section', { class: 'egd-canvas-card egd-chat-card' });
  const composer = new Element('textarea', { class: 'egd-codex-input', data: { threadId: 't-1' } });
  chatCard.appendChild(composer);

  const revealed = [];
  const focused = [];
  const fakeState = {
    codex: {
      ontologyWorldLoopUi: true,
      connected: true,
      activeThreadId: 't-1',
      threads: [{ id: 't-1', conversationId: 'conv-1', title: 'Codex 236' }],
    },
  };
  const fakeDoc = {
    querySelectorAll: (sel) => (sel === '.egd-codex-input' ? [composer] : []),
  };
  const el = (tag, props = {}, ...c) => new Element(tag, props, c);
  const api = new Function(
    'state', 'designVirtualWatch', 'window', 'document', 'el', 'Event',
    'ontologyMapV2Module', 'recordChatCard', 'recordWindowPlacement', 'spawnOntologyMapCard',
    'ontologyRecordLinks', 'persistentEntityGeometry', 'safeViewportWorldRect', 'revealOpenCanvasCard', 'focusCanvasCard',
    `${block}\nreturn { ontologyWorldLoopComposeTalk };`,
  )(
    fakeState,
    { isOn: () => true },
    { setTimeout: (fn) => fn() },
    fakeDoc,
    el,
    function FakeEvent(type, opts) { this.type = type; Object.assign(this, opts); },
    () => MapV2,
    () => chatCard,
    () => null,
    () => null,
    { module: () => ({ recordCardShown }) },
    () => ({ x: -120, y: 80, width: 420, height: 560 }),
    () => ({ left: 96, top: 64, right: 1268, bottom: 656 }),
    (card) => { revealed.push(card); },
    (card) => { focused.push(card); },
  );

  const ok = api.ontologyWorldLoopComposeTalk({
    action: 'forbid',
    promptText: '"테스트 프린터"의 기억("사용자의 테스트 프린터 모델은 블루젯-900이다.")은 앞으로 기억하지 마.',
    conversationId: 'conv-1',
    itemKey: 'fact:fact-test-printer',
  });
  assert.equal(ok, true);
  assert.equal(composer.focused, true);
  assert.equal(revealed.length, 1, 'forbid handoff must reveal the target chat card when clipped behind left rail');
  assert.equal(revealed[0], chatCard);
  assert.equal(focused.length, 1, 'forbid handoff brings the target chat card forward before focusing composer');
  assert.equal(focused[0], chatCard);
});

test('P2-03c: pendingShowConceptId focuses the requested concept in Human Map and Map V2 debug view', async (t) => {
  const { store, r2 } = buildAuditGraph(t);
  const graph = { ...store.readGraph(), mapV2: true, windowLog: true, factSplit: true };

  // 1. Human Map focus
  const humanMounted = mountCard(t, { graph, humanMapOn: true, designOn: true, factSplitOn: true });
  await settled();
  assert.equal(byTest(humanMounted.body, 'ontology-human-topic-title')[0].textContent, '회사 서버');
  Object.defineProperty(humanMounted.card._ontologyState, 'pendingShowConceptId', {
    enumerable: false, writable: true, configurable: true, value: r2.aboutConceptId,
  });
  humanMounted.card._ontologyRender();
  assert.equal(byTest(humanMounted.body, 'ontology-human-topic-title')[0].textContent, '테스트 프린터');
  assert.equal(humanMounted.card._ontologyState.pendingShowConceptId, null);
  humanMounted.dispose();

  // 2. Map V2 debug view (humanMapOn: false): first render after pendingShowConceptId filters immediately
  const mapMounted = mountCard(t, { graph, humanMapOn: false, designOn: true, factSplitOn: true });
  await settled();
  assert.equal(byTest(mapMounted.body, 'ontology-map-v2-subject-card').length, 2);
  Object.defineProperty(mapMounted.card._ontologyState, 'pendingShowConceptId', {
    enumerable: false, writable: true, configurable: true, value: r2.aboutConceptId,
  });
  mapMounted.card._ontologyRender();
  const focusedCards = byTest(mapMounted.body, 'ontology-map-v2-subject-card');
  assert.equal(focusedCards.length, 1, 'Map V2 debug view must filter to the requested subject on its first render');
  assert.equal(focusedCards[0].dataset.subjectId, r2.aboutConceptId);
  assert.equal(mapMounted.card._ontologyState.pendingShowConceptId, null);
  mapMounted.dispose();
});

// ---- P2-04: Map V2 duplicate "Codex" room filter & reverted log count ----

test('P2-04: Map V2 disambiguates duplicate Codex rooms (via thread title or short ID) and excludes reverted logs from active counts', async (t) => {
  const { store, convA, convB, r3 } = buildAuditGraph(t);

  // Before revert: 2 logs in convA, 1 log in convB; both recorded provenance.roomName = "Codex"
  const graphBefore = { ...store.readGraph(), mapV2: true, windowLog: true };

  // 1a. With resolveRoomName (surface threads): distinct thread titles ("Codex 236", "Codex 235")
  const vmWithTitles = MapV2.buildOntologyWorldModel(graphBefore, {
    resolveRoomName: (cid) => (cid === convA ? 'Codex 236' : cid === convB ? 'Codex 235' : null),
  });
  assert.equal(vmWithTitles.rooms.length, 2);
  const labelsWithTitles = vmWithTitles.rooms.map((r) => r.label);
  assert.equal(new Set(labelsWithTitles).size, 2, 'room filter labels must be unique');
  assert.ok(labelsWithTitles.includes('Codex 236'));
  assert.ok(labelsWithTitles.includes('Codex 235'));
  assert.equal(vmWithTitles.rooms.find((r) => r.id === convA).logCount, 2);
  assert.equal(vmWithTitles.rooms.find((r) => r.id === convB).logCount, 1);
  assert.equal(vmWithTitles.counts.totalLogs, 3);
  assert.equal(vmWithTitles.counts.filteredLogs, 3);

  // 1b. Without resolveRoomName (deleted threads / plain model call): duplicate "Codex" is still disambiguated
  const vmFallback = MapV2.buildOntologyWorldModel(graphBefore);
  assert.equal(vmFallback.rooms.length, 2);
  assert.equal(new Set(vmFallback.rooms.map((r) => r.label)).size, 2, 'duplicate "Codex" labels must be disambiguated even without thread resolver');

  // 1c. Screen Map V2 passes roomNameFor to buildOntologyWorldModel
  const { body: screenBody } = mountCard(t, {
    graph: graphBefore,
    humanMapOn: false,
    designOn: true,
    roomNameFor: (cid) => (cid === convA ? 'Codex 236' : cid === convB ? 'Codex 235' : null),
  });
  await settled();
  const roomBtns = byTest(screenBody, 'ontology-map-v2-room').filter((b) => b.dataset.roomId !== 'all');
  assert.equal(roomBtns.length, 2);
  assert.ok(roomBtns.some((b) => b.textContent === 'Codex 236 (2)'));
  assert.ok(roomBtns.some((b) => b.textContent === 'Codex 235 (1)'));

  // 2. Revert the newest log (r3 in convB) -> active totalLogs & room counts drop; reverted-only room is not counted as active
  store.revertChange(r3.changeId, { provenance: { source: 'window-log-revert', revertedAt: '2026-12-06T07:05:00.000Z' } });
  const graphAfterRevert = { ...store.readGraph(), mapV2: true, windowLog: true };
  const vmAfter = MapV2.buildOntologyWorldModel(graphAfterRevert, {
    resolveRoomName: (cid) => (cid === convA ? 'Codex 236' : cid === convB ? 'Codex 235' : null),
  });
  assert.equal(vmAfter.counts.totalLogs, 2, 'reverted log must not remain in active totalLogs');
  assert.equal(vmAfter.counts.filteredLogs, 2, 'reverted log must not remain in active filteredLogs');
  assert.equal(vmAfter.rooms.length, 1, 'room whose only log was reverted must not remain as an active room filter');
  assert.equal(vmAfter.rooms[0].id, convA);
  assert.equal(vmAfter.rooms[0].logCount, 2);
  // Expanded log list still retains the reverted audit row with reverted=true
  assert.equal(vmAfter.logs.length, 3);
  assert.equal(vmAfter.logs.filter((l) => l.reverted).length, 1);
});

// ---- P2-05: Map V2 displayFact under FACT_SPLIT=on & physical layer for RAM fact ----

test('P2-05: Map V2 shows displayFact when FACT_SPLIT=on (and raw summary when off) and classifies RAM fact as physical', async (t) => {
  const { store } = buildAuditGraph(t);
  const graphOn = { ...store.readGraph(), mapV2: true, windowLog: true, factSplit: true };

  // 1. Model: RAM fact layer is physical (not virtual) and macOS fact layer stays virtual
  const vm = MapV2.buildOntologyWorldModel(graphOn, { factSplit: true });
  const ramFact = vm.facts.find((f) => f.value.includes('64GB'));
  const osFact = vm.facts.find((f) => f.value.includes('macOS 15'));
  assert.ok(ramFact && osFact);
  assert.equal(ramFact.layer, 'physical', 'RAM hardware fact must be classified as physical');
  assert.equal(ramFact.displayFact, '사무실 서버의 RAM을 64GB로 늘렸다.');
  assert.equal(osFact.layer, 'virtual', 'macOS software fact must stay virtual');

  // 2. Screen Map V2 with FACT_SPLIT=on & designOn=true: renders displayFact and "사실 · 물리 · RAM"
  const onMounted = mountCard(t, { graph: graphOn, humanMapOn: false, designOn: true, factSplitOn: true });
  await settled();
  const ramFactBtn = byTest(onMounted.body, 'ontology-map-v2-fact').find((b) => b.dataset.factId === ramFact.id);
  assert.ok(ramFactBtn, 'RAM fact button rendered in Map V2');
  assert.equal(ramFactBtn.dataset.layer, 'physical');
  assert.match(ramFactBtn.textContent, /사실 · 물리 · RAM/);
  assert.match(ramFactBtn.textContent, /사무실 서버의 RAM을 64GB로 늘렸다\./);
  assert.doesNotMatch(ramFactBtn.textContent, /사무실 서버 메모리를 64GB로 늘렸어\./);
  onMounted.dispose();

  // 3. Screen Map V2 with FACT_SPLIT=off: falls back to raw utterance summary
  const graphOff = { ...store.readGraph(), mapV2: true, windowLog: true };
  const offMounted = mountCard(t, { graph: graphOff, humanMapOn: false, designOn: true, factSplitOn: false });
  await settled();
  const ramFactBtnOff = byTest(offMounted.body, 'ontology-map-v2-fact').find((b) => b.dataset.factId === ramFact.id);
  assert.ok(ramFactBtnOff);
  assert.match(ramFactBtnOff.textContent, /사무실 서버 메모리를 64GB로 늘렸어\./);
  assert.doesNotMatch(ramFactBtnOff.textContent, /사무실 서버의 RAM을 64GB로 늘렸다\./);
  offMounted.dispose();
});

// ---- P2-06: Text search input/filtering & EGDESK_ONTOLOGY_SINCE marks in Human Map and Map V2 ----

test('P2-06a: Human Map and Map V2 provide working text search inputs that filter subjects and facts live', async (t) => {
  const { store, r2 } = buildAuditGraph(t);
  const graph = { ...store.readGraph(), mapV2: true, windowLog: true, factSplit: true };

  // 1. Human Map text search
  const humanMounted = mountCard(t, { graph, humanMapOn: true, designOn: true, factSplitOn: true });
  const humanBody = humanMounted.body;
  await settled();
  const humanSearch = byTest(humanBody, 'ontology-human-search')[0];
  assert.ok(humanSearch && humanSearch.tag === 'input', 'Human Map must render a search input');
  assert.equal(byTest(humanBody, 'ontology-human-topic').length, 2);

  inputText(humanSearch, '블루젯');
  const filteredTopics = byTest(humanBody, 'ontology-human-topic');
  assert.equal(filteredTopics.length, 1);
  assert.equal(filteredTopics[0].dataset.subjectId, r2.aboutConceptId);
  assert.match(byTest(humanBody, 'ontology-human-main')[0].textContent, /블루젯-900/);

  // Non-matching query yields empty state cleanly
  inputText(byTest(humanBody, 'ontology-human-search')[0], '존재하지않는항목XYZ');
  assert.equal(byTest(humanBody, 'ontology-human-topic').length, 0);
  assert.equal(byTest(humanBody, 'ontology-human-empty').length, 1);

  // Clearing query restores all topics
  inputText(byTest(humanBody, 'ontology-human-search')[0], '');
  assert.equal(byTest(humanBody, 'ontology-human-topic').length, 2);
  humanMounted.dispose();

  // 2. Map V2 text search
  const mapMounted = mountCard(t, { graph, humanMapOn: false, designOn: true, factSplitOn: true });
  const mapBody = mapMounted.body;
  await settled();
  const mapSearch = byTest(mapBody, 'ontology-map-v2-search')[0];
  assert.ok(mapSearch && mapSearch.tag === 'input', 'Map V2 must render a search input');
  assert.equal(byTest(mapBody, 'ontology-map-v2-subject-card').length, 2);

  inputText(mapSearch, '64GB');
  const mapCards = byTest(mapBody, 'ontology-map-v2-subject-card');
  assert.equal(mapCards.length, 1);
  assert.equal(mapCards[0].dataset.subjectId, 'company-server');
  const mapFacts = byTest(mapBody, 'ontology-map-v2-fact');
  assert.equal(mapFacts.length, 1);
  assert.match(mapFacts[0].textContent, /64GB/);

  inputText(byTest(mapBody, 'ontology-map-v2-search')[0], '');
  assert.equal(byTest(mapBody, 'ontology-map-v2-subject-card').length, 2);
});

test('P2-06b: EGDESK_ONTOLOGY_SINCE marks newly added nodes/facts in both Human Map and Map V2 after first sight', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-o17-since-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = Date.now() - 60_000;
  const store = openOntologyStore({
    dbPath: path.join(dir, 'ontology.sqlite'),
    now: () => clock,
  });
  store.importGraph(JSON.parse(JSON.stringify(SEED)));
  t.after(() => store.close());

  // 1. Human Map: first sight sees baseline, then new printer + RAM fact arrive and reload -> marked with egd-ontology-record-mark
  const initialGraph = { ...store.readGraph(), mapV2: true, windowLog: true, factSplit: true };
  let settledCallback = null;
  const { card, body, fakeDoc, setGraph, dispose: disposeHuman } = mountCard(t, {
    graph: initialGraph,
    humanMapOn: true,
    designOn: true,
    factSplitOn: true,
    sinceOn: true,
    cardShown: () => true,
    registerSinceSettled: (fn) => { settledCallback = fn; },
  });
  fakeDoc.documentElement.setAttribute('data-egd-motion', 'reduce');
  await settled();
  assert.equal(typeof settledCallback, 'function', 'ontoSince must register camera settle handler even in Human Map');
  assert.equal(body.find((e) => e.classList.contains('egd-ontology-record-mark')).length, 0, 'first sight rings nothing');

  // Record a new node and fact AFTER first sight
  clock = Date.now() + 5_000;
  store.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM · 사실',
    text: '사무실 서버 메모리를 64GB로 늘렸어.',
    displayFact: '사무실 서버의 RAM을 64GB로 늘렸다.',
    provenance: { confirmationId: 'conf-s1', conversationId: 'conv-since', roomName: 'Codex 236', answerId: 'ans-s1' },
  });
  clock += 1_000;
  const rPrinter = store.applyFactNote({
    newConcept: { label: '테스트 프린터', body: '사용자 테스트 프린터' },
    label: '테스트 프린터 · 사실',
    text: '내 테스트 프린터 모델은 블루젯-900이야.',
    displayFact: '사용자의 테스트 프린터 모델은 블루젯-900이다.',
    provenance: { confirmationId: 'conf-s2', conversationId: 'conv-since', roomName: 'Codex 236', answerId: 'ans-s2' },
  });

  setGraph({ ...store.readGraph(), mapV2: true, windowLog: true, factSplit: true });
  await card._ontologyReload();
  await settled();

  const markedHuman = body.find((e) => e.classList.contains('egd-ontology-record-mark'));
  assert.ok(markedHuman.length >= 2, `expected >= 2 since-marked nodes in Human Map, got ${markedHuman.length}`);
  assert.ok(markedHuman.some((e) => e.dataset.subjectId === rPrinter.aboutConceptId), 'new topic tab 테스트 프린터 is marked');
  assert.ok(markedHuman.some((e) => e.dataset.itemKey?.startsWith('fact:') && e.textContent.includes('64GB')), 'new RAM fact is marked');
  assert.ok(markedHuman.every((e) => e.dataset.recordMark === 'recorded' && e.dataset.ontologySince === 'true'));
  disposeHuman();

  // 2. Map V2 debug view: new node after first sight is also marked
  clock = Date.now() - 60_000;
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-o17-since-v2-'));
  t.after(() => fs.rmSync(dir2, { recursive: true, force: true }));
  const store2 = openOntologyStore({
    dbPath: path.join(dir2, 'ontology.sqlite'),
    now: () => clock,
  });
  store2.importGraph(JSON.parse(JSON.stringify(SEED)));
  t.after(() => store2.close());
  const { card: card2, body: body2, setGraph: setGraph2 } = mountCard(t, {
    graph: { ...store2.readGraph(), mapV2: true, windowLog: true, factSplit: true },
    humanMapOn: false,
    designOn: true,
    factSplitOn: true,
    sinceOn: true,
    cardShown: () => true,
  });
  await settled();
  assert.equal(body2.find((e) => e.classList.contains('egd-ontology-record-mark')).length, 0);

  clock = Date.now() + 5_000;
  store2.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM · 사실',
    text: '사무실 서버 메모리를 64GB로 늘렸어.',
    displayFact: '사무실 서버의 RAM을 64GB로 늘렸다.',
    provenance: { confirmationId: 'conf-s3', conversationId: 'conv-since-2', roomName: 'Codex 236', answerId: 'ans-s3' },
  });
  setGraph2({ ...store2.readGraph(), mapV2: true, windowLog: true, factSplit: true });
  await card2._ontologyReload();
  await settled();

  const markedMapV2 = body2.find((e) => e.classList.contains('egd-ontology-record-mark'));
  assert.ok(markedMapV2.length >= 1, 'Map V2 must mark newly added fact under EGDESK_ONTOLOGY_SINCE');
  assert.ok(markedMapV2.some((e) => e.dataset.testid === 'ontology-map-v2-fact' && e.textContent.includes('64GB')));
});

// ---- Off-path byte-identity proof via git show (fixed baseline B vs pinned O-17 candidate commit) ----

function isGuardError(err) {
  return err?.code === 'EGUARD' || /EGUARD|guard/i.test(String(err?.message || ''));
}

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function materialize(ref, dir, roots) {
  const seen = new Set();
  const copy = (rel) => {
    const norm = path.posix.normalize(rel);
    if (seen.has(norm)) return;
    seen.add(norm);
    const src = gitShow(ref, norm);
    const dest = path.join(dir, norm);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, src, 'utf8');
    if (norm.endsWith('.mjs')) {
      const codeLines = src.replace(/\\\r?\n/g, '').split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
      for (const m of codeLines.matchAll(/\bfrom\s*['"](\.[^'"\n]+\.mjs)['"]/g)) {
        copy(path.posix.join(path.posix.dirname(norm), m[1]));
      }
    }
  };
  for (const rel of roots) copy(rel);
}

function serializeTree(node) {
  if (!(node instanceof Element)) return String(node);
  return {
    tag: node.tag,
    className: node.className,
    dataset: node.dataset,
    attrs: node.attrs,
    children: node.children.map(serializeTree),
  };
}

test('off-path byte-identity (git show baseline B vs pinned O-17 commit): all existing flags OFF matches B byte-for-byte', async (t) => {
  if (!CANDIDATE_COMMIT) {
    return t.skip('CANDIDATE_COMMIT is pinned right after the O-17 implementation commit');
  }
  try {
    gitShow(BASE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs');
    gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by guard.mjs (EGUARD)');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Untouched server/bridge/flag-registration files are 100% byte-identical to baseline B
  for (const untouched of [
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-ontology-http.mjs',
    'helper/egdesk-real-engine-check.mjs',
    'helper/egdesk-membrain-ontology.mjs',
    'helper/egdesk-ontology-store.mjs',
  ]) {
    assert.equal(gitShow(CANDIDATE_COMMIT, untouched), gitShow(BASE_COMMIT, untouched), `${untouched} must be untouched`);
  }

  // 2. CSS outside EGDESK_ONTOLOGY_MAP_V2 and EGDESK_ONTOLOGY_HUMAN_MAP flag blocks is byte-identical
  const stripCss = (src) => src
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_MAP_V2 \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ONTOLOGY_MAP_V2 \*\//, '')
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_HUMAN_MAP \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ONTOLOGY_HUMAN_MAP \*\//, '');
  assert.equal(
    stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCss(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'CSS outside ontology flag blocks must be byte-identical to B',
  );

  // 3. Surface JS outside EGD-DESIGN-V9-ONTOWORLDLOOP block is byte-identical
  const stripSurface = (src) => src.replace(/\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/, '');
  assert.equal(
    stripSurface(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurface(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside ONTOWORLDLOOP block must be byte-identical to B',
  );

  // 4. Runtime off-path comparison: materialize baseline B and candidate into isolated temp dirs
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-o17-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const entryFiles = [
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, entryFiles);
  materialize(CANDIDATE_COMMIT, candDir, entryFiles);

  const baseMap = await import(pathToFileURL(path.join(baseDir, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')));
  const candMap = await import(pathToFileURL(path.join(candDir, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')));
  const baseZone = await import(pathToFileURL(path.join(baseDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));
  const candZone = await import(pathToFileURL(path.join(candDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));

  // 4a. Legacy DOM with all ontology flags OFF (no mapV2, humanMapOn=false, factSplitOn=false, sinceOn=false)
  const renderOff = async (zoneMod, mapV2Mod) => {
    const offGraph = JSON.parse(JSON.stringify(SEED));
    const mounted = mountCard(t, {
      graph: offGraph,
      humanMapOn: false,
      designOn: false,
      factSplitOn: false,
      sinceOn: false,
      mapV2Mod,
      zoneMod,
    });
    await settled();
    try {
      return JSON.stringify(serializeTree(mounted.body));
    } finally {
      mounted.dispose();
    }
  };
  assert.equal(await renderOff(candZone, candMap), await renderOff(baseZone, baseMap), 'flag-off DOM must match baseline B byte-for-byte');

  // 4b. Unchanged seed graph view models match baseline B byte-for-byte
  const fixedNow = Date.UTC(2026, 11, 6, 7, 0, 0);
  assert.equal(
    JSON.stringify(candMap.buildOntologyWorldModel(SEED)),
    JSON.stringify(baseMap.buildOntologyWorldModel(SEED)),
    'seed buildOntologyWorldModel must match baseline B byte-for-byte',
  );
  assert.equal(
    JSON.stringify(candMap.buildOntologyHumanModel(SEED, { nowMs: fixedNow })),
    JSON.stringify(baseMap.buildOntologyHumanModel(SEED, { nowMs: fixedNow })),
    'seed buildOntologyHumanModel must match baseline B byte-for-byte',
  );
});
