// W10 (EGDESK_CANVAS_ANSWER_BRIEFING, default off): unit tests, state transitions,
// surface runtime integration, static rules compliance, and git-show off-path byte-identity proof
// comparing BASE_COMMIT (8d11e2abc97cd5d9a1a09df0292b4f94946ca981) vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '8d11e2abc97cd5d9a1a09df0292b4f94946ca981';
const CANDIDATE_COMMIT = 'e154a1d81c255487d3ff26bf2138d1f0afa7a87d';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execGitSyncCached(args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    };
  } catch (err) {
    if (err?.code === 'EGUARD') return { ok: false, guarded: true, reason: 'git blocked by gate-d guard.mjs (EGUARD)' };
    return { ok: false, guarded: false, reason: String(err?.message || err).split('\n')[0] };
  }
}

function gitShow(commit, relFromApp) {
  const relFromRepo = path.posix.join('apps/firefox-ui-demo', relFromApp);
  const res = safeGit(['show', `${commit}:${relFromRepo}`]);
  if (!res.ok) return res;
  return { ok: true, out: res.out.replace(/\r\n/g, '\n') };
}

const SAMPLE_CARDS = Object.freeze([
  { id: 'card-browser-1', kind: 'browser', title: '매출 대시보드', sourceId: 'src-dash', geometry: { x: 100, y: 120, width: 640, height: 420 } },
  { id: 'card-file-2', kind: 'file', title: 'q4-summary.md', artifactId: 'art-q4', path: '/work/q4-summary.md', geometry: { x: 900, y: 140, width: 520, height: 460 } },
  { id: 'card-memo-3', kind: 'memo', title: '체크 메모', sourceId: 'src-memo', geometry: { x: 480, y: 680, width: 320, height: 240 } },
]);

const SAMPLE_SAFE = Object.freeze({ left: 120, top: 64, right: 1256, bottom: 700, width: 1136, height: 636 });
const ORIGIN_CAMERA = Object.freeze({ pan: { x: -40, y: -20 }, zoom: 0.72 });

function snapshotGeomMap(cards) {
  return new Map(cards.map(c => [c.id, { ...c.geometry }]));
}

// =========================================================================
// A. Pure module unit & state-transition tests (EGDeskBriefingFlow.sys.mjs)
// =========================================================================

test('W10 capability gate and root class guard never mutate an untouched root when off', () => {
  assert.equal(BriefingFlow.canvasAnswerBriefingEnabled(null), false);
  assert.equal(BriefingFlow.canvasAnswerBriefingEnabled({}), false);
  assert.equal(BriefingFlow.canvasAnswerBriefingEnabled({ capabilities: {} }), false);
  assert.equal(BriefingFlow.canvasAnswerBriefingEnabled({ capabilities: { canvasAnswerBriefing: false } }), false);
  assert.equal(BriefingFlow.canvasAnswerBriefingEnabled({ capabilities: { canvasAnswerBriefing: 'on' } }), false);
  assert.equal(BriefingFlow.canvasAnswerBriefingEnabled({ capabilities: { canvasAnswerBriefing: true } }), true);

  let adds = 0, removes = 0;
  const set = new Set();
  const root = {
    classList: {
      contains: c => set.has(c),
      add: c => { adds++; set.add(c); },
      remove: c => { removes++; set.delete(c); },
    },
  };
  assert.equal(BriefingFlow.applyCanvasAnswerBriefingClass(root, false), false);
  assert.equal(adds, 0);
  assert.equal(removes, 0);
  assert.equal(BriefingFlow.applyCanvasAnswerBriefingClass(root, true), true);
  assert.equal(adds, 1);
  assert.ok(set.has(BriefingFlow.CANVAS_ANSWER_BRIEFING_ROOT_CLASS));
  assert.equal(BriefingFlow.applyCanvasAnswerBriefingClass(root, false), false);
  assert.equal(removes, 1);
  assert.equal(set.has(BriefingFlow.CANVAS_ANSWER_BRIEFING_ROOT_CLASS), false);
});

test('W10 CANVAS_ANSWER_BRIEFING_COPY centralizes Korean copy with zero em-dash', () => {
  assert.ok(Object.isFrozen(BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY));
  assert.equal(BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY.askAction, '이 부분 물어보기');
  assert.ok(BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY.jumpBackLabel.length > 0);
  for (const val of Object.values(BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY)) {
    if (typeof val === 'string') assert.doesNotMatch(val, /\u2014/);
  }
});

test('W10 extractBriefingSteps normalizes multi-card explicit briefings, evidenceCards, and multi-card references', () => {
  // 1. Explicit briefing.steps
  const explicitMsg = {
    id: 'm1', answerId: 'a1', conversationId: 'c1', runId: 'r1', role: 'assistant', status: 'completed',
    briefing: {
      id: 'b1',
      steps: [
        { id: 's1', target: { sourceId: 'src-dash' }, label: '매출 급등 구간', text: '11월 2주차 전환율이 18% 상승했습니다.', annotationType: 'box' },
        { id: 's2', targets: [{ artifactId: 'art-q4' }], text: '요약 문서 2절과 수치가 일치합니다.', annotationType: 'arrow' },
        { id: 's3', target: { cardId: 'card-memo-3', rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 } }, label: '후속 체크', annotationType: 'label' },
      ],
    },
  };
  const ex1 = BriefingFlow.extractBriefingSteps({ message: explicitMsg, cards: SAMPLE_CARDS });
  assert.ok(ex1);
  assert.equal(ex1.multiCard, true);
  assert.equal(ex1.steps.length, 3);
  assert.equal(ex1.steps[0].targetCardId, 'card-browser-1');
  assert.equal(ex1.steps[0].annotationType, 'box');
  assert.equal(ex1.steps[1].targetCardId, 'card-file-2');
  assert.equal(ex1.steps[1].annotationType, 'arrow');
  assert.equal(ex1.steps[1].direction, 'left');
  assert.equal(ex1.steps[2].targetCardId, 'card-memo-3');
  assert.deepEqual(ex1.steps[2].localRect, { x: 0.1, y: 0.2, w: 0.5, h: 0.4 });

  // 2. Fallback multi-card inputReferences + artifacts
  const refMsg = {
    id: 'm2', answerId: 'a2', role: 'assistant', status: 'completed',
    inputReferences: [{ sourceId: 'src-dash', label: '대시보드 원천' }],
    artifacts: [{ id: 'art-q4', label: '4분기 요약' }],
  };
  const ex2 = BriefingFlow.extractBriefingSteps({ message: refMsg, cards: SAMPLE_CARDS });
  assert.ok(ex2);
  assert.equal(ex2.multiCard, true);
  assert.equal(ex2.steps.length, 2);
  assert.equal(ex2.steps[0].targetCardId, 'card-browser-1');
  assert.equal(ex2.steps[1].targetCardId, 'card-file-2');
  assert.equal(ex2.steps[1].annotationType, 'arrow');

  // 3. Single-card plain reference does not spuriously create briefing chips
  const singleRef = {
    id: 'm3', answerId: 'a3', role: 'assistant', status: 'completed',
    inputReferences: [{ sourceId: 'src-dash' }],
  };
  assert.equal(BriefingFlow.extractBriefingSteps({ message: singleRef, cards: SAMPLE_CARDS }), null);

  // 4. User / streaming / failed messages yield null
  assert.equal(BriefingFlow.extractBriefingSteps({ message: { ...explicitMsg, role: 'user' }, cards: SAMPLE_CARDS }), null);
  assert.equal(BriefingFlow.extractBriefingSteps({ message: { ...explicitMsg, status: 'streaming' }, cards: SAMPLE_CARDS }), null);
  assert.equal(BriefingFlow.extractBriefingSteps({ message: { ...explicitMsg, status: 'failed' }, cards: SAMPLE_CARDS }), null);
});

