// Round n (lane HDR, plan B1): the one-line card head behind EGDESK_DESIGN_HEADER_ONE (default off).
// Off proof: every rule of the change sits in one marked block (EGD-FLAG-BEGIN/END), each selector starts with the root class,
// and nothing outside the block names the class or its variables; the screen puts the class on the root only for capability true.
// Lane HDR3: the Chat window left the change (two tries failed in the real window at the 420px opening width). What is left is the
// Browser one-line head and the Terminal head without its rule; with the flag on no rule of the block can match in a Chat window.
// Also: the drag selectors are untouched, no rule takes an element out of the Tab order, and folded / maximized windows are excluded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as HeaderOneModule from '../overlay/resources/EGDeskStructHeaderOne.sys.mjs';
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
  assert.equal(rules.length, 8, 'two Board control rules, five Browser rules, one Terminal rule');
  assert.doesNotMatch(block, /egd-design-virtual|egdv-/, 'the block does not name the look');
  assert.doesNotMatch(block, /@media|@keyframes|@container|!important/, 'plain rules only');
});

test('off: every selector starts with the root class, and nothing outside the block names it', () => {
  for (const rule of rules) for (const selector of rule.selectors) {
    assert.ok(selector.startsWith(`${ROOT} `), `under the root class: ${selector.slice(0, 90)}`);
    assert.equal(selector.split('egd-struct-header-one').length - 1, 1);
  }
  assert.doesNotMatch(outside, /egd-struct-header-one/);
  assert.doesNotMatch(css, /--egd-h1-/, 'the measured Chat variables are gone');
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
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, ''), /visibility\s*:|-moz-user-focus|flex-direction:\s*(?:row|column)-reverse|flex-(?:flow|wrap):[^;]*-reverse/);
  assert.equal(rules.filter(rule => rule.declarations.some(([name]) => name === 'order')).length, 0, 'nothing is drawn out of page order');
});

test('drag: the block sets no window-dragging value and the surface selectors are the known ones', () => {
  assert.doesNotMatch(block, /-moz-window-dragging/);
  assert.ok(script.includes(`const HEADER_SELECTOR = '.egd-card-header, .egd-chat-card-header';`));
  assert.ok(script.includes(`const NO_DRAG_SELECTOR = 'input, button, textarea, select, .egd-card-dot, [data-no-window-drag], .egd-desk-window-toolbar';`));
  assert.ok(script.includes(`if (drag || ev.target.closest('.egd-desk-window-toolbar')) return;\n      if (ev.target.closest('input, button, .egd-card-dot, [data-no-window-drag]')) return;`));
  assert.equal(rules.filter(rule => /pointer-events|cursor|user-select/.test(declText(rule))).length, 0, 'no rule changes what a press reaches');
});

test('place is fixed: no rule of the block depends on hover or focus of the card', () => {
  for (const rule of rules) for (const selector of rule.selectors) {
    const own = /\.egd-desk-window-board-menu\[data-owned="none"\]:not\(:hover, :focus-visible, :active, \[aria-expanded="true"\]\)$/.test(selector);
    if (own) { assert.deepEqual(rule.declarations.map(([name]) => name), ['opacity']); continue; }
    assert.doesNotMatch(selector, /:hover|:focus|egd-entity-active/, selector.slice(0, 80));
  }
});

test('nothing overlaps: no rule of the block takes an element out of the flow', () => {
  assert.equal(rules.filter(rule => /position\s*:/.test(declText(rule))).length, 0, 'no head lies over a page, a terminal or a conversation');
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, ''), /position\s*:|z-index|inset|margin-(?:top|block)[^;]*-\d/);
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

// ---- Lane HDR3: the Chat window is not part of the change ----
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');

