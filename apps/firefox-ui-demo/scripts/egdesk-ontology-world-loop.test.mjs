// W7 (flag EGDESK_ONTOLOGY_WORLD_LOOP, default off): unit & view-model tests for the
// bidirectional chat <-> memory <-> source loop (used-memory receipt line, fact conflicts &
// human decision protection, 2+ hop correction chains, fact-level as-of/source & deleted-source
// notices, P4 prohibition value protection, talk-based correction/forbid composer handoff),
// screen DOM tests, static guards, and git show off-path byte-identity proof against base commit B.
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

const BASE_COMMIT = '705da1a17ebc75c311ab3e41796e56edc8816336';
const CANDIDATE_COMMIT = process.env.EGDESK_ONTOLOGY_WORLD_LOOP_COMMIT || '868002ea565a888807d260c7848c4758f7d5fb7e';

// ---- Minimal DOM mock (matches egdesk-ontology-human-map.test.mjs) ----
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
    this.value = '';
    this.focused = false;
    this.selection = null;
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
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return i >= 0 && i + 1 < this.parentNode.children.length ? this.parentNode.children[i + 1] : null;
  }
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
  dispatchEvent(ev) { this.dispatch(ev?.type || 'input', ev || {}); }
  focus() { this.focused = true; }
  setSelectionRange(a, b) { this.selection = [a, b]; }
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

