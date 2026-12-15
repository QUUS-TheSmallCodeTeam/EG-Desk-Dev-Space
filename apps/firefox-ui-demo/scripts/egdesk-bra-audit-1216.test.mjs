// 임시 이름(승인 대기): Round 2026-12-16 lane bra-audit-1216 regression suite.
// Covers verified security, race, leak, crash, and cross-realm fixes across:
//   1. helper/egdesk-browser-reflex.mjs
//   2. helper/egdesk-browser-tool-runtime.mjs
//   3. overlay/resources/EGDeskAgentOn.sys.mjs
//   4. overlay/resources/EGDeskBrowserCookieImport.sys.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { randomUUID, webcrypto } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { conversationAuthority } from '../helper/egdesk-browser-authority.mjs';
import {
  buildReflexCandidates,
  controlLines,
  decideReflexStep,
  readOnlyPress,
  runBrowserReflex,
} from '../helper/egdesk-browser-reflex.mjs';
import {
  createBrowserToolService,
  NAMED_CHANGE,
  sameSiteNavigation,
} from '../helper/egdesk-browser-tool-runtime.mjs';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import { createBrowserCookieImporter } from '../overlay/resources/EGDeskBrowserCookieImport.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const encoder = new TextEncoder();

// ============================================================================
// 1. helper/egdesk-browser-reflex.mjs (BRA-01 .. BRA-05)
// ============================================================================

function reflexSnapshot(url, elements = [], extra = {}) {
  return {
    cardId: 'card-1',
    documentId: 'doc-1',
    revision: 1,
    readyState: 'complete',
    url,
    title: 'Test Page',
    viewport: { width: 1200, height: 800, devicePixelRatio: 1 },
    scroll: { x: 0, y: 0, maxY: 0 },
    text: ['Test page body'],
    interactiveElements: elements,
    ...extra,
  };
}

function decisionClient(handler) {
  return {
    async decide(req) {
      const answers = {};
      for (const q of req.questions) {
        answers[q.name] = await handler(q, req);
      }
      return { answers, usage: { inputTokens: 10, outputTokens: 2 }, latencyMs: 1 };
    },
  };
}

const yes = () => ({ type: 'predicate', probability: 0.98 });
const no = () => ({ type: 'predicate', probability: 0.02 });
const pick = choice => ({ type: 'choice', choice, confidence: 0.96, probabilities: [{ value: choice, probability: 0.96 }, { value: 'blocked', probability: 0.04 }] });

test('BRA-01: buildReflexCandidates excludes Sensitive field, Verification/Security code and 인증 코드 from fill candidates and controlLines', { timeout: 5000 }, () => {
  const snap = reflexSnapshot('https://example.test/verify', [
    { ref: 'f1', role: 'textbox', tag: 'input', label: 'Sensitive field', value: 'SECRET_1', href: '', disabled: false },
    { ref: 'f2', role: 'textbox', tag: 'input', label: 'Verification code', value: 'SECRET_2', href: '', disabled: false },
    { ref: 'f3', role: 'textbox', tag: 'input', label: 'Security code', value: 'SECRET_3', href: '', disabled: false },
    { ref: 'f4', role: 'textbox', tag: 'input', label: '인증 코드', value: 'SECRET_4', href: '', disabled: false },
  ]);
  const built = buildReflexCandidates(snap);
  assert.equal(built.options.length, 0, 'sensitive fields must never become fill options');
  assert.equal(built.excluded.sensitive, 4);
  const lines = controlLines(snap).join('\n');
  for (const secret of ['SECRET_1', 'SECRET_2', 'SECRET_3', 'SECRET_4']) {
    assert.equal(lines.includes(secret), false, `controlLines must not leak ${secret}`);
  }
});

test('BRA-02: post submit and readOnlyPress enforce region classifier and ancestor regionLabels', { timeout: 5000 }, () => {
  const pageUrl = 'https://example.test/settings';
  const postDeleteRegion = {
    ref: 'b1', role: 'button', tag: 'button', label: 'Confirm', value: '', href: '', disabled: false,
    nav: {
      type: 'submit', sensitiveRegion: false, regionLabel: 'Delete account', regionLabels: ['Delete account'],
      form: { method: 'post', sensitive: false, fields: ['text', 'submit'], submitUrl: 'https://example.test/api/account' },
    },
  };
  const postNestedPayment = {
    ref: 'b2', role: 'button', tag: 'button', label: 'Confirm', value: '', href: '', disabled: false,
    nav: {
      type: 'submit', sensitiveRegion: false, regionLabel: 'Summary', regionLabels: ['Summary', 'Payment details'],
      form: { method: 'post', sensitive: false, fields: ['text', 'submit'], submitUrl: 'https://example.test/api/step' },
    },
  };
  const snap = reflexSnapshot(pageUrl, [postDeleteRegion, postNestedPayment]);
  const built = buildReflexCandidates(snap, { askSite: true, authority: { layer: 'conversation' } });
  assert.equal(built.options.some(o => o.item.postUrl), false, 'POST inside delete or nested payment region must never be admitted');
  assert.equal(built.excluded.gated, 2);

  const getNestedDelete = {
    ref: 'b3', role: 'button', tag: 'button', label: 'Search', value: '', href: '', disabled: false,
    nav: {
      type: 'submit', sensitiveRegion: false, regionLabel: 'Options', regionLabels: ['Options', 'Delete account'],
      form: { method: 'get', sensitive: false, fields: ['text', 'submit'], submitUrl: 'https://example.test/search?q=1' },
    },
  };
  const getNestedPay = {
    ref: 'b4', role: 'button', tag: 'button', label: 'Search', value: '', href: '', disabled: false,
    nav: {
      type: 'submit', sensitiveRegion: false, regionLabel: 'Options', regionLabels: ['Options', 'Payment'],
      form: { method: 'get', sensitive: false, fields: ['text', 'submit'], submitUrl: 'https://example.test/search?q=2' },
    },
  };
  assert.equal(readOnlyPress(getNestedDelete, snap), null, 'readOnlyPress must reject ancestor delete region');
  assert.equal(readOnlyPress(getNestedPay, snap), null, 'readOnlyPress must reject ancestor payment region');
});

test('BRA-03: controlLines tolerates null interactiveElements entries and filters sensitive choice values', { timeout: 5000 }, () => {
  const snap = reflexSnapshot('https://example.test/form', [
    null,
    undefined,
    {
      ref: 'r1', role: 'radio', tag: 'input', label: 'Action', value: 'Delete account',
      selectedLabel: '', checked: true, disabled: false, choice: { inForm: true, regionLabels: null },
    },
    {
      ref: 'r2', role: 'radio', tag: 'input', label: 'Size', value: 'medium',
      selectedLabel: 'Medium', checked: true, disabled: false, choice: { inForm: true, regionLabels: [] },
    },
  ]);
  const lines = controlLines(snap);
  assert.equal(lines.some(line => line.includes('Delete account')), false, 'sensitive choice value must not leak into controlLines');
  assert.equal(lines.some(line => line.includes('Medium')), true, 'safe choice stays visible');
});

