import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Follow from '../overlay/resources/EGDeskAgentCameraFollow.sys.mjs';
import * as Prezi from '../overlay/resources/EGDeskPreziTour.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.resolve(__dirname, '../docs/design');

// Minimal cross-realm DOM fake matching EG-Desk Node unit test conventions.
function createFakeDocument({ reducedMotion = false } = {}) {
  const byId = new Map();

  function makeClassList() {
    const set = new Set();
    return {
      add(...names) { for (const n of names) if (n) set.add(n); },
      remove(...names) { for (const n of names) set.delete(n); },
      contains(name) { return set.has(name); },
      toArray() { return Array.from(set); },
    };
  }

  function matchesSimpleSelector(el, selector) {
    if (!el || !selector) return false;
    if (selector.startsWith('#')) return el.id === selector.slice(1);
    if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
    const attrMatch = /^\[([^=\]]+)="([^"]*)"\]$/.exec(selector);
    if (attrMatch) return el.getAttribute(attrMatch[1]) === attrMatch[2];
    return el.tagName.toLowerCase() === selector.toLowerCase();
  }

  function createElement(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const classList = makeClassList();
    let idVal = '';

    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      style: {},
      dataset: {},
      hidden: false,
      textContent: '',
      type: '',
      parentNode: null,
      isConnected: true,
      children,
      childNodes: children,
      classList,
      get id() { return idVal; },
      set id(val) {
        if (idVal && byId.get(idVal) === el) byId.delete(idVal);
        idVal = String(val || '');
        if (idVal) byId.set(idVal, el);
      },
      get className() { return classList.toArray().join(' '); },
      set className(val) {
        for (const existing of classList.toArray()) classList.remove(existing);
        for (const part of String(val || '').split(/\s+/).filter(Boolean)) classList.add(part);
      },
      setAttribute(name, value) {
        const key = String(name);
        const str = String(value);
        attrs.set(key, str);
        if (key === 'id') el.id = str;
        if (key === 'class') el.className = str;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          el.dataset[camel] = str;
        }
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null;
      },
      removeAttribute(name) {
        const key = String(name);
        attrs.delete(key);
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete el.dataset[camel];
        }
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && child.parentNode !== el) {
          child.parentNode.removeChild(child);
        }
        if (!children.includes(child)) children.push(child);
        child.parentNode = el;
        child.isConnected = true;
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        if (child) {
          child.parentNode = null;
          child.isConnected = false;
        }
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
        if (idVal && byId.get(idVal) === el) byId.delete(idVal);
        el.isConnected = false;
      },
      querySelector(selector) {
        for (const child of children) {
          if (matchesSimpleSelector(child, selector)) return child;
          const nested = child.querySelector(selector);
          if (nested) return nested;
        }
        return null;
      },
      closest(selector) {
        let cur = el;
        while (cur) {
          if (matchesSimpleSelector(cur, selector)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        const eventObj = ev || { type: '' };
        if (!eventObj.target) eventObj.target = el;
        for (const fn of [...(listeners.get(eventObj.type) || [])]) {
          fn(eventObj);
        }
        return true;
      },
      click() {
        el.dispatchEvent({ type: 'click', target: el, stopPropagation() {} });
      },
    };
    return el;
  }

  const body = createElement('body');
  const dispatched = [];
  const doc = {
    body,
    documentElement: body,
    createElement,
    getElementById(id) {
      return byId.get(id) || null;
    },
    defaultView: {
      matchMedia(query) {
        return {
          matches: query === '(prefers-reduced-motion: reduce)' ? reducedMotion : false,
        };
      },
      dispatchEvent(ev) {
        dispatched.push(ev);
        return true;
      },
    },
    dispatched,
  };
  return doc;
}

// ============================================================================
// 1. EGDeskAgentCameraFollow tests
// ============================================================================

test('AgentCameraFollow: strictly OPT-IN - background steps never steal camera or mount pill', () => {
  const doc = createFakeDocument();
  const cardA = doc.createElement('div');
  cardA.id = 'card-a';
  doc.body.appendChild(cardA);

  const cameraCalls = [];
  const scrollCues = [];
  const ctrl = Follow.createAgentCameraFollowController({
    document: doc,
    setCameraTarget: (cam, meta) => cameraCalls.push({ cam, meta }),
    onScrollCue: cue => scrollCues.push(cue),
  });

  assert.equal(ctrl.isFollowing(), false);

  const r1 = ctrl.onAgentStep({
    type: 'focus-card',
    cardId: 'card-a',
    cardRect: { x: 400, y: 200, width: 900, height: 600 },
    label: 'Supabase 대시보드 확인',
  });
  const r2 = ctrl.onAgentStep({
    type: 'scroll-card',
    cardId: 'card-a',
    scrollDeltaY: 420,
    label: '로그 스크롤',
  });

  assert.equal(r1.handled, false);
  assert.equal(r1.reason, 'not-following');
  assert.equal(r2.handled, false);
  assert.equal(cameraCalls.length, 0, 'camera MUST NOT move while follow is OFF');
  assert.equal(scrollCues.length, 0, 'scroll cues MUST NOT fire while follow is OFF');
  assert.equal(cardA.getAttribute(Follow.AGENT_FOLLOW_TARGET_ATTR), null);
  assert.equal(doc.getElementById(Follow.AGENT_FOLLOW_PILL_ID), null, 'pill MUST NOT mount while OFF');

  ctrl.destroy();
});

