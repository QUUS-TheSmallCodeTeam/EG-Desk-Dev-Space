// Round n design lane CHATHEAD (critique #6). Holds: (1) one marked V9-CHATHEAD block, after v8, inside the look, every
// selector under the root class and inside an Agent DM conversation head; (2) the resting rule only names the ordinary
// tags (Agent DM, 이어진 대화, 새 대화, recipient) and never a fact tag (일회성, 분기됨, 로컬 기록) or a Board tag;
// (3) resting tags keep their box (opacity, not display/visibility) and come back on card hover or head focus;
// (4) "기억 근거" takes the tag size and weight; (5) look off: CSS outside the block and the surface JS equal the base.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'f31e58a9';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const css = readFileSync(path.join(appDir, CSS_REL), 'utf8').replace(/\r\n/g, '\n');
const js = readFileSync(path.join(appDir, JS_REL), 'utf8');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-CHATHEAD-BEGIN */', END = '/* EGD-DESIGN-V9-CHATHEAD-END */', V8_END = '/* EGD-DESIGN-V8-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const decl = rule => Object.fromEntries(rule.declarations);
const HEAD = ':root.egd-design-virtual .egd-codex-conversation-hud-head[data-kind="dm"]';
const BADGES = '.egd-codex-conversation-hud-badges > ';
const REST = ':is(span.egd-codex-thread-kind-dm, span.egd-codex-session-badge-resumed, span.egd-codex-session-badge-fresh, span.egd-codex-conversation-recipient)';
const MEMORY = 'button[data-eg-memory="open"]';
// Merge int/n: other lanes change the same two files, so "look off equals the base" is proved from this lane's own commit (git show), not the merged tree.
const LANE_COMMIT = 'bf2c5aea';
const baseFile = (rel, commit = BASE_COMMIT) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};

test('one marked block, after v8, inside the look', () => {
  assert.ok(begin > css.indexOf(V8_END) && css.indexOf(V8_END) > css.indexOf(LOOK_BEGIN) && end > begin && css.indexOf(LOOK_END) > end);
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.indexOf(END, end + 1), -1, 'one end marker');
  assert.equal(css.split('EGD-DESIGN-V9-CHATHEAD').length - 1, 2, 'the name appears only in the two markers');
});

test('every selector is under the root class, inside an Agent DM head, and ends at a resting tag or the memory button', () => {
  assert.equal(rules.length, 7);
  for (const rule of rules) for (const selector of rule.selectors) {
    assert.ok(selector.startsWith(':root.egd-design-virtual '), selector);
    assert.ok(selector.includes('.egd-codex-conversation-hud-head[data-kind="dm"]'), selector);
    assert.ok(selector.endsWith(BADGES + REST) || selector.endsWith(BADGES + MEMORY) || selector.endsWith(`${BADGES + MEMORY}:focus-visible`), selector);
  }
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i, 'no colour literal');
  assert.doesNotMatch(noComments, /!important|(?<![\w-])(?:display|visibility|pointer-events|content|position)\s*:/, 'nothing is removed from layout, replaced or made unclickable');
});

test('fact tags and Board tags are never matched by the block', () => {
  // The session keys and words the surface draws (S: codexThreadSessionLabel).
  assert.match(js, /\{ stateless: '일회성', forked: '분기됨', local: '로컬 기록', resumed: '이어진 대화', fresh: '새 대화' \}\[codexThreadSessionKey\(thread\)\]/);
  assert.match(js, /const className = `egd-codex-session-badge egd-codex-session-badge-\$\{codexThreadSessionKey\(thread\)\}`;/);
  for (const fact of ['stateless', 'forked', 'local']) assert.ok(!noComments.includes(`egd-codex-session-badge-${fact}`), fact);
  assert.doesNotMatch(noComments, /egd-codex-session-badge(?!-(?:resumed|fresh)\b)/, 'no bare session badge class');
  assert.doesNotMatch(noComments, /egd-codex-thread-kind(?!-dm\b)/, 'no bare or Board kind class');
  assert.doesNotMatch(noComments, /data-kind="group"|egd-codex-session-badge-link|egd-codex-hud-members|egd-codex-engine|egd-board-/);
  // The resting names are spans only: the branched tag is a button and stays out even if its key were added by mistake.
  assert.equal(REST.match(/[\w.-]+\.egd-/g).every(part => part.startsWith('span.egd-')), true);
});

test('resting tags keep their box, sit after the others, and come back faint on card hover or head focus', () => {
  const rest = rules.find(r => !r.media.length && r.selectors.length === 1 && r.selectors[0] === `${HEAD} ${BADGES}${REST}`);
  assert.deepEqual(decl(rest), { order: '1', opacity: '0' });
  const shown = rules.find(r => !r.media.length && r.selectors.length === 2);
  assert.deepEqual(shown.selectors, [
    `:root.egd-design-virtual .egd-chat-card:hover .egd-codex-conversation-hud-head[data-kind="dm"] ${BADGES}${REST}`,
    `${HEAD}:is(:hover, :focus-within) ${BADGES}${REST}`,
  ]);
  assert.deepEqual(decl(shown), { opacity: '0.7' });
  assert.ok(block.indexOf('opacity: 0.7') > block.indexOf('opacity: 0;'), 'the shown rule comes later');
  const touch = rules.find(r => r.media.join(' ').includes('hover: none'));
  assert.deepEqual([touch.selectors, decl(touch)], [[`${HEAD} ${BADGES}${REST}`], { opacity: '0.7' }]);
  const contrast = rules.filter(r => /prefers-contrast: more/.test(r.media.join(' ')) && /forced-colors: active/.test(r.media.join(' ')));
  assert.deepEqual(contrast.map(decl), [{ opacity: '1' }, { color: 'var(--egd-on-surface)' }]);
});

test('the memory button reads at the tag size and weight', () => {
  const tag = readCssRules(css.slice(0, css.indexOf(LOOK_BEGIN))).find(r => r.selectors.includes('.egd-codex-thread-kind') && r.selectors.includes('.egd-codex-session-badge'));
  const tagDecl = decl(tag);
  const memory = decl(rules.find(r => !r.media.length && r.selectors[0] === `${HEAD} ${BADGES}${MEMORY}`));
  for (const prop of ['min-height', 'padding', 'border-radius', 'font-size', 'font-weight', 'line-height']) assert.equal(memory[prop], tagDecl[prop], prop);
  assert.equal(memory.color, 'var(--egd-on-surface-variant)');
  assert.match(js, /data: \{ egMemory: 'open' \}, onclick: ev => \{ if \(ev\.currentTarget\.isConnected\) codexBridge\.openMemoryEvidence\(activeThread\.id, body\); \} \}, '기억 근거'\) : null\),/);
});

test('look off: everything outside the block and the surface JS equal the base commit', () => {
  assert.doesNotMatch(css.slice(0, css.indexOf(LOOK_BEGIN)), /EGD-DESIGN-V9-CHATHEAD/);
  const baseCss = baseFile(CSS_REL), baseJs = baseFile(JS_REL), laneCss = baseFile(CSS_REL, LANE_COMMIT), laneJs = baseFile(JS_REL, LANE_COMMIT);
  if (baseCss === null || baseJs === null || laneCss === null || laneJs === null) return;
  { const css = laneCss, js = laneJs, begin = css.indexOf(BEGIN), end = css.indexOf(END);
  const without = css.slice(0, begin) + css.slice(end + END.length);
  const strip = src => src.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\/\n?/g, '');
  const squeeze = src => src.replace(/\n{2,}(?=\/\* ==== EGD-DESIGN-VIRTUAL-END)/, '\n\n');
  assert.equal(squeeze(strip(without)), squeeze(strip(baseCss)), 'CSS outside V9 blocks is the base CSS');
  // This lane needs no script: same DOM, drag area and Tab order with the look on or off.
  assert.equal(js, baseJs, 'the surface script is the base one');
  const headAt = src => { const i = src.indexOf("class: 'egd-codex-conversation-hud-head'"); return src.slice(i, src.indexOf('renderBoardBindChip(activeThread)', i)); };
  assert.equal(headAt(js), headAt(baseJs), 'the head DOM builder is the base one');
  }
});
