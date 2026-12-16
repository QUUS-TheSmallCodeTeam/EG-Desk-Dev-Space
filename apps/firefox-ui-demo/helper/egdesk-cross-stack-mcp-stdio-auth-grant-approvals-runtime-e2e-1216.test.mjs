// 임시 이름(승인 대기): Cycle AJ — Cross-Stack Adversarial E2E Security, Crash & Isolation Regression Suite
// Covers Stack 1 (egdesk-brief-mcp-stdio, egdesk-desk-mcp-stdio, egdesk-brief-schema),
// Stack 2 (codex-bridge-engine-auth, codex-native-tool-manifest, codex-tool-errors,
//          egdesk-browser-grant-path, egdesk-chat-choice, egdesk-decision-first-approvals,
//          egdesk-decision-gemini-tier, egdesk-decision-provider-ui), and
// Stack 3 (egdesk-error-text, egdesk-heartbeat-providers, egdesk-local-capacity, egdesk-no-folder,
//          egdesk-session-topic, egdesk-talk-note, egdesk-turn-memory-wiring, egdesk-memory-journey,
//          egdesk-briefing-fact-wording, egdesk-briefing-publish.support).
// Pure-Node (zero Firefox launches), strictly ephemeral 127.0.0.1:0 servers.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { startBriefStdioMcp } from './egdesk-brief-mcp-stdio.mjs'
import { startDeskStdioMcp } from './egdesk-desk-mcp-stdio.mjs'
import * as BriefSchema from './egdesk-brief-schema.mjs'
import { createChatEngineAuth } from './codex-bridge-engine-auth.mjs'
import { specManifestEntries, verifiedManifestOwners } from './codex-native-tool-manifest.mjs'
import { classifyPublicToolError } from './codex-tool-errors.mjs'
import { BROWSER_GRANT_PATHS, grantHint } from './egdesk-browser-grant-path.mjs'
import { runChatChoice, validateChatChoice } from './egdesk-chat-choice.mjs'
import { approvalOutcomeBlock } from './egdesk-decision-first-approvals.mjs'
import {
  DECISION_GEMINI_TIER_PROVIDERS,
  createDecisionGeminiTier,
  decisionGeminiTierEnabled,
} from './egdesk-decision-gemini-tier.mjs'
import { createDecisionProviderUi } from './egdesk-decision-provider-ui.mjs'
import { extractErrorCode, extractErrorText } from './egdesk-error-text.mjs'
import {
  browserTaskRow,
  feedBrowserTask,
  observeTerminalLoop,
  runTerminalLoopWithHeartbeat,
} from './egdesk-heartbeat-providers.mjs'
import { createLocalCapacity, LOCAL_HOST_PRESSURE } from './egdesk-local-capacity.mjs'
import { NO_FOLDER_HINT, NO_FOLDER_MESSAGE, noFolderBody } from './egdesk-no-folder.mjs'
import { planSessionTopic } from './egdesk-session-topic.mjs'
import { talkRequestsNote } from './egdesk-talk-note.mjs'
import { createTurnMemoryConfig, turnMemoryFlagsFromEnv } from './egdesk-turn-memory-wiring.mjs'
import { classifyReport, runJourneyLive, scoreJourney } from './egdesk-memory-journey.mjs'
import { buildFactWordingPlan } from './egdesk-briefing-fact-wording.mjs'
import * as PublishSupport from './egdesk-briefing-publish.support.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

const SECRETS = Object.freeze({
  gemini: 'AI' + 'zaSyFakeGeminiKey9876543210abcdefghij',
  oauth: 'ya29.a0AfH6SMFakeGoogleOAuthToken9988776655',
  refresh: '1//0gFakeRefreshToken1234567890abcdefGHIJK',
  openai: 'sk-proj-FakeOpenAiSecret0123456789abcdefWXYZ',
  bearer: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyMSJ9.FakeSig1234567890',
  cookie: 'Cookie: session_id=FakeSessionSecret99887766',
  koNfc: '비밀번호: SuperSecretKoPass99',
  koNfd: `${'비밀번호'.normalize('NFD')}: SuperSecretNfdPass88`,
})
const SECRET_CANARIES = Object.freeze([
  'AI' + 'zaSyFakeGeminiKey9876543210abcdefghij',
  'ya29.a0AfH6SMFakeGoogleOAuthToken9988776655',
  '1//0gFakeRefreshToken1234567890abcdefGHIJK',
  'sk-proj-FakeOpenAiSecret0123456789abcdefWXYZ',
  'FakeSig1234567890',
  'FakeSessionSecret99887766',
  'SuperSecretKoPass99',
  'SuperSecretNfdPass88',
])
const GATE120_BENIGN = '13,579토큰: PG'

