// Flag EGDESK_ONTOLOGY_MAP_V2 (default off): unit tests for buildOntologyWorldModel, screen tests for the Ontology
// debug view, bridge HTTP tests, and off-path byte-identity proof comparing fixed commit 2dbe92e7 against the candidate commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { dreamSlice } from '../helper/egdesk-membrain-dream-schema.mjs';
import { handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs';
import { inspectSqliteRuntime } from '../helper/egdesk-sqlite-runtime.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const SEED_PATH = path.join(APP_DIR, 'overlay/resources/ontology/graph.json');
const SEED = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));

const BASE_COMMIT = '2dbe92e7';
const CANDIDATE_COMMIT = process.env.EGDESK_ONTOLOGY_MAP_V2_COMMIT || 'b4c53fc6315e24779d5b2268b03599b3bccf5150';
const FIX_BASE_COMMIT = '665c8108db4681e6c4ae8da26f5212470f95e523';
const FIX_CANDIDATE_COMMIT = process.env.EGDESK_ONTOLOGY_MAP_V2_FIX_COMMIT || '0343a41c757b8497462a28e5c8aca7407b35dd99';

// ---- Build an authentic seed + DREAM world through OntologyStore.applyDream ----
function span(turn, quote, mood = 'statement') {
  const start = turn.text.indexOf(quote);
  assert.ok(start >= 0, `quote not found in turn: ${quote}`);
  return { turnId: turn.id, start, end: start + quote.length, quote, mood };
}

function buildDreamWorld(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-mapv2-world-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  store.importGraph(JSON.parse(JSON.stringify(SEED)));

  const apply = (conversationId, turns, freshIds, op) => {
    const graph = store.readGraph();
    const allowed = dreamSlice(graph, turns, null);
    return store.applyDream({ op, turns, freshIds, conversationId, profile: null, allowed, reportedScopes: [] });
  };

  // Room Alpha: company-server RAM fact + value_change, new world_subject with physical/virtual parts,
  // source_statement with independent stated/referenced times, goals/rules/open_question/hypothesis,
  // document_claim, term_sense, new_thing, question, hold.
  const t1 = {
    id: 'turn-a1',
    answerId: 'ans-a1',
    text: '맥북 RAM은 지금 32GB야. 오늘 맥북 RAM은 64GB로 올렸어.',
  };
  apply('conv-alpha', [t1], ['turn-a1'], {
    kind: 'fact',
    subjectId: 'company-server',
    snapshotId: 'company-server@present',
    occurrenceId: 'present.server.computer.macbook.ram',
    timeSlice: 'present',
    attribute: '용량',
    value: '32GB',
    time: '지금',
    evidence: [span(t1, '맥북 RAM은 지금 32GB야.', 'statement')],
  });
  const afterFirstFact = store.readGraph();
  const ram32 = afterFirstFact.nodes.find((n) => n.type === 'fact' && n.value === '32GB');
  assert.ok(ram32);
  apply('conv-alpha', [t1], ['turn-a1'], {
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
    id: 'turn-a2',
    answerId: 'ans-a2',
    text: '시험 지그는 전원 모듈과 온도 센서로 구성되어 있어. 전원 모듈은 어제 교체를 끝냈어. 시험 지그는 제어 펌웨어가 돌아가. 시험 지그는 내일 부하 시험을 돌릴 예정이야.',
  };
  apply('conv-alpha', [t2], ['turn-a2'], {
    kind: 'world_observation',
    topic: '시험 지그',
    statement: '시험 지그는 전원 모듈과 온도 센서로 구성되어 있어.',
    timeSlice: 'present',
    temporalBasis: 'ongoing',
    layer: 'physical',
    parts: ['전원 모듈', '온도 센서'],
    evidence: [span(t2, '시험 지그는 전원 모듈과 온도 센서로 구성되어 있어.', 'statement')],
  });
  apply('conv-alpha', [t2], ['turn-a2'], {
    kind: 'world_observation',
    topic: '전원 모듈',
    ownerTopic: '시험 지그',
    statement: '전원 모듈은 어제 교체를 끝냈어.',
    timeSlice: 'past',
    temporalBasis: 'completed',
    layer: 'physical',
    evidence: [
      span(t2, '시험 지그는 전원 모듈과 온도 센서로 구성되어 있어.', 'statement'),
      span(t2, '전원 모듈은 어제 교체를 끝냈어.', 'statement'),
    ],
  });
  apply('conv-alpha', [t2], ['turn-a2'], {
    kind: 'world_observation',
    topic: '시험 지그',
    statement: '시험 지그는 제어 펌웨어가 돌아가.',
    timeSlice: 'present',
    temporalBasis: 'ongoing',
    layer: 'virtual',
    parts: ['제어 펌웨어'],
    evidence: [span(t2, '시험 지그는 제어 펌웨어가 돌아가.', 'statement')],
  });
  apply('conv-alpha', [t2], ['turn-a2'], {
    kind: 'world_observation',
    topic: '시험 지그',
    statement: '시험 지그는 내일 부하 시험을 돌릴 예정이야.',
    timeSlice: 'future',
    temporalBasis: 'intended',
    layer: 'virtual',
    evidence: [span(t2, '시험 지그는 내일 부하 시험을 돌릴 예정이야.', 'statement')],
  });

  const t3 = {
    id: 'turn-a3',
    answerId: 'ans-a3',
    text: '어제 회의에서 김 과장이 시험 지그는 내일 오전까지 납품한다고 했어. 시험 지그 안정화를 달성하고 싶어. 배포 전에 반드시 전원 모듈 온도를 확인한다. 온도 센서가 왜 드리프트하는지 알고 싶어. 전원 노이즈가 센서 드리프트 원인일 수도 있어.',
  };
  apply('conv-alpha', [t3], ['turn-a3'], {
    kind: 'source_statement',
    topic: '시험 지그',
    source: '김 과장',
    statement: '시험 지그는 내일 오전까지 납품한다고 했어.',
    mode: 'reported',
    layer: 'virtual',
    claimBasis: 'explicit_attribution',
    statedTimeSlice: 'past',
    referencedTimeSlice: 'future',
    referencedTimeQuote: '내일',
    evidence: [span(t3, '어제 회의에서 김 과장이 시험 지그는 내일 오전까지 납품한다고 했어.', 'statement')],
  });
  apply('conv-alpha', [t3], ['turn-a3'], {
    kind: 'goal',
    topic: '시험 지그',
    statement: '시험 지그 안정화를 달성하고 싶어.',
    layer: 'virtual',
    timeSlice: 'future',
    evidence: [span(t3, '시험 지그 안정화를 달성하고 싶어.', 'statement')],
  });
  apply('conv-alpha', [t3], ['turn-a3'], {
    kind: 'working_rule',
    topic: '시험 지그',
    statement: '배포 전에 반드시 전원 모듈 온도를 확인한다.',
    layer: 'virtual',
    timeSlice: 'future',
    evidence: [
      span(t3, '시험 지그 안정화를 달성하고 싶어.', 'statement'),
      span(t3, '배포 전에 반드시 전원 모듈 온도를 확인한다.', 'statement'),
    ],
  });
  apply('conv-alpha', [t3], ['turn-a3'], {
    kind: 'open_question',
    topic: '시험 지그',
    statement: '온도 센서가 왜 드리프트하는지 알고 싶어.',
    layer: 'virtual',
    timeSlice: 'possible',
    evidence: [
      span(t3, '시험 지그 안정화를 달성하고 싶어.', 'statement'),
      span(t3, '온도 센서가 왜 드리프트하는지 알고 싶어.', 'question'),
    ],
  });
  apply('conv-alpha', [t3], ['turn-a3'], {
    kind: 'hypothesis',
    topic: '시험 지그',
    statement: '전원 노이즈가 센서 드리프트 원인일 수도 있어.',
    layer: 'virtual',
    timeSlice: 'possible',
    evidence: [
      span(t3, '시험 지그 안정화를 달성하고 싶어.', 'statement'),
      span(t3, '전원 노이즈가 센서 드리프트 원인일 수도 있어.', 'hypothesis'),
    ],
  });

  const t4 = {
    id: 'turn-a4',
    answerId: 'ans-a4',
    text: '품질 기준서 3절에는 최대 허용 온도는 85도라고 적혀 있어. 시험 지그 범위에서 컷오프는 자동 차단 기준을 뜻해. 백업 NAS도 새로 들여왔어.',
  };
  apply('conv-alpha', [t4], ['turn-a4'], {
    kind: 'document_claim',
    carrier: '품질 기준서',
    locator: '3절',
    concept: '최대 허용 온도',
    claim: '최대 허용 온도는 85도',
    evidence: [span(t4, '품질 기준서 3절에는 최대 허용 온도는 85도라고 적혀 있어.', 'statement')],
  });
  apply('conv-alpha', [t4], ['turn-a4'], {
    kind: 'term_sense',
    term: '컷오프',
    boundary: '시험 지그',
    definition: '자동 차단 기준',
    evidence: [span(t4, '시험 지그 범위에서 컷오프는 자동 차단 기준을 뜻해.', 'statement')],
  });
  apply('conv-alpha', [t4], ['turn-a4'], {
    kind: 'new_thing',
    label: '백업 NAS',
    evidence: [span(t4, '백업 NAS도 새로 들여왔어.', 'statement')],
  });
  apply('conv-alpha', [t4], ['turn-a4'], {
    kind: 'question',
    about: '백업 NAS',
    reason: '백업 NAS의 저장 용량이 몇 TB인가요?',
    evidence: [span(t4, '백업 NAS도 새로 들여왔어.', 'statement')],
  });
  apply('conv-alpha', [t4], ['turn-a4'], {
    kind: 'hold',
    about: '온도 센서',
    reason: '교정 주기 미확인으로 보류',
    evidence: [span(t4, '시험 지그 범위에서 컷오프는 자동 차단 기준을 뜻해.', 'statement')],
  });

  // Room Beta: separate world subject + source_statement + question + several audit entries (to push total log > 20)
  const tb1 = {
    id: 'turn-b1',
    answerId: 'ans-b1',
    text: '고객사 게이트웨이는 현재 리눅스 커널 6.8에서 동작 중이야. 박 대리가 고객사 게이트웨이 CPU 부하가 현재 높다고 말했어.',
  };
  apply('conv-beta', [tb1], ['turn-b1'], {
    kind: 'world_observation',
    topic: '고객사 게이트웨이',
    statement: '고객사 게이트웨이는 현재 리눅스 커널 6.8에서 동작 중이야.',
    timeSlice: 'present',
    temporalBasis: 'ongoing',
    layer: 'virtual',
    evidence: [span(tb1, '고객사 게이트웨이는 현재 리눅스 커널 6.8에서 동작 중이야.', 'statement')],
  });
  apply('conv-beta', [tb1], ['turn-b1'], {
    kind: 'source_statement',
    topic: '고객사 게이트웨이',
    source: '박 대리',
    statement: '고객사 게이트웨이 CPU 부하가 현재 높다고 말했어.',
    mode: 'reported',
    layer: 'physical',
    claimBasis: 'explicit_attribution',
    statedTimeSlice: 'past',
    referencedTimeSlice: 'present',
    referencedTimeQuote: '현재',
    evidence: [span(tb1, '박 대리가 고객사 게이트웨이 CPU 부하가 현재 높다고 말했어.', 'statement')],
  });
  apply('conv-beta', [tb1], ['turn-b1'], {
    kind: 'question',
    about: '고객사 게이트웨이',
    reason: '고객사 게이트웨이의 이중화 구성 여부를 알려주세요.',
    evidence: [span(tb1, '고객사 게이트웨이는 현재 리눅스 커널 6.8에서 동작 중이야.', 'statement')],
  });

  // Add audit entries so total membrainLog count is well above the legacy 8-row cap
  for (let i = 0; i < 6; i += 1) {
    store.dreamAudit('empty', { conversationId: i % 2 === 0 ? 'conv-alpha' : 'conv-beta', turnIds: [`audit-t${i}`] }, 'no_change');
  }

  return store.readGraph();
}

// ---- A. View model builder unit tests ----
test('buildOntologyWorldModel: exposes all subjects, past/present/future columns, physical/virtual parts, facts, source statements, thoughts, claims, questions/holds, and exact log count', (t) => {
  const graph = buildDreamWorld(t);
  const vm = MapV2.buildOntologyWorldModel(graph);

  // Exact counts (never truncated to 8 or 9)
  assert.equal(vm.counts.concepts, graph.nodes.length);
  assert.equal(vm.counts.totalLogs, graph.membrainLog.length);
  assert.equal(vm.counts.filteredLogs, graph.membrainLog.length);
  assert.ok(vm.counts.totalLogs >= 20, `expected >= 20 logs, got ${vm.counts.totalLogs}`);
  assert.equal(vm.logs.length, graph.membrainLog.length);

  // All subjects visible (seed snapshot subject + DREAM world subjects + DREAM new_thing concept)
  const subjectLabels = vm.subjects.map((s) => s.label);
  for (const expected of ['회사 서버', '시험 지그', '고객사 게이트웨이', '백업 NAS']) {
    assert.ok(subjectLabels.includes(expected), `missing subject ${expected} in ${subjectLabels.join(', ')}`);
  }

  // Snapshot subject: company-server has present & future snapshots, physical & virtual parts, and RAM facts (both 32GB superseded and 64GB active)
  const server = vm.subjects.find((s) => s.id === 'company-server');
  assert.ok(server);
  assert.equal(server.timeColumns.present.snapshots.length, 1);
  assert.equal(server.timeColumns.future.snapshots.length, 1);
  assert.ok(server.parts.physical.some((p) => p.label === 'MacBook'));
  assert.ok(server.parts.physical.some((p) => p.label === 'RAM'));
  assert.ok(server.parts.virtual.some((p) => p.label === 'macOS'));
  assert.ok(server.parts.virtual.some((p) => p.label === 'Windows OS'));
  const serverFacts = server.timeColumns.present.facts;
  const f32 = serverFacts.find((f) => f.value === '32GB');
  const f64 = serverFacts.find((f) => f.value === '64GB');
  assert.ok(f32 && f64);
  assert.equal(f32.supersededBy, f64.id);
  assert.equal(f64.time, '오늘');
  assert.equal(f64.occurrenceLabel, 'RAM');

  // DREAM world_subject: 시험 지그 has past/present/future facts AND physical/virtual world_parts
  const jig = vm.subjects.find((s) => s.label === '시험 지그');
  assert.ok(jig);
  assert.ok(jig.timeColumns.past.facts.some((f) => f.value.includes('어제 교체를 끝냈어')));
  assert.ok(jig.timeColumns.present.facts.some((f) => f.value.includes('전원 모듈과 온도 센서')));
  assert.ok(jig.timeColumns.future.facts.some((f) => f.value.includes('내일 부하 시험')));
  assert.ok(jig.parts.physical.some((p) => p.label === '전원 모듈'));
  assert.ok(jig.parts.physical.some((p) => p.label === '온도 센서'));
  assert.ok(jig.parts.virtual.some((p) => p.label === '제어 펌웨어'));

  // Source statements: who, statedTimeSlice, referencedTimeSlice
  assert.equal(vm.sourceStatements.length, 2);
  const kim = vm.sourceStatements.find((s) => s.source === '김 과장');
  assert.ok(kim);
  assert.equal(kim.statedTimeSlice, 'past');
  assert.equal(kim.referencedTimeSlice, 'future');
  assert.equal(kim.statedTimeLabel, '과거');
  assert.equal(kim.referencedTimeLabel, '미래');
  const park = vm.sourceStatements.find((s) => s.source === '박 대리');
  assert.ok(park);
  assert.equal(park.statedTimeSlice, 'past');
  assert.equal(park.referencedTimeSlice, 'present');

  // Thoughts: goal, working_rule, open_question, hypothesis
  const thoughtKinds = new Set(vm.thoughts.map((x) => x.kind));
  for (const kind of ['goal', 'working_rule', 'open_question', 'hypothesis']) {
    assert.ok(thoughtKinds.has(kind), `missing thought kind ${kind}`);
  }
  assert.equal(vm.thoughts.find((x) => x.kind === 'goal').timeSlice, 'future');
  assert.equal(vm.thoughts.find((x) => x.kind === 'hypothesis').timeSlice, 'possible');

  // Claims & term senses
  assert.equal(vm.claims.length, 2);
  assert.ok(vm.claims.some((c) => c.kind === 'document_claim' && c.text.includes('85도')));
  assert.ok(vm.claims.some((c) => c.kind === 'ConceptSense' && c.title === '컷오프'));

  // Saved questions & holds
  assert.equal(vm.questionsAndHolds.filter((x) => x.kind === 'question').length, 2);
  assert.equal(vm.questionsAndHolds.filter((x) => x.kind === 'hold').length, 1);

  // Evidence lookup on DREAM items & seed items
  const kimEv = vm.itemsByKey.get(kim.itemKey).evidence;
  assert.equal(kimEv.conversationId, 'conv-alpha');
  assert.deepEqual(kimEv.turnIds, ['turn-a3']);
  assert.equal(kimEv.answerId, 'ans-a3');
  assert.ok(kimEv.quotes.some((q) => q.quote.includes('김 과장이')));
  assert.equal(kimEv.logEntries.length, 1);
  assert.equal(kimEv.logEntries[0].kind, 'dream_source_statement');

  const presentSnap = server.timeColumns.present.snapshots[0];
  const presentEv = vm.itemsByKey.get(presentSnap.itemKey).evidence;
  assert.equal(presentEv.isSeed, false);
  assert.ok(presentEv.logEntries.some((e) => e.kind === 'dream_value_change'));

  const futureSnap = server.timeColumns.future.snapshots[0];
  const futureEv = vm.itemsByKey.get(futureSnap.itemKey).evidence;
  assert.equal(futureEv.isSeed, true);
  assert.match(futureEv.path, /company-server\.future\.md/);
});

test('buildOntologyWorldModel: filters subjects, facts, source statements, thoughts, questions/holds and logs by roomId', (t) => {
  const graph = buildDreamWorld(t);
  const full = MapV2.buildOntologyWorldModel(graph);
  const alpha = MapV2.buildOntologyWorldModel(graph, { roomId: 'conv-alpha' });
  const beta = MapV2.buildOntologyWorldModel(graph, { roomId: 'conv-beta' });

  assert.deepEqual(full.rooms.map((r) => r.id).sort(), ['conv-alpha', 'conv-beta']);
  assert.equal(alpha.counts.totalLogs, full.counts.totalLogs);
  assert.equal(beta.counts.totalLogs, full.counts.totalLogs);
  assert.equal(alpha.counts.filteredLogs + beta.counts.filteredLogs, full.counts.totalLogs);

  assert.ok(alpha.subjects.some((s) => s.label === '시험 지그'));
  assert.ok(alpha.subjects.some((s) => s.label === '회사 서버'));
  assert.equal(alpha.subjects.some((s) => s.label === '고객사 게이트웨이'), false);
  assert.equal(alpha.sourceStatements.length, 1);
  assert.equal(alpha.sourceStatements[0].source, '김 과장');

  assert.deepEqual(beta.subjects.map((s) => s.label), ['고객사 게이트웨이']);
  assert.equal(beta.sourceStatements.length, 1);
  assert.equal(beta.sourceStatements[0].source, '박 대리');
  assert.equal(beta.thoughts.length, 0);
  assert.equal(beta.questionsAndHolds.length, 1);
  assert.match(beta.questionsAndHolds[0].reason, /이중화/);
});

const devicePlanAt = '2025-04-01T00:00:00.000Z';
const deviceObservedAt = '2025-04-01T00:00:00.001Z';

async function publicDeviceFrames(observedAt, revise = () => ({}), arrangeObservation = () => {}) {
  const { capabilityWorkspace, planCapabilityChange, planCapabilitySnapshot, projectWikiReaderGraph } =
    await import('../helper/egdesk-ontology-capabilities.mjs');
  const graph = { schemaVersion: 1, wikiWorkspaces: [capabilityWorkspace()],
    nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] };
  const add = step => {
    assert.deepEqual(step.changes, []);
    for (const { collection, record } of step.added) graph[collection].push(record);
    return step.id;
  };
  for (const timeSlice of observedAt > devicePlanAt ? ['future', 'present'] : ['present', 'future']) {
    const planned = timeSlice === 'future';
    const proof = (feature, target, layer) => add(planCapabilityChange(graph, {
      provider: 'apple', feature, target, layer, environment: 'device', aspect: 'presence',
      version: '14.2', state: 'yes', timeSlice, kind: planned ? 'plan' : 'observation',
      source: planned ? 'roadmap' : 'device', at: planned ? devicePlanAt : observedAt, sourceHash: 'a'.repeat(64),
      ...revise(target, planned),
    }));
    const shared = proof('operating-system', 'macos', 'virtual');
    const parts = ['a', 'b'].flatMap((suffix, index) => [
      { key: 'host-' + suffix, evidenceId: proof('computer', 'mac15-' + (4 + index), 'physical') },
      { key: 'os-' + suffix, parentKey: 'host-' + suffix, evidenceId: shared },
    ]);
    const kinds = planned ? ['runs_on'] : ['runs_on', 'implemented_by'];
    const relations = kinds.map(relation => ({ sourceRole: 'os-b', relation, targetRole: 'host-b' }));
    if (!planned) arrangeObservation(parts, relations);
    add(planCapabilitySnapshot(graph, { subject: 'local-workspace', concept: 'development-workspace',
      layer: 'virtual', timeSlice, parts, relations }));
  }

  return projectWikiReaderGraph(graph);
}

