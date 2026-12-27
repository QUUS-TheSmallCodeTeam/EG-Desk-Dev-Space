// 임시 이름(승인 대기): Pure-Node security & correctness regression tests for
// Wave 2 of the Firefox-MCP & semantic-zoom E2E verification harness audit (Round 20261216).
// Imports exported helpers directly; never launches Firefox or touches live ports/profiles.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  TASK_GATE_SELECTORS,
  assertTaskGateEnvironment,
  assertTaskGateEvidence,
  assertTaskGateFailurePaint,
  chooseTaskGateScrollKey,
  reconciledTaskGateRead,
  taskGateRowSelector,
  waitTaskGateOpenChatCamera,
} from './verify-firefox-mcp-task-gate-flow.mjs';
import {
  assertClaudeRateUi,
  claudeFixtureChatNavigable,
  claudeFixtureOptions,
  runClaudeFixtureFlow,
} from './verify-firefox-mcp-claude-fixture-flow.mjs';
import {
  POPUP_SCENARIOS,
  bridgeOpenerCheck,
  chromeOpenSiteCard,
  chromeSetPopupPermission,
  createBridgeEventReader,
  parseCli as parsePopupsCli,
  scenarioChecks,
  startPopupFixture,
} from './verify-firefox-mcp-browser-popups.mjs';
import { bootstrapQaProfile, LOADER_FILES, QA_STAGE1_MODULES } from './egdesk-chat-qa-profile.mjs';
import { materializeQaFixtureIsolation } from './egdesk-qa-fixture-isolation.mjs';
import { assertQaEvidenceDirectory, createQaEvidenceDirectory } from './firefox-mcp-chat-harness.mjs';

const OVERLAY_DIR = fileURLToPath(new URL('../overlay/', import.meta.url));
const PROFILE_OVERLAY_FILES = [
  'JS/eg-desk-surface.uc.js', 'CSS/eg-desk-surface.uc.css',
  'resources/EGDeskSurfaceState.sys.mjs', 'resources/EGDeskRecoveryState.sys.mjs',
  'resources/EGDeskChatState.sys.mjs', 'resources/EGDeskTerminalState.sys.mjs', 'resources/terminal.html',
  'resources/egdesk-terminal-init.js', 'resources/EGDeskMarkdown.sys.mjs',
  'resources/EGDeskInputContext.sys.mjs', 'resources/EGDeskBriefingState.sys.mjs',
  'resources/EGDeskBrowserAgentRuntimeParent.sys.mjs', 'resources/EGDeskBrowserAgentRuntimeChild.sys.mjs',
  ...QA_STAGE1_MODULES,
  'resources/surface/EGDeskSurfaceOntologyReader.mjs',
];

