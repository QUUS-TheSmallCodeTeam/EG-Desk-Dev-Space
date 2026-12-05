// Round n, lane RCPTNOW. Each receipt line under an answer is shown when its own fact is known: the line of a card Board change made by talk
// goes into the receipt block at the draw that first knows it, and the automatic record's line joins the block later (or the other way round).
// Holds: (1) arrival order, a line on screen never moves down for a newer one; (2) only one fact: one line, nothing else; (3) a taken-back
// line keeps its place; (4) the surface asks for this only with both receipts on and the bridge listing automatic records; (5) outside the
// marked ranges and hook lines the lane equals its base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { receiptLines, placeReceipts, joinReceiptNow, createReceiptArrival, createMembrainController, MEMBERSHIP_RECEIPT_TESTID } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '37c9b657';
const RECORD = 'chat-membrain-receipt';

// A small fake DOM: a child that is appended again moves, as in a document.
function el(tag, props = {}, ...children) {
  const node = { tag, props, children: [], parentNode: null, dataset: { ...(props.data || {}) },
    get firstChild() { return this.children[0] ?? null; },
    get nextSibling() { const list = this.parentNode?.children ?? []; return list[list.indexOf(this) + 1] ?? null; },
    removeChild(child) { const at = this.children.indexOf(child); if (at >= 0) this.children.splice(at, 1); child.parentNode = null; return child; },
    insertBefore(child, ref) { if (child.parentNode) child.parentNode.removeChild(child); child.parentNode = this; const at = ref ? this.children.indexOf(ref) : -1; if (at < 0) this.children.push(child); else this.children.splice(at, 0, child); return child; },
    appendChild(child) { return this.insertBefore(child, null); } };
  for (const child of children) if (child && typeof child === 'object') node.appendChild(child); else if (typeof child === 'string') node.text = child;
  return node;
}
const MEMBER_TEXT = 'card receipt', RECORD_TEXT = 'record receipt';
// One draw of an answer, the way the surface does it: bubble, block of record lines, the stored membership line (into the block or loose), then the join.
function draw({ arrival, record = null, liveRecord = null, stored = null, live = null, key = 'c1/a1', join = true }) {
  const line = el('div', { name: 'bubble' }), meta = el('div', { name: 'time' });
  const stack = el('div', {}, line, meta);
  let block = placeReceipts(stack, receiptLines({ membrain: record, liveMembrain: liveRecord }), { el, after: line, answerId: 'a1' });
  if (stored) {
    const storedLine = el('div', { class: 'egd-codex-run-status', role: 'status', data: { testid: MEMBERSHIP_RECEIPT_TESTID, answerId: 'a1' } }, el('span', {}, stored.text));
    if (block) block.appendChild(storedLine); else stack.insertBefore(storedLine, line.nextSibling);
  }
  let liveDrawn = false;
  if (join) ({ block, liveDrawn } = joinReceiptNow(stack, block, { el, after: line, answerId: 'a1', live, arrival, key }));
  return { stack, block, liveDrawn, shape: stack.children.map(c => c.props.name ?? c.dataset.testid), lines: block ? block.children.map(c => [c.dataset.testid, c.dataset.state ?? null, c.children[0].text]) : null };
}

test('membership first, record later: the membership line is there at once and the record joins under it', () => {
  const arrival = createReceiptArrival();
  const first = draw({ arrival, live: { text: MEMBER_TEXT } });
  assert.deepEqual(first.shape, ['bubble', 'chat-receipts', 'time'], 'the block sits right under the bubble; the bubble is still the first row');
  assert.deepEqual(first.lines, [[MEMBERSHIP_RECEIPT_TESTID, 'live', MEMBER_TEXT]]);
  assert.equal(first.liveDrawn, true, 'the end-of-conversation line of the same fact is told not to be drawn again');
  assert.equal(first.block.dataset.count, '1');
  // the bridge lists the membership line (stored), the record is still not there
  const second = draw({ arrival, stored: { text: MEMBER_TEXT } });
  assert.deepEqual(second.shape, ['bubble', 'chat-receipts', 'time']);
  assert.deepEqual(second.lines, [[MEMBERSHIP_RECEIPT_TESTID, null, MEMBER_TEXT]], 'the stored line is the one the surface made, moved into the block');
  assert.equal(second.liveDrawn, false);
  // the record arrives (live, then stored)
  for (const facts of [{ liveRecord: { text: RECORD_TEXT } }, { record: { state: 'recorded', text: RECORD_TEXT } }]) {
    const third = draw({ arrival, stored: { text: MEMBER_TEXT }, ...facts });
    assert.deepEqual(third.shape, ['bubble', 'chat-receipts', 'time']);
    assert.deepEqual(third.lines.map(l => l[0]), [MEMBERSHIP_RECEIPT_TESTID, RECORD], 'the block grew by one line, below the line already shown');
    assert.equal(third.block.dataset.count, '2');
  }
});

