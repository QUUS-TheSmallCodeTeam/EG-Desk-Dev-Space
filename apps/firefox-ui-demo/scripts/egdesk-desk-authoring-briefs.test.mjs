// Top 4 A3 (EGDESK_DESK_AUTHORING_PLUS): the resource and memory summaries as widget cards.
// Pure functions only; the buttons that open them are wired later. The older Visual Brief files stay as they are.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { auditWidgetInnerSpecGeometry, renderVisualWidget, validateVisualWidgetSpec } from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import {
  buildNativeWidgetsFromLegacyBrief,
  buildOntologyOverviewNativeWidgets,
  buildOntologySubjectNativeWidgets,
  buildResourceUtilizationNativeWidgets,
} from '../overlay/resources/EGDeskNativeBriefBuilders.sys.mjs';
import { createResourceUtilizationHttpHandler } from '../helper/resource-utilization.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { createStrictMockDom } from './egdesk-r1220-vpc-harness.support.mjs';

const NOW = Date.UTC(2026, 11, 10, 6, 0, 0);
const HOUR = 3_600_000;
const at = name => new URL(`../${name}`, import.meta.url);
const clone = value => JSON.parse(JSON.stringify(value));

// Made up, and put together here so that no line of this file looks like the real thing.
const UUID = ['0f3a1c22', '4d5e', '4f60', '8a7b', '9c0d1e2f3a4b'].join('-');
const FACT_KEY = `fact-${UUID.replaceAll('-', '')}`;
const HOME = ['', 'Users', 'someone', ''].join('/');
const TOKEN = `sk-${'Q7'.repeat(12)}`;
const MAIL = ['someone', 'example.com'].join('@');
const NEVER = [UUID, UUID.replaceAll('-', ''), HOME, 'someone', TOKEN, MAIL];

const told = bundle => JSON.stringify(bundle);
const kept = (bundle, words) => { for (const word of words) assert.equal(told(bundle).includes(word), false, `must not be told: ${word}`); };

// Every card is one the validator would not change, that is drawn without an overlap. Returns the cards by their key.
function sound(bundle, bundleKey) {
  assert.equal(bundle.ok, true, bundle.error);
  assert.deepEqual(Object.keys(bundle), ['ok', 'bundleKey', 'widgets']);
  assert.equal(bundle.bundleKey, bundleKey);
  assert.equal(bundle.widgets.length === 1 || bundle.widgets.length === 2, true, 'one or two cards');
  for (const { nativeBriefKey, spec, ...rest } of bundle.widgets) {
    assert.deepEqual(rest, {});
    assert.equal(nativeBriefKey.startsWith(`${bundleKey}:`), true, nativeBriefKey);
    const again = validateVisualWidgetSpec(spec, { now: spec.updatedAt });
    assert.equal(again.ok, true, again.error);
    assert.deepEqual(again.widget, spec, 'already normalized');
    assert.equal(spec.updatedAt, NOW);
    assert.deepEqual(auditWidgetInnerSpecGeometry(spec).defects, [], 'drawn without an overlap');
    assert.equal(renderVisualWidget(createStrictMockDom().doc, spec).ok, true);
  }
  kept(bundle, NEVER);
  return Object.fromEntries(bundle.widgets.map(({ nativeBriefKey, spec }) => [nativeBriefKey.slice(bundleKey.length + 1), spec]));
}

function refused(bundle, reason) {
  assert.deepEqual(Object.keys(bundle), ['ok', 'reason', 'error']);
  assert.equal(bundle.ok, false);
  assert.equal(bundle.reason, reason, bundle.error);
  assert.match(bundle.error, /[가-힣]/);
}

// ---- resources: what GET /v1/resource-utilization really answers ----

const CALM = { cpuPct: 12, memUsedRatio: 0.4, diskFreeGb: 90, batteryPct: 80, onAcPower: true, telemetryAvailable: true };
const NO_BACKLOG = { unresolvedConflicts: 0, openQuestions: 0, activeGoals: 0, nearDuplicateTopics: 0, pendingDreamTurns: 0 };
const BACKLOG = { ...NO_BACKLOG, unresolvedConflicts: 4, openQuestions: 3, nearDuplicateTopics: 2 };
const weekly = (over = {}) => ({ engineId: 'engine-a', label: '주간 사용량', usedRatio: 0.25, perishable: true, resetsAtMs: NOW + 5 * HOUR, windowStartMs: NOW - 100 * HOUR, ...over });
const credit = (over = {}) => ({ engineId: 'engine-b', label: '충전 크레딧', usedRatio: 0.6, isPaidCredit: true, ...over });

async function answer({ telemetry = CALM, quotas = [], backlog = NO_BACKLOG, ...options } = {}) {
  let body;
  const handle = createResourceUtilizationHttpHandler({
    guard: () => true, send: (_res, status, json) => { assert.equal(status, 200); body = clone(json); }, now: () => NOW,
    telemetryOverride: telemetry, quotasOverride: quotas, backlogOverride: backlog, ...options,
  });
  await handle({ method: 'GET', headers: {} }, {}, new URL('http://127.0.0.1/v1/resource-utilization'));
  return body;
}
const resource = payload => {
  const before = told(payload);
  const bundle = buildResourceUtilizationNativeWidgets(payload, { now: NOW });
  assert.equal(told(payload), before, 'the answer handed in stays as it was');
  return bundle;
};
const RESOURCE = 'resource-utilization';
const tiles = spec => Object.fromEntries(spec.items.map(item => [item.label, item]));

test('resources: four figures and the quotas side by side, read from where the bridge really puts them', async () => {
  const payload = await answer({ quotas: [credit(), weekly()], backlog: BACKLOG });
  assert.equal('quotas' in payload, false, 'the answer has no quota list at the top');
  assert.equal(payload.evaluation.breakdown.quotas.length, 2);
  const { metrics, quotas, ...rest } = sound(resource(payload), RESOURCE);
  assert.deepEqual(rest, {});

  assert.deepEqual([metrics.widgetType, metrics.variant, metrics.title], ['chart', 'metrics', '자원 현황 요약']);
  assert.equal(metrics.subtitle, payload.evaluation.explanation);
  assert.deepEqual(metrics.items.map(item => item.label), ['로컬 여유도', '기기 상태', '다 못 쓰고 남을 수 있는 한도', '밀린 정리 항목']);
  const by = tiles(metrics);
  assert.equal(by['로컬 여유도'].value, `${Math.round(payload.evaluation.headroom * 100)}%`);
  assert.equal(by['로컬 여유도'].delta, `동시 작업 권장 ${payload.evaluation.recommendedConcurrency}개`);
  assert.equal(by['기기 상태'].value, 'CPU 12% · RAM 40%');
  assert.match(told(by['기기 상태']), /디스크 여유 90GB · 전원 연결됨/);
  assert.equal(by['다 못 쓰고 남을 수 있는 한도'].value, '75% 남음', 'the perishable quota, even when credit comes first');
  assert.match(told(by['다 못 쓰고 남을 수 있는 한도']), /주간 사용량 · 약 5시간 후 초기화/);
  assert.equal(by['밀린 정리 항목'].value, '9건');
  assert.match(told(by['밀린 정리 항목']), /충돌 4 · 열린 질문 3 · 유사 주제 2/);

  assert.deepEqual([quotas.widgetType, quotas.variant, quotas.title, quotas.unit, quotas.max], ['chart', 'bar', '남은 할당량', '%', 100]);
  assert.match(quotas.subtitle, /남은/, 'the bars say what they measure');
  assert.deepEqual(quotas.items.map(item => [item.label, item.value]), [['충전 크레딧', 40], ['주간 사용량', 75]]);
});

