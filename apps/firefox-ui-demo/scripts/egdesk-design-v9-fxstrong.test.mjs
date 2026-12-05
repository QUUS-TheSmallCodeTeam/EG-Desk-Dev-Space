// Round n design ninth pass (lane FXSTRONG; user 12-01 "the visual interaction matters", "the result is shown by display and movement, not by a
// sentence", "the Desk a person arranged is kept"). Holds: (1) the V9-FXSTRONG CSS block is one marked block right after TALKFX and before REVEAL,
// every selector under the root class and under a class the helper writes only with the look on; (2) the Board name swap (old up, new from
// below, 240ms) and the fading ground; (3) the ring (box-shadow) instead of the TALKFX outline, on a card clearly apart from the active edge;
// (4) reduced motion: no movement, no old name, ground and ring stand still; (5) the helper: on -> class and old name for the pulse time, off -> no
// write; (6) nothing in the lane's code reads or writes the camera, a scroll place or a card's place; (7) no timer of the module's own scope;
// (8) look off is the base: outside the marked ranges and the two named call lines the lane commit equals the base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as T from '../overlay/resources/EGDeskTalkFx.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '63c84e10', LANE_COMMIT = '9b4131a1';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js', MOD_REL = 'overlay/resources/EGDeskTalkFx.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL), mod = read(MOD_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-FXSTRONG-BEGIN */', END = '/* EGD-DESIGN-V9-FXSTRONG-END */';
const TALKFX_END = '/* EGD-DESIGN-V9-TALKFX-END */', REVEAL_BEGIN = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const JS_BEGIN = '  // EGD-DESIGN-V9-TALKFX-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-TALKFX-JS-END\n';
const FN_BEGIN = '  // Lane FXSTRONG: the Board name in a window head is about to change', FN_END = '  // A target drawn again by the chat: continues (or starts) the mark of its id.';
const CALL = "    if (typeof talkFxBoardName === 'function') talkFxBoardName(view); // V9-FXSTRONG: the head shows the name change (look on only)\n";
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const keyframes = Object.fromEntries([...bare.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => [m[1], m[2].replace(/\s+/g, ' ').trim()]));
const noFrames = bare.replace(/@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
const rules = [...noFrames.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2].trim().replace(/\s+/g, ' ') }));
const rule = selector => { const found = rules.filter(r => r.selector === selector); assert.equal(found.length, 1, selector); return found[0].body; };
const ROOT = ':root.egd-design-virtual', REDUCE = ':root.egd-design-virtual[data-egd-motion="reduce"]';
const NAME = `.${T.TALKFX_NAME_CLASS}`, PULSE = `.${T.TALKFX_PULSE_CLASS}`;
const GHOST = `${ROOT} .egd-desk-window-board${NAME}[${T.TALKFX_NAME_WAS_ATTR}]::before`;

function node(text = '', hidden = false) {
  const n = { classes: new Set(), styles: new Map(), attrs: new Map(), writes: [], textContent: text, hidden };
  n.classList = { add: c => { n.writes.push(`add ${c}`); n.classes.add(c); }, remove: c => { n.writes.push(`remove ${c}`); n.classes.delete(c); }, contains: c => n.classes.has(c) };
  n.style = { setProperty: (k, v) => { n.writes.push(`style ${k}=${v}`); n.styles.set(k, v); }, removeProperty: k => { if (n.styles.delete(k)) n.writes.push(`unstyle ${k}`); } };
  n.setAttribute = (k, v) => { n.writes.push(`attr ${k}=${v}`); n.attrs.set(k, v); };
  n.removeAttribute = k => { if (n.attrs.delete(k)) n.writes.push(`unattr ${k}`); };
  return n;
}
function world(on = true) {
  const w = { t: 1000, on, timers: new Map(), next: 1 };
  w.fx = T.createTalkFx({ isOn: () => w.on, now: () => w.t, setTimer: (fn, ms) => { const id = w.next++; w.timers.set(id, { fn, at: w.t + ms, ms }); return id; }, clearTimer: id => { w.timers.delete(id); } });
  w.pass = ms => { w.t += ms; for (const [id, timer] of [...w.timers]) if (timer.at <= w.t) { w.timers.delete(id); timer.fn(); } };
  return w;
}

