// Wave 47: Real End-to-End Ontology World / Subject Card / Provenance Inspector VPC Provenance Badges
// Tests EGDeskOntologyMapV2.sys.mjs + surface/EGDeskSurfaceOntology.mjs (unit, XSS, fake-DOM, real SQLite store E2E).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import {
  openVpcSessionRegistry,
  OWNER_HOST_ID,
  VPC_ISOLATION_NOTICE,
  VPC_PURGED_SOURCE_NOTICE,
} from '../helper/egdesk-vpc-session.mjs';
import {
  proposeOntologyFactFromVpc,
  resolveVpcOntologySource,
} from '../helper/egdesk-vpc-ontology-bridge.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
const { renderVpcProvenanceChip } = createOntologyZone({}).spawnOntologyMapCard;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));

const PROFILE = 'a'.repeat(64);
const TOKEN = 'b'.repeat(64);
const okRes = (body) => ({
  ok: true,
  status: 200,
  json: async () => body,
  headers: { get: (n) => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
});
const settled = () => new Promise((r) => setTimeout(r, 20));

// ---- Bubbling Fake DOM with strict innerHTML XSS trap ----
class FakeClassList {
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

class FakeElement {
  constructor(tag, props = {}, children = [], ownerDocument = null) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.dataset = {};
    this.style = {};
    this.className = '';
    this.classList = new FakeClassList(this);
    this.listeners = new Map();
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.clientWidth = 760;
    this.hidden = false;
    this.isConnected = true;
    this.value = '';
    this.focused = false;
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') this.className = String(v);
      else if (k === 'data') Object.assign(this.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(this.style, v);
      else if (k.startsWith('on') && typeof v === 'function') this.addEventListener(k.slice(2).toLowerCase(), v);
      else this.setAttribute(k, v === true ? '' : String(v));
    }
    for (const child of children.flat()) this.appendChild(child);
  }
  set innerHTML(_v) {
    throw new Error('XSS_VIOLATION: innerHTML must never be used');
  }
  get innerHTML() { return ''; }
  set textContent(v) { this.children = v == null || v === '' ? [] : [String(v)]; }
  get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) {
    if (c == null || c === false) return c;
    if (typeof c === 'object') c.parentNode = this;
    this.children.push(c);
    return c;
  }
  insertBefore(c, ref) {
    if (c == null || c === false) return c;
    if (typeof c === 'object') c.parentNode = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, c);
    else this.children.push(c);
    return c;
  }
  append(...cs) { cs.forEach((c) => this.appendChild(c)); }
  remove() {
    if (!this.parentNode) return;
    const i = this.parentNode.children.indexOf(this);
    if (i >= 0) this.parentNode.children.splice(i, 1);
    this.parentNode = null;
  }
  setAttribute(k, v) {
    const val = String(v);
    this.attrs[k] = val;
    if (k === 'hidden') this.hidden = true;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = val;
    }
  }
  removeAttribute(k) {
    delete this.attrs[k];
    if (k === 'hidden') this.hidden = false;
  }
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
    const type = ev?.type || '';
    if (!type) return true;
    let stopped = false;
    const origStop = typeof ev.stopPropagation === 'function' ? ev.stopPropagation.bind(ev) : null;
    const wrapped = ev && typeof ev === 'object' ? ev : { type };
    if (!Object.getOwnPropertyDescriptor(wrapped, 'target')?.get) {
      try { wrapped.target = this; } catch { /* native CustomEvent */ }
    }
    wrapped.stopPropagation = () => { stopped = true; origStop?.(); };
    wrapped.preventDefault ??= () => {};
    let cur = this;
    while (cur) {
      for (const fn of [...(cur.listeners?.get(type) || [])]) {
        fn(wrapped);
      }
      if (stopped || wrapped.bubbles !== true) break;
      cur = cur.parentNode || null;
    }
    return true;
  }
  dispatch(t, ev = {}) {
    const eventObj = { type: t, bubbles: true, ...ev };
    return this.dispatchEvent(eventObj);
  }
  focus() { this.focused = true; }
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
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function makeFakeDocument() {
  const doc = {
    defaultView: { CustomEvent },
    addEventListener() {},
    removeEventListener() {},
    createElement(tag) {
      return new FakeElement(tag, {}, [], doc);
    },
  };
  return doc;
}

function findAll(root, pred, out = []) {
  if (!root || typeof root !== 'object') return out;
  if (pred(root)) out.push(root);
  for (const c of root.children || []) findAll(c, pred, out);
  return out;
}

const byTest = (root, id) => findAll(root, (n) => n.dataset?.testid === id);
const byClass = (root, cls) => findAll(root, (n) => n.classList?.contains(cls));
const clickEl = (node) => node.dispatch('click', { bubbles: true });

