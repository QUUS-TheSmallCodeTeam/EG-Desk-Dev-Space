// 임시 이름(승인 대기): scripts/egdesk-rem-overlay-tail-1216.test.mjs
// Pure-Node regression suite for Round 20261216 lane rem-overlay-tail-1216
// auditing the 15 remaining untouched overlay/resources/*.sys.mjs modules
// (12 modules with genuine reproducible defects fixed; 3 clean/mirrored skipped).
import test from 'node:test';
import assert from 'node:assert/strict';

import * as WheelByInput from '../overlay/resources/EGDeskWheelByInput.sys.mjs';
import * as AgentIdentityView from '../overlay/resources/EGDeskAgentIdentityView.sys.mjs';
import * as Trackpad3F from '../overlay/resources/EGDeskTrackpadThreeFinger.sys.mjs';
import * as RevealTransition from '../overlay/resources/EGDeskRevealTransition.sys.mjs';
import * as OntoCard from '../overlay/resources/EGDeskOntoCard.sys.mjs';
import * as KbResize from '../overlay/resources/EGDeskCardChromeKbResize.sys.mjs';
import * as BoardMembership from '../overlay/resources/EGDeskBoardMembership.sys.mjs';
import * as FlyFx from '../overlay/resources/EGDeskFlyFx.sys.mjs';
import * as ResourceReadout from '../overlay/resources/EGDeskResourceReadout.sys.mjs';
import * as PlaceNav from '../overlay/resources/EGDeskPlaceNav.sys.mjs';
import * as CanvasRedesign from '../overlay/resources/EGDeskCanvasRedesign.sys.mjs';
import * as DesignTokens from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { enumerateCanvasChecks } from '../overlay/resources/EGDeskCanvasDesignCheck.sys.mjs';

const flushMicrotasks = async (n = 8) => {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
};

// ---------------------------------------------------------------------------
// 1. EGDeskWheelByInput.sys.mjs
// ---------------------------------------------------------------------------
test('1. EGDeskWheelByInput: sanitizes Infinity/NaN deltas, prevents WeakMap crash, clears disconnected slot, guards throwing contains', async () => {
  assert.deepEqual(WheelByInput.wheelScrollAxis({ deltaX: Infinity, deltaY: 3 }), { axis: 'y', raw: 3 });
  assert.deepEqual(WheelByInput.wheelScrollAxis({ deltaX: -Infinity, deltaY: -Infinity }), { axis: 'y', raw: 0 });
  assert.equal(WheelByInput.wheelDeltaPixels(Infinity, WheelByInput.DOM_DELTA_LINE), 0);
  assert.equal(WheelByInput.wheelDeltaPixels(0, WheelByInput.DOM_DELTA_PAGE, Infinity), 0, '0 * Infinity must not become NaN');
  assert.equal(Number.isFinite(WheelByInput.wheelDeltaPixels(1, WheelByInput.DOM_DELTA_PAGE, Infinity)), true);

  assert.equal(WheelByInput.isScrollableOnAxis({ clientHeight: Infinity, scrollHeight: Infinity }, 'y'), false);
  assert.equal(WheelByInput.canScrollToward({ clientHeight: Infinity, scrollHeight: Infinity, scrollTop: 0 }, 'y', 1), false);
  assert.equal(WheelByInput.visibleSize({ clientHeight: Infinity }, 'y'), 0);

  const node = { clientHeight: 100, scrollHeight: 500, scrollTop: Infinity };
  const scrolled = WheelByInput.applyElementScroll(node, 'y', -Infinity);
  assert.equal(Number.isFinite(scrolled.after), true);
  assert.equal(Number.isFinite(node.scrollTop), false, 'unchanged because finite delta=0 and before=0');
  assert.deepEqual(WheelByInput.applyElementScroll('not-a-node', 'y', 20), { moved: false, before: 0, after: 0, max: 0 });

  // Throwing card.contains & null deps must not crash
  const throwingCard = { contains() { throw new TypeError('foreign node'); } };
  assert.equal(WheelByInput.nearestScrollableAncestor({ parentNode: null }, throwingCard, 'y', 1), null);
  assert.equal(WheelByInput.pickWheelScrollTarget({ target: null, activeCard: null }, null).kind, 'none');

  // Browser scroll queue: rejects Infinity and non-object card; clears pending delta when disconnected
  const driven = [];
  let release;
  const queue = WheelByInput.createBrowserScrollQueue((card, payload) => {
    driven.push(payload.value);
    return new Promise(resolve => { release = resolve; });
  });
  const card = { isConnected: true };
  assert.equal(queue.add(card, Infinity), false);
  assert.equal(queue.add(card, -Infinity), false);
  assert.equal(queue.add('not-an-object', 40), false);
  assert.equal(queue.pendingFor('not-an-object'), null);
  assert.deepEqual(driven, []);

  assert.equal(queue.add(card, 40), true);
  assert.equal(queue.add(card, 60), true);
  card.isConnected = false;
  release();
  await flushMicrotasks();
  assert.deepEqual(driven, [40]);
  assert.deepEqual(queue.pendingFor(card), { delta: 0, inFlight: false });
});

