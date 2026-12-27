/**
 * egdesk-wave32-broker-deep-hardening.test.mjs
 *
 * Wave 32 — Dedicated Red->Green Deep Security Hardening Suite for Helper Broker & Bridge:
 *   #W32-1 (P0) — `filterOntologyPayload`: Nested Snapshot/Node Collections (`snapshot.occurrences`,
 *                 `snapshot.referenceEdges`, `node.occurrences`, `node.referenceEdges`, `node.relations`,
 *                 `node.relationEdges`), Reverse-Ordered Bounded Fixpoint Cascade, `membrainLog`
 *                 `kind: 'memory_forbid'`, Full EG-Desk Markers (`snapshotStatus`, `aboutConceptId`,
 *                 `partId`, `rootConceptId`, `conceptId`, `subjectId`, `snapshotDocId`, `fromRef`/`toRef`,
 *                 `rule.snapshotId`/`rule.refId`/`rule.subjectId`), and `nodeCount`/`edgeCount` recompute.
 *   #W32-2 (P1) — `codex-bridge-server` `deskInspector`: `isAuthOpaqueUrl` `??` short-circuit fix when
 *                 earlier URL candidate (`runtimeState.uri`) is empty string `""` or benign (`about:blank`)
 *                 while `sourceRef.uri`/`sourceRef.url`/`card.url` carries an auth-opaque URL.
 *   #W32-3 (P1) — `codex-bridge-server` `deskInspector`: `screenSnapshot` cross-board fail-closed guard
 *                 when `activeBoard` or `deskBoardTitle` is missing, plus per-window `win.board` /
 *                 forbidden-kind / opaque pre-filtering before `extractVisualBriefCanvasContext`.
 *   #W32-4 (P1) — `filterDeskPayload`: 2D/3D nested arrays, non-plain class instances (with prototype
 *                 `toJSON`/getters), special built-ins (`Date`, `URL`, `RegExp`, `Buffer`), and generic
 *                 non-card auth-opaque URLs (`tabs[].url`, `activeTab.url`, `href`, `runtimeState`, `sourceRef`).
 *   #W32-5 (P2) — `filterDeskPayload` & `sanitizePayloadValue`: ancestor `WeakSet` cycle guard
 *                 (self-cycle depth=1, instant `< 1ms`, valid non-cyclic shared sibling refs preserved)
 *                 and per-invocation visit budget bounding 24-node diamond DAGs to `< 50ms`.
 *
 * Guardrails:
 *   - NEVER touches live `~/Library/Application Support/eg-desk/` or live port `:39218` / `:39219`.
 *   - All temp directories are created under `TMPDIR` (`$TMPDIR`) with 0700
 *     and cleaned up in `finally`.
 *   - Zero literal secret patterns in source.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs'
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs'
import {
  ontologyStoragePaths,
  prepareOntologyProfileBinding,
} from '../helper/egdesk-ontology-http.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'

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

function createPrivateTmpDir(prefix = 'w32-fix-') {
  const base = resolvePrivateTmpBase()
  const raw = fs.mkdtempSync(path.join(base, prefix))
  const canonical = fs.realpathSync.native(raw)
  fs.chmodSync(canonical, 0o700)
  return canonical
}

function cleanupPrivateTmpDir(dir, prefix = 'w32-fix-') {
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-w32-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-w32-claude'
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

function measureMaxDepth(val, depth = 0, seen = new WeakSet()) {
  if (!val || typeof val !== 'object') return depth
  if (seen.has(val)) return depth
  seen.add(val)
  let best = depth
  const children = Array.isArray(val) ? val : Object.values(val)
  for (const child of children) {
    const d = measureMaxDepth(child, depth + 1, seen)
    if (d > best) best = d
  }
  seen.delete(val)
  return best
}

// ============================================================================
// #W32-1 (P0 — Unit): All 9 Nested / Fixpoint / memory_forbid / Marker Leaks
// ============================================================================

test('#W32-1 (unit): filterOntologyPayload closes all 9 nested collection, fixpoint cascade, memory_forbid, and EG-Desk marker leaks', async () => {
  const tmpRoot = createPrivateTmpDir('w32-1-unit-')
  try {
    const dataDir = path.join(tmpRoot, 'data')
    const registry = openVpcSessionRegistry({ dataDir })
    const session = registry.createSession({
      vpcId: 'vpc:w32-onto-deep',
      label: 'W32 Ontology Deep Unit',
      agentProfileId: 'qa-agent',
      computeAccount: 'acct:qa',
      lease: {
        allowTools: ['ontology_read'],
        allowPaths: [],
        allowBoardIds: [],
      },
    })

    const rawGraph = {
      schemaVersion: 1,
      nodeCount: 16,
      edgeCount: 3,
      prohibitions: [
        { snapshotId: 'snap-rule-blocked' },
        { refId: 'occ-rule-blocked' },
        { subjectId: 'concept-rule-subject-blocked' },
      ],
      tombstones: [
        { factId: 'fact-tomb-root' },
      ],
      membrainLog: [
        {
          changeId: 'chg-mf-1',
          kind: 'memory_forbid',
          targetId: 'fact-memory-forbid',
          aboutConceptId: 'concept-public',
        },
        {
          changeId: 'chg-mf-2',
          kind: 'memory_forbid',
          added: [{ key: 'node-memory-forbid-added', record: { id: 'node-memory-forbid-added', value: 'LEAK_MEM_FORBID_ADDED' } }],
        },
      ],
      nodes: [
        // 7a. Reverse-ordered multi-hop cascade: grandchild BEFORE child BEFORE prohibited ancestor!
        { id: 'fact-rev-grandchild', type: 'fact', about: 'fact-rev-child', value: 'LEAK_REVERSE_GRANDCHILD' },
        { id: 'fact-rev-child', type: 'fact', aboutConceptId: 'concept-rev-bad', value: 'LEAK_REVERSE_CHILD' },
        { id: 'node-part-of-bad', type: 'fact', partId: 'concept-rev-bad', value: 'LEAK_PART_ID_CHILD' },
        { id: 'concept-rev-bad', type: 'concept', label: 'LEAK_REV_ROOT', prohibited: true },

        // 8. memory_forbid targets
        { id: 'fact-memory-forbid', type: 'fact', about: 'concept-public', value: 'LEAK_MEMORY_FORBID_TARGET' },
        { id: 'node-memory-forbid-added', type: 'fact', about: 'concept-public', value: 'LEAK_MEMORY_FORBID_ADDED_NODE' },

        // 9a. rule.subjectId target + cascading child
        { id: 'concept-rule-subject-blocked', type: 'concept', label: 'LEAK_RULE_SUBJECT_CONCEPT' },
        { id: 'fact-of-rule-subject', type: 'fact', subjectId: 'concept-rule-subject-blocked', value: 'LEAK_FACT_OF_RULE_SUBJECT' },

        // 9b. snapshotStatus: 'tombstoned' on snapshot-doc node
        {
          id: 'doc-snap-status-tomb',
          type: 'snapshot',
          snapshotId: 'snap-status-tomb',
          subjectId: 'concept-public',
          snapshotStatus: 'tombstoned',
          rootRef: 'occ-status-tomb-root',
          label: 'LEAK_SNAP_STATUS_TOMB_DOC',
          occurrences: [
            { refId: 'occ-status-tomb-root', conceptId: 'concept-public', snapshotId: 'snap-status-tomb', label: 'LEAK_SNAP_STATUS_TOMB_OCC' },
          ],
          referenceEdges: [],
        },

        // 9c. snapshot-doc node for rule.snapshotId
        {
          id: 'doc-snap-rule-blocked',
          type: 'snapshot',
          snapshotId: 'snap-rule-blocked',
          subjectId: 'concept-public',
          rootRef: 'occ-snap-rule-root',
          label: 'LEAK_RULE_SNAPSHOT_DOC',
          occurrences: [
            { refId: 'occ-snap-rule-root', conceptId: 'concept-public', snapshotId: 'snap-rule-blocked', label: 'LEAK_RULE_SNAPSHOT_OCC' },
          ],
          referenceEdges: [],
        },

        // 9d. snapshot-doc node for rootConceptId-blocked snapshot
        {
          id: 'doc-snap-root-concept-bad',
          type: 'snapshot',
          snapshotId: 'snap-root-concept-bad',
          subjectId: 'concept-public',
          rootConceptId: 'concept-rev-bad',
          label: 'LEAK_ROOT_CONCEPT_DOC',
          occurrences: [],
          referenceEdges: [],
        },

        // Tombstone root target
        { id: 'fact-tomb-root', type: 'fact', about: 'concept-public', value: 'LEAK_TOMB_ROOT' },

        // Public kept concept WITH nested relations & relationEdges touching blocked IDs!
        {
          id: 'concept-public',
          type: 'concept',
          label: 'PUBLIC_KEEP_CONCEPT',
          relations: {
            keepAndPrune: ['concept-peer-public', 'concept-rev-bad', 'fact-memory-forbid'],
            allBlockedBucket: ['concept-rev-bad', 'fact-tomb-root'],
            singleBlocked: 'concept-rule-subject-blocked',
            singleKeep: 'concept-peer-public',
            nestedMap: {
              'concept-rev-bad': { note: 'LEAK_NESTED_MAP_BLOCKED_KEY' },
              'concept-peer-public': { note: 'KEEP_NESTED_MAP_PUBLIC' },
            },
          },
          relationEdges: [
            { id: 'rel-ok', source: 'concept-public', target: 'concept-peer-public', relation: 'links' },
            { id: 'rel-bad-target', source: 'concept-public', target: 'concept-rev-bad', relation: 'LEAK_REL_EDGE_TARGET' },
            { id: 'rel-bad-targetId', sourceId: 'concept-public', targetId: 'fact-memory-forbid', relation: 'LEAK_REL_EDGE_TARGET_ID' },
            { id: 'rel-bad-fromTo', fromRef: 'occ-pub-root', toRef: 'occ-nested-prohibited', relation: 'LEAK_REL_EDGE_FROM_TO' },
            { id: 'rel-self-prohibited', source: 'concept-public', target: 'concept-peer-public', prohibited: true, relation: 'LEAK_REL_EDGE_SELF' },
          ],
        },
        {
          id: 'concept-peer-public',
          type: 'concept',
          label: 'PUBLIC_PEER_CONCEPT',
        },
        {
          id: 'fact-public-keep',
          type: 'fact',
          about: 'concept-public',
          value: 'PUBLIC_FACT_SURVIVES',
        },

        // Public kept snapshot-doc node WITH nested node.occurrences & node.referenceEdges (Leaks 3 & 4 + reverse order!)
        {
          id: 'doc-snap-public',
          type: 'snapshot',
          snapshotId: 'snap-public',
          subjectId: 'concept-public',
          snapshotStatus: 'active',
          rootRef: 'occ-pub-root',
          label: 'PUBLIC_SNAP_DOC',
          occurrences: [
            { refId: 'occ-pub-root', conceptId: 'concept-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: null, label: 'PUBLIC_OCC_ROOT' },
            // Reverse-ordered nested child BEFORE its blocked parent!
            { refId: 'occ-nested-rev-child', conceptId: 'concept-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: 'occ-nested-prohibited', label: 'LEAK_NODE_NESTED_REV_CHILD' },
            { refId: 'occ-nested-prohibited', conceptId: 'concept-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: 'occ-pub-root', prohibited: true, label: 'LEAK_NODE_NESTED_PROHIBITED' },
            { refId: 'occ-nested-bad-concept', conceptId: 'concept-rev-bad', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: 'occ-pub-root', label: 'LEAK_NODE_NESTED_BAD_CONCEPT' },
            { refId: 'occ-rule-blocked', conceptId: 'concept-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: 'occ-pub-root', label: 'LEAK_RULE_REF_ID_OCC' },
            { refId: 'occ-pub-child', conceptId: 'concept-peer-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: 'occ-pub-root', label: 'PUBLIC_OCC_CHILD' },
          ],
          referenceEdges: [
            { id: 'nref-ok', fromRef: 'occ-pub-root', toRef: 'occ-pub-child', sourceRef: 'occ-pub-root', targetRef: 'occ-pub-child', declaredBy: 'doc-snap-public', relation: 'PUBLIC_REF_EDGE' },
            { id: 'nref-bad-fromTo', fromRef: 'occ-pub-root', toRef: 'occ-nested-rev-child', declaredBy: 'doc-snap-public', relation: 'LEAK_NODE_REF_FROM_TO' },
            { id: 'nref-bad-rule', sourceRef: 'occ-pub-root', targetRef: 'occ-rule-blocked', declaredBy: 'doc-snap-public', relation: 'LEAK_NODE_REF_RULE' },
          ],
        },
      ],
      facts: [
        // Reverse-ordered dependent facts in top-level `facts`
        { id: 'top-fact-rev-child', about: 'top-fact-rev-parent', value: 'LEAK_TOP_FACT_REV_CHILD' },
        { id: 'top-fact-rev-parent', partId: 'concept-rev-bad', value: 'LEAK_TOP_FACT_REV_PARENT' },
        { id: 'top-fact-ok', about: 'concept-public', value: 'PUBLIC_TOP_FACT' },
      ],
      snapshots: [
        // Blocked by snapshotStatus on its doc node
        {
          snapshotId: 'snap-status-tomb',
          id: 'doc-snap-status-tomb',
          subjectId: 'concept-public',
          status: 'active',
          rootRef: 'occ-status-tomb-root',
          occurrences: [
            { refId: 'occ-status-tomb-root', conceptId: 'concept-public', snapshotId: 'snap-status-tomb', label: 'LEAK_SNAP_STATUS_TOMB_SNAP_OCC' },
          ],
          referenceEdges: [],
        },
        // Blocked by rule.snapshotId
        {
          snapshotId: 'snap-rule-blocked',
          id: 'doc-snap-rule-blocked',
          subjectId: 'concept-public',
          status: 'active',
          rootRef: 'occ-snap-rule-root',
          occurrences: [],
          referenceEdges: [],
        },
        // Blocked by rootConceptId
        {
          snapshotId: 'snap-root-concept-bad',
          id: 'doc-snap-root-concept-bad',
          subjectId: 'concept-public',
          rootConceptId: 'concept-rev-bad',
          status: 'active',
          occurrences: [],
          referenceEdges: [],
        },
        // Blocked by snap.conceptId
        {
          snapshotId: 'snap-concept-id-bad',
          id: 'doc-snap-concept-id-bad',
          subjectId: 'concept-public',
          conceptId: 'concept-rule-subject-blocked',
          status: 'active',
          occurrences: [],
          referenceEdges: [],
        },
        // Public kept snapshot WITH nested snapshot.occurrences & snapshot.referenceEdges (Leaks 1 & 2!)
        {
          snapshotId: 'snap-public',
          id: 'doc-snap-public',
          subjectId: 'concept-public',
          status: 'active',
          rootRef: 'occ-pub-root',
          occurrences: [
            { refId: 'occ-pub-root', conceptId: 'concept-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: null, label: 'PUBLIC_OCC_ROOT' },
            { refId: 'occ-nested-rev-child', conceptId: 'concept-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: 'occ-nested-prohibited', label: 'LEAK_SNAP_NESTED_REV_CHILD' },
            { refId: 'occ-nested-prohibited', conceptId: 'concept-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: 'occ-pub-root', prohibited: true, label: 'LEAK_SNAP_NESTED_PROHIBITED' },
            { refId: 'occ-nested-bad-concept', conceptId: 'concept-rev-bad', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: 'occ-pub-root', label: 'LEAK_SNAP_NESTED_BAD_CONCEPT' },
            { refId: 'occ-rule-blocked', conceptId: 'concept-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: 'occ-pub-root', label: 'LEAK_SNAP_RULE_REF_ID' },
            { refId: 'occ-pub-child', conceptId: 'concept-peer-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: 'occ-pub-root', label: 'PUBLIC_OCC_CHILD' },
          ],
          referenceEdges: [
            { id: 'sref-ok', fromRef: 'occ-pub-root', toRef: 'occ-pub-child', sourceRef: 'occ-pub-root', targetRef: 'occ-pub-child', declaredBy: 'doc-snap-public', relation: 'PUBLIC_SNAP_REF' },
            { id: 'sref-bad-fromTo', fromRef: 'occ-nested-prohibited', toRef: 'occ-pub-child', declaredBy: 'doc-snap-public', relation: 'LEAK_SNAP_REF_FROM_TO' },
            { id: 'sref-bad-rev', fromRef: 'occ-pub-root', toRef: 'occ-nested-rev-child', declaredBy: 'doc-snap-public', relation: 'LEAK_SNAP_REF_REV_CHILD' },
          ],
        },
      ],
      occurrences: [
        { refId: 'occ-pub-root', conceptId: 'concept-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: null, label: 'PUBLIC_OCC_ROOT' },
        { refId: 'occ-pub-child', conceptId: 'concept-peer-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-public', parentRef: 'occ-pub-root', label: 'PUBLIC_OCC_CHILD' },
        // Top-level reverse-ordered child of snapshotDocId-blocked occ
        { refId: 'occ-top-rev-child', conceptId: 'concept-public', snapshotId: 'snap-public', parentRef: 'occ-top-snapdoc-bad', label: 'LEAK_TOP_OCC_REV_CHILD' },
        { refId: 'occ-top-snapdoc-bad', conceptId: 'concept-public', snapshotId: 'snap-public', snapshotDocId: 'doc-snap-status-tomb', label: 'LEAK_TOP_OCC_SNAPDOC' },
        { refId: 'occ-top-subject-bad', conceptId: 'concept-public', snapshotId: 'snap-public', subjectId: 'concept-rule-subject-blocked', label: 'LEAK_TOP_OCC_SUBJECT' },
      ],
      edges: [
        { id: 'edge-pub', source: 'concept-public', target: 'concept-peer-public', relation: 'relates' },
        { id: 'edge-rev-grandchild', source: 'concept-public', target: 'fact-rev-grandchild', relation: 'LEAK_EDGE_REV' },
        { id: 'edge-mem-forbid', source: 'concept-public', target: 'fact-memory-forbid', relation: 'LEAK_EDGE_MEM_FORBID' },
      ],
      referenceEdges: [
        { id: 'tref-ok', fromRef: 'occ-pub-root', toRef: 'occ-pub-child', sourceRef: 'occ-pub-root', targetRef: 'occ-pub-child', declaredBy: 'doc-snap-public', relation: 'PUBLIC_TOP_REF' },
        { id: 'tref-bad-fromTo', fromRef: 'occ-pub-root', toRef: 'occ-top-rev-child', declaredBy: 'doc-snap-public', relation: 'LEAK_TOP_REF_FROM_TO' },
      ],
    }

    const rawSnapshotBefore = JSON.stringify(rawGraph)

    const broker = createOwnerResourceBroker({
      registry,
      ontologyReader: () => rawGraph,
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

    // Input graph MUST NOT be mutated in place
    assert.equal(JSON.stringify(rawGraph), rawSnapshotBefore, 'filterOntologyPayload must not mutate caller graph')

    // Sensitive root keys omitted
    for (const k of ['membrainLog', 'prohibitions', 'tombstones', 'doNotRemember', 'forbidRules']) {
      assert.equal(Object.hasOwn(data, k), false, `must omit root key: ${k}`)
    }

    // Recomputed nodeCount & edgeCount
    assert.deepEqual(data.nodes.map(n => n.id), ['concept-public', 'concept-peer-public', 'fact-public-keep', 'doc-snap-public'])
    assert.equal(data.nodeCount, data.nodes.length, 'nodeCount must be recomputed after filtering')
    assert.deepEqual(data.edges.map(e => e.id), ['edge-pub'])
    assert.equal(data.edgeCount, data.edges.length, 'edgeCount must be recomputed after filtering')

    // Top-level facts, snapshots, occurrences, referenceEdges
    assert.deepEqual(data.facts.map(f => f.id), ['top-fact-ok'])
    assert.deepEqual(data.snapshots.map(s => s.snapshotId), ['snap-public'])
    assert.deepEqual(data.occurrences.map(o => o.refId), ['occ-pub-root', 'occ-pub-child'])
    assert.deepEqual(data.referenceEdges.map(r => r.id), ['tref-ok'])

    // Nested snapshot.occurrences & snapshot.referenceEdges sanitized
    const keptSnap = data.snapshots[0]
    assert.deepEqual(keptSnap.occurrences.map(o => o.refId), ['occ-pub-root', 'occ-pub-child'])
    assert.deepEqual(keptSnap.referenceEdges.map(r => r.id), ['sref-ok'])

    // Nested snapshot-doc node.occurrences & node.referenceEdges sanitized
    const keptSnapDoc = data.nodes.find(n => n.id === 'doc-snap-public')
    assert.deepEqual(keptSnapDoc.occurrences.map(o => o.refId), ['occ-pub-root', 'occ-pub-child'])
    assert.deepEqual(keptSnapDoc.referenceEdges.map(r => r.id), ['nref-ok'])

    // Nested node.relations & node.relationEdges sanitized (empty bucket deleted!)
    const keptConcept = data.nodes.find(n => n.id === 'concept-public')
    assert.deepEqual(keptConcept.relations.keepAndPrune, ['concept-peer-public'])
    assert.equal(Object.hasOwn(keptConcept.relations, 'allBlockedBucket'), false, 'empty pruned relation bucket must be deleted')
    assert.equal(Object.hasOwn(keptConcept.relations, 'singleBlocked'), false, 'blocked single relation ref must be deleted')
    assert.equal(keptConcept.relations.singleKeep, 'concept-peer-public')
    assert.deepEqual(keptConcept.relations.nestedMap, { 'concept-peer-public': { note: 'KEEP_NESTED_MAP_PUBLIC' } })
    assert.deepEqual(keptConcept.relationEdges.map(e => e.id), ['rel-ok'])

    // Zero leak needles anywhere in serialized payload
    const serialized = JSON.stringify(data)
    assert.equal(serialized.includes('LEAK_'), false, `Found leaked token in filtered ontology payload: ${serialized}`)
    assert.equal(serialized.includes('concept-rev-bad'), false)
    assert.equal(serialized.includes('fact-memory-forbid'), false)
    assert.equal(serialized.includes('occ-nested-prohibited'), false)
    assert.equal(serialized.includes('occ-nested-rev-child'), false)
    assert.equal(serialized.includes('occ-rule-blocked'), false)
    assert.equal(serialized.includes('snap-rule-blocked'), false)
    assert.equal(serialized.includes('snap-status-tomb'), false)

    // Positive controls survived
    assert.ok(serialized.includes('PUBLIC_KEEP_CONCEPT'))
    assert.ok(serialized.includes('PUBLIC_FACT_SURVIVES'))
    assert.ok(serialized.includes('PUBLIC_OCC_CHILD'))
  } finally {
    cleanupPrivateTmpDir(tmpRoot, 'w32-1-unit-')
  }
})

test('#W32-1 (unit): redacted flag is true even when ONLY nested snapshot/node items are stripped', async () => {
  const tmpRoot = createPrivateTmpDir('w32-1-nested-redacted-')
  try {
    const registry = openVpcSessionRegistry({ dataDir: path.join(tmpRoot, 'data') })
    const session = registry.createSession({
      vpcId: 'vpc:w32-onto-nested-only',
      label: 'W32 Nested Only',
      agentProfileId: 'qa-agent',
      computeAccount: 'acct:qa',
      lease: { allowTools: ['ontology_read'], allowPaths: [], allowBoardIds: [] },
    })

    const broker = createOwnerResourceBroker({
      registry,
      ontologyReader: () => ({
        schemaVersion: 1,
        nodes: [
          {
            id: 'c-pub',
            type: 'concept',
            label: 'Public',
            relationEdges: [
              { id: 're-ok', source: 'c-pub', target: 'c-pub', relation: 'self' },
              { id: 're-bad', source: 'c-pub', target: 'c-pub', prohibited: true, relation: 'LEAK_ONLY_NESTED' },
            ],
          },
        ],
        snapshots: [
          {
            snapshotId: 'snap-1',
            id: 'doc-1',
            subjectId: 'c-pub',
            status: 'active',
            occurrences: [
              { refId: 'occ-1', conceptId: 'c-pub', snapshotId: 'snap-1', label: 'OK' },
              { refId: 'occ-2', conceptId: 'c-pub', snapshotId: 'snap-1', prohibited: true, label: 'LEAK_ONLY_SNAP_OCC' },
            ],
            referenceEdges: [
              { id: 'ref-bad', fromRef: 'occ-1', toRef: 'occ-2', relation: 'LEAK_ONLY_SNAP_REF' },
            ],
          },
        ],
        edges: [],
        occurrences: [],
        referenceEdges: [],
      }),
    })

    const res = await broker.executeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool: 'ontology_read',
      params: {},
    })
    assert.equal(res.ok, true)
    assert.equal(res.redacted, true, 'strippedCount must increment when nested entries are pruned')
    assert.equal(res.receipt.redacted, true)
    assert.deepEqual(res.data.nodes[0].relationEdges.map(e => e.id), ['re-ok'])
    assert.deepEqual(res.data.snapshots[0].occurrences.map(o => o.refId), ['occ-1'])
    assert.deepEqual(res.data.snapshots[0].referenceEdges, [])
    assert.equal(JSON.stringify(res.data).includes('LEAK_'), false)
  } finally {
    cleanupPrivateTmpDir(tmpRoot, 'w32-1-nested-redacted-')
  }
})

// ============================================================================
// #W32-1 (Live Bridge): Validated SQLite Ontology Graph with Nested Snapshots
// ============================================================================

test('#W32-1 (live bridge): real ontology SQLite store graph with nested snapshot/doc occurrences & referenceEdges strips prohibited entries cleanly', async () => {
  const tmpRoot = createPrivateTmpDir('w32-1-live-')
  const dataDir = path.join(tmpRoot, 'data')
  const profileDir = path.join(tmpRoot, 'firefox-profile')
  fs.mkdirSync(dataDir, { mode: 0o700 })
  fs.mkdirSync(profileDir, { mode: 0o700 })
  fs.writeFileSync(path.join(profileDir, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 })

  const ontoBinding = prepareOntologyProfileBinding({ profilePath: profileDir, dataDir })
  const { dbPath: ontoDbPath } = ontologyStoragePaths({ dataDir, profileId: ontoBinding.profileId })

  const occRoot = {
    refId: 'occ-root',
    conceptId: 'concept-public',
    snapshotId: 'snap-main',
    snapshotDocId: 'doc-snap-main',
    subjectId: 'concept-public',
    timeSlice: '2026-12',
    status: 'active',
    parentRef: null,
    layer: 'virtual',
    relation: 'root',
    label: 'LIVE_PUBLIC_OCC_ROOT',
  }
  const occSecret = {
    refId: 'occ-secret',
    conceptId: 'concept-prohibited',
    snapshotId: 'snap-main',
    snapshotDocId: 'doc-snap-main',
    subjectId: 'concept-public',
    timeSlice: '2026-12',
    status: 'active',
    parentRef: 'occ-root',
    layer: 'virtual',
    relation: 'mentions',
    label: 'LIVE_LEAK_NESTED_OCC_SECRET',
  }
  const occSecretChild = {
    refId: 'occ-secret-child',
    conceptId: 'concept-public',
    snapshotId: 'snap-main',
    snapshotDocId: 'doc-snap-main',
    subjectId: 'concept-public',
    timeSlice: '2026-12',
    status: 'active',
    parentRef: 'occ-secret',
    layer: 'virtual',
    relation: 'detail',
    label: 'LIVE_LEAK_NESTED_OCC_CHILD',
  }
  const occPublicChild = {
    refId: 'occ-pub-child',
    conceptId: 'concept-peer',
    snapshotId: 'snap-main',
    snapshotDocId: 'doc-snap-main',
    subjectId: 'concept-public',
    timeSlice: '2026-12',
    status: 'active',
    parentRef: 'occ-root',
    layer: 'virtual',
    relation: 'supports',
    label: 'LIVE_PUBLIC_OCC_CHILD',
  }
  const refOk = {
    id: 'ref-pub',
    sourceRef: 'occ-root',
    targetRef: 'occ-pub-child',
    fromRef: 'occ-root',
    toRef: 'occ-pub-child',
    declaredBy: 'doc-snap-main',
    relation: 'links',
  }
  const refBad = {
    id: 'ref-secret',
    sourceRef: 'occ-root',
    targetRef: 'occ-secret-child',
    fromRef: 'occ-root',
    toRef: 'occ-secret-child',
    declaredBy: 'doc-snap-main',
    relation: 'LIVE_LEAK_NESTED_REF_EDGE',
  }

  const seedStore = openOntologyStore({ dbPath: ontoDbPath })
  try {
    seedStore.importGraph({
      schemaVersion: 1,
      nodeCount: 4,
      edgeCount: 2,
      nodes: [
        {
          id: 'concept-public',
          type: 'concept',
          label: 'LIVE_PUBLIC_CONCEPT',
          relations: {
            links: ['concept-peer', 'concept-prohibited'],
            secretOnly: ['concept-prohibited'],
          },
          relationEdges: [
            { id: 're-pub', source: 'concept-public', target: 'concept-peer', relation: 'links' },
            { id: 're-bad', source: 'concept-public', target: 'concept-prohibited', relation: 'LIVE_LEAK_REL_EDGE' },
          ],
        },
        { id: 'concept-peer', type: 'concept', label: 'LIVE_PEER_CONCEPT' },
        { id: 'concept-prohibited', type: 'concept', label: 'LIVE_LEAK_PROHIBITED_CONCEPT', prohibited: true },
        {
          id: 'doc-snap-main',
          type: 'snapshot',
          label: 'LIVE_PUBLIC_SNAP_DOC',
          snapshotId: 'snap-main',
          subjectId: 'concept-public',
          timeSlice: '2026-12',
          snapshotStatus: 'active',
          rootRef: 'occ-root',
          continuesFrom: null,
          occurrences: [occRoot, occSecretChild, occSecret, occPublicChild],
          referenceEdges: [refOk, refBad],
        },
      ],
      edges: [
        { id: 'e-pub', source: 'concept-public', target: 'concept-peer', relation: 'links', declaredBy: null },
        { id: 'e-bad', source: 'concept-public', target: 'concept-prohibited', relation: 'LIVE_LEAK_TOP_EDGE', declaredBy: null },
      ],
      snapshots: [
        {
          snapshotId: 'snap-main',
          id: 'doc-snap-main',
          subjectId: 'concept-public',
          timeSlice: '2026-12',
          status: 'active',
          rootRef: 'occ-root',
          continuesFrom: null,
          occurrences: [occRoot, occSecretChild, occSecret, occPublicChild],
          referenceEdges: [refOk, refBad],
        },
      ],
      occurrences: [occRoot, occSecretChild, occSecret, occPublicChild],
      referenceEdges: [refOk, refBad],
    })
  } finally {
    seedStore.close()
  }

  let bridge = null
  try {
    bridge = await spawnIsolatedBridge({ dataDir, firefoxProfile: profileDir })
    const createVpc = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
      vpcId: 'vpc:w32-live-onto',
      label: 'W32 Live Ontology VPC',
      agentProfileId: 'w32-agent',
      computeAccount: 'local:w32',
      lease: { allowTools: ['ontology_read'], allowPaths: [], allowBoardIds: [] },
    })
    assert.equal(createVpc.status, 201)

    const feed = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw32-live-onto/feed', {
      tool: 'ontology_read',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(feed.status, 200, `Live ontology_read failed: ${feed.text}`)
    const data = feed.json.feed.data
    assert.equal(feed.json.feed.redacted, true)
    assert.equal(data.nodeCount, data.nodes.length)
    assert.equal(data.edgeCount, data.edges.length)
    assert.deepEqual(data.snapshots[0].occurrences.map(o => o.refId), ['occ-root', 'occ-pub-child'])
    assert.deepEqual(data.snapshots[0].referenceEdges.map(r => r.id), ['ref-pub'])
    const docNode = data.nodes.find(n => n.id === 'doc-snap-main')
    assert.deepEqual(docNode.occurrences.map(o => o.refId), ['occ-root', 'occ-pub-child'])
    assert.deepEqual(docNode.referenceEdges.map(r => r.id), ['ref-pub'])
    const pubConcept = data.nodes.find(n => n.id === 'concept-public')
    assert.deepEqual(pubConcept.relations, { links: ['concept-peer'] })
    assert.deepEqual(pubConcept.relationEdges.map(e => e.id), ['re-pub'])
    assert.equal(feed.text.includes('LIVE_LEAK_'), false, `Live ontology_read leaked prohibited nested data: ${feed.text}`)
    assert.equal(feed.text.includes('occ-secret'), false)
    assert.ok(feed.text.includes('LIVE_PUBLIC_OCC_CHILD'))
  } finally {
    await bridge?.stop()
    cleanupPrivateTmpDir(tmpRoot, 'w32-1-live-')
  }
})

// ============================================================================
// #W32-2 (P1 — Live Bridge): `isAuthOpaqueUrl` `??` Short-Circuit Fix
// ============================================================================

test('#W32-2 (live bridge): deskInspector checks ALL URL candidates when runtimeState.uri is empty string or benign', async () => {
  const tmpRoot = createPrivateTmpDir('w32-2-live-')
  const dataDir = path.join(tmpRoot, 'data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  let bridge = null
  try {
    bridge = await spawnIsolatedBridge({ dataDir })
    assert.equal(bridge.health.ok, true)

    const createVpc = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
      vpcId: 'vpc:w32-auth-url',
      label: 'W32 Auth URL Check',
      agentProfileId: 'w32-agent',
      computeAccount: 'local:w32',
      lease: { allowTools: ['desk_inspect'], allowPaths: [], allowBoardIds: ['board-public'] },
    })
    assert.equal(createVpc.status, 201)

    const saveDesk = await bridgeJson(bridge.baseUrl, 'PUT', '/v1/desk/current', {
      parentGeneration: null,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-public', title: 'Public Engineering Board' },
        cards: [
          {
            id: 'c-pub-safe',
            type: 'browser',
            title: 'PUBLIC_DOCS_SAFE_TAB',
            runtimeState: { uri: 'https://docs.example.com/architecture' },
          },
          {
            id: 'c-empty-rs-claude',
            type: 'browser',
            title: 'LEAK_EMPTY_RS_URI_CLAUDE_LOGIN',
            runtimeState: { uri: '' },
            sourceRef: { uri: 'https://claude.ai/login' },
          },
          {
            id: 'c-blank-rs-openai',
            type: 'browser',
            title: 'LEAK_BLANK_RS_URI_OPENAI_AUTH',
            runtimeState: { uri: 'about:blank' },
            sourceRef: { url: 'https://auth.openai.com/authorize' },
          },
          {
            id: 'c-empty-both-card-url',
            type: 'browser',
            title: 'LEAK_CARD_URL_CHATGPT_AUTH',
            runtimeState: { uri: '', url: '' },
            sourceRef: { uri: '', url: '' },
            url: 'https://chatgpt.com/auth/login',
          },
          {
            id: 'c-wrapped-view-source',
            type: 'browser',
            title: 'LEAK_WRAPPED_VIEW_SOURCE_CLAUDE',
            runtimeState: { uri: '' },
            sourceRef: { uri: 'view-source:https://claude.ai/login' },
          },
        ],
      },
    })
    assert.equal(saveDesk.status, 201, `PUT /v1/desk/current failed: ${saveDesk.text}`)

    const inspect = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw32-auth-url/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(inspect.status, 200, `desk_inspect failed: ${inspect.text}`)
    assert.deepEqual(inspect.json.feed.data.cards.map(c => c.cardId), ['c-pub-safe'])
    for (const needle of [
      'LEAK_EMPTY_RS_URI_CLAUDE_LOGIN',
      'LEAK_BLANK_RS_URI_OPENAI_AUTH',
      'LEAK_CARD_URL_CHATGPT_AUTH',
      'LEAK_WRAPPED_VIEW_SOURCE_CLAUDE',
      'claude.ai',
      'auth.openai.com',
      'chatgpt.com',
    ]) {
      assert.equal(inspect.text.includes(needle), false, `desk_inspect leaked auth-opaque card: ${needle}`)
    }
    assert.ok(inspect.text.includes('PUBLIC_DOCS_SAFE_TAB'))
  } finally {
    await bridge?.stop()
    cleanupPrivateTmpDir(tmpRoot, 'w32-2-live-')
  }
})

// ============================================================================
// #W32-3 (P1 — Live Bridge): `screenSnapshot` Cross-Board Fail-Closed Guard & Per-Window Filtering
// ============================================================================

test('#W32-3 (live bridge): deskInspector fails closed on missing activeBoard/deskBoardTitle and filters per-window win.board mismatches', async () => {
  const tmpRoot = createPrivateTmpDir('w32-3-live-')
  const dataDir = path.join(tmpRoot, 'data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  let bridge = null
  try {
    bridge = await spawnIsolatedBridge({ dataDir })
    assert.equal(bridge.health.ok, true)

    const createVpc = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
      vpcId: 'vpc:w32-snap-guard',
      label: 'W32 Screen Snapshot Guard',
      agentProfileId: 'w32-agent',
      computeAccount: 'local:w32',
      lease: { allowTools: ['desk_inspect'], allowPaths: [], allowBoardIds: ['board-public'] },
    })
    assert.equal(createVpc.status, 201)

    // Case A: deskCurrent has leased board-public with title, but screenSnapshot has MISSING activeBoard ('')
    //         -> MUST FAIL CLOSED (HTTP 403 FORBIDDEN_BOARD_SCOPE)!
    const saveDesk1 = await bridgeJson(bridge.baseUrl, 'PUT', '/v1/desk/current', {
      parentGeneration: null,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-public', title: 'Public Board' },
        cards: [{ id: 'desk-1', type: 'memo', title: 'Desk Public Card' }],
      },
    })
    assert.equal(saveDesk1.status, 201)
    let gen = saveDesk1.json.generation

    const putSnapMissingTitle = await bridgeJson(bridge.baseUrl, 'POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: '',
      windows: [
        { id: 'win-unlabeled', kind: 'memo', title: 'LEAK_MISSING_SNAP_ACTIVE_BOARD', rect: { x: 0, y: 0, width: 200, height: 150 } },
      ],
    })
    assert.equal(putSnapMissingTitle.status, 200)

    const resMissingSnapTitle = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw32-snap-guard/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(resMissingSnapTitle.status, 403, `Missing snapBoardTitle MUST fail closed, got ${resMissingSnapTitle.status}: ${resMissingSnapTitle.text}`)
    assert.equal(resMissingSnapTitle.json.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(resMissingSnapTitle.text.includes('LEAK_MISSING_SNAP_ACTIVE_BOARD'), false)

    // Case B: deskCurrent has leased board-public WITHOUT title (missing deskBoardTitle),
    //         and screenSnapshot has activeBoard: 'Executive Secret Board' (does NOT match board-public)
    //         -> MUST FAIL CLOSED (HTTP 403 FORBIDDEN_BOARD_SCOPE)!
    const saveDeskNoTitle = await bridgeJson(bridge.baseUrl, 'PUT', '/v1/desk/current', {
      parentGeneration: gen,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-public' },
        cards: [{ id: 'desk-2', type: 'memo', title: 'Desk Untitled Public Card' }],
      },
    })
    assert.equal(saveDeskNoTitle.status, 201)
    gen = saveDeskNoTitle.json.generation

    const putSnapOtherBoard = await bridgeJson(bridge.baseUrl, 'POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: 'Executive Secret Board',
      windows: [
        { id: 'win-sec-other', kind: 'memo', title: 'LEAK_MISSING_DESK_TITLE_SECRET_WIN', rect: { x: 0, y: 0, width: 200, height: 150 } },
      ],
    })
    assert.equal(putSnapOtherBoard.status, 200)

    const resMissingDeskTitle = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw32-snap-guard/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(resMissingDeskTitle.status, 403, `Missing deskBoardTitle with non-matching snapBoardTitle MUST fail closed, got ${resMissingDeskTitle.status}: ${resMissingDeskTitle.text}`)
    assert.equal(resMissingDeskTitle.json.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(resMissingDeskTitle.text.includes('LEAK_MISSING_DESK_TITLE_SECRET_WIN'), false)

    // Case C (positive control): deskBoardTitle missing, BUT snapBoardTitle === activeBoardId ('board-public') -> 200 OK!
    const putSnapMatchesId = await bridgeJson(bridge.baseUrl, 'POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: 'board-public',
      windows: [
        { id: 'win-id-confirmed', kind: 'memo', title: 'PUBLIC_ID_CONFIRMED_WIN', board: 'board-public', rect: { x: 0, y: 0, width: 200, height: 150 } },
      ],
    })
    assert.equal(putSnapMatchesId.status, 200)

    const resIdConfirmed = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw32-snap-guard/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(resIdConfirmed.status, 200, `Exact activeBoardId confirmation should succeed: ${resIdConfirmed.text}`)
    assert.deepEqual(resIdConfirmed.json.feed.data.cards.map(c => c.cardId), ['win-id-confirmed'])

    // Case D: Matching activeBoard title, but individual windows carry foreign `win.board` or forbidden kind
    //         -> ONLY matching/unscoped public windows survive!
    const saveDeskWithTitle = await bridgeJson(bridge.baseUrl, 'PUT', '/v1/desk/current', {
      parentGeneration: gen,
      reason: 'explicit',
      state: {
        agenda: { id: 'board-public', title: 'Public Board' },
        cards: [{ id: 'desk-3', type: 'memo', title: 'Desk Public Card' }],
      },
    })
    assert.equal(saveDeskWithTitle.status, 201)

    const putSnapMixedWindows = await bridgeJson(bridge.baseUrl, 'POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: 'Public Board',
      windows: [
        { id: 'win-ok-title', kind: 'memo', title: 'PUBLIC_WIN_TITLE_MATCH', board: 'Public Board', rect: { x: 0, y: 0, width: 200, height: 150 } },
        { id: 'win-ok-id', kind: 'memo', title: 'PUBLIC_WIN_ID_MATCH', board: 'board-public', rect: { x: 0, y: 0, width: 200, height: 150 } },
        { id: 'win-ok-blank', kind: 'memo', title: 'PUBLIC_WIN_NO_BOARD', rect: { x: 0, y: 0, width: 200, height: 150 } },
        { id: 'win-foreign-1', kind: 'memo', title: 'LEAK_WIN_FOREIGN_BOARD_NAME', board: 'Executive Secret Board', rect: { x: 0, y: 0, width: 200, height: 150 } },
        { id: 'win-foreign-2', kind: 'browser', title: 'LEAK_WIN_FOREIGN_BOARD_ID', board: 'board-secret', rect: { x: 0, y: 0, width: 200, height: 150 } },
        { id: 'win-dm-kind', kind: 'owner_private_dm', title: 'LEAK_WIN_PRIVATE_DM_KIND', board: 'Public Board', rect: { x: 0, y: 0, width: 200, height: 150 } },
        { id: 'win-opaque', kind: 'browser', title: 'LEAK_WIN_OPAQUE_FLAG', opaque: true, board: 'Public Board', rect: { x: 0, y: 0, width: 200, height: 150 } },
      ],
    })
    assert.equal(putSnapMixedWindows.status, 200)

    const resMixed = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw32-snap-guard/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(resMixed.status, 200, `Mixed windows inspect failed: ${resMixed.text}`)
    assert.deepEqual(
      resMixed.json.feed.data.cards.map(c => c.cardId),
      ['win-ok-title', 'win-ok-id', 'win-ok-blank'],
    )
    for (const needle of [
      'LEAK_WIN_FOREIGN_BOARD_NAME',
      'LEAK_WIN_FOREIGN_BOARD_ID',
      'LEAK_WIN_PRIVATE_DM_KIND',
      'LEAK_WIN_OPAQUE_FLAG',
    ]) {
      assert.equal(resMixed.text.includes(needle), false, `desk_inspect leaked mismatched/private window: ${needle}`)
    }

    // Case E: Missing activeBoard AND every window also has a foreign win.board -> STILL 403 FORBIDDEN_BOARD_SCOPE (not 200 empty!)
    const putSnapEmptyBoardAllForeign = await bridgeJson(bridge.baseUrl, 'POST', '/v1/screen/snapshot', {
      reason: 'turn',
      capturedAt: Date.now(),
      activeBoard: '',
      windows: [
        { id: 'win-f-only', kind: 'memo', title: 'LEAK_ALL_FOREIGN_NO_ACTIVE_BOARD', board: 'Executive Secret Board', rect: { x: 0, y: 0, width: 200, height: 150 } },
      ],
    })
    assert.equal(putSnapEmptyBoardAllForeign.status, 200)

    const resEmptyBoardAllForeign = await bridgeJson(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aw32-snap-guard/feed', {
      tool: 'desk_inspect',
      leaseRevision: 1,
      params: {},
    })
    assert.equal(resEmptyBoardAllForeign.status, 403)
    assert.equal(resEmptyBoardAllForeign.json.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(resEmptyBoardAllForeign.text.includes('LEAK_ALL_FOREIGN_NO_ACTIVE_BOARD'), false)
  } finally {
    await bridge?.stop()
    cleanupPrivateTmpDir(tmpRoot, 'w32-3-live-')
  }
})

// ============================================================================
// #W32-4 (P1 — Unit): 2D/3D Nested Arrays, Class Instances & Generic Auth-Opaque URLs
// ============================================================================

test('#W32-4 (unit): filterDeskPayload recursively filters 2D/3D nested arrays, class instances, special built-ins, and generic auth-opaque URLs', async () => {
  const tmpRoot = createPrivateTmpDir('w32-4-unit-')
  try {
    const registry = openVpcSessionRegistry({ dataDir: path.join(tmpRoot, 'data') })
    const session = registry.createSession({
      vpcId: 'vpc:w32-desk-nested',
      label: 'W32 Desk Nested',
      agentProfileId: 'qa-agent',
      computeAccount: 'acct:qa',
      lease: {
        allowTools: ['desk_inspect', 'board_read'],
        allowPaths: [],
        allowBoardIds: ['board-alpha'],
      },
    })

    class OpaqueClassCard {
      constructor() {
        this.opaque = true
        this.title = 'LEAK_CLASS_OPAQUE_CARD'
      }
    }
    class AuthUrlClassTab {
      constructor() {
        this.url = 'https://claude.ai/login'
        this.title = 'LEAK_CLASS_AUTH_URL_TAB'
      }
    }
    class WrapperClassBox {
      constructor() {
        this.label = 'KEEP_CLASS_WRAPPER'
        this.cards = [
          { id: 'wc-ok', title: 'KEEP_CLASS_CARD' },
          { id: 'wc-opaque', opaque: true, title: 'LEAK_CLASS_NESTED_CARD' },
        ]
        this.nested = new OpaqueClassCard()
      }
      toJSON() {
        return { hijacked: 'LEAK_CLASS_PROTOTYPE_TOJSON' }
      }
    }
    class ForeignBoardClass {
      constructor() {
        this.id = 'board-secret'
        this.title = 'LEAK_CLASS_FOREIGN_BOARD'
      }
    }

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

    // 1. 2D/3D nested arrays + class instances + generic tabs[] auth-opaque URLs + special built-ins
    nextRaw = {
      boardId: 'board-alpha',
      capturedAt: new Date('2026-12-17T00:00:00.000Z'),
      publicUrlObj: new URL('https://docs.example.com/start'),
      secretUrlObj: new URL('https://claude.ai/login'),
      ignoredRegex: /secret-pattern/gi,
      ignoredBuf: Buffer.from('RAW_BUFFER_BYTES'),
      matrix: [
        [
          { title: 'KEEP_2D_PUBLIC' },
          { title: 'LEAK_2D_OPAQUE', opaque: true },
          { title: 'LEAK_2D_PRIVATE_DM', privateDm: true },
          { title: 'LEAK_2D_AUTH_URL', url: 'https://claude.ai/login' },
          { title: 'LEAK_2D_FOREIGN_BOARD', boardId: 'board-secret' },
          new OpaqueClassCard(),
          new AuthUrlClassTab(),
          [
            { title: 'KEEP_3D_PUBLIC' },
            { title: 'LEAK_3D_AUTH_OPAQUE', authOpaque: true },
            { title: 'LEAK_3D_OPENAI_URL', runtimeState: { uri: 'https://auth.openai.com/login' } },
          ],
        ],
      ],
      tabs: [
        { url: 'https://claude.ai/login', title: 'LEAK_TAB_URL_CLAUDE' },
        { uri: 'https://anthropic.com/console', title: 'LEAK_TAB_URI_ANTHROPIC' },
        { href: 'https://platform.openai.com/api-keys', title: 'LEAK_TAB_HREF_OAI' },
        { runtimeState: { uri: 'https://chatgpt.com/auth/login' }, title: 'LEAK_TAB_RS_CHATGPT' },
        { sourceRef: { url: 'https://auth0.openai.com/u/login' }, title: 'LEAK_TAB_SR_AUTH0' },
        { url: 'https://docs.example.com/guide', title: 'KEEP_TAB_PUBLIC' },
      ],
      activeTab: {
        url: 'https://claude.ai/login',
        title: 'LEAK_ACTIVE_TAB_OBJECT',
      },
      customOpaque: new OpaqueClassCard(),
      customWrapper: new WrapperClassBox(),
    }

    const res = await invoke('desk_inspect', {})
    assert.equal(res.ok, true)
    assert.equal(res.redacted, true)

    const serialized = JSON.stringify(res.data)
    assert.equal(serialized.includes('LEAK_'), false, `filterDeskPayload leaked nested/class/auth-opaque data: ${serialized}`)
    assert.equal(serialized.includes('claude.ai'), false)
    assert.equal(serialized.includes('auth.openai.com'), false)
    assert.equal(serialized.includes('anthropic.com'), false)
    assert.equal(serialized.includes('platform.openai.com'), false)
    assert.equal(serialized.includes('chatgpt.com'), false)
    assert.equal(serialized.includes('RAW_BUFFER_BYTES'), false)

    // Positive controls
    assert.equal(res.data.capturedAt, '2026-12-17T00:00:00.000Z')
    assert.equal(res.data.publicUrlObj, 'https://docs.example.com/start')
    assert.equal(Object.hasOwn(res.data, 'secretUrlObj'), false)
    assert.deepEqual(res.data.tabs, [{ url: 'https://docs.example.com/guide', title: 'KEEP_TAB_PUBLIC' }])
    assert.equal(Object.hasOwn(res.data, 'activeTab'), false)
    assert.equal(Object.hasOwn(res.data, 'customOpaque'), false)
    assert.equal(res.data.customWrapper.label, 'KEEP_CLASS_WRAPPER')
    assert.deepEqual(res.data.customWrapper.cards.map(c => c.id), ['wc-ok'])
    assert.equal(Object.hasOwn(res.data.customWrapper, 'nested'), false)
    assert.deepEqual(res.data.matrix, [[{ title: 'KEEP_2D_PUBLIC' }, [{ title: 'KEEP_3D_PUBLIC' }]]])

    // 2. Class instance used as `raw.board` with unleased board ID -> MUST FAIL CLOSED!
    nextRaw = {
      board: new ForeignBoardClass(),
      cards: [{ id: 'c1', title: 'LEAK_FOREIGN_CLASS_BOARD_CARD' }],
    }
    const rForeignClass = await invoke('desk_inspect', {})
    assert.equal(rForeignClass.ok, false)
    assert.equal(rForeignClass.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(rForeignClass.data, null)
    assert.equal(JSON.stringify(rForeignClass).includes('LEAK_'), false)

    // 3. Class instance with `board: { id: null }` (unscoped) -> MUST FAIL CLOSED!
    class NullIdBoardClass {
      constructor() {
        this.id = null
        this.title = 'LEAK_UNSCOPED_CLASS_BOARD'
      }
    }
    nextRaw = {
      board: new NullIdBoardClass(),
      cards: [{ id: 'c2', title: 'LEAK_UNSCOPED_CLASS_CARD' }],
    }
    const rNullClass = await invoke('desk_inspect', {})
    assert.equal(rNullClass.ok, false)
    assert.equal(rNullClass.code, 'FORBIDDEN_BOARD_SCOPE')
    assert.equal(rNullClass.data, null)
  } finally {
    cleanupPrivateTmpDir(tmpRoot, 'w32-4-unit-')
  }
})

// ============================================================================
// #W32-5 (P2 — Unit): WeakSet Cycle Guard & Visit Budget Diamond-DAG DoS Bound
// ============================================================================

test('#W32-5 (unit): filterDeskPayload & sanitizePayloadValue break self/mutual cycles at depth=1 and bound 24-node diamond DAGs under 50ms', async () => {
  const tmpRoot = createPrivateTmpDir('w32-5-unit-')
  try {
    const registry = openVpcSessionRegistry({ dataDir: path.join(tmpRoot, 'data') })
    const session = registry.createSession({
      vpcId: 'vpc:w32-cycle-dag',
      label: 'W32 Cycle & DAG Guard',
      agentProfileId: 'qa-agent',
      computeAccount: 'acct:qa',
      lease: {
        allowTools: ['desk_inspect', 'ontology_read'],
        allowPaths: [],
        allowBoardIds: ['board-alpha'],
      },
    })

    let nextDeskRaw = null
    let nextOntoRaw = null
    const broker = createOwnerResourceBroker({
      registry,
      deskInspector: () => nextDeskRaw,
      ontologyReader: () => nextOntoRaw,
    })

    const invoke = (tool, params = {}) => broker.executeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool,
      params,
    })

    // 1. 1-node self-cycle -> terminates instantaneously, depth === 1 (NOT depth-25 inflation!)
    const selfCycle = { boardId: 'board-alpha', title: 'Self Cycle Root' }
    selfCycle.self = selfCycle
    nextDeskRaw = selfCycle

    const tSelf0 = performance.now()
    const rSelf = await invoke('desk_inspect', {})
    const tSelfMs = performance.now() - tSelf0
    assert.equal(rSelf.ok, true)
    assert.equal(rSelf.redacted, true)
    assert.equal(rSelf.data.self, '[CYCLE]')
    assert.equal(measureMaxDepth(rSelf.data), 1, 'Self-cycle MUST stop at depth=1 instead of inflating to depth=25')
    assert.ok(tSelfMs < 50, `Self-cycle took too long: ${tSelfMs.toFixed(2)}ms`)

    // 2. Cyclic nested array -> breaks cleanly at depth=2 (root -> nested -> '[CYCLE]')
    const cycArr = ['ok']
    cycArr.push(cycArr)
    nextDeskRaw = { boardId: 'board-alpha', nested: cycArr }
    const rCycArr = await invoke('desk_inspect', {})
    assert.equal(rCycArr.ok, true)
    assert.equal(rCycArr.redacted, true)
    assert.deepEqual(rCycArr.data.nested, ['ok', '[CYCLE]'])

    // 3. Positive control: valid shared non-cyclic sibling refs MUST NOT be falsely marked [CYCLE]
    const sharedMeta = { tag: 'wave32', priority: 1 }
    nextDeskRaw = {
      boardId: 'board-alpha',
      cards: [
        { id: 'c1', title: 'Card 1', meta: sharedMeta },
        { id: 'c2', title: 'Card 2', meta: sharedMeta },
      ],
    }
    const rShared = await invoke('desk_inspect', {})
    assert.equal(rShared.ok, true)
    assert.deepEqual(rShared.data.cards[0].meta, { tag: 'wave32', priority: 1 })
    assert.deepEqual(rShared.data.cards[1].meta, { tag: 'wave32', priority: 1 })

    // 4. 24-node diamond DAG DoS on `desk_inspect` -> MUST terminate in < 50ms (O(budget), NOT O(2^24)!)
    let dagNode = { leaf: 'ok' }
    for (let i = 0; i < 24; i += 1) {
      dagNode = { left: dagNode, right: dagNode }
    }
    nextDeskRaw = { boardId: 'board-alpha', dag: dagNode }

    const tDag0 = performance.now()
    const rDag = await invoke('desk_inspect', {})
    const tDagMs = performance.now() - tDag0
    assert.ok(tDagMs < 50, `24-node diamond DAG on desk_inspect MUST finish in < 50ms, took ${tDagMs.toFixed(2)}ms`)
    assert.ok(
      (rDag.ok === true && rDag.redacted === true) || (rDag.ok === false && rDag.code === 'PAYLOAD_TOO_LARGE'),
      `Expected bounded redacted response or PAYLOAD_TOO_LARGE, got ok=${rDag.ok} code=${rDag.code}`,
    )

    // 5. 24-node diamond DAG DoS on `ontology_read` (`sanitizePayloadValue` visit budget) -> MUST terminate in < 50ms!
    nextOntoRaw = { schemaVersion: 1, nodes: [], edges: [], extraDag: dagNode }
    const tOntoDag0 = performance.now()
    const rOntoDag = await invoke('ontology_read', {})
    const tOntoDagMs = performance.now() - tOntoDag0
    assert.ok(tOntoDagMs < 50, `24-node diamond DAG on ontology_read MUST finish in < 50ms, took ${tOntoDagMs.toFixed(2)}ms`)
    assert.ok(
      (rOntoDag.ok === true && rOntoDag.redacted === true) || (rOntoDag.ok === false && rOntoDag.code === 'PAYLOAD_TOO_LARGE'),
      `Expected bounded redacted response or PAYLOAD_TOO_LARGE, got ok=${rOntoDag.ok} code=${rOntoDag.code}`,
    )
  } finally {
    cleanupPrivateTmpDir(tmpRoot, 'w32-5-unit-')
  }
})
