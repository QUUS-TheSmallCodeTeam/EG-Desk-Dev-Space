// Deterministic pure-Node regression tests for Lane memory-brief-context-audit-1216.
// Filename `egdesk-mbc-audit-1216.test.mjs` is provisional: (임시 이름, 승인 대기).
// Pure Node only (TMPDIR=/private/tmp EGDESK_FIREFOX_BIN=/nonexistent, zero Firefox launches).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import test from 'node:test'

import {
  markdownToVisualBrief,
  sanitizeBriefUserNoteText,
  sanitizeCanvasContext,
  validateVisualBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs'
import {
  computeSpotlightCameraTarget,
  isSafeBriefExternalUrl,
} from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs'
import {
  sourceChangeIndex,
  sourceChangeText,
} from '../overlay/resources/EGDeskInputContext.sys.mjs'
import { buildOnsiteAnnotations } from '../overlay/resources/EGDeskBriefingFlow.sys.mjs'
import { flowLayout } from '../overlay/resources/EGDeskMemoryFlow.sys.mjs'

import { createVisualBriefStore } from './egdesk-brief-store.mjs'
import { createBriefMcpServer } from './egdesk-brief-mcp-core.mjs'
import { BRIEFING_CATALOG } from './egdesk-briefing-catalog.mjs'
import { maskSecrets as maskLedgerSecrets } from './egdesk-briefing-ledger-materials.mjs'
import { outcomeCandidate } from './egdesk-browser-task-memory.mjs'
import { compileDream } from './egdesk-membrain-dream-schema.mjs'
import { readMultiThings } from './egdesk-membrain-facts.mjs'
import { planPeriod } from './egdesk-membrain-plan-time.mjs'
import { openMemoryFragmentLedger } from './egdesk-memory-fragment-ledger.mjs'
import { maskSecrets } from './egdesk-secret-mask.mjs'
import { readingSlice, recordFromLabels } from './egdesk-turn-memory.mjs'
import {
  anchorLines,
  applyActions,
  classifyContextBlocks,
  collapseContextBlocks,
  createSpillStore,
  enumerateBlockOptions,
  toolResponseText,
} from './egdesk-working-memory-gate.mjs'

function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.chmodSync(dir, 0o700)
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('1. sanitizeBriefUserNoteText blocks tag smuggling, whitespace-close script, unclosed script, and quadratic ReDoS', { timeout: 5000 }, () => {
  const smuggled = sanitizeBriefUserNoteText('<<x>script>alert(1)</script>')
  assert.ok(!/<script/i.test(smuggled), `must not reconstitute <script>, got: ${smuggled}`)
  assert.ok(!smuggled.includes('alert(1)'), `must strip script body after nested smuggling, got: ${smuggled}`)

  const wsClose = sanitizeBriefUserNoteText('safe <script>alert(1)</script > text')
  assert.ok(!wsClose.includes('alert(1)'), `whitespace </script > must strip body, got: ${wsClose}`)
  assert.ok(wsClose.includes('safe') && wsClose.includes('text'))

  const unclosed = sanitizeBriefUserNoteText('before <script>evilPayload()')
  assert.ok(!unclosed.includes('evilPayload'), `unclosed <script> must not leak body, got: ${unclosed}`)
  assert.equal(unclosed, 'before')

  const flood = '<script>'.repeat(10000)
  const t0 = performance.now()
  const out = sanitizeBriefUserNoteText(flood)
  const elapsed = performance.now() - t0
  assert.equal(out, '')
  assert.ok(elapsed < 100, `80KB <script> flood must finish in <100ms, took ${elapsed.toFixed(1)}ms`)
})

test('2. markdownToVisualBrief sequence, arrow-chain, and flow parsing stay linear-time (blocks cubic/quadratic ReDoS)', { timeout: 5000 }, () => {
  const valid = markdownToVisualBrief('```seq\nClient ->> Server: ping\nServer -->> Client: pong\n```')
  assert.equal(valid.ok, true)
  const seqBlock = valid.brief.blocks.find(b => b.type === 'sequence')
  assert.ok(seqBlock, 'valid fenced sequence should produce sequence block')
  assert.equal(seqBlock.messages.length, 2)

  // Fast-fail bounded probe: unpatched cubic O(N^3) takes ~500-700ms at 650B vs <1ms patched
  const probeFenced = '```seq\na -> ' + ' '.repeat(650) + 'b\n```'
  const t0 = performance.now()
  const r0 = markdownToVisualBrief(probeFenced)
  const ms0 = performance.now() - t0
  assert.equal(r0.ok, true)
  assert.ok(ms0 < 25, `fenced seq 650B probe must finish in <25ms, took ${ms0.toFixed(1)}ms`)

  const probeInline = 'a ->> ' + ' '.repeat(650) + 'b'
  const t1 = performance.now()
  const r1 = markdownToVisualBrief(probeInline)
  const ms1 = performance.now() - t1
  assert.equal(r1.ok, true)
  assert.ok(ms1 < 25, `inline seq 650B probe must finish in <25ms, took ${ms1.toFixed(1)}ms`)

  // Full 40KB adversarial input (only reached once fast-fail linear probes pass)
  const big = '```seq\na -> ' + ' '.repeat(40000) + 'b\n```\n\na ->> ' + ' '.repeat(40000) + 'b\n\n```flow\na -> ' + ' '.repeat(40000) + 'b\n```'
  const t2 = performance.now()
  const r2 = markdownToVisualBrief(big)
  const ms2 = performance.now() - t2
  assert.equal(r2.ok, true)
  assert.ok(ms2 < 150, `40KB seq/arrow/flow flood must finish in <150ms, took ${ms2.toFixed(1)}ms`)
})

test('3. markdownToVisualBrief quadrant parsing stays linear-time and handles huge fences without RegExp', { timeout: 5000 }, () => {
  const valid = markdownToVisualBrief('```quadrant\nx: Low -> High\ny: Slow | Fast\n- Alpha (80, 90) | top pick\n```')
  assert.equal(valid.ok, true)
  const quad = valid.brief.blocks.find(b => b.type === 'quadrant')
  assert.ok(quad)
  assert.equal(quad.xAxis.low, 'Low')
  assert.equal(quad.xAxis.high, 'High')
  assert.equal(quad.points[0].label, 'Alpha')

  // Fast-fail bounded probe: unpatched x: axis regex is O(N^3) (~300-600ms at 650B vs <1ms patched)
  const t0 = performance.now()
  const r0 = markdownToVisualBrief('```quadrant\nx: ' + ' '.repeat(650) + 'b\n```')
  const ms0 = performance.now() - t0
  assert.equal(r0.ok, true)
  assert.ok(ms0 < 25, `quadrant xAxis 650B probe must finish in <25ms, took ${ms0.toFixed(1)}ms`)

  const t1 = performance.now()
  const r1 = markdownToVisualBrief('```quadrant\na' + ' '.repeat(12000) + 'b\n```')
  const ms1 = performance.now() - t1
  assert.equal(r1.ok, true)
  assert.ok(ms1 < 25, `quadrant point 12KB probe must finish in <25ms, took ${ms1.toFixed(1)}ms`)

  // Full 40KB quadrant + 40KB fence (only reached once fast-fail probes pass)
  const t2 = performance.now()
  const r2 = markdownToVisualBrief(
    '```quadrant\nx: ' + ' '.repeat(40000) + 'b\ny: ' + ' '.repeat(40000) + 'c\na' + ' '.repeat(40000) + 'd\n```\n' +
    '`'.repeat(40000) + '\nbody\n' + '`'.repeat(40000),
  )
  const ms2 = performance.now() - t2
  assert.equal(r2.ok, true)
  assert.ok(ms2 < 200, `40KB quadrant + fence must finish in <200ms, took ${ms2.toFixed(1)}ms`)
})

test('4. sanitizeCanvasContext redacts KV secrets, PEM keys, and NUL-smuggled tokens', { timeout: 5000 }, () => {
  const pem = ['-----BEGIN RSA PRIVATE', 'KEY-----', 'MIIEowIBAAKCAQEA', '-----END RSA PRIVATE', 'KEY-----'].join(' ')
  const smuggledSk = 'sk-\u0000proj1234567890abcdef1234'
  const ctx = sanitizeCanvasContext({
    board: { id: 'b1', title: 'Deploy api_key=supersecret999 password=hunter2' },
    cards: [
      { cardId: 'c1', kind: 'browser', title: `Auth ?token=my_query_secret_987654321 ${smuggledSk}` },
      { cardId: 'c2', kind: 'file', title: `Cert ${pem}` },
      { cardId: 'c3', kind: 'memo', title: 'Sprint Plan key=value' },
    ],
  })
  assert.ok(!ctx.board.title.includes('supersecret999'), `api_key leaked: ${ctx.board.title}`)
  assert.ok(!ctx.board.title.includes('hunter2'), `password leaked: ${ctx.board.title}`)
  assert.ok(!ctx.cards[0].title.includes('my_query_secret_987654321'), `query token leaked: ${ctx.cards[0].title}`)
  assert.ok(!ctx.cards[0].title.includes('proj1234567890abcdef1234'), `NUL-smuggled sk leaked: ${ctx.cards[0].title}`)
  assert.ok(!ctx.cards[1].title.includes('MIIEowIBAAKCAQEA'), `PEM key leaked: ${ctx.cards[1].title}`)
  assert.equal(ctx.cards[2].title, 'Sprint Plan key=value')
})

test('5. brief-mcp-core bridgeJsonFetch catches response.text() network/abort errors cleanly', { timeout: 5000 }, async () => {
  const mcpDisconnect = createBriefMcpServer({
    baseUrl: 'http://127.0.0.1:39218',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => { throw new Error('socket hang up') },
    }),
  })
  const res1 = await mcpDisconnect.callTool('egdesk_canvas_context', {})
  assert.equal(res1.isError, true)
  const body1 = JSON.parse(res1.content[0].text)
  assert.equal(body1.error.code, 'EGDESK_BRIDGE_UNREACHABLE')

  const mcpTimeout = createBriefMcpServer({
    baseUrl: 'http://127.0.0.1:39218',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => { const e = new Error('aborted'); e.name = 'TimeoutError'; throw e },
    }),
  })
  const res2 = await mcpTimeout.callTool('egdesk_canvas_context', {})
  assert.equal(res2.isError, true)
  const body2 = JSON.parse(res2.content[0].text)
  assert.equal(body2.error.code, 'EGDESK_BRIDGE_TIMEOUT')
})

