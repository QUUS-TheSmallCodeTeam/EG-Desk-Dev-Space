// The list of conversations: which shape a room has, which cards it works with, and that the Desk asks for both.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { roomCards, roomShape, sentCards } from '../overlay/resources/EGDeskTalkRooms.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

test('a room has the shape of what goes on in it, and one nobody knows about lies quiet', () => {
  assert.equal(roomShape(null), 'quiet');
  assert.equal(roomShape({ word: '답변 작성 중', waits: false }), 'working');
  assert.equal(roomShape({ word: '중지하는 중', waits: false }), 'working');
  assert.equal(roomShape({ word: '승인 대기', waits: true }), 'mine');
  assert.equal(roomShape({ word: '답변 대기', waits: true }, true), 'mine', 'what waits for the person comes first');
  assert.equal(roomShape({ word: '작업 실패', waits: false }, true), 'failed');
});

test('a room is joined to the cards it works with and to no other', () => {
  const cards = [
    { id: 'attached' }, { id: 'given', path: '/desk/list.xlsx' }, { id: 'written', path: '/desk/reply.md' }, { id: 'stranger', path: '/desk/other.md' },
    { id: 'answer', _resultRecord: { source: { conversationId: 'talk-1', threadId: 'elsewhere' } } }, { id: 'answer-by-room', _resultRecord: { source: { threadId: 'r1' } } },
    { id: 'other-answer', _resultRecord: { source: { conversationId: 'talk-2', threadId: 'r1' } } }, { id: 'evidence', _inputReference: { conversationId: 'talk-1' } }, { id: 'bare', _resultRecord: { source: {} } },
  ];
  const room = { id: 'r1', conversationId: 'talk-1', inputSources: [{ sourceRef: { viewId: 'attached' } }, null], briefingInputs: [{ sourceRef: { path: '/desk/list.xlsx' } }],
    messages: [{ artifacts: [{ target: { path: '/desk/reply.md' } }] }, {}, null] };
  const joined = thread => roomCards(thread, cards, card => card.path).map(card => card.id);
  assert.deepEqual(joined(room), ['attached', 'given', 'written', 'answer', 'answer-by-room', 'evidence']);
  assert.deepEqual(joined({ id: 'new' }), [], 'a room that has no conversation yet is not joined to a card without one');
  assert.deepEqual(joined(null), []);
});

test('a card on the Desk knows the room it shows, whether an answer is being made there, and the page that is worked in', () => {
  const start = surface.indexOf('  const talkRoomLost = '), end = surface.indexOf('  // A room of the list: its sheet says what goes on there', start), from = surface.indexOf('  function talkRoomCards(roomId)'), to = surface.indexOf('  function boardRailChip(row)', from);
  assert.ok(start > 0 && end > start && from > end && to > from);
  const card = (id, kind, more = {}) => ({ id, classList: { contains: name => name === kind }, ...more }), nodes = [card('talk', 'egd-chat-card', { room: { id: 'r1', view: 'conversation' } }), card('list', 'egd-chat-card', { room: { id: 'r1', view: 'list' } }), card('page', 'egd-browser-card')];
  const rooms = { r1: { id: 'r1', boardId: 'move', doing: { word: '답변 작성 중', waits: false }, runs: [{ busy: true }] } }, inHand = { cardId: 'page' };
  const { talkRoomAtWork, talkOfCard, talkRoomCards } = new Function('TalkRooms', 'codexThreadDoing', 'codexRuns', 'codexRunDoing', 'chatCardRoom', 'getCodexThreadById', 'state', 'BoardAgents', 'chatCardShowing', 'codexThreadWorkScreen', 'fileOfCard', 'document',
    `${surface.slice(start, end)}${surface.slice(from, to)} return { talkRoomAtWork, talkOfCard, talkRoomCards };`)({ roomShape, roomCards: () => [nodes[2], nodes[0]] }, thread => thread.doing, thread => thread.runs, run => run.busy, node => node.room, (_codex, id) => rooms[id] || null, {},
    { threadBoardId: thread => thread.boardId }, () => nodes[0], () => inHand, () => null, { getElementById: id => nodes.find(node => node.id === id) || null, querySelectorAll: () => nodes });
  assert.deepEqual([talkOfCard(nodes[0]).id, talkOfCard(nodes[0]).boardId, talkOfCard(nodes[1]), talkOfCard(nodes[2])], ['r1', 'move', null, null], 'a card that shows its list, and any other card, is no conversation');
  assert.deepEqual(talkRoomCards('r1').map(node => node.id), ['talk', 'page'], 'the page in hand counts once, also when the room was given it');
  assert.equal(talkRoomAtWork(rooms.r1), true);
  for (const [doing, runs] of [[null, []], [{ word: '답변 대기', waits: true }, [{ busy: true }]], [{ word: '작업 실패', waits: false }, [{ busy: false }]]]) assert.equal(talkRoomAtWork({ doing, runs }), false, doing?.word);
  assert.equal(talkRoomAtWork(null), false);
  assert.match(surface, /for \(const card of chatCardsOnDesk\(\)\) card\.toggleAttribute\('data-egd-at-work', talkRoomAtWork\(talkOfCard\(card\)\?\.thread\)\);\n\s+boardsAtWork = /, 'it is told each time the Boards are, before nothing else changed is found');
});

