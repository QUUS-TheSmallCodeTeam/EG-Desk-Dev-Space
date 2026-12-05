// Round n canonical design, lane MEMOWAIT (critique 2 n #7; philosophy P5, P1). Holds: (1) the V9-MEMOWAIT CSS block is one
// marked block, the last one before the end of the look (after FOCUSHEAD), every selector under the root class and a memo
// card; (2) look on and somebody waited for: the card is marked, an open card shows the waiting fact only in the waiting row
// (name, fact, elapsed time, "Chat에서 보기" stay) and the empty-thread line leaves; (3) nobody waited for, answers only, a
// failed question: no mark, nothing hidden; (4) look off: no mark, no new node, and the stylesheet / surface script outside
// the block, the helper and its one call are the base bytes (this lane's own commit against the base commit).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '4a5fb5dd', LANE_COMMIT = '2afd96db';
const css = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
const js = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-MEMOWAIT-BEGIN */', END = '/* EGD-DESIGN-V9-MEMOWAIT-END */';
const JS_BEGIN = '  // EGD-DESIGN-V9-MEMOWAIT-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-MEMOWAIT-JS-END\n\n';
const CALL = "    if (typeof markMemoWaitOnce === 'function') markMemoWaitOnce(root, status, pending.length, memo.replies.length); // EGD-DESIGN-V9-MEMOWAIT\n";
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const decl = rule => Object.fromEntries(rule.declarations);
const ROOT = ':root.egd-design-virtual';
const only = selector => { const hit = rules.filter(rule => rule.selectors.length === 1 && rule.selectors[0] === selector); assert.equal(hit.length, 1, selector); return hit[0]; };
const show = (rel, commit) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return null; }
};
const dropV9 = src => src.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '');
const helperSource = (src = js) => {
  const start = src.indexOf(JS_BEGIN), stop = src.indexOf(JS_END);
  assert.ok(start > 0 && stop > start, 'helper markers');
  return src.slice(start, stop + JS_END.length);
};
const surfaceFunction = name => {
  const start = js.indexOf(`  function ${name}(`), endAt = js.indexOf('\n  }\n', start);
  assert.ok(start > 0 && endAt > start, name);
  return js.slice(start, endAt + 4);
};

// Small nodes: enough for the helper (a text node, an element, the status button).
const textNode = data => ({ nodeType: 3, data, get textContent() { return this.data; } });
const span = (cls, text) => ({ nodeType: 1, cls, children: [text], classList: { contains: name => cls === name }, get textContent() { return text; } });
const el = (tag, props, ...children) => ({ nodeType: 1, tag, props, cls: props?.class, classList: { contains: name => props?.class === name }, get textContent() { return children.join(''); } });
function statusOf(kids) {
  const status = { kids: [] };
  const link = () => status.kids.forEach((kid, index) => {
    Object.defineProperty(kid, 'nextSibling', { configurable: true, get: () => status.kids[index + 1] || null });
    kid.after = node => { status.kids.splice(status.kids.indexOf(kid) + 1, 0, node); link(); };
  });
  status.kids = kids; link();
  Object.defineProperty(status, 'firstChild', { get: () => status.kids[0] || null });
  Object.defineProperty(status, 'textContent', { get: () => status.kids.map(kid => kid.textContent).join('') });
  return status;
}
const waitingKids = (count, name = 'Rio') => [...(count ? [textNode(`답글 ${count} · `)] : []), span('egd-memo-ask-who', name), textNode(' '), span('egd-memo-ask-fact', '답 기다리는 중')];
const mark = (...watch) => new Function('el', ...(watch.length ? ['designVirtualWatch'] : []), `${helperSource()}\nreturn markMemoWaitOnce;`)(el, ...watch);
const ON = { isOn: () => true }, OFF = { isOn: () => false };

// What an open or closed card shows, from the mark and the rules of the block (the look on).
function seen(root, status, { expanded, replies }) {
  const wait = root.dataset.egdMemoWait;
  const statusGone = expanded && wait === 'only';
  const parts = status.kids.filter(kid => !(expanded && wait && ['egd-memo-status-sep', 'egd-memo-ask-who', 'egd-memo-ask-fact'].includes(kid.cls)));
  return { status: statusGone ? null : parts.map(kid => kid.textContent).join('').trim(), empty: replies === 0 && !wait };
}