test('BRA-04: malformed http:// URLs never throw TypeError in buildReflexCandidates or decideReflexStep', { timeout: 5000 }, async () => {
  const snap = reflexSnapshot('https://example.test/page', [
    { ref: 'l1', role: 'link', tag: 'a', label: 'Broken 1', href: 'http://', value: '', disabled: false },
    { ref: 'l2', role: 'link', tag: 'a', label: 'Broken 2', href: 'https://example.com:99999/path', value: '', disabled: false },
    {
      ref: 'p1', role: 'button', tag: 'button', label: 'Confirm', value: '', href: '', disabled: false,
      nav: {
        type: 'submit', sensitiveRegion: false, regionLabel: '',
        form: { method: 'post', sensitive: false, fields: ['text', 'submit'], submitUrl: 'https://[::1' },
      },
    },
  ]);
  const built = buildReflexCandidates(snap, { isAllowedUrl: () => true, askSite: true, authority: { layer: 'conversation' } });
  assert.ok(Array.isArray(built.options));

  const res = await decideReflexStep({
    goal: '첫 번째 검색 결과 열어줘',
    snapshot: snap,
    options: [{ value: '[L1] Bad', description: 'link', item: { kind: 'navigate', element: { ref: 'l1', label: 'Bad', href: 'http://' } } }],
    resultOnly: true,
    motion: null,
    client: decisionClient(q => (q.name.startsWith('ps_') ? no() : q.name === 'goal_met' ? no() : no())),
    thresholds: { choice: 0.75, margin: 0.15, done: 0.8, pageState: 0.7 },
  });
  assert.equal(res.kind, 'user_context');
});

test('BRA-05a: actThroughChange checks isDecisionCurrent after post-decision look before dispatching', { timeout: 5000 }, async () => {
  let decisionCurrent = true;
  let observeCount = 0;
  let clickCount = 0;
  const viewBtn = {
    ref: 'b1', role: 'button', tag: 'button', label: 'Details', value: '', href: '', disabled: false,
    nav: { type: 'button', form: null, sensitiveRegion: false, regionLabel: '', controls: { text: 'Detail panel' } },
  };
  const result = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Show Details',
    maxSteps: 1,
    isDecisionCurrent: () => decisionCurrent,
    client: decisionClient(q => {
      if (q.name === 'browser_requested_motion') return pick('none');
      if (q.name.startsWith('ps_') || q.name === 'goal_met' || q.name === 'change_wait') return no();
      return pick('[B1] Details');
    }),
    callTool: async (name) => {
      if (name === 'egdesk_browser_observe') {
        observeCount++;
        // obs-1: initial step; obs-2: actThroughChange round-1 pre-decision look; obs-3: post-decision look right before act
        if (observeCount === 3) decisionCurrent = false;
        return { observationId: `obs-${observeCount}`, snapshot: reflexSnapshot('https://example.test/', [viewBtn], { revision: observeCount }) };
      }
      if (name === 'egdesk_browser_click') {
        clickCount++;
        throw Object.assign(new Error('stale'), { code: 'BROWSER_OBSERVATION_STALE', staleBy: 'revision' });
      }
      return { status: 'ok' };
    },
  });
  assert.equal(result.outcome, 'fallback');
  assert.equal(result.reason, 'evidence_unavailable');
  assert.equal(observeCount, 3);
  assert.equal(clickCount, 1, 'stale re-approved click must not be dispatched after decision turns non-current');
});

test('BRA-05b: actThroughChange checks isDecisionCurrent on round-2 re-look before reusing approved target', { timeout: 5000 }, async () => {
  let decisionCurrent = true;
  let observeCount = 0;
  let clickCount = 0;
  const viewBtn = {
    ref: 'b1', role: 'button', tag: 'button', label: 'Details', value: '', href: '', disabled: false,
    nav: { type: 'button', form: null, sensitiveRegion: false, regionLabel: '', controls: { text: 'Detail panel' } },
  };
  const result = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Show Details',
    maxSteps: 1,
    isDecisionCurrent: () => decisionCurrent,
    client: decisionClient(q => {
      if (q.name === 'browser_requested_motion') return pick('none');
      if (q.name.startsWith('ps_') || q.name === 'goal_met' || q.name === 'change_wait') return no();
      return pick('[B1] Details');
    }),
    callTool: async (name) => {
      if (name === 'egdesk_browser_observe') {
        observeCount++;
        // obs-1: initial; obs-2: round-1 pre-decision; obs-3: round-1 post-decision; obs-4: round-2 re-look (reusing approved)
        if (observeCount === 4) decisionCurrent = false;
        return { observationId: `obs-${observeCount}`, snapshot: reflexSnapshot('https://example.test/', [viewBtn], { revision: observeCount }) };
      }
      if (name === 'egdesk_browser_click') {
        clickCount++;
        throw Object.assign(new Error('stale'), { code: 'BROWSER_OBSERVATION_STALE', staleBy: 'revision' });
      }
      return { status: 'ok' };
    },
  });
  assert.equal(result.outcome, 'fallback');
  assert.equal(result.reason, 'evidence_unavailable');
  assert.equal(observeCount, 4);
  assert.equal(clickCount, 2, 'round-2 approved target must not be dispatched once decision is no longer current');
});

test('BRA-05c: postUrl settle does not re-run observe/wait after abort and returns aborted', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  let observeCalls = 0;
  let waitCalls = 0;
  const submitBtn = {
    ref: 'sub', role: 'button', tag: 'button', label: 'Send form', value: '', href: '', disabled: false,
    nav: {
      type: 'submit', sensitiveRegion: false, regionLabel: '',
      form: { method: 'post', sensitive: false, fields: ['text', 'submit'], submitUrl: 'https://example.test/post' },
    },
  };
  const result = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Send form now',
    maxSteps: 1,
    textComboboxes: true,
    signal: controller.signal,
    isDecisionCurrent: () => true,
    authority: conversationAuthority({ requestId: `bra-05c-${randomUUID()}` }, 'Send form now'),
    client: decisionClient(q => {
      if (q.name === 'browser_requested_motion') return pick('none');
      if (q.name.startsWith('ps_') || q.name === 'goal_met') return no();
      if (q.name === 'post_requested' || q.name === 'choice_requested') return yes();
      return pick('[B1] Send form');
    }),
    callTool: async (name) => {
      if (name === 'egdesk_browser_observe') {
        observeCalls++;
        return { observationId: `obs-${observeCalls}`, snapshot: reflexSnapshot('https://example.test/form', [submitBtn]) };
      }
      if (name === 'egdesk_browser_click') {
        controller.abort();
        throw Object.assign(new Error('timeout'), { code: 'BROWSER_UI_TIMEOUT' });
      }
      if (name === 'egdesk_browser_wait') {
        waitCalls++;
        return { status: 'wait-timeout' };
      }
      return { status: 'ok' };
    },
  });
  assert.equal(result.outcome, 'aborted');
  assert.equal(observeCalls, 1, 'no post-abort settle observe calls');
  assert.equal(waitCalls, 0, 'no post-abort settle wait calls');
});

// ============================================================================
// 2. helper/egdesk-browser-tool-runtime.mjs (BRA-06 .. BRA-10)
// ============================================================================

const BASE_RUN = { answerId: 'ans-1', runId: 'run-1', clientThreadId: 'thread-1', status: 'inProgress' };

function makeSource(cardId = 'browser-1', uri = 'https://example.test/start') {
  return {
    id: `src-${cardId}`,
    kind: 'browser',
    selectedByUser: true,
    browserToolPermission: 'interact',
    sourceRef: { viewId: cardId, profileId: 'prof-1', accountId: 'acc-1', uri },
    browserToolIdentity: { cardEpoch: `epoch-${cardId}`, engineAccountKey: 'owner-1', authorityEpoch: 1, userContextId: 0 },
    browserToolSelection: { token: `tok-${cardId}`, threadId: 'thread-1' },
  };
}

function makeSnapshot(cardId, url, extra = {}) {
  return {
    cardId,
    documentId: 'doc-1',
    revision: 1,
    readyState: 'complete',
    url,
    title: 'Title',
    viewport: { width: 1000, height: 700, devicePixelRatio: 1 },
    scroll: { x: 0, y: 0, maxY: 0 },
    text: ['Body line'],
    interactiveElements: [],
    ...extra,
  };
}