function assertNoSecretLeak(value, label) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  for (const canary of SECRET_CANARIES) {
    assert.equal(text.includes(canary), false, `${label}: leaked secret canary ${canary.slice(0, 12)}`)
  }
}

function assertWellFormedDeep(value, label, seen = new Set()) {
  if (typeof value === 'string') {
    assert.equal(value.isWellFormed(), true, `${label}: contains lone surrogate`)
    return
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) assertWellFormedDeep(value[i], `${label}[${i}]`, seen)
    return
  }
  for (const [k, v] of Object.entries(value)) {
    assert.equal(k.isWellFormed(), true, `${label}.${k}: key has lone surrogate`)
    assertWellFormedDeep(v, `${label}.${k}`, seen)
  }
}

function startMockHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler)
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        port,
        close: () => new Promise(res => { server.closeAllConnections?.(); server.close(() => res()) }),
      })
    })
  })
}

function cleanChildEnv(extra = {}) {
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    TMPDIR: '/private/tmp',
    EGDESK_FIREFOX_BIN: '/nonexistent',
    ...extra,
  }
  delete env.NODE_TEST_CONTEXT
  delete env.NODE_OPTIONS
  return env
}

function spawnStdio(scriptName, env = {}) {
  const child = spawn(process.execPath, [path.join(HERE, scriptName)], {
    env: cleanChildEnv(env),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdoutBuf = ''
  let stderr = ''
  const lines = []
  const waiters = []
  child.stdout.on('data', chunk => {
    stdoutBuf += chunk.toString('utf8')
    let nl
    while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, nl).trim()
      stdoutBuf = stdoutBuf.slice(nl + 1)
      if (line) {
        if (waiters.length > 0) waiters.shift().resolve(line)
        else lines.push(line)
      }
    }
  })
  child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
  return {
    child,
    get stderr() { return stderr },
    get rawStdout() { return stdoutBuf + lines.join('\n') },
    nextJson(timeoutMs = 5000) {
      if (lines.length > 0) return Promise.resolve(JSON.parse(lines.shift()))
      return new Promise((resolve, reject) => {
        const entry = {
          resolve: line => { clearTimeout(timer); try { resolve(JSON.parse(line)) } catch (e) { reject(e) } },
        }
        const timer = setTimeout(() => {
          const i = waiters.indexOf(entry)
          if (i >= 0) waiters.splice(i, 1)
          reject(new Error(`Timed out waiting for ${scriptName} reply (stderr=${stderr.slice(0, 200)})`))
        }, timeoutMs)
        waiters.push(entry)
      })
    },
    waitExit(timeoutMs = 3000) {
      if (child.exitCode !== null || child.signalCode !== null) {
        return Promise.resolve({ exited: true, code: child.exitCode, signal: child.signalCode })
      }
      return new Promise(resolve => {
        let timer = null
        const onExit = (code, signal) => { clearTimeout(timer); resolve({ exited: true, code, signal }) }
        child.once('exit', onExit)
        timer = setTimeout(() => { child.off('exit', onExit); resolve({ exited: false, code: null, signal: null }) }, timeoutMs)
      })
    },
    killCleanly() {
      try { child.stdin.destroy() } catch {}
      try { child.stdout.destroy() } catch {}
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGKILL') } catch {}
      }
    },
  }
}

// ============================================================================
// STACK 1 — MCP Stdio Servers & Brief Schema
// ============================================================================

