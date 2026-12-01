// Round m design second pass, lane A (L189): card height at any zoom, the quiet browser head, the desk falloff and the
// chat internals. Holds: the lane's rules sit between its two markers, are scoped to the root class, only paint, use no
// colour literal, never blur or hide anything, keep focus marks, and keep the promised contrast in light and dark.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const A_BEGIN = '/* EGD-DESIGN-V2-A-BEGIN', A_END = '/* EGD-DESIGN-V2-A-END */';
const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
const aBegin = css.indexOf(A_BEGIN), aEnd = css.indexOf(A_END);
const block = css.slice(aBegin, aEnd + A_END.length);
const outside = css.slice(0, aBegin) + css.slice(aEnd + A_END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;
const decl = (selector, media = null) => {
  const rule = rules.find(r => r.selectors.includes(selector) && (media ? r.media.some(m => m.includes(media)) : !r.media.length));
  assert.ok(rule, `rule exists: ${selector}`);
  return Object.fromEntries(rule.declarations);
};
// Top-level commas only (values nest calc() and var()).
const layers = value => { const out = []; let depth = 0, start = 0; for (let i = 0; i < value.length; i++) { const ch = value[i]; if (ch === "(") depth++; else if (ch === ")") depth--; else if (ch === "," && depth === 0) { out.push(value.slice(start, i).trim()); start = i + 1; } } out.push(value.slice(start).trim()); return out; };

test('lane A is one marked block inside the look', () => {
  assert.ok(lookBegin > 0 && aBegin > lookBegin && aEnd > aBegin && lookEnd > aEnd, 'markers exist, in order');
  assert.equal(css.indexOf(A_BEGIN, aBegin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(A_END, aEnd + 1), -1, 'one end marker');
  assert.ok(rules.length >= 20, `the block has rules (${rules.length})`);
});

test('nothing outside the block uses lane A tokens, and off is untouched', () => {
  assert.doesNotMatch(outside, /--egdv-a-/, 'lane A tokens stay in lane A');
  const beforeLook = css.slice(0, lookBegin);
  assert.doesNotMatch(beforeLook, /egd-design-virtual|egdv-|EGD-DESIGN-V2/, 'the stylesheet before the look does not know the look');
});

test('every lane A rule is scoped to the root class', () => {
  for (const rule of rules) for (const selector of rule.selectors) assert.match(selector, SCOPED, `unscoped selector: ${selector}`);
});

test('paint only: no property that can move, resize, hide or blur', () => {
  const PAINT = new Set(['background', 'background-color', 'background-image', 'background-repeat', 'background-position', 'background-size',
    'border-color', 'border-bottom-color', 'border-radius', 'box-shadow', 'color', 'clip-path', 'transition']);
  for (const rule of rules) {
    for (const [name, value] of rule.declarations) {
      if (name.startsWith('--')) { assert.match(name, /^--egdv-(?:a-[\w-]+|shadow-(?:rest|hover|lift))$/, `token ${name}`); continue; }
      assert.ok(PAINT.has(name), `${rule.selectors[0]} sets ${name}`);
      if (name === 'transition') assert.match(value, /^(?:none|(?:(?:background-color|box-shadow|color|border-color) var\(--egdv-dur(?:-fast)?\) var\(--egdv-ease\)(?:, )?)+)$/, `transition ${value}`);
    }
  }
  assert.doesNotMatch(noComments, /\b(?:display|visibility|opacity|backdrop-filter|filter|width|height|margin|padding|inset|top|left|right|bottom|font-size|line-height|transform|content)\s*:/, 'no layout, hiding or blur property');
  assert.doesNotMatch(noComments, /outline\s*:/, 'focus outlines are not touched');
  assert.deepEqual(rules.flatMap(r => r.selectors).filter(sel => /::/.test(sel)), [':root.egd-design-virtual #egd-canvas-viewport::before'], 'no new pseudo-element: only the desk layer that already exists');
  assert.doesNotMatch(noComments, /@(?!media\b)[\w-]+/, 'media queries only');
});

test('no colour literal and no scheme block', () => {
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i);
  assert.doesNotMatch(noComments, /prefers-color-scheme|data-egd-theme/);
});

test('card shadows keep a screen-pixel floor and stay at three layers', () => {
  const d = decl(':root.egd-design-virtual #egd-canvas-viewport');
  assert.equal(d['--egdv-a-k'], 'max(1, 1 / var(--egd-camera-zoom, 1))', 'canvas pixels at 100% and above, screen pixels below');
  const base = { '--egdv-shadow-rest': 'var(--egd-card-shadow)', '--egdv-shadow-hover': 'var(--egd-card-shadow)', '--egdv-shadow-lift': 'var(--egd-card-shadow-active)' };
  const reach = {};
  for (const [name, last] of Object.entries(base)) {
    const parts = layers(d[name].replace(/\s+/g, ' '));
    assert.equal(parts.length, 3, name);
    assert.equal(parts[2], last, `${name} keeps the scheme's own shadow`);
    for (const part of parts.slice(0, 2)) {
      assert.doesNotMatch(part, /inset/);
      for (const length of part.match(/-?\d+px/g)) assert.ok(part.includes(`calc(${length} * var(--egdv-a-k))`), `${name}: ${length} follows the floor`);
    }
    reach[name] = Number(/^0 calc\((\d+)px/.exec(parts[1])[1]);
  }
  assert.ok(reach['--egdv-shadow-rest'] < reach['--egdv-shadow-hover'] && reach['--egdv-shadow-hover'] < reach['--egdv-shadow-lift'], 'rest < hover < focused');
  // The first pass still owns the focused card rule and reads these tokens.
  assert.match(css.slice(lookBegin, aBegin), /\.egd-canvas-card\.egd-entity-active:not\(\.egd-card-fullscreen\) \{[^}]*var\(--egdv-shadow-lift\)/);
});

test('the desk keeps its layers in step', () => {
  const d = decl(':root.egd-design-virtual #egd-canvas-viewport::before');
  assert.equal(layers(d['background-image']).length, 4);
  assert.equal(layers(d['background-repeat']).length, 4);
  assert.equal(layers(d['background-position']).length, 4);
  assert.equal(layers(d['background-size']).length, 4);
  assert.match(d['background-image'], /var\(--egdv-desk-light\)[\s\S]*var\(--egdv-a-desk-shade\)[\s\S]*var\(--egd-wood-veil\)[\s\S]*egdesk-desk-woodgrain\.jpg/);
  assert.match(d['background-size'], /calc\(1254px \* var\(--egd-camera-zoom, 1\)\) calc\(1254px \* var\(--egd-camera-zoom, 1\)\)$/, 'the grain still follows the camera');
});

test('the head rests quiet and wakes on pointer or focus', () => {
  assert.equal(decl(':root.egd-design-virtual .egd-browser-card > .egd-card-header')['border-bottom-color'], 'var(--egdv-a-seam)');
  assert.equal(decl(':root.egd-design-virtual .egd-chat-card .egd-chat-card-header')['border-bottom-color'], 'var(--egdv-a-seam)');
  const dim = rules.filter(r => Object.fromEntries(r.declarations).color === 'var(--egdv-a-icon-rest)');
  assert.equal(dim.length, 1);
  assert.match(dim[0].selectors[0], /\.egd-browser-card:not\(:hover, \.egd-entity-active, :focus-within\) .*:not\(:hover, :focus-visible\)$/, 'never dims a pointed-at, focused or keyboard-focused control');
  assert.equal(decl(':root.egd-design-virtual .egd-card-dot')['background-color'], 'var(--egdv-a-dot-rest)');
  assert.equal(decl(':root.egd-design-virtual .egd-canvas-card:hover .egd-card-dot')['background-color'], 'var(--egd-window-dot-live, var(--egd-on-surface-variant))');
});

test('chat internals: the suggestion slip, the result pill and the slips keep their boxes', () => {
  const slip = decl(':root.egd-design-virtual .egd-codex-run-status[data-testid="chat-membrain-ontology"]');
  assert.equal(slip.background, 'var(--egdv-a-slip)');
  assert.match(slip['clip-path'], /^inset\(3px 8px round var\(--egdv-radius-card\)\)$/, 'inside the row padding (6px 18px), so words and buttons are never cut');
  const pill = decl(':root.egd-design-virtual .egd-codex-result-chip:not(:disabled):hover');
  assert.match(pill['box-shadow'], /^0 0 0 3px var\(--egdv-glow-soft\)$/, 'the pill is a shadow ring: the link does not grow');
  assert.equal(decl(':root.egd-design-virtual .egd-codex-send:disabled')['box-shadow'], 'none');
});

test('more contrast and forced colours get the plain marks back; reduced motion is followed', () => {
  const d = decl(':root.egd-design-virtual', 'prefers-contrast: more');
  assert.equal(d['--egdv-a-seam'], 'var(--egd-outline)');
  assert.equal(d['--egdv-a-icon-rest'], 'var(--egd-on-surface-variant)');
  assert.equal(d['--egdv-a-dot-rest'], 'var(--egd-on-surface-variant)');
  assert.equal(decl(':root.egd-design-virtual .egd-codex-run-status[data-testid="chat-membrain-ontology"]', 'prefers-contrast: more')['clip-path'], 'none');
  assert.equal(decl(':root.egd-design-virtual[data-egd-motion="reduce"] .egd-codex-result-chip').transition, 'none');
  // The system setting is covered by the first pass's catch-all, which must stay.
  assert.match(css.slice(lookBegin, aBegin), /@media \(prefers-reduced-motion: reduce\) \{\n  :root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important; animation: none !important; \}/);
});

function lookProps(scheme) {
  const props = { ...readRootProperties(css, { scheme }) };
  for (const rule of readCssRules(css.slice(lookBegin, lookEnd))) {
    if (rule.selectors.length === 1 && rule.selectors[0] === ':root.egd-design-virtual' && !rule.media.length) {
      for (const [name, value] of rule.declarations) if (name.startsWith('--')) props[name] = value;
    }
  }
  return props;
}
for (const scheme of ['light', 'dark']) {
  test(`contrast on the new faces (${scheme})`, () => {
    const props = lookProps(scheme);
    const color = expression => { const c = resolveColor(expression, props); assert.ok(c, `${expression} resolves`); return c; };
    const paper = color('var(--egd-surface-elevated)');
    const restPill = color(decl(':root.egd-design-virtual .egd-browser-card:not(:hover, .egd-entity-active, :focus-within) .egd-card-omnibox:not(:hover, :focus-within)').background);
    const slip = color('var(--egdv-a-slip)');
    for (const [name, face] of [['rest pill', restPill], ['suggestion slip', slip], ['question slip', color('var(--egdv-well)')]]) {
      for (const ink of ['--egd-on-surface', '--egd-on-surface-variant']) {
        const ratio = contrastRatio(color(`var(${ink})`), face, paper);
        assert.ok(ratio >= 4.5, `${scheme} ${ink} on ${name}: ${ratio.toFixed(2)}`);
      }
    }
    // Resting icons are non-text marks: 3:1 on the head.
    const icon = contrastRatio(color('var(--egdv-a-icon-rest)'), paper);
    assert.ok(icon >= 3, `${scheme} resting icon: ${icon.toFixed(2)}`);
    const full = contrastRatio(color('var(--egd-on-surface-variant)'), paper);
    assert.ok(icon < full, 'resting icons are quieter than awake ones');
    // The filled confirm chip of the suggestion keeps its own pair.
    assert.ok(contrastRatio(color('var(--egd-on-primary)'), color('var(--egd-primary)')) >= 4.5);
  });
}
