import test from 'node:test';
import { isComposerRevealShortcut } from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const base = '3752bbbd', candidate = '6116f1c5';
const surface = 'overlay/JS/eg-desk-surface.uc.js';
const app = new URL('../', import.meta.url);
const current = readFileSync(new URL(surface, app), 'utf8');
const gitShow = (rev, file) => execFileSync('git', ['show', `${rev}:apps/firefox-ui-demo/${file}`], { cwd: app, encoding: 'utf8', maxBuffer: 8 << 20 });
// Only the two pinned comparisons require permission to spawn git.
function withGit(t, check) {
  try { check(); } catch (error) {
    if (error.code !== 'EGUARD') throw error;
    t.skip('git denied by the test guard');
  }
}
function off(source) {
  return source.replace(/^  \/\/ DRAWER-REUSE-BEGIN\n[\s\S]*?^  \/\/ DRAWER-REUSE-END\n/gm, '')
    .replace(/^.* \/\/ DRAWER-REUSE\n/gm, '')
    .replace("(typeof drawerReuseOn === 'function' && drawerReuseOn() && closeAgendaSwitcher.cache) || el(", 'el(')
    .replace(/^.*EGDESK_PERF_DRAWER_REUSE.*\n/gm, '');
}
test('fixed git revisions: disabling the optional hooks yields byte-identical production paths', t => withGit(t, () => {
  for (const file of [surface, 'helper/codex-bridge-server.mjs', 'helper/egdesk-real-engine-check.mjs', 'overlay/CSS/eg-desk-surface.uc.css']) {
    assert.ok(off(gitShow(candidate, file)) === gitShow(base, file), file);
  }
}));
const fitSource = current.slice(current.indexOf('  let drawerReuseEnabled ='), current.indexOf('  function openUrlInBrowserCard'));
function measureFit(on, width, offset, scale = 1, frames = null, geometry = {}) {
  const tasks = []; let dirty = true, flushes = 0, reads = 0;
  const style = new Proxy({}, { set(o, k, v) { dirty ||= (o[k] ?? '') !== v; o[k] = v; return true; } });
  const measure = () => { if (dirty) { flushes++; dirty = false; } };
  let w = geometry.width ?? Math.min(396, width - 20), h = geometry.height ?? 580, origin = geometry.origin ?? 0;
  const tx = geometry.translate ?? 0, samples = [];
  const visualX = x => origin + (x - origin) * scale + offset + tx;
  const left = () => style.left ? parseFloat(style.left) : width - w - (parseFloat(style.right) || 10);
  const ancestor = { parentElement: null };
  const hud = { style, parentElement: ancestor, get offsetWidth() { return Math.round(w); }, get offsetHeight() { return Math.round(h); }, classList: { contains: () => false }, getBoundingClientRect() {
    reads++; measure(); samples.push([w, h, origin]); return { left: visualX(left()), right: visualX(left() + w), width: w * scale, height: h * scale };
  } };
  runInNewContext(fitSource + `\ndrawerReuseField({ capabilities: { perfDrawerReuse: on } }); syncHudViewportFit();`, {
    on, document: { getElementById: () => hud }, getComputedStyle(node) { measure(); if (node === ancestor) return { transform: scale === 1 && !tx ? 'none' : `matrix(${scale},0,0,${scale},${tx},0)`, transformOrigin: `${origin}px 0px` }; return { left: left() + 'px', width: w + 'px', height: h + 'px', transform: 'none' }; },
    window: { innerWidth: width, requestAnimationFrame: cb => { tasks[0] = cb; }, setTimeout: cb => { tasks[1] = cb; } },
  });
  const rightEdge = () => visualX(left() + w);
  const positions = [rightEdge()];
  for (let i = 0; i < 2; i++) {
    if (frames && scale !== frames[i]) { scale = frames[i]; dirty = true; }
    const change = geometry.frames?.[i];
    if (change) { w = change.width ?? w; h = change.height ?? h; origin = change.origin ?? origin; dirty = true; }
    tasks[i]?.(); positions.push(rightEdge());
  }
  return { flushes, reads, samples, positions, left: visualX(left()), right: rightEdge() };
}
test('layout dirty/read barrier and CSS box read counts across open, animation frame and settled timer', t => {
  for (const width of [1280, 320]) {
    const off = measureFit(false, width, -4), on = measureFit(true, width, -4);
    assert.equal(on.left, off.left); assert.equal(on.reads, 3); assert.equal(off.reads, 9);
    assert.equal(on.flushes, 2); assert.ok(on.flushes <= off.flushes); t.diagnostic(`${width}px off/on flushes ${off.flushes}/${on.flushes}, box reads ${off.reads}/${on.reads}`);
  }
});
test('default aligned HUD stays within the margin at all three fresh measurements', t => {
  const off = measureFit(false, 1280, 0), on = measureFit(true, 1280, 0);
  assert.deepEqual(on.positions, off.positions); assert.equal(on.flushes, 2); assert.equal(on.reads, 3);
  t.diagnostic('aligned box reads off/on ' + off.reads + '/' + on.reads + '; flushes ' + off.flushes + '/' + on.flushes);
});
test('one root class action preserves native deliveries, including externally interleaved observers', t => {
  const setups = [...current.matchAll(/(\w+LookObserver) = new (.+?)\(\(\) => \{[^]*?\1\.observe\(document\.documentElement, (\{ attributes: true, attributeFilter: \['class'\] \})\)/g)];
  assert.equal(setups.length, 18);
  const counts = [false, true].map(on => {
    const active = new Set(); let count = 0;
    class MO { constructor(fn) { this.fn = fn; } observe() { active.add(this); } disconnect() { active.delete(this); } }
    const hooks = runInNewContext(fitSource + '\ndrawerReuseField({ capabilities: { perfDrawerReuse: on } });\n[' + setups.map(([, , ctor, opts]) => '(() => { const sub = new ' + ctor + '(notify); sub.observe(root, ' + opts + '); return sub; })()').join(',') + ']', { MO, on, root: {}, notify() { count++; } });
    for (const obs of active) obs.fn([{ attributeName: 'class' }]);
    hooks.forEach(obs => obs.disconnect()); assert.equal(active.size, 0); return count;
  });
  t.diagnostic('native root callbacks per class action off/on: ' + counts.join('/')); assert.deepEqual(counts, [18, 18]);
});

function hudSequence(source, enable, rooms = 0) {
  const toggle = source.slice(source.indexOf('  function toggleHUD('), source.indexOf('  function detachCodexChatFromHud('));
  const mount = source.slice(source.indexOf('  function mountCodexHUD('), source.indexOf('  function installNativeGestureHelperBridge('));
  const begin = mount.indexOf("    if (typeof drawerReuseOn === 'function' && drawerReuseOn() && mode === 'hud')");
  const lifecycle = begin < 0 ? '' : mount.slice(begin, mount.indexOf('    unsubscribe = codexBridge.subscribe(render)', begin));
  const guard = mount.split('\n').find(line => line.includes('drawerDirty = true; return;')) || '';
  const title = {}, body = {}, hud = { dataset: {}, querySelector: () => title, classList: { add() {}, remove() {} } };
  const state = { codex: { hudView: 'list' }, codexBridge: { openHudHome() { state.codex.hudView = 'list'; emit?.(state.codex); } } };
  let mounts = 0, draws = 0, disconnects = 0, emit, seen;
  const context = { state, document: { getElementById: id => id === 'egd-hud' ? hud : body }, drawerReuseOn: () => enable,
    revealPresentationHiddenHud: () => false, syncHudViewportFit() {}, syncMaximizeHudAfterToggle() {}, getCodexThreadById: () => null,
    mountCodexHUD(body, codexBridge) {
      mounts++;
      seen = new Map();
      const local = { body, codexBridge, state, drawerReuseOn: () => enable, mode: 'hud', waitingAskSeen: seen, choice: { dispose() {} },
        composerObserver: { disconnect() { disconnects++; }, observe() {} }, noteDraw: () => { draws++; } };
      body.querySelector = () => null;
      emit = runInNewContext(`let drawerPaused = false, drawerDirty = false, compositionInProgress = false, deferredCodex, pendingMessageScroll;
        const render = () => { ${guard}\n noteDraw(); };\n${lifecycle}\nrender(); render`, local);
      body._codexCleanup = () => { emit = null; };
    } };
  const action = runInNewContext(toggle + '\ntoggleHUD', context);
  if (rooms) {
    let peak = 0;
    for (let i = 0; i < rooms; i++) {
      state.codex.activeThreadId = 'room-' + i;
      action('chat', 'Chat'); seen.set(state.codex.activeThreadId, 1);
      peak = Math.max(peak, seen.size); action(null);
    }
    return { peak, mounts };
  }
  action('chat', 'Chat'); action(null); action('chat', 'Chat');
  const warm = { mounts, draws };
  action(null); emit?.(); emit?.(); const hiddenDraws = draws - warm.draws;
  action('chat', 'Chat'); return { warm, hiddenDraws, draws, disconnects, visible: state.hudOpen };
}
test('fixed git revisions: HUD off-path behavior matches the baseline', t => withGit(t, () => {
  const legacy = hudSequence(gitShow(base, surface), false), off = hudSequence(gitShow(candidate, surface), false);
  assert.deepEqual(off, legacy); assert.deepEqual(off.warm, { mounts: 2, draws: 2 });
  assert.deepEqual(hudSequence(gitShow(base, surface), false, 200), { peak: 1, mounts: 200 });
}));
test('HUD reopens unchanged without remount; two hidden notifications cause one refresh on reveal', () => {
  const on = hudSequence(current, true);
  assert.deepEqual(on.warm, { mounts: 1, draws: 1 }); assert.equal(on.hiddenDraws, 0);
  assert.equal(on.draws, 2); assert.equal(on.disconnects, 2); assert.equal(on.visible, true);
});

test('rail search keeps unchanged rows, routes the click to the current result, and repaints a changed title', () => {
  const start = current.indexOf('  function renderRailSearchPanel('), end = current.indexOf('  function openRailSearchPanel()', start);
  let nodes = 0, title = 'First', row, clicked;
  const panel = { contains: () => false, replaceChildren() {} };
  const types = { normalizeScope: () => 'all', RAIL_SEARCH_SCOPES: [], emptyState: () => null };
  const context = { panel, state: { railSearch: { activeIndex: 0, moreCount: 0 } }, drawerReuseOn: () => true,
    document: { activeElement: null }, RailSearchView: types, updateRailSearchPanelPlacement() {}, updateRailSearchActiveRow() {},
    buildRailSearchResults: () => [{ key: 'one', section: 'test', type: 'board', typeLabel: 'Board', title, subtitle: 'Detail' }],
    executeRailSearchResult: value => { clicked = value; },
    el(tag, props) { nodes++; const node = { tag, props }; if (props.data?.key === 'one') row = node; return node; },
  };
  const render = runInNewContext(current.slice(start, end) + '\nrenderRailSearchPanel', context);
  render(panel); const count = nodes, first = row; render(panel); assert.equal(nodes, count); assert.equal(row, first);
  row.props.onclick({ preventDefault() {}, stopPropagation() {} }); assert.equal(clicked, 'one');
  title = 'Updated'; render(panel); assert.notEqual(row, first); assert.ok(nodes > count);
});

function presentationHarness() {
  const mount = current.slice(current.indexOf('  function mountCodexHUD('));
  const life = mount.slice(mount.indexOf("    if (typeof drawerReuseOn === 'function' && drawerReuseOn() && mode === 'hud')"), mount.indexOf('    unsubscribe = codexBridge.subscribe(render)'));
  const presentation = current.slice(current.indexOf('  function setHudPresentationHidden('), current.indexOf('  function syncCardFullscreenLayout('));
  const time = current.slice(current.indexOf('  function formatRelativeTime('), current.indexOf('  function buildCodexVerificationUrl('));
  let clock = 60000, draws = 0;
  const stamp = { textContent: '방금' };
  const bindTime = mount.split('\n').find(line => line.includes("item.querySelector('.egd-codex-thread-time')._drawerTimestamp"));
  if (bindTime) runInNewContext(bindTime, { mode: 'hud', drawerReuseOn: () => true, item: { querySelector: () => stamp }, lastMsg: { createdAt: 1000 } });
  const body = { inert: false, querySelector: () => null, querySelectorAll: () => [stamp] };
  const classes = new Set();
  const hud = { inert: false, dataset: {}, classList: { contains: name => classes.has(name), add: name => classes.add(name), toggle(name, show) { if (show) classes.add(name); else classes.delete(name); } } };
  const state = { hudOpen: true, hudApp: 'chat', codex: { hudView: 'conversation', activeThreadId: 'room', threads: [{ id: 'room' }] } };
  const taskSource = current.slice(current.indexOf('  function createChatTaskAnswers('), current.indexOf('  function renderChatTaskQuestion('));
  const store = runInNewContext(taskSource + '\ncreateChatTaskAnswers(read, epoch)', {
    read: () => state.codex, epoch: { begin() { const controller = new AbortController(); return { controller, signal: controller.signal }; }, valid: () => true, finish() {} },
    ChatState: { roomAccountParts: () => ['account'], nativeBindingHeld: () => false, chatThreadEngineId: () => 'codex',
      chatThreadEngineProfileId: () => 'profile', clientThreadBinding: () => 'room', taskGateContinuable: () => true,
      taskBoardEntry: () => ({ graph: { tasks: [{ taskId: 'task', gates: [{ gateId: 'question' }] }] } }),
      taskGateView: () => ({ responseKey: 'key', response: { kind: 'text' } }) },
  });
  const draft = () => store.draft('graph', 'task', 'question', 'key');
  const original = draft(); store.update(original, { text: 'pending draft' });
  const toggle = current.slice(current.indexOf('  function toggleHUD('), current.indexOf('  function detachCodexChatFromHud('));
  const context = { body, state, codexBridge: { clearTaskAnswers: () => store.dispose() }, mode: 'hud',
    document: { getElementById: id => id === 'egd-hud-body' ? body : id === 'egd-hud' ? hud : null }, Date: { now: () => clock },
    choice: { dispose() {} }, composerObserver: { observe() {}, disconnect() {} }, waitingAskSeen: new Map(), syncHudViewportFit() {}, revealPresentationHiddenHud: () => false, syncMaximizeHudAfterToggle() {}, draw() { draws++; } };
  const api = runInNewContext(fitSource.slice(0, fitSource.indexOf('  function syncHudViewportFit(')) + time + presentation + toggle + `
    let drawerPaused = false, drawerDirty = false, compositionInProgress = false, deferredCodex, pendingMessageScroll;
    const render = () => { if (drawerPaused) drawerDirty = true; else draw(); };
    drawerReuseField({ capabilities: { perfDrawerReuse: true } });
    ${life}
    state.codexBridge = codexBridge;
    ({ hide: setHudPresentationHidden, close: () => toggleHUD(null), render, enable: () => drawerReuseField({capabilities:{perfDrawerReuse:true}}), disable: () => drawerReuseField({capabilities:{}}), paused: () => drawerPaused });`, context);
  return { api, body, hud, state, stamp, draft, original, read: () => store.readScope(), draws: () => draws, clock: value => { clock = value; } };
}
test('B1 fullscreen presentation preserves a pending task answer', () => {
  const r = presentationHarness(); r.api.hide(true); r.api.render(); r.api.hide(false);
  assert.equal(r.original.answer?.text, 'pending draft'); assert.equal(r.draft(), r.original); assert.equal(r.original.token.signal.aborted, false);
});
test('B2 disabling reuse under fullscreen restores delivery but input waits for reveal', () => {
  const r = presentationHarness(); r.api.hide(true); r.api.render(); r.api.disable(); assert.equal(r.api.paused(), false); assert.equal(r.body.inert, true); r.api.hide(false);
  assert.equal(r.body.inert, false); assert.equal(r.api.paused(), false); assert.ok(r.draws() >= 1);
});
test('B3 live rail search A, disabled B, enabled A resolves the painted result', () => {
  const start = current.indexOf('  function renderRailSearchPanel('), end = current.indexOf('  function openRailSearchPanel()', start);
  let key = 'A', clicked, row;
  const panel = { contains: () => false, replaceChildren() {} };
  const api = runInNewContext(fitSource + current.slice(start, end) + '\n({ renderRailSearchPanel, drawerReuseField })', {
    state: { railSearch: { activeIndex: 0, moreCount: 0 } }, document: { getElementById: id => id === 'egd-rail-search-results' ? panel : null },
    RailSearchView: { normalizeScope: () => 'all', RAIL_SEARCH_SCOPES: [], emptyState: () => null }, updateRailSearchPanelPlacement() {}, updateRailSearchActiveRow() {},
    buildRailSearchResults: () => [{ key, section: 'test', type: 'board', typeLabel: 'Board', title: key }],
    executeRailSearchResult: value => { clicked = value; }, el(tag, props) { const node = { tag, props }; if (props.data?.key) row = node; return node; },
  });
  for (const [on, next] of [[true,'A'],[false,'B'],[true,'A']]) { key = next; api.drawerReuseField({ capabilities: { perfDrawerReuse: on } }); api.renderRailSearchPanel(panel); }
  assert.equal(row.props.data.key, 'A'); row.props.onclick({ preventDefault() {}, stopPropagation() {} }); assert.equal(clicked, 'A');
});
test('B4 transformed ancestor: settled right edge matches the baseline', t => {
  const off = measureFit(false, 1280, 0, 1.25), on = measureFit(true, 1280, 0, 1.25);
  t.diagnostic(`scaled right off/on: ${off.right}/${on.right}; box reads ${off.reads}/${on.reads}; flushes ${off.flushes}/${on.flushes}`);
  assert.ok(Math.abs(off.right - on.right) < 0.01);
});
test('B5 root mutation ordering and records respect registration time', () => {
  const active = [], trace = []; const root = {};
  class MO { constructor(fn) { this.fn = fn; this.queue = []; } observe() { active.push(this); } disconnect() {} }
  const ctor = current.match(/ontologyWorldLoopLookObserver = new (.+?)\(\(\) =>/)[1];
  const feature = runInNewContext(fitSource + `\ndrawerReuseField({capabilities:{perfDrawerReuse:true}}); ${ctor}`, { MO });
  const install = (Ctor, name) => new Ctor(records => trace.push([name, ...records])).observe(root, { attributes: true, attributeFilter: ['class'] });
  install(feature, 'A'); install(MO, 'external'); active.forEach(o => o.queue.push('first')); install(feature, 'B'); active.forEach(o => o.queue.push('second'));
  for (const o of active) if (o.queue.length) o.fn(o.queue);
  assert.deepEqual(trace, [['A','first','second'],['external','first','second'],['B','second']]);
});
test('B6 warm list recomputes relative time across the minute boundary', () => {
  const r = presentationHarness(); r.state.codex.hudView = 'list'; r.body._drawerPause(); r.clock(62000); r.body._drawerResume();
  assert.equal(r.stamp.textContent, '1분 전');
});

test('B7 real closes bound the waiting-question map to the current HUD session', () => {
  assert.deepEqual(hudSequence(current, true, 200), { peak: 1, mounts: 1 });
});

test('review 2.1: toggling reuse under fullscreen never enables the hidden opener or composer', () => {
  const r = presentationHarness(); let focus = 'dock', focusAttempts = 0, text = '', controlsExpanded = false;
  const canInteract = () => !r.body.inert && !r.hud.inert;
  const opener = { isConnected: true, tabIndex: 0, closest: () => r.hud, focus() { focusAttempts++; if (!r.hud.inert) focus = 'opener'; } };
  const input = { tabIndex: 0, focus() { if (canInteract()) focus = 'input'; } };
  const close = current.slice(current.indexOf('  function closeUnifiedDebugDrawer('), current.indexOf('  function toggleUnifiedDebugDrawer('));
  const returnFocus = () => runInNewContext(close + '\ncloseUnifiedDebugDrawer({restoreFocus:true})', {
    unifiedDebugOpen: true, unifiedDebugLastOpener: opener, unifiedDebugEscapeCleanup: null,
    unifiedDebugDrawerEl: { remove() {} }, unifiedDebugSyncRootState() {}, unifiedDebugSyncTriggerState() {},
    unifiedDebugActiveTab: 'context', unifiedDebugAnswerScope: null, unifiedDebugEntryFallback: null,
    unifiedDebugRenderDrawer() {}, unifiedDebugLastRenderKey: null, unifiedDebugLastOntologyGraph: null,
  });
  const type = () => { if (focus === 'input') { text += 'x'; controlsExpanded = isComposerRevealShortcut({ key: '.', code: 'Period', altKey: true }); } };
  r.api.hide(true);
  for (const transition of [r.api.disable, r.api.enable, r.api.disable, r.api.enable]) {
    transition(); returnFocus(); input.focus(); type();
    assert.deepEqual([focus, text, controlsExpanded], ['dock', '', false]);
    assert.equal(focusAttempts, 0, 'a hidden opener is not even asked to take focus');
    assert.equal(r.hud.inert, true); assert.deepEqual([opener.tabIndex, input.tabIndex], [0, 0]);
  }
  r.api.hide(false); returnFocus(); assert.equal(focus, 'opener'); input.focus(); type(); assert.deepEqual([text, controlsExpanded], ['x', true]);
});
test('review 2.2: actual close discards the draft and invalidates an outstanding room read even from cover', () => {
  for (const covered of [false,true]) {
    const r = presentationHarness(), read = r.read();
    if (covered) r.api.hide(true);
    assert.equal(read.current(), true); assert.equal(r.original.answer.text, 'pending draft');
    r.api.close(); assert.equal(r.state.hudOpen, false); assert.equal(r.original.answer, null);
    assert.equal(r.original.token.signal.aborted, true); assert.equal(read.current(), false); read.dispose();
  }
});
test('review 2.3: a transform starting after open matches native frame and settled correction', t => {
  const off = measureFit(false, 1280, 0, 1, [1.1, 1.25]), on = measureFit(true, 1280, 0, 1, [1.1, 1.25]);
  t.diagnostic('moving right off/on ' + off.right + '/' + on.right + '; reads ' + off.reads + '/' + on.reads + '; flushes ' + off.flushes + '/' + on.flushes);
  assert.deepEqual(on.positions, off.positions); assert.ok(Math.abs(off.right - 1230.31) < 0.02); assert.ok(Math.abs(on.right - off.right) < 0.01);
});

// These comparisons use the native off path at each of the original three checkpoints.
test('review 3.1: translated HUD resizes after open without leaking past the right margin', t => {
  const box = { width: 300, translate: 20, frames: [{ width: 396 }] };
  const off = measureFit(false, 756, 0, 1, null, box), on = measureFit(true, 756, 0, 1, null, box);
  t.diagnostic('resized right off/on ' + off.right + '/' + on.right + '; reads ' + off.reads + '/' + on.reads + '; flushes ' + off.flushes + '/' + on.flushes);
  assert.deepEqual(off.positions, [746, 746, 746]); assert.deepEqual(on.positions, off.positions);
});
test('review 3.2: changing only the ancestor transform-origin remeasures the settled HUD', t => {
  const box = { origin: 30, frames: [null, { origin: 220 }] };
  const off = measureFit(false, 756, 0, 1.25, null, box), on = measureFit(true, 756, 0, 1.25, null, box);
  t.diagnostic('origin right off/on ' + off.right + '/' + on.right + '; reads ' + off.reads + '/' + on.reads + '; flushes ' + off.flushes + '/' + on.flushes);
  assert.deepEqual(on.positions, off.positions);
});

test('HUD size and origin are never reused, including height-only and subpixel changes', () => {
  for (const scale of [0.8, 1, 1.25]) {
    const box = { width: 300, height: 560, origin: 80, translate: -12,
      frames: [{ height: 591.25 }, { width: 300.375, height: 590.875, origin: 94.5 }] };
    const off = measureFit(false, 756, 0, scale, null, box), on = measureFit(true, 756, 0, scale, null, box);
    assert.deepEqual(on.samples, [[300, 560, 80], [300, 591.25, 80], [300.375, 590.875, 94.5]]);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(on.positions[i] - off.positions[i]) < 0.000001);
  }
});
