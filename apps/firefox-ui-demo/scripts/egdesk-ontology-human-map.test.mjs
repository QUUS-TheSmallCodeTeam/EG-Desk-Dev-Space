// W2 (flag EGDESK_ONTOLOGY_HUMAN_MAP, default off): unit tests for buildOntologyHumanModel,
// screen DOM tests for the human memory card + provenance jump + hidden debug layer,
// design-token/hygiene/BRIDGE_COMPOSITION/capability guards, and off-path byte-identity proof
// via git show comparing fixed baseline commit B (fb7e6915) against the pinned implementation commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const { dreamSlice } = await import(new URL(`../helper/egdesk-${'membrain-dream-schema'}.mjs`, import.meta.url));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));

const BASE_COMMIT = 'fb7e691576d99d90a3034a4bce28f8911b927d7d';
const CANDIDATE_COMMIT = process.env.EGDESK_ONTOLOGY_HUMAN_MAP_COMMIT || 'f20e96ee08254a308f1101dd20722f5e426b1d75';

// ---- Minimal DOM mock (matches egdesk-ontology-map-v2.test.mjs) ----
class ClassList {
  constructor(owner) { this.owner = owner; }
  _parts() { return String(this.owner.className || '').split(/\s+/).filter(Boolean); }
  contains(c) { return this._parts().includes(c); }
  add(...cs) {
    const s = new Set(this._parts());
    cs.forEach((c) => c && s.add(c));
    this.owner.className = [...s].join(' ');
  }
  remove(...cs) {
    const s = new Set(this._parts());
    cs.forEach((c) => s.delete(c));
    this.owner.className = [...s].join(' ');
  }
}

class Element {
  constructor(tag, props = {}, children = []) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.dataset = {};
    this.style = {};
    this.className = '';
    this.classList = new ClassList(this);
    this.listeners = new Map();
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.clientWidth = 680;
    this.hidden = false;
    this.isConnected = true;
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') this.className = String(v);
      else if (k === 'data') Object.assign(this.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(this.style, v);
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
  dispatch(t, ev = {}) {
    ev.target ??= this;
    ev.currentTarget = this;
    ev.stopPropagation ??= () => {};
    ev.preventDefault ??= () => {};
    for (const fn of [...(this.listeners.get(t) || [])]) fn(ev);
  }
  closest(sel) {
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    for (let n = this; n; n = n.parentNode) {
      if (cls && n.classList?.contains(cls)) return n;
    }
    return null;
  }
  querySelectorAll(sel) {
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    const out = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (cls && n.classList?.contains(cls)) out.push(n);
      for (const c of n.children || []) walk(c);
    };
    walk(this);
    return out;
  }
}

