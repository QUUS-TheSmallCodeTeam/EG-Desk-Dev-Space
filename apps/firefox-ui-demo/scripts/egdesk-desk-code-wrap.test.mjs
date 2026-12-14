// 임시 이름 (Lane D5A, 2026-12-15): code lines in a Desk card wrap at the card width behind EGDESK_DESIGN_DESK_CODE_WRAP (default off).
// The names (flag, capability designDeskCodeWrap, root class egd-desk-code-wrap, block DESKCODEWRAP, this file) are place holders, not a feature name.
// Off proof: one marked block sits right before EGD-DESIGN-VIRTUAL-END, its only rule starts with the flag's root class, and nothing outside the
// block (stylesheet or screen script) names that class; the screen puts the class on the root only for capability true. The rule leaves out
// Focus view (root class, focused / maximized card) and the side dock, so those keep white-space: pre and their own horizontal scroll.
// What these checks cannot show (a real layout): see the capture notes of the lane (rendered on/off in an isolated Gecko window).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as WrapModule from '../overlay/resources/EGDeskDeskCodeWrap.sys.mjs';
import { DESK_CODE_WRAP_CLASS, DESK_CODE_WRAP_FULLSCREEN_CLASS, applyDeskCodeWrap, deskCodeWrapOn, deskCodeWrapSignature } from '../overlay/resources/EGDeskDeskCodeWrap.sys.mjs';
import { shouldSoftWrapLanguage } from '../overlay/resources/EGDeskCodeEditor.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = read('../overlay/CSS/eg-desk-surface.uc.css');
const script = read('../overlay/JS/eg-desk-surface.uc.js');
const bridge = read('../helper/codex-bridge-server.mjs');
const moduleText = read('../overlay/resources/EGDeskDeskCodeWrap.sys.mjs');
const BEGIN = '/* EGD-DESIGN-V9-DESKCODEWRAP-BEGIN */', END = '/* EGD-DESIGN-V9-DESKCODEWRAP-END */';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const outside = css.slice(0, begin) + css.slice(end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const ROOT = ':root.egd-design-virtual.egd-desk-code-wrap';
const DESK_ONLY = ':not(.egd-card-fullscreen-active) #egd-canvas-layer > .egd-canvas-card:not(.egd-card-fullscreen, .egd-side-dock-card)';
const decls = rule => Object.fromEntries(rule.declarations);

test('the change is one marked block at the end of the look (only later V9 blocks follow it), and nothing follows the look', () => {
  assert.ok(begin > 0 && end > begin, 'both markers, in order');
  assert.equal(css.split(BEGIN).length - 1, 1); assert.equal(css.split(END).length - 1, 1);
  const lookEnd = css.indexOf(LOOK_END);
  assert.ok(lookEnd > end, 'the block ends before the look ends');
  // Round 20261215 Main: later lanes add their own marked V9 blocks after this one (the rule the other V9 block tests use).
  assert.equal(css.slice(end + END.length, lookEnd).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'only later V9 blocks sit between this block and EGD-DESIGN-VIRTUAL-END');
  assert.equal(css.slice(lookEnd + LOOK_END.length).trim(), '', 'nothing follows the look');
  assert.ok(block.split('\n').some(line => /^\/\* .*임시 이름/.test(line)), 'a comment line of its own says it is a place holder name');
});

test('the one rule: Desk-mode selector under the flag class, the four values CodeMirror itself uses for wrapped lines, and min-width: 0 for long unbroken words', () => {
  assert.equal(rules.length, 1, 'one rule');
  const [rule] = rules;
  assert.equal(rule.selectors.length, 1);
  assert.equal(rule.selectors[0], `${ROOT}${DESK_ONLY} .egdesk-file-code-editor .cm-content`);
  assert.deepEqual(rule.declarations, [['white-space', 'break-spaces'], ['word-break', 'break-word'], ['overflow-wrap', 'anywhere'], ['flex-shrink', '1'], ['min-width', '0']]);
  // flex-shrink: 1 is required (D5 measurement): .cm-content is flex-shrink: 0 by default, so white-space alone leaves the lines as wide as the longest one.
  assert.equal(decls(rule)['flex-shrink'], '1');
  // min-width: 0 (lane D5A measurement, package-lock.json in the isolated window): without it .cm-content cannot get narrower than its longest unbroken
  // word (a 95 character hash), which kept 396px of horizontal overflow; the PASSC rule's overflow-wrap: break-word on .cm-line breaks inside a narrow box.
  assert.equal(decls(rule)['min-width'], '0');
  assert.match(css, /\.egdesk-file-code-editor \.cm-content, \.cm-line\)|:is\(\.cm-content, \.cm-line\)/, 'the line-break rule of PASSC that min-width: 0 relies on is still there');
});

