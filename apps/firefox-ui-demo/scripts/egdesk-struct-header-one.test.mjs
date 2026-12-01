// Round n (lane HDR, plan B1): the one-line card head behind EGDESK_DESIGN_HEADER_ONE (default off).
// Off proof: every rule of the change sits in one marked block (EGD-FLAG-BEGIN/END), each selector starts with the root class,
// and nothing outside the block names the class or its variables; the screen puts the class on the root only for capability true.
// Also: the drag selectors are untouched, no rule takes an element out of the Tab order, and folded / maximized windows are excluded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STRUCT_HEADER_ONE_CLASS, applyHeaderOne, headerOneOn } from '../overlay/resources/EGDeskStructHeaderOne.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = read('../overlay/CSS/eg-desk-surface.uc.css');
const script = read('../overlay/JS/eg-desk-surface.uc.js');
const moduleText = read('../overlay/resources/EGDeskStructHeaderOne.sys.mjs');
const BEGIN = '/* EGD-FLAG-BEGIN EGDESK_DESIGN_HEADER_ONE */', END = '/* EGD-FLAG-END EGDESK_DESIGN_HEADER_ONE */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const outside = css.slice(0, begin) + css.slice(end + END.length);
const rules = readCssRules(block);
const ROOT = ':root.egd-struct-header-one';
const STATES = ':not(.egd-card-collapsed, .egd-card-fullscreen)';
const declText = rule => rule.declarations.map(([name, value]) => `${name}: ${value}`).join('; ');
const LOOK_BEGIN = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');

