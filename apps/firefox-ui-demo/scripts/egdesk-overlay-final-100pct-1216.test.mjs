// 임시 이름(승인 대기): Round 2026-12-16 lane overlay-final-100pct-1216 Pure-Node regression suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import {
  signinPageUrl,
  claudeSigninPageUrl,
  loopbackCredentialUrl,
  errorPageOriginalUrl,
  credentialBearingUrl,
  restorableBrowserUri,
  scrubBrowserRecord,
} from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { createMemoryUsed, factIdsOfRun } from '../overlay/resources/EGDeskMemoryUsed.sys.mjs';
import {
  boardOpenFacts,
  boardOpenRequest,
  createBoardOpenTalkController,
} from '../overlay/resources/EGDeskBoardOpenTalk.sys.mjs';
import { createMemoryFx, MEMFX_GAIN_CLASS, MEMFX_FADE_CLASS } from '../overlay/resources/EGDeskMemoryFx.sys.mjs';
import {
  captureDeskPhoto,
  noteDeskMemoPhotoSaved,
  registerDeskMemoPhotoEditor,
} from '../overlay/resources/EGDeskDeskPhoto.sys.mjs';
import {
  memoryShowRequest,
  createMemoryShowTalkController,
} from '../overlay/resources/EGDeskMemoryShowTalk.sys.mjs';
import {
  canvasBriefingCandidates,
  referencedCandidates,
  observeRequest,
} from '../overlay/resources/EGDeskBriefingHost.sys.mjs';
import { applyUnsavedDot, UNSAVED_DOT_ATTR, UNSAVED_DOT_BAR } from '../overlay/resources/EGDeskUnsavedMark.sys.mjs';
import {
  createBoardStructure,
  boardCardAction,
  boardMaterials,
} from '../overlay/resources/EGDeskJointBoardStructure.sys.mjs';
import { createComposerWarmup } from '../overlay/resources/EGDeskDecisionWarmup.sys.mjs';
import { createJointAudit } from '../overlay/resources/EGDeskJointSpatialAuditView.sys.mjs';
import { describeSpatialObservation } from '../overlay/resources/EGDeskJointSpatialLabels.sys.mjs';
import {
  parseCliArgs,
  buildInstallPlan,
  buildSetupInstructions,
  runBriefCli,
} from './egdesk-brief-cli.mjs';
import {
  normalChildEnvironment,
  requestedNormalProfile,
  safeDestination,
  validateBridgeReceipt,
  readBridge,
  waitForHealthyBridge,
  ensureStorage,
  superviseBridge,
} from './run-egdesk-windows.mjs';
import {
  DEV_CARD_IDS,
  DEFAULT_BOARD_ID,
  DEFAULT_TITLE,
  LIVE_BRIDGE_PORT,
  SOURCE_BOARD_ID,
  parseArgs as parseDevBoardArgs,
  bridgeGet,
  deskAgendaBefore,
  checkApplied,
  devBoardWindowRevert,
  marionetteCall,
  runApply,
  runRevert,
} from './egdesk-dev-board.mjs';

function makeCaptureStream() {
  let buf = '';
  return {
    stream: { write(chunk) { buf += String(chunk); } },
    text: () => buf,
  };
}

// ── 1. EGDeskSurfaceState.sys.mjs (Confirmed Lead) ──────────────────────────

test('SS-01: signinPageUrl and claudeSigninPageUrl reject empty DNS labels & coercion traps while keeping single trailing dot', () => {
  for (const bad of [
    'https://.claude.ai/oauth/authorize',
    'https://sub..claude.ai/oauth/authorize',
    'https://\u3002claude.ai/oauth/authorize',
    'https://sub\u3002\u3002claude.ai/oauth/authorize',
    'https://.auth.openai.com/login',
    'https://claude.ai../oauth/authorize',
    'https://claude.ai\u3002\u3002/oauth/authorize',
    'https://auth.openai.com../login',
    'https://victim..com/oauth/authorize',
  ]) {
    assert.equal(signinPageUrl(bad), false, `signinPageUrl must reject ${bad}`);
    assert.equal(claudeSigninPageUrl(bad), false, `claudeSigninPageUrl must reject ${bad}`);
  }

  let trapCalls = 0;
  const trap = { toString() { trapCalls += 1; return 'https://claude.ai/oauth/authorize'; } };
  assert.equal(signinPageUrl(trap), false);
  assert.equal(claudeSigninPageUrl(trap), false);
  assert.equal(trapCalls, 0, 'must not invoke toString() coercion trap');

  // Positive controls: valid FQDN single trailing dot and URL object
  assert.equal(signinPageUrl('https://claude.ai./oauth/authorize'), true);
  assert.equal(claudeSigninPageUrl('https://claude.ai./oauth/authorize'), true);
  assert.equal(signinPageUrl('https://claude.ai\u3002/oauth/authorize'), true);
  assert.equal(signinPageUrl(new URL('https://auth.openai.com/login')), true);
});

