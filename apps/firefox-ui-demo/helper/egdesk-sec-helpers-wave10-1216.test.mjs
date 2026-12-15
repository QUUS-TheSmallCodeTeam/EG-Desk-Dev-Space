// 임시 이름(승인 대기): Round 2026-12-16 Wave 10 security & correctness regression tests
// Covers all 15 defective helper modules fixed in lane sec-helpers-wave10-1216
// (3 clean modules skipped honestly: egdesk-claude-bounded, egdesk-claude-harness, egdesk-browser-choice-reply).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { loadComputerControlOffOverrides, verifyComputerControlOff } from './codex-computer-control.mjs'
import { AppServerRpc } from './codex-app-server-rpc.mjs'
import { CLAUDE_IMAGE_TOKEN_BOUND, CLAUDE_MCP_OUTPUT_LIMIT_TOKENS, claudeToolResultBound, createClaudeProcessBudget } from './egdesk-claude-limits.mjs'
import { createOwnToolsWiring, gitPorcelain, prepareEngineFolder, processGroupKill } from './egdesk-own-tools-wiring.mjs'
import { firstRunChecks, firstRunPaths } from './egdesk-own-tools-first-run.mjs'
import { clampScreenSnapshot, createScreenSnapshotHttp, createScreenSnapshotStore, SCREEN_SNAPSHOT_LIMITS } from './egdesk-screen-snapshot.mjs'
import { changeRetargetable, summarizeChange } from './egdesk-browser-change.mjs'
import { askShowCard, createShowByTalk, showInput } from './egdesk-show-by-talk.mjs'
import { BEAT_PREDICATE_YES, beatRequest, createBeatJudge } from './egdesk-heartbeat-judge.mjs'
import { createSeedGuard, loadSeedGuard, seedFingerprints } from './egdesk-scenario-seed-guard.mjs'
import { createOwnerExclusions } from './egdesk-scenario-exclusion.mjs'
import { buildRegistry, openItemsContext, resolveOpenItem } from './egdesk-open-items.mjs'
import { dreamSpans, literalSpan, resolveEvidence } from './egdesk-membrain-dream-evidence.mjs'
import { normalizeCanvasCheckDto, prepareCanvasDesignCheck, readCanvasDesignCheck } from './egdesk-canvas-design-check.mjs'
import { recordPlaceTopicsGraph, syncPlaceGraph } from './egdesk-place-topics-graph.mjs'
import { askKind, distinctiveTokens, excluded, sameWindowCase, turnPages } from './egdesk-briefing-same-window.mjs'

const tmpDir = (t, prefix) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

// ---- 1. codex-computer-control.mjs ----
test('codex-computer-control: verifyComputerControlOff rejects non-disabled statuses, toolsError, resources, and empty threadId; dual plugin+direct disabled', async () => {
  const featuresOff = {
    data: [
      { name: 'computer_use', enabled: false },
      { name: 'browser_use_external', enabled: false },
    ],
    nextCursor: null,
  }
  const makeReq = servers => async method => {
    if (method === 'mcpServerStatus/list') return { data: servers, nextCursor: null }
    if (method === 'experimentalFeature/list') return featuresOff
    throw new Error(`unexpected ${method}`)
  }
  const baseServer = { name: 'node_repl', tools: {}, resources: [], resourceTemplates: [], toolsError: null }
  const plan = { computerUse: new Set(['node_repl']), directNames: new Set(['node_repl']) }

  // Non-disabled runtimeStatus bypasses (lazy notStarted, omitted/null, authRequired, failed, cancelled)
  for (const status of ['notStarted', null, undefined, 'authenticationRequired', 'failed', 'cancelled']) {
    await assert.rejects(
      verifyComputerControlOff(makeReq([{ ...baseServer, runtimeStatus: status }]), 'thread-1', plan),
      err => err.code === 'COMPUTER_CONTROL_UNVERIFIED',
      `status ${String(status)} must be refused`,
    )
  }
  // toolsError / resources / resourceTemplates even when runtimeStatus === 'disabled'
  for (const extra of [
    { toolsError: 'discovery failed' },
    { resources: [{ uri: 'screen://main' }] },
    { resourceTemplates: [{ uriTemplate: 'screen://{id}' }] },
  ]) {
    await assert.rejects(
      verifyComputerControlOff(makeReq([{ ...baseServer, runtimeStatus: 'disabled', ...extra }]), 'thread-1', plan),
      err => err.code === 'COMPUTER_CONTROL_UNVERIFIED',
      JSON.stringify(extra),
    )
  }
  // Empty/non-string threadId fails closed before making ANY RPC call
  let calls = 0
  for (const badId of ['', null, undefined, 123]) {
    await assert.rejects(
      verifyComputerControlOff(async () => { calls++; return { data: [] } }, badId, plan),
      err => err.code === 'COMPUTER_CONTROL_UNVERIFIED',
    )
  }
  assert.equal(calls, 0, 'invalid threadId must not issue an un-scoped mcpServerStatus/list RPC')

  // Control: truly disabled server passes
  assert.deepEqual(
    await verifyComputerControlOff(makeReq([{ ...baseServer, runtimeStatus: 'disabled' }]), 'thread-1', plan),
    { nativeFeatures: 'verified' },
  )

  // Dual plugin + direct server classified as desktop only via tools disables BOTH plugin and direct entry
  const dualReq = async method => {
    if (method === 'mcpServerStatus/list') {
      return {
        data: [{ name: 'dual_helper', pluginId: 'dual@vendor', tools: { left_click: {} }, resources: [], resourceTemplates: [], toolsError: null }],
        nextCursor: null,
      }
    }
    if (method === 'config/read') {
      return { layers: [{ name: { type: 'user' }, config: { mcp_servers: { dual_helper: { command: '/usr/bin/helper' } } } }] }
    }
    throw new Error(`unexpected ${method}`)
  }
  const { overrides } = await loadComputerControlOffOverrides(dualReq)
  assert.deepEqual(overrides.config.plugins['dual@vendor'], { enabled: false })
  assert.deepEqual(overrides.config.mcp_servers.dual_helper, { enabled: false })
})

