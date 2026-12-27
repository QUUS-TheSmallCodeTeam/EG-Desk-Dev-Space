import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = source.indexOf('  function boardDoneNotice(message) {');
const doneNotice = source.slice(start, source.indexOf('\n  }\n', start) + 5);

// Runs the very statement the app runs, with a notice that is on the desk until something takes it away.
function shownAfter(from, scope, ms) {
  const at = source.indexOf(from);
  assert.ok(at > 0 && source.indexOf(from, at + 1) < 0, from);
  const lineStart = source.lastIndexOf('\n', at) + 1;
  const statement = source.slice(lineStart, source.indexOf('\n', at)).trim();
  let now = 0; const timers = new Map(); let id = 0;
  const notice = { isConnected: false, firstChild: null, contains: () => false, getBoundingClientRect: () => ({}), remove() { notice.isConnected = false; } };
  const boardNotice = text => { notice.isConnected = true; notice.firstChild = { text }; };
  const names = Object.keys(scope);
  new Function('boardNotice', 'document', 'setTimeout', 'clearTimeout', ...names, `${doneNotice}\n${statement}`)(
    boardNotice, { getElementById: () => notice, activeElement: null, defaultView: null }, (fn, wait) => { timers.set(++id, [now + wait, fn]); return id; }, key => timers.delete(key), ...names.map(name => scope[name]));
  assert.ok(notice.firstChild.text, 'the words are said');
  now = ms; for (const [key, [due, fn]] of [...timers]) if (due <= now) { timers.delete(key); fn(); }
  return notice.isConnected;
}

test('a notice that only reports something done or already so leaves by itself, as the others of its kind do', () => {
  for (const [from, scope] of [
    ['Notice(boardMade)', { boardMade: '보드 만들기는 되돌리지 않습니다. 한 번 더 누르면 그 앞일을 되돌립니다.' }],
    ["'선택한 창은 이미 겹침 없이", {}],
    ["(ThreadRouting.moveDoneText(", { ThreadRouting: { moveDoneText: () => '옮김' }, picked: { localMessageIds: [1] }, target: { title: 'A' } }],
    ['(remember ? `${site}은(는)', { remember: true, site: 'a.test' }],
    ['Notice(ProcedureView.COPY.runSent)', { ProcedureView: { COPY: { runSent: '보냄' } }, sent: { accepted: true } }],
    ["'브리프를 메모 카드로 저장했습니다.'", {}],
  ]) {
    assert.equal(shownAfter(from, scope, 1000), true, `${from} can be read first`);
    assert.equal(shownAfter(from, scope, 12000), false, from);
  }
});

test('a notice that something failed stays until it is closed', () => {
  assert.equal(shownAfter("'원본 대화방을 이 컴퓨터에서 찾지 못했습니다.'", {}, 60000), true);
});