test('SS-02: loopbackCredentialUrl handles localhost. FQDN; errorPage/view-source wrappers and null options are guarded', () => {
  assert.equal(loopbackCredentialUrl('http://localhost./callback?code=SECRET'), true);
  assert.equal(loopbackCredentialUrl('http://localhost../callback?code=SECRET'), false);

  const upperErr = `about:NETERROR?u=${encodeURIComponent('http://localhost:3000/cb?code=SECRET')}`;
  assert.equal(errorPageOriginalUrl(upperErr), 'http://localhost:3000/cb?code=SECRET');
  assert.equal(credentialBearingUrl(upperErr), true);

  const vsCb = 'view-source:http://localhost:3000/cb?code=SECRET';
  assert.equal(credentialBearingUrl(vsCb), true);
  assert.equal(restorableBrowserUri(vsCb), 'about:blank');

  const errSignin = `about:neterror?u=${encodeURIComponent('https://claude.ai/oauth/authorize')}`;
  const vsSignin = 'view-source:https://claude.ai/oauth/authorize';
  assert.equal(restorableBrowserUri(errSignin, { guard: true }), 'about:blank');
  assert.equal(restorableBrowserUri(vsSignin, { guard: true }), 'about:blank');
  assert.equal(restorableBrowserUri('https://example.test/', null), 'https://example.test/');
  assert.equal(scrubBrowserRecord({ type: 'browser', runtimeState: { uri: 'https://example.test/' } }, null).runtimeState.uri, 'https://example.test/');
});

// ── 2. EGDeskMemoryUsed.sys.mjs ─────────────────────────────────────────────

test('MU-01: createMemoryUsed bounds invalid max/null options; factIdsOfRun rejects whitespace IDs and path traversal', () => {
  const tracker = createMemoryUsed(null);
  assert.equal(tracker.claim('c1', 'a1'), true);

  const zeroMax = createMemoryUsed({ max: 0 });
  for (let i = 0; i < 205; i++) zeroMax.claim(`c${i}`, 'a1');
  // Evicted oldest once default cap (200) reached, so claiming c0 again returns true
  assert.equal(zeroMax.claim('c0', 'a1'), true);

  const nanMax = createMemoryUsed({ max: Number.NaN });
  for (let i = 0; i < 205; i++) nanMax.claim(`n${i}`, 'a1');
  assert.equal(nanMax.claim('n0', 'a1'), true);

  const run = {
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [
          { id: 'ontology:   ', source: 'ontology/facts/blank.md' },
          { id: 'ontology:leak', source: 'ontology/facts/../../secret.md' },
          { id: 'ontology:ok1', source: 'ontology/facts/ok1.md' },
        ],
      },
    }],
  };
  assert.deepEqual(factIdsOfRun(run), ['ok1']);
});

// ── 3. EGDeskBoardOpenTalk.sys.mjs ──────────────────────────────────────────

test('BOT-01: boardOpenFacts empty-label fallback, boardOpenRequest null/non-array/trap guards, bounded entries Map', () => {
  const facts = boardOpenFacts([{ id: 'b1', label: '', title: '물류 보드', current: true }]);
  assert.deepEqual(facts, { boards: [{ id: 'b1', title: '물류 보드' }], currentBoardId: 'b1' });

  assert.equal(boardOpenRequest(null), null);
  const run = { status: 'completed', runId: 'r1' };
  assert.equal(boardOpenRequest({ run, thread: { messages: 'not-an-array' }, dm: true, clientThreadId: 't1', facts }), null);
  assert.equal(boardOpenRequest({ run, thread: { messages: [{ role: 'user', text: { toString: null } }] }, dm: true, clientThreadId: 't1', facts }), null);
  const validReq = boardOpenRequest({ run, thread: { messages: [{ role: 'user', text: '열어줘' }] }, dm: true, clientThreadId: '  t1  ', facts });
  assert.equal(validReq.clientThreadId, 't1');

  const ctrl = createBoardOpenTalkController(null);
  for (let i = 0; i < 450; i++) ctrl.skip(`k${i}`);
  assert.equal(ctrl.entry('k0'), null, 'entries Map must evict oldest beyond 400');
  assert.deepEqual(ctrl.entry('k449'), { status: 'none' });
});

// ── 4. EGDeskMemoryFx.sys.mjs ───────────────────────────────────────────────

test('MFX-01: createMemoryFx guards stale timer race, setTimer throw rollback, NaN clock, and null options', () => {
  assert.equal(createMemoryFx(null).mark('id', 'recorded'), false);

  // Stale timer when clearTimer is absent must NOT strip newer animation class
  const callbacks = [];
  let now = 1000;
  const fx = createMemoryFx({
    isOn: () => true,
    setTimer: (fn, ms) => { callbacks.push({ fn, ms }); return callbacks.length; },
    now: () => now,
  });
  const classes = new Set();
  const styles = new Map();
  const el = {
    classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
    style: { setProperty: (k, v) => styles.set(k, v), removeProperty: k => styles.delete(k) },
  };
  assert.equal(fx.mark('m1', 'recorded'), true);
  assert.equal(fx.paint(el, 'm1'), true);
  assert.equal(classes.has(MEMFX_GAIN_CLASS), true);

  now = 1200;
  assert.equal(fx.mark('m1', 'reverted'), true);
  assert.equal(fx.paint(el, 'm1'), true);
  assert.equal(classes.has(MEMFX_FADE_CLASS), true);

  // Fire stale first timer — must be ignored!
  callbacks[0].fn();
  assert.equal(classes.has(MEMFX_FADE_CLASS), true);
  // Fire current second timer — removes class cleanly
  callbacks[1].fn();
  assert.equal(classes.has(MEMFX_FADE_CLASS), false);

  // setTimer throwing must NOT leave class stuck on element
  const throwingFx = createMemoryFx({
    isOn: () => true,
    setTimer: () => { throw new Error('timer-failed'); },
    now: () => 2000,
  });
  assert.equal(throwingFx.mark('m2', 'recorded'), true);
  assert.equal(throwingFx.paint(el, 'm2'), false);
  assert.equal(classes.has(MEMFX_GAIN_CLASS), false);

  // NaN clock must not create immortal marks
  const nanFx = createMemoryFx({ isOn: () => true, setTimer: () => 1, now: () => Number.NaN });
  assert.equal(nanFx.mark('m3', 'recorded'), false);
});

