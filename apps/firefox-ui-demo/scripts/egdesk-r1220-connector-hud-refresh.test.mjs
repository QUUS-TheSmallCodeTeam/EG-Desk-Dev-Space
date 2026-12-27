import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const SURFACE_JS = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const MOUNT_SRC = SURFACE_JS.match(/  function mountCodexHUD\(body, codexBridge, options = \{\}\) \{([\s\S]*?)\n  \}/)[1];

test('R1220 hud §10: chat log scroll anchor restoration divides viewport rect deltas by local scale at z=0.55', () => {
  const sampleSrc = MOUNT_SRC.match(/      const messageState = pendingMessageScroll\?\.element[\s\S]*?\n      pendingMessageScroll = [^\n]*\n/)[0];
  const restoreSrc = MOUNT_SRC.match(/      const msgEl = body\.querySelector\("\.egd-codex-messages"\);[\s\S]*?(?=\n      const newInput = body\.querySelector)/)[0];

  const zoom = 0.55;
  class ScaledLog {
    constructor(scrollTop) {
      this.dataset = { threadId: 'A', lastUserMessageId: 'u1', lastAnswerId: 'a1' };
      this.scrollHeight = 2000;
      this.clientHeight = 300;
      this.offsetHeight = 300;
      this._top = scrollTop;
      this.isConnected = true;
      this.docks = [];
      this._rows = [
        { dataset: { messageId: 'm1' }, internalTop: 0, internalHeight: 200 },
        { dataset: { messageId: 'm2' }, internalTop: 200, internalHeight: 200 },
        { dataset: { messageId: 'm3' }, internalTop: 360, internalHeight: 200 },
        { dataset: { messageId: 'm4' }, internalTop: 560, internalHeight: 200 },
      ];
    }
    get scrollTop() { return this._top; }
    set scrollTop(v) { this._top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); }
    getBoundingClientRect() {
      return { top: 100, height: this.offsetHeight * zoom, bottom: 100 + this.offsetHeight * zoom };
    }
    querySelectorAll(sel) {
      if (sel !== '[data-testid="chat-message"]') return [];
      const log = this;
      return this._rows.map(r => ({
        dataset: r.dataset,
        getBoundingClientRect() {
          const localTop = r.internalTop - log.scrollTop;
          const top = 100 + localTop * zoom;
          return { top, bottom: top + r.internalHeight * zoom, height: r.internalHeight * zoom };
        },
      }));
    }
    appendChild(n) { this.docks.push(n); }
    addEventListener() {}
  }

  let curLog = new ScaledLog(400);
  const frames = [];
  const body = { querySelector: (s) => (s === '.egd-codex-messages' ? curLog : null) };
  const runRedraw = new Function(
    'body', 'ChatHistoryView', 'buildCodexNewMessageButton', 'requestAnimationFrame', 'state', 'revealRequestedMessage', 'createNewLog',
    `let pendingMessageScroll = null, newMessageNotice = null, askRevealThreadId = null;
     return () => {
       const oldMessages = body.querySelector('.egd-codex-messages');
       const activeThread = { id: 'A' };
       ${sampleSrc}
       const taskScroll = null;
       createNewLog();
       ${restoreSrc}
     };`,
  )(body, ChatHistoryView, () => ({ remove() {} }), fn => frames.push(fn), { codex: {} }, () => {}, () => {
    curLog = new ScaledLog(0);
  });

  // First full redraw while scrolled to 400 at zoom 0.55
  runRedraw();
  while (frames.length) frames.shift()();
  assert.ok(Math.abs(curLog.scrollTop - 400) < 0.5, `expected scrollTop ~400 at zoom 0.55, got ${curLog.scrollTop}`);

  // Second consecutive redraw must NOT drift (400 -> 220 -> 121 bug)
  runRedraw();
  while (frames.length) frames.shift()();
  assert.ok(Math.abs(curLog.scrollTop - 400) < 0.5, `second redraw drifted to ${curLog.scrollTop}`);
});