test('AgentCameraFollow: opt-in start/toggle mounts pill, glides across cards, handles scroll/click cues, and completes on done', () => {
  const doc = createFakeDocument();
  const cardA = doc.createElement('div');
  cardA.id = 'card-a';
  const cardB = doc.createElement('div');
  cardB.id = 'card-b';
  doc.body.appendChild(cardA);
  doc.body.appendChild(cardB);

  let currentCamera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const cameraCalls = [];
  const scrollCues = [];
  const clickCues = [];
  const stopEvents = [];

  const ctrl = Follow.createAgentCameraFollowController({
    document: doc,
    getViewport: () => ({ left: 0, top: 0, width: 1440, height: 900 }),
    getCamera: () => currentCamera,
    setCameraTarget: (cam, meta) => {
      cameraCalls.push({ cam, meta });
      currentCamera = cam;
    },
    onScrollCue: cue => scrollCues.push(cue),
    onClickCue: cue => clickCues.push(cue),
    onStop: ev => stopEvents.push(ev),
  });

  // Start following (as triggered by clicking `.egd-codex-working-bubble`)
  const started = ctrl.startFollowing({ agentName: 'Codex', runId: 'run-1', label: '자료 탐색 시작' });
  assert.equal(started.following, true);
  assert.equal(ctrl.isFollowing(), true);

  const pill = doc.getElementById(Follow.AGENT_FOLLOW_PILL_ID);
  assert.ok(pill, 'pill should be mounted');
  assert.equal(pill.getAttribute('data-testid'), Follow.AGENT_FOLLOW_PILL_TESTID);
  assert.equal(pill.hidden, false);
  assert.match(pill.querySelector('.egd-agent-follow-pill-label').textContent, /에이전트 따라보는 중 · 자료 탐색 시작 · ESC로 해제/);
  assert.equal(pill.querySelector(`[data-testid="${Follow.AGENT_FOLLOW_STOP_TESTID}"]`).textContent, '그만 보기');

  // Step 1: focus-card on card-a
  const s1 = ctrl.onAgentStep({
    type: 'focus-card',
    runId: 'run-1',
    cardId: 'card-a',
    cardRect: { x: 100, y: 120, width: 880, height: 600 },
    label: 'Vercel 배포 로그 읽기',
  });
  assert.equal(s1.handled, true);
  assert.equal(cameraCalls.length, 1);
  assert.equal(cardA.getAttribute(Follow.AGENT_FOLLOW_TARGET_ATTR), 'true');
  assert.match(pill.querySelector('.egd-agent-follow-pill-label').textContent, /Vercel 배포 로그 읽기/);

  // Step 2: scroll-card on card-a
  const s2 = ctrl.onAgentStep({
    type: 'scroll-card',
    runId: 'run-1',
    cardId: 'card-a',
    scrollDeltaY: 520,
    label: '에러 스택 아래로 스크롤',
  });
  assert.equal(s2.handled, true);
  assert.equal(scrollCues.length, 1);
  assert.equal(scrollCues[0].direction, 'down');
  assert.equal(scrollCues[0].scrollDeltaY, 520);
  assert.equal(cardA.getAttribute(Follow.AGENT_FOLLOW_SCROLL_ATTR), 'down');

  // Step 3: click-target on card-a
  const s3 = ctrl.onAgentStep({
    type: 'click-target',
    runId: 'run-1',
    cardId: 'card-a',
    targetRect: { x: 40, y: 200, width: 120, height: 36 },
    label: 'Build Logs 탭 클릭',
  });
  assert.equal(s3.handled, true);
  assert.equal(clickCues.length, 1);
  assert.equal(cardA.getAttribute(Follow.AGENT_FOLLOW_ACTION_ATTR), 'click');

  // Unrelated runId is ignored cleanly
  const ignored = ctrl.onAgentStep({
    type: 'focus-card',
    runId: 'run-other',
    cardId: 'card-b',
    cardRect: { x: 2400, y: 400, width: 800, height: 500 },
    label: '다른 실행',
  });
  assert.equal(ignored.handled, false);
  assert.equal(ignored.reason, 'run-mismatch');
  assert.equal(cardA.getAttribute(Follow.AGENT_FOLLOW_TARGET_ATTR), 'true');
  assert.equal(cardB.getAttribute(Follow.AGENT_FOLLOW_TARGET_ATTR), null);

  // Step 4: focus-card switches smoothly to card-b (clears card-a highlight)
  const s4 = ctrl.onAgentStep({
    type: 'focus-card',
    runId: 'run-1',
    cardId: 'card-b',
    cardRect: { x: 2200, y: 300, width: 840, height: 560 },
    label: 'Supabase 스키마 비교',
  });
  assert.equal(s4.handled, true);
  assert.equal(cameraCalls.length, 2);
  assert.ok(s4.glide.arc, 'Prezi arc should be planned between cards');
  assert.equal(cardA.getAttribute(Follow.AGENT_FOLLOW_TARGET_ATTR), null, 'previous card highlight cleared');
  assert.equal(cardB.getAttribute(Follow.AGENT_FOLLOW_TARGET_ATTR), 'true', 'new active card highlighted');

  // Step 5: done cleanly exits follow mode
  const s5 = ctrl.onAgentStep({ type: 'done', runId: 'run-1' });
  assert.equal(s5.handled, true);
  assert.equal(s5.following, false);
  assert.equal(ctrl.isFollowing(), false);
  assert.equal(cardB.getAttribute(Follow.AGENT_FOLLOW_TARGET_ATTR), null);
  assert.equal(pill.hidden, true);
  assert.equal(stopEvents.length, 1);
  assert.equal(stopEvents[0].reason, 'done');
  assert.equal(stopEvents[0].detachedByUser, false);

  ctrl.destroy();
});

