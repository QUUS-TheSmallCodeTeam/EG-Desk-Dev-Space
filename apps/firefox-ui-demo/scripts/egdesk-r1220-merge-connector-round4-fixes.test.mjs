import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const SURFACE_JS = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function extractSlice(startNeedle, endNeedle) {
  const s = SURFACE_JS.indexOf(startNeedle);
  const e = SURFACE_JS.indexOf(endNeedle, s);
  assert.ok(s >= 0 && e > s, `slice not found: ${startNeedle}`);
  return SURFACE_JS.slice(s, e);
}

function makeTarget(testid, extra = {}) {
  const listeners = new Map();
  return {
    isConnected: true,
    value: '',
    disabled: false,
    title: '',
    textContent: '',
    style: {},
    scrollHeight: 40,
    offsetHeight: 40,
    dataset: testid ? { testid } : {},
    ownerDocument: {
      defaultView: {
        getComputedStyle: () => ({
          maxHeight: '240', minHeight: '35', marginTop: '0', marginBottom: '0',
          paddingTop: '0', paddingBottom: '0', borderTopWidth: '0', borderBottomWidth: '0',
        }),
      },
    },
    addEventListener(t, fn) {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push(fn);
    },
    dispatch(t, ev = {}) {
      const event = { preventDefault() {}, target: this, ...ev };
      for (const fn of listeners.get(t) || []) fn(event);
    },
    closest() { return null; },
    focus() {},
    ...extra,
  };
}

function makeSharedHarness() {
  const searchSrc = extractSlice(
    "      threadSearch.addEventListener('compositionstart'",
    '      threadTop.appendChild(threadSearch);',
  );
  const taskSrc = extractSlice(
    "        if (taskBoard) {\n          taskBoard.addEventListener('compositionstart'",
    '        const rateLimit =',
  );
  const composerSrc = extractSlice(
    "            const input = el('textarea', {",
    '            let composerWidth = 0;',
  );

  const body = { isConnected: true };
  const threadSearch = makeTarget('room-search');
  const taskBoard = makeTarget('task-board');
  const taskAnswer = makeTarget('chat-task-answer-text');
  const renders = [];
  const microtasks = [];
  const drafts = {};
  let submits = 0;
  let choiceResets = 0;
  const codex = { threadQuery: '', threads: [], threadDrafts: drafts, connected: true, authStatus: { loggedIn: true }, engines: [{ id: 'codex', ready: true }] };

  const api = new Function(
    'body', 'threadSearch', 'taskBoard', 'codex', 'codexBridge', 'ChatState', 'el', 'deskIcon',
    'getCodexThreadDraft', 'composerViewport', 'activeIdentity', 'choice', 'Date',
    'mountBoardComposerDestination', 'boardComposerInputState', 'chatRoomProjectSendBlock',
    'boardComposerDelivery', 'manualOwner', 'queueMicrotask', 'render',
    `let compositionInProgress = false, deferredCodex = null, finishBoardComposition = null;
     ${searchSrc}
     ${taskSrc}
     return {
       getComposing: () => compositionInProgress,
       setDeferred: (v) => { deferredCodex = v; },
       getDeferred: () => deferredCodex,
       mountRoom(threadId) {
         const activeThread = { id: threadId, type: 'dm', engineId: 'codex', messages: [] };
         let createdInput = null, createdSend = null;
         const localEl = (tag, props = {}) => {
           const n = el(tag, props);
           if (tag === 'textarea') createdInput = n;
           if (props?.class === 'egd-codex-send') createdSend = n;
           return n;
         };
         { const el = localEl; ${composerSrc} }
         createdSend.disabled = false;
         return { input: createdInput, sendButton: createdSend };
       },
     };`,
  )(
    body, threadSearch, taskBoard, codex,
    {
      setThreadQuery() {},
      setDraft(v, tid) { drafts[tid] = v; },
      sendMessage() { submits += 1; },
      chatChoiceScope() { return null; },
    },
    {
      chatThreadReadiness: () => ({ ready: true, reason: '' }),
      nativeBindingHeld: () => false,
      canResumeNativeThread: () => true,
      normalizeRequestProjectTarget: () => null,
    },
    (tag, props = {}) => makeTarget(props?.data?.testid || '', { tag, disabled: Boolean(props.disabled), title: props.title || '' }),
    () => ({}),
    (_c, tid) => drafts[tid] || '',
    { cancel() {}, snapshot: () => null, resized() {} },
    { composerLabel: '입력' },
    { panel: null, trigger: null, questionHint: null, attach() {}, sync() {}, reset() { choiceResets += 1; } },
    class { static now() { return 10000; } },
    () => null,
    () => null,
    () => null,
    () => ({}),
    null,
    (fn) => microtasks.push(fn),
    (next) => renders.push(next),
  );

  return {
    body, threadSearch, taskBoard, taskAnswer, api, renders,
    flushMicrotasks() { while (microtasks.length) microtasks.shift()(); },
    getSubmits: () => submits,
    getChoiceResets: () => choiceResets,
  };
}

