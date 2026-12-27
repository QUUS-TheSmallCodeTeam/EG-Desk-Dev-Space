// Round 20261220 lane/brief: verify canvas answer briefing step list resync
// when extracted steps shrink while interrupted (public-brief-target.md 9.2),
// and ask-step room/draft/dedup/whitespace guards (9.3, 9.4).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readSurfaceSource } from './egdesk-surface-source.mjs';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';

const surface = readSurfaceSource();

function extractBraceBlock(head) {
  const start = surface.indexOf(head);
  assert.ok(start >= 0, `block not found: ${head}`);
  let depth = 0;
  let i = surface.indexOf('{', start + head.length - 1);
  for (; i < surface.length; i++) {
    if (surface[i] === '{') depth++;
    else if (surface[i] === '}' && --depth === 0) break;
  }
  return surface.slice(start, i + 1);
}

test('9.2 selectBriefingFlowStep updates steps when current extracted list shrinks from [A,B,C] to [A,C] while preserving originCamera', () => {
  const stepA = { id: 'ref-step-1', stepNumber: 1, stepIndex: 0, targetCardId: 'card-A', label: 'A', cardTitle: 'Card A', annotationType: 'highlight' };
  const stepB = { id: 'ref-step-2', stepNumber: 2, stepIndex: 1, targetCardId: 'card-B', label: 'B', cardTitle: 'Card B', annotationType: 'highlight' };
  const stepC3 = { id: 'ref-step-3', stepNumber: 3, stepIndex: 2, targetCardId: 'card-C', label: 'C', cardTitle: 'Card C', annotationType: 'highlight' };
  const stepC2 = { id: 'ref-step-2', stepNumber: 2, stepIndex: 1, targetCardId: 'card-C', label: 'C', cardTitle: 'Card C', annotationType: 'highlight' };

  const geoms = new Map([
    ['card-A', { x: 0, y: 0, width: 300, height: 200 }],
    ['card-B', { x: 500, y: 0, width: 300, height: 200 }],
    ['card-C', { x: 1000, y: 0, width: 300, height: 200 }],
  ]);
  const originCamera = { pan: { x: 10, y: 20 }, zoom: 1 };
  const safeRect = { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 };

  const started = BriefingFlow.startBriefingFlow({
    answerId: 'ans-1',
    threadId: 't1',
    steps: [stepA, stepB, stepC3],
    stepIndex: 0,
    originCamera,
    currentCamera: originCamera,
    cardGeometries: geoms,
    safeRect,
    reducedMotion: true,
    now: 100,
  });
  const interrupted = BriefingFlow.interruptBriefingFlow(started.state, { reason: 'pointer' });
  assert.equal(interrupted.state.status, 'interrupted');

  // Re-extracted list now has [A, C] where C is at index 1 with synthetic id ref-step-2
  const next = BriefingFlow.selectBriefingFlowStep(interrupted.state, 1, {
    steps: [stepA, stepC2],
    currentCamera: { pan: { x: 50, y: 50 }, zoom: 1 },
    cardGeometries: geoms,
    safeRect,
    reducedMotion: true,
    now: 200,
  });

  assert.equal(next.state.steps.length, 2, 'flow steps updated to current [A, C]');
  assert.equal(next.state.steps[next.state.activeIndex].targetCardId, 'card-C', 'must select card-C, not stale card-B');
  assert.deepEqual(next.state.originCamera, originCamera, 'must preserve original originCamera for jumpBack');
  assert.equal(next.state.canJumpBack, true);
});

