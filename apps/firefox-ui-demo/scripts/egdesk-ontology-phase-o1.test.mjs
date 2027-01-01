import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs';
import { findNearDuplicateSubjects, lintOntologyGraph, normalizeSubjectKey } from '../helper/egdesk-ontology-lint.mjs';
import { planConflict, priorFacts } from '../helper/egdesk-membrain-conflict.mjs';
import { checkCreateDraft } from '../helper/egdesk-membrain-create.mjs';
import { readMultiThings } from '../helper/egdesk-membrain-facts.mjs';
import { candidatesFromOntologyGraph } from '../helper/egdesk-context-setup.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

function makeNode(id, label, extra = {}) {
  return {
    id,
    label,
    type: 'world_subject',
    layer: 'virtual',
    summary: label,
    aliases: [],
    abbreviations: {},
    path: `ontology/concepts/${id}.md`,
    ontologyPath: `concepts/${id}.md`,
    relations: {},
    relationEdges: [],
    viewCells: [],
    subjectId: null,
    snapshotId: null,
    timeSlice: null,
    snapshotStatus: null,
    continuesFrom: null,
    rootRef: null,
    occurrences: [],
    referenceEdges: [],
    wikiLinks: [],
    body: `# ${label}`,
    ...extra,
  };
}

function openFixtureStore(t, graph) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-onto-o1-'));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.importGraph(graph, { rawGraphJson: JSON.stringify(graph), sourceDocuments: [] });
  return store;
}

function makeRichDuplicateGraph() {
  const snapPresent = {
    snapshotId: 'company-server-dup@present',
    id: 'snap-dup-present-doc',
    label: '회사서버 · 현재',
    subjectId: 'company-server-dup',
    timeSlice: 'present',
    status: 'observed',
    continuesFrom: null,
    rootRef: 'ref-dup-root',
    occurrences: [
      {
        refId: 'ref-dup-root',
        conceptId: 'company-server-dup',
        snapshotId: 'company-server-dup@present',
        snapshotDocId: 'snap-dup-present-doc',
        subjectId: 'company-server-dup',
        timeSlice: 'present',
        status: 'observed',
        parentRef: null,
        layer: 'virtual',
        relation: 'root',
        label: '회사서버',
      },
    ],
    referenceEdges: [],
  };
  return {
    schemaVersion: 3,
    nodes: [
      makeNode('company-server', '회사 서버', {
        aliases: ['메인 서버'],
        abbreviations: { CS: 'Company Server' },
      }),
      makeNode('company-server-dup', '회사서버', {
        aliases: ['사내서버'],
        abbreviations: { SRV: 'Internal Server' },
        relations: { connects_to: ['orion-qa', 'company-server'] },
        relationEdges: [
          { source: 'company-server-dup', relation: 'connects_to', target: 'orion-qa' },
          { source: 'company-server-dup', relation: 'same_as', target: 'company-server' },
        ],
      }),
      makeNode('orion-qa', '오리온-QA', {
        relations: { deployed_on: ['company-server-dup'] },
        relationEdges: [{ source: 'orion-qa', relation: 'deployed_on', target: 'company-server-dup' }],
      }),
      makeNode('board:ops', '운영 보드', { type: 'place', layer: 'runtime' }),
      makeNode('snap-dup-present-doc', '회사서버 · 현재', {
        type: 'composite_snapshot',
        subjectId: 'company-server-dup',
        snapshotId: 'company-server-dup@present',
        timeSlice: 'present',
        snapshotStatus: 'observed',
        rootRef: 'ref-dup-root',
        occurrences: structuredClone(snapPresent.occurrences),
        referenceEdges: [],
      }),
    ],
    edges: [
      { id: 'e-dup-link', source: 'company-server-dup', target: 'company-server', relation: 'related_to', declaredBy: null, kind: 'concept' },
      { id: 'e-orion-dup', source: 'orion-qa', target: 'company-server-dup', relation: 'deployed_on', declaredBy: null, kind: 'concept' },
      {
        id: 'company-server:discussed_at:board:ops',
        source: 'company-server',
        target: 'board:ops',
        relation: 'discussed_at',
        declaredBy: null,
        kind: 'observation',
        count: 2,
        firstAt: 1000,
        lastAt: 2000,
        turns: [{ turnId: 't1', at: 1000 }, { turnId: 't2', at: 2000 }],
      },
      {
        id: 'company-server-dup:discussed_at:board:ops',
        source: 'company-server-dup',
        target: 'board:ops',
        relation: 'discussed_at',
        declaredBy: null,
        kind: 'observation',
        count: 3,
        firstAt: 500,
        lastAt: 3000,
        turns: [{ turnId: 't0', at: 500 }, { turnId: 't3', at: 3000 }],
      },
    ],
    snapshots: [snapPresent],
    occurrences: structuredClone(snapPresent.occurrences),
    referenceEdges: [],
    membrainLog: [],
  };
}