test('v9 fxstrong is one marked block, right after TALKFX and before REVEAL, inside the look', () => {
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end > begin && end < css.indexOf(LOOK_END));
  assert.equal(css.split('EGD-DESIGN-V9-FXSTRONG').length - 1, 2, 'the name appears only in the two markers');
  assert.equal(css.slice(css.indexOf(TALKFX_END) + TALKFX_END.length, begin), '\n\n', 'right after the TALKFX block');
  assert.ok(end < css.indexOf(REVEAL_BEGIN), 'before REVEAL');
  assert.ok(readCssRules(block).length >= 1);
});

test('every selector sits under the root class and under a class the helper writes; no colour, no media rule, no size', () => {
  assert.ok(rules.length >= 10);
  for (const r of rules) {
    assert.ok(r.selector.startsWith(ROOT), r.selector);
    assert.ok(!r.selector.slice(5).includes(':root'), r.selector);
    assert.ok(!r.selector.replace(/\([^()]*\)/g, '').includes(','), `one selector per rule: ${r.selector}`);
    if (r.selector !== ROOT) assert.match(r.selector, new RegExp(`\\.(${T.TALKFX_PULSE_CLASS}|${T.TALKFX_NAME_CLASS})\\b`), r.selector);
    assert.doesNotMatch(r.body, /(^|[; ])(display|width|height|margin|padding|top|left|right|bottom|font|font-size|border-width|border)\s*:/, `no size, no place: ${r.selector}`);
  }
  // the root rule holds only the lane's own colour names, mixed from the approved accent
  assert.match(rule(ROOT), /^--egdv-fx-ring: var\(--egd-primary-strong\); --egdv-fx-halo: color-mix\(in srgb, var\(--egd-primary\) 34%, transparent\); --egdv-fx-none: color-mix\(in srgb, var\(--egd-primary\) 0%, transparent\); --egdv-fx-tint: color-mix\(in srgb, var\(--egd-primary\) 30%, transparent\);$/);
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no colour of its own');
  assert.doesNotMatch(bare, /@media|infinite|--egdv-v\d|:focus/);
  for (const name of Object.keys(keyframes)) assert.match(name, /^egdv-fxstrong-/);
  assert.deepEqual(Object.keys(keyframes).sort(), ['egdv-fxstrong-card-edge', 'egdv-fxstrong-card-ring', 'egdv-fxstrong-name', 'egdv-fxstrong-name-control', 'egdv-fxstrong-name-out', 'egdv-fxstrong-ring']);
  for (const [name, body] of Object.entries(keyframes)) assert.doesNotMatch(body, /\b(width|height|margin|padding|top|left)\s*:/, name);
});

test('the Board name swap: the new name comes up from below within 240ms of a 1.2s animation while the old name, drawn from the attribute, leaves upward', () => {
  assert.equal(T.TALKFX_NAME_SWAP_MS, 240); assert.equal(T.TALKFX_FADE_MS, 1200);
  const swapAt = `${Math.round(T.TALKFX_NAME_SWAP_MS / T.TALKFX_FADE_MS * 100)}%`;
  assert.equal(swapAt, '20%');
  const both = rule(`${ROOT} :is(.egd-desk-window-board, .egd-desk-window-board-menu)${NAME}`);
  assert.match(both, new RegExp(`animation-name: egdv-fxstrong-name-control; animation-duration: ${T.TALKFX_FADE_MS}ms; animation-timing-function: ease-out; animation-iteration-count: 1; animation-fill-mode: both;$`));
  assert.match(both, /opacity: 1 !important;/, 'a head that rests dimmed is fully shown while marked');
  assert.equal(rule(`${ROOT} .egd-desk-window-board${NAME}`), 'position: relative; animation-name: egdv-fxstrong-name;');
  const name = keyframes['egdv-fxstrong-name'];
  assert.match(name, /^0% \{ --egdv-fx-was: visible; -webkit-text-fill-color: transparent; transform: translateY\(\.45em\); /, 'starts below, not yet drawn');
  assert.ok(name.includes(`${swapAt} { --egdv-fx-was: hidden; -webkit-text-fill-color: currentColor; transform: translateY(0); }`), 'in place at 240ms');
  assert.match(keyframes['egdv-fxstrong-name-control'], /^0% \{ transform: translateY\(\.45em\); [^}]*\} 20% \{ transform: translateY\(0\); \}/);
  const ghost = rule(GHOST);
  assert.match(ghost, new RegExp(`^content: attr\\(${T.TALKFX_NAME_WAS_ATTR}\\); position: absolute; inset: 0;`));
  assert.match(ghost, /pointer-events: none; visibility: var\(--egdv-fx-was, hidden\);/);
  assert.match(ghost, /transform: translateY\(-\.45em\);/, 'against the rise of its name element: it starts in place and ends above');
  assert.match(ghost, new RegExp(`animation-name: egdv-fxstrong-name-out; animation-duration: ${T.TALKFX_NAME_SWAP_MS}ms;`));
  assert.equal(keyframes['egdv-fxstrong-name-out'], '0% { opacity: 1; } 100% { opacity: 0; }');
});