test('9.2 surface canvasAnswerBriefingSelectStep passes extracted.steps into selectBriefingFlowStep on sameFlow', () => {
  const selectSrc = extractBraceBlock('  function canvasAnswerBriefingSelectStep(');
  const stepA = { id: 'ref-step-1', stepNumber: 1, stepIndex: 0, targetCardId: 'card-A', label: 'A', cardTitle: 'Card A', annotationType: 'highlight' };
  const stepB = { id: 'ref-step-2', stepNumber: 2, stepIndex: 1, targetCardId: 'card-B', label: 'B', cardTitle: 'Card B', annotationType: 'highlight' };
  const stepC3 = { id: 'ref-step-3', stepNumber: 3, stepIndex: 2, targetCardId: 'card-C', label: 'C', cardTitle: 'Card C', annotationType: 'highlight' };
  const stepC2 = { id: 'ref-step-2', stepNumber: 2, stepIndex: 1, targetCardId: 'card-C', label: 'C', cardTitle: 'Card C', annotationType: 'highlight' };

  const originCamera = { pan: { x: 10, y: 20 }, zoom: 1 };
  const geoms = new Map([
    ['card-A', { x: 0, y: 0, width: 300, height: 200 }],
    ['card-B', { x: 500, y: 0, width: 300, height: 200 }],
    ['card-C', { x: 1000, y: 0, width: 300, height: 200 }],
  ]);
  const initialFlow = BriefingFlow.interruptBriefingFlow(
    BriefingFlow.startBriefingFlow({
      answerId: 'ans-1',
      threadId: 't1',
      steps: [stepA, stepB, stepC3],
      stepIndex: 0,
      originCamera,
      currentCamera: originCamera,
      cardGeometries: geoms,
      safeRect: { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 },
      reducedMotion: true,
      now: 100,
    }).state,
    { reason: 'pointer' },
  ).state;

  const ctx = {
    canvasAnswerBriefingFlow: initialFlow,
    canvasAnswerBriefingOn: () => true,
    canvasAnswerBriefingModule: () => BriefingFlow,
    canvasAnswerBriefingCardPrivateOrSensitive: () => false,
    canvasAnswerBriefingCancelGlide: () => {},
    canvasAnswerBriefingCollectCards: () => [
      { id: 'card-A', geometry: geoms.get('card-A') },
      { id: 'card-B', geometry: geoms.get('card-B') },
      { id: 'card-C', geometry: geoms.get('card-C') },
    ],
    canvasAnswerBriefingGeometryMap: () => geoms,
    canvasAnswerBriefingReducedMotion: () => true,
    canvasAnswerBriefingRenderLayer: () => {},
    canvasAnswerBriefingSyncListeners: () => {},
    canvasAnswerBriefingSyncRootFlowAttr: () => {},
    canvasAnswerBriefingSyncChipStates: () => {},
    canvasAnswerBriefingAnnounce: () => {},
    safeViewportRect: () => ({ left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 }),
    state: { panTarget: { x: 10, y: 20 }, zoomTarget: 1, setCanvasViewportTarget: () => {}, rememberCanvasReturnView: () => {} },
    document: { getElementById: () => null },
    window: { innerWidth: 1280, innerHeight: 760 },
    performance: { now: () => 200 },
  };
  const fn = vm.runInNewContext(`${selectSrc}\n({ select: canvasAnswerBriefingSelectStep, getFlow: () => canvasAnswerBriefingFlow })`, ctx);
  fn.select({ answerId: 'ans-1', steps: [stepA, stepC2] }, { id: 't1' }, 1);
  const flow = fn.getFlow();
  assert.equal(flow.steps[flow.activeIndex].targetCardId, 'card-C', 'active step must point to card-C, not stale card-B');
});

