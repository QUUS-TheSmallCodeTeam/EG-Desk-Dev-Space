// Round w 10b (flag EGDESK_MEMBRAIN_FACT_SPLIT, capability membrainFactSplit, default off):
// Tests model-normalized displayFact vs verbatim provenance quote separation across
// store, MemBrain FACTS, DREAM, ontology HTTP, W2/W7 view models, W2 Surface DOM,
// eg-desk-surface.uc.js V9 capability/designVirtualWatch wiring, static guards
// (no keyword/regex stripping, BRIDGE_COMPOSITION, V9 hook scope, single copy constant),
// and off-path byte-identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { createDream } from '../helper/egdesk-membrain-dream.mjs';
import { dreamSlice } from '../helper/egdesk-\
membrain-dream-schema.mjs';
import { createMembrainOntology } from '../helper/egdesk-membrain-ontology.mjs';
import { factStatementPrompt, readFactStatement, validateDisplayFact } from '../helper/egdesk-membrain-facts.mjs';
import { handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));

const BASE_COMMIT = '33af9273e445cad74d58a0331e72634aa516a380';
const CANDIDATE_COMMIT = process.env.EGDESK_MEMBRAIN_FACT_SPLIT_COMMIT || 'b0e5abd8289fef8956c1050204f854a2dbd98227';

// ---- Minimal DOM mock (aligned with egdesk-ontology-human-map.test.mjs) ----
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
    this.clientWidth = 960;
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
  focus() {}
}

function byTest(root, tid) {
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.dataset?.testid === tid) out.push(n);
    for (const c of n.children || []) walk(c);
  };
  walk(root);
  return out;
}

function click(el) { el.dispatch('click', { button: 0 }); }

function serializeTree(node) {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return null;
  return {
    tag: node.tagName,
    cls: node.className,
    data: { ...node.dataset },
    attrs: { ...node.attrs },
    hidden: Boolean(node.hidden),
    children: (node.children || []).map(serializeTree),
  };
}

const PROFILE = 'a'.repeat(64);
const TOKEN = 'b'.repeat(64);
const okRes = (data) => ({
  ok: true,
  status: 200,
  headers: { get: (k) => (String(k).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
  async json() { return data; },
  async text() { return JSON.stringify(data); },
});

const settled = () => new Promise((r) => setTimeout(r, 25));

function openSeedStore(t) {
  const db = openOntologyStore({ dbPath: ':memory:' });
  db.importGraph(SEED);
  t.after(() => db.close());
  return db;
}

const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 });
const choiceAns = (value, confidence = 0.95) => ({
  type: 'choice',
  choice: value,
  confidence,
  probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }],
});

function fakeFactClient(targetValue = 'MacBook') {
  return {
    async decide(request) {
      const answers = Object.create(null);
      for (const q of request.questions) {
        const vals = (q.choices ?? []).map((c) => c.value);
        if (q.name === 'membrain_fact_kind') {
          answers[q.name] = choiceAns(vals.includes('fact') ? 'fact' : vals[0]);
        } else if (q.name === 'membrain_fact_target') {
          const hit = vals.find((v) => v === targetValue) ?? vals[0];
          answers[q.name] = choiceAns(hit);
        } else {
          const none = vals.find((v) => /none|없음|no listed|other/i.test(v)) ?? vals.at(-1);
          answers[q.name] = choiceAns(none);
        }
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 };
    },
  };
}

