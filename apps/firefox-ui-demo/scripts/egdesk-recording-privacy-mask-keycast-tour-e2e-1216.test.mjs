// 임시 이름(승인 대기): egdesk-recording-privacy-mask-keycast-tour-e2e-1216.test.mjs
// Round 20261216 Cycle BB — Pure-Node permanent security, privacy & resilience regression suite
// covering all 15 Recording, Privacy-Masking, Keycast, Tour, Presence, Minimize, Memo & Focus engines.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RESOURCES_DIR = path.join(APP_DIR, 'overlay', 'resources');

// Allow importing chrome://userchrome/content/* actors directly in pure Node.
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('chrome://userchrome/content/')) {
      const rel = specifier.slice('chrome://userchrome/content/'.length);
      return {
        shortCircuit: true,
        url: pathToFileURL(path.join(RESOURCES_DIR, rel)).href,
      };
    }
    return nextResolve(specifier, context);
  },
});

import * as InputKeycast from '../overlay/resources/EGDeskInputKeycast.sys.mjs';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';
import * as RecordingMask from '../overlay/resources/EGDeskRecordingMask.sys.mjs';
import * as TimelineCore from '../overlay/resources/EGDeskRecordingTimelineCore.sys.mjs';
import * as RecordingTimeline from '../overlay/resources/EGDeskRecordingTimeline.sys.mjs';
import * as RecordingCamera from '../overlay/resources/EGDeskRecordingCamera.sys.mjs';
import * as RecordingHud from '../overlay/resources/EGDeskRecordingHud.sys.mjs';
import * as PreziTour from '../overlay/resources/EGDeskPreziTour.sys.mjs';
import * as CardMinimize from '../overlay/resources/EGDeskCardMinimize.sys.mjs';
import * as JointPresentation from '../overlay/resources/EGDeskJointPresentation.sys.mjs';
import * as SpatialTour from '../overlay/resources/EGDeskSpatialTour.sys.mjs';
import * as JointPresence from '../overlay/resources/EGDeskJointPresence.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as FocusNav from '../overlay/resources/EGDeskFocusNavigation.sys.mjs';

// ── 1. EGDeskInputKeycast.sys.mjs ───────────────────────────────────────────

test('BB-01 (EGDeskInputKeycast): cc-*, cvv/pin, Korean NFC/NFD 시크릿/카드번호, and namespaced html:input password classify sensitive while preserving usage-search', () => {
  const sensitiveCases = [
    { tagName: 'INPUT', autocomplete: 'cc-number' },
    { tagName: 'INPUT', autocomplete: 'cc-csc' },
    { tagName: 'INPUT', autocomplete: 'section-billing cc-exp-year' },
    { tagName: 'INPUT', name: '시크릿' },
    { tagName: 'INPUT', name: '시크릿'.normalize('NFD') },
    { tagName: 'INPUT', placeholder: '카드번호' },
    { tagName: 'INPUT', placeholder: '주민등록번호'.normalize('NFD') },
    { tagName: 'INPUT', name: 'cvv' },
    { tagName: 'INPUT', name: 'pin_code' },
    { tagName: 'html:input', localName: 'input', type: 'password' },
    { tagName: 'html:input', type: 'password' },
  ];
  for (const el of sensitiveCases) {
    assert.equal(InputKeycast.classifyKeycastTarget(el), 'sensitive', `must block ${JSON.stringify(el)}`);
  }

  // Benign controls must not be over-classified
  assert.equal(InputKeycast.classifyKeycastTarget({ tagName: 'INPUT', placeholder: '토큰 사용량 검색' }), 'editable');
  assert.equal(InputKeycast.classifyKeycastTarget({ tagName: 'INPUT', name: 'shipping_address' }), 'editable');
  assert.equal(InputKeycast.classifyKeycastTarget({ tagName: 'INPUT', name: 'pinned_items' }), 'editable');
});

test('BB-02 (EGDeskInputKeycast): throwing activeElement / shadowRoot / input attribute / composedPath fail closed and wipe HUD (preserving dead Xray wrapper contract)', () => {
  const throwingType = { tagName: 'INPUT', getAttribute() { throw new Error('sec'); }, get type() { throw new Error('sec'); } };
  assert.equal(InputKeycast.classifyKeycastTarget(throwingType), 'sensitive');
  const throwingShadow = { tagName: 'DIV', get shadowRoot() { throw new Error('opaque'); } };
  assert.equal(InputKeycast.classifyKeycastTarget(throwingShadow), 'sensitive');

  // Dead Xray wrapper with all getters throwing still returns 'none' (wave18 NIT-2 contract)
  const deadNode = {
    get tagName() { throw new TypeError("can't access dead object"); },
    get localName() { throw new TypeError("can't access dead object"); },
    get dataset() { throw new TypeError("can't access dead object"); },
    get isContentEditable() { throw new TypeError("can't access dead object"); },
    get parentElement() { throw new TypeError("can't access dead object"); },
    getAttribute() { throw new TypeError("can't access dead object"); },
  };
  assert.equal(InputKeycast.classifyKeycastTarget(deadNode), 'none');

  const events = new Map();
  const win = {
    addEventListener: (t, fn) => events.set(t, fn),
    removeEventListener: t => events.delete(t),
    setTimeout: () => 1,
    clearTimeout() {},
  };
  const doc = {
    addEventListener: (t, fn) => events.set(t, fn),
    removeEventListener: t => events.delete(t),
    createElement: () => ({ children: [], setAttribute() {}, appendChild(c) { this.children.push(c); }, replaceChildren(...n) { this.children = n; }, remove() {} }),
  };
  let throwActive = false;
  Object.defineProperty(doc, 'activeElement', {
    get() {
      if (throwActive) throw new Error('Permission denied');
      return { tagName: 'BUTTON' };
    },
  });
  const hud = InputKeycast.mountKeycastHud({ doc, win });
  events.get('keydown')({ key: 'k', code: 'KeyK', metaKey: true, target: { tagName: 'BUTTON' } });
  assert.equal(hud.element.hidden, false);

  throwActive = true;
  events.get('keydown')({ key: 'k', code: 'KeyK', metaKey: true, target: { tagName: 'BUTTON' } });
  assert.equal(hud.element.hidden, true);
  assert.deepEqual(hud.stateMachine.snapshot(), []);

  throwActive = false;
  events.get('keydown')({ key: 'k', code: 'KeyK', metaKey: true, target: throwingShadow });
  assert.deepEqual(hud.stateMachine.snapshot(), []);

  events.get('keydown')({ key: 'k', code: 'KeyK', metaKey: true, target: { tagName: 'BUTTON' }, composedPath() { throw new Error('cross-origin'); } });
  assert.deepEqual(hud.stateMachine.snapshot(), []);
  hud.dispose();
});

