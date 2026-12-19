// 임시 이름(승인 대기): Security & Runtime Helpers Wave 4 regression tests (Round 2026-12-16).
// Pure-Node only (no Firefox/Gecko, no network, no live bridge). Every test is designed to fail
// on unpatched aad51344 within milliseconds (bounded probes, no hangs) and pass after the Wave 4 fixes.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { randomUUID } from 'node:crypto'

import { NativeReaderClient } from './egdesk-native-reader.mjs'
import {
  CEILING_MESSAGES,
  browserRefusal,
  ceilingApprovalRefusal,
  mergeCeilingOverrides,
  verifyCeilingNativeThread,
} from './codex-chat-tool-ceiling.mjs'
import {
  enumerateLogBlocks,
  judgeTerminalState,
  pickRelevantBlocks,
  redactTail,
  runObjectiveLoop,
} from './egdesk-terminal-judge.mjs'
import {
  boundedCallToolResult,
  callToolResultFromResponse,
  createEgdeskClaudeMcp,
  mcpToolsFromSpecs,
} from './egdesk-claude-mcp.mjs'
import { createMemoryEvidenceHttpHandler, memorySourceFor } from './egdesk-memory-http.mjs'
import {
  EDIT_REMOVE,
  EDIT_UNDO,
  EDIT_YES,
  askProcedureEdit,
  createProcedureTalk,
  procedureTalkInput,
} from './egdesk-procedure-talk.mjs'
import { createHostControl, createHostControlHttpHandler } from './egdesk-host-control.mjs'
import {
  createDreamCandidateSelector,
  createDreamGate,
} from './egdesk-membrain-dream-gate.mjs'
import {
  BRIDGE_SETTINGS_FILE,
  MAX_BRIDGE_SETTINGS_BYTES,
  openBridgeSettings,
} from './egdesk-bridge-settings.mjs'
import { labelKey, runProcedure, stepGoal } from './egdesk-browser-procedure-run.mjs'
import { createDream } from './egdesk-membrain-dream.mjs'
import { createTerminalRunWatch } from './egdesk-terminal-run-watch.mjs'
import { createTerminalStateWatch } from './egdesk-terminal-state-watch.mjs'

const choiceAnswer = (value, opts = ['__other'], confidence = 0.96) => ({
  type: 'choice',
  choice: value,
  confidence,
  probabilities: [
    { value, probability: confidence },
    ...opts.filter(v => v !== value).map(v => ({ value: v, probability: (1 - confidence) / Math.max(1, opts.length - 1) })),
  ],
})

const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

// ============================================================================
// 1. egdesk-native-reader.mjs
// ============================================================================

test('1.1 native-reader: JSON "null" returns READER_INVALID_PACKET, invalid maxOutputChars & empty threadId fail closed', async () => {
  const makeReader = ({ replyText = 'null', threadId = 'reader-1' } = {}) => {
    let reader
    reader = new NativeReaderClient({
      getOwnerKey: () => 'owner-a',
      respond: () => {},
      timeoutMs: 1000,
      request: async (method, params) => {
        if (method === 'config/read') return { config: {}, layers: [{ name: { type: 'user' }, config: { mcp_servers: {} } }] }
        if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
        if (method === 'thread/start') return { thread: { id: threadId }, sandbox: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'never' }
        if (method === 'thread/unsubscribe') return {}
        if (method === 'turn/start') {
          reader.handleNotification({ method: 'item/completed', params: { threadId: params.threadId, turnId: 'turn-1', item: { type: 'agentMessage', text: replyText } } })
          reader.handleNotification({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: 'turn-1', status: 'completed' } } })
          return { turn: { id: 'turn-1', status: 'inProgress' } }
        }
        throw new Error(method)
      },
    })
    return reader
  }
  const baseInput = {
    ownerKey: 'owner-a', parentThreadId: 'parent', readerSessionId: 'sess-1', sourceId: 'src-1',
    sourceHash: 'a'.repeat(64), cwd: '/tmp', model: 'm', effort: 'high', intent: 'read',
    text: 'hello world', range: { startOffset: 0, endOffset: 11 }, maxOutputChars: 500,
  }
  const r1 = makeReader({ replyText: 'null' })
  await assert.rejects(r1.read(baseInput), err => err.code === 'READER_INVALID_PACKET')
  const r2 = makeReader({ replyText: JSON.stringify({ summary: 'ok', quotes: [], structure: [] }) })
  await assert.rejects(r2.read({ ...baseInput, maxOutputChars: Number.NaN }), err => err.code === 'READER_INVALID_PACKET')
  const r3 = makeReader({ threadId: '' })
  await assert.rejects(r3.read(baseInput), err => err.code === 'READER_START_FAILED')
})

test('1.2 native-reader: concurrent read() on same readerSessionId is rejected with READER_BUSY without leaking children', async () => {
  const gate = deferred()
  let starts = 0
  let reader
  reader = new NativeReaderClient({
    getOwnerKey: () => 'owner-a',
    respond: () => {},
    timeoutMs: 1000,
    request: async (method, params) => {
      if (method === 'config/read') return { config: {}, layers: [{ name: { type: 'user' }, config: { mcp_servers: {} } }] }
      if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
      if (method === 'thread/start') {
        const idx = ++starts
        if (idx === 1) await gate.promise
        return { thread: { id: `reader-${idx}` }, sandbox: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'never' }
      }
      if (method === 'turn/start') {
        const tid = `turn-${starts}`
        reader.handleNotification({ method: 'item/completed', params: { threadId: params.threadId, turnId: tid, item: { type: 'agentMessage', text: JSON.stringify({ summary: 'ok', quotes: ['hello'], structure: [] }) } } })
        reader.handleNotification({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: tid, status: 'completed' } } })
        return { turn: { id: tid, status: 'inProgress' } }
      }
      return {}
    },
  })
  const input = {
    ownerKey: 'owner-a', parentThreadId: 'parent', readerSessionId: 'shared-sess', sourceId: 'src-1',
    sourceHash: 'a'.repeat(64), cwd: '/tmp', model: 'm', effort: 'high', intent: 'read',
    text: 'hello world', range: { startOffset: 0, endOffset: 11 }, maxOutputChars: 500,
  }
  const first = reader.read(input)
  await new Promise(r => setImmediate(r))
  await assert.rejects(reader.read(input), err => err.code === 'READER_BUSY')
  gate.resolve()
  const out = await first
  assert.equal(out.nativeThreadId, 'reader-1')
  assert.equal(starts, 1, 'concurrent read must not spawn a second child thread')
  assert.equal(reader.children.size, 1)
})

