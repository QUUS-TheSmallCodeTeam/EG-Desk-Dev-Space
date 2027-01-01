// Round n design ninth pass (lane TALKFX; user 12-01 22:33 "the visual interaction matters"). Holds: (1) the V9-TALKFX CSS block is one
// marked block, the last one before the end of the look, every selector under the root class and under the two classes the surface
// writes only while the look is on; (2) the helper: on -> the class for the pulse time, once, continued on an element drawn again;
// off -> no write at all; timers only through the ones handed in; (3) every talk flow calls the one helper where its change is
// applied; (4) reduced motion: no animation, the edge stays; (5) outside the marked ranges and the named call lines the lane's files
// equal the base commit.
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
const BASE_COMMIT = 'ab57e879', LANE_COMMIT = 'c2d1c5f2';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js', MOD_REL = 'overlay/resources/EGDeskTalkFx.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL), mod = read(MOD_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-TALKFX-BEGIN */', END = '/* EGD-DESIGN-V9-TALKFX-END */';
const PREV_END = '/* EGD-DESIGN-V9-TITLEDUP-END */';
const JS_BEGIN = '  // EGD-DESIGN-V9-TALKFX-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-TALKFX-JS-END\n';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const V9 = /\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g;
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
// The style rules of the block: keyframes taken out, the one media rule opened.
const keyframes = [...bare.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => ({ name: m[1], body: m[2] }));
const noFrames = bare.replace(/@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
const media = [...noFrames.matchAll(/@media\s*([^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => ({ query: m[1].trim(), body: m[2] }));
const plain = noFrames.replace(/@media\s*[^{]+\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
const rulesOf = text => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2].trim().replace(/\s+/g, ' ') }));
const rules = rulesOf(plain), mediaRules = media.flatMap(m => rulesOf(m.body));

// An element as the helper sees it: a class list, a style, and a log of every write.
function node() {
  const n = { classes: new Set(), styles: new Map(), writes: [] };
  n.classList = { add: c => { n.writes.push(`add ${c}`); n.classes.add(c); }, remove: c => { n.writes.push(`remove ${c}`); n.classes.delete(c); }, contains: c => n.classes.has(c) };
  n.style = { setProperty: (k, v) => { n.writes.push(`style ${k}=${v}`); n.styles.set(k, v); }, removeProperty: k => { if (n.styles.delete(k)) n.writes.push(`unstyle ${k}`); } };
  return n;
}
// A clock and timers the test moves by hand.
function world(on = true) {
  const w = { t: 1000, on, timers: new Map(), next: 1, cleared: [] };
  w.fx = T.createTalkFx({ isOn: () => w.on, now: () => w.t, setTimer: (fn, ms) => { const id = w.next++; w.timers.set(id, { fn, at: w.t + ms, ms }); return id; }, clearTimer: id => { w.cleared.push(id); w.timers.delete(id); } });
  w.pass = ms => { w.t += ms; for (const [id, timer] of [...w.timers]) if (timer.at <= w.t) { w.timers.delete(id); timer.fn(); } };
  return w;
}

test('v9 talkfx is one marked block, after TITLEDUP and right before the end of the look', () => {
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-TALKFX').length - 1, 2, 'the name appears only in the two markers');
  assert.ok(begin > css.indexOf(PREV_END));
  assert.equal(css.slice(css.indexOf(PREV_END) + PREV_END.length, begin).replace(V9, '').trim(), '', 'only v9 blocks between TITLEDUP and this one');
  assert.equal(css.slice(end + END.length, css.indexOf(LOOK_END)).replace(V9, '').trim(), '', 'nothing but later v9 blocks follows it inside the look');
  assert.equal(css.indexOf(LOOK_END), css.lastIndexOf(LOOK_END));
  assert.ok(readCssRules(block).length >= 1);
});

test('every selector sits under the root class and under one of the two classes the helper writes', () => {
  assert.ok(rules.length >= 3);
  for (const rule of [...rules, ...mediaRules]) {
    assert.ok(rule.selector.startsWith(':root.egd-design-virtual'), rule.selector);
    assert.ok(!rule.selector.slice(5).includes(':root'), rule.selector);
    assert.ok(!rule.selector.replace(/\([^()]*\)/g, '').includes(','), `one selector per rule: ${rule.selector}`);
    assert.match(rule.selector, new RegExp(`\\.(${T.TALKFX_PULSE_CLASS}|${T.TALKFX_IN_CLASS})\\b`), rule.selector);
  }
  // Paint only: nothing takes or moves space.
  for (const rule of [...rules, ...mediaRules]) assert.doesNotMatch(rule.body, /\b(display|width|height|margin|padding|position|transform|inset|top|left|font|border-width)\s*:/, rule.selector);
  assert.equal(keyframes.length, 2);
  for (const frame of keyframes) { assert.match(frame.name, /^egdv-talkfx-/); assert.doesNotMatch(frame.body, /transform|width|height|margin|padding/); }
});

test('the pulse: the existing accent colour, once, the time the helper holds; a resting head control is fully shown while marked', () => {
  const pulse = rules.find(rule => rule.selector === `:root.egd-design-virtual .${T.TALKFX_PULSE_CLASS}`);
  assert.ok(pulse);
  assert.match(pulse.body, /outline: 2px solid var\(--egd-primary\);/);
  assert.match(pulse.body, new RegExp(`animation-name: egdv-talkfx-pulse; animation-duration: ${T.TALKFX_PULSE_MS}ms; animation-timing-function: ease-out; animation-iteration-count: 1; animation-fill-mode: both;`));
  assert.ok(T.TALKFX_PULSE_MS >= 1000 && T.TALKFX_PULSE_MS <= 1500);
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no colour of its own');
  assert.doesNotMatch(bare, /infinite/);
  const frames = keyframes.find(frame => frame.name === 'egdv-talkfx-pulse');
  assert.match(frames.body, /outline-color: var\(--egd-primary\)/); assert.match(frames.body, /100%\s*\{\s*outline-color: transparent;/);
  const shown = rules.find(rule => /engine-chip/.test(rule.selector));
  assert.equal(shown.selector, `:root.egd-design-virtual .egd-chat-card :is(button.egd-codex-engine-chip, .egd-proc-toolbar, .egd-codex-conversation-recipient).${T.TALKFX_PULSE_CLASS}`);
  assert.equal(shown.body, 'opacity: 1 !important;');
  // the rule that rests the chip and the opener (v7) is the one this must win over while marked
  assert.ok(css.includes(':is(button.egd-codex-engine-chip, .egd-proc-toolbar):not(:hover, :focus-visible, :active, .egd-codex-engine-chip-open, [aria-expanded="true"])'));
  const fade = rules.find(rule => rule.selector === `:root.egd-design-virtual .${T.TALKFX_IN_CLASS}`);
  assert.match(fade.body, new RegExp(`animation-name: egdv-talkfx-in; animation-duration: ${T.TALKFX_IN_MS}ms; animation-timing-function: ease-out; animation-iteration-count: 1; animation-fill-mode: both;`));
});

test('reduced motion (the system setting and the Desk setting): no animation, the edge of the pulse rule stays until the mark is taken off', () => {
  // The system setting: the look's one reduced-motion rule stops every animation of an element whose class starts with egd- (both classes do).
  assert.equal(media.length, 0, 'no second reduced-motion media rule in the look');
  assert.ok(css.slice(css.indexOf(LOOK_BEGIN), begin).includes('@media (prefers-reduced-motion: reduce) {\n  :root.egd-design-virtual :is([id^="egd-"], [class*="egd-"]) { transition: none !important; animation: none !important; }'));
  assert.ok(T.TALKFX_PULSE_CLASS.startsWith('egd-') && T.TALKFX_IN_CLASS.startsWith('egd-'));
  const SEL = `:is(.${T.TALKFX_PULSE_CLASS}, .${T.TALKFX_IN_CLASS})`;
  const desk = rules.find(rule => rule.selector.includes('[data-egd-motion="reduce"]'));
  assert.equal(desk.selector, `:root.egd-design-virtual[data-egd-motion="reduce"] ${SEL}`); assert.equal(desk.body, 'animation: none !important;');
  // the still edge comes from the pulse rule itself (not from the keyframes), so it is there without the animation
  assert.match(rules.find(rule => rule.selector === `:root.egd-design-virtual .${T.TALKFX_PULSE_CLASS}`).body, /^outline: 2px solid var\(--egd-primary\);/);
});

test('helper, look on: a marked target is pulsed once for the pulse time and the class is taken off again', () => {
  const w = world(), chip = node();
  assert.equal(w.fx.paint(chip, 'settings/t1'), false); assert.deepEqual(chip.writes, [], 'nothing marked: a read');
  assert.equal(w.fx.mark('settings/t1'), true);
  w.pass(200); // the redraw comes a little later: the pulse starts there, whole
  assert.equal(w.fx.paint(chip, 'settings/t1'), true);
  assert.deepEqual(chip.writes, [`add ${T.TALKFX_PULSE_CLASS}`]);
  assert.equal([...w.timers.values()][0].ms, T.TALKFX_PULSE_MS);
  w.pass(500);
  const again = node(); // the chat was drawn again: a new element continues at the same point
  assert.equal(w.fx.paint(again, 'settings/t1'), true);
  assert.deepEqual(again.writes, [`add ${T.TALKFX_PULSE_CLASS}`, 'style animation-delay=-500ms']);
  w.pass(T.TALKFX_PULSE_MS - 500);
  assert.equal(chip.classes.size, 0); assert.equal(again.classes.size, 0); assert.equal(again.styles.size, 0);
  const late = node();
  assert.equal(w.fx.paint(late, 'settings/t1'), false); assert.deepEqual(late.writes, [], 'once: a later draw is not marked');
  assert.equal(w.timers.size, 0);
});

test('helper: a mark whose target is never drawn runs out; another id is not touched; a second pulse on one element keeps one timer', () => {
  const w = world(), name = node();
  w.fx.mark('bind/t1/b2');
  assert.equal(w.fx.paint(name, 'bind/t1/b1'), false, 'the old Board name is not the changed one');
  w.pass(T.TALKFX_WAIT_MS + 1);
  assert.equal(w.fx.paint(name, 'bind/t1/b2'), false); assert.deepEqual(name.writes, []);
  const card = node();
  assert.equal(w.fx.pulse(card), true); w.pass(300); assert.equal(w.fx.pulse(card), true);
  assert.equal(w.timers.size, 1); assert.equal(w.cleared.length, 1);
  w.pass(T.TALKFX_PULSE_MS); assert.equal(card.classes.size, 0);
});

test('a reopened card gets the quiet mark and returns to its usual edge', () => {
  const w = world(), card = node();
  assert.equal(w.fx.pulse(card, { quiet: true }), true);
  assert.deepEqual([...card.classes], [T.TALKFX_QUIET_PULSE_CLASS]);
  w.pass(T.TALKFX_PULSE_MS);
  assert.equal(card.classes.size, 0);
});

test('helper: a receipt line comes in the first time it is drawn, continues when drawn again at once, and never again', () => {
  const w = world(), line = node();
  assert.equal(w.fx.enter(line, 'r/1'), true); assert.deepEqual(line.writes, [`add ${T.TALKFX_IN_CLASS}`]);
  w.pass(100); const second = node();
  assert.equal(w.fx.enter(second, 'r/1'), true); assert.deepEqual(second.writes, [`add ${T.TALKFX_IN_CLASS}`, 'style animation-delay=-100ms']);
  w.pass(T.TALKFX_IN_MS); assert.equal(line.classes.size + second.classes.size, 0);
  const third = node(); assert.equal(w.fx.enter(third, 'r/1'), false); assert.deepEqual(third.writes, []);
  assert.equal(w.fx.once('procedure/k'), true); assert.equal(w.fx.once('procedure/k'), false);
});

test('helper, look off: every call returns false and writes nothing; what was first seen with the look off stays quiet when it turns on', () => {
  const w = world(false), a = node();
  assert.equal(w.fx.mark('settings/t1'), false); assert.equal(w.fx.paint(a, 'settings/t1'), false); assert.equal(w.fx.pulse(a), false);
  assert.equal(w.fx.enter(a, 'r/1'), false); assert.equal(w.fx.once('procedure/k'), false);
  assert.deepEqual(a.writes, []); assert.equal(w.timers.size, 0);
  w.on = true;
  assert.equal(w.fx.paint(a, 'settings/t1'), false); assert.equal(w.fx.enter(a, 'r/1'), false); assert.equal(w.fx.once('procedure/k'), false);
  assert.deepEqual(a.writes, []);
  // no timer handed in: no class (it could never be taken off)
  const bare = T.createTalkFx({ isOn: () => true }), b = node();
  assert.equal(bare.pulse(b), false); bare.mark('x'); assert.equal(bare.paint(b, 'x'), false); assert.equal(bare.enter(b, 'y'), false); assert.deepEqual(b.writes, []);
  // broken inputs are swallowed
  assert.equal(world().fx.pulse(null), false); assert.equal(T.createTalkFx({ isOn: () => { throw new Error('x'); }, setTimer: () => 1 }).pulse(node()), false);
});

test('timers: the module calls no timer of its own scope (system scope has none); the surface hands in the window ones', () => {
  const code = mod.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/.*$/gm, '$1');
  assert.doesNotMatch(code, /(^|[^.\w$])(setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame)\s*\(/m);
  assert.doesNotMatch(code, /\b(document|window|fetch)\b/);
  const part = js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END));
  assert.match(part, /setTimer: \(fn, ms\) => window\.setTimeout\(fn, ms\), clearTimer: id => window\.clearTimeout\(id\)/);
  assert.match(part, /isOn: \(\) => typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true/);
  assert.match(part, /ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskTalkFx\.sys\.mjs'\)/);
});

// The lines the lane changed or added outside its marked JS block. Each is guarded by typeof (test harnesses eval pieces of the surface).
const CALLS = [
  ["membership: after the same functions the Board menu calls", "if (applied && typeof talkFxApplied === 'function') talkFxApplied('membership', { view, projectionId: target.action === 'remove' ? null : target.projectionId });"],
  ["bind: in the controller's apply", "apply: (boardId, threadId) => { void codexBridge.bindBoard(threadId, boardId); if (typeof talkFxApplied === 'function') talkFxApplied('bind', { threadId, boardId });"],
  ["bind: the Board name in the chat head", "return nameEl && typeof talkFxPaint === 'function' ? talkFxPaint(nameEl, `bind/${thread.id}/${named.boardId || ''}`) : nameEl;"],
  ["settings: in the controller's apply", "apply: (effort, threadId) => { if (typeof talkFxApplied === 'function') talkFxApplied('settings', { threadId });"],
  ["settings: the chip", "return typeof talkFxPaint === 'function' ? talkFxPaint(engineChip, `settings/${thread.id}`) : engineChip;"],
  ["procedure: where the applied change is first seen", "if (procTalkEntry?.status === 'receipt' && typeof talkFxApplied === 'function') talkFxApplied('procedure', { key: procTalkKey });"],
  ["receipts in the block under the answer (MemBrain, settings)", "if (typeof talkFxEnter === 'function' && typeof conversation?.querySelectorAll === 'function') for (const liveLine of conversation.querySelectorAll('.egd-codex-receipts [data-state=\"live\"]')) talkFxEnter(liveLine, `${liveLine.dataset.testid}/${liveLine.dataset.answerId}`);"],
];
const RECEIPTS = ['chat-board-bind-talk-receipt', 'chat-board-membership-talk-receipt', 'chat-settings-talk-receipt', 'chat-procedure-talk-receipt'];

test('every talk flow calls the one helper where its change is applied, and each call is there once', () => {
  for (const [what, line] of CALLS) assert.equal(js.split(line).length - 1, 1, what);
  for (const testid of RECEIPTS) {
    const at = js.indexOf(`conversation.appendChild((typeof talkFxEnter === 'function' ? talkFxEnter : (line => line))(el('div', { class: 'egd-codex-run-status', role: 'status', data: { testid: '${testid}', runId: run.runId } }`);
    assert.ok(at > 0, testid);
  }
  // the settings apply still hands back what setThreadEffort returns
  assert.match(js, /talkFxApplied\('settings', \{ threadId \}\); \/\* V9-TALKFX: look on only \*\/ return codexBridge\.setThreadEffort\(threadId, effort\); \}/);
  // the membership apply still returns what the Board functions returned
  assert.match(js, /const applied = target\.action === 'remove' \? removeViewFromBoard\(view\) : addViewToBoard\(view, target\.projectionId\);[^\n]*\n[^\n]*talkFxApplied\('membership'[^\n]*\n    return applied;/);
  // declared before the render code that reads them (no TDZ: they are function declarations in the outer scope)
  const part = js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END));
  for (const name of ['talkFxApplied', 'talkFxPaint', 'talkFxEnter']) assert.match(part, new RegExp(`\\n  function ${name}\\(`));
  assert.ok(js.indexOf(JS_BEGIN) < js.indexOf(CALLS[0][1]));
});

// The surface's helper, run with a small page: which elements are marked for each kind.
function surfaceHelper({ on = true } = {}) {
  const part = js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END));
  const body = part.slice(part.indexOf('  let talkFxOne = null;'));
  const timers = [];
  const row = node(), opener = node();
  const page = { TalkFx: T, designVirtualWatch: { isOn: () => on }, window: { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {} },
    document: { getElementById: id => (id === 'board-2' ? { querySelector: sel => (sel === '.egd-board-region-title' ? row : null) } : null),
      querySelectorAll: sel => (sel === '.egd-chat-card [data-testid="chat-procedures"]' ? [opener] : []) } };
  const make = new Function(...Object.keys(page), `${body}\n return { talkFxApplied, talkFxPaint, talkFxEnter };`);
  return { ...make(...Object.values(page)), row, opener, timers };
}

