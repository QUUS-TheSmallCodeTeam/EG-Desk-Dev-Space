// Round p batch 12 lane SPAWNBACK (philosophy Desk experience first / P11 / P17; flag EGDESK_SPAWN_BACK, capability spawnBack, default off). Holds: (1) a person-made spawn that moved the
// camera keeps the view before and the view the reveal moved to, on that card only; closing it untouched with its dot while the camera is still on the reveal's view sends the camera back;
// (2) touched (typed, pasted, moved, resized, navigated, a chat with a new message), camera moved by the person since, a spawn that did not move the camera, a close that is not the dot,
// a spawn that is not person-made: nothing; (3) flag off: no tracker, no listener, no state; (4) static: wiring, hook scope, off-identity against the base commit via git show of the
// lane commit. No window, no bridge, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '42de0183', LANE_COMMIT = 'da79f709';
const JS_REL = 'overlay/JS/eg-desk-surface.uc.js', BRIDGE_REL = 'helper/codex-bridge-server.mjs';
const gitFile = (commit, rel) => { try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const js = readFileSync(path.join(appDir, JS_REL), 'utf8').replace(/\r\n/g, '\n');
const bridge = readFileSync(path.join(appDir, BRIDGE_REL), 'utf8').replace(/\r\n/g, '\n');
const JS_BEGIN = '  // EGD-DESIGN-V9-SPAWNBACK-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-SPAWNBACK-JS-END\n';
const section = text => text.slice(text.indexOf(JS_BEGIN), text.indexOf(JS_END) + JS_END.length);
const tick = async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); };

// ---- a card with real event semantics (capture, signal) ----
function makeCard({ kind = 'memo', text = '', uri = 'https://duckduckgo.com/', history = 1, messages = 0 } = {}) {
  const listeners = [];
  const card = {
    isConnected: true, dataset: { deskWindowKind: kind }, style: { left: '100px', top: '200px', width: '300px', height: '200px', zIndex: '3' }, offsetLeft: 0, offsetTop: 0, offsetWidth: 0, offsetHeight: 0,
    _browserState: kind === 'browser' ? { uri, history: new Array(history).fill(uri) } : undefined,
    textarea: { value: text }, log: { children: { length: messages } },
    querySelector(sel) { return sel === '.egd-memo-text' && kind === 'memo' ? this.textarea : sel === '.egd-codex-messages' && kind === 'chat' ? this.log : null; },
    addEventListener(type, fn, opts = {}) {
      const entry = { type, fn, signal: opts.signal };
      listeners.push(entry);
    },
    listenerCount() { return listeners.filter(l => !l.signal?.aborted).length; },
    fire(type, init = {}) { for (const l of listeners.slice()) if (l.type === type && !l.signal?.aborted) l.fn({ type, target: { closest: sel => (init.dot && sel === '.egd-card-dot-close' ? {} : null) }, ...init }); },
  };
  return card;
}

function world({ capability = true, camera = { x: 1219, y: 2680, zoom: 1 }, restoring = false } = {}) {
  const state = { codex: {}, panTarget: { x: camera.x, y: camera.y }, zoomTarget: camera.zoom, agenda: { restoreInProgress: false }, surface: { restoring }, cardFullscreen: null, moves: [] };
  state.setCanvasViewportTarget = view => { state.moves.push(view); state.panTarget = { ...view.pan }; state.zoomTarget = view.zoom; };
  const geometry = card => ({ x: parseFloat(card.style.left), y: parseFloat(card.style.top), width: parseFloat(card.style.width), height: parseFloat(card.style.height) });
  const fns = new Function('state', 'persistentEntityGeometry', 'ViewportExtras', `${section(js)}\nreturn { bridgeSpawnBackField, spawnBackOn, spawnBackIntentBegin, spawnBackWant, spawnBackSettle, spawnBackOnClose };`)(state, geometry, ViewportExtras);
  Object.assign(state.codex, fns.bridgeSpawnBackField({ capabilities: capability ? { spawnBack: true } : {} }));
  // the dock press and the reveal: intent at click time, the camera before read at the call, the timer runs later and moves the camera
  const spawn = async (card, { id = 'memo', person = true, move = { x: 1359, y: 2365, zoom: 1 } } = {}) => {
    if (person) fns.spawnBackIntentBegin(id);
    const before = { x: state.panTarget.x, y: state.panTarget.y, zoom: state.zoomTarget };
    const want = fns.spawnBackWant();
    await tick(); // the click is over
    if (want) fns.spawnBackSettle(card, before); // first line of the reveal's timer
    if (move) { state.panTarget = { x: move.x, y: move.y }; state.zoomTarget = move.zoom; }
    await tick();
    return { before, want };
  };
  const close = async (card, { dot = true } = {}) => {
    if (dot) card.fire('click', { dot: true });
    if (card._spawnBack) fns.spawnBackOnClose(card);
    card.isConnected = false;
    await tick();
  };
  return { state, fns, spawn, close };
}