function makeSyntheticVpcGraph({ includeVpcSources = true } = {}) {
  const convOwner = '11b2413d-6d1e-74e1-a6ce-56dc925f78a1';
  const ansOwner = `${convOwner}/11b2413d-7355-71e0-bc29-67ee96efba11`;
  const graph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      { id: 'proj-alpha', type: 'world_subject', label: '알파 배포 프로젝트', layer: 'virtual' },
      { id: 'fact-owner', type: 'fact', about: 'proj-alpha', label: '배포 일정', value: '금요일 오후 3시 배포 확정', timeSlice: 'present' },
      { id: 'fact-vpc-active', type: 'fact', about: 'proj-alpha', label: 'QA 응답 속도', value: 'p95 레이턴시 42ms 확인', timeSlice: 'present', scope: { agentProfileId: 'qa-bot', agentLabel: 'QA 알파' } },
      { id: 'fact-vpc-archived', type: 'fact', about: 'proj-alpha', label: '스테이징 점검', value: '메모리 누수 없음 확인', timeSlice: 'present', scope: { agentProfileId: 'qa-bot', agentLabel: '보관 QA' } },
      { id: 'fact-vpc-purged', type: 'fact', about: 'proj-alpha', label: '구버전 로그 요약', value: '에러율 0.1% 미만 유지', timeSlice: 'present', scope: { agentProfileId: 'qa-bot', agentLabel: '정리된 QA' } },
      { id: 'fact-vpc-xss', type: 'fact', about: 'proj-alpha', label: 'XSS 검증 메모', value: '텍스트 이스케이프 확인', timeSlice: 'present', scope: { agentProfileId: 'qa-bot', agentLabel: 'XSS 테스트' } },
    ],
    edges: [
      { id: 'e1', source: 'fact-owner', target: 'proj-alpha', relation: 'about', kind: 'fact' },
      { id: 'e2', source: 'fact-vpc-active', target: 'proj-alpha', relation: 'about', kind: 'fact' },
      { id: 'e3', source: 'fact-vpc-archived', target: 'proj-alpha', relation: 'about', kind: 'fact' },
      { id: 'e4', source: 'fact-vpc-purged', target: 'proj-alpha', relation: 'about', kind: 'fact' },
      { id: 'e5', source: 'fact-vpc-xss', target: 'proj-alpha', relation: 'about', kind: 'fact' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [
      {
        changeId: 'chg-owner-1',
        kind: 'fact_note',
        at: '2026-12-17T00:10:00.000Z',
        aboutConceptId: 'proj-alpha',
        added: [{ collection: 'nodes', key: 'fact-owner', record: { id: 'fact-owner', type: 'fact' } }],
        changes: [],
        provenance: {
          originHost: OWNER_HOST_ID,
          resourceHost: OWNER_HOST_ID,
          conversationId: convOwner,
          answerId: ansOwner,
          roomName: '배포 회의방',
          evidence: [{ turnId: 'turn-owner-1', quote: '금요일 오후 3시 배포 확정하자.' }],
        },
      },
      {
        changeId: 'chg-vpc-active-1',
        kind: 'fact_note',
        at: '2026-12-17T00:20:00.000Z',
        aboutConceptId: 'proj-alpha',
        added: [{ collection: 'nodes', key: 'fact-vpc-active', record: { id: 'fact-vpc-active', type: 'fact' } }],
        changes: [],
        provenance: {
          confirmationId: 'vpc-onto-qa-alpha-r1-1',
          originHost: 'vpc:qa-alpha',
          resourceHost: OWNER_HOST_ID,
          agentProfileId: 'qa-bot',
          leaseId: 'lease-alpha-01',
          leaseRevision: 2,
          transcriptRef: { threadId: 'thr-qa-alpha-01', seq: 4 },
          recordKind: 'vpc_verified_observation',
          candidateOnly: false,
          isolationNotice: VPC_ISOLATION_NOTICE,
          evidence: [{ turnId: 'vpc-t-1', quote: '벤치마크 p95 레이턴시 42ms 측정됨.' }],
        },
      },
      {
        changeId: 'chg-vpc-archived-1',
        kind: 'fact_note',
        at: '2026-12-17T00:25:00.000Z',
        aboutConceptId: 'proj-alpha',
        added: [{ collection: 'nodes', key: 'fact-vpc-archived', record: { id: 'fact-vpc-archived', type: 'fact' } }],
        changes: [],
        provenance: {
          confirmationId: 'vpc-onto-qa-arch-r1-1',
          originHost: 'vpc:qa-archived',
          resourceHost: OWNER_HOST_ID,
          agentProfileId: 'qa-bot',
          leaseId: 'lease-arch-01',
          leaseRevision: 1,
          transcriptRef: { threadId: 'thr-qa-arch-02', seq: 9 },
          recordKind: 'vpc_candidate_observation',
          candidateOnly: true,
        },
      },
      {
        changeId: 'chg-vpc-purged-1',
        kind: 'fact_note',
        at: '2026-12-17T00:30:00.000Z',
        aboutConceptId: 'proj-alpha',
        added: [{ collection: 'nodes', key: 'fact-vpc-purged', record: { id: 'fact-vpc-purged', type: 'fact' } }],
        changes: [],
        provenance: {
          confirmationId: 'vpc-onto-qa-purged-r1-1',
          originHost: 'vpc:qa-purged',
          resourceHost: OWNER_HOST_ID,
          agentProfileId: 'qa-bot',
          leaseId: 'lease-purged-01',
          leaseRevision: 3,
          transcriptRef: { threadId: 'thr-qa-purged-03', seq: 11 },
          recordKind: 'vpc_verified_observation',
          candidateOnly: false,
          evidence: [{ turnId: 'vpc-t-3', quote: '정리된 대화 원문은 노출되면 안 됨' }],
        },
      },
      {
        changeId: 'chg-vpc-xss-1',
        kind: 'fact_note',
        at: '2026-12-17T00:35:00.000Z',
        aboutConceptId: 'proj-alpha',
        added: [{ collection: 'nodes', key: 'fact-vpc-xss', record: { id: 'fact-vpc-xss', type: 'fact' } }],
        changes: [],
        provenance: {
          confirmationId: 'vpc-onto-qa-xss-r1-1',
          originHost: 'vpc:qa-xss.1',
          resourceHost: OWNER_HOST_ID,
          agentProfileId: 'qa-bot',
          leaseId: 'lease-xss-01',
          leaseRevision: 1,
          transcriptRef: { threadId: 'thr-qa-xss-01', seq: 1 },
          recordKind: 'vpc_verified_observation',
          candidateOnly: false,
        },
      },
    ],
  };

  if (includeVpcSources) {
    graph.vpcSources = {
      'vpc:qa-alpha': {
        originHost: 'vpc:qa-alpha',
        resourceHost: OWNER_HOST_ID,
        status: 'active',
        notice: null,
        label: 'QA 알파',
        purgedAt: null,
        archivedAt: null,
      },
      'vpc:qa-archived': {
        originHost: 'vpc:qa-archived',
        resourceHost: OWNER_HOST_ID,
        status: 'archived',
        notice: null,
        label: null,
        purgedAt: null,
        archivedAt: 1765931100000,
      },
      'vpc:qa-purged': {
        originHost: 'vpc:qa-purged',
        resourceHost: OWNER_HOST_ID,
        status: 'purged',
        notice: VPC_PURGED_SOURCE_NOTICE,
        label: '정리된 QA',
        purgedAt: 1765931400000,
        archivedAt: null,
      },
      'vpc:qa-xss.1': {
        originHost: 'vpc:qa-xss.1',
        resourceHost: OWNER_HOST_ID,
        status: 'active',
        notice: null,
        label: 'QA <img src=x onerror=alert(1)>',
        purgedAt: null,
        archivedAt: null,
      },
    };
  }
  return { graph, convOwner, ansOwner };
}

