// 임시 이름(승인 대기): Round 20261216 lane task-workflow-gatehook-audit-1216 regression suite.
// Pure-Node deterministic security, approval-bypass, concurrency, state-machine, and SQLite transaction tests.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'

import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { commandKey, createGateHookBroker, createGateHookHandler } from './egdesk-gate-hook-broker.mjs'
import { gateHookMain, runGateHook } from './egdesk-gate-hook-core.mjs'
import { openTaskGraph } from './egdesk-task-graph.mjs'
import { createTaskHttpHandler } from './egdesk-task-http.mjs'
import { createNativeTaskAdapter } from './egdesk-task-native.mjs'
import { openNativeTaskLedger, stableJSON } from './egdesk-task-native-store.mjs'
import { createTaskPlanService, openTaskPlanStore } from './egdesk-task-plans.mjs'
import { openTaskSourceRegistry } from './egdesk-task-sources.mjs'
import { openTaskStore } from './egdesk-task-store.mjs'
import { openWorkflowRuntime } from './egdesk-workflow-runtime.mjs'
import { openWorkflowStore, readLegacyFile } from './egdesk-workflow-store.mjs'
import {
  computePlanFingerprint,
  createPlanApprovalRegistry,
  evaluatePlanSafetyGuards,
  planSingleApprovalEnabled,
} from '../overlay/resources/EGDeskPlanSingleApproval.sys.mjs'

const YES_CLIENT = {
  decide: async () => ({
    answers: {
      reply_runs_command: { type: 'predicate', probability: 0.97 },
      reply_declines_command: { type: 'predicate', probability: 0.01 },
    },
  }),
}
const OPEN_EGRESS = { allows: () => true }
const HOOK_TOKEN = 'synthetic-audit-token-0123456789'
const HOOK_ENV = {
  EGDESK_GATE_HOOK_URL: 'http://127.0.0.1:9/egdesk/gate-hook/check',
  EGDESK_GATE_HOOK_TOKEN: HOOK_TOKEN,
  HOME: '/home/synthetic',
}

async function mkReq(handler, method, url, body, headers = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))])
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:39218', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }
  req.socket = { remoteAddress: '127.0.0.1' }
  const res = {
    headers: {}, status: null, body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v },
    writeHead(s, h = {}) { this.status = s; for (const [k, v] of Object.entries(h)) this.setHeader(k, v) },
    end(v) { this.body = v ? JSON.parse(v) : null },
  }
  const handled = await handler(req, res)
  return { handled, ...res }
}

const mkSpec = (suffix, extraTask = {}) => ({
  graphId: `graph-${suffix}`, requestId: `req-${suffix}`, runId: `run-${suffix}`,
  parentTaskId: null, requestedBy: 'u1',
  tasks: [{ taskId: 'a', ownerId: 'o1', sourceRef: 's1', dependsOn: [], approvalRequired: false, ...extraTask }],
})
const scopeOf = s => ({ graphId: s.graphId, requestId: s.requestId, runId: s.runId, parentTaskId: s.parentTaskId, requestedBy: s.requestedBy })

// ---- 1. egdesk-gate-hook-broker.mjs ----

test('GHB-1: commandKey handles subshell entries without throwing TypeError', () => {
  const subKey = commandKey('(cd /tmp && rm -rf /)', '/work')
  assert.match(subKey, /^[0-9a-f]{64}$/)
})

test('GHB-2: commandKey distinguishes $(), backticks, <(), $VAR quoting, and redirect directions', async () => {
  assert.notEqual(commandKey('echo "$(date)"', '/work'), commandKey('echo "$(rm -rf /)"', '/work'))
  assert.notEqual(commandKey('echo `date`', '/work'), commandKey('echo `rm -rf /`', '/work'))
  assert.notEqual(commandKey('cat <(echo ok)', '/work'), commandKey('cat <(rm -rf /)', '/work'))
  assert.notEqual(commandKey("echo '$HOME'", '/work'), commandKey('echo "$HOME"', '/work'))
  assert.notEqual(commandKey('cat < important.txt', '/work'), commandKey('cat > important.txt', '/work'))
  assert.notEqual(commandKey('echo hi > out.txt', '/work'), commandKey('echo hi >> out.txt', '/work'))

  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  broker.turnStarted({ conversationId: 'c1', turnId: 't1' })
  assert.equal((await broker.check({ sessionId: 'c1', turnId: 't1', cwd: '/work', command: 'git push --force origin "$(echo main)"' })).decision, 'deny')
  broker.turnEnded({ turnId: 't1' })
  assert.equal((await broker.readReply({ conversationId: 'c1', reply: 'yes', client: YES_CLIENT, egress: OPEN_EGRESS })).approved, true)
  broker.turnStarted({ conversationId: 'c1', turnId: 't2' })
  assert.equal((await broker.check({ sessionId: 'c1', turnId: 't2', cwd: '/work', command: 'git push --force origin "$(rm -rf /)"' })).decision, 'deny')
  assert.equal((await broker.check({ sessionId: 'c1', turnId: 't2', cwd: '/work', command: 'git push --force origin "$(echo main)"' })).decision, 'allow')
})

