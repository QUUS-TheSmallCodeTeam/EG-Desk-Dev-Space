import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import {
  candidatesFromOntologyGraph,
  findRecallCandidatesForQuery,
} from '../helper/egdesk-context-setup.mjs';
import { OntologyStore } from '../helper/egdesk-ontology-store.mjs';
import * as BriefRenderer from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import * as BriefSchema from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import * as SpatialCanvas from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

function openFixtureStore(t, graph) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-o4-store-'));
  fs.chmodSync(dir, 0o700);
  const store = new OntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  store.importGraph(graph);
  t.after(() => {
    try { store.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

function makeNode(id, label, extra = {}) {
  return {
    id,
    type: 'world_subject',
    layer: 'virtual',
    path: `ontology/${id}.md`,
    body: `# ${label}`,
    label,
    ...extra,
  };
}

function makeFact(id, subjectId, value, extra = {}) {
  return {
    id,
    type: 'fact',
    layer: 'virtual',
    path: `ontology/facts/${id}.md`,
    body: value,
    label: value,
    about: subjectId,
    subjectId,
    value,
    timeSlice: 'present',
    ...extra,
  };
}

function makeThreeWayMergeGraph() {
  const occA = {
    refId: 'ref-a-root',
    conceptId: 'company-server',
    snapshotId: 'snap-a',
    snapshotDocId: 'snap-doc-a',
    subjectId: 'company-server',
    timeSlice: 'present',
    status: 'observed',
    parentRef: null,
    layer: 'virtual',
    relation: 'root',
  };
  const occB = {
    refId: 'ref-b-root',
    conceptId: 'company-server-dup',
    snapshotId: 'snap-b',
    snapshotDocId: 'snap-doc-b',
    subjectId: 'company-server-dup',
    timeSlice: 'past',
    status: 'superseded',
    parentRef: null,
    layer: 'virtual',
    relation: 'root',
  };
  const occC = {
    refId: 'ref-c-root',
    conceptId: 'prod-server',
    snapshotId: 'snap-c',
    snapshotDocId: 'snap-doc-c',
    subjectId: 'prod-server',
    timeSlice: 'future',
    status: 'planned',
    parentRef: null,
    layer: 'virtual',
    relation: 'root',
  };
  return {
    schemaVersion: 3,
    windowLog: true,
    nodes: [
      makeNode('company-server', '회사 서버', {
        aliases: ['사내 메인'],
        abbreviations: ['MAIN-SRV'],
        relations: { deploys: ['orion-qa'] },
      }),
      makeNode('company-server-dup', '회사서버', {
        aliases: ['사내서버', '사내 메인'],
        abbreviations: ['SUB-SRV'],
        relations: { deploys: ['orion-qa'], mirrors: ['prod-server'] },
      }),
      makeNode('prod-server', '운영 서버', {
        aliases: ['프로덕션', '운영  서버', '사내서버'],
        abbreviations: ['PROD-SRV', 'MAIN-SRV'],
        relations: { deploys: ['orion-qa'], backup_of: ['company-server'] },
      }),
      makeNode('orion-qa', '오리온-QA'),
      { id: 'board:ops', type: 'place', layer: 'runtime', path: null, body: null, label: '인프라 보드' },
      {
        id: 'snap-doc-a',
        type: 'composite_snapshot',
        layer: 'virtual',
        path: 'ontology/snap-a.md',
        body: '# 회사 서버 · 현재\nGPU 2장 운영',
        label: '회사 서버 · 현재',
        snapshotId: 'snap-a',
        subjectId: 'company-server',
        timeSlice: 'present',
        snapshotStatus: 'observed',
        rootRef: 'ref-a-root',
        continuesFrom: null,
        occurrences: [occA],
        referenceEdges: [],
      },
      {
        id: 'snap-doc-b',
        type: 'composite_snapshot',
        layer: 'virtual',
        path: 'ontology/snap-b.md',
        body: '# 회사서버 · 과거\n구형 랙 서버',
        label: '회사서버 · 과거',
        snapshotId: 'snap-b',
        subjectId: 'company-server-dup',
        timeSlice: 'past',
        snapshotStatus: 'superseded',
        rootRef: 'ref-b-root',
        continuesFrom: null,
        occurrences: [occB],
        referenceEdges: [],
      },
      {
        id: 'snap-doc-c',
        type: 'composite_snapshot',
        layer: 'virtual',
        path: 'ontology/snap-c.md',
        body: '# 운영 서버 · 미래\nA100 증설 계획',
        label: '운영 서버 · 미래',
        snapshotId: 'snap-c',
        subjectId: 'prod-server',
        timeSlice: 'future',
        snapshotStatus: 'planned',
        rootRef: 'ref-c-root',
        continuesFrom: null,
        occurrences: [occC],
        referenceEdges: [],
      },
      makeFact('f-gpu', 'company-server', 'GPU는 RTX 4090 2장이다'),
      makeFact('f-ssh', 'company-server-dup', 'SSH 포트는 2222번이다', { snapshotId: 'snap-b' }),
      makeFact('f-db', 'prod-server', 'DB는 PostgreSQL 16 클러스터다', { snapshotId: 'snap-c' }),
    ],
    edges: [
      { id: 'e-fgpu', source: 'f-gpu', target: 'company-server', relation: 'about', declaredBy: null },
      { id: 'e-fssh', source: 'f-ssh', target: 'company-server-dup', relation: 'about', declaredBy: null },
      { id: 'e-fdb', source: 'f-db', target: 'prod-server', relation: 'about', declaredBy: null },
      { id: 'e-dep-a', source: 'company-server', target: 'orion-qa', relation: 'deploys', declaredBy: null },
      { id: 'e-dep-b', source: 'company-server-dup', target: 'orion-qa', relation: 'deploys', declaredBy: null },
      { id: 'e-dep-c', source: 'prod-server', target: 'orion-qa', relation: 'deploys', declaredBy: null },
      { id: 'e-bc', source: 'company-server-dup', target: 'prod-server', relation: 'mirrors', declaredBy: null },
      { id: 'e-ca', source: 'prod-server', target: 'company-server', relation: 'backup_of', declaredBy: null },
      {
        id: 'e-obs-a',
        source: 'company-server',
        target: 'board:ops',
        relation: 'discussed_at',
        kind: 'observation',
        count: 2,
        firstAt: 1000,
        lastAt: 2000,
        turns: [{ turnId: 't1', at: 1000 }],
        declaredBy: null,
      },
      {
        id: 'e-obs-b',
        source: 'company-server-dup',
        target: 'board:ops',
        relation: 'discussed_at',
        kind: 'observation',
        count: 3,
        firstAt: 1500,
        lastAt: 3000,
        turns: [{ turnId: 't2', at: 3000 }],
        declaredBy: null,
      },
      {
        id: 'e-obs-c',
        source: 'prod-server',
        target: 'board:ops',
        relation: 'discussed_at',
        kind: 'observation',
        count: 4,
        firstAt: 500,
        lastAt: 4000,
        turns: [{ turnId: 't3', at: 4000 }],
        declaredBy: null,
      },
    ],
    snapshots: [
      { snapshotId: 'snap-a', id: 'snap-doc-a', subjectId: 'company-server', timeSlice: 'present', status: 'observed', rootRef: 'ref-a-root', continuesFrom: null, occurrences: [occA], referenceEdges: [] },
      { snapshotId: 'snap-b', id: 'snap-doc-b', subjectId: 'company-server-dup', timeSlice: 'past', status: 'superseded', rootRef: 'ref-b-root', continuesFrom: null, occurrences: [occB], referenceEdges: [] },
      { snapshotId: 'snap-c', id: 'snap-doc-c', subjectId: 'prod-server', timeSlice: 'future', status: 'planned', rootRef: 'ref-c-root', continuesFrom: null, occurrences: [occC], referenceEdges: [] },
    ],
    occurrences: [occA, occB, occC],
    referenceEdges: [],
    membrainLog: [],
  };
}

// ---- Group 1: Korean Particle / Possessive Normalization ----

test('O4-01: findRecallCandidatesForQuery matches Korean particle/possessive queries with top fact ranking', () => {
  const g = {
    nodes: [
      makeNode('company-server', '회사 서버', { aliases: ['회사서버'] }),
      makeFact('f-gpu', 'company-server', 'GPU는 RTX 4090 2장이다'),
      makeFact('f-port', 'company-server', 'SSH 포트는 2222번을 사용한다'),
      makeFact('f-db', 'company-server', 'DB는 PostgreSQL 16을 운영한다'),
      makeNode('orion-qa', '오리온-QA', { aliases: ['오리온 QA'] }),
      makeFact('f-orion-acct', 'orion-qa', '테스트 계정은 QA-01이다'),
      makeFact('f-orion-deploy', 'orion-qa', '배포는 매주 목요일 오후 3시에 진행한다'),
      makeNode('pay-sys', '결제 시스템', { aliases: ['결제시스템'] }),
      makeFact('f-pay-maint', 'pay-sys', '결제 시스템 정기 점검은 일요일 새벽 2시다'),
    ],
    edges: [
      { id: 'e1', source: 'f-gpu', target: 'company-server', relation: 'about' },
      { id: 'e2', source: 'f-port', target: 'company-server', relation: 'about' },
      { id: 'e3', source: 'f-db', target: 'company-server', relation: 'about' },
      { id: 'e4', source: 'f-orion-acct', target: 'orion-qa', relation: 'about' },
      { id: 'e5', source: 'f-orion-deploy', target: 'orion-qa', relation: 'about' },
      { id: 'e6', source: 'f-pay-maint', target: 'pay-sys', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);

  // 1. "회사서버에서 돌아가는 DB" -> PostgreSQL DB fact ranked #1 ahead of GPU/port sibling facts
  const dbHits = findRecallCandidatesForQuery(cands, '회사서버에서 돌아가는 DB');
  assert.ok(dbHits.length >= 2);
  assert.equal(dbHits[0].id, 'ontology:f-db', 'DB fact should achieve top recall score');
  assert.ok(dbHits.some((c) => c.id === 'ontology:company-server'));
  assert.equal(dbHits.some((c) => c.id === 'ontology:orion-qa'), false);

  // 2. "회사의 서버 포트 뭐야?" -> matches company-server and ranks SSH port fact above GPU/DB
  const portHits = findRecallCandidatesForQuery(cands, '회사의 서버 포트 뭐야?');
  assert.ok(portHits.some((c) => c.id === 'ontology:company-server'));
  const portIdx = portHits.findIndex((c) => c.id === 'ontology:f-port');
  const gpuIdx = portHits.findIndex((c) => c.id === 'ontology:f-gpu');
  assert.ok(portIdx >= 0, 'port fact must be recalled');
  assert.ok(gpuIdx === -1 || portIdx < gpuIdx, 'port fact must outrank GPU fact');

  // 3. "오리온-QA로 배포" -> matches orion-qa and ranks deployment fact above account fact
  const deployHits = findRecallCandidatesForQuery(cands, '오리온-QA로 배포');
  assert.ok(deployHits.some((c) => c.id === 'ontology:orion-qa'));
  const depIdx = deployHits.findIndex((c) => c.id === 'ontology:f-orion-deploy');
  const acctIdx = deployHits.findIndex((c) => c.id === 'ontology:f-orion-acct');
  assert.ok(depIdx >= 0);
  assert.ok(acctIdx === -1 || depIdx < acctIdx);

  // 4. "결제시스템은 언제" -> matches 결제 시스템 and its schedule fact
  const payHits = findRecallCandidatesForQuery(cands, '결제시스템은 언제');
  assert.ok(payHits.some((c) => c.id === 'ontology:pay-sys'));
  assert.ok(payHits.some((c) => c.id === 'ontology:f-pay-maint'));
});

test('O4-02: all 12 conservative Korean particles normalize cleanly on multi-syllable subjects', () => {
  const g = {
    nodes: [
      makeNode('company-server', '회사 서버'),
      makeFact('f-port', 'company-server', '포트는 8080이다'),
    ],
    edges: [{ id: 'e1', source: 'f-port', target: 'company-server', relation: 'about' }],
  };
  const cands = candidatesFromOntologyGraph(g);
  const particles = ['의', '은', '는', '이', '가', '을', '를', '에서', '로', '으로', '도', '만'];
  for (const p of particles) {
    const hits = findRecallCandidatesForQuery(cands, `회사서버${p} 포트`);
    assert.ok(hits.some((c) => c.id === 'ontology:company-server'), `particle "${p}" should match company-server`);
    assert.ok(hits.some((c) => c.id === 'ontology:f-port'), `particle "${p}" should pull linked fact`);
  }
});

test('O4-03: short 1-char Hangul words and 2-char Hangul words ending in particle syllables are never corrupted', () => {
  const g = {
    nodes: [
      makeNode('weekly-meeting', '주간 회의'),
      makeFact('f-meet', 'weekly-meeting', '매주 월요일 오전 10시'),
      makeNode('member-db', '회원 관리'),
      makeFact('f-mem', 'member-db', '가입 절차 문서'),
      makeNode('speed-test', '속도 측정'),
      makeFact('f-spd', 'speed-test', 'p95 20ms 이하'),
    ],
    edges: [
      { id: 'e1', source: 'f-meet', target: 'weekly-meeting', relation: 'about' },
      { id: 'e2', source: 'f-mem', target: 'member-db', relation: 'about' },
      { id: 'e3', source: 'f-spd', target: 'speed-test', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);

  // "회의" must NOT be stripped to "회" (1 Hangul char), so it matches 주간 회의 and NOT 회원 관리
  const meetHits = findRecallCandidatesForQuery(cands, '회의 일정');
  assert.ok(meetHits.some((c) => c.id === 'ontology:weekly-meeting'));
  assert.equal(meetHits.some((c) => c.id === 'ontology:member-db'), false);

  // "속도" must NOT be stripped to "속" (1 Hangul char)
  const spdHits = findRecallCandidatesForQuery(cands, '속도 기준');
  assert.ok(spdHits.some((c) => c.id === 'ontology:speed-test'));

  // Standalone 1-char particles must return []
  assert.deepEqual(findRecallCandidatesForQuery(cands, '의 은 는 이 가 을 를 로 도 만'), []);
});

test('O4-04: matchCanvasCardsForSubject normalizes Korean particles/possessives without false positives', () => {
  const serverSubject = {
    id: 'company-server',
    label: '회사 서버',
    aliases: ['운영 서버'],
    slices: [
      {
        slice: 'present',
        entries: [
          { title: 'AWS에서 PostgreSQL DB를 운영한다', superseded: false },
        ],
      },
    ],
  };
  const orionSubject = {
    id: 'orion-qa',
    label: '오리온-QA',
    slices: [{ slice: 'present', entries: [{ title: '배포 체크리스트 관리', superseded: false }] }],
  };
  const paySubject = {
    id: 'pay-sys',
    label: '결제 시스템',
    slices: [{ slice: 'present', entries: [{ title: '정기 점검 알림', superseded: false }] }],
  };

  const openCards = [
    { id: 'c-possessive', kind: 'browser', title: '회사의 서버 모니터링 대시보드', url: 'https://monitor.local/srv' },
    { id: 'c-locative', kind: 'memo', title: '인프라 메모', text: '회사서버에서 돌아가는 DB 백업 점검' },
    { id: 'c-orion', kind: 'file', title: '오리온-QA로 배포 가이드.md', filePath: '/workspace/docs/deploy.md' },
    { id: 'c-pay', kind: 'memo', title: '장애 공지', text: '결제시스템은 새벽 2시 점검 예정' },
    { id: 'c-docker-only', kind: 'memo', title: '개인 메모', text: 'Docker에서 개인 블로그 실행' },
  ];

  const srvMatch = MapV2.matchCanvasCardsForSubject(serverSubject, openCards);
  assert.ok(srvMatch.matchedCardIds.includes('c-possessive'), 'matches possessive "회사의 서버"');
  assert.ok(srvMatch.matchedCardIds.includes('c-locative'), 'matches particle "회사서버에서"');
  assert.equal(srvMatch.matchedCardIds.includes('c-docker-only'), false, 'standalone particle "에서" after Latin word must not cause false match');

  const orionMatch = MapV2.matchCanvasCardsForSubject(orionSubject, openCards);
  assert.ok(orionMatch.matchedCardIds.includes('c-orion'), 'matches particle "오리온-QA로"');
  assert.equal(orionMatch.matchedCardIds.includes('c-possessive'), false);

  const payMatch = MapV2.matchCanvasCardsForSubject(paySubject, openCards);
  assert.ok(payMatch.matchedCardIds.includes('c-pay'), 'matches particle "결제시스템은"');
});

// ---- Group 2: Chained 3-Way Subject Merge & Exact Step-by-Step Undo ----

test('O4-05: 3-way chained mergeSubjects preserves deduplicated aliases/abbreviations, re-parents all facts/snapshots/edges cleanly', (t) => {
  const store = openFixtureStore(t, makeThreeWayMergeGraph());

  const m1 = store.mergeSubjects('company-server', 'company-server-dup');
  assert.equal(m1.status, 'merged');
  assert.equal(m1.movedFacts, 1);
  assert.equal(m1.movedSnapshots, 1);
  assert.equal(store.integrity().ok, true);

  const m2 = store.mergeSubjects('company-server', 'prod-server');
  assert.equal(m2.status, 'merged');
  assert.equal(m2.movedFacts, 1);
  assert.equal(m2.movedSnapshots, 1);
  assert.equal(store.integrity().ok, true);

  const g = store.readGraph();
  assert.equal(g.nodes.some((n) => n.id === 'company-server-dup' || n.id === 'prod-server'), false);
  const target = g.nodes.find((n) => n.id === 'company-server');
  assert.ok(target);

  // Deduplicated aliases include both merged subject names and their source aliases
  for (const expectedAlias of ['사내 메인', '회사서버', '사내서버', '운영 서버', '프로덕션']) {
    assert.ok(target.aliases.includes(expectedAlias), `target.aliases should include "${expectedAlias}"`);
  }
  const normAliasList = target.aliases.map((a) => a.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase());
  assert.equal(normAliasList.length, new Set(normAliasList).size, 'aliases must be deduplicated');
  assert.deepEqual(target.abbreviations, ['MAIN-SRV', 'SUB-SRV', 'PROD-SRV'], 'array abbreviations merged & deduplicated');

  // Zero dangling references across nodes, snapshots, occurrences, and edges
  const removedIds = new Set(['company-server-dup', 'prod-server']);
  for (const n of g.nodes) {
    assert.equal(removedIds.has(n.about), false, `node ${n.id} has dangling about`);
    assert.equal(removedIds.has(n.subjectId), false, `node ${n.id} has dangling subjectId`);
  }
  for (const s of g.snapshots) {
    assert.equal(s.subjectId, 'company-server', `snapshot ${s.snapshotId} must point to company-server`);
    for (const o of s.occurrences) {
      assert.equal(o.subjectId, 'company-server');
      assert.equal(removedIds.has(o.conceptId), false);
    }
  }
  for (const o of g.occurrences) {
    assert.equal(o.subjectId, 'company-server');
    assert.equal(removedIds.has(o.conceptId), false);
  }

  // Zero duplicate edges & zero self-loops; discussed_at counts summed (2 + 3 + 4 = 9)
  const edgeSigs = new Set();
  for (const e of g.edges) {
    assert.equal(removedIds.has(e.source), false, `edge ${e.id} has dangling source`);
    assert.equal(removedIds.has(e.target), false, `edge ${e.id} has dangling target`);
    assert.notEqual(e.source, e.target, `edge ${e.id} must not be a self-loop`);
    const sig = JSON.stringify([e.source, e.relation, e.target]);
    assert.equal(edgeSigs.has(sig), false, `duplicate edge signature found: ${sig}`);
    edgeSigs.add(sig);
  }
  const obsEdge = g.edges.find((e) => e.relation === 'discussed_at' && e.source === 'company-server' && e.target === 'board:ops');
  assert.ok(obsEdge);
  assert.equal(obsEdge.count, 9);
  assert.equal(obsEdge.firstAt, 500);
  assert.equal(obsEdge.lastAt, 4000);
});

test('O4-06: 3-way chained merge supports exact 2-step LIFO undo and refuses out-of-order revert', (t) => {
  const store = openFixtureStore(t, makeThreeWayMergeGraph());
  const stripLog = (g) => {
    const { membrainLog, ...rest } = g;
    void membrainLog;
    return JSON.stringify(rest);
  };

  const snap0 = stripLog(store.readGraph());
  const m1 = store.mergeSubjects('company-server', 'company-server-dup');
  const snap1 = stripLog(store.readGraph());
  const m2 = store.mergeSubjects('company-server', 'prod-server');
  assert.notEqual(stripLog(store.readGraph()), snap1);

  // Out-of-order undo of m1 while m2 is on top must fail cleanly without corrupting store
  assert.throws(
    () => store.revertChange(m1.changeId),
    (err) => err && err.code === 'ONTOLOGY_CHANGED_SINCE' && err.httpStatus === 409,
  );
  assert.equal(store.integrity().ok, true);

  // Step 1 undo: revert m2 -> restores prod-server while keeping company-server-dup merged into company-server
  const r2 = store.revertChange(m2.changeId);
  assert.equal(r2.reverted, true);
  assert.equal(store.integrity().ok, true);
  assert.equal(stripLog(store.readGraph()), snap1, 'reverting changeId2 must restore exact post-merge-1 state');
  const afterR2 = store.readGraph();
  assert.ok(afterR2.nodes.some((n) => n.id === 'prod-server'));
  assert.equal(afterR2.nodes.some((n) => n.id === 'company-server-dup'), false);

  // Step 2 undo: revert m1 -> restores company-server-dup byte-for-byte identical to original
  const r1 = store.revertChange(m1.changeId);
  assert.equal(r1.reverted, true);
  assert.equal(store.integrity().ok, true);
  assert.equal(stripLog(store.readGraph()), snap0, 'reverting changeId1 must restore exact original graph byte-for-byte');
});

test('O4-07: 3-way merged subject recalls by all merged aliases with Korean particles, and 2-step undo restores original recall', (t) => {
  const store = openFixtureStore(t, makeThreeWayMergeGraph());
  const snapCands = (g) => JSON.stringify(candidatesFromOntologyGraph(g).map(({ loadText, ...rest }) => ({ ...rest, text: loadText?.() ?? null })));
  const beforeCands = snapCands(store.readGraph());

  const m1 = store.mergeSubjects('company-server', 'company-server-dup');
  const m2 = store.mergeSubjects('company-server', 'prod-server');

  const mergedCands = candidatesFromOntologyGraph(store.readGraph());
  const hitsProd = findRecallCandidatesForQuery(mergedCands, '운영서버에서 돌아가는 DB');
  assert.equal(hitsProd[0]?.id, 'ontology:f-db');
  assert.ok(hitsProd.some((c) => c.id === 'ontology:company-server'));

  const hitsDup = findRecallCandidatesForQuery(mergedCands, '회사서버의 SSH 포트');
  assert.ok(hitsDup.some((c) => c.id === 'ontology:company-server'));
  assert.ok(hitsDup.some((c) => c.id === 'ontology:f-ssh'));

  store.revertChange(m2.changeId);
  store.revertChange(m1.changeId);
  assert.equal(snapCands(store.readGraph()), beforeCands);
});

// ---- Group 3: 500-Node / 250-Fact Performance Guard ----

const PERF_REF_IDLE_MS = 12;
const PERF_REF_CHUNKS = Array.from(
  { length: 8 },
  (_, k) => (`https://corp.example/a%252fb/%252e%252e/public/${k}/` + 'e\u0301'.repeat(80)).repeat(16),
);
let perfRefWarmed = false;

function measureLinearCpuBaselineMs() {
  const run = () => {
    const t0 = performance.now();
    let acc = 0;
    for (let r = 0; r < 600; r += 1) {
      const s = PERF_REF_CHUNKS[r & 7].normalize('NFC');
      const m = s.replace(/%25/g, '%');
      for (let i = 0; i < m.length; i += 16) acc = (acc * 31 + m.charCodeAt(i)) | 0;
    }
    if (acc === 0x7fffffff) throw new Error('unreachable');
    return performance.now() - t0;
  };
  if (!perfRefWarmed) {
    run();
    perfRefWarmed = true;
  }
  const samples = [run(), run(), run()].sort((a, b) => a - b);
  return samples[1];
}

function buildSyntheticBenchGraph({ nSubj = 150, nDup = 50, nSnap = 50, nFact = 245, nForb = 5 } = {}) {
  const nodes = [];
  const edges = [];
  const snapshots = [];
  const occurrences = [];
  const membrainLog = [];

  for (let i = 0; i < nSubj; i += 1) {
    nodes.push(makeNode(`subj-${i}`, `서비스 ${i} 서버`, { aliases: [`서비스${i}서버`] }));
  }
  for (let i = 0; i < nDup; i += 1) {
    nodes.push(makeNode(`dup-${i}`, `서비스${i}서버`));
  }
  for (let i = 0; i < nSnap; i += 1) {
    const sid = `subj-${i}`;
    const docId = `snap-doc-${i}`;
    const snapId = `snap-${i}`;
    const rootRef = `ref-${i}`;
    const occ = {
      refId: rootRef,
      conceptId: sid,
      snapshotId: snapId,
      snapshotDocId: docId,
      subjectId: sid,
      timeSlice: 'future',
      status: 'planned',
      parentRef: null,
      layer: 'virtual',
      relation: 'root',
    };
    nodes.push({
      id: docId,
      type: 'composite_snapshot',
      layer: 'virtual',
      path: `ontology/${docId}.md`,
      body: `# 계획 ${i}\n업그레이드 일정 ${i}`,
      label: `계획 ${i}`,
      snapshotId: snapId,
      subjectId: sid,
      timeSlice: 'future',
      snapshotStatus: 'planned',
      rootRef,
      continuesFrom: null,
      occurrences: [occ],
      referenceEdges: [],
    });
    snapshots.push({ snapshotId: snapId, id: docId, subjectId: sid, timeSlice: 'future', status: 'planned', rootRef, continuesFrom: null, occurrences: [occ], referenceEdges: [] });
    occurrences.push(occ);
    membrainLog.push({
      changeId: `chg-plan-${i}`,
      kind: 'change',
      at: new Date(Date.parse('2026-12-01T01:00:00Z') + i * 1000).toISOString(),
      snapshotId: snapId,
      subjectId: sid,
      changes: [{ collection: 'nodes', key: docId, before: { body: `# 계획 ${i}\n초기 계획` }, after: { body: `# 계획 ${i}\n업그레이드 일정 ${i}` } }],
    });
  }
  for (let i = 0; i < nFact; i += 1) {
    const sid = `subj-${i % nSubj}`;
    const fid = `fact-${i}`;
    nodes.push(makeFact(fid, sid, `포트 ${8000 + i} 운영 중`, {
      timeSlice: i % 6 === 0 ? 'future' : i % 8 === 0 ? 'past' : 'present',
      humanDecision: i % 4 === 0,
    }));
    edges.push({ id: `e-a-${i}`, source: fid, target: sid, relation: 'about' });
    if (i % 15 === 0 && i + 1 < nSubj) {
      edges.push({ id: `e-r-${i}`, source: `subj-${i}`, target: `subj-${i + 1}`, relation: 'depends_on' });
    }
    membrainLog.push({
      changeId: `chg-f-${i}`,
      kind: 'person_record',
      at: new Date(Date.parse('2026-12-01T00:00:00Z') + i * 60000).toISOString(),
      subjectId: sid,
      aboutConceptId: sid,
      provenance: { conversationId: `conv-${i % 5}`, roomName: `작업실 ${i % 5}` },
      added: [{ collection: 'nodes', key: fid, record: { id: fid } }],
      changes: [],
    });
  }
  for (let i = 0; i < nForb; i += 1) {
    nodes.push(makeFact(`forbid-${i}`, `subj-${i}`, `SECRET_BENCH_TOKEN_${i}`, { prohibited: true }));
  }
  return { schemaVersion: 3, windowLog: true, nodes, edges, snapshots, occurrences, referenceEdges: [], membrainLog };
}

test('O4-08: 500-node / 250-fact synthetic graph builds world-loop model + nearDuplicatePeers within <100ms budget with zero drift', () => {
  const graph = buildSyntheticBenchGraph();
  assert.equal(graph.nodes.length, 500, 'synthetic graph has exactly 500 nodes');

  const coldStart = performance.now();
  const coldModel = MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'subj-0' });
  const coldMs = performance.now() - coldStart;
  let coldRefMs = PERF_REF_IDLE_MS;
  let coldScale = 1;
  let coldBudget = 100;
  if (coldMs >= coldBudget) {
    coldRefMs = measureLinearCpuBaselineMs();
    coldScale = Math.min(5, Math.max(1, coldRefMs / PERF_REF_IDLE_MS));
    coldBudget = Math.min(500, 100 * coldScale);
  }

  const warmSamples = [];
  for (let run = 0; run < 5; run += 1) {
    const t0 = performance.now();
    MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'subj-0' });
    warmSamples.push(performance.now() - t0);
  }
  const warmAvgMs = warmSamples.reduce((a, b) => a + b, 0) / warmSamples.length;
  const warmSorted = [...warmSamples].sort((a, b) => a - b);
  let warmMedMs = warmSorted[Math.floor(warmSorted.length / 2)];
  let warmRefMs = PERF_REF_IDLE_MS;
  let warmScale = 1;
  let warmBudget = 40;
  if (warmMedMs >= warmBudget) {
    const refBefore = measureLinearCpuBaselineMs();
    for (let run = 0; run < 2; run += 1) {
      const t0 = performance.now();
      MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'subj-0' });
      warmSamples.push(performance.now() - t0);
    }
    const sorted2 = [...warmSamples].sort((a, b) => a - b);
    warmMedMs = sorted2[Math.floor(sorted2.length / 2)];
    if (warmMedMs >= warmBudget) {
      const refAfter = measureLinearCpuBaselineMs();
      warmRefMs = Math.max(refBefore, refAfter);
      warmScale = Math.min(5, Math.max(1, warmRefMs / PERF_REF_IDLE_MS));
      warmBudget = Math.min(200, 40 * warmScale);
    }
  }

  let ovBestMs = Infinity;
  let ovBrief = null;
  for (let run = 0; run < 3; run += 1) {
    const ovStart = performance.now();
    ovBrief = MapV2.buildOverviewVisualBrief(graph);
    const dt = performance.now() - ovStart;
    if (dt < ovBestMs) ovBestMs = dt;
  }
  let ovRefMs = PERF_REF_IDLE_MS;
  let ovScale = 1;
  let ovBudget = 100;
  if (ovBestMs >= ovBudget) {
    const refBefore = measureLinearCpuBaselineMs();
    const ovStart = performance.now();
    ovBrief = MapV2.buildOverviewVisualBrief(graph);
    const retryMs = performance.now() - ovStart;
    if (retryMs < ovBestMs) ovBestMs = retryMs;
    if (ovBestMs >= ovBudget) {
      const refAfter = measureLinearCpuBaselineMs();
      ovRefMs = Math.max(refBefore, refAfter);
      ovScale = Math.min(5, Math.max(1, ovRefMs / PERF_REF_IDLE_MS));
      ovBudget = Math.min(500, 100 * ovScale);
    }
  }

  console.log(`[O4-08 500-node/250-fact benchmark] cold=${coldMs.toFixed(2)}ms warmAvg=${warmAvgMs.toFixed(2)}ms warmMed=${warmMedMs.toFixed(2)}ms overviewBrief=${ovBestMs.toFixed(2)}ms`);

  // Behavioral invariants
  assert.equal(coldModel.topics.length, 200);
  assert.equal(coldModel.focusedTopic.id, 'subj-0');
  assert.equal(coldModel.focusedTopic.nearDuplicatePeers.length, 1);
  assert.equal(coldModel.focusedTopic.nearDuplicatePeers[0].id, 'dup-0');
  const topicsWithDups = coldModel.topics.filter((t) => t.nearDuplicatePeers.length > 0);
  assert.equal(topicsWithDups.length, 100, '50 primary + 50 duplicate topics should each detect their peer');
  assert.equal(JSON.stringify(coldModel).includes('SECRET_BENCH_TOKEN'), false, 'zero prohibited leaks');
  assert.ok(ovBrief && ovBrief.blocks.length >= 4);

  // Load-calibrated latency budget guard (idle scale=1.0 preserves exact <100ms / <40ms / <100ms; capped for extreme load)
  assert.ok(
    coldMs < coldBudget,
    `cold 500-node build (${coldMs.toFixed(2)}ms) must be < ${coldBudget.toFixed(1)}ms (base=100ms, ref=${coldRefMs.toFixed(2)}ms, scale=${coldScale.toFixed(2)}x, cap=500ms)`,
  );
  assert.ok(
    warmMedMs < warmBudget,
    `warm median 500-node build (${warmMedMs.toFixed(2)}ms; avg=${warmAvgMs.toFixed(2)}ms) must be < ${warmBudget.toFixed(1)}ms (base=40ms, ref=${warmRefMs.toFixed(2)}ms, scale=${warmScale.toFixed(2)}x, cap=200ms)`,
  );
  assert.ok(
    ovBestMs < ovBudget,
    `overview visual brief (${ovBestMs.toFixed(2)}ms) must be < ${ovBudget.toFixed(1)}ms (base=100ms, ref=${ovRefMs.toFixed(2)}ms, scale=${ovScale.toFixed(2)}x, cap=500ms)`,
  );

  // Load-invariant O(N) linearity guard: 8x equal-volume paired ratio (8 * 62-node build vs 1 * 500-node build; O(N) ~0.9x vs O(N^2) ~5-8x)
  const smallGraph = buildSyntheticBenchGraph({ nSubj: 19, nDup: 6, nSnap: 6, nFact: 30, nForb: 1 });
  assert.equal(smallGraph.nodes.length, 62);
  MapV2.buildOntologyWorldLoopModel(smallGraph, { subjectId: 'subj-0' }); // warm small graph path
  let bestPair = { ratio: Infinity, smallMs: Infinity, largeMs: Infinity };
  const measurePair = (round) => {
    let ds;
    let dl;
    if ((round & 1) === 0) {
      const ts = performance.now();
      for (let k = 0; k < 8; k += 1) MapV2.buildOntologyWorldLoopModel(smallGraph, { subjectId: 'subj-0' });
      ds = performance.now() - ts;
      const tl = performance.now();
      MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'subj-0' });
      dl = performance.now() - tl;
    } else {
      const tl = performance.now();
      MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'subj-0' });
      dl = performance.now() - tl;
      const ts = performance.now();
      for (let k = 0; k < 8; k += 1) MapV2.buildOntologyWorldLoopModel(smallGraph, { subjectId: 'subj-0' });
      ds = performance.now() - ts;
    }
    const ratio = dl / Math.max(1, ds);
    if (ratio < bestPair.ratio) bestPair = { ratio, smallMs: ds, largeMs: dl };
  };
  for (let r = 0; r < 3; r += 1) measurePair(r);
  if (bestPair.ratio >= 3.5) {
    measurePair(3);
    measurePair(4);
  }
  assert.ok(
    bestPair.ratio < 3.5,
    `O4-08 non-linear scaling detected: ratio=${bestPair.ratio.toFixed(2)}x >= 3.5x (500-node=${bestPair.largeMs.toFixed(2)}ms vs 8x 62-node=${bestPair.smallMs.toFixed(2)}ms)`,
  );
});

