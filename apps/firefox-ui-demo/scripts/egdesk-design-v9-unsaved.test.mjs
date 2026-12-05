// Round n design ninth pass (lane UNSAVED; critique CRIT2-n #2, philosophy P5, P7). Holds: (1) the V9-UNSAVED CSS block is one
// marked block, the last one before the end of the look, every selector under the root class; (2) per state: the top bar says
// '저장 안 됨' as faint letters of the same size (4.5:1 or more), '현재 Board' rests unseen in place, the name row of the Board
// in use rests as a dot with the words in its title; (3) the words stay somewhere in every state: the name row keeps them
// whenever the top bar is off the screen, hidden, too narrow, or speaking of nothing; (4) the rail dot, the save button and a
// failed record are not matched; (5) look off: no write at all, and outside the marked ranges the files equal the base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as U from '../overlay/resources/EGDeskUnsavedMark.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '4a5fb5dd', LANE_COMMIT = '6687f660';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-UNSAVED-BEGIN */', END = '/* EGD-DESIGN-V9-UNSAVED-END */', PREV_END = '/* EGD-DESIGN-V9-FOCUSHEAD-END */';
const JS_BEGIN = '  // EGD-DESIGN-V9-UNSAVED-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-UNSAVED-JS-END\n';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const ROOT = ':root.egd-design-virtual';
const MEDIA = '@media (min-width: 521px) {';
const splitTop = text => { const out = []; let depth = 0, cur = ''; for (const ch of text) { if (ch === '(') depth += 1; if (ch === ')') depth -= 1; if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map(s => s.trim()).filter(Boolean); };
const parse = (src, media) => [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({
  media,
  selectors: splitTop(m[1]),
  decls: Object.fromEntries(m[2].split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf(':'); return [s.slice(0, i).trim(), s.slice(i + 1).trim()]; })),
}));
const mediaAt = bare.indexOf(MEDIA), mediaEnd = bare.lastIndexOf('}');
const rules = [...parse(bare.slice(0, mediaAt), false), ...parse(bare.slice(mediaAt + MEDIA.length, mediaEnd), true)];
const rule = (selector, media = false) => { const found = rules.find(r => r.media === media && r.selectors.includes(selector)); assert.ok(found, selector); return found.decls; };
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const BADGE = `${ROOT} #egd-desk-rail .egd-rail-dirty-badge`;
const HEAD = `${ROOT} .egd-board-region-head`;
const REST = `${HEAD}:not(:hover, :focus-within, :has([aria-expanded="true"]))`;
const BAR_GONE = ['egd-initial-browser-focus', 'egd-browser-fullscreen-active', 'egd-card-focus-active'];
const DOT = `${ROOT}:not(${BAR_GONE.map(c => `.${c}`).join(', ')}) .egd-board-region[data-active="true"] .egd-board-region-unsaved[data-egd-unsaved-dot="bar"]`;

// The name row's mark as the rule sees it: attributes and a log of every write.
function mark(text = '저장 안 됨') {
  const m = { textContent: text, hidden: false, attrs: new Map(), writes: [] };
  m.setAttribute = (k, v) => { m.writes.push(`set ${k}`); m.attrs.set(k, String(v)); };
  m.removeAttribute = k => { m.writes.push(`remove ${k}`); m.attrs.delete(k); };
  m.getAttribute = k => m.attrs.has(k) ? m.attrs.get(k) : null;
  return m;
}

test('v9 unsaved is one marked block, the last one before the end of the look', () => {
  assert.ok(begin > 0 && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-UNSAVED-').length - 1, 2, 'the name appears only in the two markers');
  const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END);
  assert.ok(begin > lookBegin && end < lookEnd, 'inside the look');
  // Round n (Main merge): other V9 lanes were merged between FOCUSHEAD and this block; only marked V9 blocks may sit there.
  assert.equal(css.slice(css.indexOf(PREV_END) + PREV_END.length, begin).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'after the FOCUSHEAD block, with only marked v9 blocks between');
  assert.equal(css.slice(end + END.length, lookEnd).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'nothing but later v9 blocks follows it inside the look');
});

test('every selector sits under the root class and names only the top bar badge and the Board name row', () => {
  assert.equal(rules.length, 6);
  for (const r of rules) for (const selector of r.selectors) {
    assert.ok(selector.startsWith(ROOT), selector);
    assert.match(selector, /\.egd-rail-dirty-badge$|\.egd-board-region-(title|unsaved|current)(\[data-egd-unsaved-dot="bar"\])?$/, selector);
  }
  assert.doesNotMatch(bare, /!important|display\s*:|content\s*:|pointer-events|egd-rail-save-btn|egd-rail-record|egd-rail-restore-btn|data-state|failed|egd-rail-icon|egd-left-rail|egd-board-region-project|egd-board-region-menu-button/);
  assert.equal((bare.match(/@media/g) || []).length, 1);
});