async function mountOntologyCard(t, { graph, worldLoopOn = true, openSource = null, openVpcSource = null, width = 760 }) {
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const fakeDoc = makeFakeDocument();
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    return okRes(graph);
  };
  const identity = new FakeElement('div', {}, [], fakeDoc);
  const body = new FakeElement('div', {}, [], fakeDoc);
  body.clientWidth = width;
  const root = new FakeElement('div', { class: 'egd-ontology-card' }, [], fakeDoc);
  root.clientWidth = width;
  root.appendChild(body);
  const cleanup = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const node = new FakeElement(tag, props, c, fakeDoc);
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
      humanMapOn: () => true,
      worldLoopOn: () => worldLoopOn,
      ...(openSource ? { openSource } : {}),
      ...(openVpcSource ? { openVpcSource } : {}),
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width, height: 560 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
  });
  const card = zone.spawnOntologyMapCard();
  await settled();
  return { card, body, root, fakeDoc };
}

test('W47-1: summarizeLogEntry & mergeEvidence preserve sanitized VPC provenance and block raw file path leaks', () => {
  const leakedUnixPath = ['', 'Users', 'alice', 'Library', 'Application Support', 'eg-desk', 'vpc.sqlite'].join('/');
  const leakedWinPath = 'C:\\secret\\egdesk\\vpc.sqlite';
  const graph = {
    schemaVersion: 3,
    nodes: [
      { id: 'subj-1', type: 'world_subject', label: '테스트 주제', layer: 'virtual' },
      { id: 'fact-clean', type: 'fact', about: 'subj-1', label: '정상 VPC 사실', value: '값1', timeSlice: 'present' },
      { id: 'fact-dirty', type: 'fact', about: 'subj-1', label: '경로 오염 사실', value: '값2', timeSlice: 'present' },
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [
      {
        changeId: 'chg-clean',
        kind: 'fact_note',
        at: '2026-12-17T01:00:00.000Z',
        aboutConceptId: 'subj-1',
        added: [{ collection: 'nodes', key: 'fact-clean', record: { id: 'fact-clean', type: 'fact' } }],
        changes: [],
        provenance: {
          originHost: 'vpc:qa-alpha',
          resourceHost: OWNER_HOST_ID,
          agentProfileId: 'agent-qa',
          leaseId: 'lease-qa-123',
          leaseRevision: 4,
          transcriptRef: { threadId: 'thr-qa-99', seq: 12 },
          recordKind: 'vpc_candidate_observation',
          candidateOnly: true,
          isolationNotice: VPC_ISOLATION_NOTICE,
        },
      },
      {
        changeId: 'chg-dirty',
        kind: 'fact_note',
        at: '2026-12-17T01:01:00.000Z',
        aboutConceptId: 'subj-1',
        added: [{ collection: 'nodes', key: 'fact-dirty', record: { id: 'fact-dirty', type: 'fact' } }],
        changes: [],
        provenance: {
          originHost: 'vpc:qa-path-check',
          resourceHost: leakedUnixPath,
          leaseId: leakedWinPath,
          leaseRevision: -1,
          transcriptRef: { threadId: `file://${leakedUnixPath}`, seq: -5 },
          recordKind: '../../etc/passwd',
          candidateOnly: false,
          isolationNotice: `stored at ${leakedUnixPath}`,
        },
      },
    ],
  };

  const world = MapV2.buildOntologyWorldModel(graph);
  const subj = world.subjects.find((s) => s.id === 'subj-1');
  assert.ok(subj);

  const cleanFact = subj.facts.find((f) => f.id === 'fact-clean');
  assert.ok(cleanFact);
  assert.equal(cleanFact.evidence.originHost, 'vpc:qa-alpha');
  assert.equal(cleanFact.evidence.resourceHost, OWNER_HOST_ID);
  assert.deepEqual(cleanFact.evidence.transcriptRef, { threadId: 'thr-qa-99', seq: 12 });
  assert.equal(cleanFact.evidence.recordKind, 'vpc_candidate_observation');
  assert.equal(cleanFact.evidence.candidateOnly, true);
  assert.equal(cleanFact.evidence.leaseId, 'lease-qa-123');
  assert.equal(cleanFact.evidence.leaseRevision, 4);
  assert.equal(cleanFact.evidence.isolationNotice, VPC_ISOLATION_NOTICE);

  const dirtyFact = subj.facts.find((f) => f.id === 'fact-dirty');
  assert.ok(dirtyFact);
  assert.equal(dirtyFact.evidence.originHost, 'vpc:qa-path-check');
  assert.equal(dirtyFact.evidence.resourceHost, undefined, 'raw unix path in resourceHost must be dropped');
  assert.equal(dirtyFact.evidence.leaseId, undefined, 'raw windows path in leaseId must be dropped');
  assert.equal(dirtyFact.evidence.leaseRevision, undefined, 'negative leaseRevision must be dropped');
  assert.equal(dirtyFact.evidence.transcriptRef, undefined, 'file:// path in transcriptRef.threadId must be dropped');
  assert.equal(dirtyFact.evidence.recordKind, undefined, 'path traversal in recordKind must be dropped');
  assert.equal(dirtyFact.evidence.isolationNotice, undefined, 'raw path in isolationNotice must be dropped');

  const dirtyProv = MapV2.buildHumanProvenance(dirtyFact.evidence, { nowMs: Date.parse('2026-12-17T01:02:00.000Z') });
  assert.ok(dirtyProv.vpcProvenance);
  assert.equal(dirtyProv.vpcProvenance.resourceHost, OWNER_HOST_ID, 'falls back safely to pc:owner');
  assert.equal(dirtyProv.vpcProvenance.isolationNotice.includes('vpc.sqlite'), false);
  assert.ok(dirtyProv.vpcProvenance.isolationNotice.includes('OS'), 'honest P7 fallback tooltip present');
});

test('W47-2: buildHumanProvenance, buildOntologyHumanModel, and buildOntologyWorldLoopModel handle active, archived, purged, unknown, absent vpcSources, and leave pc:owner untouched', () => {
  const nowMs = Date.parse('2026-12-17T01:00:00.000Z');
  const { graph } = makeSyntheticVpcGraph({ includeVpcSources: true });

  // A. Human model (with graph.vpcSources)
  const human = MapV2.buildOntologyHumanModel(graph, { subjectId: 'proj-alpha', nowMs });
  const hFacts = human.focusedTopic.slices.flatMap((s) => s.entries);

  const hOwner = hFacts.find((e) => e.factId === 'fact-owner');
  assert.ok(hOwner);
  assert.equal(hOwner.provenance.vpcProvenance, undefined, 'pc:owner fact must have no vpcProvenance');
  assert.equal(hOwner.provenance.roomLabel, '배포 회의방');
  assert.equal(hOwner.provenance.canJump, true);

  const hActive = hFacts.find((e) => e.factId === 'fact-vpc-active');
  assert.ok(hActive);
  assert.notEqual(hActive.provenance.roomLabel, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.unknownRoom);
  assert.equal(hActive.provenance.roomLabel, 'QA 알파 (vpc:qa-alpha)');
  assert.equal(hActive.provenance.vpcProvenance.originHost, 'vpc:qa-alpha');
  assert.equal(hActive.provenance.vpcProvenance.resourceHost, OWNER_HOST_ID);
  assert.equal(hActive.provenance.vpcProvenance.status, 'active');
  assert.equal(hActive.provenance.vpcProvenance.label, 'QA 알파');
  assert.equal(hActive.provenance.vpcProvenance.notice, '출처 vpc:qa-alpha · 리소스 pc:owner');
  assert.equal(hActive.provenance.vpcProvenance.canJumpToTranscript, true);
  assert.deepEqual(hActive.provenance.vpcProvenance.transcriptRef, { threadId: 'thr-qa-alpha-01', seq: 4 });
  assert.equal(hActive.provenance.vpcProvenance.isolationNotice, VPC_ISOLATION_NOTICE);

  const hArchived = hFacts.find((e) => e.factId === 'fact-vpc-archived');
  assert.ok(hArchived);
  assert.notEqual(hArchived.provenance.roomLabel, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.unknownRoom);
  assert.equal(hArchived.provenance.roomLabel, 'vpc:qa-archived');
  assert.equal(hArchived.provenance.vpcProvenance.status, 'archived');
  assert.equal(hArchived.provenance.vpcProvenance.canJumpToTranscript, true);
  assert.deepEqual(hArchived.provenance.vpcProvenance.transcriptRef, { threadId: 'thr-qa-arch-02', seq: 9 });
  assert.ok(hArchived.provenance.vpcProvenance.isolationNotice.includes('OS'));

  const hPurged = hFacts.find((e) => e.factId === 'fact-vpc-purged');
  assert.ok(hPurged);
  assert.notEqual(hPurged.provenance.roomLabel, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.unknownRoom);
  assert.equal(hPurged.provenance.roomLabel, VPC_PURGED_SOURCE_NOTICE);
  assert.equal(hPurged.provenance.sourceDeleted, true);
  assert.equal(hPurged.provenance.canJump, false);
  assert.deepEqual(hPurged.provenance.quotes, [], 'purged VPC must not leak deleted transcript quotes');
  assert.equal(hPurged.provenance.vpcProvenance.status, 'purged');
  assert.equal(hPurged.provenance.vpcProvenance.notice, VPC_PURGED_SOURCE_NOTICE);
  assert.equal(hPurged.provenance.vpcProvenance.canJumpToTranscript, false);

  // B. World Loop model (decorateProvenance + isSourceDeletedFor)
  const wlm = MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'proj-alpha', nowMs });
  const wFacts = wlm.focusedTopic.slices.flatMap((s) => s.entries);

  const wOwner = wFacts.find((e) => e.factId === 'fact-owner');
  assert.equal(wOwner.provenance.vpcProvenance, undefined);
  assert.equal(wOwner.sourceDeleted, false);

  const wActive = wFacts.find((e) => e.factId === 'fact-vpc-active');
  assert.equal(wActive.sourceDeleted, false);
  assert.equal(wActive.provenance.vpcProvenance.status, 'active');
  assert.equal(wActive.provenance.vpcProvenance.canJumpToTranscript, true);
  assert.ok(wActive.asOfLine.includes('QA 알파 (vpc:qa-alpha)'));
  assert.equal(wActive.asOfLine.includes(MapV2.ONTOLOGY_HUMAN_MAP_TEXT.unknownRoom), false);

  const wPurged = wFacts.find((e) => e.factId === 'fact-vpc-purged');
  assert.equal(wPurged.sourceDeleted, true, 'isSourceDeletedFor must mark purged VPC as sourceDeleted');
  assert.equal(wPurged.provenance.sourceDeleted, true);
  assert.equal(wPurged.provenance.canJump, false);
  assert.equal(wPurged.provenance.roomLabel, VPC_PURGED_SOURCE_NOTICE);
  assert.equal(wPurged.provenance.vpcProvenance.status, 'purged');
  assert.equal(wPurged.provenance.vpcProvenance.notice, VPC_PURGED_SOURCE_NOTICE);
  assert.equal(wPurged.provenance.vpcProvenance.canJumpToTranscript, false);
  assert.ok(wPurged.asOfLine.includes(VPC_PURGED_SOURCE_NOTICE));

  // C. Absent graph.vpcSources (older snapshot / unit test fallback)
  const { graph: legacyGraph } = makeSyntheticVpcGraph({ includeVpcSources: false });
  const legacyHuman = MapV2.buildOntologyHumanModel(legacyGraph, { subjectId: 'proj-alpha', nowMs });
  const legacyActive = legacyHuman.focusedTopic.slices.flatMap((s) => s.entries).find((e) => e.factId === 'fact-vpc-active');
  assert.ok(legacyActive);
  assert.notEqual(legacyActive.provenance.roomLabel, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.unknownRoom, 'must never fall back to 이전 대화 when vpcSources is absent');
  assert.equal(legacyActive.provenance.roomLabel, 'vpc:qa-alpha');
  assert.equal(legacyActive.provenance.vpcProvenance.status, 'active');
  assert.equal(legacyActive.provenance.vpcProvenance.canJumpToTranscript, true);

  // D. Explicit 'unknown' status in vpcSources disables transcript jump
  const unknownProv = MapV2.buildHumanProvenance(
    { originHost: 'vpc:qa-mystery', resourceHost: OWNER_HOST_ID, transcriptRef: { threadId: 'thr-m', seq: 0 } },
    { vpcSources: { 'vpc:qa-mystery': { originHost: 'vpc:qa-mystery', status: 'unknown', notice: null, label: null } } },
  );
  assert.equal(unknownProv.vpcProvenance.status, 'unknown');
  assert.equal(unknownProv.vpcProvenance.canJumpToTranscript, false);
  assert.notEqual(unknownProv.roomLabel, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.unknownRoom);

  // E. Reverted VPC log entry does not leak VPC provenance
  const revertedProv = MapV2.buildHumanProvenance({
    logEntries: [{ index: 0, reverted: true, originHost: 'vpc:qa-reverted', resourceHost: OWNER_HOST_ID }],
  });
  assert.equal(revertedProv.vpcProvenance, undefined);
});

