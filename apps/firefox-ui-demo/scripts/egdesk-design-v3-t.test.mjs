// Round m (L197), v3 lane T of the 'virtual' look: card height, corners and edges, the low-zoom summary tile, solid
// floating chrome, the Board frame and its tags. Holds: the lane stays inside its markers and under the root class; it
// only paints; no colour literal; no blur anywhere on chrome any more; focus marks stay; contrast on the new fills.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  compositeOver, contrastRatio, readCssRules, readRootProperties, resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BEGIN = '/* EGD-DESIGN-V3-T-BEGIN', END = '/* EGD-DESIGN-V3-T-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const lane = css.slice(begin, end + END.length);
const noComments = lane.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(lane);
const lookBegin = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='), lookEnd = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
const lookRules = readCssRules(css.slice(lookBegin, lookEnd));
const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;
const ROOT = ':root.egd-design-virtual';
const decl = (selector, media) => {
  const rule = rules.find(r => r.selectors.includes(selector) && (media ? r.media.some(m => m.includes(media)) : !r.media.length));
  assert.ok(rule, `rule exists: ${selector}`);
  return Object.fromEntries(rule.declarations);
};
const layers = value => { const out = []; let depth = 0, start = 0; for (let i = 0; i < value.length; i++) { const ch = value[i]; if (ch === '(') depth++; else if (ch === ')') depth--; else if (ch === ',' && depth === 0) { out.push(value.slice(start, i).trim()); start = i + 1; } } out.push(value.slice(start).trim()); return out; };
const OUTLINE_TILE = '.egd-semantic-proxy[data-lod="outline"]:not([data-briefing-active="true"])';

test('lane T is one marked block inside the look; nothing outside it names its tokens', () => {
  assert.ok(lookBegin > 0 && begin > lookBegin && end > begin && end < lookEnd);
  assert.equal(css.indexOf(BEGIN, begin + 1), -1);
  assert.equal(css.indexOf(END, end + 1), -1);
  assert.ok(rules.length >= 20, `rules: ${rules.length}`);
  assert.doesNotMatch(css.slice(0, begin) + css.slice(end + END.length), /--egdv-t-/);
  assert.doesNotMatch(css.slice(0, lookBegin), /egd-design-virtual|egdv-|EGD-DESIGN-V3/, 'off is the stylesheet as it was');
});

test('every rule is under the root class; tokens are egdv-t or the three card shadows', () => {
  for (const rule of rules) for (const selector of rule.selectors) assert.match(selector, SCOPED, selector);
  for (const m of noComments.matchAll(/(--[\w-]+)\s*:/g)) assert.match(m[1], /^--egdv-(?:t-[\w-]+|shadow-(?:rest|hover|lift))$/, m[1]);
  assert.doesNotMatch(noComments, /--egdv-(?:a|b|c)-[\w-]+\s*:/, 'tokens of other lanes are not redefined');
  assert.doesNotMatch(noComments, /var\(--egdv-(?:a|b)-/, 'lane A and B tokens stay in their lanes');
});

test('no colour literal, no scheme block, media queries only', () => {
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i);
  assert.doesNotMatch(noComments, /prefers-color-scheme|data-egd-theme/);
  assert.doesNotMatch(noComments, /@(?!media\b)[\w-]+/);
  assert.doesNotMatch(noComments, /!important/);
});

test('paint only: no property that moves, sizes or removes a box', () => {
  const PAINT = new Set(['background', 'border-color', 'border-radius', 'box-shadow', 'color', 'transition',
    'backdrop-filter', '-webkit-backdrop-filter']);
  for (const rule of rules) for (const [name, value] of rule.declarations) {
    if (name.startsWith('--')) continue;
    assert.ok(PAINT.has(name), `${rule.selectors[0]} sets ${name}`);
    if (/backdrop-filter$/.test(name)) assert.equal(value, 'none', 'the lane only switches blur off');
    if (name === 'transition') assert.match(value, /^(?:none|(?:(?:box-shadow|border-color) var\(--egdv-t-dur\) var\(--egdv-ease\)(?:, )?)+)$/, value);
  }
  assert.doesNotMatch(noComments, /\b(?:display|visibility|opacity|filter|width|height|margin|padding|inset|top|left|right|bottom|font-size|line-height|transform|translate|scale|content|position|border-width|outline)\s*:(?!\s*none)/);
  // The stylesheet's default namespace is XHTML: a class selector does not reach the SVG drawing of an icon, so the lane styles icon boxes only.
  for (const rule of rules) for (const s of rule.selectors) assert.doesNotMatch(s, /\.egd-ui-icon/, s);
  assert.deepEqual(rules.flatMap(r => r.selectors).filter(s => /::/.test(s)), [`${ROOT} .egd-canvas-card > .egd-semantic-proxy[data-lod="outline"]::before`], 'no new pseudo-element');
});

