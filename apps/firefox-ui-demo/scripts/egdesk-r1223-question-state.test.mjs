// After a restart: my question that an engine did take is not left as '접수 미확인', and one that never went keeps its place in time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';

const TAKEN = { accepted: true, dispatchStatus: 'confirmed' }, REFUSED = { accepted: false, dispatchStatus: 'rejected' }, UNKNOWN = { accepted: false, dispatchStatus: 'unknown' };
const mine = (status, extra = {}) => ({ id: 'mine', role: 'user', content: '견적 표를 봐 줘', requestId: 'r', status, createdAt: 5, ...extra });
const answer = extra => ({ id: 'a', localMessageId: 'a', role: 'assistant', content: '봤어요', status: 'complete', createdAt: 6, ...extra });
const outcome = (requestId, details) => [{ event: 'request.outcome', requestId, details }];

test('a direct room: a question on its way that the store saw taken reads as sent, an unknown one does not', () => {
  const read = (status, details) => ChatState.hydrateLocalChatThread({ id: 'room', type: 'dm', localConversationId: 'local', messages: [mine(status)] },
    { clientThreadId: 'room', localConversationId: 'local', threadSnapshot: { id: 'room' }, runs: [], events: outcome('r', details),
      messages: [mine('accepted', { id: 'm', localMessageId: 'm', localSeq: 1 }), answer({ localSeq: 2 })] }).messages[0].status;
  for (const status of ['submitting', 'unconfirmed']) {
    assert.equal(read(status, TAKEN), 'accepted', status);
    assert.equal(read(status, UNKNOWN), status, 'one that may not have gone still says so');
    assert.equal(read(status, REFUSED), 'failed');
  }
});

test('a group room: the same for a question that only called members, and the Desk record stops keeping it', () => {
  const key = 'r~0123456789abcdef', member = { profileId: 'checker', label: '검토 담당' };
  const read = (status, details) => {
    const events = outcome(key, details), stored = [mine('accepted', { id: 'm', localMessageId: 'm', localSeq: 1, requestId: key }), answer({ localSeq: 2, requestId: undefined })];
    const messages = BoardThread.foldBoardMemberAnswers({ id: 'room', type: 'group', messages: [mine(status)] }, ChatState.settleRefusedQuestions(stored, events), member,
      { outcomes: ChatState.questionOutcomes(events) });
    return [messages[0].status, messages.length, ChatState.messagesOutsideStore({ messages }).length];
  };
  for (const status of ['submitting', 'unconfirmed']) {
    assert.deepEqual(read(status, TAKEN), ['accepted', 2, 0], status);
    assert.deepEqual(read(status, UNKNOWN), [status, 2, 1]);
  }
});

test('a question that never went stays where it was written when the talk went on', () => {
  const stored = [1, 2, 3, 4].map(n => ({ id: `m${n}`, localMessageId: `m${n}`, role: n % 2 ? 'user' : 'assistant', content: `${n}`, status: n % 2 ? 'accepted' : 'complete', localSeq: n, createdAt: n * 100, ...(n % 2 ? { requestId: `r${n}` } : {}) }));
  const order = message => ChatState.mergeLocalChatMessages([message], stored).map(row => row.content);
  for (const status of ['failed', 'unconfirmed']) assert.deepEqual(order(mine(status, { content: '못 보냄', createdAt: 250 })), ['1', '2', '못 보냄', '3', '4'], status);
  assert.deepEqual(order(mine('submitting', { content: '방금', createdAt: 900 })), ['1', '2', '3', '4', '방금']);
  assert.deepEqual(order(mine('failed', { content: '시각 없음', createdAt: undefined })), ['1', '2', '3', '4', '시각 없음']);
});