test('W47-3: renderVpcProvenanceChip builds WCAG-tokenized chips, neutralizes XSS via textContent, and emits egd-vpc-open-source only when non-purged', () => {
  const doc = makeFakeDocument();
  const host = doc.createElement('div');
  const received = [];
  host.addEventListener('egd-vpc-open-source', (ev) => received.push(ev.detail));

  // Owner host -> null (zero clutter)
  assert.equal(renderVpcProvenanceChip(doc, { originHost: OWNER_HOST_ID, resourceHost: OWNER_HOST_ID, status: 'active' }), null);
  assert.equal(renderVpcProvenanceChip(doc, null), null);

  // Active VPC chip
  const activeChip = renderVpcProvenanceChip(doc, {
    originHost: 'vpc:qa-alpha',
    resourceHost: OWNER_HOST_ID,
    status: 'active',
    label: 'QA 알파',
    canJumpToTranscript: true,
    transcriptRef: { threadId: 'thr-alpha-1', seq: 2 },
    isolationNotice: VPC_ISOLATION_NOTICE,
  });
  assert.ok(activeChip);
  host.appendChild(activeChip);
  assert.equal(activeChip.classList.contains('egd-vpc-provenance-chip'), true);
  assert.equal(activeChip.classList.contains('egd-vpc-purged-notice'), false);
  assert.equal(activeChip.getAttribute('data-vpc-provenance-status'), 'active');
  assert.equal(activeChip.getAttribute('data-vpc-origin-host'), 'vpc:qa-alpha');
  assert.equal(activeChip.getAttribute('title'), VPC_ISOLATION_NOTICE);
  assert.ok(activeChip.textContent.includes('vpc:qa-alpha'));
  assert.ok(activeChip.textContent.includes(OWNER_HOST_ID));

  clickEl(activeChip);
  assert.deepEqual(received, [{ vpcId: 'vpc:qa-alpha', threadId: 'thr-alpha-1' }]);

  // Archived VPC chip (clickable -> emits egd-vpc-open-source)
  const archivedChip = renderVpcProvenanceChip(doc, {
    originHost: 'vpc:qa-archived',
    resourceHost: OWNER_HOST_ID,
    status: 'archived',
    canJumpToTranscript: true,
    transcriptRef: { threadId: 'thr-arch-9', seq: 1 },
  });
  host.appendChild(archivedChip);
  assert.equal(archivedChip.classList.contains('egd-vpc-provenance-chip'), true);
  assert.equal(archivedChip.classList.contains('egd-vpc-purged-notice'), false);
  assert.equal(archivedChip.getAttribute('data-vpc-provenance-status'), 'archived');
  clickEl(archivedChip);
  assert.deepEqual(received[1], { vpcId: 'vpc:qa-archived', threadId: 'thr-arch-9' });

  // Purged VPC chip (P15 notice, .egd-vpc-purged-notice, click emits ZERO events)
  const purgedChip = renderVpcProvenanceChip(doc, {
    originHost: 'vpc:qa-purged',
    resourceHost: OWNER_HOST_ID,
    status: 'purged',
    canJumpToTranscript: true, // even a buggy flag must be ignored when status === 'purged'
    transcriptRef: { threadId: 'thr-purged-9', seq: 1 },
  });
  host.appendChild(purgedChip);
  assert.equal(purgedChip.classList.contains('egd-vpc-provenance-chip'), true);
  assert.equal(purgedChip.classList.contains('egd-vpc-purged-notice'), true);
  assert.equal(purgedChip.getAttribute('data-vpc-provenance-status'), 'purged');
  assert.equal(purgedChip.getAttribute('data-vpc-origin-host'), 'vpc:qa-purged');
  assert.equal(purgedChip.textContent, VPC_PURGED_SOURCE_NOTICE);
  const countBeforePurgedClick = received.length;
  clickEl(purgedChip);
  assert.equal(received.length, countBeforePurgedClick, 'purged chip click must never emit egd-vpc-open-source');

  // XSS neutralization (FakeElement.innerHTML throws; malicious label & originHost rendered as plain textContent only)
  const xssChip = renderVpcProvenanceChip(doc, {
    originHost: 'vpc:bad<img src=x onerror=alert(1)>',
    resourceHost: OWNER_HOST_ID,
    label: '<script>alert(2)</script>',
    status: 'active',
    canJumpToTranscript: true,
  });
  assert.ok(xssChip);
  assert.equal(findAll(xssChip, (n) => n.tagName === 'IMG' || n.tagName === 'SCRIPT').length, 0, 'must never parse HTML elements');
  assert.ok(xssChip.textContent.includes('<script>alert(2)</script>'));
  assert.ok(xssChip.textContent.includes('vpc:bad<img src=x onerror=alert(1)>'));
});