// ── 5. EGDeskDeskPhoto.sys.mjs ──────────────────────────────────────────────

test('DP-01: registerDeskMemoPhotoEditor/noteDeskMemoPhotoSaved/captureDeskPhoto guard null and readMemo rejects NaN scrollHeight', async () => {
  assert.doesNotThrow(() => registerDeskMemoPhotoEditor(null, null, () => false));
  assert.doesNotThrow(() => noteDeskMemoPhotoSaved(null, null));
  assert.equal(await captureDeskPhoto(null), null);

  // Build minimal valid memo DOM where editor.scrollHeight is NaN (overflow gate must fail closed!)
  const NS = 'http://www.w3.org/1999/xhtml';
  const makeEl = (tag, classes, parent, data = {}) => {
    const set = new Set(classes);
    return {
      namespaceURI: NS,
      localName: tag,
      classList: { contains: c => set.has(c) },
      dataset: data,
      parentElement: parent,
      ownerDocument: null,
      isConnected: true,
      hasAttribute: () => false,
      isContentEditable: false,
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 80 }),
      offsetWidth: 100,
      offsetHeight: 80,
      clientWidth: 100,
      clientHeight: 60,
      compareDocumentPosition: () => 4,
      children: [],
    };
  };
  const plane = makeEl('div', [], null);
  const layer = makeEl('div', [], plane);
  const document = {
    documentURI: 'chrome://browser/content/browser.xhtml',
    activeElement: null,
    getElementById: id => (id === 'egd-canvas-viewport' ? plane : layer),
    createElementNS: () => { throw new Error('should not paint when scrollHeight is NaN'); },
  };
  const window = { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) };
  const root = makeEl('div', ['egd-memo-card', 'egd-canvas-card', 'egd-desk-window'], layer, {
    testid: 'memo-card', deskWindowKind: 'memo', memoId: 'memo-nan',
  });
  const content = makeEl('div', ['egd-memo-card-body'], root);
  const body = makeEl('div', ['egd-memo-body'], content);
  const editor = makeEl('textarea', ['egd-memo-text'], body, { testid: 'memo-text' });
  for (const node of [plane, layer, root, content, body, editor]) node.ownerDocument = document;
  editor.disabled = false;
  editor.readOnly = false;
  editor.scrollTop = 0;
  editor.scrollLeft = 0;
  editor.scrollHeight = Number.NaN; // NaN > clientHeight + 1 is false without Number.isFinite!
  editor.value = 'Saved memo body';
  root._memoRecord = { id: 'memo-nan', revision: 1, text: 'Saved memo body', author: { kind: 'user' } };
  root._deskWindowShell = { root, slots: { content } };

  registerDeskMemoPhotoEditor(root, editor, () => false);
  noteDeskMemoPhotoSaved(root, root._memoRecord);

  const photo = await captureDeskPhoto({
    document,
    window,
    imageReview: true,
    items: [{ root, slot: 0, kind: 'memo', projectionId: null }],
    viewport: { x: 0, y: 0, width: 160, height: 100 },
    isCurrent: () => true,
    authorize: () => true,
  });
  assert.equal(photo, null, 'readMemo must reject NaN scrollHeight instead of bypassing overflow check');
});

// ── 6. EGDeskMemoryShowTalk.sys.mjs ─────────────────────────────────────────

test('MST-01: flow-mode apply() throw keeps status=flow; entries bounded; request guards null/non-array/traps', async () => {
  assert.equal(memoryShowRequest(null), null);
  const run = { status: 'completed', runId: 'r1' };
  assert.equal(memoryShowRequest({ run, thread: { messages: 'bad' }, dm: true, clientThreadId: 't1' }), null);
  assert.equal(memoryShowRequest({ run, thread: { messages: [{ role: 'user', text: { toString: null } }] }, dm: true, clientThreadId: 't1' }), null);
  assert.equal(memoryShowRequest({ run, thread: { messages: [{ role: 'user', text: '보여줘' }] }, dm: true, clientThreadId: '  t1  ' }).clientThreadId, 't1');

  const marker = { version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) };
  const fakeFetch = async url => ({
    ok: true,
    json: async () => (url.includes('binding.json') ? marker : { status: 'flow', apply: true, flow: { nodes: [] } }),
  });
  const flowCtrl = createMemoryShowTalkController({
    fetch: fakeFetch,
    flow: true,
    apply: () => { throw new Error('ui-render-error'); },
  });
  flowCtrl.watch('k-flow');
  await flowCtrl.ensure('k-flow', { message: 'x', clientThreadId: 't1', turn: { runId: 'r1' } });
  assert.deepEqual(flowCtrl.entry('k-flow'), { status: 'flow' }, 'apply throw in flow mode must not reset status to none');

  for (let i = 0; i < 450; i++) flowCtrl.skip(`s${i}`);
  assert.equal(flowCtrl.entry('k-flow'), null, 'entries Map must evict oldest beyond 400');
});

