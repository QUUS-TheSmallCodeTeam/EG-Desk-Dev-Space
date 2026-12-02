// Round m design sixth pass (lane V6, the skill-based critique's paint-only items). Holds: (1) the v6 CSS block is one
// marked block right before the end of the look, scoped to the root class, paint only, without colour literals or blur;
// (2) focus is height: the active card has no line at rest and the canonical focus colour with keyboard focus;
// (3) cards and the Board frame share one corner family when zoomed out; (4) tiles lose the disc and the kind pill and
// take one material per kind; (5) pills: actions keep a face, tags are words; (6) edge dots rest unseen by opacity only
// and wake on pointer and keyboard focus; (7) reduced motion, more contrast and forced colours are respected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V6-BEGIN', END = '/* EGD-DESIGN-V6-END */', V4_END = '/* EGD-DESIGN-V4-END */';
const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const lookRules = readCssRules(css.slice(lookBegin, lookEnd));
const plain = rules.filter(r => !r.media.length);
const ROOT = ':root.egd-design-virtual';
const find = (list, selector) => list.find(r => r.selectors.includes(selector));
const decl = rule => Object.fromEntries(rule.declarations);

test('v6 is one marked block, the last one inside the look', () => {
  assert.ok(lookBegin > 0 && begin > css.indexOf(V4_END) && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  // Changed for the seventh pass (lane V7): v7 is now the last block, so only the v7 block may sit between v6 and the end of the look.
  // Round n: later canonical changes come as marked V9 blocks after v8 (same allowance as egdesk-design-v8.test.mjs).
  assert.equal(css.slice(end + END.length, lookEnd).replace(/\/\* EGD-DESIGN-V7-BEGIN[\s\S]*?\/\* EGD-DESIGN-V7-END \*\//, '').replace(/\/\* EGD-DESIGN-V8-BEGIN[\s\S]*?\/\* EGD-DESIGN-V8-END \*\//, '').replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'nothing but the v7 and v8 blocks sit between v6 and the end of the look');
  assert.ok(rules.length >= 25, `the block has rules (${rules.length})`);
});

test('off is unchanged: v6 names appear nowhere outside the block and nothing before the look knows the look', () => {
  const outside = css.slice(0, begin) + css.slice(end + END.length);
  assert.doesNotMatch(outside, /--egdv-v6-|EGD-DESIGN-V6/);
  assert.doesNotMatch(css.slice(0, lookBegin), /egd-design-virtual|egdv-/);
});

test('every v6 rule is scoped to the root class and paints only', () => {
  const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;
  const PAINT = new Set(['color', 'background', 'border-color', 'border-bottom-color', 'outline-color', 'border-radius', 'box-shadow', 'opacity', 'transition']);
  for (const rule of rules) {
    for (const selector of rule.selectors) assert.match(selector, SCOPED, `unscoped selector: ${selector}`);
    for (const [name, value] of rule.declarations) {
      if (name.startsWith('--')) assert.match(name, /^--egdv-v6-[\w-]+$/, `token ${name}`);
      else assert.ok(PAINT.has(name), `${rule.selectors[0]} sets ${name}`);
      if (name === 'transition') assert.match(value, /^(?:none|opacity var\(--egdv-v6-dur\) var\(--egdv-ease\))$/, 'only opacity is eased');
    }
  }
  // Besides its own tokens the block reads only first-pass tokens (no lane token: lane T forbids naming its tokens outside).
  for (const name of noComments.match(/--egdv-[\w-]+/g)) assert.match(name, /^--egdv-(?:v6-[\w-]+|ease|well|dur|rim|sheen|radius-card|radius-card-inner)$/, `token ${name}`);
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i, 'no colour literal');
  assert.doesNotMatch(noComments, /prefers-color-scheme|data-egd-theme/, 'no scheme block');
  assert.doesNotMatch(noComments, /(?<![\w-])(?:display|visibility|backdrop-filter|-webkit-backdrop-filter|filter|clip-path|width|height|margin|padding|inset|top|left|right|bottom|font-size|font-weight|font|line-height|transform|content|position|flex|gap|animation|outline|outline-width|outline-style|outline-offset|border|border-width|border-style|pointer-events)\s*:/, 'no layout, hiding, blur, box or outline shape');
  assert.deepEqual(rules.flatMap(r => r.selectors).filter(s => /::/.test(s)), [], 'no pseudo-element');
  assert.doesNotMatch(noComments, /@(?!media\b)[\w-]+/, 'media queries only');
  assert.doesNotMatch(noComments, /!important/);
});

function lookProps(scheme, contrast = 'no-preference') {
  const props = { ...readRootProperties(css, { scheme, contrast }) };
  for (const rule of lookRules) {
    if (rule.selectors.length !== 1 || rule.selectors[0] !== ROOT) continue;
    const more = rule.media.some(m => m.includes('prefers-contrast: more'));
    if (rule.media.length && !(more && contrast === 'more')) continue;
    for (const [name, value] of rule.declarations) if (name.startsWith('--')) props[name] = value;
  }
  return props;
}

test('focus is height: no line at rest, the canonical focus colour with keyboard focus, base ring with more contrast', () => {
  const ACTIVE = `${ROOT} .egd-canvas-card.egd-entity-active:where(.egd-canvas-card)`;
  const rest = rules.find(r => r.selectors.includes(ACTIVE) && r.media.includes('(prefers-contrast: no-preference)'));
  assert.deepEqual(rest.declarations, [['border-color', 'var(--egdv-v6-focus-edge)'], ['outline-color', 'var(--egdv-v6-line-rest)']]);
  const lift = find(rules, `${ROOT} .egd-canvas-card.egd-entity-active:not(.egd-card-fullscreen)`);
  assert.deepEqual(lift.media, ['(prefers-contrast: no-preference)']);
  assert.deepEqual(lift.declarations, [['box-shadow', 'var(--egdv-v6-shadow-focus)']]);
  const keyboard = rules.find(r => r.selectors.some(s => s.startsWith(`${ROOT} .egd-canvas-card.egd-entity-active:is(:focus-visible, :has(:focus-visible`)));
  assert.deepEqual(keyboard.declarations, [['outline-color', 'var(--egd-focus-outline-color)']]);
  assert.ok(rules.indexOf(keyboard) > rules.indexOf(rest), 'the keyboard line comes after the resting rule and is heavier');
  // The outline itself (width, style) is never touched, so the base 3px ring is whole with more contrast and forced colours.
  for (const rule of rules) for (const [name] of rule.declarations) assert.ok(!/^outline(?:-width|-style|-offset)?$/.test(name), `${rule.selectors[0]} ${name}`);
  const forced = rules.find(r => r.media.length === 1 && r.media[0] === '(forced-colors: active)');
  assert.deepEqual(forced.declarations, [['outline-color', 'var(--egd-card-selection)']]);
  // The shadow has no spread ring and no zero-offset halo: one hairline, then two layers that fall downward.
  const viewport = find(plain, `${ROOT} #egd-canvas-viewport`);
  const shadow = decl(viewport)['--egdv-v6-shadow-focus'];
  assert.doesNotMatch(shadow, /glow/);
  assert.match(shadow, /^0 0 0 calc\(1px \* var\(--egdv-v6-s\)\) var\(--egdv-v6-focus-edge\),\s+0 calc\(10px/);
  for (const scheme of ['light', 'dark']) {
    const props = lookProps(scheme);
    const c = contrastRatio(resolveColor('var(--egd-focus-outline-color)', props), resolveColor('var(--egd-surface-elevated)', props));
    assert.ok(c >= 3, `${scheme} keyboard line ${c.toFixed(2)}`);
  }
  // No focus rule of an element inside a card is covered: the block has no :focus-visible selector that sets outline shape.
  const ring = find(rules, `${ROOT} .egd-canvas-card.egd-entity-active .egd-codex-input-row:focus-within`);
  assert.deepEqual(ring.declarations, [['box-shadow', 'var(--egdv-v6-ring)']], 'the composer keeps its focus border colour; only the ring goes');
});

test('one corner family when zoomed out: same selectors and weight as the first pass, same values at 100%', () => {
  const viewport = decl(find(plain, `${ROOT} #egd-canvas-viewport`));
  assert.equal(viewport['--egdv-v6-s'], 'max(1, 1 / var(--egd-camera-zoom, 1))');
  assert.equal(viewport['--egdv-v6-k'], 'min(var(--egdv-v6-s), 3)');
  assert.equal(viewport['--egdv-v6-radius-card'], 'calc(var(--egdv-radius-card) * var(--egdv-v6-k))');
  const first = readCssRules(css.slice(lookBegin, css.indexOf('/* EGD-DESIGN-V2-A-BEGIN')));
  for (const part of ['.egd-canvas-card', '.egd-card-header', '.egd-chat-card-header', '.egd-card-body', '.egd-chat-card-body', '.egd-terminal-body']) {
    const selector = `:where(${ROOT}) ${part}`;
    const mine = find(plain, selector), theirs = find(first, selector);
    assert.ok(mine && theirs, selector);
    const fallback = decl(mine)['border-radius'].replace(/var\(--egdv-v6-radius-card(-inner)?, (var\(--egdv-radius-card(?:-inner)?\))\)/g, '$2');
    assert.equal(fallback, decl(theirs)['border-radius'], `${part}: outside the canvas the first-pass value`);
  }
  const frame = rules.find(r => r.selectors.includes(`${ROOT} .egd-board-region[data-active="true"]`));
  assert.deepEqual(frame.media, ['(prefers-contrast: no-preference)'], 'with more contrast the base line stays');
  const d = decl(frame);
  assert.equal(d['border-color'], 'var(--egdv-v6-group-edge)');
  assert.match(d['border-radius'], /^calc\(\(var\(--egdv-radius-card\) \+ 6px\) \* min\(var\(--egd-board-label-scale, 1\), 3\)\)$/);
  assert.equal(d.background, 'var(--egdv-v6-group-face)');
});

test('tiles: no disc, the kind word wakes on intent, one material per kind', () => {
  const ICON = `${ROOT} .egd-semantic-proxy[data-lod="outline"]:not([data-briefing-active="true"]) .egd-semantic-icon`;
  const TYPE = `${ROOT} .egd-semantic-proxy[data-lod="outline"]:not([data-briefing-active="true"]) .egd-semantic-type`;
  assert.deepEqual(find(plain, ICON).declarations, [['background', 'var(--egdv-v6-disc)'], ['color', 'var(--egdv-v6-face-quiet)']]);
  const type = decl(find(plain, TYPE));
  assert.equal(type.opacity, 'var(--egdv-v6-kind-rest)');
  assert.equal(type.background, 'var(--egdv-v6-disc)');
  const wake = plain.find(r => r.selectors[0].endsWith('.egd-semantic-type') && r.selectors[0].includes(':is(:hover, :focus-within, .egd-entity-active)'));
  assert.deepEqual(wake.declarations, [['opacity', '1']]);
  const root = decl(find(plain, ROOT));
  assert.equal(root['--egdv-v6-disc'], 'transparent');
  assert.equal(root['--egdv-v6-kind-rest'], '0');
  const faces = plain.filter(r => r.declarations.some(([n]) => n === '--egdv-v6-face' || n === '--egdv-v6-under') && r.selectors[0] !== ROOT);
  assert.equal(faces.length, 3, 'chat, file and memo, Terminal');
  for (const rule of faces) assert.ok(rule.selectors[0].endsWith('> .egd-semantic-proxy:not([data-briefing-active="true"])'), 'a briefing tile keeps the plain face');
  const terminal = decl(faces.find(r => r.selectors[0].includes('.egd-terminal-card')));
  assert.deepEqual(terminal, { '--egdv-v6-face': 'var(--egd-terminal-bg)', '--egdv-v6-face-ink': 'var(--egd-terminal-ink)', '--egdv-v6-face-quiet': 'var(--egd-terminal-muted)' });
});

for (const scheme of ['light', 'dark']) {
  test(`contrast: words 4.5:1 and icons 3:1 on every tile face and on the action pill (${scheme})`, () => {
    const props = lookProps(scheme);
    for (const name of ['bg', 'ink', 'muted']) props[`--egd-terminal-${name}`] = new RegExp(`--egd-terminal-${name}:\\s*([^;]+);`).exec(css.slice(0, lookBegin))[1].trim();
    const color = expression => { const c = resolveColor(expression, props); assert.ok(c, `${expression} resolves`); return c; };
    const paper = color('var(--egd-surface-elevated)');
    for (const [face, ink, quiet] of [
      ['var(--egd-surface-elevated)', 'var(--egd-on-surface)', 'var(--egd-on-surface-variant)'],
      ['var(--egdv-v6-matte)', 'var(--egd-on-surface)', 'var(--egd-on-surface-variant)'],
      ['var(--egd-terminal-bg)', 'var(--egd-terminal-ink)', 'var(--egd-terminal-muted)'],
    ]) {
      assert.ok(contrastRatio(color(ink), color(face)) >= 4.5, `${scheme} title on ${face}`);
      assert.ok(contrastRatio(color(quiet), color(face)) >= 4.5, `${scheme} quiet words and icon on ${face}`);
    }
    for (const tone of ['var(--egdv-v6-action)', 'var(--egdv-v6-action-hover)']) {
      const c = contrastRatio(color('var(--egd-on-surface)'), color(tone), paper);
      assert.ok(c >= 4.5, `${scheme} action words on ${tone}: ${c.toFixed(2)}`);
    }
    // Tags are words on the head's own face: the quiet ink without a tint under it.
    assert.ok(contrastRatio(color('var(--egd-on-surface-variant)'), paper) >= 4.5, `${scheme} tag words`);
    // The page mat stays close to the paper (a mat, not a band).
    const mat = contrastRatio(color('var(--egdv-v6-mat)'), paper);
    assert.ok(mat > 1 && mat < 1.2, `${scheme} mat ${mat.toFixed(2)}`);
  });
}

test('pills: actions keep a face, tags and the settings chip are words', () => {
  const action = find(plain, `${ROOT} .egd-chat-card .egd-codex-chip:not(.egd-codex-chip-primary, :disabled)`);
  assert.deepEqual(action.declarations, [['background', 'var(--egdv-v6-action)'], ['color', 'var(--egd-on-surface)']]);
  assert.ok(action.selectors[0].includes(':not(.egd-codex-chip-primary'), 'the primary chip is not touched');
  const tag = find(plain, `${ROOT} :is(.egd-codex-thread-kind-dm, .egd-codex-thread-kind-group, .egd-codex-session-badge)`);
  assert.deepEqual(tag.declarations, [['background', 'var(--egdv-v6-tag)']]);
  const chip = plain.find(r => r.selectors[0].startsWith(`${ROOT} .egd-chat-card button.egd-codex-engine-chip:not(`));
  assert.ok(chip.selectors[0].endsWith(':not(:hover, :focus-visible, :active, .egd-codex-engine-chip-open)'), 'pointer, keyboard focus and the open menu keep the pill');
  assert.equal(decl(find(plain, ROOT))['--egdv-v6-tag'], 'transparent');
});

test('edge dots rest unseen by opacity only and wake on pointer and keyboard focus', () => {
  const rest = find(plain, `${ROOT} .egd-edge-dot`);
  assert.deepEqual(rest.declarations, [['opacity', 'var(--egdv-v6-dot-rest)'], ['transition', 'opacity var(--egdv-v6-dur) var(--egdv-ease)']]);
  const wake = find(plain, `${ROOT} .egd-edge-dot:is(:hover, :focus-visible, :active)`);
  assert.deepEqual(wake.declarations, [['opacity', '1']]);
  assert.deepEqual(wake.selectors, [`${ROOT} .egd-edge-dot:is(:hover, :focus-visible, :active)`, `${ROOT} #egd-edge-dots:focus-within .egd-edge-dot`, `${ROOT}:has(.egd-canvas-card:hover) .egd-edge-dot`]);
  // The base keyboard outline of the dot is untouched and nothing in the block hides by display, visibility or pointer-events.
  assert.match(css.slice(0, lookBegin), /\.egd-edge-dot:focus-visible \{ outline: var\(--egd-focus-outline\); outline-offset: var\(--egd-focus-outline-offset\); \}/);
  for (const rule of rules) for (const [name, value] of rule.declarations) if (name === 'opacity') assert.match(value, /^(?:1|var\(--egdv-v6-(?:dot|kind)-rest\))$/, `${rule.selectors[0]} opacity`);
});

test('reduced motion, more contrast and forced colours: nothing rests unseen', () => {
  const still = find(plain, `${ROOT}[data-egd-motion="reduce"] :is(.egd-edge-dot, .egd-semantic-type)`);
  assert.deepEqual(still.declarations, [['transition', 'none']]);
  assert.match(css.slice(lookBegin, begin), /@media \(prefers-reduced-motion: reduce\) \{\s*:root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important;/, 'system reduce motion is caught by the first pass');
  const more = rules.find(r => r.selectors.includes(ROOT) && r.media.some(m => m.includes('prefers-contrast: more')) && r.media.some(m => m.includes('forced-colors: active')));
  const d = decl(more);
  assert.equal(d['--egdv-v6-kind-rest'], '1');
  assert.equal(d['--egdv-v6-dot-rest'], '1');
  assert.equal(d['--egdv-v6-tag'], 'var(--egdv-well)');
  assert.equal(d['--egdv-v6-none'], 'var(--egd-outline)');
  // Every rule that removes a line or a halo is inside 'no-preference' or reads a token that 'more contrast' restores.
  for (const selector of [`${ROOT} .egd-canvas-card.egd-entity-active > .egd-semantic-proxy`, `${ROOT} .egd-board-region[data-active="true"]`]) {
    assert.deepEqual(find(rules, selector).media, ['(prefers-contrast: no-preference)'], selector);
  }
});
