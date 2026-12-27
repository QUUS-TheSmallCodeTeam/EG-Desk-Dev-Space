// A permission answered with the keyboard: the keys go on to the next one, where a second press allows nothing, or back to the words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const cut = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a > 0 && b > a, from); return src.slice(a, b); };

// `asks`: the permissions drawn after the press, each open or already answered. The end of a redraw, from the production source.
function redraw(asks, { key = 'approval-ask-a1-accept', byKeys = true, focused = null, room = false, input = { value: '초안' } } = {}) {
  const document = { activeElement: focused }, seen = [];
  const node = (name, props) => ({ name, dataset: {}, focus() { document.activeElement = this; }, scrollIntoView() { seen.push(name); }, ...props });
  const bubbles = asks.map(ask => node(ask.id, { dataset: { [ask.held ? 'askId' : 'approvalId']: ask.id }, querySelector: selector => { assert.match(selector, /:not\(\[disabled\]\)/); return ask.open ? {} : null; } }));
  const composer = input && node('composer', { ...input, setSelectionRange: (...at) => { composer.caret = at; } });
  const body = { contains: item => !!item, querySelectorAll: selector => selector === '.egd-codex-approval-ask' ? bubbles : [] };
  const focusState = key && { key, byKeys };
  new Function('document', 'body', 'focusState', 'newInput', 'focusOpenedRoom', 'taskAnswerReveal',
    `${cut('  function restoreChatFocus(', '  // A replacement textarea starts at zero')}\n{ {${cut('      } else restoreChatFocus(body, focusState);', '      // Back from a room, the list has the keys').replace('} else', '}')} }`)(
    document, body, focusState, composer, room, { afterRender() {} });
  return { at: document.activeElement, seen, composer };
}

test('the next permission takes the keys as a whole, not a button of it, and it is brought into view once', () => {
  const next = redraw([{ id: 'a1' }, { id: 'a2', open: true }, { id: 'a3', open: true }]);
  assert.equal(next.at.name, 'a2');
  assert.equal(next.at.tabIndex, -1, 'the bubble itself: Enter or Space there allows nothing');
  assert.deepEqual(next.seen, ['a2']);
  const again = redraw([{ id: 'a2', open: true }, { id: 'a3', open: true }], { key: next.at.dataset.focusKey });
  assert.deepEqual([again.at.name, again.seen], ['a2', []], 'drawn again, the keys stay there and the talk does not jump');
  assert.equal(redraw([{ id: 'h1', held: true, open: true }], { key: 'held-ask-h0-decline' }).at.dataset.focusKey, 'approval-ask-h1');
});

test('with none left the keys go to the end of the words', () => {
  const last = redraw([{ id: 'a1' }]);
  assert.equal(last.at.name, 'composer');
  assert.deepEqual(last.composer.caret, [2, 2]);
  assert.equal(redraw([], { input: null }).at, null);
  assert.equal(redraw([], { input: { value: '', disabled: true } }).at, null);
});

test('a press of the mouse, another control and a room just opened move nothing', () => {
  assert.equal(redraw([{ id: 'a2', open: true }], { byKeys: false }).at, null);
  assert.equal(redraw([{ id: 'a2', open: true }], { key: 'room-r1' }).at, null);
  assert.equal(redraw([{ id: 'a2', open: true }], { key: null }).at, null);
  assert.equal(redraw([{ id: 'a2', open: true }], { room: true }).at, null);
  const held = { name: 'button' };
  assert.equal(redraw([{ id: 'a2', open: true }], { focused: held }).at, held, 'the keys already have a place');
  assert.match(src, /if \(focusState\) focusState\.byKeys = document\.activeElement\.matches\?\.\(':focus-visible'\) === true;/);
  assert.match(css, /\.egd-codex-approval-ask:focus-visible \{[^}]*outline: var\(--egd-focus-outline\);/);
});