// ---- 2. codex-app-server-rpc.mjs ----
test('codex-app-server-rpc: invalid timeoutMs clamped, falsy error rejects, id:null notification routes properly, respond emits valid JSON-RPC', async () => {
  // Invalid timeoutMs (NaN, 0, -5, Infinity, > 2^31-1) never triggers 1ms timeout
  for (const badTimeout of [NaN, 0, -5, Infinity, 3_000_000_000]) {
    const rpc = new AppServerRpc({ send: () => {}, timeoutMs: badTimeout })
    assert.ok(Number.isFinite(rpc.timeoutMs) && rpc.timeoutMs > 0 && rpc.timeoutMs <= 2_147_483_647, String(badTimeout))
    rpc.ready = true
    const p = rpc.request('ping', {})
    let settled = false
    p.then(() => { settled = true }, () => { settled = true })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(settled, false, `badTimeout=${String(badTimeout)} must not fire 1ms timeout`)
    rpc.close()
    await assert.rejects(p, /disconnected/)
  }

  // Falsy error without result rejects instead of resolving undefined
  for (const falsyErr of ['', 0, false, null]) {
    let sentId = null
    const rpc = new AppServerRpc({ send: raw => { sentId = JSON.parse(raw).id } })
    rpc.ready = true
    const p = rpc.request('test/fail', {})
    rpc.receive(JSON.stringify({ id: sentId, error: falsyErr }))
    await assert.rejects(p, err => err instanceof Error && err.message === 'Codex request failed', `error=${JSON.stringify(falsyErr)}`)
    rpc.close()
  }
  // Control: result + error:null resolves result
  {
    let sentId = null
    const rpc = new AppServerRpc({ send: raw => { sentId = JSON.parse(raw).id } })
    rpc.ready = true
    const p = rpc.request('test/ok', {})
    rpc.receive(JSON.stringify({ id: sentId, result: { ok: true }, error: null }))
    assert.deepEqual(await p, { ok: true })
    rpc.close()
  }

  // Notification with "id": null goes to onNotification, not onRequest; JSON array ignored
  const notes = [], reqs = [], sent = []
  const rpc = new AppServerRpc({
    send: raw => sent.push(JSON.parse(raw)),
    onNotification: m => notes.push(m),
    onRequest: m => reqs.push(m),
  })
  rpc.ready = true
  rpc.receive(JSON.stringify({ method: 'turn/completed', id: null, params: {} }))
  rpc.receive('[]')
  assert.equal(notes.length, 1)
  assert.equal(reqs.length, 0)

  // respond() emits valid result:null for undefined result and error for falsy non-null error
  rpc.respond(7, undefined)
  rpc.respond(8, undefined, '')
  rpc.respond(9, undefined, 0)
  assert.deepEqual(sent, [
    { id: 7, result: null },
    { id: 8, error: '' },
    { id: 9, error: 0 },
  ])
  rpc.close()
})