for (const worldLoopOn of [true, false]) {
  test(`W47-4 (worldLoopOn=${worldLoopOn}): Fact rows, World Loop entries, and Provenance Inspector render VPC chips, P15 purged state, XSS safety, and leave pc:owner untouched`, async (t) => {
    const { graph } = makeSyntheticVpcGraph({ includeVpcSources: true });
    const ownerJumps = [];
    const { body, root } = await mountOntologyCard(t, {
      graph,
      worldLoopOn,
      openSource: (src) => { ownerJumps.push(src); return true; },
    });

    const vpcOpenEvents = [];
    root.addEventListener('egd-vpc-open-source', (ev) => vpcOpenEvents.push(ev.detail));

    // Switch to list view if default opened in graph mode
    const listTab = byTest(body, 'ontology-view-tab-list')[0];
    if (listTab) clickEl(listTab);

    const entries = byTest(body, 'ontology-human-entry');
    assert.ok(entries.length >= 5, `expected >= 5 fact entries, got ${entries.length}`);

    const findEntry = (needle) => entries.find((e) => e.textContent.includes(needle));
    const ownerRow = findEntry('금요일 오후 3시 배포 확정');
    const activeRow = findEntry('p95 레이턴시 42ms 확인');
    const archivedRow = findEntry('메모리 누수 없음 확인');
    const purgedRow = findEntry('에러율 0.1% 미만 유지');
    const xssRow = findEntry('텍스트 이스케이프 확인');

    assert.ok(ownerRow && activeRow && archivedRow && purgedRow && xssRow, 'all 5 fact rows must render');

    // 1. pc:owner fact row has ZERO VPC chips (calm, 100% untouched)
    assert.equal(byClass(ownerRow, 'egd-vpc-provenance-chip').length, 0);

    // 2. Active VPC fact row has exactly 1 chip (not nested <button> inside <button>)
    const activeRowChips = byClass(activeRow, 'egd-vpc-provenance-chip');
    assert.equal(activeRowChips.length, 1);
    assert.equal(activeRowChips[0].tagName, 'SPAN', 'chip inside fact <button> must not be nested <button>');
    assert.equal(activeRowChips[0].classList.contains('egd-vpc-purged-notice'), false);
    assert.equal(activeRowChips[0].getAttribute('data-vpc-provenance-status'), 'active');
    assert.equal(activeRowChips[0].getAttribute('data-vpc-origin-host'), 'vpc:qa-alpha');
    clickEl(activeRowChips[0]);
    assert.deepEqual(vpcOpenEvents.at(-1), { vpcId: 'vpc:qa-alpha', threadId: 'thr-qa-alpha-01' });

    // 3. Archived VPC fact row chip emits egd-vpc-open-source
    const archRowChips = byClass(archivedRow, 'egd-vpc-provenance-chip');
    assert.equal(archRowChips.length, 1);
    assert.equal(archRowChips[0].getAttribute('data-vpc-provenance-status'), 'archived');
    clickEl(archRowChips[0]);
    assert.deepEqual(vpcOpenEvents.at(-1), { vpcId: 'vpc:qa-archived', threadId: 'thr-qa-arch-02' });

    // 4. Purged VPC fact row renders P15 .egd-vpc-purged-notice and emits ZERO events on click
    const purgedRowChips = byClass(purgedRow, 'egd-vpc-provenance-chip');
    assert.equal(purgedRowChips.length, 1);
    assert.equal(purgedRowChips[0].classList.contains('egd-vpc-purged-notice'), true);
    assert.equal(purgedRowChips[0].getAttribute('data-vpc-provenance-status'), 'purged');
    assert.equal(purgedRowChips[0].textContent, VPC_PURGED_SOURCE_NOTICE);
    const beforePurgedRowClick = vpcOpenEvents.length;
    clickEl(purgedRowChips[0]);
    assert.equal(vpcOpenEvents.length, beforePurgedRowClick);

    // 5. XSS VPC label renders safely as textContent with zero <img> nodes
    const xssRowChips = byClass(xssRow, 'egd-vpc-provenance-chip');
    assert.equal(xssRowChips.length, 1);
    assert.equal(findAll(xssRow, (n) => n.tagName === 'IMG').length, 0);
    assert.ok(xssRowChips[0].textContent.includes('<img src=x onerror=alert(1)>'));

    // 6. Provenance Inspector: Active VPC
    clickEl(activeRow);
    const provPane = byTest(body, 'ontology-human-provenance')[0];
    assert.equal(provPane.hidden, false);
    assert.equal(provPane.textContent.includes(MapV2.ONTOLOGY_HUMAN_MAP_TEXT.unknownRoom), false, 'active VPC inspector must never show 이전 대화');
    const provActiveChips = byClass(provPane, 'egd-vpc-provenance-chip');
    assert.equal(provActiveChips.length, 1);
    assert.equal(provActiveChips[0].tagName, 'BUTTON', 'interactive inspector chip uses accessible <button>');
    assert.equal(provActiveChips[0].getAttribute('data-vpc-origin-host'), 'vpc:qa-alpha');
    const beforeInspectorActiveClick = vpcOpenEvents.length;
    clickEl(provActiveChips[0]);
    assert.equal(vpcOpenEvents.length, beforeInspectorActiveClick + 1);
    assert.deepEqual(vpcOpenEvents.at(-1), { vpcId: 'vpc:qa-alpha', threadId: 'thr-qa-alpha-01' });

    // 7. Provenance Inspector: Purged VPC (P15 notice, no broken chat-jump, no egd-vpc-open-source)
    clickEl(purgedRow);
    assert.equal(provPane.hidden, false);
    assert.equal(provPane.textContent.includes(MapV2.ONTOLOGY_HUMAN_MAP_TEXT.unknownRoom), false, 'purged VPC inspector must never show 이전 대화');
    assert.equal(byTest(provPane, 'ontology-human-jump-source').length, 0, 'purged VPC inspector must omit broken chat-jump button');
    const provPurgedChips = byClass(provPane, 'egd-vpc-provenance-chip');
    assert.equal(provPurgedChips.length, 1);
    assert.equal(provPurgedChips[0].classList.contains('egd-vpc-purged-notice'), true);
    assert.equal(provPurgedChips[0].textContent, VPC_PURGED_SOURCE_NOTICE);
    const beforeInspectorPurgedClick = vpcOpenEvents.length;
    clickEl(provPurgedChips[0]);
    assert.equal(vpcOpenEvents.length, beforeInspectorPurgedClick, 'purged VPC inspector chip must not emit egd-vpc-open-source');

    // 8. Provenance Inspector: pc:owner fact (zero VPC chips, normal jump button intact)
    clickEl(ownerRow);
    assert.equal(byClass(provPane, 'egd-vpc-provenance-chip').length, 0);
    const jumpBtns = byTest(provPane, 'ontology-human-jump-source');
    assert.equal(jumpBtns.length, 1);
    clickEl(jumpBtns[0]);
    assert.equal(ownerJumps.length, 1);
  });
}