const deviceRoles = ['host-a', 'os-a', 'host-b', 'os-b'];

// Each planned role's published result. A part without one is undefined.
function planStatuses(graph, frame) {
  const { rootRef } = graph.snapshots.find(s => s.status === 'planned');
  return deviceRoles.map(role => frame.byKey.get('part:' + rootRef + '.' + role)?.proof.planStatus);
}
const hasPlanStatus = frame => frame.parts.some(p => Object.hasOwn(p.proof, 'planStatus'));

function assertDevicePairs(graph, reader, roles) {
  const [now, plan] = reader.timeline;
  const planned = graph.snapshots.find(s => s.status === 'planned');
  const observed = graph.snapshots.find(s => s.status === 'observed');
  const marked = graph.readerEvidence.filter(row => Object.hasOwn(row, 'planMatch'));
  assert.ok(marked.every(row => row.planMatch === true && row.snapshotId === planned.snapshotId));
  assert.deepEqual(marked.map(row => row.refId).sort(), roles.map(role => planned.rootRef + '.' + role).sort());
  assert.ok(!Object.hasOwn(now, 'planPairs') && !hasPlanStatus(now));
  for (const part of plan.parts) {
    const role = part.itemKey.slice(('part:' + planned.rootRef + '.').length);
    assert.equal(part.proof.planStatus, roles.includes(role) ? 'matched' : 'unobserved', role);
  }
  if (!roles.length) {
    assert.ok(!Object.hasOwn(plan, 'planPairs'));
    return;
  }
  const key = (frame, snapshot, role) => {
    const part = frame.byKey.get('part:' + snapshot.rootRef + '.' + role);
    assert.ok(frame.parts.includes(part));
    return part.itemKey;
  };
  const expected = roles.map(role => ({
    planned: key(plan, planned, role), observed: key(now, observed, role),
  }));
  const byPlan = (a, b) => a.planned.localeCompare(b.planned);
  assert.ok(Array.isArray(plan.planPairs));
  assert.deepEqual(plan.planPairs.toSorted(byPlan), expected.sort(byPlan));
}

