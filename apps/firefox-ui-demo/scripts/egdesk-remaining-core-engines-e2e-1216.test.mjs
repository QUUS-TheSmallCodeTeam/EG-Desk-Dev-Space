// 임시 이름(승인 대기): Cycle BA (Round 2026-12-16) Remaining 12 Core Overlay `.sys.mjs` Engines Security & Resilience E2E Suite
// Covers all 12 engines:
//   EGDeskAgentOn, EGDeskAccountSettingsView, EGDeskAgentCameraFollow,
//   EGDeskBriefingFlow, EGDeskBriefingState, EGDeskBoardThread,
//   EGDeskRecoveryState, EGDeskMembrainOntology, EGDeskPlanSingleApproval,
//   EGDeskPortableState, EGDeskDiffView, EGDeskMultiAgentConflict.
// Pure Node ESM (zero Firefox/Gecko launch, zero external deps).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as AccountSettings from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import * as CameraFollow from '../overlay/resources/EGDeskAgentCameraFollow.sys.mjs';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as BriefingState from '../overlay/resources/EGDeskBriefingState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import * as Membrain from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';
import * as PlanApproval from '../overlay/resources/EGDeskPlanSingleApproval.sys.mjs';
import * as PortableState from '../overlay/resources/EGDeskPortableState.sys.mjs';
import * as DiffView from '../overlay/resources/EGDeskDiffView.sys.mjs';
import * as MultiAgent from '../overlay/resources/EGDeskMultiAgentConflict.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESOURCES_DIR = path.resolve(__dirname, '../overlay/resources');

const BIDI_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const hasUnsafeBidiOrSurrogate = s => BIDI_CTRL_RE.test(String(s)) || LONE_SURROGATE_RE.test(String(s));

const SECRET_BUNDLE = [
  'sk-proj-AAAABBBBCCCCDDDD11112222',
  'AIzaSyFakeKey123456789012345678901234',
  'aizaSyLowerKey123456789012345678901234',
  'ya29.a0AfH6SMBxFakeOAuthToken1234567890',
  'Cookie: sid=secretCookieVal999',
  `${'비밀번호'.normalize('NFD')}: MySuperSecret99`,
  '13,579토큰: PG / 3.4k토큰: PG / 10만토큰: PG',
].join(' ');

function assertNoSecretsAndGate120(text, ctx) {
  const s = String(text ?? '');
  for (const leak of ['sk-proj-AAAABBBB', 'AIzaSyFakeKey', 'aizaSyLowerKey', 'ya29.a0AfH6SMBx', 'secretCookieVal999', 'MySuperSecret99']) {
    assert.ok(!s.includes(leak), `${ctx}: leaked secret fragment ${leak} in ${JSON.stringify(s)}`);
  }
  assert.ok(s.includes('13,579토큰: PG'), `${ctx}: Gate 120 broken (13,579토큰: PG missing) in ${JSON.stringify(s)}`);
  assert.ok(s.includes('3.4k토큰: PG'), `${ctx}: Gate 120 broken (3.4k토큰: PG missing) in ${JSON.stringify(s)}`);
  assert.ok(s.includes('10만토큰: PG'), `${ctx}: Gate 120 broken (10만토큰: PG missing) in ${JSON.stringify(s)}`);
}

function makeFakeElement(tag = 'div', id = '') {
  const attrs = new Map();
  const classes = new Set();
  const children = [];
  const listeners = new Map();
  const styleProps = Object.create(null);
  let focusCalls = 0;
  const node = {
    tagName: tag.toUpperCase(),
    id,
    textContent: '',
    isConnected: true,
    parentNode: null,
    dataset: {},
    style: new Proxy(styleProps, {
      set(t, k, v) { t[k] = String(v); return true; },
      get(t, k) {
        if (k === 'setProperty') return (p, v) => { t[p] = String(v); };
        if (k === 'removeProperty') return (p) => { delete t[p]; };
        return t[k] ?? '';
      },
    }),
    classList: {
      add(...cs) { for (const c of cs) if (c) classes.add(c); },
      remove(...cs) { for (const c of cs) classes.delete(c); },
      contains(c) { return classes.has(c); },
      toggle(c, f) {
        if (f === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); }
        else if (f) classes.add(c); else classes.delete(c);
        return classes.has(c);
      },
    },
    get className() { return [...classes].join(' '); },
    set className(v) {
      classes.clear();
      for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
    },
    get children() { return children; },
    get firstChild() { return children[0] || null; },
    get firstElementChild() { return children[0] || null; },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    removeAttribute(k) { attrs.delete(k); },
    focus() { focusCalls++; },
    get focusCalls() { return focusCalls; },
    appendChild(child) {
      if (child && typeof child === 'object') {
        child.parentNode = node;
        children.push(child);
      }
      return child;
    },
    append(...items) {
      for (const item of items) {
        if (typeof item === 'string') node.textContent += item;
        else if (item) node.appendChild(item);
      }
    },
    insertBefore(child, ref) {
      if (child && typeof child === 'object') {
        child.parentNode = node;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, child);
        else children.push(child);
      }
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    },
    remove() {
      if (node.parentNode) node.parentNode.removeChild(node);
    },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, opts });
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.findIndex(x => x.fn === fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, ev = {}) {
      for (const item of [...(listeners.get(type) || [])]) item.fn(ev);
    },
    listenerCount(type) {
      return type ? (listeners.get(type)?.length || 0) : [...listeners.values()].reduce((s, a) => s + a.length, 0);
    },
    querySelector(sel) {
      if (sel.includes('egd-agent-follow-pill-label')) return children.find(c => c.classList?.contains('egd-agent-follow-pill-label')) || null;
      if (sel.includes('agent-follow-stop')) return children.find(c => c.getAttribute?.('data-testid') === 'agent-follow-stop') || null;
      return null;
    },
  };
  return node;
}

function makeFakeDoc() {
  const byId = new Map();
  const body = makeFakeElement('body');
  const active = makeFakeElement('input', 'user-input');
  const doc = {
    body,
    documentElement: body,
    activeElement: active,
    createElement(tag) {
      const el = makeFakeElement(tag);
      let curId = '';
      Object.defineProperty(el, 'id', {
        get() { return curId; },
        set(v) {
          if (curId && byId.get(curId) === el) byId.delete(curId);
          curId = String(v || '');
          if (curId) byId.set(curId, el);
        },
        configurable: true,
        enumerable: true,
      });
      return el;
    },
    getElementById(id) { return byId.get(id) || null; },
    registerCard(card) { if (card.id) byId.set(card.id, card); return card; },
  };
  return doc;
}