test('BB-03 (EGDeskInputKeycast): standalone classifyKeycastTarget descends nested shadowRoot, post-dispose handlers do not resurrect, and NaN nowMs/linger stays finite', () => {
  const pwd = { tagName: 'INPUT', type: 'password' };
  const nestedHost = { tagName: 'DIV', shadowRoot: { activeElement: { tagName: 'DIV', shadowRoot: { activeElement: pwd } } } };
  assert.equal(InputKeycast.classifyKeycastTarget(nestedHost), 'sensitive');
  assert.equal(InputKeycast.hasSensitiveKeycastTarget([nestedHost]), true);

  // Self-cycle in shadowRoot fails closed
  const cyc = { tagName: 'DIV' };
  cyc.shadowRoot = { activeElement: cyc };
  assert.equal(InputKeycast.classifyKeycastTarget(cyc), 'sensitive');

  // Post-dispose cached handler must not mutate state or schedule timers
  const events = new Map();
  let timers = 0;
  const win = {
    addEventListener: (t, fn) => events.set(t, fn),
    removeEventListener() { throw new Error('closed'); },
    setTimeout: () => ++timers,
    clearTimeout() {},
  };
  const doc = {
    addEventListener: (t, fn) => events.set(t, fn),
    removeEventListener() {},
    createElement: () => ({ setAttribute() {}, appendChild() {}, replaceChildren() {}, remove() {} }),
  };
  const hud = InputKeycast.mountKeycastHud({ doc, win });
  const kd = events.get('keydown');
  assert.doesNotThrow(() => hud.dispose());
  timers = 0;
  kd({ key: 'k', code: 'KeyK', metaKey: true, target: { tagName: 'DIV' } });
  assert.deepEqual(hud.stateMachine.snapshot(), []);
  assert.equal(timers, 0);

  // NaN linger/nowMs must stay finite
  const sm = InputKeycast.createKeycastStateMachine({ now: () => 1000, comboLingerMs: Number.NaN });
  sm.onKeyDown({ key: 'k', code: 'KeyK', metaKey: true }, { target: { tagName: 'DIV' }, nowMs: Number.NaN });
  const snap = sm.snapshot(1000);
  assert.equal(snap.length, 1);
  assert.ok(Number.isFinite(snap[0].expiresAt));
});

// ── 2. EGDeskScreenshotMask.sys.mjs ─────────────────────────────────────────

test('BB-04 (EGDeskScreenshotMask): throwing getters and TOCTOU mutations fail closed, and thumbnail cache clones entries', () => {
  const throwingReport = { get complete() { throw new Error('cross-origin'); } };
  assert.deepEqual(ScreenshotMask.normalizeMaskReport(throwingReport), { ok: false, reason: 'mask-unavailable' });
  assert.deepEqual(
    ScreenshotMask.screenshotDecision({ before: throwingReport, after: throwingReport, image: { width: 400, height: 300 } }),
    { send: false, reason: 'mask-unavailable' },
  );
  assert.equal(ScreenshotMask.maskRegionInViewport({ get left() { throw new Error('sec'); } }, { width: 400, height: 300 }), null);
  assert.equal(ScreenshotMask.scaleMasks([{ get x() { throw new Error('sec'); } }], { width: 400, height: 300 }, { width: 200, height: 150 }), null);
  assert.deepEqual(ScreenshotMask.previewThumbnailPolicy(null), { allowSnapshot: false, sensitive: true, reason: 'mask-unavailable', masks: [] });
  assert.deepEqual(ScreenshotMask.encodeAttempts(null), []);

  // TOCTOU rect width (100 on validation, 0 on copy)
  let reads = 0;
  const toctouRect = { left: 10, top: 10, height: 30, get width() { reads++; return reads === 1 ? 100 : 0; } };
  const norm = ScreenshotMask.normalizeMaskReport({
    complete: true, documentId: 'doc-toctou', revision: 1, viewport: { width: 400, height: 300 },
    regions: [{ kind: 'sensitive-field', reason: 'password', rect: toctouRect }],
  });
  assert.equal(norm.ok, true);
  assert.equal(norm.report.regions[0].rect.width, 100);

  // Thumbnail cache TOCTOU & clone isolation
  const cache = ScreenshotMask.createMaskedThumbnailCache(null);
  let urlReads = 0;
  const entry = {
    get url() { urlReads++; return urlReads === 1 ? 'https://docs.example/safe' : 'https://accounts.google.com/login'; },
    dataUrl: 'data:image/jpeg;base64,AAAA',
  };
  assert.equal(cache.set('c1', entry), true);
  const got = cache.get('c1');
  assert.equal(got.url, 'https://docs.example/safe');
  got.url = 'https://evil.example/mutated';
  assert.equal(cache.get('c1').url, 'https://docs.example/safe');
});

test('BB-05 (EGDeskScreenshotMask): Korean NFC/NFD & percent-encoded sensitive URLs and password autocomplete are blocked', () => {
  for (const url of [
    'https://shop.example/%EB%B9%84%EB%B0%80%EB%B2%88%ED%98%B8',
    'https://shop.example/로그인/step1',
    `https://shop.example/${encodeURIComponent('비밀번호'.normalize('NFD'))}`,
    'https://shop.example/search?비밀번호=123',
    `https://shop.example/search?${encodeURIComponent('시크릿'.normalize('NFD'))}=abc`,
    'https://shop.example/결제/confirm',
    'https://shop.example/#로그인?토큰=xyz',
  ]) {
    assert.equal(ScreenshotMask.isSensitivePreviewUrl(url), true, `must mark sensitive: ${url}`);
  }
  assert.equal(ScreenshotMask.isSensitivePreviewUrl('https://docs.example/guide/암호화'), false, 'encryption doc is non-sensitive');
  assert.equal(ScreenshotMask.isSensitiveAutocomplete('password'), true);
});

