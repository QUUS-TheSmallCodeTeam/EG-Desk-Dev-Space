// 임시 이름(승인 대기): egdesk-hsi-audit-1216.test.mjs
// Pure-Node regression & security audit suite for untouched overlay/resources/
// HUD, Settings, Start-Page, Input, Rail, and Utility modules (Round 20261216).
import test from 'node:test';
import assert from 'node:assert/strict';

import * as DebugInspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import * as HostActivityView from '../overlay/resources/EGDeskHostActivityView.sys.mjs';
import * as MaximizeHud from '../overlay/resources/EGDeskMaximizeHud.sys.mjs';
import * as RailSearchView from '../overlay/resources/EGDeskRailSearchView.sys.mjs';
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs';
import * as CodeEditor from '../overlay/resources/EGDeskCodeEditor.sys.mjs';
import * as EdgePan from '../overlay/resources/EGDeskEdgePan.sys.mjs';
import * as DragSnap from '../overlay/resources/EGDeskDragSnap.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as ContextSuggest from '../overlay/resources/EGDeskContextSuggestSettings.sys.mjs';
import * as LeftRail from '../overlay/resources/EGDeskLeftRail.sys.mjs';
import * as HudRouting from '../overlay/resources/EGDeskHudRouting.sys.mjs';
import * as BridgePort from '../overlay/resources/EGDeskBridgePort.sys.mjs';

test('1. EGDeskDebugInspector: ReDoS linear-time bounds, Symbol safety, and __proto__ guard', () => {
  // O(N^3) ReDoS regression: unpatched takes ~850ms+ for 2000 chars of repeated 'token'
  const tokenRun = 'token'.repeat(400);
  const t0 = performance.now();
  const sanitizedRun = DebugInspector.sanitizeDebugText(tokenRun, 200);
  const dtToken = performance.now() - t0;
  assert.ok(dtToken < 150, `sanitizeDebugText repeated-token ReDoS took ${dtToken.toFixed(1)}ms`);
  assert.equal(sanitizedRun.length, 200);

  // O(N^2) ReDoS regression: unpatched takes ~1500ms+ for 25k non-matching chars in SENSITIVE_PATH_RE
  const longNoMatch = 'x'.repeat(25000);
  const t1 = performance.now();
  assert.equal(DebugInspector.isSensitivePath(longNoMatch), false);
  const dtPath = performance.now() - t1;
  assert.ok(dtPath < 150, `isSensitivePath long non-match ReDoS took ${dtPath.toFixed(1)}ms`);

  // URL path segment quadratic ReDoS regression
  const longSegUrl = `https://example.com/${'token'.repeat(800)}`;
  const t2 = performance.now();
  const cleanUrl = DebugInspector.sanitizeDebugUrl(longSegUrl);
  const dtUrl = performance.now() - t2;
  assert.ok(dtUrl < 150, `sanitizeDebugUrl long segment took ${dtUrl.toFixed(1)}ms`);
  assert.ok(typeof cleanUrl === 'string' && cleanUrl.startsWith('https://example.com/'));

  // Functional redaction preserved
  assert.ok(!DebugInspector.sanitizeDebugText('note="my_token=secret123"').includes('secret123'));
  assert.ok(!DebugInspector.sanitizeDebugText('err in /app/.env.local done').includes('.env.local'));
  assert.ok(!DebugInspector.sanitizeDebugText('foo=/app/.env').includes('.env'));

  // Symbol must not crash with TypeError in RegExp.prototype.test
  assert.doesNotThrow(() => DebugInspector.sanitizeDebugText(Symbol('dbg')));
  assert.equal(DebugInspector.sanitizeDebugText(Symbol('dbg')), 'Symbol(dbg)');

  // __proto__ payload must not mutate returned object's prototype
  const parsed = JSON.parse('{"__proto__":{"polluted":true},"safe":42}');
  const cleaned = DebugInspector.sanitizeDebugValue(parsed);
  assert.equal(cleaned.safe, 42);
  assert.equal(cleaned.polluted, undefined);
  assert.equal(Object.getPrototypeOf(cleaned), Object.prototype);
});

