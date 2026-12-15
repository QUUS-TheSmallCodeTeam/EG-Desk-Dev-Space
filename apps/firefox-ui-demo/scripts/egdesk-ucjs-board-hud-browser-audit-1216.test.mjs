// Cycle F Part 2 functional regression tests (임시 이름, 승인 대기):
// Extracts and executes the actual audited runtime functions from
// apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js across Zones A–D
// (Recording Mask/HUD & Briefing/HostActivity, Board Snapshot & Entity Selection,
// HUD Toggle / Chat Detach-Dock / Readable Fit, Browser Card Control / Shortcuts / Tool Room Wiring).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const DEFAULT_SURFACE_PATH = fileURLToPath(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url));
const SURFACE_PATH = process.env.EGDESK_AUDIT_SURFACE_PATH || DEFAULT_SURFACE_PATH;
const SURFACE_SRC = readFileSync(SURFACE_PATH, 'utf8');

function extractFn(name) {
  const sig = `  function ${name}(`;
  const start = SURFACE_SRC.indexOf(sig);
  assert.ok(start >= 0, `function ${name} must exist in ${SURFACE_PATH}`);
  const end = SURFACE_SRC.indexOf('\n  }\n', start);
  assert.ok(end > start, `closing brace for ${name} must exist`);
  return SURFACE_SRC.slice(start, end + 4);
}

function extractBetween(startMarker, endMarker) {
  const start = SURFACE_SRC.indexOf(startMarker);
  assert.ok(start >= 0, `start marker missing: ${startMarker}`);
  const end = SURFACE_SRC.indexOf(endMarker, start);
  assert.ok(end > start, `end marker missing: ${endMarker}`);
  return SURFACE_SRC.slice(start, end);
}

function makeFakeElement(tag = 'div', attrs = {}, children = []) {
  const listeners = new Map();
  const attrMap = new Map();
  const classes = new Set();
  const node = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    id: attrs.id || '',
    hidden: false,
    disabled: false,
    value: '',
    textContent: '',
    isConnected: true,
    dataset: { ...(attrs.data || {}) },
    style: { ...(attrs.style || {}) },
    children: [],
    parentElement: null,
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      contains: name => classes.has(name),
    },
    setAttribute(k, v) { attrMap.set(k, String(v)); },
    getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    async dispatch(type, ev = {}) {
      const list = [...(listeners.get(type) || [])];
      for (const fn of list) await fn(ev);
    },
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === 'string') { this.textContent += n; continue; }
        n.parentElement = this;
        this.children.push(n);
      }
    },
    appendChild(child) {
      if (child) { child.parentElement = this; this.children.push(child); }
      return child;
    },
    insertBefore(child, ref) {
      const idx = this.children.indexOf(ref);
      child.parentElement = this;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    remove() {
      this.isConnected = false;
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
        this.parentElement = null;
      }
    },
    focus() { this._focused = true; },
    blur() { this._blurred = true; },
    contains(other) {
      if (other === this) return true;
      return this.children.some(c => c.contains?.(other));
    },
    getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 }; },
  };
  if (typeof attrs.class === 'string') {
    for (const c of attrs.class.split(/\s+/).filter(Boolean)) classes.add(c);
  }
  if (attrs.hidden === 'true' || attrs.hidden === true) node.hidden = true;
  if (typeof attrs.onclick === 'function') node.addEventListener('click', attrs.onclick);
  for (const child of children) node.append(child);
  return node;
}

