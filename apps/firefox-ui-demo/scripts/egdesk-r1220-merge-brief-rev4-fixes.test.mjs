// Round 20261220 lane/merge-brief: regression tests for rev-merge-brief-4 findings
// (Probe 3A empty flow sibling duplicate render, Probe 2A out-of-order checklist resync,
// Probe 2B out-of-range itemIndex phantom event, Probe 1A empty activeThreadId in draftRailSearchAsk,
// Probe 1B/1E/onAskAboutBrief XHTML lowercase tagName focus guards).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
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

test('Probe 3A: briefToStandaloneHtml renders explicit sub-node note exactly once when empty flow sibling f-2 exists', () => {
  const html = BriefRenderer.briefToStandaloneHtml({
    id: 'b1',
    title: 'F',
    blocks: [
      { id: 'f', type: 'flow', nodes: [{ id: '2-a', label: 'NodeA' }] },
      { id: 'f-2', type: 'flow', title: 'EmptyFlow', nodes: [] },
    ],
    userNotes: [{ nodeId: 'sb-b1-f-2-a', text: 'NOTE_PROBE_F' }],
  });
  const count = (html.match(/NOTE_PROBE_F/g) || []).length;
  assert.equal(count, 1, `Probe 3A: NOTE_PROBE_F must render once, got ${count}`);
  assert.ok(html.indexOf('NOTE_PROBE_F') > html.indexOf('NodeA'));
  assert.ok(html.indexOf('NOTE_PROBE_F') < html.indexOf('EmptyFlow'));
});

test('Probe 2A: VisualBriefHost.updateChecklist resyncs confirmed status when earlier request succeeds after later failure', async () => {
  const resolvers = [];
  const events = [];
  const host = createVisualBriefHost({
    enabled: true,
    onChecklistChange: ev => events.push(ev.status),
    fetchJson: () => new Promise(resolve => resolvers.push(resolve)),
  });
  host.present({
    id: 'b-2a',
    title: '2A',
    blocks: [{ id: 'c1', type: 'checklist', title: 'L', items: [{ id: 'it-1', label: '1', status: 'todo' }] }],
  });
  const p1 = host.updateChecklist({ briefId: 'b-2a', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'done' });
  const p2 = host.updateChecklist({ briefId: 'b-2a', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'blocked' });
  resolvers[1]({ ok: false });
  assert.equal(await p2, false);
  assert.equal(host.getActive().blocks[0].items[0].status, 'todo');
  resolvers[0]({ ok: true });
  assert.equal(await p1, true);
  assert.equal(host.getActive().blocks[0].items[0].status, 'done', 'Probe 2A: cache must resync to succeeded done');
  assert.equal(events.at(-1), 'done', 'Probe 2A: onChecklistChange must emit done resync');
});

test('Probe 2B: VisualBriefHost.updateChecklist rejects out-of-range itemIndex on cached block without phantom event', async () => {
  let fetchCalled = 0;
  const events = [];
  const host = createVisualBriefHost({
    enabled: true,
    onChecklistChange: ev => events.push(ev.status),
    fetchJson: async () => { fetchCalled++; return { ok: false }; },
  });
  host.present({
    id: 'b-2b',
    title: '2B',
    blocks: [{ id: 'c1', type: 'checklist', title: 'L', items: [{ id: 'it-a', label: 'A', status: 'todo' }] }],
  });
  const ok = await host.updateChecklist({ briefId: 'b-2b', blockId: 'c1', itemIndex: 5, itemId: 'it-a', status: 'done' });
  assert.equal(ok, false, 'Probe 2B: out-of-range itemIndex must be rejected');
  assert.equal(fetchCalled, 0, 'Probe 2B: must not POST invalid itemIndex');
  assert.equal(events.length, 0, 'Probe 2B: must not emit phantom optimistic event');
});

