// Round 20261220 lane/brief: verify briefing-request composer DOM sync,
// manual submit visible-draft verification (normal DM, in-run, runProjectTalk),
// runProjectTalk attachment mutation guard, and collab continue room guard.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readSurfaceSource } from './egdesk-surface-source.mjs';
import * as Briefing from '../overlay/resources/EGDeskBriefingState.sys.mjs';
import * as RailSearchView from '../overlay/resources/EGDeskRailSearchView.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as Talk from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';

const surface = readSurfaceSource();

function sliceBetween(from, to) {
  const a = surface.indexOf(from);
  const b = a < 0 ? -1 : surface.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `slice not found: ${from} .. ${to}`);
  return surface.slice(a, b);
}

function extractBraceBlock(head) {
  const start = surface.indexOf(head);
  assert.ok(start >= 0, `block not found: ${head}`);
  let depth = 0;
  let i = surface.indexOf('{', start + head.length - 1);
  for (; i < surface.length; i++) {
    if (surface[i] === '{') depth++;
    else if (surface[i] === '}' && --depth === 0) break;
  }
  return surface.slice(start, i + 1);
}

function fakeEl(tag, props = {}, ...children) {
  const node = {
    tagName: tag.toUpperCase(),
    attributes: {},
    dataset: {},
    listeners: {},
    className: '',
    textContent: children.filter(Boolean).join(''),
    fire(type) {
      const event = { type, preventDefault() {}, stopPropagation() {} };
      this.listeners[type]?.(event);
    },
  };
  for (const [key, value] of Object.entries(props)) {
    if (key === 'data') Object.assign(node.dataset, value);
    else if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.listeners[key.slice(2)] = value;
    else node.attributes[key] = value;
  }
  return node;
}

test('briefing-request syncs mounted composer.value and dispatches input even when production setDraft only mutates state', () => {
  const drafts = { room: '기존 초안' };
  const frames = [];
  const inputEvents = [];
  const composer = {
    dataset: { threadId: 'room' },
    disabled: false,
    isConnected: true,
    value: '기존 초안',
    focused: false,
    focus() { this.focused = true; },
    setSelectionRange(start, end) { this.selection = [start, end]; },
    dispatchEvent(ev) {
      inputEvents.push(ev.type);
      // Production input listener writes composer.value back to drafts
      drafts.room = this.value;
    },
  };
  const state = {
    codex: { activeThreadId: 'room', threadDrafts: drafts },
    codexBridge: {
      // Production setDraft updates state only, NOT composer.value
      setDraft(text, threadId) { drafts[threadId] = text; },
      sendMessage() { throw new Error('must never auto-send'); },
    },
  };
  const windowObj = { requestAnimationFrame: fn => frames.push(fn) };
  const documentObj = { querySelectorAll: () => [composer], activeElement: null };
  const source = extractBraceBlock('  function buildBriefingRequestControl(');
  const build = vm.compileFunction(`${source}\nreturn buildBriefingRequestControl;`,
    ['state', 'window', 'document', 'el', 'BriefingState', 'RailSearchView', 'ChatState', 'getCodexThreadDraft'])(
    state, windowObj, documentObj, fakeEl, Briefing, RailSearchView, { nativeBindingHeld: () => false }, (codex, id) => codex.threadDrafts[id] || '');

  const thread = { id: 'room', engineId: 'codex', contextToolsAvailable: true };
  const answer = { id: 'm1', answerId: 'native/run-1', role: 'assistant', status: 'complete', content: '세 가지 방법을 비교했습니다.' };
  const button = build(thread, answer);
  const expected = `기존 초안\n${Briefing.briefingRequestOffer(thread, answer).text}`;

  button.fire('click');
  assert.equal(drafts.room, expected, 'internal draft updated');
  assert.equal(composer.value, expected, 'visible composer.value must match internal draft immediately');
  assert.equal(inputEvents.length, 1, 'input event dispatched once to sync send button and resize');

  // Typing after click appends to the visible synced draft instead of losing the request
  composer.value += ' 추가';
  composer.dispatchEvent({ type: 'input' });
  assert.equal(drafts.room, `${expected} 추가`);

  frames.forEach(fn => fn());
  assert.equal(composer.focused, true);
  assert.deepEqual(composer.selection, [composer.value.length, composer.value.length]);
});