// ============================================================================
// Zone A1: Recording Mask / HUD / ScreenRecorder
// ============================================================================
test('Zone A1: recordingMaskFrames fails closed on NaN/negative/Infinity bounds & missing actor; recordingHud blocks SSRF & cleans up on unload; screenRecording removes XPCOM observer', async () => {
  const block = extractBetween(
    '  let screenRecorder = null;',
    '  async function handleRecordingCommand(',
  );
  const unloadListeners = [];
  const addedObservers = [];
  const removedObservers = [];
  let producerCount = 0;
  let hudCount = 0;
  let capturedRequestUrl = null;
  let maskStopped = 0;
  let hudDestroyed = 0;
  let dirReset = 0;
  let currentWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 2,
    fetch: () => Promise.resolve({ ok: true }),
    addEventListener(type, fn) { if (type === 'unload') unloadListeners.push(fn); },
  };
  let cards = [];
  let sensitiveEls = [];
  const doc = {
    querySelectorAll(sel) {
      if (sel === '.egd-browser-card') return cards;
      if (sel.includes('password')) return sensitiveEls;
      return [];
    },
  };
  const ChromeUtils = {
    importESModule(uri) {
      if (uri.includes('EGDeskRecordingMask')) {
        return {
          createRecordingMaskProducer(deps) {
            producerCount += 1;
            return { id: producerCount, deps, stop() { maskStopped += 1; } };
          },
        };
      }
      if (uri.includes('EGDeskRecordingHud')) {
        return {
          createRecordingHudController(deps) {
            hudCount += 1;
            capturedRequestUrl = deps.requestUrl;
            return {
              id: hudCount,
              mount() {},
              createDirFill() { return { reset() { dirReset += 1; } }; },
              destroy() { hudDestroyed += 1; },
            };
          },
        };
      }
      return {
        createScreenRecorder() {
          return { active: () => false, stop() {} };
        },
      };
    },
  };
  const prevServices = globalThis.Services;
  globalThis.Services = {
    appinfo: { version: '1', OS: 'Darwin', processID: 123 },
    obs: {
      addObserver(obs, topic) { addedObservers.push({ obs, topic }); },
      removeObserver(obs, topic) { removedObservers.push({ obs, topic }); },
    },
  };
  try {
    const api = new Function(
      'window', 'document', 'ChromeUtils', 'IOUtils', 'ensureBrowserAgentActor', 'bridgeUrl', 'boardNotice', 'BROWSER_AGENT_ACTOR_NAME', 'TAG',
      `${block}\nreturn { recordingMaskFrames, recordingChromeCovers, recordingMaskProducer, recordingHud, recordingDirFill, screenRecording };`,
    )(currentWindow, doc, ChromeUtils, {}, () => true, u => u, () => {}, 'EGDeskBrowserAgentRuntime', '[test]');

    // 1. NaN / negative / Infinity bounds on connected browser card must FAIL CLOSED (throw), never silently skip!
    for (const badRect of [
      { left: NaN, top: 10, width: 400, height: 300 },
      { left: 10, top: 10, width: -50, height: 300 },
      { left: 0, top: 0, width: Infinity, height: 100 },
      { left: -Infinity, top: 0, width: Infinity, height: 100 },
    ]) {
      cards = [{
        id: 'card-bad',
        dataset: { codexRole: 'auth' },
        _xulBrowser: { isConnected: true, getBoundingClientRect: () => badRect },
      }];
      assert.throws(() => api.recordingMaskFrames(), /invalid-recording-mask-bounds/, `bad rect ${JSON.stringify(badRect)} must fail closed`);
    }

    // Invalid window dimensions must fail closed too
    cards = [{
      id: 'card-ok',
      dataset: {},
      _xulBrowser: { isConnected: true, getBoundingClientRect: () => ({ left: 10, top: 10, width: 300, height: 200 }) },
    }];
    currentWindow.innerWidth = NaN;
    assert.throws(() => api.recordingMaskFrames(), /invalid-recording-window-bounds/);
    assert.throws(() => api.recordingChromeCovers(), /invalid-recording-window-bounds/);
    currentWindow.innerWidth = 1280;

    // 2. Valid card with missing currentWindowGlobal: query() returns a rejected Promise (never throws synchronously)
    cards = [{
      id: 'card-valid',
      dataset: {},
      _xulBrowser: {
        isConnected: true,
        browsingContext: { currentWindowGlobal: null, originAttributes: { privateBrowsingId: 0 } },
        getBoundingClientRect: () => ({ left: 20, top: 20, width: 400, height: 300 }),
      },
    }];
    const frames = api.recordingMaskFrames();
    assert.equal(frames.length, 1);
    const qPromise = frames[0].query();
    assert.equal(typeof qPromise?.then, 'function', 'query() must always return a Promise');
    await assert.rejects(qPromise, /mask-actor-unavailable/);

    // 3. recordingHud requestUrl blocks SSRF / path escape / control chars
    const hud1 = api.recordingHud();
    api.recordingDirFill();
    assert.equal(capturedRequestUrl('/v1/recording'), 'http://127.0.0.1:39218/v1/recording');
    for (const badPath of ['@evil.example/steal', '//evil.example/x', '/v1/recording/../../etc', '/v1/recording\\evil', '/v1/rec\r\n']) {
      assert.throws(() => capturedRequestUrl(badPath), /Invalid recording bridge request/, `must block ${badPath}`);
    }

    // 4. Unload resets singletons & removes XPCOM quit-application-granted observer
    const prod1 = api.recordingMaskProducer();
    api.screenRecording();
    assert.equal(addedObservers.length, 1);
    assert.equal(removedObservers.length, 0);
    for (const fn of [...unloadListeners]) fn();
    assert.equal(maskStopped, 1);
    assert.equal(hudDestroyed, 1);
    assert.equal(dirReset, 1);
    assert.equal(removedObservers.length, 1, 'quit-application-granted XPCOM observer must be removed on unload');
    assert.strictEqual(removedObservers[0].obs, addedObservers[0].obs);
    assert.notStrictEqual(api.recordingMaskProducer(), prod1, 'unloaded mask producer must not stay cached as zombie');
    assert.notStrictEqual(api.recordingHud(), hud1, 'unloaded hud must not stay cached as zombie');
  } finally {
    globalThis.Services = prevServices;
  }
});

