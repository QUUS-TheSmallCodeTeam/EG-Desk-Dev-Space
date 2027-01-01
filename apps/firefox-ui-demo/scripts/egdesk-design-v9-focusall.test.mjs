// Round n design ninth pass (lane FOCUSALL; philosophy P13, gap V8). Reads the look itself and holds: (1) V9-FOCUSALL is one
// marked block inside the look, before V9-REVEAL; (2) every selector sits under the root class and the block changes only
// opacity (and the V9-REVEAL wait); (3) for every ninth pass rule that rests or wakes something with the pointer, the keyboard
// focus in the same place and an open menu in the same place wake it too, either in the lane's own rule or by a selector
// here that is the lane's selector with the one waking condition added; (4) nothing here is extra, and no rule that rests a
// control forgets the focus; (5) the words replaced by shapes (V9-SHOWNOTTELL) are not named; (6) with the look off
// nothing applies: outside the look the file equals the base commit and the surface script has no part in this lane.
import test from 'node:test';
import { undo180 } from './egdesk-design-undo-tokens180.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '2ccedf6e';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => undo180(readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n'));
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-FOCUSALL-BEGIN */', END = '/* EGD-DESIGN-V9-FOCUSALL-END */', REVEAL_BEGIN = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const V9_BLOCKS = /\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g;
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};

// ---- reading the look ----
const ROOT = ':root.egd-design-virtual';
const MENU = ':has([aria-haspopup][aria-expanded="true"])';
const splitTop = (text, seps) => { const out = []; let depth = 0, cur = ''; for (const ch of text) { if (ch === '(' || ch === '[') depth += 1; if (ch === ')' || ch === ']') depth -= 1; if (depth === 0 && seps.includes(ch)) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };
const parseRules = src => [...src.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({
  selectors: splitTop(m[1], ',').map(s => s.trim()).filter(Boolean),
  decls: Object.fromEntries(m[2].split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf(':'); return [s.slice(0, i).trim(), s.slice(i + 1).trim()]; })),
})).filter(r => r.selectors.every(s => s.startsWith(ROOT)));
// A selector as compounds with their offsets (split at top-level spaces and combinators).
const compounds = selector => { const out = []; let depth = 0, start = 0; for (let i = 0; i <= selector.length; i += 1) { const ch = selector[i]; if (ch === '(' || ch === '[') depth += 1; if (ch === ')' || ch === ']') depth -= 1; if (i === selector.length || (depth === 0 && ' >~+'.includes(ch))) { if (i > start) out.push({ start, text: selector.slice(start, i) }); start = i + 1; } } return out; };
// The :not(...) groups of one compound, with their offsets inside it.
const notGroups = compound => { const out = []; let from = 0; for (;;) { const at = compound.indexOf(':not(', from); if (at < 0) return out; let depth = 0, i = at + 4; for (; i < compound.length; i += 1) { if (compound[i] === '(') depth += 1; if (compound[i] === ')') { depth -= 1; if (depth === 0) break; } } out.push({ at, text: compound.slice(at, i + 1) }); from = i + 1; } };
const outsideNot = compound => notGroups(compound).reduceRight((text, g) => text.slice(0, g.at) + text.slice(g.at + g.text.length), compound);
// A value that starts with 1 shows (a lane may add !important to it); anything else, a number under 1 or a variable, rests.
const fades = decls => ('opacity' in decls && !/^1(\.0+)?(?![\d.])/.test(decls.opacity)) || decls.visibility === 'hidden';
const shows = decls => 'opacity' in decls || 'visibility' in decls;
// What the keyboard and an open menu still owe one selector of a rule that rests or wakes something with the pointer.
const owed = (selector, decls) => {
  const out = [];
  const parts = compounds(selector);
  parts.forEach((part, index) => {
    const groups = notGroups(part.text), last = index === parts.length - 1;
    const restGroup = groups.find(g => g.text.includes(':hover'));
    if (restGroup && fades(decls)) {
      const insert = wake => selector.slice(0, part.start + restGroup.at) + wake + selector.slice(part.start + restGroup.at);
      const focusWord = last ? ':focus' : ':focus-within';
      if (!groups.some(g => g.text.includes(focusWord))) out.push({ kind: 'focus', selector: insert(':focus-within') });
      if (!groups.some(g => g.text.includes('[aria-expanded="true"]'))) out.push({ kind: 'menu', selector: insert(MENU) });
    }
    const plain = outsideNot(part.text);
    if (plain.includes(':hover') && shows(decls) && !last) {
      if (!part.text.includes(':focus-within')) out.push({ kind: 'focus', selector: selector.slice(0, part.start) + part.text.replace(':hover', ':focus-within') + selector.slice(part.start + part.text.length), value: decls.opacity });
    }
  });
  return out;
};
const v9Blocks = text => [...text.matchAll(V9_BLOCKS)].map(m => ({ name: m[1], text: m[0], at: m.index }));
const lanes = v9Blocks(css).filter(b => b.name !== 'FOCUSALL');
const mine = parseRules(block);
const mineOpacity = new Map(mine.flatMap(r => r.selectors.map(s => [s, r.decls.opacity])));
// 손을 두면 나오는 규칙 바로 곁에, 손만 자판의 초점으로 바꾼 같은 자리의 규칙이 같은 것을 되돌리면 그 구간이 스스로 답한 것이다.
const keysToo = (rules, selector, decls) => rules.some(r => r.selectors.includes(selector.replaceAll(':hover', ':focus-visible')) && r.decls.opacity === decls.opacity && r.decls.visibility === decls.visibility);
const owedAll = lanes.flatMap(b => parseRules(b.text).flatMap((r, _, rules) => r.selectors.flatMap(s => owed(s, r.decls)
  .filter(o => o.kind !== 'focus' || !s.includes(':hover') || !shows(r.decls) || fades(r.decls) || !keysToo(rules, s, r.decls))
  .map(o => ({ ...o, lane: b.name, from: s })))));
