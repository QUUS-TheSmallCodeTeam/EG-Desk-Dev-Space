import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { windowLogRevert, isReversibleLogEntry } from '../helper/egdesk-ontology-window-log.mjs';
import { handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs';
import { lintOntologyGraph } from '../helper/egdesk-ontology-lint.mjs';
import { priorFacts } from '../helper/egdesk-membrain-conflict.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const { conflictReadView } = await import(pathToFileURL(path.join(APP_DIR, 'helper', ['egdesk', 'membrain', 'conflict', 'read.mjs'].join('-'))));
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));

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
    this.selectionStart = 0;
    this.selectionEnd = 0;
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
    if (typeof c === 'object') c.parentNode = this;
    this.children.push(c);
    return c;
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
  focus() {}
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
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
const settled = () => new Promise((r) => setImmediate(r));
const okRes = (body) => ({
  ok: true,
  status: 200,
  json: async () => body,
  headers: { get: (n) => (n.toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
});

function makeStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-agency-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  store.importGraph(JSON.parse(JSON.stringify(SEED)));
  t.after(() => store.close());
  return store;
}

function fakeReq(method, pathname, bodyObj = null) {
  const payload = bodyObj ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
  const req = {
    method,
    url: pathname,
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      host: '127.0.0.1:39218',
      'x-egdesk-ontology-profile': PROFILE,
      'x-egdesk-ontology-token': TOKEN,
      ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
    },
    [Symbol.asyncIterator]: async function* () {
      if (payload) yield payload;
    },
  };
  return req;
}

// ---- 1. Revert Slot Fix: DREAM audit rows never hijack newest user revert ----

test('DREAM audit rows (dream_gate, dream_empty, dream_rejected) never block reverting the newest user record', (t) => {
  const store = makeStore(t);
  const f = store.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM 용량',
    text: '회사 서버 RAM은 64GB야.',
    provenance: { confirmationId: 'conf-1', roomName: '인프라 Board', messageSnippet: '회사 서버 RAM은 64GB야.' },
  });
  store.dreamAudit('gate', { confirmationId: 'conf-gate-1' }, { reason: 'skip', write: false, steps: [] });
  store.dreamAudit('empty', { confirmationId: 'conf-empty-1' }, 'nothing_to_record');
  store.dreamAudit('rejected', { confirmationId: 'conf-rej-1' }, 'low_confidence');

  // Verify helper classifier
  const log = store.changeLog();
  assert.equal(isReversibleLogEntry(log.find((r) => r.changeId === f.changeId)), true);
  assert.equal(isReversibleLogEntry(log.find((r) => r.kind === 'dream_gate')), false);
  assert.equal(isReversibleLogEntry(log.find((r) => r.kind === 'dream_empty')), false);
  assert.equal(isReversibleLogEntry(log.find((r) => r.kind === 'dream_rejected')), false);

  // Verify UI model marks the actual fact_note as canRevert=true (and audit rows false)
  const graph = { ...store.readGraph(), mapV2: true, windowLog: true };
  const world = MapV2.buildOntologyWorldModel(graph);
  const factLogRow = world.logs.find((r) => r.changeId === f.changeId);
  const gateLogRow = world.logs.find((r) => r.kind === 'dream_gate');
  assert.equal(factLogRow?.canRevert, true, 'fact_note remains revertible after dream_gate/empty/rejected');
  assert.equal(gateLogRow?.canRevert, false, 'dream_gate is never marked revertible');

  // Backend refuses reverting dream_gate and succeeds reverting actual fact_note
  const gateAttempt = windowLogRevert({ store, changeId: gateLogRow.changeId });
  assert.equal(gateAttempt.status, 'refused');
  assert.equal(gateAttempt.reason, 'refused');

  const ok = windowLogRevert({ store, changeId: f.changeId });
  assert.equal(ok.status, 'reverted');
  assert.equal(store.readGraph().nodes.some((n) => n.id === f.nodeId), false);
});

// ---- 2. Transactional Conflict Resolution + Person Protection + Lossless Revert ----

test('resolveFactConflict resolves contradicts pair transactionally, protects winner from auto-overwrite, and reverts byte-for-byte', async (t) => {
  const store = makeStore(t);
  const f1 = store.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM 용량',
    text: '매일 새벽 3시 백업',
    provenance: { confirmationId: 'conf-c1', auto: true, confirmedByPerson: false },
  });
  const f2 = store.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM 용량',
    text: '매주 일요일 백업',
    provenance: { confirmationId: 'conf-c2', auto: true, confirmedByPerson: false },
    conflict: { mode: 'conflict', priors: [{ id: f1.nodeId, source: { changeId: f1.changeId, auto: true } }] },
  });

  const beforeGraph = store.readGraph();
  assert.equal(beforeGraph.edges.filter((e) => e.relation === 'contradicts').length, 1);

  // Resolve via HTTP endpoint POST /ontology/conflict/resolve
  let sentStatus = 0;
  let sentData = null;
  const handled = await handleOntologyHttp(
    fakeReq('POST', '/ontology/conflict/resolve', { keepFactId: f2.nodeId }),
    new URL('http://127.0.0.1:39218/ontology/conflict/resolve'),
    {
      binding: { profileId: PROFILE, token: TOKEN },
      store,
      windowLog: true,
      send: (status, data) => { sentStatus = status; sentData = data; },
    },
  );
  assert.equal(handled, true);
  assert.equal(sentStatus, 200);
  assert.equal(sentData.status, 'resolved');
  assert.deepEqual(sentData.supersededIds, [f1.nodeId]);

  const afterGraph = store.readGraph();
  assert.equal(afterGraph.edges.filter((e) => e.relation === 'contradicts').length, 0, 'contradicts edge removed');
  assert.equal(afterGraph.edges.filter((e) => e.relation === 'supersedes' && e.source === f2.nodeId && e.target === f1.nodeId).length, 1, 'supersedes edge added');
  const winner = afterGraph.nodes.find((n) => n.id === f2.nodeId);
  const loser = afterGraph.nodes.find((n) => n.id === f1.nodeId);
  assert.equal(winner.humanDecision, true);
  assert.equal(winner.decisionOwner, 'person');
  assert.equal(loser.supersededBy, f2.nodeId);

  // Verify priorFacts and conflictReadView now protect winner as person-confirmed!
  const priors = priorFacts(afterGraph, 'ram');
  const winnerPrior = priors.find((p) => p.id === f2.nodeId);
  assert.ok(winnerPrior);
  assert.equal(winnerPrior.confirmedByPerson, true, 'resolved winner must be protected as confirmedByPerson');
  const readView = conflictReadView(afterGraph);
  assert.equal(readView.hidden.has(f1.nodeId), true, 'auto loser is hidden from recall');
  assert.equal(readView.hidden.has(f2.nodeId), false, 'person-resolved winner stays active in recall');
  assert.equal(readView.notes.size, 0, 'no disagreement notes after resolution');

  // Verify lossless revert restores contradicts edge and clears supersededBy / humanDecision!
  const rev = windowLogRevert({ store, changeId: sentData.changeId });
  assert.equal(rev.status, 'reverted');
  const revertedGraph = store.readGraph();
  assert.equal(revertedGraph.edges.filter((e) => e.relation === 'contradicts').length, 1);
  assert.equal(revertedGraph.nodes.find((n) => n.id === f1.nodeId).supersededBy, undefined);
  assert.equal(revertedGraph.nodes.find((n) => n.id === f2.nodeId).humanDecision, undefined);
});

// ---- 3. Direct P4/P15 Forbid Route + Off-Path 404 Guard + Transitive n.about Blocking ----

test('POST /ontology/fact/forbid removes fact with P4/P15 redaction (404 when windowLog off), and filterProhibitedGraph blocks n.about', async (t) => {
  const store = makeStore(t);
  const f = store.applyFactNote({
    aboutConceptId: 'ram',
    label: '민감 메모',
    text: '비밀코드-778899',
    provenance: { confirmationId: 'conf-forbid-1' },
  });

  // Off-path: windowLog=false returns 404
  let offStatus = 0;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/forbid', { factId: f.nodeId }),
    new URL('http://127.0.0.1:39218/ontology/fact/forbid'),
    {
      binding: { profileId: PROFILE, token: TOKEN },
      store,
      windowLog: false,
      send: (status) => { offStatus = status; },
    },
  );
  assert.equal(offStatus, 404);

  // On-path: windowLog=true forbids and redacts
  let onStatus = 0;
  let onData = null;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/forbid', { factId: f.nodeId }),
    new URL('http://127.0.0.1:39218/ontology/fact/forbid'),
    {
      binding: { profileId: PROFILE, token: TOKEN },
      store,
      windowLog: true,
      send: (status, data) => { onStatus = status; onData = data; },
    },
  );
  assert.equal(onStatus, 200);
  assert.equal(onData.status, 'forbidden');
  assert.equal(JSON.stringify(store.readGraph()).includes('비밀코드-778899'), false);

  // P4/P15 transitive blocking via node.about
  const graphWithAbout = {
    schemaVersion: 3,
    nodes: [
      { id: 'secret-concept', label: '비공개 프로젝트', type: 'concept_handle', prohibited: true },
      { id: 'fact-linked-via-about', label: '비공개 사실', type: 'fact', about: 'secret-concept', value: 'TOP-SECRET-ABOUT-VALUE' },
      { id: 'safe-concept', label: '공개 프로젝트', type: 'world_subject' },
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };
  const filtered = MapV2.filterProhibitedGraph(graphWithAbout);
  assert.equal(filtered.nodes.some((n) => n.id === 'fact-linked-via-about'), false, 'fact linked via n.about must be transitively blocked');
  assert.equal(JSON.stringify(filtered).includes('TOP-SECRET-ABOUT-VALUE'), false);
  assert.equal(filtered.nodes.some((n) => n.id === 'safe-concept'), true);
});

// ---- 4. Deterministic Lint Repair + Reversible ----

test('repairLintFindings & POST /ontology/lint/repair clean duplicate_relation and self_relation reversibly', async (t) => {
  const dirty = JSON.parse(JSON.stringify(SEED));
  const firstNode = dirty.nodes[0].id;
  const secondNode = dirty.nodes[1].id;
  dirty.edges.push(
    { id: 'test-self-edge', source: firstNode, target: firstNode, relation: 'refers_to', declaredBy: null, kind: 'reference' },
    { id: 'test-dup-a', source: firstNode, target: secondNode, relation: 'uses', declaredBy: null, kind: 'reference' },
    { id: 'test-dup-b', source: firstNode, target: secondNode, relation: 'uses', declaredBy: null, kind: 'reference' },
  );
  if (dirty.edgeCount !== undefined) dirty.edgeCount = dirty.edges.length;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-lint-repair-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  store.importGraph(dirty);
  t.after(() => store.close());

  const beforeLint = lintOntologyGraph(store.readGraph());
  assert.ok(beforeLint.counts.self_relation >= 1);
  assert.ok(beforeLint.counts.duplicate_relation >= 1);

  let status = 0;
  let data = null;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/lint/repair', {}),
    new URL('http://127.0.0.1:39218/ontology/lint/repair'),
    {
      binding: { profileId: PROFILE, token: TOKEN },
      store,
      lint: true,
      send: (s, d) => { status = s; data = d; },
    },
  );
  assert.equal(status, 200);
  assert.equal(data.status, 'repaired');
  assert.ok(data.repairedCount >= 2);

  const afterLint = lintOntologyGraph(store.readGraph());
  assert.equal(afterLint.counts.self_relation, 0);
  assert.equal(afterLint.counts.duplicate_relation, 0);

  // Revert restores them
  const rev = store.revertChange(data.changeId);
  assert.equal(rev.reverted, true);
  const restoredLint = lintOntologyGraph(store.readGraph());
  assert.ok(restoredLint.counts.self_relation >= 1);
  assert.ok(restoredLint.counts.duplicate_relation >= 1);
});

// ---- 5. Human Map & Map V2 Usability + Direct Agency UI End-to-End ----

test('Human Map UI: space-insensitive & quote search, search-empty clear button, conflict filters, clickable peers, direct resolve/forbid/revert, zero forms', async (t) => {
  const store = makeStore(t);
  const convId = '11111111-2222-4333-8444-555555555555';
  const f1 = store.applyFactNote({
    aboutConceptId: 'ram',
    label: '백업 주기',
    text: '매일 새벽 3시 백업',
    provenance: {
      confirmationId: 'conf-u1',
      conversationId: convId,
      roomName: '인프라 Board',
      answerId: 'ans-1',
      auto: true,
      confirmedByPerson: false,
      evidence: [{ turnId: 't1', quote: '우리 서버 백업은 매일 새벽 3시에 돌려.' }],
    },
  });
  const f2 = store.applyFactNote({
    aboutConceptId: 'ram',
    label: '백업 주기',
    text: '매주 일요일 백업',
    provenance: {
      confirmationId: 'conf-u2',
      conversationId: convId,
      roomName: '인프라 Board',
      answerId: 'ans-2',
      auto: true,
      confirmedByPerson: false,
      evidence: [{ turnId: 't2', quote: '백업은 매주 일요일로 바꿨어.' }],
    },
    conflict: { mode: 'conflict', priors: [{ id: f1.nodeId, source: { changeId: f1.changeId, auto: true } }] },
  });

  const posted = [];
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST') {
      const payload = JSON.parse(opts.body);
      posted.push({ url: s, payload });
      if (s.endsWith('/conflict/resolve')) {
        const res = store.resolveFactConflict({ keepFactId: payload.keepFactId, supersedeFactIds: payload.supersedeFactIds });
        return okRes(res);
      }
      if (s.endsWith('/fact/forbid')) {
        const res = store.applyMemoryForbid({ factId: payload.factId });
        return okRes({ status: 'forbidden', ...res });
      }
      if (s.endsWith('/log/revert')) {
        const res = windowLogRevert({ store, changeId: payload.changeId });
        return okRes(res);
      }
    }
    return okRes({ ...store.readGraph(), mapV2: true, windowLog: true });
  };
  globalThis.document = { activeElement: null, addEventListener() {}, removeEventListener() {} };

  const identity = new Element('div');
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(identity);
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => new Element(tag, props, c);

  t.after(() => {
    cleanup.forEach((fn) => fn());
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const zone = createOntologyZone({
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
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      roomNameFor: (cid) => (cid === convId ? '인프라 Board' : null),
      openSource: () => true,
      composeMemoryTalk: () => true,
    },
  });
  zone.spawnOntologyMapCard();
  await settled();

  // Header lens updated to clean Human Map copy (no legacy physical/virtual jargon)
  assert.equal(identity.querySelector('.egd-ontology-header-lens'), null, 'the head carries the name only');

  // Zero inline edit forms/inputs/textareas/selects (only search input allowed)
  const formNodes = body.find((n) => ['FORM', 'INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName)
    && !(n.tagName === 'INPUT' && n.getAttribute('type') === 'search' && n.dataset?.testid === 'ontology-human-search'));
  assert.equal(formNodes.length, 0);

  // Topic conflict badge & conflict filter bar appear
  assert.equal(byTest(body, 'ontology-human-topic-conflict-badge').length, 1);
  assert.equal(byTest(body, 'ontology-human-filter-conflicts').length, 1);

  // Space-insensitive Korean search ("회사서버" matches "회사 서버") + quote search ("새벽 3시에 돌려")
  const search = byTest(body, 'ontology-human-search')[0];
  assert.equal(search.getAttribute('placeholder'), MapV2.ONTOLOGY_HUMAN_MAP_TEXT.searchPlaceholder);
  inputText(search, '회사서버');
  assert.equal(byTest(body, 'ontology-human-topic').length, 1);
  inputText(byTest(body, 'ontology-human-search')[0], '새벽 3시에 돌려');
  assert.equal(byTest(body, 'ontology-human-topic').length, 1);

  // Unmatched search shows proper search-empty message + clear button (NOT emptyWorld!)
  inputText(byTest(body, 'ontology-human-search')[0], '완전없는검색어999');
  const emptyNode = byTest(body, 'ontology-human-empty')[0];
  assert.ok(emptyNode);
  assert.doesNotMatch(emptyNode.textContent, /아직 기록된 기억이 없습니다/);
  assert.match(emptyNode.textContent, /완전없는검색어999/);
  const clearBtn = byTest(body, 'ontology-human-search-clear')[0];
  assert.ok(clearBtn);
  click(clearBtn);
  assert.equal(byTest(body, 'ontology-human-topic').length, 1);

  // Conflict filter narrows entries to conflicting facts only
  click(byTest(body, 'ontology-human-filter-conflicts')[0]);
  const conflictEntries = byTest(body, 'ontology-human-entry');
  assert.equal(conflictEntries.length, 2);
  click(byTest(body, 'ontology-human-filter-all')[0]);

  // Select f2 -> provenance shows clickable conflict peer (f1) + 1-click [이 값으로 확정] + [되돌리기] + [지금 지우기]
  const f2Btn = byTest(body, 'ontology-human-entry').find((b) => b.dataset.factId === f2.nodeId);
  assert.ok(f2Btn);
  click(f2Btn);
  const peerBtn = byTest(body, 'ontology-loop-prov-conflict')[0];
  assert.equal(peerBtn.tag, 'button', 'conflict peer must be clickable button');
  click(peerBtn);
  assert.match(byTest(body, 'ontology-human-provenance-title')[0].textContent, /매일 새벽 3시/);

  // Click back to f2 and resolve conflict with 1 click!
  click(byTest(body, 'ontology-human-entry').find((b) => b.dataset.factId === f2.nodeId));
  const resolveBtn = byTest(body, 'ontology-loop-resolve-keep')[0];
  assert.ok(resolveBtn);
  click(resolveBtn);
  await settled();
  await settled();
  assert.equal(posted.some((p) => p.url.endsWith('/conflict/resolve') && p.payload.keepFactId === f2.nodeId), true);
  assert.equal(byTest(body, 'ontology-human-topic-conflict-badge').length, 0, 'conflict badge disappears after resolution');

  // Toggle Recent Changes drawer -> shows human-friendly rows with zero UUIDs/chg- and reversible button
  const logToggle = byTest(body, 'ontology-human-log-toggle')[0];
  assert.ok(logToggle);
  click(logToggle);
  const drawer = byTest(body, 'ontology-human-log-drawer')[0];
  assert.ok(drawer);
  assert.doesNotMatch(drawer.textContent, /chg-|[0-9a-f]{8}-[0-9a-f]{4}-/i);
  assert.equal(byTest(drawer, 'ontology-human-log-revert').length, 1);

  // Direct 2-step P4/P15 forbid button on f1 works cleanly
  click(byTest(body, 'ontology-human-entry').find((b) => b.dataset.factId === f1.nodeId));
  click(byTest(body, 'ontology-loop-forbid-direct')[0]);
  const confirmForbid = byTest(body, 'ontology-loop-forbid-direct-confirm')[0];
  assert.ok(confirmForbid);
  click(confirmForbid);
  await settled();
  await settled();
  assert.equal(posted.some((p) => p.url.endsWith('/fact/forbid') && p.payload.factId === f1.nodeId), true);
  assert.equal(byTest(body, 'ontology-human-entry').some((b) => b.dataset.factId === f1.nodeId), false);
});

// ---- 6. Map V2: Revert Refusal Error Display & Lint Panel + Auto-Repair ----

test('Map V2 displays revert refusal error note and renders Lint findings with 1-click repair', async (t) => {
  const dirty = JSON.parse(JSON.stringify(SEED));
  const firstNode = dirty.nodes[0].id;
  dirty.edges.push({ id: 'self-edge-ui', source: firstNode, target: firstNode, relation: 'refers_to', declaredBy: null, kind: 'reference' });
  if (dirty.edgeCount !== undefined) dirty.edgeCount = dirty.edges.length;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-mapv2-lint-ui-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  store.importGraph(dirty);
  t.after(() => store.close());
  const f = store.applyFactNote({ aboutConceptId: 'ram', label: '테스트', text: '값 1', provenance: { confirmationId: 'c-lint-1' } });

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST' && s.endsWith('/log/revert')) return okRes({ status: 'refused', reason: 'changed_since' });
    if (opts?.method === 'POST' && s.endsWith('/lint/repair')) return okRes(store.repairLintFindings({}));
    const g = store.readGraph();
    return okRes({ ...g, mapV2: true, windowLog: true, lint: lintOntologyGraph(g).findings });
  };
  globalThis.document = { activeElement: null, addEventListener() {}, removeEventListener() {} };

  const identity = new Element('div');
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => new Element(tag, props, c);
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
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
    ontologyRecordLinks: { mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => false },
  });
  zone.spawnOntologyMapCard();
  await settled();

  // Lint section renders with repair button; clicking repair cleans finding and keeps confirmation banner visible with focus inside card
  assert.equal(byTest(body, 'ontology-map-v2-lint').length, 1);
  assert.ok(byTest(body, 'ontology-map-v2-lint-item').length >= 1);
  click(byTest(body, 'ontology-map-v2-lint-repair')[0]);
  await settled();
  await settled();
  assert.equal(byTest(body, 'ontology-map-v2-lint-item').length, 0, 'all repairable lint items cleaned');
  assert.equal(byTest(body, 'ontology-map-v2-lint-repair').length, 0, 'repair button hidden once clean');
  const lintStatus = byTest(body, 'ontology-map-v2-lint-status')[0];
  assert.ok(lintStatus, 'Korean confirmation banner remains visible after repairing the last lint finding');
  assert.match(lintStatus.textContent, /1건 정리했습니다/);

  // Open logs and click revert -> refusal note is rendered visibly (no silent failure!)
  click(byTest(body, 'ontology-map-v2-logs-toggle')[0]);
  const revBtn = byTest(body, 'ontology-map-v2-log-revert').find((b) => b.dataset.changeId === f.changeId)
    || byTest(body, 'ontology-map-v2-log-revert')[0];
  assert.ok(revBtn);
  click(revBtn);
  await settled();
  await settled();
  const note = byTest(body, 'ontology-map-v2-log-note')[0];
  assert.ok(note, 'Map V2 must visibly display revert refusal reason');
  assert.match(note.textContent, /이후에 바뀐 내용이 있어 되돌릴 수 없습니다/);
});