test('BRA-06: EGDESK_TERMINAL_OPEN_URL blocks opaque sites after post-bind navigation, in request_site, and in open_card', { timeout: 5000 }, async () => {
  const prev = process.env.EGDESK_TERMINAL_OPEN_URL;
  process.env.EGDESK_TERMINAL_OPEN_URL = 'on';
  try {
    let liveUrl = 'https://example.test/start';
    let allowSiteSent = 0;
    const service = createBrowserToolService({
      getOwnerKey: () => 'owner-1',
      sendToUi: async req => {
        if (req.kind === 'bind') {
          return {
            requestId: req.requestId, status: 'bound',
            binding: {
              cardId: req.cardId, cardEpoch: req.selection.cardEpoch, profileId: 'prof-1', accountId: 'acc-1',
              userContextId: 0, engineAccountKey: 'owner-1', authorityEpoch: 1, url: req.selection.selectedUrl,
            },
          };
        }
        if (req.kind === 'allow-site') {
          allowSiteSent++;
          return { requestId: req.requestId, status: 'site-allowed', site: req.site };
        }
        if (req.kind === 'open-card') {
          return {
            requestId: req.requestId, status: 'card-opened',
            binding: {
              cardId: 'browser-2', cardEpoch: 'epoch-2', profileId: 'prof-1', accountId: 'acc-1',
              userContextId: 0, engineAccountKey: 'owner-1', authorityEpoch: 1, url: 'https://claude.ai/login',
            },
          };
        }
        if (req.kind === 'observe') {
          const snap = makeSnapshot(req.cardId, liveUrl, {
            text: ['OAuth code: TOP_SECRET_CODE'],
            ...(req.options?.screenshot ? {
              screenshot: {
                send: true, format: 'jpeg', imageUrl: 'data:image/jpeg;base64,/9j/4AAQ',
                width: 100, height: 100, imageScale: 1, maskedRegions: [], maskCount: 0,
              },
            } : {}),
            ...(req.options?.wait ? { wait: { for: req.options.wait.for, outcome: 'met', elapsedMs: 5, matchCount: 1 } } : {}),
          });
          return { requestId: req.requestId, status: 'observed', snapshot: snap };
        }
        return { requestId: req.requestId, status: 'cancelled' };
      },
    });
    const run = { ...BASE_RUN, answerId: 'ans-opaque' };
    await service.bind(run, service.prepare({ selectedSources: [makeSource()] }));

    // (a) request_site on AI provider auth host must be refused before UI send
    await assert.rejects(
      service.dispatch(run, { callId: 'c-site-1', tool: 'egdesk_browser_request_site', arguments: { cardId: 'browser-1', site: 'claude.ai' } }),
      { code: 'BROWSER_CARD_OPAQUE' },
    );
    await assert.rejects(
      service.dispatch(run, { callId: 'c-site-2', tool: 'egdesk_browser_request_site', arguments: { cardId: 'browser-1', site: 'auth.openai.com' } }),
      { code: 'BROWSER_CARD_OPAQUE' },
    );
    await assert.rejects(
      service.dispatch(run, { callId: 'c-site-3', tool: 'egdesk_browser_request_site', arguments: { cardId: 'browser-1', site: 'openai.com' } }),
      { code: 'BROWSER_CARD_OPAQUE' },
    );
    assert.equal(allowSiteSent, 0);

    // (b) Card navigates/redirects to AI auth page after bind: observe, screenshot, wait, wait_text must refuse
    liveUrl = 'https://auth.openai.com/oauth/code';
    await assert.rejects(
      service.dispatch(run, { callId: 'c-obs', tool: 'egdesk_browser_observe', arguments: { cardId: 'browser-1' } }),
      { code: 'BROWSER_CARD_OPAQUE' },
    );
    await assert.rejects(
      service.dispatch(run, { callId: 'c-shot', tool: 'egdesk_browser_screenshot', arguments: { cardId: 'browser-1' } }),
      { code: 'BROWSER_CARD_OPAQUE' },
    );
    await assert.rejects(
      service.dispatch(run, { callId: 'c-wait', tool: 'egdesk_browser_wait', arguments: { cardId: 'browser-1', for: 'load', timeoutMs: 200 } }),
      { code: 'BROWSER_CARD_OPAQUE' },
    );
    await assert.rejects(
      service.dispatch(run, { callId: 'c-wtxt', tool: 'egdesk_browser_wait_text', arguments: { cardId: 'browser-1', text: 'code', timeoutMs: 200 } }),
      { code: 'BROWSER_CARD_OPAQUE' },
    );

    // (c) open_card landing on opaque URL must refuse
    liveUrl = 'https://example.test/start';
    await assert.rejects(
      service.dispatch(run, { callId: 'c-open', tool: 'egdesk_browser_open_card', arguments: { cardId: 'browser-1', url: 'https://example.test/next' } }),
      { code: 'BROWSER_CARD_OPAQUE' },
    );
  } finally {
    if (prev === undefined) delete process.env.EGDESK_TERMINAL_OPEN_URL;
    else process.env.EGDESK_TERMINAL_OPEN_URL = prev;
  }
});

test('BRA-07: procedureJournal scrubs target-value postcondition and expectedTarget.value when displaySafe is false', { timeout: 5000 }, async () => {
  const secretBefore = 'OLD_SECRET_9911';
  const secretFill = 'NEW_OTP_774422';
  const el = {
    ref: 'el_1', role: 'textbox', label: 'OTP Code', href: '', value: secretBefore, tag: 'input',
    disabled: false, displayValueSafe: false,
  };
  let filled = false;
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    procedureFlag: () => true,
    sendToUi: async req => {
      if (req.kind === 'bind') {
        return {
          requestId: req.requestId, status: 'bound',
          binding: {
            cardId: 'browser-1', cardEpoch: 'epoch-browser-1', profileId: 'prof-1', accountId: 'acc-1',
            userContextId: 0, engineAccountKey: 'owner-1', authorityEpoch: 1, url: 'https://example.test/start',
          },
        };
      }
      if (req.kind === 'observe') {
        return { requestId: req.requestId, status: 'observed', snapshot: makeSnapshot('browser-1', 'https://example.test/start', { interactiveElements: [el] }) };
      }
      if (req.kind === 'act') {
        filled = true;
        const afterEl = { ...el, value: secretFill };
        return {
          requestId: req.requestId, status: 'acted',
          receipt: {
            after: makeSnapshot('browser-1', 'https://example.test/start', { revision: 2, interactiveElements: [afterEl] }),
            dispatchReceipt: { actor: 'JSWindowActor', eventDispatched: true, documentStillCurrent: true },
          },
        };
      }
      return { requestId: req.requestId, status: 'cancelled' };
    },
  });
  const run = { ...BASE_RUN, answerId: 'ans-journal' };
  await service.bind(run, service.prepare({ selectedSources: [makeSource()] }));
  const obs = await service.dispatch(run, { callId: 'j-obs', tool: 'egdesk_browser_observe', arguments: { cardId: 'browser-1' } });
  const res = await service.dispatch(run, {
    callId: 'j-fill', tool: 'egdesk_browser_fill',
    arguments: {
      cardId: 'browser-1', observationId: obs.observationId, expectedRevision: 1,
      ref: 'el_1',
      expectedTarget: { ref: 'el_1', role: 'textbox', label: 'OTP Code', href: '', value: secretBefore, tag: 'input' },
      text: secretFill,
      postcondition: { kind: 'target-value', value: secretFill },
    },
  });
  assert.equal(filled, true);
  assert.equal(res.status, 'postcondition-observed');
  const entries = service.procedureJournal.lastRun('thread-1', 'browser-1');
  assert.equal(entries.length, 1);
  const serialized = JSON.stringify(entries[0]);
  assert.equal(serialized.includes(secretFill), false, 'procedureJournal must not retain secret fill value in postcondition');
  assert.equal(serialized.includes(secretBefore), false, 'procedureJournal must not retain prior sensitive expectedTarget.value');
  assert.deepEqual(entries[0].postcondition, { kind: 'target-value' });
  assert.equal(entries[0].expectedTarget.value, '');
});