test('record first, membership later: the membership line joins under the record line', () => {
  const arrival = createReceiptArrival();
  const first = draw({ arrival, liveRecord: { text: RECORD_TEXT } });
  assert.deepEqual(first.lines, [[RECORD, 'live', RECORD_TEXT]]);
  assert.equal(first.liveDrawn, false);
  const second = draw({ arrival, record: { state: 'recorded', text: RECORD_TEXT }, live: { text: MEMBER_TEXT } });
  assert.deepEqual(second.lines, [[RECORD, 'recorded', RECORD_TEXT], [MEMBERSHIP_RECEIPT_TESTID, 'live', MEMBER_TEXT]]);
  assert.equal(second.liveDrawn, true);
  const third = draw({ arrival, record: { state: 'recorded', text: RECORD_TEXT }, stored: { text: MEMBER_TEXT }, live: { text: MEMBER_TEXT } });
  assert.deepEqual(third.lines.map(l => l[0]), [RECORD, MEMBERSHIP_RECEIPT_TESTID]);
  assert.equal(third.lines.length, 2, 'the stored line wins over the live one: never two lines of one fact');
  assert.equal(third.liveDrawn, false);
});

test('both known at the first draw (reopened conversation): the order is the one from before', () => {
  const both = draw({ arrival: createReceiptArrival(), record: { state: 'recorded', text: RECORD_TEXT }, stored: { text: MEMBER_TEXT } });
  assert.deepEqual(both.lines.map(l => l[0]), [RECORD, MEMBERSHIP_RECEIPT_TESTID]);
  const before = draw({ join: false, record: { state: 'recorded', text: RECORD_TEXT }, stored: { text: MEMBER_TEXT } });
  assert.deepEqual(both.shape, before.shape);
  assert.deepEqual(both.lines, before.lines);
});

test('only one fact: one line and nothing else; no fact: nothing is added', () => {
  const none = draw({ arrival: createReceiptArrival() });
  assert.equal(none.block, null);
  assert.deepEqual(none.shape, ['bubble', 'time']);
  const onlyRecord = draw({ arrival: createReceiptArrival(), record: { state: 'recorded', text: RECORD_TEXT } });
  assert.deepEqual(onlyRecord.lines, draw({ join: false, record: { state: 'recorded', text: RECORD_TEXT } }).lines, 'a record alone is exactly as before');
  const onlyMember = draw({ arrival: createReceiptArrival(), live: { text: MEMBER_TEXT } });
  assert.deepEqual(onlyMember.lines, [[MEMBERSHIP_RECEIPT_TESTID, 'live', MEMBER_TEXT]]);
  for (const live of [null, {}, { text: '' }, { text: 7 }]) assert.equal(draw({ arrival: createReceiptArrival(), live }).block, null, 'no text, no line');
  assert.deepEqual(joinReceiptNow(null, null, { el }), { block: null, liveDrawn: false });
  // a row put under the bubble before the loose line (the mention chips) stays between the bubble and the block
  const bubble = el('div', { name: 'bubble' }), mention = el('div', { name: 'mention' }), looseLine = el('div', { data: { testid: MEMBERSHIP_RECEIPT_TESTID } }, el('span', {}, MEMBER_TEXT));
  const mixed = el('div', {}, bubble, mention, looseLine, el('div', { name: 'time' }));
  joinReceiptNow(mixed, null, { el, after: bubble, answerId: 'a1' });
  assert.deepEqual(mixed.children.map(c => c.props.name ?? c.dataset.testid), ['bubble', 'mention', 'chat-receipts', 'time']);
  const kept = el('div', {});
  assert.deepEqual(joinReceiptNow(el('div', {}), kept, {}), { block: kept, liveDrawn: false }, 'without a way to draw the given block comes back');
});