test('2. EGDeskAccountSettingsView: prototype-pollution crashes/leaks, negative untilText, and budgetLine Infinity/undefined', () => {
  // decisionVerificationText('toString', 'gemini') previously threw TypeError: base.replaceAll is not a function
  const gemVerif = AccountSettingsView.decisionVerificationText('toString', 'gemini');
  assert.equal(typeof gemVerif, 'string');
  assert.ok(!gemVerif.includes('native code'));
  const plainVerif = AccountSettingsView.decisionVerificationText('constructor');
  assert.equal(typeof plainVerif, 'string');
  assert.ok(!plainVerif.includes('native code'));

  // decisionCredentialOutcome DECISION_KEY_NOT_REPLACED with prototype key
  const notReplaced = AccountSettingsView.decisionCredentialOutcome({
    error: { code: 'DECISION_KEY_NOT_REPLACED', verification: 'toString' },
  });
  assert.equal(typeof notReplaced.text, 'string');
  assert.ok(!notReplaced.text.includes('native code'));

  // decisionProviderView rejects prototype provider and prototype fallback reason + negative until
  assert.equal(
    AccountSettingsView.decisionProviderView({
      main: { provider: 'toString', model: 'x' },
      fallback: { state: 'off' },
      keys: {},
    }),
    null,
  );
  const prov = AccountSettingsView.decisionProviderView({
    main: { provider: 'gemini', model: 'gemini-test' },
    fallback: { state: 'active', reason: 'constructor', until: -3_600_000 },
    keys: {},
  }, { now: NaN });
  assert.ok(prov);
  assert.ok(!prov.line.includes('native code'));
  assert.ok(!prov.line.includes('-1시'));
  assert.ok(prov.line.includes('오류'));
  assert.ok(prov.line.includes('잠시 동안'));

  // engineProfileErrorText & engineProfilesView with prototype keys
  const errText = AccountSettingsView.engineProfileErrorText({ code: 'toString', message: 'broken' });
  assert.equal(typeof errText, 'string');
  assert.ok(errText.includes('broken'));
  assert.ok(!errText.includes('native code'));

  const profView = AccountSettingsView.engineProfilesView([
    { id: 'toString', profiles: [{ id: 'codex-abc', owned: true }] },
  ], 'toString', { connected: true });
  assert.equal(profView.engineId, 'toString');

  // decisionSettingsView budgetLine with Infinity / missing unmeteredRequests
  const infBudget = AccountSettingsView.decisionSettingsView({
    configured: true,
    mode: 'on',
    budget: { inputTokens: 100, estimatedInputTokens: Infinity },
  }, { connected: true });
  assert.ok(infBudget.budgetLine && !infBudget.budgetLine.includes('∞') && !infBudget.budgetLine.includes('undefined'));

  const missingUnmetered = AccountSettingsView.decisionSettingsView({
    configured: true,
    mode: 'on',
    budget: { inputTokens: 100, estimatedInputTokens: 50 },
  }, { connected: true });
  assert.ok(missingUnmetered.budgetLine.includes('0건'));
  assert.ok(!missingUnmetered.budgetLine.includes('undefined'));
});

test('3. EGDeskHostActivityView: prototype-pollution keys never leak Object.prototype methods', () => {
  const normalized = HostActivityView.normalizeHostActivity({
    controller: 'person',
    agent: { state: 'failed', alive: false, inputMonitor: false, code: 'constructor' },
    rows: [
      { seq: 1, at: 1000, kind: 'control', event: 'state', state: 'toString' },
      { seq: 2, at: 2000, kind: 'control', event: 'gate', state: 'closed', reason: 'constructor' },
    ],
  });
  const view = HostActivityView.hostActivityView(normalized, { connected: true, formatTime: () => '12:00' });
  assert.equal(view.agent.detail, null);
  const stateRow = view.rows.find(r => r.id === 'host-row-1');
  const gateRow = view.rows.find(r => r.id === 'host-row-2');
  assert.equal(stateRow.title, '입력 권한: 알 수 없음');
  assert.equal(gateRow.detail, null);

  // Direct un-normalized state with prototype keys
  const rawView = HostActivityView.hostActivityView({
    controller: 'toString',
    target: null,
    lease: { state: 'constructor', epoch: 1, reasons: ['valueOf'], yielded: false, stoppedApps: [] },
    gate: { state: 'closed', epoch: 1, reason: 'hasOwnProperty' },
    agent: { state: 'toString', code: 'toString', alive: false },
    codex: null,
    rows: [{ seq: 3, at: 3000, kind: 'command', phase: 'toString', app: null, steps: null, code: null }],
  }, { connected: true, formatTime: () => '12:01' });
  assert.equal(rawView.controller.tone, 'idle');
  assert.equal(rawView.lease.label, HostActivityView.HOST_ACTIVITY_COPY.leaseUnknown);
  assert.deepEqual(rawView.lease.reasons, []);
  assert.equal(rawView.gate.reason, null);
  assert.equal(rawView.agent.label, '화면 감시 상태 모름');
  assert.equal(rawView.agent.detail, null);
  assert.equal(rawView.rows[0].title, '동작 결과 모름');
});