for (const [scriptName, startFn, toolName] of [
  ['egdesk-brief-mcp-stdio.mjs', startBriefStdioMcp, 'egdesk_brief_list'],
  ['egdesk-desk-mcp-stdio.mjs', startDeskStdioMcp, 'desk_inspect'],
]) {
  test(`S1 ${scriptName}: SSRF EGDESK_BRIDGE_URL fail-closed, null options safe, clean non-zero CLI exit`, async t => {
    const nullStarted = startFn(null)
    t.after(() => {
      nullStarted.bridge.close()
      try { process.stdin.pause?.() } catch {}
      try { process.stdin.unref?.() } catch {}
    })

    for (const badUrl of [
      'http://169.254.169.254/latest/meta-data',
      'http://evil.com:39218',
      'http://[::ffff:169.254.169.254]:39218',
      'https://127.0.0.1:39218',
      'http://user:pass@127.0.0.1:39218',
    ]) {
      assert.throws(
        () => startFn({ input: new PassThrough(), output: new PassThrough(), env: { EGDESK_BRIDGE_URL: badUrl } }),
        TypeError,
        `${scriptName} must reject ${badUrl}`,
      )
    }

    const validLoopback = startFn({
      input: new PassThrough(),
      output: new PassThrough(),
      env: { EGDESK_BRIDGE_URL: 'http://127.0.0.1:39991' },
    })
    t.after(() => validLoopback.bridge.close())

    const p = spawnStdio(scriptName, { EGDESK_BRIDGE_URL: 'http://169.254.169.254/latest/meta-data' })
    t.after(() => p.killCleanly())
    const ex = await p.waitExit(3000)
    assert.equal(ex.exited, true)
    assert.notEqual(ex.code, 0)
    assert.equal(p.rawStdout.trim(), '')
  })

  test(`S1 ${scriptName}: live stdio framing, nesting depth, __proto__ strip, error secret redaction, Gate 120 & abrupt EOF`, async t => {
    const secretPayload = [
      `benign ${GATE120_BENIGN}`,
      SECRETS.gemini, SECRETS.oauth, SECRETS.refresh, SECRETS.openai,
      SECRETS.bearer, SECRETS.koNfc, SECRETS.koNfd, SECRETS.cookie,
      'lone\uD800surrogate',
    ].join(' | ')
    const srv = await startMockHttpServer((_req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: secretPayload, message: secretPayload }))
    })
    t.after(() => srv.close())

    const p = spawnStdio(scriptName, { EGDESK_BRIDGE_PORT: String(srv.port) })
    t.after(() => p.killCleanly())

    // Oversized Content-Length header frame -> -32700 without OOM
    p.child.stdin.write('Content-Length: 999999999\r\n\r\n')
    assert.equal((await p.nextJson()).error?.code, -32700)

    // Oversized NDJSON line (>256 KiB) -> -32600
    p.child.stdin.write('{"jsonrpc":"2.0","id":2,"method":"ping","params":{"pad":"' + 'A'.repeat(270 * 1024) + '"}}\n')
    assert.equal((await p.nextJson()).error?.code, -32600)

    // Batch array -> -32600
    p.child.stdin.write(JSON.stringify([{ jsonrpc: '2.0', id: 3, method: 'ping' }]) + '\n')
    assert.equal((await p.nextJson()).error?.code, -32600)

    // Deeply nested JSON (depth 80) -> -32600
    const deep = '{"a":'.repeat(80) + '1' + '}'.repeat(80)
    p.child.stdin.write(`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"${toolName}","arguments":${deep}}}\n`)
    assert.equal((await p.nextJson()).error?.code, -32600)

    // __proto__/constructor params + HTTP 500 secret redaction + Gate 120 + well-formed UTF-16
    p.child.stdin.write(`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"__proto__":{"polluted":true},"name":"${toolName}","arguments":{"__proto__":{"x":1},"constructor":{"y":2}}}}\n`)
    const errReply = await p.nextJson()
    assert.equal(errReply.id, 5)
    assert.equal(({}).polluted, undefined)
    assertNoSecretLeak(errReply, `${scriptName} HTTP 500 error`)
    assertWellFormedDeep(errReply, `${scriptName} HTTP 500 error`)
    assert.ok((errReply?.result?.content?.[0]?.text || '').includes(GATE120_BENIGN))

    // Secrets embedded in unknown method / underscore-prefixed unknown tool name
    p.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 6, method: `bad/${SECRETS.gemini}` }) + '\n')
    assertNoSecretLeak(await p.nextJson(), `${scriptName} unknown method`)
    p.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: `tool_${SECRETS.oauth}_${SECRETS.koNfd}`, arguments: {} } }) + '\n')
    assertNoSecretLeak(await p.nextJson(), `${scriptName} unknown tool`)

    // Still alive, then clean EOF exit
    p.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'ping' }) + '\n')
    assert.deepEqual(await p.nextJson(), { jsonrpc: '2.0', id: 8, result: {} })
    p.child.stdin.end()
    const ex = await p.waitExit(3000)
    assert.equal(ex.exited, true)
    assert.equal(ex.code, 0)
  })
}