// ============================================================================
// Zone A2: Briefing Comments & Host Activity Card
// ============================================================================
test('Zone A2: createBriefingCommentScope prevents epoch leak & path traversal; mountBriefingComments handles malformed views & dispose; openHostActivityCard prevents stale error, post-close fetch & busy wedge', async () => {
  const scopeSrc = extractFn('createBriefingCommentScope');
  const changesSrc = extractFn('mountBriefingCommentChanges');
  const commentsSrc = extractFn('mountBriefingComments');
  const hostSrc = extractFn('openHostActivityCard');

  // --- Part 1: createBriefingCommentScope ---
  const thread = { id: 't1', engineId: 'codex', engineProfileId: 'default', conversationId: 'conv-1' };
  const state = {
    codex: {
      activeThreadId: 't1',
      authStatus: { isLoggedIn: true },
      codexAccountKey: 'acct-1',
      activityRoomGeneration: 1,
      briefingSession: null,
      connected: true,
    },
  };
  const ChatStateStub = {
    chatContextRequestScope: () => ({ engineId: 'codex', engineProfileId: 'default', conversationId: 'conv-1' }),
    briefingCommentsSupported: () => true,
    codexRoomAccountCurrent: () => 'acct-1',
    canResumeNativeThread: () => true,
  };
  let begun = 0;
  let finished = 0;
  let abortListenerCount = 0;
  let timerCount = 0;
  const epochScope = {
    begin() {
      begun += 1;
      const ac = new AbortController();
      const rawAdd = ac.signal.addEventListener.bind(ac.signal);
      const rawRem = ac.signal.removeEventListener.bind(ac.signal);
      ac.signal.addEventListener = (t, fn, o) => { abortListenerCount += 1; return rawAdd(t, fn, o); };
      ac.signal.removeEventListener = (t, fn, o) => { abortListenerCount -= 1; return rawRem(t, fn, o); };
      return { controller: ac, signal: ac.signal };
    },
    valid: () => true,
    finish() { finished += 1; },
  };
  const fakeWindow = {
    AbortController,
    setTimeout(fn, ms) { timerCount += 1; return setTimeout(fn, ms); },
    clearTimeout(id) { timerCount -= 1; return clearTimeout(id); },
  };
  const createScope = new Function(
    'state', 'getCodexThreadById', 'ChatState', 'window',
    `${scopeSrc}\nreturn createBriefingCommentScope;`,
  )(state, () => thread, ChatStateStub, fakeWindow);

  // Out-of-bounds step index must throw BEFORE epochScope.begin() (zero leaked token!)
  const badSession = {
    threadId: 't1',
    presentationId: 'p1',
    index: 99,
    identity: { conversationId: 'conv-1', runId: 'r1', answerId: 'a1' },
    briefing: { id: 'br-1', conversationId: 'conv-1', runId: 'r1', answerId: 'a1', steps: [{ id: 's0' }] },
  };
  assert.throws(() => createScope(badSession, epochScope, async () => ({})));
  assert.equal(begun, 0, 'invalid step index must fail before epochScope.begin');

  // Valid scope: path traversal commentId rejected; circular POST body leaks 0 listeners/timers
  const goodSession = { ...badSession, index: 0 };
  state.codex.briefingSession = goodSession;
  let fetchCalled = 0;
  const scope = createScope(goodSession, epochScope, async () => { fetchCalled += 1; return {}; });
  await assert.rejects(() => scope.request('POST', { text: 'hi' }, '..'), /Invalid briefing comment id/);
  await assert.rejects(() => scope.request('POST', { text: 'hi' }, 'a/b'), /Invalid briefing comment id/);
  assert.equal(fetchCalled, 0, 'path-traversal commentId must never reach fetchJson');

  const circular = {};
  circular.self = circular;
  await assert.rejects(() => scope.request('POST', circular));
  assert.equal(abortListenerCount, 0, 'failed JSON.stringify must leak 0 abort listeners');
  assert.equal(timerCount, 0, 'failed JSON.stringify must leak 0 timers');
  scope.dispose();
  assert.equal(finished, 1);

  // --- Part 2: mountBriefingComments + mountBriefingCommentChanges ---
  let capturedPaint = null;
  let controllerDisposeCount = 0;
  const BriefingStateStub = {
    BRIEFING_COMMENT_MAX: 500,
    briefingStepTargets: () => [],
    briefingCommentRow: item => ({
      title: `의견 #${item.seq}`,
      state: 'open',
      stateLabel: '',
      resolveLabel: '해결',
      resolveTitle: '해결',
      excludeLabel: '빼기',
      excludeTitle: '빼기',
      editLabel: '편집',
      editTitle: '편집',
      edited: false,
      editedLabel: '수정됨',
      deleteLabel: '삭제',
      deleteTitle: '삭제',
    }),
  };
  const mountComments = new Function(
    'el', 'BriefingState', 'briefingResolvedTargets', 'state',
    `${changesSrc}\n${commentsSrc}\nreturn mountBriefingComments;`,
  )(
    (tag, attrs, ...children) => makeFakeElement(tag, attrs, children),
    BriefingStateStub,
    () => [],
    {
      codexBridge: {
        createBriefingComments(_session, paint) {
          capturedPaint = paint;
          return {
            view: () => ({ phase: 'idle', clientRequestId: '', message: '', originalText: null, canRetry: false, pending: false, canDiscard: false, listState: 'ready', comments: [] }),
            refresh: async () => {},
            dispose() { controllerDisposeCount += 1; },
          };
        },
      },
    },
  );
  const panel = makeFakeElement('div');
  const handle = mountComments(goodSession, panel);
  // Malformed views & items with missing sourceIds must NOT throw
  assert.doesNotThrow(() => capturedPaint(null));
  assert.doesNotThrow(() => capturedPaint({ phase: 'idle', listState: 'ready', comments: null }));
  assert.doesNotThrow(() => capturedPaint({ phase: 'idle', listState: 'ready', comments: [null, { id: 'c1', seq: 1, text: 'ok', sourceIds: null }] }));
  // After dispose: idempotent & late paint ignored
  handle.dispose();
  handle.dispose();
  assert.equal(controllerDisposeCount, 1, 'dispose must be idempotent');
  const listEl = panel.children.find(c => c.dataset?.testid === 'briefing-comment-list');
  const beforeCount = listEl.children.length;
  capturedPaint({ phase: 'idle', listState: 'ready', comments: [{ id: 'c1', seq: 1, text: 'ok', sourceIds: [] }, { id: 'c2', seq: 2, text: 'late', sourceIds: [] }] });
  assert.equal(listEl.children.length, beforeCount, 'late paint after dispose must be ignored');

  // --- Part 3: openHostActivityCard ---
  let resolveLoad1, rejectLoad1, resolveLoad2, resolveControl;
  let loadCalls = 0;
  const domUpdates = [];
  let cleanupFn = null;
  let cardConnected = true;
  let throwOnResultText = false;
  const hostState = {
    codex: { connected: true },
    hostActivityFeed: null,
    codexBridge: {
      hostActivity() {
        loadCalls += 1;
        if (loadCalls === 1) return new Promise((res, rej) => { resolveLoad1 = res; rejectLoad1 = rej; });
        if (loadCalls === 2) return new Promise(res => { resolveLoad2 = res; });
        return Promise.resolve({ ok: true });
      },
      hostControl() {
        return new Promise(res => { resolveControl = res; });
      },
    },
  };
  const openHost = new Function(
    'document', 'revealOpenCanvasCard', 'resolveCanvasCardPlacement', 'spawnDeskWindowShell',
    'revealPlacedCanvasCard', 'el', 'HostActivityView', 'state', 'formatMessageTime', 'cardSeq',
    `${hostSrc}\nreturn openHostActivityCard;`,
  )(
    { querySelector: () => null },
    () => {},
    () => ({ x: 0, y: 0, width: 400, height: 320 }),
    () => {
      const root = makeFakeElement('div');
      Object.defineProperty(root, 'isConnected', { get: () => cardConnected });
      return { root, slots: { identity: makeFakeElement('div'), content: makeFakeElement('div') }, registerCleanup: fn => { cleanupFn = fn; } };
    },
    () => {},
    (tag, attrs, ...children) => makeFakeElement(tag, attrs, children),
    {
      createEGDeskHostActivityView: () => ({
        element: makeFakeElement('div'),
        update(view, meta) { domUpdates.push({ view, notice: meta.notice, busy: meta.busy, onAction: meta.onAction }); },
        dispose() {},
      }),
      hostActivityView: cur => ({ current: cur }),
      normalizeHostActivity: raw => raw,
      hostControlRequest: action => ({ body: { action } }),
      hostControlResultText() {
        if (throwOnResultText) throw new Error('formatter boom');
        return 'done';
      },
      hostControlErrorText: () => 'err',
      reduceHostActivityEvent: (cur, ev) => (ev?.ok ? { ...cur, ev } : cur),
    },
    hostState,
    () => '00:00',
    0,
  );
  openHost();
  // Trigger act() while load #1 is still pending, causing throw in result formatter -> busy MUST recover to false!
  throwOnResultText = true;
  const actPromise = domUpdates[domUpdates.length - 1].onAction('pause');
  // Complete control -> load #2 starts
  resolveControl({ ok: true });
  await new Promise(r => setImmediate(r));
  // Load #2 succeeds BEFORE Load #1 fails!
  resolveLoad2({ seq: 2 });
  await actPromise;
  const lastBeforeStale = domUpdates[domUpdates.length - 1];
  assert.equal(lastBeforeStale.busy, false, 'busy must never stay wedged true after formatter error');
  // Now Load #1 rejects late (stale!) -> must NOT overwrite notice with error!
  rejectLoad1(new Error('stale network error'));
  await new Promise(r => setImmediate(r));
  const afterStale = domUpdates[domUpdates.length - 1];
  assert.notEqual(afterStale.notice?.text, '관찰 상태를 불러오지 못했습니다. 연결을 확인해 주세요.', 'stale load error must not overwrite fresher state');

  // Closing card while act() is in-flight must NOT start another hostActivity() load after close
  throwOnResultText = false;
  const loadsBeforeClose = loadCalls;
  const act2 = domUpdates[domUpdates.length - 1].onAction('stop');
  cleanupFn();
  cardConnected = false;
  resolveControl({ ok: true });
  await act2;
  assert.equal(loadCalls, loadsBeforeClose, 'closed host activity card must not fire post-close hostActivity() fetch');
});