test('W10 camera target, glide duration (200-400ms / 0ms reduced-motion), and monotonic zero-overshoot interpolation', () => {
  const beforeGeo = { ...SAMPLE_CARDS[0].geometry };
  const targetCam = BriefingFlow.computeStepCameraTarget({
    cardGeometry: SAMPLE_CARDS[0].geometry,
    safeRect: SAMPLE_SAFE,
    currentCamera: ORIGIN_CAMERA,
  });
  assert.deepEqual(SAMPLE_CARDS[0].geometry, beforeGeo, 'cardGeometry is never mutated');
  assert.ok(targetCam.zoom >= 0.25 && targetCam.zoom <= 1.05);

  const dur = BriefingFlow.computeGlideDurationMs({ fromCamera: ORIGIN_CAMERA, toCamera: targetCam, reducedMotion: false });
  assert.ok(dur >= BriefingFlow.BRIEFING_GLIDE_MIN_MS && dur <= BriefingFlow.BRIEFING_GLIDE_MAX_MS, `glide duration ${dur}ms in 200-400ms`);
  assert.equal(BriefingFlow.computeGlideDurationMs({ fromCamera: ORIGIN_CAMERA, toCamera: targetCam, reducedMotion: true }), 0);
  assert.equal(BriefingFlow.computeGlideDurationMs({ fromCamera: ORIGIN_CAMERA, toCamera: ORIGIN_CAMERA, reducedMotion: false }), 0);

  // Monotonicity and zero overshoot on interpolation
  let prevX = ORIGIN_CAMERA.pan.x;
  const dirX = Math.sign(targetCam.pan.x - ORIGIN_CAMERA.pan.x);
  for (let i = 1; i <= 20; i++) {
    const cam = BriefingFlow.interpolateBriefingCamera(ORIGIN_CAMERA, targetCam, i / 20);
    if (dirX > 0) {
      assert.ok(cam.pan.x >= prevX - 1e-9 && cam.pan.x <= targetCam.pan.x + 1e-9);
    } else if (dirX < 0) {
      assert.ok(cam.pan.x <= prevX + 1e-9 && cam.pan.x >= targetCam.pan.x - 1e-9);
    }
    prevX = cam.pan.x;
  }
  assert.deepEqual(BriefingFlow.interpolateBriefingCamera(ORIGIN_CAMERA, targetCam, 0), ORIGIN_CAMERA);
  assert.deepEqual(BriefingFlow.interpolateBriefingCamera(ORIGIN_CAMERA, targetCam, 1), targetCam);
});

test('W10 flow state machine: multi-step glide, wheel/pointer/Esc immediate interrupt, JUMPBACK restore, 0px card drift, 0 leaked annotations', () => {
  const beforeMap = snapshotGeomMap(SAMPLE_CARDS);
  const extracted = BriefingFlow.extractBriefingSteps({
    message: {
      id: 'm10', answerId: 'a10', conversationId: 'c10', role: 'assistant', status: 'completed',
      briefing: {
        id: 'b10',
        steps: [
          { id: 's1', target: { cardId: 'card-browser-1' }, label: '매출 화면', text: '전환율 상승' },
          { id: 's2', target: { cardId: 'card-file-2' }, label: '요약 문서', text: '2절 수치 근거' },
          { id: 's3', target: { cardId: 'card-memo-3' }, label: '확인 메모', text: '체크리스트 항목' },
        ],
      },
    },
    cards: SAMPLE_CARDS,
  });

  // Start step 0
  const started = BriefingFlow.startBriefingFlow({
    answerId: extracted.answerId,
    threadId: 't10',
    steps: extracted.steps,
    stepIndex: 0,
    originCamera: ORIGIN_CAMERA,
    currentCamera: ORIGIN_CAMERA,
    cardGeometries: beforeMap,
    safeRect: SAMPLE_SAFE,
    reducedMotion: false,
    now: 1000,
  });
  assert.equal(started.state.status, 'gliding');
  assert.equal(started.state.activeIndex, 0);
  assert.deepEqual(started.state.originCamera, ORIGIN_CAMERA);
  assert.ok(started.state.annotations.some(a => a.kind === 'box' && a.targetCardId === 'card-browser-1'));
  assert.ok(started.state.annotations.some(a => a.kind === 'label' && a.targetCardId === 'card-browser-1'));

  // Mid-glide tick and completion
  const mid = BriefingFlow.tickBriefingGlide(started.state, 1000 + Math.round(started.durationMs / 2));
  assert.equal(mid.done, false);
  assert.equal(mid.state.status, 'gliding');
  const settled = BriefingFlow.tickBriefingGlide(mid.state, 1000 + started.durationMs + 10);
  assert.equal(settled.done, true);
  assert.equal(settled.state.status, 'active');
  assert.equal(settled.state.glide, null);

  // Move to step 1: preserves originCamera, replaces annotations cleanly (no step 0 leftover), includes directional arrow
  const step1 = BriefingFlow.selectBriefingFlowStep(settled.state, 1, {
    currentCamera: settled.camera,
    cardGeometries: beforeMap,
    safeRect: SAMPLE_SAFE,
    reducedMotion: false,
    now: 2000,
  });
  assert.equal(step1.state.activeIndex, 1);
  assert.deepEqual(step1.state.originCamera, ORIGIN_CAMERA, 'originCamera stays locked to departure camera');
  assert.ok(step1.state.annotations.every(a => a.targetCardId === 'card-file-2'), 'zero leftover annotations from step 0');
  assert.ok(step1.state.annotations.some(a => a.kind === 'arrow'), 'directional arrow connects previous card to next card');

  // Immediate interruption on wheel mid-glide: glide stops, annotations cleared to 0, originCamera kept for JUMPBACK
  const interrupted = BriefingFlow.interruptBriefingFlow(step1.state, { reason: 'wheel' });
  assert.equal(interrupted.interrupted, true);
  assert.equal(interrupted.state.status, 'interrupted');
  assert.equal(interrupted.state.glide, null);
  assert.equal(interrupted.state.annotations.length, 0, 'zero leftover annotations after wheel interrupt');
  assert.equal(interrupted.state.canJumpBack, true);
  assert.deepEqual(interrupted.state.originCamera, ORIGIN_CAMERA);

  // JUMPBACK restores exact departure camera and returns to idle with 0 annotations
  const jumped = BriefingFlow.jumpBackBriefingFlow(interrupted.state);
  assert.deepEqual(jumped.restoreCamera, ORIGIN_CAMERA);
  assert.equal(jumped.state.status, 'idle');
  assert.equal(jumped.state.annotations.length, 0);
  assert.equal(jumped.state.originCamera, null);

  // Escape interrupt clears annotations and closes cleanly
  const restarted = BriefingFlow.startBriefingFlow({
    answerId: extracted.answerId,
    threadId: 't10',
    steps: extracted.steps,
    stepIndex: 2,
    originCamera: ORIGIN_CAMERA,
    currentCamera: ORIGIN_CAMERA,
    cardGeometries: beforeMap,
    safeRect: SAMPLE_SAFE,
    reducedMotion: true,
    now: 3000,
  });
  assert.equal(restarted.state.status, 'active', 'reduced-motion skips glide and becomes active immediately');
  assert.equal(restarted.durationMs, 0);
  assert.ok(restarted.state.annotations.every(a => a.staticHighlight === true), 'reduced-motion marks every annotation staticHighlight');

  const esc = BriefingFlow.interruptBriefingFlow(restarted.state, { reason: 'escape' });
  assert.equal(esc.state.status, 'idle');
  assert.equal(esc.state.annotations.length, 0);

  // Desk Principles 1 & 4: card coordinates and sizes moved 0px
  const afterMap = snapshotGeomMap(SAMPLE_CARDS);
  assert.deepEqual(BriefingFlow.diffCardGeometries(beforeMap, afterMap), []);
});

