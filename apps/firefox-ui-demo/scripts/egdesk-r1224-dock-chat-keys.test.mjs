// The Chat button of the bottom bar opens the conversation to be written in: what is typed right after the press is the message.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const from = source.indexOf("state.codex.hudView = 'conversation';\n                const chatCard = spawnCodexChatCard();");
const body = source.slice(from, source.indexOf("} else if (kind === 'right'", from)).replace(/\}\s*$/, '');

const press = ({ gliding = false, composer = true, folded = false } = {}) => {
  const steps = [], input = { focus: options => steps.push(['keys', options]) };
  const card = { classList: { contains: name => name === 'egd-card-collapsed' && folded }, _deskWindowShell: { setCollapsed: next => { folded = next; steps.push(['fold', next]); } }, querySelector: selector => { assert.equal(selector, '.egd-codex-input:not([disabled])'); return composer ? input : null; } };
  const state = { codex: { activeThreadId: 'room' }, codexBridge: { selectThread: id => steps.push(['room', id]) }, focusChatDockIfCompact: () => { steps.push(['camera']); return gliding; } };
  new Function('state', 'spawnCodexChatCard', body)(state, () => card);
  return steps;
};

test('the keys are in the composer as soon as the Chat is open, whether or not the Desk still moves to it', () => {
  assert.ok(from > 0);
  for (const gliding of [false, true]) assert.deepEqual(press({ gliding }), [['room', 'room'], ['camera'], ['keys', { preventScroll: true }]]);
});

test('a Chat that cannot be written in is only opened', () => {
  assert.deepEqual(press({ composer: false }), [['room', 'room'], ['camera']]);
});

test('a folded Chat is opened before the keys go to it', () => {
  assert.deepEqual(press({ folded: true }), [['fold', false], ['room', 'room'], ['camera'], ['keys', { preventScroll: true }]]);
});

test('only a finished, closed conversation yields the first view to a question in another room', () => {
  const start = source.indexOf('  function otherRoomWaiting() {');
  const end = source.indexOf('\n  }', start);
  assert.ok(start > 0 && end > start);
  const choose = new Function('state', 'pictureLookOn', 'writtenChatCard', 'getActiveCodexThread', 'getCodexThreadDraft',
    'codexThreadDoing', 'talksAtWork', source.slice(start, end + 4) + '\nreturn otherRoomWaiting()');
  const check = ({ pictures = true, open = false, thread = {}, draft = '', doing = null, id = 'other', waits = 'question' } = {}) =>
    choose({ codex: {} }, () => pictures, () => open, () => ({ id: 'last', messages: [{}], ...thread }),
      () => draft, () => doing, () => [{ run: { localThreadId: id }, waits }]);
  assert.equal(check(), true);
  assert.equal(check({ waits: 'approval' }), true);
  for (const keep of [{ pictures: false }, { open: true }, { draft: '쓰는 중' }, { doing: { waits: true } }, { id: 'last' },
    { thread: { messages: [] } }, { thread: { inputSources: [{}] } }, { thread: { briefingInputs: [{}] } }, { waits: false }]) {
    assert.equal(check(keep), false, JSON.stringify(keep));
  }
});
