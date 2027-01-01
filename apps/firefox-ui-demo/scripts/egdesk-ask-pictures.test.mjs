// A question about the Desk shows what an answer makes of it; where nothing on the Desk changes, the question stays in words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createAskPictures, papersAfter } from '../overlay/resources/EGDeskAskPictures.sys.mjs';
import { boardMiniModel, papersFrame, papersOfBody } from '../overlay/resources/EGDeskBoardMini.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (start, end) => { const i = surface.indexOf(start), j = surface.indexOf(end, i); assert.ok(i >= 0 && j > i, start); return surface.slice(i, j); };
const box = (x, y, width = 240, height = 160) => ({ x, y, width, height });
const paper = (id, rect, z = 1) => ({ id, card: id, kind: 'memo', ...rect, z, title: 0, rows: [], bars: [], picture: null });
const memo = (id, rect, text = id) => ({ id, type: 'memo', geometry: { ...rect, zIndex: 1 }, runtimeState: { text } });

// Only what the questions touch: a tree of nodes, and the pictures as the models they were drawn from.
const node = tag => ({ tag, kids: [], dataset: {}, said: {}, setAttribute(name, value) { this.said[name] = value; }, append(...more) { this.kids.push(...more); } });
const document = { createElement: node };
const mini = { boardMiniModel, papersFrame, papersOfBody, drawBoardMini: (_document, model) => model };
const words = pair => pair.said['aria-label'];
const sides = pair => pair.kids.map(figure => ({ words: figure.kids[1].textContent, papers: figure.kids[0].papers }));

test('a tidying moves, raises and folds papers in the picture, and leaves the ones it was given alone', () => {
  const papers = [paper('stays', box(0, 0)), paper('moves', box(300, 0)), paper('raised', box(600, 0)), paper('folds', box(900, 0)), paper('settles', box(1200, 0))], before = structuredClone(papers);
  const { papers: after, changed } = papersAfter(papers, { targets: [{ id: 'moves', rect: box(300, 400, 200, 150) }, { id: 'raised', rect: box(600, 0), z: 9 }, { id: 'settles', rect: box(1200.4, 0) }], collapse: [{ id: 'folds', value: true }, { id: 'stays', value: false }] });
  assert.deepEqual([...changed], [['moves', 'moved'], ['raised', 'raised'], ['folds', 'folded']], 'less than a pixel is no move');
  assert.deepEqual([after[1].y, after[1].width, after[2].z, after[3].width, after[3].height], [400, 200, 9, 96, 96]);
  assert.deepEqual(papers, before);
  assert.deepEqual([papersAfter(papers, null).changed.size, papersAfter(papers, { targets: [] }).changed.size], [0, 0]);
});

test('the tidying panel shows the part of the Desk the window shows, now and after it', () => {
  const lying = [paper('near', box(100, 100)), paper('beside', box(400, 100)), paper('far', box(5000, 100))];
  const asks = createAskPictures({ document, mini, deskPapers: () => lying }), world = box(0, 0, 1000, 700);
  const kept = asks.tidying({ world, plan: { targets: [{ id: 'near', rect: box(100, 400) }] } });
  assert.deepEqual(sides(kept).map(side => [side.words, side.papers.map(one => one.card)]), [['지금', ['near', 'beside']], ['적용한 뒤', ['near', 'beside']]]);
  assert.deepEqual([words(kept), kept.dataset.differs], ['지금, 적용한 뒤: 자리가 바뀌는 카드 1개', '1']);
  const [first, second] = sides(kept).map(side => side.papers.find(one => one.card === 'beside')), place = ({ x, y, w, h }) => [x, y, w, h];
  assert.deepEqual(place(first), place(second), 'what stays lies at the same place in both');
  const out = asks.tidying({ world, plan: { targets: [{ id: 'near', rect: box(1500, 100) }] } });
  assert.deepEqual(sides(out).map(side => side.papers.length), [2, 2], 'a card that goes out of the window is still seen in the picture');
  const looks = asks.tidying({ world, plan: { targets: [], framing: box(4800, 0, 1000, 700) } });
  assert.deepEqual(sides(looks).map(side => side.papers.map(one => one.card)), [['near', 'beside'], ['far']]);
  assert.equal(words(looks), '지금, 적용한 뒤: 카드는 그대로 두고 보는 자리만 바뀝니다');
  assert.equal(looks.dataset.differs, undefined, 'nothing is drawn faint when nothing changes');
  assert.deepEqual([asks.tidying(null), asks.tidying({ world, plan: null }), asks.tidying({ plan: {} })], [null, null, null]);
});

