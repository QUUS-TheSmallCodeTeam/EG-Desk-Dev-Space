// 임시 이름(승인 대기) — Round 2026-12-16 CodexChatRuntime / ChatStore / ChatValues deep-audit regression suite.
import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { openChatStore, roomMembersFromLegacy } from './egdesk-chat-store.mjs'
import { MAX_TEXT, publicText } from './codex-chat-values.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const T = 1_800_000_000_000

function openFixtureStore(t, scope = 'desktop/ccr-audit-1216') {
  const dataDir = createPrivateQaTempDirectory('egdesk-ccr-audit-1216-')
  const stores = []
  const open = (overrideScope = scope) => {
    const store = openChatStore({ dataDir, ownerScope: overrideScope })
    stores.push(store)
    return store
  }
  t.after(() => {
    for (const store of stores) {
      try { store.close() } catch {}
    }
    rmSync(dataDir, { recursive: true, force: true })
  })
  return { dataDir, store: open(), open }
}

function makeHarness(override = {}) {
  const { request: overrideRequest, ...rest } = override
  const calls = [], events = [], legacy = [], replies = []
  let turnCount = 0, threadCount = 0
  const defaults = async (method, params) => {
    if (method === 'thread/start') return { thread: { id: `thread-${++threadCount}` }, cwd: '/work', model: 'configured-model' }
    if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
    if (method === 'turn/start') return { turn: { id: `turn-${++turnCount}`, status: 'inProgress', items: [] } }
    if (method === 'turn/interrupt') return {}
    if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
    throw new Error(`Unexpected method: ${method}`)
  }
  const chat = new CodexChatRuntime({
    request: async (method, params, slot) => {
      calls.push({ method, params, slot })
      return (overrideRequest || defaults)(method, params, chat, defaults, slot)
    },
    respond: (...args) => { replies.push(args); return true },
    emit: event => events.push(event),
    emitLegacy: event => legacy.push(event),
    getOwnerKey: () => 'owner-ccr-audit-1216',
    verifyFile: async () => null,
    ...rest,
  })
  chat.setConnection(true)
  const notify = (method, params) => chat.handleNotification({ method, params })
  return { chat, calls, events, legacy, replies, notify }
}

// ============================================================================
// VALUES-01 / VALUES-02 / VALUES-03: codex-chat-values.mjs
// ============================================================================

test('VALUES-01: publicText URL userinfo redaction runs in O(N) without ReDoS and preserves multi-colon parity', { timeout: 5000 }, () => {
  assert.equal(publicText('http://user:pass:extra@example.com/path'), 'http://[REDACTED]@example.com/path')
  assert.equal(publicText('https://alice:s3cr3t@host.local:8443/v1'), 'https://[REDACTED]@host.local:8443/v1')
  assert.equal(publicText('http://example.com:8080/no-at-sign'), 'http://example.com:8080/no-at-sign')

  // Bounded ReDoS probe: unpatched [^\s/@]+:[^\s/@]+@ takes ~700-1000ms at N=28000; patched takes <5ms.
  const hostile = 'http://' + 'a:'.repeat(28000) + 'x'
  const t0 = performance.now()
  const out = publicText(hostile, hostile.length)
  const elapsedMs = performance.now() - t0
  assert.equal(out, hostile)
  assert.ok(elapsedMs < 100, `URL userinfo redaction took ${elapsedMs.toFixed(1)}ms (expected < 100ms, quadratic ReDoS)`)
})

test('VALUES-02: publicText secret-field redaction runs in O(N) without ReDoS and keeps quoted/Korean parity', { timeout: 5000 }, () => {
  assert.equal(publicText('password=topsecret'), 'password=[REDACTED]')
  assert.equal(publicText('api_key: "my-secret-key"'), 'api_key: [REDACTED]')
  assert.equal(publicText('label="password=secret"'), 'label="password=[REDACTED]')
  assert.equal(publicText('설정 확인 token=abc123 완료'), '설정 확인 token=[REDACTED] 완료')

  // Bounded ReDoS probe: unpatched [\w-]*(?:password|...)[\w-]* takes ~1200-1600ms at N=16000; patched takes <10ms.
  const hostile = '_password_'.repeat(16000)
  const t0 = performance.now()
  const out = publicText(hostile, hostile.length)
  const elapsedMs = performance.now() - t0
  assert.equal(out, hostile)
  assert.ok(elapsedMs < 100, `Secret-field redaction took ${elapsedMs.toFixed(1)}ms (expected < 100ms, quadratic ReDoS)`)
})

test('VALUES-03: publicText avoids splitting UTF-16 surrogate pairs on truncation and keeps Infinity unbounded', { timeout: 5000 }, () => {
  // '가나다' = 3 UTF-16 code units; '😀' = 2 UTF-16 code units (indices 3..4). Limit 4 lands mid-pair.
  const truncated = publicText('가나다😀라', 4)
  assert.equal(truncated.isWellFormed(), true, 'truncated string must not end with lone high surrogate')
  assert.equal(truncated, '가나다')

  // Infinity must remain unbounded (used by context-store / native-reader)
  const longWithSecret = '한글😀'.repeat(5000) + ' password=secret'
  const full = publicText(longWithSecret, Infinity)
  assert.equal(full.isWellFormed(), true)
  assert.ok(full.length > MAX_TEXT)
  assert.ok(full.endsWith(' password=[REDACTED]'))
})

// ============================================================================
// STORE-01 / STORE-02 / STORE-03 / STORE-04: egdesk-chat-store.mjs
// ============================================================================

