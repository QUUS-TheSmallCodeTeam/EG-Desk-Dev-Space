// Round n design ninth pass (lane ONTOFX; user 12-01 "the result is shown by its mark and movement"). Holds: (1) the V9-ONTOFX CSS block is
// one marked block, the last one before the end of the look, every selector under the root class and on the '기억 근거' button; (2) an
// automatic MemBrain record marks that button once, a record taken back dims it once, a redraw continues the same mark; (3) a room with
// no such button: no write; (4) EGDESK_MEMBRAIN_AUTO off: the controller never tells; look off: no lookup, no write, and outside the
// marked ranges the lane's commit equals the base commit; (5) the module owns no timer and no words; reduced motion: an edge that stands still.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as F from '../overlay/resources/EGDeskMemoryFx.sys.mjs';
import * as M from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '2c078b4f', LANE_COMMIT = '58e39cb0';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const FX_REL = 'overlay/resources/EGDeskMemoryFx.sys.mjs', CTRL_REL = 'overlay/resources/EGDeskMembrainOntology.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-ONTOFX-BEGIN */', END = '/* EGD-DESIGN-V9-ONTOFX-END */';
const JS_BEGIN = '  // EGD-DESIGN-V9-ONTOFX-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-ONTOFX-JS-END\n';
const PAINT_CALL = "          if (typeof memoryFxPaint === 'function') memoryFxPaint(conversation, activeThread.conversationId); // V9-ONTOFX: the '기억 근거' button is marked once after an automatic record or its taking back (look on only)\n";
const WIRE_BASE = "card._ontologyReload?.(); } });";
const WIRE_LANE = "card._ontologyReload?.(); },\n        changed: (kind, facts) => { if (typeof memoryFxApplied === 'function') memoryFxApplied(kind, facts); } }); // V9-ONTOFX: look on only";
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const V9 = /\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g;
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};

// A button as the helper sees it: a class list, a style and a log of every write.
function button() {
  const b = { classes: new Set(), styles: new Map(), writes: [] };
  b.classList = { add: c => { b.writes.push(`add ${c}`); b.classes.add(c); }, remove: c => { if (b.classes.has(c)) b.writes.push(`remove ${c}`); b.classes.delete(c); }, contains: c => b.classes.has(c) };
  b.style = { setProperty: (k, v) => { b.writes.push(`style ${k} ${v}`); b.styles.set(k, v); }, removeProperty: k => { if (b.styles.has(k)) b.writes.push(`unstyle ${k}`); b.styles.delete(k); } };
  return b;
}
// The window's clock and timers, by hand.
function clock() {
  const c = { t: 1000, timers: new Map(), next: 1, set: 0, cleared: 0 };
  c.setTimer = (fn, ms) => { c.set++; const id = c.next++; c.timers.set(id, { fn, at: c.t + ms }); return id; };
  c.clearTimer = id => { c.cleared++; c.timers.delete(id); };
  c.go = ms => { c.t += ms; for (const [id, timer] of [...c.timers]) if (timer.at <= c.t) { c.timers.delete(id); timer.fn(); } };
  return c;
}
const make = (look = { on: true }) => { const c = clock(); return { c, look, fx: F.createMemoryFx({ isOn: () => look.on, setTimer: c.setTimer, clearTimer: c.clearTimer, now: () => c.t }) }; };
const ID = F.memoryFxId('conv-1');

test('v9 ontofx is one marked block, the last v9 block right before the end of the look', () => {
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-ONTOFX').length - 1, 2, 'the name appears only in the two markers');
  assert.equal(css.slice(end + END.length, css.indexOf(LOOK_END)).replace(V9, '').trim(), '', 'nothing but later v9 blocks follows it inside the look');
  assert.equal(css.indexOf(LOOK_END), css.lastIndexOf(LOOK_END));
  const before = css.slice(css.indexOf(LOOK_BEGIN), begin).trimEnd();
  assert.match(before.slice(-60), /\/\* EGD-DESIGN-V9-[A-Z0-9-]+-END \*\/$/, 'it follows a v9 block');
  assert.ok(readCssRules(block).length >= 1);
});

