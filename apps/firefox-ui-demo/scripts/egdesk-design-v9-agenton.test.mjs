// Round n design ninth pass (lane AGENTON; philosophy P16, gap V15). Holds: (1) the V9-AGENTON CSS block is one marked block inside
// the look, before REVEAL, every selector under the root class and under the mark's class, colours from tokens, no size or place of a
// card written; (2) the mark is put only from a fact (Browser: badge 'operating' and a resolved Agent; File: a busy badge), carries the
// Agent's name and nothing else, gives one ring at stop and is removed; (3) the card itself is never written (no style, class or
// attribute: no coordinate, camera or stacking change); (4) look off: no write, no timer; (5) reduced motion: no animation;
// (6) outside the marked ranges and the two hook lines the surface files equal the base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as A from '../overlay/resources/EGDeskAgentOn.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '2ccedf6e';
const LANE_COMMIT = 'ad09e70f';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js', MOD_REL = 'overlay/resources/EGDeskAgentOn.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL), mod = read(MOD_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-AGENTON-BEGIN */', END = '/* EGD-DESIGN-V9-AGENTON-END */\n\n';
const REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const JS_BEGIN = '  // EGD-DESIGN-V9-AGENTON-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-AGENTON-JS-END\n';
const HOOKS = ["    if (typeof agentOnBrowser === 'function') agentOnBrowser(cardId, badgeView, view);\n",
  "      if (typeof agentOnFile === 'function') agentOnFile(card, badge);\n"];
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const keyframes = [...bare.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => ({ name: m[1], body: m[2] }));
const rules = [...bare.replace(/@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(m => ({ selector: m[1].trim(), body: m[2].trim().replace(/\s+/g, ' ') }));
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};

// A node as the helper sees it, with a log of every write made to it.
function node(kind = 'mark') {
  const n = { kind, attrs: new Map(), children: [], writes: [], parent: null, classes: new Set() };
  n.classList = { contains: c => n.classes.has(c), add: c => { n.writes.push(`class+ ${c}`); n.classes.add(c); }, remove: c => { n.writes.push(`class- ${c}`); n.classes.delete(c); } };
  n.setAttribute = (k, v) => { n.writes.push(`attr ${k}=${v}`); n.attrs.set(k, String(v)); };
  n.getAttribute = k => (n.attrs.has(k) ? n.attrs.get(k) : null);
  n.removeAttribute = k => { n.writes.push(`unattr ${k}`); n.attrs.delete(k); };
  n.style = new Proxy({}, { set: (t, k, v) => { n.writes.push(`style ${String(k)}=${v}`); t[k] = v; return true; } });
  n.appendChild = child => { n.writes.push('append'); child.parent = n; n.children.push(child); return child; };
  n.remove = () => { if (n.parent) { n.parent.writes.push('remove'); n.parent.children = n.parent.children.filter(c => c !== n); n.parent = null; } };
  return n;
}
function world(on = true) {
  const w = { t: 0, on, timers: new Map(), next: 1, cleared: [], made: [] };
  w.fx = A.createAgentOn({ isOn: () => w.on,
    setTimer: (fn, ms) => { const id = w.next++; w.timers.set(id, { fn, at: w.t + ms, ms }); return id; }, clearTimer: id => { w.cleared.push(id); w.timers.delete(id); },
    face: (avatar, name) => ({ text: name.slice(0, 1), photo: avatar?.photo || null, toneClass: avatar?.tone ? ` egd-profile-avatar-tone-${avatar.tone}` : '' }),
    make: spec => { const m = node(); for (const c of spec.className.split(' ')) m.classes.add(c); m.spec = spec; w.made.push(m); return m; } });
  w.pass = ms => { w.t += ms; for (const [id, timer] of [...w.timers]) if (timer.at <= w.t) { w.timers.delete(id); timer.fn(); } };
  return w;
}
const working = { mode: 'operating' }, seen = { shown: true, name: '민지', avatar: null };
const cardWrites = card => card.writes.filter(wr => wr !== 'append' && wr !== 'remove');

test('v9 agenton is one marked block inside the look, before REVEAL', () => {
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-AGENTON').length - 1, 2, 'the name appears only in the two markers');
  assert.ok(end < css.indexOf(REVEAL), 'before REVEAL');
  assert.ok(css.indexOf(REVEAL) < css.indexOf(LOOK_END) && css.indexOf(LOOK_END) === css.lastIndexOf(LOOK_END));
  assert.doesNotMatch(block, /\u2014/);
});

test('every selector sits under the root class and the mark, colours are tokens, nothing sizes or moves a card', () => {
  assert.equal(rules.length, 3);
  for (const rule of rules) {
    assert.ok(rule.selector.startsWith(':root.egd-design-virtual'), rule.selector);
    assert.ok(rule.selector.endsWith(`.egd-canvas-card > .${A.AGENTON_AVATAR_CLASS}.${A.AGENTON_CLASS}`)
      || rule.selector.endsWith(`.${A.AGENTON_CLASS}[${A.AGENTON_STATE_ATTR}="done"]`), rule.selector);
    assert.doesNotMatch(rule.body, /transform|translate|scale\(/, 'no movement');
  }
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/, 'no raw colour');
  for (const m of bare.matchAll(/var\((--[\w-]+)/g)) assert.match(m[1], /^--egdv?-/);
  const base = rules[0].body;
  assert.match(base, /position: absolute;/, 'out of the flow of the head: nothing in the card is pushed');
  assert.match(base, /animation-name: egdv-agenton-breathe; animation-duration: 2400ms;.*animation-iteration-count: infinite;/);
  const done = rules[1].body;
  assert.match(done, new RegExp(`animation-name: egdv-agenton-ring; animation-duration: ${A.AGENTON_RING_MS}ms;.*animation-iteration-count: 1;`));
  assert.deepEqual(keyframes.map(k => k.name), ['egdv-agenton-breathe', 'egdv-agenton-ring']);
  for (const k of keyframes) assert.doesNotMatch(k.body, /transform|width|height|top|left/);
});

test('reduced motion: the mark stands still', () => {
  const rule = rules[2];
  assert.equal(rule.selector, `:root.egd-design-virtual[data-egd-motion="reduce"] .egd-canvas-card > .${A.AGENTON_AVATAR_CLASS}.${A.AGENTON_CLASS}`);
  assert.equal(rule.body, 'animation: none !important;');
});

test('the facts: a Browser card works only while the badge operates and an Agent is resolved; a File card only while its run is busy', () => {
  assert.deepEqual(A.browserFact(working, seen), { working: true, name: '민지', avatar: null });
  assert.equal(A.browserFact({ mode: 'recent' }, seen), null, 'a remembered Agent is not working');
  assert.equal(A.browserFact({ mode: 'user' }, seen), null);
  assert.equal(A.browserFact({ mode: 'hidden' }, seen), null);
  assert.equal(A.browserFact(working, { shown: false, name: '', avatar: null }), null, 'operating with no resolved Agent: no guess');
  assert.equal(A.browserFact(working, { shown: true, name: '  ' }), null);
  assert.equal(A.browserFact(null, null), null);
  assert.deepEqual(A.fileFact({ busy: true, name: '하늘', avatar: { tone: 2 } }), { working: true, name: '하늘', avatar: { tone: 2 } });
  assert.equal(A.fileFact({ busy: false, name: '하늘' }), null);
  assert.equal(A.fileFact(null), null);
});

test('the mark appears only from the fact, is the chat avatar with the Agent name, and the card itself is never written', () => {
  const w = world(), card = node('card');
  assert.equal(w.fx.sync(card, null), false);
  assert.equal(w.fx.sync(card, A.browserFact({ mode: 'recent' }, seen)), false);
  assert.deepEqual(card.writes, [], 'no fact: nothing written');
  assert.equal(w.fx.sync(card, A.browserFact(working, seen)), true);
  assert.equal(card.children.length, 1);
  const mark = card.children[0];
  assert.deepEqual(mark.spec, { className: 'egd-codex-message-avatar egd-agent-on', name: '민지', text: '민', photo: null }, 'the name already shown elsewhere, no other word');
  assert.equal(mark.getAttribute(A.AGENTON_STATE_ATTR), 'working');
  for (let i = 0; i < 5; i++) assert.equal(w.fx.sync(card, A.browserFact(working, seen)), true);
  assert.equal(w.made.length, 1, 'a refresh with the same Agent writes nothing');
  assert.deepEqual(card.writes, ['append']);
  assert.equal(w.timers.size, 0, 'no timer while the work goes on');
  assert.deepEqual(cardWrites(card), [], 'no style, class or attribute on the card: its place, size and stacking stay');
});

test('another Agent takes the card: the face changes, still one mark', () => {
  const w = world(), card = node('card');
  w.fx.sync(card, A.browserFact(working, seen));
  w.fx.sync(card, A.browserFact(working, { shown: true, name: '하늘', avatar: { tone: 3 } }));
  assert.equal(card.children.length, 1);
  assert.equal(card.children[0].spec.name, '하늘');
  assert.equal(card.children[0].spec.className, 'egd-codex-message-avatar egd-agent-on egd-profile-avatar-tone-3');
  assert.deepEqual(cardWrites(card), []);
});

test('the work stops: one ring for the ring time, then the mark is gone', () => {
  const w = world(), card = node('card');
  w.fx.sync(card, A.browserFact(working, seen));
  const mark = card.children[0];
  assert.equal(w.fx.sync(card, A.browserFact({ mode: 'recent' }, seen)), true);
  assert.equal(mark.getAttribute(A.AGENTON_STATE_ATTR), 'done');
  assert.deepEqual([...w.timers.values()].map(t => t.ms), [A.AGENTON_RING_MS]);
  w.fx.sync(card, null); w.fx.sync(card, null);
  assert.equal(w.timers.size, 1, 'a refresh during the ring starts no second ring');
  w.pass(A.AGENTON_RING_MS - 1);
  assert.equal(card.children.length, 1);
  w.pass(1);
  assert.equal(card.children.length, 0);
  assert.equal(w.timers.size, 0);
  assert.equal(w.fx.sync(card, null), false);
  assert.deepEqual(cardWrites(card), []);
});

test('work starts again during the ring: a working mark again, the old ring timer cleared', () => {
  const w = world(), card = node('card');
  w.fx.sync(card, A.browserFact(working, seen));
  w.fx.sync(card, null);
  w.pass(300);
  assert.equal(w.fx.sync(card, A.browserFact(working, seen)), true);
  assert.equal(card.children.length, 1);
  assert.equal(card.children[0].getAttribute(A.AGENTON_STATE_ATTR), 'working');
  assert.deepEqual(w.cleared, [1]);
  w.pass(5000);
  assert.equal(card.children.length, 1, 'the cleared ring does not take the new mark');
});

test('look off: no write and no timer; a mark put earlier is taken away at the next refresh', () => {
  const off = world(false), card = node('card');
  assert.equal(off.fx.sync(card, A.browserFact(working, seen)), false);
  assert.equal(off.fx.sync(card, A.fileFact({ busy: true, name: '하늘' })), false);
  assert.deepEqual(card.writes, []);
  assert.equal(off.made.length, 0);
  assert.equal(off.timers.size, 0);
  const w = world(), card2 = node('card');
  w.fx.sync(card2, A.browserFact(working, seen));
  w.on = false;
  assert.equal(w.fx.sync(card2, A.browserFact(working, seen)), false);
  assert.equal(card2.children.length, 0);
  assert.equal(w.timers.size, 0);
  assert.deepEqual(cardWrites(card2), []);
});

test('no timer handed in: the mark is removed at stop instead of ringing forever; no face or maker: no mark', () => {
  const made = [];
  const fx = A.createAgentOn({ isOn: () => true, face: (a, name) => ({ text: name.slice(0, 1), toneClass: '' }), make: spec => { const m = node(); m.classes.add(A.AGENTON_CLASS); made.push(m); return m; } });
  const card = node('card');
  assert.equal(fx.sync(card, A.browserFact(working, seen)), true);
  assert.equal(fx.sync(card, null), false);
  assert.equal(card.children.length, 0);
  assert.equal(A.createAgentOn({ isOn: () => true }).sync(node('card'), A.browserFact(working, seen)), false);
});

test('the module is pure: no timer, document or window of its own, no words', () => {
  const code = mod.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/.*$/gm, '$1');
  const baseCode = mod.replace(/\n*\/\/ EGDESK_AGENT_ONSITE_PRESENCE-BEGIN[\s\S]*?\/\/ EGDESK_AGENT_ONSITE_PRESENCE-END/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/.*$/gm, '$1');
  assert.doesNotMatch(code, /(^|[^.\w$])(setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame)\s*\(/m);
  assert.doesNotMatch(code, /\b(document|window|globalThis)\b/);
  assert.doesNotMatch(baseCode, /[가-힣]/);
  assert.doesNotMatch(code, /\.style\b|classList\.(add|remove|toggle)/, 'no style and no class is written by the module');
  assert.doesNotMatch(mod, /\u2014/);
});

test('the surface: one section, two one-line guarded hooks at the places that already hold the fact, the Agent name as the only name', () => {
  const b = js.indexOf(JS_BEGIN), e = js.indexOf(JS_END);
  assert.ok(b > 0 && e > b);
  assert.equal(js.split('EGD-DESIGN-V9-AGENTON-JS').length - 1, 2);
  const section = js.slice(b, e + JS_END.length);
  assert.match(section, /isOn: \(\) => typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true/);
  assert.match(section, /'aria-label': spec\.name, title: spec\.name, style: 'display: none'/);
  assert.match(section, /face: \(avatar, name\) => codexMessageAvatarFace\(avatar, name\)/);
  assert.doesNotMatch(section.replace(/^\s*\/\/.*$/gm, ''), /[가-힣]/, 'no new words');
  assert.doesNotMatch(section, /focusCard|bringToFront|zIndex|camera|\.style\.(left|top|width|height|transform)/);
  for (const hook of HOOKS) assert.equal(js.split(hook).length - 1, 1, hook.trim());
  const render = js.slice(js.indexOf('function codexCardAgentIdentityRender('), js.indexOf('function refreshFileCardAgentBadges('));
  assert.ok(render.indexOf('control.agentIdentity = view.remember;') < render.indexOf(HOOKS[0].trim()) && render.indexOf(HOOKS[0].trim()) < render.indexOf('if (chip.dataset.agentSignature === signature) return;'),
    'before the early return of an unchanged chip, so a change of the badge mode is always seen');
  const files = js.slice(js.indexOf('function refreshFileCardAgentBadges('), js.indexOf('function codexUsageRing('));
  assert.ok(files.includes(HOOKS[1]));
});

test('outside the marked ranges and the two hook lines the surface files equal the base commit', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL);
  // Round n (Main, after merging): compare the lane's own commit with its base, not the moving tree (other lanes change these files too)
  const laneCss = gitFile(LANE_COMMIT, CSS_REL), laneJs = gitFile(LANE_COMMIT, JS_REL);
  if (baseCss === null || baseJs === null || laneCss === null || laneJs === null) { t.skip('base or lane commit not reachable'); return; }
  const css = laneCss, js = laneJs, begin = css.indexOf(BEGIN), end = css.indexOf(END);
  assert.equal(css.slice(0, begin) + css.slice(end + END.length), baseCss);
  const b = js.indexOf(JS_BEGIN), e = js.indexOf(JS_END);
  let rest = js.slice(0, b) + js.slice(e + JS_END.length);
  for (const hook of HOOKS) rest = rest.replace(hook, '');
  assert.equal(rest, baseJs);
  assert.equal(gitFile(BASE_COMMIT, MOD_REL), null, 'the module is new');
});