test('what went with a message stays joined to its room after it is sent, as long as the card still shows it', () => {
  const page = (id, uri) => ({ id, _browserState: { uri } }), file = (id, fileId) => ({ id, _fileView: { snapshot: () => ({ fileId }) } });
  const cards = [page('price', 'https://shop.example/price#top'), page('moved', 'https://news.example/'), file('list', 'f-1'), file('swapped', 'f-9'), { id: 'memo' }, page('never', 'https://shop.example/price')];
  const went = (viewId, ref = {}) => ({ sourceId: `s-${viewId}`, localSource: { label: viewId, sourceRef: { viewId, ...ref } } });
  const said = [went('price', { uri: 'https://shop.example/price' }), went('moved', { uri: 'https://shop.example/two' }), went('list', { fileId: 'f-1', draftId: 'd-1' }), went('swapped', { fileId: 'f-2' }), went('memo'), went('closed'), { localSource: null }, null];
  const room = { id: 'r1', conversationId: 'talk-1', inputSources: [], messages: [{ role: 'user', inputReferences: said }, { role: 'assistant' }] };
  assert.deepEqual(sentCards(room, cards).map(card => card.id), ['price', 'list', 'memo'], 'a page that moved on and another file in the card are not what was sent');
  assert.deepEqual(roomCards(room, cards).map(card => card.id), ['price', 'list', 'memo']);
  assert.deepEqual(sentCards({ ...room, messages: [...room.messages, ...Array(20).fill({ role: 'assistant' })] }, cards), [], 'only the last words count, as for the files');
  assert.deepEqual([sentCards(null, cards), sentCards({}, cards), sentCards(room, null)], [[], [], []]);
});

test('a file that is named in a room is the file of that card, also where the disk gives the letters of a Korean name taken apart', () => {
  const apart = path => path.normalize('NFD'), quote = '/desk/가온 견적.md', cards = [{ id: 'quote', path: apart(quote) }, { id: 'stranger', path: apart('/desk/나래 견적.md') }, { id: 'memo' }];
  const joined = room => roomCards({ id: 'r1', ...room }, cards, card => card.path || null).map(card => card.id);
  assert.deepEqual(joined({ messages: [{ artifacts: [{ target: { path: quote } }] }] }), ['quote']);
  assert.deepEqual(joined({ inputSources: [{ sourceRef: { path: quote } }] }), ['quote']);
});

test('the Desk dresses each row once and joins it, and the word that is left out is the one the Desk writes', () => {
  assert.match(surface, /if \(typeof dressTalkRoom === 'function'\) dressTalkRoom\(item, thread, doing, body\);\n\s+section\.appendChild\(item\);/);
  assert.match(surface, /cardsOfRoom: talkRoomCards/);
  const doing = surface.slice(surface.indexOf('function codexRunDoing(run)'), surface.indexOf('function codexRunLost(run)'));
  assert.match(doing, /'답변 작성 중'/);
  const module = readFileSync(new URL('../overlay/resources/EGDeskTalkRooms.sys.mjs', import.meta.url), 'utf8');
  assert.match(module, /SHAPE_SAYS = new Set\(\['답변 작성 중'\]\)/, 'stopping, waiting and failing keep their words');
});