test('6. brief-mcp-core sanitizePublicText redacts KV secrets, PEM keys, and NUL-smuggled tokens', { timeout: 5000 }, async () => {
  const smuggledSk = 'sk-\u0000proj9876543210abcdef1234'
  const pem = '-----BEG' + 'IN PRIVATE KEY-----\nMIIEvAIBADANBg\n-----END PRIVATE KEY-----'
  const mcp = createBriefMcpServer({
    baseUrl: 'http://127.0.0.1:39218',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        evaluation: {
          explanation: `Status api_key=leak_me_12345 password=secretpass ${smuggledSk} ${pem}`,
        },
        telemetry: {},
      }),
    }),
  })
  const res = await mcp.callTool('egdesk_resource_utilization', {})
  assert.notEqual(res.isError, true)
  const text = res.content[0].text
  assert.ok(!text.includes('leak_me_12345'), `api_key leaked: ${text}`)
  assert.ok(!text.includes('secretpass'), `password leaked: ${text}`)
  assert.ok(!text.includes('proj9876543210abcdef1234'), `NUL-smuggled key leaked: ${text}`)
  assert.ok(!text.includes('MIIEvAIBADANBg'), `PEM key leaked: ${text}`)
})

test('7. brief-store and validateVisualBrief guard corrupt non-integer timestamps against NaN poisoning', { timeout: 5000 }, () => {
  const direct = validateVisualBrief(
    { title: 'T', blocks: [{ id: 'b1', type: 'callout', body: 'hi' }] },
    { now: 'corrupt-ts', assignId: true },
  )
  assert.equal(direct.ok, true)
  assert.ok(Number.isSafeInteger(direct.brief.createdAt) && direct.brief.createdAt > 0)
  assert.ok(Number.isSafeInteger(direct.brief.updatedAt) && direct.brief.updatedAt >= direct.brief.createdAt)

  withTempDir('mbc-brief-ts-', dir => {
    fs.mkdirSync(path.join(dir, 'briefs'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'briefs', 'visual-briefs.json'), JSON.stringify({
      version: 2,
      seq: 1,
      briefs: [{
        id: 'brief_corrupt_ts',
        title: 'Corrupt TS',
        createdAt: 'corrupt',
        updatedAt: 'corrupt',
        blocks: [{ id: 'b1', type: 'callout', body: 'hi' }],
      }],
    }))
    const store = createVisualBriefStore({ dataDir: dir, now: () => 1700000000000 })
    const loaded = store.get('brief_corrupt_ts')
    assert.ok(Number.isSafeInteger(loaded.createdAt) && loaded.createdAt > 0)
    const up = store.upsertBriefUserNote('brief_corrupt_ts', { blockIndex: 0, text: 'memo' })
    assert.equal(up.ok, true)
    assert.ok(Number.isSafeInteger(up.brief.updatedAt) && !Number.isNaN(up.brief.updatedAt))
  })
})