test('every rule is under the root class and on the 기억 근거 button; paint only; the times are the module\'s', () => {
  const noFrames = bare.replace(/@keyframes [^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  const selectors = [...noFrames.matchAll(/([^{}]+)\{[^{}]*\}/g)].map(m => m[1].replace(/@media[^{]*\{/, '').trim()).filter(Boolean);
  assert.equal(selectors.length, 3);
  for (const selector of selectors) {
    assert.ok(selector.startsWith(':root.egd-design-virtual'), selector);
    assert.ok(selector.includes('button[data-eg-memory="open"]'), selector);
    assert.match(selector, /\.egd-memfx-(gain|fade)/);
  }
  assert.doesNotMatch(bare, /display|visibility|pointer-events|width|height|flex|margin|padding|position|transform|transition|font|outline|@media|:focus|--egdv-|egd-talkfx/);
  assert.match(bare, new RegExp(`\\.${F.MEMFX_GAIN_CLASS} \\{[^}]*animation-name: egdv-memfx-gain;\\s*animation-duration: ${F.MEMFX_GAIN_MS}ms;[^}]*animation-iteration-count: 1;`));
  assert.match(bare, new RegExp(`\\.${F.MEMFX_FADE_CLASS} \\{[^}]*animation-name: egdv-memfx-fade;\\s*animation-duration: ${F.MEMFX_FADE_MS}ms;[^}]*animation-iteration-count: 1;`));
  assert.match(bare, /@keyframes egdv-memfx-gain \{\s*0%, 45% \{ box-shadow: 0 0 0 2px var\(--egd-primary\); \}\s*100% \{ box-shadow: 0 0 0 2px transparent; \}\s*\}/, 'the ring of a thing changed by talking: accent, held, then gone');
  assert.match(bare, /@keyframes egdv-memfx-fade \{\s*0% \{ opacity: 1; box-shadow: 0 0 0 2px transparent; \}\s*35% \{ opacity: 0\.25; box-shadow: 0 0 0 2px transparent; \}\s*100% \{ opacity: 1; box-shadow: 0 0 0 2px transparent; \}\s*\}/, 'dims and comes back: the button stays');
  assert.match(css, /--egd-primary:/); assert.match(css, /--egd-on-surface-variant:/);
  assert.equal(F.MEMFX_GAIN_MS, 1300); assert.equal(F.MEMFX_GAIN_CLASS, 'egd-memfx-gain'); assert.equal(F.MEMFX_FADE_CLASS, 'egd-memfx-fade');
});

test('reduced motion (Desk setting and system setting): nothing moves, a ring stands still for both kinds', () => {
  // Desk setting: this block's own rule. System setting: the look's one reduced-motion rule stops every animation of an egd- class.
  assert.ok(bare.includes(':root.egd-design-virtual[data-egd-motion="reduce"] button[data-eg-memory="open"]:is(.egd-memfx-gain, .egd-memfx-fade) { animation: none !important; }'));
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\n  :root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important; animation: none !important; \}\n\}/);
  // The ring is in the rule itself, so it stays when the animation is off; while the dimming runs its keyframes keep the ring unseen.
  assert.match(bare, /\.egd-memfx-gain \{\s*box-shadow: 0 0 0 2px var\(--egd-primary\);/);
  assert.match(bare, /\.egd-memfx-fade \{\s*box-shadow: 0 0 0 2px var\(--egd-on-surface-variant\);/);
  assert.equal(bare.split('box-shadow: 0 0 0 2px transparent;').length - 1, 4);
});

test('a record: the button is marked once; a redraw continues the same mark; after its time nothing is written', () => {
  const { c, fx } = make();
  assert.equal(fx.waiting(ID), false);
  assert.equal(fx.mark(ID, 'recorded'), true); assert.equal(fx.waiting(ID), true);
  const a = button();
  assert.equal(fx.paint(a, ID), true);
  assert.deepEqual(a.writes, ['add egd-memfx-gain']); assert.equal(c.set, 1);
  c.go(400);
  const b = button(); // the chat was drawn again: a new button
  assert.equal(fx.paint(b, ID), true);
  assert.deepEqual(b.writes, ['add egd-memfx-gain', 'style animation-delay -400ms']);
  c.go(899); assert.ok(b.classes.has('egd-memfx-gain'));
  c.go(1);
  assert.equal(b.classes.size, 0); assert.equal(b.styles.size, 0); assert.equal(a.classes.size, 0, 'both timers took their mark off');
  assert.equal(fx.waiting(ID), false);
  const d = button(); assert.equal(fx.paint(d, ID), false); assert.deepEqual(d.writes, [], 'once');
  assert.equal(c.timers.size, 0);
});

test('a record taken back: the same button dims once; it replaces a running record mark', () => {
  const { c, fx } = make();
  fx.mark(ID, 'reverted');
  const a = button();
  assert.equal(fx.paint(a, ID), true); assert.deepEqual(a.writes, ['add egd-memfx-fade']);
  c.go(F.MEMFX_FADE_MS); assert.equal(a.classes.size, 0);
  assert.equal(fx.paint(button(), ID), false);
  // recorded, then taken back while the edge still runs, on the same element
  fx.mark(ID, 'recorded'); const b = button(); fx.paint(b, ID); c.go(300);
  fx.mark(ID, 'reverted'); assert.equal(fx.paint(b, ID), true);
  assert.deepEqual([...b.classes], ['egd-memfx-fade']); assert.equal(c.cleared, 1, 'the earlier timer of that element is cleared');
  c.go(F.MEMFX_FADE_MS); assert.equal(b.classes.size, 0); assert.equal(c.timers.size, 0);
  assert.equal(fx.mark(ID, 'other'), false); assert.equal(fx.mark('', 'recorded'), false); assert.equal(fx.mark(ID, 'constructor'), false);
});

test('a room without the button: the mark waits, writes nothing and is dropped; another conversation is never marked', () => {
  const { c, fx } = make();
  fx.mark(ID, 'recorded');
  assert.equal(fx.paint(null, ID), false); assert.equal(fx.paint({}, ID), false);
  const other = button(); assert.equal(fx.paint(other, F.memoryFxId('conv-2')), false); assert.deepEqual(other.writes, []);
  assert.equal(c.set, 0);
  c.go(F.MEMFX_WAIT_MS + 1);
  assert.equal(fx.waiting(ID), false);
  const late = button(); assert.equal(fx.paint(late, ID), false); assert.deepEqual(late.writes, [], 'a button that shows up later is not marked for an old record');
  assert.equal(F.memoryFxId(''), ''); assert.equal(F.memoryFxId(null), ''); assert.equal(F.memoryFxId(3), '');
  // no timer handed in: the mark could never be taken off, so it is never put on
  const bare2 = F.createMemoryFx({ isOn: () => true }); bare2.mark(ID, 'recorded'); const e = button(); assert.equal(bare2.paint(e, ID), false); assert.deepEqual(e.writes, []);
});

test('look off: no mark is kept, no write; turning the look on later does not mark an old record', () => {
  const { c, fx, look } = make({ on: false });
  assert.equal(fx.mark(ID, 'recorded'), false); assert.equal(fx.waiting(ID), false);
  const a = button(); assert.equal(fx.paint(a, ID), false); assert.deepEqual(a.writes, []); assert.equal(c.set, 0);
  look.on = true; assert.equal(fx.waiting(ID), false); assert.equal(fx.paint(a, ID), false); assert.deepEqual(a.writes, []);
  // marked with the look on, look goes off before the draw
  fx.mark(ID, 'recorded'); look.on = false; assert.equal(fx.waiting(ID), false); assert.equal(fx.paint(a, ID), false); assert.deepEqual(a.writes, []);
  for (const isOn of [undefined, () => 'true', () => 1, () => { throw new Error('x'); }]) { const off = F.createMemoryFx({ isOn, setTimer: c.setTimer }); assert.equal(off.mark(ID, 'recorded'), false); assert.equal(off.paint(button(), ID), false); }
});

// The MemBrain controller against a bridge that answers by hand.
function bridge(answers) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = String(url); calls.push(`${init.method || 'GET'} ${u.replace(/^.*\/ontology\//, '')}`);
    if (!u.includes('/ontology/transitions/')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) };
    const route = u.replace(/^.*\/ontology\/transitions\//, '').split(/[/?]/)[0];
    const answer = answers[route];
    if (answer === 404) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => (typeof answer === 'function' ? answer() : answer) };
  };
  return { fetch, calls };
}
const REQUEST = { message: 'm', turn: { conversationId: 'conv-1', runId: 'r1', answerId: 'a1' } };

