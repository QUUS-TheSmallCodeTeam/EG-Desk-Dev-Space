// Round n design ninth pass (lane SHOWNOTTELL; user 12-01 23:05, philosophy P5, P7). Holds: (1) the V9-SHOWNOTTELL CSS block is one
// marked block right before the end of the look, every selector under the root class; (2) per target: the explaining line is taken
// to no size (never display/visibility, so the sentence stays the accessible name) and facts are not reached; (3) the Agent DM
// first-message state is marked only when no fact is drawn; (4) look off: no write, and outside the marked ranges the lane's
// commit equals the base commit. No window, no bridge, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as S from '../overlay/resources/EGDeskShowNotTell.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '2c078b4f', LANE_COMMIT = 'c14a118b';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-SHOWNOTTELL-BEGIN */', END = '/* EGD-DESIGN-V9-SHOWNOTTELL-END */';
const PREV_END = '/* EGD-DESIGN-V9-TITLEDUP-END */';
const JS_BEGIN = '  // EGD-DESIGN-V9-SHOWNOTTELL-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-SHOWNOTTELL-JS-END\n';
const CALL = "\n          // V9-SHOWNOTTELL: with the look on, the state that only explains is marked. Look off: a read, no write.\n          if (typeof syncShowNotTell === 'function') syncShowNotTell(messages.lastElementChild, { authCard, needsLogin, engineReady: activeEngine.ready, bindingBlocked, projectBlock });";
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2].trim().replace(/\s+/g, ' ') }));
const ROOT = ':root.egd-design-virtual ';
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const V9 = /\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g;
const node = (attrs = {}) => {
  const n = { attrs: new Map(Object.entries(attrs)), writes: [] };
  n.getAttribute = k => n.attrs.has(k) ? n.attrs.get(k) : null;
  n.setAttribute = (k, v) => { n.writes.push(`set ${k}`); n.attrs.set(k, String(v)); };
  n.removeAttribute = k => { n.writes.push(`remove ${k}`); n.attrs.delete(k); };
  return n;
};
const plain = (over = {}) => ({ designOn: true, authCard: null, needsLogin: false, engineReady: true, bindingBlocked: false, projectBlock: null, ...over });
const QUIET = 'font-size: 0; line-height: 0;';

test('v9 shownottell is one marked block, after TITLEDUP and right before the end of the look', () => {
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end > begin);
  assert.equal(css.split(/EGD-DESIGN-V9-SHOWNOTTELL(?![0-9])/).length - 1, 2, 'the name appears only in the two markers');
  assert.ok(begin > css.indexOf(PREV_END));
  assert.equal(css.slice(css.indexOf(PREV_END) + PREV_END.length, begin).replace(V9, '').trim(), '', 'only v9 blocks between TITLEDUP and this one');
  assert.equal(css.slice(end + END.length, css.indexOf(LOOK_END)).replace(V9, '').trim(), '', 'nothing but later v9 blocks follows it inside the look');
  assert.equal(css.indexOf(LOOK_END), css.lastIndexOf(LOOK_END));
});

test('every rule sits under the root class; lines go to no size, never out of the document', () => {
  assert.equal(rules.length, 9); assert.ok(readCssRules(block).length >= 9);
  for (const rule of rules) assert.ok(rule.selector.startsWith(ROOT) && !rule.selector.slice(5).includes(':root'), rule.selector);
  // display:none / visibility / hidden would take the sentence out of the accessible tree: never used. Nothing moves or animates.
  assert.doesNotMatch(bare.replace(/display: block;/g, ''), /display|visibility|pointer-events|position|transition|animation|@media|!important|opacity|clip|aria-|\[hidden\]/);
  assert.equal(bare.split('display: block;').length - 1, 2, 'only the two drawn shapes take a box');
  assert.doesNotMatch(bare, /[가-힣]/, 'no words');
  for (const m of bare.matchAll(/content: ([^;]+);/g)) assert.equal(m[1], '""', 'a shape, not a word');
  for (const m of bare.matchAll(/var\((--[a-z-]+)\)/g)) assert.equal(m[1], '--egdv-edge');
});