test('MapV2 public reader keeps explicit OS relations on device B in observations and plans', async () => {
  const visible = await publicDeviceFrames(devicePlanAt);
  const reader = MapV2.buildOntologyWorldLoopModel(visible).focusedTopic.reader;
  const T = MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader;
  assert.deepEqual(reader.timeline.map(f => f.status), [T.observed, T.plan]);
  for (const frame of reader.timeline) {
    assert.ok(!Object.hasOwn(frame, 'planComparison'), 'the observation must be strictly later');
    assert.ok(!Object.hasOwn(frame, 'planPairs'));
    const snapshot = visible.snapshots.find(s => s.timeSlice === frame.slice);
    assert.equal(frame.key, 'snapshot:' + snapshot.snapshotId);
    assert.equal(reader.columns.find(c => c.slice === frame.slice).frames[0], frame);
    const part = role => frame.byKey.get('part:' + snapshot.occurrences.find(o => o.role === role).refId);
    const a = part('os-a'), b = part('os-b'), host = part('host-b');
    assert.equal(a.conceptId, b.conceptId);
    assert.equal(a.label, b.label);
    assert.equal(a.parentKey, part('host-a').itemKey);
    assert.equal(b.parentKey, host.itemKey);
    assert.deepEqual(a.links, []);
    assert.deepEqual(host.links, []);
    assert.equal(frame.planned, frame.slice === 'future');
    assert.equal(b.proof.wasPlan, frame.planned);
    assert.equal(b.proof.verified, !frame.planned);
    // The same destination can have two distinct reasons. Neither the nested
    // snapshot copy nor the time links should add another choice.
    const kinds = frame.planned ? ['runs_on'] : ['implemented_by', 'runs_on'];
    assert.deepEqual(b.links, kinds.map(kind => ({ kind, key: host.itemKey, label: host.label })));
    for (const link of b.links) assert.equal(reader.byKey.get(frame.key).byKey.get(link.key), host);
  }
});

test('MapV2 names planned computers and operating systems without claiming an observation', async () => {
  const graph = await publicDeviceFrames(devicePlanAt);
  const before = structuredClone(graph);
  const T = MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader;
  const [now, plan] = MapV2.buildOntologyWorldLoopModel(graph).focusedTopic.reader.timeline;
  assert.equal(plan.status, T.plan);
  assert.ok(!Object.hasOwn(plan, 'planComparison'));
  assert.deepEqual(plan.parts.map(p => p.proof.name), ['컴퓨터', '운영체제', '컴퓨터', '운영체제']);
  for (const { label, proof } of plan.parts) {
    assert.equal(label, proof.name);
    assert.deepEqual([proof.wasPlan, proof.verified, proof.role, proof.confirmed, proof.category, proof.concept],
      [true, false, '', '', '', '']);
    assert.equal(proof.result, T.aspect.presence);
    assert.equal(proof.note, T.plan);
    assert.equal(proof.source, [T.proofSource.roadmap, T.scope.device, T.plannedProof + ' ' + proof.clock].join(' · '));
    assert.ok(!Object.hasOwn(proof, 'observationKey'));
  }
  assert.deepEqual(now.parts.map(p => p.proof.name), [T.machine('Mac15,4'), T.os('14.2'), T.machine('Mac15,5'), T.os('14.2')]);
  assert.deepEqual(now.parts.map(p => p.proof.role), ['host', 'os', 'host', 'os']);
  assert.ok(now.parts.every(p => p.proof.verified && p.proof.confirmed && p.proof.category));
  assert.deepEqual(graph, before);
});

test('MapV2 limits plan concept names to public active device plans with valid targets and layers', async () => {
  const original = await publicDeviceFrames(devicePlanAt);
  const T = MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader;
  const check = (role, edit) => {
    const graph = structuredClone(original);
    const plan = graph.snapshots.find(s => s.status === 'planned');
    const ref = plan.rootRef + '.' + role;
    const row = graph.readerEvidence.find(r => r.refId === ref);
    const occ = graph.occurrences.find(o => o.refId === ref);
    edit(row, occ, plan, graph);
    const topic = MapV2.buildOntologyWorldModel(graph).subjects.find(s => s.id === plan.subjectId);
    const snapshot = topic.snapshots.find(s => s.snapshotId === plan.snapshotId);
    const part = snapshot.parts.all.find(p => p.refId === ref);
    assert.equal(part.label, occ.label);
    assert.equal(part.readerProof.name, graph.readerOnly ? T.checkName(T.scope[row.environment], T.aspect[row.aspect]) : '', String(edit));
  };
  for (const patch of [{ source: 'device' }, { provider: 'other' }, { aspect: 'execution' }, { state: 'unknown' },
    { environment: 'session' }, { timeSlice: 'past' }, { stale: true }, { feature: 'other' },
    { target: 'mac15-4-extra' }]) check('host-a', row => Object.assign(row, patch));
  check('host-a', (row, occ) => { occ.layer = 'virtual'; });
  check('os-a', (row, occ) => { occ.layer = 'physical'; });
  check('os-a', row => { row.target = 'other'; });
  check('os-a', row => { row.version = 'checkout'; });
  check('os-a', (row, occ) => { occ.hidden = true; });
  check('os-a', (row, occ, plan) => { plan.status = 'cancelled'; plan.timeSlice = 'past'; });
  check('os-a', (row, occ, plan, graph) => { graph.private = true; });
  check('os-a', (row, occ, plan, graph) => { graph.readerOnly = false; });
});

// The proof of one device part becomes the inspection of this checkout's Claude settings.
async function claudeSettingsGraph(patch = {}) {
  const graph = await publicDeviceFrames(devicePlanAt);
  const snapshot = graph.snapshots.find(s => s.timeSlice === 'present');
  const refId = snapshot.rootRef + '.os-b';
  const row = graph.readerEvidence.find(r => r.refId === refId);
  Object.assign(row, { provider: 'claude', feature: 'hooks', target: 'workspace-settings', version: 'checkout',
    source: 'inspection', aspect: 'declaration', environment: 'workspace' }, patch);
  const read = () => {
    const topic = MapV2.buildOntologyWorldModel(graph).subjects.find(s => s.id === snapshot.subjectId);
    return topic.snapshots.find(s => s.snapshotId === snapshot.snapshotId).parts.all;
  };
  return { graph, row, refId, read, part: () => read().find(p => p.refId === refId) };
}

test('MapV2 gives a proof row the Claude role only when the row is an inspection of the Claude settings', async () => {
  const T = MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader;
  // The bridge sends no role. The same name on a genuine row changes nothing.
  const genuine = (await claudeSettingsGraph()).part().readerProof;
  assert.deepEqual([genuine.role, genuine.verified, genuine.name, genuine.result],
    ['claude', true, T.hookSetting('Claude'), T.declared]);
  assert.deepEqual((await claudeSettingsGraph({ role: 'claude' })).part().readerProof, genuine);
  // A changed file is still a file that was inspected. It loses the role, not its reading.
  const stale = (await claudeSettingsGraph({ role: 'claude', stale: true })).part().readerProof;
  assert.deepEqual([stale.role, stale.stale, stale.verified], ['', true, false]);
  const others = Object.keys(T.proofSource).filter(source => source !== 'inspection');
  assert.ok(others.includes('manifest') && others.includes('runtime') && others.includes('roadmap'));
  for (const patch of [...others.map(source => ({ source })), { source: undefined }, { provider: 'codex' },
    { provider: 'antigravity' }, { provider: 'apple' }, { target: 'egdesk-dev-wiki' }, { target: 'codex-wiki-hooks', aspect: 'trust' },
    { aspect: 'activation' }, { feature: 'computer' }, { environment: 'session' }, { environment: 'simulation' }]) {
    const forged = await claudeSettingsGraph({ role: 'claude', ...patch });
    const before = structuredClone(forged.graph);
    assert.equal(forged.part().readerProof, null, JSON.stringify(patch));
    assert.equal(forged.read().filter(p => p.readerProof).length, 3, 'the other parts keep their proof');
    assert.deepEqual(forged.graph, before);
    // Without the forged name the row is read as what it is, and that is never Claude's settings.
    delete forged.row.role;
    assert.notEqual(forged.part().readerProof?.role, 'claude', JSON.stringify(patch));
  }
});

test('MapV2 reads nothing from a private proof row and nothing from a private statement in it', async () => {
  const marks = [{ hidden: true }, { private: true }, { secret: true }, { redacted: true }, { scope: 'agent' }, { ownerAgentId: 'one' },
    { agentProfileId: 'one' }, { provenance: { source: 'chat' } }, { workspace: 'one' }, { wikiWorkspace: 'one' },
    { workspaceId: 'one' }, { sourceHash: 'private-canary' }, { sourcePath: 'private-canary' }];
  for (const mark of marks) for (const role of [{}, { role: 'claude' }]) {
    const { graph, refId, read, part } = await claudeSettingsGraph({ ...mark, ...role });
    // A public copy of the row must not stand in for the withheld one.
    for (const copies of [0, 1]) {
      if (copies) graph.readerEvidence.push({ ...graph.readerEvidence.find(r => r.refId === refId), [Object.keys(mark)[0]]: undefined });
      assert.equal(part().readerProof, null, JSON.stringify(mark));
      assert.equal(read().filter(p => p.readerProof).length, 3, JSON.stringify(mark));
      assert.doesNotMatch(JSON.stringify(MapV2.buildOntologyWorldLoopModel(graph)), /private-canary/);
    }
  }
  const statement = { kind: 'document_claim', source: 'readme', aspect: 'declaration', state: 'no', at: devicePlanAt,
    stale: false, timeSlice: 'present', environment: 'workspace' };
  const told = async (...statements) => (await claudeSettingsGraph({ statements })).part().readerProof.statements.length;
  assert.equal(await told(statement), 1);
  for (const mark of [...marks, { prohibited: true }]) assert.equal(await told({ ...statement, ...mark }, statement), 1, JSON.stringify(mark));
});

test('MapV2 collects a forbidden proof row and takes its part out of the reader', async () => {
  const clean = await claudeSettingsGraph();
  assert.deepEqual(MapV2.collectProhibitedRecords(clean.graph), { ids: new Set(), entries: [], hasProhibited: false });
  assert.equal(clean.read().length, 5);
  for (const mark of [{ prohibited: true }, { forbidden: true }, { forbid: true }, { doNotRemember: true },
    { memoryPolicy: 'do_not_remember' }, { type: 'prohibition' }]) for (const role of [{}, { role: 'claude' }]) {
    const { graph, refId, read } = await claudeSettingsGraph({ ...mark, ...role });
    const before = structuredClone(graph);
    const collected = MapV2.collectProhibitedRecords(graph);
    assert.deepEqual(collected, { ids: new Set([refId]), entries: [], hasProhibited: true }, JSON.stringify(mark));
    // Neither the row nor a public copy of it remains, and the other parts stay as they were.
    graph.readerEvidence.push({ ...graph.readerEvidence.find(r => r.refId === refId), ...Object.fromEntries(Object.keys(mark).map(k => [k, undefined])) });
    for (const filtered of [MapV2.filterProhibitedGraph(graph), MapV2.filterProhibitedGraph(graph, collected.ids)]) {
      assert.ok(![...filtered.readerEvidence, ...filtered.occurrences].some(r => r.refId === refId), JSON.stringify(mark));
    }
    graph.readerEvidence.pop();
    assert.deepEqual(read().map(p => p.refId), clean.read().map(p => p.refId).filter(ref => ref !== refId));
    assert.equal(read().filter(p => p.readerProof).length, 3);
    assert.deepEqual(graph, before);
  }
  // A row without a place still marks the graph, and a list that is no list is passed over.
  const { graph } = clean;
  graph.readerEvidence.push({ prohibited: true });
  assert.deepEqual(MapV2.collectProhibitedRecords(graph), { ids: new Set(), entries: [], hasProhibited: true });
  assert.equal(MapV2.filterProhibitedGraph(graph).readerEvidence.length, 8);
  for (const readerEvidence of [null, 'rows', {}]) {
    assert.equal(MapV2.collectProhibitedRecords({ ...graph, readerEvidence }).hasProhibited, false);
  }
});