// ---------------------------------------------------------------------------
// 2. EGDeskAgentIdentityView.sys.mjs
// ---------------------------------------------------------------------------
test('2. EGDeskAgentIdentityView: isolates onChange/setTimer errors, supports dispose, blocks undefined===undefined leaks, deduplicates NFD/NFC paths', async () => {
  const ASSET = `img-${'a'.repeat(64)}`;
  const PNG = Buffer.alloc(64, 7).toString('base64');
  const photo = { assetId: ASSET, mediaType: 'image/png', imageBase64: PNG };

  // 2a. Throwing onChange must NOT schedule spurious retry after load succeeded
  const timers = [];
  let loads = 0;
  const cacheOnChangeErr = AgentIdentityView.createAvatarImageCache({
    load: async () => { loads += 1; return photo; },
    onChange: () => { throw new Error('UI redraw boom'); },
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
  });
  cacheOnChangeErr.get(ASSET);
  await flushMicrotasks();
  assert.equal(loads, 1);
  assert.equal(timers.length, 0, 'successful load must not schedule retry when onChange throws');
  assert.equal(cacheOnChangeErr.get(ASSET), `data:image/png;base64,${PNG}`);

  // 2b. Throwing setTimer must NOT produce an unhandled promise rejection
  const unhandled = [];
  const onUnhandled = (err) => { unhandled.push(err); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const cacheBadTimer = AgentIdentityView.createAvatarImageCache({
      load: async () => { throw new Error('offline'); },
      setTimer: () => { throw new Error('timer unavailable'); },
    });
    cacheBadTimer.get(ASSET);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(unhandled.length, 0, 'throwing setTimer must be caught without unhandled rejection');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }

  // 2c. dispose() cancels queued retry timers and suppresses post-dispose loads/callbacks
  const scheduled = new Map();
  const cancelled = [];
  let nextId = 1;
  let postDisposeChanges = 0;
  let resolveInFlight;
  const cacheDispose = AgentIdentityView.createAvatarImageCache({
    load: () => new Promise((resolve, reject) => {
      if (!resolveInFlight) { resolveInFlight = resolve; return; }
      reject(new Error('fail'));
    }),
    onChange: () => { postDisposeChanges += 1; },
    setTimer: (fn, ms) => { const id = nextId++; scheduled.set(id, { fn, ms }); return id; },
    clearTimer: (id) => { cancelled.push(id); scheduled.delete(id); },
  });
  const ASSET2 = `img-${'b'.repeat(64)}`;
  cacheDispose.get(ASSET); // in-flight
  cacheDispose.get(ASSET2); // rejects -> schedules retry timer
  await flushMicrotasks();
  assert.equal(scheduled.size, 1);
  assert.equal(typeof cacheDispose.dispose, 'function');
  cacheDispose.dispose();
  assert.equal(cancelled.length, 1, 'dispose cancels active retry timer');
  assert.equal(scheduled.size, 0);
  resolveInFlight(photo);
  await flushMicrotasks();
  assert.equal(postDisposeChanges, 0, 'in-flight load resolving after dispose must not invoke onChange');

  // 2d. messageAuthorAvatar must not match undefined === undefined
  const EMOJI = { kind: 'emoji', value: '🦉', color: '#a9c5a9' };
  assert.equal(AgentIdentityView.messageAuthorAvatar({ role: 'assistant' }, undefined, { avatar: EMOJI }), null);
  assert.equal(AgentIdentityView.messageAuthorAvatar({ role: 'assistant' }, '   ', { name: '   ', avatar: EMOJI }), null);

  // 2e. resolveCardAgentIdentity must not match undefined === undefined runId or crash on non-array runsFor
  const resolved = AgentIdentityView.resolveCardAgentIdentity(
    [{ clientThreadId: 'ct-1', permission: 'interact' }],
    {
      threadFor: () => ({ id: 't-1' }),
      runsFor: () => [{ authorName: '잘못된 매칭', authorAvatar: EMOJI }],
      roomProfileFor: () => ({ name: '방 담당', avatar: null }),
    },
  );
  assert.equal(resolved.name, '방 담당', 'missing entry.runId must not match a run with missing runId');
  const nonArrayRuns = AgentIdentityView.resolveCardAgentIdentity(
    [{ clientThreadId: 'ct-1', runId: 'r-1', permission: 'interact' }],
    { threadFor: () => ({ id: 't-1' }), runsFor: () => ({ notAnArray: true }), roomProfileFor: () => null },
  );
  assert.equal(nonArrayRuns.name, 'Codex');

  // 2f. fileCardAgentBadges deduplicates NFD + NFC paths for the same Korean file
  const nfcPath = '/work/app/보고서.txt';
  const nfdPath = '/work/app/' + '보고서.txt'.normalize('NFD');
  const badges = AgentIdentityView.fileCardAgentBadges(
    [{ runId: 'r1', name: '리오', busy: true, project: { projectId: 'p1', rootId: 'rt1' }, paths: [nfcPath, nfdPath] }],
    [{ cardId: 'c1', scope: { projectId: 'p1', rootId: 'rt1', rootPath: '/work/app' } }],
  );
  assert.equal(badges.length, 1);
  assert.equal(badges[0].count, 1);
  assert.deepEqual(badges[0].files, ['보고서.txt']);
});