test('controller: an automatic record tells once before its redraw; a record taken back tells once; AUTO off never tells', async () => {
  const log = [];
  const options = b => ({ fetch: b.fetch, sleep: async () => {}, invalidate: () => log.push('draw'), changed: (kind, facts) => log.push(`${kind} ${facts.key} ${facts.conversationId}`) });
  // AUTO on: the bridge writes on its own
  const auto = bridge({ propose: { status: 'auto', auto: true, jobId: 'j1', receiptText: 'R' }, jobs: { status: 'done', receiptText: 'R2' }, receipts: { receipts: [] } });
  const c1 = M.createMembrainController(options(auto));
  await c1.ensure('conv-1/r1', REQUEST);
  assert.equal(c1.entry('conv-1/r1').status, 'receipt');
  assert.deepEqual(log.filter(line => line !== 'draw'), ['recorded conv-1/r1 conv-1']);
  assert.ok(log.indexOf('recorded conv-1/r1 conv-1') < log.lastIndexOf('draw'), 'told before the redraw that shows the receipt');
  assert.equal(log[log.indexOf('recorded conv-1/r1 conv-1') + 1], 'draw');
  await c1.ensure('conv-1/r1', REQUEST); assert.equal(log.filter(line => line.startsWith('recorded')).length, 1, 'once per run');
  // AUTO on: the person's words took the record back
  log.length = 0;
  const c2 = M.createMembrainController(options(bridge({ propose: { status: 'reverted', changeId: 'c', receiptText: 'T' }, receipts: { receipts: [] } })));
  await c2.ensure('conv-1/r2', REQUEST);
  assert.deepEqual(log.slice(0, 2), ['reverted conv-1/r2 conv-1', 'draw']); assert.equal(log.filter(line => line.startsWith('reverted')).length, 1);
  // a failed automatic job: silent
  log.length = 0;
  const c3 = M.createMembrainController(options(bridge({ propose: { status: 'auto', auto: true, jobId: 'j', receiptText: 'R' }, jobs: { status: 'failed' } })));
  await c3.ensure('k', REQUEST); assert.deepEqual(log.filter(line => line !== 'draw'), []);
  // AUTO off: the bridge proposes or says nothing, the receipts route does not exist; confirm and undo by button are not this lane's
  log.length = 0;
  const off = bridge({ propose: { status: 'proposal', proposalId: 'p', confirmText: 'C' }, confirm: { status: 'running', jobId: 'j' }, jobs: { status: 'done', changeId: 'ch' }, revert: { status: 'reverted' }, receipts: 404 });
  const c4 = M.createMembrainController(options(off));
  await c4.ensure('k', REQUEST); await c4.confirm('k', REQUEST.turn); await c4.undo('k'); c4.receiptFor('conv-1', 'a1');
  const c5 = M.createMembrainController(options(bridge({ propose: { status: 'none' }, receipts: 404 })));
  await c5.ensure('k', REQUEST);
  assert.deepEqual(log.filter(line => line !== 'draw'), []);
  // a failing listener changes nothing; no listener is the base behaviour
  const c6 = M.createMembrainController({ fetch: auto.fetch, sleep: async () => {}, changed: () => { throw new Error('x'); } });
  await c6.ensure('k', REQUEST); assert.equal(c6.entry('k').status, 'receipt');
  const c7 = M.createMembrainController({ fetch: auto.fetch, sleep: async () => {} });
  await c7.ensure('k', REQUEST); assert.deepEqual(c7.entry('k'), c6.entry('k'));
});