test('briefing-request does not write into composing composer or switched room', () => {
  const drafts = { roomA: '가', roomB: '나' };
  const frames = [];
  const composerA = {
    dataset: { threadId: 'roomA' },
    disabled: false,
    isConnected: true,
    _egdComposing: true,
    value: '가',
    focused: false,
    focus() { this.focused = true; },
    setSelectionRange() {},
    dispatchEvent() {},
  };
  const state = {
    codex: { activeThreadId: 'roomA', threadDrafts: drafts },
    codexBridge: { setDraft(text, threadId) { drafts[threadId] = text; } },
  };
  const source = extractBraceBlock('  function buildBriefingRequestControl(');
  const build = vm.compileFunction(`${source}\nreturn buildBriefingRequestControl;`,
    ['state', 'window', 'document', 'el', 'BriefingState', 'RailSearchView', 'ChatState', 'getCodexThreadDraft'])(
    state, { requestAnimationFrame: fn => frames.push(fn) }, { querySelectorAll: () => [composerA], activeElement: null },
    fakeEl, Briefing, RailSearchView, { nativeBindingHeld: () => false }, (codex, id) => codex.threadDrafts[id] || '');

  const threadA = { id: 'roomA', engineId: 'codex', contextToolsAvailable: true };
  const answer = { id: 'm1', answerId: 'native/run-1', role: 'assistant', status: 'complete', content: '요약입니다.' };
  build(threadA, answer).fire('click');
  assert.equal(drafts.roomA, '가', 'must not mutate draft while IME composition is active');
  assert.equal(composerA.value, '가');
  assert.equal(frames.length, 0);
});

test('submitComposer blocks before choice.reset and sendMessage when visible composer text diverges from internal draft', () => {
  const submitSrc = sliceBetween('            const submitComposer = () => {', '            const sendButton =');
  const sent = [];
  let resetCount = 0;
  const blockedSend = { textContent: '' };
  const input = { value: 'A', isConnected: true };
  const drafts = { room: 'A\n보이지 않은 브리핑 요청' };
  const state = { codex: { activeThreadId: 'room', activityRoomGeneration: 1, threadDrafts: drafts } };
  const manualOwner = { threadId: 'room', binding: 'room', roomGeneration: 1 };
  const submitComposer = vm.runInNewContext(`${submitSrc}\nsubmitComposer`, {
    choice: { reset() { resetCount++; }, sync() {} },
    input,
    compositionInProgress: false,
    boardInputState: null,
    boardPreview: null,
    manualOwner,
    blockedSend,
    state,
    activeThread: { id: 'room' },
    getCodexThreadDraft: (codex, id) => codex.threadDrafts[id] || '',
    getActiveCodexThread: () => ({ id: 'room' }),
    ChatState,
    codexBridge: { sendMessage: opts => { sent.push(opts); } },
  });

  // Mismatch: must block without resetting choice, without mutating either draft, and with 0 sends
  submitComposer();
  assert.equal(sent.length, 0, 'must NOT call sendMessage when visible text differs from internal draft');
  assert.equal(resetCount, 0, 'must NOT reset choice panel on visible-draft mismatch');
  assert.equal(blockedSend.textContent, '아직 보낼 수 없습니다.');
  assert.equal(input.value, 'A', 'visible input preserved');
  assert.equal(drafts.room, 'A\n보이지 않은 브리핑 요청', 'internal draft preserved');

  // Matching draft (including CRLF vs LF normalization): proceeds normally with unchanged opts keys
  drafts.room = 'A\r\n확인된 문장';
  input.value = 'A\n확인된 문장';
  submitComposer();
  assert.equal(sent.length, 1);
  assert.equal(resetCount, 1);
  assert.deepEqual(Object.keys(sent[0]).sort(), ['manualOwner', 'onBlocked']);
});

