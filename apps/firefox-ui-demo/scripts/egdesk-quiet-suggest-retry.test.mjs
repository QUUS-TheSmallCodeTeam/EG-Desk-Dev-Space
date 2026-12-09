// Z-S9 (G2-03; flag EGDESK_QUIET_SUGGEST_RETRY, capability quietSuggestRetry, default off):
// Acceptance tests for suppressing context-suggest failure banners and running
// bounded quiet background retries with immediate cancellation on AbortError,
// newer input, thread switch, disconnect, or unload.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');

const BRIDGE_PATH = path.join(APP_DIR, 'helper/codex-bridge-server.mjs');
const SURFACE_JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const MODULE_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskQuietSuggestRetry.sys.mjs');

const readText = (filePath) => fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');

const SESSION_AUTH = {
  isLoggedIn: true,
  account: { id: 'acct-z-s9', email: 'qa@example.invalid' },
  codexProfileId: 'codex-default',
};
const RESOLUTION_ID = '11111111-2222-4333-8444-555555555555';
const RESOLUTION_ID_2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function makeContextPayload(resolutionId = RESOLUTION_ID, ref = 'egd-file-card-2') {
  return {
    resolutionId,
    policy: 'suggest-only',
    resolvedAt: Date.now(),
    board: { boardId: 'board-1', matchedBy: 'active' },
    candidates: [
      {
        ref,
        kind: 'file',
        score: 0.9,
        reasons: ['visibleLarge'],
        requiresConsent: false,
      },
    ],
  };
}

function makeFakeClock() {
  let nextId = 1;
  const timers = new Map();
  const scheduled = [];
  const cleared = [];
  return {
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { id, fn, ms });
      scheduled.push({ id, ms });
      return id;
    },
    clearTimeout(id) {
      if (timers.has(id)) {
        timers.delete(id);
        cleared.push(id);
      }
    },
    pending() {
      return [...timers.values()];
    },
    scheduled,
    cleared,
    async flushNext() {
      const first = timers.values().next().value;
      if (!first) return false;
      timers.delete(first.id);
      await first.fn();
      await Promise.resolve();
      return true;
    },
    async flushAll(limit = 20) {
      let ran = 0;
      while (timers.size > 0 && ran < limit) {
        await this.flushNext();
        ran++;
      }
      return ran;
    },
  };
}

function makeFakeEl() {
  return function el(tag, attrs = {}, ...children) {
    const node = {
      tag,
      attrs: { ...attrs },
      className: attrs?.class || '',
      data: { ...(attrs?.data || {}) },
      children: children.flat().filter((c) => c != null && c !== false),
      addEventListener() {},
    };
    return node;
  };
}

function findNodes(root, predicate, out = []) {
  if (!root || typeof root !== 'object') return out;
  if (predicate(root)) out.push(root);
  for (const child of root.children || []) {
    if (child && typeof child === 'object') findNodes(child, predicate, out);
  }
  return out;
}

function nodeText(root) {
  if (root == null) return '';
  if (typeof root === 'string' || typeof root === 'number') return String(root);
  return (root.children || []).map((c) => nodeText(c)).join(' ');
}

function extractSection(source, name) {
  const begin = `// EGD-DESIGN-V9-${name}-JS-BEGIN`;
  const end = `// EGD-DESIGN-V9-${name}-JS-END`;
  const startIdx = source.indexOf(begin);
  const endIdx = source.indexOf(end);
  assert.ok(startIdx >= 0 && endIdx > startIdx, `${name} section must exist in eg-desk-surface.uc.js`);
  return source.slice(startIdx, endIdx + end.length);
}

function extractFunctionDeclaration(source, name) {
  const startMatch = new RegExp(`^  (?:async )?function ${name}\\(`, 'm').exec(source);
  assert.ok(startMatch, `top-level function ${name} must exist in eg-desk-surface.uc.js`);
  const startIdx = startMatch.index;
  const endIdx = source.indexOf('\n  }\n', startIdx);
  assert.ok(endIdx > startIdx, `closing brace for ${name} not found`);
  return source.slice(startIdx, endIdx + 4);
}

