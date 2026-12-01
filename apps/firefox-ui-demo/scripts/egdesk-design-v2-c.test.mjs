// Round m (L191), v2 lane C of the 'virtual' look: app chrome (top bar, left rail, zoom group, tool bar, menus, minimap,
// Board area, Settings window). Holds: the lane stays inside its markers and under the root class; it only paints (no box
// size, position or display change); it adds no blur; text and icon contrast on the nearly solid glass and on the top bar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  compositeOver, contrastRatio, readCssRules, readRootProperties, resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BEGIN = '/* EGD-DESIGN-V2-C-BEGIN', END = '/* EGD-DESIGN-V2-C-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const lane = css.slice(begin, end + END.length);
const laneNoComments = lane.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(lane);
const lookBegin = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='), lookEnd = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
const lookRules = readCssRules(css.slice(lookBegin, lookEnd));
const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;

test('lane C is one marked block inside the look', () => {
  assert.ok(begin > lookBegin && end > begin && end < lookEnd);
  assert.equal(css.indexOf(BEGIN, begin + 1), -1);
  assert.ok(rules.length >= 30, `rules: ${rules.length}`);
  assert.doesNotMatch(css.slice(0, lookBegin), /egdv-c-/, 'nothing before the look names a lane C token');
});

test('every rule is under the root class and declares only egdv-c tokens', () => {
  for (const rule of rules) for (const selector of rule.selectors) assert.match(selector, SCOPED, selector);
  for (const m of laneNoComments.matchAll(/(--[\w-]+)\s*:/g)) assert.match(m[1], /^--egdv-c-/, m[1]);
  assert.doesNotMatch(laneNoComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no colour literal');
  assert.doesNotMatch(laneNoComments, /prefers-color-scheme|data-egd-theme/);
});

test('paint only: no property that moves, sizes or removes a box', () => {
  const ALLOWED = /^(?:--egdv-c-[\w-]+|background|border-color|border-bottom-color|border-radius|box-shadow|color|transition)$/;
  for (const rule of rules) for (const [name] of rule.declarations) assert.match(name, ALLOWED, `${rule.selectors[0]} sets ${name}`);
  assert.doesNotMatch(laneNoComments, /!important/);
});

test('lane C stays out of the card lanes', () => {
  for (const rule of rules) for (const selector of rule.selectors) {
    assert.doesNotMatch(selector, /\.egd-(?:canvas-card|card-|chat-card|codex-|browser-card|terminal-|memo-|file-card|ontology-)/, selector);
  }
  // The resource readout also lives in a full-screen Browser head; only the top bar copy is restyled.
  for (const rule of rules) for (const selector of rule.selectors) {
    if (/egd-resource-(?:gadget|ring|button)/.test(selector)) assert.match(selector, /#egd-desk-rail /, selector);
  }
});

test('no new blur: lane C adds no backdrop-filter and no filter; the glass of the look is nearly solid', () => {
  for (const rule of rules) for (const [name] of rule.declarations) assert.doesNotMatch(name, /filter/, rule.selectors[0]);
  const blurred = lookRules.filter(rule => rule.declarations.some(([name, value]) => /backdrop-filter$/.test(name) && value !== 'none'));
  assert.equal(blurred.length, 1);
  const base = lookRules.find(r => r.selectors.length === 1 && r.selectors[0] === ':root.egd-design-virtual' && !r.media.length);
  const glass = Object.fromEntries(base.declarations)['--egdv-glass'];
  // v3 lane T (L197): the chrome face is solid. In the real window a blur did not soften remote page content, so 94% still let page text read through.
  assert.equal(glass, "var(--egd-surface-elevated)", `glass ${glass}`);
});

test('focus marks are kept: no outline is touched; the search pill only gains its shade away from focus', () => {
  for (const rule of rules) for (const [name] of rule.declarations) assert.doesNotMatch(name, /^outline/, rule.selectors[0]);
  assert.ok(rules.some(r => r.selectors.includes(':root.egd-design-virtual .egd-rail-search:not(:focus-within, .egd-rail-search-open)')));
  assert.ok(!rules.some(r => r.selectors.some(s => /:focus(?:-visible)?(?![-\w])/.test(s))), 'no rule restyles a focused control');
});

test('settings of the person: contrast, forced colours, reduced transparency and motion', () => {
  const strict = rules.filter(r => r.media.some(m => /prefers-contrast: more/.test(m) && /forced-colors: active/.test(m) && /prefers-reduced-transparency: reduce/.test(m)));
  const tokens = Object.fromEntries(strict.find(r => r.selectors[0] === ':root.egd-design-virtual').declarations);
  assert.equal(tokens['--egdv-c-ink-quiet'], 'var(--egd-on-surface-variant)');
  assert.equal(tokens['--egdv-c-shelf-top'], 'var(--egd-topbar)');
  const region = rules.find(r => r.selectors.includes(':root.egd-design-virtual .egd-board-region[data-active="true"]'));
  assert.deepEqual(region.media, ['(prefers-contrast: no-preference)'], 'with more contrast the Board keeps its solid line');
  assert.ok(rules.some(r => r.selectors[0].startsWith(':root.egd-design-virtual[data-egd-motion="reduce"]')));
  assert.ok(!rules.some(r => r.media.includes('(prefers-reduced-motion: reduce)')), 'the shared reduced-motion rule of the first pass covers the lane');
  // Every transition of the lane is on an element (the shared rule cannot reach a pseudo-element).
  for (const rule of rules) if (rule.declarations.some(([n]) => n === 'transition')) for (const s of rule.selectors) assert.doesNotMatch(s, /::/, s);
  for (const m of laneNoComments.matchAll(/transition:\s*([^;]+);/g)) assert.doesNotMatch(m[1], /\b(?:all|width|height|transform|margin|padding|top|left|right|bottom)\b/, m[1]);
});

test('icon order in the top bar and tool bar', () => {
  const decl = selector => { const r = rules.find(x => x.selectors.includes(selector) && !x.media.length); assert.ok(r, selector); return Object.fromEntries(r.declarations); };
  assert.equal(decl(':root.egd-design-virtual .egd-rail-icon').color, 'var(--egdv-c-ink-quiet)');
  assert.equal(decl(':root.egd-design-virtual .egd-rail-icon:not(.egd-rail-save-btn, .egd-rail-restore-btn, .egd-rail-close-agenda-btn, .egd-rail-notice-btn, #egd-recovery-open)').color, 'var(--egd-on-surface)');
  assert.equal(decl(':root.egd-design-virtual .egd-rail-icon.egd-rail-save-btn').background, 'var(--egd-primary-container)');
  assert.equal(decl(':root.egd-design-virtual .egd-dock-btn:not([aria-disabled="true"])').color, 'var(--egd-on-surface)', 'a disabled tool keeps its own quiet look');
  const gadget = decl(':root.egd-design-virtual #egd-desk-rail .egd-resource-gadget');
  assert.equal(gadget.background, 'var(--egdv-well)');
  assert.equal(gadget['box-shadow'], 'var(--egdv-c-well-shade)', 'status sits in a well, not on a raised box');
});

function props(scheme) {
  const out = { ...readRootProperties(css, { scheme }) };
  for (const rule of lookRules) {
    if (rule.selectors.length === 1 && rule.selectors[0] === ':root.egd-design-virtual' && !rule.media.length) {
      for (const [name, value] of rule.declarations) if (name.startsWith('--')) out[name] = value;
    }
  }
  return out;
}
const BLACK = { r: 0, g: 0, b: 0, a: 1 }, WHITE = { r: 255, g: 255, b: 255, a: 1 };
for (const scheme of ['light', 'dark']) {
  test(`contrast on the chrome (${scheme})`, () => {
    const p = props(scheme);
    const color = name => { const c = resolveColor(`var(${name})`, p); assert.ok(c, `${name} resolves`); return c; };
    const report = [];
    const need = (label, ratio, min) => { report.push(`${label} ${ratio.toFixed(2)}`); assert.ok(ratio >= min, `${scheme} ${label}: ${ratio.toFixed(2)} < ${min}`); };
    // Glass (tool bar, left rail, zoom group, minimap) over a black or a white page: words 4.5:1, icons too (they are now full ink).
    for (const behind of [BLACK, WHITE]) {
      const glass = compositeOver(color('--egdv-glass'), behind), on = behind.r ? 'white' : 'black';
      need(`ink on glass over ${on}`, contrastRatio(color('--egd-on-surface'), glass), 4.5);
      need(`quiet ink on glass over ${on}`, contrastRatio(color('--egd-on-surface-variant'), glass), 4.5);
      const key = compositeOver(color('--egd-primary-container'), glass);
      need(`ink on the chosen key over ${on}`, contrastRatio(color('--egd-on-surface'), key), 4.5);
    }
    // Top bar shelf (opaque): words 4.5:1 on both ends of its gradient; secondary icons (non-text) 3:1.
    for (const shelf of ['--egd-topbar', '--egdv-c-shelf-top']) {
      need(`ink on ${shelf}`, contrastRatio(color('--egd-on-surface'), color(shelf)), 4.5);
      need(`record text on ${shelf}`, contrastRatio(color('--egd-on-surface-variant'), color(shelf)), 4.5);
      need(`secondary icon on ${shelf}`, contrastRatio(color('--egdv-c-ink-quiet'), color(shelf)), 3);
    }
    need('save icon on its lit key', contrastRatio(color('--egd-on-surface'), color('--egd-primary-container')), 4.5);
    // Status strip: ring fill against the well (non-text 3:1); the shortcut hint text on its chip inside the search well.
    need('status ring on the well', contrastRatio(color('--egdv-c-status'), color('--egdv-well')), 3);
    // The shortcut hint has no fill of its own, so its text is judged on the search well.
    assert.equal(Object.fromEntries(rules.find(r => r.selectors.includes(':root.egd-design-virtual .egd-rail-kbd')).declarations).background, 'transparent');
    need('shortcut hint on the search well', contrastRatio(color('--egd-on-surface-variant'), color('--egdv-well')), 4.5);
    if (process.env.EGD_PRINT_CONTRAST) console.log(scheme, report.join(' | '));
  });
}