// ── 7. EGDeskBriefingHost.sys.mjs ───────────────────────────────────────────

test('BH-01: BriefingHost guards null/non-array cards/candidates, traps, non-positive rect/memoSeq, and null options', () => {
  assert.deepEqual(canvasBriefingCandidates(null), []);
  const cands = canvasBriefingCandidates([
    { id: 'm1', kind: 'memo', memoSeq: -3, rect: { x: 0, y: 0, width: -10, height: 100 } },
  ]);
  assert.equal(cands.length, 1);
  assert.equal(cands[0].label, '메모 1');
  assert.equal(cands[0].rect, undefined);

  assert.equal(referencedCandidates('report', null), 0);
  assert.equal(referencedCandidates('report about alpha', [null, { label: 'alpha' }]), 1);
  assert.equal(referencedCandidates({ toString: null }, [{ label: 'alpha' }]), 0);

  assert.equal(observeRequest(null), null);
  const req = observeRequest({ mode: 'on', report: 'summary text', candidates: null, request: 'organize' });
  assert.deepEqual(req.candidates, []);
});

// ── 8. EGDeskUnsavedMark.sys.mjs ────────────────────────────────────────────

test('UM-01: applyUnsavedDot clears stale dot attribute and title when textContent becomes empty while want=true', () => {
  const attrs = new Map();
  const mark = {
    textContent: '저장 안 됨',
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: k => attrs.delete(k),
  };
  assert.equal(applyUnsavedDot(mark, true), true);
  assert.equal(attrs.get(UNSAVED_DOT_ATTR), UNSAVED_DOT_BAR);
  assert.equal(attrs.get('title'), '저장 안 됨');

  mark.textContent = '   ';
  assert.equal(applyUnsavedDot(mark, true), false);
  assert.equal(attrs.has(UNSAVED_DOT_ATTR), false, 'stale dot attribute must be cleared');
  assert.equal(attrs.has('title'), false, 'stale title attribute must be cleared');
});

// ── 9. EGDeskJointBoardStructure.sys.mjs ────────────────────────────────────

test('JBS-01: JointBoardStructure sanitizes SVG marker id, guards NaN geometry/nulls, and filters self-loop links', () => {
  const created = [];
  const makeNode = (tag, attrs = {}) => {
    const a = new Map(Object.entries(attrs));
    return {
      tag, attrs: a, dataset: {}, children: [],
      setAttribute: (k, v) => a.set(k, String(v)),
      getAttribute: k => a.get(k) ?? null,
      toggleAttribute: () => {},
      removeAttribute: k => a.delete(k),
      append: (...xs) => created.push(...xs),
      prepend: (...xs) => created.push(...xs),
      insertBefore: () => {},
      remove: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
    };
  };
  const titleBtn = makeNode('button');
  const head = makeNode('div');
  const region = makeNode('section');
  region.querySelector = sel => (sel === '.egd-board-region-title' ? titleBtn : sel === '.egd-board-region-head' ? head : null);
  const cardA = makeNode('div'); cardA.dataset = { projectionId: 'evil") injection', jointLease: 'read' };
  const cardB = makeNode('div'); cardB.dataset = { projectionId: 'evil") injection', jointLease: 'read' };
  const byDom = new Map([['evil") injection', region], ['vA', cardA], ['vB', cardB]]);
  const svgEls = [];
  const doc = {
    getElementById: id => byDom.get(id) || null,
    querySelectorAll: () => [],
    createElementNS: (_ns, tag) => { const n = makeNode(tag); svgEls.push(n); return n; },
  };
  const proj = { id: 'evil") injection', boardId: 'b1', members: [{ sourceId: 'a', viewId: 'vA' }, { sourceId: 'b', viewId: 'vB' }] };
  const board = {
    title: 'Board',
    cards: [{ id: 'a', title: 'A', access: 'read' }, { id: 'b', title: 'B', access: 'read' }],
    links: [{ parent: 'a', child: 'b', kind: 'waits' }],
  };
  const struct = createBoardStructure({
    document: doc,
    el: (tag, attrs) => makeNode(tag, attrs),
    geometry: node => (node === region ? { x: 0, y: 0, width: 300, height: 200 } : { x: 10, y: 60, width: 80, height: 40 }),
    getBoard: () => board,
    byId: () => proj,
    reveal: () => {},
  });
  assert.doesNotThrow(() => struct.draw(null));
  assert.doesNotThrow(() => struct.toggle(null));
  assert.doesNotThrow(() => struct.removed(null));
  assert.equal(struct.toggle(proj), true);
  struct.draw(proj);
  const marker = svgEls.find(e => e.tag === 'marker');
  const connector = svgEls.find(e => e.tag === 'path' && e.getAttribute('marker-end'));
  assert.ok(marker && connector);
  assert.match(marker.getAttribute('id'), /^joint-tip-[A-Za-z0-9_-]+$/);
  assert.equal(connector.getAttribute('marker-end'), `url(#${marker.getAttribute('id')})`);

  // NaN geometry must skip SVG creation cleanly
  svgEls.length = 0;
  const nanStruct = createBoardStructure({
    document: doc,
    el: (tag, attrs) => makeNode(tag, attrs),
    geometry: () => ({ x: 0, y: 0, width: Number.NaN, height: 200 }),
    getBoard: () => board,
    byId: () => proj,
    reveal: () => {},
  });
  nanStruct.toggle(proj);
  nanStruct.draw(proj);
  assert.equal(svgEls.length, 0);

  // boardCardAction(null) and boardMaterials self-loop & null guards
  assert.equal(boardCardAction(null), null);
  const el = (tag, attrs, ...children) => ({ tag, attrs, children: children.filter(c => c != null) });
  const selfLoop = boardMaterials(el, { cards: [{ id: 'a', title: 'A' }], links: [{ parent: 'a', child: 'a', kind: 'waits' }] }, () => el('button', {}));
  assert.equal(JSON.stringify(selfLoop).includes('joint-material-edge'), false);
  assert.equal(boardMaterials(el, null, () => null).children.length, 0);
});

