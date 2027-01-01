// Round n design ninth pass (lane FLY; philosophy P17, gaps V1/V2). Holds: (1) the geometry of a flight is pure: start and end from rects,
// either end off screen means no flight, the time grows with the way and stays within 280..620ms, the token is gone within 700ms;
// (2) reduced motion: no token, only the mark at the far end; look off: no read of a place, no write, no timer; (3) the V9-FLY CSS block is
// one marked block inside the look, before REVEAL, every selector under the root class; (4) the surface wiring is one marked JS section and
// three one-line guarded hooks; outside them the lane's files equal the base commit over the narrowed ranges.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as F from '../overlay/resources/EGDeskFlyFx.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '2ccedf6e';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js', FX_REL = 'overlay/resources/EGDeskFlyFx.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL), fxSource = read(FX_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-FLY-BEGIN */', END = '/* EGD-DESIGN-V9-FLY-END */', REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const JS_BEGIN = '  // EGD-DESIGN-V9-FLY-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-FLY-JS-END\n';
const HOOK_JOIN = "    if (typeof flyFxBoard === 'function') flyFxBoard(view, target, 'join'); // V9-FLY: a token flies from the head to the Board's rail entry (look on only)\n";
const HOOK_LEAVE = "    if (typeof flyFxBoard === 'function') flyFxBoard(view, owner, 'leave'); // V9-FLY: a token flies from the Board's rail entry back to the head (look on only)\n";
const HOOK_RECEIPT = "              if (receiptBlock && typeof flyFxReceipt === 'function') flyFxReceipt(receiptBlock, message.conversationId, message.answerId); // V9-FLY: a new automatic record sends a dot to where the memory is read (look on only)\n";
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const section = js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END) + JS_END.length);
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const VIEW = { width: 1200, height: 800 };
const rect = (left, top, width = 40, height = 20) => ({ left, top, width, height });

// An element as the helper sees it: a rect, a class list and a log of every read and write.
function element(r) {
  const e = { classes: new Set(), log: [] };
  e.getBoundingClientRect = () => { e.log.push('rect'); return r; };
  e.classList = { add: c => { e.log.push(`add ${c}`); e.classes.add(c); }, remove: c => { e.log.push(`remove ${c}`); e.classes.delete(c); }, contains: c => e.classes.has(c) };
  return e;
}
function clock() {
  const c = { t: 0, timers: new Map(), next: 1, set: [] };
  c.setTimer = (fn, ms) => { c.set.push(ms); const id = c.next++; c.timers.set(id, { fn, at: c.t + ms }); return id; };
  c.clearTimer = id => { c.timers.delete(id); };
  c.go = ms => { c.t += ms; for (const [id, timer] of [...c.timers]) if (timer.at <= c.t) { c.timers.delete(id); timer.fn(); } };
  return c;
}
function make({ on = true, reduced = false } = {}) {
  const c = clock(), state = { on, reduced }, tokens = [];
  const fx = F.createFlyFx({ isOn: () => state.on, isReduced: () => state.reduced, viewport: () => VIEW, setTimer: c.setTimer, clearTimer: c.clearTimer,
    makeToken: (plan, kind) => { const token = { plan, kind, removed: false, remove() { token.removed = true; } }; tokens.push(token); return token; } });
  return { c, state, tokens, fx };
}

test('geometry: the middle of a rect, on screen only with a size and the middle inside the viewport', () => {
  assert.deepEqual(F.rectCentre(rect(100, 50, 40, 20)), { x: 120, y: 60 });
  assert.equal(F.rectCentre(rect(0, 0, 0, 0)), null, 'a hidden element has no size');
  assert.equal(F.rectCentre(null), null);
  assert.equal(F.rectCentre({ left: NaN, top: 0, width: 1, height: 1 }), null);
  assert.equal(F.rectOnScreen(rect(100, 50), VIEW), true);
  assert.equal(F.rectOnScreen(rect(-100, 50), VIEW), false);
  assert.equal(F.rectOnScreen(rect(1190, 50), VIEW), false, 'the middle is past the right edge');
  assert.equal(F.rectOnScreen(rect(100, 900), VIEW), false);
  assert.equal(F.rectOnScreen(rect(100, 50, 0, 0), VIEW), false);
  assert.equal(F.rectOnScreen(rect(100, 50), null), false);
  assert.equal(F.rectOnScreen(rect(100, 50), { width: 0, height: 0 }), false);
});

