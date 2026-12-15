// 임시 이름(승인 대기): round 20261216 lane portable-misc-helpers-audit-1216 regression suite
// Pure-Node deterministic regression tests for confirmed leads & untouched helper hardening.
// Every test case is verified as an explicit negative mutation control against unpatched 2309da64.

import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { createDeskMcpServer } from './egdesk-desk-mcp-core.mjs'
import { nodeDistributionName, pinnedNodeExecutable } from './egdesk-node-runtime.mjs'
import { attachmentFileName } from './egdesk-portable-providers.mjs'
import { createEGDeskEncryptedEnvelope, PortableBundleError } from './egdesk-portable-bundle.mjs'
import { parseExtraEntry, EXTRA_KIND } from './egdesk-portable-extras.mjs'
import { boardToJsonCanvas } from './egdesk-json-canvas.mjs'
import { ownCommandEntry } from './egdesk-own-command-evidence.mjs'
import { createGateHookBroker, createGateHookHandler } from './egdesk-gate-hook-broker.mjs'
import { runGateHook } from './egdesk-gate-hook-core.mjs'
import { validateProcedureArgs, applyProcedureEdit, createProcedureTools } from './egdesk-browser-procedure-tools.mjs'
import { draftFromJournal } from './egdesk-browser-procedure.mjs'
import { browserStepFor } from './egdesk-browser-task-turn.mjs'
import { pageToolBrowserEquivalent, pageToolGate } from './egdesk-page-tools.mjs'
import { createComputerObserveProvider } from './egdesk-computer-observe.mjs'
import { normalizeActionResult, refusedResult } from './egdesk-computer-adapter.mjs'
import { createUserGuidanceStore } from './egdesk-user-guidance.mjs'
import { standingLine, directiveFor } from './egdesk-nunchi.mjs'
import { writeSendStamp } from './egdesk-decision-send-stamp.mjs'
import { createDecisionTransport } from './egdesk-decision-transport.mjs'
import { claudeManagedPolicyPaths } from './egdesk-claude-capacity.mjs'
import { managedMcpConfigPath } from './claude-engine-transport.mjs'
import { verifyBoardPeerSchema, verifyTurnSteerSchema } from './codex-native-schema-probe.mjs'
import { hudRoutingCapability } from './egdesk-upper-bundle.mjs'
import { pointerWriterPrompt } from './egdesk-work-placement.mjs'
import { settledRecordText } from './egdesk-record-settled.mjs'

// 1. Confirmed Lead #1 — egdesk-desk-mcp-core.mjs
test('1a. egdesk-desk-mcp-core: non-object & malformed JSON-RPC requests return -32600 Invalid Request instead of silent null drop', async () => {
  const server = createDeskMcpServer({ baseUrl: 'http://127.0.0.1:39218', fetchImpl: async () => { throw new Error('must not fetch') } })
  for (const bad of [null, 42, 'str', true, [], {}, { jsonrpc: '1.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 123 }]) {
    const res = await server.handleMessage(bad)
    assert.ok(res && typeof res === 'object', `expected JSON-RPC error object for ${JSON.stringify(bad)}, got ${String(res)}`)
    assert.equal(res.jsonrpc, '2.0')
    assert.equal(res.error?.code, -32600, `expected -32600 for ${JSON.stringify(bad)}, got ${JSON.stringify(res)}`)
  }
})

test('1b. egdesk-desk-mcp-core: tools/call rejects array/non-object params.arguments with -32602 and propagates caller AbortSignal to bridgeFetch', async () => {
  let seenSignal = null
  const server = createDeskMcpServer({
    baseUrl: 'http://127.0.0.1:39218',
    timeoutMs: 5000,
    fetchImpl: (_url, init) => {
      seenSignal = init.signal
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')), { once: true })
      })
    },
  })
  const badArgs = await server.handleMessage({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'desk_arrange', arguments: [1, 2, 3] } })
  assert.equal(badArgs?.error?.code, -32602)

  const caller = new AbortController()
  const pending = server.handleMessage({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'desk_inspect', arguments: {} } }, { signal: caller.signal })
  setImmediate(() => caller.abort(new Error('stdio disconnected')))
  const abortedReply = await pending
  assert.ok(seenSignal?.aborted, 'caller abort must abort underlying bridgeFetch signal promptly')
  assert.equal(abortedReply?.result?.isError, true)
})