test('STORE-01: publicJson blocks non-enumerable/prototype toJSON and mutating-getter bypasses of PRIVATE_KEYS & depth', { timeout: 5000 }, t => {
  const { store } = openFixtureStore(t)
  store.createConversation({ clientThreadId: 'c-sec', localConversationId: 'loc-c-sec', createdAt: T })

  // 1a. Non-enumerable toJSON() smuggling a PRIVATE_KEYS property
  const smuggled = { id: 'm1', messageId: 'm1', role: 'user', text: 'clean' }
  Object.defineProperty(smuggled, 'toJSON', {
    enumerable: false,
    value() { return { id: 'm1', messageId: 'm1', role: 'user', text: 'clean', apiKey: 'sk-smuggled' } },
  })
  assert.throws(
    () => store.acceptRequest({ clientThreadId: 'c-sec', requestId: 'req-tojson', fingerprint: 'fp-1', ts: T + 1, localMessageId: 'lm-1', message: smuggled }),
    { code: 'PRIVATE_CHAT_PAYLOAD', httpStatus: 400 },
  )

  // 1b. Mutating getter returning clean value on validation visit, then PRIVATE_KEYS on JSON.stringify
  let reads = 0
  const mutating = { id: 'm2', messageId: 'm2', role: 'user', text: 'ok' }
  Object.defineProperty(mutating, 'meta', {
    enumerable: true,
    get() { return ++reads === 1 ? 'benign' : { password: 'leaked-password' } },
  })
  assert.throws(
    () => store.acceptRequest({ clientThreadId: 'c-sec', requestId: 'req-getter', fingerprint: 'fp-2', ts: T + 2, localMessageId: 'lm-2', message: mutating }),
    { code: 'PRIVATE_CHAT_PAYLOAD', httpStatus: 400 },
  )

  // 1c. toJSON() returning undefined must reject cleanly with INVALID_CHAT_RECORD
  const undefMsg = { id: 'm3', role: 'user', text: 'hi' }
  Object.defineProperty(undefMsg, 'toJSON', { enumerable: false, value() { return undefined } })
  assert.throws(
    () => store.acceptRequest({ clientThreadId: 'c-sec', requestId: 'req-undef', fingerprint: 'fp-3', ts: T + 3, localMessageId: 'lm-3', message: undefMsg }),
    { code: 'INVALID_CHAT_RECORD', httpStatus: 400 },
  )

  // 1d. toJSON() returning depth > 64 nested object must reject cleanly with INVALID_CHAT_RECORD
  let deep = { leaf: 1 }
  for (let i = 0; i < 75; i++) deep = { nested: deep }
  const deepMsg = { id: 'm4', role: 'user', text: 'ok' }
  Object.defineProperty(deepMsg, 'toJSON', { enumerable: false, value() { return { id: 'm4', role: 'user', text: 'ok', deep } } })
  assert.throws(
    () => store.acceptRequest({ clientThreadId: 'c-sec', requestId: 'req-deep', fingerprint: 'fp-4', ts: T + 4, localMessageId: 'lm-4', message: deepMsg }),
    { code: 'INVALID_CHAT_RECORD', httpStatus: 400 },
  )
})

test('STORE-02: deleteConversation scrubs room_account_segments from .v4.bak upgrade backup', { timeout: 5000 }, t => {
  const { dataDir, store } = openFixtureStore(t)
  store.createConversation({ clientThreadId: 'room-del', localConversationId: 'loc-del', createdAt: T })
  store.createConversation({ clientThreadId: 'room-keep', localConversationId: 'loc-keep', createdAt: T + 1 })
  store.bindNative({ clientThreadId: 'room-del', conversationId: 'nat-del-1' })
  store.bindNative({ clientThreadId: 'room-keep', conversationId: 'nat-keep-1' })
  store.switchRoomAccount({ clientThreadId: 'room-del', engineProfileId: 'acct-b', memoryOwnerKey: 'owner-b' })
  store.switchRoomAccount({ clientThreadId: 'room-keep', engineProfileId: 'acct-b', memoryOwnerKey: 'owner-b' })

  const sqliteName = readdirSync(dataDir).find(name => name.endsWith('.sqlite'))
  assert.ok(sqliteName)
  const dbPath = path.join(dataDir, sqliteName)
  const bakPath = `${dbPath}.v4.bak`

  // Create a clean single-file backup snapshot simulating a v4->v5 upgrade backup containing room_account_segments.
  store.close()
  copyFileSync(dbPath, bakPath)
  const reopened = openChatStore({ dataDir, ownerScope: 'desktop/ccr-audit-1216' })
  t.after(() => reopened.close())

  const beforeBak = new DatabaseSync(bakPath)
  const beforeDelCount = beforeBak.prepare('SELECT COUNT(*) AS n FROM room_account_segments WHERE local_conversation_id=?').get('loc-del').n
  const beforeKeepCount = beforeBak.prepare('SELECT COUNT(*) AS n FROM room_account_segments WHERE local_conversation_id=?').get('loc-keep').n
  beforeBak.close()
  assert.ok(beforeDelCount >= 1, 'backup must initially hold room_account_segments for room-del')
  assert.ok(beforeKeepCount >= 1, 'backup must initially hold room_account_segments for room-keep')

  const deleted = reopened.deleteConversation('room-del')
  assert.equal(deleted.deleted, true)

  const afterBak = new DatabaseSync(bakPath)
  const afterDelCount = afterBak.prepare('SELECT COUNT(*) AS n FROM room_account_segments WHERE local_conversation_id=?').get('loc-del').n
  const afterKeepCount = afterBak.prepare('SELECT COUNT(*) AS n FROM room_account_segments WHERE local_conversation_id=?').get('loc-keep').n
  afterBak.close()
  assert.equal(afterDelCount, 0, 'deleted conversation room_account_segments must be scrubbed from .v4.bak')
  assert.equal(afterKeepCount, beforeKeepCount, 'other conversation segments in backup must remain untouched')
})

test('STORE-03: roomMembersFromLegacy preserves Korean NFD/NFC participantRoles across normalization forms', { timeout: 5000 }, () => {
  const nfdAdmin = '김민수'.normalize('NFD')
  const nfcAdmin = '김민수'.normalize('NFC')
  const nfcOwner = '박영희'.normalize('NFC')
  const nfdOwner = '박영희'.normalize('NFD')
  assert.notEqual(nfdAdmin, nfcAdmin, 'sanity: NFD and NFC code-unit sequences differ')

  const members = roomMembersFromLegacy({
    participants: [nfdAdmin, nfcOwner],
    participantRoles: { [nfcAdmin]: 'admin', [nfdOwner]: 'owner' },
    createdAt: T,
  })
  const byName = new Map(members.map(m => [m.label.normalize('NFC'), m.role]))
  assert.equal(byName.get(nfcAdmin), 'admin', 'NFD participant must match NFC participantRoles key')
  assert.equal(byName.get(nfcOwner), 'owner', 'NFC participant must match NFD participantRoles key')
})