test('undo lines: a taken-back record or a taken-back card change keeps the place its line had', () => {
  const arrival = createReceiptArrival();
  draw({ arrival, live: { text: MEMBER_TEXT } });
  draw({ arrival, stored: { text: MEMBER_TEXT }, record: { state: 'recorded', text: RECORD_TEXT } });
  const reverted = draw({ arrival, stored: { text: MEMBER_TEXT }, record: { state: 'reverted', text: 'record taken back' } });
  assert.deepEqual(reverted.lines, [[MEMBERSHIP_RECEIPT_TESTID, null, MEMBER_TEXT], [RECORD, 'reverted', 'record taken back']]);
  // a later turn that takes the card change back is another answer: its own key, its own order, the first answer is untouched
  const undoTurn = draw({ arrival, key: 'c1/a2', liveRecord: { text: RECORD_TEXT } });
  assert.deepEqual(undoTurn.lines.map(l => l[0]), [RECORD]);
  const undoDone = draw({ arrival, key: 'c1/a2', liveRecord: { text: RECORD_TEXT }, live: { text: 'card change taken back' } });
  assert.deepEqual(undoDone.lines, [[RECORD, 'live', RECORD_TEXT], [MEMBERSHIP_RECEIPT_TESTID, 'live', 'card change taken back']]);
  assert.deepEqual(draw({ arrival, stored: { text: MEMBER_TEXT }, record: { state: 'reverted', text: 'record taken back' } }).lines.map(l => l[0]), [MEMBERSHIP_RECEIPT_TESTID, RECORD]);
});

test('arrival order: first seen first, together keeps the given order, other lines of the block keep theirs, old answers are forgotten at the cap', () => {
  const arrival = createReceiptArrival({ cap: 2 });
  assert.deepEqual(arrival.order('k', ['b']), ['b']);
  assert.deepEqual(arrival.order('k', ['a', 'b', 'c']), ['b', 'a', 'c']);
  assert.deepEqual(arrival.order('k', ['c', 'a']), ['a', 'c']);
  assert.deepEqual(arrival.order('', ['x', 'y', 'x']), ['x', 'y'], 'no key: nothing is remembered');
  arrival.order('k2', ['a']); arrival.order('k3', ['a']);
  assert.deepEqual(arrival.order('k', ['a', 'b']), ['a', 'b'], 'the oldest answer was dropped');
  // a third kind in the block (another talk receipt) stays where it was
  const order = createReceiptArrival();
  const stack = el('div', {}, el('div', { name: 'bubble' }));
  const block = placeReceipts(stack, receiptLines({ liveMembrain: { text: RECORD_TEXT }, liveTalk: { text: 'setting' } }), { el, after: stack.firstChild, answerId: 'a1' });
  joinReceiptNow(stack, block, { el, after: stack.firstChild, answerId: 'a1', live: { text: MEMBER_TEXT }, arrival: order, key: 'c/a' });
  assert.deepEqual(block.children.map(c => c.dataset.testid), [RECORD, 'chat-settings-talk-receipt', MEMBERSHIP_RECEIPT_TESTID]);
});

test('receiptsOn: true only after the bridge listed automatic records for the conversation', async () => {
  const answer = body => ({ ok: true, status: 200, json: async () => body });
  let listed = true;
  const fetch = async url => (String(url).endsWith('.json') ? answer({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) })
    : listed ? answer({ receipts: [] }) : { ok: false, status: 404, json: async () => ({}) });
  const on = createMembrainController({ fetch });
  assert.equal(on.receiptsOn('c1'), false);
  await on.loadReceipts('c1');
  assert.equal(on.receiptsOn('c1'), true);
  assert.equal(on.receiptsOn('c2'), false, 'another conversation is not known yet');
  listed = false;
  const off = createMembrainController({ fetch });
  await off.loadReceipts('c1');
  assert.equal(off.receiptsOn('c1'), false, 'no receipts route (EGDESK_MEMBRAIN_AUTO off): never on');
  const down = createMembrainController({ fetch: async () => { throw new Error('down'); } });
  await down.loadReceipts('c1');
  assert.equal(down.receiptsOn('c1'), false, 'a bridge that did not answer: not on');
});

// ---- the surface: gates and off-identity ----
const SURFACE_REL = 'overlay/JS/eg-desk-surface.uc.js', MODULE_REL = 'overlay/resources/EGDeskMembrainOntology.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const surface = read(SURFACE_REL), moduleText = read(MODULE_REL);
const section = (text, begin, end) => { const a = text.indexOf(begin), b = text.indexOf(end); assert.ok(a >= 0 && b > a, begin); return text.slice(a, b + end.length); };
const JS_BEGIN = '// EGD-RCPTNOW-JS-BEGIN', JS_END = '// EGD-RCPTNOW-JS-END', M_BEGIN = '// EGD-RCPTNOW-BEGIN', M_END = '// EGD-RCPTNOW-END';