function makeIsolatedQaProfile({ env }) {
  const loaderDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'egdesk-wave2-loader-'));
  let profile = null;
  try {
    fs.chmodSync(loaderDir, 0o700);
    for (const name of LOADER_FILES) {
      fs.writeFileSync(path.join(loaderDir, name), `// wave2 audit dummy ${name}\n`, { mode: 0o600 });
    }
    const bootstrapped = bootstrapQaProfile({ loaderSource: loaderDir });
    profile = bootstrapped.profile;
    for (const rel of PROFILE_OVERLAY_FILES) {
      const src = path.join(OVERLAY_DIR, rel);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(profile, 'chrome', rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
      fs.chmodSync(path.dirname(dst), 0o700);
      fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dst, 0o600);
    }
    materializeQaFixtureIsolation(profile, { env });
    return {
      profile,
      cleanup() {
        fs.rmSync(profile, { recursive: true, force: true });
        fs.rmSync(loaderDir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (profile) fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(loaderDir, { recursive: true, force: true });
    throw error;
  }
}

async function safeImportVerifier(fileName) {
  const url = new URL(`./${fileName}`, import.meta.url);
  const src = fs.readFileSync(url, 'utf8');
  assert.match(
    src,
    /fileURLToPath\(import\.meta\.url\)/,
    `${fileName} must guard top-level CLI execution before importing`,
  );
  assert.doesNotMatch(
    src,
    /^const proc = (?:MCP_BIN|\s*spawn\()/m,
    `${fileName} must not spawn MCP at module top-level`,
  );
  assert.doesNotMatch(
    src,
    /^await runUiFlow\(/m,
    `${fileName} must not invoke runUiFlow at module top-level`,
  );
  return import(url.href);
}

function makeFakeChild({ pid = undefined, exitCode = null, signalCode = null } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = exitCode;
  child.signalCode = signalCode;
  child.stdin = { ended: false, end() { this.ended = true; } };
  child.kills = [];
  child.kill = (sig) => {
    child.kills.push(sig);
    return true;
  };
  return child;
}

// ============================================================================
// 1. verify-firefox-mcp-task-gate-flow.mjs
// ============================================================================

const TASK_GATE_ENV = {
  EGDESK_QA_TASK_GATE_FIXTURE: '1',
  EGDESK_QA_FIXTURE_TRANSPORT: '1',
  EGDESK_QA_REAL_TURN: '0',
  EGDESK_QA_FIXTURE_PORT: '49319',
  EGDESK_QA_FIXTURE_TOKEN: 'owned-task-gate-wave2-audit-token',
};

test('1a. task-gate-flow: assertTaskGateEnvironment rejects reserved live ports (39219/2828/6000) and live Marionette ports', () => {
  assert.equal(assertTaskGateEnvironment(TASK_GATE_ENV), true);
  for (const livePort of ['39219', '2828', '6000']) {
    assert.throws(
      () => assertTaskGateEnvironment({ ...TASK_GATE_ENV, EGDESK_QA_FIXTURE_PORT: livePort }),
      `must reject live fixture port ${livePort}`,
    );
  }
  for (const liveMp of ['2828', '6000', '39218', '39219']) {
    assert.throws(
      () => assertTaskGateEnvironment({ ...TASK_GATE_ENV, EGDESK_MARIONETTE_PORT: liveMp }),
      `must reject live Marionette port ${liveMp}`,
    );
  }
});

test('1b. task-gate-flow: reconciledTaskGateRead rejects NaN, undefined, and Infinity sequence numbers', () => {
  const id = { graphId: 'g1', taskId: 't1', gateId: 'gate1', label: '질문', response: { kind: 'text', maxLength: 8 } };
  const makeState = sequence => ({
    requests: [{
      sequence,
      method: 'GET',
      path: '/tasks/state',
      query: '?graphId=g1',
      delegated: true,
      status: 200,
      response: {
        graph: {
          graphId: 'g1',
          tasks: [{ taskId: 't1', gates: [{ gateId: 'gate1', kind: 'userAction', label: '질문', response: id.response, status: 'satisfied' }] }],
        },
      },
    }],
  });
  assert.equal(reconciledTaskGateRead(makeState(2), id, 1)?.sequence, 2);
  for (const badSeq of [NaN, undefined, null, Infinity]) {
    assert.equal(
      reconciledTaskGateRead(makeState(badSeq), id, 1),
      null,
      `sequence=${String(badSeq)} must not bypass sequence > afterSequence`,
    );
  }
  for (const badAfter of [NaN, undefined, null]) {
    assert.equal(
      reconciledTaskGateRead(makeState(2), id, badAfter),
      null,
      `afterSequence=${String(badAfter)} must not bypass sequence check`,
    );
  }
});

test('1c. task-gate-flow: numeric/missing-property guards reject null/NaN/undefined bypasses', async () => {
  // chooseTaskGateScrollKey must not coerce null height to 0 or Infinity to infinite room
  assert.equal(chooseTaskGateScrollKey({
    scrollDirection: 'PageDown',
    rect: { height: null, top: 100, bottom: 205 },
    diagnostics: { closestList: { clientRect: { height: 200, top: 0, bottom: 200 } } },
  }), 'PageDown');
  assert.equal(chooseTaskGateScrollKey({
    scrollDirection: 'PageDown',
    rect: { height: 20, top: 100, bottom: 205 },
    diagnostics: { closestList: { clientRect: { height: Infinity, top: 0, bottom: 200 } } },
  }), 'PageDown');

  // waitTaskGateOpenChatCamera must reject NaN/0 viewport dimensions
  let clock = 1000;
  const badViewport = {
    observedAt: 1000,
    roomId: 'room-1',
    viewport: { width: NaN, height: NaN },
    camera: { zoom: 1, zoomTarget: 1, pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 } },
  };
  await assert.rejects(
    waitTaskGateOpenChatCamera({}, badViewport, clock + 5000, {
      read: async () => ({ ...badViewport, observedAt: clock }),
      wait: async (_h, sample, accept) => {
        for (let i = 0; i < 4; i++) {
          clock += 100;
          const v = await sample();
          if (accept(v)) return v;
        }
        throw new Error('did not settle');
      },
      now: () => clock,
    }),
    /viewport/i,
  );

  // assertTaskGateFailurePaint must reject missing clipped/disabled booleans (undefined)
  const id = { graphId: 'g1', taskId: 'note', gateId: 'memo', label: '질문', response: { kind: 'text', maxLength: 20 } };
  const current = {
    count: 1, threadId: 'room-1', ...id, question: '질문', next: '계속', value: 'pw: x', choice: null,
    notice: '오류입니다', responseKey: JSON.stringify(['userAction', id.label, id.response]),
  };
  const makeProof = () => ({
    ui: current,
    notice: {
      count: 1, text: '오류입니다', accessibleLabel: '질문 · 오류입니다', styleVisible: true,
      fragments: [{ inside: true, clipped: false, hitCount: 3, hits: [{ owned: true }, { owned: true }, { owned: true }] }],
    },
    errorQuestion: {
      count: 1, text: '질문', title: '질문', tabIndex: '0', styleVisible: true, inside: true, clipped: false,
      fragments: [{ visible: true, hitCount: 3, hits: [{ owned: true }, { owned: true }, { owned: true }] }],
    },
    ...Object.fromEntries(['text', 'continue', 'cancel'].map(key => [key, {
      selector: `${taskGateRowSelector(id)} [data-testid=${JSON.stringify(TASK_GATE_SELECTORS[key])}]`,
      count: 1, visible: true, inside: true, clipped: false, hits: 9, disabled: false,
    }])),
    composer: {
      selector: '[data-testid="chat-composer"]', count: 1, visible: true, inside: true,
      clipped: false, hits: 9, disabled: false, threadId: 'room-1',
    },
  });
  assert.equal(assertTaskGateFailurePaint(makeProof(), current, current, id, 'room-1'), true);
  for (const mutate of [
    p => { delete p.errorQuestion.clipped; },
    p => { delete p.composer.clipped; },
    p => { delete p.composer.disabled; },
  ]) {
    const broken = makeProof();
    mutate(broken);
    assert.throws(() => assertTaskGateFailurePaint(broken, current, current, id, 'room-1'));
  }

  // assertTaskGateEvidence must reject null titleBefore.scrollTop (5 > null === true!)
  const sha = v => createHash('sha256').update(v).digest('hex');
  const longLabel = '긴 질문 '.repeat(30).trim();
  const choiceId = { graphId: 'g1', taskId: 'send', gateId: 'how', label: '방법', response: { kind: 'choice', options: [{ id: 'kakao', label: '카카오톡' }] } };
  const textId = { graphId: 'g1', taskId: 'note', gateId: 'memo', label: longLabel, response: { kind: 'text', maxLength: 20 } };
  const nextId = { graphId: 'g2', taskId: 'next', gateId: 'g', label: '새 질문', response: { kind: 'text', maxLength: 8 } };
  const makeUi = (meta, extra = {}) => ({
    count: 1, threadId: 'room-1', ...meta, question: meta.label, next: '계속', value: '', choice: null, notice: '',
    limit: meta.response.maxLength ?? null, counted: 0, limitText: '', continueDisabled: false,
    responseKey: JSON.stringify(['userAction', meta.label, meta.response]), ...extra,
  });
  const baseState = { requests: [], persisted: { answers: [] }, fakeProviderTurns: [] };
  const mkPost = (meta, status = 200, extra = {}) => ({
    sequence: 1, method: 'POST', path: '/tasks/continue', delegated: true, status,
    request: { graphId: meta.graphId, taskId: meta.taskId, gateId: meta.gateId, answer: { choice: 'kakao' } }, response: {}, ...extra,
  });
  const rejectedTyped = makeUi(textId, { value: 'pw: x', counted: 5 });
  const rejectedUi = { ...rejectedTyped, notice: '오류입니다' };
  const validVal = '😀'.repeat(20);
  const nextTyped = makeUi(nextId, { value: '다음 답변', counted: 5, limit: 8, limitText: '5 / 8자' });
  const staleBefore = {
    controls: [], original: { conversationId: 'conv-1' },
    requests: [], persisted: { answers: [{ ...textId, textSha256: sha(validVal), codePoints: 20 }] },
    fakeProviderTurns: [1, 2, 3].map(n => ({ turnId: n, conversationId: 'conv-1' })),
  };
  const pendingPost = mkPost(nextId, null, { delegated: false });
  const staleAccepted = {
    ...structuredClone(staleBefore), requests: [pendingPost], held: { sequence: 1 }, pauseBroadcast: true,
    controls: [{ action: 'accept-held', result: { status: 200, graphId: nextId.graphId } }],
    fakeProviderTurns: [...staleBefore.fakeProviderTurns, { turnId: 4, conversationId: 'conv-1' }],
    persisted: { answers: [...staleBefore.persisted.answers, { ...nextId, textSha256: sha(nextTyped.value), codePoints: 5 }] },
  };
  const staleRead = {
    sequence: 2, method: 'GET', path: '/tasks/state', query: `?graphId=${nextId.graphId}`, delegated: true, status: 200,
    response: { graph: { graphId: nextId.graphId, tasks: [{ taskId: nextId.taskId, gates: [{ gateId: nextId.gateId, kind: 'userAction', label: nextId.label, response: nextId.response, status: 'satisfied' }] }] } },
  };
  const staleAfter = { ...structuredClone(staleAccepted), held: null, requests: [mkPost(nextId, 409, { response: { code: 'TASK_GATE_STALE' } }), staleRead] };
  const makeLongPaint = (uiRow) => {
    const p = makeProof();
    p.ui = uiRow;
    p.notice.accessibleLabel = `${textId.label} · ${uiRow.notice}`;
    p.errorQuestion.text = textId.label;
    p.errorQuestion.title = textId.label;
    for (const k of ['text', 'continue', 'cancel']) {
      p[k].selector = `${taskGateRowSelector(textId)} [data-testid=${JSON.stringify(TASK_GATE_SELECTORS[k])}]`;
    }
    return p;
  };
  // Import TASK_GATE_QA_LONG_QUESTION so titleKeyboard matches
  const { TASK_GATE_QA_LONG_QUESTION } = await import('./egdesk-task-gate-fixture.mjs');
  textId.label = TASK_GATE_QA_LONG_QUESTION;
  rejectedTyped.label = rejectedTyped.question = TASK_GATE_QA_LONG_QUESTION;
  rejectedTyped.responseKey = JSON.stringify(['userAction', textId.label, textId.response]);
  rejectedUi.label = rejectedUi.question = TASK_GATE_QA_LONG_QUESTION;
  rejectedUi.responseKey = rejectedTyped.responseKey;
  const ev = {
    nativeInputs: true, domInjection: false, conversationId: 'conv-1', threadId: 'room-1', clientThreadId: 'wire-1',
    fixture: {
      providerTurns: 0, nativeProcessSpawns: 0, original: { conversationId: 'conv-1', clientThreadId: 'wire-1' },
      fakeProviderTurns: [1, 2, 3, 4].map(n => ({ turnId: n, conversationId: 'conv-1' })),
      plans: [
        { graphId: 'g1', origin: { conversationId: 'conv-1' }, questions: [choiceId, textId] },
        { graphId: 'g2', origin: { conversationId: 'conv-1' }, questions: [nextId] },
      ],
      frames: [{ type: 'task.graph', graphId: 'g1' }, { type: 'task.graph', graphId: 'g2' }],
    },
    noPosts: ['choice-select', 'choice-enter', 'choice-cancel', 'typing', 'text-enter', 'oversize', 'same-question-refresh', 'title-keyboard']
      .map(stage => ({ stage, before: baseState, after: baseState })),
    choice: { identity: choiceId, before: baseState, after: { ...baseState, requests: [mkPost(choiceId)] }, ui: makeUi(choiceId, { choice: 'kakao' }) },
    rejected: { identity: textId, before: baseState, after: { ...baseState, requests: [mkPost(textId, 400, { response: { code: 'TASK_GATE_ANSWER_PRIVATE' } })] }, typed: rejectedTyped, ui: rejectedUi, refreshed: structuredClone(rejectedUi) },
    errorPaint: { initial: makeLongPaint(rejectedUi), beforeCapture: makeLongPaint(rejectedUi), firstScreenshot: 'a.png' },
    titleKeyboard: {
      identity: textId, focusedScreenshot: 'b.png', endScreenshot: 'c.png',
      titleFocused: { focused: true, focusVisible: true },
      titleScroll: { focused: true, moved: true },
      titleBefore: { scrollTop: null }, // null coerces to 0 in `titleEnd.scrollTop > null`!
      titleEnd: { focused: true, scrollTop: 50, scrollHeight: 150, clientHeight: 100 },
      endPaint: makeLongPaint(rejectedUi),
    },
    text: {
      identity: textId, before: baseState,
      after: { ...baseState, requests: [mkPost(textId)], persisted: { answers: [{ ...textId, textSha256: sha(validVal), codePoints: 20 }] } },
      ui: makeUi(textId, { value: validVal, counted: 20, limitText: '20 / 20자' }), value: validVal,
    },
    previousQuestion: rejectedUi,
    newQuestion: makeUi(nextId, { value: '', choice: null, notice: '' }),
    stale: { identity: nextId, before: staleBefore, accepted: staleAccepted, after: staleAfter, typed: nextTyped, ui: { ...nextTyped, state: 'satisfied', value: '', choice: null, inputCount: 0, continueCount: 0, continueDisabled: true, notice: '' } },
    duplicate: { whileHeld: { ...baseState, held: { sequence: 1 } }, afterAttempt: { ...baseState, held: { sequence: 1 } }, disabled: true },
  };
  assert.throws(() => assertTaskGateEvidence(ev), 'null titleBefore.scrollTop must not pass scrollTop progression check');
});

// ============================================================================
// 2. verify-firefox-mcp-claude-fixture-flow.mjs
// ============================================================================

const CLAUDE_NOW = Date.parse('2026-10-25T12:00:00Z');
const CLAUDE_ENV = {
  EGDESK_QA_FIXTURE_TRANSPORT: '1',
  EGDESK_QA_FIXTURE_PORT: '39220',
  EGDESK_QA_CLAUDE_FIXTURE: '1',
  EGDESK_QA_FIXTURE_TOKEN: 'wave2-claude-fixture-token-1234',
  EGDESK_QA_REAL_TURN: '0',
  MOZ_HEADLESS: '1',
};

test('2a. claude-fixture-flow: runClaudeFixtureFlow forwards isolated env to loopbackJson (no live 39218 leak)', async t => {
  const iso = makeIsolatedQaProfile({ env: CLAUDE_ENV });
  t.after(() => iso.cleanup());

  const options = claudeFixtureOptions(['--profile', iso.profile], CLAUDE_ENV, Date.now());
  const seenUrls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    seenUrls.push(String(url));
    throw new Error('STOP_AFTER_HEALTH_CAPTURE');
  });

  await assert.rejects(
    runClaudeFixtureFlow(options, CLAUDE_ENV),
    /STOP_AFTER_HEALTH_CAPTURE/,
  );
  assert.equal(seenUrls.length, 1);
  assert.equal(
    seenUrls[0],
    'http://127.0.0.1:39220/health',
    `must hit isolated fixture port 39220, never live 39218 (got ${seenUrls[0]})`,
  );

  // Also ensure calling runClaudeFixtureFlow with unisolated env fails closed BEFORE fetch!
  seenUrls.length = 0;
  await assert.rejects(runClaudeFixtureFlow(options, {}));
  assert.equal(seenUrls.length, 0, 'unisolated env must fail closed before issuing any HTTP request');

  // Verify every loopbackJson(...) call site in claude-fixture-flow forwards env.
  const src = fs.readFileSync(new URL('./verify-firefox-mcp-claude-fixture-flow.mjs', import.meta.url), 'utf8');
  const calls = [];
  for (const m of src.matchAll(/\bloopbackJson\(/g)) {
    let depth = 0, i = m.index + 'loopbackJson'.length;
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')' && --depth === 0) { calls.push(src.slice(m.index, i + 1)); break; }
    }
  }
  assert.equal(calls.length, 16, `expected 16 loopbackJson call sites, got ${calls.length}`);
  for (const call of calls) {
    assert.match(call, /\benv\b/, `every loopbackJson call must forward explicit env: ${call}`);
  }
});