test('STORE-04: malformed store inputs throw typed ChatStoreError or return null/false cleanly instead of uncaught crashes', { timeout: 5000 }, t => {
  // NUL byte in dataDir
  assert.throws(() => openChatStore({ dataDir: '/tmp/egdesk-bad\0dir', ownerScope: 'scope' }), { code: 'INVALID_STORE_SCOPE', httpStatus: 400 })

  const { dataDir, store } = openFixtureStore(t)
  store.createConversation({ clientThreadId: 'c1', localConversationId: 'shared-local-id', createdAt: T })

  // Duplicate localConversationId on a different clientThreadId -> typed 409 conflict
  assert.throws(
    () => store.createConversation({ clientThreadId: 'c2', localConversationId: 'shared-local-id', createdAt: T + 1 }),
    { code: 'CONVERSATION_CONFLICT', httpStatus: 409 },
  )

  // acceptRequest / appendMessage with null message -> typed INVALID_CHAT_RECORD
  assert.throws(
    () => store.acceptRequest({ clientThreadId: 'c1', requestId: 'r-null', fingerprint: 'fp', ts: T + 2, localMessageId: 'lm-null', message: null }),
    { code: 'INVALID_CHAT_RECORD', httpStatus: 400 },
  )
  assert.throws(
    () => store.appendMessage({ clientThreadId: 'c1', eventKey: 'ev-null-msg', ts: T + 3, localMessageId: 'lm-null-2', message: null }),
    { code: 'INVALID_CHAT_RECORD', httpStatus: 400 },
  )

  // appendEvent with malformed runCheckpoint / messages / checkpoint.requestId -> typed INVALID_CHAT_RECORD
  assert.throws(
    () => store.appendEvent({ clientThreadId: 'c1', eventKey: 'ev-bad-cp-1', ts: T + 4, event: 'run.updated', runCheckpoint: 123 }),
    { code: 'INVALID_CHAT_RECORD', httpStatus: 400 },
  )
  assert.throws(
    () => store.appendEvent({ clientThreadId: 'c1', eventKey: 'ev-bad-cp-2', ts: T + 5, event: 'run.updated', runCheckpoint: { messages: 'not-array' } }),
    { code: 'INVALID_CHAT_RECORD', httpStatus: 400 },
  )
  assert.throws(
    () => store.appendEvent({ clientThreadId: 'c1', eventKey: 'ev-bad-cp-3', ts: T + 6, event: 'run.updated', localRunId: 'lr-1', runCheckpoint: { messages: [null] } }),
    { code: 'INVALID_CHAT_RECORD', httpStatus: 400 },
  )
  assert.throws(
    () => store.appendEvent({ clientThreadId: 'c1', eventKey: 'ev-bad-cp-4', ts: T + 7, event: 'run.updated', localRunId: 'lr-1', runCheckpoint: { requestId: 42, messages: [] } }),
    { code: 'INVALID_CHAT_RECORD', httpStatus: 400 },
  )
  assert.throws(
    () => store.appendEvent({ clientThreadId: 'c1', eventKey: 'ev-bad-cp-5', ts: T + 8, event: 'run.updated', localRunId: 'lr-1', runCheckpoint: { messages: [{ localMessageId: '   ', role: 'user', text: 'x' }] } }),
    { code: 'INVALID_CHAT_RECORD', httpStatus: 400 },
  )

  // listConversations rejects non-string or oversized cursor before Buffer.from
  assert.throws(() => store.listConversations({ cursor: 12345 }), { code: 'INVALID_CHAT_QUERY', httpStatus: 400 })
  assert.throws(() => store.listConversations({ cursor: 'A'.repeat(5000) }), { code: 'INVALID_CHAT_QUERY', httpStatus: 400 })

  // switchRoomAccount validates input shape and slices memoryOwnerKey surrogate-safely
  assert.throws(() => store.switchRoomAccount(null), { code: 'INVALID_CHAT_RECORD', httpStatus: 400 })
  store.bindNative({ clientThreadId: 'c1', conversationId: 'nat-c1-1' })
  const emojiOwner = 'k'.repeat(511) + '😀tail'
  store.switchRoomAccount({ clientThreadId: 'c1', engineProfileId: 'prof-2', memoryOwnerKey: emojiOwner })
  const sqliteForSeg = readdirSync(dataDir).find(name => name.endsWith('.sqlite'))
  const segDb = new DatabaseSync(path.join(dataDir, sqliteForSeg))
  const savedOwnerKey = segDb.prepare('SELECT memory_owner_key FROM room_account_segments WHERE local_conversation_id=?').get('shared-local-id').memory_owner_key
  segDb.close()
  assert.equal(savedOwnerKey.isWellFormed(), true, 'memoryOwnerKey slice must not split UTF-16 surrogate pair')

  // bindTopicAnswer conflicting runId across different requestIds -> typed 409 TOPIC_ANSWER_BINDING
  store.acceptRequest({ clientThreadId: 'c1', requestId: 'req-t1', fingerprint: 'fp-t1', ts: T + 10, localMessageId: 'lm-t1', message: { id: 'lm-t1', role: 'user', text: 'q1' } })
  store.acceptRequest({ clientThreadId: 'c1', requestId: 'req-t2', fingerprint: 'fp-t2', ts: T + 11, localMessageId: 'lm-t2', message: { id: 'lm-t2', role: 'user', text: 'q2' } })
  store.reserveTopicAnswer('c1', 'req-t1')
  store.reserveTopicAnswer('c1', 'req-t2')
  store.bindTopicAnswer('c1', 'req-t1', 'shared-topic-run')
  assert.throws(
    () => store.bindTopicAnswer('c1', 'req-t2', 'shared-topic-run'),
    { code: 'TOPIC_ANSWER_BINDING', httpStatus: 409 },
  )

  // importSnapshot malformed snapshot / run / requestId -> typed INVALID_CHAT_RECORD
  assert.throws(() => store.importSnapshot({ clientThreadId: 'c1', importId: 'imp-1', snapshot: null }), { code: 'INVALID_CHAT_RECORD', httpStatus: 400 })
  assert.throws(() => store.importSnapshot({ clientThreadId: 'c1', importId: 'imp-2', snapshot: { protocolVersion: 2, truncated: false, historyComplete: true, runs: [null] } }), { code: 'INVALID_CHAT_RECORD', httpStatus: 400 })
  assert.throws(() => store.importSnapshot({ clientThreadId: 'c1', importId: 'imp-3', snapshot: { protocolVersion: 2, truncated: false, historyComplete: true, runs: [{ requestId: 99, messages: [] }] } }), { code: 'INVALID_CHAT_RECORD', httpStatus: 400 })

  // Query methods with non-object / non-string IDs fail cleanly or return null/false instead of ERR_INVALID_ARG_TYPE / TypeError
  assert.throws(() => store.getRequest(null), { code: 'INVALID_CHAT_RECORD', httpStatus: 400 })
  assert.equal(store.topicHistoryAdjacent('c1', 0, { bad: 1 }), false)
  assert.equal(store.previousPublicAnswerRun('c1', { bad: 1 }), null)
  assert.equal(store.topicPairSource(null), null)

  // Corrupt event_refs.ref_type = 'toString' -> typed STORE_CORRUPT (500), not uncaught TypeError
  const sqliteName = readdirSync(dataDir).find(name => name.endsWith('.sqlite'))
  const raw = new DatabaseSync(path.join(dataDir, sqliteName))
  const firstEvent = raw.prepare('SELECT seq FROM events WHERE local_conversation_id=? ORDER BY seq ASC LIMIT 1').get('shared-local-id')
  raw.prepare('INSERT INTO event_refs VALUES (?, ?, ?, ?)').run('shared-local-id', firstEvent.seq, 'toString', 'ref-proto')
  raw.close()
  assert.throws(() => store.listEvents('c1'), { code: 'STORE_CORRUPT', httpStatus: 500 })
})

