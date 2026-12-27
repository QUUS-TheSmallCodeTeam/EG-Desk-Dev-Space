// Round 20261220 lane/merge-brief: regression tests for rev-merge-brief and rev-merge-brief-2 findings
// (F1 cross-realm Map, F9 ErrorText routing, F3/G1-G3 HTTP PERSIST_FAILED 500, E1/E2/F6 renderer note matching,
// F7/F2 spatial explicitCardId, F5/H5 checklist null & concurrent rollback, F8/A1/A2/F11 composer guards, C1 null step).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import * as BriefingState from '../overlay/resources/EGDeskBriefingState.sys.mjs';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as BriefRenderer from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import * as SpatialCanvas from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import * as ErrorText from '../overlay/resources/EGDeskErrorText.sys.mjs';
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs';
import { createVisualBriefHttpHandler } from '../helper/egdesk-brief-http.mjs';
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

test('F1: briefingInputsForRefs recognizes cross-realm Map from another global', () => {
  const inputs = [
    { sourceId: 's1', kind: 'page' },
    { sourceId: 's2', kind: 'page' },
  ];
  const refs = [{ briefingId: 'b1', stepId: 'st1', commentId: 'c1' }];
  const messages = [{
    role: 'assistant',
    briefing: {
      id: 'b1',
      steps: [{ id: 'st1', targets: [{ sourceId: 's1' }, { sourceId: 's2' }] }],
    },
  }];
  const crossRealmMap = vm.runInNewContext('new Map([["c1", ["s1"]]])');
  assert.equal(crossRealmMap instanceof Map, false, 'precondition: cross-realm Map fails instanceof');
  const out = BriefingState.briefingInputsForRefs(inputs, refs, messages, { commentSourcesById: crossRealmMap });
  assert.deepEqual(out.map(i => i.sourceId), ['s1']);
});

test('F9: onSaveAsMemo routes thrown error objects through ErrorText without exposing [object Object]', () => {
  const src = extractBraceBlock('      onSaveAsMemo: (markdown) => {');
  const notices = [];
  const baseCtx = {
    computeFreeMemoPoint: () => ({ x: 100, y: 100 }),
    document: { activeElement: null, body: {}, getElementById: () => null },
    state: { activeEntityId: null, cardFullscreen: null },
    setActiveEntity: () => {},
    markAgendaDirty: () => {},
    boardNotice: msg => notices.push(msg),
    ErrorText,
  };
  const h1 = vm.runInNewContext(`({ ${src} })`, {
    ...baseCtx,
    spawnMemoCard: () => { throw { message: '[object Object]', code: 'E_MEMO_LIMIT' }; },
  });
  assert.equal(h1.onSaveAsMemo('# T\n\nbody'), false);
  assert.doesNotMatch(notices[0], /\[object Object\]/);
  assert.match(notices[0], /E_MEMO_LIMIT|브리프를 메모 카드로 저장하지 못했습니다/);

  const h2 = vm.runInNewContext(`({ ${src} })`, {
    ...baseCtx,
    spawnMemoCard: () => { throw { code: 'E_MEMO_LIMIT' }; },
  });
  assert.equal(h2.onSaveAsMemo('# T\n\nbody'), false);
  assert.match(notices[1], /E_MEMO_LIMIT/);
});

