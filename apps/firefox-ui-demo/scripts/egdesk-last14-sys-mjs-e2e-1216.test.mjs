// 임시 이름(승인 대기): Cycle BF — Final 14 Medium `.sys.mjs` Modules (>= 200 lines) Security & Resilience E2E Regression Suite
// Covers all 14 modules:
//   1. EGDeskDesignTokens        2. EGDeskZoomTileRailCraft    3. EGDeskViewportExtras
//   4. EGDeskSpatialAudit        5. EGDeskDragSnap             6. EGDeskCanvasMarquee
//   7. EGDeskQuietSuggestRetry   8. EGDeskContextSuggestSettings 9. EGDeskDeskWideTable
//  10. EGDeskWheelByInput       11. EGDeskEdgePan             12. EGDeskCardScrollFrames
//  13. EGDeskAgentIdentityView  14. EGDeskScreenLabels

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as DesignTokens from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as ZoomCraft from '../overlay/resources/EGDeskZoomTileRailCraft.sys.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';
import * as SpatialAudit from '../overlay/resources/EGDeskSpatialAudit.sys.mjs';
import * as DragSnap from '../overlay/resources/EGDeskDragSnap.sys.mjs';
import * as CanvasMarquee from '../overlay/resources/EGDeskCanvasMarquee.sys.mjs';
import * as QuietRetry from '../overlay/resources/EGDeskQuietSuggestRetry.sys.mjs';
import * as ContextSuggest from '../overlay/resources/EGDeskContextSuggestSettings.sys.mjs';
import * as DeskWideTable from '../overlay/resources/EGDeskDeskWideTable.sys.mjs';
import * as WheelByInput from '../overlay/resources/EGDeskWheelByInput.sys.mjs';
import * as EdgePan from '../overlay/resources/EGDeskEdgePan.sys.mjs';
import * as CardScrollFrames from '../overlay/resources/EGDeskCardScrollFrames.sys.mjs';
import * as AgentIdentity from '../overlay/resources/EGDeskAgentIdentityView.sys.mjs';
import * as ScreenLabels from '../overlay/resources/EGDeskScreenLabels.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RES_DIR = path.resolve(HERE, '../overlay/resources');

async function withMutatedModule(t, fileName, mutate, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-bf-mut-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  // Copy sibling imports if needed (only tiny pure modules).
  for (const dep of fs.readdirSync(RES_DIR)) {
    if (!dep.endsWith('.sys.mjs')) continue;
    if (dep === fileName) continue;
    fs.symlinkSync(path.join(RES_DIR, dep), path.join(tmpDir, dep));
  }
  const orig = fs.readFileSync(path.join(RES_DIR, fileName), 'utf8');
  const next = mutate(orig);
  assert.notEqual(next, orig, `mutation on ${fileName} must actually alter source`);
  const target = path.join(tmpDir, fileName);
  fs.writeFileSync(target, next, 'utf8');
  const mod = await import(`${pathToFileURL(target).href}?mut=${Date.now()}`);
  return fn(mod);
}

// ── 1. EGDeskDesignTokens ──
test('BF-01 EGDeskDesignTokens: depth-capped CSS/color recursion, null/malformed guards, non-finite colors, throwing extra getter', () => {
  const deepCss = '@media (prefers-color-scheme: dark) {'.repeat(4000) + ':root { --a: #fff; }' + '}'.repeat(4000);
  assert.ok(Array.isArray(DesignTokens.readCssRules(deepCss)));

  const deepMix = 'color-mix(in srgb, '.repeat(4000) + '#fff' + ', #000)'.repeat(4000);
  assert.equal(DesignTokens.resolveColor(deepMix, {}), null);

  const deepVar = 'var(--missing, '.repeat(4000) + '#fff' + ')'.repeat(4000);
  assert.equal(DesignTokens.resolveColor(deepVar, {}), null);

  const throwingProps = {};
  Object.defineProperty(throwingProps, '--a', { enumerable: true, get() { throw new Error('boom'); } });
  assert.equal(DesignTokens.resolveColor('var(--a)', throwingProps), null);

  assert.equal(DesignTokens.hasRootOverrides(':root { --a: #fff; }', null), false);
  assert.equal(DesignTokens.hasRootOverrides(':root { --a: #fff; }', undefined), false);
  assert.equal(DesignTokens.mediaApplies([null, 42], { scheme: 'light' }), false);

  assert.equal(DesignTokens.formatHex(null), null);
  assert.equal(DesignTokens.formatHex({ r: NaN, g: 0, b: 0, a: 1 }), null);
  assert.equal(DesignTokens.formatHex({ r: 255, g: 0, b: 0, a: NaN }), null);
  assert.equal(DesignTokens.formatHex({ r: 255, g: 0, b: 0, a: 1 }), '#FF0000');

  assert.equal(DesignTokens.compositeOver(null, { r: 0, g: 0, b: 0, a: 1 }), null);
  assert.equal(DesignTokens.mixSrgb({ r: NaN, g: 0, b: 0, a: 1 }, 50, { r: 0, g: 0, b: 0, a: 1 }, 50), null);
  assert.equal(DesignTokens.contrastRatio({ r: NaN, g: 0, b: 0, a: 1 }, { r: 0, g: 0, b: 0, a: 1 }), null);
  assert.deepEqual(DesignTokens.runContrastChecks({}, null, null), []);
  assert.deepEqual(DesignTokens.runContrastChecks({ '--a': { r: NaN, g: 0, b: 0, a: 1 }, '--b': { r: 0, g: 0, b: 0, a: 1 } }, [['text', '--a', '--b']], null)[0].pass, false);
  assert.ok(Array.isArray(DesignTokens.checkSurfaceContrast(':root { --egd-surface: #fff; }', [], null)));

  const colors = DesignTokens.readSchemeColors(':root { --ok: #112233; }', { scheme: 'light' }, throwingProps);
  assert.deepEqual(colors['--ok'], { r: 0x11, g: 0x22, b: 0x33, a: 1 });
});

