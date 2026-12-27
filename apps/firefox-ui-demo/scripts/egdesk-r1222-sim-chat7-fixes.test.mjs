import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as AccountSettings from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const shown = value => ChatState.chatOperationalNotice(value);

test("a line that already says in Korean what happened does not go on in the browser's own English", () => {
  const english = 'NetworkError when attempting to fetch resource.';
  for (const [said, reads] of [
    [`접수 여부를 확인하지 못했습니다. 자동으로 다시 보내지 않습니다. ${english}`, '접수 여부를 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.'],
    [`상태를 확인하지 못했습니다: ${english}`, '상태를 확인하지 못했습니다.'],
    [`중지 여부를 확인하지 못했습니다: ${english}`, '중지 여부를 확인하지 못했습니다.'],
    [`중지 여부를 확인하지 못했습니다: The operation was aborted. `, '중지 여부를 확인하지 못했습니다.'],
    [`자료를 준비하지 못해 전송하지 않았습니다: ${english}`, '자료를 준비하지 못해 전송하지 않았습니다.'],
  ]) assert.deepEqual(shown(said), { text: reads, detail: null });
  assert.equal(shown(english).detail, english, 'with no Korean before it, the original stays under 자세히');
  assert.equal(shown('상태를 확인하지 못했습니다: Codex app-server is offline').text, '상태를 확인하지 못했습니다: Codex app-server is offline', "the bridge's own reason stays");
  assert.equal(AccountSettings.engineProfileErrorText(new TypeError(english)), '계정 설정을 바꾸지 못했습니다: 연결 프로그램 오류');
  assert.equal(AccountSettings.accountActionOutcome('signout', null, { error: english }).text, '로그아웃하지 못했습니다: 연결 프로그램 오류');
});

test("the app's own Korean guidance is shown as written however long; long English from an engine is still folded", () => {
  const literals = [...source.matchAll(/error\.message = '((?:이 대화는 웹 카드 없이 시작해서|이 대화는 예전에 시작해서|기록 없이 시작한 대화에는|이 대화를 웹 카드만 다루도록|이 Claude 대화의 시작 폴더를)[^']+)'/g)].map(match => match[1]);
  const guides = [...literals, ChatState.claudeContextSendErrorText('CLAUDE_CONTEXT_READER_UNSUPPORTED', 'claude'), ChatState.chatStatelessEndedText('THREAD_NOT_FOUND', { stateless: true }),
    BoardThread.boardSendErrorText('BOARD_ENGINE_UNSUPPORTED'), BoardThread.boardSendErrorText('BOARD_AGENT_ENGINE_MISMATCH')];
  assert.equal(guides.length, 9);
  for (const guide of guides) {
    assert.ok(guide.length > 90, guide);
    assert.deepEqual(shown(guide), { text: guide, detail: null });
  }
  for (const raw of [`상태를 확인하지 못했습니다: ${'The model provider returned an unexpected response while streaming. '.repeat(2)}`,
    `실패: {"error":{"message":"${'요청 '.repeat(40)}"}}`, `${'오류 '.repeat(120)}`, `${'오류 내용 '.repeat(20)}\n    at send (codex.js:10)`]) {
    assert.deepEqual(shown(raw), { text: '문제가 발생했습니다. 자세히를 확인해 주세요.', detail: raw });
  }
});

test('an engine that no longer has the conversation says so in the words the app already has for it', () => {
  for (const message of ['no rollout found for thread id 0199-abc', 'thread not found: 0199-abc']) {
    for (const code of [undefined, null, 'CHAT_ERROR']) {
      assert.equal(ChatState.bridgeErrorDisplayText(Object.assign(new Error(message), { code })), ChatState.BRIDGE_ERROR_TEXTS.THREAD_NOT_FOUND);
    }
  }
  assert.equal(ChatState.runErrorNotice({ message: 'no rollout found for thread id 0199-abc' }).text, ChatState.BRIDGE_ERROR_TEXTS.THREAD_NOT_FOUND);
  assert.equal(ChatState.bridgeErrorDisplayText(new Error('file not found')), null);
});

test('an approval the app refused says it was refused, not that nobody knows whether it arrived', async () => {
  const start = source.indexOf('      async replyApproval({'), end = source.indexOf('      async replyUserInput({', start);
  assert.ok(start > 0 && end > start);
  let ended;
  const reply = async (failure, decision = 'accept') => {
    const approval = { approvalId: 'a', choices: ['accept', 'decline'] }, run = { runId: 'r', conversationId: 'c', pendingApprovals: [approval] };
    const bridge = vm.runInNewContext(`({${source.slice(start, end)}})`, { protocol: { runs: { [ChatState.runKey('c', 'r')]: run } }, emit() {}, JSON, Error,
      ChatState: { ...ChatState, approvalRequestFor: () => ({ approvalId: 'a' }) }, epochScope: { begin: () => ({}), valid: () => true, finish() {} },
      fetchJson: async () => { throw Object.assign(new Error('refused'), failure); } });
    assert.equal(await bridge.replyApproval({ approvalId: 'a', conversationId: 'c', runId: 'r', decision }), false);
    ended = approval.stale;
    return approval.error;
  };
  assert.equal(await reply({ code: 'PROFILE_CEILING_FORBIDDEN', status: 403 }), ChatState.bridgeReasonText({ code: 'PROFILE_CEILING_FORBIDDEN' }));
  assert.equal(await reply({ code: 'COMMAND_RISK_SESSION_FORBIDDEN', status: 403 }), '위험한 명령이라 이번 한 번만 허용할 수 있습니다.');
  assert.equal(await reply({ code: 'BRIDGE_INTERNAL_ERROR', status: 500, message: 'Bridge request could not be completed' }), ChatState.CHAT_REPLY_DELIVERY_COPY.failed);
  assert.equal(await reply({ code: 'APPROVAL_DELIVERY_FAILED', status: 502 }), ChatState.CHAT_REPLY_DELIVERY_COPY.failed, 'a delivery nobody can vouch for still says so');
  assert.equal(ended, false);
  assert.equal(await reply({ code: 'STALE_APPROVAL', status: 409 }), '이 요청은 이미 끝나서 허용할 수 없습니다. 아직 필요하면 다시 해 달라고 적어 주세요.');
  assert.equal(ended, true);
  assert.equal(await reply({ code: 'STALE_APPROVAL', status: 409 }, 'decline'), '이 요청은 이미 끝나서 거절할 수 없습니다.');
  assert.equal(await reply({ code: 'NATIVE_RUN_UNBOUND', status: 409 }), ChatState.BRIDGE_ERROR_TEXTS.NATIVE_RUN_UNBOUND);
  assert.equal(ended, false, 'refused, but it still waits: it can still be declined');
});
