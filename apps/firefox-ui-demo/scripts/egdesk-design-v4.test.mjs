// Round m design fourth pass (L203). Holds: (1) the v4 CSS block is one marked block right before the end of the look,
// scoped to the root class, paint only, without colour literals; (2) only the address words of a resting browser card get
// a stronger ink (3:1 or more), lane A1's other resting inks are untouched; (3) the Terminal frame page changes only while
// the host root carries egd-design-virtual: without the class the page writes exactly what it wrote before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const read = name => readFileSync(new URL(`../overlay/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = read('CSS/eg-desk-surface.uc.css');
const html = read('resources/terminal.html');
const initializer = read('resources/egdesk-terminal-init.js');

const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V4-BEGIN', END = '/* EGD-DESIGN-V4-END */';
const A1_BEGIN = '/* EGD-DESIGN-V3-A1-BEGIN', A1_END = '/* EGD-DESIGN-V3-A1-END */', A2_END = '/* EGD-DESIGN-V3-A2-END */';
const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const a1Rules = readCssRules(css.slice(css.indexOf(A1_BEGIN), css.indexOf(A1_END)));
const REST = ':not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within)';
const URL_REST = `:root.egd-design-virtual .egd-browser-card${REST} .egd-card-url:not(:focus)`;

// Specificity of a selector as [ids, classes, types]; :is() / :not() take their heaviest argument, :where() weighs nothing.
function specificity(selector) {
  const total = [0, 0, 0];
  const add = s => { total[0] += s[0]; total[1] += s[1]; total[2] += s[2]; };
  let i = 0;
  const splitTop = text => { const parts = []; let depth = 0, start = 0; for (let k = 0; k < text.length; k++) { const c = text[k]; if (c === '(') depth++; else if (c === ')') depth--; else if (c === ',' && !depth) { parts.push(text.slice(start, k)); start = k + 1; } } parts.push(text.slice(start)); return parts; };
  while (i < selector.length) {
    const rest = selector.slice(i);
    let m;
    if ((m = /^#[\w-]+/.exec(rest))) { add([1, 0, 0]); i += m[0].length; }
    else if ((m = /^\.[\w-]+/.exec(rest))) { add([0, 1, 0]); i += m[0].length; }
    else if ((m = /^\[[^\]]*\]/.exec(rest))) { add([0, 1, 0]); i += m[0].length; }
    else if ((m = /^:(is|not|where)\(/.exec(rest))) {
      let depth = 1, k = i + m[0].length; const from = k;
      while (depth) { if (selector[k] === '(') depth++; else if (selector[k] === ')') depth--; k++; }
      if (m[1] !== 'where') add(splitTop(selector.slice(from, k - 1)).map(specificity).sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])[0]);
      i = k;
    }
    else if ((m = /^:[\w-]+/.exec(rest))) { add([0, 1, 0]); i += m[0].length; }
    else if ((m = /^[a-zA-Z][\w-]*/.exec(rest))) { add([0, 0, 1]); i += m[0].length; }
    else i++;
  }
  return total;
}

