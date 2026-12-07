// Round n design ninth pass (lane LOCALMARK; philosophy P17). Holds: (1) the V9-LOCALMARK CSS block is one marked block inside the look,
// before REVEAL, every selector under the root class and on the marked line only; (2) at rest only the ink of the words steps aside
// (the words stay in the node, so the accessible name and the tooltip keep them), pointer or keyboard focus brings them back with the
// look's reveal timing, reduced motion / more contrast / no pointer are respected; (3) the surface section marks the line only with the
// look on, look off it only reads; (4) outside the marked block, section and hook line the files equal the base commit (static).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as ChatStatusView from '../overlay/resources/EGDeskChatStatusView.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '37c9b657';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js', VIEW_REL = 'overlay/resources/EGDeskChatStatusView.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-LOCALMARK-BEGIN */', END = '/* EGD-DESIGN-V9-LOCALMARK-END */', REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const JS_BEGIN = '  // EGD-DESIGN-V9-LOCALMARK-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-LOCALMARK-JS-END\n';
const HOOK = "        if (typeof localMarkApply === 'function') localMarkApply(conversation); // V9-LOCALMARK: the 'this PC only' line rests as one device outline (look on only)\n";
const LINE = ':root.egd-design-virtual p[data-testid="chat-local-history-coverage"][data-localmark="device"]';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const section = js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END) + JS_END.length);
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
// selector -> declarations of the block, media rules flattened under 'media|selector'
function rules() {
  const out = new Map();
  const walk = (text, prefix) => {
    const re = /([^{}]+)\{((?:[^{}]|\{[^{}]*\})*)\}/g; let m;
    while ((m = re.exec(text))) {
      const head = m[1].trim();
      if (head.startsWith('@media')) walk(m[2], `${head}|`);
      else for (const sel of head.split(/,\s*\n/)) out.set(prefix + sel.trim(), m[2].replace(/\s+/g, ' ').trim());
    }
  };
  walk(bare, '');
  return out;
}
const R = rules();
const FULL = '이 기기에 저장된 기록 · 전체 대화 범위 미확인';

test('v9 localmark is one marked block inside the look, before REVEAL', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END), reveal = css.indexOf(REVEAL);
  assert.ok(lookBegin >= 0 && begin > lookBegin && end > begin && end < lookEnd);
  assert.ok(reveal > end, 'REVEAL comes after it');
  assert.equal(css.split('EGD-DESIGN-V9-LOCALMARK-').length - 1, 2, 'the name appears only in the two markers');
  assert.equal(css.split('localmark').length - 1, block.split('localmark').length - 1, 'nothing outside the block names the lane');
  assert.doesNotMatch(bare, /\.egd-codex-run-status/, 'the row class is not named: the row rules of other lanes stay as they are');
  assert.ok(readCssRules(block).length >= 1);
});

test('every rule is under the root class and on the marked line only; existing tokens only; no new words', () => {
  assert.ok(R.size >= 6);
  for (const key of R.keys()) {
    const sel = key.split('|').pop();
    assert.ok(sel.startsWith(':root.egd-design-virtual'), sel);
    assert.ok(sel.includes('p[data-testid="chat-local-history-coverage"][data-localmark="device"]'), sel);
  }
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|!important|[1-9]\d*m?s\b/i, 'no raw colour, no raw time');
  for (const name of bare.match(/var\(--[a-z0-9-]+/g)) assert.match(name, /^var\(--egdv?-/);
  assert.doesNotMatch(bare, /[가-힣]/, 'the block carries no words');
  assert.match(R.get(`${LINE}::before`), /content: ""/, 'the glyph is drawn, not written');
  assert.doesNotMatch(block, /\u2014/);
});

test('rest: only the ink of the words steps aside, the node and its words stay (accessible tree), the glyph keeps its own ink', () => {
  const rest = R.get(`${LINE}:not(:hover, :focus, :focus-within)`);
  assert.match(rest, /color: transparent;/);
  assert.doesNotMatch(bare, /display:\s*none|visibility|font-size:\s*0|text-indent|clip|opacity|content:\s*"[^"]/, 'the words are never taken out of the tree or replaced');
  const glyph = R.get(`${LINE}::before`);
  assert.match(glyph, /border: 1\.5px solid var\(--egd-on-surface-variant\);/, 'drawn with borders in the secondary ink, not in the stepped-aside ink');
  assert.doesNotMatch(glyph, /currentColor/i);
  assert.match(glyph, /flex: none;/);
});