// ---- 5. egdesk-claude-limits.mjs ----
test('egdesk-claude-limits: non-array content, image extra payload, unserializable/circular payloads fail closed', () => {
  // Non-array content is measured instead of overwritten with []
  assert.ok(claudeToolResultBound({ content: 'X'.repeat(20000) }) >= 20000)
  // Image block with huge extra field exceeds limit, while normal image stays bounded
  const normalImg = { content: [{ type: 'image', data: 'a'.repeat(50000), mimeType: 'image/png' }] }
  assert.ok(claudeToolResultBound(normalImg) < CLAUDE_IMAGE_TOKEN_BOUND + 200)
  const stuffedImg = { content: [{ type: 'image', data: 'a'.repeat(50000), mimeType: 'image/png', extra: 'Y'.repeat(15000) }] }
  assert.ok(claudeToolResultBound(stuffedImg) > CLAUDE_MCP_OUTPUT_LIMIT_TOKENS)
  // Non-JSON-stringifiable array item does not throw; circular / BigInt returns Infinity
  assert.equal(typeof claudeToolResultBound({ content: [() => {}] }), 'number')
  const circular = { content: [] }
  circular.self = circular
  assert.equal(claudeToolResultBound(circular), Infinity)
  assert.equal(claudeToolResultBound({ content: [{ type: 'text', text: 1n }] }), Infinity)
  // Null options rejected cleanly
  assert.throws(() => createClaudeProcessBudget(null), TypeError)
})

// ---- 6. egdesk-own-tools-wiring.mjs ----
test('egdesk-own-tools-wiring: pid===1 never sends kill(-1), prepareEngineFolder rejects symlinks, gitPorcelain rejects invalid cwd', async t => {
  // pid === 1 must NEVER broadcast kill(-1, sig)
  const groupCalls = []
  const child1 = { pid: 1, killed: [], kill(sig) { this.killed.push(sig) } }
  processGroupKill((pid, sig) => groupCalls.push([pid, sig]))(child1, 'SIGTERM')
  assert.deepEqual(groupCalls, [], 'pid===1 must never call kill(-1, sig)')
  assert.deepEqual(child1.killed, ['SIGTERM'])

  // Symlink at empty folder or parent engine-folders is refused
  const base = tmpDir(t, 'egd-w10-wiring-')
  const outside = path.join(base, 'outside-empty')
  fs.mkdirSync(outside)
  const data1 = path.join(base, 'data1')
  fs.mkdirSync(path.join(data1, 'engine-folders'), { recursive: true })
  fs.symlinkSync(outside, path.join(data1, 'engine-folders', 'empty'))
  assert.equal(prepareEngineFolder(data1), null)

  const data2 = path.join(base, 'data2')
  fs.mkdirSync(data2)
  fs.symlinkSync(outside, path.join(data2, 'engine-folders'))
  assert.equal(prepareEngineFolder(data2), null)

  assert.equal(prepareEngineFolder(`${base}\0bad`), null)

  // Pre-existing broad-mode empty dir is tightened to 0o700
  const data3 = path.join(base, 'data3')
  const looseDir = path.join(data3, 'engine-folders', 'empty')
  fs.mkdirSync(looseDir, { recursive: true })
  fs.chmodSync(looseDir, 0o755)
  assert.equal(prepareEngineFolder(data3), looseDir)
  assert.equal(fs.statSync(looseDir).mode & 0o777, 0o700)

  // gitPorcelain rejects missing/relative/NUL cwd without invoking execFile
  let invoked = 0
  const git = gitPorcelain(() => { invoked++ })
  for (const badCwd of [undefined, null, '', 'relative/path', '/tmp/a\0b']) {
    assert.equal(await git(badCwd), null)
  }
  assert.equal(invoked, 0)

  // createOwnToolsWiring sanity (null decisionEgressFor fails closed inside ask)
  const wiring = createOwnToolsWiring({
    env: { EGDESK_OWN_TOOLS: 'on', PATH: '/usr/bin' },
    dataDir: data3,
    spawn: () => { throw new Error('no spawn') },
    getChat: () => ({ decisionContext: { client: { decide: async () => ({}) }, configured: () => true, mode: () => 'on' } }),
  })
  assert.ok(wiring)
})