test('S1 egdesk-brief-schema: lone/split surrogates, getter traps, extended canvas secrets, Gate 120 & URL/NaN guards', () => {
  assert.equal(
    BriefSchema.validateVisualBrief({
      title: 'T',
      blocks: [{ type: 'actions', actions: [{ type: 'open-url', label: 'Go', url: 'javascript:alert(1)' }] }],
    }).ok,
    false,
  )
  assert.equal(
    BriefSchema.validateVisualBrief({
      title: 'Q',
      blocks: [{ type: 'quadrant', points: [{ label: 'p', x: NaN, y: Infinity }] }],
    }).ok,
    false,
  )

  const emojiSlice = BriefSchema.validateVisualBrief({
    title: 'a'.repeat(139) + '🚀',
    subtitle: 'Sub\uD800Title',
    blocks: [{ type: 'callout', title: 'C\uDC00', text: 'Body\uD800End' }],
  })
  assert.equal(emojiSlice.ok, true)
  assertWellFormedDeep(emojiSlice.brief, 'validateVisualBrief')

  const trapRes = BriefSchema.validateVisualBrief({ title: 'Trap', get blocks() { throw new Error('getter-boom') } })
  assert.equal(trapRes.ok, false)

  assertWellFormedDeep(BriefSchema.markdownToVisualBrief('# Title\uD800\n\nBody\uDC00'), 'markdownToVisualBrief')
  assert.equal(BriefSchema.sanitizeBriefUserNoteText('hi\uD800there').isWellFormed(), true)

  const ctx = BriefSchema.sanitizeCanvasContext({
    board: { id: 'b1', title: `Board ${GATE120_BENIGN} ${SECRETS.oauth} ${SECRETS.koNfc} \uD800` },
    cards: [{ id: 'c1', kind: 'memo', title: `Memo ${SECRETS.koNfd} ${SECRETS.cookie}` }],
  })
  assertNoSecretLeak(ctx, 'sanitizeCanvasContext')
  assertWellFormedDeep(ctx, 'sanitizeCanvasContext')
  assert.ok(ctx.board.title.includes(GATE120_BENIGN))
  assert.equal(BriefSchema.sanitizeCanvasContext({ get cards() { throw new Error('ctx-boom') } }).ok, false)

  assert.ok(BriefSchema.detectApprovalReceiptJargon(SECRETS.oauth))
  assert.ok(BriefSchema.detectApprovalReceiptJargon(SECRETS.gemini))
  assert.ok(BriefSchema.detectApprovalReceiptJargon(SECRETS.koNfd))
  assert.ok(BriefSchema.detectApprovalReceiptJargon(SECRETS.cookie))
  assert.equal(BriefSchema.detectApprovalReceiptJargon(GATE120_BENIGN), null)
})

// ============================================================================
// STACK 2 — Auth, Grants, Approvals, Decision Providers & Tool Errors
// ============================================================================

test('S2 codex-bridge-engine-auth: null args, strict boolean checks, invalid route, secret scrubbing on error', async () => {
  const makeChat = (routeFn = () => ({ engineId: 'codex', engineProfileId: null })) => ({
    requestEngineRoute: routeFn,
    assertEngineContext: () => {},
    assertReady: () => {},
    engines: new Map([['codex', { ensureReady: async () => {} }]]),
  })

  const okAuth = createChatEngineAuth({
    chat: makeChat(),
    refreshCodexAccount: async () => {},
    getCodexAuth: () => ({ isLoggedIn: true }),
  })
  assert.equal(await okAuth(null, null), 'codex')

  const strLoginAuth = createChatEngineAuth({
    chat: makeChat(),
    refreshCodexAccount: async () => {},
    getCodexAuth: () => ({ isLoggedIn: 'false' }),
  })
  await assert.rejects(() => strLoginAuth({}), e => e.code === 'LOGIN_REQUIRED' && e.httpStatus === 401)

  const isoAuth = createChatEngineAuth({
    chat: makeChat(() => ({ engineId: 'codex', engineProfileId: 'codex-iso-1' })),
    refreshCodexAccount: async () => {},
    getCodexAuth: () => ({ isLoggedIn: true }),
  })
  await assert.rejects(() => isoAuth({}, { allowIsolated: 'no' }), e => e.code === 'ENGINE_PROFILE_MISMATCH' && e.httpStatus === 409)

  const badRouteAuth = createChatEngineAuth({
    chat: makeChat(() => null),
    refreshCodexAccount: async () => {},
    getCodexAuth: () => ({ isLoggedIn: true }),
  })
  await assert.rejects(() => badRouteAuth({}), e => e.code === 'ENGINE_MISMATCH' && e.httpStatus === 409)

  const leakAuth = createChatEngineAuth({
    chat: makeChat(),
    refreshCodexAccount: async () => {
      throw Object.assign(
        new Error(`Refresh fail ${GATE120_BENIGN} ${SECRETS.oauth} ${SECRETS.gemini} ${SECRETS.koNfd}\n${SECRETS.cookie} \uD800`),
        { code: 'AUTH_REFRESH_FAILED', httpStatus: 502 },
      )
    },
    getCodexAuth: () => ({ isLoggedIn: true }),
  })
  let caught = null
  try { await leakAuth({}) } catch (e) { caught = e }
  assert.ok(caught)
  assert.equal(caught.code, 'AUTH_REFRESH_FAILED')
  assert.equal(caught.httpStatus, 502)
  assertNoSecretLeak(caught.message, 'engine-auth error')
  assert.equal(caught.message.isWellFormed(), true)
  assert.ok(caught.message.includes(GATE120_BENIGN))
})