// ── 2. EGDeskZoomTileRailCraft ──
test('BF-02 EGDeskZoomTileRailCraft: secret redaction (hyphen/JSON/modern tokens + Gate 120 + ReDoS), BiDi/surrogates, deep/throwing DOM, null opts', () => {
  const cases = [
    ['x-api-key: supersecret12345', 'supersecret12345'],
    ['api-key=secret_val_999', 'secret_val_999'],
    ['{"api_key": "jsonsecret99999", "password": "pwsecret"}', 'jsonsecret99999'],
    ['{"password": "pwsecret"}', 'pwsecret'],
    ['Authorization: Basic dXNlcjpwYXNzd29yZA==', 'dXNlcjpwYXNzd29yZA=='],
    ['key AK' + 'IAIOSFODNN7EXAMPLE here', 'AK' + 'IAIOSFODNN7EXAMPLE'],
    ['slack xoxb-' + '1234567890-abcdef123456', 'xoxb-' + '1234567890'],
    ['gh github_pat_1234567890abcdefghij1234', 'github_pat_1234567890'],
    ['stripe sk_live_1234567890abcdef1234', 'sk_live_1234567890'],
    ['gitlab glpat-1234567890abcdef1234', 'glpat-1234567890'],
  ];
  for (const [input, secret] of cases) {
    const out = ZoomCraft.redactSensitiveInlineText(input);
    assert.ok(!out.includes(secret), `secret ${secret} leaked in ${out}`);
  }
  assert.equal(
    ZoomCraft.redactSensitiveInlineText('-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc'),
    ZoomCraft.ZOOM_TILE_AND_RAIL_CRAFT_COPY.memoProtected,
  );
  // Gate 120 preservation
  assert.equal(ZoomCraft.redactSensitiveInlineText('13,579토큰: PG'), '13,579토큰: PG');
  // Linear-time ReDoS immunity
  const t0 = performance.now();
  ZoomCraft.redactSensitiveInlineText(`${'a-'.repeat(25000)}x`);
  assert.ok(performance.now() - t0 < 500, 'redactSensitiveInlineText must stay linear-time');

  // BiDi + lone surrogates stripped
  const trimmed = ZoomCraft.craftTrimLine('hello\u202Eworld\u2066\uD800\uDC00\uD800ok');
  assert.ok(!/[\u202A-\u202E\u2066-\u2069]/.test(trimmed));
  assert.equal(trimmed.isWellFormed(), true);

  // Deep DOM (5000 levels) must not stack-overflow
  let deep = { textContent: 'deep-leaf' };
  for (let i = 0; i < 5000; i += 1) deep = { children: [deep] };
  assert.equal(typeof ZoomCraft.extractNormalizedElementText(deep), 'string');

  // Throwing getters + undefined getAttribute stub
  const hostileTree = {
    children: [
      { get hidden() { throw new Error('dead'); }, textContent: 'hidden-secret' },
      { get dataset() { throw new Error('dead'); }, textContent: 'dataset-secret' },
      { getAttribute: () => undefined, textContent: 'visible-stub' },
    ],
  };
  assert.equal(ZoomCraft.extractNormalizedElementText(hostileTree, null), 'visible-stub');

  // Throwing rootEl in applyZoomTileAndRailCraftClass
  assert.equal(ZoomCraft.applyZoomTileAndRailCraftClass({ get classList() { throw new Error('dead'); } }, true), false);

  // Null opts & Symbol askedAt
  assert.equal(ZoomCraft.shouldRenderCompactChatSummary(null), false);
  assert.equal(ZoomCraft.shouldRenderCompactChatBubbles(null), false);
  assert.equal(ZoomCraft.compactMemoPreviewLineLimit(null), 1);
  assert.equal(ZoomCraft.sanitizeMemoPreviewLines('hello', null).lines[0], 'hello');
  assert.equal(ZoomCraft.classifyPendingMemoAsk({ askedAt: Symbol('ts') }, null).state, 'stale');
  assert.equal(ZoomCraft.classifyPendingMemoAsk({ askedAt: true }, { now: 100 }).state, 'stale');
  assert.deepEqual(ZoomCraft.partitionPendingMemoAsks([], null).active, []);
  assert.equal(ZoomCraft.computeZoomOutControlScale(0.5, null), 2);
  assert.equal(ZoomCraft.resolveZoomOutCardControls(null).active, false);
});

