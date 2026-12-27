import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Follow from '../overlay/resources/EGDeskAgentCameraFollow.sys.mjs';
import * as Prezi from '../overlay/resources/EGDeskPreziTour.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.resolve(__dirname, '../docs/design');
// Share one source string so fixture closures do not retain a copy per camera setup.
const SURFACE_SOURCE = fs.readFileSync(path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js'), 'utf8');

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
  const source = SURFACE_SOURCE;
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

// Exercise the actual board-title activation (Enter's click has no pointerdown),
// document wheel capture and zoom controls while both camera players are live.
async function followSurface({ sameLead = false, reducedMotion = false, storedRegion = false } = {}) {
  const BoardAgents = await import('../overlay/resources/EGDeskBoardAgents.sys.mjs');
  const BoardDraw = await import('../overlay/resources/EGDeskBoardDraw.sys.mjs');
  const BoardLifecycle = await import('../overlay/resources/EGDeskBoardLifecycle.sys.mjs');
  const RecoveryState = await import('../overlay/resources/EGDeskRecoveryState.sys.mjs');
  const ViewportExtras = await import('../overlay/resources/EGDeskViewportExtras.sys.mjs');
  const SurfaceState = await import('../overlay/resources/EGDeskSurfaceState.sys.mjs');
  const source = SURFACE_SOURCE;
  const part = (first, last) => {
    const i = source.indexOf(first), j = source.indexOf(last, i + 1);
    assert.ok(i >= 0 && j > i, first);
    return source.slice(i, j);
  };
  const doc = createFakeDocument({ reducedMotion }), win = doc.createElement('window');
  Object.assign(doc, { addEventListener: doc.body.addEventListener, querySelectorAll: () => [] });
  const frames = new Map(), noop = () => {};
  let tick = 0, id = 0;
  Object.assign(win, { innerWidth: 1440, innerHeight: 900,
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; }, cancelAnimationFrame(key) { frames.delete(key); } });
  const flush = (count = 120) => {
    for (let i = 0; i < count; i++) {
      tick += 16;
      for (const [key, fn] of [...frames]) if (frames.delete(key)) fn(tick);
    }
  };
  const el = (tag, attrs = {}, ...kids) => {
    const node = doc.createElement(tag);
    node.focus = () => { doc.activeElement = node; };
    node.select = noop;
    for (const [key, value] of Object.entries(attrs)) {
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'hidden') node.hidden = true;
      else if (key === 'data') Object.assign(node.dataset, value);
      else node.setAttribute(key, value);
    }
    for (const kid of kids) if (kid && typeof kid === 'object') node.appendChild(kid);
    return node;
  };
  const viewport = doc.body.appendChild(el('div', { id: 'egd-canvas-viewport' }));
  const card = viewport.appendChild(el('article', { id: 'card-A', class: 'egd-browser-card egd-canvas-card' }));
  const state = { codex: { activeThreadId: 'room-A', boardThreadBindUi: true, threadDrafts: {},
    threads: ['A', 'B'].map(key => ({ id: 'room-' + key, type: 'group', boundBoardId: key })) },
    agenda: {}, boards: { projections: {} }, pan: { x: 0, y: 0 }, zoom: 1, surface: {} };
  for (const key of ['A', 'B']) state.boards.projections[key] = { id: key, boardId: key,
    source: { agenda: { agents: [{ profileId: sameLead ? 'lead-A' : 'lead-' + key }] } } };
  const agendas = {};
  for (const p of Object.values(state.boards.projections)) {
    p.members = [];
    agendas[p.id] = { agenda: { id: p.id, title: p.id, ...p.source.agenda } };
  }
  const boardHistory = {};
  const recovery = Promise.withResolvers();
  const env = { state, document: doc, window: win, el, viewport, BoardAgents, SurfaceState, ViewportExtras,
    boardHistory, renderBoardHistoryPanel: noop, deskStoreSync: () => ({ revertBoard: () => recovery.promise }),
    syncAllDeskWindowBoardMetadata: noop, markAgendaClosed: noop, setActiveEntity: noop, closeAgendaCloseGuard: noop,
    BoardDraw, BoardLifecycle, RecoveryState, cardSeq: 0, coerceAgendaStore: () => ({ agendas, meta: {} }), closeAgendaSwitcher: noop,
    writeAgendaStoreAndSync: () => true, boardNotice: noop,
    safeViewportWorldRect: () => ({ x: 0, y: 0, left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 }),
    syncRestoredMemoReferences: noop,
    restoreBoardGroups: noop, refreshBoardRegion: projection => ({ id: projection.id }), scheduleDeskSessionSave: noop,
    AgentCameraFollow: Follow, PreziTour: Prezi, preziArcPlayerInstance: null, Element: Object,
    // Harness gap, not a behaviour change: commit ef61f2f7 (feat(wheel+rail): unify Desk wheel/trackpad ...) wrapped the card-scroll-rail
    // install in `try { ChromeUtils.importESModule(...) } catch { console.warn(TAG, ...) }` inside the sliced zoom/pan block. This
    // harness defines neither, so the ReferenceError for ChromeUtils fell into the catch and then threw again on TAG (57 failures).
    // The rail controller has its own suite (egdesk-card-scroll-rail.test.mjs); here the module is a no-op stub, so no rail is created.
    TAG: '[eg-desk-surface]', ChromeUtils: { importESModule: () => ({}) },
    // The camera fixture has no edge context bar or look subscription.
    ensureOption1EdgeContextBar: () => null, edgeContextBarLookStop: null, designVirtualWatch: null,
    WheelEvent: { DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 }, performance: { now: () => tick },
    safeViewportRect: () => ({ left: 0, top: 0, width: 1440, height: 900 }), prefersReducedMotion: () => reducedMotion,
    persistentEntityGeometry: () => ({ x: 2300, y: 820, width: 840, height: 620 }),
    memoReadWatches: new Map(), syncBoardMembers: noop, emit: noop, apply: noop, syncViewportAgendaRail: noop,
    buildBoardRegionProjectChip: noop, installSelectionHum: noop, deskIcon: noop, invalidateReviewContext: noop };
  if (storedRegion) {
    delete env.safeViewportRect;
    delete env.refreshBoardRegion;
    delete env.setActiveEntity;
    Object.assign(env, { isCardFullscreen: () => false, unregisterSourceRefCard: noop });
    const layer = viewport.appendChild(el('div', { id: 'egd-canvas-layer' }));
    layer.prepend = node => layer.appendChild(node);
    Object.assign(env, { syncBoardRegionMarks: noop, syncBoardRegionProject: noop, scheduleViewportBoardSync: noop,
      persistentEntityGeometry: node => node.style?.left ? { x: parseFloat(node.style.left), y: parseFloat(node.style.top),
        width: parseFloat(node.style.width), height: parseFloat(node.style.height) } : { x: 2300, y: 820, width: 840, height: 620 } });
  }
  const io = new Function(...Object.keys(env), `
    ${storedRegion ? part('  function safeViewportRect(', '  // The visible safe area in world px')
      + part('  function setActiveEntity(', '  function setSelectedEntities(')
      + part('  function refreshBoardRegion(', '  let boardRegionMenu =')
      + part('  function boardDrawnRegion(', '  // A child region is drawn') : ''}
    ${part('  const ZOOM_MIN =', '  const AGENDA_STORAGE_PREF')}
    ${part('  function getCodexThreadById(', '  function withCodexThread(')}
    ${part('  const recentBoardProjectionIds =', '  // ── Round i (L65)')}
    ${part('    const findThreadIndexById =', '    const findThreadIndexByConversationId =')}
    ${part('    const markThreadRead =', '    const appendMessageToThread =')}
    state.codexBridge = { refreshRoomProjectDefault() {}, ${part('      selectThread(threadId, options = {})', '      toggleThreadPin(')} };
    ${part("    const zoomValue = el('button', { type: 'button', class: 'egd-zoom-value'", '    function apply()')}
    ${part('    let frame = 0;\n    const animateToTargets =', '    // [돌아가기]')}
    ${part('    const currentCameraTarget =', '    function syncReturnButton()')}
    ${part('    const closeZoomInput =', '    // [맞춤]:')}
    ${part('    const panCanvasByWheel =', "    zoomFitButton.addEventListener('click'")}
    ${part('    let wheelGuardReadAt =', "    window.addEventListener('keyup', (ev) => {")}
    ${part('  let agentCameraFollowInstance = null;', '  let wave34UnloadBound =')}
    ${part('  function safeLocalBoardSnapshot(', '  function serializeAgendaSnapshot(')}
    ${part('  function switchAgenda(', '  function canSaveLocalBoardView(')}
    ${part('  function openBoardSnapshot(', '  function retargetRestoredEntityId(')}
    ${part('  let boardDrawListCache =', '  // The parent is looked for')}
    ${part('  function boardDrawOpenChildren(', '  // The region a drawn Board keeps')}
    const rowFor = entry => ${part(" : el('div', {\n      class: 'egd-agenda-switch-row' + (entry.current",
      "      el('span', { class: 'egd-agenda-switch-row-dot'").replace(' : ', '')});
    const titles = {};
    for (const projection of Object.values(state.boards.projections)) {
      let region;
      ${part("      region = el('section', {\n        id: projection.id, class: 'egd-board-region'", "      document.getElementById('egd-canvas-layer').prepend(region);")}
      titles[projection.id] = viewport.appendChild(region).querySelector('.egd-board-region-title');
    }
    ${part('  async function applyBoardBodyLocally(', '  function boardConflictView(')}
    ${part('  const boardCloseRequests =', '  // What closes with this Board')}
    ${part('  function closeCurrentAgenda(', '  function agendaCardCountForSnapshot(')}
    ${part('  async function revertBoardVersion(', '  // Adapter onto the SAME Board projections')}
    return { titles, rowFor, zoomValue, zoomInput, zoomInButton, zoomOutButton, currentCameraTarget, boardDrawStoreRejected,
      revertBoardVersion, applyBoardBodyLocally, safeViewportRect, setActiveEntity, closeCurrentAgenda, completeAgendaClose,
      ctrl: installAgentCameraFollow(viewport), toggleAgentCameraFollow };
  `)(...Object.values(env));
  const send = (target, type, args) => target.dispatchEvent({ type, target, preventDefault: noop,
    stopPropagation: noop, stopImmediatePropagation: noop, ...args });
  const activate = key => send(io.titles[key], 'click', { detail: 0 });
  const row = (id, key) => send(io.rowFor({ id, title: id, current: id === state.boards.activeProjectionId }), 'keydown', { key });
  const key = (value, options = {}) => send(win, 'keydown', { key: value, metaKey: true, ...options });
  const wheel = (deltaY, deltaX = 0) => send(doc.body, 'wheel', { target: viewport, ctrlKey: true, deltaY, deltaX, clientX: 540, clientY: 310 });
  const type = value => { io.zoomValue.click(); io.zoomInput.value = value; send(io.zoomInput, 'keydown', { key: 'Enter' }); };
  const step = () => send(win, 'egdesk:browser-agent-action', { detail: { source: 'model-tool', outcome: 'confirmed',
    action: { type: 'focus-card' }, runId: 'run', clientThreadId: 'room-A', cardId: card.id } });
  const follow = () => { assert.equal(io.toggleAgentCameraFollow({ runId: 'run' }), true); step(); };
  activate('A');
  return { ...io, state, card, frames, flush, activate, follow, step, key, wheel, type, agendas, row, boardHistory, recovery, doc };
}