function buildWorldLoopGraph(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-world-loop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  store.importGraph(JSON.parse(JSON.stringify(SEED)));

  const convLive = '11b2413d-6d1e-74e1-a6ce-56dc925f78a1';
  const convDeleted = '22b2413d-6d1e-74e1-a6ce-56dc925f78b2';
  const turn1Id = '11b2413d-7355-71e0-bc29-67ee96efba11';
  const ans1Id = `${convLive}/${turn1Id}`;

  const apply = (conversationId, turns, freshIds, op) => {
    const graph = store.readGraph();
    const allowed = dreamSlice(graph, turns, null);
    return store.applyDream({ op, turns, freshIds, conversationId, profile: null, allowed, reportedScopes: [] });
  };

  // 3-hop correction chain: 16GB -> 32GB -> 64GB -> 128GB
  const t1 = {
    id: turn1Id,
    answerId: ans1Id,
    text: '맥북 RAM은 예전에 16GB였어. 작년에 맥북 RAM을 32GB로 올렸어. 어제는 맥북 RAM이 64GB였어. 오늘은 맥북 RAM을 128GB로 최종 증설했어.',
  };
  apply(convLive, [t1], [turn1Id], {
    kind: 'fact',
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    occurrenceId: 'present.server.computer.macbook.ram',
    timeSlice: 'present',
    attribute: '용량',
    value: '16GB',
    time: '예전',
    evidence: [span(t1, '맥북 RAM은 예전에 16GB였어.', 'statement')],
  });
  const f16 = store.readGraph().nodes.find((n) => n.type === 'fact' && n.value === '16GB');
  assert.ok(f16);
  apply(convLive, [t1], [turn1Id], {
    kind: 'value_change',
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    occurrenceId: 'present.server.computer.macbook.ram',
    timeSlice: 'present',
    attribute: '용량',
    value: '32GB',
    time: '작년',
    priorId: f16.id,
    priorValue: '16GB',
    evidence: [span(t1, '작년에 맥북 RAM을 32GB로 올렸어.', 'statement')],
  });
  const f32 = store.readGraph().nodes.find((n) => n.type === 'fact' && n.value === '32GB');
  assert.ok(f32);
  apply(convLive, [t1], [turn1Id], {
    kind: 'value_change',
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    occurrenceId: 'present.server.computer.macbook.ram',
    timeSlice: 'present',
    attribute: '용량',
    value: '64GB',
    time: '어제',
    priorId: f32.id,
    priorValue: '32GB',
    evidence: [span(t1, '어제는 맥북 RAM이 64GB였어.', 'statement')],
  });
  const f64 = store.readGraph().nodes.find((n) => n.type === 'fact' && n.value === '64GB');
  assert.ok(f64);
  apply(convLive, [t1], [turn1Id], {
    kind: 'value_change',
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    occurrenceId: 'present.server.computer.macbook.ram',
    timeSlice: 'present',
    attribute: '용량',
    value: '128GB',
    time: '오늘',
    priorId: f64.id,
    priorValue: '64GB',
    evidence: [span(t1, '오늘은 맥북 RAM을 128GB로 최종 증설했어.', 'statement')],
  });

  const graph = { ...store.readGraph(), mapV2: true, windowLog: true };
  const f128 = graph.nodes.find((n) => n.type === 'fact' && n.value === '128GB');

  // Add:
  // 1) Explicit contradicts pair (conflict between two facts)
  // 2) Human-protected decision fact vs agent-inferred override attempt
  // 3) Fact whose source conversation was deleted
  // 4) P4 prohibited facts/records with sensitive original values that must NEVER leak
  const nowIso = '2026-12-05T08:00:00.000Z';
  const oldIso = '2026-12-03T08:00:00.000Z';
  graph.nodes.push(
    {
      id: 'fact-conflict-a',
      type: 'fact',
      layer: 'physical',
      timeSlice: 'present',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      attribute: '백업 주기',
      value: '매일 새벽 3시',
      label: '매일 새벽 3시',
      time: '12월 4일',
    },
    {
      id: 'fact-conflict-b',
      type: 'fact',
      layer: 'physical',
      timeSlice: 'present',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      attribute: '백업 주기',
      value: '매주 일요일',
      label: '매주 일요일',
      time: '12월 5일',
    },
    {
      id: 'fact-human-decision',
      type: 'fact',
      layer: 'virtual',
      timeSlice: 'present',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      attribute: '배포 정책',
      value: '수동 승인 후 배포',
      label: '수동 승인 후 배포',
      time: '12월 1일',
      humanDecision: true,
      decisionOwner: 'person',
      supersededBy: 'fact-agent-inference',
    },
    {
      id: 'fact-agent-inference',
      type: 'fact',
      layer: 'virtual',
      timeSlice: 'present',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      attribute: '배포 정책',
      value: '자동 배포 추론',
      label: '자동 배포 추론',
      time: '12월 5일',
      inferredByAgent: true,
      authorRole: 'agent',
    },
    {
      id: 'fact-deleted-source',
      type: 'fact',
      layer: 'physical',
      timeSlice: 'present',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      attribute: '설치 층',
      value: '본관 4층 전산실',
      label: '본관 4층 전산실',
      time: '지난달',
    },
    {
      id: 'fact-p4-prohibited',
      type: 'fact',
      layer: 'virtual',
      timeSlice: 'present',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      attribute: '개인 계좌',
      value: 'SENSITIVE-VALUE-998877',
      label: 'SENSITIVE-VALUE-998877',
      prohibited: true,
    },
    {
      id: 'fact-p4-policy',
      type: 'fact',
      layer: 'virtual',
      timeSlice: 'present',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      attribute: '카드 번호',
      value: 'PRIVATE-CARD-445566',
      label: 'PRIVATE-CARD-445566',
      memoryPolicy: 'forbid',
    },
  );
  graph.edges.push(
    { id: 'edge-conflict-ab', source: 'fact-conflict-a', target: 'fact-conflict-b', relation: 'contradicts' },
    { id: 'edge-p4-touch', source: 'fact-conflict-a', target: 'fact-p4-prohibited', relation: 'contradicts' },
  );
  graph.deletedConversations = [convDeleted];
  graph.doNotRemember = [
    { id: 'forbid-rule-1', factId: 'fact-p4-prohibited', value: 'SENSITIVE-VALUE-998877', quote: 'SENSITIVE-QUOTE-AAA' },
    { id: 'forbid-rule-2', value: 'SECRET-RULE-TEXT-BBB' },
  ];
  graph.membrainLog.push(
    {
      changeId: 'chg-conflict-a',
      kind: 'fact_note',
      at: oldIso,
      subjectId: 'company-server',
      added: [{ collection: 'nodes', key: 'fact-conflict-a' }],
      provenance: { conversationId: convLive, answerId: `${convLive}/ans-ca`, roomName: '인프라 Board', messageSnippet: '백업은 매일 새벽 3시야.' },
    },
    {
      changeId: 'chg-conflict-b',
      kind: 'fact_note',
      at: nowIso,
      subjectId: 'company-server',
      added: [{ collection: 'nodes', key: 'fact-conflict-b' }],
      provenance: { conversationId: convLive, answerId: `${convLive}/ans-cb`, roomName: '운영 대화', messageSnippet: '백업은 매주 일요일로 본 적 있어.' },
    },
    {
      changeId: 'chg-human-dec',
      kind: 'human_decision',
      at: oldIso,
      subjectId: 'company-server',
      added: [{ collection: 'nodes', key: 'fact-human-decision' }],
      provenance: { conversationId: convLive, answerId: `${convLive}/ans-hd`, roomName: '운영 대화', humanDecision: true, messageSnippet: '배포는 반드시 수동 승인 후 진행해.' },
    },
    {
      changeId: 'chg-agent-inf',
      kind: 'fact_note',
      at: nowIso,
      subjectId: 'company-server',
      added: [{ collection: 'nodes', key: 'fact-agent-inference' }],
      provenance: { conversationId: convLive, answerId: `${convLive}/ans-ai`, roomName: '운영 대화', confirmedByPerson: false, inferredByAgent: true },
    },
    {
      changeId: 'chg-del-src',
      kind: 'fact_note',
      at: oldIso,
      subjectId: 'company-server',
      added: [{ collection: 'nodes', key: 'fact-deleted-source' }],
      provenance: { conversationId: convDeleted, answerId: `${convDeleted}/ans-del`, roomName: '삭제된 방', messageSnippet: '서버는 본관 4층 전산실에 있어.' },
    },
    {
      changeId: 'chg-p4-forbid',
      kind: 'memory_forbid',
      at: nowIso,
      subjectId: 'company-server',
      targetId: 'fact-p4-prohibited',
      added: [{ collection: 'nodes', key: 'fact-p4-prohibited' }],
      provenance: { conversationId: convLive, messageSnippet: 'SENSITIVE-VALUE-998877 기억하지 마' },
    },
  );

  return { graph, convLive, convDeleted, ans1Id, f128Id: f128.id };
}

// ---- A. Unit & View-Model Tests ----

