// Picking memos to group: Shift on the head of a card chooses it even where '해결' stands, and '해결' pressed by mistake is one ⌘Z away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const slice = (from, to) => {
  const start = surface.indexOf(from), end = surface.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `not found: ${from}`);
  return surface.slice(start, end);
};

test('Shift를 누른 채 카드 머리를 누르면 그 자리에 단추가 있어도 카드를 고른다', () => {
  const card = { id: 'memo-b', full: false };
  let press;
  const picked = new Function('window', 'HEADER_SELECTOR', 'cardOf', 'isCardFullscreen', 'selectedCards', 'state', 'CanvasLayout', `let shiftPick = null;
    ${slice('    // Shift on the head of a card is for choosing it', '    const viewBarHasFocus = ')}
    return next => { const was = shiftPick; shiftPick = next ?? null; return was; };`)(
    { addEventListener: (type, fn, capture) => { assert.deepEqual([type, capture], ['pointerdown', true]); press = fn; } }, '.egd-card-header', target => target.card, node => node.full,
    () => [{ id: 'memo-a' }], { activeEntityId: 'memo-a', canvasGroups: [] }, { expandCanvasGroupSelection: (_, ids) => ids });
  const head = { card };
  const on = (inHead, field = false) => ({ closest: selector => (selector.startsWith('input') ? (field ? {} : null) : inHead ? head : null) });
  const fire = (fields = {}) => { let kept = false; press({ target: on(true), button: 0, shiftKey: true, pointerId: 7, clientX: 4, clientY: 5, preventDefault: () => { kept = true; }, ...fields }); return [picked(), kept]; };
  assert.deepEqual(fire(), [{ card, pointerId: 7, ids: ['memo-a'], activeId: 'memo-a', pressed: ['memo-b'], x: 4, y: 5 }, true]);
  for (const other of [{ shiftKey: false }, { metaKey: true }, { altKey: true }, { button: 2 }, { isPrimary: false }, { target: on(false) }, { target: on(true, true) }]) assert.deepEqual(fire(other), [null, false]);
  card.full = true;
  assert.deepEqual(fire(), [null, false]);
  card.full = false;
  const title = { card: 'already taken by its title' };
  picked(title);
  assert.deepEqual(fire(), [title, false]);
});

test("'해결'은 ⌘Z 한 번에 풀리고 ⇧⌘Z로 다시 표시된다", () => {
  const history = CanvasLayout.createLayoutHistory();
  const root = { id: 'memo-a', isConnected: true, _memoRecord: { text: '전화로 확인', resolved: false, updatedAt: 1 } };
  const press = surface.match(/data: \{ testid: 'memo-resolve', noWindowDrag: 'true' \},\n\s+onclick: (\(ev\) => \{.*\}),\n/)?.[1];
  const api = new Function('state', 'document', 'MemoState', 'updateMemoRecord', 'root', `${slice("  // '끝난 일로 표시' and '다시 할 일로' are pressed", '  function applyMemoTextStep(')}
    return { press: ${press}, applyMemoResolvedStep };`)({ canvasLayoutHistory: history }, { getElementById: id => (id === root.id ? root : null) }, MemoState, (memo, next) => { memo._memoRecord = next; }, root);
  const run = verb => { const result = history[verb](() => null); return result.extra?.memoResolved ? api.applyMemoResolvedStep(result.extra.memoResolved) : result.status; };
  api.press({ stopPropagation() {} });
  assert.equal(root._memoRecord.resolved, true);
  assert.equal(run('undo'), true); assert.equal(root._memoRecord.resolved, false);
  assert.equal(run('redo'), true); assert.equal(root._memoRecord.resolved, true);
  api.press({ stopPropagation() {} });
  assert.equal(run('undo'), true); assert.equal(root._memoRecord.resolved, true, "'다시 열기' is taken back the same way");
  root._memoRecord = { ...root._memoRecord, resolved: false };
  assert.equal(run('undo'), 'stale', 'changed since by someone else: left as it is');
  assert.match(surface, /if \(result\?\.extra\?\.memoResolved\) return applyMemoResolvedStep\(result\.extra\.memoResolved\);/);
});
