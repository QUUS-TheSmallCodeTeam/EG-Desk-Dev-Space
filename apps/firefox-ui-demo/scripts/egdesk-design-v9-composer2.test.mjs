// Round n design, lane COMPOSER2 (the bottom of a Chat card is one quiet place to talk, not a form). Holds: (1) the block
// is one marked block inside the look, before REVEAL, every selector under the root class, tokens only; (2) the folded
// suggestion that sits right above the field takes no row and no band, and its head lies in the tool row as a chip;
// its words stay in the accessible tree (the Board words are not drawn while folded); (3) the Board words and the close button rest as COMPOSER,
// FOCUSALL and REVEAL already say (this block adds no resting rule); (4) nothing of the input or the send button is
// styled; an open or error row is not matched; (5) with the look off: outside the block the stylesheet is the base's
// and the script is untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Round o lane COMPOSER3 re-pinned the lane commit: the Board words are not drawn while folded into the chip (font-size 0,
// inline-size 0, overflow hidden; no display/visibility/clip, so they stay in the accessible tree).
const BASE_COMMIT = '7434b26f', LANE_COMMIT = 'bc8801c1';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const css = readFileSync(path.join(appDir, CSS_REL), 'utf8').replace(/\r\n/g, '\n');
const js = readFileSync(path.join(appDir, JS_REL), 'utf8');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-COMPOSER2-BEGIN */', END = '/* EGD-DESIGN-V9-COMPOSER2-END */', REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const plain = rules.filter(rule => !rule.media.length);
const decl = rule => Object.fromEntries(rule.declarations);
const gitFile = (rel, commit) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const ROOT = ':root.egd-design-virtual';
const CHIP_ROW = `${ROOT} .egd-codex-footer > .egd-context-suggest[data-collapsed="true"]:has(+ .egd-codex-input-row > .egd-chat-input-tray)`;
const HEAD = `${CHIP_ROW} > .egd-context-suggest-head`;
const TOGGLE = `${HEAD} > .egd-context-suggest-toggle`;
const TRAY_LINE = `${ROOT} .egd-codex-footer .egd-codex-input-row > .egd-chat-input-tray`;
const TRAY_ROOM = `${ROOT} .egd-codex-footer > .egd-context-suggest[data-collapsed="true"] + .egd-codex-input-row > .egd-chat-input-tray`;
const one = selector => { const found = plain.filter(rule => rule.selectors.length === 1 && rule.selectors[0] === selector); assert.equal(found.length, 1, selector); return decl(found[0]); };

test('V9 composer2 is one marked block inside the look, before REVEAL, under the root class, tokens only', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END), reveal = css.indexOf(REVEAL);
  assert.ok(lookBegin > 0 && begin > lookBegin && end > begin && reveal > end && lookEnd > reveal, 'inside the look, before REVEAL');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  assert.ok(rules.length >= 8);
  for (const rule of rules) for (const selector of rule.selectors) assert.ok(selector.startsWith(ROOT), selector);
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|color-mix\(|\b(?:white|black|gray|grey)\b(?!-)/i, 'no colour literal');
  assert.doesNotMatch(noComments, /!important/);
  assert.doesNotMatch(noComments.replace(/--egdv-reveal-wait: 0s;/g, ''), /\d(?:ms|s)\b/, 'no time literal (the zero wait of REVEAL aside)');
  for (const rule of rules) for (const [name, value] of rule.declarations) {
    if (/color|background/.test(name)) assert.match(value, /^(?:transparent|var\(--egdv?-[\w-]+\))$/, `${name}: ${value}`);
    for (const token of value.match(/var\(--[\w-]+/g) || []) assert.match(token, /^var\(--egdv?-/, token);
  }
  // No words are added or replaced, nothing is taken out of the tree, and nothing animates or moves on its own.
  assert.doesNotMatch(noComments, /(?<![\w-])(?:content|display|visibility|transform|translate|animation[\w-]*|transition[\w-]*|order|clip[\w-]*)\s*:/);
  assert.doesNotMatch(css.slice(0, css.indexOf(LOOK_BEGIN)), /EGD-DESIGN-V9-COMPOSER2/);
});

test('the folded suggestion right above the field takes no row and no band; its head lies in the tool row as a chip', () => {
  assert.deepEqual(one(CHIP_ROW), { position: 'relative', 'z-index': '1', 'block-size': '0', margin: '0', padding: '0', border: '0', background: 'transparent' });
  const head = one(HEAD);
  assert.equal(head.position, 'absolute');
  assert.equal(head['pointer-events'], 'none', 'the empty part of the head lets the pointer through');
  assert.deepEqual(one(`${HEAD} > :is(.egd-context-suggest-toggle, .egd-context-suggest-close)`), { 'pointer-events': 'auto' });
  // The tools keep a fixed room; the chip starts after it, so it never lies on a tool.
  const room = /^calc\(100% - (\d+)px\)$/.exec(one(TRAY_ROOM)['padding-inline-end']);
  const inset = /^(\d+)px (\d+)px$/.exec(head['inset-inline']);
  assert.ok(room && inset && Number(inset[1]) >= Number(room[1]), 'the head starts where the room of the tools ends');
  const chip = one(TOGGLE);
  assert.equal(chip['border-radius'], 'var(--egdv-radius-pill)');
  assert.equal(chip.color, 'var(--egd-on-surface-variant)', 'the words keep the secondary ink (4.5:1), not an opacity');
  assert.ok(!('opacity' in chip));
  // An open row, an error row (no data-collapsed), or a row with something between it and the field is never matched.
  for (const rule of rules) for (const selector of rule.selectors) {
    if (!selector.includes('.egd-context-suggest')) continue;
    assert.match(selector, /\.egd-context-suggest\[data-collapsed="true"\](?::has\(\+ \.egd-codex-input-row > \.egd-chat-input-tray\)| \+ \.egd-codex-input-row)/, selector);
    assert.doesNotMatch(selector, /egd-context-suggest-(?:body|list|row|actions|message)/, selector);
  }
});