// ---- 7. egdesk-own-tools-first-run.mjs ----
test('egdesk-own-tools-first-run: codex_bin blocks .. traversal, symlink escape, and directories; codex_home normalizes trailing slash', t => {
  const home = tmpDir(t, 'egd-w10-firstrun-')
  const dataDir = path.join(home, 'egdesk-data')
  const p = firstRunPaths(dataDir)
  fs.mkdirSync(path.join(p.install, '0.172.0'), { recursive: true })
  fs.mkdirSync(p.home, { recursive: true })
  const outsideBin = path.join(home, 'fake-outside-bin')
  fs.writeFileSync(outsideBin, '#!/bin/sh\n', { mode: 0o755 })
  const escapeLink = path.join(p.install, '0.172.0', 'codex-link')
  fs.symlinkSync(outsideBin, escapeLink)

  const checkById = env => Object.fromEntries(firstRunChecks({ env: { EGDESK_DATA_DIR: dataDir, ...env }, home, nodeVersion: '24.0.0' }).checks.map(c => [c.id, c]))

  // 1. .. traversal out of p.install must fail
  const traversalBin = `${p.install}${path.sep}..${path.sep}..${path.sep}fake-outside-bin`
  const trav = checkById({ EGDESK_CODEX_BIN: traversalBin })
  assert.equal(trav.codex_bin.ok, false)
  assert.match(trav.codex_bin.detail, /not under/)

  // 2. Symlink escaping p.install must fail
  assert.equal(checkById({ EGDESK_CODEX_BIN: escapeLink }).codex_bin.ok, false)

  // 3. Directory inside p.install (which has X_OK) must fail
  assert.equal(checkById({ EGDESK_CODEX_BIN: path.join(p.install, '0.172.0') }).codex_bin.ok, false)

  // 4. Trailing slash on ~/.codex still triggers warning; trailing slash on p.home still matches
  const userSlash = checkById({ CODEX_HOME: `${path.join(home, '.codex')}${path.sep}` })
  assert.equal(userSlash.codex_home.ok, false)
  assert.match(userSlash.codex_home.detail, /the person's own home/)
  assert.equal(checkById({ CODEX_HOME: `${p.home}${path.sep}` }).codex_home.ok, true)

  // 5. Directory named auth.json does not count as signed_in
  fs.mkdirSync(path.join(p.home, 'auth.json'))
  assert.equal(checkById({}).signed_in.ok, false)
})

// ---- 8. egdesk-screen-snapshot.mjs ----
test('egdesk-screen-snapshot: next() respects enabled, sync timer no TDZ, bounded waiters; panels truncation & array rect', async () => {
  // panels overflow sets truncated: true; array rect -> null; C1 stripped
  const clamped = clampScreenSnapshot({
    panels: Array.from({ length: SCREEN_SNAPSHOT_LIMITS.panels + 5 }, (_, i) => `p${i}`),
    windows: [{ id: 'w1', title: 'hi\u0085there', rect: [1, 2, 3, 4] }],
  })
  assert.equal(clamped.panels.length, SCREEN_SNAPSHOT_LIMITS.panels)
  assert.equal(clamped.truncated, true)
  assert.equal(clamped.windows[0].rect, null)
  assert.equal(clamped.windows[0].title, 'hi there')

  // next() returns null when disabled even if latest was previously stored
  let on = true
  const store = createScreenSnapshotStore({ enabled: () => on, now: () => 42 })
  store.put({ activeBoard: 'B1' })
  on = false
  assert.equal(await store.next(5), null)

  // next() with synchronous setTimer does not throw TDZ ReferenceError
  on = true
  const syncSnap = await store.next(5, fn => { fn(); return 1 }, () => {})
  assert.equal(syncSnap.activeBoard, 'B1')

  // Invalid error.httpStatus normalized to 400
  const res = { status: null, body: null }
  const handle = createScreenSnapshotHttp({
    store,
    send: (_r, s, b) => { res.status = s; res.body = b },
    readBody: async () => { throw Object.assign(new Error('bad'), { httpStatus: 200 }) },
    broadcast: () => {},
  })
  await handle({ method: 'POST' }, res, new URL('/v1/screen/snapshot', 'http://x'))
  assert.equal(res.status, 400)
})

// ---- 9. egdesk-browser-change.mjs ----
test('egdesk-browser-change: tag change, absent targetBefore, bounds loss, mutated dialog role, and changeRetargetable guards', () => {
  const el = (ref, role, label, extra = {}) => ({ ref, role, label, tag: 'button', bounds: { x: 0, y: 0, width: 100, height: 20 }, ...extra })
  const before = { interactiveElements: [el('b_1', 'button', 'Save', { tag: 'button' }), el('m_1', 'region', 'Box')] }

  // tag mutation is detected
  const tagSwap = summarizeChange(before, { interactiveElements: [el('b_1', 'button', 'Save', { tag: 'a' }), el('m_1', 'region', 'Box')] }, 'b_1')
  assert.equal(tagSwap.target, 'changed')
  assert.ok(tagSwap.targetFields.includes('tag'))

  // target missing in before but present in after is 'changed', not 'same'
  const appeared = summarizeChange({ interactiveElements: [] }, before, 'b_1')
  assert.equal(appeared.target, 'changed')

  // target loses bounds -> 'moved'
  const lostBounds = summarizeChange(before, { interactiveElements: [el('b_1', 'button', 'Save', { bounds: null }), el('m_1', 'region', 'Box')] }, 'b_1')
  assert.equal(lostBounds.target, 'moved')

  // existing element mutating to uppercase DIALOG role sets dialogAppeared
  const becameDialog = summarizeChange(before, { interactiveElements: [el('b_1', 'button', 'Save'), el('m_1', 'DIALOG', 'Confirm')] }, 'b_1')
  assert.equal(becameDialog.dialogAppeared, true)

  // changeRetargetable rejects null from, missing kind, and gated from
  assert.equal(changeRetargetable(null, { item: { kind: 'press' } }), false)
  assert.equal(changeRetargetable({ item: {} }, { item: {} }), false)
  assert.equal(changeRetargetable({ item: { kind: 'press', postUrl: 'https://x.invalid' } }, { item: { kind: 'press' } }), false)
  assert.equal(changeRetargetable({ item: { kind: 'press', askSite: true } }, { item: { kind: 'press' } }), false)
})

// ---- 11. egdesk-show-by-talk.mjs ----
test('egdesk-show-by-talk: concurrent in-flight dedupe, throwing thresholds, key isolation, NFD Hangul, card_01 rejected', async () => {
  const cards = [
    { id: 'c-1', kind: 'chat', focused: false, self: true },
    { id: 'c-2', kind: 'memo', focused: false, self: false },
  ]
  let calls = 0, release
  const client = {
    async decide(req) {
      calls++
      await new Promise(r => { release = r })
      return { answers: { show_card_pick: { type: 'choice', choice: 'card_2', confidence: 0.96, probabilities: [{ value: 'card_2', probability: 0.96 }, { value: 'none', probability: 0.02 }] } } }
    },
  }
  const talk = createShowByTalk({ enabled: () => true, client })
  const body = { message: '메모 보여줘'.normalize('NFD'), clientThreadId: 'room/a', cards, turn: { runId: 'b' } }
  const p1 = talk.intent(body)
  const p2 = talk.intent(body)
  await new Promise(r => setImmediate(r))
  release()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(calls, 1)
  assert.deepEqual(r1, { status: 'show', cardId: 'c-2', apply: true })
  assert.deepEqual(r2, { status: 'show', cardId: 'c-2', apply: false })

  // Distinct key ('room', 'a/b') does NOT collide with ('room/a', 'b')
  const quick = { decide: async () => ({ answers: { show_card_pick: { type: 'choice', choice: 'card_2', confidence: 0.96, probabilities: [{ value: 'card_2', probability: 0.96 }] } } }) }
  const iso = createShowByTalk({ enabled: () => true, client: quick })
  assert.equal((await iso.intent({ message: '보여줘', clientThreadId: 'room/a', cards, turn: { runId: 'b' } })).apply, true)
  assert.equal((await iso.intent({ message: '보여줘', clientThreadId: 'room', cards, turn: { runId: 'a/b' } })).apply, true)

  // Whitespace-only runId rejected; throwing thresholds() does not poison cache
  assert.equal((await iso.intent({ message: '보여줘', clientThreadId: 'room', cards, turn: { runId: '   ' } })).reason, 'invalid_input')
  const badThresh = createShowByTalk({ enabled: () => true, client: quick, thresholds: () => { throw new Error('boom') } })
  assert.equal((await badThresh.intent({ message: '보여줘', clientThreadId: 'r', cards, turn: { runId: '1' } })).status, 'show')

  // NFD Hangul normalized in showInput & length check; card_01 rejected
  const nfd = '메모 카드 보여줘'.normalize('NFD')
  assert.ok(showInput({ message: nfd, cards }).endsWith('메모 카드 보여줘'))
  const leadZero = await askShowCard({
    message: '보여줘',
    cards,
    client: { decide: async () => ({ answers: { show_card_pick: { type: 'choice', choice: 'card_01', confidence: 0.99, probabilities: [{ value: 'card_01', probability: 0.99 }] } } }) },
  })
  assert.equal(leadZero.status, 'none')
})

// ---- 12. egdesk-heartbeat-judge.mjs ----
test('egdesk-heartbeat-judge: blocks unlabelled context/quote egress, prototype provider bypass, and non-finite predicate probability', async () => {
  const sent = []
  const client = {
    async decide(req) {
      sent.push(req)
      return {
        answers: {
          ok__inf: { type: 'predicate', probability: Infinity },
          ok__nan: { type: 'predicate', probability: NaN },
          ok__good: { type: 'predicate', probability: 0.92 },
        },
      }
    },
  }
  const beat = { facts: { sinceUserMs: 10000, sincePostedMs: null, sinceEngineMs: 5000, phase: 'working', stepsDone: 1, stepsRunning: 1 } }

  // 1. Context with text and missing/empty kinds must NOT bypass allows: () => false
  const denyAll = createBeatJudge({ client, allows: () => false })
  const res1 = await denyAll({
    beat,
    contexts: {
      leak1: { text: 'SECRET_CONTEXT_1' },
      leak2: { text: 'SECRET_CONTEXT_2', kinds: [] },
      toString: { text: 'PROTO_SECRET', kinds: ['run_text'] },
    },
    questions: [
      { provider: 'leak1', wire: 'leak1__q', type: 'predicate', instructions: 'x', kinds: [], facts: {}, none: 'no' },
      { provider: 'leak2', wire: 'leak2__q', type: 'predicate', instructions: 'x', kinds: [], facts: {}, none: 'no' },
      { provider: 'toString', wire: 'toString__q', type: 'predicate', instructions: 'x', kinds: [], facts: {}, none: 'no' },
      { provider: 'qonly', wire: 'qonly__q', type: 'predicate', instructions: 'x', kinds: [], facts: {}, quote: { label: 'L', text: 'SECRET_QUOTE' }, none: 'no' },
    ],
  })
  assert.equal(sent.length, 0, 'unlabelled context/quote and prototype provider must never reach client.decide')
  assert.equal(res1.leak1__q.skipped, true)
  assert.equal(res1.leak2__q.skipped, true)
  assert.equal(res1.toString__q.skipped, true)
  assert.equal(res1.qonly__q.skipped, true)

  // 2. Infinity/NaN probabilities ignored; invalid predicateYes falls back to BEAT_PREDICATE_YES
  const allowAll = createBeatJudge({ client, allows: () => true, predicateYes: NaN })
  const res2 = await allowAll({
    beat,
    questions: [
      { provider: 'ok', wire: 'ok__inf', type: 'predicate', instructions: 'a', kinds: [], facts: {}, none: 'no' },
      { provider: 'ok', wire: 'ok__nan', type: 'predicate', instructions: 'b', kinds: [], facts: {}, none: 'no' },
      { provider: 'ok', wire: 'ok__good', type: 'predicate', instructions: 'c', kinds: [], none: 'no' },
    ],
  })
  assert.equal(res2.ok__inf, undefined)
  assert.equal(res2.ok__nan, undefined)
  assert.equal(res2.ok__good.accepted, true)
  assert.equal(res2.ok__good.threshold, BEAT_PREDICATE_YES)
  assert.ok(beatRequest({ beat, questions: [{ provider: 'p', wire: 'p__x', type: 'predicate', instructions: 'q' }] }).questions.length === 1)
})

// ---- 13. egdesk-scenario-seed-guard.mjs ----
test('egdesk-scenario-seed-guard: blocks JSON-escaped exclusions/secrets, JSON key local seeds, multi-variant local-only, and invalid short lengths', t => {
  const localText = '합성 로컬 전용 대화 문장입니다 외부로 절대 전송 금지'
  const approvedText = '합성 승인 대화 문장입니다 마스킹 확인이 필요합니다'
  const localPrints = seedFingerprints({ title: '', pages: [], facts: [], turns: [{ text: localText }] })
  const approvedPrints = seedFingerprints({ title: '', pages: [], facts: [], turns: [{ text: approvedText }] })
  const ex = createOwnerExclusions({ excludeTerms: ['zz-secret-term', '비공개프로젝트'] })

  const guard = createSeedGuard([
    { id: 'dup', variant: 'v1', privacy: 'owner-approved', prints: approvedPrints },
    { id: 'dup', variant: 'v2', privacy: 'local-only', prints: localPrints },
    { id: 'corrupt', variant: 'v1', privacy: 'local-only', prints: { long: [], short: { '0': ['abc'], '-2': ['def'] } } },
  ], { exclusions: ex })

  // 1. JSON-escaped ASCII and Korean exclusion terms are refused
  const escapedAscii = '{"text":"\\u007az-secret-term"}'
  const escapedKorean = '{"text":"\\ube44\\uacf5\\uac1c\\ud504\\ub85c\\uc81d\\ud2b8"}'
  assert.match(guard.check(escapedAscii), /owner excluded/)
  assert.match(guard.check(escapedKorean), /owner excluded/)

  // 2. JSON-escaped secret on approved seed is refused
  const escapedSecret = `{"text":"${approvedText} lee\\u0040example.com"}`
  assert.match(guard.check(escapedSecret), /still holds \[email\]/)

  // 3. Local-only material hidden in a JSON object key is refused
  const inKey = JSON.stringify({ [localText]: 'ok' })
  assert.match(guard.check(inKey), /local-only scenario seed dup/)

  // 4. Multi-variant id where v1 is owner-approved and v2 is local-only refuses declaring id as owner-approved
  assert.match(guard.check('{"x":1}', [{ id: 'dup', privacy: 'owner-approved' }]), /the manifest says local-only/)

  // 5. Non-array declared fails closed
  assert.match(guard.check('{"x":1}', 'not-an-array'), /malformed/)

  // 6. Malformed manifest rejected in loadSeedGuard
  const dir = tmpDir(t, 'egd-w10-seed-')
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ seeds: 'not-an-array' }))
  assert.throws(() => loadSeedGuard({ env: {}, home: dir, dirs: [dir] }), /unreadable/)
})

