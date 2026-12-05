// Round n design ninth pass (lane FOCUSHEAD; person: feedback by talking, not by configuring; philosophy P1, P5, P7). Holds:
// (1) the V9-FOCUSHEAD CSS block is one marked block, the last one before the end of the look, every selector under the root
// class and under the attribute the surface writes only while the look is on; (2) per state: no Board -> one picture, a Board
// or a pending check -> as before; a known saved procedure -> words, unknown or none -> one picture; (3) title, aria-label and
// the press handler are never written by the rule; (4) look off: no write at all, and outside the marked ranges the files
// equal the base commit; (5) the header-one and quiet-empty flag rules still hold when the look applies first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as F from '../overlay/resources/EGDeskFocusHead.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '60d3f81b';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-FOCUSHEAD-BEGIN */', END = '/* EGD-DESIGN-V9-FOCUSHEAD-END */';
const JS_BEGIN = '  // EGD-DESIGN-V9-FOCUSHEAD-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-FOCUSHEAD-JS-END\n';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const ROOT = ':root.egd-design-virtual';
const splitTop = text => { const out = []; let depth = 0, cur = ''; for (const ch of text) { if (ch === '(') depth += 1; if (ch === ')') depth -= 1; if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map(s => s.trim()).filter(Boolean); };
const rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({
  selectors: splitTop(m[1]),
  decls: Object.fromEntries(m[2].split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf(':'); return [s.slice(0, i).trim(), s.slice(i + 1).trim()]; })),
}));
const rule = selector => { const found = rules.find(r => r.selectors.includes(selector)); assert.ok(found, selector); return found.decls; };
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const BOTH = `${ROOT} .egd-canvas-card :is(.egd-desk-window-board-menu, .egd-proc-toolbar)[data-egd-head-glyph]`;
const BOARD = `${ROOT} .egd-canvas-card .egd-desk-window-board-menu[data-egd-head-glyph]`;
const PROC = `${ROOT} .egd-canvas-card .egd-proc-toolbar[data-egd-head-glyph]`;

// A button as the rule sees it: children, attributes, and a log of every write.
function button({ title = 't', label = 'l' } = {}) {
  const b = { children: [], attrs: new Map([['title', title], ['aria-label', label]]), writes: [], onclick: () => 'pressed', _text: { textContent: '소속 없음' } };
  b.setAttribute = (k, v) => { b.writes.push(`set ${k}`); b.attrs.set(k, String(v)); };
  b.removeAttribute = k => { b.writes.push(`remove ${k}`); b.attrs.delete(k); };
  b.getAttribute = k => b.attrs.has(k) ? b.attrs.get(k) : null;
  b.insertBefore = (node, ref) => { b.writes.push('insert'); node.parentNode = b; const at = ref ? b.children.indexOf(ref) : -1; if (at < 0) b.children.push(node); else b.children.splice(at, 0, node); };
  Object.defineProperty(b, 'firstChild', { get: () => b.children[0] || null });
  return b;
}
const glyph = b => () => { const g = { cls: F.HEAD_GLYPH_CLASS, parentNode: null }; g.remove = () => { b.writes.push('remove child'); b.children.splice(b.children.indexOf(g), 1); g.parentNode = null; }; return g; };