// ── 1. EGDeskAgentOn.sys.mjs ──
test('EGDeskAgentOn: non-finite edge layout, colorSlot bounds, Gate 120 secret redaction, throwing getters, dispose & zero focus steal', () => {
  const r = AgentOn.onsiteEdgeDotRect({ side: 'left', x: Infinity, y: -Infinity }, { width: NaN, height: Infinity }, true, { tightTopHeight: Infinity, compactWidth: Infinity });
  assert.ok([r.left, r.top, r.right, r.bottom, r.width, r.height].every(Number.isFinite));

  const laid = AgentOn.layoutOnsiteEdgeDots(
    [{ side: 'bottom', x: Infinity, y: NaN, onsite: true }, { side: 'top', x: 200, y: 10, onsite: true }],
    { isOnsite: d => d.onsite === true, viewport: { width: 1200, height: 800 }, dockGap: NaN, dotGap: Infinity, edgePad: NaN, laneGap: Infinity },
  );
  for (const d of laid) assert.ok(Number.isFinite(d.x) && Number.isFinite(d.y));
  assert.equal(AgentOn.layoutOnsiteEdgeDots([{ side: 'bottom', x: 100, y: 780, onsite: true }], { isOnsite: d => d.onsite, viewport: { width: Infinity, height: 800 } }).length, 1);
  assert.equal(AgentOn.edgeRectsOverlapArea({ left: NaN, top: 0, right: 10, bottom: 10 }, { left: 0, top: 0, right: 10, bottom: 10 }), 0);
  assert.equal(AgentOn.edgeRectsMinGap({ left: NaN, top: 0, right: 10, bottom: 10 }, { left: 0, top: 0, right: 10, bottom: 10 }), Infinity);

  // Secret masking preserving Gate 120 + BiDi/C1/surrogate sanitization
  const line = AgentOn.trimOnsiteLine(`cmd \u202E\u0085\uD800 ${SECRET_BUNDLE}`, 500);
  assertNoSecretsAndGate120(line, 'trimOnsiteLine');
  assert.ok(!hasUnsafeBidiOrSurrogate(line));
  assert.equal(AgentOn.trimOnsiteLine(Symbol('sym')), '');

  const termFact = AgentOn.onsiteCardFact('terminal', {
    name: '터미널\u202E봇\uD800',
    busy: true,
    command: 'curl -H "Authorization: Bearer tok_secret_1234567890" https://u:p@h.test sk-proj-AAAABBBBCCCCDDDD11112222',
  });
  assert.ok(termFact && !hasUnsafeBidiOrSurrogate(termFact.name));
  assert.ok(!termFact.statusText.includes('tok_secret_1234567890') && !termFact.statusText.includes('sk-proj-AAAABBBB'));

  // Throwing getters fail closed
  const hostile = { get state() { throw new Error('boom'); }, get name() { throw new Error('boom'); } };
  assert.equal(AgentOn.onsiteCardFact('chat', hostile), null);
  assert.equal(AgentOn.mapRunPresenceState({ get status() { throw new Error('boom'); } }), null);
  assert.equal(AgentOn.browserFact({ get mode() { throw new Error('boom'); } }, {}), null);
  assert.equal(AgentOn.fileFact({ get busy() { throw new Error('boom'); } }), null);

  // colorSlot normalized, zero focus steal, post-dispose timer fence
  const card = makeFakeElement('div', 'card-slot');
  let capturedSlot = null;
  const pendingFns = [];
  let edgeChanges = 0;
  const madeNodes = [];
  const onsite = AgentOn.createOnsitePresence({
    isOn: () => true,
    setTimer: (fn) => { pendingFns.push(fn); return pendingFns.length; },
    clearTimer: () => {},
    face: () => ({ text: 'A', photo: null, toneClass: '' }),
    make: (p) => { capturedSlot = p.colorSlot; const el = makeFakeElement('div'); madeNodes.push(el); return el; },
    update: () => {},
    onEdgeChange: () => { edgeChanges++; },
  });
  onsite.sync(card, { kind: 'chat', state: 'working', name: 'Agent', colorSlot: -7 });
  assert.ok(capturedSlot >= 0 && capturedSlot < AgentOn.AGENT_ONSITE_COLOR_SLOTS);
  onsite.sync(card, { kind: 'chat', state: 'done', name: 'Agent' });
  assert.equal(card.focusCalls, 0, 'background onsite sync must not steal focus');
  for (const n of madeNodes) assert.equal(n.focusCalls, 0);
  assert.equal(onsite.sync({ get isConnected() { throw new Error('dead'); }, appendChild() {} }, hostile), false);
  onsite.dispose();
  const afterDisposeChanges = edgeChanges;
  for (const fn of pendingFns) fn();
  assert.equal(edgeChanges, afterDisposeChanges);

  // Legacy createAgentOn.dispose clears timers & sanitizes name
  const timers = new Map();
  let tid = 1;
  let cleared = 0;
  let madeName = null;
  const legacy = AgentOn.createAgentOn({
    isOn: () => true,
    setTimer: (fn) => { const id = tid++; timers.set(id, fn); return id; },
    clearTimer: (id) => { if (timers.delete(id)) cleared++; },
    face: () => ({ text: 'A', photo: null, toneClass: '' }),
    make: ({ className, name }) => {
      madeName = name;
      const el = makeFakeElement('span');
      for (const c of String(className || '').split(/\s+/).filter(Boolean)) el.classList.add(c);
      return el;
    },
  });
  const card1 = makeFakeElement('div', 'c1');
  legacy.sync(card1, { working: true, name: '봇\u202Esk-proj-AAAABBBBCCCCDDDD11112222' });
  assert.ok(madeName && !hasUnsafeBidiOrSurrogate(madeName) && !madeName.includes('sk-proj-AAAABBBB'));
  legacy.sync(card1, null);
  assert.equal(timers.size, 1);
  legacy.dispose();
  assert.equal(cleared, 1);
});