// ── 3. EGDeskViewportExtras ──
test('BF-03 EGDeskViewportExtras: proto-key isolation, BiDi titles, bounded Infinity/tiny-step avoidCards, NaN dock/camera/nudge guards', () => {
  const dots = ViewportExtras.edgeDotModel(
    [
      { side: 'top', id: 'toString', x: 50, y: 10, distance: NaN },
      { side: 'top', id: 'constructor', x: 80, y: 10, distance: 30 },
      { side: 'top', id: '__proto__', x: 110, y: 10, distance: 20 },
      { side: 'top', id: 'c1', x: 140, y: 10, distance: 10 },
    ],
    {
      perSide: 5,
      titles: { c1: '안전\u202E카드\uD800' },
      priority: () => { throw new Error('prio-boom'); },
      gap: Infinity,
    },
  );
  for (const key of ['toString', 'constructor', '__proto__']) {
    const d = dots.find(item => item.id === key);
    assert.ok(d && !d.label.includes('function') && d.label.includes('이름 없는 카드'), `proto leak on ${key}: ${d?.label}`);
  }
  const c1 = dots.find(item => item.id === 'c1');
  assert.ok(c1 && !c1.label.includes('\u202E') && c1.label.isWellFormed());
  assert.ok(dots.every(d => Number.isFinite(d.x) && Number.isFinite(d.y)));

  // Infinite viewport & microscopic step must return immediately without hanging
  const t0 = performance.now();
  const sampleDot = [{ key: 'v:1', type: 'view', side: 'left', x: 10, y: 100, id: '1', count: 1 }];
  const sampleCards = [{ left: 0, top: 0, right: 200, bottom: 200 }];
  assert.equal(ViewportExtras.edgeDotsAvoidCards(sampleDot, { cards: sampleCards, viewport: { width: Infinity, height: 720 } }).length, 1);
  const micro = ViewportExtras.edgeDotsAvoidCards(sampleDot, { cards: sampleCards, viewport: { width: 1280, height: 720 }, step: 1e-12 });
  assert.ok(Number.isFinite(micro[0].x) && Number.isFinite(micro[0].y));
  const withNull = ViewportExtras.edgeDotsAvoidCards([null, ...sampleDot], { cards: sampleCards, viewport: { width: 1280, height: 720 }, gutter: NaN, gap: NaN });
  assert.equal(withNull.length, 2);
  assert.ok(performance.now() - t0 < 500, 'edgeDotsAvoidCards must finish promptly');

  // edgeDotsBesideDock NaN margin/step
  const beside = ViewportExtras.edgeDotsBesideDock([{ side: 'bottom', x: 400, y: 700, id: 'b1' }], {
    dock: { left: 300, right: 500, top: 660, height: 40 },
    viewport: { width: 1280 },
    margin: NaN,
    step: NaN,
  });
  assert.ok(Number.isFinite(beside[0].x) && Number.isFinite(beside[0].y));

  // zoomCameraAt overflow -> null
  assert.equal(ViewportExtras.zoomCameraAt({ pan: { x: 1e308, y: 0 }, zoom: 1e-10, nextZoom: 1e10, anchor: { x: 0, y: 0 } }), null);
  assert.equal(ViewportExtras.zoomCameraAt(null), null);

  // nudgeStatus NaN/Infinity & null opts
  const st = ViewportExtras.nudgeStatus({ x: NaN, y: Infinity });
  assert.ok(!st.includes('NaN') && !st.includes('Infinity'));
  assert.equal(ViewportExtras.nudgeStatus(null), 'x 0, y 0 — Enter 적용 · Esc 취소');
  assert.deepEqual(ViewportExtras.nudgeDelta('ArrowLeft', null), { dx: -16, dy: 0 });

  // sameCamera NaN tolerance & null opts
  const cam = { pan: { x: 10, y: 20 }, zoom: 1 };
  assert.equal(ViewportExtras.sameCamera(cam, cam, { panTolerance: NaN, zoomTolerance: NaN }), true);
  assert.equal(ViewportExtras.sameCamera(cam, cam, null), true);
  assert.equal(ViewportExtras.edgeDotsVisible(null), true);
  assert.equal(ViewportExtras.parseZoomPercentInput({ toString() { throw new Error('boom'); } }, null).ok, false);
});

// ── 4. EGDeskSpatialAudit ──
test('BF-04 EGDeskSpatialAudit: isolates throwing node getters, detects cyclic parentElement, fixes opacity:null, rejects null rect bounds', () => {
  const doc = {
    documentElement: { clientWidth: 1280, clientHeight: 720, nodeType: 1, parentElement: null, hasAttribute: () => false, getAttribute: () => null, matches: () => false },
    body: null,
    defaultView: {
      innerWidth: 1280,
      innerHeight: 720,
      getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: null, pointerEvents: 'auto', overflowX: 'visible', overflowY: 'visible', position: 'static' }),
    },
    elementFromPoint: () => null,
  };
  doc.documentElement.ownerDocument = doc;
  const goodRoot = {
    nodeType: 1, ownerDocument: doc, isConnected: true, parentElement: doc.documentElement,
    getRootNode: () => doc, hasAttribute: () => false, getAttribute: () => null, matches: () => false, contains: () => false,
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 210, bottom: 110 }),
  };
  const hostileRoot = { get isConnected() { throw new Error('dead-wrapper'); }, nodeType: 1, ownerDocument: doc };
  const cycA = { ...goodRoot };
  const cycB = { ...goodRoot, parentElement: cycA };
  cycA.parentElement = cycB;

  const res = SpatialAudit.readSpatialAudit({
    document: doc,
    items: [{ root: goodRoot }, { root: hostileRoot }, { root: cycA }],
    isCurrent: () => true,
  });
  assert.equal(res.status, 'observed');
  assert.equal(res.items.length, 3);
  assert.equal(res.items[0].card.visibility, 'visible');
  assert.ok(res.items[1].card.warnings.includes('TARGET_READ_UNKNOWN'));
  assert.ok(res.items[2].card.warnings.includes('TARGET_READ_UNKNOWN'));

  assert.equal(SpatialAudit.intersectSpatialRects({ left: null, top: 0, right: 50, bottom: 50 }, { left: 0, top: 0, right: 50, bottom: 50 }), null);
  assert.equal(SpatialAudit.intersectSpatialRects({ left: '0', top: 0, right: 50, bottom: 50 }, { left: 0, top: 0, right: 50, bottom: 50 }), null);
  const throwingRect = { get left() { throw new Error('boom'); }, top: 0, right: 10, bottom: 10 };
  assert.equal(SpatialAudit.intersectSpatialRects(throwingRect, { left: 0, top: 0, right: 10, bottom: 10 }), null);
  assert.deepEqual(SpatialAudit.spatialSamplePoints(throwingRect), []);
});

