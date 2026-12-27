// What a conversation shows and offers after the Desk is closed and opened again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const start = surface.indexOf(from), end = surface.indexOf(to, start); assert.ok(start > 0 && end > start, from); return surface.slice(start, end); };

test('a draft is cleared after a restart only when it is the very one that was being sent', () => {
  const code = cut('        const restoreSnapshotThreadDraft = (thread) => {', '        state.codex.hudView = snapshot.chat.hudView');
  const save = new Function('state', 'snapshot', 'ChatState', cut('    const draftsInFlight = state.codex.draftsBeingSent', '    snapshot = ChatState.compactDeskChatForRecord(snapshot'));
  const words = '@검토 담당 견적을 봐 줘', file = { id: 'file-1' };
  // `act`: what happened between Enter and closing. `waits`: the send leaves the draft in the composer until its reply (a Board question, Claude).
  const reopen = ({ engineId = 'codex', status = 'submitting', waits = true, act = () => {}, live = {}, stored = false } = {}) => {
    const thread = { id: 'room', type: 'group', engineId, inputSources: [file], briefingInputs: [{ sourceId: 'b' }], messages: [{ id: 'q', role: 'user', content: words, requestId: 'r', status }] };
    const before = { threads: [thread], threadDrafts: { room: words, other: '다른 방 글' }, threadDraftRevisions: { room: 3 }, chatProtocol: { requests: { r: { status } } } };
    if (waits) before.draftsBeingSent = { room: { requestId: 'r', draft: ChatState.snapshotChatDraft(thread, words, 3) } };
    act(before, thread);
    const chat = JSON.parse(JSON.stringify({ threads: [{ ...thread, messages: stored ? [] : thread.messages }], threadDrafts: before.threadDrafts, activeThreadId: 'room' })), snapshot = { chat };
    save({ codex: before }, snapshot, ChatState);
    const codex = { threads: [], authStatus: {}, chatProtocol: { requests: live } };
    new Function('snapshot', 'state', 'ChatState', 'normalizeChatRequestProjectDraft', 'chatBindingNonce', 'priorById', 'priorByConv', code)(
      snapshot, { codex }, ChatState, row => ({ ...row }), () => 'n1', new Map(), new Map());
    assert.equal(codex.threadDrafts.other, '다른 방 글');
    return [codex.threadDrafts.room, codex.threads[0].inputSources.length, codex.threads[0].briefingInputs.length];
  };
  const kept = [words, 1, 1];
  for (const engineId of ['codex', 'claude']) {
    assert.deepEqual(reopen({ engineId }), ['', 0, 0], `${engineId}: closed while it was being sent`);
    assert.deepEqual(reopen({ engineId, status: 'accepted', stored: true }), ['', 0, 0], `${engineId}: taken, its reply not read yet`);
    // Written again by hand after an unconfirmed send, with files, also when talk went on since and the store holds it.
    for (const stored of [false, true]) assert.deepEqual(reopen({ engineId, status: 'unconfirmed', waits: false, stored }), kept);
    // A room that empties its composer at the send has no draft of that send left: these words are new.
    assert.deepEqual(reopen({ engineId, waits: false }), kept);
    // The Claude account changed under the send: the room says the draft and the selection are kept.
    for (const status of ['unconfirmed', 'failed']) assert.deepEqual(reopen({ engineId, status }), kept);
    // Typed over and back, or a file added, while it was still being sent.
    assert.deepEqual(reopen({ engineId, act: codex => { codex.threadDraftRevisions.room = 5; } }), kept);
    assert.deepEqual(reopen({ engineId, act: (codex, thread) => { thread.inputSources = [file, { id: 'file-2' }]; } }), [words, 2, 1]);
    // Written on in the meantime: only those words wait in the composer, and what was sent does not go again.
    const wroteOn = codex => { codex.sendingDrafts = { room: { threadId: 'room', messageId: null, typed: '납기도 봐 줘' } }; };
    assert.deepEqual(reopen({ engineId, act: wroteOn }), ['납기도 봐 줘', 0, 0]);
    assert.deepEqual(reopen({ engineId, act: (codex, thread) => { wroteOn(codex); thread.inputSources = [file, { id: 'file-2' }]; } }), ['납기도 봐 줘', 1, 0], 'a file attached for them waits too');
    // This window is still making the send: it clears its own draft.
    assert.deepEqual(reopen({ engineId, live: { r: { status: 'submitting' } } }), kept);
  }
  assert.match(cut('        const registerPending = () => {', '        if (!briefingProof && !submittedBoard) { registerPending(); emit(); }'),
    /if \(!submittedBoard && submittedWasCleared && engineId !== 'claude'\) \{[\s\S]*\} else if \(submittedWasCleared\) \{\s*\/\/[^\n]*\n\s*\(state\.codex\.draftsBeingSent \|\|= \{\}\)\[activeThread\.id\] = \{ requestId, draft: submittedDraft \}/);
  assert.match(surface, /if \(state\.codex\.draftsBeingSent\?\.\[activeThread\.id\]\?\.requestId === requestId\) delete state\.codex\.draftsBeingSent\[activeThread\.id\];/);
});

test('words typed while a send is still being prepared are kept when the Desk closes right then', () => {
  const line = cut('        threadDrafts: state.codex.sendingDrafts ? ', ' hudView: state.codex.hudView,');
  const save = codex => new Function('state', 'ChatState', `return {${line}}.threadDrafts`)({ codex }, ChatState);
  const sending = typed => ({ threadDrafts: { room: '견적 봐 줘', other: '다른 방 글' }, sendingDrafts: { room: { threadId: 'room', messageId: 'going', typed } } });
  assert.deepEqual(save(sending('납기도')), { room: '견적 봐 줘\n납기도', other: '다른 방 글' }, 'the next words follow the ones on their way');
  assert.deepEqual(save(sending('')), { room: '견적 봐 줘', other: '다른 방 글' });
  assert.deepEqual(save({ threadDrafts: { room: '' }, sendingDrafts: { room: { typed: '납기도' } } }), { room: '납기도' });
  assert.deepEqual(save({ threadDrafts: { room: '쓰던 글' } }), { room: '쓰던 글' });
  // Typing then saves the desk like any other typing: a crash loses no more than a quit.
  let saves = 0;
  const codex = sending('');
  new Function('state', 'scheduleDeskSessionSave', 'getCodexThreadDraft', `return ({ ${cut('      setDraft(draft, threadId = state.codex.activeThreadId) {', '      captureManualSendOwner(threadId) {')} })`)(
    { codex }, () => { saves++; }, () => '').setDraft('납기도', 'room');
  assert.deepEqual([codex.sendingDrafts.room.typed, codex.threadDrafts.room, saves], ['납기도', '견적 봐 줘', 1]);
});

test('an Agent that finished before the Desk closed does not read as still working', () => {
  const route = { status: 'started', reason: 'mentioned', requestId: 'r2~aa', code: null, at: 1 }, member = { profileId: 'checker', roomId: 'room' };
  const run = (status, requestId = 'r2~aa') => ({ localHistory: true, requestId, status });
  const shown = (runs, routes = { checker: route, other: route }) => { const next = BoardThread.settleBoardRoutes({ id: 'room', boardRoutes: routes }, runs, member);
    assert.equal(next.other, routes.other, 'only the Agent whose record was read');
    return BoardThread.boardMemberState('checker', { routes: next }); };
  assert.deepEqual(BoardThread.boardMemberState('checker', { routes: { checker: route } }), { kind: 'active', label: '작업 중' }, 'accepted a moment ago, no run yet');
  assert.deepEqual(shown([run('failed', 'r1~aa'), run('completed')]), { kind: 'done', label: '완료' });
  for (const status of ['failed', 'interrupted', 'cancelled', 'unavailable']) assert.deepEqual(shown([run(status)]), { kind: 'blocked', label: '막힘' });
  // The Desk closed in the middle and the store cannot say how it ended: nothing is claimed.
  assert.equal(shown([run('unknown')]), null);
  // Still going, or the record is of an earlier request: as it was.
  for (const runs of [[run('running')], [run('completed', 'r1~aa')], []]) assert.deepEqual(shown(runs), { kind: 'active', label: '작업 중' });
  // A run of this window says more than the note.
  assert.deepEqual(BoardThread.boardMemberState('checker', { routes: { checker: { ...route, status: 'completed' } }, runs: [{ status: 'running', requestId: 'r3~aa', board: { profileId: 'checker' } }] }), { kind: 'active', label: '작업 중' });
  const waiting = { checker: { ...route, status: 'deferred' }, other: route };
  assert.equal(BoardThread.settleBoardRoutes({ id: 'room', boardRoutes: waiting }, [run('completed')], member), waiting);
  assert.match(cut('    async function restoreBoardMemberAnswers(summary) {', '    // A list page can precede its detail'), /boardRoutes: BoardThread\.settleBoardRoutes\(room, \[\.\.\.runs\.values\(\)\], member\)/);
});

test('writing several lines keeps the newest message in view, and a log left further up stays there', () => {
  const code = `${cut('            const resizeComposer = (preserveViewport = true) => {', '              const readiness = ChatState.chatThreadReadiness(activeThread, codex);')} }; return resizeComposer;`;
  const write = (away, heights) => {
    const style = { maxHeight: 'none', minHeight: '32px', paddingTop: '0', paddingBottom: '0' }, view = { getComputedStyle: () => style }, ownerDocument = { defaultView: view };
    let wanted = 32, top = 0;
    const input = { isConnected: true, value: '', ownerDocument, style: { now: '32px', get height() { return this.now; }, set height(value) { this.now = value; log.scrollTop = top; } }, get scrollHeight() { return wanted; }, get offsetHeight() { return this.style.height === 'auto' ? 32 : parseFloat(this.style.height); } };
    // The log gets what the composer leaves, and like a browser never holds a position past its end.
    const log = { ownerDocument, scrollHeight: 900, get clientHeight() { return 460 - input.offsetHeight; }, get scrollTop() { return top; }, set scrollTop(value) { top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)); } };
    const pane = { children: [log], querySelector: () => log }, footer = { ownerDocument, get offsetHeight() { return input.offsetHeight; } };
    const main = { clientHeight: 600, dataset: {}, children: [pane, footer], querySelector: () => pane };
    input.closest = selector => (selector === '.egd-codex-chat-main' ? main : footer);
    const resize = new Function('input', 'composerViewport', 'boardDestination', 'compositionInProgress', 'boardInputState', 'activeThread', 'codex', 'ChatState', 'ChatHistoryView', `let boardPreview; ${code}`)(
      input, { snapshot: () => null, resized() {} }, null, false, { composing: new Set() }, {}, {}, ChatState, ChatHistoryView);
    log.scrollTop = 900 - away; const start = log.scrollTop, gaps = [];
    for (const height of heights) { wanted = height; resize(); gaps.push(log.scrollHeight - log.clientHeight - log.scrollTop); }
    return { gaps, moved: log.scrollTop - start };
  };
  assert.deepEqual(write(0, [51, 51, 71, 71, 90, 32]).gaps, [0, 0, 0, 0, 0, 0]);
  // 900 high, 428 seen: 30 short of the end, then far up. Reading there is not disturbed.
  for (const away of [458, 700]) assert.equal(write(away, [71, 71]).moved, 0);
});
