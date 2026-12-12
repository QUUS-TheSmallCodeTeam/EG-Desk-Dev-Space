import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import {
  DECISION_CONTEXT_KEY,
  candidatesFromOntologyGraph,
  contextDeliveryKey,
  findRecallCandidatesForQuery,
  snapshotPartsSummary,
  snapshotPartsText,
} from '../helper/egdesk-context-setup.mjs';
import { TURN_READ_TOOL, createOntologyTurnRead } from '../helper/egdesk-ontology-turn-read.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as BriefSchema from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import * as BriefRenderer from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';

const { graphForAgent, isProhibitedRecord } = await import(['../helper/egdesk', 'ontology', 'agent', 'scope.mjs'].join('-'));
const { CONFLICT_READ_NOTE, conflictReadView } = await import(['../helper/egdesk', 'membrain', 'conflict', 'read.mjs'].join('-'));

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

function makeFact(id, about, value, extra = {}) {
  return makeNode(id, `${about} · 사실`, {
    type: 'fact',
    about,
    subjectId: about,
    timeSlice: 'present',
    summary: value,
    value,
    body: `# ${id}\n\n${value}`,
    ...extra,
  });
}

function openFixtureStore(t, graph) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-onto-o3-'));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.importGraph(graph, { rawGraphJson: JSON.stringify(graph), sourceDocuments: [] });
  return store;
}