// ---- 7. Scale Performance Guard (50 subjects / 1250 nodes / 500 logs) ----

test('buildOntologyWorldLoopModel stays fast (< 50ms) on a 50-subject / 1250-node / 500-log store', () => {
  const nodes = [];
  const snapshots = [];
  const occurrences = [];
  const membrainLog = [];
  for (let s = 0; s < 50; s += 1) {
    const sid = `subj-${s}`;
    nodes.push({ id: sid, label: `주제 ${s}`, type: 'world_subject', layer: 'virtual' });
    for (const slice of ['present', 'future']) {
      const snapId = `${sid}@${slice}`;
      const rootRef = `${slice}.${sid}`;
      snapshots.push({ snapshotId: snapId, id: `snap.${snapId}`, subjectId: sid, timeSlice: slice, status: slice === 'present' ? 'observed' : 'planned', label: `주제 ${s}`, rootRef });
      nodes.push({ id: `snap.${snapId}`, label: `주제 ${s}`, type: 'snapshot', snapshotId: snapId, subjectId: sid, timeSlice: slice });
      occurrences.push({ refId: rootRef, snapshotId: snapId, conceptId: sid, parentRef: null, layer: 'virtual', label: `주제 ${s}` });
      for (let p = 0; p < 6; p += 1) {
        const pid = `${sid}-p-${p}`;
        nodes.push({ id: pid, label: `부품 ${s}-${p}`, type: 'hardware_resource', layer: 'physical' });
        occurrences.push({ refId: `${rootRef}.p${p}`, snapshotId: snapId, conceptId: pid, parentRef: rootRef, layer: 'physical', label: `부품 ${s}-${p}` });
      }
    }
    for (let f = 0; f < 10; f += 1) {
      const fid = `fact-${s}-${f}`;
      nodes.push({ id: fid, type: 'fact', about: sid, subjectId: sid, timeSlice: 'present', attribute: `속성 ${f}`, value: `값 ${s}-${f}`, label: `값 ${s}-${f}` });
      membrainLog.push({ changeId: `chg-${s}-${f}`, at: '2026-12-09T05:00:00.000Z', kind: 'fact_note', aboutConceptId: sid, provenance: { conversationId: `conv-${s % 5}`, roomName: `방 ${s % 5}` }, added: [{ collection: 'nodes', key: fid, record: { id: fid, type: 'fact', about: sid, value: `값 ${s}-${f}` } }], changes: [] });
    }
  }
  const graph = { schemaVersion: 3, mapV2: true, windowLog: true, nodes, edges: [], snapshots, occurrences, referenceEdges: [], membrainLog };
  // Warm up JIT once, then time 5 runs
  MapV2.buildOntologyWorldLoopModel(graph);
  const t0 = performance.now();
  for (let i = 0; i < 5; i += 1) MapV2.buildOntologyWorldLoopModel(graph);
  const avgMs = (performance.now() - t0) / 5;
  assert.ok(avgMs < 50, `Expected buildOntologyWorldLoopModel avg < 50ms, got ${avgMs.toFixed(2)}ms`);
});

// ---- 8. Phase 3: Narrow / Side-Dock Compact Provenance Back-Nav, Multi-Hop Restore -> Undo, & Focus Preservation ----

test('Phase 3: Side-Dock compact mode hides list while Provenance is open with [← 목록으로] back-nav, multi-hop restore -> undo is lossless, and focus stays inside card', async (t) => {
  const store = makeStore(t);
  const f16 = store.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM 용량',
    text: 'RAM 16GB',
    provenance: { confirmationId: 'conf-p3-1', roomName: '인프라 Board', auto: true, confirmedByPerson: false },
  });
  const f32 = store.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM 용량',
    text: 'RAM 32GB',
    provenance: { confirmationId: 'conf-p3-2', roomName: '인프라 Board', auto: true, confirmedByPerson: false },
    conflict: { mode: 'replace', priors: [{ id: f16.nodeId, source: { changeId: f16.changeId, auto: true } }] },
  });
  const f64 = store.applyFactNote({
    aboutConceptId: 'ram',
    label: 'RAM 용량',
    text: 'RAM 64GB',
    provenance: { confirmationId: 'conf-p3-3', roomName: '인프라 Board', auto: true, confirmedByPerson: false },
    conflict: { mode: 'replace', priors: [{ id: f32.nodeId, source: { changeId: f32.changeId, auto: true } }] },
  });

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const fakeDoc = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  globalThis.document = fakeDoc;

  class FocusElement extends Element {
    focus() { fakeDoc.activeElement = this; }
  }

  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST') {
      const payload = JSON.parse(opts.body);
      if (s.endsWith('/conflict/resolve')) {
        return okRes(store.resolveFactConflict({ keepFactId: payload.keepFactId, ...(Array.isArray(payload.supersedeFactIds) ? { supersedeFactIds: payload.supersedeFactIds } : {}) }));
      }
      if (s.endsWith('/fact/forbid')) {
        return okRes({ status: 'forbidden', ...store.applyMemoryForbid({ factId: payload.factId }) });
      }
      if (s.endsWith('/log/revert')) {
        return okRes(windowLogRevert({ store, changeId: payload.changeId }));
      }
    }
    return okRes({ ...store.readGraph(), mapV2: true, windowLog: true });
  };

  const identity = new FocusElement('div');
  const body = new FocusElement('div');
  // Simulate pinned inside 420px Side-Dock!
  const root = new FocusElement('div', { class: 'egd-ontology-card egd-side-dock-card' });
  root.clientWidth = 420;
  body.clientWidth = 420;
  root.appendChild(identity);
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const node = new FocusElement(tag, props, c);
    if (node.className === 'egd-ontology-stage') node.clientWidth = 420;
    return node;
  };
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 420, height: 640 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      openSource: () => true,
      composeMemoryTalk: () => true,
    },
  });
  zone.spawnOntologyMapCard();
  await settled();

  const humanMap = byTest(body, 'ontology-human-map')[0];
  assert.equal(humanMap.dataset.compact, 'true', 'Side-Dock card must enter compact mode');
  assert.equal(humanMap.dataset.provenanceOpen, 'false');
  assert.equal(byTest(body, 'ontology-human-main')[0].hidden, false);

  // 1. Clicking 64GB fact in compact mode opens Provenance full-pane, hides list, shows [← 목록으로], and moves focus there
  const f64Btn = byTest(body, 'ontology-human-entry').find((b) => b.dataset.factId === f64.nodeId);
  assert.ok(f64Btn);
  click(f64Btn);
  assert.equal(humanMap.dataset.provenanceOpen, 'true');
  assert.equal(byTest(body, 'ontology-human-main')[0].hidden, true, 'compact mode hides list while Provenance is open');
  const backBtn = byTest(body, 'ontology-human-provenance-back')[0];
  assert.ok(backBtn);
  assert.equal(backBtn.textContent, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.backToList);
  assert.equal(fakeDoc.activeElement, backBtn, 'focus moves to back button in compact Provenance');

  // Verify chronological step labels (1단계 전, 2단계 전) appear in olderVersions history
  const histRows = byTest(body, 'ontology-loop-prov-history-item');
  assert.equal(histRows.length, 2);
  assert.match(histRows[0].textContent, /1단계 전/);
  assert.match(histRows[1].textContent, /2단계 전/);

  // 2. Click [← 목록으로] -> returns to list and restores focus to the 64GB entry button!
  click(backBtn);
  assert.equal(humanMap.dataset.provenanceOpen, 'false');
  assert.equal(byTest(body, 'ontology-human-main')[0].hidden, false);
  assert.equal(fakeDoc.activeElement, f64Btn, 'closing compact Provenance restores focus to item');

  // 3. Re-open 64GB -> click 2-hop older 16GB history item -> click [이 옛 값으로 복원] -> 16GB becomes active head with zero cycles!
  click(f64Btn);
  const old16Row = byTest(body, 'ontology-loop-prov-history-item').find((r) => /16GB/.test(r.textContent));
  assert.ok(old16Row);
  click(old16Row);
  const restoreBtn = byTest(body, 'ontology-loop-restore-old')[0];
  assert.ok(restoreBtn, 'superseded fact exposes [이 옛 값으로 복원] button');
  click(restoreBtn);
  await settled();
  await settled();

  const restoredGraph = store.readGraph();
  const n16 = restoredGraph.nodes.find((n) => n.id === f16.nodeId);
  const n64 = restoredGraph.nodes.find((n) => n.id === f64.nodeId);
  assert.equal(n16.supersededBy, null, 'restored 16GB fact is now active');
  assert.equal(n16.humanDecision, true, 'restored fact is person-confirmed');
  assert.equal(n64.supersededBy, f16.nodeId, 'previous 64GB head is now superseded by 16GB without cycles');
  assert.ok(fakeDoc.activeElement && body.contains(fakeDoc.activeElement), 'focus stays inside Ontology card after restore');
  assert.match(byTest(body, 'ontology-human-action-status')[0]?.textContent || '', /이전 값으로 복원했습니다/);

  // 4. Undo the restore via [최근 변경] -> [되돌리기] -> 64GB is active again and focus stays inside card!
  click(byTest(body, 'ontology-human-provenance-back')[0]);
  click(byTest(body, 'ontology-human-log-toggle')[0]);
  const revertBtn = byTest(body, 'ontology-human-log-revert')[0];
  assert.ok(revertBtn);
  click(revertBtn);
  await settled();
  await settled();
  const undoneGraph = store.readGraph();
  assert.equal(undoneGraph.nodes.find((n) => n.id === f64.nodeId).supersededBy, undefined, '64GB is active head again after undo');
  assert.equal(undoneGraph.nodes.find((n) => n.id === f16.nodeId).supersededBy, f32.nodeId, '16GB chain restored byte-for-byte');
  assert.ok(fakeDoc.activeElement && body.contains(fakeDoc.activeElement), 'focus stays inside card after revert');
  assert.match(byTest(body, 'ontology-human-banner-status')[0]?.textContent || '', /되돌렸습니다/);

  // 5. 2-step direct forbid focus handoff: [지금 지우기] -> focuses [정말 지우기] -> [취소] -> focuses [지금 지우기] -> confirm -> focuses remaining item!
  click(byTest(body, 'ontology-human-entry').find((b) => b.dataset.factId === f16.nodeId));
  click(byTest(body, 'ontology-loop-forbid-direct')[0]);
  assert.equal(fakeDoc.activeElement?.dataset?.testid, 'ontology-loop-forbid-direct-confirm');
  click(byTest(body, 'ontology-loop-forbid-direct-cancel')[0]);
  assert.equal(fakeDoc.activeElement?.dataset?.testid, 'ontology-loop-forbid-direct');
  click(byTest(body, 'ontology-loop-forbid-direct')[0]);
  click(byTest(body, 'ontology-loop-forbid-direct-confirm')[0]);
  await settled();
  await settled();
  assert.ok(fakeDoc.activeElement && body.contains(fakeDoc.activeElement), 'focus stays inside card after direct forbid');
  assert.match(byTest(body, 'ontology-human-banner-status')[0]?.textContent || '', /기억에서 지웠습니다/);
  assert.doesNotMatch(body.textContent, /16GB/, 'forbidden value completely absent from DOM');
});

// ---- 9. Phase 4: Person-Confirmed Badge, Visual Brief Bridge & Diagnostic Fit/Zoom ----

test('Phase 4 E2E: conflict -> [이 값으로 확정] -> 내가 확정 badge -> lossless revert -> 2-step forbid -> buildSubjectVisualBrief + [브리프로 요약]', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p4-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  store.importGraph(SEED);
  t.after(() => store.close());

  const fA = store.applyFactNote({
    aboutConceptId: 'ram',
    label: '배치 시간',
    text: '매일 오전 2시 실행',
    provenance: { confirmationId: 'p4-c1', conversationId: 'conv-p4', answerId: 'ans-p4-1', roomName: '운영 방', messageSnippet: '오전 2시 배치로 운영 중' },
  });
  const fB = store.applyFactNote({
    aboutConceptId: 'ram',
    label: '배치 시간',
    text: '매일 오후 11시 실행',
    conflict: { mode: 'conflict', priors: [{ id: fA.nodeId, source: { changeId: fA.changeId, auto: true } }] },
    provenance: { confirmationId: 'p4-c2', conversationId: 'conv-p4', answerId: 'ans-p4-2', roomName: '운영 방', messageSnippet: '오후 11시로 변경' },
  });
  const fSecret = store.applyFactNote({
    aboutConceptId: 'ram',
    label: '비밀 토큰',
    text: 'TOP-SECRET-PHASE4-NEVER-BRIEF',
    provenance: { confirmationId: 'p4-secret' },
  });
  store.applyMemoryForbid({ factId: fSecret.nodeId });

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const fakeDoc = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST' && s.endsWith('/conflict/resolve')) {
      return okRes(store.resolveFactConflict(JSON.parse(opts.body)));
    }
    if (opts?.method === 'POST' && s.endsWith('/log/revert')) {
      return okRes(windowLogRevert({ store, changeId: JSON.parse(opts.body).changeId }));
    }
    if (opts?.method === 'POST' && s.endsWith('/fact/forbid')) {
      return okRes({ status: 'forbidden', ...store.applyMemoryForbid({ factId: JSON.parse(opts.body).factId }) });
    }
    const g = store.readGraph();
    return okRes({ ...g, mapV2: true, windowLog: true, lint: lintOntologyGraph(g).findings });
  };

  const identity = new Element('div');
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => new Element(tag, props, c);
  const openedBriefs = [];
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    onOpenVisualBrief: (brief) => openedBriefs.push(brief),
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
      roomNameFor: () => '운영 방',
    },
  });
  zone.spawnOntologyMapCard();
  await settled();

  // Zero form/input violations (W2/W7 contract)
  const badForms = body.find((n) => ['FORM', 'INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName)
    && !(n.tagName === 'INPUT' && n.getAttribute('type') === 'search' && n.dataset?.testid === 'ontology-human-search'));
  assert.equal(badForms.length, 0);

  // 1. Before resolution: no [내가 확정] badge yet
  assert.equal(byTest(body, 'ontology-loop-human-protected').length, 0);

  // 2. Select fB and click [이 값으로 확정] -> [내가 확정] (.egd-ontology-human-owner-badge) appears on entry & provenance!
  click(byTest(body, 'ontology-human-entry').find((b) => b.dataset.factId === fB.nodeId));
  click(byTest(body, 'ontology-loop-resolve-keep')[0]);
  await settled();
  await settled();

  const entryBadges = byTest(body, 'ontology-loop-human-protected');
  assert.equal(entryBadges.length, 1);
  assert.equal(entryBadges[0].textContent, '내가 확정');
  assert.equal(entryBadges[0].classList.contains('egd-ontology-human-owner-badge'), true);
  assert.equal(entryBadges[0].dataset.owner, 'person');
  const provBadges = byTest(body, 'ontology-loop-prov-protected');
  assert.equal(provBadges.length, 1);
  assert.equal(provBadges[0].textContent, '내가 확정');
  assert.equal(provBadges[0].classList.contains('egd-ontology-human-owner-badge'), true);

  // 3. Click [브리프로 요약] -> invokes onOpenVisualBrief with schema-valid Visual Brief v2.5 payload!
  const briefBtn = byTest(body, 'ontology-human-brief-summary')[0];
  assert.ok(briefBtn, 'Subject header renders [브리프로 요약] when onOpenVisualBrief callback is wired');
  assert.equal(briefBtn.classList.contains('egd-ontology-human-brief-btn'), true);
  assert.equal(briefBtn.textContent, '브리프로 요약');
  click(briefBtn);
  assert.equal(openedBriefs.length, 1);
  const brief = openedBriefs[0];
  assert.equal(brief.version, 2);
  assert.equal(brief.displayMode, 'side-dock');
  assert.equal(brief.source?.agent, 'egdesk');
  assert.ok(Array.isArray(brief.blocks) && brief.blocks.length >= 4);
  assert.ok(brief.blocks.some((b) => b.type === 'hero'));
  assert.ok(brief.blocks.some((b) => b.type === 'metrics'));
  assert.ok(brief.blocks.some((b) => b.type === 'checklist' && b.items.some((i) => i.owner === '내가 확정')));
  assert.ok(brief.blocks.some((b) => b.type === 'timeline' && b.items.length >= 2));
  assert.ok(Array.isArray(brief.steps) && brief.steps.length >= 2);
  const briefJson = JSON.stringify(brief);
  assert.equal(briefJson.includes('TOP-SECRET-PHASE4-NEVER-BRIEF'), false, 'prohibited memory never leaks into Visual Brief');
  assert.doesNotMatch(briefJson, /chg-|[0-9a-f]{8}-[0-9a-f]{4}-/i, 'no raw internal UUIDs/changeIds in Visual Brief');

  // Also validate directly against EGDeskBriefSchema.sys.mjs when present (canonical HEAD)
  const schemaPath = path.join(APP_DIR, 'overlay', 'resources', 'EGDeskBriefSchema.sys.mjs');
  if (fs.existsSync(schemaPath)) {
    const BriefSchema = await import(pathToFileURL(schemaPath).href);
    const check = BriefSchema.validateVisualBrief(brief);
    assert.equal(check.ok, true, `Visual Brief must pass strict schema validation: ${(check.errors || []).join('; ')}`);
    // Also validate buildSubjectVisualBrief called directly on raw graph
    const fromRaw = MapV2.buildSubjectVisualBrief(store.readGraph(), null);
    assert.ok(fromRaw);
    const checkRaw = BriefSchema.validateVisualBrief(fromRaw);
    assert.equal(checkRaw.ok, true, `Raw-graph brief must pass schema validation: ${(checkRaw.errors || []).join('; ')}`);
  }

  // 4. Lossless [되돌리기] -> [내가 확정] badge removed & conflict restored!
  click(byTest(body, 'ontology-human-log-toggle')[0]);
  click(byTest(body, 'ontology-human-log-revert')[0]);
  await settled();
  await settled();
  assert.equal(byTest(body, 'ontology-loop-human-protected').length, 0, 'owner badge removed after lossless revert');
  assert.equal(byTest(body, 'ontology-human-topic-conflict-badge').length, 1, 'conflict badge restored after lossless revert');

  // 5. Direct 2-step forbid on fA -> removes fA cleanly from DOM and store
  click(byTest(body, 'ontology-human-entry').find((b) => b.dataset.factId === fA.nodeId));
  click(byTest(body, 'ontology-loop-forbid-direct')[0]);
  click(byTest(body, 'ontology-loop-forbid-direct-confirm')[0]);
  await settled();
  await settled();
  assert.equal(byTest(body, 'ontology-human-entry').some((b) => b.dataset.factId === fA.nodeId), false);
});

test('Phase 4: [브리프로 요약] hidden when callback omitted + Diagnostic Map V2 reset-view & SVG zoom/fit legibility', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p4-diag-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  const seeded = JSON.parse(JSON.stringify(SEED));
  // Add a very long label on a non-root concept to test SVG box label fitting
  if (seeded.nodes[1]) seeded.nodes[1].label = '아주 긴 진단 테스트 개념 이름 0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  store.importGraph(seeded);
  t.after(() => store.close());

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.document = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  let mode = 'mapv2';
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    const g = store.readGraph();
    return okRes(mode === 'mapv2' ? { ...g, mapV2: true, windowLog: true } : { ...g, mapV2: false });
  };

  const identity = new Element('div');
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => new Element(tag, props, c);
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  // Case A: Human Map with NO onOpenVisualBrief callback -> button stays hidden (zero breakage)
  const zoneNoBrief = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
    },
  });
  zoneNoBrief.spawnOntologyMapCard();
  await settled();
  assert.equal(byTest(body, 'ontology-human-brief-summary').length, 0, 'brief button omitted when no callback');

  // Switch to Diagnostic Map V2 -> filter search -> [보기 초기화] appears and resets cleanly!
  click(byTest(body, 'ontology-human-debug-toggle')[0]);
  assert.equal(byTest(body, 'ontology-map-v2-reset-view').length, 0, 'reset-view hidden when already unfiltered');
  inputText(byTest(body, 'ontology-map-v2-search')[0], '서버');
  const resetViewBtn = byTest(body, 'ontology-map-v2-reset-view')[0];
  assert.ok(resetViewBtn, 'reset-view shown when diagnostic filter/search active');
  click(resetViewBtn);
  assert.equal(byTest(body, 'ontology-map-v2-search')[0].value, '', 'reset-view clears search query');
  assert.equal(byTest(body, 'ontology-map-v2-reset-view').length, 0, 'reset-view hides after reset');

  // Case B: Legacy SVG diagnostic stage -> zoom in/out has zero float drift and fit/reset returns 100% + <title> preserves full long label
  mode = 'svg';
  const bodySvg = new Element('div');
  const rootSvg = new Element('div', { class: 'egd-ontology-card' });
  rootSvg.appendChild(bodySvg);
  const deskSvg = { root: rootSvg, slots: { identity: new Element('div'), content: bodySvg }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const zoneSvg = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 2,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => deskSvg,
    svgEl: el,
    syncOntologyPresentationState() {},
  });
  zoneSvg.spawnOntologyMapCard();
  await settled();

  const zoomIn = bodySvg.find((n) => n.classList.contains('egd-ontology-stage-mini-tool-zoom-in'))[0];
  const zoomOut = bodySvg.find((n) => n.classList.contains('egd-ontology-stage-mini-tool-zoom-out'))[0];
  const zoomReset = bodySvg.find((n) => n.classList.contains('egd-ontology-stage-mini-tool-reset'))[0];
  assert.ok(zoomIn && zoomOut && zoomReset);
  click(zoomIn);
  click(zoomIn);
  assert.equal(bodySvg.find((n) => n.classList.contains('egd-ontology-stage-zoom-label'))[0].textContent, '124%');
  click(zoomOut);
  assert.equal(bodySvg.find((n) => n.classList.contains('egd-ontology-stage-zoom-label'))[0].textContent, '112%');
  click(zoomReset);
  assert.equal(bodySvg.find((n) => n.classList.contains('egd-ontology-stage-zoom-label'))[0].textContent, '100%');
  const titles = bodySvg.find((n) => n.tag === 'title');
  assert.ok(titles.length >= 1, 'SVG occurrence boxes include <title> for full label legibility');
});