test('AgentCameraFollow: mid-run catch-up glides immediately to active background card upon opt-in', () => {
  const doc = createFakeDocument();
  const cardA = doc.createElement('div');
  cardA.id = 'card-a';
  doc.body.appendChild(cardA);

  const cameraCalls = [];
  const ctrl = Follow.createAgentCameraFollowController({
    document: doc,
    setCameraTarget: cam => cameraCalls.push(cam),
  });

  // Agent works silently in background
  ctrl.onAgentStep({
    type: 'focus-card',
    runId: 'run-9',
    cardId: 'card-a',
    cardRect: { x: 500, y: 200, width: 800, height: 520 },
    label: '문서 검토 중',
  });
  assert.equal(cameraCalls.length, 0);

  // User clicks `...` working bubble to watch mid-run -> catches up immediately
  ctrl.toggleFollowing({ runId: 'run-9' });
  assert.equal(ctrl.isFollowing(), true);
  assert.equal(cameraCalls.length, 1);
  assert.equal(cardA.getAttribute(Follow.AGENT_FOLLOW_TARGET_ATTR), 'true');

  // Second toggle turns follow OFF cleanly
  const next = ctrl.toggleFollowing();
  assert.equal(next, false);
  assert.equal(ctrl.isFollowing(), false);
  assert.equal(cardA.getAttribute(Follow.AGENT_FOLLOW_TARGET_ATTR), null);

  ctrl.destroy();
});

test('AgentCameraFollow: immediate zero-friction yield on wheel, pointerdown, drag, Escape, and pill stop button', () => {
  const reasons = ['wheel', 'pointerdown', 'drag', 'escape'];

  for (const reason of reasons) {
    const doc = createFakeDocument();
    const card = doc.createElement('div');
    card.id = 'card-1';
    doc.body.appendChild(card);

    const cameraCalls = [];
    const stops = [];
    let cancelledRaf = false;
    const ctrl = Follow.createAgentCameraFollowController({
      document: doc,
      setCameraTarget: cam => cameraCalls.push(cam),
      onStop: ev => stops.push(ev),
      requestAnimationFrame: () => 42,
      cancelAnimationFrame: id => { if (id === 42) cancelledRaf = true; },
      now: () => 1000,
    });

    ctrl.startFollowing({ agentName: 'Codex' });
    ctrl.onAgentStep({
      type: 'focus-card',
      cardId: 'card-1',
      cardRect: { x: 1800, y: 200, width: 800, height: 500 },
      label: '카드 이동 중',
    });
    assert.equal(card.getAttribute(Follow.AGENT_FOLLOW_TARGET_ATTR), 'true');

    const detached = ctrl.onUserInput(reason);
    assert.equal(detached, true, `should immediately detach on ${reason}`);
    assert.equal(ctrl.isFollowing(), false);
    assert.equal(cancelledRaf, true, `should cancel active RAF glide on ${reason}`);
    assert.equal(card.getAttribute(Follow.AGENT_FOLLOW_TARGET_ATTR), null);
    assert.equal(doc.getElementById(Follow.AGENT_FOLLOW_PILL_ID).hidden, true);
    assert.equal(stops.length, 1);
    assert.equal(stops[0].reason, reason);
    assert.equal(stops[0].detachedByUser, true);

    // Subsequent agent steps stay silent after detach
    const beforeCount = cameraCalls.length;
    const after = ctrl.onAgentStep({
      type: 'focus-card',
      cardId: 'card-1',
      cardRect: { x: 2500, y: 200, width: 800, height: 500 },
    });
    assert.equal(after.handled, false);
    assert.equal(cameraCalls.length, beforeCount);
    ctrl.destroy();
  }

  // Test clicking the pill's `[그만 보기]` button directly
  const doc = createFakeDocument();
  const stops = [];
  const ctrl = Follow.createAgentCameraFollowController({
    document: doc,
    onStop: ev => stops.push(ev),
  });
  ctrl.startFollowing({ label: '확인 중' });
  const stopBtn = doc.getElementById(Follow.AGENT_FOLLOW_PILL_ID).querySelector(`[data-testid="${Follow.AGENT_FOLLOW_STOP_TESTID}"]`);
  stopBtn.click();
  assert.equal(ctrl.isFollowing(), false);
  assert.equal(stops[0].reason, 'pill-button');
  assert.equal(stops[0].detachedByUser, true);
  ctrl.destroy();
});

test('AgentCameraFollow: attachInputListeners ignores bubble/pill pointerdown but detaches on canvas pointerdown, wheel, and Escape', () => {
  const doc = createFakeDocument();
  const viewport = doc.createElement('div');
  const bubble = doc.createElement('button');
  bubble.className = 'egd-codex-working-bubble';
  const canvasBg = doc.createElement('div');
  viewport.appendChild(bubble);
  viewport.appendChild(canvasBg);
  doc.body.appendChild(viewport);

  const ctrl = Follow.createAgentCameraFollowController({ document: doc });
  ctrl.attachInputListeners(viewport);

  ctrl.startFollowing({ label: '분석 중' });
  // pointerdown on working bubble should NOT falsely detach before its click toggle runs
  viewport.dispatchEvent({ type: 'pointerdown', target: bubble });
  assert.equal(ctrl.isFollowing(), true);

  // pointerdown on canvas background detaches immediately
  viewport.dispatchEvent({ type: 'pointerdown', target: canvasBg });
  assert.equal(ctrl.isFollowing(), false);

  // Escape key detaches immediately
  ctrl.startFollowing({ label: '재시도 중' });
  let prevented = false;
  viewport.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() { prevented = true; } });
  assert.equal(ctrl.isFollowing(), false);
  assert.equal(prevented, true);

  // Wheel detaches immediately
  ctrl.startFollowing({ label: '다시 보기' });
  viewport.dispatchEvent({ type: 'wheel', target: canvasBg });
  assert.equal(ctrl.isFollowing(), false);

  ctrl.destroy();
});

