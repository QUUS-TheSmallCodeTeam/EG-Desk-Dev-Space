import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function extractOpenPublishedOutput() {
  const body = surfaceSource.match(/      async openPublishedOutput\(threadId, messageId, output, options = \{\}\) \{\n([\s\S]*?)\n      \},/)?.[1];
  assert.ok(body, 'openPublishedOutput must exist in eg-desk-surface.uc.js');
  return new Function(
    'threadId', 'messageId', 'output', 'options',
    'getCodexThreadById', 'state', 'ChatState', 'fetchJson', 'codexMessageAuthorLabel', 'spawnResultCard',
    `return (async () => {\n${body}\n})();`,
  );
}

const OUT_V1_ID = '11111111-1111-4111-8111-111111111111';
const OUT_V2_ID = '22222222-2222-4222-8222-222222222222';
const outV1 = {
  id: OUT_V1_ID,
  outputKey: 'q3-report',
  version: 1,
  title: '3분기 보고서',
  conversationId: 'conv-1',
  runId: 'run-1',
  answerId: 'conv-1/run-1',
  createdAt: 1000,
};
const outV2 = {
  id: OUT_V2_ID,
  outputKey: 'q3-report',
  version: 2,
  title: '3분기 보고서 (수정)',
  conversationId: 'conv-1',
  runId: 'run-2',
  answerId: 'conv-1/run-2',
  createdAt: 2000,
};

test('openPublishedOutput ignores stale out-of-order v1 after v2, still allows explicit v1 re-open, and aborts if room disappeared', async () => {
  const runOpen = extractOpenPublishedOutput();
  const thread = {
    id: 'room-1',
    title: '보고서 방',
    engineId: 'codex',
    conversationId: 'conv-1',
    messages: [
      { id: 'msg-1', role: 'assistant', conversationId: 'conv-1', runId: 'run-1', answerId: 'conv-1/run-1', content: 'v1' },
      { id: 'msg-2', role: 'assistant', conversationId: 'conv-1', runId: 'run-2', answerId: 'conv-1/run-2', content: 'v2' },
    ],
  };
  let threads = [thread];
  const state = { codex: { threads } };
  const spawned = [];
  const pending = new Map();
  const fetchJson = (url) => new Promise((resolve, reject) => {
    pending.set(url, { resolve, reject });
  });
  const invoke = (msgId, out) => runOpen(
    'room-1', msgId, out, {},
    (codex, id) => codex.threads.find(t => t.id === id) || null,
    state, Chat, fetchJson, () => 'Codex',
    (args) => { spawned.push(args.record.source.outputId); return { id: 'card-1', _resultRecord: args.record }; },
  );

  // 1) User clicks v1, then clicks v2; v2 resolves first, then v1 resolves late -> v1 must NOT overwrite v2.
  const p1 = invoke('msg-1', outV1);
  const p2 = invoke('msg-2', outV2);
  const urlV1 = [...pending.keys()].find(u => u.includes(OUT_V1_ID));
  const urlV2 = [...pending.keys()].find(u => u.includes(OUT_V2_ID));
  assert.ok(urlV1 && urlV2);

  pending.get(urlV2).resolve({ output: outV2, markdown: '# v2 body' });
  const r2 = await p2;
  assert.equal(r2?._resultRecord?.source?.outputId, OUT_V2_ID);

  pending.get(urlV1).resolve({ output: outV1, markdown: '# v1 body' });
  const r1 = await p1;
  assert.equal(r1, null, 'stale out-of-order v1 response must be ignored');
  assert.deepEqual(spawned, [OUT_V2_ID]);

  // 2) Explicit re-open of v1 after v2 is still allowed.
  pending.clear();
  const p3 = invoke('msg-1', outV1);
  const urlV1Again = [...pending.keys()].find(u => u.includes(OUT_V1_ID));
  pending.get(urlV1Again).resolve({ output: outV1, markdown: '# v1 explicit' });
  const r3 = await p3;
  assert.equal(r3?._resultRecord?.source?.outputId, OUT_V1_ID);
  assert.deepEqual(spawned, [OUT_V2_ID, OUT_V1_ID]);

  // 3) If room is removed while GET is in flight, stale response does not spawn a card.
  pending.clear();
  const p4 = invoke('msg-2', outV2);
  const urlV2Gone = [...pending.keys()].find(u => u.includes(OUT_V2_ID));
  state.codex.threads = [];
  pending.get(urlV2Gone).resolve({ output: outV2, markdown: '# v2 gone room' });
  const r4 = await p4;
  assert.equal(r4, null, 'removed room must not spawn result card from stale response');
  assert.deepEqual(spawned, [OUT_V2_ID, OUT_V1_ID]);
});

test('findResultCardMessage prefers exact messageId and outputId over first assistant message with same answerId/runId', () => {
  const firstMsg = {
    id: 'msg-mid',
    role: 'assistant',
    conversationId: 'conv-1',
    runId: 'run-1',
    answerId: 'conv-1/run-1',
    content: '중간 안내',
  };
  const secondMsg = {
    id: 'msg-final',
    role: 'assistant',
    conversationId: 'conv-1',
    runId: 'run-1',
    answerId: 'conv-1/run-1',
    content: '최종 보고서를 게시했습니다.',
    outputs: [outV1],
  };
  const thread = { id: 'room-1', conversationId: 'conv-1', messages: [firstMsg, secondMsg] };

  // Opened from secondMsg: must jump back to secondMsg, not firstMsg.
  const byMessageId = Chat.findResultCardMessage([thread], {
    threadId: 'room-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    answerId: 'conv-1/run-1',
    messageId: 'msg-final',
    outputId: OUT_V1_ID,
  });
  assert.equal(byMessageId?.message?.id, 'msg-final', 'exact messageId must win over first assistant bubble');

  // When messageId changed on restore, outputId still pins the message carrying that output.
  const byOutputId = Chat.findResultCardMessage([thread], {
    threadId: 'room-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    answerId: 'conv-1/run-1',
    messageId: 'msg-old-regenerated',
    outputId: OUT_V1_ID,
  });
  assert.equal(byOutputId?.message?.id, 'msg-final', 'outputId must locate the publishing message when messageId changed');
});