test('1.3 native-reader: malformed turn/completed without turn.id does not clear unknownStart; replaced children do not leak', async () => {
  let threadNum = 0
  let failTurnStart = true
  let reader
  reader = new NativeReaderClient({
    getOwnerKey: () => 'owner-a',
    respond: () => {},
    timeoutMs: 1000,
    request: async (method, params) => {
      if (method === 'config/read') return { config: {}, layers: [{ name: { type: 'user' }, config: { mcp_servers: {} } }] }
      if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
      if (method === 'thread/start') return { thread: { id: `reader-${++threadNum}` }, sandbox: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'never' }
      if (method === 'thread/unsubscribe') return {}
      if (method === 'turn/start') {
        if (failTurnStart) { failTurnStart = false; throw new Error('transport dropped') }
        const tid = `turn-${threadNum}`
        reader.handleNotification({ method: 'item/completed', params: { threadId: params.threadId, turnId: tid, item: { type: 'agentMessage', text: JSON.stringify({ summary: 'ok', quotes: ['hello'], structure: [] }) } } })
        reader.handleNotification({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: tid, status: 'completed' } } })
        return { turn: { id: tid, status: 'inProgress' } }
      }
      return {}
    },
  })
  const input = {
    ownerKey: 'owner-a', parentThreadId: 'parent', readerSessionId: 'sess-q', sourceId: 'src-1',
    sourceHash: 'a'.repeat(64), cwd: '/tmp', model: 'm', effort: 'high', intent: 'read',
    text: 'hello world', range: { startOffset: 0, endOffset: 11 }, maxOutputChars: 500,
  }
  await assert.rejects(reader.read(input), /transport dropped/)
  // Malformed notification without turn.id must NOT clear unknownStart quarantine.
  reader.handleNotification({ method: 'turn/completed', params: { threadId: 'reader-1', turn: { status: 'completed' } } })
  await assert.rejects(reader.read(input), err => err.code === 'READER_STOP_PENDING')
  // Real terminal receipt clears quarantine, and replacing the child removes reader-1 from children Map.
  reader.handleNotification({ method: 'turn/completed', params: { threadId: 'reader-1', turn: { id: 'real-turn-1', status: 'interrupted' } } })
  const ok = await reader.read(input)
  assert.equal(ok.nativeThreadId, 'reader-2')
  assert.equal(reader.children.has('reader-1'), false, 'replaced child must be deleted from children map')
  assert.equal(reader.children.size, 1)
})

// ============================================================================
// 2. codex-chat-tool-ceiling.mjs
// ============================================================================

test('2.1 tool-ceiling: verifyCeilingNativeThread requires explicit networkAccess === false for network off', async () => {
  const ceiling = { browser: 'interact', files: 'write', terminal: 'ask', network: 'off', mcp: 'all' }
  const noopRequest = async () => ({ data: [], nextCursor: null })
  for (const sandbox of [
    { type: 'workspaceWrite' },
    { type: 'workspaceWrite', networkAccess: null },
    { type: 'readOnly', networkAccess: 'disabled' },
    { type: 'workspaceWrite', networkAccess: 0 },
  ]) {
    await assert.rejects(
      verifyCeilingNativeThread(noopRequest, ceiling, { sandbox }, 'thr-1'),
      err => err.code === 'PROFILE_CEILING_UNVERIFIED',
      `expected rejection for ${JSON.stringify(sandbox)}`,
    )
  }
  const ok = await verifyCeilingNativeThread(noopRequest, ceiling, { sandbox: { type: 'workspaceWrite', networkAccess: false } }, 'thr-1')
  assert.equal(ok.nativeFeatures, null)
})

test('2.2 tool-ceiling: mergeCeilingOverrides blocks __proto__ mutation, handles null config and array config fields', () => {
  const target = { config: { plugins: ['legacy-entry'] } }
  const extra = JSON.parse('{"__proto__":{"polluted":true},"config":{"__proto__":{"nestedPolluted":true},"plugins":{"a":{"enabled":false}}}}')
  mergeCeilingOverrides(target, extra)
  assert.equal(target.polluted, undefined)
  assert.equal(({}).polluted, undefined)
  assert.equal(target.config.nestedPolluted, undefined)
  assert.deepEqual(target.config.plugins, { a: { enabled: false } })
  assert.doesNotThrow(() => mergeCeilingOverrides({ config: { a: 1 } }, { config: null }))
})

test('2.3 tool-ceiling: browserRefusal(null) fails closed and ceilingApprovalRefusal omits 2nd arg safely', () => {
  assert.deepEqual(browserRefusal(null), { axis: 'browser', title: CEILING_MESSAGES.browserNone })
  assert.deepEqual(browserRefusal({ browser: 'observe' }), { axis: 'browser', title: CEILING_MESSAGES.browserObserve })
  assert.equal(ceilingApprovalRefusal({ browser: 'none', files: 'read', terminal: 'none', network: 'off', mcp: 'none' }), null)
})

// ============================================================================
// 3. egdesk-terminal-judge.mjs
// ============================================================================

test('3.1 terminal-judge: secrets straddling lineChars boundary are masked before truncation; long SSH passphrase prompts caught by rule', async () => {
  const straddlingToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_SUPERSECRETVALUE_1234567890'
  const longLine = 'prefix '.repeat(27) + straddlingToken // straddling starts around col 189 (>175)
  const redacted = redactTail(longLine)
  assert.doesNotMatch(redacted, /eyJhbGciOiJIUzI1Ni/)
  assert.ok(redacted.includes('[redacted]'))

  const blocks = enumerateLogBlocks(`Error: auth failed\n  ${longLine}`)
  assert.equal(blocks.length, 1)
  assert.doesNotMatch(blocks[0].text, /eyJhbGciOiJIUzI1Ni/)

  const longSshPrompt = "Loading...\rEnter passphrase for key '/Users/exampleuser/Projects/infra/prod_id_ed25519': "
  let called = 0
  const judged = await judgeTerminalState({
    tail: longSshPrompt,
    alive: true,
    quietMs: 5000,
    mode: 'on',
    egress: { allows: () => true },
    client: { decide: async () => { called++; throw new Error('must not be called') } },
  })
  assert.deepEqual(judged, { state: 'waiting_password', source: 'rule', requests: 0 })
  assert.equal(called, 0)
})

test('3.2 terminal-judge: cache never bypasses mode/egress/failed; NaN quietMs cannot bypass quiet guard; null answer falls back cleanly', async () => {
  const cache = new Map()
  let calls = 0
  const client = {
    decide: async ({ questions }) => {
      calls++
      const opts = questions[0].choices.map(o => o.value)
      const pick = opts.includes('completed_ok') ? 'completed_ok' : opts[0]
      return { answers: { terminal_state: choiceAnswer(pick, opts, 0.96) } }
    },
  }
  const allow = { allows: () => true }
  const deny = { allows: () => false }
  const first = await judgeTerminalState({ tail: 'done', alive: false, exitCode: null, failed: false, mode: 'on', client, egress: allow, cache })
  assert.equal(first.state, 'completed_ok')
  assert.equal(first.source, 'decision')
  assert.equal(calls, 1)
  // mode: 'off' MUST NOT return cached decision!
  const offRes = await judgeTerminalState({ tail: 'done', alive: false, exitCode: null, failed: false, mode: 'off', client, egress: allow, cache })
  assert.equal(offRes.source, 'fallback')
  assert.equal(offRes.fallback, 'mode_off')
  // denied egress MUST NOT return cached decision!
  const deniedRes = await judgeTerminalState({ tail: 'done', alive: false, exitCode: null, failed: false, mode: 'on', client, egress: deny, cache })
  assert.equal(deniedRes.source, 'fallback')
  assert.equal(deniedRes.fallback, 'evidence_unavailable')
  // failed: true MUST NOT return cached completed_ok!
  const failedRes = await judgeTerminalState({ tail: 'done', alive: false, exitCode: null, failed: true, mode: 'on', client, egress: allow, cache })
  assert.notEqual(failedRes.state, 'completed_ok')
  // NaN quietMs must NOT bypass the quietMs < limits.quietMs guard!
  let prematureCalls = 0
  const nanQuiet = await judgeTerminalState({
    tail: 'working...', alive: true, quietMs: Number.NaN, mode: 'on', egress: allow,
    client: { decide: async () => { prematureCalls++; return null } },
  })
  assert.equal(nanQuiet.source, 'runtime')
  assert.equal(prematureCalls, 0)
  // Null answer from client.decide() falls back instead of throwing TypeError!
  const nullAns = await judgeTerminalState({
    tail: 'stalled...', alive: true, quietMs: 5000, mode: 'on', egress: allow,
    client: { decide: async () => null },
  })
  assert.equal(nullAns.source, 'fallback')
  assert.equal(nullAns.fallback, 'low_confidence')
})