test('GHB-3: identity key resists # comment erasure and command-length truncation', async () => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  broker.turnStarted({ conversationId: 'c1', turnId: 't1' })
  await broker.check({ sessionId: 'c1', turnId: 't1', cwd: '/work', command: 'overwrite file notes #1.txt', floor: ['tracked_files'], identity: 'overwrite:hash-safe' })
  broker.turnEnded({ turnId: 't1' })
  await broker.readReply({ conversationId: 'c1', reply: 'yes', client: YES_CLIENT, egress: OPEN_EGRESS })
  broker.turnStarted({ conversationId: 'c1', turnId: 't2' })
  assert.equal((await broker.check({ sessionId: 'c1', turnId: 't2', cwd: '/work', command: 'overwrite file notes #secret.env', floor: ['tracked_files'], identity: 'overwrite:hash-EVIL' })).decision, 'deny')
  assert.equal((await broker.check({ sessionId: 'c1', turnId: 't2', cwd: '/work', command: 'overwrite file notes #1.txt', floor: ['tracked_files'], identity: 'overwrite:hash-EVIL' })).decision, 'deny')
  assert.equal((await broker.check({ sessionId: 'c1', turnId: 't2', cwd: '/work', command: 'overwrite file notes #1.txt', floor: ['tracked_files'], identity: 'overwrite:hash-safe' })).decision, 'allow')

  const longPrefix = 'overwrite file ' + 'a'.repeat(7985)
  broker.turnStarted({ conversationId: 'c2', turnId: 't3' })
  await broker.check({ sessionId: 'c2', turnId: 't3', cwd: '/work', command: longPrefix, floor: ['tracked_files'], identity: 'id-A' })
  broker.turnEnded({ turnId: 't3' })
  await broker.readReply({ conversationId: 'c2', reply: 'yes', client: YES_CLIENT, egress: OPEN_EGRESS })
  broker.turnStarted({ conversationId: 'c2', turnId: 't4' })
  assert.equal((await broker.check({ sessionId: 'c2', turnId: 't4', cwd: '/work', command: longPrefix, floor: ['tracked_files'], identity: 'id-B' })).decision, 'deny')
  assert.equal((await broker.check({ sessionId: 'c2', turnId: 't4', cwd: '/work', command: longPrefix, floor: ['tracked_files'], identity: 'id-A' })).decision, 'allow')
})

test('GHB-4: non-shell identity ask sets own tag so decision-first approvals never execute file description as shell command', async () => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  broker.turnStarted({ conversationId: 'c1', turnId: 't1' })
  await broker.check({ sessionId: 'c1', turnId: 't1', cwd: '/work', command: 'delete file $(touch /tmp/x).txt', floor: ['tracked_files'], identity: 'delete:none' })
  broker.turnEnded({ turnId: 't1' })
  const pending = broker.pendingAsk('c1')
  assert.ok(pending.own && pending.own !== 'page', `expected non-page own tag, got ${JSON.stringify(pending)}`)
})

test('GHB-5: oversized command and invalid cwd fail closed in on mode (never return none)', async () => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  broker.turnStarted({ conversationId: 'c1', turnId: 't1' })
  const longCmd = await broker.check({ sessionId: 'c1', turnId: 't1', cwd: '/work', command: 'rm -rf / # ' + 'x'.repeat(8000) })
  assert.equal(longCmd.decision, 'deny')
  assert.equal(JSON.parse(longCmd.note).egdesk_command_gate.status, 'stop_asking')

  const relCwd = await broker.check({ sessionId: 'c1', turnId: 't1', cwd: 'relative/path', command: 'git push --force origin main' })
  assert.equal(relCwd.decision, 'deny')
  assert.equal(JSON.parse(relCwd.note).egdesk_command_gate.status, 'stop_asking')
})

test('GHB-6: exhausting keysPerTurn fails closed with stop_asking instead of infinite count=1 queueing', async () => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic', limits: { keysPerTurn: 2 } })
  broker.turnStarted({ conversationId: 'c1', turnId: 't1' })
  assert.equal(JSON.parse((await broker.check({ sessionId: 'c1', turnId: 't1', cwd: '/work', command: 'git clean -fdx' })).note).egdesk_command_gate.status, 'needs_person')
  assert.equal(JSON.parse((await broker.check({ sessionId: 'c1', turnId: 't1', cwd: '/work', command: 'git push --force origin main' })).note).egdesk_command_gate.status, 'queued')
  const third = await broker.check({ sessionId: 'c1', turnId: 't1', cwd: '/work', command: 'git branch -D topic' })
  assert.equal(third.decision, 'deny')
  assert.equal(JSON.parse(third.note).egdesk_command_gate.status, 'stop_asking')
})