test('9.3 and 9.4 canvasAnswerBriefingAskStep never reads or writes another room composer, preserves whitespace, and avoids duplicate append', () => {
  const askSrc = extractBraceBlock('  function canvasAnswerBriefingAskStep(');
  const step = { id: 's1', stepNumber: 1, targetCardId: 'card-A', cardTitle: 'Card A', label: 'A', note: '요약' };

  // Case 1: Active room switched to room-B; room-A has empty stored draft and only room-B composer is mounted
  const drafts1 = { 'room-A': '', 'room-B': '을 방의 비밀 문장' };
  const rafs1 = [];
  const composerB = {
    dataset: { threadId: 'room-B' },
    disabled: false,
    isConnected: true,
    value: '을 방의 비밀 문장',
    focused: false,
    focus() { this.focused = true; },
    setSelectionRange() {},
    dispatchEvent() {},
  };
  const ask1 = vm.runInNewContext(`${askSrc}\ncanvasAnswerBriefingAskStep`, {
    canvasAnswerBriefingOn: () => true,
    canvasAnswerBriefingCardPrivateOrSensitive: () => false,
    canvasAnswerBriefingModule: () => BriefingFlow,
    canvasAnswerBriefingFlow: { threadId: 'room-A' },
    canvasAnswerBriefingAskRaf: 0,
    state: {
      codex: { activeThreadId: 'room-B', threadDrafts: drafts1, threadDraftRevisions: {} },
      codexBridge: { setDraft(text, tid) { drafts1[tid] = text; } },
    },
    getCodexThreadDraft: (codex, id) => codex.threadDrafts[id] || '',
    document: { getElementById: () => null, querySelectorAll: () => [composerB], activeElement: null },
    window: { requestAnimationFrame: fn => { rafs1.push(fn); return rafs1.length; }, cancelAnimationFrame() {} },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  ask1(step, 'room-A');
  rafs1.forEach(fn => fn());
  assert.equal(drafts1['room-A'], '', 'must not copy room-B text into room-A or write while room-B is active');
  assert.equal(composerB.value, '을 방의 비밀 문장', 'room-B composer must not be overwritten by room-A ask');
  assert.equal(composerB.focused, false, 'room-B composer must not receive focus');

  // Case 2: Same room-A: preserves trailing spaces/blank lines, deduplicates repeat clicks, and rAF does not clobber user typing
  const drafts2 = { 'room-A': '원문  \n\n' };
  const rafs2 = [];
  const composerA = {
    dataset: { threadId: 'room-A' },
    disabled: false,
    isConnected: true,
    value: '원문  \n\n',
    focused: false,
    focus() { this.focused = true; },
    setSelectionRange(s, e) { this.selection = [s, e]; },
    dispatchEvent() { drafts2['room-A'] = this.value; },
  };
  const ask2 = vm.runInNewContext(`${askSrc}\ncanvasAnswerBriefingAskStep`, {
    canvasAnswerBriefingOn: () => true,
    canvasAnswerBriefingCardPrivateOrSensitive: () => false,
    canvasAnswerBriefingModule: () => BriefingFlow,
    canvasAnswerBriefingFlow: { threadId: 'room-A' },
    canvasAnswerBriefingAskRaf: 0,
    state: {
      codex: { activeThreadId: 'room-A', threadDrafts: drafts2, threadDraftRevisions: {} },
      codexBridge: { setDraft(text, tid) { drafts2[tid] = text; } },
    },
    getCodexThreadDraft: (codex, id) => codex.threadDrafts[id] || '',
    document: { getElementById: () => null, querySelectorAll: () => [composerA], activeElement: null },
    window: { requestAnimationFrame: fn => { rafs2.push(fn); return rafs2.length; }, cancelAnimationFrame() {} },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  const first = ask2(step, 'room-A');
  assert.equal(drafts2['room-A'], `원문  \n\n${first.text}`, 'trailing spaces and blank lines preserved');

  // Rapid repeat click must not duplicate prefix
  ask2(step, 'room-A');
  assert.equal(drafts2['room-A'], `원문  \n\n${first.text}`, 'repeat click must not duplicate prompt');

  // Flush rAF -> composer synced and focused
  const pending1 = rafs2.splice(0);
  pending1.at(-1)?.();
  assert.equal(composerA.value, drafts2['room-A'], 'composer synced on rAF');
  assert.equal(composerA.focused, true);

  // User types before next ask's rAF fires -> rAF must NOT clobber the new typing
  const step2 = { id: 's2', stepNumber: 2, targetCardId: 'card-B', cardTitle: 'Card B', label: 'B', note: '다음' };
  ask2(step2, 'room-A');
  composerA.value += '추가 입력';
  drafts2['room-A'] = composerA.value;
  rafs2.splice(0).at(-1)?.();
  assert.equal(composerA.value, `원문  \n\n${first.text}추가 입력`, 'rAF must not overwrite user typing');
});