// The surface's own block, run as written, against a window made by hand.
function surface({ on = true, withButton = true } = {}) {
  const from = js.indexOf(JS_BEGIN), to = js.indexOf(JS_END);
  const c = clock(), look = { on }, lookups = [], found = button();
  const env = {
    TAG: 'test', console: { warn() {} }, ChromeUtils: { importESModule: () => ({ ...F, createMemoryFx: options => F.createMemoryFx({ ...options, now: () => c.t }) }) },
    designVirtualWatch: { isOn: () => look.on }, window: { setTimeout: c.setTimer, clearTimeout: c.clearTimer },
  };
  const api = new Function(...Object.keys(env), `${js.slice(from, to)}\n  return { memoryFxApplied, memoryFxPaint };`)(...Object.values(env));
  const conversation = { querySelector: selector => { lookups.push(selector); return withButton ? found : null; } };
  return { ...api, c, look, lookups, found, conversation };
}

test('surface: record -> the button of that conversation is marked once; taken back -> dimmed once; no button -> nothing', () => {
  const s = surface();
  assert.equal(s.memoryFxPaint(s.conversation, 'conv-1'), false); assert.deepEqual(s.lookups, [], 'nothing marked: the page is not even searched');
  assert.equal(s.memoryFxApplied('recorded', { key: 'conv-1/r1', conversationId: 'conv-1' }), true);
  assert.equal(s.memoryFxPaint(s.conversation, 'conv-2'), false); assert.deepEqual(s.lookups, [], 'another room is open');
  assert.equal(s.memoryFxPaint(s.conversation, 'conv-1'), true);
  assert.deepEqual(s.lookups, ['.egd-codex-conversation-hud-head [data-eg-memory="open"]']);
  assert.deepEqual(s.found.writes, ['add egd-memfx-gain']);
  s.c.go(F.MEMFX_GAIN_MS); assert.equal(s.found.classes.size, 0);
  assert.equal(s.memoryFxPaint(s.conversation, 'conv-1'), false); assert.equal(s.found.writes.filter(w => w.startsWith('add')).length, 1, 'once');
  assert.equal(s.memoryFxApplied('reverted', { conversationId: 'conv-1' }), true);
  assert.equal(s.memoryFxPaint(s.conversation, 'conv-1'), true); assert.deepEqual([...s.found.classes], ['egd-memfx-fade']);
  s.c.go(F.MEMFX_FADE_MS); assert.equal(s.found.classes.size, 0); assert.equal(s.c.timers.size, 0);
  // a room whose head shows no '기억 근거' (a Board Thread, an unbound or one-off conversation)
  const none = surface({ withButton: false });
  none.memoryFxApplied('recorded', { conversationId: 'conv-1' });
  assert.equal(none.memoryFxPaint(none.conversation, 'conv-1'), false); assert.equal(none.c.set, 0); assert.deepEqual(none.found.writes, []);
  none.c.go(F.MEMFX_WAIT_MS + 1); assert.equal(none.memoryFxPaint(none.conversation, 'conv-1'), false); assert.equal(none.lookups.length, 1, 'dropped: not searched again');
  assert.equal(none.memoryFxApplied('recorded', {}), false); assert.equal(none.memoryFxPaint(null, 'conv-1'), false); assert.equal(none.memoryFxPaint(none.conversation, undefined), false);
});