test('3.3 terminal-judge: runObjectiveLoop fails closed on missing gate.approval and bounds maxRepairs=NaN', async () => {
  let started = 0
  const declined = await runObjectiveLoop({
    command: 'rm -rf /tmp/x',
    deps: {
      assess: async () => ({ source: 'broken' }), // missing boolean approval!
      human: { approve: async () => false, answer: async () => null },
      runtime: { start: async () => { started++; return { poll: async () => ({ alive: false, exitCode: 0, tail: '' }), write: async () => {} } } },
      judge: async () => ({ state: 'completed_ok', source: 'runtime' }),
      pick: async () => ({ blocks: [], source: 'runtime' }),
      subjective: async () => null,
      applyFix: async () => {},
    },
  })
  assert.equal(declined.status, 'declined')
  assert.equal(started, 0, 'unverified gate must fail closed before starting command')

  // Bounded probe: subjective returns ask_user after 5 fixes so even unpatched NaN loop finishes in <5ms.
  let repairAttempts = 0
  const bounded = await runObjectiveLoop({
    command: 'npm test',
    maxRepairs: Number.NaN,
    deps: {
      assess: async () => ({ approval: false, source: 'rule' }),
      human: { approve: async () => true, answer: async () => null },
      runtime: { start: async () => ({ poll: async () => ({ alive: false, exitCode: 1, tail: 'Error: fail' }), write: async () => {} }) },
      judge: async () => ({ state: 'completed_error', source: 'runtime' }),
      pick: async blocks => ({ blocks, source: 'fallback' }),
      subjective: async ({ task }) => {
        if (task === 'cannot_proceed') return null
        repairAttempts++
        return repairAttempts >= 5 ? { ask_user: true } : { fix: `try-${repairAttempts}` }
      },
      applyFix: async () => {},
    },
  })
  assert.equal(bounded.status, 'handoff')
  assert.equal(bounded.reason, 'cannot_proceed')
  assert.equal(bounded.repairs, 2)
})

test('3.4 terminal-judge: pickRelevantBlocks handles null answer, missing blocks, and trim budget without dropping later fitting blocks', async () => {
  assert.deepEqual(await pickRelevantBlocks({}), { blocks: [], source: 'runtime', requests: 0 })
  const blocks = [
    { id: 'b1', text: 'a'.repeat(3000), failureMarker: true },
    { id: 'b2', text: 'b'.repeat(2000), failureMarker: true },
    { id: 'b3', text: 'c'.repeat(500), failureMarker: true },
  ]
  const out = await pickRelevantBlocks({
    blocks,
    mode: 'on',
    egress: { allows: () => true },
    client: { decide: async () => null },
  })
  assert.equal(out.source, 'fallback')
  assert.deepEqual(out.blocks.map(b => b.id), ['b1', 'b3'])
})

// ============================================================================
// 4. egdesk-claude-mcp.mjs
// ============================================================================

test('4.1 claude-mcp: duplicate in-flight request_id rejected without orphaning prior call; duplicate cancel counted once', () => {
  const ECHO = { type: 'function', name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: {} } }
  const mcp = createEgdeskClaudeMcp({ threadId: 'thr-1', tools: [ECHO] })
  const req1 = mcp.handle({
    type: 'control_request',
    request_id: 'dup-req',
    request: { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: {} } } },
  })
  assert.ok(req1.serverRequest)
  const req2 = mcp.handle({
    type: 'control_request',
    request_id: 'dup-req',
    request: { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: {} } } },
  })
  assert.equal(req2.serverRequest, undefined)
  assert.equal(req2.write.response.response.mcp_response.error.code, -32600)
  // Duplicate notifications/cancelled only increments stats.cancelled once.
  const cancelNotif = {
    type: 'control_request',
    request_id: 'notif-1',
    request: { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } } },
  }
  mcp.handle(cancelNotif)
  mcp.handle({ ...cancelNotif, request_id: 'notif-2' })
  assert.equal(mcp.stats().cancelled, 1)
  // Original request can still be cleanly cancelled via control_cancel_request.
  assert.equal(mcp.cancel('dup-req'), true)
  assert.equal(mcp.owns(req1.serverRequest.id), false)
})

test('4.2 claude-mcp: NaN/negative limits cannot bypass caps; boundedCallToolResult rejects Infinity; null error succeeds', () => {
  const many = Array.from({ length: 70 }, (_, i) => ({
    type: 'function',
    name: `tool_${i}`,
    description: 'd'.repeat(50),
    inputSchema: { type: 'object', properties: {} },
  }))
  const cat = mcpToolsFromSpecs(many, { limits: { maxTools: Number.NaN, maxToolNameChars: Number.NaN, maxDescription: -5 } })
  assert.equal(cat.tools.length, 64)
  assert.equal(cat.tools[0].description.length, 50)

  const huge = { content: [{ type: 'text', text: 'x'.repeat(200_000) }] }
  assert.throws(() => boundedCallToolResult(huge, Number.POSITIVE_INFINITY), TypeError)
  assert.throws(() => boundedCallToolResult(huge, Number.NaN), TypeError)

  const ok = callToolResultFromResponse({ success: true, contentItems: [{ type: 'inputText', text: 'hi' }] }, null)
  assert.deepEqual(ok, { content: [{ type: 'text', text: 'hi' }] })
})

// ============================================================================
// 5. egdesk-memory-http.mjs
// ============================================================================