test('2b. claude-fixture-flow: claudeFixtureOptions rejects .. traversal and control bytes in --profile', () => {
  for (const badProfile of [
    '/private/tmp/egdesk-chat-test-unit/../real-profile',
    '/private/tmp/egdesk-chat-test-unit\0evil',
    '/private/tmp/egdesk-chat-test-unit\nline2',
  ]) {
    assert.throws(
      () => claudeFixtureOptions(['--profile', badProfile], CLAUDE_ENV, CLAUDE_NOW),
      `must reject unsafe profile path: ${JSON.stringify(badProfile)}`,
    );
  }
});

test('2c. claude-fixture-flow: claudeFixtureChatNavigable & assertClaudeRateUi reject Infinity, inverted rects, and NaN percent', () => {
  const baseObserved = () => ({
    shellCount: 1,
    shell: { left: 500, top: 100, right: 900, bottom: 700, width: 400, height: 600 },
    dock: { left: 300, top: 750, right: 900, bottom: 790, width: 600, height: 40 },
    view: { width: 1200, height: 800 },
    navigation: [{ rect: { left: 520, top: 140, right: 550, bottom: 170, width: 30, height: 30 }, disabled: false, hittable: true }],
    camera: { pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 }, zoom: 1, zoomTarget: 1 },
  });
  assert.equal(claudeFixtureChatNavigable(baseObserved()), true);

  const infWidth = baseObserved();
  infWidth.navigation[0].rect.width = Infinity;
  assert.equal(claudeFixtureChatNavigable(infWidth), false, 'Infinity rect width must be rejected');

  const inverted = baseObserved();
  inverted.navigation[0].rect = { left: 550, top: 140, right: 520, bottom: 170, width: 30, height: 30 };
  assert.equal(claudeFixtureChatNavigable(inverted), false, 'inverted rect (right < left) must be rejected');

  const nanRateRun = {
    runId: 'r1',
    engineId: 'claude',
    rateLimit: { autoResume: false, status: 'allowed_warning', usedPercent: NaN },
  };
  const nanRateUi = {
    runs: [{ runId: 'r1', rateLimit: nanRateRun.rateLimit }],
    rates: [{ level: 'warn', text: 'Claude NaN% 초기화 오전 1:00' }],
  };
  assert.throws(() => assertClaudeRateUi(nanRateRun, nanRateUi, 'warn', '오전 1:00'), /usedPercent/i);
});