test('R1220 round4 CE-1: detached threadSearch compositionend does not consume deferredCodex while c2 is composing', () => {
  const h = makeSharedHarness();
  h.threadSearch.dispatch('compositionstart');
  h.threadSearch.isConnected = false;

  const c2 = h.api.mountRoom('R2');
  c2.input.dispatch('compositionstart');
  h.api.setDeferred({ sse: 'v1' });

  h.threadSearch.dispatch('compositionend');
  h.flushMicrotasks();
  assert.equal(h.api.getComposing(), true, 'c2 compositionInProgress must stay true');
  assert.deepEqual(h.api.getDeferred(), { sse: 'v1' }, 'detached threadSearch must not swallow deferredCodex while c2 composes');

  c2.input.dispatch('compositionend', { data: '끝' });
  h.flushMicrotasks();
  assert.deepEqual(h.renders, [{ sse: 'v1' }], 'SSE v1 must render once c2 finishes composing');
});

test('R1220 round4 CE-2: detached threadSearch owning composition flushes deferredCodex on compositionend', () => {
  const h = makeSharedHarness();
  h.threadSearch.dispatch('compositionstart');
  h.threadSearch.isConnected = false;
  h.api.setDeferred({ sse: 'v2' });

  h.threadSearch.dispatch('compositionend');
  h.flushMicrotasks();
  assert.equal(h.api.getComposing(), false);
  assert.deepEqual(h.renders, [{ sse: 'v2' }], 'detached threadSearch owner must still flush deferredCodex');
});

test('R1220 round4 CE-3a: detached threadSearch compositionstart cannot hijack _egdComposingInput', () => {
  const h = makeSharedHarness();
  const c2 = h.api.mountRoom('R2');
  c2.input.dispatch('compositionstart');
  h.threadSearch.isConnected = false;
  h.threadSearch.dispatch('compositionstart');

  assert.equal(h.body._egdComposingInput, c2.input);
  c2.input.dispatch('compositionend', { data: '완' });
  assert.equal(h.api.getComposing(), false, 'c2 compositionend must not stay wedged at true');
});

test('R1220 round4 CE-3b: detached taskBoard compositionstart cannot hijack _egdComposingInput', () => {
  const h = makeSharedHarness();
  const c2 = h.api.mountRoom('R2');
  c2.input.dispatch('compositionstart');
  h.taskAnswer.isConnected = false;
  h.taskBoard.dispatch('compositionstart', { target: h.taskAnswer });

  assert.equal(h.body._egdComposingInput, c2.input);
  c2.input.dispatch('compositionend', { data: '완' });
  assert.equal(h.api.getComposing(), false, 'c2 compositionend must not stay wedged at true');
});

test('R1220 round4 CE-4: non-owner taskBoard compositionend must not flush stale deferredCodex while c2 composes', () => {
  const h = makeSharedHarness();
  const c2 = h.api.mountRoom('R2');
  c2.input.dispatch('compositionstart');
  h.api.setDeferred({ ver: 1 });

  h.taskBoard.dispatch('compositionend', { target: h.taskAnswer });
  // Newer SSE arrives before microtasks drain
  h.api.setDeferred({ ver: 2 });
  h.flushMicrotasks();
  assert.deepEqual(h.renders, [], 'non-owner taskBoard compositionend must not schedule stale ver:1 render while c2 composes');
  assert.deepEqual(h.api.getDeferred(), { ver: 2 });

  c2.input.dispatch('compositionend', { data: '끝' });
  h.flushMicrotasks();
  assert.deepEqual(h.renders, [{ ver: 2 }], 'only latest ver:2 must render after c2 ends composition');
});

test('R1220 round4 CE-5: detached stale composer keydown(Enter) does not submit or reset choice', () => {
  const h = makeSharedHarness();
  const c1 = h.api.mountRoom('R1');
  c1.input.isConnected = false;
  h.api.mountRoom('R2');

  c1.input.value = '낡은전송';
  c1.input.dispatch('keydown', { key: 'Enter', isComposing: false, keyCode: 13, repeat: false });
  assert.equal(h.getSubmits(), 0, 'stale detached composer keydown must not submit');
  assert.equal(h.getChoiceResets(), 0, 'stale detached composer keydown must not reset shared choice');
});
