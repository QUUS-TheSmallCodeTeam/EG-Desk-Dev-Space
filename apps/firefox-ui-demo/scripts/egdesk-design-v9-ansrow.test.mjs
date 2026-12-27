// Round n design ninth pass, lane ANSROW (critique 2 n #4; philosophy P5). Holds: (1) the V9-ANSROW CSS block is one marked
// block, right after FOCUSHEAD and right before the end of the look, every selector under the root class; (2) with the look
// on, an answer whose button line holds suggestions only, directly followed by the time line, shows the two on one line
// (time and record left, suggestions after), for the last answer and for an older one alike (an older answer's suggestions
// rest unseen by lane CHIPS, so only the time line shows); a line with a result link or with something between it and the
// time line stays two lines; (3) the receipt block keeps its place right under the bubble; (4) placement only: no element,
// document order, Tab order, press area or visibility is touched and the surface script has no ANSROW code; (5) look off:
// outside the V9 blocks the stylesheet after v8 equals the base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '4a5fb5dd';
const css = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const js = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const membrain = readFileSync(path.join(appDir, 'overlay/resources/EGDeskMembrainOntology.sys.mjs'), 'utf8');
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-ANSROW-BEGIN */', END = '/* EGD-DESIGN-V9-ANSROW-END */', PREV_END = '/* EGD-DESIGN-V9-FOCUSHEAD-END */', V8_END = '/* EGD-DESIGN-V8-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const decl = selector => { const hit = rules.filter(rule => rule.selectors.length === 1 && rule.selectors[0] === selector && !rule.media.length); assert.equal(hit.length, 1, selector); return Object.fromEntries(hit[0].declarations); };
const ROOT = ':root.egd-design-virtual';
const ROW = '.egd-codex-result-chips:not([data-testid])', META = '.egd-codex-message-meta';
const SUGGESTION = ':not(.egd-codex-result-chip-card, [data-testid="briefing-request"])';
const STACK = `${ROOT} .egd-codex-message-row-assistant .egd-codex-message-stack:has(> ${ROW} + ${META}):not(:has(> ${ROW} > ${SUGGESTION}))`;
const baseFile = rel => {
  try { return execGitSyncCached(['show', `${BASE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};

test('V9-ANSROW is one marked block, right after FOCUSHEAD and right before the end of the look', () => {
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-ANSROW').length - 1, 2, 'the name appears only in the two markers');
  const prev = css.indexOf(PREV_END);
  assert.ok(prev > 0 && prev < begin);
  assert.equal(css.slice(prev + PREV_END.length, begin).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'only V9 blocks between FOCUSHEAD and this block');
  assert.equal(css.slice(end + END.length, css.indexOf(LOOK_END)).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'nothing but later V9 blocks before the end of the look');
  assert.equal(css.indexOf(LOOK_END, end) > end, true);
  assert.equal(js.includes('ANSROW') || js.includes('ansrow'), false, 'placement by the stylesheet only: no surface script code');
});

test('every selector is the one answer stack under the root class; the rules place and do nothing else', () => {
  assert.equal(rules.length, 4);
  for (const rule of rules) {
    assert.equal(rule.media.length, 0);
    assert.equal(rule.selectors.length, 1);
    assert.ok(rule.selectors[0].startsWith(STACK), rule.selectors[0]);
    assert.equal(rule.selectors[0].split(':root').length - 1, 1);
  }
  // :has() is not allowed inside :has(): the two conditions are side by side.
  assert.doesNotMatch(bare, /:has\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*:has\(/);
  assert.deepEqual(decl(STACK), { display: 'grid', 'grid-template-columns': 'auto minmax(0, 1fr)', 'grid-auto-flow': 'row dense', 'justify-items': 'start', 'align-items': 'start', 'column-gap': '6px' });
  assert.deepEqual(decl(`${STACK} > *`), { 'grid-column': '1 / -1' });
  assert.deepEqual(decl(`${STACK} > ${ROW}`), { 'grid-column': '2', 'align-self': 'center', 'margin-top': '0' });
  assert.deepEqual(decl(`${STACK} > ${ROW} + ${META}`), { 'grid-column': '1', 'align-self': 'center' });
  // Placement only: nothing leaves the layout, the pointer or the Tab order; no colour, no motion, no size.
  assert.doesNotMatch(bare, /(?<![\w-])(?:visibility|pointer-events|content|order|position|opacity|padding[\w-]*|(?:min-|max-)?(?:width|height)|font[\w-]*|color|background[\w-]*|border[\w-]*|transition|animation|tabindex|grid-row[\w-]*)\s*:/);
  assert.doesNotMatch(bare, /!important|\[hidden\]|aria-hidden|inert|display:\s*(?:none|contents)|--egdv-|@media/);
  // The base stack is a column that starts its children at the left; the grid keeps both.
  assert.match(css.slice(0, css.indexOf(LOOK_BEGIN)), /\.egd-codex-message-row-assistant \.egd-codex-message-stack,\n\.egd-codex-message-row-system \.egd-codex-message-stack \{\n  align-items: flex-start;\n\}/);
});

// The stack as the rules see it. A child is { kind, kids? }; kinds of row kids: 'card', 'briefing-request', 'file', 'briefing-open'.
const kid = (kind, kids) => ({ kind, kids: kids || [] });
const isRow = c => c.kind === 'row';
// Mirrors STACK: a suggestions-only row directly followed by the time line, and no row with another kind of button.
function joins(children) {
  const adjacent = children.some((c, i) => isRow(c) && children[i + 1]?.kind === 'meta');
  const foreign = children.some(c => isRow(c) && c.kids.some(k => k !== 'card' && k !== 'briefing-request'));
  return adjacent && !foreign;
}
// Grid placement of the four rules: two columns, row dense; a child spans both unless it is the row (2) or the time line right after a row (1).
function lines(children) {
  if (!joins(children)) return children.map(c => [c.kind]);
  const grid = [];
  const free = (r, c) => !(grid[r] && grid[r][c]);
  let cursor = 0;
  children.forEach((c, i) => {
    const cols = isRow(c) ? [1] : c.kind === 'meta' && i > 0 && isRow(children[i - 1]) ? [0] : [0, 1];
    let r = cols.length === 1 ? 0 : cursor; // dense: a single-column child looks from the top
    if (cols.length === 1 && isRow(c)) r = cursor;
    while (!cols.every(col => free(r, col))) r += 1;
    grid[r] = grid[r] || [];
    for (const col of cols) grid[r][col] = c.kind;
    if (cols.length === 2 || isRow(c)) cursor = cols.length === 2 ? r + 1 : r;
  });
  return grid.filter(Boolean).map(r => [...new Set(r.filter(Boolean))]);
}

test('last answer and older answer: time and record left, the suggestions on the same line; the receipts stay right under the bubble', () => {
  const answer = [kid('role'), kid('line'), kid('receipts'), kid('row', ['card', 'briefing-request']), kid('meta')];
  assert.deepEqual(lines(answer), [['role'], ['line'], ['receipts'], ['meta', 'row']]);
  assert.deepEqual(lines([kid('line'), kid('fold'), kid('receipts'), kid('row', ['card']), kid('meta')]), [['line'], ['fold'], ['receipts'], ['meta', 'row']]);
  assert.deepEqual(lines([kid('line'), kid('row', ['briefing-request']), kid('meta')]), [['line'], ['meta', 'row']]);
  // The stack selector does not ask whether the answer is the last one: an older answer is placed the same way, and
  // lane CHIPS (unchanged) makes its suggestions unseen at rest, so that line reads as the time line alone.
  assert.doesNotMatch(bare, /:has\(~|:hover|:focus/);
  const chips = css.slice(css.indexOf('/* EGD-DESIGN-V9-CHIPS-BEGIN'), css.indexOf('/* EGD-DESIGN-V9-CHIPS-END */'));
  assert.ok(chips.includes(`${ROOT} .egd-codex-message-row-assistant:has(~ .egd-codex-message-row-assistant):not(:hover, :focus-within) .egd-codex-message-stack > ${ROW} > :is(.egd-codex-result-chip-card, [data-testid="briefing-request"]) {\n  opacity: 0;\n}`));
  const base = baseFile('overlay/CSS/eg-desk-surface.uc.css');
  if (base !== null) assert.equal(chips, base.slice(base.indexOf('/* EGD-DESIGN-V9-CHIPS-BEGIN'), base.indexOf('/* EGD-DESIGN-V9-CHIPS-END */')), 'lane CHIPS is as it was');
});

