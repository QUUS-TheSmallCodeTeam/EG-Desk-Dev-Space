// Round m design v3, lane A2 (L199): the insides of the Terminal, Memo, File and Ontology cards and the Board member check
// card, in the egd-design-virtual look. Holds: (1) the lane writes only between its two markers, scoped to the root class;
// (2) paint only (no size, position, hiding, backdrop-filter, colour literal); (3) keyboard focus marks stay and fields get
// a primary ring only while focused; (4) chrome rests quiet only where allowed and never with 'more contrast';
// (5) contrast in both schemes, including the Terminal's dark face; (6) reduced motion is followed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  compositeOver, contrastRatio, readCssRules, readRootProperties, resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const A_BEGIN = '/* EGD-DESIGN-V2-A-BEGIN', B_BEGIN = '/* EGD-DESIGN-V2-B-BEGIN', B_END = '/* EGD-DESIGN-V2-B-END */';
const A1_END = '/* EGD-DESIGN-V3-A1-END */';
const BEGIN = '/* EGD-DESIGN-V3-A2-BEGIN', END = '/* EGD-DESIGN-V3-A2-END */';
const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END), begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const CARDS = ['.egd-terminal-card', '.egd-ontology-card', '.egd-file-card', '.egd-memo-card', '.egd-board-missing'];
const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;
const CONTRAST_MEDIA = '(prefers-contrast: more), (forced-colors: active)';
const CALM_MEDIA = '(prefers-contrast: no-preference)';
const MOTION_MEDIA = '(prefers-reduced-motion: no-preference)';
const LIVE = ':not(:is(.egd-entity-active, :hover, :focus-within))';