test('capability: no key without it, true only for the exact capability, false after it was on', () => {
  const w = world({ capability: false });
  assert.deepEqual(w.fns.bridgeSpawnBackField({}), {});
  assert.deepEqual(w.fns.bridgeSpawnBackField({ capabilities: { spawnBack: 'yes' } }), {});
  assert.deepEqual(w.fns.bridgeSpawnBackField({ capabilities: { spawnBack: true } }), { spawnBackUi: true });
  w.state.codex.spawnBackUi = true;
  assert.deepEqual(w.fns.bridgeSpawnBackField({ capabilities: {} }), { spawnBackUi: false });
});

test('dock memo: spawn then close untouched with the dot, camera unchanged since: back to the view before the spawn', async () => {
  const w = world(), card = makeCard();
  await w.spawn(card);
  assert.ok(card._spawnBack);
  assert.deepEqual(w.state.panTarget, { x: 1359, y: 2365 });
  await w.close(card);
  assert.equal(w.state.moves.length, 1);
  assert.deepEqual(w.state.moves[0], { pan: { x: 1219, y: 2680 }, zoom: 1 });
  assert.equal(card._spawnBack, undefined);
});

test('the same for Browser, terminal and chat (untouched)', async () => {
  for (const [kind, id, extra] of [['browser', 'browser', {}], ['terminal', 'terminal', {}], ['chat', 'chat', { messages: 2 }]]) {
    const w = world(), card = makeCard({ kind, ...extra });
    await w.spawn(card, { id });
    await w.close(card);
    assert.equal(w.state.moves.length, 1, kind);
    assert.equal(w.state.moves[0].pan.x, 1219, kind);
  }
});

test('zoom reveal: the zoom goes back too', async () => {
  const w = world(), card = makeCard();
  await w.spawn(card, { move: { x: 1300, y: 2400, zoom: 0.8 } });
  await w.close(card);
  assert.deepEqual(w.state.moves[0], { pan: { x: 1219, y: 2680 }, zoom: 1 });
});

test('touched: typing, a modifier is not a touch, Tab and Escape are not, paste, drop, input', async () => {
  for (const [ev, init, touched] of [['keydown', { key: 'a' }, true], ['keydown', { key: 'Backspace' }, true], ['keydown', { key: 'Enter' }, true], ['keydown', { key: 'Shift' }, false], ['keydown', { key: 'Meta' }, false],
    ['keydown', { key: 'Tab' }, false], ['keydown', { key: 'Escape' }, false], ['paste', {}, true], ['drop', {}, true], ['input', {}, true], ['beforeinput', {}, true]]) {
    const w = world(), card = makeCard();
    await w.spawn(card);
    card.fire(ev, init);
    assert.equal(card._spawnBack === undefined, touched, `${ev} ${init.key || ''}`);
    await w.close(card);
    assert.equal(w.state.moves.length, touched ? 0 : 1, `${ev} ${init.key || ''}`);
  }
});

test('touched: the first touch drops the views and the listeners', async () => {
  const w = world(), card = makeCard();
  await w.spawn(card);
  assert.ok(card.listenerCount() >= 6);
  card.fire('keydown', { key: 'x' });
  assert.equal(card.listenerCount(), 0);
});

test('touched: moved, resized, text in the memo, a Browser that went elsewhere, a chat with a new message', async () => {
  const cases = [
    ['moved', makeCard(), c => { c.style.left = '140px'; }],
    ['resized', makeCard(), c => { c.style.width = '360px'; }],
    ['memo text', makeCard(), c => { c.textarea.value = 'a'; }],
    ['browser navigated', makeCard({ kind: 'browser' }), c => { c._browserState.uri = 'https://example.org/'; }],
    ['browser history grew', makeCard({ kind: 'browser' }), c => { c._browserState.history.push('x'); }],
    ['browser fragment only is not a move', makeCard({ kind: 'browser' }), c => { c._browserState.uri = 'https://duckduckgo.com/#a'; }, false],
    ['chat message', makeCard({ kind: 'chat', messages: 1 }), c => { c.log.children.length = 2; }],
  ];
  for (const [name, card, change, touched = true] of cases) {
    const w = world();
    await w.spawn(card, { id: card.dataset.deskWindowKind });
    change(card);
    await w.close(card);
    assert.equal(w.state.moves.length, touched ? 0 : 1, name);
  }
});