// ---------------------------------------------------------------------------
// 3. EGDeskTrackpadThreeFinger.sys.mjs
// ---------------------------------------------------------------------------
test('3. EGDeskTrackpadThreeFinger: finite vectors, rAF & browser flush cleanup on dispose, throwing raf recovery, bounded ancestor walk', async () => {
  assert.deepEqual(Trackpad3F.scrollVectorFromMove({ dx: Infinity, dy: -10 }, 2), { x: 0, y: 20 });
  assert.deepEqual(Trackpad3F.scrollVectorFromMove({ dx: 0, dy: -10 }, Infinity), { x: 0, y: 20 });
  assert.deepEqual(Trackpad3F.scrollVectorFromMove({ dx: 5, dy: -5 }, NaN), { x: -10, y: 10 });
  assert.equal(Trackpad3F.canScrollToward({ nodeType: 1, scrollHeight: Infinity, clientHeight: 100, scrollTop: 0 }, 0, 10), false);
  assert.equal(Trackpad3F.pickThreeFingerScrollTarget({ vector: null }), null);
  assert.equal(Trackpad3F.pickThreeFingerScrollTarget({ vector: { x: Infinity, y: 0 } }), null);
  assert.equal(Trackpad3F.pickThreeFingerTargetByWheelRule({ vector: { x: Infinity, y: 0 }, pickDeskTarget: () => ({ kind: 'element', node: {} }) }), null);

  // Bounded ancestor walk (no infinite loop on cyclic parentElement)
  const layer = { id: 'egd-canvas-layer' };
  const card = {
    nodeType: 1, id: 'c1', isConnected: true, parentElement: layer,
    classList: { contains: c => c === 'egd-canvas-card' },
    contains: () => true,
  };
  let steps = 0;
  const cyclic = {
    nodeType: 1, scrollHeight: 100, clientHeight: 100, scrollTop: 0,
    closest: () => card,
    get parentElement() { steps += 1; return steps < 280 ? cyclic : null; },
  };
  Trackpad3F.pickThreeFingerScrollTarget({
    doc: { elementFromPoint: () => cyclic },
    pointer: { x: 5, y: 5 },
    vector: { x: 0, y: 10 },
  });
  assert.ok(steps <= 256, `ancestor walk must stop at guard (got ${steps})`);

  // dispose() cancels pending win.requestAnimationFrame
  const rafs = new Map();
  const cancelledRafs = [];
  let rafSeq = 1;
  const win = {
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(cb) { const id = rafSeq++; rafs.set(id, cb); return id; },
    cancelAnimationFrame(id) { cancelledRafs.push(id); rafs.delete(id); },
  };
  const ctlRaf = Trackpad3F.createThreeFingerScrollController({ win });
  ctlRaf.handleBridgeEvent({ type: Trackpad3F.TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 0, dy: -10 });
  assert.equal(rafs.size, 1);
  ctlRaf.dispose();
  assert.equal(cancelledRafs.length, 1, 'dispose must cancel pending rAF');
  assert.equal(rafs.size, 0);

  // dispose() prevents queued browser scroll from flushing AFTER dispose
  const driven = [];
  let release;
  const browserCard = { id: 'b1', isConnected: true };
  const ctlBrowser = Trackpad3F.createThreeFingerScrollController({
    requestFrame: cb => cb(),
    pickTarget: () => ({ kind: 'browser', card: browserCard, via: 'pointer' }),
    driveBrowserScroll: (_card, payload) => {
      driven.push(payload.value);
      return new Promise(resolve => { release = resolve; });
    },
  });
  ctlBrowser.handleBridgeEvent({ type: Trackpad3F.TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 0, dy: -10 });
  ctlBrowser.handleBridgeEvent({ type: Trackpad3F.TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 0, dy: -15 });
  assert.deepEqual(driven, [20]);
  ctlBrowser.dispose();
  release();
  await flushMicrotasks();
  assert.deepEqual(driven, [20], 'no browser scroll flush may run after dispose');

  // Throwing requestFrame must not wedge pending.scheduled forever; fallback scrollTop avoids NaN
  let throwOnce = true;
  const targetEl = {
    scrollBy() { throw new Error('unsupported'); },
  };
  const ctlRecover = Trackpad3F.createThreeFingerScrollController({
    requestFrame: cb => {
      if (throwOnce) { throwOnce = false; throw new Error('rAF busy'); }
      cb();
    },
    pickTarget: () => ({ kind: 'element', element: targetEl, card: { id: 'c' }, via: 'primary' }),
  });
  ctlRecover.notePointer(NaN, NaN);
  assert.equal(ctlRecover.stats().pointer, null, 'non-finite pointer ignored');
  ctlRecover.handleBridgeEvent({ type: Trackpad3F.TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 0, dy: -10 });
  ctlRecover.handleBridgeEvent({ type: Trackpad3F.TRACKPAD_THREE_FINGER_EVENT, phase: 'move', dx: 0, dy: -12 });
  assert.equal(targetEl.scrollTop, 24, 'controller recovers after throwing rAF and avoids NaN scrollTop');
  assert.equal(targetEl.scrollLeft, 0);
});