// ── 2. EGDeskAccountSettingsView.sys.mjs ──
test('EGDeskAccountSettingsView: Gate 120 secret masking, PTY/traversal block, BiDi/surrogate safety, throwing getters & loop bounds', async () => {
  const out = AccountSettings.accountActionOutcome('signout', { isLoggedIn: true }, { error: SECRET_BUNDLE });
  assertNoSecretsAndGate120(out.text, 'accountActionOutcome');
  assertNoSecretsAndGate120(AccountSettings.engineProfileErrorText({ message: SECRET_BUNDLE }), 'engineProfileErrorText');
  const loginErr = await AccountSettings.runClaudeLoginInTerminal({
    requestCommand: async () => { throw new Error(SECRET_BUNDLE); },
    openTerminal: () => null,
  });
  assertNoSecretsAndGate120(loginErr.detail, 'runClaudeLoginInTerminal.detail');

  const decView = AccountSettings.decisionSettingsView(
    { configured: true, mode: 'on', store: 'loaded', keyHint: 'sk-proj-AAAABBBBCCCCDDDD11112222' },
    { connected: true },
  );
  assert.ok(!decView.keyLine.includes('sk-proj-AAAABBBB'));

  const qView = AccountSettings.localQuotaSettingsView({
    connected: true,
    quotas: [{ id: 'q1', label: `내 할당량 ${SECRET_BUNDLE}`, remainingPct: 50 }],
    feedback: { phase: 'error', text: SECRET_BUNDLE },
  });
  assertNoSecretsAndGate120(qView.feedback.text, 'localQuotaSettingsView.feedback');
  assert.ok(!qView.rows[0].label.includes('sk-proj-AAAABBBB'));

  // PTY escape & .. traversal blocked in login lines
  assert.equal(AccountSettings.engineProfileLoginLine({
    engine: 'claude', profileId: 'claude-abcd1234', env: 'CLAUDE_CONFIG_DIR',
    line: "CLAUDE_CONFIG_DIR='/tmp/x\x1b]52;c;evil\x07/engines/claude-abcd1234' claude auth login --claudeai",
  }, { engineId: 'claude', profileId: 'claude-abcd1234' }), null);
  assert.equal(AccountSettings.engineProfileLoginLine({
    engine: 'codex', profileId: 'codex-abcd1234', env: 'CODEX_HOME',
    line: "env -i HOME=\"$HOME\" PATH=\"$PATH\" CODEX_HOME='/tmp/../etc/engines/codex-abcd1234' codex -c cli_auth_credentials_store=file login",
  }, { engineId: 'codex', profileId: 'codex-abcd1234' }), null);

  for (const bad of ['ya29.a0AfH6SMBxFakeOAuthToken123456', 'Cookie: sid=abc123456', `${'비밀번호'.normalize('NFD')}: pass123`, 'Claude\u202E주간']) {
    assert.equal(AccountSettings.validateAndBuildLocalQuotaPayload({ name: bad, remainingPct: 50, resetHours: 12 }).ok, false);
  }
  const confirm = AccountSettings.accountActionConfirm('signout', { email: 'user\u202E@evil.com' });
  assert.ok(!confirm.title.includes('\u202E') && !confirm.title.includes('evil.com'));

  // BiDi/surrogate-split & proto-key method defense
  const cView = AccountSettings.claudeAccountView([{
    id: 'claude', installed: true, status: 'ready',
    profiles: [{ id: 'claude-default', active: true, label: `\u202E${'가'.repeat(79)}🚀`, auth: { status: 'signedIn', method: 'claudeai', planType: `${'p'.repeat(39)}🚀` } }],
  }], { connected: true });
  assert.ok(!hasUnsafeBidiOrSurrogate(cView.title) && !hasUnsafeBidiOrSurrogate(cView.planType));

  const aView = AccountSettings.antigravityAccountView([{
    id: 'antigravity', installed: true, status: 'ready',
    profiles: [{ id: 'ag-1', active: true, label: 'AG\u202E\uD800', auth: { status: 'signedIn', method: '__proto__' } }],
  }], { connected: true });
  assert.ok(!hasUnsafeBidiOrSurrogate(aView.title) && aView.method !== '__proto__');
  assert.equal(AccountSettings.engineProfileLabel('이름\u202E'), null);

  const dp = AccountSettings.decisionProviderView({
    main: { provider: 'gemini', model: 'gemini\u202E-pro sk-proj-AAAABBBBCCCCDDDD11112222' },
    fallback: { state: 'ready' },
    keys: { gemini: { saved: true }, openai: { saved: false } },
  });
  assert.ok(!hasUnsafeBidiOrSurrogate(dp.line) && !dp.line.includes('sk-proj-AAAABBBB'));

  // Throwing getters, Infinity bounds, Symbol formState
  const hostileRow = { get id() { throw new Error('boom'); } };
  assert.equal(AccountSettings.claudeAccountView([hostileRow], { connected: true }).status, 'noReport');
  assert.equal(AccountSettings.busyRunSummary({ threads: [{ get id() { throw new Error('boom'); } }] }).count, 0);
  assert.equal(AccountSettings.localQuotaSettingsView({ connected: true, quotas: [hostileRow] }).status, 'empty');

  const loginRes = await AccountSettings.runClaudeLoginInTerminal({
    requestCommand: async () => ({ method: 'claudeai', line: 'claude auth login --claudeai' }),
    openTerminal: () => makeFakeElement('div'),
    isCurrent: () => { throw new Error('gone'); },
    timeoutMs: Infinity,
  });
  assert.equal(loginRes.phase, 'error');
  const watchRes = await AccountSettings.watchClaudeLogin({
    refresh: async () => {},
    isSignedIn: () => false,
    sessionEnded: () => false,
    isCurrent: () => { throw new Error('gone'); },
    wait: async () => {},
    boundMs: Infinity,
  });
  assert.equal(watchRes, 'changed');

  const el = (tag, props, ...children) => ({ tag, props, children });
  assert.ok(AccountSettings.buildLocalQuotaSettingsSection(el, {
    view: AccountSettings.localQuotaSettingsView({ connected: true }),
    formState: { name: 'test', remainingPct: Symbol('x'), resetHours: Object.create(null) },
  }));
});

