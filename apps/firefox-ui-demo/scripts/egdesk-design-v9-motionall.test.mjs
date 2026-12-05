// Round n design ninth pass (lane MOTIONALL; philosophy P13, gap V4). With reduced motion (the Desk setting data-egd-motion="reduce" and
// the system setting) the mark that says "this changed" must stay as a still tint, ring or edge; only the movement goes. Holds:
// (1) every rule of the audited ninth pass blocks that starts an animation is classified here: a change mark (with the rule that keeps
//     its still state under both reduced settings) or movement only (a flight, an entrance, an old name leaving). A new animated rule
//     that is not classified fails this file;
// (2) the still state of every change mark is a visible paint (not display none, not opacity 0, not a transparent colour), it is not
//     limited to motion-allowed, and nothing in the look takes it away under reduced motion;
// (3) the V9-MOTIONALL block is one marked block inside the look, before REVEAL, every selector under the root class, tokens only,
//     paint only; (4) the helpers keep their mark on for the time the stylesheet animates; (5) static off-identity against the base.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as TalkFx from '../overlay/resources/EGDeskTalkFx.sys.mjs';
import * as MemoryFx from '../overlay/resources/EGDeskMemoryFx.sys.mjs';
import * as FlyFx from '../overlay/resources/EGDeskFlyFx.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '37c9b657';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const mark = name => [`/* EGD-DESIGN-V9-${name}-BEGIN`, `/* EGD-DESIGN-V9-${name}-END */`];
const blockOf = (text, name) => { const [b, e] = mark(name); const from = text.indexOf(b), to = text.indexOf(e); return from < 0 || to < 0 ? null : text.slice(from, to + e.length); };
const REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const BEGIN = '/* EGD-DESIGN-V9-MOTIONALL-BEGIN */', END = '/* EGD-DESIGN-V9-MOTIONALL-END */';
const AUDITED = ['ONTOLINK', 'TALKFX', 'FXSTRONG', 'SHOWNOTTELL', 'ONTOFX', 'GLIDE', 'FOCUSALL', 'AGENTON', 'LOADSHAPE', 'FLY', 'REVEAL'];
const ROOT = ':root.egd-design-virtual';
const gitFile = rel => {
  try { return execGitSyncCached(['show', `${BASE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};

// A small reader of the look's own CSS: rules with their media, keyframes skipped, selector lists split at top level.
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '');
function closeOf(text, open) { let depth = 0; for (let i = open; i < text.length; i++) { if (text[i] === '{') depth++; else if (text[i] === '}' && --depth === 0) return i; } return -1; }
function splitTop(text) {
  const out = []; let depth = 0, from = 0;
  for (let i = 0; i < text.length; i++) { const c = text[i]; if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--; else if (c === ',' && depth === 0) { out.push(text.slice(from, i)); from = i + 1; } }
  out.push(text.slice(from));
  return out.map(part => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
function rulesOf(text, name = '') {
  const rules = [];
  const walk = (part, media) => {
    let cursor = 0;
    while (cursor < part.length) {
      const open = part.indexOf('{', cursor); if (open < 0) break;
      const prelude = part.slice(cursor, open).trim(), close = closeOf(part, open);
      assert.ok(close > open, 'braces match');
      const body = part.slice(open + 1, close);
      if (/^@media\b/.test(prelude)) walk(body, [...media, prelude.slice(6).trim()]);
      else if (!prelude.startsWith('@')) {
        const decl = {};
        for (const line of body.split(';')) { const at = line.indexOf(':'); if (at > 0) decl[line.slice(0, at).trim()] = line.slice(at + 1).trim(); }
        rules.push({ block: name, selectors: splitTop(prelude), media, decl });
      }
      cursor = close + 1;
    }
  };
  walk(strip(text), []);
  return rules;
}
// Round o lane CONFLICTVIS: its animated rules are classified here too (its block is not base text, so it is not in AUDITED)
const blocks = Object.fromEntries([...AUDITED, 'MOTIONALL', 'CONFLICTVIS', 'LONGTASK'].map(name => [name, blockOf(css, name)]));
const all = Object.entries(blocks).flatMap(([name, text]) => rulesOf(text || '', name));
const motionOnly = rule => rule.media.some(m => m === '(prefers-reduced-motion: no-preference)') || rule.selectors.every(s => s.includes(':not([data-egd-motion="reduce"])'));
const SYSTEM_REDUCED = 'not (prefers-reduced-motion: no-preference)';

// Whether a declared value paints something a person can see.
function visible(property, value) {
  const v = String(value || '').replace(/\s*!important$/, '');
  if (!v || /^(none|transparent|0|0px|hidden)$/.test(v)) return false;
  if (property === 'opacity') return Number(v) > 0;
  if (['box-shadow', 'outline', 'background-color', 'stroke', 'background-image'].includes(property)) return /var\(--egdv?-[a-z0-9-]+\)/.test(v) && !/var\(--egdv-fx-none\)/.test(v);
  return false;
}

// Every animated rule of the audited blocks. still: [block, selector, property] is the rule that paints the result while the class is on.
const PULSE = `${ROOT} .egd-talkfx-pulse`, NAME = `${ROOT} :is(.egd-desk-window-board, .egd-desk-window-board-menu).egd-talkfx-name`;
const ROW = `${ROOT} :is(.egd-ontology-window-log-row.egd-ontology-record-mark, .egd-codex-message-stack.egd-codex-answer-from-record)`;
const BOX = `${ROOT} .egd-ontology-v2-box.egd-ontology-record-mark > .egd-ontology-v2-box-path`;
const AGENT = `${ROOT} .egd-canvas-card > .egd-codex-message-avatar.egd-agent-on`;
const DOTS = ['.egd-ontology-stage > .egd-ontology-loading::before', '.egd-chat-card .egd-plan-step-instructions[data-state="loading"] > p::before',
  '.egd-chat-card [data-testid="chat-command-result"][data-state="loading"] > .egd-codex-activity-note::before',
  '.egd-chat-card .egdesk-chat-change-review[data-state="loading"] .egdesk-chat-change-content > .egdesk-chat-change-note::before',
  '#egd-memory-evidence [data-eg-memory="status"][data-egd-load="loading"]::before'].map(s => `${ROOT} ${s}`);
const CV_PAIR = `${ROOT} .egd-ontology-fact-pair.egd-ontology-conflict-change`, CV_ROW = `${ROOT} .egd-ontology-window-log-fact.egd-ontology-fact-superseded.egd-ontology-conflict-change`;
const LT = `${ROOT} .egd-codex-message-stack[data-egd-judging="wait"]::after`; // round p (LONGTASK): the dots under an answer while a talk judgment is in flight
const MARKS = new Map([
  [LT, { still: ['LONGTASK', LT, 'background-image'] }],
  [CV_PAIR, { still: ['CONFLICTVIS', CV_PAIR, 'outline'] }],
  [CV_ROW, { still: ['CONFLICTVIS', CV_ROW, 'outline'] }],
  [BOX, { still: ['ONTOLINK', BOX, 'stroke'] }],
  [ROW, { still: ['ONTOLINK', ROW, 'box-shadow'] }],
  [PULSE, { still: ['FXSTRONG', PULSE, 'box-shadow'] }],
  [`${ROOT} .egd-desk-window.egd-talkfx-pulse:not(.egd-entity-active, .egd-card-fullscreen)`, { still: ['FXSTRONG', `${ROOT} .egd-desk-window.egd-talkfx-pulse:not(.egd-entity-active, .egd-card-fullscreen)`, 'box-shadow'] }],
  [`${ROOT} .egd-desk-window.egd-talkfx-pulse.egd-entity-active:not(.egd-card-fullscreen)`, { still: ['FXSTRONG', `${ROOT} .egd-desk-window.egd-talkfx-pulse.egd-entity-active:not(.egd-card-fullscreen)`, 'outline'] }],
  [NAME, { still: ['FXSTRONG', NAME, 'background-color'] }],
  [`${ROOT} .egd-desk-window-board.egd-talkfx-name`, { still: ['FXSTRONG', NAME, 'background-color'] }],
  [`${ROOT} .egd-talkfx-in`, { still: ['MOTIONALL', `${ROOT}[data-egd-motion="reduce"] .egd-talkfx-in`, 'background-color'], system: ['MOTIONALL', `${ROOT} .egd-talkfx-in`, 'background-color'] }],
  [`${ROOT} button[data-eg-memory="open"].egd-memfx-gain`, { still: ['ONTOFX', `${ROOT} button[data-eg-memory="open"].egd-memfx-gain`, 'box-shadow'] }],
  [`${ROOT} button[data-eg-memory="open"].egd-memfx-fade`, { still: ['ONTOFX', `${ROOT} button[data-eg-memory="open"].egd-memfx-fade`, 'box-shadow'] }],
  [AGENT, { still: ['AGENTON', AGENT, 'box-shadow'] }],
  [`${AGENT}[data-egd-agent-on="done"]`, { still: ['AGENTON', AGENT, 'box-shadow'] }],
  [`${ROOT} .egd-flyfx-arrive`, { still: ['FLY', `${ROOT} .egd-flyfx-arrive`, 'outline'] }],
  ...DOTS.map(s => [s, { still: ['LOADSHAPE', s, 'background-image'] }]),
]);
// Movement itself, not a result: with reduced motion it is simply not there, and the mark beside it carries the result.
const MOVEMENT = new Map([
  [`${ROOT} .egd-desk-window-board.egd-talkfx-name[data-egd-fx-was]::before`, 'the old Board name leaving; the new name on its ground is the result'],
  [`${ROOT} .egd-flyfx-token`, 'the flight; the edge at the far end is the result'],
]);

test('every animated rule of the audited blocks is a classified change mark or movement only', () => {
  for (const name of AUDITED) assert.ok(blocks[name], `block ${name} is in the stylesheet`);
  const animated = new Set();
  for (const rule of all) {
    const name = rule.decl['animation-name'], short = rule.decl.animation;
    if ((name && name !== 'none') || (short && !/^none\b/.test(short))) for (const selector of rule.selectors) animated.add(selector);
  }
  assert.ok(animated.size >= 15, `found ${animated.size}`);
  for (const selector of animated) assert.ok(MARKS.has(selector) || MOVEMENT.has(selector), `not classified: ${selector}`);
  for (const selector of [...MARKS.keys(), ...MOVEMENT.keys()]) assert.ok(animated.has(selector), `no longer animated: ${selector}`);
  // a transition is not a mark of its own in these blocks except the glide of a moved card (reported: its helper sets no class under reduced motion)
  assert.match(js, /if \(prefersReducedMotion\(\)\) return false;\n\s+const moving = /, 'GLIDE still skips its class under reduced motion (see the lane report)');
});

test('each change mark keeps a visible still state under both reduced settings', () => {
  const find = ([block, selector]) => all.filter(rule => rule.block === block && rule.selectors.includes(selector));
  for (const [selector, { still, system }] of MARKS) {
    const [, stillSelector, property] = still;
    const rule = find(still).find(r => visible(property, r.decl[property]) && !motionOnly(r));
    assert.ok(rule, `${selector}: a rule that is not limited to motion-allowed paints ${property}`);
    assert.notEqual(rule.decl.display, 'none'); assert.notEqual(rule.decl.opacity, '0');
    const deskOnly = stillSelector.startsWith(`${ROOT}[data-egd-motion="reduce"]`);
    if (deskOnly) {
      // a still state written for the Desk setting has its twin for the system setting, with the same paint
      const twin = find(system).find(r => r.media.length === 1 && r.media[0] === SYSTEM_REDUCED);
      assert.ok(twin, `${selector}: the system setting has the same still state`);
      assert.equal(twin.decl[property], rule.decl[property]);
    } else assert.equal(rule.media.length, 0, `${selector}: the still state is unconditional`);
  }
  // nothing in these blocks takes a mark's still paint away under reduced motion: the reduced rules only stop movement
  const reducedRules = all.filter(rule => rule.block !== 'MOTIONALL' && rule.selectors.some(s => s.startsWith(`${ROOT}[data-egd-motion="reduce"]`)));
  assert.ok(reducedRules.length >= 8);
  for (const rule of reducedRules) {
    for (const [property, value] of Object.entries(rule.decl)) {
      if (['animation', 'animation-name', 'transition'].includes(property)) { assert.match(value, /^none( !important)?$/); continue; }
      if (rule.block === 'REVEAL') { assert.match(property, /^(transition-delay|transition-duration|--egdv-reveal-[a-z-]+)$/, `${rule.block}: ${property}`); continue; }
      const movementOnly = rule.selectors.every(s => MOVEMENT.has(s.replace('[data-egd-motion="reduce"]', '')));
      assert.ok(movementOnly && ['content', 'display'].includes(property), `${rule.block}: ${rule.selectors.join(', ')} { ${property} } hides only movement`);
    }
  }
  // the look's one rule for the system setting stops movement and paints nothing away
  const look = css.slice(css.indexOf(LOOK_BEGIN), css.indexOf(LOOK_END));
  assert.equal(look.split('@media (prefers-reduced-motion: reduce)').length - 1, 1);
  assert.match(look, /@media \(prefers-reduced-motion: reduce\) \{\n  :root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important; animation: none !important; \}\n/);
});

test('the marks stay on for the time the stylesheet animates them, with or without motion', () => {
  const duration = (block, selector) => all.find(rule => rule.block === block && rule.selectors.includes(selector) && rule.decl['animation-duration'])?.decl['animation-duration'];
  assert.equal(duration('TALKFX', `${ROOT} .egd-talkfx-in`), `${TalkFx.TALKFX_IN_MS}ms`);
  assert.equal(duration('TALKFX', PULSE), `${TalkFx.TALKFX_PULSE_MS}ms`);
  assert.equal(duration('ONTOFX', `${ROOT} button[data-eg-memory="open"].egd-memfx-gain`), `${MemoryFx.MEMFX_GAIN_MS}ms`);
  assert.equal(duration('ONTOFX', `${ROOT} button[data-eg-memory="open"].egd-memfx-fade`), `${MemoryFx.MEMFX_FADE_MS}ms`);
  assert.equal(duration('FLY', `${ROOT} .egd-flyfx-arrive`), `${FlyFx.FLY_ARRIVE_MS}ms`);
  // The helpers take a mark off by a timer, never by the end of an animation (which does not come with reduced motion), and none of
  // them asks about reduced motion before putting the class on (the flight alone asks, to send no token).
  for (const rel of ['overlay/resources/EGDeskTalkFx.sys.mjs', 'overlay/resources/EGDeskMemoryFx.sys.mjs', 'overlay/resources/EGDeskAgentOn.sys.mjs', 'overlay/resources/EGDeskFlyFx.sys.mjs']) {
    const source = read(rel);
    assert.doesNotMatch(source, /animationend|transitionend/, rel);
    if (!rel.includes('FlyFx')) assert.doesNotMatch(source.replace(/^\s*(\/\/|\/?\*).*$/gm, ''), /educed|matchMedia|egd-motion/, rel);
  }
  // reduced motion in the flight helper: the far end is marked at once, for the same time
  const timers = [], end = { classes: new Set(), getBoundingClientRect: () => ({ left: 400, top: 300, width: 40, height: 20 }) };
  end.classList = { add: c => end.classes.add(c), remove: c => end.classes.delete(c) };
  const start = { getBoundingClientRect: () => ({ left: 100, top: 100, width: 40, height: 20 }) };
  const fx = FlyFx.createFlyFx({ isOn: () => true, isReduced: () => true, viewport: () => ({ width: 1200, height: 800 }), makeToken: () => assert.fail('no token'),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  assert.equal(fx.fly({ from: start, to: end, kind: 'board' }), true);
  assert.ok(end.classes.has(FlyFx.FLY_ARRIVE_CLASS)); assert.deepEqual(timers.map(t => t.ms), [FlyFx.FLY_ARRIVE_MS]);
  timers[0].fn(); assert.equal(end.classes.size, 0);
  // the way back to an answer: the ring class is taken off by a timer of the surface
  assert.match(js, /window\.setTimeout\(\(\) => \{ try \{ for \(const marked of document\.querySelectorAll\('\.egd-codex-answer-from-record'\)\) marked\.classList\.remove\('egd-codex-answer-from-record'\);/);
});

test('the V9-MOTIONALL block: one marked block inside the look, before REVEAL, root class, tokens, paint only', () => {
  assert.equal(css.split(BEGIN).length - 1, 1); assert.equal(css.split(END).length - 1, 1);
  const begin = css.indexOf(BEGIN), end = css.indexOf(END);
  assert.ok(css.indexOf(LOOK_BEGIN) < begin && begin < end && end < css.indexOf(REVEAL) && css.indexOf(REVEAL) < css.indexOf(LOOK_END), 'inside the look, before REVEAL');
  const block = css.slice(begin, end + END.length);
  assert.equal(css.split('MOTIONALL').length - 1, block.split('MOTIONALL').length - 1, 'nothing of the lane outside its block');
  const rules = rulesOf(block, 'MOTIONALL');
  assert.equal(rules.length, 2);
  for (const rule of rules) {
    for (const selector of rule.selectors) assert.ok(selector.startsWith(ROOT), selector);
    assert.ok(rule.media.length === 0 ? rule.selectors.every(s => s.startsWith(`${ROOT}[data-egd-motion="reduce"] `)) : rule.media.join() === SYSTEM_REDUCED, 'only under a reduced setting');
    for (const [property, value] of Object.entries(rule.decl)) {
      assert.ok(['border-radius', 'background-color', 'box-shadow'].includes(property), `paint only: ${property}`);
      if (property !== 'border-radius') assert.match(value, /var\(--egdv?-[a-z0-9-]+\)/, `${property}: ${value}`);
      assert.doesNotMatch(value, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\d+m?s\b/i, `no colour and no time of its own: ${value}`);
    }
  }
  const bare = strip(block);
  assert.doesNotMatch(bare, /animation|transition|transform|@keyframes|width|height|margin|padding|position|left|top|display|opacity|visibility/);
  assert.doesNotMatch(bare, /prefers-reduced-motion: reduce/, 'the look keeps its one reduced-motion rule');
  assert.match(css, /--egdv-fx-tint: color-mix\(in srgb, var\(--egd-primary\) 30%, transparent\);/);
  assert.doesNotMatch(block, /\u2014/);
});

test('static off-identity: the audited blocks, the base reduced-motion rules and the helper sections equal the base commit', t => {
  const baseCss = gitFile(CSS_REL), baseJs = gitFile(JS_REL);
  if (!baseCss || !baseJs) return t.skip('base commit not in this checkout');
  // Round o (Main, after merging): the lane's own commit against its base, not the merged tree (later lanes touch audited sections)
  const laneFile = rel => { try { return execGitSyncCached(['show', `8eb77bee:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
  const css = laneFile(CSS_REL), js = laneFile(JS_REL);
  if (!css || !js) return t.skip('lane commit not in this checkout');
  const blocks = Object.fromEntries([...AUDITED, 'MOTIONALL', 'CONFLICTVIS'].map(name => [name, blockOf(css, name)]));
  assert.equal(baseCss.includes('MOTIONALL'), false); assert.equal(js.includes('MOTIONALL'), false, 'no script of this lane');
  for (const name of AUDITED) { const was = blockOf(baseCss, name); assert.ok(was && was.length > 100, name); assert.equal(blocks[name], was, `block ${name} is the base text`); }
  const tail = text => text.slice(text.indexOf(REVEAL), text.indexOf(LOOK_END) + LOOK_END.length);
  assert.equal(tail(css), tail(baseCss), 'REVEAL to the end of the look is the base text');
  const stillRules = text => text.slice(text.indexOf('/* Reduced motion, as in the approved style'), text.indexOf(':root[data-egd-motion="reduce"] .egd-browser-loading .egd-card-progress::before'));
  assert.ok(stillRules(baseCss).length > 800); assert.equal(stillRules(css), stillRules(baseCss), 'the reduced-motion rules outside the look are the base text');
  for (const name of ['ONTOFX', 'GLIDE', 'TALKFX', 'AGENTON', 'FLY']) {
    const cut = text => { const from = text.indexOf(`  // EGD-DESIGN-V9-${name}-JS-BEGIN`), to = text.indexOf(`  // EGD-DESIGN-V9-${name}-JS-END\n`); return from < 0 || to < 0 ? null : text.slice(from, to); };
    assert.ok(cut(baseJs)?.length > 100, name); assert.equal(cut(js), cut(baseJs), `script section ${name} is the base text`);
  }
  for (const rel of ['overlay/resources/EGDeskTalkFx.sys.mjs', 'overlay/resources/EGDeskMemoryFx.sys.mjs', 'overlay/resources/EGDeskAgentOn.sys.mjs', 'overlay/resources/EGDeskFlyFx.sys.mjs']) assert.equal(laneFile(rel), // the lane commit, not the merged tree (round p MEMONOREVEAL extends FlyFx)
     gitFile(rel), rel);
});