// ---- 10. Phase 5: Smart Subject Ordering, Overview Summary, Keyboard Traversal & Lint/Recall Integrity ----

test('Phase 5: smart subject ordering (conflicts first, then recency), overview summary pill, and full Human Map keyboard navigation', async (t) => {
  const graph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      { id: 'subj-alpha', label: '알파 프로젝트', type: 'world_subject', layer: 'virtual' },
      { id: 'subj-beta', label: '베타 서버', type: 'world_subject', layer: 'physical' },
      { id: 'subj-gamma', label: '감마 서비스', type: 'world_subject', layer: 'virtual' },
      { id: 'f-alpha-1', type: 'fact', about: 'subj-alpha', subjectId: 'subj-alpha', label: '담당자', value: '김철수', timeSlice: 'present' },
      { id: 'f-beta-1', type: 'fact', about: 'subj-beta', subjectId: 'subj-beta', label: '포트', value: '8080', timeSlice: 'present' },
      { id: 'f-beta-2', type: 'fact', about: 'subj-beta', subjectId: 'subj-beta', label: '포트', value: '9090', timeSlice: 'present' },
      { id: 'f-gamma-1', type: 'fact', about: 'subj-gamma', subjectId: 'subj-gamma', label: '상태', value: '운영 중', timeSlice: 'present' },
      { id: 'f-gamma-2', type: 'fact', about: 'subj-gamma', subjectId: 'subj-gamma', label: '지역', value: '서울', timeSlice: 'present' },
    ],
    edges: [
      { id: 'e-beta-conflict', source: 'f-beta-2', target: 'f-beta-1', relation: 'contradicts', kind: 'contradicts' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [
      { changeId: 'chg-old-alpha', kind: 'fact_note', at: '2026-01-01T00:00:00Z', added: [{ collection: 'nodes', key: 'f-alpha-1', record: {} }] },
      { changeId: 'chg-new-gamma', kind: 'fact_note', at: '2026-06-15T12:00:00Z', added: [{ collection: 'nodes', key: 'f-gamma-1', record: {} }] },
    ],
  };

  // 1. Verify smart ordering: subj-beta (unresolved conflict) -> subj-gamma (most recent) -> subj-alpha (oldest)
  const hvm = MapV2.buildOntologyWorldLoopModel(graph, {});
  assert.deepEqual(hvm.topics.map((tp) => tp.id), ['subj-beta', 'subj-gamma', 'subj-alpha']);
  assert.equal(hvm.focusedTopic.id, 'subj-beta', 'auto-focuses unresolved conflict subject first');
  assert.deepEqual(hvm.overviewSummary, {
    subjectCount: 3,
    factCount: 5,
    conflictCount: 2,
    label: '3개 주제 · 5개 사실',
  });

  // 2. Mount in UI and verify overview summary pill + full keyboard navigation across tabs & fact cards
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const fakeDoc = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes(graph);
  };

  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    return n;
  };
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, worldLoopOn: () => true, designOn: () => true },
  });
  zone.spawnOntologyMapCard();
  await settled();

  const summaryEl = byTest(body, 'ontology-human-summary')[0];
  assert.ok(summaryEl, 'overview summary pill renders when >= 2 topics exist');
  assert.equal(summaryEl.textContent, '3개 주제 · 5개 사실');

  const tabs = byTest(body, 'ontology-human-topic');
  assert.deepEqual(tabs.map((tb) => tb.dataset.subjectId), ['subj-beta', 'subj-gamma', 'subj-alpha']);

  // ArrowRight on tab 0 -> activates & focuses subj-gamma (tab 1)
  tabs[0].dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(fakeDoc.activeElement?.dataset?.subjectId, 'subj-gamma');
  assert.equal(byTest(body, 'ontology-human-topic-title')[0].textContent, '감마 서비스');

  // ArrowDown on active tab -> jumps focus to first fact card inside subj-gamma!
  fakeDoc.activeElement.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
  const gammaEntries = byTest(body, 'ontology-human-entry');
  assert.equal(gammaEntries.length, 2);
  assert.equal(fakeDoc.activeElement, gammaEntries[0], 'ArrowDown from tab focuses first fact card');

  // ArrowDown inside humanMain -> moves focus to second fact card, ArrowUp -> back to first, End -> last, Home -> first
  const humanMain = byTest(body, 'ontology-human-main')[0];
  humanMain.dispatchEvent({ type: 'keydown', key: 'ArrowDown', target: gammaEntries[0] });
  assert.equal(fakeDoc.activeElement, gammaEntries[1], 'ArrowDown moves focus to next fact card');
  humanMain.dispatchEvent({ type: 'keydown', key: 'ArrowUp', target: gammaEntries[1] });
  assert.equal(fakeDoc.activeElement, gammaEntries[0], 'ArrowUp moves focus to previous fact card');
  humanMain.dispatchEvent({ type: 'keydown', key: 'End', target: gammaEntries[0] });
  assert.equal(fakeDoc.activeElement, gammaEntries[1]);
  humanMain.dispatchEvent({ type: 'keydown', key: 'Home', target: gammaEntries[1] });
  assert.equal(fakeDoc.activeElement, gammaEntries[0]);

  // Open Provenance on entry 0, then Escape -> restores focus to entry 0
  click(gammaEntries[0]);
  assert.equal(byTest(body, 'ontology-human-provenance')[0].hidden, false);
  byTest(body, 'ontology-human-map')[0].dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(byTest(body, 'ontology-human-provenance')[0].hidden, true);
  assert.equal(fakeDoc.activeElement, gammaEntries[0], 'Escape from Provenance restores focus to exact fact card');
});

test('Phase 5: repairLintFindings idempotency + node.relations revert + conflictReadView hides person-resolved loser until undone', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p5-integrity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  const dirty = JSON.parse(JSON.stringify(SEED));
  const firstId = dirty.nodes[0].id;
  const secondId = dirty.nodes[1].id;
  dirty.nodes[0].relations = { refers_to: [firstId, secondId, secondId] };
  dirty.edges.push({ id: 'self-edge-p5', source: firstId, target: firstId, relation: 'refers_to', declaredBy: null, kind: 'reference' });
  if (dirty.edgeCount !== undefined) dirty.edgeCount = dirty.edges.length;
  store.importGraph(dirty);
  t.after(() => store.close());

  // 1. Repair removes self-edge + self/duplicate node.relations; repeated repair is idempotent ('clean'); revert restores exact relations!
  const rep1 = store.repairLintFindings({});
  assert.equal(rep1.status, 'repaired');
  assert.ok(rep1.repairedCount >= 2);
  const afterRep = store.readGraph();
  assert.deepEqual(afterRep.nodes.find((n) => n.id === firstId).relations.refers_to, [secondId]);
  const rep2 = store.repairLintFindings({});
  assert.equal(rep2.status, 'clean');
  assert.equal(rep2.repairedCount, 0);
  const undoneRep = store.revertChange(rep1.changeId);
  assert.equal(undoneRep.reverted, true);
  assert.deepEqual(store.readGraph().nodes.find((n) => n.id === firstId).relations.refers_to, [firstId, secondId, secondId]);

  // 2. Person-resolved conflict hides non-auto loser from MemBrain conflictReadView, and lossless revert restores it!
  const conflictReadMod = await import(pathToFileURL(path.join(APP_DIR, 'helper', ['egdesk', 'membrain', 'conflict', 'read.mjs'].join('-'))).href);
  const f1 = store.applyFactNote({
    aboutConceptId: 'ram',
    label: '담당자',
    text: '홍길동',
    provenance: { confirmationId: 'p5-m1' }, // non-auto (confirmed by person earlier)
  });
  const f2 = store.applyFactNote({
    aboutConceptId: 'ram',
    label: '담당자',
    text: '이영희',
    conflict: { mode: 'conflict', priors: [{ id: f1.nodeId, source: { changeId: f1.changeId, auto: false } }] },
    provenance: { confirmationId: 'p5-m2' },
  });
  const beforeView = conflictReadMod.conflictReadView(store.readGraph());
  assert.equal(beforeView.hidden.has(f1.nodeId), false);
  assert.equal(beforeView.notes.has(f1.nodeId), true);
  assert.equal(beforeView.notes.has(f2.nodeId), true);

  const resolved = store.resolveFactConflict({ keepFactId: f2.nodeId, supersedeFactIds: [f1.nodeId] });
  assert.equal(resolved.status, 'resolved');
  const afterView = conflictReadMod.conflictReadView(store.readGraph());
  assert.equal(afterView.hidden.has(f1.nodeId), true, 'person-resolved loser must be hidden from MemBrain recall even if non-auto');
  assert.equal(afterView.hidden.has(f2.nodeId), false);
  assert.equal(afterView.notes.size, 0, 'disagreement note cleared once resolved');

  store.revertChange(resolved.changeId);
  const revertedView = conflictReadMod.conflictReadView(store.readGraph());
  assert.equal(revertedView.hidden.has(f1.nodeId), false, 'reverted resolution restores loser to recall');
  assert.equal(revertedView.notes.has(f1.nodeId), true);
});

// ---- 11. Phase 6: Multi-Subject Overview Brief, Copy Subject Summary & Multi-Finding Lint Roundtrip ----

test('Phase 6: buildOverviewVisualBrief + formatSubjectMemoryMarkdown + [요약 복사] UI button + focus preservation', async (t) => {
  const graph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      { id: 'subj-a', label: '운영 서버', type: 'world_subject', layer: 'physical' },
      { id: 'subj-b', label: '배포 정책', type: 'world_subject', layer: 'virtual' },
      { id: 'f-a1', type: 'fact', about: 'subj-a', subjectId: 'subj-a', label: '메모리', value: '64GB', timeSlice: 'present', humanDecision: true, decisionOwner: 'person' },
      { id: 'f-a2', type: 'fact', about: 'subj-a', subjectId: 'subj-a', label: '백업', value: '새벽 3시', timeSlice: 'present' },
      { id: 'f-a3', type: 'fact', about: 'subj-a', subjectId: 'subj-a', label: '백업', value: '일요일 자정', timeSlice: 'present' },
      { id: 'f-a-old', type: 'fact', about: 'subj-a', subjectId: 'subj-a', label: '메모리', value: '32GB', timeSlice: 'present', supersededBy: 'f-a1' },
      { id: 'f-b1', type: 'fact', about: 'subj-b', subjectId: 'subj-b', label: '승인', value: '2인 리뷰 필수', timeSlice: 'present' },
      { id: 'f-b-future', type: 'fact', about: 'subj-b', subjectId: 'subj-b', label: '자동 배포', value: '다음 분기 도입', timeSlice: 'future' },
      { id: 'f-secret', type: 'fact', about: 'subj-a', subjectId: 'subj-a', label: '비밀키', value: 'SECRET-PHASE6-NEVER-SHOW', prohibited: true },
    ],
    edges: [
      { id: 'e-con-a', source: 'f-a3', target: 'f-a2', relation: 'contradicts', kind: 'contradicts' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [
      { changeId: 'chg-p6-1', kind: 'fact_note', at: '2026-06-10T09:00:00Z', about: '운영 서버 메모리 64GB', added: [{ collection: 'nodes', key: 'f-a1', record: {} }] },
      { changeId: 'chg-p6-2', kind: 'fact_note', at: '2026-06-11T10:00:00Z', about: '배포 정책 2인 리뷰', added: [{ collection: 'nodes', key: 'f-b1', record: {} }] },
    ],
  };

  // 1. Overview Visual Brief covers all topics, bar-chart, conflict hotspot callout, checklist, timeline, spotlight, steps; zero secrets/UUIDs
  const overview = MapV2.buildOverviewVisualBrief(graph, { nowMs: Date.parse('2026-06-12T10:00:00Z') });
  assert.ok(overview);
  assert.equal(overview.version, 2);
  assert.equal(overview.displayMode, 'side-dock');
  assert.ok(overview.blocks.some((b) => b.type === 'hero'));
  assert.ok(overview.blocks.some((b) => b.type === 'metrics'));
  assert.ok(overview.blocks.some((b) => b.type === 'bar-chart' && b.items.length === 2));
  assert.ok(overview.blocks.some((b) => b.type === 'callout' && b.id === 'callout-hotspots'));
  assert.ok(overview.blocks.some((b) => b.type === 'checklist' && b.items.length === 2));
  assert.ok(overview.blocks.some((b) => b.type === 'timeline' && b.items.length >= 2));
  assert.ok(overview.blocks.some((b) => b.type === 'spotlight'));
  assert.ok(Array.isArray(overview.steps) && overview.steps.length === 3);
  const overviewJson = JSON.stringify(overview);
  assert.equal(overviewJson.includes('SECRET-PHASE6-NEVER-SHOW'), false, 'prohibited fact never leaks into overview brief');
  assert.doesNotMatch(overviewJson, /chg-|[0-9a-f]{8}-[0-9a-f]{4}-/i, 'no raw internal IDs in overview brief');

  const schemaPath = path.join(APP_DIR, 'overlay', 'resources', 'EGDeskBriefSchema.sys.mjs');
  if (fs.existsSync(schemaPath)) {
    const BriefSchema = await import(pathToFileURL(schemaPath).href);
    const check = BriefSchema.validateVisualBrief(overview);
    assert.equal(check.ok, true, `Overview brief must pass strict schema: ${(check.errors || []).join('; ')}`);
  }

  // 2. formatSubjectMemoryMarkdown produces clean Korean Markdown without secrets or UUIDs
  const md = MapV2.formatSubjectMemoryMarkdown(graph, 'subj-a');
  assert.match(md, /^# 운영 서버/);
  assert.match(md, /\*\*\[내가 확정\]\*\*/);
  assert.match(md, /\*\*\[충돌\]\*\*/);
  assert.match(md, /## 이전 기록/);
  assert.equal(md.includes('SECRET-PHASE6-NEVER-SHOW'), false);
  assert.doesNotMatch(md, /chg-|[0-9a-f]{8}-[0-9a-f]{4}-/i);

  // 3. UI [요약 복사] button copies Markdown, flips data-copied="true" + '복사했습니다', preserves focus, zero forms
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const fakeDoc = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes(graph);
  };
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    return n;
  };
  const copied = [];
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    onOpenVisualBrief() {},
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, worldLoopOn: () => true, designOn: () => true, copyText: (txt) => { copied.push(txt); return true; } },
  });
  zone.spawnOntologyMapCard();
  await settled();

  const badForms = body.find((n) => ['FORM', 'INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName)
    && !(n.tagName === 'INPUT' && n.getAttribute('type') === 'search' && n.dataset?.testid === 'ontology-human-search'));
  assert.equal(badForms.length, 0);

  const copyBtn = byTest(body, 'ontology-human-copy-summary')[0];
  assert.ok(copyBtn, '[요약 복사] button renders inside topic header');
  assert.equal(copyBtn.dataset.copied, 'false');
  assert.equal(copyBtn.textContent, '요약 복사');
  click(copyBtn);
  assert.equal(copied.length, 1);
  assert.match(copied[0], /^# 운영 서버/);
  const copyBtnAfter = byTest(body, 'ontology-human-copy-summary')[0];
  assert.equal(copyBtnAfter.dataset.copied, 'true');
  assert.equal(copyBtnAfter.textContent, '복사했습니다');
  assert.equal(fakeDoc.activeElement, copyBtnAfter, 'focus stays on [요약 복사] button after click');
});

test('Phase 6: multi-finding Map V2 Lint repair -> 0 findings banner + focus -> lossless revert clears stale banner and restores findings', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p6-lint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  const dirty = JSON.parse(JSON.stringify(SEED));
  const n0 = dirty.nodes[0].id;
  const n1 = dirty.nodes[1].id;
  dirty.edges.push(
    { id: 'self-p6', source: n0, target: n0, relation: 'refers_to', declaredBy: null, kind: 'reference' },
    { id: 'dup-p6-a', source: n0, target: n1, relation: 'relates_p6', declaredBy: null, kind: 'reference' },
    { id: 'dup-p6-b', source: n0, target: n1, relation: 'relates_p6', declaredBy: null, kind: 'reference' },
  );
  if (dirty.edgeCount !== undefined) dirty.edgeCount = dirty.edges.length;
  store.importGraph(dirty);
  t.after(() => store.close());

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const fakeDoc = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST' && s.endsWith('/lint/repair')) return okRes(store.repairLintFindings({}));
    if (opts?.method === 'POST' && s.endsWith('/log/revert')) return okRes(windowLogRevert({ store, changeId: JSON.parse(opts.body).changeId }));
    const g = store.readGraph();
    return okRes({ ...g, mapV2: true, windowLog: true, lint: lintOntologyGraph(g).findings });
  };
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    return n;
  };
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => false },
  });
  zone.spawnOntologyMapCard();
  await settled();

  assert.ok(byTest(body, 'ontology-map-v2-lint-item').length >= 2, 'multiple repairable lint findings shown');
  click(byTest(body, 'ontology-map-v2-lint-repair')[0]);
  await settled();
  await settled();
  assert.equal(byTest(body, 'ontology-map-v2-lint-item').length, 0);
  const statusBanner = byTest(body, 'ontology-map-v2-lint-status')[0];
  assert.ok(statusBanner);
  assert.match(statusBanner.textContent, /2건 정리했습니다/);
  assert.equal(fakeDoc.activeElement, statusBanner, 'focus stays inside Map V2 on confirmation banner after lint repair');

  // Open logs and click [되돌리기] -> clears stale lint confirmation banner and restores exact findings!
  click(byTest(body, 'ontology-map-v2-logs-toggle')[0]);
  click(byTest(body, 'ontology-map-v2-log-revert')[0]);
  await settled();
  await settled();
  assert.equal(byTest(body, 'ontology-map-v2-lint-status').length, 0, 'stale lint confirmation cleared on revert');
  assert.ok(byTest(body, 'ontology-map-v2-lint-item').length >= 2, 'reverted lint repair restores exact findings');
  assert.ok(fakeDoc.activeElement && body.contains(fakeDoc.activeElement), 'focus stays inside Map V2 after revert');
});

test('Phase 6 (#271): EGDeskDebugInspector reads direct array graph.lint (0 and N findings) instead of 미측정', async () => {
  const DebugInspector = await import(pathToFileURL(path.join(APP_DIR, 'overlay', 'resources', 'EGDeskDebugInspector.sys.mjs')).href);
  const vmClean = DebugInspector.buildOntologyDebugSection({
    ontology: {
      graph: { schemaVersion: 3, nodes: SEED.nodes, edges: SEED.edges, snapshots: SEED.snapshots, occurrences: SEED.occurrences, referenceEdges: SEED.referenceEdges, membrainLog: [], lint: [] },
    },
  });
  const cleanKpi = vmClean.metrics.find((s) => s.key === 'lintFindings');
  assert.equal(cleanKpi?.value, 0, 'empty array graph.lint must show 0, not 미측정');
  assert.equal(cleanKpi?.text, '0');
  assert.equal(cleanKpi?.measured, true);

  const vmDirty = DebugInspector.buildOntologyDebugSection({
    ontology: {
      graph: { schemaVersion: 3, nodes: SEED.nodes, edges: SEED.edges, snapshots: SEED.snapshots, occurrences: SEED.occurrences, referenceEdges: SEED.referenceEdges, membrainLog: [], lint: [{ id: 'f1', kind: 'self_relation', subject: SEED.nodes[0].id, refs: [] }] },
    },
  });
  const dirtyKpi = vmDirty.metrics.find((s) => s.key === 'lintFindings');
  assert.equal(dirtyKpi?.value, 1);
  assert.equal(dirtyKpi?.text, '1');
  assert.equal(dirtyKpi?.measured, true);
});

// ---- 12. Phase 7: 1-Click [전체 브리프] Button in Human Map Bar ----