test('lane T stays out of the insides of cards (lanes A1 and A2)', () => {
  for (const rule of rules) for (const s of rule.selectors) {
    assert.doesNotMatch(s, /\.egd-(?:card-(?:header|body|omnibox|nav|menu|dot)|chat-card|codex-|browser-card|terminal-|memo-|file-card|ontology-|desk-window-)/, s);
    if (/\.egd-canvas-card/.test(s)) assert.match(s, /> \.egd-semantic-proxy/, `a card selector only reaches its tile: ${s}`);
  }
});

test('round-1 tokens changed by lane T: card corner 18px, solid chrome face', () => {
  const base = Object.fromEntries(lookRules.find(r => r.selectors.length === 1 && r.selectors[0] === ROOT && !r.media.length).declarations);
  assert.equal(base['--egdv-radius-card'], '18px');
  assert.equal(base['--egdv-radius-card-inner'], '17px', 'card corner minus its 1px edge');
  assert.equal(base['--egdv-glass'], 'var(--egd-surface-elevated)');
  const t = decl(ROOT);
  assert.equal(t['--egdv-t-surface'], 'var(--egd-surface-elevated)');
  const ms = Number(/^(\d+)ms$/.exec(t['--egdv-t-dur'])?.[1]);
  assert.ok(ms >= 160 && ms <= 200, t['--egdv-t-dur']);
});

test('card shadows: screen-pixel lengths below 100%, a hairline only when zoomed out, each state higher than the last', () => {
  const d = decl(`${ROOT} #egd-canvas-viewport`);
  assert.equal(d['--egdv-t-k'], 'max(1, 1 / var(--egd-camera-zoom, 1))');
  assert.equal(d['--egdv-t-hair'], 'min(calc(1px * var(--egdv-t-k)), calc((var(--egdv-t-k) - 1) * 999px))', '0 at 100% and above, one screen pixel below');
  const last = { '--egdv-shadow-rest': 'var(--egd-card-shadow)', '--egdv-shadow-hover': 'var(--egd-card-shadow)', '--egdv-shadow-lift': 'var(--egd-card-shadow-active)' };
  const reach = [];
  for (const [name, tail] of Object.entries(last)) {
    const parts = layers(d[name]);
    assert.equal(parts.length, 4, name);
    assert.equal(parts[0], '0 0 0 var(--egdv-t-hair) var(--egdv-t-hairline-live)');
    assert.equal(parts[3], tail, 'the scheme shadow stays the last layer');
    const near = /^0 calc\((\d+)px \* var\(--egdv-t-k\)\) calc\((\d+)px \* var\(--egdv-t-k\)\) var\(--egdv-t-ink-near\)$/.exec(parts[1]);
    const far = /^0 calc\((\d+)px \* var\(--egdv-t-k\)\) calc\((\d+)px \* var\(--egdv-t-k\)\) calc\(-(\d+)px \* var\(--egdv-t-k\)\) var\(--egdv-t-ink-(?:far|deep)\)$/.exec(parts[2]);
    assert.ok(near && far, `${name}: ${d[name]}`);
    reach.push([Number(near[1]), Number(near[2]), Number(far[1]), Number(far[2])]);
  }
  for (let i = 1; i < reach.length; i++) for (let j = 0; j < 4; j++) assert.ok(reach[i][j] > reach[i - 1][j], `state ${i} layer value ${j}`);
  // The near layer has no negative spread: it must still show in a gap of a few pixels between cards.
  assert.ok(reach[0][1] >= 6, 'resting near blur reads on screen');
  // The first pass still owns the rules that use these tokens.
  for (const rule of rules) for (const s of rule.selectors) assert.doesNotMatch(s, /\.egd-canvas-card(?::hover|\.egd-entity-active)?$/, s);
});

