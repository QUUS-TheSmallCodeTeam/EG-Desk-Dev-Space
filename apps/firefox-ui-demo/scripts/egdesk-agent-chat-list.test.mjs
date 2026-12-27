// The list of conversations as people: one row per Agent, however many rooms were had with it. Grouping and order only; no room is moved, joined or changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as AgentChatList from '../overlay/resources/EGDeskAgentChatList.sys.mjs';
import { textMatch } from '../overlay/resources/EGDeskRailSearchView.sys.mjs';

const { agentChatRows, agentIdOf, agentChatListEnabled, askedWords, heldOrder, pastTalks, waitLine, wordsFound } = AgentChatList;
const room = (id, agentProfileId, updatedAt, more = {}) => ({ id, type: 'dm', title: id, profileEnabled: agentProfileId !== null, agentProfileId, updatedAt, createdAt: updatedAt,
  unreadCount: 0, pinned: false, messages: [{ role: 'user', content: '말' }], ...more });
const board = (id, updatedAt, more = {}) => ({ ...room(id, null, updatedAt), type: 'group', ...more });
const agent = (id, name, more = {}) => ({ id, name, role: `${name} 일`, lifecycle: 'active', origin: 'user', ...more });
const jian = agent('p-jian', '지안'), doyun = agent('p-doyun', '도윤'), seoyeon = agent('p-seoyeon', '서연');
const unsaid = thread => !thread.messages.length;
const view = (threads, profiles, more = {}) => agentChatRows({ threads, profiles, ready: true, unsaid, ...more });
const names = rows => rows.map(row => row.profileId);

test('the switch is read from the bridge only, off by default', () => {
  assert.equal(AgentChatList.AGENT_CHAT_LIST_FLAG, 'EGDESK_AGENT_CHAT_LIST');
  for (const state of [null, {}, { capabilities: {} }, { capabilities: { agentChatList: 'on' } }]) assert.equal(agentChatListEnabled(state), false);
  assert.equal(agentChatListEnabled({ capabilities: { agentChatList: true } }), true);
});

test('three rooms with one Agent are one row with the unread counts added up, and the rooms themselves are untouched', () => {
  const threads = [room('a', 'p-jian', 1, { unreadCount: 2 }), room('b', 'p-jian', 3, { unreadCount: 1 }), room('c', 'p-jian', 2), room('d', 'p-doyun', 9)];
  const before = structuredClone(threads);
  const { agents } = view(threads, [jian, doyun]);
  assert.deepEqual(agents.map(row => [row.key, row.unread, row.rooms.map(item => item.id)]), [['agent:p-jian', 3, ['b', 'c', 'a']], ['agent:p-doyun', 0, ['d']]]);
  assert.equal(agents[0].profile, jian);
  assert.deepEqual(threads, before);
  assert.equal(agents[0].rooms[0], threads[1], 'the room itself, not a copy');
});

test('a press opens the talk had last; the room that waits for an answer, then the one with something new, comes before it', () => {
  const opened = (threads, more) => view(threads, [jian], more).agents[0].open.id;
  const a = room('a', 'p-jian', 1), b = room('b', 'p-jian', 5), c = room('c', 'p-jian', 3);
  assert.equal(opened([a, b, c]), 'b');
  assert.equal(opened([a, b, { ...c, unreadCount: 1 }]), 'c');
  assert.equal(opened([a, b, { ...c, unreadCount: 1 }], { doingOf: thread => (thread.id === 'a' ? { word: '승인 대기', waits: true } : null) }), 'a');
  assert.equal(opened([a, room('fresh', 'p-jian', 99, { messages: [] })]), 'a', 'an empty sheet is not the talk had last');
});

test('a room pinned, let go or given another name today is not the talk had last', () => {
  const said = (id, who, at, touched) => room(id, who, touched, { messages: [{ role: 'user', content: '말', createdAt: at }] });
  const threads = [said('old', 'p-jian', 10, 99), said('new', 'p-jian', 50, 51), said('other', 'p-doyun', 70, 71)];
  const { agents } = view(threads, [jian, doyun]);
  assert.deepEqual(agents.map(row => [row.profileId, row.open.id, row.updatedAt]), [['p-doyun', 'other', 70], ['p-jian', 'new', 50]]);
  assert.deepEqual(agents[1].rooms.map(item => item.id), ['new', 'old']);
});