test('MapV2 names each reason that the development wiki did not open and what to do about it', () => {
  const T = MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader;
  assert.deepEqual(Object.fromEntries(Object.entries(T).filter(([key]) => key.startsWith('sourceFailed'))), {
    sourceFailed: '개발 위키를 열 수 없어요.',
    sourceFailedOffline: 'EG-Desk 연결 프로그램이 답하지 않아요. 켜져 있는지 확인하고 다시 시도해 주세요.',
    sourceFailedAuth: '이 Firefox 프로필의 연결 권한을 확인할 수 없어요. 프로필을 확인하고 다시 시도해 주세요.',
    sourceFailedBusy: '다른 작업이 개발 위키를 쓰고 있어요. 잠시 후 다시 시도해 주세요.',
    sourceFailedStorage: '개발 위키 저장소를 읽기 전용으로 열지 못했어요. 다시 시도해도 같으면 저장소를 확인해 주세요.',
  });
});

test('MapV2 public reader copies the helper comparison only to the open plan without changing its basis or history', async () => {
  // Reverse the observed branches. Both OS roles still share one proof and one display name.
  const graph = await publicDeviceFrames(deviceObservedAt, undefined, parts => parts.push(...parts.splice(0, 2)));
  graph.readerEvidence.reverse();
  const original = structuredClone(graph);
  const input = graph.snapshots.find(s => s.status === 'planned');
  const expected = { observedAt: deviceObservedAt, matched: 4, total: 4, relationsMatched: 1, relationsTotal: 1 };
  assert.deepEqual(input.planComparison, expected);
  for (const build of [MapV2.buildOntologyHumanModel, MapV2.buildOntologyWorldLoopModel]) {
    const read = (g, options) => build(g, options).focusedTopic.reader;
    const reader = read(graph);
    const [now, plan] = reader.timeline;
    assert.ok(!Object.hasOwn(now, 'planComparison'));
    assert.equal(plan, reader.columns[2].frames[0]);
    assert.equal(plan.status, MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader.plan);
    assert.equal(plan.at, Date.parse(devicePlanAt));
    assert.equal(plan.basis, null);
    assert.deepEqual(plan.planComparison, expected);
    assert.notEqual(plan.planComparison, input.planComparison);
    assert.deepEqual(planStatuses(graph, plan), ['matched', 'matched', 'matched', 'matched']);
    assertDevicePairs(graph, reader, deviceRoles);
    const active = read(graph, { hideSuperseded: true });
    assert.deepEqual(active.timeline[1].planComparison, expected);
    assertDevicePairs(graph, active, deviceRoles);
    const future = read(graph, { sliceFilter: 'future' }).timeline[0];
    assert.ok(!Object.hasOwn(future, 'planComparison') && !Object.hasOwn(future, 'planPairs'));
    assert.equal(future.parts.length, 4);
    assert.ok(!hasPlanStatus(future), 'a plan shown alone has no measurement to match');
    for (const query of ['local-workspace', 'macos']) {
      const result = build(graph, { query });
      assert.ok(result.focusedTopic);
      for (const frame of result.focusedTopic.reader?.timeline || []) {
        assert.ok(!Object.hasOwn(frame, 'planComparison') && !Object.hasOwn(frame, 'planPairs') && !hasPlanStatus(frame));
      }
    }
    plan.planComparison.matched = 0;
    plan.planPairs[0].planned = 'changed-in-view';
    plan.parts[0].proof.planStatus = 'changed-in-view';
    assert.deepEqual(graph, original);
    delete plan.planComparison;
    delete plan.planPairs;
    for (const part of plan.parts) delete part.proof.planStatus;
    // The helper's marks stay in the graph. Without a comparison to check
    // them against, the reader must publish neither a pair nor a match.
    const without = structuredClone(graph);
    delete without.snapshots.find(s => s.status === 'planned').planComparison;
    assert.deepEqual(without.readerEvidence.filter(row => row.kind === 'plan').map(row => row.planStatus),
      ['matched', 'matched', 'matched', 'matched']);
    assert.ok(!hasPlanStatus(read(without).timeline[1]));
    assert.deepEqual(reader, read(without));
    for (const row of without.readerEvidence) {
      delete row.planMatch;
      delete row.planStatus;
    }
    assert.deepEqual(reader, read(without));
  }
});

test('MapV2 keeps a verified result out of every view that hides the measurement', async () => {
  const graph = await publicDeviceFrames(deviceObservedAt, (target, planned) =>
    !planned && target === 'mac15-4' ? { state: 'no' } : {});
  const original = structuredClone(graph);
  for (const build of [MapV2.buildOntologyHumanModel, MapV2.buildOntologyWorldLoopModel]) {
    const read = options => build(graph, options).focusedTopic.reader.timeline;
    const [now, plan] = read();
    assert.deepEqual(plan.planComparison,
      { observedAt: deviceObservedAt, matched: 2, total: 4, relationsMatched: 1, relationsTotal: 1 });
    assert.deepEqual(planStatuses(graph, plan), ['verified_absent', 'unobserved', 'matched', 'matched']);
    assert.ok(!hasPlanStatus(now));
    // Missing evidence was already stated by the helper. A match and an
    // absence each need the measurement, whatever was built before.
    const [alone] = read({ sliceFilter: 'future' });
    assert.deepEqual(planStatuses(graph, alone), [undefined, 'unobserved', undefined, undefined]);
    assert.deepEqual(planStatuses(graph, read({ hideSuperseded: true })[1]),
      ['verified_absent', 'unobserved', 'matched', 'matched']);
    assert.ok(read({ sliceFilter: 'present' }).every(frame => !hasPlanStatus(frame)));
  }
  assert.deepEqual(graph, original);
});

test('MapV2 pairs two unversioned computer models and their versioned OS roles without assigning device identity', async () => {
  const graph = await publicDeviceFrames(deviceObservedAt, target => target === 'macos' ? {} : { version: 'unversioned' });
  const expected = { observedAt: deviceObservedAt, matched: 4, total: 4, relationsMatched: 1, relationsTotal: 1 };
  assert.deepEqual(graph.snapshots.find(s => s.status === 'planned').planComparison, expected);
  assert.equal(graph.readerEvidence.length, 8);
  for (const row of graph.readerEvidence) {
    assert.equal(row.version, row.feature === 'computer' ? 'unversioned' : '14.2');
    assert.equal(row.source, row.kind === 'plan' ? 'roadmap' : 'device');
  }
  const T = MapV2.ONTOLOGY_HUMAN_MAP_TEXT.reader;
  for (const build of [MapV2.buildOntologyHumanModel, MapV2.buildOntologyWorldLoopModel]) {
    const reader = build(graph).focusedTopic.reader;
    const [now, plan] = reader.timeline;
    assert.deepEqual(plan.planComparison, expected);
    assertDevicePairs(graph, reader, deviceRoles);
    assert.deepEqual(plan.parts.map(p => p.label), [T.machineConcept, T.osConcept, T.machineConcept, T.osConcept]);
    assert.ok(plan.parts.every(p => p.proof.wasPlan && !p.proof.verified && !p.proof.confirmed));
    assert.deepEqual(now.parts.map(p => p.proof.name), [T.machine('Mac15,4'), T.os('14.2'), T.machine('Mac15,5'), T.os('14.2')]);
    assert.deepEqual(now.parts.filter(p => p.layer === 'physical').map(p => p.proof.confirmed), [T.modelObserved, T.modelObserved]);
  }
  for (const onPlan of [true, false]) {
    await assert.rejects(publicDeviceFrames(deviceObservedAt, (target, planned) =>
      target === 'macos' && planned === onPlan ? { version: 'unversioned' } : {}), { code: 'CAPABILITY_INVALID' });
  }
});

test('MapV2 distinguishes an unversioned computer from a numbered or masked revision on either side', async () => {
  for (const version of ['14.2', 'a'.repeat(32)]) for (const onPlan of [true, false]) {
    const graph = await publicDeviceFrames(deviceObservedAt, (target, planned) => {
      if (target === 'macos') return {};
      return { version: target === 'mac15-4' && planned === onPlan ? version : 'unversioned' };
    });
    const reader = MapV2.buildOntologyWorldLoopModel(graph).focusedTopic.reader;
    const expected = { observedAt: deviceObservedAt, matched: 2, total: 4, relationsMatched: 1, relationsTotal: 1 };
    assert.deepEqual(reader.timeline[1].planComparison, expected);
    assertDevicePairs(graph, reader, ['host-b', 'os-b']);
    if (version !== '14.2') {
      assert.deepEqual(graph.readerEvidence.filter(e => e.target === 'mac15-4').map(e => e.version), ['unversioned', 'unversioned']);
      assert.doesNotMatch(JSON.stringify(graph), /a{32}/);
    }
    replaceDeviceMarks(graph, ['host-a', 'os-a']);
    assertCountsOnly(graph, expected, 'moving the marks loses the explicit B relation');
  }
});

test('MapV2 keeps counts alone when the public marks can move between an unversioned and a masked computer', async () => {
  const graph = await publicDeviceFrames(deviceObservedAt, (target, planned) => {
    if (target === 'macos') return { version: planned ? '14.2' : '14.3' };
    return { version: !planned && target === 'mac15-5' ? 'b'.repeat(32) : 'unversioned' };
  });
  const expected = { observedAt: deviceObservedAt, matched: 1, total: 4, relationsMatched: 0, relationsTotal: 1 };
  assert.deepEqual(graph.readerEvidence.filter(r => r.planMatch).map(r => r.target), ['mac15-4']);
  assertCountsOnly(graph, expected, 'the public token alone cannot establish a version match');
  replaceDeviceMarks(graph, ['host-b']);
  assertCountsOnly(graph, expected, 'the totals cannot distinguish the substituted host');
});

test('MapV2 public reader preserves comparison counts across timing, execution and masked versions', async () => {
  for (const [revise, roles, relationsMatched = 0] of [
    // The later OS measurement on B cannot count through an earlier parent.
    [(target, planned) => !planned && target === 'mac15-5' ? { at: devicePlanAt } : {}, ['host-a', 'os-a']],
    [(target, planned) => target === 'macos' ? { aspect: 'execution', source: planned ? 'roadmap' : 'inspection' } : {}, ['host-a', 'host-b']],
    [(target, planned) => target === 'macos' ? { aspect: 'execution', source: planned ? 'roadmap' : 'runtime' } : {}, deviceRoles, 1],
    [() => ({ version: 'b'.repeat(32) }), deviceRoles, 1],
    [(_target, planned) => ({ version: (planned ? 'a' : 'b').repeat(32) }), []],
  ]) {
    const graph = await publicDeviceFrames(deviceObservedAt, revise);
    const reader = MapV2.buildOntologyWorldLoopModel(graph).focusedTopic.reader;
    assert.deepEqual(reader.timeline[1].planComparison,
      { observedAt: deviceObservedAt, matched: roles.length, total: 4, relationsMatched, relationsTotal: 1 });
    assert.ok(!Object.hasOwn(reader.timeline[0], 'planComparison'));
    assertDevicePairs(graph, reader, roles);
  }
});