// ── 5. EGDeskDragSnap ──
test('BF-05 EGDeskDragSnap: destroy() permanently seals preview against resurrection, sanitizes BiDi labels, guards null/throwing DOM', () => {
  assert.equal(DragSnap.resolveDragSnapZone(null), null);
  let creates = 0;
  const body = { children: [], appendChild(n) { n.parentNode = body; n.isConnected = true; this.children.push(n); } };
  const makeEl = (tag) => {
    creates += 1;
    const attrs = new Map();
    const cls = new Set();
    return {
      tagName: tag, id: '', className: '', hidden: false, style: {}, textContent: '', children: [],
      isConnected: false, parentNode: null,
      appendChild(c) { c.parentNode = this; this.children.push(c); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      classList: { add: c => cls.add(c), remove: c => cls.delete(c), contains: c => cls.has(c) },
      querySelector: () => null,
      remove() { this.isConnected = false; body.children = body.children.filter(c => c !== this); },
    };
  };
  const preview = DragSnap.createDragSnapPreview({ body, getElementById: () => null, createElement: makeEl }, null);
  const snap = { zone: 'focus', side: null, label: '전체 화면\u202E\x07\uD800', previewRect: { left: 10, top: 10, width: 300, height: 200 } };
  assert.equal(preview.show(snap), true);
  const labelNode = preview.element.children[0].children[0].children[0];
  assert.equal(labelNode.textContent, '전체 화면');

  preview.destroy();
  const countAtDestroy = creates;
  assert.equal(preview.show(snap), false);
  assert.equal(creates, countAtDestroy);
  assert.equal(body.children.length, 0);
  assert.equal(preview.isVisible(), false);

  const badPreview = DragSnap.createDragSnapPreview({ getElementById() { throw new Error('dead'); }, createElement() { throw new Error('dead'); } });
  assert.equal(badPreview.show(snap), false);
  assert.equal(badPreview.show({ get previewRect() { throw new Error('dead'); } }), false);
});

// ── 6. EGDeskCanvasMarquee ──
test('BF-06 EGDeskCanvasMarquee: rejects infinite rects, isolates throwing candidates/getters, guards null opts & non-string IDs', () => {
  const infRect = CanvasMarquee.computeMarqueeRect(-1e308, 0, 1e308, 100);
  assert.equal(infRect.hasArea, false);
  assert.equal(infRect.width, 0);

  const good = {
    id: 'c1', isConnected: true, hidden: false,
    classList: { contains: () => false },
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 50, bottom: 50, width: 40, height: 40 }),
  };
  const infNode = {
    id: 'c2', isConnected: true, hidden: false,
    classList: { contains: () => false },
    getBoundingClientRect: () => ({ left: -Infinity, top: 0, right: Infinity, bottom: 100 }),
  };
  const throwing = { get isConnected() { throw new Error('dead'); } };
  assert.deepEqual(
    CanvasMarquee.collectMarqueeHits({ left: 0, top: 0, right: 100, bottom: 100, hasArea: true }, [throwing, infNode, good]),
    [good],
  );
  assert.deepEqual(
    CanvasMarquee.collectMarqueeHits({ left: -Infinity, top: 0, right: Infinity, bottom: 100, hasArea: true }, [good]),
    [],
  );
  assert.equal(CanvasMarquee.isSpatialFrameTarget({ closest() { throw new Error('dead'); } }), false);
  assert.equal(CanvasMarquee.isEmptyDeskTarget(good, null), false);
  assert.equal(CanvasMarquee.hasLeftDragPanMoved(0, 0, 10, 10, null), true);
  assert.equal(CanvasMarquee.isMarqueeShapeFollowEnabled(null), false);
  assert.equal(CanvasMarquee.isLeftDragPanEnabled(null), false);
  assert.deepEqual(CanvasMarquee.resolveFollowShapes(good, [throwing], null), []);
  assert.deepEqual(CanvasMarquee.resolveMoveSeedIds({ get id() { throw new Error('dead'); } }, ['a']), []);
  assert.equal(CanvasMarquee.isMarqueeCancelKey({ get key() { throw new Error('dead'); } }), false);
  assert.deepEqual(
    CanvasMarquee.snapshotMarqueeSelection({ querySelectorAll() { throw new Error('dead'); }, getElementById() { throw new Error('dead'); } }, Symbol('id')),
    { entities: [], active: null },
  );
});

// ── 7. EGDeskQuietSuggestRetry ──
test('BF-07 EGDeskQuietSuggestRetry: throwing error getters, null/empty/Symbol delays, null opts, throwing timer/AbortController cleanup', async () => {
  const hostileErr = { get name() { throw new Error('getter'); } };
  assert.equal(QuietRetry.isAbortSuggestError(hostileErr), false);
  assert.equal(QuietRetry.isRetryableSuggestError(hostileErr), false);

  for (const bad of [null, undefined, '', '   ', false, Symbol('d'), NaN, -1, Infinity]) {
    assert.equal(QuietRetry.quietSuggestRetryDelayMs(0, [bad]), 350);
  }
  assert.equal(QuietRetry.shouldRetrySuggestError({ status: 503 }, null), true);
  assert.equal(QuietRetry.shouldShowSuggestErrorBanner({ status: 'error', error: 'x' }, null), true);
  assert.equal(QuietRetry.quietSuggestFailureEntry(null, null).status, 'idle');

  const ctrl1 = QuietRetry.createQuietSuggestRetryController({
    maxRetries: 1,
    setTimeout: () => { throw new Error('timer-dead'); },
    clearTimeout: () => {},
    AbortController: function BadAC() { throw new Error('ac-dead'); },
  });
  let quietCalled = 0;
  const r1 = await ctrl1.run('t1', async () => { throw { status: 503 }; }, { onQuietFailure: () => { quietCalled += 1; } });
  assert.equal(r1.status, 'quiet-failed');
  assert.equal(quietCalled, 1);
  assert.equal(ctrl1.pendingCount(), 0);
  assert.equal(ctrl1.hasPendingRetry('t1'), false);

  const ctrl2 = QuietRetry.createQuietSuggestRetryController({
    maxRetries: 1,
    setTimeout: () => undefined,
    clearTimeout: () => {},
  });
  const p = ctrl2.run('t2', async () => { throw { status: 503 }; });
  await Promise.resolve();
  assert.equal(ctrl2.hasPendingRetry('t2'), false);
  assert.equal(ctrl2.pendingCount(), 0);
  ctrl2.dispose();
  await p;
});