// ============================================================================
// 3. verify-firefox-mcp-chat-interaction.mjs
// ============================================================================

test('3a. chat-interaction: import-safe, defaults to QA port 2829 (never live 2828), rejects live ports & screenshot traversal', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-chat-interaction.mjs');
  const defaults = mod.validateChatInteractionConfig([], {});
  assert.equal(defaults.port, '2829', 'default Marionette port must be QA 2829, not live 2828');
  for (const livePort of ['2828', '6000', '39218', '39219', '80', '99999', '--inject']) {
    assert.throws(
      () => mod.validateChatInteractionConfig([], { EGDESK_MARIONETTE_PORT: livePort }),
      `must reject port ${livePort}`,
    );
  }
  for (const badPath of ['../escape.png', '/tmp/../etc/shadow.png', '/tmp/a\0b.png', 'relative.png']) {
    assert.throws(
      () => mod.validateChatInteractionConfig([badPath], { EGDESK_MARIONETTE_PORT: '2829' }),
      `must reject unsafe screenshot path ${badPath}`,
    );
  }
  assert.equal(mod.validateChatInteractionConfig(['-'], { EGDESK_MARIONETTE_PORT: '2829' }).screenshot, '-');
  assert.equal(mod.validateChatInteractionConfig(['/tmp/ok.png'], { EGDESK_MARIONETTE_PORT: '2829' }).screenshot, '/tmp/ok.png');
});

test('3b. chat-interaction: bounded stdout reader enforces buffer cap & malformed JSON tolerance; stopMcpChild safe on unspawned child', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-chat-interaction.mjs');
  const pending = new Map();
  let overflowErr = null;
  let rejectedErr = null;
  pending.set(1, { resolve: () => assert.fail('must not resolve'), reject: err => { rejectedErr = err; } });
  const consume = mod.createBoundedStdoutConsumer(pending, err => {
    overflowErr = err;
    for (const item of pending.values()) item.reject(err);
    pending.clear();
  }, 128);
  assert.doesNotThrow(() => consume('{malformed json line\n'));
  consume('x'.repeat(200));
  assert.match(overflowErr?.message || '', /maximum buffer size/i);
  assert.equal(rejectedErr, overflowErr);

  const unspawned = makeFakeChild({ pid: undefined });
  assert.equal(mod.stopMcpChild(unspawned, 1000), null, 'unspawned child must return immediately without scheduling kill');
  assert.equal(unspawned.stdin.ended, true);
  assert.deepEqual(unspawned.kills, []);
});

test('3c. chat-interaction: cameraTargetChanged & evaluateCanvasWheelAssertions fail closed on NaN/null camera & scroll values', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-chat-interaction.mjs');
  const cam = (x, y, px, py, zoom = 1) => ({ target: { x, y }, pan: { x: px, y: py }, zoom });
  assert.equal(mod.sameCameraTarget(cam(NaN, 0, 0, 0), cam(NaN, 0, 0, 0)), false);
  assert.equal(mod.cameraTargetChanged(cam(NaN, 0, 0, 0), cam(10, 0, 0, 0)), false, 'NaN must never count as camera pan');
  assert.equal(mod.cameraTargetChanged(cam(0, 0, 0, 0), cam(0, 50, 0, 0)), true);

  const nanResult = {
    chatCardId: 'card-1',
    before: { active: 'card-1', focused: true, scrollHeight: 500, clientHeight: 200, scrollTop: null, camera: cam(0, 0, 0, 0) },
    boundary: { camera: cam(0, 0, 0, 0) },
    deselected: { active: null, focused: false, selected: false, camera: cam(0, NaN, 0, NaN) },
    blank: { targetId: 'egd-canvas-viewport' },
    zoomOutClicks: 0,
    maxZoomOutClicks: 10,
    hovered: { active: null, focused: false },
    gapMs: 20,
    inactive: { active: null, focused: false, camera: cam(0, NaN, 0, NaN) },
    settledCamera: cam(0, NaN, 0, NaN),
  };
  const assertions = mod.evaluateCanvasWheelAssertions(nanResult);
  const byName = Object.fromEntries(assertions.map(a => [a.assertion, a.ok]));
  assert.equal(byName['chat starts active, focused and scrollable at bottom'], false, 'null scrollTop must fail');
  assert.equal(byName['inactive chat wheel immediately pans camera target'], false, 'NaN camera target must fail');
  assert.equal(byName['camera actually moves, not only its target'], false, 'NaN pan.y must fail');
});

// ============================================================================
// 4. verify-firefox-mcp-chat-fixture-flow.mjs
// ============================================================================

test('4a. chat-fixture-flow: import-safe, validates fixture port/real-turn/Marionette isolation, forwards env to loopbackJson', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-chat-fixture-flow.mjs');
  const validEnv = {
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_FIXTURE_PORT: '49321',
    EGDESK_QA_FIXTURE_TOKEN: 'wave2-chat-fixture-token-1234',
    EGDESK_QA_REAL_TURN: '0',
  };
  assert.equal(mod.assertChatFixtureEnvironment(validEnv).bridge.port, 49321);
  for (const patch of [
    { EGDESK_QA_FIXTURE_PORT: undefined },
    { EGDESK_QA_FIXTURE_PORT: '39218' },
    { EGDESK_QA_FIXTURE_PORT: '39219' },
    { EGDESK_QA_FIXTURE_PORT: '2828' },
    { EGDESK_QA_FIXTURE_PORT: '6000' },
    { EGDESK_QA_REAL_TURN: '1' },
    { EGDESK_MARIONETTE_PORT: '2828' },
    { EGDESK_MARIONETTE_PORT: '6000' },
  ]) {
    assert.throws(() => mod.assertChatFixtureEnvironment({ ...validEnv, ...patch }), JSON.stringify(patch));
  }
  const src = fs.readFileSync(new URL('./verify-firefox-mcp-chat-fixture-flow.mjs', import.meta.url), 'utf8');
  const calls = [...src.matchAll(/loopbackJson\(([^\n]+)/g)].map(m => m[1]);
  assert.ok(calls.length >= 4);
  for (const call of calls) {
    assert.match(call, /\benv\b/, `every loopbackJson call must pass explicit env: ${call}`);
  }
});