for (const sameLead of [false, true]) {
  test(`AgentCameraFollow: board title activation yields the camera independently of chat continuity (same lead: ${sameLead})`, async t => {
    const h = await followSurface({ sameLead });
    t.after(() => h.ctrl.destroy());
    h.follow(); h.flush(12);
    h.activate('A'); assert.ok(h.ctrl.isFollowing());
    const before = h.currentCameraTarget();
    h.activate('B');
    assert.equal(h.state.codex.activeThreadId, sameLead ? 'room-A' : 'room-B');
    assert.equal(h.ctrl.isFollowing(), false);
    assert.equal(h.card.getAttribute('data-agent-follow-target'), null);
    assert.ok(h.ctrl.pillElement.hidden);
    h.step(); h.flush();
    assert.deepEqual(h.currentCameraTarget(), before);
    assert.equal(h.frames.size, 0);
    h.activate('A'); assert.equal(h.ctrl.isFollowing(), false);
  });
}

for (const [name, zoom] of Object.entries({ wheel: h => h.wheel(24), percent: h => h.type('150'),
  shortcut: h => h.key('='), button: h => h.zoomOutButton.click(), reset: h => h.key('0') })) {
  test(`AgentCameraFollow: direct ${name} wins over a live glide without switching boards`, async t => {
    const h = await followSurface();
    t.after(() => h.ctrl.destroy());
    h.follow(); h.flush(name === 'reset' ? 0 : 12);
    assert.ok(h.frames.size > 0);
    zoom(h);
    const requested = h.currentCameraTarget();
    if (name === 'percent') assert.equal(requested.zoom, 1.5);
    if (name === 'reset') assert.deepEqual(requested, { zoom: 1, pan: { x: 0, y: 0 } });
    h.step(); h.flush();
    assert.deepEqual({ zoom: h.state.zoom, pan: h.state.pan }, requested);
    assert.equal(h.ctrl.isFollowing(), false);
    assert.equal(h.state.canvasUserCameraRevision || 0, name === 'reset' ? 0 : 1);
    assert.equal(h.frames.size, 0);
  });
}