test('v9 focushead is one marked block, the last one before the end of the look', () => {
  assert.ok(begin > 0 && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-FOCUSHEAD').length - 1, 2, 'the name appears only in the two markers');
  assert.ok(begin > css.indexOf(LOOK_BEGIN));
  assert.equal(css.slice(css.indexOf('/* EGD-DESIGN-V9-BOARDROW-END */') + '/* EGD-DESIGN-V9-BOARDROW-END */'.length, begin).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'after the BOARDROW block');
  assert.ok(begin > css.indexOf('/* EGD-DESIGN-V9-BOARDROW-END */'));
  assert.equal(css.slice(end + END.length, css.indexOf(LOOK_END)).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'nothing but later v9 blocks follows it inside the look');
});

test('every selector sits under the root class and under the attribute the surface writes', () => {
  assert.equal(rules.length, 5);
  assert.ok(readCssRules(block).length >= 5);
  for (const { selectors } of rules) for (const selector of selectors) {
    assert.ok(selector.startsWith(`${ROOT} .egd-canvas-card `) && !selector.slice(ROOT.length).includes(':root'), selector);
    assert.match(selector, /\[data-egd-head-glyph\]/, selector);
    assert.match(selector, /\.egd-desk-window-board-menu|\.egd-proc-toolbar/, selector);
  }
  assert.doesNotMatch(bare, /@media|transition|animation|visibility|opacity|pointer-events|--egdv-|egd-design-(?!virtual)|data-owned|data-egd-empty/);
  assert.equal(bare.split('!important').length - 1, 1, 'only the picture child answers its own inline display none');
});

test('targets: the picture shows, the words and the chevron leave, the button keeps a pressable size', () => {
  assert.deepEqual(rule(`${BOTH} > .egd-head-glyph`), { display: 'inline-flex !important', 'align-items': 'center', 'justify-content': 'center' });
  assert.deepEqual(rule(`${BOTH} > .egd-head-glyph > .egd-ui-icon`), { width: '13px', height: '13px' });
  assert.deepEqual(rule(`${BOARD} > :is(.egd-desk-window-board-menu-text, .egd-desk-window-board-menu-icon)`), { display: 'none' });
  assert.deepEqual(rule(BOARD), { 'justify-content': 'center', 'min-width': '24px' });
  assert.deepEqual(rule(PROC), { 'min-width': '28px', 'font-size': '0' });
  // The base height of each button is not restated: 20px for the Board control, 24px least for a chat head action.
  for (const r of rules) for (const prop of ['height', 'min-height', 'padding', 'display']) if (!r.selectors[0].includes('>')) assert.equal(prop in r.decls, false, prop);
  assert.match(css, /\n\.egd-desk-window-board-menu \{[^}]*height: 20px;[^}]*padding: 0 4px;/);
  assert.match(css, /\n\.egd-chat-card-action \{[^}]*min-height: 24px;[^}]*padding: 0 8px;/);
  // Both chevrons carry the class the rule names; the words of the Board control are their own child.
  assert.equal(js.split(`}, boardMenuText, deskIcon('chevron', 'egd-ui-icon egd-desk-window-board-menu-icon'));`).length - 1, 2);
});

test('Board control by state: none -> picture; a Board or a pending check -> untouched', () => {
  assert.equal(F.boardGlyphWanted({ designOn: true, owned: 'none' }), true);
  for (const owned of ['owned', 'unknown', '', undefined, null]) assert.equal(F.boardGlyphWanted({ designOn: true, owned }), false, String(owned));
  for (const designOn of [false, undefined, null, 'on', 1]) assert.equal(F.boardGlyphWanted({ designOn, owned: 'none' }), false);
  assert.equal(F.boardGlyphWanted(), false);
  const b = button({ title: '소속 없음 · Board에 넣기', label: '소속 없음 · Board에 넣기' });
  const chevron = { cls: 'chevron' }; b.children.push(b._text, chevron);
  assert.equal(F.applyHeadGlyph(b, F.boardGlyphWanted({ designOn: true, owned: 'none' }), glyph(b)), true);
  assert.deepEqual(b.writes, ['insert', `set ${F.HEAD_GLYPH_ATTR}`]);
  assert.equal(b.children[0].cls, F.HEAD_GLYPH_CLASS); assert.equal(b.children.length, 3, 'words and chevron stay in the DOM');
  assert.equal(F.applyHeadGlyph(b, true, glyph(b)), true); assert.equal(b.writes.length, 2, 'no second write');
  // The card joins a Board: the picture leaves, the name is words again.
  assert.equal(F.applyHeadGlyph(b, F.boardGlyphWanted({ designOn: true, owned: 'owned' }), glyph(b)), false);
  assert.deepEqual(b.writes.slice(2), ['remove child', `remove ${F.HEAD_GLYPH_ATTR}`]);
  assert.deepEqual(b.children, [b._text, chevron]); assert.equal(b.attrs.has(F.HEAD_GLYPH_ATTR), false);
  // Pending check: never the picture.
  assert.equal(F.applyHeadGlyph(b, F.boardGlyphWanted({ designOn: true, owned: 'unknown' }), glyph(b)), false); assert.equal(b.writes.length, 4);
});

