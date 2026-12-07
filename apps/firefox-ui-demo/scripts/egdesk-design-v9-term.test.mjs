// Round n canonical design, lane TERM (critique n #12, philosophy P5, P7). Holds: (1) the V9-TERM CSS block is one marked
// block, the last v9 block right before the look's end mark, every selector under the root class; (2) look on: a held
// box that only says "nothing is held" is marked to rest unseen, while a held session, a reconnect in progress and every
// failure line are never marked (facts always show); (3) the frame page keeps the shell row (caption, picker, button,
// status) and only quiets it under the mirrored class, and the one new sentence lives in one constant; (4) look off:
// the four files minus the marked additions are byte-identical to the base commit, and nothing is written to the DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { compileFunction } from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'b16780b5', LANE_COMMIT = 'd31c1115';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8');
const CSS = 'overlay/CSS/eg-desk-surface.uc.css', HOST = 'overlay/resources/surface/EGDeskSurfaceTerminal.mjs';
const INIT = 'overlay/resources/egdesk-terminal-init.js', HTML = 'overlay/resources/terminal.html';
const css = read(CSS), host = read(HOST), init = read(INIT), html = read(HTML);
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-TERM-BEGIN', END = '/* EGD-DESIGN-V9-TERM-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const rules = readCssRules(block);
const ROOT = ':root.egd-design-virtual';
const REST = `${ROOT} .egd-terminal-card > .egd-terminal-held[data-egd-held-rest="true"]`;
// Merge int/n: other lanes change the same files, so 'look off equals the base' is proved from this lane's own commit (git show), not the merged tree.
const baseFile = (rel, commit = BASE_COMMIT) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return null; }
};
const between = (text, a, b) => { const i = text.indexOf(a), j = text.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return text.slice(i, j + b.length); };
const JS_BEGIN = '// EGD-DESIGN-V9-TERM-BEGIN', JS_END = '// EGD-DESIGN-V9-TERM-END\n';
const HELD_NONE = '이 책상 카드에 유지 요청이 없습니다.';
const BASE_OLD_HINT = '유지 중인 Terminal에 다시 연결하거나 새 터미널을 열 수 있습니다.';
const OLD_HINT = '유지 중인 터미널에 다시 연결하거나 새 터미널을 열 수 있습니다.';
const NEW_HINT = '새 터미널을 열 수 있습니다.';

test('V9-TERM is one marked block, the last one before the end of the look, every selector under the root class', () => {
  assert.ok(begin > css.indexOf('/* EGD-DESIGN-V9-CHIPS-END */') && end > begin, 'after the earlier v9 blocks');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1); assert.equal(css.indexOf(END, end + 1), -1);
  // Merge int/n: later lanes append their own marked V9 blocks after this one; only marked V9 blocks sit between it and the end mark (same pattern as egdesk-design-v8.test.mjs).
  assert.equal(css.slice(end + END.length).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim().startsWith(LOOK_END), true, 'only marked V9 blocks before the end mark of the look');
  assert.doesNotMatch(css.slice(0, begin) + css.slice(end + END.length), /EGD-DESIGN-V9-TERM/);
  assert.equal(rules.length, 2);
  for (const rule of rules) for (const selector of rule.selectors) {
    assert.ok(selector.startsWith(`${ROOT} .egd-terminal-card > .egd-terminal-held[data-egd-held-rest="true"]`), selector);
  }
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no colour literal');
});

test('look on: only the marked "nothing held" box rests unseen; more contrast or forced colours show it again', () => {
  const plain = rules.filter(rule => !rule.media.length), media = rules.filter(rule => rule.media.length);
  assert.deepEqual(plain.map(rule => [rule.selectors, rule.declarations]), [[[REST], [['display', 'none']]]]);
  assert.equal(media.length, 1);
  assert.match(media[0].media.join(' '), /prefers-contrast: more/); assert.match(media[0].media.join(' '), /forced-colors: active/);
  assert.deepEqual(media[0].selectors, [`${REST}:not([hidden])`], 'a box the window itself hid stays hidden');
  assert.deepEqual(media[0].declarations, [['display', 'block']]);
  // The block names no fact: the session cell, the close question and the run result are not in it.
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, ''), /egd-terminal-session|egd-terminal-close-confirm\b(?!-)|run-result|testid/);
});