test('AgentCameraFollow: repeated manual zoom, explicit re-entry, invalid input and motion preference', async t => {
  for (const reducedMotion of [false, true]) {
    const h = await followSurface({ reducedMotion });
    t.after(() => h.ctrl.destroy());
    h.type('150'); h.key('='); h.zoomOutButton.click();
    h.flush(); assert.equal(h.state.zoom, 1.5);
    h.follow(); h.type('invalid');
    assert.ok(h.ctrl.isFollowing());
    h.flush(); assert.equal(h.state.zoom, 0.95);
    h.type('150'); h.wheel(-24); h.wheel(24); h.zoomInButton.click(); h.key('-');
    h.activate('B'); h.step(); h.flush();
    assert.ok(Math.abs(h.state.zoom - 1.5) < 1e-10);
    assert.equal(h.state.canvasUserCameraRevision, 8);
    assert.equal(h.frames.size, 0);
  }
});

for (const key of ['Enter', ' ']) {
  test('AgentCameraFollow: reopening the current board with an unopened child keeps the glide: ' + (key === ' ' ? 'Space' : key), async t => {
    const h = await followSurface();
    t.after(() => h.ctrl.destroy());
    h.state.codex.boardDrawUi = true;
    h.agendas.C = { agenda: { id: 'C', title: 'C', parentBoardId: 'A', agents: [{ profileId: 'lead-C' }],
      region: { x: 100, y: 200, width: 300, height: 200 } } };
    h.follow(); h.flush(4);
    h.row('A', key);
    assert.ok(Object.values(h.state.boards.projections).some(p => p.boardId === 'C'));
    assert.equal(h.state.boards.activeProjectionId, 'A');
    assert.equal(h.state.codex.activeThreadId, 'room-A');
    assert.ok(h.ctrl.isFollowing());
    h.flush();
    assert.equal(h.state.zoom, 0.95);
    assert.equal(h.ctrl.getState().activeCardId, 'card-A');
    h.row('B', key);
    assert.equal(h.state.codex.activeThreadId, 'room-B');
    assert.equal(h.ctrl.isFollowing(), false);
    h.flush(); assert.equal(h.frames.size, 0);
  });
}

for (const [name, gesture] of Object.entries({
  composing: h => h.key('0', { ctrlKey: true, metaKey: false, isComposing: true }),
  legacyIME: h => h.key('0', { keyCode: 229 }), horizontal: h => h.wheel(0, 12),
})) {
  test('AgentCameraFollow: non-zoom input keeps the active glide: ' + name, async t => {
    const h = await followSurface();
    t.after(() => h.ctrl.destroy());
    h.follow(); h.flush(12);
    const before = h.currentCameraTarget();
    gesture(h);
    assert.ok(h.ctrl.isFollowing());
    assert.deepEqual(h.currentCameraTarget(), before);
    assert.equal(h.state.canvasUserCameraRevision || 0, 0);
    h.flush(); assert.equal(h.state.zoom, 0.95);
    h.key('0'); assert.equal(h.ctrl.isFollowing(), false);
    h.flush(); assert.equal(h.state.zoom, 1); assert.equal(h.frames.size, 0);
  });
}

for (const error of ['BOARD_PARENT_MISSING', 'BOARD_PARENT_CYCLE', 'BOARD_DEPTH_LIMIT', 'INVALID_BOARD_AGENTS']) {
  test('AgentCameraFollow: automatic board rollback preserves follow started during save: ' + error, async t => {
    const h = await followSurface();
    t.after(() => h.ctrl.destroy());
    h.state.codex.boardDrawUi = true;
    const prior = { activeProjectionId: 'A', activeAgendaId: 'A' };
    h.activate('B');
    assert.equal(h.state.boards.activeProjectionId, 'B');
    h.state.codexBridge.selectThread('room-A', { openConversation: false });
    h.follow(); h.flush(4);
    assert.ok(h.ctrl.isFollowing());
    assert.ok(h.boardDrawStoreRejected('B', { stored: 'local', error }, prior));
    assert.equal(h.state.boards.activeProjectionId, 'A');
    assert.equal(h.state.codex.activeThreadId, 'room-A');
    assert.equal(h.state.boards.projections.B, undefined);
    assert.equal(h.agendas.B, undefined);
    assert.ok(h.ctrl.isFollowing());
    h.flush();
    assert.equal(h.ctrl.getState().activeCardId, 'card-A');
    assert.equal(h.state.zoom, 0.95);
    assert.equal(h.frames.size, 0);
  });
}

for (const [frames, key] of [[4, 'Enter'], [12, ' ']]) {
  test('AgentCameraFollow: board list reveal settles the interrupted glide after ' + frames + ' frames', async t => {
    const h = await followSurface();
    t.after(() => h.ctrl.destroy());
    h.follow(); h.flush(frames);
    const zoom = h.state.zoomTarget;
    assert.notEqual(h.state.zoom, zoom);
    h.row('B', key);
    assert.equal(h.state.boards.activeProjectionId, 'B');
    assert.equal(h.state.codex.activeThreadId, 'room-B');
    assert.equal(h.ctrl.isFollowing(), false);
    assert.equal(h.ctrl.getState().lastStopReason, 'focus');
    const requested = h.currentCameraTarget();
    assert.equal(requested.zoom, zoom);
    h.step(); h.flush(150);
    assert.deepEqual({ pan: h.state.pan, zoom: h.state.zoom }, requested);
    assert.deepEqual(h.currentCameraTarget(), requested);
    assert.equal(h.state.canvasUserCameraRevision || 0, 0);
    assert.equal(h.frames.size, 0);
  });
}

