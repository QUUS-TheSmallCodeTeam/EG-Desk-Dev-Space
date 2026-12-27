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
import * as ReaderModule from '../overlay/resources/surface/EGDeskSurfaceOntologyReader.mjs';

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

test('Reader and full world search agree on normalized text, room evidence and scoped identity', (t) => {
  const { graph, convUuid } = buildSampleGraph(t);
  graph.nodes.push(
    { id: '숨김', label: '별도 장치', type: 'world_subject', layer: 'physical', prohibited: true },
    { id: 'child', label: '기밀', about: 'ontology:숨김'.normalize('NFD'), type: 'fact', value: '숨겨진용량', timeSlice: 'present' },
    { id: 'nested', label: '연관', type: 'fact', about: 'company-server', partId: 'child', value: '숨겨진용량', timeSlice: 'present' },
  );
  const before = JSON.stringify(graph);
  const opts = { nowMs: Date.now(), resolveRoomName: id => id === convUuid ? '물류 Board' : null };
  for (const query of ['회사서버', '물류\u2014ＢＯＡＲＤ', '６４ＧＢ', '오늘맥북', 'RAM 64', '숨겨진용량', '   ']) {
    const options = { ...opts, query };
    const debug = MapV2.buildOntologyWorldModel(graph, options);
    const direct = MapV2.buildOntologyHumanModel(graph, options);
    const loop = MapV2.buildOntologyWorldLoopModel(graph, options);
    const keys = view => view.focusedTopic?.slices.flatMap(sl => sl.entries.map(e => e.itemKey)) || [];
    assert.deepEqual(loop.topics.map(t => t.id).sort(), debug.subjects.map(s => s.id).sort(), query);
    assert.deepEqual(loop.topics.map(t => t.id), direct.topics.map(t => t.id), query);
    assert.deepEqual(keys(loop), keys(direct), query);
    assert.doesNotMatch(JSON.stringify({ ...loop, query: '', items: [...loop.itemsByKey.values()] }), /숨겨진용량/);
    if (query === '숨겨진용량') assert.equal(loop.topics.length, 0);
    else assert.ok(loop.topics.some(t => t.id === 'company-server'), query);
  }
  assert.equal(JSON.stringify(graph), before);
});

test('A hidden prefixed id is scoped to its record kind and bare alias', () => {
  const ids = ['ontology:항목', '항목', 'ontology-snapshot:항목', '다른항목'];
  const graph = { edges: ids.map(id => ({ source: id.normalize('NFD'), target: 'public' })) };
  const visible = key => MapV2.filterProhibitedGraph(graph, [key]).edges.map(e => e.source.normalize('NFC'));
  assert.deepEqual(visible('ontology:항목'), ['ontology-snapshot:항목', '다른항목']);
  assert.deepEqual(visible('ontology-snapshot:항목'), ['ontology:항목', '다른항목']);
  assert.deepEqual(visible('항목'), ['다른항목']);
  // Once the bare id is itself a hidden node, both kinds must be blocked.
  graph.nodes = [{ id: '항목' }];
  assert.deepEqual(visible('ontology:항목'), ['다른항목']);
});

test('Reader exclusions are local to one projection and additional ids never replace recorded exclusions', () => {
  const graph = {
    nodes: [
      { id: 'room', type: 'world_subject', label: '회의실' },
      { id: 'door', type: 'fact', about: 'room', value: '나무문', timeSlice: 'present' },
      { id: '비공개', type: 'world_subject', label: '개인공간', memoryPolicy: ' Never ' },
      { id: 'nested', type: 'fact', about: 'ontology:비공개'.normalize('NFD'), value: '열람제외' },
      { id: 'server', type: 'world_subject', label: '서버실' },
    ],
    edges: [], snapshots: [], occurrences: [], membrainLog: [],
  };
  const allowed = extra => MapV2.filterProhibitedGraph(graph, extra).nodes.map(n => n.id);
  assert.deepEqual(allowed(['room']), ['server']);
  assert.deepEqual(allowed([]), ['room', 'door', 'server']);
  const visible = () => MapV2.buildOntologyWorldLoopModel(graph, { query: '나무문' }).topics.map(t => t.id);
  assert.deepEqual(visible(), ['room']);
  graph.nodes[0].status = ' Forbidden ';
  assert.deepEqual(visible(), []);
  assert.deepEqual(allowed(['server']), []);
});

function readerGraph() {
  const graph = { ...structuredClone(SEED), mapV2: true, windowLog: true };
  const present = graph.snapshots.find((s) => s.timeSlice === 'present');
  // Keep the same OS concept on two different hosts. Neither its status nor
  // its occurrence id is shared with the first machine.
  const machine = graph.occurrences.find((o) => o.label === 'MacBook');
  const os = graph.occurrences.find((o) => o.label === 'macOS');
  const second = { ...machine, refId: 'server.second', label: '작업실 장치', order: 100 };
  graph.occurrences.push(second, { ...os, refId: 'server.second.os', parentRef: second.refId, label: 'macOS 14' });
  present.evidenceAt = '2026-12-26T12:40:00.000Z';
  return graph;
}

test('Reader preserves physical/virtual containment, multiple occurrences and the recorded plan basis', () => {
  const graph = readerGraph();
  const before = JSON.stringify(graph);
  const h = MapV2.buildOntologyHumanModel(graph, { subjectId: 'company-server' });
  const { columns, locations } = h.focusedTopic.reader;
  const [past, current, plans] = columns;
  assert.equal(past.frames.length, 0);
  const now = current.frames[0], next = plans.frames[0];
  assert.equal(now.planned, false);
  assert.equal(now.example, true);
  assert.match(now.date, /^2026\.12\.2[67] \d\d:\d\d 기록$/);
  assert.equal(now.basis, null);
  assert.equal(now.changes.length, 0);
  const laptop = now.parts.find((p) => p.label === 'MacBook');
  assert.equal(laptop.layer, 'physical');
  const os = laptop.children.find((p) => p.label === 'macOS');
  assert.equal(os.layer, 'virtual');
  assert.equal(os.parentKey, laptop.itemKey);
  assert.deepEqual(locations.get(os.conceptId).map((o) => o.parent.label), ['MacBook', '작업실 장치']);
  assert.ok(now.byKey.has('part:server.second.os'));
  assert.equal(next.basis, now.key);
  assert.ok(next.planned);
  assert.ok(next.changes.some((p) => p.kind === 'replaced_by' && p.before === laptop && p.after.label === '서버랙'));
  assert.ok(next.changes.some((p) => p.kind === 'migrates_to' && p.before === os && p.after.label === 'Windows OS'));
  assert.equal(JSON.stringify(graph), before);
});

test('Reader counts only unlinked occurrences when a concept also has a confirmed time link', () => {
  for (const extra of ['present', 'past']) {
    const graph = { schemaVersion: 3, mapV2: true, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] };
    for (const timeSlice of ['past', 'present']) {
      const past = timeSlice === 'past';
      const frame = { subjectId: 'room', snapshotId: 'room@' + timeSlice, timeSlice, status: past ? 'historical' : 'observed' };
      const ref = key => timeSlice + '.' + key;
      graph.snapshots.push({ ...frame, id: ref('record'), rootRef: ref('root'), continuesFrom: past ? null : 'room@past' });
      const add = (key, parent, conceptId, label, layer = 'physical') => graph.occurrences.push({
        ...frame, refId: ref(key), parentRef: parent && ref(parent), conceptId, label, layer,
      });
      add('root', null, 'room', '작업실');
      add('a', 'root', 'host', '장치 A');
      add('b', 'root', 'host', '장치 B');
      add('local', 'a', 'disk', '저장 장치');
      if (timeSlice === extra) add('guest', 'b', 'disk', '저장 장치', 'virtual');
    }
    for (const key of ['a', 'b', 'local']) {
      graph.referenceEdges.push({ id: 'link.' + key, declaredBy: 'present.record', relation: 'continues_as',
        sourceRef: 'past.' + key, targetRef: 'present.' + key });
    }
    const { timeline, locations } = MapV2.buildOntologyHumanModel(graph, { subjectId: 'room' }).focusedTopic.reader;
    const [prior, current] = timeline;
    assert.equal(current.basis, prior.key);
    assert.ok(current.continued.some(p => p.before === prior.byKey.get('part:past.local') &&
      p.after === current.byKey.get('part:present.local')));
    assert.deepEqual(locations.get('disk').map(p => [p.parent.label, p.layer]).sort(),
      [['장치 A', 'physical'], ['장치 A', 'physical'], ['장치 B', 'virtual']]);
    assert.deepEqual(current.changes, []);
    assert.deepEqual(current.unlinked, [{ name: '저장 장치', conceptId: 'disk',
      before: extra === 'past' ? '장치 B' : '', after: extra === 'present' ? '장치 B' : '' }]);
  }
});

test('Reader keeps unavailable predecessors, cancelled records, partial matches and hidden subjects out of comparisons', () => {
  const graph = readerGraph();
  const read = (opts = {}) => MapV2.buildOntologyHumanModel(graph, { subjectId: 'company-server', ...opts }).focusedTopic.reader;
  const future = graph.snapshots.find((s) => s.timeSlice === 'future');
  future.continuesFrom = 'unavailable';
  const lone = read().columns[2].frames[0];
  assert.equal(lone.basis, null);
  assert.equal(lone.changes.length, 0);
  assert.equal(read({ sliceFilter: 'past' }), null);
  assert.equal(read({ query: 'macOS 14' }).locations.size, 0);
  future.status = 'cancelled';
  const cancelled = read().columns[0].frames[0];
  assert.equal(cancelled.status, '취소된 계획');
  assert.equal(cancelled.changes.length, 0);
  const hidden = read({ hideSuperseded: true });
  assert.equal(hidden.columns[0].frames.length, 0);
  assert.ok(![...hidden.locations.values()].flat().some((p) => p.key.includes('future.')));
  graph.nodes.find((n) => n.id === 'macos').prohibited = true;
  assert.doesNotMatch(JSON.stringify(read()?.columns), /macOS 14/);
});

test('Reader binds an observation to a single place even when there are two copies of a concept', () => {
  const g = readerGraph();
  const first = g.occurrences.find((p) => p.label === 'macOS');
  g.membrainLog = [{
    changeId: 'os-one', kind: 'person_edit', aboutConceptId: first.conceptId,
    added: [{ collection: 'occurrences', key: first.refId }],
    provenance: { roomName: '작업 기기', messageSnippet: '한 기기의 버전만 확인함' },
  }];
  const read = () => MapV2.buildOntologyHumanModel(g, { subjectId: 'company-server' })
    .focusedTopic.reader.columns[1].frames[0];
  const original = read();
  const places = original.entry.parts.filter((p) => p.label.startsWith('macOS'));
  assert.equal(places.length, 2);
  assert.ok(!places[0].provenance.isSeed);
  assert.match(JSON.stringify(places[0].provenance), /한 기기의 버전만 확인함/);
  assert.doesNotMatch(JSON.stringify(places[1].provenance), /한 기기의 버전만 확인함/);
  const declaration = {
    snapshotId: 'company-server@present', refId: first.refId, timeSlice: 'present', kind: 'observation',
    state: 'yes', environment: 'workspace', aspect: 'declaration', source: 'manifest',
    at: '2026-12-26T12:40:00.000Z', stale: false,
    statements: [{ aspect: 'declaration', source: 'readme', kind: 'document_claim', state: 'no',
      timeSlice: 'present', at: '2026-12-25T12:40:00.000Z', stale: false }],
  };
  g.readerEvidence = [declaration];
  const proof = () => read().byKey.get('part:' + first.refId).proof;
  assert.match(proof().note, /설치와 실행은 이 기록에 없/);
  assert.match(proof().statements[0], /관측과 문서 내용이 다릅니다/);
  assert.equal(read().byKey.get('part:server.second.os').proof, null);
  declaration.stale = true;
  assert.match(proof().note, /다시 확인/);
  assert.doesNotMatch(proof().statements[0], /관측과 문서 내용이 다릅니다/);
  g.readerEvidence.push({ ...declaration, stale: false });
  assert.equal(proof(), null);
  g.readerEvidence = [{ ...declaration, snapshotId: 'another-frame' }];
  assert.equal(proof(), null);
  g.readerEvidence = [declaration];
  g.nodes.find((n) => n.id === first.conceptId).prohibited = true;
  assert.equal(MapV2.filterProhibitedGraph(g).readerEvidence.length, 0);
});


