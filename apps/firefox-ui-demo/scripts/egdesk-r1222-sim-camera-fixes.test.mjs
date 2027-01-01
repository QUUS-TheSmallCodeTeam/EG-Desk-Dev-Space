import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const src = readFileSync(process.env.EGD_SURFACE_SRC || new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = src.indexOf(from); return a < 0 ? '' : src.slice(a, src.indexOf(to, a)); };
const sight = cut('  function clientRectInSight(', '  // The camera follows a View placed');
const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const node = r => ({ isConnected: true, hidden: false, dataset: {}, getBoundingClientRect: () => box(...r), getAttribute: () => null });
const chrome = () => ({ 'egd-desk-rail': node([0, 0, 1440, 52]), 'egd-preset-bag': node([14, 79, 84, 182]), 'egd-dock': node([549, 843, 342, 44]),
  'egd-zoom-indicator': node([15, 846, 155, 40]), 'egd-canvas-design-bar': node([1342, 361, 84, 179]) });

function pressing({ docked = false } = {}) {
  const parts = chrome(), on = {}, pans = [];
  let cardBox = [700, -90, 420, 590], fieldBox = [712, 440, 390, 44];
  const field = { closest: s => (s.includes('textarea') ? field : card), getBoundingClientRect: () => box(...fieldBox) };
  const body = { closest: s => (s.includes('textarea') ? null : s.startsWith('.egd-canvas-card') ? card : null) };
  const card = { id: 'chat', isConnected: true, dataset: {}, classList: { contains: c => c === 'egd-canvas-card' || (docked && c === 'egd-side-dock-card') }, contains: n => n === field || n === body, getBoundingClientRect: () => box(...cardBox) };
  const root = { classList: { contains: () => false, add() {}, remove() {} }, getAttribute: () => null, hasAttribute: () => false, setAttribute() {}, removeAttribute() {} };
  for (const p of Object.values(parts)) Object.assign(p, { hasAttribute: () => false, setAttribute() {}, removeAttribute() {} });
  const document = { documentElement: root, activeElement: null, getElementById: id => parts[id] || (id === 'chat' ? card : null), querySelector: () => null, querySelectorAll: () => [],
    addEventListener: (t, f) => { on[t] = f; }, removeEventListener() {} };
  const window = { innerWidth: 1440, innerHeight: 900, addEventListener: (t, f) => { on[t] = f; }, removeEventListener() {}, setTimeout: () => 1, clearTimeout() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {} };
  const state = { pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 }, zoom: 1, zoomTarget: 1, surface: {}, agenda: {}, codex: {}, setCanvasPanTarget: p => pans.push(p) };
  const block = cut('  // EGD-DESIGN-V9-AMBIENTCHROME-JS-BEGIN', '  // EGD-DESIGN-V9-AMBIENTCHROME-JS-END');
  const api = new Function('state', 'document', 'window', 'Element', 'designVirtualWatch', 'SurfaceState', 'persistentEntityGeometry', `${sight}\n${block}\nreturn { bridgeAmbientDeskChromeField, ambientChromeOnCardFocus };`)(
    state, document, window, Object, { isOn: () => true }, SurfaceState, () => null);
  Object.assign(state.codex, api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } }));
  return { pans, parts, state, press(what, at = {}) { const target = what === 'field' ? field : body; on.pointerdown({ button: 0, target, ...at }); api.ambientChromeOnCardFocus(card); on.focusin({ target }); },
    caret() { on.pointerdown({ button: 0, target: { closest: () => null } }); on.focusin({ target: field }); },
    place(c, f) { cardBox = c; fieldBox = f; } };
}

test('pressing a text field that is on screen leaves the desk still, even when its card runs off the top', () => {
  const d = pressing(); d.press('field');
  assert.deepEqual(d.pans, []);
});

test('a text field under the bottom tools comes up just far enough to be seen', () => {
  const d = pressing(); d.place([540, 300, 420, 590], [552, 820, 390, 44]); d.press('field');
  assert.deepEqual(d.pans[0], { x: 0, y: 843 - 12 - 864 });
});

test('a text field under any fixed tool comes out from under it, by the same list that says it is covered', () => {
  for (const [name, tool, at] of [['egd-desk-minimap', [1220, 680, 200, 140], [1230, 760, 170, 40]], ['egd-zoom-indicator', [1300, 790, 120, 32], [1000, 785, 380, 40]],
    ['egd-side-dock', [0, 52, 420, 848], [100, 300, 300, 60]], ['egd-hud', [1000, 52, 440, 848], [1100, 300, 300, 60]], ['egd-storyline-hud', [400, 700, 600, 100], [450, 720, 300, 40]]]) {
    const d = pressing(); d.parts[name] = Object.assign(node(tool), { hasAttribute: () => false, setAttribute() {}, removeAttribute() {} });
    d.place([at[0] - 10, at[1] - 200, at[2] + 20, at[3] + 210], at); d.press('field');
    assert.ok(d.pans.length, `${name}: the field moves`);
    const [x, y] = [at[0] + d.pans[0].x, at[1] + d.pans[0].y];
    for (const p of Object.values(d.parts)) { const r = p.getBoundingClientRect(); assert.ok(x >= r.right || x + at[2] <= r.left || y >= r.bottom || y + at[3] <= r.top, `${name}: clear of every tool`); }
    assert.ok(x >= 0 && y >= 52 && x + at[2] <= 1440 && y + at[3] <= 900, `${name}: on screen`);
  }
});

