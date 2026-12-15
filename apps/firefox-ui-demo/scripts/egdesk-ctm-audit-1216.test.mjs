// Lane chat-talk-memo-ui-audit-1216 regression & negative mutation control suite
// (임시 이름, 승인 대기: egdesk-ctm-audit-1216.test.mjs)
// Pure Node (no Firefox, no network). Covers every genuine security, prototype-key,
// ReDoS, NaN/Infinity, null-payload, race & lifecycle defect fixed across the
// 22 audited Chat / Composer / Thread / Memo / Talk / Run-Result modules.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RESOURCES_DIR = path.resolve(__dirname, '../overlay/resources');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();

async function importResource(fileName, dir = RESOURCES_DIR) {
  return import(pathToFileURL(path.join(dir, fileName)).href);
}

const RunResult = await importResource('EGDeskRunResult.sys.mjs');
const ChatRunResult = await importResource('EGDeskChatRunResult.sys.mjs');
const ChatFirstComposer = await importResource('EGDeskChatFirstComposer.sys.mjs');
const ThreadRouting = await importResource('EGDeskThreadRouting.sys.mjs');
const ThreadMembers = await importResource('EGDeskThreadMembers.sys.mjs');
const ChatHistoryView = await importResource('EGDeskChatHistoryView.sys.mjs');
const ChatComposer = await importResource('EGDeskChatComposer.sys.mjs');
const ChatCanvasLinks = await importResource('EGDeskChatCanvasLinks.sys.mjs');
const TalkFx = await importResource('EGDeskTalkFx.sys.mjs');
const MemoState = await importResource('EGDeskMemoState.sys.mjs');
const MemoByTalk = await importResource('EGDeskMemoByTalk.sys.mjs');
const ProgressiveDisclosure = await importResource('EGDeskProgressiveDisclosure.sys.mjs');
const QuietSuggestRetry = await importResource('EGDeskQuietSuggestRetry.sys.mjs');
const ReviewHandoff = await importResource('EGDeskReviewHandoff.sys.mjs');

function makeFakeDoc() {
  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      type: '',
      disabled: false,
      open: false,
      isConnected: true,
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      append(...nodes) {
        for (const child of nodes) {
          if (child && typeof child === 'object') this.children.push(child);
        }
      },
      replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (list) listeners.set(type, list.filter(x => x !== fn));
      },
      dispatch(type) {
        for (const fn of (listeners.get(type) || []).slice()) fn({ type, target: node });
      },
    };
    return node;
  };
  return { createElement: makeNode };
}