// ---------------------------------------------------------------------------
// 4. EGDeskRevealTransition.sys.mjs
// ---------------------------------------------------------------------------
test('4. EGDeskRevealTransition: rejects Infinity/NaN camera/ratio/partial chrome rects without producing NaN', () => {
  const cam1 = RevealTransition.interpolateRevealCamera(
    { zoom: Infinity, pan: { x: Infinity, y: -Infinity } },
    { zoom: 1, pan: { x: 100, y: 50 } },
    0.5,
  );
  assert.ok(Number.isFinite(cam1.zoom) && cam1.zoom > 0);
  assert.ok(Number.isFinite(cam1.pan.x) && Number.isFinite(cam1.pan.y));

  const safe1 = RevealTransition.computeDeskSafeRect({
    viewport: { width: 1280, height: 776 },
    railRect: { height: 50 }, // missing bottom
    dockRect: { height: 50 }, // missing top
    bagRect: { width: 100 },  // missing right
  });
  for (const key of ['left', 'top', 'right', 'bottom', 'width', 'height']) {
    assert.ok(Number.isFinite(safe1[key]), `safe1.${key} must be finite (got ${safe1[key]})`);
  }

  const safe2 = RevealTransition.computeDeskSafeRect({
    viewport: { width: Infinity, height: NaN },
    margin: NaN,
  });
  for (const key of ['left', 'top', 'right', 'bottom', 'width', 'height']) {
    assert.ok(Number.isFinite(safe2[key]), `safe2.${key} must be finite (got ${safe2[key]})`);
  }

  const target1 = RevealTransition.computeRevealTargetCamera({
    focusCamera: { zoom: 1, pan: { x: 0, y: 0 } },
    deskFitCamera: { zoom: 0.95, pan: { x: 20, y: 20 } },
    viewport: { width: Infinity, height: 776 },
    maxRatio: NaN,
  });
  assert.ok(Number.isFinite(target1.zoom) && target1.zoom > 0 && target1.zoom <= 0.85 + 1e-9);
  assert.ok(Number.isFinite(target1.pan.x) && Number.isFinite(target1.pan.y));

  const target2 = RevealTransition.computeRevealTargetCamera({
    focusCamera: { zoom: 1, pan: { x: 0, y: 0 } },
    deskFitCamera: { zoom: 0.95, pan: { x: 0, y: 0 } },
    maxRatio: 0,
  });
  assert.ok(target2.zoom > 0, 'maxRatio=0 must not produce zoom=0');

  const target3 = RevealTransition.computeRevealTargetCamera({
    focusCamera: { zoom: 1, pan: { x: 0, y: 0 } },
    preferredCamera: { zoom: 0.6, pan: { x: Infinity, y: -Infinity } },
  });
  assert.deepEqual(target3.pan, { x: 0, y: 0 });
});

