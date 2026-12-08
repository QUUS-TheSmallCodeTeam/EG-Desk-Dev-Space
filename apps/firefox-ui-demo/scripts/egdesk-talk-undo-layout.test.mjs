// Acceptance tests for Z-S4 (G2-10, P12): EGDESK_TALK_UNDO_LAYOUT (default off).
// Connects manual card placement undo/redo history (state.canvasLayoutHistory / undoLayout / redoLayout)
// to structured decision-model talk actions without keyword/regex bypasses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as TalkUndoLayout from '../overlay/resources/EGDeskTalkUndoLayout.sys.mjs';
import {
  TALK_UNDO_LAYOUT_QUESTION,
  TALK_UNDO_LAYOUT_TEXT,
  askTalkUndoLayout,
  createTalkUndoLayout,
  talkUndoLayoutInput,
} from '../helper/egdesk-talk-undo-layout.mjs';
import { handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs';
import { EGRESS_SITES } from '../helper/egdesk-decision-egress.mjs';

const surfaceSrc = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const bridgeSrc = readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8');
const httpSrc = readFileSync(new URL('../helper/egdesk-ontology-http.mjs', import.meta.url), 'utf8');
const helperSrc = readFileSync(new URL('../helper/egdesk-talk-undo-layout.mjs', import.meta.url), 'utf8');
const overlaySrc = readFileSync(new URL('../overlay/resources/EGDeskTalkUndoLayout.sys.mjs', import.meta.url), 'utf8');

const BEGIN = '  // EGD-DESIGN-V9-TALKUNDOLAYOUT-JS-BEGIN';
const END = '  // EGD-DESIGN-V9-TALKUNDOLAYOUT-JS-END';
const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) };
const INTENT_URL = new URL('http://127.0.0.1:39218/ontology/talk-undo-layout-intent');

function makeReq(body, method = 'POST', urlPath = '/ontology/talk-undo-layout-intent') {
  const req = Readable.from([Buffer.from(JSON.stringify(body), 'utf8')]);
  req.method = method;
  req.url = urlPath;
  req.headers = {
    host: '127.0.0.1:39218',
    'content-type': 'application/json',
    'x-egdesk-ontology-profile': binding.profileId,
    'x-egdesk-ontology-token': binding.token,
  };
  req.socket = { remoteAddress: '127.0.0.1' };
  return req;
}

function fakeDecisionClient(choice, { confidence = 0.94, second = 0.04, fail = false } = {}) {
  const seen = [];
  const other = choice === 'none' ? 'undo_layout' : 'none';
  return {
    seen,
    async decide(req) {
      seen.push(req);
      if (fail) throw new Error('decision_unreachable');
      return {
        answers: {
          talk_undo_layout_intent: {
            type: 'choice',
            choice,
            confidence,
            probabilities: [
              { value: choice, probability: confidence },
              { value: other, probability: second },
            ],
          },
        },
        usage: { input_tokens: 42 },
      };
    },
  };
}

function extractSection() {
  const a = surfaceSrc.indexOf(BEGIN);
  const b = surfaceSrc.indexOf(END);
  assert.ok(a >= 0 && b > a, 'EGD-DESIGN-V9-TALKUNDOLAYOUT-JS section must exist in eg-desk-surface.uc.js');
  return surfaceSrc.slice(a, b);
}

function extractDecl(section, name) {
  const start = section.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, `function ${name} must exist inside TALKUNDOLAYOUT section`);
  const end = section.indexOf('\n  }', start);
  assert.ok(end > start, `closing brace for ${name}`);
  return section.slice(start, end + 4);
}

function extractApplyHistoryOps() {
  const start = surfaceSrc.indexOf('    const applyHistoryStep = (result, verb) => {');
  const end = surfaceSrc.indexOf('    state.redoCanvasLayout = redoLayout;', start);
  assert.ok(start >= 0 && end > start, 'real applyHistoryStep / undoLayout / redoLayout must exist in eg-desk-surface.uc.js');
  return surfaceSrc.slice(start, end + '    state.redoCanvasLayout = redoLayout;'.length);
}