test('O1-1: normalizeSubjectKey & findNearDuplicateSubjects detect Korean/punctuation collisions cleanly', () => {
  assert.equal(normalizeSubjectKey('회사 서버'), '회사서버');
  assert.equal(normalizeSubjectKey('회사서버'), '회사서버');
  assert.equal(normalizeSubjectKey('오리온-QA'), '오리온qa');
  assert.equal(normalizeSubjectKey('오리온 QA'), '오리온qa');
  assert.equal(normalizeSubjectKey('오리온_QA'), '오리온qa');
  assert.equal(normalizeSubjectKey('오리온·QA'), '오리온qa');
  assert.equal(normalizeSubjectKey('  ＭＯＱ  '), 'moq');

  const g = makeRichDuplicateGraph();
  g.nodes.push(makeNode('orion-qa-2', '오리온 QA'));
  // Prohibited node must never surface in near-duplicate findings
  g.nodes.push(makeNode('secret-dup', '회사 서버', { prohibited: true }));
  const frozen = JSON.stringify(g);
  const report = findNearDuplicateSubjects(g);
  assert.equal(JSON.stringify(g), frozen, 'findNearDuplicateSubjects must not mutate input graph');
  assert.equal(report.counts.near_duplicate_subject, 2);
  const serverFinding = report.findings.find(f => f.key === '회사서버');
  const orionFinding = report.findings.find(f => f.key === '오리온qa');
  assert.ok(serverFinding);
  assert.ok(orionFinding);
  assert.deepEqual(serverFinding.refs, ['company-server', 'company-server-dup']);
  assert.equal(serverFinding.refs.includes('secret-dup'), false);
  assert.deepEqual(orionFinding.refs, ['orion-qa', 'orion-qa-2']);
});

test('O1-2: near-duplicate normalization across recordPersonFact, checkCreateDraft, readMultiThings, and MapV2 search', (t) => {
  const store = openFixtureStore(t, {
    schemaVersion: 3,
    nodes: [makeNode('company-server', '회사 서버'), makeNode('orion-qa', '오리온-QA')],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  });

  const r1 = store.recordPersonFact({ subjectTitle: '회사서버', factText: 'SSH 포트는 2222번이다' });
  assert.equal(r1.subjectId, 'company-server');
  assert.equal(r1.createdSubject, false);

  const r2 = store.recordPersonFact({ subjectTitle: '오리온 QA', factText: '배포 점검은 매주 금요일이다' });
  assert.equal(r2.subjectId, 'orion-qa');
  assert.equal(r2.createdSubject, false);

  const draft = checkCreateDraft(JSON.stringify({
    subject: '회사서버',
    components: [{ kind: 'concept', name: 'GPU', parent: null, relation: 'contains', use: null }],
    links: [],
    body: '# 회사서버\n\n테스트',
  }), { existing: false, pool: [], takenSubjectLabels: ['회사 서버'], withDetail: true });
  assert.equal(draft.draft, undefined);
  assert.equal(draft.reason, 'engine_name_rejected');

  const multi = readMultiThings(JSON.stringify({
    things: [
      { name: '회사 서버', fact: '포트 2222' },
      { name: '회사서버', fact: 'OS 우분투 24.04' },
      { name: '오리온-QA', fact: '스테이징 환경' },
      { name: '오리온 QA', fact: 'QA 중복' },
    ],
  }), { checkName: raw => ({ name: raw.trim() }) });
  assert.equal(multi.things.length, 2);

  const g = store.readGraph();
  const w1 = MapV2.buildOntologyWorldModel(g, { query: '오리온QA' });
  assert.equal(w1.subjects.some(s => s.id === 'orion-qa'), true);
  const w2 = MapV2.buildOntologyWorldModel(g, { query: '회사서버' });
  assert.equal(w2.subjects.some(s => s.id === 'company-server'), true);
  const parts = MapV2.splitTextBySearchQuery('오리온-QA 스테이징', '오리온QA');
  assert.equal(parts.some(p => p.match && p.text === '오리온-QA'), true);
});