test('resource summary ranks expiry pressure first and only breaks ties by reset time, with numeric bars and a real zero', () => {
  const soon = weekly({ label: '두 시간', remainingRatio: 0.12, expiryPressure: 0.2, resetsAtMs: NOW + 2 * HOUR });
  const later = weekly({ label: '주간 한도', remainingRatio: 0.84, expiryPressure: 0.9, resetsAtMs: NOW + 52 * HOUR });
  const most = weekly({ label: '다른 한도', usedRatio: 0.08, expiryPressure: 0.3 });
  const show = quotas => {
    const cards = sound(resource({ quotas }), RESOURCE);
    const { value, delta } = tiles(cards.metrics)['다 못 쓰고 남을 수 있는 한도'];
    assert.equal(cards.quotas.title, '남은 할당량');
    return [value, delta, cards.quotas.items.map(item => item.value)];
  };
  assert.deepEqual(show([soon, most, later]), ['84% 남음', '주간 한도 · 약 2일 4시간 후 초기화', [12, 92, 84]]);
  assert.deepEqual(show([later, { ...soon, expiryPressure: 0.9 }]), ['12% 남음', '두 시간 · 약 2시간 후 초기화', [84, 12]]);
  assert.deepEqual(show([soon, { ...later, remainingRatio: 0 }]), ['0% 남음', '주간 한도 · 약 2일 4시간 후 초기화', [12, 0]]);
  assert.equal(tiles(sound(resource({ quotas: [credit({ usedRatio: 1 })] }), RESOURCE).metrics)['할당량 상태'].value, '0%');
});

test('resources: with fewer than two quotas the second card is what could be tidied, and only if there is something', async () => {
  const payload = await answer({ quotas: [weekly()], backlog: BACKLOG });
  const suggested = payload.evaluation.suggestedBacklogActions;
  assert.equal(suggested.length > 0, true);
  const { actions, quotas } = sound(resource(payload), RESOURCE);
  assert.equal(quotas, undefined);
  assert.deepEqual([actions.widgetType, actions.variant, actions.title], ['diagram', 'timeline', '권장 정리 항목']);
  assert.equal(actions.items.length, Math.min(8, suggested.length));
  for (const [i, item] of actions.items.entries()) {
    assert.equal(item.status, 'pending', 'nothing was started');
    assert.equal(item.title, suggested[i].title);
    assert.match(told(item), new RegExp(`${suggested[i].count}건`));
  }

  const quiet = sound(resource(await answer()), RESOURCE);
  assert.deepEqual(Object.keys(quiet), ['metrics'], 'no quota and nothing to tidy: one card');
  assert.deepEqual([tiles(quiet.metrics)['할당량 상태'].value, tiles(quiet.metrics)['밀린 정리 항목'].value], ['관측 대기', '0건']);
});

test('resources: a machine nobody measured is waited for, never drawn as 0% or as free', async () => {
  const payload = await answer({ telemetry: { telemetryAvailable: false }, quotas: [weekly(), credit()], backlog: BACKLOG });
  assert.equal(payload.evaluation.telemetryAvailable, false);
  assert.equal(typeof payload.evaluation.headroom, 'number', 'the answer still carries a figure made of defaults');
  const { metrics } = sound(resource(payload), RESOURCE);
  const by = tiles(metrics);
  assert.deepEqual([by['로컬 여유도'].value, by['로컬 여유도'].delta], ['관측 대기', '배경 제안 보류']);
  assert.equal(by['기기 상태'].value, '관측 대기');
  assert.doesNotMatch(told([by['로컬 여유도'], by['기기 상태']]), /\d/, 'no figure at all, not even the free disk');
  assert.equal(by['다 못 쓰고 남을 수 있는 한도'].value, '75% 남음', 'what was measured is still told');

  const older = resource({ telemetry: { ...CALM, telemetryAvailable: false }, evaluation: { headroom: 0.9, recommendedConcurrency: 4 } });
  assert.equal(tiles(sound(older, RESOURCE).metrics)['로컬 여유도'].value, '관측 대기', 'the mark may also sit on the telemetry');
  assert.doesNotMatch(told(sound(resource({ ok: true, evaluation: {} }), RESOURCE)), /\d+%|\d건/, 'nothing in the answer: nothing made up');
  const pressed = await answer({ telemetry: { ...CALM, diskFreeGb: 1 } });
  assert.equal(pressed.evaluation.shouldPauseBackground, true);
  assert.equal(tiles(sound(resource(pressed), RESOURCE).metrics)['로컬 여유도'].delta, '배경 제안 보류');
});

test('resources: every quota is told once, wherever the answer keeps it, and one whose window has passed is not', async () => {
  // Only the memory side of the answer knows a quota that was written as a remaining percentage.
  const nodeOnly = await answer({ quotas: [weekly()] });
  nodeOnly.ontologyResourceNodes.push({ id: 'resource:quota:c', type: 'resource', resourceKind: 'non_perishable_quota', engineId: 'c', label: '월간 한도', capacity: { usedRatio: 0.1, remainingRatio: 0.9 } });
  assert.deepEqual(sound(resource(nodeOnly), RESOURCE).quotas.items.map(item => [item.label, item.value]), [['주간 사용량', 75], ['월간 한도', 90]]);

  const twins = await answer({ quotas: [weekly(), weekly({ engineId: 'engine-z' })] });
  assert.equal(sound(resource(twins), RESOURCE).quotas.items.length, 2, 'two engines with the same name are two quotas');
  const onTop = { ...twins, quotas: twins.evaluation.breakdown.quotas };
  assert.equal(sound(resource(onTop), RESOURCE).quotas.items.length, 2, 'the same list in a third place adds nothing');

  const many = await answer({ quotas: Array.from({ length: 11 }, (_, i) => weekly({ engineId: `e-${i}`, label: `한도 ${i + 1}` })) });
  const { quotas } = sound(resource(many), RESOURCE);
  assert.equal(quotas.items.length, 8);
  assert.match(quotas.subtitle, /11개 중 8개/);

  const passed = await answer({ quotas: [weekly(), credit()] });
  for (const quota of passed.evaluation.breakdown.quotas) if (!quota.isPaidCredit) quota.resetsAt = new Date(NOW - HOUR).toISOString();
  for (const node of passed.ontologyResourceNodes) if (node.engineId === 'engine-a') node.capacity.resetsAt = new Date(NOW - HOUR).toISOString();
  const after = sound(resource(passed), RESOURCE);
  assert.deepEqual(Object.keys(after), ['metrics']);
  assert.equal(tiles(after.metrics)['할당량 상태'].value, '40%', 'the paid credit does not run out with a window');
  assert.doesNotMatch(told(after), /주간 사용량/);

  // The same moment written as a number instead of a date.
  const raw = resetsAt => resource({ quotas: [weekly({ resetsAtMs: undefined, resetsAt })] });
  assert.equal(tiles(sound(raw(NOW - HOUR), RESOURCE).metrics)['할당량 상태'].value, '관측 대기');
  assert.match(told(sound(raw(NOW + 5 * HOUR), RESOURCE).metrics), /약 5시간 후 초기화/);
});