test('reveal: pointer or keyboard focus brings the words back with the reveal timing (in at once, out after the wait)', () => {
  const base = R.get(LINE), rest = R.get(`${LINE}:not(:hover, :focus, :focus-within)`);
  assert.match(base, /--egdv-reveal-wait: 0s;/);
  assert.match(base, /transition: color var\(--egdv-reveal-dur, var\(--egdv-dur-fast\)\) var\(--egdv-ease\) var\(--egdv-reveal-wait, 0s\);/);
  assert.match(rest, /--egdv-reveal-wait: var\(--egdv-reveal-out, 0s\);/);
  assert.doesNotMatch(base, /color: transparent/, 'hovered or focused: the STATUS ink shows');
  const status = css.slice(css.indexOf('/* EGD-DESIGN-V9-STATUS-BEGIN'), css.indexOf('/* EGD-DESIGN-V9-STATUS-END */'));
  assert.match(status, /p\.egd-codex-run-status\[data-rest="local-only"\] \{[^}]*color: var\(--egd-on-surface-variant\);/);
  assert.ok(css.indexOf('/* EGD-DESIGN-V9-STATUS-BEGIN') < begin, 'this block comes later than STATUS');
  assert.match(css.slice(css.indexOf(REVEAL)), /--egdv-reveal-dur: var\(--egdv-dur-fast\);\n  --egdv-reveal-out: /, 'the timing is the one REVEAL defines');
  const ring = R.get(`${LINE}:focus-visible`);
  assert.match(ring, /outline: var\(--egd-focus-outline\);/); assert.match(ring, /outline-offset: var\(--egd-focus-outline-offset\);/);
  assert.doesNotMatch(bare, /transform|translate|margin|padding|height: auto|max-width/, 'nothing moves or resizes');
});

test('settings: reduced motion has no fade; more contrast, forced colours or no pointer keep the words drawn', () => {
  assert.equal(R.get(':root.egd-design-virtual[data-egd-motion="reduce"] p[data-testid="chat-local-history-coverage"][data-localmark="device"]'), 'transition: none;');
  const contrast = '@media (prefers-contrast: more), (forced-colors: active)|';
  assert.equal(R.get(`${contrast}${LINE}:not(:hover, :focus, :focus-within)`), 'color: var(--egd-on-surface);');
  assert.equal(R.get(`${contrast}${LINE}::before`), 'border-color: var(--egd-on-surface);');
  assert.equal(R.get(`@media (hover: none)|${LINE}:not(:hover, :focus, :focus-within)`), 'color: var(--egd-on-surface-variant);');
});

// The surface helpers run on plain objects standing in for nodes.
function helper(on) {
  const fn = section.slice(section.indexOf('  function localMarkApply'), section.indexOf(JS_END));
  return new Function('designLookOn', `${fn}\nreturn localMarkApply;`)(on === undefined ? undefined : () => on);
}
function line({ rested = true } = {}) {
  const log = [], attrs = rested ? { 'aria-label': `${ChatStatusView.LOCAL_HISTORY_ONLY_TEXT} · ${FULL}` } : {};
  const row = { textContent: rested ? ChatStatusView.LOCAL_HISTORY_ONLY_TEXT : FULL, dataset: {}, attrs,
    getAttribute(k) { log.push(`get ${k}`); return attrs[k] ?? null; }, setAttribute(k, v) { log.push(`set ${k}`); attrs[k] = v; } };
  if (rested) { row.title = FULL; row.dataset.rest = 'local-only'; }
  const conversation = { asked: [], querySelector(sel) { this.asked.push(sel); return rested ? row : null; } };
  return { row, log, conversation };
}

test('surface, look on: the rested line is marked, takes keyboard focus, and keeps the same words as name and tooltip', () => {
  const { row, conversation } = line();
  assert.equal(helper(true)(conversation), true);
  assert.deepEqual(conversation.asked, ['p.egd-codex-run-status[data-testid="chat-local-history-coverage"][data-rest="local-only"]']);
  assert.equal(row.dataset.localmark, 'device');
  assert.equal(row.attrs.tabindex, '0');
  assert.equal(row.attrs.role, 'note', 'a focus stop on a <p> reads its name only with a role (round o FIXP2-3)');
  assert.equal(row.attrs['aria-label'], row.title, 'the name is the words of the tooltip');
  assert.equal(row.textContent, ChatStatusView.LOCAL_HISTORY_ONLY_TEXT, 'the words stay in the node');
  assert.equal(row.attrs['aria-label'], `${ChatStatusView.LOCAL_HISTORY_ONLY_TEXT} · ${FULL}`, 'accessible name unchanged');
  assert.equal(row.title, row.attrs['aria-label'], 'the tooltip says the same words (and still the full fact)');
  assert.ok(row.title.startsWith(ChatStatusView.LOCAL_HISTORY_ONLY_TEXT));
});

test('surface, look on, a rested line without a name: no role is given (a role without a name would announce nothing)', () => {
  const { row, conversation } = line(); delete row.attrs['aria-label'];
  assert.equal(helper(true)(conversation), true);
  assert.equal(row.attrs.role, undefined);
});

test('surface: a line that is not the rested one (partial, failed) is not found, nothing is written', () => {
  const { row, log, conversation } = line({ rested: false });
  assert.equal(helper(true)(conversation), false);
  assert.deepEqual(log, []); assert.deepEqual(row.dataset, {}); assert.equal('title' in row, false);
  assert.equal(helper(true)(null), false); assert.equal(helper(true)({}), false);
});