async function waitJob(membrain, jobId) {
  for (let i = 0; i < 200 && membrain.job(jobId)?.status === 'running'; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  return membrain.job(jobId);
}

// ---- A. DREAM factSplit=true: separation, literalSpan boundary, no keyword stripping ----

test('DREAM factSplit=true: stores model displayFact alongside verbatim quote, validates literalSpan strictly, and never strips directives by regex', async (t) => {
  const db = openSeedStore(t);
  const prompts = [];
  let responder = async () => ({ reportedScopes: [], operations: [] });
  const dream = createDream({
    store: () => db,
    factSplit: true,
    engine: async (run, prompt) => {
      prompts.push(prompt);
      return JSON.stringify(await responder(run, prompt));
    },
    waitMs: 10,
  });

  // 1. world_observation with separated displayFact + verbatim quote
  const utter1 = '오리온-QA 노트북 색상은 실버야. 기억해 줘.';
  responder = async () => ({
    reportedScopes: [],
    operations: [
      {
        kind: 'world_observation',
        temporalBasis: 'ongoing',
        topic: '오리온-QA 노트북',
        statement: '오리온-QA 노트북 색상은 실버야',
        displayFact: '오리온-QA 노트북 색상은 실버',
        timeSlice: 'present',
        layer: 'physical',
        evidence: [{ turnId: 't1', quote: utter1, mood: 'statement' }],
      },
    ],
  });
  dream.enqueue('room-1', { id: 't1', text: utter1, answerId: 'a1' });
  await dream.flush('room-1');
  assert.match(prompts[0], /displayFact/, 'factSplit=true appends displayFact instruction to DREAM prompt');

  const log1 = db.changeLog().at(-1);
  assert.equal(log1.kind, 'dream_world_observation');
  assert.equal(log1.provenance.evidence[0].quote, utter1);
  const factNode1 = db.readGraph().nodes.find((n) => n.type === 'fact' && n.topic === '오리온-QA 노트북');
  assert.ok(factNode1, 'world_observation fact saved');
  assert.equal(factNode1.displayFact, '오리온-QA 노트북 색상은 실버');
  assert.equal(factNode1.value, '오리온-QA 노트북 색상은 실버야');

  // 2. Fabricated evidence quote MUST be rejected even when displayFact looks clean
  const utter2 = '베가-QA 모니터 크기는 27인치야. 알아둬.';
  responder = async () => ({
    reportedScopes: [],
    operations: [
      {
        kind: 'world_observation',
        temporalBasis: 'ongoing',
        topic: '베가-QA 모니터',
        statement: '베가-QA 모니터 크기는 27인치야',
        displayFact: '베가-QA 모니터 크기는 27인치',
        timeSlice: 'present',
        layer: 'physical',
        evidence: [{ turnId: 't2', quote: '베가-QA 모니터 크기는 32인치야', mood: 'statement' }],
      },
    ],
  });
  dream.enqueue('room-1', { id: 't2', text: utter2, answerId: 'a2' });
  await dream.flush('room-1');
  const log2 = db.changeLog().at(-1);
  assert.equal(log2.kind, 'dream_rejected');
  assert.equal(log2.reason, 'unquoted');

  // 3. Invalid or null displayFact falls back losslessly (omits displayFact, keeps verbatim value & evidence)
  const badDisplayFacts = [
    null,
    '',
    '   ',
    '첫 줄\n둘째 줄',
    '제어문자\x07포함',
    '제어문자\x7f포함',
    '유니코드\u2028줄바꿈',
    '유니코드\u2029문단',
    '코드 ```block``` 포함',
    '{"displayFact":"json"}',
    '[' + 'a' + ']',
    '가'.repeat(301),
  ];
  for (let i = 0; i < badDisplayFacts.length; i += 1) {
    const tid = `t3_${i}`;
    const topic3 = `시리우스-QA 배터리-${i}`;
    const stmt3 = `${topic3} 용량은 80Wh야`;
    const utter3 = `${stmt3}. 기억해 줘.`;
    responder = async () => ({
      reportedScopes: [],
      operations: [
        {
          kind: 'world_observation',
          temporalBasis: 'ongoing',
          topic: topic3,
          statement: stmt3,
          displayFact: badDisplayFacts[i],
          timeSlice: 'present',
          layer: 'physical',
          evidence: [{ turnId: tid, quote: utter3, mood: 'statement' }],
        },
      ],
    });
    dream.enqueue('room-bad', { id: tid, text: utter3, answerId: `a3_${i}` });
    await dream.flush('room-bad');
    const row = db.changeLog().at(-1);
    assert.equal(row.kind, 'dream_world_observation', `bad displayFact[${i}] falls back losslessly`);
    assert.equal(row.provenance.evidence[0].quote, utter3, `bad displayFact[${i}] preserves verbatim evidence`);
    const saved = db.readGraph().nodes.find((n) => n.type === 'fact' && n.topic === topic3);
    assert.ok(saved, `bad displayFact[${i}] saved fact node`);
    assert.equal(saved.value, stmt3);
    assert.equal(saved.displayFact, undefined, `bad displayFact[${i}] omits displayFact`);
  }

  // 3b. dreamSlice omits displayFact when factSplit is off, includes it when factSplit is true
  const sliceTurns = [{ id: 'ts1', text: '오리온-QA 노트북 확인', answer: '' }];
  const sliceOff = dreamSlice(db.readGraph(), sliceTurns, null);
  const sliceOn = dreamSlice(db.readGraph(), sliceTurns, null, { factSplit: true });
  const offOrion = sliceOff.nodes.find((n) => n.type === 'fact' && n.topic === '오리온-QA 노트북');
  const onOrion = sliceOn.nodes.find((n) => n.type === 'fact' && n.topic === '오리온-QA 노트북');
  assert.ok(offOrion && onOrion);
  assert.equal(Object.hasOwn(offOrion, 'displayFact'), false, 'dreamSlice omits displayFact when factSplit is off');
  assert.equal(onOrion.displayFact, '오리온-QA 노트북 색상은 실버', 'dreamSlice includes displayFact when factSplit is true');

  // 4. Behavioral proof: host does NOT strip "기억해 줘." by keyword/regex from displayFact
  const utter4 = '리겔-QA 서버 위치는 부산이야. 기억해 줘.';
  const uncleanedFromModel = '리겔-QA 서버 위치는 부산. 기억해 줘.';
  responder = async () => ({
    reportedScopes: [],
    operations: [
      {
        kind: 'world_observation',
        temporalBasis: 'ongoing',
        topic: '리겔-QA 서버',
        statement: '리겔-QA 서버 위치는 부산이야',
        displayFact: uncleanedFromModel,
        timeSlice: 'present',
        layer: 'physical',
        evidence: [{ turnId: 't4', quote: utter4, mood: 'statement' }],
      },
    ],
  });
  dream.enqueue('room-1', { id: 't4', text: utter4, answerId: 'a4' });
  await dream.flush('room-1');
  const factNode4 = db.readGraph().nodes.find((n) => n.type === 'fact' && n.topic === '리겔-QA 서버');
  assert.equal(factNode4.displayFact, uncleanedFromModel, 'host must not strip phrases from model displayFact');

  // 5. Scoped fact + value_change preserves priorValue verbatim matching and updates displayFact
  const present = {
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    timeSlice: 'present',
    occurrenceId: 'present.server.computer.macbook.ram',
  };
  const utter5 = '맥북 회사 서버 메모리는 지금 32GB야. 기억해 줘.';
  responder = async () => ({
    reportedScopes: [],
    operations: [
      {
        kind: 'fact',
        ...present,
        attribute: 'capacity',
        value: '32GB',
        displayFact: '맥북 RAM 용량은 32GB',
        evidence: [{ turnId: 't5', quote: utter5, mood: 'statement' }],
      },
    ],
  });
  dream.enqueue('room-2', { id: 't5', text: utter5, answerId: 'a5' });
  await dream.flush('room-2');
  const scopedRow1 = db.changeLog().at(-1);
  assert.equal(scopedRow1.kind, 'dream_fact');
  const priorId = scopedRow1.added[0].key;
  assert.equal(db.readGraph().nodes.find((n) => n.id === priorId).displayFact, '맥북 RAM 용량은 32GB');

  const utter6 = '현재 회사 서버 맥북 RAM을 64GB로 올렸어. 알아둬.';
  responder = async () => ({
    reportedScopes: [],
    operations: [
      {
        kind: 'value_change',
        ...present,
        priorId,
        priorValue: '32GB',
        attribute: 'capacity',
        value: '64GB',
        displayFact: '맥북 RAM 용량은 64GB',
        evidence: [{ turnId: 't6', quote: utter6, mood: 'statement' }],
      },
    ],
  });
  dream.enqueue('room-2', { id: 't6', text: utter6, answerId: 'a6' });
  await dream.flush('room-2');
  const scopedRow2 = db.changeLog().at(-1);
  assert.equal(scopedRow2.kind, 'dream_value_change');
  const newNodeEntry = scopedRow2.added.find((a) => a.collection === 'nodes');
  assert.ok(newNodeEntry, 'value_change added a fact node');
  const newNode = db.readGraph().nodes.find((n) => n.id === newNodeEntry.key);
  assert.equal(newNode.displayFact, '맥북 RAM 용량은 64GB');
  assert.equal(newNode.value, '64GB');
  assert.equal(db.readGraph().nodes.find((n) => n.id === priorId).supersededBy, newNode.id);

  // 5b. Scoped fact with null/invalid displayFact falls back losslessly to verbatim value
  const diskOcc = {
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    timeSlice: 'present',
    occurrenceId: 'present.server.computer.macbook.disk',
  };
  const utter5b = '맥북 회사 서버 디스크는 2TB야. 기억해 줘.';
  responder = async () => ({
    reportedScopes: [],
    operations: [
      {
        kind: 'fact',
        ...diskOcc,
        attribute: 'disk',
        value: '2TB',
        displayFact: null,
        evidence: [{ turnId: 't5b', quote: utter5b, mood: 'statement' }],
      },
    ],
  });
  dream.enqueue('room-2', { id: 't5b', text: utter5b, answerId: 'a5b' });
  await dream.flush('room-2');
  const scopedNullRow = db.changeLog().at(-1);
  assert.equal(scopedNullRow.kind, 'dream_fact');
  const diskNode = db.readGraph().nodes.find((n) => n.id === scopedNullRow.added.find((a) => a.collection === 'nodes').key);
  assert.equal(diskNode.value, '2TB');
  assert.equal(diskNode.displayFact, undefined);

  // 6. reportedScopes still blocks direct world_observation even with factSplit=true
  const utter7 = '김 대리가 델타-QA 서버는 16GB라고 했어.';
  responder = async () => ({
    reportedScopes: [{ turnId: 't7', quote: '델타-QA 서버는 16GB라고 했어.', source: '김 대리' }],
    operations: [
      {
        kind: 'world_observation',
        temporalBasis: 'ongoing',
        topic: '델타-QA 서버',
        statement: '델타-QA 서버는 16GB',
        displayFact: '델타-QA 서버 메모리는 16GB',
        timeSlice: 'present',
        layer: 'physical',
        evidence: [{ turnId: 't7', quote: '델타-QA 서버는 16GB라고 했어.', mood: 'statement' }],
      },
    ],
  });
  dream.enqueue('room-3', { id: 't7', text: utter7, answerId: 'a7' });
  await dream.flush('room-3');
  const reportedRow = db.changeLog().at(-1);
  assert.equal(reportedRow.kind, 'dream_rejected');
  assert.equal(reportedRow.reason, 'reported_scope_only');
});

// ---- B. MemBrain FACTS factSplit=true + store validation + HTTP graph marker ----

test('MemBrain FACTS factSplit=true: delegates displayFact to writer model, verifies quote literalSpan, falls back losslessly, and reverts cleanly', async (t) => {
  // Unit checks on readFactStatement & validateDisplayFact
  const msg = '맥북 색상은 실버야. 기억해 줘.';
  const promptText = factStatementPrompt({ message: msg, targetLabel: 'MacBook' });
  assert.match(promptText, /displayFact/);
  assert.match(promptText, /quote/);
  assert.equal(validateDisplayFact('정상 사실'), '정상 사실');
  assert.equal(validateDisplayFact('두\n줄'), null);
  assert.equal(validateDisplayFact('a\0b'), null);
  assert.equal(validateDisplayFact('a\x07b'), null);
  assert.equal(validateDisplayFact('a\x1bb'), null);
  assert.equal(validateDisplayFact('a\x7fb'), null);
  assert.equal(validateDisplayFact('a\u2028b'), null);
  assert.equal(validateDisplayFact('a\u2029b'), null);
  assert.equal(validateDisplayFact('a'.repeat(301)), null);
  assert.equal(validateDisplayFact('```code```'), null);
  assert.equal(validateDisplayFact('{"a":1}'), null);

  // Fabricated quote rejected by literalSpan
  const badQuote = readFactStatement(JSON.stringify({ displayFact: '맥북 색상은 실버', quote: '없는 문장' }), { message: msg });
  assert.equal(badQuote.reason, 'unquoted_fact');

  // Behavioral no-keyword-stripping check in readFactStatement
  const uncleaned = readFactStatement(
    JSON.stringify({ displayFact: '맥북 색상은 실버. 알아둬.', quote: msg }),
    { message: msg },
  );
  assert.equal(uncleaned.displayFact, '맥북 색상은 실버. 알아둬.');
  assert.equal(uncleaned.evidenceSpan.quote, msg);

  // End-to-end MemBrain single fact with factSplit=true
  const db = openSeedStore(t);
  let writerReply = JSON.stringify({ displayFact: '맥북 색상은 실버', quote: msg });
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    factSplit: () => true,
    store: () => db,
    client: fakeFactClient('MacBook'),
    writeText: async () => writerReply,
  });

  const turn = { conversationId: 'c-facts', runId: 'r-1', answerId: 'a-1' };
  const prop = await m.propose({ message: msg, turn });
  assert.equal(prop.status, 'proposal');
  assert.equal(prop.kind, 'fact');
  const started = m.confirm({ proposalId: prop.proposalId, turn });
  const job = await waitJob(m, started.jobId);
  assert.equal(job.status, 'done');

  const g1 = db.readGraph();
  const savedNode = g1.nodes.find((n) => n.type === 'fact' && n.value === msg);
  assert.ok(savedNode, 'fact node saved with verbatim value');
  assert.equal(savedNode.displayFact, '맥북 색상은 실버');
  const savedLog = db.changeLog().find((r) => r.changeId === job.changeId);
  assert.equal(savedLog.provenance.evidence[0].quote, msg);
  assert.equal(savedLog.provenance.evidence[0].start, 0);
  assert.equal(savedLog.provenance.evidence[0].end, msg.length);

  // Revert removes cleanly
  const rev = db.revertChange(job.changeId);
  assert.equal(rev.changeId, job.changeId);
  assert.equal(db.readGraph().nodes.some((n) => n.id === savedNode.id), false);

  // Fallback when writer returns null (e.g. Antigravity boundary) or fabricated quote
  const fallbacks = [null, JSON.stringify({ displayFact: '맥북 색상은 골드', quote: '존재하지 않는 원문' })];
  for (let idx = 0; idx < fallbacks.length; idx += 1) {
    const reply = fallbacks[idx];
    writerReply = reply;
    const msg2 = `맥북 무게는 1.6kg야. 기억해 줘. (${reply ? 'badquote' : 'null'})`;
    const fbTurn = { conversationId: 'c-facts', runId: `r-fb-${idx}`, answerId: `a-fb-${idx}` };
    const p2 = await m.propose({ message: msg2, turn: fbTurn });
    assert.equal(p2.status, 'proposal');
    const s2 = m.confirm({ proposalId: p2.proposalId, turn: fbTurn });
    const j2 = await waitJob(m, s2.jobId);
    assert.equal(j2.status, 'done', 'lossless fallback succeeds');
    const fbNode = db.readGraph().nodes.find((n) => n.type === 'fact' && n.value === msg2);
    assert.ok(fbNode);
    assert.equal(fbNode.displayFact, undefined, 'no displayFact attached on fallback');
  }

  // Store direct applyFactNote / applyFactNotes displayFact validation
  const baseProv = { confirmationId: 'conf-direct-1' };
  const okNote = db.applyFactNote({ aboutConceptId: 'macbook', label: 'MacBook · 사실', text: '원문입니다', displayFact: '정리된 사실', provenance: baseProv });
  assert.equal(db.readGraph().nodes.find((n) => n.id === okNote.nodeId).displayFact, '정리된 사실');
  assert.throws(() => db.applyFactNote({ aboutConceptId: 'macbook', label: 'MacBook · 사실', text: '원문', displayFact: '줄\n바꿈', provenance: { confirmationId: 'conf-direct-2' } }), /displayFact/);
  assert.throws(() => db.applyFactNote({ aboutConceptId: 'macbook', label: 'MacBook · 사실', text: '원문', displayFact: '제어\x07문자', provenance: { confirmationId: 'conf-direct-2b' } }), /displayFact/);
  assert.throws(() => db.applyFactNote({ aboutConceptId: 'macbook', label: 'MacBook · 사실', text: '원문', displayFact: '구분\u2028문자', provenance: { confirmationId: 'conf-direct-2c' } }), /displayFact/);
  assert.throws(() => db.applyFactNote({ aboutConceptId: 'macbook', label: 'MacBook · 사실', text: '원문', displayFact: 'x'.repeat(301), provenance: { confirmationId: 'conf-direct-3' } }), /displayFact/);
  assert.throws(() => db.applyFactNotes({ things: [{ aboutConceptId: 'macbook', label: 'MacBook · 사실', text: '원문', displayFact: 'a\u2029b' }], provenance: { confirmationId: 'conf-direct-4' } }), /displayFact/);

  // Ontology HTTP /ontology/graph marker: present only when factSplit is on
  const binding = { profileId: PROFILE, token: TOKEN };
  const makeReq = () => ({
    method: 'GET',
    url: '/ontology/graph',
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:39218', 'x-egdesk-ontology-profile': PROFILE, 'x-egdesk-ontology-token': TOKEN },
  });
  let offStatus = 0, offBody = null, onStatus = 0, onBody = null;
  await handleOntologyHttp(makeReq(), new URL('http://127.0.0.1:39218/ontology/graph'), {
    binding, store: db, port: 39218, factSplit: () => false,
    send: (st, data) => { offStatus = st; offBody = data; },
  });
  await handleOntologyHttp(makeReq(), new URL('http://127.0.0.1:39218/ontology/graph'), {
    binding, store: db, port: 39218, factSplit: () => true,
    send: (st, data) => { onStatus = st; onBody = data; },
  });
  assert.equal(offStatus, 200);
  assert.equal(onStatus, 200);
  assert.equal(Object.hasOwn(offBody, 'factSplit'), false);
  assert.equal(onBody.factSplit, true);
});