test('used-memory receipt extracts attached ontology items, ignores unattached/prohibited items, and strips internal keys', () => {
  const run = {
    conversationId: 'c1',
    runId: 'r1',
    answerId: 'a1',
    activities: [
      {
        kind: 'decisionContext',
        detail: {
          attached: false,
          items: [{ id: 'ontology:ignored-advisory', title: '미첨부 항목', source: 'ontology/facts/ignored-advisory.md' }],
        },
      },
      {
        kind: 'decisionContext',
        detail: {
          attached: true,
          items: [
            { id: 'ontology:fact-ram-128', title: '맥북 RAM 128GB', source: 'ontology/facts/fact-ram-128.md' },
            { id: 'ontology:fact-p4-secret', title: 'SECRET-VAL', source: 'ontology/facts/fact-p4-secret.md', prohibited: true },
            { id: 'ontology:fact-blocked-id', title: 'BLOCKED-VAL', source: 'ontology/facts/fact-blocked-id.md' },
            { id: 'ontology-snapshot:company-server@present', title: '회사 서버 현재 구성' },
            { id: 'board:not-ontology', title: '보드 자료' },
          ],
        },
      },
    ],
  };

  const receipt = MapV2.buildUsedMemoryReceipt(run, { prohibitedIds: new Set(['fact-blocked-id']) });
  assert.ok(receipt);
  assert.equal(receipt.testid, 'chat-used-memory-receipt');
  assert.equal(receipt.text, '이 답에 쓰인 기억 · 맥북 RAM 128GB 외 1건');
  assert.deepEqual(receipt.factIds, ['fact-ram-128']);
  assert.deepEqual(receipt.snapshotIds, ['company-server@present']);
  assert.doesNotMatch(receipt.text, /SECRET-VAL|BLOCKED-VAL|미첨부/);
  assert.doesNotMatch(receipt.detail, /SECRET-VAL|BLOCKED-VAL|미첨부/);

  // Count-only fallback when titles are internal keys/UUIDs
  const uuidOnlyRun = {
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [{ id: 'ontology:f-1', title: '01a2413d-6d1e-74e1-a6ce-56dc925f78d2', source: 'ontology/facts/f-1.md' }],
      },
    }],
  };
  const fallback = MapV2.buildUsedMemoryReceipt(uuidOnlyRun);
  assert.equal(fallback.text, '이 답에 쓰인 기억 · 1건');
  assert.doesNotMatch(fallback.text, /[0-9a-f]{8}-[0-9a-f]{4}-/i);

  // Unattached-only returns null
  assert.equal(MapV2.buildUsedMemoryReceipt({ activities: [run.activities[0]] }), null);
});

test('buildOntologyWorldLoopModel handles 2+ hop correction chains, conflicts, human decision protection, deleted source, and P4 value redaction', (t) => {
  const { graph, convLive, convDeleted, f128Id } = buildWorldLoopGraph(t);
  const nowMs = Date.parse('2026-12-05T10:00:00.000Z');
  const model = MapV2.buildOntologyWorldLoopModel(graph, {
    pendingFactIds: [f128Id],
    resolveRoomName: (cid) => (cid === convLive ? '인프라 Board' : null),
    sourceExists: (cid) => (cid === convDeleted ? false : true),
    nowMs,
    layoutWidth: 680,
  });

  assert.equal(model.worldLoop, true);
  assert.equal(model.focusedTopic.id, 'company-server');
  assert.equal(model.selectedKey, `fact:${f128Id}`);
  assert.deepEqual(model.highlightedKeys, [`fact:${f128Id}`]);

  const present = model.focusedTopic.slices.find((s) => s.slice === 'present');
  const facts = present.entries.filter((e) => e.kind === 'fact');

  // 1. 3-hop correction chain (128GB -> 64GB -> 32GB -> 16GB)
  const ram128 = facts.find((f) => f.title.includes('128GB'));
  const ram64 = facts.find((f) => f.title.includes('64GB'));
  const ram32 = facts.find((f) => f.title.includes('32GB'));
  const ram16 = facts.find((f) => f.title.includes('16GB'));
  assert.ok(ram128 && ram64 && ram32 && ram16, 'all 4 facts in 3-hop chain preserved');
  assert.equal(ram128.highlighted, true);
  assert.equal(ram128.chainDepth, 3);
  assert.equal(ram128.conflictKind, 'replaced');
  assert.match(ram128.conflictLabel, /새 관측/);
  assert.match(ram128.conflictLabel, /정정 3단계/);
  assert.equal(ram128.olderVersions.length, 3);
  assert.deepEqual(ram128.olderVersions.map((o) => o.depth), [1, 2, 3]);
  assert.match(ram128.asOfLine, /오늘 기준 · 인프라 Board/);
  assert.equal(ram64.superseded, true);
  assert.equal(ram32.superseded, true);
  assert.equal(ram16.superseded, true);
  assert.match(ram16.asOfLine, /예전 기준 · 인프라 Board/);

  // 2. Explicit conflict pair (contradicts)
  const conflictA = facts.find((f) => f.factId === 'fact-conflict-a');
  const conflictB = facts.find((f) => f.factId === 'fact-conflict-b');
  assert.ok(conflictA && conflictB);
  assert.equal(conflictA.conflictKind, 'contradicts');
  assert.equal(conflictB.conflictKind, 'contradicts');
  assert.equal(conflictA.conflictPeers.length, 1, 'prohibited peer is excluded from conflictPeers');
  assert.equal(conflictA.conflictPeers[0].id, 'fact-conflict-b');
  assert.match(conflictA.conflictLabel, /충돌 · 확인 필요/);
  assert.match(conflictA.asOfLine, /12월 4일 기준 · 인프라 Board/);
  assert.match(conflictB.asOfLine, /12월 5일 기준 · 운영 대화/);

  // 3. Human decision protection (P15): agent inference cannot silently supersede human decision
  const humanDec = facts.find((f) => f.factId === 'fact-human-decision');
  const agentInf = facts.find((f) => f.factId === 'fact-agent-inference');
  assert.ok(humanDec && agentInf);
  assert.equal(humanDec.humanProtected, true);
  assert.equal(humanDec.protectedLabel, '사람 결정 보호');
  assert.equal(humanDec.superseded, false, 'human decision is protected from agent overwrite');
  assert.equal(humanDec.conflictKind, 'protected_conflict');
  assert.ok(facts.indexOf(humanDec) < facts.indexOf(agentInf), 'human decision stays ordered before competing agent inference');

  // 4. Original deleted source ("출처가 지워졌음")
  const deletedFact = facts.find((f) => f.factId === 'fact-deleted-source');
  assert.ok(deletedFact);
  assert.equal(deletedFact.sourceDeleted, true);
  assert.equal(deletedFact.provenance.sourceDeleted, true);
  assert.equal(deletedFact.provenance.canJump, false);
  assert.deepEqual(deletedFact.provenance.quotes, []);
  assert.match(deletedFact.asOfLine, /지난달 기준 · 출처가 지워졌음/);

  // 5. P4/P15 prohibition protection (Z-S1 G1-05): ZERO ghost rows, ZERO count, and ZERO sensitive values in W7 UI model; internal gate preserved
  const collectedProhibited = MapV2.collectProhibitedRecords(graph);
  assert.equal(collectedProhibited.ids.has('fact-p4-prohibited'), true);
  assert.equal(collectedProhibited.ids.has('fact-p4-policy'), true);
  assert.equal(collectedProhibited.ids.has('forbid-rule-2'), true);
  assert.equal(collectedProhibited.hasProhibited, true);
  assert.deepEqual(collectedProhibited.entries, []);
  assert.equal(Object.hasOwn(MapV2.ONTOLOGY_WORLD_LOOP_COPY, 'prohibitedEntryLabel'), false);
  assert.equal(model.prohibitedCount, 0);
  assert.deepEqual(model.prohibitedItems, []);
  const serializedModel = JSON.stringify({
    ...model,
    itemsByKey: [...model.itemsByKey.entries()],
  });
  for (const secret of ['SENSITIVE-VALUE-998877', 'PRIVATE-CARD-445566', 'SENSITIVE-QUOTE-AAA', 'SECRET-RULE-TEXT-BBB', '기억하지 않기로 한 항목', 'forbid-1']) {
    assert.equal(serializedModel.includes(secret), false, `prohibited value or ghost marker must never appear: ${secret}`);
  }

  // 6. Talk-based correction & forbid prompts (no edit form)
  assert.match(ram128.talkActions.correct.promptText, /회사 서버/);
  assert.match(ram128.talkActions.correct.promptText, /128GB/);
  assert.match(ram128.talkActions.forbid.promptText, /기억하지 마/);
  const redactedTalk = MapV2.buildMemoryTalkPrompt({ action: 'forbid', topicLabel: '회사 서버', title: 'SENSITIVE-VALUE-998877', prohibited: true });
  assert.equal(redactedTalk.promptText.includes('SENSITIVE-VALUE-998877'), false);
});

