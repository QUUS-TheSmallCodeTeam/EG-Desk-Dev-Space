// A Board room where only Agents were called by name can be used again after the Desk is reopened, for the same account only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';

const signedIn = id => ({ isLoggedIn: true, authMode: 'chatgpt', accountId: id });
const keyOf = id => ChatState.codexAccountKey(signedIn(id));
const asked = (extra = {}) => ({ id: 'q1', role: 'user', content: '@검토·검증 담당 견적 표를 봐 줘', requestId: 'r1', boardMembersOnly: true, ...extra });
const answer = (extra = {}) => ({ id: 'a1', role: 'assistant', content: '봤습니다.', boardMemberProfileId: 'review-verifier', ...extra });
const room = (extra = {}) => ({ id: 'room-1', type: 'group', engineId: 'codex', profileEnabled: true, agentProfileId: 'implementation-worker', conversationId: null,
  clientBindingId: null, bindingAccountKey: null, bindingState: 'fresh', retainedNativeBinding: null, messages: [asked(), answer()], ...extra });
const reopen = (thread, saved, now, nonce = 'n1') => ChatState.reconcileNativeThread(ChatState.detachNativeThread(thread, saved, nonce), now, {});

test('the account keys used here are ones the Desk accepts', () => {
  assert.ok(ChatState.knownCodexAccountKey(keyOf('acct-a')));
  assert.notEqual(keyOf('acct-a'), keyOf('acct-b'));
});

test('an @-only room opens again for the same account, under the same room ID, every time', () => {
  let thread = room();
  for (const nonce of ['n1', 'n2', 'n3']) {
    thread = reopen(thread, keyOf('acct-a'), signedIn('acct-a'), nonce);
    assert.equal(ChatState.nativeBindingHeld(thread), false);
    assert.equal(ChatState.clientThreadBinding(thread), 'room-1', 'the called Agents\' conversations hang on this ID');
    assert.equal(thread.conversationId, null);
  }
  const isolated = reopen(room({ clientBindingId: 'room-1-binding-x' }), keyOf('acct-a'), signedIn('acct-a'));
  assert.equal(ChatState.clientThreadBinding(isolated), 'room-1-binding-x');
});

test('until the sign-in is known, and for another or unrecorded account, the room stays held', () => {
  const waiting = ChatState.detachNativeThread(room(), keyOf('acct-a'), 'n1');
  assert.equal(ChatState.nativeBindingHeld(waiting), true);
  assert.equal(ChatState.nativeBindingHeld(ChatState.reconcileNativeThread(waiting, null, {})), true);
  const other = ChatState.reconcileNativeThread(waiting, signedIn('acct-b'), {});
  assert.equal(ChatState.nativeBindingHeld(other), true);
  assert.equal(other.retainedNativeBinding.reason, 'identity-mismatch');
  // Reopened while the other account is signed in: the first account is still the one on record.
  const later = ChatState.detachNativeThread(other, keyOf('acct-b'), 'n2');
  assert.equal(ChatState.nativeBindingHeld(ChatState.reconcileNativeThread(later, signedIn('acct-b'), {})), true);
  assert.equal(ChatState.nativeBindingHeld(ChatState.reconcileNativeThread(later, signedIn('acct-a'), {})), false);
  assert.equal(ChatState.nativeBindingHeld(reopen(room(), null, signedIn('acct-a'))), true);
});