test('v4 is one marked block, the last one inside the look', () => {
  assert.ok(lookBegin > 0 && begin > css.indexOf(A2_END) && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  assert.ok(begin > css.indexOf(A2_END) && end + END.length <= lookEnd, 'the block sits after lane A2 and before the end of the look (v6 follows it)');
  assert.ok(rules.length >= 3, `the block has rules (${rules.length})`);
});

test('off is unchanged: v4 names appear nowhere outside the block and nothing before the look knows the look', () => {
  const outside = css.slice(0, begin) + css.slice(end + END.length);
  assert.doesNotMatch(outside, /--egdv-v4-|EGD-DESIGN-V4/);
  assert.doesNotMatch(css.slice(0, lookBegin), /egd-design-virtual|egdv-/);
});

test('every v4 rule is scoped to the root class, paints only, and leans on no other lane', () => {
  const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;
  const PAINT = new Set(['color', 'background', 'border-color', 'border-radius']);
  for (const rule of rules) {
    for (const selector of rule.selectors) assert.match(selector, SCOPED, `unscoped selector: ${selector}`);
    for (const [name] of rule.declarations) {
      if (name.startsWith('--')) assert.match(name, /^--egdv-v4-[\w-]+$/, `token ${name}`);
      else assert.ok(PAINT.has(name), `${rule.selectors[0]} sets ${name}`);
    }
  }
  // Besides its own tokens the block reads only the first pass's pill radius.
  for (const name of noComments.match(/--egdv-[\w-]+/g)) assert.match(name, /^--egdv-(?:v4-[\w-]+|radius-pill)$/, `token ${name}`);
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i, 'no colour literal');
  assert.doesNotMatch(noComments, /prefers-color-scheme|data-egd-theme/, 'no scheme block');
  assert.doesNotMatch(noComments, /(?<![\w-])(?:display|visibility|backdrop-filter|filter|clip-path|width|height|margin|padding|inset|top|left|right|bottom|font-size|font|line-height|transform|content|position|flex|gap|opacity|transition|animation|outline)\s*:/, 'no layout, hiding, blur, motion or outline');
  assert.deepEqual(rules.flatMap(r => r.selectors).filter(s => /::/.test(s)), [], 'no pseudo-element');
  assert.doesNotMatch(noComments, /@(?!media\b)[\w-]+/, 'media queries only');
  assert.doesNotMatch(noComments, /!important/);
});

test('only the address words of a resting browser card are raised; it wakes exactly like lane A1', () => {
  const coloured = rules.filter(r => r.declarations.some(([name]) => name === 'color'));
  assert.deepEqual(coloured.map(r => r.selectors), [[URL_REST]]);
  assert.deepEqual(coloured[0].declarations, [['color', 'var(--egdv-v4-url-rest)']]);
  assert.equal(coloured[0].media.length, 0);
  // Lane A1's resting rule for the same words: same weight, earlier in the sheet, so the later v4 rule wins.
  const a1 = a1Rules.find(r => r.selectors.some(s => s.includes('.egd-card-url:not(:focus)')) && r.declarations.some(([n, v]) => n === 'color' && v === 'var(--egdv-a1-text-rest)'));
  assert.ok(a1, "lane A1's resting address rule is still there");
  assert.deepEqual(specificity(URL_REST), specificity(a1.selectors[0]));
  assert.ok(begin > css.indexOf(A1_END));
  // Lane A1's own resting values are not redeclared anywhere after its block (icons, dots, other words stay).
  assert.doesNotMatch(css.slice(css.indexOf(A1_END)), /--egdv-a1-/);
  // The address field keeps its focus mark: the rule does not apply to a focused field, and the card wakes on pointer,
  // focused card, full screen and keyboard focus inside.
  assert.ok(URL_REST.includes(REST) && URL_REST.endsWith('.egd-card-url:not(:focus)'));
  // The colour change of the address is already eased by lane A1 and switched off with reduced motion there.
  assert.ok(a1Rules.some(r => r.selectors[0].includes('.egd-card-url') && r.declarations.some(([n]) => n === 'transition')));
  assert.ok(a1Rules.some(r => r.selectors[0].startsWith(':root.egd-design-virtual[data-egd-motion="reduce"]') && r.selectors[0].includes('.egd-card-url')));
});

function lookProps(scheme, contrast = 'no-preference') {
  const props = { ...readRootProperties(css, { scheme, contrast }) };
  for (const rule of readCssRules(css.slice(lookBegin, lookEnd))) {
    if (rule.selectors.length !== 1 || rule.selectors[0] !== ':root.egd-design-virtual') continue;
    const more = rule.media.some(m => m.includes('prefers-contrast: more'));
    if (rule.media.length && !(more && contrast === 'more')) continue;
    for (const [name, value] of rule.declarations) if (name.startsWith('--')) props[name] = value;
  }
  return props;
}