test('buildOntologyWorldLoopModel preserves orphan chains and cyclic supersededBy graphs without dropping facts or hanging', () => {
  const factNode = (id, value, supersededBy = null) => ({
    id,
    type: 'fact',
    layer: 'physical',
    timeSlice: 'present',
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    attribute: '상태',
    value,
    label: value,
    ...(supersededBy ? { supersededBy } : {}),
  });
  const graph = JSON.parse(JSON.stringify(SEED));
  graph.nodes.push(
    factNode('wl-o1', 'orphan-child', 'wl-o2'),
    factNode('wl-o2', 'orphan-root', 'wl-missing'),
    factNode('wl-c1', 'cycle-one', 'wl-c2'),
    factNode('wl-c2', 'cycle-two', 'wl-c1'),
    factNode('wl-self', 'self-cycle', 'wl-self'),
  );
  const model = MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'company-server' });
  const present = model.focusedTopic.slices.find((s) => s.slice === 'present');
  const titles = present.entries.filter((e) => e.kind === 'fact').map((e) => e.title);
  for (const val of ['orphan-child', 'orphan-root', 'cycle-one', 'cycle-two', 'self-cycle']) {
    assert.equal(titles.filter((t) => t.includes(val)).length, 1, `${val} preserved once`);
  }
});

// ---- B. Screen DOM Tests: W2 Human Memory Card + W7 Loop + Composer Handoff ----