// 2. Confirmed Lead #2 — egdesk-node-runtime.mjs
test('2. egdesk-node-runtime: rejects prototype-chain platform keys and NUL/empty appRoot', () => {
  for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
    assert.throws(
      () => nodeDistributionName({ platform: protoKey, arch: 'arm64' }),
      /No pinned EG-Desk Node distribution/,
      `platform=${protoKey} must throw`,
    )
    assert.throws(
      () => pinnedNodeExecutable({ appRoot: '/tmp/app', platform: protoKey, arch: 'x64' }),
      /No pinned EG-Desk Node distribution/,
      `pinnedNodeExecutable platform=${protoKey} must throw`,
    )
  }
  assert.throws(() => pinnedNodeExecutable({ appRoot: '', platform: 'darwin', arch: 'arm64' }), TypeError)
  assert.throws(() => pinnedNodeExecutable({ appRoot: '/tmp/bad\0root', platform: 'darwin', arch: 'arm64' }), TypeError)
  assert.match(nodeDistributionName({ platform: 'darwin', arch: 'arm64' }), /^node-v24\.\d+\.\d+-darwin-arm64$/)
})

// 3. Confirmed Lead #3 — egdesk-portable-providers.mjs
test('3. egdesk-portable-providers: attachmentFileName blocks prototype-chain MIME keys and normalizes MIME case', () => {
  const taken = new Set()
  for (const protoKey of ['constructor', 'toString', '__proto__', 'valueOf']) {
    const out = attachmentFileName('report', protoKey, taken)
    assert.equal(out.includes('native code'), false, `MIME=${protoKey} leaked function text: ${out}`)
    assert.equal(out.includes('[object Object]'), false, `MIME=${protoKey} leaked object text: ${out}`)
    assert.match(out, /^report(?: \(\d+\))?$/)
  }
  assert.equal(attachmentFileName('notes', 'TEXT/PLAIN; charset=utf-8', new Set()), 'notes.txt')
})

// 4. Portable bundle & extras hardening
test('4a. egdesk-portable-bundle: decrypt rejects non-string header.salt / header.streamHeader as ENVELOPE_HEADER before KDF', async () => {
  let kdfCalled = 0
  const fakeSodium = {
    crypto_pwhash_SALTBYTES: 16,
    crypto_pwhash_ALG_ARGON2ID13: 2,
    crypto_secretstream_xchacha20poly1305_KEYBYTES: 32,
    crypto_secretstream_xchacha20poly1305_HEADERBYTES: 24,
    crypto_secretstream_xchacha20poly1305_ABYTES: 17,
    crypto_secretstream_xchacha20poly1305_TAG_MESSAGE: 0,
    crypto_secretstream_xchacha20poly1305_TAG_FINAL: 3,
    crypto_pwhash: () => { kdfCalled++; return Buffer.alloc(32) },
    crypto_secretstream_xchacha20poly1305_init_push: () => ({ state: new Uint8Array(4), header: Buffer.alloc(24) }),
    crypto_secretstream_xchacha20poly1305_init_pull: () => new Uint8Array(4),
    crypto_secretstream_xchacha20poly1305_pull: () => false,
    memzero: () => {},
  }
  const env = createEGDeskEncryptedEnvelope({ sodium: fakeSodium })
  const makeEnvelope = headerObj => {
    const h = Buffer.from(JSON.stringify(headerObj))
    const len = Buffer.alloc(4)
    len.writeUInt32BE(h.length)
    return Buffer.concat([Buffer.from('EGDESK-E1\n'), len, h])
  }
  const baseHeader = { version: 1, kdf: 'argon2id13', opslimit: 3, memlimit: 64 * 1024 * 1024, chunkSize: 1024 * 1024 }
  for (const badHeader of [
    { ...baseHeader, salt: 12345, streamHeader: Buffer.alloc(24).toString('base64') },
    { ...baseHeader, salt: Array.from({ length: 16 }, (_, i) => i), streamHeader: Array.from({ length: 24 }, (_, i) => i) },
  ]) {
    await assert.rejects(
      async () => { for await (const _ of env.decrypt(Readable.from([makeEnvelope(badHeader)]), 'passphrase-123')) {} },
      err => err instanceof PortableBundleError && err.code === 'ENVELOPE_HEADER',
      `expected PortableBundleError(ENVELOPE_HEADER) for ${JSON.stringify(badHeader.salt)}`,
    )
  }
  assert.equal(kdfCalled, 0, 'Argon2id KDF must never run on non-string salt/streamHeader')
})

