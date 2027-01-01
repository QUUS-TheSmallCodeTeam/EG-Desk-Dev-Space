// A memo left in the middle of the words goes on at its cursor when its head is pressed; one whose writing is over is taken in hand like any card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoReturn } from '../overlay/resources/EGDeskMemoReturn.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function memo() {
  const document = { activeElement: null }, name = { hidden: true, dataset: {} };
  const heard = [];
  const field = { ownerDocument: document, isConnected: true, scrollTop: 0, boxes: [{}], selectionStart: 6,
    addEventListener: (type, fn) => heard.push([type, fn]), getClientRects: () => field.boxes,
    focus(options) { field.asked = options; document.activeElement = field; for (const [type, fn] of heard) if (type === 'focus') fn(); } };
  const card = { dataset: {}, contains: node => node === field, querySelector: query => (query === '.egd-card-far-name' ? name : null) };
  const memoReturn = createMemoReturn(card, field);
  // What the window does as the cursor goes elsewhere: the words are drawn from their top again.
  const lookAway = (top = 48) => { field.scrollTop = top; document.activeElement = null; memoReturn.leave(); field.scrollTop = 0; };
  return { ...memoReturn, document, field, card, name, lookAway };
}

test('the cursor is back in the words, as far down as they were, and the Desk does not move for it', () => {
  const m = memo();
  m.field.focus(); m.lookAway(48);
  assert.equal(m.back({ id: 'a page' }), true);
  assert.equal(m.document.activeElement, m.field);
  assert.deepEqual([m.field.scrollTop, m.field.selectionStart, m.field.asked], [48, 6, { preventScroll: true }]);
});

test('one more press while the cursor is in the words is for the card', () => {
  const m = memo();
  m.field.focus(); m.lookAway(); assert.equal(m.back(), true);
  assert.equal(m.back(m.field), false);
  m.lookAway(); assert.equal(m.back(m.field), false, 'the cursor was in the words as the hand went down');
});

test('a memo nobody was writing in, or whose writing is over, is taken in hand and nothing else', () => {
  const never = memo(); assert.equal(never.back(), false);
  const over = memo(); over.field.focus(); over.lookAway(); over.putDown(); assert.equal(over.back(), false);
  const done = memo(); done.field.focus(); done.lookAway(); done.card.dataset.memoResolved = 'true'; assert.equal(done.back(), false);
  for (const m of [never, over, done]) assert.equal(m.document.activeElement, null);
});

test('words that cannot be read or written now keep the cursor out', () => {
  for (const change of [m => { m.name.hidden = false; }, m => { m.field.boxes = []; }, m => { m.field.isConnected = false; }, m => { m.field.readOnly = true; }]) {
    const m = memo(); m.field.focus(); m.lookAway(); change(m);
    assert.equal(m.back(), false); assert.equal(m.document.activeElement, null);
  }
  const near = memo(); near.name.hidden = false; near.name.dataset.near = 'true'; near.field.focus(); near.lookAway();
  assert.equal(near.back(), true, 'a name that only stands ready is not in the way');
});

test('a press on the bare paper puts the cursor at the end of the words, on any memo', () => {
  const written = () => { const m = memo(); Object.assign(m.field, { value: '견본 상자\n열 개', scrollHeight: 90, setSelectionRange: (...place) => { m.field.place = place; } }); return m; };
  const never = written(), done = written(), writing = written(), ended = [];
  done.card.dataset.memoResolved = 'true';
  writing.field.focus(); writing.field.editor = { forceCompositionEnd: () => ended.push(writing.field.place) };
  for (const m of [never, done, writing]) {
    assert.equal(m.atEnd(), true);
    assert.equal(m.document.activeElement, m.field);
    assert.deepEqual([m.field.place, m.field.scrollTop, m.field.asked], [[9, 9], 90, { preventScroll: true }]);
  }
  assert.deepEqual(ended, [undefined], 'a syllable still being put together is finished where it stands, before the cursor moves');
  for (const change of [m => { m.field.boxes = []; }, m => { m.field.isConnected = false; }, m => { m.field.readOnly = true; }]) {
    const m = written(); change(m);
    assert.equal(m.atEnd(), false); assert.equal(m.document.activeElement, null);
  }
});

test('the bare paper is what lies around the words: no button, no field, no edge around the replies, and no press that is for the Desk', () => {
  const from = source.indexOf("    const paper = el('div', { class: 'egd-memo-body' }"), until = source.indexOf("    shell.slots.content.appendChild(el('div', { class: 'egd-memo-detail' }", from);
  assert.ok(from > 0 && until > from);
  const press = (at, event = {}, { expanded = false, tool = 'select', takes = true } = {}) => {
    const heard = {}, node = () => ({ appendChild() {}, addEventListener: (type, run) => { heard[type] = run; } });
    const [content, textarea, editorTools, saveNotice, status, undoButton, resolveButton] = Array.from({ length: 7 }, node), body = node();
    let asked = 0, kept = false;
    const root = { _memoRecord: { expanded }, _memoMissing: {}, _memoReturn: { atEnd: () => { asked += 1; return takes; } } };
    new Function('el', 'textarea', 'editorTools', 'saveNotice', 'status', 'root', 'shell', 'state', source.slice(from, until))(() => body, textarea, editorTools, saveNotice, status, root, { slots: { content } }, { activeTool: tool });
    heard.mousedown({ button: 0, target: { content, body, textarea, editorTools, saveNotice, status, undoButton, resolveButton }[at], preventDefault: () => { kept = true; }, ...event });
    return [asked, kept];
  };
  for (const at of ['content', 'body', 'editorTools', 'saveNotice']) assert.deepEqual(press(at), [1, true], at);
  for (const at of ['textarea', 'resolveButton', 'undoButton', 'status']) assert.deepEqual(press(at), [0, false], `${at} keeps what a press on it does`);
  assert.deepEqual([press('body', {}, { expanded: true }), press('content', {}, { expanded: true })], [[1, true], [0, false]], 'an open memo');
  for (const event of [{ button: 2 }, { shiftKey: true }, { metaKey: true }, { ctrlKey: true }, { altKey: true }]) assert.deepEqual(press('body', event), [0, false], JSON.stringify(event));
  assert.deepEqual(press('body', {}, { tool: 'highlight' }), [0, false], 'a tool in the hand');
  assert.deepEqual(press('body', {}, { takes: false }), [1, false], 'where the words cannot be written the press is what it was');
});

test('the Desk tells the memo when the words are left, when the writing is over, and when its head was pressed', () => {
  const from = source.indexOf('if (ev?.relatedTarget === undoButton) return;'), blur = source.slice(from, source.indexOf('textarea.value = memo.text;', from));
  assert.ok(blur.indexOf('_memoReturn?.leave()') > 0 && blur.indexOf('_memoReturn?.leave()') < blur.indexOf('textarea.scrollTop = 0'), 'before the words are drawn from their top');
  assert.match(source, /title\.focus\(\{ preventScroll: true \}\);\s*if \(document\.activeElement === title\) \{\s*root\._memoReturn\?\.putDown\(\);/, 'Escape');
  assert.match(source, /if \(!ended\.node\) for \(const memo of document\.querySelectorAll\('\.egd-memo-card'\)\) memo\._memoReturn\?\.putDown\(\);/, 'the bare Desk');
  assert.match(source, /ev\.shiftKey \|\| ev\.metaKey \|\| ev\.ctrlKey \|\| !ended\.node\._memoReturn\?\.back\(ended\.field\)\) waitInWords\(ended\.node, ended\.field\);/, 'the head');
});