test('resources: only words are told of a label: no account, key, folder or made-up tidy number', async () => {
  const payload = await answer({ quotas: [weekly({ label: `주간 사용량 (${MAIL})` }), credit({ label: `크레딧 ${TOKEN}` })], backlog: BACKLOG });
  payload.evaluation.breakdown.quotas[0].label = `주간 사용량 (${MAIL})`;
  payload.evaluation.breakdown.quotas[1].label = `크레딧 ${TOKEN}`;
  payload.evaluation.explanation = `기록 ${HOME}logs/usage.json 을 읽었습니다 \u2014 여유가 있습니다.`;
  const { metrics, quotas } = sound(resource(payload), RESOURCE);
  assert.equal(quotas.items.some(item => item.label === '주간 사용량'), true);
  assert.equal(metrics.subtitle, '기록 을 읽었습니다, 여유가 있습니다.');
  for (const [written, shown] of [
    ['여유 \u2013 안정', '여유, 안정'], ['여유\u2014안정', '여유, 안정'], ['\u2013 여유', '여유'],
    ['약 3\u20135시간 후', '약 3~5시간 후'], ['3 \u2013 5시간', '3~5시간'], ['월\u2013금 사용', '월~금 사용'], ['변화 \u20135%', '변화 -5%'],
  ]) assert.equal(sound(resource({ evaluation: { explanation: written } }), RESOURCE).metrics.subtitle, shown);

  const wiki = { ...await answer(), surplusSandboxPlan: { wikiSummary: { expiredCount: 2, staleRefsCount: 1 } } };
  const tile = tiles(sound(resource(wiki), RESOURCE).metrics)['밀린 정리 항목'];
  assert.equal(tile.value, '3건');
  assert.match(told(tile), /만료 기억 2 · 오래된 참조 1/);
});

// ---- one topic ----

const makeNode = (id, label, extra = {}) => ({
  id, label, type: 'world_subject', layer: 'virtual', summary: label, aliases: [], abbreviations: {}, path: `ontology/concepts/${id}.md`,
  relations: {}, relationEdges: [], viewCells: [], subjectId: null, snapshotId: null, timeSlice: null, occurrences: [], referenceEdges: [], wikiLinks: [], body: `# ${label}`, ...extra,
});
const makeFact = (id, about, value, extra = {}) => makeNode(id, `${about} 사실`, { type: 'fact', about, subjectId: about, timeSlice: 'present', summary: value, value, body: value, ...extra });
const MINE = { humanDecision: true, decisionOwner: 'person' };
const makeGraph = (nodes, over = {}) => ({ schemaVersion: 3, windowLog: true, mapV2: true, nodes, edges: [], snapshots: [], occurrences: [], referenceEdges: [], membrainLog: [], ...over });
const clash = (a, b) => ({ id: `c-${a}-${b}`, source: a, target: b, relation: 'contradicts', kind: 'contradicts' });
const viewOf = (graph, subjectId = 'server', options = {}) => MapV2.buildOntologyWorldLoopModel(graph, { subjectId, ...options });

const serverGraph = () => makeGraph([
  makeNode('server', '회사 서버'), makeNode('server-2', '회사서버'), makeNode('release', '배포'),
  makeFact('f-gpu', 'server', 'GPU는 두 장이다', MINE),
  makeFact('f-old', 'server', '메모리는 64GB이다', { supersededBy: 'f-new' }),
  makeFact('f-new', 'server', '메모리는 128GB이다'),
  makeFact('f-bak-1', 'server', '백업은 새벽 3시다'),
  makeFact('f-bak-2', 'server', '백업은 일요일 자정이다'),
  makeFact('f-plan', 'server', '저장 장치를 늘린다', { timeSlice: 'future', time: '2027-01-03' }),
  makeFact('f-past', 'server', '처음 들여왔다', { timeSlice: 'past', time: '2025-01-03' }),
  makeFact('f-cancel', 'server', '금요일 야간 점검', { status: 'cancelled' }),
  makeFact('f-ssh', 'server-2', '접속 포트는 2222번이다'),
  makeFact('f-rel', 'release', '배포는 목요일 오후 3시다', MINE),
], { edges: [clash('f-bak-2', 'f-bak-1')] });

function subject(input) {
  const before = told(input);
  const bundle = buildOntologySubjectNativeWidgets(input, { now: NOW });
  assert.equal(told(input), before, 'the view and the graph stay as they were');
  return bundle;
}
const SUBJECT = 'ontology-subject:server';
const legacyFigures = brief => Object.fromEntries(brief.blocks.find(block => block.type === 'metrics').items.map(item => [item.label, `${item.value}${item.unit}`]));

test('one topic: the figures are the ones the older brief gave, and time runs from what is over to what is planned', () => {
  const graph = serverGraph(), hvm = viewOf(graph);
  const { metrics, timeline, ...rest } = sound(subject({ subjectId: 'server', hvm, graph }), SUBJECT);
  assert.deepEqual(rest, {});

  assert.deepEqual([metrics.widgetType, metrics.variant, metrics.title], ['chart', 'metrics', '회사 서버 · 기억 현황']);
  const old = legacyFigures(MapV2.buildSubjectVisualBrief(hvm, 'server', { graph }));
  assert.deepEqual(metrics.items.map(item => [item.label, item.value]), [
    ['활성 기억', old['활성 기억']], ['직접 확정', old['내가 확정']], ['충돌 확인', old['충돌']], ['전체 이력', old['시간 기록']], ['유사 주제', old['비슷한 주제']],
  ]);
  assert.deepEqual(metrics.items.map(item => item.value), ['6건', '1건', '2건', '8건', '1건']);
  assert.deepEqual(metrics.items.map(item => item.tone), ['primary', 'good', 'warn', 'neutral', 'warn']);

  assert.deepEqual([timeline.widgetType, timeline.variant, timeline.title], ['diagram', 'timeline', '회사 서버 · 시간 흐름']);
  const older = MapV2.buildSubjectVisualBrief(hvm, 'server', { graph }).blocks.find(block => block.type === 'timeline').items;
  assert.deepEqual(timeline.items.map(item => item.title), older.map(item => item.title), 'in the order of the older brief');
  assert.deepEqual(Object.fromEntries(timeline.items.map(item => [item.title, item.status])), {
    '처음 들여왔다': 'done', '금요일 야간 점검': 'done', '메모리는 64GB이다': 'done',
    'GPU는 두 장이다': 'active', '메모리는 128GB이다': 'active', '백업은 새벽 3시다': 'blocked', '백업은 일요일 자정이다': 'blocked', '저장 장치를 늘린다': 'pending',
  });
  const step = title => timeline.items.find(item => item.title === title);
  assert.match(step('GPU는 두 장이다').detail, /내가 확정/);
  assert.match(step('금요일 야간 점검').detail, /취소됨/);
  assert.match(step('메모리는 64GB이다').detail, /이전 값|옛 값/);
  assert.match(step('백업은 새벽 3시다').detail, /충돌/);
  assert.equal(step('저장 장치를 늘린다').time, '2027-01-03');

  assert.deepEqual(sound(buildOntologySubjectNativeWidgets(hvm, { now: NOW }), SUBJECT).metrics.items, metrics.items, 'the view alone is enough');
  const settled = serverGraph();
  settled.edges = [];
  settled.nodes = settled.nodes.filter(node => node.id !== 'server-2' && node.id !== 'f-ssh' && node.id !== 'f-gpu');
  const calm = sound(subject({ subjectId: 'server', hvm: viewOf(settled), graph: settled }), SUBJECT);
  assert.deepEqual(calm.metrics.items.map(item => [item.label, item.value, item.tone]).slice(1), [['직접 확정', '0건', 'neutral'], ['충돌 확인', '0건', 'neutral'], ['전체 이력', '7건', 'neutral']]);
});