test('8. EGDeskVisualBriefHost rejects credential URLs and guards prototype level in spotlight camera', { timeout: 5000 }, () => {
  assert.equal(isSafeBriefExternalUrl('https://example.com/docs'), true)
  assert.equal(isSafeBriefExternalUrl('https://user:pass@example.com/docs'), false)
  assert.equal(isSafeBriefExternalUrl('https://tokenOnly@example.com/docs'), false)

  const cam = computeSpotlightCameraTarget(
    { x: 100, y: 200, width: 400, height: 300 },
    { width: 1280, height: 800 },
    { level: 'constructor' },
  )
  assert.ok(Number.isFinite(cam.zoom) && cam.zoom > 0, `zoom must be finite, got ${cam.zoom}`)
  assert.ok(Number.isFinite(cam.pan.x) && Number.isFinite(cam.pan.y), `pan must be finite, got ${JSON.stringify(cam.pan)}`)
})

test('9. egdesk-secret-mask eliminates quadratic email ReDoS and masks PEM, Bearer, and URL credentials', { timeout: 5000 }, () => {
  // Fast-fail bounded probe (unpatched takes ~350ms on 10KB vs <1ms patched)
  const smallPayload = '.a'.repeat(5000)
  const t0 = performance.now()
  const r0 = maskSecrets(smallPayload)
  const ms0 = performance.now() - t0
  assert.equal(r0.length, smallPayload.length)
  assert.ok(ms0 < 25, `10KB email ReDoS probe must finish in <25ms, took ${ms0.toFixed(1)}ms`)

  const bigPayload = '.a'.repeat(20000)
  const t1 = performance.now()
  const r1 = maskSecrets(bigPayload)
  const ms1 = performance.now() - t1
  assert.equal(r1.length, bigPayload.length)
  assert.ok(ms1 < 100, `40KB email ReDoS probe must finish in <100ms, took ${ms1.toFixed(1)}ms`)

  const pem = '-----BEG' + 'IN EC PRIVATE KEY-----\nMHcCAQEEIA==\n-----END EC PRIVATE KEY-----'
  assert.ok(!maskSecrets(pem).includes('MHcCAQEEIA=='))
  assert.ok(!maskSecrets('Authorization: Bearer live_token_xyz_123456').includes('live_token_xyz_123456'))
  assert.ok(!maskSecrets('git clone https://alice:hunter2@git.example.com/repo.git').includes('hunter2'))
  assert.equal(maskSecrets('contact alice.ops@example.com now'), 'contact [email] now')
})