test('HDR3 on: no rule of the block can match in a Chat window (every selector is inside a Browser or Terminal card and names no Chat part)', () => {
  assert.doesNotMatch(bare, /egd-chat|egd-codex|egd-board-suggest|egd-agent|conversation/, 'no Chat or conversation class in any rule');
  for (const rule of rules) for (const selector of rule.selectors) {
    const rest = selector.slice(ROOT.length + 1);
    assert.match(rest, /^(?::is\(\.egd-browser-card, \.egd-terminal-card\) |\.egd-browser-card:not\(\.egd-card-collapsed, \.egd-card-fullscreen\) > |\.egd-terminal-card:not\(\.egd-card-collapsed, \.egd-card-fullscreen\) > )/, `scoped to a Browser or Terminal card: ${selector.slice(0, 90)}`);
  }
  // The value-less Board control rules name the two card kinds only (the Chat bar keeps its words and its full strength).
  const board = rules.filter(rule => rule.selectors[0].includes('.egd-desk-window-board-menu[data-owned="none"]'));
  assert.equal(board.length, 2);
  for (const rule of board) assert.ok(rule.selectors[0].startsWith(`${ROOT} :is(.egd-browser-card, .egd-terminal-card) .egd-desk-window-board-menu[data-owned="none"]`));
});

test('HDR3 on: the screen does nothing for a Chat window (no measure, no observer, no extra drag area; the module is the class switch only)', () => {
  assert.deepEqual(Object.keys(HeaderOneModule).sort(), ['STRUCT_HEADER_ONE_CLASS', 'applyHeaderOne', 'headerOneOn']);
  assert.doesNotMatch(script, /syncHeadOneEnds|headOneResizeObserver|headOneRow|headOneDragRow|applyHeadEnds|headOneTitleGroup|headOneActions|Lane HDR2/);
  assert.doesNotMatch(moduleText, /HEAD_START_VAR|HEAD_END_VAR|HEAD_ONE_|headEnds|applyHeadEnds|headOneDragRow|egd-chat|egd-codex/);
  assert.equal(script.split('--egd-h1-').length - 1, 0);
  // The only reads of the module in the screen: the import, and the class switch on a bridge state (which remeasures Browser cards only).
  assert.equal(script.split('StructHeaderOne?.').length - 1, 1);
  assert.match(script, /for \(const card of document\.querySelectorAll\('\.egd-browser-card'\)\) card\._browserPresentation\?\.remeasureHead\?\.\(\);/);
  // The placement gesture starts from the bar selectors alone, as before the change.
  assert.ok(script.includes(`      const header = ev.target.closest(HEADER_SELECTOR);\n      if (header && card.contains(header)) {`));
  // The Chat window keeps the one size observer it had.
  assert.equal(script.split('chatCardResizeObserver').length - 1, 3, 'made, observed, let go');
});

test('HDR3: what is left for Browser and Terminal is the HDR layout, unchanged', () => {
  const B = `${ROOT} .egd-browser-card${STATES} > .egd-card-header`;
  const decls = selector => Object.fromEntries(rules.find(rule => rule.selectors.includes(selector))?.declarations || []);
  assert.deepEqual(decls(B), { 'flex-direction': 'row', 'flex-wrap': 'wrap', 'align-items': 'center', 'min-height': '0' });
  assert.deepEqual(decls(`${B} > .egd-desk-window-titlebar`), { flex: '1 1 auto', 'min-width': '0', 'border-bottom-color': 'transparent' });
  assert.deepEqual(decls(`${B} > .egd-desk-window-titlebar .egd-card-page-title`), { 'max-width': '12em' });
  assert.deepEqual(decls(`${B} > .egd-desk-window-toolbar`), { flex: '1000 1 calc(280px * var(--egd-browser-ui-scale, 1))', 'min-width': '0' });
  assert.deepEqual(decls(`${B} > .egd-desk-window-progress`), { flex: '0 0 100%' });
  assert.deepEqual(decls(`${ROOT} .egd-terminal-card${STATES} > .egd-card-header.egd-terminal-header`), { 'border-bottom-color': 'transparent' });
});
