// Round m design third pass, lane A1 (L198): browser and chat card internals. Holds: the lane's rules sit between its two
// markers, are scoped to the root class, only paint, use no colour literal, never blur or hide anything, keep focus marks,
// let resting chrome fade only while the card is not pointed at / focused / tabbed into, and keep the promised contrast.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const A1_BEGIN = '/* EGD-DESIGN-V3-A1-BEGIN', A1_END = '/* EGD-DESIGN-V3-A1-END */';
const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
const aBegin = css.indexOf(A1_BEGIN), aEnd = css.indexOf(A1_END);
const block = css.slice(aBegin, aEnd + A1_END.length);
const outside = css.slice(0, aBegin) + css.slice(aEnd + A1_END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;
const REST = ':not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within)';
const REST_TOKENS = ['--egdv-a1-icon-rest', '--egdv-a1-text-rest', '--egdv-a1-dot-rest', '--egdv-a1-grip-rest', '--egdv-a1-pill-rest'];
const plain = value => value.replace(/\s*!important$/, '');
const decl = (selector, media = null) => {
  const rule = rules.find(r => r.selectors.includes(selector) && (media ? r.media.some(m => m.includes(media)) : !r.media.length));
  assert.ok(rule, `rule exists: ${selector}`);
  return Object.fromEntries(rule.declarations.map(([name, value]) => [name, plain(value)]));
};

test('lane A1 is one marked block inside the look', () => {
  assert.ok(lookBegin > 0 && aBegin > lookBegin && aEnd > aBegin && lookEnd > aEnd, 'markers exist, in order');
  assert.equal(css.indexOf(A1_BEGIN, aBegin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(A1_END, aEnd + 1), -1, 'one end marker');
  assert.ok(rules.length >= 50, `the block has rules (${rules.length})`);
});

test('nothing outside the block uses lane A1 tokens, and off is untouched', () => {
  assert.doesNotMatch(outside, /--egdv-a1-/, 'lane A1 tokens stay in lane A1');
  assert.doesNotMatch(css.slice(0, lookBegin), /egd-design-virtual|egdv-|EGD-DESIGN-V[23]/, 'the stylesheet before the look does not know the look');
  // The lane leans only on the first pass and on itself (other lanes may change their own tokens freely).
  for (const name of noComments.match(/--egdv-[\w-]+/g)) assert.match(name, /^--egdv-(?:a1-[\w-]+|radius-(?:pill|card|control)|ease|well)$/, `token ${name}`);
});

test('every lane A1 rule is scoped to the root class', () => {
  for (const rule of rules) for (const selector of rule.selectors) assert.match(selector, SCOPED, `unscoped selector: ${selector}`);
});

test('paint only: no property that can move, resize, hide or blur', () => {
  const PAINT = new Set(['background', 'background-color', 'border-color', 'border-top-color', 'border-bottom-color', 'border-radius',
    'box-shadow', 'color', 'opacity', 'transition']);
  for (const rule of rules) {
    for (const [name, value] of rule.declarations) {
      if (name.startsWith('--')) { assert.match(name, /^--egdv-a1-[\w-]+$/, `token ${name}`); continue; }
      assert.ok(PAINT.has(name), `${rule.selectors[0]} sets ${name}`);
      if (name === 'transition') assert.match(value, /^(?:none|(?:(?:background-color|box-shadow|color|border-color|opacity) var\(--egdv-a1-dur\) var\(--egdv-ease\)(?:, )?)+)$/, `transition ${value}`);
      if (name === 'opacity') assert.equal(value, 'var(--egdv-a1-grip-rest)', 'opacity only fades the resting grip');
    }
  }
  assert.doesNotMatch(noComments, /(?<![\w-])(?:display|visibility|backdrop-filter|filter|clip-path|width|height|margin|padding|inset|top|left|right|bottom|font-size|font|line-height|transform|content|position|flex|gap)\s*:/, 'no layout, hiding or blur property');
  assert.doesNotMatch(noComments, /(?<![\w-])outline/, 'focus outlines are not touched');
  assert.deepEqual(rules.flatMap(r => r.selectors).filter(sel => /::/.test(sel)), [], 'no pseudo-element');
  assert.doesNotMatch(noComments, /@(?!media\b)[\w-]+/, 'media queries only');
});

test('no colour literal and no scheme block', () => {
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i);
  assert.doesNotMatch(noComments, /prefers-color-scheme|data-egd-theme/);
});

test('motion sits between 160 and 200ms and can be turned off', () => {
  const ms = Number(/^(\d+)ms$/.exec(decl(':root.egd-design-virtual')['--egdv-a1-dur'])[1]);
  assert.ok(ms >= 160 && ms <= 200, `${ms}ms`);
  const off = rules.find(r => r.selectors[0].startsWith(':root.egd-design-virtual[data-egd-motion="reduce"] '));
  assert.deepEqual(off.declarations, [['transition', 'none']]);
  // Every class that got a transition here is in the 'always reduce' list.
  for (const rule of rules.filter(r => r !== off && r.declarations.some(([name]) => name === 'transition'))) {
    for (const cls of rule.selectors.join(' ').replace(/^.*?virtual\s/, '').match(/\.egd-(?!browser-card|chat-card\b|codex-footer|codex-run-status|codex-user-input\b|context-suggest\b)[\w-]+/g) ?? []) {
      assert.ok(off.selectors[0].includes(cls), `${cls} is in the reduce list`);
    }
  }
  assert.match(css.slice(lookBegin, aBegin), /@media \(prefers-reduced-motion: reduce\) \{\n  :root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important; animation: none !important; \}/, 'the system setting is covered by the first pass');
});

test('resting chrome fades only on a card with no pointer, no focus and no keyboard focus inside', () => {
  const resting = rules.filter(r => !r.media.length && r.declarations.some(([name, value]) => !name.startsWith('--') && REST_TOKENS.some(t => value.includes(`var(${t})`))));
  assert.ok(resting.length >= 8, `resting rules (${resting.length})`);
  for (const rule of resting) for (const selector of rule.selectors) {
    assert.match(selector, /^:root\.egd-design-virtual (?::is\(\.egd-browser-card, \.egd-chat-card\)|\.egd-browser-card|\.egd-chat-card):not\(:hover, \.egd-entity-active, \.egd-card-fullscreen, :focus-within\) /, `wakes on pointer, focused card and focus-within: ${selector}`);
  }
  // Buttons that can take the keyboard are never dimmed while they hold it.
  for (const rule of resting) for (const selector of rule.selectors) {
    if (/nav-btn|card-menu\)|chat-card-action|engine-chip|input-tray|card-dot|board-menu/.test(selector)) assert.match(selector, /:focus-visible/, selector);
  }
  // Nothing else in the block sets a text or icon colour, so an awake card shows the inks of the rules before this block.
  const colours = rules.filter(r => !r.media.length && r.declarations.some(([name]) => name === 'color'));
  for (const rule of colours) assert.ok(resting.includes(rule), `colour only in resting rules: ${rule.selectors[0]}`);
  assert.ok(colours.every(r => r.selectors.every(s => s.includes(REST))));
});