const CHAT_TAGS = `${ROOT} .egd-chat-card:focus-within .egd-codex-conversation-hud-head[data-kind="dm"] .egd-codex-conversation-hud-badges > :is(span.egd-codex-thread-kind-dm, span.egd-codex-session-badge-resumed, span.egd-codex-session-badge-fresh, span.egd-codex-conversation-recipient)`;
const CHAT_TAGS_MENU = CHAT_TAGS.replace('.egd-chat-card:focus-within', `.egd-chat-card${MENU}`);

test('v9 focusall is one marked block inside the look, before REVEAL', () => {
  assert.ok(begin > 0 && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-FOCUSALL').length - 1, 2, 'the name appears only in the two markers');
  const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END), reveal = css.indexOf(REVEAL_BEGIN);
  assert.ok(lookBegin > 0 && begin > lookBegin && end < lookEnd, 'inside the look');
  assert.ok(reveal > end && reveal < lookEnd, 'before REVEAL, which is still inside the look');
  assert.equal(css.slice(end + END.length, reveal).replace(V9_BLOCKS, '').trim(), '', 'only whole v9 blocks sit between this block and REVEAL');
  assert.match(css.slice(0, begin), /-END \*\/\n\n$/, 'it starts right after another whole block');
  assert.equal(v9Blocks(css).filter(b => b.at < begin && b.at + b.text.length > begin).length, 0, 'not inside another block');
});

test('every selector sits under the root class and only opacity changes: no colour, no time, no box', () => {
  assert.equal(mine.length, 2);
  assert.equal(readCssRules(block).length, 2);
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, ''), /@media|@keyframes|!important|#[0-9a-fA-F]{3,8}\b|rgb|hsl|\d(ms|px|em)\b|transition|animation|display|visibility|font-size|pointer-events|position|transform/);
  for (const { selectors, decls } of mine) {
    assert.deepEqual(Object.keys(decls), ['--egdv-reveal-wait', 'opacity']);
    assert.equal(decls['--egdv-reveal-wait'], '0s', 'coming back does not wait (the V9-REVEAL custom property)');
    for (const selector of selectors) {
      assert.ok(selector.startsWith(`${ROOT} `), selector);
      assert.match(selector, /:focus-within|\[aria-haspopup\]\[aria-expanded="true"\]/, `${selector} wakes on focus or an open menu only`);
    }
  }
  assert.deepEqual(mine.map(r => r.decls.opacity), ['1', '0.7']);
  assert.match(css, /--egdv-reveal-wait, 0s\)/, 'the wait property is the one V9-REVEAL reads');
});