test('pressing a text field of a card pinned in the side dock never moves the desk behind it', () => {
  for (const [dock, at] of [[[1020, 52, 420, 848], [1040, 800, 380, 60]], [[0, 52, 420, 848], [20, 800, 380, 60]]]) {
    const d = pressing({ docked: true }); d.parts['egd-side-dock'] = Object.assign(node(dock), { hasAttribute: () => false, setAttribute() {}, removeAttribute() {} });
    d.place([dock[0], 92, 420, 808], at);
    for (let i = 0; i < 3; i++) d.press('field');
    assert.deepEqual(d.pans, []);
  }
});

test('a text field larger than the screen keeps the pressed spot where it was pressed', () => {
  const d = pressing(); d.place([300, -540, 620, 1380], [310, -500, 600, 1300]); d.press('field', { clientX: 500, clientY: 760 });
  assert.deepEqual(d.pans, []);
});

test('when a glide already under way would carry that spot off screen, the desk moves only until the spot shows', () => {
  const d = pressing(); d.place([300, -540, 620, 1380], [310, -500, 600, 1300]); d.state.panTarget = { x: 0, y: 200 }; d.press('field', { clientX: 500, clientY: 760 });
  assert.deepEqual(d.pans[0], { x: 0, y: 200 + (900 - 12 - 961) });
});

test('a new card that takes the caret by itself is left to its own reveal', () => {
  const d = pressing(); d.place([1200, 300, 252, 150], [1212, 340, 228, 90]); d.caret();
  assert.deepEqual(d.pans, []);
});

function revealing(rect, restore = null) {
  const parts = chrome(), pans = [], timers = [];
  const card = { isConnected: true, dataset: {}, classList: { contains: () => false }, geometry: rect };
  const document = { documentElement: { getAttribute: k => (k === 'data-egd-edge-context-bar' ? '1' : null) }, getElementById: id => parts[id] || null };
  const window = { innerWidth: 1440, innerHeight: 900, setTimeout: f => timers.push(f) };
  const state = { panTarget: { x: 0, y: 0 }, zoomTarget: 1, agenda: {}, surface: {}, setCanvasPanTarget: p => pans.push(p) };
  if (restore) state[restore[0]][restore[1]] = true;
  const reveal = new Function('state', 'document', 'window', 'SurfaceState', 'persistentEntityGeometry', 'safeViewportRect', `${sight}\n${cut('  function revealPlacedCanvasCard(', '\n  // The opening Chat card')}\nreturn revealPlacedCanvasCard;`)(
    state, document, window, SurfaceState, c => c.geometry, () => ({ left: 122, top: 106, right: 1318, bottom: 819, width: 1196, height: 713 }));
  reveal(card, { ...rect, inView: false });
  if (restore) state[restore[0]][restore[1]] = false; // the restore ends before the timer runs
  timers.forEach(f => f());
  return pans;
}

test('a card put back while the desk is restored leaves the desk where the person left it, even when the restore ends first', () => {
  const off = { x: 1300, y: 640, width: 252, height: 150 };
  assert.equal(revealing(off).length, 1, 'the same card opened by the person is brought into view');
  assert.deepEqual([['agenda', 'restoreInProgress'], ['surface', 'restoring']].map(flag => revealing(off, flag)), [[], []]);
});

test('a new card that is already whole on screen does not move the desk; one a tool covers still does', () => {
  assert.deepEqual(revealing({ x: 200, y: 680, width: 252, height: 150 }), [], 'closer than the 24 px margin to the bottom tools');
  assert.deepEqual(revealing({ x: 1180, y: 640, width: 252, height: 150 }), [], 'below the right tools');
  assert.equal(revealing({ x: 560, y: 720, width: 252, height: 150 }).length, 1, 'under the bottom tools');
  assert.equal(revealing({ x: 1300, y: 640, width: 252, height: 150 }).length, 1, 'past the right edge');
  assert.equal(revealing({ x: 600, y: 60, width: 252, height: 150 }).length, 1, 'under the bar of the card itself');
});

