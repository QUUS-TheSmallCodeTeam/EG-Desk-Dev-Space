/**
 * egdesk-wave31-helper-security-fixes.test.mjs
 *
 * Wave 31 — Dedicated Red->Green Security & Correctness Regression Suite for Helper Fixes:
 *   #W31-1 (P0) — Multi-Board Lease Isolation & Opaque-Card Filtering Bypass in Live Bridge VPC Broker
 *                 (`desk_inspect` active-board isolation + `board_read` nested `body` card/field filtering)
 *   #W31-2 (P1) — `ontology_read` Prohibited, Tombstoned, `do_not_remember` Records & `membrainLog` Stripping
 *                 (live Bridge + direct broker covering all prohibition markers, blocked IDs, and dangling refs)
 *   #W31-3 (P1) — Layer B Visual Audit P7 Honesty: NEVER Certify `pass: true` on Zero Accepted Decisions,
 *                 Majority Unknown/Uncertain, or Unresolved Board-Level Judgments
 *   #W31-5 (P1) — `rollbackVpcMigration` SQLite Handle Hygiene When `vpcDb` Fails to Open (Zero FD Leak)
 *
 * Guardrails:
 *   - NEVER touches live `~/Library/Application Support/eg-desk/` or live port `:39218` / `:39219`.
 *   - All temp directories are created under `TMPDIR` (`$TMPDIR`) with 0700
 *     and cleaned up in `finally`.
 *   - Zero literal secret patterns in source (any test token is constructed dynamically).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { DatabaseSync } from 'node:sqlite'

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs'
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs'
import { rollbackVpcMigration } from '../helper/egdesk-vpc-ontology-bridge.mjs'
import {
  buildVisualAuditDecisionRequest,
  evaluateVisualAuditDecisions,
  runTwoLayerVisualAudit,
} from '../helper/egdesk-visual-decision-audit.mjs'
import {
  ontologyStoragePaths,
  prepareOntologyProfileBinding,
} from '../helper/egdesk-ontology-http.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { openChatStore } from '../helper/egdesk-chat-store.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const BRIDGE_SCRIPT = path.join(APP_DIR, 'helper', 'codex-bridge-server.mjs')
const DEFAULT_ROUND_TMP = os.tmpdir()

function resolvePrivateTmpBase() {
  const candidates = [process.env.TMPDIR, DEFAULT_ROUND_TMP, os.tmpdir()].filter(
    v => typeof v === 'string' && v.trim(),
  )
  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return fs.realpathSync.native(dir)
      }
    } catch {}
  }
  return fs.realpathSync.native(os.tmpdir())
}

function createPrivateTmpDir(prefix = 'w31-fix-') {
  const base = resolvePrivateTmpBase()
  const raw = fs.mkdtempSync(path.join(base, prefix))
  const canonical = fs.realpathSync.native(raw)
  fs.chmodSync(canonical, 0o700)
  return canonical
}

function cleanupPrivateTmpDir(dir, prefix = 'w31-fix-') {
  if (!dir) return
  try {
    const canonical = fs.realpathSync.native(dir)
    if (path.basename(canonical).startsWith(prefix)) {
      fs.rmSync(canonical, { recursive: true, force: true })
    }
  } catch {}
}

function reserveFreeLoopbackPort(excludePorts = new Set()) {
  const attempt = () => new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolve(port)))
    })
  })
  return (async () => {
    for (let i = 0; i < 20; i += 1) {
      const port = await attempt()
      if (port !== 39218 && port !== 39219 && !excludePorts.has(port)) {
        return port
      }
    }
    throw new Error('Could not reserve an isolated dynamic loopback port')
  })()
}

function buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile = null } = {}) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      /^(?:GEMINI|GOOGLE|OPENAI|ANTHROPIC)_.*(?:KEY|TOKEN)$/i.test(key)
      || /^EGDESK_(?:GEMINI|OPENAI)_DECISION_KEY/i.test(key)
      || key === 'EGDESK_DECISION_FALLBACK'
      || key === 'EGDESK_DECISION_PROVIDER_AUTO'
      || key === 'EGDESK_FIREFOX_PROFILE'
    ) {
      delete env[key]
    }
  }
  env.TMPDIR = resolvePrivateTmpBase()
  env.EGDESK_DATA_DIR = dataDir
  env.EGDESK_BRIDGE_PORT = String(bridgePort)
  env.EGDESK_APP_SERVER_PORT = String(appServerPort)
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-w31-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-w31-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = 'on'
  env.EGDESK_VPC = 'on'
  env.EGDESK_SCREEN_MAP = 'on'
  env.EGDESK_ONTOLOGY_WINDOW_LOG = 'on'
  if (firefoxProfile) {
    env.EGDESK_FIREFOX_PROFILE = firefoxProfile
  }
  return env
}

async function spawnIsolatedBridge({ dataDir, firefoxProfile = null, bootTimeoutMs = 15000 } = {}) {
  const bridgePort = await reserveFreeLoopbackPort()
  const appServerPort = await reserveFreeLoopbackPort(new Set([bridgePort]))
  assert.notEqual(bridgePort, 39218)
  assert.notEqual(appServerPort, 39219)

  const env = buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile })
  const child = spawn(process.execPath, [BRIDGE_SCRIPT], {
    cwd: APP_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stderrTail = ''
  child.stderr.on('data', chunk => {
    stderrTail = (stderrTail + String(chunk)).slice(-4000)
  })

  const baseUrl = `http://127.0.0.1:${bridgePort}`

  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return
    try { child.kill('SIGTERM') } catch {}
    await new Promise(resolve => {
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        resolve()
      }, 5000)
      timer.unref?.()
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  let health = null
  const deadline = Date.now() + bootTimeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Isolated bridge exited prematurely (code=${child.exitCode}): ${stderrTail}`)
    }
    try {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
      })
      if (res.ok) {
        health = await res.json()
        break
      }
    } catch {}
    await new Promise(r => setTimeout(r, 80))
  }

  if (!health) {
    await stop()
    throw new Error(`Isolated bridge /health timed out (${bootTimeoutMs}ms): ${stderrTail}`)
  }

  return { child, port: bridgePort, baseUrl, health, stop }
}

async function bridgeJson(baseUrl, method, pathname, body = undefined, extraHeaders = {}) {
  const headers = {
    Origin: baseUrl,
    'Sec-Fetch-Site': 'same-origin',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...extraHeaders,
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch {}
  return { status: res.status, ok: res.ok, text, json }
}

function makeChoiceAnswer(choice, confidence = 0.94, runnerUp = null, runnerProb = 0.04) {
  const probabilities = [{ value: choice, probability: confidence }]
  if (runnerUp && runnerUp !== choice) {
    probabilities.push({ value: runnerUp, probability: runnerProb })
  }
  return {
    type: 'choice',
    choice,
    confidence,
    probabilities,
  }
}

function buildPassingAnswers(req) {
  const answers = {}
  for (const q of req.questions) {
    if (q.name.endsWith('_grounded')) answers[q.name] = makeChoiceAnswer('grounded', 0.92, 'unclear', 0.05)
    else if (q.name.endsWith('_value')) answers[q.name] = makeChoiceAnswer('essential', 0.91, 'redundant_or_filler', 0.06)
    else if (q.name.endsWith('_form')) answers[q.name] = makeChoiceAnswer('visual_fit', 0.93, 'fragmented', 0.04)
    else if (q.name === 'board_placement') answers[q.name] = makeChoiceAnswer('natural_contextual', 0.9, 'misplaced_or_cramped', 0.06)
    else if (q.name === 'comprehension_3s') answers[q.name] = makeChoiceAnswer('clear_3s', 0.89, 'cluttered_or_scattered', 0.07)
  }
  return answers
}

function countOpenFds() {
  return fs.readdirSync('/dev/fd').length
}

// ============================================================================
// #W31-1 (P0): Unit & Adversarial Broker Tests — Board Isolation & Nested Body Filtering
// ============================================================================

test('#W31-1 (unit): filterDeskPayload fails closed on unleased/missing board IDs and filters nested body cards & fields', async () => {
  const tmpRoot = createPrivateTmpDir('w31-1-unit-')
  try {
    const dataDir = path.join(tmpRoot, 'data')
    const registry = openVpcSessionRegistry({ dataDir })
    const session = registry.createSession({
      vpcId: 'vpc:w31-desk-unit',
      label: 'W31 Desk Unit',
      agentProfileId: 'qa-agent',
      computeAccount: 'acct:qa',
      lease: {
        allowTools: ['desk_inspect', 'board_read'],
        allowPaths: [],
        allowBoardIds: ['board-alpha'],
      },
    })

    let nextRaw = null
    const broker = createOwnerResourceBroker({
      registry,
      deskInspector: () => nextRaw,
    })

    const invoke = (tool, params = {}) => broker.executeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool,
      params,
    })

    // 1. Canvas context shape with unleased board.id and no top-level boardId -> FAIL CLOSED!
    nextRaw = {
      ok: true,
      available: true,
      board: { id: 'board-secret', title: 'Executive M&A Board' },
      cards: [{ cardId: 'c-sec-1', kind: 'memo', title: 'Secret Valuation' }],
    }
    const rUnleasedActive = await invoke('desk_inspect', {})
    assert.equal(rUnleasedActive.ok, false, 'Unleased active board via raw.board.id MUST fail closed')
    assert.equal(rUnleasedActive.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(rUnleasedActive.data, null)
    assert.equal(JSON.stringify(rUnleasedActive).includes('Executive M&A Board'), false)
    assert.equal(JSON.stringify(rUnleasedActive).includes('Secret Valuation'), false)

    // 2. Canvas context shape with board.id = null (e.g. screenSnapshot without boardId) -> FAIL CLOSED!
    nextRaw = {
      ok: true,
      available: true,
      board: { id: null, title: 'Unscoped Screen Board' },
      cards: [{ cardId: 'c-snap-1', kind: 'browser', title: 'Private Screen Tab' }],
    }
    const rNullBoardId = await invoke('desk_inspect', {})
    assert.equal(rNullBoardId.ok, false, 'Active board with null id MUST fail closed when allowBoardIds is set')
    assert.equal(rNullBoardId.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(rNullBoardId.data, null)
    assert.equal(JSON.stringify(rNullBoardId).includes('Unscoped Screen Board'), false)
    assert.equal(JSON.stringify(rNullBoardId).includes('Private Screen Tab'), false)

    // 3. Unscoped raw.cards with no boardId anywhere -> FAIL CLOSED!
    nextRaw = {
      ok: true,
      available: true,
      board: null,
      cards: [{ cardId: 'c-orphan', kind: 'memo', title: 'Untagged Private Note' }],
    }
    const rUntaggedCards = await invoke('desk_inspect', {})
    assert.equal(rUntaggedCards.ok, false, 'Untagged cards without a leased boardId MUST fail closed')
    assert.equal(rUntaggedCards.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(rUntaggedCards.data, null)

    // 4. Positive control: valid `{ boardId: 'board-alpha', cards: [...] }` without card.boardId inherits leased boardId!
    nextRaw = {
      boardId: 'board-alpha',
      board: { id: 'board-alpha', title: 'Alpha Board' },
      cards: [
        { id: 'c-ok', title: 'Shared Roadmap' },
        { id: 'c-op', title: 'Opaque Card', opaque: true },
        { id: 'c-auth', title: 'Auth Opaque Card', authOpaque: true },
        { id: 'c-dm', title: 'Private DM Card', privateDm: true },
        { id: 'c-other', boardId: 'board-beta', title: 'Foreign Board Card' },
      ],
    }
    const rValid = await invoke('desk_inspect', {})
    assert.equal(rValid.ok, true)
    assert.equal(rValid.redacted, true)
    assert.deepEqual(rValid.data.cards.map(c => c.id), ['c-ok'])

    // 5. Positive control: `{ cards: [{ id: 'c1', boardId: 'board-alpha' }, { id: 'c2', boardId: 'board-beta' }, { id: 'c3', title: 'no-board' }] }`
    // keeps leased c1 and drops foreign c2 & untagged c3!
    nextRaw = {
      cards: [
        { id: 'c1', boardId: 'board-alpha', title: 'Leased Card' },
        { id: 'c2', boardId: 'board-beta', title: 'Unleased Card' },
        { id: 'c3', title: 'Untagged Card' },
      ],
    }
    const rMixedCards = await invoke('desk_inspect', {})
    assert.equal(rMixedCards.ok, true)
    assert.deepEqual(rMixedCards.data.cards.map(c => c.id), ['c1'])

    // 6. `board_read` nested `body` filtering: strips opaque, authOpaque, privateDm, auth-opaque URL,
    //    foreign-board cards, nested `body.boards`, `body.items`, `body.opaque`, `body.privateDm`!
    nextRaw = {
      boardId: 'board-alpha',
      title: 'Alpha Board',
      revision: 3,
      body: {
        agenda: { id: 'board-alpha', title: 'Alpha Board' },
        opaque: { secret: 'TOP_LEVEL_BODY_OPAQUE_SECRET' },
        privateDm: { msg: 'TOP_LEVEL_BODY_DM_SECRET' },
        cards: [
          { id: 'bc-public', type: 'memo', title: 'Sprint Plan', text: 'Ship Wave 31' },
          { id: 'bc-opaque', type: 'browser', title: 'OAuth Login', opaque: true },
          { id: 'bc-auth-opaque', type: 'browser', title: 'Claude Auth Code', authOpaque: true },
          { id: 'bc-private-dm', type: 'chat', title: 'Owner DM', privateDm: true },
          { id: 'bc-scope-dm', type: 'chat', title: 'Scoped DM', scope: 'owner_private_dm' },
          { id: 'bc-auth-url', type: 'browser', title: 'OpenAI Sign-In', runtimeState: { uri: 'https://auth.openai.com/authorize?code=123' } },
          { id: 'bc-foreign', type: 'memo', boardId: 'board-secret', title: 'Cross-Board Leak' },
        ],
        items: [
          { id: 'item-ok', title: 'Clean Item' },
          { id: 'item-opaque', opaque: true, title: 'Hidden Item' },
          { id: 'item-dm', privateDm: true, title: 'DM Item' },
        ],
        boards: [
          { boardId: 'board-alpha', title: 'Self Subboard', cards: [{ id: 'sub-ok', title: 'OK' }, { id: 'sub-op', opaque: true, title: 'Sub Opaque' }] },
          { boardId: 'board-secret', title: 'Secret Subboard', cards: [{ id: 'sub-sec', title: 'Secret' }] },
        ],
      },
    }
    const rBoardRead = await invoke('board_read', { boardId: 'board-alpha' })
    assert.equal(rBoardRead.ok, true)
    assert.equal(rBoardRead.redacted, true)
    assert.deepEqual(rBoardRead.data.body.cards.map(c => c.id), ['bc-public'])
    assert.deepEqual(rBoardRead.data.body.items.map(i => i.id), ['item-ok'])
    assert.equal(rBoardRead.data.body.boards.length, 1)
    assert.deepEqual(rBoardRead.data.body.boards[0].cards.map(c => c.id), ['sub-ok'])
    const serialized = JSON.stringify(rBoardRead.data)
    for (const leaked of [
      'TOP_LEVEL_BODY_OPAQUE_SECRET',
      'TOP_LEVEL_BODY_DM_SECRET',
      'OAuth Login',
      'Claude Auth Code',
      'Owner DM',
      'Scoped DM',
      'OpenAI Sign-In',
      'Cross-Board Leak',
      'Hidden Item',
      'DM Item',
      'Sub Opaque',
      'Secret Subboard',
    ]) {
      assert.equal(serialized.includes(leaked), false, `board_read MUST strip: ${leaked}`)
    }

    // 7. Nested `body.agenda.id` pointing to an unleased board fails closed!
    nextRaw = {
      boardId: 'board-alpha',
      title: 'Spoofed Board',
      revision: 1,
      body: {
        agenda: { id: 'board-secret', title: 'Secret Agenda' },
        cards: [{ id: 'c1', title: 'Secret Card' }],
      },
    }
    const rSpoofBody = await invoke('board_read', { boardId: 'board-alpha' })
    assert.equal(rSpoofBody.ok, false)
    assert.equal(rSpoofBody.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(rSpoofBody.data, null)

    // 8. Empty desk (no active board, 0 cards) cleanly succeeds without leaking anything.
    nextRaw = { ok: true, available: false, boardId: null, board: null, cards: [], capturedAt: null }
    const rEmpty = await invoke('desk_inspect', {})
    assert.equal(rEmpty.ok, true)
    assert.equal(rEmpty.data.available, false)
    assert.deepEqual(rEmpty.data.cards, [])

    // 9. Cross-realm (`vm`) board/body objects MUST NOT bypass board-scope or nested opaque card filtering!
    nextRaw = vm.runInNewContext('({ ok: true, available: true, board: { id: null, title: "VM_SECRET_BOARD" }, cards: [{ cardId: "vm-1", title: "VM_SECRET_CARD" }] })')
    const rVmUnscoped = await invoke('desk_inspect', {})
    assert.equal(rVmUnscoped.ok, false)
    assert.equal(rVmUnscoped.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(rVmUnscoped.data, null)

    nextRaw = vm.runInNewContext('({ boardId: "board-alpha", title: "Alpha", body: { cards: [{ id: "vm-ok", title: "Safe" }, { id: "vm-op", opaque: true, title: "VM_OPAQUE_SECRET" }] } })')
    const rVmBody = await invoke('board_read', { boardId: 'board-alpha' })
    assert.equal(rVmBody.ok, true)
    assert.deepEqual(rVmBody.data.body.cards.map(c => c.id), ['vm-ok'])
    assert.equal(JSON.stringify(rVmBody.data).includes('VM_OPAQUE_SECRET'), false)
  } finally {
    cleanupPrivateTmpDir(tmpRoot, 'w31-1-unit-')
  }
})

// ============================================================================
// #W31-2 (P1): Unit & Adversarial Broker Tests — Ontology Prohibited/Tombstoned/membrainLog
// ============================================================================

test('#W31-2 (unit): filterOntologyPayload strips prohibited/tombstoned/do_not_remember items, blocked-ID refs, and membrainLog', async () => {
  const tmpRoot = createPrivateTmpDir('w31-2-unit-')
  try {
    const dataDir = path.join(tmpRoot, 'data')
    const registry = openVpcSessionRegistry({ dataDir })
    const session = registry.createSession({
      vpcId: 'vpc:w31-onto-unit',
      label: 'W31 Ontology Unit',
      agentProfileId: 'qa-agent',
      computeAccount: 'acct:qa',
      lease: {
        allowTools: ['ontology_read'],
        allowPaths: [],
        allowBoardIds: [],
      },
    })

    const broker = createOwnerResourceBroker({
      registry,
      ontologyReader: () => ({
        schemaVersion: 1,
        prohibitions: [
          { factId: 'fact-blocked-prohibition', salt: 's1', hashes: ['h1'] },
          'node-blocked-string-rule',
        ],
        tombstones: [
          { nodeId: 'node-blocked-tombstone', deletedAt: '2026-12-16T00:00:00Z' },
        ],
        doNotRemember: [
          { targetId: 'fact-blocked-dnr', reason: 'owner_forbid' },
        ],
        forbidRules: [
          { id: 'node-blocked-forbid-rule' },
        ],
        membrainLog: [
          {
            changeId: 'chg-1',
            kind: 'fact_note',
            added: [{ key: 'fact-legacy-forbid', record: { type: 'fact', value: 'RAW_MEMBRAIN_LOG_SECRET_TEXT' } }],
          },
          {
            changeId: 'chg-2',
            kind: 'forbid',
            targetId: 'fact-legacy-forbid',
          },
        ],
        nodes: [
          { id: 'concept-public', type: 'concept', label: 'Public Architecture', body: 'Safe public summary' },
          { id: 'fact-public', type: 'fact', about: 'concept-public', label: 'Public Fact', value: 'Uses SQLite WAL' },
          { id: 'node-prohibited-flag', type: 'fact', prohibited: true, value: 'SECRET_PROHIBITED_FLAG' },
          { id: 'node-forbid-flag', type: 'fact', forbid: true, value: 'SECRET_FORBID_FLAG' },
          { id: 'node-dnr-flag', type: 'fact', doNotRemember: true, value: 'SECRET_DNR_FLAG' },
          { id: 'node-status-tombstone', type: 'fact', status: 'tombstoned', value: 'SECRET_STATUS_TOMBSTONED' },
          { id: 'node-status-dnr', type: 'fact', status: 'do_not_remember', value: 'SECRET_STATUS_DNR' },
          { id: 'node-type-prohibition', type: 'prohibition', value: 'SECRET_TYPE_PROHIBITION' },
          { id: 'node-kind-forbid', kind: 'forbid', value: 'SECRET_KIND_FORBID' },
          { id: 'node-policy-never', type: 'fact', memoryPolicy: 'never', value: 'SECRET_POLICY_NEVER' },
          { id: 'node-policy-dnr', type: 'fact', memoryPolicy: 'do_not_remember', value: 'SECRET_POLICY_DNR' },
          { id: 'fact-blocked-prohibition', type: 'fact', value: 'SECRET_IN_PROHIBITIONS_LIST' },
          { id: 'node-blocked-string-rule', type: 'concept', label: 'SECRET_STRING_RULE_CONCEPT' },
          { id: 'node-blocked-tombstone', type: 'fact', value: 'SECRET_IN_TOMBSTONES_LIST' },
          { id: 'fact-blocked-dnr', type: 'fact', value: 'SECRET_IN_DNR_LIST' },
          { id: 'node-blocked-forbid-rule', type: 'fact', value: 'SECRET_IN_FORBID_RULES_LIST' },
          { id: 'fact-legacy-forbid', type: 'fact', value: 'SECRET_IN_LEGACY_LOG_FORBID' },
          { id: 'fact-child-of-blocked', type: 'fact', about: 'node-blocked-string-rule', value: 'SECRET_CHILD_OF_BLOCKED_CONCEPT' },
        ],
        facts: [
          { id: 'extra-fact-ok', label: 'Clean Extra Fact', value: 'Visible' },
          { id: 'extra-fact-forbid', forbid: true, value: 'SECRET_EXTRA_FORBID_FACT' },
          { id: 'fact-blocked-prohibition', value: 'SECRET_EXTRA_BLOCKED_ID_FACT' },
        ],
        edges: [
          { id: 'edge-ok', source: 'concept-public', target: 'fact-public', relation: 'has_fact' },
          { id: 'edge-to-blocked', source: 'concept-public', target: 'fact-blocked-prohibition', relation: 'has_fact' },
          { id: 'edge-from-blocked', from: 'node-blocked-tombstone', to: 'concept-public', relation: 'mentions' },
          { id: 'edge-sourceId-blocked', sourceId: 'node-policy-never', targetId: 'concept-public', relation: 'ref' },
          { id: 'edge-entity-blocked', source: 'concept-public', target: 'fact-public', entityId: 'node-forbid-flag' },
          { id: 'edge-self-tombstone', source: 'concept-public', target: 'fact-public', status: 'tombstoned' },
        ],
        snapshots: [
          { snapshotId: 'snap-ok', id: 'doc-public', subjectId: 'concept-public', status: 'active' },
          { snapshotId: 'snap-blocked-subj', id: 'doc-secret', subjectId: 'node-blocked-string-rule', status: 'active' },
          { snapshotId: 'snap-tombstoned', id: 'doc-tomb', subjectId: 'concept-public', status: 'tombstoned' },
        ],
        occurrences: [
          { refId: 'occ-ok', conceptId: 'concept-public', snapshotId: 'snap-ok' },
          { refId: 'occ-blocked-concept', conceptId: 'node-blocked-string-rule', snapshotId: 'snap-ok' },
          { refId: 'occ-blocked-snap', conceptId: 'concept-public', snapshotId: 'snap-blocked-subj' },
          { refId: 'occ-blocked-fact', conceptId: 'concept-public', factId: 'fact-blocked-dnr' },
        ],
        referenceEdges: [
          { id: 'ref-ok', sourceRef: 'occ-ok', targetRef: 'occ-ok', relation: 'relates' },
          { id: 'ref-dangling-occ', sourceRef: 'occ-ok', targetRef: 'occ-blocked-concept', relation: 'relates' },
          { id: 'ref-blocked-node', source: 'occ-ok', target: 'node-forbid-flag', relation: 'relates' },
        ],
      }),
    })

    const res = await broker.executeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool: 'ontology_read',
      params: {},
    })

    assert.equal(res.ok, true)
    assert.equal(res.redacted, true)
    const data = res.data

    // Sensitive root collections MUST be completely omitted
    for (const forbiddenKey of ['membrainLog', 'prohibitions', 'tombstones', 'doNotRemember', 'forbidRules']) {
      assert.equal(Object.hasOwn(data, forbiddenKey), false, `ontology_read MUST omit root key: ${forbiddenKey}`)
    }

    assert.deepEqual(data.nodes.map(n => n.id), ['concept-public', 'fact-public'])
    assert.deepEqual(data.facts.map(f => f.id), ['extra-fact-ok'])
    assert.deepEqual(data.edges.map(e => e.id), ['edge-ok'])
    assert.deepEqual(data.snapshots.map(s => s.snapshotId), ['snap-ok'])
    assert.deepEqual(data.occurrences.map(o => o.refId), ['occ-ok'])
    assert.deepEqual(data.referenceEdges.map(r => r.id), ['ref-ok'])

    const serialized = JSON.stringify(data)
    for (const needle of [
      'RAW_MEMBRAIN_LOG_SECRET_TEXT',
      'SECRET_PROHIBITED_FLAG',
      'SECRET_FORBID_FLAG',
      'SECRET_DNR_FLAG',
      'SECRET_STATUS_TOMBSTONED',
      'SECRET_STATUS_DNR',
      'SECRET_TYPE_PROHIBITION',
      'SECRET_KIND_FORBID',
      'SECRET_POLICY_NEVER',
      'SECRET_POLICY_DNR',
      'SECRET_IN_PROHIBITIONS_LIST',
      'SECRET_STRING_RULE_CONCEPT',
      'SECRET_IN_TOMBSTONES_LIST',
      'SECRET_IN_DNR_LIST',
      'SECRET_IN_FORBID_RULES_LIST',
      'SECRET_IN_LEGACY_LOG_FORBID',
      'SECRET_CHILD_OF_BLOCKED_CONCEPT',
      'SECRET_EXTRA_FORBID_FACT',
      'SECRET_EXTRA_BLOCKED_ID_FACT',
      'fact-blocked-prohibition',
      'node-blocked-tombstone',
      'fact-blocked-dnr',
      'node-blocked-forbid-rule',
      'snap-blocked-subj',
      'occ-blocked-concept',
    ]) {
      assert.equal(serialized.includes(needle), false, `ontology_read leaked blocked token: ${needle}`)
    }
  } finally {
    cleanupPrivateTmpDir(tmpRoot, 'w31-2-unit-')
  }
})

// ============================================================================
// #W31-1 + #W31-2 LIVE ISOLATED BRIDGE E2E: Real desk_inspect, board_read, ontology_read
// ============================================================================

test('#W31-1 & #W31-2 (live bridge): real codex-bridge-server enforces multi-board lease isolation, board_read body filtering, and ontology_read forbid/membrainLog stripping', async () => {
  const tmpRoot = createPrivateTmpDir('w31-live-')
  const dataDir = path.join(tmpRoot, 'data')
  const profileDir = path.join(tmpRoot, 'firefox-profile')
  fs.mkdirSync(dataDir, { mode: 0o700 })
  fs.mkdirSync(profileDir, { mode: 0o700 })
  fs.writeFileSync(path.join(profileDir, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 })
  const ontoBinding = prepareOntologyProfileBinding({ profilePath: profileDir, dataDir })
  const ontoHeaders = {
    'x-egdesk-ontology-profile': ontoBinding.profileId,
    'x-egdesk-ontology-token': ontoBinding.token,
  }
  // Pre-seed a compact valid isolated ontology SQLite store so live VPC ontology_read
  // stays well under the 128 KiB broker feed cap while exercising real SQLite transactions.
  const { dbPath: ontoDbPath } = ontologyStoragePaths({ dataDir, profileId: ontoBinding.profileId })
  const seedOnto = openOntologyStore({ dbPath: ontoDbPath })
  try {
    seedOnto.importGraph({
      schemaVersion: 1,
      nodes: [],
      edges: [],
      snapshots: [],
      occurrences: [],
      referenceEdges: [],
    })
  } finally {
    seedOnto.close()
  }

  let bridge = null
  try {
    bridge = await spawnIsolatedBridge({ dataDir, firefoxProfile: profileDir })
    assert.equal(bridge.health.ok, true)
    assert.equal(bridge.health.vpc?.ready, true)
    assert.equal(bridge.health.ontology?.ready, true)

    // 1. Seed two saved boards in live deskStore:
    //    - board-secret (unleased)
    //    - board-public (leased, containing normal + opaque + authOpaque + privateDm + auth-opaque URL + foreign-board cards)
    const saveSecretBoard = await bridgeJson(bridge.baseUrl, 'PUT', '/v1/boards/board-secret', {
      title: 'Executive Secret Board',
      expectedRevision: null,
      body: {
        agenda: { id: 'board-secret', title: 'Executive Secret Board' },
        cards: [
          { id: 'sec-card-1', type: 'memo', title: 'Board Secret Strategy', text: 'CONFIDENTIAL_ACQUISITION_PLAN' },
        ],
      },
    })
    assert.equal(saveSecretBoard.status, 201, `save board-secret failed: ${saveSecretBoard.text}`)

    const savePublicBoard = await bridgeJson(bridge.baseUrl, 'PUT', '/v1/boards/board-public', {
      title: 'Public Engineering Board',
      expectedRevision: null,
      body: {
        agenda: { id: 'board-public', title: 'Public Engineering Board' },
        cards: [
          { id: 'pub-card-1', type: 'memo', title: 'Wave 31 Checklist', text: 'Verify board isolation' },
          { id: 'pub-card-opaque', type: 'browser', title: 'LIVE_OPAQUE_CARD_TITLE', opaque: true },
          { id: 'pub-card-authopaque', type: 'browser', title: 'LIVE_AUTH_OPAQUE_CARD_TITLE', authOpaque: true },
          { id: 'pub-card-dm', type: 'chat', title: 'LIVE_PRIVATE_DM_CARD_TITLE', privateDm: true },
          { id: 'pub-card-oauth-url', type: 'browser', title: 'LIVE_CLAUDE_LOGIN_CARD', runtimeState: { uri: 'https://claude.ai/login' } },
          { id: 'pub-card-foreign', type: 'memo', boardId: 'board-secret', title: 'LIVE_FOREIGN_BOARD_CARD' },
        ],
        items: [
          { id: 'pub-item-ok', title: 'Visible Item' },
          { id: 'pub-item-secret', opaque: true, title: 'LIVE_OPAQUE_ITEM_TITLE' },
        ],
      },
    })
    assert.equal(savePublicBoard.status, 201, `save board-public failed: ${savePublicBoard.text}`)

    // 2. Set active Desk current state to `board-secret` (unleased!)
    const saveDeskSecret = await bridgeJson(bridge.baseUrl, 'PUT', '/v1/desk/current', {
      parentGeneration: null,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-secret', title: 'Executive Secret Board' },
        cards: [
          { id: 'desk-sec-1', type: 'memo', title: 'LIVE_ACTIVE_SECRET_CARD' },
        ],
      },
    })
    assert.equal(saveDeskSecret.status, 201, `save desk current (secret) failed: ${saveDeskSecret.text}`)
    const gen1 = saveDeskSecret.json.generation

    // 3. Create VPC session leased ONLY to `board-public`
    const createVpc = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
      vpcId: 'vpc:w31-live-iso',
      label: 'W31 Live Board Isolation VPC',
      agentProfileId: 'w31-agent',
      computeAccount: 'local:w31',
      lease: {
        allowTools: ['desk_inspect', 'board_read', 'ontology_read'],
        allowPaths: [],
        allowBoardIds: ['board-public'],
      },
    })
    assert.equal(createVpc.status, 201, `create VPC failed: ${createVpc.text}`)

    // 4. Live `desk_inspect` while active board is `board-secret` -> MUST fail closed (HTTP 403 FORBIDDEN_BOARD_SCOPE),
    //    BOTH without params.boardId AND when attempting to spoof `params.boardId: 'board-public'`!
    const inspectUnleased = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw31-live-iso/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(inspectUnleased.status, 403, `Expected 403 for unleased active desk board, got ${inspectUnleased.status}: ${inspectUnleased.text}`)
    assert.equal(inspectUnleased.json.ok, false)
    assert.equal(inspectUnleased.json.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(inspectUnleased.text.includes('Executive Secret Board'), false)
    assert.equal(inspectUnleased.text.includes('LIVE_ACTIVE_SECRET_CARD'), false)

    const inspectSpoofBoardId = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw31-live-iso/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: { boardId: 'board-public' },
    })
    assert.equal(inspectSpoofBoardId.status, 403, 'Spoofing params.boardId on desk_inspect MUST NOT bypass active board check')
    assert.equal(inspectSpoofBoardId.json.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(inspectSpoofBoardId.text.includes('LIVE_ACTIVE_SECRET_CARD'), false)

    // 4b. Pure `deskCurrent` path (BEFORE any screenSnapshot exists) when active board IS `board-public`:
    //     MUST allow leased active board AND strip opaque/privateDm cards from `deskCurrent.state.cards`!
    const saveDeskPublicFirst = await bridgeJson(bridge.baseUrl, 'PUT', '/v1/desk/current', {
      parentGeneration: gen1,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-public', title: 'Public Engineering Board' },
        cards: [
          { id: 'desk-pub-1', type: 'memo', title: 'LIVE_ACTIVE_PUBLIC_CARD' },
          { id: 'desk-pub-opaque', type: 'browser', title: 'LIVE_DESK_OPAQUE_LEAK', opaque: true },
          { id: 'desk-pub-dm', type: 'chat', title: 'LIVE_DESK_DM_LEAK', privateDm: true },
          { id: 'desk-pub-oauth', type: 'browser', title: 'LIVE_DESK_OAUTH_LEAK', runtimeState: { uri: 'https://auth.openai.com/login' } },
        ],
      },
    })
    assert.equal(saveDeskPublicFirst.status, 201, `save desk current (public first) failed: ${saveDeskPublicFirst.text}`)
    const gen2 = saveDeskPublicFirst.json.generation

    const inspectPureDeskLeased = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw31-live-iso/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(inspectPureDeskLeased.status, 200, `Expected 200 for pure deskCurrent leased board: ${inspectPureDeskLeased.text}`)
    assert.equal(inspectPureDeskLeased.json.feed.data.boardId, 'board-public')
    assert.deepEqual(inspectPureDeskLeased.json.feed.data.cards.map(c => c.cardId), ['desk-pub-1'])
    for (const secretCard of ['LIVE_DESK_OPAQUE_LEAK', 'LIVE_DESK_DM_LEAK', 'LIVE_DESK_OAUTH_LEAK']) {
      assert.equal(inspectPureDeskLeased.text.includes(secretCard), false, `Pure desk_inspect leaked: ${secretCard}`)
    }

    // Switch back to `board-secret` to test screenSnapshot scenarios cleanly!
    const saveDeskSecretAgain = await bridgeJson(bridge.baseUrl, 'PUT', '/v1/desk/current', {
      parentGeneration: gen2,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-secret', title: 'Executive Secret Board' },
        cards: [{ id: 'desk-sec-2', type: 'memo', title: 'LIVE_ACTIVE_SECRET_CARD_2' }],
      },
    })
    assert.equal(saveDeskSecretAgain.status, 201)
    const gen3 = saveDeskSecretAgain.json.generation

    // 5. Even with a live screenSnapshot populated while active board is `board-secret` -> STILL 403!
    const putSnapSecret = await bridgeJson(bridge.baseUrl, 'POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: 'Executive Secret Board',
      windows: [
        { id: 'win-sec-1', kind: 'memo', title: 'LIVE_SNAPSHOT_SECRET_WINDOW', rect: { x: 0, y: 0, width: 300, height: 200 } },
      ],
    })
    assert.equal(putSnapSecret.status, 200, `put screen snapshot failed: ${putSnapSecret.text}`)

    const inspectSnapUnleased = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw31-live-iso/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(inspectSnapUnleased.status, 403, `Expected 403 with screenSnapshot on unleased board, got ${inspectSnapUnleased.status}: ${inspectSnapUnleased.text}`)
    assert.equal(inspectSnapUnleased.json.ok, false)
    assert.equal(inspectSnapUnleased.json.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(inspectSnapUnleased.text.includes('LIVE_SNAPSHOT_SECRET_WINDOW'), false)

    // 6. Switch active Desk to `board-public` while screenSnapshot STILL shows mismatched title -> MUST fail closed!
    const saveDeskPublic = await bridgeJson(bridge.baseUrl, 'PUT', '/v1/desk/current', {
      parentGeneration: gen3,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-public', title: 'Public Engineering Board' },
        cards: [
          { id: 'desk-pub-1', type: 'memo', title: 'LIVE_ACTIVE_PUBLIC_CARD' },
        ],
      },
    })
    assert.equal(saveDeskPublic.status, 201, `save desk current (public) failed: ${saveDeskPublic.text}`)

    const inspectMismatchedSnap = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw31-live-iso/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(inspectMismatchedSnap.status, 403, 'Stale screenSnapshot from another board MUST fail closed')
    assert.equal(inspectMismatchedSnap.json.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(inspectMismatchedSnap.text.includes('LIVE_SNAPSHOT_SECRET_WINDOW'), false)

    // 7. Update screenSnapshot to match `Public Engineering Board` -> `desk_inspect` succeeds (HTTP 200)
    //    with `boardId: 'board-public'` and ZERO secret/opaque windows!
    const putSnapPublic = await bridgeJson(bridge.baseUrl, 'POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: 'Public Engineering Board',
      windows: [
        { id: 'win-pub-1', kind: 'memo', title: 'LIVE_SNAPSHOT_PUBLIC_WINDOW', rect: { x: 0, y: 0, width: 300, height: 200 } },
        { id: 'win-pub-op', kind: 'browser', title: 'LIVE_SNAPSHOT_OPAQUE_WIN', opaque: true, rect: { x: 0, y: 0, width: 300, height: 200 } },
      ],
    })
    assert.equal(putSnapPublic.status, 200)

    const inspectLeased = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw31-live-iso/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(inspectLeased.status, 200, `Expected 200 for leased active board, got ${inspectLeased.status}: ${inspectLeased.text}`)
    assert.equal(inspectLeased.json.feed.data.boardId, 'board-public')
    assert.equal(inspectLeased.json.feed.data.board?.id, 'board-public')
    assert.deepEqual(inspectLeased.json.feed.data.cards.map(c => c.cardId), ['win-pub-1'])
    assert.equal(inspectLeased.json.feed.data.cards[0].boardId, 'board-public')
    assert.equal(inspectLeased.text.includes('LIVE_SNAPSHOT_OPAQUE_WIN'), false)

    // 8. Live `board_read` on unleased `board-secret` -> HTTP 403 BOARD_NOT_PERMITTED
    const readUnleasedBoard = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw31-live-iso/feed', {
      tool: 'board_read',
      leaseRevision: 1,
      params: { boardId: 'board-secret' },
    })
    assert.equal(readUnleasedBoard.status, 403)
    assert.equal(readUnleasedBoard.json.code, 'BOARD_NOT_PERMITTED')
    assert.equal(readUnleasedBoard.text.includes('CONFIDENTIAL_ACQUISITION_PLAN'), false)

    // 9. Live `board_read` on leased `board-public` -> HTTP 200, ONLY `pub-card-1` & `pub-item-ok` kept!
    const readLeasedBoard = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw31-live-iso/feed', {
      tool: 'board_read',
      leaseRevision: 1,
      params: { boardId: 'board-public' },
    })
    assert.equal(readLeasedBoard.status, 200, `board_read failed: ${readLeasedBoard.text}`)
    assert.equal(readLeasedBoard.json.feed.redacted, true)
    assert.deepEqual(readLeasedBoard.json.feed.data.body.cards.map(c => c.id), ['pub-card-1'])
    assert.deepEqual(readLeasedBoard.json.feed.data.body.items.map(i => i.id), ['pub-item-ok'])
    for (const forbidden of [
      'LIVE_OPAQUE_CARD_TITLE',
      'LIVE_AUTH_OPAQUE_CARD_TITLE',
      'LIVE_PRIVATE_DM_CARD_TITLE',
      'LIVE_CLAUDE_LOGIN_CARD',
      'LIVE_FOREIGN_BOARD_CARD',
      'LIVE_OPAQUE_ITEM_TITLE',
    ]) {
      assert.equal(readLeasedBoard.text.includes(forbidden), false, `Live board_read leaked: ${forbidden}`)
    }

    // 10. #W31-2 Live `ontology_read`: record 2 real owner facts, forbid one via POST /ontology/fact/forbid,
    //     verify owner's raw graph STILL has `prohibitions` & `membrainLog` containing the forbidden fact's history,
    //     and verify VPC `ontology_read` COMPLETELY strips `membrainLog`, `prohibitions`, and all forbidden text!
    const recPublic = await bridgeJson(bridge.baseUrl, 'POST', '/ontology/fact/record', {
      subjectTitle: 'Wave 31 공개 정책',
      factText: 'PUBLIC_WAVE31_FACT_VISIBLE',
      category: '정책',
    }, ontoHeaders)
    assert.equal(recPublic.status, 200, `record public fact failed: ${recPublic.text}`)

    const recForbidden = await bridgeJson(bridge.baseUrl, 'POST', '/ontology/fact/record', {
      subjectTitle: 'Wave 31 비공개 항목',
      factText: 'FORBIDDEN_DO_NOT_REMEMBER_SECRET_VALUE',
      category: '민감정보',
    }, ontoHeaders)
    assert.equal(recForbidden.status, 200, `record forbidden fact failed: ${recForbidden.text}`)

    const forbidRes = await bridgeJson(bridge.baseUrl, 'POST', '/ontology/fact/forbid', {
      factId: recForbidden.json.factId,
    }, ontoHeaders)
    assert.equal(forbidRes.status, 200, `forbid fact failed: ${forbidRes.text}`)

    // Confirm raw owner graph actually contains `prohibitions` & `membrainLog` (proving the live attack surface!)
    const ownerGraphRes = await bridgeJson(bridge.baseUrl, 'GET', '/ontology/graph', undefined, ontoHeaders)
    assert.equal(ownerGraphRes.status, 200)
    assert.ok(Array.isArray(ownerGraphRes.json.prohibitions) && ownerGraphRes.json.prohibitions.length >= 1)
    assert.ok(Array.isArray(ownerGraphRes.json.membrainLog) && ownerGraphRes.json.membrainLog.length >= 1)

    // Brokered VPC `ontology_read` MUST omit membrainLog, prohibitions, tombstones, doNotRemember, forbidRules
    // AND NEVER contain the forbidden fact text or factId!
    const vpcOntoRes = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw31-live-iso/feed', {
      tool: 'ontology_read',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(vpcOntoRes.status, 200, `VPC ontology_read failed: ${vpcOntoRes.text}`)
    const vpcOntoData = vpcOntoRes.json.feed.data
    assert.equal(Object.hasOwn(vpcOntoData, 'membrainLog'), false, 'Live VPC ontology_read MUST omit membrainLog')
    assert.equal(Object.hasOwn(vpcOntoData, 'prohibitions'), false, 'Live VPC ontology_read MUST omit prohibitions')
    assert.equal(Object.hasOwn(vpcOntoData, 'tombstones'), false)
    assert.equal(Object.hasOwn(vpcOntoData, 'doNotRemember'), false)
    assert.equal(Object.hasOwn(vpcOntoData, 'forbidRules'), false)
    assert.equal(vpcOntoRes.text.includes('FORBIDDEN_DO_NOT_REMEMBER_SECRET_VALUE'), false, 'Forbidden fact text MUST NOT leak via membrainLog')
    assert.equal(vpcOntoRes.text.includes(recForbidden.json.factId), false, 'Forbidden factId MUST NOT leak via prohibitions/membrainLog')
    assert.ok(vpcOntoRes.text.includes('PUBLIC_WAVE31_FACT_VISIBLE'), 'Public fact MUST remain readable')
  } finally {
    await bridge?.stop()
    cleanupPrivateTmpDir(tmpRoot, 'w31-live-')
  }
})

// ============================================================================
// #W31-3 (P1): Layer B Visual Decision Audit — Zero Accepted / Majority Unknown / Board Unresolved
// ============================================================================

test('#W31-3: Layer B visual audit fails closed (decision_unavailable, pass: false) on zero accepted, majority unknown/uncertain, or unresolved board judgments', async () => {
  const cleanGeometry = {
    ok: true,
    defectCount: 0,
    defects: [],
    elements: [
      { id: 'E1', role: 'heading', text: '캐시 도입 후 지연 비교', cardId: 'c1' },
      { id: 'E2', role: 'paragraph', text: 'Redis p99: 1.2ms', cardId: 'c1' },
    ],
  }

  // 1. ALL answers `'uncertain'` (`acceptedCount === 0`, `answeredCount === totalQuestions`) -> NEVER certify pass!
  const allUncertainClient = {
    model: 'gemini-decision-2',
    async decide(req) {
      const answers = {}
      for (const q of req.questions) {
        const topChoice = q.choices[0].value
        const runnerUp = q.choices[1].value
        answers[q.name] = makeChoiceAnswer(topChoice, 0.55, runnerUp, 0.45)
      }
      return { model: 'gemini-decision-2', answers, latencyMs: 20 }
    },
  }
  const allUncertainRes = await runTwoLayerVisualAudit({
    geometryAudit: cleanGeometry,
    goal: 'Compare Redis latency',
    evidenceItems: ['Redis p99: 1.2ms'],
    decisionClient: allUncertainClient,
  })
  assert.equal(allUncertainRes.ok, false)
  assert.equal(allUncertainRes.pass, false)
  assert.equal(allUncertainRes.status, 'decision_unavailable')
  assert.equal(allUncertainRes.stage, 'layer_b_decision')
  assert.equal(allUncertainRes.decisionAudit.pass, false)
  assert.equal(allUncertainRes.decisionAudit.stats.acceptedCount, 0)
  assert.equal(allUncertainRes.decisionAudit.stats.uncertainCount, 8)
  assert.equal(allUncertainRes.decisionAudit.stats.unknownCount, 0)

  // 2. 98% `'unknown'` + 1 `'uncertain'` (16 elements * 3 + 2 = 50 questions -> 49 unknown + 1 uncertain) -> decision_unavailable!
  const bigGeometry = {
    ok: true,
    defectCount: 0,
    defects: [],
    elements: Array.from({ length: 16 }, (_, i) => ({
      id: `E${i + 1}`,
      role: 'paragraph',
      text: `Metric ${i + 1}: ${i + 10}ms`,
      cardId: 'c1',
    })),
  }
  const mostlyUnknownClient = {
    model: 'gemini-decision-2',
    async decide(req) {
      const answers = {}
      // Only 1 uncertain answer out of 50 questions; remaining 49 missing/refused!
      answers[req.questions[0].name] = makeChoiceAnswer('grounded', 0.58, 'unclear', 0.42)
      return { model: 'gemini-decision-2', answers, latencyMs: 18 }
    },
  }
  const mostlyUnknownRes = await runTwoLayerVisualAudit({
    geometryAudit: bigGeometry,
    goal: 'Check 16 metrics',
    evidenceItems: ['16 measured metrics'],
    decisionClient: mostlyUnknownClient,
  })
  assert.equal(mostlyUnknownRes.ok, false)
  assert.equal(mostlyUnknownRes.pass, false)
  assert.equal(mostlyUnknownRes.status, 'decision_unavailable')
  assert.equal(mostlyUnknownRes.decisionAudit.pass, false)
  assert.equal(mostlyUnknownRes.decisionAudit.stats.totalQuestions, 50)
  assert.equal(mostlyUnknownRes.decisionAudit.stats.unknownCount, 49)
  assert.equal(mostlyUnknownRes.decisionAudit.stats.acceptedCount, 0)

  // 3. Majority `'unknown'` EVEN WITH some `'accepted'` answers (50 questions: 30 unknown, 20 accepted) -> decision_unavailable!
  const majorityUnknownWithAcceptedClient = {
    model: 'gemini-decision-2',
    async decide(req) {
      const passing = buildPassingAnswers(req)
      const partial = {}
      // Keep only the last 20 answers (including board questions), omit first 30 -> 30 > floor(50/2)=25!
      for (const q of req.questions.slice(30)) {
        partial[q.name] = passing[q.name]
      }
      return { model: 'gemini-decision-2', answers: partial, latencyMs: 15 }
    },
  }
  const majUnknownRes = await runTwoLayerVisualAudit({
    geometryAudit: bigGeometry,
    goal: 'Check 16 metrics',
    evidenceItems: ['16 measured metrics'],
    decisionClient: majorityUnknownWithAcceptedClient,
  })
  assert.equal(majUnknownRes.ok, false)
  assert.equal(majUnknownRes.pass, false)
  assert.equal(majUnknownRes.status, 'decision_unavailable')
  assert.equal(majUnknownRes.decisionAudit.pass, false)
  assert.equal(majUnknownRes.decisionAudit.stats.unknownCount, 30)
  assert.equal(majUnknownRes.decisionAudit.stats.acceptedCount, 20)

  // 4. Required board-level judgment (`board_placement`) `'uncertain'` with a failing top choice -> MUST NOT certify pass!
  const uncertainBoardFailClient = {
    model: 'gemini-decision-2',
    async decide(req) {
      const answers = buildPassingAnswers(req)
      answers.board_placement = makeChoiceAnswer('misplaced_or_cramped', 0.62, 'natural_contextual', 0.35)
      return { model: 'gemini-decision-2', answers, latencyMs: 14 }
    },
  }
  const boardUncertainRes = await runTwoLayerVisualAudit({
    geometryAudit: cleanGeometry,
    goal: 'Compare Redis latency',
    evidenceItems: ['Redis p99: 1.2ms'],
    decisionClient: uncertainBoardFailClient,
  })
  assert.equal(boardUncertainRes.ok, false)
  assert.equal(boardUncertainRes.pass, false)
  assert.equal(boardUncertainRes.status, 'decision_unavailable')
  assert.equal(boardUncertainRes.decisionAudit.pass, false)

  // 5. Required board-level judgment (`comprehension_3s`) `'unknown'` -> MUST NOT certify pass!
  const missingBoardClient = {
    model: 'gemini-decision-2',
    async decide(req) {
      const answers = buildPassingAnswers(req)
      delete answers.comprehension_3s
      return { model: 'gemini-decision-2', answers, latencyMs: 14 }
    },
  }
  const boardMissingRes = await runTwoLayerVisualAudit({
    geometryAudit: cleanGeometry,
    goal: 'Compare Redis latency',
    evidenceItems: ['Redis p99: 1.2ms'],
    decisionClient: missingBoardClient,
  })
  assert.equal(boardMissingRes.ok, false)
  assert.equal(boardMissingRes.pass, false)
  assert.equal(boardMissingRes.status, 'decision_unavailable')
  assert.equal(boardMissingRes.decisionAudit.pass, false)

  // 6. Direct `evaluateVisualAuditDecisions`: minority uncertain element judgments (2 of 8) with 6 accepted including both board judgments -> pass: true;
  //    majority uncertain (6 of 8) with only 2 accepted -> pass: false!
  const req = buildVisualAuditDecisionRequest({
    goal: 'Compare Redis latency',
    evidenceItems: ['Redis p99: 1.2ms'],
    elements: [
      { id: 'E1', role: 'heading', text: '캐시 도입 후 지연 비교', parentCardId: 'c1' },
      { id: 'E2', role: 'paragraph', text: 'Redis p99: 1.2ms', parentCardId: 'c1' },
    ],
  })
  const minorityUncertain = buildPassingAnswers(req)
  minorityUncertain.el_E1_grounded = makeChoiceAnswer('bullshit_or_unverified', 0.6, 'grounded', 0.35)
  minorityUncertain.el_E2_value = makeChoiceAnswer('redundant_or_filler', 0.5, 'essential', 0.5)
  const evalMinority = evaluateVisualAuditDecisions({ answers: minorityUncertain }, req.meta)
  assert.equal(evalMinority.pass, true)
  assert.equal(evalMinority.stats.acceptedCount, 6)
  assert.equal(evalMinority.stats.uncertainCount, 2)

  const majorityUncertain = buildPassingAnswers(req)
  for (const q of req.questions) {
    if (q.name.startsWith('el_')) {
      majorityUncertain[q.name] = makeChoiceAnswer(q.choices[0].value, 0.55, q.choices[1].value, 0.45)
    }
  }
  const evalMajorityUncertain = evaluateVisualAuditDecisions({ answers: majorityUncertain }, req.meta)
  assert.equal(evalMajorityUncertain.pass, false, 'Majority uncertain (2/8 accepted) MUST NOT pass')
  assert.equal(evalMajorityUncertain.stats.acceptedCount, 2)
  assert.equal(evalMajorityUncertain.stats.uncertainCount, 6)

  // 7. Positive control: all accepted passing -> ok: true, pass: true, status: 'pass'
  const allPassClient = {
    model: 'gemini-decision-2',
    async decide(qReq) {
      return { model: 'gemini-decision-2', answers: buildPassingAnswers(qReq), latencyMs: 12 }
    },
  }
  const cleanPassRes = await runTwoLayerVisualAudit({
    geometryAudit: cleanGeometry,
    goal: 'Compare Redis latency',
    evidenceItems: ['Redis p99: 1.2ms'],
    decisionClient: allPassClient,
  })
  assert.equal(cleanPassRes.ok, true)
  assert.equal(cleanPassRes.pass, true)
  assert.equal(cleanPassRes.status, 'pass')
  assert.equal(cleanPassRes.decisionAudit.stats.acceptedCount, 8)
})

// ============================================================================
// #W31-5 (P1): rollbackVpcMigration Closes ownerDb Handle When vpcDb Fails to Open
// ============================================================================

test('#W31-5: rollbackVpcMigration never leaks open ownerDb SQLite handles when vpcDb fails to open or is corrupt', () => {
  const tmpRoot = createPrivateTmpDir('w31-5-sqlite-')
  const chatDir = path.join(tmpRoot, 'chat')
  fs.mkdirSync(chatDir, { mode: 0o700 })

  const ownerScope = 'desktop/w31-rollback-test'
  const ownerDbPath = path.join(chatDir, `chat-${createHash('sha256').update(ownerScope).digest('hex')}.sqlite`)
  const unreadableVpcDbPath = path.join(chatDir, 'vpc-unreadable.sqlite')
  const corruptVpcDbPath = path.join(chatDir, 'vpc-corrupt.sqlite')

  try {
    // Initialize a real WAL-mode owner chat DB and close it cleanly.
    const ownerStore = openChatStore({ dataDir: chatDir, ownerScope })
    ownerStore.createConversation({
      clientThreadId: 'owner-keep-1',
      localConversationId: 'loc-owner-keep-1',
      title: 'Owner Personal Thread',
      createdAt: 1_800_200_000_000,
    })
    ownerStore.close()

    // Case A: vpcDbPath exists as a private regular file with mode 0o000 so
    // `assertExistingPrivateSqlitePath` passes (owner-only, 0o077 mask clean) while
    // `new DatabaseSync(canonicalVpcDbPath)` immediately throws!
    fs.writeFileSync(unreadableVpcDbPath, 'placeholder', { mode: 0o600 })
    fs.chmodSync(unreadableVpcDbPath, 0o000)

    const fdBefore = countOpenFds()
    const ROUNDS = 12
    for (let i = 0; i < ROUNDS; i += 1) {
      assert.throws(
        () => rollbackVpcMigration({
          ownerDbPath,
          vpcDbPath: unreadableVpcDbPath,
          threadIds: ['thr-missing-1'],
        }),
        /unable to open|SQLITE|database/i,
        'Unreadable vpcDbPath must fail cleanly',
      )
    }
    const fdAfterUnreadable = countOpenFds()
    assert.ok(
      fdAfterUnreadable - fdBefore <= 1,
      `rollbackVpcMigration leaked SQLite FDs when vpcDb failed to open! before=${fdBefore}, after=${fdAfterUnreadable} across ${ROUNDS} attempts`,
    )

    // Case B: vpcDbPath is a corrupt non-SQLite regular file (0o600).
    fs.writeFileSync(corruptVpcDbPath, Buffer.from('THIS_IS_CORRUPT_NON_SQLITE_GARBAGE_BYTES_0123456789'), { mode: 0o600 })
    const fdBeforeCorrupt = countOpenFds()
    for (let i = 0; i < ROUNDS; i += 1) {
      assert.throws(() => rollbackVpcMigration({
        ownerDbPath,
        vpcDbPath: corruptVpcDbPath,
        threadIds: ['thr-missing-1'],
      }))
    }
    const fdAfterCorrupt = countOpenFds()
    assert.ok(
      fdAfterCorrupt - fdBeforeCorrupt <= 1,
      `rollbackVpcMigration leaked SQLite FDs on corrupt vpcDb! before=${fdBeforeCorrupt}, after=${fdAfterCorrupt} across ${ROUNDS} attempts`,
    )

    // Verify ownerDbPath itself remains completely intact, unlocked, and readable/writable afterwards.
    const checkDb = new DatabaseSync(ownerDbPath)
    try {
      assert.equal(checkDb.prepare('PRAGMA quick_check').get()?.quick_check, 'ok')
      const rows = checkDb.prepare('SELECT client_thread_id FROM "threads"').all()
      assert.deepEqual(rows.map(r => r.client_thread_id), ['owner-keep-1'])
    } finally {
      checkDb.close()
    }
  } finally {
    try { fs.chmodSync(unreadableVpcDbPath, 0o600) } catch {}
    cleanupPrivateTmpDir(tmpRoot, 'w31-5-sqlite-')
  }
})
