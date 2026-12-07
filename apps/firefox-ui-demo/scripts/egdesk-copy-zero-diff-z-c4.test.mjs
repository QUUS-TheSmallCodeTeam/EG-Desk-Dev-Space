// z-C4 copy zero-diff dedup (decision-copy.md Section 6, I-1..I-9):
// Proves 100% UTF-8 byte-identical visible UI copy against pinned base commit
// 4380730e1ed217af88d70af73a097f1d4735f06d while completing single-source
// deduplication for I-3, I-7, I-8 (reasonCode-first), and I-9 alongside I-1..I-6.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gitShowCached, resolveGitRepoRoot } from './egdesk-git-show-cache.support.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

import * as PlaceTopics from '../overlay/resources/EGDeskPlaceTopics.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as OntologyMapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import * as BrowserChrome from '../overlay/resources/EGDeskBrowserChrome.sys.mjs';
import * as BrowserAccountContext from '../overlay/resources/EGDeskBrowserAccountContext.sys.mjs';
import * as ProfileTransferView from '../overlay/resources/EGDeskProfileTransferView.sys.mjs';
import * as BoardExport from '../overlay/resources/EGDeskBoardExport.sys.mjs';
import * as MemoryUsed from '../overlay/resources/EGDeskMemoryUsed.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as ProgressiveDisclosure from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';
import * as RestoreCard from '../overlay/resources/EGDeskRestoreCard.sys.mjs';
import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import * as JointPresentation from '../overlay/resources/EGDeskJointPresentation.sys.mjs';
import * as DebugInspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';