for (const scheme of ['light', 'dark']) {
  test(`contrast: the resting address reads at 3:1 or more, the resting icon stays where lane A1 put it (${scheme})`, () => {
    const props = lookProps(scheme);
    const color = expression => { const c = resolveColor(expression, props); assert.ok(c, `${expression} resolves`); return c; };
    const paper = color('var(--egd-surface-elevated)');
    const url = contrastRatio(color('var(--egdv-v4-url-rest)'), paper);
    const awake = contrastRatio(color('var(--egd-on-surface-variant)'), paper);
    const a1Words = contrastRatio(color('var(--egdv-a1-text-rest)'), paper);
    const a1Icon = contrastRatio(color('var(--egdv-a1-icon-rest)'), paper);
    assert.ok(url >= 3, `${scheme} resting address ${url.toFixed(2)}`);
    assert.ok(url > a1Words && url < awake, `${scheme}: above lane A1's resting words (${a1Words.toFixed(2)}), below the awake ink (${awake.toFixed(2)})`);
    assert.ok(a1Icon < url, 'the resting icon is still quieter than the address');
    assert.equal(props['--egdv-a1-icon-rest'], 'color-mix(in srgb, var(--egd-on-surface-variant) 50%, var(--egd-surface-elevated))');
    assert.equal(props['--egdv-a1-dot-rest'], 'color-mix(in srgb, var(--egd-on-surface-variant) 20%, var(--egd-surface-elevated))');
    assert.equal(props['--egdv-v4-url-rest'], 'color-mix(in srgb, var(--egd-on-surface-variant) 80%, var(--egd-surface-elevated))');
  });
}

test('more contrast and forced colours: the address rests in the full quiet ink', () => {
  const rule = rules.find(r => r.media.length);
  assert.ok(rule.media.some(m => m.includes('prefers-contrast: more')) && rule.media.some(m => m.includes('forced-colors: active')));
  assert.deepEqual(rule.selectors, [':root.egd-design-virtual']);
  assert.deepEqual(rule.declarations, [['--egdv-v4-url-rest', 'var(--egd-on-surface-variant)'], ['--egdv-v4-edge', 'var(--egd-outline)']]);
  // Every outline v4 removes goes through the one edge token, so it comes back here.
  for (const r of rules) for (const [name, value] of r.declarations) if (name === 'border-color') assert.equal(value, 'var(--egdv-v4-edge)', r.selectors[0]);
  assert.deepEqual(rules.filter(r => r.media.length).length, 1);
});

// ---- top search panel ----
const SEARCH = ':root.egd-design-virtual #egd-rail-search-results ';
const searchRule = selector => { const rule = rules.find(r => r.selectors.length === 1 && r.selectors[0] === SEARCH + selector && !r.media.length); assert.ok(rule, selector); return Object.fromEntries(rule.declarations); };