async function mountCard(t, {
  graph,
  humanMapOn = true,
  worldLoopOn = true,
  roomNameFor = null,
  openSource = null,
  sourceExists = null,
  composeMemoryTalk = null,
  width = 680,
}) {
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
      worldLoopOn: () => worldLoopOn,
      ...(roomNameFor ? { roomNameFor } : {}),
      ...(openSource ? { openSource } : {}),
      ...(sourceExists ? { sourceExists } : {}),
      ...(composeMemoryTalk ? { composeMemoryTalk } : {}),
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

test('W7 screen ON: renders conflict/human-protection/as-of/deleted-source without forms, highlights jumped fact, and delivers talk correction/forbid context', async (t) => {
  const { graph, convLive, convDeleted, f128Id } = buildWorldLoopGraph(t);
  const composed = [];
  const { card, body } = await mountCard(t, {
    graph,
    humanMapOn: true,
    worldLoopOn: true,
    roomNameFor: (cid) => (cid === convLive ? '인프라 Board' : null),
    sourceExists: (cid) => (cid === convDeleted ? false : true),
    openSource: () => true,
    composeMemoryTalk: (req) => { composed.push(req); return true; },
    width: 680,
  });

  // 1. Simulate jump from chat "이 답에 쓰인 기억" receipt -> highlights exact fact and opens provenance
  Object.defineProperty(card._ontologyState, 'pendingWorldLoopFocus', {
    enumerable: false,
    writable: true,
    configurable: true,
    value: { factIds: [f128Id], snapshotIds: [], conversationId: convLive, answerId: 'ans-1' },
  });
  card._ontologyRender();

  // Zero edit forms/inputs/textareas inside memory card (P2/P4); read-only search filter input (P2-06) is excluded
  const formNodes = findAll(body, (n) => ['FORM', 'INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName)
    && !(n.tagName === 'INPUT' && n.getAttribute('type') === 'search' && n.dataset?.testid === 'ontology-human-search'));
  assert.equal(formNodes.length, 0, 'memory card must never open inline edit forms');

  // Zero prohibited sensitive values or ghost rows in DOM
  const fullText = body.textContent;
  assert.equal(fullText.includes('SENSITIVE-VALUE-998877'), false);
  assert.equal(fullText.includes('PRIVATE-CARD-445566'), false);
  assert.equal(fullText.includes('SECRET-RULE-TEXT-BBB'), false);
  assert.equal(fullText.includes('기억하지 않기로 한 항목'), false);

  // Jumped fact is highlighted and provenance tray shows 3-hop history + talk actions
  const highlighted = findAll(body, (n) => n.dataset?.worldLoopHighlight === 'true');
  assert.equal(highlighted.length, 1);
  assert.match(highlighted[0].textContent, /128GB/);
  assert.equal(byTest(body, 'ontology-loop-prov-history-item').length, 3);
  assert.ok(byTest(body, 'ontology-loop-human-protected').length >= 1);
  assert.ok(byTest(body, 'ontology-loop-conflict-note').length >= 1);
  assert.ok(byTest(body, 'ontology-loop-fact-asof').length >= 1);

  // 2. Click [대화로 고치기] & [이건 기억하지 마] -> hands off quoted prompt to composer
  const correctBtn = byTest(body, 'ontology-loop-correct-talk')[0];
  const forbidBtn = byTest(body, 'ontology-loop-forbid-talk')[0];
  assert.ok(correctBtn && forbidBtn);
  click(correctBtn);
  click(forbidBtn);
  assert.equal(composed.length, 2);
  assert.equal(composed[0].action, 'correct');
  assert.match(composed[0].promptText, /128GB/);
  assert.equal(composed[1].action, 'forbid');
  assert.match(composed[1].promptText, /기억하지 마/);

  // 3. Click deleted-source fact -> shows "출처가 지워졌음" and hides jump button
  const deletedEntry = byTest(body, 'ontology-human-entry').find((n) => n.dataset?.factId === 'fact-deleted-source');
  assert.ok(deletedEntry);
  click(deletedEntry);
  const provPane = byTest(body, 'ontology-human-provenance')[0];
  assert.equal(byTest(provPane, 'ontology-loop-source-deleted').length, 1);
  assert.equal(byTest(provPane, 'ontology-loop-source-deleted')[0].textContent, MapV2.ONTOLOGY_WORLD_LOOP_COPY.sourceDeleted);
  assert.equal(byTest(provPane, 'ontology-human-jump-source').length, 0, 'deleted source hides jump button');
});

test('W7 screen ON: composer unavailable shows quiet factual status without throwing', async (t) => {
  const { graph, f128Id } = buildWorldLoopGraph(t);
  const { body } = await mountCard(t, {
    graph,
    humanMapOn: true,
    worldLoopOn: true,
    composeMemoryTalk: () => false,
  });
  const entry = byTest(body, 'ontology-human-entry').find((n) => n.dataset?.factId === f128Id);
  click(entry);
  click(byTest(body, 'ontology-loop-correct-talk')[0]);
  assert.equal(byTest(body, 'ontology-loop-compose-missing')[0].textContent, MapV2.ONTOLOGY_WORLD_LOOP_COPY.composerUnavailable);
});

test('G1-05 (P4/P15): W7 ON omits prohibited ghost rows completely while keeping allowed entries and blocking gate intact', async (t) => {
  const { graph, convLive, convDeleted, f128Id } = buildWorldLoopGraph(t);
  // Include an anonymous id-less prohibited fact to prove blocking gate stays intact without ghost entries
  graph.nodes.push({
    type: 'fact',
    layer: 'virtual',
    timeSlice: 'present',
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    attribute: '익명 비밀',
    value: 'ANON-PROHIBITED-VALUE-777',
    label: 'ANON-PROHIBITED-VALUE-777',
    prohibited: true,
  });

  // 1. Copy table must not define ghost-row label
  assert.equal(Object.hasOwn(MapV2.ONTOLOGY_WORLD_LOOP_COPY, 'prohibitedEntryLabel'), false);
  assert.equal(JSON.stringify(MapV2.ONTOLOGY_WORLD_LOOP_COPY).includes('기억하지 않기로 한 항목'), false);

  // 2. Internal prohibition gate still collects all prohibited IDs and detects anonymous prohibited items, with 0 ghost entries
  const collected = MapV2.collectProhibitedRecords(graph);
  assert.equal(collected.ids.has('fact-p4-prohibited'), true);
  assert.equal(collected.ids.has('fact-p4-policy'), true);
  assert.equal(collected.ids.has('forbid-rule-2'), true);
  assert.equal(collected.hasProhibited, true);
  assert.deepEqual(collected.entries, []);

  // Anonymous-only prohibited graph must still trigger filterProhibitedGraph in buildOntologyWorldModel
  const anonOnlyGraph = JSON.parse(JSON.stringify(SEED));
  anonOnlyGraph.nodes.push({
    type: 'fact',
    layer: 'virtual',
    timeSlice: 'present',
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    attribute: '익명 비밀',
    value: 'ANON-ONLY-SECRET-888',
    label: 'ANON-ONLY-SECRET-888',
    prohibited: true,
  });
  const anonCollected = MapV2.collectProhibitedRecords(anonOnlyGraph);
  assert.equal(anonCollected.ids.size, 0);
  assert.equal(anonCollected.hasProhibited, true);
  assert.deepEqual(anonCollected.entries, []);
  const anonWorldDump = JSON.stringify(MapV2.buildOntologyWorldModel(anonOnlyGraph, { roomId: 'all', subjectId: null }));
  assert.equal(anonWorldDump.includes('ANON-ONLY-SECRET-888'), false, 'anonymous prohibited fact must stay blocked in buildOntologyWorldModel');

  // 3. W7 ON view model exposes 0 ghost rows, 0 count, 0 prohibited values/titles/markers, while keeping allowed facts
  const model = MapV2.buildOntologyWorldLoopModel(graph, {
    resolveRoomName: (cid) => (cid === convLive ? '인프라 Board' : null),
    sourceExists: (cid) => (cid === convDeleted ? false : true),
    layoutWidth: 680,
  });
  assert.equal(model.prohibitedCount, 0);
  assert.deepEqual(model.prohibitedItems, []);
  const serializedModel = JSON.stringify({
    ...model,
    itemsByKey: [...model.itemsByKey.entries()],
  });
  for (const forbiddenText of [
    '기억하지 않기로 한 항목',
    'forbid-1',
    'SENSITIVE-VALUE-998877',
    'PRIVATE-CARD-445566',
    'SENSITIVE-QUOTE-AAA',
    'SECRET-RULE-TEXT-BBB',
    'ANON-PROHIBITED-VALUE-777',
    '익명 비밀',
  ]) {
    assert.equal(serializedModel.includes(forbiddenText), false, `W7 model must not expose ${forbiddenText}`);
  }
  const presentFacts = model.focusedTopic.slices.find((s) => s.slice === 'present').entries.filter((e) => e.kind === 'fact');
  assert.ok(presentFacts.some((f) => f.factId === f128Id && f.title.includes('128GB')), 'allowed fact stays visible in W7 model');
  assert.ok(presentFacts.some((f) => f.factId === 'fact-human-decision'), 'allowed human-decision fact stays visible in W7 model');

  // 4. W7 ON rendered DOM has 0 ghost rows and 0 prohibited text, while allowed facts render normally
  const { body } = await mountCard(t, {
    graph,
    humanMapOn: true,
    worldLoopOn: true,
    roomNameFor: (cid) => (cid === convLive ? '인프라 Board' : null),
    sourceExists: (cid) => (cid === convDeleted ? false : true),
    width: 680,
  });
  const domDump = JSON.stringify(serializeTree(body));
  for (const forbiddenText of [
    '기억하지 않기로 한 항목',
    'forbid-1',
    'SENSITIVE-VALUE-998877',
    'PRIVATE-CARD-445566',
    'SECRET-RULE-TEXT-BBB',
    'ANON-PROHIBITED-VALUE-777',
  ]) {
    assert.equal(domDump.includes(forbiddenText), false, `W7 DOM must not expose ${forbiddenText}`);
  }
  const renderedEntries = byTest(body, 'ontology-human-entry');
  assert.ok(renderedEntries.some((n) => n.dataset?.factId === f128Id && n.textContent.includes('128GB')), 'allowed fact renders in W7 DOM');

  // 5. Used-memory receipt blocking gate remains intact
  const receipt = MapV2.buildUsedMemoryReceipt({
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [
          { id: 'ontology:fact-p4-prohibited', title: 'SENSITIVE-VALUE-998877' },
          { id: 'ontology:fact-p4-policy', title: 'PRIVATE-CARD-445566' },
          { id: `ontology:${f128Id}`, title: 'RAM 128GB' },
        ],
      },
    }],
  }, { graph });
  assert.ok(receipt);
  assert.deepEqual(receipt.factIds, [f128Id]);
  assert.equal(receipt.text.includes('SENSITIVE-VALUE-998877'), false);
  assert.equal(receipt.text.includes('PRIVATE-CARD-445566'), false);
  assert.equal(receipt.text.includes('기억하지 않기로 한 항목'), false);
  assert.equal(receipt.text.includes('RAM 128GB'), true);
});