test('4b. egdesk-portable-extras: parseExtraEntry handles null/primitives without TypeError and rejects negative fileDraft bytes as ENTRY_TOO_LARGE', () => {
  const damaged = reason => { throw Object.assign(new Error(reason), { code: 'PORTABLE_FILE_DAMAGED', reason }) }
  assert.equal(parseExtraEntry(null, damaged), null)
  assert.equal(parseExtraEntry(undefined, damaged), null)
  assert.equal(parseExtraEntry(42, damaged), null)
  assert.throws(
    () => parseExtraEntry({ kind: EXTRA_KIND.fileDraft, v: 1, name: 'a.txt', sourceId: null, bytes: -1, sha256: '0'.repeat(64), text: '' }, damaged),
    err => err.code === 'PORTABLE_ENTRY_UNSAFE' && err.reason === 'ENTRY_TOO_LARGE',
  )
})

// 5. JSON Canvas export prototype lookup
test('5. egdesk-json-canvas: boardToJsonCanvas blocks prototype-chain card types in CARD_LABELS', () => {
  const { canvas } = boardToJsonCanvas({
    agenda: { id: 'b1', title: 'Test' },
    cards: [
      { id: 'c1', type: 'toString', geometry: { x: 0, y: 0, width: 100, height: 100 } },
      { id: 'c2', type: 'constructor', geometry: { x: 200, y: 0, width: 100, height: 100 } },
    ],
    shapes: [],
  }, { frame: false })
  for (const node of canvas.nodes) {
    assert.equal(node.text, '카드 카드', `unexpected prototype text: ${node.text}`)
  }
})

// 6. Confirmed O(2^N) ReDoS in egdesk-own-command-evidence.mjs
test('6. egdesk-own-command-evidence: vcs regex is linear O(N) on repeated multi-equals env prefixes (no ReDoS)', () => {
  const evil = `${'a=a=a '.repeat(26)}x`
  const t0 = performance.now()
  const entry = ownCommandEntry({ command: evil, exitCode: 0 })
  const elapsedMs = performance.now() - t0
  assert.equal(entry.vcs, false)
  assert.ok(elapsedMs < 50, `expected <50ms linear match, took ${elapsedMs.toFixed(2)}ms (ReDoS!)`)
  assert.equal(ownCommandEntry({ command: 'FOO=a=b BAR=1 git -C /repo merge main', exitCode: 0 }).vcs, true)
})

// 7. Gate hook broker uncaught URL crash + gate hook core redirect: error & strict loopback check
test('7a. egdesk-gate-hook-broker: malformed req.url returns null instead of throwing uncaught TypeError', async () => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/tmp' })
  const handler = createGateHookHandler({ broker, token: 'synthetic-token-0123456789' })
  const res = { writeHead() { throw new Error('must not respond') }, end() {} }
  assert.equal(await handler({ url: 'http://[::1', socket: { remoteAddress: '127.0.0.1' }, headers: {} }, res), null)
  assert.equal(await handler({ url: '//[::1', socket: { remoteAddress: '127.0.0.1' }, headers: {} }, res), null)
})