test('Focus view and the side dock are left out: the selector is the Desk-mode one of the scrollbar rule, and no rule of the block can match there', () => {
  const [rule] = rules;
  for (const piece of [':not(.egd-card-fullscreen-active)', ':not(.egd-card-fullscreen, .egd-side-dock-card)']) assert.ok(rule.selectors[0].includes(piece), piece);
  // The same Desk-mode pair is what DESKTAIL already uses to hide the native scrollbars only in the Desk (they come back in Focus view and the side dock).
  assert.ok(css.includes(`:root.egd-design-virtual${DESK_ONLY},`), 'the scrollbar rule keeps its Desk-mode definition');
  assert.doesNotMatch(bare, /white-space:\s*pre\b(?!-)/, 'the block never sets white-space: pre (that is CodeMirror\'s own value, which Focus view keeps)');
  assert.doesNotMatch(rule.selectors[0].replace(DESK_ONLY, ''), /egd-card-fullscreen|egd-side-dock-card|egd-card-focus-active/, 'no positive selector on the excluded states');
});

test('off: nothing outside the block names the class, the block holds no colour, no outline, no media, no !important', () => {
  assert.doesNotMatch(outside, /egd-desk-code-wrap/, 'the stylesheet names the class only inside the block');
  assert.equal(script.split('egd-desk-code-wrap').length - 1, 0, 'the screen script never names the class (the module does)');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|outline\s*:\s*none|!important|@media|@keyframes|@container|var\(--egd/, 'declarations of the block use plain keywords only');
  for (const rule of rules) for (const selector of rule.selectors) {
    assert.ok(selector.startsWith(`${ROOT}:not(`), `under the root class: ${selector.slice(0, 90)}`);
    // the same scope check the look's own tests use (egdesk-design-v9-detail-polish.test.mjs SCOPED)
    assert.match(selector, /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/);
  }
  assert.doesNotMatch(bare, /position\s*:|z-index|display\s*:|height\s*:|(?<!min-)width\s*:|max-width|margin|padding/, 'no box change, only the wrap values and min-width: 0');
});

test('CodeMirror: the four values are the ones its own wrapped lines get, and the editor setting is not touched', () => {
  const bundle = read('../overlay/resources/vendor/codemirror/codemirror.bundle.mjs');
  assert.ok(bundle.includes('".cm-lineWrapping":{whiteSpace_fallback:"pre-wrap",whiteSpace:"break-spaces",wordBreak:"break-word",overflowWrap:"anywhere",flexShrink:1}'));
  assert.match(bundle, /"\.cm-content":\{margin:0,flexGrow:2,flexShrink:0,display:"block",whiteSpace:"pre",wordWrap:"normal"/, 'the base lines do not shrink and do not wrap');
  assert.ok(bundle.includes('mustRefreshForWrapping'), 'CodeMirror re-reads white-space when it measures');
  // The language rule of the editor is as before: only markdown and plain text wrap by the editor setting.
  for (const [language, wrap] of [['markdown', true], [null, true], ['javascript', false], ['json', false], ['css', false], ['html', false], ['python', false]]) assert.equal(shouldSoftWrapLanguage(language), wrap, String(language));
  assert.equal(read('../overlay/resources/EGDeskCodeEditor.sys.mjs').includes('desk-code-wrap'), false);
  assert.equal(read('../overlay/resources/EGDeskFileView.sys.mjs').includes('DeskCodeWrap'), false);
});

test('module: only an explicit true turns it on; off never touches a root without the class', () => {
  assert.equal(DESK_CODE_WRAP_CLASS, 'egd-desk-code-wrap');
  assert.equal(DESK_CODE_WRAP_FULLSCREEN_CLASS, 'egd-card-fullscreen-active');
  assert.deepEqual(Object.keys(WrapModule).sort(), ['DESK_CODE_WRAP_CLASS', 'DESK_CODE_WRAP_FULLSCREEN_CLASS', 'applyDeskCodeWrap', 'deskCodeWrapOn', 'deskCodeWrapSignature']);
  for (const value of [undefined, null, false, 'on', 1, {}, 'true']) assert.equal(deskCodeWrapOn(value), false);
  assert.equal(deskCodeWrapOn(true), true);
  const touched = [], set = new Set();
  const root = { classList: { add: c => { touched.push(['add', c]); set.add(c); }, remove: c => { touched.push(['remove', c]); set.delete(c); }, contains: c => set.has(c) } };
  for (const value of [undefined, false, null, 'on']) assert.equal(applyDeskCodeWrap(root, value), false);
  assert.deepEqual(touched, [], 'off on a root that never had the class writes nothing');
  assert.equal(applyDeskCodeWrap(root, true), true); assert.equal(applyDeskCodeWrap(root, true), false);
  assert.equal(applyDeskCodeWrap(root, undefined), true); assert.equal(applyDeskCodeWrap(root, undefined), false);
  assert.deepEqual(touched, [['add', DESK_CODE_WRAP_CLASS], ['remove', DESK_CODE_WRAP_CLASS]]);
  assert.equal(applyDeskCodeWrap(null, true), false); assert.equal(applyDeskCodeWrap({}, true), false);
  assert.doesNotMatch(moduleText.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''), /\b(?:setTimeout|clearTimeout|fetch|window|document)\b/, 'system scope: no window globals');
});