// ---------------------------------------------------------------------------
// 5. EGDeskOntoCard.sys.mjs
// ---------------------------------------------------------------------------
test('5. EGDeskOntoCard: originPercent rejects Infinite dimensions and null coordinates', () => {
  assert.equal(OntoCard.originPercent({ x: 50, y: 50 }, { left: 0, top: 0, width: Infinity, height: 100 }), null);
  assert.equal(OntoCard.originPercent({ x: 50, y: 50 }, { left: 0, top: 0, width: 100, height: Infinity }), null);
  assert.equal(OntoCard.originPercent({ x: null, y: null }, { left: null, top: null, width: 100, height: 100 }), null);
  assert.equal(OntoCard.originPercent({ x: 150, y: 80 }, { left: 100, top: 40, width: 200, height: 160 }), '25.0% 25.0%');
});

// ---------------------------------------------------------------------------
// 6. EGDeskCardChromeKbResize.sys.mjs
// ---------------------------------------------------------------------------
test('6. EGDeskCardChromeKbResize: blocks Object.prototype key lookups and non-finite action deltas', () => {
  for (const key of ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']) {
    assert.equal(KbResize.cardChromeKbResizeAction({ key, altKey: true, shiftKey: true }), null, `prototype key ${key}`);
  }
  const rect = { x: 100, y: 80, width: 480, height: 360 };
  assert.equal(KbResize.computeCardChromeKbResizeRect(rect, { type: 'resize', dw: NaN, dh: 0 }), null);
  assert.equal(KbResize.computeCardChromeKbResizeRect(rect, { type: 'resize', dw: Infinity, dh: 0 }), null);
  assert.equal(KbResize.computeCardChromeKbResizeRect(rect, { type: 'resize', dw: undefined, dh: undefined }), null);
});

// ---------------------------------------------------------------------------
// 7. EGDeskBoardMembership.sys.mjs
// ---------------------------------------------------------------------------
test('7. EGDeskBoardMembership: __proto__ view id safe in membershipTalkFacts; null snapshot/partial facts guarded', () => {
  const projections = {
    p1: { id: 'p1', boardId: 'b-plan', title: '기획', members: [], idMap: {}, offset: { x: 0, y: 0 } },
  };
  const facts = BoardMembership.membershipTalkFacts({
    projections,
    views: [
      { id: '__proto__', kind: 'memo', title: '프로토 카드', projectionId: 'p1', eligible: true },
      { id: '__proto__', kind: 'memo', title: '중복 카드', projectionId: 'p1', eligible: true },
    ],
    focusedId: '__proto__',
    selfId: null,
  });
  assert.equal(Object.getPrototypeOf(facts.membership), Object.prototype, 'prototype must not be mutated');
  assert.equal(Object.hasOwn(facts.membership, '__proto__'), true);
  assert.equal(facts.membership['__proto__'], 'b-plan');
  assert.equal(facts.cards.length, 1, 'duplicate __proto__ view must be deduplicated');
  assert.equal(facts.cards[0].boardId, 'b-plan', 'card.boardId must be string board id, not Object.prototype');

  // Null projectionId with __proto__ must also keep Object.prototype
  const nullProtoFacts = BoardMembership.membershipTalkFacts({
    projections,
    views: [{ id: '__proto__', kind: 'memo', title: '미소속', projectionId: null, eligible: true }],
    focusedId: '__proto__',
  });
  assert.equal(Object.getPrototypeOf(nullProtoFacts.membership), Object.prototype);
  assert.equal(nullProtoFacts.membership['__proto__'], null);

  // membershipTalkRequest with partial facts / non-array messages must not throw TypeError
  assert.equal(BoardMembership.membershipTalkRequest({
    run: { status: 'completed', runId: 'r1' },
    thread: { messages: 'not-an-array' },
    dm: true,
    clientThreadId: 'dm1',
    facts: {},
  }), null);
  assert.equal(BoardMembership.membershipTalkRequest({
    run: { status: 'completed', runId: 'r1' },
    thread: { messages: [{ role: 'user', text: '이 카드 넣어줘' }] },
    dm: true,
    clientThreadId: 'dm1',
    facts: {},
  }), null);
});