test('an Agent never spoken to stands last, in the order they were made', () => {
  const { agents } = view([room('a', 'p-doyun', 1)], [jian, seoyeon, doyun]);
  assert.deepEqual(agents.map(row => [row.profileId, row.spoken, row.open]), [['p-doyun', true, agents[0].open], ['p-jian', false, null], ['p-seoyeon', false, null]]);
  const waiting = view([room('empty', 'p-seoyeon', 8, { messages: [] }), room('a', 'p-doyun', 1)], [jian, seoyeon, doyun]).agents;
  assert.deepEqual([names(waiting), waiting.at(-1).open.id], [['p-doyun', 'p-jian', 'p-seoyeon'], 'empty'], 'an empty room is not a talk, and is used again');
});

test('the Agent that waits for an answer is first, then pinned, then something new, then the latest', () => {
  const threads = [room('a', 'p-jian', 9), room('b', 'p-doyun', 1), room('c', 'p-seoyeon', 5, { unreadCount: 1 }), room('d', 'p-pin', 2, { pinned: true }), room('b2', 'p-doyun', 3)];
  const profiles = [jian, doyun, seoyeon, agent('p-pin', '고정')];
  assert.deepEqual(names(view(threads, profiles).agents), ['p-pin', 'p-seoyeon', 'p-jian', 'p-doyun']);
  const doingOf = thread => (thread.id === 'b' ? { word: '승인 대기', waits: true } : thread.id === 'a' ? { word: '답변 작성 중', waits: false } : null);
  const { agents } = view(threads, profiles, { doingOf });
  assert.deepEqual(names(agents), ['p-doyun', 'p-pin', 'p-seoyeon', 'p-jian']);
  assert.deepEqual([agents[0].doing.word, agents[0].open.id, agents[3].doing.word], ['승인 대기', 'b', '답변 작성 중']);
});

test('what an Agent does in a room the row does not open is said to be in a past talk, not beside the words of the one it opens', () => {
  const doingOf = thread => (thread.id === 'old' ? { word: '답변 작성 중', waits: false } : null);
  const [row] = view([room('old', 'p-jian', 1), room('new', 'p-jian', 2)], [jian], { doingOf }).agents;
  assert.deepEqual([row.doing, row.aside, row.open.id], [null, '지난 대화에서 답변 작성 중', 'new']);
  const here = view([room('old', 'p-jian', 1), room('new', 'p-jian', 2)], [jian], { doingOf: thread => (thread.id === 'new' ? { word: '답변 작성 중', waits: false } : null) }).agents[0];
  assert.deepEqual([here.doing.word, here.aside], ['답변 작성 중', '']);
  const lost = view([room('old', 'p-jian', 1), room('new', 'p-jian', 2)], [jian], { doingOf: thread => (thread.id === 'old' ? { word: '작업 실패', waits: false, over: true } : null) }).agents[0];
  assert.deepEqual([lost.doing, lost.aside], [null, ''], 'what failed long ago in another room is not said of the talk had since');
});

test('words not sent yet in a talk the row does not open are said to be in a past talk; work going on there is said first', () => {
  const threads = [room('old', 'p-jian', 1), room('new', 'p-jian', 2)], aside = (id, doingOf) => view(threads, [jian], { written: thread => thread.id === id, doingOf }).agents[0].aside;
  assert.deepEqual([aside('old'), aside('new'), aside('')], ['지난 대화에 초안', '', '']);
  assert.equal(aside('old', thread => (thread.id === 'old' ? { word: '답변 작성 중', waits: false } : null)), '지난 대화에서 답변 작성 중');
});