test('the ground behind the name: light accent, held to 30%, gone at the end of 1.2s; it is in the rule itself, so it stands without the animation', () => {
  const both = rule(`${ROOT} :is(.egd-desk-window-board, .egd-desk-window-board-menu)${NAME}`);
  assert.match(both, /^border-radius: 4px; background-color: var\(--egdv-fx-tint\); box-shadow: 0 0 0 3px var\(--egdv-fx-tint\);/);
  for (const name of ['egdv-fxstrong-name', 'egdv-fxstrong-name-control']) {
    assert.ok(keyframes[name].includes('30% { background-color: var(--egdv-fx-tint); box-shadow: 0 0 0 3px var(--egdv-fx-tint); }'), name);
    assert.ok(keyframes[name].endsWith('100% { background-color: var(--egdv-fx-none); box-shadow: 0 0 0 3px var(--egdv-fx-none); }'), name);
  }
});

test('the ring: box-shadow (2px accent and a halo) instead of the TALKFX outline; a card gets 3px that keeps its on-screen size; the active card a line set off by a gap', () => {
  const pulse = rule(`${ROOT} ${PULSE}`);
  assert.equal(pulse, `box-shadow: 0 0 0 2px var(--egdv-fx-ring), 0 0 0 5px var(--egdv-fx-halo); animation-name: egdv-fxstrong-ring; animation-duration: ${T.TALKFX_FADE_MS}ms;`);
  assert.equal(rule(`${ROOT} ${PULSE}:not(.egd-entity-active)`), 'outline-color: transparent;', 'the TALKFX outline is not drawn');
  assert.match(keyframes['egdv-fxstrong-ring'], /^0%, 30% \{ box-shadow: 0 0 0 2px var\(--egdv-fx-ring\), 0 0 0 7px var\(--egdv-fx-halo\); \}/);
  assert.ok(keyframes['egdv-fxstrong-ring'].endsWith('100% { box-shadow: 0 0 0 2px var(--egdv-fx-none), 0 0 0 2px var(--egdv-fx-none); }'));
  assert.doesNotMatch(keyframes['egdv-fxstrong-ring'] + keyframes['egdv-fxstrong-card-ring'], /outline/);
  // after the TALKFX block in the file, same specificity: this animation replaces the TALKFX one
  assert.ok(begin > css.indexOf(`${ROOT} ${PULSE} {`));
  assert.equal(rule(`${ROOT} .egd-desk-window${PULSE}`), '--egdv-fx-s: max(1, 1 / var(--egd-camera-zoom, 1));');
  const card = rule(`${ROOT} .egd-desk-window${PULSE}:not(.egd-entity-active, .egd-card-fullscreen)`);
  assert.equal(card, 'box-shadow: 0 0 0 calc(3px * var(--egdv-fx-s)) var(--egdv-fx-ring), 0 0 0 calc(8px * var(--egdv-fx-s)) var(--egdv-fx-halo), var(--egdv-shadow-rest); animation-name: egdv-fxstrong-card-ring;');
  assert.match(keyframes['egdv-fxstrong-card-ring'], /^0%, 30% \{ box-shadow: 0 0 0 calc\(3px \* var\(--egdv-fx-s\)\) var\(--egdv-fx-ring\), 0 0 0 calc\(12px \* var\(--egdv-fx-s\)\) var\(--egdv-fx-halo\), var\(--egdv-shadow-rest\); \}/);
  assert.ok(keyframes['egdv-fxstrong-card-ring'].endsWith('var(--egdv-fx-none), var(--egdv-shadow-rest); }'), 'ends on the card\'s resting shadow');
  // The active card: its own edge is a 1.5px line of light with no gap. The mark is 3px in the strong accent, 3px away from the card.
  assert.ok(css.includes('outline: calc(1.5px / var(--egd-camera-zoom, 1)) solid var(--egdv-focus-line);\n    outline-offset: 0;'));
  const active = rule(`${ROOT} .egd-desk-window${PULSE}.egd-entity-active:not(.egd-card-fullscreen)`);
  assert.equal(active, 'outline: calc(3px * var(--egdv-fx-s)) solid var(--egdv-fx-ring); outline-offset: calc(3px * var(--egdv-fx-s)); animation-name: egdv-fxstrong-card-edge;');
  assert.match(keyframes['egdv-fxstrong-card-edge'], /^0%, 30% \{ outline-color: var\(--egdv-fx-ring\);/);
  assert.match(keyframes['egdv-fxstrong-card-edge'], /100% \{ outline-color: var\(--egdv-fx-none\);/);
  assert.doesNotMatch(keyframes['egdv-fxstrong-card-edge'], /box-shadow/, 'the focus glow of the active card stays as it is');
  assert.equal(rule(`${ROOT} .egd-desk-window${PULSE}.egd-card-fullscreen`), 'box-shadow: none; animation-name: none;');
});

test('reduced motion (system and Desk setting): no animation, so nothing moves and no old name is drawn; ground and ring stand still', () => {
  // The system setting: the look's one reduced-motion rule stops every animation of an element whose class starts with egd-.
  assert.ok(css.slice(css.indexOf(LOOK_BEGIN), begin).includes('@media (prefers-reduced-motion: reduce) {\n  :root.egd-design-virtual :is([id^="egd-"], [class*="egd-"]) { transition: none !important; animation: none !important; }'));
  assert.ok(T.TALKFX_NAME_CLASS.startsWith('egd-'));
  assert.equal(rule(`${REDUCE} :is(${PULSE}, ${NAME})`), 'animation: none !important;');
  assert.equal(rule(`${REDUCE} .egd-desk-window-board${NAME}[${T.TALKFX_NAME_WAS_ATTR}]::before`), 'content: none;');
  // The old name is visible only through a value that the swap animation alone sets: no animation, no old name (both settings).
  assert.equal(bare.split('--egdv-fx-was').length - 1, 4);
  for (const r of rules) if (r.selector !== GHOST) assert.doesNotMatch(r.body, /--egdv-fx-was/, r.selector);
  assert.doesNotMatch(keyframes['egdv-fxstrong-name-control'], /--egdv-fx-was/);
  // movement lives in keyframes only (the one fixed offset of the old name is hidden with it)
  for (const r of rules) if (r.selector !== GHOST) assert.doesNotMatch(r.body, /transform|translate/, r.selector);
  // the still ring and ground come from the rules themselves
  assert.match(rule(`${ROOT} ${PULSE}`), /^box-shadow: 0 0 0 2px var\(--egdv-fx-ring\)/);
  assert.match(rule(`${ROOT} :is(.egd-desk-window-board, .egd-desk-window-board-menu)${NAME}`), /background-color: var\(--egdv-fx-tint\);/);
});

test('helper, look on: the name element carries the class and the old name for the pulse time, then both are taken off; no old name -> no attribute', () => {
  const w = world(), label = node('물류');
  assert.equal(w.fx.name(label, '물류'), true);
  assert.deepEqual(label.writes, [`attr ${T.TALKFX_NAME_WAS_ATTR}=물류`, `add ${T.TALKFX_NAME_CLASS}`]);
  assert.equal([...w.timers.values()][0].ms, T.TALKFX_PULSE_MS); assert.ok(T.TALKFX_PULSE_MS >= T.TALKFX_FADE_MS);
  w.pass(T.TALKFX_PULSE_MS);
  assert.equal(label.classes.size, 0); assert.equal(label.attrs.size, 0); assert.equal(w.timers.size, 0);
  const control = node();
  assert.equal(w.fx.name(control), true); assert.deepEqual(control.writes, [`add ${T.TALKFX_NAME_CLASS}`]);
  // a second change while the first is shown: the earlier old name is replaced, one timer
  const again = node();
  w.fx.name(again, 'A'); w.pass(300); w.fx.name(again, ''); assert.equal(again.attrs.size, 0); assert.equal([...w.timers.values()].filter(t => t.ms === T.TALKFX_PULSE_MS).length, 2);
  w.pass(T.TALKFX_PULSE_MS); assert.equal(again.classes.size + control.classes.size, 0); assert.equal(w.timers.size, 0);
});

test('helper, look off or no timer: false and no write', () => {
  const w = world(false), label = node('물류');
  assert.equal(w.fx.name(label, '물류'), false); assert.deepEqual(label.writes, []); assert.equal(w.timers.size, 0);
  const bareFx = T.createTalkFx({ isOn: () => true }), other = node();
  assert.equal(bareFx.name(other, 'x'), false); assert.deepEqual(other.writes, []);
  assert.equal(world().fx.name(null, 'x'), false);
});

// The surface's helper with a small page (the same harness as the TALKFX test).
function surfaceHelper({ on = true } = {}) {
  const part = js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END));
  const body = part.slice(part.indexOf('  let talkFxOne = null;'));
  const timers = [];
  const page = { TalkFx: T, designVirtualWatch: { isOn: () => on }, window: { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {} },
    document: { getElementById: () => null, querySelectorAll: () => [] } };
  const make = new Function(...Object.keys(page), `${body}\n return { talkFxBoardName };`);
  return { ...make(...Object.values(page)), timers };
}