// ---------------------------------------------------------------------------
// 8. EGDeskFlyFx.sys.mjs
// ---------------------------------------------------------------------------
test('8. EGDeskFlyFx: stale mark timer cannot strip newer highlight; setTimer throw cleans up token/class; edgePointToward clamps negative inset & overflow', () => {
  const VIEW = { width: 1200, height: 800 };
  const makeEl = (r) => {
    const classes = new Set();
    return {
      classes,
      getBoundingClientRect: () => r,
      classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
    };
  };

  // 8a. Without clearTimer, an earlier mark timer firing must NOT strip a newer flight's arrive class
  const callbacks = [];
  const fxNoClear = FlyFx.createFlyFx({
    isOn: () => true,
    isReduced: () => true,
    viewport: () => VIEW,
    setTimer: (fn) => { callbacks.push(fn); return callbacks.length; },
  });
  const src = makeEl({ left: 100, top: 100, width: 40, height: 20 });
  const dst = makeEl({ left: 500, top: 100, width: 40, height: 20 });
  assert.equal(fxNoClear.fly({ from: src, to: dst, kind: 'board' }), true);
  assert.equal(fxNoClear.fly({ from: src, to: dst, kind: 'board' }), true);
  assert.equal(callbacks.length, 2);
  callbacks[0](); // stale first timer fires
  assert.equal(dst.classes.has(FlyFx.FLY_ARRIVE_CLASS), true, 'stale timer must not clear newer mark');
  callbacks[1](); // active second timer fires
  assert.equal(dst.classes.has(FlyFx.FLY_ARRIVE_CLASS), false);

  // 8b. setTimer throwing removes created token immediately (no DOM leak)
  let tokenRemoved = false;
  const fxThrowToken = FlyFx.createFlyFx({
    isOn: () => true,
    isReduced: () => false,
    viewport: () => VIEW,
    makeToken: () => ({ remove() { tokenRemoved = true; } }),
    setTimer: () => { throw new Error('window closing'); },
  });
  assert.equal(fxThrowToken.fly({ from: src, to: dst, kind: 'board' }), false);
  assert.equal(tokenRemoved, true, 'created token must be removed if setTimer throws');

  // 8c. setTimer throwing in mark() cleans up FLY_ARRIVE_CLASS immediately
  const fxThrowMark = FlyFx.createFlyFx({
    isOn: () => true,
    isReduced: () => true,
    viewport: () => VIEW,
    setTimer: () => { throw new Error('window closing'); },
  });
  assert.equal(fxThrowMark.fly({ from: src, to: dst, kind: 'board' }), false);
  assert.equal(dst.classes.has(FlyFx.FLY_ARRIVE_CLASS), false, 'arrive class must not stay stuck when setTimer throws');

  // 8d. edgePointToward clamps negative inset to 0 and rejects huge overflow coordinates
  const safe = { left: 0, top: 0, right: 100, bottom: 100 };
  const ep = FlyFx.edgePointToward(
    { left: 40, top: 40, width: 20, height: 20 },
    { left: 300, top: 40, width: 20, height: 20 },
    safe,
    -50,
  );
  assert.ok(ep && ep.x <= 100, `negative inset must not escape safe area (got x=${ep?.x})`);
  assert.equal(FlyFx.edgePointToward(
    { left: 1e308, top: 10, width: 10, height: 10 },
    { left: -1e308, top: 10, width: 10, height: 10 },
    { left: 0, top: 0, right: 1.5e308, bottom: 100 },
    0,
  ), null);
});