test('4. EGDeskMaximizeHud: presentationBadge prototype keys and pointerInsidePeekZone non-finite slack', () => {
  for (const key of ['toString', 'constructor', '__proto__', 'valueOf']) {
    const badge = MaximizeHud.presentationBadge(key, 'maximized');
    assert.equal(typeof badge.name, 'string', `${key}: name must be string`);
    assert.equal(badge.name, key);
    assert.ok(!badge.text.includes('native code'));
    assert.ok(!badge.text.includes('[object Object]'));
  }
  const rect = { left: 100, top: 100, bottom: 200 };
  assert.equal(MaximizeHud.pointerInsidePeekZone({ x: -9999, y: -9999 }, rect, Infinity), false);
  assert.equal(MaximizeHud.pointerInsidePeekZone({ x: 150, y: 150 }, rect, NaN), false);
});

test('5. EGDeskRailSearchView: prototype handler safety and null/negative-limit crash guards', () => {
  const matched = RailSearchView.matchQuickActions('> toString', {
    actions: [{ id: 'toString', title: 'toString', keywords: ['tostring'] }],
    handlers: {},
  });
  assert.equal(matched.length, 1);
  assert.equal(matched[0].execute, undefined);

  assert.deepEqual(RailSearchView.composeResults({ scope: 'all', local: null }), []);
  assert.deepEqual(
    RailSearchView.composeResults({ scope: 'all', local: [{ type: 'card' }, { type: 'card' }], limit: -1 }),
    [],
  );
  assert.equal(
    RailSearchView.composeResults({ scope: 'all', local: [{ type: 'card' }], limit: NaN }).length,
    1,
  );
  assert.deepEqual(
    RailSearchView.emptyState({ scope: 'all', results: [null] }),
    { message: '결과 없음', widenLabel: null },
  );
});

test('6. EGDeskInputContext: prototype lookups, Invalid Date RangeError guard, and NaN refresh delay', async () => {
  await assert.rejects(
    () => InputContext.captureInputSources(
      [{ id: 's1', kind: 'toString', label: 'bad-kind', sourceRef: {} }],
      { browser: async () => ({ text: 'ok', url: 'https://a.test' }) },
      { nextId: () => '1' },
    ),
    /지원하지 않는 첨부: bad-kind/,
  );

  const idx = InputContext.sourceChangeIndex({
    conversationId: 'conv-1',
    sources: [{ viewId: 'v1', kind: 'file', state: 'stale', reason: 'toString', changedAt: 1e20 }],
  }, 'conv-1');
  assert.equal(idx.byView.get('v1').reason, 'unknown');
  assert.equal(idx.byView.get('v1').changedAt, null);
  assert.equal(InputContext.sourceChangeText({ state: 'stale', reason: 'constructor' }), '보낸 뒤 원본이 바뀜');

  const attrs = new Map();
  const node = {
    textContent: '',
    ownerDocument: {
      createElement: () => ({ setAttribute() {}, textContent: '' }),
      createTextNode: () => ({}),
    },
    setAttribute(k, v) { attrs.set(k, v); },
    appendChild() {},
  };
  InputContext.updateInputSourceChange(node, { state: 'toString', sourceId: 's1' });
  assert.equal(node.textContent, '원본 변경 정보를 확인하지 못했습니다');

  assert.doesNotThrow(() => {
    InputContext.updateInputSourceChange(node, {
      state: 'stale', sourceId: 's1', reason: 'constructor', changedAt: 1e20,
    });
  });
  assert.equal(node.textContent, '캡처 후 원본 변경 감지');

  const plan = InputContext.contextSourceRefreshPlan({
    cached: { key: 'k', at: NaN, loading: true },
    key: 'k',
    now: 1000,
    signal: true,
  });
  assert.equal(plan.read, false);
  assert.equal(plan.delayMs, InputContext.CONTEXT_SOURCE_REFRESH_MS);
});

