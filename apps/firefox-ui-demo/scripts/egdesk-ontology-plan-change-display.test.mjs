// Round y O-15 (P1-06): plan change ("Windows OS -> Linux") structure recording under
// EGDESK_MEMBRAIN_STRUCTURE_QUESTION, Human Map & Map V2 display of revised plan content & parts,
// revertChange restoration, and off-path byte-identity vs baseline B (4d327667).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import {
  createMembrainOntology,
  planStructureChange,
  CONCEPT_NONE_NEW,
  STRUCTURE_NONE,
} from '../helper/egdesk-membrain-ontology.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));

const BASE_COMMIT = '4d3276677a715ec509ee598322fa62fe970f6c32';
const CANDIDATE_COMMIT = process.env.EGDESK_O15_PLAN_CHANGE_COMMIT || '';

const FUTURE = 'company-server@future';
const WINDOWS_REF = 'future.server.computer.rack.windows';
const P1_06_MSG = '회사 서버 미래 계획 바꿀게. Windows OS 말고 Linux로 설치하기로 했어.';
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 });
const TURN = Object.freeze({ conversationId: 'conv-p106', runId: 'run-p106', answerId: 'ans-p106' });
const PROFILE = 'a'.repeat(64);
const TOKEN = 'b'.repeat(64);

const choice = (value, confidence = 0.95) => ({
  type: 'choice',
  choice: value,
  confidence,
  probabilities: [
    { value, probability: confidence },
    { value: '__other', probability: Math.max(0.01, Number((1 - confidence).toFixed(2))) },
  ],
});

const splitUncertain = (a, b) => ({
  type: 'choice',
  choice: a,
  confidence: 0.48,
  probabilities: [
    { value: a, probability: 0.48 },
    { value: b, probability: 0.45 },
    { value: STRUCTURE_NONE, probability: 0.07 },
  ],
});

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
}

function findAll(root, pred, out = []) {
  if (!root || typeof root !== 'object') return out;
  if (pred(root)) out.push(root);
  for (const c of root.children || []) findAll(c, pred, out);
  return out;
}
const byTest = (root, id) => findAll(root, (n) => n.dataset?.testid === id);
const click = (node) => node.dispatch('click', {});
const settled = () => new Promise((r) => setTimeout(r, 15));
const okRes = (body) => ({
  ok: true,
  status: 200,
  json: async () => body,
  headers: { get: (n) => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
});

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

function makeFixture(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-o15-plan-')));
  const dbPath = path.join(dir, 'ontology.sqlite');
  const store = openOntologyStore({ dbPath });
  store.importGraph(JSON.parse(JSON.stringify(SEED)));
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, dbPath, store };
}

async function waitJob(m, jobId) {
  for (let i = 0; i < 200; i += 1) {
    const j = m.job(jobId);
    if (j && j.status !== 'running') return j;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('MemBrain job did not finish');
}

async function mountCard(t, { graph, humanMapOn = true, mapV2Mod = MapV2, zoneMod = { createOntologyZone }, width = 960 }) {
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
  let cleaned = false;
  const dispose = () => {
    if (cleaned) return;
    cleaned = true;
    cleanup.forEach((fn) => fn());
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  };
  t.after(dispose);

  const zone = zoneMod.createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => mapV2Mod,
      designOn: () => true,
      humanMapOn: () => humanMapOn,
      roomNameFor: () => '물류 Board',
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width, height: 640 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
  });
  const card = zone.spawnOntologyMapCard();
  await settled();
  return { card, body, root, dispose };
}