// ---- 14. egdesk-open-items.mjs ----
test('egdesk-open-items: missing client / pre-abort returns calls:0, partial bars preserve unsure guard, out-of-range p rejected, blank id rejected', async () => {
  const reg = buildRegistry([
    { id: 'p', items: () => [{ id: '   ', kind: 'run', summary: 'blank id' }, { id: 'a', kind: 'approval', summary: 'cmd' }, { id: 'q', kind: 'question', summary: 'ask' }] },
  ], {})
  assert.equal(reg.length, 2)

  // Missing client and pre-aborted signal return calls: 0
  assert.deepEqual(await resolveOpenItem({ message: '응', items: reg, client: null }), { status: 'none', reason: 'unreachable', calls: 0 })
  const ac = new AbortController()
  ac.abort()
  let called = 0
  const spy = { async decide() { called++; return { answers: {} } } }
  assert.deepEqual(await resolveOpenItem({ message: '응', items: reg, client: spy, signal: ac.signal }), { status: 'none', reason: 'aborted', calls: 0 })
  assert.equal(called, 0)

  // Partial bars ({ ref: 0.85 } without unsure) still blocks ambiguous second item
  const ambigClient = {
    async decide() {
      return { answers: { oi_ref_1: { type: 'predicate', probability: 0.95 }, oi_ref_2: { type: 'predicate', probability: 0.70 } } }
    },
  }
  const ambig = await resolveOpenItem({ message: '응', items: reg, client: ambigClient, bars: { ref: 0.85 } })
  assert.deepEqual([ambig.status, ambig.reason], ['none', 'several_items'])

  // Out-of-range probability > 1 rejected as unanswered
  const oobClient = {
    async decide() {
      return { answers: { oi_ref_1: { type: 'predicate', probability: 1.5 }, oi_ref_2: { type: 'predicate', probability: 0.01 } } }
    },
  }
  assert.equal((await resolveOpenItem({ message: '응', items: reg, client: oobClient })).reason, 'unanswered')

  // openItemsContext does not crash on null verdict.item or null states
  assert.match(openItemsContext(reg, { status: 'settled' }, null), /settles none of them/)
  assert.match(openItemsContext(reg, { status: 'settled', item: reg[0] }, null), /state=settled/)
})