test('O1-3: mergeSubjects is lossless and 100% byte-for-byte reversible via revertChange', (t) => {
  const store = openFixtureStore(t, makeRichDuplicateGraph());
  store.recordPersonFact({ subjectId: 'company-server', factText: 'GPU는 RTX 4090이다' });
  store.recordPersonFact({ subjectId: 'company-server-dup', factText: 'SSH 포트는 2222번이다' });

  const pre = store.readGraph();
  const preState = JSON.stringify({
    nodes: pre.nodes,
    edges: pre.edges,
    snapshots: pre.snapshots,
    occurrences: pre.occurrences,
    referenceEdges: pre.referenceEdges,
  });

  const merged = store.mergeSubjects('company-server', 'company-server-dup');
  assert.equal(merged.status, 'merged');
  assert.equal(merged.targetId, 'company-server');
  assert.equal(merged.sourceId, 'company-server-dup');
  assert.equal(merged.movedFacts, 1);
  assert.equal(merged.movedSnapshots, 1);
  assert.equal(store.integrity().ok, true);

  const afterMerge = store.readGraph();
  assert.equal(afterMerge.nodes.some(n => n.id === 'company-server-dup'), false);
  const target = afterMerge.nodes.find(n => n.id === 'company-server');
  assert.ok(target.aliases.includes('회사서버'));
  assert.ok(target.aliases.includes('사내서버'));
  assert.equal(target.abbreviations.SRV, 'Internal Server');
  assert.equal(target.abbreviations.CS, 'Company Server');
  assert.equal(afterMerge.nodes.filter(n => n.type === 'fact' && n.about === 'company-server').length, 2);
  assert.equal(afterMerge.snapshots[0].subjectId, 'company-server');
  assert.equal(afterMerge.occurrences[0].conceptId, 'company-server');
  assert.equal(afterMerge.occurrences[0].subjectId, 'company-server');
  // Observation edge counts & timestamps merged cleanly without duplicates
  const obsEdges = afterMerge.edges.filter(e => e.relation === 'discussed_at');
  assert.equal(obsEdges.length, 1);
  assert.equal(obsEdges[0].count, 5);
  assert.equal(obsEdges[0].firstAt, 500);
  assert.equal(obsEdges[0].lastAt, 3000);
  // Self-loop between target and source removed
  assert.equal(afterMerge.edges.some(e => e.source === e.target), false);
  // No near-duplicate subjects remain
  assert.equal(store.findNearDuplicateSubjects().findings.length, 0);

  // Revert restores exact split subjects, facts, edges, snapshots, occurrences byte-for-byte
  const reverted = store.revertChange(merged.changeId);
  assert.equal(reverted.reverted, true);
  assert.equal(store.integrity().ok, true);
  const post = store.readGraph();
  const postState = JSON.stringify({
    nodes: post.nodes,
    edges: post.edges,
    snapshots: post.snapshots,
    occurrences: post.occurrences,
    referenceEdges: post.referenceEdges,
  });
  assert.equal(postState, preState, 'revertChange must restore exact pre-merge graph byte-for-byte');
});

test('O1-4: POST /ontology/subject/merge HTTP route merges & reverts cleanly under local auth', async (t) => {
  const store = openFixtureStore(t, makeRichDuplicateGraph());
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) };
  const call = async (method, url, bodyObj = null, extraOpts = {}) => {
    const sent = [];
    const payload = bodyObj ? JSON.stringify(bodyObj) : '';
    const req = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []);
    req.method = method;
    req.url = url;
    req.headers = {
      host: '127.0.0.1:39218',
      'content-type': 'application/json',
      'x-egdesk-ontology-profile': binding.profileId,
      'x-egdesk-ontology-token': binding.token,
    };
    req.socket = { remoteAddress: '127.0.0.1' };
    await handleOntologyHttp(req, new URL(url, 'http://127.0.0.1:39218'), {
      binding,
      store,
      runtime: {},
      windowLog: () => true,
      ...extraOpts,
      send: (status, data) => sent.push({ status, data }),
    });
    return sent[0];
  };

  // Flag off -> 404
  const off = await call('POST', '/ontology/subject/merge', { targetId: 'company-server', sourceId: 'company-server-dup' }, { windowLog: () => false });
  assert.equal(off.status, 404);

  // Flag on -> 200 merged
  const merged = await call('POST', '/ontology/subject/merge', { targetId: 'company-server', sourceId: 'company-server-dup' });
  assert.equal(merged.status, 200);
  assert.equal(merged.data.status, 'merged');
  assert.ok(merged.data.changeId);

  // Revert via /ontology/log/revert -> restored
  const rev = await call('POST', '/ontology/log/revert', { changeId: merged.data.changeId });
  assert.equal(rev.status, 200);
  assert.equal(rev.data.status, 'reverted');
  assert.equal(store.readGraph().nodes.some(n => n.id === 'company-server-dup'), true);
});