test('surface with the look off: no lookup, no write, no timer', () => {
  const s = surface({ on: false });
  assert.equal(s.memoryFxApplied('recorded', { conversationId: 'conv-1' }), false);
  assert.equal(s.memoryFxApplied('reverted', { conversationId: 'conv-1' }), false);
  assert.equal(s.memoryFxPaint(s.conversation, 'conv-1'), false);
  assert.deepEqual(s.lookups, []); assert.deepEqual(s.found.writes, []); assert.equal(s.c.set, 0);
});

test('surface wiring: isOn() decides; the calls are guarded for harnesses that cut the surface; the button markup is untouched', () => {
  const from = js.indexOf(JS_BEGIN), to = js.indexOf(JS_END);
  assert.ok(from > 0 && to > from); const part = js.slice(from, to);
  assert.match(part, /isOn: \(\) => typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true,/);
  assert.match(part, /setTimer: \(fn, ms\) => window\.setTimeout\(fn, ms\), clearTimer: id => window\.clearTimeout\(id\),/);
  assert.doesNotMatch(part, /setAttribute|removeAttribute|classList|\.title =|textContent|hidden|\.style|appendChild|createElement/);
  assert.ok(js.indexOf('let designVirtualWatch = null;') < from, 'the watch is declared before the helper reads it');
  assert.equal(js.split('memoryFxPaint(').length - 1, 2, 'one definition and one call');
  assert.equal(js.split('memoryFxApplied(').length - 1, 2, 'one definition and one call');
  assert.equal(js.split(PAINT_CALL).length - 1, 1);
  // the paint call follows the statement that draws the head (so the button it looks for is the one just drawn) and is inside the DM/HUD branch
  const headAt = js.indexOf("el('div', { class: 'egd-codex-conversation-hud-head', data: { kind: activeThread.type } },"), callAt = js.indexOf(PAINT_CALL);
  assert.ok(headAt > 0 && callAt > headAt && callAt < js.indexOf('// CHAT-10: who is in this Board Thread', headAt));
  assert.ok(js.includes(`            }, deskIcon('menu')),\n          ));\n${PAINT_CALL}          if (threadMenuOpen) {`));
  assert.match(js, /data: \{ egMemory: 'open' \}, onclick: ev => \{ if \(ev\.currentTarget\.isConnected\) codexBridge\.openMemoryEvidence\(activeThread\.id, body\); \} \}, '기억 근거'\) : null\),/);
  assert.equal(js.split(WIRE_LANE).length - 1, 1);
});

