// Round m design v2, lane B (L190): tool card heads (Terminal, Ontology, File, Memo) and their type hierarchy, inside
// the egd-design-virtual look. Holds: (1) the lane writes only between its two markers and every rule is scoped;
// (2) it only paints (no size, position or hiding) and stays off the shared card body; (3) contrast in both schemes,
// including the Terminal's dark face; (4) reduced motion and more contrast are followed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  compositeOver, contrastRatio, readCssRules, readRootProperties, resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', A_BEGIN = '/* EGD-DESIGN-V2-A-BEGIN';
const BEGIN = '/* EGD-DESIGN-V2-B-BEGIN', END = '/* EGD-DESIGN-V2-B-END */';
const lookBegin = css.indexOf(LOOK_BEGIN), aBegin = css.indexOf(A_BEGIN), begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const CARDS = ['.egd-terminal-card', '.egd-ontology-card', '.egd-file-card', '.egd-memo-card'];
const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;
const CONTRAST_MEDIA = '(prefers-contrast: more), (forced-colors: active)';

test('lane B is one marked block inside the look, after the first block', () => {
  assert.ok(lookBegin > 0 && aBegin > lookBegin && begin > aBegin && end > begin, 'markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  assert.ok(rules.length >= 30, `the block has rules (${rules.length})`);
});

test('lane B leaves the first block (round 1) alone: none of its names appear there', () => {
  // Off is 'no root class': everything before the look never names it (held by egdesk-design-virtual.test.mjs).
  // The integrated tree lets lane C tune two round-1 glass values, so a byte pin of round 1 no longer holds (Main, round m merge);
  // what lane B owns is checked instead: its tokens and its tool-card rules are not in round 1.
  const first = css.slice(lookBegin, aBegin);
  assert.ok(first.length > 0);
  assert.doesNotMatch(first, /--egdv-b-/, 'lane B tokens stay in lane B');
});

test('every rule is scoped to the root class and names one of the four tool cards', () => {
  for (const rule of rules) {
    for (const selector of rule.selectors) {
      assert.match(selector, SCOPED, `unscoped selector: ${selector}`);
      assert.ok(CARDS.some(card => selector.includes(card)), `not a tool card rule: ${selector}`);
      assert.doesNotMatch(selector, /egd-browser-card|egd-chat-card|#egd-/, `outside lane B: ${selector}`);
    }
  }
});

test('paint only: no size, position or hiding', () => {
  const ALLOWED = new Set(['background', 'color', 'opacity', 'box-shadow', 'border-radius', 'border-color', 'border-top-color',
    'border-bottom-color', 'border-right-color', 'font-weight', 'font-variant-numeric', 'transition']);
  for (const rule of rules) {
    for (const [name, value] of rule.declarations) {
      if (name.startsWith('--')) { assert.match(name, /^--egdv-b-/, `lane B declares only its own tokens, found ${name}`); continue; }
      assert.ok(ALLOWED.has(name), `${rule.selectors[0]} sets ${name}`);
      if (name === 'opacity') assert.ok(Number(value) >= 0.4, `${rule.selectors[0]} opacity ${value}`);
      if (name === 'transition') assert.match(value, /^(?:none|(?:color|opacity) var\(--egdv-dur-fast\) var\(--egdv-ease\))$/, value);
      if (name === 'border-radius') assert.equal(value, 'var(--egdv-radius-pill)', 'corners come from the first block tokens');
    }
  }
  assert.doesNotMatch(noComments, /\b(?:display|visibility|backdrop-filter|filter|outline|width|height|padding|margin|font-size|letter-spacing|position|transform)\s*:/);
  assert.doesNotMatch(noComments, /!important/);
});

test('no colour literal, no scheme block, no at-rule other than media', () => {
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  assert.doesNotMatch(noComments, /prefers-color-scheme|data-egd-theme/);
  for (const m of noComments.matchAll(/@([\w-]+)/g)) assert.equal(m[1], 'media');
});

test('the shared card body stays with the first block: lane B never restyles the card box itself', () => {
  for (const rule of rules) {
    const onCard = rule.selectors.some(selector => CARDS.some(card => selector.replace(SCOPED, '').trim() === card));
    if (!onCard) continue;
    for (const [name] of rule.declarations) assert.match(name, /^--egdv-b-/, `${rule.selectors[0]} sets ${name} on the card box`);
  }
  assert.doesNotMatch(noComments, /--egdv-(?:shadow|radius-card|focus-line|glow)[\w-]*\s*:/, 'first block tokens are used, not redefined');
});

test('focus and state marks stay: a focused field keeps its own rule, a missing Memo target keeps its warning edge', () => {
  const restyled = rules.filter(rule => rule.selectors.some(s => /egdesk-file-search-input|egd-memo-text/.test(s))
    && rule.declarations.some(([name]) => name === 'border-color' || name === 'background'));
  assert.ok(restyled.length >= 3);
  for (const rule of restyled) for (const s of rule.selectors) assert.match(s, /:not\(:focus-visible\)/, s);
  for (const rule of rules) for (const s of rule.selectors) {
    if (/\.egd-memo-anchor/.test(s)) assert.match(s, /\.egd-memo-card:not\(\[data-memo-anchor="missing"\]\)/, s);
  }
});

test('motion yields to reduced motion (system and Settings)', () => {
  const moving = rules.filter(rule => rule.declarations.some(([name, value]) => name === 'transition' && value !== 'none'));
  assert.ok(moving.length >= 1);
  for (const rule of moving) assert.deepEqual(rule.media, ['(prefers-reduced-motion: no-preference)'], rule.selectors[0]);
  const off = rules.filter(rule => rule.selectors[0].startsWith(':root.egd-design-virtual[data-egd-motion="reduce"]'));
  assert.equal(off.length, 1);
  assert.deepEqual(off[0].declarations, [['transition', 'none']]);
  for (const part of ['.egd-window-kind-icon', '.egd-window-grip', '.egd-terminal-title', '.egd-ontology-title', '.egd-file-card-title', '.egd-memo-title']) {
    assert.ok(off[0].selectors[0].includes(part), `Settings '항상 줄이기' covers ${part}`);
  }
});

// ---- colours, resolved where the browser resolves them: on the card ----
const allRules = readCssRules(css);
const lookRules = readCssRules(css.slice(lookBegin, aBegin));
const terminalTokens = Object.fromEntries(allRules.find(rule => rule.selectors.length === 1 && rule.selectors[0] === '.egd-terminal-card'
  && rule.declarations.some(([name]) => name === '--egd-terminal-bg')).declarations.filter(([name]) => name.startsWith('--')));
function cardProps(card, scheme, contrast = false) {
  // The Ontology card re-declares the light palette on itself, so it is light in both schemes.
  const props = { ...readRootProperties(css, { scheme: card === '.egd-ontology-card' ? 'light' : scheme }) };
  if (card === '.egd-ontology-card') props['--egd-primary'] = readRootProperties(css, { scheme: 'light' })['--egd-primary'];
  for (const rule of lookRules) {
    if (rule.selectors.length === 1 && rule.selectors[0] === ':root.egd-design-virtual' && !rule.media.length) {
      for (const [name, value] of rule.declarations) if (name.startsWith('--')) props[name] = value;
    }
  }
  if (card === '.egd-terminal-card') Object.assign(props, terminalTokens);
  for (const rule of rules) {
    if (rule.selectors.length !== 1 || rule.selectors[0] !== `:root.egd-design-virtual ${card}`) continue;
    if (rule.media.length && !(contrast && rule.media[0] === CONTRAST_MEDIA)) continue;
    for (const [name, value] of rule.declarations) props[name] = value;
  }
  return props;
}
const INKS = {
  '.egd-terminal-card': ['--egd-terminal-ink', '--egd-terminal-muted'],
  '.egd-ontology-card': ['--egd-on-surface', '--egd-on-surface-variant'],
  '.egd-file-card': ['--egd-on-surface', '--egd-on-surface-variant'],
  '.egd-memo-card': ['--egd-on-surface', '--egd-on-surface-variant'],
};

test('each card declares the same head tokens', () => {
  const NAMES = ['--egdv-b-head-top', '--egdv-b-head-top-active', '--egdv-b-head-base', '--egdv-b-head-glow', '--egdv-b-head-line',
    '--egdv-b-head-rim', '--egdv-b-title-rest', '--egdv-b-icon-rest', '--egdv-b-icon-live'];
  for (const card of CARDS) {
    const base = rules.find(rule => rule.selectors.length === 1 && rule.selectors[0] === `:root.egd-design-virtual ${card}` && !rule.media.length);
    assert.ok(base, card);
    const names = base.declarations.map(([name]) => name);
    for (const name of NAMES) assert.ok(names.includes(name), `${card} ${name}`);
  }
});

for (const scheme of ['light', 'dark']) {
  for (const contrast of [false, true]) {
    test(`words keep 4.5:1 and icons 3:1 on every head tone (${scheme}${contrast ? ', more contrast' : ''})`, () => {
      for (const card of CARDS) {
        const props = cardProps(card, scheme, contrast);
        const color = name => { const c = resolveColor(`var(${name})`, props); assert.ok(c, `${card} ${name} resolves`); return c; };
        const base = color('--egdv-b-head-base');
        const faces = [];
        for (const top of ['--egdv-b-head-top', '--egdv-b-head-top-active', '--egdv-b-head-base']) {
          const face = compositeOver(color(top), base);
          faces.push([top, face], [`${top} + glow`, compositeOver(color('--egdv-b-head-glow'), face)]);
        }
        if (card === '.egd-memo-card') {
          for (const name of ['--egd-note', '--egdv-b-note-deep', '--egdv-b-note-field', '--egdv-b-note-chip']) faces.push([name, compositeOver(color(name), base)]);
        }
        if (card === '.egd-file-card') {
          for (const name of ['--egdv-well', '--egdv-well-hover']) faces.push([name, compositeOver(color(name), base)]);
        }
        for (const [faceName, face] of faces) {
          for (const ink of [...INKS[card], '--egdv-b-title-rest']) {
            const ratio = contrastRatio(color(ink), face);
            assert.ok(ratio >= 4.5, `${scheme} ${card} ${ink} on ${faceName}: ${ratio.toFixed(2)}`);
          }
          if (!faceName.startsWith('--egdv-b-head')) continue;
          for (const icon of ['--egdv-b-icon-rest', '--egdv-b-icon-live']) {
            const ratio = contrastRatio(compositeOver(color(icon), face), face);
            assert.ok(ratio >= 3, `${scheme} ${card} ${icon} on ${faceName}: ${ratio.toFixed(2)}`);
          }
        }
      }
    });
  }
}

test('state words use a token ink at full strength, never a faded one', () => {
  const decl = selector => Object.fromEntries(rules.find(rule => rule.selectors.includes(selector) && !rule.media.length).declarations);
  assert.deepEqual(decl(':root.egd-design-virtual .egd-file-card .egd-file-card-state'), { opacity: '1', color: 'var(--egd-on-surface-variant)', 'font-variant-numeric': 'tabular-nums' });
  assert.equal(decl(':root.egd-design-virtual .egd-ontology-card .egd-ontology-header-lens').color, 'var(--egd-on-surface-variant)');
  assert.equal(decl(':root.egd-design-virtual .egd-ontology-card .egd-ontology-stage-hint').color, 'var(--egd-on-surface-variant)');
});

test('more contrast and forced colours: flat heads, solid lines, full-strength icons', () => {
  const inContrast = rules.filter(rule => rule.media.length === 1 && rule.media[0] === CONTRAST_MEDIA);
  for (const card of CARDS) {
    const rule = inContrast.find(r => r.selectors[0] === `:root.egd-design-virtual ${card}`);
    assert.ok(rule, card);
    const d = Object.fromEntries(rule.declarations);
    assert.doesNotMatch(d['--egdv-b-icon-rest'], /color-mix|transparent/, `${card} icon`);
    assert.doesNotMatch(d['--egdv-b-title-rest'], /color-mix/, `${card} title`);
    const props = cardProps(card, 'light', true);
    const line = resolveColor('var(--egdv-b-head-line)', props);
    if (card !== '.egd-file-card') assert.equal(line.a, 1, `${card} head line is solid`);
  }
  assert.ok(inContrast.some(r => r.selectors[0].includes('.egdesk-file-search-input:not(:focus-visible)') && r.declarations.some(([n, v]) => n === 'border-color' && v === 'var(--egd-outline)')));
});