test('all talks without an Agent are one row, there even with none; talks of several stand apart', () => {
  const threads = [room('x', null, 1, { unreadCount: 1 }), room('y', null, 4), board('g', 9), room('a', 'p-jian', 2), board('g2', 3, { unreadCount: 2 })];
  const { agents, codex, boards } = view(threads, [jian]);
  assert.deepEqual([codex.key, codex.rooms.map(item => item.id), codex.unread, codex.open.id], ['codex', ['y', 'x'], 1, 'x']);
  assert.deepEqual([names(agents), boards.map(item => item.id)], [['p-jian'], ['g2', 'g']]);
  const none = view([], []);
  assert.deepEqual([none.codex.rooms, none.codex.open, none.codex.spoken, none.agents, none.boards, none.archived], [[], null, false, [], [], []]);
  assert.equal(agentIdOf(board('g', 1, { profileEnabled: true, agentProfileId: 'p-jian' })), null);
  assert.equal(agentIdOf(room('off', 'p-jian', 1, { profileEnabled: false })), null, 'an Agent taken off the room is not its partner');
});

test('an example that came with the app stands only once it was spoken to or changed', () => {
  const builtIn = [{ id: 'explorer', name: '탐색기', summary: '읽는 일' }], example = agent('explorer', '탐색기', { origin: 'template', role: '읽는 일' });
  const shown = (profile, threads = []) => names(view(threads, [profile], { builtIn }).agents);
  assert.deepEqual(shown(example), []);
  assert.deepEqual(shown(example, [room('a', 'explorer', 1)]), ['explorer']);
  assert.deepEqual(shown({ ...example, name: '하준' }), ['explorer']);
  assert.deepEqual(shown({ ...example, role: '현장 일정' }), ['explorer']);
});

test('talks with an Agent that was put away, or is there no more, are kept apart', () => {
  const threads = [room('a', 'p-old', 3), room('b', 'p-gone', 5, { title: '옛 이야기' }), room('c', 'p-stop', 1)];
  const { agents, archived } = view(threads, [agent('p-old', '예전', { lifecycle: 'archived' }), agent('p-never', '말 없음', { lifecycle: 'archived' }), agent('p-stop', '멈춤', { lifecycle: 'disabled' }), agent('p-draft', '초안', { lifecycle: 'draft' })]);
  assert.deepEqual([names(agents), names(archived)], [['p-stop'], ['p-gone', 'p-old']], 'one that is only stopped stays with the others; one not in use yet and never spoken to does not stand');
  assert.equal(archived[0].profile, null);
  const asks = view(threads, [agent('p-old', '예전', { lifecycle: 'archived' })], { doingOf: thread => (thread.id === 'a' ? { word: '승인 대기', waits: true } : null) });
  assert.deepEqual(names(asks.agents), ['p-old'], 'one that still waits for an answer is not put out of sight');
  const unknown = view(threads, [], { ready: false });
  assert.deepEqual([names(unknown.agents), unknown.archived], [['p-gone', 'p-old', 'p-stop'], []], 'until the Agents are read, nobody is said to be gone');
});

test('the order drawn stays under the hand: rows keep their place, and a new one goes last', () => {
  const rows = ['c', 'a', 'd', 'b'].map(key => ({ key }));
  assert.deepEqual(heldOrder(['a', 'b', 'c'], rows).map(row => row.key), ['a', 'b', 'c', 'd']);
  assert.deepEqual(heldOrder(null, rows), rows);
  assert.deepEqual(heldOrder(['gone', 'b'], rows).map(row => row.key), ['b', 'c', 'a', 'd']);
});

test('what is asked is said after the word of its state', () => {
  assert.equal(waitLine({ word: '승인 대기', waits: true, asked: 'npm test 실행' }), '승인 대기: npm test 실행');
  assert.equal(waitLine({ word: '승인 대기', waits: true }), '승인 대기');
  assert.equal(waitLine({ word: '답변 작성 중', waits: false }), '');
  assert.equal(waitLine(null), '');
});

