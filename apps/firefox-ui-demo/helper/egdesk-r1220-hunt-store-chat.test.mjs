// 임시 이름(승인 대기): Round 2026-12-20 hunt-store regression tests for egdesk-chat-store.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const T = 1_800_000_000_000

function openFixture(t, scope = 'desktop/hunt-store-chat') {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-store-chat-')
  const store = openChatStore({ dataDir, ownerScope: scope })
  t.after(() => {
    try { store.close() } catch {}
    rmSync(dataDir, { recursive: true, force: true })
  })
  return { dataDir, store }
}

test('HUNT-CHAT-01: importSnapshot and appendEvent accept null localRunId/localMessageId per checkpoint contract', t => {
  const { store } = openFixture(t)
  const imported = store.importSnapshot({
    clientThreadId: 'imp-null-ids',
    importId: 'imp-1',
    snapshot: {
      protocolVersion: 2,
      conversationId: 'nat-imp-1',
      truncated: false,
      historyComplete: true,
      runs: [{
        localRunId: null,
        runId: 'nr-imp-1',
        requestId: 'req-imp-1',
        status: 'completed',
        messages: [{ localMessageId: null, role: 'user', text: 'Imported user message', status: 'complete' }],
      }],
    },
  })
  assert.equal(imported.imported, true)
  const runs = store.listRuns('imp-null-ids').runs
  assert.equal(runs.length, 1)
  assert.match(runs[0].localRunId, /^lr-/)
  const msgs = store.listMessages('imp-null-ids').messages
  assert.equal(msgs.length, 1)
  assert.match(msgs[0].localMessageId, /^lm-/)

  store.createConversation({ clientThreadId: 'cp-null-ids', createdAt: T })
  store.appendEvent({
    clientThreadId: 'cp-null-ids',
    eventKey: 'ev-1',
    ts: T + 1,
    event: 'run.updated',
    localRunId: 'lr-explicit',
    runCheckpoint: {
      localRunId: null,
      runId: 'nr-cp-1',
      status: 'inProgress',
      messages: [{ localMessageId: null, role: 'assistant', text: 'Streaming', status: 'streaming' }],
    },
  })
  assert.equal(store.getLatestRun('cp-null-ids').localRunId, 'lr-explicit')
  assert.equal(store.listMessages('cp-null-ids').messages.length, 1)
  assert.match(store.listMessages('cp-null-ids').messages[0].localMessageId, /^lm-/)

  // Non-null mismatched local IDs must still fail with 409 conflict.
  assert.throws(() => store.appendEvent({
    clientThreadId: 'cp-null-ids',
    eventKey: 'ev-mismatch-run',
    ts: T + 2,
    event: 'run.updated',
    localRunId: 'lr-explicit',
    runCheckpoint: { localRunId: 'lr-other', runId: 'nr-cp-1', status: 'inProgress', messages: [] },
  }), { code: 'RUN_CONFLICT', httpStatus: 409 })
  assert.throws(() => store.appendMessage({
    clientThreadId: 'cp-null-ids',
    eventKey: 'ev-mismatch-msg',
    ts: T + 3,
    localMessageId: 'lm-explicit',
    message: { id: 'm1', localMessageId: 'lm-wrong', role: 'assistant', text: 'bad', status: 'streaming' },
  }), { code: 'MESSAGE_CONFLICT', httpStatus: 409 })
})

