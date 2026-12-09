// Round p batch 12 lane JUMPBACK (philosophy Desk experience first / P11 / P17; flag EGDESK_JUMP_BACK, capability jumpBack, default off). Holds: (1) the three explicit jumps
// (receipt link to a memo, talk 'show me' reveal, record link to the Chat card) call rememberCanvasReturnView right before their pan, only with the capability on and only when
// the camera really moves; (2) a jump that does not move remembers nothing; (3) the flight goes from the middle of the safe area to the back button, then the arrive mark;
// reduced motion: the mark only; look off: nothing; (4) the disabled title is one constant with the flag on and the old title with it off; (5) static: wiring, hook scope,
// off-identity against the base commit (git show of the lane commit). No window, no bridge, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as FlyFx from '../overlay/resources/EGDeskFlyFx.sys.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '883b679a', LANE_COMMIT = '7b545200';
const JS_REL = 'overlay/JS/eg-desk-surface.uc.js', BRIDGE_REL = 'helper/codex-bridge-server.mjs';
const gitFile = (commit, rel) => { try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const js = readFileSync(path.join(appDir, JS_REL), 'utf8').replace(/\r\n/g, '\n');
const bridge = readFileSync(path.join(appDir, BRIDGE_REL), 'utf8').replace(/\r\n/g, '\n');
const JS_BEGIN = '  // EGD-DESIGN-V9-JUMPBACK-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-JUMPBACK-JS-END\n';
const section = text => text.slice(text.indexOf(JS_BEGIN), text.indexOf(JS_END) + JS_END.length);
const fnText = (text, name) => { const start = text.indexOf(`  function ${name}(`); assert.ok(start >= 0, name); return text.slice(start, text.indexOf('\n  }\n', start) + 5); };
const UNIFIED_TITLE = '돌아갈 자리가 없습니다. 전체 보기·미니맵·찾기로 이동한 뒤에 쓸 수 있습니다.';
const OLD_TITLE = UNIFIED_TITLE;
const NEW_TITLE = UNIFIED_TITLE;
const tick = () => Promise.resolve().then(() => {});

// ---- the section with stubs ----
function sectionWorld({ capability = true, look = true, reduced = false, buttonRect = { left: 800, top: 40, width: 24, height: 24 }, connected = true } = {}) {
  const state = { codex: {}, calls: [], syncs: 0 };
  state.rememberCanvasReturnView = options => { state.calls.push(options); return true; };
  state.syncCanvasReturnButton = () => { state.syncs += 1; };
  const tokens = [], timers = [], plans = [];
  const button = { isConnected: connected, classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); } }, getBoundingClientRect: () => buttonRect };
  const flyOne = FlyFx.createFlyFx({ isOn: () => look, isReduced: () => reduced, viewport: () => ({ width: 1200, height: 800 }),
    makeToken: (plan, kind) => { plans.push({ plan, kind }); const token = { removed: false, remove() { this.removed = true; } }; tokens.push(token); return token; },
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  const fns = new Function('state', 'flyFxOn', 'flyFx', 'safeViewportRect', 'ViewportExtras', `${section(js)}\nreturn { JUMP_BACK_TEXT, bridgeJumpBackField, jumpBackOn, jumpBackRemember, jumpBackTitle, jumpBackFly };`)(
    state, () => look, () => flyOne, () => ({ left: 100, top: 100, right: 1100, bottom: 700 }), ViewportExtras);
  Object.assign(state.codex, fns.bridgeJumpBackField({ capabilities: capability ? { jumpBack: true } : {} }));
  return { state, fns, button, tokens, timers, plans };
}

test('capability: no key without it, true only for the exact capability, false after it was on; the bar title is read again when it changes', async () => {
  const off = sectionWorld({ capability: false });
  assert.equal('jumpBackUi' in off.state.codex, false);
  assert.equal(off.fns.jumpBackRemember(), false); assert.deepEqual(off.state.calls, []);
  const on = sectionWorld({ capability: true });
  assert.equal(on.state.codex.jumpBackUi, true);
  Object.assign(on.state.codex, on.fns.bridgeJumpBackField({ capabilities: { jumpBack: 'on' } }));
  assert.equal(on.state.codex.jumpBackUi, false, 'only the exact capability turns it on');
  await tick(); await tick(); assert.ok(on.state.syncs >= 1, 'the back button title is synced when the capability changes');
  const same = sectionWorld({ capability: false }); await tick(); assert.equal(same.state.syncs, 0, 'no key, no change, no sync');
});

test('one disabled title constant; the old title exactly with the flag off', () => {
  const on = sectionWorld({ capability: true }), off = sectionWorld({ capability: false });
  assert.equal(on.fns.JUMP_BACK_TEXT.disabled, NEW_TITLE);
  assert.equal(on.fns.jumpBackTitle(OLD_TITLE), NEW_TITLE);
  assert.equal(off.fns.jumpBackTitle(OLD_TITLE), OLD_TITLE);
  assert.equal(ViewportExtras.returnButtonView(false).title, UNIFIED_TITLE, 'D5-1 unified disabled title');
  assert.equal(ViewportExtras.RETURN_BUTTON_COPY.disabledTitle, UNIFIED_TITLE);
  assert.equal(js.split(NEW_TITLE).length - 1, 1, 'the unified sentence is referenced once in the surface fallback');
});

// ---- the zoom bar's remember function, extracted ----
function barWorld({ capability = true, look = true, reduced = false } = {}) {
  const w = sectionWorld({ capability, look, reduced });
  const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const state = w.state; state.panTarget = camera.pan; state.zoomTarget = 1; state.surface = {};
  const bar = js.slice(js.indexOf('    const returnView = ViewportExtras.createReturnView();'), js.indexOf("    zoomReturnButton.addEventListener('click', () => {\n      const target = returnView.take"));
  assert.ok(bar.includes('state.rememberCanvasReturnView'));
  const zoomReturnButton = Object.assign(w.button, { disabled: true, title: '', setAttribute() {} });
  const fn = new Function('state', 'ViewportExtras', 'zoomReturnButton', 'jumpBackTitle', 'jumpBackFly', `${bar}\nreturn { returnView, syncReturnButton };`);
  const flights = [];
  const parts = fn(state, ViewportExtras, zoomReturnButton, w.fns.jumpBackTitle, b => { flights.push(b); return true; });
  // The real section functions replace the stubs when the flag is on
  state.codex.jumpBackUi = capability;
  parts.syncReturnButton();
  return { ...w, state, zoomReturnButton, flights, parts, moveTo: pan => { state.panTarget = { ...pan }; } };
}
test('the bar: a remembered jump keeps the view and flies once; a jump that does not move remembers nothing and does not fly', async () => {
  const w = barWorld({ capability: true });
  assert.equal(w.zoomReturnButton.disabled, true); assert.equal(w.zoomReturnButton.title, NEW_TITLE, 'disabled with the flag on: the new title');
  assert.equal(w.state.rememberCanvasReturnView({ jump: true }), true);
  w.moveTo({ x: 1314, y: 0 }); await tick(); await tick();
  assert.equal(w.zoomReturnButton.disabled, false, 'the back button becomes available'); assert.equal(w.flights.length, 1, 'one flight to the button');
  assert.deepEqual(w.parts.returnView.peek(), { pan: { x: 0, y: 0 }, zoom: 1 }, 'exactly where the person was');
  // a second jump that does not move: nothing new is remembered and nothing flies
  const w2 = barWorld({ capability: true });
  w2.state.rememberCanvasReturnView({ jump: true }); await tick(); await tick();
  assert.equal(w2.parts.returnView.peek(), null); assert.equal(w2.flights.length, 0); assert.equal(w2.zoomReturnButton.disabled, true);
  // the old callers (no option) never fly
  const w3 = barWorld({ capability: true });
  w3.state.rememberCanvasReturnView(); w3.moveTo({ x: 500, y: 0 }); await tick(); await tick();
  assert.equal(w3.zoomReturnButton.disabled, false); assert.equal(w3.flights.length, 0);
  // flag off: the old title exactly
  const off = barWorld({ capability: false });
  assert.equal(off.zoomReturnButton.title, OLD_TITLE);
});

// ---- the three sites ----
function siteWorld(name, { capability, moves = true }) {
  const w = sectionWorld({ capability });
  const log = [];
  const state = w.state; state.panTarget = { x: 0, y: 0 }; state.zoomTarget = 1; state.panModifier = false;
  state.setCanvasPanTarget = pan => { log.push('pan'); state.panTarget = { ...pan }; };
  const remember = state.rememberCanvasReturnView; state.rememberCanvasReturnView = options => { log.push('remember'); return remember(options); };
  const view = { isConnected: true, classList: { contains: c => c === 'egd-desk-window' }, style: {} };
  const pan = moves ? { x: 1314, y: 0 } : { x: 0, y: 0 };
  const common = { state, jumpBackRemember: w.fns.jumpBackRemember, persistentEntityGeometry: () => ({}), safeViewportRect: () => ({}), isCardFullscreen: () => false, cardZ: 1,
    designVirtualWatch: { isOn: () => false }, recordCameraSettleMs: () => 420, talkFxApplied() {}, window: { setTimeout() {} }, document: { getElementById: () => view },
    SurfaceState: { revealRectPan: () => pan }, showByTalkPlan: () => ({ moved: moves, pan }) };
  const pick = { memo: ['memoByTalkReveal', { memoByTalkRoot: () => view }], show: ['applyShowByTalk', {}], record: ['revealRecordChatCard', { recordChatCard: () => view }] }[name];
  const src = fnText(js, pick[0]);
  const keys = Object.keys({ ...common, ...pick[1] });
  const fn = new Function(...keys, `${src}\nreturn ${pick[0]};`)(...Object.values({ ...common, ...pick[1] }));
  const arg = name === 'memo' ? 'memo-1' : name === 'show' ? { cardId: 'card-1' } : undefined;
  return { w, log, call: () => fn(arg) };
}
for (const name of ['memo', 'show', 'record']) {
  test(`${name} jump: the view is remembered right before the pan only with the capability, and only when it moves`, () => {
    const on = siteWorld(name, { capability: true });
    on.call(); assert.deepEqual(on.log, ['remember', 'pan'], 'remember comes first, once');
    assert.deepEqual(on.w.state.calls, [{ jump: true }]);
    const off = siteWorld(name, { capability: false });
    off.call(); assert.deepEqual(off.log, ['pan'], 'flag off: the pan alone');
    const still = siteWorld(name, { capability: true, moves: false });
    still.call(); assert.deepEqual(still.log, [], 'no move: no remember and no pan');
  });
}

// ---- the flight ----
test('flight: from the middle of the safe area to the back button, then the arrive mark once', () => {
  const w = sectionWorld({});
  assert.equal(w.fns.jumpBackFly(w.button), true);
  assert.equal(w.plans.length, 1);
  const { plan, kind } = w.plans[0]; assert.equal(kind, 'board'); assert.equal(plan.x, 600); assert.equal(plan.y, 400);
  assert.equal(plan.dx, 212); assert.equal(plan.dy, -348, 'to the centre of the button (812, 52)');
  assert.equal(plan.ms, FlyFx.flyDuration(Math.hypot(212, 348)), 'the FLY timing tokens, no new duration');
  assert.equal(w.button.classList.set.has(FlyFx.FLY_ARRIVE_CLASS), false, 'the mark comes at landing');
  w.timers[0].fn(); assert.equal(w.tokens[0].removed, true); assert.equal(w.button.classList.set.has(FlyFx.FLY_ARRIVE_CLASS), true);
  assert.equal(w.timers.at(-1).ms, FlyFx.FLY_ARRIVE_MS);
});
test('flight: reduced motion gives the mark at once and no token; look off gives nothing; flag off gives nothing', () => {
  const r = sectionWorld({ reduced: true });
  assert.equal(r.fns.jumpBackFly(r.button), true); assert.equal(r.tokens.length, 0); assert.equal(r.button.classList.set.has(FlyFx.FLY_ARRIVE_CLASS), true);
  const l = sectionWorld({ look: false });
  assert.equal(l.fns.jumpBackFly(l.button), false); assert.equal(l.tokens.length, 0); assert.equal(l.timers.length, 0); assert.equal(l.button.classList.set.size, 0);
  const f = sectionWorld({ capability: false });
  assert.equal(f.fns.jumpBackFly(f.button), false); assert.equal(f.tokens.length, 0); assert.equal(f.button.classList.set.size, 0);
  const hidden = sectionWorld({ buttonRect: { left: 0, top: 0, width: 0, height: 0 } });
  assert.equal(hidden.fns.jumpBackFly(hidden.button), false, 'a hidden bar: no flight');
});

// ---- static ----
test('static: hook lines, capability line, one section, hook scope', () => {
  assert.equal(js.split('EGD-DESIGN-V9-JUMPBACK-JS-BEGIN').length - 1, 1);
  assert.equal(js.split("...(typeof bridgeJumpBackField === 'function' ? bridgeJumpBackField(bridgeState) : {}), // EGDESK_JUMP_BACK (default off): no key without the capability\n").length - 1, 2);
  assert.equal(js.split("if (typeof jumpBackRemember === 'function') jumpBackRemember();").length - 1, 3, 'exactly the three jump sites');
  assert.equal(js.split('jumpBackFly(zoomReturnButton)').length - 1, 1);
  assert.equal(bridge.split("...(isDefaultOnFlag(process.env.EGDESK_JUMP_BACK) ? { jumpBack: true } : {}),").length - 1, 1);
  assert.equal(bridge.split('EGDESK_JUMP_BACK').length - 1, 2, 'a comment and the capability');
  const sec = section(js);
  assert.doesNotMatch(sec, /classList|setAttribute|setTimeout|createElement/, 'the section makes no element, class or timer itself (the FLY helper does)');
  assert.ok(js.indexOf('EGD-DESIGN-V9-JUMPBACK-JS-BEGIN') < js.indexOf('function revealRecordChatCard('), 'the section sits at the top level of the surface IIFE');
});

test('flag off identity: the lane commit differs from the base only in the marked section, hook lines and capability line', t => {
  const base = gitFile(BASE_COMMIT, JS_REL), lane = gitFile(LANE_COMMIT, JS_REL), baseB = gitFile(BASE_COMMIT, BRIDGE_REL), laneB = gitFile(LANE_COMMIT, BRIDGE_REL);
  if (!base || !lane || !baseB || !laneB) return t.skip('commits are not in this checkout');
  const strip = text => text.slice(0, text.indexOf(JS_BEGIN)) + text.slice(text.indexOf(JS_END) + JS_END.length);
  const hooks = [
    [/ \/\* EGDESK_JUMP_BACK \(default off\) \*\//g, ''],
    [/\n +if \(typeof jumpBackRemember === 'function'\) jumpBackRemember\(\); \/\/ EGDESK_JUMP_BACK \(default off\): the view the person leaves/g, ''],
    [/ if \(typeof jumpBackRemember === 'function'\) jumpBackRemember\(\);/g, ''],
    [/\n +\.\.\.\(typeof bridgeJumpBackField === 'function' \? bridgeJumpBackField\(bridgeState\) : \{\}\), \/\/ EGDESK_JUMP_BACK \(default off\): no key without the capability/g, ''],
    [/\n +if \(view\.disabled && typeof jumpBackTitle === 'function'\) view\.title = jumpBackTitle\(view\.title\); \/\/ EGDESK_JUMP_BACK[^\n]*/g, ''],
    [/\n +state\.syncCanvasReturnButton = syncReturnButton; \/\/ EGDESK_JUMP_BACK[^\n]*/g, ''],
    [/\n +if \(kept && options\?\.jump === true[^\n]*/g, ''],
    [/state\.rememberCanvasReturnView = options => \{/, 'state.rememberCanvasReturnView = () => {'],
    [/const kept = returnView\.rememberIfMoved/, 'returnView.rememberIfMoved'],
  ];
  let norm = strip(lane); for (const [a, b] of hooks) norm = norm.replace(a, b);
  assert.equal(norm, base, 'the surface is the base outside the section and the hook lines');
  const capLines = /\n +\/\/ Flag EGDESK_JUMP_BACK[^\n]*\n +\.\.\.\(process\.env\.EGDESK_JUMP_BACK === 'on' \? \{ jumpBack: true \} : \{\}\),/;
  assert.equal(laneB.replace(capLines, ''), baseB);
});

test('hygiene: no secret, path, email or em dash in the section', () => {
  const sec = section(js);
  assert.doesNotMatch(sec, /\/Users\/|@[a-z0-9-]+\.[a-z]{2,}|\u2014/);
});
