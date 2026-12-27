// 임시 이름: egdesk-esc-ime-top-only.test.mjs (Lane ESCIME)
// 1) 카드·엔티티 프레임 드래그의 Esc 처리기는 IME 조합 중(isComposing === true 또는 keyCode === 229) Esc 를 무시한다
//    (IMECHECK 선례, 플래그 없음). 가드를 뺀 옛 코드는 같은 시험에서 스냅·채팅 드롭을 취소해 버린다(음성 대조).
// 2) 크롬 층 _egdCancelDrag 는 취소한 드래그의 내부 표식 _egdLayerChromeDragActive 를 지운다(플래그 없음, 읽는 곳 없는 표식).
// 3) egdesk.escTopOnly(임시 이름, 기본 꺼짐): 켜면 위층이 이미 쓴 Esc 나 열린 메뉴 안의 Esc 에서 디자인 바 강조 도구,
//    카드·프레임 드래그 취소, 마퀴 취소, Agent 카메라 따라가기 중단이 양보하고, 열린 온톨로지 노드 카드가
//    선택 해제·집중 보기 종료보다 먼저 닫힌다. 꺼짐은 이 레인의 줄을 걷어 낸 옛 코드와 결과가 같다(음성 대조).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';

import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import * as CanvasMarquee from '../overlay/resources/EGDeskCanvasMarquee.sys.mjs';