test('the surface helper, look on: card and new Board row; Board name; chip; opener; a line comes in', () => {
  const s = surfaceHelper(), card = node();
  assert.equal(s.talkFxApplied('membership', { view: card, projectionId: 'board-2' }), true);
  assert.ok(card.classes.has(T.TALKFX_PULSE_CLASS) && s.row.classes.has(T.TALKFX_PULSE_CLASS));
  const out = node();
  assert.equal(s.talkFxApplied('membership', { view: out, projectionId: null }), true, 'taken out of its Board: the card alone');
  assert.equal(s.talkFxApplied('bind', { threadId: 't1', boardId: 'board-2' }), true);
  const oldName = node(), newName = node();
  assert.equal(s.talkFxPaint(oldName, 'bind/t1/board-1'), oldName); assert.equal(oldName.classes.size, 0);
  assert.equal(s.talkFxPaint(newName, 'bind/t1/board-2'), newName); assert.ok(newName.classes.has(T.TALKFX_PULSE_CLASS));
  assert.equal(s.talkFxApplied('settings', { threadId: 't1' }), true);
  const chip = node(), otherChip = node();
  s.talkFxPaint(otherChip, 'settings/t2'); assert.equal(otherChip.classes.size, 0, 'another conversation\'s chip is not marked');
  s.talkFxPaint(chip, 'settings/t1'); assert.ok(chip.classes.has(T.TALKFX_PULSE_CLASS));
  assert.equal(s.talkFxApplied('procedure', { key: 'c1/r1' }), true); assert.ok(s.opener.classes.has(T.TALKFX_PULSE_CLASS));
  const before = s.opener.writes.length;
  assert.equal(s.talkFxApplied('procedure', { key: 'c1/r1' }), false, 'every later draw of the same receipt: nothing'); assert.equal(s.opener.writes.length, before);
  const line = node(); assert.equal(s.talkFxEnter(line, 'r/1'), line); assert.ok(line.classes.has(T.TALKFX_IN_CLASS));
  assert.ok(s.timers.every(timer => timer.ms > 0 && timer.ms <= T.TALKFX_PULSE_MS));
  assert.equal(s.talkFxApplied('unknown', {}), false); assert.equal(s.talkFxPaint(null, 'x'), null);
});