test('procedure opener: a known saved procedure is words; not read yet or none is the picture', () => {
  for (const knownCount of [null, undefined, 0, -1, 1.5, '2', NaN]) assert.equal(F.procedureGlyphWanted({ designOn: true, knownCount }), true, String(knownCount));
  for (const knownCount of [1, 2, 40]) assert.equal(F.procedureGlyphWanted({ designOn: true, knownCount }), false);
  for (const knownCount of [null, 0, 3]) assert.equal(F.procedureGlyphWanted({ designOn: false, knownCount }), false);
  const b = button({ title: '저장한 절차 보기', label: '저장한 절차 보기' });
  F.applyHeadGlyph(b, F.procedureGlyphWanted({ designOn: true, knownCount: null }), glyph(b)); assert.equal(b.attrs.get(F.HEAD_GLYPH_ATTR), 'true');
  F.applyHeadGlyph(b, F.procedureGlyphWanted({ designOn: true, knownCount: 2 }), glyph(b)); assert.equal(b.attrs.has(F.HEAD_GLYPH_ATTR), false); assert.equal(b.children.length, 0);
});

test('title, aria-label and the press handler are never written; icons are existing deskIcon shapes', () => {
  const b = button({ title: '소속 없음 · Board에 넣기', label: '소속 없음 · Board에 넣기' }); const press = b.onclick;
  F.applyHeadGlyph(b, true, glyph(b)); F.applyHeadGlyph(b, false, glyph(b)); F.applyHeadGlyph(b, true, glyph(b));
  assert.equal(b.attrs.get('title'), '소속 없음 · Board에 넣기'); assert.equal(b.attrs.get('aria-label'), '소속 없음 · Board에 넣기');
  assert.equal(b.onclick, press); assert.equal(b._text.textContent, '소속 없음');
  for (const w of b.writes) assert.match(w, /^(insert|remove child|(set|remove) data-egd-head-glyph)$/);
  assert.deepEqual({ ...F.HEAD_GLYPH_ICONS }, { board: 'board', procedure: 'result' });
  for (const name of Object.values(F.HEAD_GLYPH_ICONS)) assert.match(js, new RegExp(`\\n    ${name}: \\[\\[`), name);
  // The surface still writes the same names on the Board control, and the opener keeps its title from the one copy table.
  assert.match(js, /kind === 'unknown' \? '소속 Board 확인' : '소속 없음 · Board에 넣기';/);
  assert.match(js, /title: ProcedureView\.COPY\.toolbarTitle,\n\s+'aria-label': ProcedureView\.COPY\.toolbarTitle, data: \{ testid: 'chat-procedures' \}/);
  assert.match(read('overlay/resources/EGDeskProcedureView.sys.mjs'), /toolbarTitle: '저장한 절차 보기',/);
  // The picture child is decoration: hidden from the accessibility tree, unseen unless the block shows it.
  assert.match(js, /el\('span', \{ class: FocusHead\.HEAD_GLYPH_CLASS, style: 'display: none', 'aria-hidden': 'true' \}, deskIcon\(FocusHead\.HEAD_GLYPH_ICONS\[which\]\)\)/);
  const mod = read('overlay/resources/EGDeskFocusHead.sys.mjs').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(mod, /[가-힣]|setTimeout|document\.|window\.|querySelector/, 'no words, no timers, no lookups');
});