test('O1-5: multi-fact scoped conflict retrieval surfaces oldest relevant fact beyond 3 facts & protects person-confirmed facts', async (t) => {
  const store = openFixtureStore(t, {
    schemaVersion: 3,
    nodes: [makeNode('company-server', '회사 서버')],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  });

  const fGpu = store.applyFactNote({ aboutConceptId: 'company-server', label: '회사 서버 · 사실', text: 'GPU는 RTX 4090 2장이다', provenance: { confirmationId: 'c1', auto: true } });
  store.applyFactNote({ aboutConceptId: 'company-server', label: '회사 서버 · 사실', text: 'OS는 Ubuntu 24.04 LTS다', provenance: { confirmationId: 'c2', auto: true } });
  store.applyFactNote({ aboutConceptId: 'company-server', label: '회사 서버 · 사실', text: 'SSH 포트는 2222번이다', provenance: { confirmationId: 'c3', auto: true } });
  store.applyFactNote({ aboutConceptId: 'company-server', label: '회사 서버 · 사실', text: '내부 IP는 10.0.10.25다', provenance: { confirmationId: 'c4', auto: true } });
  store.applyFactNote({ aboutConceptId: 'company-server', label: '회사 서버 · 사실', text: '백업은 매일 새벽 3시다', provenance: { confirmationId: 'c5', auto: true } });

  const priorsForGpu = priorFacts(store.readGraph(), 'company-server', null, { message: '회사 서버 GPU를 RTX 5090으로 바꿨어' });
  assert.equal(priorsForGpu.length, 3);
  assert.equal(priorsForGpu[0].id, fGpu.nodeId, 'oldest relevant GPU fact must be included in oldest-first order');

  // Person-confirmed fact cannot be silently replaced by AI
  const personFact = store.recordPersonFact({ subjectId: 'company-server', factText: '운영 SSH 포트는 2200번으로 확정' });
  const fakeReplaceAll = {
    decide: async () => ({
      answers: {
        membrain_fact_conflict: { type: 'choice', choice: 'replace', confidence: 0.99, probabilities: [{ value: 'replace', probability: 0.99 }, { value: 'add', probability: 0.01 }] },
        membrain_fact_conflict_target: { type: 'choice', choice: 'prior_3', confidence: 0.98, probabilities: [{ value: 'prior_3', probability: 0.98 }, { value: 'all', probability: 0.02 }] },
      },
    }),
  };
  const planned = await planConflict({
    graph: store.readGraph(),
    aboutId: 'company-server',
    message: '운영 SSH 포트 22번으로 바뀌었어',
    client: fakeReplaceAll,
  });
  assert.equal(planned.mode, 'conflict');
  assert.equal(planned.priors.some(p => p.id === personFact.factId && p.confirmedByPerson), true);
});