test('the surface helper, look off: no element is written, no timer is set', () => {
  const s = surfaceHelper({ on: false }), card = node(), chip = node(), line = node();
  assert.equal(s.talkFxApplied('membership', { view: card, projectionId: 'board-2' }), false);
  assert.equal(s.talkFxApplied('bind', { threadId: 't1', boardId: 'board-2' }), false);
  assert.equal(s.talkFxApplied('settings', { threadId: 't1' }), false);
  assert.equal(s.talkFxApplied('procedure', { key: 'c1/r1' }), false);
  assert.equal(s.talkFxPaint(chip, 'settings/t1'), chip); assert.equal(s.talkFxEnter(line, 'r/1'), line);
  for (const element of [card, chip, line, s.row, s.opener]) assert.deepEqual(element.writes, []);
  assert.equal(s.timers.length, 0);
});

test('look off is the base: outside the marked ranges and the named call lines the files equal the base commit', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL);
  // MERGE5: other lanes (ONTOLINK, ONTOCARD, REVEAL) now change the same files, so the lane commit, not the working copy, is compared with the base commit.
  const laneCss = gitFile(LANE_COMMIT, CSS_REL), js = gitFile(LANE_COMMIT, JS_REL);
  if (baseCss === null || baseJs === null || laneCss === null || js === null) return t.skip('base or lane commit not in this checkout'); // no history here: the range checks above still hold
  const laneBlock = laneCss.slice(laneCss.indexOf(BEGIN), laneCss.indexOf(END) + END.length);
  assert.equal(laneCss.replace(laneBlock + '\n\n', ''), baseCss, 'CSS: only the marked block was added');
  // JS: take the marked block out and put every changed line back to its base form; the rest must be the base, byte for byte.
  let back = js.slice(0, js.indexOf(JS_BEGIN)) + js.slice(js.indexOf(JS_END) + JS_END.length);
  const undo = (now, was) => { assert.equal(back.split(now).length - 1, 1, now.slice(0, 90)); back = back.replace(now, () => was); };
  undo("    const applied = target.action === 'remove' ? removeViewFromBoard(view) : addViewToBoard(view, target.projectionId); // (EGDESK_BOARD_MEMBERSHIP_BY_TALK)\n    " + CALLS[0][1] + " // V9-TALKFX: look on only\n    return applied; // (EGDESK_BOARD_MEMBERSHIP_BY_TALK)",
    "    return target.action === 'remove' ? removeViewFromBoard(view) : addViewToBoard(view, target.projectionId); // (EGDESK_BOARD_MEMBERSHIP_BY_TALK)");
  undo(" if (typeof talkFxApplied === 'function') talkFxApplied('bind', { threadId, boardId }); /* V9-TALKFX: look on only */ }, invalidate", " }, invalidate");
  undo("          const nameEl = named ? el(", "          return named ? el(");
  undo(" : null;\n          " + CALLS[2][1] + " // V9-TALKFX: marked once after a talk-made change (look on only)", " : null;");
  undo("apply: (effort, threadId) => { if (typeof talkFxApplied === 'function') talkFxApplied('settings', { threadId }); /* V9-TALKFX: look on only */ return codexBridge.setThreadEffort(threadId, effort); }, invalidate", "apply: (effort, threadId) => codexBridge.setThreadEffort(threadId, effort), invalidate");
  undo("        const engineChip = el('button', {", "        return el('button', {");
  undo("\n        " + CALLS[4][1] + " // V9-TALKFX: marked once after a talk-made change (look on only)", "");
  undo("          " + CALLS[5][1] + " // V9-TALKFX: the opener is marked once (look on only)\n", "");
  undo("        // V9-TALKFX: a receipt line made in this window (state live, in the block under its answer: MemBrain, answer effort) comes in once. Look off: a read, no write.\n        " + CALLS[6][1] + "\n", "");
  for (const [testid, id] of [['chat-board-bind-talk-receipt', 'bind-receipt/${bindKey}'], ['chat-board-membership-talk-receipt', 'membership-receipt/${memberTalkKey}'], ['chat-settings-talk-receipt', 'settings-receipt/${talkKey}'], ['chat-procedure-talk-receipt', 'procedure-receipt/${procTalkKey}']]) {
    undo(`conversation.appendChild((typeof talkFxEnter === 'function' ? talkFxEnter : (line => line))(el('div', { class: 'egd-codex-run-status', role: 'status', data: { testid: '${testid}', runId: run.runId } }`,
      `conversation.appendChild(el('div', { class: 'egd-codex-run-status', role: 'status', data: { testid: '${testid}', runId: run.runId } }`);
    undo(")), `" + id + "`));", ")));");
  }
  assert.equal(back, baseJs, 'JS: only the marked block and the named call lines differ from the base');
});