// ── 10. EGDeskDecisionWarmup.sys.mjs ────────────────────────────────────────

test('DW-01: createComposerWarmup rejects NaN/Infinity clocks, invalid minGapMs, null options, and rolls back on sync throw', () => {
  assert.equal(createComposerWarmup(null).note(true), false);

  let posts = 0;
  const nanWarmup = createComposerWarmup({ mode: () => 'on', post: () => { posts += 1; }, now: () => Number.NaN });
  assert.equal(nanWarmup.note(true), false);
  assert.equal(posts, 0);

  // Sync throw on first post must NOT poison throttle for the next valid call at the same timestamp
  let shouldThrow = true;
  let okPosts = 0;
  const retryWarmup = createComposerWarmup({
    mode: () => 'on',
    post: () => {
      if (shouldThrow) throw new Error('sync-failure');
      okPosts += 1;
      return Promise.resolve();
    },
    now: () => 5000,
    minGapMs: 60000,
  });
  assert.equal(retryWarmup.note(true), false);
  shouldThrow = false;
  assert.equal(retryWarmup.note(true), true);
  assert.equal(okPosts, 1);

  // NaN minGapMs must fall back to default 60s throttle instead of firing on every keystroke
  let gapPosts = 0;
  const badGap = createComposerWarmup({ mode: () => 'on', post: () => { gapPosts += 1; }, now: () => 1000, minGapMs: Number.NaN });
  assert.equal(badGap.note(true), true);
  assert.equal(badGap.note(true), false);
  assert.equal(gapPosts, 1);
});

// ── 11. EGDeskJointSpatialAuditView.sys.mjs ─────────────────────────────────

test('JSAV-01: aborted open() does not leak stale anchor and non-array cards/describe do not throw', () => {
  let focused = 0;
  const menuBtn = { isConnected: true, focus: () => { focused += 1; } };
  const region = { querySelector: sel => (sel === '.egd-board-region-menu-button' ? menuBtn : null) };
  const doc = {
    getElementById: id => (id === 'p1' ? region : null),
    documentElement: { append: () => {} },
    elementsFromPoint: () => { throw new Error('abort-audit'); },
  };
  let boardState = { epoch: 1, cards: 'not-an-array' };
  const audit = createJointAudit({
    document: doc,
    el: (tag, attrs, ...children) => ({ tag, attrs, children, addEventListener: () => {}, focus: () => {} }),
    getBoard: () => boardState,
    byId: () => ({ id: 'p1', jointAccess: 1, members: 'not-an-array' }),
    identity: () => 'u1',
    describe: () => null,
  });
  assert.doesNotThrow(() => audit.open('k1'));
  // Now make board valid so readSpatialAudit runs with empty items, then flip epoch during read so open() aborts
  let reads = 0;
  boardState = { epoch: 1, cards: [] };
  const auditAbort = createJointAudit({
    document: doc,
    el: (tag, attrs, ...children) => ({ tag, attrs, children, addEventListener: () => {}, focus: () => {} }),
    getBoard: () => ({ epoch: ++reads === 1 ? 1 : 2, cards: [] }),
    byId: () => ({ id: 'p1', jointAccess: 1, members: [] }),
    identity: () => 'u1',
    describe: () => ['ok'],
  });
  auditAbort.open('k1');
  assert.equal(auditAbort.isOpen(), false);
  auditAbort.close(true);
  assert.equal(focused, 0, 'aborted open must not retain stale anchor for later close(true)');
});

// ── 12. EGDeskJointSpatialLabels.sys.mjs ────────────────────────────────────

test('JSL-01: describeSpatialObservation blocks prototype role leaks and handles null/partial reports', () => {
  assert.deepEqual(describeSpatialObservation(null), ['현재 장면을 확인할 수 없습니다.']);
  const out = describeSpatialObservation({
    status: 'observed',
    items: [{
      slot: 1,
      card: { role: 'toString', viewport: 'full' },
      controls: [{ role: 'constructor', visibility: 'hidden' }],
    }],
  });
  assert.equal(out.some(line => line.includes('[native code]') || line.includes('function ')), false, `prototype leaked: ${out.join(' | ')}`);
  assert.ok(out.includes('자료 1 · 창: 화면 밖.'));
  assert.ok(out.includes('자료 1 · 창: 표시되지 않음.'));
});

// ── 13. egdesk-brief-cli.mjs (CLI-01, CLI-02, CLI-03) ───────────────────────