test('W7 surface JS helpers: used-memory receipt joins receipt block and composer handoff leaves camera/cards untouched', () => {
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const block = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/)?.[0];
  assert.ok(block);

  const composer = new Element('textarea', { class: 'egd-codex-input', data: { threadId: 't-1' } });
  let inputDispatched = 0;
  composer.addEventListener('input', () => { inputDispatched += 1; });
  const camera = { panX: 120, panY: -40, zoom: 1 };
  const openedReceipts = [];
  const fakeState = {
    codex: {
      ontologyWorldLoopUi: true,
      connected: true,
      activeThreadId: 't-1',
      threads: [{ id: 't-1', conversationId: 'conv-1', title: '인프라 Board' }],
    },
  };
  const fakeDoc = {
    querySelectorAll: (sel) => (sel === '.egd-codex-input' ? [composer] : []),
  };
  const el = (tag, props = {}, ...c) => new Element(tag, props, c);
  const fakeOntologyCard = {
    _ontologyState: {},
    _ontologyRender() { this.rendered = true; },
  };
  const api = new Function(
    'state', 'designVirtualWatch', 'window', 'document', 'el', 'Event',
    'ontologyMapV2Module', 'recordChatCard', 'recordWindowPlacement', 'spawnOntologyMapCard',
    'ontologyRecordLinks', 'persistentEntityGeometry', 'safeViewportWorldRect', 'revealOpenCanvasCard',
    `${block}\nreturn { ontologyWorldLoopOn, bridgeOntologyWorldLoopField, ontologyWorldLoopSourceExists, ontologyWorldLoopComposeTalk, drawOntologyWorldLoopReceipt };`,
  )(
    fakeState,
    { isOn: () => true },
    { setTimeout: (fn) => fn() },
    fakeDoc,
    el,
    function FakeEvent(type, opts) { this.type = type; Object.assign(this, opts); },
    () => MapV2,
    () => null,
    () => null,
    () => { openedReceipts.push(fakeOntologyCard); return fakeOntologyCard; },
    { module: () => ({ recordCardShown: () => true }) },
    () => ({}),
    () => ({}),
    () => {},
  );

  // 1. drawOntologyWorldLoopReceipt adds quiet one-line receipt to existing block and click jumps with pendingWorldLoopFocus
  const stack = new Element('div', { class: 'egd-codex-message-stack' });
  const bubbleLine = new Element('div', { class: 'egd-codex-message-line' });
  stack.appendChild(bubbleLine);
  const run = {
    conversationId: 'conv-1',
    runId: 'run-1',
    answerId: 'ans-1',
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [{ id: 'ontology:fact-ram-128', title: '맥북 RAM 128GB', source: 'ontology/facts/fact-ram-128.md' }],
      },
    }],
  };
  const blockNode = api.drawOntologyWorldLoopReceipt({
    activeThread: fakeState.codex.threads[0],
    message: { role: 'assistant', answerId: 'ans-1', conversationId: 'conv-1' },
    messageStack: stack,
    receiptBlock: null,
    after: bubbleLine,
    run,
  });
  assert.ok(blockNode);
  const usedLink = byTest(blockNode, 'chat-used-memory-receipt-link')[0];
  assert.ok(usedLink);
  assert.equal(usedLink.textContent, '이 답에 쓰인 기억 · 맥북 RAM 128GB');
  click(usedLink);
  assert.equal(openedReceipts.length, 1);
  assert.deepEqual(fakeOntologyCard._ontologyState.pendingWorldLoopFocus.factIds, ['fact-ram-128']);
  assert.equal(fakeOntologyCard.rendered, true);

  // 2. ontologyWorldLoopComposeTalk populates composer without moving camera
  const ok = api.ontologyWorldLoopComposeTalk({
    action: 'correct',
    promptText: '"회사 서버"의 기억("용량 · 128GB")을 고칠게: ',
    conversationId: 'conv-1',
    itemKey: 'fact:fact-ram-128',
  });
  assert.equal(ok, true);
  assert.equal(composer.value, '"회사 서버"의 기억("용량 · 128GB")을 고칠게:');
  assert.equal(composer.dataset.memoryLoopAction, 'correct');
  assert.equal(composer.dataset.memoryLoopItem, 'fact:fact-ram-128');
  assert.equal(composer.focused, true);
  assert.equal(inputDispatched, 1);
  assert.deepEqual(camera, { panX: 120, panY: -40, zoom: 1 });

  // 3. sourceExists distinguishes live vs deleted conversations
  assert.equal(api.ontologyWorldLoopSourceExists('conv-1'), true);
  assert.equal(api.ontologyWorldLoopSourceExists('conv-deleted'), false);

  // 4. designVirtualWatch off disables world loop cleanly
  const offApi = new Function(
    'state', 'designVirtualWatch', 'window', 'document', 'el',
    `${block}\nreturn { ontologyWorldLoopOn, drawOntologyWorldLoopReceipt, ontologyWorldLoopComposeTalk };`,
  )(fakeState, { isOn: () => false }, { setTimeout() {} }, fakeDoc, el);
  assert.equal(offApi.ontologyWorldLoopOn(), false);
  assert.equal(offApi.ontologyWorldLoopComposeTalk({ action: 'correct', promptText: 'x' }), false);
  assert.equal(offApi.drawOntologyWorldLoopReceipt({ message: { role: 'assistant', answerId: 'a1' }, messageStack: stack, receiptBlock: null, run }), null);
});

