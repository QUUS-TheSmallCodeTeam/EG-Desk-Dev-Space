// Round m design seventh pass (lane V7, our own UI/UX philosophy). Holds: (1) the v7 CSS block is one marked block right
// before the end of the look, scoped to the root class, paint only, without colour literals, blur or hiding by display;
// (2) setting-like controls (the empty Board control, the engine settings chip, the procedures action) rest unseen by
// opacity only and wake on pointer, keyboard focus, the focused card and an open menu; (3) chat head tags are words in
// one ink that holds 4.5:1; (4) a resting browser card keeps its address, the navigation rests unseen; (5) the content
// layer has no glass; (6) the resting shadow is one step lower than lane T's and lower than hover; (7) reduced motion,
// more contrast and forced colours are respected (nothing rests unseen there).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const js = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V7-BEGIN', END = '/* EGD-DESIGN-V7-END */', V6_END = '/* EGD-DESIGN-V6-END */';
const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const plain = rules.filter(r => !r.media.length);
const decl = rule => Object.fromEntries(rule.declarations);
const REST = ':not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within)';
const one = (list, predicate, what) => { const found = list.filter(predicate); assert.equal(found.length, 1, `exactly one rule: ${what}`); return found[0]; };

test('v7 is one marked block, the last one inside the look', () => {
  assert.ok(lookBegin > 0 && begin > css.indexOf(V6_END) && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  assert.equal(css.slice(css.indexOf(V6_END) + V6_END.length, begin).trim(), '', 'right after v6');
  // Round n: later canonical changes come as marked V9 blocks after v8 (same allowance as egdesk-design-v8.test.mjs).
  assert.equal(css.slice(end + END.length, lookEnd).replace(/\/\* EGD-DESIGN-V8-BEGIN[\s\S]*?\/\* EGD-DESIGN-V8-END \*\//, '').replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'nothing but the v8 block sits between v7 and the end of the look');
  assert.ok(rules.length >= 9, `the block has rules (${rules.length})`);
});

test('off is unchanged: v7 names appear nowhere outside the block and nothing before the look knows the look', () => {
  const outside = css.slice(0, begin) + css.slice(end + END.length);
  assert.doesNotMatch(outside, /--egdv-v7-|EGD-DESIGN-V7/);
  assert.doesNotMatch(css.slice(0, lookBegin), /egd-design-virtual|egdv-/);
});

test('every v7 rule is scoped to the root class and paints only', () => {
  const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;
  const PAINT = new Set(['color', 'background', 'border-color', 'box-shadow', 'opacity', 'transition']);
  for (const rule of rules) {
    for (const selector of rule.selectors) assert.match(selector, SCOPED, `unscoped selector: ${selector}`);
    for (const [name, value] of rule.declarations) {
      if (name.startsWith('--')) assert.match(name, /^--egdv-(?:v7-[\w-]+|shadow-rest)$/, `token ${name}`);
      else assert.ok(PAINT.has(name), `${rule.selectors[0]} sets ${name}`);
      if (name === 'opacity') assert.match(value, /^var\(--egdv-v7-(?:set|nav)-rest\)$/, 'opacity comes from a token the contrast block can lift');
      if (name === 'transition' && value !== 'none') {
        for (const part of value.split(/,\s*/)) assert.match(part, /^(?:opacity|color|background-color|border-color) var\(--egdv-v7-dur\) var\(--egdv-ease\)$/, 'only paint is eased');
      }
    }
  }
  for (const name of noComments.match(/--egdv-[\w-]+/g)) assert.match(name, /^--egdv-(?:v7-[\w-]+|ease|well|dur|shadow-rest|shadow-hover)$/, `token ${name}`);
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i, 'no colour literal');
  assert.doesNotMatch(noComments, /prefers-color-scheme|data-egd-theme/, 'no scheme block');
  assert.doesNotMatch(noComments, /(?<![\w-])(?:display|visibility|backdrop-filter|-webkit-backdrop-filter|filter|clip-path|width|height|margin|padding|inset|top|left|right|bottom|font-size|font-weight|font|line-height|transform|content|position|flex|gap|animation|outline|outline-color|outline-width|outline-style|outline-offset|border|border-width|border-style|border-radius|pointer-events)\s*:/, 'no layout, hiding, blur, box or outline change');
  assert.deepEqual(rules.flatMap(r => r.selectors).filter(s => /::/.test(s)), [], 'no pseudo-element');
  assert.doesNotMatch(noComments, /@(?!media\b)[\w-]+/, 'media queries only');
  assert.doesNotMatch(noComments, /!important/);
});

test('the empty Board control rests unseen by opacity and wakes on intent; a named Board stays', () => {
  const rule = one(plain, r => r.selectors[0].includes('.egd-desk-window-board-menu[data-owned="none"]'), 'empty Board control');
  assert.deepEqual(rule.declarations, [['opacity', 'var(--egdv-v7-set-rest)']]);
  const selector = rule.selectors[0];
  assert.ok(selector.startsWith(`:root.egd-design-virtual .egd-canvas-card${REST} `), 'pointer on the card, the focused card, fullscreen and focus inside the card wake it');
  assert.ok(selector.endsWith(':not(:hover, :focus-visible, :active, [aria-expanded="true"])'), 'its own pointer, keyboard focus and open menu wake it');
  // The surface marks the empty state on the control itself and never guesses a Board.
  assert.match(js, /const kind = title \? 'owned' : view\.dataset\?\.projectionId \? 'unknown' : 'none';/);
  assert.match(js, /if \(control\.dataset\.owned !== kind\) control\.dataset\.owned = kind;/);
  assert.match(js, /class: 'egd-desk-window-board-menu',[^\n]*\n\s*'aria-haspopup': 'menu', 'aria-expanded': 'false',\n\s*data: \{ testid: 'window-board-menu', owned: 'none'/);
  assert.equal(plain.filter(r => r.selectors.some(s => /data-owned="(?:owned|unknown)"/.test(s))).length, 0, 'a recorded Board is never faded');
});

test('chat: the engine settings chip and the procedures action rest unseen and wake the same way', () => {
  const rule = one(plain, r => r.selectors[0].includes('.egd-proc-toolbar'), 'chat settings');
  assert.deepEqual(rule.declarations, [['opacity', 'var(--egdv-v7-set-rest)']]);
  assert.equal(rule.selectors[0], `:root.egd-design-virtual .egd-chat-card${REST} :is(button.egd-codex-engine-chip, .egd-proc-toolbar):not(:hover, :focus-visible, :active, .egd-codex-engine-chip-open, [aria-expanded="true"])`);
  assert.match(js, /class: 'egd-chat-card-action egd-proc-toolbar'/);
  assert.match(js, /egd-codex-engine-chip-open/);
});

test('chat head tags are words: no face, no edge, one ink at 4.5:1 or more', () => {
  const rule = one(plain, r => r.selectors[0].includes('.egd-codex-session-badge'), 'tags');
  assert.equal(rule.selectors[0], ':root.egd-design-virtual .egd-chat-card :is(.egd-codex-thread-kind-dm, .egd-codex-thread-kind-group, .egd-codex-session-badge, .egd-codex-engine-badge)');
  assert.deepEqual(decl(rule), { 'border-color': 'var(--egdv-v7-tag)', background: 'var(--egdv-v7-tag)', 'box-shadow': 'var(--egdv-v7-tag-ring)', color: 'var(--egdv-v7-tag-ink)' });
  // The look's tokens live on :root.egd-design-virtual; the ink they name is a base token on :root.
  const base = decl(one(plain, r => r.selectors[0] === ':root.egd-design-virtual', 'tokens'));
  assert.equal(base['--egdv-v7-tag'], 'transparent');
  assert.equal(base['--egdv-v7-tag-ink'], 'var(--egd-on-surface-variant)');
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(css, { scheme });
    const ink = resolveColor(base['--egdv-v7-tag-ink'], props), paper = resolveColor('var(--egd-surface-elevated)', props);
    assert.ok(ink && paper, 'colours resolve');
    const ratio = contrastRatio(ink, paper);
    assert.ok(ratio >= 4.5, `${scheme} tag words ${ratio.toFixed(2)}`);
    console.log(`# v7 tag words ${scheme} ${ratio.toFixed(2)}:1`);
  }
});

test('a resting browser card keeps its address; the navigation rests unseen by opacity', () => {
  const rule = one(plain, r => r.selectors[0].includes('.egd-card-nav-btn'), 'browser navigation');
  assert.equal(rule.selectors[0], `:root.egd-design-virtual .egd-browser-card${REST} :is(.egd-card-nav-btn, .egd-card-menu):not(:hover, :focus-visible, :active, [aria-expanded="true"])`);
  assert.deepEqual(rule.declarations, [['opacity', 'var(--egdv-v7-nav-rest)']]);
  assert.equal(rules.filter(r => r.selectors.some(s => /egd-card-url|egd-card-omnibox/.test(s))).length, 0, 'the address is not touched (v4 keeps it readable)');
  // Lane A1 already eases opacity on these buttons, so no new transition is needed.
  assert.match(css.slice(lookBegin, begin), /:is\(\.egd-browser-card, \.egd-chat-card\) :is\(\.egd-card-nav-btn, \.egd-card-menu,[^{]*\{\s*transition: [^;]*opacity var\(--egdv-a1-dur\)/);
});

test('keyboard focus is always seen: every resting rule lets go on focus inside the card and on the control itself', () => {
  const resting = plain.filter(r => r.declarations.some(([name]) => name === 'opacity'));
  assert.equal(resting.length, 3);
  for (const rule of resting) {
    assert.equal(rule.selectors.length, 1);
    assert.ok(rule.selectors[0].includes(REST), 'focus-within on the card');
    assert.match(rule.selectors[0], /:not\(:hover, :focus-visible, :active[^)]*\)$/, 'focus-visible on the control');
  }
});

test('the content layer has no glass: no blur on a card body, a chat body or a bubble anywhere in the sheet', () => {
  for (const rule of readCssRules(css)) {
    const blur = rule.declarations.find(([name, value]) => /backdrop-filter$/.test(name) && value !== 'none');
    if (!blur) continue;
    for (const selector of rule.selectors) assert.doesNotMatch(selector, /egd-card-body|egd-chat-card-body|egd-codex-bubble|egd-codex-chat-main|egd-codex-message|egd-terminal-body|egd-memo-|egd-canvas-card/, `glass on content: ${selector}`);
  }
  // The frosted class is used for floating chrome only, never for a card.
  for (const m of js.matchAll(/class: '([^']*egd-frosted[^']*)'/g)) assert.doesNotMatch(m[1], /egd-canvas-card|egd-card-body|egd-codex-bubble/);
});

test('depth is hierarchy: the resting shadow is lower than lane T and lower than hover; selection lifts', () => {
  const rule = one(plain, r => r.selectors[0] === ':root.egd-design-virtual #egd-canvas-viewport', 'height tokens');
  const rest = decl(rule)['--egdv-shadow-rest'].replace(/\s+/g, ' ');
  assert.equal(rest, '0 0 0 var(--egdv-v7-hair) var(--egdv-v7-hairline), 0 calc(1px * var(--egdv-v7-k)) calc(3px * var(--egdv-v7-k)) var(--egdv-v7-ink-near), 0 calc(10px * var(--egdv-v7-k)) calc(24px * var(--egdv-v7-k)) calc(-8px * var(--egdv-v7-k)) var(--egdv-v7-ink-far), var(--egd-card-shadow)');
  assert.ok(!('--egdv-shadow-hover' in decl(rule)) && !('--egdv-shadow-lift' in decl(rule)), 'hover and lift are lane T\'s');
  const before = css.slice(lookBegin, begin).replace(/\s+/g, ' ');
  // Lane T: rest 2/7 + 18/40, hover 4/12 + 28/56. v7 rest: 1/3 + 10/24.
  assert.match(before, /--egdv-shadow-rest: 0 0 0 var\(--egdv-t-hair\) var\(--egdv-t-hairline-live\), 0 calc\(2px \* var\(--egdv-t-k\)\) calc\(7px \* var\(--egdv-t-k\)\) var\(--egdv-t-ink-near\), 0 calc\(18px \* var\(--egdv-t-k\)\) calc\(40px \* var\(--egdv-t-k\)\)/);
  assert.match(before, /--egdv-shadow-hover: 0 0 0 var\(--egdv-t-hair\) var\(--egdv-t-hairline-live\), 0 calc\(4px \* var\(--egdv-t-k\)\) calc\(12px \* var\(--egdv-t-k\)\)/);
  const pct = name => Number(new RegExp(`${name}: color-mix\\(in srgb, .*? (\\d+)%, transparent\\);`).exec(css)[1]);
  assert.ok(pct('--egdv-v7-ink-near') < pct('--egdv-t-ink-near') && pct('--egdv-v7-ink-far') < pct('--egdv-t-ink-far'), 'lighter ink than lane T');
  const selected = one(plain, r => r.selectors[0].includes('.egd-entity-selected'), 'selected card');
  assert.equal(selected.selectors[0], ':root.egd-design-virtual .egd-canvas-card.egd-entity-selected:not(.egd-entity-active, .egd-card-fullscreen)');
  assert.deepEqual(selected.declarations, [['box-shadow', 'var(--egdv-shadow-hover)']]);
});

test('reduced motion, more contrast, forced colours and no-hover devices are respected', () => {
  const still = one(plain, r => r.selectors[0].startsWith(':root.egd-design-virtual[data-egd-motion="reduce"]'), 'app reduce motion');
  assert.deepEqual(still.declarations, [['transition', 'none']]);
  assert.match(css.slice(lookBegin, begin), /@media \(prefers-reduced-motion: reduce\) \{\s*:root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important;/, 'system reduce motion is caught by the first pass');
  const media = rules.filter(r => r.media.length);
  assert.equal(media.length, 2);
  const contrast = media.find(r => r.media.some(m => m.includes('prefers-contrast: more')));
  assert.ok(contrast.media.some(m => m.includes('forced-colors: active')));
  assert.deepEqual(contrast.selectors, [':root.egd-design-virtual']);
  assert.deepEqual(contrast.declarations, [['--egdv-v7-set-rest', '1'], ['--egdv-v7-nav-rest', '1'], ['--egdv-v7-tag', 'var(--egdv-well)'], ['--egdv-v7-hairline', 'var(--egd-outline)']]);
  const touch = media.find(r => r.media.some(m => m.includes('hover: none')));
  assert.deepEqual(touch.declarations, [['--egdv-v7-set-rest', '1'], ['--egdv-v7-nav-rest', '1']]);
  const base = decl(one(plain, r => r.selectors[0] === ':root.egd-design-virtual', 'tokens'));
  assert.equal(base['--egdv-v7-set-rest'], '0');
  assert.equal(base['--egdv-v7-nav-rest'], '0');
});