test('a line with a result link, a line not followed by the time line, or no line at all: as before', () => {
  for (const children of [
    [kid('line'), kid('row', ['file', 'card', 'briefing-request']), kid('meta')],
    [kid('line'), kid('row', ['card', 'briefing-open']), kid('meta')],
    [kid('line'), kid('row', ['card']), kid('place-row'), kid('meta')],
    [kid('line'), kid('row', ['card']), kid('sent'), kid('meta')],
    [kid('line'), kid('row', ['card'])],
    [kid('line'), kid('receipts'), kid('meta')],
  ]) {
    assert.equal(joins(children), false);
    assert.deepEqual(lines(children), children.map(c => [c.kind]));
  }
  // What the selector leans on in the surface script: the class and test ids of the two suggestions, the place row's test id, the time line's class.
  assert.ok(!js.includes('egd-codex-result-chip-card'), 'making a card moved to the hand and the menu of the answer; the request for a briefing is the one suggestion left');
  assert.ok(js.includes("data: { testid: 'briefing-request', answerId: message.answerId || '', messageId: message.id || '' },"));
  assert.ok(js.includes("return el('div', { class: `egd-codex-message-meta${onOpenActivity ? ' egd-codex-message-meta-foot' : ''}` }, ...children);"));
  assert.match(css, /\.egd-codex-result-chips\[data-testid="chat-place-nav-row"\]/);
});