test('10. egdesk-briefing-ledger-materials maskSecrets eliminates quadratic email ReDoS and masks PEM/URL creds/keys', { timeout: 5000 }, () => {
  // Fast-fail bounded probe (unpatched takes ~200ms on 16KB vs <1ms patched)
  const smallPayload = 'a'.repeat(16000)
  const t0 = performance.now()
  const r0 = maskLedgerSecrets(smallPayload)
  const ms0 = performance.now() - t0
  assert.equal(r0.length, smallPayload.length)
  assert.ok(ms0 < 25, `16KB ledger email probe must finish in <25ms, took ${ms0.toFixed(1)}ms`)

  const bigPayload = 'a'.repeat(40000)
  const t1 = performance.now()
  const r1 = maskLedgerSecrets(bigPayload)
  const ms1 = performance.now() - t1
  assert.equal(r1.length, bigPayload.length)
  assert.ok(ms1 < 100, `40KB ledger email probe must finish in <100ms, took ${ms1.toFixed(1)}ms`)

  assert.ok(!maskLedgerSecrets('-----BEG' + 'IN RSA PRIVATE KEY-----\nMIIE_SECRET\n-----END RSA PRIVATE KEY-----').includes('MIIE_SECRET'))
  assert.ok(!maskLedgerSecrets('https://bob:topsecret@internal.example.com/db').includes('topsecret'))
  const maskedAws = maskLedgerSecrets('AK' + 'IAIOSFODNN7EXAMPLE and AIzaSyD1234567890abcdefghij1234567890')
  assert.ok(!maskedAws.includes('AK' + 'IAIOSFODNN7EXAMPLE'))
  assert.ok(!maskedAws.includes('AIzaSyD1234567890'))
  assert.equal(maskLedgerSecrets('mail bob@example.com'), 'mail [masked:email]')
})