// ── 3. EGDeskRecordingMask.sys.mjs ──────────────────────────────────────────

test('BB-06 (EGDeskRecordingMask): throwing display/window/box getters fail closed to fallback cover boxes', () => {
  const boom = { get width() { throw new Error('dead'); }, get height() { throw new Error('dead'); }, get innerWidth() { throw new Error('dead'); } };
  const fb = RecordingMask.fullDisplayFallbackBox(boom, boom);
  assert.equal(fb.width, RecordingMask.RECORDING_MASK_DEFAULTS.fallbackSizePt);
  assert.equal(RecordingMask.computeDisplayTransform(boom, boom).ok, false);
  const validMetrics = {
    screenX: 0, screenY: 0, mozInnerScreenX: 0, mozInnerScreenY: 0,
    innerWidth: 1000, innerHeight: 700, outerWidth: 1000, outerHeight: 700,
    devicePixelRatio: 2, screen: { left: 0, top: 0, width: 1440, height: 900 },
  };
  const res = RecordingMask.cssBoxesToDisplayBoxes([{ get x() { throw new Error('sec'); } }], validMetrics);
  assert.equal(res.fallback, true);
  assert.equal(res.boxes.length, 1);
  assert.equal(RecordingMask.readWindowMetrics({ get screenX() { throw new Error('closed'); } }), null);
  assert.equal(RecordingMask.createRecordingMaskProducer(null).start(null), false);
  assert.doesNotThrow(() => RecordingMask.displayBoxesKey([null, { get x() { throw new Error('boom'); } }]));
});

test('BB-07 (EGDeskRecordingMask): failed bridge report preserves prevBoxes for next union tick and stop() survives throwing clearTimeout', async () => {
  const metrics = {
    screenX: 0, screenY: 0, mozInnerScreenX: 0, mozInnerScreenY: 0,
    innerWidth: 1000, innerHeight: 700, outerWidth: 1000, outerHeight: 700,
    devicePixelRatio: 2, screen: { left: 0, top: 0, width: 1440, height: 900 },
  };
  let posX = 20;
  let failReport = false;
  const delivered = [];
  const timers = [];
  const listeners = new Set();
  const win = {
    addEventListener: (_t, fn) => listeners.add(fn),
    removeEventListener: (_t, fn) => listeners.delete(fn),
  };
  const producer = RecordingMask.createRecordingMaskProducer({
    window: win,
    windowMetrics: () => metrics,
    setTimeout: fn => { const t = { fn, cleared: false }; timers.push(t); return t; },
    clearTimeout: t => { if (t) t.cleared = true; if (t?.throwOnClear) throw new Error('clear-boom'); },
    frames: () => [],
    chromeCovers: () => [{ left: posX, top: 40, width: 100, height: 30 }],
    report: async payload => {
      if (failReport) throw new Error('bridge-temp-fail');
      delivered.push(payload);
    },
  });
  const runNext = async () => {
    const t = timers.filter(x => !x.cleared).pop();
    t.cleared = true;
    await t.fn();
  };
  producer.start({ id: 'rec-union-retry', display: { width: 1440, height: 900 } });
  await runNext();
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].boxes.length, 1);

  posX = 300;
  failReport = true;
  await runNext();
  assert.equal(delivered.length, 1);

  failReport = false;
  await runNext();
  assert.equal(delivered.length, 2);
  assert.equal(delivered[1].boxes.length, 2);

  const pendingTimer = timers.filter(x => !x.cleared).pop();
  if (pendingTimer) pendingTimer.throwOnClear = true;
  assert.doesNotThrow(() => producer.stop());
  assert.equal(producer.active(), false);
  assert.equal(listeners.size, 0);
});

// ── 4. EGDeskRecordingTimelineChild.sys.mjs ─────────────────────────────────

async function loadTimelineChild() {
  const obs = { added: [], removed: [] };
  const apiListeners = [];
  const errListeners = [];
  class FakeAPI {
    constructor() { this.h = new Map(); this.destroyed = false; apiListeners.push(this); }
    on(e, fn) { this.h.set(e, fn); }
    startListening() {}
    destroy() { this.destroyed = true; }
    emit(e, d) { this.h.get(e)?.(e, d); }
  }
  class FakeErr {
    constructor() { this.h = new Map(); this.destroyed = false; errListeners.push(this); }
    on(e, fn) { this.h.set(e, fn); }
    startListening() {}
    destroy() { this.destroyed = true; }
    emit(e, d) { this.h.get(e)?.(e, d); }
  }
  const prev = { CU: globalThis.ChromeUtils, S: globalThis.Services, Ci: globalThis.Ci };
  globalThis.ChromeUtils = {
    defineESModuleGetters(t) { t.ConsoleAPIListener = FakeAPI; t.ConsoleListener = FakeErr; },
    getClassName: () => 'Object',
  };
  globalThis.Services = {
    obs: { addObserver(o, t) { obs.added.push([o, t]); }, removeObserver(o, t) { obs.removed.push([o, t]); } },
    tm: { dispatchToMainThread() {} },
  };
  globalThis.Ci = { nsIIdentChannel: 'id', nsIHttpChannel: 'http', nsIContentPolicy: { TYPE_FETCH: 1 } };
  const mod = await import(`../overlay/resources/EGDeskRecordingTimelineChild.sys.mjs?bb=${Date.now()}-${Math.random()}`);
  return {
    EGDeskRecordingTimelineChild: mod.EGDeskRecordingTimelineChild,
    obs, apiListeners, errListeners,
    restore() {
      if (prev.CU === undefined) delete globalThis.ChromeUtils; else globalThis.ChromeUtils = prev.CU;
      if (prev.S === undefined) delete globalThis.Services; else globalThis.Services = prev.S;
      if (prev.Ci === undefined) delete globalThis.Ci; else globalThis.Ci = prev.Ci;
    },
  };
}

