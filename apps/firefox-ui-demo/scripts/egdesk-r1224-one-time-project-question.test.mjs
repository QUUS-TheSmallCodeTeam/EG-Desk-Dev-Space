// r1224: '기록 없이 시작'을 켠 대화의 첫 말은, 보내기 전에 다른 프로젝트에서 하라는 말인지 묻는 판단으로도 나가지 않는다.
// 첫 말에는 아직 대화 번호가 없어 다리 프로그램이 알아볼 수 없으므로 화면이 묻지 않고 바로 보낸다. 여느 대화는 전처럼 묻는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSurfaceSource } from './egdesk-surface-source.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const surface = readSurfaceSource();
function method(head) {
  const start = surface.indexOf(head);
  assert.ok(start >= 0, `method not found: ${head}`);
  let depth = 0, i = surface.indexOf('{', start + head.length - 1);
  for (; i < surface.length; i++) if (surface[i] === '{') depth++; else if (surface[i] === '}' && --depth === 0) break;
  return surface.slice(start, i + 1);
}

/** 한 대화에서 보내기를 누른다: 물은 글과 보낸 수. */
async function press(thread) {
  const asked = [], sends = [];
  const room = { status: 'ready', value: { status: 'connected' } };
  const names = { state: { codex: { activeThreadId: 'th1', activityRoomGeneration: 0, threadDrafts: { th1: '이번엔 다른 프로젝트에서 해 줘' }, threadDraftRevisions: { th1: 1 } } }, ChatState,
    getActiveCodexThread: () => thread, getCodexThreadById: () => thread, getCodexThreadDraft: (s, id) => s.threadDrafts[id], chatRequestProjectSelection: () => ({ target: null, invalid: false }), chatRoomProjectState: () => room,
    chatRequestProjectCandidates: () => [{ boardId: 'b1', title: '다른 프로젝트' }], threadBusy: () => false, chatRoomProjectSendBlock: () => null, memoAskSendReservations: new Map(),
    runProjectTalkModule: () => ({ runProjectAskPlan: ({ content }) => { asked.push(content); return null; } }), runProjectTalkController: () => ({ asking: () => false, held: () => null, ask() {}, drop() {}, settle() {}, done() {} }) };
  const bridge = new Function(...Object.keys(names), `return ({ ${method('      goesOnStateless(thread) {')}, ${method('      async runProjectTalkSend(options = {}) {')} });`)(...Object.values(names));
  Object.assign(bridge, { async sendMessage(options) { sends.push(options.runProjectTalkDone); return { requestId: 'req-1', accepted: true }; } });
  await bridge.runProjectTalkSend({ visibleDraft: '이번엔 다른 프로젝트에서 해 줘' });
  return { asked: asked.length, sends };
}

test("'기록 없이 시작'한 대화에서 보낸 말은 다른 프로젝트에서 하라는 말인지 묻지 않고 바로 보낸다", async () => {
  assert.deepEqual(await press({ id: 'th1', type: 'dm', startStateless: true }), { asked: 0, sends: [true] }, '첫 말');
  assert.deepEqual(await press({ id: 'th1', type: 'dm', conversationId: 'cid', stateless: true }), { asked: 0, sends: [true] }, '이어 한 말');
  assert.deepEqual(await press({ id: 'th1', type: 'dm' }), { asked: 1, sends: [true] }, '여느 대화는 전과 같다');
});