test('11. egdesk-membrain-facts readMultiThings skips rejected names instead of throwing TypeError', { timeout: 5000 }, () => {
  const raw = JSON.stringify({
    things: [
      { name: '', fact: 'invalid empty name' },
      { name: 'BAD', fact: 'rejected by checkName' },
      { name: 'Alpha', fact: 'Alpha runs on port 3000' },
    ],
  })
  const out = readMultiThings(raw, {
    checkName: s => (s === 'Alpha' ? { name: 'Alpha' } : null),
  })
  assert.deepEqual(out, { things: [{ name: 'Alpha', fact: 'Alpha runs on port 3000' }] })
})

test('12. egdesk-membrain-dream-schema compileDream handles conceptId="constructor" without TypeError', { timeout: 5000 }, () => {
  const graph = {
    nodes: [
      { id: 'constructor', label: 'Root', type: 'concept_handle' },
      { id: 'part1', label: 'Part1', type: 'concept_handle' },
    ],
    snapshots: [{
      snapshotId: 's1',
      subjectId: 'constructor',
      rootRef: 'o1',
      timeSlice: 'present',
      status: 'active',
      label: 'S1',
      occurrences: [
        { refId: 'o1', snapshotId: 's1', conceptId: 'constructor', label: 'Root', parentRef: null },
        { refId: 'o2', snapshotId: 's1', conceptId: 'part1', label: 'Part1', parentRef: 'o1' },
      ],
    }],
    occurrences: [
      { refId: 'o1', snapshotId: 's1', conceptId: 'constructor', label: 'Root', parentRef: null },
      { refId: 'o2', snapshotId: 's1', conceptId: 'part1', label: 'Part1', parentRef: 'o1' },
    ],
    edges: [],
  }
  const result = compileDream({
    graph,
    allowed: { snapshots: graph.snapshots, nodes: graph.nodes },
    turns: [{ id: 't1', text: 'Root has Part1', answerId: 'a1', runId: 'r1' }],
    freshIds: ['t1'],
    conversationId: 'c1',
    at: '2026-12-15T00:00:00.000Z',
    op: {
      kind: 'composition_match',
      snapshotId: 's1',
      subjectId: 'constructor',
      occurrenceId: 'o2',
      count: 1,
      evidence: [{ turnId: 't1', quote: 'Root has Part1', mood: 'statement' }],
    },
  })
  assert.deepEqual(result, { aligned: true })
})

