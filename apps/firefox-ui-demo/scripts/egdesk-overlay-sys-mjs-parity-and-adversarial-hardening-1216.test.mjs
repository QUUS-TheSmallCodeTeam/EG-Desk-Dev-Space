// 임시 이름(승인 대기): overlay/resources/EGDesk*.sys.mjs Node<->Overlay 보안 패리티 및 적대적 엣지케이스 회귀 시험 (Round 20261216)
import assert from 'node:assert/strict';
import test from 'node:test';

import * as OverlayErr from '../overlay/resources/EGDeskErrorText.sys.mjs';
import * as HelperErr from '../helper/egdesk-error-text.mjs';
import * as BriefSchema from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import * as ProfileTransferView from '../overlay/resources/EGDeskProfileTransferView.sys.mjs';
import * as ProcedureView from '../overlay/resources/EGDeskProcedureView.sys.mjs';
import * as ChatChangeReview from '../overlay/resources/EGDeskChatChangeReview.sys.mjs';
import * as ChatStatusView from '../overlay/resources/EGDeskChatStatusView.sys.mjs';
import * as CompositionChoice from '../overlay/resources/EGDeskCompositionChoice.sys.mjs';
import * as ClaudeBrowserSend from '../overlay/resources/EGDeskClaudeBrowserSend.sys.mjs';
import * as BoardConsent from '../overlay/resources/EGDeskBoardConsent.sys.mjs';
import * as InsecureHead from '../overlay/resources/EGDeskInsecureHead.sys.mjs';
import * as CameraFocus from '../overlay/resources/EGDeskCameraFocus.sys.mjs';
import * as ArrangeGap from '../overlay/resources/EGDeskArrangeGap.sys.mjs';
import * as LooseGrid from '../overlay/resources/EGDeskLooseGrid.sys.mjs';
import * as SpatialAudit from '../overlay/resources/EGDeskSpatialAudit.sys.mjs';
import * as LayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as SystemTimer from '../overlay/resources/EGDeskSystemTimer.sys.mjs';
import * as LoadShape from '../overlay/resources/EGDeskLoadShape.sys.mjs';
import * as ShowByTalk from '../overlay/resources/EGDeskShowByTalk.sys.mjs';
import * as ChatFrame from '../overlay/resources/EGDeskChatFrame.sys.mjs';

function makeThrowingProxy() {
  return new Proxy({}, {
    get() { throw new Error('getter trap'); },
    has() { throw new Error('has trap'); },
    ownKeys() { throw new Error('ownKeys trap'); },
  });
}

function makeRevokedProxy() {
  const { proxy, revoke } = Proxy.revocable({ message: 'x', title: 'y' }, {});
  revoke();
  return proxy;
}

function makeMinimalDoc() {
  class FakeEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.className = '';
      this.textContent = '';
      this.title = '';
      this.type = '';
      this.disabled = false;
      this.open = false;
      this.isConnected = true;
      this.attrs = new Map();
      this.children = [];
      this.listeners = new Map();
      this.parentNode = null;
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === 'object') n.parentNode = this;
        this.children.push(n);
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c && typeof c.contains === 'function' && c.contains(target));
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    querySelector() { return null; }
    allText() {
      let out = this.textContent || '';
      for (const c of this.children) {
        if (typeof c === 'string') out += c;
        else if (c && typeof c.allText === 'function') out += '\n' + c.allText();
      }
      return out;
    }
  }
  return { createElement: (tag) => new FakeEl(tag) };
}

function allStringsWellFormed(val, seen = new WeakSet()) {
  if (typeof val === 'string') return val.isWellFormed();
  if (!val || typeof val !== 'object' || seen.has(val)) return true;
  seen.add(val);
  if (Array.isArray(val)) return val.every((x) => allStringsWellFormed(x, seen));
  for (const k of Object.keys(val)) {
    if (!allStringsWellFormed(val[k], seen)) return false;
  }
  return true;
}