test('AgentCameraFollow: respects prefers-reduced-motion with instant glides and 0ms scroll cues', () => {
  const doc = createFakeDocument({ reducedMotion: true });
  const card = doc.createElement('div');
  card.id = 'card-rm';
  doc.body.appendChild(card);

  const cameraCalls = [];
  const scrollCues = [];
  const ctrl = Follow.createAgentCameraFollowController({
    document: doc,
    setCameraTarget: (cam, meta) => cameraCalls.push({ cam, meta }),
    onScrollCue: cue => scrollCues.push(cue),
  });

  ctrl.startFollowing({ label: '정적 모드 테스트' });
  const pill = doc.getElementById(Follow.AGENT_FOLLOW_PILL_ID);
  assert.equal(pill.getAttribute('data-reduced-motion'), 'true');

  ctrl.onAgentStep({
    type: 'focus-card',
    cardId: 'card-rm',
    cardRect: { x: 1600, y: 200, width: 900, height: 600 },
  });
  assert.equal(cameraCalls.length, 1);
  assert.equal(cameraCalls[0].meta.immediate, true);
  assert.equal(cameraCalls[0].meta.durationMs, 0);
  assert.equal(cameraCalls[0].meta.arc.reducedMotion, true);

  ctrl.onAgentStep({
    type: 'scroll-card',
    cardId: 'card-rm',
    scrollDeltaY: -300,
  });
  assert.equal(scrollCues.length, 1);
  assert.equal(scrollCues[0].direction, 'up');
  assert.equal(scrollCues[0].durationMs, 0);
  assert.equal(scrollCues[0].reducedMotion, true);

  ctrl.destroy();
});

test('AgentCameraFollow: custom event names are hygiene-safe and non-empty', () => {
  const keyLikeRegex = /sk-[A-Za-z0-9_-]{20,}/;
  for (const name of Object.values(Follow.AGENT_FOLLOW_EVENTS)) {
    assert.equal(typeof name, 'string');
    assert.ok(name.length > 0);
    assert.equal(keyLikeRegex.test(name), false, `event name ${name} must not look like an API key`);
  }
});

// ============================================================================
// 2. EGDeskPreziTour tests
// ============================================================================

test('PreziTour: easeInOutCubic is bounded, symmetric, and strictly monotonic', () => {
  assert.equal(Prezi.easeInOutCubic(-0.5), 0);
  assert.equal(Prezi.easeInOutCubic(0), 0);
  assert.equal(Prezi.easeInOutCubic(0.5), 0.5);
  assert.equal(Prezi.easeInOutCubic(1), 1);
  assert.equal(Prezi.easeInOutCubic(2), 1);

  let prev = -1;
  for (let i = 0; i <= 20; i++) {
    const val = Prezi.easeInOutCubic(i / 20);
    assert.ok(val > prev, `easeInOutCubic must strictly increase at step ${i}`);
    prev = val;
  }
});

test('PreziTour: planPreziCameraArc + samplePreziArc computes 3-phase parabolic zoom-out -> pan -> zoom-in arc', () => {
  const viewport = { left: 0, top: 0, width: 1440, height: 900 };
  const fromCamera = Prezi.worldCenterToCamera({ x: 400, y: 400 }, 1.0, viewport);
  const toCamera = Prezi.worldCenterToCamera({ x: 3200, y: 1200 }, 1.0, viewport);

  const arc = Prezi.planPreziCameraArc({ fromCamera, toCamera, viewport, reducedMotion: false });
  assert.ok(arc);
  assert.equal(arc.reducedMotion, false);
  assert.ok(arc.durationMs >= Prezi.PREZI_DEFAULT_MIN_DURATION_MS);
  assert.ok(arc.durationMs <= Prezi.PREZI_DEFAULT_MAX_DURATION_MS);
  assert.deepEqual(arc.phases.map(p => p.name), ['zoom-out', 'pan', 'zoom-in']);
  assert.equal(arc.keyframes.length, 5);

  const s0 = Prezi.samplePreziArc(arc, 0);
  const s1 = Prezi.samplePreziArc(arc, 0.16);
  const sMid = Prezi.samplePreziArc(arc, 0.5);
  const s3 = Prezi.samplePreziArc(arc, 0.85);
  const sEnd = Prezi.samplePreziArc(arc, 1);

  assert.equal(s0.phase, 'zoom-out');
  assert.equal(s1.phase, 'zoom-out');
  assert.equal(sMid.phase, 'pan');
  assert.equal(s3.phase, 'zoom-in');
  assert.equal(sEnd.phase, 'zoom-in');

  // Exact endpoints
  assert.equal(s0.pan.x, fromCamera.pan.x);
  assert.equal(s0.pan.y, fromCamera.pan.y);
  assert.equal(s0.zoom, fromCamera.zoom);
  assert.equal(sEnd.pan.x, toCamera.pan.x);
  assert.equal(sEnd.pan.y, toCamera.pan.y);
  assert.equal(sEnd.zoom, toCamera.zoom);

  // Parabolic overview dip at midpoint
  assert.ok(sMid.zoom < Math.min(fromCamera.zoom, toCamera.zoom), `expected zoom dip at midpoint, got ${sMid.zoom}`);
  assert.ok(sMid.zoom >= Prezi.PREZI_DEFAULT_MIN_ZOOM);

  // Curved lateral path (midpoint world Y arches gently upward vs straight chord midpoint 800)
  assert.ok(sMid.worldCenter.y < 800, `expected gentle upward arch, got y=${sMid.worldCenter.y}`);
});