test('more contrast and forced colours: nothing rests faint, outlines and rules return', () => {
  const d = decl(':root.egd-design-virtual', 'prefers-contrast: more');
  const rule = rules.find(r => r.media.some(m => m.includes('prefers-contrast: more')));
  assert.ok(rule.media.some(m => m.includes('forced-colors: active')));
  assert.equal(d['--egdv-a1-icon-rest'], 'var(--egd-on-surface-variant)');
  assert.equal(d['--egdv-a1-text-rest'], 'var(--egd-on-surface-variant)');
  assert.equal(d['--egdv-a1-dot-rest'], 'var(--egd-on-surface-variant)');
  assert.equal(d['--egdv-a1-grip-rest'], '.7', 'the grip of the rules before the look');
  assert.equal(d['--egdv-a1-pill-rest'], 'var(--egdv-well)');
  assert.equal(d['--egdv-a1-line'], 'var(--egd-outline)');
  assert.equal(d['--egdv-a1-edge'], 'var(--egd-outline)');
  // Every outline this lane removes goes through the one edge token, every rule through the line token.
  for (const r of rules) for (const [name, value] of r.declarations) {
    if (name === 'border-color' && !/:focus\b/.test(r.selectors[0])) assert.equal(plain(value), 'var(--egdv-a1-edge)', r.selectors[0]);
    if (name === 'border-top-color' || name === 'border-bottom-color') assert.equal(value, 'var(--egdv-a1-line)', r.selectors[0]);
  }
});

