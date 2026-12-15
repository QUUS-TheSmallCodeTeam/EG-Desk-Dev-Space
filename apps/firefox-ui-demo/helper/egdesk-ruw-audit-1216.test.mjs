// 임시 이름(승인 대기): Round 2026-12-16 Resource Utilization & Wiki Audit regression tests.
// Pure-Node suite (no Firefox/Gecko, no live bridge). Every test reproduces a confirmed defect
// on unpatched 8496ca8f and verifies the patched fix without weakening existing contracts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import {
  buildOntologyResourceNodes,
  buildResourceUtilizationBrief,
  buildSurplusSandboxLintPlan,
  classifyEmpiricalCaseSignals,
  createLocalQuotaWindowStore,
  createResourceUtilizationHttpHandler,
  evaluateResourceUtilization,
  extractBridgeQuotas,
  extractBridgeTelemetry,
  projectResourceNodesIntoOntologyGraph,
  sampleDarwinActiveMemoryRatio,
} from './resource-utilization.mjs'
import { openAgentWikiStore } from './egdesk-wiki-adapter.mjs'
import {
  buildWiki,
  clockLine,
  reconstructMemory,
  settleBefore,
  settleBy,
} from './egdesk-wiki-reconstruction.mjs'
import {
  containsTechnicalSecret,
  createAgentWikiHttpHandler,
  createAgentWikiRuntime,
} from './agent-wiki-runtime.mjs'

const NOW_MS = Date.UTC(2026, 11, 16, 1, 0, 0)
const HOUR_MS = 60 * 60 * 1000

function makePrivateTmpDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.chmodSync(dir, 0o700)
  return dir
}