// ── 8. EGDeskContextSuggestSettings ──
test('BF-08 EGDeskContextSuggestSettings: which===229 IME guard, error secret redaction + Gate 120, path traversal/BiDi rejection, strict withNeverSuggest', async () => {
  for (const bad of ['/Users/me/../../etc/passwd', '/Users/me/../other', '/Users/me/\u202Eprivate', '/Users/me/\uD800bad']) {
    assert.deepEqual(ContextSuggest.neverSuggestEntryFromInput(bad), { error: 'invalid' }, bad);
    assert.equal(ContextSuggest.neverSuggestEntryForSource({ kind: 'file', folderPath: bad }), null, bad);
  }
  assert.equal(ContextSuggest.pathInFolder('/Users/me/private/../public/ok.txt', '/Users/me/private'), false);
  assert.equal(ContextSuggest.pathInFolder('/Users/me/private/ok.txt', '/Users/me/private'), true);

  const norm = ContextSuggest.normalizeSuggestSettings({
    mode: 'always',
    neverSuggest: [
      { kind: 'folder', path: '/a/../b' },
      { kind: 'folder', path: '/ok/\u202Edir' },
      { kind: 'folder', path: '/good/dir' },
    ],
  });
  assert.deepEqual(norm.neverSuggest, [{ kind: 'folder', path: '/good/dir' }]);

  assert.equal(ContextSuggest.withNeverSuggest([], { kind: 'site' }).error, 'invalid');
  assert.equal(ContextSuggest.withNeverSuggest([], { kind: 'site', host: 'javascript:alert(1)' }).error, 'invalid');
  assert.equal(ContextSuggest.withNeverSuggest([], { kind: 'folder', path: 'relative' }).error, 'invalid');
  assert.deepEqual(
    ContextSuggest.withNeverSuggest([], { kind: 'site', host: 'bank.example.com', leaked: true }),
    { neverSuggest: [{ kind: 'site', host: 'bank.example.com' }] },
  );
  assert.equal(ContextSuggest.neverSuggestLabel({ kind: 'site' }), '');
  assert.equal(ContextSuggest.neverSuggestActionLabel({ kind: 'folder' }), '');
  assert.equal(ContextSuggest.neverSuggestEntryForSource(null), null);
  assert.deepEqual(ContextSuggest.markSuggestSignal({ ref: 'r1', kind: 'browser' }, null), { ref: 'r1', kind: 'browser' });

  const fb = ContextSuggest.CONTEXT_SUGGEST_FEEDBACK_TEXT.added('site\u202E\x00\uD800');
  assert.ok(!fb.includes('\u202E') && !fb.includes('\x00') && fb.isWellFormed());

  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    return {
      tagName: tag, className: '', textContent: '', value: '', children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      append(...ns) { this.children.push(...ns); },
      addEventListener(t, fn) { listeners.set(t, fn); },
      fire(t, ev) { return listeners.get(t)?.(ev); },
      find(pred) {
        if (pred(this)) return this;
        for (const c of this.children) { const f = c.find(pred); if (f) return f; }
        return null;
      },
    };
  };
  let calls = 0;
  const sec = ContextSuggest.renderContextSuggestSettings({
    document: { createElement: makeNode },
    view: { status: 'ready', value: { mode: 'always', neverSuggest: null } },
    onAdd: async () => {
      calls += 1;
      if (calls === 1) throw new Error('err Bearer secretToken99999 x-api-key: mysecret12345 13,579토큰: PG');
      throw { get message() { throw new Error('getter-boom'); } };
    },
  });
  const input = sec.find(n => n.getAttribute('data-testid') === 'settings-context-suggest-input');
  const status = sec.find(n => n.getAttribute('data-testid') === 'settings-context-suggest-status');
  input.value = 'bank.example.com';

  await input.fire('keydown', { key: 'Enter', which: 229 });
  await input.fire('keydown', { key: 'Process' });
  assert.equal(calls, 0);

  await input.fire('keydown', { key: 'Enter' });
  assert.equal(calls, 1);
  assert.ok(!status.textContent.includes('secretToken99999') && !status.textContent.includes('mysecret12345'));
  assert.ok(status.textContent.includes('13,579토큰: PG'));

  await input.fire('keydown', { key: 'Enter' });
  assert.equal(status.textContent, ContextSuggest.CONTEXT_SUGGEST_SETTINGS_TEXT.unavailable);
});