test('7. EGDeskCodeEditor: prototype extension lookup and listener/timer cleanup on destroy()', async () => {
  assert.equal(CodeEditor.codeLanguageForName('notes.constructor'), null);
  assert.equal(CodeEditor.codeLanguageForName('notes.toString'), null);
  assert.equal(CodeEditor.codeLanguageForName('script.js'), 'javascript');

  const makeTarget = () => {
    const map = new Map();
    return {
      hidden: false,
      value: 'hello',
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        map.get(type)?.delete(fn);
      },
      emit(type, ev = {}) {
        for (const fn of map.get(type) || []) fn(ev);
      },
      listenerCount(type) {
        return map.get(type)?.size ?? 0;
      },
    };
  };

  const textarea = makeTarget();
  const host = makeTarget();
  const activeTimers = new Map();
  let nextTimerId = 1;
  const clearedIds = [];
  const fakeTimers = {
    setTimeout(fn) {
      const id = nextTimerId++;
      activeTimers.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      clearedIds.push(id);
      activeTimers.delete(id);
    },
  };

  const editor = CodeEditor.createEGDeskCodeEditor({
    textarea,
    host,
    timers: fakeTimers,
    loadBundle: async () => ({
      EditorView: function MockView() {},
      EditorState: { create: () => ({}) },
    }),
  });

  assert.equal(host.listenerCount('click'), 1);
  assert.equal(textarea.listenerCount('compositionstart'), 1);
  assert.equal(textarea.listenerCount('compositionend'), 1);

  // Enter IME composition and start mount(): it must wait on fakeTimers.setTimeout
  textarea.emit('compositionstart');
  const mountPromise = editor.mount();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(activeTimers.size, 1);

  // destroy() must remove all DOM listeners, cancel pending IME timer, and resolve mount() to false
  editor.destroy();
  assert.equal(host.listenerCount('click'), 0);
  assert.equal(textarea.listenerCount('compositionstart'), 0);
  assert.equal(textarea.listenerCount('compositionend'), 0);
  assert.equal(activeTimers.size, 0);
  assert.equal(clearedIds.length, 1);
  assert.equal(await mountPromise, false);
});