test('RU-1a: createLocalQuotaWindowStore rejects control/NUL bytes in timestamps, ignores >256KB corrupt store files, and extractBridgeTelemetry omits memBasis on invalid memory', () => {
  const dir = makePrivateTmpDir('egdesk-ruw-ru1a-')
  try {
    const store = createLocalQuotaWindowStore({ dataDir: dir, now: () => NOW_MS })
    assert.throws(
      () => store.upsert({ provider: 'claude', window: 'weekly', remainingPct: 60, resetsAt: '2026-12-31T00:00:00Z\x00' }),
      err => err?.code === 'INVALID_QUOTA_WINDOW',
      'NUL byte in resetsAt must be rejected'
    )
    assert.throws(
      () => store.upsert({ provider: 'claude', window: 'weekly', label: 'alice@example.com', remainingPct: 60 }),
      err => err?.code === 'INVALID_QUOTA_WINDOW'
    )
    assert.throws(
      () => store.upsert({ provider: 'codex', window: 'weekly', label: 'a@b.co', remainingPct: 50 }),
      err => err?.code === 'INVALID_QUOTA_WINDOW'
    )
    assert.deepEqual(store.list(), [])

    // Oversized (>256KB) file on disk must be ignored instead of parsed into memory
    const bigPayload = JSON.stringify({
      version: 1,
      quotas: [{
        id: 'claude-weekly',
        provider: 'claude',
        window: 'weekly',
        label: 'Claude',
        usedRatio: 0.2,
      }],
      pad: 'x'.repeat(300 * 1024),
    })
    fs.writeFileSync(store.filePath, bigPayload, { mode: 0o600 })
    assert.deepEqual(store.list(), [], 'corrupt >256KB quota store file must not be loaded')

    // Invalid memory readings must not emit a fabricated memBasis
    const badMem = extractBridgeTelemetry({
      sample: {
        cpu: { status: 'ok', percent: 15 },
        memory: { status: 'ok', totalBytes: 0, usedBytes: -1, percent: NaN },
        disk: { status: 'ok', totalBytes: 100e9, usedBytes: 20e9 },
      },
    })
    assert.equal(badMem.memBasis, undefined, 'invalid memory sample must not tag memBasis')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('RU-1b: email scanner runs in linear time (no quadratic ReDoS) and strips email PII from bridge quotas and brief', { timeout: 5000 }, () => {
  const adversarialLabels = [
    'a'.repeat(35000),
    `a@${'a.'.repeat(17500)}!`,
  ]
  for (const label of adversarialLabels) {
    const t0 = performance.now()
    const projected = projectResourceNodesIntoOntologyGraph(
      { nodes: [], edges: [] },
      [{
        id: 'resource:quota:claude-weekly',
        resourceKind: 'perishable_resetting',
        engineId: 'claude-weekly',
        label,
        capacity: { usedRatio: 0.25, remainingRatio: 0.75 },
      }]
    )
    const elapsedMs = performance.now() - t0
    assert.ok(elapsedMs < 150, `expected linear-time label sanitization (<150ms), took ${elapsedMs.toFixed(1)}ms`)
    assert.ok(projected.nodes.length >= 1)
  }

  const quotas = extractBridgeQuotas({
    extraQuotas: [{
      engineId: 'claude-weekly',
      label: 'Team owner@secret-corp.example weekly',
      usedRatio: 0.2,
      resetsAtMs: NOW_MS + 12 * HOUR_MS,
      perishable: true,
    }],
    nowMs: NOW_MS,
  })
  assert.equal(quotas.length, 1)
  assert.equal(quotas[0].label.includes('owner@secret-corp.example'), false)

  const brief = buildResourceUtilizationBrief({
    telemetry: { cpuPct: 10, memUsedRatio: 0.3, diskFreeGb: 80, batteryPct: 100, onAcPower: true },
    quotas: [{
      engineId: 'claude-weekly',
      label: 'Contact leak@example.org quota',
      usedRatio: 0.2,
      resetsAtMs: NOW_MS + 12 * HOUR_MS,
      perishable: true,
    }],
    nowMs: NOW_MS,
  })
  assert.equal(JSON.stringify(brief).includes('leak@example.org'), false)
})

test('RU-2: out-of-range finite epoch timestamps (> 8.64e15) never throw RangeError across utilization APIs', async () => {
  const huge = 1e20
  const hugeNeg = -1e20

  const ev = evaluateResourceUtilization({
    telemetry: { cpuPct: 10, memUsedRatio: 0.3, diskFreeGb: 80 },
    quotas: [{ engineId: 'codex-weekly', usedRatio: 0.2, perishable: true, resetsAtMs: huge, windowStartMs: hugeNeg }],
    nowMs: huge,
  })
  assert.equal(Number.isFinite(Date.parse(ev.evaluatedAt)), true)
  assert.equal(ev.breakdown.quotas[0].resetsAt, null)

  const proj = buildOntologyResourceNodes({
    telemetry: { cpuPct: 10, memUsedRatio: 0.3, diskFreeGb: 80 },
    quotas: [{ engineId: 'codex-weekly', usedRatio: 0.2, perishable: true, resetsAtMs: huge, windowStartMs: hugeNeg }],
    nowMs: huge,
  })
  assert.equal(Number.isFinite(Date.parse(proj.evaluatedAt)), true)
  assert.equal(proj.nodes[1].capacity.resetsAt, null)
  assert.equal(proj.nodes[1].capacity.windowStartAt, null)

  const extracted = extractBridgeQuotas({
    codexAuth: {
      isLoggedIn: true,
      rateLimits: {
        primary: { usedPercent: 20, resetsAt: huge, windowMinutes: 300 },
      },
    },
    extraQuotas: [{ engineId: 'q1', usedRatio: 0.1, perishable: true, resetsAtMs: huge }],
    nowMs: huge,
  })
  assert.equal(extracted.every(q => q.resetsAtMs === undefined), true)

  const brief = buildResourceUtilizationBrief({
    telemetry: { cpuPct: 10, memUsedRatio: 0.3, diskFreeGb: 80 },
    quotas: [{ engineId: 'q1', usedRatio: 0.1, perishable: true, resetsAtMs: huge }],
    nowMs: huge,
  })
  assert.equal(brief.version, 2)

  const classified = classifyEmpiricalCaseSignals({ categories: ['expiring_surplus_or_delegation'] }, { nowMs: NaN })
  assert.equal(Number.isFinite(classified.evaluationInput.quotas[0].resetsAtMs), true)

  const sent = []
  const handler = createResourceUtilizationHttpHandler({
    port: 39218,
    guard: () => true,
    send: (_res, status, payload) => sent.push({ status, payload }),
    now: () => huge,
    readTelemetry: () => ({ cpuPct: 10, memUsedRatio: 0.3, diskFreeGb: 80 }),
  })
  await handler({ method: 'GET' }, {}, new URL('http://127.0.0.1:39218/v1/resource-utilization'))
  assert.equal(sent[0].status, 200)
  assert.equal(Number.isFinite(Date.parse(sent[0].payload.sampledAt)), true)
})

test('RU-3a: createLocalQuotaWindowStore upsert removes conflicting id and provider:window records atomically', () => {
  const dir = makePrivateTmpDir('egdesk-ruw-ru3a-')
  try {
    const store = createLocalQuotaWindowStore({ dataDir: dir, now: () => NOW_MS })
    store.upsert([
      { id: 'custom-a', provider: 'claude', window: 'weekly', remainingPct: 80 },
      { id: 'custom-b', provider: 'codex', window: 'weekly', remainingPct: 60 },
    ])
    // Incoming matches record 0 by provider:window (claude:weekly) AND record 1 by id (custom-b).
    const res = store.upsert({ id: 'custom-b', provider: 'claude', window: 'weekly', remainingPct: 40 })
    assert.equal(res.quotas.length, 1, 'conflicting duplicate id record must not survive in-memory')
    assert.equal(res.quotas[0].id, 'custom-b')
    assert.equal(res.quotas[0].provider, 'claude')
    const reloaded = store.list()
    assert.equal(reloaded.length, 1, 'reloaded store must match returned quotas')
    assert.equal(reloaded[0].id, 'custom-b')
    assert.equal(reloaded[0].provider, 'claude')
    assert.equal(reloaded[0].remainingPct, 40)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('RU-3b: createLocalQuotaWindowStore preserves 4-decimal usedRatio precision and valid derived windowStartMs across reload', () => {
  const dir = makePrivateTmpDir('egdesk-ruw-ru3b-')
  try {
    const store = createLocalQuotaWindowStore({ dataDir: dir, now: () => NOW_MS })
    const saved = store.upsert([
      { provider: 'claude', window: 'weekly', usedRatio: 0.3333, resetsAtMs: 1e11, windowMinutes: 525600 },
      { provider: 'codex', window: 'weekly', usedRatio: 0.0004 },
    ])
    assert.equal(saved.quotas.length, 2)
    assert.equal(saved.quotas[0].usedRatio, 0.3333)
    assert.equal(saved.quotas[1].usedRatio, 0.0004)

    const reloaded = store.list()
    assert.equal(reloaded.length, 2, 'record near 1e11 reset boundary must not be dropped on reload')
    assert.equal(reloaded[0].usedRatio, 0.3333, '4-decimal usedRatio must not degrade through 1-decimal remainingPct')
    assert.equal(reloaded[1].usedRatio, 0.0004, 'small non-zero usedRatio must not round down to 0 on reload')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('RU-4: createResourceUtilizationHttpHandler fails safely when getWikiHealth throws synchronously', async () => {
  const sent = []
  const handler = createResourceUtilizationHttpHandler({
    port: 39218,
    guard: () => true,
    send: (_res, status, payload) => sent.push({ status, payload }),
    readTelemetry: () => ({ cpuPct: 12, memUsedRatio: 0.35, diskFreeGb: 70 }),
    getWikiHealth: () => { throw new Error('sync wiki health failure') },
    now: () => NOW_MS,
  })
  const handled = await handler({ method: 'GET' }, {}, new URL('http://127.0.0.1:39218/v1/resource-utilization'))
  assert.equal(handled, true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].status, 200)
  assert.equal(sent[0].payload.ok, true)
  assert.equal(sent[0].payload.surplusSandboxPlan.wikiSummary, null)
})

test('RU-5: sampleDarwinActiveMemoryRatio({ resetCache: true }) clears stale cache even if the refresh probe fails', () => {
  const validOutput = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free: 1000.',
    'Pages active: 2000.',
    'Pages inactive: 500.',
    'Pages speculative: 100.',
    'Pages wired down: 1000.',
    'Pages purgeable: 200.',
    'Pages occupied by compressor: 200.',
  ].join('\n')
  let shouldFail = false
  const execMock = () => {
    if (shouldFail) throw new Error('vm_stat failed')
    return validOutput
  }
  const totalBytes = 16 * 1024 * 1024 * 1024
  let clockMs = NOW_MS

  const first = sampleDarwinActiveMemoryRatio({
    execFileSyncImpl: execMock,
    totalBytes,
    cacheMs: 5000,
    platform: 'darwin',
    now: () => clockMs,
  })
  assert.ok(first && first.cached === false)

  shouldFail = true
  clockMs += 100
  const failedReset = sampleDarwinActiveMemoryRatio({
    execFileSyncImpl: execMock,
    totalBytes,
    cacheMs: 5000,
    platform: 'darwin',
    now: () => clockMs,
    resetCache: true,
  })
  assert.equal(failedReset, null)

  clockMs += 100
  const afterFailedReset = sampleDarwinActiveMemoryRatio({
    execFileSyncImpl: execMock,
    totalBytes,
    cacheMs: 5000,
    platform: 'darwin',
    now: () => clockMs,
    resetCache: false,
  })
  assert.equal(afterFailedReset, null, 'stale cache entry must not survive resetCache: true when probe fails')
})

test('RU-6: buildResourceUtilizationBrief and buildSurplusSandboxLintPlan handle id-less quota nodes and non-finite wikiSummary cleanly', () => {
  const brief = buildResourceUtilizationBrief({
    telemetry: { cpuPct: 12, memUsedRatio: 0.3, diskFreeGb: 70 },
    ontologyResourceNodes: [{
      resourceKind: 'perishable_resetting',
      label: 'Id-less Node',
      capacity: { usedRatio: 0.25, remainingRatio: 0.75 },
    }],
    surplusSandboxPlan: {
      eligible: true,
      wikiSummary: { expiredCount: NaN, staleRefsCount: undefined },
    },
    nowMs: NOW_MS,
  })
  const serialized = JSON.stringify(brief)
  assert.equal(serialized.includes('NaN'), false)
  assert.equal(serialized.includes('undefined'), false)

  const plan = buildSurplusSandboxLintPlan({
    evaluation: {
      physicalLoad: 0.1,
      expiryPressure: 0.7,
      depletionRisk: 0.1,
      backlogValue: 0.5,
      shouldPauseBackground: false,
    },
    wikiHealth: {
      aclEpoch: Infinity,
      quarantinedCount: Infinity,
      health: { expired: { count: 1 } },
    },
  })
  assert.equal(plan.wikiSummary.aclEpoch, 1)
  assert.equal(plan.wikiSummary.quarantinedCount, 0)
})

test('EW-1: openAgentWikiStore rejects symlinked SQLite -wal and -shm sidecar files', () => {
  const dir = makePrivateTmpDir('egdesk-ruw-ew1-')
  try {
    const decoy = path.join(dir, 'outside-target.txt')
    fs.writeFileSync(decoy, 'KEEP_ME_SAFE', { mode: 0o600 })

    const dbWalTest = path.join(dir, 'wiki-wal.sqlite')
    fs.symlinkSync(decoy, `${dbWalTest}-wal`)
    assert.throws(
      () => openAgentWikiStore({ dbPath: dbWalTest, agentId: 'agent-a' }),
      err => err?.code === 'AGENT_WIKI_INVALID_PATH',
      'symlinked -wal sidecar must be rejected before SQLite opens DB'
    )
    assert.equal(fs.readFileSync(decoy, 'utf8'), 'KEEP_ME_SAFE')

    const dbShmTest = path.join(dir, 'wiki-shm.sqlite')
    fs.symlinkSync(decoy, `${dbShmTest}-shm`)
    assert.throws(
      () => openAgentWikiStore({ dbPath: dbShmTest, agentId: 'agent-a' }),
      err => err?.code === 'AGENT_WIKI_INVALID_PATH',
      'symlinked -shm sidecar must be rejected before SQLite opens DB'
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('EW-2: openAgentWikiStore matches Korean NFC/NFD titles and bodies identically and respects state: archived with title', () => {
  const dir = makePrivateTmpDir('egdesk-ruw-ew2-')
  const store = openAgentWikiStore({ dbPath: path.join(dir, 'wiki.sqlite'), agentId: 'agent-kr' })
  try {
    const nfcTitle = '배포 계획'
    const nfdTitle = nfcTitle.normalize('NFD')
    const nfcBody = '최종 점검 완료 보고서'
    const nfdBody = nfcBody.normalize('NFD')
    assert.notEqual(nfcTitle, nfdTitle, 'sanity: Korean NFC and NFD code units differ')

    store.putPage({ id: 'page/kr-nfd', title: nfdTitle, body: nfdBody })
    store.putPage({ id: 'page/kr-arch', title: '아카이브 문서', body: '보관 본문', state: 'archived' })
    store.registerEvent({
      eventId: 'evt/kr-nfd',
      title: '회의록 정리'.normalize('NFD'),
      summary: '일정 확정'.normalize('NFD'),
      body: '다음 주 화요일'.normalize('NFD'),
    })

    assert.equal(store.findByTitle(nfcTitle).length, 1, 'NFC findByTitle must match NFD-stored page')
    assert.equal(store.queryPages({ title: nfcTitle }).count, 1, 'NFC queryPages title must match NFD-stored page')
    assert.equal(store.queryPages({ text: '점검 완료' }).count, 1, 'NFC queryPages text must match NFD-stored body')
    assert.equal(store.queryEvents({ text: '회의록' }).count, 1, 'NFC queryEvents text must match NFD-stored event')
    assert.equal(store.queryEvents({ text: '화요일'.normalize('NFD') }).count, 1)

    const archivedMatch = store.listPages({ state: 'archived', title: '아카이브 문서' })
    assert.equal(archivedMatch.length, 1, 'listPages({ state: archived, title }) must return archived matches')
    assert.equal(archivedMatch[0].id, 'page/kr-arch')
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('EW-3: openAgentWikiStore safely hydrates corrupt JSON columns (null / malformed links, payload, provenance)', () => {
  const dir = makePrivateTmpDir('egdesk-ruw-ew3-')
  const dbPath = path.join(dir, 'corrupt-json.sqlite')
  const store = openAgentWikiStore({ dbPath, agentId: 'agent-c' })
  try {
    store.putPage({ id: 'page/p1', title: 'Page 1', body: 'Body 1', sourceRef: 'file:a.md' })
    store.registerEvent({ eventId: 'evt/e1', title: 'Event 1', summary: 'Sum 1', body: 'Evt body' })

    const rawDb = new DatabaseSync(dbPath)
    try {
      rawDb.exec("UPDATE agent_wiki_pages SET links_json = 'null', provenance_json = 'null' WHERE id = 'page/p1'")
      rawDb.exec("UPDATE agent_wiki_events SET page_links_json = '[null, 42]', payload_json = 'null', provenance_json = '123' WHERE event_id = 'evt/e1'")
    } finally {
      rawDb.close()
    }

    const page = store.getPage('page/p1')
    assert.deepEqual(page.links, [])
    assert.deepEqual(page.provenance, { kind: 'agent_note' })

    const health = store.auditWikiHealth()
    assert.equal(health.readOnly, true)

    const inspectedPage = store.inspectWikiEntry({ pageId: 'page/p1' })
    assert.equal(inspectedPage.id, 'page/p1')

    const inspectedEvt = store.inspectWikiEntry({ eventId: 'evt/e1' })
    assert.equal(inspectedEvt.id, 'evt/e1')
    assert.deepEqual(inspectedEvt.meta.pageLinks, [])
    assert.deepEqual(inspectedEvt.meta.payload, {})

    assert.deepEqual(store.listEvents({ pageId: 'page/p1' }), [])
    assert.equal(store.queryEvents({ text: 'Evt body' }).count, 1)
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('EW-4: openAgentWikiStore enforces upper-mode link boundary, NUL/control guards, epoch bounds, and getOrgShareFlags validation', () => {
  const dir = makePrivateTmpDir('egdesk-ruw-ew4-')
  const store = openAgentWikiStore({ dbPath: path.join(dir, 'bounds.sqlite'), agentId: 'agent-b' })
  try {
    assert.throws(
      () => store.putPage({
        id: 'page/p1',
        title: 'Title',
        body: 'Body',
        links: [{ type: 'refers_to', to: 'speech/msg-1' }],
      }),
      err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN',
      'putPage must reject upper-mode links just like registerEvent'
    )

    assert.throws(
      () => store.putPage({ id: 'page/nul', title: 'Bad\0Title', body: 'Body' }),
      err => err?.code === 'AGENT_WIKI_INVALID_INPUT',
      'putPage must reject NUL bytes in title'
    )

    assert.throws(
      () => store.putPage({ id: 'page/nul-ts', title: 'Title', body: 'Body', expiresAt: '2026-12-31T00:00:00Z\x00' }),
      err => err?.code === 'AGENT_WIKI_INVALID_INPUT',
      'expiresAt with NUL control byte must be rejected'
    )

    assert.throws(
      () => store.auditWikiHealth({ now: 1e20 }),
      err => err?.code === 'AGENT_WIKI_INVALID_INPUT',
      'out-of-range epoch ms must throw AGENT_WIKI_INVALID_INPUT rather than RangeError'
    )

    assert.throws(
      () => store.getOrgShareFlags('org-1', null),
      err => err?.code === 'AGENT_WIKI_INVALID_INPUT',
      'non-array getOrgShareFlags items must throw AGENT_WIKI_INVALID_INPUT rather than TypeError'
    )
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('EW-5: openAgentWikiStore atomic upsert WHERE guard blocks concurrent supersede-vs-putPage overwrite race', () => {
  const dir = makePrivateTmpDir('egdesk-ruw-ew5-')
  const dbPath = path.join(dir, 'race.sqlite')
  let triggerInterleavedSupersede = false
  const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-race', now: () => NOW_MS })
  const storeA = openAgentWikiStore({
    dbPath,
    agentId: 'agent-race',
    now: () => {
      if (triggerInterleavedSupersede) {
        triggerInterleavedSupersede = false
        // Fires AFTER storeA's pre-check SELECT and BEFORE storeA's UPSERT statement!
        storeB.supersedePage('page/race', { id: 'page/race-v2', body: 'Superseded replacement body' })
      }
      return NOW_MS + 1000
    },
  })
  try {
    storeB.putPage({ id: 'page/race', title: 'Race Page', body: 'Original v1 body', status: 'plan' })

    triggerInterleavedSupersede = true
    assert.throws(
      () => storeA.putPage({ id: 'page/race', title: 'Race Page', body: 'Stale overwrite body', status: 'done' }),
      err => err?.code === 'AGENT_WIKI_ALREADY_SUPERSEDED',
      'interleaved supersede must prevent putPage from overwriting superseded row'
    )

    const v1 = storeB.getPage('page/race')
    assert.equal(v1.status, 'superseded')
    assert.equal(v1.supersededBy, 'page/race-v2')
    assert.equal(v1.body, 'Original v1 body')
  } finally {
    storeA.close()
    storeB.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('WR-1: clockLine handles out-of-Date safe integers and buildWiki.patch validates atomically without partial mutation', () => {
  assert.equal(clockLine(Number.MAX_SAFE_INTEGER), 'Question clock: unknown.')
  assert.equal(clockLine(-Number.MAX_SAFE_INTEGER), 'Question clock: unknown.')

  const wiki = buildWiki([{
    id: 'page/a',
    title: 'Alpha',
    body: 'Alpha body text',
    revision: 'r1',
    provenance: { kind: 'document' },
    status: 'plan',
  }])

  assert.equal(wiki.patch('page/a', { status: 'done', revision: 'INVALID REVISION!' }), false)
  assert.equal(wiki.pages.get('page/a').status, 'plan', 'rejected patch must not partially mutate status')

  assert.equal(wiki.patch('page/a', { status: 'done', revision: 'r2', statusReadings: 'not-an-array' }), false)
  assert.equal(wiki.pages.get('page/a').status, 'plan', 'non-array statusReadings must fail without mutating status')
  assert.equal(wiki.pages.get('page/a').revision, 'r1', 'non-array statusReadings must fail without mutating revision')
})

test('WR-2: settleBefore/settleBy rejects NaN deadline immediately without spinning and clamps >32-bit timer delays', { timeout: 5000 }, async () => {
  let armCalls = 0
  let lastDelay = null
  const timers = new Set()
  const spyClock = {
    now: () => 1000,
    setTimer: (fn, ms) => {
      armCalls += 1
      lastDelay = ms
      if (armCalls > 5) return 0
      const id = setTimeout(fn, 1)
      timers.add(id)
      return id
    },
    clearTimer: id => {
      clearTimeout(id)
      timers.delete(id)
    },
  }

  let guardTimer
  try {
    const outcome = await Promise.race([
      settleBy(new Promise(() => {}), NaN, spyClock).then(() => 'resolved', err => err?.code ?? 'other-error'),
      new Promise(resolve => { guardTimer = setTimeout(() => resolve('spun-without-settling'), 200) }),
    ])
    assert.equal(outcome, 'timeout', 'NaN deadline must reject with timeout immediately instead of spinning')
    assert.equal(armCalls, 0, 'NaN deadline must reject immediately without arming a spinning timer')

    const result = await settleBefore(Promise.resolve('ok'), 1e12, spyClock)
    assert.equal(result, 'ok')
    assert.ok(lastDelay === null || lastDelay <= 0x7fffffff, `timer delay must be clamped to 32-bit int, got ${lastDelay}`)
  } finally {
    clearTimeout(guardTimer)
    for (const id of timers) clearTimeout(id)
  }
})

test('WR-3: reconstructMemory handles null expand-round decide() response gracefully and isolates delivered.pages', async () => {
  const wiki = buildWiki([
    {
      id: 'toString',
      title: 'Prototype-named page',
      body: 'Details about deployment alpha.',
      revision: 'r1',
      provenance: { kind: 'document' },
      links: [{ type: 'refers_to', to: 'page/b' }],
    },
    {
      id: 'page/b',
      title: 'Linked page',
      body: 'Linked details.',
      revision: 'r1',
      provenance: { kind: 'document' },
    },
  ])

  let callNum = 0
  const client = {
    async decide() {
      callNum += 1
      if (callNum === 1) {
        return {
          answers: { pg_0: { type: 'predicate', probability: 0.95 }, pg_1: { type: 'predicate', probability: 0.05 } },
          usage: { inputTokens: 10 },
        }
      }
      // Simulate malformed null response in expand round
      return null
    },
  }

  const res = await reconstructMemory({
    message: 'Check deployment alpha',
    wiki,
    client,
    delivered: { usable: true, pages: 'non-object-corrupt' },
  })
  assert.equal(res.status, 'ready')
  assert.equal(res.partial, true)
  assert.equal(res.reason, 'unreachable')
  assert.equal(Object.hasOwn(res.nextDelivered().pages, '0'), false, 'non-object delivered.pages must not pollute nextDelivered')
  assert.equal(Object.hasOwn(res.nextDelivered().pages, 'toString'), true)
})

test('AWR-1: agent-wiki-runtime blocks cyclic objects & Korean NFD secrets, matches Korean NFC/NFD index/lint, fixes correctPage summary:null & long pageId, and propagates HTTP 413 on /lint', async () => {
  // 1) Cyclic object must not stack-overflow containsTechnicalSecret
  const cyclic = { name: 'safe' }
  cyclic.self = cyclic
  assert.equal(containsTechnicalSecret(cyclic), false)

  // 2) Korean NFD password must still be detected by Philosophy #10 technical secret boundary
  const nfdPassword = '비밀번호: supersecret123'.normalize('NFD')
  assert.equal(containsTechnicalSecret(nfdPassword), true)

  const dir = makePrivateTmpDir('egdesk-ruw-awr1-')
  const rt = createAgentWikiRuntime({ dataDir: dir, now: () => NOW_MS })
  try {
    assert.throws(
      () => rt.putPage({ title: '메모', body: nfdPassword }),
      err => err?.code === 'SECRET_POLICY_VIOLATION',
      'NFD Korean password must be blocked from storage'
    )

    // 3) Korean NFC/NFD search in listIndex & duplicate detection in runSandboxLint
    const titleNfc = '주간 회의록'
    const titleNfd = titleNfc.normalize('NFD')
    rt.putPage({ id: 'page/kr-1', title: titleNfd, body: '첫 번째 기록' })
    rt.putPage({ id: 'page/kr-2', title: titleNfc, body: '두 번째 기록' })

    const idx = rt.listIndex({ query: titleNfc })
    assert.equal(idx.count, 2, 'NFC query must match both NFD and NFC Korean titles')

    const lint = rt.runSandboxLint()
    assert.equal(lint.summary.duplicateTitlesCount, 1, 'NFC and NFD identical Korean titles must be detected as duplicates')

    // 4) correctPage with 115-char pageId and summary: null
    const longId = `page/${'a'.repeat(110)}`
    rt.putPage({ id: longId, title: 'Long ID page', summary: 'Old summary', body: 'Old body' })
    const corrected = rt.correctPage({
      pageId: longId,
      summary: null,
      body: 'Updated body',
      reason: 'Remove stale summary',
    })
    assert.equal(corrected.ok, true)
    assert.equal(corrected.page.summary, null, 'summary: null must clear summary rather than storing literal "null"')
    assert.ok(corrected.page.id.length <= 120)

    // 5) POST /v1/agent-wiki/lint must propagate 413 BODY_TOO_LARGE instead of swallowing it into 200
    const sent = []
    const httpHandler = createAgentWikiHttpHandler({
      runtime: rt,
      send: (_res, status, payload) => sent.push({ status, payload }),
      readBody: async () => {
        throw Object.assign(new Error('Request body exceeds 8192 bytes'), { code: 'BODY_TOO_LARGE', httpStatus: 413 })
      },
    })
    await httpHandler({ method: 'POST' }, {}, new URL('http://127.0.0.1:39218/v1/agent-wiki/lint'))
    assert.equal(sent.length, 1)
    assert.equal(sent[0].status, 413)
    assert.equal(sent[0].payload.code, 'BODY_TOO_LARGE')

    // 6) Out-of-range clock never crashes createAgentWikiRuntime
    const dir2 = makePrivateTmpDir('egdesk-ruw-awr1-clk-')
    const rtHuge = createAgentWikiRuntime({ dataDir: dir2, now: () => 1e20 })
    try {
      const ep = rtHuge.getStateEpoch()
      assert.equal(ep.ok, true)
      assert.equal(Number.isFinite(Date.parse(ep.observedAt)), true)
    } finally {
      rtHuge.close()
      fs.rmSync(dir2, { recursive: true, force: true })
    }
  } finally {
    rt.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