test('F3/G1-G3: egdesk-brief-http returns 500 PERSIST_FAILED on every mutating route when disk write fails', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-brief-f3-'));
  const store = createVisualBriefStore({ dataDir: tmpDir });
  const filePath = store.filePath;
  assert.ok(filePath, 'store.filePath must be configured');
  const seeded = store.present({
    id: 'b-http',
    title: 'HTTP Test',
    blocks: [
      { id: 'c1', type: 'checklist', title: 'List', items: [{ id: 'it-1', label: 'A', status: 'todo' }] },
      { id: 'a1', type: 'approval-receipt', requestId: 'req-1', headline: 'Approve action', targetLabel: 'Target', previewLines: ['line 1'], status: 'pending' },
      { id: 'user-note-1', type: 'callout', title: 'User Note', body: 'note body' },
    ],
  });
  assert.equal(seeded.ok, true);

  let server;
  const blockerDir = `${filePath}.dir`;
  try {
    let handler = null;
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const handled = await handler(req, res, url);
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    handler = createVisualBriefHttpHandler({
      store,
      port,
      enabled: true,
      broadcast: () => {},
    });

    const post = (route, body, method = 'POST') => new Promise((resolve, reject) => {
      const data = body === undefined ? '' : JSON.stringify(body);
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: route,
        method,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) },
      }, res => {
        let buf = '';
        res.on('data', chunk => { buf += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, json: buf ? JSON.parse(buf) : null }));
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });

    // Replace backing file with a directory to force atomic write failure on persistToDisk()
    if (fs.existsSync(filePath)) fs.renameSync(filePath, blockerDir);
    fs.mkdirSync(filePath);

    const routes = [
      ['present', '/v1/brief/present', { id: 'b-new', title: 'New', blocks: [{ id: 'p1', type: 'callout', body: 'hi' }] }, 'POST'],
      ['update', '/v1/brief/b-http/update', { title: 'Updated' }, 'POST'],
      ['checklist', '/v1/brief/b-http/checklist', { blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'done' }, 'POST'],
      ['approval', '/v1/brief/b-http/approval', { blockId: 'a1', requestId: 'req-1', decision: 'approved' }, 'POST'],
      ['note-upsert', '/v1/brief/b-http/note', { blockId: 'c1', blockIndex: 0, text: 'memo' }, 'POST'],
      ['note-add-card', '/v1/brief/b-http/note', { action: 'add-card', title: 'T', body: 'B' }, 'POST'],
      ['note-remove-card', '/v1/brief/b-http/note', { action: 'remove-card', blockId: 'user-note-1' }, 'POST'],
      ['dismiss', '/v1/brief/b-http/dismiss', {}, 'POST'],
      ['delete', '/v1/brief/b-http', undefined, 'DELETE'],
    ];

    for (const [name, route, body, method] of routes) {
      const res = await post(route, body, method);
      assert.equal(res.status, 500, `${name} should return 500 on persist failure, got ${res.status} (${JSON.stringify(res.json)})`);
      assert.equal(res.json?.code, 'PERSIST_FAILED', `${name} should return PERSIST_FAILED`);
    }
    assert.ok(store.get('b-http'), 'brief must remain intact in memory after failed dismiss/delete');

    // Genuine missing brief still returns 404
    const missing = await post('/v1/brief/no-such-id/dismiss', {}, 'POST');
    assert.equal(missing.status, 404);
    assert.equal(missing.json?.code, 'BRIEF_NOT_FOUND');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('E1/E2/F6: briefToStandaloneHtml keeps flow sub-node notes with flow block and avoids sibling duplicate', () => {
  // E1: non-flow sibling f-2 must not steal flow f's sub-node 2-step0
  const htmlE1 = BriefRenderer.briefToStandaloneHtml({
    id: 'b1',
    title: 'E1',
    blocks: [
      { id: 'f', type: 'flow', nodes: [{ id: '2-step0', label: 'Step0' }] },
      { id: 'f-2', type: 'callout', title: 'Callout', body: 'other' },
    ],
    userNotes: [{ nodeId: 'sb-b1-f-2-step0', text: 'NOTE_E1' }],
  });
  assert.ok(htmlE1.indexOf('NOTE_E1') > htmlE1.indexOf('Step0'));
  assert.ok(htmlE1.indexOf('NOTE_E1') < htmlE1.indexOf('Callout'), 'E1 note must render inside flow f before callout f-2');

  // E2: flow sibling f-2 without node 'a' must not steal flow f's sub-node 2-a
  const htmlE2 = BriefRenderer.briefToStandaloneHtml({
    id: 'b1',
    title: 'E2',
    blocks: [
      { id: 'f', type: 'flow', nodes: [{ id: '2-a', label: 'NodeA' }] },
      { id: 'f-2', type: 'flow', nodes: [{ id: 'x', label: 'NodeX' }, { id: 'y', label: 'NodeY' }] },
    ],
    userNotes: [{ nodeId: 'sb-b1-f-2-a', text: 'NOTE_E2' }],
  });
  assert.ok(htmlE2.indexOf('NOTE_E2') > htmlE2.indexOf('NodeA'));
  assert.ok(htmlE2.indexOf('NOTE_E2') < htmlE2.indexOf('NodeX'), 'E2 note must render inside flow f before flow f-2');

  // F6: exactNodeId collision between flow f's node n1 and sibling callout f-n1 with explicit blockId='f'
  const htmlF6 = BriefRenderer.briefToStandaloneHtml({
    id: 'b1',
    title: 'F6',
    blocks: [
      { id: 'f', type: 'flow', nodes: [{ id: 'n1', label: 'FlowN1' }] },
      { id: 'f-n1', type: 'callout', title: 'SibN1', body: 'body' },
    ],
    userNotes: [{ nodeId: 'sb-b1-f-n1', blockId: 'f', text: 'NOTE_F6_UNIQUE' }],
  });
  const count = htmlF6.split('NOTE_F6_UNIQUE').length - 1;
  assert.equal(count, 1, `F6 note must render exactly once, got ${count}`);
});