// ---- The window's marker, compiled from the real source ----
const hostBlock = between(host, JS_BEGIN, JS_END);
function marker({ on, size = 0, text = HELD_NONE, panel = true, noDocument = false } = {}) {
  const heldPanel = panel ? { dataset: {} } : null;
  const heldSessions = { size }, heldStatus = { textContent: text };
  const document = noDocument ? undefined : { documentElement: { classList: { contains: name => on === true && name === 'egd-design-virtual' } } };
  const fn = compileFunction(`${hostBlock}\nreturn markHeldRest;`, ['heldPanel', 'heldSessions', 'heldStatus', 'document'])(heldPanel, heldSessions, heldStatus, document);
  return { fn, heldPanel, heldSessions, heldStatus };
}

test('the mark: look on and nothing held and the idle line only; facts are never marked', () => {
  const idle = marker({ on: true }); idle.fn();
  assert.deepEqual(idle.heldPanel.dataset, { egdHeldRest: 'true' });
  const facts = ['원래 실행에 연결합니다. 이전 화면 전체는 복원되지 않습니다.', '같은 터미널에 다시 연결 중…', '원래 터미널에 다시 연결하지 못했습니다.'];
  for (const text of facts) for (const size of [0, 1]) {
    const m = marker({ on: true, size, text }); m.fn();
    assert.deepEqual(m.heldPanel.dataset, {}, `${text} / ${size}`);
  }
  const held = marker({ on: true, size: 1 }); held.fn();
  assert.deepEqual(held.heldPanel.dataset, {}, 'a held session always shows');
  // A mark is taken back as soon as the line turns into a fact.
  idle.heldStatus.textContent = facts[2]; idle.fn();
  assert.deepEqual(idle.heldPanel.dataset, {});
  // Every failure line the window can write goes through the marker: the reconnect path calls it in finally.
  assert.match(host, /finally \{ attaching = false; markHeldRest\(\); \}/);
  assert.match(host, /: HELD_NONE_TEXT;\n\s+markHeldRest\(\);/);
  assert.equal(host.split(HELD_NONE).length - 1, 1, 'the idle line is written once in HELD_NONE_TEXT');
  assert.equal(host.split('HELD_NONE_TEXT').length - 1, 3, 'HELD_NONE_TEXT is defined once, compared once, and assigned once');
  assert.doesNotThrow(() => marker({ on: true, panel: false }).fn(), 'a window that started with a session has no box');
});

test('look off: the marker writes nothing', () => {
  for (const args of [{ on: false }, { on: false, size: 1 }, { noDocument: true }]) {
    const m = marker(args); m.fn();
    assert.deepEqual(m.heldPanel.dataset, {}, JSON.stringify(args));
  }
  const m = marker({ on: false }); m.heldPanel.dataset.egdHeldRest = 'true'; m.fn();
  assert.deepEqual(m.heldPanel.dataset, {}, 'a mark left from the look being on is removed');
});

// ---- The frame page ----
const frameBlock = between(html, '/* EGD-DESIGN-V9-TERM-FRAME-BEGIN', '/* EGD-DESIGN-V9-TERM-FRAME-END */');
test('frame page: the shell row keeps its four parts; the look only quiets them under the mirrored class', () => {
  for (const part of ['<label for="terminal-shell-select">새 터미널의 셸</label>', '<select id="terminal-shell-select" aria-label="새 터미널에서 실행할 셸" disabled></select>',
    '<button id="terminal-shell-start" type="button" disabled>새 터미널 열기</button>', '<span id="terminal-shell-label" role="status">연결 준비 중</span>']) assert.ok(html.includes(part), part);
  assert.ok(html.indexOf('/* EGD-DESIGN-V9-TERM-FRAME-BEGIN') > html.indexOf('/* EGD-DESIGN-V4-FRAME-END */'));
  const frameRules = readCssRules(frameBlock);
  assert.equal(frameRules.length, 4);
  for (const rule of frameRules) for (const selector of rule.selectors) {
    assert.ok(selector.startsWith(`${ROOT} #terminal-toolbar`), selector);
    assert.doesNotMatch(selector, /terminal-shell-label|status-overlay|operation-status/, 'the status cells (connecting, failed, lost, ended) are not touched');
  }
  const bare = frameBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /display\s*:\s*none|visibility|opacity|pointer-events/, 'nothing is removed or made unpressable');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(/i);
  assert.match(bare, /prefers-contrast: more\), \(forced-colors: active\)/);
  assert.match(init, /root\.classList\.toggle\(DESIGN_VIRTUAL_CLASS, on\)/, 'the page learns the look through the existing mirror');
});