function makeLeafPlanDecisionClient({ branchBehavior = 'none' } = {}) {
  const calls = [];
  return {
    calls,
    decide: async (request) => {
      calls.push(request);
      const answers = Object.create(null);
      for (const q of request.questions) {
        const values = q.choices.map((c) => c.value);
        if (q.name === 'plan') {
          answers[q.name] = choice('회사 서버 · 미래');
        } else if (q.name === 'transition_kind') {
          answers[q.name] = choice('changed');
        } else if (q.name === 'plan_part') {
          if (values.includes('Windows OS')) {
            answers[q.name] = choice('Windows OS');
          } else if (branchBehavior === 'uncertain') {
            answers[q.name] = splitUncertain('컴퓨터 / PC', '서버랙');
          } else {
            answers[q.name] = choice(STRUCTURE_NONE);
          }
        } else if (q.name === 'replacement') {
          answers[q.name] = choice(values.includes(CONCEPT_NONE_NEW) ? CONCEPT_NONE_NEW : values[values.length - 1]);
        } else {
          answers[q.name] = choice(values[0]);
        }
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 };
    },
  };
}

// ---- 1. P1-06 Recording + Display + Revert under EGDESK_MEMBRAIN_STRUCTURE_QUESTION=on ----

test('P1-06 E2E (structureQuestion=on): "Windows OS 말고 Linux로" updates occurrences & body, renders in Human Map and Map V2, and restores cleanly on revertChange', async (t) => {
  for (const branchBehavior of ['none', 'uncertain']) {
    const fx = makeFixture(t);
    const beforeGraph = fx.store.readGraph();
    const client = makeLeafPlanDecisionClient({ branchBehavior });
    const revisedBody = [
      '# 회사 서버 · 미래',
      '',
      'The real subject remains `company-server`, while this planned snapshot has a different document and composite identity.',
      '',
      'The revised plan is to install Linux on the company server.',
    ].join('\n');

    const membrain = createMembrainOntology({
      enabled: () => true,
      auto: () => true,
      structureQuestion: () => true,
      windowLog: () => true,
      roomOf: () => '물류 Board',
      store: () => fx.store,
      client,
      writeText: async ({ prompt }) => (/Reply with only the short name/.test(prompt) ? 'Linux' : revisedBody),
    });

    const proposed = await membrain.propose({ message: P1_06_MSG, turn: TURN });
    assert.equal(proposed.status, 'proposal', `branchBehavior=${branchBehavior}`);
    assert.equal(proposed.kind, 'change');
    assert.equal(proposed.auto, true);
    assert.deepEqual(proposed.structure, { from: 'Windows OS', to: null });

    const job = await waitJob(membrain, proposed.jobId);
    assert.equal(job.status, 'done');
    assert.match(job.receiptText || '', /Windows OS → Linux/);

    const afterGraph = { ...fx.store.readGraph(), mapV2: true, windowLog: true };
    assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] });

    // Occurrence updated across flat list, snapshot, and doc node
    const occ = afterGraph.occurrences.find((o) => o.refId === WINDOWS_REF);
    assert.equal(occ?.conceptId, 'linux');
    assert.equal(occ?.label, 'Linux');

    // Human Map view model & DOM
    const hvm = MapV2.buildOntologyHumanModel(afterGraph, { resolveRoomName: () => '물류 Board' });
    const futureSlice = hvm.focusedTopic.slices.find((s) => s.slice === 'future');
    const futureSnapEntry = futureSlice.entries.find((e) => e.kind === 'snapshot');
    assert.ok(futureSnapEntry);
    assert.ok(futureSnapEntry.parts.some((p) => p.label === 'Linux'), 'Human Map future parts include Linux');
    assert.ok(!futureSnapEntry.parts.some((p) => p.label === 'Windows OS'), 'Human Map future parts replaced Windows OS');
    assert.equal(futureSnapEntry.bodyText, 'The revised plan is to install Linux on the company server.');

    // World Loop view model preserves bodyText & updated parts
    const wlvm = MapV2.buildOntologyWorldLoopModel(afterGraph, { resolveRoomName: () => '물류 Board' });
    const wlFuture = wlvm.focusedTopic.slices.find((s) => s.slice === 'future').entries.find((e) => e.kind === 'snapshot');
    assert.ok(wlFuture.parts.some((p) => p.label === 'Linux'));
    assert.equal(wlFuture.bodyText, 'The revised plan is to install Linux on the company server.');

    // Human Map DOM + Map V2 debug DOM
    const mounted = await mountCard(t, { graph: afterGraph, humanMapOn: true });
    const { body } = mounted;
    const humanFuture = byTest(body, 'ontology-human-slice').find((el) => el.dataset.timeSlice === 'future');
    assert.ok(humanFuture);
    assert.match(humanFuture.textContent, /Linux/);
    assert.doesNotMatch(humanFuture.textContent, /Windows OS/);
    assert.match(humanFuture.textContent, /The revised plan is to install Linux on the company server\./);
    assert.doesNotMatch(humanFuture.textContent, /The real subject remains/);

    // Switch to Map V2 debug view
    click(byTest(body, 'ontology-human-debug-toggle')[0]);
    const v2Future = byTest(body, 'ontology-map-v2-snapshot').find((el) => el.dataset.snapshotId === FUTURE);
    assert.ok(v2Future);
    assert.match(v2Future.textContent, /Linux/);
    assert.doesNotMatch(v2Future.textContent, /Windows OS/);
    assert.equal(
      byTest(v2Future, 'ontology-map-v2-snapshot-body')[0]?.textContent,
      'The revised plan is to install Linux on the company server.',
    );
    mounted.dispose();

    // Revert restores occurrence, deletes linux node, restores body, and clears plan body display in both views
    const reverted = await membrain.revert({ changeId: job.changeId });
    assert.equal(reverted.status, 'reverted');
    const revertedGraph = { ...fx.store.readGraph(), mapV2: true, windowLog: true };
    assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] });
    assert.equal(revertedGraph.occurrences.find((o) => o.refId === WINDOWS_REF)?.conceptId, 'windows-os');
    assert.equal(revertedGraph.occurrences.find((o) => o.refId === WINDOWS_REF)?.label, 'Windows OS');
    assert.equal(revertedGraph.nodes.some((n) => n.id === 'linux'), false);
    assert.equal(
      revertedGraph.nodes.find((n) => n.id === 'snapshot.company_server.future')?.body,
      beforeGraph.nodes.find((n) => n.id === 'snapshot.company_server.future')?.body,
    );

    const hvmReverted = MapV2.buildOntologyHumanModel(revertedGraph, { resolveRoomName: () => '물류 Board' });
    const revFutureEntry = hvmReverted.focusedTopic.slices.find((s) => s.slice === 'future').entries.find((e) => e.kind === 'snapshot');
    assert.ok(revFutureEntry.parts.some((p) => p.label === 'Windows OS'));
    assert.ok(!revFutureEntry.parts.some((p) => p.label === 'Linux'));
    assert.equal(revFutureEntry.bodyText, undefined);

    const revMounted = await mountCard(t, { graph: revertedGraph, humanMapOn: true });
    const { body: revBody } = revMounted;
    const revHumanFuture = byTest(revBody, 'ontology-human-slice').find((el) => el.dataset.timeSlice === 'future');
    assert.match(revHumanFuture.textContent, /Windows OS/);
    assert.doesNotMatch(revHumanFuture.textContent, /Linux/);
    assert.equal(byTest(revHumanFuture, 'ontology-human-snapshot-body').length, 0);

    click(byTest(revBody, 'ontology-human-debug-toggle')[0]);
    const revV2Future = byTest(revBody, 'ontology-map-v2-snapshot').find((el) => el.dataset.snapshotId === FUTURE);
    assert.match(revV2Future.textContent, /Windows OS/);
    assert.doesNotMatch(revV2Future.textContent, /Linux/);
    assert.equal(byTest(revV2Future, 'ontology-map-v2-snapshot-body').length, 0);
    revMounted.dispose();
  }
});