test('surface, look off or unknown: read only (no query, no attribute, no class, no timer)', () => {
  for (const on of [false, undefined, null]) {
    const { row, log, conversation } = line();
    assert.equal(helper(on)(conversation), false);
    assert.deepEqual(conversation.asked, []); assert.deepEqual(log, []);
    assert.deepEqual(row.dataset, { rest: 'local-only' }); assert.equal(row.title, FULL); assert.equal(row.attrs.tabindex, undefined); assert.equal(row.attrs.role, undefined);
  }
  const code = section.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /setTimeout|setInterval|requestAnimationFrame|classList|addEventListener|[가-힣]/, 'no timer, no class, no listener, no words');
  assert.match(code, /if \(typeof designLookOn !== 'function' \|\| !designLookOn\(\)\) return false;\n      const row/, 'the look is asked before anything is touched');
});

test('wiring: one marked section and one guarded hook line; no new words anywhere', () => {
  assert.equal(js.split('EGD-DESIGN-V9-LOCALMARK-JS-').length - 1, 2);
  assert.equal(js.split(HOOK).length - 1, 1);
  const outside = js.replace(section, '').replace(HOOK, '');
  assert.doesNotMatch(outside, /localMark|localmark|LOCALMARK/, 'nothing else names the lane');
  assert.ok(js.indexOf("restLocalHistoryCoverage(conversation, activeThread);") < js.indexOf(HOOK), 'the hook runs after the line was rested');
  assert.equal(ChatStatusView.LOCAL_HISTORY_ONLY_TEXT, '이 컴퓨터에 있는 대화만 표시됩니다');
});

test('off identity (static): outside the marked block, section and hook line the lane equals the base commit', t => {
  // Round n (Main, after merging): the lane's own commit against its base, not the merged tree (other lanes change these files too)
  const js = gitFile('d05fc58d', JS_REL), css = gitFile('d05fc58d', CSS_REL);
  if (js === null || css === null) { t.skip('the lane commit is not in this checkout'); return; }
  const read = rel => gitFile('d05fc58d', rel);
  const baseJs = gitFile(BASE_COMMIT, JS_REL), baseCss = gitFile(BASE_COMMIT, CSS_REL), baseView = gitFile(BASE_COMMIT, VIEW_REL);
  if (baseJs === null || baseCss === null || baseView === null) { t.skip('the base commit is not in this checkout'); return; }
  assert.doesNotMatch(baseJs, /localMark|localmark|LOCALMARK/); assert.doesNotMatch(baseCss, /localmark|LOCALMARK/);
  assert.equal(read(VIEW_REL), baseView, 'the view model (and its words) is the base file');
  // the hook: the lines around it are neighbours in the base
  const at = js.indexOf(HOOK), prev = js.lastIndexOf('\n', at - 2) + 1, next = js.indexOf('\n', at + HOOK.length) + 1;
  assert.ok(baseJs.includes(js.slice(prev, at) + js.slice(at + HOOK.length, next)), 'the two lines around the hook are neighbours in the base');
  // the status helpers and the place where the line is made
  const range = (src, a, b) => { const from = src.indexOf(a), to = src.indexOf(b, from); assert.ok(from >= 0 && to > from, a); return src.slice(from, to); };
  assert.equal(range(js, '  function designLookOn() {', '  function openChatFileReference('), range(baseJs, '  function designLookOn() {', '  function openChatFileReference('));
  const A = "        if (activeThread.localHistoryCoverage && activeThread.localHistoryCoverage.status !== 'complete')", B = "data: { testid: 'chat-board-member-history-partial' }";
  assert.equal(range(js, A, B).replace(HOOK, ''), range(baseJs, A, B));
  // the JS section stands between two base lines, or beside another marked section
  const sAt = js.indexOf(JS_BEGIN), sEnd = js.indexOf(JS_END) + JS_END.length;
  const before = js.slice(js.lastIndexOf('\n', sAt - 2) + 1, sAt), after = js.slice(sEnd, js.indexOf('\n', sEnd) + 1);
  assert.ok(baseJs.includes(before + after) || /EGD-DESIGN-V9-[A-Z0-9-]+-JS-(BEGIN|END)/.test(before + after));
  // the CSS: the STATUS block and REVEAL to the end of the look are the base text
  const status = src => range(src, '/* EGD-DESIGN-V9-STATUS-BEGIN', '/* EGD-DESIGN-V9-STATUS-END */');
  assert.equal(status(css), status(baseCss));
  const tail = src => src.slice(src.indexOf(REVEAL), src.indexOf(LOOK_END) + LOOK_END.length);
  assert.equal(tail(css), tail(baseCss), 'REVEAL to the end of the look is the base text');
  if (css.slice(end + END.length, end + END.length + 2 + REVEAL.length) === '\n\n' + REVEAL) {
    assert.equal(css.slice(0, begin) + css.slice(end + END.length + 2), baseCss, 'this checkout: the block taken out, the file is the base file');
  }
});

test('public repo hygiene of the added lines', () => {
  for (const text of [section, block, HOOK]) assert.doesNotMatch(text, /\u2014|\/Users\/|@[a-z0-9-]+\.(com|net|kr)/);
});