for (const follow of [true, false]) {
  test('AgentCameraFollow: board list consumes the pending manual zoom, follow=' + follow, async t => {
    for (const reducedMotion of [false, true]) {
      const h = await followSurface({ reducedMotion });
      t.after(() => h.ctrl.destroy());
      if (follow) { h.follow(); h.flush(4); }
      h.key('=', { ctrlKey: true, metaKey: false });
      h.flush(12);
      const zoom = h.state.zoomTarget;
      if (!reducedMotion) {
        assert.equal(zoom, follow ? 1.2075 : 1.25);
        assert.notEqual(h.state.zoom, zoom);
      }
      assert.equal(h.ctrl.isFollowing(), false);
      h.row('B', 'Enter');
      const reveal = h.currentCameraTarget();
      assert.equal(reveal.zoom, zoom);
      assert.deepEqual({ pan: h.state.pan, zoom: h.state.zoom }, reveal);
      h.step(); h.flush(180);
      assert.deepEqual({ pan: h.state.pan, zoom: h.state.zoom }, reveal);
      assert.equal(h.frames.size, 0);
      assert.equal(h.state.canvasUserCameraRevision, 1);
      h.type('150'); h.row('A', ' '); h.row('B', 'Enter');
      assert.equal(h.state.zoom, 1.5);
      h.wheel(-32);
      const manual = h.currentCameraTarget();
      assert.ok(manual.zoom > 1.5);
      h.step(); h.flush(180);
      assert.deepEqual({ pan: h.state.pan, zoom: h.state.zoom }, manual);
      assert.equal(h.state.boards.activeProjectionId, 'B');
      assert.equal(h.state.codex.activeThreadId, 'room-B');
      assert.equal(h.state.canvasUserCameraRevision, 3);
      assert.equal(h.frames.size, 0);
    }
  });
}

test('AgentCameraFollow: automatic rollback cannot restart follow over a manual camera target', async t => {
  const h = await followSurface();
  t.after(() => h.ctrl.destroy());
  h.state.codex.boardDrawUi = true;
  h.activate('B');
  h.state.codexBridge.selectThread('room-A', { openConversation: false });
  h.follow(); h.flush(12);
  h.key('-'); h.flush(2);
  const target = h.currentCameraTarget();
  assert.equal(h.ctrl.isFollowing(), false);
  assert.ok(h.boardDrawStoreRejected('B', { stored: 'local', error: 'BOARD_PARENT_CYCLE' },
    { activeProjectionId: 'A', activeAgendaId: 'A' }));
  h.step(); h.flush(180);
  assert.equal(h.state.boards.activeProjectionId, 'A');
  assert.equal(h.ctrl.isFollowing(), false);
  assert.deepEqual(h.currentCameraTarget(), target);
  assert.deepEqual({ pan: h.state.pan, zoom: h.state.zoom }, target);
  assert.equal(h.frames.size, 0);
});

test('AgentCameraFollow: an ordinary immediate pan still owns only position', async t => {
  const h = await followSurface();
  t.after(() => h.ctrl.destroy());
  h.key('='); h.flush(1);
  const zoom = h.state.zoom;
  const pan = { x: 62, y: -83 };
  assert.notEqual(zoom, h.state.zoomTarget);
  h.state.setCanvasPanTarget(pan, { immediate: true });
  assert.deepEqual(h.state.pan, pan);
  assert.equal(h.state.zoom, zoom);
  assert.equal(h.state.zoomTarget, 1.25);
});

test('AgentCameraFollow: selecting the current board does not snap an ongoing follow', async t => {
  const h = await followSurface();
  t.after(() => h.ctrl.destroy());
  h.follow(); h.flush(4);
  const zoom = h.state.zoom;
  assert.notEqual(zoom, h.state.zoomTarget);
  h.row('A', 'Enter');
  assert.ok(h.ctrl.isFollowing());
  assert.equal(h.state.zoom, zoom);
  h.flush();
  assert.equal(h.state.zoom, 0.95);
  assert.equal(h.state.zoom, h.state.zoomTarget);
  assert.equal(h.frames.size, 0);
});

for (const boardId of ['A', 'B']) {
  test('AgentCameraFollow: pending version restore is not a second focus request for ' + boardId, async t => {
    for (const manual of [false, true]) {
      const h = await followSurface();
      t.after(() => h.ctrl.destroy());
      if (boardId === 'B') h.activate('B');
      const record = { revision: 1, body: structuredClone(h.agendas[boardId]) };
      Object.assign(h.boardHistory, { boardId, record });
      const pending = h.revertBoardVersion(1);
      assert.equal(h.boardHistory.busy, true);
      if (boardId === 'B') h.row('A', 'Enter');
      h.follow(); h.flush(4);
      if (manual) { h.key('='); h.flush(1); h.wheel(-35); }
      const camera = { pan: { ...h.state.pan }, zoom: h.state.zoom };
      const target = h.currentCameraTarget();
      const revision = h.state.canvasUserCameraRevision || 0;
      h.recovery.resolve({ reverted: true, revision: 3 });
      assert.equal(await pending, true);
      assert.equal(h.boardHistory.busy, false);
      assert.equal(h.state.boards.projections[boardId], undefined);
      assert.ok(Object.values(h.state.boards.projections).some(p => p.boardId === boardId));
      assert.equal(h.ctrl.isFollowing(), !manual);
      assert.deepEqual({ pan: h.state.pan, zoom: h.state.zoom }, camera);
      assert.deepEqual(h.currentCameraTarget(), target);
      h.step(); h.flush(180);
      assert.equal(h.ctrl.isFollowing(), !manual);
      if (manual) assert.deepEqual({ pan: h.state.pan, zoom: h.state.zoom }, target);
      else assert.equal(h.state.zoom, 0.95);
      assert.equal(h.state.canvasUserCameraRevision || 0, revision);
      assert.equal(h.frames.size, 0);
    }
  });
}

test('AgentCameraFollow: which-only IME input cannot reset or zoom the camera', async t => {
  for (const metaKey of [true, false]) {
    const h = await followSurface();
    t.after(() => h.ctrl.destroy());
    h.follow(); h.flush(4);
    const target = h.currentCameraTarget();
    for (const key of ['0', '=', '-']) {
      h.key(key, { metaKey, ctrlKey: !metaKey, which: 229, preventDefault: () => assert.fail('IME owns this key') });
      assert.ok(h.ctrl.isFollowing());
      assert.deepEqual(h.currentCameraTarget(), target);
    }
    h.zoomValue.click(); h.zoomInput.value = '155';
    h.zoomInput.dispatchEvent({ type: 'keydown', key: 'Enter', which: 229,
      preventDefault: () => assert.fail('IME owns percent input') });
    assert.ok(h.ctrl.isFollowing());
    assert.deepEqual(h.currentCameraTarget(), target);
    h.flush();
    assert.equal(h.state.zoom, 0.95);
    assert.equal(h.state.canvasUserCameraRevision || 0, 0);
    h.key('0', { metaKey, ctrlKey: !metaKey });
    h.flush();
    assert.equal(h.ctrl.isFollowing(), false);
    assert.equal(h.state.zoom, 1);
    assert.equal(h.state.canvasUserCameraRevision, 1);
  }
});