// ---- 15. egdesk-membrain-dream-evidence.mjs ----
test('egdesk-membrain-dream-evidence: rejects decimal/grouping separator splits, UTF-16 surrogate splits, and missing turn.text', () => {
  // Separator boundary splits are rejected
  assert.equal(literalSpan('price is 15.80', '.80'), null)
  assert.equal(literalSpan('price is 15.80', '15.'), null)
  assert.equal(literalSpan('value is 1,200', ',200'), null)
  assert.equal(literalSpan('value is 1,200', '1,'), null)
  // Control: sentence-ending period after a number still matches
  assert.equal(literalSpan('He got 5. Next', 'He got 5.')?.quote, 'He got 5.')

  // UTF-16 surrogate pair split throws bad_span
  const text = 'First 𐐀.'
  assert.throws(() => resolveEvidence({ id: 't', text }, { start: 6, end: 7 }), /bad_span/)
  assert.throws(() => resolveEvidence({ id: 't', text }, { start: 7, end: 8 }), /bad_span/)
  assert.equal(resolveEvidence({ id: 't', text }, { start: 6, end: 8 }).quote, '𐐀')

  // Non-string turn.text throws Error('unquoted'); non-string dreamSpans returns []
  assert.throws(() => resolveEvidence({ id: 't' }, { start: 0, end: 1 }), /unquoted/)
  assert.deepEqual(dreamSpans(null), [])
})