test('what is asked is the words of the one who asks, else the thing itself, in one line', () => {
  assert.equal(askedWords({ approval: { kind: 'commandExecution', command: 'npm test' }, reason: '시험을  돌려도\n될까요?' }), '시험을 돌려도 될까요?');
  assert.equal(askedWords({ approval: { kind: 'commandExecution', command: 'npm test' } }), 'npm test');
  assert.equal(askedWords({ approval: { kind: 'fileChange' }, files: ['/책상/견적/바다산업.xlsx'] }), '바다산업.xlsx 변경');
  assert.equal(askedWords({ approval: { kind: 'fileChange' }, files: ['/a/바다산업.xlsx', '/a/b.txt', '/a/c.txt'] }), '바다산업.xlsx 외 2개 변경');
  const network = { kind: 'commandExecution', command: 'curl', networkApprovalContext: { host: 'example.com', protocol: 'https' } };
  assert.equal(askedWords({ approval: network, reason: 'Network access: https example.com (this request).' }), 'example.com에 연결');
  assert.equal(askedWords({ approval: network, reason: 'Network access: https example.com (this request). 단가표를 받습니다' }), '단가표를 받습니다');
  assert.deepEqual([['command', 'ls -al'], ['delete', '/a/옛 견적.xlsx'], ['overwrite', '/a/견적.xlsx'], ['press', '주문하기']].map(([kind, text]) => askedWords({ held: { kind, text } })), ['ls -al', '옛 견적.xlsx 지우기', '견적.xlsx 통째로 바꾸기', '주문하기 누르기']);
  assert.equal(askedWords({ plan: { title: '납기 확인하고 표로 정리' } }), '납기 확인하고 표로 정리');
  assert.equal(askedWords({ approval: { command: '가'.repeat(90) } }).length, 70);
  assert.equal(askedWords({ approval: { kind: 'fileChange' } }) + askedWords(), '');
});

test('the other talks with the same Agent are found by their day, the latest first; an empty sheet is not one of them', () => {
  const said = (id, who, at) => room(id, who, at + 50, { messages: [{ role: 'user', content: '말', createdAt: at }] });
  const threads = [said('a', 'p-jian', 10), said('b', 'p-jian', 30), said('c', 'p-jian', 20), said('d', 'p-doyun', 40), said('x', null, 5), said('y', null, 6), room('blank', 'p-jian', 99, { messages: [] }), board('g', 70)];
  const past = id => pastTalks(threads.find(thread => thread.id === id), threads, thread => !thread.messages.length).map(({ thread, at }) => [thread.id, at]);
  assert.deepEqual(past('a'), [['b', 30], ['c', 20]], 'the day is that of the last words, not of the last time the room was touched');
  assert.deepEqual([past('d'), past('x'), past('g')], [[], [['y', 6]], []], 'one talk only: nothing to look back to; without an Agent they are together; a talk of several is itself');
  assert.deepEqual(past('blank').map(([id]) => id), ['b', 'c', 'a']);
  assert.deepEqual(pastTalks(null, threads), []);
});

test('all that was said is looked through, the latest first, and the row shows the words around what was found', () => {
  const long = `${'서로 다른 조건을 하나씩 견주어 보았습니다. '.repeat(6)}견적의 유효기간은 1월 20일까지이고 값에는 설치까지 들어 있습니다. ${'나머지는 표에 적었습니다. '.repeat(6)}`;
  const said = [{ role: 'user', content: '보증 기간은 얼마야?' }, { role: 'assistant', content: long }, { role: 'assistant', content: '' }, { role: 'user', content: '고마워' }];
  const found = (query, messages = said) => wordsFound(messages, query, { textOf: message => message.content, holds: textMatch });
  assert.match(found('유효기간'), /^….{0,12}유효기간은 1월 20일까지이고/);
  assert.ok(found('유효기간').length <= 72);
  assert.match(found('설치까지'), /^….{0,12}설치까지 들어/);
  assert.match(found('유효 기간'), /^….{0,12}유효기간은/, 'spaced another way');
  assert.match(found('유효ㄱ'), /^….{0,12}유효기간은/, 'the last letter is still being typed');
  assert.equal(found('기간은'), found('유효기간'), 'the latest that holds it');
  assert.equal(found('얼마'), '나: 보증 기간은 얼마야?');
  assert.deepEqual([found('없는 말'), found('유효', []), wordsFound(undefined, '유효', { textOf: () => '', holds: textMatch })], ['', '', '']);
});

test('a table is read as its cells', () => {
  assert.equal(AgentChatList.withoutTableLines('견적입니다.\n| 업체 | 금액 |\n|:---|---:|\n| 바다산업 | 130만 |\n끝 | 표 아님'), '견적입니다.\n업체 · 금액\n바다산업 · 130만\n끝 | 표 아님');
});