// ---- B. Screen DOM tests: human memory view, provenance jump, and hidden debug layer ----

async function mountCard(t, { graph, humanMapOn = true, roomNameFor = null, openSource = null, width = 680,
  initial = {}, respond = null, links = {} }) {
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    const response = respond?.(String(url), options);
    if (response) return response;
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes(graph);
  };
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  const identity = new Element('div');
  const body = new Element('div');
  body.prepend = node => { node.parentNode = body; body.children.unshift(node); };
  body.clientWidth = width;
  const root = new Element('div', { class: 'egd-ontology-card' });
  root.clientWidth = width;
  root.appendChild(body);
  const cleanup = [];
  const close = () => cleanup.splice(0).forEach(fn => fn());
  let resize;
  const desk = { root, slots: { identity, content: body }, onResize(fn) { resize = fn; }, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const node = new Element(tag, props, c);
    if (node.className === 'egd-ontology-stage') node.clientWidth = width;
    return node;
  };
  t.after(() => {
    close();
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  let card;
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => card,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      readerModule: () => ReaderModule,
      designOn: () => true,
      humanMapOn: () => humanMapOn,
      ...(roomNameFor ? { roomNameFor } : {}),
      ...(openSource ? { openSource } : {}),
      ...links,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
  });
  card = zone.spawnOntologyMapCard(initial);
  await settled();
  return { card, body, root, requests, resize, close, reopen: zone.spawnOntologyMapCard };
}

const wikiSourceGraph = () => ({ ...readerGraph(), wikiReaderAvailable: true });
const publicReaderGraph = () => ({ ...readerGraph(), readerOnly: true, readerEvidence: [] });
const deviceRef = 'present.server.computer.macbook';
const deviceLabel = MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader.machine('Mac15,4');

function publicReaderWithDevice() {
  const graph = publicReaderGraph();
  const { snapshotId, timeSlice, evidenceAt } = graph.snapshots.find(s => s.timeSlice === 'present');
  // Only this occurrence has device evidence. The seed names and the second
  // occurrence of the same concept do not establish a public model name.
  graph.readerEvidence.push({
    snapshotId, refId: deviceRef, timeSlice, at: evidenceAt, kind: 'observation', state: 'yes', stale: false,
    source: 'device', environment: 'device', aspect: 'presence', provider: 'apple',
    feature: 'computer', target: 'mac15-4', version: 'unversioned',
  });
  return graph;
}

const sourceButton = (body, key) => byTest(body, 'ontology-source-' + key)[0];
const wikiHost = body => body.querySelectorAll('.egd-ontology-wiki-reader-host')[0];
const wikiUrl = 'http://127.0.0.1:39218/ontology/wiki-reader';

test('The source switch requires the personal graph capability, map V2 and human map together', async t => {
  for (const [name, options] of [
    ['no host opt-in', { graph: readerGraph() }],
    ['not a boolean', { graph: { ...readerGraph(), wikiReaderAvailable: 'true' } }],
    ['human map off', { graph: wikiSourceGraph(), humanMapOn: false }],
    ['legacy graph', { graph: { ...wikiSourceGraph(), mapV2: false, snapshots: [] } }],
  ]) await t.test(name, async t => {
    const { body, requests } = await mountCard(t, { ...options, initial: { viewMode: 'list' } });
    assert.equal(body.querySelectorAll('.egd-ontology-sources').length, 0);
    assert.ok(!requests.some(r => r.url.includes('wiki-reader')));
  });
});

test('Wiki reader keeps the personal search, frame links and resources separate while navigating and refreshing', async t => {
  const graph = wikiSourceGraph();
  const events = [];
  let next = publicReaderWithDevice();
  const { body, card, requests, resize } = await mountCard(t, {
    graph, initial: { viewMode: 'list' },
    respond: url => url === wikiUrl && okRes(next),
    links: {
      syncGraphFrameLinks: links => events.push(links),
      syncEntityFramesFromOntology: g => events.push(g),
      loadGraphResources: () => events.push('resources'),
      onLoadResourceTimeline: () => events.push('timeline'),
      openVisualBrief: () => events.push('brief'),
    },
  });
  const stage = body.querySelectorAll('.egd-ontology-stage')[0];
  const personal = sourceButton(body, 'personal'), wiki = sourceButton(body, 'wiki');
  assert.equal(body.children[0].className, 'egd-ontology-sources');
  assert.equal(personal.getAttribute('aria-pressed'), 'true');
  assert.equal(wiki.getAttribute('aria-pressed'), 'false');
  assert.equal(wikiHost(body), undefined);
  const v2 = card._ontologyState._mapV2;
  const query = '개인 검색어';
  byTest(stage, 'ontology-human-search')[0].dispatch('input', { target: { value: query } });
  const personalReader = v2.reader;
  events.length = 0;
  v2.lastAutoReloadAt = 0;
  card.dispatch('pointerdown', { target: wiki });
  card.dispatch('focusin', { target: wiki });
  assert.equal(requests.length, 2);
  click(wiki);
  assert.ok(stage.hidden && stage.inert);
  assert.equal(sourceButton(body, 'loading').getAttribute('role'), 'status');
  await settled();
  assert.equal(wiki.getAttribute('aria-pressed'), 'true');
  assert.equal(requests[2].url, requests[0].url);
  const { url, options } = requests[3];
  assert.equal(url, wikiUrl);
  assert.equal(options.method, 'GET');
  assert.equal(options.body, undefined);
  assert.equal(options.credentials, 'omit');
  assert.equal(options.headers['X-EGDesk-Ontology-Profile'], PROFILE);
  assert.equal(options.headers['X-EGDesk-Ontology-Token'], TOKEN);
  const nodes = kind => byTest(wikiHost(body), 'ontology-reader-' + kind);
  const reader = () => byTest(wikiHost(body), 'ontology-reader')[0];
  assert.ok(!JSON.stringify(serializeTree(wikiHost(body))).includes(query));
  for (const id of ['ontology-view-tab-wiki', 'ontology-human-quick-add', 'ontology-promote-frame',
    'ontology-human-log-toggle', 'ontology-human-refresh', 'ontology-human-resource-timeline-toggle']) {
    assert.equal(byTest(wikiHost(body), id).length, 0);
  }
  card.dispatch('focusin', { target: reader() });
  card.dispatch('pointerdown', { target: reader() });
  resize();
  card._ontologyRender();
  click(nodes('part').find(p => p.textContent.includes(deviceLabel)));
  assert.ok(nodes('position')[0].textContent.includes(deviceLabel));
  click(nodes('keep')[0]);
  click(nodes('evidence')[0]);
  assert.equal(nodes('origin-close').length, 1);
  assert.ok(nodes('origin')[0].textContent.includes(MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader.modelObserved));
  click(nodes('origin-close')[0]);
  reader().dispatch('keydown', { key: 'ArrowRight', target: nodes('time')[1] });
  assert.equal(reader().dataset.slice, 'future');
  click(sourceButton(body, 'refresh'));
  assert.equal(reader(), undefined);
  await settled();
  assert.equal(reader().dataset.slice, 'future');
  assert.ok(nodes('pin')[0].textContent.includes(deviceLabel));
  next = publicReaderWithDevice();
  next.occurrences.find(o => o.refId === deviceRef).prohibited = true;
  click(sourceButton(body, 'refresh'));
  await settled();
  assert.equal(nodes('pin').length, 0);
  assert.deepEqual(requests.slice(2).map(r => r.url), Array(3).fill([requests[0].url, wikiUrl]).flat());
  assert.deepEqual(events, []);
  assert.equal(card._ontologyGraph, graph);
  assert.equal(v2.reader, personalReader);
  click(personal);
  assert.ok(!stage.inert && !stage.hidden);
  assert.equal(wikiHost(body), undefined);
  assert.equal(v2.searchQuery, query);
  assert.equal(v2.viewMode, 'list');
});

test('Transient wiki failures and non-reader payloads leave the bound personal view intact without switching to it', async t => {
  const graph = wikiSourceGraph(), view = publicReaderGraph();
  const links = [];
  let response;
  const { body, card, requests } = await mountCard(t, {
    graph, initial: { viewMode: 'list' },
    respond: url => url === wikiUrl && response,
    links: { syncGraphFrameLinks: value => links.push(value) },
  });
  const stage = body.querySelectorAll('.egd-ontology-stage')[0];
  const personal = card._ontologyState._mapV2;
  byTest(stage, 'ontology-human-search')[0].dispatch('input', { target: { value: 'MacBook' } });
  links.length = 0;
  for (response of [
    { ...okRes({ code: 'unavailable', error: 'private diagnostic' }), ok: false, status: 503 },
    { ...okRes(view), json: async () => { throw new SyntaxError('truncated reader'); } },
    okRes({ ...view, readerOnly: false }), okRes({ ...view, schemaVersion: 2 }),
    okRes({ ...view, mapV2: false }), okRes({ ...view, readerEvidence: null }),
  ]) {
    click(sourceButton(body, 'retry') || sourceButton(body, 'wiki'));
    await settled();
    assert.equal(sourceButton(body, 'failed').getAttribute('role'), 'alert');
    assert.equal(wikiHost(body).textContent, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader.sourceFailed);
    assert.ok(stage.hidden && stage.inert);
    assert.equal(card._ontologyGraph, graph);
    assert.equal(card._ontologyState._mapV2, personal);
  }
  const before = requests.length;
  click(sourceButton(body, 'personal'));
  assert.equal(requests.length, before);
  assert.ok(!stage.inert && !stage.hidden);
  assert.equal(personal.searchQuery, 'MacBook');
  assert.deepEqual(links, []);
  assert.ok(requests.slice(2).every(r => r.url === requests[0].url || r.url === wikiUrl));
});

test('A missing binding never reaches the bridge and public retries recheck the source without restoring personal access', async t => {
  const graph = wikiSourceGraph(), view = publicReaderGraph();
  const links = [];
  let response, invalidMarker = false, available = true;
  const { body, card, requests } = await mountCard(t, {
    graph, initial: { viewMode: 'list' },
    respond: url => url === wikiUrl ? response : url.endsWith('binding.json')
      ? invalidMarker && okRes({ version: 1 }) : okRes({ ...graph, wikiReaderAvailable: available }),
    links: { syncGraphFrameLinks: value => links.push(value) },
  });
  links.length = 0;
  invalidMarker = true;
  click(sourceButton(body, 'wiki'));
  await settled();
  assert.equal(requests.length, 3, 'a missing marker does not reach the bridge');
  assert.equal(card._ontologyGraph, null);
  assert.equal(sourceButton(body, 'failed').getAttribute('role'), 'alert');
  assert.deepEqual(links, [[]]);
  invalidMarker = false;
  available = false;
  click(sourceButton(body, 'retry'));
  await settled();
  assert.ok(!requests.some(r => r.url === wikiUrl), 'a revoked capability does not open the reader');
  available = true;
  response = { ...okRes(view), headers: { get: () => 'different' } };
  click(sourceButton(body, 'retry'));
  await settled();
  assert.equal(wikiHost(body).textContent, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader.sourceFailed);
  response = okRes({ ...view, nodes: [], snapshots: [], occurrences: [], referenceEdges: [] });
  click(sourceButton(body, 'retry'));
  await settled();
  assert.ok(sourceButton(body, 'empty'));
  response = okRes(view);
  click(sourceButton(body, 'refresh'));
  await settled();
  assert.ok(byTest(wikiHost(body), 'ontology-reader').length);
  assert.equal(card._ontologyGraph, null);
  assert.equal(byTest(body, 'ontology-human-map').length, 0);
  assert.deepEqual(links, [[]]);
  const baseUrl = requests[1].url;
  assert.deepEqual(requests.slice(2).filter(r => r.url !== requests[0].url).map(r => r.url), [
    baseUrl,                    // no longer offered
    baseUrl, wikiUrl,           // permitted again, but the reader answered for another profile
    baseUrl, wikiUrl, wikiUrl,  // verified reader, then a normal refresh
  ]);
  invalidMarker = true;
  const before = requests.length;
  click(sourceButton(body, 'personal'));
  await settled();
  assert.equal(requests.length, before + 1);
  assert.equal(requests.at(-1).url, requests[0].url);
  assert.equal(card._ontologyGraph, null);
  assert.match(body.querySelectorAll('.egd-ontology-error')[0].textContent, /다시 시도/);
});