test('O1-6: P4/P15 privacy forbid leaves zero trace across store, logs, re-writes, lint, search, recall, Markdown, and Visual Brief', (t) => {
  const store = openFixtureStore(t, {
    schemaVersion: 3,
    nodes: [makeNode('company-server', '회사 서버')],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  });

  // Case A: new subject created solely for a forbidden person_record
  const SECRET_A = '임시인증PIN-948217';
  const recA = store.recordPersonFact({ subjectTitle: '임시출입증', factText: `출입 키패드 코드는 ${SECRET_A}이다` });
  store.applyMemoryForbid({ factId: recA.factId });
  assert.equal(JSON.stringify(store.readGraph()).includes(SECRET_A), false);
  assert.equal(store.readGraph().nodes.some(n => n.id === recA.subjectId), false);

  // Case B: subject with second safe fact survives while first forbidden fact is scrubbed completely
  const SECRET_B = '사내와이파이암호-77319';
  const recB = store.recordPersonFact({ subjectTitle: '회의실네트워크', factText: `비밀번호는 ${SECRET_B}이다` });
  store.recordPersonFact({ subjectId: recB.subjectId, factText: '5GHz 대역을 사용한다' });
  store.applyMemoryForbid({ factId: recB.factId });
  assert.equal(JSON.stringify(store.readGraph()).includes(SECRET_B), false);
  assert.equal(store.readGraph().nodes.some(n => n.id === recB.subjectId), true);

  // Case C: re-write block catches whitespace / case / width variants
  const SECRET_C = 'SecretAccessCode 9912';
  const recC = store.recordPersonFact({ subjectId: 'company-server', factText: SECRET_C });
  store.applyMemoryForbid({ factId: recC.factId });
  assert.throws(() => store.recordPersonFact({ subjectId: 'company-server', factText: 'secretaccesscode   9912' }), err => err.code === 'MEMORY_PROHIBITED');

  // Case D: zero leak across recall, lint, filterProhibitedGraph, search, Markdown, and Visual Brief
  const SECRET_D = '기밀예산코드-551920';
  const recD = store.recordPersonFact({ subjectId: 'company-server', factText: `금지된 메모 ${SECRET_D}` });
  const flagged = structuredClone(store.readGraph());
  const dNode = flagged.nodes.find(n => n.id === recD.factId);
  dNode.prohibited = true;
  dNode.aliases = [SECRET_D];
  const lintOut = lintOntologyGraph(flagged);
  const filtered = MapV2.filterProhibitedGraph({ ...flagged, lint: [...lintOut.findings, { id: 'x:1', kind: 'shared_name', subject: 'company-server', refs: ['company-server', recD.factId], detail: SECRET_D }] });

  assert.equal(JSON.stringify(lintOut).includes(SECRET_D), false);
  assert.equal(JSON.stringify(filtered.lint).includes(SECRET_D), false);
  assert.equal(JSON.stringify(MapV2.buildOntologyWorldModel(flagged, { query: SECRET_D })).includes(SECRET_D), false);
  assert.equal(JSON.stringify(MapV2.buildOntologyHumanModel(flagged, { subjectId: 'company-server' })).includes(SECRET_D), false);
  assert.equal(JSON.stringify(MapV2.buildOntologyWorldLoopModel(flagged, { subjectId: 'company-server' })).includes(SECRET_D), false);
  assert.equal(MapV2.formatSubjectMemoryMarkdown(flagged, 'company-server').includes(SECRET_D), false);
  assert.equal(MapV2.formatAllMemoriesMarkdown(flagged).includes(SECRET_D), false);
  assert.equal(JSON.stringify(MapV2.buildSubjectVisualBrief(flagged, 'company-server')).includes(SECRET_D), false);
  assert.equal(JSON.stringify(MapV2.buildOverviewVisualBrief(flagged)).includes(SECRET_D), false);

  store.applyMemoryForbid({ factId: recD.factId });
  assert.equal(JSON.stringify(candidatesFromOntologyGraph(store.readGraph())).includes(SECRET_D), false);
});

test('O1-7: matchCanvasCardsForSubject scores Browser/File/Memo cards accurately and skips ontology & superseded/prohibited terms', () => {
  const subjectModel = {
    id: 'subj-server',
    label: '서버',
    aliases: ['회사 서버'],
    slices: [
      {
        slice: 'present',
        entries: [
          { title: 'DB는 Supabase를 사용한다', superseded: false },
          { title: '프론트엔드 배포는 Vercel을 사용한다', superseded: false },
          { title: '예전에는 Heroku를 썼다', superseded: true },
          { title: 'SecretVault 내부키', prohibited: true },
        ],
      },
    ],
  };

  const openCards = [
    { id: 'card-supa', kind: 'browser', title: 'Supabase Dashboard', url: 'https://supabase.com/dashboard/project/demo' },
    { id: 'card-vercel', kind: 'browser', title: 'Vercel Deployments', url: 'https://vercel.com/team/app' },
    { id: 'card-file', kind: 'file', title: 'vercel.json', filePath: '/workspace/infra/vercel.json' },
    { id: 'card-memo-hit', kind: 'memo', title: '운영 메모', text: '회사서버 점검 일정 확인' },
    { id: 'card-memo-miss', kind: 'memo', title: '점심 메뉴', text: '오늘 점심은 김치찌개' },
    { id: 'card-heroku', kind: 'browser', title: 'Heroku Dashboard', url: 'https://dashboard.heroku.com/apps' },
    { id: 'card-secret', kind: 'memo', title: 'SecretVault', text: 'SecretVault 메모' },
    { id: 'card-onto', kind: 'ontology', title: '기억 지도 서버', isOntology: true },
  ];

  const matched = MapV2.matchCanvasCardsForSubject(subjectModel, openCards);
  assert.equal(matched.subjectId, 'subj-server');
  assert.ok(matched.matchedCardIds.includes('card-supa'));
  assert.ok(matched.matchedCardIds.includes('card-vercel'));
  assert.ok(matched.matchedCardIds.includes('card-file'));
  assert.ok(matched.matchedCardIds.includes('card-memo-hit'));
  assert.equal(matched.matchedCardIds.includes('card-memo-miss'), false);
  assert.equal(matched.matchedCardIds.includes('card-heroku'), false, 'superseded facts must not drive auto-matching');
  assert.equal(matched.matchedCardIds.includes('card-secret'), false, 'prohibited facts must not drive auto-matching');
  assert.equal(matched.matchedCardIds.includes('card-onto'), false, 'ontology card itself must never be matched');
});