test('W47-5: Real E2E pipeline from openOntologyStore + openVpcSessionRegistry + proposeOntologyFactFromVpc -> active then purged -> MapV2 + SurfaceOntology DOM', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-wave47-e2e-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  store.importGraph(JSON.parse(JSON.stringify(SEED)));

  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'vpc-data') });
  const created = registry.createSession({
    vpcId: 'vpc:qa-e2e',
    label: 'QA E2E 봇',
    agentProfileId: 'agent-qa-e2e',
    computeAccount: 'acct:qa-e2e',
    lease: { allowTools: ['ontology_propose'], allowPaths: [], allowBoardIds: ['board-1'] },
  });
  const vpcId = created.vpcId;
  // Materialize a transcript file so resolveVpcOntologySource reports active before purge
  fs.mkdirSync(path.dirname(created.transcriptStorePath), { recursive: true });
  fs.writeFileSync(created.transcriptStorePath, 'sqlite-stub', { mode: 0o600 });

  const commitRes = proposeOntologyFactFromVpc({
    registry,
    ontologyStore: store,
    vpcId,
    leaseRevision: created.leaseRevision,
    transcriptRef: { threadId: 'thr-e2e-01', seq: 5 },
    fact: {
      newConcept: { label: 'VPC 검증 서버', body: '가상 PC에서 검증하는 대상 서버' },
      label: 'VPC 부하 테스트',
      text: '가상 PC에서 초당 1200건 처리 검증 완료',
    },
  });
  assert.equal(commitRes.ok, true, `expected commit ok, got ${JSON.stringify(commitRes)}`);
  const targetSubjectId = commitRes.aboutConceptId;
  assert.ok(targetSubjectId);

  // Step 1: Active state
  const liveResolved = resolveVpcOntologySource({ registry, originHost: vpcId, transcriptRef: { threadId: 'thr-e2e-01', seq: 5 } });
  assert.equal(liveResolved.available, true);

  const liveGraph = {
    ...store.readGraph(),
    mapV2: true,
    windowLog: true,
    vpcSources: {
      [vpcId]: {
        originHost: vpcId,
        resourceHost: OWNER_HOST_ID,
        status: liveResolved.status,
        notice: null,
        label: created.label,
        purgedAt: null,
        archivedAt: null,
      },
    },
  };

  const wlmLive = MapV2.buildOntologyWorldLoopModel(liveGraph, { subjectId: targetSubjectId });
  const liveEntry = wlmLive.focusedTopic.slices.flatMap((s) => s.entries).find((e) => e.factId === commitRes.nodeId);
  assert.ok(liveEntry, 'committed VPC fact must appear in World Loop model');
  assert.equal(liveEntry.provenance.vpcProvenance.originHost, vpcId);
  assert.equal(liveEntry.provenance.vpcProvenance.status, 'active');
  assert.equal(liveEntry.provenance.vpcProvenance.canJumpToTranscript, true);
  assert.deepEqual(liveEntry.provenance.vpcProvenance.transcriptRef, { threadId: 'thr-e2e-01', seq: 5 });

  // Step 2: Purge VPC transcripts -> P15 notice in both model & rendered DOM
  const purgeRes = registry.purgeTranscripts(vpcId);
  assert.equal(purgeRes.notice, VPC_PURGED_SOURCE_NOTICE);
  const purgedResolved = resolveVpcOntologySource({ registry, originHost: vpcId, transcriptRef: { threadId: 'thr-e2e-01', seq: 5 } });
  assert.equal(purgedResolved.available, false);
  assert.equal(purgedResolved.status, 'purged');
  assert.equal(purgedResolved.notice, VPC_PURGED_SOURCE_NOTICE);

  const purgedGraph = {
    ...store.readGraph(),
    mapV2: true,
    windowLog: true,
    vpcSources: {
      [vpcId]: {
        originHost: vpcId,
        resourceHost: OWNER_HOST_ID,
        status: purgedResolved.status,
        notice: purgedResolved.notice,
        label: created.label,
        purgedAt: purgedResolved.purgedAt ?? Date.now(),
        archivedAt: null,
      },
    },
  };

  const { body, root } = await mountOntologyCard(t, { graph: purgedGraph, worldLoopOn: true });
  const events = [];
  root.addEventListener('egd-vpc-open-source', (ev) => events.push(ev.detail));
  const listTab = byTest(body, 'ontology-view-tab-list')[0];
  if (listTab) clickEl(listTab);
  const targetTopicTab = findAll(body, (n) => n.dataset?.subjectId === targetSubjectId)[0];
  if (targetTopicTab) clickEl(targetTopicTab);

  const purgedEntryBtn = byTest(body, 'ontology-human-entry').find((e) => e.textContent.includes('초당 1200건 처리'));
  assert.ok(purgedEntryBtn, 'fact survives VPC purge in ontology');
  const rowPurgedChips = byClass(purgedEntryBtn, 'egd-vpc-purged-notice');
  assert.equal(rowPurgedChips.length, 1);
  assert.equal(rowPurgedChips[0].textContent, VPC_PURGED_SOURCE_NOTICE);
  clickEl(purgedEntryBtn);
  const provPane = byTest(body, 'ontology-human-provenance')[0];
  assert.equal(byClass(provPane, 'egd-vpc-purged-notice').length, 1);
  assert.equal(byTest(provPane, 'ontology-human-jump-source').length, 0);
  clickEl(byClass(provPane, 'egd-vpc-purged-notice')[0]);
  assert.equal(events.length, 0, 'purged E2E VPC must not dispatch egd-vpc-open-source');
});