test('A denied refresh retires the personal stage, state and frame links until a fresh personal response', async t => {
  for (const [name, target, failure] of [
    ['401 without a body', 'wiki', () => ({ ok: false, status: 401 })],
    ['403 without a binding code', 'wiki', () => ({ ...okRes({ code: 'unavailable' }), ok: false, status: 403 })],
    ['binding code', 'wiki', () => ({ ...okRes({ code: 'ONTOLOGY_PROFILE_MISMATCH' }), ok: false })],
    ['response profile mismatch', 'wiki', () => ({ ...okRes(publicReaderGraph()), headers: { get: () => 'different' } })],
    ['missing marker file', 'marker', () => Promise.reject(new TypeError('missing file'))],
    ['bad marker JSON', 'marker', () => ({ ok: true, json: async () => { throw new SyntaxError('broken'); } })],
    ['invalid token type', 'marker', () => okRes({ version: 1, profileId: PROFILE, token: [TOKEN] })],
    ['changed profile', 'marker', () => okRes({ version: 1, profileId: 'c'.repeat(64), token: TOKEN })],
  ]) await t.test(name, async t => {
    const graph = wikiSourceGraph(), fresh = wikiSourceGraph();
    const links = [], renders = [], promotions = [];
    const pending = Promise.withResolvers();
    let denied = false, recovering = false;
    const { body, card, requests, resize } = await mountCard(t, {
      graph, initial: { viewMode: 'list' },
      respond: url => {
        if (url.endsWith('binding.json')) return denied && target === 'marker' && failure();
        if (url === wikiUrl) return denied ? failure() : okRes(publicReaderGraph());
        if (recovering) return pending.promise;
      },
      links: {
        syncGraphFrameLinks: value => links.push(value),
        syncEntityFramesFromOntology: value => renders.push(value),
        promoteEntityFrame: detail => promotions.push(detail),
      },
    });
    const oldStage = body.querySelectorAll('.egd-ontology-stage')[0];
    const oldState = card._ontologyState;
    const oldSearch = byTest(oldStage, 'ontology-human-search')[0];
    const oldPromotion = byTest(oldStage, 'ontology-promote-frame')[0];
    assert.ok(oldPromotion);
    oldSearch.dispatch('input', { target: { value: 'MacBook' } });
    oldState._mapV2.agentWikiIndex = { items: ['private note'] };
    oldState._mapV2.resourceTimelineGraph = { nodes: [{ id: 'private-machine' }] };
    click(sourceButton(body, 'wiki'));
    await settled();
    assert.ok(byTest(wikiHost(body), 'ontology-reader').length);
    const before = requests.length;
    links.length = renders.length = 0;
    denied = true;
    click(sourceButton(body, 'refresh'));
    await settled();
    assert.equal(requests.length, before + (target === 'marker' ? 1 : 2));
    assert.equal(wikiHost(body).textContent, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader.sourceFailed);
    assert.deepEqual(links, [[]]);
    assert.equal(card._ontologyGraph, null);
    assert.notEqual(card._ontologyState, oldState);
    assert.doesNotMatch(JSON.stringify(card._ontologyState._mapV2), /MacBook|private note|private-machine/);
    assert.equal(oldStage.textContent, '');
    assert.ok(oldStage.hidden && oldStage.inert);
    assert.equal(card._renderUnifiedOntologyDebug(new Element('div'), graph), false);
    click(oldPromotion);
    assert.equal(promotions.length, 0);
    denied = false;
    recovering = true;
    click(sourceButton(body, 'personal'));
    await settled();
    assert.equal(requests.at(-1).url, requests[1].url);
    resize();
    card._ontologyRender();
    assert.equal(card._ontologyGraph, null);
    assert.equal(byTest(body, 'ontology-human-map').length, 0);
    assert.deepEqual(renders, []);
    assert.ok(links.every(value => value.length === 0));
    const beforeGrant = links.length;
    pending.resolve(okRes(fresh));
    await settled();
    assert.equal(card._ontologyGraph, fresh);
    assert.equal(links.length, beforeGrant + 1);
    assert.equal(byTest(body, 'ontology-human-map').length, 1);
    const stage = body.querySelectorAll('.egd-ontology-stage')[0];
    assert.ok(!stage.inert && !stage.hidden);
    oldSearch.dispatch('input', { target: { value: 'private note' } });
    click(oldPromotion);
    assert.equal(promotions.length, 0);
    click(byTest(stage, 'ontology-promote-frame')[0]);
    assert.equal(promotions.length, 1);
    assert.ok(renders.length && renders.every(value => value === fresh));
    assert.ok(!card._ontologyState._mapV2.searchQuery);
    assert.equal(oldStage.textContent, '');
  });
});

test('Late public responses cannot cross source visits, newer reads, revocation or card cleanup', async t => {
  const pending = [];
  const { body, card, close } = await mountCard(t, {
    graph: wikiSourceGraph(), initial: { viewMode: 'list' },
    respond: (url, { signal }) => url === wikiUrl && new Promise(resolve => pending.push({ signal, resolve })),
  });
  const read = async key => {
    click(sourceButton(body, key));
    await settled();
    return pending.at(-1);
  };
  const first = await read('wiki');
  click(sourceButton(body, 'personal'));
  const second = await read('wiki');
  const third = await read('refresh');
  assert.ok(first.signal.aborted && second.signal.aborted && !third.signal.aborted);
  third.resolve(okRes(publicReaderGraph()));
  await settled();
  const reader = byTest(wikiHost(body), 'ontology-reader')[0];
  assert.ok(reader);
  first.resolve({ ok: false, status: 403 });
  second.resolve(okRes({ ...publicReaderGraph(), snapshots: [] }));
  await settled();
  assert.equal(byTest(wikiHost(body), 'ontology-reader')[0], reader);
  assert.equal(card._ontologyGraph.wikiReaderAvailable, true);
  const staleButton = sourceButton(body, 'wiki');
  const revoked = await read('refresh');
  card._invalidateOntologyHumanMap();
  assert.ok(revoked.signal.aborted);
  revoked.resolve(okRes(publicReaderGraph()));
  click(staleButton);
  await settled();
  assert.equal(wikiHost(body), undefined);
  assert.equal(sourceButton(body, 'wiki'), undefined);
  assert.equal(pending.length, 4);
  await card._ontologyReload();
  const closed = await read('wiki');
  close();
  assert.ok(closed.signal.aborted);
  closed.resolve(okRes(publicReaderGraph()));
  await settled();
  assert.equal(wikiHost(body), undefined);
});

test('Changing settings after a denial leaves a working retry and discards late personal and wiki reads', async t => {
  const graph = wikiSourceGraph(), fresh = wikiSourceGraph();
  const lateWiki = Promise.withResolvers(), latePersonal = Promise.withResolvers();
  const renders = [];
  let enabled = true, wikiResponse = { ok: false, status: 403 }, personalResponse;
  const { body, card, reopen, requests } = await mountCard(t, {
    graph, initial: { viewMode: 'list' },
    respond: url => url === wikiUrl ? wikiResponse : !url.endsWith('binding.json') && personalResponse,
    links: { humanMapOn: () => enabled, syncEntityFramesFromOntology: value => renders.push(value) },
  });
  click(sourceButton(body, 'wiki'));
  await settled();
  assert.equal(card._ontologyGraph, null);
  renders.length = 0;
  wikiResponse = lateWiki.promise;
  click(sourceButton(body, 'retry'));
  await settled();
  assert.equal(requests.at(-1).url, wikiUrl);
  const lateSignal = requests.at(-1).options.signal;
  personalResponse = latePersonal.promise;
  assert.equal(reopen({ focusSubjectId: 'company-server' }), card);
  await settled();
  assert.ok(lateSignal.aborted);
  assert.equal(requests.at(-1).url, requests[1].url);
  assert.equal(wikiHost(body), undefined);
  assert.equal(card._ontologyGraph, null);
  enabled = false;
  card._invalidateOntologyHumanMap();
  card._ontologyRender();
  const retry = () => findAll(body, node => node.tagName === 'BUTTON' && node.textContent === '다시 시도')[0];
  assert.ok(retry());
  assert.equal(sourceButton(body, 'wiki'), undefined);
  enabled = true;
  personalResponse = { ok: false, status: 401 };
  click(retry());
  await settled();
  assert.ok(retry());
  assert.equal(byTest(body, 'ontology-human-map').length, 0);
  assert.deepEqual(renders, []);
  personalResponse = okRes(fresh);
  click(retry());
  await settled();
  assert.equal(card._ontologyGraph, fresh);
  assert.ok(!retry());
  lateWiki.resolve(okRes(publicReaderGraph()));
  latePersonal.resolve(okRes(graph));
  await settled();
  assert.equal(card._ontologyGraph, fresh);
  assert.equal(wikiHost(body), undefined);
  assert.ok(renders.length && renders.every(value => value === fresh));
});

test('Turning off the human map on the failed reader does not uncover the old view', async t => {
  let enabled = true;
  const { body, card, resize } = await mountCard(t, {
    graph: wikiSourceGraph(), initial: { viewMode: 'list' },
    respond: url => url === wikiUrl && { ok: false, status: 403 },
    links: { humanMapOn: () => enabled },
  });
  click(sourceButton(body, 'wiki'));
  await settled();
  enabled = false;
  card._invalidateOntologyHumanMap();
  resize();
  card._ontologyRender();
  assert.equal(card._ontologyGraph, null);
  assert.equal(wikiHost(body), undefined);
  assert.equal(byTest(body, 'ontology-human-map').length, 0);
  assert.equal(body.querySelectorAll('.egd-ontology-stage')[0].textContent, '');
  assert.match(body.querySelectorAll('.egd-ontology-error')[0].textContent, /다시 시도/);
});

test('A personal reload keeps the old display on a bad graph but discards it on an access denial', async t => {
  const graph = wikiSourceGraph();
  let response;
  const { body, card, resize } = await mountCard(t, {
    graph, initial: { viewMode: 'list' }, respond: url => !url.endsWith('binding.json') && response,
  });
  response = okRes({ ...graph, schemaVersion: 2 });
  await card._ontologyReload();
  assert.equal(card._ontologyGraph, graph);
  assert.equal(byTest(body, 'ontology-human-map').length, 1);
  response = { ok: false, status: 403 };
  await card._ontologyReload();
  resize();
  card._ontologyRender();
  assert.equal(card._ontologyGraph, null);
  assert.equal(byTest(body, 'ontology-human-map').length, 0);
  assert.match(body.querySelectorAll('.egd-ontology-error')[0].textContent, /다시 시도/);
});

test('Explicit personal links resume the original card and a deferred base read can remove the source switch', async t => {
  const graph = wikiSourceGraph();
  let timelines = 0;
  const { body, card, requests, reopen } = await mountCard(t, {
    graph, initial: { viewMode: 'list' },
    respond: url => url === wikiUrl ? okRes(publicReaderGraph()) : url.endsWith('/ontology/graph') && okRes({ ...graph }),
    links: { onLoadResourceTimeline: () => { timelines++; return { nodes: [] }; } },
  });
  const open = async () => { click(sourceButton(body, 'wiki')); await settled(); assert.ok(wikiHost(body)); };
  await open();
  card._ontologyState.pendingConceptId = 'macos';
  card._ontologyRender();
  assert.equal(wikiHost(body), undefined);
  await open();
  assert.equal(reopen({ focusSubjectId: 'company-server' }), card);
  assert.equal(wikiHost(body), undefined);
  await open();
  assert.equal(timelines, 0);
  card._openResourceTimeline();
  await settled();
  assert.equal(timelines, 1);
  assert.equal(wikiHost(body), undefined);
  assert.equal(card._ontologyState._mapV2.viewMode, 'timeline');
  await open();
  const before = requests.length;
  await card._ontologyReload();
  assert.equal(requests.length, before);
  assert.ok(wikiHost(body));
  graph.wikiReaderAvailable = false;
  click(sourceButton(body, 'personal'));
  await settled();
  assert.equal(requests.length, before + 2);
  assert.equal(card._ontologyGraph.wikiReaderAvailable, false);
  assert.equal(sourceButton(body, 'wiki'), undefined);
  assert.ok(!body.querySelectorAll('.egd-ontology-stage')[0].inert);
});