test('one topic: with more than eight records the ones that need a look stay, and the card says it is a part', () => {
  const nodes = [makeNode('server', '회사 서버')];
  for (let i = 1; i <= 9; i += 1) nodes.push(makeFact(`p-${i}`, 'server', `지난 기록 ${i}`, { timeSlice: 'past', time: `2025-0${i}-01` }));
  nodes.push(makeFact('a', 'server', '포트는 22번'), makeFact('b', 'server', '포트는 2222번'), makeFact('n', 'server', '지금 값'), makeFact('z', 'server', '다음 계획', { timeSlice: 'future' }));
  const graph = makeGraph(nodes, { edges: [clash('a', 'b')] });
  const { metrics, timeline } = sound(subject({ subjectId: 'server', hvm: viewOf(graph), graph }), SUBJECT);
  assert.equal(tiles(metrics)['전체 이력'].value, '13건');
  assert.equal(timeline.items.length, 8);
  assert.match(timeline.subtitle, /13건 중 8건/);
  assert.deepEqual(timeline.items.map(item => item.title), ['지난 기록 6', '지난 기록 7', '지난 기록 8', '지난 기록 9', '포트는 22번', '포트는 2222번', '지금 값', '다음 계획']);
  assert.deepEqual(timeline.items.map(item => item.status), ['done', 'done', 'done', 'done', 'blocked', 'blocked', 'active', 'pending']);
});

test('one topic: no record yet but known neighbours gives a map of them, and nothing at all gives one card', () => {
  const nodes = [makeNode('server', '회사 서버'), ...Array.from({ length: 10 }, (_, i) => makeNode(`t-${i}`, `이웃 주제 ${i + 1}`))];
  const graph = makeGraph(nodes);
  const hvm = viewOf(graph);
  hvm.focusedTopic.relatedSubjects = nodes.slice(1).map((node, i) => ({ id: node.id, label: node.label, relationCount: i + 1 }));
  const { relations, timeline } = sound(subject({ subjectId: 'server', hvm, graph }), SUBJECT);
  assert.equal(timeline, undefined);
  assert.deepEqual([relations.widgetType, relations.variant, relations.title], ['diagram', 'flow', '회사 서버 · 연관 주제']);
  assert.deepEqual([relations.nodes.length, relations.edges.length], [9, 8], 'the topic and eight around it');
  assert.equal(relations.nodes[0].label, '회사 서버');
  assert.equal(relations.edges.every(edge => edge.from === relations.nodes[0].id), true);
  assert.match(relations.subtitle, /10개 중 8개/);

  const alone = makeGraph([makeNode('server', '회사 서버')]);
  const quiet = sound(subject({ subjectId: 'server', hvm: viewOf(alone), graph: alone }), SUBJECT);
  assert.deepEqual(Object.keys(quiet), ['metrics']);
  assert.match(quiet.metrics.subtitle, /아직/);
});

test('one topic: a filtered list says so, and a topic that is not the open one is refused', () => {
  const graph = serverGraph();
  const only = sound(subject({ subjectId: 'server', hvm: viewOf(graph, 'server', { filter: 'conflicts' }), graph }), SUBJECT);
  assert.equal(tiles(only.metrics)['전체 이력'].value, '2건');
  assert.match(only.metrics.subtitle, /걸러/);
  assert.equal(sound(subject({ subjectId: 'server', hvm: viewOf(graph), graph }), SUBJECT).metrics.subtitle.includes('걸러'), false);
  refused(subject({ subjectId: 'release', hvm: viewOf(graph), graph }), 'no-topic');
  refused(subject({ subjectId: 'server', hvm: { topics: [], focusedTopic: null }, graph }), 'no-topic');
  refused(subject({ subjectId: 'server', graph }), 'no-topic');
});

// ---- every topic ----

const overview = input => {
  const before = told(input);
  const bundle = buildOntologyOverviewNativeWidgets(input, { now: NOW });
  assert.equal(told(input), before, 'the view and the graph stay as they were');
  return bundle;
};
const OVERVIEW = 'ontology-overview';
const lines = matrix => matrix.rows.map(row => [row.label, ...row.cells.map(cell => cell.text)]);

test('every topic: one table, clashes first, and the figures add up to those of the older brief', () => {
  const graph = serverGraph(), hvm = viewOf(graph);
  const { matrix, ...rest } = sound(overview({ hvm, graph }), OVERVIEW);
  assert.deepEqual(rest, {});
  assert.deepEqual([matrix.widgetType, matrix.variant, matrix.title, matrix.columns], ['compare', 'matrix', '전체 기억 현황', ['활성', '확정', '충돌']]);
  assert.deepEqual(lines(matrix), [['회사 서버', '6건', '1건', '2건'], ['배포', '1건', '1건', '0건'], ['회사서버', '1건', '0건', '0건']]);
  assert.deepEqual(matrix.rows.map(row => row.recommended), [false, true, false], 'recommended: confirmed by a person and nothing clashes');
  assert.deepEqual(matrix.rows.map(row => row.cells.map(cell => cell.tone)), [['primary', 'good', 'warn'], ['primary', 'good', 'neutral'], ['primary', 'neutral', 'neutral']]);
  const old = legacyFigures(MapV2.buildOverviewVisualBrief(hvm, { graph }));
  const sum = index => matrix.rows.reduce((total, row) => total + parseInt(row.cells[index].text, 10), 0);
  assert.deepEqual([`${sum(0)}건`, `${sum(1)}건`, `${sum(2)}건`], [old['활성 기억'], old['내가 확정'], old['충돌 핫스팟']]);
  assert.equal(matrix.subtitle, '총 3개 주제 · 활성 8건');
});

test('every topic: twelve rows at most, by clashes and then by how much is remembered', () => {
  const nodes = [], edges = [];
  for (let t = 1; t <= 15; t += 1) {
    nodes.push(makeNode(`t-${t}`, `주제 ${t}`));
    for (let f = 1; f <= t; f += 1) nodes.push(makeFact(`f-${t}-${f}`, `t-${t}`, `기록 ${t} ${f}`));
  }
  edges.push(clash('f-2-1', 'f-2-2'), clash('f-5-1', 'f-5-2'), clash('f-5-3', 'f-5-2'));
  const graph = makeGraph(nodes, { edges });
  const { matrix } = sound(overview({ hvm: viewOf(graph, 't-1'), graph }), OVERVIEW);
  assert.deepEqual(matrix.rows.map(row => row.label), [5, 2, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6].map(t => `주제 ${t}`));
  assert.match(matrix.subtitle, /^총 15개 주제 · 활성 120건/);
  assert.match(matrix.subtitle, /12개/, 'and that these are not all');
});