test('the surface helper: before the heads are written again, the name element gets the old name and both head elements the class; look off: nothing', () => {
  const s = surfaceHelper();
  const label = node('물류'), control = node();
  assert.equal(s.talkFxBoardName({ _deskWindowShell: { boardMetadata: label, boardMenu: control } }), true);
  assert.equal(label.attrs.get(T.TALKFX_NAME_WAS_ATTR), '물류'); assert.ok(label.classes.has(T.TALKFX_NAME_CLASS) && control.classes.has(T.TALKFX_NAME_CLASS));
  assert.equal(control.attrs.size, 0);
  const none = node('', true), noneControl = node(); // no Board until now: the name element is hidden, there is no old name
  assert.equal(s.talkFxBoardName({ _deskWindowShell: { boardMetadata: none, boardMenu: noneControl } }), true);
  assert.equal(none.attrs.size, 0); assert.ok(none.classes.has(T.TALKFX_NAME_CLASS));
  assert.equal(s.talkFxBoardName({}), false); assert.equal(s.talkFxBoardName(null), false);
  assert.equal(s.timers.length, 4); assert.ok(s.timers.every(timer => timer.ms === T.TALKFX_PULSE_MS));
  const off = surfaceHelper({ on: false }), a = node('물류'), b = node();
  assert.equal(off.talkFxBoardName({ _deskWindowShell: { boardMetadata: a, boardMenu: b } }), false);
  assert.deepEqual(a.writes, []); assert.deepEqual(b.writes, []); assert.equal(off.timers.length, 0);
});