test('grouping cards that are on screen asks for no camera move; a card off screen still does', () => {
  const calls = [], parts = chrome();
  const mk = (id, x) => ({ id, dataset: {}, classList: { contains: c => c === 'egd-canvas-card' }, geometry: { x, y: 300, width: 250, height: 150 } });
  const run = cards => {
    const state = { panTarget: { x: 0, y: 0 }, zoomTarget: 1, codex: {}, boards: {}, entityFrames: { listFrames: () => [], serialize: () => [], promoteSubject: d => { calls.push(d.skipCameraGlide === true); return { frame: { frameId: 'f', label: d.label } }; } } };
    const document = { documentElement: { getAttribute: () => null }, getElementById: id => parts[id] || null, querySelectorAll: () => cards };
    new Function('makeToolBtn', 'closeWidgetMenu', 'state', 'document', 'window', 'boardNotice', 'boardDoneNotice', 'persistentEntityGeometry', `${sight}\n${cut('    const groupBtn = makeToolBtn({', '    const memoBtn = makeToolBtn({')}\nreturn groupBtn;`)(
      c => c, () => {}, state, document, { innerWidth: 1440, innerHeight: 900 }, () => {}, () => {}, c => c.geometry).onclick();
  };
  run([mk('a', 200), mk('b', 500)]); run([mk('a', 200), mk('b', 1500)]);
  assert.deepEqual(calls, [true, false]);
});

function tools() {
  const parts = chrome(); delete parts['egd-canvas-design-bar'];
  parts['egd-dock'] = node([340, 843, 760, 44]); // no room beside it, so the tools have to look for a place
  let cards = [];
  const window = { innerWidth: 1440, innerHeight: 900 }, bar = { isConnected: true, hidden: false, dataset: {}, setAttribute() {}, style: { setProperty() {}, removeProperty() {} } };
  const document = { documentElement: { getAttribute: () => null, classList: { contains: () => false } }, getElementById: id => parts[id] || null, querySelectorAll: q => (q.includes('.egd-canvas-card:not') ? cards.map(node) : []) };
  const sync = new Function('bar', 'window', 'document', 'getComputedStyle', 'state', `${cut('    const syncDesignBarClearance = () => {', '    let designBarClearanceRaf = 0;')}\nreturn syncDesignBarClearance;`)(bar, window, document, () => ({ display: 'flex', visibility: 'visible', opacity: '1' }), { zoom: 1 });
  bar._setCompact = on => { bar.folded = on; };
  return { window, bar, at(...next) { cards = next; sync(); return bar.dataset.egdAvoid || 'home'; } };
}

test('the right tools do not travel back and forth: they stay on a side slot until a card covers it', () => {
  const t = tools(), middle = [1200, 300, 200, 300], top = [1100, 56, 300, 60];
  assert.equal(t.at(), 'home');
  assert.equal(t.at(middle), 'top-row');
  assert.equal(t.at(), 'top-row', 'the card moved away: nothing covers the tools, so they stay');
  assert.equal(t.at(middle), 'top-row');
  assert.equal(t.at(top), 'home', 'covered now, and home is clear');
  assert.equal(t.at(middle, top), 'bottom-row');
  t.window.innerWidth = 1300;
  assert.equal(t.at(), 'home', 'a new window size starts from home');
});

test('with no free place the right tools fold into one button up to a 1280px window, so they do not lie on the buttons of a card', () => {
  const full = [0, 52, 1280, 700];
  for (const [width, folded] of [[1024, true], [1280, true], [1440, false]]) {
    const t = tools(); t.window.innerWidth = width; t.window.innerHeight = 720;
    t.at(full);
    assert.equal(t.bar.folded, folded, `${width}px, no free place`);
    t.at();
    assert.equal(t.bar.folded, false, `${width}px, nothing covered`);
  }
});

test('the folded tools button has no icon, so its word stands in the middle of it', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const block = css.slice(css.lastIndexOf('EGD-DESIGN-V9-R1222-POLISH-BEGIN'));
  assert.match(block, /#egd-canvas-design-bar\[data-compact\] > button:last-child \{ justify-content: center; padding-inline: 8px; \}/);
});

test('the right tools count their whole width: a card under their left edge is a card they cover', () => {
  const t = tools();
  // The tools are 85px wide and end 14px from the window's edge, so they begin at 1341.
  assert.equal(t.at([900, 300, 435, 300]), 'home', 'the card ends before them');
  assert.notEqual(t.at([900, 300, 450, 300]), 'home', 'the card ends 9px under them');
});

test('a card put down with the mouse takes the focus without the ring of the keyboard; the numeric move still shows it', () => {
  const body = cut('    const focusViewBar = (card, how = {}) => {', '    // --- guide lines');
  const asked = [];
  const header = { isConnected: true, hidden: false, closest: () => null, getBoundingClientRect: () => ({ width: 9, height: 9 }), hasAttribute: () => true, focus: options => asked.push(options) };
  const focusViewBar = new Function('document', 'getComputedStyle', 'HEADER_SELECTOR', `${body}\nreturn focusViewBar;`)({ activeElement: null }, () => ({ display: 'flex', visibility: 'visible' }), '.head');
  const card = { isConnected: true, querySelector: () => header };
  focusViewBar(card, { focusVisible: false });
  focusViewBar(card);
  assert.deepEqual(asked, [{ preventScroll: true, focusVisible: false }, { preventScroll: true }]);
  assert.match(src, /if \(recorded && ev && ev\.type !== 'blur'\) focusViewBar\(g\.card, \{ focusVisible: false \}\);/);
});