test('every topic: what only an agent uses and the places of the system are left out, and one topic is no overview', () => {
  const graph = serverGraph();
  graph.nodes.push(
    makeNode('agent-note', '작업자 메모', { scope: { agent: 'worker' } }), makeFact('f-agent', 'agent-note', '작업자만 보는 값'),
    makeNode('place-1', '본 보드', { type: 'place' }), makeNode('machine', '로컬 컴퓨터', { type: 'resource' }),
  );
  const hvm = viewOf(graph);
  for (const [id, label] of [['agent-note', '작업자 메모'], ['place-1', '본 보드'], ['machine', '로컬 컴퓨터']]) {
    if (!hvm.topics.some(topic => topic.id === id)) hvm.topics.push({ id, label, conflictCount: 0, activeFactCount: 1 });
  }
  const { matrix } = sound(overview({ hvm, graph }), OVERVIEW);
  assert.deepEqual(matrix.rows.map(row => row.label), ['회사 서버', '배포', '회사서버']);
  assert.match(matrix.subtitle, /^총 3개 주제 · 활성 8건/);

  const single = makeGraph([makeNode('server', '회사 서버'), makeFact('f', 'server', '값')]);
  refused(overview({ hvm: viewOf(single), graph: single }), 'too-few-topics');
  const unknown = sound(overview({ hvm: viewOf(serverGraph()) }), OVERVIEW).matrix;
  assert.deepEqual(unknown.rows.map(row => [row.cells[1].text, row.recommended]), [['-', false], ['-', false], ['-', false]], 'without the graph nobody knows what was confirmed');
});

test('a fact kept under a part or a dated picture of a topic counts for that topic', () => {
  const graph = makeGraph([
    makeNode('server', '회사 서버'), makeNode('release', '배포'), makeNode('part', '전원 장치', { type: 'world_part' }),
    makeFact('f-has', 'server', '전원 장치가 있다'), makeFact('f-part', 'part', '전원은 두 개다', MINE), makeFact('f-rel', 'release', '목요일'),
  ], { edges: [{ id: 'e', source: 'f-has', target: 'part', relation: 'includes-part', kind: 'includes-part' }] });
  const hvm = viewOf(graph);
  const { matrix } = sound(overview({ hvm, graph }), OVERVIEW);
  assert.equal(legacyFigures(MapV2.buildOverviewVisualBrief(hvm, { graph }))['내가 확정'], '1건');
  assert.deepEqual(lines(matrix)[0], ['회사 서버', '2건', '1건', '0건']);

  const dated = makeGraph([
    makeNode('release', '배포'), makeNode('root', '창고 도면', { type: 'concept' }), makeFact('f-rel', 'release', '목요일'),
    makeFact('f-pic', null, '선반은 네 줄이다', { ...MINE, snapshotId: 'pic' }), makeFact('f-root', 'root', '문은 두 개다', { ...MINE, subjectId: null }),
  ], {
    snapshots: [{ snapshotId: 'pic', id: 'pic', subjectId: 'depot', label: '창고', rootRef: 'pic#1', timeSlice: 'present', status: 'active' }],
    occurrences: [{ refId: 'pic#1', id: 'pic#1', conceptId: 'root', snapshotId: 'pic', label: '창고', parentRef: null }],
  });
  const rows = lines(sound(overview({ hvm: viewOf(dated, 'depot'), graph: dated }), OVERVIEW).matrix);
  assert.deepEqual(rows.find(([label]) => label === '창고'), ['창고', '2건', '2건', '0건']);

  // The fact that tied the part to the topic may not be told: nothing may be counted by way of it.
  graph.prohibitions = ['f-has'];
  const parted = lines(sound(overview({ hvm: viewOf(graph), graph }), OVERVIEW).matrix);
  assert.deepEqual(parted.find(([label]) => label === '회사 서버'), ['회사 서버', '0건', '0건', '0건']);
  assert.deepEqual(parted.find(([label]) => label === '전원 장치'), ['전원 장치', '1건', '1건', '0건']);
});

// ---- what must never be told ----

const SECRET_FACT = '금고 번호는 칠칠구구', SECRET_TOPIC = '비공개 금고';
const secretGraph = () => {
  const graph = serverGraph();
  graph.nodes.push(
    makeFact('f-secret', 'server', SECRET_FACT), makeNode('vault', SECRET_TOPIC), makeFact('f-vault', 'vault', '금고 위치는 지하'),
    makeFact('f-tied', 'server', '금고 여는 사람은 둘이다', { aboutConceptId: 'vault' })); // told of the server, but about the vault
  return graph;
};
const mark = change => graph => { for (const id of ['f-secret', 'vault']) Object.assign(graph.nodes.find(node => node.id === id), change); };
const listed = (name, wrap = id => id) => graph => { graph[name] = ['f-secret', 'vault'].map(wrap); };
const logged = make => graph => { graph.membrainLog = ['f-secret', 'vault'].map((id, i) => ({ changeId: `x${i}`, at: '2026-12-01T00:00:00Z', ...make(id) })); };
const FORBIDDEN = {
  ...Object.fromEntries(['prohibited', 'forbidden', 'forbid', 'doNotRemember'].map(key => [`${key}: true`, mark({ [key]: true })])),
  ...Object.fromEntries(['prohibited', 'forbidden', 'do_not_remember', 'PROHIBITED'].map(status => [`status ${status}`, mark({ status })])),
  ...Object.fromEntries(['forbid', 'prohibit', 'never', 'do_not_remember'].map(memoryPolicy => [`policy ${memoryPolicy}`, mark({ memoryPolicy })])),
  ...Object.fromEntries(['prohibition', 'memory_forbid', 'do_not_remember'].map(kind => [`kind ${kind}`, mark({ kind })])),
  'prohibitions, ids': listed('prohibitions'),
  'tombstones, factId': listed('tombstones', factId => ({ factId })),
  'doNotRemember, nodeId': listed('doNotRemember', nodeId => ({ nodeId })),
  'forbidRules, targetId': listed('forbidRules', targetId => ({ targetId })),
  'prohibitions, with a prefix': listed('prohibitions', id => `ontology:${id}`),
  'log, targetId': logged(targetId => ({ kind: 'memory_forbid', targetId })),
  'log, changed record': logged(key => ({ kind: 'person_edit', provenance: { prohibited: true }, changes: [{ collection: 'nodes', key }] })),
};
// Marks the map does not know (yet) but that other parts of the app treat the same way.
const ALSO_FORBIDDEN = {
  ...Object.fromEntries(['tombstoned', 'deleted', 'forgotten', 'erased', 'private', 'isPrivate', 'sensitive', 'secret'].map(key => [`${key}: true`, mark({ [key]: true })])),
  ...Object.fromEntries(['tombstoned', 'forbid', 'deleted', 'forgotten', 'erased', 'private', 'Sensitive', 'secret'].map(status => [`status ${status}`, mark({ status })])),
  'visibility private': mark({ visibility: 'private' }),
};

