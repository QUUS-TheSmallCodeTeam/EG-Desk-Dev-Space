// Round n (lane HDR, plan B1): the one-line card head behind EGDESK_DESIGN_HEADER_ONE (default off).
// Off proof: every rule of the change sits in one marked block (EGD-FLAG-BEGIN/END), each selector starts with the root class,
// and nothing outside the block names the class or its variables; the screen puts the class on the root only for capability true.
// Also: the drag selectors are untouched, no rule takes an element out of the Tab order, and folded / maximized windows are excluded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STRUCT_HEADER_ONE_CLASS, applyHeaderOne, headerOneOn, HEAD_START_VAR, HEAD_END_VAR, HEAD_ONE_DRAG_ROW_SELECTOR, HEAD_ONE_NO_DRAG_SELECTOR,
  headEnds, applyHeadEnds, headOneDragRow } from '../overlay/resources/EGDeskStructHeaderOne.sys.mjs';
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
  // Lane HDR2 adds two: the Chat bar's kind icon (an aria-hidden picture) and the session word, a span (the forked badge is a button and stays).
  assert.equal(hidden.length, 3);
  assert.match(hidden[0].selectors[0], /\[data-owned="none"\] > \.egd-desk-window-board-menu-text$/);
  assert.match(hidden[1].selectors[0], /> \.egd-chat-card-title-group > \.egd-window-kind-icon$/);
  assert.match(hidden[2].selectors[0], /> \.egd-codex-conversation-hud-badges > span:is\(\.egd-codex-session-badge-resumed, \.egd-codex-session-badge-fresh\)$/);
  assert.match(script, /\{ stateless: '일회성', forked: '분기됨', local: '로컬 기록', resumed: '이어진 대화', fresh: '새 대화' \}/, 'only the two ordinary states are named; 일회성, 로컬 기록 and 분기됨 always show');
  assert.match(script, /deskIcon\('chat', 'egd-ui-icon egd-window-kind-icon'\)/, 'the kind icon is a picture, not a control');
  assert.match(script, /if \(data\.session !== 'forked'\) return el\('span', \{ class: className, data \}, label\);/, 'only the forked badge is a button');
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, ''), /visibility\s*:|-moz-user-focus|flex-direction:\s*(?:row|column)-reverse|flex-(?:flow|wrap):[^;]*-reverse/);
  // Lane HDR2: 'order' appears only on the faint words of the Chat line (the HDR2 layout test pins the two rules and why the Tab order holds).
  for (const rule of rules) if (rule.declarations.some(([name]) => name === 'order')) assert.match(rule.selectors[0], /> :is\(\.egd-codex-conversation-hud-sub, \.egd-codex-conversation-hud-badges\)$/);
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
    // Lane HDR2 (instruction: the second faint word leaves the line and shows on hover only): one rule, display only, on the row itself,
    // in a wide window only. The word sits in the row's free-room cell (clipped to it), so showing it moves no control.
    if (/\.egd-chat-card-compact\) > .*\.egd-codex-conversation-hud-head:first-child:not\(:hover, :focus-within\) > \.egd-codex-conversation-hud-center > \.egd-codex-conversation-hud-badges > span:is\(\.egd-codex-session-badge-resumed, \.egd-codex-session-badge-fresh\)$/.test(selector)) {
      assert.deepEqual(rule.declarations, [['display', 'none']]); continue;
    }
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
  // Lane HDR2: the attribute name '[data-no-window-drag]' is a selector string, not the window global; only that exact string is set aside.
  assert.doesNotMatch(moduleText.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replaceAll('[data-no-window-drag]', ''), /\b(?:setTimeout|clearTimeout|fetch|window|document)\b/, 'system scope: no window globals');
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

// ---- Lane HDR2: the Chat one-line head is a flex line with measured ends, a least name width, and a wider drag area ----
const CHAT = ':root.egd-struct-header-one .egd-chat-card:not(.egd-card-collapsed, .egd-card-fullscreen):not(:has(> .egd-chat-card-head > .egd-board-suggest))';
const ROW = `${CHAT} > .egd-chat-card-body .egd-codex-chat-main-conversation > .egd-codex-conversation-pane:first-child > .egd-codex-conversation-hud-head:first-child`;
const WIDE = `${CHAT}:not(.egd-chat-card-compact) > .egd-chat-card-body .egd-codex-chat-main-conversation > .egd-codex-conversation-pane:first-child > .egd-codex-conversation-hud-head:first-child`;
const ruleOf = selector => rules.find(rule => rule.selectors.includes(selector));
const decls = selector => Object.fromEntries(ruleOf(selector)?.declarations || []);