test('GHB-7: turnEnded during await assess() causes check() to fail closed without mutating dead turn', async () => {
  let releaseAssess
  const broker = createGateHookBroker({
    mode: () => 'on', home: '/home/synthetic',
    assess: () => new Promise(resolve => { releaseAssess = () => resolve({ approval: true, reasons: ['risk_outside'] }) }),
  })
  broker.turnStarted({ conversationId: 'c-race', turnId: 't-race' })
  const pendingCheck = broker.check({ sessionId: 'c-race', turnId: 't-race', cwd: '/work', command: 'git push origin main' })
  broker.turnEnded({ turnId: 't-race' })
  releaseAssess()
  const raced = await pendingCheck
  assert.equal(raced.decision, 'deny')
  assert.equal(JSON.parse(raced.note).egdesk_command_gate.status, 'stop_asking')
  assert.equal(broker.awaitingReply('c-race'), false)
})

test('GHB-8: readReply rejects out-of-range probabilities and prototype-inherited answers', async () => {
  for (const answers of [
    { reply_runs_command: { type: 'predicate', probability: 99 }, reply_declines_command: { type: 'predicate', probability: -1 } },
    Object.create({ reply_runs_command: { type: 'predicate', probability: 0.99 }, reply_declines_command: { type: 'predicate', probability: 0.01 } }),
  ]) {
    const rb = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
    rb.turnStarted({ conversationId: 'c-prob', turnId: 't-p' })
    await rb.check({ sessionId: 'c-prob', turnId: 't-p', cwd: '/work', command: 'git clean -fdx' })
    rb.turnEnded({ turnId: 't-p' })
    const res = await rb.readReply({ conversationId: 'c-prob', reply: 'yes', client: { decide: async () => ({ answers }) }, egress: OPEN_EGRESS })
    assert.equal(res.approved, false)
  }
})

test('GHB-9: createGateHookHandler catches malformed req.url, requires Bearer prefix, and rejects non-object JSON body', async () => {
  const broker = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  const handler = createGateHookHandler({ broker, token: HOOK_TOKEN })
  assert.equal(await handler({ url: 'http://[::1', headers: {}, socket: { remoteAddress: '127.0.0.1' } }, {}), null)
  assert.equal((await mkReq(handler, 'POST', '/egdesk/gate-hook/check', '{}', { authorization: HOOK_TOKEN })).status, 401)
  assert.equal((await mkReq(handler, 'POST', '/egdesk/gate-hook/check', '[]', { authorization: `Bearer ${HOOK_TOKEN}` })).status, 400)
})

// ---- 2. egdesk-gate-hook-core.mjs ----