test('what must not be remembered is not told, however it was marked, also when the view handed in still has it', () => {
  const words = [SECRET_FACT, SECRET_TOPIC, '금고'];
  const open = secretGraph(), stale = viewOf(open), staleVault = viewOf(open, 'vault');
  assert.equal(told(stale).includes(SECRET_FACT) && told(stale).includes(SECRET_TOPIC), true, 'the view of before has both');
  const bare = clone(stale);
  Object.assign(bare.focusedTopic, { slices: [], nearDuplicatePeers: [{ id: 'vault', topicId: 'vault', label: SECRET_TOPIC }], relatedSubjects: [{ id: 'vault', label: SECRET_TOPIC, relationCount: 1 }, { id: 'release', label: '배포', relationCount: 1 }] });
  assert.equal(told([subject({ subjectId: 'server', hvm: bare, graph: open })]).split(SECRET_TOPIC).length > 2, true, 'and would tell of it as a neighbour and as a twin');
  for (const [name, apply] of Object.entries({ ...FORBIDDEN, ...ALSO_FORBIDDEN })) {
    const graph = secretGraph();
    apply(graph);
    const one = subject({ subjectId: 'server', hvm: stale, graph }), every = overview({ hvm: stale, graph });
    const beside = subject({ subjectId: 'server', hvm: bare, graph });
    kept([one, every, beside], words);
    assert.deepEqual(sound(beside, SUBJECT).relations.nodes.map(node => node.label), ['회사 서버', '배포'], name);
    assert.equal(tiles(sound(one, SUBJECT).metrics)['활성 기억'].value, '6건', `${name}: nor counted`);
    assert.deepEqual(sound(every, OVERVIEW).matrix.rows.map(row => row.label), ['회사 서버', '배포', '회사서버'], name);
    const asked = subject({ subjectId: 'vault', hvm: staleVault, graph });
    refused(asked, 'no-topic');
    assert.deepEqual(asked, subject({ subjectId: 'nowhere', hvm: staleVault, graph }), `${name}: the refusal does not say there was one`);
  }
  // The same ones the map itself takes out, so that the two sets of rules cannot drift apart unseen.
  for (const [name, apply] of Object.entries(FORBIDDEN)) {
    const graph = secretGraph();
    apply(graph);
    const left = MapV2.filterProhibitedGraph(graph).nodes.map(node => node.id);
    assert.deepEqual(['f-secret', 'vault', 'f-vault', 'f-tied'].filter(id => left.includes(id)), [], name);
    assert.equal(left.includes('f-gpu'), true);
  }
  // Marks on the entry itself count too, with no graph at hand.
  const lone = clone(viewOf(secretGraph()));
  for (const slice of lone.focusedTopic.slices) for (const entry of slice.entries) if (['f-secret', 'f-tied'].includes(entry.factId)) entry.memoryPolicy = 'forbid';
  lone.topics.find(topic => topic.id === 'vault').prohibited = true;
  kept([subject({ subjectId: 'server', hvm: lone }), overview({ hvm: lone })], words);
  // An entry may go by its id alone.
  const byId = clone(viewOf(secretGraph()));
  for (const slice of byId.focusedTopic.slices) for (const entry of slice.entries) { entry.id = entry.factId; delete entry.factId; delete entry.itemKey; }
  assert.equal(told(subject({ subjectId: 'server', hvm: byId })).includes(SECRET_FACT), true);
  kept([subject({ subjectId: 'server', hvm: byId, graph: { prohibitions: ['f-secret', 'f-tied', 'vault'] } })], words);
  // What may be told stays: a mark that is off, and words that only look like one.
  const free = secretGraph();
  Object.assign(free.nodes.find(node => node.id === 'f-secret'), { deleted: false, private: null, isPrivate: false, sensitive: 0, visibility: 'public', status: 'active' });
  assert.equal(told(subject({ subjectId: 'server', hvm: viewOf(free), graph: free })).includes(SECRET_FACT), true);
});

test('every topic: a graph without its records says nothing of what was confirmed, but what it forbids still holds', () => {
  const hvm = viewOf(secretGraph());
  const confirmed = graph => sound(overview({ hvm, graph }), OVERVIEW).matrix.rows.map(row => [row.label, row.cells[1].text, row.recommended === true]);
  for (const graph of [undefined, null, {}, { nodes: null }, { nodes: {} }]) {
    assert.deepEqual([...new Set(confirmed(graph).map(row => row[1]))], ['-'], told({ graph }));
    assert.equal(confirmed(graph).some(row => row[2]), false, 'nor is any topic recommended for it');
    assert.equal(confirmed(graph).length, 4);
  }
  for (const name of ['prohibitions', 'tombstones', 'doNotRemember', 'forbidRules']) {
    const rows = confirmed({ [name]: ['vault'] });
    assert.deepEqual([rows.length, rows.some(row => row[0] === SECRET_TOPIC), rows[0][1]], [3, false, '-'], name);
  }
});

test('no raw id, folder, file or key gets into a card, whichever field carries it', () => {
  const graph = makeGraph([
    makeNode(FACT_KEY, `운송 관리 ${UUID}`), makeNode('other', `${HOME}업무 문서/운임 계약.pdf`), makeNode('third', '창고'),
    makeFact('f-1', FACT_KEY, `근거는 ${HOME}업무 문서/운임 계약.pdf 이다`),
    makeFact('f-2', FACT_KEY, `연결 키: ${TOKEN}`, { time: UUID }),
    makeFact('f-3', FACT_KEY, `비밀번호: hunter-two-2`, { timeSlice: 'future' }),
    makeFact('f-4', FACT_KEY, `${FACT_KEY} 참고`),
    makeFact('f-5', 'other', '값'),
  ]);
  const hvm = viewOf(graph, FACT_KEY), raw = new Map(graph.nodes.map(node => [node.id, node]));
  // The map hides part of this by itself. Here every field carries what it was written with.
  hvm.focusedTopic.label = raw.get(FACT_KEY).label;
  for (const topic of hvm.topics) topic.label = raw.get(topic.id).label;
  for (const entry of hvm.focusedTopic.slices.flatMap(slice => slice.entries)) {
    Object.assign(entry, { title: raw.get(entry.factId).value, asOfLine: `${HOME}메모.txt 기준 ${UUID}`, provenance: { whenLabel: UUID, originLine: TOKEN }, bodyText: TOKEN });
  }
  const one = subject({ subjectId: FACT_KEY, hvm, graph });
  const again = buildOntologySubjectNativeWidgets({ subjectId: FACT_KEY, hvm, graph }, { now: NOW });
  assert.equal(one.bundleKey, again.bundleKey, 'the card is found again to be renewed');
  assert.match(one.bundleKey, /^ontology-subject:[A-Za-z0-9._-]{1,48}$/);
  const { metrics, timeline } = sound(one, one.bundleKey);
  assert.equal(metrics.title, '운송 관리 · 기억 현황');
  assert.equal(timeline.items.length, 4, 'a record whose words were all taken away still has its place');
  assert.equal(timeline.items.some(item => item.title === '근거는 이다'), true);
  const every = overview({ hvm, graph });
  assert.equal(sound(every, OVERVIEW).matrix.rows.some(row => row.label === '이름 없는 주제'), true);
  kept([one, every], ['운임 계약', 'hunter-two-2', '업무 문서']);
  const other = MapV2.buildOntologyWorldLoopModel(makeGraph([makeNode('x-1', '하나'), makeFact('f', 'x-1', '값')]), { subjectId: 'x-1' });
  assert.notEqual(buildOntologySubjectNativeWidgets(other, { now: NOW }).bundleKey, one.bundleKey);
});