test('MapV2 keeps role, ancestry and explicit relation checks independent of shared OS evidence', async () => {
  for (const [arrange, roles, relationsMatched] of [
    [parts => { parts[1].key = 'os-new'; }, ['host-a', 'host-b', 'os-b'], 1],
    [parts => { parts[3].parentKey = 'host-a'; }, ['host-a', 'os-a', 'host-b'], 0],
    // The observed B link has the wrong kind. Only A has the requested kind.
    [(_parts, relations) => { relations[0] = { sourceRole: 'os-a', relation: 'runs_on', targetRole: 'host-a' }; }, deviceRoles, 0],
  ]) {
    const graph = await publicDeviceFrames(deviceObservedAt, undefined, arrange);
    const reader = MapV2.buildOntologyWorldLoopModel(graph).focusedTopic.reader;
    assert.deepEqual(reader.timeline[1].planComparison,
      { observedAt: deviceObservedAt, matched: roles.length, total: 4, relationsMatched, relationsTotal: 1 });
    assertDevicePairs(graph, reader, roles);
  }
});

function assertCountsOnly(graph, expected, message) {
  const [now, plan] = MapV2.buildOntologyWorldLoopModel(graph).focusedTopic.reader.timeline;
  assert.deepEqual(plan.planComparison, expected, message);
  assert.ok(!Object.hasOwn(plan, 'planPairs') && !Object.hasOwn(now, 'planPairs'), message);
  // Counts that cannot name an occurrence cannot settle one either.
  assert.ok(!hasPlanStatus(now) && plan.parts.every(p => [undefined, 'unobserved'].includes(p.proof.planStatus)), message);
}

test('MapV2 retains the five-field comparison without accepting missing, copied or malformed marks', async () => {
  const original = await publicDeviceFrames(deviceObservedAt);
  const expected = { observedAt: deviceObservedAt, matched: 4, total: 4, relationsMatched: 1, relationsTotal: 1 };
  for (const edit of [
    (g, _row, plan) => {
      for (const proof of g.readerEvidence) delete proof.planMatch;
      plan.planPairs = [{ planned: 'foreign-plan', observed: 'foreign-observation' }];
    },
    (g, row) => { delete row.planMatch; },
    (g, row) => { row.planMatch = 'true'; },
    (g, row) => { Object.defineProperty(row, 'planMatch', { enumerable: false }); },
    (g, row) => { Object.defineProperty(row, 'planMatch', { get: () => true }); },
    (g, row) => { delete row.planMatch; Object.setPrototypeOf(row, { planMatch: true }); },
    g => { g.readerEvidence.find(r => r.kind === 'observation').planMatch = true; },
    (g, row) => { delete row.planMatch; g.readerEvidence.find(r => r.kind === 'observation').planMatch = true; },
  ]) {
    const graph = structuredClone(original);
    edit(graph, graph.readerEvidence.find(r => r.kind === 'plan'), graph.snapshots.find(s => s.status === 'planned'));
    assertCountsOnly(graph, expected, String(edit));
  }
});

function replaceDeviceMarks(graph, roles) {
  const plan = graph.snapshots.find(s => s.status === 'planned');
  const refs = new Set(roles.map(role => plan.rootRef + '.' + role));
  for (const row of graph.readerEvidence) {
    if (refs.has(row.refId)) row.planMatch = true;
    else delete row.planMatch;
  }
}

test('MapV2 rejects equal-sized substitutions that lose a parent, a certain child or the exact directed link', async () => {
  for (const [matchingHost, maskOS, roles, relationsMatched] of [
    ['mac15-4', true, ['host-b', 'os-a'], 0],
    ['mac15-4', false, ['host-a', 'host-b'], 0],
    ['mac15-5', false, ['host-a', 'os-a'], 1],
  ]) {
    const graph = await publicDeviceFrames(deviceObservedAt, (target, planned) => {
      if (target === 'macos') return maskOS ? { version: 'c'.repeat(32) } : {};
      return { version: (planned || target === matchingHost ? 'a' : 'b').repeat(32) };
    });
    // With public OS versions the explicit B link distinguishes the two masked hosts.
    if (!maskOS) {
      const suffix = matchingHost === 'mac15-4' ? 'a' : 'b';
      assertDevicePairs(graph, MapV2.buildOntologyWorldLoopModel(graph).focusedTopic.reader, ['host-' + suffix, 'os-' + suffix]);
    }
    replaceDeviceMarks(graph, roles);
    assertCountsOnly(graph, { observedAt: deviceObservedAt, matched: 2, total: 4, relationsMatched, relationsTotal: 1 }, roles.join());
  }
});

test('MapV2 never picks a different machine when one masked revision matches but either mark fits the counts', async () => {
  for (const publicA of [true, false]) {
    const graph = await publicDeviceFrames(deviceObservedAt, (target, planned) => {
      if (target === 'macos') return { version: planned ? '14.2' : '14.3' };
      if (publicA && target === 'mac15-4') return {};
      return { version: (planned || target === 'mac15-4' ? 'a' : 'b').repeat(32) };
    });
    const expected = { observedAt: deviceObservedAt, matched: 1, total: 4, relationsMatched: 0, relationsTotal: 1 };
    assert.deepEqual(graph.readerEvidence.filter(r => r.planMatch).map(r => r.target), ['mac15-4']);
    if (publicA) assertDevicePairs(graph, MapV2.buildOntologyWorldLoopModel(graph).focusedTopic.reader, ['host-a']);
    else assertCountsOnly(graph, expected, 'both public versions are masked');
    replaceDeviceMarks(graph, ['host-b']);
    assertCountsOnly(graph, expected, 'moving the only mark must not select B');
  }
});

test('MapV2 public reader drops stale, private, ambiguous and impossible plan comparisons', async () => {
  const graph = await publicDeviceFrames(deviceObservedAt);
  const compare = g => {
    const subjectId = graph.snapshots[0].subjectId;
    const reader = MapV2.buildOntologyWorldLoopModel(g, { subjectId }).focusedTopic?.reader;
    return reader?.timeline.filter(f => Object.hasOwn(f, 'planComparison') || Object.hasOwn(f, 'planPairs')).length || 0;
  };
  assert.equal(compare(graph), 1);
  for (const edit of [
    g => { g.readerOnly = false; },
    (g, plan) => { plan.wikiWorkspace = 'foreign'; },
    (g, plan) => { plan.status = 'cancelled'; },
    (g, plan, now) => { now.status = 'superseded'; },
    (g, plan, now) => { now.timeSlice = 'past'; },
    (g, plan, now) => { now.subjectId = 'another-system'; },
    (g, plan, now) => { now.evidenceAt = devicePlanAt; },
    (g, plan, now) => { now.occurrences[0].conceptId = 'another-concept'; },
    (g, plan, now) => { now.occurrences[1].scope = 'agent'; },
    (g, plan, now) => { now.occurrences[1].role = 'host-b'; },
    (g, plan) => { plan.occurrences[1].hidden = true; },
    (g, plan) => { g.occurrences = g.occurrences.filter(o => o.refId !== plan.rootRef + '.os-b'); },
    (g, plan, now) => { g.snapshots.push(structuredClone(now)); },
    (g, plan) => { g.snapshots.push(structuredClone(plan)); },
    (g, plan, now, proof) => { proof.environment = 'simulation'; },
    (g, plan, now, proof) => { proof.private = true; },
    (g, plan, now, proof) => { proof.state = 'unknown'; },
    (g, plan, now, proof) => { proof.stale = true; },
    (g, plan, now, proof) => { proof.version = '19.3'; },
    (g, plan, now, proof) => { proof.snapshotId = plan.snapshotId; },
    (g, plan, now, proof) => { g.readerEvidence.push({ ...proof }); },
    g => { g.referenceEdges.find(e => e.relation === 'runs_on').redacted = true; },
    (g, plan) => {
      const doc = g.nodes.find(n => n.id === plan.id);
      const links = new Set([...plan.referenceEdges, ...doc.referenceEdges, ...g.referenceEdges.filter(e => e.declaredBy === plan.id)]);
      for (const e of links) if (e.relation === 'runs_on') [e.sourceRef, e.targetRef] = [e.targetRef, e.sourceRef];
    },
    g => { g.edges.shift(); },
    g => { g.edges.push({ ...g.edges[0] }); },
    (g, plan) => { g.prohibitions = [plan.occurrences[1].evidenceId]; },
    (g, plan, now) => { g.occurrences.push({ ...g.occurrences.find(o => o.snapshotId === now.snapshotId && o.parentRef) }); },
    ...[{ matched: 1 }, { matched: 5 }, { matched: -1 }, { matched: 1.5 }, { matched: '4' },
      { total: 5 }, { relationsMatched: 0 }, { relationsMatched: 2 }, { relationsTotal: 2 },
      { observedAt: devicePlanAt }, { observedAt: '2025-04-01T00:00:00.001+00:00' },
      { observedAt: '2025-04-01T00:00:00.002Z' }, { sourceHash: 'private-canary' },
    ].map(patch => (g, plan) => Object.assign(plan.planComparison, patch)),
  ]) {
    const copy = structuredClone(graph);
    const plan = copy.snapshots.find(s => s.status === 'planned');
    const now = copy.snapshots.find(s => s.status === 'observed');
    edit(copy, plan, now, copy.readerEvidence.find(r => r.snapshotId === now.snapshotId));
    assert.equal(compare(copy), 0, String(edit));
  }
});

// ---- B. Screen / UI tests ----
class Element {
  constructor(tag, props = {}, children = []) {
    this.tag = tag;
    this.props = props || {};
    this.className = this.props.class || '';
    this.style = { setProperty() {}, removeProperty() {}, ...(typeof this.props.style === 'object' ? this.props.style : {}) };
    this.dataset = { ...(this.props.data || {}) };
    this.clientWidth = 960;
    this.clientHeight = 640;
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.children = [];
    this.parent = null;
    this.listeners = {};
    this.attrs = {};
    this.classList = {
      add: (c) => { if (!this.className.split(' ').includes(c)) this.className = `${this.className} ${c}`.trim(); },
      remove: (c) => { this.className = this.className.split(' ').filter((x) => x !== c).join(' '); },
      contains: (c) => this.className.split(' ').includes(c),
    };
    for (const [k, v] of Object.entries(this.props)) {
      if (k.startsWith('on') && typeof v === 'function') this.listeners[k.slice(2)] = v;
    }
    this.append(...children);
  }
  append(...children) { for (const c of children) if (c != null && c !== false) this.appendChild(c); }
  appendChild(c) { if (c instanceof Element) c.parent = this; this.children.push(c); return c; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  getBoundingClientRect() { return { width: 960, height: 640, left: 0, top: 0, right: 960, bottom: 640 }; }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k] ?? this.props[k] ?? null; }
  hasAttribute(k) { return k in this.attrs || k in this.props; }
  focus() {}
  closest(sel) {
    const cls = sel.replace(/^\./, '');
    let cur = this;
    while (cur) { if (cur.classList?.contains(cls)) return cur; cur = cur.parent; }
    return null;
  }
  addEventListener(n, h) { this.listeners[n] = h; }
  removeEventListener(n, h) { if (!h || this.listeners[n] === h) delete this.listeners[n]; }
  contains(other) { let cur = other; while (cur) { if (cur === this) return true; cur = cur.parent; } return false; }
  set textContent(v) { this.children = v ? [v] : []; }
  get textContent() { return this.children.map((c) => (c instanceof Element ? c.textContent : String(c))).join(''); }
  find(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c instanceof Element) c.find(pred, out); return out; }
  querySelectorAll(sel) { const cls = sel.replace(/^\./, ''); return this.find((e) => e !== this && e.classList.contains(cls)); }
}