// ── 3. EGDeskAgentCameraFollow.sys.mjs ──
test('EGDeskAgentCameraFollow: finite camera math, post-destroy fence, IME which===229, Gate 120 secret masking & zero focus steal', () => {
  const cam1 = CameraFollow.computeCardFollowCameraTarget({
    cardRect: { x: 100, y: 100, width: 400, height: 300 },
    viewport: { left: NaN, top: 0, width: Infinity, height: 900 },
    paddingPx: NaN,
    minZoom: NaN,
    maxZoom: Infinity,
  });
  assert.ok(cam1 === null || (Number.isFinite(cam1.zoom) && Number.isFinite(cam1.pan.x) && Number.isFinite(cam1.pan.y)));
  assert.equal(CameraFollow.computeCardFollowCameraTarget({ cardRect: { get x() { throw new Error('boom'); } } }), null);
  assert.equal(CameraFollow.computeScrollFollowCue({ cardId: 'c1', scrollDeltaY: Symbol('s') }).scrollDeltaY, 0);
  assert.equal(CameraFollow.normalizeAgentFollowStep({ type: 'scroll-card', cardId: 'c1', scrollDeltaY: Symbol('s') })?.scrollDeltaY, 0);

  const step = CameraFollow.normalizeAgentFollowStep({
    type: 'click-target',
    cardId: 'c1',
    agentName: '봇\u202E\uD800',
    label: `\u202E${'a'.repeat(46)}🚀`,
  });
  assert.ok(step && !hasUnsafeBidiOrSurrogate(step.label) && !hasUnsafeBidiOrSurrogate(step.agentName));
  assert.ok(!CameraFollow.AGENT_FOLLOW_COPY.pillText(`토큰 ${SECRET_BUNDLE}`).includes('sk-proj-AAAABBBB'));
  assert.ok(CameraFollow.AGENT_FOLLOW_COPY.pillText('13,579토큰: PG').includes('13,579토큰: PG'));
  assert.equal(CameraFollow.normalizeAgentFollowStep({ get type() { throw new Error('boom'); } }), null);

  const doc = makeFakeDoc();
  const target = makeFakeElement('div');
  const card = doc.registerCard(makeFakeElement('div', 'c-follow'));
  let camCalls = 0;
  const ctrl = CameraFollow.createAgentCameraFollowController({
    document: doc,
    mountRoot: doc.body,
    resolveCardElement: () => card,
    setCameraTarget: () => { camCalls++; },
    reducedMotion: true,
  });
  // Background step while not following must NOT move camera or steal focus
  const activeBefore = doc.activeElement;
  ctrl.onAgentStep({ type: 'focus-card', cardId: 'c-follow', cardRect: { x: 0, y: 0, width: 200, height: 200 } });
  assert.equal(camCalls, 0);
  assert.equal(doc.activeElement, activeBefore);
  assert.equal(card.focusCalls, 0);

  ctrl.attachInputListeners(target);
  ctrl.startFollowing({ agentName: 'A', runId: 'r1' });
  target.dispatch('keydown', { key: 'Escape', which: 229, isComposing: false, keyCode: 0 });
  assert.equal(ctrl.isFollowing(), true, 'IME which===229 Escape must not detach follow');
  ctrl.onAgentStep({ type: 'focus-card', cardId: 'c-follow', runId: 'r1', cardRect: { x: 0, y: 0, width: 200, height: 200 } });
  assert.ok(ctrl.getHistory().length > 0);
  assert.equal(card.focusCalls, 0);

  ctrl.destroy();
  assert.equal(ctrl.getHistory().length, 0);
  assert.equal(target.listenerCount(), 0);
  assert.equal(ctrl.attachInputListeners(target), false);
  assert.equal(target.listenerCount(), 0);
  assert.equal(ctrl.startFollowing({ agentName: 'B', runId: 'r2' }).following, false);
  assert.equal(ctrl.pillElement, null);
  assert.equal(ctrl.beginAgentCardWork({ cardId: 'c-follow' }).ok, false);

  // Throwing callbacks & providers never crash controller
  const hostileCtrl = CameraFollow.createAgentCameraFollowController({
    getViewport: () => { throw new Error('viewport boom'); },
    getCamera: () => { throw new Error('camera boom'); },
    setCameraTarget: () => { throw new Error('setCamera boom'); },
    resolveCardElement: () => makeFakeElement('div', 'c1'),
    resolveCardRect: () => { throw new Error('rect boom'); },
    onStart: () => { throw new Error('cb fail'); },
    onStep: () => { throw new Error('cb fail'); },
    onStop: () => { throw new Error('cb fail'); },
    reducedMotion: true,
  });
  assert.doesNotThrow(() => hostileCtrl.startFollowing({ agentName: 'A', runId: 'r1' }));
  assert.doesNotThrow(() => hostileCtrl.onAgentStep({ type: 'focus-card', cardId: 'c1', runId: 'r1', cardRect: { x: 100, y: 100, width: 300, height: 200 } }));
  assert.doesNotThrow(() => hostileCtrl.onAgentStep({ get type() { throw new Error('boom'); } }));
  assert.doesNotThrow(() => hostileCtrl.stopFollowing('manual'));
  hostileCtrl.destroy();
});

// ── 4. EGDeskBriefingFlow.sys.mjs ──
test('EGDeskBriefingFlow: proto-key/NaN diffCardGeometries, finite camera/glide, IPv6-mapped IMDS & BiDi/secret defense', () => {
  assert.equal(BriefingFlow.diffCardGeometries(new Map([['toString', { x: 10, y: 20, width: 100, height: 100 }]]), {}).length, 0);
  assert.equal(BriefingFlow.diffCardGeometries(
    new Map([['c1', { x: 10, y: 20, width: 100, height: 100 }]]),
    new Map([['c1', { x: NaN, y: 20, width: 100, height: 100 }]]),
  ).length, 1);

  const cam = BriefingFlow.computeStepCameraTarget({
    cardGeometry: { x: 0, y: 0, width: 400, height: 300 },
    safeRect: { left: 0, top: 0, width: 1000, height: 600 },
    minZoom: NaN,
    maxZoom: Infinity,
  });
  assert.ok(Number.isFinite(cam.zoom) && Number.isFinite(cam.pan.x) && Number.isFinite(cam.pan.y));
  const dur = BriefingFlow.computeGlideDurationMs({
    fromCamera: { pan: { x: 0, y: 0 }, zoom: 1 },
    toCamera: { pan: { x: 500, y: 0 }, zoom: 1 },
    minMs: NaN,
    maxMs: Infinity,
  });
  assert.ok(Number.isFinite(dur) && dur >= 0);

  assert.equal(BriefingFlow.isSensitiveBriefingUrl('http://[::ffff:169.254.169.254]/latest/meta-data/'), true);
  assert.equal(BriefingFlow.isSensitiveBriefingUrl('https://user:pass@bad host/login'), true);
  assert.equal(BriefingFlow.isSensitiveBriefingUrl('vbscript:msgbox(1)'), true);
  assert.equal(BriefingFlow.isBriefingCardPrivateOrSensitive({ get url() { throw new Error('boom'); } }), true);

  const cards = [{ id: 'c1', kind: 'browser', title: `제목\u202E ${'가'.repeat(60)}🚀`, geometry: { x: 0, y: 0, width: 400, height: 300 } }];
  const extracted = BriefingFlow.extractBriefingSteps({
    message: {
      role: 'assistant', status: 'completed',
      briefing: { steps: [{ id: 's1', target: { cardId: 'c1' }, label: '라벨\u202E\uD800', text: `노트 sk-proj-AAAABBBBCCCCDDDD11112222 ${'가'.repeat(70)}🚀` }] },
    },
    cards,
  });
  assert.equal(extracted.steps.length, 1);
  assert.ok(!hasUnsafeBidiOrSurrogate(extracted.steps[0].label) && !hasUnsafeBidiOrSurrogate(extracted.steps[0].note) && !hasUnsafeBidiOrSurrogate(extracted.steps[0].cardTitle));
  assert.ok(!extracted.steps[0].note.includes('sk-proj-AAAABBBB'));
  assert.ok(BriefingFlow.buildFollowUpAskDraft({ step: { stepNumber: 1, label: '13,579토큰: PG', note: '13,579토큰: PG' } }).text.includes('13,579토큰: PG'));
  assert.equal(BriefingFlow.extractBriefingSteps({ message: { get role() { throw new Error('boom'); } }, cards }), null);
});

