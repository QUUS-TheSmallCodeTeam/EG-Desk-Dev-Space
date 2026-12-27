import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const SURFACE_JS = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function extractComposerSlice() {
  const start = SURFACE_JS.indexOf("            const input = el('textarea', {");
  const end = SURFACE_JS.indexOf('            let composerWidth = 0;', start);
  assert.ok(start >= 0 && end > start, 'composer slice found');
  return SURFACE_JS.slice(start, end);
}

function makeRoomHarness() {
  const composerSlice = extractComposerSlice();
  let nowMs = 5000;
  let submits = 0;
  let deferredFlushed = 0;
  const drafts = {};
  const body = { isConnected: true };
  const FakeDate = class { static now() { return nowMs; } };
  const boardStates = new Map();
  const getBoardState = (_codex, tid) => {
    if (!boardStates.has(tid)) boardStates.set(tid, { composing: new Set(), revision: 0 });
    return boardStates.get(tid);
  };

  const factory = new Function(
    'codex', 'ChatState', 'el', 'deskIcon', 'getCodexThreadDraft', 'composerViewport',
    'codexBridge', 'body', 'activeIdentity', 'choice', 'Date', 'mountBoardComposerDestination', 'boardComposerInputState',
    'chatRoomProjectSendBlock', 'boardComposerDelivery', 'manualOwner', 'queueMicrotask', 'render',
    `let compositionInProgress = false, deferredCodex = null, finishBoardComposition = null;
     return {
       getComposing: () => compositionInProgress,
       setComposing: (v) => { compositionInProgress = v; },
       setDeferred: (v) => { deferredCodex = v; },
       getDeferred: () => deferredCodex,
       getFinishBoard: () => finishBoardComposition,
       mountRoom(threadId) {
         const activeThread = { id: threadId, type: 'dm', engineId: 'codex', messages: [] };
         let createdInput = null;
         let createdSendBtn = null;
         const origEl = el;
         const localEl = (tag, props = {}) => {
           const n = origEl(tag, props);
           if (tag === 'textarea') createdInput = n;
           if (props?.class === 'egd-codex-send') createdSendBtn = n;
           return n;
         };
         {
           const el = localEl;
           ${composerSlice}
         }
         createdSendBtn.disabled = false;
         return { input: createdInput, sendButton: createdSendBtn };
       },
     };`,
  );

  const makeNode = (tag, props = {}) => {
    const listeners = new Map();
    return {
      tag,
      value: '',
      isConnected: true,
      style: {},
      scrollHeight: 40,
      offsetHeight: 40,
      disabled: Boolean(props.disabled),
      title: props.title || '',
      textContent: '',
      dataset: props.data ? { ...props.data } : {},
      ownerDocument: {
        defaultView: {
          getComputedStyle: () => ({
            maxHeight: '240', minHeight: '35', marginTop: '0', marginBottom: '0',
            paddingTop: '0', paddingBottom: '0', borderTopWidth: '0', borderBottomWidth: '0',
          }),
        },
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, ev = {}) {
        const event = { preventDefault() {}, target: this, ...ev };
        for (const fn of listeners.get(type) || []) fn(event);
      },
      closest() { return null; },
      focus() {},
    };
  };

  const harness = factory(
    { threads: [], threadDrafts: drafts, connected: true, authStatus: { loggedIn: true }, engines: [{ id: 'codex', ready: true }] },
    {
      chatThreadReadiness: () => ({ ready: true, reason: '' }),
      nativeBindingHeld: () => false,
      canResumeNativeThread: () => true,
      normalizeRequestProjectTarget: () => null,
    },
    makeNode,
    () => ({}),
    (_c, tid) => drafts[tid] || '',
    { cancel() {}, snapshot: () => null, resized() {} },
    {
      setDraft(val, tid) { drafts[tid] = val; },
      sendMessage() { submits += 1; },
      chatChoiceScope() { return null; },
    },
    body,
    { composerLabel: '입력' },
    { panel: null, trigger: null, questionHint: null, attach() {}, sync() {}, reset() {} },
    FakeDate,
    () => ({ paint: () => ({ key: 'k', intent: { ok: true } }) }),
    getBoardState,
    () => null,
    () => ({}),
    null,
    (fn) => fn(),
    () => { deferredFlushed += 1; },
  );

  return {
    harness,
    body,
    drafts,
    getBoardState,
    advance(ms) { nowMs += ms; },
    getSubmits() { return submits; },
    getDeferredFlushed() { return deferredFlushed; },
  };
}