test('4b. chat-fixture-flow: navigation readiness rejects zero-size/inverted rects & zoom<=0; artifact readiness tolerates null clip', () => {
  const src = fs.readFileSync(new URL('./verify-firefox-mcp-chat-fixture-flow.mjs', import.meta.url), 'utf8');
  const navSrc = src.slice(src.indexOf('function createChatNavigationReadiness('), src.indexOf('async function observeChatNavigation('));
  const artSrc = src.slice(src.indexOf('function createArtifactClickReadiness()'), src.indexOf('async function observeArtifactClickTarget('));
  const makeNav = vm.runInNewContext(`(${navSrc.trim()})`);
  const makeArt = vm.runInNewContext(`(${artSrc.trim()})`);

  const goodNav = () => ({
    selector: '.egd-codex-conversation-back', count: 1, threadId: 'room-a', rootId: 'chat-card',
    target: { visible: true, disabled: false, hitCount: 9, clipped: false, inside: true,
      rect: { left: 100, top: 100, right: 140, bottom: 130 } },
    camera: { x: 0, y: 0, zoom: 1, targetX: 0, targetY: 0, targetZoom: 1 },
  });
  for (const mutate of [
    v => { v.target.rect.right = v.target.rect.left; },
    v => { v.target.rect.bottom = v.target.rect.top - 5; },
    v => { v.camera.zoom = 0; v.camera.targetZoom = 0; },
    v => { v.camera.zoom = -1; v.camera.targetZoom = -1; },
  ]) {
    const ready = makeNav('room-a');
    const bad = goodNav();
    mutate(bad);
    assert.equal(ready(bad), false);
    assert.equal(ready(bad), false);
    assert.equal(ready(bad), false, 'degenerate rect or non-positive zoom must never settle as ready');
  }

  const artReady = makeArt();
  const rect = (l, t, w, h) => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h });
  const badArt = {
    matchCount: 1, artifactId: 'a1', runId: 'r1', answerId: 'c1/r1',
    rect: rect(100, 100, 100, 30), logRect: rect(50, 50, 300, 300), scrollTop: 0,
    viewport: rect(0, 0, 800, 600), clippingAncestors: [null],
    visible: true, disabled: false, hittable: true,
  };
  assert.doesNotThrow(() => assert.equal(artReady(badArt), false));
});

// ============================================================================
// 5. verify-firefox-mcp-ontology-interactions.mjs
// ============================================================================

test('5a. ontology-interactions: import-safe, defaults to QA 2829, rejects live ports & path traversal', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-ontology-interactions.mjs');
  const defaults = mod.validateOntologyInteractionsConfig([], {});
  assert.equal(defaults.marionettePort, '2829');
  for (const livePort of ['2828', '6000', '39218', '39219']) {
    assert.throws(() => mod.validateOntologyInteractionsConfig([], { EGDESK_MARIONETTE_PORT: livePort }));
  }
  for (const badOut of ['../escape', '/tmp/../etc/out', '/tmp/a\0b', 'rel/prefix']) {
    assert.throws(() => mod.validateOntologyInteractionsConfig([badOut], { EGDESK_MARIONETTE_PORT: '2829' }));
  }
  assert.throws(() => mod.validateOntologyInteractionsConfig([], { EGDESK_MARIONETTE_PORT: '2829', EGDESK_FIREFOX_MCP_BIN: '/usr/bin/../evil' }));
});

test('5b. ontology-interactions: bounded stdout consumer catches malformed JSON & caps buffer; stopMcpChild safe on unspawned child', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-ontology-interactions.mjs');
  const pending = new Map();
  let overflow = null;
  const consume = mod.createBoundedStdoutConsumer(pending, err => { overflow = err; }, 64);
  assert.doesNotThrow(() => consume('{broken-json-must-not-crash\n'));
  consume('z'.repeat(100));
  assert.match(overflow?.message || '', /maximum buffer size/i);

  const unspawned = makeFakeChild({ pid: undefined });
  assert.equal(mod.stopMcpChild(unspawned, 100), null);
  assert.deepEqual(unspawned.kills, []);
});