test('5.1 memory-http: speech-enable rolls back generation when post-enable verification fails', async () => {
  const PORT = 41920
  const ROUTE = { clientThreadId: 'dm-1', conversationId: 'conv-1', expectedProfileId: 'agent-1' }
  const SCOPE = { ownerKey: 'owner-1', clientThreadId: ROUTE.clientThreadId, agentId: ROUTE.expectedProfileId }
  let enabledGen = null
  const disabled = []
  let grantCalls = 0
  const handler = createMemoryEvidenceHttpHandler({
    port: PORT,
    ensureAuth: async () => true,
    resolveDm: async () => ({ scope: { ...SCOPE }, assertCurrent: () => true }),
    captures: { listRecords: async () => [] },
    getMode: () => 'on',
    getEvidence: () => ({
      speechGrant: () => {
        grantCalls++
        if (grantCalls === 1) return null
        return 'mismatched-gen' // verification mismatch right after enableSpeech!
      },
      enableSpeech: () => { enabledGen = 'gen-fresh-1'; return enabledGen },
      disableSpeech: (scope, gen) => { disabled.push({ scope, gen }) },
    }),
  })
  const raw = JSON.stringify({ ...ROUTE, consent: true })
  const req = Readable.from([Buffer.from(raw)])
  req.method = 'POST'
  req.url = '/memory-evidence/speech-enable'
  req.socket = { remoteAddress: '127.0.0.1' }
  req.headers = { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json' }
  const res = { writeHead(status) { this.status = status }, end(b) { this.body = JSON.parse(b) } }
  await handler(req, res, new URL(req.url, `http://localhost:${PORT}`))
  assert.equal(res.status, 404)
  assert.equal(enabledGen, 'gen-fresh-1')
  assert.deepEqual(disabled, [{ scope: SCOPE, gen: 'gen-fresh-1' }])
})

test('5.2 memory-http: empty Content-Encoding header rejected 415; memorySourceFor ignores empty localRunId', async () => {
  const PORT = 41921
  const handler = createMemoryEvidenceHttpHandler({
    port: PORT,
    ensureAuth: async () => true,
    resolveDm: async () => ({ scope: { ownerKey: 'o', clientThreadId: 'd', agentId: 'a' }, assertCurrent: () => true }),
    captures: {},
    getEvidence: () => ({}),
  })
  const raw = JSON.stringify({ clientThreadId: 'd', conversationId: 'c', expectedProfileId: 'a' })
  const req = Readable.from([Buffer.from(raw)])
  req.method = 'POST'
  req.url = '/memory-evidence/state'
  req.socket = { remoteAddress: '127.0.0.1' }
  req.headers = { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json', 'content-encoding': '' }
  const res = { writeHead(status) { this.status = status }, end(b) { this.body = JSON.parse(b) } }
  await handler(req, res, new URL(req.url, `http://localhost:${PORT}`))
  assert.equal(res.status, 415)

  const seenRuns = []
  const src = memorySourceFor(
    { onlyUsedRun: (_s, _id, ids) => { seenRuns.push(...ids); return '' } },
    {},
    `memrow:${randomUUID()}`,
    [{ conversationId: 'c', localRunId: '', runId: 'r1' }],
    'c',
  )
  assert.equal(src, null)
  assert.deepEqual(seenRuns, [])
})

// ============================================================================
// 6. egdesk-procedure-talk.mjs
// ============================================================================

test('6.1 procedure-talk: procedureTalkInput blocks prototype keys; askProcedureEdit rejects malformed steps', async () => {
  const proc = { id: 'p1', name: 'P', steps: [{ id: 's1', op: 'click' }, { id: 's2', op: 'fill' }] }
  const text = procedureTalkInput({ message: 'hi', procedure: proc, undoable: 'toString', pending: { kind: 'constructor', index: 'bad' } })
  assert.doesNotMatch(text, /native code|function\s+toString|function\s+Object|NaN/)
  const bad = await askProcedureEdit({ message: '빼줘', procedure: { id: 'p1', steps: [null] }, client: { decide: async () => ({}) } })
  assert.deepEqual(bad, { status: 'none', reason: 'invalid_input' })
})

test('6.2 procedure-talk: concurrent duplicate intent() coalesces to one edit; null svc() write returns none safely', async () => {
  const gate = deferred()
  let proc = {
    id: 'proc-1', name: '테스트', revision: 1, updatedAt: 100, source: { clientThreadId: 'th-1' }, params: [],
    steps: [{ id: 's1', op: 'fill', target: { label: 'A' } }, { id: 's2', op: 'click', target: { label: 'B' } }, { id: 's3', op: 'click', target: { label: 'C' } }],
  }
  let decideCalls = 0
  let updateCalls = 0
  let serviceAvailable = true
  const service = {
    list: async () => [{ id: proc.id }],
    get: async () => proc,
    update: async (_id, next) => { updateCalls++; proc = { ...proc, ...next, updatedAt: proc.updatedAt + 1 }; return { ok: true, procedure: proc } },
  }
  const client = {
    decide: async () => {
      decideCalls++
      await gate.promise
      return {
        answers: {
          procedure_edit_confirm: choiceAnswer(EDIT_REMOVE, ['none'], 0.98),
          procedure_edit_step: choiceAnswer('step_2', ['none'], 0.98),
        },
      }
    },
  }
  const talk = createProcedureTalk({ enabled: () => true, procedures: () => (serviceAvailable ? service : null), client })
  const body = { clientThreadId: 'th-1', message: '2단계 빼줘', turn: { conversationId: 'conv-1', runId: 'run-1' } }
  const p1 = talk.intent(body)
  const p2 = talk.intent(body)
  gate.resolve()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(decideCalls, 1, 'duplicate in-flight intent must coalesce')
  assert.equal(updateCalls, 1, 'duplicate in-flight intent must not apply edit twice')
  assert.equal(r1.status, 'changed')
  assert.deepEqual(r2, r1)
  // If procedures() becomes null mid-flight (between procedureOf and write), write returns { status: 'none' } instead of throwing TypeError.
  const gate2 = deferred()
  const client2 = {
    decide: async () => {
      serviceAvailable = false
      await gate2.promise
      return {
        answers: {
          procedure_edit_confirm: choiceAnswer(EDIT_REMOVE, ['none'], 0.98),
          procedure_edit_step: choiceAnswer('step_2', ['none'], 0.98),
        },
      }
    },
  }
  serviceAvailable = true
  const talk2 = createProcedureTalk({ enabled: () => true, procedures: () => (serviceAvailable ? service : null), client: client2 })
  const p3 = talk2.intent({ clientThreadId: 'th-1', message: '2단계 빼줘', turn: { conversationId: 'conv-1', runId: 'run-2' } })
  gate2.resolve()
  const r3 = await p3
  assert.equal(r3.status, 'none')
})

test('6.3 procedure-talk: TOCTOU prevents approving replaced pending question or undoing over a newer edit', async () => {
  let proc = {
    id: 'proc-1', name: '결제', revision: 1, updatedAt: 100, source: { clientThreadId: 'th-1' }, params: [],
    steps: [
      { id: 's1', op: 'fill', target: { label: '금액' } },
      { id: 's2', op: 'click', target: { label: '제출' }, confirm: 'submit' },
      { id: 's3', op: 'click', target: { label: '결제' }, confirm: 'payment' },
    ],
  }
  const service = {
    list: async () => [{ id: proc.id }],
    get: async () => proc,
    update: async (_id, next) => { proc = { ...proc, ...next, updatedAt: proc.updatedAt + 1 }; return { ok: true, procedure: proc } },
  }
  const slowYes = deferred()
  let mode = 'ask_s2'
  let updates = 0
  const origUpdate = service.update
  service.update = async (...a) => { updates++; return origUpdate(...a) }
  const client = {
    decide: async () => {
      if (mode === 'ask_s2') {
        return {
          answers: {
            procedure_edit_confirm: choiceAnswer(EDIT_REMOVE, ['none'], 0.98),
            procedure_edit_step: choiceAnswer('step_2', ['none'], 0.98),
          },
        }
      }
      if (mode === 'slow_yes') {
        await slowYes.promise
        return {
          answers: {
            procedure_edit_confirm: choiceAnswer(EDIT_YES, ['none'], 0.98),
            procedure_edit_step: choiceAnswer('none', ['step_1'], 0.98),
          },
        }
      }
      // ask_s3
      return {
        answers: {
          procedure_edit_confirm: choiceAnswer(EDIT_REMOVE, ['none'], 0.98),
          procedure_edit_step: choiceAnswer('step_3', ['none'], 0.98),
        },
      }
    },
  }
  let seq = 0
  const talk = createProcedureTalk({ enabled: () => true, procedures: () => service, client, newId: () => `pend-${++seq}` })
  const ask1 = await talk.intent({ clientThreadId: 'th-1', message: '2단계 빼줘', turn: { conversationId: 'c1', runId: 'r1' } })
  assert.equal(ask1.status, 'ask')
  assert.equal(ask1.pendingId, 'pend-1')

  // Start answering pend-1 ("yes"), but before it resolves, a new question pend-2 (remove s3 payment) replaces state.pending!
  mode = 'slow_yes'
  const yesAttempt = talk.intent({ clientThreadId: 'th-1', message: '응', turn: { conversationId: 'c1', runId: 'r2' } })
  await new Promise(r => setImmediate(r))
  mode = 'ask_s3'
  const ask2 = await talk.intent({ clientThreadId: 'th-1', message: '3단계 빼줘', turn: { conversationId: 'c1', runId: 'r3' } })
  assert.equal(ask2.pendingId, 'pend-2')
  slowYes.resolve()
  const yesRes = await yesAttempt
  assert.equal(yesRes.status, 'none', 'stale yes for pend-1 must NOT approve pend-2 (payment step removal)')
  assert.equal(updates, 0)
  assert.equal(proc.steps.length, 3)

  // Also verify stale undo cannot overwrite an external edit made while decide() was awaiting.
  const slowUndo = deferred()
  let undoMode = 'edit'
  let undoProc = {
    id: 'proc-u', name: 'UndoTest', revision: 1, updatedAt: 100, source: { clientThreadId: 'th-u' }, params: [],
    steps: [{ id: 's1', op: 'fill', target: { label: 'A' } }, { id: 's2', op: 'click', target: { label: 'B' } }],
  }
  const undoSvc = {
    list: async () => [{ id: undoProc.id }],
    get: async () => undoProc,
    update: async (_id, next) => { undoProc = { ...undoProc, ...next, updatedAt: undoProc.updatedAt + 1 }; return { ok: true, procedure: undoProc } },
  }
  const undoClient = {
    decide: async () => {
      if (undoMode === 'edit') {
        return {
          answers: {
            procedure_edit_confirm: choiceAnswer(EDIT_REMOVE, ['none'], 0.98),
            procedure_edit_step: choiceAnswer('step_2', ['none'], 0.98),
          },
        }
      }
      await slowUndo.promise
      return {
        answers: {
          procedure_edit_confirm: choiceAnswer(EDIT_UNDO, ['none'], 0.98),
          procedure_edit_step: choiceAnswer('none', ['step_1'], 0.98),
        },
      }
    },
  }
  const talk2 = createProcedureTalk({ enabled: () => true, procedures: () => undoSvc, client: undoClient })
  assert.equal((await talk2.intent({ clientThreadId: 'th-u', message: '2단계 빼줘', turn: { conversationId: 'cu', runId: 'ru1' } })).status, 'changed')
  undoMode = 'undo'
  const undoPromise = talk2.intent({ clientThreadId: 'th-u', message: '되돌려줘', turn: { conversationId: 'cu', runId: 'ru2' } })
  await new Promise(r => setImmediate(r))
  // Simulate external editor updating the procedure while undo was awaiting decide().
  undoProc = { ...undoProc, name: 'ExternalEdit', updatedAt: 999 }
  slowUndo.resolve()
  const undoRes = await undoPromise
  assert.equal(undoRes.status, 'none')
  assert.equal(undoProc.name, 'ExternalEdit')
})

// ============================================================================
// 7. egdesk-host-control.mjs
// ============================================================================

test('7.1 host-control: after close(), pulse reports dead and handBack cannot reopen gate or lease', async () => {
  let t = 1000
  const hc = createHostControl({
    monotonic: () => t,
    now: () => t,
    setRepeat: () => ({ id: 1 }),
    clearRepeat: () => {},
    makeAgent: () => ({
      attachLease: () => {},
      start: async () => {},
      stop: async () => { throw new Error('stop failed') },
      guardAlive: () => true, // helper still reports alive even after close() failed to stop it!
      status: () => ({ state: 'running', alive: true, inputMonitor: true, failures: 0 }),
    }),
  })
  hc.ensureAgent()
  hc.pulse()
  await hc.close()
  const shown = hc.state({ rows: false })
  assert.equal(shown.gate.open, false)
  const reopened = await hc.control({ action: 'handBack', epoch: shown.lease.epoch, gateEpoch: shown.gate.epoch })
  assert.equal(reopened.ok, false)
  assert.equal(hc.gate.status().open, false, 'gate must never reopen after close()')
})

test('7.2 host-control: failed attachLease callback cannot drive activity; pulseMs=NaN uses safe default', () => {
  let capturedOnEvent = null
  let repeatMs = null
  const hc = createHostControl({
    pulseMs: Number.NaN,
    setRepeat: (_fn, ms) => { repeatMs = ms; return { id: 1 } },
    clearRepeat: () => {},
    makeAgent: onEvent => {
      capturedOnEvent = onEvent
      return {
        attachLease: () => { throw new Error('attach failed') },
        start: async () => {},
        stop: async () => {},
        guardAlive: () => true,
        status: () => ({}),
      }
    },
  })
  hc.ensureAgent()
  assert.equal(repeatMs, null)
  const before = hc.state().rows.length
  capturedOnEvent({ type: 'host.event', kind: 'app.front', app: { bundleId: 'com.apple.Safari', name: 'Safari' } })
  assert.equal(hc.state().rows.length, before, 'orphaned callback from failed agent must be ignored')

  let validRepeatMs = null
  const hc2 = createHostControl({
    pulseMs: Number.NaN,
    setRepeat: (_fn, ms) => { validRepeatMs = ms; return { id: 2 } },
    clearRepeat: () => {},
    makeAgent: () => ({ attachLease: () => {}, start: async () => {}, stop: async () => {}, guardAlive: () => false, status: () => ({}) }),
  })
  hc2.ensureAgent()
  assert.equal(validRepeatMs, 500)
})

test('7.3 host-control HTTP: empty sinceAt= does not coerce to 0; invalid error.httpStatus falls back to 500', async () => {
  const PORT = 41922
  const hc = createHostControl({ monotonic: () => 0, now: () => 0, setRepeat: () => null, clearRepeat: () => {} })
  hc.activity.noteControlEvent({ type: 'control.state', state: 'user', reason: 'test', epoch: 1 })
  const handler = createHostControlHttpHandler(hc, { port: PORT })
  const getReq = { method: 'GET', url: '/host/activity?sinceAt=&limit=', socket: { remoteAddress: '127.0.0.1' }, headers: { host: `127.0.0.1:${PORT}` } }
  const getRes = { writeHead(status) { this.status = status }, end(b) { this.body = JSON.parse(b) } }
  await handler(getReq, getRes, new URL(getReq.url, `http://127.0.0.1:${PORT}`))
  assert.equal(getRes.status, 200)
  assert.ok(getRes.body.rows.length >= 1, 'empty sinceAt= must not drop rows at timestamp 0')

  const badHandler = createHostControlHttpHandler({
    ensureAgent: () => {},
    state: () => { throw Object.assign(new Error('boom'), { httpStatus: 'not-a-code' }) },
    control: async () => ({}),
  }, { port: PORT })
  const errRes = {
    writeHead(status) {
      if (!Number.isInteger(status) || status < 100 || status > 599) throw new RangeError('ERR_HTTP_INVALID_STATUS_CODE')
      this.status = status
    },
    end(b) { this.body = JSON.parse(b) },
  }
  await badHandler(getReq, errRes, new URL('/host/activity', `http://127.0.0.1:${PORT}`))
  assert.equal(errRes.status, 500)
})

// ============================================================================
// 8. egdesk-membrain-dream-gate.mjs
// ============================================================================

test('8.1 dream-gate pacer: invalid retryAfterMs never poisons cooldown to NaN/Infinity; NaN gapMs/now fail safe', async () => {
  let clock = 1000
  let fail429 = true
  let calls = 0
  const gate = createDreamGate({
    now: () => clock,
    wait: async ms => { clock += ms },
    gapMs: Number.NaN,
    client: {
      decide: async ({ questions: [q] }) => {
        calls++
        if (fail429) throw Object.assign(new Error('429'), { status: 429, code: 'rate_limited', retryAfterMs: 'invalid-string' })
        return { answers: { [q.name]: { type: 'predicate', probability: 0 } } }
      },
    },
  })
  const args = { turns: [{ text: 'hello' }], ontology: { nodes: [], snapshots: [] } }
  const first = await gate(args)
  assert.equal(first.steps[0].reason, 'rate_limited')
  // On unpatched code, cooldown became NaN so the immediate next call bypassed cooldown!
  fail429 = false
  const second = await gate(args)
  assert.equal(second.steps[0].reason, 'paced_out', 'invalid retryAfterMs must still enforce 60s cooldown')
  assert.equal(calls, 1)

  // Infinity retryAfterMs must be clamped so pacer recovers instead of permanent DoS.
  let clock2 = 1000
  let failInf = true
  const gateInf = createDreamGate({
    now: () => clock2,
    wait: async ms => { clock2 += ms },
    gapMs: 0,
    client: {
      decide: async ({ questions: [q] }) => {
        if (failInf) throw Object.assign(new Error('429'), { status: 429, code: 'rate_limited', retryAfterMs: Number.POSITIVE_INFINITY })
        return { answers: { [q.name]: { type: 'predicate', probability: 0 } } }
      },
    },
  })
  await gateInf(args)
  failInf = false
  clock2 += 600_001
  const recovered = await gateInf(args)
  assert.equal(recovered.write, false, 'clamped cooldown must recover after MAX_COOLDOWN_MS')

  // NaN clock fails closed as paced_out.
  let nanCalls = 0
  const gateNanClock = createDreamGate({
    now: () => Number.NaN,
    gapMs: 0,
    client: { decide: async () => { nanCalls++; return {} } },
  })
  const rNan = await gateNanClock(args)
  assert.equal(rNan.steps[0].reason, 'paced_out')
  assert.equal(nanCalls, 0)
})

test('8.2 dream-gate: null/malformed turns, circular ontology, and throwing egress in selector fail safely', async () => {
  const gate = createDreamGate({ gapMs: 0, client: { decide: async () => ({ answers: {} }) } })
  assert.equal((await gate()).reason, 'no_input')
  assert.equal((await gate({ turns: [null, { text: '   ' }] })).reason, 'no_input')
  const circ = {}
  circ.self = circ
  const circRes = await gate({ turns: [{ text: 'fact' }], ontology: circ })
  // First ask('report') does not include ontology -> uncertain; test directly via predicate=1 so ask('exact', true) hits circular ontology:
  const gate2 = createDreamGate({
    gapMs: 0,
    client: { decide: async ({ questions: [q] }) => ({ answers: { [q.name]: { type: 'predicate', probability: 1 } } }) },
  })
  const circOut = await gate2({ turns: [{ text: 'fact' }], ontology: circ })
  assert.equal(circOut.write, true)
  assert.equal(circOut.steps.at(-1).reason, 'restricted_input')

  const sel = createDreamCandidateSelector({
    gapMs: 0,
    client: { decide: async () => ({ answers: { dream_cand_1: { type: 'predicate', probability: 0.99 }, dream_cand_2: { type: 'predicate', probability: 0.99 } } }) },
    egress: { allows: () => { throw new Error('egress crashed') } },
  })
  const denied = await sel({ turns: [{ text: 'hi' }], candidates: [{ id: 'c1', title: 'Alpha' }] })
  assert.equal(denied.status, 'unavailable')
  assert.equal(denied.reason, 'egress_disallowed')

  const selDup = createDreamCandidateSelector({
    gapMs: 0,
    client: { decide: async () => ({ answers: { dream_cand_1: { type: 'predicate', probability: 0.99 }, dream_cand_2: { type: 'predicate', probability: 0.99 } } }) },
  })
  const dedup = await selDup({ turns: [{ text: 'hi' }], candidates: [{ id: 'c1', title: 'Alpha' }, { id: 'c1', title: 'Alpha2' }] })
  assert.deepEqual(dedup.selectedIds, ['c1'])
})

// ============================================================================
// 9. egdesk-bridge-settings.mjs
// ============================================================================

test('9.1 bridge-settings: __proto__ keys and invalid UTF-8 bytes are quarantined as corrupt', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-wave4-settings-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, BRIDGE_SETTINGS_FILE)

  writeFileSync(file, '{"version":1,"__proto__":{"polluted":true},"decisionContext":"on"}\n', { mode: 0o600 })
  const s1 = openBridgeSettings({ dataDir: dir, log: () => {}, now: () => 12345 })
  assert.equal(s1.status, 'recovered', '__proto__ payload must be quarantined as corrupt')
  assert.equal(s1.get('decisionContext'), null)

  writeFileSync(file, Buffer.concat([Buffer.from('{"version":1,"future":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}\n')]), { mode: 0o600 })
  const s2 = openBridgeSettings({ dataDir: dir, log: () => {}, now: () => 12346 })
  assert.equal(s2.status, 'recovered', 'invalid UTF-8 bytes must be quarantined as corrupt')
})