function findAll(root, pred, out = []) {
  if (!root || typeof root !== 'object') return out;
  if (pred(root)) out.push(root);
  for (const c of root.children || []) findAll(c, pred, out);
  return out;
}
const byTest = (root, id) => findAll(root, (n) => n.dataset?.testid === id);
const click = (node) => node.dispatch('click', {});
const PROFILE = 'a'.repeat(64);
const TOKEN = 'b'.repeat(64);
const okRes = (body) => ({
  ok: true,
  status: 200,
  json: async () => body,
  headers: { get: (n) => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
});
const settled = () => new Promise((r) => setTimeout(r, 15));

function serializeTree(node) {
  if (typeof node === 'string') return node;
  return {
    tag: node.tagName,
    className: node.className,
    attrs: { ...node.attrs },
    dataset: { ...node.dataset },
    hidden: Boolean(node.hidden),
    children: node.children.map(serializeTree),
  };
}

function span(turn, quote, mood = 'statement') {
  const start = turn.text.indexOf(quote);
  assert.ok(start >= 0, `quote not found: ${quote}`);
  return { turnId: turn.id, start, end: start + quote.length, quote, mood };
}

function buildSampleGraph(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-human-map-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  store.importGraph(JSON.parse(JSON.stringify(SEED)));

  const convUuid = '01a2413d-6d1e-74e1-a6ce-56dc925f78d2';
  const turnUuid = '01a2413d-7355-71e0-bc29-67ee96efba54';
  const answerUuid = `${convUuid}/${turnUuid}`;

  const apply = (conversationId, turns, freshIds, op) => {
    const graph = store.readGraph();
    const allowed = dreamSlice(graph, turns, null);
    return store.applyDream({ op, turns, freshIds, conversationId, profile: null, allowed, reportedScopes: [] });
  };

  const t1 = {
    id: turnUuid,
    answerId: answerUuid,
    text: '맥북 RAM은 어제 32GB였어. 오늘 맥북 RAM은 64GB로 올렸어.',
  };
  apply(convUuid, [t1], [turnUuid], {
    kind: 'fact',
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    occurrenceId: 'present.server.computer.macbook.ram',
    timeSlice: 'present',
    attribute: '용량',
    value: '32GB',
    time: '어제',
    evidence: [span(t1, '맥북 RAM은 어제 32GB였어.', 'statement')],
  });
  const afterFirst = store.readGraph();
  const ram32 = afterFirst.nodes.find((n) => n.type === 'fact' && n.value === '32GB');
  assert.ok(ram32);
  apply(convUuid, [t1], [turnUuid], {
    kind: 'value_change',
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    occurrenceId: 'present.server.computer.macbook.ram',
    timeSlice: 'present',
    attribute: '용량',
    value: '64GB',
    time: '오늘',
    priorId: ram32.id,
    priorValue: '32GB',
    evidence: [span(t1, '오늘 맥북 RAM은 64GB로 올렸어.', 'statement')],
  });

  const t2 = {
    id: '01a2413d-8888-71e0-bc29-67ee96efba99',
    answerId: `${convUuid}/01a2413d-8888-71e0-bc29-67ee96efba99`,
    text: '이 세션의 모델은 어제 fable 5.2였다. 이 세션의 모델은 지금 opus 5.5야. 이 세션의 모델은 내일 점검 끝내기 목표야.',
  };
  apply(convUuid, [t2], [t2.id], {
    kind: 'world_observation',
    topic: '이 세션의 모델',
    statement: '이 세션의 모델은 어제 fable 5.2였다.',
    timeSlice: 'past',
    temporalBasis: 'completed',
    layer: 'virtual',
    evidence: [span(t2, '이 세션의 모델은 어제 fable 5.2였다.', 'statement')],
  });
  apply(convUuid, [t2], [t2.id], {
    kind: 'world_observation',
    topic: '이 세션의 모델',
    statement: '이 세션의 모델은 지금 opus 5.5야.',
    timeSlice: 'present',
    temporalBasis: 'ongoing',
    layer: 'virtual',
    evidence: [span(t2, '이 세션의 모델은 지금 opus 5.5야.', 'statement')],
  });
  apply(convUuid, [t2], [t2.id], {
    kind: 'goal',
    topic: '이 세션의 모델',
    statement: '이 세션의 모델은 내일 점검 끝내기 목표야.',
    layer: 'virtual',
    timeSlice: 'future',
    evidence: [span(t2, '이 세션의 모델은 내일 점검 끝내기 목표야.', 'statement')],
  });

  return {
    graph: { ...store.readGraph(), mapV2: true, windowLog: true },
    convUuid,
    turnUuid,
    answerUuid,
  };
}

// ---- A. Unit tests for EGDeskOntologyMapV2 human model ----

test('looksLikeInternalKey detects UUIDs, chg-/dream-/turn- keys, and .md paths without flagging Korean names', () => {
  assert.equal(MapV2.looksLikeInternalKey('01a2413d-6d1e-74e1-a6ce-56dc925f78d2'), true);
  assert.equal(MapV2.looksLikeInternalKey('chg-63137696b236e11e27e78011'), true);
  assert.equal(MapV2.looksLikeInternalKey('dream/dream-63137696b236e11e27e78011.md'), true);
  assert.equal(MapV2.looksLikeInternalKey('turn-a123'), true);
  assert.equal(MapV2.looksLikeInternalKey('회사 서버'), false);
  assert.equal(MapV2.looksLikeInternalKey('물류 Board'), false);
  assert.equal(MapV2.looksLikeInternalKey('RAM 64GB'), false);
});

test('formatHumanTime formats relative Korean time and dates deterministically', () => {
  const now = Date.parse('2026-12-05T10:00:00.000Z');
  assert.equal(MapV2.formatHumanTime(now - 20_000, now), '방금');
  assert.equal(MapV2.formatHumanTime(now - 5 * 60_000, now), '5분 전');
  assert.equal(MapV2.formatHumanTime(now - 3 * 3600_000, now), '3시간 전');
  assert.equal(MapV2.formatHumanTime(now - 2 * 86400_000, now), '2일 전');
  assert.equal(MapV2.formatHumanTime('invalid', now), '');
});

test('buildOntologyHumanModel focuses 1 topic, removes UUIDs/internal keys, orders superseded behind current, and sets responsive layout', (t) => {
  const { graph, convUuid, answerUuid } = buildSampleGraph(t);
  const nowMs = Date.now();
  const narrow = MapV2.buildOntologyHumanModel(graph, {
    resolveRoomName: (cid) => (cid === convUuid ? '물류 Board' : null),
    nowMs,
    layoutWidth: 680,
  });
  assert.equal(narrow.layout, 'vertical');
  assert.equal(narrow.isEmpty, false);
  assert.ok(narrow.topics.length >= 2);
  assert.equal(narrow.focusedTopic.id, 'company-server');
  assert.equal(narrow.focusedTopic.label, '회사 서버');
  assert.deepEqual(narrow.focusedTopic.slices.map((s) => s.slice), ['past', 'present', 'future']);

  const present = narrow.focusedTopic.slices.find((s) => s.slice === 'present');
  const ramFacts = present.entries.filter((e) => e.kind === 'fact');
  assert.equal(ramFacts.length, 2);
  assert.equal(ramFacts[0].superseded, false, 'current 64GB fact comes first');
  assert.match(ramFacts[0].title, /64GB/);
  assert.equal(ramFacts[1].superseded, true, 'superseded 32GB fact recedes behind current');
  assert.match(ramFacts[1].title, /32GB/);
  assert.match(ramFacts[1].note, /옛 값/);

  const prov = ramFacts[0].provenance;
  assert.equal(prov.roomLabel, '물류 Board');
  assert.match(prov.originLine, /물류 Board/);
  assert.doesNotMatch(prov.originLine, /[0-9a-f]{8}-[0-9a-f]{4}-/i);
  assert.deepEqual(prov.quotes, ['오늘 맥북 RAM은 64GB로 올렸어.']);
  assert.equal(prov.canJump, true);
  assert.equal(prov.conversationId, convUuid);
  assert.equal(prov.answerId, answerUuid);

  // Without roomName resolver, UUID must never leak into roomLabel or originLine
  const unnamed = MapV2.buildOntologyHumanModel(graph, { layoutWidth: 1120 });
  assert.equal(unnamed.layout, 'horizontal');
  const unnamedProv = unnamed.focusedTopic.slices[1].entries.find((e) => e.kind === 'fact').provenance;
  assert.equal(unnamedProv.roomLabel, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.unknownRoom);
  assert.doesNotMatch(unnamedProv.originLine, /[0-9a-f]{8}-[0-9a-f]{4}-/i);
});

test('buildOntologyHumanModel resolves receipt focus (pendingChangeId / pendingConceptId)', (t) => {
  const { graph } = buildSampleGraph(t);
  const ramChange = [...graph.membrainLog].reverse().find((l) => l.kind === 'dream_value_change');
  assert.ok(ramChange?.changeId);
  const focused = MapV2.buildOntologyHumanModel(graph, { pendingChangeId: ramChange.changeId });
  assert.equal(focused.focusedTopic.id, 'company-server');
  assert.ok(focused.selectedKey);
  assert.match(focused.selectedProvenance.title, /64GB/);
});

// ---- B. Screen DOM tests: human memory view, provenance jump, and hidden debug layer ----

async function mountCard(t, { graph, humanMapOn = true, roomNameFor = null, openSource = null, width = 680 }) {
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes(graph);
  };
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  const identity = new Element('div');
  const body = new Element('div');
  body.clientWidth = width;
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.clientWidth = width;
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const node = new Element(tag, props, c);
    if (node.className === 'egd-ontology-stage') node.clientWidth = width;
    return node;
  };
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
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => humanMapOn,
      ...(roomNameFor ? { roomNameFor } : {}),
      ...(openSource ? { openSource } : {}),
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
  });
  const card = zone.spawnOntologyMapCard();
  await settled();
  return { card, body, root };
}