// ── 9. EGDeskDeskWideTable ──
test('BF-09 EGDeskDeskWideTable: Infinity scrollWidth, null/negative tolerance, null opts, throwing sibling isolation', () => {
  assert.equal(DeskWideTable.hasHorizontalOverflow({ clientWidth: 365, scrollWidth: Infinity }), false);
  assert.equal(DeskWideTable.hasHorizontalOverflow({ clientWidth: 365, scrollWidth: 366 }, null), false);
  assert.equal(DeskWideTable.hasHorizontalOverflow({ clientWidth: 365, scrollWidth: 365 }, -10), false);
  assert.equal(DeskWideTable.evaluateDeskWideTableCanvasMutations([], null, Symbol('sig')).shouldSync, true);

  const rootCls = new Set([DeskWideTable.DESK_WIDE_TABLE_CLIP_CLASS]);
  const attrs = new Map();
  const mkNode = (prefix, extra = {}) => ({
    classList: { contains: () => false },
    getAttribute: k => attrs.get(`${prefix}:${k}`) ?? null,
    setAttribute: (k, v) => attrs.set(`${prefix}:${k}`, v),
    removeAttribute: k => attrs.delete(`${prefix}:${k}`),
    ...extra,
  });
  const goodBlock = mkNode('b', { clientWidth: 300, scrollWidth: 900 });
  const goodCard = mkNode('c', { id: 'good', hidden: false, querySelectorAll: () => [goodBlock] });
  const badCard = { hidden: false, classList: { contains: () => false }, querySelectorAll() { throw new Error('dead'); } };
  const doc = {
    documentElement: { classList: { contains: c => rootCls.has(c) } },
    querySelectorAll: (sel) => (sel.includes('#egd-canvas-layer') ? [badCard, goodCard] : []),
  };
  assert.deepEqual(DeskWideTable.syncDeskWideTableOverflow(doc, null), { overflowBlocks: 1, overflowCards: 1 });
});

// ── 10. EGDeskWheelByInput ──
test('BF-10 EGDeskWheelByInput: Infinity overflow guards, Symbol safety, cyclic parentNode, throwing deps, queue overflow', async () => {
  assert.equal(WheelByInput.wheelDeltaPixels(1e308, WheelByInput.DOM_DELTA_LINE), 0);
  assert.equal(WheelByInput.wheelDeltaPixels(1e308, WheelByInput.DOM_DELTA_PAGE, 1000), 0);
  assert.equal(WheelByInput.wheelDeltaPixels(Symbol('x'), WheelByInput.DOM_DELTA_LINE), 0);

  const weirdNode = { scrollHeight: 1e308, clientHeight: -1e308, scrollTop: 0 };
  const applied = WheelByInput.applyElementScroll(weirdNode, 'y', 1e308);
  assert.ok(Number.isFinite(applied.after) && Number.isFinite(weirdNode.scrollTop));

  const cycA = { scrollHeight: 100, clientHeight: 100, scrollTop: 0 };
  const cycB = { scrollHeight: 100, clientHeight: 100, scrollTop: 0, parentNode: cycA };
  cycA.parentNode = cycB;
  assert.equal(WheelByInput.nearestScrollableAncestor(cycA, { contains: () => true }), null);

  assert.equal(WheelByInput.pickWheelScrollTarget(null).kind, 'none');
  const card = { id: 'c1', classList: { contains: () => false } };
  assert.equal(
    WheelByInput.pickWheelScrollTarget(
      { target: card, activeCard: card },
      { cardOf: () => card, isAgentLeased: () => { throw new Error('boom'); }, isBrowserCard: 'bad' },
    ).kind,
    'none',
  );

  const sent = [];
  let release;
  const q = WheelByInput.createBrowserScrollQueue((_c, payload) => { sent.push(payload.value); return new Promise(r => { release = r; }); });
  const bCard = { isConnected: true };
  q.add(bCard, 10);
  q.add(bCard, 1e308);
  q.add(bCard, 1e308);
  release();
  await new Promise(r => setTimeout(r, 10));
  assert.ok(sent.length === 2 && sent.every(Number.isFinite));
});

// ── 11. EGDeskEdgePan ──
test('BF-11 EGDeskEdgePan: prevents Infinity velocity overflow, null opts crash, rAF deadlock & stale handle on sync/throwing timers', () => {
  assert.equal(EdgePan.computeEdgePanVelocity(null).active, false);
  const vel = EdgePan.computeEdgePanVelocity({
    clientX: 5, clientY: 300, viewportWidth: 1280, viewportHeight: 720,
    minSpeedPx: 1e308, maxSpeedPx: 1e308, zoom: 0.05, frameDeltaMs: 50,
  });
  assert.ok(Number.isFinite(vel.dxPan) && Number.isFinite(vel.dxWorld));

  const loopThrow = EdgePan.createEdgePanLoop({
    getState: () => ({ clientX: 5, clientY: 300, viewportWidth: 1280, viewportHeight: 720 }),
    requestFrame: () => { throw new Error('no-raf'); },
    cancelFrame: () => {},
  });
  assert.throws(() => loopThrow.start());
  assert.equal(loopThrow.isRunning(), false);

  const cancelled = [];
  const loopSync = EdgePan.createEdgePanLoop({
    getState: () => null,
    requestFrame: (fn) => { fn(16); return 999; },
    cancelFrame: (id) => { cancelled.push(id); },
  });
  loopSync.start();
  assert.equal(loopSync.isRunning(), false);
  loopSync.stop();
  assert.deepEqual(cancelled, []);

  const loopBadNow = EdgePan.createEdgePanLoop({
    getState: () => ({ clientX: 5, clientY: 300, viewportWidth: 1280, viewportHeight: 720 }),
    requestFrame: () => 1,
    cancelFrame: () => {},
    now: () => { throw new Error('clock-dead'); },
  });
  loopBadNow.start();
  assert.throws(() => loopBadNow.tick(undefined));
  assert.equal(loopBadNow.isRunning(), false);
});