// ============================================================================
// Zone B1: restoreBoardConnectors, boardEntityFramesForMembers, restoreBoardEntityFrames
// ============================================================================
test('Zone B1: restoreBoardConnectors deduplicates within batch; entity frame serialize/restore rejects NaN/Infinity bounds, duplicates, and __proto__ keys', () => {
  const src = `${extractFn('restoreBoardConnectors')}\n${extractFn('boardEntityFramesForMembers')}\n${extractFn('restoreBoardEntityFrames')}`;
  const addedConns = [];
  const restoredFrames = [];
  const state = {
    canvasConnectors: {
      list: () => [],
      add: c => addedConns.push(c),
      syncAll: () => {},
      attachPortsToAll: () => {},
    },
    entityFrames: {
      listFrames: () => [
        { frameId: 'f1', cardIds: ['v1'], bounds: { x: 100, y: 200, width: Infinity, height: 150, extra: 'drop' } },
        { frameId: 'f2', cardIds: ['v1'], bounds: { x: 120, y: 240, width: 300, height: 180 } },
      ],
      restoreFrame: f => { restoredFrames.push(f); return { frame: { frameId: f.frameId } }; },
      syncAll: () => {},
      toggleCollapse: () => {},
    },
  };
  const api = new Function(
    'state', 'cloneJson',
    `${src}\nreturn { restoreBoardConnectors, boardEntityFramesForMembers, restoreBoardEntityFrames };`,
  )(state, v => JSON.parse(JSON.stringify(v)));

  // 1. Duplicate connectors in same snapshot -> only added ONCE; __proto__ member IDs skipped
  api.restoreBoardConnectors({
    id: 'p1',
    members: [{ sourceId: 's1', viewId: 'v1' }, { sourceId: 's2', viewId: 'v2' }, { sourceId: '__proto__', viewId: 'v3' }, null],
    source: {
      canvasConnectors: [
        { from: { kind: 'card', id: 's1' }, to: { kind: 'card', id: 's2' }, label: 'link' },
        { from: { kind: 'card', id: 's1' }, to: { kind: 'card', id: 's2' }, label: 'link' },
        { from: { kind: 'card', id: '__proto__' }, to: { kind: 'card', id: 's2' }, label: 'evil' },
      ],
    },
  });
  assert.equal(addedConns.length, 1, 'duplicate connector in same snapshot must be restored only once');

  // 2. boardEntityFramesForMembers handles Infinity offset & Infinity bounds without producing NaN/Infinity
  const serialized = api.boardEntityFramesForMembers(['v1'], { members: [{ viewId: 'v1', sourceId: 's1' }], offset: { x: Infinity, y: NaN } });
  assert.equal(serialized.length, 2);
  assert.equal(serialized[0].bounds, undefined, 'corrupted Infinity bounds must be stripped');
  assert.deepEqual(serialized[1].bounds, { x: 120, y: 240, width: 300, height: 180 }, 'Infinity/NaN offset must fall back to 0');
  assert.deepEqual(api.boardEntityFramesForMembers(null), [], 'null ids must not throw');

  // 3. restoreBoardEntityFrames deduplicates frames, strips __proto__ & NaN/Infinity/negative bounds
  const hostileBounds = JSON.parse('{"x":10,"y":20,"width":200,"height":150,"__proto__":{"polluted":true}}');
  api.restoreBoardEntityFrames({
    id: 'p1',
    offset: { x: Infinity, y: 10 },
    members: [{ sourceId: 's1', viewId: 'v1' }],
    source: {
      entityFrames: [
        { frameId: 'f-dup', subjectId: '__proto__', cardIds: ['s1', 's1'], bounds: { x: NaN, y: 10, width: -100, height: Infinity }, factCount: -5 },
        { frameId: 'f-dup', subjectId: 'sub-2', cardIds: ['s1'], bounds: { x: 10, y: 20, width: 200, height: 150 } },
        { frameId: 'f-clean', subjectId: 'sub-3', cardIds: ['s1'], bounds: hostileBounds },
      ],
    },
  });
  assert.equal(restoredFrames.length, 2, 'duplicate frameId within snapshot must not be restored twice');
  assert.equal(restoredFrames[0].subjectId, 'board-frame', '__proto__ subjectId must be sanitized');
  assert.equal(restoredFrames[0].bounds, undefined, 'NaN/negative/Infinity bounds must be dropped to undefined');
  assert.deepEqual(restoredFrames[0].cardIds, ['v1'], 'duplicate cardIds must be deduplicated');
  assert.equal(restoredFrames[0].factCount, 0);
  assert.equal(Object.hasOwn(restoredFrames[1].bounds, '__proto__'), false, 'hostile __proto__ key must not be spread into bounds');
  assert.deepEqual(restoredFrames[1].bounds, { x: 10, y: 30, width: 200, height: 150 });
});