// ---- 16. egdesk-canvas-design-check.mjs ----
test('egdesk-canvas-design-check: rejects non-finite/OOB probabilities, malformed where, non-string binding, and blank/NFD labels', () => {
  const dto = {
    purpose: '흐름 점검',
    cards: [{ alias: 'A', kind: '메모', label: '카드 A' }, { alias: 'B', kind: '메모' }],
    groups: [],
    items: [{ name: 'overlap', aliases: ['A', 'B'], measure: { count: 2 } }],
  }
  assert.ok(normalizeCanvasCheckDto(dto))
  assert.equal(normalizeCanvasCheckDto({ ...dto, cards: [{ alias: 'A', kind: '메모', label: '   ' }, dto.cards[1]] }), null)
  assert.equal(normalizeCanvasCheckDto({ ...dto, cards: [{ alias: 'A', kind: '메모', label: '카드'.normalize('NFD') }, dto.cards[1]] }), null)
  assert.equal(prepareCanvasDesignCheck({ mode: 'on', binding: 123, dto }).status, 'manual')

  const prepared = prepareCanvasDesignCheck({ mode: 'on', binding: 'b1', dto })
  assert.equal(prepared.status, 'prepared')
  assert.equal(
    readCanvasDesignCheck(prepared, { understandable: { type: 'predicate', probability: -Infinity }, issue_overlap: { type: 'predicate', probability: Infinity } }, 'b1').status,
    'manual',
  )
  assert.equal(
    readCanvasDesignCheck(prepared, { understandable: { type: 'predicate', probability: NaN }, issue_overlap: { type: 'predicate', probability: 0.9 } }, 'b1').status,
    'manual',
  )
  // Malformed where.probabilities does not crash
  const noCrash = readCanvasDesignCheck(
    prepared,
    {
      understandable: { type: 'predicate', probability: 0.1 },
      issue_overlap: { type: 'predicate', probability: 0.9 },
      where: { type: 'choice', choice: 'A', confidence: 0.9, probabilities: null },
    },
    'b1',
  )
  assert.equal(noCrash.status, 'findings')
  assert.equal(noCrash.where, null)
})

