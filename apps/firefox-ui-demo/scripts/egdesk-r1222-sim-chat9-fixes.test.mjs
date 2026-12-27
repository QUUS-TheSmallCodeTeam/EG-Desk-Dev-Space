import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';

const checker = { profileId: 'checker', label: '검토 담당' }, builder = { profileId: 'builder', label: '구현 담당' };
const ASKED = 'request-1~0123456789abcdef', ASKED_TOO = 'request-1~fedcba9876543210';
/** What one member's own conversation keeps: the person's words as sent, then its answer. */
const kept = (name, requestId, at) => [
  { id: `q-${name}`, localMessageId: `q-${name}`, role: 'user', status: 'complete', content: '@검토 담당 @구현 담당 표를 봐 줘', requestId,
    conversationId: `c-${name}`, runId: `r-${name}`, localRunId: `l-${name}`, localSeq: 1, seq: 1, clientId: requestId, createdAt: at, localHistory: true },
  { id: `a-${name}`, localMessageId: `a-${name}`, role: 'assistant', status: 'complete', content: '봤어요', requestId,
    conversationId: `c-${name}`, runId: `r-${name}`, localRunId: `l-${name}`, localSeq: 2, createdAt: at + 5, localHistory: true },
];
const later = { id: 'later', localMessageId: 'later', role: 'user', content: '납기를 정리해 줘', requestId: 'request-2', status: 'complete', localSeq: 2, createdAt: 100 };
const room = messages => ({ id: 'room', type: 'group', participants: ['나', '검토 담당', '구현 담당'], messages });
const fold = (messages, stored, member) => BoardThread.foldBoardMemberAnswers(room(messages), stored, member);

test('a message that only called a member comes back into the room with its answer, once, in its place', () => {
  const one = fold([later], kept('checker', ASKED, 10), checker);
  assert.deepEqual(one.map(row => row.content), ['@검토 담당 @구현 담당 표를 봐 줘', '봤어요', '납기를 정리해 줘']);
  const mine = one[0];
  assert.deepEqual([mine.role, mine.requestId, mine.localMessageId], ['user', 'request-1', 'q-checker']);
  for (const key of ['localSeq', 'seq', 'clientId', 'boardMemberProfileId', 'authorName', 'conversationId', 'runId', 'localRunId']) assert.ok(!mine[key], `${key}: it is the person's message in this room, not the member's run`);
  const both = fold(one, kept('builder', ASKED_TOO, 11), builder);
  assert.deepEqual(both.map(row => row.role), ['user', 'assistant', 'assistant', 'user'], 'two members asked at once: one question, two answers');
  assert.deepEqual(fold(fold(both, kept('checker', ASKED, 10), checker), kept('builder', ASKED_TOO, 11), builder), both, 'read again: nothing twice');
});

test('the copy the room already shows stays as it is, and words that cannot be traced to a room message stay out', () => {
  const shown = { id: 'mine', localMessageId: 'legacy-message-1', role: 'user', content: '@검토 담당 @구현 담당 표를 봐 줘', requestId: 'request-1', status: 'complete', createdAt: 9, readBy: ['나'] };
  const rows = fold([shown, later], kept('checker', ASKED, 10), checker);
  assert.deepEqual(rows.map(row => row.id), ['mine', 'a-checker', 'later']);
  assert.deepEqual(rows[0], { ...shown, boardMembersOnly: true });
  for (const requestId of [undefined, 'request-1', `${'x'.repeat(180)}~0123456789abcdef~0123456789abcdef`]) {
    assert.deepEqual(fold([later], kept('checker', requestId, 10), checker).map(row => row.id), ['a-checker', 'later']);
  }
});

test("the person's message that only members hold is marked and stands at its time, not after everything the room's store counted", () => {
  assert.equal(fold([], kept('checker', ASKED, 10), checker)[0].boardMembersOnly, true);
  // The first restart: the room's own copy was put behind every counted message when the two were merged.
  const copy = { id: 'mine', role: 'user', content: '@검토 담당 표를 봐 줘', requestId: 'request-1', status: 'complete', createdAt: 9, readBy: ['나'] };
  const rows = fold([later, copy], kept('checker', ASKED, 10), checker);
  assert.deepEqual(rows.map(row => row.id), ['mine', 'a-checker', 'later']);
  assert.equal(rows[0].boardMembersOnly, true);
  assert.deepEqual(fold(rows, kept('checker', ASKED, 10), checker), rows);
  const leadToo = { ...copy, localSeq: 1 };
  assert.equal(fold([leadToo, later], kept('checker', ASKED, 10), checker)[0], leadToo, "asked together with the room's Lead: the room's store has it");
});

test('a message only members took is marked as soon as they take it; one the Lead took is not', () => {
  const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const start = source.indexOf('    function acceptBoardSend('), end = source.indexOf('\n    // One catalog read at a time;', start);
  const sent = recipients => {
    let current = room([{ id: 'before', role: 'user', requestId: 'request-0' }, { id: 'mine', role: 'user', requestId: 'request-1' }]);
    const accept = compileFunction(`${source.slice(start, end)}\nreturn acceptBoardSend;`,
      ['BoardThread', 'ChatState', 'state', 'protocol', 'getCodexThreadById', 'updateThreadById', 'boardEarlyEvents', 'codexProfileCatalog', 'syncProtocolRun'])(
      { ...BoardThread, noteBoardRun() {} }, { registerChatRequest() {}, acceptChatRequest: () => ({}), roomAccountScope: () => ({ accountKey: null }) }, { codex: { authStatus: null } }, {}, () => current,
      (_id, change) => { current = change(current); }, { release: () => [] }, { profiles: [] }, () => {});
    accept('room', { accepted: true, requestId: 'request-1', clientThreadId: 'room', recipients }, 'request-1', []);
    return current.messages.map(message => message.boardMembersOnly === true);
  };
  const member = { profileId: 'checker', label: '검토 담당', reason: 'mentioned', status: 'started', clientThreadId: 'board-member:x', requestId: ASKED, conversationId: 'c', runId: 'r' };
  assert.deepEqual(sent([member]), [false, true]);
  assert.deepEqual(sent([member, { ...member, profileId: 'builder', clientThreadId: 'room', requestId: 'request-1', runId: 'r2' }]), [false, false]);
});
