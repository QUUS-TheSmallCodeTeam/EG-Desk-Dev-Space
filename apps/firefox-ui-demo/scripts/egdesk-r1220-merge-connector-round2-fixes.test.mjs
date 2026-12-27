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

function makeComposerHarness({ board = false } = {}) {
  const composerSlice = extractComposerSlice();
  let nowMs = 5000;
  let submits = 0;
  let deferredRenders = 0;
  const drafts = {};
  const body = { isConnected: true };
  const FakeDate = class { static now() { return nowMs; } };
  const sharedBoardState = board ? { composing: new Set(), revision: 0 } : null;

  // Shared closure state matching mountCodexHUD (where compositionInProgress and deferredCodex live above per-composer mount)
  const factory = new Function(
    'activeThread', 'codex', 'ChatState', 'el', 'deskIcon', 'getCodexThreadDraft', 'composerViewport',
    'codexBridge', 'body', 'activeIdentity', 'choice', 'Date', 'mountBoardComposerDestination', 'boardComposerInputState',
    'chatRoomProjectSendBlock', 'boardComposerDelivery', 'manualOwner', 'queueMicrotask', 'render',
    `let compositionInProgress = false, deferredCodex = null, finishBoardComposition = null;
     return {
       getComposing: () => compositionInProgress,
       setDeferred: (v) => { deferredCodex = v; },
       getDeferred: () => deferredCodex,
       mount() {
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
        const event = { preventDefault() {}, ...ev };
        for (const fn of listeners.get(type) || []) fn(event);
      },
      closest() { return null; },
      focus() {},
    };
  };

  const harness = factory(
    { id: 'room-1', type: 'dm', engineId: 'codex', messages: [] },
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
    () => (board ? { paint: () => ({ key: 'k', intent: { ok: true } }) } : null),
    () => sharedBoardState,
    () => null,
    () => ({}),
    null,
    (fn) => fn(),
    () => { deferredRenders += 1; },
  );

  return {
    harness,
    body,
    drafts,
    sharedBoardState,
    advance(ms) { nowMs += ms; },
    getSubmits() { return submits; },
    getDeferredRenders() { return deferredRenders; },
  };
}

test('R1220 round2 D3a: stale detached composer compositionend does not clear active composer compositionInProgress', () => {
  const ctx = makeComposerHarness({ board: false });
  const c1 = ctx.harness.mount();
  const c2 = ctx.harness.mount();

  // Active c2 starts Korean IME composition; background render is deferred while composing
  ctx.harness.setDeferred({ pending: true });
  c2.input.value = '한';
  c2.input.dispatch('compositionstart');
  assert.equal(ctx.harness.getComposing(), true);

  // Detached c1 receives a late compositionend
  c1.input.value = '낡은조합';
  c1.input.dispatch('compositionend', { data: '합' });

  // Active c2 composition guard and deferred render must remain intact
  assert.equal(ctx.harness.getComposing(), true, 'stale c1 compositionend must not clear active compositionInProgress');
  assert.equal(ctx.getDeferredRenders(), 0, 'stale c1 compositionend must not flush deferred render');

  // Even Enter on c2 while still composing must NOT prematurely submit
  c2.input.dispatch('keydown', { key: 'Enter', isComposing: false, keyCode: 13, repeat: false });
  assert.equal(ctx.getSubmits(), 0, 'active c2 must not submit prematurely after stale c1 compositionend');
});

test('R1220 round2 D3b: stale detached composer compositionend removes itself from boardInputState.composing so c2 can send', () => {
  const ctx = makeComposerHarness({ board: true });
  const c1 = ctx.harness.mount();

  // c1 starts composing on a board-connected room, adding itself to the shared Set
  c1.input.value = '보드조합';
  c1.input.dispatch('compositionstart');
  assert.equal(ctx.sharedBoardState.composing.has(c1.input), true);

  // DOM replacement mounts active c2 before c1 finishes composing
  const c2 = ctx.harness.mount();
  const revBefore = ctx.sharedBoardState.revision;

  // Detached c1 receives its trailing compositionend
  c1.input.dispatch('compositionend', { data: '합' });
  assert.equal(ctx.sharedBoardState.composing.has(c1.input), false, 'stale c1 must remove itself from shared boardInputState.composing');
  assert.equal(ctx.sharedBoardState.composing.size, 0);
  assert.ok(ctx.sharedBoardState.revision > revBefore, 'revision must increment when deleting stale entry');

  // Wait past 60ms IME window, then active c2 submits a normal message
  ctx.advance(500);
  c2.input.value = '전송 테스트';
  c2.input.dispatch('keydown', { key: 'Enter', isComposing: false, keyCode: 13, repeat: false });
  assert.equal(ctx.getSubmits(), 1, 'active c2 must be able to send after stale c1 finished composing');
});

test('R1220 round2 D3e: stale detached composer compositionstart does not pollute shared composition state', () => {
  const ctx = makeComposerHarness({ board: true });
  const c1 = ctx.harness.mount();
  const _c2 = ctx.harness.mount();

  c1.input.dispatch('compositionstart');
  assert.equal(ctx.harness.getComposing(), false, 'stale c1 compositionstart must not flip shared compositionInProgress');
  assert.equal(ctx.sharedBoardState.composing.size, 0, 'stale c1 compositionstart must not add to boardInputState.composing');
});

test('R1220 round2 D3c: subsequent loadLocalHistory does not delete placeholder P when batch did not start from [P] alone', () => {
  const stageStart = SURFACE_JS.indexOf("          stage = 'history';");
  const cleanupEnd = SURFACE_JS.indexOf('          state.codex.boardMemberHistoryPartialRooms = partialRooms;', stageStart);
  assert.ok(stageStart >= 0 && cleanupEnd > stageStart, 'loadLocalHistory history stage found');
  const stageSrc = SURFACE_JS.slice(stageStart, cleanupEnd);

  const state = {
    codex: {
      activeThreadId: 'P',
      threads: [
        { id: 'P', type: 'dm', messages: [], conversationId: null, localConversationId: null, inputSources: [], briefingInputs: [] },
        { id: 'R1', type: 'dm', messages: [{ id: 'm1' }], conversationId: null, localConversationId: 'loc-1', inputSources: [], briefingInputs: [] },
      ],
      threadDrafts: {},
    },
  };
  const summaries = [{ clientThreadId: 'R1' }];

  // Run the actual history stage body (with async loop stubbed as no-op)
  const runStage = new Function(
    'state', 'initialDefaultThreadId', 'summaries', 'getCodexThreadDraft', 'BoardThread',
    'loadLocalHistoryThread', 'restoreBoardMemberAnswers',
    `let stage = ''; let historyQuietEmitDepth = 0;
     return (async () => {
       ${stageSrc}
     })();`,
  );

  return runStage(
    state, 'P', summaries, (c, id) => c.threadDrafts[id] || '',
    { isBoardMemberThreadId: () => false },
    async () => {},
    async () => null,
  ).then(() => {
    assert.ok(state.codex.threads.some(t => t.id === 'P'), 'P must remain on subsequent loadLocalHistory when batch did not start from [P] alone');
    assert.equal(state.codex.activeThreadId, 'P', 'activeThreadId must stay on P');
  });
});