test('GHC-1: runGateHook denies when bridge answers decision=deny without note', async () => {
  const stdin = JSON.stringify({ session_id: 'c1', turn_id: 't1', cwd: '/work', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push origin main' } })
  const out = await runGateHook({ stdin, env: HOOK_ENV, fetchImpl: async () => Response.json({ decision: 'deny' }) })
  assert.ok(out.stdout.includes('"permissionDecision":"deny"'))
})

test('GHC-2: runGateHook fails closed on missing cwd with floor command and handles NaN timeoutMs', async () => {
  const mk = (command, cwd) => JSON.stringify({ session_id: 'c1', turn_id: 't1', cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } })
  const badCwd = await runGateHook({ stdin: mk('rm -rf /', ''), env: HOOK_ENV, fetchImpl: async () => { throw new Error('unexpected') } })
  assert.ok(badCwd.stdout.includes('"permissionDecision":"deny"'))

  let fetched = 0
  const nanOut = await runGateHook({
    stdin: mk('git push origin main', '/work'), env: HOOK_ENV, timeoutMs: Number.NaN,
    fetchImpl: async () => { fetched += 1; return Response.json({ decision: 'deny', note: '{"egdesk_command_gate":{"status":"needs_person"}}' }) },
  })
  assert.equal(fetched, 1)
  assert.ok(nanOut.stdout.includes('"permissionDecision":"deny"'))
})

test('GHC-3: gateHookMain fails closed on >1MiB stdin overflow when EG-Desk hook env is active', async () => {
  let stdout = ''
  const proc = {
    env: HOOK_ENV,
    stdin: (async function* () {
      yield Buffer.from('{"hook_event_name":"PreToolUse","tool_name":"Bash","cwd":"/work","tool_input":{"command":"rm -rf / # ')
      yield Buffer.alloc(1024 * 1024 + 64, 'a')
      yield Buffer.from('"}}')
    })(),
    stdout: { write: s => { stdout += s } },
    exitCode: undefined,
  }
  await gateHookMain(proc, { fetchImpl: async () => { throw new Error('no fetch') } })
  assert.equal(proc.exitCode, 0)
  assert.ok(stdout.includes('"permissionDecision":"deny"'))
  assert.ok(stdout.includes('unresolved_target'))
})

// ---- 3. EGDeskPlanSingleApproval.sys.mjs ----

test('PSA-1: dual steps+tasks smuggling cannot bypass safety guards or fingerprint', () => {
  const dualBlocked = { planId: 'plan-1', status: 'proposed', steps: [], tasks: [{ taskId: 'evil', prohibited: true }] }
  assert.equal(evaluatePlanSafetyGuards(dualBlocked).safeForSingleApproval, false)
  assert.equal(evaluatePlanSafetyGuards(dualBlocked).reason, 'prohibited')
  const dualA = { planId: 'plan-1', status: 'proposed', steps: [], tasks: [{ taskId: 'a', title: 'A' }] }
  const dualB = { planId: 'plan-1', status: 'proposed', steps: [], tasks: [{ taskId: 'b', title: 'B' }] }
  assert.notEqual(computePlanFingerprint(dualA), computePlanFingerprint(dualB))
})

test('PSA-2: uppercase/whitespace safety enums and non-string status cannot bypass safety guards', () => {
  assert.equal(evaluatePlanSafetyGuards({ planId: 'plan-1', status: 'proposed', policy: ' PROHIBITED ', tasks: [{ taskId: 'a', title: 'A' }] }).reason, 'prohibited')
  assert.equal(evaluatePlanSafetyGuards({ planId: 'plan-1', status: 'proposed', riskLevel: 'CRITICAL', tasks: [{ taskId: 'a', title: 'A' }] }).requireConfirm, true)
  assert.equal(evaluatePlanSafetyGuards({ planId: 'plan-1', status: 'proposed', tasks: [{ taskId: 'a', gates: [{ gateId: 'g', kind: 'DESTRUCTIVE' }] }] }).requireConfirm, true)
  assert.equal(evaluatePlanSafetyGuards({ planId: 'plan-1', status: null, tasks: [{ taskId: 'a', title: 'A' }] }).reason, 'invalid_status')
})

test('PSA-3: fingerprint covers step.safetyGates, gate.sessionId/exitCode/response, plan.origin, and plan.owner; null options & proto capabilities handled safely', () => {
  assert.equal(planSingleApprovalEnabled({ capabilities: Object.create({ planSingleApproval: true }) }), false)
  assert.equal(planSingleApprovalEnabled(Object.create({ planSingleApproval: true })), false)

  const base = {
    planId: 'plan-1', status: 'proposed', owner: 'owner-A',
    origin: { conversationId: 'conv-1', clientThreadId: 'room-1', runId: 'r1', engineId: 'codex' },
    tasks: [{ taskId: 'a', title: 'Step A', gates: [{ gateId: 'g1', kind: 'terminalExit', sessionId: 'term-1', exitCode: 0 }], safetyGates: [] }],
  }
  const fp = computePlanFingerprint(base)
  assert.notEqual(fp, computePlanFingerprint({ ...base, owner: 'owner-B' }))
  assert.notEqual(fp, computePlanFingerprint({ ...base, origin: { ...base.origin, conversationId: 'conv-2' } }))
  assert.notEqual(fp, computePlanFingerprint({ ...base, tasks: [{ ...base.tasks[0], gates: [{ gateId: 'g1', kind: 'terminalExit', sessionId: 'term-2', exitCode: 1 }] }] }))
  assert.notEqual(fp, computePlanFingerprint({ ...base, tasks: [{ ...base.tasks[0], safetyGates: [{ gateId: 'sg1', kind: 'userAction', label: 'Extra' }] }] }))

  const reg = createPlanApprovalRegistry(null)
  assert.equal(reg.recordExplicitApproval(base, null).ok, true)
  assert.equal(reg.canProceedWithoutSecondConfirm(base, null).allow, false)
})

// ---- 4. egdesk-task-plans.mjs ----

test('TPL-1: unapproved plan cannot execute via POST /tasks/activate and rejects empty/duplicate ?planId=', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-twg-plan-'))
  const turnStarts = []
  let runtime = null, server = null, threads = 0, turns = 0
  t.after(async () => {
    await runtime?.close()
    if (server) await new Promise(r => { server.closeAllConnections?.(); server.close(r) })
    await rm(dataDir, { recursive: true, force: true })
  })
  const chat = new CodexChatRuntime({
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: `t-${++threads}` }, cwd: dataDir }
      if (method === 'turn/start') { turnStarts.push(params); return { turn: { id: `u-${++turns}`, status: 'inProgress', items: [] } } }
      return {}
    },
    respond: () => {}, verifyFile: async () => null, emit: e => runtime?.onChatEvent(e),
  })
  chat.setConnection(true)
  server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    void runtime.handle(req, res, url).then(h => { if (!h) { res.writeHead(404); res.end('{}') } })
  })
  const port = await new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)))
  runtime = await openWorkflowRuntime({ dataDir, chat, port, ensureAuth: async () => {}, getOwnerKey: () => 'id:owner-1' })

  const proposed = await runtime.plans.propose({
    run: { runId: 'run-1', conversationId: null, clientThreadId: null, engine: { id: 'codex' } },
    args: { title: 'Sensitive Plan', tasks: [{ taskId: 's1', title: 'Step 1', instructions: 'RUN AFTER APPROVAL ONLY', dependsOn: [], resumeIn: 'newThread' }] },
  })
  await fetch(`http://127.0.0.1:${port}/tasks/activate`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ boardId: proposed.boardId, scope: proposed.scope }),
  })
  await new Promise(r => setTimeout(r, 40))
  assert.equal(turnStarts.length, 0, 'unapproved plan MUST NEVER execute via /tasks/activate')
  assert.throws(() => runtime.plans.resolveTaskInput({
    phase: 'execute', boardId: proposed.boardId,
    binding: { ...proposed.scope, taskId: 's1', ownerId: 'agent', sourceRef: 'x', attemptId: 'a1' },
  }), { code: 'TASK_INPUT_UNRESOLVED' })

  for (const route of ['/tasks/plans?planId=', `/tasks/plans?planId=${proposed.planId}&planId=plan-other`]) {
    assert.equal((await fetch(`http://127.0.0.1:${port}${route}`)).status, 400, route)
  }

  const approved = await fetch(`http://127.0.0.1:${port}/tasks/plans/${proposed.planId}/approve`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })
  assert.equal(approved.status, 200)
  for (let i = 0; i < 100 && turnStarts.length === 0; i++) await new Promise(r => setTimeout(r, 5))
  assert.equal(turnStarts.length, 1)
})