test('geometry: the time grows with the way and stays within 280..620ms; the token is gone within 700ms', () => {
  assert.equal(F.FLY_MIN_MS, 280); assert.equal(F.FLY_MAX_MS, 620); assert.equal(F.FLY_REMOVE_MAX_MS, 700);
  assert.equal(F.flyDuration(0), 280); assert.equal(F.flyDuration(-5), 280); assert.equal(F.flyDuration(NaN), 280);
  assert.equal(F.flyDuration(100), 280);
  assert.equal(F.flyDuration(400), 400);
  assert.equal(F.flyDuration(5000), 620);
  let last = 0;
  for (let d = 0; d <= 3000; d += 50) { const ms = F.flyDuration(d); assert.ok(ms >= last && ms >= 280 && ms <= 620, `${d}px ${ms}ms`); last = ms; }
  for (const ms of [0, 280, 620, 5000, NaN]) assert.ok(F.removeAfter(ms) <= 700);
  assert.equal(F.removeAfter(400), 400);
});

test('geometry: a plan from two rects; either end off screen is no plan; reduced motion keeps the plan but nothing moves', () => {
  const from = rect(600, 300), to = rect(10, 400, 60, 30);
  const plan = F.flightPlan({ from, to, viewport: VIEW });
  assert.deepEqual(plan, { x: 620, y: 310, dx: -580, dy: 105, ms: F.flyDuration(Math.hypot(580, 105)), moves: true });
  assert.equal(plan.x + plan.dx, 40); assert.equal(plan.y + plan.dy, 415);
  assert.equal(F.flightPlan({ from: rect(-500, 300), to, viewport: VIEW }), null);
  assert.equal(F.flightPlan({ from, to: rect(10, 2000), viewport: VIEW }), null);
  assert.equal(F.flightPlan({ from, to: rect(0, 0, 0, 0), viewport: VIEW }), null);
  assert.equal(F.flightPlan({ from, to }), null);
  assert.equal(F.flightPlan({ from, to, viewport: VIEW, reduced: true }).moves, false);
});

test('a flight: one token at the start, taken off when it lands, and the far end marked once', () => {
  const { c, tokens, fx } = make();
  const hidden = element(rect(0, 0, 0, 0)), label = element(rect(600, 300)), entry = element(rect(10, 400, 60, 30));
  assert.equal(fx.fly({ from: [hidden, label], to: entry, kind: 'board' }), true);
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].kind, 'board');
  assert.equal(tokens[0].plan.x, 620, 'the first end that is on screen is the start');
  assert.ok(Math.max(...c.set) <= F.FLY_REMOVE_MAX_MS);
  assert.deepEqual(entry.classes.size, 0, 'no mark before the token lands');
  c.go(tokens[0].plan.ms);
  assert.equal(tokens[0].removed, true);
  assert.ok(entry.classes.has(F.FLY_ARRIVE_CLASS));
  c.go(F.FLY_ARRIVE_MS);
  assert.equal(entry.classes.size, 0);
  assert.equal(c.timers.size, 0, 'no timer is left');
  assert.deepEqual(label.log, ['rect'], 'the start is only read');
  assert.deepEqual(hidden.log, ['rect']);
});

test('a flight back (leave) marks nothing; a far end drawn again meanwhile is marked through arriveAt', () => {
  const { c, tokens, fx } = make();
  const label = element(rect(600, 300)), entry = element(rect(10, 400, 60, 30)), redrawn = element(rect(10, 400, 60, 30));
  assert.equal(fx.fly({ from: entry, to: [label], kind: 'board', pulse: false }), true);
  c.go(700);
  assert.equal(tokens[0].removed, true);
  assert.deepEqual(label.log, ['rect']);
  assert.equal(fx.fly({ from: label, to: entry, kind: 'board', arriveAt: () => redrawn }), true);
  c.go(700);
  assert.ok(redrawn.classes.has(F.FLY_ARRIVE_CLASS) && !entry.classes.has(F.FLY_ARRIVE_CLASS));
});