test('Switching to the public reader retires both resource reads and stays separate from the Agent Wiki tab', async t => {
  const graphRead = Promise.withResolvers(), timelineRead = Promise.withResolvers();
  const { card, body, requests } = await mountCard(t, {
    graph: wikiSourceGraph(),
    links: { loadGraphResources: () => graphRead.promise, onLoadResourceTimeline: () => timelineRead.promise },
    respond: url => url === wikiUrl ? okRes(publicReaderGraph()) : url.includes('/v1/agent-wiki/') &&
      okRes({ ok: true, agentId: 'agent-main', aclEpoch: 1, stateEpoch: 1, items: [], health: {} }),
  });
  const v2 = card._ontologyState._mapV2;
  const original = v2.resourceTimelineGraph;
  for (const [key, pending] of [['graphResourceLoading', graphRead], ['resourceTimelineLoading', timelineRead]]) {
    if (pending === timelineRead) card._openResourceTimeline();
    assert.equal(v2[key], true);
    click(sourceButton(body, 'wiki'));
    assert.equal(v2[key], false);
    pending.resolve({ nodes: [{ id: 'resource-machine-late', type: 'resource' }] });
    await settled();
    assert.equal(v2.resourceTimelineGraph, original);
    assert.ok(byTest(wikiHost(body), 'ontology-reader').length);
  }
  card._setOntologyViewMode('wiki');
  await settled();
  assert.equal(wikiHost(body), undefined);
  const index = v2.agentWikiIndex;
  assert.equal(index.agentId, 'agent-main');
  const before = requests.length;
  click(sourceButton(body, 'wiki'));
  await settled();
  assert.equal(v2.agentWikiIndex, index);
  assert.equal(v2.viewMode, 'wiki');
  assert.deepEqual(requests.slice(before).map(r => r.url), [requests[0].url, wikiUrl]);
  click(sourceButton(body, 'personal'));
  assert.equal(v2.agentWikiIndex, index);
});

test('Public wiki history distinguishes continued registration, one-sided records and a separate session lookup', async t => {
  const { projectWikiReaderGraph, capabilityWorkspace } = await import('../helper/egdesk-ontology-capabilities.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-device-'));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  store.importGraph({ schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] });
  const record = (provider, version, timeSlice, extra = {}) => store.recordCapability({
    expectedGraphHash: store.status().graphHash,
    record: {
      provider, version, feature: 'hooks', target: 'egdesk-dev-wiki', kind: 'observation',
      state: 'yes', layer: 'virtual', aspect: 'declaration', source: 'inspection',
      environment: 'workspace', timeSlice, sourceHash: 'e'.repeat(64),
      at: timeSlice === 'past' ? '2024-04-01T03:30:00.000Z' : '2024-04-02T04:00:00.000Z',
      ...extra,
    },
  });
  const take = (providers, timeSlice, version, continuesFrom) => {
    const parts = providers.map(key => ({ key, parentKey: null, evidenceId: record(key, version, timeSlice).id }));
    return store.recordCapabilitySnapshot({
      expectedGraphHash: store.status().graphHash,
      subject: 'dev-wiki-manifests', concept: 'dev-wiki', layer: 'virtual', timeSlice, parts,
      ...(continuesFrom ? { continuesFrom } : {}),
    });
  };
  const then = take(['claude', 'codex'], 'past', 'abc1234');
  const now = take(['claude', 'codex', 'antigravity'], 'present', 'checkout', then.snapshotId);
  record('codex', '0.180.0', 'present', { environment: 'session', target: 'codex-hook-list', aspect: 'presence', state: 'no' });
  const before = store.status().graphHash;
  const g = projectWikiReaderGraph({ ...store.readGraph(), wikiWorkspaces: [capabilityWorkspace()] });
  const subjectId = g.snapshots.find(s => s.snapshotId === now.snapshotId).subjectId;
  const h = MapV2.buildOntologyWorldLoopModel(g, { subjectId });
  assert.equal(h.overviewSummary.label, '2개 주제');
  assert.deepEqual(h.topics.map(t => t.label).sort(), ['Codex 세션의 훅 목록', '개발 위키 훅 등록 선언']);
  for (const topic of h.topics) {
    const query = topic.label.replaceAll(' ', '');
    const search = MapV2.buildOntologyWorldLoopModel(g, { query });
    assert.deepEqual(search.topics.map(t => t.id), [topic.id]);
    assert.equal(search.focusedTopic.reader, null);
  }
  const [past, present] = h.focusedTopic.reader.columns;
  assert.equal(past.frames[0].parts.length, 2);
  assert.equal(present.frames[0].parts.length, 3);
  const current = present.frames[0];
  assert.deepEqual(current.changes.map(c => [c.kind, c.after.label]), [['after', 'Antigravity']]);
  assert.deepEqual(current.continued.map(c => c.after.label), ['Claude', 'Codex']);
  assert.equal(current.unlinked.length, 0);
  const filtered = MapV2.buildOntologyWorldLoopModel(g, { subjectId, sliceFilter: 'present' });
  assert.equal(filtered.focusedTopic.reader.columns[0].frames.length, 0);
  assert.equal(filtered.focusedTopic.reader.columns[1].frames[0].changes.length, 0);

  const { body } = await mountCard(t, { graph: g });
  const topic = byTest(body, 'ontology-human-topic').find(node => node.dataset.subjectId === subjectId);
  click(topic);
  const nodes = kind => byTest(body, 'ontology-reader-' + kind);
  assert.match(nodes('summary')[0].textContent, /설치와 실행은 이 기록에 없/);
  assert.match(nodes('time')[0].textContent, /과거 선언 2개/);
  assert.match(nodes('time')[1].textContent, /현재 선언 3개/);
  assert.equal(nodes('change').length, 1);
  assert.match(nodes('change')[0].textContent, /현재에만 기록Antigravity/);
  click(nodes('link').find(n => n.textContent.includes('이어진 항목 2개')));
  assert.equal(nodes('evidence').length, 5);
  click(nodes('part').find(p => p.textContent.includes('Antigravity')));
  assert.match(nodes('time')[0].textContent, /이 항목 기록 없음/);
  assert.doesNotMatch(nodes('time')[0].textContent, /Claude/);
  assert.match(byTest(body, 'ontology-reader')[0].textContent, /설치와 실행은 이 기록에 없/);
  assert.equal(nodes('grip').length, 0, 'a missing counterpart is not a drag target');
  click(nodes('other')[0]);
  assert.equal(nodes('postcard').length, 4);
  const destination = nodes('postcard').find(n => n.textContent.includes('Codex') && n.textContent.includes('과거'));
  assert.ok(destination);
  click(destination);
  assert.equal(byTest(body, 'ontology-reader')[0].dataset.slice, 'past');
  assert.match(nodes('position')[0].textContent, /Codex/);
  click(nodes('return')[0]);
  assert.equal(byTest(body, 'ontology-reader')[0].dataset.slice, 'present');
  assert.match(nodes('position')[0].textContent, /Antigravity/);
  click(nodes('other')[0]);
  click(nodes('dismiss')[0]);
  assert.equal(nodes('postcard').length, 0);
  const list = byTest(body, 'ontology-human-topic').find(n => n.textContent.includes('Codex 세션'));
  click(list);
  assert.equal(nodes('table')[0].dataset.shape, 'record');
  assert.match(nodes('summary')[0].textContent, /Codex 0.180.0 세션에서 확인/);
  assert.match(byTest(body, 'ontology-reader')[0].textContent, /이 목록에서 보이지 않았음/);
  assert.doesNotMatch(byTest(body, 'ontology-reader')[0].textContent, /존재 없음/);
  assert.equal(nodes('inspect').length, 3);
  assert.equal(nodes('part').length, 0);
  click(nodes('inspect')[2]);
  assert.match(nodes('position')[0].textContent, /이 목록에서 보이지 않았음/);
  assert.match(nodes('table')[0].textContent, /이 기록만으로 설치, 지원, 실행 여부와 지금 상태는 알 수 없습니다/);
  click(nodes('flip')[0]);
  assert.match(nodes('table')[0].textContent, /설정 확인 · 세션/);
  assert.equal(store.status().graphHash, before);
});

test('Reader keeps a measured host, software version and settings declarations distinct after reopening', async t => {
  const { projectWikiReaderGraph, capabilityWorkspace } = await import('../helper/egdesk-ontology-capabilities.mjs');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-host-'));
  const dbPath = path.join(folder, 'ontology.sqlite');
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const make = (key, parentKey, provider, target, feature, version, source, environment, aspect = 'presence') => ({
    key, parentKey, observation: {
      provider, target, feature, version, source, environment, aspect, kind: 'observation',
      layer: key === 'host' ? 'physical' : 'virtual', state: 'yes', sourceHash: '4'.repeat(64),
      timeSlice: 'present', at: '2025-04-01T00:00:00.000Z',
    },
  });
  const parts = [
    make('host', null, 'apple', 'mac15-4', 'computer', 'unversioned', 'device', 'device'),
    make('os', 'host', 'apple', 'macos', 'operating-system', '14.2', 'device', 'device'),
    make('runtime', 'os', 'nodejs', 'node', 'runtime', '24.1.0', 'runtime', 'session'),
    ...['codex', 'antigravity'].map(engine =>
      make(engine, 'os', engine, 'egdesk-dev-wiki', 'hooks', 'checkout', 'inspection', 'workspace', 'declaration')),
  ];
  const store = openOntologyStore({ dbPath });
  let saved;
  try {
    store.importGraph({ schemaVersion: 1, wikiWorkspaces: [capabilityWorkspace()], nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] });
    saved = store.recordCapabilitySnapshot({
      subject: 'local-workspace', concept: 'development-workspace', layer: 'virtual', timeSlice: 'present',
      parts, expectedGraphHash: store.status().graphHash,
    });
  } finally { store.close(); }
  const reopened = openOntologyStore({ dbPath });
  let graph;
  try {
    graph = projectWikiReaderGraph(reopened.readGraph());
    assert.equal(reopened.status().graphHash, saved.graphHash);
  } finally { reopened.close(); }
  const read = g => MapV2.buildOntologyWorldLoopModel(g).focusedTopic.reader.columns[1].frames[0];
  const current = read(graph);
  const [host] = current.root.children;
  assert.equal(current.root.label, '관측한 작업 환경');
  assert.equal(host.label, 'Mac · 모델 Mac15,4');
  assert.equal(host.concept, '컴퓨터');
  assert.equal(host.children[0].label, 'macOS 14.2');
  assert.equal(host.children[0].concept, '운영체제');
  const [node, codex, agy] = host.children[0].children;
  assert.equal(node.label, 'Node.js 24.1.0');
  assert.equal(node.proof.result, '버전 확인');
  assert.equal(codex.conceptId, agy.conceptId);
  assert.notEqual(codex.itemKey, agy.itemKey);
  assert.notEqual(codex.label, agy.label);
  assert.match(codex.proof.result, /등록 선언만 확인/);
  for (const query of ['Mac15,4', '운영체제', 'Node.js', 'Codex의 개발 위키 훅']) {
    assert.equal(MapV2.buildOntologyWorldLoopModel(graph, { query }).focusedTopic?.id, saved.subjectId, query);
  }
  const changed = structuredClone(graph);
  const row = changed.readerEvidence.find(r => r.provider === 'nodejs');
  row.aspect = 'execution';
  assert.equal(read(changed).parts[2].proof.result, '실행 확인');
  row.stale = true;
  assert.equal(read(changed).parts[2].proof.confirmed, '');
  assert.match(read(changed).status, /다시 확인/);
  const { body } = await mountCard(t, { graph, width: 320 });
  const nodes = kind => byTest(body, 'ontology-reader-' + kind);
  assert.match(nodes('time')[0].textContent, /기록 없음/);
  click(nodes('part').find(p => p.textContent.includes('Mac15,4')));
  const reader = () => byTest(body, 'ontology-reader')[0].textContent;
  assert.match(reader(), /물리 · 기기/);
  assert.match(reader(), /가상 · 소프트웨어/);
  assert.match(reader(), /설정 파일에 적힌 것/);
  assert.match(reader(), /가상 · 설정 기록/);
  assert.doesNotMatch(reader(), /checkout|unversioned|실행 확인|local-workspace|mac15-4/);
  click(nodes('part').find(p => p.textContent.includes('Antigravity')));
  assert.match(reader(), /설치와 실행은 이 기록에 없/);
  assert.equal(nodes('place').length, 1);
  assert.match(nodes('place')[0].textContent, /Codex의 개발 위키 훅/);
  click(nodes('place')[0]);
  assert.match(nodes('position')[0].textContent, /Codex의 개발 위키 훅/);
});