test('the Desk record keeps no message the store holds: the noted account still decides', () => {
  const light = room({ messages: [], localConversationId: 'local-1', bindingAccountKey: keyOf('acct-a') });
  assert.equal(ChatState.nativeBindingHeld(reopen(light, keyOf('acct-a'), signedIn('acct-a'))), false);
  const other = reopen(light, keyOf('acct-a'), signedIn('acct-b'));
  assert.equal(ChatState.nativeBindingHeld(other), true);
  const back = reopen({ ...other, messages: [] }, keyOf('acct-b'), signedIn('acct-a'), 'n2');
  assert.equal(ChatState.nativeBindingHeld(back), false);
  assert.equal(ChatState.clientThreadBinding(back), 'room-1');
  const again = reopen({ ...back, messages: [] }, keyOf('acct-a'), signedIn('acct-b'), 'n3');
  assert.equal(ChatState.nativeBindingHeld(again), true, 'let go once, still held for another account');
  // A room nothing was sent from stays free on any account, as before.
  assert.equal(ChatState.nativeBindingHeld(reopen(room({ messages: [] }), keyOf('acct-a'), signedIn('acct-b'))), false);
});

test('an accepted @-only message notes the account on the room', () => {
  const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const start = source.indexOf('      if (outcome.accepted) {'), end = source.indexOf('      if (outcome.unknown', start);
  assert.ok(start > 0 && end > start);
  const run = (thread, codex) => { let next; new Function('outcome', 'updateThreadById', 'threadId', 'requestId', 'ChatState', 'state', source.slice(start, end))(
    { accepted: true }, (_id, update) => { next = update(thread); }, 'room-1', 'r1', ChatState, { codex }); return next; };
  const codex = { authStatus: signedIn('acct-a') };
  assert.equal(run(room({ messages: [asked({ boardMembersOnly: undefined })] }), codex).bindingAccountKey, keyOf('acct-a'));
  assert.equal(run(room({ conversationId: 'cid-1', bindingAccountKey: 'kept' }), codex).bindingAccountKey, 'kept');
});

test('a room whose own conversation may exist is still held', () => {
  const plain = { id: 'q2', role: 'user', content: '납기를 정리해 줘', requestId: 'r2' };
  assert.equal(ChatState.nativeBindingHeld(reopen(room({ messages: [asked(), answer(), plain] }), keyOf('acct-a'), signedIn('acct-a'))), true);
  assert.equal(ChatState.nativeBindingHeld(reopen(room({ messages: [asked(), answer({ boardMemberProfileId: undefined })] }), keyOf('acct-a'), signedIn('acct-a'))), true);
  // The store ties the room's ID to a conversation the Desk never learned of: the next send must not go on from it.
  const used = ChatState.isolateRoomUsedInStore(room(), { clientThreadId: 'room-1', threadSnapshot: { conversationId: 'cid-9' } }, 'n1');
  assert.notEqual(ChatState.clientThreadBinding(used), 'room-1');
});

test('a sign-in known only after the history: a room whose ID the store ties to a conversation goes on under a new one', () => {
  const inStore = (id, cid) => ({ clientThreadId: id, threadSnapshot: { id, conversationId: cid } });
  const account = { bindingAccountKey: keyOf('acct-a') };
  const cases = { 'a direct room, first message refused': room({ type: 'dm', ...account, messages: [{ id: 'q', role: 'user', content: '견적', requestId: 'r', status: 'failed', refused: true }] }),
    'a group room with an empty Desk record': room({ ...account, messages: [], localConversationId: 'local-1' }) };
  for (const [name, thread] of Object.entries(cases)) {
    const late = (history, options) => ChatState.reconcileNativeThread(ChatState.isolateRoomUsedInStore(ChatState.detachNativeThread(thread, keyOf('acct-a'), 'n1'), history, 'n2', options), signedIn('acct-a'), {});
    const known = ChatState.isolateRoomUsedInStore(reopen(thread, keyOf('acct-a'), signedIn('acct-a')), inStore('room-1', 'cid-9'), 'n2');
    assert.equal(ChatState.clientThreadBinding(known), 'room-1-binding-n2', name);
    const after = late(inStore('room-1', 'cid-9'));
    assert.equal(ChatState.nativeBindingHeld(after), false, name);
    assert.equal(ChatState.clientThreadBinding(after), 'room-1-binding-n1', name);
    assert.deepEqual([after.conversationId, after.bindingState, after.bindingAccountKey], [null, 'fresh', keyOf('acct-a')], name);
    // Nothing tied to it, another room's page, or a send of this window still being answered: its own ID, as before.
    for (const same of [late(inStore('room-1', null)), late(inStore('room-2', 'cid-9')), late(inStore('room-1', 'cid-9'), { busy: true })]) assert.equal(ChatState.clientThreadBinding(same), 'room-1', name);
    // Signed out and back before the history is read again: what was seen in the store still counts, and another account is still held.
    const seen = ChatState.detachNativeThread(ChatState.isolateRoomUsedInStore(ChatState.detachNativeThread(thread, keyOf('acct-a'), 'n1'), inStore('room-1', 'cid-9'), 'n2'), keyOf('acct-a'), 'n3');
    assert.equal(ChatState.clientThreadBinding(ChatState.reconcileNativeThread(seen, signedIn('acct-a'), {})), 'room-1-binding-n3', name);
    assert.equal(ChatState.nativeBindingHeld(ChatState.reconcileNativeThread(seen, signedIn('acct-b'), {})), true, name);
  }
});