test('the low-zoom tile is the same object as the card', () => {
  const tile = decl(`${ROOT} .egd-canvas-card > .egd-semantic-proxy`);
  assert.equal(tile.background, 'var(--egdv-t-surface)', 'solid warm face');
  assert.equal(tile['border-color'], 'var(--egdv-t-hairline-live)');
  assert.equal(tile['box-shadow'], 'var(--egdv-sheen), var(--egdv-t-shadow-tile)', 'top light and two-layer height');
  const t = decl(ROOT);
  for (const name of ['--egdv-t-shadow-tile', '--egdv-t-shadow-tile-hover', '--egdv-t-shadow-tile-lift']) assert.equal(layers(t[name]).length, 2, name);
  assert.equal(decl(`${ROOT} .egd-canvas-card > ${OUTLINE_TILE}`)['border-radius'], 'var(--egdv-t-radius-tile)');
  assert.equal(decl(`${ROOT} .egd-canvas-card > .egd-semantic-proxy:hover`)['box-shadow'], 'var(--egdv-sheen), var(--egdv-t-shadow-tile-hover)');
  const icon = decl(`${ROOT} ${OUTLINE_TILE} .egd-semantic-icon`);
  assert.equal(icon['border-radius'], '50%');
  assert.equal(icon.background, 'var(--egdv-t-disc)');
  assert.equal(icon['box-shadow'], undefined, 'the disc is the icon box itself: nothing reaches past it in a short tile');
  const kind = decl(`${ROOT} ${OUTLINE_TILE} .egd-semantic-type`);
  assert.equal(kind['border-radius'], 'var(--egdv-radius-pill)');
  assert.equal(kind.background, 'var(--egdv-t-pill)');
  assert.equal(decl(`${ROOT} .egd-semantic-proxy .egd-semantic-label`).color, 'var(--egd-on-surface)');
  assert.equal(decl(`${ROOT} .egd-semantic-proxy .egd-semantic-source`).color, 'var(--egd-on-surface-variant)');
});

test('focus marks are kept: the selected tile keeps its selection edge, no outline is touched', () => {
  for (const rule of rules) for (const [name] of rule.declarations) assert.doesNotMatch(name, /^outline/, rule.selectors[0]);
  assert.ok(!rules.some(r => r.selectors.some(s => /:focus(?:-visible|-within)?(?![-\w])/.test(s))), 'no rule restyles a focused control');
  const order = s => rules.findIndex(r => r.selectors.includes(s));
  const selected = `${ROOT} .egd-canvas-card:is(.egd-entity-active, .egd-entity-selected) > .egd-semantic-proxy`;
  assert.equal(decl(selected)['border-color'], 'var(--egd-card-selection)');
  assert.ok(order(selected) > order(`${ROOT} .egd-canvas-card > .egd-semantic-proxy:hover`), 'selection wins over hover');
  assert.match(decl(`${ROOT} .egd-canvas-card.egd-entity-active > .egd-semantic-proxy`)['box-shadow'], /var\(--egdv-glow-soft\).*var\(--egdv-glow\).*var\(--egdv-t-shadow-tile-lift\)$/);
});