test('7b. egdesk-gate-hook-core: sets redirect: error on fetch and rejects out-of-range/zero loopback ports', async () => {
  let capturedInit = null
  const stdin = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: '/tmp', tool_input: { command: 'ls' } })
  const token = 'synthetic-hook-token-0123456789'
  await runGateHook({
    stdin,
    env: { EGDESK_GATE_HOOK_URL: 'http://127.0.0.1:39218/egdesk/gate-hook/check', EGDESK_GATE_HOOK_TOKEN: token },
    fetchImpl: async (_url, init) => { capturedInit = init; return Response.json({ decision: 'allow' }) },
  })
  assert.equal(capturedInit?.redirect, 'error', 'gate hook fetch must set redirect: error')

  let fetchedBadPort = false
  for (const badUrl of ['http://127.0.0.1:0/egdesk/gate-hook/check', 'http://127.0.0.1:99999/egdesk/gate-hook/check']) {
    await runGateHook({
      stdin,
      env: { EGDESK_GATE_HOOK_URL: badUrl, EGDESK_GATE_HOOK_TOKEN: token },
      fetchImpl: async () => { fetchedBadPort = true; return Response.json({ decision: 'allow' }) },
    })
  }
  assert.equal(fetchedBadPort, false, 'out-of-range port URL must be rejected before fetch')
})

// 8. Browser procedure tools prototype crash + applyProcedureEdit removed step crash
test('8. egdesk-browser-procedure-tools: rejects prototype tool names and tolerates setConfirm on a step removed in same edit', async () => {
  assert.equal(validateProcedureArgs('toString', { a: 1 }), 'unknown tool')
  assert.equal(validateProcedureArgs('toString', {}), 'unknown tool')
  assert.equal(validateProcedureArgs('constructor', {}), 'unknown tool')

  const tools = createProcedureTools({
    env: { EGDESK_BROWSER_PROCEDURES: 'on' },
    procedures: { list: () => [], get: () => null, save: () => ({}), update: () => ({}), captureDraft: () => null },
    browser: { reflexScope: () => ({}) },
  })
  const reply = await tools.handle({}, { tool: 'toString', arguments: {} })
  assert.equal(JSON.parse(reply.contentItems[0].text).code, 'PROCEDURE_ARGS_INVALID')

  const proc = {
    id: 'proc-000000000001',
    name: 'Test',
    params: [],
    steps: [{ id: 's1', op: 'click' }, { id: 's2', op: 'click' }],
  }
  const edited = applyProcedureEdit(proc, { removeSteps: ['s1'], setConfirm: { s1: 'submit', s2: 'delete' } })
  assert.equal(edited.error, undefined)
  assert.deepEqual(edited.procedure.steps, [{ id: 's2', op: 'click', confirm: 'delete' }])
})

// 9a. egdesk-browser-procedure.mjs
test('9a. egdesk-browser-procedure: draftFromJournal rejects prototype-chain tool names', () => {
  const draft = draftFromJournal([{ tool: 'toString', ok: true, expectedTarget: { label: 'x' } }])
  assert.equal(draft.steps.length, 0)
})

// 9b. egdesk-browser-task-turn.mjs
test('9b. egdesk-browser-task-turn: browserStepFor rejects prototype-chain op/code/status keys', () => {
  assert.equal(browserStepFor({ taskId: 't1', seq: 1, op: 'toString' }, { clientThreadId: 'th-1' }), null)
  const endStep = browserStepFor({ taskId: 't1', seq: 2, op: 'end', code: 'toString', status: 'constructor' }, { clientThreadId: 'th-1' })
  assert.equal(endStep.op, 'blocked')
  assert.equal(typeof endStep.reason, 'undefined')
})

// 9c. egdesk-page-tools.mjs
test('9c. egdesk-page-tools: pageToolBrowserEquivalent & pageToolGate reject prototype-chain tool names', () => {
  assert.equal(pageToolBrowserEquivalent('toString'), null)
  assert.equal(pageToolBrowserEquivalent('constructor'), null)
  assert.equal(pageToolGate({ browserBinding: { cards: [{ cardId: 'c1', permission: 'interact' }] } }, { tool: 'toString' }), null)
})