test('S2 codex-native-tool-manifest: rejects coercion traps, circular/fn schemas, duplicate namespace/current keys & bad owner map', () => {
  assert.equal(specManifestEntries({ type: 'function', name: 'valid_tool', inputSchema: {} }, { toString: () => 'valid-provider' }), null)
  assert.equal(specManifestEntries({ type: 'function', name: { toString: () => 'valid_tool' }, inputSchema: {} }, 'valid-provider'), null)
  assert.equal(specManifestEntries({ type: 'function', name: Object.create(null), inputSchema: {} }, 'valid-provider'), null)
  assert.equal(specManifestEntries({ type: 'function', name: 'valid_tool', inputSchema: {} }, Symbol('p')), null)

  const circ = {}
  circ.self = circ
  assert.equal(specManifestEntries({ type: 'function', name: 'circ_tool', inputSchema: circ }, 'valid-provider'), null)
  assert.equal(specManifestEntries({ type: 'function', name: 'fn_tool', inputSchema: () => {} }, 'valid-provider'), null)
  assert.equal(specManifestEntries({
    type: 'namespace',
    name: 'ns',
    tools: [
      { type: 'function', name: 'dup', inputSchema: { a: 1 } },
      { type: 'function', name: 'dup', inputSchema: { b: 2 } },
    ],
  }, 'valid-provider'), null)

  const valid = specManifestEntries({ type: 'function', name: 'ok_tool', inputSchema: { type: 'object' } }, 'prov-a')
  const spoof = specManifestEntries({ type: 'function', name: 'ok_tool', inputSchema: { type: 'string' } }, 'prov-b')
  assert.equal(verifiedManifestOwners(valid, [null, ...valid], new Map([[valid[0].key, {}]])).status, 'mismatch')
  assert.equal(verifiedManifestOwners(valid, [...spoof, ...valid], new Map([[valid[0].key, {}]])).status, 'mismatch')
  assert.equal(verifiedManifestOwners(valid, valid, null).status, 'mismatch')
})

test('S2 codex-tool-errors & egdesk-browser-grant-path: getter/proxy/null crash safety and deep frozen grant paths', () => {
  assert.equal(classifyPublicToolError({ code: 'X' }, null).code, 'TOOL_PROVIDER_FAILED')
  const trapCode = { get code() { throw new Error(SECRETS.gemini) } }
  assert.equal(classifyPublicToolError(trapCode, { context: true }).code, 'TOOL_PROVIDER_FAILED')
  assert.equal(classifyPublicToolError(trapCode, { browser: true }).code, 'BROWSER_TOOL_FAILED')
  const trapStale = { code: 'BROWSER_OBSERVATION_STALE', get staleBy() { throw new Error('boom') } }
  assert.equal(classifyPublicToolError(trapStale, { browser: true }).code, 'BROWSER_OBSERVATION_STALE')
  const rev = Proxy.revocable({}, {})
  rev.revoke()
  assert.equal(classifyPublicToolError(rev.proxy, { context: true }).code, 'TOOL_PROVIDER_FAILED')

  assert.equal(Object.isFrozen(BROWSER_GRANT_PATHS.interact.needs), true)
  assert.throws(() => { BROWSER_GRANT_PATHS.interact.needs.push('tamper') }, TypeError)
  assert.equal(grantHint('__proto__'), null)
  assert.equal(grantHint('constructor'), null)
  assert.deepEqual(grantHint('PAGE_NO_INTERACT_GRANT'), { needs: 'person_grant', how: 'browser_card_menu', item: '대화 조작 허용' })
})

test('S2 egdesk-chat-choice: throwing error getters and inherited prototype answers fail closed to manual', async () => {
  const controller = new AbortController()
  const throwingErr = { get name() { throw new Error('name-boom') }, get code() { throw new Error('code-boom') } }
  const res1 = await runChatChoice({
    question: '어느 옵션?',
    options: ['첫 번째', '두 번째'],
    client: { decide: async () => { throw throwingErr } },
    isCurrent: () => true,
    signal: controller.signal,
  })
  assert.deepEqual(res1, { status: 'manual' })

  const inheritedAnswers = Object.create({
    chat_choice: {
      type: 'choice',
      choice: 'c1',
      confidence: 0.99,
      probabilities: [{ value: 'c1', probability: 0.98 }, { value: 'c2', probability: 0.01 }, { value: 'abstain', probability: 0.01 }],
    },
  })
  const res2 = await runChatChoice({
    question: '어느 옵션?',
    options: ['첫 번째', '두 번째'],
    client: { decide: async ({ authorizeDispatch }) => { authorizeDispatch(); return { answers: inheritedAnswers } } },
    isCurrent: () => true,
    signal: controller.signal,
  })
  assert.deepEqual(res2, { status: 'manual' })
  assert.equal(validateChatChoice({ question: 'q\uD800', options: ['a', 'b'] }), null)
})