test('BRA-08: sameSiteNavigation rejects empty-label domain confusion and URL credentials', { timeout: 5000 }, () => {
  assert.equal(sameSiteNavigation('https://victim.com..', 'https://attacker.com..'), false);
  assert.equal(sameSiteNavigation('https://victim..com', 'https://attacker..com'), false);
  assert.equal(sameSiteNavigation('https://.com', 'https://evil..com'), false);
  assert.equal(sameSiteNavigation('https://example.test/a', 'https://user:pass@example.test/b'), false);
  assert.equal(sameSiteNavigation('https://user:pass@example.test/a', 'https://example.test/b'), false);
  // Valid trailing dot still works
  assert.equal(sameSiteNavigation('https://example.com./a', 'https://sub.example.com/b'), true);
});

test('BRA-09: open_card enforces MAX_RUN_CARDS=4 under concurrency and sets card.busy on open_card and request_site', { timeout: 5000 }, async () => {
  const resolvers = [];
  let nextCardNum = 4;
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    timeoutMs: 1000,
    sendToUi: req => {
      if (req.kind === 'bind') {
        return Promise.resolve({
          requestId: req.requestId, status: 'bound',
          binding: {
            cardId: req.cardId, cardEpoch: req.selection.cardEpoch, profileId: 'prof-1', accountId: 'acc-1',
            userContextId: 0, engineAccountKey: 'owner-1', authorityEpoch: 1, url: req.selection.selectedUrl,
          },
        });
      }
      if (req.kind === 'open-card' || req.kind === 'allow-site') {
        return new Promise(resolve => resolvers.push({ req, resolve }));
      }
      return Promise.resolve({ requestId: req.requestId, status: 'observed', snapshot: makeSnapshot(req.cardId, 'https://example.test/start') });
    },
  });
  // Bind 3 cards (MAX_RUN_CARDS = 4, so at most 1 more card may be opened!)
  const run = { ...BASE_RUN, answerId: 'ans-race' };
  await service.bind(run, service.prepare({ selectedSources: [makeSource('browser-1'), makeSource('browser-2'), makeSource('browser-3')] }));

  // Fire 3 concurrent open_card calls: 2 on browser-1 (same-card busy) and 1 on browser-2 (cross-card limit)
  const calls = [
    service.dispatch(run, { callId: 'o1', tool: 'egdesk_browser_open_card', arguments: { cardId: 'browser-1', url: 'https://example.test/1' } }),
    service.dispatch(run, { callId: 'o2', tool: 'egdesk_browser_open_card', arguments: { cardId: 'browser-1', url: 'https://example.test/2' } }),
    service.dispatch(run, { callId: 'o3', tool: 'egdesk_browser_open_card', arguments: { cardId: 'browser-2', url: 'https://example.test/3' } }),
  ];
  // Attach handlers immediately so none become unhandled rejections, then resolve every UI request
  const settledPromise = Promise.allSettled(calls);
  await new Promise(r => setImmediate(r));
  for (const { req, resolve } of resolvers.splice(0)) {
    const id = `browser-${nextCardNum++}`;
    resolve({
      requestId: req.requestId, status: 'card-opened',
      binding: {
        cardId: id, cardEpoch: `epoch-${id}`, profileId: 'prof-1', accountId: 'acc-1',
        userContextId: 0, engineAccountKey: 'owner-1', authorityEpoch: 1, url: req.url,
      },
    });
  }
  const [r1, r2, r3] = await settledPromise;
  assert.equal(r1.status, 'fulfilled');
  assert.equal(r2.status, 'rejected');
  assert.equal(r2.reason?.code, 'BROWSER_CARD_BUSY');
  assert.equal(r3.status, 'rejected');
  assert.equal(r3.reason?.code, 'BROWSER_CARD_LIMIT');
  const listed = await service.dispatch(run, { callId: 'list-1', tool: 'egdesk_browser_list_cards', arguments: { cardId: 'browser-1' } });
  assert.equal(listed.cards.length, 4, 'total cards must never exceed MAX_RUN_CARDS=4');

  // Verify request_site holds card.busy while waiting on user prompt
  const pSite = service.dispatch(run, { callId: 'rs-1', tool: 'egdesk_browser_request_site', arguments: { cardId: 'browser-1', site: 'other.test' } });
  const pObs = service.dispatch(run, { callId: 'obs-during-site', tool: 'egdesk_browser_observe', arguments: { cardId: 'browser-1' } });
  const obsSettled = Promise.allSettled([pObs]);
  await new Promise(r => setImmediate(r));
  for (const { req, resolve } of resolvers.splice(0)) {
    resolve({ requestId: req.requestId, status: 'site-refused', site: 'other.test' });
  }
  const [obsRes] = await obsSettled;
  assert.equal(obsRes.status, 'rejected');
  assert.equal(obsRes.reason?.code, 'BROWSER_CARD_BUSY');
  assert.equal((await pSite).status, 'site-refused');
});

test('BRA-10: cancelRun is idempotent (no duplicate cancels); close_card and NAMED_CHANGE reject BROWSER_RUN_ENDED after cancel', { timeout: 5000 }, async () => {
  let cancelCount = 0;
  let holdClose = null;
  let holdPoll = null;
  let observeCalls = 0;
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: req => {
      if (req.kind === 'bind') {
        return Promise.resolve({
          requestId: req.requestId, status: 'bound',
          binding: {
            cardId: req.cardId, cardEpoch: req.selection.cardEpoch, profileId: 'prof-1', accountId: 'acc-1',
            userContextId: 0, engineAccountKey: 'owner-1', authorityEpoch: 1, url: req.selection.selectedUrl,
          },
        });
      }
      if (req.kind === 'cancel') {
        cancelCount++;
        return Promise.resolve({ requestId: req.requestId, status: 'cancelled' });
      }
      if (req.kind === 'open-card') {
        return Promise.resolve({
          requestId: req.requestId, status: 'card-opened',
          binding: {
            cardId: 'browser-2', cardEpoch: 'epoch-2', profileId: 'prof-1', accountId: 'acc-1',
            userContextId: 0, engineAccountKey: 'owner-1', authorityEpoch: 1, url: req.url,
          },
        });
      }
      if (req.kind === 'close-card') {
        return new Promise(resolve => { holdClose = () => resolve({ requestId: req.requestId, status: 'card-closed' }); });
      }
      if (req.kind === 'observe') {
        observeCalls++;
        if (observeCalls === 1) {
          return Promise.resolve({
            requestId: req.requestId, status: 'observed',
            snapshot: makeSnapshot(req.cardId, 'https://example.test/start', {
              interactiveElements: [{ ref: 'b1', role: 'button', label: 'Start', href: '', value: '', tag: 'button', disabled: false }],
            }),
          });
        }
        return new Promise(resolve => {
          holdPoll = () => resolve({ requestId: req.requestId, status: 'observed', snapshot: makeSnapshot(req.cardId, 'https://example.test/start') });
        });
      }
      if (req.kind === 'act') {
        return Promise.resolve({
          requestId: req.requestId, status: 'acted',
          receipt: {
            after: makeSnapshot(req.cardId, 'https://example.test/start'),
            dispatchReceipt: { actor: 'JSWindowActor', eventDispatched: true, documentStillCurrent: true, clickInputRoute: 'dom-click-no-pointerdown', targetClickObserved: true },
          },
        });
      }
      return Promise.resolve({ requestId: req.requestId, status: 'ok' });
    },
  });

  // (a) Repeat cancelRun must send cancel RPC only once
  const runA = { ...BASE_RUN, answerId: 'ans-c1' };
  await service.bind(runA, service.prepare({ selectedSources: [makeSource()] }));
  await service.cancelRun(runA);
  await service.cancelRun(runA);
  assert.equal(cancelCount, 1, 'second cancelRun must not resend cancel RPCs');

  // (b) close_card cancelled mid-flight rejects with BROWSER_RUN_ENDED
  const runB = { ...BASE_RUN, answerId: 'ans-c2' };
  await service.bind(runB, service.prepare({ selectedSources: [makeSource()] }));
  await service.dispatch(runB, { callId: 'op-1', tool: 'egdesk_browser_open_card', arguments: { cardId: 'browser-1', url: 'https://example.test/2' } });
  const closing = service.dispatch(runB, { callId: 'cl-1', tool: 'egdesk_browser_close_card', arguments: { cardId: 'browser-2' } });
  while (!holdClose) await new Promise(r => setImmediate(r));
  await service.cancelRun(runB);
  holdClose();
  await assert.rejects(closing, { code: 'BROWSER_RUN_ENDED' });

  // (c) NAMED_CHANGE polling cancelled mid-flight rejects with BROWSER_RUN_ENDED
  const runC = { ...BASE_RUN, answerId: 'ans-c3' };
  await service.bind(runC, service.prepare({ selectedSources: [makeSource()] }));
  const obs = await service.dispatch(runC, { callId: 'nc-obs', tool: 'egdesk_browser_observe', arguments: { cardId: 'browser-1' } });
  const clicking = service.dispatch(runC, {
    callId: 'nc-click', tool: 'egdesk_browser_click',
    arguments: {
      cardId: 'browser-1', observationId: obs.observationId, expectedRevision: 1, ref: 'b1',
      expectedTarget: { ref: 'b1', role: 'button', label: 'Start', href: '', value: '', tag: 'button' },
      postcondition: NAMED_CHANGE,
    },
  });
  while (!holdPoll) await new Promise(r => setImmediate(r));
  await service.cancelRun(runC);
  holdPoll();
  await assert.rejects(clicking, { code: 'BROWSER_RUN_ENDED' });
});