test('8. EGDeskEdgePan: null/empty pointer coercion, throw deadlock, re-entrant rAF leak, and NaN clock recovery', () => {
  // null / '' must NOT coerce to (0, 0) and trigger max-speed top-left panning
  const fromNull = EdgePan.computeEdgePanVelocity({
    clientX: null, clientY: null, viewportWidth: 1440, viewportHeight: 900,
  });
  assert.equal(fromNull.active, false);
  assert.equal(fromNull.dxPan, 0);
  assert.equal(fromNull.dyPan, 0);

  const fromEmpty = EdgePan.computeEdgePanVelocity({
    clientX: '', clientY: '   ', viewportWidth: 1440, viewportHeight: 900,
  });
  assert.equal(fromEmpty.active, false);

  // Callback throw must NOT leave running=true deadlocked
  const scheduled = new Map();
  let nextId = 1;
  let shouldThrow = true;
  const loop1 = EdgePan.createEdgePanLoop({
    getState() {
      if (shouldThrow) throw new Error('boom');
      return { clientX: 5, clientY: 500, viewportWidth: 1440, viewportHeight: 900 };
    },
    onStep() {},
    requestFrame(fn) { const id = nextId++; scheduled.set(id, fn); return id; },
    cancelFrame(id) { scheduled.delete(id); },
  });
  loop1.start();
  assert.equal(loop1.isRunning(), true);
  assert.equal(scheduled.size, 1);
  const firstTick = scheduled.values().next().value;
  scheduled.clear();
  assert.throws(() => firstTick(16), /boom/);
  assert.equal(loop1.isRunning(), false);
  shouldThrow = false;
  loop1.start();
  assert.equal(loop1.isRunning(), true);
  loop1.stop();
  assert.equal(scheduled.size, 0);

  // Re-entrant stop()+start() inside onStep must NOT leak a duplicate rAF
  const rafs = new Map();
  let rid = 1;
  let restarted = false;
  const loop2 = EdgePan.createEdgePanLoop({
    getState: () => ({ clientX: 5, clientY: 500, viewportWidth: 1440, viewportHeight: 900 }),
    onStep() {
      if (!restarted) {
        restarted = true;
        loop2.stop();
        loop2.start();
      }
    },
    requestFrame(fn) { const id = rid++; rafs.set(id, fn); return id; },
    cancelFrame(id) { rafs.delete(id); },
  });
  loop2.start();
  assert.equal(rafs.size, 1);
  const firstFn = rafs.values().next().value;
  rafs.clear();
  firstFn(16);
  assert.equal(rafs.size, 1, 're-entrant stop()+start() must leave exactly 1 active rAF');
  loop2.stop();
  assert.equal(rafs.size, 0, 'stop() must cancel all active rAFs with zero leaks');

  // NaN now() on frame 1 must not poison lastTs forever
  const clocks = [NaN, 100, 120];
  let ci = 0;
  const deltas = [];
  const loop3 = EdgePan.createEdgePanLoop({
    getState: () => ({ clientX: 5, clientY: 500, viewportWidth: 1440, viewportHeight: 900 }),
    onStep: (v) => deltas.push(v.dxPan),
    now: () => clocks[ci++],
    requestFrame: () => 1,
    cancelFrame: () => {},
  });
  loop3.start();
  loop3.tick(undefined); // now()=NaN -> reference 16.67ms
  loop3.tick(undefined); // now()=100 -> reference 16.67ms (sets lastTs=100)
  loop3.tick(undefined); // now()=120 -> 20ms (> 16.67ms, so faster step!)
  loop3.stop();
  assert.ok(deltas[2] > deltas[1], `expected 20ms frame (${deltas[2]}) > 16.67ms frame (${deltas[1]})`);
});

test('9. EGDeskDragSnap: null/empty pointer and option coercion guards', () => {
  assert.equal(
    DragSnap.resolveDragSnapZone({ clientX: null, clientY: null, viewportWidth: 1440, viewportHeight: 900 }),
    null,
  );
  assert.equal(
    DragSnap.resolveDragSnapZone({ clientX: '', clientY: '', viewportWidth: 1440, viewportHeight: 900 }),
    null,
  );
  // null topThresholdPx / insetPx must use defaults (28 / 10), not 0
  const snap = DragSnap.resolveDragSnapZone({
    clientX: 500,
    clientY: 10,
    viewportWidth: 1440,
    viewportHeight: 900,
    topThresholdPx: null,
    insetPx: null,
  });
  assert.ok(snap && snap.zone === 'focus');
  assert.equal(snap.previewRect.top, DragSnap.DRAG_SNAP_PREVIEW_INSET_PX);
});

test('10. EGDeskEntityFrames: setGraphConceptLinks(null), Infinity badges, null rect/drag coercion, and null macro members', () => {
  assert.equal(EntityFrames.ENTITY_FRAME_COPY.cardCountBadge(Infinity), '0개 카드');
  assert.equal(EntityFrames.ENTITY_FRAME_COPY.factCountBadge(Infinity), '사실 0건');

  assert.equal(EntityFrames.normalizeEntityRect({ x: null, y: null, width: 100, height: 100 }), null);
  assert.deepEqual(
    EntityFrames.normalizeEntityRect({ x: null, y: null, left: 50, top: 60, width: 200, height: 150 }),
    { x: 50, y: 60, width: 200, height: 150 },
  );

  const store = EntityFrames.createEntityFrameStore();
  const { frame } = store.promoteSubjectToFrame({
    subjectId: 'subj-1',
    label: 'Origin',
    cardIds: ['c1'],
    bounds: { x: 0, y: 0, width: 200, height: 160 },
    skipLeftNudge: true,
  });
  assert.doesNotThrow(() => store.setGraphConceptLinks(null));
  assert.equal(EntityFrames.findEntityFrameAtPoint([frame], null, null), null);

  const fakeDoc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        className: '',
        hidden: false,
        style: {},
        attrs: new Map(),
        setAttribute(k, v) { this.attrs.set(k, String(v)); },
        getAttribute(k) { return this.attrs.get(k) ?? null; },
        removeAttribute(k) { this.attrs.delete(k); },
        appendChild() {},
        replaceChildren() {},
        remove() {},
      };
    },
  };
  const ctrl = EntityFrames.createEntityFrameController(fakeDoc, { store });
  ctrl.syncAll();
  assert.equal(ctrl.beginFrameDrag(frame.frameId, null, null), false);
  assert.equal(ctrl.beginFrameDrag(frame.frameId, 100, 100), true);
  const badStep = ctrl.stepFrameDrag(null, null);
  assert.equal(badStep.moved, false);
  assert.equal(store.getFrame(frame.frameId).bounds.x, 0);

  assert.doesNotThrow(() => {
    ctrl.syncZoomLod(0.3, {
      resolveMemberCards: () => [null, { id: 'c1', kind: 'browser', title: 'Page' }],
    });
  });
  ctrl.destroy();
});