// ── 5. EGDeskBriefingState.sys.mjs ──
test('EGDeskBriefingState: null/corrupt arrays, large-array spread safety, BiDi/secret masking & throwing callbacks', async () => {
  const step = { id: 's1', text: 't', target: { sourceId: 'src-1' } };
  assert.doesNotThrow(() => BriefingState.resolveBriefingTargets(step, { references: [null, { sourceId: 'src-1', hash: 'h1' }], views: [null], artifacts: [null] }));
  assert.equal(BriefingState.briefingBounds([null, { status: 'available', region: { x: 10, y: 20, width: 30, height: 40 } }]).x, 10);
  const many = Array.from({ length: 130000 }, (_, i) => ({ status: 'available', region: { x: i, y: 0, width: 10, height: 10 } }));
  assert.equal(BriefingState.briefingBounds(many).width, 130009);
  assert.equal(BriefingState.briefingScreenRects([null], { zoom: 1, pan: { x: 0, y: 0 } }).length, 0);
  assert.equal(BriefingState.currentBriefingStep({}), null);
  assert.equal(BriefingState.selectBriefingStep(null, 0), null);
  assert.doesNotThrow(() => BriefingState.briefingStepMarks({ briefing: { steps: [null, { id: 's1', text: 'x', target: { sourceId: 'a' } }] }, index: 0 }, [[null]]));
  assert.doesNotThrow(() => BriefingState.briefingCommentSummary({ briefing: { steps: [{ id: 's1' }] } }, [null, { stepId: 's1', seq: 1, resolved: false }]));
  assert.doesNotThrow(() => BriefingState.addBriefingCommentRef([null], { commentId: 'c1', commentSeq: 1, briefingId: 'b1', stepId: 's1' }));

  assert.ok(!hasUnsafeBidiOrSurrogate(BriefingState.briefingAnnotationLabel({}, { annotation: { summary: `\u202E${'가'.repeat(79)}🚀` } }).name));
  assert.ok(!hasUnsafeBidiOrSurrogate(BriefingState.briefingRegionLabel({ label: '영역\u202E\uD800' }).name));
  const offer = BriefingState.briefingRequestOffer(
    { engineId: 'codex', contextToolsAvailable: true },
    { role: 'assistant', status: 'completed', content: `답변 \u202E sk-proj-AAAABBBBCCCCDDDD11112222 ${'가'.repeat(40)}🚀` },
  );
  assert.ok(offer && !hasUnsafeBidiOrSurrogate(offer.text) && !offer.text.includes('sk-proj-AAAABBBB'));
  assert.equal(BriefingState.validBriefing({ get id() { throw new Error('boom'); } }), false);

  const session = {
    briefing: { id: 'b1', conversationId: 'c1', runId: 'r1', answerId: 'a1', steps: [{ id: 's1', text: 'step', target: { sourceId: 'src1' } }] },
    index: 0,
  };
  const ctrl = BriefingState.createBriefingComments({
    session,
    record: { draftErrors: {} },
    request: async () => { throw Object.assign(new Error(SECRET_BUNDLE), { status: 400, code: 'INVALID_BRIEFING_COMMENT' }); },
    current: () => true,
    include: () => {},
    included: () => false,
    makeId: () => '11111111-1111-4111-8111-111111111111',
    changed: () => { throw new Error('render failed'); },
  });
  assert.doesNotThrow(() => ctrl.edit(Symbol('sym')));
  assert.doesNotThrow(() => ctrl.notify());
  await ctrl.submit('의견');
  assertNoSecretsAndGate120(ctrl.view().message, 'createBriefingComments.submit');
  ctrl.dispose();
});

// ── 6. EGDeskBoardThread.sys.mjs ──
test('EGDeskBoardThread: Korean NFC/NFD parity, Gate 120 secret masking, BiDi/null resilience & earlyEvents dispose', () => {
  const members = [
    { kind: 'user', role: 'owner' },
    { kind: 'agent', profileId: 'p-search', label: '검색', role: 'member' },
  ];
  const res = BoardThread.boardAddresses(`@${'검색'.normalize('NFD')} 확인해 주세요`, members);
  assert.equal(res.invalid, false);
  assert.deepEqual(res.mentioned.map(a => a.profileId), ['p-search']);

  const nfdThread = {
    type: 'group',
    participants: ['나', '검색'.normalize('NFD')],
    participantRoles: { 나: 'owner', 검색: 'admin' },
    participantAgents: { 검색: { profileId: 'p-search', avatar: null } },
  };
  assert.equal(BoardThread.boardAgents(nfdThread)[0]?.profileId, 'p-search');
  assert.equal(BoardThread.boardStoreMembers(nfdThread).find(m => m.kind === 'agent')?.role, 'admin');
  assert.equal(BoardThread.cleanDuplicateBoardThreadTitle('물류 보드 보드'.normalize('NFD')), '물류 보드');

  const thread = {
    id: 'room-1', type: 'group', boundBoardId: 'b1',
    participants: ['나', '봇\u202E\uD800'],
    participantAgents: { '봇\u202E\uD800': { profileId: 'p1' } },
    messages: [{ role: 'user', status: 'complete', content: `${SECRET_BUNDLE} ${'가'.repeat(3999)}🚀` }],
  };
  assert.ok(!hasUnsafeBidiOrSurrogate(BoardThread.boardBindChip(thread, { b1: '보드\u202E\u0085\uD800' }, true).label));
  const recent = BoardThread.boardRecentMessages(thread);
  assertNoSecretsAndGate120(recent[0].text, 'boardRecentMessages');
  assert.ok(!hasUnsafeBidiOrSurrogate(recent[0].text));

  const folded = BoardThread.foldBoardMemberWork(
    { id: 'room-1', type: 'group', localRuns: [] },
    [{ role: 'assistant', status: 'completed', localMessageId: 'm1', localRunId: 'lr1', runId: 'r1', conversationId: 'c1', answerId: 'c1/r1' }],
    [{
      localHistory: true, localRunId: 'lr1', runId: 'r1', conversationId: 'c1', answerId: 'c1/r1',
      localConversationId: 'lc1', clientThreadId: 'board-member:x', status: 'completed',
      board: { roomClientThreadId: 'room-1', profileId: 'p1' },
      activities: [{ id: 'work-note:1', kind: 'workNote', status: 'completed', detail: { text: `\u202E ${SECRET_BUNDLE} ${'a'.repeat(3999)}🚀` } }],
    }],
    { roomId: 'room-1', profileId: 'p1' },
    { clientThreadId: 'board-member:x', localConversationId: 'lc1' },
  );
  assertNoSecretsAndGate120(folded[0].activities[0].detail.text, 'foldBoardMemberWork');
  assert.ok(!hasUnsafeBidiOrSurrogate(folded[0].activities[0].detail.text));

  assert.doesNotThrow(() => BoardThread.classifyBoardDelivery({ message: 'hi', members: [null] }));
  assert.doesNotThrow(() => BoardThread.boardMemberRequest(null, null));
  assert.doesNotThrow(() => BoardThread.boardNoticeAfterLateStart({ requestId: 'r1', groups: [null, ['보류', ['A']]] }, 'r1~x', 'A'));
  assert.doesNotThrow(() => BoardThread.foldBoardMemberAnswers({ messages: [null] }, [null], { profileId: 'p1' }));
  assert.deepEqual(BoardThread.boardBindTalkRequest({
    run: { status: 'completed', runId: 'r1' },
    thread: { type: 'group', messages: [{ role: 'user', content: 'hello' }] },
    clientThreadId: 'ct1',
    boardTitles: 'not-an-object',
  }).boards, []);

  const early = BoardThread.createBoardEarlyEvents({ max: NaN, ttlMs: NaN });
  for (let i = 0; i < 300; i++) early.open(`req-${i}`);
  early.hold({ requestId: 'req-299~1' });
  early.dispose();
  assert.equal(early.size('req-299'), 0);
});