test('controls are tonal pills; fields are wells whose ring appears only while typing', () => {
  const base = decl(':root.egd-design-virtual');
  const pct = name => Number(/var\(--egd-on-surface\) (\d+)%, transparent\)$/.exec(base[name])[1]);
  assert.ok(pct('--egdv-a1-tone') >= 4 && pct('--egdv-a1-tone') <= 6, 'rest tone about 5% ink');
  assert.ok(pct('--egdv-a1-tone-hover') > pct('--egdv-a1-tone') && pct('--egdv-a1-tone-press') > pct('--egdv-a1-tone-hover'), 'rest < pointer < press');
  assert.equal(base['--egdv-a1-edge'], 'transparent');
  for (const selector of ['button.egd-codex-engine-chip', '.egd-codex-result-chip', '.egd-codex-footer .egd-chat-input-tray > button', '.egd-codex-footer .egd-chat-input-chip', '.egd-codex-stop']) {
    const d = decl(`:root.egd-design-virtual ${selector}`);
    assert.equal(d['border-color'], 'var(--egdv-a1-edge)', selector);
    assert.equal(d['border-radius'], 'var(--egdv-radius-pill)', selector);
    assert.equal(d.background, 'var(--egdv-a1-tone)', selector);
  }
  // The filled primary chip (the main action) is left alone.
  for (const r of rules) for (const s of r.selectors) if (/\.egd-codex-chip(?![\w-])/.test(s) && r.declarations.some(([n]) => n === 'background')) assert.match(s, /:not\(\.egd-codex-chip-primary/, s);
  assert.doesNotMatch(noComments, /egd-codex-send/, 'the send button keeps the earlier passes');
  // Composer: the lane's well applies only without focus, so the first pass's focus line and ring win while typing.
  const well = decl(':root.egd-design-virtual .egd-codex-input-row:not(:focus-within)');
  assert.equal(well['border-color'], 'var(--egdv-a1-edge)');
  assert.equal(well.background, 'var(--egdv-a1-well)');
  assert.match(base['--egdv-a1-well-shade'], /^inset 0 1px 2px /);
  assert.match(css.slice(lookBegin, aBegin), /\.egd-codex-input-row:focus-within \{\n  border-color: var\(--egd-focus-border\);[^}]*box-shadow: 0 0 0 3px var\(--egd-card-focus-ring\);/);
  const field = ':root.egd-design-virtual .egd-codex-user-input :is(input[type="text"], input[type="password"])';
  assert.equal(decl(`${field}:not(:focus)`)['border-color'], 'var(--egdv-a1-edge)');
  assert.equal(decl(`${field}:focus`)['border-color'], 'var(--egd-focus-border)');
  assert.equal(decl(`${field}:focus`)['box-shadow'], '0 0 0 3px var(--egd-card-focus-ring)');
  // On the already toned ink slip nothing goes past the rest tone on pointing.
  for (const r of rules) for (const s of r.selectors) if (/egd-context-suggest/.test(s)) for (const [n, v] of r.declarations) if (n === 'background' && /:hover/.test(s)) assert.equal(v, 'var(--egdv-a1-tone)', s);
  // Bubbles: two flat tones without outlines.
  assert.deepEqual(decl(':root.egd-design-virtual .egd-codex-bubble-user'), { background: 'var(--egdv-a1-mine)', 'box-shadow': 'none' });
  assert.deepEqual(decl(':root.egd-design-virtual :is(.egd-codex-bubble-assistant, .egd-codex-bubble-system)'), { 'border-color': 'var(--egdv-a1-edge)', background: 'var(--egdv-a1-theirs)' });
  assert.match(base['--egdv-a1-mine'], /var\(--egd-primary\)/);
  assert.match(base['--egdv-a1-theirs'], /var\(--egd-on-surface\)/);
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
  test(`contrast: awake chrome returns, faces keep their words (${scheme})`, () => {
    const props = lookProps(scheme);
    const color = expression => { const c = resolveColor(expression, props); assert.ok(c, `${expression} resolves`); return c; };
    const paper = color('var(--egd-surface-elevated)');
    const ink = color('var(--egd-on-surface)'), muted = color('var(--egd-on-surface-variant)');
    // Awake (pointer, focused card, focus-within): the resting rules no longer match, so head icons and words use the base
    // muted ink on the head paper, with or without a pointed-at pill behind them.
    assert.ok(contrastRatio(muted, paper) >= 4.5, `${scheme} awake chrome on the head`);
    for (const face of ['--egdv-a1-tone', '--egdv-a1-tone-hover']) {
      const ratio = contrastRatio(muted, color(`var(${face})`), paper);
      assert.ok(ratio >= 4.5, `${scheme} muted ink on ${face}: ${ratio.toFixed(2)}`);
    }
    assert.ok(contrastRatio(ink, color('var(--egdv-a1-tone-press)'), paper) >= 4.5);
    assert.ok(contrastRatio(muted, color('var(--egdv-a1-tone-press)'), paper) >= 3, 'a pressed icon');
    // Resting: quieter than awake, still a visible mark.
    for (const [token, floor] of [['--egdv-a1-icon-rest', 1.6], ['--egdv-a1-text-rest', 2.2]]) {
      const ratio = contrastRatio(color(`var(${token})`), paper);
      assert.ok(ratio >= floor && ratio < contrastRatio(muted, paper), `${scheme} ${token}: ${ratio.toFixed(2)}`);
    }
    // Words on the two bubble tones, the well, and pills lying on a bubble-toned slip.
    for (const face of ['--egdv-a1-mine', '--egdv-a1-theirs', '--egdv-a1-well']) {
      for (const [name, c] of [['ink', ink], ['muted', muted]]) {
        const ratio = contrastRatio(c, color(`var(${face})`), paper);
        assert.ok(ratio >= 4.5, `${scheme} ${name} on ${face}: ${ratio.toFixed(2)}`);
      }
    }
    const inkSlip = color('var(--egdv-a1-slip)');
    for (const [name, c] of [['ink', ink], ['muted', muted]]) {
      assert.ok(contrastRatio(c, inkSlip, paper) >= 4.5, `${scheme} ${name} on the ink slip`);
      const ratio = contrastRatio(c, color('var(--egdv-a1-tone)'), inkSlip);
      assert.ok(ratio >= 4.5, `${scheme} ${name} on a pointed-at row or pill of the ink slip: ${ratio.toFixed(2)}`);
    }
    assert.ok(contrastRatio(ink, color('var(--egdv-a1-tone-hover)'), inkSlip) >= 4.5, 'pressed on the ink slip');
    // Suggestion buttons (primary words) on a pill on the second pass's slip.
    const slip = color('color-mix(in srgb, var(--egd-primary) 6%, var(--egd-surface-elevated))');
    assert.ok(contrastRatio(color('var(--egd-primary)'), color('var(--egdv-a1-tone)'), slip) >= 4.5, `${scheme} primary on a pill on the slip`);
    for (const r of rules) for (const s of r.selectors) if (/chat-membrain-ontology/.test(s)) for (const [n, v] of r.declarations) if (n === 'background') assert.equal(v, 'var(--egdv-a1-tone)', 'the pill on the tinted slip never darkens');
    assert.ok(contrastRatio(color('var(--egd-on-primary)'), color('var(--egd-primary)')) >= 4.5, 'the filled main action');
  });
}