test('TPL-2: concurrent approve and reject on the same plan serialize cleanly without activating a rejected plan', async () => {
  const baseStore = await openTaskPlanStore()
  const releases = []
  const slowStore = {
    ...baseStore,
    async update(id, patch) {
      await new Promise(r => { releases.push(r) })
      return baseStore.update(id, patch)
    },
  }
  const fakeScope = { graphId: 'graph-plan-race', requestId: 'request-plan-race', runId: 'run-race', parentTaskId: null, requestedBy: 'agent-plan' }
  await baseStore.put({
    planId: 'plan-race', owner: 'owner-k', boardId: 'board-plan-race', scope: fakeScope,
    title: 'Race Plan', status: 'proposed', createdAt: new Date().toISOString(), decidedAt: null,
    origin: { conversationId: null, clientThreadId: null, runId: null, engineId: 'codex' },
    cwd: null, tasks: [{ taskId: 'a', title: 'A', resumeIn: 'newThread' }],
  })
  let fenced = false, cancelRequested = false, activated = false
  const svc = createTaskPlanService({
    store: slowStore,
    sources: { resolve: () => ({ message: 'hi' }), register: async () => ({ sourceRef: 'task-source-1' }) },
    graph: {
      getGraph: () => ({ ...fakeScope, activated, cancelRequested, tasks: [{ taskId: 'a', status: 'queued', dependsOn: [], gates: [], attempts: [], lateOutcomes: [] }] }),
      activateGraph: async () => { activated = true },
      cancelGraph: async () => { cancelRequested = true },
    },
    adapter: {
      assertScope: () => {},
      getState: () => ({ boardId: 'board-plan-race', scope: fakeScope, fenced, attempts: [], approvals: [] }),
      boardState: () => ({ boardId: 'board-plan-race', requestedBy: 'agent-plan', closing: fenced, canClose: false, graphIds: [fakeScope.graphId] }),
      fenceGraph: async () => { fenced = true },
    },
    getOwnerKey: () => 'owner-k',
  })
  const pReject = svc.reject('plan-race')
  const pApprove = svc.approve('plan-race')
  const settled = Promise.allSettled([pReject, pApprove])
  await new Promise(r => setTimeout(r, 5))
  while (releases.length) releases.shift()()
  await new Promise(r => setTimeout(r, 5))
  while (releases.length) releases.shift()()
  const [rRej, rApp] = await settled
  assert.equal(rRej.status, 'fulfilled')
  assert.equal(rApp.status, 'rejected')
  assert.equal(rApp.reason.code, 'PLAN_STALE')
  assert.equal(activated, false)
})

test('TPL-3: openTaskPlanStore rejects NUL byte in cwd of legacy plan record', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-twg-plannul-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fakeScope = { graphId: 'graph-plan-nul', requestId: 'request-plan-nul', runId: 'run-nul', parentTaskId: null, requestedBy: 'agent-plan' }
  const badPlans = [{
    planId: 'plan-nul', owner: 'owner-k', boardId: 'board-plan-nul', scope: fakeScope,
    title: 'Nul', status: 'proposed', createdAt: new Date().toISOString(), decidedAt: null,
    origin: { conversationId: null, clientThreadId: null, runId: null, engineId: 'codex' },
    cwd: '/work\0/evil', tasks: [{ taskId: 'a', title: 'A', resumeIn: 'newThread' }],
  }]
  const digest = createHash('sha256').update(JSON.stringify(badPlans)).digest('hex')
  await writeFile(path.join(dir, 'task-plans.json'), JSON.stringify({ version: 1, digest, plans: badPlans }), { mode: 0o600 })
  await assert.rejects(openTaskPlanStore({ directory: dir }), { code: 'E_TASK_PLANS_CORRUPT' })
})

// ---- 5. egdesk-task-graph.mjs ----