test('lane A2 is one marked block, last inside the look, after lane A1', () => {
  assert.ok(lookBegin > 0 && begin > css.indexOf(A1_END) && css.indexOf(A1_END) > lookBegin && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  assert.ok(rules.length >= 50, `the block has rules (${rules.length})`);
});

test('off is unchanged: the lane\'s names appear nowhere outside its block', () => {
  const outside = css.slice(0, begin) + css.slice(end + END.length);
  assert.doesNotMatch(outside, /--egdv-a2-/);
  assert.doesNotMatch(css.slice(0, lookBegin), /egd-design-virtual/, 'nothing before the look names the root class');
});

test('every rule is scoped to the root class and names one of the five cards', () => {
  for (const rule of rules) {
    for (const selector of rule.selectors) {
      assert.match(selector, SCOPED, `unscoped selector: ${selector}`);
      assert.ok(CARDS.some(card => selector.includes(card)), `not an A2 card rule: ${selector}`);
      assert.doesNotMatch(selector, /egd-browser-card|egd-chat-card|#egd-/, `outside lane A2: ${selector}`);
    }
  }
});

test('paint only: no size, position or hiding', () => {
  const ALLOWED = new Set(['background', 'color', 'opacity', 'box-shadow', 'border-radius', 'border-color', 'border-top-color',
    'border-bottom-color', 'font-weight', 'transition']);
  for (const rule of rules) {
    for (const [name, value] of rule.declarations) {
      if (name.startsWith('--')) { assert.match(name, /^--egdv-a2-/, `lane A2 declares only its own tokens, found ${name}`); continue; }
      assert.ok(ALLOWED.has(name), `${rule.selectors[0]} sets ${name}`);
      if (name === 'opacity') assert.equal(value, 'var(--egdv-a2-rest)', `${rule.selectors[0]} opacity ${value}`);
      if (name === 'border-radius') assert.match(value, /^var\(--egdv-radius-(?:pill|control)\)$/, 'corners come from the shared tokens');
      if (name === 'transition' && value !== 'none') {
        for (const part of value.split(/,\s*/)) assert.match(part, /^(?:opacity|background-color|border-color|box-shadow) var\(--egdv-dur\) var\(--egdv-ease\)$/, part);
      }
    }
  }
  assert.doesNotMatch(noComments, /(?:^|[\s;{])(?:display|visibility|backdrop-filter|filter|outline|outline-offset|width|height|min-width|min-height|padding|margin|font-size|letter-spacing|position|transform|inset|top|left|right|bottom|flex|gap)\s*:/m);
  assert.doesNotMatch(noComments, /!important/);
});

test('no colour literal, no scheme block, no at-rule other than media', () => {
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  assert.doesNotMatch(noComments, /prefers-color-scheme|data-egd-theme/);
  for (const m of noComments.matchAll(/@([\w-]+)/g)) assert.equal(m[1], 'media');
});

test('the card box stays with lane T: on the card itself the lane declares tokens only, and redefines no shared token', () => {
  for (const rule of rules) {
    const onCard = rule.selectors.some(selector => {
      const rest = selector.replace(SCOPED, '').trim();
      return CARDS.includes(rest) || /^:is\((?:\.[\w-]+,?\s*)+\)$/.test(rest);
    });
    if (!onCard) continue;
    for (const [name] of rule.declarations) assert.match(name, /^--egdv-a2-/, `${rule.selectors[0]} sets ${name} on the card box`);
  }
  assert.doesNotMatch(noComments, /--egdv-(?!a2-)[\w-]+\s*:/, 'shared and earlier lanes\' tokens are used, not redefined');
});

test('keyboard focus stays: no outline is touched, a borderless field is only borderless while not focused, focus adds a primary ring', () => {
  const fields = rules.filter(rule => !rule.media.length && rule.selectors.some(s => /egd-memo-text/.test(s)));
  const flat = fields.find(rule => rule.declarations.some(([n, v]) => n === 'border-color' && v === 'transparent'));
  assert.ok(flat);
  for (const s of flat.selectors) assert.match(s, /:not\(:focus-visible\)$/, s);
  const focused = fields.find(rule => rule.selectors.every(s => /\):focus-visible$/.test(s)));
  assert.ok(focused, 'a focused field has its own rule');
  assert.deepEqual(Object.fromEntries(focused.declarations), { 'border-color': 'var(--egd-primary)', 'box-shadow': '0 0 0 3px var(--egdv-a2-ring)' });
  for (const rule of rules) for (const s of rule.selectors) {
    if (/\.egd-memo-missing button/.test(s) && rule.declarations.some(([n, v]) => n === 'border-color' && v === 'transparent')) assert.match(s, /:not\(\[aria-pressed="true"\]\)/, s);
    if (/\.egd-terminal-run-chip/.test(s)) assert.match(s, /:not\(\[data-outcome="failed"\], \[data-outcome="passed"\]\)/, 'outcome chips keep their state edge');
  }
});

test('chrome rests quiet only on a card that is not focused, hovered or holding focus, and never with more contrast', () => {
  const resting = rules.filter(rule => rule.declarations.some(([name]) => name === 'opacity'));
  assert.equal(resting.length, 3);
  for (const rule of resting) {
    assert.deepEqual(rule.media, [CALM_MEDIA], rule.selectors[0]);
    for (const s of rule.selectors) assert.ok(s.includes(LIVE), s);
    assert.deepEqual(rule.declarations, [['opacity', 'var(--egdv-a2-rest)']]);
  }
  assert.doesNotMatch(resting.map(rule => rule.selectors.join(',')).join(','), /title\b|egd-card-dots|egd-window-kind-icon/, 'titles, window dots and kind icons are not faded here');
});

test('motion: paint only, 160 to 200ms, off with reduced motion (system and Settings)', () => {
  const root = readRootProperties(css, { scheme: 'light' });
  const lookRoot = readCssRules(css.slice(lookBegin, css.indexOf(A_BEGIN))).find(rule => rule.selectors[0] === ':root.egd-design-virtual' && !rule.media.length);
  const dur = Number.parseInt(Object.fromEntries(lookRoot.declarations)['--egdv-dur'] ?? root['--egdv-dur'], 10);
  assert.ok(dur >= 160 && dur <= 200, `--egdv-dur ${dur}`);
  const moving = rules.filter(rule => rule.declarations.some(([name, value]) => name === 'transition' && value !== 'none'));
  assert.equal(moving.length, 1);
  assert.deepEqual(moving[0].media, [MOTION_MEDIA]);
  const off = rules.filter(rule => rule.selectors[0].startsWith(':root.egd-design-virtual[data-egd-motion="reduce"]'));
  assert.equal(off.length, 1);
  assert.deepEqual(off[0].declarations, [['transition', 'none']]);
  const parts = moving[0].selectors.join(' ').match(/\.egd-(?!terminal-card|ontology-card|file-card|memo-card|design)[\w-]+(?: button)?/g);
  for (const part of new Set(parts)) {
    if (part === '.egd-board-missing button') { assert.ok(off[0].selectors[0].includes('.egd-board-missing') && /, button\)$/.test(off[0].selectors[0])); continue; }
    assert.ok(off[0].selectors[0].includes(part), `Settings '항상 줄이기' covers ${part}`);
  }
});

// ---- colours, resolved where the browser resolves them: on the card ----
const allRules = readCssRules(css);
const lookRules = readCssRules(css.slice(lookBegin, css.indexOf(A_BEGIN)));
const bRules = readCssRules(css.slice(css.indexOf(B_BEGIN), css.indexOf(B_END)));
const terminalTokens = Object.fromEntries(allRules.find(rule => rule.selectors.length === 1 && rule.selectors[0] === '.egd-terminal-card'
  && rule.declarations.some(([name]) => name === '--egd-terminal-bg')).declarations.filter(([name]) => name.startsWith('--')));
function cardProps(card, scheme) {
  // The Ontology card re-declares the light palette on itself, so it is light in both schemes.
  const props = { ...readRootProperties(css, { scheme: card === '.egd-ontology-card' ? 'light' : scheme }) };
  for (const rule of lookRules) {
    if (rule.selectors.length === 1 && rule.selectors[0] === ':root.egd-design-virtual' && !rule.media.length) {
      for (const [name, value] of rule.declarations) if (name.startsWith('--')) props[name] = value;
    }
  }
  if (card === '.egd-terminal-card') Object.assign(props, terminalTokens);
  for (const rule of bRules) {
    if (rule.media.length || rule.selectors.length !== 1 || rule.selectors[0] !== `:root.egd-design-virtual ${card}`) continue;
    for (const [name, value] of rule.declarations) props[name] = value;
  }
  for (const rule of rules) {
    if (rule.media.length) continue;
    const applies = rule.selectors.some(s => { const rest = s.replace(SCOPED, '').trim(); return rest === card || (/^:is\(/.test(rest) && rest.includes(card)); });
    if (!applies) continue;
    for (const [name, value] of rule.declarations) if (name.startsWith('--egdv-a2-')) props[name] = value;
  }
  return props;
}
const INKS = {
  '.egd-terminal-card': ['--egd-terminal-ink', '--egd-terminal-muted'],
  '.egd-ontology-card': ['--egd-on-surface', '--egd-on-surface-variant'],
  '.egd-file-card': ['--egd-on-surface', '--egd-on-surface-variant'],
  '.egd-memo-card': ['--egd-on-surface', '--egd-on-surface-variant'],
  '.egd-board-missing': ['--egd-on-surface', '--egd-on-surface-variant'],
};
const HEAD_FACES = ['--egdv-b-head-top', '--egdv-b-head-top-active', '--egdv-b-head-base'];
const colorOf = (props, label) => expr => { const c = resolveColor(expr, props); assert.ok(c, `${label} ${expr} resolves`); return c; };

test('each card declares the pill, hairline and rest tokens', () => {
  for (const card of CARDS) {
    const props = cardProps(card, 'light');
    for (const name of ['--egdv-a2-ink', '--egdv-a2-face', '--egdv-a2-pill', '--egdv-a2-pill-hover', '--egdv-a2-pill-press', '--egdv-a2-hair', '--egdv-a2-rest']) assert.ok(props[name], `${card} ${name}`);
    assert.ok(Number(props['--egdv-a2-rest']) >= 0.55 && Number(props['--egdv-a2-rest']) < 1, `${card} rest opacity`);
  }
  // Step sizes: about 5% on paper and 8% on the Terminal, pointer +4, press +7.
  const pct = (card, name) => Number(/(\d+)%/.exec(cardProps(card, 'light')[name])[1]);
  assert.deepEqual(['--egdv-a2-pill', '--egdv-a2-pill-hover', '--egdv-a2-pill-press'].map(n => pct('.egd-file-card', n)), [5, 9, 12]);
  assert.deepEqual(['--egdv-a2-pill', '--egdv-a2-pill-hover', '--egdv-a2-pill-press'].map(n => pct('.egd-terminal-card', n)), [8, 12, 15]);
});

for (const scheme of ['light', 'dark']) {
  test(`words keep 4.5:1 on every pill, well and band; live chrome is at full strength (${scheme})`, () => {
    for (const card of CARDS) {
      const props = cardProps(card, scheme);
      const color = colorOf(props, `${scheme} ${card}`);
      const face = color('var(--egdv-a2-face)');
      const grounds = [['face', face]];
      if (card !== '.egd-board-missing') for (const name of HEAD_FACES) grounds.push([name, compositeOver(color(`var(${name})`), face)]);
      const tones = ['--egdv-a2-pill', '--egdv-a2-pill-hover', '--egdv-a2-pill-press'];
      // The stronger pill carries only the full ink (the button inherits it from the band); it is checked below.
      if (card === '.egd-terminal-card') tones.push('--egdv-a2-band');
      else tones.push('--egdv-a2-well');
      const faces = [...grounds];
      for (const [groundName, ground] of grounds) for (const tone of tones) faces.push([`${tone} on ${groundName}`, compositeOver(color(`var(${tone})`), ground)]);
      for (const [faceName, onFace] of faces) {
        // A pill always carries the card's full ink (see 'pills carry the full ink' below); wells, bands and bare faces also hold quiet words.
        const inks = /pill/.test(faceName) ? INKS[card].slice(0, 1) : INKS[card];
        for (const ink of inks) {
          const ratio = contrastRatio(color(`var(${ink})`), onFace);
          assert.ok(ratio >= 4.5, `${scheme} ${card} ${ink} on ${faceName}: ${ratio.toFixed(2)}`);
        }
      }
      // At rest the same words are mixed toward the head at the rest opacity: quiet, but still there (2.5:1 or more).
      if (card !== '.egd-board-missing') {
        const rest = Number(props['--egdv-a2-rest']);
        for (const name of HEAD_FACES.filter(n => !n.endsWith('-active'))) { // a focused card never rests
          const head = compositeOver(color(`var(${name})`), face);
          const ink = color(`var(${INKS[card][1]})`);
          const ratio = contrastRatio(compositeOver({ ...ink, a: (ink.a ?? 1) * rest }, head), head);
          assert.ok(ratio >= 2.5, `${scheme} ${card} resting word on ${name}: ${ratio.toFixed(2)}`);
        }
      }
    }
  });

  test(`filled main actions, the Terminal's stronger pill, the frame's shell row and the Ontology tools read (${scheme})`, () => {
    const memo = cardProps('.egd-memo-card', scheme), color = colorOf(memo, scheme);
    for (const fill of ['var(--egd-primary)', 'var(--egd-primary-strong)', 'color-mix(in srgb, var(--egd-primary) 60%, var(--egd-on-surface))']) {
      const ratio = contrastRatio(color('var(--egd-on-primary)'), color(fill));
      assert.ok(ratio >= 4.5, `${scheme} on-primary on ${fill}: ${ratio.toFixed(2)}`);
    }
    for (const paper of ['var(--egd-note)', 'var(--egd-note-soft)']) {
      const ratio = contrastRatio(color('var(--egd-primary)'), color(paper));
      assert.ok(ratio >= 3, `${scheme} the filled button stands off ${paper}: ${ratio.toFixed(2)}`);
    }
    const terminal = cardProps('.egd-terminal-card', scheme), t = colorOf(terminal, 'terminal');
    const bg = t('var(--egd-terminal-bg)');
    for (const pct of [18, 22, 25]) {
      const fill = compositeOver(t(`color-mix(in srgb, var(--egd-terminal-ink) ${pct}%, transparent)`), compositeOver(t('var(--egdv-a2-band)'), bg));
      assert.ok(contrastRatio(t('var(--egd-terminal-ink)'), fill) >= 4.5, `terminal ink on the ${pct}% pill`);
    }
    // Values kept for the page inside the frame (terminal.html); nothing in this sheet can paint that page.
    const control = t('var(--egdv-a2-frame-control)'), controlLine = t('var(--egdv-a2-frame-control-line)');
    assert.equal(t('var(--egdv-a2-frame-line)').a, 1);
    assert.equal(control.a, 1, 'the frame gets opaque values (it paints them on its own page)');
    assert.deepEqual(controlLine, control, 'the shell picker and button have no visible box');
    assert.ok(contrastRatio(t('var(--egd-terminal-muted)'), control) >= 4.5, 'muted words on the frame control');
    assert.ok(contrastRatio(control, bg) < contrastRatio(t('var(--egd-terminal-control)'), bg) + 0.01, 'the control is no louder than before');
    const onto = cardProps('.egd-ontology-card', scheme), o = colorOf(onto, 'ontology');
    for (const under of ['var(--egd-surface)', 'var(--egd-surface-elevated)']) {
      const plate = compositeOver(o('color-mix(in srgb, var(--egd-surface-elevated) 86%, transparent)'), o(under));
      assert.ok(contrastRatio(o('var(--egd-on-surface)'), plate) >= 4.5, 'tool glyph');
      for (const pct of [10, 17]) {
        const hot = compositeOver(o(`color-mix(in srgb, var(--egd-primary) ${pct}%, transparent)`), plate);
        const ratio = contrastRatio(o('var(--egd-primary)'), hot);
        assert.ok(ratio >= 4.5, `ontology primary glyph on ${pct}% over ${under}: ${ratio.toFixed(2)}`);
      }
    }
  });
}

test('pills carry the full ink: the Board control, Chat attach and the plain run chip are set to it here', () => {
  const colorOfRule = part => rules.find(rule => !rule.media.length && rule.selectors.some(s => s.endsWith(part)) && rule.declarations.some(([n]) => n === 'color'))?.declarations.find(([n]) => n === 'color')[1];
  assert.equal(colorOfRule('.egd-desk-window-board-menu'), 'var(--egdv-a2-ink)');
  assert.equal(colorOfRule('.egd-file-chat-attach'), 'var(--egdv-a2-ink)');
  assert.equal(colorOfRule('.egd-terminal-run-chip:not([data-outcome="failed"], [data-outcome="passed"])'), 'var(--egd-terminal-ink)');
  assert.equal(cardProps('.egd-terminal-card', 'light')['--egdv-a2-ink'], 'var(--egd-terminal-ink)');
  for (const card of CARDS.slice(1)) assert.equal(cardProps(card, 'light')['--egdv-a2-ink'], 'var(--egd-on-surface)');
});

test('more contrast and forced colours: edges come back solid and nothing is left faded', () => {
  const inContrast = rules.filter(rule => rule.media.length === 1 && rule.media[0] === CONTRAST_MEDIA);
  const edge = part => inContrast.find(rule => rule.selectors.some(s => s.includes(part)) && rule.declarations.some(([n, v]) => /^border(?:-top|-bottom)?-color$/.test(n) && !/transparent|color-mix|egdv/.test(v)));
  for (const part of ['.egd-terminal-close-confirm button', '.egd-terminal-run-result-close', '.egd-file-chat-attach', '.egdesk-file-toolbar button', '.egd-memo-text',
    '.egd-desk-window-actions button', '.egd-memo-missing button', '.egd-memo-reply', '.egd-ontology-stage-mini-tools', '.egd-board-missing button']) {
    assert.ok(edge(part), `${part} gets a solid edge back`);
  }
  for (const rule of inContrast) for (const [name, value] of rule.declarations) {
    assert.notEqual(name, 'opacity');
    assert.doesNotMatch(value, /transparent\)|egdv-a2-(?:pill|hair|well)/, `${rule.selectors[0]} ${name}`);
  }
  assert.ok(!rules.some(rule => rule.media.length === 0 && rule.declarations.some(([n]) => n === 'opacity')), 'fading sits behind prefers-contrast: no-preference');
  const frameBack = Object.fromEntries(inContrast.find(rule => rule.selectors[0] === ':root.egd-design-virtual .egd-terminal-card').declarations);
  assert.deepEqual(frameBack, { '--egdv-a2-frame-line': 'var(--egd-terminal-line)', '--egdv-a2-frame-control': 'var(--egd-terminal-control)', '--egdv-a2-frame-control-line': 'var(--egd-terminal-control-line)' });
});