// ============================================================================
// Zone B2: safeLocalBoardSnapshot & serializeAgendaSnapshot
// ============================================================================
test('Zone B2: safeLocalBoardSnapshot strips __proto__, blocks about:config, survives circular/non-array input; serializeAgendaSnapshot blocks proto projectionId & non-finite offsets', () => {
  const safeSrc = extractFn('safeLocalBoardSnapshot');
  const serSrc = extractFn('serializeAgendaSnapshot');

  const safeLocalBoardSnapshot = new Function(
    'RecoveryState', 'boardStoredChatRuntime', 'state', 'CanvasLayout',
    `${safeSrc}\nreturn safeLocalBoardSnapshot;`,
  )(
    RecoveryState,
    rt => rt || {},
    { codex: { boardChatRestoreUi: false } },
    { pruneCanvasGroups: g => ({ groups: g }) },
  );

  // 1. Hostile JSON with __proto__, non-array shapes, about:config, bad entityFrame bounds
  const hostile = JSON.parse(
    '{"version":1,"savedAt":1,"__proto__":{"p":1},"agenda":{"id":"b1","title":"T","memberCardIds":["c1"],"__proto__":{"q":2}},"cards":[{"id":"c1","type":"browser","sourceRef":{"uri":"about:config"},"runtimeState":{"uri":"https://user:pass@example.test/p?tok=1#h"}}],"shapes":{"not":"array"},"entityFrames":[{"cardIds":["c1"],"bounds":{"x":1,"y":2,"width":-50,"height":100}}]}',
  );
  const out = safeLocalBoardSnapshot(hostile);
  assert.ok(out, 'valid local board should sanitize cleanly');
  assert.equal(Object.hasOwn(out.agenda, '__proto__'), false, '__proto__ must be stripped from agenda');
  assert.equal(out.cards[0].sourceRef.uri, null, 'about:config must be blocked in saved board snapshots');
  assert.equal(out.cards[0].runtimeState.uri, 'https://example.test/p', 'valid https URL keeps origin+path without creds/query/hash');
  assert.deepEqual(out.shapes, [], 'non-array shapes must not throw');
  assert.equal(out.entityFrames[0].bounds, undefined, 'negative frame bounds must be stripped');

  // about:blank remains allowed
  const blankOk = safeLocalBoardSnapshot({
    version: 1,
    savedAt: 1,
    agenda: { id: 'b2', title: 'B', memberCardIds: ['c1'] },
    cards: [{ id: 'c1', type: 'browser', sourceRef: { uri: 'about:blank' }, runtimeState: { uri: 'javascript:alert(1)' } }],
    shapes: [],
  });
  assert.equal(blankOk.cards[0].sourceRef.uri, 'about:blank');
  assert.equal(blankOk.cards[0].runtimeState.uri, null, 'javascript: must be blocked');

  // Circular snapshot fails closed (null) instead of throwing
  const circular = { agenda: { id: 'b3', title: 'C' }, cards: [] };
  circular.self = circular;
  assert.equal(safeLocalBoardSnapshot(circular), null, 'circular snapshot must return null instead of throwing');
  assert.equal(safeLocalBoardSnapshot({ agenda: { id: '__proto__' } }), null, '__proto__ agenda.id rejected');

  // 2. serializeAgendaSnapshot blocks prototype lookup on projectionId and handles Infinity offset & missing geometry
  const liveCard = { id: 'v1', isConnected: true };
  const serState = {
    boards: {
      activeProjectionId: 'p1',
      projections: {
        p1: {
          id: 'p1',
          offset: { x: Infinity, y: 10 },
          members: [{ viewId: 'v1', sourceId: 's1', kind: 'card' }],
        },
      },
    },
  };
  let capturedRecords = null;
  const serializeAgendaSnapshot = new Function(
    'state', 'document', 'serializeShapeState', 'serializeCardState', 'SurfaceState',
    'boardGroupsForMembers', 'canSaveLocalBoardView',
    `${serSrc}\nreturn serializeAgendaSnapshot;`,
  )(
    serState,
    { getElementById: id => (id === 'v1' ? liveCard : null) },
    () => null,
    () => ({ id: 'v1' }), // intentionally omits geometry!
    { snapshotBoardProjection: (_proj, recs) => { capturedRecords = recs; return { agenda: {}, cards: [] }; } },
    () => [],
    () => true,
  );
  // Prototype property 'toString' must NOT crash iterating Function.prototype.members
  assert.equal(serializeAgendaSnapshot({ projectionId: 'toString' }), null);
  // Missing record.geometry + Infinity offset must not crash
  assert.doesNotThrow(() => serializeAgendaSnapshot({ projectionId: 'p1' }));
  assert.ok(capturedRecords.v1);
  // Corrupted NaN region omitted; __proto__ agendaId rejected
  assert.equal(serializeAgendaSnapshot({ memberIds: [], agendaId: '__proto__', title: 'X' }), null);
  const newSnap = serializeAgendaSnapshot({ memberIds: [], agendaId: 'a1', title: 'T', region: { x: NaN, y: 0, width: 100, height: 100 } });
  assert.equal('region' in newSnap.agenda, false, 'NaN region must not be persisted');
});