for (const latest of [false, true]) {
  test('AgentCameraFollow: reveal an unopposed stored board within the safe viewport, latest=' + latest, async t => {
    const h = await followSurface({ storedRegion: true });
    t.after(() => h.ctrl.destroy());
    const region = { x: 2320, y: 150, width: 360, height: 260 };
    const body = { agenda: { ...h.agendas.A.agenda, region } };
    h.state.codex.boardDrawUi = true;
    Object.assign(h.boardHistory, { boardId: 'A', record: { revision: 1, body } });
    const pending = latest ? h.applyBoardBodyLocally('A', body) : h.revertBoardVersion(1);
    h.recovery.resolve({ reverted: true, revision: 3 });
    assert.equal(await pending, true);
    h.flush();
    assert.equal(h.safeViewportRect().right, 1416);
    assert.deepEqual(h.state.pan, { x: -1264, y: 0 });
    assert.equal(region.x + region.width + h.state.pan.x, h.safeViewportRect().right);
    assert.deepEqual(h.currentCameraTarget(), { pan: h.state.pan, zoom: 1 });
    assert.equal(h.state.canvasUserCameraRevision || 0, 0);
    assert.equal(h.frames.size, 0);
  });
}

test('AgentCameraFollow: returning to the same position or stopping a new follow supersedes a pending reveal', async t => {
  for (const act of ['roundTrip', 'followStop', 'boardRoundTrip', 'newTarget']) {
    const h = await followSurface({ storedRegion: true });
    t.after(() => h.ctrl.destroy());
    const region = { x: 2320, y: 150, width: 360, height: 260 };
    const body = { agenda: { ...h.agendas.A.agenda, region } };
    Object.assign(h.boardHistory, { boardId: 'A', record: { revision: 1, body } });
    const pending = h.revertBoardVersion(1);
    if (act === 'roundTrip') { h.key('='); h.key('0'); }
    if (act === 'followStop') { h.follow(); h.ctrl.stopFollowing('manual'); }
    if (act === 'boardRoundTrip') { h.activate('B'); h.activate('A'); }
    if (act === 'newTarget') h.state.setCanvasPanTarget({ x: -87, y: 24 });
    const requested = h.currentCameraTarget();
    h.recovery.resolve({ reverted: true, revision: 3 });
    assert.equal(await pending, true);
    h.flush();
    assert.deepEqual({ pan: h.state.pan, zoom: h.state.zoom }, requested, act);
    assert.equal(h.ctrl.isFollowing(), false);
    assert.equal(h.frames.size, 0);
  }
});

test('AgentCameraFollow: closing the restored board may release its own selection, not a later user choice', async t => {
  for (const clearByUser of [false, true]) {
    const h = await followSurface({ storedRegion: true });
    t.after(() => h.ctrl.destroy());
    const view = h.doc.body.appendChild(h.doc.createElement('article'));
    view.id = 'member'; view.dataset.projectionId = 'A'; view.contains = () => false;
    const closing = Promise.withResolvers();
    view._beforeClose = () => closing.promise;
    h.state.boards.projections.A.members = [{ viewId: view.id }];
    h.setActiveEntity(view);
    const region = { x: 2320, y: 150, width: 360, height: 260 };
    const pending = h.applyBoardBodyLocally('A', { agenda: { ...h.agendas.A.agenda, region } });
    if (clearByUser) h.setActiveEntity(null);
    closing.resolve(true);
    assert.equal(await pending, true);
    h.flush();
    assert.equal(view.isConnected, false);
    assert.equal(h.state.activeEntityId, null);
    assert.equal(h.state.pan.x, clearByUser ? 0 : -1264);
    assert.equal(h.frames.size, 0);
  }
});

for (const hook of ['_beforeClose', '_closeOwnedRuntime']) {
  test('AgentCameraFollow: restore joining ' + hook + ' respects only the shared close selection release', async t => {
    for (const action of ['none', 'clear', 'roundTrip', 'other']) {
      const h = await followSurface({ storedRegion: true });
      t.after(() => h.ctrl.destroy());
      const view = h.doc.body.appendChild(h.doc.createElement('article'));
      view.id = 'member'; view.dataset.projectionId = 'A'; view.contains = () => false;
      h.card.contains = () => false;
      const gate = Promise.withResolvers();
      let calls = 0;
      view[hook] = () => { calls++; return gate.promise; };
      h.state.boards.projections.A.members = [{ viewId: view.id }];
      h.setActiveEntity(view);
      const closing = h.closeCurrentAgenda();
      assert.equal(calls, 1);
      const region = { x: 2320, y: 150, width: 360, height: 260 };
      const restoring = h.applyBoardBodyLocally('A', { agenda: { ...h.agendas.A.agenda, region } });
      assert.equal(h.completeAgendaClose({ projectionId: 'A' }), closing);
      if (action === 'clear') h.setActiveEntity(null);
      if (action === 'other' || action === 'roundTrip') h.setActiveEntity(h.card);
      if (action === 'roundTrip') h.setActiveEntity(view);
      gate.resolve(true);
      assert.equal(await closing, true);
      assert.equal(await restoring, true);
      h.flush();
      assert.equal(calls, 1);
      assert.equal(view.isConnected, false);
      assert.equal(h.state.activeEntityId, action === 'other' ? h.card.id : null);
      assert.equal(h.state.canvasSelectionRevision, action === 'roundTrip' ? 4 : 2);
      assert.equal(h.state.pan.x, action === 'none' ? -1264 : 0, action);
      assert.deepEqual(h.state.pan, h.state.panTarget);
      assert.equal(h.frames.size, 0);
    }
  });
}

