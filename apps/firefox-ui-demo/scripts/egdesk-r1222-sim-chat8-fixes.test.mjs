import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as ThreadRouting from '../overlay/resources/EGDeskThreadRouting.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
};
const profiles = [{ id: 'builder', name: '구현 담당' }, { id: 'checker', name: '검토 담당' }];
const room = extra => ({ id: 'room', type: 'group', title: '방', participants: ['나', '구현 담당', '검토 담당'],
  participantAgents: { '구현 담당': { profileId: 'builder' }, '검토 담당': { profileId: 'checker' } }, messages: [], ...extra });
/** The words under one bubble, drawn by the app's own code. */
const under = (thread, message, catalog = profiles) => {
  const el = (_tag, _attrs, ...children) => children.flat(Infinity).filter(child => child != null).join('|');
  const draw = compileFunction(`${cut('      const renderMentionRow = (thread, message) => {', '      // CHAT-03: a Board Thread that received DM copies')}\nreturn renderMentionRow;`,
    ['el', 'ThreadRouting', 'SELF_MEMBER', 'codexProfileCatalog'])(el, ThreadRouting, '나', { profiles: catalog });
  return draw(thread, message);
};
/** The room after the bridge answered a board send, by the app's own code. */
const answered = (thread, recipients) => {
  let current = thread;
  const accept = compileFunction(`${cut('    function acceptBoardSend(', '\n    // One catalog read at a time;')}\nreturn acceptBoardSend;`,
    ['BoardThread', 'ThreadRouting', 'ChatState', 'state', 'protocol', 'getCodexThreadById', 'updateThreadById', 'boardEarlyEvents', 'codexProfileCatalog', 'syncProtocolRun', 'handleEvent', 'TAG'])(
    { ...BoardThread, noteBoardRun() {} }, ThreadRouting, { ...ChatState, registerChatRequest() {}, acceptChatRequest: () => ({}) }, { codex: { authStatus: null } }, {}, () => current,
    (_id, change) => { current = change(current); }, { release: () => [] }, { profiles }, () => {}, () => {}, 'test');
  accept(thread.id, { accepted: true, requestId: 'q', clientThreadId: thread.id, recipients }, 'q', recipients.map(({ profileId, label }) => ({ profileId, label })));
  return current;
};
const lead = { profileId: 'builder', label: '구현 담당', reason: 'lead', status: 'started', clientThreadId: 'room', requestId: 'q', conversationId: 'c', runId: 'r' };
const named = { ...lead, profileId: 'checker', label: '검토 담당', reason: 'mentioned', clientThreadId: 'board-member:x', requestId: 'q~x' };

test('a name already read in the message is not said a second time under the bubble', () => {
  const thread = answered(room(), [named]);
  for (const catalog of [profiles, [profiles[0], { id: 'checker', name: '새 이름' }], [profiles[0]]]) {
    assert.equal(under(thread, { role: 'user', content: '@검토 담당 표 봐 줘', requestId: 'q' }, catalog), null, 'the same after a rename and after a removal');
  }
  assert.equal(under(thread, { role: 'assistant', content: '@나 다 봤어요. @구현 담당 고쳐 주세요', requestId: 'q' }), null, "an Agent's own words too");
});

test('a message that names nobody says who got it, right away and after a restart', () => {
  const mine = { role: 'user', content: '표 만들어 줘', requestId: 'q' };
  const live = answered(room(), [lead]);
  assert.equal(under(live, mine), '@구현 담당');
  assert.equal(under(live, { ...mine, requestId: 'other' }), null, 'only the message it is about');
  assert.equal(under(live, { role: 'assistant', content: '만들었어요', requestId: 'q' }), null, 'an answer carries its own name');
  const back = room({ routing: ThreadRouting.routingWithEvents(null, [{ event: 'board.routed', details: { requestId: 'q', recipients: [lead] } }, { event: 'run.started' }]) });
  assert.equal(under(back, mine), '@구현 담당');
  assert.equal(under(back, mine, [{ id: 'builder', name: '제작 담당' }]), '@구현 담당', 'renamed: the name it had then, as on its answer below and in the member row');
  assert.equal(under(back, mine, []), '@구현 담당', 'removed: the name it had then');
  assert.equal(under({ ...back, type: 'dm' }, mine), null);
});
