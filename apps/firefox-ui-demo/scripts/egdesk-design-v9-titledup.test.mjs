// Round n design ninth pass (lane TITLEDUP; critique n #3, philosophy P5, P7). Holds: (1) the V9-TITLEDUP CSS block is one marked
// block, the last one before the end of the look, its one selector under the root class and under the attribute the surface
// writes only while the look is on; (2) per state: same name on an Agent DM conversation -> marked; another name, the room list,
// a Board Thread (no such head) -> as before; (3) the name's text, title and the bar's drag selectors are never written;
// (4) look off: no write at all, and outside the marked ranges the lane's commit equals the base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { chatFrameTitle } from '../overlay/resources/EGDeskChatFrame.sys.mjs';
import * as T from '../overlay/resources/EGDeskTitleDup.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '4a5fb5dd', LANE_COMMIT = '6f0c6cd1';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-TITLEDUP-BEGIN */', END = '/* EGD-DESIGN-V9-TITLEDUP-END */';
const PREV_END = '/* EGD-DESIGN-V9-FOCUSHEAD-END */';
const JS_BEGIN = '  // EGD-DESIGN-V9-TITLEDUP-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-TITLEDUP-JS-END\n';
const CALL = "\n      // V9-TITLEDUP: with the look on, a bar that says what the conversation head under it says is marked. Look off: a read, no write.\n      if (typeof syncTitleDup === 'function') syncTitleDup(header, body, name);";
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2].trim() }));
const SELECTOR = ':root.egd-design-virtual .egd-chat-card:not(.egd-card-collapsed) .egd-chat-card-header[data-egd-title-dup] > .egd-chat-card-title-group > :is(.egd-window-kind-icon, .egd-chat-card-title)';
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const V9 = /\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g;

// A window bar as the rule sees it: attributes and a log of every write.
function bar(attrs = {}) {
  const b = { attrs: new Map(Object.entries(attrs)), writes: [] };
  b.getAttribute = k => b.attrs.has(k) ? b.attrs.get(k) : null;
  b.setAttribute = (k, v) => { b.writes.push(`set ${k}`); b.attrs.set(k, String(v)); };
  b.removeAttribute = k => { b.writes.push(`remove ${k}`); b.attrs.delete(k); };
  return b;
}
const dm = (over = {}) => ({ designOn: true, conversation: true, frameTitle: 'Codex 143', headTitle: 'Codex 143', headKind: 'dm', ...over });

test('v9 titledup is one marked block, after FOCUSHEAD and right before the end of the look', () => {
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-TITLEDUP').length - 1, 2, 'the name appears only in the two markers');
  assert.ok(begin > css.indexOf(PREV_END));
  assert.equal(css.slice(css.indexOf(PREV_END) + PREV_END.length, begin).replace(V9, '').trim(), '', 'only v9 blocks between FOCUSHEAD and this one');
  assert.equal(css.slice(end + END.length, css.indexOf(LOOK_END)).replace(V9, '').trim(), '', 'nothing but later v9 blocks follows it inside the look');
  assert.equal(css.indexOf(LOOK_END), css.lastIndexOf(LOOK_END));
});