test('a group room: a question every called Agent refused reads as refused, whichever answer is read first', () => {
  const key = letter => `r~${letter.repeat(16)}`;
  const read = (status, ...steps) => steps.reduce((messages, [letter, details]) => {
    const events = outcome(key(letter), details), stored = [mine('accepted', { id: `m${letter}`, localMessageId: `m${letter}`, localSeq: 1, requestId: key(letter) })];
    return BoardThread.foldBoardMemberAnswers({ id: 'room', type: 'group', messages }, ChatState.settleRefusedQuestions(stored, events), { profileId: `agent-${letter}`, label: letter },
      { outcomes: ChatState.questionOutcomes(events) });
  }, [mine(status)]);
  for (const status of ['submitting', 'unconfirmed']) {
    const shown = (...steps) => { const rows = read(status, ...steps); assert.equal(rows.length, 1); return [rows[0].status, rows[0].refused === true]; };
    assert.deepEqual(shown(['a', REFUSED]), ['failed', true], status);
    assert.deepEqual(shown(['a', REFUSED], ['b', REFUSED]), ['failed', true]);
    assert.deepEqual(shown(['a', REFUSED], ['a', REFUSED]), ['failed', true]);
    for (const steps of [[['a', REFUSED], ['b', TAKEN]], [['b', TAKEN], ['a', REFUSED]], [['a', REFUSED], ['b', TAKEN], ['a', REFUSED]]]) assert.deepEqual(shown(...steps), ['accepted', false], 'one of them has it');
    for (const steps of [[['a', UNKNOWN], ['b', REFUSED]], [['b', REFUSED], ['a', UNKNOWN]]]) {
      const [now, refused] = shown(...steps);
      assert.ok(ChatState.onItsWay({ role: 'user', status: now }), 'one of them may have it'); assert.equal(refused, false);
    }
  }
  // Refused by the room's own Agent, not by a called one: that one's word stays.
  const own = BoardThread.foldBoardMemberAnswers({ id: 'room', type: 'group', messages: [mine('failed', { refused: true })] }, [mine('accepted', { requestId: key('b') })],
    { profileId: 'agent-b', label: 'b' }, { outcomes: ChatState.questionOutcomes(outcome(key('b'), UNKNOWN)) });
  assert.deepEqual([own[0].status, own[0].refused], ['failed', true]);
});

test('a question being sent is the last thing said, whatever the clocks say', () => {
  const stored = (n, createdAt) => ({ id: `m${n}`, localMessageId: `m${n}`, role: n % 2 ? 'user' : 'assistant', content: `${n}`, status: n % 2 ? 'accepted' : 'complete', localSeq: n, createdAt, ...(n % 2 ? { requestId: `r${n}` } : {}) });
  const order = (current, rows) => ChatState.mergeLocalChatMessages(current, rows).map(row => row.content);
  const now = mine('submitting', { content: '방금', createdAt: 250 });
  assert.deepEqual(order([now], [stored(1, 100), stored(2, 300)]), ['1', '2', '방금'], 'written while the answer came in');
  assert.deepEqual(order([now], [stored(1, 100), stored(2, 900), stored(3, 120)]), ['1', '2', '3', '방금'], 'the clock went back');
  assert.deepEqual(order([now, { id: 'live', role: 'assistant', content: '쓰는 중', status: 'streaming' }], [stored(1, 100)]), ['1', '쓰는 중', '방금']);
  assert.deepEqual(order([now, mine('submitting', { id: 'two', requestId: 'r-two', content: '그다음', createdAt: 260 })], [stored(1, 300)]), ['1', '방금', '그다음']);
  // The store has it already, and maybe its answer: its place is known.
  const kept = { id: 'm', localMessageId: 'm', role: 'user', content: '방금', requestId: 'r', status: 'complete', createdAt: 250 };
  assert.deepEqual(order([now], [kept, answer({ createdAt: 300 })]), ['방금', '봤어요']);
});

test('a question the Desk closed on is no longer being sent: it reads as unconfirmed and keeps its place', () => {
  const rows = [mine('submitting'), mine('failed', { id: 'f', requestId: 'f' }), answer({ status: 'streaming' })];
  const reopened = ChatState.settleLeftSends(rows, {});
  assert.deepEqual(reopened.map(row => row.status), ['unconfirmed', 'failed', 'streaming']);
  assert.equal(ChatState.settleLeftSends(rows, { r: { status: 'submitting' } }), rows, 'this window is still sending it');
  assert.equal(ChatState.settleLeftSends(undefined, {}), undefined);
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const start = surface.indexOf('const restoreSnapshotThreadDraft = (thread) => {');
  const body = surface.slice(start, surface.indexOf('\n        };', start) + 11);
  const restore = Function('ChatState', 'state', 'normalizeChatRequestProjectDraft', 'priorById', 'priorByConv', `${body}\nreturn restoreSnapshotThreadDraft;`)(
    ChatState, { codex: { chatProtocol: { requests: {} } } }, thread => ({ ...thread }), new Map(), new Map());
  assert.equal(restore({ id: 'room', messages: rows }).messages[0].status, 'unconfirmed');
});