test('W10 buildFollowUpAskDraft formats concise Korean citation and merges cleanly with existing draft', () => {
  const step = { id: 's2', stepNumber: 2, targetCardId: 'card-file-2', cardTitle: 'q4-summary.md', label: '요약 문서', note: '2절 수치 근거' };
  const fresh = BriefingFlow.buildFollowUpAskDraft({ step, existingDraft: '' });
  assert.equal(fresh.text, '[브리핑 2단계 · q4-summary.md] "2절 수치 근거" 부분에 대해: ');
  assert.equal(fresh.mergedDraft, fresh.text);
  assert.equal(fresh.quoteContext.targetCardId, 'card-file-2');

  const appended = BriefingFlow.buildFollowUpAskDraft({ step, existingDraft: '먼저 요약해줘' });
  assert.equal(appended.mergedDraft, `먼저 요약해줘\n${fresh.text}`);
});

// =========================================================================
// B. Surface runtime integration tests (compiled from real eg-desk-surface.uc.js)
// =========================================================================

function createFakeDomElement(tag, attrs = {}, children = []) {
  const node = {
    tagName: String(tag).toUpperCase(),
    id: attrs.id || '',
    isConnected: true,
    hidden: false,
    disabled: false,
    value: '',
    textContent: '',
    children: [],
    parentNode: null,
    style: {},
    dataset: {},
    _attrs: new Map(),
    _classes: new Set(),
    _listeners: new Map(),
    focused: false,
    selection: null,
  };
  node.classList = {
    add: (...cs) => cs.forEach(c => { if (c) node._classes.add(c); }),
    remove: (...cs) => cs.forEach(c => node._classes.delete(c)),
    contains: c => node._classes.has(c),
  };
  node.setAttribute = (k, v) => {
    const s = String(v);
    node._attrs.set(k, s);
    if (k === 'id') node.id = s;
    if (k === 'class') { node._classes.clear(); s.split(/\s+/).filter(Boolean).forEach(c => node._classes.add(c)); }
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      node.dataset[camel] = s;
    }
    if (k === 'hidden') node.hidden = true;
  };
  node.getAttribute = k => (node._attrs.has(k) ? node._attrs.get(k) : null);
  node.hasAttribute = k => node._attrs.has(k);
  node.removeAttribute = k => { node._attrs.delete(k); if (k === 'hidden') node.hidden = false; };
  node.appendChild = child => {
    if (child == null) return child;
    if (typeof child === 'string') { node.textContent += child; return child; }
    child.parentNode = node;
    node.children.push(child);
    return child;
  };
  node.insertBefore = (child, ref) => {
    if (!child) return child;
    child.parentNode = node;
    const idx = ref ? node.children.indexOf(ref) : -1;
    if (idx >= 0) node.children.splice(idx, 0, child);
    else node.children.push(child);
    return child;
  };
  node.remove = () => {
    if (node.parentNode) {
      node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode = null;
    }
    node.isConnected = false;
  };
  node.closest = sel => {
    let cur = node;
    while (cur) {
      if (matchesSimpleSelector(cur, sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  };
  node.querySelectorAll = sel => {
    const out = [];
    const directOnly = sel.startsWith(':scope > ');
    const cleanSel = directOnly ? sel.slice(':scope > '.length) : sel;
    const walk = (parent, direct) => {
      for (const ch of parent.children) {
        if (matchesSimpleSelector(ch, cleanSel)) out.push(ch);
        if (!direct) walk(ch, false);
      }
    };
    walk(node, directOnly);
    return out;
  };
  node.querySelector = sel => node.querySelectorAll(sel)[0] || null;
  node.focus = () => { node.focused = true; };
  node.setSelectionRange = (a, b) => { node.selection = [a, b]; };

  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null) continue;
    if (k === 'data' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv == null) continue;
        node.dataset[dk] = String(dv);
        const attrName = 'data-' + dk.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
        node._attrs.set(attrName, String(dv));
      }
    } else if (k === 'onclick' && typeof v === 'function') {
      node.onclick = v;
    } else if (k === 'hidden') {
      node.hidden = Boolean(v);
    } else {
      node.setAttribute(k, v);
    }
  }
  for (const ch of children.flat()) {
    if (ch != null && ch !== false) node.appendChild(ch);
  }
  return node;
}

function matchesSimpleSelector(node, selector) {
  if (!node || typeof selector !== 'string') return false;
  for (const part of selector.split(',').map(s => s.trim()).filter(Boolean)) {
    if (part.startsWith('#') && node.id === part.slice(1)) return true;
    if (part.startsWith('.') && node.classList?.contains(part.slice(1))) return true;
    const attrM = /^\[([^=\]]+)="([^"]*)"\]$/.exec(part);
    if (attrM && node.getAttribute?.(attrM[1]) === attrM[2]) return true;
  }
  return false;
}