test('a close can use the same flight with a shorter limit', () => {
  const { c, tokens, fx } = make();
  const from = element(rect(900, 150)), to = element(rect(210, 700));
  assert.equal(fx.fly({ from, to, maxMs: 400 }), true);
  assert.equal(tokens[0].plan.ms, 400);
  c.go(400);
  assert.equal(tokens[0].removed, true);
  assert.ok(to.classes.has(F.FLY_ARRIVE_CLASS));
});

test('either end off screen or missing: nothing at all', () => {
  const { c, tokens, fx } = make();
  const label = element(rect(600, 300)), off = element(rect(-900, 400)), entry = element(rect(10, 400));
  assert.equal(fx.fly({ from: label, to: off, kind: 'board' }), false);
  assert.equal(fx.fly({ from: off, to: entry, kind: 'board' }), false);
  assert.equal(fx.fly({ from: label, to: null, kind: 'board' }), false);
  assert.equal(fx.fly({ from: [], to: entry, kind: 'board' }), false);
  assert.equal(fx.fly({ from: label, to: entry, kind: 'other' }), false);
  assert.equal(tokens.length, 0); assert.equal(c.set.length, 0);
  for (const e of [label, off, entry]) assert.ok(e.log.every(item => item === 'rect'));
});

test('reduced motion: no token, only the mark at the far end (none when the flight asks for no mark)', () => {
  const { c, tokens, fx } = make({ reduced: true });
  const label = element(rect(600, 300)), entry = element(rect(10, 400));
  assert.equal(fx.fly({ from: label, to: entry, kind: 'board' }), true);
  assert.equal(tokens.length, 0);
  assert.ok(entry.classes.has(F.FLY_ARRIVE_CLASS));
  assert.deepEqual(c.set, [F.FLY_ARRIVE_MS]);
  c.go(F.FLY_ARRIVE_MS);
  assert.equal(entry.classes.size, 0);
  assert.equal(fx.fly({ from: entry, to: label, kind: 'board', pulse: false }), false);
  assert.equal(tokens.length, 0); assert.ok(label.log.every(item => item === 'rect'), 'the near end is only read');
});

test('look off: no read of a place, no write, no timer; without a timer nothing is made', () => {
  const { c, tokens, fx } = make({ on: false });
  const label = element(rect(600, 300)), entry = element(rect(10, 400));
  assert.equal(fx.fly({ from: label, to: entry, kind: 'board' }), false);
  assert.deepEqual([label.log, entry.log, tokens.length, c.set.length], [[], [], 0, 0]);
  const made = [];
  const noTimer = F.createFlyFx({ isOn: () => true, viewport: () => VIEW, makeToken: () => { made.push(1); return { remove() {} }; } });
  assert.equal(noTimer.fly({ from: label, to: entry, kind: 'board' }), false);
  assert.equal(made.length, 0);
  assert.equal(F.createFlyFx().fly({ from: label, to: entry }), false);
});

test('the module is pure: no timer of its own, no DOM lookup, no words', () => {
  const code = fxSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/.*$/gm, '$1');
  assert.doesNotMatch(code, /(^|[^.\w$])(setTimeout|clearTimeout|setInterval|requestAnimationFrame)\s*\(/m);
  assert.doesNotMatch(code, /document|window\.|querySelector|ChromeUtils|[가-힣]/);
});

test('v9 fly is one marked block inside the look, before REVEAL', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END), reveal = css.indexOf(REVEAL);
  assert.ok(lookBegin >= 0 && begin > lookBegin && end > begin && end < lookEnd);
  assert.ok(reveal > end, 'REVEAL comes after it');
  assert.equal(css.split('EGD-DESIGN-V9-FLY-').length - 1, 2, 'the name appears only in the two markers');
  assert.equal(css.split('flyfx').length - 1, block.split('flyfx').length - 1, 'nothing outside the block names the lane');
  assert.ok(readCssRules(block).length >= 1);
});

