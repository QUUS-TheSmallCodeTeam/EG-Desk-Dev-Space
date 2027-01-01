// Round p batch 4 (lane SHOWNOTTELL2; user 12-02, philosophy P5, P7, P17). Three explaining sentences become shapes under the look:
// A ontology how-to hint fades for good after the first gesture, B terminal-ended notice, C partial local-history line.
// Holds: one marked CSS block inside the look before REVEAL, look-only selectors, words stay in the DOM, no new copy,
// reduced motion, off identity against the base commit (static, via git show). No window, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = '7d3f51f0';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js', ONTO_REL = 'overlay/resources/surface/EGDeskSurfaceOntology.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL), onto = read(ONTO_REL);
const gitFile = (rel) => {
  try { return execGitSyncCached(['show', `${BASE}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const BEGIN = '/* EGD-DESIGN-V9-SHOWNOTTELL2-BEGIN */', END = '/* EGD-DESIGN-V9-SHOWNOTTELL2-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const section = (src) => { const a = src.indexOf('EGD-DESIGN-V9-SHOWNOTTELL2-JS-BEGIN'), b = src.indexOf('EGD-DESIGN-V9-SHOWNOTTELL2-JS-END'); return src.slice(src.lastIndexOf('\n', a) + 1, src.indexOf('\n', b) + 1); };

test('one marked block, inside the look, before REVEAL; every selector under the root class', () => {
  assert.ok(begin > css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====') && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-SHOWNOTTELL2').length - 1, 2);
  assert.ok(end < css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */'));
  // Only other V9 blocks may sit between this block and REVEAL (lanes insert their blocks before REVEAL too).
  assert.equal(css.slice(end + END.length, css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */')).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '');
  const selectors = [...bare.matchAll(/(?:^|[{}])\s*([^{}@]+)\{/g)].map(m => m[1].trim()).filter(Boolean);
  assert.ok(selectors.length >= 6);
  for (const s of selectors) assert.ok(s.startsWith(':root.egd-design-virtual'), s);
  assert.doesNotMatch(bare, /[가-힣]|content: "[^"]/, 'no words, no new copy');
  assert.doesNotMatch(bare, /display: none|visibility|!important/, 'sentences stay in the accessible tree');
  assert.match(bare, /var\(--egd-on-surface-variant\)/);
  assert.doesNotMatch(bare.replace(/var\(--[a-z0-9-]+\)/g, ''), /#[0-9a-f]{3,8}\b|rgba?\(/i, 'tokens only');
});

test('A: hint is hidden by the attribute only; fade is reduced-motion aware; the hint is not a control', () => {
  assert.match(bare, /\.egd-ontology-stage\[data-egd-hint-used\] \.egd-ontology-stage-hint \{ color: transparent; \}/);
  assert.match(bare, /@media \(prefers-reduced-motion: no-preference\) \{\s*:root\.egd-design-virtual:not\(\[data-egd-motion="reduce"\]\)[^{]*\{ transition: color/);
  assert.doesNotMatch(bare, /prefers-reduced-motion: reduce|opacity|visibility/, 'the look keeps its one system rule for reduce; no resting opacity rule outside the reveal table');
  assert.equal(bare.split('transition').length - 1, 1, 'the only transition sits under no-preference and not the Desk reduce setting');
  assert.match(onto, /class: 'egd-ontology-stage-hint',\s*'aria-hidden': 'true',\s*\}, '드래그 이동  ·  휠 스크롤  ·  ⌘ \+ 휠 확대'\)/, 'the words stay in the DOM');
});

test('A: the attribute is written on the first gesture only, never before, never with the look off', () => {
  const sec = section(onto);
  const fn = sec.match(/const hintUsed = [\s\S]*?\n    \};/)[0];
  const make = (lookOn) => {
    const stage = { attrs: new Set(), writes: 0, hasAttribute(k) { return this.attrs.has(k); }, setAttribute(k) { this.writes++; this.attrs.add(k); }, addEventListener() {} };
    const document = { documentElement: { classList: { contains: c => lookOn && c === 'egd-design-virtual' } } };
    const hintUsed = new Function('stage', 'document', `${fn}\nreturn hintUsed;`)(stage, document);
    const onStageClick = new Function('stage', 'document', `${sec}\nreturn onStageClick;`)(stage, document);
    return { stage, hintUsed, onStageClick };
  };
  const on = make(true);
  assert.equal(on.stage.writes, 0, 'not before a gesture');
  on.hintUsed(); on.hintUsed();
  assert.deepEqual([...on.stage.attrs], ['data-egd-hint-used']); assert.equal(on.stage.writes, 1);
  const off = make(false); off.hintUsed();
  assert.equal(off.stage.writes, 0, 'look off: read only');
  // every gesture path calls it: wheel, a moved drag, arrow keys, zoom tools
  assert.match(onto, /hintUsed\(\);\n      card\._ontologyApplyWheelDelta/);
  assert.match(onto, /viewDrag\.moved = true;\n          hintUsed\(\);/);
  assert.match(onto, /if \(!handled\) return;\n      hintUsed\(\);/);
  const press = (where, lookOn = true) => {
    const { stage, onStageClick } = make(lookOn);
    onStageClick({ target: { closest: selectors => (selectors.split(',').some(s => s.trim() === where) ? {} : null) } });
    return stage.writes;
  };
  assert.equal(press('.egd-ontology-stage-mini-tools'), 1); assert.equal(press('.egd-ontology-stage-zoom-label'), 1);
  assert.equal(press('.egd-ontology-v2-box'), 0, '확대 도구가 아닌 곳을 누른 것은 손짓이 아니다');
  assert.equal(press('.egd-ontology-stage-mini-tools', false), 0, 'look off: read only');
  // 처음 만든 무대와, 권한이 끊긴 뒤 새로 만든 무대에 모두 붙는다
  assert.match(onto, /function bindStage\(\) \{\n      stage\.addEventListener\('click', onStageClick, \{ capture: true \}\);/);
  const opening = onto.slice(onto.indexOf('\n    card._ontologyReload = loadGraph;'), onto.indexOf('\n    void loadGraph('));
  assert.match(opening, /\n    bindStage\(\);\n/, '창을 여는 함수가 첫 읽기 전에 조건 없이 붙인다');
  assert.match(onto, /stage = createStage\(\);\n\s*body\.appendChild\(stage\);\n\s*bindStage\(\);/);
  assert.doesNotMatch(sec, /localStorage|sessionStorage|setTimeout|setItem|storage/, 'no stored state');
});

test('B: terminal notice is a shape with the fact attribute; sentence, title, button and fold stay', () => {
  assert.match(bare, /\[data-testid="board-missing-member"\]:has\(> button\[data-testid="board-new-terminal"\]\) > p \{[^}]*width: 40px;[^}]*height: 28px;[^}]*font-size: 0;[^}]*line-height: 0;[^}]*border: 1\.5px dashed/);
  assert.match(bare, /> p::before \{[^}]*transform: translateY\(-50%\) rotate\(-45deg\)/);
  assert.match(js, /data: \{ testid: terminal \? 'board-new-terminal' : 'board-member-retry' \}/, 'the selector fact: only the terminal notice has this button');
  assert.doesNotMatch(js, /data-egd-ended/);
  assert.match(js, /terminal \? '새 터미널 세션 열기' : '다시 확인'/);
  assert.match(js, /el\('summary', \{\}, '저장된 참조 보기'\)/);
  const rc = read('overlay/resources/EGDeskRestoreCard.sys.mjs');
  assert.ok(rc.includes('이전 터미널 연결은 이어지지 않았습니다. 이전 명령은 다시 실행하지 않습니다.'));
});

test('C: partial history row is a dashed break with the fact attribute and its own words as tooltip', () => {
  assert.match(bare, /p\[data-testid="chat-local-history-coverage"\]\[data-egd-gap="partial"\] \{[^}]*font-size: 0;[^}]*line-height: 0;/);
  assert.match(bare, /\[data-egd-gap="partial"\]::before \{[^}]*border-top: 1\.5px dashed/);
  assert.ok(js.includes("'로컬 기록 일부를 확인하지 못했습니다. 표시된 대화는 유지됩니다.'"), 'the sentence is still drawn');
  const sec = section(js);
  const fn = sec.match(/function markHistoryGap[\s\S]*?\n  \}\n/)[0];
  const row = (rest) => ({ dataset: { testid: 'chat-local-history-coverage', ...(rest ? { rest } : {}) }, textContent: 'SENTENCE', title: '' });
  const run = (lookOn, status, r) => {
    const conversation = { lastElementChild: r };
    new Function('designLookOn', 'lastConversationRow', `${fn}\nmarkHistoryGap(arguments[2], arguments[3]);`)(
      () => lookOn, (c, id) => c.lastElementChild?.dataset?.testid === id ? c.lastElementChild : null, conversation, { localHistoryCoverage: { status } });
    return r;
  };
  const partial = run(true, 'partial', row());
  assert.equal(partial.dataset.egdGap, 'partial'); assert.equal(partial.title, 'SENTENCE'); assert.equal(partial.textContent, 'SENTENCE');
  assert.equal(run(false, 'partial', row()).dataset.egdGap, undefined, 'look off: no write');
  assert.equal(run(true, 'complete', row()).dataset.egdGap, undefined);
  assert.equal(run(true, 'unknown', row('local-only')).dataset.egdGap, undefined, 'the local-only line keeps its own rest');
  assert.match(js, /if \(typeof markHistoryGap === 'function'\) markHistoryGap\(conversation, activeThread\);/);
});

test('off identity: outside the marked ranges and hook lines the files equal the base commit', (t) => {
  const bc = gitFile(CSS_REL), bj = gitFile(JS_REL), bo = gitFile(ONTO_REL);
  if (!bc || !bj || !bo) { t.skip('base commit not in this checkout'); return; }
  // After the merge the working tree also carries other lanes: this lane's own commit is compared with the base (git show, never the working tree).
  const laneOf = rel => { try { return execGitSyncCached(['show', `cffdf7d6:apps/firefox-ui-demo/${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
  const css = laneOf(CSS_REL), js = laneOf(JS_REL), onto = laneOf(ONTO_REL);
  if (!css || !js || !onto) { t.skip('lane commit not in this checkout'); return; }
  const block = css.slice(css.indexOf(BEGIN), css.indexOf(END) + END.length);
  assert.ok(css.replace(block + '\n\n', '') === bc, 'css outside the block equals base');
  const jsPlain = js.replace(section(js), '')
    .replace("        if (typeof markHistoryGap === 'function') markHistoryGap(conversation, activeThread);\n", '');

  assert.ok(jsPlain === bj, 'surface js outside section and hooks equals base');
  const ontoPlain = onto.replace(section(onto), '').replace(/^ {6,10}hintUsed\(\);\n/gm, '');
  assert.ok(ontoPlain === bo, 'ontology module outside section and hooks equals base');
});

test('hygiene: no em dash, no personal path in added lines', () => {
  for (const text of [block, section(js), section(onto)]) assert.doesNotMatch(text, /\u2014|\/Users\/[A-Za-z0-9._-]+/);
});