function makeMergedBaseGraph() {
  return {
    schemaVersion: 3,
    windowLog: true,
    mapV2: true,
    nodes: [
      makeNode('company-server', '회사 서버', { aliases: ['메인 서버', '운영 서버'] }),
      makeNode('company-server-dup', '회사서버', { aliases: ['운영서버', '메인  서버', '사내서버'] }),
      makeNode('orion-qa', '오리온-QA', { aliases: ['오리온 스테이징'] }),
      makeNode('orion-qa-dup', '오리온 QA', { aliases: ['오리온스테이징', 'Orion QA'] }),
      makeNode('person-kim', '김민수 팀장', { aliases: ['Kim Minsoo'] }),
      makeNode('person-kim-dup', '김민수', { aliases: ['kim minsoo', '김 민수'] }),
      makeNode('board:ops', '운영 보드', { type: 'place', layer: 'runtime' }),
    ],
    edges: [
      { id: 'e-srv-ops-1', source: 'company-server', target: 'board:ops', relation: 'discussed_at', kind: 'concept' },
      { id: 'e-srv-ops-2', source: 'company-server-dup', target: 'board:ops', relation: 'discussed_at', kind: 'concept' },
      { id: 'e-srv-orion-1', source: 'company-server', target: 'orion-qa', relation: 'hosts', kind: 'concept' },
      { id: 'e-srv-orion-2', source: 'company-server-dup', target: 'orion-qa', relation: 'hosts', kind: 'concept' },
      { id: 'e-dup-self', source: 'company-server-dup', target: 'company-server', relation: 'same_as', kind: 'concept' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };
}

// ---- Group A: Merged Subject Continuity, Alias/Link Deduplication & Undo (Cases 1-5) ----

test('O3-01: merged company-server recalls by old alias 회사서버 with deduplicated readable aliases', (t) => {
  const store = openFixtureStore(t, makeMergedBaseGraph());
  store.recordPersonFact({ subjectId: 'company-server', factText: 'GPU는 RTX 4090 2장이다' });
  store.recordPersonFact({ subjectId: 'company-server-dup', factText: 'SSH 포트는 2222번이다' });
  store.mergeSubjects('company-server', 'company-server-dup');

  const candidates = candidatesFromOntologyGraph(store.readGraph());
  const srv = candidates.find((c) => c.id === 'ontology:company-server');
  assert.ok(srv, 'merged subject candidate exists');
  assert.equal(candidates.some((c) => c.id === 'ontology:company-server-dup'), false);
  // Deduplicated aliases keep readable spaced forms (메인 서버, 운영 서버) and old alias (회사서버, 사내서버)
  assert.ok(srv.aliases.includes('메인 서버'));
  assert.ok(srv.aliases.includes('운영 서버'));
  assert.ok(srv.aliases.includes('회사서버'));
  assert.equal(srv.aliases.filter((a) => a.replace(/\s+/g, '') === '운영서버').length, 1);
  assert.equal(srv.aliases.filter((a) => a.replace(/\s+/g, '') === '메인서버').length, 1);

  const hits = findRecallCandidatesForQuery(candidates, '회사서버 SSH 포트');
  assert.ok(hits.some((c) => c.id === 'ontology:company-server'));
  assert.ok(hits.some((c) => (c.summary || '').includes('2222')));
});

test('O3-02: merged 오리온-QA + 오리온 QA recalls accurately on spacing/hyphen variants and ranks matching fact first', (t) => {
  const store = openFixtureStore(t, makeMergedBaseGraph());
  store.recordPersonFact({ subjectId: 'orion-qa', factText: '배포일은 매주 목요일 오후 3시다' });
  store.recordPersonFact({ subjectId: 'orion-qa-dup', factText: '테스트 계정은 QA-01이다' });
  store.mergeSubjects('orion-qa', 'orion-qa-dup');

  const candidates = candidatesFromOntologyGraph(store.readGraph());
  for (const query of ['오리온QA 배포일', '오리온 QA 배포일', '오리온-QA 배포일']) {
    const hits = findRecallCandidatesForQuery(candidates, query);
    assert.ok(hits.some((c) => c.id === 'ontology:orion-qa'), `query "${query}" should match orion-qa`);
    const deployIdx = hits.findIndex((c) => (c.summary || '').includes('목요일'));
    const acctIdx = hits.findIndex((c) => (c.summary || '').includes('QA-01'));
    assert.ok(deployIdx >= 0, `query "${query}" should pull linked deployment fact`);
    assert.ok(acctIdx === -1 || deployIdx < acctIdx, `deployment fact should outrank unrelated fact for "${query}"`);
  }
});

test('O3-03: merged 김민수 팀장 + 김민수 preserves readable case/spacing aliases and recalls by short name', (t) => {
  const store = openFixtureStore(t, makeMergedBaseGraph());
  store.recordPersonFact({ subjectId: 'person-kim', factText: '오리온 QA 릴리즈 담당자다' });
  store.recordPersonFact({ subjectId: 'person-kim-dup', factText: '매주 월요일 주간 회의를 진행한다' });
  store.mergeSubjects('person-kim', 'person-kim-dup');

  const candidates = candidatesFromOntologyGraph(store.readGraph());
  const kim = candidates.find((c) => c.id === 'ontology:person-kim');
  assert.ok(kim);
  // Case-insensitive readable dedupe preserves 'Kim Minsoo' over 'kim minsoo'
  const romanAliases = kim.aliases.filter((a) => a.toLowerCase().replace(/\s+/g, '') === 'kimminsoo');
  assert.deepEqual(romanAliases, ['Kim Minsoo']);
  const hits = findRecallCandidatesForQuery(candidates, '김민수 주간 회의');
  assert.ok(hits.some((c) => c.id === 'ontology:person-kim'));
  assert.ok(hits.some((c) => (c.summary || '').includes('월요일')));
});

test('O3-04: undo (revertChange) after mergeSubjects restores exact pre-merge recall candidates byte-for-byte', (t) => {
  const store = openFixtureStore(t, makeMergedBaseGraph());
  store.recordPersonFact({ subjectId: 'company-server', factText: 'GPU는 RTX 4090이다' });
  store.recordPersonFact({ subjectId: 'company-server-dup', factText: 'SSH 포트는 2222번이다' });
  const snap = (g) => JSON.stringify(candidatesFromOntologyGraph(g).map(({ loadText, ...rest }) => ({ ...rest, text: loadText?.() ?? null })));

  const before = snap(store.readGraph());
  const merged = store.mergeSubjects('company-server', 'company-server-dup');
  assert.notEqual(snap(store.readGraph()), before);
  store.revertChange(merged.changeId);
  assert.equal(snap(store.readGraph()), before);
});

test('O3-05: merged subject links have zero duplicate { type, to } pairs and zero self-loops', (t) => {
  const store = openFixtureStore(t, makeMergedBaseGraph());
  store.mergeSubjects('company-server', 'company-server-dup');
  const candidates = candidatesFromOntologyGraph(store.readGraph());
  const srv = candidates.find((c) => c.id === 'ontology:company-server');
  assert.ok(srv && Array.isArray(srv.links));
  const sigs = srv.links.map((l) => `${l.type}\0${l.to}`);
  assert.equal(sigs.length, new Set(sigs).size, 'no duplicate { type, to } pairs after merge');
  assert.equal(srv.links.some((l) => l.to === srv.id), false, 'no self-loops after merge');
});

// ---- Group B: Zero-Leak Privacy / Forbid / Tombstone Isolation (Cases 6-11) ----

test('O3-06: all prohibited node markers (status, prohibited, forbid, doNotRemember, memoryPolicy) are excluded from recall', () => {
  const g = {
    nodes: [
      makeNode('srv', '회사 서버'),
      makeFact('f-ok', 'srv', 'OS는 Ubuntu 24.04이다'),
      makeFact('f-p1', 'srv', 'SECRET_STATUS_1', { status: 'prohibited' }),
      makeFact('f-p2', 'srv', 'SECRET_PROP_2', { prohibited: true }),
      makeFact('f-p3', 'srv', 'SECRET_FORBID_3', { forbid: true }),
      makeFact('f-p4', 'srv', 'SECRET_DNR_4', { doNotRemember: true }),
      makeFact('f-p5', 'srv', 'SECRET_POLICY_5', { memoryPolicy: 'forbid' }),
    ],
    edges: [
      { id: 'e1', source: 'f-ok', target: 'srv', relation: 'about' },
      { id: 'e2', source: 'f-p1', target: 'srv', relation: 'about' },
    ],
    snapshots: [],
    occurrences: [],
  };
  assert.equal(isProhibitedRecord(g.nodes[2]), true);
  assert.equal(isProhibitedRecord(g.nodes[4]), true);
  const cands = candidatesFromOntologyGraph(g);
  const serialized = JSON.stringify(cands.map(({ loadText, ...rest }) => ({ ...rest, text: loadText?.() ?? '' })));
  assert.ok(cands.some((c) => c.id === 'ontology:f-ok'));
  for (const secret of ['SECRET_STATUS_1', 'SECRET_PROP_2', 'SECRET_FORBID_3', 'SECRET_DNR_4', 'SECRET_POLICY_5']) {
    assert.equal(serialized.includes(secret), false, `${secret} must never appear in candidates`);
  }
});

test('O3-07: tombstones in prohibitions, tombstones, and membrainLog(forbid) block nodes and child facts', () => {
  const g = {
    nodes: [
      makeNode('srv', '회사 서버'),
      makeNode('secret-subj', '기밀 프로젝트'),
      makeFact('f-child', 'secret-subj', 'CHILD_OF_TOMBSTONED_SUBJECT'),
      makeFact('f-prohib', 'srv', 'IN_PROHIBITIONS_LIST'),
      makeFact('f-tomb', 'srv', 'IN_TOMBSTONES_LIST'),
      makeFact('f-log', 'srv', 'IN_FORBID_LOG'),
      makeFact('f-safe', 'srv', '안전한 운영 정보'),
    ],
    edges: [
      { id: 'e-c', source: 'f-child', target: 'secret-subj', relation: 'about' },
      { id: 'e-s', source: 'f-safe', target: 'srv', relation: 'about' },
    ],
    prohibitions: [{ factId: 'f-prohib' }],
    tombstones: [{ targetId: 'f-tomb' }, 'secret-subj'],
    membrainLog: [{ changeId: 'chg-f', kind: 'forbid', targetId: 'f-log', at: '2026-12-01T00:00:00Z' }],
    snapshots: [],
    occurrences: [],
  };
  const cands = candidatesFromOntologyGraph(g);
  const dump = JSON.stringify(cands.map(({ loadText, ...rest }) => ({ ...rest, text: loadText?.() ?? '' })));
  assert.ok(cands.some((c) => c.id === 'ontology:f-safe'));
  for (const leak of ['기밀 프로젝트', 'CHILD_OF_TOMBSTONED_SUBJECT', 'IN_PROHIBITIONS_LIST', 'IN_TOMBSTONES_LIST', 'IN_FORBID_LOG']) {
    assert.equal(dump.includes(leak), false, `${leak} must not leak`);
  }
});

test('O3-08: prohibited parts and nested child occurrences cannot leak via snapshotParts: true, snapshotPartsText, or snapshotPartsSummary', () => {
  const g = {
    nodes: [
      makeNode('snap-doc', '회사 서버 · 현재', { type: 'composite_snapshot', snapshotId: 'srv@present', timeSlice: 'present', body: '# 회사 서버' }),
      makeNode('gpu-ok', 'RTX 4090'),
      makeNode('vault-secret', 'SECRET_HSM_KEY', { forbid: true }),
    ],
    snapshots: [
      { snapshotId: 'srv@present', label: '회사 서버 · 현재', timeSlice: 'present', status: 'observed' },
      { snapshotId: 'secret@present', label: 'SECRET_SNAPSHOT_LABEL', timeSlice: 'present', status: 'prohibited' },
    ],
    occurrences: [
      { refId: 'r-root', snapshotId: 'srv@present', conceptId: 'srv', parentRef: null, relation: 'contains', label: '회사 서버' },
      { refId: 'r-gpu', snapshotId: 'srv@present', conceptId: 'gpu-ok', parentRef: 'r-root', relation: 'has_part', label: 'RTX 4090' },
      { refId: 'r-sec', snapshotId: 'srv@present', conceptId: 'vault-secret', parentRef: 'r-root', relation: 'has_part', label: 'SECRET_HSM_KEY' },
      { refId: 'r-sec-child', snapshotId: 'srv@present', conceptId: 'nested-ok', parentRef: 'r-sec', relation: 'contains', label: 'SECRET_NESTED_CHILD' },
      { refId: 'r-occ-forbid', snapshotId: 'srv@present', conceptId: 'other', parentRef: 'r-root', relation: 'has_part', label: 'SECRET_OCC_FLAG', status: 'prohibited' },
    ],
    edges: [],
  };

  const cands = candidatesFromOntologyGraph(g, { snapshotParts: true });
  const dump = JSON.stringify(cands.map(({ loadText, ...rest }) => ({ ...rest, text: loadText?.() ?? '' })));
  assert.ok(dump.includes('RTX 4090'), 'safe snapshot part remains visible');
  for (const leak of ['SECRET_HSM_KEY', 'SECRET_NESTED_CHILD', 'SECRET_OCC_FLAG', 'SECRET_SNAPSHOT_LABEL']) {
    assert.equal(dump.includes(leak), false, `${leak} must not leak via snapshotParts: true`);
    assert.equal(snapshotPartsText(g, 'srv@present').includes(leak), false, `${leak} must not leak via direct snapshotPartsText`);
    assert.equal(snapshotPartsSummary(g, 'srv@present').includes(leak), false, `${leak} must not leak via direct snapshotPartsSummary`);
  }
});

test('O3-09: prohibited edges and links touching prohibited targets are completely stripped', () => {
  const g = {
    nodes: [
      makeNode('srv', '회사 서버'),
      makeNode('ok-peer', '모니터링'),
      makeNode('bad-peer', '비밀 서버', { status: 'prohibited' }),
    ],
    edges: [
      { id: 'e-ok', source: 'srv', target: 'ok-peer', relation: 'connects_to' },
      { id: 'e-bad-target', source: 'srv', target: 'bad-peer', relation: 'connects_to' },
      { id: 'e-bad-edge', source: 'ok-peer', target: 'srv', relation: 'secret_link', prohibited: true },
    ],
    snapshots: [],
    occurrences: [],
  };
  const cands = candidatesFromOntologyGraph(g);
  const srv = cands.find((c) => c.id === 'ontology:srv');
  const mon = cands.find((c) => c.id === 'ontology:ok-peer');
  assert.deepEqual(srv.links, [{ type: 'refers_to', to: 'ontology:ok-peer' }]);
  assert.equal(mon.links, undefined, 'prohibited edge must be stripped');
});

test('O3-10: createOntologyTurnRead denies immediately when a delivered node becomes prohibited or tombstoned', async () => {
  const graph = {
    nodes: [
      makeNode('n1', '메모 1', { body: '일반 사실' }),
      makeNode('n2', '메모 2', { body: '나중에 금지될 사실' }),
    ],
    edges: [],
    tombstones: [],
    membrainLog: [],
  };
  const rows = candidatesFromOntologyGraph(graph);
  const k1 = await contextDeliveryKey(rows.find((r) => r.id === 'ontology:n1'));
  const k2 = await contextDeliveryKey(rows.find((r) => r.id === 'ontology:n2'));
  const packet = 'delivered-packet';
  const provider = createOntologyTurnRead({ enabled: () => true, readGraph: () => graph, options: () => ({}) });
  const run = { runId: 'r1', conversationId: 'c1', profileBinding: null };
  provider.bindDelivery(
    run,
    { status: 'ready', deliveredKeys: new Map([['ontology:n1', k1], ['ontology:n2', k2]]), extraContext: { [DECISION_CONTEXT_KEY]: packet } },
    { [DECISION_CONTEXT_KEY]: { kind: 'application', value: packet } },
    () => true,
  );

  // Initially allowed
  const ok1 = await provider.dispatch(run, { threadId: 'c1', turnId: 'r1', tool: TURN_READ_TOOL, arguments: { ref: 'ontology:n1' } });
  assert.equal(ok1.success, true);

  // Mark n1 as forbid: true -> immediately denied
  graph.nodes[0].forbid = true;
  const denied1 = await provider.dispatch(run, { threadId: 'c1', turnId: 'r1', tool: TURN_READ_TOOL, arguments: { ref: 'ontology:n1' } });
  assert.deepEqual(denied1, { success: false, contentItems: [] });

  // Tombstone n2 -> immediately denied
  graph.tombstones.push({ targetId: 'n2' });
  const denied2 = await provider.dispatch(run, { threadId: 'c1', turnId: 'r1', tool: TURN_READ_TOOL, arguments: { ref: 'ontology:n2' } });
  assert.deepEqual(denied2, { success: false, contentItems: [] });
});

test('O3-11: agent scope + prohibition isolation combined, and clean graph preserves same-object identity', () => {
  const clean = { nodes: [makeNode('srv', '회사 서버')], edges: [], snapshots: [], occurrences: [] };
  assert.equal(graphForAgent(clean, 'agent-a'), clean, 'clean common graph returns same reference');

  const mixed = {
    nodes: [
      makeNode('srv', '회사 서버'),
      makeFact('f-a-ok', 'srv', 'Agent A 전용 메모', { scope: { agentProfileId: 'agent-a', agentLabel: 'A' } }),
      makeFact('f-a-ban', 'srv', 'Agent A 금지 메모', { scope: { agentProfileId: 'agent-a', agentLabel: 'A' }, status: 'prohibited' }),
      makeFact('f-b-ok', 'srv', 'Agent B 전용 메모', { scope: { agentProfileId: 'agent-b', agentLabel: 'B' } }),
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
  };
  const forA = candidatesFromOntologyGraph(mixed, { agentScope: { agentProfileId: 'agent-a' } });
  const forB = candidatesFromOntologyGraph(mixed, { agentScope: { agentProfileId: 'agent-b' } });
  assert.equal(forA.some((c) => c.id === 'ontology:f-a-ok'), true);
  assert.equal(forA.some((c) => c.id === 'ontology:f-a-ban'), false);
  assert.equal(forA.some((c) => c.id === 'ontology:f-b-ok'), false);
  assert.equal(forB.some((c) => c.id === 'ontology:f-b-ok'), true);
  assert.equal(forB.some((c) => c.id === 'ontology:f-a-ok'), false);
});

// ---- Group C: Conflict / Retraction / Cancellation Isolation (Cases 12-16) ----

test('O3-12: conflictRead: true hides unconfirmed status=retracted and status=superseded facts while conflictRead: false stays untouched', () => {
  const g = {
    nodes: [
      makeNode('srv', '회사 서버'),
      makeFact('f-live', 'srv', '현재 포트는 2222번이다'),
      makeFact('f-ret', 'srv', '철회된 임시 포트 9999', { status: 'retracted' }),
      makeFact('f-sup', 'srv', '대체된 옛 포트 22', { status: 'superseded' }),
    ],
    edges: [],
    membrainLog: [
      { changeId: 'c-sup', at: '2026-01-01T00:00:00Z', kind: 'fact_note', provenance: { auto: true }, added: [{ collection: 'nodes', key: 'f-sup', record: {} }] },
    ],
  };
  const onIds = candidatesFromOntologyGraph(g, { conflictRead: true }).map((c) => c.id);
  assert.equal(onIds.includes('ontology:f-live'), true);
  assert.equal(onIds.includes('ontology:f-ret'), false);
  assert.equal(onIds.includes('ontology:f-sup'), false);

  const offIds = candidatesFromOntologyGraph(g, { conflictRead: false }).map((c) => c.id);
  assert.equal(offIds.includes('ontology:f-ret'), true);
  assert.equal(offIds.includes('ontology:f-sup'), true);
});

test('O3-13: explicitly person-confirmed facts stay visible even if tagged retracted/superseded unless person-resolved', () => {
  const g = {
    nodes: [
      makeNode('srv', '회사 서버'),
      makeFact('f-human-flag', 'srv', '사람이 직접 확정한 규칙', { status: 'retracted', humanDecision: true }),
      makeFact('f-human-log', 'srv', '확인 버튼으로 확정한 값', { status: 'superseded' }),
    ],
    edges: [],
    membrainLog: [
      { changeId: 'c-h', at: '2026-02-01T00:00:00Z', kind: 'fact_note', provenance: { confirmedByPerson: true, confirmationId: 'ok-1' }, added: [{ collection: 'nodes', key: 'f-human-log', record: {} }] },
    ],
  };
  const view = conflictReadView(g);
  assert.equal(view.hidden.has('f-human-flag'), false);
  assert.equal(view.hidden.has('f-human-log'), false);
  const onIds = candidatesFromOntologyGraph(g, { conflictRead: true }).map((c) => c.id);
  assert.equal(onIds.includes('ontology:f-human-flag'), true);
  assert.equal(onIds.includes('ontology:f-human-log'), true);
});

test('O3-14: active contradicts pair keeps disagreement note; retracting one side removes stale disagreement note', () => {
  const g = {
    nodes: [
      makeNode('srv', '회사 서버'),
      makeFact('f-a', 'srv', '백업은 매일 새벽 3시다'),
      makeFact('f-b', 'srv', '백업은 매주 일요일 자정이다'),
    ],
    edges: [{ id: 'e-con', source: 'f-b', target: 'f-a', relation: 'contradicts', kind: 'contradicts' }],
    membrainLog: [
      { changeId: 'c1', at: '2026-03-01T00:00:00Z', kind: 'fact_note', provenance: { confirmationId: 'p1' }, added: [{ collection: 'nodes', key: 'f-a', record: {} }] },
      { changeId: 'c2', at: '2026-03-02T00:00:00Z', kind: 'fact_note', provenance: { auto: true }, added: [{ collection: 'nodes', key: 'f-b', record: {} }] },
    ],
  };
  const active = candidatesFromOntologyGraph(g, { conflictRead: true });
  assert.ok(active.find((c) => c.id === 'ontology:f-a').loadText().includes(CONFLICT_READ_NOTE));
  assert.ok(active.find((c) => c.id === 'ontology:f-b').loadText().includes(CONFLICT_READ_NOTE));

  // Retract f-b -> f-b hidden, f-a loses stale disagreement note
  g.nodes.find((n) => n.id === 'f-b').status = 'retracted';
  const after = candidatesFromOntologyGraph(g, { conflictRead: true });
  assert.equal(after.some((c) => c.id === 'ontology:f-b'), false);
  assert.equal(after.find((c) => c.id === 'ontology:f-a').loadText().includes(CONFLICT_READ_NOTE), false);
});

test('O3-15: cancelled plans stay visible with explicit status=cancelled under conflictRead: true', () => {
  const g = {
    nodes: [
      makeNode('srv', '회사 서버'),
      makeFact('f-cancel', 'srv', '금요일 야간 점검 계획', { timeSlice: 'future', status: 'cancelled' }),
      makeNode('snap-cancel', '클라우드 이전 · 미래', { type: 'composite_snapshot', snapshotId: 'srv@cancel', timeSlice: 'future', snapshotStatus: 'cancelled' }),
    ],
    snapshots: [{ snapshotId: 'srv@cancel', label: '클라우드 이전 · 미래', timeSlice: 'future', status: 'cancelled' }],
    edges: [],
    membrainLog: [],
  };
  const cands = candidatesFromOntologyGraph(g, { conflictRead: true });
  const cFact = cands.find((c) => c.id === 'ontology:f-cancel');
  const cSnap = cands.find((c) => c.id === 'ontology-snapshot:srv@cancel');
  assert.ok(cFact && cFact.status === 'cancelled');
  assert.ok(cSnap && cSnap.status === 'cancelled');
});

test('O3-16: person-resolved supersedes edge hides loser while preserving confirmed winner and siblings', () => {
  const g = {
    nodes: [
      makeNode('srv', '회사 서버'),
      makeFact('f-win', 'srv', 'DB는 PostgreSQL 16이다', { humanDecision: true }),
      makeFact('f-lose', 'srv', 'DB는 MySQL 8이다', { supersededBy: 'f-win', status: 'superseded' }),
      makeFact('f-sib', 'srv', '모니터링은 Prometheus다'),
    ],
    edges: [{ id: 'e-res', source: 'f-win', target: 'f-lose', relation: 'supersedes', resolvedBy: 'person' }],
    membrainLog: [],
  };
  const onIds = candidatesFromOntologyGraph(g, { conflictRead: true }).map((c) => c.id);
  assert.equal(onIds.includes('ontology:f-win'), true);
  assert.equal(onIds.includes('ontology:f-lose'), false);
  assert.equal(onIds.includes('ontology:f-sib'), true);
});

// ---- Group D: Multi-Turn Korean Pronoun, Alias & Spacing/Hyphen Matching (Cases 17-20) ----

test('O3-17: Korean spacing/hyphen variants match 회사 서버 and rank GPU fact above sibling facts', () => {
  const g = {
    nodes: [
      makeNode('company-server', '회사 서버', { aliases: ['회사서버', '운영 서버'] }),
      makeFact('f-gpu', 'company-server', 'GPU는 RTX 4090 2장이다'),
      makeFact('f-ssh', 'company-server', 'SSH 포트는 2222번이다'),
      makeNode('other', '점심 메뉴'),
      makeFact('f-lunch', 'other', '오늘 점심은 김치찌개다'),
    ],
    edges: [
      { id: 'e1', source: 'f-gpu', target: 'company-server', relation: 'about' },
      { id: 'e2', source: 'f-ssh', target: 'company-server', relation: 'about' },
      { id: 'e3', source: 'f-lunch', target: 'other', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);
  for (const query of ['회사서버 GPU 뭐야?', '회사 서버 GPU', '회사-서버의 GPU 알려줘']) {
    const hits = findRecallCandidatesForQuery(cands, query);
    assert.ok(hits.some((c) => c.id === 'ontology:company-server'), `matched subject for "${query}"`);
    const gpuIdx = hits.findIndex((c) => c.id === 'ontology:f-gpu');
    const sshIdx = hits.findIndex((c) => c.id === 'ontology:f-ssh');
    assert.ok(gpuIdx >= 0, `matched GPU fact for "${query}"`);
    assert.ok(sshIdx === -1 || gpuIdx < sshIdx, `GPU fact ranked above SSH fact for "${query}"`);
    assert.equal(hits.some((c) => c.id === 'ontology:other'), false);
  }
});

test('O3-18: Hangul + ASCII mixed variants (오리온QA, 오리온 QA, 오리온-QA) recall linked schedule accurately', () => {
  const g = {
    nodes: [
      makeNode('orion-qa', '오리온-QA', { aliases: ['오리온 QA'] }),
      makeFact('f-rel', 'orion-qa', '배포일은 매주 목요일이다'),
      makeNode('alpha', '알파 프로젝트'),
      makeFact('f-alpha', 'alpha', '알파 킥오프는 다음 주다'),
    ],
    edges: [
      { id: 'e1', source: 'f-rel', target: 'orion-qa', relation: 'about' },
      { id: 'e2', source: 'f-alpha', target: 'alpha', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);
  const hits = findRecallCandidatesForQuery(cands, '오리온QA 배포일');
  assert.ok(hits.some((c) => c.id === 'ontology:orion-qa'));
  assert.ok(hits.some((c) => c.id === 'ontology:f-rel'));
  assert.equal(hits.some((c) => c.id === 'ontology:alpha'), false);
});

test('O3-19: multi-turn Korean pronoun disambiguation resolves 그 서버 / 거기 from recentQueries without cross-turn bleed', () => {
  const g = {
    nodes: [
      makeNode('company-server', '회사 서버', { aliases: ['회사서버'] }),
      makeFact('f-gpu', 'company-server', 'GPU는 RTX 4090이다'),
      makeFact('f-bak', 'company-server', '백업은 매일 새벽 3시다'),
      makeNode('orion-qa', '오리온-QA'),
      makeFact('f-orion', 'orion-qa', '배포일은 금요일이다'),
    ],
    edges: [
      { id: 'e1', source: 'f-gpu', target: 'company-server', relation: 'about' },
      { id: 'e2', source: 'f-bak', target: 'company-server', relation: 'about' },
      { id: 'e3', source: 'f-orion', target: 'orion-qa', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);
  const turn2 = findRecallCandidatesForQuery(cands, '그 서버 GPU 뭐야?', { recentQueries: ['회사서버 사양 알려줘'] });
  assert.ok(turn2.some((c) => c.id === 'ontology:company-server'));
  assert.ok(turn2.some((c) => c.id === 'ontology:f-gpu'));
  assert.equal(turn2.some((c) => c.id === 'ontology:orion-qa'), false);

  const turn3 = findRecallCandidatesForQuery(cands, '거기 백업 시간이 언제야?', { recentQueries: ['회사서버 사양 알려줘', '그 서버 GPU 뭐야?'] });
  assert.ok(turn3.some((c) => c.id === 'ontology:f-bak'));

  // Explicit new subject in turn 4 does NOT get polluted by earlier recentQueries
  const turn4 = findRecallCandidatesForQuery(cands, '오리온QA 배포일 알려줘', { recentQueries: ['회사서버 사양 알려줘'] });
  assert.ok(turn4.some((c) => c.id === 'ontology:orion-qa'));
  assert.ok(turn4.some((c) => c.id === 'ontology:f-orion'));
  assert.equal(turn4.some((c) => c.id === 'ontology:company-server'), false);
});

test('O3-20: empty, stopword-only, or unmatched queries return [] cleanly with zero false positives', () => {
  const g = {
    nodes: [makeNode('company-server', '회사 서버'), makeFact('f-gpu', 'company-server', 'GPU는 RTX 4090이다')],
    edges: [{ id: 'e1', source: 'f-gpu', target: 'company-server', relation: 'about' }],
  };
  const cands = candidatesFromOntologyGraph(g);
  assert.deepEqual(findRecallCandidatesForQuery(cands, ''), []);
  assert.deepEqual(findRecallCandidatesForQuery(cands, '   '), []);
  assert.deepEqual(findRecallCandidatesForQuery(cands, '지금 뭐야 알려줘'), []);
  assert.deepEqual(findRecallCandidatesForQuery(cands, '화성 탐사선 일정'), []);
});

// ---- Group E: Prezi Visual Brief Synergy & End-to-End Schema + Renderer Validation (Cases 21-25) ----

function makeRichBriefGraph() {
  return {
    schemaVersion: 3,
    windowLog: true,
    mapV2: true,
    nodes: [
      makeNode('company-server', '회사 서버'),
      makeNode('company-server-dup', '회사서버'),
      makeNode('orion-qa', '오리온-QA'),
      makeNode('secret-subj', '기밀 금고', { prohibited: true }),
      makeFact('f-gpu', 'company-server', 'GPU는 RTX 4090 2장이다', { humanDecision: true, decisionOwner: 'person' }),
      makeFact('f-bak-1', 'company-server', '백업은 새벽 3시다'),
      makeFact('f-bak-2', 'company-server', '백업은 일요일 자정이다'),
      makeFact('f-cancel', 'company-server', '금요일 야간 점검 일정', { timeSlice: 'present', status: 'cancelled' }),
      makeFact('f-ret', 'company-server', '철회된 임시 테스트 계획', { timeSlice: 'present', status: 'retracted' }),
      makeFact('f-dup-ssh', 'company-server-dup', 'SSH 포트는 2222번이다'),
      makeFact('f-orion-rel', 'orion-qa', '배포는 매주 목요일 오후 3시다', { humanDecision: true, decisionOwner: 'person' }),
      makeFact('f-secret', 'company-server', 'SECRET_BRIEF_TOKEN', { status: 'prohibited' }),
    ],
    edges: [
      { id: 'e-con', source: 'f-bak-2', target: 'f-bak-1', relation: 'contradicts', kind: 'contradicts' },
      { id: 'e-a1', source: 'f-gpu', target: 'company-server', relation: 'about', kind: 'fact' },
      { id: 'e-a2', source: 'f-bak-1', target: 'company-server', relation: 'about', kind: 'fact' },
      { id: 'e-a3', source: 'f-bak-2', target: 'company-server', relation: 'about', kind: 'fact' },
      { id: 'e-a4', source: 'f-cancel', target: 'company-server', relation: 'about', kind: 'fact' },
      { id: 'e-a5', source: 'f-ret', target: 'company-server', relation: 'about', kind: 'fact' },
      { id: 'e-a6', source: 'f-dup-ssh', target: 'company-server-dup', relation: 'about', kind: 'fact' },
      { id: 'e-a7', source: 'f-orion-rel', target: 'orion-qa', relation: 'about', kind: 'fact' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [
      { changeId: 'chg-o3-1', kind: 'person_record', at: '2026-12-01T09:00:00Z', about: '회사 서버 GPU 확정', added: [{ collection: 'nodes', key: 'f-gpu', record: {} }] },
      { changeId: 'chg-o3-2', kind: 'fact_note', at: '2026-12-02T10:00:00Z', about: '오리온-QA 목요일 배포', added: [{ collection: 'nodes', key: 'f-orion-rel', record: {} }] },
    ],
  };
}

test('O3-21: buildSubjectVisualBrief emits Prezi entity (zoomHint 0.72) and card levels with valid tour breadcrumbs', () => {
  const brief = MapV2.buildSubjectVisualBrief(makeRichBriefGraph(), 'company-server');
  assert.ok(brief);
  const overviewStep = brief.steps.find((s) => s.id === 'step-overview');
  const activeStep = brief.steps.find((s) => s.id === 'step-active');
  const timelineStep = brief.steps.find((s) => s.id === 'step-timeline');
  assert.equal(overviewStep.level, 'entity');
  assert.equal(overviewStep.zoomHint, 0.72);
  assert.equal(activeStep.level, 'card');
  assert.equal(timelineStep.level, 'card');

  const spotlight = brief.blocks.find((b) => b.id === 'spotlight-ontology');
  assert.equal(spotlight.targets[0].level, 'entity');
  assert.equal(spotlight.targets[0].zoomHint, 0.72);

  const stops = BriefRenderer.collectBriefCanvasTourStops(brief);
  assert.ok(stops.some((st) => st.level === 'entity' && st.zoomHint === 0.72 && st.breadcrumb.includes('전체 보기')));
});

test('O3-22: buildSubjectVisualBrief surfaces both conflict health and near-duplicate merge hint without prohibited leaks', () => {
  const brief = MapV2.buildSubjectVisualBrief(makeRichBriefGraph(), 'company-server');
  const conflicts = brief.blocks.find((b) => b.id === 'callout-conflicts');
  const dupHint = brief.blocks.find((b) => b.id === 'callout-duplicates');
  const metrics = brief.blocks.find((b) => b.id === 'metrics-memory');
  assert.ok(conflicts, 'conflict callout surfaced');
  assert.ok(dupHint, 'near-duplicate merge hint callout surfaced');
  assert.ok(dupHint.body.includes('회사서버'));
  assert.ok(metrics.items.some((m) => m.label === '비슷한 주제' && m.value === '1'));
  assert.equal(JSON.stringify(brief).includes('SECRET_BRIEF_TOKEN'), false);
  assert.equal(JSON.stringify(brief).includes('기밀 금고'), false);
});

test('O3-23: buildSubjectVisualBrief separates active present facts from cancelled/retracted past items', () => {
  const brief = MapV2.buildSubjectVisualBrief(makeRichBriefGraph(), 'company-server');
  const activeList = brief.blocks.find((b) => b.id === 'checklist-active');
  const cancelledCallout = brief.blocks.find((b) => b.id === 'callout-cancelled');
  const timeline = brief.blocks.find((b) => b.id === 'timeline-history');
  assert.ok(activeList);
  assert.equal(activeList.items.some((it) => it.label.includes('야간 점검')), false, 'cancelled item must not appear as active truth');
  assert.equal(activeList.items.some((it) => it.label.includes('철회된')), false, 'retracted item must not appear as active truth');
  assert.ok(cancelledCallout, 'cancelled/retracted items surfaced in separated callout');
  assert.ok(cancelledCallout.bullets.some((b) => b.includes('야간 점검')));
  assert.ok(cancelledCallout.bullets.some((b) => b.includes('철회된')));
  const tlCancelled = timeline.items.filter((it) => it.title.includes('야간 점검') || it.title.includes('철회된'));
  assert.equal(tlCancelled.length, 2);
  for (const item of tlCancelled) {
    assert.equal(item.status, 'done');
    assert.equal(item.badge, '취소됨');
  }
});

test('O3-24: buildOverviewVisualBrief emits desk (0.45) -> entity (0.72) Prezi hierarchy, interactive flow, and conflict/duplicate health', () => {
  const brief = MapV2.buildOverviewVisualBrief(makeRichBriefGraph(), { nowMs: Date.parse('2026-12-03T00:00:00Z') });
  assert.ok(brief);
  assert.equal(brief.steps[0].level, 'desk');
  assert.equal(brief.steps[0].zoomHint, 0.45);
  assert.equal(brief.steps[1].level, 'entity');
  assert.equal(brief.steps[1].zoomHint, 0.72);
  assert.ok(Array.isArray(brief.steps[1].spotlight) && brief.steps[1].spotlight.length >= 2);
  assert.ok(brief.steps[1].spotlight.every((t) => t.level === 'entity' && t.zoomHint === 0.72));

  const flow = brief.blocks.find((b) => b.id === 'flow-relations' && b.type === 'flow');
  assert.ok(flow, 'overview emits interactive flow block when >= 2 subjects exist even without explicit concept edges');
  assert.ok(flow.edges.some((e) => e.style === 'dashed' && e.label === '비슷한 주제'), 'near-duplicate pair visualized with dashed edge');

  const metrics = brief.blocks.find((b) => b.id === 'metrics-overview');
  assert.ok(metrics.items.some((m) => m.label === '충돌 핫스팟' && Number(m.value) >= 1));
  assert.ok(metrics.items.some((m) => m.label === '비슷한 주제' && m.value === '1'));
  assert.ok(brief.blocks.some((b) => b.id === 'callout-duplicates'));
  assert.equal(JSON.stringify(brief).includes('SECRET_BRIEF_TOKEN'), false);
  assert.equal(JSON.stringify(brief).includes('기밀 금고'), false);
});

test('O3-25: both Subject & Overview briefs pass strict schema validation, clean HTML/Markdown rendering, zero artifacts, and 18-key contract', () => {
  const g = makeRichBriefGraph();
  const subjectBrief = MapV2.buildSubjectVisualBrief(g, 'company-server');
  const overviewBrief = MapV2.buildOverviewVisualBrief(g, { nowMs: Date.parse('2026-12-03T00:00:00Z') });

  for (const [name, raw] of [['subject', subjectBrief], ['overview', overviewBrief]]) {
    const validated = BriefSchema.validateVisualBrief(raw);
    assert.equal(validated.ok, true, `${name} brief schema errors: ${(validated.errors || []).join('; ')}`);
    assert.deepEqual(validated.warnings, [], `${name} brief must have 0 warnings`);
    assert.ok(validated.brief.steps.every((st) => st.title && st.caption && st.callout), `${name} steps must have non-empty title/caption/callout`);

    const md = BriefSchema.briefToMarkdown(validated.brief);
    const html = BriefRenderer.briefToStandaloneHtml(validated.brief);
    assert.ok(md.length > 80, `${name} markdown non-empty`);
    assert.ok(html.includes('<!DOCTYPE html>'), `${name} standalone html valid`);
    for (const out of [JSON.stringify(validated.brief), md, html]) {
      assert.equal(out.includes('[object Object]'), false, `${name} must contain zero [object Object]`);
      assert.equal(out.includes('SECRET_BRIEF_TOKEN'), false, `${name} must not leak prohibited fact`);
      assert.equal(out.includes('기밀 금고'), false, `${name} must not leak prohibited subject`);
      assert.doesNotMatch(out, /chg-o3-|[0-9a-f]{8}-[0-9a-f]{4}-/i, `${name} must contain zero raw internal IDs`);
    }
  }

  // Pinned O-16 contract: exact 18 keys on ONTOLOGY_WORLD_LOOP_COPY
  assert.equal(Object.keys(MapV2.ONTOLOGY_WORLD_LOOP_COPY).length, 18);
});

function reopenFixtureStore(store) {
  const { dbPath } = store;
  store.close();
  return openOntologyStore({ dbPath });
}

// A merge changes the parent used by every display projection. Do not move a
// child out of a prohibited subject, or absorb visible records into one.
test('O3: merging a hidden subject refuses both directions without exposing its facts after reopen', (t) => {
  const marker = '합성표본초록우산';
  const visible = 'company-server';
  const hidden = 'company-server-dup';
  const graph = makeMergedBaseGraph();
  graph.nodes.find(n => n.id === hidden).memoryPolicy = 'forbid';
  let store = openFixtureStore(t, graph);
  const checkHidden = graph => {
    const surfaces = [
      MapV2.buildOntologyWorldModel(graph).subjects,
      MapV2.buildResourceTimelineModel(graph).bands,
      MapV2.formatAllMemoriesMarkdown(graph),
      MapV2.buildSubjectVisualBrief(graph, visible),
    ];
    for (const surface of surfaces) assert.equal(JSON.stringify(surface).includes(marker), false);
  };
  try {
    store.recordPersonFact({ subjectId: visible, factText: '종이 확인' });
    const child = store.recordPersonFact({ subjectId: hidden, factText: marker, timeSlice: 'future', note: '표본메모' });
    assert.equal(child.status, 'recorded');
    store = reopenFixtureStore(store);
    const before = store.readGraph();
    assert.equal(before.nodes.find(n => n.id === child.factId).about, hidden);
    checkHidden(before);
    for (const [targetId, sourceId, role] of [[visible, hidden, 'source'], [hidden, visible, 'target']]) {
      assert.throws(() => store.mergeSubjects(targetId, sourceId), {
        code: 'ONTOLOGY_CHANGE_REFUSED', httpStatus: 404,
        message: `Unknown or non-mergeable ${role} subject`,
      });
      assert.deepEqual(store.readGraph(), before);
      store = reopenFixtureStore(store);
      assert.deepEqual(store.readGraph(), before);
      checkHidden(store.readGraph());
    }
    const fresh = store.recordPersonFact({ subjectId: visible, factText: '추가 표본 기록' });
    store = reopenFixtureStore(store);
    assert.equal(store.readGraph().nodes.find(n => n.id === fresh.factId).about, visible);
    checkHidden(store.readGraph());
  } finally { store.close(); }
});

test('O3: display memory policies and existing explicit prohibitions share the same merge refusal', (t) => {
  for (const rule of [{ memoryPolicy: 'prohibit' }, { memoryPolicy: 'never' }, { memoryPolicy: 'do_not_remember' }, { prohibited: true }, null]) {
    const graph = makeMergedBaseGraph();
    const source = graph.nodes[1];
    if (rule) Object.assign(source, rule);
    else graph.prohibitions = [source.id];
    assert.equal(MapV2.collectProhibitedRecords(graph).ids.has(source.id), true);
    const store = openFixtureStore(t, graph);
    const before = store.readGraph();
    assert.throws(() => store.mergeSubjects(graph.nodes[0].id, source.id), {
      code: 'ONTOLOGY_CHANGE_REFUSED', httpStatus: 404, message: 'Unknown or non-mergeable source subject',
    });
    assert.deepEqual(store.readGraph(), before);
  }
});

test('O3: ordinary merge, undo and a new record survive separate store reopens', (t) => {
  const targetId = 'company-server';
  const sourceId = 'company-server-dup';
  const marker = '합성표본초록우산';
  let store = openFixtureStore(t, makeMergedBaseGraph());
  try {
    const child = store.recordPersonFact({ subjectId: sourceId, factText: marker, timeSlice: 'future', note: '표본메모' });
    const before = store.readGraph();
    const merge = store.mergeSubjects(targetId, sourceId);
    assert.equal(merge.status, 'merged');
    store = reopenFixtureStore(store);
    const merged = store.readGraph();
    assert.equal(merged.nodes.find(n => n.id === child.factId).about, targetId);
    assert.ok(JSON.stringify(MapV2.buildResourceTimelineModel(merged).bands).includes(marker));
    assert.ok(MapV2.formatAllMemoriesMarkdown(merged).includes(marker));
    assert.ok(JSON.stringify(MapV2.buildSubjectVisualBrief(merged, targetId)).includes(marker));
    assert.equal(store.revertChange(merge.changeId).reverted, true);
    store = reopenFixtureStore(store);
    assert.deepEqual(store.readGraph().nodes, before.nodes);
    assert.deepEqual(store.readGraph().edges, before.edges);
    const fresh = store.recordPersonFact({ subjectId: targetId, factText: '추가 표본 기록' });
    assert.throws(() => store.revertChange(merge.changeId), {
      code: 'ONTOLOGY_CHANGE_REFUSED', httpStatus: 409, message: 'This change was already reverted',
    });
    store = reopenFixtureStore(store);
    assert.equal(store.readGraph().nodes.find(n => n.id === fresh.factId).about, targetId);
    assert.equal(store.integrity().ok, true);
  } finally { store.close(); }
});