test('Phase 7: [전체 브리프] button renders when >= 2 topics & callback wired, opens valid overview brief, and hides on 1 topic or no callback', async (t) => {
  const twoTopicGraph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      { id: 'subj-1', label: '운영 서버', type: 'world_subject', layer: 'physical' },
      { id: 'subj-2', label: '배포 규칙', type: 'world_subject', layer: 'virtual' },
      { id: 'f-1', type: 'fact', about: 'subj-1', subjectId: 'subj-1', label: 'RAM', value: '64GB', timeSlice: 'present', humanDecision: true, decisionOwner: 'person' },
      { id: 'f-2', type: 'fact', about: 'subj-2', subjectId: 'subj-2', label: '리뷰', value: '2인 승인', timeSlice: 'present' },
      { id: 'f-secret', type: 'fact', about: 'subj-1', subjectId: 'subj-1', label: '비밀', value: 'SECRET-P7-NEVER', prohibited: true },
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [
      { changeId: 'chg-p7-1', kind: 'fact_note', at: '2026-06-11T10:00:00Z', about: '운영 서버 64GB', added: [{ collection: 'nodes', key: 'f-1', record: {} }] },
    ],
  };
  const oneTopicGraph = {
    ...twoTopicGraph,
    nodes: [twoTopicGraph.nodes[0], twoTopicGraph.nodes[2]],
  };

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.document = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  let activeGraph = twoTopicGraph;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes(activeGraph);
  };
  const cleanup = [];
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const mountCard = async ({ withCallback = true } = {}) => {
    const body = new Element('div');
    const root = new Element('div', { class: 'egd-ontology-card' });
    root.appendChild(body);
    const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
    const el = (tag, props = {}, ...c) => new Element(tag, props, c);
    const briefs = [];
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'x',
      allocCardSeq: () => 1,
      el,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      ...(withCallback ? { onOpenVisualBrief: (b) => briefs.push(b) } : {}),
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({ kind: 'ontology' }),
      spawnDeskWindowShell: () => desk,
      svgEl: el,
      syncOntologyPresentationState() {},
      ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, worldLoopOn: () => true, designOn: () => true },
    });
    zone.spawnOntologyMapCard();
    await settled();
    return { body, briefs };
  };

  // 1. >= 2 topics + callback -> renders [전체 브리프] inside .egd-ontology-human-bar, opens valid overview brief, zero forms
  const r1 = await mountCard({ withCallback: true });
  const bar = byTest(r1.body, 'ontology-human-bar')[0];
  const ovBtn = byTest(bar, 'ontology-human-overview-brief')[0];
  assert.ok(ovBtn, '[전체 브리프] button renders inside human bar when >= 2 topics and callback wired');
  assert.equal(ovBtn.textContent, '전체 브리프');
  assert.equal(ovBtn.classList.contains('egd-ontology-human-brief-btn'), true);
  click(ovBtn);
  assert.equal(r1.briefs.length, 1);
  const brief = r1.briefs[0];
  assert.equal(brief.version, 2);
  assert.ok(brief.blocks.some((b) => b.type === 'bar-chart' && b.items.length === 2));
  assert.equal(JSON.stringify(brief).includes('SECRET-P7-NEVER'), false);
  assert.doesNotMatch(JSON.stringify(brief), /chg-|[0-9a-f]{8}-[0-9a-f]{4}-/i);

  const schemaPath = path.join(APP_DIR, 'overlay', 'resources', 'EGDeskBriefSchema.sys.mjs');
  if (fs.existsSync(schemaPath)) {
    const BriefSchema = await import(pathToFileURL(schemaPath).href);
    const check = BriefSchema.validateVisualBrief(brief);
    assert.equal(check.ok, true, `Overview brief from button must pass schema: ${(check.errors || []).join('; ')}`);
  }

  // 2. Callback omitted -> button hidden
  const r2 = await mountCard({ withCallback: false });
  assert.equal(byTest(r2.body, 'ontology-human-overview-brief').length, 0);

  // 3. Only 1 topic -> button hidden
  activeGraph = oneTopicGraph;
  const r3 = await mountCard({ withCallback: true });
  assert.equal(byTest(r3.body, 'ontology-human-overview-brief').length, 0);
});

// ---- 13. Phase 8: Direct Person-Verified Quick-Record & Interactive Relationship Explorer ----

test('Phase 8: recordPersonFact & POST /ontology/fact/record are transactional, lint-clean, 404 when windowLog off, and 100% lossless-reversible', async (t) => {
  const store = makeStore(t);
  const baseline = store.readGraph();
  const baselineNodes = baseline.nodes.length;
  const baselineEdges = baseline.edges.length;
  const baselineLint = lintOntologyGraph(baseline).findings.length;

  // 1. Flag OFF -> 404
  let offStatus = 0;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/record', { subjectTitle: '신규 프로젝트', factText: '다음 주 목요일 릴리스' }),
    new URL('http://127.0.0.1:39218/ontology/fact/record'),
    { binding: { profileId: PROFILE, token: TOKEN }, store, windowLog: false, send: (status) => { offStatus = status; } },
  );
  assert.equal(offStatus, 404);

  // 2. Flag ON -> records new subject + person-confirmed fact cleanly with zero extra lint findings!
  let onStatus = 0;
  let rec = null;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/record', { subjectTitle: '신규 프로젝트', factText: '다음 주 목요일 릴리스', timeSlice: 'future' }),
    new URL('http://127.0.0.1:39218/ontology/fact/record'),
    { binding: { profileId: PROFILE, token: TOKEN }, store, windowLog: true, send: (status, data) => { onStatus = status; rec = data; } },
  );
  assert.equal(onStatus, 200);
  assert.equal(rec.status, 'recorded');
  assert.equal(rec.createdSubject, true);
  assert.ok(rec.changeId && rec.subjectId && rec.factId);

  const afterNew = store.readGraph();
  const newFact = afterNew.nodes.find((n) => n.id === rec.factId);
  assert.equal(newFact.humanDecision, true);
  assert.equal(newFact.decisionOwner, 'person');
  assert.equal(newFact.timeSlice, 'future');
  assert.equal(newFact.value, '다음 주 목요일 릴리스');
  assert.equal(lintOntologyGraph(afterNew).findings.length, baselineLint, 'recordPersonFact introduces zero lint findings');

  // 3. Reuses existing subject by label without duplicating subject node
  let reuseStatus = 0;
  let rec2 = null;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/record', { subjectTitle: '신규 프로젝트', factText: '담당자 홍길동' }),
    new URL('http://127.0.0.1:39218/ontology/fact/record'),
    { binding: { profileId: PROFILE, token: TOKEN }, store, windowLog: true, send: (status, data) => { reuseStatus = status; rec2 = data; } },
  );
  assert.equal(reuseStatus, 200);
  assert.equal(rec2.createdSubject, false, 'reuses existing subject by title');
  assert.equal(rec2.subjectId, rec.subjectId);

  // 4. Lossless revert of rec2 then rec1 restores exact baseline node/edge counts!
  assert.equal(windowLogRevert({ store, changeId: rec2.changeId }).status, 'reverted');
  assert.equal(windowLogRevert({ store, changeId: rec.changeId }).status, 'reverted');
  const reverted = store.readGraph();
  assert.equal(reverted.nodes.length, baselineNodes, 'reverted node count matches baseline byte-for-byte');
  assert.equal(reverted.edges.length, baselineEdges, 'reverted edge count matches baseline byte-for-byte');
});

test('Phase 8 UI: detached #egd-ontology-quick-add-modal (zero in-card forms), Escape focus return, submit -> 내가 확정, and Related-Subject graph traversal', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p8-ui-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  const seeded = JSON.parse(JSON.stringify(SEED));
  seeded.nodes.push(
    { id: 'subj-deploy', label: '배포 파이프라인', type: 'world_subject', layer: 'virtual', summary: '배포 파이프라인' },
    { id: 'f-deploy-1', type: 'fact', about: 'subj-deploy', subjectId: 'subj-deploy', label: '배포', value: '금요일 금지', timeSlice: 'present' },
    { id: 'subj-secret', label: '비공개 주제', type: 'world_subject', layer: 'virtual', prohibited: true },
  );
  const serverNodeId = seeded.nodes.find((n) => n.id === 'ram')?.id || seeded.nodes[0].id;
  seeded.edges.push(
    { id: 'e-server-deploy', source: serverNodeId, target: 'subj-deploy', relation: 'deploys_to', declaredBy: null, kind: 'reference' },
    { id: 'e-server-secret', source: serverNodeId, target: 'subj-secret', relation: 'secret_link', declaredBy: null, kind: 'reference' },
  );
  if (seeded.nodeCount !== undefined) seeded.nodeCount = seeded.nodes.length;
  if (seeded.edgeCount !== undefined) seeded.edgeCount = seeded.edges.length;
  store.importGraph(seeded);
  t.after(() => store.close());

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const docRoot = new Element('html');
  const docBody = new Element('body');
  docRoot.appendChild(docBody);
  const fakeDoc = {
    body: docBody,
    documentElement: docRoot,
    activeElement: null,
    getElementById: (id) => docRoot.find((n) => n.attrs?.id === id)[0] || null,
    querySelector: (sel) => (sel.startsWith('#') ? docRoot.find((n) => n.attrs?.id === sel.slice(1))[0] || null : null),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST' && s.endsWith('/fact/record')) return okRes(store.recordPersonFact(JSON.parse(opts.body)));
    if (opts?.method === 'POST' && s.endsWith('/log/revert')) return okRes(windowLogRevert({ store, changeId: JSON.parse(opts.body).changeId }));
    return okRes({ ...store.readGraph(), mapV2: true, windowLog: true });
  };

  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  docBody.appendChild(root);
  const cleanup = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    return n;
  };
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, worldLoopOn: () => true, designOn: () => true },
  });
  zone.spawnOntologyMapCard();
  await settled();

  // 1. Related-Subject Explorer shows '배포 파이프라인' and NEVER leaks prohibited '비공개 주제'
  const relatedChips = byTest(body, 'ontology-human-related-chip');
  assert.ok(relatedChips.some((c) => c.dataset.subjectId === 'subj-deploy'), 'related chip shown for connected subject');
  assert.equal(relatedChips.some((c) => c.dataset.subjectId === 'subj-secret'), false, 'prohibited subject never appears in related chips');
  click(relatedChips.find((c) => c.dataset.subjectId === 'subj-deploy'));
  assert.equal(byTest(body, 'ontology-human-topic-title')[0].textContent, '배포 파이프라인', 'clicking related chip jumps straight to that subject');

  // 2. Clicking [+ 기억 추가] opens detached modal on document.body -> ZERO forms/inputs inside .egd-ontology-human!
  const addBtn = byTest(body, 'ontology-human-quick-add')[0];
  assert.ok(addBtn);
  click(addBtn);
  const modal = fakeDoc.getElementById('egd-ontology-quick-add-modal');
  assert.ok(modal, 'detached modal mounted on document.documentElement');
  assert.equal(modal.parentNode, docRoot, 'modal must mount on document.documentElement above #egd-surface, not inside document.body');
  assert.equal(body.contains(modal), false, 'modal lives outside Ontology card so W2/W7 zero-form invariant stays 100% intact');
  const badInCard = body.find((n) => ['FORM', 'INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName)
    && !(n.tagName === 'INPUT' && n.getAttribute('type') === 'search' && n.dataset?.testid === 'ontology-human-search'));
  assert.equal(badInCard.length, 0);

  // Escape closes modal and returns focus to [+ 기억 추가]
  modal.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(fakeDoc.getElementById('egd-ontology-quick-add-modal'), null);
  assert.equal(fakeDoc.activeElement, addBtn, 'Escape returns focus to [+ 기억 추가] button');

  // Re-open, validate empty fact shows alert, then type and submit -> records person-confirmed fact & shows banner + 내가 확정 badge!
  click(addBtn);
  const modal2 = fakeDoc.getElementById('egd-ontology-quick-add-modal');
  click(byTest(modal2, 'ontology-quick-add-submit')[0]);
  assert.equal(byTest(modal2, 'ontology-quick-add-error')[0].hidden, false, 'empty submit shows validation alert');
  inputText(byTest(modal2, 'ontology-quick-add-fact')[0], '프로덕션 배포 전 QA 체크 필수');
  click(byTest(modal2, 'ontology-quick-add-submit')[0]);
  await settled();
  await settled();

  assert.equal(fakeDoc.getElementById('egd-ontology-quick-add-modal'), null, 'modal closes on successful save');
  assert.match(byTest(body, 'ontology-human-banner-status')[0]?.textContent || '', /직접 기억을 추가했습니다/);
  assert.ok(byTest(body, 'ontology-loop-human-protected').some((b) => b.textContent === '내가 확정'), 'newly recorded fact carries 내가 확정 badge');
  assert.match(body.textContent, /프로덕션 배포 전 QA 체크 필수/);

  // 3. Diagnostic Map V2 also renders clickable related-subject chips
  click(byTest(body, 'ontology-human-debug-toggle')[0]);
  const v2Related = byTest(body, 'ontology-map-v2-related-chip');
  assert.ok(v2Related.length >= 1, 'Map V2 diagnostic view renders clickable related-subject chips');
});

// ---- 14. Phase 9: Ontology Relationship Flow in Visual Brief + Quick-Add Duplicate Safety ----

test('Phase 9: buildSubjectVisualBrief & buildOverviewVisualBrief emit schema-valid flow-relations (주제 연결 지도) when cross-subject links exist', async () => {
  const graph = {
    schemaVersion: 3,
    nodes: [
      { id: 'subj-srv', label: '운영 서버', type: 'world_subject', layer: 'physical' },
      { id: 'subj-ci', label: '배포 파이프라인', type: 'world_subject', layer: 'virtual' },
      { id: 'subj-sec', label: '보안 정책', type: 'world_subject', layer: 'virtual' },
      { id: 'subj-hidden', label: '비공개 기밀', type: 'world_subject', layer: 'virtual', prohibited: true },
      { id: 'f-1', type: 'fact', about: 'subj-srv', subjectId: 'subj-srv', label: 'RAM', value: '64GB', timeSlice: 'present', humanDecision: true, decisionOwner: 'person' },
      { id: 'f-2', type: 'fact', about: 'subj-ci', subjectId: 'subj-ci', label: '배포', value: '금요일 금지', timeSlice: 'present' },
      { id: 'f-3', type: 'fact', about: 'subj-sec', subjectId: 'subj-sec', label: '인증', value: '하드웨어 키', timeSlice: 'present' },
    ],
    edges: [
      { id: 'e-1', source: 'subj-srv', target: 'subj-ci', relation: 'deploys_to', kind: 'reference' },
      { id: 'e-2', source: 'subj-srv', target: 'subj-ci', relation: 'monitored_by', kind: 'reference' },
      { id: 'e-3', source: 'subj-ci', target: 'subj-sec', relation: 'enforces', kind: 'reference' },
      { id: 'e-secret', source: 'subj-srv', target: 'subj-hidden', relation: 'links', kind: 'reference' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };

  const subjBrief = MapV2.buildSubjectVisualBrief(graph, 'subj-srv');
  const subjFlow = subjBrief.blocks.find((b) => b.id === 'flow-relations' && b.type === 'flow');
  assert.ok(subjFlow, 'buildSubjectVisualBrief emits flow-relations when relatedSubjects exist');
  assert.equal(subjFlow.title, '주제 연결 지도');
  assert.equal(subjFlow.nodes.length, 2);
  assert.equal(subjFlow.edges.length, 1);
  assert.equal(subjFlow.edges[0].label, '연결 2건');
  assert.equal(JSON.stringify(subjBrief).includes('비공개 기밀'), false, 'prohibited subject never leaks into subject flow');

  const ovBrief = MapV2.buildOverviewVisualBrief(graph);
  const ovFlow = ovBrief.blocks.find((b) => b.id === 'flow-relations' && b.type === 'flow');
  assert.ok(ovFlow, 'buildOverviewVisualBrief emits flow-relations when cross-subject links exist');
  assert.equal(ovFlow.title, '주제 연결 지도');
  assert.equal(ovFlow.nodes.length, 3);
  assert.equal(ovFlow.edges.length, 2);
  assert.equal(JSON.stringify(ovBrief).includes('비공개 기밀'), false, 'prohibited subject never leaks into overview flow');

  // Strict Visual Brief v2.5 schema validation
  const schemaPath = path.join(APP_DIR, 'overlay', 'resources', 'EGDeskBriefSchema.sys.mjs');
  const BriefSchema = await import(pathToFileURL(schemaPath).href);
  const sCheck = BriefSchema.validateVisualBrief(subjBrief);
  assert.equal(sCheck.ok, true, `Subject brief with flow must pass schema: ${(sCheck.errors || []).join('; ')}`);
  assert.equal(sCheck.warnings.length, 0);
  const oCheck = BriefSchema.validateVisualBrief(ovBrief);
  assert.equal(oCheck.ok, true, `Overview brief with flow must pass schema: ${(oCheck.errors || []).join('; ')}`);
  assert.equal(oCheck.warnings.length, 0);
});

test('Phase 9: recordPersonFact & Quick-Add modal reject active duplicates cleanly with duplicate_fact and Korean alert', async (t) => {
  const store = makeStore(t);
  const first = store.recordPersonFact({ subjectTitle: '배포 정책', factText: '금요일 배포 금지' });
  assert.equal(first.status, 'recorded');
  const countAfterFirst = store.readGraph().nodes.length;

  // Store-level duplicate check (whitespace-normalized) returns { ok: false, reason: 'duplicate_fact' } with zero extra nodes!
  const dup = store.recordPersonFact({ subjectTitle: '배포 정책', factText: '  금요일   배포   금지  ' });
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'duplicate_fact');
  assert.equal(dup.existingFactId, first.factId);
  assert.equal(store.readGraph().nodes.length, countAfterFirst, 'duplicate attempt must not insert a redundant node');

  // HTTP-level POST /ontology/fact/record returns 409 { ok: false, reason: 'duplicate_fact' }
  let dupStatus = 0;
  let dupPayload = null;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/record', { subjectTitle: '배포 정책', factText: '금요일 배포 금지' }),
    new URL('http://127.0.0.1:39218/ontology/fact/record'),
    { binding: { profileId: PROFILE, token: TOKEN }, store, windowLog: true, send: (s, d) => { dupStatus = s; dupPayload = d; } },
  );
  assert.equal(dupStatus, 409);
  assert.equal(dupPayload.ok, false);
  assert.equal(dupPayload.reason, 'duplicate_fact');

  // UI Quick-Add modal surfaces "같은 내용의 기억이 이미 있습니다." and keeps modal open & focused on textarea
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const docRoot = new Element('html');
  const docBody = new Element('body');
  docRoot.appendChild(docBody);
  const fakeDoc = {
    body: docBody,
    documentElement: docRoot,
    activeElement: null,
    getElementById: (id) => docRoot.find((n) => n.attrs?.id === id)[0] || null,
    querySelector: (sel) => (sel.startsWith('#') ? docRoot.find((n) => n.attrs?.id === sel.slice(1))[0] || null : null),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST' && s.endsWith('/fact/record')) {
      const r = store.recordPersonFact(JSON.parse(opts.body));
      if (r?.ok === false && r?.reason === 'duplicate_fact') {
        return { ok: false, status: 409, json: async () => ({ ok: false, code: 'ONTOLOGY_DUPLICATE_FACT', reason: 'duplicate_fact' }), headers: { get: () => PROFILE } };
      }
      return okRes(r);
    }
    return okRes({ ...store.readGraph(), mapV2: true, windowLog: true });
  };
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  docBody.appendChild(root);
  const cleanup = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    return n;
  };
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, worldLoopOn: () => true, designOn: () => true },
  });
  zone.spawnOntologyMapCard();
  await settled();

  click(byTest(body, 'ontology-human-quick-add')[0]);
  const modal = fakeDoc.getElementById('egd-ontology-quick-add-modal');
  inputText(byTest(modal, 'ontology-quick-add-subject')[0], '배포 정책');
  inputText(byTest(modal, 'ontology-quick-add-fact')[0], '금요일 배포 금지');
  click(byTest(modal, 'ontology-quick-add-submit')[0]);
  await settled();
  await settled();
  assert.ok(fakeDoc.getElementById('egd-ontology-quick-add-modal'), 'modal stays open on duplicate error');
  const errEl = byTest(modal, 'ontology-quick-add-error')[0];
  assert.equal(errEl.hidden, false);
  assert.equal(errEl.textContent, '같은 내용의 기억이 이미 있습니다.');
  assert.equal(fakeDoc.activeElement, byTest(modal, 'ontology-quick-add-fact')[0], 'focus returns to fact textarea on duplicate');

  // After reverting the first record, recording the same text succeeds again!
  assert.equal(windowLogRevert({ store, changeId: first.changeId }).status, 'reverted');
  const afterUndo = store.recordPersonFact({ subjectTitle: '배포 정책', factText: '금요일 배포 금지' });
  assert.equal(afterUndo.status, 'recorded');
});

// ---- 15. Phase 10: Direct 1-Click Fact Edit ([직접 고치기]), Time-Slice Filters & Empty-Memory Onboarding CTA ----