test('search panel: scope chips, more and the empty action are borderless tonal pills; the chosen scope and focus marks stay', () => {
  assert.deepEqual(searchRule('.egd-rail-search-scope:not([aria-pressed="true"])'), { 'border-color': 'var(--egdv-v4-edge)', background: 'var(--egdv-v4-tone)' });
  assert.deepEqual(searchRule('.egd-rail-search-scope:not([aria-pressed="true"]):hover'), { background: 'var(--egdv-v4-tone-hover)' });
  assert.deepEqual(searchRule(':is(.egd-rail-search-more, .egd-rail-search-empty-action)'), { 'border-color': 'var(--egdv-v4-edge)', 'border-radius': 'var(--egdv-radius-pill)', background: 'var(--egdv-v4-tone)' });
  assert.deepEqual(searchRule(':is(.egd-rail-search-more, .egd-rail-search-empty-action):hover'), { background: 'var(--egdv-v4-tone-hover)' });
  // No v4 rule can match the chosen scope or a keyboard-focus state, and none sets an outline (checked above).
  for (const r of rules) for (const s of r.selectors) {
    if (s.includes('.egd-rail-search-scope')) assert.ok(s.includes(':not([aria-pressed="true"])'), s);
    assert.doesNotMatch(s, /:focus-visible/, s);
  }
  // The rules before the look that keep those marks are still there.
  const before = css.slice(0, lookBegin);
  assert.match(before, /#egd-rail-search-results \.egd-rail-search-scope\[aria-pressed="true"\] \{\n  background: var\(--egd-primary-container\);\n  border-color: var\(--egd-focus-border\);/);
  assert.match(before, /#egd-rail-search-results \.egd-rail-search-scope:focus-visible,\n#egd-rail-search-results \.egd-rail-search-empty-action:focus-visible,\n#egd-rail-search-results \.egd-rail-search-more:focus-visible \{\n  outline: var\(--egd-focus-outline\);/);
  assert.match(before, /#egd-rail-search-results \{[^}]*background: var\(--egd-surface-elevated\);/, 'the panel face the tones sit on');
});

for (const scheme of ['light', 'dark']) {
  test(`contrast: words on the search panel's tonal pills (${scheme})`, () => {
    const props = lookProps(scheme);
    const color = expression => { const c = resolveColor(expression, props); assert.ok(c, `${expression} resolves`); return c; };
    const panel = color('var(--egd-surface-elevated)');
    for (const tone of ['--egdv-v4-tone', '--egdv-v4-tone-hover']) {
      // scope chip: quiet ink at rest, full ink under the pointer; more / empty action: primary.
      for (const ink of ['--egd-on-surface-variant', '--egd-on-surface', '--egd-primary']) {
        const ratio = contrastRatio(color(`var(${ink})`), color(`var(${tone})`), panel);
        assert.ok(ratio >= 4.5, `${scheme} ${ink} on ${tone}: ${ratio.toFixed(2)}`);
      }
    }
  });
}

// ---- the Terminal frame page ----
const FRAME_BEGIN = '/* EGD-DESIGN-V4-FRAME-BEGIN', FRAME_END = '/* EGD-DESIGN-V4-FRAME-END */';
const frameBegin = html.indexOf(FRAME_BEGIN), frameEnd = html.indexOf(FRAME_END);
const frameBlock = html.slice(frameBegin, frameEnd + FRAME_END.length);
const frameRules = readCssRules(frameBlock);

test('terminal.html: the look is one marked block of rules that match only under the mirrored root class', () => {
  assert.ok(frameBegin > html.indexOf('<style>') && frameEnd > frameBegin && html.indexOf('</style>') > frameEnd);
  assert.equal(html.indexOf(FRAME_BEGIN, frameBegin + 1), -1);
  // Round n (lane TERM): the later marked frame blocks of the canonical look (EGD-DESIGN-V9-*-FRAME, each with the blank line before it) are held by their own tests.
  const outside = (html.slice(0, frameBegin) + html.slice(frameEnd + FRAME_END.length)).replace(/\n[ \t]*\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-FRAME-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-FRAME-END \*\/\n/g, '');
  assert.doesNotMatch(outside, /egd-design-virtual|egdv-|EGD-DESIGN/, 'the page outside the block does not know the look');
  assert.equal(frameRules.length, 3);
  for (const rule of frameRules) {
    assert.equal(rule.media.length, 0);
    for (const selector of rule.selectors) assert.match(selector, /^:root\.egd-design-virtual #terminal-toolbar :is\(select, button\)/, selector);
    for (const [name] of rule.declarations) assert.ok(['border-radius', 'background'].includes(name), `${rule.selectors[0]} sets ${name}`);
  }
  assert.deepEqual(frameRules[0].declarations, [['border-radius', '999px']]);
  const frameNoComments = frameBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(frameNoComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no colour literal');
  assert.doesNotMatch(frameNoComments, /outline|backdrop-filter|filter|transition|animation|!important/, 'no focus, blur or motion change');
  // Only an enabled control answers the pointer.
  for (const rule of frameRules.slice(1)) assert.match(rule.selectors[0], /:not\(:disabled\):(?:hover|active)$/);
  // The page's own rules are what they were: the control box, its 4px corner and its edge stay for the look being off.
  assert.match(outside, /#terminal-toolbar select, #terminal-toolbar button \{\n      color: inherit; background: var\(--egd-terminal-control\); border: 1px solid var\(--egd-terminal-control-line\);\n      border-radius: 4px; padding: 3px 6px; font: inherit;\n    \}/);
  assert.match(outside, /border-bottom: 1px solid var\(--egd-terminal-line\);/);
  // The class is never written in the markup: only the initializer may add it.
  assert.doesNotMatch(html.slice(html.indexOf('</style>')), /egd-design-virtual/);
});

const frameCode = initializer.slice(initializer.indexOf('  const TERMINAL_TOKENS ='), initializer.indexOf('  // ---- xterm.js setup ----'));

function frameFixture({ hostClasses = [], hostValues = {}, observer = true } = {}) {
  const log = [];
  const classes = new Set(hostClasses);
  const hostRoot = { classList: { contains: name => classes.has(name) } };
  const frame = { ownerDocument: { documentElement: hostRoot } };
  const pageClasses = new Set();
  const document = { documentElement: {
    style: { setProperty: (name, value) => log.push(['set', name, value]), removeProperty: name => log.push(['remove', name]) },
    classList: { toggle: (name, on) => { log.push(['class', name, on]); if (on) pageClasses.add(name); else pageClasses.delete(name); } },
  } };
  const observers = [], listeners = [];
  class MutationObserver {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
    disconnect() { this.disconnected = true; }
  }
  const window = { frameElement: frame, parent: { getComputedStyle: () => ({ getPropertyValue: name => hostValues[name] || '' }) },
    addEventListener: (type, handler, options) => listeners.push({ type, handler, options }) };
  if (observer) window.MutationObserver = MutationObserver;
  const run = () => compileFunction(`${frameCode}\nreturn hostTokens;`, ['window', 'document'])(window, document);
  return { log, classes, pageClasses, observers, listeners, window, document, hostRoot, run };
}

const HOST = { '--egd-terminal-bg': '#262925', '--egd-terminal-ink': '#EDECE7', '--egd-terminal-muted': '#B5B9AE',
  '--egd-terminal-line': '#41463F', '--egd-terminal-control': '#363934', '--egd-terminal-control-line': '#4A4E47' };
const LOOK = { '--egdv-a2-frame-line': 'color-mix(in srgb, #EDECE7 6%, #262925)', '--egdv-a2-frame-control': 'color-mix(in srgb, #EDECE7 8%, #262925)',
  '--egdv-a2-frame-control-line': 'color-mix(in srgb, #EDECE7 8%, #262925)' };
const BASE_WRITES = Object.entries(HOST).map(([name, value]) => ['set', name, value]);

test('frame, look off: the page writes exactly the six host values, even when the look values are present on the host', () => {
  // The base copy alone (the code as it was before v4: everything up to the v4 header) is the reference.
  const baseCode = frameCode.slice(0, frameCode.indexOf('  // ---- Virtual look (design v4) ----'));
  assert.ok(baseCode.length > 0 && baseCode.length < frameCode.length);
  const ref = [];
  compileFunction(`${baseCode}\nreturn hostTokens;`, ['window', 'document'])(
    { frameElement: {}, parent: { getComputedStyle: () => ({ getPropertyValue: name => HOST[name] || '' }) } },
    { documentElement: { style: { setProperty: (name, value) => ref.push(['set', name, value]) } } });
  assert.deepEqual(ref, BASE_WRITES);
  for (const hostValues of [HOST, { ...HOST, ...LOOK }]) {
    const h = frameFixture({ hostValues });
    assert.deepEqual({ ...h.run() }, { bg: '#262925', ink: '#EDECE7', muted: '#B5B9AE', line: '#41463F', control: '#363934', 'control-line': '#4A4E47' });
    assert.deepEqual(h.log, ref, 'same writes, same order, no class, nothing removed');
    assert.equal(h.pageClasses.size, 0);
  }
  // Host class changes that are not the look (pan mode and the like) write nothing either.
  const h = frameFixture({ hostValues: { ...HOST, ...LOOK }, hostClasses: ['egd-pan-ready'] });
  h.run(); h.classes.add('egd-other'); h.observers[0].callback();
  assert.deepEqual(h.log, ref);
});

test('frame, look on: the three prepared values replace line / control / control-line and the class is mirrored', () => {
  const h = frameFixture({ hostClasses: ['egd-design-virtual'], hostValues: { ...HOST, ...LOOK } });
  h.run();
  assert.deepEqual(h.log, [...BASE_WRITES,
    ['set', '--egd-terminal-line', LOOK['--egdv-a2-frame-line']],
    ['set', '--egd-terminal-control', LOOK['--egdv-a2-frame-control']],
    ['set', '--egd-terminal-control-line', LOOK['--egdv-a2-frame-control-line']],
    ['class', 'egd-design-virtual', true]]);
  // bg, ink and muted are never touched by the look, so xterm's own colours stay.
  assert.equal(h.log.slice(BASE_WRITES.length).some(([, name]) => /-(?:bg|ink|muted)$/.test(name)), false);
  assert.match(initializer, /background: hostTokens\.bg \|\| '#262925',\n\s*foreground: hostTokens\.ink \|\| '#EDECE7',/);
  // Unrelated class changes while on do not write again.
  const count = h.log.length; h.classes.add('egd-pan-ready'); h.observers[0].callback();
  assert.equal(h.log.length, count);
});

test('frame: the look arriving late turns the page on, withdrawing it puts the host values back', () => {
  const h = frameFixture({ hostValues: { ...HOST, ...LOOK } });
  h.run();
  assert.equal(h.observers.length, 1);
  assert.equal(h.observers[0].target, h.hostRoot);
  assert.deepEqual(h.observers[0].options, { attributes: true, attributeFilter: ['class'] });
  assert.deepEqual(h.listeners.map(l => l.type), ['pagehide']);
  h.classes.add('egd-design-virtual'); h.observers[0].callback();
  assert.deepEqual(h.log.slice(BASE_WRITES.length), [
    ['set', '--egd-terminal-line', LOOK['--egdv-a2-frame-line']], ['set', '--egd-terminal-control', LOOK['--egdv-a2-frame-control']],
    ['set', '--egd-terminal-control-line', LOOK['--egdv-a2-frame-control-line']], ['class', 'egd-design-virtual', true]]);
  assert.deepEqual([...h.pageClasses], ['egd-design-virtual']);
  const mark = h.log.length;
  h.classes.delete('egd-design-virtual'); h.observers[0].callback();
  assert.deepEqual(h.log.slice(mark), [['set', '--egd-terminal-line', '#41463F'], ['set', '--egd-terminal-control', '#363934'],
    ['set', '--egd-terminal-control-line', '#4A4E47'], ['class', 'egd-design-virtual', false]]);
  assert.equal(h.pageClasses.size, 0);
  h.listeners[0].handler();
  assert.equal(h.observers[0].disconnected, true);
});

test('frame: a host without its own values falls back to the page fallbacks when the look goes off; a missing look value keeps the host value', () => {
  const h = frameFixture({ hostClasses: ['egd-design-virtual'], hostValues: { '--egdv-a2-frame-line': 'color-mix(in srgb, #EDECE7 6%, #262925)' } });
  h.run();
  assert.deepEqual(h.log, [['set', '--egd-terminal-line', 'color-mix(in srgb, #EDECE7 6%, #262925)'], ['remove', '--egd-terminal-control'],
    ['remove', '--egd-terminal-control-line'], ['class', 'egd-design-virtual', true]]);
  const mark = h.log.length;
  h.classes.delete('egd-design-virtual'); h.observers[0].callback();
  assert.deepEqual(h.log.slice(mark), [['remove', '--egd-terminal-line'], ['remove', '--egd-terminal-control'], ['remove', '--egd-terminal-control-line'], ['class', 'egd-design-virtual', false]]);
});

test('frame: opened alone, unreadable host, or no observer available never breaks the terminal', () => {
  const document = { documentElement: { style: { setProperty() { assert.fail('nothing to write'); }, removeProperty() { assert.fail('nothing to remove'); } }, classList: { toggle() { assert.fail('no class'); } } } };
  const run = window => compileFunction(`${frameCode}\nreturn hostTokens;`, ['window', 'document'])(window, document);
  assert.deepEqual({ ...run({ frameElement: null, parent: {} }) }, {});
  assert.deepEqual({ ...run({ get frameElement() { throw new Error('cross-origin'); } }) }, {});
  assert.deepEqual({ ...run({ frameElement: {}, parent: { getComputedStyle: () => ({ getPropertyValue: () => '' }) } }) }, {});
  const h = frameFixture({ hostClasses: ['egd-design-virtual'], hostValues: { ...HOST, ...LOOK }, observer: false });
  h.run();
  assert.equal(h.observers.length, 0);
  assert.deepEqual([...h.pageClasses], ['egd-design-virtual']);
});

test('the values the frame takes are opaque and keep the shell row readable, pointer and press included', () => {
  const a2 = readCssRules(css.slice(css.indexOf('/* EGD-DESIGN-V3-A2-BEGIN'), css.indexOf(A2_END)));
  const card = a2.find(r => r.selectors.length === 1 && r.selectors[0] === ':root.egd-design-virtual .egd-terminal-card' && !r.media.length);
  const tokens = Object.fromEntries(card.declarations);
  const props = { ...HOST, ...tokens };
  const color = expression => { const c = resolveColor(expression, props); assert.ok(c, `${expression} resolves`); return c; };
  const face = color('var(--egd-terminal-bg)'), muted = color('var(--egd-terminal-muted)'), ink = color('var(--egd-terminal-ink)');
  for (const name of ['--egdv-a2-frame-line', '--egdv-a2-frame-control', '--egdv-a2-frame-control-line']) {
    assert.ok(name in tokens, `${name} is prepared on the Terminal window`);
    assert.equal(color(`var(${name})`).a, 1, `${name} is opaque`);
  }
  // The names the initializer reads are these three, mapped to the page's three.
  assert.match(initializer, /const DESIGN_VIRTUAL_FRAME_TOKENS = \[\['frame-line', 'line'\], \['frame-control', 'control'\], \['frame-control-line', 'control-line'\]\];/);
  assert.match(initializer, /getPropertyValue\('--egdv-a2-' \+ from\)/);
  // Borderless pill: the control's edge is its own face.
  assert.deepEqual(color('var(--egdv-a2-frame-control)'), color('var(--egdv-a2-frame-control-line)'));
  const faces = [color('var(--egdv-a2-frame-control)'), ...frameRules.slice(1).map(r => color(r.declarations[0][1]))];
  assert.equal(faces.length, 3);
  for (const pill of faces) {
    assert.equal(pill.a, 1);
    assert.ok(contrastRatio(muted, pill, face) >= 4.5, `quiet ink on the pill ${contrastRatio(muted, pill, face).toFixed(2)}`);
    assert.ok(contrastRatio(ink, pill, face) >= 4.5);
  }
  assert.ok(contrastRatio(muted, face) >= 4.5, 'the label and the state word on the face');
  // The frame hover and press tones are the Terminal pill steps of lane A2 (12%, 15%), mixed opaque here.
  assert.deepEqual(frameRules.slice(1).map(r => /var\(--egd-terminal-ink\) (\d+)%, var\(--egd-terminal-bg\)/.exec(r.declarations[0][1])[1]), ['12', '15']);
});

test('more contrast: the host hands the frame its base line and control values again, so the boxes return', () => {
  const a2 = readCssRules(css.slice(css.indexOf('/* EGD-DESIGN-V3-A2-BEGIN'), css.indexOf(A2_END)));
  const back = a2.find(r => r.media.some(m => m.includes('prefers-contrast: more')) && r.selectors[0] === ':root.egd-design-virtual .egd-terminal-card');
  assert.ok(back.media.some(m => m.includes('forced-colors: active')));
  assert.deepEqual(Object.fromEntries(back.declarations), { '--egdv-a2-frame-line': 'var(--egd-terminal-line)', '--egdv-a2-frame-control': 'var(--egd-terminal-control)', '--egdv-a2-frame-control-line': 'var(--egd-terminal-control-line)' });
});