test('PreziTour: short local pan does not create an artificial zoom dip, and reducedMotion collapses to instant cut', () => {
  const viewport = { left: 0, top: 0, width: 1440, height: 900 };
  const fromCamera = Prezi.worldCenterToCamera({ x: 500, y: 500 }, 1.0, viewport);
  const nearCamera = Prezi.worldCenterToCamera({ x: 580, y: 530 }, 1.0, viewport);

  const localArc = Prezi.planPreziCameraArc({ fromCamera, toCamera: nearCamera, viewport });
  assert.equal(localArc.apexZoom, 1.0, 'local small shift should stay at 1.0 without dipping');

  const farCamera = Prezi.worldCenterToCamera({ x: 3500, y: 900 }, 1.1, viewport);
  const reducedArc = Prezi.planPreziCameraArc({
    fromCamera,
    toCamera: farCamera,
    viewport,
    reducedMotion: true,
  });
  assert.equal(reducedArc.reducedMotion, true);
  assert.equal(reducedArc.durationMs, 0);
  assert.deepEqual(reducedArc.phases.map(p => p.name), ['instant']);

  for (const t of [0, 0.25, 0.5, 1]) {
    const sample = Prezi.samplePreziArc(reducedArc, t);
    assert.equal(sample.phase, 'instant');
    assert.equal(sample.pan.x, farCamera.pan.x);
    assert.equal(sample.pan.y, farCamera.pan.y);
    assert.equal(sample.zoom, farCamera.zoom);
  }
});

test('PreziTour: createPreziArcPlayer runs scheduled frames and stops immediately on cancel', () => {
  const viewport = { left: 0, top: 0, width: 1440, height: 900 };
  const fromCamera = Prezi.worldCenterToCamera({ x: 100, y: 100 }, 1.0, viewport);
  const toCamera = Prezi.worldCenterToCamera({ x: 2400, y: 600 }, 1.0, viewport);
  const arc = Prezi.planPreziCameraArc({ fromCamera, toCamera, viewport, durationMs: 400 });

  let fakeNow = 1000;
  const queue = new Map();
  let nextId = 1;
  const applied = [];
  let completed = false;

  const player = Prezi.createPreziArcPlayer({
    setCamera: (cam, meta) => applied.push({ cam, meta }),
    requestAnimationFrame: cb => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: id => queue.delete(id),
    now: () => fakeNow,
  });

  player.play(arc, { onComplete: () => { completed = true; } });
  assert.equal(player.isRunning(), true);
  assert.equal(queue.size, 1);

  // Advance halfway
  fakeNow = 1200;
  const firstCb = [...queue.values()][0];
  queue.clear();
  firstCb(fakeNow);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].meta.phase, 'pan');
  assert.equal(completed, false);

  // Cancel mid-flight -> stops immediately
  player.cancel();
  assert.equal(player.isRunning(), false);
  assert.equal(queue.size, 0);
});

test('PreziTour: multi-level hierarchy path (Desk -> Board -> Entity Frame -> Card -> Detail) & LCA-aware transitions', () => {
  assert.deepEqual(Prezi.PREZI_HIERARCHY_LEVELS, ['desk', 'board', 'entity-frame', 'card', 'detail']);
  assert.equal(Prezi.resolveHierarchyLevelForZoom(0.25), 'desk');
  assert.equal(Prezi.resolveHierarchyLevelForZoom(0.45), 'board');
  assert.equal(Prezi.resolveHierarchyLevelForZoom(0.7), 'entity-frame');
  assert.equal(Prezi.resolveHierarchyLevelForZoom(1.0), 'card');
  assert.equal(Prezi.resolveHierarchyLevelForZoom(1.6), 'detail');

  const nodes = [
    Prezi.createHierarchyNode({ id: 'desk-1', level: 'desk', label: '내 책상', rect: { x: 0, y: 0, width: 6000, height: 4000 } }),
    Prezi.createHierarchyNode({ id: 'board-1', level: 'board', label: '운영 보드', parentId: 'desk-1', rect: { x: 100, y: 100, width: 4200, height: 2400 } }),
    Prezi.createHierarchyNode({ id: 'frame-server', level: 'entity-frame', label: '서버', parentId: 'board-1', rect: { x: 200, y: 200, width: 1400, height: 1000 } }),
    Prezi.createHierarchyNode({ id: 'frame-billing', level: 'entity-frame', label: '결제', parentId: 'board-1', rect: { x: 2200, y: 200, width: 1400, height: 1000 } }),
    Prezi.createHierarchyNode({ id: 'card-supabase', level: 'card', label: 'Supabase', parentId: 'frame-server', rect: { x: 260, y: 300, width: 640, height: 480 } }),
    Prezi.createHierarchyNode({ id: 'card-stripe', level: 'card', label: 'Stripe', parentId: 'frame-billing', rect: { x: 2260, y: 300, width: 640, height: 480 } }),
    Prezi.createHierarchyNode({ id: 'detail-logs', level: 'detail', label: '에러 로그', parentId: 'card-supabase', rect: { x: 300, y: 420, width: 400, height: 220 } }),
  ];

  const fullPath = Prezi.buildHierarchyPath(nodes, 'detail-logs');
  assert.deepEqual(fullPath.map(n => n.level), ['desk', 'board', 'entity-frame', 'card', 'detail']);

  const upOne = Prezi.stepHierarchyUp(fullPath);
  assert.equal(upOne[upOne.length - 1].id, 'card-supabase');
  const downAgain = Prezi.stepHierarchyDown(upOne, nodes[6]);
  assert.equal(downAgain[downAgain.length - 1].id, 'detail-logs');

  const pathA = Prezi.buildHierarchyPath(nodes, 'card-supabase');
  const pathB = Prezi.buildHierarchyPath(nodes, 'card-stripe');
  const lca = Prezi.findHierarchyCommonAncestor(pathA, pathB);
  assert.equal(lca.id, 'board-1');
  assert.equal(lca.level, 'board');

  const viewport = { left: 0, top: 0, width: 1440, height: 900 };
  const fromCamera = Prezi.computeRectFramingCamera(nodes[4].rect, viewport);
  const transition = Prezi.planHierarchyTransition({
    fromPath: pathA,
    toPath: pathB,
    fromCamera,
    viewport,
  });

  assert.ok(transition);
  assert.equal(transition.lca.id, 'board-1');
  assert.equal(transition.breadcrumb, '내 책상 › 운영 보드 › 결제 › Stripe');
  assert.ok(transition.arc.apexZoom <= Prezi.PREZI_LEVEL_ZOOM_BANDS.board.ideal + 0.001);
});