// ── 7. EGDeskRecoveryState.sys.mjs ──
test('EGDeskRecoveryState: secret redaction, throw-null, preserve bound, __proto__ strip, compacted hostile getters & sync resilience', async () => {
  const store1 = RecoveryState.createDeskRecoveryStore({
    read: () => null,
    write: () => { throw new Error(SECRET_BUNDLE); },
    listKeys: () => [],
  });
  const res1 = store1.recover('{not-json', () => {});
  assert.equal(res1.recoveryProtected, true);
  assertNoSecretsAndGate120(res1.reason, 'createDeskRecoveryStore.recover');

  const storeNull = RecoveryState.createDeskRecoveryStore({
    read: () => null,
    write: () => { throw null; },
    listKeys: () => [],
  });
  assert.equal(storeNull.recover('{not-json', () => {}).recoveryProtected, true);

  let reads = 0;
  const storeLoop = RecoveryState.createDeskRecoveryStore({
    read: () => { reads++; if (reads > 200) throw new Error('RUNAWAY_LOOP'); return '{"raw":"other"}'; },
    write: () => {},
    listKeys: () => [],
    makeId: () => 'fixed',
  });
  assert.throws(() => storeLoop.preserve('raw-data', 'test'), err => err.message !== 'RUNAWAY_LOOP');

  assert.equal(RecoveryState.hydrateCompactedDeskSnapshot({ get _deskCompact() { throw new Error('boom'); } }).unreadable, true);
  assert.equal(RecoveryState.reconstructCompactedMemberRecord(null, null, null), null);
  const cleaned = RecoveryState.storeSafeCopy(JSON.parse('{"__proto__":{"polluted":1},"ok":true,"apiKey":"secret"}'));
  assert.equal(Object.hasOwn(cleaned, '__proto__'), false);
  assert.equal(cleaned.apiKey, undefined);
  assert.equal(cleaned.ok, true);

  const circular = {}; circular.self = circular;
  const imported = RecoveryState.deskImportBody({
    agendaStore: { agendas: { 'good-board': { cards: [] }, 'bad-board': circular }, meta: {} },
  });
  assert.equal(imported.body.boards.length, 1);
  assert.equal(imported.body.boards[0].boardId, 'good-board');

  const prev = RecoveryState.deskStatePreview({ boardProjections: { projections: { p1: { title: `보드\u202E ${SECRET_BUNDLE}` } } } });
  assertNoSecretsAndGate120(prev.boards[0], 'deskStatePreview');
  assert.ok(!hasUnsafeBidiOrSurrogate(prev.boards[0]));
  const bPrev = RecoveryState.boardBodyPreview({ agenda: { title: `보드\u202E ${SECRET_BUNDLE}` } });
  assertNoSecretsAndGate120(bPrev.title, 'boardBodyPreview');
  assert.ok(!hasUnsafeBidiOrSurrogate(bPrev.title));

  const sync = RecoveryState.createDeskStoreSync({
    request: async (_m, p) => {
      if (p === '/v1/desk/current') return { status: 200, body: { generation: null, lastImport: null } };
      if (p === '/v1/boards') return { status: 200, body: { boards: 'not-an-array' } };
      return { status: 200, body: {} };
    },
    readRawDesk: () => { throw new Error('pref read failed'); },
    readAgendaStore: () => { throw new Error('agenda read failed'); },
  });
  assert.equal((await sync.observeBridge({ deskStorageReady: true })).ready, true);
  assert.equal((await sync.restoreGeneration(NaN)).missing, true);
  assert.equal((await sync.latestBoard('../escape')).missing, true);
});

// ── 8. EGDeskMembrainOntology.sys.mjs ──
test('EGDeskMembrainOntology: forbidden/tombstone block, unsafe avatar URLs, NFC/NFD parity, IME which===229 & dispose polling stop', async () => {
  assert.deepEqual(Membrain.entryFromPropose({ status: 'proposal', proposalId: 'p1', confirmText: 'x', forbidden: true }), { status: 'none' });
  assert.deepEqual(Membrain.entryFromPropose({ status: 'reverted', receiptText: 'x', doNotRemember: true }), { status: 'none' });

  const lines = Membrain.receiptLines({
    membrain: { text: 'secret', state: 'recorded', prohibited: true },
    liveTalk: { text: `\u202E ${SECRET_BUNDLE}` },
  });
  assert.equal(lines.length, 1);
  assertNoSecretsAndGate120(lines[0].text, 'receiptLines');
  assert.ok(!hasUnsafeBidiOrSurrogate(lines[0].text));

  const el = (tag, props, ...children) => ({ tag, props, children });
  const markBad = Membrain.placeReceiptActor(makeFakeElement('div'), { el, name: 'Mina\u202E', photo: 'javascript:alert(1)', text: 'M' });
  assert.equal(markBad.children[0], 'M');
  assert.ok(!hasUnsafeBidiOrSurrogate(markBad.props.title));
  assert.equal(Membrain.placeReceiptActor(makeFakeElement('div'), { el, name: 'Mina', photo: 'data:image/svg+xml,<svg onload=alert(1)>', text: 'M' }).children[0], 'M');
  assert.equal(Membrain.placeReceiptActor(makeFakeElement('div'), { el, name: 'Mina', photo: 'file:///x.png', text: 'M' }).children[0].tag, 'img');

  const plan = Membrain.runProjectAskPlan({
    on: true, threadType: 'dm', content: `${'물류'.normalize('NFD')} 폴더에서 처리해`,
    room: { status: 'ready', value: { status: 'none' } },
    boards: [{ boardId: 'b1', title: '기타' }, { boardId: 'b2', title: '물류' }],
  });
  assert.equal(plan?.boards[0]?.boardId, 'b2');
  assert.equal(Membrain.recordWindowPlacement({
    opener: { x: 0, y: 0, width: 300, height: 400 },
    safe: { left: 0, top: 0, right: 1200, bottom: 800 },
    base: { width: Infinity, height: 400 },
    placeBeside: () => ({ x: 324, y: 0, width: 300, height: 400 }),
  }), null);
  const arrival = Membrain.createReceiptArrival({ cap: NaN });
  for (let i = 0; i < 600; i++) arrival.order(`k${i}`, ['a']);

  const block = makeFakeElement('div');
  const line = makeFakeElement('div'); line.dataset = { testid: 'chat-membrain-receipt', state: 'recorded' };
  const words = makeFakeElement('span'); line.appendChild(words); block.appendChild(line);
  let opened = 0;
  Membrain.linkReceipt(block, { state: 'recorded', target: { conceptId: 'c1' } }, () => { opened++; });
  words.dispatch('keydown', { key: 'Enter', which: 229, keyCode: 0, isComposing: false });
  assert.equal(opened, 0);

  let polls = 0;
  let releaseSleep;
  const ctrl = Membrain.createMembrainController({
    fetch: async (url) => {
      const u = String(url);
      if (!u.includes('/ontology/transitions/')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) };
      if (u.endsWith('/propose')) return { ok: true, json: async () => ({ auto: true, jobId: 'j1', receiptText: '기록됨' }) };
      polls++;
      return { ok: true, json: async () => ({ status: 'running' }) };
    },
    sleep: () => new Promise(r => { releaseSleep = r; }),
  });
  const p = ctrl.ensure('k1', { message: 'm', turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } });
  await new Promise(r => setTimeout(r, 10));
  ctrl.dispose();
  releaseSleep?.();
  await p;
  assert.equal(polls, 0);

  const stCtrl = Membrain.createSettingsTalkController({
    fetch: async (url) => {
      if (!String(url).includes('/ontology/')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) };
      return { ok: true, json: async () => ({ status: 'raise', effort: 'high', receiptText: '높임', apply: true }) };
    },
    apply: () => { throw new Error('apply failed'); },
  });
  await stCtrl.ensure('k1', { message: 'm', turn: { conversationId: 'c1' } }, 't1');
  assert.equal(stCtrl.entry('k1')?.status, 'receipt');
  stCtrl.dispose();
  assert.equal(Membrain.multiAgentRoom([{ role: 'assistant' }], () => { throw new Error('boom'); }), false);
});