// Helper: creates an isolated temp resources dir where one module is mutated back
// to its unpatched 3e41332a defect, dynamically imports it, and asserts the check FAILS.
async function withMutatedModule(fileName, mutateSource, fn) {
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-ctm-mut-'));
  try {
    for (const entry of fs.readdirSync(RESOURCES_DIR)) {
      if (entry === fileName) continue;
      fs.symlinkSync(path.join(RESOURCES_DIR, entry), path.join(dir, entry));
    }
    const original = fs.readFileSync(path.join(RESOURCES_DIR, fileName), 'utf8');
    const mutated = mutateSource(original);
    assert.notEqual(mutated, original, `Mutation for ${fileName} must change source`);
    const dest = path.join(dir, fileName);
    fs.writeFileSync(dest, mutated, 'utf8');
    const mod = await import(`${pathToFileURL(dest).href}?m=${Date.now()}_${Math.random()}`);
    await fn(mod, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ============================================================================
// Reusable assertion helpers (shared by regression tests & mutation controls)
// ============================================================================

function assertRunResultPathTraversalFixed(Mod) {
  const ctx = { cwd: '/Users/alice/project', projectRoot: '/Users/alice/project' };
  const posixEsc = Mod.resolveOutputLocation('/Users/alice/project/../../etc/passwd', 1, 1, ctx);
  assert.equal(posixEsc.inProject, false, 'POSIX absolute .. traversal must not be inProject');
  assert.equal(posixEsc.relativePath, null);
  assert.equal(posixEsc.path, '/Users/etc/passwd');

  const fileEsc = Mod.resolveOutputLocation('file:///Users/alice/project/%2e%2e/%2e%2e/etc/passwd', 1, 1, ctx);
  assert.equal(fileEsc.inProject, false, 'file:// %2e%2e traversal must not be inProject');
  assert.equal(fileEsc.relativePath, null);

  const winEsc = Mod.resolveOutputLocation('C:\\proj\\..\\..\\Windows\\win.ini', 1, 1, {
    cwd: 'C:\\proj', projectRoot: 'C:\\proj', os: 'windows',
  });
  assert.equal(winEsc.inProject, false, 'Windows absolute .. traversal must not be inProject');
  assert.equal(winEsc.relativePath, null);
  assert.equal(winEsc.path, 'C:\\Windows\\win.ini');

  const nulLoc = Mod.resolveOutputLocation('file:///Users/alice/project/src/%00a.js', 1, 1, ctx);
  assert.equal(nulLoc, null, 'decoded NUL byte must be rejected');

  const remoteFile = Mod.resolveOutputLocation('file://evil.com/Users/alice/project/a.js', 1, 1, ctx);
  assert.equal(remoteFile, null, 'remote file://host/ URL must be rejected');

  const nodeModTraversal = Mod.resolveOutputLocation('/Users/alice/project/src/../node_modules/pkg/index.js', 2, 1, ctx);
  assert.equal(nodeModTraversal, null, 'folded node_modules path must be rejected');

  // Positive control: legitimate in-project paths still work
  const ok = Mod.resolveOutputLocation('file:///Users/alice/project/src/./app.js', 12, 3, ctx);
  assert.equal(ok.inProject, true);
  assert.equal(ok.relativePath, 'src/app.js');
  assert.equal(ok.path, '/Users/alice/project/src/app.js');
}

function assertRunResultProtoKeysFixed(Mod) {
  const cls = Mod.classifyCommand('custom-tool', { commandActions: [{ type: 'toString' }] });
  assert.equal(cls.kind, 'other');
  assert.equal(cls.label, '명령');

  const counts = Mod.parseRunnerCounts('Tests: 3 constructor', 'jest');
  assert.equal(counts, null);

  const countsMix = Mod.parseRunnerCounts('Tests: 3 constructor, 2 passed, 2 total', 'jest');
  assert.equal(countsMix.passed, 2);
  assert.equal(countsMix.total, 2);
  assert.equal(Object.keys(countsMix).length, 6);

  const fails = Mod.extractFailures(['error: boom'], 'toString');
  assert.equal(fails.length, 1);
  assert.equal(fails[0].name, null);
}

function assertRunResultReDoSFixed(Mod) {
  const t0 = performance.now();
  assert.equal(Mod.detectRunner('Tests:' + ' '.repeat(30000)), null);
  assert.equal(Mod.detectRunner('Test Files ' + ' '.repeat(30000)), null);
  assert.equal(Mod.detectRunner('= ' + 'passed '.repeat(6000) + '!'), null);
  const dtRunner = performance.now() - t0;
  assert.ok(dtRunner < 60, `detectRunner ReDoS took ${dtRunner.toFixed(1)}ms`);

  const t1 = performance.now();
  assert.equal(Mod.detectLinks('a'.repeat(30000), 'posix').length, 0);
  assert.equal(Mod.detectLinks('a'.repeat(30000), 'windows').length, 0);
  assert.equal(Mod.detectLinks('a:1 '.repeat(8000), 'posix').length, 8000);
  const dtLinks = performance.now() - t1;
  assert.ok(dtLinks < 80, `detectLinks ReDoS took ${dtLinks.toFixed(1)}ms`);

  const t2 = performance.now();
  assert.equal(Mod.extractFailures(['/a.js', '  1:1 error ' + 'a  '.repeat(8000) + '\n'], 'eslint').length, 0);
  const dtEslint = performance.now() - t2;
  assert.ok(dtEslint < 50, `eslintFailures ReDoS took ${dtEslint.toFixed(1)}ms`);
}

function assertRunResultDurationAndCardFixed(Mod) {
  assert.equal(Mod.durationLabel(119600), '2분');
  assert.equal(Mod.durationLabel(179900), '3분');
  assert.equal(Mod.durationLabel(65000), '1분 5초');
  const doc = makeFakeDoc();
  const card = Mod.renderRunResultCard({
    document: doc,
    result: { kind: 'test', outcome: 'failed', label: '테스트', headline: '실패', failures: null },
    maxFailures: -1,
  });
  assert.equal(card.getAttribute('data-outcome'), 'failed');
}

function assertFirstComposerReDoSFixed(Mod) {
  const t0 = performance.now();
  const res = Mod.detectSpeechIntentHint('이' + ' '.repeat(25000) + 'b');
  const dt = performance.now() - t0;
  assert.equal(res.active, false);
  assert.ok(dt < 60, `detectSpeechIntentHint ReDoS took ${dt.toFixed(1)}ms`);
  // Positive control: Korean attach phrases still match
  assert.equal(Mod.detectSpeechIntentHint('이 카드 참고해서 요약해줘').attachIntent, true);
  assert.equal(Mod.detectSpeechIntentHint('파일 첨부해서 분석').attachIntent, true);
}

function assertThreadRoutingFixed(Mod) {
  // Prototype keys in shareErrorText
  const errStr = Mod.shareErrorText('toString');
  assert.equal(typeof errStr, 'string');
  assert.equal(errStr, '메시지를 옮기지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
  assert.equal(Mod.shareErrorText({ code: 'constructor' }), errStr);
  assert.equal(Mod.shareErrorText('__proto__'), errStr);

  // Prototype keys in sharedOutMark & withSharedOut
  assert.equal(Mod.sharedOutMark(Mod.emptyRouting(), { localMessageId: 'toString' }), null);
  assert.equal(Mod.sharedOutMark(Mod.emptyRouting(), { localMessageId: 'constructor' }), null);
  assert.equal(Mod.sharedOutMark(Mod.emptyRouting(), { localMessageId: '__proto__' }), null);

  const after = Mod.routingAfterSend(
    Mod.emptyRouting(),
    { shareId: 'sh-1', toClientThreadId: 'g-1' },
    ['__proto__'],
    1000,
  );
  assert.equal(Object.hasOwn(after.sharedOut, '__proto__'), true);
  assert.equal(after.sharedOut.shareId, undefined, 'must not pollute sharedOut prototype');
  assert.equal(Mod.sharedOutMark(after, { localMessageId: '__proto__' }).shareId, 'sh-1');

  // Negative unreadCount must not slice from start of thread
  const badge = Mod.userMentionBadge({
    type: 'group',
    unreadCount: -1,
    messages: [
      { role: 'assistant', content: 'old' },
      { role: 'assistant', content: '@나 확인해줘' },
    ],
  });
  assert.equal(badge, 0);

  // O(N) mentionSpans on link-dense 40KB input + null name arrays
  const dense = '[a](agent://b) '.repeat(4500);
  const t0 = performance.now();
  const spans = Mod.mentionSpans(dense, { agentNames: ['Alice', 'Bob'] });
  const dt = performance.now() - t0;
  assert.equal(spans.length, 4500);
  assert.ok(dt < 60, `mentionSpans O(N^2) took ${dt.toFixed(1)}ms`);
  assert.deepEqual(Mod.mentionSpans('hello', { selfNames: null, agentNames: null }), []);
}

function assertThreadMembersFixed(Mod) {
  const protoAgents = {};
  Object.defineProperty(protoAgents, '__proto__', {
    value: { profileId: 'agent_1', avatar: null },
    enumerable: true,
    configurable: true,
  });
  const thread = {
    type: 'group',
    participants: ['나', '__proto__', 'toString', 'constructor'],
    participantAgents: protoAgents,
    participantRoles: {},
  };
  const links = Mod.memberAgentLinks(thread);
  assert.equal(Object.hasOwn(links, '__proto__'), true);
  assert.equal(links.profileId, undefined, 'must not mutate links prototype');
  assert.equal(Object.values(links).length, 1);

  const nanLimit = Mod.memberChipViews(thread, { limit: NaN });
  assert.equal(Number.isInteger(nanLimit.more), true);
  assert.equal(nanLimit.chips.length, 4);
  assert.equal(nanLimit.more, 0);

  const negLimit = Mod.memberChipViews(thread, { limit: -1 });
  assert.equal(negLimit.chips.length, 4);
  assert.equal(negLimit.more, 0);

  const hud = Mod.hudMemberRowView(thread, { limit: NaN });
  assert.equal(hud.faces.length, 3);
  assert.equal(hud.more, 0);
}

function assertChatHistoryViewFixed(Mod) {
  assert.equal(Mod.dayKey(1e16), null);
  assert.equal(Mod.dayLabel(1e16, Date.now()), '');
  assert.equal(Mod.dayLabel(1e16, 1e16), '');
  assert.equal(Mod.dayDivider(null, 1e16, Date.now()), null);
  // Positive control: normal timestamp still works
  assert.match(Mod.dayKey(Date.UTC(2026, 11, 15, 3, 0, 0)), /^\d{4}-\d{2}-\d{2}$/);
}

function assertChatComposerFixed(Mod) {
  const openState = { open: true, start: 0, end: 2, query: 'a', items: [{ name: 'alice' }, { name: 'bob' }], index: 0, dismissedStart: null };
  assert.equal(Mod.moveMention(openState, NaN).index, 0);
  assert.equal(Mod.moveMention({ ...openState, index: undefined }, 1).index, 1);
  assert.deepEqual(Mod.moveMention({ open: true }, 1), { open: true });

  assert.equal(Mod.nextMention(null, { names: null, text: '@a', caret: 2 }).open, false);
  const next = Mod.nextMention({ ...openState, index: NaN }, { names: ['alice'], text: '@a', caret: 2 });
  assert.equal(next.index, 0);

  assert.deepEqual(Mod.applyMention('hello @a', { start: -1, end: 8 }, 'alice'), { text: 'hello @a', caret: 8 });
  assert.deepEqual(Mod.applyMention('hello @a', { start: 6 }, 'alice'), { text: 'hello @a', caret: 8 });
  assert.deepEqual(Mod.applyMention('hello @a', { start: 6, end: 2 }, 'alice'), { text: 'hello @a', caret: 8 });

  const doc = makeFakeDoc();
  const scopeEl = Mod.renderSendScope({
    document: doc,
    model: { summary: '요약', boundary: '경계', sentCount: NaN, changedCount: Infinity, items: null },
  });
  assert.equal(scopeEl.getAttribute('data-count'), '0');
  assert.equal(scopeEl.getAttribute('data-changed'), '0');
}

function assertChatCanvasLinksFixed(Mod) {
  const opts = {
    activeThreadId: 't1',
    chat: { x: 0, y: 0, width: 100, height: 100 },
    safe: { left: 0, top: 0, right: 500, bottom: 500 },
  };
  assert.deepEqual(Mod.chatReturnPlan({ camera: { pan: null, zoom: 1 }, threadId: 't1', scrollTop: 10 }, opts), { camera: null, scrollTop: 10 });
  assert.deepEqual(Mod.chatReturnPlan({ camera: { pan: { x: 50, y: 50 }, zoom: -1 }, threadId: 't1', scrollTop: 5 }, opts), { camera: null, scrollTop: 5 });
  assert.deepEqual(Mod.chatReturnPlan({ camera: { pan: { x: 0, y: 0 }, zoom: 1 }, threadId: 't1' }, opts), { camera: { pan: { x: 0, y: 0 }, zoom: 1 }, scrollTop: null });
}

function assertTalkFxFixed(Mod) {
  // 1) Switching effect class on same element cleans up prior class & attribute
  const timers = [];
  const fx = Mod.createTalkFx({
    isOn: () => true,
    setTimer: (cb, ms) => { const id = timers.length; timers.push({ cb, ms, cleared: false }); return id; },
    clearTimer: (id) => { timers[id].cleared = true; },
    now: () => 1000,
  });
  const classes = new Set();
  const attrs = new Map();
  const el = {
    classList: { add: c => classes.add(c), remove: c => classes.delete(c) },
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: k => attrs.delete(k),
    style: { setProperty() {}, removeProperty() {} },
  };
  fx.name(el, 'OldBoard');
  fx.pulse(el);
  assert.equal(classes.has(Mod.TALKFX_NAME_CLASS), false, 'prior effect class must be cleared on replacement');
  assert.equal(attrs.has(Mod.TALKFX_NAME_WAS_ATTR), false, 'prior effect attribute must be cleared on replacement');
  timers.filter(t => !t.cleared).forEach(t => t.cb());
  assert.equal(classes.size, 0);
  assert.equal(attrs.size, 0);

  // 2) Stale timer firing when clearTimer is omitted must not strip active newer effect
  const timers2 = [];
  const fx2 = Mod.createTalkFx({
    isOn: () => true,
    setTimer: (cb, ms) => { timers2.push({ cb, ms }); return timers2.length; },
    now: () => 1000,
  });
  const c2 = new Set();
  const el2 = { classList: { add: c => c2.add(c), remove: c => c2.delete(c) }, style: { setProperty() {}, removeProperty() {} } };
  fx2.pulse(el2);
  fx2.pulse(el2);
  timers2[0].cb();
  assert.equal(c2.has(Mod.TALKFX_PULSE_CLASS), true, 'stale timer must not remove newer effect');
  timers2[1].cb();
  assert.equal(c2.size, 0);

  // 3) NaN clock must not pass NaN delay to setTimer
  const delays = [];
  const fx3 = Mod.createTalkFx({ isOn: () => true, setTimer: (cb, ms) => { delays.push(ms); return 1; }, now: () => NaN });
  assert.equal(fx3.enter(el2, 'r1'), false);
  assert.equal(delays.length, 0);
}

function assertMemoStateFixed(Mod) {
  const mCard = Mod.createMemoRecord({
    id: 'm1',
    point: { x: 150, y: 150 },
    target: { id: 'c1', rect: { x: 100, y: 100, width: 200, height: 200 } },
    text: 'hello',
    now: 1000,
  });
  const detachedNull = Mod.detachMemo(mCard, { x: null, y: null }, { now: 2000 });
  assert.deepEqual(detachedNull.anchor, { kind: 'canvas', x: 150, y: 150 }, '{x:null,y:null} must keep anchor.at instead of (0,0)');
  const detachedEmpty = Mod.detachMemo(mCard, { x: '', y: '' }, { now: 2000 });
  assert.deepEqual(detachedEmpty.anchor, { kind: 'canvas', x: 150, y: 150 }, '{x:"",y:""} must keep anchor.at instead of (0,0)');

  const edited = Mod.editMemoText(mCard, 'updated', { now: NaN });
  assert.equal(Number.isSafeInteger(edited.updatedAt), true);

  assert.equal(Mod.memoAnchorAt({ x: 10, y: 20 }, null).kind, 'canvas');
  assert.equal(Mod.nextMemoSeq(null), 1);
}

function assertMemoByTalkFixed(Mod) {
  const spot = Mod.memoViewSpot({
    size: { width: 200, height: 150 },
    safe: { left: 0, top: 0, right: 1000, bottom: 800 },
    occupied: [],
    chat: { x: 0, y: 0, width: 300, height: 400 },
    gap: Infinity,
  });
  assert.equal(spot, null, 'non-finite gap must be rejected');

  let fetched = 0;
  const ctrl = Mod.createMemoByTalkController({
    fetch: async () => { fetched++; return { ok: false }; },
  });
  const { receiptFor } = ctrl;
  assert.equal(receiptFor('t1', 'a1'), null);
  assert.equal(fetched, 1, 'destructured receiptFor must not crash on missing this');
}

function assertProgressiveDisclosureFixed(Mod) {
  const counts = Mod.countThreadsTurns([{ turnCount: Infinity }, { turnCount: 3 }]);
  assert.equal(Number.isFinite(counts.chatTurnCount), true);
  assert.equal(counts.chatTurnCount, 3);
}

async function assertQuietSuggestRetryFixed(Mod) {
  // 1) onSuccess throwing must propagate and NOT falsely invoke onAbort
  let onAbortCalled = 0;
  const ctrl1 = Mod.createQuietSuggestRetryController();
  await assert.rejects(
    ctrl1.run('t1', async () => 'ok-val', {
      onSuccess: () => { throw new Error('consumer bug'); },
      onAbort: () => { onAbortCalled++; },
    }),
    /consumer bug/,
  );
  assert.equal(onAbortCalled, 0, 'onSuccess throw must not trigger onAbort');

  // 2) Synchronous setTimeout must not throw TDZ ReferenceError or leak timerId
  const ctrl2 = Mod.createQuietSuggestRetryController({
    setTimeout: (cb) => { cb(); return 42; },
    clearTimeout: () => {},
  });
  let tries = 0;
  const res2 = await ctrl2.run('t1', async () => {
    if (++tries === 1) throw new Error('transient');
    return 'recovered';
  });
  assert.equal(res2.status, 'ok');
  assert.equal(res2.value, 'recovered');
  assert.equal(ctrl2.pendingCount(), 0);
  assert.equal(ctrl2.hasPendingRetry('t1'), false);

  // 3) Null callbacks must not throw
  const res3 = await ctrl2.run('t2', async () => 'val', null);
  assert.equal(res3.status, 'ok');
}

async function assertReviewHandoffFixed(Mod) {
  // 1) store.issue rejects non-safe-integer timestamp instead of corrupting store
  let saved = '';
  const store = Mod.createReviewStore({ read: () => saved, write: (v) => { saved = v; return true; } });
  const review = {
    requestId: '11111111-1111-4111-8111-111111111111',
    requestDigest: 'a'.repeat(64),
  };
  assert.throws(() => store.issue('board-1', review, NaN), /Invalid correlation/);
  assert.doesNotThrow(() => store.check());

  // 2) Stopped session must not be overwritten by exported if onRequestExported invalidates context
  let contextOk = true;
  const states = [];
  const board = { id: 'board-1', title: 'B1' };
  const askCode = 'egask1-' + 'a'.repeat(32);
  let flow;
  flow = Mod.createReviewFlow({
    request: async () => ({
      status: 201,
      body: {
        encrypted: true,
        fileName: 'r.egdesk',
        displayPath: '~/r.egdesk',
        review: {
          kind: 'request',
          recipient: 'Alice',
          question: 'Check?',
          excerpt: '',
          expectedReply: 'Yes/No',
          askCode,
          ...review,
        },
      },
    }),
    pickFile: async () => null,
    getContext: () => ({ id: 'ctx-1' }),
    isContextCurrent: () => contextOk,
    getBoard: () => board,
    isBoardCurrent: () => true,
    store,
    onState: (v) => states.push(v?.step),
    onRequestExported: () => { contextOk = false; flow.invalidate(); },
  });
  flow.openRequest(board);
  assert.equal(flow.previewRequest({ recipient: 'Alice', question: 'Check?', excerpt: '', expectedReply: 'Yes/No', askCode }), true);
  await flow.exportFile({ passphrase: 'long-password-123', confirm: 'long-password-123', passwordProtected: true });
  assert.equal(flow.view().step, 'stopped', 'stopped session must not be overwritten by exported');
}

async function assertChatRunResultSafeLocationFixed(Mod) {
  let openCalls = 0;
  const doc = makeFakeDoc();
  const view = Mod.createChatRunResultView({
    document: doc,
    run: { conversationId: 'conv-1', runId: 'run-1' },
    activity: { id: 'item-1', kind: 'commandExecution', status: 'failed', detail: { command: 'npm test', exitCode: 1 } },
    fetchJson: async () => ({
      protocolVersion: 1,
      conversationId: 'conv-1',
      runId: 'run-1',
      itemId: 'item-1',
      retained: true,
      complete: true,
      totalBytes: 80,
      omittedBytes: 0,
      head: 'Error: boom\n    at /Users/alice/project/../../etc/passwd:1:1\n',
      tail: '',
    }),
    isCurrent: () => true,
    projectRoot: '/Users/alice/project',
    onOpenLocation: () => { openCalls++; },
  });
  const state = await view.open();
  assert.equal(state, 'ready');
  // Traversal path must not produce any file-opening button
  const hasLocationBtn = (node) => {
    if (node.tagName === 'BUTTON' && String(node.className).includes('egdesk-run-result-location')) return true;
    return (node.children || []).some(hasLocationBtn);
  };
  assert.equal(hasLocationBtn(view.element), false);
  assert.equal(openCalls, 0);
  view.dispose();
}

// ============================================================================
// Part 1: Patched module regression tests (ALL must PASS)
// ============================================================================

test('EGDeskRunResult: path traversal (.., %2e%2e, Windows ..), NUL byte and remote file:// are blocked', () => {
  assertRunResultPathTraversalFixed(RunResult);
});

test('EGDeskRunResult: prototype keys (toString/constructor) never leak native code or crash', () => {
  assertRunResultProtoKeysFixed(RunResult);
});

test('EGDeskRunResult: detectRunner, detectLinks and eslintFailures stay linear on 30-40KB adversarial inputs', () => {
  assertRunResultReDoSFixed(RunResult);
});

test('EGDeskRunResult: durationLabel rounds cleanly (no "1분 60초") and renderRunResultCard guards malformed failures', () => {
  assertRunResultDurationAndCardFixed(RunResult);
});

test('EGDeskChatRunResult: traversal paths never receive open-file affordance', async () => {
  await assertChatRunResultSafeLocationFixed(ChatRunResult);
});

test('EGDeskChatFirstComposer: detectSpeechIntentHint avoids O(N^2) ReDoS on space-padded Korean drafts', () => {
  assertFirstComposerReDoSFixed(ChatFirstComposer);
});

test('EGDeskThreadRouting: prototype keys, negative unreadCount, and link-dense O(N^2) mentionSpans are fixed', () => {
  assertThreadRoutingFixed(ThreadRouting);
});

test('EGDeskThreadMembers: __proto__ member key does not mutate links prototype and NaN/negative limits stay valid', () => {
  assertThreadMembersFixed(ThreadMembers);
});

test('EGDeskChatHistoryView: out-of-range Date timestamps return null/empty instead of NaN-NaN-NaN', () => {
  assertChatHistoryViewFixed(ChatHistoryView);
});

test('EGDeskChatComposer: NaN/missing mention indices, out-of-bounds applyMention, null names and sendScope guard cleanly', () => {
  assertChatComposerFixed(ChatComposer);
});

test('EGDeskChatCanvasLinks: chatReturnPlan guards null pan, negative zoom and undefined scrollTop', () => {
  assertChatCanvasLinksFixed(ChatCanvasLinks);
});

test('EGDeskTalkFx: switching effect cleans prior class/attr, stale timers do not strip newer effects, NaN clock guarded', () => {
  assertTalkFxFixed(TalkFx);
});

test('EGDeskMemoState: detachMemo does not teleport to (0,0) on {x:null,y:null} and NaN now/null lists are guarded', () => {
  assertMemoStateFixed(MemoState);
});

test('EGDeskMemoByTalk: memoViewSpot rejects Infinity gap and destructured receiptFor works', () => {
  assertMemoByTalkFixed(MemoByTalk);
});

test('EGDeskProgressiveDisclosure: countThreadsTurns ignores Infinity turnCount', () => {
  assertProgressiveDisclosureFixed(ProgressiveDisclosure);
});

test('EGDeskQuietSuggestRetry: onSuccess throw does not trigger onAbort, sync setTimeout has no TDZ/leak, null callbacks safe', async () => {
  await assertQuietSuggestRetryFixed(QuietSuggestRetry);
});

test('EGDeskReviewHandoff: store.issue rejects NaN timestamp and stopped flow cannot be resurrected', async () => {
  await assertReviewHandoffFixed(ReviewHandoff);
});

// ============================================================================
// Part 2: Explicit Negative Mutation Controls
// Each mutation reverts ONE fix to the exact unpatched 3e41332a defect and proves
// our corresponding assertion catches it (FAILS on unpatched code).
// ============================================================================

test('Mutation control: EGDeskRunResult path traversal caught when absolute folding is reverted', async () => {
  await withMutatedModule('EGDeskRunResult.sys.mjs', (src) => src.replace(
    'const absolutePath = absolute ? normalizeAbsolutePath(path) : cwd && !home ? joinPath(cwd, path) : null',
    'const absolutePath = absolute ? path : cwd && !home ? joinPath(cwd, path) : null',
  ), (Mod) => {
    assert.throws(() => assertRunResultPathTraversalFixed(Mod));
  });
});

test('Mutation control: EGDeskRunResult prototype keys caught when Object.hasOwn guards are reverted', async () => {
  await withMutatedModule('EGDeskRunResult.sys.mjs', (src) => src.replace(
    'const field = Object.hasOwn(words, match[2]) ? words[match[2]] : null',
    'const field = words[match[2]]',
  ), (Mod) => {
    assert.throws(() => assertRunResultProtoKeysFixed(Mod));
  });
});

test('Mutation control: EGDeskRunResult detectRunner ReDoS caught when \\s+.* is reverted', async () => {
  await withMutatedModule('EGDeskRunResult.sys.mjs', (src) => src.replace(
    'if (/^Tests:[ \\t][^\\n]*\\d+ total[ \\t]*$/m.test(out)) return \'jest\'',
    'if (/^Tests:\\s+.*\\d+ total\\s*$/m.test(out)) return \'jest\'',
  ), (Mod) => {
    assert.throws(() => assertRunResultReDoSFixed(Mod));
  });
});

test('Mutation control: EGDeskRunResult durationLabel rounding caught when reverted', async () => {
  await withMutatedModule('EGDeskRunResult.sys.mjs', (src) => src.replace(
    'const totalSeconds = Math.round(ms / 1000)\n  const minutes = Math.floor(totalSeconds / 60)\n  const seconds = totalSeconds % 60',
    'const minutes = Math.floor(ms / 60000)\n  const seconds = Math.round((ms % 60000) / 1000)',
  ), (Mod) => {
    assert.throws(() => assertRunResultDurationAndCardFixed(Mod));
  });
});

test('Mutation control: EGDeskChatRunResult defense-in-depth safeLocation catches .. even if RunResult returns unnormalized inProject:true', async () => {
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-ctm-mut-'));
  try {
    for (const entry of fs.readdirSync(RESOURCES_DIR)) {
      if (entry === 'EGDeskRunResult.sys.mjs' || entry === 'EGDeskChatRunResult.sys.mjs') continue;
      fs.symlinkSync(path.join(RESOURCES_DIR, entry), path.join(dir, entry));
    }
    // Unpatch EGDeskRunResult absolute folding so it returns unnormalized '..' with inProject: true
    const runSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'EGDeskRunResult.sys.mjs'), 'utf8')
      .replace(
        'const absolutePath = absolute ? normalizeAbsolutePath(path) : cwd && !home ? joinPath(cwd, path) : null',
        'const absolutePath = absolute ? path : cwd && !home ? joinPath(cwd, path) : null',
      );
    fs.writeFileSync(path.join(dir, 'EGDeskRunResult.sys.mjs'), runSrc, 'utf8');
    // 1) Patched EGDeskChatRunResult still blocks it (defense-in-depth)
    const chatPatched = fs.readFileSync(path.join(RESOURCES_DIR, 'EGDeskChatRunResult.sys.mjs'), 'utf8');
    fs.writeFileSync(path.join(dir, 'EGDeskChatRunResult.sys.mjs'), chatPatched, 'utf8');
    const modPatched = await import(`${pathToFileURL(path.join(dir, 'EGDeskChatRunResult.sys.mjs')).href}?d=1_${Date.now()}`);
    await assertChatRunResultSafeLocationFixed(modPatched);
    // 2) Reverting EGDeskChatRunResult's .. guard causes assertion to FAIL
    const chatUnpatched = chatPatched.replace("    && !/(?:^|[\\\\/])\\.\\.(?:[\\\\/]|$)/.test(location.path)\n", '');
    assert.notEqual(chatUnpatched, chatPatched);
    const destUnpatched = path.join(dir, 'EGDeskChatRunResult.unpatched.sys.mjs');
    fs.writeFileSync(destUnpatched, chatUnpatched, 'utf8');
    const modUnpatched = await import(`${pathToFileURL(destUnpatched).href}?d=2_${Date.now()}`);
    await assert.rejects(() => assertChatRunResultSafeLocationFixed(modUnpatched));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Mutation control: EGDeskChatFirstComposer ReDoS caught when optional prefix is reverted', async () => {
  await withMutatedModule('EGDeskChatFirstComposer.sys.mjs', (src) => src.replace(
    '/(?:카드|브라우저|',
    '/(?:이|저|방금|열린|옆|현재)?\\s*(?:카드|브라우저|',
  ), (Mod) => {
    assert.throws(() => assertFirstComposerReDoSFixed(Mod));
  });
});

test('Mutation control: EGDeskThreadRouting prototype leak caught when Object.hasOwn is reverted', async () => {
  await withMutatedModule('EGDeskThreadRouting.sys.mjs', (src) => src.replace(
    'Object.hasOwn(SHARE_ERROR_TEXT, code) && SHARE_ERROR_TEXT[code]',
    'SHARE_ERROR_TEXT[code]',
  ), (Mod) => {
    assert.throws(() => assertThreadRoutingFixed(Mod));
  });
});

test('Mutation control: EGDeskThreadMembers __proto__ mutation caught when defineProperty is reverted', async () => {
  await withMutatedModule('EGDeskThreadMembers.sys.mjs', (src) => src.replace(
    `Object.defineProperty(links, name, {
      value: { profileId: isProfileId(saved[name].profileId) ? saved[name].profileId : null, avatar: displayProfileAvatar(saved[name].avatar) },
      enumerable: true,
      writable: true,
      configurable: true,
    });`,
    'links[name] = { profileId: isProfileId(saved[name].profileId) ? saved[name].profileId : null, avatar: displayProfileAvatar(saved[name].avatar) };',
  ), (Mod) => {
    assert.throws(() => assertThreadMembersFixed(Mod));
  });
});

test('Mutation control: EGDeskChatHistoryView NaN date caught when Date validity check is reverted', async () => {
  await withMutatedModule('EGDeskChatHistoryView.sys.mjs', (src) => src.replace(
    'const validTime = (value) => Number.isFinite(value) && value > 0 && !Number.isNaN(new Date(value).getTime());',
    'const validTime = (value) => Number.isFinite(value) && value > 0;',
  ), (Mod) => {
    assert.throws(() => assertChatHistoryViewFixed(Mod));
  });
});

test('Mutation control: EGDeskChatComposer NaN index caught when moveMention guard is reverted', async () => {
  await withMutatedModule('EGDeskChatComposer.sys.mjs', (src) => src.replace(
    'if (!count || !Number.isInteger(delta)) return state;',
    'if (!count) return state;',
  ), (Mod) => {
    assert.throws(() => assertChatComposerFixed(Mod));
  });
});

test('Mutation control: EGDeskChatCanvasLinks null pan crash caught when pan validation is reverted', async () => {
  await withMutatedModule('EGDeskChatCanvasLinks.sys.mjs', (src) => src.replace(
    'if (!pan || !Number.isFinite(pan.x) || !Number.isFinite(pan.y) || !Number.isFinite(zoom) || !(zoom > 0)) return { camera: null, scrollTop };',
    '',
  ), (Mod) => {
    assert.throws(() => assertChatCanvasLinksFixed(Mod));
  });
});

test('Mutation control: EGDeskTalkFx stuck class/attr caught when prior cleanup is reverted', async () => {
  await withMutatedModule('EGDeskTalkFx.sys.mjs', (src) => src.replace(
    'if (earlier.className !== className) element.classList.remove(earlier.className);',
    '',
  ), (Mod) => {
    assert.throws(() => assertTalkFxFixed(Mod));
  });
});

test('Mutation control: EGDeskMemoState detachMemo (0,0) teleport caught when Number() coercion is reverted', async () => {
  await withMutatedModule('EGDeskMemoState.sys.mjs', (src) => src.replace(
    'const at = finite(point?.x) && finite(point?.y) ? { x: point.x, y: point.y } : memo.anchor.at;',
    'const x = Number(point?.x), y = Number(point?.y);\n  const at = Number.isFinite(x) && Number.isFinite(y) ? { x, y } : memo.anchor.at;',
  ), (Mod) => {
    assert.throws(() => assertMemoStateFixed(Mod));
  });
});

test('Mutation control: EGDeskMemoByTalk Infinity gap caught when Number.isFinite(gap) is reverted', async () => {
  await withMutatedModule('EGDeskMemoByTalk.sys.mjs', (src) => src.replace(
    '|| !Number.isFinite(gap) || !(gap >= 0)) return null;',
    '|| !(gap >= 0)) return null;',
  ), (Mod) => {
    assert.throws(() => assertMemoByTalkFixed(Mod));
  });
});

test('Mutation control: EGDeskProgressiveDisclosure Infinity turnCount caught when Number.isFinite is reverted', async () => {
  await withMutatedModule('EGDeskProgressiveDisclosure.sys.mjs', (src) => src.replace(
    'if (typeof thread.turnCount === \'number\' && Number.isFinite(thread.turnCount) && thread.turnCount > 0)',
    'if (typeof thread.turnCount === \'number\' && thread.turnCount > 0)',
  ), (Mod) => {
    assert.throws(() => assertProgressiveDisclosureFixed(Mod));
  });
});

test('Mutation control: EGDeskQuietSuggestRetry onSuccess/sync-timer defects caught when reverted', async () => {
  await withMutatedModule('EGDeskQuietSuggestRetry.sys.mjs', (src) => src.replace(
    'if (typeof cb.onSuccess === \'function\') cb.onSuccess(value, { seq, attempt });',
    'try { if (typeof cb.onSuccess === \'function\') cb.onSuccess(value, { seq, attempt }); } catch (e) { if (typeof cb.onAbort === \'function\') cb.onAbort(e, { seq, attempt }); return { status: \'aborted\', error: e, seq, attempt }; }',
  ), async (Mod) => {
    await assert.rejects(() => assertQuietSuggestRetryFixed(Mod));
  });
});

test('Mutation control: EGDeskReviewHandoff NaN timestamp caught when safe-int check is reverted', async () => {
  await withMutatedModule('EGDeskReviewHandoff.sys.mjs', (src) => src.replace(
    'if (!pairValid(review) || typeof boardId !== \'string\' || !boardId || !Number.isSafeInteger(at))',
    'if (!pairValid(review) || typeof boardId !== \'string\' || !boardId)',
  ), async (Mod) => {
    await assert.rejects(() => assertReviewHandoffFixed(Mod));
  });
});
