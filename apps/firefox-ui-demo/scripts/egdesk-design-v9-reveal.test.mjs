// Round n design ninth pass (lane REVEAL; person: "시각적인 interaction이 중요"; philosophy P5, P7). Holds: (1) the V9-REVEAL
// CSS block is one marked block, the last one before the end of the look; (2) every rule of the look that lets something rest
// unseen (opacity 0, a '-rest' opacity token that is 0, visibility hidden) is either under the one reveal rule or named below
// as a state, not a rest; (3) one fade, one wait before resting, nothing that could move a box; (4) one keyboard ring;
// (5) reduced motion has no transition, more contrast / forced colours / no hover hide nothing; (6) look off: outside the
// V9 blocks the stylesheet is the base commit's, byte for byte.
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
const BASE_COMMIT = 'ab57e879';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';
const css = undo180(readFileSync(path.join(appDir, CSS_REL), 'utf8').replace(/\r\n/g, '\n'));
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-REVEAL-BEGIN */', END = '/* EGD-DESIGN-V9-REVEAL-END */', PREV_END = '/* EGD-DESIGN-V9-TITLEDUP-END */';
const V9 = /\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g;
const ROOT = ':root.egd-design-virtual';
const begin = css.indexOf(BEGIN), end = css.indexOf(END), lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
const block = css.slice(begin, end + END.length);
const rules = readCssRules(block);
const plain = rules.filter(r => r.media.length === 0);
const decl = rule => Object.fromEntries(rule.declarations);
const has = (rule, key) => rule.declarations.some(([k]) => k === key);
const selectorsWith = (list, pick) => list.filter(pick).flatMap(r => r.selectors);
const WAIT = '--egdv-reveal-wait', OUT = 'var(--egdv-reveal-out)';
const PROPS = ['opacity', 'visibility', 'color', 'background-color', 'border-color'];
const TRANSITION = PROPS.map(p => `${p} var(--egdv-reveal-dur) var(--egdv-ease) var(--egdv-reveal-wait, 0s)`).join(', ');
const CONTRAST = '(prefers-contrast: more), (forced-colors: active)', NO_HOVER = '(hover: none)';
const blockOf = name => { const a = css.indexOf(`/* EGD-DESIGN-${name}-BEGIN`), b = css.indexOf(`/* EGD-DESIGN-${name}-END */`); assert.ok(a > 0 && b > a, name); return css.slice(a, b); };