test('runProjectTalkSend aborts without sending if attachments change while project question is pending', async () => {
  const method = extractBraceBlock('      async runProjectTalkSend(options = {}) {');
  let resolvePick;
  const pickPromise = new Promise(resolve => { resolvePick = resolve; });
  const threads = {
    th1: {
      id: 'th1',
      type: 'dm',
      requestProjectTarget: null,
      inputSources: [{ id: 'file-A', kind: 'file', path: '/tmp/a.txt' }],
      briefingInputs: [],
    },
  };
  const state = {
    codex: {
      activeThreadId: 'th1',
      activityRoomGeneration: 0,
      threadDrafts: { th1: '이번엔 logistics-app에서 해줘' },
      threadDraftRevisions: { th1: 1 },
    },
  };
  const sends = [];
  let unsentCalled = 0;
  const controller = Talk.createRunProjectTalkController({
    fetch: async url => {
      if (String(url).startsWith('chrome://')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) };
      if (String(url).endsWith('/ontology/run-project-pick')) {
        const out = await pickPromise;
        return { ok: true, json: async () => out };
      }
      return { ok: true, json: async () => ({ status: 'ok', receipts: [] }) };
    },
  });
  const make = new Function('state', 'ChatState', 'getActiveCodexThread', 'getCodexThreadById', 'getCodexThreadDraft',
    'chatRequestProjectSelection', 'chatRoomProjectState', 'chatRequestProjectCandidates',
    'threadBusy', 'chatRoomProjectSendBlock', 'memoAskSendReservations', 'runProjectTalkModule', 'runProjectTalkController',
    `return ({ ${method} });`);
  const bridge = make(
    state,
    {
      clientThreadBinding: t => t?.id,
      requestProjectTargetsMatch: (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null),
      snapshotChatDraft: ChatState.snapshotChatDraft,
      chatDraftMatches: ChatState.chatDraftMatches,
    },
    s => threads[s.activeThreadId],
    (s, id) => threads[id],
    (s, id) => s.threadDrafts[id] || '',
    t => ({ target: t.requestProjectTarget, invalid: false }),
    () => ({
      status: 'ready',
      value: {
        status: 'connected',
        source: 'board',
        inheritance: { boardId: 'b0' },
        override: null,
        project: { projectId: 'p0', title: 'Agenda', rootId: 'r0', displayPath: '/tmp/agenda', status: 'connected', source: 'board' },
      },
    }),
    () => [{ boardId: 'b0', title: 'Agenda Board' }, { boardId: 'b1', title: '물류 Board' }],
    () => false,
    () => null,
    new Map(),
    () => Talk,
    () => controller,
  );
  Object.assign(bridge, {
    async readRequestProject() { return { boardId: 'b1', projectId: 'p1', rootId: 'r1', title: 'logistics-app' }; },
    setRequestProjectTarget(id, target) { threads[id].requestProjectTarget = target; return true; },
    captureManualSendOwner(id) { return { threadId: id, binding: id, roomGeneration: 0, current: () => true, release() {} }; },
    runProjectTalkUnsent() { unsentCalled++; },
    async sendMessage(opts) { sends.push(opts); return { requestId: 'req-1', accepted: true }; },
  });

  const pending = bridge.runProjectTalkSend({
    manualOwner: { threadId: 'th1', binding: 'th1', roomGeneration: 0, current: () => true },
    visibleDraft: '이번엔 logistics-app에서 해줘',
  });
  await new Promise(r => setTimeout(r, 20));
  // User swaps attachment A -> B while project pick is in flight (draftText and revision stay identical!)
  threads.th1.inputSources = [{ id: 'file-B', kind: 'file', path: '/tmp/b.txt' }];
  resolvePick({ status: 'none' });
  const res = await pending;
  assert.equal(res, undefined, 'must abort send when attachments changed during project-talk wait');
  assert.equal(sends.length, 0, 'zero sends after attachment mutation');
  assert.equal(unsentCalled, 1, 'must notify user via runProjectTalkUnsent');
});

test('onAskAboutBrief 60ms retry must not insert room A prompt into room B after thread switch', () => {
  const onAskSrc = extractBraceBlock('      onAskAboutBrief: (brief, prompt) => {');
  const timers = [];
  const frames = [];
  let mountedInput = null;
  const chatCard = {
    isConnected: true,
    querySelector: sel => (sel === '.egd-codex-input' ? mountedInput : null),
  };
  const state = { codex: { chatCardEntityId: 'chat-1', activeThreadId: 'room-A', hudView: 'list' } };
  const obj = vm.runInNewContext(`({ ${onAskSrc} })`, {
    state,
    document: {
      getElementById: id => (id === 'chat-1' ? chatCard : null),
      querySelector: () => mountedInput,
      activeElement: null,
    },
    window: {
      setTimeout: fn => { timers.push(fn); return 1; },
      requestAnimationFrame: fn => { frames.push(fn); return 1; },
    },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
    spawnCodexChatCard: () => chatCard,
    sideDockInstance: null,
    visualBriefHostInstance: null,
    pinCardToSideDock: () => {},
    focusCanvasCard: () => {},
    revealOpenCanvasCard: () => {},
  });

  // Trigger while room-A is active and composer is not yet mounted (list view)
  obj.onAskAboutBrief({ id: 'b1' }, 'A방 브리프 질문');
  assert.equal(timers.length, 1, 'schedules 60ms retry');

  // Before 60ms fires, user switches to room-B whose composer mounts inside the same chatCard
  state.codex.activeThreadId = 'room-B';
  mountedInput = {
    dataset: { threadId: 'room-B' },
    value: 'B방 작성 중',
    disabled: false,
    hidden: false,
    isConnected: true,
    focused: false,
    focus() { this.focused = true; },
    setSelectionRange() {},
    dispatchEvent() {},
  };
  timers.forEach(fn => fn());
  frames.forEach(fn => fn());

  assert.equal(mountedInput.value, 'B방 작성 중', 'room-B composer must NOT receive room-A prompt');
  assert.equal(mountedInput.focused, false, 'must NOT steal focus into room-B composer');
});
