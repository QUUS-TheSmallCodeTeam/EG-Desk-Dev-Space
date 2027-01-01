import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function editor(value = '') {
  const start = source.indexOf('  function bindMemoTextHistory(');
  assert.notEqual(start, -1, 'the memo body binds its own edit history');
  const end = source.indexOf('\n  function spawnMemoCard(', start);
  const bind = Function(`${source.slice(start, end)}\nreturn bindMemoTextHistory;`)();
  const input = new EventTarget();
  let controller;
  input.controllers = { insertControllerAt(index, candidate) { assert.equal(index, 0); controller = candidate; } };
  input.value = value;
  input.setSelectionRange = (from, to, direction = 'none') => {
    Object.assign(input, { selectionStart: from, selectionEnd: to, selectionDirection: direction });
  };
  input.setSelectionRange(value.length, value.length);
  const send = (type, fields) => {
    const event = Object.assign(new Event(type, { cancelable: true }), fields);
    input.dispatchEvent(event);
    return event;
  };
  const saved = [];
  const availability = [];
  let time = 0;
  const commands = bind(input, () => saved.push(input.value), () => time, () => availability.push(controller.isCommandEnabled('cmd_undo')));
  return {
    input, saved, send, controller, commands, availability,
    wait: ms => { time += ms; },
    edit(text, inputType = 'insertText', fields = {}) {
      if (send('beforeinput', { inputType, data: text, ...fields }).defaultPrevented) return;
      const { value, selectionStart: from, selectionEnd: to } = input;
      input.value = value.slice(0, from) + text + value.slice(to);
      input.setSelectionRange(from + text.length, from + text.length);
      send('input', { inputType, data: text, ...fields });
    },
    undo: fields => send('keydown', { key: 'z', metaKey: true, ...fields }),
  };
}

test('memo undo keeps the prior line and makes a pause a new editing step', () => {
  const memo = editor();
  memo.edit('시연 준비');
  memo.edit('\n', 'insertLineBreak');
  memo.edit('견본 ');
  memo.edit('상자 세 개');
  memo.undo();
  assert.equal(memo.input.value, '시연 준비\n');
  assert.equal(memo.input.selectionStart, '시연 준비\n'.length);
  assert.deepEqual(memo.saved, ['시연 준비\n'], 'undo goes through the normal memo change callback');
  memo.undo({ shiftKey: true });
  assert.equal(memo.input.value, '시연 준비\n견본 상자 세 개');
  memo.wait(1000);
  memo.edit(' 챙기기');
  memo.undo();
  assert.equal(memo.input.value, '시연 준비\n견본 상자 세 개');
  memo.edit(' 포장');
  memo.undo({ shiftKey: true });
  assert.equal(memo.input.value, '시연 준비\n견본 상자 세 개 포장', 'a new edit discards the old redo branch');
});

test('the memo action uses the same command and selection as the keyboard and Edit menu', () => {
  const memo = editor('첫 줄\n');
  memo.edit('틀린 시간');
  assert.equal(memo.availability.at(-1), true, 'the first recorded edit makes the action available');
  memo.send('compositionstart');
  assert.equal(memo.availability.at(-1), false);
  memo.commands.doCommand('cmd_undo');
  assert.equal(memo.input.value, '첫 줄\n틀린 시간');
  memo.send('compositionend');
  memo.commands.doCommand('cmd_undo');
  assert.equal(memo.input.value, '첫 줄\n');
  assert.equal(memo.input.selectionStart, '첫 줄\n'.length);
  assert.equal(memo.availability.at(-1), false, 'there are no earlier changes to offer');
});

test('the focused memo exposes grouped undo and redo through the Firefox Edit commands', () => {
  const memo = editor();
  const { controller } = memo;
  assert.equal(controller.supportsCommand('cmd_cut'), false);
  assert.equal(controller.isCommandEnabled('cmd_undo'), false);
  memo.edit('시연 준비');
  memo.edit('\n', 'insertLineBreak');
  memo.edit('견본 상자 세 개');
  assert.equal(controller.isCommandEnabled('cmd_undo'), true);
  controller.doCommand('cmd_undo');
  assert.equal(memo.input.value, '시연 준비\n');
  assert.equal(controller.isCommandEnabled('cmd_redo'), true);
  controller.doCommand('cmd_redo');
  assert.equal(memo.input.value, '시연 준비\n견본 상자 세 개');
  memo.send('compositionstart');
  assert.equal(controller.isCommandEnabled('cmd_undo'), false);
});

test('memo undo preserves composition and restores the text and selection replaced by it', () => {
  const memo = editor('시연 준비\n견본');
  const start = '시연 준비\n'.length;
  memo.input.setSelectionRange(start, memo.input.value.length, 'backward');
  memo.send('compositionstart');
  memo.edit('ㅎ', 'insertCompositionText', { isComposing: true });
  assert.equal(memo.undo({ keyCode: 229 }).defaultPrevented, false);
  assert.equal(memo.undo().defaultPrevented, false);
  memo.input.setSelectionRange(start, memo.input.value.length);
  memo.edit('한', 'insertCompositionText', { isComposing: true });
  memo.send('compositionend');
  assert.equal(memo.input.value, '시연 준비\n한');
  assert.equal(memo.undo().defaultPrevented, true);
  assert.equal(memo.input.value, '시연 준비\n견본');
  assert.deepEqual([memo.input.selectionStart, memo.input.selectionEnd, memo.input.selectionDirection], [start, start + 2, 'backward']);
  memo.undo({ shiftKey: true });
  assert.equal(memo.input.value, '시연 준비\n한');
});