test('F7/F2: SpatialCanvas never rebinds explicit cardId ref to a same-title open card', () => {
  const plan = SpatialCanvas.projectBriefToSpatialPlan({
    id: 'b-sp',
    title: 'Spatial',
    blocks: [{
      id: 'f1',
      type: 'flow',
      nodes: [{
        id: 'n1',
        label: 'Start',
        cardRef: { cardId: 'card-x', titleMatch: 'Shared Title' },
      }],
    }],
  }, {
    openCanvasCards: [{
      id: 'card-y',
      title: 'Shared Title',
      geometry: { x: 400, y: 120, width: 320, height: 220 },
    }],
  });
  const refEdges = plan.edges.filter(e => e.kind === 'card-ref');
  assert.equal(refEdges.length, 0, `explicit card-x must not bind to same-title card-y: ${JSON.stringify(refEdges)}`);

  const spSrc = fs.readFileSync(new URL('../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs', import.meta.url), 'utf8');
  const attachStart = spSrc.indexOf('function attachExternalCardRef(');
  assert.ok(attachStart >= 0, 'attachExternalCardRef must exist');
  const attachSlice = spSrc.slice(attachStart, attachStart + 2500);
  assert.match(attachSlice, /typeof cardRef\?\.cardId === 'string' && cardRef\.cardId\s*\?\s*openCards\.find/, 'attachExternalCardRef must guard explicit cardId against title fallback');
});