test('BB-08 & BB-09 (EGDeskRecordingTimelineChild): hostile DOM fails closed, IME ignored, null console & broken channel survive, and didDestroy blocks resurrection', async t => {
  const h = await loadTimelineChild();
  t.after(() => h.restore());

  const child = new h.EGDeskRecordingTimelineChild();
  const listeners = new Map();
  const sent = [];
  child.contentWindow = {
    document: {},
    addEventListener(type, fn, opts) { if (opts?.capture) listeners.set(type, fn); },
    removeEventListener() {},
  };
  child.manager = { innerWindowId: 101 };
  child.browsingContext = { id: 202 };
  child.sendAsyncMessage = (name, data) => sent.push({ name, data });
  child.receiveMessage({ name: 'EGDeskRecordingTimeline:Start', data: { id: 'rec-child-bb', startedAtMs: 1000 } });

  // Hostile DOM element throwing on attribute access -> fails closed to sensitiveField: true
  const hostileTarget = {
    nodeType: 1, localName: 'input',
    getAttribute(k) { if (k === 'type') throw new Error('hostile'); return ''; },
    hasAttribute() { throw new Error('hostile'); },
  };
  listeners.get('click')({ type: 'click', isTrusted: true, target: hostileTarget });
  assert.equal(sent.find(m => m.data.kind === 'input.element')?.data.data.sensitiveField, true);

  // JS .type = 'password' inside auth ancestor
  sent.length = 0;
  const authParent = { nodeType: 1, localName: 'div', getAttribute: k => k === 'data-codex-role' ? 'auth' : null };
  const jsPwInput = { nodeType: 1, localName: 'input', type: 'password', parentElement: authParent, getAttribute: () => null, hasAttribute: () => false };
  listeners.get('keydown')({ type: 'keydown', isTrusted: true, key: 's', target: jsPwInput });
  assert.equal(sent.find(m => m.data.kind === 'input.element')?.data.data.sensitiveField, true);

  // IME keydown (which: 229 / isComposing: true / Process) ignored
  sent.length = 0;
  const box = { nodeType: 1, localName: 'textarea', getAttribute: () => null, hasAttribute: () => false };
  listeners.get('keydown')({ type: 'keydown', isTrusted: true, key: 'ㅏ', which: 229, target: box });
  listeners.get('keydown')({ type: 'keydown', isTrusted: true, key: 'Process', isComposing: true, target: box });
  assert.equal(sent.length, 0);

  // Null console data & throwing http channel do not crash
  assert.doesNotThrow(() => h.apiListeners[0].emit('message', null));
  assert.doesNotThrow(() => h.errListeners[0].emit('error', null));
  const httpObs = h.obs.added.find(([, topic]) => topic === 'http-on-opening-request')?.[0];
  assert.doesNotThrow(() => httpObs.observe({
    QueryInterface() { return this; },
    loadInfo: { browsingContextID: 202 },
    get channelId() { return 'ch-1'; },
    get URI() { throw new Error('uri-boom'); },
  }, 'http-on-opening-request', ''));

  // didDestroy blocks post-destroy Start resurrection
  child.didDestroy();
  const late = child.receiveMessage({ name: 'EGDeskRecordingTimeline:Start', data: { id: 'rec-child-late', startedAtMs: 2000 } });
  assert.equal(late.active, false);
});

// ── 5. EGDeskRecordingTimelineCore.sys.mjs ──────────────────────────────────

test('BB-10 & BB-11 (EGDeskRecordingTimelineCore): javascript:/vbscript: redaction, Korean NFC/NFD secrets + Gate 120, line buffer zero-cap termination, and throwing getters', () => {
  const jsUrl = TimelineCore.sanitizeUrl('javascript:alert(1)//sk-live-secret1234567890abcdef');
  assert.equal(jsUrl.url, 'javascript:[REDACTED]');
  assert.equal(TimelineCore.sanitizeUrl('vbscript:msgbox(1)').url, 'vbscript:[REDACTED]');

  const nfdPw = '비밀번호'.normalize('NFD');
  const mixed = `ok ${nfdPw}: SuperSecret999 비밀번호: SecondPass88 시크릿 키: MyKey777 ya29.aaaaaaaaaaaaaaaaaaaaaa 1//0abcdefghijklmnopqrstuv \u202E\uD800 13,579토큰: PG 3.4k토큰: PG 10만토큰: PG`;
  const clean = TimelineCore.sanitizeText(mixed, { maxChars: 400 }).text;
  assert.equal(clean.includes('SuperSecret999'), false);
  assert.equal(clean.includes('SecondPass88'), false);
  assert.equal(clean.includes('MyKey777'), false);
  assert.equal(clean.includes('ya29.aaaa'), false);
  assert.equal(clean.includes('1//0abcdef'), false);
  assert.equal(clean.includes('\u202E'), false);
  assert.equal(clean.includes('\uD800'), false);
  assert.equal(clean.includes('13,579토큰: PG'), true);
  assert.equal(clean.includes('3.4k토큰: PG'), true);
  assert.equal(clean.includes('10만토큰: PG'), true);

  // UTF-16 safe truncation does not leave trailing lone high surrogate
  const trunc = TimelineCore.sanitizeText('a'.repeat(19) + '😀z', { maxChars: 21 }).text;
  assert.equal(trunc.endsWith('…'), true);
  const beforeEllipsis = trunc.charCodeAt(trunc.length - 2);
  assert.equal(beforeEllipsis >= 0xd800 && beforeEllipsis <= 0xdbff, false);

  // NFD Korean sensitive field, cc-name autocomplete, throwing getter fail closed
  assert.equal(TimelineCore.isSensitiveElementInfo({ placeholder: '비밀번호'.normalize('NFD') }), true);
  assert.equal(TimelineCore.isSensitiveElementInfo({ autocomplete: 'cc-name' }), true);
  assert.equal(TimelineCore.isSensitiveElementInfo({ get inputType() { throw new Error('sec'); } }), true);

  // maxPendingChars: 0 must not infinite-loop
  const lines = [];
  const buf = TimelineCore.createLineRedactionBuffer({ maxPendingChars: 0, onLine: l => lines.push(l) });
  buf.push('hello world');
  buf.flush();
  assert.equal(lines.length, 1);

  // Throwing getter in data and NaN fallbackNowMs
  const entry = TimelineCore.buildTimelineEntry({
    startedAtMs: 1000, wallMs: 1100, source: 'browser', kind: 'event',
    data: { ok: '13,579토큰: PG', get boom() { throw new Error('boom'); } },
  });
  assert.equal(entry.data.ok, '13,579토큰: PG');
  assert.ok(Number.isFinite(TimelineCore.normalizeRecordingSessionEvent({ state: 'started', id: 'rec-1', dir: '/tmp/a' }, Number.NaN).startedAtMs));
});