function createSurfaceHarness({ look = true, panModifier = false, initialCards = null } = {}) {
  const section = extractSection();
  const historyOps = extractApplyHistoryOps();
  const cards = new Map();
  const seed = initialCards || [
    { id: 'card-alpha', x: 100, y: 120, width: 360, height: 280 },
    { id: 'card-beta', x: 540, y: 120, width: 320, height: 240 },
  ];
  for (const c of seed) {
    cards.set(c.id, {
      id: c.id,
      isConnected: true,
      dataset: {},
      classList: { contains: cls => cls === 'egd-desk-window' || cls === 'egd-canvas-card' },
      style: { left: `${c.x}px`, top: `${c.y}px`, width: `${c.width}px`, height: `${c.height}px` },
    });
  }
  const notices = [];
  const glides = [];
  const pulses = [];
  const dirty = [];
  const appended = [];
  const history = CanvasLayout.createLayoutHistory();
  const stateObj = {
    panModifier,
    canvasGroups: [],
    canvasLayoutHistory: history,
    codex: { talkUndoLayoutUi: true },
  };
  const persistentEntityGeometry = node => ({
    x: parseFloat(node.style.left),
    y: parseFloat(node.style.top),
    width: parseFloat(node.style.width),
    height: parseFloat(node.style.height),
  });
  const applyPersistentEntityGeometry = (node, rect) => {
    if (Number.isFinite(rect.x)) node.style.left = `${rect.x}px`;
    if (Number.isFinite(rect.y)) node.style.top = `${rect.y}px`;
    if (Number.isFinite(rect.width)) node.style.width = `${rect.width}px`;
    if (Number.isFinite(rect.height)) node.style.height = `${rect.height}px`;
  };
  const rectOf = node => (node?.isConnected ? CanvasLayout.toWorldRect(persistentEntityGeometry(node)) : null);

  // Wire real undoLayout / redoLayout from eg-desk-surface.uc.js onto stateObj.
  new Function(
    'history', 'state', 'document', 'CanvasLayout', 'rectOf',
    'applyPersistentEntityGeometry', 'isCardFullscreen', 'markAgendaDirty',
    'boardNotice', 'glideBegin', 'arrangeUI', 'groupableCards',
    'scheduleDeskSessionSave', 'scheduleGroupFrames', 'deskPhysicsScheduleRelations',
    historyOps
  )(
    history, stateObj, { getElementById: id => cards.get(id) || null }, CanvasLayout, rectOf,
    applyPersistentEntityGeometry, () => false, (kind, node) => dirty.push([kind, node?.id]),
    msg => notices.push(msg), nodes => glides.push(nodes.map(n => n.id)), null, () => [...cards.values()],
    () => {}, () => {}, () => {}
  );

  // Wire real bridgeTalkUndoLayoutField, talkUndoLayoutSnapshotRects, applyTalkUndoLayout, talkUndoLayoutDraw.
  const fns = ['bridgeTalkUndoLayoutField', 'talkUndoLayoutSnapshotRects', 'applyTalkUndoLayout', 'talkUndoLayoutDraw']
    .map(name => extractDecl(section, name))
    .join('\n');

  let fetchImpl = async () => ({ ok: false });
  const api = new Function(
    'TalkUndoLayout', 'BoardThread', 'ChatState', 'state', 'document',
    'persistentEntityGeometry', 'boardNotice', 'designVirtualWatch', 'talkFxApplied',
    'talkFxEnter', 'el', 'fetch',
    `let talkUndoLayoutCtrl = null;
     let talkUndoLayoutRedraw = null;
     ${fns}
     return {
       bridgeTalkUndoLayoutField,
       applyTalkUndoLayout,
       talkUndoLayoutDraw,
       getCtrl: () => talkUndoLayoutCtrl,
     };`
  )(
    TalkUndoLayout,
    { isBoardRoom: thread => thread?.board === true },
    { localClientThreadId: thread => thread?.room || null },
    stateObj,
    {
      getElementById: id => cards.get(id) || null,
      querySelectorAll: () => [...cards.values()],
    },
    persistentEntityGeometry,
    msg => notices.push(msg),
    { isOn: () => look },
    (kind, facts) => pulses.push([kind, facts?.view?.id]),
    (node, id) => { node.fxId = id; return node; },
    (tag, props, ...kids) => ({ tag, props, kids }),
    (...args) => fetchImpl(...args)
  );

  const manualMoveCard = (id, to) => {
    const node = cards.get(id);
    assert.ok(node, `card ${id} exists`);
    const before = persistentEntityGeometry(node);
    const after = { ...before, ...to };
    const gesture = history.startGesture('move', [{ id, rect: before }]);
    applyPersistentEntityGeometry(node, after);
    assert.equal(gesture.commit([{ id, rect: persistentEntityGeometry(node) }]), true);
  };

  const manualResizeCard = (id, size) => {
    const node = cards.get(id);
    assert.ok(node, `card ${id} exists`);
    const before = persistentEntityGeometry(node);
    const after = { ...before, ...size };
    const gesture = history.startGesture('resize', [{ id, rect: before }]);
    applyPersistentEntityGeometry(node, after);
    assert.equal(gesture.commit([{ id, rect: persistentEntityGeometry(node) }]), true);
  };

  const conversation = { appendChild: node => appended.push(node) };
  const setFetch = fn => { fetchImpl = fn; };

  return {
    api, cards, history, state: stateObj, notices, glides, pulses, dirty, appended, conversation,
    geom: id => persistentEntityGeometry(cards.get(id)),
    manualMoveCard, manualResizeCard, setFetch,
  };
}