test('per target: the selector the module names is the one the block quiets', () => {
  const by = sel => rules.find(r => r.selector === ROOT + sel);
  assert.equal(by('.egd-codex-empty-state-dm[data-egd-show] > :is(.egd-codex-empty-title, .egd-codex-empty-sub)').body, `margin: 0; ${QUIET}`);
  assert.equal(by('.egd-codex-empty-state:not(.egd-codex-empty-state-dm) > .egd-codex-empty-sub').body, `margin: 0; ${QUIET}`);
  assert.equal(by('.egd-memo-thread > .egd-memo-thread-empty').body, QUIET);
  assert.equal(by('.egd-context-suggest-actions > .egd-context-suggest-hint').body, QUIET);
  assert.equal(by('.egd-file-card .egdesk-file-empty > .egdesk-file-empty-hint').body, QUIET);
  assert.equal(by('.egd-agenda-switch-trash-list > .egd-agenda-switch-empty').body, `padding-block: 12px; ${QUIET}`);
  assert.equal(by('.egd-browser-agent-row-empty').body, QUIET);
  assert.match(by('.egd-codex-empty-state-dm[data-egd-show]::before').body, /^content: ""; display: block; width: 44px; height: 28px; border: 1\.5px dashed var\(--egdv-edge\);/);
  assert.match(by(':is(.egd-agenda-switch-trash-list > .egd-agenda-switch-empty, .egd-browser-agent-row-empty)::before').body, /^content: ""; display: block; width: 36px; border-top: 1\.5px dashed var\(--egdv-edge\);$/);
  assert.equal(S.SHOW_TARGETS.length, 7);
  for (const target of S.SHOW_TARGETS) {
    assert.ok(rules.some(r => r.selector.includes(target.selector)), target.id);
    assert.equal(target.selector.includes('[data-egd-show]'), target.mark, target.id);
    if (target.shape) assert.ok(rules.some(r => r.selector.endsWith('::before') && r.selector.includes(target.selector)), `${target.id} shape`);
  }
  assert.equal(css.split('data-egd-show').length - 1, 3, 'two selectors and one mention in the comment');
});

test('the sentences stay in the document, each once, at the element the block reaches (accessible name kept)', () => {
  const lines = [
    "          messages.appendChild(el('div', { class: 'egd-codex-empty-state egd-codex-empty-state-dm', data: { testid: 'chat-dm-empty' } },\n            el('h3', { class: 'egd-codex-empty-title' }, title),\n            detail ? el('p', { class: 'egd-codex-empty-sub' }, detail) : null,",
    "              : projectBlock ? '실행 프로젝트 확인 필요' : '첫 메시지를 보내세요';",
    "            : projectBlock || '아래에 질문이나 맡길 일을 입력하세요.';",
    "              ? '질문을 입력하고 아래에서 답변 대상을 확인하세요.' : '그냥 쓰면 기본 답변 대상으로 요청합니다. 다른 Agent는 @ 목록에서 고르세요.'));",
    "        : [el('p', { class: 'egd-memo-thread-empty' }, '아직 답글이 없습니다.')]));",
    "        el('span', { class: 'egd-context-suggest-hint' }, ChatState.CONTEXT_SUGGEST_UI_COPY.hint),",
    "        ...(trashRows.length ? trashRows : [el('div', { class: 'egd-agenda-switch-empty' }, '휴지통이 비어 있습니다.')])) : null,",
    "        : [el('li', { class: 'egd-browser-agent-row-empty' }, '아직 기록된 Agent 활동이 없습니다')]));",
  ];
  for (const line of lines) assert.equal(js.split(line).length - 1, 1, line);
  assert.equal(read('overlay/resources/EGDeskFileView.sys.mjs').split("emptyState.append(el('p', 'egdesk-file-empty-hint', '폴더를 연결하면 이 창에서 파일을 찾아 열고 고칠 수 있습니다.'))").length - 1, 1);
  // The surface never hides these nodes or writes an aria attribute on them for this lane.
  const part = js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END));
  assert.doesNotMatch(part, /hidden|aria-|textContent|classList|\.style|remove\(|replaceChildren/);
});