test('Stack 1 EGDeskErrorText: cause/AggregateError bounds, proxy/getter safety, surrogates, case-folded & Korean NFD redaction, Gate 120 non-FP, and helper parity', () => {
  // Cause traversal & cycle protection
  assert.equal(OverlayErr.extractErrorText({ cause: new Error('inner reason') }), 'inner reason');
  const cyc = {};
  cyc.cause = cyc;
  assert.equal(OverlayErr.extractErrorText(cyc), '');

  // Bounded 10,000-element AggregateError scan + redaction
  const arr = new Array(10000).fill(null);
  arr[3] = new Error('auth failed AIzaSyD1234567890abcdefghijk');
  const aggOut = OverlayErr.extractErrorText({ errors: arr });
  assert.ok(aggOut.includes('auth failed'));
  assert.equal(aggOut.includes('AIzaSyD1234567890abcdefghijk'), false);
  const arrLate = new Array(10000).fill(null);
  arrLate[9999] = new Error('unreachable beyond cap');
  assert.equal(OverlayErr.extractErrorText({ errors: arrLate }), '');

  // Throwing getters, revoked Proxy, lone surrogates
  assert.equal(OverlayErr.extractErrorText(makeThrowingProxy()), '');
  assert.equal(OverlayErr.extractErrorText(makeRevokedProxy()), '');
  assert.equal(OverlayErr.extractErrorCode(makeThrowingProxy()), '');
  assert.equal(OverlayErr.extractErrorCode(makeRevokedProxy()), '');
  assert.equal(OverlayErr.extractErrorText('err \uD800 tail \uDC00').isWellFormed(), true);

  // Extended secrets (case-folded AIza/sk-/ya29, Cookie, Korean NFC/NFD, control-char smuggling)
  const nfdPw = '비밀번호'.normalize('NFD');
  for (const [input, leaked] of [
    ['AIzaSyD1234567890abcdefghijk', 'AIzaSyD1234567890abcdefghijk'],
    ['aizaSyD1234567890abcdefghijk', 'aizaSyD1234567890abcdefghijk'],
    ['sk-proj-1234567890abcdef', 'sk-proj-1234567890abcdef'],
    ['SK-PROJ-1234567890ABCDEF', 'SK-PROJ-1234567890ABCDEF'],
    ['ya29.a0AfH6SMC1234567890abcdef', 'ya29.a0AfH6SMC1234567890abcdef'],
    ['YA29.A0AFH6SMC1234567890ABCDEF', 'YA29.A0AFH6SMC1234567890ABCDEF'],
    ['Cookie: session_id=supersecret123', 'supersecret123'],
    ['Set-Cookie: sid=topsecret999', 'topsecret999'],
    [`${nfdPw}: myPass999`, 'myPass999'],
    ['비밀번호: myPass888', 'myPass888'],
    ['sk-\x00proj-1234567890abcdef', '1234567890abcdef'],
  ]) {
    const out = OverlayErr.extractErrorText(input);
    assert.equal(out.includes(leaked), false, `secret leaked for ${input}: ${out}`);
  }

  // Gate 120 non-FP & helper parity
  assert.equal(OverlayErr.extractErrorText('13,579토큰: PG'), '13,579토큰: PG');
  assert.equal(OverlayErr.extractErrorText('10만토큰: 완료'), '10만토큰: 완료');
  assert.equal(OverlayErr.extractErrorText('5k토큰: ok'), '5k토큰: ok');
  for (const sample of ['normal error', '[object Object]', new Error('boom'), { code: 'E_OK' }, null, undefined]) {
    assert.equal(OverlayErr.extractErrorText(sample), HelperErr.extractErrorText(sample));
  }
});