test('doubt is touched: no page, no fullscreen, restore under way, no setter', async () => {
  const noPage = makeCard({ kind: 'browser' }); noPage._browserState = {};
  const w1 = world(); await w1.spawn(noPage, { id: 'browser' }); await w1.close(noPage); assert.equal(w1.state.moves.length, 0);
  const w2 = world(), c2 = makeCard(); await w2.spawn(c2); w2.state.cardFullscreen = { cardId: 'x' }; await w2.close(c2); assert.equal(w2.state.moves.length, 0);
  const w3 = world(), c3 = makeCard(); await w3.spawn(c3); w3.state.surface.restoring = true; await w3.close(c3); assert.equal(w3.state.moves.length, 0);
  const w4 = world(), c4 = makeCard(); await w4.spawn(c4); delete w4.state.setCanvasViewportTarget; await w4.close(c4); assert.equal(w4.state.moves.length, 0);
});

test('the person moved or zoomed the camera since the spawn: nothing; the other camera is left alone', async () => {
  for (const view of [{ x: 1400, y: 2365, zoom: 1 }, { x: 1359, y: 2365, zoom: 1.25 }]) {
    const w = world(), card = makeCard();
    await w.spawn(card);
    w.state.panTarget = { x: view.x, y: view.y }; w.state.zoomTarget = view.zoom;
    await w.close(card);
    assert.equal(w.state.moves.length, 0);
    assert.deepEqual(w.state.panTarget, { x: view.x, y: view.y });
  }
});

test('a spawn that did not move the camera keeps nothing', async () => {
  const w = world(), card = makeCard();
  await w.spawn(card, { move: null });
  assert.equal(card._spawnBack, undefined);
  assert.equal(card.listenerCount(), 0);
  await w.close(card);
  assert.equal(w.state.moves.length, 0);
});

test('the person moved the camera between the call and the reveal timer: no tracker', async () => {
  const w = world(), card = makeCard();
  w.fns.spawnBackIntentBegin('memo');
  const before = { x: w.state.panTarget.x, y: w.state.panTarget.y, zoom: w.state.zoomTarget };
  const want = w.fns.spawnBackWant();
  await tick();
  w.state.panTarget = { x: 5, y: 5 };
  if (want) w.fns.spawnBackSettle(card, before);
  w.state.panTarget = { x: 9, y: 9 };
  await tick();
  assert.equal(card._spawnBack, undefined);
});

test('not person-made: no intent without a Dock press; the intent ends with the click; other Dock buttons give none', async () => {
  const w = world(), card = makeCard();
  assert.equal(w.fns.spawnBackWant(), false);
  await w.spawn(card, { person: false }); // an Agent / talk / restore reveal
  assert.equal(card._spawnBack, undefined);
  assert.equal(w.fns.spawnBackIntentBegin('settings'), false);
  assert.equal(w.fns.spawnBackIntentBegin('ontology'), false);
  assert.equal(w.fns.spawnBackWant(), false);
  assert.equal(w.fns.spawnBackIntentBegin('memo'), true);
  assert.equal(w.fns.spawnBackWant(), true);
  await tick();
  assert.equal(w.fns.spawnBackWant(), false, 'the intent lasts one click');
});

test('a close that is not the dot (Agent, Board switch, restore, selected delete) does nothing', async () => {
  const w = world(), card = makeCard();
  await w.spawn(card);
  await w.close(card, { dot: false });
  assert.equal(w.state.moves.length, 0);
  // a dot press whose close came later (a confirm that was answered) is not a close by the dot of this click
  const w2 = world(), c2 = makeCard();
  await w2.spawn(c2);
  c2.fire('click', { dot: true });
  await new Promise(resolve => setTimeout(resolve, 0)); // a later task: the click is over (Main: the flag lasts the dispatch, not just its microtasks)
  await tick();
  await w2.close(c2, { dot: false });
  assert.equal(w2.state.moves.length, 0);
  // a click on something else in the card is not the dot
  const w3 = world(), c3 = makeCard();
  await w3.spawn(c3);
  c3.fire('click', { dot: false });
  await w3.close(c3, { dot: false });
  assert.equal(w3.state.moves.length, 0);
});

