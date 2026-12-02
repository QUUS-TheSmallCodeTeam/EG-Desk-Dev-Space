// Round m design fifth pass (L213). Holds: (1) the v5 CSS block is one marked block inside the look, scoped to the root
// class, paint only, without colour literals; (2) in a resting chat card the run project rests exactly like 'attach'
// (lane A1) and wakes with it; (3) head pills of a resting tool card are not drawn; (4) resting Terminal dots are mixed
// from the Terminal's own pair; (5) focus marks, reduced motion and more contrast are respected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V5-BEGIN', END = '/* EGD-DESIGN-V5-END */';
const A1_BEGIN = '/* EGD-DESIGN-V3-A1-BEGIN', A1_END = '/* EGD-DESIGN-V3-A1-END */';
const A2_BEGIN = '/* EGD-DESIGN-V3-A2-BEGIN', A2_END = '/* EGD-DESIGN-V3-A2-END */';
const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const lookRules = readCssRules(css.slice(lookBegin, lookEnd));
const a1Rules = readCssRules(css.slice(css.indexOf(A1_BEGIN), css.indexOf(A1_END)));
const a2Rules = readCssRules(css.slice(css.indexOf(A2_BEGIN), css.indexOf(A2_END)));
const plain = rules.filter(r => !r.media.length);
const REST = ':not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within)';
const ROOT = ':root.egd-design-virtual';
const CHIP = `${ROOT} .egd-chat-card${REST} .egd-codex-footer .egd-chat-input-chip.egd-chat-project-target:not(:hover, :focus-within, :has(.egd-chat-project-remove))`;
const CHIP_WORDS = `${CHIP} > button.egd-chat-project-open`;
const HEAD = `${ROOT} :is(.egd-terminal-card, .egd-ontology-card, .egd-file-card, .egd-memo-card)${REST} :is(.egd-desk-window-board-menu, .egd-file-chat-attach):not(:hover, :focus-visible, [aria-expanded="true"])`;
const DOT = `${ROOT} .egd-terminal-card${REST} .egd-card-dot:not(:focus-visible)`;
const find = (list, selector) => list.find(r => r.selectors.length === 1 && r.selectors[0] === selector);