test('1. default OFF invariant: capability absent/false, ontology route unexposed (404), surface adds no key and touches nothing', async () => {
  // Capability helper returns false when unset or explicitly false
  assert.equal(TalkUndoLayout.talkUndoLayoutEnabled(null), false);
  assert.equal(TalkUndoLayout.talkUndoLayoutEnabled({}), false);
  assert.equal(TalkUndoLayout.talkUndoLayoutEnabled({ capabilities: {} }), false);
  assert.equal(TalkUndoLayout.talkUndoLayoutEnabled({ capabilities: { talkUndoLayout: false } }), false);
  assert.equal(TalkUndoLayout.talkUndoLayoutEnabled({ capabilities: { talkUndoLayout: true } }), true);

  // Bridge source gates flag with === 'on' and decisionUsable()
  assert.match(bridgeSrc, /process\.env\.EGDESK_TALK_UNDO_LAYOUT === 'on'/);
  assert.ok(
    bridgeSrc.includes('...(talkUndoLayout && decisionUsable() ? { talkUndoLayout: true } : {}),'),
    'talkUndoLayout capability must be omitted when flag is off or decision model is unusable'
  );

  // Bridge handler returns { status: 'none', reason: 'off' } when disabled
  const disabledHandler = createTalkUndoLayout({ enabled: () => false, client: fakeDecisionClient('undo_layout') });
  const offRes = await disabledHandler.intent({
    clientThreadId: 'dm-1',
    message: '방금 옮긴 거 되돌려줘',
    canUndo: true,
    canRedo: false,
    turn: { runId: 'r-off' },
  });
  assert.deepEqual(offRes, { status: 'none', reason: 'off' });

  // Ontology HTTP route returns 404 when talkUndoLayout is null (flag off)
  const replies = [];
  await handleOntologyHttp(
    makeReq({ clientThreadId: 'dm-1', message: '되돌려줘', canUndo: true, canRedo: false, turn: { runId: 'r1' } }),
    INTENT_URL,
    { binding, store: null, talkUndoLayout: null, send: (status, data) => replies.push([status, data.code]) }
  );
  assert.deepEqual(replies, [[404, 'ONTOLOGY_ROUTE_NOT_FOUND']]);

  // Surface bridge field adds NO key when OFF, toggles to false only after previously being true
  const h = createSurfaceHarness();
  h.state.codex = {};
  assert.deepEqual(h.api.bridgeTalkUndoLayoutField({ capabilities: {} }), {});
  assert.deepEqual(h.api.bridgeTalkUndoLayoutField({ capabilities: { talkUndoLayout: true } }), { talkUndoLayoutUi: true });
  h.state.codex = { talkUndoLayoutUi: true };
  assert.deepEqual(h.api.bridgeTalkUndoLayoutField({ capabilities: {} }), { talkUndoLayoutUi: false });

  // Surface draw hook does nothing when talkUndoLayoutUi is not true
  let fetchCalls = 0;
  h.setFetch(async () => { fetchCalls += 1; return { ok: true, json: async () => ({}) }; });
  h.api.talkUndoLayoutDraw({}, { runId: 'r1', status: 'running' }, { room: 'dm-1', messages: [{ role: 'user', text: '되돌려줘' }] }, h.conversation);
  h.api.talkUndoLayoutDraw({}, { runId: 'r1', status: 'completed' }, { room: 'dm-1', messages: [{ role: 'user', text: '되돌려줘' }] }, h.conversation);
  assert.equal(fetchCalls, 0);
  assert.equal(h.api.getCtrl(), null);
  assert.equal(h.appended.length, 0);
});