// ── 12. EGDeskCardScrollFrames ──
test('BF-12 EGDeskCardScrollFrames: isolates throwing windowGlobal.isClosed, null registry opts, throwing sharedData, O(N) dedup, bounded subtree', () => {
  const regNull = CardScrollFrames.createCardWheelLockRegistry(null);
  assert.deepEqual(regNull.lockedBrowserIds(), []);

  let sent = 0;
  const badFrame = { currentWindowGlobal: { get isClosed() { throw new Error('dead-wg'); } } };
  const goodFrame = { currentWindowGlobal: { isClosed: false, getActor: () => ({ sendAsyncMessage: () => { sent += 1; } }) } };
  const browser = { browsingContext: { browserId: 42, getAllBrowsingContextsInSubtree: () => [badFrame, goodFrame] } };
  const reg = CardScrollFrames.createCardWheelLockRegistry({ sharedData: new Map() });
  const r = reg.setLock(browser, true);
  assert.equal(r.sent, 1);
  assert.equal(r.skipped, 1);
  assert.equal(sent, 1);

  assert.equal(CardScrollFrames.publishWheelLinePass(true, { get set() { throw new Error('dead'); } }).ok, false);
  // Bounded subtree cap (2048)
  const hugeSubtree = Array.from({ length: 3000 }, (_, i) => ({ id: i }));
  assert.equal(CardScrollFrames.browserBrowsingContexts({ browsingContext: { getAllBrowsingContextsInSubtree: () => hugeSubtree } }).length, 2048);
  // O(N) dedup on large array
  const t0 = performance.now();
  const largeIds = Array.from({ length: 30000 }, (_, i) => (i % 15000) + 1);
  assert.equal(CardScrollFrames.lockedBrowserIdsFromShared(largeIds).length, 15000);
  assert.ok(performance.now() - t0 < 500);
});

// ── 13. EGDeskAgentIdentityView ──
test('BF-13 EGDeskAgentIdentityView: strips BiDi/surrogates in names & rejects BiDi paths, fixes sync-timer/NaN delay/dispose retention, isolates throws', async () => {
  assert.equal(AgentIdentity.pathInsideRoot('/repo', '/repo/report_\u202Egpj.exe'), null);
  assert.equal(AgentIdentity.pathInsideRoot('/repo', '/repo/bad_\uD800.txt'), null);
  assert.equal(AgentIdentity.pathInsideRoot('/repo', '/repo/ok.txt'), 'ok.txt');

  const rows = AgentIdentity.agentWorkingRows([{ runId: 'r1', status: 'running', authorName: 'Codex\u202Eadmin\x00\uD800' }], null);
  assert.equal(rows[0].name, 'Codex admin');

  assert.equal(AgentIdentity.agentAvatarImageSource({ get assetId() { throw new Error('boom'); } }, `img-${'a'.repeat(64)}`), null);
  assert.equal(AgentIdentity.cardAgentIdentityView({ mode: 'operating' }, { name: undefined }).name, '');

  const throwingEntry = { get clientThreadId() { throw new Error('dead'); } };
  assert.equal(AgentIdentity.resolveCardAgentIdentity([throwingEntry], null), null);

  const delays = [];
  const cancelled = [];
  let attempts = 0;
  const cache = AgentIdentity.createAvatarImageCache({
    load: async () => { attempts += 1; throw new Error('offline'); },
    retryDelays: [NaN, -100],
    setTimer: (fn, ms) => {
      delays.push(ms);
      if (attempts === 1) { fn(); return 42; }
      return 43;
    },
    clearTimer: (id) => { cancelled.push(id); },
  });
  cache.get(`img-${'b'.repeat(64)}`);
  await new Promise(r => setTimeout(r, 20));
  assert.ok(delays.length >= 1 && delays.every(d => Number.isFinite(d) && d >= 0));
  cache.dispose();
  assert.ok(!cancelled.includes(42));
});

// ── 14. EGDeskScreenLabels ──
test('BF-14 EGDeskScreenLabels: destroy() blocks resurrection, layer-swap throw frees resize listener, sync rAF does not jam, Infinity math guarded', () => {
  assert.equal(ScreenLabels.fixedBoardLabelScale(1e-320).far, false);
  assert.ok(Number.isFinite(ScreenLabels.screenSizeInWorld({ width: 120, height: 30 }, 1e-310).width));
  assert.equal(ScreenLabels.hudPositionForSlot({ left: 1e307, top: 1e307 }), null);
  assert.equal(ScreenLabels.screenLabelsActive({ getAttribute() { throw new Error('dead'); } }), false);

  const makeEl = (tag) => {
    const attrs = new Map();
    const cls = new Set();
    return {
      tagName: tag, id: '', className: '', hidden: false, style: {}, children: [],
      offsetWidth: 100, offsetHeight: 24, isConnected: true, parentElement: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      classList: { add: c => cls.add(c), remove: c => cls.delete(c), contains: c => cls.has(c) },
      appendChild(c) { c.parentElement = this; c.isConnected = true; this.children.push(c); return c; },
      insertBefore(c) { c.parentElement = this; c.isConnected = true; this.children.push(c); return c; },
      querySelector: () => null,
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 24 }),
      remove() { this.isConnected = false; this.parentElement = null; },
    };
  };
  const root = makeEl('html');
  root.classList.add(ScreenLabels.SCREEN_LABELS_LOOK_CLASS);
  root.setAttribute(ScreenLabels.SCREEN_LABELS_CHROME_ATTR, '1');
  const resizeListeners = new Set();
  let syncRafCalls = 0;
  const win = {
    addEventListener(t, fn) { if (t === 'resize') resizeListeners.add(fn); },
    removeEventListener(t, fn) { if (t === 'resize') resizeListeners.delete(fn); },
    requestAnimationFrame(fn) { syncRafCalls += 1; fn(); return 77; },
    cancelAnimationFrame() {},
    getComputedStyle: () => ({ display: 'block' }),
  };
  let layer = makeEl('div');
  let observeCalls = 0;
  class FlakyMO {
    observe() { observeCalls += 1; if (observeCalls === 2) throw new Error('observe-fail'); }
    disconnect() {}
  }
  const hud = ScreenLabels.createResourceGadgetHud({
    document: { documentElement: root, createElement: makeEl },
    window: win,
    getLayer: () => layer,
    getZoom: () => 1,
    MutationObserverCtor: FlakyMO,
  });
  const gadget = makeEl('div');
  const toolbar = makeEl('div');
  assert.equal(hud.sync({ gadget, toolbar }), true);
  assert.equal(resizeListeners.size, 1);

  hud.schedule();
  hud.schedule();
  assert.equal(syncRafCalls, 2);

  layer = makeEl('div');
  hud.sync({ gadget, toolbar });
  assert.equal(resizeListeners.size, 0);

  hud.destroy();
  assert.equal(hud.sync({ gadget, toolbar }), false);
  assert.equal(hud.getHost(), null);
  assert.equal(hud.sync(null), false);
});