const PROFILE = 'a'.repeat(64), TOKEN = 'b'.repeat(64);
const okRes = (body) => ({ ok: true, status: 200, json: async () => body, headers: { get: (n) => (n.toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) } });
const settled = () => new Promise((r) => setImmediate(r));

function mountWindow(t, graph, { designOn = true, openSource = null } = {}) {
  const oldFetch = globalThis.fetch, oldDoc = globalThis.document;
  globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json') ? okRes({ version: 1, profileId: PROFILE, token: TOKEN }) : okRes(graph));
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  const identity = new Element('div'), body = new Element('div'), root = new Element('div', { class: 'egd-ontology-card' });
  const cleanup = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  root.appendChild(body);
  const el = (tag, props = {}, ...c) => new Element(tag, props, c);
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x', allocCardSeq: () => 1, el,
    focusCanvasCard() {}, focusOpenSourceCard: () => null, raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }), revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}), spawnDeskWindowShell: () => desk, svgEl: el, syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      text: () => ({}), flashMs: () => 60,
      mapV2Module: () => MapV2,
      designOn: () => designOn,
      ...(openSource ? { openSource } : {}),
    },
  });
  const card = zone.spawnOntologyMapCard();
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });
  return { card, body };
}
const byTest = (body, id) => body.find((e) => e.dataset?.testid === id);
const click = (node) => node.props.onclick({ stopPropagation() {}, preventDefault() {} });

test('screen V2: renders full world, exact log count, evidence inspector on click, and room filtering', async (t) => {
  const graph = { ...buildDreamWorld(t), mapV2: true, windowLog: true };
  const openedSources = [];
  const { body } = mountWindow(t, graph, { designOn: true, openSource: (s) => openedSources.push(s) });
  await settled();

  const root = byTest(body, 'ontology-map-v2');
  assert.equal(root.length, 1);
  assert.equal(root[0].dataset.look, 'virtual');

  // Exact log count matches membrainLog.length
  const logBtn = byTest(body, 'ontology-map-v2-log-count')[0];
  assert.equal(logBtn.dataset.totalLogs, String(graph.membrainLog.length));
  assert.equal(logBtn.textContent, `변경 로그 ${graph.membrainLog.length}`);

  // All 4 subjects rendered
  const cards = byTest(body, 'ontology-map-v2-subject-card');
  assert.ok(cards.length >= 4);
  assert.match(body.textContent, /회사 서버/);
  assert.match(body.textContent, /시험 지그/);
  assert.match(body.textContent, /고객사 게이트웨이/);
  assert.match(body.textContent, /백업 NAS/);

  // Source statement shows who / stated / referenced
  const sources = byTest(body, 'ontology-map-v2-source-statement');
  assert.equal(sources.length, 2);
  const kimEl = sources.find((e) => e.textContent.includes('김 과장'));
  assert.ok(kimEl);
  assert.match(kimEl.textContent, /누가: 김 과장/);
  assert.match(kimEl.textContent, /말한 때: 과거/);
  assert.match(kimEl.textContent, /가리키는 때: 미래/);

  // Clicking source statement shows conversation ID, turn, verbatim quote, and log entry in evidence inspector
  click(kimEl);
  const ev = byTest(body, 'ontology-map-v2-evidence')[0];
  assert.match(ev.textContent, /conv-alpha/);
  assert.match(ev.textContent, /turn-a3/);
  assert.match(ev.textContent, /어제 회의에서 김 과장이/);
  assert.ok(byTest(body, 'ontology-map-v2-evidence-log').length >= 1);

  // Quiet link back to source answer works
  const openLink = byTest(body, 'ontology-map-v2-open-source')[0];
  assert.ok(openLink);
  click(openLink);
  assert.deepEqual(openedSources, [{ conversationId: 'conv-alpha', answerId: 'ans-a3' }]);

  // Expanding full log renders ALL log rows (not capped at 8)
  click(byTest(body, 'ontology-map-v2-log-count')[0]);
  assert.equal(byTest(body, 'ontology-map-v2-log-row').length, graph.membrainLog.length);

  // Filtering by conv-beta narrows subjects, sources, questions, and log count
  const betaRoomBtn = byTest(body, 'ontology-map-v2-room').find((b) => b.dataset.roomId === 'conv-beta');
  assert.ok(betaRoomBtn);
  click(betaRoomBtn);
  assert.deepEqual(byTest(body, 'ontology-map-v2-subject-card').map((c) => c.dataset.subjectId).length, 1);
  assert.match(byTest(body, 'ontology-map-v2-world')[0].textContent, /고객사 게이트웨이/);
  assert.doesNotMatch(byTest(body, 'ontology-map-v2-subject-cards')[0].textContent, /시험 지그/);
  const filteredLogBtn = byTest(body, 'ontology-map-v2-log-count')[0];
  assert.match(filteredLogBtn.textContent, new RegExp(`변경 로그 \\d+ / ${graph.membrainLog.length}`));

  // Returning to all rooms restores full world
  const allRoomBtn = byTest(body, 'ontology-map-v2-room').find((b) => b.dataset.roomId === 'all');
  click(allRoomBtn);
  assert.ok(byTest(body, 'ontology-map-v2-subject-card').length >= 4);
});

test('screen flag off: absent mapV2 renders legacy SVG view and zero mapv2 nodes', async (t) => {
  const graph = buildDreamWorld(t);
  const { body } = mountWindow(t, graph);
  await settled();
  assert.equal(byTest(body, 'ontology-map-v2').length, 0);
  assert.ok(body.find((e) => e.tag === 'svg').length >= 1);
});

// ---- C. Bridge HTTP flag tests ----
test('ontology HTTP handler: mapV2 off returns exact stored graph bytes; mapV2 on adds mapV2: true', async () => {
  const binding = { profileId: PROFILE, token: TOKEN };
  const stored = { schemaVersion: 3, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] };
  const store = { readGraph: () => stored, status: () => ({ initialized: true }), integrity: () => ({ ok: true }) };
  const call = async (mapV2) => {
    const req = Readable.from([]);
    req.method = 'GET';
    req.url = '/ontology/graph';
    req.headers = { host: '127.0.0.1:39218', 'x-egdesk-ontology-profile': PROFILE, 'x-egdesk-ontology-token': TOKEN };
    req.socket = { remoteAddress: '127.0.0.1' };
    const sent = [];
    await handleOntologyHttp(req, new URL('/ontology/graph', 'http://127.0.0.1:39218'), {
      binding, store, runtime: inspectSqliteRuntime(), mapV2, send: (s, d) => sent.push({ s, d }),
    });
    return sent[0];
  };
  const off = await call(() => false);
  const omitted = await call(undefined);
  const on = await call(() => true);
  assert.equal(off.s, 200);
  assert.equal(JSON.stringify(off.d), JSON.stringify(stored));
  assert.equal(JSON.stringify(omitted.d), JSON.stringify(stored));
  assert.equal('mapV2' in off.d, false);
  assert.equal(on.s, 200);
  assert.equal(on.d.mapV2, true);
});