test('PreziTour: computeHierarchyConnectorPath builds valid smooth cubic Bezier SVG paths for horizontal, vertical, and nested rects', () => {
  // Horizontal (parent left -> child right)
  const h = Prezi.computeHierarchyConnectorPath(
    { x: 100, y: 200, width: 300, height: 200 },
    { x: 640, y: 260, width: 300, height: 200 },
  );
  assert.ok(h);
  assert.equal(h.orientation, 'horizontal');
  assert.equal(h.start.x, 400);
  assert.equal(h.end.x, 640);
  assert.match(h.d, /^M [\d.-]+ [\d.-]+ C [\d.-]+ [\d.-]+, [\d.-]+ [\d.-]+, [\d.-]+ [\d.-]+$/);
  assert.ok(h.length > 200);
  assert.ok(h.bounds.width > 0 && h.bounds.height > 0);

  // Vertical (parent top -> child bottom)
  const v = Prezi.computeHierarchyConnectorPath(
    { x: 200, y: 100, width: 320, height: 180 },
    { x: 240, y: 520, width: 320, height: 180 },
  );
  assert.ok(v);
  assert.equal(v.orientation, 'vertical');
  assert.equal(v.start.y, 280);
  assert.equal(v.end.y, 520);
  assert.match(v.d, /^M /);

  // Nested (Card inside Entity Frame)
  const nested = Prezi.computeHierarchyConnectorPath(
    { x: 100, y: 100, width: 900, height: 640 },
    { x: 180, y: 210, width: 420, height: 320 },
  );
  assert.ok(nested);
  assert.equal(nested.orientation, 'nested');
  assert.ok(nested.length > 40);
  assert.match(nested.d, /^M [\d.-]+ [\d.-]+ C /);

  // Invalid inputs return null safely
  assert.equal(Prezi.computeHierarchyConnectorPath(null, { x: 0, y: 0, width: 10, height: 10 }), null);
  assert.equal(Prezi.computeHierarchyConnectorPath({ x: 0, y: 0, width: 0, height: 10 }, { x: 10, y: 10, width: 10, height: 10 }), null);
});

// ============================================================================
// 3. Canonical Design Docs presence & hygiene guard
// ============================================================================