test('W2 screen ON: opens human memory card without debug title, KPI pills, or UUIDs; item click shows provenance + jump; debug toggle preserves ontology-map-v2-*', async (t) => {
  const { graph, convUuid, answerUuid } = buildSampleGraph(t);
  const jumped = [];
  const { body } = await mountCard(t, {
    graph,
    humanMapOn: true,
    roomNameFor: (cid) => (cid === convUuid ? '물류 Board' : null),
    openSource: (src) => { jumped.push(src); return true; },
    width: 680,
  });

  // 1. Default human memory view (no debug title, no 8 KPI pills, no UUIDs)
  const humanRoot = byTest(body, 'ontology-human-map')[0];
  assert.ok(humanRoot, 'human memory root is rendered');
  assert.equal(humanRoot.dataset.layout, 'vertical');
  assert.equal(byTest(body, 'ontology-map-v2').length, 0, 'debug 3-col view is hidden by default');
  assert.equal(byTest(body, 'ontology-map-v2-counts').length, 0, '8 KPI count pills are hidden');
  assert.equal(byTest(body, 'ontology-map-v2-room-filter').length, 0, 'UUID room filter is hidden');

  const initialText = humanRoot.textContent;
  assert.doesNotMatch(initialText, /세계 디버그 보기/);
  assert.doesNotMatch(initialText, /[0-9a-f]{8}-[0-9a-f]{4}-/i);
  assert.doesNotMatch(initialText, /대화 ID|chg-|dream\//);

  // Provenance tray is hidden until an item is clicked
  const provPane = byTest(body, 'ontology-human-provenance')[0];
  assert.equal(provPane.hidden, true);

  // 2. Click the 64GB fact item -> human provenance with quote + [원래 대화로 가기], zero internal keys
  const entries = byTest(body, 'ontology-human-entry');
  const ram64Btn = entries.find((btn) => /64GB/.test(btn.textContent));
  assert.ok(ram64Btn, '64GB memory entry exists');
  click(ram64Btn);

  assert.equal(provPane.hidden, false);
  const provText = provPane.textContent;
  assert.match(provText, /물류 Board/);
  assert.match(provText, /오늘 맥북 RAM은 64GB로 올렸어\./);
  assert.match(provText, /원래 대화로 가기/);
  assert.doesNotMatch(provText, /대화 ID|답변 ID|턴|chg-|dream\/|[0-9a-f]{8}-[0-9a-f]{4}-/i);

  // 3. Click [원래 대화로 가기] -> calls openSource with exact conversationId + answerId
  const jumpBtn = byTest(provPane, 'ontology-human-jump-source')[0];
  assert.ok(jumpBtn);
  click(jumpBtn);
  assert.deepEqual(jumped, [{ conversationId: convUuid, answerId: answerUuid }]);
  assert.equal(byTest(provPane, 'ontology-human-jump-missing').length, 0);

  // 4. Switch to second topic ('이 세션의 모델')
  const topicTabs = byTest(body, 'ontology-human-topic');
  const modelTab = topicTabs.find((tab) => /이 세션의 모델/.test(tab.textContent));
  assert.ok(modelTab);
  click(modelTab);
  assert.equal(byTest(body, 'ontology-human-topic-title')[0].textContent, '이 세션의 모델');
  assert.match(byTest(body, 'ontology-human-timeline')[0].textContent, /opus 5\.5/);

  // 5. Toggle hidden debug layer -> full ontology-map-v2-* debug view preserved
  const debugToggle = byTest(body, 'ontology-human-debug-toggle')[0];
  assert.equal(debugToggle.textContent, '디버그');
  click(debugToggle);

  assert.equal(byTest(body, 'ontology-human-map').length, 0);
  assert.equal(byTest(body, 'ontology-map-v2').length, 1);
  assert.equal(byTest(body, 'ontology-map-v2-counts').length, 1);
  assert.equal(byTest(body, 'ontology-map-v2-room-filter').length, 1);
  assert.equal(byTest(body, 'ontology-map-v2-subjects').length, 1);
  assert.equal(byTest(body, 'ontology-map-v2-world').length, 1);
  assert.equal(byTest(body, 'ontology-map-v2-evidence').length, 1);
  assert.equal(byTest(body, 'ontology-map-v2-logs').length, 1);

  // 6. Toggle back to human memory view
  const returnToggle = byTest(body, 'ontology-human-debug-toggle')[0];
  assert.equal(returnToggle.textContent, '기억 보기');
  click(returnToggle);
  assert.equal(byTest(body, 'ontology-human-map').length, 1);
  assert.equal(byTest(body, 'ontology-map-v2').length, 0);
});

test('W2 screen ON: when openSource returns false, shows quiet factual missing note without throwing', async (t) => {
  const { graph } = buildSampleGraph(t);
  const { body } = await mountCard(t, {
    graph,
    humanMapOn: true,
    openSource: () => false,
  });
  const ram64Btn = byTest(body, 'ontology-human-entry').find((btn) => /64GB/.test(btn.textContent));
  click(ram64Btn);
  const jumpBtn = byTest(body, 'ontology-human-jump-source')[0];
  click(jumpBtn);
  assert.equal(byTest(body, 'ontology-human-jump-missing')[0].textContent, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.sourceUnavailable);
});

// ---- C. Static guards: BRIDGE_COMPOSITION, capability, CSS tokens, copy constant, hygiene ----

test('static guards: BRIDGE_COMPOSITION, bridge capability, single copy constant, CSS tokens, no prohibited patterns', () => {
  const bridgeSrc = fs.readFileSync(path.join(APP_DIR, 'helper/codex-bridge-server.mjs'), 'utf8');
  const checkSrc = fs.readFileSync(path.join(APP_DIR, 'helper/egdesk-real-engine-check.mjs'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const mapV2Src = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs'), 'utf8');
  const ontoSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8');
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

  assert.match(checkSrc, /'EGDESK_ONTOLOGY_HUMAN_MAP'/);
  assert.match(bridgeSrc, /isDefaultOnFlag\(process\.env\.EGDESK_ONTOLOGY_HUMAN_MAP\) \? \{ ontologyHumanMap: true \} : \{\}/);

  // Single copy constant in EGDeskOntologyMapV2.sys.mjs
  const humanModelBlock = mapV2Src.match(/\/\/ EGDESK_ONTOLOGY_HUMAN_MAP-BEGIN[\s\S]*?\/\/ EGDESK_ONTOLOGY_HUMAN_MAP-END/)?.[0];
  assert.ok(humanModelBlock, 'EGDESK_ONTOLOGY_HUMAN_MAP block in EGDeskOntologyMapV2.sys.mjs');
  assert.equal((humanModelBlock.match(/ONTOLOGY_HUMAN_MAP_TEXT = Object\.freeze/g) || []).length, 1);

  // Zero hardcoded Korean in new JS blocks in EGDeskSurfaceOntology.mjs & eg-desk-surface.uc.js
  const ontoBlock = ontoSrc.match(/\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/)?.[0];
  const surfaceBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/)?.[0];
  assert.ok(ontoBlock, 'ONTOHUMANMAP JS block in EGDeskSurfaceOntology.mjs');
  assert.ok(surfaceBlock, 'ONTOHUMANMAP JS block in eg-desk-surface.uc.js');
  for (const blk of [ontoBlock, surfaceBlock]) {
    const codeOnly = blk.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    assert.doesNotMatch(codeOnly, /[가-힣]/, 'all new copy must live in ONTOLOGY_HUMAN_MAP_TEXT');
    assert.doesNotMatch(blk, /egd-design-virtual/);
  }

  // CSS block rules: no color literals, no opacity literals, no backdrop-filter, no @keyframes, has min-width: 0 & @container
  const cssBlock = cssSrc.match(/\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_HUMAN_MAP \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ONTOLOGY_HUMAN_MAP \*\//)?.[0];
  assert.ok(cssBlock, 'EGDESK_ONTOLOGY_HUMAN_MAP CSS block must exist');
  const cssNoComments = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(cssNoComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no color literals');
  assert.doesNotMatch(cssNoComments, /\bopacity\s*:\s*(?:0?\.\d+|\d+(?:\.\d+)?)\b/, 'no opacity literals');
  assert.doesNotMatch(cssNoComments, /backdrop-filter|@keyframes/, 'no backdrop-filter or decorative keyframes');
  assert.match(cssNoComments, /min-width:\s*0/);
  assert.match(cssNoComments, /@container\s+egd-ontology-human\s*\(max-width:\s*740px\)/);
  assert.match(cssNoComments, /outline:\s*var\(--egd-focus-outline\)/);
  assert.match(cssNoComments, /outline-offset:\s*var\(--egd-focus-outline-offset\)/);
  assert.match(cssNoComments, /prefers-reduced-motion:\s*reduce/);
  assert.match(cssNoComments, /data-egd-motion="reduce"/);

  // Hygiene: no em dash or home path in any new W2 block
  for (const text of [humanModelBlock, ontoBlock, surfaceBlock, cssBlock]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- D. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function materialize(ref, dir, files) {
  for (const rel of files) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, gitShow(ref, rel), 'utf8');
  }
}

test('off-path byte-identity (git show B vs pinned implementation commit): flag-off DOM and all unflagged file contents match B byte-for-byte', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
    gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Structural byte-identity outside EGDESK_ONTOLOGY_HUMAN_MAP blocks
  const stripCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_HUMAN_MAP \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_ONTOLOGY_HUMAN_MAP \*\//, '');
  assert.equal(stripCss, gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));

  const stripMapV2 = gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')
    .replace(/\n\n\/\/ EGDESK_ONTOLOGY_HUMAN_MAP-BEGIN[\s\S]*?\n\/\/ EGDESK_ONTOLOGY_HUMAN_MAP-END/, '');
  assert.equal(stripMapV2, gitShow(BASE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs'));

  const stripOnto = gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')
    .replace(/\n    \/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\n    \/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_ONTOLOGY_HUMAN_MAP \(default off\)/g, '');
  assert.equal(stripOnto, gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'));

  const stripSurface = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_ONTOLOGY_HUMAN_MAP \(default off\)[^\n]*/g, '');
  assert.equal(stripSurface, gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));

  const stripBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')
    .replace(/\n +\/\/ W2 \(EGDESK_ONTOLOGY_HUMAN_MAP[^\n]*\n +\.\.\.\(process\.env\.EGDESK_ONTOLOGY_HUMAN_MAP === 'on' \? \{ ontologyHumanMap: true \} : \{\}\),/, '');
  assert.equal(stripBridge, gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));

  const stripCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')
    .replace(/\n +'EGDESK_ONTOLOGY_HUMAN_MAP',[^\n]*/, '');
  assert.equal(stripCheck, gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));

  // 2. Runtime DOM byte-identity with EGDESK_ONTOLOGY_HUMAN_MAP off (mapV2 on, humanMapOn false)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-human-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const needed = [
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, needed);
  materialize(CANDIDATE_COMMIT, candDir, needed);

  const { graph } = buildSampleGraph(t);
  const renderOff = async (sideDir) => {
    const mapMod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')));
    const zoneMod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));
    const oldFetch = globalThis.fetch;
    const oldDoc = globalThis.document;
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
      return okRes(graph);
    };
    globalThis.document = { addEventListener() {}, removeEventListener() {} };
    const identity = new Element('div');
    const body = new Element('div');
    const root = new Element('div', { class: 'egd-ontology-card' });
    root.appendChild(body);
    const cleanup = [];
    const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
    const el = (tag, props = {}, ...c) => new Element(tag, props, c);
    try {
      const zone = zoneMod.createOntologyZone({
        ONTOLOGY_GRAPH_URL: 'x',
        allocCardSeq: () => 1,
        el,
        focusCanvasCard() {},
        focusOpenSourceCard: () => null,
        ontologyRecordLinks: {
          mapV2Module: () => mapMod,
          designOn: () => true,
          humanMapOn: () => false,
        },
        raiseCardZ: () => 1,
        resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 800, height: 600 }),
        revealPlacedCanvasCard() {},
        singletonSourceRef: () => ({}),
        spawnDeskWindowShell: () => desk,
        svgEl: el,
        syncOntologyPresentationState() {},
      });
      zone.spawnOntologyMapCard();
      await settled();
      assert.equal(byTest(body, 'ontology-map-v2').length, 1, 'off-path rendered debug map v2');
      assert.equal(byTest(body, 'ontology-human-map').length, 0, 'off-path did not render human map');
      return JSON.stringify(serializeTree(body));
    } finally {
      cleanup.forEach((fn) => fn());
      globalThis.fetch = oldFetch;
      globalThis.document = oldDoc;
    }
  };

  assert.equal(await renderOff(candDir), await renderOff(baseDir));
});