test('CLI-01: egdesk-brief-cli enforces redirect:error, redacts secrets, and formats object errors without [object Object]', async () => {
  const seenOpts = [];
  const errOut = makeCaptureStream();
  const code = await runBriefCli(['latest', '--port', '39441'], {
    stdout: makeCaptureStream().stream,
    stderr: errOut.stream,
    fetchImpl: async (_url, opts) => {
      seenOpts.push(opts);
      return {
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ error: { code: 'E_LEAK', message: 'Upstream failed with Bearer sk-ant-secret1234567890' } }),
      };
    },
  });
  assert.equal(code, 2);
  assert.equal(seenOpts[0]?.redirect, 'error', 'fetchJson must set redirect: error');
  assert.equal(errOut.text().includes('[object Object]'), false);
  assert.equal(errOut.text().includes('sk-ant-secret1234567890'), false, 'stderr must redact secrets');
  assert.ok(errOut.text().includes('[REDACTED]'));
});

test('CLI-02: setup --install --apply --out refuses symlinks/NUL/non-object JSON and writes atomically 0o600', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-cli02-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const sentinel = path.join(tmp, 'sentinel.json');
  fs.writeFileSync(sentinel, '{"keep":"ORIGINAL-SENTINEL"}\n', 'utf8');
  const liveLink = path.join(tmp, 'live-link.json');
  fs.symlinkSync(sentinel, liveLink);
  const danglingLink = path.join(tmp, 'dangling-link.json');
  fs.symlinkSync(path.join(tmp, 'nonexistent-target.json'), danglingLink);

  for (const link of [liveLink, danglingLink]) {
    const err = makeCaptureStream();
    const code = await runBriefCli(['setup', '--install', '--apply', '--out', link], {
      stdout: makeCaptureStream().stream,
      stderr: err.stream,
    });
    assert.equal(code, 1, `must refuse symlink ${link}`);
    assert.match(err.text(), /symlink|non-regular/i);
  }
  assert.equal(fs.readFileSync(sentinel, 'utf8'), '{"keep":"ORIGINAL-SENTINEL"}\n');
  assert.equal(fs.existsSync(path.join(tmp, 'nonexistent-target.json')), false);

  // NUL byte in --out rejected
  const errNul = makeCaptureStream();
  assert.equal(await runBriefCli(['setup', '--install', '--apply', '--out', `${tmp}/bad\0.json`], {
    stdout: makeCaptureStream().stream,
    stderr: errNul.stream,
  }), 1);

  // Valid-but-non-object JSON aborts safe merge instead of overwriting
  assert.throws(() => buildInstallPlan({ existingText: '[]' }), /JSON object/i);
  assert.throws(() => buildInstallPlan({ existingText: 'null' }), /JSON object/i);

  // Clean write uses mode 0o600
  const goodOut = path.join(tmp, 'mcp.json');
  assert.equal(await runBriefCli(['setup', '--install', '--apply', '--out', goodOut], {
    stdout: makeCaptureStream().stream,
    stderr: makeCaptureStream().stream,
  }), 0);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(goodOut).mode & 0o777, 0o600);
  }
});

test('CLI-03: egdesk-brief-cli blocks dot-dot ID path traversal, proto flags, hex ports, shell injection, and non-object JSON crashes', async () => {
  // Dot-dot traversal must be rejected before fetch is ever called
  let fetchCalled = 0;
  for (const cmd of [['get', '..'], ['dismiss', '..'], ['dismiss', '.'], ['update', '../x', '--title', 't']]) {
    const code = await runBriefCli([...cmd, '--port', '39441'], {
      stdout: makeCaptureStream().stream,
      stderr: makeCaptureStream().stream,
      fetchImpl: async () => { fetchCalled += 1; throw new Error('should not fetch'); },
    });
    assert.equal(code, 1, `${cmd.join(' ')} must fail validation`);
  }
  assert.equal(fetchCalled, 0);

  // Prototype-polluting flag names ignored
  const parsed = parseCliArgs(['present', '--__proto__=evil', '--constructor=bad', '--prototype=bad']);
  assert.equal(Object.hasOwn(parsed.flags, '__proto__'), false);
  assert.equal(Object.hasOwn(parsed.flags, 'constructor'), false);
  assert.equal(Object.hasOwn(parsed.flags, 'prototype'), false);

  // Hex / scientific --port rejected
  for (const badPort of ['0x9932', '3.9218e4']) {
    assert.equal(await runBriefCli(['health', '--port', badPort], {
      stdout: makeCaptureStream().stream,
      stderr: makeCaptureStream().stream,
    }), 1);
  }

  // buildSetupInstructions rejects injected port and shell-escapes $() in paths
  assert.throws(() => buildSetupInstructions({ port: '39218; rm -rf /' }), /Invalid port/i);
  const setup = buildSetupInstructions({ agent: 'claude-code', nodePath: '/tmp/$(id)/node', mcpScriptPath: '/tmp/mcp.mjs' });
  assert.ok(setup.includes('\\$(id)'), 'shell metacharacter $ must be escaped inside double quotes');

  // Non-object JSON from stdin returns exit 1 cleanly instead of crashing with uncaught TypeError
  for (const payload of ['null', '[]', '"str"']) {
    const stdinP = new PassThrough(); stdinP.end(payload);
    assert.equal(await runBriefCli(['present', '--stdin', '--title', 'T', '--dry-run'], {
      stdin: stdinP, stdout: makeCaptureStream().stream, stderr: makeCaptureStream().stream,
    }), 1);
    const stdinU = new PassThrough(); stdinU.end(payload);
    assert.equal(await runBriefCli(['update', 'b-1', '--stdin', '--title', 'T', '--port', '39441'], {
      stdin: stdinU, stdout: makeCaptureStream().stream, stderr: makeCaptureStream().stream,
    }), 1);
  }
});