test('2. ON end-to-end: manual move + resize -> structured talk undo restores exact coordinates, traces visibly, and shares stack with Cmd+Shift+Z redoLayout', async () => {
  const h = createSurfaceHarness();
  const originalAlpha = h.geom('card-alpha');
  h.manualMoveCard('card-alpha', { x: 420, y: 310 });
  assert.deepEqual(h.geom('card-alpha'), { x: 420, y: 310, width: 360, height: 280 });
  assert.equal(h.history.canUndo(), true);
  assert.equal(h.history.canRedo(), false);

  const client = fakeDecisionClient('undo_layout');
  const bridgeHandler = createTalkUndoLayout({ enabled: () => true, client });
  let redraws = 0;

  h.setFetch(async (url, init) => {
    const u = String(url);
    if (u.includes('egdesk-ontology-binding.json')) {
      return { ok: true, json: async () => ({ version: 1, profileId: binding.profileId, token: binding.token }) };
    }
    assert.ok(u.endsWith('/ontology/talk-undo-layout-intent'), `unexpected endpoint: ${u}`);
    const body = JSON.parse(init.body);
    let reply = null;
    await handleOntologyHttp(
      makeReq(body),
      INTENT_URL,
      { binding, store: null, talkUndoLayout: bridgeHandler, send: (status, data) => { reply = { status, data }; } }
    );
    return { ok: reply.status === 200, json: async () => reply.data };
  });

  const thread = { room: 'dm-1', messages: [{ role: 'user', text: '방금 옮긴 거 되돌려줘' }] };
  // Turn seen running, then completed (respects turn gate)
  h.api.talkUndoLayoutDraw(h.state.codex, { runId: 'run-1', status: 'running' }, thread, h.conversation, () => { redraws += 1; });
  h.api.talkUndoLayoutDraw(h.state.codex, { runId: 'run-1', status: 'completed', answerId: 'ans-1' }, thread, h.conversation, () => { redraws += 1; });
  await new Promise(resolve => setTimeout(resolve, 20));

  // Card restored to original manual coordinates
  assert.deepEqual(h.geom('card-alpha'), originalAlpha);
  assert.equal(client.seen.length, 1);
  assert.deepEqual(h.glides, [['card-alpha']], 'glideBegin runs for visible movement');
  assert.deepEqual(h.pulses, [['show', 'card-alpha']], 'TALKFX pulse marks moved card');
  assert.ok(redraws >= 1, 'redraw triggered for quiet status line');

  // Redraw renders quiet D1 receipt status line
  h.api.talkUndoLayoutDraw(h.state.codex, { runId: 'run-1', status: 'completed', answerId: 'ans-1' }, thread, h.conversation, () => {});
  assert.equal(h.appended.length, 1);
  assert.equal(h.appended[0].props.role, 'status');
  assert.equal(h.appended[0].props.data.testid, 'chat-talk-undo-layout-receipt');
  assert.equal(h.appended[0].kids[0].kids[0], TALK_UNDO_LAYOUT_TEXT.undone);

  // Shared history stack: Cmd+Shift+Z (state.redoCanvasLayout) redoes the talk-undone manual move!
  assert.equal(h.history.canUndo(), false);
  assert.equal(h.history.canRedo(), true);
  assert.equal(h.state.redoCanvasLayout(), true);
  assert.deepEqual(h.geom('card-alpha'), { x: 420, y: 310, width: 360, height: 280 });
  assert.equal(h.history.canUndo(), true);
  assert.equal(h.history.canRedo(), false);

  // Manual resize can also be undone by talk, and redone by talk (redo_layout)
  h.manualResizeCard('card-beta', { width: 500, height: 400 });
  assert.deepEqual(h.geom('card-beta'), { x: 540, y: 120, width: 500, height: 400 });
  const undoRes = h.api.applyTalkUndoLayout({ status: 'undo_layout', action: 'undo_layout', receiptText: TALK_UNDO_LAYOUT_TEXT.undone });
  assert.equal(undoRes.ok, true);
  assert.equal(undoRes.status, 'undone');
  assert.deepEqual(h.geom('card-beta'), { x: 540, y: 120, width: 320, height: 240 });

  const redoRes = h.api.applyTalkUndoLayout({ status: 'redo_layout', action: 'redo_layout', receiptText: TALK_UNDO_LAYOUT_TEXT.redone });
  assert.equal(redoRes.ok, true);
  assert.equal(redoRes.status, 'redone');
  assert.deepEqual(h.geom('card-beta'), { x: 540, y: 120, width: 500, height: 400 });
});