test("the suggestion's words stay in the accessible tree; the Board words are not drawn while folded; the close button rests", () => {
  const folded = ':root.egd-design-virtual .egd-codex-footer > .egd-context-suggest[data-collapsed="true"]:has(+ .egd-codex-input-row > .egd-chat-input-tray) > .egd-context-suggest-head > .egd-context-suggest-board';
  assert.deepEqual(one(folded), { flex: 'none', 'inline-size': '0', 'min-width': '0', overflow: 'hidden', 'font-size': '0' });
  // This block holds nothing back itself: no opacity, so the chip and its words are always drawn.
  for (const rule of rules) for (const [name] of rule.declarations) assert.doesNotMatch(name, /^(?:opacity|visibility|--egdv-reveal-wait)$/, name);
  // The rest of the Board words and the close button is the one V9-COMPOSER wrote, woken by V9-FOCUSALL and timed by V9-REVEAL;
  // those rules name the row and its two parts with descendant steps only, so they still match the row as a chip.
  const HIDE = ':root.egd-design-virtual .egd-chat-card:not(:hover) .egd-context-suggest[data-collapsed="true"]:not(:focus-within) :is(.egd-context-suggest-board, .egd-context-suggest-close)';
  const WAKE = ':root.egd-design-virtual .egd-chat-card:focus-within:not(:hover) .egd-context-suggest[data-collapsed="true"]:not(:focus-within) :is(.egd-context-suggest-board, .egd-context-suggest-close)';
  const within = name => css.slice(css.indexOf(`/* EGD-DESIGN-V9-${name}-BEGIN`), css.indexOf(`/* EGD-DESIGN-V9-${name}-END */`));
  assert.ok(within('COMPOSER').includes(`${HIDE} {\n  opacity: 0;\n}`), 'pointer in the card or focus in the row: drawn');
  assert.ok(within('FOCUSALL').includes(`${WAKE},`), 'keyboard focus anywhere in the card (the input included): drawn');
  assert.ok(within('REVEAL').includes(`${HIDE},`), 'the shared fade');
  // Whatever answers the pointer or the focus here changes ink only, so nothing moves.
  for (const rule of rules) if (rule.selectors.some(sel => /:hover|:focus/.test(sel))) for (const [name] of rule.declarations) assert.match(name, /^(?:color|background|border-color)$/, name);
  // The script still builds the same head: the same words, names and order (toggle, Board words, close), before the field.
  assert.match(js, /class: 'egd-context-suggest-close', 'aria-label': '자료 추천 닫기', title: '자료 추천 닫기'/);
  assert.match(js, /\[el\('span', \{ class: 'egd-context-suggest-title' \}, quietTitle\)\]/);
  const footer = js.indexOf("return el('div', { class: 'egd-codex-footer' },");
  const order = ['buildContextSuggestions(activeThread, codexBridge),', "el('div', { class: 'egd-codex-input-row' },", 'buildChatInputTray(activeThread, codexBridge),', 'input,', 'sendButton,'].map(text => js.indexOf(text, footer));
  assert.ok(footer > 0 && order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), 'the order for the keyboard is the script order, unchanged');
});

test('the tool row and the input are one field; the input, the send button and the field itself are not styled', () => {
  assert.deepEqual(one(TRAY_LINE), { 'border-bottom-color': 'transparent' });
  for (const rule of rules) for (const selector of rule.selectors) {
    assert.doesNotMatch(selector, /egd-codex-(?:input|send|compose-actions)(?![\w-]*-row)\b(?!-row)/, selector);
    assert.match(selector.trim(), /(?:egd-chat-input-tray|egd-context-suggest[\w-]*\)?|\))$/, `the subject is the tool row or the folded suggestion: ${selector}`);
  }
  const contrast = rules.filter(rule => rule.media.length && rule.selectors.includes(TRAY_LINE));
  assert.equal(contrast.length, 1, 'more contrast or forced colours: the line is drawn again');
});

test('with the look off nothing applies: outside the block the stylesheet is the base, the script is untouched', t => {
  const laneCss = gitFile(CSS_REL, LANE_COMMIT), laneJs = gitFile(JS_REL, LANE_COMMIT);
  if (!laneCss || !laneJs) return t.skip('lane commit not in this checkout');
  const baseCss = gitFile(CSS_REL, BASE_COMMIT), baseJs = gitFile(JS_REL, BASE_COMMIT);
  if (!baseCss || !baseJs) return t.skip('base commit not in this checkout');
  const cut = text => { const a = text.indexOf(BEGIN), b = text.indexOf(END); return a < 0 ? text : text.slice(0, a) + text.slice(b + END.length + 2); };
  const from = laneCss.indexOf(BEGIN), to = laneCss.indexOf(END) + END.length;
  assert.ok(from > 0 && to > from);
  assert.ok(laneCss.indexOf(REVEAL) > to, 'inside the look, before REVEAL on the lane commit');
  assert.equal(laneCss.slice(0, from) + laneCss.slice(to + 2), cut(baseCss), 'outside the block: the base stylesheet, byte for byte');
  assert.equal(laneJs, baseJs, 'no script change');
  assert.equal(laneCss.slice(from, to), block, 'the block is still the lane text');
});