// ---- 2. Text-only plan change (no occurrence change, exact P1-06 live audit state) + multi-step revert ----

test('P1-06 body-only plan change displays revised plan text in both Human Map and Map V2 (including same-line append & Korean rewrite) and restores on revertChange', async (t) => {
  const fx = makeFixture(t);

  // Untouched seed snapshot must NOT show boilerplate bodyText
  const seedGraph = { ...fx.store.readGraph(), mapV2: true, windowLog: true };
  const seedHvm = MapV2.buildOntologyHumanModel(seedGraph);
  const seedFutureSnap = seedHvm.focusedTopic.slices.find((s) => s.slice === 'future').entries.find((e) => e.kind === 'snapshot');
  assert.equal(seedFutureSnap.bodyText, undefined);
  const seedWvm = MapV2.buildOntologyWorldModel(seedGraph);
  const seedV2Snap = seedWvm.subjects.find((s) => s.id === 'company-server').timeColumns.future.snapshots[0];
  assert.equal(seedV2Snap.planText, undefined);

  // Change #1: same-line appended sentence (without occurrence change)
  const sameLineBody = '# 회사 서버 · 미래\n\nThe real subject remains `company-server`, while this planned snapshot has a different document and composite identity. The revised plan is to install Linux on the company server.';
  const c1 = fx.store.applySnapshotTransition({
    kind: 'change',
    snapshotId: FUTURE,
    body: sameLineBody,
    provenance: { confirmationId: 'conf-c1', source: 'membrain', roomName: '물류 Board', messageSnippet: P1_06_MSG },
  });

  const g1 = { ...fx.store.readGraph(), mapV2: true, windowLog: true };
  const h1 = MapV2.buildOntologyHumanModel(g1);
  assert.equal(
    h1.focusedTopic.slices.find((s) => s.slice === 'future').entries.find((e) => e.kind === 'snapshot').bodyText,
    'The revised plan is to install Linux on the company server.',
  );
  const mounted1 = await mountCard(t, { graph: g1, humanMapOn: true });
  const { body: dom1 } = mounted1;
  assert.equal(
    byTest(dom1, 'ontology-human-snapshot-body')[0]?.textContent,
    'The revised plan is to install Linux on the company server.',
  );
  click(byTest(dom1, 'ontology-human-debug-toggle')[0]);
  assert.equal(
    byTest(dom1, 'ontology-map-v2-snapshot-body')[0]?.textContent,
    'The revised plan is to install Linux on the company server.',
  );
  mounted1.dispose();

  // Change #2: full Korean rewrite
  const c2 = fx.store.applySnapshotTransition({
    kind: 'change',
    snapshotId: FUTURE,
    body: '# 회사 서버 · 미래\n\nWindows OS 말고 Ubuntu Linux로 설치할 계획이다.',
    provenance: { confirmationId: 'conf-c2', source: 'membrain', roomName: '물류 Board' },
  });
  const g2 = { ...fx.store.readGraph(), mapV2: true, windowLog: true };
  assert.equal(
    MapV2.buildOntologyHumanModel(g2).focusedTopic.slices.find((s) => s.slice === 'future').entries.find((e) => e.kind === 'snapshot').bodyText,
    'Windows OS 말고 Ubuntu Linux로 설치할 계획이다.',
  );

  // Revert Change #2 -> falls back to Change #1
  fx.store.revertChange(c2.changeId);
  const gAfterRev2 = { ...fx.store.readGraph(), mapV2: true, windowLog: true };
  assert.equal(
    MapV2.buildOntologyHumanModel(gAfterRev2).focusedTopic.slices.find((s) => s.slice === 'future').entries.find((e) => e.kind === 'snapshot').bodyText,
    'The revised plan is to install Linux on the company server.',
  );

  // Revert Change #1 -> back to untouched seed (no planText / bodyText)
  fx.store.revertChange(c1.changeId);
  const gAfterRev1 = { ...fx.store.readGraph(), mapV2: true, windowLog: true };
  assert.equal(
    MapV2.buildOntologyHumanModel(gAfterRev1).focusedTopic.slices.find((s) => s.slice === 'future').entries.find((e) => e.kind === 'snapshot').bodyText,
    undefined,
  );
  assert.equal(
    MapV2.buildOntologyWorldModel(gAfterRev1).subjects.find((s) => s.id === 'company-server').timeColumns.future.snapshots[0].planText,
    undefined,
  );

  // Completed or cancelled plan does not leak planText into past/present
  fx.store.applySnapshotTransition({
    kind: 'change',
    snapshotId: FUTURE,
    body: '# 회사 서버 · 미래\n\nLinux 설치 예정.',
    provenance: { confirmationId: 'conf-c3', source: 'membrain' },
  });
  fx.store.applySnapshotTransition({
    kind: 'cancel',
    snapshotId: FUTURE,
    provenance: { confirmationId: 'conf-cancel', source: 'membrain' },
  });
  const cancelledGraph = { ...fx.store.readGraph(), mapV2: true, windowLog: true };
  const cancelledSnap = MapV2.buildOntologyWorldModel(cancelledGraph)
    .subjects.find((s) => s.id === 'company-server')
    .timeColumns.past.snapshots.find((s) => s.snapshotId === FUTURE);
  assert.equal(cancelledSnap.planText, undefined);
});