// ============================================================================
// RUNTIME-01 .. RUNTIME-11: codex-chat-runtime.mjs
// ============================================================================

test('RUNTIME-01: streaming messageDelta strips trailing token in O(N) without ReDoS and keeps UTF-16 well-formed', { timeout: 5000 }, async () => {
  const h = makeHarness()
  const sent = await h.chat.send({ message: 'stream test', requestId: 'req-stream-1' })

  // Start a final_answer agentMessage so messageDelta enters the live streaming redaction path.
  await h.notify('item/started', { threadId: sent.conversationId, turnId: sent.runId, item: { id: 'msg-redos', type: 'agentMessage', phase: 'final_answer', text: '' } })

  // Bounded ReDoS probe across streamed deltas (cleanNotification caps single delta to MAX_TEXT,
  // while rawMessages accumulates up to MAX_PUBLIC_EVENT_TEXT). At 40,000 non-whitespace chars + ' ',
  // unpatched raw.replace(/\S+$/, '') takes ~950-1100ms; patched stripTrailingToken takes <5ms.
  for (let i = 0; i < 4; i++) {
    await h.notify('item/agentMessage/delta', { threadId: sent.conversationId, turnId: sent.runId, itemId: 'msg-redos', delta: 'a'.repeat(10000) })
  }
  const t0 = performance.now()
  await h.notify('item/agentMessage/delta', { threadId: sent.conversationId, turnId: sent.runId, itemId: 'msg-redos', delta: ' ' })
  const elapsedMs = performance.now() - t0
  assert.ok(elapsedMs < 100, `messageDelta took ${elapsedMs.toFixed(1)}ms (expected < 100ms, quadratic ReDoS)`)

  // Surrogate-safe truncation on MAX_TEXT boundary across two deltas
  await h.notify('item/started', { threadId: sent.conversationId, turnId: sent.runId, item: { id: 'msg-surr', type: 'agentMessage', phase: 'final_answer', text: '' } })
  await h.notify('item/agentMessage/delta', { threadId: sent.conversationId, turnId: sent.runId, itemId: 'msg-surr', delta: 'x'.repeat(MAX_TEXT - 1) })
  await h.notify('item/agentMessage/delta', { threadId: sent.conversationId, turnId: sent.runId, itemId: 'msg-surr', delta: '😀 tail ' })
  const run = h.chat.runs.get(sent.answerId)
  const msg = run.messages.find(m => m.id === 'msg-surr')
  assert.ok(msg)
  assert.equal(msg.text.isWellFormed(), true, 'streaming message.text must not split UTF-16 surrogate pairs')
})

test('RUNTIME-02: handleServerRequest rejects Object.prototype method names (toString/constructor) without creating fake approvals', { timeout: 5000 }, async () => {
  const h = makeHarness()
  const sent = await h.chat.send({ message: 'proto check', requestId: 'req-proto-1' })

  for (const [idx, method] of ['toString', 'constructor', 'valueOf'].entries()) {
    const rpcId = `rpc-proto-${idx}`
    await h.chat.handleServerRequest({ id: rpcId, method, params: { threadId: sent.conversationId, turnId: sent.runId } })
    const reply = h.replies.find(entry => entry[0] === rpcId)
    assert.ok(reply, `must send JSON-RPC error reply for ${method}`)
    assert.equal(reply[2]?.code, -32601, `${method} must be rejected with -32601`)
  }
  assert.equal(h.chat.pendingApprovals.size, 0, 'prototype method names must never create pending approval cards')
})