for (const hook of ['_beforeClose', '_closeOwnedRuntime']) {
  test('AgentCameraFollow: only the last restore on one close can reveal after ' + hook, async t => {
    for (const act of ['between', 'after', 'follow', 'veto']) {
      const h = await followSurface({ storedRegion: true });
      t.after(() => h.ctrl.destroy());
      const view = h.doc.body.appendChild(h.doc.createElement('article'));
      view.id = 'member'; view.dataset.projectionId = 'A'; view.contains = () => false;
      h.state.boards.projections.A.members = [{ viewId: view.id }];
      h.setActiveEntity(view);
      const gate = Promise.withResolvers();
      let calls = 0, reveals = 0;
      view[hook] = () => { calls++; return gate.promise; };
      const pan = h.state.setCanvasPanTarget;
      h.state.setCanvasPanTarget = (target, options) => {
        if (options?.immediate) reveals++;
        return pan(target, options);
      };
      const apply = x => h.applyBoardBodyLocally('A', { agenda: { ...h.agendas.A.agenda,
        region: { x, y: 150, width: 360, height: 260 } } });
      const closing = h.closeCurrentAgenda();
      const first = apply(-820);
      h.key('='); h.key('0'); h.flush();
      const second = apply(2320);
      h.setActiveEntity(null); h.setActiveEntity(view);
      const last = apply(2320);
      if (act === 'after') { h.key('='); h.key('0'); }
      if (act === 'follow') h.follow();
      gate.resolve(act !== 'veto');
      const ok = act !== 'veto';
      assert.deepEqual(await Promise.all([closing, first, second, last]), [ok, ok, ok, ok]);
      assert.equal(calls, 1);
      assert.equal(view.isConnected, !ok);
      h.flush();
      assert.equal(reveals, act === 'between' ? 1 : 0, act);
      if (act === 'follow') {
        assert.ok(h.ctrl.isFollowing());
        assert.equal(h.state.zoom, 0.95);
      } else assert.equal(h.state.pan.x, act === 'between' ? -1264 : 0);
      if (!ok) {
        view[hook] = async () => true;
        assert.ok(await apply(2320));
        assert.equal(reveals, 1);
        assert.equal(h.state.pan.x, -1264);
      }
      assert.equal(h.frames.size, 0);
    }
  });
}

for (const otherBoard of [false, true]) {
  test('AgentCameraFollow: an earlier automatic reopen does not consume a pending reveal, other board=' + otherBoard, async t => {
    for (const intervention of ['none', 'between', 'later', 'selection', 'target', 'follow']) {
      const h = await followSurface({ storedRegion: true });
      h.card.contains = () => false;
      t.after(() => h.ctrl.destroy());
      const view = h.doc.body.appendChild(h.doc.createElement('article'));
      view.id = 'owned'; view.dataset.projectionId = 'A'; view.contains = () => false;
      const gate = Promise.withResolvers();
      view._beforeClose = () => gate.promise;
      h.state.boards.projections.A.members = [{ viewId: view.id }];
      h.setActiveEntity(view);
      const body = (id, x) => ({ agenda: { ...h.agendas[id].agenda, region: { x, y: 150, width: 360, height: 260 } } });
      const first = h.applyBoardBodyLocally('A', body('A', -820));
      if (intervention === 'between') { h.key('='); h.key('0'); h.flush(); }
      const boardId = otherBoard ? 'B' : 'A';
      Object.assign(h.boardHistory, { boardId, record: { revision: 1, body: body(boardId, 2320) } });
      const second = h.revertBoardVersion(1);
      gate.resolve(true);
      assert.equal(await first, true);
      assert.equal(h.state.pan.x, intervention === 'between' ? 0 : 844);
      if (intervention === 'later') { h.key('='); h.key('0'); h.flush(); }
      if (intervention === 'selection') { h.setActiveEntity(h.card); h.setActiveEntity(null); }
      if (intervention === 'target') h.state.setCanvasPanTarget({ x: 82, y: -15 });
      if (intervention === 'follow') { h.follow(); h.flush(4); }
      const requested = h.currentCameraTarget();
      h.recovery.resolve({ reverted: true, revision: 3 });
      assert.equal(await second, true);
      h.flush();
      assert.equal(h.state.agenda.activeAgendaId, boardId);
      if (intervention === 'none' || intervention === 'between') assert.deepEqual(h.state.pan, { x: -1264, y: 0 });
      else if (intervention === 'follow') {
        assert.ok(h.ctrl.isFollowing());
        assert.equal(h.state.zoom, 0.95);
      } else assert.deepEqual({ pan: h.state.pan, zoom: h.state.zoom }, requested);
      assert.equal(h.frames.size, 0);
    }
  });
}

test('AgentCameraFollow: history arriving after projection removal shares the pending reopen', async t => {
  for (const after of [false, true]) {
    const h = await followSurface({ storedRegion: true });
    t.after(() => h.ctrl.destroy());
    const view = h.doc.body.appendChild(h.doc.createElement('article'));
    view.id = 'member'; view.dataset.projectionId = 'A'; view.contains = () => false;
    h.state.boards.projections.A.members = [{ viewId: view.id }];
    h.setActiveEntity(view);
    const gate = Promise.withResolvers();
    view._beforeClose = () => gate.promise;
    const body = x => ({ agenda: { ...h.agendas.A.agenda, region: { x, y: 150, width: 360, height: 260 } } });
    const first = h.applyBoardBodyLocally('A', body(220));
    h.key('='); h.key('0'); h.flush();
    Object.assign(h.boardHistory, { boardId: 'A', record: { revision: 1, body: body(2320) } });
    const next = h.revertBoardVersion(1);
    if (after) { h.key('='); h.key('0'); h.flush(); }
    const reply = gate.promise.then(() => {
      assert.equal(Object.keys(h.state.boards.projections).length, 1);
      h.recovery.resolve({ reverted: true, revision: 2 });
    });
    gate.resolve(true);
    await reply;
    assert.deepEqual(await Promise.all([first, next]), [true, true]);
    h.flush();
    assert.equal(h.state.pan.x, after ? 0 : -1264);
    assert.equal(h.frames.size, 0);
  }
});

function pendingBoardMember(h, id, hook = '_beforeClose') {
  const member = h.doc.body.appendChild(h.doc.createElement('article'));
  member.id = 'member-' + id;
  member.dataset.projectionId = id;
  member.contains = () => false;
  const gate = Promise.withResolvers();
  member[hook] = () => gate.promise;
  h.state.boards.projections[id].members = [{ viewId: member.id }];
  return gate;
}

function restoreRegion(h, id, x) {
  return { agenda: { ...h.agendas[id].agenda, region: { x, y: 150, width: 360, height: 260 } } };
}

function activeBoardAndRoom(h) {
  const { boards, agenda, codex } = h.state;
  return [boards.projections[boards.activeProjectionId]?.boardId, agenda.activeAgendaId, codex.activeThreadId];
}