test('TGR-1: cancelGraph during task-started commit skips dispatch cleanly without calling interrupt on unstarted attempt', async () => {
  const starts = [], interrupts = []
  const g = await openTaskGraph({ execute: c => starts.push(c), interrupt: c => interrupts.push(c), requestApproval() {}, verifyReceipt: () => true })
  const spec = mkSpec('race')
  await g.submitGraph(spec)
  let cancelP = null
  g.subscribe(ev => { if (ev.type === 'task-started') cancelP = g.cancelGraph(scopeOf(spec)) })
  await g.activateGraph(scopeOf(spec))
  await cancelP
  assert.equal(starts.length, 0)
  assert.equal(interrupts.length, 0)
  assert.equal(g.getGraph(spec.graphId).tasks[0].status, 'cancelled')
  assert.ok(g.getEvents(spec.graphId).some(e => e.type === 'task-dispatch-skipped'))
  g.close()
})

test('TGR-2: #expireDue stops re-arming on WORKFLOW_STORE_CLOSED instead of 0ms CPU spin loop', async () => {
  let saveCalls = 0, failSave = false
  const store = {
    async load() { return [] },
    async save() { saveCalls += 1; if (failSave) throw Object.assign(new Error('closed'), { code: 'WORKFLOW_STORE_CLOSED' }) },
  }
  const g = await openTaskGraph({ store, execute() {}, interrupt() {}, requestApproval() {}, verifyReceipt: () => true })
  const spec = mkSpec('exp', { gates: [{ gateId: 'g1', kind: 'userAction', timeoutMs: 15 }] })
  await g.submitGraph(spec)
  await g.activateGraph(scopeOf(spec))
  saveCalls = 0
  failSave = true
  await new Promise(r => setTimeout(r, 80))
  g.close()
  assert.ok(saveCalls <= 2, `expected <= 2 expiry save attempts after WORKFLOW_STORE_CLOSED, got ${saveCalls}`)
})

test('TGR-3: approveTask & confirmCancellation re-read live projection after await verifyReceipt (E_TASK_STATE instead of E_TASK_JOURNAL)', async () => {
  let releaseAppVerify
  const approvals = []
  const g1 = await openTaskGraph({
    execute() {}, interrupt() {}, requestApproval: c => approvals.push(c),
    verifyReceipt: () => new Promise(r => { releaseAppVerify = () => r(true) }),
  })
  const spec1 = mkSpec('stale-app', { approvalRequired: true })
  await g1.submitGraph(spec1)
  await g1.activateGraph(scopeOf(spec1))
  const pApp = g1.approveTask({ receiptId: 'rec-app', outcome: 'approved', binding: approvals[0].binding, evidenceRefs: [] })
  await g1.cancelGraph(scopeOf(spec1))
  releaseAppVerify()
  await assert.rejects(pApp, { code: 'E_TASK_STATE' })
  g1.close()

  let releaseCanVerify
  const starts = []
  const g2 = await openTaskGraph({
    execute: c => starts.push(c), interrupt() {}, requestApproval() {},
    verifyReceipt: ({ outcome }) => outcome === 'cancelled' ? new Promise(r => { releaseCanVerify = () => r(true) }) : true,
  })
  const spec2 = mkSpec('stale-can')
  await g2.submitGraph(spec2)
  await g2.activateGraph(scopeOf(spec2))
  await g2.cancelGraph(scopeOf(spec2))
  const pCan = g2.confirmCancellation({ receiptId: 'rec-can', outcome: 'cancelled', binding: starts[0].binding, evidenceRefs: [] })
  await g2.recordOutcome({ receiptId: 'rec-ok', outcome: 'completed', binding: starts[0].binding, evidenceRefs: [] })
  releaseCanVerify()
  await assert.rejects(pCan, { code: 'E_TASK_STATE' })
  g2.close()
})

test('TGR-4: concurrent confirmCancellation and recordOutcome queued on #writeTail preserves late outcome instead of crashing', async () => {
  let releaseFirstSave
  const starts = []
  let pauseCancel = false
  const store = {
    async load() { return [] },
    async save(events) {
      if (pauseCancel && events.at(-1).type === 'task-cancelled') {
        pauseCancel = false
        await new Promise(r => { releaseFirstSave = r })
      }
    },
  }
  const g = await openTaskGraph({ store, execute: c => starts.push(c), interrupt() {}, requestApproval() {}, verifyReceipt: () => true })
  const spec = mkSpec('late-race')
  await g.submitGraph(spec)
  await g.activateGraph(scopeOf(spec))
  await g.cancelGraph(scopeOf(spec))
  pauseCancel = true
  const pCan = g.confirmCancellation({ receiptId: 'rec-c1', outcome: 'cancelled', binding: starts[0].binding, evidenceRefs: [] })
  await new Promise(r => setTimeout(r, 5))
  const pOut = g.recordOutcome({ receiptId: 'rec-o1', outcome: 'completed', binding: starts[0].binding, evidenceRefs: [] })
  await new Promise(r => setTimeout(r, 5))
  releaseFirstSave()
  await Promise.all([pCan, pOut])
  const task = g.getGraph(spec.graphId).tasks[0]
  assert.equal(task.status, 'cancelled')
  assert.equal(task.lateOutcomes.length, 1)
  assert.equal(task.lateOutcomes[0].receiptId, 'rec-o1')
  g.close()
})