function compileCanvasBriefingHarness(jsSource, { initialLookOn = true, reducedMotion = false } = {}) {
  const b1 = jsSource.indexOf('  function bridgeDesignVirtualField(bridgeState) {');
  const e1 = jsSource.indexOf('\n  }', b1);
  assert.ok(b1 > 0 && e1 > b1, 'bridgeDesignVirtualField found');
  const designVirtualBlock = jsSource.slice(b1, e1 + 4);

  const b2 = jsSource.indexOf('  // EGD-DESIGN-V9-CANVASBRIEFING-JS-BEGIN');
  const e2 = jsSource.indexOf('  // EGD-DESIGN-V9-CANVASBRIEFING-JS-END');
  assert.ok(b2 > 0 && e2 > b2, 'V9 CANVASBRIEFING JS block found');
  const briefingBlock = jsSource.slice(b2, e2);

  let lookOn = initialLookOn;
  let reduced = reducedMotion;
  let now = 1000;
  let nextRaf = 1;
  const rafs = new Map();
  const winListeners = new Map();
  const moObservers = [];
  const drafts = [];
  const returnViewCalls = [];
  const cameraMoves = [];

  const rootEl = createFakeDomElement('html');
  const canvasLayer = createFakeDomElement('div', { id: 'egd-canvas-layer' });
  const chatRoot = createFakeDomElement('div', { id: 'egd-chat-root' });
  const composerInput = createFakeDomElement('textarea', { class: 'egd-codex-input', data: { threadId: 't1' } });
  chatRoot.appendChild(composerInput);
  rootEl.appendChild(canvasLayer);
  rootEl.appendChild(chatRoot);

  const cards = SAMPLE_CARDS.map(c => {
    const cardEl = createFakeDomElement('div', {
      id: c.id,
      class: `egd-canvas-card egd-${c.kind}-card`,
      data: { title: c.title, sourceId: c.sourceId || '', artifactId: c.artifactId || '', filePath: c.path || '' },
    });
    cardEl._geometry = { ...c.geometry };
    cardEl.style.left = `${c.geometry.x}px`;
    cardEl.style.top = `${c.geometry.y}px`;
    cardEl.style.width = `${c.geometry.width}px`;
    cardEl.style.height = `${c.geometry.height}px`;
    canvasLayer.appendChild(cardEl);
    return cardEl;
  });

  const doc = {
    documentElement: rootEl,
    getElementById: id => {
      if (id === 'egd-canvas-layer') return canvasLayer;
      const walk = n => {
        if (n.id === id) return n;
        for (const ch of n.children || []) {
          const hit = walk(ch);
          if (hit) return hit;
        }
        return null;
      };
      return walk(rootEl);
    },
    querySelectorAll: sel => rootEl.querySelectorAll(sel),
    createElementNS: (_ns, tag) => createFakeDomElement(tag),
  };

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.active = false; moObservers.push(this); }
    observe() { this.active = true; }
    disconnect() { this.active = false; }
  }

  const win = {
    innerWidth: 1280,
    innerHeight: 776,
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame: fn => { const id = nextRaf++; rafs.set(id, fn); return id; },
    cancelAnimationFrame: id => { rafs.delete(id); },
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, new Set());
      winListeners.get(ev).add(fn);
    },
    removeEventListener: (ev, fn) => {
      winListeners.get(ev)?.delete(fn);
    },
  };

  const state = {
    pan: { ...ORIGIN_CAMERA.pan },
    panTarget: { ...ORIGIN_CAMERA.pan },
    zoom: ORIGIN_CAMERA.zoom,
    zoomTarget: ORIGIN_CAMERA.zoom,
    codex: { activeThreadId: 't1' },
    codexBridge: {
      setDraft: (text, threadId) => {
        drafts.push({ text, threadId });
        composerInput.value = text;
      },
    },
    rememberCanvasReturnView: opts => { returnViewCalls.push(opts); return true; },
    setCanvasViewportTarget: (next, opts) => {
      cameraMoves.push({ next, opts });
      if (next?.pan) { state.pan = { ...next.pan }; state.panTarget = { ...next.pan }; }
      if (Number.isFinite(next?.zoom)) { state.zoom = next.zoom; state.zoomTarget = next.zoom; }
    },
  };

  const designVirtualWatch = {
    isOn: () => lookOn,
    setCapability: cap => {
      if (cap === false) lookOn = false;
      else if (cap === true) lookOn = true;
    },
  };

  const el = (tag, props = {}, ...children) => createFakeDomElement(tag, props, children);
  const svgEl = (tag, attrs = {}) => createFakeDomElement(tag, attrs);

  const proofHooks = jsSource.slice(jsSource.indexOf('  function visibleInputAnswer('), jsSource.indexOf('  function inputDeliveryMatches('));
  const compiled = compileFunction(
    `${designVirtualBlock}\n${proofHooks}\n${briefingBlock}\nreturn {
      bridgeDesignVirtualField,
      bridgeCanvasAnswerBriefingField,
      canvasAnswerBriefingOn,
      syncCanvasAnswerBriefingActive,
      captureOrigin: typeof canvasAnswerBriefingCaptureOrigin === 'function' ? canvasAnswerBriefingCaptureOrigin : null,
      canvasAnswerBriefingPlaceChips,
      canvasAnswerBriefingSelectStep,
      canvasAnswerBriefingInterrupt,
      canvasAnswerBriefingJumpBack,
      canvasAnswerBriefingClose,
      canvasAnswerBriefingAskStep,
      canvasAnswerBriefingTeardown,
      getFlow: () => canvasAnswerBriefingFlow,
    };`,
    [
      'ChromeUtils', 'TAG', 'console', 'window', 'document', 'performance', 'state',
      'designVirtualWatch', 'prefersReducedMotion', 'el', 'svgEl',
      'persistentEntityGeometry', 'minimapEntityTitle', 'safeViewportRect',
      'getCodexThreadDraft', 'syncAllDeskWindowBoardMetadata', 'getCodexThreadById', 'ChatState', 'briefingInputReferences', 'browserToolRoomKeyFor',
    ],
  );

  const api = compiled(
    { importESModule: () => BriefingFlow },
    '[egdesk-test]',
    { warn: () => {} },
    win,
    doc,
    { now: () => now },
    state,
    designVirtualWatch,
    () => reduced,
    el,
    svgEl,
    card => ({ ...card._geometry }),
    card => card.dataset.title,
    () => ({ ...SAMPLE_SAFE }),
    () => composerInput.value || '',
    () => {},
    (codex, id) => codex.threads?.find(t => t.id === id),
    { chatThreadEngineId: () => 'codex' },
    (thread, message) => message.contextCaptures.map(c => ({ ...c, localSource: thread.origins?.get(c.sourceId) })),
    id => `room ${id}`,
  );

  const dispatchWin = (type, ev) => {
    for (const fn of [...(winListeners.get(type) || [])]) fn(ev);
  };
  const stepRaf = dt => {
    now += dt;
    const entries = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of entries) fn(now);
  };
  const setLookViaPref = val => {
    lookOn = val;
    for (const obs of moObservers) if (obs.active) obs.cb();
  };
  const snapshotDomCardGeometries = () => new Map(cards.map(c => [
    c.id,
    {
      x: parseFloat(c.style.left),
      y: parseFloat(c.style.top),
      width: parseFloat(c.style.width),
      height: parseFloat(c.style.height),
    },
  ]));

  return {
    api, state, rootEl, canvasLayer, chatRoot, composerInput, cards,
    drafts, returnViewCalls, cameraMoves, rafs, winListeners, moObservers,
    dispatchWin, stepRaf, setLookViaPref, setReduced: v => { reduced = v; },
    snapshotDomCardGeometries,
  };
}