// ---- C. W2 Memory Card + W7 World Loop + Surface DOM + designVirtualWatch ----

function buildSplitSampleGraph(t, { withFlagMarker = true, withProhibited = false } = {}) {
  const db = openSeedStore(t);
  const utter = '오리온-QA 노트북 색상은 실버야. 기억해 줘.';
  const legacyUtter = '오리온-QA 노트북은 사내 테스트용이야.';
  const dream = createDream({
    store: () => db,
    factSplit: true,
    engine: async () => JSON.stringify({
      reportedScopes: [],
      operations: [
        {
          kind: 'world_observation',
          temporalBasis: 'ongoing',
          topic: '오리온-QA 노트북',
          statement: '오리온-QA 노트북 색상은 실버야',
          displayFact: '오리온-QA 노트북 색상은 실버',
          timeSlice: 'present',
          layer: 'physical',
          evidence: [{ turnId: 't1', quote: utter, mood: 'statement' }],
        },
      ],
    }),
    waitMs: 10,
  });
  return (async () => {
    dream.enqueue('conv-orion', { id: 't1', text: utter, answerId: 'ans-orion-1' });
    await dream.flush('conv-orion');
    const graph = db.readGraph();
    // Add a legacy fact (no displayFact) on the same subject
    const subject = graph.nodes.find((n) => n.type === 'world_subject' && n.label === '오리온-QA 노트북');
    graph.nodes.push({
      id: 'fact-legacy-1',
      type: 'fact',
      label: '오리온-QA 노트북',
      topic: '오리온-QA 노트북',
      subjectId: subject.id,
      about: subject.id,
      value: legacyUtter,
      timeSlice: 'present',
      layer: 'physical',
    });
    if (withProhibited) {
      graph.nodes.push({
        id: 'fact-forbid-1',
        type: 'fact',
        label: '비밀 항목',
        topic: '오리온-QA 노트북',
        subjectId: subject.id,
        about: subject.id,
        value: '절대-비공개-원문-999',
        displayFact: '절대-비공개-정리사실-999',
        prohibited: true,
        timeSlice: 'present',
        layer: 'physical',
      });
    }
    return {
      graph: { ...graph, mapV2: true, ...(withFlagMarker ? { factSplit: true } : {}) },
      subjectId: subject.id,
      utter,
      legacyUtter,
    };
  })();
}

