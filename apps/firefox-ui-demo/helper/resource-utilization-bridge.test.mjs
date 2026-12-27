import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { guardBridgeRequest, sendJson, setBridgeCors } from './codex-bridge-http.mjs'
import { createSystemResourceMonitor } from './system-resource-monitor.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createOntologyHttpHandler } from './egdesk-ontology-http.mjs'
import { inspectSqliteRuntime } from './egdesk-sqlite-runtime.mjs'
import {
  ONTOLOGY_RESOURCE_SCHEMA,
  buildOntologyResourceNodes,
  createLocalQuotaWindowStore,
  createResourceUtilizationHttpHandler,
  extractBridgeQuotas,
  extractBridgeTelemetry,
  extractOntologyBacklog,
  parseDarwinVmStat,
} from './resource-utilization.mjs'
import { buildOntologyWorldLoopModel } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'
import { validateVisualBrief } from '../overlay/resources/EGDeskBriefSchema.sys.mjs'
import { projectBriefToSpatialPlan } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW_MS = Date.UTC(2026, 11, 10, 6, 0, 0)
const GIB = 1024 * 1024 * 1024

function makeSyntheticMonitor({ cpuPct = 10, memUsedRatio = 0.35, diskFreeGb = 80 } = {}) {
  const totalMem = 16 * GIB
  const freeMem = Math.round(totalMem * (1 - memUsedRatio))
  const blockSize = 4096n
  const totalBlocks = BigInt(Math.round((200 * GIB) / 4096))
  const freeBlocks = BigInt(Math.round((diskFreeGb * GIB) / 4096))
  let tick = 0
  let clock = 1000
  const busy = Math.round(cpuPct * 10)
  const idle = 1000 - busy
  const monitor = createSystemResourceMonitor({
    profilePath: os.tmpdir(),
    platform: 'unsupported',
    readCpus: () => {
      tick += 1
      const factor = tick
      return [
        { times: { user: busy * factor, nice: 0, sys: 0, idle: idle * factor, irq: 0 } },
      ]
    },
    readTotalMemory: () => totalMem,
    readFreeMemory: () => freeMem,
    readDisk: async () => ({ bsize: blockSize, blocks: totalBlocks, bfree: freeBlocks }),
    now: () => NOW_MS,
    monotonicNow: () => {
      clock += 1000
      return clock
    },
    minIntervalMs: 10,
  })
  return monitor
}