test('Phase 10: editPersonFact & POST /ontology/fact/edit preserve history, protect new fact only, guard duplicates with 409, and revert byte-for-byte', async (t) => {
  const store = makeStore(t);
  const first = store.recordPersonFact({ subjectTitle: '서버 구성', factText: 'GPU RTX 4090', timeSlice: 'present' });
  assert.equal(first.status, 'recorded');
  const sibling = store.recordPersonFact({ subjectTitle: '서버 구성', factText: 'RAM 64GB', timeSlice: 'present' });
  assert.equal(sibling.status, 'recorded');

  const preEdit = store.readGraph();
  const preNodesJson = JSON.stringify(preEdit.nodes);
  const preEdgesJson = JSON.stringify(preEdit.edges);
  const preLint = lintOntologyGraph(preEdit).findings.length;

  // 1. Flag OFF -> 404
  let offStatus = 0;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/edit', { factId: first.factId, newFactText: 'GPU RTX 5090' }),
    new URL('http://127.0.0.1:39218/ontology/fact/edit'),
    { binding: { profileId: PROFILE, token: TOKEN }, store, windowLog: false, send: (status) => { offStatus = status; } },
  );
  assert.equal(offStatus, 404);

  // 2. Exact normalized no-op (same text + same timeSlice) -> 409 duplicate_fact, zero DB writes
  let noopStatus = 0;
  let noopBody = null;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/edit', { factId: first.factId, newFactText: '  gpu   RTX 4090  ', timeSlice: 'present' }),
    new URL('http://127.0.0.1:39218/ontology/fact/edit'),
    { binding: { profileId: PROFILE, token: TOKEN }, store, windowLog: true, send: (status, data) => { noopStatus = status; noopBody = data; } },
  );
  assert.equal(noopStatus, 409);
  assert.equal(noopBody.code, 'ONTOLOGY_DUPLICATE_FACT');
  assert.equal(noopBody.reason, 'duplicate_fact');
  assert.equal(noopBody.existingFactId, first.factId);
  assert.equal(store.readGraph().nodes.length, preEdit.nodes.length, 'no-op edit writes nothing');

  // 3. Duplicate against another active sibling fact on same subject -> 409 duplicate_fact
  let sibDupStatus = 0;
  let sibDupBody = null;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/edit', { factId: first.factId, newFactText: 'ram 64gb', timeSlice: 'present' }),
    new URL('http://127.0.0.1:39218/ontology/fact/edit'),
    { binding: { profileId: PROFILE, token: TOKEN }, store, windowLog: true, send: (status, data) => { sibDupStatus = status; sibDupBody = data; } },
  );
  assert.equal(sibDupStatus, 409);
  assert.equal(sibDupBody.reason, 'duplicate_fact');
  assert.equal(sibDupBody.existingFactId, sibling.factId);

  // 4. Valid edit -> creates new person-confirmed fact, supersedes old fact, lint-clean, logs person_edit ('직접 수정')
  assert.equal(MapV2.ONTOLOGY_SHARED_COPY.logKinds.person_edit, '직접 수정');
  let editStatus = 0;
  let editRes = null;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/edit', { factId: first.factId, newFactText: 'GPU RTX 5090', timeSlice: 'future' }),
    new URL('http://127.0.0.1:39218/ontology/fact/edit'),
    { binding: { profileId: PROFILE, token: TOKEN }, store, windowLog: true, send: (status, data) => { editStatus = status; editRes = data; } },
  );
  assert.equal(editStatus, 200);
  assert.equal(editRes.status, 'edited');
  assert.equal(editRes.kind, 'person_edit');
  assert.equal(editRes.previousFactId, first.factId);
  assert.equal(editRes.timeSlice, 'future');
  assert.ok(editRes.factId && editRes.factId !== first.factId);

  const afterEdit = store.readGraph();
  const newNode = afterEdit.nodes.find((n) => n.id === editRes.factId);
  const oldNode = afterEdit.nodes.find((n) => n.id === first.factId);
  assert.equal(newNode.value, 'GPU RTX 5090');
  assert.equal(newNode.timeSlice, 'future');
  assert.equal(newNode.humanDecision, true);
  assert.equal(newNode.decisionOwner, 'person');
  assert.equal(oldNode.supersededBy, editRes.factId);
  assert.ok(afterEdit.edges.some((e) => e.source === editRes.factId && e.target === first.factId && e.relation === 'supersedes' && e.resolvedBy === 'person'));
  assert.equal(lintOntologyGraph(afterEdit).findings.length, preLint, 'editPersonFact introduces zero lint findings');

  // 5. isHumanProtectedFact: editing an unconfirmed fact protects ONLY the new edited fact, never the superseded old one!
  const editEntry = afterEdit.membrainLog.find((l) => l.changeId === editRes.changeId);
  assert.equal(MapV2.isHumanProtectedFact({ id: first.factId, type: 'fact', value: 'old' }, [editEntry]), false, 'superseded old fact must not inherit 내가 확정 from person_edit');
  assert.equal(MapV2.isHumanProtectedFact(newNode, [editEntry]), true, 'new edited fact gets 내가 확정');

  // 6. Superseded fact cannot be edited directly -> 409; unknown fact -> 404
  let supStatus = 0;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/edit', { factId: first.factId, newFactText: 'GPU RTX 6000' }),
    new URL('http://127.0.0.1:39218/ontology/fact/edit'),
    { binding: { profileId: PROFILE, token: TOKEN }, store, windowLog: true, send: (status) => { supStatus = status; } },
  );
  assert.equal(supStatus, 409);

  let missStatus = 0;
  await handleOntologyHttp(
    fakeReq('POST', '/ontology/fact/edit', { factId: 'nonexistent-fact', newFactText: 'GPU RTX 6000' }),
    new URL('http://127.0.0.1:39218/ontology/fact/edit'),
    { binding: { profileId: PROFILE, token: TOKEN }, store, windowLog: true, send: (status) => { missStatus = status; } },
  );
  assert.equal(missStatus, 404);

  // 7. Lossless revert restores nodes & edges byte-for-byte!
  assert.equal(windowLogRevert({ store, changeId: editRes.changeId }).status, 'reverted');
  const reverted = store.readGraph();
  assert.equal(JSON.stringify(reverted.nodes), preNodesJson, 'nodes restored byte-for-byte after reverting person_edit');
  assert.equal(JSON.stringify(reverted.edges), preEdgesJson, 'edges restored byte-for-byte after reverting person_edit');
});

test('Phase 10 UI: [직접 고치기] detached edit modal, Time-Slice filter pills, and empty-memory [+ 첫 기억 추가] CTA', async (t) => {
  const store = makeStore(t);
  const fPast = store.recordPersonFact({ subjectTitle: '배포 일정', factText: 'v1 배포 완료', timeSlice: 'past' });
  const fPres = store.recordPersonFact({ subjectTitle: '배포 일정', factText: '현재 v2 테스트 중', timeSlice: 'present' });
  const fFut = store.recordPersonFact({ subjectTitle: '배포 일정', factText: '다음 주 v3 예정', timeSlice: 'future' });
  assert.equal(fPast.status, 'recorded');
  assert.equal(fPres.status, 'recorded');
  assert.equal(fFut.status, 'recorded');

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const docRoot = new Element('html');
  const docBody = new Element('body');
  docRoot.appendChild(docBody);
  const fakeDoc = {
    body: docBody,
    documentElement: docRoot,
    activeElement: null,
    getElementById: (id) => docRoot.find((n) => n.attrs?.id === id)[0] || null,
    querySelector: (sel) => (sel.startsWith('#') ? docRoot.find((n) => n.attrs?.id === sel.slice(1))[0] || null : null),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = fakeDoc;

  let customGraph = null;
  let windowLogFlag = true;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST' && s.endsWith('/fact/edit')) {
      const r = store.editPersonFact(JSON.parse(opts.body));
      if (r?.ok === false && r?.reason === 'duplicate_fact') {
        return { ok: false, status: 409, json: async () => ({ ok: false, code: 'ONTOLOGY_DUPLICATE_FACT', reason: 'duplicate_fact', existingFactId: r.existingFactId }), headers: { get: () => PROFILE } };
      }
      return okRes(r);
    }
    if (opts?.method === 'POST' && s.endsWith('/fact/record')) return okRes(store.recordPersonFact(JSON.parse(opts.body)));
    const g = customGraph || store.readGraph();
    return okRes({ ...g, mapV2: true, windowLog: windowLogFlag });
  };

  const allCleanups = [];
  const mount = async () => {
    const body = new Element('div');
    const root = new Element('div', { class: 'egd-ontology-card' });
    root.appendChild(body);
    docBody.appendChild(root);
    const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => allCleanups.push(fn) };
    const el = (tag, props = {}, ...c) => {
      const n = new Element(tag, props, c);
      n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
      return n;
    };
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'x',
      allocCardSeq: () => 1,
      el,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({ kind: 'ontology' }),
      spawnDeskWindowShell: () => desk,
      svgEl: el,
      syncOntologyPresentationState() {},
      ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, worldLoopOn: () => true, designOn: () => true },
    });
    const card = zone.spawnOntologyMapCard();
    await settled();
    return { body, card };
  };
  t.after(() => { allCleanups.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const { body } = await mount();
  // Select topic '배포 일정'
  const topicBtn = byTest(body, 'ontology-human-topic').find((b) => b.dataset.subjectId === fPres.subjectId);
  assert.ok(topicBtn);
  click(topicBtn);

  // 1. Time-Slice Filter Pills appear because '배포 일정' spans past/present/future (>= 2 slices)
  const sliceBtns = byTest(body, 'ontology-human-slice-filter');
  assert.equal(sliceBtns.length, 4, 'renders 전체/과거/현재/미래 pills');
  assert.equal(sliceBtns.find((b) => b.dataset.slice === 'all').attrs['aria-pressed'], 'true');
  assert.equal(byTest(body, 'ontology-human-slice').length, 3);

  // Clicking 미래 filters to only the future slice
  click(sliceBtns.find((b) => b.dataset.slice === 'future'));
  assert.equal(byTest(body, 'ontology-human-slice').length, 1);
  assert.equal(byTest(body, 'ontology-human-slice')[0].dataset.timeSlice, 'future');
  assert.equal(byTest(body, 'ontology-human-slice-filter').find((b) => b.dataset.slice === 'future').attrs['aria-pressed'], 'true');

  // Clicking 전체 restores all 3 slices
  click(byTest(body, 'ontology-human-slice-filter').find((b) => b.dataset.slice === 'all'));
  assert.equal(byTest(body, 'ontology-human-slice').length, 3);

  // 2. Open Provenance for active fact -> [직접 고치기] button present, zero forms inside card
  const presEntry = byTest(body, 'ontology-human-entry').find((b) => b.dataset.factId === fPres.factId);
  assert.ok(presEntry);
  click(presEntry);
  const editBtn = byTest(body, 'ontology-loop-edit-fact')[0];
  assert.ok(editBtn, 'Provenance renders [직접 고치기] for active fact');
  assert.equal(editBtn.classList.contains('egd-ontology-loop-edit-btn'), true);
  assert.equal(body.find((n) => ['form', 'textarea', 'select'].includes(n.tag)).length, 0, 'zero forms inside card');

  // 3. Click [직접 고치기] -> opens detached modal in edit mode on documentElement, prefilled!
  click(editBtn);
  const modal = fakeDoc.getElementById('egd-ontology-quick-add-modal');
  assert.ok(modal, 'edit modal mounts on documentElement');
  assert.equal(modal.dataset.mode, 'edit');
  const subjInput = byTest(modal, 'ontology-quick-add-subject')[0];
  const factTextarea = byTest(modal, 'ontology-quick-add-fact')[0];
  assert.equal('readonly' in subjInput.attrs && 'disabled' in subjInput.attrs, true);
  assert.equal(factTextarea.value, '현재 v2 테스트 중');

  // Submitting unchanged value -> keeps modal open with Korean editNoChange alert
  click(byTest(modal, 'ontology-quick-add-submit')[0]);
  await settled();
  await settled();
  assert.ok(fakeDoc.getElementById('egd-ontology-quick-add-modal'), 'modal stays open on unchanged submit');
  const errEl = byTest(modal, 'ontology-quick-add-error')[0];
  assert.equal(errEl.hidden, false);
  assert.equal(errEl.textContent, MapV2.ONTOLOGY_AGENCY_TEXT.editNoChange);

  // Submitting edited value -> closes modal, updates card with 내가 확정 + 이전 값 기록!
  inputText(factTextarea, '현재 v2.1 최종 검증 중');
  click(byTest(modal, 'ontology-quick-add-submit')[0]);
  await settled();
  await settled();
  assert.equal(fakeDoc.getElementById('egd-ontology-quick-add-modal'), null, 'modal closes after edit');
  assert.ok(byTest(body, 'ontology-human-entry').some((e) => e.textContent.includes('현재 v2.1 최종 검증 중')));
  assert.ok(byTest(body, 'ontology-loop-prov-history-item').some((h) => h.textContent.includes('현재 v2 테스트 중')), 'old value preserved in 이전 값 기록');

  // 4. Empty-memory onboarding CTA: shown when windowLog=true, hidden when windowLog=false
  customGraph = { schemaVersion: SEED.schemaVersion, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [], membrainLog: [] };
  windowLogFlag = true;
  const emptyOn = await mount();
  const emptyCta = byTest(emptyOn.body, 'ontology-human-empty-add')[0];
  assert.ok(emptyCta, 'true empty state renders [+ 첫 기억 추가] when windowLog is true');
  assert.equal(emptyCta.classList.contains('egd-ontology-human-empty-cta'), true);
  click(emptyCta);
  const addModal = fakeDoc.getElementById('egd-ontology-quick-add-modal');
  assert.ok(addModal && addModal.dataset.mode === 'add', 'clicking empty CTA opens detached Quick-Add modal');
  addModal.remove();

  windowLogFlag = false;
  const emptyOff = await mount();
  assert.equal(byTest(emptyOff.body, 'ontology-human-empty-add').length, 0, 'empty CTA hidden when windowLog is false');
});

// ---- 16. Phase 11: Anti-ERP Studio Craft Calm Header Overflow Menu & Quiet Ghost Topic Actions ----

test('Phase 11 UI: calm header overflow menu (⋯) hides secondary actions until opened, closes on Escape/outside/item click, and keeps ghost topic actions', async (t) => {
  const store = makeStore(t);
  const f1 = store.recordPersonFact({ subjectTitle: '배포 정책', factText: '금요일 배포 금지', timeSlice: 'present' });
  const f2 = store.recordPersonFact({ subjectTitle: '서버 구성', factText: 'RTX 5090', timeSlice: 'present' });
  assert.equal(f1.status, 'recorded');
  assert.equal(f2.status, 'recorded');

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const docRoot = new Element('html');
  const docBody = new Element('body');
  docRoot.appendChild(docBody);
  const fakeDoc = {
    body: docBody,
    documentElement: docRoot,
    activeElement: null,
    getElementById: (id) => docRoot.find((n) => n.attrs?.id === id)[0] || null,
    querySelector: (sel) => (sel.startsWith('#') ? docRoot.find((n) => n.attrs?.id === sel.slice(1))[0] || null : null),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes({ ...store.readGraph(), mapV2: true, windowLog: true });
  };

  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  docBody.appendChild(root);
  const cleanups = [];
  const openedBriefs = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    return n;
  };
  t.after(() => { cleanups.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
      openVisualBrief: (payload) => { openedBriefs.push(payload); return true; },
    },
  });
  zone.spawnOntologyMapCard();
  await settled();

  // 1. At rest: search + quick-add + ⋯ overflow trigger visible, secondary menu hidden
  const moreBtn = byTest(body, 'ontology-human-more')[0];
  const moreMenu = byTest(body, 'ontology-human-more-menu')[0];
  assert.ok(moreBtn && moreMenu);
  assert.equal(moreBtn.attrs['aria-haspopup'], 'menu');
  assert.equal(moreBtn.attrs['aria-expanded'], 'false');
  assert.equal('hidden' in moreMenu.attrs, true, 'overflow menu hidden at rest');
  assert.ok(byTest(moreMenu, 'ontology-human-log-toggle')[0]);
  assert.ok(byTest(moreMenu, 'ontology-human-overview-brief')[0]);
  assert.ok(byTest(moreMenu, 'ontology-human-refresh')[0]);
  assert.ok(byTest(moreMenu, 'ontology-human-debug-toggle')[0]);
  assert.ok(moreMenu.find((n) => n.classList?.contains?.('egd-ontology-human-more-item') && n.attrs?.role === 'menuitem').length >= 4);

  // 2. Subject-level actions carry quiet ghost button class
  assert.equal(byTest(body, 'ontology-human-copy-summary')[0].classList.contains('egd-ontology-human-ghost-btn'), true);
  assert.equal(byTest(body, 'ontology-human-brief-summary')[0].classList.contains('egd-ontology-human-ghost-btn'), true);

  // 3. Open overflow menu -> Escape closes and restores focus to ⋯
  click(moreBtn);
  assert.equal(byTest(body, 'ontology-human-more')[0].attrs['aria-expanded'], 'true');
  assert.equal('hidden' in byTest(body, 'ontology-human-more-menu')[0].attrs, false);
  byTest(body, 'ontology-human-map')[0].dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(byTest(body, 'ontology-human-more')[0].attrs['aria-expanded'], 'false');
  assert.equal('hidden' in byTest(body, 'ontology-human-more-menu')[0].attrs, true);
  assert.equal(fakeDoc.activeElement, byTest(body, 'ontology-human-more')[0]);

  // 4. Open overflow menu -> click outside closes cleanly
  click(byTest(body, 'ontology-human-more')[0]);
  assert.equal('hidden' in byTest(body, 'ontology-human-more-menu')[0].attrs, false);
  byTest(body, 'ontology-human-map')[0].dispatchEvent({ type: 'click', target: byTest(body, 'ontology-human-main')[0] });
  assert.equal('hidden' in byTest(body, 'ontology-human-more-menu')[0].attrs, true);

  // 5. Open overflow menu -> click '전체 브리프' opens brief AND closes menu
  click(byTest(body, 'ontology-human-more')[0]);
  click(byTest(body, 'ontology-human-overview-brief')[0]);
  assert.equal(openedBriefs.length, 1);
  assert.equal('hidden' in byTest(body, 'ontology-human-more-menu')[0].attrs, true);
});

// ---- 17. Phase 13: Diagnostic Map V2 Fit-to-View, Label Truncation/Tooltips, Conflict Emphasis & 0-Fact Topic Polish ----