// ── 15. Mutation / Negative Control Proofs ──
test('BF-15 Mutation controls: reverting key fixes in ViewportExtras, ContextSuggestSettings, ScreenLabels, and ZoomTileRailCraft is caught', async (t) => {
  // 1) Revert Object.hasOwn in EGDeskViewportExtras
  await withMutatedModule(
    t,
    'EGDeskViewportExtras.sys.mjs',
    (src) => src.replace(
      "else if (titles && typeof titles === 'object' && (typeof id === 'string' || typeof id === 'number') && Object.hasOwn(titles, id)) {\n        value = titles[id];\n      }",
      'else { value = titles?.[id]; }',
    ),
    (Mod) => {
      const dots = Mod.edgeDotModel([{ side: 'top', id: 'toString', x: 50, y: 10 }], { titles: {} });
      assert.match(dots[0].label, /function/, 'reverted titles lookup must leak Object.prototype.toString');
    },
  );

  // 2) Revert which===229 IME guard in EGDeskContextSuggestSettings
  await withMutatedModule(
    t,
    'EGDeskContextSuggestSettings.sys.mjs',
    (src) => src.replace(
      "if (event?.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.which === 229 || event.key === 'Process') return undefined",
      "if (event?.key !== 'Enter' || event.isComposing || event.keyCode === 229) return undefined",
    ),
    async (Mod) => {
      let submitted = 0;
      const listeners = new Map();
      const mk = () => ({
        children: [], attrs: new Map(), value: '',
        setAttribute(k, v) { this.attrs.set(k, v); },
        getAttribute(k) { return this.attrs.get(k) ?? null; },
        removeAttribute(k) { this.attrs.delete(k); },
        append(...ns) { this.children.push(...ns); },
        addEventListener(type, fn) { listeners.set(`${this.attrs.get('data-testid')}:${type}`, fn); },
        find(p) { if (p(this)) return this; for (const c of this.children) { const f = c.find(p); if (f) return f; } return null; },
      });
      const sec = Mod.renderContextSuggestSettings({
        document: { createElement: mk },
        view: { status: 'ready', value: { mode: 'always', neverSuggest: [] } },
        onAdd: async () => { submitted += 1; },
      });
      sec.find(n => n.getAttribute('data-testid') === 'settings-context-suggest-input').value = 'bank.example.com';
      await listeners.get('settings-context-suggest-input:keydown')({ key: 'Enter', which: 229 });
      assert.equal(submitted, 1, 'reverted IME guard must allow premature submit on which===229');
    },
  );

  // 3) Revert destroyed resurrection guard in EGDeskScreenLabels
  await withMutatedModule(
    t,
    'EGDeskScreenLabels.sys.mjs',
    (src) => src.replace('destroyed = true;', '/* mutation: no destroyed flag */'),
    (Mod) => {
      const mk = () => {
        const a = new Map(); const c = new Set();
        return {
          style: {}, offsetWidth: 80, offsetHeight: 20, isConnected: true, parentElement: null,
          setAttribute: (k, v) => a.set(k, v), getAttribute: (k) => a.get(k) ?? null, removeAttribute: (k) => a.delete(k),
          classList: { add: x => c.add(x), contains: x => c.has(x) },
          appendChild(x) { x.parentElement = this; x.isConnected = true; return x; },
          insertBefore(x) { x.parentElement = this; x.isConnected = true; return x; },
          querySelector: () => null, getBoundingClientRect: () => ({ left: 1, top: 2, width: 80, height: 20 }),
          remove() { this.isConnected = false; },
        };
      };
      const root = mk();
      root.classList.add(Mod.SCREEN_LABELS_LOOK_CLASS);
      root.setAttribute(Mod.SCREEN_LABELS_CHROME_ATTR, '1');
      const hud = Mod.createResourceGadgetHud({ document: { documentElement: root, createElement: mk } });
      hud.destroy();
      assert.equal(hud.sync({ gadget: mk(), toolbar: mk() }), true, 'reverted destroyed guard must resurrect HUD after destroy()');
      assert.notEqual(hud.getHost(), null, 'reverted destroyed guard must re-mount host');
    },
  );

  // 4) Revert hyphenated secret key regex in EGDeskZoomTileRailCraft
  await withMutatedModule(
    t,
    'EGDeskZoomTileRailCraft.sys.mjs',
    (src) => src.replace(
      "const SECRET_KEY_ASSIGN_RE = /\\b([A-Za-z0-9_-]+)([\"']?[ \\t]*[=:][ \\t]*)/g;",
      'const SECRET_KEY_ASSIGN_RE = /\\b([A-Za-z0-9_]+)([ \\t]*[=:][ \\t]*)/g;',
    ),
    (Mod) => {
      const leaked = Mod.redactSensitiveInlineText('x-api-key: supersecret12345');
      assert.ok(leaked.includes('supersecret12345'), 'reverted regex must leak x-api-key secret');
    },
  );
});