test('closing, a newer version and the bin show the Board they speak of', () => {
  const board = { id: 'region', boardId: 'move', members: [{ sourceId: 'a', viewId: 'card-a' }, { sourceId: 'b', viewId: 'card-b' }] };
  const mine = { cards: [memo('a', box(0, 200)), memo('b', box(300, 0))] }, last = { cards: [memo('a', box(0, 0)), memo('b', box(300, 0)), memo('gone', box(600, 0))] }, saved = { move: last, kept: last };
  let on = true;
  const asks = createAskPictures({ document, mini, deskPapers: () => [], projections: () => ({ region: board }), now: () => mine, saved: id => saved[id] || null, on: () => on });
  const closing = asks.unsaved('region');
  assert.deepEqual(sides(closing).map(side => [side.words, side.papers.map(one => one.card)]), [['지금', ['card-a', 'card-b']], ['저장된 모습', ['card-a', 'card-b', 'saved:gone']]], 'a paper goes by the card it is on the Desk');
  assert.equal(words(closing), '지금, 저장된 모습: 저장된 모습에만 있는 것 1개 · 옮긴 것 1개');
  assert.equal(words(asks.newer('move', mine, { cards: [memo('a', box(0, 200)), memo('b', box(300, 0), 'other')] }, '최신 버전 7')), '내 것, 최신 버전 7: 내용이 다른 것 1개');
  assert.equal(asks.newer('move', null, last, '최신 버전 7'), null);
  assert.deepEqual([asks.board('move').kids[0].papers.length, asks.board('kept').kids[0].papers.length, asks.board('unknown')], [2, 3, null], 'an open Board as it lies now, a closed one as it was saved');
  on = false;
  assert.deepEqual([asks.tidying({ world: box(0, 0), plan: {} }), asks.unsaved('region'), asks.newer('move', mine, last, ''), asks.board('move')], [null, null, null, null]);
});

test('only questions about the Desk ask for a picture; a command, a network access and a plan do not', () => {
  assert.deepEqual([...surface.matchAll(/askPicture\('([a-z]+)'/g)].map(found => found[1]).sort(), ['board', 'newer', 'tidying', 'unsaved']);
  const asked = [];
  const askPicture = new Function('AskPictures', 'BoardMini', 'console', 'TAG', 'document', 'pictureLookOn', 'boardMinis', 'state', 'serializeAgendaSnapshot', 'coerceAgendaStore',
    `${between('  let askPicturesMade = null;', '  // What the chosen row of the search leads to')} return askPicture;`)(
    { createAskPictures: () => ({ board: id => { asked.push(id); throw Error('no picture'); } }) }, {}, { warn() {} }, '', {}, () => true, () => null, {}, () => null, () => ({}));
  assert.deepEqual([askPicture('board', 'move'), asked], [null, ['move']], 'a drawing that fails leaves the question as it was');
});

test('the files a yes would touch lead to their cards, and only when they lie open', () => {
  const card = (id, held) => ({ id, ...held }), open = path => ({ _fileView: { openFilePath: () => path } }), cards = [card('one', open('/desk/a.md')), card('two', open('/desk/b.md')), card('three', open('/desk/c.md')), card('memo', {}), card('folder', open(null))];
  const lead = new Function('document', `${between('  const fileOfCard = card =>', '  // The card that shows a room,')} return approvalFileCards;`)({ querySelectorAll: () => cards });
  assert.equal(lead({ changes: [{ path: '/desk/a.md' }, { path: '/desk/old.md', movePath: '/desk/c.md' }] }), 'card:one card:three');
  assert.deepEqual([lead({ paths: ['/desk/b.md'] }), lead({ changes: [{ path: '/desk/unknown.md' }] }), lead({})], ['card:two', '', '']);
  cards.push(card('korean', open('/desk/견적 세 곳.xlsx'.normalize('NFD'))));
  assert.deepEqual([lead({ paths: ['/desk/견적 세 곳.xlsx'] }), lead({ changes: [null, { path: 7 }] })], ['card:korean', ''], 'a name whose letters the disk gives taken apart is the same name');
});