test('9.2 bridge-settings: write() refuses oversized settings instead of self-corrupting; corrupt filename sanitizes clock', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-wave4-settings-size-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, BRIDGE_SETTINGS_FILE)
  const pad = 'x'.repeat(MAX_BRIDGE_SETTINGS_BYTES - 40)
  writeFileSync(file, JSON.stringify({ version: 1, futurePad: pad }), { mode: 0o600 })
  const s = openBridgeSettings({ dataDir: dir, log: () => {} })
  assert.equal(s.status, 'loaded')
  const saved = s.set('decisionContext', 'advisory')
  assert.equal(saved, false, 'write() must refuse to exceed MAX_BRIDGE_SETTINGS_BYTES')
  // Original file remains readable and valid on restart!
  assert.ok(readFileSync(file).length <= MAX_BRIDGE_SETTINGS_BYTES)
  assert.equal(openBridgeSettings({ dataDir: dir, log: () => {} }).status, 'loaded')

  // Bad clock returning path traversal string cannot escape dir when quarantining corrupt file.
  const dir2 = mkdtempSync(path.join(os.tmpdir(), 'egdesk-wave4-settings-clk-'))
  t.after(() => rmSync(dir2, { recursive: true, force: true }))
  writeFileSync(path.join(dir2, BRIDGE_SETTINGS_FILE), '{bad-json', { mode: 0o600 })
  const sBadClk = openBridgeSettings({ dataDir: dir2, log: () => {}, now: () => '../escape' })
  assert.equal(sBadClk.status, 'recovered')
  assert.ok(readdirSync(dir2).some(name => /^bridge-settings\.json\.corrupt-\d+-/.test(name)))
})

