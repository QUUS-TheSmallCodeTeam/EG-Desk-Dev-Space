// Round 20261220 lane/merge-brief: regression tests for rev-merge-brief-3 findings
// (Probe A/B draftRailSearchAsk focus & guards, Probe C onContinueInChat empty tid,
// Probe D/E/E2 VisualBriefHost checklist ABA/double-fail/itemId, Probe F empty flow sibling,
// Probe G2a/G2b spotlight explicit cardId, Probe H Map null value fallback).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as BriefingState from '../overlay/resources/EGDeskBriefingState.sys.mjs';
import * as BriefRenderer from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import { readSurfaceSource } from './egdesk-surface-source.mjs';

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

test('Probe A/B: draftRailSearchAsk focuses composer from rail search input and blocks room switch or hidden composer', () => {
  const src = extractBraceBlock('  function draftRailSearchAsk(threadId, text) {');

  // Probe A: activeElement is .egd-rail-search-input (closed search panel) -> must focus composer
  const draftsA = { t1: '' };
  const railInput = {
    tagName: 'INPUT',
    className: 'egd-rail-search-input',
    classList: { contains: c => c === 'egd-rail-search-input' },
  };
  let focusedA = false;
  const composerA = {
    dataset: { threadId: 't1' },
    disabled: false,
    hidden: false,
    isConnected: true,
    value: '',
    focus() { focusedA = true; },
    setSelectionRange() {},
    dispatchEvent() {},
  };
  const fnA = vm.runInNewContext(`${src}\ndraftRailSearchAsk`, {
    state: {
      railSearch: { open: false },
      codex: { activeThreadId: 't1', threadDrafts: draftsA },
      codexBridge: { setDraft(v, tid) { draftsA[tid] = v; composerA.value = v; } },
    },
    RailSearchView: { mergeAskDraft: (a, b) => (a ? `${a}\n${b}` : b) },
    getCodexThreadById: () => ({ id: 't1' }),
    getCodexThreadDraft: (cx, tid) => cx.threadDrafts[tid] || '',
    openCodexThreadFromRailSearch: () => true,
    boardNotice: () => {},
    document: { querySelectorAll: () => [composerA], activeElement: railInput },
    window: { requestAnimationFrame: fn => fn() },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  assert.equal(fnA('t1', 'hello'), true);
  assert.equal(focusedA, true, 'Probe A: normal rail search ask must focus composer');

  // Probe B1: user switched to t2 before rAF -> must not focus t1 composer
  const draftsB = { t1: '' };
  const rafsB = [];
  const codexB = { activeThreadId: 't1', threadDrafts: draftsB };
  let focusedB = false;
  const composerB = {
    dataset: { threadId: 't1' },
    disabled: false,
    hidden: false,
    isConnected: true,
    value: '',
    focus() { focusedB = true; },
    setSelectionRange() {},
    dispatchEvent() {},
  };
  const fnB = vm.runInNewContext(`${src}\ndraftRailSearchAsk`, {
    state: {
      railSearch: { open: false },
      codex: codexB,
      codexBridge: { setDraft(v, tid) { draftsB[tid] = v; composerB.value = v; } },
    },
    RailSearchView: { mergeAskDraft: (a, b) => (a ? `${a}\n${b}` : b) },
    getCodexThreadById: () => ({ id: 't1' }),
    getCodexThreadDraft: (cx, tid) => cx.threadDrafts[tid] || '',
    openCodexThreadFromRailSearch: () => true,
    boardNotice: () => {},
    document: { querySelectorAll: () => [composerB], activeElement: null },
    window: { requestAnimationFrame: fn => rafsB.push(fn) },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  assert.equal(fnB('t1', 'ask'), true);
  codexB.activeThreadId = 't2';
  rafsB.forEach(fn => fn());
  assert.equal(focusedB, false, 'Probe B1: must not focus t1 after switching to t2');

  // Probe B2: composer becomes hidden before rAF -> must not focus hidden composer
  focusedB = false;
  codexB.activeThreadId = 't1';
  assert.equal(fnB('t1', 'ask2'), true);
  composerB.hidden = true;
  rafsB.splice(0).forEach(fn => fn());
  assert.equal(focusedB, false, 'Probe B2: must not focus hidden composer');
});

test('Probe C: onContinueInChat rejects stale room-b composer even when activeThreadId stays empty', () => {
  const src = extractBraceBlock('      onContinueInChat: (brief, prompt) => {');
  let focused = false;
  const staleInput = {
    disabled: false,
    hidden: false,
    isConnected: true,
    dataset: { threadId: 'room-b' },
    value: 'room-b draft',
    focus() { focused = true; },
    setSelectionRange() {},
  };
  const obj = vm.runInNewContext(`({ ${src} })`, {
    state: { codex: { activeThreadId: '', chatCardEntityId: 'chat-1' } },
    visualBriefHostInstance: { askAboutBrief: () => true },
    deskVisualBriefHost: () => null,
    syncSideDockTriggers: () => {},
    window: { requestAnimationFrame: fn => fn() },
    document: {
      activeElement: null,
      getElementById: id => id === 'chat-1' ? { querySelector: () => staleInput } : null,
    },
  });
  assert.equal(obj.onContinueInChat({ id: 'b1' }, '질문'), true);
  assert.equal(focused, false, 'Probe C: must not focus room-b composer when activeThreadId is empty');
});

test('Probe D/E/E2: VisualBriefHost.updateChecklist handles A-B-A race, double failure, and itemId mismatch', async () => {
  // Probe D: A-B-A race (done -> todo(fail late) -> done(ok) -> todo(ok))
  const resD = [];
  const evD = [];
  const hostD = createVisualBriefHost({
    enabled: true,
    onChecklistChange: ev => evD.push(ev.status),
    fetchJson: () => new Promise(resolve => resD.push(resolve)),
  });
  hostD.present({
    id: 'b-d',
    title: 'D',
    blocks: [{ id: 'c1', type: 'checklist', title: 'L', items: [{ id: 'it-1', label: '1', status: 'done' }] }],
  });
  const pA = hostD.updateChecklist({ briefId: 'b-d', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'todo' });
  const pB = hostD.updateChecklist({ briefId: 'b-d', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'done' });
  const pC = hostD.updateChecklist({ briefId: 'b-d', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'todo' });
  resD[1]({ ok: true });
  await pB;
  resD[2]({ ok: true });
  await pC;
  resD[0]({ ok: false });
  await pA;
  assert.equal(hostD.getActive().blocks[0].items[0].status, 'todo', 'Probe D: stale A failure must not revert succeeded C');
  assert.deepEqual(evD, ['todo', 'done', 'todo']);

  // Probe E: double failure (todo -> done(fail) -> blocked(fail)) must roll back to confirmed 'todo'
  const resE = [];
  const evE = [];
  const hostE = createVisualBriefHost({
    enabled: true,
    onChecklistChange: ev => evE.push(ev.status),
    fetchJson: () => new Promise(resolve => resE.push(resolve)),
  });
  hostE.present({
    id: 'b-e',
    title: 'E',
    blocks: [{ id: 'c1', type: 'checklist', title: 'L', items: [{ id: 'it-1', label: '1', status: 'todo' }] }],
  });
  const eA = hostE.updateChecklist({ briefId: 'b-e', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'done' });
  const eB = hostE.updateChecklist({ briefId: 'b-e', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'blocked' });
  resE[0]({ ok: false });
  await eA;
  resE[1]({ ok: false });
  await eB;
  assert.equal(hostE.getActive().blocks[0].items[0].status, 'todo', 'Probe E: double failure must restore confirmed todo');
  assert.equal(evE.at(-1), 'todo');

  // Probe E2: itemId mismatch at itemIndex 0 must reject without mutating wrong item
  let fetchCalled = 0;
  const hostE2 = createVisualBriefHost({
    enabled: true,
    fetchJson: async () => { fetchCalled++; return { ok: true }; },
  });
  hostE2.present({
    id: 'b-e2',
    title: 'E2',
    blocks: [{
      id: 'c1',
      type: 'checklist',
      title: 'L',
      items: [
        { id: 'it-b', label: 'B', status: 'todo' },
        { id: 'it-a', label: 'A', status: 'todo' },
      ],
    }],
  });
  const okE2 = await hostE2.updateChecklist({ briefId: 'b-e2', blockId: 'c1', itemIndex: 0, itemId: 'it-a', status: 'done' });
  assert.equal(okE2, false, 'Probe E2: itemId mismatch must be rejected');
  assert.equal(fetchCalled, 0);
  assert.equal(hostE2.getActive().blocks[0].items[0].status, 'todo');
});

test('Probe F: empty flow sibling f-2 does not steal explicit sub-node note from flow f', () => {
  const html = BriefRenderer.briefToStandaloneHtml({
    id: 'b1',
    title: 'F',
    blocks: [
      { id: 'f', type: 'flow', nodes: [{ id: '2-a', label: 'NodeA' }] },
      { id: 'f-2', type: 'flow', title: 'EmptyFlow', nodes: [] },
    ],
    userNotes: [{ nodeId: 'sb-b1-f-2-a', text: 'NOTE_PROBE_F' }],
  });
  assert.ok(html.indexOf('NOTE_PROBE_F') > html.indexOf('NodeA'));
  assert.ok(html.indexOf('NOTE_PROBE_F') < html.indexOf('EmptyFlow'), 'Probe F: note must render inside flow f before empty flow f-2');
});

test('Probe G2a/G2b: spotlight and spotlightSpatialBriefTarget do not rebind explicit cardId to same-title card', () => {
  const cardY = { id: 'card-y', dataset: { title: 'Shared Title' }, getAttribute: () => null };
  let focused = null;
  const host = createVisualBriefHost({
    enabled: true,
    listCanvasCards: () => [cardY],
    getCardGeometry: () => ({ x: 100, y: 100, width: 300, height: 200 }),
    focusCard: c => { focused = c.id; },
    onAction: () => false,
  });
  const okG2a = host.spotlight({ cardId: 'card-x', titleMatch: 'Shared Title' });
  assert.equal(okG2a, false, 'Probe G2a: spotlight must not match same-title card-y when card-x is explicit');
  assert.equal(focused, null);

  const src = extractBraceBlock('  function spotlightSpatialBriefTarget(cardRef, node = null) {');
  let focusedG2b = null;
  const fnG2b = vm.runInNewContext(`${src}\nspotlightSpatialBriefTarget`, {
    collectOpenCardsForSpatialBrief: () => [{ id: 'card-y', title: 'Shared Title', geometry: { x: 10, y: 10, width: 200, height: 100 }, element: cardY }],
    BriefSpatialCanvas: {
      resolveBriefTargetCard: (ref, cards) => cards.find(c => c.id === ref.cardId || c.title === ref.titleMatch) || null,
    },
    findEntityFrameForPreziBrief: () => null,
    visualBriefHostInstance: { spotlight: () => false },
    deskVisualBriefHost: () => null,
    focusCanvasCard: c => { focusedG2b = c.id; },
    revealOpenCanvasCard: () => {},
  });
  const okG2b = fnG2b({ cardId: 'card-x', label: 'Shared Title' });
  assert.equal(okG2b, false, 'Probe G2b: spotlightSpatialBriefTarget must not focus same-title card-y');
  assert.equal(focusedG2b, null);
});

test('Probe H: briefingInputsForRefs falls back to ref.sourceIds when cross-realm Map stores non-array null', () => {
  const inputs = [
    { sourceId: 's1', kind: 'page' },
    { sourceId: 's2', kind: 'page' },
  ];
  const refs = [{ briefingId: 'b1', stepId: 'st1', commentId: 'c1', sourceIds: ['s1'] }];
  const messages = [{
    role: 'assistant',
    briefing: {
      id: 'b1',
      steps: [{ id: 'st1', targets: [{ sourceId: 's1' }, { sourceId: 's2' }] }],
    },
  }];
  const crossRealmMap = vm.runInNewContext('new Map([["c1", null]])');
  const out = BriefingState.briefingInputsForRefs(inputs, refs, messages, { commentSourcesById: crossRealmMap });
  assert.deepEqual(out.map(i => i.sourceId), ['s1']);
});