test('R1220 round3 R3-1: room switch R1->R2 blocks detached R1 composer from corrupting R2 composition, board Set, or deferredCodex', () => {
  const ctx = makeRoomHarness();
  const c1 = ctx.harness.mountRoom('R1');
  c1.input.value = 'R1초안';
  c1.input.dispatch('compositionstart');

  // Switch room from R1 to R2 (c1 is detached)
  c1.input.isConnected = false;
  const c2 = ctx.harness.mountRoom('R2');
  ctx.harness.setDeferred({ pending: true });
  c2.input.value = 'R2조합';
  c2.input.dispatch('compositionstart');
  assert.equal(ctx.harness.getComposing(), true);
  assert.equal(ctx.getBoardState(null, 'R2').composing.has(c2.input), true);

  // Late compositionend on detached R1 composer c1
  c1.input.value = '낡은방';
  c1.input.dispatch('compositionend', { data: '방' });

  assert.equal(ctx.harness.getComposing(), true, 'R2 compositionInProgress must stay true');
  assert.equal(ctx.getBoardState(null, 'R2').composing.has(c2.input), true, 'R2 boardInputState.composing must keep c2');
  assert.equal(ctx.getBoardState(null, 'R1').composing.has(c1.input), false, 'R1 boardInputState.composing must clean up stale c1');
  assert.equal(ctx.getDeferredFlushed(), 0, 'deferredCodex must not flush while R2 is composing');
  assert.equal(ctx.drafts.R1, undefined, 'R1 draft must not be clobbered by stale c1 compositionend');

  // Late compositionstart on detached R1 composer c1 must not hijack _egdComposingInput
  c1.input.dispatch('compositionstart');
  assert.equal(ctx.body._egdComposingInput, c2.input, 'stale c1 compositionstart must not hijack _egdComposingInput');
  assert.equal(ctx.getBoardState(null, 'R1').composing.size, 0, 'stale c1 compositionstart must not pollute R1 composing Set');
});

test('R1220 round3 R3-2: stale composer that owns compositionInProgress flushes deferredCodex when ending composition', () => {
  const ctx = makeRoomHarness();
  const c1 = ctx.harness.mountRoom('R1');
  c1.input.dispatch('compositionstart');
  assert.equal(ctx.harness.getComposing(), true);

  // c2 replaces c1 without starting a new composition; SSE queues deferredCodex
  c1.input.isConnected = false;
  ctx.harness.mountRoom('R1');
  ctx.harness.setDeferred({ sse: 1 });

  c1.input.dispatch('compositionend', { data: '끝' });
  assert.equal(ctx.harness.getComposing(), false, 'stale owner compositionend must clear compositionInProgress');
  assert.equal(ctx.harness.getDeferred(), null, 'deferredCodex must be consumed');
  assert.equal(ctx.getDeferredFlushed(), 1, 'deferredCodex must be flushed so background SSE is not stuck');
});