test('the call: once in each of the two functions the Board menu and the talk path share, right before the heads are written again, guarded by typeof', () => {
  assert.equal(js.split(CALL).length - 1, 2);
  const add = js.slice(js.indexOf('  function addViewToBoard(view, projectionId) {'), js.indexOf('  function removeViewFromBoard(view) {'));
  const remove = js.slice(js.indexOf('  function removeViewFromBoard(view) {'), js.indexOf('  function dismissBoardMembershipSuggestion(view) {'));
  for (const fn of [add, remove]) assert.equal(fn.split(CALL + '    syncAllDeskWindowBoardMetadata();\n    refreshDeskMinimap();\n    return true;\n  }').length - 1, 1);
  assert.ok(add.indexOf('if (view.dataset.projectionId === target.id) return true;') < add.indexOf(CALL), 'no change, no mark');
  // the talk path and the menu call these two functions, so both show the same result
  assert.match(js, /const applied = target\.action === 'remove' \? removeViewFromBoard\(view\) : addViewToBoard\(view, target\.projectionId\);/);
  const part = js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END));
  assert.match(part, /\n  function talkFxBoardName\(view\) \{/);
  assert.ok(js.indexOf(JS_BEGIN) < js.indexOf(CALL), 'a function declaration in the outer scope, above its callers');
});