test('document order is the base one: bubble, fold, receipts, button line, time line (Tab: suggestions, then record)', () => {
  assert.ok(js.includes("const messageStack = el('div', { class: 'egd-codex-message-stack' }, roleLabel, replyProjectNode, messageLine, answerFold, computerLine, resultRow, briefingControl, meta);"));
  assert.ok(js.includes("{ el, after: answerFold?.parentNode === messageStack ? answerFold : messageLine, answerId: message.answerId });"), 'the receipts go right after the bubble (or its fold)');
  assert.ok(membrain.includes('stack.insertBefore(block, after && after.parentNode === stack ? after.nextSibling : stack.firstChild);'));
  assert.ok(membrain.includes("class: 'egd-codex-receipts'"));
  assert.equal(bare.includes('receipt'), false, 'the block never names the receipts: they take a full line like every other child');
  const base = baseFile('overlay/JS/eg-desk-surface.uc.js');
  if (base === null) return;
  // Range compare: the answer stack assembly (from the stack's creation to the resend button) is the base text.
  const range = src => { const at = src.indexOf("const messageStack = el('div', { class: 'egd-codex-message-stack' }"), from = src.lastIndexOf('\n', at) + 1, to = src.indexOf('const resend = buildCodexResendButton', from); assert.ok(at > 0 && to > from); return src.slice(from, to); };
  // Later lanes may add single typeof-guarded hook lines inside the range (rules: hooks outside a lane's section are one guarded line); the base order of the stack's own children must stay.
  // Round p (Main): lane MBUNSURE's one guarded hook keeps its receipt slot (receiptBlock = …) and runs only without an automatic receipt.
  // The project receipt keeps its slot; its line now also says the whole folder it ran in (runProjectReceiptLine).
  const projectLine = "runProjectReceiptLine(activeThread.id, projectReceipt.text, { answerId: message.answerId }, { conversationId: message.conversationId, runId: projectReceipt.runId });";
  const projectLineThen = "el('div', { class: 'egd-codex-run-status', role: 'status', data: { testid: 'chat-run-project-receipt', answerId: message.answerId } }, el('span', {}, projectReceipt.text));";
  const normalizeStreamRange = text => text.replace(/^  /gm, '').replace('roleLabel, replyProjectNode, messageLine', 'roleLabel, messageLine').replaceAll('BoardThread.isBoardRoom(thread)', 'BoardThread.isBoardRoom(activeThread)').replaceAll('ChatState.localClientThreadId(thread)', 'ChatState.localClientThreadId(activeThread)').replace('runProjectReceiptLine(thread.id,', 'runProjectReceiptLine(activeThread.id,');
  const unhooked = text => text.replace(projectLine, projectLineThen).replace('membrain: quietMemory ? null : autoReceipt, talk: talkReceipt, liveMembrain: quietMemory ? null : liveMembrain, liveTalk', 'membrain: autoReceipt, talk: talkReceipt, liveMembrain, liveTalk').split('\n').filter(line => !/^\s*if \(typeof [A-Za-z]+ === 'function'\) [A-Za-z]+\(/.test(line) && !/^\s*if \(!autoReceipt && typeof drawMembrainUnsure === 'function'\) receiptBlock = drawMembrainUnsure\(/.test(line)).join('\n');
  // S11 counts a stored or live memory receipt here without adding a stack child.
  const memoryEvent = "              if ((autoReceipt || liveMembrain) && typeof progressiveDisclosureNoteMemoryEvent === 'function') progressiveDisclosureNoteMemoryEvent(`receipt/${message.conversationId || ''}/${message.answerId || ''}`); // EGDESK_PROGRESSIVE_DISCLOSURE (default off)\n";
  const normalizedJsRange = normalizeStreamRange(range(js));
  assert.equal(normalizedJsRange.split(memoryEvent).length, 2);
  assert.equal(unhooked(normalizedJsRange.replace(memoryEvent, '')), unhooked(range(base)));
  const helper = src => src.slice(src.indexOf('  function joinAnswerChipRow(messageStack, resultRow, button) {'), src.indexOf('  function buildCodexResultChips(message, thread, links) {'));
  assert.equal(helper(js), helper(base));
});

test('look off: after v8 only V9 blocks differ from the base, and the block is the only change before the end of the look', () => {
  const base = baseFile('overlay/CSS/eg-desk-surface.uc.css');
  if (base === null) return;
  const noV9 = src => src.replace(/\n\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\/\n/g, '');
  assert.equal(css.slice(0, css.indexOf(LOOK_BEGIN)).includes('V9-ANSROW'), false);
  assert.equal(css.slice(css.indexOf(LOOK_BEGIN), css.indexOf(V8_END)).includes('V9-ANSROW'), false);
  assert.equal(noV9(css.slice(css.indexOf(V8_END))), noV9(base.slice(base.indexOf(V8_END))), 'after v8 only V9 blocks were added');
  assert.equal(css.slice(css.indexOf(LOOK_END)), base.slice(base.indexOf(LOOK_END)), 'after the look: the base bytes');
});