// 10a. egdesk-computer-observe.mjs
test('10a. egdesk-computer-observe: rejects prototype-chain tool names and helperCodes without crashing', async () => {
  const observe = createComputerObserveProvider({
    ask: async () => 'accept',
    host: {
      ready: async () => {},
      listApps: async () => { throw Object.assign(new Error('boom'), { helperCode: 'toString' }) },
      listWindows: async () => ({ windows: [] }),
      capture: async () => ({}),
      readElements: async () => ({}),
    },
  })
  const badTool = await observe.dispatch({}, { tool: 'toString', arguments: {} })
  assert.equal(JSON.parse(badTool.contentItems[0].text).error.code, 'unknown_tool')

  const badHelperCode = await observe.dispatch({}, { tool: 'egdesk_computer_list_apps', arguments: {} })
  assert.equal(JSON.parse(badHelperCode.contentItems[0].text).error.code, 'helper_unavailable')
})

// 10b. egdesk-computer-adapter.mjs
test('10b. egdesk-computer-adapter: normalizeActionResult & refusedResult ignore prototype-chain codes in HINTS', () => {
  const res = normalizeActionResult({ effect: 'refused', error: { code: 'toString' } })
  assert.equal(res.error.hint, null)
  assert.equal(refusedResult('constructor').error.hint, null)
})

// 11. User guidance & send stamp temp-file cleanup + rollback on failed rename
test('11a. egdesk-user-guidance: unlinks temp file and rolls back in-memory entries when atomic rename fails', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-ug-fail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Pre-create a directory at the target file path so renameSync(tmp, file) fails with EISDIR!
  const targetDir = path.join(dir, 'egdesk-user-guidance.json')
  mkdirSync(targetDir)

  const store = createUserGuidanceStore({ dataDir: dir, log: () => {} })
  const proposed = store.propose({ guidance: 'language', value: 'korean', kind: 'instruction_change', strength: 'clear', sourceRef: 'chat-message:m1', thread: 't1' })
  assert.equal(proposed, null)
  assert.equal(store.size(), 0, 'failed save must NOT mutate in-memory entries')
  const leftovers = readdirSync(dir).filter(name => name.endsWith('.tmp'))
  assert.deepEqual(leftovers, [], 'failed atomic rename must not leak .tmp files')
})

test('11b. egdesk-decision-send-stamp: unlinks temp file when atomic rename fails', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-stamp-fail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const targetDir = path.join(dir, 'stamp.json')
  mkdirSync(targetDir)

  assert.throws(() => writeSendStamp(targetDir, { startedAt: new Date().toISOString(), runner: 'test' }))
  const leftovers = readdirSync(dir).filter(name => name.endsWith('.tmp'))
  assert.deepEqual(leftovers, [], 'failed writeSendStamp must not leak .tmp files')
})

// 12. Decision transport: async rejection on bad URL & 204 keep-alive drain
test('12. egdesk-decision-transport: invalid URL rejects asynchronously (Promise) and 204 response drains socket for reuse', async t => {
  const tr = createDecisionTransport()
  t.after(() => tr.close())

  let threwSync = false
  let promise
  try { promise = tr.fetch('not-a-valid-url') } catch { threwSync = true }
  assert.equal(threwSync, false, 'fetch() must reject asynchronously, not throw synchronously')
  await assert.rejects(promise, TypeError)

  let connections = 0
  const srv = http.createServer((req, res) => {
    if (req.url === '/empty') { res.writeHead(204); res.end(); return }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}')
  })
  srv.on('connection', () => { connections++ })
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve))
  t.after(() => { srv.closeAllConnections(); srv.close() })
  const base = `http://127.0.0.1:${srv.address().port}`

  const r1 = await tr.fetch(`${base}/empty`, { method: 'POST', body: '{}' })
  assert.equal(r1.status, 204)
  await new Promise(resolve => setTimeout(resolve, 30))
  const r2 = await tr.fetch(`${base}/ok`, { method: 'POST', body: '{}' })
  await r2.text()
  assert.equal(connections, 1, '204 response must drain stream so keep-alive socket is reused')
})