// ---- 3. Non-replacing message under structureQuestion=on still returns 'none' cleanly ----

test('planStructureChange (structureQuestion=on): non-replacing plan change returns none without fabricating a structure replacement', async () => {
  const calls = [];
  const client = {
    decide: async (request) => {
      calls.push(request);
      const q = request.questions[0];
      return { answers: { [q.name]: choice(STRUCTURE_NONE) }, model: 'fake', usage: USAGE, latencyMs: 1 };
    },
  };
  const out = await planStructureChange({
    graph: SEED,
    snapshotId: FUTURE,
    planTitle: '회사 서버 · 미래',
    message: '회사 서버 설치 일정을 다음 달로 미루기로 했어.',
    client,
    structureQuestion: true,
  });
  assert.equal(out.status, 'none');
  assert.equal(calls.length, 2, 'asks branches first, then leaves');
  assert.ok(calls[1].questions[0].choices.some((c) => c.value === 'Windows OS'));
});

// ---- 4. Off-path byte-identity vs fixed baseline commit B (git show, EGUARD-safe) ----

function isGuardError(err) {
  return err?.code === 'EGUARD' || err?.cause?.code === 'EGUARD';
}

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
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

test('off-path byte-identity (git show baseline B vs pinned O-15 fix commit): all existing flags OFF matches B byte-for-byte', async (t) => {
  if (!CANDIDATE_COMMIT) {
    return t.skip('CANDIDATE_COMMIT is pinned right after the O-15 implementation commit');
  }
  try {
    gitShow(BASE_COMMIT, 'helper/egdesk-membrain-ontology.mjs');
    gitShow(CANDIDATE_COMMIT, 'helper/egdesk-membrain-ontology.mjs');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by guard.mjs (EGUARD)');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Untouched files are 100% byte-identical to baseline B
  for (const untouched of [
    'overlay/JS/eg-desk-surface.uc.js',
    'overlay/CSS/eg-desk-surface.uc.css',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-ontology-http.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ]) {
    assert.equal(gitShow(CANDIDATE_COMMIT, untouched), gitShow(BASE_COMMIT, untouched), `${untouched} must be untouched`);
  }

  // 2. Runtime off-path comparison: materialize baseline B and candidate into isolated temp dirs
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-o15-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');

  const helperFiles = [
    'helper/egdesk-membrain-ontology.mjs',
    'helper/egdesk-context-setup.mjs',
    'helper/egdesk-ontology-agent-scope.mjs',
    'helper/egdesk-membrain-facts.mjs',
    'helper/egdesk-membrain-plan-time.mjs',
    'helper/egdesk-membrain-create.mjs',
    'helper/egdesk-membrain-branch.mjs',
    'helper/egdesk-membrain-split-batch.mjs',
    'helper/egdesk-membrain-auto.mjs',
    'helper/egdesk-membrain-conflict.mjs',
    'helper/egdesk-ontology-window-log.mjs',
    'helper/egdesk-decision-questions.mjs',
    'helper/egdesk-decision-runtime.mjs',
    'helper/egdesk-decision-provider-fallback.mjs',
    'helper/egdesk-decision-text.mjs',
    'helper/egdesk-ontology-ambiguity.mjs',
    'helper/egdesk-ontology-store.mjs',
    'helper/egdesk-ontology-seed-plan.mjs',
    'helper/egdesk-membrain-dream.mjs',
    'helper/egdesk-membrain-dream-schema.mjs',
    'helper/egdesk-membrain-dream-evidence.mjs',
    'helper/egdesk-membrain-dream-gate.mjs',
    'helper/egdesk-sqlite-runtime.mjs',
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, helperFiles);
  materialize(CANDIDATE_COMMIT, candDir, helperFiles);

  const baseMem = await import(pathToFileURL(path.join(baseDir, 'helper/egdesk-membrain-ontology.mjs')));
  const candMem = await import(pathToFileURL(path.join(candDir, 'helper/egdesk-membrain-ontology.mjs')));
  const baseMap = await import(pathToFileURL(path.join(baseDir, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')));
  const candMap = await import(pathToFileURL(path.join(candDir, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')));
  const baseZone = await import(pathToFileURL(path.join(baseDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));
  const candZone = await import(pathToFileURL(path.join(candDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));

  // 2a. MemBrain disabled (EGDESK_MEMBRAIN_ONTOLOGY=off)
  const runDisabled = async (mod) => {
    const m = mod.createMembrainOntology({
      enabled: () => false,
      store: () => null,
      client: { decide: async () => { throw new Error('must not call'); } },
      writeText: async () => { throw new Error('must not call'); },
    });
    return JSON.stringify(await m.propose({ message: P1_06_MSG, turn: TURN }));
  };
  assert.equal(await runDisabled(candMem), await runDisabled(baseMem));

  // 2b. planStructureChange with EGDESK_MEMBRAIN_STRUCTURE_QUESTION=off
  const runStructOff = async (mod) => {
    const calls = [];
    const client = {
      decide: async (request) => {
        calls.push(request);
        const q = request.questions[0];
        const v = q.choices.map((c) => c.value);
        const pick = q.name === 'plan_part' ? 'Windows OS' : v[v.length - 1];
        return { answers: { [q.name]: choice(pick) }, usage: USAGE };
      },
    };
    const res = await mod.planStructureChange({
      graph: SEED,
      snapshotId: FUTURE,
      planTitle: '회사 서버 · 미래',
      message: P1_06_MSG,
      client,
      structureQuestion: false,
    });
    return JSON.stringify({ calls, res });
  };
  assert.equal(await runStructOff(candMem), await runStructOff(baseMem));

  // 2c. Overlay DOM with EGDESK_ONTOLOGY_MAP_V2=off & EGDESK_ONTOLOGY_HUMAN_MAP=off
  const renderOff = async (zoneMod, mapV2Mod) => {
    const offGraph = JSON.parse(JSON.stringify(SEED)); // no mapV2: true
    const mounted = await mountCard(t, { graph: offGraph, humanMapOn: false, mapV2Mod, zoneMod });
    try {
      return JSON.stringify(serializeTree(mounted.body));
    } finally {
      mounted.dispose();
    }
  };
  assert.equal(await renderOff(candZone, candMap), await renderOff(baseZone, baseMap));

  // 2d. Unchanged seed graph in Human Map & Map V2 view models
  const fixedNow = Date.UTC(2026, 11, 6, 7, 0, 0);
  assert.equal(
    JSON.stringify(candMap.buildOntologyWorldModel(SEED)),
    JSON.stringify(baseMap.buildOntologyWorldModel(SEED)),
  );
  assert.equal(
    JSON.stringify(candMap.buildOntologyHumanModel(SEED, { nowMs: fixedNow })),
    JSON.stringify(baseMap.buildOntologyHumanModel(SEED, { nowMs: fixedNow })),
  );
});