test('the Desk is kept: the lane\'s code reads and writes no camera, no scroll place, no focus and no card place (a target off screen stays off screen)', () => {
  const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/.*$/gm, '$1');
  const part = strip(js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END)));
  const FORBIDDEN = /camera|scroll|\.focus\(|panTo|zoom|\.style\b|getBoundingClientRect|offset(Left|Top|Width|Height)|\.x\b|\.y\b|markAgendaDirty|state\.[a-zA-Z]+\s*=|dataset\.[a-zA-Z]+\s*=|bringToFront|zIndex|activeEntityId/i;
  assert.doesNotMatch(part, FORBIDDEN, 'the surface helpers');
  const code = strip(mod);
  assert.doesNotMatch(code.replace(/style\?\.(setProperty|removeProperty)\?\.\('animation-delay'[^)]*\)/g, ''), FORBIDDEN, 'the module (its one style write is the animation delay)');
  // the CSS block: the camera value is only read to keep the ring's on-screen size
  assert.equal(bare.split('--egd-camera-zoom').length - 1, 1);
  assert.doesNotMatch(bare, /--egd-camera-(x|y)|scroll/);
});

test('timers: the module calls no timer of its own scope; the surface hands in the window ones', () => {
  const code = mod.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/.*$/gm, '$1');
  assert.doesNotMatch(code, /(^|[^.\w$])(setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame)\s*\(/m);
  assert.doesNotMatch(code, /\b(document|window|fetch)\b/);
  const fn = js.slice(js.indexOf(FN_BEGIN), js.indexOf(FN_END));
  assert.doesNotMatch(fn, /setTimeout|setInterval|requestAnimationFrame|document\.|window\./);
});

test('look off is the base: outside the marked CSS block, the marked function and the two call lines the lane commit equals the base commit', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL), baseMod = gitFile(BASE_COMMIT, MOD_REL);
  const laneCss = gitFile(LANE_COMMIT, CSS_REL), laneJs = gitFile(LANE_COMMIT, JS_REL), laneMod = gitFile(LANE_COMMIT, MOD_REL);
  if ([baseCss, baseJs, baseMod, laneCss, laneJs, laneMod].includes(null)) return t.skip('base or lane commit not in this checkout'); // the range checks above still hold
  const laneBlock = laneCss.slice(laneCss.indexOf(BEGIN), laneCss.indexOf(END) + END.length);
  assert.equal(laneCss.replace(laneBlock + '\n\n', ''), baseCss, 'CSS: only the marked block was added');
  assert.equal(laneBlock, block, 'the block in this file is the lane\'s');
  let back = laneJs;
  const fn = back.slice(back.indexOf(FN_BEGIN), back.indexOf(FN_END));
  assert.ok(fn.length > 0 && back.indexOf(FN_BEGIN) > back.indexOf(JS_BEGIN) && back.indexOf(FN_END) < back.indexOf(JS_END), 'the function sits inside the TALKFX JS range');
  back = back.replace(fn, () => '');
  assert.equal(back.split(CALL).length - 1, 2);
  back = back.split(CALL).join('');
  assert.equal(back, baseJs, 'JS: only the marked function and the two call lines differ from the base');
  // The module: what the base exported and did is still there; the additions are the name mark (on only, proven above).
  let modBack = laneMod;
  const undo = (now, was) => { assert.equal(modBack.split(now).length - 1, 1, now.slice(0, 80)); modBack = modBack.replace(now, () => was); };
  undo(modBack.slice(modBack.indexOf('// Lane FXSTRONG: a Board name in a window head that changed.'), modBack.indexOf('export const TALKFX_PULSE_MS')), '');
  undo('{ mark, paint, pulse, name, enter, once }', '{ mark, paint, pulse, enter, once }');
  undo('function show(element, className, elapsed, total, attribute = null) {', 'function show(element, className, elapsed, total) {');
  undo(" if (attribute) element.removeAttribute?.(attribute); } catch", " } catch");
  undo(modBack.slice(modBack.indexOf('    // name(element, was):'), modBack.indexOf('    enter(element, id) {')), '');
  assert.equal(modBack, baseMod, 'module: only the name mark was added');
});