test('Read-only records expose no frame creation or memory mutation and never assume missing proof', async (t) => {
  const g = { ...readerGraph(), readerOnly: true, sourceRoot: '', windowLog: false };
  const frame = MapV2.buildOntologyHumanModel(g, { subjectId: 'company-server' }).focusedTopic.reader.columns[1].frames[0];
  assert.equal(frame.unverified, true);
  assert.match(frame.status, /확인 근거 없음/);
  const device = frame.byKey.get('part:' + deviceRef);
  assert.equal(device.proof, null);
  assert.equal(device.label, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader.noProof);
  assert.equal(device.concept, '');
  const { body } = await mountCard(t, { graph: g });
  assert.equal(byTest(body, 'ontology-reader').length, 1);
  for (const key of ['ontology-human-quick-add', 'ontology-promote-frame', 'ontology-graph-promote-frame']) {
    assert.equal(byTest(body, key).length, 0);
  }
});

function readerPart(body, itemKey) {
  const buttons = byTest(body, 'ontology-reader-part').filter(p => p.dataset.readerKey === 'part:' + itemKey);
  assert.equal(buttons.length, 1, itemKey);
  return buttons[0];
}

test('Spatial reader opens on real records, preserves the graph switch and retains an explicit text view', async (t) => {
  const graph = publicReaderWithDevice();
  const { body } = await mountCard(t, { graph });
  const nodes = kind => byTest(body, 'ontology-reader-' + kind);
  assert.equal(byTest(body, 'ontology-view-tab-list')[0].getAttribute('aria-pressed'), 'true');
  assert.equal(nodes('table')[0].dataset.shape, 'layers');
  assert.equal(nodes('box').length, 0);
  assert.equal(nodes('grip').length, 0, 'no comparison inferred without proof');
  click(byTest(body, 'ontology-view-tab-graph')[0]);
  assert.equal(byTest(body, 'ontology-view-tab-graph')[0].getAttribute('aria-pressed'), 'true');
  click(byTest(body, 'ontology-view-tab-list')[0]);
  click(nodes('appearance')[0]);
  assert.equal(nodes('table').length, 0);
  assert.ok(nodes('box').length > 1);
  assert.doesNotMatch(nodes('box')[0].textContent, /MacBook|작업실 장치|mac15-4/);
  click(nodes('part').find(b => b.textContent.includes(deviceLabel)));
  click(nodes('appearance')[0]);
  assert.equal(nodes('table').length, 1);
  assert.ok(nodes('position')[0].textContent.includes(deviceLabel));
});

test('The tracing sheet respects drag direction, cancellation, keyboard steps and the actual basis in both layouts', async (t) => {
  const graph = readerGraph(), original = JSON.stringify(graph);
  const { body } = await mountCard(t, { graph });
  const node = name => byTest(body, 'ontology-reader-' + name)[0];
  const drag = (kind, action, x, y) => node(kind).dispatch(action, {
    type: action, pointerId: 17, button: 0, clientX: x, clientY: y, isPrimary: true,
  });
  const table = node('table');
  const grip = node('grip');
  const key = key => grip.dispatch('keydown', { key });
  assert.equal(table.dataset.shown, '0');
  assert.equal(grip.getAttribute('aria-valuenow'), '0');
  assert.equal(grip.getAttribute('aria-orientation'), 'horizontal');
  drag('grip', 'pointerdown', 800, 140);
  drag('grip', 'pointermove', 400, 140);
  assert.equal(table.dataset.compare, 'future');
  assert.equal(grip.getAttribute('aria-valuenow'), '50');
  drag('grip', 'pointerup', 400, 140);
  key('ArrowLeft');
  assert.equal(table.dataset.shown, '55');
  assert.equal(table.dataset.slice, 'present');
  assert.match(table.textContent, /계획/);
  assert.doesNotMatch(table.textContent, /아직 실제 아님|계획\s*·\s*계획/);
  click(node('lift'));
  assert.equal(table.dataset.peek, 'true');
  click(node('lift'));
  assert.equal(table.dataset.peek, 'false');
  table.clientWidth = 286;
  drag('grip', 'pointerdown', 130, 300);
  drag('grip', 'pointermove', 130, 180);
  assert.equal(table.dataset.shown, '80');
  drag('grip', 'pointercancel', 130, 180);
  assert.equal(table.dataset.shown, '55');
  key('End');
  assert.equal(table.dataset.shown, '100');
  key('Escape');
  assert.equal(table.dataset.shown, '0');
  assert.equal(table.dataset.compare, '');
  click(grip);
  click(node('enter'));
  assert.equal(node('table').dataset.shape, 'layers');
  assert.equal(node('table').dataset.ink, 'true');
  assert.equal(node('grip').dataset.slice, 'present');
  node('grip').dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(node('table').dataset.shown, '5');
  click(node('fold'));
  assert.equal(node('table').dataset.shown, '0');
  assert.equal(JSON.stringify(graph), original);
});

test('Cases expose only recorded hardware. Selecting a chip identifies a role, never an inferred continuation', async (t) => {
  const { body } = await mountCard(t, { graph: readerGraph(), width: 320 });
  const nodes = kind => byTest(body, 'ontology-reader-' + kind);
  const lid = () => nodes('case')[0];
  const chips = () => nodes('part').filter(p => p.dataset.role === 'chip');
  assert.equal(chips().length, 0);
  assert.equal(lid().getAttribute('aria-expanded'), 'false');
  for (const [type, clientY] of [['pointerdown', 400], ['pointermove', 280], ['pointerup', 280]]) {
    lid().dispatch(type, { type, button: 0, pointerId: 4, clientX: 200, clientY });
  }
  assert.equal(lid().getAttribute('aria-expanded'), 'true');
  assert.equal(chips().length, 3);
  click(chips().find(p => p.textContent.includes('CPU')));
  assert.match(nodes('position')[0].textContent, /CPU/);
  assert.match(nodes('table')[0].textContent, /같은 부품인지는 미확인/);
  assert.match(nodes('time')[2].textContent, /연결 미확인/);
  click(nodes('flip')[0]);
  assert.equal(nodes('flip')[0].getAttribute('aria-pressed'), 'true');
  assert.match(nodes('position')[0].textContent, /물리/);
  click(lid());
  assert.equal(chips().length, 0);
  assert.match(nodes('position')[0].textContent, /MacBook/);
  click(readerPart(body, 'part:' + deviceRef + '.macos'));
  assert.equal(nodes('table')[0].dataset.inside, 'true');
  click(nodes('home')[0]);
  assert.equal(nodes('table')[0].dataset.picked, 'false');
});

test('Reader draws the same layers when device, system and component concepts are renamed', async t => {
  const drawings = [];
  for (const rename of [false, true]) await t.test(rename ? 'unfamiliar concepts' : 'seed concepts', async t => {
    const graph = readerGraph();
    const present = graph.snapshots.find(s => s.timeSlice === 'present');
    graph.snapshots = [present];
    graph.nodes = graph.nodes.filter(n => !n.snapshotId || n.snapshotId === present.snapshotId);
    graph.occurrences = graph.occurrences.filter(o => o.snapshotId === present.snapshotId);
    graph.referenceEdges = graph.referenceEdges.filter(e => e.declaredBy === present.id);
    if (rename) {
      for (const [i, id] of ['macbook', 'macos', 'cpu', 'ram', 'disk'].entries()) {
        const conceptId = 'sample-unit-' + i, label = '시험 구성 ' + i;
        graph.nodes.push({ id: conceptId, type: 'canonical_concept', label });
        for (const row of graph.occurrences) if (row.conceptId === id) Object.assign(row, { conceptId, label });
      }
    }
    const { body } = await mountCard(t, { graph });
    click(byTest(body, 'ontology-reader-case')[0]);
    const table = byTest(body, 'ontology-reader-table')[0];
    assert.equal(table.dataset.shape, 'layers');
    assert.equal(table.dataset.ink, 'false');
    for (const layer of ['물리', '가상']) {
      const labels = findAll(table, n => n.children.length === 1 && n.children[0] === layer && !n.closest('.egd-reader-sr'));
      assert.equal(labels.length, 1, layer);
    }
    const part = suffix => readerPart(body, 'part:' + deviceRef + suffix);
    const virtual = part('.macos');
    assert.equal(virtual.dataset.layer, 'virtual');
    for (const suffix of ['', '.cpu', '.ram', '.disk']) {
      const physical = part(suffix);
      assert.equal(physical.dataset.layer, 'physical');
      if (suffix) assert.equal(physical.dataset.role, 'chip');
      assert.ok(Number.parseFloat(virtual.style.top) < Number.parseFloat(physical.style.top), suffix || deviceRef);
    }
    drawings.push(findAll(table, n => n.tagName === 'PATH').map(n => n.getAttribute('d')));
  });
  assert.deepEqual(drawings[1], drawings[0], 'changing names and concepts must not select a different silhouette');
});