test('look off: a button that never had the picture is only read; a failing button never throws', () => {
  for (const want of [false, undefined, null, 'true', 1]) { const b = button(); assert.equal(F.applyHeadGlyph(b, want, glyph(b)), false); assert.deepEqual(b.writes, []); assert.equal(b.children.length, 0); }
  assert.equal(F.applyHeadGlyph(null, true, () => ({})), false); assert.equal(F.applyHeadGlyph({}, true, () => ({})), false);
  const b = button(); assert.equal(F.applyHeadGlyph(b, true, null), false); assert.equal(F.applyHeadGlyph(b, true, () => null), false); assert.deepEqual(b.writes, []);
  const bad = button(); bad.insertBefore = () => { throw new Error('x'); }; assert.equal(F.applyHeadGlyph(bad, true, glyph(bad)), false);
  // The look goes off after the picture was put: the next sync takes it away again.
  const c = button(); F.applyHeadGlyph(c, true, glyph(c)); assert.equal(F.applyHeadGlyph(c, F.boardGlyphWanted({ designOn: false, owned: 'none' }), glyph(c)), false);
  assert.equal(c.children.length, 0); assert.equal(c.attrs.has(F.HEAD_GLYPH_ATTR), false);
});

test('surface wiring: isOn() decides, harness-safe guards, a late capability re-marks', () => {
  const from = js.indexOf(JS_BEGIN), to = js.indexOf(JS_END);
  assert.ok(from > 0 && to > from); const part = js.slice(from, to);
  assert.match(part, /const designOn = typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true;/);
  assert.match(part, /FocusHead\.boardGlyphWanted\(\{ designOn, owned: value \}\)/); assert.match(part, /FocusHead\.procedureGlyphWanted\(\{ designOn, knownCount: value \}\)/);
  assert.ok(js.indexOf('let designVirtualWatch = null;') < from, 'the watch is declared before the rule reads it');
  assert.match(js, /if \(control\.getAttribute\('aria-label'\) !== name\) control\.setAttribute\('aria-label', name\);\n\s+if \(typeof syncHeadGlyph === 'function'\) syncHeadGlyph\(control, 'board', kind\);/);
  assert.match(js, /if \(typeof syncHeadGlyph === 'function'\) syncHeadGlyph\(actions\.querySelector\('\[data-testid="chat-procedures"\]'\), 'procedure', typeof quietEmptyProcedureCount === 'undefined' \? null : quietEmptyProcedureCount\);/);
  assert.equal(js.split('syncHeadGlyph(').length - 1, 3, 'one definition and two calls');
  assert.match(js, /if \(lookBefore !== null && \(designVirtualWatch\?\.isOn\?\.\(\) === true\) !== lookBefore\) syncAllDeskWindowBoardMetadata\(\);/);
});