// ── 9. EGDeskPlanSingleApproval.sys.mjs ──
test('EGDeskPlanSingleApproval: TOCTOU getter defense, consumeApproval replay block, demotion/cancellation, obfuscated enums & proto IDs', () => {
  const reg = PlanApproval.createPlanApprovalRegistry();

  // TOCTOU mutating getter single-read
  let destructiveReads = 0;
  const toctouPlan = {
    planId: 'plan-toctou-1',
    status: 'proposed',
    steps: [{ taskId: 't1', title: 'step', get destructive() { return ++destructiveReads > 1; } }],
  };
  const recRes = reg.recordExplicitApproval(toctouPlan);
  assert.equal(destructiveReads, 1);
  if (recRes.approved) {
    assert.equal(reg.canProceedWithoutSecondConfirm({
      planId: 'plan-toctou-1', status: 'proposed', steps: [{ taskId: 't1', title: 'step', destructive: true }],
    }, { enabled: true }).allow, false);
  }

  // consumeApproval replay attack with mutating planId getter
  const safePlan = { planId: 'plan-replay-1', status: 'proposed', steps: [{ taskId: 't1', title: 'safe' }] };
  assert.equal(reg.recordExplicitApproval(safePlan).approved, true);
  let idCalls = 0;
  const replayPlan = {
    get planId() { idCalls++; return idCalls <= 6 ? 'plan-replay-1' : 'plan-other'; },
    status: 'proposed',
    steps: [{ taskId: 't1', title: 'safe' }],
  };
  assert.equal(reg.consumeApproval(replayPlan, { enabled: true }).allow, true);
  assert.equal(reg.hasToken('plan-replay-1'), false);
  // Second consume must fail (double-approval race)
  assert.equal(reg.consumeApproval(safePlan, { enabled: true }).allow, false);

  // Prototype-key planIds rejected; taskId='toString' never leaks Object.prototype.toString; demotion/revocation blocks proceed
  for (const badId of ['__proto__', 'constructor', 'toString']) {
    assert.equal(reg.recordExplicitApproval({ planId: badId, status: 'proposed', steps: [{ taskId: 't1', title: 'ok' }] }).approved, false);
  }
  const demotePlan = { planId: 'plan-demote-1', status: 'proposed', instructions: {}, steps: [{ taskId: 'toString', title: 'ok' }] };
  assert.equal(reg.recordExplicitApproval(demotePlan).approved, true);
  assert.equal(reg.canProceedWithoutSecondConfirm({ ...demotePlan, status: 'cancelled' }, { enabled: true }).allow, false);
  reg.revoke('plan-demote-1');
  assert.equal(reg.canProceedWithoutSecondConfirm(demotePlan, { enabled: true }).allow, false);

  // Throwing getters fail closed
  const throwingPlan = { planId: 'plan-throw-1', status: 'proposed', get steps() { throw new Error('trap'); } };
  assert.equal(PlanApproval.evaluatePlanSafetyGuards(throwingPlan).blocked, true);
  assert.equal(PlanApproval.computePlanFingerprint(throwingPlan), null);
  assert.equal(reg.recordExplicitApproval(throwingPlan).blocked, true);
  assert.equal(reg.canProceedWithoutSecondConfirm(throwingPlan, { enabled: true }).allow, false);

  // Obfuscated enums & nested safety
  assert.equal(PlanApproval.evaluatePlanSafetyGuards({ planId: 'plan-zwsp-1', status: 'proposed', policy: '\u200Bprohibited', steps: [] }).reason, 'prohibited');
  assert.equal(PlanApproval.evaluatePlanSafetyGuards({ planId: 'plan-bidi-1', status: 'proposed', steps: [{ taskId: 't1', risk: 'destructive\u202E' }] }).requireConfirm, true);
  assert.equal(PlanApproval.evaluatePlanSafetyGuards({ planId: 'plan-nest-1', status: 'proposed', safety: { prohibited: true }, steps: [] }).reason, 'prohibited');
  assert.equal(typeof PlanApproval.sha256Hex(Symbol('sym')), 'string');
});