test('Phase 13 UI: Diagnostic Map V2 [화면 맞춤], long-label tooltips/truncation, conflict emphasis + jump pill, and Human Map 0-fact topic empty CTA', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p13-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  const seeded = JSON.parse(JSON.stringify(SEED));
  const longSubj = '초장문 주제 이름 테스트 · 아주 긴 설명이 포함된 운영 인프라 아키텍처 기준 문서 저장소';
  const longFact = '매우 긴 사실 내용 테스트: '.repeat(10) + '최종 확인 완료';
  seeded.nodes.push(
    { id: 'subj-long-p13', label: longSubj, type: 'world_subject', layer: 'virtual', summary: longSubj },
    { id: 'f-p13-long', type: 'fact', about: 'subj-long-p13', subjectId: 'subj-long-p13', label: '운영', value: longFact, timeSlice: 'present' },
    { id: 'f-p13-c1', type: 'fact', about: 'subj-long-p13', subjectId: 'subj-long-p13', label: '포트', value: 'API 포트 8080', timeSlice: 'present' },
    { id: 'f-p13-c2', type: 'fact', about: 'subj-long-p13', subjectId: 'subj-long-p13', label: '포트', value: 'API 포트 9090', timeSlice: 'present' },
    { id: 'subj-empty-p13', label: '빈 주제 테스트', type: 'world_subject', layer: 'virtual', summary: '빈 주제 테스트' },
  );
  seeded.edges.push(
    { id: 'e-p13-1', source: 'f-p13-long', target: 'subj-long-p13', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'e-p13-2', source: 'f-p13-c1', target: 'subj-long-p13', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'e-p13-3', source: 'f-p13-c2', target: 'subj-long-p13', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'e-p13-conf', source: 'f-p13-c1', target: 'f-p13-c2', relation: 'contradicts', declaredBy: null, kind: 'contradicts' },
  );
  if (seeded.nodeCount !== undefined) seeded.nodeCount = seeded.nodes.length;
  if (seeded.edgeCount !== undefined) seeded.edgeCount = seeded.edges.length;
  store.importGraph(seeded);
  t.after(() => store.close());

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const docRoot = new Element('html');
  const docBody = new Element('body');
  docRoot.appendChild(docBody);
  const fakeDoc = {
    body: docBody,
    documentElement: docRoot,
    activeElement: null,
    getElementById: (id) => docRoot.find((n) => n.attrs?.id === id)[0] || null,
    querySelector: (sel) => (sel.startsWith('#') ? docRoot.find((n) => n.attrs?.id === sel.slice(1))[0] || null : null),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes({ ...store.readGraph(), mapV2: true, windowLog: true });
  };

  let fitCalls = 0;
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  docBody.appendChild(root);
  const cleanups = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    return n;
  };
  t.after(() => { cleanups.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
      fitCardToViewport: () => { fitCalls += 1; },
    },
  });
  zone.spawnOntologyMapCard();
  await settled();

  // 1. Human Map 0-fact topic renders editorial empty prompt + [+ 기억 추가] CTA
  const emptyTopicTab = byTest(body, 'ontology-human-topic').find((b) => b.dataset.subjectId === 'subj-empty-p13');
  assert.ok(emptyTopicTab);
  click(emptyTopicTab);
  const emptyBox = byTest(body, 'ontology-human-topic-empty')[0];
  assert.ok(emptyBox, '0-fact topic renders editorial empty box');
  const emptyAddBtn = byTest(body, 'ontology-human-topic-empty-add')[0];
  assert.ok(emptyAddBtn, '0-fact topic renders [+ 기억 추가] CTA');
  click(emptyAddBtn);
  const addModal = fakeDoc.getElementById('egd-ontology-quick-add-modal');
  assert.ok(addModal && byTest(addModal, 'ontology-quick-add-subject')[0].value === '빈 주제 테스트');
  addModal.remove();

  // 2. Switch to Diagnostic Map V2 -> verify [화면 맞춤], truncation/tooltips, and conflict emphasis + jump pill
  click(byTest(body, 'ontology-human-debug-toggle')[0]);
  const fitBtn = byTest(body, 'ontology-map-v2-fit-view')[0];
  assert.ok(fitBtn && fitBtn.textContent === MapV2.ONTOLOGY_MAP_V2_TEXT.fitView);
  const prevFits = fitCalls;
  click(fitBtn);
  assert.ok(fitCalls > prevFits, '[화면 맞춤] invokes fitCardToViewport');
  assert.equal(byTest(body, 'ontology-map-v2-reset-view').length, 0, 'reset-view stays hidden when unfiltered');

  // Truncated sidebar subject + full title tooltip + conflict badge
  const longSubjBtn = byTest(body, 'ontology-map-v2-subject-item').find((b) => b.dataset.subjectId === 'subj-long-p13');
  assert.ok(longSubjBtn);
  assert.equal(longSubjBtn.attrs.title, longSubj);
  assert.equal(longSubjBtn.classList.contains('egd-ontology-mapv2-has-conflict'), true);
  assert.ok(byTest(longSubjBtn, 'ontology-map-v2-subj-conflict-badge')[0]);

  // Conflict count pill in header jumps straight to conflicting subject & fact
  const confPill = byTest(body, 'ontology-map-v2-count-conflicts')[0];
  assert.ok(confPill, 'header renders conflict jump pill when conflicts exist');
  click(confPill);
  const longFactEl = byTest(body, 'ontology-map-v2-fact').find((b) => b.dataset.factId === 'f-p13-long');
  assert.ok(longFactEl);
  assert.equal(longFactEl.attrs.title, longFact, 'long fact preserves full text in title tooltip');
  assert.ok(longFactEl.textContent.includes('…'), 'long fact label is cleanly truncated');
  const confFactEl = byTest(body, 'ontology-map-v2-fact').find((b) => b.dataset.factId === 'f-p13-c1');
  assert.equal(confFactEl.classList.contains('egd-ontology-mapv2-conflict'), true);
  assert.equal(confFactEl.dataset.conflict, 'true');
  assert.ok(byTest(confFactEl, 'ontology-map-v2-conflict-badge')[0]);

  // Smooth return to Human Map preserves debug-toggle focus contract
  click(byTest(body, 'ontology-human-debug-toggle')[0]);
  assert.ok(byTest(body, 'ontology-human-map')[0]);
});

// ---- 18. Phase 14: Compact 420px Side-Dock Related-Subject Chip Navigation & Studio Craft Brief Upgrade ----

test('Phase 14: compact 420px Side-Dock related-subject chip switches topic out of Provenance/search and shows detail view cleanly', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p14-dock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  const seeded = JSON.parse(JSON.stringify(SEED));
  seeded.nodes.push(
    { id: 'subj-alpha-p14', label: '알파 서비스', type: 'world_subject', layer: 'virtual', summary: '알파 서비스' },
    { id: 'f-alpha-p14', type: 'fact', about: 'subj-alpha-p14', subjectId: 'subj-alpha-p14', label: '알파', value: '포트 7000 사용', timeSlice: 'present', humanDecision: true, decisionOwner: 'person' },
    { id: 'subj-beta-p14', label: '베타 게이트웨이', type: 'world_subject', layer: 'virtual', summary: '베타 게이트웨이' },
    { id: 'f-beta-p14', type: 'fact', about: 'subj-beta-p14', subjectId: 'subj-beta-p14', label: '베타', value: '프록시 타임아웃 30초', timeSlice: 'present', humanDecision: true, decisionOwner: 'person' },
  );
  seeded.edges.push(
    { id: 'e-p14-a', source: 'f-alpha-p14', target: 'subj-alpha-p14', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'e-p14-b', source: 'f-beta-p14', target: 'subj-beta-p14', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'e-p14-link', source: 'subj-alpha-p14', target: 'subj-beta-p14', relation: 'routes_through', declaredBy: null, kind: 'reference' },
  );
  if (seeded.nodeCount !== undefined) seeded.nodeCount = seeded.nodes.length;
  if (seeded.edgeCount !== undefined) seeded.edgeCount = seeded.edges.length;
  store.importGraph(seeded);
  t.after(() => store.close());

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const docRoot = new Element('html');
  const docBody = new Element('body');
  docRoot.appendChild(docBody);
  const fakeDoc = {
    body: docBody,
    documentElement: docRoot,
    activeElement: null,
    getElementById: (id) => docRoot.find((n) => n.attrs?.id === id)[0] || null,
    querySelector: (sel) => (sel.startsWith('#') ? docRoot.find((n) => n.attrs?.id === sel.slice(1))[0] || null : null),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes({ ...store.readGraph(), mapV2: true, windowLog: true });
  };

  let tabScrolled = 0;
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card egd-side-dock-card' });
  root.clientWidth = 420;
  body.clientWidth = 420;
  root.appendChild(body);
  docBody.appendChild(root);
  const cleanups = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    n.scrollIntoView = () => { tabScrolled += 1; };
    return n;
  };
  t.after(() => { cleanups.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, worldLoopOn: () => true, designOn: () => true },
  });
  zone.spawnOntologyMapCard();
  await settled();

  // Filter via search so ONLY '알파 서비스' is in topics, open its fact in compact 420px Provenance
  const searchEl = byTest(body, 'ontology-human-search')[0];
  inputText(searchEl, '알파');
  assert.equal(byTest(body, 'ontology-human-map')[0].dataset.compact, 'true');
  const alphaEntry = byTest(body, 'ontology-human-entry').find((e) => e.dataset.factId === 'f-alpha-p14');
  assert.ok(alphaEntry);
  click(alphaEntry);
  assert.equal(byTest(body, 'ontology-human-main')[0].hidden, true, 'compact Side-Dock hides list while Provenance is open');
  assert.equal(byTest(body, 'ontology-human-provenance')[0].hidden, false);

  // Click '베타 게이트웨이' related chip inside Provenance -> clears blocking search, closes Provenance, shows Beta detail!
  const relChip = byTest(body, 'ontology-human-prov-related')[0]
    ? byTest(byTest(body, 'ontology-human-prov-related')[0], 'ontology-human-related-chip').find((c) => c.dataset.subjectId === 'subj-beta-p14')
    : null;
  assert.ok(relChip, 'Provenance renders related-subject chip for 베타 게이트웨이');
  click(relChip);
  assert.equal(byTest(body, 'ontology-human-map')[0].dataset.subjectId, 'subj-beta-p14');
  assert.equal(byTest(body, 'ontology-human-map')[0].dataset.provenanceOpen, 'false');
  assert.equal(byTest(body, 'ontology-human-main')[0].hidden, false, 'detail view un-hides cleanly after related-subject click');
  assert.equal(byTest(body, 'ontology-human-provenance')[0].hidden, true);
  assert.equal(byTest(body, 'ontology-human-topic-title')[0].textContent, '베타 게이트웨이');
  assert.ok(byTest(body, 'ontology-human-entry').some((e) => e.textContent.includes('프록시 타임아웃 30초')));
  assert.ok(tabScrolled > 0, 'newly activated topic tab scrolls into view in compact 420px Side-Dock');
});

test('Phase 14: buildSubjectVisualBrief & buildOverviewVisualBrief emit Studio Craft metrics/flow/callout/actions/steps[].callout with 0 schema warnings', async () => {
  const BriefSchema = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskBriefSchema.sys.mjs')).href);
  const g = {
    schemaVersion: SEED.schemaVersion,
    nodes: [
      { id: 'subj-a', label: '배포 파이프라인', type: 'world_subject', layer: 'virtual', summary: '배포 파이프라인' },
      { id: 'f-a1', type: 'fact', about: 'subj-a', subjectId: 'subj-a', label: '배포', value: '금요일 배포 금지', timeSlice: 'present', humanDecision: true, decisionOwner: 'person' },
      { id: 'subj-b', label: '모니터링 스택', type: 'world_subject', layer: 'virtual', summary: '모니터링 스택' },
      { id: 'f-b1', type: 'fact', about: 'subj-b', subjectId: 'subj-b', label: '알림', value: 'Slack 알림 채널 연동', timeSlice: 'present', humanDecision: true, decisionOwner: 'person' },
      { id: 'subj-secret', label: '비밀 항목', type: 'world_subject', layer: 'virtual', prohibited: true },
    ],
    edges: [
      { id: 'e1', source: 'f-a1', target: 'subj-a', relation: 'about', kind: 'fact' },
      { id: 'e2', source: 'f-b1', target: 'subj-b', relation: 'about', kind: 'fact' },
      { id: 'e3', source: 'subj-a', target: 'subj-b', relation: 'reports_to', kind: 'reference' },
      { id: 'e4', source: 'subj-a', target: 'subj-secret', relation: 'secret', kind: 'reference' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };

  const subjBrief = MapV2.buildSubjectVisualBrief(g, 'subj-a');
  const ovBrief = MapV2.buildOverviewVisualBrief(g);

  const c1 = BriefSchema.validateVisualBrief(subjBrief);
  const c2 = BriefSchema.validateVisualBrief(ovBrief);
  assert.equal(c1.ok, true, `Subject brief errors: ${(c1.errors || []).join('; ')}`);
  assert.equal((c1.warnings || []).length, 0, `Subject brief warnings: ${(c1.warnings || []).join('; ')}`);
  assert.equal(c2.ok, true, `Overview brief errors: ${(c2.errors || []).join('; ')}`);
  assert.equal((c2.warnings || []).length, 0, `Overview brief warnings: ${(c2.warnings || []).join('; ')}`);

  for (const [label, b] of [['subject', subjBrief], ['overview', ovBrief]]) {
    const types = new Set(b.blocks.map((blk) => blk.type));
    assert.equal(types.has('metrics'), true, `${label} brief includes metrics`);
    assert.equal(types.has('flow'), true, `${label} brief includes flow-relations`);
    assert.equal(types.has('callout'), true, `${label} brief includes editorial callout`);
    assert.equal(types.has('actions'), true, `${label} brief includes actions`);
    assert.ok(b.steps.every((st) => typeof st.callout === 'string' && st.callout.length > 0), `${label} brief steps include callout`);
    assert.equal(JSON.stringify(b).includes('비밀 항목'), false, `${label} brief never leaks prohibited subjects`);
  }
});

// ---- 19. Phase 15: Multi-Value Conflict Candidate Clarity & 1-Click Full Markdown Export in Overflow Menu ----

test('Phase 15: multi-value conflict candidate badges (1/2, 2/2) at 420px & [마크다운 내보내기] full P4/P15-filtered export inside ⋯ menu', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p15-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  const seeded = JSON.parse(JSON.stringify(SEED));
  seeded.nodes.push(
    { id: 'subj-conf-p15', label: '운영 DB', type: 'world_subject', layer: 'virtual', summary: '운영 DB' },
    { id: 'f-p15-1', type: 'fact', about: 'subj-conf-p15', subjectId: 'subj-conf-p15', label: '버전', value: 'PostgreSQL 16 사용', timeSlice: 'present', humanDecision: true, decisionOwner: 'person' },
    { id: 'f-p15-2', type: 'fact', about: 'subj-conf-p15', subjectId: 'subj-conf-p15', label: '버전', value: 'PostgreSQL 17 업그레이드', timeSlice: 'present' },
    { id: 'subj-other-p15', label: '백업 정책', type: 'world_subject', layer: 'virtual', summary: '백업 정책' },
    { id: 'f-p15-3', type: 'fact', about: 'subj-other-p15', subjectId: 'subj-other-p15', label: '백업', value: '매일 새벽 3시 스냅샷', timeSlice: 'present', humanDecision: true, decisionOwner: 'person' },
    { id: 'subj-secret-p15', label: '금지된 항목', type: 'world_subject', layer: 'virtual', prohibited: true },
    { id: 'f-secret-p15', type: 'fact', about: 'subj-secret-p15', subjectId: 'subj-secret-p15', label: '비밀', value: 'NEVER-EXPORT-P15', timeSlice: 'present', prohibited: true },
  );
  seeded.edges.push(
    { id: 'e-p15-1', source: 'f-p15-1', target: 'subj-conf-p15', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'e-p15-2', source: 'f-p15-2', target: 'subj-conf-p15', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'e-p15-3', source: 'f-p15-3', target: 'subj-other-p15', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'e-p15-conf', source: 'f-p15-1', target: 'f-p15-2', relation: 'contradicts', declaredBy: null, kind: 'contradicts' },
  );
  if (seeded.nodeCount !== undefined) seeded.nodeCount = seeded.nodes.length;
  if (seeded.edgeCount !== undefined) seeded.edgeCount = seeded.edges.length;
  store.importGraph(seeded);
  t.after(() => store.close());

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const docRoot = new Element('html');
  const docBody = new Element('body');
  docRoot.appendChild(docBody);
  const fakeDoc = {
    body: docBody,
    documentElement: docRoot,
    activeElement: null,
    getElementById: (id) => docRoot.find((n) => n.attrs?.id === id)[0] || null,
    querySelector: (sel) => (sel.startsWith('#') ? docRoot.find((n) => n.attrs?.id === sel.slice(1))[0] || null : null),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes({ ...store.readGraph(), mapV2: true, windowLog: true });
  };

  const copied = [];
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card egd-side-dock-card' });
  root.clientWidth = 420;
  body.clientWidth = 420;
  root.appendChild(body);
  docBody.appendChild(root);
  const cleanups = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    return n;
  };
  t.after(() => { cleanups.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
      copyText: (txt) => { copied.push(txt); return true; },
    },
  });
  zone.spawnOntologyMapCard();
  await settled();

  // 1. Conflicted topic '운영 DB' auto-ranks first and shows candidate badges 1/2 & 2/2 with zero forms
  assert.equal(byTest(body, 'ontology-human-topic-title')[0].textContent, '운영 DB');
  const candBadges = byTest(body, 'ontology-loop-conflict-candidate').map((b) => b.textContent);
  assert.deepEqual(candBadges, ['충돌 후보 1/2', '충돌 후보 2/2']);
  assert.equal(body.find((n) => ['form', 'textarea', 'select'].includes(n.tag)).length, 0);

  // Open candidate 1 in Provenance -> shows candidate 1/2 pill, peer 2/2 pill, and [이 값으로 확정]
  const entry1 = byTest(body, 'ontology-human-entry').find((e) => e.dataset.factId === 'f-p15-1');
  click(entry1);
  assert.equal(byTest(body, 'ontology-loop-prov-conflict-candidate')[0].textContent, '충돌 후보 1/2');
  assert.equal(byTest(body, 'ontology-loop-prov-peer-candidate')[0].textContent, '충돌 후보 2/2');
  assert.ok(byTest(body, 'ontology-loop-resolve-keep')[0]);

  // 2. [마크다운 내보내기] tucked inside ⋯ overflow menu copies full multi-topic P4/P15-filtered Markdown!
  const moreMenu = byTest(body, 'ontology-human-more-menu')[0];
  assert.equal('hidden' in moreMenu.attrs, true);
  click(byTest(body, 'ontology-human-more')[0]);
  const exportBtn = byTest(body, 'ontology-human-export-md')[0];
  assert.ok(exportBtn && exportBtn.attrs.role === 'menuitem');
  click(exportBtn);
  assert.equal(copied.length, 1);
  assert.match(copied[0], /# 기억 지도 전체 백업/);
  assert.match(copied[0], /## 운영 DB/);
  assert.match(copied[0], /PostgreSQL 16 사용/);
  assert.match(copied[0], /## 백업 정책/);
  assert.match(copied[0], /매일 새벽 3시 스냅샷/);
  assert.equal(copied[0].includes('NEVER-EXPORT-P15'), false, 'never leaks prohibited facts');
  assert.equal(copied[0].includes('금지된 항목'), false, 'never leaks prohibited subjects');
  assert.doesNotMatch(copied[0], /chg-|[0-9a-f]{8}-[0-9a-f]{4}-/i);
  assert.equal('hidden' in byTest(body, 'ontology-human-more-menu')[0].attrs, true, 'overflow menu closes after export');
  assert.equal(byTest(body, 'ontology-human-banner-status')[0].textContent.includes(MapV2.ONTOLOGY_AGENCY_TEXT.exportAllMdDone), true);
});

// ---- 20. Phase 16: 16-Topic Scalability, Wheel Horizontal Scroll & Live Conflict Resolve -> Undo Round-Trip ----

test('Phase 16: 16-topic 420px Side-Dock wheel scroll, search match highlight + auto-scroll, and live conflict resolve -> undo badge sync', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p16-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  const seeded = JSON.parse(JSON.stringify(SEED));
  for (let i = 1; i <= 16; i++) {
    const sid = `subj-p16-${String(i).padStart(2, '0')}`;
    const fid = `f-p16-${String(i).padStart(2, '0')}`;
    seeded.nodes.push(
      { id: sid, label: `프로젝트 주제 ${i}`, type: 'world_subject', layer: 'virtual', summary: `프로젝트 주제 ${i}` },
      { id: fid, type: 'fact', about: sid, subjectId: sid, label: `항목 ${i}`, value: `세부 메모 ${i} 확인`, timeSlice: 'present' },
    );
    seeded.edges.push({ id: `e-p16-${i}`, source: fid, target: sid, relation: 'about', declaredBy: null, kind: 'fact' });
  }
  // Add a conflict pair on topic 16 so it ranks #1 under smart conflict-first sorting
  seeded.nodes.push(
    { id: 'f-p16-16-alt', type: 'fact', about: 'subj-p16-16', subjectId: 'subj-p16-16', label: '항목 16', value: '세부 메모 16 대안 값', timeSlice: 'present' },
  );
  seeded.edges.push(
    { id: 'e-p16-16-alt', source: 'f-p16-16-alt', target: 'subj-p16-16', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'e-p16-16-conf', source: 'f-p16-16', target: 'f-p16-16-alt', relation: 'contradicts', declaredBy: null, kind: 'contradicts' },
  );
  if (seeded.nodeCount !== undefined) seeded.nodeCount = seeded.nodes.length;
  if (seeded.edgeCount !== undefined) seeded.edgeCount = seeded.edges.length;
  store.importGraph(seeded);
  t.after(() => store.close());

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const docRoot = new Element('html');
  const docBody = new Element('body');
  docRoot.appendChild(docBody);
  const fakeDoc = {
    body: docBody,
    documentElement: docRoot,
    activeElement: null,
    getElementById: (id) => docRoot.find((n) => n.attrs?.id === id)[0] || null,
    querySelector: (sel) => (sel.startsWith('#') ? docRoot.find((n) => n.attrs?.id === sel.slice(1))[0] || null : null),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST' && s.endsWith('/conflict/resolve')) return okRes(store.resolveFactConflict(JSON.parse(opts.body)));
    if (opts?.method === 'POST' && s.endsWith('/log/revert')) return okRes(windowLogRevert({ store, changeId: JSON.parse(opts.body).changeId }));
    return okRes({ ...store.readGraph(), mapV2: true, windowLog: true });
  };

  const scrolledTabs = [];
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card egd-side-dock-card' });
  root.clientWidth = 420;
  body.clientWidth = 420;
  root.appendChild(body);
  docBody.appendChild(root);
  const cleanups = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    n.scrollIntoView = () => { if (n.dataset?.subjectId) scrolledTabs.push(n.dataset.subjectId); };
    return n;
  };
  t.after(() => { cleanups.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, worldLoopOn: () => true, designOn: () => true },
  });
  zone.spawnOntologyMapCard();
  await settled();

  // 1. All 16+ topics render cleanly at 420px; wheel pans horizontally when overflowing
  const topicsStrip = byTest(body, 'ontology-human-topics')[0];
  assert.ok(Number(topicsStrip.dataset.count) >= 16);
  topicsStrip.scrollWidth = 1800;
  topicsStrip.clientWidth = 380;
  topicsStrip.scrollLeft = 0;
  let prevented = false;
  topicsStrip.dispatchEvent({ type: 'wheel', deltaY: 140, deltaX: 0, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true, 'wheel prevents vertical scroll when panning topic strip horizontally');
  assert.equal(topicsStrip.scrollLeft, 140);

  // 2. Search marks matched tabs with data-search-match="true" and auto-scrolls matched tab into view
  inputText(byTest(body, 'ontology-human-search')[0], '프로젝트 주제 14');
  const matchedTabs = byTest(body, 'ontology-human-topic');
  assert.equal(matchedTabs.length, 1);
  assert.equal(matchedTabs[0].dataset.subjectId, 'subj-p16-14');
  assert.equal(matchedTabs[0].dataset.searchMatch, 'true');
  assert.equal(scrolledTabs.at(-1), 'subj-p16-14', 'active search-matched topic auto-scrolls into view');

  // Clear search -> back to full 16+ topics with conflict topic 16 ranked first
  inputText(byTest(body, 'ontology-human-search')[0], '');
  assert.ok(byTest(body, 'ontology-human-topic').length >= 16);

  // 3. Live Conflict Filter -> Resolve last conflict -> auto-exits empty conflicts filter & drops badge to 0 -> Undo restores conflict badge!
  const confFilterBtn = byTest(body, 'ontology-human-filter-conflicts')[0];
  assert.ok(confFilterBtn && confFilterBtn.dataset.count === '2');
  click(confFilterBtn);
  assert.equal(byTest(body, 'ontology-human-topic').length, 1);
  assert.equal(byTest(body, 'ontology-human-topic-conflict-badge')[0].textContent, '2');

  const cand1 = byTest(body, 'ontology-human-entry').find((e) => e.dataset.factId === 'f-p16-16');
  click(cand1);
  click(byTest(body, 'ontology-loop-resolve-keep')[0]);
  await settled();
  await settled();
  // Conflict filter auto-cleared because 0 conflicts remain, showing confirmed fact with 내가 확정 badge
  assert.equal(byTest(body, 'ontology-human-topic-conflict-badge').length, 0, 'conflict badge disappears live after resolve');
  assert.equal(byTest(body, 'ontology-human-filter-conflicts').length, 0, 'conflicts filter pill hides when 0 conflicts remain');
  assert.ok(byTest(body, 'ontology-loop-human-protected').length >= 1, 'confirmed winner displays 내가 확정 badge');

  // Undo via ⋯ -> 최근 변경 -> 되돌리기 restores conflict badge & filter pill live!
  click(byTest(body, 'ontology-human-more')[0]);
  click(byTest(body, 'ontology-human-log-toggle')[0]);
  const revertBtn = byTest(body, 'ontology-human-log-revert')[0];
  assert.ok(revertBtn, 'recent change drawer exposes revert button for conflict_resolve');
  click(revertBtn);
  await settled();
  await settled();
  assert.equal(byTest(body, 'ontology-human-topic-conflict-badge')[0].textContent, '2', 'conflict badge restores live after undo');
  assert.equal(byTest(body, 'ontology-human-filter-conflicts')[0].dataset.count, '2');
});