// Round n (Main): later lanes change the same files, so this off check reads the lane's own commit (static proof), not the moving tree.
const LANE_COMMIT = 'de7b03ed';
test('with the look off nothing applies: outside the marked ranges the files equal the base commit', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL);
  const css = gitFile(LANE_COMMIT, CSS_REL), js = gitFile(LANE_COMMIT, JS_REL);
  if (!baseCss || !baseJs || !css || !js) return t.skip('base or lane commit not in this checkout');
  assert.equal(baseCss.includes('FOCUSHEAD'), false); assert.equal(baseJs.includes('FOCUSHEAD'), false);
  // CSS, range comparison: the look range with v9 blocks the base does not have taken out; and the rules a window with the look off reads.
  const range = src => src.slice(src.indexOf(LOOK_BEGIN), src.indexOf(LOOK_END) + LOOK_END.length);
  const known = new Set([...range(baseCss).matchAll(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN/g)].map(m => m[1]));
  const dropNew = src => src.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\/\n\n/g, (all, name) => known.has(name) ? all : '');
  assert.equal(dropNew(range(css)), range(baseCss));
  const cut = (src, a, b) => { const from = src.indexOf(a), to = src.indexOf(b, from); assert.ok(from > 0 && to > from, a); return src.slice(from, to); };
  for (const [a, b] of [['\n.egd-desk-window-board-menu {', '\n.egd-desk-window-name-edit'], ['\n.egd-chat-card-action {', '\n.egd-chat-card-body {'], ['\n.egd-proc-toolbar {', '/* EGD-FLAG-END EGDESK_DESIGN_QUIET_EMPTY */']]) {
    if (!baseCss.includes(b) || baseCss.indexOf(b, baseCss.indexOf(a)) < 0) continue;
    assert.equal(cut(css, a, b), cut(baseCss, a, b), a);
  }
  // JS, range comparison: the three functions the lane touched, with the lane's own marked lines taken out, are the base's.
  const strip = src => src.replace(/\n {6}if \(typeof syncHeadGlyph === 'function'\) syncHeadGlyph\(control, 'board', kind\);[^\n]*/, '')
    .replace(/\n {8}\/\/ V9-FOCUSHEAD:[^\n]*\n {8}if \(typeof syncHeadGlyph === 'function'\) syncHeadGlyph\(actions[^\n]*/, '')
    .replace(/\n {4}let lookBefore = null;\n[^\n]*lookBefore = [^\n]*/, '').replace(/\n {4}\/\/ V9-FOCUSHEAD:[^\n]*\n {4}try \{ if \(lookBefore[^\n]*/, '');
  const fn = (src, name) => { const from = src.indexOf(`\n  function ${name}(`); assert.ok(from > 0, name); return src.slice(from, src.indexOf('\n  }\n', from)); };
  for (const name of ['syncDeskWindowBoardMetadata', 'bridgeDesignVirtualField']) { assert.notEqual(fn(js, name), fn(baseJs, name), name); assert.equal(strip(fn(js, name)), fn(baseJs, name), name); }
  const sync = src => cut(src, 'const syncChatFrameTitle = (codex) => {', 'const open = codex.activeThreadId');
  assert.equal(strip(sync(js)), sync(baseJs));
  // Whole script: taking out the marked block and those lines gives back the base (no other line moved).
  const whole = strip(js.slice(0, js.indexOf(JS_BEGIN)) + js.slice(js.indexOf(JS_END) + JS_END.length));
  assert.equal(whole.length, baseJs.length); assert.ok(whole === baseJs, 'script outside the lane lines equals the base');
});

test('flag rules still hold when the look applies first: header-one (browser, terminal) and quiet-empty', () => {
  // header-one hides the words of a value-less Board control and dims the button at rest: the look's rule hides the same words and the
  // chevron, and shows the picture inside the same button, so the dim (opacity on the button) covers the picture too.
  assert.match(css, /:root\.egd-struct-header-one :is\(\.egd-browser-card, \.egd-terminal-card\) \.egd-desk-window-board-menu\[data-owned="none"\] > \.egd-desk-window-board-menu-text \{ display: none; \}/);
  assert.match(css, /:root\.egd-struct-header-one :is\(\.egd-browser-card, \.egd-terminal-card\) \.egd-desk-window-board-menu\[data-owned="none"\]:not\(:hover, :focus-visible, :active, \[aria-expanded="true"\]\) \{ opacity: \.45; \}/);
  // quiet-empty rests the whole button unseen (visibility), which the picture child inherits; the block sets no visibility or opacity.
  assert.match(css, /:root\.egd-design-quiet-empty \.egd-canvas-card:not\(:hover, \.egd-entity-active, \.egd-card-fullscreen, :focus-within\) \.egd-desk-window-board-menu\[data-owned="none"\]:not\(\[aria-expanded="true"\]\) \{ visibility: hidden; \}/);
  assert.match(css, /:root\.egd-design-quiet-empty \.egd-canvas-card:not\(:hover, \.egd-entity-active, \.egd-card-fullscreen, :focus-within\) \.egd-proc-toolbar\[data-egd-empty="true"\] \{ visibility: hidden; \}/);
  for (const r of rules) for (const prop of ['visibility', 'opacity']) assert.equal(prop in r.decls, false);
  // The rule reads its own attribute, not data-owned or data-egd-empty, so neither flag's marks are changed or needed.
  const mod = read('overlay/resources/EGDeskFocusHead.sys.mjs');
  assert.doesNotMatch(mod.replace(/\/\/.*$/gm, ''), /dataset|data-owned|data-egd-empty/);
  // The seventh pass still rests both controls on a resting card (the whole button, picture or words).
  assert.match(css, /:root\.egd-design-virtual \.egd-canvas-card:not\(:hover, \.egd-entity-active, \.egd-card-fullscreen, :focus-within\) \.egd-desk-window-board-menu\[data-owned="none"\]:not\(:hover, :focus-visible, :active, \[aria-expanded="true"\]\) \{\n  opacity: var\(--egdv-v7-set-rest\);/);
});