// ============================================================================
// 3. overlay/resources/EGDeskAgentOn.sys.mjs (BRA-11 .. BRA-13)
// ============================================================================

function fakeEl(id = '', kind = 'card') {
  const n = { id, kind, isConnected: true, attrs: new Map(), children: [], parent: null, classes: new Set() };
  n.classList = { contains: c => n.classes.has(c) };
  n.setAttribute = (k, v) => n.attrs.set(k, String(v));
  n.getAttribute = k => (n.attrs.has(k) ? n.attrs.get(k) : null);
  n.appendChild = child => { child.parent = n; n.children.push(child); return child; };
  n.remove = () => {
    if (n.parent) { n.parent.children = n.parent.children.filter(c => c !== n); n.parent = null; }
  };
  return n;
}

test('BRA-11: createOnsitePresence and createAgentOn never leave stuck marks/working edges on face/make/timer failures or emitEdge:false', { timeout: 5000 }, () => {
  let failFace = false;
  let failMake = false;
  let failUpdate = false;
  let failTimer = false;
  const timers = new Map();
  let nextId = 1;
  const ctrl = AgentOn.createOnsitePresence({
    isOn: () => true,
    setTimer: (fn, ms) => {
      if (failTimer) throw new Error('timer-unavailable');
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: id => timers.delete(id),
    face: (_a, name) => {
      if (failFace) throw new Error('face-failed');
      return { text: name.slice(0, 1), photo: null, toneClass: '' };
    },
    make: () => {
      if (failMake) throw new Error('make-failed');
      const m = fakeEl('', 'mark');
      m.classes.add(AgentOn.AGENT_ONSITE_CLASS);
      return m;
    },
    update: () => {
      if (failUpdate) throw new Error('update-failed');
    },
  });

  // (a) resolveFace fails while working: drops old working mark and working edge
  const c1 = fakeEl('card-1');
  const workFact = { kind: 'chat', state: 'working', name: 'Codex', statusText: 'working' };
  const failFact = { kind: 'chat', state: 'failed', name: 'Codex', statusText: 'failed' };
  const doneFact = { kind: 'chat', state: 'done', name: 'Codex', statusText: 'done' };
  assert.equal(ctrl.sync(c1, workFact), true);
  assert.equal(ctrl.edgeInfo('card-1')?.state, 'working');
  failFace = true;
  assert.equal(ctrl.sync(c1, failFact), false);
  assert.equal(c1.children.length, 0, 'working mark must not stay stuck when face fails');
  assert.equal(ctrl.edgeInfo('card-1'), null, 'working edge must not stay stuck when face fails');
  failFace = false;

  // (b) renderMark fails after cancelling done timer: drops old mark instead of stranding it untimed
  const c2 = fakeEl('card-2');
  assert.equal(ctrl.sync(c2, doneFact), true);
  assert.equal(c2.children.length, 1);
  failUpdate = true;
  failMake = true;
  assert.equal(ctrl.sync(c2, failFact), false);
  assert.equal(c2.children.length, 0, 'mark whose timer was cancelled must not remain stranded');
  failUpdate = false;
  failMake = false;

  // (c) emitEdge: false transitioning working -> done must clear stale working edge
  const c3 = fakeEl('card-3');
  assert.equal(ctrl.sync(c3, workFact), true);
  assert.equal(ctrl.edgeInfo('card-3')?.state, 'working');
  assert.equal(ctrl.sync(c3, doneFact, { emitEdge: false }), true);
  assert.equal(ctrl.edgeInfo('card-3'), null, 'stale working edge must be cleared when transitioning with emitEdge:false');

  // (d) throwing setTimer must not throw uncaught or leave stuck terminal mark/edge
  const c4 = fakeEl('card-4');
  assert.equal(ctrl.sync(c4, workFact), true);
  failTimer = true;
  assert.doesNotThrow(() => ctrl.sync(c4, null));
  assert.equal(c4.children.length, 0, 'mark removed when done timer throws');
  assert.equal(ctrl.edgeInfo('card-4'), null, 'working edge cleared when done timer throws');
  assert.doesNotThrow(() => ctrl.sync(c4, doneFact));
  assert.equal(c4.children.length, 0);
  assert.equal(ctrl.edgeInfo('card-4'), null, 'edge trace not stored without expiry timer');
  failTimer = false;

  // (e) createAgentOn: throwing clearTimer still removes mark
  const aCard = fakeEl('a-card');
  const aCtrl = AgentOn.createAgentOn({
    isOn: () => true,
    setTimer: () => 42,
    clearTimer: () => { throw new Error('clear-failed'); },
    face: (_a, name) => ({ text: name[0], photo: null, toneClass: '' }),
    make: () => { const m = fakeEl(); m.classes.add(AgentOn.AGENTON_CLASS); return m; },
  });
  assert.equal(aCtrl.sync(aCard, { working: true, name: 'Codex' }), true);
  assert.equal(aCtrl.sync(aCard, null), true); // enters done ring with timer 42
  assert.equal(aCtrl.sync(aCard, { working: true, name: 'Other' }), true); // drops old mark despite clearTimer throwing
  assert.equal(aCard.children.length, 1, 'old mark was removed despite clearTimer throwing');
});

test('BRA-12: onsiteCardFact memo tolerates null/throwing agentOf, trimOnsiteLine bounds max<=0, edge click trims card.id', { timeout: 5000 }, () => {
  assert.equal(AgentOn.onsiteCardFact('memo', { pending: [null], failed: [undefined] }), null);
  const recovered = AgentOn.onsiteCardFact('memo', {
    pending: [null, { agentId: 'a1', agentName: 'Codex' }],
    agentOf: () => { throw new Error('boom'); },
  });
  assert.equal(recovered?.name, 'Codex');
  assert.equal(recovered?.state, 'working');

  assert.equal(AgentOn.trimOnsiteLine('hello world', 0), '');
  assert.equal(AgentOn.trimOnsiteLine('hello world', -3), '');
  assert.equal(AgentOn.trimOnsiteLine('hello world', 1), '…');

  const timers = new Map();
  let next = 1;
  const ctrl = AgentOn.createOnsitePresence({
    isOn: () => true,
    setTimer: (fn, ms) => { const id = next++; timers.set(id, { fn, ms }); return id; },
    clearTimer: id => timers.delete(id),
    face: (_a, name) => ({ text: name[0], photo: null, toneClass: '' }),
    make: () => { const m = fakeEl(); m.classes.add(AgentOn.AGENT_ONSITE_CLASS); return m; },
  });
  const paddedCard = fakeEl('  egd-card-9  ');
  assert.equal(ctrl.sync(paddedCard, { kind: 'chat', state: 'working', name: 'Codex' }), true);
  assert.equal(ctrl.sync(paddedCard, null), true);
  assert.equal(ctrl.edgeInfo('  egd-card-9  ')?.state, 'done');
  assert.equal(ctrl.handleEdgeDotClick(paddedCard), true);
  assert.equal(ctrl.edgeInfo('egd-card-9'), null);
});

test('BRA-13: layoutOnsiteEdgeDots Step 4 re-layout resets Pass-1 top geometry and keeps 0px dock/card overlap', { timeout: 5000 }, () => {
  const viewport = { width: 1280, height: 720 };
  const topRail = { left: 0, top: 0, right: 1280, bottom: 44, width: 1280, height: 44 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708, width: 344, height: 46 };
  const cards = [{ left: 200, top: 44, right: 1272, bottom: 648, width: 1072, height: 604 }];
  // Pass 1 relocates top:c and top:a to Pass T4c near the bottom dock while top:b stays at y=50
  // and collides with untouched left regular dot left:q, triggering Step 4 layoutTopEntries(extraLo, extraHi).
  // Without resetting Pass-1 geometry, packIntervals1D shifts top:a horizontally at stale y=648 into #egd-dock (88px^2 overlap).
  const dots = [
    { key: 'top:b', type: 'view', side: 'top', id: 'b', x: 80, y: 50 },
    { key: 'top:c', type: 'view', side: 'top', id: 'c', x: 160, y: 50 },
    { key: 'top:a', type: 'view', side: 'top', id: 'a', x: 400, y: 50 },
    { key: 'left:q', type: 'view', side: 'left', id: 'q', x: 24, y: 60 },
  ];
  const isOnsite = d => d.id === 'a' || d.id === 'b' || d.id === 'c';
  const measure = d => (isOnsite(d) ? { width: 140, height: 22 } : { width: 22, height: 22 });
  const out = AgentOn.layoutOnsiteEdgeDots(dots, {
    isOnsite,
    measure,
    viewport,
    dock,
    avoidTop: [topRail],
    avoidCards: cards,
  });
  assert.equal(out.filter(isOnsite).length, 3, 'all 3 top pills placed cleanly');
  for (const d of out) {
    if (!isOnsite(d)) continue;
    const rect = AgentOn.onsiteEdgeDotRect(d, measure(d), true);
    assert.equal(AgentOn.edgeRectsOverlapArea(rect, dock), 0, `${d.key} must have 0px dock overlap`);
    assert.equal(AgentOn.edgeRectsOverlapArea(rect, cards[0]), 0, `${d.key} must have 0px card overlap`);
    assert.equal(AgentOn.edgeRectsOverlapArea(rect, topRail), 0, `${d.key} must have 0px top-rail overlap`);
  }
});

// ============================================================================
// 4. overlay/resources/EGDeskBrowserCookieImport.sys.mjs (BRA-14 .. BRA-18)
// ============================================================================

const NOW = 1_900_000_000_123;
const WIN_EPOCH = 11644473600000000n;
const PASS = 'bra-synthetic-passphrase';
const futureUtc = ms => String(WIN_EPOCH + BigInt(ms) * 1000n);

function cookieRow(overrides = {}) {
  return {
    host_key: '.example.test', top_frame_site_key: '', has_cross_site_ancestor: 1,
    name: 'sid', value: 'plain-val', encrypted_value: new Uint8Array(),
    path: '/', expires_utc: futureUtc(NOW + 86400000), is_secure: 1, is_httponly: 1,
    has_expires: 1, is_persistent: 1, samesite: 2, source_scheme: 2, source_port: 443,
    ...overrides,
  };
}

async function encryptV24(host, value) {
  const material = await webcrypto.subtle.importKey('raw', encoder.encode(PASS), 'PBKDF2', false, ['deriveKey']);
  const key = await webcrypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: encoder.encode('saltysalt'), iterations: 1003, hash: 'SHA-1' },
    material, { name: 'AES-CBC', length: 128 }, false, ['encrypt'],
  );
  const digest = new Uint8Array(await webcrypto.subtle.digest('SHA-256', encoder.encode(host)));
  const valBytes = encoder.encode(value);
  const plain = new Uint8Array(digest.length + valBytes.length);
  plain.set(digest); plain.set(valBytes, digest.length);
  const cipher = new Uint8Array(await webcrypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16).fill(32) }, key, plain));
  const out = new Uint8Array(3 + cipher.length);
  out.set([0x76, 0x31, 0x30]); out.set(cipher, 3);
  return out;
}

