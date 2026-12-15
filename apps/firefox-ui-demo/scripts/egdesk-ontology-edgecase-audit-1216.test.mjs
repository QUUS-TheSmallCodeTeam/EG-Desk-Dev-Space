// 임시 이름(승인 대기): Round 20261216 Ontology Edge-Case Audit deterministic regression tests.
// Covers graph integrity/cycles, Korean NFD/NFC & regex safety, prototype-pollution resilience,
// P4/P15 & agent-scope non-leakage, corrupt store/concurrency recovery, scale & NaN/XSS guards.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { openBoundOntologyStore } from '../helper/egdesk-ontology-http.mjs';
import { lintOntologyGraph } from '../helper/egdesk-ontology-lint.mjs';
import { graphForAgent, agentRecordsOf } from '../helper/egdesk-ontology-agent-scope.mjs';
import { filterSystemSeedGraph, filterSystemSeedDocuments } from '../helper/egdesk-ontology-seed-scope.mjs';
import { ontologyAmbiguityView } from '../helper/egdesk-ontology-ambiguity.mjs';
import { stripSafeKoreanParticle, createFindRecallCandidatesForQuery } from '../helper/ontology-recall-query.mjs';
import { findRecallCandidatesForQuery as findRecallRaw } from '../helper/egdesk-membrain-conflict-read.mjs';
import { objectParticle } from '../helper/egdesk-membrain-ontology.mjs';

const findRecallCandidatesForQuery = createFindRecallCandidatesForQuery({ findRecall: findRecallRaw });
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const surfaceSource = fs.readFileSync(
  new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url),
  'utf8',
);

const agentRecordBlock = surfaceSource.split('// agent-records:begin')[1].split('// agent-records:end')[0];
const { agentRecordRows } = new Function(`${agentRecordBlock}\nreturn { agentRecordRows }`)();

const windowLogBlock = surfaceSource.split('// window-log:begin')[1].split('// window-log:end')[0];
const WindowLogHelpers = new Function(
  `${windowLogBlock}\nreturn { ONTOLOGY_WINDOW_LOG_TEXT, windowLogRows, windowLogRefusal }`,
)();