test('Stack 1 EGDeskBriefSchema: secret parity, Gate 120 non-FP, URL/host bypasses, lone/split surrogates, proxy/getter & NaN/Infinity hardening', () => {
  const nfdPw = '비밀번호'.normalize('NFD');
  for (const secret of [
    'key AIzaSyD1234567890abcdefghijk',
    'key aizaSyD1234567890abcdefghijk',
    'tok ya29.a0AfH6SMC1234567890abcdef',
    'tok YA29.A0AFH6SMC1234567890ABCDEF',
    'ref 1//0g1234567890abcdefghijk',
    'key sk-1234567890abcdef',
    'key SK-1234567890ABCDEF',
    'Cookie: sid=abc123456',
    `${nfdPw}: topsecret1`,
    '비밀번호: topsecret2',
  ]) {
    assert.notEqual(BriefSchema.detectApprovalReceiptJargon(secret), null, `missed secret: ${secret}`);
  }
  assert.equal(BriefSchema.detectApprovalReceiptJargon('13,579토큰: PG'), null);
  assert.equal(BriefSchema.detectApprovalReceiptJargon('10만토큰: 완료'), null);

  // sanitizeCanvasContext secret parity + URL/host bypasses + Gate 120 non-FP + valid credential-stripping URL
  const ctx = BriefSchema.sanitizeCanvasContext({
    board: { id: 'b1', title: `Board ya29.a0AfH6SMC1234567890abcdef ${nfdPw}: p4ssw0rd 13,579토큰: PG` },
    cards: [
      { cardId: 'c1', kind: 'browser', title: 'Card aizaSyD1234567890abcdefghijk', url: 'javascript:alert(1)' },
      { cardId: 'c2', kind: 'browser', title: 'Cookie: sid=xyz999', host: 'data:text/html,<script>1</script>' },
      { cardId: 'c3', kind: 'browser', title: 'Vbs Card', host: 'vbscript:msgbox(1)' },
      { cardId: 'c4', kind: 'browser', title: 'Userinfo Host', host: 'admin:secret@evil.com/path' },
      { cardId: 'c5', kind: 'browser', title: 'Valid Host 10만토큰: 완료', host: 'github.com:443/org' },
      { cardId: 'c6', kind: 'browser', title: 'Full URL', url: 'https://user:pass@docs.example.com/private?token=1' },
    ],
  });
  assert.equal(ctx.board.title.includes('ya29.a0AfH6SMC1234567890abcdef'), false);
  assert.equal(ctx.board.title.includes('p4ssw0rd'), false);
  assert.equal(ctx.board.title.includes('13,579토큰: PG'), true);
  assert.equal(ctx.cards[0].title.includes('aizaSyD1234567890abcdefghijk'), false);
  assert.equal(ctx.cards[1].title.includes('xyz999'), false);
  assert.equal(ctx.cards[0].host, undefined);
  assert.equal(ctx.cards[1].host, undefined);
  assert.equal(ctx.cards[2].host, undefined);
  assert.equal(ctx.cards[3].host, undefined);
  assert.equal(ctx.cards[4].host, 'github.com');
  assert.equal(ctx.cards[4].title.includes('10만토큰: 완료'), true);
  assert.equal(ctx.cards[5].host, 'docs.example.com');

  // Lone & split UTF-16 surrogates
  const v = BriefSchema.validateVisualBrief({
    title: 'a'.repeat(139) + '😀' + 'tail',
    blocks: [{ type: 'callout', body: 'hi \uD800 world \uDC00' }],
    userNotes: [{ nodeId: 'n1', text: 'note \uD83D ' + 'b'.repeat(495) + '😀' }],
  });
  assert.equal(v.ok, true);
  assert.equal(allStringsWellFormed(v), true);
  assert.equal(BriefSchema.sanitizeBriefUserNoteText('x'.repeat(9) + '😀', 10).isWellFormed(), true);
  const md = BriefSchema.markdownToVisualBrief('# Hi \uD800\n\nBody \uDC00');
  assert.equal(md.ok && allStringsWellFormed(md), true);

  // Throwing getters, revoked Proxy, null options, prototype pollution, URL ctrl-char & NaN/Infinity
  assert.equal(BriefSchema.validateVisualBrief(makeThrowingProxy()).ok, false);
  assert.equal(BriefSchema.validateVisualBrief(makeRevokedProxy()).ok, false);
  assert.equal(BriefSchema.validateVisualBrief({ title: 'T', blocks: [{ type: 'callout', body: 'ok' }] }, null).ok, true);
  assert.equal(BriefSchema.sanitizeCanvasContext(makeThrowingProxy()).available, false);
  assert.deepEqual(BriefSchema.normalizeBriefUserNotes([makeThrowingProxy()]), []);
  assert.equal(BriefSchema.detectApprovalReceiptJargon(makeThrowingProxy()), null);
  assert.ok(BriefSchema.summarizeVisualBrief({ blocks: [null] }));
  assert.equal(typeof BriefSchema.briefToMarkdown({ title: 'T', blocks: [{ type: 'metrics', items: [{ label: Object.create(null), value: '1' }] }] }), 'string');

  assert.equal(BriefSchema.validateVisualBrief({
    title: 'U',
    blocks: [{ type: 'actions', items: [{ type: 'open-url', label: 'x', url: 'ht\ttps://example.com' }] }],
  }).ok, false);
  assert.equal(BriefSchema.validateVisualBrief({
    title: 'S',
    blocks: [{ type: 'spotlight', targets: [{ urlMatch: 'javascript:alert(1)' }] }],
  }).ok, false);
  assert.equal(BriefSchema.validateVisualBrief({
    title: 'B',
    blocks: [{ type: 'bar-chart', max: 1e308, items: [{ label: 'A', value: 1e308 }] }],
  }).ok, false);
  assert.equal(BriefSchema.validateVisualBrief({
    title: 'R',
    blocks: [{ type: 'spotlight', targets: [{ canvasRect: { x: 0, y: 0, width: 0.01, height: 0.01 } }] }],
  }).ok, false);
  assert.equal(BriefSchema.generateBriefId(NaN).includes('NaN'), false);

  const protoPayload = JSON.parse('{"__proto__":{"egdBriefPolluted":true},"title":"Safe","blocks":[{"type":"callout","body":"ok"}]}');
  assert.equal(BriefSchema.validateVisualBrief(protoPayload).ok, true);
  assert.equal(({}).egdBriefPolluted, undefined);
});