test('HUNT-CHAT-02: bindNative rejects claiming a native conversationId owned by another room segment', t => {
  const { store } = openFixture(t)
  store.createConversation({ clientThreadId: 'room-owner', createdAt: T })
  store.bindNative({ clientThreadId: 'room-owner', engineId: 'codex', engineProfileId: 'acct-1', conversationId: 'nat-seg-1' })
  store.switchRoomAccount({ clientThreadId: 'room-owner', engineProfileId: 'acct-2', memoryOwnerKey: 'own-1' })

  store.createConversation({ clientThreadId: 'room-other', createdAt: T + 1 })
  assert.throws(
    () => store.bindNative({ clientThreadId: 'room-other', engineId: 'codex', engineProfileId: 'acct-1', conversationId: 'nat-seg-1' }),
    { code: 'NATIVE_MAPPING_CONFLICT', httpStatus: 409 },
  )
  assert.equal(store.getConversation('room-other').conversationId, null)
  assert.equal(store.segmentOf('nat-seg-1').clientThreadId, 'room-owner')

  // The same room that switched accounts must not rebind its retired segment onto the new account slot.
  assert.throws(
    () => store.bindNative({ clientThreadId: 'room-owner', engineId: 'codex', engineProfileId: 'acct-2', conversationId: 'nat-seg-1' }),
    { code: 'NATIVE_MAPPING_CONFLICT', httpStatus: 409 },
  )
  assert.equal(store.getConversation('room-owner').conversationId, null)
})

test('HUNT-CHAT-03: listTalkReceiptWindow returns newest 200 receipts in chronological order when over 200 exist', t => {
  const { store } = openFixture(t)
  store.createConversation({ clientThreadId: 'room-talk', createdAt: T })
  for (let i = 1; i <= 205; i++) {
    store.recordMemoTalk({
      clientThreadId: 'room-talk',
      runId: `r-${String(i).padStart(3, '0')}`,
      answerId: `a-${i}`,
      action: 'create',
      memoId: `m-${i}`,
      text: `memo ${i}`,
      ts: T + i,
    })
  }
  const win = store.listTalkReceiptWindow('room-talk', { turns: 3 })
  assert.equal(win.rows.length, 200)
  assert.equal(win.rows[0].runId, 'r-006')
  assert.equal(win.rows.at(-1).runId, 'r-205')
})

test('HUNT-CHAT-04: recordRequestOutcome rejects outcomes whose toJSON serializes to a non-object', t => {
  const { store } = openFixture(t)
  store.createConversation({ clientThreadId: 'room-outcome', createdAt: T })
  store.acceptRequest({
    clientThreadId: 'room-outcome',
    requestId: 'req-1',
    fingerprint: 'fp-1',
    ts: T + 1,
    localMessageId: 'lm-1',
    message: { role: 'user', text: 'hello' },
  })
  for (const raw of ['not-an-object', ['arr'], null, 42]) {
    const sneaky = {}
    Object.defineProperty(sneaky, 'toJSON', { value: () => raw })
    assert.throws(
      () => store.recordRequestOutcome({ clientThreadId: 'room-outcome', requestId: 'req-1', ts: T + 2, outcome: sneaky }),
      { code: 'INVALID_CHAT_RECORD', httpStatus: 400 },
    )
  }
  assert.equal(store.getRequest({ clientThreadId: 'room-outcome', requestId: 'req-1' }).outcome, null)
})

test('HUNT-CHAT-05: projectMessage prevents flipping role or moving an existing message to another requestId', t => {
  const { store } = openFixture(t)
  store.createConversation({ clientThreadId: 'room-msg', createdAt: T })
  store.acceptRequest({
    clientThreadId: 'room-msg',
    requestId: 'req-orig',
    fingerprint: 'fp-1',
    ts: T + 1,
    localMessageId: 'lm-user-1',
    message: { role: 'user', text: 'Original prompt' },
  })
  assert.throws(
    () => store.appendMessage({
      clientThreadId: 'room-msg',
      eventKey: 'ev-flip',
      ts: T + 2,
      localMessageId: 'lm-user-1',
      requestId: 'req-orig',
      message: { role: 'assistant', text: 'Hijacked role' },
    }),
    { code: 'MESSAGE_CONFLICT', httpStatus: 409 },
  )
  // A later checkpoint carrying an existing message (e.g. an in-run reply/message inside a parent turn)
  // must preserve the original requestId rather than overwriting it.
  store.appendMessage({
    clientThreadId: 'room-msg',
    eventKey: 'ev-req-move',
    ts: T + 3,
    localMessageId: 'lm-user-1',
    requestId: 'req-other',
    message: { role: 'user', text: 'Original prompt' },
  })
  const saved = store.getMessage('room-msg', 'lm-user-1')
  assert.equal(saved.role, 'user')
  assert.equal(saved.requestId, 'req-orig')
  assert.equal(saved.text, 'Original prompt')

  // Omitting localRunId on a later update must keep existing public_json.localRunId consistent with the column.
  store.appendMessage({
    clientThreadId: 'room-msg',
    eventKey: 'ev-run-init',
    ts: T + 4,
    localMessageId: 'lm-asst-run',
    localRunId: 'lr-orig',
    message: { role: 'assistant', text: 'Working', status: 'streaming' },
  })
  store.appendMessage({
    clientThreadId: 'room-msg',
    eventKey: 'ev-run-omit',
    ts: T + 5,
    localMessageId: 'lm-asst-run',
    message: { role: 'assistant', text: 'Done', status: 'complete' },
  })
  assert.equal(store.getMessage('room-msg', 'lm-asst-run').localRunId, 'lr-orig')
})