test('every rule is under the root class; the token is a fixed overlay without pointer events; existing tokens only', () => {
  const noFrames = bare.replace(/@keyframes [^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  const selectors = [...noFrames.matchAll(/([^{}]+)\{[^{}]*\}/g)].map(m => m[1].trim()).filter(Boolean);
  assert.equal(selectors.length, 5);
  for (const selector of selectors) {
    assert.ok(selector.startsWith(':root.egd-design-virtual'), selector);
    assert.match(selector, /\.egd-flyfx-(token|arrive)/);
  }
  assert.match(bare, new RegExp(`\\.${F.FLY_TOKEN_CLASS} \\{\\s*position: fixed;[^}]*pointer-events: none;[^}]*animation-name: egdv-flyfx-go;\\s*animation-duration: var\\(--egd-fly-ms, ${F.FLY_MIN_MS}ms\\);[^}]*animation-iteration-count: 1;`));
  assert.match(bare, new RegExp(`\\.${F.FLY_ARRIVE_CLASS} \\{[^}]*animation-name: egdv-flyfx-arrive;\\s*animation-duration: ${F.FLY_ARRIVE_MS}ms;[^}]*animation-iteration-count: 1;`));
  const colours = [...bare.matchAll(/var\((--[a-z-]+)/g)].map(m => m[1]).filter(name => !name.startsWith('--egd-fly-'));
  assert.deepEqual([...new Set(colours)].sort(), ['--egd-primary', '--egdv-glow-soft']);
  assert.match(css, /--egd-primary:/); assert.match(css, /--egdv-glow-soft:/);
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|transition|@media|font|margin|padding|\u2014/);
  // the mark at the far end is paint only: an edge, no size, no place
  const arrive = bare.match(/:root\.egd-design-virtual \.egd-flyfx-arrive \{([^}]*)\}/)[1];
  assert.doesNotMatch(arrive, /width|height|position|transform|display|opacity/);
});

test('reduced motion (Desk setting and system setting): no token is shown, the edge stands still', () => {
  assert.ok(bare.includes(':root.egd-design-virtual[data-egd-motion="reduce"] .egd-flyfx-token { display: none !important; }'));
  assert.ok(bare.includes(':root.egd-design-virtual[data-egd-motion="reduce"] .egd-flyfx-arrive { animation: none !important; }'));
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\n  :root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important; animation: none !important; \}\n\}/);
  assert.match(js, /isReduced: \(\) => prefersReducedMotion\(\)/, 'with the system setting the surface makes no token at all');
  assert.match(bare, /\.egd-flyfx-arrive \{\s*outline: 2px solid var\(--egd-primary\);/);
});