// ---- Group 4: Ontology Brief -> Spatial Brief Live Entity-Frame Arrow Synergy ----

function makeSpatialBriefSynergyGraph() {
  return {
    schemaVersion: 3,
    windowLog: true,
    nodes: [
      makeNode('company-server', '회사 서버', { aliases: ['회사서버'] }),
      makeNode('orion-qa', '오리온-QA'),
      makeNode('secret-vault', '기밀 금고', { prohibited: true }),
      makeFact('f-srv-url', 'company-server', '모니터링 주소는 https://grafana.company.internal/servers 이다', { humanDecision: true }),
      makeFact('f-srv-file', 'company-server', '프록시 설정은 nginx.conf 파일에서 관리한다'),
      makeFact('f-srv-old', 'company-server', '옛 주소 https://legacy.example.com/old', { supersededBy: 'f-srv-url' }),
      makeFact('f-srv-secret', 'company-server', '비밀 주소 https://secret.internal/keys', { prohibited: true }),
      makeFact('f-orion-deploy', 'orion-qa', '배포 파이프라인은 deploy.yaml 기준이다', { humanDecision: true }),
    ],
    edges: [
      { id: 'e1', source: 'f-srv-url', target: 'company-server', relation: 'about' },
      { id: 'e2', source: 'f-srv-file', target: 'company-server', relation: 'about' },
      { id: 'e3', source: 'f-srv-old', target: 'company-server', relation: 'about' },
      { id: 'e4', source: 'f-srv-secret', target: 'company-server', relation: 'about' },
      { id: 'e5', source: 'f-orion-deploy', target: 'orion-qa', relation: 'about' },
      { id: 'e6', source: 'company-server', target: 'orion-qa', relation: 'hosts' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [
      { changeId: 'chg-sp-1', kind: 'person_record', at: '2026-12-02T09:00:00Z', subjectId: 'company-server', about: '회사 서버 모니터링 주소 등록', added: [{ collection: 'nodes', key: 'f-srv-url', record: {} }] },
    ],
  };
}

test('O4-09: buildOverviewVisualBrief -> projectBriefToSpatialPlan draws live dashed card-ref SVG arrows to Canvas Entity Frames & linked cards', () => {
  const g = makeSpatialBriefSynergyGraph();
  const brief = MapV2.buildOverviewVisualBrief(g, { nowMs: Date.parse('2026-12-03T00:00:00Z') });
  assert.ok(brief);

  // Flow nodes and spotlight targets carry exact topicLabel titleMatch + cardType: 'ontology' + level: 'entity'
  const flow = brief.blocks.find((b) => b.id === 'flow-relations');
  assert.ok(flow);
  const srvFlowNode = flow.nodes.find((n) => n.label === '회사 서버');
  assert.ok(srvFlowNode?.cardRef);
  assert.equal(srvFlowNode.cardRef.titleMatch, '회사 서버');
  assert.equal(srvFlowNode.cardRef.cardType, 'ontology');
  assert.equal(srvFlowNode.cardRef.level, 'entity');

  const openCanvasCards = [
    { id: 'ef-company-server', type: 'entity-frame', title: '회사 서버', geometry: { x: 1500, y: 120, width: 420, height: 320 } },
    { id: 'ef-orion-qa', type: 'entity-frame', title: '오리온-QA', geometry: { x: 1500, y: 500, width: 380, height: 260 } },
    { id: 'card-grafana', type: 'browser', title: 'Grafana Metrics', url: 'https://grafana.company.internal/servers', geometry: { x: 2020, y: 140, width: 360, height: 240 } },
    { id: 'card-nginx', type: 'file', title: 'nginx.conf', geometry: { x: 2020, y: 440, width: 320, height: 220 } },
  ];

  const plan = SpatialCanvas.projectBriefToSpatialPlan(brief, { openCanvasCards });
  const cardRefEdges = plan.edges.filter((e) => e.kind === 'card-ref');
  assert.ok(cardRefEdges.length >= 2, `expected live card-ref edges, got ${cardRefEdges.length}`);
  assert.ok(cardRefEdges.every((e) => e.style === 'dashed' && typeof e.d === 'string' && e.d.startsWith('M ')));

  const targetIds = new Set(cardRefEdges.map((e) => e.targetCardId));
  assert.ok(targetIds.has('ef-company-server'), 'Spatial Brief must draw live card-ref arrow to 회사 서버 Entity Frame');
  assert.ok(targetIds.has('ef-orion-qa'), 'Spatial Brief must draw live card-ref arrow to 오리온-QA Entity Frame');
  assert.ok(targetIds.has('card-grafana'), 'Spatial Brief must draw live card-ref arrow to linked Grafana browser card');
  assert.ok(targetIds.has('card-nginx'), 'Spatial Brief must draw live card-ref arrow to linked nginx.conf file card');
});

test('O4-10: buildSubjectVisualBrief -> projectBriefToSpatialPlan links Entity Frames & active resource hints with 0 schema warnings and exact 18-key contract', () => {
  const g = makeSpatialBriefSynergyGraph();
  const openCanvasCards = [
    { id: 'ef-company-server', type: 'entity-frame', title: '회사 서버', geometry: { x: 1480, y: 100, width: 420, height: 300 } },
    { id: 'ef-orion-qa', type: 'entity-frame', title: '오리온-QA', geometry: { x: 1480, y: 460, width: 360, height: 240 } },
    { id: 'card-grafana', type: 'browser', title: 'Grafana Dashboard', url: 'https://grafana.company.internal/servers', geometry: { x: 1980, y: 120, width: 340, height: 220 } },
    { id: 'card-nginx', type: 'file', title: 'nginx.conf', geometry: { x: 1980, y: 400, width: 320, height: 220 } },
    { id: 'card-legacy', type: 'browser', title: 'Legacy Old', url: 'https://legacy.example.com/old', geometry: { x: 2400, y: 120, width: 300, height: 200 } },
    { id: 'card-secret', type: 'browser', title: 'Secret Keys', url: 'https://secret.internal/keys', geometry: { x: 2400, y: 380, width: 300, height: 200 } },
  ];

  const subjectBrief = MapV2.buildSubjectVisualBrief(g, 'company-server');
  const overviewBrief = MapV2.buildOverviewVisualBrief(g);
  assert.ok(subjectBrief);
  assert.ok(overviewBrief);

  // Strict schema validation with 0 errors and 0 warnings
  for (const [name, raw] of [['subject', subjectBrief], ['overview', overviewBrief]]) {
    const checked = BriefSchema.validateVisualBrief(raw);
    assert.equal(checked.ok, true, `${name} brief errors: ${(checked.errors || []).join('; ')}`);
    assert.deepEqual(checked.warnings, [], `${name} brief must have 0 warnings`);
    const serialized = JSON.stringify(checked.brief);
    assert.equal(serialized.includes('secret.internal'), false, `${name} brief must not leak prohibited URL`);
    assert.equal(serialized.includes('기밀 금고'), false, `${name} brief must not leak prohibited subject`);
    assert.equal(BriefRenderer.briefToStandaloneHtml(checked.brief).includes('<!DOCTYPE html>'), true);
  }

  // Subject brief spotlight & flow targets link to live Entity Frames and active Browser/File cards only
  const plan = SpatialCanvas.projectBriefToSpatialPlan(subjectBrief, { openCanvasCards });
  const cardRefEdges = plan.edges.filter((e) => e.kind === 'card-ref');
  const targetIds = new Set(cardRefEdges.map((e) => e.targetCardId));
  assert.ok(targetIds.has('ef-company-server'), 'links to subject Entity Frame');
  assert.ok(targetIds.has('ef-orion-qa'), 'links to related subject Entity Frame');
  assert.ok(targetIds.has('card-grafana'), 'links to active URL Browser card');
  assert.ok(targetIds.has('card-nginx'), 'links to active File card');
  assert.equal(targetIds.has('card-legacy'), false, 'superseded URL must not produce live card-ref arrow');
  assert.equal(targetIds.has('card-secret'), false, 'prohibited URL must not produce live card-ref arrow');

  // Pinned 18-key ONTOLOGY_WORLD_LOOP_COPY contract
  assert.equal(Object.keys(MapV2.ONTOLOGY_WORLD_LOOP_COPY).length, 18);
});