test('V9-MEMOWAIT is one marked block, after FOCUSHEAD, the last before the end of the look; every selector under the root class and a memo card', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.indexOf(LOOK_END), focusEnd = css.indexOf('/* EGD-DESIGN-V9-FOCUSHEAD-END */');
  assert.ok(lookBegin > 0 && focusEnd > lookBegin && begin > focusEnd && end > begin && lookEnd > end, 'markers exist, in order');
  assert.equal(css.split('EGD-DESIGN-V9-MEMOWAIT').length - 1, 2, 'the name appears only in the two markers');
  assert.equal(dropV9(css.slice(focusEnd, begin)).replace('/* EGD-DESIGN-V9-FOCUSHEAD-END */', '').trim(), '', 'only marked V9 blocks between FOCUSHEAD and this block');
  assert.equal(dropV9(css.slice(end + END.length, lookEnd)).trim(), '', 'only later marked V9 blocks before the end of the look');
  assert.ok(css.indexOf('/* EGD-DESIGN-V9-MEMOCARD-END */') < begin, 'after the MEMOCARD block it builds on');
  assert.equal(rules.length, 4);
  for (const rule of rules) {
    assert.equal(rule.media.length, 0);
    for (const selector of rule.selectors) assert.ok(selector.startsWith(`${ROOT} .egd-memo-card[`), selector);
  }
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|!important/i, 'no colour literal, no !important');
});

test('look on: the rules take the second mention out of an open card only, and the empty-thread line only on a marked card', () => {
  assert.deepEqual(decl(only(`${ROOT} .egd-memo-card[data-memo-expanded="true"][data-egd-memo-wait="only"] button.egd-memo-status:not([hidden])`)), { display: 'none' });
  assert.deepEqual(decl(only(`${ROOT} .egd-memo-card[data-memo-expanded="true"][data-egd-memo-wait] button.egd-memo-status > :is(.egd-memo-status-sep, .egd-memo-ask-who, .egd-memo-ask-fact)`)), { display: 'none' });
  assert.deepEqual(decl(only(`${ROOT} .egd-memo-card[data-egd-memo-wait] .egd-memo-thread > .egd-memo-thread-empty`)), { display: 'none' });
  assert.deepEqual(decl(only(`${ROOT} .egd-memo-card[data-egd-memo-wait="only"] .egd-memo-thread`)), { 'min-height': '0' });
  // Every rule needs the mark; the waiting row, its time, its buttons, a failed row, the receipt and the answers are never named.
  for (const rule of rules) for (const selector of rule.selectors) {
    assert.match(selector, /\[data-egd-memo-wait(?:="only")?\]/, selector);
    assert.doesNotMatch(selector, /egd-memo-ask-(?:pending|elapsed|open|cancel|failed|retry|dismiss|receipt|status)|egd-memo-reply|testid=/, selector);
  }
  // The status word of an open card is hidden only through the child combinator or the "only" mark: the waiting row keeps its own who/fact parts.
  assert.equal(noComments.split('.egd-memo-ask-fact').length - 1, 1);
  assert.ok(noComments.includes('button.egd-memo-status > :is('));
  // The closed card (no waiting row is drawn there: the base hides .egd-memo-detail) keeps the whole status word.
  assert.ok(css.includes('.egd-memo-card[data-memo-expanded="false"] .egd-memo-detail { display: none; }'));
  for (const rule of rules) if (/egd-memo-status/.test(rule.selectors[0])) assert.ok(rule.selectors[0].includes('[data-memo-expanded="true"]'));
});

test('waiting, no answer yet: marked "only"; the open card says it once (the waiting row), the empty line leaves', () => {
  const root = { dataset: {} }, status = statusOf(waitingKids(0));
  mark(ON)(root, status, 1, 0);
  assert.equal(root.dataset.egdMemoWait, 'only');
  assert.equal(status.kids.length, 3, 'no part added');
  assert.equal(status.textContent, 'Rio 답 기다리는 중', 'same words');
  assert.deepEqual(seen(root, status, { expanded: true, replies: 0 }), { status: null, empty: false });
  assert.deepEqual(seen(root, status, { expanded: false, replies: 0 }), { status: 'Rio 답 기다리는 중', empty: false }, 'closed card: the status word is the one place');
});