const CHAT_TAGS = ':is(span.egd-codex-thread-kind-dm, span.egd-codex-session-badge-resumed, span.egd-codex-session-badge-fresh, span.egd-codex-conversation-recipient)';
const TILE = `${ROOT} .egd-browser-card[data-egd-browser-presentation][data-egd-tile-head="compact"]:not(.egd-entity-active, .egd-card-fullscreen, .egd-card-collapsed, :focus-within)`;
const HEAD_REST = `${ROOT} .egd-board-region-head:not(:hover, :focus-within, :has([aria-expanded="true"]))`;
const UNMEASURED = '.egd-resource-button:has(> .egd-resource-unmeasured:is(.egd-resource-cpu, .egd-resource-memory))';
// The table. lane: the block that hides it. rest: the selector it rests under, as that lane wrote it. how: what hides it there.
// base: true when the resting state is the element's base state (then 'wake' are the lane's own waking selectors).
const TABLE = [
  { lane: 'V6', what: 'edge dots', how: 'opacity', base: true, rest: `${ROOT} .egd-edge-dot`,
    wake: [`${ROOT} .egd-edge-dot:is(:hover, :focus-visible, :active)`, `${ROOT} #egd-edge-dots:focus-within .egd-edge-dot`, `${ROOT}:has(.egd-canvas-card:hover) .egd-edge-dot`] },
  { lane: 'V6', what: 'kind tag of an outline tile', how: 'opacity', base: true, rest: `${ROOT} .egd-semantic-proxy[data-lod="outline"]:not([data-briefing-active="true"]) .egd-semantic-type`,
    wake: [`${ROOT} .egd-canvas-card:is(:hover, :focus-within, .egd-entity-active) > .egd-semantic-proxy[data-lod="outline"]:not([data-briefing-active="true"]) .egd-semantic-type`] },
  { lane: 'V7', what: 'empty Board control of a card head', how: 'opacity', rest: `${ROOT} .egd-canvas-card:not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within) .egd-desk-window-board-menu[data-owned="none"]:not(:hover, :focus-visible, :active, [aria-expanded="true"])` },
  { lane: 'V7', what: 'engine chip and procedures of a chat card', how: 'opacity', rest: `${ROOT} .egd-chat-card:not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within) :is(button.egd-codex-engine-chip, .egd-proc-toolbar):not(:hover, :focus-visible, :active, .egd-codex-engine-chip-open, [aria-expanded="true"])` },
  { lane: 'V7', what: 'browser card navigation and menu', how: 'opacity', rest: `${ROOT} .egd-browser-card:not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within) :is(.egd-card-nav-btn, .egd-card-menu):not(:hover, :focus-visible, :active, [aria-expanded="true"])` },
  { lane: 'V9-CHATHEAD', what: 'ordinary tags of an Agent DM head', how: 'opacity', base: true, rest: `${ROOT} .egd-codex-conversation-hud-head[data-kind="dm"] .egd-codex-conversation-hud-badges > ${CHAT_TAGS}`,
    wake: [`${ROOT} .egd-chat-card:hover .egd-codex-conversation-hud-head[data-kind="dm"] .egd-codex-conversation-hud-badges > ${CHAT_TAGS}`, `${ROOT} .egd-codex-conversation-hud-head[data-kind="dm"]:is(:hover, :focus-within) .egd-codex-conversation-hud-badges > ${CHAT_TAGS}`] },
  { lane: 'V9-COMPOSER', what: 'Board words and close of the folded suggestion row', how: 'opacity', rest: `${ROOT} .egd-chat-card:not(:hover) .egd-context-suggest[data-collapsed="true"]:not(:focus-within) :is(.egd-context-suggest-board, .egd-context-suggest-close)` },
  { lane: 'V9-CHIPS', what: 'suggestions under an older answer', how: 'opacity', rest: `${ROOT} .egd-codex-message-row-assistant:has(~ .egd-codex-message-row-assistant):not(:hover, :focus-within) .egd-codex-message-stack > .egd-codex-result-chips:not([data-testid]) > :is(.egd-codex-result-chip-card, [data-testid="briefing-request"])` },
  { lane: 'V9-TILES', what: 'address row of a far tile', how: 'opacity', base: true, rest: `${TILE} > .egd-card-header > .egd-desk-window-toolbar`, wake: [`${TILE}:hover > .egd-card-header > .egd-desk-window-toolbar`],
    // Only TILES may name the tile mark (its own test), so the reveal rule names the same row without it.
    via: { rest: `${ROOT} .egd-browser-card > .egd-card-header > .egd-desk-window-toolbar`, wake: [`${ROOT} .egd-browser-card:hover > .egd-card-header > .egd-desk-window-toolbar`] } },
  { lane: 'V9-TOPBAR', what: 'time of the last automatic record', how: 'opacity', rest: `${ROOT} #egd-desk-rail:not(:hover) .egd-rail-left:not(:focus-within) > .egd-rail-record-status[data-state="saved"]` },
  { lane: 'V9-TOPBAR', what: 'unmeasured CPU or memory ring', how: 'opacity', rest: `${ROOT} #egd-desk-rail:not(:hover) .egd-resource-gadget:not(:focus-within) > ${UNMEASURED}:not([aria-expanded="true"])` },
  { lane: 'V9-MEMOCARD', what: 'memo waiting row buttons', how: 'opacity', rest: `${ROOT} .egd-memo-card:not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within) .egd-memo-ask-pending[data-testid="memo-ask-pending"] > :is(button.egd-memo-ask-open, button.egd-memo-ask-cancel)` },
  { lane: 'V9-MEMOCARD', what: 'memo head buttons', how: 'opacity', rest: `${ROOT} .egd-memo-card:not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within) .egd-desk-window-actions :is(button.egd-memo-resolve:not([aria-pressed="true"]), button.egd-memo-links:not([aria-expanded="true"]), button.egd-memo-toggle)` },
  { lane: 'V9-BOARDROW', what: 'topic tags and connected folder of a Board name row', how: 'visibility', rest: `${HEAD_REST} > :is(.egd-board-region-topics, .egd-board-region-project[data-status="connected"])` },
  { lane: 'V9-BOARDROW', what: 'the [...] door of a Board name row (faint, 0.55)', how: 'opacity', faint: true, rest: `${HEAD_REST} > .egd-board-region-menu-button` },
  { lane: 'V9-UNSAVED', what: "'현재 Board' of a Board name row", how: 'visibility', rest: `${HEAD_REST} > .egd-board-region-current` },
];
// Hidden by a state, not by rest (no pointer or focus brings them back), or only dimmed: not this lane's.
const NOT_REST = [
  `${ROOT} .egd-chat-card:not(.egd-card-collapsed) .egd-chat-card-header[data-egd-title-dup] > .egd-chat-card-title-group > :is(.egd-window-kind-icon, .egd-chat-card-title)`, // V9-TITLEDUP: the same name is said under it
];
const hides = rule => rule.declarations.some(([k, v]) => (k === 'opacity' && (/^0(\.0+)?$/.test(v) || /^var\(--egdv-[a-z0-9-]*rest\)$/.test(v))) || (k === 'visibility' && v === 'hidden'));
// A '-rest' opacity token counts as hiding only when its value in the look is 0.
const tokenValue = name => { const m = css.slice(lookBegin, begin).match(new RegExp(`\\n\\s*${name}:\\s*([^;]+);`)); return m ? m[1].trim() : null; };