// ---------------------------------------------------------------------------
// 9. EGDeskResourceReadout.sys.mjs
// ---------------------------------------------------------------------------
test('9. EGDeskResourceReadout: write gate avoids throw cache poisoning & deduplicates NaN; syncValue guards null inputs', () => {
  const put = ResourceReadout.createWriteGate();
  let attempts = 0;
  assert.throws(() => put('k', 'v1', () => { attempts += 1; throw new Error('DOM detached'); }), /DOM detached/);
  let committed = null;
  assert.equal(put('k', 'v1', (v) => { attempts += 1; committed = v; }), true, 'failed write must not poison gate cache');
  assert.equal(committed, 'v1');
  assert.equal(attempts, 2);

  let nanWrites = 0;
  assert.equal(put('nan', Number.NaN, () => { nanWrites += 1; }), true);
  assert.equal(put('nan', Number.NaN, () => { nanWrites += 1; }), false, 'repeated NaN must be skipped');
  assert.equal(nanWrites, 1);

  assert.equal(ResourceReadout.syncValue(null, ResourceReadout.textValue('x'), () => ({})), 0);
  assert.equal(ResourceReadout.syncValue({}, null, () => ({})), 0);
  assert.equal(ResourceReadout.syncValue({}, { layout: 'text', cells: null }, () => ({})), 0);
});

// ---------------------------------------------------------------------------
// 10. EGDeskPlaceNav.sys.mjs
// ---------------------------------------------------------------------------
test('10. EGDeskPlaceNav: Korean NFD Hangul selects the same direction particle as NFC; array boardTitles rejected', () => {
  for (const [word, expectedEuro] of [
    ['전산', true],
    ['회의록', true],
    ['영업팀', true],
    ['서울', false],
    ['A사', false],
    ['2팀 (전산)', true],
  ]) {
    const nfd = word.normalize('NFD');
    assert.notEqual(nfd, word, `${word} actually decomposes to NFD`);
    assert.equal(PlaceNav.takesEuro(nfd), expectedEuro, `takesEuro(NFD ${word})`);
    assert.equal(PlaceNav.withRo(nfd).endsWith(expectedEuro ? '으로' : '로'), true, `withRo(NFD ${word})`);
    assert.equal(PlaceNav.boardGoLabel(nfd).endsWith(expectedEuro ? '으로 이동' : '로 이동'), true, `boardGoLabel(NFD ${word})`);
  }
  const run = { activities: [{ kind: 'decisionContext', detail: { items: [{ id: 'place:0', title: 'Zero' }] } }] };
  assert.deepEqual(PlaceNav.placeNavChips({ on: true, run, boardTitles: ['Sneaky'] }), []);
});

// ---------------------------------------------------------------------------
// 11. EGDeskCanvasRedesign.sys.mjs
// ---------------------------------------------------------------------------
test('11. EGDeskCanvasRedesign: fails closed on zero/NaN zoom, non-numeric minWidth, and missing desk/enumeration/obstacles', () => {
  const rect = (x, y, width, height) => ({ x, y, width, height });
  const baseDesk = {
    viewport: rect(0, 0, 1000, 700),
    camera: { x: 0, y: 0, zoom: 1 },
    obstacles: [],
    cards: [{ id: 'a', rect: rect(600, 60, 260, 160), movable: true, pinned: false, minWidth: 200, minHeight: 120 }],
  };
  const enumeration = enumerateCanvasChecks({
    cards: [{ id: 'a', rect: baseDesk.cards[0].rect, kind: '메모', maySend: true, movable: true, inFrame: true }],
  });

  // 11a. camera.zoom = 0 or NaN must NOT bypass out-of-bounds validation
  assert.deepEqual(
    CanvasRedesign.validateRedesignProposal(
      { targets: [{ alias: 'A', rect: rect(50000, 50000, 260, 160) }] },
      { enumeration, desk: { ...baseDesk, camera: { x: 0, y: 0, zoom: 0 } } },
    ),
    { ok: false, reason: 'out-of-bounds' },
  );
  assert.deepEqual(
    CanvasRedesign.validateRedesignProposal(
      { targets: [{ alias: 'A', rect: rect(50000, 50000, 260, 160) }] },
      { enumeration, desk: { ...baseDesk, camera: { x: 0, y: 0, zoom: NaN } } },
    ),
    { ok: false, reason: 'out-of-bounds' },
  );

  // 11b. non-numeric live.minWidth ('320px') must NOT turn Math.max into NaN and bypass too-small!
  assert.deepEqual(
    CanvasRedesign.validateRedesignProposal(
      { targets: [{ alias: 'A', rect: rect(100, 60, 10, 10) }] },
      { enumeration, desk: { ...baseDesk, cards: [{ ...baseDesk.cards[0], minWidth: '320px', minHeight: 'bad' }] } },
    ),
    { ok: false, reason: 'too-small' },
  );

  // 11c. null/missing inputs fail cleanly without TypeError
  assert.equal(CanvasRedesign.validateRedesignProposal({ targets: [{ alias: 'A', rect: rect(100, 60, 260, 160) }] }, {}).ok, false);
  const req = CanvasRedesign.buildRedesignRequest(null, null, null);
  assert.equal(req.kind, 'canvas_design_findings');
  assert.equal(req.bounds, null);
});