test('top bar: the badge is faint letters, no fill and no line, the size kept', () => {
  assert.deepEqual(rule(BADGE), { padding: '0', 'border-color': 'transparent', background: 'transparent', color: 'var(--egd-on-surface-variant)', 'font-weight': '500' });
  assert.deepEqual(rule(BADGE, true), { flex: 'none' }, 'never squeezed on a window wide enough to hold it');
  assert.doesNotMatch(bare, /font-size:(?!\s*0;)|line-height|max-width|min-height:(?!\s*14px)/, 'the badge keeps its 11px letters and its box height');
  assert.match(css, /\n\.egd-rail-dirty-badge \{\n  max-width: 72px;\n  min-height: 18px;[\s\S]*?font-size: 11px;/, 'the base size is the one kept');
  assert.match(css, /\n\.egd-rail-dirty-badge\[hidden\] \{\n  display: none;\n\}/, 'a hidden badge stays hidden: the look sets no display');
});

test('top bar: the faint letters keep 4.5:1 on the bar in the light and the dark set', () => {
  const lum = hex => { const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const pairs = name => [...css.matchAll(new RegExp(`\\n\\s*--egd-${name}: (#[0-9A-Fa-f]{6});`, 'g'))].map(m => m[1]);
  const inks = [...new Set(pairs('on-surface-variant'))], grounds = name => [...new Set(pairs(name))];
  assert.ok(inks.length >= 2 && grounds('surface-elevated').length >= 2, 'both sets are read');
  const lightInk = inks.find(h => lum(h) < 0.3), darkInk = inks.find(h => lum(h) > 0.3);
  for (const name of ['surface', 'surface-elevated']) {
    for (const ground of grounds(name)) {
      const ink = lum(ground) > 0.3 ? lightInk : darkInk;
      assert.ok(ratio(ink, ground) >= 4.5, `${ink} on ${name} ${ground}: ${ratio(ink, ground).toFixed(2)}`);
    }
  }
  assert.match(css, /--egd-frosted-bg: color-mix\(in srgb, var\(--egd-surface-elevated\) 98%, transparent\);/, 'the bar is the elevated surface');
});

test("name row: '현재 Board' rests unseen in its own place and returns on hover, focus or an open menu", () => {
  assert.deepEqual(rule(`${REST} > .egd-board-region-current`), { visibility: 'hidden' }, 'visibility keeps the room: nothing moves');
  assert.deepEqual(rule(`${HEAD} > .egd-board-region-title`), { order: '-2' });
  assert.deepEqual(rule(`${HEAD} > .egd-board-region-unsaved`), { order: '-1' }, 'name, unsaved mark, then the resting label: the dot stays by the name');
  for (const r of rules) for (const selector of r.selectors) {
    if (/visibility/.test(Object.keys(r.decls).join(' '))) assert.match(selector, /egd-board-region-current$/, 'only the label is hidden');
  }
  assert.match(js, /el\('span', \{ class: 'egd-board-region-current', hidden: true \}, '현재 Board'\),\n\s+el\('span', \{ class: 'egd-board-region-unsaved', hidden: true \}, '저장 안 됨'\),/, 'both spans are built as before');
});

test('name row: the Board in use rests as a dot only under the attribute, a wide window and a top bar on screen', () => {
  assert.deepEqual(rule(DOT, true), { gap: '0', 'min-height': '14px', 'font-size': '0' });
  assert.equal(rules.filter(r => 'font-size' in r.decls).length, 1, 'the words leave in one rule only');
  assert.equal(rules.find(r => 'font-size' in r.decls).media, true, 'not on a window of 520px or less, where the bar squeezes its badge');
  assert.match(css, /\n\.egd-board-region-unsaved::before \{\n  content: "";\n  width: 6px;\n  height: 6px;/, 'the dot has its own size, so it stays');
});

test('the words stay somewhere: every state that takes the top bar off the screen is excluded from the dot rule', () => {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const hiders = new Set();
  for (const m of plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0\s*(;|!|$))/.test(m[2])) continue;
    for (const selector of splitTop(m[1])) {
      if (!/#egd-desk-rail$/.test(selector)) continue;
      const cls = selector.match(/^:root\.([a-z-]+) #egd-desk-rail$/);
      assert.ok(cls, `a rule hides the whole top bar in a way the dot rule does not know: ${selector}`);
      hiders.add(cls[1]);
    }
  }
  assert.deepEqual([...hiders].sort(), [...BAR_GONE].sort());
  const hidesBadge = [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => /egd-rail-dirty-badge|egd-rail-switcher(?![-\w])/.test(m[1]) && /(display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0\s*(;|!|$))/.test(m[2])).map(m => m[1].trim());
  assert.deepEqual(hidesBadge, ['.egd-rail-dirty-badge[hidden]'], 'the badge is hidden only by its own hidden attribute, which the surface reads');
});

test('the words stay somewhere: the rule wants a dot only when the look is on, the Board is in use, unsaved, and the bar speaks', () => {
  assert.equal(U.unsavedDotWanted({ designOn: true, active: true, dirty: true, barBadgeShown: true }), true);
  for (const off of ['designOn', 'active', 'dirty', 'barBadgeShown']) {
    for (const value of [false, undefined, null, 'true', 1]) {
      assert.equal(U.unsavedDotWanted({ designOn: true, active: true, dirty: true, barBadgeShown: true, [off]: value }), false, `${off}=${value}`);
    }
  }
  assert.equal(U.unsavedDotWanted(), false);
  assert.equal(U.barBadgeShown({ hidden: false, textContent: '저장 안 됨' }), true);
  assert.equal(U.barBadgeShown({ hidden: true, textContent: '저장 안 됨' }), false, 'a hidden badge says nothing');
  assert.equal(U.barBadgeShown({ hidden: false, textContent: ' ' }), false, 'a badge without words says nothing');
  assert.equal(U.barBadgeShown(null), false, 'no top bar in the page');
});

test('the mark: the attribute and the title come and go together, the words are never written', () => {
  const m = mark();
  assert.equal(U.applyUnsavedDot(m, true), true);
  assert.deepEqual(m.writes, [`set ${U.UNSAVED_DOT_ATTR}`, 'set title']);
  assert.deepEqual([m.getAttribute(U.UNSAVED_DOT_ATTR), m.getAttribute('title'), m.textContent], ['bar', '저장 안 됨', '저장 안 됨']);
  assert.equal(U.applyUnsavedDot(m, true), true);
  assert.equal(m.writes.length, 2, 'no write without a change');
  assert.equal(U.applyUnsavedDot(m, false), false);
  assert.deepEqual(m.writes.slice(2), [`remove ${U.UNSAVED_DOT_ATTR}`, 'remove title']);
  assert.deepEqual([m.attrs.size, m.textContent, m.hidden], [0, '저장 안 됨', false], 'as it was built');
  const empty = mark('');
  assert.equal(U.applyUnsavedDot(empty, true), false, 'a mark with no words never loses them to a title');
  assert.deepEqual(empty.writes, []);
  assert.equal(U.applyUnsavedDot(null, true), false);
});

test('look off: a mark that never had the attribute is never written', () => {
  const m = mark();
  for (const want of [false, undefined, null]) assert.equal(U.applyUnsavedDot(m, want), false);
  assert.equal(U.applyUnsavedDot(m, U.unsavedDotWanted({ designOn: false, active: true, dirty: true, barBadgeShown: true })), false);
  assert.deepEqual(m.writes, []);
  const titled = mark(); titled.attrs.set('title', '다른 곳이 쓴 제목');
  U.applyUnsavedDot(titled, false);
  assert.deepEqual([titled.writes, titled.getAttribute('title')], [[], '다른 곳이 쓴 제목'], 'a title this rule did not write is left alone');
});

test('surface: the name row follows the badge, behind the look and behind typeof guards', () => {
  const from = js.indexOf(JS_BEGIN), to = js.indexOf(JS_END);
  assert.ok(from > 0 && to > from);
  const part = js.slice(from, to);
  assert.match(part, /const designOn = typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true;/);
  assert.match(part, /barBadgeShown: designOn && UnsavedMark\.barBadgeShown\(document\.querySelector\('#egd-desk-rail \.egd-rail-dirty-badge'\)\)/, 'look off: the page is not even read');
  assert.doesNotMatch(part, /textContent\s*=|\.hidden\s*=|classList|innerHTML|setTimeout/);
  assert.match(js, /if \(unsaved && unsaved\.hidden === dirty\) unsaved\.hidden = !dirty;\n    if \(typeof boardAgentsOn === 'function'/, 'syncBoardRegionMarks is as before (the BOARDROW test holds it byte for byte)');
  assert.equal(js.split('egd-rail-dirty-badge').length - 1, 3, 'the badge is built once, set in one place, and read by this rule: no other writer can hide it unseen');
  assert.equal(js.split('dirtyBadge.hidden = ').length - 1, 1);
  assert.match(js, /dirtyBadge\.dataset\.revision = String\(state\.agenda\.dirtyRevision \|\| 0\);\n    \}\n    if \(typeof syncAllBoardUnsavedDots === 'function'\) syncAllBoardUnsavedDots\(\);/, 'run again right after the badge is set');
  assert.ok(js.indexOf('function syncAllBoardUnsavedDots(') < js.indexOf("if (typeof syncAllBoardUnsavedDots === 'function')"), 'declared before its use');
  assert.match(js, /const saveBtn = document\.querySelector\('\.egd-rail-save-btn'\);\n    if \(saveBtn\) saveBtn\.hidden = !state\.agenda\.dirty;/, 'the save button is as before');
});

test('surface: syncBoardUnsavedDot writes only with the look on and removes what it wrote when the bar stops speaking', () => {
  const from = js.indexOf(JS_BEGIN), to = js.indexOf(JS_END);
  const src = js.slice(from, to).replace(/let UnsavedMark = null;\n\s+try \{ UnsavedMark = ChromeUtils[^\n]+\n/, '');
  const make = new Function('UnsavedMark', 'designVirtualWatch', 'document', 'state', `${src}\nreturn { syncBoardUnsavedDot, syncAllBoardUnsavedDots };`);
  let on = false, reads = 0;
  const badge = { hidden: false, textContent: '저장 안 됨' };
  const m = mark(), other = mark();
  const regions = { a: { querySelector: () => m }, b: { querySelector: () => other } };
  const document = { querySelector: () => { reads += 1; return badge; }, getElementById: id => regions[id] || null };
  const state = { boards: { activeProjectionId: 'a', projections: { a: { id: 'a', dirty: true }, b: { id: 'b', dirty: true } } } };
  const fn = make(U, { isOn: () => on }, document, state);
  assert.equal(fn.syncBoardUnsavedDot(m, true, true), false);
  fn.syncAllBoardUnsavedDots();
  assert.deepEqual([m.writes, other.writes, reads], [[], [], 0], 'look off: nothing read, nothing written');
  on = true;
  fn.syncAllBoardUnsavedDots();
  assert.deepEqual([m.getAttribute(U.UNSAVED_DOT_ATTR), m.getAttribute('title')], ['bar', '저장 안 됨']);
  assert.deepEqual(other.writes, [], 'another unsaved Board keeps its words: the bar speaks of the Board in use');
  badge.hidden = true;
  fn.syncAllBoardUnsavedDots();
  assert.equal(m.attrs.size, 0, 'the bar stopped speaking: the words are back on the name row');
  badge.hidden = false; fn.syncAllBoardUnsavedDots(); assert.equal(m.attrs.size, 2);
  on = false; fn.syncAllBoardUnsavedDots();
  assert.equal(m.attrs.size, 0, 'the look went off: the mark is as it was built');
});

test('look off: outside the marked ranges the stylesheet and the surface script equal the base commit', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL);
  // Round n (Main merge): later lanes change the same files, so this off check reads the lane's own commit (static proof), not the moving tree.
  const css = gitFile(LANE_COMMIT, CSS_REL), js = gitFile(LANE_COMMIT, JS_REL);
  if (baseCss == null || baseJs == null || css == null || js == null) { t.skip('base or lane commit not in this clone'); return; }
  const begin = css.indexOf(BEGIN), end = css.indexOf(END);
  const lookEnd = css.indexOf(LOOK_END);
  assert.equal(css.slice(0, begin).replace(/\n$/, '') + css.slice(end + END.length + 1), baseCss.replace(/\r\n/g, '\n'), 'the stylesheet without the block is the base stylesheet');
  assert.ok(begin < lookEnd);
  const from = js.indexOf(JS_BEGIN), to = js.indexOf(JS_END) + JS_END.length;
  const stripped = (js.slice(0, from) + js.slice(to))
    .replace("    if (typeof syncAllBoardUnsavedDots === 'function') syncAllBoardUnsavedDots(); // v9 lane UNSAVED: the name row follows the badge just set\n", '');
  assert.equal(stripped, baseJs, 'the script without the marked range and the one guarded call is the base script');
  assert.equal(gitFile(BASE_COMMIT, 'overlay/resources/EGDeskUnsavedMark.sys.mjs'), null, 'the rule module is new');
});