// ============================================================================
// 10. egdesk-browser-procedure-run.mjs
// ============================================================================

test('10.1 browser-procedure-run: Korean NFD credential labels still blocked as human_step and NFC/NFD labelKey match', async () => {
  assert.equal(labelKey('제출'.normalize('NFC')), labelKey('제출'.normalize('NFD')))
  const nfdPassword = '비밀번호'.normalize('NFD')
  const acts = []
  const tools = {
    callTool: async (name, args) => {
      if (name === 'egdesk_browser_observe') {
        return { observationId: 'obs-1', snapshot: { revision: 1, url: 'https://example.test', interactiveElements: [{ ref: 'e1', tag: 'input', role: 'textbox', label: nfdPassword }] } }
      }
      acts.push([name, args])
      return {}
    },
  }
  const proc = {
    id: 'proc-nfd', name: 'NFD', version: 1,
    steps: [{ id: 's1', op: 'fill', target: { label: '비밀번호'.normalize('NFC') }, value: { text: 'secret123' } }],
  }
  const out = await runProcedure({ procedure: proc, cardId: 'card-1', tools })
  assert.equal(out.status, 'human_step')
  assert.equal(acts.length, 0, 'Korean NFD password field must never be filled automatically')
})

test('10.2 browser-procedure-run: stepGoal blocks prototype keys; unknown op returns step_invalid; >100 steps rejected; null elements safe', async () => {
  assert.doesNotMatch(stepGoal({ op: 'toString' }), /native code/)
  const baseTools = {
    callTool: async name => {
      if (name === 'egdesk_browser_observe') {
        return { observationId: 'obs-1', snapshot: { revision: 1, url: 'https://example.test', interactiveElements: [null, { ref: 'e1', tag: 'button', role: 'button', label: '확인', disabled: true }] } }
      }
      return {}
    },
  }
  const unknownOp = await runProcedure({ procedure: { id: 'p1', steps: [{ id: 's1', op: 'mystery' }] }, cardId: 'c1', tools: baseTools })
  assert.deepEqual([unknownOp.status, unknownOp.code], ['cannot_proceed', 'step_invalid'])

  const tooMany = await runProcedure({
    procedure: { id: 'p2', steps: Array.from({ length: 101 }, (_, i) => ({ id: `s${i}`, op: 'scroll' })) },
    cardId: 'c1',
    tools: baseTools,
  })
  assert.deepEqual([tooMany.status, tooMany.code], ['cannot_proceed', 'too_many_steps'])

  // findTarget must not crash on null elements and must not offer disabled elements to decide().
  let offeredToDecide = null
  const nullElemOut = await runProcedure({
    procedure: { id: 'p3', steps: [{ id: 's1', op: 'click', target: { label: '없는버튼' } }] },
    cardId: 'c1',
    tools: baseTools,
    decide: async ({ elements }) => { offeredToDecide = elements; return 'e1' },
  })
  assert.deepEqual(offeredToDecide, [])
  assert.deepEqual([nullElemOut.status, nullElemOut.code], ['cannot_proceed', 'target_not_found'])
})