test('W10 surface runtime OFF and designVirtual=off guard: zero root class, zero chips, zero listeners', () => {
  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = compileCanvasBriefingHarness(jsSrc, { initialLookOn: true });

  // 1. Flag OFF
  assert.deepEqual(h.api.bridgeCanvasAnswerBriefingField({ capabilities: {} }), {});
  assert.equal(h.api.canvasAnswerBriefingOn(), false);
  assert.equal(h.rootEl.classList.contains(BriefingFlow.CANVAS_ANSWER_BRIEFING_ROOT_CLASS), false);
  assert.equal(h.winListeners.size, 0);

  const stack = createFakeDomElement('div', { class: 'egd-codex-message-stack' });
  const meta = createFakeDomElement('div', { class: 'egd-codex-message-meta' });
  stack.appendChild(meta);
  const msg = {
    id: 'm1', answerId: 'a1', role: 'assistant', status: 'completed',
    inputReferences: [{ sourceId: 'src-dash' }], artifacts: [{ id: 'art-q4' }],
  };
  assert.equal(h.api.canvasAnswerBriefingPlaceChips(stack, { id: 't1' }, msg, meta), null);
  assert.equal(stack.children.length, 1, 'no chips inserted while flag is off');

  // 2. Capability ON but designVirtual OFF -> stays inactive!
  h.api.bridgeDesignVirtualField({ capabilities: { designVirtual: false, canvasAnswerBriefing: true } });
  Object.assign(h.state.codex, h.api.bridgeCanvasAnswerBriefingField({ capabilities: { designVirtual: false, canvasAnswerBriefing: true } }));
  assert.equal(h.api.canvasAnswerBriefingOn(), false);
  assert.equal(h.rootEl.classList.contains(BriefingFlow.CANVAS_ANSWER_BRIEFING_ROOT_CLASS), false);

  // 3. Flipping designVirtual ON activates W10; flipping OFF tears down cleanly
  h.setLookViaPref(true);
  assert.equal(h.api.canvasAnswerBriefingOn(), true);
  assert.equal(h.rootEl.classList.contains(BriefingFlow.CANVAS_ANSWER_BRIEFING_ROOT_CLASS), true);

  h.setLookViaPref(false);
  assert.equal(h.api.canvasAnswerBriefingOn(), false);
  assert.equal(h.rootEl.classList.contains(BriefingFlow.CANVAS_ANSWER_BRIEFING_ROOT_CLASS), false);

  // 4. Turning capability off disconnects look observer
  h.api.bridgeCanvasAnswerBriefingField({ capabilities: {} });
  assert.equal(h.moObservers.every(o => !o.active), true);
});

test('W10 surface runtime ON: step chips -> smooth glide -> onsite annotations -> follow-up ask -> wheel interrupt -> JUMPBACK -> 0px card drift & 0 leak', () => {
  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = compileCanvasBriefingHarness(jsSrc, { initialLookOn: true, reducedMotion: false });
  const beforeGeom = h.snapshotDomCardGeometries();

  const onBridge = { capabilities: { designVirtual: true, canvasAnswerBriefing: true } };
  h.api.bridgeDesignVirtualField(onBridge);
  Object.assign(h.state.codex, h.api.bridgeCanvasAnswerBriefingField(onBridge));
  assert.equal(h.api.canvasAnswerBriefingOn(), true);

  const stack = createFakeDomElement('div', { class: 'egd-codex-message-stack' });
  const meta = createFakeDomElement('div', { class: 'egd-codex-message-meta' });
  stack.appendChild(meta);
  h.chatRoot.appendChild(stack);

  const msg = {
    id: 'm-multi', answerId: 'a-multi', conversationId: 'c1', role: 'assistant', status: 'completed',
    briefing: {
      id: 'b-multi',
      steps: [
        { id: 'st-1', target: { cardId: 'card-browser-1' }, label: '매출 그래프', text: '전환율 +18%' },
        { id: 'st-2', target: { cardId: 'card-file-2' }, label: '4분기 문서', text: '2절 근거 일치' },
        { id: 'st-3', target: { cardId: 'card-memo-3' }, label: '실행 메모', text: '체크 항목' },
      ],
    },
  };

  const row = h.api.canvasAnswerBriefingPlaceChips(stack, { id: 't1' }, msg, meta);
  assert.ok(row, 'step chip row mounted under answer');
  const stepBtns = row.querySelectorAll('.egd-canvas-briefing-chip');
  assert.equal(stepBtns.length, 3);

  // Click Step 1 chip -> starts glide + records return view + mounts onsite layer
  stepBtns[0].onclick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(h.returnViewCalls.length, 1, 'JUMPBACK return view remembered on briefing entry');
  assert.equal(h.api.getFlow().status, 'gliding');
  assert.ok(h.rafs.size >= 1, 'smooth glide RAF scheduled');
  const layer1 = h.canvasLayer.querySelector('#egd-briefing-onsite-layer');
  assert.ok(layer1, 'ephemeral onsite annotation layer mounted');
  assert.equal(layer1.querySelectorAll('.egd-briefing-ann-box').length, 1);
  assert.equal(layer1.querySelectorAll('.egd-briefing-ann-label').length, 1);

  // Step through glide RAF frames to completion
  for (let i = 0; i < 10 && h.rafs.size > 0; i++) h.stepRaf(50);
  assert.equal(h.api.getFlow().status, 'active');
  assert.ok(h.cameraMoves.length >= 2);

  // Click Step 2 chip -> switches target, replaces layer (0 accumulation), shows directional arrow
  stepBtns[1].onclick({ preventDefault() {}, stopPropagation() {} });
  const layer2 = h.canvasLayer.querySelector('#egd-briefing-onsite-layer');
  assert.equal(h.canvasLayer.querySelectorAll('#egd-briefing-onsite-layer').length, 1, 'single ephemeral layer, zero leak');
  assert.equal(layer2.querySelectorAll('.egd-briefing-ann-box').length, 1);
  assert.equal(layer2.querySelectorAll('.egd-briefing-ann-arrow').length, 1, 'arrow rendered for multi-card transition');
  assert.equal(layer2.querySelector('.egd-briefing-ann-box').dataset.targetCardId, 'card-file-2');

  // Click [이 부분 물어보기] on the on-site canvas annotation label -> composer draft + focus!
  const annAskBtn = layer2.querySelector('.egd-briefing-ann-ask');
  assert.ok(annAskBtn);
  annAskBtn.onclick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(h.drafts.length, 1);
  assert.match(h.drafts[0].text, /\[브리핑 2단계 · q4-summary\.md\]/);
  assert.equal(h.drafts[0].threadId, 't1');
  assert.equal(h.composerInput.value, h.drafts[0].text);
  // Flush composer focus RAF
  h.stepRaf(16);
  assert.equal(h.composerInput.focused, true);

  // User wheel on canvas immediately interrupts glide and clears ALL annotations (0 leftover)
  const canvasTarget = createFakeDomElement('div', { id: 'egd-canvas-bg' });
  h.dispatchWin('wheel', { target: canvasTarget });
  assert.equal(h.api.getFlow().status, 'interrupted');
  assert.equal(h.rafs.size, 0, 'glide RAF cancelled immediately on wheel');
  assert.equal(h.canvasLayer.querySelector('#egd-briefing-onsite-layer'), null, '0 leftover annotations after wheel interrupt');
  assert.equal(h.api.getFlow().canJumpBack, true);

  // Click [출발 시점으로] (JUMPBACK) -> restores exact ORIGIN_CAMERA, 0 annotations, idle
  const backBtn = row.querySelector('[data-testid="canvas-briefing-jumpback"]');
  assert.equal(backBtn.hidden, false);
  backBtn.onclick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(h.api.getFlow().status, 'idle');
  assert.deepEqual(h.state.pan, ORIGIN_CAMERA.pan);
  assert.equal(h.state.zoom, ORIGIN_CAMERA.zoom);
  assert.equal(h.canvasLayer.querySelector('#egd-briefing-onsite-layer'), null);
  assert.equal(h.rootEl.hasAttribute(BriefingFlow.CANVAS_ANSWER_BRIEFING_ACTIVE_ATTR), false);

  // Reduced-motion mode: instant jump (0 glide RAF), staticHighlight="true"
  h.setReduced(true);
  const rafsBefore = h.rafs.size;
  stepBtns[2].onclick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(h.api.getFlow().status, 'active');
  assert.equal(h.rafs.size, rafsBefore, 'no glide RAF under reduced-motion');
  const layerReduced = h.canvasLayer.querySelector('#egd-briefing-onsite-layer');
  assert.equal(layerReduced.dataset.reducedMotion, 'true');
  assert.equal(layerReduced.querySelector('.egd-briefing-ann-box').dataset.staticHighlight, 'true');
  assert.equal(h.rootEl.getAttribute(BriefingFlow.CANVAS_ANSWER_BRIEFING_ACTIVE_ATTR), 'reduced');

  // Escape closes cleanly and removes listeners
  h.dispatchWin('keydown', { key: 'Escape', isComposing: false });
  assert.equal(h.api.getFlow().status, 'idle');
  assert.equal(h.canvasLayer.querySelector('#egd-briefing-onsite-layer'), null);

  // Pointerdown on canvas mid-glide interrupts immediately and leaves 0 annotations, while chat-row ask still works when restarted
  h.setReduced(false);
  stepBtns[0].onclick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(h.api.getFlow().status, 'gliding');
  const rowAskBtn = row.querySelector('[data-testid="canvas-briefing-ask"]');
  assert.equal(rowAskBtn.hidden, false);
  rowAskBtn.onclick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(h.drafts.length, 2);
  assert.match(h.drafts[1].text, /\[브리핑 1단계 · 매출 대시보드\]/);
  // Flush the composer focus RAF and keep gliding active before testing pointerdown interrupt
  h.stepRaf(16);
  assert.equal(h.api.getFlow().status, 'gliding');
  assert.equal(h.rafs.size, 1);
  h.dispatchWin('pointerdown', { target: createFakeDomElement('div', { id: 'egd-other-card' }) });
  assert.equal(h.api.getFlow().status, 'interrupted');
  assert.equal(h.rafs.size, 0, 'glide RAF cancelled immediately on pointerdown');
  assert.equal(h.canvasLayer.querySelector('#egd-briefing-onsite-layer'), null, '0 leftover annotations after pointerdown interrupt');

  // Unload tears down active flow, RAF, listeners, and look observer cleanly
  stepBtns[1].onclick({ preventDefault() {}, stopPropagation() {} });
  assert.ok(h.canvasLayer.querySelector('#egd-briefing-onsite-layer'));
  h.dispatchWin('unload', {});
  assert.equal(h.canvasLayer.querySelector('#egd-briefing-onsite-layer'), null);
  assert.equal(h.rafs.size, 0);
  assert.equal(h.moObservers.every(o => !o.active), true);

  // Desk Principles 1 & 4: ZERO px drift across all cards!
  assert.deepEqual(BriefingFlow.diffCardGeometries(beforeGeom, h.snapshotDomCardGeometries()), []);
});