test('5c. ontology-interactions: collectOntologyInteractionFailures rejects NaN/null/undefined numeric bypasses', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-ontology-interactions.mjs');
  const passing = () => ({
    setup: { layerPovShiftV: 0 },
    childFocus: {
      selectedRefId: 'present.server.computer', activeLayer: 'physical', breadcrumbRef: 'present.server',
      directChildren: 1, pipCount: 4, pipHasNumbers: false, pipAspectRatios: [1, 1, 1, 1],
    },
    macbookFocus: {
      selectedRefId: 'present.server.computer.macbook', activeLayer: 'physical', breadcrumbRef: 'present.server.computer',
      macosVisible: true, macosIsContext: true, macosIsOverview: false, macosIsBehind: true,
      macosParentRef: 'present.server.computer.macbook',
      macosDepthEdge: { sourceAnchor: 'depth', targetAnchor: 'depth', dx: 0, dy: 40 },
      macosOpacity: 1, frontOcclusionCount: 1, rootLabelAnchor: 'start', rootLegendGapCount: 1,
      edgeLabelCount: 0, relationLabelCount: 0,
      directChildRefs: ['present.server.computer.macbook.cpu', 'present.server.computer.macbook.disk', 'present.server.computer.macbook.ram'],
    },
    breadcrumbBack: { firstParentRef: 'present.server.computer', selectedRefId: 'present.server', activeLayer: 'virtual', breadcrumbCount: 0 },
    panAndWheel: {
      before: { pane: 'present', layer: 'virtual', pan: { x: 0, y: 0 }, zoom: 1 },
      afterDrag: { pan: { x: 20, y: -10 }, zoom: 1 },
      afterWheel: { pan: { x: 40, y: 10 }, zoom: 1 },
      afterZoom: { pan: { x: 40, y: 10 }, zoom: 1.2 },
      activePane: 'present', activeLayer: 'virtual',
      pointerGestureChangedCamera: true, pointerGestureMovedConcepts: true,
      surfaceGeometryFixed: true, cameraContainsSurfaces: false,
      cameraSpace: 'plane', cameraScreenTransformAbsent: true, perspectiveVanishingPointDelta: 5,
      contextGeometryMoved: true, depthEdgeMoved: true, coupledConceptMotionDelta: 1, coupledDepthAligned: true,
      cameraClipPathCount: 2, coupledCameraKeys: ['present:coupled-layers'],
      temporalCoupledConceptMoved: true, temporalEdgeMoved: true, temporalCoupledMotionDelta: 1,
      temporalCoupledMode: 'temporal', temporalCoupledClipPath: 'url(#egd-ontology-v2-layer-clip-future)',
    },
    farLeftClip: { sharedClip: true, pastPanePresent: true, depthEdgePresent: true },
    farDepthClip: {
      activeLayer: 'virtual', activeClipLayer: 'virtual', activeClipPath: 'url(#c-present-virtual)',
      trailingClipLayer: 'physical', trailingClipPath: 'url(#c-present-physical)', overlayClipPath: 'url(#c-present-virtual)',
    },
    futurePane: {
      activePane: 'future', selectedRefId: 'future.server', activeLayer: 'virtual',
      activeVirtualTop: 200, sameSubject: true, distinctSnapshots: true,
      activeCenterDelta: 0.01, activeTilt: { topDy: 0, bottomDy: 0 }, previousTilt: { topDy: 40, bottomDy: 40 },
      sideNodeCounts: { past: 0, present: 2 },
    },
    futureLayerIsolation: {
      activePane: 'future', activeLayer: 'virtual', activeClipLayer: 'virtual', activeClipPath: 'url(#c-future-virtual)',
      trailingClipLayer: 'physical', trailingClipPath: 'url(#c-future-physical)',
    },
    physicalLayer: {
      activeLayer: 'physical', selectedRefId: 'future.server.computer', stripHitLayer: 'physical', hitPhysicalLabel: true,
      minimapContext: '컴퓨터 / PC 주변', minimapCoordinate: '미래 · 물리', physicalIsMain: true,
      layerPovShiftV: -0.17, surfaceDepthOffset: { x: 0, y: 100 }, physicalTop: 200, virtualTop: 100,
      surfaceOverlap: { width: 700, height: 260 }, physicalMainHeight: 400, exposedTrailingHeight: 100,
      activeLayerStrutCount: 2, activeShadowCount: 1, behindSurfaceCount: 3, parallelAngleDelta: 0.01,
      coupledCameraKeys: ['future:coupled-layers'], activeLayerEdgeViolations: 0, sideLabelOnPlane: true,
    },
    futurePhysicalIsolation: {
      activePane: 'future', activeLayer: 'physical', activeClipLayer: 'physical', activeClipPath: 'url(#c-future-physical)',
      trailingClipLayer: 'virtual', trailingClipPath: 'url(#c-future-virtual)',
    },
    emptyPast: {
      activePane: 'past', selectedRefId: null, selectedConceptId: null, pastConceptCount: 0, syntheticEmptyCount: 0,
      emptyStateCount: 1, emptyStateText: 'empty snapshot', edgesTouchingPast: 0,
      activeCenterDelta: 0.01, activeTilt: { topDy: 0, bottomDy: 0 }, nextTilt: { topDy: -40, bottomDy: -40 },
    },
    lifecycle: {
      headerMovedCard: true, headerKeptCamera: true, deskVisibleAfterClose: true,
      focusClassAbsent: true, reopenedConnected: true, reopenedSelected: 'present.server',
    },
  });
  assert.deepEqual(mod.collectOntologyInteractionFailures(passing()), []);

  const mutations = [
    ['pipAspectRatios NaN', d => { d.childFocus.pipAspectRatios = [NaN, 1, 1, 1]; }, 'projected square pips'],
    ['macosDepthEdge NaN', d => { d.macbookFocus.macosDepthEdge.dy = NaN; }, 'perpendicular macos depth edge'],
    ['macosOpacity NaN', d => { d.macbookFocus.macosOpacity = NaN; }, 'spatial-only macos rear-plane occlusion'],
    ['afterDrag pan NaN', d => { d.panAndWheel.afterDrag.pan.x = NaN; }, 'background drag pan'],
    ['afterZoom zoom NaN', d => { d.panAndWheel.afterZoom.zoom = NaN; }, 'ctrl wheel zoom'],
    ['futurePane null centerDelta (JSON Infinity)', d => { d.futurePane.activeCenterDelta = null; }, 'future centered \\_ time geometry'],
    ['futurePane null activeTilt', d => { d.futurePane.activeTilt = null; }, 'future centered \\_ time geometry'],
    ['physicalLayer NaN depthOffset.y', d => { d.physicalLayer.surfaceDepthOffset.y = NaN; }, 'partial physical main view'],
    ['physicalLayer null physicalTop/activeVirtualTop', d => { d.physicalLayer.physicalTop = null; d.futurePane.activeVirtualTop = null; }, 'partial physical main view'],
    ['emptyPast null centerDelta', d => { d.emptyPast.activeCenterDelta = null; }, 'past centered _/ time geometry'],
  ];
  for (const [label, mutate, expectedFailure] of mutations) {
    const data = passing();
    mutate(data);
    const failures = mod.collectOntologyInteractionFailures(data);
    assert.ok(failures.includes(expectedFailure), `${label}: expected "${expectedFailure}" in ${JSON.stringify(failures)}`);
  }
});

// ============================================================================
// 6. verify-firefox-mcp-browser-popups.mjs
// ============================================================================

test('6a. browser-popups: chromeSetPopupPermission & chromeOpenSiteCard reject reserved live ports and out-of-range ports', () => {
  const sandbox = {
    window: { __egdesk: { cardRuntime: { openBrowserCard: () => ({ id: 'c1' }) } } },
    Services: {
      scriptSecurityManager: { createContentPrincipalFromOrigin: o => ({ o }) },
      perms: { ALLOW_ACTION: 1, EXPIRE_SESSION: 1, addFromPrincipal() {}, removeFromPrincipal() {}, testPermissionFromPrincipal: () => 1 },
    },
  };
  sandbox.globalThis = sandbox;
  const runChrome = (fn, arg) => vm.runInNewContext(`(${fn.toString()})(${JSON.stringify(arg)})`, sandbox);

  for (const badPort of [39218, 39219, 2828, 2829, 6000, 80, 99999]) {
    const origin = `http://127.0.0.1:${badPort}`;
    assert.throws(
      () => runChrome(chromeSetPopupPermission, { origin, allow: true }),
      /only for the loopback fixture site/,
      `chromeSetPopupPermission must reject port ${badPort}`,
    );
    assert.throws(
      () => runChrome(chromeOpenSiteCard, { url: `${origin}/popup/unsized`, siteOrigin: origin }),
      /Only the loopback popup fixture page/,
      `chromeOpenSiteCard must reject port ${badPort}`,
    );
  }
});

test('6b. browser-popups: scenarioChecks (same-container, opener-link) & bridgeOpenerCheck reject null===null / undefined===undefined', () => {
  const openerItem = POPUP_SCENARIOS.find(s => s.id === 'opener-message');
  const nullFacts = {
    siteCardId: null,
    sitePage: { role: 'site', opened: 'window', message: true, popupClosed: false },
    siteCardOpen: true,
    siteUserContextId: null,
    route: 'card',
    popupCards: [{ cardId: 'popup-1', userContextId: null, openerCardId: null, locations: [], pages: {} }],
    popupWindows: [],
    newCards: [],
    newWindows: [],
    openCreatedCards: [],
    openCreatedWindows: [],
    overlayWindows: 0,
    provider: { role: 'provider', hasOpener: true, posted: true },
    callback: null,
    callbackReached: false,
  };
  const checks = Object.fromEntries(scenarioChecks(openerItem, nullFacts, { openerLink: true }).map(c => [c.id, c.passed]));
  assert.equal(checks['same-container'], false, 'null === null userContextId must NOT pass same-container');
  assert.equal(checks['opener-link'], false, 'null === null siteCardId/openerCardId must NOT pass opener-link');

  const bridgeCheck = bridgeOpenerCheck(
    [{ topic: 'browser.navigated', payload: { cardId: 'popup-1' } }],
    { siteCardId: undefined, popupCards: [{ cardId: 'popup-1' }] },
  );
  assert.equal(bridgeCheck.passed, false, 'undefined === undefined openerCardId must NOT pass bridge-opener');
});