const initBlock = between(init, JS_BEGIN, JS_END);
function hint(applied, statusText) {
  const node = { textContent: statusText };
  const document = { getElementById: id => id === 'status-overlay' ? node : null };
  const api = compileFunction(`let designVirtualApplied = ${applied};\n${initBlock}\nreturn { idleHintText, syncIdleHint, DESIGN_V9_TERM_WORDS, set: v => { designVirtualApplied = v; } };`, ['document'])(document);
  return { ...api, node };
}

test('frame words: one constant; the idle sentence follows the look, every other status text is left alone', () => {
  assert.deepEqual({ ...hint(true, '').DESIGN_V9_TERM_WORDS }, { idleHint: NEW_HINT });
  assert.equal(init.split("'" + NEW_HINT).length - 1, 1, 'the new sentence is written once (the earlier one ends with the same words)');
  assert.equal(init.split(OLD_HINT).length - 1, 1, 'the earlier sentence is written once');
  assert.doesNotMatch(NEW_HINT, /\u2014/);
  assert.equal(hint(false, '').idleHintText(), OLD_HINT);
  assert.equal(hint(true, '').idleHintText(), NEW_HINT);
  assert.match(init, /if \(!idle\) \{ void connectBridge\(\); return; \}\n\s+statusEl\.textContent = idleHintText\(\);/);
  const on = hint(true, OLD_HINT); on.syncIdleHint(); assert.equal(on.node.textContent, NEW_HINT, 'look turned on after load');
  on.set(false); on.syncIdleHint(); assert.equal(on.node.textContent, OLD_HINT, 'look turned off: the earlier sentence is back');
  for (const fact of ['터미널 연결 중…', '같은 터미널 세션 연결 확인 중…', '터미널 연결 실패', '']) for (const applied of [true, false]) {
    const h = hint(applied, fact); h.syncIdleHint(); assert.equal(h.node.textContent, fact);
  }
  assert.doesNotThrow(() => compileFunction(`let designVirtualApplied = true;\n${initBlock}\nsyncIdleHint();`, ['document'])({}), 'a page without the node');
});

// ---- Look off: static comparison with the base, marked additions removed ----
test('look off: each file minus the marked additions is byte-identical to the base commit', t => {
  const strip = {
    [CSS]: text => text.replace('\n' + between(text, BEGIN, END) + '\n', ''),
    [HTML]: text => text.replace('\n    ' + between(text, '/* EGD-DESIGN-V9-TERM-FRAME-BEGIN', '/* EGD-DESIGN-V9-TERM-FRAME-END */') + '\n', ''),
    [HOST]: text => text.replace('    ' + between(text, JS_BEGIN, JS_END), '').replace(/\n {6}markHeldRest\(\); \/\/ EGD-DESIGN-V9-TERM(?=\n)/g, '')
      .replace('finally { attaching = false; markHeldRest(); } // EGD-DESIGN-V9-TERM-FINALLY', 'finally { attaching = false; }'),
    [INIT]: text => text.replace('  ' + between(text, JS_BEGIN, JS_END), '').replace('\n      syncIdleHint(); // EGD-DESIGN-V9-TERM', '')
      .replace('statusEl.textContent = idleHintText();', `statusEl.textContent = '${BASE_OLD_HINT}';`),
  };
  for (const [rel, fn] of Object.entries(strip)) {
    const base = baseFile(rel), lane = baseFile(rel, LANE_COMMIT);
    if (base === null || lane === null) { t.diagnostic(`base ${BASE_COMMIT} or lane ${LANE_COMMIT} not reachable: ${rel} skipped`); continue; }
    assert.equal(fn(lane) === base, true, `${rel}: only the marked additions differ from ${BASE_COMMIT}`);
  }
  if (baseFile(CSS) === null || baseFile(CSS, LANE_COMMIT) === null) t.skip('base or lane commit not reachable');
});