test('the module owns no timer, no page, no words; the names do not meet the TALKFX lane\'s', () => {
  const mod = read(FX_REL).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(mod, /[가-힣]|\bsetTimeout|\bclearTimeout|\bsetInterval|\bfetch\b|document\.|window\.|querySelector|textContent|setAttribute|dataset/);
  assert.doesNotMatch(mod, /talkfx|TALKFX|TalkFx/);
  assert.doesNotMatch(css.slice(begin, end), /egd-talkfx|egdv-talkfx/);
  const ctrl = read(CTRL_REL);
  assert.deepEqual([...ctrl.matchAll(/\btell\('(\w+)'/g)].map(m => m[1]), ['reverted', 'recorded', 'reverted'], 'recorded once; reverted from the proposal and from the line under the answer');
  assert.equal(ctrl.split('tell(').length - 1, 3, 'and nothing else is told');
});

test('with the look off nothing applies: outside the marked ranges the lane commit equals the base commit', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL), baseCtrl = gitFile(BASE_COMMIT, CTRL_REL);
  const laneCss = gitFile(LANE_COMMIT, CSS_REL), laneJs = gitFile(LANE_COMMIT, JS_REL), laneCtrl = gitFile(LANE_COMMIT, CTRL_REL);
  if (!baseCss || !baseJs || !baseCtrl || !laneCss || !laneJs || !laneCtrl) return t.skip('base or lane commit not in this checkout');
  for (const word of ['ONTOFX', 'memfx', 'memoryFx', 'MemoryFx']) { assert.equal(baseCss.includes(word), false, word); assert.equal(baseJs.includes(word), false, word); }
  assert.equal(gitFile(BASE_COMMIT, FX_REL), null, 'the module is new');
  // CSS: taking the marked block out gives the base back, and the block sits inside the look range.
  const cssFrom = laneCss.indexOf(BEGIN), cssTo = laneCss.indexOf(END) + END.length + 2;
  assert.ok(cssFrom > laneCss.indexOf(LOOK_BEGIN) && cssTo === laneCss.indexOf(LOOK_END), 'right before the end of the look');
  assert.ok(laneCss.slice(0, cssFrom) + laneCss.slice(cssTo) === baseCss, 'stylesheet outside the marked block equals the base');
  // JS: taking the marked block, the one paint call and the one listener out gives the base back.
  const jsFrom = laneJs.indexOf(JS_BEGIN), jsTo = laneJs.indexOf(JS_END) + JS_END.length;
  assert.ok(jsFrom > 0 && jsTo > jsFrom); assert.equal(laneJs.split(PAINT_CALL).length - 1, 1); assert.equal(laneJs.split(WIRE_LANE).length - 1, 1);
  const whole = (laneJs.slice(0, jsFrom) + laneJs.slice(jsTo)).replace(PAINT_CALL, '').replace(WIRE_LANE, WIRE_BASE);
  assert.equal(whole.length, baseJs.length); assert.ok(whole === baseJs, 'script outside the lane lines equals the base');
  // Controller: the listener is an option that is absent by default; without it the three added lines do nothing.
  const NOTE = laneCtrl.slice(laneCtrl.indexOf('// changed(kind, { key, conversationId }) (lane ONTOFX)'), laneCtrl.indexOf('export function createMembrainController('));
  const TELL = "\n  const tell = (kind, key, conversationId) => { if (typeof changed !== 'function') return; try { changed(kind, { key, conversationId: conversationId || null }); } catch { /* drawing only */ } };";
  const back = laneCtrl.replace(NOTE, '').replace(', now = Date.now, changed = null } = {}) {', ', now = Date.now } = {}) {').replace(TELL, '')
    .replace("\n        if (next.status === 'receipt') tell('reverted', key, request?.turn?.conversationId);", '').replace("{ tell('recorded', key, conversationId); set(key, { status: 'receipt',", "{ set(key, { status: 'receipt',");
  assert.equal(back.length, baseCtrl.length); assert.ok(back === baseCtrl, 'controller outside the lane lines equals the base');
});