test('10.3 browser-procedure-run: abort before startPage and mid-decide prevents browser acts; confirmed unmarked payment proceeds', async () => {
  const preAborted = new AbortController()
  preAborted.abort()
  let calls = 0
  const res1 = await runProcedure({
    procedure: { id: 'p-ab1', start: { url: 'https://other.test/', host: 'other.test' }, steps: [{ id: 's1', op: 'scroll' }] },
    cardId: 'c1',
    signal: preAborted.signal,
    tools: { callTool: async () => { calls++; return {} } },
  })
  assert.deepEqual([res1.status, res1.code], ['cannot_proceed', 'aborted'])
  assert.equal(calls, 0)

  const midAbort = new AbortController()
  const acts = []
  const res2 = await runProcedure({
    procedure: { id: 'p-ab2', steps: [{ id: 's1', op: 'click', target: { label: '없는버튼' } }] },
    cardId: 'c1',
    signal: midAbort.signal,
    tools: {
      callTool: async (name) => {
        if (name === 'egdesk_browser_observe') {
          return { observationId: 'obs-1', snapshot: { revision: 1, url: 'https://example.test', interactiveElements: [{ ref: 'e1', tag: 'button', role: 'button', label: '다음' }] } }
        }
        acts.push(name)
        return {}
      },
    },
    decide: async () => { midAbort.abort(); return 'e1' },
  })
  assert.deepEqual([res2.status, res2.code], ['cannot_proceed', 'aborted'])
  assert.equal(acts.length, 0, 'abort during decide() must prevent executing browser click')

  // Unmarked payment button stops with needs_confirm, then succeeds once explicitly confirmed.
  const payActs = []
  const payTools = {
    callTool: async (name) => {
      if (name === 'egdesk_browser_observe') {
        return { observationId: 'obs-1', snapshot: { revision: 1, url: 'https://shop.test', interactiveElements: [{ ref: 'e1', tag: 'button', role: 'button', label: '결제하기' }] } }
      }
      if (name === 'egdesk_browser_wait') return {}
      payActs.push(name)
      return {}
    },
  }
  const payProc = { id: 'p-pay', steps: [{ id: 's1', op: 'click', target: { label: '결제하기' }, expect: { kind: 'visible-text', value: '완료' } }] }
  const first = await runProcedure({ procedure: payProc, cardId: 'c1', tools: payTools })
  assert.equal(first.status, 'needs_confirm')
  assert.equal(payActs.length, 0)
  const confirmed = await runProcedure({ procedure: payProc, cardId: 'c1', fromStep: 's1', confirmed: ['s1'], tools: payTools })
  assert.equal(confirmed.status, 'done')
  assert.deepEqual(payActs, ['egdesk_browser_click'])
})

// ============================================================================
// 11. egdesk-membrain-dream.mjs
// ============================================================================