test('ordinary words are left alone: dates, fractions, slashes and web addresses', () => {
  const plain = ['읽기/쓰기 권한은 3/4명', '2026-12-10 오전 9:30 출발', '안내는 https://example.com/guide/start 참고', '운임 1,200원 (부가세 별도)', '암호화 방식은 표준을 쓴다', 'API는 /v1/state 를 부른다', '비율은 1:2:3'];
  const graph = makeGraph([makeNode('server', '회사 서버'), ...plain.map((text, i) => makeFact(`f-${i}`, 'server', text))]);
  const { timeline } = sound(subject({ subjectId: 'server', hvm: viewOf(graph), graph }), SUBJECT);
  assert.deepEqual(timeline.items.map(item => item.title).sort(), [...plain].sort());
  const paths = ['C:\\Users\\someone\\문서\\표.xlsx', '~/Documents/표.xlsx', '/var/folders/ab/cd.txt', `file://${HOME}a.txt`, '\\\\server\\share\\표.xlsx', `"${HOME}내 문서/새 표.xlsx"`, `자료:${HOME}표.xlsx`];
  for (const path of paths) {
    const { title } = sound(buildNativeWidgetsFromLegacyBrief({ version: 2, title: '표', blocks: [{ type: 'timeline', items: [{ title: `위치 ${path} 확인` }] }] }, { now: NOW }), 'legacy-brief:'.concat(keyOf('표'))).timeline.items[0];
    assert.doesNotMatch(title, /[\\~]|표\.xlsx|a\.txt|cd\.txt|문서/, path);
    assert.match(title, /^위치/);
  }
});

const step = text => buildNativeWidgetsFromLegacyBrief({ title: '표', blocks: [{ type: 'timeline', items: [{ title: text }] }] }, { now: NOW }).widgets?.[0].spec.items[0].title ?? '';

test('names that only look like a key or an inner id stay whole', () => {
  for (const name of [
    'egdesk-brief-mcp-core', 'egdesk-real-engine-check 통과', 'desk-authoring-plus 배포', 'task-scheduler-service', 'disk-cleanup-policy 정리', 'risk-assessment-report',
    'desk_test_environment', 'task_live_dashboard', 'EGDESK-BRIEF-MCP-CORE', 'Desk-authoring-plus',
    'SK-sample-contract 검토', 'SK-Partner-meeting-2026', 'basic information 정리', 'See basic information.', 'SK-sample-contract.', 'Basic authentication 방식', 'AsiaPacificLogistics 견적', 'Aizanoi-travel-guide-2026',
    'fact-check-2026 회의', 'job-interview-2026', 'log-analysis-2026', 'node-exporter-v2 설치', 'ref-number-12 확인', 'conf-2026 참석', 'ref-2026122601 입금', 'turn-key-project-3',
  ]) assert.equal(step(name), name);
});

test('the inner ids of the memory are not told, in whichever of their shapes', () => {
  const hex = UUID.replaceAll('-', '');
  for (const id of [`chg-${hex.slice(0, 16)}`, `prop-${hex.slice(0, 12)}`, 'prop-abcdef012345', `dream-${hex.slice(0, 24)}`, `fact-${hex}`, `fact-${hex}-2`, `job-${UUID}`, `ans-${UUID}`, 'turn-1765346400000', 'snap-mfx12ab9k']) {
    assert.equal(step(`${id} 참고`), '참고', id);
    assert.equal(step(id), '', id);
  }
  for (const id of ['log-12', 'turn-3', 'ans-turn-3']) assert.equal(step(id), '', id);
});

test('a key is hidden in capitals and in small letters alike', () => {
  const run = 'Q7w8'.repeat(6), user = 'dXNlcjpw' + 'YXNzMTIzNA==';
  const pem = ['-----BEGIN RSA PRIVATE', 'KEY-----'].join(' ');
  for (const [front, secret] of [
    ['Bearer ', run], ['Bearer ', 'only-plain-words'], ['Basic ', user], ['sk-', run], ['sk-proj-', run], ['sk_live_', run], ['pk_test_', run], ['rk_live_', run], ['ghp_', run], ['github_pat_', run],
    ['glpat-', run], ['xoxb-', run], ['AIza', run], ['AKIA', 'Q7W8'.repeat(4)], ['AKIA', 'QWER'.repeat(4)], ['ASIA', 'Q7W8'.repeat(4)], ['ya29.', run], ['eyJ', `${run}.${run}.${run}`], [`${pem} `, run],
  ]) {
    for (const written of [front + secret, front.toLowerCase() + secret, front.toUpperCase() + secret, (front + secret).toLowerCase(), (front + secret).toUpperCase()]) {
      for (const text of [`키 ${written} 저장`, `키:${written}`, `키는${written}`]) {
        assert.equal(step(text).toLowerCase().includes(secret.toLowerCase().slice(0, 6)), false, text);
        assert.match(step(text), /\[REDACTED\]/, text);
      }
    }
  }
  assert.equal(step(`키 SK-${'ABCDEFGH'.repeat(3)}`), '키 [REDACTED]', 'letters alone, but no word is that long');
});

test('a key is not told in part where a very long text is cut', () => {
  const secret = 'abcdefghijkl12345678';
  for (const [front, back = ''] of [['sk-'], ['Bearer '], ['password='], ['비밀번호: "가 '], ['db://user:', '@host/x']]) {
    for (const [pad, before] of [[' ', ''], ['\u0000', ''], ['\u200b', ''], ['\n', '가'], [' ', '가'], ['\u200b', '가 '], ['\ud800', '가 '], ['0'.repeat(32), ''], ['0', ''], ['0 ', ''], ['가', ''], ['가 ', ''], [`${HOME}a.txt `, '']]) {
      for (let length = 3960; length <= 4004; length += 1) {
        const text = `${before}${pad.repeat(Math.ceil(length / pad.length)).slice(-length)}${front}${secret}${back}`;
        assert.equal(step(text).includes('abcd'), false, `${front} after ${length} of ${told(pad)}`);
      }
    }
  }
  assert.equal(step(`${' '.repeat(5000)}배차 회의`), '배차 회의', 'what is not seen takes no room');
  assert.match(step('가'.repeat(5000)), /^가{60,}…$/, 'a long text is still told');
});

test('the name of a secret may stay, what it is may not', () => {
  const hidden = 'hunter-22-two';
  for (const text of [`와이파이비밀번호: ${hidden}`, `비밀번호는 ${hidden} 이다`, `password=${hidden}`, `API 키: "${hidden}"`, `db://user:${hidden}@host/x`, `Bearer ${hidden}`, `sk-${hidden}`, `PASSWORD: ${hidden}`, `비밀번호: "열쇠 ${hidden}`]) {
    assert.equal(step(text).includes(hidden), false, text);
    assert.match(step(text), /\[REDACTED\]/);
  }
  assert.equal(step('비밀번호는 90일마다 바꾼다'), '비밀번호는 90일마다 바꾼다');
});

// ---- a brief made the older way ----

const keyOf = title => buildNativeWidgetsFromLegacyBrief({ title, blocks: [{ type: 'metrics', items: [{ label: '가', value: '1' }] }] }, { now: NOW }).bundleKey.replace('legacy-brief:', '');

test('a brief made the older way becomes one or two cards with the same figures and steps', async () => {
  const graph = serverGraph(), hvm = viewOf(graph);
  for (const brief of [MapV2.buildSubjectVisualBrief(hvm, 'server', { graph }), MapV2.buildOverviewVisualBrief(hvm, { graph })]) {
    const before = told(brief);
    const bundle = buildNativeWidgetsFromLegacyBrief(brief, { now: NOW });
    assert.equal(told(brief), before);
    const cards = sound(bundle, bundle.bundleKey);
    assert.match(bundle.bundleKey, /^legacy-brief:[A-Za-z0-9._-]{1,48}$/);
    assert.deepEqual(Object.fromEntries(cards.metrics.items.map(item => [item.label, item.value])), legacyFigures(brief));
    assert.equal(bundle.widgets.length, 2);
  }
  const { metrics, timeline } = Object.fromEntries(buildNativeWidgetsFromLegacyBrief(MapV2.buildSubjectVisualBrief(hvm, 'server', { graph }), { now: NOW }).widgets.map(w => [w.nativeBriefKey.split(':').at(-1), w.spec]));
  assert.deepEqual(metrics.items.map(item => item.tone), ['primary', 'good', 'warn', 'primary', 'warn']);
  assert.deepEqual([...new Set(timeline.items.map(item => item.status))].sort(), ['active', 'blocked', 'done', 'pending']);
});