test('6c. browser-popups: parseCli rejects traversal/control bytes in --profile; createBridgeEventReader forwards explicit env', async () => {
  const deadlineUtc = '2026-10-24T18:00:00Z';
  const before = Date.parse(deadlineUtc) - 60_000;
  for (const badProfile of ['relative/profile', '/tmp/qa/../live', '/tmp/qa\0bad', '/tmp/qa\nbad']) {
    assert.throws(
      () => parsePopupsCli(['--profile', badProfile, '--deadline-utc', deadlineUtc], before),
      `parseCli must reject unsafe profile ${JSON.stringify(badProfile)}`,
    );
  }

  const env = { EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_QA_FIXTURE_PORT: '49322' };
  const calls = [];
  const reader = createBridgeEventReader(async (route, opts) => {
    calls.push({ route, opts });
    return { seq: 5, events: [] };
  }, { env });
  await reader.seq();
  await reader.since(5);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].opts?.env, env, 'seq() must forward explicit env');
  assert.equal(calls[1].opts?.env, env, 'since() must forward explicit env');
});

test('6d. browser-popups: startPopupFixture keeps post-listen error listeners attached and closes idempotently', async t => {
  const listeningServers = [];
  const origListen = http.Server.prototype.listen;
  t.mock.method(http.Server.prototype, 'listen', function patchedListen(...args) {
    listeningServers.push(this);
    return origListen.apply(this, args);
  });
  const fixture = await startPopupFixture();
  try {
    assert.ok(listeningServers.length >= 2);
    for (const server of listeningServers) {
      if (!server.listening) continue;
      assert.ok(server.listenerCount('error') >= 1, 'listening fixture server must keep an error listener attached');
      assert.doesNotThrow(() => server.emit('error', new Error('simulated post-listen reset')));
    }
  } finally {
    await fixture.close();
    await fixture.close(); // idempotent close must not hang or throw
  }
});

// ============================================================================
// 7. verify-firefox-mcp-ontology-card.mjs
// ============================================================================

test('7a. ontology-card: import-safe, defaults to QA 2829, rejects live ports & screenshot traversal', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-ontology-card.mjs');
  assert.equal(mod.validateOntologyCardConfig([], {}).marionettePort, '2829');
  for (const livePort of ['2828', '6000', '39218', '39219']) {
    assert.throws(() => mod.validateOntologyCardConfig([], { EGDESK_MARIONETTE_PORT: livePort }));
  }
  for (const badShot of ['../shot.png', '/tmp/../etc/shot.png', '/tmp/s\0.png', 'rel.png']) {
    assert.throws(() => mod.validateOntologyCardConfig([badShot], { EGDESK_MARIONETTE_PORT: '2829' }));
  }
});

test('7b. ontology-card: bounded stdout consumer catches malformed JSON & caps buffer; stopMcpChild safe on unspawned child', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-ontology-card.mjs');
  const pending = new Map();
  let overflow = null;
  const consume = mod.createBoundedStdoutConsumer(pending, err => { overflow = err; }, 64);
  assert.doesNotThrow(() => consume('{invalid-json\n'));
  consume('a'.repeat(100));
  assert.match(overflow?.message || '', /maximum buffer size/i);

  const unspawned = makeFakeChild({ pid: undefined });
  assert.equal(mod.stopMcpChild(unspawned, 500), null);
  assert.deepEqual(unspawned.kills, []);
});

test('7c. ontology-card: collectOntologyCardFailures rejects NaN/null/undefined numeric bypasses', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-ontology-card.mjs');
  const expectedGraph = { sourceHash: 'hash-1' };
  const passing = () => ({
    check: {
      hasApi: true, graphSchemaVersion: 3, graphSourceHash: 'hash-1',
      snapshotCount: 2, occurrenceCount: 14, referenceEdgeCount: 8,
      timeCoordinateCount: 3, outerTimeDeckCount: 0, v2TimeArrowCount: 2,
      activePane: 'present', activeLayer: 'virtual', selectedRefId: 'present.server', selectedConceptId: 'server',
      layerPaneCount: 6, activeCoordinateLayerPaneCount: 2, rootCompositeCount: 1,
      rootLabelAnchor: 'middle', rootLegendGapCount: 0,
      directChildCount: 0, expectedDirectChildCount: 0, crossLayerContextRefs: ['present.server.computer'],
      pipCount: 1, expectedPipCount: 1, overviewCount: 0, expectedOverviewCount: 0, overviewPipCount: 0, expectedOverviewPipCount: 0,
      emptyPastBoxCount: 0, syntheticEmptyBoxCount: 0,
      planeShadowCount: 6, behindSurfaceCount: 3, behindContextCount: 1, behindContextOpacity: 1,
      frontOcclusionCount: 1, frontOcclusionFill: 'rgb(10, 20, 30)',
      coupledCameraKeys: ['present:coupled-layers'],
      temporalEdgeAnchorViolations: 0, layerEdgeAnchorViolations: 0, unknownRenderedEdgeCount: 0, edgeLabelCount: 0,
      sidePaneCounts: { past: 0, future: 2 }, sideLabelPresent: true, activeCoordinateWidthRatio: 0.65,
      activeLayerFill: 'rgb(20, 30, 40)', hasSearch: false, hasInspector: false,
      deskChromeVisible: true, globalFocusClassAbsent: true,
      minimap: { count: 1, layerPaneCount: 2, activeTimeCount: 2, activeLayerCount: 1, nodeCount: 4, selectedNodeCount: 1, toolCount: 3, toolsInteractive: true, zoomLabel: '100%' },
      v2MinimapLayerPaneCount: 2, v2MinimapViewportCount: 1,
      mode: 'composite', hasSourceRef: true, dirty: true,
    },
    shellCheck: {
      mounted: true, kind: 'ontology', inputPolicy: 'adapter-owned', titlebarCount: 1, identityCount: 1,
      toolbarCount: 0, progressCount: 0, resizeHandleCount: 8, minimizeDisabled: true, maximizeInteractive: true, titlebarHeight: 32,
    },
    boundaryCheck: { count: 2, violations: 0, routes: [] },
    minimapLegendCheck: {
      contextTitle: '회사 서버 주변', contextCoordinate: '현재 · 가상', legendText: '가상|물리|선택|화면',
      legendSwatchCount: 4, overlaysPassClicks: true, scope: 'active-pane', phase: 'present',
      panePhases: ['present'], nodePhases: ['present'], plotCoverage: { width: 0.95, height: 0.95 },
    },
    stackCheck: {
      depthOffset: { x: 0, y: 100 }, overlap: { width: 700, height: 265 }, layerHeightRatio: 1,
      virtualSize: { width: 700, height: 400 }, physicalSize: { width: 700, height: 400 },
      exposedPhysicalHeight: 100, dockClearance: 40, trailingContextHeight: 30, layerStrutCount: 6,
      cameraClipPath: 'url(#c)', depthEdgeClipPath: 'url(#c)',
      activeNodeClipLayer: 'virtual', activeNodeClipPath: 'url(#c-present-virtual)',
      trailingNodeClipLayer: 'physical', trailingNodeClipPath: 'url(#c-present-physical)',
      cameraOverlayClipPath: 'url(#c-present-virtual)', sideLayerClipViolations: 0,
      pastSlant: 40, futureSlant: 40,
      pastTimePlaneTilt: { topDy: 40, bottomDy: 40 }, futureTimePlaneTilt: { topDy: -40, bottomDy: -40 },
    },
    polishCheck: { pipAspectRatios: [1], sideBoxesInsideStage: true, hasInteractionHint: true },
  });
  assert.deepEqual(mod.collectOntologyCardFailures(passing(), expectedGraph), []);

  const mutations = [
    ['titlebarHeight NaN', d => { d.shellCheck.titlebarHeight = NaN; }, 'Ontology Desk Window Shell'],
    ['pipAspectRatios NaN', d => { d.polishCheck.pipAspectRatios = [NaN]; }, 'projected child pip aspect'],
    ['depthOffset.y NaN', d => { d.stackCheck.depthOffset.y = NaN; }, 'partial layer depth'],
    ['virtualSize null', d => { d.stackCheck.virtualSize = null; }, 'partial layer depth'],
    ['physicalSize null', d => { d.stackCheck.physicalSize = null; }, 'partial layer depth'],
    ['behindContextOpacity NaN', d => { d.check.behindContextOpacity = NaN; }, 'layer shading and behind context'],
    ['boundaryCheck.count undefined', d => { d.boundaryCheck.count = undefined; }, 'boundary-aligned unlabeled edge grammar'],
    ['activeCoordinateWidthRatio NaN', d => { d.check.activeCoordinateWidthRatio = NaN; }, 'active time-coordinate space use'],
    ['minimap.nodeCount undefined', d => { d.check.minimap.nodeCount = undefined; }, 'active-pane minimap structure'],
    ['plotCoverage.width NaN', d => { d.minimapLegendCheck.plotCoverage.width = NaN; }, 'active-pane distribution minimap'],
  ];
  for (const [label, mutate, expectedFailure] of mutations) {
    const data = passing();
    mutate(data);
    const failures = mod.collectOntologyCardFailures(data, expectedGraph);
    assert.ok(failures.includes(expectedFailure), `${label}: expected "${expectedFailure}" in ${JSON.stringify(failures)}`);
  }
});