test('wiring: the bridge key sits behind the flag, the screen applies it on both state reads, the engine check lists the flag', () => {
  const line = `...(process.env.EGDESK_DESIGN_DESK_CODE_WRAP === 'on' ? { designDeskCodeWrap: true } : {}),`;
  assert.ok(bridge.includes(line));
  assert.equal(bridge.split('EGDESK_DESIGN_DESK_CODE_WRAP').length - 1, 2, 'the comment and the condition');
  const spread = env => new Function('process', `return { ${line.replace(/,$/, '')} };`)({ env });
  assert.deepEqual(spread({}), {}, 'unset: no key');
  assert.deepEqual(spread({ EGDESK_DESIGN_DESK_CODE_WRAP: 'on' }), { designDeskCodeWrap: true });
  for (const value of ['off', '0', '1', 'true', 'ON', '', 'yes']) assert.deepEqual(spread({ EGDESK_DESIGN_DESK_CODE_WRAP: value }), {}, `${value}: off`);
  assert.equal(script.split('...bridgeDeskCodeWrapField(bridgeState),').length - 1, 2, 'first and later state reads');
  assert.equal(script.split('EGDeskDeskCodeWrap.sys.mjs').length - 1, 1);
  assert.match(script, /DeskCodeWrap\?\.applyDeskCodeWrap\?\.\(document\.documentElement, bridgeState\?\.capabilities\?\.designDeskCodeWrap\)/);
  assert.equal(script.match(/(?<![A-Za-z])DeskCodeWrap\?\./g).length, 1, 'the only read of the module in the screen is the class switch');
  assert.ok(script.indexOf('let DeskCodeWrap = null;') > 0 && script.indexOf('let DeskCodeWrap = null;') < script.indexOf('function bridgeDeskCodeWrapField'), 'declared before the function that reads it');
  assert.match(read('../helper/egdesk-real-engine-check.mjs'), /'EGDESK_DESIGN_DESK_CODE_WRAP'/);
  assert.match(read('./egdesk-round-m-off-path.test.mjs'), /'designDeskCodeWrap'/);
  assert.match(read('./egdesk-design-v9-detail-polish.test.mjs'), /EXTRA_STRIP_BLOCK_NAMES = \[[^\]]*'DESKCODEWRAP'[^\]]*\]/);
});

test('signature: the flag class and Focus view / maximized decide it; nothing else on the root counts', () => {
  const make = names => ({ classList: { contains: c => names.has(c) } });
  assert.equal(deskCodeWrapSignature(make(new Set())), 'false|false');
  assert.equal(deskCodeWrapSignature(make(new Set([DESK_CODE_WRAP_CLASS]))), 'true|false');
  assert.equal(deskCodeWrapSignature(make(new Set([DESK_CODE_WRAP_CLASS, DESK_CODE_WRAP_FULLSCREEN_CLASS]))), 'true|true');
  assert.equal(deskCodeWrapSignature(make(new Set(['egd-card-focus-active', 'egd-design-virtual']))), 'false|false', 'other root classes do not change it');
  assert.equal(deskCodeWrapSignature(null), 'false|false'); assert.equal(deskCodeWrapSignature({}), 'false|false');
});

// The screen script cannot be loaded here, so the one block that asks open editors to measure again is cut out of it and run with fakes.
const blockStart = script.indexOf('  let deskCodeWrapObserver = null, deskCodeWrapSignature = null;');
const fnStart = script.indexOf('  function bridgeDeskCodeWrapField(bridgeState) {');
const blockEnd = script.indexOf('    return {};\n  }\n', fnStart) + '    return {};\n  }\n'.length;
const blockSource = script.slice(blockStart, blockEnd);