test('W2 & W7 view models: displayFact shown as card title, verbatim quote in provenance, legacy fallback, P4 prohibited stripped', async (t) => {
  const { graph, subjectId, utter, legacyUtter } = await buildSplitSampleGraph(t, { withFlagMarker: true, withProhibited: true });

  // ON: displayFact preferred, provenance keeps verbatim quote, hasSplitFact=true
  const onModel = MapV2.buildOntologyHumanModel(graph, { subjectId, resolveRoomName: () => '오리온 QA 방' });
  const presentEntries = onModel.focusedTopic.slices.find((s) => s.slice === 'present').entries;
  const splitEntry = presentEntries.find((e) => e.title === '오리온-QA 노트북 색상은 실버');
  assert.ok(splitEntry, 'displayFact shown as primary fact title');
  assert.equal(splitEntry.hasSplitFact, true);
  assert.equal(splitEntry.provenance.quotes[0], utter, 'provenance preserves verbatim quote');
  assert.equal(onModel.itemsByKey.get(splitEntry.itemKey).hasSplitFact, true);

  // Legacy node (without displayFact) falls back to value and has no hasSplitFact
  const legacyEntry = presentEntries.find((e) => e.title === legacyUtter);
  assert.ok(legacyEntry, 'legacy fact still rendered with verbatim value');
  assert.equal(legacyEntry.hasSplitFact, undefined);

  // P4 prohibited node stripped completely (both displayFact and value)
  const onDump = JSON.stringify(onModel);
  assert.equal(onDump.includes('절대-비공개-정리사실-999'), false);
  assert.equal(onDump.includes('절대-비공개-원문-999'), false);

  // W7 talkActions use displayFact when factSplit is active
  const w7Model = MapV2.buildOntologyWorldLoopModel(graph, { subjectId, resolveRoomName: () => '오리온 QA 방' });
  const w7Split = w7Model.focusedTopic.slices.find((s) => s.slice === 'present').entries.find((e) => e.title === '오리온-QA 노트북 색상은 실버');
  assert.ok(w7Split);
  assert.match(w7Split.talkActions.correct.promptText, /오리온-QA 노트북 색상은 실버/);
  assert.doesNotMatch(w7Split.talkActions.correct.promptText, /기억해 줘/);
  assert.equal(JSON.stringify(w7Model).includes('절대-비공개-정리사실-999'), false);

  // Fallback to node.value in provenance when evidence.quotes is absent on a split fact
  const graphNoEvQuote = JSON.parse(JSON.stringify(graph));
  graphNoEvQuote.membrainLog = [];
  const noEvModel = MapV2.buildOntologyHumanModel(graphNoEvQuote, { subjectId, factSplit: true });
  const noEvSplit = noEvModel.focusedTopic.slices.find((s) => s.slice === 'present').entries.find((e) => e.title === '오리온-QA 노트북 색상은 실버');
  assert.ok(noEvSplit);
  assert.equal(noEvSplit.hasSplitFact, true);
  assert.equal(noEvSplit.provenance.quotes[0], '오리온-QA 노트북 색상은 실버야');

  // Same-text displayFact === quote/value does NOT duplicate quote or set hasSplitFact
  const graphSameText = JSON.parse(JSON.stringify(graph));
  graphSameText.membrainLog = [];
  const orionFact = graphSameText.nodes.find((n) => n.type === 'fact' && n.displayFact === '오리온-QA 노트북 색상은 실버');
  orionFact.value = '오리온-QA 노트북 색상은 실버';
  const sameModel = MapV2.buildOntologyHumanModel(graphSameText, { subjectId, factSplit: true });
  const sameEntry = sameModel.focusedTopic.slices.find((s) => s.slice === 'present').entries.find((e) => e.title === '오리온-QA 노트북 색상은 실버');
  assert.ok(sameEntry);
  assert.equal(sameEntry.hasSplitFact, undefined, 'no split flag when displayFact equals value and no distinct quote');
  assert.deepEqual(sameEntry.provenance.quotes, [], 'no duplicate fallback quote when identical to displayFact');

  // OFF (factSplit: false): ignores displayFact and matches graph without displayFact
  const offModel = MapV2.buildOntologyHumanModel({ ...graph, factSplit: undefined }, { subjectId, resolveRoomName: () => '오리온 QA 방' });
  const offPresent = offModel.focusedTopic.slices.find((s) => s.slice === 'present').entries;
  assert.equal(offPresent.some((e) => e.title === '오리온-QA 노트북 색상은 실버'), false);
  assert.ok(offPresent.some((e) => e.title === '오리온-QA 노트북 색상은 실버야'));
  assert.equal(offPresent.some((e) => Object.hasOwn(e, 'hasSplitFact')), false);
});