const surfaceSource = readFileSync(
  new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const chromeLayerSource = readFileSync(
  new URL('../overlay/resources/EGDeskCardChromeLayer.sys.mjs', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

const COMPOSING_CASES = [
  { label: 'isComposing=true', init: { isComposing: true, keyCode: 0, which: 0 } },
  { label: 'keyCode=229', init: { isComposing: false, keyCode: 229, which: 229 } },
  { label: 'isComposing=true + keyCode=229', init: { isComposing: true, keyCode: 229, which: 229 } },
];

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected markers ${startMarker} .. ${endMarker}`);
  return src.slice(start, end);
}

// 이 레인이 더한 줄만 걷어 내 옛 코드(이 레인 전의 몸체)를 되살린다. git 없이 현재 파일만 쓴다. 걷어 낸 줄 수를 함께 돌려준다.
function stripEscimeLines(src) {
  let removed = 0;
  const drop = (text, re) => text.replace(re, (m) => { removed += (m.match(/\n/g) || []).length || 1; return ''; });
  let out = src;
  // 도우미 묶음(ESC_TOP_ONLY_PREF ~ ontologyGraphCardOpenForEsc)은 통째로 덜어 낸다.
  const helperStart = out.indexOf('  // 임시 이름 (Lane ESCIME): egdesk.escTopOnly');
  if (helperStart >= 0) {
    const fnStart = out.indexOf('\n  function ontologyGraphCardOpenForEsc', helperStart);
    const fnEnd = out.indexOf('\n  }\n', fnStart);
    assert.ok(fnStart > helperStart && fnEnd > fnStart, 'helper block bounds');
    const block = out.slice(helperStart, fnEnd + '\n  }\n'.length);
    removed += (block.match(/\n/g) || []).length;
    out = out.slice(0, helperStart) + out.slice(fnEnd + '\n  }\n'.length);
  }
  out = drop(out, /^\s*if \(route\.act && phase === 'bubble' && \(topKind === 'focus'[\s\S]*?\) return;\n/gm);
  out = drop(out, /^\s*if \(escTopOnly\) \{\n\s*ev\.preventDefault\(\);\n\s*ev\.stopPropagation\(\);\n\s*\}\n/gm);
  out = drop(out, /^.*Lane ESCIME.*\n/gm);
  out = drop(out, /^\s*const escTopOnly = .*\n/gm);
  out = drop(out, /^\s*if \(escTopOnly && .*\n/gm);
  out = drop(out, /^\s*if \(typeof escTopOnlyOn === 'function' && escTopOnlyOn\(\) && typeof ontologyGraphCardOpenForEsc.*\n/gm);
  return { src: out, removed };
}

// 플래그 읽기·양보 도우미(실제 소스 조각). 아래 시험들은 이 조각을 그대로 함께 eval 한다.
const topOnlyHelperSlice = sliceBetween(
  surfaceSource,
  '  const ESC_TOP_ONLY_PREF =',
  '\n  // ---- Escape layers (UX-06) ----',
);

function prefsWith({ topOnly = false, escClearSelection = false } = {}) {
  return {
    getBoolPref: (name, fallback) => {
      if (name === 'egdesk.escTopOnly') return topOnly;
      if (name === 'egdesk.escClearSelection') return escClearSelection;
      return fallback;
    },
  };
}

function makeKey(init = {}) {
  return {
    type: 'keydown',
    key: 'Escape',
    code: 'Escape',
    keyCode: 27,
    which: 27,
    isComposing: false,
    repeat: false,
    target: null,
    defaultPrevented: false,
    stopped: 0,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.stopped += 1; },
    stopImmediatePropagation() { this.stopped += 1; },
    ...init,
  };
}

const menuNode = { localName: 'button', closest: (sel) => (sel === '[role="menu"]' ? { role: 'menu' } : null) };
const plainNode = { localName: 'div', closest: () => null };

// ------------------------------------------------------------ 0. flag helpers

test('ESCIME flag helpers: egdesk.escTopOnly is off by default, read as a bool pref or EGDESK_ESC_TOP_ONLY; yields only when on', () => {
  const build = (servicesRef, document = { activeElement: null }) => new Function(
    'servicesRef', 'document', 'state',
    `${topOnlyHelperSlice}\nreturn { escTopOnlyOn, escTopOnlyYields, ESC_TOP_ONLY_PREF };`,
  )(servicesRef, document, {});

  assert.equal(build(undefined).escTopOnlyOn(), false, 'no prefs: off');
  assert.equal(build(() => ({ prefs: { getBoolPref: (_n, d) => d } })).escTopOnlyOn(), false, 'unset bool pref: off');
  assert.equal(build(() => ({ prefs: { getStringPref: () => 'true' } })).escTopOnlyOn(), false, 'string-only prefs are not read');
  assert.equal(build(() => ({ prefs: prefsWith({ topOnly: true }) })).escTopOnlyOn(), true, 'bool pref true: on');
  assert.equal(build(() => ({ prefs: { ...prefsWith({ topOnly: true }), getPrefType: () => 32, PREF_BOOL: 128 } })).escTopOnlyOn(), false,
    'a non-bool pref type is off');
  assert.equal(build(() => ({ prefs: { getBoolPref: () => { throw new Error('x'); } } })).escTopOnlyOn(), false, 'a throwing pref read is off');
  assert.equal(build(undefined).ESC_TOP_ONLY_PREF, 'egdesk.escTopOnly');

  const saved = globalThis.Services;
  try {
    for (const raw of ['1', 'on', 'true', 'ON']) {
      globalThis.Services = { env: { get: () => raw } };
      assert.equal(build(undefined).escTopOnlyOn(), true, `EGDESK_ESC_TOP_ONLY=${raw}: on`);
    }
    for (const raw of ['', '0', 'off', 'no']) {
      globalThis.Services = { env: { get: () => raw } };
      assert.equal(build(undefined).escTopOnlyOn(), false, `EGDESK_ESC_TOP_ONLY=${raw}: off`);
    }
  } finally {
    if (saved === undefined) delete globalThis.Services; else globalThis.Services = saved;
  }

  const off = build(() => ({ prefs: prefsWith({ topOnly: false }) }), { activeElement: menuNode });
  assert.equal(off.escTopOnlyYields(makeKey({ defaultPrevented: true, target: menuNode })), false, 'flag off never yields');
  const on = build(() => ({ prefs: prefsWith({ topOnly: true }) }), { activeElement: plainNode });
  assert.equal(on.escTopOnlyYields(makeKey({ defaultPrevented: true, target: plainNode })), true, 'flag on: an Esc already used yields');
  assert.equal(on.escTopOnlyYields(makeKey({ target: menuNode })), true, 'flag on: an Esc pressed inside an open menu yields');
  assert.equal(on.escTopOnlyYields(makeKey({ target: plainNode })), false, 'flag on: a fresh Esc outside menus does not yield');
  const onFocusInMenu = build(() => ({ prefs: prefsWith({ topOnly: true }) }), { activeElement: menuNode });
  assert.equal(onFocusInMenu.escTopOnlyYields(makeKey({ target: plainNode })), true, 'flag on: focus inside an open menu yields');
});

// ------------------------------------------------------------ 1. card drag Esc: IME guard (no flag) + flag yield

const cardKeySlice = sliceBetween(
  surfaceSource,
  '    const onKeyEvent = (ev) => {',
  "\n    window.addEventListener('pointerdown', onPointerDown, true);",
);

function buildCardKey(slice, { topOnly = false } = {}) {
  const drag = {
    card: { id: 'card-1' },
    snapZone: { zone: 'focus' },
    chatDropTarget: null,
    snapCancelled: false,
    members: [],
    moved: true,
    free: false,
    lastClientX: 40,
    lastClientY: 8,
  };
  const calls = { hide: 0, stop: 0 };
  const api = new Function(
    'ctx', 'servicesRef', 'document', 'state',
    'setCanvasChatDropHighlight', 'setDraggedCardOverChat', 'dragSnapPreview', 'edgePanLoop',
    'evaluateDragSnap', 'isEligibleForChatDrop', 'findCanvasChatDropTarget', 'isSideDockChatDropTarget',
    `let activeDrag = ctx.drag;\n${topOnlyHelperSlice}\n${slice}\nreturn { onKeyEvent };`,
  )(
    { drag }, () => ({ prefs: prefsWith({ topOnly }) }), { activeElement: plainNode }, { entityFrames: { setDropHighlight() {} } },
    (_prev, next) => next, () => {}, { hide() { calls.hide += 1; }, isVisible: () => true }, { stop() { calls.stop += 1; }, isRunning: () => false },
    () => null, () => false, () => null, () => false,
  );
  return { ...api, drag, calls };
}

test('card drag Esc (onKeyEvent): composing Escape keeps the snap; a plain Escape cancels it; the guard-less old code cancels on composing Escape (negative control)', () => {
  for (const { label, init } of COMPOSING_CASES) {
    const m = buildCardKey(cardKeySlice);
    const ev = makeKey({ ...init, target: plainNode });
    m.onKeyEvent(ev);
    assert.equal(m.drag.snapCancelled, false, `${label}: composing Escape must not cancel the drag snap`);
    assert.deepEqual(m.drag.snapZone, { zone: 'focus' }, `${label}: snap zone kept`);
    assert.equal(m.calls.hide, 0, `${label}: snap preview kept`);
    assert.equal(m.calls.stop, 0, `${label}: edge pan kept`);
    assert.equal(ev.defaultPrevented, false, `${label}: composing Escape is left to the input method`);
  }
  const real = buildCardKey(cardKeySlice);
  const evReal = makeKey({ target: plainNode });
  real.onKeyEvent(evReal);
  assert.equal(real.drag.snapCancelled, true, 'plain Escape cancels the drag snap');
  assert.equal(real.drag.snapZone, null);
  assert.equal(real.calls.hide, 1);
  assert.equal(real.calls.stop, 1);
  assert.equal(evReal.defaultPrevented, true, 'plain Escape with a snap preview is consumed');
  assert.equal(evReal.stopped, 1);

  const old = stripEscimeLines(cardKeySlice);
  assert.ok(old.removed >= 2, 'the IME guard and the flag line were found and removed');
  assert.doesNotMatch(old.src, /isComposing/, 'the old card drag Esc handler had no IME guard');
  for (const { label, init } of COMPOSING_CASES) {
    const m = buildCardKey(old.src);
    m.onKeyEvent(makeKey({ ...init, target: plainNode }));
    assert.equal(m.drag.snapCancelled, true, `${label}: negative control, the old code cancels the snap on a composing Escape`);
    assert.equal(m.calls.hide, 1);
  }
});

test('card drag Esc (onKeyEvent) behind egdesk.escTopOnly: off matches the old code; on yields to an Esc already used or pressed in a menu', () => {
  const old = stripEscimeLines(cardKeySlice).src;
  const scenarios = [
    { name: 'used by an upper layer', init: { defaultPrevented: true, target: plainNode } },
    { name: 'pressed inside an open menu', init: { target: menuNode } },
    { name: 'fresh Escape', init: { target: plainNode } },
  ];
  for (const { name, init } of scenarios) {
    const cur = buildCardKey(cardKeySlice, { topOnly: false });
    const base = buildCardKey(old, { topOnly: false });
    const evCur = makeKey(init);
    const evBase = makeKey(init);
    cur.onKeyEvent(evCur);
    base.onKeyEvent(evBase);
    assert.deepEqual(
      { cancelled: cur.drag.snapCancelled, hide: cur.calls.hide, stop: cur.calls.stop, prevented: evCur.defaultPrevented, stopped: evCur.stopped },
      { cancelled: base.drag.snapCancelled, hide: base.calls.hide, stop: base.calls.stop, prevented: evBase.defaultPrevented, stopped: evBase.stopped },
      `flag off (${name}) behaves exactly like the old code`,
    );
    assert.equal(cur.drag.snapCancelled, true, `flag off (${name}): Esc cancels the snap as before`);
  }
  const usedOn = buildCardKey(cardKeySlice, { topOnly: true });
  usedOn.onKeyEvent(makeKey({ defaultPrevented: true, target: plainNode }));
  assert.equal(usedOn.drag.snapCancelled, false, 'flag on: an Esc already used upstream does not also cancel the drag snap');
  assert.equal(usedOn.calls.hide, 0);
  const menuOn = buildCardKey(cardKeySlice, { topOnly: true });
  menuOn.onKeyEvent(makeKey({ target: menuNode }));
  assert.equal(menuOn.drag.snapCancelled, false, 'flag on: an Esc inside an open menu is left to the menu');
  const freshOn = buildCardKey(cardKeySlice, { topOnly: true });
  freshOn.onKeyEvent(makeKey({ target: plainNode }));
  assert.equal(freshOn.drag.snapCancelled, true, 'flag on: a fresh Esc still cancels the drag snap');
});

// ------------------------------------------------------------ 2. entity frame drag Esc: IME guard (no flag) + flag yield

const frameKeySlice = sliceBetween(
  surfaceSource,
  '    const onFrameKeyEvent = (ev) => {',
  '\n    const onFramePointerUp = (ev = null) => {',
);

function buildFrameKey(slice, { topOnly = false } = {}) {
  const frame = { frameEl: { id: 'frame-1' }, chatDropTarget: { id: 'chat-1' }, chatCancelled: false, free: false, lastClientX: 0, lastClientY: 0 };
  const calls = { highlight: 0 };
  const state = {
    cardDragToChat: {
      setChatDropHighlight: (_prev, next) => { calls.highlight += 1; return next; },
      setDraggedOverChat() {},
    },
  };
  const api = new Function(
    'ctx', 'servicesRef', 'document', 'state', 'syncFrameChatDropState',
    `let draggingFrame = ctx.frame;\n${topOnlyHelperSlice}\n${slice}\nreturn { onFrameKeyEvent };`,
  )({ frame }, () => ({ prefs: prefsWith({ topOnly }) }), { activeElement: plainNode }, state, () => {});
  return { ...api, frame, calls };
}

test('entity frame drag Esc (onFrameKeyEvent): composing Escape keeps the chat drop; plain Escape cancels it; the guard-less old code cancels (negative control); flag off matches old, on yields', () => {
  for (const { label, init } of COMPOSING_CASES) {
    const m = buildFrameKey(frameKeySlice);
    const ev = makeKey({ ...init, target: plainNode });
    m.onFrameKeyEvent(ev);
    assert.equal(m.frame.chatCancelled, false, `${label}: composing Escape must not cancel the frame chat drop`);
    assert.deepEqual(m.frame.chatDropTarget, { id: 'chat-1' }, `${label}: chat drop target kept`);
    assert.equal(ev.defaultPrevented, false);
  }
  const real = buildFrameKey(frameKeySlice);
  const evReal = makeKey({ target: plainNode });
  real.onFrameKeyEvent(evReal);
  assert.equal(real.frame.chatCancelled, true, 'plain Escape cancels the frame chat drop');
  assert.equal(real.frame.chatDropTarget, null);
  assert.equal(evReal.defaultPrevented, true);

  const old = stripEscimeLines(frameKeySlice);
  assert.ok(old.removed >= 2);
  assert.doesNotMatch(old.src, /isComposing/, 'the old frame drag Esc handler had no IME guard');
  for (const { label, init } of COMPOSING_CASES) {
    const m = buildFrameKey(old.src);
    m.onFrameKeyEvent(makeKey({ ...init, target: plainNode }));
    assert.equal(m.frame.chatCancelled, true, `${label}: negative control, the old code cancels the chat drop on a composing Escape`);
  }

  for (const init of [{ defaultPrevented: true, target: plainNode }, { target: menuNode }, { target: plainNode }]) {
    const cur = buildFrameKey(frameKeySlice, { topOnly: false });
    const base = buildFrameKey(old.src, { topOnly: false });
    const a = makeKey(init); const b = makeKey(init);
    cur.onFrameKeyEvent(a); base.onFrameKeyEvent(b);
    assert.deepEqual([cur.frame.chatCancelled, a.defaultPrevented, a.stopped], [base.frame.chatCancelled, b.defaultPrevented, b.stopped], 'flag off matches the old code');
  }
  const on = buildFrameKey(frameKeySlice, { topOnly: true });
  on.onFrameKeyEvent(makeKey({ defaultPrevented: true, target: plainNode }));
  assert.equal(on.frame.chatCancelled, false, 'flag on: an Esc already used upstream does not also cancel the frame chat drop');
});

// ------------------------------------------------------------ 3. marquee Esc behind the flag

const marqueeSlice = sliceBetween(
  surfaceSource,
  "    window.addEventListener('keydown', (ev) => {\n      if (!marqueeSel) return;\n      const isCancel = canvasMarquee?.isMarqueeCancelKey",
  '\n    // Global wheel capture:',
);

function buildMarquee(slice, { topOnly = false } = {}) {
  const listeners = [];
  const calls = { cancel: 0 };
  new Function(
    'servicesRef', 'document', 'state', 'window', 'canvasMarquee', 'cancelActiveMarquee', 'viewport',
    `let marqueeSel = { startX: 0, startY: 0 };\n${topOnlyHelperSlice}\n${slice}`,
  )(
    () => ({ prefs: prefsWith({ topOnly }) }), { activeElement: plainNode }, {},
    { addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture: !!capture }) },
    CanvasMarquee, () => { calls.cancel += 1; }, { addEventListener() {} },
  );
  const keydown = listeners.find(l => l.type === 'keydown' && l.capture);
  assert.ok(keydown, 'marquee capture keydown listener registered');
  return { keydown: keydown.fn, calls };
}

test('marquee drag Esc behind egdesk.escTopOnly: off matches the old code (cancels even when an upper layer used the Esc); on yields; composing Esc never cancels', () => {
  const old = stripEscimeLines(marqueeSlice);
  assert.equal(old.removed, 1, 'one flag line removed');
  for (const init of [{ defaultPrevented: true, target: plainNode }, { target: menuNode }, { target: plainNode }]) {
    const cur = buildMarquee(marqueeSlice, { topOnly: false });
    const base = buildMarquee(old.src, { topOnly: false });
    const a = makeKey(init); const b = makeKey(init);
    cur.keydown(a); base.keydown(b);
    assert.deepEqual([cur.calls.cancel, a.defaultPrevented, a.stopped], [base.calls.cancel, b.defaultPrevented, b.stopped], 'flag off matches the old code');
    assert.equal(cur.calls.cancel, 1, 'flag off: Esc cancels the marquee as before');
  }
  const on = buildMarquee(marqueeSlice, { topOnly: true });
  on.keydown(makeKey({ defaultPrevented: true, target: plainNode }));
  assert.equal(on.calls.cancel, 0, 'flag on: an Esc already used upstream does not also cancel the marquee');
  on.keydown(makeKey({ target: plainNode }));
  assert.equal(on.calls.cancel, 1, 'flag on: a fresh Esc cancels the marquee');
  for (const { init } of COMPOSING_CASES) {
    const m = buildMarquee(marqueeSlice, { topOnly: false });
    m.keydown(makeKey({ ...init, target: plainNode }));
    assert.equal(m.calls.cancel, 0, 'composing Esc never cancels the marquee (existing guard)');
  }
});

// ------------------------------------------------------------ 4. Agent camera follow Esc behind the flag

const followSlice = sliceBetween(
  surfaceSource,
  '    const onAgentFollowKeyDown = (ev) => {',
  '    const onBrowserAgentAction = (ev) => {',
);

function buildFollow(slice, { topOnly = false } = {}) {
  const ctrl = {
    following: true,
    inputs: [],
    isFollowing() { return this.following; },
    onUserInput(reason) {
      this.inputs.push(reason);
      if (reason === 'escape' && this.following) { this.following = false; return true; }
      return false;
    },
  };
  const api = new Function(
    'servicesRef', 'document', 'state', 'agentCameraFollowInstance',
    `${topOnlyHelperSlice}\n${slice}\nreturn { onAgentFollowKeyDown };`,
  )(() => ({ prefs: prefsWith({ topOnly }) }), { activeElement: plainNode }, {}, ctrl);
  return { ...api, ctrl };
}

test('Agent camera follow Esc behind egdesk.escTopOnly: off matches the old code (stops follow with the menu Esc); on leaves follow running until a fresh Esc', () => {
  const old = stripEscimeLines(followSlice);
  assert.equal(old.removed, 1);
  for (const init of [{ defaultPrevented: true, target: plainNode }, { target: menuNode }, { target: plainNode }]) {
    const cur = buildFollow(followSlice, { topOnly: false });
    const base = buildFollow(old.src, { topOnly: false });
    const a = makeKey(init); const b = makeKey(init);
    cur.onAgentFollowKeyDown(a); base.onAgentFollowKeyDown(b);
    assert.deepEqual([cur.ctrl.following, a.defaultPrevented, a.stopped], [base.ctrl.following, b.defaultPrevented, b.stopped], 'flag off matches the old code');
    assert.equal(cur.ctrl.following, false, 'flag off: Esc stops follow as before');
  }
  const usedOn = buildFollow(followSlice, { topOnly: true });
  usedOn.onAgentFollowKeyDown(makeKey({ defaultPrevented: true, target: plainNode }));
  assert.equal(usedOn.ctrl.following, true, 'flag on: the Esc that closed an upper layer does not also stop follow');
  const menuOn = buildFollow(followSlice, { topOnly: true });
  const evMenu = makeKey({ target: menuNode });
  menuOn.onAgentFollowKeyDown(evMenu);
  assert.equal(menuOn.ctrl.following, true, 'flag on: an Esc inside an open menu is left to the menu');
  assert.equal(evMenu.defaultPrevented, false, 'flag on: the menu Esc is not consumed by follow');
  const freshOn = buildFollow(followSlice, { topOnly: true });
  const evFresh = makeKey({ target: plainNode });
  freshOn.onAgentFollowKeyDown(evFresh);
  assert.equal(freshOn.ctrl.following, false, 'flag on: a fresh Esc stops follow');
  assert.equal(evFresh.defaultPrevented, true);
  for (const { init } of COMPOSING_CASES) {
    const m = buildFollow(followSlice, { topOnly: true });
    m.onAgentFollowKeyDown(makeKey({ ...init, target: plainNode }));
    assert.equal(m.ctrl.following, true, 'composing Esc never stops follow (IMECHECK guard)');
  }
});

// 4b. 캔버스 뷰포트에 붙는 따라가기 모듈 자체의 capture keydown 처리기(EGDeskAgentCameraFollow attachInputListeners).
// 부르는 쪽이 shouldYieldEscape(임시 이름)를 넘기지 않으면 지금과 같고, uc.js 는 escTopOnlyYields 를 넘긴다.
const followModuleUrl = new URL('../overlay/resources/EGDeskAgentCameraFollow.sys.mjs', import.meta.url);
const followModuleSource = readFileSync(followModuleUrl, 'utf8').replace(/\r\n/g, '\n');

// 이 레인이 모듈에 더한 줄을 걷어 내 옛 모듈(이 레인 전의 몸체)을 되살린다. git 없이 현재 파일만 쓴다.
function stripFollowModule(src) {
  let out = src;
  const swaps = [
    ['  const attachInputListeners = (target, options) => {\n', '  const attachInputListeners = target => {\n'],
    [/^.*Lane ESCIME.*\n/m, ''],
    [/^\s*const shouldYieldEscape = .*\n/m, ''],
    [/^\s*let yieldEscape = false;\n/m, ''],
    [/^\s*try \{ yieldEscape = .*\n/m, ''],
    [/^\s*if \(yieldEscape\) return;\n/m, ''],
  ];
  for (const [from, to] of swaps) {
    const next = out.replace(from, to);
    assert.notEqual(next, out, `strip step must match: ${from}`);
    out = next;
  }
  assert.equal(out.includes('shouldYieldEscape'), false, 'stripped module has no yield hook');
  assert.equal(src.split('\n').length - out.split('\n').length, 5, 'exactly the 5 added lines are removed');
  return out;
}

async function importModuleFromSource(src) {
  const prezi = new URL('../overlay/resources/EGDeskPreziTour.sys.mjs', import.meta.url).href;
  const fixed = src.replace("from './EGDeskPreziTour.sys.mjs'", `from '${prezi}'`);
  assert.notEqual(fixed, src, 'relative import rewritten');
  return import(`data:text/javascript;base64,${Buffer.from(fixed).toString('base64')}`);
}

function makeFollowTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    fire(type, ev) { listeners.get(type)?.(ev); },
  };
}

function startModuleFollow(mod, attachOptions) {
  const ctrl = mod.createAgentCameraFollowController({
    document: null,
    reducedMotion: true,
    catchUpOnStart: false,
    usePreziArc: false,
    getViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    setCameraTarget: () => {},
  });
  const target = makeFollowTarget();
  assert.equal(attachOptions === undefined ? ctrl.attachInputListeners(target) : ctrl.attachInputListeners(target, attachOptions), true);
  ctrl.startFollowing({ runId: 'run-escime', label: '확인 중' });
  assert.equal(ctrl.isFollowing(), true);
  return { ctrl, target };
}

test('Agent camera follow module (viewport capture keydown): without shouldYieldEscape it stops follow as before; with it, a yielded Esc keeps follow; the old module ignores the hook (negative control)', async () => {
  const current = await importModuleFromSource(followModuleSource);
  const old = await importModuleFromSource(stripFollowModule(followModuleSource));
  const cases = [{ defaultPrevented: true, target: plainNode }, { target: menuNode }, { target: plainNode }];
  // 훅 없음: 지금 모듈 = 옛 모듈.
  for (const init of cases) {
    const a = startModuleFollow(current); const b = startModuleFollow(old);
    const ea = makeKey(init); const eb = makeKey(init);
    a.target.fire('keydown', ea); b.target.fire('keydown', eb);
    assert.deepEqual([a.ctrl.isFollowing(), ea.defaultPrevented], [b.ctrl.isFollowing(), eb.defaultPrevented], 'no hook: same as the old module');
    assert.equal(a.ctrl.isFollowing(), false, 'no hook: Esc stops follow');
    a.ctrl.destroy(); b.ctrl.destroy();
  }
  // 훅이 false 를 돌려주면(플래그 꺼짐) 지금과 같다. 훅이 던지는 예외도 양보로 치지 않는다.
  for (const hook of [() => false, () => { throw new Error('x'); }, () => 'yes']) {
    const a = startModuleFollow(current, { shouldYieldEscape: hook });
    const ev = makeKey({ target: menuNode });
    a.target.fire('keydown', ev);
    assert.equal(a.ctrl.isFollowing(), false, 'hook false/throw/non-true: Esc stops follow as before');
    assert.equal(ev.defaultPrevented, true);
    a.ctrl.destroy();
  }
  // 훅이 true 면 따라가기는 그대로, Esc 도 쓰지 않는다. 옛 모듈은 훅을 모르므로 멈춘다(음성 대조).
  const yes = startModuleFollow(current, { shouldYieldEscape: () => true });
  const evYes = makeKey({ target: menuNode });
  yes.target.fire('keydown', evYes);
  assert.equal(yes.ctrl.isFollowing(), true, 'hook true: follow keeps running');
  assert.equal(evYes.defaultPrevented, false, 'hook true: the Esc is left to the upper layer');
  yes.target.fire('keydown', makeKey({ target: plainNode, key: 'a', code: 'KeyA', keyCode: 65 }));
  assert.equal(yes.ctrl.isFollowing(), true, 'non-Escape keys are unaffected');
  yes.ctrl.destroy();
  const oldYes = startModuleFollow(old, { shouldYieldEscape: () => true });
  oldYes.target.fire('keydown', makeKey({ target: menuNode }));
  assert.equal(oldYes.ctrl.isFollowing(), false, 'negative control: the old module stops follow even when the caller would yield');
  oldYes.ctrl.destroy();
  // 조합 중 Esc 는 훅과 상관없이 따라가기를 멈추지 않는다(IMECHECK 가드).
  for (const { init } of COMPOSING_CASES) {
    const m = startModuleFollow(current, { shouldYieldEscape: () => false });
    m.target.fire('keydown', makeKey({ ...init, target: plainNode }));
    assert.equal(m.ctrl.isFollowing(), true, 'composing Esc never stops follow');
    m.ctrl.destroy();
  }
});

test('uc.js passes escTopOnlyYields to the follow module viewport listener: false when egdesk.escTopOnly is off, true only for a used Esc or a menu Esc when on', () => {
  const attachSlice = sliceBetween(
    surfaceSource,
    '    if (canvasViewport) agentCameraFollowInstance.attachInputListeners(canvasViewport, {',
    "    window.addEventListener('keydown', onAgentFollowKeyDown, true);",
  );
  const run = (topOnly) => {
    const calls = [];
    new Function(
      'servicesRef', 'document', 'state', 'agentCameraFollowInstance', 'canvasViewport',
      `${topOnlyHelperSlice}\n${attachSlice}`,
    )(() => ({ prefs: prefsWith({ topOnly }) }), { activeElement: plainNode }, {}, {
      attachInputListeners: (target, options) => { calls.push({ target, options }); return true; },
    }, { id: 'egd-canvas-viewport' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].target.id, 'egd-canvas-viewport');
    assert.equal(typeof calls[0].options?.shouldYieldEscape, 'function');
    return calls[0].options.shouldYieldEscape;
  };
  const off = run(false);
  for (const init of [{ defaultPrevented: true, target: plainNode }, { target: menuNode }, { target: plainNode }]) {
    assert.equal(off(makeKey(init)), false, 'flag off: the module never yields (same as before)');
  }
  const on = run(true);
  assert.equal(on(makeKey({ defaultPrevented: true, target: plainNode })), true, 'flag on: yields to a used Esc');
  assert.equal(on(makeKey({ target: menuNode })), true, 'flag on: yields to a menu Esc');
  assert.equal(on(makeKey({ target: plainNode })), false, 'flag on: a fresh Esc still stops follow');
});

// ------------------------------------------------------------ 5. design bar highlight tool Esc behind the flag

const designBarSlice = sliceBetween(
  surfaceSource,
  '    const onDesignBarKeyDown = (ev) => {',
  "    window.addEventListener('keydown', onDesignBarKeyDown, true);",
);

function buildDesignBar(slice, { topOnly = false, activeElement = plainNode, connect = false } = {}) {
  const state = {
    activeTool: 'highlight',
    canvasConnectors: { mode: connect, isConnectMode() { return this.mode; }, setConnectMode(v) { this.mode = v; } },
  };
  const api = new Function(
    'servicesRef', 'document', 'state', 'closeWidgetMenu', 'setDockTool', 'syncBarState',
    `${topOnlyHelperSlice}\n${slice}\nreturn { onDesignBarKeyDown };`,
  )(() => ({ prefs: prefsWith({ topOnly }) }), { activeElement }, state, () => false, (tool) => { state.activeTool = tool; }, () => {});
  return { ...api, state };
}

test('design bar highlight Esc behind egdesk.escTopOnly: off matches the old code (resets the tool and lets the Esc go on); on consumes it and yields to an upper layer', () => {
  const old = stripEscimeLines(designBarSlice);
  assert.ok(old.removed >= 4, 'flag lines removed from the design bar handler');
  const cases = [
    { name: 'fresh Esc', init: { target: plainNode }, activeElement: plainNode },
    { name: 'Esc already used upstream', init: { defaultPrevented: true, target: plainNode }, activeElement: plainNode },
    { name: 'Esc in an open menu', init: { target: menuNode }, activeElement: menuNode },
  ];
  for (const { name, init, activeElement } of cases) {
    const cur = buildDesignBar(designBarSlice, { topOnly: false, activeElement });
    const base = buildDesignBar(old.src, { topOnly: false, activeElement });
    const a = makeKey(init); const b = makeKey(init);
    cur.onDesignBarKeyDown(a); base.onDesignBarKeyDown(b);
    assert.deepEqual([cur.state.activeTool, a.defaultPrevented, a.stopped], [base.state.activeTool, b.defaultPrevented, b.stopped], `flag off (${name}) matches the old code`);
    assert.equal(cur.state.activeTool, 'select', `flag off (${name}): Esc resets the highlight tool as before`);
  }
  const offFresh = buildDesignBar(designBarSlice, { topOnly: false });
  const evOff = makeKey({ target: plainNode });
  offFresh.onDesignBarKeyDown(evOff);
  assert.equal(evOff.defaultPrevented, false, 'flag off: the highlight reset leaves the Esc for the layers below (current behavior)');
  assert.equal(evOff.stopped, 0);

  const onFresh = buildDesignBar(designBarSlice, { topOnly: true });
  const evOn = makeKey({ target: plainNode });
  onFresh.onDesignBarKeyDown(evOn);
  assert.equal(onFresh.state.activeTool, 'select', 'flag on: a fresh Esc resets the highlight tool');
  assert.equal(evOn.defaultPrevented, true, 'flag on: the highlight reset consumes the Esc');
  assert.equal(evOn.stopped, 1, 'flag on: the Esc stops here');
  const onUsed = buildDesignBar(designBarSlice, { topOnly: true });
  onUsed.onDesignBarKeyDown(makeKey({ defaultPrevented: true, target: plainNode }));
  assert.equal(onUsed.state.activeTool, 'highlight', 'flag on: an Esc already used upstream keeps the highlight tool');
  const onMenu = buildDesignBar(designBarSlice, { topOnly: true, activeElement: menuNode });
  const evMenu = makeKey({ target: menuNode });
  onMenu.onDesignBarKeyDown(evMenu);
  assert.equal(onMenu.state.activeTool, 'highlight', 'flag on: an Esc inside an open menu keeps the highlight tool');
  assert.equal(evMenu.defaultPrevented, false);
  const onConnect = buildDesignBar(designBarSlice, { topOnly: true, connect: true });
  const evConnect = makeKey({ target: plainNode });
  onConnect.onDesignBarKeyDown(evConnect);
  assert.equal(onConnect.state.canvasConnectors.mode, false, 'flag on: connect mode still ends on a fresh Esc');
  assert.equal(evConnect.defaultPrevented, true);
  for (const { init } of COMPOSING_CASES) {
    const m = buildDesignBar(designBarSlice, { topOnly: true });
    m.onDesignBarKeyDown(makeKey({ ...init, target: plainNode }));
    assert.equal(m.state.activeTool, 'highlight', 'composing Esc never resets the tool (existing guard)');
  }
});

// ------------------------------------------------------------ 6. ontology graph node card vs bubble layers behind the flag

const escHelperSlice = sliceBetween(
  surfaceSource,
  '  const ESC_CLEAR_SELECTION_PREF =',
  '\n  // ---- Escape layers (UX-06) ----',
);
const installSlice = sliceBetween(
  surfaceSource,
  '  function installEscapeLayers() {',
  '\n  installEscapeLayers();',
);

function buildEscapeWorld({ helper, install, topOnly = false, escClearSelection = false, fullscreen = false, nodeCardInFullscreen = true }) {
  const listeners = [];
  const win = {
    addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture: !!capture }),
    removeEventListener: () => {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
  };
  const nodeCard = { isConnected: true, hidden: false, open: true };
  const ontologyHost = { hidden: false, isConnected: true };
  nodeCard.closest = (sel) => (sel === '.egd-ontology-card' ? ontologyHost : null);
  const fsCard = { id: 'card-onto', contains: (n) => nodeCardInFullscreen && n === nodeCard };
  const body = { localName: 'body', closest: () => null, getAttribute: () => null };
  const doc = {
    body,
    documentElement: { classList: { contains: () => false } },
    activeElement: body,
    getElementById: (id) => (id === 'card-onto' ? fsCard : null),
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '.egd-ontology-graph-node-card' && nodeCard.open ? [nodeCard] : []),
  };
  body.ownerDocument = doc;
  const target = { localName: 'div', ownerDocument: doc, isConnected: true, closest: () => null, getAttribute: () => null };
  const state = {
    activeEntityId: 'card-1',
    selectedEntityIds: new Set(['card-1']),
    codex: {},
    surface: {},
    cardFullscreen: fullscreen ? { cardId: 'card-onto', mode: 'focus' } : null,
  };
  const calls = { exitFullscreen: 0, clearSelection: 0 };
  const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  const registerEscapeLayer = (layer) => { const id = escapeLayers.push(layer); return () => { if (id) escapeLayers.remove(id); }; };
  const api = new Function(
    'window', 'document', 'state', 'EscapeLayerStack', 'escapeLayers', 'registerEscapeLayer', 'SurfaceKeys', 'servicesRef',
    'exitCardFullscreen', 'setActiveEntity', 'boardRegionMenu', 'deskMenu', 'memoRelink',
    `let forwardingEscape = false;\n${helper}\n${install}\nreturn { installEscapeLayers, hasCanvasSelectionForEsc };`,
  )(
    win, doc, state, EscapeLayerStack, escapeLayers, registerEscapeLayer, SurfaceKeys,
    () => ({ prefs: prefsWith({ topOnly, escClearSelection }) }),
    () => { calls.exitFullscreen += 1; state.cardFullscreen = null; },
    (entity) => { calls.clearSelection += 1; state.activeEntityId = entity; },
    null, null, null,
  );
  api.installEscapeLayers();
  // The ontology module registers its node card Esc on window bubble when the card opens (after boot).
  const onGraphCardEsc = (ev) => {
    if (ev?.key !== 'Escape' || ev?.defaultPrevented || ev?.isComposing || ev?.keyCode === 229) return;
    if (!nodeCard.open) return;
    ev.preventDefault();
    ev.stopPropagation();
    nodeCard.open = false;
  };
  win.addEventListener('keydown', onGraphCardEsc);
  const press = () => {
    const ev = makeKey({ target });
    for (const l of listeners.filter(x => x.type === 'keydown' && x.capture)) l.fn(ev);
    for (const l of listeners.filter(x => x.type === 'keydown' && !x.capture)) l.fn(ev);
    return ev;
  };
  return { api, press, nodeCard, state, calls };
}

test('ontology node card Esc behind egdesk.escTopOnly: off matches the old code (focus view or selection goes first); on closes the open node card first', () => {
  const oldHelper = stripEscimeLines(escHelperSlice);
  const oldInstall = stripEscimeLines(installSlice);
  assert.ok(oldHelper.removed >= 2, 'flag line removed from hasCanvasSelectionForEsc');
  assert.ok(oldInstall.removed >= 3, 'flag block removed from onEscape');

  // 6a. 집중 보기 안의 노드 카드
  for (const [label, helper, install] of [['current', escHelperSlice, installSlice], ['old', oldHelper.src, oldInstall.src]]) {
    const w = buildEscapeWorld({ helper, install, topOnly: false, fullscreen: true });
    w.press();
    assert.equal(w.calls.exitFullscreen, 1, `${label}, flag off: Esc ends the focus view first`);
    assert.equal(w.nodeCard.open, true, `${label}, flag off: the node card stays open after the first Esc`);
  }
  const on = buildEscapeWorld({ helper: escHelperSlice, install: installSlice, topOnly: true, fullscreen: true });
  on.press();
  assert.equal(on.nodeCard.open, false, 'flag on: the first Esc closes the node card inside the focused card');
  assert.equal(on.calls.exitFullscreen, 0, 'flag on: the focus view stays');
  on.press();
  assert.equal(on.calls.exitFullscreen, 1, 'flag on: the second Esc ends the focus view');
  const elsewhere = buildEscapeWorld({ helper: escHelperSlice, install: installSlice, topOnly: true, fullscreen: true, nodeCardInFullscreen: false });
  elsewhere.press();
  assert.equal(elsewhere.calls.exitFullscreen, 1, 'flag on: a node card outside the focused card does not hold the focus view');

  // 6b. egdesk.escClearSelection 켬 + 캔버스 선택 + 노드 카드
  for (const [label, helper, install] of [['current', escHelperSlice, installSlice], ['old', oldHelper.src, oldInstall.src]]) {
    const w = buildEscapeWorld({ helper, install, topOnly: false, escClearSelection: true });
    w.press();
    assert.equal(w.state.activeEntityId, null, `${label}, flag off: Esc clears the canvas selection first`);
    assert.equal(w.nodeCard.open, true, `${label}, flag off: the node card stays open`);
  }
  const selOn = buildEscapeWorld({ helper: escHelperSlice, install: installSlice, topOnly: true, escClearSelection: true });
  assert.equal(selOn.api.hasCanvasSelectionForEsc(), false, 'flag on: the selection layer yields while a node card is open');
  selOn.press();
  assert.equal(selOn.nodeCard.open, false, 'flag on: the first Esc closes the node card');
  assert.equal(selOn.state.activeEntityId, 'card-1', 'flag on: the selection stays');
  selOn.press();
  assert.equal(selOn.state.activeEntityId, null, 'flag on: the second Esc clears the selection');
});

// ------------------------------------------------------------ 7. chrome layer _egdCancelDrag clears its marker (no flag)

const cancelSlice = sliceBetween(
  chromeLayerSource,
  '    const prevCancel = card._egdCancelDrag;',
  '    ev.preventDefault?.();\n  };',
);

function buildCancel(slice) {
  const origCalls = [];
  const card = { id: 'card-1', _egdCancelDrag: () => origCalls.push('orig'), _egdLayerChromeDragActive: true };
  const api = new Function(
    'card', 'ctx',
    `let activeDrag = ctx.activeDrag; let activeResize = null;\n${slice}\nreturn { get activeDrag() { return activeDrag; } };`,
  )(card, { activeDrag: { card, moved: true } });
  return { api, card, origCalls };
}

test('chrome layer _egdCancelDrag: cancelling the active drag also clears _egdLayerChromeDragActive; the old override left it set (negative control); nothing else reads the marker', () => {
  const cur = buildCancel(cancelSlice);
  cur.card._egdCancelDrag();
  assert.equal(cur.api.activeDrag, null, 'active drag cleared');
  assert.equal('_egdLayerChromeDragActive' in cur.card, false, 'marker cleared on cancel');
  assert.deepEqual(cur.origCalls, ['orig'], 'the original cancel still runs once');

  const old = stripEscimeLines(cancelSlice);
  assert.equal(old.removed, 1, 'the comment line is removed');
  const oldSrc = old.src.replace(
    '        if (activeDrag && activeDrag.card === card) {\n          activeDrag = null;\n          delete card._egdLayerChromeDragActive;\n        }\n',
    '        if (activeDrag && activeDrag.card === card) activeDrag = null;\n',
  );
  assert.notEqual(oldSrc, old.src, 'the old one-line form was restored');
  const base = buildCancel(oldSrc);
  base.card._egdCancelDrag();
  assert.equal(base.api.activeDrag, null);
  assert.equal(base.card._egdLayerChromeDragActive, true, 'negative control: the old override left the marker set');

  // Only writes and deletes exist; no code reads the marker to decide anything.
  const reads = [surfaceSource, chromeLayerSource].flatMap(src => src.split('\n'))
    .filter(line => line.includes('_egdLayerChromeDragActive'))
    .filter(line => !/delete [\w.?]*_egdLayerChromeDragActive|_egdLayerChromeDragActive = true;|if \(g\.card\?\._egdLayerChromeDragActive\) delete/.test(line));
  assert.deepEqual(reads, [], 'no reader of _egdLayerChromeDragActive besides its own cleanup');
});

// ------------------------------------------------------------ 8. desk, placement and board menus (already guarded by IMECHECK-r): lock it in

function extractEscapeMenuHandlers(src, closeCall) {
  const found = new Map();
  let idx = src.indexOf(closeCall);
  while (idx >= 0) {
    const start = Math.max(src.lastIndexOf('(ev) => {', idx), src.lastIndexOf('ev => {', idx));
    if (start >= 0 && !found.has(start)) {
      const open = src.indexOf('{', start);
      let depth = 0;
      let i = open;
      for (; i < src.length; i += 1) {
        const ch = src[i];
        if (ch === '{') depth += 1;
        else if (ch === '}') { depth -= 1; if (depth === 0) break; }
      }
      const text = src.slice(start, i + 1);
      if (i > idx && /key === 'Escape'/.test(text) && text.includes(closeCall)) {
        found.set(start, { text, line: src.slice(0, start).split('\n').length });
      }
    }
    idx = src.indexOf(closeCall, idx + 1);
  }
  return [...found.values()];
}

test('desk, placement and board menu Escape handlers ignore composing Escape (IMECHECK-r guard kept); removing the guard closes the menu on a composing Escape (negative control)', () => {
  const handlers = [
    ...extractEscapeMenuHandlers(surfaceSource, 'closeDeskMenu({ restoreFocus: true })').map(h => ({ ...h, menu: 'desk' })),
    ...extractEscapeMenuHandlers(surfaceSource, 'closePlacementMenu({ restoreFocus: true })').map(h => ({ ...h, menu: 'placement' })),
    ...extractEscapeMenuHandlers(surfaceSource, 'closeBoardRegionMenu({ restoreFocus: true })').map(h => ({ ...h, menu: 'board' })),
  ];
  assert.ok(handlers.filter(h => h.menu === 'desk').length >= 1, 'desk menu Escape handler found');
  assert.ok(handlers.filter(h => h.menu === 'placement').length >= 1, 'placement menu Escape handler found');
  assert.ok(handlers.filter(h => h.menu === 'board').length >= 4, 'board menu Escape handlers found');
  const build = (text) => {
    const calls = { close: 0 };
    const close = () => { calls.close += 1; };
    const fn = new Function(
      'closeDeskMenu', 'closePlacementMenu', 'closeBoardRegionMenu', 'items', 'document', 'enabled',
      `return ${text};`,
    )(close, close, close, [], { activeElement: null }, () => []);
    return { fn, calls };
  };
  for (const h of handlers) {
    for (const { label, init } of COMPOSING_CASES) {
      const m = build(h.text);
      const ev = makeKey({ ...init, target: menuNode });
      m.fn(ev);
      assert.equal(m.calls.close, 0, `${h.menu} menu (line ${h.line}) ${label}: composing Escape keeps the menu open`);
      assert.equal(ev.defaultPrevented, false);
    }
    const real = build(h.text);
    const evReal = makeKey({ target: menuNode });
    real.fn(evReal);
    assert.equal(real.calls.close, 1, `${h.menu} menu (line ${h.line}): plain Escape closes the menu`);
    assert.equal(evReal.defaultPrevented, true);

    const unguarded = h.text.replace(/if \(ev\.isComposing \|\| ev\.keyCode === 229\) return;\s*/, '');
    assert.notEqual(unguarded, h.text, `${h.menu} menu (line ${h.line}) has the IME guard`);
    const old = build(unguarded);
    old.fn(makeKey({ isComposing: true, keyCode: 229, which: 229, target: menuNode }));
    assert.equal(old.calls.close, 1, `${h.menu} menu (line ${h.line}): negative control, without the guard a composing Escape closes the menu`);
  }
});