test('Stack 2 UI/Trust modules: ProfileTransferView, ProcedureView, ChatChangeReview, ChatStatusView, CompositionChoice, ClaudeBrowserSend, BoardConsent, InsecureHead', async () => {
  // EGDeskProfileTransferView
  const doc = makeMinimalDoc();
  const view = ProfileTransferView.createEGDeskProfileTransferView({ document: doc });
  const cyc = {}; cyc.self = cyc;
  assert.doesNotThrow(() => view.update(null));
  assert.doesNotThrow(() => view.update({
    state: {
      binding: 1,
      status: 'preview',
      operation: 'export',
      profileId: 'agent-1',
      revision: Symbol('rev'),
      message: 'msg \uD800 ok',
      body: { name: 'A\uD800', role: 'R', instructions: 'I\uDC00', model: { engine: cyc, big: 42n }, toolCeiling: { extra: cyc } },
      preview: { unknownFields: [], unmappedTools: [], adjusted: [] },
    },
    actions: { binding: 1 },
  }));
  assert.equal(view.element.allText().isWellFormed(), true);
  assert.doesNotThrow(() => view.update({ state: makeThrowingProxy(), actions: makeThrowingProxy(), exportTarget: makeThrowingProxy() }));

  // EGDeskProcedureView (unpinned lines 314..397)
  assert.equal(ProcedureView.TALK_COPY.askRemove('MyProc', 1, 'toString').includes('function'), false);
  assert.equal(ProcedureView.TALK_COPY.askConfirmOff('MyProc', 1, 'constructor').includes('function'), false);
  assert.equal(ProcedureView.procedureTalkRequest(null), null);
  assert.equal(ProcedureView.procedureTalkRequest({ run: { status: 'completed', conversationId: 'c', runId: 'r' }, messages: 'bad', clientThreadId: 't1' }), null);
  assert.equal(ProcedureView.procedureTalkRequest({ run: { status: 'completed', conversationId: 'c', runId: 'r' }, messages: [{ role: 'user', text: Object.create(null) }], clientThreadId: 't1' }), null);
  const talkReq = ProcedureView.procedureTalkRequest({ run: { status: 'completed', conversationId: 'c', runId: 'r' }, messages: [{ role: 'user', text: 'run \uD800 now' }], clientThreadId: 't1' });
  assert.equal(talkReq.message.isWellFormed(), true);
  let calls = 0;
  let clockVal = NaN;
  const ctl = ProcedureView.createProcedureTalkController({
    request: async () => { calls++; if (calls === 1) throw new Error('net'); return { receipts: [{ answerId: 'a1', text: 'ok' }] }; },
    now: () => clockVal,
  });
  await ctl.loadReceipts('conv-1');
  clockVal = Date.now() + ProcedureView.RECEIPT_RETRY_MS + 1000;
  await ctl.loadReceipts('conv-1');
  assert.equal(calls, 2);
  assert.doesNotThrow(() => ProcedureView.createProcedureTalkController(null));

  // EGDeskChatChangeReview
  assert.throws(() => ChatChangeReview.createChatChangeReview(null), /Chat change review requires/);
  const reviewDoc = makeMinimalDoc();
  const boundaryDiff = 'x'.repeat(39999) + '😀' + 'rest';
  const review = ChatChangeReview.createChatChangeReview({
    document: reviewDoc,
    isCurrent: () => true,
    fetchRunChanges: async (t) => ({
      protocolVersion: 1,
      conversationId: t.conversationId,
      runId: t.runId,
      retained: true,
      items: [{ itemId: t.itemId, status: 'completed', files: [{ path: 'a.txt', kind: 'update', diff: boundaryDiff }] }],
    }),
  });
  assert.equal(review.renderApproval(makeThrowingProxy()).getAttribute('data-state'), 'unavailable');
  assert.equal(review.renderApproval({ conversationId: 'c\r\n1', runId: 'r1', itemId: 'i1' }).getAttribute('data-state'), 'unavailable');
  const okNode = review.renderActivity({ conversationId: 'c1', runId: 'r1', itemId: 'i1' });
  const details = okNode.children[0];
  details.open = true;
  for (const fn of details.listeners.get('toggle') || []) await fn();
  assert.equal(okNode.allText().isWellFormed(), true);

  // EGDeskChatStatusView
  const nfdPw = '비밀번호'.normalize('NFD');
  const ask = ChatStatusView.waitingAsk({
    pendingApprovals: [{ id: 'a1', status: 'pending', command: `curl -H "Authorization: Bearer sk-secret1234567890" -H "Cookie: sid=topsecret" ${nfdPw}: p4ss \x1b[31m\uD800` }],
  });
  assert.equal(ask.detail.includes('sk-secret1234567890'), false);
  assert.equal(ask.detail.includes('topsecret'), false);
  assert.equal(ask.detail.includes('p4ss'), false);
  assert.equal(ask.detail.includes('\x1b'), false);
  assert.equal(ask.detail.isWellFormed(), true);
  assert.equal(ChatStatusView.waitingAsk({ pendingApprovals: [{ id: 'a2', status: 'pending', reason: '13,579토큰: PG' }] }).detail, '13,579토큰: PG');
  assert.equal(ChatStatusView.statusRowQuiet(null), true);
  assert.equal(ChatStatusView.statusRowRest(null), '');
  assert.equal(ChatStatusView.localHistoryOnlyRest(null), null);
  assert.equal(ChatStatusView.taskAttention(null).open, false);
  assert.equal(ChatStatusView.waitingAsk(makeThrowingProxy()), null);

  // EGDeskCompositionChoice
  const hugeScene = {
    ready: true,
    viewport: { x: 0, y: 0, width: 1280, height: 720 },
    camera: { x: 0, y: 0, zoom: 1 },
    cards: [
      { id: 'a', rect: { x: 0, y: 0, width: 1e200, height: 1e200 }, movable: true, pinned: false },
      { id: 'b', rect: { x: 0, y: 0, width: 1e200, height: 1e200 }, movable: true, pinned: false },
    ],
  };
  assert.equal(CompositionChoice.describeComposition(hugeScene, ['a', 'b'], 'a').density, 'sparse');
  assert.deepEqual(CompositionChoice.overallPlans(makeThrowingProxy(), ['a'], 'a'), {});

  // EGDeskClaudeBrowserSend
  assert.equal(ClaudeBrowserSend.claudeBrowserSendPlan(null).refuse, false);
  assert.equal(ClaudeBrowserSend.claudeBrowserSendPlan({
    engineId: 'claude',
    capable: true,
    briefingInputs: NaN,
    selectedInputs: [{ kind: 'browser', selectedByUser: true, browserToolPermission: 'interact' }],
  }).refuse, true);
  assert.equal(ClaudeBrowserSend.antigravityLiveBrowserCapable(makeThrowingProxy()), false);
  assert.equal(ClaudeBrowserSend.antigravityLiveRoomAccountKey(makeThrowingProxy(), makeThrowingProxy()), null);

  // EGDeskBoardConsent
  const consentRes = BoardConsent.setConsentFeature({ agenda: {} }, 'nunchiBrowser', true, NaN);
  assert.equal(consentRes.changed, true);
  assert.equal(Number.isSafeInteger(consentRes.body.agenda.consent.grantedAt) && consentRes.body.agenda.consent.grantedAt > 0, true);
  assert.equal(BoardConsent.boardConsentEnabled(makeThrowingProxy()), false);
  assert.equal(BoardConsent.boardConsentAllows(makeThrowingProxy(), 'nunchiBrowser'), false);

  // EGDeskInsecureHead
  assert.equal(InsecureHead.insecureHeadWanted(null), false);
  const el = doc.createElement('span');
  assert.equal(InsecureHead.applyInsecureHead(el, true, null), false);
  assert.equal(InsecureHead.applyInsecureHead(el, true, { label: {}, makeIcon: () => doc.createElement('span'), makeText: () => doc.createElement('span') }), false);
  assert.equal(el.getAttribute('aria-label'), null);
});