// ============================================================================
// Zone B3: toggleAgendaSwitcher / closeAgendaSwitcher & setActiveEntity / setSelectedEntities
// ============================================================================
test('Zone B3: toggleAgendaSwitcher/closeAgendaSwitcher cancels pending outside timer & handles text node clicks; setActiveEntity/setSelectedEntities guard malformed inputs & sync focus/pill occlusion', () => {
  const closeSrc = extractFn('closeAgendaSwitcher');
  const toggleSrc = extractFn('toggleAgendaSwitcher');
  const activeSrc = extractFn('setActiveEntity');
  const selectedSrc = extractFn('setSelectedEntities');

  // --- Switcher timer cancellation on rapid open -> close ---
  const pendingTimers = new Map();
  let nextTimerId = 1;
  const winListeners = [];
  const rootEl = makeFakeElement('html');
  const switcherDoc = {
    documentElement: rootEl,
    getElementById: id => rootEl.children.find(c => c.id === id) || null,
    querySelector: () => null,
  };
  const switcherWin = {
    addEventListener(type, fn, cap) { winListeners.push({ type, fn, cap }); },
    removeEventListener(type, fn, cap) {
      const idx = winListeners.findIndex(l => l.type === type && l.fn === fn && l.cap === cap);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };
  const switcherApi = new Function(
    'document', 'window', 'state', 'el', 'renderAgendaSwitcherPanel', 'setTimeout', 'clearTimeout',
    `${closeSrc}\n${toggleSrc}\nreturn { toggleAgendaSwitcher, closeAgendaSwitcher };`,
  )(
    switcherDoc,
    switcherWin,
    { agenda: { switcherOpen: false }, cardFullscreen: null, surface: {} },
    (tag, attrs) => makeFakeElement(tag, attrs),
    () => {},
    fn => { const id = nextTimerId++; pendingTimers.set(id, fn); return id; },
    id => { pendingTimers.delete(id); },
  );

  switcherApi.toggleAgendaSwitcher();
  assert.equal(pendingTimers.size, 1, 'open schedules outside listener timer');
  switcherApi.closeAgendaSwitcher();
  assert.equal(pendingTimers.size, 0, 'closeAgendaSwitcher must cancel pending outside timer');
  assert.equal(winListeners.length, 0);

  // --- setActiveEntity & setSelectedEntities ---
  const c1 = makeFakeElement('div', { id: 'c1' });
  const c2 = makeFakeElement('div', { id: 'c2' });
  const inputInsideC1 = makeFakeElement('input');
  c1.appendChild(inputInsideC1);
  let wheelResets = 0;
  let chromeSelectionSyncs = 0;
  let pillOcclusionSyncs = 0;
  const selState = {
    activeEntityId: 'c1',
    canvasSelectionRevision: 0,
    resetWheelSession() { wheelResets += 1; },
    cardChromeLayer: { syncSelectionAttrs() { chromeSelectionSyncs += 1; }, scheduleSync() {} },
    canvasConnectors: { syncPillOcclusion() { pillOcclusionSyncs += 1; } },
  };
  const selDoc = {
    activeElement: inputInsideC1,
    getElementById: id => (id === 'c1' ? c1 : id === 'c2' ? c2 : null),
    querySelectorAll: () => [c1, c2],
  };
  const selApi = new Function(
    'document', 'state', 'syncViewportAgendaRail', 'syncBrowserCardWheelLock',
    `${activeSrc}\n${selectedSrc}\nreturn { setActiveEntity, setSelectedEntities };`,
  )(selDoc, selState, () => {}, () => { throw new Error('wheel lock failure'); });

  // Throwing syncBrowserCardWheelLock must NOT skip cardChromeLayer.syncSelectionAttrs()
  selApi.setActiveEntity(c2);
  assert.equal(chromeSelectionSyncs, 1, 'cardChromeLayer.syncSelectionAttrs must still run if syncBrowserCardWheelLock throws');

  // Malformed object with isConnected:true but no classList must not crash
  assert.doesNotThrow(() => selApi.setActiveEntity({ isConnected: true, id: 'bad' }));
  assert.equal(selState.activeEntityId, null);

  // setSelectedEntities: null / Set input must not throw; switching away from c1 resets wheel, blurs inputInsideC1, syncs pill occlusion
  selState.activeEntityId = 'c1';
  wheelResets = 0;
  pillOcclusionSyncs = 0;
  inputInsideC1._blurred = false;
  assert.doesNotThrow(() => selApi.setSelectedEntities(null));
  assert.equal(wheelResets, 1, 'setSelectedEntities must reset wheel session when active changes');
  assert.equal(inputInsideC1._blurred, true, 'setSelectedEntities must blur previous active entity focus');
  assert.equal(pillOcclusionSyncs, 1, 'setSelectedEntities must sync connector pill occlusion');
  assert.doesNotThrow(() => selApi.setSelectedEntities(new Set([c2]), c2));
  assert.equal(selState.activeEntityId, 'c2');
});

// ============================================================================
// Zone C1: toggleHUD, detachCodexChatFromHud, dockCodexChatToHud
// ============================================================================
test('Zone C1: toggleHUD handles missing body/title/null options & detached chatCard; detachCodexChatFromHud handles null spawn & NaN coords; dockCodexChatToHud double-dock keeps HUD open', () => {
  const src = `${extractFn('toggleHUD')}\n${extractFn('detachCodexChatFromHud')}\n${extractFn('dockCodexChatToHud')}`;
  let hudEl = makeFakeElement('div', { id: 'egd-hud' });
  let bodyEl = makeFakeElement('div', { id: 'egd-hud-body' });
  let titleEl = makeFakeElement('div', { class: 'egd-hud-title' });
  hudEl.querySelector = sel => (sel === '.egd-hud-title' ? titleEl : null);
  let detachedCard = makeFakeElement('div', { id: 'chat-1' });
  detachedCard.isConnected = false;
  let spawnReturn = null;
  let lastSpawnCoords = null;
  let closedCards = [];
  const hudState = {
    hudOpen: false,
    hudApp: null,
    codexBridge: { openHudHome() {} },
    codex: { chatDockMode: 'canvas', chatCardEntityId: 'chat-1', hudView: 'list' },
  };
  const hudDoc = {
    getElementById(id) {
      if (id === 'egd-hud') return hudEl;
      if (id === 'egd-hud-body') return bodyEl;
      if (id === 'chat-1') return detachedCard;
      return null;
    },
  };
  const api = new Function(
    'document', 'window', 'state', 'revealPresentationHiddenHud', 'setActiveEntity',
    'syncMaximizeHudAfterToggle', 'syncHudViewportFit', 'getCodexThreadById',
    'mountCodexHUD', 'el', 'spawnCodexChatCard', 'closeCanvasCard', 'cardZ',
    `${src}\nreturn { toggleHUD, detachCodexChatFromHud, dockCodexChatToHud };`,
  )(
    hudDoc,
    { innerWidth: 1280, innerHeight: 720 },
    hudState,
    () => false,
    () => {},
    () => {},
    () => {},
    () => null,
    () => {},
    (tag, attrs, ...children) => makeFakeElement(tag, attrs, children),
    (x, y) => { lastSpawnCoords = [x, y]; return spawnReturn; },
    c => closedCards.push(c),
    10,
  );

  // 1. Missing body -> must NOT throw or leave state.hudOpen stuck true
  const savedBody = bodyEl;
  bodyEl = null;
  assert.doesNotThrow(() => api.toggleHUD('chat', '대화', null));
  assert.equal(hudState.hudOpen, false, 'missing body must not mark hudOpen = true');
  bodyEl = savedBody;

  // 2. Missing titleEl + detached chatCard + null options -> opens HUD cleanly and resets chatDockMode to 'hud'
  titleEl = null;
  assert.doesNotThrow(() => api.toggleHUD('chat', '대화', null));
  assert.equal(hudState.hudOpen, true);
  assert.equal(hudState.hudApp, 'chat');
  assert.equal(hudState.codex.chatDockMode, 'hud');
  assert.equal(hudState.codex.chatCardEntityId, null);

  // 3. Double-dock when already docked in open HUD MUST keep HUD open (must NOT toggle HUD shut!)
  api.dockCodexChatToHud();
  assert.equal(hudState.hudOpen, true, 'calling dockCodexChatToHud while HUD chat is already open must NOT close HUD');
  assert.equal(closedCards.length, 0);

  // 4. detachCodexChatFromHud with null spawn must not crash or corrupt chatDockMode; NaN coords sanitized
  spawnReturn = null;
  assert.equal(api.detachCodexChatFromHud(NaN, Infinity), null);
  assert.equal(Number.isFinite(lastSpawnCoords[0]) && Number.isFinite(lastSpawnCoords[1]), true, 'NaN/Infinity coords must be sanitized');
  assert.equal(hudState.codex.chatDockMode, 'hud', 'failed spawn must not flip chatDockMode to canvas');
});

// ============================================================================
// Zone C2: visibleChatZoomRect & fitCodexChatCardToReadableViewport
// ============================================================================
test('Zone C2: visibleChatZoomRect rejects Infinity/NaN/detached indicator; fitCodexChatCardToReadableViewport guards ZOOM_MAX<=0, detached card, and NaN/Infinity rects', () => {
  const visSrc = extractFn('visibleChatZoomRect');
  const fitSrc = extractFn('fitCodexChatCardToReadableViewport');

  let indicator = {
    isConnected: true,
    getBoundingClientRect: () => ({ left: 100, top: 600, right: 200, bottom: 630, width: Infinity, height: 30 }),
  };
  let indicatorStyle = { display: 'flex', visibility: 'visible', opacity: '1' };
  const makeZoomApi = (zoomMax, cardStyle = { minHeight: '420px', boxSizing: 'border-box' }, cameraZoom = 1) => new Function(
    'document', 'window', 'ZOOM_MAX', 'parsePxNumber', 'state', 'CHAT_ZOOM_GAP',
    `${visSrc}\n${fitSrc}\nreturn { visibleChatZoomRect, fitCodexChatCardToReadableViewport };`,
  )(
    { getElementById: id => (id === 'egd-zoom-indicator' ? indicator : null) },
    { getComputedStyle: node => (node === indicator ? indicatorStyle : cardStyle) },
    zoomMax,
    (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
    { zoom: cameraZoom },
    8,
  );

  const api1 = makeZoomApi(2.5);
  assert.equal(api1.visibleChatZoomRect(), null, 'Infinity width zoom indicator rect must be rejected');
  indicator.getBoundingClientRect = () => ({ left: 100, top: 600, right: 200, bottom: 630, width: 100, height: 30 });
  indicator.isConnected = false;
  assert.equal(api1.visibleChatZoomRect(), null, 'detached zoom indicator must return null');
  indicator.isConnected = true;

  // Detached card rejected
  const detached = makeFakeElement('div');
  detached.isConnected = false;
  detached.style.height = '900px';
  assert.equal(api1.fitCodexChatCardToReadableViewport(detached, { height: 700 }, 14), false);

  // ZOOM_MAX = 0 (division by zero!) must fall back cleanly instead of producing Infinity / corrupting maxHeight
  const apiBadZoom = makeZoomApi(0);
  const card = makeFakeElement('div');
  card.style.height = '900px';
  card.style.maxHeight = '';
  card.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 700, width: 400, height: 700 });
  assert.doesNotThrow(() => apiBadZoom.fitCodexChatCardToReadableViewport(card, { height: 600 }, 14));
  assert.doesNotMatch(card.style.maxHeight, /NaN|Infinity|-/, `maxHeight must never be corrupted: ${card.style.maxHeight}`);

  // NaN cardRect.top must not poison presentationHeight into 'NaNpx'
  const cardBadRect = makeFakeElement('div');
  cardBadRect.style.height = '900px';
  cardBadRect.style.maxHeight = '';
  cardBadRect.getBoundingClientRect = () => ({ left: 0, top: NaN, right: 400, bottom: 700, width: 400, height: 700 });
  assert.doesNotThrow(() => api1.fitCodexChatCardToReadableViewport(cardBadRect, { height: 600 }, 14));
  assert.doesNotMatch(cardBadRect.style.maxHeight, /NaN|Infinity|-/);
});

