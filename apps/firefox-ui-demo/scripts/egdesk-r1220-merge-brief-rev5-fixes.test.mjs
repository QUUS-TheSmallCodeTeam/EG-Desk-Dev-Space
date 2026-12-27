// Round 20261220 lane/merge-brief: regression tests for rev-merge-brief-5 findings
// (Probe V1/V1b 3-request checklist desync, Probe V2a/V2b/V2c invalid index/blockId phantom event,
// Probe S1/S3/S4 Firefox XHTML <html:input> localName and hidden composer focus guards).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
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

test('Probe V1/V1b: VisualBriefHost.updateChecklist resyncs after 3-request interleaving (fail3 -> ok1 -> fail2)', async () => {
  for (const useReject of [false, true]) {
    const settled = [];
    const events = [];
    const host = createVisualBriefHost({
      enabled: true,
      onChecklistChange: ev => events.push(ev.status),
      fetchJson: () => new Promise((resolve, reject) => settled.push({ resolve, reject })),
    });
    host.present({
      id: 'b-v1',
      title: 'V1',
      blocks: [{ id: 'c1', type: 'checklist', title: 'L', items: [{ id: 'it-1', label: '1', status: 'todo' }] }],
    });
    const p1 = host.updateChecklist({ briefId: 'b-v1', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'done' });
    const p2 = host.updateChecklist({ briefId: 'b-v1', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'in_progress' });
    const p3 = host.updateChecklist({ briefId: 'b-v1', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'blocked' });
    if (useReject) {
      settled[2].reject(new Error('net 3'));
      assert.equal(await p3, false);
      settled[0].resolve({ ok: true });
      assert.equal(await p1, true);
      settled[1].reject(new Error('net 2'));
      assert.equal(await p2, false);
    } else {
      settled[2].resolve({ ok: false });
      assert.equal(await p3, false);
      settled[0].resolve({ ok: true });
      assert.equal(await p1, true);
      settled[1].resolve({ ok: false });
      assert.equal(await p2, false);
    }
    assert.equal(
      host.getActive().blocks[0].items[0].status,
      'done',
      `Probe V1${useReject ? 'b' : ''}: final status must match server-confirmed done`,
    );
    assert.equal(events.at(-1), 'done');
  }
});

test('Probe V2a/V2b/V2c: VisualBriefHost.updateChecklist rejects negative/float itemIndex and missing blockId without phantom event', async () => {
  const cases = [
    ['V2a', { briefId: 'b-v2', blockId: 'c1', itemIndex: -1, status: 'done' }],
    ['V2b', { briefId: 'b-v2', blockId: 'c1', itemIndex: 0.5, status: 'done' }],
    ['V2c', { briefId: 'b-v2', blockId: 'missing-blk', itemIndex: 0, status: 'done' }],
  ];
  for (const [name, payload] of cases) {
    let fetchCalled = 0;
    const events = [];
    const host = createVisualBriefHost({
      enabled: true,
      onChecklistChange: ev => events.push(ev.status),
      fetchJson: async () => { fetchCalled++; return { ok: false }; },
    });
    host.present({
      id: 'b-v2',
      title: 'V2',
      blocks: [{ id: 'c1', type: 'checklist', title: 'L', items: [{ id: 'it-1', label: '1', status: 'todo' }] }],
    });
    const ok = await host.updateChecklist(payload);
    assert.equal(ok, false, `${name}: must reject invalid target`);
    assert.equal(fetchCalled, 0, `${name}: must not send POST for invalid target`);
    assert.equal(events.length, 0, `${name}: must not emit phantom optimistic event`);
  }
});