// ── 14. run-egdesk-windows.mjs (REW-01..03) ─────────────────────────────────

test('REW-01..03: Windows launcher blocks safeDestination traversal, receipt spoofing, NUL paths, token injection, and NaN bounds', async t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egd-rew01-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // safeDestination must reject '..' traversal, '.', trailing slash, and NUL bytes
  for (const bad of [
    `${root}/a/../../escape.txt`,
    `${root}/.`,
    `${root}/sub/`,
    `${root}/bad\0.txt`,
  ]) {
    assert.throws(() => safeDestination(bad, root), /escaped/);
  }

  // validateBridgeReceipt rejects pid<=0, empty startTime, suffix-spoofed entry, and -e injection
  const repoRoot = path.resolve('repo');
  const dataDir = path.resolve('data');
  const profile = path.resolve('profile', 'egdesk-windows-poc');
  const node = path.resolve('Node 24', 'node.exe');
  const entry = path.join(repoRoot, 'helper', 'codex-bridge-server.mjs');
  const baseReceipt = { kind: 'egdesk-normal-windows-bridge-v2', pid: 42, startTime: '2026-12-16T00:00:00Z', repoRoot, dataDir, node, firefoxProfile: profile };
  const baseId = { pid: 42, startTime: baseReceipt.startTime, executable: node, commandLine: `"${node}" "${entry}"` };
  const expected = { root: repoRoot, dataDir, node, profile, entry };
  assert.equal(validateBridgeReceipt(baseReceipt, baseId, expected), true);
  assert.equal(validateBridgeReceipt({ ...baseReceipt, pid: 0 }, { ...baseId, pid: 0 }, expected), false);
  assert.equal(validateBridgeReceipt({ ...baseReceipt, startTime: '' }, { ...baseId, startTime: '' }, expected), false);
  assert.equal(validateBridgeReceipt(baseReceipt, { ...baseId, commandLine: `"${node}" "${entry}.evil.js"` }, expected), false);
  assert.equal(validateBridgeReceipt(baseReceipt, { ...baseId, commandLine: `"${node}" -e "/* ${entry} */ evil()"` }, expected), false);

  // NUL / control-char rejections
  assert.throws(() => normalChildEnvironment({}, { dataDir: 'd', codex: 'c', root: 'r', profile: `${profile}\0evil` }), /profile/);
  assert.throws(() => normalChildEnvironment({}, { dataDir: 'd\0x', codex: 'c', root: 'r', profile }), /launcher paths/);
  assert.throws(() => requestedNormalProfile('not-an-array', profile), /exact dedicated/);
  assert.throws(() => ensureStorage(`${root}/sub/../escape`), /refused/);
  assert.throws(() => ensureStorage(`${root}/bad\0dir`), /refused/);

  // readBridge rejects non-64-hex ontologyToken before calling fetch
  let fetchCalled = 0;
  await assert.rejects(
    readBridge({ expectedOntologyProfileId: 'a'.repeat(64), ontologyToken: 'bad\r\nX-Inject: 1', expectedBuildHash: 'b'.repeat(64) },
      { fetchImpl: async () => { fetchCalled += 1; throw new Error('should not fetch'); } }),
    /profile binding is required/,
  );
  assert.equal(fetchCalled, 0);

  // waitForHealthyBridge rejects Infinity/NaN timeoutMs
  await assert.rejects(
    waitForHealthyBridge({ binding: { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }, expectedBuildHash: 'c'.repeat(64), verifyOwner: () => true, timeoutMs: Number.POSITIVE_INFINITY }),
    /finite/,
  );

  // superviseBridge guards NaN maxRestarts & NaN delay instead of infinite-looping
  let runs = 0;
  const waits = [];
  const sup = superviseBridge({
    start: async () => { runs += 1; return 1; },
    maxRestarts: Number.NaN,
    delay: () => Number.NaN,
    pause: async ms => { waits.push(ms); },
  });
  const res = await sup.done;
  assert.equal(res.status, 'gave-up');
  assert.equal(runs, 9);
  assert.ok(waits.every(w => Number.isFinite(w) && w >= 0));
});

// ── 15. egdesk-dev-board.mjs (EDB-01..03) ───────────────────────────────────