test('11. EGDeskContextSuggestSettings: sameEntry null crash, root folder trimFolder, and malformed site entry', () => {
  assert.doesNotThrow(() => ContextSuggest.withoutNeverSuggest([null, { kind: 'site', host: 'a.com' }], null));
  assert.doesNotThrow(() => ContextSuggest.withoutNeverSuggest([null], {}));

  const slashRoot = ContextSuggest.neverSuggestEntryFromInput('///');
  assert.deepEqual(slashRoot, { entry: { kind: 'folder', path: '/' } });
  const winRoot = ContextSuggest.neverSuggestEntryFromInput('C:\\');
  assert.deepEqual(winRoot, { entry: { kind: 'folder', path: 'C:\\' } });
  const normalized = ContextSuggest.normalizeSuggestSettings({
    mode: 'always',
    neverSuggest: [slashRoot.entry, winRoot.entry],
    persisted: true,
  });
  assert.equal(normalized.neverSuggest.length, 2);

  assert.equal(ContextSuggest.siteExcluded('x.undefined', [{ kind: 'site' }]), false);
});

test('12. EGDeskLeftRail: Infinity count sanitization and null row signature guard', () => {
  const rows = LeftRail.boardRailRows([{ id: 'b1', title: 'Alpha', saved: true, count: Infinity }]);
  assert.equal(rows[0].count, 0);
  assert.ok(!rows[0].tooltip.includes('Infinity'));
  assert.doesNotThrow(() => LeftRail.boardRailSignature([null, rows[0]]));
});

test('13. EGDeskHudRouting: rankRoute rejects Infinity/-Infinity and inherited prototype properties', () => {
  const candidates = HudRouting.routingCandidates([
    { type: 'web', key: 'web:1' },
    { type: 'ask', key: 'ask:1' },
  ]);
  assert.equal(
    HudRouting.rankRoute(candidates, { web_search: Infinity, assistant_request: -Infinity }),
    null,
  );
  const inherited = Object.create({ web_search: 0.99, assistant_request: 0.01 });
  assert.equal(HudRouting.rankRoute(candidates, inherited), null);
});

test('14. EGDeskBridgePort: authority-spoof URL boundary and invalid port guard', () => {
  assert.equal(BridgePort.bridgeOrigin('39218@evil.com'), 'http://127.0.0.1:39218');
  assert.equal(
    BridgePort.rebaseBridgeUrl('http://127.0.0.1:39218@evil.com/api', 39228),
    'http://127.0.0.1:39218@evil.com/api',
  );
  assert.equal(
    BridgePort.rebaseBridgeUrl('http://127.0.0.1:39218.evil.com/api', 39228),
    'http://127.0.0.1:39218.evil.com/api',
  );
  assert.equal(
    BridgePort.rebaseBridgeUrl('http://127.0.0.1:39218/api', '39228@evil.com'),
    'http://127.0.0.1:39218/api',
  );
  assert.equal(
    BridgePort.rebaseBridgeUrl('http://127.0.0.1:39218/api?x=1', 39228),
    'http://127.0.0.1:39228/api?x=1',
  );
});