test('RUNTIME-03: prototype-key safety in collabAgentToolCall, additionalToolContext, and browserEntry maps', { timeout: 5000 }, async () => {
  const h = makeHarness()
  const sent = await h.chat.send({ message: 'proto item check', requestId: 'req-proto-2' })

  // 3a. collabAgentToolCall status: 'toString' must map to 'unknown', not Object.prototype.toString
  await h.notify('item/completed', {
    threadId: sent.conversationId,
    turnId: sent.runId,
    item: {
      id: 'collab-1',
      type: 'collabAgentToolCall',
      tool: 'spawnAgent',
      status: 'completed',
      receiverThreadIds: ['child-1'],
      agentsStates: { 'child-1': { status: 'toString', message: 'hi' } },
    },
  })
  const run = h.chat.runs.get(sent.answerId)
  const sub = run.subAgents.find(entry => entry.threadId === 'child-1')
  assert.ok(sub)
  assert.equal(sub.state, 'unknown', 'prototype status key must resolve to unknown, not function')

  // 3b. additionalToolContext rejects conflicting own '__proto__' key across two providers
  const p1 = { providerId: 'p1', additionalContext: () => Object.defineProperty({}, '__proto__', { value: { kind: 'a' }, enumerable: true }) }
  const p2 = { providerId: 'p2', additionalContext: () => Object.defineProperty({}, '__proto__', { value: { kind: 'b' }, enumerable: true }) }
  assert.throws(() => h.chat.additionalToolContext(new Map([[p1, {}], [p2, {}]])), { code: 'INVALID_TOOL_PROVIDER', httpStatus: 500 })

  // 3c. browserEntryHosts and browserEntryTitles use null-prototype maps
  const hosts = h.chat.browserEntryHosts({ selectedSources: [] })
  const titles = h.chat.browserEntryTitles({ selectedSources: [] })
  assert.equal(hosts.toString, undefined)
  assert.equal(titles.toString, undefined)
})

test('RUNTIME-04: refuseComputerCall routes through deliverAdapterResponse to per-profile Codex slot and Claude adapter', { timeout: 5000 }, () => {
  // 4a. Claude run must reply via Claude adapter respond(), NOT Codex nativeRespond
  const codexReplies = [], claudeReplies = []
  const codexAdapter = createCodexEngineAdapter({
    request: async () => ({}),
    respond: (...args) => { codexReplies.push(args); return true },
  })
  const claudeAdapter = {
    ...createCodexEngineAdapter({ request: async () => ({}), respond: (...args) => { claudeReplies.push(args); return true } }),
    id: 'claude',
    owns: id => typeof id === 'string' && id.startsWith('claude:'),
    describe: () => ({ id: 'claude', ready: true, profiles: [] }),
    capabilities: () => new Set(),
    isReady: () => true,
    respond: (...args) => { claudeReplies.push(args); return true },
  }
  const hClaude = makeHarness({
    engines: [codexAdapter, claudeAdapter],
    respond: (...args) => { codexReplies.push(args); return true },
  })
  const claudeThread = 'claude-thread-1'
  hClaude.chat.threadEngines.set(claudeThread, 'claude')
  const claudeRun = { conversationId: claudeThread, runId: 'r-cl-1', answerId: `${claudeThread}/r-cl-1`, status: 'inProgress', activities: [], messages: [], artifacts: [], pendingApprovals: [], subAgents: [], clientThreadId: 'ct-cl-1' }
  hClaude.chat.runs.set(claudeRun.answerId, claudeRun)
  const claudeRpcId = `claude:${claudeThread}:req-1`
  hClaude.chat.computerLease = { canAct: () => ({ ok: false, code: 'USER_CONTROL' }) }

  const handledClaude = hClaude.chat.refuseComputerCall(claudeRun, { rpcId: claudeRpcId, threadId: claudeThread, tool: 'click', arguments: {} })
  assert.equal(handledClaude, true)
  assert.equal(claudeReplies.length, 1, 'Claude refusal must be delivered to Claude adapter.respond')
  assert.equal(claudeReplies[0][0], claudeRpcId)
  assert.equal(codexReplies.length, 0, 'Claude refusal must NOT leak into Codex nativeRespond')

  // 4b. Per-profile Codex slot must pass slot as 4th argument to respond()
  const slotReplies = []
  const slottedCodex = {
    ...createCodexEngineAdapter({ request: async () => ({}), respond: (...args) => { slotReplies.push(args); return true } }),
    ensureReady: async () => true,
    describe: () => ({ id: 'codex', ready: true, profiles: [{ id: 'slot-b', ready: true }] }),
    isReady: () => true,
    respond: (...args) => { slotReplies.push(args); return true },
  }
  const hSlot = makeHarness({
    engines: [slottedCodex],
    respond: (...args) => { slotReplies.push(args); return true },
  })
  const slotThread = 'codex-slot-thread-1'
  hSlot.chat.threadEngines.set(slotThread, 'codex')
  hSlot.chat.threadEngineProfiles.set(slotThread, 'slot-b')
  const slotRun = { conversationId: slotThread, runId: 'r-sl-1', answerId: `${slotThread}/r-sl-1`, status: 'inProgress', activities: [], messages: [], artifacts: [], pendingApprovals: [], subAgents: [], clientThreadId: 'ct-sl-1' }
  hSlot.chat.runs.set(slotRun.answerId, slotRun)
  hSlot.chat.computerLease = { canAct: () => ({ ok: false, code: 'USER_CONTROL' }) }

  const handledSlot = hSlot.chat.refuseComputerCall(slotRun, { rpcId: 'rpc-slot-1', threadId: slotThread, tool: 'click', arguments: {} })
  assert.equal(handledSlot, true)
  assert.equal(slotReplies.length, 1)
  assert.equal(slotReplies[0][3], 'slot-b', 'slotted Codex refusal must pass profile slot to adapter.respond')
})