for (const action of ['none', 'zoom', 'entity', 'followStop', 'veto']) {
  test('AgentCameraFollow: older restore respects a later successful activation after ' + action, async t => {
    const h = await followSurface({ storedRegion: true });
    t.after(() => h.ctrl.destroy());
    h.card.contains = () => false;
    h.state.codex.boardDrawUi = true;
    const a = pendingBoardMember(h, 'A');
    const b = pendingBoardMember(h, 'B', '_closeOwnedRuntime');
    const first = h.applyBoardBodyLocally('A', restoreRegion(h, 'A', 2320));
    if (action === 'zoom' || action === 'veto') { h.key('='); h.key('0'); h.flush(); }
    if (action === 'entity') { h.setActiveEntity(h.card); h.setActiveEntity(null); }
    if (action === 'followStop') { h.follow(); h.ctrl.stopFollowing('manual'); }
    const second = h.applyBoardBodyLocally('B', restoreRegion(h, 'B', -820));
    b.resolve(action !== 'veto');
    assert.equal(await second, action !== 'veto');
    const revision = h.state.boardSelectionRevision;
    const room = h.state.codex.activityRoomGeneration;
    a.resolve(true);
    assert.ok(await first);
    h.flush();
    const winner = action === 'veto' || action === 'none' ? 'A' : 'B';
    assert.deepEqual(activeBoardAndRoom(h), [winner, winner, 'room-' + winner]);
    assert.deepEqual(Object.values(h.state.boards.projections).map(p => p.boardId).sort(), ['A', 'B']);
    assert.equal(h.state.pan.x, action === 'veto' ? 0 : winner === 'A' ? -1264 : 844);
    if (winner === 'B') {
      assert.equal(h.state.boardSelectionRevision, revision);
      assert.equal(h.state.codex.activityRoomGeneration, room);
    }
    assert.equal(h.frames.size, 0);
  });
}

test('AgentCameraFollow: background history reopens a child without selecting child or parent', async t => {
  const h = await followSurface();
  t.after(() => h.ctrl.destroy());
  h.state.codex.boardDrawUi = true;
  h.agendas.C = { agenda: { id: 'C', title: 'C', parentBoardId: 'A', agents: [{ profileId: 'lead-C' }] } };
  Object.assign(h.boardHistory, { boardId: 'A', record: { revision: 1, body: restoreRegion(h, 'A', 2320) } });
  const pending = h.revertBoardVersion(1);
  h.key('='); h.key('0'); h.flush();
  assert.ok(await h.applyBoardBodyLocally('B', restoreRegion(h, 'B', -820)));
  const camera = h.currentCameraTarget();
  const revision = h.state.boardSelectionRevision;
  const room = h.state.codex.activityRoomGeneration;
  h.recovery.resolve({ reverted: true, revision: 3 });
  assert.ok(await pending);
  assert.deepEqual(activeBoardAndRoom(h), ['B', 'B', 'room-B']);
  assert.deepEqual(Object.values(h.state.boards.projections).map(p => p.boardId).sort(), ['A', 'B', 'C']);
  assert.equal(h.state.boardSelectionRevision, revision);
  assert.equal(h.state.codex.activityRoomGeneration, room);
  assert.deepEqual(h.currentCameraTarget(), camera);
});

test('AgentCameraFollow: activity panel generation alone is not a room selection', async t => {
  const h = await followSurface({ storedRegion: true });
  t.after(() => h.ctrl.destroy());
  Object.assign(h.boardHistory, { boardId: 'B', record: { revision: 1, body: restoreRegion(h, 'B', 2320) } });
  const pending = h.revertBoardVersion(1);
  h.state.codex.activityRoomGeneration = (h.state.codex.activityRoomGeneration || 0) + 1;
  h.state.codex.activityThreadId = 'room-A';
  h.state.codexBridge.selectThread('room-A');
  h.state.codexBridge.selectThread('missing');
  h.recovery.resolve({ reverted: true, revision: 3 });
  assert.ok(await pending);
  assert.deepEqual(activeBoardAndRoom(h), ['B', 'B', 'room-B']);
  assert.equal(h.state.pan.x, -1264);
});

for (const action of ['board', 'room', 'roomRound', 'sameBoardRoom', 'boardRoomFollow']) {
  test('AgentCameraFollow: pending history keeps the chosen board and room: ' + action, async t => {
    const h = await followSurface({ storedRegion: true });
    t.after(() => h.ctrl.destroy());
    const id = action === 'roomRound' || action === 'boardRoomFollow' ? 'B' : 'A';
    if (action === 'boardRoomFollow') h.activate('B');
    Object.assign(h.boardHistory, { boardId: id, record: { revision: 1, body: restoreRegion(h, id, 2320) } });
    const pending = h.revertBoardVersion(1);
    if (action === 'board') h.row('B', 'Enter');
    if (action === 'room' || action === 'roomRound') h.state.codexBridge.selectThread('room-B');
    if (action === 'roomRound') h.state.codexBridge.selectThread('room-A');
    if (action === 'sameBoardRoom') { h.activate('B'); h.activate('A'); h.state.codexBridge.selectThread('room-B'); }
    if (action === 'boardRoomFollow') { h.activate('A'); h.follow(); h.flush(4); }
    const picked = activeBoardAndRoom(h);
    const room = h.state.codex.activityRoomGeneration;
    const requested = h.currentCameraTarget();
    h.recovery.resolve({ reverted: true, revision: 3 });
    assert.ok(await pending);
    assert.deepEqual(activeBoardAndRoom(h), picked);
    assert.equal(h.state.codex.activityRoomGeneration, room);
    assert.deepEqual(h.currentCameraTarget(), requested);
    assert.ok(Object.values(h.state.boards.projections).some(p => p.boardId === id && p.id !== id));
    h.flush();
    assert.equal(h.ctrl.isFollowing(), action === 'boardRoomFollow');
    assert.equal(h.frames.size, 0);
  });
}