// 13a. egdesk-nunchi.mjs
test('13a. egdesk-nunchi: standingLine & directiveFor block prototype-chain language names', () => {
  assert.doesNotMatch(standingLine('language', 'toString'), /native code/)
  assert.doesNotMatch(directiveFor({ change: true, forceful: true, about: 'language', language: 'constructor' }).line, /native code/)
})

// 13b. egdesk-claude-capacity.mjs
test('13b. egdesk-claude-capacity: claudeManagedPolicyPaths falls back cleanly on prototype-chain platform key', () => {
  assert.equal(claudeManagedPolicyPaths('toString').settings, '/etc/claude-code/managed-settings.json')
})

// 13c. claude-engine-transport.mjs
test('13c. claude-engine-transport: managedMcpConfigPath falls back cleanly on prototype-chain platform key', () => {
  assert.equal(managedMcpConfigPath('toString'), '/etc/claude-code/managed-mcp.json')
})

// 13d. codex-native-schema-probe.mjs
test('13d. codex-native-schema-probe: verifyBoardPeerSchema & verifyTurnSteerSchema ignore inherited prototype definitions', () => {
  const inheritedProto = {
    FakeItem: {
      oneOf: [{
        required: ['type', 'text', 'text_elements'],
        properties: { type: { enum: ['text'] }, text: { type: 'string' }, text_elements: { type: 'array' } },
      }],
    },
    FakeEntry: {
      required: ['kind', 'value'],
      properties: { kind: { type: 'string', enum: ['untrusted'] }, value: { type: 'string' } },
    },
  }
  const inheritedDefs = Object.create(inheritedProto)
  const peerParams = {
    title: 'TurnSteerParams',
    type: 'object',
    definitions: inheritedDefs,
    required: ['threadId', 'input', 'expectedTurnId'],
    properties: {
      threadId: { type: 'string' },
      expectedTurnId: { type: 'string' },
      clientUserMessageId: { type: 'string' },
      input: { type: 'array', items: { $ref: '#/definitions/FakeItem' } },
      additionalContext: { type: 'object', additionalProperties: { $ref: '#/definitions/FakeEntry' } },
    },
  }
  const peerResp = { title: 'TurnSteerResponse', required: ['turnId'], properties: { turnId: { type: 'string' } } }
  const steerReq = { oneOf: [{ properties: { method: { enum: ['turn/steer'] } } }] }
  assert.equal(verifyBoardPeerSchema(peerParams, peerResp), false, 'verifyBoardPeerSchema must ignore inherited prototype definitions')
  assert.equal(verifyTurnSteerSchema(steerReq, peerParams, peerResp), false, 'verifyTurnSteerSchema must ignore inherited prototype definitions')
})

// 13e. egdesk-upper-bundle.mjs
test('13e. egdesk-upper-bundle: hudRoutingCapability rejects prototype-chain EGDESK_HUD_ROUTING values', () => {
  assert.equal(hudRoutingCapability({ EGDESK_HUD_ROUTING: 'toString' }), null)
})

// 13f. egdesk-work-placement.mjs
test('13f. egdesk-work-placement: pointerWriterPrompt rejects prototype-chain pointerWhere & pointerDistance', () => {
  assert.doesNotMatch(pointerWriterPrompt({ pointerWhere: 'toString', pointerDistance: 'constructor' }), /native code/)
})

// 13g. egdesk-record-settled.mjs
test('13g. egdesk-record-settled: settledRecordText rejects prototype-chain status keys', () => {
  const settled = settledRecordText({ write: { kind: 'pending_reading', title: 'T', status: 'toString', recordStatus: 'constructor' } })
  assert.doesNotMatch(settled, /native code/)
})