test('O1-8: [관련 카드 묶기] auto-populates detail.cardIds from live matching Canvas cards', async () => {
  const makeFakeEl = (tag, opts = {}) => {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const clsSet = new Set(String(opts.class || '').split(/\s+/).filter(Boolean));
    const elObj = {
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      dataset: { ...(opts.data || {}) },
      style: {},
      children,
      parentNode: null,
      ownerDocument: null,
      isConnected: true,
      textContent: opts.textContent || '',
      value: opts.value || '',
      _browserState: opts.browserState || null,
      _sourceRef: opts.sourceRef || null,
      classList: {
        add: (...c) => c.forEach(x => clsSet.add(x)),
        remove: (...c) => c.forEach(x => clsSet.delete(x)),
        contains: (c) => clsSet.has(c),
      },
      get className() { return [...clsSet].join(' '); },
      set className(v) { clsSet.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(x => clsSet.add(x)); },
      appendChild(child) {
        if (child && typeof child === 'object') {
          child.parentNode = elObj;
          child.ownerDocument = elObj.ownerDocument;
          children.push(child);
        }
        return child;
      },
      append(...nodes) { for (const n of nodes) this.appendChild(n); },
      replaceChildren(...nodes) { children.length = 0; for (const n of nodes) this.appendChild(n); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
        if (ev.type === 'click' && typeof elObj.onclick === 'function') elObj.onclick(ev);
        return true;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const matchOne = (node, s) => {
          const t = s.trim();
          const mTest = t.match(/^\[data-testid="([^"]+)"\]$/);
          if (mTest) return node.dataset?.testid === mTest[1];
          if (t.startsWith('.')) return node.classList?.contains?.(t.slice(1));
          return node.tagName?.toLowerCase() === t.toLowerCase();
        };
        const selectors = sel.split(',').map(s => s.trim());
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (selectors.some(s => {
              const tail = s.includes('>') ? s.split('>').pop().trim() : s;
              return matchOne(ch, tail);
            })) out.push(ch);
            walk(ch);
          }
        };
        walk(elObj);
        return out;
      },
      focus() {},
    };
    return elObj;
  };

  const liveCanvasLayer = makeFakeEl('div', { id: 'egd-canvas-layer' });
  const supaCard = makeFakeEl('div', {
    id: 'browser-supabase',
    class: 'egd-canvas-card egd-browser-card',
    browserState: { title: 'Supabase Dashboard', uri: 'https://supabase.com/dashboard/project/demo' },
  });
  const vercelCard = makeFakeEl('div', {
    id: 'browser-vercel',
    class: 'egd-canvas-card egd-browser-card',
    browserState: { title: 'Vercel Deployments', uri: 'https://vercel.com/team/app' },
  });
  const unrelatedCard = makeFakeEl('div', {
    id: 'memo-lunch',
    class: 'egd-canvas-card egd-memo-card',
    data: { title: '점심 메뉴', memoText: '김치찌개' },
  });
  liveCanvasLayer.append(supaCard, vercelCard, unrelatedCard);

  const fakeDoc = {
    createElement: (tag) => { const n = makeFakeEl(tag); n.ownerDocument = fakeDoc; return n; },
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    querySelectorAll: (sel) => liveCanvasLayer.querySelectorAll(sel),
    querySelector: (sel) => liveCanvasLayer.querySelector(sel),
    getElementById: (id) => (id === 'egd-canvas-layer' ? liveCanvasLayer : null),
    addEventListener() {},
    removeEventListener() {},
    defaultView: { CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } } },
  };
  for (const n of [liveCanvasLayer, supaCard, vercelCard, unrelatedCard]) n.ownerDocument = fakeDoc;

  const cardEl = makeFakeEl('div', { id: 'card-onto-1', class: 'egd-canvas-card egd-ontology-card' });
  const cardBody = makeFakeEl('div', { class: 'egd-card-body' });
  const identitySlot = makeFakeEl('div');
  cardEl.ownerDocument = fakeDoc;
  cardBody.ownerDocument = fakeDoc;
  identitySlot.ownerDocument = fakeDoc;
  cardEl.appendChild(cardBody);

  const el = (tag, props = {}, ...children) => {
    const node = fakeDoc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') node.className = v;
      else if (k === 'data' && v) Object.assign(node.dataset, v);
      else if (k === 'onclick') node.onclick = v;
      else if (k === 'style' && v && typeof v === 'object') Object.assign(node.style, v);
      else if (typeof v === 'string') node.setAttribute(k, v);
    }
    for (const ch of children.flat()) {
      if (ch == null || ch === false) continue;
      if (typeof ch === 'string' || typeof ch === 'number') node.textContent += String(ch);
      else node.appendChild(ch);
    }
    return node;
  };

  const sampleGraph = {
    schemaVersion: 3,
    windowLog: true,
    mapV2: true,
    nodes: [
      makeNode('subj-server', '서버'),
      makeNode('fact-supa', '서버 · 사실', { type: 'fact', about: 'subj-server', subjectId: 'subj-server', timeSlice: 'present', value: 'DB는 Supabase를 사용한다' }),
      makeNode('fact-vercel', '서버 · 사실', { type: 'fact', about: 'subj-server', subjectId: 'subj-server', timeSlice: 'present', value: '프론트엔드 배포는 Vercel을 사용한다' }),
    ],
    edges: [
      { id: 'fact-supa:about:subj-server', source: 'fact-supa', target: 'subj-server', relation: 'about', kind: 'fact' },
      { id: 'fact-vercel:about:subj-server', source: 'fact-vercel', target: 'subj-server', relation: 'about', kind: 'fact' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };

  const origFetch = globalThis.fetch;
  const origDoc = globalThis.document;
  const promoted = [];
  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const okRes = (body) => ({
    ok: true,
    status: 200,
    headers: { get: (n) => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  try {
    globalThis.document = fakeDoc;
    globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
      ? okRes({ version: 1, profileId: PROFILE, token: TOKEN })
      : okRes(sampleGraph));
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
      allocCardSeq: () => 1,
      bridgeUrl: (p) => `http://127.0.0.1:39218${p}`,
      el,
      focusCanvasCard: () => {},
      focusOpenSourceCard: () => {},
      onOpenVisualBrief: () => {},
      ontologyRecordLinks: {
        mapV2Module: () => MapV2,
        mapV2On: () => true,
        humanMapOn: () => true,
        worldLoopOn: () => true,
        promoteEntityFrame: (detail) => promoted.push(detail),
      },
      raiseCardZ: () => {},
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 760, height: 560 }),
      revealPlacedCanvasCard: () => {},
      singletonSourceRef: (k) => k,
      spawnDeskWindowShell: () => ({
        root: cardEl,
        body: cardBody,
        slots: { identity: identitySlot, content: cardBody },
        onResize: () => {},
        registerCleanup: () => {},
      }),
      svgEl: el,
      syncOntologyPresentationState: () => {},
    });

    zone.spawnOntologyMapCard();
    await new Promise(r => setTimeout(r, 25));

    const promoteBtn = cardBody.querySelector('[data-testid="ontology-promote-frame"]');
    assert.ok(promoteBtn, 'promote button must render');
    promoteBtn.dispatchEvent({ type: 'click', currentTarget: promoteBtn });
    assert.equal(promoted.length, 1);
    assert.equal(promoted[0].subjectId, 'subj-server');
    assert.deepEqual([...promoted[0].cardIds].sort(), ['browser-supabase', 'browser-vercel']);
  } finally {
    globalThis.fetch = origFetch;
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
  }
});