test('a brief made the older way: relations, a checklist, and nothing that could be shown', () => {
  const flow = { type: 'flow', title: '관계', nodes: [{ id: UUID, label: '가', tone: 'warning', sublabel: '3건' }, { id: 'b', label: '나', tone: 'success' }, { id: 'c', label: '' }], edges: [{ from: UUID, to: 'b', label: '연결' }, { from: 'b', to: 'c' }, { from: 'b', to: 'nowhere' }] };
  const list = { type: 'checklist', title: '할 일', items: [{ label: '정리', status: 'todo' }, { label: '검토', status: 'in-progress' }, { label: '끝', status: 'done', detail: '어제' }, { label: '막힘', status: 'warn' }] };
  const turn = blocks => { const bundle = buildNativeWidgetsFromLegacyBrief({ version: 2, title: '요약', blocks }, { now: NOW }); return sound(bundle, `legacy-brief:${keyOf('요약')}`); };
  const { relations } = turn([flow, list]);
  assert.deepEqual(relations.nodes.map(node => [node.label, node.tone]), [['가', 'warn'], ['나', 'good']]);
  assert.equal(relations.edges.length, 1);
  assert.deepEqual(turn([list]).checklist.items.map(item => [item.title, item.status]), [['정리', 'pending'], ['검토', 'active'], ['끝', 'done'], ['막힘', 'blocked']]);
  const figure = (value, unit) => turn([{ type: 'metrics', items: [{ label: '값', value, unit }] }]).metrics.items[0].value;
  assert.deepEqual([figure(20, '건'), figure(20, ''), figure(20, TOKEN), figure(20, `건 ${TOKEN}`), figure(20, '킬로와트시 (추정)')], ['20건', '20', '20', '20', '20킬로와트시 (…']);
  for (const nothing of [{ version: 2, title: '요약', blocks: [] }, { title: '요약' }, { title: '요약', blocks: [{ type: 'hero', headline: '큰 글씨' }, null, { type: 'metrics', items: 'x' }] }]) {
    refused(buildNativeWidgetsFromLegacyBrief(nothing, { now: NOW }), 'no-blocks');
  }
});

// ---- the module, the switch, and what stays ----

test('what makes no sense is refused in words, never thrown', () => {
  const trap = new Proxy({}, { get() { throw new Error('no'); }, has() { throw new Error('no'); }, ownKeys() { throw new Error('no'); } });
  for (const build of [buildResourceUtilizationNativeWidgets, buildOntologySubjectNativeWidgets, buildOntologyOverviewNativeWidgets, buildNativeWidgetsFromLegacyBrief]) {
    for (const input of [undefined, null, 7, 'text', [], trap]) {
      const result = build(input, { now: NOW });
      assert.equal(result.ok, false);
      assert.deepEqual(Object.keys(result), ['ok', 'reason', 'error']);
    }
    assert.equal(build().ok, false);
    assert.equal(build(null, null).ok, false);
  }
  const odd = resource({ evaluation: { headroom: 'NaN', breakdown: { quotas: [null, 7, { label: '가' }, { label: '나', remainingRatio: Infinity }] }, suggestedBacklogActions: [null, { title: 7 }] }, telemetry: { cpuPct: -5, memUsedRatio: '0.2' } });
  assert.deepEqual(sound(odd, RESOURCE).metrics.items.map(item => item.value), ['관측 대기', '관측 대기', '관측 대기', '관측 대기']);
});

test('the module stands alone: one import, nothing of the browser, no timer and no markup', () => {
  const source = readFileSync(at('overlay/resources/EGDeskNativeBriefBuilders.sys.mjs'), 'utf8');
  assert.deepEqual([...source.matchAll(/^import .*$/gm)].map(match => match[0]), ["import { validateVisualWidgetSpec } from './EGDeskVisualWidgets.sys.mjs';"]);
  assert.doesNotMatch(source, /\bimport\s*\(|\b(?:window|document|globalThis|Services|ChromeUtils|Components|Cc|Ci|Cu|navigator|localStorage|fetch|process|require)\b/);
  assert.doesNotMatch(source, /\b(?:setTimeout|setInterval|clearTimeout|requestAnimationFrame|queueMicrotask)\b|innerHTML|outerHTML|insertAdjacentHTML|\beval\b|\bFunction\s*\(|instanceof/);
  assert.doesNotMatch(source, /[\u2013\u2014]|\p{Extended_Pictographic}/u);
});

test('the switch: the screen hears of it only when it is exactly on', () => {
  const bridge = readFileSync(at('helper/codex-bridge-server.mjs'), 'utf8');
  const said = bridge.split('\n').map(line => line.trim()).filter(line => line.includes('process.env.EGDESK_DESK_AUTHORING_PLUS'));
  assert.deepEqual(said, ["...(process.env.EGDESK_DESK_AUTHORING_PLUS === 'on' ? { deskAuthoringPlus: true } : {}),"]);
  const capability = env => new Function('process', `return { ${said[0]} };`)({ env });
  assert.deepEqual(capability({}), {});
  for (const value of ['', 'off', '0', 'false', '1', 'true', 'ON', ' on ']) assert.deepEqual(capability({ EGDESK_DESK_AUTHORING_PLUS: value }), {}, `value "${value}"`);
  assert.deepEqual(capability({ EGDESK_DESK_AUTHORING_PLUS: 'on' }), { deskAuthoringPlus: true });
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(flag => flag === 'EGDESK_DESK_AUTHORING_PLUS').length, 1);
});

test('the older Visual Brief is all still there: its files, its routes and its switch', () => {
  for (const name of [
    'overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs', 'overlay/resources/EGDeskBriefRenderer.sys.mjs', 'overlay/resources/EGDeskBriefSchema.sys.mjs', 'overlay/resources/EGDeskVisualBriefHost.sys.mjs',
    'helper/egdesk-brief-mcp-core.mjs', 'helper/egdesk-brief-mcp-stdio.mjs', 'helper/egdesk-brief-store.mjs', 'helper/egdesk-brief-http.mjs', 'helper/egdesk-brief-schema.mjs',
    'scripts/egdesk-brief-cli.mjs', 'docs/skills/egdesk-visual-brief/SKILL.md',
  ]) assert.equal(existsSync(at(name)), true, name);
  const bridge = readFileSync(at('helper/codex-bridge-server.mjs'), 'utf8');
  assert.match(bridge, /createVisualBriefHttpHandler\(/);
  assert.match(bridge, /isDefaultOnFlag\(process\.env\.EGDESK_VISUAL_BRIEF\) \? \{ visualBrief: true \}/);
  assert.match(readFileSync(at('helper/resource-utilization.mjs'), 'utf8'), /'\/v1\/resource-utilization\/brief'/);
});