// ============================================================================
// Zone D: Browser Card Resolution, Control Scheme Gate, Shortcuts Leak, Tool Room Key
// ============================================================================
test('Zone D: resolveBrowserCard/browserCardState reject detached/closed IDs; browserCardControl blocks dangerous URL schemes & proto commands; installBrowserShortcuts prevents listener leaks; browserToolRoomKeyFor/Of fail closed', () => {
  const resolveSrc = extractFn('resolveBrowserCard');
  const stateSrc = extractFn('browserCardState');
  const controlSrc = extractFn('browserCardControl');
  const shortcutsSrc = extractFn('installBrowserShortcuts');
  const roomKeyBlock = extractBetween(
    '  const browserToolBindingRooms = new WeakMap();',
    '  const browserToolPendingBindings = new Map();',
  );
  const safeUrlSrc = extractFn('browserToolSafeNavigationUrl');

  const navLog = [];
  const openCard = makeFakeElement('div', { id: 'card-open', class: 'egd-browser-card' });
  openCard._browserControls = {
    getState: () => ({ cardId: 'card-open', uri: 'https://example.test/' }),
    navigate: url => { navLog.push(['nav', url]); return { uri: url }; },
    agentAct: act => { navLog.push(['act', act]); return { ok: true }; },
    focusAddress: () => true,
  };
  const detachedCard = makeFakeElement('div', { id: 'card-dead', class: 'egd-browser-card' });
  detachedCard.isConnected = false;
  detachedCard._browserControls = {
    getState: () => { throw new Error('dead browser'); },
    navigate: () => { navLog.push(['dead-nav']); return true; },
  };
  const brokenStateCard = makeFakeElement('div', { id: 'card-broken', class: 'egd-browser-card' });
  brokenStateCard._browserControls = { getState: () => { throw new Error('xul destroyed'); } };

  const doc = {
    activeElement: openCard,
    body: {},
    documentElement: {},
    getElementById: id => ({ 'card-open': openCard, 'card-dead': detachedCard, 'card-broken': brokenStateCard }[id] || null),
    querySelector: sel => (sel === '.egd-browser-card' ? openCard : null),
  };
  const winListeners = [];
  const capOf = opts => Boolean(typeof opts === 'object' && opts !== null ? opts.capture : opts);
  const win = {
    addEventListener(type, fn, opts) { winListeners.push({ type, fn, capture: capOf(opts) }); },
    removeEventListener(type, fn, opts) {
      const cap = capOf(opts);
      const idx = winListeners.findIndex(l => l.type === type && l.fn === fn && l.capture === cap);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };
  const codexState = {
    activeEntityId: 'card-open',
    codex: {
      roomAccountMode: 'on',
      authStatus: { isLoggedIn: true, authMode: 'chatgpt', accountEmail: 'default@example.test' },
      engines: [{ id: 'codex', status: 'ready', profiles: [{ id: 'slot-1', auth: { status: 'signedIn', account: 'slot@example.test' } }] }],
      threads: [
        { id: 't1', clientBindingId: 'room-1', engineId: 'codex', engineProfileId: 'slot-1' },
        { id: 't-dup-a', clientBindingId: 'dup-room', engineId: 'codex', engineProfileId: 'slot-1' },
        { id: 't-dup-b', clientBindingId: 'dup-room', engineId: 'codex', engineProfileId: 'codex-default' },
        { id: 't-proto', clientBindingId: '__proto__', engineId: 'codex', engineProfileId: 'slot-1' },
      ],
    },
  };

  const api = new Function(
    'document', 'window', 'state', 'servicesRef', 'BrowserChrome', 'spawnBrowserCard', 'EGDESK_START_URI', 'ChatState',
    'normalizeBrowserNavigationUri', 'browserDisplayHost', 'browserSecurityKind',
    `${resolveSrc}\n${stateSrc}\n${controlSrc}\n${shortcutsSrc}\n${roomKeyBlock}\n${safeUrlSrc}\n` +
    'return { resolveBrowserCard, browserCardState, browserCardControl, installBrowserShortcuts, browserToolBindingRooms, browserToolRoomKeyFor, browserToolRoomKeyOf, browserToolSafeNavigationUrl };',
  )(
    doc,
    win,
    codexState,
    () => ({ appinfo: { OS: 'Darwin' } }),
    { browserShortcutIntent: () => null },
    () => null,
    'chrome://userchrome/content/egdesk-start.html',
    ChatState,
    u => u,
    u => u,
    () => 'secure',
  );

  // 1. Detached / nonexistent explicit IDs fail closed instead of hijacking openCard
  assert.equal(api.resolveBrowserCard(detachedCard), null, 'detached card must not resolve');
  assert.equal(api.resolveBrowserCard('nonexistent-closed-card'), null, 'closed explicit ID must not silently fall back to another open card');
  assert.equal(api.resolveBrowserCard(null), openCard, 'null still falls back to active browser card');
  assert.equal(api.browserCardState('card-broken'), null, 'throwing getState must fail closed with null');

  // 2. browserCardControl blocks prototype commands and dangerous URL schemes
  assert.equal(api.browserCardControl(openCard, 'toString'), null, 'prototype method toString must be blocked');
  assert.equal(api.browserCardControl(openCard, 'constructor'), null, 'prototype method constructor must be blocked');
  for (const badUrl of [
    'javascript:alert(1)',
    '  JAVASCRIPT:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'about:config',
    'about:logins',
    'chrome://browser/content/browser.xhtml',
    'resource://gre/modules/Services.sys.mjs',
    'view-source:https://example.test/',
    'https://evil.test\\@good.test/',
    'https://a..b.test/',
    { toString: () => 'javascript:alert(1)' },
  ]) {
    assert.equal(api.browserCardControl(openCard, 'navigate', badUrl), null, `navigate must block ${String(badUrl)}`);
  }
  assert.equal(api.browserCardControl(openCard, 'agentAct', { type: 'navigate', url: 'javascript:alert(1)' }), null);
  assert.equal(api.browserCardControl(openCard, 'agentAct', { type: 'navigate', url: 'file:///etc/passwd' }), null);
  assert.equal(api.browserCardControl(openCard, 'agentAct', { type: 'navigate', url: 'about:config' }), null);
  assert.equal(navLog.length, 0, 'blocked URLs must never reach controls.navigate or controls.agentAct');

  // Safe URLs still work
  assert.ok(api.browserCardControl(openCard, 'navigate', 'https://example.test/docs'));
  assert.ok(api.browserCardControl(openCard, 'navigate', 'about:blank'));
  assert.ok(api.browserCardControl(openCard, 'navigate', 'chrome://userchrome/content/egdesk-start.html'));
  assert.ok(api.browserCardControl(openCard, 'navigate', 'egdesk search query'));
  assert.equal(navLog.length, 4);

  // 3. installBrowserShortcuts prevents duplicate keydown listeners on repeat install & cleans up on unload
  api.installBrowserShortcuts();
  api.installBrowserShortcuts();
  assert.equal(winListeners.filter(l => l.type === 'keydown').length, 1, 'repeated installBrowserShortcuts must keep exactly 1 keydown listener');
  const unloadHandlers = winListeners.filter(l => l.type === 'unload').map(l => l.fn);
  assert.equal(unloadHandlers.length, 1);
  unloadHandlers[0]();
  assert.equal(winListeners.filter(l => l.type === 'keydown').length, 0, 'unload must remove browser shortcut keydown listener');

  // 4. browserToolRoomKeyFor / browserToolRoomKeyOf fail closed against spoofing, duplicates, and deleted rooms
  assert.equal(api.browserToolRoomKeyFor('__proto__'), undefined);
  assert.equal(api.browserToolRoomKeyFor('constructor'), undefined);
  assert.equal(api.browserToolRoomKeyFor('   '), undefined);
  assert.equal(api.browserToolRoomKeyFor('dup-room'), undefined, 'ambiguous duplicate clientThreadId must fail closed');
  assert.equal(api.browserToolRoomKeyFor('room-1'), 'codex:slot:slot-1:slot@example.test');
  const boundObj = { cardId: 'card-open' };
  api.browserToolBindingRooms.set(boundObj, 'deleted-room-id');
  assert.equal(api.browserToolRoomKeyOf(boundObj), null, 'deleted room binding must return null (fail-closed), NOT undefined (default account fallback)');

  // 5. browserToolSafeNavigationUrl rejects empty userinfo @, backslash authority, and empty DNS labels
  assert.equal(api.browserToolSafeNavigationUrl('https://@example.test/'), false);
  assert.equal(api.browserToolSafeNavigationUrl('https://evil.test\\@good.test/'), false);
  assert.equal(api.browserToolSafeNavigationUrl('https://a..b.test/'), false);
  assert.equal(api.browserToolSafeNavigationUrl('https://example.test/ok'), true);
});