test('S2 egdesk-decision-first-approvals, gemini-tier & provider-ui: secret masking, surrogates, closed reasons & fault isolation', () => {
  assert.equal(typeof approvalOutcomeBlock(null), 'string')
  assert.equal(typeof approvalOutcomeBlock({ outcome: 'ran', command: Object.create(null), tail: Object.create(null) }), 'string')
  const block = approvalOutcomeBlock({
    outcome: 'ran',
    command: `curl -H "${SECRETS.bearer}" https://api.test/x?k=${SECRETS.gemini} # ${SECRETS.koNfd}\nINJECTED`,
    exitCode: 0,
    durationMs: 400,
    tail: `${GATE120_BENIGN} ${SECRETS.oauth} ${SECRETS.openai} ${SECRETS.koNfc}\n${SECRETS.cookie}`,
  })
  assertNoSecretLeak(block, 'approvalOutcomeBlock')
  assert.ok(block.includes(GATE120_BENIGN))
  assert.equal(approvalOutcomeBlock({ outcome: 'ran', command: 'a'.repeat(299) + '🚀', tail: '🚀' + 'b'.repeat(599) + '\uD800' }).isWellFormed(), true)
  const badMeta = approvalOutcomeBlock({ outcome: 'ran', command: 'echo ok', exitCode: NaN, durationMs: -500 })
  assert.equal(badMeta.includes('-0.5 s'), false)
  assert.equal(badMeta.includes('(no exit code)'), true)
  assertNoSecretLeak(approvalOutcomeBlock({ outcome: 'ran', command: 'echo ok', exitCode: SECRETS.gemini, durationMs: Infinity }), 'exitCode')

  // egdesk-decision-gemini-tier (verified clean 0B)
  assert.equal(Object.isFrozen(DECISION_GEMINI_TIER_PROVIDERS), true)
  assert.equal(decisionGeminiTierEnabled(null), false)
  assert.throws(() => createDecisionGeminiTier(null), TypeError)
  const dummyStore = { getApiKey: () => null, hint: () => null, source: null }
  const tier = createDecisionGeminiTier({
    settings: { tier: 'paid', saved: false, persisted: true, save: () => true },
    paidStore: dummyStore,
    freeStore: dummyStore,
    verifyKey: async () => ({ status: 'verified' }),
  })
  assert.equal(tier.store('__proto__'), null)
  assert.equal(tier.verify('constructor'), null)

  // egdesk-decision-provider-ui
  const stores = { gemini: { getApiKey: () => 'k' }, openai: { getApiKey: () => 'k' } }
  const verifiers = { gemini: async () => ({ status: 'verified' }), openai: async () => ({ status: 'verified' }) }
  assert.throws(() => createDecisionProviderUi(null), TypeError)
  assert.throws(() => createDecisionProviderUi({ main: '__proto__', stores, verifiers }), TypeError)
  assert.throws(() => createDecisionProviderUi({ main: 'evil', stores, verifiers }), TypeError)

  const uiSec = createDecisionProviderUi({
    main: 'gemini',
    stores,
    verifiers,
    fallback: {
      status: () => ({ degraded: true, pinned: true, pinnedCode: SECRETS.gemini, pinnedUntil: Date.now() + 60_000, lastCode: SECRETS.openai, lastAt: Date.now(), lastProvider: 'openai', other: 'openai' }),
    },
    now: () => NaN,
  })
  const stSec = uiSec.status()
  assertNoSecretLeak(stSec, 'provider-ui status')
  assert.equal(stSec.fallback.reason, null)
  assert.equal(stSec.fallback.until, null)

  const uiFault = createDecisionProviderUi({
    main: 'gemini',
    stores: { gemini: { getApiKey: () => { throw new Error('boom') } }, openai: { getApiKey: () => 'k' } },
    verifiers,
    fallback: { status: () => { throw new Error('fb boom') } },
    now: () => { throw new Error('clock boom') },
  })
  assert.equal(uiFault.status().keys.gemini.saved, false)
  assert.equal(uiFault.status().fallback.state, 'off')
})

// ============================================================================
// STACK 3 — Central Runtime Plumbing
// ============================================================================