test('RUNTIME-05: askComputerApp resolves cancel instead of hanging on setConnection(false) and reset()', { timeout: 5000 }, async () => {
  const h = makeHarness()
  h.chat.computerControl = { policy: 'on' }

  const sent1 = await h.chat.send({ message: 'computer ask 1', requestId: 'req-comp-1' })
  const run1 = h.chat.runs.get(sent1.answerId)
  const p1 = h.chat.askComputerApp(run1, { appName: 'Finder', message: 'Observe Finder?' })
  h.chat.setConnection(false)
  const res1 = await Promise.race([
    p1,
    new Promise((_, reject) => setTimeout(() => reject(new Error('askComputerApp hung after setConnection(false)')), 300).unref()),
  ])
  assert.equal(res1, 'cancel')

  h.chat.setConnection(true)
  const sent2 = await h.chat.send({ message: 'computer ask 2', requestId: 'req-comp-2' })
  const run2 = h.chat.runs.get(sent2.answerId)
  const p2 = h.chat.askComputerApp(run2, { appName: 'Safari', message: 'Observe Safari?' })
  h.chat.reset('codex')
  const res2 = await Promise.race([
    p2,
    new Promise((_, reject) => setTimeout(() => reject(new Error('askComputerApp hung after reset()')), 300).unref()),
  ])
  assert.equal(res2, 'cancel')
})

test('RUNTIME-06: reset() cleans timers/holds/heartbeats/maps; put() evicts visibleMessages; settlePendingStops clears timer on reject', { timeout: 5000 }, async () => {
  let setCount = 0, clearCount = 0
  const activeTimers = new Set()
  const h = makeHarness({
    setTimer: (fn, ms) => {
      setCount++
      const handle = setTimeout(fn, ms)
      handle.unref?.()
      activeTimers.add(handle)
      return handle
    },
    clearTimer: handle => {
      if (activeTimers.delete(handle)) clearCount++
      clearTimeout(handle)
    },
    toolProviders: [{
      providerId: 'rejecting-stop-provider',
      stopSettled: () => Promise.reject(new Error('stop failed')),
    }],
  })

  // 6a. settlePendingStops clears its fallback timer even when a provider promise rejects (and keeps foreground race timer reffed)
  let unrefCalled = false
  const origSetTimer = h.chat.setTimer
  h.chat.setTimer = (fn, ms) => {
    const handle = origSetTimer(fn, ms)
    const origUnref = handle?.unref?.bind(handle)
    if (handle) handle.unref = () => { unrefCalled = true; return origUnref?.() }
    return handle
  }
  const beforeSet = setCount, beforeClear = clearCount
  await h.chat.settlePendingStops('room-reject')
  assert.equal(setCount, beforeSet + 1)
  assert.equal(clearCount, beforeClear + 1, 'settlePendingStops must clear timer in finally on rejection')
  assert.equal(unrefCalled, false, 'foreground awaited settlePendingStops timer must remain reffed for virtual clock / CLI')
  // waitFirstEvent foreground stall-watchdog timer must also stay reffed so useVirtualClock pumps to stall timeout
  const waited = await h.chat.waitFirstEvent('thread-stall-ref', 'turn-stall-ref', 5)
  assert.equal(waited, false)
  assert.equal(unrefCalled, false, 'foreground waitFirstEvent stall timer must remain reffed')
  h.chat.setTimer = origSetTimer

  // 6b. reset() clears topicAnswerGuards, browserRunHolds, heartbeatThreads, waitStatus, ownFolders, openProposals, sharedInbox, earlierEvidence
  const sent = await h.chat.send({ message: 'reset cleanup', requestId: 'req-reset-1', clientThreadId: 'ct-reset-1' })
  const run = h.chat.runs.get(sent.answerId)
  let topicFired = false
  const topicTimer = setTimeout(() => { topicFired = true }, 40)
  topicTimer.unref?.()
  const topicGuard = { run, timer: topicTimer, kind: 'topic', state: 'holding', items: new Map(), size: 0 }
  h.chat.topicAnswerGuards.set(run, topicGuard)
  const holdTimer = h.chat.setTimer(() => {}, 60_000)
  h.chat.browserRunHolds.set(run, { run, timer: holdTimer, turnId: 'held-turn-1', phase: 'waiting' })
  h.chat.turnAliases.set(`${run.conversationId}/held-turn-1`, run.runId)
  let waitProgressCleared = false
  h.chat.waitStatus = { accept: () => {}, progress: (r, active, done) => { if (r === run && !active && done) waitProgressCleared = true }, retry: () => {} }
  const liveHb = h.chat.heartbeats.open(run.clientThreadId)
  h.chat.heartbeatThreads.set(run.conversationId, liveHb)
  h.chat.ownFolders.set(run.conversationId, '/real/folder')
  h.chat.openProposals.set(run.conversationId, { items: [{ id: 'p1', steps: [], options: [] }], at: Date.now() })
  h.chat.sharedInbox.set(run.clientThreadId, { items: [{ id: 'sh1' }], at: Date.now() })
  h.chat.earlierEvidence = new Map([[run.clientThreadId, { withheld: false, records: [{ id: 'ev1' }] }]])

  h.chat.reset('codex')
  await new Promise(resolve => setTimeout(resolve, 60))

  assert.equal(topicFired, false, 'reset() must cancel topicAnswerGuards timer')
  assert.equal(topicGuard.state, 'reset')
  assert.equal(h.chat.browserRunHolds.has(run), false)
  assert.equal(h.chat.turnAliases.size, 0)
  assert.equal(waitProgressCleared, true, 'reset() must clear waitStatus progress')
  assert.equal(h.chat.heartbeatThreads.size, 0, 'reset() must stop owned heartbeats')
  assert.equal(h.chat.ownFolders.has(run.conversationId), false)
  assert.equal(h.chat.openProposals.has(run.conversationId), false)
  assert.equal(h.chat.sharedInbox.has(run.clientThreadId), false)
  assert.equal(h.chat.earlierEvidence.has(run.clientThreadId), false)

  // 6c. put() evicts visibleMessages alongside rawMessages when message cap (MAX_ITEMS = 400) is exceeded
  const sent2 = await h.chat.send({ message: 'eviction check', requestId: 'req-evict-1' })
  const run2 = h.chat.runs.get(sent2.answerId)
  const firstKey = `${run2.answerId}/m-0`
  h.chat.rawMessages.set(firstKey, 'raw-0')
  h.chat.visibleMessages.set(firstKey, 'vis-0')
  for (let i = 0; i <= 405; i++) {
    h.chat.put(run2, 'messages', { id: `m-${i}`, role: 'assistant', text: `t-${i}`, status: 'complete' })
  }
  assert.equal(h.chat.rawMessages.has(firstKey), false)
  assert.equal(h.chat.visibleMessages.has(firstKey), false, 'visibleMessages must be evicted when message is dropped')
})