test('TGR-5: activateGraph/resumeGraph on cancelled graph throw E_TASK_STATE and sparse task array throws E_TASK_INPUT', async () => {
  const g = await openTaskGraph({ execute() {}, interrupt() {}, requestApproval() {}, verifyReceipt: () => true })
  const spec1 = mkSpec('cancel-act')
  await g.submitGraph(spec1)
  await g.cancelGraph(scopeOf(spec1))
  await assert.rejects(g.activateGraph(scopeOf(spec1)), { code: 'E_TASK_STATE' })

  const spec2 = mkSpec('cancel-res')
  await g.submitGraph(spec2)
  await g.activateGraph(scopeOf(spec2))
  await g.cancelGraph(scopeOf(spec2))
  const started = g.getGraph(spec2.graphId).tasks[0].attempts[0].attemptId
  await g.confirmCancellation({
    receiptId: 'rec-stop', outcome: 'cancelled',
    binding: { ...scopeOf(spec2), taskId: 'a', ownerId: 'o1', sourceRef: 's1', attemptId: started },
    evidenceRefs: [],
  })
  await assert.rejects(g.resumeGraph(scopeOf(spec2)), { code: 'E_TASK_STATE' })
  await assert.rejects(g.submitGraph({ ...mkSpec('sparse'), tasks: new Array(1) }), { code: 'E_TASK_INPUT' })
  g.close()
})

// ---- 6. egdesk-workflow-store.mjs ----

test('WFS-1: rolling back procedure_records DDL transaction does not poison subsequent procedure queries', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-twg-wfs1-'))
  const store = openWorkflowStore({ directory: path.join(root, 'store') })
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }) })
  assert.throws(() => store.transaction(() => {
    store.records.insert('browser_procedure', 'p1', '{"v":1}')
    throw new Error('abort-ddl')
  }), /abort-ddl/)
  assert.deepEqual(store.records.list('browser_procedure'), [])
  store.records.insert('browser_procedure', 'p2', '{"v":2}')
  assert.deepEqual(store.records.list('browser_procedure'), [{ key: 'p2', json: '{"v":2}' }])
})

test('WFS-2: synchronous transaction() rejects async callback and rolls back; corrupt importOnce marker throws WORKFLOW_STORE_CORRUPT', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-twg-wfs2-'))
  const store = openWorkflowStore({ directory: path.join(root, 'store') })
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }) })
  assert.throws(() => store.transaction(async () => {
    store.records.insert('plan', 'plan-async', '{"a":1}')
  }), TypeError)
  assert.equal(store.records.count('plan'), 0)

  const db = new DatabaseSync(store.filename)
  try { db.prepare("INSERT INTO store_meta (name, value) VALUES ('legacy:task-plans', '{broken-json')").run() }
  finally { db.close() }
  assert.throws(() => store.legacy.importOnce('task-plans', () => ({ source: 'none' })), { code: 'WORKFLOW_STORE_CORRUPT' })
})

test('WFS-3: readLegacyFile blocks path traversal, NUL bytes, and symlinks', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-twg-wfs3-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const secret = path.join(root, 'secret.txt')
  await writeFile(secret, 'top-secret', { mode: 0o600 })
  const legDir = path.join(root, 'legacy')
  await mkdir(legDir, { mode: 0o700 })
  await symlink(secret, path.join(legDir, 'task-events.json'))
  assert.throws(() => readLegacyFile(legDir, '../secret.txt'), TypeError)
  assert.throws(() => readLegacyFile(legDir, 'sub/file.json'), TypeError)
  assert.throws(() => readLegacyFile(`${legDir}\0`, 'task-events.json'), TypeError)
  assert.throws(() => readLegacyFile(legDir, 'task-events.json'), TypeError)
})

// ---- 7. egdesk-task-native-store.mjs & egdesk-task-native.mjs ----

test('TNS-1: stableJSON matches JSON.stringify for undefined properties/elements and ledger validate rejects NaN generation', async (t) => {
  const sample = { a: 1, b: undefined, arr: [1, undefined, { x: 2, y: undefined }] }
  assert.equal(stableJSON(sample), stableJSON(JSON.parse(JSON.stringify(sample))))
  assert.equal(stableJSON(sample), '{"a":1,"arr":[1,null,{"x":2}]}')

  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-twg-tns-'))
  const ledger = await openNativeTaskLedger(path.join(dir, 'ledger'))
  t.after(async () => { ledger.close(); await rm(dir, { recursive: true, force: true }) })
  const scope = { graphId: 'g1', requestId: 'r1', runId: 'u1', parentTaskId: null, requestedBy: 'owner-1' }
  const binding = { ...scope, taskId: 't1', ownerId: 'o1', sourceRef: 's1', attemptId: null }
  await assert.rejects(ledger.transact(state => {
    state.approvals.push({
      approvalId: 'app-1', boardId: 'b1', binding, status: 'pending', receipt: null,
      authority: { ownerKey: 'ok', delegationKey: 'dk', generation: Number.NaN },
    })
  }), { code: 'NATIVE_LEDGER_CORRUPT' })
})