test('S3 egdesk-error-text: circular .cause, huge AggregateError DoS, throwing getters, lone surrogates, secret scrubbing & Gate 120', () => {
  assert.equal(extractErrorText({ get message() { throw new Error('m') }, code: 'E_SAFE' }), 'E_SAFE')
  assert.equal(extractErrorText({ get message() { throw new Error('m') }, get code() { throw new Error('c') } }), '')
  assert.equal(extractErrorCode({ get code() { throw new Error('c') }, get error() { throw new Error('e') } }), '')
  const rev = Proxy.revocable({}, {})
  rev.revoke()
  assert.equal(extractErrorText(rev.proxy), '')

  const a = new Error('')
  const b = new Error('', { cause: a })
  a.cause = b
  assert.equal(extractErrorText(a), '')
  assert.equal(extractErrorText(new Error('', { cause: new Error('inner root cause') })), 'inner root cause')

  const huge = new Array(50_000).fill(null)
  huge[4] = new Error('agg inner')
  const t0 = performance.now()
  assert.equal(extractErrorText(new AggregateError(huge, '')), 'agg inner')
  assert.ok(performance.now() - t0 < 200)

  assert.equal(extractErrorText('bad\uD800err').isWellFormed(), true)
  const scrubbed = extractErrorText(new Error(`fail ${GATE120_BENIGN} ${SECRETS.gemini} ${SECRETS.oauth} ${SECRETS.openai} ${SECRETS.bearer} ${SECRETS.koNfd}\n${SECRETS.cookie}`))
  assertNoSecretLeak(scrubbed, 'extractErrorText')
  assert.ok(scrubbed.includes(GATE120_BENIGN))
})

test('S3 egdesk-heartbeat-providers & egdesk-local-capacity: NaN/negative/backward clock, closed labels & observer fault isolation', async () => {
  const row = browserTaskRow({
    active: true, status: 'paused', asked: false,
    stepsDone: NaN, stepsRemaining: -5, lastActionAgeMs: Infinity, idleMs: -10,
    waitingKind: SECRETS.gemini, waitingCode: SECRETS.oauth,
  })
  assert.equal(row.stepsDone, null)
  assert.equal(row.stepsRemaining, null)
  assert.equal(row.lastActionAgeMs, null)
  assert.equal(row.idleMs, null)
  assert.equal(row.awaiting, null)
  assert.equal(row.awaitingCode, null)
  assertNoSecretLeak(row, 'browserTaskRow')
  assert.equal(browserTaskRow({ get active() { throw new Error('boom') } }), null)

  const feed = feedBrowserTask(
    { snapshot: () => { throw new Error('snap') }, register: () => { throw new Error('reg') } },
    { facts: () => null },
  )
  assert.equal(feed.facts(), null)

  const deps = {
    assess: async () => ({ approval: false, source: 'floor', reasons: [] }),
    judge: async () => ({ state: 'completed_ok', source: 'decision' }),
    pick: async blocks => ({ blocks: blocks.slice(0, 1), source: 'fallback' }),
    runtime: { start: async () => ({ poll: async () => ({ alive: false, exitCode: 0, tail: '', quietMs: 0 }), write: async () => {} }) },
    human: { approve: async () => true },
    subjective: async () => null,
    applyFix: async () => {},
  }
  assert.equal(observeTerminalLoop(deps).deps.human.answer, undefined)
  assert.equal((await runTerminalLoopWithHeartbeat({ register: () => { throw new Error('reg') } }, { command: 'ls', deps })).status, 'completed_ok')
  assert.equal((await runTerminalLoopWithHeartbeat({ register: () => () => { throw new Error('unreg') } }, { command: 'ls', deps })).status, 'completed_ok')

  // egdesk-local-capacity
  const cNull = createLocalCapacity(null)
  assert.equal(cNull.additionalLaunchReason(), null)
  cNull.close()

  let negTick = -2000
  let pNeg = null
  const cNeg = createLocalCapacity({
    monitor: { sampleCpu: () => ({ host: 'local-computer', scope: 'host', at: negTick, cpu: { status: 'ok', basis: 'all-logical-cores', percent: 99, intervalMs: 1000 } }) },
    now: () => negTick,
    setPoll: fn => { pNeg = fn; return 1 },
    clearPoll: () => {},
  })
  negTick = -1000
  pNeg()
  assert.equal(cNeg.additionalLaunchReason(), null)
  cNeg.close()

  let sampleAt = 5000
  let pBack = null
  const cBack = createLocalCapacity({
    monitor: { sampleCpu: () => ({ host: 'local-computer', scope: 'host', at: sampleAt, cpu: { status: 'ok', basis: 'all-logical-cores', percent: 99, intervalMs: 1000 } }) },
    now: () => 5000,
    setPoll: fn => { pBack = fn; return 2 },
    clearPoll: () => {},
  })
  sampleAt = 4000
  pBack()
  sampleAt = 5000
  pBack()
  assert.equal(cBack.additionalLaunchReason(), null)
  cBack.close()

  let throwClock = false
  const cThrow = createLocalCapacity({
    monitor: { sampleCpu: () => ({ host: 'local-computer', scope: 'host', at: 1000, cpu: { status: 'ok', basis: 'all-logical-cores', percent: 99, intervalMs: 1000 } }) },
    now: () => { if (throwClock) throw new Error('clock'); return 1000 },
    setPoll: () => 3,
    clearPoll: () => { throw new Error('clear') },
  })
  throwClock = true
  assert.equal(cThrow.additionalLaunchReason(), null)
  assert.doesNotThrow(() => cThrow.close())
  assert.equal(LOCAL_HOST_PRESSURE, 'local-host-pressure')
})