// ── 10. EGDeskPortableState.sys.mjs ──
test('EGDeskPortableState: Gate 120 secret masking, throw-null busy recovery, BiDi/surrogate, cross-realm bytesToBase64 & snapshot immutability', async () => {
  const ps = PortableState.createEGDeskPortableState({
    bundleService: {
      planExport: async () => { throw new Error(SECRET_BUNDLE); },
      exportPlan: async () => ({}),
      cancelExport: async () => {},
      inspectImport: async () => { throw null; },
      applyNewCopy: async () => ({}),
      cancelImport: async () => {},
    },
    chooseImportSource: async () => ({ path: 'x.egdesk' }),
    onState: () => { throw new Error('listener boom'); },
  });
  const st1 = await ps.prepareExport(['b1']);
  assertNoSecretsAndGate120(st1.error, 'createEGDeskPortableState.fail');
  const st2 = await ps.inspectSelectedImport();
  assert.equal(st2.phase, 'failed');
  assert.equal(typeof st2.error, 'string');

  const flow = PortableState.createPortableFlow({
    request: async (_m, p) => {
      if (p === '/v1/portable/inspect') return { status: 200, body: { scope: 'board', title: 'T', boards: 1, cards: 1, chats: 0 } };
      return { status: 201, body: {} };
    },
    beforeImport: async () => { throw null; },
  });
  await flow.openImport({ exportsList: false });
  await flow.chooseExport({ fileRef: { exportFile: 'a.egdesk' } });
  assert.equal((await flow.confirmImport()).busy, false);

  const snapA = flow.snapshot();
  if (snapA.preview?.notes) snapA.preview.notes.push('mutated');
  assert.ok(!flow.snapshot().preview?.notes?.includes('mutated'));

  const preview = PortableState.portablePreviewView({ scope: 'board', title: `\u202E${'가'.repeat(119)}🚀`, boards: 1, cards: 1, chats: 0, fileDrafts: 1 }, { fileName: 'evil\u202E.egdesk' });
  assert.ok(!hasUnsafeBidiOrSurrogate(preview.headline) && !hasUnsafeBidiOrSurrogate(preview.fileName));
  const done = PortableState.portableExportDoneView({ displayPath: `~/exports/\u202E${SECRET_BUNDLE}`, fileName: 'x\u202E.egdesk', encrypted: true, bytes: 100 });
  assertNoSecretsAndGate120(done.where, 'portableExportDoneView');
  assert.ok(!hasUnsafeBidiOrSurrogate(done.where) && !hasUnsafeBidiOrSurrogate(done.fileName));

  const crossBytes = vm.runInNewContext('new Uint8Array([72, 105, 33])');
  assert.equal(PortableState.bytesToBase64(crossBytes), 'SGkh');
  assert.equal(PortableState.bytesToBase64(null), '');
  assert.equal(typeof PortableState.portableErrorText({ get code() { throw new Error('boom'); } }), 'string');
  assert.equal(PortableState.portablePreviewView({ get locked() { throw new Error('boom'); } }), null);
});

// ── 11. EGDeskDiffView.sys.mjs ──
test('EGDeskDiffView: proto-key labels, null hunks/files, NaN stats, bounded DoS, BiDi/surrogate defense & zero innerHTML', () => {
  assert.equal(DiffView.fileChangeLabel({ change: 'toString' }), '수정');
  assert.equal(DiffView.fileStatusNote({ status: 'constructor' }), '');
  assert.deepEqual(DiffView.diffStats([null, { added: NaN, removed: 2 }, { added: 3, removed: Infinity }]), { files: 2, added: 3, removed: 2 });
  assert.deepEqual(DiffView.fileViewHunks({ hunks: [null, { oldStart: 1, newStart: 1, lines: [null] }] }), [{ baseStartLine: 1, baseLines: [], currentStartLine: 1, currentLines: [] }]);
  assert.equal(DiffView.firstChangedLine({ hunks: [null, { oldStart: 1, newStart: 1, lines: [null] }] }), null);
  assert.deepEqual(DiffView.sideBySideRows({ lines: [null] }), []);

  const parsedRun = DiffView.diffViewFromRunChanges({ retained: true, items: Array.from({ length: 500 }, (_, i) => ({ itemId: `i${i}`, files: [] })) });
  assert.ok(parsedRun.items.length <= DiffView.DIFF_VIEW_LIMITS.maxFiles);

  const doc = makeFakeDoc();
  const view = DiffView.renderDiffView({
    document: doc,
    files: [null, {
      path: 'src/evil\u202Ejs.doc', change: 'toString', status: 'constructor', added: 1, removed: 0,
      hunks: [null, { oldStart: 1, newStart: 1, header: '@@ -1 +1 @@', lines: [null, { kind: 'add', text: '\tconst x = "\u202Eevil\uD800";', oldLine: null, newLine: 1 }] }],
    }],
  });
  const collectText = n => (typeof n === 'string' ? n : [n.textContent || '', ...(n.children || []).map(collectText)].join('\n'));
  const rendered = collectText(view);
  assert.ok(!hasUnsafeBidiOrSurrogate(rendered));
  assert.ok(rendered.includes('\tconst x ='));
  assert.ok(!rendered.includes('function Object'));
  assert.doesNotThrow(() => DiffView.fileDiffFromCodexChange({ get path() { throw new Error('boom'); } }));

  const diffSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'EGDeskDiffView.sys.mjs'), 'utf8');
  assert.ok(!diffSrc.includes('innerHTML'), 'EGDeskDiffView must never use innerHTML');
});

// ── 12. EGDeskMultiAgentConflict.sys.mjs ──
test('EGDeskMultiAgentConflict: Korean NFD 받침 parity, BiDi/secret masking, corrupt state & post-dispose fence', () => {
  assert.equal(MultiAgent.hasBatchim('검색'.normalize('NFD')), true);
  assert.equal(MultiAgent.withSubjectParticle('검색'.normalize('NFD')), '검색이');
  const view = MultiAgent.buildMultiAgentConflictView([
    { agentKey: 'a1', name: '에이전트\u202E sk-proj-AAAABBBBCCCCDDDD11112222' },
    { agentKey: 'a2', name: '검색'.normalize('NFD') },
  ]);
  assert.equal(view.visible, true);
  assert.ok(!hasUnsafeBidiOrSurrogate(view.waitLine) && !view.waitLine.includes('sk-proj-AAAABBBB'));
  assert.ok(view.ariaLabel.includes('검색이'));

  assert.doesNotThrow(() => MultiAgent.contendJoin(
    { active: { agentKey: 'a1', name: 'A', runs: null }, waiting: [null], generation: Infinity },
    { get name() { throw new Error('boom'); } },
  ));

  const card = makeFakeElement('div', 'c-conflict');
  const ctrl = MultiAgent.createMultiAgentConflictController({
    isOn: () => true,
    make: () => makeFakeElement('div'),
    update: () => {},
  });
  ctrl.syncParticipants(card, [{ agentKey: 'a1', name: 'A' }, { agentKey: 'a2', name: 'B' }]);
  assert.equal(card.children.length, 1);
  ctrl.dispose();
  assert.equal(card.children.length, 0);
  ctrl.syncParticipants(card, [{ agentKey: 'a1', name: 'A' }, { agentKey: 'a2', name: 'B' }]);
  assert.equal(card.children.length, 0);
  ctrl.join(card, { agentKey: 'a1', name: 'A' });
  ctrl.join(card, { agentKey: 'a2', name: 'B' });
  assert.equal(card.children.length, 0);
});