test('waiting with answers: marked "more"; the status word of an open card keeps only the answer count', () => {
  const root = { dataset: {} }, status = statusOf(waitingKids(2, 'Rio, Mina'));
  mark(ON)(root, status, 2, 2);
  assert.equal(root.dataset.egdMemoWait, 'more');
  assert.deepEqual(status.kids.map(kid => kid.cls || kid.data), ['답글 2', 'egd-memo-status-sep', 'egd-memo-ask-who', ' ', 'egd-memo-ask-fact']);
  assert.deepEqual([status.kids[1].tag, status.kids[1].textContent], ['span', ' · ']);
  assert.equal(status.textContent, '답글 2 · Rio, Mina 답 기다리는 중', 'same words');
  assert.deepEqual(seen(root, status, { expanded: true, replies: 2 }), { status: '답글 2', empty: false });
  assert.deepEqual(seen(root, status, { expanded: false, replies: 2 }), { status: '답글 2 · Rio, Mina 답 기다리는 중', empty: false });
  // A second render of the same nodes does not add a second separator.
  mark(ON)(root, status, 2, 2);
  assert.equal(status.kids.length, 5);
});

test('nobody waited for, answers only, a failed question: no mark, nothing changes; an old mark is taken off', () => {
  // No ask and no answer: the empty line stays.
  const bare = { dataset: {} }, bareStatus = statusOf([]);
  mark(ON)(bare, bareStatus, 0, 0);
  assert.deepEqual(bare.dataset, {});
  assert.deepEqual(seen(bare, bareStatus, { expanded: true, replies: 0 }), { status: '', empty: true });
  // Answers, nobody waited for.
  const answered = { dataset: { egdMemoWait: 'only' } }, answeredStatus = statusOf([textNode('답글 1 · Agent 1')]);
  mark(ON)(answered, answeredStatus, 0, 1);
  assert.deepEqual(answered.dataset, {}, 'the mark of the waiting render is taken off when the answer came');
  assert.deepEqual(answeredStatus.kids.map(kid => kid.data), ['답글 1 · Agent 1']);
  assert.deepEqual(seen(answered, answeredStatus, { expanded: true, replies: 1 }), { status: '답글 1 · Agent 1', empty: false });
  // A failed question is not a pending one: the render passes pending.length (0), so the card is not marked and the empty line stays.
  const failed = { dataset: {} };
  mark(ON)(failed, statusOf([]), 0, 0);
  assert.deepEqual(failed.dataset, {});
  const render = surfaceFunction('renderMemoCard');
  assert.ok(render.includes("const failedRows = typeof MemoLink === 'undefined' ? [] : MemoLink.memoFailedAskRows(memo,"), 'failed rows come from their own list');
  assert.ok(render.includes("askStatus.hidden = !sending && !pending.length && !root._memoAskNotice && !failedRows.length;"));
  assert.ok(render.includes(": [el('p', { class: 'egd-memo-thread-empty' }, '아직 답글이 없습니다.')]));"), 'the empty line is still drawn; only the stylesheet rests it');
});

test('look off (or not known, or throwing): no mark, no node, nothing read from the status', () => {
  for (const watch of [null, undefined, {}, OFF, { isOn: () => 'yes' }, { isOn() { throw new Error('x'); } }]) {
    const root = { dataset: {} }, status = statusOf(waitingKids(2));
    mark(watch)(root, status, 1, 2);
    assert.deepEqual(root.dataset, {});
    assert.deepEqual(status.kids.map(kid => kid.cls || kid.data), ['답글 2 · ', 'egd-memo-ask-who', ' ', 'egd-memo-ask-fact']);
  }
  const root = { dataset: {} };
  mark()(root, statusOf(waitingKids(1)), 1, 1);
  assert.deepEqual(root.dataset, {}, 'no watch in scope at all (a test harness)');
  // The look off draws the status word as one string: the helper would not split it even when called with the look on.
  const plain = statusOf([textNode('답글 2 · Rio 답 기다리는 중')]);
  mark(ON)({ dataset: {} }, plain, 1, 2);
  assert.equal(plain.kids.length, 1);
  // Missing things do not throw.
  assert.doesNotThrow(() => { mark(ON)(null, null, 1, 0); mark(ON)({}, null, 1, 0); mark(ON)({ dataset: {} }, null, 1, 1); mark(ON)({ dataset: {} }, {}, 1, 1); });
  const throwing = new Function('el', 'designVirtualWatch', `${helperSource()}\nreturn markMemoWaitOnce;`)(() => { throw new Error('no el'); }, ON);
  assert.doesNotThrow(() => throwing({ dataset: {} }, statusOf(waitingKids(1)), 1, 1));
});