test('F5/H5: VisualBriefHost.updateChecklist fails on null response and avoids stale rollback overwrite', async () => {
  const brief = {
    id: 'b-chk',
    title: 'Checklist',
    blocks: [{
      id: 'c1',
      type: 'checklist',
      title: 'List',
      items: [{ id: 'it-1', label: 'Item 1', status: 'done' }],
    }],
  };

  // (a) fetchJson returns null -> must return false and roll back to 'done'
  const eventsNull = [];
  const hostNull = createVisualBriefHost({
    enabled: true,
    onChecklistChange: ev => eventsNull.push(ev.status),
    fetchJson: async () => null,
  });
  hostNull.present(brief);
  const okNull = await hostNull.updateChecklist({ briefId: 'b-chk', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'blocked' });
  assert.equal(okNull, false, 'null fetchJson response must be treated as failure');
  assert.equal(hostNull.getActive().blocks[0].items[0].status, 'done');
  assert.deepEqual(eventsNull, ['blocked', 'done']);

  // (b) Slow failing A (done->blocked) must not overwrite fast succeeding B (blocked->skipped)
  const resolvers = [];
  const eventsRace = [];
  const hostRace = createVisualBriefHost({
    enabled: true,
    onChecklistChange: ev => eventsRace.push(ev.status),
    fetchJson: () => new Promise(resolve => resolvers.push(resolve)),
  });
  hostRace.present({
    ...brief,
    blocks: [{ id: 'c1', type: 'checklist', title: 'List', items: [{ id: 'it-1', label: 'Item 1', status: 'done' }] }],
  });
  const pA = hostRace.updateChecklist({ briefId: 'b-chk', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'blocked' });
  const pB = hostRace.updateChecklist({ briefId: 'b-chk', blockId: 'c1', itemIndex: 0, itemId: 'it-1', status: 'skipped' });
  resolvers[1]({ ok: true });
  assert.equal(await pB, true);
  resolvers[0]({ ok: false });
  assert.equal(await pA, false);
  assert.equal(hostRace.getActive().blocks[0].items[0].status, 'skipped', 'stale failure must not revert newer success');
  assert.deepEqual(eventsRace, ['blocked', 'skipped']);
});

test('F8: onContinueInChat does not steal focus when initial activeThreadId is empty and room changes before rAF', () => {
  const src = extractBraceBlock('      onContinueInChat: (brief, prompt) => {');
  const rafs = [];
  const codex = { activeThreadId: '', chatCardEntityId: 'chat-1' };
  let focused = false;
  const roomBInput = {
    disabled: false,
    hidden: false,
    isConnected: true,
    dataset: { threadId: 'room-b' },
    value: 'room-b draft',
    focus() { focused = true; },
    setSelectionRange() {},
  };
  const obj = vm.runInNewContext(`({ ${src} })`, {
    state: { codex },
    visualBriefHostInstance: { askAboutBrief: () => true },
    deskVisualBriefHost: () => null,
    syncSideDockTriggers: () => {},
    window: { requestAnimationFrame: fn => rafs.push(fn) },
    document: {
      activeElement: null,
      getElementById: id => id === 'chat-1' ? { querySelector: () => roomBInput } : null,
    },
  });
  assert.equal(obj.onContinueInChat({ id: 'b1' }, '질문'), true);
  codex.activeThreadId = 'room-b';
  rafs.forEach(fn => fn());
  assert.equal(focused, false, 'must not focus room-b when started with empty activeThreadId');
});