// ---- C. Static Guards ----

test('static guards: BRIDGE_COMPOSITION, bridge capability, single copy constant, designVirtualWatch guard, bridgeDesignVirtualField order, CSS invariants, hygiene', () => {
  const bridgeSrc = fs.readFileSync(path.join(APP_DIR, 'helper/codex-bridge-server.mjs'), 'utf8');
  const checkSrc = fs.readFileSync(path.join(APP_DIR, 'helper/egdesk-real-engine-check.mjs'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const mapV2Src = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs'), 'utf8');
  const ontoSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8');
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

  assert.match(checkSrc, /'EGDESK_ONTOLOGY_WORLD_LOOP'/);
  assert.match(bridgeSrc, /isDefaultOnFlag\(process\.env\.EGDESK_ONTOLOGY_WORLD_LOOP\) \? \{ ontologyWorldLoop: true \} : \{\}/);

  // Single copy constant in EGDeskOntologyMapV2.sys.mjs
  const loopModelBlock = mapV2Src.match(/\/\/ EGDESK_ONTOLOGY_WORLD_LOOP-BEGIN[\s\S]*?\/\/ EGDESK_ONTOLOGY_WORLD_LOOP-END/)?.[0];
  assert.ok(loopModelBlock, 'EGDESK_ONTOLOGY_WORLD_LOOP block in EGDeskOntologyMapV2.sys.mjs');
  assert.equal((loopModelBlock.match(/ONTOLOGY_WORLD_LOOP_COPY = Object\.freeze/g) || []).length, 1);

  // Zero hardcoded Korean & zero egd-design-virtual in W7 JS blocks
  const ontoBlock = ontoSrc.match(/\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/)?.[0];
  const surfaceBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/)?.[0];
  assert.ok(ontoBlock, 'ONTOWORLDLOOP JS block in EGDeskSurfaceOntology.mjs');
  assert.ok(surfaceBlock, 'ONTOWORLDLOOP JS block in eg-desk-surface.uc.js');
  for (const blk of [ontoBlock, surfaceBlock]) {
    const codeOnly = blk.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    assert.doesNotMatch(codeOnly, /[가-힣]/, 'all new user copy must live in ONTOLOGY_WORLD_LOOP_COPY');
    assert.doesNotMatch(blk, /egd-design-virtual/);
  }

  // Look read via designVirtualWatch?.isOn?.() & bridgeOntologyWorldLoopField placed AFTER bridgeDesignVirtualField
  assert.match(surfaceBlock, /designVirtualWatch\?\.isOn\?\.\(\)\s*===\s*true/);
  const dvMatches = [...surfaceSrc.matchAll(/\.\.\.bridgeDesignVirtualField\(bridgeState\)/g)].map((m) => m.index);
  const wlMatches = [...surfaceSrc.matchAll(/typeof bridgeOntologyWorldLoopField === 'function' \? bridgeOntologyWorldLoopField\(bridgeState\)/g)].map((m) => m.index);
  assert.equal(dvMatches.length, 2);
  assert.equal(wlMatches.length, 2);
  assert.ok(wlMatches[0] > dvMatches[0] && wlMatches[0] - dvMatches[0] < 1200, 'first call site follows bridgeDesignVirtualField');
  assert.ok(wlMatches[1] > dvMatches[1] && wlMatches[1] - dvMatches[1] < 1200, 'second call site follows bridgeDesignVirtualField');

  // Pre-look CSS invariants
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const cssBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_WORLD_LOOP */');
  const cssEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_ONTOLOGY_WORLD_LOOP */');
  assert.ok(cssBegin > 0 && cssEnd > cssBegin && cssEnd < lookBegin, 'W7 CSS sits in pre-look flag block before EGD-DESIGN-VIRTUAL-BEGIN');
  const cssBlock = cssSrc.slice(cssBegin, cssEnd + '/* EGD-FLAG-END EGDESK_ONTOLOGY_WORLD_LOOP */'.length);
  const cssNoComments = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(cssNoComments, /egd-design-virtual|egdv-/, 'no virtual look classes/tokens in pre-look CSS');
  assert.doesNotMatch(cssNoComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no color literals');
  assert.doesNotMatch(cssNoComments, /\bopacity\s*:\s*(?:0?\.\d+|\d+(?:\.\d+)?)\b/, 'no opacity literals');
  assert.doesNotMatch(cssNoComments, /backdrop-filter|@keyframes/, 'no backdrop-filter or decorative keyframes');
  assert.match(cssNoComments, /outline:\s*var\(--egd-focus-outline\)/);
  assert.match(cssNoComments, /outline-offset:\s*var\(--egd-focus-outline-offset\)/);
  assert.match(cssNoComments, /prefers-reduced-motion:\s*reduce/);
  assert.match(cssNoComments, /:root\[data-egd-motion="reduce"\]/);

  // Hygiene: no em dash or home path in any new W7 block
  for (const text of [loopModelBlock, ontoBlock, surfaceBlock, cssBlock]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- D. Off-path Byte-Identity Proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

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

test('off-path byte-identity (git show B vs pinned implementation commit): flag-off DOM and unflagged file contents match B byte-for-byte', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
    gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Structural byte-identity outside EGDESK_ONTOLOGY_WORLD_LOOP blocks
  const stripCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_WORLD_LOOP \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_ONTOLOGY_WORLD_LOOP \*\//, '');
  assert.equal(stripCss, gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));

  const stripMapV2 = gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')
    .replace(/\n\n\/\/ EGDESK_ONTOLOGY_WORLD_LOOP-BEGIN[\s\S]*?\n\/\/ EGDESK_ONTOLOGY_WORLD_LOOP-END/, '');
  assert.equal(stripMapV2, gitShow(BASE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs'));

  const stripSurface = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_ONTOLOGY_WORLD_LOOP \(default off\)[^\n]*/g, '');
  assert.equal(stripSurface, gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));

  const stripBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')
    .replace(/\n +\/\/ W7 \(EGDESK_ONTOLOGY_WORLD_LOOP[^\n]*\n +\.\.\.\(process\.env\.EGDESK_ONTOLOGY_WORLD_LOOP === 'on' \? \{ ontologyWorldLoop: true \} : \{\}\),/, '');
  assert.equal(stripBridge, gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));

  const stripCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')
    .replace(/\n +'EGDESK_ONTOLOGY_WORLD_LOOP',[^\n]*/, '');
  assert.equal(stripCheck, gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));

  // 2. Runtime DOM byte-identity with EGDESK_ONTOLOGY_WORLD_LOOP off (both humanMapOn=false and humanMapOn=true)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-world-loop-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const needed = [
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, needed);
  materialize(CANDIDATE_COMMIT, candDir, needed);

  const { graph, convLive } = buildWorldLoopGraph(t);
  const renderOff = async (sideDir, humanMapOn) => {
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
    body.clientWidth = 680;
    const root = new Element('div', { class: 'egd-ontology-card' });
    root.clientWidth = 680;
    root.appendChild(body);
    const cleanup = [];
    const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
    const el = (tag, props = {}, ...c) => {
      const node = new Element(tag, props, c);
      if (node.className === 'egd-ontology-stage') node.clientWidth = 680;
      return node;
    };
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
          humanMapOn: () => humanMapOn,
          worldLoopOn: () => false,
          roomNameFor: (cid) => (cid === convLive ? '인프라 Board' : null),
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
      await settled();
      return JSON.stringify(serializeTree(body));
    } finally {
      cleanup.forEach((fn) => fn());
      globalThis.fetch = oldFetch;
      globalThis.document = oldDoc;
    }
  };

  assert.equal(await renderOff(candDir, false), await renderOff(baseDir, false), 'flag-off debug Map V2 DOM matches B byte-for-byte');
  assert.equal(await renderOff(candDir, true), await renderOff(baseDir, true), 'flag-off W2 human map DOM matches B byte-for-byte');
});