// Extract pure geometric/lint helpers from EGDeskSurfaceOntology.mjs without mutating the module exports.
function extractFunctionSource(src, signature) {
  const start = src.indexOf(signature);
  assert.notEqual(start, -1, `missing helper ${signature}`);
  let depth = 0;
  let started = false;
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') { depth += 1; started = true; }
    else if (ch === '}') {
      depth -= 1;
      if (started && depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated helper ${signature}`);
}

const SurfacePureHelpers = new Function(`
  const ONTOLOGY_LINT_TEXT = Object.freeze({ kinds: Object.freeze({ missing_ref: '없는 참조', orphan: '이어지지 않음', shared_name: '이름 겹침', self_relation: '자기 연결', duplicate_relation: '중복 연결', parent_cycle: '순환' }) });
  const ontologyUnprojectDeckPoint = (geometry, pt, origin) => ({ u: pt.x, v: pt.y });
  const createOntologyPlaneGeometry = (point, extra) => ({ point, ...extra });
  ${extractFunctionSource(surfaceSource, 'function visualGraphCurvePath(')}
  ${extractFunctionSource(surfaceSource, 'function clampVisualGraphZoom(')}
  ${extractFunctionSource(surfaceSource, 'function visualGraphCameraTransform(')}
  ${extractFunctionSource(surfaceSource, 'function createOntologyCameraGeometry(')}
  ${extractFunctionSource(surfaceSource, 'function ontologyLintRows(')}
  return { visualGraphCurvePath, clampVisualGraphZoom, visualGraphCameraTransform, createOntologyCameraGeometry, ontologyLintRows };
`)();

function makeTempDir(t, prefix = 'egdesk-onto-audit-') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeConcept(id, label = id, extra = {}) {
  return {
    id,
    label,
    type: 'concept',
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

function makeBaseGraph(nodes = [], edges = [], extra = {}) {
  return {
    schemaVersion: 3,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes,
    edges,
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    ...extra,
  };
}

function openFixtureStore(t, graph) {
  const dir = makeTempDir(t);
  const dbPath = path.join(dir, 'ontology.sqlite');
  const store = openOntologyStore({ dbPath });
  store.importGraph(graph);
  t.after(() => store.close());
  return { dir, dbPath, store };
}

// ============================================================================
// 1. Graph integrity, cycles, deep chains, lint repair, place sync, seed scope
// ============================================================================

test('Store: applySnapshotCreate maps parentRef cleanly when child refId sorts alphabetically before parent', (t) => {
  const rootConcept = makeConcept('srv', '회사 서버');
  const parentPart = makeConcept('z-rack', '랙');
  const childPart = makeConcept('a-nic', 'NIC');
  const occ = (refId, conceptId, parentRef, order, label = conceptId) => ({
    refId,
    snapshotId: 'srv@present',
    snapshotDocId: 'snap.srv.present',
    subjectId: 'srv',
    timeSlice: 'present',
    status: 'observed',
    conceptId,
    parentRef,
    relation: 'contains',
    layer: 'virtual',
    ...(label !== undefined ? { label } : {}),
    order,
  });
  const docOccs = [
    occ('present.root', 'srv', null, 0, '회사 서버'),
    occ('present.z-parent', 'z-rack', 'present.root', 1, '랙'),
    occ('present.a-child', 'a-nic', 'present.z-parent', 2, undefined),
  ];
  const snapDoc = makeConcept('snap.srv.present', '회사 서버 · 현재', {
    type: 'composite_snapshot',
    subjectId: 'srv',
    snapshotId: 'srv@present',
    timeSlice: 'present',
    snapshotStatus: 'observed',
    rootRef: 'present.root',
    occurrences: docOccs,
  });
  const baseGraph = makeBaseGraph([rootConcept, parentPart, childPart, snapDoc], [], {
    snapshots: [{
      snapshotId: 'srv@present',
      id: 'snap.srv.present',
      subjectId: 'srv',
      timeSlice: 'present',
      status: 'observed',
      label: '회사 서버 · 현재',
      rootRef: 'present.root',
      occurrences: docOccs,
      referenceEdges: [],
    }],
    occurrences: [
      occ('present.a-child', 'a-nic', 'present.z-parent', 2, undefined),
      occ('present.root', 'srv', null, 0, '회사 서버'),
      occ('present.z-parent', 'z-rack', 'present.root', 1, '랙'),
    ],
  });
  const { store } = openFixtureStore(t, baseGraph);
  const beforeJson = JSON.stringify(store.readGraph());

  const created = store.applySnapshotCreate({
    mode: 'present',
    subject: { existingId: 'srv' },
    components: [],
    links: [],
    body: '# 새 현재 구성',
    provenance: { confirmationId: 'conf-snap-create' },
  });
  assert.ok(created.snapshotId);
  assert.deepEqual(store.integrity(), { ok: true, issues: [] });

  const after = store.readGraph();
  const nextOccs = after.occurrences.filter((o) => o.snapshotId === created.snapshotId);
  const childOcc = nextOccs.find((o) => o.conceptId === 'a-nic');
  const parentOcc = nextOccs.find((o) => o.conceptId === 'z-rack');
  assert.ok(childOcc && parentOcc);
  assert.equal(childOcc.parentRef, parentOcc.refId, 'child occurrence must point to remapped parentRef');

  const reverted = store.revertChange(created.changeId);
  assert.equal(reverted.reverted, true);
  const restored = store.readGraph();
  delete restored.membrainLog;
  assert.equal(JSON.stringify(restored), beforeJson);
});

test('Store: repairLintFindings removes multiple edges with exact reversible order AND repairs self referenceEdges cleanly', async (t) => {
  await t.test('multiple edge removals revert in exact ascending original order', (st) => {
    const a = makeConcept('a', 'Alpha', {
      relations: { uses: ['b', 'a'] },
      relationEdges: [
        { source: 'a', relation: 'uses', target: 'b' },
        { source: 'a', relation: 'uses', target: 'a' },
        { source: 'a', relation: 'uses', target: 'b' },
      ],
    });
    const b = makeConcept('b', 'Beta');
    const graph = makeBaseGraph(
      [a, b],
      [
        { id: 'e0', source: 'a', relation: 'uses', target: 'b', declaredBy: 'a' },
        { id: 'e1-self', source: 'a', relation: 'uses', target: 'a', declaredBy: 'a' },
        { id: 'e2-dup', source: 'a', relation: 'uses', target: 'b', declaredBy: 'a' },
        { id: 'e3-tail', source: 'b', relation: 'uses', target: 'a', declaredBy: 'b' },
      ],
    );
    const { store } = openFixtureStore(st, graph);
    const originalEdgeIds = store.readGraph().edges.map((e) => e.id);
    assert.deepEqual(originalEdgeIds, ['e0', 'e1-self', 'e2-dup', 'e3-tail']);

    const repaired = store.repairLintFindings({ provenance: { source: 'audit-order' } });
    assert.equal(repaired.status, 'repaired');
    assert.deepEqual(store.readGraph().edges.map((e) => e.id), ['e0', 'e3-tail']);

    const reverted = store.revertChange(repaired.changeId);
    assert.equal(reverted.reverted, true);
    assert.deepEqual(store.integrity(), { ok: true, issues: [] });
    assert.deepEqual(store.readGraph().edges.map((e) => e.id), originalEdgeIds, 'revert must restore exact ascending edge order');
  });

  await t.test('self referenceEdge removal also updates snapshot & snapshot document referenceEdges', (st) => {
    const a = makeConcept('a', 'Alpha');
    const rootOcc = {
      refId: 'r.root',
      snapshotId: 'a@present',
      snapshotDocId: 'snap.a.present',
      subjectId: 'a',
      timeSlice: 'present',
      status: 'active',
      conceptId: 'a',
      parentRef: null,
      relation: 'contains',
      layer: 'virtual',
      order: 0,
    };
    const snapDoc = makeConcept('snap.a.present', 'Alpha · 현재', {
      type: 'composite_snapshot',
      subjectId: 'a',
      snapshotId: 'a@present',
      timeSlice: 'present',
      snapshotStatus: 'active',
      rootRef: 'r.root',
      occurrences: [rootOcc],
      referenceEdges: [{ id: 'ref-self', sourceRef: 'r.root', relation: 'links', targetRef: 'r.root', declaredBy: 'snap.a.present' }],
    });
    const graph = makeBaseGraph([a, snapDoc], [], {
      snapshots: [{
        snapshotId: 'a@present',
        id: 'snap.a.present',
        subjectId: 'a',
        timeSlice: 'present',
        status: 'active',
        label: 'Alpha · 현재',
        rootRef: 'r.root',
        occurrences: [rootOcc],
        referenceEdges: snapDoc.referenceEdges,
      }],
      occurrences: [rootOcc],
      referenceEdges: [{ id: 'ref-self', sourceRef: 'r.root', relation: 'links', targetRef: 'r.root', declaredBy: 'snap.a.present' }],
    });
    const { store } = openFixtureStore(st, graph);

    const repaired = store.repairLintFindings({ provenance: { source: 'audit-refedge' } });
    assert.equal(repaired.status, 'repaired');
    assert.deepEqual(store.integrity(), { ok: true, issues: [] });
    const after = store.readGraph();
    assert.deepEqual(after.referenceEdges, []);
    assert.deepEqual(after.snapshots[0].referenceEdges, []);
    assert.deepEqual(after.nodes.find((n) => n.id === 'snap.a.present').referenceEdges, []);

    const reverted = store.revertChange(repaired.changeId);
    assert.equal(reverted.reverted, true);
    assert.deepEqual(store.integrity(), { ok: true, issues: [] });
    assert.equal(store.readGraph().referenceEdges.length, 1);
  });
});

test('Store: syncPlaces deduplicates shared incident edges when removing two place nodes together', (t) => {
  const p1 = makeConcept('board:p1', '보드1', { type: 'place', placeBoardId: 'p1' });
  const p2 = makeConcept('board:p2', '보드2', { type: 'place', placeBoardId: 'p2' });
  const graph = makeBaseGraph(
    [p1, p2],
    [{ id: 'shared-place-edge', source: 'board:p1', relation: 'links', target: 'board:p2', declaredBy: 'board:p1' }],
  );
  const { store } = openFixtureStore(t, graph);

  const synced = store.syncPlaces({ boards: new Map() });
  assert.ok(synced.changed >= 3);
  assert.deepEqual(store.integrity(), { ok: true, issues: [] });
  assert.equal(store.readGraph().nodes.length, 0);
  assert.equal(store.readGraph().edges.length, 0);

  const reverted = store.revertChange(synced.changeId);
  assert.equal(reverted.reverted, true);
  assert.equal(store.readGraph().nodes.length, 2);
  assert.equal(store.readGraph().edges.length, 1);
});

test('MapV2: buildOntologyWorldModel handles self-loops, 2-cycles, dangling edges, orphan subgraphs, and 12,000-depth occurrence chain without stack overflow', () => {
  const DEPTH = 12000;
  const nodes = [
    makeConcept('root', '루트 주제', { type: 'world_subject' }),
    makeConcept('peer', '연결 주제', { type: 'world_subject' }),
    makeConcept('orphan-a', '고아 A', { type: 'world_subject' }),
    makeConcept('orphan-b', '고아 B', { type: 'world_subject' }),
    makeConcept('snap.deep', '루트 · 현재', {
      type: 'composite_snapshot',
      subjectId: 'root',
      snapshotId: 'root@present',
      timeSlice: 'present',
      snapshotStatus: 'active',
      rootRef: 'ref-0',
    }),
  ];
  const occurrences = [];
  for (let i = 0; i < DEPTH; i += 1) {
    occurrences.push({
      refId: `ref-${i}`,
      snapshotId: 'root@present',
      conceptId: 'root',
      parentRef: i === 0 ? null : `ref-${i - 1}`,
      label: `Part ${i}`,
      order: i,
    });
  }
  const graph = makeBaseGraph(
    nodes,
    [
      { id: 'self', source: 'root', relation: 'related', target: 'root' },
      { id: 'cyc1', source: 'root', relation: 'related', target: 'peer' },
      { id: 'cyc2', source: 'peer', relation: 'related', target: 'root' },
      { id: 'dup', source: 'root', relation: 'related', target: 'peer' },
      { id: 'dangling', source: 'root', relation: 'related', target: 'deleted-ghost-node' },
      { id: 'orphan-edge', source: 'orphan-a', relation: 'related', target: 'orphan-b' },
    ],
    {
      snapshots: [{
        snapshotId: 'root@present',
        id: 'snap.deep',
        subjectId: 'root',
        timeSlice: 'present',
        status: 'active',
        label: '루트 · 현재',
        rootRef: 'ref-0',
      }],
      occurrences,
    },
  );

  const world = MapV2.buildOntologyWorldModel(graph);
  const rootSubj = world.subjects.find((s) => s.id === 'root');
  assert.ok(rootSubj);
  const parts = rootSubj.snapshots[0].parts.all;
  assert.equal(parts.length, DEPTH);
  assert.equal(parts[0].refId, 'ref-0');
  assert.equal(parts[0].depth, 0);
  assert.equal(parts[DEPTH - 1].refId, `ref-${DEPTH - 1}`);
  assert.equal(parts[DEPTH - 1].depth, DEPTH - 1);
});

test('Lint: parent_cycle detection runs in O(N) on 5,000-node acyclic chain and catches self-loop, 2-cycle, and lollipop cycles', () => {
  const N = 5000;
  const occs = [];
  for (let i = 0; i < N; i += 1) {
    occs.push({ refId: `c-${i}`, snapshotId: 's1', conceptId: 'n1', parentRef: i === 0 ? null : `c-${i - 1}` });
  }
  // Add self-loop, 2-cycle, and lollipop leading into 2-cycle
  occs.push({ refId: 'self-1', snapshotId: 's1', conceptId: 'n1', parentRef: 'self-1' });
  occs.push({ refId: 'cyc-a', snapshotId: 's1', conceptId: 'n1', parentRef: 'cyc-b' });
  occs.push({ refId: 'cyc-b', snapshotId: 's1', conceptId: 'n1', parentRef: 'cyc-a' });
  occs.push({ refId: 'lead-1', snapshotId: 's1', conceptId: 'n1', parentRef: 'cyc-a' });

  const graph = makeBaseGraph([makeConcept('n1', 'Node')], [], {
    snapshots: [{ snapshotId: 's1', id: 'n1', rootRef: 'c-0' }],
    occurrences: occs,
  });

  const t0 = performance.now();
  const { findings } = lintOntologyGraph(graph);
  const elapsedMs = performance.now() - t0;

  const cycles = findings.filter((f) => f.kind === 'parent_cycle');
  assert.equal(cycles.length, 2, 'must detect self-loop and 2-cycle exactly once each');
  assert.deepEqual(cycles.map((c) => c.refs), [['cyc-a', 'cyc-b'], ['self-1']]);
  assert.ok(elapsedMs < 250, `expected linear-time lint on 5,000 chain, got ${elapsedMs.toFixed(1)}ms`);
});

test('SeedScope: filterSystemSeedGraph guards missing arrays and drops edges with dangling declaredBy', (t) => {
  const minimal = filterSystemSeedGraph({});
  assert.deepEqual(minimal.nodes, []);
  assert.deepEqual(minimal.edges, []);

  const sysA = makeConcept('sys-a', '시스템 A', { layer: 'ontology' });
  const sysB = makeConcept('sys-b', '시스템 B', { layer: 'ontology' });
  const workSnap = makeConcept('snap.work', '업무 스냅샷', { type: 'snapshot' });
  const graph = makeBaseGraph(
    [sysA, sysB, workSnap],
    [
      { id: 'e-ok', source: 'sys-a', relation: 'links', target: 'sys-b', declaredBy: 'sys-a' },
      { id: 'e-dangling-decl', source: 'sys-a', relation: 'links', target: 'sys-b', declaredBy: 'snap.work' },
    ],
  );
  const filtered = filterSystemSeedGraph(graph);
  assert.deepEqual(filtered.edges.map((e) => e.id), ['e-ok']);
  const { store } = openFixtureStore(t, filtered);
  assert.deepEqual(store.integrity(), { ok: true, issues: [] });
});

// ============================================================================
// 2. Korean text / Unicode / NFC-NFD / IME & regex metacharacter safety
// ============================================================================

test('Korean/Unicode: splitTextBySearchQuery matches NFD Hangul, NFD Latin combining marks, and regex metacharacters cleanly', () => {
  const nfdKo = '회사 서버 운영'.normalize('NFD');
  const koSegs = MapV2.splitTextBySearchQuery(nfdKo, '서버');
  assert.equal(koSegs.map((s) => s.text).join(''), nfdKo, 'must reconstruct exact original NFD text');
  const koMatches = koSegs.filter((s) => s.match);
  assert.equal(koMatches.length, 1);
  assert.equal(koMatches[0].text.normalize('NFC'), '서버');

  const nfdBatchim = '한국어 문서'.normalize('NFD');
  const batchimSegs = MapV2.splitTextBySearchQuery(nfdBatchim, '한국');
  assert.equal(batchimSegs.map((s) => s.text).join(''), nfdBatchim);
  assert.equal(batchimSegs.filter((s) => s.match).map((s) => s.text.normalize('NFC')).join(''), '한국');

  const nfdAccent = 'Cafe\u0301 리포트';
  const accentSegs = MapV2.splitTextBySearchQuery(nfdAccent, 'café');
  assert.equal(accentSegs.map((s) => s.text).join(''), nfdAccent);
  assert.equal(accentSegs.filter((s) => s.match).length, 1);
  assert.equal(accentSegs.filter((s) => s.match)[0].text, 'Cafe\u0301');

  const regexText = '옵션 [서버](*+?\\) 확인';
  const regexSegs = MapV2.splitTextBySearchQuery(regexText, '[서버](*+?\\)');
  assert.equal(regexSegs.map((s) => s.text).join(''), regexText);
  assert.equal(regexSegs.filter((s) => s.match).length, 1);
});

test('Korean/Unicode: stripSafeKoreanParticle, objectParticle, filterSystemSeedDocuments, and recall query handle NFD Hangul and regex chars', async (t) => {
  await t.test('stripSafeKoreanParticle normalizes NFD Hangul', () => {
    assert.equal(stripSafeKoreanParticle('서버에서'.normalize('NFD')), '서버');
    assert.equal(stripSafeKoreanParticle('한국어를'.normalize('NFD')), '한국어');
  });

  await t.test('objectParticle normalizes NFD Hangul', () => {
    assert.equal(objectParticle('서버'.normalize('NFD')), '를');
    assert.equal(objectParticle('파일'.normalize('NFD')), '을');
  });

  await t.test('filterSystemSeedDocuments matches NFD macOS paths against NFC node paths', () => {
    const workSnap = makeConcept('snap.ko', '회사 서버', {
      type: 'snapshot',
      path: 'ontology/snapshots/회사-서버.md'.normalize('NFC'),
    });
    const keepNode = makeConcept('sys.ko', '시스템', {
      path: 'ontology/concepts/시스템.md'.normalize('NFC'),
    });
    const docs = [
      { path: 'ontology/snapshots/회사-서버.md'.normalize('NFD'), bytes: Buffer.from('a') },
      { path: 'ontology/concepts/시스템.md'.normalize('NFD'), bytes: Buffer.from('b') },
    ];
    const keptDocs = filterSystemSeedDocuments(docs, makeBaseGraph([workSnap, keepNode], []));
    assert.equal(keptDocs.length, 1);
    assert.equal(keptDocs[0].path.normalize('NFC'), 'ontology/concepts/시스템.md');
  });

  await t.test('recall query matches NFD Korean and tolerates regex metacharacters', () => {
    const candidates = [{ id: 'ontology:srv', title: '회사 서버', label: '회사 서버', body: '회사 서버 운영 메모', summary: '회사 서버', aliases: ['사내서버'] }];
    const nfdHits = findRecallCandidatesForQuery(candidates, '회사 서버에서'.normalize('NFD'));
    assert.ok(nfdHits.length >= 1, 'NFD query must recall NFC Korean candidate');
    assert.doesNotThrow(() => findRecallCandidatesForQuery(candidates, '회사 [서버](*+?\\)'));
  });
});

test('Korean/Unicode: Surface openQuickAddModal matches NFC topic when user enters NFD Hangul', () => {
  // Verify the normalized matching expression directly from EGDeskSurfaceOntology.mjs quick-add handler.
  assert.match(
    surfaceSource,
    /const normSubj = \(v\) => String\(v \?\? ''\)\.normalize\('NFKC'\)\.trim\(\)\.toLowerCase\(\);/,
    'quick-add subject matching must normalize NFKC for macOS NFD Korean input',
  );
  const normSubj = (v) => String(v ?? '').normalize('NFKC').trim().toLowerCase();
  const topics = [{ id: 't-srv', label: '회사 서버' }];
  const nfdInput = '회사 서버'.normalize('NFD');
  const hit = topics.find((tp) => normSubj(tp.label) === normSubj(nfdInput));
  assert.equal(hit?.id, 't-srv');
});

// ============================================================================
// 3. Prototype-pollution resilience (__proto__, constructor, toString)
// ============================================================================

test('PrototypePollution: Store mergeSubjects & repairLintFindings handle toString/constructor/__proto__ relation keys safely', (t) => {
  const relsA = Object.create(null);
  relsA.toString = ['target'];
  relsA.constructor = ['target'];
  Object.defineProperty(relsA, '__proto__', { value: ['target', 'src'], enumerable: true, writable: true, configurable: true });

  const target = makeConcept('target', '대상');
  const src = makeConcept('src', '원본', {
    relations: relsA,
    relationEdges: [{ source: 'src', relation: '__proto__', target: 'src' }],
  });
  const watcher = makeConcept('watcher', '관찰자', {
    relations: { toString: ['src'], constructor: ['src'] },
  });

  const graph = makeBaseGraph(
    [target, src, watcher],
    [
      { id: 'e1', source: 'watcher', relation: 'toString', target: 'src', declaredBy: 'watcher' },
      { id: 'e2', source: 'watcher', relation: 'constructor', target: 'src', declaredBy: 'watcher' },
      { id: 'e-self', source: 'src', relation: '__proto__', target: 'src', declaredBy: 'src' },
    ],
  );
  const { store } = openFixtureStore(t, graph);

  const repaired = store.repairLintFindings({ provenance: { source: 'proto-audit' } });
  assert.equal(repaired.status, 'repaired');
  assert.deepEqual(store.integrity(), { ok: true, issues: [] });

  const merged = store.mergeSubjects('target', 'src', { provenance: { source: 'proto-merge' } });
  assert.equal(merged.status, 'merged');
  assert.deepEqual(store.integrity(), { ok: true, issues: [] });
  assert.equal(({}).polluted, undefined, 'Object.prototype must never be polluted');

  const watcherAfter = store.readGraph().nodes.find((n) => n.id === 'watcher');
  assert.deepEqual(watcherAfter.relations.toString, ['target']);
  assert.equal(Object.hasOwn(watcherAfter.relations, 'constructor'), false, 'constructor relation key stripped by prototype guard');
});

test('PrototypePollution: Ambiguity, MapV2, and Surface helpers never leak Object.prototype methods on constructor/toString keys', async (t) => {
  await t.test('ontologyAmbiguityView rejects prototype timeSlice keys', () => {
    const ambGraph = makeBaseGraph(
      [
        makeConcept('subj', '주제'),
        makeConcept('part', '부품'),
        makeConcept('s1', 'S1', { type: 'snapshot', snapshotId: 'snap1' }),
        makeConcept('s2', 'S2', { type: 'snapshot', snapshotId: 'snap2' }),
      ],
      [],
      {
        snapshots: [
          { snapshotId: 'snap1', id: 's1', subjectId: 'subj', label: 'S1', timeSlice: 'toString', rootRef: 'r1' },
          { snapshotId: 'snap2', id: 's2', subjectId: 'subj', label: 'S2', timeSlice: 'constructor', rootRef: 'r2' },
        ],
        occurrences: [
          { refId: 'r1', snapshotId: 'snap1', conceptId: 'part', parentRef: null },
          { refId: 'r2', snapshotId: 'snap2', conceptId: 'part', parentRef: null },
        ],
      },
    );
    const amb = ontologyAmbiguityView(ambGraph);
    const subjAmb = amb.byCandidateId.get('ontology-snapshot:snap1');
    assert.ok(subjAmb);
    for (const c of subjAmb.candidates) assert.equal(c.timeSlice, 'unknown');
    const partAmb = amb.byCandidateId.get('ontology:part');
    assert.ok(partAmb);
    for (const c of partAmb.candidates) assert.equal(c.timeSlice, 'unknown');
  });

  await t.test('MapV2 world/human/visual models reject prototype keys', () => {
    const protoGraph = makeBaseGraph(
      [
        makeConcept('constructor', '주제 A', { type: 'world_subject' }),
        makeConcept('toString', '생각', { type: 'open_question', subjectId: 'constructor', facet: 'toString' }),
        makeConcept('s-proto', '스냅샷', { type: 'composite_snapshot', subjectId: 'constructor', snapshotId: 's-proto' }),
      ],
      [],
      {
        snapshots: [{ snapshotId: 's-proto', id: 's-proto', subjectId: 'constructor', timeSlice: 'toString', status: 'valueOf', label: '스냅샷', rootRef: 'r-p' }],
        occurrences: [{ refId: 'r-p', snapshotId: 's-proto', conceptId: 'constructor', parentRef: null }],
        membrainLog: [{ changeId: 'l1', kind: 'toString', at: new Date().toISOString(), subjectId: 'constructor' }],
        lint: [{ id: 'bad-lint', kind: 'toString', subject: 'constructor', refs: [] }],
      },
    );
    const world = MapV2.buildOntologyWorldModel(protoGraph);
    assert.equal(typeof world.logs[0].kindLabel, 'string');
    assert.equal(world.logs[0].kindLabel, MapV2.ONTOLOGY_MAP_V2_TEXT.unknownLogKind);
    assert.equal(typeof world.subjects[0].snapshots[0].statusLabel, 'string');
    assert.equal(world.subjects[0].snapshots[0].statusLabel, 'valueOf');
    assert.equal(world.thoughts[0].facetLabel, 'toString');
    assert.equal(world.lintFindings.length, 0, 'prototype key lint kind must be ignored');

    const human = MapV2.buildOntologyHumanModel(protoGraph);
    assert.equal(typeof human.recentChanges[0].kindLabel, 'string');

    const visual = MapV2.buildOntologyVisualGraphModel(protoGraph, {
      nodeOffsets: {}, // plain object; node ID 'constructor' must NOT hit Object.prototype.constructor!
    });
    assert.ok(visual.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
  });

  await t.test('Surface windowLogRows, windowLogRefusal, and ontologyLintRows reject prototype keys', () => {
    const wRows = WindowLogHelpers.windowLogRows({
      membrainLog: [
        { changeId: 'wl1', kind: 'toString', at: '2026-12-01T00:00:00.000Z' },
        { changeId: 'wl2', kind: 'constructor', redacted: true, at: '2026-12-01T00:00:00.000Z' },
      ],
    }, Date.UTC(2026, 11, 1, 1, 0));
    for (const r of wRows) {
      assert.equal(typeof r.kindLabel, 'string');
      assert.equal(r.kindLabel, WindowLogHelpers.ONTOLOGY_WINDOW_LOG_TEXT.unknownKind);
    }
    assert.equal(typeof WindowLogHelpers.windowLogRefusal('constructor'), 'string');
    assert.equal(WindowLogHelpers.windowLogRefusal('constructor'), WindowLogHelpers.ONTOLOGY_WINDOW_LOG_TEXT.failed);

    const lRows = SurfacePureHelpers.ontologyLintRows({
      nodes: [{ id: 'a', label: 'A' }],
      lint: [{ id: 'f1', kind: 'toString', subject: 'a', refs: [] }],
    });
    assert.deepEqual(lRows, []);
  });
});

// ============================================================================
// 4. P4/P15 Prohibition & Agent-scope non-leakage + Brief / Terms fixes
// ============================================================================

test('AgentScope & P4/P15: referenceEdges, >4-hop reversed prohibition cascade, hidden agent snapshots, and tombstoned agent records never leak', async (t) => {
  const A = 'a'.repeat(32);
  const B = 'b'.repeat(32);
  const deepOccs = [];
  for (let i = 10; i >= 1; i -= 1) {
    deepOccs.push({ refId: `r${i}`, snapshotId: 'snap-common', conceptId: 'common-c', parentRef: `r${i - 1}` });
  }
  deepOccs.push({ refId: 'r0', snapshotId: 'snap-common', conceptId: 'secret-c', parentRef: null });

  const graph = {
    nodes: [
      makeConcept('common-c', '공통'),
      makeConcept('secret-c', '비밀', { prohibited: true }),
      makeConcept('agent-a-note', 'A 노트', { scope: { agentProfileId: A, agentLabel: 'AgentA' } }),
      makeConcept('agent-a-tomb', 'A 금지노트', { scope: { agentProfileId: A, agentLabel: 'AgentA' } }),
      makeConcept('snap.agent-b', 'B 전용 스냅샷', { type: 'snapshot', snapshotId: 'snap-b', scope: { agentProfileId: B, agentLabel: 'AgentB' } }),
    ],
    edges: [
      { id: 'e-b-decl', source: 'common-c', relation: 'links', target: 'common-c', declaredBy: 'snap.agent-b' },
    ],
    snapshots: [
      { snapshotId: 'snap-common', id: 'common-c', subjectId: 'common-c', rootRef: 'r-ok' },
      { snapshotId: 'snap-b', id: 'snap.agent-b', subjectId: 'common-c', rootRef: 'rb-0', scope: { agentProfileId: B, agentLabel: 'AgentB' } },
    ],
    occurrences: [
      ...deepOccs,
      { refId: 'r-ok', snapshotId: 'snap-common', conceptId: 'common-c', parentRef: null },
      { refId: 'rb-0', snapshotId: 'snap-b', conceptId: 'common-c', parentRef: null },
      { refId: 'rb-1', snapshotId: 'snap-b', conceptId: 'common-c', parentRef: 'rb-0' },
    ],
    referenceEdges: [
      { id: 're-proh-src', sourceRef: 'r10', relation: 'uses', targetRef: 'r-ok', declaredBy: 'common-c' },
      { id: 're-proh-decl', sourceRef: 'r-ok', relation: 'uses', targetRef: 'r-ok', declaredBy: 'secret-c' },
      { id: 're-agent-b', sourceRef: 'rb-1', relation: 'uses', targetRef: 'r-ok', declaredBy: 'common-c' },
      { id: 're-ok', sourceRef: 'r-ok', relation: 'uses', targetRef: 'r-ok', declaredBy: 'common-c' },
    ],
    tombstones: [{ nodeId: 'agent-a-tomb' }],
  };

  await t.test('graphForAgent cascades >4 hops and strips other-agent snapshots & referenceEdges', () => {
    const viewA = graphForAgent(graph, A);
    assert.deepEqual(viewA.occurrences.map((o) => o.refId), ['r-ok']);
    assert.deepEqual(viewA.referenceEdges.map((e) => e.id), ['re-ok']);
    assert.deepEqual(viewA.edges, []);
    assert.ok(!viewA.nodes.some((n) => n.id === 'agent-a-tomb' || n.id === 'secret-c' || n.id === 'snap.agent-b'));
  });

  await t.test('agentRecordsOf excludes tombstoned agent records', () => {
    const recs = agentRecordsOf(graph);
    assert.ok(!recs.some((r) => r.id === 'agent-a-tomb'), 'agentRecordsOf must exclude tombstoned record');
    assert.ok(recs.some((r) => r.id === 'agent-a-note'));
  });

  await t.test('Surface agentRecordRows excludes tombstoned agent records', () => {
    const uiRows = agentRecordRows(graph);
    assert.ok(!uiRows.some((r) => r.id === 'agent-a-tomb'), 'Surface agentRecordRows must exclude tombstoned record');
    assert.ok(uiRows.some((r) => r.id === 'agent-a-note'));
  });

  await t.test('MapV2 filterProhibitedGraph filters referenceEdges & clears tombstones', () => {
    const filtered = MapV2.filterProhibitedGraph(graph);
    assert.ok(!filtered.referenceEdges.some((e) => e.id === 're-proh-src' || e.id === 're-proh-decl'));
    assert.deepEqual(filtered.tombstones, []);
  });
});

test('MapV2: buildOverviewVisualBrief uses unnamedTopic fallback and extractSubjectTerms supports snap.parts.all', async (t) => {
  await t.test('buildOverviewVisualBrief never emits undefined topic label when label strips to empty', () => {
    const graph = makeBaseGraph([
      makeConcept('u1', '\u0007\u0008', { type: 'world_subject' }),
      makeConcept('f1', '활성 사실', { type: 'fact', about: 'u1', subjectId: 'u1', value: '활성 사실', timeSlice: 'present' }),
    ], []);
    const brief = MapV2.buildOverviewVisualBrief(graph);
    assert.ok(brief);
    const serialized = JSON.stringify(brief);
    assert.ok(!serialized.includes('undefined'), 'overview brief must never emit undefined topic label');
    assert.ok(serialized.includes(MapV2.ONTOLOGY_HUMAN_MAP_TEXT.unnamedTopic), 'must fall back to unnamedTopic');
  });

  await t.test('extractSubjectTerms matches part labels inside snap.parts.all', () => {
    const subjectModel = {
      id: 'srv',
      label: '사내 인프라',
      snapshots: [{
        snapshotId: 'srv@present',
        label: '현재 구성',
        parts: {
          root: null,
          all: [{ label: '시놀로지 NAS' }, { label: '스위치 허브' }],
          physical: [],
          virtual: [],
        },
      }],
    };
    const matched = MapV2.matchCanvasCardsForSubject(subjectModel, [
      { id: 'c1', kind: 'memo', title: '시놀로지 NAS 교체 견적', text: '시놀로지 NAS 4베이 구매' },
    ]);
    assert.deepEqual(matched.matchedCardIds, ['c1'], 'must match part labels inside snap.parts.all');
  });
});

// ============================================================================
// 5. Persistence corruption, concurrency, scale (500 subjects), NaN & XSS guards
// ============================================================================

test('Persistence: corrupt SQLite files and corrupt legacy-graph.json fail closed without crashing', (t) => {
  const dir = makeTempDir(t, 'egdesk-onto-corrupt-');

  // 1. Corrupt non-SQLite garbage file
  const garbagePath = path.join(dir, 'garbage.sqlite');
  fs.writeFileSync(garbagePath, 'NOT A SQLITE DATABASE AT ALL 1234567890', { mode: 0o600 });
  assert.throws(() => openOntologyStore({ dbPath: garbagePath }));

  // 2. Foreign SQLite schema file
  const foreignPath = path.join(dir, 'foreign.sqlite');
  const fdb = new DatabaseSync(foreignPath);
  fdb.exec('CREATE TABLE unrelated_app_table (id INTEGER PRIMARY KEY); INSERT INTO unrelated_app_table VALUES (1);');
  fdb.close();
  assert.throws(() => openOntologyStore({ dbPath: foreignPath }));

  // 3. Corrupt legacy-graph.json fails closed in openBoundOntologyStore
  const binding = { profileId: 'c'.repeat(64), token: 'd'.repeat(64) };
  const profileDir = path.join(dir, 'ontology', 'profiles', binding.profileId);
  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(profileDir, 'legacy-graph.json'), '{ truncated json', { mode: 0o600 });
  assert.throws(() => openBoundOntologyStore({ binding, dataDir: dir, openStore: openOntologyStore }));
});

test('Concurrency: two open store handles with expectedGraphHash reject stale write cleanly without corruption', (t) => {
  const base = makeBaseGraph([makeConcept('srv', '회사 서버', { type: 'world_subject' })], []);
  const { dbPath, store: s1 } = openFixtureStore(t, base);
  const s2 = openOntologyStore({ dbPath });
  t.after(() => s2.close());

  const hashBefore = s1.status().import.graphHash;
  const r1 = s1.recordPersonFact({
    subjectId: 'srv',
    factText: '램은 64GB',
    expectedGraphHash: hashBefore,
    provenance: { source: 'writer-1' },
  });
  assert.equal(r1.status, 'recorded');

  assert.throws(
    () => s2.recordPersonFact({
      subjectId: 'srv',
      factText: '램은 128GB',
      expectedGraphHash: hashBefore,
      provenance: { source: 'writer-2' },
    }),
    { code: 'ONTOLOGY_CHANGED_SINCE' },
  );
  assert.deepEqual(s1.integrity(), { ok: true, issues: [] });
  assert.deepEqual(s2.integrity(), { ok: true, issues: [] });
});

test('Scale & Perf: 500 subjects / 1,500 facts visual graph & 300-hop supersededBy chain finish cleanly with finite coords', () => {
  const nodes = [];
  const edges = [];
  for (let i = 0; i < 500; i += 1) {
    const sid = `subj-${i}`;
    nodes.push(makeConcept(sid, `주제 ${i}`, { type: 'world_subject', layer: i % 2 === 0 ? 'physical' : 'virtual' }));
    for (let j = 0; j < 3; j += 1) {
      nodes.push(makeConcept(`fact-${i}-${j}`, `사실 ${i}-${j}`, {
        type: 'fact',
        about: sid,
        subjectId: sid,
        value: `값 ${i}-${j}`,
        timeSlice: 'present',
      }));
    }
    if (i > 0) edges.push({ id: `e-${i}`, source: `subj-${i - 1}`, relation: 'related', target: sid });
  }
  const scaleGraph = makeBaseGraph(nodes, edges);
  const t0 = performance.now();
  const world = MapV2.buildOntologyWorldModel(scaleGraph);
  const visual = MapV2.buildOntologyVisualGraphModel(scaleGraph);
  const visualMs = performance.now() - t0;
  assert.equal(world.subjects.length, 500);
  assert.equal(world.facts.length, 1500);
  assert.ok(visual.nodes.length > 0 && visual.nodes.length <= 40);
  assert.ok(visual.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.radius)));
  assert.ok(visualMs < 1500, `500-subject world+visual graph took ${visualMs.toFixed(1)}ms`);

  // 300-hop supersededBy chain in buildOntologyWorldLoopModel
  const chainNodes = [makeConcept('chain-subj', '체인 주제', { type: 'world_subject' })];
  for (let i = 0; i < 300; i += 1) {
    chainNodes.push(makeConcept(`cf-${i}`, `버전 ${i}`, {
      type: 'fact',
      about: 'chain-subj',
      subjectId: 'chain-subj',
      value: `값 ${i}`,
      timeSlice: 'present',
      supersededBy: i < 299 ? `cf-${i + 1}` : null,
    }));
  }
  const t1 = performance.now();
  const loopModel = MapV2.buildOntologyWorldLoopModel(makeBaseGraph(chainNodes, []), { subjectId: 'chain-subj' });
  const chainMs = performance.now() - t1;
  assert.ok(loopModel.focusedTopic);
  assert.ok(chainMs < 1500, `300-hop supersededBy chain took ${chainMs.toFixed(1)}ms`);
});

test('SVG NaN/Infinity & XSS safety: geometric helpers reject non-finite numbers and surface uses zero innerHTML sinks', async (t) => {
  await t.test('visualGraphCurvePath guards Infinity/NaN', () => {
    const curve = SurfacePureHelpers.visualGraphCurvePath({ x: Infinity, y: NaN }, { x: -Infinity, y: 10 }, Infinity);
    assert.ok(!/NaN|Infinity/.test(curve), `curve path must never contain NaN/Infinity: ${curve}`);
  });

  await t.test('visualGraphCameraTransform guards Infinity/NaN', () => {
    const camTf = SurfacePureHelpers.visualGraphCameraTransform({ x: Infinity, y: NaN, zoom: Infinity }, Infinity, NaN, Infinity, -Infinity);
    assert.ok(!/NaN|Infinity/.test(camTf), `camera transform must never contain NaN/Infinity: ${camTf}`);
  });

  await t.test('createOntologyCameraGeometry guards Infinity camera', () => {
    const geom = SurfacePureHelpers.createOntologyCameraGeometry(
      { point: (u, v) => ({ x: u, y: v }) },
      { x: Infinity, y: -Infinity, zoom: Infinity },
      { u: 0, v: 0, w: 100, h: 100 },
    );
    const pt = geom.point(50, 50);
    assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y), 'camera geometry must stay finite on Infinity camera');
    assert.ok(Number.isFinite(geom.viewportSpec.w) && geom.viewportSpec.w > 0);
  });

  await t.test('surface uses zero innerHTML sinks and XSS payloads stay plain text', () => {
    const codeWithoutComments = surfaceSource.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    assert.doesNotMatch(codeWithoutComments, /\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/);

    const xss = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const xssGraph = makeBaseGraph([
      makeConcept('xss-subj', xss, { type: 'world_subject' }),
      makeConcept('xss-fact', xss, { type: 'fact', about: 'xss-subj', subjectId: 'xss-subj', value: xss, timeSlice: 'present' }),
    ], []);
    const visual = MapV2.buildOntologyVisualGraphModel(xssGraph);
    assert.equal(visual.nodes[0].label, xss);
    assert.equal(typeof createOntologyZone, 'function');
  });
});