test('Canonical Wave 4-B design docs exist and cover required architecture contracts', () => {
  const followDoc = fs.readFileSync(path.join(DOCS_DIR, 'EGDESK_AGENT_CAMERA_FOLLOW.md'), 'utf8');
  const sideStackDoc = fs.readFileSync(path.join(DOCS_DIR, 'EGDESK_SIDE_SPACE_STACK_AND_FIRST_RUN.md'), 'utf8');

  assert.match(followDoc, /#egd-agent-follow-pill/);
  assert.match(followDoc, /에이전트 따라보는 중/);
  assert.match(followDoc, /prefers-reduced-motion/);
  assert.match(followDoc, /Desk -> Board -> Entity Frame -> Card -> Detail/);
  assert.equal(followDoc.includes('\u2014'), false, 'no em-dash allowed');

  assert.match(sideStackDoc, /Canvas Chat/);
  assert.match(sideStackDoc, /Side Space/);
  assert.match(sideStackDoc, /SIDE_DOCK_STACK_MAX_VISIBLE/);
  assert.match(sideStackDoc, /shouldLaunchIntoBrowserFocus/);
  assert.match(sideStackDoc, /buildFirstDeskRevealPlan/);
  assert.equal(sideStackDoc.includes('\u2014'), false, 'no em-dash allowed');
});

test('AgentCameraFollow: scoped catch-up, late completion, stale cards and simultaneous rooms are independent', () => {
  const doc = createFakeDocument(), moves = [];
  for (const id of ['a', 'b']) { const card = doc.createElement('article'); card.id = id; doc.body.appendChild(card); }
  const ctrl = Follow.createAgentCameraFollowController({ document: doc, setCameraTarget: cam => moves.push(cam),
    resolveCardElement: id => doc.getElementById(id), resolveCardRect: () => ({ x: 400, y: 300, width: 800, height: 500 }) });
  const a = { runId: 'r1', clientThreadId: 'room-a' }, b = { runId: 'r2', clientThreadId: 'room-b' };
  const send = (scope, cardId, fields = {}) => ctrl.onAgentStep({ type: 'observe', cardId, ...scope, ...fields });
  send(a, 'a'); send(b, 'b');
  assert.equal(ctrl.pillElement, null);
  ctrl.startFollowing(a);
  assert.equal(ctrl.getState().activeCardId, 'a');
  for (const scope of [b, {}, { ...a, clientThreadId: 'room-b' }]) {
    assert.equal(send(scope, 'b').handled, false);
    assert.equal(send(scope, null, { type: 'done' }).handled, false);
  }
  assert.equal(send(a, 'missing').handled, false);
  assert.equal(send({}, 'b', { manual: true }).handled, false, 'a legacy manual cue cannot take over a room');
  assert.equal(moves.length, 1);
  assert.equal(ctrl.getState().activeCardId, 'a');
  ctrl.onUserInput('pointerdown');
  send(a, 'a'); send(b, 'b');
  ctrl.startFollowing(a);
  assert.equal(ctrl.getState().activeCardId, 'a');
  send(a, null, { type: 'done' });
  send(a, 'b');
  assert.equal(ctrl.isFollowing(), false);
  assert.equal(ctrl.pillElement.hidden, true);
  ctrl.startFollowing(a);
  assert.equal(ctrl.getState().activeCardId, null, 'a late result cannot resurrect a closed run');
  const c = { runId: 'r3', clientThreadId: 'room-c' };
  send(c, 'b');
  doc.getElementById('b').remove();
  const replacement = doc.createElement('article'); replacement.id = 'b'; doc.body.appendChild(replacement);
  ctrl.startFollowing(c);
  assert.equal(ctrl.getState().activeCardId, null, 'a recreated card cannot inherit the old card background step');
  ctrl.destroy();
});

test('AgentCameraFollow: live card records and task frames follow the run once, preserve up, and stop on its terminal relay', async () => {
  const BrowserStepsView = await import('../overlay/resources/EGDeskBrowserStepsView.sys.mjs');
  const SurfaceState = await import('../overlay/resources/EGDeskSurfaceState.sys.mjs');
  const source = fs.readFileSync(path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  function block(first, last) {
    const i = source.indexOf(first), j = source.indexOf(last, i + 1);
    assert.ok(i >= 0 && j > i, first);
    return source.slice(i, j);
  }
  const doc = createFakeDocument(), moves = [], live = { runId: 'run-a', clientThreadId: 'room-a' };
  const card = doc.createElement('article'); card.id = 'a'; card.className = 'egd-canvas-card egd-browser-card'; doc.body.appendChild(card);
  const ctrl = Follow.createAgentCameraFollowController({ document: doc, setCameraTarget: cam => moves.push(cam),
    resolveCardRect: () => ({ x: 400, y: 300, width: 800, height: 500 }) });
  const ChatState = await import('../overlay/resources/EGDeskChatState.sys.mjs');
  const thread = { id: 'local-a', clientBindingId: live.clientThreadId };
  const runs = { a: { ...live, conversationId: 'a', status: 'running' }, b: { ...live, clientThreadId: 'room-b', conversationId: 'b', status: 'running' } };
  const state = { agentCameraFollow: ctrl, codex: { browserSteps: [], threads: [thread], activeThreadId: thread.id, chatProtocol: { runs } } };
  const setup = new Function('state', 'document', 'card', 'agentCameraFollowInstance', 'SurfaceState', 'BrowserStepsView', 'ChatState', `
    const window = { dispatchEvent: e => routeBrowserAgentActionToFollow(e.detail) };
    const CustomEvent = class { constructor(type, opts) { this.type = type; this.detail = opts.detail; } };
    const agentControl = {count:0}, browserState = {}, agentActionHistory = [], BROWSER_AGENT_HISTORY_LIMIT = 8;
    const refreshAgentControl = () => {}, renderAgentTimeline = () => {}, emit = () => {}, CardLease = { stepIsHumanStep: () => false };
    let agentActionSeq = 0;
    ${block('    const cloneBrowserAgentPayload =', '    const browserAgentHistory =')}
    ${block('    const recordBrowserAgentAction =', '    const finalizeBrowserAgentAct =')}
    ${block('    const recordAgentToolActivity =', '    const startAgentToolActivity =')}
    ${block('  function routeBrowserAgentActionToFollow(', '  function installAgentCameraFollow(')}
    return { recordAgentToolActivity, frame(event) { switch(event.type) { ${block("        case 'browser.task.step':", "        case 'task.plan':")} } },
      terminal(event, run) { ${block('            // L54: the run\'s terminal event', "        case 'auth-status':").split('\n          }\n          return;')[0]} } };
  `);
  doc.querySelectorAll = () => [card];
  const io = setup(state, doc, card, ctrl, SurfaceState, BrowserStepsView, ChatState);
  const toggle = new Function('state', 'document', 'agentCameraFollowInstance', 'ChatState', 'syncWorkingBubbleFollowState',
    block('  function toggleAgentCameraFollow(', '  function routeBrowserAgentActionToFollow(') + 'return toggleAgentCameraFollow;')(state, doc, ctrl, ChatState, () => {});
  const frame = { ...live, type: 'browser.task.step', op: 'observe', taskId: 'task-a', cardId: 'a', ok: true, seq: 1 };
  const record = (scope, direction, outcome = 'confirmed') => io.recordAgentToolActivity({ cardId: 'a', ...scope, kind: 'act', action: { type: 'scroll', direction } }, outcome, Date.now());
  runs.collision = { ...runs.a, conversationId: 'another' };
  assert.equal(toggle({ runId: live.runId }), false, 'two conversations with the same run key in one room are ambiguous');
  delete runs.collision;
  assert.equal(toggle({ runId: live.runId }), true);
  assert.equal(ctrl.getState().session.clientThreadId, 'room-a');
  io.frame(frame); io.frame(frame);
  assert.equal(ctrl.getState().stepCount, 1);
  assert.equal(moves.length, 1);
  for (const patch of [{ runId: 'other' }, { clientThreadId: 'other' }, { cardId: 'missing' }, { runId: null }, { ok: false }, { op: 'done' }]) io.frame({ ...frame, seq: 2, ...patch });
  record({ ...live, runId: 'other' }, 'down'); record({ ...live, cardId: 'wrong' }, 'down'); record(live, 'down', 'refused');
  assert.equal(ctrl.getState().stepCount, 1);
  record(live, 'up');
  io.frame({ ...frame, op: 'scroll', seq: 2 });
  assert.equal(card.getAttribute('data-agent-follow-scroll'), 'up');
  assert.ok(ctrl.getState().lastStep.scrollDeltaY < 0);
  io.frame({ ...frame, op: 'scroll', direction: 'bottom', seq: 3 });
  assert.equal(card.getAttribute('data-agent-follow-scroll'), 'down');
  io.frame({ ...frame, op: 'scroll', direction: 'top', seq: 2 });
  assert.equal(card.getAttribute('data-agent-follow-scroll'), 'down', 'out-of-order replay');
  const second = doc.createElement('article'); second.id = 'b'; second.className = card.className; doc.body.appendChild(second);
  const view = () => [ctrl.getState().stepCount, ctrl.getState().activeCardId, card.getAttribute('data-agent-follow-scroll'), card.getAttribute('data-agent-follow-action')];
  for (const patch of [{ op: 'scroll' }, { op: 'done' }, { ok: false }, { cardId: 'closed' }]) {
    const base = { ...frame, taskId: 'barrier-' + (patch.op || patch.cardId || 'failed'), op: 'press' };
    io.frame(base);
    record(live, 'up');
    const before = view();
    io.frame({ ...base, ...patch, seq: 3 });
    io.frame({ ...base, seq: 2 });
    io.frame({ ...base, seq: 2, cardId: 'b' });
    io.frame({ ...base, seq: 3 });
    assert.deepEqual(view(), before, 'a non-visual seq 3 still fences replays: ' + base.taskId);
    io.frame({ ...base, seq: 4, op: 'scroll', direction: 'down' });
    assert.deepEqual(view(), [before[0] + 1, 'a', 'down', null]);
  }
  const next = { ...frame, taskId: 'parallel', op: 'press', seq: 1 };
  const count = ctrl.getState().stepCount;
  for (const phase of ['start', 'stop']) io.frame({ ...next, op: 'activity', phase });
  io.frame(next);
  assert.equal(ctrl.getState().stepCount, count + 1, 'activity can reuse the action number');
  const wrong = doc.createElement('div'); wrong.id = 'not-a-card'; doc.body.appendChild(wrong);
  for (const patch of [{ clientThreadId: 'room-b' }, { runId: 'another' }, { cardId: 'not-a-card' }, { cardId: '   ' }, { op: 'other' }]) {
    io.frame({ ...next, seq: 100, ...patch });
  }
  io.frame({ ...next, taskId: 'independent', seq: 100, ok: false });
  io.frame({ ...next, seq: 2, cardId: 'b' });
  assert.equal(ctrl.getState().activeCardId, 'b', 'foreign and malformed progress cannot suppress the next valid step');
  second.remove();
  const replacement = doc.createElement('article'); replacement.id = 'b'; replacement.className = card.className; doc.body.appendChild(replacement);
  io.frame({ ...next, seq: 100, cardId: 'b' });
  assert.equal(replacement.getAttribute('data-agent-follow-target'), null);
  io.frame({ ...next, seq: 3, cardId: 'a' });
  assert.equal(ctrl.getState().activeCardId, 'a', 'a replaced element cannot advance the prior card generation');
  const end = (scope, event) => io.terminal({ ...scope, event }, scope);
  end({ ...live, runId: 'other' }, 'run.completed');
  end({ ...live, clientThreadId: 'other' }, 'run.unavailable');
  assert.equal(ctrl.isFollowing(), true);
  end(live, 'run.completed');
  io.frame({ ...next, seq: 4 }); record(live, 'down');
  assert.deepEqual([ctrl.isFollowing(), ctrl.pillElement.hidden, card.getAttribute('data-agent-follow-target')], [false, true, null]);
  for (const event of ['run.stop_requested', 'run.unavailable']) {
    const scope = { ...live, runId: `run-${event}` };
    ctrl.startFollowing(scope); record(scope, 'top'); end(scope, event);
    assert.equal(ctrl.isFollowing(), false);
  }
  ctrl.destroy();
});