function createSurfaceSuggestHarness({ quietRetryMod, clock, fetchImpl, signals = null }) {
  const surfaceSource = readText(SURFACE_JS_PATH);
  const sectionSrc = extractSection(surfaceSource, 'QUIETSUGGESTRETRY');
  const buildSrc = extractFunctionDeclaration(surfaceSource, 'buildContextSuggestions');
  const resolveMatch = surfaceSource.match(/    async function resolveContextSuggestions\(threadId, force\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(resolveMatch, 'resolveContextSuggestions must be extractable from eg-desk-surface.uc.js');
  const requestMatch = surfaceSource.match(/    function requestContextSuggestions\(threadId, \{ force = false, immediate = false \} = \{\}\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(requestMatch, 'requestContextSuggestions must be extractable from eg-desk-surface.uc.js');

  const unloadListeners = [];
  const fakeWindow = {
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
    clearTimeout: (id) => clock.clearTimeout(id),
    addEventListener: (ev, fn) => {
      if (ev === 'unload') unloadListeners.push(fn);
    },
    removeEventListener: () => {},
  };

  let composers = [{ dataset: { threadId: 'room-1' } }];
  const fakeDocument = {
    getElementById: (id) => ({ id }),
    querySelectorAll: (sel) => (sel === '.egd-codex-input' ? composers : []),
  };

  const state = {
    codex: {
      connected: true,
      authStatus: SESSION_AUTH,
      activeThreadId: 'room-1',
      threads: [
        { id: 'room-1', engineId: 'codex', inputSources: [] },
        { id: 'room-2', engineId: 'codex', inputSources: [] },
      ],
    },
    contextSuggest: { unsupportedUntil: 0, byThread: {} },
  };

  let importCount = 0;
  const QuietSuggestRetryProxy = new Proxy({}, {
    get(_, key) {
      importCount++;
      return quietRetryMod[key];
    },
  });

  let emits = 0;
  const currentSignals = signals || {
    explicit: [],
    visible: [{ kind: 'file', ref: 'egd-file-card-2', area: 0.3 }],
    cluster: [],
    recent: [],
  };

  const harnessSrc = `
    let contextSuggestTimer = 0;
    let contextSuggestSeq = 0;
    const CONTEXT_SUGGEST_DEBOUNCE_MS = 400;
    const CONTEXT_SUGGEST_REUSE_MS = 60000;
    const CONTEXT_SUGGEST_RETRY_MS = 600000;
    const CONTEXT_SUGGEST_FAILED = ChatState.CONTEXT_SUGGEST_UI_COPY.failed;
    ${sectionSrc}
    ${buildSrc}
    function requestContextSuggestions(threadId, { force = false, immediate = false } = {}) {${requestMatch[1]}
    }
    async function resolveContextSuggestions(threadId, force) {${resolveMatch[1]}
    }
    return {
      bridgeQuietSuggestRetryField,
      quietSuggestRetryOn,
      quietSuggestRetryCancelThread,
      quietSuggestRetryCancelAll,
      quietSuggestRetryController,
      buildContextSuggestions,
      requestContextSuggestions,
      resolveContextSuggestions,
      getSeq: () => contextSuggestSeq,
    };
  `;

  const runtime = compileFunction(harnessSrc, [
    'state',
    'window',
    'document',
    'el',
    'ChatState',
    'QuietSuggestRetry',
    'ContextSuggestSettings',
    'contextSuggestSourceOf',
    'contextCandidateLabel',
    'contextBoardTitle',
    'getCodexThreadById',
    'collectContextResolverSignals',
    'fetchJson',
    'emit',
    'console',
    'TAG',
  ])(
    state,
    fakeWindow,
    fakeDocument,
    makeFakeEl(),
    Chat,
    QuietSuggestRetryProxy,
    { neverSuggestEntryForSource: () => null, neverSuggestActionLabel: () => '' },
    () => ({ kind: 'file', neverSuggest: [] }),
    (view) => (view ? `Card ${view.id}` : null),
    () => 'Board 1',
    (codex, id) => codex.threads.find((t) => t.id === id),
    () => currentSignals,
    fetchImpl,
    () => { emits++; },
    { warn() {} },
    '[test]',
  );

  return {
    state,
    runtime,
    setComposers(list) { composers = list; },
    getEmits: () => emits,
    getImportCount: () => importCount,
    triggerUnload() {
      for (const fn of unloadListeners.splice(0)) fn();
    },
  };
}

async function loadQuietSuggestRetryModule() {
  assert.ok(fs.existsSync(MODULE_PATH), 'EGDeskQuietSuggestRetry.sys.mjs must exist');
  return import('../overlay/resources/EGDeskQuietSuggestRetry.sys.mjs');
}

test('default-off flag wiring: bridge capability, real-engine-check, lazy Proxy, and zero OFF impact', async () => {
  const mod = await loadQuietSuggestRetryModule();
  assert.equal(mod.QUIET_SUGGEST_RETRY_FLAG, 'EGDESK_QUIET_SUGGEST_RETRY');
  assert.equal(mod.QUIET_SUGGEST_RETRY_CAPABILITY, 'quietSuggestRetry');

  const bridgeSource = readText(BRIDGE_PATH);
  const capMatch = bridgeSource.match(
    /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_QUIET_SUGGEST_RETRY\) \? \{ quietSuggestRetry: true \} : \{\}\),?/,
  );
  assert.ok(
    capMatch,
    'codex-bridge-server.mjs must conditionally expose quietSuggestRetry: true behind isDefaultOnFlag(process.env.EGDESK_QUIET_SUGGEST_RETRY)',
  );

  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_QUIET_SUGGEST_RETRY'),
    'egdesk-real-engine-check.mjs must register EGDESK_QUIET_SUGGEST_RETRY in BRIDGE_COMPOSITION.notReproduced.flags',
  );

  assert.equal(mod.quietSuggestRetryEnabled(null), false);
  assert.equal(mod.quietSuggestRetryEnabled({}), false);
  assert.equal(mod.quietSuggestRetryEnabled({ capabilities: {} }), false);
  assert.equal(mod.quietSuggestRetryEnabled({ capabilities: { quietSuggestRetry: false } }), false);
  assert.equal(mod.quietSuggestRetryEnabled({ capabilities: { quietSuggestRetry: 'on' } }), false);
  assert.equal(mod.quietSuggestRetryEnabled({ capabilities: { quietSuggestRetry: true } }), true);

  const surfaceSource = readText(SURFACE_JS_PATH);
  assert.match(
    surfaceSource,
    /new Proxy\(\{\},\s*\{\s*get:\s*\(_, key\)\s*=>\s*\(quietSuggestRetryModule \|\|= ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskQuietSuggestRetry\.sys\.mjs'\)\)\[key\]\s*\}\)/,
    'eg-desk-surface.uc.js must declare a top-level lazy Proxy for EGDeskQuietSuggestRetry.sys.mjs',
  );
  assert.deepEqual(scopeProblems(surfaceSource).problems, [], 'QUIETSUGGESTRETRY section must have zero V9 hook scope problems');

  // Verify OFF path: capability absent -> no key added, lazy module never loaded, legacy error banner preserved.
  const clock = makeFakeClock();
  let calls = 0;
  const harness = createSurfaceSuggestHarness({
    quietRetryMod: mod,
    clock,
    fetchImpl: async () => {
      calls++;
      throw Object.assign(new Error('bad signal'), { status: 400, code: 'INVALID_RESOLVER_SIGNAL' });
    },
  });

  const field = harness.runtime.bridgeQuietSuggestRetryField({ capabilities: {} });
  assert.deepEqual(field, {}, 'OFF bridge state adds no quietSuggestRetryUi key');
  assert.equal(harness.runtime.quietSuggestRetryOn(), false);

  await harness.runtime.resolveContextSuggestions('room-1', true);
  assert.equal(calls, 1, 'OFF path performs single request with no background retry');
  assert.equal(clock.pending().length, 0, 'OFF path schedules zero retry timers');
  assert.equal(harness.getImportCount(), 0, 'OFF path must never load EGDeskQuietSuggestRetry.sys.mjs');

  const errorBanner = harness.runtime.buildContextSuggestions(harness.state.codex.threads[0], { dismissContextSuggestions() {} });
  assert.ok(errorBanner, 'OFF path preserves existing error banner on non-quiet failure');
  assert.equal(errorBanner.data.state, 'error');
  assert.ok(errorBanner.className.includes('egd-context-suggest-error'));
});

test('pure policy module: retry classification, AbortError exclusion, and quiet failure state', async () => {
  const mod = await loadQuietSuggestRetryModule();

  // Retryable transient failures
  assert.equal(mod.shouldRetrySuggestError(new TypeError('Failed to fetch'), { attempt: 0, maxRetries: 1 }), true);
  assert.equal(mod.shouldRetrySuggestError(Object.assign(new Error('timeout'), { name: 'TimeoutError' }), { attempt: 0, maxRetries: 1 }), true);
  assert.equal(mod.shouldRetrySuggestError(Object.assign(new Error('503'), { status: 503 }), { attempt: 0, maxRetries: 1 }), true);
  assert.equal(mod.shouldRetrySuggestError(Object.assign(new Error('429'), { status: 429 }), { attempt: 0, maxRetries: 1 }), true);
  assert.equal(mod.shouldRetrySuggestError(Object.assign(new Error('408'), { status: 408 }), { attempt: 0, maxRetries: 1 }), true);

  // Bounded attempts
  assert.equal(mod.shouldRetrySuggestError(Object.assign(new Error('503'), { status: 503 }), { attempt: 1, maxRetries: 1 }), false);

  // Never retry AbortError, 404, auth errors, or permanent 4xx
  assert.equal(mod.isAbortSuggestError(Object.assign(new Error('aborted'), { name: 'AbortError' })), true);
  assert.equal(mod.isAbortSuggestError(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })), true);
  assert.equal(mod.shouldRetrySuggestError(Object.assign(new Error('aborted'), { name: 'AbortError' }), { attempt: 0, maxRetries: 2 }), false);
  assert.equal(mod.shouldRetrySuggestError(Object.assign(new Error('503'), { status: 503 }), { attempt: 0, maxRetries: 2, aborted: true }), false);
  assert.equal(mod.shouldRetrySuggestError(Object.assign(new Error('404'), { status: 404 }), { attempt: 0, maxRetries: 2 }), false);
  assert.equal(mod.shouldRetrySuggestError(Object.assign(new Error('401'), { status: 401 }), { attempt: 0, maxRetries: 2 }), false);
  assert.equal(mod.shouldRetrySuggestError(Object.assign(new Error('400'), { status: 400, code: 'INVALID_RESOLVER_SIGNAL' }), { attempt: 0, maxRetries: 2 }), false);

  // Quiet failure UI policy
  assert.equal(mod.shouldShowSuggestErrorBanner({ status: 'error', resolution: null, error: 'failed' }, { quietEnabled: true }), false);
  assert.equal(mod.shouldShowSuggestErrorBanner({ status: 'error', resolution: null, error: 'failed' }, { quietEnabled: false }), true);

  const retrying = mod.quietSuggestFailureEntry({ resolution: { resolutionId: RESOLUTION_ID } }, { phase: 'retrying' });
  assert.equal(retrying.status, 'retrying');
  assert.equal(retrying.error, null);
  assert.equal(retrying.resolution.resolutionId, RESOLUTION_ID);

  const finalQuiet = mod.quietSuggestFailureEntry({ resolution: { resolutionId: RESOLUTION_ID } }, { phase: 'final' });
  assert.deepEqual(finalQuiet, { status: 'idle', resolution: null, error: null });
});

test('EGDESK_QUIET_SUGGEST_RETRY=on: 1st failure -> 2nd automatic retry succeeds with zero failure banner and normal suggestions', async () => {
  const mod = await loadQuietSuggestRetryModule();
  const clock = makeFakeClock();
  let attemptCount = 0;

  const harness = createSurfaceSuggestHarness({
    quietRetryMod: mod,
    clock,
    fetchImpl: async () => {
      attemptCount++;
      if (attemptCount === 1) {
        throw Object.assign(new Error('Service Unavailable'), { status: 503 });
      }
      return makeContextPayload(RESOLUTION_ID, 'egd-file-card-2');
    },
  });

  Object.assign(harness.state.codex, harness.runtime.bridgeQuietSuggestRetryField({ capabilities: { quietSuggestRetry: true } }));
  assert.equal(harness.runtime.quietSuggestRetryOn(), true);

  const pendingRun = harness.runtime.resolveContextSuggestions('room-1', true);
  // Wait for attempt 1 rejection and retry timer scheduling
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(attemptCount, 1, 'initial attempt executed');
  assert.equal(clock.pending().length, 1, 'exactly 1 quiet retry timer scheduled');
  assert.equal(harness.state.contextSuggest.byThread['room-1'].status, 'retrying');
  assert.equal(harness.state.contextSuggest.byThread['room-1'].error, null);

  // During retry wait: zero failure banner in composer UI
  const duringRetryUi = harness.runtime.buildContextSuggestions(harness.state.codex.threads[0], { dismissContextSuggestions() {} });
  assert.equal(duringRetryUi, null, 'no failure banner or error line shown during retry');

  // Flush retry timer -> 2nd attempt succeeds
  await clock.flushAll();
  await pendingRun;

  assert.equal(attemptCount, 2, 'automatic 2nd retry executed');
  assert.equal(clock.pending().length, 0, 'no dangling retry timers after success');
  assert.equal(harness.state.contextSuggest.byThread['room-1'].status, 'ready');
  assert.equal(harness.state.contextSuggest.byThread['room-1'].error, null);

  const afterRetryUi = harness.runtime.buildContextSuggestions(harness.state.codex.threads[0], { dismissContextSuggestions() {} });
  assert.ok(afterRetryUi, 'recommendations render normally after retry succeeds');
  assert.notEqual(afterRetryUi.data.state, 'error');
  assert.equal(findNodes(afterRetryUi, (n) => String(n.className).includes('egd-context-suggest-error')).length, 0);
  assert.equal(findNodes(afterRetryUi, (n) => n.data?.testid === 'chat-context-candidate').length, 1);
  assert.ok(nodeText(afterRetryUi).includes('Card egd-file-card-2'));
});

test('EGDESK_QUIET_SUGGEST_RETRY=on: exhausted retries and non-retryable failures stay completely silent with empty state', async () => {
  const mod = await loadQuietSuggestRetryModule();
  const clock = makeFakeClock();
  let attemptCount = 0;

  const harness = createSurfaceSuggestHarness({
    quietRetryMod: mod,
    clock,
    fetchImpl: async () => {
      attemptCount++;
      throw new TypeError('Failed to fetch');
    },
  });

  Object.assign(harness.state.codex, harness.runtime.bridgeQuietSuggestRetryField({ capabilities: { quietSuggestRetry: true } }));

  const runPromise = harness.runtime.resolveContextSuggestions('room-1', true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(clock.pending().length, 1, '1 retry scheduled after first network failure');

  await clock.flushAll();
  await runPromise;

  assert.equal(attemptCount, 2, 'initial attempt + 1 bounded retry executed');
  assert.equal(clock.pending().length, 0, 'zero timers left after retry exhaustion');
  assert.equal(harness.state.contextSuggest.byThread['room-1'].status, 'idle');
  assert.equal(harness.state.contextSuggest.byThread['room-1'].resolution, null);
  assert.equal(harness.state.contextSuggest.byThread['room-1'].error, null);
  assert.equal(harness.getEmits(), 0, 'quiet empty failure with nothing shown causes zero unnecessary redraws');

  const uiAfterExhausted = harness.runtime.buildContextSuggestions(harness.state.codex.threads[0], { dismissContextSuggestions() {} });
  assert.equal(uiAfterExhausted, null, 'zero error banner or error text after exhausted retries');

  // Non-retryable 400 error (which would have shown an error banner when OFF) also stays silent when ON
  const clock2 = makeFakeClock();
  let badCalls = 0;
  const harness2 = createSurfaceSuggestHarness({
    quietRetryMod: mod,
    clock: clock2,
    fetchImpl: async () => {
      badCalls++;
      throw Object.assign(new Error('bad signal'), { status: 400, code: 'INVALID_RESOLVER_SIGNAL' });
    },
  });
  Object.assign(harness2.state.codex, harness2.runtime.bridgeQuietSuggestRetryField({ capabilities: { quietSuggestRetry: true } }));

  await harness2.runtime.resolveContextSuggestions('room-1', true);
  assert.equal(badCalls, 1, 'non-retryable 400 is not retried');
  assert.equal(clock2.pending().length, 0);
  assert.equal(harness2.state.contextSuggest.byThread['room-1'].status, 'idle');
  assert.equal(harness2.state.contextSuggest.byThread['room-1'].error, null);
  assert.equal(harness2.runtime.buildContextSuggestions(harness2.state.codex.threads[0], { dismissContextSuggestions() {} }), null);
});

test('EGDESK_QUIET_SUGGEST_RETRY=on: AbortError does not retry; newer input/thread switch/unload cancels pending timer and blocks stale overwrite', async () => {
  const mod = await loadQuietSuggestRetryModule();

  // Part A: AbortError never retries and never shows an error banner
  {
    const clock = makeFakeClock();
    let calls = 0;
    const harness = createSurfaceSuggestHarness({
      quietRetryMod: mod,
      clock,
      fetchImpl: async () => {
        calls++;
        throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
      },
    });
    Object.assign(harness.state.codex, harness.runtime.bridgeQuietSuggestRetryField({ capabilities: { quietSuggestRetry: true } }));

    await harness.runtime.resolveContextSuggestions('room-1', true);
    assert.equal(calls, 1, 'AbortError must not trigger retry');
    assert.equal(clock.pending().length, 0, 'AbortError must schedule zero retry timers');
    assert.equal(harness.state.contextSuggest.byThread['room-1'].error, null);
    assert.equal(harness.runtime.buildContextSuggestions(harness.state.codex.threads[0], { dismissContextSuggestions() {} }), null);
  }

  // Part B: Newer input cancels pending retry timer immediately and stale response cannot overwrite newer result
  {
    const clock = makeFakeClock();
    const calls = [];
    let releaseStaleFirst = null;
    const harness = createSurfaceSuggestHarness({
      quietRetryMod: mod,
      clock,
      fetchImpl: async (_path, opts) => {
        const idx = calls.length + 1;
        calls.push({ idx, signal: opts?.signal });
        if (idx === 1) {
          throw Object.assign(new Error('502 Bad Gateway'), { status: 502 });
        }
        if (idx === 2) {
          // Newer request succeeds with RESOLUTION_ID_2
          return makeContextPayload(RESOLUTION_ID_2, 'egd-file-card-9');
        }
        return new Promise((resolve) => { releaseStaleFirst = resolve; });
      },
    });
    Object.assign(harness.state.codex, harness.runtime.bridgeQuietSuggestRetryField({ capabilities: { quietSuggestRetry: true } }));

    // Request 1 fails -> retry timer queued
    const run1 = harness.runtime.resolveContextSuggestions('room-1', true);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(clock.pending().length, 1, 'request 1 retry timer is pending');
    const firstTimerId = clock.pending()[0].id;

    // Newer input arrives -> immediately cancels pending retry timer and starts request 2
    harness.runtime.quietSuggestRetryCancelThread('room-1');
    assert.equal(clock.pending().length, 0, 'new input cancels pending retry timer immediately');
    assert.ok(clock.cleared.includes(firstTimerId), 'first retry timer was cleared');
    assert.equal(harness.state.contextSuggest.byThread['room-1'].status, 'idle', 'cancelled retrying entry resets cleanly to idle');
    await run1;

    // Now request 2 arrives and succeeds
    await harness.runtime.resolveContextSuggestions('room-1', true);
    assert.equal(calls.length, 2, 'stale request 1 retry never fired');
    assert.equal(harness.state.contextSuggest.byThread['room-1'].resolution?.resolutionId, RESOLUTION_ID_2);
    assert.equal(releaseStaleFirst, null);
  }

  // Part C: Stale in-flight promise resolving late after newer request cannot overwrite newer state
  {
    const clock = makeFakeClock();
    let resolveReq1 = null;
    let callIdx = 0;
    const harness = createSurfaceSuggestHarness({
      quietRetryMod: mod,
      clock,
      fetchImpl: async (_path, opts) => {
        callIdx++;
        if (callIdx === 1) {
          // Ignores abort signal on purpose to simulate a late stale resolution
          return new Promise((resolve) => { resolveReq1 = () => resolve(makeContextPayload(RESOLUTION_ID, 'egd-file-card-old')); });
        }
        assert.equal(opts?.signal?.aborted, false);
        return makeContextPayload(RESOLUTION_ID_2, 'egd-file-card-new');
      },
    });
    Object.assign(harness.state.codex, harness.runtime.bridgeQuietSuggestRetryField({ capabilities: { quietSuggestRetry: true } }));

    const p1 = harness.runtime.resolveContextSuggestions('room-1', true);
    await Promise.resolve();
    const p2 = harness.runtime.resolveContextSuggestions('room-1', true);
    await p2;
    assert.equal(harness.state.contextSuggest.byThread['room-1'].resolution?.resolutionId, RESOLUTION_ID_2);

    // Stale response 1 settles late
    resolveReq1();
    await p1;
    assert.equal(
      harness.state.contextSuggest.byThread['room-1'].resolution?.resolutionId,
      RESOLUTION_ID_2,
      'stale response must never overwrite newer suggestion state',
    );
  }

  // Part D: Unload / disconnect cancels all pending timers with zero leaks
  {
    const clock = makeFakeClock();
    const harness = createSurfaceSuggestHarness({
      quietRetryMod: mod,
      clock,
      fetchImpl: async () => {
        throw Object.assign(new Error('503'), { status: 503 });
      },
    });
    Object.assign(harness.state.codex, harness.runtime.bridgeQuietSuggestRetryField({ capabilities: { quietSuggestRetry: true } }));

    const p1 = harness.runtime.resolveContextSuggestions('room-1', true);
    const p2 = harness.runtime.resolveContextSuggestions('room-2', true);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(clock.pending().length, 2, 'two threads have pending retry timers');

    harness.triggerUnload();
    await Promise.all([p1, p2]);
    assert.equal(clock.pending().length, 0, 'unload cancels all pending retry timers with zero leaks');
  }
});

test('surface source wiring: cancellation hooks exist for new input, thread switch, thread delete, disconnect, and forget', () => {
  const surfaceSource = readText(SURFACE_JS_PATH);
  assert.match(surfaceSource, /bridgeQuietSuggestRetryField\(bridgeState\)/);
  assert.match(surfaceSource, /quietSuggestRetryCancelThread\(activeThread\.id\)/);
  assert.match(surfaceSource, /quietSuggestRetryCancelThread\(threadId\)/);
  assert.match(surfaceSource, /quietSuggestRetryCancelAll\(\)/);
});