test('Probe 1A/1B: draftRailSearchAsk blocks focus when activeThreadId clears or activeElement is lowercase XHTML input', () => {
  const src = extractBraceBlock('  function draftRailSearchAsk(threadId, text) {');

  // Probe 1A: activeThreadId cleared before rAF -> must not focus
  const draftsA = { t1: '' };
  const rafsA = [];
  const codexA = { activeThreadId: 't1', threadDrafts: draftsA };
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
      codex: codexA,
      codexBridge: { setDraft(v, tid) { draftsA[tid] = v; composerA.value = v; } },
    },
    RailSearchView: { mergeAskDraft: (a, b) => (a ? `${a}\n${b}` : b) },
    getCodexThreadById: () => ({ id: 't1' }),
    getCodexThreadDraft: (cx, tid) => cx.threadDrafts[tid] || '',
    openCodexThreadFromRailSearch: () => true,
    boardNotice: () => {},
    document: { querySelectorAll: () => [composerA], activeElement: null },
    window: { requestAnimationFrame: fn => rafsA.push(fn) },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  assert.equal(fnA('t1', 'hello'), true);
  codexA.activeThreadId = '';
  rafsA.forEach(fn => fn());
  assert.equal(focusedA, false, 'Probe 1A: must not focus when activeThreadId is empty');

  // Probe 1B: lowercase XHTML tagName 'input' (non-rail-search) -> must not steal focus
  const draftsB = { t1: '' };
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
      codex: { activeThreadId: 't1', threadDrafts: draftsB },
      codexBridge: { setDraft(v, tid) { draftsB[tid] = v; composerB.value = v; } },
    },
    RailSearchView: { mergeAskDraft: (a, b) => (a ? `${a}\n${b}` : b) },
    getCodexThreadById: () => ({ id: 't1' }),
    getCodexThreadDraft: (cx, tid) => cx.threadDrafts[tid] || '',
    openCodexThreadFromRailSearch: () => true,
    boardNotice: () => {},
    document: {
      querySelectorAll: () => [composerB],
      activeElement: { tagName: 'input', className: 'other-field' },
    },
    window: { requestAnimationFrame: fn => fn() },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  assert.equal(fnB('t1', 'hello'), true);
  assert.equal(focusedB, false, 'Probe 1B: must not steal focus from lowercase XHTML input');
});

test('Probe 1E & onAskAboutBrief: lowercase XHTML textarea/input blocks focus steal', () => {
  const contSrc = extractBraceBlock('      onContinueInChat: (brief, prompt) => {');
  let focusedCont = false;
  const compCont = {
    disabled: false,
    hidden: false,
    isConnected: true,
    dataset: { threadId: 't1' },
    value: 'draft',
    focus() { focusedCont = true; },
    setSelectionRange() {},
  };
  const contObj = vm.runInNewContext(`({ ${contSrc} })`, {
    state: { codex: { activeThreadId: 't1', chatCardEntityId: 'chat-1' } },
    visualBriefHostInstance: { askAboutBrief: () => true },
    deskVisualBriefHost: () => null,
    syncSideDockTriggers: () => {},
    window: { requestAnimationFrame: fn => fn() },
    document: {
      activeElement: { tagName: 'textarea', isContentEditable: false },
      getElementById: id => id === 'chat-1' ? { querySelector: () => compCont } : null,
    },
  });
  assert.equal(contObj.onContinueInChat({ id: 'b1' }, '질문'), true);
  assert.equal(focusedCont, false, 'Probe 1E: onContinueInChat must respect lowercase textarea');

  const askSrc = extractBraceBlock('      onAskAboutBrief: (brief, prompt) => {');
  let focusedAsk = false;
  const compAsk = {
    disabled: false,
    hidden: false,
    isConnected: true,
    dataset: { threadId: 't1' },
    value: 'draft',
    focus() { focusedAsk = true; },
    setSelectionRange() {},
    dispatchEvent() {},
  };
  const askObj = vm.runInNewContext(`({ ${askSrc} })`, {
    state: { codex: { activeThreadId: 't1', chatCardEntityId: 'chat-1' }, cardFullscreen: null },
    document: {
      activeElement: { tagName: 'input', isContentEditable: false },
      getElementById: id => id === 'chat-1' ? { isConnected: true, querySelector: () => compAsk } : null,
    },
    window: { requestAnimationFrame: fn => fn(), setTimeout: () => {} },
    sideDockInstance: null,
    visualBriefHostInstance: null,
    focusCanvasCard: () => {},
    revealOpenCanvasCard: () => {},
    spawnCodexChatCard: () => null,
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  assert.equal(askObj.onAskAboutBrief({ id: 'b1' }, '질문'), true);
  assert.equal(focusedAsk, false, 'onAskAboutBrief must respect lowercase input');
});