// ---- 17. egdesk-place-topics-graph.mjs ----
test('egdesk-place-topics-graph: refuses trashed/purged boards & blank titles, survives null picks, never throws on null args', () => {
  const writes = []
  const ontology = {
    applyPlaceObservations: payload => { writes.push(payload); return { ok: true } },
    syncPlaces: () => ({ changed: 0 }),
  }
  const makeDesk = (board, life = 'active') => ({
    board: () => board,
    boardAgentAskLifecycle: () => ({ lifecycle: life }),
    listBoards: () => ({ boards: [] }),
  })
  const validPick = { id: 'ontology:server', title: '서버' }

  // Trashed/purged boards and blank title/boardId are refused
  assert.equal(recordPlaceTopicsGraph({ ontology, desk: makeDesk({ title: '전산', lifecycle: 'trash' }), boardId: 'it', picks: [validPick], turnId: 't1', at: 1 }), null)
  assert.equal(recordPlaceTopicsGraph({ ontology, desk: makeDesk({ title: '전산' }, 'purge'), boardId: 'it', picks: [validPick], turnId: 't1', at: 1 }), null)
  assert.equal(recordPlaceTopicsGraph({ ontology, desk: makeDesk({ title: '   ' }), boardId: 'it', picks: [validPick], turnId: 't1', at: 1 }), null)
  assert.equal(recordPlaceTopicsGraph({ ontology, desk: makeDesk({ title: '전산' }), boardId: '   ', picks: [validPick], turnId: 't1', at: 1 }), null)
  assert.equal(writes.length, 0)

  // Null element inside picks does not drop valid sibling picks
  const res = recordPlaceTopicsGraph({ ontology, desk: makeDesk({ title: '전산' }), boardId: 'it', picks: [null, validPick], turnId: 't2', at: 2, selfSkip: false })
  assert.deepEqual(res, { ok: true })
  assert.equal(writes[0].topics.length, 1)

  // Never throws even on null argument
  assert.equal(recordPlaceTopicsGraph(null), null)
  assert.equal(syncPlaceGraph(null), null)
})

// ---- 18. egdesk-briefing-same-window.mjs ----
test('egdesk-briefing-same-window: NFD exclusion/askKind/tokens, materials:0 slice(-0) fix, stamp(null), quote-safe /Users/ mask', () => {
  // NFD Korean excluded privacy term must be caught
  assert.equal(excluded('태화 고객 메일'.normalize('NFD')), true)
  assert.equal(askKind('두 방안 비교해줘'.normalize('NFD')), 'compare')
  assert.ok(distinctiveTokens('주입 한도는 10,000 char'.normalize('NFD')).includes('10000char'))

  const long = '비교 결과 정리 본문입니다. '.repeat(25)
  const turns = [
    { role: 'user', text: '질문 1', line: 1, at: null },
    { role: 'assistant', text: '<heartbeat>auto</heartbeat>', line: 2, at: '2026-06-23T12:00:00Z' },
    { role: 'assistant', text: '응답 2', line: 3, at: '2026-06-23T12:01:00Z' },
    { role: 'user', text: '정리해줘', line: 4, at: '2026-06-23T12:02:00Z' },
    { role: 'assistant', text: long, line: 5, at: '2026-06-23T12:03:00Z' },
  ]
  // materials: 0 must NOT return all turns via slice(-0)
  assert.equal(sameWindowCase(turns, 4, { materials: 0 }).dropped, 'no-material')
  // <heartbeat> automation record excluded from before pages
  const ok = sameWindowCase(turns, 4)
  assert.equal(ok.dropped, null)
  assert.equal(ok.pages.some(p => p.line === 2), false)
  // stamp(null) keeps time.at === null instead of 1970-01-01
  const pages = turnPages([{ role: 'user', text: '{"home":"/Users/alice/a","tmp":"/tmp/b"}', line: 1, at: null }])
  assert.equal(pages[0].time.at, null)
  assert.ok(pages[0].excerpt.includes('"~/a"') && pages[0].excerpt.includes('"/tmp/b"'))
})