test('the surface calls the helper once, behind typeof, after the status word and the thread are drawn (no TDZ)', () => {
  const render = surfaceFunction('renderMemoCard');
  assert.equal(js.split('markMemoWaitOnce(').length - 1, 2, 'the definition and one use');
  assert.equal(render.split(CALL).length - 1, 1);
  const at = render.indexOf(CALL);
  for (const earlier of ['const pending = MemoState.pendingMemoAsks(memo);', "const status = root.querySelector('.egd-memo-status');", '      status.hidden = !parts.length;', "const thread = root.querySelector('.egd-memo-thread');"]) {
    const where = render.indexOf(earlier);
    assert.ok(where > 0 && where < at, earlier);
  }
  assert.ok(at < render.indexOf("const askStatus = root.querySelector('.egd-memo-ask-status');"));
  // The waiting row is drawn as before: the fact, the elapsed time and "Chat에서 보기".
  assert.ok(render.includes("data: { testid: 'memo-ask-elapsed', askedAt: String(ask.askedAt) } }, MemoState.memoWaitLabel(ask.askedAt, now))] : []),"));
  assert.ok(render.includes("onclick: (ev) => { ev.stopPropagation(); openMemoAskInChat(ask); } }, 'Chat에서 보기'),"));
  // No new words: the helper holds no Korean text.
  assert.doesNotMatch(helperSource().replace(/^\s*\/\/.*$/gm, ''), /[\uac00-\ud7a3]/);
});

test('look off: the stylesheet outside the block and the surface script outside the helper and its call are the base bytes', t => {
  const baseCss = show('overlay/CSS/eg-desk-surface.uc.css', BASE_COMMIT), baseJs = show('overlay/JS/eg-desk-surface.uc.js', BASE_COMMIT);
  const laneCss = show('overlay/CSS/eg-desk-surface.uc.css', LANE_COMMIT), laneJs = show('overlay/JS/eg-desk-surface.uc.js', LANE_COMMIT);
  if ([baseCss, baseJs, laneCss, laneJs].includes(null)) return t.skip('base or lane commit not reachable');
  assert.equal(baseCss.includes('MEMOWAIT'), false); assert.equal(baseJs.includes('MEMOWAIT'), false);
  // This lane's own commit against the base commit (other lanes may change both files after a merge).
  const cut = src => src.slice(0, src.indexOf(BEGIN)) + src.slice(src.indexOf(END) + END.length + 2);
  assert.equal(cut(laneCss), baseCss, 'the stylesheet without the block is the base stylesheet');
  assert.equal(laneCss.slice(laneCss.indexOf(BEGIN), laneCss.indexOf(END)), block.slice(0, -END.length), 'the block of the tree is the block of the lane commit');
  const laneHelper = helperSource(laneJs);
  assert.equal(laneJs.split(CALL).length - 1, 1);
  assert.equal(laneJs.replace(laneHelper, '').replace(CALL, ''), baseJs, 'the surface script without the helper and its call is the base script');
  assert.equal(helperSource(), laneHelper, 'the helper of the tree is the helper of the lane commit');
  // The helper itself: the look off leaves early, before anything is written.
  assert.ok(laneHelper.includes("      if (!on) { if ('egdMemoWait' in data) delete data.egdMemoWait; return; }\n"));
  assert.ok(laneHelper.indexOf('if (!on)') < laneHelper.indexOf('data.egdMemoWait = '));
  // Before the look: no name of this lane.
  assert.doesNotMatch(css.slice(0, css.indexOf(LOOK_BEGIN)), /egd-memo-wait|egd-memo-status-sep/);
});