test('S3 session-topic, turn-memory-wiring, memory-journey & verified-clean support modules', async () => {
  // egdesk-session-topic
  assert.equal(planSessionTopic({ turns: [], currentKey: 'bad\uD800key' }), null)
  const p = planSessionTopic({
    turns: [{ key: 'k1', topic: 'k1', parent: null, needs: [], userText: 'hi\uD800u', assistantText: 'yo\uDC00a' }],
    currentKey: 'k2',
  })
  assert.ok(p)
  assertWellFormedDeep(p.input, 'session-topic input')
  const resolved = p.resolve({
    topic_route: { type: 'choice', choice: 'continue_p0', confidence: 0.98, probabilities: [{ value: 'continue_p0', probability: 0.98 }] },
    topic_need_0: { type: 'predicate', probability: 0.95 },
  })
  assert.ok(resolved)
  assert.equal(resolved.packet.isWellFormed(), true)

  // egdesk-turn-memory-wiring
  assert.deepEqual(turnMemoryFlagsFromEnv(Object.create({ EGDESK_TURN_MEMORY_ONE_PACKET: 'on' })), {})
  const z = turnMemoryFlagsFromEnv({ EGDESK_TURN_MEMORY_ENGINE_CONTEXT: 'split', EGDESK_TURN_MEMORY_ENGINE_CHARS: '000', EGDESK_TURN_MEMORY_ENGINE_BYTES: '0000' })
  assert.equal(z.engineChars, undefined)
  assert.equal(z.engineBytes, undefined)
  const cfg = createTurnMemoryConfig({
    settings: { get turnMemory() { throw new Error('boom') } },
    getAdapter: () => ({ scopeFor: () => null, snapshot: args => args }),
    deadlineMs: NaN,
    engineContext: 'split',
    engineChars: -5,
    engineBytes: 0,
  })
  assert.equal(cfg.mode(), 'off')
  assert.equal(cfg.deadlineMs, 15000)
  assert.equal(cfg.engineChars, undefined)
  assert.equal(cfg.engineBytes, undefined)
  assert.doesNotThrow(() => createTurnMemoryConfig(null))
  const snap = await cfg.wiki({
    body: { message: 'x' },
    context: {},
    sources: {
      speech: { records: () => [], allowed: () => { throw new Error('boom') } },
      topic: { turns: () => [], current: () => { throw new Error('boom') } },
    },
  })
  assert.equal(snap.speechGuard(), false)
  assert.equal(snap.topicGuard(), false)

  // egdesk-memory-journey
  assert.equal(scoreJourney(null).pass, false)
  assert.equal(classifyReport(null, 'db/pg-plan'), null)
  assert.equal(classifyReport({ write: { op: 'new_page' }, packetPages: null, heldPages: null }, 'db/pg-plan'), 'retrieval_miss')
  assert.equal((await runJourneyLive(null)).stoppedBecause, 'dry_run')
  assert.equal((await runJourneyLive({ key: 'egd-synthetic-key-000\u0000injected', send: true, fetchImpl: async () => { throw new Error('no fetch') } })).stoppedBecause, 'no_key')

  // Verified clean 0B modules: egdesk-no-folder, egdesk-talk-note, egdesk-briefing-fact-wording, egdesk-briefing-publish.support
  assert.equal(Object.isFrozen(NO_FOLDER_HINT), true)
  assert.deepEqual(noFolderBody('FILE_NO_FOLDER'), { status: 'no_folder', code: 'FILE_NO_FOLDER', message: NO_FOLDER_MESSAGE, hint: NO_FOLDER_HINT })
  assert.equal(talkRequestsNote({ env: {} }), null)
  assert.equal(buildFactWordingPlan().totals.questions, 4)
  assert.equal(typeof PublishSupport.harness, 'function')
})