test('the change is one marked block, outside and before the look block', () => {
  assert.ok(begin > 0 && end > begin, 'both markers, in order');
  assert.equal(css.split(BEGIN).length - 1, 1); assert.equal(css.split(END).length - 1, 1);
  assert.ok(LOOK_BEGIN > end, 'the block ends before the look begins');
  assert.equal(css.slice(css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */') + '/* ==== EGD-DESIGN-VIRTUAL-END ==== */'.length).trim(), '', 'nothing follows the look');
  assert.ok(rules.length >= 10, `rules (${rules.length})`);
  assert.doesNotMatch(block, /egd-design-virtual|egdv-/, 'the block does not name the look');
  assert.doesNotMatch(block, /@media|@keyframes|@container|!important/, 'plain rules only');
});

test('off: every selector starts with the root class, and nothing outside the block names it', () => {
  for (const rule of rules) for (const selector of rule.selectors) {
    assert.ok(selector.startsWith(`${ROOT} `), `under the root class: ${selector.slice(0, 90)}`);
    assert.equal(selector.split('egd-struct-header-one').length - 1, 1);
  }
  assert.doesNotMatch(outside, /egd-struct-header-one/);
  assert.doesNotMatch(outside, /--egd-h1-/);
  assert.equal(script.split('egd-struct-header-one').length - 1, 0, 'the class name lives in the module only');
});

test('folded and maximized windows: every layout rule excludes both classes; the only state-free rules are the two Board control rules', () => {
  const free = [];
  for (const rule of rules) for (const selector of rule.selectors) {
    if (selector.includes(STATES)) continue;
    free.push(rule);
  }
  assert.equal(free.length, 2);
  for (const rule of free) {
    assert.match(rule.selectors[0], /\.egd-desk-window-board-menu\[data-owned="none"\]/);
    const text = declText(rule);
    assert.match(text, /display|opacity/); assert.doesNotMatch(text, /position|flex|padding|height|width|pointer-events/);
  }
  // No selector of the block targets a folded or maximized window, so it cannot meet the fold / maximize rules on the same element.
  for (const rule of rules) for (const selector of rule.selectors) assert.doesNotMatch(selector.replaceAll(STATES, ''), /egd-card-collapsed|egd-card-fullscreen/);
});

test('Tab order: nothing focusable is removed (display none only on the value-less Board words; no visibility, order, tabindex tricks)', () => {
  const hidden = rules.filter(rule => /display: none/.test(declText(rule)));
  assert.equal(hidden.length, 1);
  assert.match(hidden[0].selectors[0], /\[data-owned="none"\] > \.egd-desk-window-board-menu-text$/);
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, ''), /visibility\s*:|(?:^|[\s;{])order\s*:|-moz-user-focus|flex-direction:\s*(?:row|column)-reverse/);
});

test('drag: the block sets no window-dragging value and the surface selectors are the known ones', () => {
  assert.doesNotMatch(block, /-moz-window-dragging/);
  assert.ok(script.includes(`const HEADER_SELECTOR = '.egd-card-header, .egd-chat-card-header';`));
  assert.ok(script.includes(`const NO_DRAG_SELECTOR = 'input, button, textarea, select, .egd-card-dot, [data-no-window-drag], .egd-desk-window-toolbar';`));
  assert.ok(script.includes(`if (drag || ev.target.closest('.egd-desk-window-toolbar')) return;\n      if (ev.target.closest('input, button, .egd-card-dot, [data-no-window-drag]')) return;`));
  // The Chat bar lets presses through only as a container; each of its own parts takes them (so a press on them still finds the bar).
  const none = rules.filter(rule => /pointer-events/.test(declText(rule)));
  assert.equal(none.length, 2);
  assert.match(none[0].selectors[0], /> \.egd-chat-card-head$/);
  assert.match(none[1].selectors[0], /> \.egd-chat-card-head > \.egd-chat-card-header > \*$/);
});

test('place is fixed: no rule of the block depends on hover or focus of the card', () => {
  for (const rule of rules) for (const selector of rule.selectors) {
    const own = /\.egd-desk-window-board-menu\[data-owned="none"\]:not\(:hover, :focus-visible, :active, \[aria-expanded="true"\]\)$/.test(selector);
    if (own) { assert.deepEqual(rule.declarations.map(([name]) => name), ['opacity']); continue; }
    assert.doesNotMatch(selector, /:hover|:focus|egd-entity-active/, selector.slice(0, 80));
  }
});

test('the overlap is bounded: only the Chat bar is taken out of the flow, at the top, and only over the conversation head', () => {
  const abs = rules.filter(rule => /position: (?:absolute|fixed|sticky)/.test(declText(rule)));
  assert.equal(abs.length, 1);
  assert.match(abs[0].selectors[0], /\.egd-chat-card:not\(\.egd-card-collapsed, \.egd-card-fullscreen\):not\(:has\(> \.egd-chat-card-head > \.egd-board-suggest\)\):has\(> \.egd-chat-card-body .*\.egd-codex-conversation-hud-head:first-child\) > \.egd-chat-card-head$/);
  assert.doesNotMatch(block, /\.egd-(?:browser|terminal)-card[^{]*\{[^}]*position/, 'Browser and Terminal heads stay in the flow (nothing lies over a page or a terminal)');
});

test('module: only an explicit true turns it on; off never touches a root without the class', () => {
  assert.equal(STRUCT_HEADER_ONE_CLASS, 'egd-struct-header-one');
  for (const value of [undefined, null, false, 'on', 1, {}]) assert.equal(headerOneOn(value), false);
  assert.equal(headerOneOn(true), true);
  const touched = [], set = new Set();
  const root = { classList: { add: c => { touched.push(['add', c]); set.add(c); }, remove: c => { touched.push(['remove', c]); set.delete(c); }, contains: c => set.has(c) } };
  for (const value of [undefined, false, null, 'on']) assert.equal(applyHeaderOne(root, value), false);
  assert.deepEqual(touched, []);
  assert.equal(applyHeaderOne(root, true), true); assert.equal(applyHeaderOne(root, true), false);
  assert.equal(applyHeaderOne(root, undefined), true); assert.equal(applyHeaderOne(root, undefined), false);
  assert.deepEqual(touched, [['add', STRUCT_HEADER_ONE_CLASS], ['remove', STRUCT_HEADER_ONE_CLASS]]);
  assert.equal(applyHeaderOne(null, true), false); assert.equal(applyHeaderOne({}, true), false);
  assert.doesNotMatch(moduleText.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''), /\b(?:setTimeout|clearTimeout|fetch|window|document)\b/, 'system scope: no window globals');
});

test('wiring: bridge key behind the flag, screen applies it on both state reads, the real-engine check lists the flag', () => {
  const bridge = read('../helper/codex-bridge-server.mjs');
  assert.equal(bridge.split('EGDESK_DESIGN_HEADER_ONE').length - 1, 2);
  assert.ok(bridge.includes(`...(process.env.EGDESK_DESIGN_HEADER_ONE === 'on' ? { designHeaderOne: true } : {}),`));
  assert.equal(script.split('...bridgeStructHeaderOneField(bridgeState),').length - 1, 2, 'first and later state reads');
  assert.equal(script.split('EGDeskStructHeaderOne.sys.mjs').length - 1, 1);
  assert.match(script, /StructHeaderOne\?\.applyHeaderOne\?\.\(document\.documentElement, bridgeState\?\.capabilities\?\.designHeaderOne\) === true/);
  assert.equal(script.split('remeasureHead').length - 1, 2, 'defined once, called once (only when the class changes)');
  // The module is declared before the first function that reads it runs (declared at start-up, read on a bridge state).
  assert.ok(script.indexOf('let StructHeaderOne = null;') > 0 && script.indexOf('let StructHeaderOne = null;') < script.indexOf('function bridgeStructHeaderOneField'));
  assert.match(read('../helper/egdesk-real-engine-check.mjs'), /'EGDESK_DESIGN_HEADER_ONE'/);
  assert.match(read('./egdesk-round-m-off-path.test.mjs'), /'designHeaderOne'/);
});