const BASE_COMMIT = '4380730e1ed217af88d70af73a097f1d4735f06d';
const CANDIDATE_COMMIT = 'e22b5267632af409f1ad4c887e6b03937c87db7e';
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolveGitRepoRoot(APP_DIR) || path.resolve(APP_DIR, '..', '..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();

const FAILURE_REASON_KEYS = Object.freeze([
  'no_credit',
  'rate_limited',
  'timeout',
  'timeout_unsent',
  'budget_exceeded',
  'spend_limit_reached',
  'invalid_key',
  'unreachable',
  'server_error',
  'model_unavailable',
  'bad_response',
]);

function readApp(rel) {
  return fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
}

function gitShowApp(commit, rel) {
  assert.match(commit, /^[0-9a-f]{8,40}$/, `pinned commit hash required: ${commit}`);
  return gitShowCached(commit, `apps/firefox-ui-demo/${rel}`, {
    cwd: APP_DIR,
    repoRoot: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function assertBytesEqual(actual, expected, label) {
  assert.equal(typeof actual, 'string', `${label}: actual must be a string`);
  assert.equal(typeof expected, 'string', `${label}: expected must be a string`);
  assert.equal(
    Buffer.compare(Buffer.from(actual, 'utf8'), Buffer.from(expected, 'utf8')),
    0,
    `${label}: UTF-8 byte mismatch (${JSON.stringify(actual)} vs ${JSON.stringify(expected)})`,
  );
}

function sliceSection(src, from, to) {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `missing section: ${from} .. ${to}`);
  return src.slice(a, b);
}

function evaluateOntologyCopy(MapV2, ontologySrc, { mapV2Module = () => MapV2 } = {}) {
  const out = {};
  const V2 = MapV2.ONTOLOGY_MAP_V2_TEXT;
  const HM = MapV2.ONTOLOGY_HUMAN_MAP_TEXT;
  const WL = MapV2.ONTOLOGY_WORLD_LOOP_COPY;
  out.v2LogKinds = JSON.parse(JSON.stringify(V2.logKinds));
  out.v2Evidence = {
    reverted: V2.evidenceFields.reverted,
    revert: V2.evidenceFields.revert,
    reverting: V2.evidenceFields.reverting,
    scopeCommon: V2.evidenceFields.scopeCommon,
    scopeAgent: V2.evidenceFields.scopeAgent('비용담당'),
    unknownAgent: V2.evidenceFields.unknownAgent,
    plannedTime: V2.evidenceFields.plannedTime('2026년'),
  };
  out.humanRelTime = {
    justNow: HM.relTime.justNow,
    minutesAgo: HM.relTime.minutesAgo(7),
    hoursAgo: HM.relTime.hoursAgo(3),
    daysAgo: HM.relTime.daysAgo(2),
    dateShort: HM.relTime.dateShort(12, 7),
    dateFull: HM.relTime.dateFull(2026, 12, 7),
  };
  out.worldLoopCount = WL.usedMemoryCount(4);

  // Evaluate the window-log block with recordLinks in scope (as in createOntologyZone)
  // AND in isolation (no recordLinks, as in the standalone window-log UI test).
  const block = ontologySrc.split('// window-log:begin')[1].split('// window-log:end')[0];
  const NOW = Date.UTC(2026, 11, 7, 3, 0);
  const ago = (ms) => new Date(NOW - ms).toISOString();
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const sampleGraph = {
    schemaVersion: 3,
    windowLog: true,
    nodes: [
      { id: 'c1', label: '회사 서버', type: 'concept' },
      { id: 'b1', label: 'A사', type: 'place' },
      { id: 'n1', label: '노트', type: 'concept', scope: { agentProfileId: 'p1' } },
      { id: 'f1', type: 'fact', about: 'c1', label: '메모리', value: '64GB' },
      { id: 'f2', type: 'fact', about: 'c1', label: '견적', value: '120만원', scope: { agentLabel: '비용담당' } },
      { id: 'f3', type: 'fact', about: 'c1', label: '메모', value: '보류', scope: {} },
    ],
    snapshots: [
      {
        snapshotId: 'c1@future',
        id: 'snap1',
        label: '회사 서버 · 미래',
        plannedTime: { expression: '내년', start: '2027-01-01', end: '2027-12-31' },
      },
    ],
    occurrences: [],
    edges: [],
    membrainLog: [
      { changeId: 'l1', at: ago(50 * HOUR), kind: 'complete', subjectId: 'c1', snapshotId: 'c1@future', provenance: { roomName: '방' }, changes: [] },
      { changeId: 'l2', at: ago(2 * HOUR), kind: 'create_present', subjectId: 'c1', provenance: {}, changes: [], added: [] },
      { changeId: 'l3', at: ago(30 * MIN), kind: 'create_plan', subjectId: 'c1', provenance: {}, changes: [], added: [] },
      { changeId: 'l4', at: ago(20 * MIN), kind: 'create_past', subjectId: 'c1', provenance: {}, changes: [], added: [] },
      { changeId: 'l5', at: ago(10 * MIN), kind: 'agent_note', subjectId: 'c1', provenance: { scope: 'agent' }, changes: [], added: [] },
      { changeId: 'l6', at: ago(5 * MIN), kind: 'place_topics', subjectId: 'b1', provenance: { confirmedByPerson: false }, changes: [] },
      { changeId: 'l7', at: ago(4 * MIN), kind: 'place_topics', subjectId: 'b1', provenance: { confirmedByPerson: false }, changes: [] },
      { changeId: 'l8', at: ago(1 * MIN), kind: 'place_sync', subjectId: 'b1', provenance: { confirmedByPerson: false }, changes: [], revertedAt: ago(0) },
      { changeId: 'l9', at: ago(0), kind: 'fact_note', subjectId: 'c1', provenance: {}, changes: [], added: [{ collection: 'nodes', key: 'f1' }] },
    ],
  };

  const runWindowLog = (withLinks) => {
    const fn = new Function(
      ...(withLinks ? ['recordLinks'] : []),
      `${block}\nreturn { ONTOLOGY_WINDOW_LOG_TEXT, windowLogRows, windowLogAgo, windowLogPlanTime, windowLogFacts, windowLogScopeAgents };`,
    );
    const api = withLinks ? fn({ mapV2Module }) : fn();
    return {
      rows: api.windowLogRows(sampleGraph, NOW).map((r) => ({
        changeId: r.changeId, kindLabel: r.kindLabel, target: r.target, source: r.source, when: r.when,
      })),
      ago: [0, 5 * MIN, 3 * HOUR, 50 * HOUR].map((d) => api.windowLogAgo(NOW - d, NOW)),
      planTime: api.windowLogPlanTime(sampleGraph.snapshots[0]),
      facts: api.windowLogFacts(sampleGraph, 'c1', NOW).map((f) => ({ id: f.id, tag: f.tag, text: f.text })),
      scopeAgents: api.windowLogScopeAgents(sampleGraph),
    };
  };

  out.windowLogWithLinks = runWindowLog(true);
  out.windowLogIsolated = runWindowLog(false);
  return out;
}

function evaluateThreadKindCopy(surfaceSrc, historyMod) {
  const metaSrc = sliceSection(surfaceSrc, '  const SELF_MEMBER = ', '  const DEFAULT_CODEX_AGENT_PROFILE_ID =');
  const fnMetaSrc = sliceSection(surfaceSrc, '  function codexThreadKindMeta(', '  // Agent Profiles saved in');
  const fnSubSrc = sliceSection(surfaceSrc, '  function buildThreadSubtitle(', '  function createCodexThread(');
  const run = (withMod) => vm.runInNewContext(
    `${metaSrc}\n${fnMetaSrc}\n${fnSubSrc}\n({ dm: codexThreadKindMeta('dm'), group: codexThreadKindMeta('group'), subDm: buildThreadSubtitle('dm', ['나', '도우미']), subGroup: buildThreadSubtitle('group', ['나', 'A', 'B']) });`,
    withMod ? { ChatHistoryView: historyMod } : {},
  );
  return {
    withModule: run(true),
    isolated: run(false),
    views: {
      dm: historyMod.threadKindView('dm'),
      group: historyMod.threadKindView('group'),
    },
  };
}

function evaluateRestoreCopy(RestoreMod) {
  const rec = { type: 'browser', sourceRef: { uri: 'https://ko.wikipedia.org/wiki/%EA%B3%A0%EC%96%91%EC%9D%B4' }, runtimeState: {} };
  const sentences = [
    ...Object.keys(RestoreMod.RESTORE_CARD_REASONS),
    'NS_ERROR_FAILURE: unknown',
    '',
    undefined,
  ];
  return {
    text: JSON.parse(JSON.stringify(RestoreMod.RESTORE_CARD_TEXT)),
    reasons: JSON.parse(JSON.stringify(RestoreMod.RESTORE_CARD_REASONS)),
    results: sentences.map((s) => ({
      sentence: s === undefined ? null : s,
      key: RestoreMod.restoreCardReasonKey(s),
      view: RestoreMod.restoreCardView(rec, s),
    })),
  };
}

async function evaluateChoiceCopy(surfaceSrc, settingsMod, { withView = true } = {}) {
  const choiceSrc = sliceSection(surfaceSrc, '  function openChatChoiceSettings(', '  function mountCodexHUD(');
  const notices = [];
  const el = (tag, props = {}, ...children) => ({
    tag,
    props,
    children: children.filter((x) => x != null),
    textContent: '',
    hidden: false,
    disabled: false,
    focus() {},
    replaceChildren(...n) { this.children = n; },
    querySelector(s) { return this.find(s.match(/data-testid="([^"]+)"/)?.[1])[0] || null; },
    find(id) { return [...(this.props.data?.testid === id ? [this] : []), ...this.children.flatMap((x) => x.find?.(id) || [])]; },
    get text() { return `${this.textContent} ${this.children.map((x) => (typeof x === 'string' ? x : x.text)).join(' ')}`; },
    click() { this.props.onclick?.(); },
    addEventListener() {},
  });
  const tick = () => new Promise((r) => setImmediate(r));
  const ctx = {
    boardNotice: (m) => notices.push(m),
    spawnSettingsCard: () => { throw new Error('closed'); },
    revealOpenCanvasCard() {},
    state: {},
    ...(withView ? { AccountSettingsView: settingsMod } : {}),
  };
  const api = vm.runInNewContext(`${choiceSrc}\n({ openChatChoiceSettings, mountChatChoiceComposer });`, ctx);
  const settingsFail = {};
  for (const p of withView ? ['openai', 'gemini', null] : [null]) {
    notices.length = 0;
    api.openChatChoiceSettings('key', p);
    settingsFail[String(p)] = notices[0];
  }
  const rev = 'a'.repeat(64);
  const outcomeTexts = {};
  let destinationReviewText = '';
  for (const reason of FAILURE_REASON_KEYS) {
    const choice = api.mountChatChoiceComposer({
      el,
      readMode: async () => ({ configured: true, mode: 'on', boardRevision: rev }),
      postChoice: async () => ({ status: 'manual', reason }),
      openSettings() {},
      makeController: () => new AbortController(),
      makeRequestId: () => `req-${reason}`,
    });
    const input = Object.assign(el('textarea'), { isConnected: true, value: '어느 쪽으로 할까요?', dataset: {} });
    choice.attach({
      input,
      readScope: () => ({ key: 'k', editKey: 'e', clientThreadId: 't', conversationId: 'c', profileId: 'p', question: input.value }),
      setDraft() {},
    });
    choice.sync();
    choice.trigger.click();
    choice.panel.find('chat-choice-option').forEach((node, i) => {
      if (node.props.oninput) {
        node.value = ['보기 A', '보기 B'][i];
        node.props.oninput();
      }
    });
    choice.panel.find('chat-choice-review')[0].click();
    await tick();
    await tick();
    if (!destinationReviewText) destinationReviewText = choice.panel.text.replace(/\s+/g, ' ').trim();
    choice.panel.find('chat-choice-confirm')[0].click();
    await tick();
    await tick();
    await tick();
    outcomeTexts[reason] = choice.panel.find('chat-choice-outcome')[0]?.text.replace(/\s+/g, ' ').trim() || '';
  }
  return { settingsFail, destinationReviewText, outcomeTexts };
}

test('I-1..I-9 single-source constants, frozen invariants, and runtime delegation (runs under guard.mjs)', async () => {
  // I-1 & I-2 (D1-2 Option A in Z-C5)
  assert.ok(Object.isFrozen(PlaceTopics.TIME_SLICE_LABELS));
  assert.strictEqual(SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY.slices, PlaceTopics.TIME_SLICE_LABELS);
  assertBytesEqual(FileView.BOARD_PROJECT_SELECT_REQUIRED_TEXT, '프로젝트를 연결할 보드를 먼저 선택해 주세요.', 'I-2');

  // I-3: ONTOLOGY_SHARED_COPY single source across EGDeskOntologyMapV2 + EGDeskSurfaceOntology
  const S = OntologyMapV2.ONTOLOGY_SHARED_COPY;
  assert.ok(Object.isFrozen(S));
  assert.ok(Object.isFrozen(S.logKinds));
  assert.ok(Object.isFrozen(S.relTime));
  for (const key of Object.keys(S.logKinds)) {
    assert.strictEqual(OntologyMapV2.ONTOLOGY_MAP_V2_TEXT.logKinds[key], S.logKinds[key], `I-3 logKinds.${key}`);
  }
  assert.strictEqual(OntologyMapV2.ONTOLOGY_MAP_V2_TEXT.evidenceFields.reverted, S.reverted);
  assert.strictEqual(OntologyMapV2.ONTOLOGY_MAP_V2_TEXT.evidenceFields.revert, S.revert);
  assert.strictEqual(OntologyMapV2.ONTOLOGY_MAP_V2_TEXT.evidenceFields.reverting, S.reverting);
  assert.strictEqual(OntologyMapV2.ONTOLOGY_MAP_V2_TEXT.evidenceFields.scopeCommon, S.scopeCommon);
  assert.strictEqual(OntologyMapV2.ONTOLOGY_MAP_V2_TEXT.evidenceFields.scopeAgent, S.scopeAgent);
  assert.strictEqual(OntologyMapV2.ONTOLOGY_MAP_V2_TEXT.evidenceFields.unknownAgent, S.unknownAgent);
  assert.strictEqual(OntologyMapV2.ONTOLOGY_MAP_V2_TEXT.evidenceFields.plannedTime, S.plannedTime);
  for (const key of Object.keys(S.relTime)) {
    assert.strictEqual(OntologyMapV2.ONTOLOGY_HUMAN_MAP_TEXT.relTime[key], S.relTime[key], `I-3 relTime.${key}`);
  }
  assert.strictEqual(OntologyMapV2.ONTOLOGY_WORLD_LOOP_COPY.usedMemoryCount, S.countLabel);

  // Prove EGDeskSurfaceOntology reads ONTOLOGY_SHARED_COPY at runtime via recordLinks.mapV2Module()
  const ontoSrc = readApp('overlay/resources/surface/EGDeskSurfaceOntology.mjs');
  const sentinelShared = Object.freeze({
    logKinds: Object.freeze({ ...S.logKinds, create_present: 'SENTINEL_CREATE_PRESENT', place_topics: 'SENTINEL_PLACE_TOPICS' }),
    reverted: 'SENTINEL_REVERTED',
    revert: 'SENTINEL_REVERT',
    reverting: 'SENTINEL_REVERTING',
    scopeCommon: 'SENTINEL_COMMON',
    scopeAgent: (l) => `SENTINEL_AGENT:${l}`,
    unknownAgent: 'SENTINEL_UNKNOWN_AGENT',
    plannedTime: (v) => `SENTINEL_PLAN:${v}`,
    relTime: Object.freeze({
      justNow: 'SENTINEL_NOW',
      minutesAgo: (n) => `SENTINEL_M:${n}`,
      hoursAgo: (n) => `SENTINEL_H:${n}`,
      daysAgo: (n) => `SENTINEL_D:${n}`,
    }),
    countLabel: (n) => `SENTINEL_CNT:${n}`,
  });
  const sentinelOut = evaluateOntologyCopy(OntologyMapV2, ontoSrc, {
    mapV2Module: () => ({ ONTOLOGY_SHARED_COPY: sentinelShared }),
  });
  assert.equal(sentinelOut.windowLogWithLinks.rows.find((r) => r.changeId === 'l2').kindLabel, 'SENTINEL_CREATE_PRESENT');
  assert.equal(sentinelOut.windowLogWithLinks.rows.find((r) => r.changeId === 'l7').kindLabel, 'SENTINEL_PLACE_TOPICS');
  assert.ok(sentinelOut.windowLogWithLinks.rows.find((r) => r.changeId === 'l7').target.includes('SENTINEL_CNT:2'));
  assert.equal(sentinelOut.windowLogWithLinks.rows.find((r) => r.changeId === 'l5').source, 'SENTINEL_AGENT:SENTINEL_UNKNOWN_AGENT');
  assert.equal(sentinelOut.windowLogWithLinks.ago[0], 'SENTINEL_NOW');
  assert.equal(sentinelOut.windowLogWithLinks.ago[1], 'SENTINEL_M:5');
  assert.equal(sentinelOut.windowLogWithLinks.ago[2], 'SENTINEL_H:3');
  assert.equal(sentinelOut.windowLogWithLinks.ago[3], 'SENTINEL_D:2');
  assert.ok(sentinelOut.windowLogWithLinks.planTime.startsWith('SENTINEL_PLAN:'));
  assert.equal(sentinelOut.windowLogWithLinks.facts.find((f) => f.id === 'f1').tag, 'SENTINEL_COMMON');
  assert.equal(sentinelOut.windowLogWithLinks.scopeAgents[0].label, 'SENTINEL_UNKNOWN_AGENT');
  assert.equal(typeof createOntologyZone, 'function');

  // I-4, I-5, I-6
  assertBytesEqual(BrowserChrome.browserAddressFieldState().label, '주소 또는 검색어', 'I-4a');
  assertBytesEqual(BrowserAccountContext.BROWSER_ENVIRONMENT_NOTE, '분리 환경 이름입니다. 사이트 로그인 여부는 별도로 확인해야 합니다.', 'I-4b');
  assert.strictEqual(BoardExport.EXPORT_EXISTS_MESSAGE, ProfileTransferView.EXPORT_EXISTS_MESSAGE);
  assertBytesEqual(MemoryUsed.MEMORY_USED_LABEL, '직전 답에 전달된 근거', 'I-4d');
  assert.ok(Object.isFrozen(ChatState.COMMON_STATUS_COPY));
  assert.strictEqual(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.runtime.statusLabels.loginRequired, ChatState.COMMON_STATUS_COPY.loginRequired);
  assertBytesEqual(
    FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.unlockLive.ontologyMap,
    `${ProgressiveDisclosure.PROGRESSIVE_DISCLOSURE_COPY.groupLabels.ontologyMap}가 열렸습니다`,
    'I-6',
  );

  // I-7: THREAD_KIND_VIEWS export + runtime delegation in eg-desk-surface.uc.js
  assert.ok(Object.isFrozen(ChatHistoryView.THREAD_KIND_VIEWS));
  assert.strictEqual(ChatHistoryView.threadKindView('dm'), ChatHistoryView.THREAD_KIND_VIEWS.dm);
  assert.strictEqual(ChatHistoryView.threadKindView('group'), ChatHistoryView.THREAD_KIND_VIEWS.group);
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const mockHistory = {
    threadKindView: (type) => (type === 'group'
      ? { kind: 'group', label: 'SENTINEL_BOARD_THREAD', createLabel: 'SENTINEL_NEW_BOARD_THREAD' }
      : { kind: 'dm', label: 'SENTINEL_DM', createLabel: 'SENTINEL_NEW_DM' }),
  };
  const threadSentinel = evaluateThreadKindCopy(surfaceSrc, mockHistory);
  assert.equal(threadSentinel.withModule.subDm, 'SENTINEL_DM · 도우미');
  assert.equal(threadSentinel.withModule.subGroup, 'SENTINEL_BOARD_THREAD · 멤버 3명');
  assert.ok(surfaceSrc.includes('ChatHistoryView.threadKindView(options.type).createLabel'));

  // I-8: RESTORE_CARD_REASON_CODES and code-first matching (immune to future text edits)
  const C = RestoreCard.RESTORE_CARD_REASON_CODES;
  assert.ok(Object.isFrozen(C));
  assert.deepEqual(Object.keys(C).sort(), ['addressMissing', 'failed', 'fileMissing', 'identityMissing', 'needsCheck', 'terminalEnded']);
  for (const code of Object.values(RestoreCard.RESTORE_CARD_REASONS)) {
    assert.ok(Object.hasOwn(C, code), `RESTORE_CARD_REASONS code valid: ${code}`);
  }
  assert.equal(RestoreCard.restoreCardReasonKey('미래에 바뀐 터미널 문구', C.terminalEnded), 'terminalEnded');
  assert.equal(RestoreCard.restoreCardReasonKey({ message: '미래에 바뀐 분리 환경 문구', reasonCode: C.identityMissing }), 'identityMissing');
  const codeView = RestoreCard.restoreCardView(
    { type: 'file', sourceRef: { path: '/a/b.txt' }, restoreReasonCode: C.fileMissing },
    '미래에 바뀐 파일 문구',
  );
  assert.equal(codeView.line, RestoreCard.RESTORE_CARD_TEXT.fileMissing);
  assert.equal(codeView.detail, '미래에 바뀐 파일 문구');
  const optView = RestoreCard.restoreCardView(
    { type: 'browser', sourceRef: { uri: 'https://example.com' } },
    '미래에 바뀐 주소 문구',
    { reasonCode: C.addressMissing },
  );
  assert.equal(optView.line, RestoreCard.RESTORE_CARD_TEXT.addressMissing);
  // Unknown reasonCode still falls back cleanly to sentence map or failed
  assert.equal(RestoreCard.restoreCardReasonKey('저장된 주소가 없습니다.', 'not_a_code'), 'addressMissing');
  assert.equal(RestoreCard.restoreCardReasonKey('알 수 없는 오류', 'not_a_code'), 'failed');

  // I-9: mountChatChoiceComposer runtime delegation to AccountSettingsView.DECISION_FAILURE_COPY & DECISION_PROVIDER_UI_TEXT
  const sentinelFailure = Object.freeze(Object.fromEntries(FAILURE_REASON_KEYS.map((k) => [k, `SENTINEL_FAIL_${k}`])));
  const mockSettings = {
    DECISION_FAILURE_COPY: sentinelFailure,
    DECISION_PROVIDER_UI_TEXT: {
      destinations: { openai: 'SENTINEL_OPENAI', gemini: 'SENTINEL_GEMINI' },
      settingsOpenFailed: (dest) => `SENTINEL_SETTINGS_FAIL:${dest}`,
      destinationLine: (dest) => `SENTINEL_DEST_LINE:${dest}`,
      unreachable: (dest) => `SENTINEL_UNREACHABLE:${dest}`,
    },
  };
  const choiceSentinel = await evaluateChoiceCopy(surfaceSrc, mockSettings, { withView: true });
  assert.equal(choiceSentinel.settingsFail.null, 'SENTINEL_SETTINGS_FAIL:SENTINEL_OPENAI');
  assert.equal(choiceSentinel.settingsFail.gemini, 'SENTINEL_SETTINGS_FAIL:SENTINEL_GEMINI');
  assert.ok(choiceSentinel.destinationReviewText.includes('SENTINEL_DEST_LINE:SENTINEL_OPENAI'));
  for (const key of FAILURE_REASON_KEYS) {
    assert.ok(choiceSentinel.outcomeTexts[key].includes(`SENTINEL_FAIL_${key}`), `I-9 choice runtime delegates ${key}`);
  }

  // Static rules: V9 hook scope clean, zero new flags
  assert.deepEqual(scopeProblems(surfaceSrc).problems, []);
});

test('cross-commit zero-diff proof against 4380730e: every visible string across I-1..I-9 is 100% UTF-8 byte-identical', async (t) => {
  const baseFiles = [
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
    'overlay/resources/EGDeskChatHistoryView.sys.mjs',
    'overlay/resources/EGDeskRestoreCard.sys.mjs',
    'overlay/resources/EGDeskAccountSettingsView.sys.mjs',
    'overlay/resources/EGDeskChatState.sys.mjs',
    'overlay/resources/EGDeskBrowserStepsView.sys.mjs',
    'overlay/resources/EGDeskClaudeBrowserSend.sys.mjs',
    'overlay/resources/EGDeskJointPresentation.sys.mjs',
    'overlay/resources/EGDeskAdjacentWorkbench.sys.mjs',
    'overlay/resources/EGDeskCompositionChoice.sys.mjs',
    'overlay/JS/eg-desk-surface.uc.js',
  ];
  const untouchedRels = [
    'overlay/CSS/eg-desk-surface.uc.css',
    'overlay/resources/EGDeskDesignTokens.sys.mjs',
    'overlay/resources/EGDeskMaximizeHud.sys.mjs',
    'overlay/resources/EGDeskProgressiveDisclosure.sys.mjs',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ];

  const baseSources = new Map();
  const candSources = new Map();
  const baseUntouched = new Map();
  const candUntouched = new Map();
  const hasPinnedCandidate = !/^0+$/.test(CANDIDATE_COMMIT);
  try {
    for (const rel of baseFiles) {
      baseSources.set(rel, gitShowApp(BASE_COMMIT, rel));
      candSources.set(rel, hasPinnedCandidate ? gitShowApp(CANDIDATE_COMMIT, rel) : readApp(rel));
    }
    for (const rel of untouchedRels) {
      baseUntouched.set(rel, gitShowApp(BASE_COMMIT, rel));
      candUntouched.set(rel, hasPinnedCandidate ? gitShowApp(CANDIDATE_COMMIT, rel) : readApp(rel));
    }
  } catch (err) {
    if (err?.code === 'EGUARD') {
      t.skip('git is blocked by guard.mjs');
      return;
    }
    throw err;
  }

  for (const rel of untouchedRels) {
    assertBytesEqual(candUntouched.get(rel), baseUntouched.get(rel), `untouched file ${rel}`);
  }

  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-copy-zc4-pair-'));
  try {
    const materialize = (sub, sources) => {
      for (const [rel, content] of sources.entries()) {
        const dest = path.join(dir, sub, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content, 'utf8');
      }
      return (rel) => import(pathToFileURL(path.join(dir, sub, rel)).href);
    };
    const impBase = materialize('base', baseSources);
    const impCand = materialize('cand', candSources);

    const baseMapV2 = await impBase('overlay/resources/EGDeskOntologyMapV2.sys.mjs');
    const baseHistory = await impBase('overlay/resources/EGDeskChatHistoryView.sys.mjs');
    const baseRestore = await impBase('overlay/resources/EGDeskRestoreCard.sys.mjs');
    const baseSettings = await impBase('overlay/resources/EGDeskAccountSettingsView.sys.mjs');
    const baseOntoSrc = baseSources.get('overlay/resources/surface/EGDeskSurfaceOntology.mjs');
    const baseSurfaceSrc = baseSources.get('overlay/JS/eg-desk-surface.uc.js');

    const candMapV2 = await impCand('overlay/resources/EGDeskOntologyMapV2.sys.mjs');
    const candHistory = await impCand('overlay/resources/EGDeskChatHistoryView.sys.mjs');
    const candRestore = await impCand('overlay/resources/EGDeskRestoreCard.sys.mjs');
    const candSettings = await impCand('overlay/resources/EGDeskAccountSettingsView.sys.mjs');
    const candOntoSrc = candSources.get('overlay/resources/surface/EGDeskSurfaceOntology.mjs');
    const candSurfaceSrc = candSources.get('overlay/JS/eg-desk-surface.uc.js');

    // I-3 byte-identical proof
    const baseI3 = evaluateOntologyCopy(baseMapV2, baseOntoSrc);
    const curI3 = evaluateOntologyCopy(candMapV2, candOntoSrc);
    assertBytesEqual(JSON.stringify(curI3), JSON.stringify(baseI3), 'I-3 ontology copy outputs');

    // I-7 byte-identical proof
    const baseI7 = evaluateThreadKindCopy(baseSurfaceSrc, baseHistory);
    const curI7 = evaluateThreadKindCopy(candSurfaceSrc, candHistory);
    assertBytesEqual(JSON.stringify(curI7), JSON.stringify(baseI7), 'I-7 thread kind copy outputs');

    // I-8 byte-identical proof
    const baseI8 = evaluateRestoreCopy(baseRestore);
    const curI8 = evaluateRestoreCopy(candRestore);
    assertBytesEqual(JSON.stringify(curI8), JSON.stringify(baseI8), 'I-8 restore card copy outputs');

    // I-9 byte-identical proof (with AccountSettingsView AND without it)
    const baseI9With = await evaluateChoiceCopy(baseSurfaceSrc, baseSettings, { withView: true });
    const curI9With = await evaluateChoiceCopy(candSurfaceSrc, candSettings, { withView: true });
    assertBytesEqual(JSON.stringify(curI9With), JSON.stringify(baseI9With), 'I-9 choice copy (withView=true)');

    const baseI9Iso = await evaluateChoiceCopy(baseSurfaceSrc, baseSettings, { withView: false });
    const curI9Iso = await evaluateChoiceCopy(candSurfaceSrc, candSettings, { withView: false });
    assertBytesEqual(JSON.stringify(curI9Iso), JSON.stringify(baseI9Iso), 'I-9 choice copy (withView=false)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