test('W47-6: Static guards: zero em-dash, zero innerHTML in VPC chip builder, exact 18 keys on ONTOLOGY_WORLD_LOOP_COPY', () => {
  const mapV2Src = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs'), 'utf8');
  const ontoSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8');
  const emDash = String.fromCharCode(0x2014);
  assert.equal(mapV2Src.includes(emDash), false, 'EGDeskOntologyMapV2.sys.mjs must contain zero em-dashes');
  assert.equal(ontoSrc.includes(emDash), false, 'EGDeskSurfaceOntology.mjs must contain zero em-dashes');
  assert.equal(Object.keys(MapV2.ONTOLOGY_WORLD_LOOP_COPY).length, 18, 'ONTOLOGY_WORLD_LOOP_COPY pinned 18-key contract');

  const chipFnIdx = ontoSrc.indexOf('function renderVpcProvenanceChip');
  assert.ok(chipFnIdx >= 0, 'renderVpcProvenanceChip must be defined');
  const chipSlice = ontoSrc.slice(chipFnIdx, ontoSrc.indexOf('export function createOntologyZone'));
  assert.equal(chipSlice.includes('innerHTML'), false, 'renderVpcProvenanceChip must never touch innerHTML');
  assert.equal(chipSlice.includes('outerHTML'), false, 'renderVpcProvenanceChip must never touch outerHTML');
  assert.equal(chipSlice.includes('insertAdjacentHTML'), false, 'renderVpcProvenanceChip must never touch insertAdjacentHTML');
});