// ---- 21. Phase 17: [최근 변경] Human-Readability Audit & Detached Quick-Add/Edit Modal Ergonomics ----

test('Phase 17: [최근 변경] drawer uses crisp Korean action labels with zero raw chg-/UUIDs and Quick-Add Enter/Escape/409/highlight ergonomics', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p17-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  const seeded = JSON.parse(JSON.stringify(SEED));
  seeded.edges.push({ id: 'self-p17', source: seeded.nodes[0].id, target: seeded.nodes[0].id, relation: 'dup_self', declaredBy: null, kind: 'reference' });
  if (seeded.edgeCount !== undefined) seeded.edgeCount = seeded.edges.length;
  store.importGraph(seeded);
  t.after(() => store.close());

  // Produce real person_record, person_edit, and lint_repair entries
  const rep = store.repairLintFindings();
  assert.equal(rep.status, 'repaired');
  const rec = store.recordPersonFact({ subjectTitle: '배포 규칙', factText: '화요일 배포 우선' });
  assert.equal(rec.status, 'recorded');
  const ed = store.editPersonFact({ factId: rec.factId, newFactText: '수요일 오전 배포' });
  assert.equal(ed.status, 'edited');

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const docRoot = new Element('html');
  const docBody = new Element('body');
  docRoot.appendChild(docBody);
  const fakeDoc = {
    body: docBody,
    documentElement: docRoot,
    activeElement: null,
    getElementById: (id) => docRoot.find((n) => n.attrs?.id === id)[0] || null,
    querySelector: (sel) => (sel.startsWith('#') ? docRoot.find((n) => n.attrs?.id === sel.slice(1))[0] || null : null),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST' && s.endsWith('/fact/record')) {
      const r = store.recordPersonFact(JSON.parse(opts.body));
      if (r?.ok === false && r?.reason === 'duplicate_fact') {
        return { ok: false, status: 409, json: async () => ({ ok: false, code: 'ONTOLOGY_DUPLICATE_FACT', reason: 'duplicate_fact', existingFactId: r.existingFactId }), headers: { get: () => PROFILE } };
      }
      return okRes(r);
    }
    if (opts?.method === 'POST' && s.endsWith('/log/revert')) return okRes(windowLogRevert({ store, changeId: JSON.parse(opts.body).changeId }));
    const g = store.readGraph();
    // Inject an embedded chg-/UUID noise string into the lint_repair reason to prove sanitizer strips it
    const lintLog = g.membrainLog.find((l) => l.changeId === rep.changeId);
    if (lintLog) lintLog.reason = '자동 정리 chg-deadbeef12345678 550e8400-e29b-41d4-a716-446655440000 완료';
    return okRes({ ...g, mapV2: true, windowLog: true });
  };

  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  docBody.appendChild(root);
  const cleanups = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    return n;
  };
  t.after(() => { cleanups.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, worldLoopOn: () => true, designOn: () => true },
  });
  zone.spawnOntologyMapCard();
  await settled();

  // 1. Open [최근 변경] drawer -> verify crisp Korean labels, deduplicated prefix, zero chg-/UUIDs, and 1-click revert
  click(byTest(body, 'ontology-human-more')[0]);
  click(byTest(body, 'ontology-human-log-toggle')[0]);
  const rows = byTest(body, 'ontology-human-log-row');
  assert.ok(rows.length >= 3);
  const allRowText = rows.map((r) => r.textContent).join('\n');
  assert.match(allRowText, /직접 수정/);
  assert.match(allRowText, /기억 추가/);
  assert.match(allRowText, /자동 정리/);
  assert.doesNotMatch(allRowText, /chg-|[0-9a-f]{8}-[0-9a-f]{4}-/i, 'recent changes drawer never exposes raw chg-/UUID IDs');
  assert.equal(allRowText.includes('배포 규칙 · 배포 규칙:'), false, 'no duplicated subject prefix in recent changes');
  assert.ok(byTest(body, 'ontology-human-log-revert')[0], '1-click revert button present on newest entry');

  // 2. Detached Quick-Add Modal ergonomics: Escape restores focus to opener
  const addOpener = byTest(body, 'ontology-human-quick-add')[0];
  click(addOpener);
  let modal = fakeDoc.getElementById('egd-ontology-quick-add-modal');
  assert.ok(modal);
  modal.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(fakeDoc.getElementById('egd-ontology-quick-add-modal'), null);
  assert.equal(fakeDoc.activeElement, addOpener, 'Escape restores focus to opener button');

  // 3. Plain Enter on subject -> jumps to factInput; Shift+Enter does NOT submit; plain Enter submits & catches 409 preserving text; new text Enter saves & highlights!
  click(byTest(body, 'ontology-human-quick-add')[0]);
  modal = fakeDoc.getElementById('egd-ontology-quick-add-modal');
  const subjIn = byTest(modal, 'ontology-quick-add-subject')[0];
  const factIn = byTest(modal, 'ontology-quick-add-fact')[0];
  inputText(subjIn, '배포 규칙');
  subjIn.dispatchEvent({ type: 'keydown', key: 'Enter' });
  assert.equal(fakeDoc.activeElement, factIn, 'Enter on subject with empty fact moves focus to factInput');

  inputText(factIn, '수요일 오전 배포');
  factIn.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: true });
  await settled();
  assert.ok(fakeDoc.getElementById('egd-ontology-quick-add-modal'), 'Shift+Enter does not submit');

  factIn.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await settled();
  await settled();
  assert.ok(fakeDoc.getElementById('egd-ontology-quick-add-modal'), 'modal stays open on 409 duplicate');
  assert.equal(factIn.value, '수요일 오전 배포', 'user text preserved on 409 duplicate');
  assert.equal(byTest(modal, 'ontology-quick-add-error')[0].textContent, MapV2.ONTOLOGY_AGENCY_TEXT.quickAddDuplicate);

  // Submit new topic + fact via Enter -> closes modal, immediately selects target topic & highlights new fact!
  inputText(subjIn, '신규 런칭');
  inputText(factIn, '금요일 18시 오픈');
  factIn.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await settled();
  await settled();
  assert.equal(fakeDoc.getElementById('egd-ontology-quick-add-modal'), null, 'modal closes after Enter submit');
  assert.equal(byTest(body, 'ontology-human-topic-title')[0].textContent, '신규 런칭');
  const savedEntry = byTest(body, 'ontology-human-entry').find((e) => e.textContent.includes('금요일 18시 오픈'));
  assert.ok(savedEntry && savedEntry.dataset.worldLoopHighlight === 'true', 'saved fact is immediately selected and highlighted');
});

// ---- 22. Phase 18: Direct-Origin Provenance Polish + 25-Topic / 120-Fact Scale & Latency Stress Benchmark ----

test('Phase 18: direct record/edit Provenance shows warm Korean labels & 25-topic/120-fact/6-conflict/40-change stress benchmark stays sub-15ms', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p18-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  store.importGraph(JSON.parse(JSON.stringify(SEED)));
  t.after(() => store.close());

  // 1. Direct record & direct edit Provenance labels (never blank, never raw 'manual'/'user_direct'/'대화 기록')
  const rec = store.recordPersonFact({ subjectTitle: '릴리스 정책', factText: '주간 배포는 수요일 14시' });
  assert.equal(rec.status, 'recorded');
  const wlRec = MapV2.buildOntologyWorldLoopModel(store.readGraph(), { subjectId: rec.subjectId });
  const recItem = wlRec.itemsByKey.get(`fact:${rec.factId}`);
  assert.ok(recItem.provenance.originLine.includes('직접 기록한 기억'), `expected 직접 기록한 기억, got ${recItem.provenance.originLine}`);
  assert.equal(recItem.provenance.roomLabel, '직접 기록한 기억');
  assert.doesNotMatch(recItem.provenance.originLine, /manual|user_direct|ontology-person-record/i);

  const ed = store.editPersonFact({ factId: rec.factId, newFactText: '주간 배포는 목요일 11시' });
  assert.equal(ed.status, 'edited');
  const wlEd = MapV2.buildOntologyWorldLoopModel(store.readGraph(), { subjectId: rec.subjectId });
  const edItem = wlEd.itemsByKey.get(`fact:${ed.factId}`);
  assert.ok(edItem.provenance.originLine.includes('직접 수정한 기억'), `expected 직접 수정한 기억, got ${edItem.provenance.originLine}`);
  assert.equal(edItem.provenance.roomLabel, '직접 수정한 기억');
  assert.doesNotMatch(edItem.provenance.originLine, /manual|user_direct|ontology-person-edit/i);

  // 2. Build 25-topic / 120-fact / 6-conflict / 40-recent-change stress store (+ prohibited item)
  const stressDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p18-stress-'));
  t.after(() => fs.rmSync(stressDir, { recursive: true, force: true }));
  const stressStore = openOntologyStore({ dbPath: path.join(stressDir, 'ontology.sqlite') });
  t.after(() => stressStore.close());
  const g = { schemaVersion: SEED.schemaVersion, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [], membrainLog: [], prohibitions: [] };
  const slices = ['past', 'present', 'future'];
  let factCounter = 0;
  for (let s = 1; s <= 25; s++) {
    const sid = `stress-subj-${String(s).padStart(2, '0')}`;
    g.nodes.push({ id: sid, label: `운영 도메인 ${s}`, type: 'world_subject', layer: 'virtual', summary: `운영 도메인 ${s}` });
    const count = s <= 20 ? 5 : 4; // 20*5 + 5*4 = 120 facts
    for (let f = 1; f <= count; f++) {
      factCounter += 1;
      const fid = `stress-fact-${String(factCounter).padStart(3, '0')}`;
      g.nodes.push({
        id: fid,
        label: `속성 ${f}`,
        type: 'fact',
        layer: 'virtual',
        about: sid,
        subjectId: sid,
        timeSlice: slices[f % 3],
        value: `도메인 ${s} 기준 설정 값 ${f} 확인 완료`,
        summary: `도메인 ${s} 기준 설정 값 ${f} 확인 완료`,
        ...(f === 1 ? { humanDecision: true, decisionOwner: 'person' } : {}),
      });
      g.edges.push({ id: `${fid}:about:${sid}`, source: fid, target: sid, relation: 'about', declaredBy: null, kind: 'fact' });
    }
  }
  assert.equal(factCounter, 120);
  // 6 active conflicts across subjects 1..6 (pair fact #1 vs fact #2 on each)
  for (let c = 1; c <= 6; c++) {
    const baseIdx = (c - 1) * 5;
    const f1 = `stress-fact-${String(baseIdx + 1).padStart(3, '0')}`;
    const f2 = `stress-fact-${String(baseIdx + 2).padStart(3, '0')}`;
    g.edges.push({ id: `${f1}:contradicts:${f2}`, source: f1, target: f2, relation: 'contradicts', declaredBy: null, kind: 'contradicts' });
  }
  // Multi-hop superseded chain on subject 7 (fact 33 -> superseded by 32 -> superseded by 31)
  g.nodes.find((n) => n.id === 'stress-fact-033').supersededBy = 'stress-fact-032';
  g.nodes.find((n) => n.id === 'stress-fact-032').supersededBy = 'stress-fact-031';
  // 40 recent changes in membrainLog
  for (let l = 1; l <= 40; l++) {
    const targetFact = `stress-fact-${String(l).padStart(3, '0')}`;
    const targetSubj = `stress-subj-${String(Math.ceil(l / 5)).padStart(2, '0')}`;
    g.membrainLog.push({
      changeId: `chg-stress-${String(l).padStart(4, '0')}`,
      at: new Date(Date.now() - (41 - l) * 60000).toISOString(),
      kind: l % 2 === 0 ? 'person_record' : 'fact_note',
      subjectId: targetSubj,
      aboutConceptId: targetSubj,
      about: `운영 도메인 ${Math.ceil(l / 5)}: 항목 ${l}`,
      provenance: { source: l % 2 === 0 ? 'ontology-person-record' : 'membrain-auto', confirmedByPerson: l % 2 === 0 },
      added: [{ collection: 'nodes', key: targetFact }],
      changes: [],
    });
  }
  // Add a prohibited secret node to confirm 0 leaks under stress
  g.nodes.push(
    { id: 'stress-secret-subj', label: '비공개 기밀', type: 'world_subject', layer: 'virtual', prohibited: true },
    { id: 'stress-secret-fact', label: '기밀', type: 'fact', about: 'stress-secret-subj', subjectId: 'stress-secret-subj', value: 'STRESS-SECRET-ZERO-LEAK', timeSlice: 'present', prohibited: true },
  );
  stressStore.importGraph(g);
  const stressGraph = stressStore.readGraph();

  // Warm up JIT once before measuring
  MapV2.buildOntologyWorldLoopModel(stressGraph);
  MapV2.buildOntologyWorldLoopModel(stressGraph, { query: '도메인 14 기준 설정' });
  MapV2.formatAllMemoriesMarkdown(stressGraph);

  const tModel0 = performance.now();
  const wlStress = MapV2.buildOntologyWorldLoopModel(stressGraph);
  const modelMs = performance.now() - tModel0;
  assert.equal(wlStress.topics.length, 25);
  assert.equal(wlStress.totalConflictCount, 12, '6 conflict pairs = 12 conflicting facts');
  assert.ok(modelMs < 15, `buildOntologyWorldLoopModel on 25 topics/120 facts must be < 15ms (got ${modelMs.toFixed(2)}ms)`);

  const tSearch0 = performance.now();
  const wlSearch = MapV2.buildOntologyWorldLoopModel(stressGraph, { query: '도메인14기준설정' });
  const searchMs = performance.now() - tSearch0;
  assert.equal(wlSearch.topics.length, 1);
  assert.equal(wlSearch.topics[0].id, 'stress-subj-14');
  assert.ok(searchMs < 5, `space-insensitive Korean search must stay < 5ms (got ${searchMs.toFixed(2)}ms)`);

  const tMd0 = performance.now();
  const allMd = MapV2.formatAllMemoriesMarkdown(stressGraph);
  const mdMs = performance.now() - tMd0;
  assert.ok(mdMs < 10, `formatAllMemoriesMarkdown on 25 topics/120 facts must be < 10ms (got ${mdMs.toFixed(2)}ms)`);
  assert.equal(allMd.includes('STRESS-SECRET-ZERO-LEAK'), false, 'zero P4/P15 leaks in stress Markdown export');
  assert.equal(allMd.includes('비공개 기밀'), false);
  assert.match(allMd, /총 25개 주제/);

  // 3. Deterministic conflict resolve -> undo -> multi-hop restore -> undo round-trip on the 120-fact store
  const preResolveNodes = JSON.stringify(stressStore.readGraph().nodes);
  const resolved = stressStore.resolveFactConflict({ keepFactId: 'stress-fact-001', supersedeFactIds: ['stress-fact-002'] });
  assert.equal(resolved.status, 'resolved');
  assert.equal(MapV2.buildOntologyWorldLoopModel(stressStore.readGraph()).totalConflictCount, 10);
  assert.equal(windowLogRevert({ store: stressStore, changeId: resolved.changeId }).status, 'reverted');
  assert.equal(JSON.stringify(stressStore.readGraph().nodes), preResolveNodes, 'resolve -> undo byte-exact');

  const preRestoreNodes = JSON.stringify(stressStore.readGraph().nodes);
  const restored = stressStore.resolveFactConflict({ keepFactId: 'stress-fact-033' });
  assert.equal(restored.status, 'resolved');
  const afterRestore = stressStore.readGraph();
  assert.equal(afterRestore.nodes.find((n) => n.id === 'stress-fact-033').supersededBy, null);
  assert.equal(afterRestore.nodes.find((n) => n.id === 'stress-fact-031').supersededBy, 'stress-fact-033');
  assert.equal(windowLogRevert({ store: stressStore, changeId: restored.changeId }).status, 'reverted');
  assert.equal(JSON.stringify(stressStore.readGraph().nodes), preRestoreNodes, 'multi-hop restore -> undo byte-exact');
});

// ---- 23. Phase 19: XSS-Safe Space-Insensitive Korean Search Match Highlighting (<mark class="egd-ontology-search-hit">) ----

test('Phase 19: splitTextBySearchQuery & Human Map UI render XSS-safe <mark class="egd-ontology-search-hit"> for space-insensitive Korean queries', async (t) => {
  // 1. Pure segmenter unit checks
  assert.deepEqual(MapV2.splitTextBySearchQuery('회사 서버 매일 백업', ''), [{ text: '회사 서버 매일 백업', match: false }]);
  assert.deepEqual(MapV2.splitTextBySearchQuery('회사 서버 매일 백업', '회사서버'), [
    { text: '회사 서버', match: true },
    { text: ' 매일 백업', match: false },
  ]);
  assert.deepEqual(MapV2.splitTextBySearchQuery('새벽3시에 자동 실행', '새벽 3시'), [
    { text: '새벽3시', match: true },
    { text: '에 자동 실행', match: false },
  ]);
  const nfkcSegs = MapV2.splitTextBySearchQuery('ＡＢＣ 서버 도메인 14 기준 설정', 'abc 도메인14기준');
  assert.equal(nfkcSegs.map((s) => s.text).join(''), 'ＡＢＣ 서버 도메인 14 기준 설정');
  assert.deepEqual(nfkcSegs.filter((s) => s.match).map((s) => s.text), ['ＡＢＣ', '도메인 14 기준']);

  const xssText = '<img src=x onerror=alert(1)> <script>evil()</script> 회사 서버 배포';
  const xssSegs = MapV2.splitTextBySearchQuery(xssText, 'onerror 회사서버');
  assert.equal(xssSegs.map((s) => s.text).join(''), xssText, 'exact reconstruction invariant');
  assert.deepEqual(xssSegs.filter((s) => s.match).map((s) => s.text), ['onerror', '회사 서버']);

  // 2. Full Human Map UI rendering test with adversarial XSS fact + space-insensitive Korean search
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-onto-p19-hl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  store.importGraph(JSON.parse(JSON.stringify(SEED)));
  t.after(() => store.close());

  const rec1 = store.recordPersonFact({ subjectTitle: '회사 서버', factText: '매일 새벽 3시에 자동 백업 실행' });
  assert.equal(rec1.status, 'recorded');
  const rec2 = store.recordPersonFact({ subjectTitle: '회사 서버', factText: '<img src=x onerror=alert(1)> <script>evil()</script> 보안 필터 확인' });
  assert.equal(rec2.status, 'recorded');

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes({ ...store.readGraph(), mapV2: true, windowLog: true, worldLoop: true });
  };
  const fakeDoc = {
    activeElement: null,
    documentElement: new Element('html'),
    body: new Element('body'),
    addEventListener() {},
    removeEventListener() {},
    getElementById() { return null; },
  };
  globalThis.document = fakeDoc;

  const identity = new Element('div');
  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => new Element(tag, props, c);
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, worldLoopOn: () => true, designOn: () => true },
  });

  zone.spawnOntologyMapCard();
  await settled();
  await settled();

  // Baseline: empty search -> 0 <mark> elements
  assert.equal(body.find((n) => n.tag === 'mark').length, 0, 'no <mark> when search query is empty');

  // Space-insensitive Korean query '회사서버' -> highlights '회사 서버' inside topic tab/title
  const search = byTest(body, 'ontology-human-search')[0];
  assert.ok(search);
  inputText(search, '회사서버');
  const marksSpace = body.find((n) => n.tag === 'mark' && n.classList.contains('egd-ontology-search-hit'));
  assert.ok(marksSpace.length >= 2, `expected >= 2 <mark class="egd-ontology-search-hit"> hits for 회사서버, got ${marksSpace.length}`);
  assert.ok(marksSpace.every((m) => m.textContent === '회사 서버'), 'space-insensitive hit preserves original spacing');

  // Space-insensitive Korean query inside fact body: '새벽3시' -> highlights '새벽 3시'
  inputText(byTest(body, 'ontology-human-search')[0], '새벽3시');
  const marksFact = body.find((n) => n.tag === 'mark' && n.classList.contains('egd-ontology-search-hit'));
  assert.ok(marksFact.length >= 1, 'expected <mark> inside matched fact');
  assert.equal(marksFact[0].textContent, '새벽 3시');

  // XSS inertness: query 'onerror' matches literal text inside <img ...> without creating <img> or <script> nodes!
  inputText(byTest(body, 'ontology-human-search')[0], 'onerror');
  const marksXss = body.find((n) => n.tag === 'mark' && n.classList.contains('egd-ontology-search-hit'));
  assert.ok(marksXss.length >= 1, 'expected <mark> for onerror');
  assert.equal(marksXss[0].textContent, 'onerror');
  assert.equal(body.find((n) => n.tag === 'img' || n.tag === 'script').length, 0, 'XSS payload must stay pure text (zero <img>/<script> nodes)');
  const xssEntry = byTest(body, 'ontology-human-entry').find((e) => e.textContent.includes('onerror=alert(1)'));
  assert.ok(xssEntry && xssEntry.textContent.includes('<img src=x onerror=alert(1)>'), 'literal payload text preserved safely');

  // Clearing search removes all <mark> elements cleanly
  inputText(byTest(body, 'ontology-human-search')[0], '');
  assert.equal(body.find((n) => n.tag === 'mark').length, 0, 'clearing search removes all <mark> nodes');

  // Static invariant: EGDeskSurfaceOntology.mjs must never use innerHTML for search highlighting
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay', 'resources', 'surface', 'EGDeskSurfaceOntology.mjs'), 'utf8');
  assert.equal(/innerHTML/.test(surfaceSrc), false, 'EGDeskSurfaceOntology.mjs must contain zero innerHTML');
});

