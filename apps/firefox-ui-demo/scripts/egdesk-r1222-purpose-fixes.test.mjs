import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as Memo from '../overlay/resources/EGDeskMemoState.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function source(name) {
  const start = surface.indexOf(`\n  function ${name}(`) + 1;
  assert.ok(start > 0, name);
  return surface.slice(start, surface.indexOf('\n  }\n', start) + 4);
}
const chart = { dataset: { deskWindowKind: 'widget' }, classList: { contains: () => false }, querySelector: () => ({ textContent: '업체별 견적' }) };
function badgeOf(memo, cards) {
  const badge = { textContent: '', title: '' };
  const root = { _memoRecord: memo, isConnected: true, dataset: {}, style: {}, querySelector: () => badge };
  const scope = { document: { getElementById: id => cards.get(id) || null }, MemoState: Memo, state: {},
    memoAnchorCandidates: () => [...cards.keys()].map(id => ({ id, rect: { x: 0, y: 0, width: 300, height: 200 } })) };
  Function(...Object.keys(scope), `${source('syncMemoCardPosition')}\nreturn syncMemoCardPosition;`)(...Object.values(scope))(root);
  return badge;
}

test('a memo tied to nothing says nothing: people read the old word as "cannot be moved"', () => {
  const cards = new Map([['chart', chart]]);
  const free = Memo.createMemoRecord({ id: 'memo-1', seq: 1, text: '납기 1주 차이', point: { x: 900, y: 900 }, target: null });
  assert.equal(badgeOf(free, cards).hidden, true);
  const linked = badgeOf(Memo.linkMemo(free, 'chart', '업체별 견적'), cards);
  assert.equal(linked.hidden, false, 'the name of the linked window is a fact and stays');
  assert.equal(linked.textContent, '→ 업체별 견적');
  const attached = Memo.createMemoRecord({ id: 'memo-2', seq: 2, text: '설치비', point: { x: 10, y: 10 }, target: { id: 'chart', label: '업체별 견적', rect: { x: 0, y: 0, width: 300, height: 200 } } });
  if (attached.anchor.kind === 'card') {
    assert.equal(badgeOf(attached, cards).hidden, false);
    const lost = badgeOf(attached, new Map());
    assert.equal(lost.textContent, '대상 없음');
    assert.equal(lost.hidden, true, 'a lost window is told once, by its name under the text of the memo');
    assert.match(source('syncMemoLinkUi'), /parts\.row\.hidden = anchorState !== 'missing' && !picking;[^]*`닫힘 · \$\{name\}`/);
  }
});

test('the page tells whether any board is open, so a card offers "보드에 넣기" only when a board can take it', () => {
  const body = source('syncAllDeskWindowBoardMetadata');
  const run = size => Function('document', 'deskWindowBoardIndex', 'syncDeskWindowBoardMetadata', `${body}; syncAllDeskWindowBoardMetadata(); return document.documentElement.dataset.egdOpenBoards;`)(
    { documentElement: { dataset: {} }, querySelectorAll: () => [] }, () => ({ owners: new Map(), projections: new Map(Array.from({ length: size }, (_, i) => [i, {}])) }), () => {});
  assert.equal(run(0), '0');
  assert.equal(run(2), '1');
});

test('a tool pressed with the pointer keeps the focus without the keyboard ring; a key press keeps the ring', () => {
  const at = surface.indexOf('    const makeToolBtn = (');
  const body = surface.slice(at, surface.indexOf('\n    }, ', at));
  const build = Function('el', 'syncBarState', `${body}\n    }); return makeToolBtn;`)((name, attrs) => attrs, () => {});
  const press = detail => { const seen = []; build({ id: 'frame', onclick() {} }).onclick({ detail, stopPropagation() {}, currentTarget: { focus: options => seen.push(options?.focusVisible) } }); return seen; };
  assert.deepEqual(press(1), [false]);
  assert.deepEqual(press(0), [undefined]);
});