// ── 6. EGDeskRecordingTimeline.sys.mjs ──────────────────────────────────────

test('BB-12 (EGDeskRecordingTimeline): caps flooded queue, fails closed on hostile chrome targets, ignores IME, and completes destroy when clearTimeout throws', async () => {
  const layerListeners = new Map();
  const layer = {
    nodeType: 1,
    addEventListener: (t, fn) => layerListeners.set(t, fn),
    removeEventListener: t => layerListeners.delete(t),
  };
  let blockFetch = true;
  const pendingFetches = [];
  const ctrl = RecordingTimeline.createRecordingTimelineController({
    window: { addEventListener() {}, removeEventListener() {} },
    document: { getElementById: () => layer, querySelectorAll: () => [] },
    fetch: async () => {
      if (blockFetch) await new Promise(r => pendingFetches.push(r));
      return { ok: true, status: 200 };
    },
    now: () => 5000,
    setTimeout: () => 1,
    clearTimeout: () => { throw new Error('clear-boom'); },
    isEnabled: () => true,
    ensureActor: () => true,
    releaseActor: () => {},
    createNetworkObserver: () => ({ destroy() {} }),
  });

  await ctrl.onRecordingEvent({ state: 'started', id: 'rec-queue-bb01', startedAtMs: 5000, dir: '/tmp/r' }, 'bridge');
  for (let i = 0; i < 2500; i++) {
    ctrl.onBrowserActorEvent({ cardId: 'c1' }, { sessionId: 'rec-queue-bb01', kind: 'console', data: { i } });
  }
  await new Promise(r => setImmediate(r));
  assert.doesNotThrow(() => ctrl.onBrowserActorEvent(null, null));

  const hostileTarget = {
    nodeType: 1, localName: 'input',
    closest: () => ({ id: 'card-1', classList: { contains: () => false } }),
    getAttribute() { throw new Error('boom'); },
    hasAttribute() { throw new Error('boom'); },
  };
  assert.doesNotThrow(() => layerListeners.get('pointerdown')({ type: 'pointerdown', isTrusted: true, target: hostileTarget }));
  layerListeners.get('keydown')({
    type: 'keydown', isTrusted: true, key: 'ㅏ', which: 229,
    target: { nodeType: 1, localName: 'textarea', closest: () => ({ id: 'card-1', classList: { contains: () => false } }), getAttribute: () => null, hasAttribute: () => false },
  });

  blockFetch = false;
  while (pendingFetches.length) pendingFetches.shift()();
  const stopRes = await ctrl.destroy();
  assert.equal(ctrl.active(), false);
  assert.ok(stopRes.dropped > 0);
});

// ── 7. EGDeskRecordingCamera.sys.mjs ────────────────────────────────────────

test('BB-13 (EGDeskRecordingCamera): redacts secrets/BiDi in errorMessage preserving Gate 120, guards NaN CSS geometry, and survives throwing dispose', async () => {
  const win = {
    innerWidth: 1280, innerHeight: 720,
    addEventListener() {},
    removeEventListener() { throw new Error('win-closed'); },
    navigator: {
      mediaDevices: {
        getUserMedia: async () => {
          throw new Error(`Fail Bearer sk-live-secret1234567890abcdef ${'비밀번호'.normalize('NFD')}: myPass999 \u202E 13,579토큰: PG`);
        },
      },
    },
  };
  const doc = {
    createElement: () => ({
      style: {}, dataset: {}, classList: { add() {}, remove() {} },
      setAttribute() {}, appendChild() {}, addEventListener() {}, removeEventListener() {}, remove() {},
      getBoundingClientRect() { throw new Error('rect-boom'); },
    }),
  };
  const ctrl = RecordingCamera.createRecordingCameraController({ window: win, document: doc, size: Number.NaN, margin: Number.NaN });
  assert.notEqual(ctrl.element.style.width, 'NaNpx');
  assert.notEqual(ctrl.element.style.right, 'NaNpx');

  await ctrl.handleRecordingState({ state: 'started', id: 'rec-cam-bb', userInitiated: true });
  const st = ctrl.getStatus();
  assert.equal(st.state, 'unavailable');
  assert.equal(st.errorMessage.includes('sk-live-secret'), false);
  assert.equal(st.errorMessage.includes('myPass999'), false);
  assert.equal(st.errorMessage.includes('\u202E'), false);
  assert.equal(st.errorMessage.includes('13,579토큰: PG'), true);
  assert.doesNotThrow(() => ctrl.dispose());
});

// ── 8. EGDeskRecordingHud.sys.mjs ───────────────────────────────────────────