test('one rule: under the root class, the Chat card, the attribute; it only stops painting the name and the kind picture', () => {
  assert.equal(rules.length, 1); assert.ok(readCssRules(block).length >= 1);
  assert.equal(rules[0].selector, SELECTOR); assert.equal(rules[0].body, 'opacity: 0;');
  assert.ok(SELECTOR.startsWith(':root.egd-design-virtual ') && !SELECTOR.slice(5).includes(':root'));
  // The box stays (no display, no size), the bar still takes the press there (no pointer-events), nothing moves or animates.
  assert.doesNotMatch(bare, /display|visibility|pointer-events|width|height|flex|margin|padding|position|transition|animation|@media|!important|--egdv-|egd-design-(?!virtual)|:hover|egd-window-grip|egd-card-dots|egd-desk-window-board|egd-chat-card-action/);
  // The attribute is on the bar itself, never on the card, the name or the conversation head.
  assert.equal(css.split('data-egd-title-dup').length - 1, 2, 'one selector and one mention in the comment');
  // A folded window shows no conversation head: the name is painted there.
  assert.match(SELECTOR, /\.egd-chat-card:not\(\.egd-card-collapsed\) /);
  assert.match(css, /\.egd-canvas-card\.egd-card-collapsed:not\(\.egd-card-fullscreen\) > \.egd-chat-card-body \{/);
});

test('states: the same name on an Agent DM conversation is marked; another name, the room list, a Board Thread are not', () => {
  assert.equal(T.titleDupWanted(dm()), true);
  assert.equal(T.titleDupWanted(dm({ headTitle: '  Codex 143 ' })), true, 'the bar trims the room name, the head shows it as stored');
  assert.equal(T.titleDupWanted(dm({ headTitle: 'Codex 144' })), false, 'another name');
  assert.equal(T.titleDupWanted(dm({ headTitle: 'codex 143' })), false, 'no folding of case');
  assert.equal(T.titleDupWanted(dm({ conversation: false, frameTitle: '대화' })), false, 'room list');
  assert.equal(T.titleDupWanted(dm({ conversation: false, frameTitle: '대화', headTitle: '대화' })), false, 'a room named like the window, seen from the list');
  assert.equal(T.titleDupWanted(dm({ headTitle: null, headKind: null })), false, 'Board Thread on the canvas: no such head is drawn');
  assert.equal(T.titleDupWanted(dm({ headKind: 'group' })), false, 'a group head');
  assert.equal(T.titleDupWanted(dm({ frameTitle: '', headTitle: '' })), false);
  assert.equal(T.titleDupWanted(dm({ frameTitle: 12, headTitle: 12 })), false);
  for (const designOn of [false, undefined, null, 'true', 1]) assert.equal(T.titleDupWanted(dm({ designOn })), false, 'look off');
  assert.equal(T.titleDupWanted(), false);
  // With what the bar really says (EGDeskChatFrame): conversation -> the room's name, list -> '대화'.
  const open = chatFrameTitle({ thread: { title: ' Codex 143 ' }, view: 'conversation' }), list = chatFrameTitle({ thread: { title: 'Codex 143' }, view: 'list' });
  assert.equal(T.titleDupWanted({ designOn: true, conversation: open.conversation, frameTitle: open.text, headTitle: ' Codex 143 ', headKind: 'dm' }), true);
  assert.equal(T.titleDupWanted({ designOn: true, conversation: list.conversation, frameTitle: list.text, headTitle: 'Codex 143', headKind: 'dm' }), false);
});

test('the rule writes one attribute on the bar, only on a change, and takes it away again', () => {
  const b = bar({ class: 'egd-chat-card-header' });
  assert.equal(T.applyTitleDup(b, true), true); assert.deepEqual(b.writes, [`set ${T.TITLE_DUP_ATTR}`]);
  assert.equal(T.applyTitleDup(b, true), true); assert.equal(b.writes.length, 1, 'no second write');
  assert.equal(T.applyTitleDup(b, false), false); assert.deepEqual(b.writes, [`set ${T.TITLE_DUP_ATTR}`, `remove ${T.TITLE_DUP_ATTR}`]);
  assert.equal(T.applyTitleDup(b, false), false); assert.equal(b.writes.length, 2);
  assert.deepEqual([...b.attrs], [['class', 'egd-chat-card-header']], 'class (the drag selector) as it was');
  assert.equal(T.TITLE_DUP_ATTR, 'data-egd-title-dup');
  const mod = read('overlay/resources/EGDeskTitleDup.sys.mjs').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(mod, /[가-힣]|setTimeout|document\.|window\.|querySelector|textContent|title\s*=|aria-|classList|className|dataset/, 'no words, no timers, no lookups, no other write');
});

test('look off: a bar that never had the attribute is only read; a failing bar never throws', () => {
  for (const want of [false, undefined, null, 'true', 1, T.titleDupWanted(dm({ designOn: false }))]) { const b = bar(); assert.equal(T.applyTitleDup(b, want), false); assert.deepEqual(b.writes, []); }
  assert.equal(T.applyTitleDup(null, true), false); assert.equal(T.applyTitleDup({}, true), false);
  const bad = bar(); bad.setAttribute = () => { throw new Error('x'); }; assert.equal(T.applyTitleDup(bad, true), false);
  // The look goes off after the bar was marked: the next sync takes the attribute away.
  const c = bar(); T.applyTitleDup(c, true); assert.equal(T.applyTitleDup(c, T.titleDupWanted(dm({ designOn: false }))), false); assert.equal(c.attrs.size, 0);
});

test('surface wiring: isOn() decides, the head is read only with the look on, the name and its title are still written', () => {
  const from = js.indexOf(JS_BEGIN), to = js.indexOf(JS_END);
  assert.ok(from > 0 && to > from); const part = js.slice(from, to);
  // Round n (Main merge): other V9 lanes were merged between FOCUSHEAD and this script block; only marked V9 script blocks may sit there.
  const prevJsEnd = js.indexOf('  // EGD-DESIGN-V9-FOCUSHEAD-JS-END\n') + '  // EGD-DESIGN-V9-FOCUSHEAD-JS-END\n'.length;
  assert.ok(prevJsEnd < from && js.slice(prevJsEnd, from).replace(/  \/\/ EGD-DESIGN-V9-([A-Z0-9-]+)-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-\1-JS-END\n/g, '') === '', 'after the FOCUSHEAD script block, with only marked v9 script blocks between');
  assert.match(part, /const designOn = typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true;/);
  assert.match(part, /const head = designOn && name\?\.conversation === true \? body\?\.querySelector\?\.\('\.egd-codex-conversation-hud-head'\) : null;/);
  assert.match(part, /TitleDup\.applyTitleDup\(bar, TitleDup\.titleDupWanted\(\{/);
  assert.match(part, /headTitle: head\?\.querySelector\?\.\('\.egd-codex-conversation-hud-title'\)\?\.textContent \?\? null, headKind: head\?\.dataset\?\.kind \?\? null,/);
  assert.doesNotMatch(part, /setAttribute|removeAttribute|classList|\.title =|textContent =|hidden|style/);
  assert.ok(js.indexOf('let designVirtualWatch = null;') < from, 'the watch is declared before the rule reads it');
  assert.equal(js.split('syncTitleDup(').length - 1, 2, 'one definition and one call');
  assert.ok(js.includes(`      if (titleLabel.textContent !== name.text) titleLabel.textContent = name.text;\n      if (titleLabel.title !== name.text) titleLabel.title = name.text;${CALL}\n    };`), 'text and title first, then the mark');
  // The head the rule reads: drawn for an Agent DM on the canvas (a Board Thread takes the other branch), with the kind and the name.
  assert.match(js, /if \(mode === 'hud' \|\| activeThread\.type === 'dm'\) \{/);
  assert.match(js, /el\('div', \{ class: 'egd-codex-conversation-hud-head', data: \{ kind: activeThread\.type \} \},/);
  assert.match(js, /el\('h2', \{ class: 'egd-codex-conversation-hud-title', title: activeIdentity\.title \}, activeIdentity\.title\),/);
  // The name is drawn after the Chat view, so the head it reads is the one just drawn.
  assert.ok(js.indexOf('unsubscribeFrameTitle = codexBridge.subscribe(syncChatFrameTitle);') > js.indexOf("mountCodexHUD(body, codexBridge, {\n        mode: 'canvas',") && js.includes("mountCodexHUD(body, codexBridge, {\n        mode: 'canvas',"));
});

test('drag and double press: the bar selectors and the bar markup are the base commit\'s', t => {
  const baseJs = gitFile(BASE_COMMIT, JS_REL), baseCss = gitFile(BASE_COMMIT, CSS_REL);
  const laneJs = gitFile(LANE_COMMIT, JS_REL);
  if (!baseJs || !baseCss || !laneJs) return t.skip('base or lane commit not in this checkout');
  const lines = [
    "    const HEADER_SELECTOR = '.egd-card-header, .egd-chat-card-header';",
    "      if (target.closest('.egd-card-header, .egd-card-resize-hit, button, input, textarea, select, a')) return;",
    "      if (target.closest('.egd-card-header, .egd-card-resize-hit')) return false;",
    "    const header = card?.querySelector?.(':scope > .egd-card-header, :scope > .egd-chat-card-header');",
    "    const titleLabel = el('div', { class: 'egd-chat-card-title' }, ChatFrame.CHAT_FRAME_HOME_TITLE);",
    "      el('div', { class: 'egd-chat-card-title-group' },\n        el('span', { class: 'egd-window-grip', 'aria-hidden': 'true' }, deskIcon('grip')),\n        deskIcon('chat', 'egd-ui-icon egd-window-kind-icon'),\n        titleLabel,\n      ),",
  ];
  for (const line of lines) { assert.equal(js.split(line).length - 1, 1, line); assert.equal(baseJs.split(line).length - 1, 1, line); }
  assert.equal(laneJs.split('HEADER_SELECTOR').length, baseJs.split('HEADER_SELECTOR').length);
  assert.equal(laneJs.split('egd-chat-card-header').length, baseJs.split('egd-chat-card-header').length, 'no new reader or writer of the bar class in the TITLEDUP lane commit');
  assert.equal(laneJs.split("'dblclick'").length, baseJs.split("'dblclick'").length);
  // The rules that lay the bar out (the name group takes the room, so the unpainted name is still bar).
  const cut = (src, a, b) => { const from = src.indexOf(a), to = src.indexOf(b, from); assert.ok(from > 0 && to > from, a); return src.slice(from, to); };
  assert.equal(cut(css, '\n.egd-chat-card-title-group {', '\n.egd-chat-card .egd-desk-window-control:focus-visible'), cut(baseCss, '\n.egd-chat-card-title-group {', '\n.egd-chat-card .egd-desk-window-control:focus-visible'));
  assert.match(cut(css, '\n.egd-chat-card-title-group {', '\n.egd-chat-card-title {'), /flex: 1 1 auto;/);
});

test('with the look off nothing applies: outside the marked ranges the lane commit equals the base commit', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL);
  const laneCss = gitFile(LANE_COMMIT, CSS_REL), laneJs = gitFile(LANE_COMMIT, JS_REL);
  if (!baseCss || !baseJs || !laneCss || !laneJs) return t.skip('base or lane commit not in this checkout');
  assert.equal(baseCss.includes('TITLEDUP'), false); assert.equal(baseJs.includes('TITLEDUP'), false);
  assert.equal(baseCss.includes('data-egd-title-dup'), false); assert.equal(baseJs.includes('syncTitleDup'), false);
  // CSS: taking the marked block out gives the base back, and the block sits inside the look range.
  const cssFrom = laneCss.indexOf(BEGIN), cssTo = laneCss.indexOf(END) + END.length + 2;
  assert.ok(cssFrom > laneCss.indexOf(LOOK_BEGIN) && cssTo <= laneCss.indexOf(LOOK_END));
  assert.ok(laneCss.slice(0, cssFrom) + laneCss.slice(cssTo) === baseCss, 'stylesheet outside the marked block equals the base');
  // JS: taking the marked block and the one call (with its note) out gives the base back.
  const jsFrom = laneJs.indexOf(JS_BEGIN), jsTo = laneJs.indexOf(JS_END) + JS_END.length;
  assert.ok(jsFrom > 0 && jsTo > jsFrom); assert.equal(laneJs.split(CALL).length - 1, 1);
  const whole = (laneJs.slice(0, jsFrom) + laneJs.slice(jsTo)).replace(CALL, '');
  assert.equal(whole.length, baseJs.length); assert.ok(whole === baseJs, 'script outside the lane lines equals the base');
  // What is left in: an import that fails soft, a function that returns before any write with the look off, and a guarded call.
  const part = laneJs.slice(jsFrom, jsTo);
  assert.match(part, /try \{ TitleDup = ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskTitleDup\.sys\.mjs'\); \} catch \(error\) \{ console\.warn\(TAG, 'design\.titleDup', error\); \}/);
  assert.equal(gitFile(BASE_COMMIT, 'overlay/resources/EGDeskTitleDup.sys.mjs'), null, 'the module is new');
});