test('floating chrome is solid: no blur is left on in the look, one height family', () => {
  const chrome = decl(`${ROOT} :is(#egd-dock, #egd-preset-bag, #egd-zoom-indicator)`);
  assert.equal(chrome.background, 'var(--egdv-t-surface)');
  assert.equal(chrome['backdrop-filter'], 'none');
  assert.equal(chrome['-webkit-backdrop-filter'], 'none');
  // The round-1 blur rule is earlier and of the same weight, so this later rule switches it off.
  const sel = `${ROOT} :is(#egd-dock, #egd-preset-bag, #egd-zoom-indicator)`;
  const all = lookRules.map((r, i) => [r, i]).filter(([r]) => !r.media.length && r.selectors.includes(sel) && r.declarations.some(([n]) => n === 'backdrop-filter'));
  assert.equal(all.at(-1)[0].declarations.find(([n]) => n === 'backdrop-filter')[1], 'none');
  for (const s of [sel, `${ROOT} #egd-desk-minimap`, `${ROOT} :is(#egd-hud, #egd-hud[data-app="chat"], #egd-agenda-switcher, #egd-rail-search-results, .egd-dock-menu, .egd-resource-detail)`]) {
    assert.equal(decl(s)['box-shadow'], 'var(--egdv-sheen), var(--egdv-t-shadow-float)', s);
  }
  assert.equal(layers(decl(ROOT)['--egdv-t-shadow-float']).length, 3);
});

test('settings of the person: contrast, forced colours, reduced transparency and motion', () => {
  const strict = rules.filter(r => r.media.some(m => /prefers-contrast: more/.test(m) && /forced-colors: active/.test(m) && /prefers-reduced-transparency: reduce/.test(m)));
  const tokens = Object.fromEntries(strict.find(r => r.selectors[0] === ROOT).declarations);
  assert.equal(tokens['--egdv-t-hairline-live'], 'var(--egd-outline)');
  assert.equal(tokens['--egdv-t-disc-ink'], 'var(--egd-on-surface-variant)');
  assert.match(tokens['--egdv-t-tile-bar'], /var\(--egd-primary\) 35%/, 'the base colour bar of the tile returns');
  for (const s of [`${ROOT} .egd-board-region[data-active="true"]`, `${ROOT} #egd-canvas-layer[data-egd-board-label="far"] .egd-board-region-title`, `${ROOT} .egd-board-region-topic`]) {
    assert.deepEqual(rules.find(r => r.selectors.includes(s)).media, ['(prefers-contrast: no-preference)'], s);
  }
  assert.ok(rules.some(r => r.selectors[0].startsWith(`${ROOT}[data-egd-motion="reduce"]`)));
  assert.ok(!rules.some(r => r.media.includes('(prefers-reduced-motion: reduce)')), 'the shared reduced-motion rule of the first pass covers the lane');
  for (const rule of rules) if (rule.declarations.some(([n]) => n === 'transition')) for (const s of rule.selectors) assert.doesNotMatch(s, /::/, s);
});

function props(scheme) {
  const out = { ...readRootProperties(css, { scheme }) };
  for (const rule of lookRules) {
    if (rule.selectors.length === 1 && rule.selectors[0] === ROOT && !rule.media.length) for (const [n, v] of rule.declarations) if (n.startsWith('--')) out[n] = v;
  }
  return out;
}
for (const scheme of ['light', 'dark']) {
  test(`contrast on the tile, its disc and pill, and on solid chrome (${scheme})`, () => {
    const p = props(scheme);
    const color = name => { const c = resolveColor(`var(${name})`, p); assert.ok(c, `${scheme} ${name} resolves`); return c; };
    const face = color('--egdv-t-surface');
    assert.equal(face.a, 1, 'the face is solid');
    const need = (what, ratio, min) => assert.ok(ratio >= min, `${scheme} ${what}: ${ratio.toFixed(2)} < ${min}`);
    need('title on tile', contrastRatio(color('--egd-on-surface'), face), 4.5);
    need('source on tile', contrastRatio(color('--egd-on-surface-variant'), face), 4.5);
    need('kind word on its pill', contrastRatio(color('--egd-on-surface-variant'), compositeOver(color('--egdv-t-pill'), face)), 4.5);
    need('icon on its disc', contrastRatio(color('--egdv-t-disc-ink'), compositeOver(color('--egdv-t-disc'), face)), 3);
    need('ink on solid chrome', contrastRatio(color('--egd-on-surface'), color('--egdv-glass')), 4.5);
    need('quiet ink on solid chrome', contrastRatio(color('--egd-on-surface-variant'), color('--egdv-glass')), 4.5);
  });
}