test('the audit reads every ninth pass block and finds the resting rules it should', () => {
  const names = lanes.map(b => b.name);
  for (const name of ['CHATHEAD', 'SECURE', 'STATUS', 'COMPOSER', 'CHIPS', 'TILES', 'TOPBAR', 'TERM', 'RESTORE', 'MEMOCARD', 'BOARDROW', 'FOCUSHEAD', 'INSECURE', 'RCPTGAP', 'UNSAVED', 'MEMOWAIT', 'ANSROW', 'TITLEDUP', 'ONTOCARD', 'SHOWNOTTELL', 'REVEAL']) assert.ok(names.includes(name), name);
  const resting = lanes.flatMap(b => parseRules(b.text).filter(r => fades(r.decls)).flatMap(r => r.selectors.filter(s => /:not\([^ ]*:hover/.test(s) || s.includes(':not(:is(:hover') || s.includes(', :hover')).map(s => `${b.name} ${s}`)));
  assert.ok(resting.length >= 12, `resting selectors found: ${resting.length}`);
  for (const lane of ['COMPOSER', 'CHIPS', 'TOPBAR', 'MEMOCARD', 'BOARDROW', 'UNSAVED', 'ONTOCARD']) assert.ok(resting.some(s => s.startsWith(`${lane} `)), `${lane} rests something`);
  // The helper itself: a place that rests with the pointer alone owes the focus and the menu; one that names both owes nothing.
  assert.deepEqual(owed(`${ROOT} .a:not(:hover) .b`, { opacity: '0' }).map(o => o.selector), [`${ROOT} .a:focus-within:not(:hover) .b`, `${ROOT} .a${MENU}:not(:hover) .b`]);
  assert.deepEqual(owed(`${ROOT} .a:not(:hover, :focus-within, :has([aria-expanded="true"])) > .b`, { visibility: 'hidden' }), []);
  assert.deepEqual(owed(`${ROOT} .a:not(:hover) .b`, { opacity: '1' }), [], 'a rule that shows is not a resting rule');
  assert.deepEqual(owed(`${ROOT} .a:hover .b`, { opacity: '0.7' }).map(o => o.selector), [`${ROOT} .a:focus-within .b`]);
  assert.deepEqual(owed(`${ROOT} .a:is(:hover, :focus-within) .b`, { opacity: '0.7' }), []);
  assert.deepEqual(owed(`${ROOT} .b:not(:hover, :focus-visible)`, { opacity: '0' }).map(o => o.kind), ['menu'], 'a control that rests by itself wakes on its own focus');
  // The keyboard's own rule beside the pointer's counts when it brings back the same thing, and not when it brings back less.
  const beside = value => keysToo(parseRules(`${ROOT} .a:has(.x:focus-visible) ~ .b { opacity: ${value}; }`), `${ROOT} .a:has(.x:hover) ~ .b`, { opacity: '1' });
  assert.deepEqual([beside('1'), beside('0.5')], [true, false]);
});

test('whatever the pointer wakes, the focus in the same place and an open menu in the same place wake too', () => {
  assert.ok(owedAll.length >= 13);
  for (const o of owedAll) {
    assert.ok(mineOpacity.has(o.selector), `${o.lane}: ${o.from} has no ${o.kind} reveal (${o.selector})`);
    assert.equal(mineOpacity.get(o.selector), o.value ?? '1', `${o.selector} comes back as it does under the pointer`);
    assert.ok(css.indexOf(BEGIN) > lanes.find(b => b.name === o.lane).at, `${o.lane} is answered by a later block`);
  }
  // The places the earlier lanes left to the pointer alone, by name.
  for (const selector of [
    CHAT_TAGS,
    `${ROOT} .egd-chat-card:focus-within:not(:hover) .egd-context-suggest[data-collapsed="true"]:not(:focus-within) :is(.egd-context-suggest-board, .egd-context-suggest-close)`,
    `${ROOT} #egd-desk-rail:focus-within:not(:hover) .egd-rail-left:not(:focus-within) > .egd-rail-record-status[data-state="saved"]`,
    `${ROOT} #egd-desk-rail:focus-within:not(:hover) .egd-resource-gadget:not(:focus-within) > .egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory)):not([aria-expanded="true"])`,
    `${ROOT} .egd-memo-card${MENU}:not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within) .egd-desk-window-actions :is(button.egd-memo-resolve:not([aria-pressed="true"]), button.egd-memo-links:not([aria-expanded="true"]), button.egd-memo-toggle)`,
  ]) assert.ok(mineOpacity.has(selector), selector);
  assert.equal(mineOpacity.get(CHAT_TAGS), '0.7');
  assert.equal(mineOpacity.get(CHAT_TAGS_MENU), '0.7', 'an open menu in the Chat card keeps the Agent DM tags, faint');
  // V9-REVEAL comes later and owes nothing itself; it never restates a selector of this block, so it cannot undo one.
  assert.deepEqual(owedAll.filter(o => o.lane === 'REVEAL'), []);
  const reveal = lanes.find(b => b.name === 'REVEAL').text;
  for (const selector of mineOpacity.keys()) assert.ok(!reveal.includes(selector), selector);
});

test('nothing is extra: each selector here answers one resting selector of a lane, with one waking condition added', () => {
  const wanted = new Set([...owedAll.map(o => o.selector), CHAT_TAGS_MENU]);
  for (const selector of mineOpacity.keys()) assert.ok(wanted.has(selector), `${selector} answers no lane rule`);
  assert.equal(mineOpacity.size, wanted.size);
  const laneSelectors = new Set(lanes.flatMap(b => parseRules(b.text).flatMap(r => r.selectors)));
  for (const selector of mineOpacity.keys()) {
    if (mineOpacity.get(selector) !== '1') continue;
    const without = selector.replace(':focus-within:not(', ':not(').replace(`${MENU}:not(`, ':not(');
    assert.ok(laneSelectors.has(without), `${selector} is a lane selector plus one condition, so it weighs more than the rule it answers`);
  }
  // A menu is a control that says it opens something; a fold that only says it is open (the memo 접기 button) is not one.
  assert.match(js, /class: 'egd-memo-links egd-desk-window-action', 'aria-haspopup': 'menu'/);
  assert.match(js, /toggle\.setAttribute\('aria-expanded', String\(memo\.expanded\)\)/);
  assert.ok(!MENU.includes(':has([aria-expanded'), 'a bare aria-expanded would keep every open memo awake');
});

test('no ninth pass rule rests a control without naming the focus', () => {
  const CONTROL = /\bbutton\b|\ba\b|input|summary|-(btn|button|close|toggle|chip|menu|toolbar|link|action)\b/;
  const lastOf = selector => compounds(selector).at(-1).text;
  // 진짜 꺼진 단추(:disabled)만 뺀다. Firefox는 꺼지는 순간 초점을 거두고 꺼진 동안 주지 않는다.
  // aria-disabled 단추는 초점을 쥘 수 있으므로, 둘을 함께 묶은 :is()까지 그대로 지킨다.
  const outsideParens = text => { let depth = 0, out = ''; for (const ch of text) { if (ch === '(') depth += 1; if (depth === 0) out += ch; if (ch === ')') depth -= 1; } return out; };
  const cannotHoldFocus = selector => /:disabled(?![\w-])/.test(outsideParens(lastOf(selector)));
  assert.equal(cannotHoldFocus(`${ROOT} .a > button:disabled`), true);
  for (const kept of ['button[aria-disabled="true"]', 'button:is(:disabled, [aria-disabled="true"])', 'button:not(:disabled)', 'button']) assert.equal(cannotHoldFocus(`${ROOT} .a:disabled > ${kept}`), false, kept);
  // 흐린 정도를 변수로 둔 단추는, 같은 구간에서 그 변수를 낮춘 자리마다 초점이 들어오면 1로 되돌리는 규칙이 있어야 한다.
  const wokenByFocus = (rules, opacity) => {
    const name = /^var\((--[\w-]+), 1\)$/.exec(opacity ?? '')?.[1], set = rules.filter(r => name in r.decls);
    const rest = set.filter(r => r.decls[name] !== '1').flatMap(r => r.selectors), awake = set.filter(r => r.decls[name] === '1').flatMap(r => r.selectors);
    return rest.length > 0 && rest.every(s => awake.some(a => a.startsWith(s) && a.slice(s.length).includes(':focus-within')));
  };
  const sample = wake => parseRules(`${ROOT} .a { --x: 0.4; } ${ROOT} .a${wake} { --x: 1; }`);
  assert.deepEqual([wokenByFocus(sample(':is(:hover, :focus-within)'), 'var(--x, 1)'), wokenByFocus(sample(':hover'), 'var(--x, 1)'), wokenByFocus([], 'var(--x, 1)'), wokenByFocus([], '0.4')], [true, false, false, false]);
  for (const b of lanes) { const rules = parseRules(b.text); for (const r of rules) {
    if (!fades(r.decls) || wokenByFocus(rules, r.decls.opacity)) continue;
    for (const selector of r.selectors) {
      if (!CONTROL.test(lastOf(selector)) || cannotHoldFocus(selector)) continue;
      assert.match(selector, /:focus-within|:focus-visible/, `${b.name}: ${selector} could hold the focus unseen`);
    }
  } }
  // The same holds once this block is counted: every control it names is shown by a place that holds the focus or an open menu.
  for (const selector of mineOpacity.keys()) assert.doesNotMatch(lastOf(selector), /:not\(:hover/, selector);
});

test('words replaced by shapes and things not drawn at all are not brought back', () => {
  const shown = lanes.find(b => b.name === 'SHOWNOTTELL');
  const quiet = new Set(parseRules(shown.text).flatMap(r => r.selectors.flatMap(s => compounds(s).at(-1).text.match(/\.egd[a-z-]+/g) ?? [])));
  assert.ok(quiet.size >= 6);
  for (const selector of mineOpacity.keys()) for (const name of compounds(selector).at(-1).text.match(/\.egd[a-z-]+/g) ?? []) assert.ok(!quiet.has(name), `${selector} names ${name}`);
  for (const selector of mineOpacity.keys()) assert.doesNotMatch(selector, /egd-terminal-held|egd-card-page-status|egd-insecure-head|egd-memo-status|egd-memo-thread-empty|egd-chat-card-title|egd-card-dots-shell|egd-window-grip/, selector);
});

test('with the look off nothing applies: outside the look the file equals the base and the script has no part in it', t => {
  for (const { selectors } of mine) for (const selector of selectors) assert.ok(selector.startsWith(`${ROOT} `));
  assert.ok(!js.includes('FOCUSALL'), 'paint only: the surface script is not part of this lane');
  const base = gitFile(BASE_COMMIT, CSS_REL);
  if (base === null) { t.diagnostic('base commit not available: static comparison skipped'); return; }
  assert.ok(!base.includes('V9-FOCUSALL'));
  const stripFlags = src => src.replace(/\n?^[ \t]*\/\* EGD-FLAG-BEGIN (EGDESK_[A-Z0-9_]+) \*\/\n[\s\S]*?^[ \t]*\/\* EGD-FLAG-END \1 \*\/\n?/gm, '');
  assert.equal(stripFlags(css.slice(0, css.indexOf(LOOK_BEGIN))), stripFlags(base.slice(0, base.indexOf(LOOK_BEGIN))), 'before the look');
  assert.equal(css.slice(css.indexOf(LOOK_END)), base.slice(base.indexOf(LOOK_END)), 'after the look');
  const baseLanes = new Map(v9Blocks(base).map(b => [b.name, b.text]));
  for (const name of ['CHATHEAD', 'COMPOSER', 'CHIPS', 'TOPBAR', 'MEMOCARD', 'ONTOCARD', 'REVEAL']) assert.equal(lanes.find(b => b.name === name).text, baseLanes.get(name), `${name} is not edited by this lane`);
});