test('BB-14 (EGDeskRecordingHud): throwing session events fail safely, describeRecordingError redacts 시크릿/BiDi preserving Gate 120, and destroy cleans up listeners', () => {
  const throwingEv = { get type() { throw new Error('boom'); } };
  assert.equal(RecordingHud.normalizeRecordingSessionEvent(throwingEv), null);

  const errText = RecordingHud.describeRecordingError('오류 시크릿: SuperSecret77 \u202E\uD800 13,579토큰: PG');
  assert.equal(errText.includes('SuperSecret77'), false);
  assert.equal(errText.includes('\u202E'), false);
  assert.equal(errText.includes('\uD800'), false);
  assert.equal(errText.includes('13,579토큰: PG'), true);

  assert.doesNotThrow(() => RecordingHud.createRecordingDirFill(null));
  assert.doesNotThrow(() => RecordingHud.createRecordingHudController(null));

  let removed = false;
  let clickListeners = 0;
  const makeNode = () => ({
    parentNode: null,
    setAttribute() {}, removeAttribute() {},
    appendChild(c) { c.parentNode = this; },
    addEventListener(t) { if (t === 'click') clickListeners++; },
    removeEventListener(t) { if (t === 'click') clickListeners--; },
    remove() { removed = true; this.parentNode = null; },
  });
  const host = makeNode();
  const ctrl = RecordingHud.createRecordingHudController({
    window: { CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } }, dispatchEvent() {} },
    document: { createElement: makeNode },
    setInterval: () => 42,
    clearInterval: () => { throw new Error('clear-boom'); },
  });
  ctrl.mount(host);
  ctrl.setEnabled(true);
  ctrl.onSessionEvent({ type: 'recording', state: 'started', id: 'rec-h-bb', startedAtMs: 1000, dir: '/tmp/h1' });
  assert.doesNotThrow(() => ctrl.onSessionEvent(throwingEv));
  assert.doesNotThrow(() => ctrl.destroy());
  assert.equal(removed, true);
  assert.equal(clickListeners, 0);
});

// ── 9. EGDeskPreziTour.sys.mjs ──────────────────────────────────────────────

test('BB-15 (EGDeskPreziTour): NaN zoom bounds, overflow arcs, malformed arcs, connector NaN, label sanitization, and stale RAF gen guard', () => {
  const cam = PreziTour.normalizePreziCamera({ pan: { x: 0, y: 0 }, zoom: 1 }, { minZoom: Number.NaN, maxZoom: Number.NaN });
  assert.ok(Number.isFinite(cam?.zoom));

  const arc = PreziTour.planPreziCameraArc({
    fromCamera: { pan: { x: 1e308, y: 0 }, zoom: 1 },
    toCamera: { pan: { x: -1e308, y: 0 }, zoom: 1 },
    viewport: { left: 0, top: 0, width: 1280, height: 800 },
  });
  if (arc) {
    for (const kf of arc.keyframes) {
      assert.ok(Number.isFinite(kf.pan.x) && Number.isFinite(kf.pan.y) && Number.isFinite(kf.zoom));
    }
  }
  assert.equal(PreziTour.samplePreziArc({ toCamera: {} }, 0.5), null);
  assert.equal(PreziTour.samplePreziArc({ toCamera: { pan: { x: 0, y: 0 }, zoom: -1 }, fromCamera: { pan: { x: 0, y: 0 }, zoom: 0 } }, 0.5), null);

  const conn = PreziTour.computeHierarchyConnectorPath(
    { x: 0, y: 0, width: 400, height: 300 },
    { x: 40, y: 60, width: 100, height: 80 },
    { nestedHeaderOffsetPx: Number.NaN },
  );
  assert.equal(conn.d.includes('NaN'), false);

  const node = PreziTour.createHierarchyNode({ id: 'n1', label: '제목\u202E 비밀번호: secret99 13,579토큰: PG' });
  assert.equal(node.label.includes('\u202E'), false);
  assert.equal(node.label.includes('secret99'), false);
  assert.equal(node.label.includes('13,579토큰: PG'), true);

  const rafs = [];
  const frames = [];
  const player = PreziTour.createPreziArcPlayer({
    setCamera: () => {},
    requestAnimationFrame: fn => { rafs.push(fn); return rafs.length; },
    cancelAnimationFrame: () => {},
    now: () => 0,
  });
  const goodArc = PreziTour.planPreziCameraArc({
    fromCamera: { pan: { x: 0, y: 0 }, zoom: 1 },
    toCamera: { pan: { x: 400, y: 200 }, zoom: 0.6 },
    viewport: { left: 0, top: 0, width: 1280, height: 800 },
  });
  player.play(goodArc, { onFrame: () => frames.push('old') });
  const staleRaf = rafs[0];
  player.play(goodArc, { onFrame: () => frames.push('new') });
  staleRaf(100);
  assert.equal(frames.includes('old'), false);
});

// ── 10. EGDeskCardMinimize.sys.mjs ──────────────────────────────────────────