test('facts are not reached: other users of the shared classes keep their size', () => {
  // The memo 'no window to join' line sits in another list, not under .egd-memo-thread.
  assert.match(js, /list\.replaceChildren\(\.\.\.\(buttons\.length \? buttons : \[el\('p', \{ class: 'egd-memo-thread-empty' \}, '이을 수 있는 창이 없습니다\.'\)\]\)\);/);
  // The Board switch 'no result' states carry data-kind and sit outside the trash list.
  assert.match(js, /return el\('div', \{ class: 'egd-agenda-switch-empty', data: \{ kind: empty\.kind \} \},/);
  assert.doesNotMatch(bare, /egd-agenda-switch-empty-text|egd-agenda-switch-empty-actions|data-kind/);
  // Fact carriers the block never names.
  assert.doesNotMatch(bare, /egd-codex-empty-actions|egd-codex-empty-eyebrow|egd-codex-auth|egd-codex-engine-badge|egd-settings-empty|egd-codex-thread-empty|egd-memo-status|egd-memo-ask|egdesk-file-connect|role=|egd-task-answer-note|egd-codex-engine-hint|egd-codex-thread-menu-note|egd-browser-cookie-note|terminal|ontology/);
  // The DM title and line are reached only through the mark; the Board Thread title (it can be the engine's reason) is never reached.
  for (const rule of rules) {
    if (rule.selector.includes('egd-codex-empty-title')) assert.ok(rule.selector.includes('.egd-codex-empty-state-dm[data-egd-show]'), rule.selector);
    if (rule.selector.includes('egd-codex-empty-state-dm') && !rule.selector.includes(':not(.egd-codex-empty-state-dm)')) assert.ok(rule.selector.includes('[data-egd-show]'), rule.selector);
  }
  // The Board Thread line under the title is drawn only when a conversation can start (never a fact).
  assert.match(js, /if \(canStart\) \{\n            emptyChildren\.push\(el\('div', \{ class: 'egd-codex-empty-sub' \}/);
  assert.equal(js.split("class: 'egd-codex-empty-sub'").length - 1, 2);
});

test('Agent DM first-message state: marked only when no fact is drawn there', () => {
  assert.equal(S.dmEmptyExplains(plain()), true);
  assert.equal(S.dmEmptyExplains(plain({ authCard: {} })), false, '로그인 필요');
  assert.equal(S.dmEmptyExplains(plain({ needsLogin: true })), false, '로그인 후 대화를 시작하세요');
  assert.equal(S.dmEmptyExplains(plain({ engineReady: false })), false, 'the engine reason');
  assert.equal(S.dmEmptyExplains(plain({ engineReady: null })), false);
  assert.equal(S.dmEmptyExplains(plain({ bindingBlocked: true })), false, '이 대화의 연결을 확인해 주세요');
  assert.equal(S.dmEmptyExplains(plain({ bindingBlocked: 'conv-1' })), false);
  assert.equal(S.dmEmptyExplains(plain({ projectBlock: '프로젝트' })), false, '실행 프로젝트 확인 필요');
  assert.equal(S.dmEmptyExplains(plain({ needsLogin: undefined })), false, 'unknown login state is not "explains"');
  for (const designOn of [false, undefined, null, 'true', 1]) assert.equal(S.dmEmptyExplains(plain({ designOn })), false, 'look off');
  assert.equal(S.dmEmptyExplains(), false);
});

test('the mark: one attribute, only on a change; look off writes nothing; a failing node never throws', () => {
  const n = node({ class: 'egd-codex-empty-state egd-codex-empty-state-dm' });
  assert.equal(S.applyShow(n, true), true); assert.deepEqual(n.writes, [`set ${S.SHOW_ATTR}`]);
  assert.equal(S.applyShow(n, true), true); assert.equal(n.writes.length, 1);
  assert.equal(S.applyShow(n, false), false); assert.deepEqual(n.writes, [`set ${S.SHOW_ATTR}`, `remove ${S.SHOW_ATTR}`]);
  assert.equal(n.attrs.size, 1); assert.equal(S.SHOW_ATTR, 'data-egd-show');
  for (const want of [false, undefined, null, 'true', 1, S.dmEmptyExplains(plain({ designOn: false }))]) { const m = node(); assert.equal(S.applyShow(m, want), false); assert.deepEqual(m.writes, []); }
  assert.equal(S.applyShow(null, true), false); assert.equal(S.applyShow({}, true), false);
  const bad = node(); bad.setAttribute = () => { throw new Error('x'); }; assert.equal(S.applyShow(bad, true), false);
  const mod = read('overlay/resources/EGDeskShowNotTell.sys.mjs').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(mod, /[가-힣]|setTimeout|document\.|window\.|querySelector|textContent|title\s*=|aria-|classList|className|dataset|hidden/, 'no words, no timers, no lookups, no other write');
});

test('surface wiring: isOn() decides; the call follows the drawn state and reads values declared above it', () => {
  const from = js.indexOf(JS_BEGIN), to = js.indexOf(JS_END);
  assert.ok(from > 0 && to > from); const part = js.slice(from, to);
  const prevJsEnd = js.indexOf('  // EGD-DESIGN-V9-TITLEDUP-JS-END\n') + '  // EGD-DESIGN-V9-TITLEDUP-JS-END\n'.length;
  assert.ok(prevJsEnd <= from && js.slice(prevJsEnd, from).replace(/  \/\/ EGD-DESIGN-V9-([A-Z0-9-]+)-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-\1-JS-END\n/g, '') === '');
  assert.match(part, /const designOn = typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true;/);
  assert.match(part, /return ShowNotTell\.applyShow\(node, ShowNotTell\.dmEmptyExplains\(\{ \.\.\.facts, designOn \}\)\);/);
  assert.ok(js.indexOf('let designVirtualWatch = null;') < from);
  assert.equal(js.split('syncShowNotTell(').length - 1, 2, 'one definition and one guarded call');
  assert.equal(js.split(CALL).length - 1, 1);
  const call = js.indexOf(CALL);
  // No TDZ: each value the call reads is declared before it in the render.
  for (const decl of ['const authCard = authCardNeeded', 'const needsLogin = activeEngine.engineId', 'const bindingBlocked = ChatState.nativeBindingHeld(activeThread)', 'const projectBlock = chatRequestProjectSelection(activeThread).invalid', 'const activeEngine = ChatState.chatThreadReadiness(activeThread, codex);']) {
    const at = js.lastIndexOf(decl, call); assert.ok(at > 0 && at < call, decl);
  }
  assert.ok(js.includes(`'계정 설정')) : null));${CALL}\n        } else if (!hasConversation) {`), 'right after the state is appended, inside the Agent DM branch');
});

test('with the look off nothing applies: outside the marked ranges the lane commit equals the base commit', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL);
  const laneCss = gitFile(LANE_COMMIT, CSS_REL), laneJs = gitFile(LANE_COMMIT, JS_REL);
  if (!baseCss || !baseJs || !laneCss || !laneJs) return t.skip('base or lane commit not in this checkout');
  assert.equal(baseCss.includes('SHOWNOTTELL'), false); assert.equal(baseJs.includes('SHOWNOTTELL'), false);
  assert.equal(baseCss.includes('data-egd-show'), false); assert.equal(baseJs.includes('syncShowNotTell'), false);
  const cssFrom = laneCss.indexOf(BEGIN), cssTo = laneCss.indexOf(END) + END.length + 2;
  assert.ok(cssFrom > laneCss.indexOf(LOOK_BEGIN) && cssTo <= laneCss.indexOf(LOOK_END));
  assert.ok(laneCss.slice(0, cssFrom) + laneCss.slice(cssTo) === baseCss, 'stylesheet outside the marked block equals the base');
  const jsFrom = laneJs.indexOf(JS_BEGIN), jsTo = laneJs.indexOf(JS_END) + JS_END.length;
  assert.ok(jsFrom > 0 && jsTo > jsFrom); assert.equal(laneJs.split(CALL).length - 1, 1);
  const whole = (laneJs.slice(0, jsFrom) + laneJs.slice(jsTo)).replace(CALL, '');
  assert.equal(whole.length, baseJs.length); assert.ok(whole === baseJs, 'script outside the lane lines equals the base');
  const part = laneJs.slice(jsFrom, jsTo);
  assert.match(part, /try \{ ShowNotTell = ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskShowNotTell\.sys\.mjs'\); \} catch \(error\) \{ console\.warn\(TAG, 'design\.showNotTell', error\); \}/);
  assert.equal(gitFile(BASE_COMMIT, 'overlay/resources/EGDeskShowNotTell.sys.mjs'), null, 'the module is new');
  // Only these three files differ between the base and the lane commit.
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, LANE_COMMIT], { cwd: appDir, encoding: 'utf8' }).trim().split('\n').map(f => path.basename(f)).sort();
  assert.deepEqual(changed, ['EGDeskShowNotTell.sys.mjs', 'eg-desk-surface.uc.css', 'eg-desk-surface.uc.js']);
});