async function mountW2Card(t, { graph, designOn = true, factSplitOn = false, humanMapOn = true } = {}) {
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
  const close = () => {
    while (cleanup.length) {
      const fn = cleanup.pop();
      try { fn(); } catch { /* ignore */ }
    }
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  };
  t.after(close);
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => designOn,
      humanMapOn: () => humanMapOn,
      factSplitOn: () => factSplitOn,
      roomNameFor: () => '오리온 QA 방',
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
  });
  zone.spawnOntologyMapCard();
  await settled();
  return { root, body, close };
}

test('W2 Surface DOM: shows displayFact + provenance quote label only when factSplitOn && designOn; off or designVirtual off matches off-path DOM byte-for-byte', async (t) => {
  const { graph, utter } = await buildSplitSampleGraph(t, { withFlagMarker: true });
  const graphNoSplit = { ...graph };
  delete graphNoSplit.factSplit;

  // 1. ON + designVirtual ON
  const on = await mountW2Card(t, { graph, designOn: true, factSplitOn: true });
  const topicTab = byTest(on.body, 'ontology-human-topic').find((n) => /오리온-QA 노트북/.test(n.textContent));
  assert.ok(topicTab);
  click(topicTab);
  const onEntry = byTest(on.body, 'ontology-human-entry').find((n) => n.textContent.includes('오리온-QA 노트북 색상은 실버'));
  assert.ok(onEntry, 'W2 card entry displays displayFact');
  assert.equal(onEntry.textContent.includes('기억해 줘'), false, 'directive phrase not in W2 card title');
  click(onEntry);
  const provPane = byTest(on.body, 'ontology-human-provenance')[0];
  assert.equal(provPane.hidden, false);
  assert.equal(byTest(provPane, 'ontology-human-provenance-title')[0].textContent, '오리온-QA 노트북 색상은 실버');
  assert.equal(byTest(provPane, 'ontology-human-provenance-quote-label')[0].textContent, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.originalQuoteLabel);
  assert.equal(byTest(provPane, 'ontology-human-provenance-quote')[0].textContent, utter);
  on.close();

  // 2. ON capability but designVirtual OFF -> suppresses split display, matches pure off-path DOM with designVirtual OFF byte-for-byte
  const designOffWithFlag = await mountW2Card(t, { graph, designOn: false, factSplitOn: true });
  click(byTest(designOffWithFlag.body, 'ontology-human-topic').find((n) => /오리온-QA 노트북/.test(n.textContent)));
  click(byTest(designOffWithFlag.body, 'ontology-human-entry').find((n) => n.textContent.includes('실버야')));
  assert.equal(byTest(designOffWithFlag.body, 'ontology-human-provenance-quote-label').length, 0);
  const domDesignOffFlag = JSON.stringify(serializeTree(designOffWithFlag.body));
  designOffWithFlag.close();

  const designOffPure = await mountW2Card(t, { graph: graphNoSplit, designOn: false, factSplitOn: false });
  click(byTest(designOffPure.body, 'ontology-human-topic').find((n) => /오리온-QA 노트북/.test(n.textContent)));
  click(byTest(designOffPure.body, 'ontology-human-entry').find((n) => n.textContent.includes('실버야')));
  const domDesignOffPure = JSON.stringify(serializeTree(designOffPure.body));
  designOffPure.close();
  assert.equal(domDesignOffFlag, domDesignOffPure);

  // 3. capability OFF + designVirtual ON -> suppresses split display even if graph carries displayFact
  const capOff = await mountW2Card(t, { graph, designOn: true, factSplitOn: false });
  click(byTest(capOff.body, 'ontology-human-topic').find((n) => /오리온-QA 노트북/.test(n.textContent)));
  click(byTest(capOff.body, 'ontology-human-entry').find((n) => n.textContent.includes('실버야')));
  assert.equal(byTest(capOff.body, 'ontology-human-provenance-quote-label').length, 0);
  capOff.close();

  // 4. Same-text displayFact === quote suppresses redundant originalQuoteLabel in provenance pane
  const sameGraph = JSON.parse(JSON.stringify(graph));
  for (const log of sameGraph.membrainLog || []) {
    for (const ev of log.provenance?.evidence || []) {
      if (ev.quote === utter) ev.quote = '오리온-QA 노트북 색상은 실버';
    }
  }
  const sameCard = await mountW2Card(t, { graph: sameGraph, designOn: true, factSplitOn: true });
  click(byTest(sameCard.body, 'ontology-human-topic').find((n) => /오리온-QA 노트북/.test(n.textContent)));
  click(byTest(sameCard.body, 'ontology-human-entry').find((n) => n.textContent.includes('오리온-QA 노트북 색상은 실버')));
  assert.equal(byTest(sameCard.body, 'ontology-human-provenance-quote-label').length, 0, 'no redundant quote label when quote === displayFact');
  sameCard.close();

  // 5. V2 debug view gates displayFact on designOn && factSplitOn
  const dbgOff = await mountW2Card(t, { graph, designOn: false, factSplitOn: true, humanMapOn: false });
  assert.equal(dbgOff.body.textContent.includes('오리온-QA 노트북 색상은 실버야'), true);
  dbgOff.close();
  const dbgCapOff = await mountW2Card(t, { graph, designOn: true, factSplitOn: false, humanMapOn: false });
  assert.equal(dbgCapOff.body.textContent.includes('오리온-QA 노트북 색상은 실버야'), true);
  dbgCapOff.close();
});