function fakeGeckoCookieEnv({ pauseSql = false, closeThrows = false, timerDelay } = {}) {
  const base = '/Users/synthetic/Library/Application Support/Google/Chrome';
  const state = {
    files: new Map(), observers: new Map(), identities: [7], jars: new Map(),
    nativeIdentityRecords: new Map([[7, { userContextId: 7, name: 'Existing', icon: 'fingerprint', color: 'blue', public: true }]]),
    inUse: new Set(), rows: [cookieRow()], pendingSqlReject: null, closed: 0,
  };
  for (const p of ['/Users/synthetic', '/Users/synthetic/Library', '/Users/synthetic/Library/Application Support',
    '/Users/synthetic/Library/Application Support/Google', base, `${base}/Default`]) {
    state.files.set(p, { type: 'directory' });
  }
  state.files.set(`${base}/Local State`, { type: 'file', bytes: encoder.encode(JSON.stringify({ profile: { info_cache: { Default: { name: 'Synthetic' } } } })) });
  const hdr = new Uint8Array(50); hdr.set(encoder.encode('SQLite format 3\u0000')); hdr[18] = hdr[19] = 1;
  state.files.set(`${base}/Default/Cookies`, { type: 'file', bytes: hdr });

  class FakeFile {
    constructor(p) { this.path = p; }
    clone() { return new FakeFile(this.path); }
    append(leaf) { this.path += `/${leaf}`; }
    normalize() {}
    exists() { return state.files.has(this.path); }
    isSymlink() { return state.files.get(this.path)?.type === 'symlink'; }
    isDirectory() { return state.files.get(this.path)?.type === 'directory'; }
    isFile() { return state.files.get(this.path)?.type === 'file'; }
    isReadable() { return true; }
    get fileSize() { return state.files.get(this.path)?.bytes?.length || 0; }
  }
  const asRow = data => ({ getResultByName: name => data[name] });
  const cols = ['creation_utc', 'host_key', 'top_frame_site_key', 'name', 'value', 'encrypted_value',
    'path', 'expires_utc', 'is_secure', 'is_httponly', 'last_access_utc', 'has_expires', 'is_persistent',
    'priority', 'samesite', 'source_scheme', 'source_port', 'last_update_utc', 'source_type', 'has_cross_site_ancestor'];
  const sqlite = {
    async openConnection() {
      return {
        TRANSACTION_DEFERRED: 'DEFERRED',
        async executeTransaction(cb) { return cb(this); },
        interrupt() { state.pendingSqlReject?.(new Error('interrupted')); },
        async execute(sql) {
          if (pauseSql && sql.startsWith('PRAGMA table_xinfo')) {
            return new Promise((_r, rej) => { state.pendingSqlReject = rej; });
          }
          if (sql.startsWith('SELECT name FROM sqlite_master')) return [asRow({ name: 'meta' }), asRow({ name: 'cookies' })];
          if (sql.startsWith('SELECT COUNT(*)')) return [asRow({ n: state.rows.length })];
          if (sql.startsWith('SELECT CAST(value')) return [asRow({ v: '24' })];
          if (sql.startsWith('PRAGMA table_xinfo')) return cols.map(name => asRow({
            name, type: name === 'encrypted_value' ? 'BLOB' : ['host_key', 'top_frame_site_key', 'name', 'value', 'path'].includes(name) ? 'TEXT' : 'INTEGER',
            notnull: 1, hidden: 0,
          }));
          if (sql.startsWith('SELECT CAST(COALESCE')) return [asRow({ n: '100' })];
          if (sql.startsWith('SELECT ') && sql.endsWith(' FROM cookies')) return state.rows.map(asRow);
          throw new Error(`unexpected sql: ${sql}`);
        },
        async close() {
          state.closed++;
          if (closeThrows) throw new Error('sqlite-close-failed');
        },
      };
    },
  };
  let nextCtx = 80;
  const identities = {
    getPublicIdentities: () => state.identities.map(id => state.nativeIdentityRecords.get(id)),
    getPublicIdentityFromId: id => state.nativeIdentityRecords.get(id),
    countContainerTabs: id => (state.inUse.has(id) ? 1 : 0),
    create: name => {
      const id = nextCtx++;
      const rec = { userContextId: id, name, icon: 'fingerprint', color: 'blue', public: true };
      state.identities.push(id); state.nativeIdentityRecords.set(id, rec);
      return { ...rec };
    },
    remove: id => {
      state.nativeIdentityRecords.delete(id);
      state.identities = state.identities.filter(x => x !== id);
      return true;
    },
  };
  const services = {
    dirsvc: { get: () => new FakeFile('/Users/synthetic') },
    appinfo: { platformVersion: '158.0' },
    obs: {
      addObserver(obs, topic) { const s = state.observers.get(topic) || new Set(); s.add(obs); state.observers.set(topic, s); },
      removeObserver(obs, topic) { state.observers.get(topic)?.delete(obs); },
    },
    wm: { getEnumerator: () => [] },
    policies: { isAllowed: f => f === 'profileImport' },
    env: { get: () => '' },
    prefs: { getBoolPref: () => true, getIntPref: () => 3000, getChildList: () => [] },
    cookies: {
      get cookies() { return [...state.jars.values()].flat(); },
      add(host, p, name, value, isSecure, isHttpOnly, isSession, expiry, attrs, sameSite, schemeMap, isPartitioned) {
        const jar = state.jars.get(attrs.userContextId) || [];
        jar.push({ host, path: p, name, value, isSecure, isHttpOnly, isSession, expiry, sameSite, schemeMap, isPartitioned, originAttributes: { ...attrs } });
        state.jars.set(attrs.userContextId, jar);
        return { result: 0 };
      },
      getCookiesWithOriginAttributes: pat => state.jars.get(JSON.parse(pat).userContextId) || [],
      removeCookiesWithOriginAttributes: pat => state.jars.delete(JSON.parse(pat).userContextId),
    },
  };
  const globals = {
    crypto: webcrypto, Services: services,
    Ci: { nsIFile: {}, nsILoadContext: {}, nsICookieValidation: { eOK: 0 }, nsIKeychainMigrationUtils: {} },
    Cc: { '@mozilla.org/profile/migrator/keychainmigrationutils;1': { getService: () => ({ getGenericPassword: () => PASS }) } },
    IOUtils: { async read(p, { maxBytes }) { return state.files.get(p).bytes.slice(0, maxBytes); } },
    ChromeUtils: {
      importESModule(url) {
        if (url.includes('AppConstants')) return { AppConstants: { platform: 'macosx' } };
        if (url.includes('PrivateBrowsingUtils')) return { PrivateBrowsingUtils: { isWindowPrivate: () => false } };
        if (url.includes('ContextualIdentityService')) return { ContextualIdentityService: identities };
        if (url.includes('Sqlite')) return { Sqlite: sqlite };
        if (url.includes('Timer')) return { setTimeout: (cb, ms) => setTimeout(cb, timerDelay ?? ms), clearTimeout };
        throw new Error(`unexpected ${url}`);
      },
    },
  };
  const prev = Object.fromEntries(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
  const restore = () => {
    for (const [k, d] of Object.entries(prev)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  };
  const browserWindow = { closed: false, isChromeWindow: true, docShell: {}, document: { nodePrincipal: { isSystemPrincipal: true } } };
  const importer = createBrowserCookieImporter({ browserWindow, profileImportPolicy: 'allow', privateBrowsingId: 0 });
  const activeObservers = () => [...state.observers.values()].reduce((n, set) => n + set.size, 0);
  return { state, importer, restore, activeObservers };
}

test('BRA-14: invalidated/adopted/mutated imports immediately detach Services.obs observers without leaking', { timeout: 5000 }, async () => {
  for (const mode of ['observer-invalidated', 'in-use', 'cookie-changed', 'identity-renamed']) {
    const f = fakeGeckoCookieEnv();
    try {
      const id = (await f.importer.listProfiles({ explicitUserRequest: true })).profiles[0].id;
      const imp = await f.importer.importProfile({ profileId: id, explicitUserConsent: true });
      assert.equal(imp.status, 'imported');
      assert.equal(f.activeObservers(), 3, `${mode}: 3 observers attached after import`);
      if (mode === 'observer-invalidated') {
        for (const obs of [...f.state.observers.get('browsing-context-attached')]) {
          obs.observe({ originAttributes: { userContextId: imp.userContextId } }, 'browsing-context-attached');
        }
        assert.equal(f.activeObservers(), 0, 'observer must detach immediately upon invalidation');
      } else {
        if (mode === 'in-use') f.state.inUse.add(imp.userContextId);
        if (mode === 'cookie-changed') f.state.jars.get(imp.userContextId)[0].value = 'changed';
        if (mode === 'identity-renamed') f.state.nativeIdentityRecords.get(imp.userContextId).name = 'Renamed';
        const disc = await f.importer.discardImport({ userContextId: imp.userContextId });
        assert.equal(disc.status, 'cleanup-required');
        assert.equal(f.activeObservers(), 0, `${mode}: observers must detach when ownership is permanently lost`);
      }
    } finally { f.restore(); }
  }
});

test('BRA-15: watchIdentity does not falsely invalidate containers on default tab when QueryInterface(nsILoadContext) throws', { timeout: 5000 }, async () => {
  const f = fakeGeckoCookieEnv();
  try {
    const id = (await f.importer.listProfiles({ explicitUserRequest: true })).profiles[0].id;
    const imp = await f.importer.importProfile({ profileId: id, explicitUserConsent: true });
    assert.equal(imp.status, 'imported');
    const defaultBrowsingContext = {
      originAttributes: { userContextId: 0 },
      QueryInterface() { throw new Error('NS_NOINTERFACE'); },
    };
    for (const obs of [...f.state.observers.get('browsing-context-attached')]) {
      obs.observe(defaultBrowsingContext, 'browsing-context-attached');
    }
    const disc = await f.importer.discardImport({ userContextId: imp.userContextId });
    assert.deepEqual(disc, { status: 'discarded' });
    assert.equal(f.activeObservers(), 0);
  } finally { f.restore(); }
});

test('BRA-16: readSqlite finally does not clobber cancelled or source-timeout when connection.close() rejects', { timeout: 5000 }, async () => {
  for (const timed of [false, true]) {
    const f = fakeGeckoCookieEnv({ pauseSql: true, closeThrows: true, ...(timed ? { timerDelay: 15 } : {}) });
    try {
      const id = (await f.importer.listProfiles({ explicitUserRequest: true })).profiles[0].id;
      const controller = new AbortController();
      const pending = f.importer.importProfile({ profileId: id, explicitUserConsent: true, signal: controller.signal });
      while (!f.state.pendingSqlReject) await new Promise(r => setImmediate(r));
      if (!timed) controller.abort();
      const res = await pending;
      assert.equal(res.status, timed ? 'failed' : 'cancelled');
      if (timed) assert.equal(res.reason, 'source-timeout');
      assert.equal(f.state.closed, 1);
    } finally { f.restore(); }
  }
});

test('BRA-17: cross-realm Uint8Array works for encrypted cookies, enforces MAX_BYTES, and module has zero instanceof Uint8Array', { timeout: 5000 }, async () => {
  const encrypted = await encryptV24('.example.test', 'cross-realm-secret');
  const foreignBytes = vm.runInNewContext('Uint8Array.from(arr)', { arr: Array.from(encrypted) });
  assert.equal(foreignBytes instanceof Uint8Array, false, 'precondition: genuinely cross-realm Uint8Array');

  let rows = [cookieRow({ value: '', encrypted_value: foreignBytes })];
  const jars = new Map();
  const ids = [7];
  const recs = new Map([[7, { userContextId: 7, name: 'Existing', icon: 'fingerprint', color: 'blue', public: true }]]);
  let nextId = 80;
  const adapter = {
    platform: 'macosx', crypto: webcrypto, randomUUID, now: () => NOW, checkAccess: () => true,
    async readRoot() { return [{ directory: 'Default', name: 'Synthetic' }]; },
    async readSqlite() { return { version: 24, rows, totalRows: rows.length }; },
    getKeychainPassword: () => PASS,
    getIdentityIds: () => [...ids],
    getIdentity: id => recs.get(id) ?? null,
    identityInUse: () => false,
    watchIdentity: () => () => {},
    getCookieCapacity: () => ({ current: 0, max: 3000 }),
    createIdentity: name => {
      const id = nextId++;
      const rec = { userContextId: id, name, icon: 'fingerprint', color: 'blue', public: true };
      ids.push(id); recs.set(id, rec); return { ...rec };
    },
    removeIdentity: id => { recs.delete(id); return true; },
    cookies: {
      add(cookie, attrs) { const j = jars.get(attrs.userContextId) || []; j.push({ ...cookie, isPartitioned: false, originAttributes: { ...attrs } }); jars.set(attrs.userContextId, j); return true; },
      list: attrs => jars.get(attrs.userContextId) || [],
      removeAll: attrs => jars.delete(attrs.userContextId),
    },
  };
  const importer = createBrowserCookieImporter({ profileImportPolicy: 'allow', privateBrowsingId: 0, adapter });
  const id = (await importer.listProfiles({ explicitUserRequest: true })).profiles[0].id;
  const imp = await importer.importProfile({ profileId: id, explicitUserConsent: true });
  assert.equal(imp.status, 'imported');
  assert.equal(jars.get(imp.userContextId)[0].value, 'cross-realm-secret');

  // Oversized cross-realm Uint8Array (>32MB across 3 rows) must hit resource-limit, never sizeOf===0 bypass
  const bigForeign = vm.runInNewContext('new Uint8Array(12 * 1024 * 1024)');
  rows = [
    cookieRow({ name: 'a', value: '', encrypted_value: bigForeign }),
    cookieRow({ name: 'b', value: '', encrypted_value: bigForeign }),
    cookieRow({ name: 'c', value: '', encrypted_value: bigForeign }),
  ];
  const over = await importer.importProfile({ profileId: id, explicitUserConsent: true });
  assert.equal(over.status, 'failed');
  assert.equal(over.reason, 'resource-limit');

  const src = readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskBrowserCookieImport.sys.mjs'), 'utf8');
  assert.equal(/\binstanceof\s+Uint8Array\b/.test(src), false, 'EGDeskBrowserCookieImport must not use instanceof Uint8Array');
});

test('BRA-18: listProfiles preserves enumerated profiles on busy/unrequested rejections and null options never throw', { timeout: 5000 }, async () => {
  assert.equal(createBrowserCookieImporter(null).availability().supported, false);

  let releaseRead = null;
  const jars = new Map();
  const ids = [7];
  const recs = new Map([[7, { userContextId: 7, name: 'Existing', icon: 'fingerprint', color: 'blue', public: true }]]);
  let nextId = 80;
  const adapter = {
    platform: 'macosx', crypto: webcrypto, randomUUID, now: () => NOW, checkAccess: () => true,
    async readRoot() { return [{ directory: 'Default', name: 'Synthetic' }]; },
    async readSqlite() {
      if (!releaseRead) {
        return new Promise(resolve => { releaseRead = () => resolve({ version: 24, rows: [cookieRow()], totalRows: 1 }); });
      }
      return { version: 24, rows: [cookieRow()], totalRows: 1 };
    },
    getKeychainPassword: () => PASS,
    getIdentityIds: () => [...ids],
    getIdentity: id => recs.get(id) ?? null,
    identityInUse: () => false,
    watchIdentity: () => () => {},
    getCookieCapacity: () => ({ current: 0, max: 3000 }),
    createIdentity: name => {
      const id = nextId++;
      const rec = { userContextId: id, name, icon: 'fingerprint', color: 'blue', public: true };
      ids.push(id); recs.set(id, rec); return { ...rec };
    },
    removeIdentity: () => true,
    cookies: {
      add(cookie, attrs) { const j = jars.get(attrs.userContextId) || []; j.push({ ...cookie, isPartitioned: false, originAttributes: { ...attrs } }); jars.set(attrs.userContextId, j); return true; },
      list: attrs => jars.get(attrs.userContextId) || [],
      removeAll: attrs => jars.delete(attrs.userContextId),
    },
  };
  const importer = createBrowserCookieImporter({ profileImportPolicy: 'allow', privateBrowsingId: 0, adapter });
  assert.equal((await importer.listProfiles(null)).reason, 'explicit-user-request-required');
  assert.equal((await importer.importProfile(null)).reason, 'explicit-user-consent-required');

  const id = (await importer.listProfiles({ explicitUserRequest: true })).profiles[0].id;
  // Unrequested listProfiles must not wipe valid enumerated profiles
  assert.equal((await importer.listProfiles()).reason, 'explicit-user-request-required');

  const firstImport = importer.importProfile({ profileId: id, explicitUserConsent: true });
  while (!releaseRead) await new Promise(r => setImmediate(r));
  // Concurrent listProfiles while busy must return busy WITHOUT wiping profiles
  assert.equal((await importer.listProfiles({ explicitUserRequest: true })).reason, 'busy');
  releaseRead();
  assert.equal((await firstImport).status, 'imported');

  // Previously enumerated profile id is still valid after the rejected busy listProfiles call
  const secondImport = await importer.importProfile({ profileId: id, explicitUserConsent: true });
  assert.equal(secondImport.status, 'imported');
});