test('HDR2 layout: the row is a flex line; the name takes the room and keeps a least width; the bar ends are measured, not guessed', () => {
  const row = decls(ROW);
  assert.equal(row.display, 'flex'); assert.equal(row['flex-wrap'], 'wrap'); assert.equal(row['align-items'], 'center'); assert.equal(row['min-height'], '0');
  assert.equal(row['padding-inline'], 'var(--egd-h1-start, 96px) calc(var(--egd-h1-end, 150px) + 8px)', 'room for the bar ends comes from the measured variables');
  const part = decls(`${ROW} > *`);
  assert.equal(part.flex, 'none', 'back and the controls keep their size'); assert.equal(part['margin-block'], '-3px');
  assert.equal(decls(`${ROW} > .egd-codex-conversation-hud-center`).display, 'contents', 'name and faint words are laid out by the row itself');
  const title = decls(`${ROW} > .egd-codex-conversation-hud-center > .egd-codex-conversation-hud-title`);
  assert.equal(title.flex, '1 1 0', 'the name takes the room between back and the controls'); assert.equal(title['min-width'], '4em', 'the name has a least width');
  assert.equal(decls(`${ROW} > .egd-codex-conversation-hud-center > *`).width, 'auto');
  // Compact (the opening width): the faint words take their own line under the name, as wide as the row; none is hidden.
  const BADGES = `${ROW} > .egd-codex-conversation-hud-center > .egd-codex-conversation-hud-badges`;
  const faint = decls(`${ROW} > .egd-codex-conversation-hud-center > :is(.egd-codex-conversation-hud-sub, .egd-codex-conversation-hud-badges)`);
  assert.equal(faint.flex, '0 1 100%'); assert.equal(faint['margin-inline-start'], '36px');
  assert.match(css, /\n\.egd-codex-conversation-back,\n\.egd-codex-conversation-menu-trigger \{\n  width: 32px;\n  height: 32px;/, 'the indent is the back button (32px) and the 4px gap');
  assert.equal(decls(BADGES).overflow, 'hidden'); assert.equal(decls(BADGES)['flex-wrap'], 'nowrap');
  // Words give way (recipient, then session, then kind); the buttons among them never shrink, so '기억 근거' stays reachable.
  const words = decls(`${BADGES} > :is(.egd-codex-thread-kind, span.egd-codex-session-badge, span.egd-codex-conversation-recipient)`);
  assert.equal(words.flex, '0 1 auto'); assert.equal(words['min-width'], '0'); assert.equal(words['text-overflow'], 'ellipsis');
  assert.equal(decls(`${BADGES} > span.egd-codex-session-badge`)['flex-shrink'], '100'); assert.equal(decls(`${BADGES} > span.egd-codex-conversation-recipient`)['flex-shrink'], '10000');
  assert.equal(decls(`${BADGES} > button`).flex, 'none');
  assert.match(script, /el\('span', \{ class: 'egd-codex-conversation-recipient', title: `받는 사람: /, 'the recipient is a span');
  // Wide: one line that never wraps. The words follow the name; only the session word waits for hover or focus.
  assert.equal(decls(WIDE)['flex-wrap'], 'nowrap');
  const flatTitle = decls(`${WIDE} > .egd-codex-conversation-hud-center > .egd-codex-conversation-hud-title`);
  assert.equal(flatTitle.flex, '0 1 auto'); assert.equal(flatTitle['max-width'], '55%');
  assert.equal(decls(`${WIDE} > .egd-codex-conversation-hud-center > .egd-codex-conversation-hud-badges`).flex, '1 0 5em', 'the words take the free room and never lose the button');
  assert.deepEqual(rules.filter(rule => /display: none/.test(declText(rule)) && rule.selectors.some(selector => selector.includes('egd-codex-session-badge'))).map(rule => rule.selectors[0].startsWith(WIDE)), [true], 'the ordinary session word is hidden in the wide line only');
  assert.match(script, /card\.classList\.toggle\('egd-chat-card-compact', compact\);/, 'the compact class is the one the Chat window already keeps');
  // 'order' is used once, for the faint words (drawn after the controls in a compact window, back in page order in a wide one).
  // The Tab order is the page order in both, the same as with the flag off; no focusable element is taken out.
  const ordered = rules.filter(rule => rule.declarations.some(([name]) => name === 'order'));
  assert.deepEqual(ordered.map(rule => [rule.selectors[0].startsWith(WIDE), Object.fromEntries(rule.declarations).order]), [[false, '1'], [true, '0']]);
  for (const rule of ordered) assert.match(rule.selectors[0], /> :is\(\.egd-codex-conversation-hud-sub, \.egd-codex-conversation-hud-badges\)$/);
  // The bar over the row is as tall as the line: 5px padding, 32px controls leaning 3px into it on each side.
  assert.equal(decls(`${CHAT}:has(> .egd-chat-card-body .egd-codex-chat-main-conversation > .egd-codex-conversation-pane:first-child > .egd-codex-conversation-hud-head:first-child) > .egd-chat-card-head > .egd-chat-card-header`)['min-height'], '36px');
  assert.match(css, /\.egd-chat-card \.egd-codex-conversation-hud-head,\n\.egd-chat-card \.egd-codex-thread-active-head \{ min-height: 44px; padding: 5px 12px; \}/, 'the 5px the sum counts on');
  // The base rules the line builds on: the name ends in an ellipsis and carries its full text as a tooltip.
  assert.match(css, /\.egd-codex-conversation-hud-title \{[^}]*white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;/);
  assert.match(script, /el\('h2', \{ class: 'egd-codex-conversation-hud-title', title: activeIdentity\.title \}, activeIdentity\.title\)/);
  // No guessed reserve is left: the old fixed variables and the fixed 120px / 76px padding are gone.
  assert.doesNotMatch(block, /--egd-h1-board|--egd-h1-proc|120px|76px/);
  const widths = block.replace(/\/\*[\s\S]*?\*\//g, '').match(/--egd-h1-[a-z]+/g) || [];
  assert.deepEqual([...new Set(widths)].sort(), [HEAD_END_VAR, HEAD_START_VAR].sort());
});

test('HDR2 scope: every Chat rule is under the root class, the open-window states and the no-chip condition', () => {
  const chat = rules.filter(rule => rule.selectors.some(selector => selector.includes('.egd-chat-card:not(')));
  assert.ok(chat.length >= 12, `chat rules (${chat.length})`);
  for (const rule of chat) for (const selector of rule.selectors) {
    assert.ok(selector.startsWith(CHAT), selector.slice(0, 120));
    assert.match(selector, /\.egd-codex-conversation-hud-head:first-child/, 'only where the conversation head is the first row (not the room list, not a Board Thread)');
  }
});

test('HDR2 measure: the ends come from the bar parts, follow the zoom, and are written only while the class is on', () => {
  assert.deepEqual(headEnds({ barLeft: 100, barRight: 660, barWidth: 560, startRight: 197, endLeft: 530 }), { start: 97, end: 130 });
  assert.deepEqual(headEnds({ barLeft: 100, barRight: 100 + 560 * 1.37, barWidth: 560, startRight: 100 + 97 * 1.37, endLeft: 100 + 430 * 1.37 }), { start: 97, end: 130 }, 'zoom 137%');
  assert.deepEqual(headEnds({ barLeft: 0, barRight: 400, barWidth: 400, startRight: 96.4, endLeft: 300.2 }), { start: 97, end: 100 }, 'rounded up');
  for (const bad of [undefined, {}, { barLeft: 0, barRight: 0, barWidth: 0, startRight: 0, endLeft: 0 }, { barLeft: 0, barRight: 100, barWidth: 100, startRight: NaN, endLeft: 50 },
    { barLeft: 0, barRight: 100, barWidth: 100, startRight: 80, endLeft: 30 }, { barLeft: 0, barRight: 100, barWidth: 100, startRight: -5, endLeft: 50 }]) assert.equal(headEnds(bad), null);
  const makeCard = () => { const map = new Map(), writes = []; return { writes, style: { getPropertyValue: k => map.get(k) ?? '', setProperty: (k, v) => { writes.push(['set', k, v]); map.set(k, v); }, removeProperty: k => { writes.push(['remove', k]); map.delete(k); } } }; };
  const rootOf = on => ({ classList: { contains: c => on && c === STRUCT_HEADER_ONE_CLASS } });
  const off = makeCard(); let reads = 0;
  assert.equal(applyHeadEnds(off, rootOf(false), () => { reads += 1; return {}; }), false);
  assert.deepEqual(off.writes, [], 'off: nothing is written'); assert.equal(reads, 0, 'off: nothing is measured');
  const on = makeCard(), rect = { barLeft: 0, barRight: 560, barWidth: 560, startRight: 97, endLeft: 430 };
  assert.equal(applyHeadEnds(on, rootOf(true), () => rect), true); assert.equal(applyHeadEnds(on, rootOf(true), () => rect), false);
  assert.deepEqual(on.writes, [['set', HEAD_START_VAR, '97px'], ['set', HEAD_END_VAR, '130px']]);
  assert.equal(applyHeadEnds(on, rootOf(true), () => null), false, 'a failed measure keeps the last one');
  assert.equal(applyHeadEnds(on, rootOf(false), () => rect), true); assert.equal(applyHeadEnds(on, rootOf(false), () => rect), false);
  assert.deepEqual(on.writes.slice(2), [['remove', HEAD_START_VAR], ['remove', HEAD_END_VAR]], 'turned off: the card is as it was');
  assert.equal(applyHeadEnds(null, rootOf(true), () => rect), false); assert.equal(applyHeadEnds({}, rootOf(true), () => rect), false);
  assert.equal(applyHeadEnds(makeCard(), rootOf(true), () => { throw new Error('x'); }), false);
  // Wiring: measured from the bar's real parts on size changes, and the observer is let go with the window.
  assert.match(script, /StructHeaderOne\.applyHeadEnds\(card, document\.documentElement, \(\) => \{/);
  assert.match(script, /const endPart = \[boardMetadata, boardMenu, headOneActions\]\.find\(part => part && !part\.hidden && part\.getClientRects\(\)\.length > 0\);/);
  assert.match(script, /for \(const part of \[header, headOneTitleGroup, boardMetadata, boardMenu, headOneActions\]\) if \(part\) headOneResizeObserver\.observe\(part\);/);
  assert.match(script, /try \{ headOneResizeObserver\.disconnect\(\); \} catch \{\}/);
  assert.equal(script.split('--egd-h1-').length - 1, 0, 'the variable names live in the module and the CSS block only');
});

test('HDR2 drag: the bar selectors are unchanged and the row is added only while the class is on', () => {
  const closestOf = matches => selector => (matches.includes(selector) ? {} : null);
  const rootOf = on => ({ classList: { contains: c => on && c === STRUCT_HEADER_ONE_CLASS } });
  const free = { closest: closestOf([HEAD_ONE_DRAG_ROW_SELECTOR]) };
  const control = { closest: closestOf([HEAD_ONE_DRAG_ROW_SELECTOR, HEAD_ONE_NO_DRAG_SELECTOR]) };
  const elsewhere = { closest: closestOf([]) };
  assert.ok(headOneDragRow(free, rootOf(true)), 'free room of the row drags');
  assert.equal(headOneDragRow(control, rootOf(true)), null, 'a control in the row does not');
  assert.equal(headOneDragRow(elsewhere, rootOf(true)), null);
  for (const target of [free, control, elsewhere, null]) assert.equal(headOneDragRow(target, rootOf(false)), null, 'off: never');
  assert.equal(headOneDragRow(free, null), null); assert.equal(headOneDragRow({}, rootOf(true)), null);
  assert.equal(HEAD_ONE_DRAG_ROW_SELECTOR, '.egd-chat-card:not(.egd-card-collapsed, .egd-card-fullscreen) .egd-codex-conversation-hud-head');
  // Everything the bar refuses to drag by, the row refuses too.
  for (const part of ['input', 'button', 'textarea', 'select', '.egd-card-dot', '[data-no-window-drag]']) assert.ok(HEAD_ONE_NO_DRAG_SELECTOR.split(', ').includes(part), part);
  // Wider, never narrower: the old selector still comes first at the gesture start, and the Chat bar listener is as it was.
  assert.ok(script.includes(`const header = ev.target.closest(HEADER_SELECTOR)\n        || (typeof StructHeaderOne !== 'undefined' && StructHeaderOne?.headOneDragRow?.(ev.target, document.documentElement)) || null;`));
  assert.ok(script.includes(`      if (ev.button !== 0 || ev.target.closest('input, button, .egd-card-dot, [data-no-window-drag]')) return;\n      focusCard();\n      drag = { x: ev.clientX, y: ev.clientY, left: card.offsetLeft, top: card.offsetTop };`));
  assert.equal(script.split('StructHeaderOne?.headOneDragRow?.(ev.target, document.documentElement)').length - 1, 2, 'the window drag and the placement gesture');
  assert.match(script, /body\.addEventListener\('mousedown', \(ev\) => \{\n      if \(!headOneRow\(ev\)\) return;/);
  assert.match(script, /body\.addEventListener\('dblclick', \(ev\) => \{\n      if \(ev\.button !== 0 \|\| !headOneRow\(ev\)\) return;/);
  // The row shows it can be dragged, and its words are not selected by the drag.
  assert.equal(decls(ROW).cursor, 'move'); assert.equal(decls(ROW)['user-select'], 'none');
});