test('eg-desk-surface.uc.js V9 membrainFactSplit block: zero DOM queries/mutations when off, reactive to designVirtualWatch toggle when on', async () => {
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const block = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-END/)?.[0];
  assert.ok(block, 'MEMBRAINFACTSPLIT V9 block exists in eg-desk-surface.uc.js');

  let lookOn = true;
  let queryCalls = 0;
  let renderCalls = 0;
  let observerCb = null;
  let observerObserved = 0;
  let observerDisconnected = 0;
  const mockCards = [{ _ontologyGraph: { mapV2: true }, _ontologyRender: () => { renderCalls += 1; } }];
  const state = { codex: {} };
  const designVirtualWatch = { isOn: () => lookOn };
  class FakeMutationObserver {
    constructor(cb) { observerCb = cb; }
    observe() { observerObserved += 1; }
    disconnect() { observerDisconnected += 1; }
  }
  const listeners = new Map();
  const mockWindow = {
    MutationObserver: FakeMutationObserver,
    setTimeout: (fn) => { fn(); return 1; },
    addEventListener: (ev, fn) => { listeners.set(ev, fn); },
    removeEventListener: (ev) => { listeners.delete(ev); },
  };
  const mockDocument = {
    documentElement: {},
    querySelectorAll: () => { queryCalls += 1; return mockCards; },
  };

  const harness = new Function('state', 'designVirtualWatch', 'window', 'document', `${block}\nreturn { membrainFactSplitOn, bridgeMembrainFactSplitField, syncMembrainFactSplitActive };`);
  const api = harness(state, designVirtualWatch, mockWindow, mockDocument);

  // Off path: capability absent -> no state key, 0 DOM queries, 0 observers, toggling look does nothing
  assert.deepEqual(api.bridgeMembrainFactSplitField({ capabilities: {} }), {});
  assert.equal(api.membrainFactSplitOn(), false);
  assert.equal(queryCalls, 0);
  assert.equal(renderCalls, 0);
  assert.equal(observerObserved, 0);
  lookOn = false;
  assert.equal(api.membrainFactSplitOn(), false);
  lookOn = true;
  assert.deepEqual(api.bridgeMembrainFactSplitField({ capabilities: { membrainFactSplit: false } }), {});
  assert.equal(queryCalls, 0);
  assert.equal(renderCalls, 0);
  assert.equal(observerObserved, 0);

  // On path: capability true + designVirtualWatch true -> active and rerenders on look toggle
  Object.assign(state.codex, api.bridgeMembrainFactSplitField({ capabilities: { membrainFactSplit: true } }));
  assert.equal(state.codex.membrainFactSplitUi, true);
  assert.equal(api.membrainFactSplitOn(), true);
  assert.equal(observerObserved, 1);
  assert.equal(renderCalls, 1);

  lookOn = false;
  observerCb();
  assert.equal(api.membrainFactSplitOn(), false);
  assert.equal(renderCalls, 2);

  lookOn = true;
  observerCb();
  assert.equal(api.membrainFactSplitOn(), true);
  assert.equal(renderCalls, 3);

  // Turn capability back off -> disconnects observer and rerenders back to off state
  Object.assign(state.codex, api.bridgeMembrainFactSplitField({ capabilities: {} }));
  assert.equal(state.codex.membrainFactSplitUi, false);
  assert.equal(api.membrainFactSplitOn(), false);
  assert.equal(observerDisconnected, 1);
  assert.equal(renderCalls, 4);
});