// Keep the real preference serialization and metadata sync. Only the backing
// preference is in memory; the old fixture's no-op writes hide stale IDs.
async function boardRestoreWithPrefs(h, activeAgendaId) {
  const source = SURFACE_SOURCE;
  const part = (first, last) => {
    const start = source.indexOf(first), end = source.indexOf(last, start + 1);
    assert.ok(start >= 0 && end > start, first);
    return source.slice(start, end);
  };
  let raw = JSON.stringify({ version: 2, activeAgendaId, agendas: h.agendas, meta: {} });
  const prefs = { getStringPref: () => raw, setStringPref: (_, value) => { raw = value; } };
  const noop = () => {};
  for (const p of Object.values(h.state.boards.projections)) p.title = p.boardId;
  const env = { state: h.state, document: h.doc, servicesRef: () => ({ prefs }), AGENDA_STORAGE_PREF: 'memory',
    SurfaceState: await import('../overlay/resources/EGDeskSurfaceState.sys.mjs'),
    BoardLifecycle: await import('../overlay/resources/EGDeskBoardLifecycle.sys.mjs'),
    BoardAgents: await import('../overlay/resources/EGDeskBoardAgents.sys.mjs'),
    RecoveryState: await import('../overlay/resources/EGDeskRecoveryState.sys.mjs'),
    BoardDraw: await import('../overlay/resources/EGDeskBoardDraw.sys.mjs'),
    getActiveCodexThread: codex => codex.threads.find(t => t.id === codex.activeThreadId),
    boardNotice: noop, invalidateReviewContext: noop, syncViewportAgendaRail: noop, scheduleBoardRailSync: noop,
    isCardFullscreen: () => false, unregisterSourceRefCard: noop, setActiveEntity: h.setActiveEntity,
    closeAgendaCloseGuard: noop, closeAgendaSwitcher: noop, syncAllDeskWindowBoardMetadata: noop,
    safeViewportWorldRect: h.safeViewportRect, safeViewportRect: h.safeViewportRect, restoreBoardGroups: noop,
    syncRestoredMemoReferences: noop, persistentEntityGeometry: r => r, refreshBoardRegion: p => p.source.agenda.region,
    scheduleDeskSessionSave: noop, cardSeq: 0 };
  return new Function(...Object.keys(env), `
    ${part('  function readAgendaStore(', '  function clearAgendaStore(')}
    ${part('  function currentViewportAgendaLabel(', '  // The top bar names')}
    ${part('  function cloneJson(', '  function renameAgenda(')}
    ${part('  function safeLocalBoardSnapshot(', '  function serializeAgendaSnapshot(')}
    ${part('  const recentBoardProjectionIds =', '  // ── Round i (L65)')}
    ${part('  function switchAgenda(', '  function canSaveLocalBoardView(')}
    ${part('  function openBoardSnapshot(', '  function retargetRestoredEntityId(')}
    ${part('  async function applyBoardBodyLocally(', '  function boardConflictView(')}
    ${part('  const boardCloseRequests =', '  // What closes with this Board')}
    return { applyBoardBodyLocally, captureBoardReveal, coerceAgendaStore };
  `)(...Object.values(env));
}

for (const action of ['newer', 'beforeWrite', 'beforeClose', 'other', 'veto']) {
  test('AgentCameraFollow: preference sync cannot displace the live Board: ' + action, async t => {
    const h = await followSurface({ storedRegion: true });
    t.after(() => h.ctrl.destroy());
    const local = await boardRestoreWithPrefs(h, 'A');
    const id = action === 'newer' || action === 'other' ? 'A' : 'B';
    const gate = pendingBoardMember(h, id);
    const reveal = local.captureBoardReveal();
    if (action === 'beforeWrite' || action === 'veto') h.activate('B');
    const pending = local.applyBoardBodyLocally(id, restoreRegion(h, id, 2320), { reveal });
    if (action === 'newer') {
      h.key('='); h.key('0'); h.flush();
      assert.ok(await local.applyBoardBodyLocally('B', restoreRegion(h, 'B', -820)));
      assert.equal(h.state.pan.x, 844);
    } else if (action === 'beforeClose' || action === 'other') h.activate('B');
    const picked = [h.state.boardSelectionRevision, h.state.boardRoomSelectionRevision, h.currentCameraTarget()];
    assert.deepEqual(activeBoardAndRoom(h), ['B', 'B', 'room-B']);
    gate.resolve(action !== 'veto');
    assert.equal(await pending, action !== 'veto');
    h.flush();
    assert.deepEqual(activeBoardAndRoom(h), ['B', 'B', 'room-B']);
    assert.equal(h.state.agenda.activeTitle, 'B');
    assert.deepEqual([h.state.boardSelectionRevision, h.state.boardRoomSelectionRevision, h.currentCameraTarget()], picked);
    const stored = local.coerceAgendaStore();
    assert.equal(stored.activeAgendaId, 'A');
    assert.equal(stored.meta[id].title, id);
    assert.equal(stored.agendas[id].agenda.region.x, 2320);
    assert.equal(h.frames.size, 0);
  });
}

test('AgentCameraFollow: simultaneous closes retain each stored title and the selected room', async t => {
  const h = await followSurface({ storedRegion: true });
  t.after(() => h.ctrl.destroy());
  const local = await boardRestoreWithPrefs(h, 'B');
  const a = pendingBoardMember(h, 'A'), b = pendingBoardMember(h, 'B');
  const first = local.applyBoardBodyLocally('A', restoreRegion(h, 'A', 2320));
  const second = local.applyBoardBodyLocally('B', restoreRegion(h, 'B', -820));
  h.state.codexBridge.selectThread('room-B');
  const revision = h.state.boardSelectionRevision;
  a.resolve(true); b.resolve(true);
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  const { meta } = local.coerceAgendaStore();
  assert.deepEqual([meta.A.title, meta.B.title], ['A', 'B']);
  assert.deepEqual(activeBoardAndRoom(h), ['A', 'A', 'room-B']);
  assert.equal(h.state.boardSelectionRevision, revision);
  assert.equal(h.state.pan.x, 0);
});

test('AgentCameraFollow: background board write after closing last active Board does not revive closed or startup Board title', async t => {
  const h = await followSurface({ storedRegion: true });
  t.after(() => h.ctrl.destroy());
  const local = await boardRestoreWithPrefs(h, 'A');
  // Close active selection so no Board projection is currently active (user is on plain Desk '책상').
  h.state.boards.activeProjectionId = null;
  h.state.agenda.activeAgendaId = 'B';
  h.state.agenda.activeTitle = '책상';
  const gate = pendingBoardMember(h, 'A');
  const pending = local.applyBoardBodyLocally('A', restoreRegion(h, 'A', 2320));
  assert.equal(h.state.boards.activeProjectionId, null);
  assert.equal(h.state.agenda.activeAgendaId, 'B');
  assert.equal(h.state.agenda.activeTitle, '책상');
  gate.resolve(false);
  assert.equal(await pending, false);
  assert.equal(h.state.boards.activeProjectionId, null);
  assert.equal(h.state.agenda.activeAgendaId, 'B');
  assert.equal(h.state.agenda.activeTitle, '책상');
});