test('H13 regression (W2 orderFactsForHuman): preserves 2+ hop superseded chains, orphan sub-chains, and cyclic references without dropping facts or hanging', () => {
  // Build a synthetic graph with:
  // 1) 4-hop superseded chain: f1 -> f2 -> f3 -> f4 (f4 active)
  // 2) Orphan superseded chain: o1 -> o2 -> missing-id
  // 3) 2-node cycle with tail: c0 -> c1 -> c2 -> c1
  // 4) Self-cycle: s1 -> s1
  const factNode = (id, value, supersededBy = null) => ({
    id,
    type: 'fact',
    layer: 'physical',
    timeSlice: 'present',
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    occurrenceId: 'present.server.computer.macbook.ram',
    attribute: '용량',
    value,
    label: value,
    ...(supersededBy ? { supersededBy } : {}),
  });
  const graph = JSON.parse(JSON.stringify(SEED));
  graph.nodes.push(
    factNode('fact-hop-1', '16GB', 'fact-hop-2'),
    factNode('fact-hop-2', '32GB', 'fact-hop-3'),
    factNode('fact-hop-3', '64GB', 'fact-hop-4'),
    factNode('fact-hop-4', '128GB', null),
    factNode('fact-orphan-child', '8GB-old', 'fact-orphan-root'),
    factNode('fact-orphan-root', '12GB-orphan', 'nonexistent-fact-id'),
    factNode('fact-cycle-tail', 'cycle-tail', 'fact-cycle-a'),
    factNode('fact-cycle-a', 'cycle-a', 'fact-cycle-b'),
    factNode('fact-cycle-b', 'cycle-b', 'fact-cycle-a'),
    factNode('fact-self-cycle', 'self-loop', 'fact-self-cycle'),
  );

  const model = MapV2.buildOntologyHumanModel(graph, {
    focusSubjectId: 'company-server',
    now: Date.UTC(2026, 11, 5, 12, 0, 0),
  });
  assert.ok(model.focusedTopic, 'focused topic exists');
  const presentSlice = model.focusedTopic.slices.find((s) => s.slice === 'present');
  assert.ok(presentSlice, 'present slice exists');
  const factEntries = presentSlice.entries.filter((entry) => entry.kind === 'fact');
  const titles = factEntries.map((entry) => entry.title);
  const idxOf = (val) => titles.findIndex((t) => t.includes(val));

  // Every single fact from multi-hop chain, orphan chain, and cycles MUST be present exactly once
  const expectedValues = [
    '128GB', '64GB', '32GB', '16GB',
    '12GB-orphan', '8GB-old',
    'cycle-tail', 'cycle-a', 'cycle-b',
    'self-loop',
  ];
  for (const val of expectedValues) {
    assert.equal(titles.filter((t) => t.includes(val)).length, 1, `${val} appears exactly once in timeline`);
  }

  // Multi-hop chain ordered newest-to-oldest: 128GB -> 64GB -> 32GB -> 16GB
  assert.ok(idxOf('128GB') < idxOf('64GB'), 'f4 before f3');
  assert.ok(idxOf('64GB') < idxOf('32GB'), 'f3 before f2');
  assert.ok(idxOf('32GB') < idxOf('16GB'), 'f2 before f1');

  // Orphan parent precedes its superseded child
  assert.ok(idxOf('12GB-orphan') < idxOf('8GB-old'), 'orphan root before orphan child');
});