test('13. egdesk-membrain-plan-time planPeriod rejects prototype part keys and out-of-range dates', { timeout: 5000 }, () => {
  const now = Date.UTC(2026, 11, 15, 0, 0, 0)
  assert.equal(planPeriod({ sentAt: now, unit: 'month', offset: 'this', part: 'constructor' }), null)
  assert.equal(planPeriod({ sentAt: now, unit: 'week', offset: 'named', month: 5, part: 'toString' }), null)
  assert.equal(planPeriod({ sentAt: 1e20, unit: 'year', offset: 'this' }), null)
  assert.equal(planPeriod({ sentAt: now, unit: 'month', offset: 'named', month: 0 }), null)
  assert.equal(planPeriod({ sentAt: now, unit: 'month', offset: 'named', month: 13 }), null)
  assert.equal(planPeriod({ sentAt: now, unit: 'day', offset: 'named', day: -1 }), null)
  assert.deepEqual(planPeriod({ sentAt: now, unit: 'month', offset: 'this', part: 'early' }), {
    start: '2026-12-01',
    end: '2026-12-10',
  })
})

test('14. egdesk-memory-fragment-ledger preserves __proto__ keys in canonicalJson to prevent idempotency collisions', { timeout: 5000 }, () => {
  withTempDir('mbc-ledger-', dir => {
    const ledger = openMemoryFragmentLedger({ dbPath: path.join(dir, 'frag.sqlite') })
    try {
      const base = {
        scopeId: 'scope:proto-test',
        idempotencyKey: 'idem-proto-1',
        kind: 'fact',
        title: 'Proto Test',
        content: 'payload',
        sourceRef: { kind: 'chat_turn', id: 'm1' },
        consent: {
          granted: true,
          scope: 'scope:proto-test',
          grantedAt: '2026-12-15T00:00:00.000Z',
          grantedBy: 'user',
        },
      }
      const metaWithProto = JSON.parse('{"__proto__":{"secret":1}}')
      const first = ledger.writeFragment({ ...base, metadata: metaWithProto })
      assert.equal(first.replayed, false)
      assert.equal(Object.hasOwn(first.fragment.metadata, '__proto__'), true)
      assert.deepEqual(first.fragment.metadata['__proto__'], { secret: 1 })

      assert.throws(
        () => ledger.writeFragment({ ...base, metadata: {} }),
        err => err?.code === 'MEMORY_FRAGMENT_IDEMPOTENCY_CONFLICT',
      )
    } finally {
      ledger.close()
    }
  })
})

test('15. egdesk-working-memory-gate spill store survives corrupt meta during quota eviction and read()', { timeout: 5000 }, () => {
  withTempDir('mbc-spill-', dir => {
    const spillDir = path.join(dir, 'spill')
    const spill = createSpillStore({ dir: spillDir, maxBytes: 100 })
    const s1 = spill.put('a'.repeat(60))
    const meta1 = path.join(spillDir, `${s1.id}.json`)

    fs.writeFileSync(meta1, JSON.stringify({ id: s1.id, bytes: null, createdAt: 'bad', sha256: 'x', lines: 1 }))
    const s2 = spill.put('b'.repeat(60))
    assert.ok(s2 && s2.id)
    assert.equal(fs.existsSync(path.join(spillDir, `${s1.id}.spill`)), false, 'corrupt/oldest spill must be evicted to stay within maxBytes')

    const meta2 = path.join(spillDir, `${s2.id}.json`)
    fs.writeFileSync(meta2, '{not valid json')
    assert.throws(
      () => spill.read(s2.id),
      err => err?.code === 'SPILL_CORRUPT',
    )
  })
})