test('R1220 hud §4: room list rail scrollTop is captured before body clear and restored after rebuild', () => {
  assert.match(MOUNT_SRC, /const oldThreadRail = body\.querySelector\(['"]\.egd-codex-thread-rail['"]\);/);
  assert.match(MOUNT_SRC, /const newThreadRail = body\.querySelector\(['"]\.egd-codex-thread-rail['"]\);/);
  assert.match(MOUNT_SRC, /sampleThreadRailScroll\(oldThreadRail\)/);
  assert.match(MOUNT_SRC, /threadRailState\.scope === newThreadRail\.dataset\?\.scrollScope/);
  assert.match(MOUNT_SRC, /placeThreadRailScroll\(newThreadRail, threadRailState\)/);
  assert.match(MOUNT_SRC, /rail\.scrollTop\s*=/);
});

test('R1220 hud §9 & §7.3: IME compositionend 60ms guard carries across full composer replacement and stale composer input is ignored', () => {
  const composerStart = SURFACE_JS.indexOf('            const manualOwner = ');
  const composerEnd = SURFACE_JS.indexOf('            let composerWidth = 0;', composerStart);
  assert.ok(composerStart >= 0 && composerEnd > composerStart);
  const composerSlice = SURFACE_JS.slice(composerStart, composerEnd);

  let nowMs = 10000;
  const FakeDate = { now: () => nowMs };
  const body = {};
  const drafts = { 'dm-1': '' };
  let submits = 0;

  const makeComposer = () => {
    const events = {};
    const makeNode = (tag, props = {}) => {
      const node = {
        tag,
        props,
        value: '',
        disabled: props.disabled === 'true',
        textContent: '',
        isConnected: true,
        scrollHeight: 18,
        clientHeight: 18,
        style: {},
        ownerDocument: {
          defaultView: {
            getComputedStyle: () => ({
              lineHeight: '18px',
              paddingTop: '0px',
              paddingBottom: '0px',
              borderTopWidth: '0px',
              borderBottomWidth: '0px',
            }),
          },
        },
        addEventListener(type, fn) { (events[type] ||= []).push(fn); },
        dispatch(type, ev = {}) {
          ev.type = type;
          ev.preventDefault ||= () => {};
          ev.stopPropagation ||= () => {};
          for (const fn of events[type] || []) fn(ev);
        },
      };
      return node;
    };
    let createdInput = null;
    let createdSendBtn = null;
    const el = (tag, props) => {
      const n = makeNode(tag, props);
      if (tag === 'textarea') createdInput = n;
      if (props?.class === 'egd-codex-send') createdSendBtn = n;
      return n;
    };
    const codexBridge = {
      setDraft(val, tid) { drafts[tid] = val; },
      sendMessage() { submits += 1; },
      captureManualSendOwner: () => ({ threadId: 'dm-1', binding: 'b1', roomGeneration: 0 }),
    };
    new Function(
      'activeThread', 'codex', 'ChatState', 'el', 'deskIcon', 'getCodexThreadDraft', 'composerViewport',
      'codexBridge', 'body', 'activeIdentity', 'choice', 'Date', 'mountBoardComposerDestination', 'boardComposerInputState',
      'chatRoomProjectSendBlock',
      `let compositionInProgress = false, deferredCodex = null, finishBoardComposition = null;
       ${composerSlice}`,
    )(
      { id: 'dm-1', type: 'dm', engineId: 'codex', messages: [] },
      { threads: [], threadDrafts: drafts, connected: true, authStatus: { loggedIn: true }, engines: [{ id: 'codex', ready: true }] },
      ChatState,
      el,
      () => ({}),
      (_c, tid) => drafts[tid] || '',
      { cancel() {} },
      codexBridge,
      body,
      { composerLabel: '입력' },
      { panel: null, trigger: null, questionHint: null, attach() {}, sync() {}, reset() {} },
      FakeDate,
      () => null,
      () => null,
      () => null,
    );
    createdSendBtn.disabled = false;
    return { input: createdInput, sendButton: createdSendBtn };
  };

  // Mount composer #1, complete IME composition, then immediately replace with composer #2 (full redraw)
  const c1 = makeComposer();
  c1.input.value = '한글';
  c1.input.dispatch('compositionstart');
  c1.input.dispatch('compositionend', { data: '글' });
  assert.equal(drafts['dm-1'], '한글');

  // Full DOM replacement creates composer #2 15ms later
  nowMs += 15;
  const c2 = makeComposer();
  c2.input.value = '한글';

  // Ghost Enter on the NEW composer #2 within 60ms of compositionend MUST still be blocked!
  c2.input.dispatch('keydown', { key: 'Enter', isComposing: false, keyCode: 13, repeat: false });
  assert.equal(submits, 0, 'post-compositionend 60ms guard must survive full composer replacement');

  // Physical Enter keyup unlocks immediate subsequent genuine Enter
  c2.input.dispatch('keyup', { key: 'Enter', keyCode: 13 });
  c2.input.dispatch('keydown', { key: 'Enter', isComposing: false, keyCode: 13, repeat: false });
  assert.equal(submits, 1, 'Enter after physical keyup must submit');

  // Stale composer #1 receiving a late input event must NOT overwrite composer #2's newer draft
  c2.input.value = '최신 초안';
  c2.input.dispatch('input', { isComposing: false });
  assert.equal(drafts['dm-1'], '최신 초안');

  c1.input.value = '오래된 초안';
  c1.input.dispatch('input', { isComposing: false });
  assert.equal(drafts['dm-1'], '최신 초안', 'stale detached composer input must not overwrite newer draft');
});

test('R1220 hud §7.2: initial placeholder DM P is not silently deleted mid-hydration while user types a draft', () => {
  const ensureStart = SURFACE_JS.indexOf('    function ensureLocalHistoryThread(summary, detail = {}) {');
  const ensureEnd = SURFACE_JS.indexOf('\n    // CHAT-10:', ensureStart);
  assert.ok(ensureStart >= 0 && ensureEnd > ensureStart);
  const ensureSrc = SURFACE_JS.slice(ensureStart, ensureEnd);

  // During batch hydration (historyQuietEmitDepth > 0), ensureLocalHistoryThread must NOT immediately replace placeholder P
  const state = {
    codex: {
      activeThreadId: 'P',
      threads: [{
        id: 'P',
        type: 'dm',
        title: 'Codex',
        messages: [],
        conversationId: null,
        localConversationId: null,
        inputSources: [],
        briefingInputs: [],
      }],
      threadDrafts: {},
      authStatus: {},
    },
  };
  let emits = 0;
  const ensureFn = new Function(
    'state', 'initialDefaultThreadId', 'historyQuietEmitDepth', 'getCodexThreadById', 'ChatState',
    'createCodexThread', 'chatBindingNonce', 'getCodexThreadDraft', 'emit',
    `${ensureSrc}\nreturn ensureLocalHistoryThread;`,
  )(
    state,
    'P',
    1, // quiet batch hydration in progress
    (c, id) => c.threads.find(t => t.id === id) || null,
    {
      defaultRoomEngineLabel: () => 'Codex',
      roomAgentRecord: () => null,
      knownCodexAccountKey: () => false,
      detachNativeThread: (t) => t,
      reconcileNativeThread: (t) => t,
    },
    (type, title) => ({ id: 'tmp', type, title, messages: [], createdAt: 1, updatedAt: 1 }),
    () => 1,
    (c, id) => c.threadDrafts[id] || '',
    () => { emits += 1; },
  );

  ensureFn({ clientThreadId: 'R', title: 'Restored', createdAt: 10, updatedAt: 20, localConversationId: 'loc-r' }, {});
  assert.equal(emits, 0);
  assert.ok(state.codex.threads.some(t => t.id === 'P'), 'placeholder P must remain present during quiet batch hydration so user typing into P is not lost');
  assert.equal(state.codex.activeThreadId, 'P', 'activeThreadId must stay on P while UI still shows P composer');
  assert.ok(state.codex.threads.some(t => t.id === 'R'), 'restored thread R is appended');
});