// ---- D. Static & rule compliance checks ----
test('rules: single copy constant, no direct egd-design-virtual class reads, real-engine-check registration, clean hygiene', () => {
  const modSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs'), 'utf8');
  const ontSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8');
  const jsSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const checkSrc = fs.readFileSync(path.join(APP_DIR, 'helper/egdesk-real-engine-check.mjs'), 'utf8');

  // All new person-facing copy in one constant
  const v2Section = ontSrc.slice(ontSrc.indexOf('// EGD-DESIGN-V9-ONTOMAPV2-JS-BEGIN'), ontSrc.indexOf('// EGD-DESIGN-V9-ONTOMAPV2-JS-END'));
  assert.ok(v2Section.length > 200);
  const v2CodeOnly = v2Section.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(v2CodeOnly, /[가-힣]/, 'no hardcoded Korean copy in renderer; use ONTOLOGY_MAP_V2_TEXT');
  assert.equal((modSrc.match(/ONTOLOGY_MAP_V2_TEXT = Object\.freeze/g) || []).length, 1);

  // Never read egd-design-virtual directly in new code; use designVirtualWatch?.isOn?.()
  assert.doesNotMatch(modSrc, /egd-design-virtual/);
  assert.doesNotMatch(v2Section, /egd-design-virtual/);
  const jsV2 = jsSrc.slice(jsSrc.indexOf('// EGD-DESIGN-V9-ONTOMAPV2-JS-BEGIN'), jsSrc.indexOf('// EGD-DESIGN-V9-ONTOMAPV2-JS-END'));
  assert.doesNotMatch(jsV2, /egd-design-virtual/);
  assert.match(jsSrc, /designOn: \(\) => typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true,/);

  // Flag registered in BRIDGE_COMPOSITION
  assert.match(checkSrc, /'EGDESK_ONTOLOGY_MAP_V2'/);

  // Hygiene: no em dash or personal path in added files/blocks
  for (const text of [modSrc, v2Section, jsV2]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- E. Off-path byte-identity proof via git show (2dbe92e7 vs pinned candidate commit) ----
function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function materialize(ref, dir, files) {
  const seen = new Set();
  const copy = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const src = gitShow(ref, rel);
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, src);
    if (rel.endsWith('.mjs')) {
      for (const m of src.matchAll(/^\s*(?:import|export)\b[^'"\n]*?from\s+['"](\.\.?\/[^'"]+\.mjs)['"]/gm)) {
        copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
      }
    }
  };
  for (const rel of files) copy(rel);
}

function serializeTree(node) {
  if (!(node instanceof Element)) return String(node);
  return {
    tag: node.tag,
    className: node.className,
    dataset: node.dataset,
    attrs: node.attrs,
    children: node.children.map(serializeTree),
  };
}

test('off-path identity (git show 2dbe92e7 vs pinned candidate commit): HTTP bytes, rendered DOM tree, CSS and surface JS outside flag blocks are byte-identical', async (t) => {
  try {
    gitShow(BASE_COMMIT, 'helper/egdesk-ontology-http.mjs');
    gitShow(CANDIDATE_COMMIT, 'helper/egdesk-ontology-http.mjs');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable in git object store`);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-mapv2-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const needed = [
    'helper/egdesk-ontology-http.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, needed);
  materialize(CANDIDATE_COMMIT, candDir, needed);

  // 1. HTTP /ontology/graph off-path response bytes
  const baseHttp = await import(pathToFileURL(path.join(baseDir, 'helper/egdesk-ontology-http.mjs')));
  const candHttp = await import(pathToFileURL(path.join(candDir, 'helper/egdesk-ontology-http.mjs')));
  const binding = { profileId: PROFILE, token: TOKEN };
  const sampleGraph = { ...JSON.parse(JSON.stringify(SEED)), membrainLog: [{ changeId: 'c1', at: '2026-12-03T00:00:00.000Z', kind: 'complete', subjectId: 'company-server', snapshotId: 'company-server@future', provenance: { roomName: 'A' }, changes: [] }] };
  const store = { readGraph: () => sampleGraph, status: () => ({ initialized: true }), integrity: () => ({ ok: true }) };
  const runHttp = async (mod, opts) => {
    const req = Readable.from([]);
    req.method = 'GET';
    req.url = '/ontology/graph';
    req.headers = { host: '127.0.0.1:39218', 'x-egdesk-ontology-profile': PROFILE, 'x-egdesk-ontology-token': TOKEN };
    req.socket = { remoteAddress: '127.0.0.1' };
    let out = null;
    await mod.handleOntologyHttp(req, new URL('/ontology/graph', 'http://127.0.0.1:39218'), {
      binding, store, runtime: inspectSqliteRuntime(), ...opts, send: (status, data, headers) => { out = JSON.stringify({ status, data, headers }); },
    });
    return out;
  };
  for (const opts of [{}, { windowLog: () => true }, { windowLog: () => true, lint: () => true, logLink: () => true }]) {
    assert.equal(await runHttp(candHttp, { ...opts, mapV2: () => false }), await runHttp(baseHttp, opts));
  }

  // 2. Rendered Ontology window DOM tree off-path (mapV2 absent)
  const baseZoneMod = await import(pathToFileURL(path.join(baseDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));
  const candZoneMod = await import(pathToFileURL(path.join(candDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));
  const renderOff = async (zoneMod) => {
    const oldFetch = globalThis.fetch, oldDoc = globalThis.document;
    const g = { ...JSON.parse(JSON.stringify(sampleGraph)), windowLog: true };
    globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json') ? okRes({ version: 1, profileId: PROFILE, token: TOKEN }) : okRes(g));
    globalThis.document = { addEventListener() {}, removeEventListener() {} };
    const identity = new Element('div'), body = new Element('div'), root = new Element('div', { class: 'egd-ontology-card' });
    const cleanup = [];
    const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
    root.appendChild(body);
    const el = (tag, props = {}, ...c) => new Element(tag, props, c);
    try {
      zoneMod.createOntologyZone({
        ONTOLOGY_GRAPH_URL: 'x', allocCardSeq: () => 1, el,
        focusCanvasCard() {}, focusOpenSourceCard: () => null, raiseCardZ: () => 1,
        resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 800, height: 600 }), revealPlacedCanvasCard() {},
        singletonSourceRef: () => ({}), spawnDeskWindowShell: () => desk, svgEl: el, syncOntologyPresentationState() {},
      }).spawnOntologyMapCard();
      await settled();
      return JSON.stringify(serializeTree(body));
    } finally {
      cleanup.forEach((fn) => fn());
      globalThis.fetch = oldFetch;
      globalThis.document = oldDoc;
    }
  };
  assert.equal(await renderOff(candZoneMod), await renderOff(baseZoneMod));

  // 3. CSS outside EGDESK_ONTOLOGY_MAP_V2 flag block is byte-identical to 2dbe92e7
  const baseCss = gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css').replace(/\r\n/g, '\n');
  const candCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css').replace(/\r\n/g, '\n');
  const strippedCss = candCss.replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_MAP_V2 \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_ONTOLOGY_MAP_V2 \*\//, '');
  assert.equal(strippedCss, baseCss);

  // 4. eg-desk-surface.uc.js outside ONTOMAPV2 section and its two ontologyRecordLinks lines is byte-identical to 2dbe92e7
  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js').replace(/\r\n/g, '\n');
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js').replace(/\r\n/g, '\n');
  const strippedJs = candJs
    .replace(/\n  \/\/ EGD-DESIGN-V9-ONTOMAPV2-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOMAPV2-JS-END/, '')
    .split('\n')
    .filter((l) => !l.includes('// EGDESK_ONTOLOGY_MAP_V2 (default off)'))
    .join('\n');
  assert.equal(strippedJs, baseJs);
});

// ---- F. Regression tests for 5a9ed898 QA findings (Map V2 bugs 1-4) ----
function buildSessionReportGraph(t, { withSessionUpdates = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-mapv2-qa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  store.importGraph(JSON.parse(JSON.stringify(SEED)));

  if (withSessionUpdates) {
    const conv = '01a2413d-6d1e-74e1-a6ce-56dc925f78d2';
    const apply = (turns, freshIds, op) => {
      const g = store.readGraph();
      const allowed = dreamSlice(g, turns, null);
      return store.applyDream({ op, turns, freshIds, conversationId: conv, profile: null, allowed, reportedScopes: [] });
    };
    const t1 = {
      id: '01a2413d-7355-71e0-bc29-67ee96efba54',
      answerId: '01a2413d-6d1e-74e1-a6ce-56dc925f78d2/01a2413d-7355-71e0-bc29-67ee96efba54',
      text: '방금 내가 이 세션의 모델을 fable 5.2에서 opus 5.5로 바꿨는데 백그라운드 작업에 영향이 없었는지 확인해줘.',
    };
    apply([t1], [t1.id], {
      kind: 'world_observation',
      topic: '이 세션의 모델',
      statement: '방금 내가 이 세션의 모델을 fable 5.2에서 opus 5.5로 바꿨는데',
      timeSlice: 'past',
      temporalBasis: 'completed',
      layer: 'virtual',
      evidence: [span(t1, '방금 내가 이 세션의 모델을 fable 5.2에서 opus 5.5로 바꿨는데', 'statement')],
    });
    apply([t1], [t1.id], {
      kind: 'world_observation',
      topic: '이 세션의 모델',
      statement: 'opus 5.5',
      timeSlice: 'present',
      temporalBasis: 'ongoing',
      layer: 'virtual',
      evidence: [span(t1, '이 세션의 모델을 fable 5.2에서 opus 5.5로 바꿨는데', 'statement')],
    });
    apply([t1], [t1.id], {
      kind: 'hold',
      about: '모델 변경과 백그라운드 작업',
      reason: '모델 변경이 백그라운드 작업에 영향을 주었는지는 이 발언만으로 알 수 없다.',
      evidence: [span(t1, '백그라운드 작업에 영향이 없었는지 확인해줘', 'request')],
    });

    const t2 = {
      id: '01a2413d-7355-71e0-bc29-67ee96efba55',
      answerId: '01a2413d-6d1e-74e1-a6ce-56dc925f78d2/01a2413d-7355-71e0-bc29-67ee96efba55',
      text: '오전 6시에 작업 중지 예약은 잘 설정되어 있어?',
    };
    apply([t2], [t2.id], {
      kind: 'goal',
      topic: '작업 중지',
      statement: '오전 6시에 작업 중지',
      layer: 'virtual',
      timeSlice: 'future',
      evidence: [span(t2, '오전 6시에 작업 중지', 'statement')],
    });
    apply([t2], [t2.id], {
      kind: 'hold',
      about: '오전 6시에 작업 중지 예약',
      reason: '실제 예약 등록 여부는 이 발화만으로 확인할 수 없다.',
      evidence: [span(t2, '오전 6시에 작업 중지 예약은 잘 설정되어 있어?', 'question')],
    });
  }
  return { ...store.readGraph(), mapV2: true, windowLog: true };
}

test('bug1: already-open Map V2 window reloads latest world state on spawnOntologyMapCard, card activation, and manual refresh button; flag off unchanged', async (t) => {
  const staleGraph = buildSessionReportGraph(t, { withSessionUpdates: false });
  const freshGraph = buildSessionReportGraph(t, { withSessionUpdates: true });
  let currentGraph = staleGraph;
  let graphFetches = 0;
  let resolveSlowFetch = null;

  const oldFetch = globalThis.fetch, oldDoc = globalThis.document;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) {
      return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    }
    graphFetches += 1;
    if (resolveSlowFetch) {
      await new Promise((r) => { resolveSlowFetch = r; });
    }
    return okRes(JSON.parse(JSON.stringify(currentGraph)));
  };
  globalThis.document = { addEventListener() {}, removeEventListener() {} };

  const identity = new Element('div'), body = new Element('div'), root = new Element('div', { class: 'egd-ontology-card' });
  const cleanup = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  root.appendChild(body);
  const el = (tag, props = {}, ...c) => new Element(tag, props, c);
  let openCard = null;
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x', allocCardSeq: () => 1, el,
    focusCanvasCard() {}, focusOpenSourceCard: () => openCard, raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }), revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}), spawnDeskWindowShell: () => desk, svgEl: el, syncOntologyPresentationState() {},
    ontologyRecordLinks: { text: () => ({}), flashMs: () => 60, mapV2Module: () => MapV2, designOn: () => true },
  });
  t.after(() => { cleanup.forEach((fn) => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });

  openCard = zone.spawnOntologyMapCard();
  await settled();
  assert.equal(graphFetches, 1);
  assert.equal(byTest(body, 'ontology-map-v2-count-subjects')[0].textContent, '주체 1');

  // New conversation updates SQLite behind the scenes
  currentGraph = freshGraph;

  // 1a. Re-opening via spawnOntologyMapCard triggers reload on existing Map V2 card
  const reopened = zone.spawnOntologyMapCard();
  assert.equal(reopened, openCard);
  await settled();
  assert.equal(graphFetches, 2);
  assert.match(byTest(body, 'ontology-map-v2-count-subjects')[0].textContent, /주체 [23]/);
  assert.match(body.textContent, /opus 5\.5/);
  assert.match(body.textContent, /실제 예약 등록 여부는 이 발화만으로 확인할 수 없다\./);

  // 1b. Manual refresh button shows busy text while reloading and restores label after load
  const refreshBtn = byTest(body, 'ontology-map-v2-refresh')[0];
  assert.ok(refreshBtn);
  assert.equal(refreshBtn.textContent, MapV2.ONTOLOGY_MAP_V2_TEXT.refresh);
  resolveSlowFetch = () => {};
  click(refreshBtn);
  await settled();
  const busyBtn = byTest(body, 'ontology-map-v2-refresh')[0];
  assert.equal(busyBtn.textContent, MapV2.ONTOLOGY_MAP_V2_TEXT.refreshing);
  assert.equal(busyBtn.props.disabled, true);
  const finish = resolveSlowFetch;
  resolveSlowFetch = null;
  finish();
  await settled();
  await settled();
  assert.equal(graphFetches, 3);
  const doneBtn = byTest(body, 'ontology-map-v2-refresh')[0];
  assert.equal(doneBtn.textContent, MapV2.ONTOLOGY_MAP_V2_TEXT.refresh);
  assert.equal(doneBtn.props.disabled, undefined);

  // 1c. Activating an inactive card via pointerdown triggers auto-reload; already-active card does not spam
  assert.equal(typeof openCard.listeners.pointerdown, 'function');
  openCard._ontologyState._mapV2.lastAutoReloadAt = 0;
  openCard.listeners.pointerdown({ target: body });
  await settled();
  assert.equal(graphFetches, 4);
  openCard.classList.add('egd-entity-active');
  openCard._ontologyState._mapV2.lastAutoReloadAt = 0;
  openCard.listeners.pointerdown({ target: body });
  await settled();
  assert.equal(graphFetches, 4, 'already-active card does not reload on inner clicks');

  // 1d. Flag off: re-opening existing card does NOT call _ontologyReload and binds no auto-reload listeners
  let offFetches = 0;
  const offGraph = { ...JSON.parse(JSON.stringify(SEED)), windowLog: true };
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    offFetches += 1;
    return okRes(offGraph);
  };
  const offBody = new Element('div'), offRoot = new Element('div', { class: 'egd-ontology-card' });
  const offDesk = { root: offRoot, slots: { identity: new Element('div'), content: offBody }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  offRoot.appendChild(offBody);
  let offExisting = null;
  const offZone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x', allocCardSeq: () => 2, el,
    focusCanvasCard() {}, focusOpenSourceCard: () => offExisting, raiseCardZ: () => 2,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 800, height: 600 }), revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}), spawnDeskWindowShell: () => offDesk, svgEl: el, syncOntologyPresentationState() {},
  });
  offExisting = offZone.spawnOntologyMapCard();
  await settled();
  assert.equal(offFetches, 1);
  assert.equal(offExisting.listeners.pointerdown, undefined);
  assert.equal(offZone.spawnOntologyMapCard(), offExisting);
  await settled();
  assert.equal(offFetches, 1, 'flag off does not reload existing card on spawnOntologyMapCard');
});

test('bug2: clicking bottom hold or changelog item keeps world DOM node and scrollTop (814.3), and header log badge scrolls to changelog', async (t) => {
  const graph = buildSessionReportGraph(t, { withSessionUpdates: true });
  const { card, body } = mountWindow(t, graph, { designOn: true });
  await settled();

  // Clicking header log badge opens changelog and scrolls world to logSection
  let scrolledIntoViewOpts = null;
  const origAppendChild = Element.prototype.appendChild;
  const logBtn = byTest(body, 'ontology-map-v2-log-count')[0];
  // Simulate offsetTop on the newly created log section during rerender via Element prototype getter override scoped to this test
  const prevDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'offsetTop');
  Object.defineProperty(Element.prototype, 'offsetTop', {
    configurable: true,
    get() { return this.dataset?.testid === 'ontology-map-v2-logs' ? 860 : undefined; },
  });
  t.after(() => {
    if (prevDesc) Object.defineProperty(Element.prototype, 'offsetTop', prevDesc);
    else delete Element.prototype.offsetTop;
    Element.prototype.appendChild = origAppendChild;
  });

  click(logBtn);
  const worldAfterOpen = byTest(body, 'ontology-map-v2-world')[0];
  assert.equal(worldAfterOpen.scrollTop, 850, 'header log badge scrolls worldMain down to logSection (offsetTop - 10)');
  assert.equal(byTest(body, 'ontology-map-v2-log-row').length, graph.membrainLog.length);

  // Reproduce reported scrollTop: 814.3, then click a bottom hold item and a bottom changelog row
  worldAfterOpen.scrollTop = 814.3;
  const holdItem = byTest(body, 'ontology-map-v2-qh-item').find((e) => e.textContent.includes('실제 예약 등록 여부는 이 발화만으로 확인할 수 없다.'));
  assert.ok(holdItem);
  click(holdItem);
  assert.equal(byTest(body, 'ontology-map-v2-world')[0], worldAfterOpen, 'world DOM node is preserved (sameDomNode: true)');
  assert.equal(worldAfterOpen.scrollTop, 814.3, 'scrollTop is not reset to 0 on clicking bottom hold item');
  assert.equal(holdItem.classList.contains('egd-ontology-mapv2-selected'), true);
  assert.equal(holdItem.getAttribute('aria-pressed'), 'true');
  assert.match(byTest(body, 'ontology-map-v2-evidence')[0].textContent, /실제 예약 등록 여부는 이 발화만으로 확인할 수 없다\./);

  const logRowBtn = byTest(body, 'ontology-map-v2-log-btn')[0];
  assert.ok(logRowBtn);
  click(logRowBtn);
  assert.equal(byTest(body, 'ontology-map-v2-world')[0], worldAfterOpen, 'world DOM node stays identical on changelog click');
  assert.equal(worldAfterOpen.scrollTop, 814.3, 'scrollTop stays 814.3 on clicking bottom changelog row');
  assert.equal(holdItem.classList.contains('egd-ontology-mapv2-selected'), false);
  assert.equal(holdItem.getAttribute('aria-pressed'), 'false');
  assert.equal(logRowBtn.classList.contains('egd-ontology-mapv2-selected'), true);
  assert.equal(logRowBtn.getAttribute('aria-pressed'), 'true');

  // Even a full reload preserves scrollTop
  await card._ontologyReload();
  assert.equal(byTest(body, 'ontology-map-v2-world')[0].scrollTop, 814.3);

  // Fallback to scrollIntoView when offsetTop is unavailable
  delete Element.prototype.offsetTop;
  click(byTest(body, 'ontology-map-v2-log-count')[0]); // close
  Element.prototype.scrollIntoView = function (opts) {
    if (this.dataset?.testid === 'ontology-map-v2-logs') scrolledIntoViewOpts = opts;
  };
  t.after(() => { delete Element.prototype.scrollIntoView; });
  click(byTest(body, 'ontology-map-v2-log-count')[0]); // reopen
  assert.deepEqual(scrolledIntoViewOpts, { block: 'start' });
});

test('bug3 & bug4 CSS: responsive container queries prevent narrow-card 3-col squeeze/overflow and revert button stays single-line', () => {
  const css = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const m = css.match(/\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_MAP_V2 \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ONTOLOGY_MAP_V2 \*\//);
  assert.ok(m, 'EGDESK_ONTOLOGY_MAP_V2 CSS block must exist');
  const block = m[0];

  // Bug 3: container queries for card (<=960px) and world (<=480px) plus anti-overflow/anti-vertical-wrap rules
  assert.match(block, /container-name:\s*egd-ontology-mapv2;/);
  assert.match(block, /container-name:\s*egd-ontology-mapv2-world;/);
  assert.match(block, /@container\s+egd-ontology-mapv2\s*\(max-width:\s*960px\)/);
  assert.match(block, /@container\s+egd-ontology-mapv2-world\s*\(max-width:\s*480px\)[\s\S]*?\.egd-ontology-mapv2-time-grid\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.match(block, /\.egd-ontology-mapv2-time-col\s*\{[\s\S]*?overflow:\s*hidden;/);
  assert.match(block, /\.egd-ontology-mapv2-snap-head\s*\{[\s\S]*?flex-wrap:\s*wrap;/);
  assert.match(block, /\.egd-ontology-mapv2-snap-head\s*>\s*strong\s*\{[\s\S]*?word-break:\s*keep-all;/);
  assert.match(block, /\.egd-ontology-mapv2-part-chip\s*\{[\s\S]*?max-width:\s*100%;[\s\S]*?word-break:\s*keep-all;/);
  assert.match(block, /\.egd-ontology-mapv2-mini-badge\s*\{[\s\S]*?white-space:\s*nowrap;[\s\S]*?flex-shrink:\s*0;/);
  assert.match(block, /\.egd-ontology-mapv2-layer-tag\s*\{[\s\S]*?white-space:\s*nowrap;[\s\S]*?flex-shrink:\s*0;/);

  // Bug 4: revert button in changelog row must not wrap ("되돌리 / 기")
  assert.match(block, /\.egd-ontology-mapv2-log-row-wrap\s*>\s*\.egd-ontology-mapv2-log-row\s*\{[\s\S]*?flex:\s*1 1 auto;[\s\S]*?min-width:\s*0;[\s\S]*?width:\s*auto;/);
  assert.match(block, /\.egd-ontology-mapv2-revert-btn\s*\{[\s\S]*?flex:\s*0 0 auto;[\s\S]*?white-space:\s*nowrap;/);
});

test('off-path identity vs baseline B (git show 665c8108 vs pinned fix commit): flag-off HTTP, DOM, CSS outside flag block, and surface JS are byte-identical', async (t) => {
  if (!FIX_CANDIDATE_COMMIT) {
    return t.skip('set EGDESK_ONTOLOGY_MAP_V2_FIX_COMMIT or pin FIX_CANDIDATE_COMMIT after committing fixes');
  }
  try {
    gitShow(FIX_BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
    gitShow(FIX_CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
  } catch {
    return t.skip(`pinned commits ${FIX_BASE_COMMIT} / ${FIX_CANDIDATE_COMMIT} unavailable in git object store`);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-mapv2-fix-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const needed = [
    'helper/egdesk-ontology-http.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ];
  materialize(FIX_BASE_COMMIT, baseDir, needed);
  materialize(FIX_CANDIDATE_COMMIT, candDir, needed);

  // 1. HTTP /ontology/graph off-path response bytes
  const baseHttp = await import(pathToFileURL(path.join(baseDir, 'helper/egdesk-ontology-http.mjs')));
  const candHttp = await import(pathToFileURL(path.join(candDir, 'helper/egdesk-ontology-http.mjs')));
  const binding = { profileId: PROFILE, token: TOKEN };
  const sampleGraph = { ...JSON.parse(JSON.stringify(SEED)), membrainLog: [{ changeId: 'c1', at: '2026-12-03T00:00:00.000Z', kind: 'complete', subjectId: 'company-server', snapshotId: 'company-server@future', provenance: { roomName: 'A' }, changes: [] }] };
  const store = { readGraph: () => sampleGraph, status: () => ({ initialized: true }), integrity: () => ({ ok: true }) };
  const runHttp = async (mod, opts) => {
    const req = Readable.from([]);
    req.method = 'GET';
    req.url = '/ontology/graph';
    req.headers = { host: '127.0.0.1:39218', 'x-egdesk-ontology-profile': PROFILE, 'x-egdesk-ontology-token': TOKEN };
    req.socket = { remoteAddress: '127.0.0.1' };
    let out = null;
    await mod.handleOntologyHttp(req, new URL('/ontology/graph', 'http://127.0.0.1:39218'), {
      binding, store, runtime: inspectSqliteRuntime(), ...opts, send: (status, data, headers) => { out = JSON.stringify({ status, data, headers }); },
    });
    return out;
  };
  assert.equal(await runHttp(candHttp, { mapV2: () => false }), await runHttp(baseHttp, { mapV2: () => false }));

  // 2. Rendered Ontology window DOM tree off-path (mapV2 absent) + re-open fetch count
  const baseZoneMod = await import(pathToFileURL(path.join(baseDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));
  const candZoneMod = await import(pathToFileURL(path.join(candDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));
  const renderOff = async (zoneMod) => {
    const oldFetch = globalThis.fetch, oldDoc = globalThis.document;
    let fetches = 0;
    const g = { ...JSON.parse(JSON.stringify(sampleGraph)), windowLog: true };
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
      fetches += 1;
      return okRes(g);
    };
    globalThis.document = { addEventListener() {}, removeEventListener() {} };
    const identity = new Element('div'), body = new Element('div'), root = new Element('div', { class: 'egd-ontology-card' });
    const cleanup = [];
    const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
    root.appendChild(body);
    const el = (tag, props = {}, ...c) => new Element(tag, props, c);
    let existing = null;
    try {
      const zone = zoneMod.createOntologyZone({
        ONTOLOGY_GRAPH_URL: 'x', allocCardSeq: () => 1, el,
        focusCanvasCard() {}, focusOpenSourceCard: () => existing, raiseCardZ: () => 1,
        resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 800, height: 600 }), revealPlacedCanvasCard() {},
        singletonSourceRef: () => ({}), spawnDeskWindowShell: () => desk, svgEl: el, syncOntologyPresentationState() {},
      });
      existing = zone.spawnOntologyMapCard();
      await settled();
      zone.spawnOntologyMapCard();
      await settled();
      return JSON.stringify({ fetches, tree: serializeTree(body) });
    } finally {
      cleanup.forEach((fn) => fn());
      globalThis.fetch = oldFetch;
      globalThis.document = oldDoc;
    }
  };
  assert.equal(await renderOff(candZoneMod), await renderOff(baseZoneMod));

  // 3. CSS outside EGDESK_ONTOLOGY_MAP_V2 flag block is byte-identical to baseline B (665c8108)
  const stripMapV2Css = (css) => css.replace(/\r\n/g, '\n').replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_MAP_V2 \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_ONTOLOGY_MAP_V2 \*\//, '');
  assert.equal(
    stripMapV2Css(gitShow(FIX_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripMapV2Css(gitShow(FIX_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
  );

  // 4. eg-desk-surface.uc.js and helper/egdesk-ontology-http.mjs are byte-identical to baseline B (665c8108)
  assert.equal(
    gitShow(FIX_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'),
    gitShow(FIX_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'),
  );
  assert.equal(
    gitShow(FIX_CANDIDATE_COMMIT, 'helper/egdesk-ontology-http.mjs'),
    gitShow(FIX_BASE_COMMIT, 'helper/egdesk-ontology-http.mjs'),
  );
});