function screenHarness({ editors = 2 } = {}) {
  const classes = new Set();
  const root = { classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) } };
  const measured = []; let imports = 0, observerCallback = null, observed = null, observers = 0;
  const hosts = Array.from({ length: editors }, (_, index) => ({ view: { requestMeasure: () => measured.push(index) } }));
  class FakeObserver { constructor(callback) { observerCallback = callback; observers += 1; } observe(element, options) { observed = [element, options]; } }
  const document = { documentElement: root, querySelectorAll: selector => (selector === '.egdesk-file-code-editor .cm-editor' ? hosts : []) };
  const ChromeUtils = { importESModule: (url, options) => { imports += 1; assert.equal(url, 'chrome://userchrome/content/vendor/codemirror/codemirror.bundle.mjs'); assert.deepEqual(options, { global: 'current' }); return { EditorView: { findFromDOM: host => host.view } }; } };
  const api = new Function('DeskCodeWrap', 'document', 'ChromeUtils', 'MutationObserver', `${blockSource}\nreturn { bridgeDeskCodeWrapField };`)(WrapModule, document, ChromeUtils, FakeObserver);
  return { api, root, classes, measured, fire: () => observerCallback(), get imports() { return imports; }, get observers() { return observers; }, get observed() { return observed; } };
}

test('screen, off: no capability, false, or an older bridge touches nothing (no class, no observer, no measure, no import of the editor bundle)', () => {
  const h = screenHarness();
  for (const state of [undefined, null, {}, { capabilities: {} }, { capabilities: { designDeskCodeWrap: false } }, { capabilities: { designDeskCodeWrap: 'on' } }]) assert.deepEqual(h.api.bridgeDeskCodeWrapField(state), {});
  assert.equal(h.classes.size, 0); assert.equal(h.observers, 0); assert.deepEqual(h.measured, []); assert.equal(h.imports, 0);
});

test('screen, on: the class goes on once, the open editors measure once more, and later flips of Focus view measure them again', () => {
  const h = screenHarness();
  assert.deepEqual(h.api.bridgeDeskCodeWrapField({ capabilities: { designDeskCodeWrap: true } }), {});
  assert.deepEqual([...h.classes], [DESK_CODE_WRAP_CLASS]);
  assert.equal(h.observers, 1);
  assert.deepEqual(h.observed, [h.root, { attributes: true, attributeFilter: ['class'] }], 'only the class attribute of the root');
  assert.deepEqual(h.measured, [0, 1], 'every open editor, once');
  h.api.bridgeDeskCodeWrapField({ capabilities: { designDeskCodeWrap: true } });
  assert.equal(h.observers, 1, 'a second state read with the same value changes nothing'); assert.deepEqual(h.measured, [0, 1]);
  h.fire(); assert.deepEqual(h.measured, [0, 1], 'no change of the two states: no measure');
  h.root.classList.add('egd-card-focus-active'); h.fire(); assert.deepEqual(h.measured, [0, 1], 'an unrelated root class does not count');
  h.root.classList.add(DESK_CODE_WRAP_FULLSCREEN_CLASS); h.fire(); assert.deepEqual(h.measured, [0, 1, 0, 1], 'Focus view entered');
  h.fire(); assert.deepEqual(h.measured, [0, 1, 0, 1], 'same state again');
  h.root.classList.remove(DESK_CODE_WRAP_FULLSCREEN_CLASS); h.fire(); assert.deepEqual(h.measured, [0, 1, 0, 1, 0, 1], 'Focus view left');
  h.api.bridgeDeskCodeWrapField({ capabilities: {} });
  assert.equal(h.classes.has(DESK_CODE_WRAP_CLASS), false, 'the flag going away takes the class off');
  assert.deepEqual(h.measured, [0, 1, 0, 1, 0, 1, 0, 1], 'and the editors measure the unwrapped look again');
  assert.equal(h.imports, 4);
});

test('screen, on, no editor open: the bundle is not imported and nothing is measured', () => {
  const h = screenHarness({ editors: 0 });
  h.api.bridgeDeskCodeWrapField({ capabilities: { designDeskCodeWrap: true } });
  h.root.classList.add(DESK_CODE_WRAP_FULLSCREEN_CLASS); h.fire();
  assert.equal(h.imports, 0); assert.deepEqual(h.measured, []);
});

test('screen: the observer is made only after the class went on, and only reads the root class attribute', () => {
  assert.ok(blockStart > 0 && fnStart > blockStart && blockEnd > fnStart, 'block found');
  assert.ok(blockSource.indexOf('!== true) return {};') > 0 && blockSource.indexOf('!== true) return {};') < blockSource.indexOf('new MutationObserver'), 'off returns before any observer');
  assert.equal(blockSource.split('new MutationObserver').length - 1, 1);
  assert.equal(blockSource.split("attributeFilter: ['class']").length - 1, 1);
  assert.equal(script.split('deskCodeWrapRemeasure').length - 1, 3, 'defined once, called from the flip and from the observer');
  assert.equal(script.split("findFromDOM(host)?.requestMeasure()").length - 1, 1);
});