function buildSyntheticOntologyGraph() {
  return {
    schemaVersion: 3,
    sourceRoot: 'ontology',
    sourceHash: 'synthetic-r3-hash',
    nodeCount: 11,
    edgeCount: 2,
    nodes: [
      {
        id: 'goal:active-1',
        label: 'Active Goal 1',
        type: 'goal',
        layer: 'virtual',
        timeSlice: 'future',
        summary: 'PRIVATE_CONVERSATION_BODY_DO_NOT_LEAK',
        body: 'PRIVATE_CONVERSATION_BODY_DO_NOT_LEAK',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
      {
        id: 'goal:active-2',
        label: 'Active Goal 2',
        type: 'goal',
        layer: 'virtual',
        timeSlice: 'future',
        summary: 'Goal two',
        body: 'Goal two',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
      {
        id: 'goal:done-1',
        label: 'Completed Goal',
        type: 'goal',
        status: 'completed',
        layer: 'virtual',
        timeSlice: 'past',
        summary: 'Already finished',
        body: 'Already finished',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
      {
        id: 'goal:superseded-1',
        label: 'Superseded Goal',
        type: 'goal',
        supersededBy: 'goal:active-1',
        layer: 'virtual',
        timeSlice: 'past',
        summary: 'Replaced',
        body: 'Replaced',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
      {
        id: 'q:open-1',
        label: 'Open Research Question',
        type: 'open_question',
        layer: 'virtual',
        timeSlice: 'possible',
        summary: 'Need evidence',
        body: 'Need evidence',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
      {
        id: 'fact:a',
        label: 'Fact A',
        type: 'fact',
        about: 'topic:gpu-a',
        value: '32GB',
        summary: '32GB',
        body: '32GB',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
      {
        id: 'fact:b',
        label: 'Fact B',
        type: 'fact',
        about: 'topic:gpu-a',
        value: '64GB',
        summary: '64GB',
        body: '64GB',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
      {
        id: 'fact:old',
        label: 'Fact Old',
        type: 'fact',
        about: 'topic:gpu-a',
        supersededBy: 'fact:b',
        value: '16GB',
        summary: '16GB',
        body: '16GB',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
      {
        id: 'topic:gpu-a',
        label: 'GPU Cluster',
        type: 'world_subject',
        summary: 'Subject A',
        body: 'Subject A',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
      {
        id: 'topic:gpu-b',
        label: 'gpu-cluster',
        type: 'world_subject',
        summary: 'Subject B',
        body: 'Subject B',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
      {
        id: 'place:board-1',
        label: 'Main Board',
        type: 'place',
        summary: 'Workspace board',
        body: 'Workspace board',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
    ],
    edges: [
      { id: 'e:contradict-active', source: 'fact:a', relation: 'contradicts', target: 'fact:b', kind: 'contradicts', declaredBy: null },
      { id: 'e:contradict-stale', source: 'fact:a', relation: 'contradicts', target: 'fact:old', kind: 'contradicts', declaredBy: null },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [
      { changeId: 'chg-q1', kind: 'dream_question', at: '2026-12-10T01:00:00.000Z', reason: 'PRIVATE_QUESTION_TEXT' },
      { changeId: 'chg-q2', kind: 'dream_question', at: '2026-12-10T01:10:00.000Z', revertedAt: '2026-12-10T01:15:00.000Z', reason: 'Reverted question' },
      { changeId: 'chg-h1', kind: 'dream_hold', at: '2026-12-10T02:00:00.000Z' },
      { changeId: 'chg-h2', kind: 'dream_hold', at: '2026-12-10T02:30:00.000Z' },
      { changeId: 'chg-h3', kind: 'dream_hold', at: '2026-12-10T02:45:00.000Z', revertedAt: '2026-12-10T02:50:00.000Z' },
    ],
  }
}

async function startLoopbackBridgeTestServer({ monitor, handlerOptions = {} } = {}) {
  let port = 0
  let handleResourceUtilization = null

  const server = createServer(async (req, res) => {
    if (!guardBridgeRequest(req, port)) {
      sendJson(res, 403, { error: 'Loopback origin required' })
      return
    }
    setBridgeCors(req, res)
    const url = new URL(req.url, `http://127.0.0.1:${port}`)

    if (req.method === 'GET' && url.pathname === '/system/resources') {
      sendJson(res, 200, await monitor.sample())
      return
    }

    if (await handleResourceUtilization(req, res, url)) return
    sendJson(res, 404, { error: 'Not found' })
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
  handleResourceUtilization = createResourceUtilizationHttpHandler({
    port,
    guard: guardBridgeRequest,
    send: sendJson,
    sampleSystemResources: monitor ? () => monitor.sample() : null,
    now: () => NOW_MS,
    ...handlerOptions,
  })

  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    close: async () => {
      monitor?.close()
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

function rawLoopbackRequest({ port, method = 'GET', reqPath = '/v1/resource-utilization', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null
    const finalHeaders = {
      ...headers,
      ...(payload !== null && !headers['content-type'] && !headers['Content-Type']
        ? { 'content-type': 'application/json' }
        : {}),
    }
    const req = httpRequest(
      { hostname: '127.0.0.1', port, method, path: reqPath, headers: finalHeaders, agent: false },
      res => {
        const chunks = []
        res.on('data', c => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json = null
          try { json = JSON.parse(text) } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json })
        })
      }
    )
    req.on('error', reject)
    if (payload !== null) req.write(payload)
    req.end()
  })
}

test('GET /v1/resource-utilization enforces loopback/origin/host/method auth boundary and keeps /system/resources intact', async t => {
  const monitor = makeSyntheticMonitor({ cpuPct: 12, memUsedRatio: 0.4, diskFreeGb: 90 })
  await monitor.sample() // warm CPU delta
  const srv = await startLoopbackBridgeTestServer({ monitor })
  t.after(() => srv.close())

  // 1. Untrusted Origin rejected with 403
  const badOrigin = await rawLoopbackRequest({
    port: srv.port,
    headers: { host: `127.0.0.1:${srv.port}`, origin: 'https://evil.example' },
  })
  assert.equal(badOrigin.status, 403)

  // 2. Cross-site Fetch Metadata rejected with 403
  const crossSite = await rawLoopbackRequest({
    port: srv.port,
    headers: { host: `127.0.0.1:${srv.port}`, 'sec-fetch-site': 'cross-site' },
  })
  assert.equal(crossSite.status, 403)

  // 3. Forged Host header (DNS rebinding) rejected with 403
  const badHost = await rawLoopbackRequest({
    port: srv.port,
    headers: { host: `evil.example:${srv.port}` },
  })
  assert.equal(badHost.status, 403)

  // 4. Non-GET method rejected with 405
  const badMethod = await rawLoopbackRequest({
    port: srv.port,
    method: 'POST',
    headers: { host: `127.0.0.1:${srv.port}`, origin: 'chrome://browser' },
  })
  assert.equal(badMethod.status, 405)
  assert.equal(badMethod.json?.code, 'METHOD_NOT_ALLOWED')

  // 5. Authorized chrome://browser loopback request succeeds
  const okRes = await rawLoopbackRequest({
    port: srv.port,
    headers: { host: `127.0.0.1:${srv.port}`, origin: 'chrome://browser', 'sec-fetch-site': 'none' },
  })
  assert.equal(okRes.status, 200)
  assert.equal(okRes.headers['access-control-allow-origin'], 'chrome://browser')
  assert.equal(okRes.headers['cache-control'], 'no-store')
  assert.equal(okRes.json?.ok, true)

  // 6. Existing /system/resources remains 100% backward-compatible
  const sysRes = await rawLoopbackRequest({
    port: srv.port,
    reqPath: '/system/resources',
    headers: { host: `127.0.0.1:${srv.port}` },
  })
  assert.equal(sysRes.status, 200)
  assert.equal(sysRes.json?.version, 1)
  assert.equal(sysRes.json?.host, 'local-computer')
  assert.equal(sysRes.json?.cpu?.status, 'ok')
  assert.equal(sysRes.json?.memory?.status, 'ok')
  assert.equal(sysRes.json?.disk?.status, 'ok')
})

test('GET /v1/resource-utilization returns valid continuous signals, Korean 1-line explanation, ontologyResourceNodes, and zero secrets/raw text', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-r3-onto-'))
  const store = openOntologyStore({ dbPath: path.join(tmpDir, 'ontology.sqlite') })
  store.importGraph(buildSyntheticOntologyGraph())

  const monitor = makeSyntheticMonitor({ cpuPct: 12, memUsedRatio: 0.36, diskFreeGb: 78 })
  await monitor.sample() // warm CPU delta

  const srv = await startLoopbackBridgeTestServer({
    monitor,
    handlerOptions: {
      getCodexAuth: () => ({
        isLoggedIn: true,
        authMode: 'chatgpt',
        accountEmail: 'synthetic-owner@example.test',
        accountId: 'acct-secret-999',
        rateLimits: {
          primary: { usedPercent: 18, windowMinutes: 300, resetsAt: NOW_MS + 2 * HOUR_MS },
          secondary: { usedPercent: 20, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + 18 * HOUR_MS },
          reachedType: null,
          usageAllowed: true,
          observedAt: NOW_MS,
        },
      }),
      getClaudeEngine: () => ({
        auth: { authMethod: 'claudeai', email: 'claude-private@example.test' },
        usage: {
          windows: [
            { window: 'weekly', usedPercent: 25, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + 20 * HOUR_MS },
          ],
          creditsRequired: false,
          billing: null,
        },
      }),
      getOntologyStore: () => store,
      getPendingDreamTurns: () => 1,
      getPolicy: () => ({ autonomy: 'suggest', maxWorkers: 4 }),
    },
  })
  t.after(async () => {
    await srv.close()
    store.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  const res = await rawLoopbackRequest({
    port: srv.port,
    headers: { host: `127.0.0.1:${srv.port}` },
  })
  assert.equal(res.status, 200)
  const body = res.json
  assert.equal(body.ok, true)
  assert.equal(body.sampledAt, new Date(NOW_MS).toISOString())
  assert.equal(body.ontologyResourceSchema, ONTOLOGY_RESOURCE_SCHEMA)

  // Continuous signals in [0, 1], no rigid mode enum
  const ev = body.evaluation
  assert.equal('mode' in ev, false)
  for (const key of ['physicalLoad', 'expiryPressure', 'depletionRisk', 'backlogValue', 'headroom', 'initiative', 'computeDepth']) {
    assert.equal(typeof ev[key], 'number')
    assert.ok(ev[key] >= 0 && ev[key] <= 1, `${key} out of [0,1]: ${ev[key]}`)
  }

  // Natural 1-line Korean explanation without jargon or em-dash
  const jargonRe = /physicalLoad|expiryPressure|depletionRisk|backlogValue|headroom|initiative|concurrency|CPU|RAM|worker|quota|API|DREAM|\u2014/i
  assert.equal(typeof ev.explanation, 'string')
  assert.ok(ev.explanation.length >= 10)
  assert.equal(ev.explanation.includes('\n'), false)
  assert.equal(jargonRe.test(ev.explanation), false, `jargon leaked: ${ev.explanation}`)

  // Real SQLite Ontology backlog counts
  assert.deepEqual(body.backlog, {
    activeGoals: 2,
    openQuestions: 2,
    unresolvedConflicts: 1,
    nearDuplicateTopics: 1,
    pendingDreamTurns: 3,
    activeProjects: 1,
  })

  // Perishable resetting quota + idle host + real backlog -> elevated initiative & non-destructive suggestions
  assert.ok(ev.expiryPressure >= 0.75, `expected high expiryPressure, got ${ev.expiryPressure}`)
  assert.ok(ev.backlogValue >= 0.75, `expected high backlogValue, got ${ev.backlogValue}`)
  assert.ok(ev.initiative >= 0.65, `expected elevated initiative, got ${ev.initiative}`)
  assert.equal(ev.shouldPauseBackground, false)
  assert.equal(ev.suggestedBacklogActions.length, 5)
  for (const action of ev.suggestedBacklogActions) {
    assert.equal(action.nonDestructive, true)
    assert.equal(action.reversible, true)
    assert.equal(action.delivery, 'quiet_suggestion')
  }

  // Ontology resource projection nodes (local machine + quota timeline nodes)
  assert.ok(Array.isArray(body.ontologyResourceNodes))
  const machineNode = body.ontologyResourceNodes.find(n => n.id === 'resource:local-machine')
  assert.ok(machineNode)
  assert.equal(machineNode.resourceKind, 'transient_local')
  assert.equal(machineNode.timeSlice, 'present')

  const codexWeeklyNode = body.ontologyResourceNodes.find(n => n.id === 'resource:quota:codex-weekly')
  assert.ok(codexWeeklyNode)
  assert.equal(codexWeeklyNode.perishable, true)
  assert.equal(codexWeeklyNode.isPaidCredit, false)
  assert.ok(codexWeeklyNode.timeline.some(e => e.kind === 'quota_reset' && e.timeSlice === 'future'))

  const claudeWeeklyNode = body.ontologyResourceNodes.find(n => n.id === 'resource:quota:claude-weekly')
  assert.ok(claudeWeeklyNode)
  assert.equal(claudeWeeklyNode.perishable, true)

  // Privacy: zero raw personal text or auth identifiers leaked
  assert.equal(res.text.includes('PRIVATE_CONVERSATION_BODY_DO_NOT_LEAK'), false)
  assert.equal(res.text.includes('PRIVATE_QUESTION_TEXT'), false)
  assert.equal(res.text.includes('synthetic-owner@example.test'), false)
  assert.equal(res.text.includes('claude-private@example.test'), false)
  assert.equal(res.text.includes('acct-secret-999'), false)
})

test('GET /v1/resource-utilization enforces Physical-First Veto under high local load or foreground active', async t => {
  const perishableQuotas = [
    {
      engineId: 'codex-weekly',
      label: 'Codex 주간 한도',
      usedRatio: 0.2,
      windowStartMs: NOW_MS - 6 * DAY_MS,
      resetsAtMs: NOW_MS + 16 * HOUR_MS,
      perishable: true,
      isPaidCredit: false,
    },
  ]
  const richBacklog = {
    activeGoals: 3,
    openQuestions: 2,
    unresolvedConflicts: 1,
    nearDuplicateTopics: 2,
    pendingDreamTurns: 2,
    activeProjects: 1,
  }

  // A. High CPU + high active workers
  const hotMonitor = makeSyntheticMonitor({ cpuPct: 92, memUsedRatio: 0.88, diskFreeGb: 45 })
  await hotMonitor.sample()
  const hotSrv = await startLoopbackBridgeTestServer({
    monitor: hotMonitor,
    handlerOptions: {
      getActiveWorkers: () => 5,
      quotasOverride: perishableQuotas,
      backlogOverride: richBacklog,
      policyOverride: { autonomy: 'auto-draft', maxWorkers: 4 },
    },
  })
  t.after(() => hotSrv.close())

  const hotRes = await rawLoopbackRequest({
    port: hotSrv.port,
    headers: { host: `127.0.0.1:${hotSrv.port}` },
  })
  assert.equal(hotRes.status, 200)
  assert.ok(hotRes.json.evaluation.physicalLoad >= 0.95)
  assert.ok(hotRes.json.evaluation.initiative <= 0.05)
  assert.equal(hotRes.json.evaluation.shouldPauseBackground, true)
  assert.equal(hotRes.json.evaluation.recommendedConcurrency, 1)
  assert.equal(hotRes.json.evaluation.recommendedTestConcurrency, 1)
  assert.deepEqual(hotRes.json.evaluation.suggestedBacklogActions, [])

  // B. User foreground active on idle machine
  const fgMonitor = makeSyntheticMonitor({ cpuPct: 12, memUsedRatio: 0.35, diskFreeGb: 85 })
  await fgMonitor.sample()
  const fgSrv = await startLoopbackBridgeTestServer({
    monitor: fgMonitor,
    handlerOptions: {
      getUserForegroundActive: () => true,
      quotasOverride: perishableQuotas,
      backlogOverride: richBacklog,
      policyOverride: { autonomy: 'auto-draft', maxWorkers: 4 },
    },
  })
  t.after(() => fgSrv.close())

  const fgRes = await rawLoopbackRequest({
    port: fgSrv.port,
    headers: { host: `127.0.0.1:${fgSrv.port}` },
  })
  assert.equal(fgRes.status, 200)
  assert.equal(fgRes.json.telemetry.userForegroundActive, true)
  assert.ok(fgRes.json.evaluation.physicalLoad >= 0.85)
  assert.ok(fgRes.json.evaluation.initiative <= 0.15, `expected crushed initiative on foreground active, got ${fgRes.json.evaluation.initiative}`)
  assert.equal(fgRes.json.evaluation.recommendedConcurrency, 1)
  assert.equal(fgRes.json.evaluation.recommendedTestConcurrency, 1)
  assert.deepEqual(fgRes.json.evaluation.suggestedBacklogActions, [])

  // C. Critically low disk space (< 3 GB)
  const lowDiskMonitor = makeSyntheticMonitor({ cpuPct: 8, memUsedRatio: 0.3, diskFreeGb: 2.1 })
  await lowDiskMonitor.sample()
  const diskSrv = await startLoopbackBridgeTestServer({
    monitor: lowDiskMonitor,
    handlerOptions: {
      quotasOverride: perishableQuotas,
      backlogOverride: richBacklog,
      policyOverride: { autonomy: 'auto-draft', maxWorkers: 4 },
    },
  })
  t.after(() => diskSrv.close())

  const diskRes = await rawLoopbackRequest({
    port: diskSrv.port,
    headers: { host: `127.0.0.1:${diskSrv.port}` },
  })
  assert.equal(diskRes.status, 200)
  assert.equal(diskRes.json.evaluation.physicalLoad, 1)
  assert.equal(diskRes.json.evaluation.initiative, 0)
  assert.equal(diskRes.json.evaluation.shouldPauseBackground, true)
  assert.deepEqual(diskRes.json.evaluation.suggestedBacklogActions, [])
})

test('GET /v1/resource-utilization guarantees non-perishable paid credit has zero expiryPressure/initiative and ignores untrusted query param spoofing', async t => {
  const monitor = makeSyntheticMonitor({ cpuPct: 10, memUsedRatio: 0.3, diskFreeGb: 90 })
  await monitor.sample()

  const srv = await startLoopbackBridgeTestServer({
    monitor,
    handlerOptions: {
      getCodexAuth: () => ({
        isLoggedIn: true,
        authMode: 'apikey',
        rateLimits: {
          primary: { usedPercent: 10, windowMinutes: 300, resetsAt: NOW_MS + HOUR_MS },
          secondary: { usedPercent: 15, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + 12 * HOUR_MS },
          reachedType: null,
          usageAllowed: true,
          observedAt: NOW_MS,
        },
      }),
      getClaudeEngine: () => ({
        auth: { authMethod: 'console' },
        usage: {
          windows: [
            { window: 'weekly', usedPercent: 12, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + 10 * HOUR_MS },
          ],
          creditsRequired: true,
          billing: { type: 'api' },
        },
      }),
      backlogOverride: {
        activeGoals: 4,
        openQuestions: 3,
        unresolvedConflicts: 2,
        nearDuplicateTopics: 2,
        pendingDreamTurns: 3,
        activeProjects: 2,
      },
      policyOverride: { autonomy: 'auto-draft', maxWorkers: 4 },
    },
  })
  t.after(() => srv.close())

  // Attempt to spoof paid-credit harvest via untrusted query parameters
  const spoofedRes = await rawLoopbackRequest({
    port: srv.port,
    reqPath: '/v1/resource-utilization?perishable=true&isPaidCredit=false&usedRatio=0.01&activeGoals=9&autonomy=auto-draft&cpuPct=0',
    headers: { host: `127.0.0.1:${srv.port}` },
  })
  assert.equal(spoofedRes.status, 200)
  assert.equal(spoofedRes.json.evaluation.expiryPressure, 0)
  assert.equal(spoofedRes.json.evaluation.initiative, 0)
  assert.deepEqual(spoofedRes.json.evaluation.suggestedBacklogActions, [])

  for (const node of spoofedRes.json.ontologyResourceNodes.filter(n => n.id.startsWith('resource:quota:'))) {
    assert.equal(node.isPaidCredit, true)
    assert.equal(node.perishable, false)
    assert.equal(node.resourceKind, 'non_perishable_paid')
  }
})

async function resourceSnapshot(options, pathname = '/v1/resource-utilization') {
  const handle = createResourceUtilizationHttpHandler({
    guard: () => true,
    send: (res, status, body) => { res.status = status; res.body = body },
    now: () => NOW_MS,
    readTelemetry: () => ({ cpuPct: 10, memUsedRatio: 0.4, diskFreeGb: 57 }),
    quotasOverride: [{ engineId: 'synthetic', perishable: true, usedRatio: 0.06, windowStartMs: NOW_MS - 23 * HOUR_MS, resetsAtMs: NOW_MS + HOUR_MS }],
    ...options,
  })
  const res = {}
  await handle({ method: 'GET' }, res, { pathname })
  assert.equal(res.status, 200)
  return res.body
}

test('resource snapshot reads SQLite once per request and preserves custom duplicate reports', async t => {
  const store = openOntologyStore({ dbPath: ':memory:' })
  t.after(() => store.close())
  store.importGraph(buildSyntheticOntologyGraph())
  const read = store.readGraph.bind(store)
  const reference = await resourceSnapshot({ getOntologyStore: () => ({ readGraph: read }) })
  let reads = 0
  store.readGraph = () => { reads++; return read() }
  const options = { getOntologyStore: () => store }
  assert.deepEqual(await resourceSnapshot(options), reference)
  assert.equal(reads, 1)
  const brief = await resourceSnapshot(options, '/v1/resource-utilization/brief')
  assert.deepEqual(brief.evaluation, reference.evaluation)
  assert.equal(reads, 2)

  let calls = 0
  store.findNearDuplicateSubjects = async function (...args) {
    assert.equal(this, store)
    assert.equal(args.length, 0)
    calls++
    return { counts: { near_duplicate_subject: 37 } }
  }
  assert.equal((await resourceSnapshot(options)).backlog.nearDuplicateTopics, 37)
  assert.equal(calls, 1)
  store.findNearDuplicateSubjects = async () => { throw new Error('synthetic failure') }
  assert.deepEqual(await resourceSnapshot(options), reference)
  assert.equal(reads, 4)
})

test('resource snapshot respects ratio overrides, explicit unavailability and invalid samples', async () => {
  const ratio = { cpuLoadRatio: 0.1, memUsedRatio: 0.25, diskUsedRatio: 0.2 }
  const sample = { cpu: { status: 'ok', percent: 10 }, memory: { status: 'ok', percent: 25 }, disk: { status: 'ok', totalBytes: 100 * GIB, usedBytes: 20 * GIB } }
  const options = { readTelemetry: null, backlogOverride: { activeGoals: 1 } }
  for (const [telemetryOverride, expected] of [[ratio, true], [{ ...ratio, cpuLoadRatio: 0.99 }, false], [{ ...ratio, diskUsedRatio: 1 }, false]]) {
    const snapshot = await resourceSnapshot({ ...options, telemetryOverride })
    assert.equal(snapshot.telemetry.cpuPct, telemetryOverride.cpuLoadRatio * 100)
    assert.equal(snapshot.surplusSandboxPlan.eligible, expected)
  }
  for (const source of [
    { readTelemetry: () => ratio, telemetryOverride: { telemetryAvailable: false } },
    { sampleSystemResources: () => ({ ...sample, memory: { status: 'ok', percent: -1 } }) },
    { sampleSystemResources: () => ({ ...sample, disk: { ...sample.disk, usedBytes: -1 } }) },
  ]) {
    const snapshot = await resourceSnapshot({ ...options, ...source })
    assert.equal(snapshot.evaluation.telemetryAvailable, false)
    assert.equal(snapshot.surplusSandboxPlan.eligible, false)
  }
})

test('resource snapshot explains actual wiki maintenance or missing readings without promising execution', async () => {
  const options = { backlogOverride: {}, getWikiHealth: () => ({ health: { expired: { count: 2 } } }) }
  const wiki = await resourceSnapshot(options)
  assert.equal(wiki.surplusSandboxPlan.eligible, true)
  assert.match(wiki.evaluation.explanation, /만료 기억 2건/)
  const missing = await resourceSnapshot({ ...options, readTelemetry: () => null })
  assert.match(missing.evaluation.explanation, /기기 상태를 확인할 수 없/)
  for (const scenario of [options, { ...options, readTelemetry: () => null }]) {
    const { evaluation, brief } = await resourceSnapshot(scenario, '/v1/resource-utilization/brief')
    assert.equal(brief.subtitle, evaluation.explanation)
    assert.doesNotMatch(JSON.stringify(brief), /밀린 정리 항목이 없|안정적으로 유지|안정 운행 중|별도의 배경 작업이 필요하지 않아/)
    assert.equal(validateVisualBrief(brief).ok, true)
  }
  const malformed = await resourceSnapshot({ getWikiHealth: () => ({ staleReferences: [null, {}, ''], expired: { count: Infinity } }) })
  assert.equal(malformed.surplusSandboxPlan.eligible, false)
})

test('resource snapshot rejects missing host readings even with a real goal and wiki work', async () => {
  const options = {
    getOntologyStore: () => ({ readGraph: () => ({ nodes: [{ id: 'g', type: 'goal' }] }) }),
    getWikiHealth: () => ({ health: { expired: { count: 1 } } }),
  }
  for (const source of [
    { readTelemetry: () => null },
    { readTelemetry: async () => { throw new Error('synthetic failure') } },
    { readTelemetry: () => ({}) },
    { readTelemetry: () => ({ cpuPct: 10, memUsedRatio: 0.4 }) },
    { readTelemetry: null, telemetryOverride: { cpuPct: 10 } },
    { readTelemetry: () => ({ cpuPct: NaN, memUsedRatio: 0.4, diskFreeGb: 57 }) },
    { readTelemetry: () => extractBridgeTelemetry({ sample: null }) },
    { readTelemetry: null, sampleSystemResources: () => null },
  ]) {
    const { evaluation, surplusSandboxPlan: plan } = await resourceSnapshot({ ...options, ...source })
    assert.ok(evaluation.backlogValue > 0 && evaluation.expiryPressure > 0)
    assert.equal(plan.eligible, false)
    assert.deepEqual(plan.tasks, [])
    assert.equal(evaluation.initiative, 0)
    assert.deepEqual(evaluation.suggestedBacklogActions, [])
  }
  const valid = await resourceSnapshot({ ...options, getWikiHealth: () => null })
  assert.equal(valid.surplusSandboxPlan.eligible, true)
  assert.equal(valid.surplusSandboxPlan.tasks.length, 3)
  assert.equal(valid.evaluation.suggestedBacklogActions[0].backlogKey, 'activeGoals')
})

test('GET /v1/resource-utilization fails safely when ontology store is uninitialized or throws, and adapters handle malformed inputs', async t => {
  const monitor = makeSyntheticMonitor({ cpuPct: 14, memUsedRatio: 0.4, diskFreeGb: 70 })
  await monitor.sample()

  const srv = await startLoopbackBridgeTestServer({
    monitor,
    handlerOptions: {
      getOntologyStore: () => ({
        readGraph() {
          throw new Error('simulated uninitialized sqlite store')
        },
      }),
      quotasOverride: [
        {
          engineId: 'codex-weekly',
          usedRatio: 0.2,
          windowStartMs: NOW_MS - 6 * DAY_MS,
          resetsAtMs: NOW_MS + 12 * HOUR_MS,
          perishable: true,
          isPaidCredit: false,
        },
      ],
    },
  })
  t.after(() => srv.close())

  const res = await rawLoopbackRequest({
    port: srv.port,
    headers: { host: `127.0.0.1:${srv.port}` },
  })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json.backlog, {
    activeGoals: 0,
    openQuestions: 0,
    unresolvedConflicts: 0,
    nearDuplicateTopics: 0,
    pendingDreamTurns: 0,
    activeProjects: 0,
  })
  assert.equal(res.json.evaluation.backlogValue, 0)
  assert.equal(res.json.surplusSandboxPlan.eligible, false)
  assert.deepEqual(res.json.surplusSandboxPlan.tasks, [])
  assert.equal(res.json.evaluation.initiative, 0)
  assert.deepEqual(res.json.evaluation.suggestedBacklogActions, [])

  // Direct adapter defensive checks
  assert.deepEqual(extractBridgeTelemetry({ sample: null }), {
    cpuPct: 0,
    memUsedRatio: 0,
    diskFreeGb: 100,
    batteryPct: 100,
    onAcPower: true,
    userForegroundActive: false,
    activeWorkers: 0,
  })
  assert.deepEqual(extractBridgeQuotas({ codexAuth: { isLoggedIn: false } }), [])
  assert.deepEqual(extractOntologyBacklog({ graph: null }), {
    activeGoals: 0,
    openQuestions: 0,
    unresolvedConflicts: 0,
    nearDuplicateTopics: 0,
    pendingDreamTurns: 0,
    activeProjects: 0,
  })
})

test('GET /v1/resource-utilization/brief enforces loopback auth, returns valid spatial-canvas Visual Brief v2.5, and leaks zero PII', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-r4-brief-'))
  const store = openOntologyStore({ dbPath: path.join(tmpDir, 'ontology.sqlite') })
  store.importGraph(buildSyntheticOntologyGraph())

  const monitor = makeSyntheticMonitor({ cpuPct: 14, memUsedRatio: 0.38, diskFreeGb: 76 })
  await monitor.sample()

  const srv = await startLoopbackBridgeTestServer({
    monitor,
    handlerOptions: {
      getCodexAuth: () => ({
        isLoggedIn: true,
        authMode: 'chatgpt',
        accountEmail: 'synthetic-owner@example.test',
        accountId: 'acct-secret-r4',
        rateLimits: {
          secondary: { usedPercent: 22, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + 18 * HOUR_MS },
          reachedType: null,
          usageAllowed: true,
          observedAt: NOW_MS,
        },
      }),
      getClaudeEngine: () => ({
        auth: { authMethod: 'console', email: 'claude-private@example.test' },
        usage: {
          windows: [{ window: 'weekly', usedPercent: 30, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + 24 * HOUR_MS }],
          creditsRequired: true,
          billing: { type: 'api' },
        },
      }),
      getOntologyStore: () => store,
      getPendingDreamTurns: () => 1,
      getPolicy: () => ({ autonomy: 'suggest', maxWorkers: 4 }),
    },
  })
  t.after(async () => {
    await srv.close()
    store.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  // 1. Auth boundaries enforced identically on /v1/resource-utilization/brief
  const badOrigin = await rawLoopbackRequest({
    port: srv.port,
    reqPath: '/v1/resource-utilization/brief',
    headers: { host: `127.0.0.1:${srv.port}`, origin: 'https://evil.example' },
  })
  assert.equal(badOrigin.status, 403)

  const badMethod = await rawLoopbackRequest({
    port: srv.port,
    method: 'POST',
    reqPath: '/v1/resource-utilization/brief',
    headers: { host: `127.0.0.1:${srv.port}`, origin: 'chrome://browser' },
  })
  assert.equal(badMethod.status, 405)
  assert.equal(badMethod.json?.code, 'METHOD_NOT_ALLOWED')

  // 2. Authorized GET returns { ok: true, brief, evaluation, sampledAt }
  const okRes = await rawLoopbackRequest({
    port: srv.port,
    reqPath: '/v1/resource-utilization/brief',
    headers: { host: `127.0.0.1:${srv.port}`, origin: 'chrome://browser', 'sec-fetch-site': 'none' },
  })
  assert.equal(okRes.status, 200)
  assert.equal(okRes.headers['cache-control'], 'no-store')
  assert.equal(okRes.json?.ok, true)
  assert.equal(okRes.json?.sampledAt, new Date(NOW_MS).toISOString())
  assert.ok(okRes.json?.evaluation && typeof okRes.json.evaluation.explanation === 'string')
  assert.ok(okRes.json?.brief && okRes.json.brief.displayMode === 'spatial-canvas')

  // 3. Schema + Spatial Canvas layout validation
  const checked = validateVisualBrief(okRes.json.brief, { now: NOW_MS })
  assert.equal(checked.ok, true, `brief schema errors: ${JSON.stringify(checked.errors)}`)
  assert.deepEqual(checked.warnings, [])
  assert.equal(okRes.text.includes('[object Object]'), false)
  assert.equal(okRes.text.includes('\u2014'), false)

  const liveOntologyCard = {
    id: 'card-ontology-bridge',
    type: 'ontology',
    title: '기억 지도',
    geometry: { x: 1520, y: 100, width: 520, height: 380 },
  }
  const plan = projectBriefToSpatialPlan(checked.brief, {
    originX: 80,
    originY: 80,
    openCanvasCards: [liveOntologyCard],
  })
  assert.equal(plan.nodes.length, 5)
  for (let i = 0; i < plan.nodes.length; i++) {
    for (let j = i + 1; j < plan.nodes.length; j++) {
      const a = plan.nodes[i]
      const b = plan.nodes[j]
      const overlapX = a.x < b.x + b.width && a.x + a.width > b.x
      const overlapY = a.y < b.y + b.height && a.y + a.height > b.y
      assert.equal(overlapX && overlapY, false, `overlap between ${a.nodeId} and ${b.nodeId}`)
    }
  }

  // Checklist & 1-click actions block present for perishable surplus + real SQLite backlog, and paid credit protected in timeline
  const checklist = checked.brief.blocks.find(b => b.type === 'checklist')
  assert.ok(checklist && checklist.items.length === okRes.json.evaluation.suggestedBacklogActions.length)
  const actionsBlock = checked.brief.blocks.find(b => b.id === 'resource-actions' && b.type === 'actions')
  assert.ok(actionsBlock, 'expected resource-actions block when SQLite ontology backlog > 0')
  assert.equal(actionsBlock.title, '바로 이어서 하기')
  assert.equal(actionsBlock.items.length, 2)
  assert.equal(actionsBlock.items[0].type, 'spotlight-card')
  assert.equal(actionsBlock.items[0].target.cardType, 'ontology')
  assert.equal(actionsBlock.items[0].target.titleMatch, '기억 지도')
  assert.equal(actionsBlock.items[1].type, 'ask-chat')
  assert.equal(actionsBlock.items[1].prompt, '기억 지도에서 정리가 필요한 항목과 충돌을 먼저 요약해줘.')
  const refEdges = plan.edges.filter(e => e.kind === 'card-ref')
  assert.equal(refEdges.length, 1)
  assert.equal(refEdges[0].targetCardId, 'card-ontology-bridge')
  const timeline = checked.brief.blocks.find(b => b.type === 'timeline')
  assert.ok(timeline.items.some(i => i.badge === '주기 초기화'))
  assert.ok(timeline.items.some(i => i.time === '만료 없음'))
  assert.doesNotMatch(JSON.stringify(checked.brief), /보호/, 'nothing holds paid credit back, so the brief does not say so')

  // 4. Zero PII / raw text / account credentials leaked
  assert.equal(okRes.text.includes('PRIVATE_CONVERSATION_BODY_DO_NOT_LEAK'), false)
  assert.equal(okRes.text.includes('PRIVATE_QUESTION_TEXT'), false)
  assert.equal(okRes.text.includes('synthetic-owner@example.test'), false)
  assert.equal(okRes.text.includes('claude-private@example.test'), false)
  assert.equal(okRes.text.includes('acct-secret-r4'), false)

  // 5. Zero-backlog brief omits resource-actions cleanly (calm 4-card brief)
  const calmMonitor = makeSyntheticMonitor({ cpuPct: 12, memUsedRatio: 0.35, diskFreeGb: 82 })
  await calmMonitor.sample()
  const calmSrv = await startLoopbackBridgeTestServer({
    monitor: calmMonitor,
    handlerOptions: {
      backlogOverride: {
        activeGoals: 0,
        openQuestions: 0,
        unresolvedConflicts: 0,
        nearDuplicateTopics: 0,
        pendingDreamTurns: 0,
        activeProjects: 1,
      },
    },
  })
  t.after(() => calmSrv.close())
  const calmRes = await rawLoopbackRequest({
    port: calmSrv.port,
    reqPath: '/v1/resource-utilization/brief',
    headers: { host: `127.0.0.1:${calmSrv.port}`, origin: 'chrome://browser', 'sec-fetch-site': 'none' },
  })
  assert.equal(calmRes.status, 200)
  const calmChecked = validateVisualBrief(calmRes.json.brief, { now: NOW_MS })
  assert.equal(calmChecked.ok, true)
  assert.deepEqual(calmChecked.warnings, [])
  assert.equal(calmChecked.brief.blocks.length, 4)
  assert.equal(calmChecked.brief.blocks.find(b => b.type === 'actions'), undefined)
})

test('codex-bridge-server.mjs wires GET /v1/resource-utilization and GET /v1/resource-utilization/brief behind loopback guard without altering /system/resources', () => {
  const source = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(source, /import \{ createResourceUtilizationHttpHandler \} from '\.\/resource-utilization\.mjs'/)
  assert.match(source, /GET \/v1\/resource-utilization\/brief/)
  assert.match(source, /const handleResourceUtilizationHttp = createResourceUtilizationHttpHandler\(\{/)
  assert.match(source, /guard:\s*guardBridgeRequest/)
  assert.match(source, /if \(req\.method === 'GET' && route === '\/system\/resources'\) \{/)
  assert.match(source, /if \(await handleResourceUtilizationHttp\(req, res, url\)\) return/)

  const sysIdx = source.indexOf("if (req.method === 'GET' && route === '/system/resources')")
  const utilIdx = source.indexOf('if (await handleResourceUtilizationHttp(req, res, url)) return')
  assert.ok(sysIdx > 0 && utilIdx > sysIdx, 'resource-utilization route must be mounted after /system/resources')
})

test('opt-in GET /ontology/graph?includeResources=1 wires live bridge telemetry + quotas into Ontology graph without SQLite mutation or PII leak', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-ortl-bridge-'))
  const store = openOntologyStore({ dbPath: path.join(tmpDir, 'ontology.sqlite') })
  const baseGraph = buildSyntheticOntologyGraph()
  store.importGraph(baseGraph)

  const monitor = makeSyntheticMonitor({ cpuPct: 14, memUsedRatio: 0.38, diskFreeGb: 76 })
  await monitor.sample()

  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const codexResetMs = NOW_MS + 18 * HOUR_MS
  const claudeResetMs = NOW_MS + 24 * HOUR_MS

  const readResourceNodes = async () => {
    const sample = await monitor.sample()
    const telemetry = extractBridgeTelemetry({ sample, activeWorkers: 1, userForegroundActive: false })
    const quotas = extractBridgeQuotas({
      codexAuth: {
        isLoggedIn: true,
        authMode: 'chatgpt',
        accountEmail: 'synthetic-owner@example.test',
        accountId: 'acct-secret-ortl',
        rateLimits: {
          secondary: { usedPercent: 20, windowMinutes: 7 * 24 * 60, resetsAt: codexResetMs },
          reachedType: null,
          usageAllowed: true,
          observedAt: NOW_MS,
        },
      },
      claudeEngine: {
        auth: { authMethod: 'claudeai', email: 'claude-private@example.test' },
        usage: {
          windows: [{ window: 'weekly', usedPercent: 30, windowMinutes: 7 * 24 * 60, resetsAt: claudeResetMs }],
          creditsRequired: false,
          billing: null,
        },
      },
    })
    return buildOntologyResourceNodes({ telemetry, quotas, nowMs: NOW_MS }).nodes
  }

  let port = 0
  let handleOntology = null
  const server = createServer(async (req, res) => {
    if (!guardBridgeRequest(req, port)) {
      sendJson(res, 403, { error: 'Loopback origin required' })
      return
    }
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (await handleOntology(req, res, url)) return
    sendJson(res, 404, { error: 'Not found' })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
  handleOntology = createOntologyHttpHandler({
    binding,
    store,
    runtime: inspectSqliteRuntime(),
    port,
    readResourceNodes,
  })

  t.after(async () => {
    monitor.close()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    store.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  const headers = {
    host: `127.0.0.1:${port}`,
    'x-egdesk-ontology-profile': binding.profileId,
    'x-egdesk-ontology-token': binding.token,
  }

  // 1. Default GET /ontology/graph omits ephemeral resource nodes
  const defaultRes = await rawLoopbackRequest({ port, reqPath: '/ontology/graph', headers })
  assert.equal(defaultRes.status, 200)
  assert.equal(defaultRes.json.nodes.some(n => n.ephemeralResourceProjection === true), false)
  assert.equal(defaultRes.json.nodes.length, baseGraph.nodes.length)

  // 2. Opt-in GET /ontology/graph?includeResources=1 projects machine + quota timelines
  const projectedRes = await rawLoopbackRequest({ port, reqPath: '/ontology/graph?includeResources=1', headers })
  assert.equal(projectedRes.status, 200)
  assert.ok(projectedRes.json.nodes.some(n => n.id === 'resource:local-machine' && n.ephemeralResourceProjection === true))
  assert.ok(projectedRes.json.nodes.some(n => n.id === 'resource:quota:codex-weekly' && n.ephemeralResourceProjection === true))
  assert.ok(projectedRes.json.nodes.some(n => n.id === 'fact:resource:quota:codex-weekly:reset' && n.timeSlice === 'future' && n.at === new Date(codexResetMs).toISOString()))
  assert.ok(projectedRes.json.nodes.some(n => n.id === 'fact:resource:quota:claude-weekly:reset' && n.timeSlice === 'future' && n.at === new Date(claudeResetMs).toISOString()))

  // 3. Zero PII/account credentials leaked in projected payload
  assert.equal(projectedRes.text.includes('synthetic-owner@example.test'), false)
  assert.equal(projectedRes.text.includes('claude-private@example.test'), false)
  assert.equal(projectedRes.text.includes('acct-secret-ortl'), false)

  // 4. SQLite store remains 100% unmutated
  const persistedAfter = store.readGraph()
  assert.equal(persistedAfter.nodes.length, baseGraph.nodes.length)
  assert.equal(persistedAfter.nodes.some(n => n.ephemeralResourceProjection === true), false)

  // 5. Projected HTTP graph renders cleanly in buildOntologyWorldLoopModel with future reset timeline
  const loopModel = buildOntologyWorldLoopModel(projectedRes.json, {
    subjectId: 'resource:quota:codex-weekly',
    nowMs: NOW_MS,
  })
  assert.equal(loopModel.focusedTopic?.id, 'resource:quota:codex-weekly')
  const futureSlice = loopModel.focusedTopic.slices.find(s => s.slice === 'future')
  assert.ok(futureSlice && futureSlice.entries.some(e => e.factId === 'fact:resource:quota:codex-weekly:reset'))

  // 6. Verify codex-bridge-server.mjs wires readResourceNodes into createOntologyHttpHandler
  const bridgeSource = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridgeSource, /readResourceNodes:\s*readLiveOntologyResourceNodes/)
})

test('Phase R5 bridge: macOS vm_stat active memory basis prevents false 0.98 pegging and falls back safely to os-freemem', async t => {
  const highCacheMonitor = makeSyntheticMonitor({ cpuPct: 12, memUsedRatio: 0.985, diskFreeGb: 75 })
  await highCacheMonitor.sample()

  const darwinSample = parseDarwinVmStat(
    [
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
      'Pages free: 15000.',
      'Pages active: 200000.',
      'Pages inactive: 480000.',
      'Pages wired down: 150000.',
      'Pages purgeable: 10000.',
      'Pages occupied by compressor: 140000.',
    ].join('\n'),
    16 * GIB
  )

  const darwinSrv = await startLoopbackBridgeTestServer({
    monitor: highCacheMonitor,
    handlerOptions: {
      sampleDarwinMemory: () => darwinSample,
    },
  })
  t.after(() => darwinSrv.close())

  const okRes = await rawLoopbackRequest({
    port: darwinSrv.port,
    headers: { host: `127.0.0.1:${darwinSrv.port}` },
  })
  assert.equal(okRes.status, 200)
  assert.equal(okRes.json.telemetry.memBasis, 'macos-vm-stat-active')
  assert.ok(okRes.json.telemetry.memUsedRatio < 0.5, `expected active mem ratio < 0.5, got ${okRes.json.telemetry.memUsedRatio}`)
  assert.ok(okRes.json.evaluation.physicalLoad < 0.2, `healthy macOS host must not peg physicalLoad=1.0, got ${okRes.json.evaluation.physicalLoad}`)
  assert.equal(okRes.json.evaluation.shouldPauseBackground, false)

  // Fallback when sampleDarwinMemory returns null / throws -> os-freemem basis
  const fallbackMonitor = makeSyntheticMonitor({ cpuPct: 12, memUsedRatio: 0.42, diskFreeGb: 75 })
  await fallbackMonitor.sample()
  const fallbackSrv = await startLoopbackBridgeTestServer({
    monitor: fallbackMonitor,
    handlerOptions: {
      sampleDarwinMemory: () => { throw new Error('vm_stat unavailable') },
    },
  })
  t.after(() => fallbackSrv.close())

  const fbRes = await rawLoopbackRequest({
    port: fallbackSrv.port,
    headers: { host: `127.0.0.1:${fallbackSrv.port}` },
  })
  assert.equal(fbRes.status, 200)
  assert.equal(fbRes.json.telemetry.memBasis, 'os-freemem')
  assert.equal(fbRes.json.telemetry.memUsedRatio, 0.42)
})

test('Phase R5 bridge: loopback-guarded GET/POST/DELETE /v1/resource-utilization/quotas persists 0600 windows and evaluates live posture', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-r5-bridge-quotas-'))
  const quotaStore = createLocalQuotaWindowStore({ dataDir: tmpDir, now: () => NOW_MS })
  const monitor = makeSyntheticMonitor({ cpuPct: 10, memUsedRatio: 0.35, diskFreeGb: 90 })
  await monitor.sample()

  const srv = await startLoopbackBridgeTestServer({
    monitor,
    handlerOptions: {
      quotaStore,
      getCodexAuth: () => ({
        isLoggedIn: true,
        authMode: 'chatgpt',
        rateLimits: {
          secondary: { usedPercent: 30, windowMinutes: 7 * 24 * 60, resetsAt: NOW_MS + 3 * DAY_MS },
          observedAt: NOW_MS - 30_000,
        },
      }),
      backlogOverride: {
        activeGoals: 2,
        openQuestions: 2,
        unresolvedConflicts: 1,
        nearDuplicateTopics: 1,
        pendingDreamTurns: 2,
        activeProjects: 1,
      },
    },
  })
  t.after(async () => {
    await srv.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  // 1. Auth guard enforced on all quota routes
  const badOrigin = await rawLoopbackRequest({
    port: srv.port,
    method: 'POST',
    reqPath: '/v1/resource-utilization/quotas',
    headers: { host: `127.0.0.1:${srv.port}`, origin: 'https://evil.example' },
    body: { provider: 'claude', window: 'weekly', remainingPct: 80, resetAt: NOW_MS + 10 * HOUR_MS },
  })
  assert.equal(badOrigin.status, 403)

  const badDeleteOrigin = await rawLoopbackRequest({
    port: srv.port,
    method: 'DELETE',
    reqPath: '/v1/resource-utilization/quotas/claude-weekly',
    headers: { host: `127.0.0.1:${srv.port}`, origin: 'https://evil.example' },
  })
  assert.equal(badDeleteOrigin.status, 403)

  // 2. Method guards
  const badCollectionMethod = await rawLoopbackRequest({
    port: srv.port,
    method: 'PUT',
    reqPath: '/v1/resource-utilization/quotas',
    headers: { host: `127.0.0.1:${srv.port}` },
  })
  assert.equal(badCollectionMethod.status, 405)

  const badItemMethod = await rawLoopbackRequest({
    port: srv.port,
    method: 'POST',
    reqPath: '/v1/resource-utilization/quotas/claude-weekly',
    headers: { host: `127.0.0.1:${srv.port}` },
  })
  assert.equal(badItemMethod.status, 405)

  // 3. Initial GET returns empty local quotas + live codex quota in mergedQuotas
  const getEmpty = await rawLoopbackRequest({
    port: srv.port,
    reqPath: '/v1/resource-utilization/quotas',
    headers: { host: `127.0.0.1:${srv.port}` },
  })
  assert.equal(getEmpty.status, 200)
  assert.deepEqual(getEmpty.json.quotas, [])
  assert.equal(getEmpty.json.mergedQuotas.length, 1)
  assert.equal(getEmpty.json.mergedQuotas[0].engineId, 'codex-weekly')

  // 4. POST rejects invalid/secret payload cleanly with 400
  const badPayload = await rawLoopbackRequest({
    port: srv.port,
    method: 'POST',
    reqPath: '/v1/resource-utilization/quotas',
    headers: { host: `127.0.0.1:${srv.port}` },
    body: { provider: 'claude', remainingPct: 80, secretToken: 'nope' },
  })
  assert.equal(badPayload.status, 400)
  assert.equal(badPayload.json.code, 'INVALID_QUOTA_WINDOW')

  // 5. POST valid expiring Claude + Antigravity + Codex (same key as fresh live Codex) windows
  const postRes = await rawLoopbackRequest({
    port: srv.port,
    method: 'POST',
    reqPath: '/v1/resource-utilization/quotas',
    headers: { host: `127.0.0.1:${srv.port}` },
    body: {
      quotas: [
        {
          provider: 'claude',
          window: 'weekly',
          label: 'Claude 주간 한도',
          remainingPct: 82,
          resetAt: new Date(NOW_MS + 12 * HOUR_MS).toISOString(),
          isExpiring: true,
        },
        {
          provider: 'antigravity',
          window: 'daily',
          remainingPct: 75,
          resetAt: NOW_MS + 4 * HOUR_MS,
          isExpiring: true,
        },
        {
          provider: 'codex',
          window: 'weekly',
          remainingPct: 95,
          resetAt: NOW_MS + 10 * HOUR_MS,
          isExpiring: true,
        },
      ],
    },
  })
  assert.equal(postRes.status, 200)
  assert.equal(postRes.json.ok, true)
  assert.equal(postRes.json.quotas.length, 3)
  assert.equal(statSync(quotaStore.filePath).mode & 0o777, 0o600)

  // Live fresh Codex takes precedence over local codex-weekly, while Claude & Antigravity merge in!
  const codexMerged = postRes.json.mergedQuotas.filter(q => q.provider === 'codex' && q.window === 'weekly')
  assert.equal(codexMerged.length, 1)
  assert.equal(codexMerged[0].source, 'live')
  assert.equal(codexMerged[0].usedRatio, 0.3)
  assert.ok(postRes.json.mergedQuotas.some(q => q.engineId === 'claude-weekly' && q.source === 'local-user'))
  assert.ok(postRes.json.mergedQuotas.some(q => q.engineId === 'antigravity-daily' && q.source === 'local-user'))
  assert.ok(postRes.json.evaluation.expiryPressure >= 0.8, `expected live elevated expiryPressure, got ${postRes.json.evaluation.expiryPressure}`)
  assert.ok(postRes.json.evaluation.initiative >= 0.65)

  // 6. GET /v1/resource-utilization reflects the persisted local windows immediately
  const liveGet = await rawLoopbackRequest({
    port: srv.port,
    reqPath: '/v1/resource-utilization',
    headers: { host: `127.0.0.1:${srv.port}` },
  })
  assert.equal(liveGet.status, 200)
  assert.ok(liveGet.json.evaluation.expiryPressure >= 0.8)
  assert.ok(liveGet.json.ontologyResourceNodes.some(n => n.id === 'resource:quota:claude-weekly'))
  assert.ok(liveGet.json.ontologyResourceNodes.some(n => n.id === 'resource:quota:antigravity-daily'))

  // 7. DELETE /v1/resource-utilization/quotas/:id removes window and re-evaluates posture
  const del1 = await rawLoopbackRequest({
    port: srv.port,
    method: 'DELETE',
    reqPath: '/v1/resource-utilization/quotas/claude-weekly',
    headers: { host: `127.0.0.1:${srv.port}` },
  })
  assert.equal(del1.status, 200)
  assert.equal(del1.json.deleted, true)
  assert.equal(del1.json.quotas.length, 2)
  assert.equal(del1.json.quotas.some(q => q.id === 'claude-weekly'), false)

  // Deleting again returns 404
  const delAgain = await rawLoopbackRequest({
    port: srv.port,
    method: 'DELETE',
    reqPath: '/v1/resource-utilization/quotas/claude-weekly',
    headers: { host: `127.0.0.1:${srv.port}` },
  })
  assert.equal(delAgain.status, 404)
  assert.equal(delAgain.json.code, 'QUOTA_WINDOW_NOT_FOUND')

  // 8. Verify codex-bridge-server.mjs wires Phase R5 cleanly without disturbing pinned CORS methods
  const bridgeSource = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridgeSource, /sampleDarwinActiveMemoryRatio/)
  assert.match(bridgeSource, /createLocalQuotaWindowStore/)
  assert.match(bridgeSource, /const readLiveResourceTelemetry = async \(\) =>/)
  assert.match(bridgeSource, /quotaStore:\s*localQuotaWindowStore/)
  assert.match(bridgeSource, /'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS'/)
})