test('HUNT-CHAT-06: appendEvent stores explicit runId on runs row when runCheckpoint.runId is null', t => {
  const { store } = openFixture(t)
  store.createConversation({ clientThreadId: 'room-runid', createdAt: T })
  store.appendEvent({
    clientThreadId: 'room-runid',
    eventKey: 'ev-run-1',
    ts: T + 1,
    event: 'run.updated',
    localRunId: 'lr-1',
    runId: 'nr-explicit',
    runCheckpoint: { runId: null, status: 'inProgress', messages: [{ role: 'assistant', text: 'Hi', status: 'streaming' }] },
  })
  const found = store.getNativeRunCheckpoint('room-runid', 'nr-explicit')
  assert.ok(found, 'getNativeRunCheckpoint must find run by explicit event runId')
  assert.equal(found.localRunId, 'lr-1')
  assert.equal(found.runId, 'nr-explicit', 'public_json.runId must match runs.run_id')
  const msgEvent = store.listEvents('room-runid').events.find(e => e.event === 'message.checkpoint')
  assert.equal(msgEvent?.runId, 'nr-explicit', 'message.checkpoint event must inherit explicit runId')
})

test('HUNT-CHAT-07: previousPublicAnswerRun uses user message first_seq even after later re-projection', t => {
  const { store } = openFixture(t)
  store.createConversation({ clientThreadId: 'room-prev', createdAt: T })
  store.acceptRequest({
    clientThreadId: 'room-prev',
    requestId: 'req-1',
    fingerprint: 'fp-1',
    ts: T + 1,
    localMessageId: 'u1',
    message: { role: 'user', text: 'Question 1' },
  })
  store.appendMessage({
    clientThreadId: 'room-prev',
    eventKey: 'a1-done',
    ts: T + 2,
    localMessageId: 'a1',
    localRunId: 'run-1',
    requestId: 'req-1',
    message: { role: 'assistant', phase: 'final_answer', text: 'Answer 1', status: 'complete', completionConfirmed: true },
  })
  assert.equal(store.previousPublicAnswerRun('room-prev', 'u1'), null)

  store.appendMessage({
    clientThreadId: 'room-prev',
    eventKey: 'u1-reproj',
    ts: T + 3,
    localMessageId: 'u1',
    requestId: 'req-1',
    message: { role: 'user', text: 'Question 1', messageId: 'nat-u1' },
  })
  assert.equal(store.previousPublicAnswerRun('room-prev', 'u1'), null)

  store.acceptRequest({
    clientThreadId: 'room-prev',
    requestId: 'req-2',
    fingerprint: 'fp-2',
    ts: T + 4,
    localMessageId: 'u2',
    message: { role: 'user', text: 'Question 2' },
  })
  assert.equal(store.previousPublicAnswerRun('room-prev', 'u2'), 'run-1')
})