test('Reader switches between same-named hosts and brings the fourth physical child onto its own host plane', async t => {
  const frame = { subjectId: 'room', snapshotId: 'room@present', timeSlice: 'present', status: 'observed' };
  const part = (refId, parentRef, conceptId, label, layer = 'physical') =>
    ({ ...frame, refId, parentRef, conceptId, label, layer });
  const children = ['b.1', 'b.2', 'b.3', 'b.4'];
  const graph = { schemaVersion: 3, mapV2: true, nodes: [], edges: [], referenceEdges: [],
    snapshots: [{ ...frame, id: 'room.record', rootRef: 'root' }],
    occurrences: [
      part('root', null, 'room', '작업실'),
      part('a', 'root', 'host', '장치'),
      part('a.guest', 'a', 'module', '모듈', 'virtual'),
      part('b', 'root', 'host', '장치'),
      ...children.map((ref, order) => ({ ...part(ref, 'b', 'module', '모듈'), order })),
    ] };
  const { body } = await mountCard(t, { graph, initial: { viewMode: 'list' } });
  const button = ref => readerPart(body, 'part:' + ref);
  const plane = () => byTest(body, 'ontology-reader-part').filter(p => p.closest('.egd-reader-plane'))
    .map(p => [p.dataset.readerKey, p.dataset.layer]);
  const physical = ref => ['part:part:' + ref, 'physical'];
  assert.deepEqual(plane(), [physical('a'), ['part:part:a.guest', 'virtual']]);
  click(button('b'));
  assert.deepEqual(plane(), [physical('b')]);
  assert.equal(button('b').getAttribute('aria-pressed'), 'true');
  const hatch = () => byTest(body, 'ontology-reader-case')[0];
  assert.equal(hatch().getAttribute('aria-expanded'), 'false');
  click(hatch());
  assert.equal(hatch().getAttribute('aria-expanded'), 'true');
  assert.deepEqual(plane(), ['b', 'b.1', 'b.2', 'b.3'].map(physical));
  click(button('b.4'));
  assert.equal(button('b.4').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(plane(), ['b', 'b.1', 'b.2', 'b.4'].map(physical));
  for (const ref of children) assert.equal(button(ref).dataset.layer, 'physical');
});

test('Reader resolves repeated names, layer, children and directed links at the selected time and place', async t => {
  const graph = readerGraph();
  const rack = 'future.server.computer.rack';
  const row = ref => graph.occurrences.find(o => o.refId === ref);
  // Reverse the encounter order of two equal names without moving the input rows.
  row(deviceRef + '.cpu').label = '모듈';
  Object.assign(row(deviceRef + '.ram'), { label: '모듈', order: 45 });
  // Both parent labels also coincide. Only the parent keys separate the two systems.
  row('server.second').label = 'MacBook';
  row('server.second.os').label = 'macOS';
  Object.assign(row(rack + '.cpu'), { label: '모듈', layer: 'virtual', relation: 'contains' });
  row(rack + '.ram').label = '모듈';
  graph.occurrences = graph.occurrences.filter(o => o.refId !== rack + '.disk');
  graph.referenceEdges.push({ id: 'sample-link', declaredBy: row(rack).snapshotDocId,
    sourceRef: rack + '.cpu', relation: 'runs_on', targetRef: rack });
  const plan = MapV2.buildOntologyHumanModel(graph, { subjectId: 'company-server' }).focusedTopic.reader.columns[2].frames[0];
  assert.equal(plan.byKey.get('part:' + rack + '.cpu').layer, 'virtual', 'the recorded layer overrides the concept type');
  const { body, card } = await mountCard(t, { graph });
  const nodes = kind => byTest(body, 'ontology-reader-' + kind);
  const part = ref => readerPart(body, 'part:' + ref);
  click(nodes('case')[0]);
  assert.match(part(deviceRef + '.ram').getAttribute('aria-label'), /모듈 · 1번째/);
  assert.match(part(deviceRef + '.cpu').getAttribute('aria-label'), /모듈 · 2번째/);
  assert.equal(part(deviceRef + '.cpu').dataset.layer, 'physical');
  const system = part(deviceRef + '.macos').textContent;
  assert.match(part(deviceRef + '.macos').getAttribute('aria-label'), /MacBook · 1번째/);
  assert.match(system, /macOS/);
  assert.doesNotMatch(system, /macOS\s*\d/);
  click(part(deviceRef + '.cpu'));
  assert.match(nodes('time')[2].textContent, /연결 미확인/);
  click(nodes('time')[2]);
  assert.equal(nodes('table')[0].dataset.ink, 'true');
  click(nodes('case')[0]);
  const chips = nodes('part').filter(n => n.dataset.role === 'chip');
  assert.deepEqual(chips.map(n => n.dataset.readerKey), ['part:part:' + rack + '.ram']);
  const planned = part(rack + '.cpu');
  assert.equal(planned.dataset.layer, 'virtual');
  assert.ok(Number.parseFloat(planned.style.top) < Number.parseFloat(part(rack + '.ram').style.top));
  for (const button of [planned, part(rack + '.ram')]) assert.doesNotMatch(button.textContent, /모듈\s*\d/);
  click(planned);
  const link = nodes('link').find(n => n.textContent.includes('실행 환경'));
  assert.match(link.textContent, /서버랙/);
  click(link);
  assert.equal(card._ontologyState._mapV2.reader.partKey, 'part:' + rack);
});

test('Reader switches time, drills to the correct occurrence, compares evidence and handles Escape without closing the map', async (t) => {
  const { body } = await mountCard(t, { graph: readerGraph(), width: 420 });
  const nodes = (kind) => byTest(body, 'ontology-reader-' + kind);
  const reader = () => byTest(body, 'ontology-reader')[0];
  const key = (name, target) => reader().dispatch('keydown', { key: name, target });
  const part = (match) => nodes('part').find((p) => match.test(p.textContent));
  assert.equal(reader().dataset.slice, 'present');
  assert.match(reader().textContent, /계획에서 바뀔 것/);
  assert.match(nodes('time')[1].textContent, /MacBook · macOS/);
  assert.match(nodes('time')[2].textContent, /서버랙 · Windows OS/);
  assert.equal(nodes('change').filter((n) => n.textContent.includes('CPU')).length, 1);
  assert.match(nodes('change').find((n) => n.textContent.includes('CPU')).textContent, /같은 항목인지는 미확인/);
  assert.doesNotMatch(reader().textContent, /견줄 기록이 없습니다/);
  click(part(/MacBook/));
  assert.match(nodes('position')[0].textContent, /MacBook/);
  click(part(/macOS/));
  assert.match(nodes('position')[0].textContent, /macOS/);
  assert.equal(nodes('place').length, 1);
  assert.match(nodes('place')[0].textContent, /회사 서버 › 컴퓨터 › 작업실 장치 › macOS 14/);
  click(nodes('place')[0]);
  assert.match(nodes('position')[0].textContent, /macOS 14/);
  key('Escape', nodes('back')[0]);
  assert.match(nodes('position')[0].textContent, /작업실 장치/);
  key('ArrowRight', nodes('time')[1]);
  assert.equal(reader().dataset.planned, 'true');
  assert.match(nodes('summary')[0].textContent, /계획/);
  assert.doesNotMatch(nodes('summary')[0].textContent, /아직 실제 아님|계획\s*·\s*계획/);
  const swap = nodes('change').find((n) => n.textContent.includes('교체'));
  assert.match(swap.textContent, /MacBook → 서버랙/);
  click(swap);
  assert.ok(nodes('change').some((n) => n.getAttribute('aria-expanded') === 'true'));
  assert.equal(nodes('evidence').length, 3);
  const before = nodes('evidence').find((n) => n.dataset.itemKey === 'part:present.server.computer.macbook');
  assert.ok(before);
  assert.ok(nodes('evidence').some((n) => n.dataset.itemKey === 'part:future.server.computer.rack'));
  click(before);
  assert.match(byTest(body, 'ontology-human-provenance')[0].textContent, /MacBook/);
  key('Escape', before);
  key('Escape', nodes('time')[2]);
  assert.equal(nodes('evidence').length, 1);
  click(nodes('time')[0]);
  assert.match(nodes('summary')[0].textContent, /이 시점의 기록이 없습니다/);
  assert.equal(nodes('part').length, 0);
  click(nodes('time')[1]);
  assert.ok(part(/MacBook/));
});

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
  assert.equal(debugToggle.textContent, '진단');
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

test('Reader pins stay with their source and expire when an inactive occurrence or the binding disappears', async t => {
  const graph = { schemaVersion: 3, mapV2: true, wikiReaderAvailable: true, nodes: [], edges: [],
    snapshots: [], occurrences: [], referenceEdges: [] };
  for (const subjectId of ['first', 'second']) {
    const rootRef = subjectId + '.root';
    const frame = { subjectId, snapshotId: subjectId + '@present', timeSlice: 'present', status: 'observed', layer: 'virtual' };
    graph.snapshots.push({ ...frame, id: subjectId + '.record', rootRef });
    graph.occurrences.push(
      { ...frame, refId: rootRef, parentRef: null, conceptId: 'project', label: subjectId },
      { ...frame, refId: subjectId + '.part', parentRef: rootRef, conceptId: 'tool', label: subjectId + ' tool' },
    );
  }
  // Deliberately identical keys in the personal and wiki projections.
  const view = { ...graph, readerOnly: true, readerEvidence: [] };
  let response = okRes(view);
  const { body } = await mountCard(t, {
    graph, initial: { viewMode: 'list' }, respond: url => url === wikiUrl && response,
  });
  const personal = kind => byTest(body.querySelectorAll('.egd-ontology-stage')[0], 'ontology-reader-' + kind);
  click(personal('part')[0]);
  click(personal('keep')[0]);
  const privatePin = personal('pin')[0].textContent;
  click(personal('other')[0]);
  assert.equal(personal('pin').length, 0);
  click(personal('return')[0]);
  assert.equal(personal('pin')[0].textContent, privatePin);
  const wiki = kind => byTest(wikiHost(body), 'ontology-reader-' + kind);
  const read = async key => { click(sourceButton(body, key)); await settled(); };
  await read('wiki');
  assert.equal(wiki('pin').length, 0);
  click(wiki('part')[0]);
  click(wiki('keep')[0]);
  click(wiki('other')[0]);
  assert.equal(wiki('pin').length, 0);
  response = okRes({ ...view, occurrences: view.occurrences.filter(p => !p.parentRef) });
  await read('refresh');
  response = okRes(view);
  await read('refresh');
  const changeTopic = () => click(wiki('subject').find(n => n.getAttribute('aria-pressed') === 'false'));
  changeTopic();
  assert.equal(wiki('pin').length, 0);
  assert.equal(personal('pin')[0].textContent, privatePin);
  if (!wiki('keep').length) click(wiki('part')[0]);
  click(wiki('keep')[0]);
  assert.equal(wiki('pin').length, 1);
  changeTopic();
  response = { ok: false, status: 403 };
  await read('refresh');
  assert.ok(sourceButton(body, 'failed'));
  response = okRes(view);
  await read('retry');
  assert.equal(wiki('pin').length, 0);
  changeTopic();
  assert.equal(wiki('pin').length, 0);
});

test('A detached undo cannot restore a private pin or a wiki occurrence hidden on refresh', async t => {
  let view = publicReaderWithDevice();
  const { body, card } = await mountCard(t, {
    graph: wikiSourceGraph(), initial: { viewMode: 'list' },
    respond: url => url === wikiUrl && okRes(view),
  });
  const stage = body.querySelectorAll('.egd-ontology-stage')[0];
  const personal = kind => byTest(stage, 'ontology-reader-' + kind);
  const wiki = kind => byTest(wikiHost(body), 'ontology-reader-' + kind);
  const remove = (nodes, label) => {
    click(nodes('part').find(n => n.textContent.includes(label)));
    click(nodes('keep')[0]);
    click(nodes('unpin')[0]);
    assert.equal(nodes('pin').length, 0);
    assert.equal(nodes('pin-undo').length, 1);
    return nodes('pin-undo')[0];
  };
  const personalUndo = remove(personal, 'MacBook');
  click(sourceButton(body, 'wiki'));
  await settled();
  click(personalUndo);
  assert.equal(card._ontologyState._mapV2.reader.pins.length, 0);
  assert.equal(wiki('pin-undo').length, 0);
  const wikiUndo = remove(wiki, deviceLabel);
  view = publicReaderWithDevice();
  view.occurrences.find(o => o.refId === deviceRef).prohibited = true;
  click(sourceButton(body, 'refresh'));
  await settled();
  click(wikiUndo);
  assert.equal(wiki('pin-undo').length, 0);
  assert.equal(wiki('pin').length, 0);
  assert.ok(!wikiHost(body).textContent.includes(deviceLabel));
  view = publicReaderWithDevice();
  click(sourceButton(body, 'refresh'));
  await settled();
  assert.ok(wiki('part').some(n => n.textContent.includes(deviceLabel)));
  assert.equal(wiki('pin-undo').length, 0);
  assert.equal(wiki('pin').length, 0);
  click(sourceButton(body, 'personal'));
  click(personalUndo);
  assert.equal(personal('pin-undo').length, 0);
  assert.equal(personal('pin').length, 0);
});

test('Workspace pieces use their own observation minute in the map, joined view and dial preview', async t => {
  const graph = { schemaVersion: 3, mapV2: true, readerOnly: true, nodes: [], edges: [],
    snapshots: [], occurrences: [], referenceEdges: [], readerEvidence: [] };
  // Local clock readings keep these expectations independent of the host time zone.
  const at = (minute, ms = 0) => new Date(2025, 11, 26, 21, minute, 0, ms).toISOString();
  for (const timeSlice of ['past', 'present']) {
    const past = timeSlice === 'past';
    const frame = { subjectId: 'workspace', snapshotId: 'workspace@' + timeSlice, timeSlice,
      status: past ? 'historical' : 'observed', layer: 'virtual' };
    const ref = key => timeSlice + '.' + key;
    const rootRef = ref('root');
    const evidenceAt = past ? at(10) : at(45, 141);
    graph.snapshots.push({ ...frame, id: ref('record'), rootRef, evidenceAt });
    graph.occurrences.push({ ...frame, refId: rootRef, parentRef: null, conceptId: 'system.dev-wiki', label: 'workspace-wiki-settings' });
    const part = (key, parent, proof) => {
      const refId = ref(key);
      graph.occurrences.push({ ...frame, refId, parentRef: ref(parent), conceptId: proof.feature,
        layer: key === 'host' ? 'physical' : 'virtual', label: key });
      graph.readerEvidence.push({ refId, snapshotId: frame.snapshotId, timeSlice, kind: 'observation', state: 'yes', ...proof });
    };
    const device = { provider: 'apple', environment: 'device', source: 'device', aspect: 'presence', at: past ? evidenceAt : at(25) };
    part('host', 'root', { ...device, target: 'mac15-4', feature: 'computer' });
    part('os', 'host', { ...device, target: 'macos', feature: 'operating-system', version: '14.2' });
    const setting = { feature: 'hooks', target: 'workspace-settings', source: 'inspection', environment: 'workspace', aspect: 'declaration' };
    part('codex', 'os', { ...setting, provider: 'codex', at: past ? at(5) : evidenceAt });
    part('antigravity', 'os', { ...setting, provider: 'antigravity', at: past ? evidenceAt : at(32) });
    const probe = { provider: 'codex', feature: 'hooks', version: '0.180.0', source: 'inspection', environment: 'session',
      observedCount: 6, expectedCount: 6, at: past ? at(8) : at(45, 127) };
    part('list', 'os', { ...probe, target: 'codex-hook-list', aspect: 'presence' });
    part('approval', 'list', { ...probe, target: 'codex-wiki-hooks', aspect: 'trust' });
    part('activation', 'list', { ...probe, target: 'codex-wiki-hooks', aspect: 'activation' });
  }
  const missing = { ...graph, readerEvidence: graph.readerEvidence.map(row =>
    row.refId === 'present.antigravity' ? { ...row, at: '' } : row) };
  const incomplete = MapV2.buildOntologyHumanModel(missing).focusedTopic.reader.columns[1].frames[0];
  assert.ok(incomplete.time);
  assert.equal(incomplete.byKey.get('part:present.antigravity').proof, null);
  const { body } = await mountCard(t, { graph, width: 320 });
  const node = kind => byTest(body, 'ontology-reader-' + kind)[0];
  const clocks = field => field.querySelectorAll('.egd-reader-piece-clock')
    .map(n => [n.closest('.egd-cut-piece').dataset.role, n.textContent]);
  assert.equal(node('table').dataset.shape, 'layers');
  assert.equal(node('table').dataset.presentation, 'workspace');
  for (const row of graph.occurrences.filter(o => o.timeSlice === 'present' && o.parentRef)) {
    const piece = readerPart(body, 'part:' + row.refId);
    assert.equal(piece.dataset.layer, row.layer);
    assert.equal(piece.dataset.role, row.label);
    assert.equal(findAll(piece, n => n.tagName === 'SVG').length, 0, row.refId);
  }
  const expected = [['host', '12.26 21:25 확인'], ['os', '12.26 21:25 확인'], ['antigravity', '12.26 21:32 확인']];
  assert.deepEqual(clocks(node('field')), expected);
  click(node('match'));
  assert.deepEqual(clocks(node('field')), expected);
  const dial = node('dial');
  const drag = (type, clientX) => dial.dispatch(type, { type, clientX, clientY: 0, pointerId: 1, button: 0 });
  drag('pointerdown', 680);
  drag('pointermove', 0);
  assert.deepEqual(clocks(node('temporary')), [['codex', '12.26 21:05 확인'], ['list', '12.26 21:08 확인']]);
  drag('pointercancel', 0);
  assert.deepEqual(clocks(node('field')), expected);
});

async function readerDestinations(t, moduleName = '모듈') {
  const graph = { schemaVersion: 3, mapV2: true, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] };
  for (const [timeSlice, status] of [['past', 'historical'], ['present', 'observed'], ['future', 'planned']]) {
    const frame = { subjectId: 'room', snapshotId: 'room@' + timeSlice, timeSlice, status };
    const ref = key => timeSlice + '.' + key;
    graph.snapshots.push({ ...frame, id: ref('record'), rootRef: ref('root') });
    const add = (key, parent, conceptId, label, order, layer = 'physical') => graph.occurrences.push({
      ...frame, refId: ref(key), parentRef: parent && ref(parent), conceptId, label, order, layer,
    });
    add('root', null, 'room', '작업실', 0);
    add('left', 'root', 'host', '장치', 1);
    // Local order differs from both input order and the spelling of the keys.
    if (timeSlice === 'present') add('left.b', 'left', 'module', moduleName, 3, 'virtual');
    add('left.c', 'left', 'module', moduleName, 1, 'virtual');
    if (timeSlice !== 'future') add('left.a', 'left', 'module', moduleName, 2, 'virtual');
    if (timeSlice === 'present') {
      add('right', 'root', 'host', '장치', 2);
      add('right.a', 'right', 'module', moduleName, 1, 'virtual');
    }
  }
  const { body, card } = await mountCard(t, { graph, initial: { viewMode: 'list' } });
  const nodes = type => byTest(body, 'ontology-reader-' + type);
  const part = ref => readerPart(body, 'part:' + ref);
  const selected = ref => {
    assert.equal(card._ontologyState._mapV2.reader.partKey, 'part:' + ref);
    assert.equal(byTest(body, 'ontology-reader')[0].dataset.slice, ref.split('.')[0]);
    assert.equal(part(ref).getAttribute('aria-pressed'), 'true');
  };
  const postcard = (slice, name, parent) => {
    const matches = nodes('postcard').filter(p => p.dataset.slice === slice &&
      p.querySelectorAll('.egd-reader-destination')[0].textContent === name &&
      (!parent || p.getAttribute('aria-label').includes(parent)));
    assert.equal(matches.length, 1, slice + ' ' + name);
    const [button] = matches;
    for (const attr of ['aria-label', 'title']) {
      assert.ok(button.getAttribute(attr)?.includes(name), attr + ' ' + name);
      if (parent) assert.ok(button.getAttribute(attr).includes(parent), attr + ' ' + parent);
    }
    return button;
  };
  const group = (slice, keys) => {
    const plane = part(slice + '.left.c').closest('.egd-reader-plane');
    assert.deepEqual(plane.querySelectorAll('.egd-reader-place-group').map(n => n.textContent), [moduleName]);
    for (const [i, key] of keys.entries()) {
      const mark = part(slice + '.left.' + key);
      const ordinal = (i + 1) + '번째';
      assert.deepEqual(mark.querySelectorAll('.egd-reader-inscription').map(n => n.textContent), [ordinal]);
      const address = mark.getAttribute('aria-label');
      assert.ok(address.includes(moduleName + ' · ' + ordinal), address);
      if (slice === 'present') assert.match(address, /장치 · 1번째/);
    }
  };
  click(part('present.left.c'));
  return { nodes, part, selected, postcard, group };
}