test('RUNTIME-07: forgetConversation clears sharedInbox, earlierEvidence, openProposals, and ownFolders', { timeout: 5000 }, async t => {
  const { store } = openFixtureStore(t)
  const h = makeHarness({ store })
  const sent = await h.chat.send({ message: 'room to delete', requestId: 'req-del-1', clientThreadId: 'room-forget-1' })

  h.chat.sharedInbox.set('room-forget-1', new Map([
    ['sh-1', { shareId: 'sh-1', messages: [{ localMessageId: 'lm-1', role: 'user', text: 'sensitive shared note' }] }],
  ]))
  h.chat.earlierEvidence = new Map([['room-forget-1', { withheld: false, records: [{ id: 'ev-secret', summary: 'old draft evidence' }] }]])
  h.chat.openProposals.set(sent.conversationId, { items: [{ id: 'prop-1', steps: [], options: [] }], at: Date.now() })
  h.chat.ownFolders.set(sent.conversationId, '/Users/private/work')

  assert.equal(h.chat.pendingShares('room-forget-1').length, 1)
  const res = await h.chat.forgetConversation('room-forget-1')
  assert.equal(res.accepted, true)
  assert.deepEqual(h.chat.pendingShares('room-forget-1'), [], 'deleted room must not serve stale sharedInbox entries')
  assert.equal(h.chat.earlierEvidence.has('room-forget-1'), false, 'deleted room must not retain earlierEvidence')
  assert.equal(h.chat.openProposals.has(sent.conversationId), false, 'deleted room must clear openProposals')
  assert.equal(h.chat.ownFolders.has(sent.conversationId), false, 'deleted room must clear ownFolders')
})

test('RUNTIME-08: replyApproval rejects with STALE_APPROVAL if resolved or reset while awaiting commandGate.result', { timeout: 5000 }, async () => {
  const h = makeHarness()
  const sent = await h.chat.send({ message: 'cmd approval race', requestId: 'req-race-1' })

  // Deliver a commandExecution approval request allowing acceptForSession
  await h.chat.handleServerRequest({
    id: 'rpc-cmd-1',
    method: 'item/commandExecution/requestApproval',
    params: {
      threadId: sent.conversationId,
      turnId: sent.runId,
      itemId: 'cmd-1',
      command: 'echo hi',
      availableDecisions: ['accept', 'acceptForSession', 'decline'],
    },
  })
  const [approvalId, approval] = [...h.chat.pendingApprovals.entries()][0]
  assert.ok(approvalId)
  if (!approval.choices.includes('acceptForSession')) approval.choices.push('acceptForSession')

  let resolveGate
  approval.commandGate = { enforce: true, result: new Promise(resolve => { resolveGate = resolve }) }
  const replyPromise = h.chat.replyApproval({
    conversationId: sent.conversationId,
    runId: sent.runId,
    approvalId,
    decision: 'acceptForSession',
  })

  // While commandGate.result is pending, the engine resolves the approval request!
  h.notify('serverRequest/resolved', { threadId: sent.conversationId, requestId: 'rpc-cmd-1' })
  resolveGate({ approval: false })

  await assert.rejects(replyPromise, { code: 'STALE_APPROVAL', httpStatus: 409 })
  assert.equal(h.replies.filter(r => r[0] === 'rpc-cmd-1').length, 0, 'stale approval must never send a late RPC reply')
})

test('RUNTIME-09: importLocalHistory blocks toJSON/mutating-getter redaction bypasses, rejects cycles, and handles huge flat arrays', { timeout: 5000 }, t => {
  const { store } = openFixtureStore(t)
  const h = makeHarness({ store })
  store.createConversation({ clientThreadId: 'imp-thread', localConversationId: 'loc-imp', createdAt: T })

  const baseSnapshot = (clientThreadId = 'imp-thread', convId = 'nat-imp-1') => ({
    protocolVersion: 2,
    conversationId: convId,
    clientThreadId,
    truncated: false,
    historyComplete: true,
    runs: [{
      conversationId: convId,
      clientThreadId,
      runId: 'run-imp-1',
      requestId: 'req-imp-1',
      status: 'completed',
      messages: [{ id: 'm1', role: 'assistant', text: 'clean text', status: 'complete' }],
      activities: [],
      artifacts: [],
      pendingApprovals: [],
      truncated: false,
      historyComplete: true,
    }],
  })

  // 9a. Non-enumerable toJSON() smuggling unsanitized credential
  const smuggled = baseSnapshot()
  Object.defineProperty(smuggled.runs[0].messages[0], 'toJSON', {
    enumerable: false,
    value() { return { id: 'm1', role: 'assistant', text: 'password=leaked-via-tojson', status: 'complete' } },
  })
  assert.throws(
    () => h.chat.importLocalHistory({ clientThreadId: 'imp-thread', importId: 'imp-tojson', snapshot: smuggled }),
    { code: 'PRIVATE_CHAT_PAYLOAD', httpStatus: 400 },
  )

  // 9b. Mutating getter returning clean text on first read, secret on second read:
  // Patched importLocalHistory freezes once via JSON.stringify so the secret is NEVER persisted into SQLite.
  store.createConversation({ clientThreadId: 'imp-getter-thread', localConversationId: 'loc-imp-getter', createdAt: T + 1 })
  const mutSnap = baseSnapshot('imp-getter-thread', 'nat-imp-getter')
  let reads = 0
  Object.defineProperty(mutSnap.runs[0].messages[0], 'text', {
    enumerable: true,
    get() { return ++reads === 1 ? 'harmless text' : 'token=ghp_1234567890abcdef' },
  })
  h.chat.importLocalHistory({ clientThreadId: 'imp-getter-thread', importId: 'imp-getter', snapshot: mutSnap })
  const persisted = store.listMessages('imp-getter-thread').messages.map(m => m.text).join('\n')
  assert.equal(persisted.includes('ghp_'), false, 'mutating getter must never persist secret into SQLite')
  assert.equal(reads, 1, 'snapshot getter must be read only once during serialization freeze')

  // 9c. Cyclic snapshot must reject cleanly with INVALID_CHAT_RECORD (no infinite loop / raw RangeError)
  const cyclic = baseSnapshot()
  cyclic.self = cyclic
  assert.throws(
    () => h.chat.importLocalHistory({ clientThreadId: 'imp-thread', importId: 'imp-cycle', snapshot: cyclic }),
    { code: 'INVALID_CHAT_RECORD', httpStatus: 400 },
  )

  // 9d. Huge flat array (150,000 elements) must NOT crash with RangeError: Maximum call stack size exceeded
  const wide = baseSnapshot()
  wide.runs[0].activities = new Array(150_000).fill(0)
  try {
    h.chat.importLocalHistory({ clientThreadId: 'imp-thread', importId: 'imp-wide', snapshot: wide })
  } catch (err) {
    assert.notEqual(err.name, 'RangeError', `wide array must not trigger stack overflow: ${err.message}`)
    assert.ok(typeof err.code === 'string', `expected typed error, got ${err}`)
  }
})