// ---- 24. Phase 20: Instant Inline [방금 작업 되돌리기] Undo CTA inside .egd-ontology-human-banner ----

test('Phase 20 E2E: .egd-ontology-human-banner surfaces instant [방금 작업 되돌리기] for conflict/add/edit/lint and omits it for non-reversible forbid', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onto-p20-banner-undo-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  const seed = JSON.parse(JSON.stringify(SEED));
  // Add a conflicting pair + a mechanical self_relation lint finding
  seed.nodes.push(
    { id: 'p20-subj', label: '배포 일정', type: 'world_subject', layer: 'virtual', summary: '배포 일정' },
    { id: 'p20-f1', label: '배포 일정', type: 'fact', layer: 'virtual', about: 'p20-subj', subjectId: 'p20-subj', timeSlice: 'present', value: '화요일 오전 10시 배포', summary: '화요일 오전 10시 배포' },
    { id: 'p20-f2', label: '배포 일정', type: 'fact', layer: 'virtual', about: 'p20-subj', subjectId: 'p20-subj', timeSlice: 'present', value: '수요일 오후 3시 배포', summary: '수요일 오후 3시 배포' },
  );
  seed.edges.push(
    { id: 'p20-f1:about:p20-subj', source: 'p20-f1', target: 'p20-subj', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'p20-f2:about:p20-subj', source: 'p20-f2', target: 'p20-subj', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'p20-f1:contradicts:p20-f2', source: 'p20-f1', target: 'p20-f2', relation: 'contradicts', declaredBy: null, kind: 'contradicts' },
    { id: 'p20-self-lint', source: 'p20-subj', target: 'p20-subj', relation: 'refers_to', declaredBy: null, kind: 'reference' },
  );
  if (seed.nodeCount !== undefined) seed.nodeCount = seed.nodes.length;
  if (seed.edgeCount !== undefined) seed.edgeCount = seed.edges.length;
  store.importGraph(seed);
  t.after(() => store.close());

  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const posted = [];
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST') {
      const payload = JSON.parse(opts.body || '{}');
      posted.push({ url: s, payload });
      if (s.endsWith('/conflict/resolve')) return okRes(store.resolveFactConflict(payload));
      if (s.endsWith('/fact/record')) return okRes(store.recordPersonFact(payload));
      if (s.endsWith('/fact/edit')) return okRes(store.editPersonFact(payload));
      if (s.endsWith('/fact/forbid')) return okRes({ status: 'forbidden', ...store.applyMemoryForbid(payload) });
      if (s.endsWith('/lint/repair')) return okRes(store.repairLintFindings(payload));
      if (s.endsWith('/log/revert')) return okRes(windowLogRevert({ store, changeId: payload.changeId }));
    }
    const g = store.readGraph();
    return okRes({ ...g, mapV2: true, windowLog: true, worldLoop: true, lint: lintOntologyGraph(g).findings });
  };
  const docEl = new Element('html');
  const docBody = new Element('body');
  docEl.appendChild(docBody);
  const fakeDoc = {
    activeElement: null,
    documentElement: docEl,
    body: docBody,
    addEventListener() {},
    removeEventListener() {},
    getElementById(id) { return docEl.find((n) => n.attrs?.id === id)[0] || null; },
    querySelector(sel) { return sel.startsWith('#') ? this.getElementById(sel.slice(1)) : null; },
  };
  globalThis.document = fakeDoc;

  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  docBody.appendChild(root);
  const cleanups = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    return n;
  };
  t.after(() => { cleanups.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, worldLoopOn: () => true, designOn: () => true },
  });

  zone.spawnOntologyMapCard();
  await settled();
  await settled();

  // 1. Conflict confirm -> instant banner [방금 작업 되돌리기] -> 1-click undo restores conflict byte-for-byte
  const beforeConflictNodes = JSON.stringify(store.readGraph().nodes);
  const f1Entry = byTest(body, 'ontology-human-entry').find((e) => e.dataset.factId === 'p20-f1');
  assert.ok(f1Entry);
  click(f1Entry);
  click(byTest(body, 'ontology-loop-resolve-keep')[0]);
  await settled();
  await settled();
  let banner = byTest(body, 'ontology-human-banner-status')[0];
  assert.ok(banner && banner.classList.contains('egd-ontology-human-banner'));
  assert.equal(banner.dataset.reversible, 'true');
  let bannerUndo = byTest(banner, 'ontology-human-banner-undo')[0];
  assert.ok(bannerUndo, 'inline banner undo button must appear after conflict confirm');
  assert.equal(bannerUndo.textContent, '방금 작업 되돌리기');
  assert.equal(byTest(body, 'ontology-human-topic-conflict-badge').length, 0);

  click(bannerUndo);
  await settled();
  await settled();
  assert.equal(JSON.stringify(store.readGraph().nodes), beforeConflictNodes, 'banner undo restores conflict nodes byte-for-byte');
  assert.equal(byTest(body, 'ontology-human-topic-conflict-badge').length, 1, 'conflict badge restored after 1-click banner undo');
  banner = byTest(body, 'ontology-human-banner-status')[0];
  assert.match(banner.textContent, /되돌렸습니다/);
  assert.equal(byTest(banner, 'ontology-human-banner-undo').length, 0, 'banner undo hidden after undo completes');

  // 2. Quick-Add -> instant banner [방금 작업 되돌리기] -> 1-click undo removes added fact
  const beforeAddNodes = JSON.stringify(store.readGraph().nodes);
  click(byTest(body, 'ontology-human-quick-add')[0]);
  let modal = fakeDoc.getElementById('egd-ontology-quick-add-modal');
  assert.ok(modal);
  inputText(byTest(modal, 'ontology-quick-add-fact')[0], '금요일 오후 코드 프리징');
  click(byTest(modal, 'ontology-quick-add-submit')[0]);
  await settled();
  await settled();
  banner = byTest(body, 'ontology-human-banner-status')[0];
  bannerUndo = byTest(banner, 'ontology-human-banner-undo')[0];
  assert.ok(bannerUndo, 'inline banner undo button must appear after quick-add');
  click(bannerUndo);
  await settled();
  await settled();
  assert.equal(JSON.stringify(store.readGraph().nodes), beforeAddNodes, 'banner undo reverts quick-add cleanly');

  // 3. Direct Edit -> instant banner [방금 작업 되돌리기] -> 1-click undo restores original fact
  const beforeEditNodes = JSON.stringify(store.readGraph().nodes);
  click(byTest(body, 'ontology-human-entry').find((e) => e.dataset.factId === 'p20-f2'));
  click(byTest(body, 'ontology-loop-edit-fact')[0]);
  modal = fakeDoc.getElementById('egd-ontology-quick-add-modal');
  assert.ok(modal);
  inputText(byTest(modal, 'ontology-quick-add-fact')[0], '목요일 오후 4시 배포');
  click(byTest(modal, 'ontology-quick-add-submit')[0]);
  await settled();
  await settled();
  banner = byTest(body, 'ontology-human-banner-status')[0];
  bannerUndo = byTest(banner, 'ontology-human-banner-undo')[0];
  assert.ok(bannerUndo, 'inline banner undo button must appear after direct edit');
  click(bannerUndo);
  await settled();
  await settled();
  assert.equal(JSON.stringify(store.readGraph().nodes), beforeEditNodes, 'banner undo reverts direct edit cleanly');

  // 4. Lint repair in Map V2 -> back to Human Map -> instant banner [방금 작업 되돌리기] -> 1-click undo restores lint edge
  click(byTest(body, 'ontology-human-more')[0]);
  click(byTest(body, 'ontology-human-debug-toggle')[0]);
  const repairBtn = byTest(body, 'ontology-map-v2-lint-repair')[0];
  assert.ok(repairBtn);
  click(repairBtn);
  await settled();
  await settled();
  assert.equal(lintOntologyGraph(store.readGraph()).findings.some((f) => f.kind === 'self_relation'), false);
  click(byTest(body, 'ontology-human-debug-toggle')[0]);
  banner = byTest(body, 'ontology-human-banner-status')[0];
  bannerUndo = byTest(banner, 'ontology-human-banner-undo')[0];
  assert.ok(bannerUndo, 'inline banner undo button must appear after returning from lint repair');
  click(bannerUndo);
  await settled();
  await settled();
  assert.equal(lintOntologyGraph(store.readGraph()).findings.some((f) => f.kind === 'self_relation'), true, 'banner undo restores repaired lint edge');

  // 5. Non-reversible P4/P15 forbid -> banner shows confirmation with ZERO undo button
  click(byTest(body, 'ontology-human-entry').find((e) => e.dataset.factId === 'p20-f2'));
  click(byTest(body, 'ontology-loop-forbid-direct')[0]);
  click(byTest(body, 'ontology-loop-forbid-direct-confirm')[0]);
  await settled();
  await settled();
  banner = byTest(body, 'ontology-human-banner-status')[0];
  assert.match(banner.textContent, /기억에서 지웠습니다/);
  assert.equal(byTest(banner, 'ontology-human-banner-undo').length, 0, 'non-reversible P4/P15 forbid must never show undo button');

  // 6. Contract invariants: zero inline forms & exact 18 keys on ONTOLOGY_WORLD_LOOP_COPY
  assert.equal(body.find((n) => ['form', 'textarea', 'select'].includes(n.tag)).length, 0);
  assert.equal(Object.keys(MapV2.ONTOLOGY_WORLD_LOOP_COPY).length, 18);
});

// ---- 25. Phase 21: Provenance Single-Fact 1-Click [복사] & 3-Way Conflict (1/3, 2/3, 3/3) -> Resolve -> Instant Banner Undo ----

test('Phase 21 E2E: Provenance [복사] pill copies single fact cleanly & 3-way conflict (1/3, 2/3, 3/3) resolves and reverts byte-for-byte via instant banner undo', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onto-p21-copy-3way-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  const seed = JSON.parse(JSON.stringify(SEED));
  // 3-way star conflict (p21-f1 <-> p21-f2, p21-f1 <-> p21-f3) PLUS a separate triangle check below
  seed.nodes.push(
    { id: 'p21-subj', label: '클러스터 지역', type: 'world_subject', layer: 'virtual', summary: '클러스터 지역' },
    { id: 'p21-f1', label: '클러스터 지역', type: 'fact', layer: 'virtual', about: 'p21-subj', subjectId: 'p21-subj', timeSlice: 'present', value: '서울 리전 사용', summary: '서울 리전 사용' },
    { id: 'p21-f2', label: '클러스터 지역', type: 'fact', layer: 'virtual', about: 'p21-subj', subjectId: 'p21-subj', timeSlice: 'present', value: '도쿄 리전 사용', summary: '도쿄 리전 사용' },
    { id: 'p21-f3', label: '클러스터 지역', type: 'fact', layer: 'virtual', about: 'p21-subj', subjectId: 'p21-subj', timeSlice: 'present', value: '싱가포르 리전 사용', summary: '싱가포르 리전 사용' },
  );
  seed.edges.push(
    { id: 'p21-f1:about:p21-subj', source: 'p21-f1', target: 'p21-subj', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'p21-f2:about:p21-subj', source: 'p21-f2', target: 'p21-subj', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'p21-f3:about:p21-subj', source: 'p21-f3', target: 'p21-subj', relation: 'about', declaredBy: null, kind: 'fact' },
    { id: 'p21-f1:contradicts:p21-f2', source: 'p21-f1', target: 'p21-f2', relation: 'contradicts', declaredBy: null, kind: 'contradicts' },
    { id: 'p21-f1:contradicts:p21-f3', source: 'p21-f1', target: 'p21-f3', relation: 'contradicts', declaredBy: null, kind: 'contradicts' },
  );
  if (seed.nodeCount !== undefined) seed.nodeCount = seed.nodes.length;
  if (seed.edgeCount !== undefined) seed.edgeCount = seed.edges.length;
  store.importGraph(seed);
  t.after(() => store.close());

  const copied = [];
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    if (opts?.method === 'POST') {
      const payload = JSON.parse(opts.body || '{}');
      if (s.endsWith('/conflict/resolve')) return okRes(store.resolveFactConflict(payload));
      if (s.endsWith('/log/revert')) return okRes(windowLogRevert({ store, changeId: payload.changeId }));
    }
    return okRes({ ...store.readGraph(), mapV2: true, windowLog: true, worldLoop: true });
  };
  const docEl = new Element('html');
  const docBody = new Element('body');
  docEl.appendChild(docBody);
  const fakeDoc = {
    activeElement: null,
    documentElement: docEl,
    body: docBody,
    addEventListener() {},
    removeEventListener() {},
    getElementById(id) { return docEl.find((n) => n.attrs?.id === id)[0] || null; },
    querySelector(sel) { return sel.startsWith('#') ? this.getElementById(sel.slice(1)) : null; },
  };
  globalThis.document = fakeDoc;

  const body = new Element('div');
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  docBody.appendChild(root);
  const cleanups = [];
  const desk = { root, slots: { identity: new Element('div'), content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const n = new Element(tag, props, c);
    n.focus = () => { fakeDoc.activeElement = n; n.focused = true; };
    return n;
  };
  t.after(() => { cleanups.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
      copyText: (txt) => { copied.push(txt); return true; },
    },
  });

  zone.spawnOntologyMapCard();
  await settled();
  await settled();

  // 1. All 3 candidates in star 3-way conflict show exact 1/3, 2/3, 3/3 badges!
  const badges = byTest(body, 'ontology-loop-conflict-candidate').map((n) => n.textContent);
  assert.deepEqual(badges, ['충돌 후보 1/3', '충돌 후보 2/3', '충돌 후보 3/3']);

  // 2. Select candidate 2/3 (p21-f2) -> Provenance renders [복사] pill & both other peers (1/3, 3/3)
  click(byTest(body, 'ontology-human-entry').find((e) => e.dataset.factId === 'p21-f2'));
  const provPeers = byTest(body, 'ontology-loop-prov-conflict');
  assert.equal(provPeers.length, 2, '3-way conflict candidate 2/3 sees both other peers (1/3 & 3/3)');
  const copyBtn = byTest(body, 'ontology-human-prov-copy')[0];
  assert.ok(copyBtn, 'Provenance single-fact [복사] pill must render');
  assert.equal(copyBtn.textContent, '복사');
  assert.equal(copyBtn.dataset.copied, 'false');

  // Click [복사] -> copies clean text, updates pill to 복사됨, shows status "기억을 복사했습니다.", keeps focus on copy pill
  click(copyBtn);
  assert.equal(copied.length, 1);
  assert.match(copied[0], /클러스터 지역/);
  assert.match(copied[0], /도쿄 리전 사용/);
  assert.doesNotMatch(copied[0], /chg-|[0-9a-f]{8}-[0-9a-f]{4}-/i);
  const copyBtnAfter = byTest(body, 'ontology-human-prov-copy')[0];
  assert.equal(copyBtnAfter.textContent, '복사됨');
  assert.equal(copyBtnAfter.dataset.copied, 'true');
  assert.equal(fakeDoc.activeElement, copyBtnAfter, 'focus preserved on Provenance [복사] pill');
  assert.equal(byTest(body, 'ontology-human-banner-status').length, 1, 'copy renders exactly one banner status element');
  assert.match(byTest(body, 'ontology-human-banner-status')[0].textContent, /기억을 복사했습니다/);
  assert.equal(byTest(body, 'ontology-human-action-status').length, 0, 'copy must NOT render a duplicate bottom action-status banner');
  assert.equal(byTest(body, 'ontology-human-banner-undo').length, 0, 'non-mutating copy shows no undo button');

  // 3. Confirm candidate 2/3 -> supersedes BOTH p21-f1 & p21-f3, removes all contradicts edges -> instant banner undo restores byte-exact!
  const beforeNodes = JSON.stringify(store.readGraph().nodes);
  const beforeEdges = JSON.stringify(store.readGraph().edges);
  click(byTest(body, 'ontology-loop-resolve-keep')[0]);
  await settled();
  await settled();
  const afterResolve = store.readGraph();
  assert.equal(afterResolve.nodes.find((n) => n.id === 'p21-f1').supersededBy, 'p21-f2');
  assert.equal(afterResolve.nodes.find((n) => n.id === 'p21-f3').supersededBy, 'p21-f2');
  assert.equal(afterResolve.edges.filter((e) => e.relation === 'contradicts').length, 0, 'all contradicts edges cleaned');
  assert.equal(byTest(body, 'ontology-human-topic-conflict-badge').length, 0);

  const bannerUndo = byTest(body, 'ontology-human-banner-undo')[0];
  assert.ok(bannerUndo, 'instant banner [방금 작업 되돌리기] appears after 3-way conflict confirm');
  click(bannerUndo);
  await settled();
  await settled();
  assert.equal(JSON.stringify(store.readGraph().nodes), beforeNodes, '3-way resolve -> banner undo restores nodes byte-for-byte');
  assert.equal(JSON.stringify(store.readGraph().edges), beforeEdges, '3-way resolve -> banner undo restores edges byte-for-byte');
  assert.deepEqual(byTest(body, 'ontology-loop-conflict-candidate').map((n) => n.textContent), ['충돌 후보 1/3', '충돌 후보 2/3', '충돌 후보 3/3']);

  // 4. Triangle 3-way conflict (f1<->f2, f2<->f3, f1<->f3) store-level check: removes ALL 3 edges (including peer-to-peer f2<->f3) & reverts cleanly
  const triDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onto-p21-tri-'));
  t.after(() => fs.rmSync(triDir, { recursive: true, force: true }));
  const triStore = openOntologyStore({ dbPath: path.join(triDir, 'ontology.sqlite') });
  t.after(() => triStore.close());
  const triSeed = JSON.parse(JSON.stringify(seed));
  triSeed.edges.push({ id: 'p21-f2:contradicts:p21-f3', source: 'p21-f2', target: 'p21-f3', relation: 'contradicts', declaredBy: null, kind: 'contradicts' });
  if (triSeed.edgeCount !== undefined) triSeed.edgeCount = triSeed.edges.length;
  triStore.importGraph(triSeed);
  const preTriEdges = JSON.stringify(triStore.readGraph().edges);
  const triRes = triStore.resolveFactConflict({ keepFactId: 'p21-f1' });
  assert.equal(triRes.status, 'resolved');
  assert.equal(triStore.readGraph().edges.filter((e) => e.relation === 'contradicts').length, 0, 'triangle resolve removes peer-to-peer contradicts edge too');
  assert.equal(windowLogRevert({ store: triStore, changeId: triRes.changeId }).status, 'reverted');
  assert.equal(JSON.stringify(triStore.readGraph().edges), preTriEdges, 'triangle undo restores all 3 contradicts edges byte-for-byte');

  // 5. Contract invariants
  assert.equal(body.find((n) => ['form', 'textarea', 'select'].includes(n.tag)).length, 0);
  assert.equal(Object.keys(MapV2.ONTOLOGY_WORLD_LOOP_COPY).length, 18);
});