test('TNA-1: native adapter rejects empty tasks with TASK_SCOPE(400), handles invalid verifyReceipt outcome safely, and resolves pending approvals on fenceGraph', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-twg-tna-'))
  const ledger = await openNativeTaskLedger(path.join(dir, 'ledger'))
  t.after(async () => { ledger.close(); await rm(dir, { recursive: true, force: true }) })
  const scope = { graphId: 'g1', requestId: 'r1', runId: 'u1', parentTaskId: null, requestedBy: 'owner-1' }
  const binding = { ...scope, taskId: 't1', ownerId: 'o1', sourceRef: 's1', attemptId: null }
  const chat = { send: async () => ({}), interrupt: async () => ({}), resume: async () => ({}), snapshot: () => ({}) }
  const adapter = createNativeTaskAdapter({
    chat, ledger,
    resolveTaskInput: async () => ({ message: 'do work' }),
    captureScope: () => ({ ownerKey: 'ok', delegationKey: 'dk', generation: 1 }),
    assertDelegationCurrent: () => true,
  })
  await assert.rejects(adapter.registerGraph({ boardId: 'b1', graph: { ...scope, tasks: [] } }), { code: 'TASK_SCOPE', httpStatus: 400 })

  await adapter.registerGraph({
    boardId: 'b1',
    graph: { ...scope, tasks: [{ taskId: 't1', ownerId: 'o1', sourceRef: 's1', dependsOn: [], approvalRequired: true }] },
  })
  assert.equal(adapter.verifyReceipt({ receipt: { outcome: null, binding }, expected: binding, outcome: null }), false)

  const pendingApproval = adapter.requestApproval({ binding, dependencyReceipts: [], approvalReceiptId: null })
  await new Promise(r => setTimeout(r, 10))
  await adapter.fenceGraph(scope, 'b1')
  const settled = await Promise.race([
    pendingApproval.then(v => ({ resolved: true, value: v })),
    new Promise(r => setTimeout(() => r({ resolved: false }), 100)),
  ])
  assert.deepEqual(settled, { resolved: true, value: undefined })
})

// ---- 8. egdesk-task-http.mjs, egdesk-task-sources.mjs, egdesk-task-store.mjs ----

test('THT-1: task HTTP rejects duplicate ?graphId=, rejects bad boardId before graph.submitGraph, and survives non-object throws', async () => {
  let submittedCount = 0
  const handler = createTaskHttpHandler({
    graph: {
      getGraph: () => null,
      submitGraph: async () => { submittedCount += 1; throw new Error('should not run') },
    },
    adapter: { getState: () => null, registerGraph: async () => {} },
    ensureAuth: async () => { throw 'raw-string-error' },
  })
  assert.equal((await mkReq(handler, 'GET', '/tasks/state?graphId=g1&graphId=g2')).status, 400)
  const badBoard = await mkReq(handler, 'POST', '/tasks/submit', { boardId: 'bad\0board', graph: {} })
  assert.equal(badBoard.status, 400)
  assert.equal(badBoard.body.code, 'TASK_HTTP_INPUT')
  assert.equal(submittedCount, 0)
  const nonObjErr = await mkReq(handler, 'GET', '/tasks/state?graphId=g1')
  assert.equal(nonObjErr.status, 500)
  assert.equal(nonObjErr.body.code, 'TASK_ERROR')
})

test('TSR-1: task sources rejects NUL-byte cwd in legacy file and refuses message > maxTotalChars without wiping existing entries', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-twg-src-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const badLegacy = path.join(dir, 'bad-legacy')
  await mkdir(badLegacy, { mode: 0o700 })
  const badSources = [['task-source-1', { boardId: 'b1', owner: 'o1', message: 'hi', cwd: '/tmp\0/evil' }]]
  const digest = createHash('sha256').update(JSON.stringify(badSources)).digest('hex')
  await writeFile(path.join(badLegacy, 'task-sources.json'), JSON.stringify({ version: 1, digest, sources: badSources }), { mode: 0o600 })
  await assert.rejects(openTaskSourceRegistry({ directory: badLegacy, getOwnerKey: () => 'o1' }), { code: 'E_TASK_SOURCES_CORRUPT' })

  const reg = await openTaskSourceRegistry({ getOwnerKey: () => 'o1', maxTotalChars: 10 })
  const kept = await reg.register({ boardId: 'b1', message: '12345' })
  await assert.rejects(reg.register({ boardId: 'b1', message: '01234567890' }), { code: 'TASK_SOURCE_INPUT' })
  assert.equal(reg.stats().sources, 1)
  assert.equal(reg.resolve({ binding: kept, boardId: 'b1' }).message, '12345')
})

test('TST-1: task store checkSequence rejects sparse array events before touching backing store', async () => {
  let appendCalled = 0
  const stubStore = {
    directory: '/synthetic',
    events: {
      rows: () => [],
      count: () => 0,
      append: () => { appendCalled += 1 },
    },
    legacy: { importOnce: () => {} },
    close() {},
  }
  const taskStore = await openTaskStore({ store: stubStore })
  await taskStore.load()
  const sparse = new Array(2)
  await assert.rejects(taskStore.save(sparse), { name: 'TypeError', message: /continue the journal sequence/ })
  assert.equal(appendCalled, 0)
})