// ============================================================================
// 8. verify-semantic-zoom.mjs
// ============================================================================

async function loadSemanticZoomHelpers() {
  const mod = await import('./verify-semantic-zoom.mjs');
  if (typeof mod.assertLevel === 'function' && typeof mod.localOutput === 'function') {
    return mod;
  }
  // Negative-control fallback for unpatched a3d83be6 where helpers were module-private:
  // execute the exact original helper source from verify-semantic-zoom.mjs in vm.
  const src = fs.readFileSync(new URL('./verify-semantic-zoom.mjs', import.meta.url), 'utf8');
  const ioSlice = src.slice(src.indexOf('function localOutput('), src.indexOf('async function screenshotInto('));
  const assertSlice = src.slice(src.indexOf('function owned('), src.indexOf('async function main('));
  return vm.runInNewContext(
    `${ioSlice}\n${assertSlice}\n({ localOutput, assertStable, assertLevel, assertCenteredIcon, assertNonoverlap })`,
    { assert, fs, path, assertQaEvidenceDirectory },
  );
}

test('8a. semantic-zoom: assertLevel rejects proxyTabIndex: null (null>=0 bypass) and empty proxy title', async () => {
  const { assertLevel } = await loadSemanticZoomHelpers();
  const makeObs = (patch = {}) => ({
    cards: [{
      id: 'c1', kind: 'browser', level: 'outline', semantic: { level: 'outline' },
      proxy: { level: 'outline', kind: 'browser', ariaLabel: 'browser Test Title', title: 'Test Title', visible: true, ...(patch.proxy || {}) },
      accessibility: {
        ariaHidden: null, originalAxViolations: 0, tabStopViolations: 0,
        focusInsideOriginal: false, proxyInheritedAriaHidden: false, proxyTabIndex: 0,
        ...(patch.accessibility || {}),
      },
    }],
  });
  assertLevel(makeObs(), ['c1'], 'outline');
  assert.throws(
    () => assertLevel(makeObs({ accessibility: { proxyTabIndex: null } }), ['c1'], 'outline'),
    'null proxyTabIndex must NOT pass >= 0 keyboard reachability check',
  );
  assert.throws(
    () => assertLevel(makeObs({ proxy: { title: '' } }), ['c1'], 'outline'),
    'empty proxy title must NOT pass ariaLabel.includes("") check',
  );
});

test('8b. semantic-zoom: assertStable, assertCenteredIcon, and assertNonoverlap reject null/zero/negative/NaN geometry', async () => {
  const { assertStable, assertCenteredIcon, assertNonoverlap } = await loadSemanticZoomHelpers();

  const nullStable = {
    chromeUri: 'chrome://browser/content/browser.xhtml', hasDock: true, browserActor: null,
    camera: { pan: { x: null, y: null }, zoom: null },
    cards: [{
      id: 'c1', ownedNodeIntact: true, worldStyle: {}, persisted: {}, browser: null,
      semantic: { screen: { x: null, y: null }, world: { x: null, y: null } },
    }],
  };
  assert.throws(() => assertStable(nullStable, nullStable, ['c1']), 'null screen/world/camera must not pass via null-null=0');

  assert.throws(
    () => assertCenteredIcon({ id: 'c1', proxy: { rect: { cx: null, cy: null, width: 40, height: 40 }, iconRect: { cx: null, cy: null, width: 20, height: 20 } } }),
    'null cx/cy must not pass Math.abs(null - null) <= 2',
  );

  assert.throws(
    () => assertNonoverlap({ x: 10, y: 10, width: 0, height: 0 }, { x: 10, y: 10, width: 40, height: 40 }),
    'zero-size rect must not pass non-overlap check',
  );
  assert.throws(
    () => assertNonoverlap({ x: null, y: 10, width: null, height: 40 }, { x: 10, y: 10, width: 40, height: 40 }),
    'null rect fields must not pass non-overlap check',
  );
});

test('8c. semantic-zoom: localOutput rejects path traversal and control bytes in output filenames', async t => {
  const { localOutput } = await loadSemanticZoomHelpers();
  const dir = createQaEvidenceDirectory();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const badName of ['../escape.json', 'sub/nested.json', 'a\\b.json', 'bad\0.json', '..']) {
    assert.throws(() => localOutput(dir, badName), `localOutput must reject ${JSON.stringify(badName)}`);
  }
  assert.equal(localOutput(dir, 'ok.json'), path.join(dir, 'ok.json'));
});