test('the surface joins only with both receipts on, in a DM, and when the bridge lists automatic records', () => {
  const js = section(surface, JS_BEGIN, JS_END);
  for (const gate of ["codex?.membrainOntologyUi !== true || codex.boardMembershipTalkUi !== true || !boardMembershipTalkChat) return receiptBlock", 'BoardThread.isBoardRoom(activeThread)) return receiptBlock', "receiptsOn(message.conversationId) !== true) return receiptBlock", 'catch { return receiptBlock; }']) assert.ok(js.includes(gate), gate);
  assert.ok(js.indexOf('receiptsOn(') < js.indexOf('joinReceiptNow('), 'every gate is passed before anything is drawn');
  assert.doesNotMatch(js, /setTimeout|requestAnimationFrame|fetch\(|classList|setAttribute|style\./, 'no timer, no request, no paint of its own');
  const hooks = surface.split('\n').filter(line => line.includes('receiptNowJoin(') && !js.includes(line));
  assert.equal(hooks.length, 1);
  assert.match(hooks[0], /^\s*if \(typeof receiptNowJoin === 'function'\) receiptBlock = receiptNowJoin\(\{/);
  // the end-of-conversation line of the same fact is skipped only when this draw placed it under the answer
  assert.ok(surface.includes("!boardMembershipTalkChat.receiptFor(memberTalkRoomId, run.answerId) && !membrainLiveDrawn.has(`membership/${memberTalkKey}`)) conversation.appendChild("));
  assert.ok(js.includes('if (joined.liveDrawn && liveKey) membrainLiveDrawn.add(`membership/${liveKey}`);'));
  // a line that came in this window fades in through the existing hook for live lines of the block (look on only)
  assert.ok(surface.includes(".egd-codex-receipts [data-state=\"live\"]')) talkFxEnter(liveLine"));
});

const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
test('off-identity: outside the marked ranges and the hook lines both files equal the base commit', t => {
  // Round n (Main, after merging): the lane's own commit against its base, not the merged tree (other lanes change these files too)
  const surface = gitFile('201f3402', SURFACE_REL), moduleText = gitFile('201f3402', MODULE_REL);
  if (surface === null || moduleText === null) return t.skip('lane commit not in this clone');
  const baseSurface = gitFile(BASE_COMMIT, SURFACE_REL), baseModule = gitFile(BASE_COMMIT, MODULE_REL);
  if (baseSurface === null || baseModule === null) return t.skip('base commit not in this clone');
  const strippedSurface = surface.replace('    ' + section(surface, JS_BEGIN, JS_END) + '\n', '')
    .split('\n').filter(line => !/^\s*if \(typeof receiptNowJoin === 'function'\)/.test(line)).join('\n')
    .replace(' && !membrainLiveDrawn.has(`membership/${memberTalkKey}`)) conversation.appendChild(', ') conversation.appendChild(');
  assert.equal(strippedSurface, baseSurface);
  const strippedModule = moduleText.replace(section(moduleText, M_BEGIN, M_END) + '\n\n', '')
    .replace(' slot.on = true; // lane RCPTNOW: the bridge lists automatic records for this conversation', '')
    .split('\n').filter(line => !line.includes('Lane RCPTNOW: true once the bridge has listed') && !/^\s*receiptsOn: conversationId =>/.test(line)).join('\n');
  assert.equal(strippedModule, baseModule);
});

test('added lines: no new visible words, no em dash, no personal path', t => {
  // Round p (Main, after merging): the lane's own commit, not the merged tree (later lanes add their own copy, each reported for approval)
  const surface = gitFile('201f3402', SURFACE_REL), moduleText = gitFile('201f3402', MODULE_REL);
  if (surface === null || moduleText === null) return t.skip('lane commit not in this clone');
  const baseSurface = gitFile(BASE_COMMIT, SURFACE_REL), baseModule = gitFile(BASE_COMMIT, MODULE_REL);
  if (baseSurface === null || baseModule === null) return t.skip('base commit not in this clone');
  const baseLines = new Set([...baseSurface.split('\n'), ...baseModule.split('\n')]);
  const added = [...surface.split('\n'), ...moduleText.split('\n')].filter(line => !baseLines.has(line));
  assert.ok(added.length > 10);
  for (const line of added) {
    assert.doesNotMatch(line, /\u2014|\/Users\//, line);
    if (!/^\s*(\/\/|\*|\/\*)/.test(line)) assert.doesNotMatch(line.replace(/\/\/.*$/, ''), /[\uAC00-\uD7A3]/, `no new Korean copy: ${line}`);
  }
});
