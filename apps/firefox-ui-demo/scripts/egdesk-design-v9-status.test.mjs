// Round n design ninth pass (lane STATUS, critique n #2 and #3). Holds: (1) the V9-STATUS CSS block is one marked block
// after v8 inside the look, every selector under the root class; (2) the pure rules: a finished run that waits on nothing
// rests ('done') only with the look on, every other state keeps its row, and only the 'range not confirmed' fact of a
// local history takes the short words; (3) the surface helpers touch the DOM only with the look on (off: same nodes,
// same words, no attribute); (4) the new words live in one constant; (5) outside the marked parts the files equal the base.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as ChatStatusView from '../overlay/resources/EGDeskChatStatusView.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'f31e58a9';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read('overlay/CSS/eg-desk-surface.uc.css'), js = read('overlay/JS/eg-desk-surface.uc.js'), view = read('overlay/resources/EGDeskChatStatusView.sys.mjs');
const BEGIN = '/* EGD-DESIGN-V9-STATUS-BEGIN', END = '/* EGD-DESIGN-V9-STATUS-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
// Merge int/n: other lanes change the same files, so "outside the marked parts equals the base" is proved from this lane's own commit (git show), not the merged tree.
const LANE_COMMIT = '9a82d7c2';
const baseFile = (rel, commit = BASE_COMMIT) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const declaration = name => {
  const start = js.indexOf(`\n  function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  return js.slice(start + 1, js.indexOf('\n  }\n', start) + 4);
};

test('v9 status is one marked block after v8, inside the look, scoped to the root class', () => {
  assert.ok(begin > 0 && end > begin);
  assert.equal(css.split(BEGIN).length, 2); assert.equal(css.split(END).length, 2);
  assert.ok(begin > css.indexOf('/* EGD-DESIGN-V8-END */'), 'after v8');
  assert.ok(end < css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */'), 'inside the look');
  const selectors = [...block.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@]+)\{/g)].map(m => m[1].trim()).filter(Boolean)
    .flatMap(list => list.split(/,\s*\n/).map(s => s.trim())).filter(s => !s.startsWith('(') && !s.startsWith('media'));
  assert.ok(selectors.length >= 5);
  for (const selector of selectors) {
    assert.ok(selector.startsWith(':root.egd-design-virtual '), selector);
    assert.match(selector, /\.egd-codex-run-status\[data-rest="(done|local-only)"\]/, `${selector} only matches a resting row`);
  }
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, ''), /opacity|!important/);
  assert.ok(readCssRules(block).length >= 5);
});

test('the resting lines keep readable ink (4.5:1) in both schemes', () => {
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(css, scheme);
    const ratio = contrastRatio(resolveColor('var(--egd-on-surface-variant)', props), resolveColor('var(--egd-surface-elevated)', props));
    assert.ok(ratio >= 4.5, `${scheme} ${ratio}`);
  }
});

const done = { status: 'completed', bindingHeld: false, unobservedPreviousRun: false, approvals: 0, questions: 0, blocked: 0, scope: null };
test('finished and nothing waiting: the row rests, only with the look on', () => {
  assert.equal(ChatStatusView.statusRowRest({ designOn: true, quiet: false, ...done }), 'done');
  assert.equal(ChatStatusView.statusRowRest({ designOn: true, quiet: false, ...done, scope: { completeness: 'full' } }), 'done');
  assert.equal(ChatStatusView.statusRowRest({ designOn: false, quiet: false, ...done }), '', 'look off: as before');
  assert.equal(ChatStatusView.statusRowRest({ quiet: false, ...done }), '', 'look not said: as before');
  assert.equal(ChatStatusView.statusRowRest({ designOn: 'true', quiet: false, ...done }), '');
  assert.equal(ChatStatusView.statusRowRest({ designOn: true, quiet: true, ...done }), '', 'an already hidden row is left alone');
  assert.equal(ChatStatusView.statusRowRest(), '');
});

test('every state that asks for attention keeps its row', () => {
  const rest = extra => ChatStatusView.statusRowRest({ designOn: true, quiet: false, ...done, ...extra });
  for (const status of ['failed', 'interrupted', 'cancelled', 'unavailable', 'running', 'queued', 'stopping', 'submitting', 'unconfirmed', 'preparing-input', 'restoring', 'ready']) {
    assert.equal(rest({ status }), '', status);
  }
  assert.equal(rest({ approvals: 1 }), '', 'approval waiting');
  assert.equal(rest({ questions: 2 }), '', 'question waiting');
  assert.equal(rest({ blocked: 1 }), '', 'blocked work');
  assert.equal(rest({ bindingHeld: true }), '', 'connection to confirm');
  assert.equal(rest({ unobservedPreviousRun: true }), '');
  assert.equal(rest({ scope: { completeness: 'partial' } }), '', 'a partial result says so');
  assert.equal(rest({ scope: { completeness: 'none' } }), '');
});

test('the short words are one constant and only the range-not-confirmed fact takes them', () => {
  assert.equal(ChatStatusView.LOCAL_HISTORY_ONLY_TEXT, '이 컴퓨터에 있는 대화만 표시됩니다');
  assert.doesNotMatch(ChatStatusView.LOCAL_HISTORY_ONLY_TEXT, /\u2014/);
  assert.equal(view.split('이 컴퓨터에 있는 대화만 표시됩니다').length, 2, 'said once in the view model');
  assert.doesNotMatch(js, /이 컴퓨터에 있는 대화만 표시됩니다/, 'the surface takes it from the constant');
  const rest = (coverage, designOn = true) => ChatStatusView.localHistoryOnlyRest({ designOn, coverage });
  assert.deepEqual(rest({ status: 'unknown', reasons: [] }), { rest: 'local-only', text: ChatStatusView.LOCAL_HISTORY_ONLY_TEXT });
  assert.deepEqual(rest({ status: 'unknown' }), { rest: 'local-only', text: ChatStatusView.LOCAL_HISTORY_ONLY_TEXT });
  assert.equal(rest({ status: 'unknown', reasons: [] }, false), null, 'look off');
  assert.equal(rest({ status: 'unknown', reasons: ['seq-gap'] }), null, 'a history with a reason keeps the failure line');
  assert.equal(rest({ status: 'partial', reasons: [] }), null, 'a partial history keeps its line');
  assert.equal(rest({ status: 'complete' }), null); assert.equal(rest(null), null);
});

// The helpers of the surface, run on plain objects standing in for nodes.
function helpers(on) {
  const src = ['designLookOn', 'lastConversationRow', 'restLocalHistoryCoverage', 'restRunStatusRow'].map(declaration).join('\n');
  return new Function('designVirtualWatch', 'ChatStatusView', `${src}\nreturn { restLocalHistoryCoverage, restRunStatusRow, designLookOn };`)(
    on === undefined ? undefined : { isOn: () => on }, ChatStatusView);
}
const FULL = '이 컴퓨터에 저장된 기록 · 전체 대화 범위 미확인';
const node = (testid, text = '') => { const attrs = {}; return { dataset: { testid }, textContent: text, attrs, setAttribute(k, v) { attrs[k] = v; } }; };

test('look off or unknown: the helpers leave both rows exactly as drawn', () => {
  for (const on of [false, undefined, null]) {
    const h = helpers(on);
    assert.equal(h.designLookOn(), false);
    const status = node('chat-run-status'), coverage = node('chat-local-history-coverage', FULL);
    h.restRunStatusRow({ lastElementChild: status }, { quiet: false, ...done });
    h.restLocalHistoryCoverage({ lastElementChild: coverage }, { localHistoryCoverage: { status: 'unknown', reasons: [] } });
    assert.deepEqual(status.dataset, { testid: 'chat-run-status' });
    assert.equal(coverage.textContent, FULL); assert.deepEqual(coverage.dataset, { testid: 'chat-local-history-coverage' });
    assert.deepEqual(coverage.attrs, {}); assert.equal('title' in coverage, false);
  }
});

test('look on: finished with nothing waiting rests, every exception stays as drawn', () => {
  const h = helpers(true);
  const mark = row => { const n = node('chat-run-status'); h.restRunStatusRow({ lastElementChild: n }, row); return n.dataset.rest; };
  assert.equal(mark({ quiet: false, ...done }), 'done');
  assert.equal(mark({ quiet: true, ...done }), undefined);
  for (const extra of [{ status: 'failed' }, { status: 'interrupted' }, { status: 'running' }, { status: 'unavailable' }, { approvals: 1 }, { questions: 1 }, { blocked: 1 }, { bindingHeld: true }, { scope: { completeness: 'partial' } }]) {
    assert.equal(mark({ quiet: false, ...done, ...extra }), undefined, JSON.stringify(extra));
  }
  const other = node('chat-topic-answer-notice');
  h.restRunStatusRow({ lastElementChild: other }, { quiet: false, ...done });
  assert.equal(other.dataset.rest, undefined, 'only the status row is marked');
  h.restRunStatusRow({}, { quiet: false, ...done }); h.restRunStatusRow(null, null);
});

test('look on: the local-only fact reads short and keeps the full sentence; failure lines are untouched', () => {
  const h = helpers(true);
  const row = node('chat-local-history-coverage', FULL);
  h.restLocalHistoryCoverage({ lastElementChild: row }, { localHistoryCoverage: { status: 'unknown', reasons: [] } });
  assert.equal(row.textContent, ChatStatusView.LOCAL_HISTORY_ONLY_TEXT);
  assert.equal(row.title, FULL, 'the fact is still there (tooltip)');
  assert.equal(row.attrs['aria-label'], `${ChatStatusView.LOCAL_HISTORY_ONLY_TEXT} · ${FULL}`);
  assert.equal(row.dataset.rest, 'local-only');
  const PARTIAL = '로컬 기록 일부를 확인하지 못했습니다. 표시된 대화는 유지됩니다.';
  for (const coverage of [{ status: 'partial', reasons: [] }, { status: 'unknown', reasons: ['seq-gap'] }]) {
    const kept = node('chat-local-history-coverage', PARTIAL);
    h.restLocalHistoryCoverage({ lastElementChild: kept }, { localHistoryCoverage: coverage });
    assert.equal(kept.textContent, PARTIAL); assert.equal(kept.dataset.rest, undefined); assert.deepEqual(kept.attrs, {});
  }
  const error = node('chat-local-history-error', '오류');
  h.restLocalHistoryCoverage({ lastElementChild: error }, { localHistoryCoverage: { status: 'unknown', reasons: [] } });
  assert.equal(error.textContent, '오류'); assert.equal(error.dataset.rest, undefined);
});

test('the render calls are guarded (harness-safe) and sit right after the rows they rest', () => {
  assert.match(js, /표시된 대화는 유지됩니다\.'\)\);\n        if \(typeof restLocalHistoryCoverage === 'function'\) restLocalHistoryCoverage\(conversation, activeThread\);\n(?:        if \(typeof markHistoryGap === 'function'\) markHistoryGap\(conversation, activeThread\);\n)?        if \(codex\.localHistoryStatus === 'error'/);
  assert.match(js, /codexActivityButtonLabel\(run\)\)\)\);\n        if \(typeof restRunStatusRow === 'function'\) restRunStatusRow\(conversation, \{ quiet: statusQuiet, status, bindingHeld: !!bindingHeld,/);
  assert.equal(js.split("'이 컴퓨터에 저장된 기록 · 전체 대화 범위 미확인'").length, 2, 'the look-off words are unchanged');
  assert.equal(js.split("return '응답 완료';").length, 2);
});

test('outside the marked parts the three files equal the base', { skip: (baseFile('overlay/CSS/eg-desk-surface.uc.css') === null || baseFile('overlay/CSS/eg-desk-surface.uc.css', LANE_COMMIT) === null) && 'base or lane commit not reachable' }, () => {
  const css = baseFile('overlay/CSS/eg-desk-surface.uc.css', LANE_COMMIT), js = baseFile('overlay/JS/eg-desk-surface.uc.js', LANE_COMMIT), view = baseFile('overlay/resources/EGDeskChatStatusView.sys.mjs', LANE_COMMIT);
  const begin = css.indexOf(BEGIN), end = css.indexOf(END);
  assert.equal(css.slice(0, begin).replace(/\n$/, '') + css.slice(end + END.length).replace(/^\n/, ''), baseFile('overlay/CSS/eg-desk-surface.uc.css'));
  const cut = (text, from, to) => { const a = text.indexOf(from), b = text.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return text.slice(0, a) + text.slice(b); };
  let surface = cut(js, '  // Lane n-v9-status: with the canonical look on, two lines above the composer rest.', '  // `opener` is the Chat card whose artifact was pressed');
  surface = surface.replace("        if (typeof restLocalHistoryCoverage === 'function') restLocalHistoryCoverage(conversation, activeThread);\n", '');
  surface = cut(surface, "        if (typeof restRunStatusRow === 'function') restRunStatusRow(conversation,", '        const answerNotice = run?.activities');
  assert.equal(surface, baseFile('overlay/JS/eg-desk-surface.uc.js'));
  assert.equal(cut(view, '// Lane n-v9-status (canonical look only', "/** The small '…' beside an answer's time"), baseFile('overlay/resources/EGDeskChatStatusView.sys.mjs'));
});