// ---- D. Static guards: BRIDGE_COMPOSITION, V9 hook scope, no keyword stripping, copy, hygiene ----

test('static guards: BRIDGE_COMPOSITION, capability, V9 hook scope, onCodexChange first line, single copy constant, zero keyword-stripping rules, hygiene', () => {
  const bridgeSrc = fs.readFileSync(path.join(APP_DIR, 'helper/codex-bridge-server.mjs'), 'utf8');
  const mapV2Src = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs'), 'utf8');
  const ontoSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8');
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

  // 1. BRIDGE_COMPOSITION & capability
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_MEMBRAIN_FACT_SPLIT'));
  assert.match(bridgeSrc, /\.\.\.\(process\.env\.EGDESK_MEMBRAIN_FACT_SPLIT === 'on' \? \{ membrainFactSplit: true \} : \{\}\),/);

  // 2. V9 hook scope & onCodexChange pinned first line
  assert.deepEqual(scopeProblems(surfaceSrc).problems, []);
  const onCodexIdx = surfaceSrc.indexOf('const onCodexChange = () => {');
  assert.ok(onCodexIdx > 0);
  const firstLineAfter = surfaceSrc.slice(onCodexIdx).split('\n')[1].trim();
  assert.equal(firstLineAfter, 'refreshDecisionOnTurnEnd();');

  // 3. Surface block uses designVirtualWatch?.isOn?.(), no egd-design-virtual, no hardcoded Korean
  const surfaceBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-MEMBRAINFACTSPLIT-JS-END/)?.[0];
  assert.ok(surfaceBlock);
  assert.match(surfaceBlock, /designVirtualWatch\?\.isOn\?\.\(\)\s*===\s*true/);
  assert.doesNotMatch(surfaceBlock, /egd-design-virtual/);
  assert.doesNotMatch(surfaceBlock.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'), /[가-힣]/);
  assert.equal(MapV2.ONTOLOGY_HUMAN_MAP_TEXT.originalQuoteLabel, '원래 한 말');
  assert.equal(Object.isFrozen(MapV2.ONTOLOGY_HUMAN_MAP_TEXT), true);

  // 4. Zero keyword/regex stripping rules for memory directives in any modified module
  const checkedModules = [
    'helper/egdesk-ontology-store.mjs',
    'helper/egdesk-membrain-facts.mjs',
    'helper/egdesk-membrain-ontology.mjs',
    'helper/egdesk-membrain-dream.mjs',
    `helper/egdesk-${'membrain-dream-schema'}.mjs`,
    'helper/egdesk-ontology-http.mjs',
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ];
  const directiveStripPattern = /\.replace\s*\([^)]*(?:기억해|알아둬|메모해|저장해|잊지\s*말고|remember\s+that|keep\s+in\s+mind)/i;
  for (const rel of checkedModules) {
    const src = fs.readFileSync(path.join(APP_DIR, rel), 'utf8');
    assert.doesNotMatch(src, directiveStripPattern, `no keyword/regex directive stripping allowed in ${rel}`);
  }

  // 5. Hygiene: no em-dash or home path in new blocks
  assert.doesNotMatch(surfaceBlock, /\u2014|\/Users\//);
  assert.doesNotMatch(mapV2Src.match(/\/\/ EGDESK_ONTOLOGY_HUMAN_MAP-BEGIN[\s\S]*?\/\/ EGDESK_ONTOLOGY_HUMAN_MAP-END/)?.[0] || '', /\u2014|\/Users\//);
  assert.doesNotMatch(ontoSrc.match(/\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/)?.[0] || '', /\u2014|\/Users\//);
});

// ---- E. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit hash, got ${ref}`);
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function materialize(ref, dir, files) {
  for (const rel of files) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, gitShow(ref, rel), 'utf8');
  }
}

function listHelperModules(ref) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit hash, got ${ref}`);
  return execFileSync('git', ['ls-tree', '-r', '--name-only', ref, 'apps/firefox-ui-demo/helper'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 24,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.mjs') && !line.endsWith('.test.mjs'))
    .map((line) => line.replace(/^apps\/firefox-ui-demo\//, ''));
}

test('off-path byte-identity (git show B vs pinned implementation commit): DREAM, MemBrain FACTS, HTTP, W2/W7 models, and Surface DOM match B byte-for-byte when flag is off', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned in stage-2 commit');
  try {
    gitShow(BASE_COMMIT, 'helper/egdesk-membrain-dream.mjs');
    gitShow(CANDIDATE_COMMIT, 'helper/egdesk-membrain-dream.mjs');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-fact-split-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');

  const overlayFiles = [
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, [...listHelperModules(BASE_COMMIT), ...overlayFiles]);
  materialize(CANDIDATE_COMMIT, candDir, [...listHelperModules(CANDIDATE_COMMIT), ...overlayFiles]);

  const norm = (val) => JSON.stringify(val)
    .replace(/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/g, 'TIME')
    .replace(/(changeId|confirmationId|proposalId|jobId)":"[^"]+"/g, '$1":"ID"');

  async function runOffPath(sideDir) {
    const storeMod = await import(pathToFileURL(path.join(sideDir, 'helper/egdesk-ontology-store.mjs')));
    const dreamMod = await import(pathToFileURL(path.join(sideDir, 'helper/egdesk-membrain-dream.mjs')));
    const ontoMod = await import(pathToFileURL(path.join(sideDir, 'helper/egdesk-membrain-ontology.mjs')));
    const httpMod = await import(pathToFileURL(path.join(sideDir, 'helper/egdesk-ontology-http.mjs')));
    const mapMod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')));
    const zoneMod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));

    const db = storeMod.openOntologyStore({ dbPath: ':memory:' });
    db.importGraph(SEED);
    try {
      // 1. DREAM off path
      const dreamPrompts = [];
      const dream = dreamMod.createDream({
        store: () => db,
        engine: async (_run, prompt) => {
          dreamPrompts.push(prompt);
          return JSON.stringify({
            reportedScopes: [],
            operations: [
              {
                kind: 'world_observation',
                temporalBasis: 'ongoing',
                topic: '오리온-QA 노트북',
                statement: '오리온-QA 노트북 색상은 실버야',
                timeSlice: 'present',
                layer: 'physical',
                evidence: [{ turnId: 't1', quote: '오리온-QA 노트북 색상은 실버야. 기억해 줘.', mood: 'statement' }],
              },
            ],
          });
        },
        waitMs: 10,
      });
      dream.enqueue('c-off', { id: 't1', text: '오리온-QA 노트북 색상은 실버야. 기억해 줘.', answerId: 'a1' });
      await dream.flush('c-off');

      // 2. MemBrain FACTS off path
      const factPrompts = [];
      const m = ontoMod.createMembrainOntology({
        enabled: () => true,
        factsEnabled: () => true,
        store: () => db,
        client: fakeFactClient('MacBook'),
        now: () => 1_700_000_000_000,
        writeText: async ({ prompt }) => { factPrompts.push(prompt); return 'unused'; },
      });
      const turn = { conversationId: 'c-off', runId: 'r1', answerId: 'a2' };
      const prop = await m.propose({ message: '맥북 색상은 실버야. 기억해 줘.', turn });
      const started = m.confirm({ proposalId: prop.proposalId, turn });
      const job = await waitJob(m, started.jobId);

      // 3. HTTP /ontology/graph off path
      let httpStatus = 0, httpGraph = null;
      await httpMod.handleOntologyHttp(
        { method: 'GET', url: '/ontology/graph', socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:39218', 'x-egdesk-ontology-profile': PROFILE, 'x-egdesk-ontology-token': TOKEN } },
        new URL('http://127.0.0.1:39218/ontology/graph'),
        { binding: { profileId: PROFILE, token: TOKEN }, store: db, port: 39218, mapV2: () => true, send: (st, data) => { httpStatus = st; httpGraph = data; } },
      );
      assert.equal(httpStatus, 200);

      // 4. W2 + W7 models off path
      const fixedNow = Date.UTC(2026, 11, 6, 0, 0, 0);
      const humanModel = mapMod.buildOntologyHumanModel(httpGraph, { nowMs: fixedNow, layoutWidth: 960 });
      const worldLoopModel = mapMod.buildOntologyWorldLoopModel(httpGraph, { nowMs: fixedNow, layoutWidth: 960 });

      // 5. Surface DOM off path (both designOn=true and designOn=false)
      const renderDom = async (designOn) => {
        const oldFetch = globalThis.fetch;
        const oldDoc = globalThis.document;
        globalThis.fetch = async (url) => {
          if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
          return okRes(httpGraph);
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
            ontologyRecordLinks: { mapV2Module: () => mapMod, designOn: () => designOn, humanMapOn: () => true },
            raiseCardZ: () => 1,
            resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }),
            revealPlacedCanvasCard() {},
            singletonSourceRef: () => ({}),
            spawnDeskWindowShell: () => desk,
            svgEl: el,
            syncOntologyPresentationState() {},
          });
          zone.spawnOntologyMapCard();
          await settled();
          const firstEntry = byTest(body, 'ontology-human-entry')[0];
          if (firstEntry) click(firstEntry);
          return serializeTree(body);
        } finally {
          cleanup.forEach((fn) => fn());
          globalThis.fetch = oldFetch;
          globalThis.document = oldDoc;
        }
      };

      const domVirtual = await renderDom(true);
      const domBase = await renderDom(false);
      return {
        dreamPrompts,
        factPrompts,
        prop: norm(prop),
        job: norm(job),
        graph: norm(httpGraph),
        humanModel: norm(humanModel),
        worldLoopModel: norm(worldLoopModel),
        domVirtual: norm(domVirtual),
        domBase: norm(domBase),
      };
    } finally {
      db.close();
    }
  }

  const baseOut = await runOffPath(baseDir);
  const candOut = await runOffPath(candDir);
  assert.deepEqual(candOut.dreamPrompts, baseOut.dreamPrompts, 'DREAM prompt byte-identical');
  assert.deepEqual(candOut.factPrompts, baseOut.factPrompts, 'MemBrain FACTS prompt calls byte-identical (0)');
  assert.equal(candOut.prop, baseOut.prop, 'MemBrain propose result byte-identical');
  assert.equal(candOut.job, baseOut.job, 'MemBrain job result byte-identical');
  assert.equal(candOut.graph, baseOut.graph, '/ontology/graph JSON byte-identical');
  assert.equal(candOut.humanModel, baseOut.humanModel, 'W2 human model byte-identical');
  assert.equal(candOut.worldLoopModel, baseOut.worldLoopModel, 'W7 world loop model byte-identical');
  assert.equal(candOut.domVirtual, baseOut.domVirtual, 'W2 Surface DOM (virtual) byte-identical');
  assert.equal(candOut.domBase, baseOut.domBase, 'W2 Surface DOM (base) byte-identical');
});