test('A1/A2: onAskAboutBrief blocks stale room-b composer when startThreadId is empty and returns false when composing', () => {
  const src = extractBraceBlock('      onAskAboutBrief: (brief, prompt) => {');

  // A1: empty startThreadId + empty activeThreadId must reject composer tagged room-b
  const staleComposer = {
    dataset: { threadId: 'room-b' },
    disabled: false,
    hidden: false,
    isConnected: true,
    value: 'B방 초안',
    focus() {},
    setSelectionRange() {},
    dispatchEvent() {},
  };
  const timers = [];
  const objA1 = vm.runInNewContext(`({ ${src} })`, {
    state: { codex: { activeThreadId: '', chatCardEntityId: 'chat-1' }, cardFullscreen: null },
    document: {
      activeElement: null,
      getElementById: id => id === 'chat-1' ? { isConnected: true, querySelector: () => staleComposer } : null,
    },
    window: {
      requestAnimationFrame: fn => fn(),
      setTimeout: fn => timers.push(fn),
    },
    sideDockInstance: null,
    visualBriefHostInstance: null,
    focusCanvasCard: () => {},
    revealOpenCanvasCard: () => {},
    spawnCodexChatCard: () => null,
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  objA1.onAskAboutBrief({ id: 'b1' }, '질문');
  timers.forEach(fn => fn());
  assert.equal(staleComposer.value, 'B방 초안', 'must not inject into stale room-b composer');

  // A2: composing composer returns false
  const composingComposer = {
    dataset: { threadId: 'room-a' },
    disabled: false,
    hidden: false,
    isConnected: true,
    _egdComposing: true,
    value: '조합중',
    focus() {},
    setSelectionRange() {},
    dispatchEvent() {},
  };
  const objA2 = vm.runInNewContext(`({ ${src} })`, {
    state: { codex: { activeThreadId: 'room-a', chatCardEntityId: 'chat-1' }, cardFullscreen: null },
    document: {
      activeElement: composingComposer,
      getElementById: id => id === 'chat-1' ? { isConnected: true, querySelector: () => composingComposer } : null,
    },
    window: { requestAnimationFrame: fn => fn(), setTimeout: () => {} },
    sideDockInstance: null,
    visualBriefHostInstance: null,
    focusCanvasCard: () => {},
    revealOpenCanvasCard: () => {},
    spawnCodexChatCard: () => null,
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  assert.equal(objA2.onAskAboutBrief({ id: 'b1' }, '질문'), false, 'must return false when dropped due to active composition');
  assert.equal(composingComposer.value, '조합중');
});

test('F11: draftRailSearchAsk avoids mutating composing composer and syncs non-composing mounted composer', () => {
  const src = extractBraceBlock('  function draftRailSearchAsk(threadId, text) {');
  const drafts = { t1: '기존' };
  const dispatched = [];
  const composingInput = {
    dataset: { threadId: 't1' },
    disabled: false,
    isConnected: true,
    _egdComposing: true,
    value: '조합중',
    focus() {},
    setSelectionRange() {},
    dispatchEvent(ev) { dispatched.push(ev.type); },
  };
  const fnComposing = vm.runInNewContext(`${src}\ndraftRailSearchAsk`, {
    state: {
      codex: { activeThreadId: 't1', threadDrafts: drafts },
      codexBridge: { setDraft(v, tid) { drafts[tid] = v; } },
    },
    RailSearchView: { mergeAskDraft: (a, b) => (a ? `${a}\n${b}` : b) },
    getCodexThreadById: () => ({ id: 't1' }),
    getCodexThreadDraft: (cx, tid) => cx.threadDrafts[tid] || '',
    openCodexThreadFromRailSearch: () => true,
    boardNotice: () => {},
    document: { querySelectorAll: () => [composingInput], activeElement: composingInput },
    window: { requestAnimationFrame: fn => fn() },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  assert.equal(fnComposing('t1', '추가'), false);
  assert.equal(drafts.t1, '기존', 'must not desync internal draft while composing');
  assert.equal(composingInput.value, '조합중');

  const liveInput = {
    ...composingInput,
    _egdComposing: false,
    value: '기존',
  };
  const fnLive = vm.runInNewContext(`${src}\ndraftRailSearchAsk`, {
    state: {
      codex: { activeThreadId: 't1', threadDrafts: drafts },
      codexBridge: { setDraft(v, tid) { drafts[tid] = v; } },
    },
    RailSearchView: { mergeAskDraft: (a, b) => (a ? `${a}\n${b}` : b) },
    getCodexThreadById: () => ({ id: 't1' }),
    getCodexThreadDraft: (cx, tid) => cx.threadDrafts[tid] || '',
    openCodexThreadFromRailSearch: () => true,
    boardNotice: () => {},
    document: { querySelectorAll: () => [liveInput], activeElement: null },
    window: { requestAnimationFrame: fn => fn() },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
  });
  assert.equal(fnLive('t1', '추가'), true);
  assert.equal(drafts.t1, '기존\n추가');
  assert.equal(liveInput.value, '기존\n추가');
  assert.deepEqual(dispatched, ['input']);
});

test('C1: selectBriefingFlowStep handles steps containing null without throwing', () => {
  const base = BriefingFlow.createIdleBriefingFlowState();
  const out = BriefingFlow.selectBriefingFlowStep(base, 0, { steps: [null] });
  assert.equal(out.state.status, 'idle');
  assert.equal(out.targetCamera, null);
  assert.equal(out.durationMs, 0);
});