// =========================================================================
// C. Static rules compliance (BRIDGE_COMPOSITION, hook scope, CSS invariants)
// =========================================================================

test('W10 static guards: BRIDGE_COMPOSITION, bridge capability, bridgeDesignVirtualField order, onCodexChange first line, hook scope, CSS invariants', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_CANVAS_ANSWER_BRIEFING'));

  const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
  assert.match(bridgeSrc, /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_CANVAS_ANSWER_BRIEFING\) \? \{ canvasAnswerBriefing: true \} : \{\}\),/);

  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  // V9 hook scope
  assert.deepEqual(scopeProblems(jsSrc).problems, []);
  // onCodexChange first line preserved
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n      refreshDecisionOnTurnEnd\(\);/);
  // bridgeCanvasAnswerBriefingField appears AFTER bridgeDesignVirtualField at both bridge update sites
  let searchFrom = 0;
  let sites = 0;
  while (true) {
    const dv = jsSrc.indexOf('...bridgeDesignVirtualField(bridgeState),', searchFrom);
    if (dv < 0) break;
    const cb = jsSrc.indexOf('bridgeCanvasAnswerBriefingField(bridgeState)', dv);
    assert.ok(cb > dv && cb - dv < 4000, `bridgeCanvasAnswerBriefingField follows bridgeDesignVirtualField at offset ${dv}`);
    sites++;
    searchFrom = cb + 1;
  }
  assert.equal(sites, 2, 'both bridge update sites wire bridgeCanvasAnswerBriefingField after bridgeDesignVirtualField');

  // CSS pre-look marker, forbidden tokens, and reduced-motion pair
  const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const flagBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_CANVAS_ANSWER_BRIEFING */');
  const flagEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_CANVAS_ANSWER_BRIEFING */');
  assert.ok(flagBegin > 0 && flagEnd > flagBegin && flagEnd < lookBegin, 'W10 CSS block sits inside pre-look area');

  const block = cssSrc.slice(flagBegin, flagEnd + '/* EGD-FLAG-END EGDESK_CANVAS_ANSWER_BRIEFING */'.length);
  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /egd-design-virtual|--egdv-|backdrop-filter/i);
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, 'zero hardcoded color literals');
  assert.doesNotMatch(noComments, /(?<![\w-])opacity\s*:\s*(?!var\()/i, 'zero literal opacity values');

  const blockRules = readCssRules(block);
  const reducedMedia = blockRules.filter(r => r.media.length === 1 && r.media[0] === '(prefers-reduced-motion: reduce)');
  assert.ok(reducedMedia.length >= 1, 'has @media (prefers-reduced-motion: reduce) rule');
  for (const r of reducedMedia) {
    const expectedSelectors = r.selectors.map(s => s.replace(':root.egd-canvas-answer-briefing', ':root.egd-canvas-answer-briefing[data-egd-motion="reduce"]'));
    const twin = blockRules.find(cand => cand.media.length === 0
      && JSON.stringify(cand.selectors) === JSON.stringify(expectedSelectors));
    assert.ok(twin, 'matching [data-egd-motion="reduce"] twin rule exists');
    assert.deepEqual(twin.declarations, r.declarations);
  }
});

// =========================================================================
// D. git-show off-path byte-identity proof (BASE_COMMIT vs CANDIDATE_COMMIT)
// =========================================================================