test('v9 reveal is one marked block, after TITLEDUP and right before the end of the look', () => {
  assert.ok(begin > lookBegin && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-REVEAL').length - 1, 2, 'the name appears only in the two markers');
  assert.ok(begin > css.indexOf(PREV_END));
  assert.equal(css.slice(css.indexOf(PREV_END) + PREV_END.length, begin).replace(V9, '').trim(), '', 'only v9 blocks between TITLEDUP and this one');
  assert.equal(css.slice(end + END.length, lookEnd).replace(V9, '').trim(), '', 'nothing but later v9 blocks follows it inside the look');
  assert.equal(lookEnd, css.lastIndexOf(LOOK_END));
  assert.equal(/\u2014/.test(block), false, 'no em dash');
});

test('every selector is under the root class and only fading, waiting, ring and un-hiding properties are written', () => {
  assert.ok(rules.length >= 8);
  const allowed = new Set(['--egdv-reveal-dur', '--egdv-reveal-out', WAIT, 'transition', 'opacity', 'visibility', 'outline', 'outline-offset']);
  for (const rule of rules) {
    for (const selector of rule.selectors) assert.ok(selector === ROOT || selector.startsWith(`${ROOT} `) || selector.startsWith(`${ROOT}:has(`) || selector.startsWith(`${ROOT}[data-egd-motion="reduce"] `), selector);
    for (const [key] of rule.declarations) assert.ok(allowed.has(key), `${key} in ${rule.selectors[0]}`);
    assert.ok(rule.media.every(m => m === CONTRAST || m === NO_HOVER), JSON.stringify(rule.media));
  }
  // Nothing that could move a box: the allowed list has no display, size, position, margin, padding, order or transform.
  const tokens = decl(plain.find(r => r.selectors.length === 1 && r.selectors[0] === ROOT));
  assert.deepEqual(tokens, { '--egdv-reveal-dur': 'var(--egdv-dur-fast)', '--egdv-reveal-out': '80ms' });
  assert.match(css.slice(lookBegin, begin), /--egdv-dur-fast: 150ms;/); assert.match(css.slice(lookBegin, begin), /--egdv-ease: cubic-bezier\(/);
  assert.ok(parseInt(tokens['--egdv-reveal-out'], 10) > 0 && parseInt(tokens['--egdv-reveal-out'], 10) <= 120, 'the wait is very short');
});

test('the table is whole: every resting rule of the look is in it, and every row is still written by its lane', () => {
  const before = readCssRules(css.slice(lookBegin, begin)).filter(r => r.media.length === 0 && hides(r));
  const known = new Set([...TABLE.map(row => row.rest), ...NOT_REST]);
  const found = [];
  for (const rule of before) {
    const token = rule.declarations.map(([k, v]) => k === 'opacity' && v.match(/^var\((--egdv-[a-z0-9-]*rest)\)$/)?.[1]).find(Boolean);
    if (token && Number(tokenValue(token)) !== 0) continue; // dimmed, not hidden (the grip at .35, tool card heads at .68)
    for (const selector of rule.selectors) { found.push(selector); assert.ok(known.has(selector), `a resting rule outside the reveal table: ${selector}`); }
  }
  for (const row of TABLE.filter(r => !r.faint)) assert.ok(found.includes(row.rest), `no longer written by ${row.lane}: ${row.rest}`);
  for (const selector of NOT_REST) assert.ok(found.includes(selector), selector);
  for (const row of TABLE) {
    const src = row.lane.startsWith('V9-') ? blockOf(row.lane) : blockOf(row.lane);
    assert.ok(src.includes(`${row.rest} {`) || src.includes(`${row.rest},`), `${row.lane} writes ${row.what}`);
    for (const w of row.wake ?? []) assert.ok(src.includes(`${w} {`) || src.includes(`${w},`), `${row.lane} wakes ${row.what}`);
  }
});

test('one rule for all: a short fade on showing, the same fade after a short wait on resting', () => {
  const fading = plain.filter(r => has(r, 'transition') && decl(r).transition !== 'none');
  assert.equal(fading.length, 2, 'the shown list and the rests-by-default list');
  for (const rule of fading) assert.equal(decl(rule).transition, TRANSITION);
  const [shown, restBase] = fading;
  assert.deepEqual(decl(shown), { [WAIT]: '0s', transition: TRANSITION });
  assert.deepEqual(decl(restBase), { [WAIT]: OUT, transition: TRANSITION });
  const waits = plain.filter(r => r.declarations.length === 1 && decl(r)[WAIT] === OUT);
  const wakes = plain.filter(r => r.declarations.length === 1 && decl(r)[WAIT] === '0s');
  assert.equal(waits.length, 1); assert.equal(wakes.length, 1);
  const order = r => plain.indexOf(r);
  assert.ok(order(shown) < order(waits[0]) && order(restBase) < order(wakes[0]), 'the resting and waking selectors come after the lists they refine');
  for (const row of TABLE) {
    if (row.base) {
      assert.ok(restBase.selectors.includes(row.via?.rest ?? row.rest), `rests by default: ${row.what}`);
      for (const w of row.via?.wake ?? row.wake) assert.ok(wakes[0].selectors.includes(w), `wakes without a wait: ${w}`);
    } else {
      assert.ok(waits[0].selectors.includes(row.rest), `waits before resting: ${row.what}`);
    }
  }
  assert.equal(restBase.selectors.length, TABLE.filter(r => r.base).length);
  assert.equal(waits[0].selectors.length, TABLE.filter(r => !r.base).length);
  assert.equal(wakes[0].selectors.length, TABLE.flatMap(r => r.wake ?? []).length);
  // Each resting row has its fade on the shown selector of the same element.
  const ON = {
    'empty Board control of a card head': `${ROOT} .egd-canvas-card :is(.egd-desk-window-board-menu, button.egd-codex-engine-chip)`,
    'engine chip and procedures of a chat card': [`${ROOT} .egd-canvas-card :is(.egd-desk-window-board-menu, button.egd-codex-engine-chip)`, `${ROOT} .egd-chat-card .egd-proc-toolbar`],
    'browser card navigation and menu': `${ROOT} .egd-browser-card :is(.egd-card-nav-btn, .egd-card-menu)`,
    'Board words and close of the folded suggestion row': `${ROOT} .egd-chat-card .egd-context-suggest[data-collapsed="true"] :is(.egd-context-suggest-board, .egd-context-suggest-close)`,
    'suggestions under an older answer': `${ROOT} .egd-codex-message-row-assistant .egd-codex-message-stack > .egd-codex-result-chips:not([data-testid]) > .egd-codex-result-chip`,
    'time of the last automatic record': `${ROOT} #egd-desk-rail .egd-rail-record-status[data-state="saved"]`,
    'unmeasured CPU or memory ring': `${ROOT} #egd-desk-rail ${UNMEASURED}`,
    'memo waiting row buttons': `${ROOT} .egd-memo-card :is(button.egd-memo-ask-open, button.egd-memo-ask-cancel, button.egd-memo-resolve, button.egd-memo-links, button.egd-memo-toggle)`,
    'memo head buttons': `${ROOT} .egd-memo-card :is(button.egd-memo-ask-open, button.egd-memo-ask-cancel, button.egd-memo-resolve, button.egd-memo-links, button.egd-memo-toggle)`,
  };
  const HEAD_SHOWN = `${ROOT} .egd-board-region-head > :is(.egd-board-region-topics, .egd-board-region-project[data-status="connected"], .egd-board-region-menu-button, .egd-board-region-current)`;
  const used = new Set();
  for (const row of TABLE.filter(r => !r.base)) {
    for (const on of [ON[row.what] ?? HEAD_SHOWN].flat()) { used.add(on); assert.ok(shown.selectors.includes(on), `the fade is on ${row.what}`); }
  }
  assert.equal(shown.selectors.length, used.size, 'no fade on anything outside the table');
});

test('what was hidden with visibility alone fades too, in place; the far tile row is named without the tile mark', () => {
  const byVisibility = TABLE.filter(r => r.how === 'visibility').map(r => r.rest);
  const fade = plain.find(r => r.declarations.length === 1 && decl(r).opacity === '0');
  assert.deepEqual(fade.selectors, byVisibility);
  assert.ok(TRANSITION.includes('visibility var(--egdv-reveal-dur)'), 'visibility flips only when the fade has ended');
  const tile = TABLE.find(r => r.lane === 'V9-TILES');
  assert.equal(block.includes('data-egd-tile-head'), false);
  assert.equal(plain.some(r => has(r, 'background') || has(r, 'box-shadow')), false, 'the face TILES gives the row on hover fades with the rule (background-color is in the list)');
  // The same element: the TILES selectors end in the row the reveal rule names, under the same card.
  for (const [mine, theirs] of [[tile.via.rest, tile.rest], [tile.via.wake[0], tile.wake[0]]]) {
    assert.ok(theirs.endsWith(' > .egd-card-header > .egd-desk-window-toolbar') && mine.endsWith(' > .egd-card-header > .egd-desk-window-toolbar'));
    assert.ok(theirs.startsWith(`${ROOT} .egd-browser-card[`) && mine.startsWith(`${ROOT} .egd-browser-card`));
  }
  assert.ok(tile.wake[0].includes(':hover >') && tile.via.wake[0].includes(':hover >'));
});

test('keyboard focus: one ring for every control that can rest unseen, fully drawn', () => {
  const ring = plain.filter(r => has(r, 'outline'));
  assert.equal(ring.length, 1);
  assert.deepEqual(decl(ring[0]), { outline: 'var(--egd-focus-outline)', 'outline-offset': 'var(--egd-focus-outline-offset)', opacity: '1', visibility: 'visible' });
  for (const selector of ring[0].selectors) assert.ok(selector.endsWith(':focus-visible'), selector);
  const all = ring[0].selectors.join('\n');
  for (const name of ['.egd-desk-window-board-menu', 'button.egd-codex-engine-chip', '.egd-proc-toolbar', '.egd-card-nav-btn', '.egd-card-menu', '.egd-context-suggest-board', '.egd-context-suggest-close', '.egd-codex-result-chip', '.egd-resource-button', 'button.egd-memo-ask-open', 'button.egd-memo-ask-cancel', 'button.egd-memo-resolve', 'button.egd-memo-links', 'button.egd-memo-toggle', '.egd-board-region-project', '.egd-board-region-menu-button', '.egd-board-region-topic', '.egd-edge-dot']) assert.ok(all.includes(name), name);
  assert.equal(/:focus(?!-visible|-within)/.test(block), false, 'never the pointer focus');
  // The pair is the surface's own, and forced colours already turn it to CanvasText there.
  assert.match(css.slice(0, lookBegin), /--egd-focus-outline: var\(--egd-focus-outline-width\) solid var\(--egd-focus-outline-color\);/);
  assert.match(css.slice(0, lookBegin), /--egd-focus-outline-color: CanvasText;/);
});

test('reduced motion: no transition, by the app setting here and by the first pass rule for the system setting', () => {
  const still = rules.filter(r => r.selectors[0].startsWith(`${ROOT}[data-egd-motion="reduce"] `));
  assert.equal(still.length, 1); assert.deepEqual(decl(still[0]), { transition: 'none' }); assert.deepEqual(still[0].media, []);
  const moving = selectorsWith(plain, r => has(r, 'transition') && decl(r).transition !== 'none');
  assert.deepEqual(still[0].selectors, moving.map(s => `${ROOT}[data-egd-motion="reduce"]${s.slice(ROOT.length)}`));
  assert.equal(block.includes('prefers-reduced-motion'), false, 'the look keeps its one system rule');
  const look = css.slice(lookBegin, lookEnd);
  assert.equal(look.split('@media (prefers-reduced-motion: reduce)').length - 1, 1);
  assert.match(css.slice(lookBegin, begin), /@media \(prefers-reduced-motion: reduce\) \{\n  :root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important; animation: none !important; \}/);
  // That rule reaches every element this block fades: each one is named by an egd- class or id.
  for (const selector of moving) assert.match(selector.split(/\s+/).pop(), /egd-/, selector);
});

test('more contrast, forced colours, no hover: nothing rests unseen', () => {
  const before = css.slice(lookBegin, begin);
  const inMedia = m => rules.filter(r => r.media.length === 1 && r.media[0] === m);
  const shownIn = m => new Map(inMedia(m).flatMap(r => r.selectors.map(s => [s, decl(r)])));
  const contrast = shownIn(CONTRAST), noHover = shownIn(NO_HOVER);
  const row = what => TABLE.find(r => r.what.startsWith(what));
  // The lanes that already had a rule keep it (a token set to 1, or their own selector); this block adds the missing ones.
  for (const token of ['--egdv-v6-dot-rest', '--egdv-v6-kind-rest', '--egdv-v7-set-rest', '--egdv-v7-nav-rest', '--egdv-v9-memo-rest']) assert.match(before, new RegExp(`@media \\(prefers-contrast: more\\), \\(forced-colors: active\\) \\{\\n  :root\\.egd-design-virtual \\{[^}]*${token}: 1;`), token);
  for (const token of ['--egdv-v7-set-rest', '--egdv-v7-nav-rest', '--egdv-v9-memo-rest']) assert.match(before, new RegExp(`@media \\(hover: none\\) \\{\\n  :root\\.egd-design-virtual \\{[^}]*${token}: 1;`), token);
  for (const what of ['time of the last', 'unmeasured', 'the [...] door']) assert.deepEqual(contrast.get(row(what).rest), { opacity: '1' }, what);
  for (const what of ['topic tags', "'현재 Board'"]) assert.deepEqual(contrast.get(row(what).rest), { visibility: 'visible', opacity: '1' }, what);
  for (const what of ['suggestions under', 'time of the last', 'unmeasured', 'the [...] door', 'edge dots']) assert.deepEqual(noHover.get(row(what).rest), { opacity: '1' }, what);
  for (const what of ['topic tags', "'현재 Board'"]) assert.deepEqual(noHover.get(row(what).rest), { visibility: 'visible', opacity: '1' }, what);
  // Only un-hiding inside the media rules.
  for (const rule of rules.filter(r => r.media.length)) for (const [key, value] of rule.declarations) assert.ok((key === 'opacity' && value === '1') || (key === 'visibility' && value === 'visible'), `${key}: ${value}`);
});

test('with the look off nothing applies: outside the V9 blocks the stylesheet is the base commit, byte for byte', t => {
  let base;
  try { base = execGitSyncCached(['show', `${BASE_COMMIT}:./${CSS_REL}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return t.skip('base commit not in this checkout'); }
  assert.equal(base.includes('V9-REVEAL'), false); assert.equal(base.includes('--egdv-reveal-'), false);
  const baseBegin = base.indexOf(LOOK_BEGIN), baseEnd = base.indexOf(LOOK_END);
  const stripFlags = src => src.replace(/\n?^[ \t]*\/\* EGD-FLAG-BEGIN (EGDESK_[A-Z0-9_]+) \*\/\n[\s\S]*?^[ \t]*\/\* EGD-FLAG-END \1 \*\/\n?/gm, '');
  assert.ok(stripFlags(css.slice(0, lookBegin)) === stripFlags(base.slice(0, baseBegin)), 'before the look: the base bytes');
  assert.ok(css.slice(lookEnd) === base.slice(baseEnd), 'after the look: the base bytes');
  const strip = src => src.replace(V9, '').replace(/\n{2,}/g, '\n\n');
  assert.ok(strip(css.slice(lookBegin, lookEnd)) === strip(base.slice(baseBegin, baseEnd)), 'inside the look: only V9 blocks differ');
  assert.equal(css.slice(0, lookBegin).includes('egdv-reveal'), false);
  // This lane's own range: taking the block out gives the base back when no other lane has landed.
  const without = css.slice(0, begin) + css.slice(end + END.length + 2);
  if (without.length === base.length) assert.ok(without === base, 'the stylesheet without the block equals the base');
  for (const rule of rules) for (const selector of rule.selectors) assert.ok(selector.startsWith(ROOT), selector);
});