// ---------------------------------------------------------------------------
// 12. EGDeskDesignTokens.sys.mjs
// ---------------------------------------------------------------------------
test('12. EGDeskDesignTokens: rejects blank/Infinity rgb(), unbalanced var(), prototype keys, invalid color-mix(), and bounded ReDoS probe', () => {
  // 12a. Malformed rgb()/rgba() must return null, never #000000 or clamped 255/1
  for (const bad of [
    'rgb(, , )',
    'rgb(10 20 30 / )',
    'rgba(10, 20, 30, )',
    'rgb(%, %, %)',
    'rgb(10 20 30 / %)',
    'rgb(Infinity, 0, 0)',
    'rgba(10, 20, 30, Infinity)',
    'rgb(1, 2, 3, 0.5, 9)',
    'rgb(10 20 30 / 0.5 / 0.2)',
    'rgb(10 20 30 40)',
  ]) {
    assert.equal(DesignTokens.parseColor(bad), null, `parseColor(${bad}) must be null`);
  }

  // 12b. Compound var() expression must NOT match var()
  assert.equal(DesignTokens.resolveColor('var(--a, #fff) + var(--b)', { '--a': '#111111' }), null);

  // 12c. Prototype keys in resolveColor and runContrastChecks
  const fb = DesignTokens.resolveColor('var(toString, #123456)', { '--a': '#000' });
  assert.equal(DesignTokens.formatHex(fb), '#123456', 'var(toString, fallback) must not hit Object.prototype.toString');
  assert.equal(DesignTokens.resolveColor('var(--a)', null), null);

  const protoRows = DesignTokens.runContrastChecks({}, [['text', 'toString', 'constructor']], { level: 'toString' });
  assert.equal(protoRows.length, 1);
  assert.equal(protoRows[0].pass, false);
  assert.equal(protoRows[0].ratio, null);

  // 12d. color-mix() empty, NaN/negative/overflow percentages, and bounded ReDoS check
  assert.equal(DesignTokens.resolveColor('color-mix()', {}), null);
  assert.equal(DesignTokens.resolveColor('color-mix(in srgb, #fff ..%, #000 50%)', {}), null);
  assert.equal(DesignTokens.resolveColor('color-mix(in srgb, #fff -20%, #000 120%)', {}), null);
  assert.equal(DesignTokens.mixSrgb({ r: 255, g: 255, b: 255, a: 1 }, NaN, { r: 0, g: 0, b: 0, a: 1 }, 50), null);
  assert.equal(DesignTokens.mixSrgb({ r: 255, g: 255, b: 255, a: 1 }, -10, { r: 0, g: 0, b: 0, a: 1 }, 50), null);
  assert.equal(DesignTokens.mixSrgb({ r: 255, g: 255, b: 255, a: 1 }, 120, { r: 0, g: 0, b: 0, a: 1 }, null), null);

  const started = performance.now();
  assert.equal(DesignTokens.resolveColor(`color-mix(in srgb, ${'a '.repeat(4000)}x%, #000)`, {}), null);
  assert.ok(performance.now() - started < 200, 'color-mix stop parse must remain linear time');

  // 12e. formatHex clamps out-of-range channels; readCssRules/mediaApplies handle null
  assert.equal(DesignTokens.formatHex({ r: -10, g: 300, b: 0, a: 1 }), '#00FF00');
  assert.deepEqual(DesignTokens.readCssRules(null), []);
  assert.equal(DesignTokens.mediaApplies(null, null), false);
});