test('R1220 round3 R3-3: taskBoard and threadSearch own _egdComposingInput so stale c1 cannot cancel their composition', () => {
  const searchStart = SURFACE_JS.indexOf("      threadSearch.addEventListener('compositionstart'");
  const searchEnd = SURFACE_JS.indexOf('      threadTop.appendChild(threadSearch);', searchStart);
  const taskStart = SURFACE_JS.indexOf("        if (taskBoard) {\n          taskBoard.addEventListener('compositionstart'");
  const taskEnd = SURFACE_JS.indexOf('        const rateLimit =', taskStart);
  const pauseStart = SURFACE_JS.indexOf('      body._drawerPause =');
  const pauseEnd = SURFACE_JS.indexOf('      body._drawerDisable =', pauseStart);
  assert.ok(searchStart > 0 && taskStart > 0 && pauseStart > 0);

  const searchSrc = SURFACE_JS.slice(searchStart, searchEnd);
  const taskSrc = SURFACE_JS.slice(taskStart, taskEnd);
  const pauseSrc = SURFACE_JS.slice(pauseStart, pauseEnd);

  const ctx = makeRoomHarness();
  const c1 = ctx.harness.mountRoom('R1');
  c1.input.dispatch('compositionstart');

  // Wire up real pause, taskBoard, and threadSearch snippets sharing the same body/compositionInProgress closure
  const makeTarget = (testid) => {
    const l = new Map();
    return {
      isConnected: true,
      value: '',
      dataset: { testid },
      addEventListener(t, fn) { (l.get(t) || l.set(t, []).get(t)).push(fn); },
      dispatch(t, ev = {}) { for (const fn of l.get(t) || []) fn({ target: this, ...ev }); },
    };
  };
  const threadSearch = makeTarget('room-search');
  const taskBoard = makeTarget('task-board');
  const taskAnswer = makeTarget('chat-task-answer-text');

  new Function(
    'body', 'threadSearch', 'taskBoard', 'codex', 'codexBridge', 'state', 'waitingAskSeen', 'composerObserver', 'choice', 'queueMicrotask', 'render', 'finishBoardComposition',
    `let drawerPaused = false, drawerDirty = false, compositionInProgress = true, deferredCodex = null, pendingMessageScroll = null;
     ${pauseSrc}
     ${searchSrc}
     ${taskSrc}
     body._testReadComposing = () => compositionInProgress;`,
  )(
    ctx.body, threadSearch, taskBoard, { threadQuery: '' },
    { setThreadQuery() {}, closeMemoryEvidence() {}, clearTaskAnswers() {} },
    { codex: { hudView: 'conversation' } }, new Map(), null, { dispose() {} }, (fn) => fn(), () => {}, null,
  );

  // _drawerPause(true) must clear _egdComposingInput
  ctx.body._drawerPause(true);
  assert.equal(ctx.body._egdComposingInput, null, '_drawerPause(true) must clear _egdComposingInput');

  // taskBoard starts composing -> stale c1 compositionend must not take over
  taskBoard.dispatch('compositionstart', { target: taskAnswer });
  assert.equal(ctx.body._egdComposingInput, taskAnswer, 'taskBoard must claim _egdComposingInput');
  c1.input.isConnected = false;
  ctx.harness.mountRoom('R1');
  ctx.harness.setComposing(true);
  c1.input.dispatch('compositionend', { data: '낡' });
  assert.equal(ctx.harness.getComposing(), true, 'stale c1 must not clear taskBoard compositionInProgress');

  // threadSearch starts composing -> stale c1 compositionend must not take over
  threadSearch.dispatch('compositionstart');
  assert.equal(ctx.body._egdComposingInput, threadSearch, 'threadSearch must claim _egdComposingInput');
  c1.input.dispatch('compositionend', { data: '낡' });
  assert.equal(ctx.harness.getComposing(), true, 'stale c1 must not clear threadSearch compositionInProgress');
});

test('R1220 round3 R3-4: partial first-batch loadLocalHistory error still cleans up empty placeholder P on restored room', async () => {
  const stageStart = SURFACE_JS.indexOf("          stage = 'history';");
  const cleanupEnd = SURFACE_JS.indexOf('          state.codex.boardMemberHistoryPartialRooms = partialRooms;', stageStart);
  assert.ok(stageStart >= 0 && cleanupEnd > stageStart);
  const stageSrc = SURFACE_JS.slice(stageStart, cleanupEnd);

  const state = {
    codex: {
      activeThreadId: 'P',
      threads: [
        { id: 'P', type: 'dm', messages: [], conversationId: null, localConversationId: null, inputSources: [], briefingInputs: [] },
      ],
      threadDrafts: {},
    },
  };
  const summaries = [{ clientThreadId: 'R1' }, { clientThreadId: 'R2' }];
  const run = new Function(
    'state', 'initialDefaultThreadId', 'summaries', 'getCodexThreadDraft', 'BoardThread',
    'loadLocalHistoryThread', 'restoreBoardMemberAnswers',
    `let stage = ''; let historyQuietEmitDepth = 0;
     return (async () => { ${stageSrc} })();`,
  );

  // First attempt loads R1 then throws on R2
  await assert.rejects(() => run(
    state, 'P', summaries, (c, id) => c.threadDrafts[id] || '',
    { isBoardMemberThreadId: () => false },
    async (s) => {
      if (s.clientThreadId === 'R1') {
        state.codex.threads.push({ id: 'R1', type: 'dm', messages: [{ id: 'm1' }], conversationId: null, localConversationId: 'loc-1', inputSources: [], briefingInputs: [] });
        return;
      }
      throw new Error('transient R2 error');
    },
    async () => null,
  ));

  assert.deepEqual(state.codex.threads.map(t => t.id), ['R1'], 'empty placeholder P should be cleaned up once R1 is restored even if R2 throws');
  assert.equal(state.codex.activeThreadId, 'R1');
});