test('a question that only called Agents and got no reply does not hold the room after a restart', () => {
  const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const cut = (from, to) => { const start = source.indexOf(from), end = source.indexOf(to, start); assert.ok(start > 0 && end > start, from); return source.slice(start, end); };
  const lead = 'implementation-worker', write = mentioned => { let row;
    new Function('appendMessageToThread', 'createCodexMessage', 'BoardThread', 'activeThread', 'content', 'SELF_MEMBER', 'requestId', 'inputReferences', 'boardPlan', 'pictures', cut('          appendMessageToThread(activeThread.id, { ...createCodexMessage(', '          state.codex.error = null;'))(
      (_id, message) => { row = message; }, (role, content, status, options) => ({ id: 'q', role, content, status, requestId: options.requestId }), BoardThread, { id: 'room-1' }, '@검토 견적', '나', 'r1', [],
      mentioned && { mentioned, body: { leadProfileId: lead } }, []); return row; };
  const code = cut("            updateThreadById(activeThread.id, thread => ({ ...thread,\n              sendError: ChatState.sendFailureText(error, request.status === 'unconfirmed' ?", '            if (!submittedBoard && request.status');
  const lose = mentioned => { let next; const codex = { authStatus: signedIn('acct-a') };
    new Function('updateThreadById', 'activeThread', 'request', 'error', 'submittedBoard', 'engineId', 'claudeContextText', 'requestId', 'liveRevision', 'ChatState', 'BoardThread', 'state', 'boardPlan', code)(
      (_id, update) => { next = update(room({ messages: [write(mentioned)] })); }, { id: 'room-1' }, { status: 'unconfirmed' }, new Error('NetworkError'), {}, 'codex', '', 'r1', 1, ChatState, BoardThread, { codex }, mentioned && { mentioned, body: { leadProfileId: lead } });
    return next; };
  const left = lose(['review-verifier']);
  assert.deepEqual([left.messages[0].status, left.messages[0].boardMembersOnly, left.bindingAccountKey], ['unconfirmed', true, keyOf('acct-a')]);
  assert.equal(ChatState.nativeBindingHeld(reopen(left, keyOf('acct-a'), signedIn('acct-a'))), false);
  assert.equal(ChatState.nativeBindingHeld(reopen(left, keyOf('acct-a'), signedIn('acct-b'))), true);
  // The room's own Agent was asked too, or nobody by name: its conversation may exist.
  for (const mentioned of [['review-verifier', lead], [], null]) {
    const own = lose(mentioned);
    assert.deepEqual([own.messages[0].boardMembersOnly, own.bindingAccountKey], [undefined, null]);
    assert.equal(ChatState.nativeBindingHeld(reopen(own, keyOf('acct-a'), signedIn('acct-a'))), true);
  }
});