test('the surface wiring: one marked section, three one-line guarded hooks, window timers, the token an aria-hidden overlay', () => {
  assert.equal(js.split(JS_BEGIN).length - 1, 1); assert.equal(js.split(JS_END).length - 1, 1);
  for (const hook of [HOOK_JOIN, HOOK_LEAVE, HOOK_RECEIPT]) assert.equal(js.split(hook).length - 1, 1, hook);
  // round p lane MEMOFLY reuses the FLY helper from its own marked section (same scope); that section is the one other place that names it
  const memoFly = js.slice(js.indexOf('  // EGD-DESIGN-V9-MEMOFLY-JS-BEGIN'), js.indexOf('  // EGD-DESIGN-V9-MEMOFLY-JS-END\n') + '  // EGD-DESIGN-V9-MEMOFLY-JS-END\n'.length);
  // round p batch 12 lane JUMPBACK also reuses it (the flight to the zoom bar's back button) from its own marked section and one hook line in the bar
  const jumpFly = js.slice(js.indexOf('  // EGD-DESIGN-V9-JUMPBACK-JS-BEGIN'), js.indexOf('  // EGD-DESIGN-V9-JUMPBACK-JS-END\n') + '  // EGD-DESIGN-V9-JUMPBACK-JS-END\n'.length);
  const reopenFly = js.match(/^  \/\/ EGD-DESIGN-V9-REOPEN-JS-BEGIN[\s\S]+?^  \/\/ EGD-DESIGN-V9-REOPEN-JS-END$/m)[0];
  assert.match(reopenFly, /flyFx\(\)\?\.fly\(\{ from: .*to: chip, maxMs: 400/);
  const outside = js.replace(section, '').replace(memoFly, '').replace(jumpFly, '').replace(reopenFly, '').replace(HOOK_JOIN, '').replace(HOOK_LEAVE, '').replace(HOOK_RECEIPT, '');
  assert.doesNotMatch(outside, /flyFx|FlyFx|egd-flyfx/, 'nothing else outside the section names the lane');
  assert.ok(js.indexOf(JS_BEGIN) < js.indexOf(HOOK_JOIN) && js.indexOf(HOOK_JOIN) < js.indexOf(HOOK_LEAVE) && js.indexOf(HOOK_LEAVE) < js.indexOf(HOOK_RECEIPT));
  // the hooks sit where the change is made, in the two membership functions the Board menu and the talk path share
  const add = js.slice(js.indexOf('  function addViewToBoard(view, projectionId) {'), js.indexOf('  function removeViewFromBoard(view) {'));
  const remove = js.slice(js.indexOf('  function removeViewFromBoard(view) {'), js.indexOf('  function dismissBoardMembershipSuggestion(view) {'));
  assert.ok(add.includes("    markBoardMembershipDirty(target, 'board-member-add', view);\n" + HOOK_JOIN));
  assert.ok(add.indexOf('if (!change.changed) return false;') < add.indexOf(HOOK_JOIN) && add.indexOf('if (view.dataset.projectionId === target.id) return true;') < add.indexOf(HOOK_JOIN), 'no change, no flight');
  assert.ok(remove.includes('    unbindViewFromBoard(view);\n' + HOOK_LEAVE));
  const code = section.replace(/^\s*\/\/.*$/gm, '');
  assert.match(code, /chrome:\/\/userchrome\/content\/EGDeskFlyFx\.sys\.mjs/);
  assert.match(code, /setTimer: \(fn, ms\) => window\.setTimeout\(fn, ms\), clearTimer: id => window\.clearTimeout\(id\)/);
  assert.doesNotMatch(code, /(^|[^.\w$])(setTimeout|setInterval|requestAnimationFrame)\s*\(/m, 'timers are the window\'s');
  assert.match(code, /el\('span', \{ class: FlyFx\.FLY_TOKEN_CLASS, 'aria-hidden': 'true', data: \{ egdFly: kind \} \}\)/);
  assert.match(code, /isReduced: \(\) => prefersReducedMotion\(\)/);
  assert.match(code, /getElementById\('egd-bag-boards'\)/, 'the rail entry of a Board is the chip the left rail draws');
  assert.match(code, /\[data-eg-memory="open"\]/); assert.match(code, /#egd-dock \[data-id="ontology"\]/);
  // every helper leaves before any lookup with the look off
  for (const name of ['flyFxBoard', 'flyFxReceipt']) {
    const body = code.slice(code.indexOf(`function ${name}(`));
    assert.match(body.slice(0, 260), /try \{\s*if \(!flyFxOn\(\)/, name);
  }
  // nothing on the Desk is moved: no camera, no scroll, no focus, no place of a card
  assert.doesNotMatch(code, /camera|scroll|focus\(|\.style\.(left|top|transform)|moveCard|setCardPosition|[가-힣]{6,}/);
});

test('off identity (static): outside the marked ranges and hook lines the lane equals the base commit over the narrowed ranges', t => {
  const baseJs = gitFile(BASE_COMMIT, JS_REL), baseCss = gitFile(BASE_COMMIT, CSS_REL);
  if (baseJs === null || baseCss === null) { t.skip('the base commit is not in this checkout'); return; }
  assert.doesNotMatch(baseJs, /flyFx|FlyFx|egd-flyfx/); assert.doesNotMatch(baseCss, /flyfx|EGD-DESIGN-V9-FLY/);
  const range = (src, a, b) => { const from = src.indexOf(a), to = src.indexOf(b, from); assert.ok(from >= 0 && to > from, a); return src.slice(from, to); };
  // the two membership functions
  const A = '  function addViewToBoard(view, projectionId) {', B = '  function dismissBoardMembershipSuggestion(view) {';
  const undoneAddRemove = range(js, A, B)
    .replace(HOOK_JOIN, '')
    .replace(HOOK_LEAVE, '')
    .replace("if (!record) { boardNotice('이 카드는 보드에 넣을 수 없습니다.'); return false; }", "if (!record) { boardNotice('이 화면은 Board에 넣을 수 없습니다.'); return false; }");
  assert.equal(undoneAddRemove, range(baseJs, A, B));
  // the lines around the receipt hook
  // W7 can supply the receipt block that FLY animates, so it must run immediately before FLY.
  const worldReceipt = "              if (typeof drawOntologyWorldLoopReceipt === 'function' && ontologyWorldLoopOn()) receiptBlock = drawOntologyWorldLoopReceipt({ activeThread: thread, message, messageStack, receiptBlock, after: answerFold?.parentNode === messageStack ? answerFold : messageLine, run: (messageRunKey && lastAnswerOfRun.get(messageRunKey) === message.id ? runsByKey.get(messageRunKey) : null) || roomRuns.find(item => item.answerId === message.answerId && item.runId === message.runId && item.conversationId === message.conversationId) || null }); // EGDESK_ONTOLOGY_WORLD_LOOP (default off)\n";
  assert.ok(js.includes(worldReceipt + HOOK_RECEIPT));
  // What went with a message is named under it (buildSentInputs), where one button opened its record.
  const sentInputs = "              if (whatWentWith(message).length) messageStack.insertBefore(buildSentInputs(thread, message), messageLine?.parentNode === messageStack ? messageLine.nextSibling : null);\n";
  assert.ok(js.includes(sentInputs));
  const lane = js.replace(worldReceipt, '').replace(sentInputs, "              if (message.inputReferences?.length) messageStack.appendChild(el('button', {\n");
  const at = lane.indexOf(HOOK_RECEIPT), prev = lane.lastIndexOf('\n', at - 2) + 1, next = lane.indexOf('\n', at + HOOK_RECEIPT.length) + 1;
  assert.ok(baseJs.includes((lane.slice(prev, at) + lane.slice(at + HOOK_RECEIPT.length, next)).replace(/^  /gm, '')), 'the two lines around the hook are neighbours in the base');
  // the JS section: the lines right before and right after it are neighbours in the base
  const sAt = js.indexOf(JS_BEGIN), sEnd = js.indexOf(JS_END) + JS_END.length;
  const before = js.slice(js.lastIndexOf('\n', sAt - 2) + 1, sAt), after = js.slice(sEnd, js.indexOf('\n', sEnd) + 1);
  assert.ok(baseJs.includes(before + after) || /EGD-DESIGN-V9-[A-Z0-9-]+-JS-(BEGIN|END)/.test(before + after), 'the section stands between two base lines, or beside another marked section');
  // the CSS block: taken out, the text from the block before it up to REVEAL is the base's
  const cut = css.slice(0, begin) + css.slice(end + END.length).replace(/^\n\n/, '');
  const tail = src => src.slice(src.indexOf(REVEAL), src.indexOf(LOOK_END) + LOOK_END.length);
  assert.ok(cut.includes(REVEAL));
  assert.match(css.slice(end + END.length, css.indexOf(REVEAL)), /^\n\n(?:\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\/\n\n)*$/, 'between the block and REVEAL stand only whole marked blocks of later lanes');
  // Whole marked V9 blocks of later lanes may stand between the end of REVEAL and the end of the look: in round 20261215 7eee4b06 wrapped the desk
  // tail (ef61f2f7, 165ce191) as DESKTAIL and moved the recording camera block in as RECCAM, and the CSS position rule puts each new lane block right
  // before the end of the look. They are taken out by name before the comparison, as the boardrow test does for its range: a name the base look range
  // already has stays in, so every other byte from REVEAL to the end of the look must still be the base text.
  const baseNames = new Set([...tail(baseCss).matchAll(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\//g)].map(m => m[1]));
  const dropLater = text => text.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\/\n\n/g, (all, name) => baseNames.has(name) ? all : '');
  assert.equal(dropLater(tail(cut)), tail(baseCss), 'REVEAL to the end of the look is the base text');
});

test('public repo hygiene of the added files', () => {
  for (const text of [fxSource, section, block]) assert.doesNotMatch(text, /\u2014|\/Users\/|@[a-z0-9-]+\.(com|net|kr)/);
});