test('EDB-01..03: egdesk-dev-board blocks SSRF ports, redirects, direct live-port bypass, symlinks, dup-card sameSet, proto lookup, and bad Marionette frames', async t => {
  // SSRF port string rejected inside bridgeGet/request
  await assert.rejects(bridgeGet('39218@evil.com#', '/health'), /포트/);

  // HTTP 302 redirect rejected (redirect: 'error')
  const redirSrv = http.createServer((_req, res) => {
    res.writeHead(302, { Location: 'http://127.0.0.1:1/secret' });
    res.end();
  });
  await new Promise(resolve => redirSrv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => redirSrv.close(resolve)));
  await assert.rejects(bridgeGet(redirSrv.address().port, '/health'));

  // Direct runApply/runRevert enforce LIVE_BRIDGE_PORT (--allow-live) and boardId traversal guards
  const liveLines = [];
  assert.equal((await runApply({ port: LIVE_BRIDGE_PORT, allowLive: false, boardId: DEFAULT_BOARD_ID, title: DEFAULT_TITLE }, l => liveLines.push(l))).exitCode, 1);
  assert.ok(liveLines.some(l => l.includes('--allow-live')));
  assert.equal((await runRevert({ port: 39441, boardId: '../../../evil', revert: true }, () => {})).exitCode, 1);

  // parseArgs rejects hex port and NUL paths
  assert.ok(parseDevBoardArgs(['--port', '0x9932']).errors.length > 0);
  assert.ok(parseDevBoardArgs(['--port', '39441', '--project-root', '/tmp/a\0b']).errors.length > 0);
  assert.ok(parseDevBoardArgs(['--port', '39441', '--state-file', '/tmp/a\0b']).errors.length > 0);

  // checkApplied sameSet must NOT pass on 3 duplicates of 1 card
  const dupFacts = {
    boards: [{ boardId: DEFAULT_BOARD_ID, title: DEFAULT_TITLE, headRevision: 1 }],
    target: {
      head: {
        body: {
          agenda: { id: DEFAULT_BOARD_ID, title: DEFAULT_TITLE, memberCardIds: [DEV_CARD_IDS[0], DEV_CARD_IDS[0], DEV_CARD_IDS[0]] },
          cards: [{ id: DEV_CARD_IDS[0], type: 'file' }, { id: DEV_CARD_IDS[0], type: 'file' }, { id: DEV_CARD_IDS[0], type: 'file' }],
        },
      },
    },
    desk: { state: { cards: [], boardProjections: { projections: {} } } },
  };
  const checks = checkApplied({ facts: dupFacts, options: { boardId: DEFAULT_BOARD_ID, title: DEFAULT_TITLE, memberIds: [...DEV_CARD_IDS] } });
  const cardCheck = checks.find(c => c.name === '보드 본문의 구성 카드 3장');
  assert.equal(cardCheck.ok, false, 'duplicate card IDs must not satisfy sameSet');

  // deskAgendaBefore ignores prototype key 'toString'
  const protoAgenda = deskAgendaBefore({ state: { desk: { activeAgendaId: 'a1' }, boardProjections: { projections: {}, activeProjectionId: 'toString' } } });
  assert.equal(protoAgenda.projectionBoardId, null);

  // devBoardWindowRevert escapes quotes in projectionId selectors
  const seenSelectors = [];
  const weirdId = 'board-"quoted"';
  const fakeWin = {
    setTimeout: (fn) => { fn(); return 1; },
    document: {
      activeElement: null,
      getElementById: id => (id === DEV_CARD_IDS[0] ? {
        dataset: { projectionId: 'p-cur' },
        querySelector: () => ({ click() {} }),
      } : null),
      querySelector: sel => {
        seenSelectors.push(sel);
        if (sel === '.egd-board-menu-view') return { querySelector: q => { seenSelectors.push(q); return null; } };
        return null;
      },
    },
    __egdesk: {
      state: {
        boards: {
          projections: {
            'p-cur': { id: 'p-cur', boardId: DEFAULT_BOARD_ID, members: [{ viewId: DEV_CARD_IDS[0] }] },
            [weirdId]: { id: weirdId, boardId: SOURCE_BOARD_ID, members: [] },
          },
          activeProjectionId: 'p-cur',
        },
        agenda: { activeAgendaId: DEFAULT_BOARD_ID },
      },
      agenda: { list: () => [], delete: async () => true, markOpened: () => true, markClosed: () => true },
      boards: { save: () => true, close: async () => true },
      deskSession: { persist: () => {} },
    },
  };
  await devBoardWindowRevert({
    boardId: DEFAULT_BOARD_ID,
    restore: [{ id: DEV_CARD_IDS[0], boardId: SOURCE_BOARD_ID }],
    previousActive: { id: SOURCE_BOARD_ID, closed: false, projectionBoardId: SOURCE_BOARD_ID },
  }, { win: fakeWin });
  assert.ok(seenSelectors.some(s => s.includes('board-\\"quoted\\"')), `selector must escape quotes: ${seenSelectors.join(' | ')}`);

  // Symlink stateFile refused in runApply (writeState)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-edb-sym-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const targetFile = path.join(tmp, 'target.json');
  fs.writeFileSync(targetFile, 'KEEP-ME', 'utf8');
  const symState = path.join(tmp, 'state-link.json');
  fs.symlinkSync(targetFile, symState);
  const okBridge = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/health') return res.end(JSON.stringify({ ok: true, deskStorageReady: true }));
    if (req.url === '/v1/boards') return res.end(JSON.stringify({ boards: [] }));
    if (req.url === '/v1/desk/current') return res.end(JSON.stringify({
      generation: 1, cardCount: 3, shapeCount: 0,
      state: { cards: DEV_CARD_IDS.map(id => ({ id, type: 'file' })), desk: { activeAgendaId: SOURCE_BOARD_ID }, boardProjections: { projections: {} } },
    }));
    res.end('{}');
  });
  await new Promise(resolve => okBridge.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => okBridge.close(resolve)));
  await assert.rejects(
    runApply({ ...parseDevBoardArgs(['--port', String(okBridge.address().port), '--apply', '--state-file', symState]) }, () => {}),
    /심볼릭 링크/,
  );
  assert.equal(fs.readFileSync(targetFile, 'utf8'), 'KEEP-ME');

  // Marionette rejects malformed length/JSON frames cleanly without crashing Node
  const badMario = net.createServer(sock => {
    sock.write('abc:not-a-valid-frame');
    sock.end();
  });
  await new Promise(resolve => badMario.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => badMario.close(resolve)));
  await assert.rejects(marionetteCall(badMario.address().port, () => ({}), {}), /Marionette/);
});