test('Probe S1: draftRailSearchAsk, onContinueInChat, and onAskAboutBrief do not steal focus from Firefox html:input', () => {
  const htmlInput = { tagName: 'html:input', localName: 'input', className: 'urlbar-input', isContentEditable: false };

  // draftRailSearchAsk
  const draftSrc = extractBraceBlock('  function draftRailSearchAsk(threadId, text) {');
  let focusedDraft = false;
  const drafts = { t1: '' };
  const cDraft = { dataset: { threadId: 't1' }, disabled: false, hidden: false, isConnected: true, value: '', focus() { focusedDraft = true; }, setSelectionRange() {}, dispatchEvent() {} };
  const fnDraft = vm.runInNewContext(`${draftSrc}\ndraftRailSearchAsk`, {
    state: { railSearch: { open: false }, codex: { activeThreadId: 't1', threadDrafts: drafts }, codexBridge: { setDraft(v, tid) { drafts[tid] = v; cDraft.value = v; } } },
    RailSearchView: { mergeAskDraft: (a, b) => (a ? `${a}\n${b}` : b) },
    getCodexThreadById: () => ({ id: 't1' }),
    getCodexThreadDraft: (cx, tid) => cx.threadDrafts[tid] || '',
    openCodexThreadFromRailSearch: () => true,
    boardNotice: () => {},
    document: { querySelectorAll: () => [cDraft], activeElement: htmlInput },
    window: { requestAnimationFrame: fn => fn() },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  fnDraft('t1', 'hello');
  assert.equal(focusedDraft, false, 'S1: draftRailSearchAsk must respect html:input');

  // onContinueInChat
  const contSrc = extractBraceBlock('      onContinueInChat: (brief, prompt) => {');
  let focusedCont = false;
  const cCont = { dataset: { threadId: 't1' }, disabled: false, hidden: false, isConnected: true, value: 'd', focus() { focusedCont = true; }, setSelectionRange() {} };
  const objCont = vm.runInNewContext(`({ ${contSrc} })`, {
    state: { codex: { activeThreadId: 't1', chatCardEntityId: 'chat-1' } },
    visualBriefHostInstance: { askAboutBrief: () => true },
    deskVisualBriefHost: () => null,
    syncSideDockTriggers: () => {},
    window: { requestAnimationFrame: fn => fn() },
    document: { activeElement: htmlInput, getElementById: () => ({ querySelector: () => cCont }) },
  });
  objCont.onContinueInChat({ id: 'b1' }, '질문');
  assert.equal(focusedCont, false, 'S1: onContinueInChat must respect html:input');

  // onAskAboutBrief
  const askSrc = extractBraceBlock('      onAskAboutBrief: (brief, prompt) => {');
  let focusedAsk = false;
  const cAsk = { dataset: { threadId: 't1' }, disabled: false, hidden: false, isConnected: true, value: 'd', focus() { focusedAsk = true; }, setSelectionRange() {}, dispatchEvent() {} };
  const objAsk = vm.runInNewContext(`({ ${askSrc} })`, {
    state: { codex: { activeThreadId: 't1', chatCardEntityId: 'chat-1' }, cardFullscreen: null },
    document: { activeElement: htmlInput, getElementById: () => ({ isConnected: true, querySelector: () => cAsk }) },
    window: { requestAnimationFrame: fn => fn(), setTimeout: () => {} },
    sideDockInstance: null,
    visualBriefHostInstance: null,
    focusCanvasCard: () => {},
    revealOpenCanvasCard: () => {},
    spawnCodexChatCard: () => null,
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  objAsk.onAskAboutBrief({ id: 'b1' }, '질문');
  assert.equal(focusedAsk, false, 'S1: onAskAboutBrief must respect html:input');
});

test('Probe S3/S4: buildBriefingRequestControl and canvasAnswerBriefingAskStep respect html:input and hidden composer', () => {
  const htmlInput = { tagName: 'html:input', localName: 'input', isContentEditable: false };

  // buildBriefingRequestControl (S3)
  const brSrc = extractBraceBlock('  function buildBriefingRequestControl(thread, message) {');
  let focusedBr = false;
  const draftsBr = { t1: '' };
  const cBr = { dataset: { threadId: 't1' }, disabled: false, hidden: false, isConnected: true, value: '', focus() { focusedBr = true; }, setSelectionRange() {}, dispatchEvent() {} };
  const buildBr = vm.runInNewContext(`${brSrc}\nbuildBriefingRequestControl`, {
    state: { codex: { activeThreadId: 't1', threadDrafts: draftsBr }, codexBridge: { setDraft(v, tid) { draftsBr[tid] = v; cBr.value = v; } } },
    BriefingState: { briefingRequestOffer: () => ({ label: '브리핑 요청', title: 't', text: '요청' }) },
    ChatState: { nativeBindingHeld: () => false },
    RailSearchView: { mergeAskDraft: (a, b) => (a ? `${a}\n${b}` : b) },
    getCodexThreadDraft: (cx, tid) => cx.threadDrafts[tid] || '',
    el: (_tag, props, label) => ({ ...props, label }),
    document: { querySelectorAll: () => [cBr], activeElement: htmlInput },
    window: { requestAnimationFrame: fn => fn() },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  const btn = buildBr({ id: 't1' }, { id: 'm1', role: 'assistant', answerId: 'a1' });
  btn.onclick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(focusedBr, false, 'S3: buildBriefingRequestControl must respect html:input');

  // canvasAnswerBriefingAskStep (S4)
  const askStepSrc = extractBraceBlock('  function canvasAnswerBriefingAskStep(step, threadId) {');
  let focusedStep = false;
  const draftsStep = { t1: '' };
  const cStep = { dataset: { threadId: 't1' }, disabled: false, hidden: false, isConnected: true, value: '', focus() { focusedStep = true; }, setSelectionRange() {}, dispatchEvent() {} };
  const fnStep = vm.runInNewContext(`${askStepSrc}\ncanvasAnswerBriefingAskStep`, {
    canvasAnswerBriefingOn: () => true,
    canvasAnswerBriefingCardPrivateOrSensitive: () => false,
    canvasAnswerBriefingModule: () => ({ buildFollowUpAskDraft: () => ({ text: 'q', mergedDraft: 'q' }) }),
    canvasAnswerBriefingFlow: { threadId: 't1' },
    canvasAnswerBriefingAskRaf: 0,
    state: { codex: { activeThreadId: 't1', threadDrafts: draftsStep, threadDraftRevisions: {} }, codexBridge: { setDraft(v, tid) { draftsStep[tid] = v; } } },
    getCodexThreadDraft: (cx, tid) => cx.threadDrafts[tid] || '',
    document: { getElementById: () => null, querySelectorAll: () => [cStep], activeElement: htmlInput },
    window: { requestAnimationFrame: fn => fn(), cancelAnimationFrame() {} },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  fnStep({ id: 's1', targetCardId: 'card-1', label: 'L' }, 't1');
  assert.equal(focusedStep, false, 'S4: canvasAnswerBriefingAskStep must respect html:input');

  // S4 hidden composer
  focusedStep = false;
  cStep.hidden = true;
  const fnStepHidden = vm.runInNewContext(`${askStepSrc}\ncanvasAnswerBriefingAskStep`, {
    canvasAnswerBriefingOn: () => true,
    canvasAnswerBriefingCardPrivateOrSensitive: () => false,
    canvasAnswerBriefingModule: () => ({ buildFollowUpAskDraft: () => ({ text: 'q', mergedDraft: 'q' }) }),
    canvasAnswerBriefingFlow: { threadId: 't1' },
    canvasAnswerBriefingAskRaf: 0,
    state: { codex: { activeThreadId: 't1', threadDrafts: draftsStep, threadDraftRevisions: {} }, codexBridge: { setDraft(v, tid) { draftsStep[tid] = v; } } },
    getCodexThreadDraft: (cx, tid) => cx.threadDrafts[tid] || '',
    document: { getElementById: () => null, querySelectorAll: () => [cStep], activeElement: null },
    window: { requestAnimationFrame: fn => fn(), cancelAnimationFrame() {} },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  fnStepHidden({ id: 's1', targetCardId: 'card-1', label: 'L' }, 't1');
  assert.equal(focusedStep, false, 'S4: canvasAnswerBriefingAskStep must not focus hidden composer');
});