test('closing other cards is unaffected; a second spawn then closing the first does nothing', async () => {
  const w = world(), first = makeCard(), other = makeCard();
  await w.spawn(first);
  other.fire('click', { dot: true });
  assert.equal(w.fns.spawnBackOnClose(other), false);
  assert.ok(first._spawnBack, 'the first card keeps its views');
  const second = makeCard();
  await w.spawn(second, { move: { x: 1500, y: 2300, zoom: 1 } });
  await w.close(first);
  assert.equal(w.state.moves.length, 0, 'the camera is on the second spawn');
  await w.close(second);
  assert.equal(w.state.moves.length, 1);
  assert.deepEqual(w.state.moves[0].pan, { x: 1359, y: 2365 });
});

test('flag off: no intent, no tracker, no listener, no state, no move', async () => {
  const w = world({ capability: false }), card = makeCard();
  assert.equal(w.state.codex.spawnBackUi, undefined);
  assert.equal(w.fns.spawnBackIntentBegin('memo'), false);
  const { want } = await w.spawn(card);
  assert.equal(want, false);
  assert.equal(card._spawnBack, undefined);
  assert.equal(card.listenerCount(), 0);
  w.fns.spawnBackSettle(card, { x: 1, y: 1, zoom: 1 });
  await tick();
  assert.equal(card.listenerCount(), 0);
  await w.close(card);
  assert.equal(w.state.moves.length, 0);
  assert.equal(Object.keys(w.state.codex).length, 0);
});

test('a card that was reconnected or removed before the settle gets no tracker; a flag turned off later drops it', async () => {
  const w = world(), card = makeCard();
  w.fns.spawnBackIntentBegin('memo');
  const before = { x: 1219, y: 2680, zoom: 1 };
  const want = w.fns.spawnBackWant();
  await tick();
  w.fns.spawnBackSettle(card, before);
  w.state.panTarget = { x: 1359, y: 2365 };
  card.isConnected = false;
  await tick();
  assert.equal(card._spawnBack, undefined);
  assert.equal(want, true);
  const w2 = world(), c2 = makeCard();
  await w2.spawn(c2);
  w2.state.codex.spawnBackUi = false;
  await w2.close(c2);
  assert.equal(w2.state.moves.length, 0);
});

// ---- static ----
test('static: hook lines, capability line, one section, hook scope', () => {
  assert.equal(js.split('EGD-DESIGN-V9-SPAWNBACK-JS-BEGIN').length - 1, 1);
  assert.equal(js.split("...(typeof bridgeSpawnBackField === 'function' ? bridgeSpawnBackField(bridgeState) : {}), // EGDESK_SPAWN_BACK (default off): no key without the capability\n").length - 1, 2);
  assert.equal(js.split("const spawnBack = typeof spawnBackWant === 'function' ? spawnBackWant() : false;").length - 1, 1, 'one call-time read in revealPlacedCanvasCard');
  assert.equal(js.split("if (spawnBack && typeof spawnBackSettle === 'function') spawnBackSettle(card, camera);").length - 1, 1, 'one settle call, first line of the reveal timer');
  assert.equal(js.split("if (typeof spawnBackIntentBegin === 'function') spawnBackIntentBegin(item.id);").length - 1, 1, 'one Dock hook (the 새 카드 rows use the same button)');
  assert.equal(js.split("if (card._spawnBack && typeof spawnBackOnClose === 'function') spawnBackOnClose(card);").length - 1, 1, 'one close hook');
  assert.equal(bridge.split("...(isDefaultOnFlag(process.env.EGDESK_SPAWN_BACK) ? { spawnBack: true } : {}),").length - 1, 1);
  assert.equal(bridge.split('EGDESK_SPAWN_BACK').length - 1, 2, 'a comment and the capability');
  const sec = section(js);
  // Main (real window 16:27): one 0 ms task clears the dot flag after the click's dispatch (a microtask ran before the dot's own handler); no other timer
  const DOT_TIMER = "(typeof window !== 'undefined' && window.setTimeout ? window.setTimeout.bind(window) : setTimeout)(() => { track.dot = false; }, 0);";
  assert.equal(sec.split(DOT_TIMER).length - 1, 1, 'the one dot-flag timer');
  assert.doesNotMatch(sec.replace(DOT_TIMER, ''), /classList|setAttribute|setTimeout|createElement|localStorage|saveDesk|markAgendaDirty|boardNotice/, 'no element, class, other timer, store, dirty mark or word');
  assert.ok(js.indexOf('EGD-DESIGN-V9-SPAWNBACK-JS-BEGIN') < js.indexOf('function revealRecordChatCard('), 'the section sits at the top level of the surface IIFE');
  const reveal = js.slice(js.indexOf('  function revealPlacedCanvasCard('), js.indexOf('  function chatOpenerView('));
  assert.ok(reveal.indexOf('spawnBackWant()') < reveal.indexOf('window.setTimeout(() => {'));
  assert.ok(reveal.indexOf('spawnBackSettle(card, camera)') > reveal.indexOf('window.setTimeout(() => {'));
  const close = js.slice(js.indexOf('  function closeCanvasCard('), js.indexOf('  // CU-05: Ctrl+Alt+Shift'));
  assert.ok(close.indexOf('spawnBackOnClose(card)') < close.indexOf('card.remove();'));
  assert.ok(close.indexOf('spawnBackOnClose(card)') > close.indexOf("if (confirmed !== true) return false;"), 'after the close was approved');
});