test('BB-16 (EGDeskCardMinimize): all card kinds redact NFC/NFD secrets & BiDi preserving Gate 120, IME guarded on tile keydown, and restoreGeometry uses own props', () => {
  const tile = CardMinimize.resolveMinimizedCardTile({
    id: 'chat-1', kind: 'chat',
    title: `대화\u202E ${'비밀번호'.normalize('NFD')}: Pass999 13,579토큰: PG`,
    style: { width: 'NaNpx', height: '300px' },
    offsetWidth: 420,
  });
  assert.equal(tile.title.includes('Pass999'), false);
  assert.equal(tile.title.includes('\u202E'), false);
  assert.equal(tile.title.includes('13,579토큰: PG'), true);
  assert.equal(tile.restoreGeometry.width, '420px');

  const throwingCard = { id: 'c-sec', kind: 'memo', get sensitive() { throw new Error('sec'); }, memoText: 'secret text' };
  const secTile = CardMinimize.resolveMinimizedCardTile(throwingCard);
  assert.equal(secTile.sensitive, true);
  assert.equal(secTile.title, CardMinimize.MINIMIZED_TILE_COPY.protectedMemo);

  const protoSnap = Object.create({ minWidth: '999px' });
  protoSnap.width = '400px';
  const styleTarget = { style: { minWidth: '100px' } };
  CardMinimize.restoreCardGeometry(styleTarget, protoSnap, null);
  assert.equal(styleTarget.style.minWidth, '100px');

  const keyListeners = [];
  const makeEl = () => ({
    children: [], classList: { contains: () => false },
    setAttribute() {}, appendChild(c) { this.children.push(c); },
    addEventListener(t, fn) { if (t === 'keydown') keyListeners.push(fn); },
    querySelector: () => null,
  });
  let expanded = 0;
  CardMinimize.syncMinimizedCardTileDom(
    { id: 'c-ime', kind: 'card', title: 'Test', appendChild() {}, querySelector: () => null },
    { createElement: makeEl },
    { collapsed: true, onExpand: () => expanded++ },
  );
  keyListeners[0]({ key: 'Enter', which: 229, preventDefault() {}, stopPropagation() {} });
  keyListeners[0]({ key: 'Enter', isComposing: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(expanded, 0);
});

// ── 11. EGDeskJointPresentation.sys.mjs ─────────────────────────────────────

test('BB-17 (EGDeskJointPresentation): prototype keys excluded, zero/NaN zoom safe, IME which===229 ignored, and system-scope timers safe', () => {
  const pkt = JointPresentation.decisionReviewPacket({ cue: '정리', items: [], wide: true, options: ['__proto__', 'toString', 'keep'] });
  assert.deepEqual(pkt.questions[0].choices, [{ value: JointPresentation.PRESENTATION_OPTIONS.keep }]);

  assert.equal(JointPresentation.presentationWorldBounds({ viewport: { x: 0, y: 0, width: 800, height: 600 }, camera: { x: 0, y: 0, zoom: 0 } }), null);
  assert.equal(
    JointPresentation.presentationPlan(
      { viewport: { x: 0, y: 0, width: 800, height: 600 }, camera: { x: 0, y: 0, zoom: Number.NaN, minZoom: 0.2, maxZoom: 2 }, cards: [], obstacles: [] },
      [{ id: 'c1', rect: { x: 0, y: 0, width: 100, height: 100 }, movable: true, pinned: false }],
      'c1', 'overview',
    ),
    null,
  );

  const makeNode = () => ({
    style: { setProperty() {} }, dataset: {}, children: [], isConnected: true,
    setAttribute() {}, getAttribute: () => null, removeAttribute() {},
    append(...xs) { this.children.push(...xs); }, replaceChildren(...xs) { this.children = xs; },
    addEventListener() {}, removeEventListener() {}, remove() { this.isConnected = false; },
    contains: () => false, querySelector: () => null, querySelectorAll: () => [], focus() {},
  });
  const canvas = makeNode();
  const root = makeNode();
  const jp = JointPresentation.createJointPresentation({
    document: { createElementNS: () => makeNode(), documentElement: root, activeElement: null },
    window: { innerWidth: 1200, innerHeight: 800, addEventListener() {}, removeEventListener() {} },
    canvas: () => canvas,
    chromeRoot: () => root,
    read: () => ({
      revision: 'r1', ready: true, viewport: { x: 0, y: 0, width: 1000, height: 700 },
      camera: { x: 0, y: 0, zoom: 1, minZoom: 0.2, maxZoom: 2 }, obstacles: [],
      cards: [{
        id: 'c1', revision: 'cr1', visible: true, canRead: true,
        rect: { x: 20, y: 20, width: 200, height: 160 },
        title: '카드\u202E 비밀번호: secret99 13,579토큰: PG',
        kind: '자료', maySendDescriptor: true, movable: true, pinned: false,
      }],
    }),
    commit: () => true,
  });
  assert.equal(jp.open('b1'), true);
  assert.equal(jp.handleEscape({ key: 'Escape', which: 229, keyCode: 0, preventDefault() {}, stopImmediatePropagation() {} }), false);
  assert.equal(jp.isOpen('b1'), true);
  jp.close();

  // System-scope safety: zero bare setTimeout/clearTimeout in EGDeskJointPresentation.sys.mjs
  const jpSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'EGDeskJointPresentation.sys.mjs'), 'utf8');
  const code = jpSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const bare = code.match(/(^|[^.\w$'"`])(setTimeout|clearTimeout|setInterval|clearInterval)\b/gm) || [];
  assert.deepEqual(bare, []);
});

// ── 12. EGDeskSpatialTour.sys.mjs ───────────────────────────────────────────

test('BB-18 (EGDeskSpatialTour): sanitizes storyline secrets/BiDi preserving Gate 120, rejects overflow rects, and prevents dispose DOM resurrection', () => {
  const norm = SpatialTour.normalizeStoryline({
    title: '흐름\u202E 비밀번호: secret99 13,579토큰: PG',
    steps: [{ targetId: 'c1', caption: `캡션\uD800 ${'비밀번호'.normalize('NFD')}: pass88 13,579토큰: PG` }],
  });
  assert.equal(norm.ok, true);
  assert.equal(norm.storyline.title.includes('secret99'), false);
  assert.equal(norm.storyline.title.includes('\u202E'), false);
  assert.equal(norm.storyline.title.includes('13,579토큰: PG'), true);
  assert.equal(norm.storyline.steps[0].caption.includes('pass88'), false);
  assert.equal(norm.storyline.steps[0].caption.includes('\uD800'), false);

  const cams = [];
  const ctrl = SpatialTour.createStorylineController({
    document: {
      createElement: () => ({ setAttribute() {}, removeAttribute() {}, appendChild() {}, replaceChildren() {}, addEventListener() {}, remove() {}, isConnected: true }),
      documentElement: { appendChild() {}, classList: { contains: () => false } },
    },
    window: { addEventListener() {}, removeEventListener() { throw new Error('win-closed'); } },
    applyCamera: c => cams.push(c),
    resolveTarget: () => ({ rect: { x: 1e308, y: 0, width: 1e308, height: 100 } }),
    reducedMotion: true,
  });
  ctrl.register({ title: 'T', steps: [{ targetId: 'c1' }] });
  assert.equal(ctrl.goToStep(0), false);
  assert.equal(cams.length, 0);
  assert.doesNotThrow(() => ctrl.dispose());
  assert.equal(ctrl.start(0), false);

  let freshCreated = 0;
  const ctrl2 = SpatialTour.createStorylineController({
    document: { createElement: () => { freshCreated++; return { setAttribute() {}, appendChild() {}, remove() {} }; } },
    window: { addEventListener() {}, removeEventListener() {} },
  });
  ctrl2.dispose();
  assert.equal(freshCreated, 0);
});

// ── 13. EGDeskJointPresence.sys.mjs ─────────────────────────────────────────

test('BB-19 (EGDeskJointPresence): defeats TOCTOU/throwing remote payloads, fails closed on NaN clock, and nulls overflowing viewports', async () => {
  const boardId = '11111111-1111-4111-8111-111111111111';
  const selfAlias = 'm-0123456789abcdef';
  const peerAlias = 'm-fedcba9876543210';

  let selfReads = 0;
  const checked = JointPresence.checkedPresence({
    version: 1, board: boardId,
    get self() { selfReads++; return selfReads === 1 ? selfAlias : 'forged-evil'; },
    members: [],
  }, boardId);
  assert.equal(checked.self, selfAlias);
  assert.throws(
    () => JointPresence.checkedPresence({ get version() { throw new TypeError('custom'); } }, boardId),
    err => err?.message === 'invalid-presence',
  );

  let curNow = 1000;
  const jp = JointPresence.createJointPresence({
    send: async () => ({
      version: 1, board: boardId, self: selfAlias,
      members: [{ member: peerAlias, active: true, inputAgeMs: 0, ageMs: 0, viewport: { x: 1e308, y: 0, width: 100, height: 100 }, focusCard: null }],
    }),
    self: () => ({ member: 'me\u202E 비밀번호: secret99', active: true, viewport: { x: 0, y: 0, width: 100, height: 100 }, focusCard: null, lastInputAgeMs: 0 }),
    boards: () => [{ id: boardId, offset: { x: 1e308, y: 0 }, region: { x: 0, y: 0, width: 500, height: 500 } }],
    now: () => curNow,
  });
  await jp.tick();
  const snap1 = jp.snapshot();
  assert.equal(snap1[0].member.includes('\u202E'), false);
  assert.equal(snap1[0].member.includes('secret99'), false);
  assert.equal(snap1[1].viewport, null);

  curNow = Number.NaN;
  assert.equal(jp.seated(boardId, peerAlias), false);
  assert.equal(jp.snapshot().length, 1);

  const store = JointPresence.createShareStore({
    read: () => ({ get unreadable() { throw new Error('corrupt'); } }),
    write: () => {},
  });
  assert.deepEqual(store.load('scope-1', [{ id: boardId, epoch: 'e1' }]), {});
});

// ── 14. EGDeskMemoState.sys.mjs ─────────────────────────────────────────────

test('BB-20 (EGDeskMemoState): normalizes Korean NFD->NFC, strips BiDi/NUL/lone surrogates, slices UTF-16 safely, and rejects overflowing geometry', () => {
  const nfdText = '한글 메모'.normalize('NFD');
  const m1 = MemoState.createMemoRecord({ id: 'memo-1', point: { x: 10, y: 20 }, text: `${nfdText}\u202E\u0000\uD800` });
  assert.equal(m1.text, '한글 메모');
  assert.equal(MemoState.editMemoText(m1, '한글 메모'), m1);

  const boundaryStr = 'a'.repeat(1999) + '😀';
  const norm = MemoState.normalizeMemoRecord({ id: 'memo-2', anchor: { kind: 'canvas', x: 0, y: 0 }, text: boundaryStr });
  const lastCode = norm.text.charCodeAt(norm.text.length - 1);
  assert.equal(lastCode >= 0xd800 && lastCode <= 0xdbff, false);

  assert.equal(
    MemoState.memoTetherSegment(
      { x: 1e308, y: 0, width: 1e308, height: 100 },
      { x: 0, y: 0, width: 100, height: 100 },
      { minLength: Number.NaN },
    ),
    null,
  );
  assert.equal(
    MemoState.memoPosition(
      { anchor: { kind: 'card', cardId: 'card-1', x: 0.5, y: 0.5 } },
      [{ id: 'card-1', rect: { x: 1e308, y: 0, width: 1e308, height: 100 } }],
    ),
    null,
  );
  assert.doesNotThrow(() => MemoState.normalizeMemoRecord({ id: 'memo-3', anchor: { kind: 'canvas', x: 0, y: 0 } }, null));
  assert.deepEqual(MemoState.memoLinksForCanvas({ id: 'm1', links: {} }), []);
});

// ── 15. EGDeskFocusNavigation.sys.mjs ───────────────────────────────────────

test('BB-21 (EGDeskFocusNavigation): IME which===229 ignored, tooltip post-dispose never resurrects, cyclic DOM terminates, and NaN restoreFocus/caret safe', () => {
  let focusedIdx = 0;
  const makeBtn = i => ({
    tagName: 'BUTTON', tabIndex: -1,
    getAttribute: () => null, hasAttribute: () => false, setAttribute() {}, removeAttribute() {},
    focus() { focusedIdx = i; }, click() {},
  });
  const btns = [makeBtn(0), makeBtn(1)];
  const listeners = new Map();
  const root = {
    getAttribute: () => 'toolbar', setAttribute() {},
    querySelectorAll: () => btns,
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: () => { throw new Error('detach-boom'); },
    ownerDocument: { activeElement: btns[0] },
  };
  const binding = FocusNav.bindComposite(root);
  listeners.get('keydown')({ key: 'ArrowRight', which: 229, keyCode: 0, target: btns[0], preventDefault() {}, stopPropagation() {} });
  assert.equal(focusedIdx, 0);
  assert.doesNotThrow(() => binding.destroy());

  let scheduled = 0;
  const ctl = FocusNav.createTooltipController({
    delay: Number.NaN,
    timers: { setTimeout: () => ++scheduled, clearTimeout: () => {} },
  });
  ctl.dispose();
  scheduled = 0;
  ctl.show('t1');
  assert.equal(scheduled, 0);
  assert.equal(ctl.getState().openId, null);

  const restoreRoot = { querySelectorAll: () => [makeBtn(0)] };
  assert.equal(FocusNav.restoreFocus(restoreRoot, { selector: 'button', index: Number.NaN }), true);
  assert.equal(FocusNav.restoreFocus(restoreRoot, { selector: 'button', index: -5 }), true);
  assert.equal(FocusNav.textInputKeepsKey({ intent: 'next', selectionStart: 0, selectionEnd: 0, valueLength: Number.NaN }), true);
  assert.equal(FocusNav.tooltipContent({ name: '저장\u202E\uD800', shortcut: '⌘S' }).ariaLabel, '저장');

  // Cyclic parentNode terminates safely without infinite loop
  const a = {};
  const b = { parentNode: a };
  a.parentNode = b;
  assert.equal(FocusNav.focusSnapshot({ ownerDocument: { activeElement: a }, querySelectorAll: () => [] }), null);
});