test('W10 off-path byte-identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)', t => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT pinned right after implementation commit');

  const baseBridge = gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
  if (!baseBridge.ok) return t.skip(baseBridge.reason);
  const candBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
  if (!candBridge.ok) return t.skip(candBridge.reason);

  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (!diffFiles.ok) return t.skip(diffFiles.reason);
  const prodChanged = diffFiles.out.trim().split('\n').filter(Boolean)
    .filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/'))
    .sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskBriefingFlow.sys.mjs',
  ]);

  // 1. codex-bridge-server.mjs outside W10 capability line is byte-identical to BASE_COMMIT
  const stripBridgeW10 = src => src.replace(
    /\n        \/\/ W10 \(EGDESK_CANVAS_ANSWER_BRIEFING[^\n]*\n        \.\.\.\(process\.env\.EGDESK_CANVAS_ANSWER_BRIEFING === 'on' \? \{ canvasAnswerBriefing: true \} : \{\}\),/,
    '',
  );
  assert.equal(stripBridgeW10(candBridge.out), baseBridge.out, 'codex-bridge-server.mjs outside W10 flag is byte-identical to B');

  // 2. egdesk-real-engine-check.mjs outside W10 BRIDGE_COMPOSITION entry is byte-identical to BASE_COMMIT
  const baseCheck = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  const candCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  assert.ok(baseCheck.ok && candCheck.ok);
  const stripCheckW10 = src => src.replace(/\n           'EGDESK_CANVAS_ANSWER_BRIEFING',[^\n]*/, '');
  assert.equal(stripCheckW10(candCheck.out), baseCheck.out, 'egdesk-real-engine-check.mjs outside W10 registration is byte-identical to B');

  // 3. eg-desk-surface.uc.css outside EGD-FLAG-BEGIN EGDESK_CANVAS_ANSWER_BRIEFING block is byte-identical to BASE_COMMIT
  const baseCss = gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  const candCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  assert.ok(baseCss.ok && candCss.ok);
  const stripCssW10 = src => src.replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_CANVAS_ANSWER_BRIEFING \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_CANVAS_ANSWER_BRIEFING \*\//, '');
  assert.equal(stripCssW10(candCss.out), baseCss.out, 'eg-desk-surface.uc.css outside W10 flag block is byte-identical to B');

  // 4. eg-desk-surface.uc.js outside W10 V9 block and 4 guarded call sites is byte-identical to BASE_COMMIT
  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.ok(baseJs.ok && candJs.ok);
  const stripJsW10 = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-CANVASBRIEFING-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-CANVASBRIEFING-JS-END/, '')
    .replace(/\n        if \(typeof syncCanvasAnswerBriefingActive === 'function'\) syncCanvasAnswerBriefingActive\(\); \/\/ EGDESK_CANVAS_ANSWER_BRIEFING \(default off\)/, '')
    .replace(/\n            if \(typeof canvasAnswerBriefingPlaceChips === 'function'\) canvasAnswerBriefingPlaceChips\(messageStack, activeThread, message, meta\); \/\/ EGDESK_CANVAS_ANSWER_BRIEFING \(default off\)/, '')
    .replace(/\n          \.\.\.\(typeof bridgeCanvasAnswerBriefingField === 'function' \? bridgeCanvasAnswerBriefingField\(bridgeState\) : \{\}\), \/\/ EGDESK_CANVAS_ANSWER_BRIEFING \(default off\): no key/g, '');
  assert.equal(stripJsW10(candJs.out), baseJs.out, 'eg-desk-surface.uc.js outside W10 flag block is byte-identical to B');

  // 5. Runtime off-path check on pinned CANDIDATE_COMMIT: flag OFF produces zero DOM/root/camera mutations
  const h = compileCanvasBriefingHarness(candJs.out, { initialLookOn: true });
  const offField = h.api.bridgeCanvasAnswerBriefingField({ capabilities: {} });
  assert.deepEqual(offField, {});
  assert.equal(h.api.canvasAnswerBriefingOn(), false);
  assert.equal(h.rootEl.classList.contains(BriefingFlow.CANVAS_ANSWER_BRIEFING_ROOT_CLASS), false);
  assert.equal(h.canvasLayer.querySelector('#egd-briefing-onsite-layer'), null);
});

test('W10 projects two captured attachment view IDs from the saved answer into clickable steps', async () => {
  const { projectRunMessages } = await import('../overlay/resources/EGDeskChatState.sys.mjs');
  const captures = SAMPLE_CARDS.slice(0, 2).map((card, i) => ({ kind: card.kind, sourceId: `snap-${i}`, snapshotId: `snap-${i}`, hash: `sample digest ${i}`, label: `합성 자료 ${i}`,
    sourceRef: { viewId: card.id, sourceId: card.sourceId || 'sample file source', ...(i ? { path: card.path } : { url: 'https://example.test/sample' }) } }));
  const contextPackets = captures.map((c, i) => ({ sourceId: c.sourceId, packetId: `packet-${i}`, receiptId: `receipt-${i}`,
    hash: 'synthetic digest', coverage: { complete: true }, mode: 'direct', deliveryStatus: 'sent-to-app-server' }));
  const run = { runId: 'run-a', conversationId: 'conv-a', answerId: 'answer-a', requestId: 'req-a',
    messages: [{ id: 'answer', role: 'assistant', content: '결과' }], contextPackets, contextCaptures: captures };
  const messages = projectRunMessages([{ id: 'prompt', role: 'user', requestId: run.requestId, inputReferences: captures }], run);
  const answer = messages.find(m => m.role === 'assistant');
  assert.equal(answer.briefing, null);
  assert.equal(answer.inputReferences, undefined);
  const h = compileCanvasBriefingHarness(readApp('overlay/JS/eg-desk-surface.uc.js'), { initialLookOn: true, reducedMotion: true });
  h.api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });
  h.cards[0]._browserState = { uri: captures[0].sourceRef.url };
  h.cards[1].dataset.sourceId = captures[1].sourceRef.sourceId;
  const stack = createFakeDomElement('div'), thread = { id: 't1', messages };
  h.state.codex.threads = [thread];
  const row = h.api.canvasAnswerBriefingPlaceChips(stack, thread, answer, null);
  assert.ok(row);
  const chips = row.querySelectorAll('.egd-canvas-briefing-chip');
  assert.deepEqual(chips.map(chip => chip.dataset.targetCardId), captures.map(c => c.sourceRef.viewId));
  chips[0].onclick({});
  assert.equal(h.returnViewCalls.length, 1);
  for (const invalid of [{ contextPackets: [] }, { contextPackets: [contextPackets[0], { ...contextPackets[1], receiptId: '' }] },
    { contextCaptures: [captures[0], { ...captures[1], private: true }] }]) {
    const changed = { ...answer, ...invalid };
    thread.messages = [changed];
    assert.equal(h.api.canvasAnswerBriefingPlaceChips(stack, thread, changed, null), null);
  }
  thread.messages = messages;
  const moveCount = h.cameraMoves.length;
  h.cards[0].dataset.sourceId = 'replacement source';
  assert.equal(h.api.canvasAnswerBriefingPlaceChips(stack, thread, answer, null), null, 'same view, URL, profile and account cannot identify a replacement');
  chips[0].onclick({});
  assert.equal(h.cameraMoves.length, moveCount);
  h.cards[0].dataset.sourceId = captures[0].sourceRef.sourceId;
  const priorSource = captures[0].sourceRef.sourceId;
  const { sourceId: omitted, ...browserRef } = answer.contextCaptures[0].sourceRef;
  const saved = { ...answer, contextCaptures: [{ ...answer.contextCaptures[0], sourceRef: browserRef }, captures[1]] };
  thread.messages = [saved];
  assert.equal(h.api.canvasAnswerBriefingPlaceChips(stack, thread, saved, null), null, 'missing origin fails closed');
  thread.origins = new Map([[captures[0].sourceId, { sourceRef: { sourceId: priorSource }, browserToolIdentity: { cardEpoch: 'sample instance' } }]]);
  h.cards[0]._browserControls = { toolBinding: key => ({ cardEpoch: key === 'room t1' ? 'sample instance' : null }) };
  assert.ok(h.api.canvasAnswerBriefingPlaceChips(stack, thread, saved, null));
  h.cards[0].dataset.sourceId = 'replacement source';
  assert.equal(h.api.canvasAnswerBriefingPlaceChips(stack, thread, saved, null), null);
  h.cards[0].dataset.sourceId = priorSource;
  h.cards[0]._browserControls = { toolBinding: () => ({ cardEpoch: 'new instance' }) };
  assert.equal(h.api.canvasAnswerBriefingPlaceChips(stack, thread, saved, null), null);
  thread.messages = messages;
  delete thread.origins;
  h.cards[0]._browserState.uri = 'https://example.test/replacement';
  assert.equal(h.api.canvasAnswerBriefingPlaceChips(stack, thread, answer, null), null);
  chips[0].onclick({});
  assert.equal(h.cameraMoves.length, moveCount, 'a stale chip cannot navigate to the replacement');
  h.cards[0]._browserState.uri = captures[0].sourceRef.url;
  const managed = { fileId: 'example file', draftId: 'example draft', revision: 3, head: 'example head' };
  const managedAnswer = { ...answer, contextCaptures: [captures[0], { ...captures[1],
    sourceRef: { viewId: captures[1].sourceRef.viewId, managedFileView: managed } }] };
  thread.messages = [managedAnswer];
  let snapshot = { fileId: managed.fileId, draftId: managed.draftId, bufferRevision: managed.revision };
  h.cards[1]._fileView = { snapshot: () => snapshot };
  assert.ok(h.api.canvasAnswerBriefingPlaceChips(stack, thread, managedAnswer, null));
  snapshot = { ...snapshot, draftId: 'replacement draft' };
  assert.equal(h.api.canvasAnswerBriefingPlaceChips(stack, thread, managedAnswer, null), null);
  delete h.cards[1]._fileView;
  thread.messages = messages;
  for (const subset of [[], [captures[0]], [captures[0], captures[0]]]) {
    assert.equal(h.api.canvasAnswerBriefingPlaceChips(stack, thread, { ...answer, contextCaptures: subset }, null), null);
  }
});