test('nobody knows whether it went: closed and opened again and again, it says so until the store knows', () => {
  const page = details => ({ clientThreadId: 'room', localConversationId: 'local', threadSnapshot: { id: 'room' }, runs: [], events: outcome('r', details),
    messages: [mine('accepted', { id: 'm', localMessageId: 'm', localSeq: 1 })] });
  const reopen = (messages, details) => {
    const kept = JSON.parse(JSON.stringify(ChatState.messagesOutsideStore({ messages })));
    return ChatState.hydrateLocalChatThread({ id: 'room', type: 'dm', localConversationId: 'local', messages: ChatState.settleLeftSends(kept, {}) }, page(details)).messages;
  };
  for (const details of [UNKNOWN, { accepted: false, dispatchStatus: 'dispatching' }]) {
    let rows = [mine('submitting')];
    for (const time of ['first', 'second', 'third']) {
      rows = reopen(rows, details);
      assert.deepEqual(rows.map(row => row.status), ['unconfirmed'], `${time} time, ${details.dispatchStatus}`);
    }
    rows = reopen(rows, TAKEN);
    assert.deepEqual([rows.length, rows[0].status, ChatState.messagesOutsideStore({ messages: rows }).length], [1, 'accepted', 0], 'known after all: the record lets go of it');
  }
});

test('two called Agents: one refusal alone never reads as refused, and nothing of it is left once the other took it', () => {
  const key = letter => `r~${letter.repeat(16)}`, SENDING = { accepted: false, dispatchStatus: 'dispatching' };
  const room = { id: 'room', type: 'group', clientBindingId: null, participants: ['나', '검토 담당', '설계 담당'],
    participantAgents: { '검토 담당': { profileId: 'agent-a' }, '설계 담당': { profileId: 'agent-b' } } };
  const read = (messages, letter, details) => { const events = outcome(key(letter), details);
    return BoardThread.foldBoardMemberAnswers({ ...room, messages }, ChatState.settleRefusedQuestions([mine('accepted', { id: `m${letter}`, localMessageId: `m${letter}`, localSeq: 1, requestId: key(letter) })], events),
      { profileId: `agent-${letter}`, label: letter }, { outcomes: ChatState.questionOutcomes(events) }); };
  const seen = ([message]) => [message.status, message.refused === true];
  for (const status of ['submitting', 'unconfirmed']) {
    const both = [mine(status, { content: '@검토 담당 @설계 담당 견적을 봐 줘', boardMembersOnly: true })];
    const one = read(both, 'a', REFUSED);
    assert.deepEqual(seen(one), [status, false], 'nothing is known of the other yet');
    assert.deepEqual(seen(read(one, 'b', SENDING)), [status, false]);
    assert.deepEqual(seen(read(one, 'b', TAKEN)), ['accepted', false]);
    assert.deepEqual(seen(read(one, 'b', REFUSED)), ['failed', true]);
    assert.deepEqual(seen(read([mine(status, { content: '@검토 담당 견적을 봐 줘', boardMembersOnly: true })], 'a', REFUSED)), ['failed', true], 'the only one called');
  }
  // The answer to the send says one took it: a refusal read meanwhile goes with it.
  const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const start = source.indexOf('      if (outcome.accepted) {'), code = source.slice(start, source.indexOf('      if (outcome.unknown', start));
  let next; new Function('outcome', 'updateThreadById', 'threadId', 'requestId', 'ChatState', 'state', code)({ accepted: true }, (_id, update) => { next = update({ ...room, conversationId: 'c',
    messages: [mine('failed', { refused: true, memberOutcomes: { 'agent-a': 'refused' } })] }); }, 'room', 'r', ChatState, { codex: {} });
  assert.deepEqual([next.messages[0].refused, next.messages[0].memberOutcomes, next.messages[0].boardMembersOnly], [undefined, undefined, true]);
});