test('16. egdesk-working-memory-gate guards prototype keys in WM_KINDS, roles, actions, and toolResponseText', { timeout: 5000 }, async () => {
  const lines = ['header', 'ERROR: failed hard', 'normal', 'footer']
  const anchors = anchorLines(lines, { kind: 'constructor' })
  assert.equal(anchors.has(1), true, 'kind=constructor must fall back to WM_KINDS.tool and preserve error anchor')

  const opts = enumerateBlockOptions('a\nb\nc', { kind: 'constructor' })
  assert.equal(opts.blocks.length > 0, true)

  const applied = applyActions({
    lines: Array.from({ length: 10 }, (_, i) => `row ${i + 1}`),
    anchors: new Set([0, 9]),
    blocks: [{ id: 'constructor', startLine: 1, endLine: 10 }],
    actions: {},
    kind: 'constructor',
  })
  assert.ok(!applied.includes('undefined'))

  const classified = await classifyContextBlocks({
    blocks: [{ id: '__proto__', role: 'tool', turn: 1, text: 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj' }],
    mode: 'off',
  })
  assert.equal(Object.hasOwn(classified.roles, '__proto__'), true)

  const collapsed = collapseContextBlocks(
    [{ id: 'toString', role: 'tool', kind: 'constructor', text: Array.from({ length: 12 }, (_, i) => `l${i}`).join('\n') }],
    {},
  )
  assert.equal(collapsed[0].role, 'current_active_task')

  const tr = toolResponseText(
    { success: true, contentItems: [{ type: 'inputText', text: '{"ok":true}' }] },
    ['constructor', 'prototype'],
  )
  assert.equal(tr.reason, 'structured')
})

test('17. BRIEFING_CATALOG.render ignores Object.prototype keys', { timeout: 5000 }, () => {
  assert.equal(BRIEFING_CATALOG.render('constructor', { a: 1 }), null)
  assert.equal(BRIEFING_CATALOG.render('toString', { a: 1 }), null)
  assert.equal(BRIEFING_CATALOG.render('valueOf', { a: 1 }), null)
})

test('18. egdesk-turn-memory guards prototype keys in slice maps', { timeout: 5000 }, () => {
  assert.equal(readingSlice({ slice: 'unknown' }, 'constructor'), 'unknown')
  assert.equal(readingSlice({ slice: 'unknown' }, 'toString'), 'unknown')
  assert.equal(recordFromLabels({ form: 'assertion', source: 'user_statement', time: 'constructor' }).slice, 'unknown')
  assert.equal(recordFromLabels({ form: 'assertion', source: 'user_statement', time: 'toString' }).slice, 'unknown')
})

test('19. egdesk-browser-task-memory outcomeCandidate returns null on non-finite/out-of-range now', { timeout: 5000 }, () => {
  const base = { taskId: 'bt_0123456789ab', goal: 'open page', host: 'example.com', outcome: { status: 'done' } }
  assert.equal(outcomeCandidate({ ...base, now: NaN }), null)
  assert.equal(outcomeCandidate({ ...base, now: Infinity }), null)
  assert.equal(outcomeCandidate({ ...base, now: 1e20 }), null)
  const valid = outcomeCandidate({ ...base, now: Date.UTC(2026, 11, 15) })
  assert.equal(valid.day, '2026-12-15')
})

test('20. Overlay pure modules guard prototype keys (InputContext, BriefingFlow, MemoryFlow)', { timeout: 5000 }, () => {
  const idx = sourceChangeIndex(
    { conversationId: 'c1', sources: [{ viewId: 'v1', kind: 'file', state: 'stale', reason: 'toString' }] },
    'c1',
  )
  const entry = idx.byView.get('v1')
  assert.equal(entry.reason, 'unknown')
  assert.equal(typeof sourceChangeText({ state: 'stale', reason: 'toString' }), 'string')
  assert.ok(!sourceChangeText({ state: 'stale', reason: 'toString' }).includes('native code'))

  const anns = buildOnsiteAnnotations(
    { id: 's1', targetCardId: 'c1', annotationType: 'arrow', direction: 'constructor', label: 'L' },
    { cardGeometry: { x: 10, y: 20, width: 100, height: 80 } },
  )
  const arrow = anns.find(a => a.kind === 'arrow')
  assert.ok(arrow && Number.isFinite(arrow.from.x) && Number.isFinite(arrow.from.y) && Number.isFinite(arrow.to.x) && Number.isFinite(arrow.to.y))

  const fl = flowLayout({
    title: 'T',
    snapshots: [{ time: 'constructor', title: 'S', parts: [{ layer: 'toString', title: 'P' }] }],
    facts: [],
  })
  const joined = fl.shapes.map(s => s.text || '').join(' ').replace(/\n/g, '')
  assert.ok(!joined.includes('native code'), `MemoryFlow leaked native code: ${joined}`)
})