test('3. empty and stale history: returns polite D1/D2/D3 notice without throwing or corrupting state', async () => {
  const h = createSurfaceHarness();
  const alphaBefore = h.geom('card-alpha');
  assert.equal(h.history.canUndo(), false);

  // Bridge + screen empty undo flow
  const client = fakeDecisionClient('undo_layout');
  const handler = createTalkUndoLayout({ enabled: () => true, client });
  const bridgeEmpty = await handler.intent({
    clientThreadId: 'dm-empty',
    message: '방금 옮긴 거 되돌려줘',
    canUndo: false,
    canRedo: false,
    turn: { runId: 'run-empty-1' },
  });
  assert.equal(bridgeEmpty.status, 'empty');
  assert.equal(bridgeEmpty.action, 'undo_layout');
  assert.equal(bridgeEmpty.message, TALK_UNDO_LAYOUT_TEXT.emptyUndo);
  assert.equal(bridgeEmpty.apply, true);

  // Screen apply on empty target does not throw and notifies politely
  const screenEmpty = h.api.applyTalkUndoLayout(TalkUndoLayout.talkUndoLayoutTarget(bridgeEmpty));
  assert.equal(screenEmpty.ok, false);
  assert.equal(screenEmpty.status, 'empty');
  assert.equal(screenEmpty.message, TALK_UNDO_LAYOUT_TEXT.emptyUndo);
  assert.deepEqual(h.notices.at(-1), TALK_UNDO_LAYOUT_TEXT.emptyUndo);
  assert.deepEqual(h.geom('card-alpha'), alphaBefore);

  // Screen apply on direct undo_layout when history raced to empty also returns empty safely
  const raceEmpty = h.api.applyTalkUndoLayout({ status: 'undo_layout', action: 'undo_layout' });
  assert.equal(raceEmpty.ok, false);
  assert.equal(raceEmpty.status, 'empty');
  assert.equal(raceEmpty.message, TALK_UNDO_LAYOUT_TEXT.emptyUndo);

  // Empty redo flow
  const redoEmpty = h.api.applyTalkUndoLayout({ status: 'redo_layout', action: 'redo_layout' });
  assert.equal(redoEmpty.ok, false);
  assert.equal(redoEmpty.status, 'empty');
  assert.equal(redoEmpty.message, TALK_UNDO_LAYOUT_TEXT.emptyRedo);

  // Stale step: card moved externally after history was recorded -> skipped cleanly, newer position preserved
  h.manualMoveCard('card-alpha', { x: 250, y: 260 });
  h.cards.get('card-alpha').style.left = '900px';
  const staleRes = h.api.applyTalkUndoLayout({ status: 'undo_layout', action: 'undo_layout' });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.status, 'stale');
  assert.equal(h.geom('card-alpha').x, 900, 'newer coordinates must not be overwritten');
});