test('Reader destination cards and text links retain the scene ordinals after excluding the selected first sibling', async t => {
  const { nodes, selected, postcard, group } = await readerDestinations(t);
  const origin = 'present.left.c';
  const siblings = [['present.left.a', '2번째'], ['present.left.b', '3번째']];
  const visibleText = node => {
    if (typeof node === 'string') return node;
    if (node.hidden || node.classList.contains('egd-reader-sr')) return '';
    return node.children.map(visibleText).join('');
  };
  const ticket = () => visibleText(nodes('position')[0].closest('.egd-reader-ticket'));
  selected(origin);
  group('present', ['c', 'a', 'b']);
  assert.match(ticket(), /1번째/);
  for (const [ref, ordinal] of [...siblings, ['past.left.a', '2번째'], ['future.left.c', null]]) {
    const name = ordinal ? '모듈 · ' + ordinal : '모듈';
    click(nodes('other')[0]);
    assert.equal(nodes('postcard').length, 6);
    assert.ok(!nodes('postcard').some(p => p.dataset.slice === 'present' && p.textContent.includes('모듈 · 1번째')));
    const slice = ref.split('.')[0];
    click(postcard(slice, name, slice === 'present' ? '장치 · 1번째' : '장치'));
    selected(ref);
    if (slice === 'past') group('past', ['c', 'a']);
    if (ordinal) assert.ok(ticket().includes(ordinal), name);
    const [back] = nodes('return');
    assert.match(back.getAttribute('aria-label'), /돌아가기/);
    assert.match(back.getAttribute('aria-label'), /모듈 · 1번째/);
    click(back);
    selected(origin);
  }

  click(nodes('appearance')[0]);
  const place = (ref, name) => {
    const link = nodes('place').find(node => node.dataset.readerKey === 'place:part:' + ref);
    const address = '장치 · 1번째 › ' + name;
    assert.ok(link?.textContent.includes(address), address);
    assert.ok(link.getAttribute('title').includes(address), address);
    return link;
  };
  for (const [ref, ordinal] of siblings) {
    const name = '모듈 · ' + ordinal;
    click(place(ref, name));
    assert.equal(nodes('box')[0].dataset.itemKey, 'part:' + ref);
    assert.ok(nodes('position')[0].textContent.includes(name), name);
    click(place(origin, '모듈 · 1번째'));
    assert.equal(nodes('box')[0].dataset.itemKey, 'part:' + origin);
    assert.match(nodes('position')[0].textContent, /모듈 · 1번째/);
  }
});

test('Reader destination keeps a numeric suffix in the recorded name distinct from its sibling ordinal', async t => {
  const { nodes, part, selected, postcard, group } = await readerDestinations(t, '모듈 2');
  group('present', ['c', 'a', 'b']);
  click(nodes('other')[0]);
  assert.ok(postcard('present', '모듈 2 · 2번째', '장치 · 1번째'));
  click(postcard('future', '모듈 2'));
  selected('future.left.c');
  const mark = part('future.left.c');
  assert.equal(mark.querySelectorAll('.egd-reader-inscription')[0].textContent, '모듈 2');
  assert.doesNotMatch(mark.getAttribute('aria-label'), /번째/);
  assert.match(nodes('return')[0].getAttribute('aria-label'), /모듈 2 · 1번째/);
  click(nodes('return')[0]);
  selected('present.left.c');
});

test('Reader destination previews distinguish like-named parents and never light a visible namesake for another place', async t => {
  const { nodes, part, selected, postcard } = await readerDestinations(t);
  click(nodes('other')[0]);
  const local = postcard('present', '모듈 · 2번째', '장치 · 1번째');
  const elsewhere = postcard('present', '모듈', '장치 · 2번째');
  const earlier = postcard('past', '모듈 · 2번째');
  const highlighted = () => nodes('part').filter(p =>
    (p.dataset.placePreview ?? p.getAttribute('data-place-preview')) === 'true').map(p => p.dataset.readerKey);
  for (const [enter, leave] of [['focus', 'blur'], ['pointerenter', 'pointerleave']]) {
    for (const target of [local, elsewhere, earlier]) {
      target.dispatch(enter, { type: enter });
      assert.deepEqual(highlighted(), target === local ? [part('present.left.a').dataset.readerKey] : []);
      selected('present.left.c');
      target.dispatch(leave, { type: leave });
      assert.deepEqual(highlighted(), []);
    }
  }
  click(elsewhere);
  selected('present.right.a');
  const single = part('present.right.a');
  assert.equal(single.querySelectorAll('.egd-reader-inscription')[0].textContent, '모듈');
  assert.match(single.getAttribute('aria-label'), /장치 · 2번째/);
  assert.equal(single.closest('.egd-reader-plane').querySelectorAll('.egd-reader-place-group').length, 0);
  click(nodes('return')[0]);
  selected('present.left.c');
});

async function readerDestinationMenu(t) {
  const { nodes, selected, postcard } = await readerDestinations(t);
  click(nodes('other')[0]);
  const past = postcard('past', '모듈 · 2번째');
  const future = postcard('future', '모듈');
  const preview = (slice = 'present', armed = null) => {
    selected('present.left.c');
    const [stage] = nodes('table')[0].querySelectorAll('.egd-reader-place-stage');
    assert.equal(stage.dataset.showing, slice === 'present' ? 'origin' : 'destination');
    const marks = stage.querySelectorAll('.egd-reader-mark');
    const picked = marks.filter(mark => mark.dataset.placePreview === 'true');
    const groups = stage.querySelectorAll('.egd-reader-place-group').map(n => n.textContent);
    const [caption] = stage.querySelectorAll('.egd-reader-place-caption');
    assert.ok(caption.textContent.startsWith(slice === 'present' ? '선택한 위치' : '미리 보기'));
    assert.deepEqual(groups, slice === 'future' ? [] : ['모듈']);
    const target = { past: '2번째', future: '모듈' }[slice];
    assert.deepEqual(picked.map(mark => [mark.dataset.layer, mark.textContent]), target ? [['virtual', target]] : []);
    const modules = marks.filter(mark => mark.dataset.layer === 'virtual');
    assert.deepEqual(modules.map(mark => mark.textContent), {
      past: ['1번째', '2번째'], present: ['1번째', '2번째', '3번째'], future: ['모듈'],
    }[slice]);
    for (const option of nodes('postcard')) {
      const [go] = option.querySelectorAll('.egd-reader-go-place');
      assert.equal(go.hidden, option !== armed, option.textContent);
    }
  };
  preview();
  return { nodes, selected, past, future, preview };
}