test('RUNTIME-10: malformed JSON-RPC payloads never throw uncaught errors and failed startTurn rejects buffered RPCs', { timeout: 5000 }, async () => {
  const h = makeHarness()
  const sent = await h.chat.send({ message: 'malformed rpc test', requestId: 'req-mal-1' })

  // 10a. null notifications / null array elements in items & plans must never throw
  assert.doesNotThrow(() => h.chat.handleNotification(null))
  assert.doesNotThrow(() => h.chat.handleNotification({ method: 'item/completed', params: null }))
  await assert.doesNotReject(async () => h.notify('item/completed', {
    threadId: sent.conversationId, turnId: sent.runId,
    item: { id: 'u-bad', type: 'userMessage', content: [null, { type: 'text', text: 'ok' }] },
  }))
  await assert.doesNotReject(async () => h.notify('item/completed', {
    threadId: sent.conversationId, turnId: sent.runId,
    item: { id: 'fc-bad', type: 'fileChange', status: 'completed', changes: [null, { path: '/a.txt', kind: { type: 'update' } }] },
  }))
  assert.doesNotThrow(() => h.notify('turn/plan/updated', {
    threadId: sent.conversationId, turnId: sent.runId,
    explanation: 'plan', plan: [null, { step: 'do work', status: 'inProgress' }],
  }))

  // 10b. null serverRequest and circular arguments / non-string namespace in item/tool/call must never crash
  await assert.doesNotReject(() => h.chat.handleServerRequest(null))
  const circularArgs = {}
  circularArgs.self = circularArgs
  await assert.doesNotReject(() => h.chat.handleServerRequest({
    id: 'rpc-bad-tool-1',
    method: 'item/tool/call',
    params: { threadId: sent.conversationId, turnId: sent.runId, callId: 'c1', tool: 'demo_tool', arguments: circularArgs },
  }))
  await assert.doesNotReject(() => h.chat.handleServerRequest({
    id: 'rpc-bad-tool-2',
    method: 'item/tool/call',
    params: { threadId: sent.conversationId, turnId: sent.runId, callId: 'c2', tool: 'demo_tool', namespace: { bad: true }, arguments: {} },
  }))

  // 10c. Failed startTurn with a buffered approval serverRequest must reply -32000 (not leave RPC orphaned!)
  let failTurnStart
  const hFail = makeHarness({
    request: async (method, params, _chat, defaults) => {
      if (method === 'turn/start') {
        return new Promise((_, reject) => { failTurnStart = reject })
      }
      return defaults(method, params)
    },
  })
  const sendPromise = hFail.chat.send({ message: 'buffered rpc fail', requestId: 'req-buf-fail' })
  await new Promise(resolve => setTimeout(resolve, 20))
  const pendingCid = [...hFail.chat.pendingStarts.keys()][0]
  assert.ok(pendingCid, 'turn/start should be in pendingStarts')
  await hFail.chat.handleServerRequest({
    id: 'rpc-buffered-orphan',
    method: 'item/commandExecution/requestApproval',
    params: { threadId: pendingCid, turnId: 'turn-never', itemId: 'cmd-x', command: 'ls' },
  })
  failTurnStart(new Error('turn start boom'))
  await assert.rejects(sendPromise)

  const orphanReply = hFail.replies.find(entry => entry[0] === 'rpc-buffered-orphan')
  assert.ok(orphanReply, 'buffered approval RPC must receive an error response when startTurn fails')
  assert.equal(orphanReply[2]?.code, -32000)
})

test('RUNTIME-11: mapOwnPaths handles trailing slash on engine cwd and ignores root /', { timeout: 5000 }, () => {
  const h = makeHarness()
  const run = { conversationId: 'cid-map-1', ownTools: true, ownFolder: '/real/project' }

  // Trailing slash on engine cwd must still map /tmp/eng-dir/sub/a.js -> /real/project/sub/a.js
  h.chat.threads.set(run.conversationId, { cwd: '/tmp/eng-dir/' })
  assert.equal(h.chat.mapOwnPaths(run, 'edited /tmp/eng-dir/sub/a.js'), 'edited /real/project/sub/a.js')

  // Root '/' engine cwd must NEVER rewrite every path
  h.chat.threads.set(run.conversationId, { cwd: '/' })
  assert.equal(h.chat.mapOwnPaths(run, 'check /usr/bin/env and /etc/hosts'), 'check /usr/bin/env and /etc/hosts')
})