test('W10 review fix does not project captures or touch cards with the flag off', t => {
  for (const ref of ['674e1e685de2f5f645ddbb210028797c41519a90', '2846b7be854a5792ecdd4dc9dd4cb2ee5647690d',
    '46f180d38e386a43eeb6f434154782daa5012ddb', '5b6368702949df2f24b92599ed425367784727c2']) {
    const src = gitShow(ref, 'overlay/JS/eg-desk-surface.uc.js');
    if (src.guarded) return t.skip(src.reason);
    assert.ok(src.ok, src.reason);
    const h = compileCanvasBriefingHarness(src.out, { initialLookOn: true });
    assert.deepEqual(h.api.bridgeCanvasAnswerBriefingField({ capabilities: {} }), {});
    const noRead = new Proxy({}, { get() { throw Error('unexpected read while off'); } });
    assert.equal(h.api.canvasAnswerBriefingPlaceChips(noRead, noRead, noRead, null), null);
    assert.deepEqual([h.winListeners.size, h.cameraMoves.length, h.returnViewCalls.length], [0, 0, 0]);
  }
});

test('W10 records the actual card source locally only if it survives capture unchanged', () => {
  const h = compileCanvasBriefingHarness(readApp('overlay/JS/eg-desk-surface.uc.js'));
  const card = h.cards[0], source = { sourceRef: { viewId: card.id } };
  const record = h.api.captureOrigin(source);
  assert.equal(record().sourceRef.sourceId, card.dataset.sourceId);
  assert.equal(source.sourceRef.sourceId, undefined);
  card.dataset.sourceId = 'synthetic replacement';
  assert.equal(record().briefingOriginUnavailable, true);
});

test('W10 arrow SVG selector matches SVG namespace under XHTML default @namespace (and stays inactive when flag is off)', () => {
  const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const nsMatch = /@namespace\s+url\(["']([^"']+)["']\)\s*;/.exec(cssSrc);
  assert.ok(nsMatch, 'default @namespace declaration present');
  const defaultNs = nsMatch[1];
  assert.equal(defaultNs, 'http://www.w3.org/1999/xhtml');

  const flagBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_CANVAS_ANSWER_BRIEFING */');
  const flagEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_CANVAS_ANSWER_BRIEFING */');
  assert.ok(flagBegin > 0 && flagEnd > flagBegin);
  const block = cssSrc.slice(flagBegin, flagEnd + '/* EGD-FLAG-END EGDESK_CANVAS_ANSWER_BRIEFING */'.length);
  const rules = readCssRules(block);

  // CSS Namespaces Level 3 matcher for `:root.egd-canvas-answer-briefing <target>` against an element's namespace + tag + classes.
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function matchesUnderDefaultNs(selector, { rootHasFlag, elementNs, tagName, classes }) {
    const trimmed = selector.trim();
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) return false;
    const rootPart = parts[0];
    if (rootPart === ':root.egd-canvas-answer-briefing' && !rootHasFlag) return false;
    const target = parts.at(-1);
    const classNames = [...target.matchAll(/\.([A-Za-z0-9_-]+)/g)].map(m => m[1]);
    if (!classNames.length || !classNames.every(c => classes.includes(c))) return false;
    const head = target.split(/[.:[#]/)[0];
    if (head.includes('|')) {
      const [prefix, local] = head.split('|');
      if (prefix !== '*' && prefix !== 'svg') return false;
      if (local && local !== '*' && local.toLowerCase() !== tagName.toLowerCase()) return false;
      return true;
    }
    // Without a namespace prefix, CSS Namespaces Level 3 binds type and universal selectors to defaultNs.
    if (elementNs !== defaultNs) return false;
    if (head && head !== '*' && head.toLowerCase() !== tagName.toLowerCase()) return false;
    return true;
  }

  const arrowEl = { elementNs: SVG_NS, tagName: 'svg', classes: ['egd-briefing-ann-arrow'] };
  // Sensitivity check: the unprefixed bug selector fails to match SVG under XHTML @namespace.
  assert.equal(
    matchesUnderDefaultNs(':root.egd-canvas-answer-briefing .egd-briefing-ann-arrow', { rootHasFlag: true, ...arrowEl }),
    false,
    'unprefixed .egd-briefing-ann-arrow must fail to match SVG under XHTML default @namespace',
  );

  // Every SVG class constructed by canvasAnswerBriefingRenderLayer must have a namespace-qualified rule in W10 CSS.
  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const renderStart = jsSrc.indexOf('  function canvasAnswerBriefingRenderLayer(');
  const renderEnd = jsSrc.indexOf('\n  }\n', renderStart);
  const renderBody = jsSrc.slice(renderStart, renderEnd + 4);
  const svgClasses = [...renderBody.matchAll(/makeSvg\('svg',\s*\{[^}]*class:\s*'([^']+)'/g)].map(m => m[1]);
  assert.deepEqual(svgClasses, ['egd-briefing-ann-arrow']);

  const arrowRules = rules.filter(r => r.selectors.some(s => s.includes('.egd-briefing-ann-arrow')));
  assert.equal(arrowRules.length, 1, 'exact single arrow rule in W10 block');
  for (const sel of arrowRules[0].selectors) {
    assert.equal(matchesUnderDefaultNs(sel, { rootHasFlag: true, ...arrowEl }), true, `selector ${sel} matches SVG arrow when flag is on`);
    assert.equal(matchesUnderDefaultNs(sel, { rootHasFlag: false, ...arrowEl }), false, `selector ${sel} stays inactive when flag is off`);
  }
  const declMap = Object.fromEntries(arrowRules[0].declarations);
  assert.equal(declMap.position, 'absolute');
  assert.equal(declMap.overflow, 'visible');
  assert.equal(declMap.color, 'var(--egd-briefing-accent)');
  assert.equal(declMap['pointer-events'], 'none');
});