test('Stack 3 Geometry/Layout/Timer/Presentation modules: CameraFocus, ArrangeGap, LooseGrid, SpatialAudit, LayerStack, SystemTimer, LoadShape, ShowByTalk, ChatFrame', async () => {
  // EGDeskCameraFocus
  const rect = CameraFocus.extractWorldRectFromCardRect({
    left: Object.create(null),
    top: Symbol('y'),
    width: { toString() { throw new Error('trap'); } },
    height: NaN,
  });
  assert.deepEqual(rect, { x: 0, y: 0, width: 1, height: 1 });
  const pose = CameraFocus.computeCameraFocusPose(
    { x: 1e308, y: 1e308, width: 100, height: 100 },
    { left: 0, top: 0, width: 1280, height: 720 },
  );
  assert.ok([pose.pan.x, pose.pan.y, pose.zoom].every(Number.isFinite) && pose.zoom > 0);
  const zoomOut = CameraFocus.computeZoomOutStepCamera({
    currentCamera: { zoom: 1e-320, pan: { x: 100, y: 100 } },
    minZoom: 1e-320,
    focusZoom: 1,
    viewport: { width: 1280, height: 720 },
  });
  assert.ok([zoomOut.pan.x, zoomOut.pan.y, zoomOut.zoom].every(Number.isFinite) && zoomOut.zoom > 0);
  assert.equal(CameraFocus.applyCardRectIfChanged({ style: {} }, 42), false);
  assert.equal(CameraFocus.shouldUseCameraOnlyFocus(null), false);
  assert.doesNotThrow(() => CameraFocus.applyChromeBarTopClearance({ left: 0, top: 0, width: 800, height: 600 }, null));
  assert.doesNotThrow(() => CameraFocus.computeZoomOutStepCamera(null));
  assert.doesNotThrow(() => CameraFocus.computeZoomExitTargetCamera(null));
  assert.doesNotThrow(() => CameraFocus.syncCameraFocusClasses(null));

  // EGDeskArrangeGap
  assert.equal(ArrangeGap.arrangeGapWorld(24, 0.5, NaN), 48);
  assert.equal(ArrangeGap.arrangeGapWorld(24, 0.5, Infinity), 48);
  const grown = ArrangeGap.growOccupied([{ x: 0, y: 0, width: 100, height: 100 }], Infinity);
  assert.deepEqual(grown[0], { x: 0, y: 0, width: 100, height: 100 });

  // EGDeskLooseGrid
  assert.deepEqual(LooseGrid.looseTileRect(null), { x: 0, y: 0, width: 0, height: 0 });
  assert.deepEqual(LooseGrid.looseTileRect({ x: NaN, y: Infinity, width: -10, height: NaN }), { x: 0, y: 0, width: 0, height: 0 });
  assert.deepEqual(LooseGrid.looseTileRect({ x: 10, y: 20, width: 400, height: 300 }), { x: 18, y: 28, width: 384, height: 284 });

  // EGDeskSpatialAudit
  assert.equal(SpatialAudit.intersectSpatialRects(
    { left: -Infinity, top: 0, right: Infinity, bottom: 100 },
    { left: -Infinity, top: 0, right: Infinity, bottom: 100 },
  ), null);
  assert.deepEqual(SpatialAudit.intersectSpatialRects(
    { left: 10, top: 10, right: 50, bottom: 50 },
    { left: -Infinity, top: 20, right: Infinity, bottom: 40 },
  ), { left: 10, top: 20, right: 50, bottom: 40 });
  assert.deepEqual(SpatialAudit.spatialSamplePoints({ left: -Infinity, top: 0, right: Infinity, bottom: 100 }), []);
  assert.equal(SpatialAudit.spatialSamplePoints({ left: -1e308, top: 0, right: 1e308, bottom: 100 }).every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), true);
  assert.equal(SpatialAudit.readSpatialAudit(null).status, 'stale');
  assert.equal(SpatialAudit.readSpatialAudit({ document: makeThrowingProxy(), items: [], isCurrent: () => true }).status, 'unknown');

  // EGDeskLayerStack
  assert.equal(LayerStack.escapeRoute(null).act, false);
  const stack = LayerStack.createLayerStack(null);
  assert.equal(stack.push(makeThrowingProxy()), null);
  stack.push({ id: 'm1', kind: 'menu', dismissOnPointerOutside: true, dismiss() {} });
  assert.equal(stack.handleEscape(makeThrowingProxy()).handled, false);
  assert.equal(stack.handlePointerDown(makeThrowingProxy()).handled, false);

  // EGDeskSystemTimer
  assert.equal(SystemTimer.systemTimers(makeThrowingProxy()), null);
  assert.throws(() => SystemTimer.setSystemTimeout('alert(1)', 10), TypeError);
  const t1 = SystemTimer.setSystemTimeout(() => {}, Infinity);
  const t2 = SystemTimer.setSystemTimeout(() => {}, NaN);
  const t3 = SystemTimer.setSystemTimeout(() => {}, -10);
  SystemTimer.clearSystemTimeout(t1);
  SystemTimer.clearSystemTimeout(t2);
  SystemTimer.clearSystemTimeout(t3);

  // EGDeskLoadShape
  const wrappedNull = LoadShape.watchRequest(async () => 'ok', null);
  assert.equal(await wrappedNull('state'), 'ok');
  const wrappedPrim = LoadShape.watchRequest(async () => 'ok', { designOn: () => true, statusNode: () => 'primitive' });
  assert.equal(await wrappedPrim('state'), 'ok');

  // EGDeskShowByTalk
  assert.deepEqual(ShowByTalk.showTalkCards(null), []);
  assert.equal(ShowByTalk.showTalkRequest(null), null);
  assert.equal(ShowByTalk.showTalkRequest({ run: { status: 'completed', runId: 'r1' }, thread: { messages: 'bad' }, dm: true, clientThreadId: 't1', cards: [{ id: 'c1' }] }), null);
  assert.equal(ShowByTalk.showTalkRequest({ run: { status: 'completed', runId: 'r1' }, thread: { messages: [{ role: 'user', text: Object.create(null) }] }, dm: true, clientThreadId: 't1', cards: [{ id: 'c1' }] }), null);
  assert.equal(ShowByTalk.showTalkRequest({ run: { status: 'completed', runId: 'r1' }, thread: { messages: [{ role: 'user', text: 'show \uD800 card' }] }, dm: true, clientThreadId: 't1', cards: [{ id: 'c1' }] }).message.isWellFormed(), true);
  assert.equal(ShowByTalk.showTalkPlan({ rect: {}, safe: {}, pan: { x: NaN, y: 0 }, zoom: 0, revealRectPan: () => { throw new Error('boom'); } }).moved, false);
  assert.doesNotThrow(() => ShowByTalk.createShowByTalkController(null));

  // EGDeskChatFrame
  assert.equal(ChatFrame.chatFrameTitle(null).text, ChatFrame.CHAT_FRAME_HOME_TITLE);
  assert.equal(ChatFrame.chatFrameTitle({ thread: { title: 'Chat \uD800' }, view: 'conversation' }).text.isWellFormed(), true);
  const negRect = ChatFrame.resizeFrameRect({ left: 0, top: 0, width: -500, height: -200 }, {}, 0, 0);
  assert.ok(negRect.width >= ChatFrame.CHAT_FRAME_MIN_WIDTH && negRect.height >= ChatFrame.CHAT_FRAME_MIN_HEIGHT);
  const infRect = ChatFrame.resizeFrameRect({ left: 0, top: 0, width: 1e308, height: 500 }, { right: true }, 1e308, 0);
  assert.ok([infRect.left, infRect.top, infRect.width, infRect.height].every(Number.isFinite));
});