test('11.1 membrain-dream: rejected op without string error.message audits invalid_change (not undefined); null turn ignored', async () => {
  const audits = []
  const db = {
    readGraph: () => ({ version: 1, nodes: [], snapshots: [], occurrences: [], edges: [] }),
    applyDream: () => { throw { code: 'CUSTOM_NO_MSG' } }, // error.message is undefined!
    dreamAudit: (kind, _prov, reason) => audits.push({ kind, reason }),
  }
  const dream = createDream({
    store: () => db,
    engine: async () => JSON.stringify({ operations: [{ kind: 'new_thing', label: 'x', evidence: [{ mood: 'statement', turnId: 't1', quote: 'x' }] }] }),
  })
  assert.doesNotThrow(() => dream.enqueue('c1', null))
  assert.doesNotThrow(() => dream.enqueue('c1', { id: 't0', text: 12345 }))
  dream.enqueue('c1', { id: 't1', text: 'x', run: 'r1' })
  await dream.flush('c1')
  assert.deepEqual(audits, [{ kind: 'rejected', reason: 'invalid_change' }])
})

test('11.2 membrain-dream: null vs undefined profile shares earlier history; throwing pendingQuestions & NaN waitMs safe', async () => {
  const prompts = []
  const db = {
    readGraph: () => ({ version: 1, nodes: [], snapshots: [], occurrences: [], edges: [] }),
    applyDream: () => ({}),
    dreamAudit: () => {},
  }
  let seenTimerDelay = null
  const dream = createDream({
    store: () => db,
    pendingQuestions: () => { throw new Error('store unavailable') },
    waitMs: Number.NaN,
    setTimer: (fn, ms) => { seenTimerDelay = ms; return setTimeout(fn, ms) },
    clearTimer: id => clearTimeout(id),
    engine: async (_run, prompt) => { prompts.push(prompt); return '{"operations":[]}' },
  })
  dream.enqueue('c-hist', { id: 't1', text: '첫 번째 메모', profile: null, run: 'r1' })
  await dream.flush('c-hist')
  dream.enqueue('c-hist', { id: 't2', text: '두 번째 메모', run: 'r2' }) // profile omitted (undefined)
  const barrierPromise = dream.beforeCompact('c-hist')
  await Promise.all([dream.flush('c-hist'), barrierPromise])
  assert.equal(prompts.length, 2)
  assert.ok(prompts[1].includes('"id":"t1"'), 'profile: null earlier turn must be kept when next turn omits profile')
  assert.equal(seenTimerDelay, 90_000, 'NaN waitMs must fall back to DREAM_COMPACTION_WAIT_MS')
})

// ============================================================================
// 12. egdesk-terminal-state-watch.mjs
// ============================================================================

test('12.1 terminal-state-watch: noteExit during in-flight check is queued and runs after check completes', async () => {
  let clock = 1000
  const gate = deferred()
  let callNum = 0
  const watch = createTerminalStateWatch({
    runWatch: createTerminalRunWatch({ now: () => clock }),
    flag: () => 'advisory',
    now: () => clock,
    egressFor: () => ({ allows: () => true }),
    decision: {
      mode: () => 'on',
      configured: () => true,
      client: {
        decide: async ({ questions }) => {
          callNum++
          if (callNum === 1) await gate.promise
          const opts = questions[0].choices.map(o => o.value)
          const pick = opts.includes('completed_error') ? 'completed_error' : 'running_output'
          return { answers: { [questions[0].name]: choiceAnswer(pick, opts, 0.95) } }
        },
      },
    },
  })
  watch.observeOutput('s1', 'running tests...\n')
  clock += 3000
  const beatJob = watch.beat('s1')
  await new Promise(r => setImmediate(r))
  // Process exits with code 1 while beat check is still awaiting client.decide()!
  watch.noteExit({ sessionId: 's1', exitCode: 1 })
  gate.resolve()
  await beatJob
  await watch.idle()
  await new Promise(r => setImmediate(r))
  await watch.idle()
  const trail = watch.advisories()
  assert.ok(trail.some(a => a.check === 'exit' && a.state === 'completed_error'), `expected exit check in trail, got ${JSON.stringify(trail)}`)
  assert.deepEqual(watch.terminalFacts(), [], 'exited session must be cleaned up after exit check')
})

test('12.2 terminal-state-watch: forget() during busy check blocks sendKey("q") and cleans up without leaking session', async () => {
  let clock = 1000
  const gate = deferred()
  const sentKeys = []
  const watch = createTerminalStateWatch({
    runWatch: createTerminalRunWatch({ now: () => clock }),
    flag: () => 'on',
    now: () => clock,
    isAgentOwned: () => true,
    egressFor: () => ({ allows: () => true }),
    sendKey: (id, key) => { sentKeys.push([id, key]) },
    decision: {
      mode: () => 'on',
      configured: () => true,
      client: {
        decide: async ({ questions }) => {
          await gate.promise
          const opts = questions[0].choices.map(o => o.value)
          return { answers: { [questions[0].name]: choiceAnswer('stuck_in_pager', opts, 0.97) } }
        },
      },
    },
  })
  watch.observeOutput('s-forget', 'commit abc\n(END)')
  clock += 3000
  const job = watch.beat('s-forget')
  await new Promise(r => setImmediate(r))
  watch.forget('s-forget')
  assert.deepEqual(watch.terminalFacts(), [], 'forgotten session must disappear from terminalFacts immediately')
  gate.resolve()
  await job
  await watch.idle()
  assert.deepEqual(sentKeys, [], 'forgotten session must never receive sendKey("q")')
  assert.deepEqual(watch.terminalFacts(), [], 'forgotten session must be deleted after busy check completes')
})

test('12.3 terminal-state-watch: close() prevents late trail appends; NaN/0 limits cannot disable tail or trail caps', async () => {
  let clock = 1000
  const gate = deferred()
  const watch = createTerminalStateWatch({
    runWatch: createTerminalRunWatch({ now: () => clock }),
    flag: () => 'advisory',
    now: () => clock,
    limits: { tailChars: 0, maxSessions: Number.NaN, trail: Number.NaN, judgmentsPerCommand: Number.NaN, deadlineMs: Number.NaN },
    egressFor: () => ({ allows: () => true }),
    decision: {
      mode: () => 'on',
      configured: () => true,
      client: {
        decide: async ({ input, questions }) => {
          await gate.promise
          // Verify tailChars: 0 did not allow unbounded tail (>8192)!
          assert.ok(input[0].content[0].data.output_tail.length <= 2400)
          const opts = questions[0].choices.map(o => o.value)
          return { answers: { [questions[0].name]: choiceAnswer('running_output', opts, 0.95) } }
        },
      },
    },
  })
  for (let i = 0; i < 70; i++) watch.observeOutput(`sess-${i}`, 'a'.repeat(100))
  assert.ok(watch.terminalFacts().length <= 64, 'NaN maxSessions must fall back to default cap (64)')
  clock += 3000
  const job = watch.beat('sess-69')
  await new Promise(r => setImmediate(r))
  watch.close()
  gate.resolve()
  await job
  await watch.idle()
  assert.deepEqual(watch.advisories(), [], 'in-flight check must not push to advisories after close()')
})