// Specificity of a selector as [ids, classes, types]; :is() / :not() / :has() take their heaviest argument, :where() nothing.
function specificity(selector) {
  const total = [0, 0, 0];
  const add = s => { total[0] += s[0]; total[1] += s[1]; total[2] += s[2]; };
  const splitTop = text => { const parts = []; let depth = 0, start = 0; for (let k = 0; k < text.length; k++) { const c = text[k]; if (c === '(') depth++; else if (c === ')') depth--; else if (c === ',' && !depth) { parts.push(text.slice(start, k)); start = k + 1; } } parts.push(text.slice(start)); return parts; };
  let i = 0;
  while (i < selector.length) {
    const rest = selector.slice(i);
    let m;
    if ((m = /^#[\w-]+/.exec(rest))) { add([1, 0, 0]); i += m[0].length; }
    else if ((m = /^\.[\w-]+/.exec(rest))) { add([0, 1, 0]); i += m[0].length; }
    else if ((m = /^\[[^\]]*\]/.exec(rest))) { add([0, 1, 0]); i += m[0].length; }
    else if ((m = /^:(is|not|has|where)\(/.exec(rest))) {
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
const heavier = (a, b) => { const x = specificity(a), y = specificity(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };

test('v5 is one marked block inside the look, after lane A2', () => {
  assert.ok(lookBegin > 0 && begin > css.indexOf(A2_END) && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  assert.ok(rules.length >= 6, `the block has rules (${rules.length})`);
});

test('off is unchanged: v5 names appear nowhere outside the block and nothing before the look knows the look', () => {
  const outside = css.slice(0, begin) + css.slice(end + END.length);
  assert.doesNotMatch(outside, /--egdv-v5-|EGD-DESIGN-V5/);
  assert.doesNotMatch(css.slice(0, lookBegin), /egd-design-virtual|egdv-/);
});

test('every v5 rule is scoped to the root class, paints only, and reads no other lane', () => {
  const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;
  const PAINT = new Set(['color', 'background', 'background-color', 'transition']);
  for (const rule of rules) {
    for (const selector of rule.selectors) assert.match(selector, SCOPED, `unscoped selector: ${selector}`);
    for (const [name, value] of rule.declarations) {
      if (name.startsWith('--')) assert.match(name, /^--egdv-v5-[\w-]+$/, `token ${name}`);
      else assert.ok(PAINT.has(name), `${rule.selectors[0]} sets ${name}`);
      if (name === 'transition') assert.match(value, /^(?:none|color var\(--egdv-v5-dur\) var\(--egdv-ease\))$/, 'only the word colour is eased');
    }
  }
  // Besides its own tokens the block reads only the first pass's ease and well.
  for (const name of noComments.match(/--egdv-[\w-]+/g)) assert.match(name, /^--egdv-(?:v5-[\w-]+|ease|well|dur)$/, `token ${name}`);
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i, 'no colour literal');
  assert.doesNotMatch(noComments, /prefers-color-scheme|data-egd-theme/, 'no scheme block');
  assert.doesNotMatch(noComments, /(?<![\w-])(?:display|visibility|backdrop-filter|filter|clip-path|width|height|margin|padding|inset|top|left|right|bottom|font-size|font|line-height|transform|content|position|flex|gap|opacity|animation|outline|border|border-radius|box-shadow)\s*:/, 'no layout, hiding, blur, box or outline');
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

test("the run project rests by the same rule as 'attach' and wakes with it", () => {
  // Lane A1's resting rule for 'attach' (a direct tray button): no face, quiet words.
  const attach = a1Rules.find(r => r.selectors[0].includes(`${REST} .egd-codex-footer .egd-chat-input-tray > button:not(:hover, :focus-visible)`));
  assert.deepEqual(attach.declarations, [['background', 'var(--egdv-a1-pill-rest)'], ['color', 'var(--egdv-a1-text-rest)']]);
  assert.deepEqual(find(plain, CHIP).declarations, [['background', 'var(--egdv-v5-pill-rest)']]);
  assert.deepEqual(find(plain, CHIP_WORDS).declarations, [['color', 'var(--egdv-v5-text-rest)']]);
  // Same values as lane A1's tokens, at ordinary contrast and with more contrast, in both schemes.
  for (const scheme of ['light', 'dark']) for (const contrast of ['no-preference', 'more']) {
    const props = lookProps(scheme, contrast);
    assert.equal(props['--egdv-v5-pill-rest'], props['--egdv-a1-pill-rest'], `${scheme} ${contrast} face`);
    assert.equal(props['--egdv-v5-text-rest'], props['--egdv-a1-text-rest'], `${scheme} ${contrast} words`);
  }
  // Same resting condition for the card; the chip itself stays a pill under the pointer, with keyboard focus inside, and
  // when a project was chosen for this request (remove button present).
  assert.ok(CHIP.includes(`.egd-chat-card${REST} `) && attach.selectors[0].includes(`.egd-chat-card${REST} `));
  assert.ok(CHIP.endsWith(':not(:hover, :focus-within, :has(.egd-chat-project-remove))'));
  // Heavier than lane A1's pill face for chips, so the place of the block does not matter. Awake, that rule shows again.
  const face = a1Rules.find(r => r.selectors[0] === `${ROOT} .egd-codex-footer .egd-chat-input-chip`);
  assert.ok(face.declarations.some(([n, v]) => n === 'background' && v === 'var(--egdv-a1-tone)'));
  assert.ok(heavier(CHIP, face.selectors[0]) > 0);
  // The word colour is eased like lane A1's tray buttons and switched off by 'always reduce'.
  const ease = find(plain, `${ROOT} .egd-codex-footer .egd-chat-input-chip.egd-chat-project-target > button.egd-chat-project-open`);
  assert.deepEqual(ease.declarations, [['transition', 'color var(--egdv-v5-dur) var(--egdv-ease)']]);
  const still = find(plain, `${ROOT}[data-egd-motion="reduce"] .egd-codex-footer .egd-chat-input-chip.egd-chat-project-target > button.egd-chat-project-open`);
  assert.deepEqual(still.declarations, [['transition', 'none']]);
  assert.ok(heavier(still.selectors[0], ease.selectors[0]) > 0);
  assert.match(css.slice(lookBegin, begin), /@media \(prefers-reduced-motion: reduce\) \{\s*:root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important;/, 'system reduce motion is caught by the first pass');
});

test('head pills of a resting tool card are not drawn and come back as lane A2 drew them', () => {
  assert.deepEqual(find(plain, HEAD).declarations, [['background', 'var(--egdv-v5-head-rest)']]);
  const root = find(plain, ROOT);
  assert.ok(root.declarations.some(([n, v]) => n === '--egdv-v5-head-rest' && v === 'transparent'));
  assert.ok(root.declarations.some(([n, v]) => n === '--egdv-v5-pill-rest' && v === 'transparent'));
  const covered = a2Rules.filter(r => !r.media.length && r.declarations.some(([n, v]) => n === 'background' && v === 'var(--egdv-a2-pill)')
    && r.selectors.some(s => s.endsWith('.egd-desk-window-board-menu') || s.endsWith('.egd-file-chat-attach')));
  assert.equal(covered.length, 2, 'lane A2 still draws both pills');
  for (const rule of covered) for (const selector of rule.selectors) assert.ok(heavier(HEAD, selector) > 0, selector);
  // Pointer, keyboard focus and an open menu are never covered.
  assert.ok(HEAD.endsWith(':not(:hover, :focus-visible, [aria-expanded="true"])'));
});

test('resting Terminal dots are mixed from the Terminal pair and stay under the awake dot', () => {
  assert.deepEqual(find(plain, DOT).declarations, [['background-color', 'var(--egdv-v5-dot-rest)']]);
  const token = find(plain, `${ROOT} .egd-terminal-card`);
  assert.deepEqual(token.declarations, [['--egdv-v5-dot-rest', 'color-mix(in srgb, var(--egd-terminal-ink) 20%, var(--egd-terminal-bg))']]);
  // Heavier than every earlier rule in the look that paints a dot at rest.
  for (const rule of lookRules) {
    if (rule.media.length || !rule.declarations.some(([n]) => n === 'background-color')) continue;
    for (const selector of rule.selectors) {
      if (!/\.egd-card-dot(?![\w-])/.test(selector) || /:hover|:focus-visible|\.egd-entity-active/.test(selector) || selector === DOT) continue;
      assert.ok(heavier(DOT, selector) > 0, selector);
    }
  }
  const pair = {};
  for (const name of ['bg', 'ink', 'muted']) pair[`--egd-terminal-${name}`] = new RegExp(`--egd-terminal-${name}:\\s*([^;]+);`).exec(css.slice(0, lookBegin))[1].trim();
  const color = expression => { const c = resolveColor(expression, pair); assert.ok(c, `${expression} resolves`); return c; };
  const face = color('var(--egd-terminal-bg)');
  const rest = contrastRatio(color(token.declarations[0][1]), face);
  const before = contrastRatio(resolveColor('var(--egdv-a-dot-rest)', lookProps('light')), face);
  assert.ok(rest > 1.3 && rest < 3, `resting dot ${rest.toFixed(2)}`);
  assert.ok(before > 3 && rest < before, `it was the Desk mix: ${before.toFixed(2)} on the dark head in the light scheme`);
  assert.ok(contrastRatio(color('var(--egd-terminal-muted)'), face) >= 3, 'more contrast: the muted Terminal ink');
});

test('more contrast and forced colours: nothing rests faint', () => {
  const media = rules.filter(r => r.media.length);
  for (const rule of media) assert.ok(rule.media.some(m => m.includes('prefers-contrast: more')) && rule.media.some(m => m.includes('forced-colors: active')));
  assert.deepEqual(media.map(r => [r.selectors, r.declarations]), [
    [[ROOT], [['--egdv-v5-text-rest', 'var(--egd-on-surface-variant)'], ['--egdv-v5-pill-rest', 'var(--egdv-well)']]],
    [[`${ROOT} .egd-terminal-card`], [['--egdv-v5-dot-rest', 'var(--egd-terminal-muted)']]],
  ]);
});

for (const scheme of ['light', 'dark']) {
  test(`contrast: awake words on the project pill read at 4.5:1 or more (${scheme})`, () => {
    const props = lookProps(scheme);
    const color = expression => { const c = resolveColor(expression, props); assert.ok(c, `${expression} resolves`); return c; };
    const paper = color('var(--egd-surface-elevated)');
    const awake = contrastRatio(color('var(--egd-on-surface-variant)'), color('var(--egdv-a1-tone)'), paper);
    const rest = contrastRatio(color('var(--egdv-v5-text-rest)'), paper);
    assert.ok(awake >= 4.5, `${scheme} awake ${awake.toFixed(2)}`);
    assert.ok(rest < awake && rest > 2.5, `${scheme} resting ${rest.toFixed(2)}`);
  });
}