test('4. decision-model-only invariant: no keyword/regex bypass, privacy respected, D1/D2/D3 copy compliant', async () => {
  // Literal Korean undo sentence with decision model answering 'none' -> does NOT undo
  const noneClient = fakeDecisionClient('none');
  const noneRes = await askTalkUndoLayout({
    message: '방금 옮긴 거 되돌려줘',
    canUndo: true,
    canRedo: false,
    lastLabel: 'move',
    client: noneClient,
  });
  assert.equal(noneRes.status, 'none');

  // Unreachable or uncertain decision model -> never falls back to keyword matching
  const failRes = await askTalkUndoLayout({
    message: '방금 옮긴 거 되돌려줘',
    canUndo: true,
    canRedo: false,
    client: fakeDecisionClient('undo_layout', { fail: true }),
  });
  assert.equal(failRes.status, 'fallback');

  const unsureRes = await askTalkUndoLayout({
    message: '방금 옮긴 거 되돌려줘',
    canUndo: true,
    canRedo: false,
    client: fakeDecisionClient('undo_layout', { confidence: 0.55, second: 0.45 }),
  });
  assert.equal(unsureRes.status, 'uncertain');

  // Message with ZERO undo keywords, when decision model accepts undo_layout -> acts cleanly
  const semanticClient = fakeDecisionClient('undo_layout');
  const semanticRes = await askTalkUndoLayout({
    message: '아까 그대로가 나았는데',
    canUndo: true,
    canRedo: false,
    lastLabel: 'move',
    client: semanticClient,
  });
  assert.equal(semanticRes.status, 'undo_layout');
  assert.equal(semanticClient.seen.length, 1);
  assert.equal(semanticClient.seen[0].questions[0].name, 'talk_undo_layout_intent');

  // Input carries only message and closed facts; never card names/IDs/URLs/coordinates
  const input = talkUndoLayoutInput({ message: '원래 자리로', canUndo: true, canRedo: false, lastLabel: 'move' });
  assert.match(input, /canUndo|recent manual card layout change can be undone: yes/i);
  assert.doesNotMatch(input, /card-alpha|http|100px/);

  // Static guard: no keyword/regex matching on user message in helper or overlay modules (comments stripped)
  const stripComments = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const helperCode = stripComments(helperSrc);
  const overlayCode = stripComments(overlaySrc);
  assert.doesNotMatch(helperCode, /되돌려|실행\s*취소|원래\s*자리|\.match\(|\.test\(/);
  assert.doesNotMatch(overlayCode, /되돌려|실행\s*취소|원래\s*자리|\.match\(/);
  assert.equal((overlayCode.match(/\.test\(/g) || []).length, 2, 'overlay uses .test only for 64-hex ontology profileId/token validation');
  assert.equal((overlayCode.match(/HEX\.test\(/g) || []).length, 2, 'every .test call in overlay is HEX.test');
  assert.ok(TALK_UNDO_LAYOUT_QUESTION.includes('undo_layout'));
  assert.ok(TALK_UNDO_LAYOUT_QUESTION.includes('redo_layout'));
  assert.ok(TALK_UNDO_LAYOUT_QUESTION.includes('none'));
  const sentQuestion = semanticClient.seen[0].questions[0];
  assert.deepEqual(sentQuestion.choices.map(c => c.value), ['undo_layout', 'redo_layout', 'none']);
  assert.match(sentQuestion.choices[1].description, /undo is no and redo is yes/i);
  assert.match(sentQuestion.choices[2].description, /git or code/i);
  assert.ok(EGRESS_SITES['egdesk-talk-undo-layout.mjs'], 'decision egress site must be registered');

  // Wiring checks across ontology HTTP and surface
  assert.ok(httpSrc.includes("url.pathname === '/ontology/talk-undo-layout-intent'"));
  assert.equal((surfaceSrc.match(/\.\.\.\(typeof bridgeTalkUndoLayoutField === 'function' \? bridgeTalkUndoLayoutField\(bridgeState\) : \{\}\),/g) || []).length, 2);
  assert.equal((surfaceSrc.match(/^ *if \(typeof talkUndoLayoutDraw === 'function'\) talkUndoLayoutDraw\(/gm) || []).length, 1);

  // D1 합니다체 + D2/D3 terminology check on every user-facing sentence
  for (const [key, sentence] of Object.entries(TALK_UNDO_LAYOUT_TEXT)) {
    assert.match(sentence, /습니다\.$/, `${key} must use D1 합니다체: ${sentence}`);
    assert.doesNotMatch(sentence, /창|Board|Canvas|Desk|해요|했어요/, `${key} must follow D2/D3 terms: ${sentence}`);
  }
});