test('Reader destination focus and mouse previews restore the original layers without moving the selection', async t => {
  const { past, future, preview } = await readerDestinationMenu(t);
  past.dispatch('focus');
  preview('past');
  past.dispatch('blur');
  preview();
  future.dispatch('pointerenter', { pointerType: 'mouse' });
  preview('future');
  future.dispatch('pointerleave', { pointerType: 'mouse' });
  preview();
});

test('Reader destination touch arms only the last tapped row and commits on its second tap', async t => {
  const { nodes, selected, past, future, preview } = await readerDestinationMenu(t);
  const tap = option => option.dispatch('click', { pointerType: 'touch', detail: 1 });
  tap(past);
  preview('past', past);
  tap(future);
  preview('future', future);
  tap(past);
  preview('past', past);
  tap(past);
  selected('past.left.a');
  assert.equal(nodes('postcard').length, 0);
  click(nodes('return')[0]);
  selected('present.left.c');
});

test('Reader destination keyboard activation commits immediately even after a different touch preview', async t => {
  const { nodes, selected, past, future, preview } = await readerDestinationMenu(t);
  past.dispatch('click', { pointerType: 'touch', detail: 1 });
  preview('past', past);
  future.dispatch('focus');
  preview('future');
  future.dispatch('click', { detail: 0 });
  selected('future.left.c');
  assert.equal(nodes('postcard').length, 0);
});

test('Reader destination keeps the original scene across subjects and separates identical addresses by parent', async t => {
  const graph = { schemaVersion: 3, mapV2: true, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] };
  for (const subjectId of ['home', 'away']) {
    const frame = { subjectId, snapshotId: subjectId + '@present', timeSlice: 'present', status: 'observed' };
    const ref = key => subjectId + '.' + key;
    graph.snapshots.push({ ...frame, id: ref('record'), rootRef: ref('root'), evidenceAt: '2025-04-02T04:00:00.000Z' });
    const add = (key, parent, conceptId, label, layer = 'physical') => graph.occurrences.push({
      ...frame, refId: ref(key), parentRef: parent && ref(parent), conceptId, label, layer,
    });
    add('root', null, 'room', subjectId === 'home' ? '작업실' : '시험실');
    for (const host of subjectId === 'home' ? ['a'] : ['a', 'b']) {
      add(host, 'root', 'host', subjectId === 'home' ? '작업 장치' : '시험 장치');
      for (const n of [1, 2]) add(host + '.' + n, host, 'module', '모듈', 'virtual');
    }
  }
  const { body } = await mountCard(t, { graph, initial: { viewMode: 'list' } });
  const topic = id => byTest(body, 'ontology-human-topic').find(n => n.dataset.subjectId === id);
  const nodes = kind => byTest(body, 'ontology-reader-' + kind);
  const part = ref => readerPart(body, 'part:' + ref);
  const second = address => nodes('postcard').find(p => p.getAttribute('aria-label').includes(address) &&
    p.getAttribute('aria-label').includes('모듈 · 2번째') && p.textContent.includes('모듈 · 2번째'));
  const atHome = () => {
    assert.equal(topic('home').getAttribute('aria-selected'), 'true');
    assert.equal(part('home.a.1').getAttribute('aria-pressed'), 'true');
  };
  click(topic('home'));
  click(part('home.a.1'));
  click(nodes('other')[0]);
  const table = nodes('table')[0];
  const heads = table.querySelectorAll('.egd-reader-address-head').map(n => n.textContent);
  assert.equal(heads.length, 3);
  for (const name of ['시험 장치 · 1번째', '시험 장치 · 2번째']) {
    assert.equal(heads.filter(text => text.includes(name)).length, 1);
    assert.ok(second(name));
  }
  const stage = () => table.querySelectorAll('.egd-reader-place-stage')[0];
  const original = stage().textContent;
  assert.match(original, /작업 장치/);
  second('작업 장치').dispatch('focus');
  assert.equal(stage().dataset.showing, 'destination');
  second('시험 장치 · 2번째').dispatch('pointerenter', { pointerType: 'mouse' });
  assert.equal(stage().dataset.showing, 'origin');
  assert.equal(stage().textContent, original);
  assert.ok(table.querySelectorAll('.egd-reader-mark').every(mark => mark.dataset.placePreview !== 'true'));
  atHome();
  click(nodes('dismiss')[0]);
  assert.equal(nodes('postcard').length, 0);
  atHome();
  for (const [address, ref] of [['시험 장치 · 2번째', 'away.b.2'], ['시험 장치 · 1번째', 'away.a.2']]) {
    click(nodes('other')[0]);
    click(second(address));
    assert.equal(topic('away').getAttribute('aria-selected'), 'true');
    assert.equal(part(ref).getAttribute('aria-pressed'), 'true');
    assert.ok(part(ref).getAttribute('aria-label').includes(address));
    assert.match(nodes('return')[0].getAttribute('aria-label'), /모듈 · 1번째/);
    click(nodes('return')[0]);
    atHome();
  }
});

async function readerTimePath(t, scenario) {
  const graph = { schemaVersion: 3, mapV2: true, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] };
  for (const [timeSlice, status, key, prior] of [
    ['past', 'historical', 'a', null],
    ['present', scenario === 'hidden' ? 'superseded' : 'observed', 'b', 'past'],
    ['future', 'planned', 'c', 'present'],
  ]) {
    const frame = { subjectId: 'room', snapshotId: 'room@' + timeSlice, timeSlice, status, layer: 'virtual' };
    const rootRef = timeSlice + '.root';
    graph.snapshots.push({ ...frame, id: timeSlice + '.record', rootRef, continuesFrom: prior && 'room@' + prior });
    graph.occurrences.push(
      { ...frame, refId: rootRef, parentRef: null, conceptId: 'room', label: '작업실' },
      { ...frame, refId: key, parentRef: rootRef, conceptId: key === 'a' ? 'old' : 'new', label: '모듈 ' + key.toUpperCase() },
    );
    if ((key === 'a' && scenario === 'merge') || (key === 'c' && scenario === 'split')) {
      graph.occurrences.push({ ...frame, refId: 'other', parentRef: rootRef, conceptId: 'other', label: '다른 모듈' });
    }
  }
  const link = (sourceRef, targetRef, relation, slice) => graph.referenceEdges.push({
    id: sourceRef + '.' + targetRef, declaredBy: slice + '.record', sourceRef, targetRef, relation,
  });
  link('a', 'b', 'replaced_by', 'present');
  link('b', 'c', 'continues_as', 'future');
  if (scenario === 'merge') link('other', 'b', 'replaced_by', 'present');
  if (scenario === 'split') link('b', 'other', 'replaced_by', 'future');
  const { body } = await mountCard(t, { graph, initial: { viewMode: 'list' } });
  const nodes = kind => byTest(body, 'ontology-reader-' + kind);
  const part = key => readerPart(body, 'part:' + key);
  const jump = key => nodes('dial')[0].dispatch('keydown', { key });
  assert.equal(nodes('dial')[0].getAttribute('aria-valuemax'), '2');
  if (scenario === 'hidden') {
    click(byTest(body, 'ontology-human-toggle-superseded')[0]);
    assert.equal(nodes('dial')[0].getAttribute('aria-valuemax'), '1');
    assert.doesNotMatch(nodes('table')[0].textContent, /모듈 B/);
  }
  jump('Home');
  click(part('a'));
  assert.equal(part('a').getAttribute('aria-pressed'), 'true');
  return { nodes, part, jump };
}

test('Reader time path blocks a split, a merge or a hidden intermediate record in either direction', async t => {
  for (const scenario of ['split', 'merge', 'hidden']) await t.test(scenario, async t => {
    const { nodes, part, jump } = await readerTimePath(t, scenario);
    for (const [key, slice, target, col] of [['End', 'future', 'c', 2], ['Home', 'past', 'a', 0]]) {
      if (key === 'Home') click(part('c'));
      assert.match(nodes('time')[col].textContent, /연결 미확인/);
      jump(key);
      const table = nodes('table')[0];
      assert.equal(table.dataset.slice, slice);
      assert.equal(table.dataset.picked, 'false');
      assert.equal(part(target).getAttribute('aria-pressed'), 'false');
      assert.equal(table.querySelectorAll('.egd-reader-cord').length, 0);
      const transitions = table.closest('.egd-ontology-reader').querySelectorAll('.egd-reader-transition');
      assert.ok(transitions.every(row => !row.textContent.includes('→')));
      assert.equal(nodes('journey').length, 0);
      assert.equal(nodes('waypoint').length, 0);
    }
  });
});

test('Reader time path reports replacement then continuation in chronological order for End and Home', async t => {
  const { nodes, part, jump } = await readerTimePath(t);
  for (const [key, target] of [['End', 'c'], ['Home', 'a']]) {
    jump(key);
    assert.equal(part(target).getAttribute('aria-pressed'), 'true');
    const journey = nodes('journey');
    assert.equal(journey.length, 1);
    assert.match(journey[0].textContent, /과거.*교체.*현재.*이어짐.*계획/s);
    const [waypoint] = nodes('waypoint');
    assert.match(waypoint.getAttribute('aria-label'), /모듈 B/);
    click(waypoint);
    assert.equal(part('b').getAttribute('aria-pressed'), 'true');
    click(nodes('journey-back')[0]);
    assert.equal(part(target).getAttribute('aria-pressed'), 'true');
  }
});

test('Unified reader keeps one three-stop slider and returns from a waypoint after flipping or pinning its note', async t => {
  const { nodes, part, jump } = await readerTimePath(t);
  const one = kind => {
    const matches = nodes(kind);
    assert.equal(matches.length, 1, kind);
    return matches[0];
  };
  const at = key => {
    const journey = one('journey'), dial = one('dial');
    assert.ok(byTest(journey, 'ontology-reader-dial').includes(dial));
    assert.deepEqual(journey.querySelectorAll('.egd-reader-step-clock').map(node => node.textContent),
      ['과거', '현재', '계획']);
    assert.equal(dial.getAttribute('role'), 'slider');
    assert.equal(dial.getAttribute('aria-valuemax'), '2');
    assert.equal(dial.getAttribute('aria-valuenow'), { a: '0', b: '1', c: '2' }[key]);
    assert.equal(part(key).getAttribute('aria-pressed'), 'true');
    assert.equal(nodes('journey-back').length, key === 'b' ? 1 : 0);
  };
  for (const [direction, destination, action] of [['End', 'c', 'flip'], ['Home', 'a', 'keep']]) {
    jump(direction);
    at(destination);
    click(one('waypoint'));
    at('b');
    click(one(action));
    assert.equal(one(action).getAttribute('aria-pressed'), 'true');
    at('b');
    click(one('journey-back'));
    at(destination);
  }
});

test('Unified reader drops the previous return when the dial or the chosen occurrence changes', async t => {
  const { nodes, part, jump } = await readerTimePath(t);
  jump('End');
  for (const action of ['dial', 'other']) {
    // From C, visit B on the way to A. Both new actions choose C independently.
    jump('Home');
    assert.equal(part('a').getAttribute('aria-pressed'), 'true');
    click(nodes('waypoint')[0]);
    assert.equal(part('b').getAttribute('aria-pressed'), 'true');
    assert.equal(nodes('journey-back').length, 1);
    if (action === 'dial') jump('ArrowRight');
    else click(nodes('other')[0]);
    assert.equal(part('c').getAttribute('aria-pressed'), 'true');
    assert.equal(nodes('journey-back').length, 0);
  }
  click(nodes('return')[0]);
  assert.equal(part('b').getAttribute('aria-pressed'), 'true');
  assert.equal(nodes('journey-back').length, 0);
});