test('the camera goes back with the existing camera move only, in the section', () => {
  const sec = section(js);
  assert.equal(sec.split('state.setCanvasViewportTarget(').length - 1, 1);
  assert.doesNotMatch(sec, /setCanvasPanTarget|rememberCanvasReturnView|canvasUserCameraRevision|returnView/, 'the back button and the user camera revision are not touched');
  assert.match(sec, /ViewportExtras\.sameCamera\(spawnBackCamera\(\), track\.after\)/);
});

test('flag off identity: the lane commit differs from the base only in the marked section, hook lines and capability line', t => {
  const base = gitFile(BASE_COMMIT, JS_REL), lane = gitFile(LANE_COMMIT, JS_REL), baseB = gitFile(BASE_COMMIT, BRIDGE_REL), laneB = gitFile(LANE_COMMIT, BRIDGE_REL);
  if (!base || !lane || !baseB || !laneB) return t.skip('commits are not in this checkout');
  const strip = text => text.slice(0, text.indexOf(JS_BEGIN)) + text.slice(text.indexOf(JS_END) + JS_END.length);
  const hooks = [
    [/\n +const spawnBack = typeof spawnBackWant === 'function'[^\n]*/g, ''],
    [/\n +if \(spawnBack && typeof spawnBackSettle === 'function'\)[^\n]*/g, ''],
    [/\n +if \(card\._spawnBack && typeof spawnBackOnClose === 'function'\)[^\n]*/g, ''],
    [/\n +if \(typeof spawnBackIntentBegin === 'function'\)[^\n]*/g, ''],
    [/\n +\.\.\.\(typeof bridgeSpawnBackField === 'function' \? bridgeSpawnBackField\(bridgeState\) : \{\}\), \/\/ EGDESK_SPAWN_BACK[^\n]*/g, ''],
  ];
  let norm = strip(lane); for (const [a, b] of hooks) norm = norm.replace(a, b);
  assert.equal(norm, base, 'the surface is the base outside the section and the hook lines');
  const capLines = /\n +\/\/ Flag EGDESK_SPAWN_BACK[^\n]*\n +\.\.\.\(process\.env\.EGDESK_SPAWN_BACK === 'on' \? \{ spawnBack: true \} : \{\}\),/;
  assert.equal(laneB.replace(capLines, ''), baseB);
});

test('hygiene: no secret, path, email or em dash in the section', () => {
  const sec = section(js);
  assert.doesNotMatch(sec, /\/Users\/|@[a-z0-9-]+\.[a-z]{2,}|\u2014/);
});

test('Main (real window 16:27): a native click runs microtasks between the capture listener and the dot handler; the flag survives them', async () => {
  const w = world(), card = makeCard();
  await w.spawn(card);
  card.fire('click', { dot: true });
  await tick(); // the microtask checkpoint after the capture listener, before the dot's own onclick
  assert.equal(card._spawnBack?.dot, true);
  w.fns.spawnBackOnClose(card);
  assert.equal(w.state.moves.length, 1, 'the camera goes back');
  assert.deepEqual(w.state.moves[0].pan, { x: 1219, y: 2680 });
});
