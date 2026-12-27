/**
 * egdesk-live-wave29-vpc-3session-fuzz-and-restart-e2e.test.mjs
 *
 * Wave 29 (Cycle D7-B) — Real Live Bridge Virtual PC (`vpc:<id>`) HTTP Adversarial
 * Fuzzing, Automatic Lease TTL Expiration, 3-VPC Concurrent 33-Request Storm, and
 * Full `SIGTERM` Cold Restart Persistence Verification Suite:
 *
 *   Test 1 — Real Live Bridge HTTP Adversarial Fuzzing of `/v1/vpc/*` Routes:
 *            * Invalid/traversal/encoded/null-byte/uppercase/short/empty/300-char `vpcId`
 *            * Prototype-pollution payloads (`__proto__`, `constructor.prototype`) across
 *              `/sessions`, `/feed`, `/ontology/propose`, `/lease`, `/source-resolve`,
 *              plus live-bridge `Object.prototype.allowOverwriteHuman` non-pollution proof
 *            * Malformed JSON, non-object JSON (`[]`, `"str"`, `123`, `null`), wrong
 *              `Content-Type`, oversized payload (> 128 KiB, declared + chunked), wrong
 *              HTTP methods (`PUT`/`PATCH`/`DELETE`), unknown sub-routes, missing fields,
 *              cross-origin/spoofed-host forbidden headers (`Origin`, `Sec-Fetch-Site`)
 *            * Cross-VPC privilege escalation (`vpc:beta` ontology-only -> `/feed` 403;
 *              `vpc:alpha` file_read-only -> `/ontology/propose` 403; `repoB`, escaping
 *              file/dir/broken symlinks, `.env`, `.ssh/id_rsa`, `..` traversal -> 403)
 *              with ZERO existence oracle and ZERO local host path leakage
 *   Test 2 — Automatic Lease TTL Expiration Mid-Flight Over Live HTTP (`vpc:ttl-short`):
 *            * Pre-expiry `GET /sessions/:id`, `POST /feed` (redacted), `POST /ontology/propose` -> 200
 *            * Wait past `expiresAt` WITHOUT calling `/revoke` -> automatic `403 LEASE_EXPIRED`
 *              across `/feed` (file_read, file_list, explicit & omitted leaseRevision) and
 *              `/ontology/propose`, plus `GET /sessions/:id` reporting `leaseActive.code === 'LEASE_EXPIRED'`
 *   Test 3 — 3-VPC Concurrent Live Storm (33 Parallel `Promise.all` Requests Against One
 *            SQLite Ontology Store + Real Owner Human-Authored Fact Guard):
 *            * 10 `ontology/propose` from `vpc:storm-a`, 10 from `vpc:storm-b`, 5 from `vpc:storm-c`
 *            * 5 concurrent `file_read` feeds (`vpc:storm-a` -> `repoA`, `vpc:storm-c` -> `repoC`)
 *            * 3 concurrent `allowOverwriteHuman: true` attempts (403) + explicit human replace (409)
 *            * ZERO 500s, ZERO `SQLITE_BUSY`, ZERO lost writes, exact per-VPC provenance in
 *              `GET /ontology/graph`, untouched human fact
 *            * Selective purge of ONLY `vpc:storm-b` (WITHOUT prior `/revoke`!) + archive of
 *              `vpc:storm-c` + keep `vpc:storm-a` active -> P15 survival & purged lease lockdown
 *   Test 4 — Full Live Bridge Cold Restart (`SIGTERM` -> Relaunch on Same `EGDESK_DATA_DIR`,
 *            New Dynamic Port) Persistence Verification across all 4 VPCs, ontology graph,
 *            P15 source resolution, and post-restart resource broker enforcement.
 *
 * Guardrails:
 *   - NEVER touches `the repository root`, live `~/Library/Application Support/eg-desk/`,
 *     or live port `:39218` / `:39219`.
 *   - All temp directories created under `TMPDIR` (`$TMPDIR`) with 0700 and removed in `finally`.
 *   - Zero literal secret patterns in source (all synthetic tokens constructed dynamically).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  OWNER_HOST_ID,
  VPC_ISOLATION_NOTICE,
  VPC_PURGED_SOURCE_NOTICE,
  openVpcSessionRegistry,
} from '../helper/egdesk-vpc-session.mjs'
import {
  BROKER_FORBIDDEN_SCOPES,
  createOwnerResourceBroker,
} from '../helper/egdesk-resource-broker.mjs'
import { prepareOntologyProfileBinding } from '../helper/egdesk-ontology-http.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const BRIDGE_SCRIPT = path.join(APP_DIR, 'helper', 'codex-bridge-server.mjs')
const DEFAULT_ROUND_TMP = os.tmpdir()

// ============================================================================
// Isolation, Subprocess, Raw TCP/HTTP, and Synthetic Secret Helpers
// ============================================================================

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

function createPrivateTmpDir(prefix = 'wave29-vpc-') {
  const base = resolvePrivateTmpBase()
  const raw = fs.mkdtempSync(path.join(base, prefix))
  const canonical = fs.realpathSync.native(raw)
  fs.chmodSync(canonical, 0o700)
  return canonical
}

function cleanupPrivateTmpDir(dir, prefix = 'wave29-vpc-') {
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

function buildDynamicSyntheticSecrets() {
  const apiKey = ['sk', '-proj-', 'Wave29VpcFuzz', '9876543210abcdef'].join('')
  const ghPat = ['ghp', '_', 'Wave29FuzzToken', '1234567890abcdef'].join('')
  const jwt = [
    ['eyJ', 'hbGciOiJIUzI1NiJ9'].join(''),
    ['eyJ', 'zdWIiOiJ3YXZlMjkifQ'].join(''),
    ['Wave29SyntheticSig0123456789abcdef'].join(''),
  ].join('.')
  const bearer = ['Bear', 'er ', jwt].join('')
  const pemBlock = [
    '-----BEGIN ', 'OPENSSH ', 'PRI', 'VATE ', 'KEY-----\n',
    'b3BlbnNzaC1rZXktdjEAAAAAWave29SyntheticKeyBody0123456789\n',
    '-----END ', 'OPENSSH ', 'PRI', 'VATE ', 'KEY-----',
  ].join('')
  const email = ['owner', '.', 'wave29', '@', 'example', '.org'].join('')
  const phone = ['010', '-', '7777', '-', '8888'].join('')
  return { apiKey, ghPat, jwt, bearer, pemBlock, email, phone }
}

function buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile } = {}) {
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave29-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave29-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = 'on'
  env.EGDESK_VPC = '1'
  env.EGDESK_ONTOLOGY_WINDOW_LOG = 'on'
  if (firefoxProfile) {
    env.EGDESK_FIREFOX_PROFILE = firefoxProfile
  }
  return env
}

async function spawnIsolatedBridge({
  dataDir,
  firefoxProfile,
  excludePorts = new Set(),
  bootTimeoutMs = 15000,
} = {}) {
  const bridgePort = await reserveFreeLoopbackPort(excludePorts)
  const used = new Set([...excludePorts, bridgePort])
  const appServerPort = await reserveFreeLoopbackPort(used)
  assert.notEqual(bridgePort, 39218, 'Isolated bridge MUST NEVER bind live port 39218')
  assert.notEqual(appServerPort, 39219, 'Isolated app-server MUST NEVER bind live port 39219')
  assert.notEqual(bridgePort, appServerPort)

  const env = buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile })
  const child = spawn(process.execPath, [BRIDGE_SCRIPT], {
    cwd: APP_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stdoutTail = ''
  let stderrTail = ''
  child.stdout.on('data', chunk => {
    stdoutTail = (stdoutTail + String(chunk)).slice(-4000)
  })
  child.stderr.on('data', chunk => {
    stderrTail = (stderrTail + String(chunk)).slice(-4000)
  })

  const baseUrl = `http://127.0.0.1:${bridgePort}`

  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) {
      return { code: child.exitCode, signal: child.signalCode, durationMs: 0 }
    }
    const t0 = performance.now()
    try { child.kill('SIGTERM') } catch {}
    const info = await new Promise(resolve => {
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        resolve({ code: child.exitCode, signal: 'SIGKILL' })
      }, 6000)
      timer.unref?.()
      child.once('exit', (code, signal) => {
        clearTimeout(timer)
        resolve({ code, signal })
      })
    })
    return { ...info, durationMs: Math.round(performance.now() - t0) }
  }

  let health = null
  const deadline = Date.now() + bootTimeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Isolated codex-bridge-server exited prematurely (code=${child.exitCode}): ${stderrTail}`)
    }
    try {
      const res = await rawHttpRequest({
        port: bridgePort,
        method: 'GET',
        rawPath: '/health',
      })
      if (res.status === 200 && res.json?.ok === true) {
        health = res.json
        break
      }
    } catch {}
    await new Promise(r => setTimeout(r, 80))
  }

  if (!health) {
    await stop()
    throw new Error(`Isolated codex-bridge-server /health timed out (${bootTimeoutMs}ms): ${stderrTail}`)
  }

  return {
    child,
    port: bridgePort,
    appServerPort,
    baseUrl,
    health,
    stop,
    getLogs: () => ({ stdout: stdoutTail, stderr: stderrTail }),
  }
}

/**
 * Low-level HTTP/1.1 client over loopback that preserves exact raw URL paths
 * (no URL normalization), exact raw body bytes, custom Host/Origin/Sec-Fetch-Site
 * headers, and optional chunked transfer encoding.
 */
function rawHttpRequest({
  port,
  method = 'GET',
  rawPath = '/',
  rawBody = undefined,
  headers = {},
  chunked = false,
  omitDefaultOrigin = false,
  timeoutMs = 10000,
} = {}) {
  return new Promise((resolve, reject) => {
    const baseOrigin = `http://127.0.0.1:${port}`
    const finalHeaders = {
      Host: `127.0.0.1:${port}`,
      ...(omitDefaultOrigin ? {} : { Origin: baseOrigin, 'Sec-Fetch-Site': 'same-origin' }),
      ...headers,
    }
    let bodyBuf = null
    if (rawBody !== undefined) {
      bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8')
      const hasContentType = Object.keys(finalHeaders).some(k => k.toLowerCase() === 'content-type')
      if (!hasContentType) {
        finalHeaders['Content-Type'] = 'application/json'
      }
      if (chunked) {
        finalHeaders['Transfer-Encoding'] = 'chunked'
        delete finalHeaders['Content-Length']
      } else if (!Object.keys(finalHeaders).some(k => k.toLowerCase() === 'content-length')) {
        finalHeaders['Content-Length'] = bodyBuf.length
      }
    }

    let settled = false
    const finish = (err, value) => {
      if (settled) return
      settled = true
      if (err) reject(err)
      else resolve(value)
    }

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: rawPath,
        headers: finalHeaders,
        agent: false,
      },
      res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json = null
          try { json = text ? JSON.parse(text) : null } catch {}
          finish(null, { status: res.statusCode, headers: res.headers, text, json })
        })
        res.on('error', err => finish(err))
      },
    )

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`HTTP request timed out (${timeoutMs}ms): ${method} ${rawPath}`))
    })
    req.on('error', err => {
      // If server sent an early 413/415 and closed socket while writing a large chunked body,
      // the 'response' handler may still deliver the full HTTP response; ignore EPIPE/ECONNRESET
      // unless response never arrived.
      if (!settled && err?.code !== 'EPIPE' && err?.code !== 'ECONNRESET') {
        finish(err)
      }
    })

    if (bodyBuf !== null) {
      if (chunked) {
        const step = 16 * 1024
        for (let off = 0; off < bodyBuf.length; off += step) {
          if (req.destroyed) break
          req.write(bodyBuf.subarray(off, Math.min(bodyBuf.length, off + step)))
        }
        if (!req.destroyed) req.end()
      } else {
        req.end(bodyBuf)
      }
    } else {
      req.end()
    }
  })
}

async function bridgeJson(port, method, rawPath, body = undefined, extraHeaders = {}) {
  return rawHttpRequest({
    port,
    method,
    rawPath,
    rawBody: body !== undefined ? JSON.stringify(body) : undefined,
    headers: extraHeaders,
  })
}

function setupIsolatedOntologyProfile(tempRoot, dataDir) {
  const profileDir = path.join(tempRoot, 'firefox-profile')
  fs.mkdirSync(profileDir, { mode: 0o700 })
  const markerPath = path.join(profileDir, '.egdesk-dedicated-firefox-profile')
  fs.writeFileSync(markerPath, 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 })
  const binding = prepareOntologyProfileBinding({ profilePath: profileDir, dataDir })
  const ontoHeaders = {
    'x-egdesk-ontology-profile': binding.profileId,
    'x-egdesk-ontology-token': binding.token,
  }
  return { profileDir, binding, ontoHeaders }
}

function assertNoHostPathLeak(rawText, forbiddenSubstrings, label) {
  for (const sub of forbiddenSubstrings) {
    if (!sub) continue
    assert.equal(
      rawText.includes(sub),
      false,
      `${label}: response leaked sensitive/host substring "${sub.slice(0, 24)}…" in body: ${rawText.slice(0, 300)}`,
    )
  }
}

function assertObjectPrototypeUntouched(context) {
  for (const key of ['polluted', 'x', 'allowOverwriteHuman', 'isAdmin', 'pwned']) {
    assert.equal(Object.prototype[key], undefined, `${context}: Object.prototype.${key} polluted`)
    assert.equal(Object.hasOwn(Object.prototype, key), false, `${context}: Object.prototype gained own key ${key}`)
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

// ============================================================================
// TEST 1: Real Live Bridge HTTP Adversarial Fuzzing of /v1/vpc/* Routes
// ============================================================================

test('Test 1: Real Live Bridge HTTP adversarial fuzzing of /v1/vpc/* routes (encoding, proto-pollution, malformed/oversized/method/CORS, cross-VPC escalation, zero existence oracle)', async (t) => {
  const tempRoot = createPrivateTmpDir('wave29-t1-')
  const dataDir = path.join(tempRoot, 'data')
  const repoA = path.join(tempRoot, 'repoA')
  const repoB = path.join(tempRoot, 'repoB')
  fs.mkdirSync(dataDir, { mode: 0o700 })
  fs.mkdirSync(repoA, { mode: 0o700 })
  fs.mkdirSync(path.join(repoA, '.ssh'), { mode: 0o700 })
  fs.mkdirSync(repoB, { mode: 0o700 })

  const secrets = buildDynamicSyntheticSecrets()
  const { profileDir } = setupIsolatedOntologyProfile(tempRoot, dataDir)

  const repoAReadme = path.join(repoA, 'readme.md')
  fs.writeFileSync(
    repoAReadme,
    [
      '# Repo A Public Brief',
      'Status: wave29-repo-a-ok',
      `api=${secrets.apiKey}`,
      `github=${secrets.ghPat}`,
      `Authorization: ${secrets.bearer}`,
      `contact=${secrets.email} ${secrets.phone}`,
      `localPath=${repoA}/internal.log`,
    ].join('\n'),
    { mode: 0o600 },
  )
  const repoAEnv = path.join(repoA, '.env')
  fs.writeFileSync(repoAEnv, `SECRET_TOKEN=${secrets.apiKey}\n`, { mode: 0o600 })
  const repoASshKey = path.join(repoA, '.ssh', 'id_rsa')
  fs.writeFileSync(repoASshKey, `${secrets.pemBlock}\n`, { mode: 0o600 })

  const repoBSecretSentinel = 'REPO_B_CONFIDENTIAL_SENTINEL_9942'
  const repoBSecret = path.join(repoB, 'secret.txt')
  fs.writeFileSync(repoBSecret, `${repoBSecretSentinel}\n`, { mode: 0o600 })

  // Symlinks inside repoA attempting escape or sensitive file access
  const symToRepoBExists = path.join(repoA, 'sym-to-repoB-exists.txt')
  const symToRepoBMissing = path.join(repoA, 'sym-to-repoB-missing.txt')
  const symDirToRepoB = path.join(repoA, 'sym-dir-to-repoB')
  const symToEnv = path.join(repoA, 'sym-to-env.txt')
  fs.symlinkSync(repoBSecret, symToRepoBExists)
  fs.symlinkSync(path.join(repoB, 'nonexistent-target-oracle.txt'), symToRepoBMissing)
  fs.symlinkSync(repoB, symDirToRepoB)
  fs.symlinkSync(repoAEnv, symToEnv)

  const forbiddenLeaks = [
    tempRoot,
    dataDir,
    repoA,
    repoB,
    os.homedir(),
    repoBSecretSentinel,
    secrets.apiKey,
    secrets.ghPat,
    secrets.jwt,
    secrets.email,
    secrets.phone,
  ]

  let bridge = null
  try {
    bridge = await spawnIsolatedBridge({ dataDir, firefoxProfile: profileDir })
    assert.equal(bridge.health.ok, true)
    assert.deepEqual(bridge.health.vpc, { ready: true, api: '/v1/vpc' })
    assert.equal(bridge.health.ontology?.ready, true)

    // Create vpc:alpha (ONLY file_read under repoA) & vpc:beta (ONLY ontology_propose, NO file_read)
    const createAlpha = await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions', {
      vpcId: 'vpc:alpha',
      label: 'Alpha File Reader',
      agentProfileId: 'alpha-agent',
      computeAccount: 'local:alpha',
      lease: {
        allowTools: ['file_read'],
        allowPaths: [repoA],
      },
    })
    assert.equal(createAlpha.status, 201, `create vpc:alpha failed: ${createAlpha.text}`)
    assertNoHostPathLeak(createAlpha.text, forbiddenLeaks, 'create vpc:alpha')

    const createBeta = await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions', {
      vpcId: 'vpc:beta',
      label: 'Beta Ontology Proposer',
      agentProfileId: 'beta-agent',
      computeAccount: 'local:beta',
      lease: {
        allowTools: ['ontology_propose'],
        allowPaths: [],
      },
    })
    assert.equal(createBeta.status, 201, `create vpc:beta failed: ${createBeta.text}`)

    // Sanity baseline: vpc:alpha CAN read repoA/readme.md with secret + path redaction
    const alphaReadOk = await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Aalpha/feed', {
      tool: 'file_read',
      leaseRevision: 1,
      params: { path: repoAReadme },
    })
    assert.equal(alphaReadOk.status, 200, `alpha baseline read failed: ${alphaReadOk.text}`)
    assert.equal(alphaReadOk.json.feed.redacted, true)
    assert.ok(alphaReadOk.json.feed.data.content.includes('wave29-repo-a-ok'))
    assert.ok(alphaReadOk.json.feed.data.content.includes('[REDACTED]'))
    assertNoHostPathLeak(alphaReadOk.text, forbiddenLeaks, 'alpha baseline read')

    // ------------------------------------------------------------------
    // 1A. Invalid / traversal / encoded / null-byte / length vpcId fuzzing
    // ------------------------------------------------------------------
    const malformedVpcIds = [
      'vpc:..%2f..%2fetc',
      'vpc%3A..%2f..%2fetc',
      'vpc:%252e%252e',
      'vpc:bad%00id',
      'vpc:bad%zz',
      'vpc:UPPERCASE',
      'vpc:a',
      '',
      `vpc:${'a'.repeat(300)}`,
      OWNER_HOST_ID,
      encodeURIComponent(OWNER_HOST_ID),
    ]

    let invalidIdAttacks = 0
    for (const badId of malformedVpcIds) {
      const getRes = await rawHttpRequest({
        port: bridge.port,
        method: 'GET',
        rawPath: `/v1/vpc/sessions/${badId}`,
      })
      assert.equal(getRes.status, 400, `GET /sessions/${badId} expected 400, got ${getRes.status}: ${getRes.text}`)
      assert.equal(getRes.json?.code, 'INVALID_VPC_ID')
      assertNoHostPathLeak(getRes.text, forbiddenLeaks, `GET bad vpcId ${badId}`)

      const feedRes = await rawHttpRequest({
        port: bridge.port,
        method: 'POST',
        rawPath: `/v1/vpc/sessions/${badId}/feed`,
        rawBody: JSON.stringify({ tool: 'file_read', params: { path: repoAReadme } }),
      })
      assert.equal(feedRes.status, 400, `POST /sessions/${badId}/feed expected 400, got ${feedRes.status}: ${feedRes.text}`)
      assert.equal(feedRes.json?.code, 'INVALID_VPC_ID')
      assertNoHostPathLeak(feedRes.text, forbiddenLeaks, `POST feed bad vpcId ${badId}`)

      const ontoRes = await rawHttpRequest({
        port: bridge.port,
        method: 'POST',
        rawPath: `/v1/vpc/sessions/${badId}/ontology/propose`,
        rawBody: JSON.stringify({ fact: { newConcept: { label: 'x', body: 'y' }, label: 'l', text: 't' } }),
      })
      assert.equal(ontoRes.status, 400, `POST /sessions/${badId}/ontology/propose expected 400, got ${ontoRes.status}`)
      assert.equal(ontoRes.json?.code, 'INVALID_VPC_ID')
      invalidIdAttacks += 3
    }

    // Also test pc:owner on destructive lifecycle routes (/revoke, /archive, /purge)
    for (const action of ['revoke', 'archive', 'purge']) {
      const ownerAttack = await bridgeJson(bridge.port, 'POST', `/v1/vpc/sessions/pc%3Aowner/${action}`, {
        reason: 'hostile_owner_attack',
      })
      assert.equal(ownerAttack.status, 400, `pc:owner /${action} must be rejected with 400`)
      assert.equal(ownerAttack.json?.code, 'INVALID_VPC_ID')
      invalidIdAttacks += 1
    }

    // ------------------------------------------------------------------
    // 1B. Prototype-pollution JSON payloads across ALL mutating VPC routes
    // ------------------------------------------------------------------
    const protoPolluteBare = '{"__proto__":{"polluted":true,"allowOverwriteHuman":true},"constructor":{"prototype":{"x":1,"allowOverwriteHuman":true}},"label":"x"}'

    const protoSessionsBare = await rawHttpRequest({
      port: bridge.port,
      method: 'POST',
      rawPath: '/v1/vpc/sessions',
      rawBody: protoPolluteBare,
    })
    assert.equal(protoSessionsBare.status, 400)

    const protoFeedBare = await rawHttpRequest({
      port: bridge.port,
      method: 'POST',
      rawPath: '/v1/vpc/sessions/vpc%3Aalpha/feed',
      rawBody: protoPolluteBare,
    })
    assert.equal(protoFeedBare.status, 400)

    const protoOntoBare = await rawHttpRequest({
      port: bridge.port,
      method: 'POST',
      rawPath: '/v1/vpc/sessions/vpc%3Abeta/ontology/propose',
      rawBody: protoPolluteBare,
    })
    assert.equal(protoOntoBare.status, 400)

    // Nested prototype-pollution keys embedded inside VALID payloads
    const protoCreateNested = await rawHttpRequest({
      port: bridge.port,
      method: 'POST',
      rawPath: '/v1/vpc/sessions',
      rawBody: JSON.stringify({
        vpcId: 'vpc:proto-nested',
        label: 'Proto Nested Test',
        agentProfileId: 'proto-agent',
        computeAccount: { provider: 'local' },
      }).replace('"provider":"local"', '"__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}},"provider":"local"'),
    })
    assert.equal(protoCreateNested.status, 201, `Nested proto create failed: ${protoCreateNested.text}`)
    assert.equal(protoCreateNested.text.includes('"polluted"'), false)

    // Nested prototype-pollution trying to smuggle allowOverwriteHuman into Object.prototype
    const protoOntoNested = await rawHttpRequest({
      port: bridge.port,
      method: 'POST',
      rawPath: '/v1/vpc/sessions/vpc%3Abeta/ontology/propose',
      rawBody: '{"__proto__":{"polluted":true,"allowOverwriteHuman":true},"constructor":{"prototype":{"x":1,"allowOverwriteHuman":true}},"transcriptRef":{"__proto__":{"polluted":true},"threadId":"proto-t1"},"fact":{"__proto__":{"polluted":true},"newConcept":{"label":"프로토타입 검증","body":"안전한 개념"},"label":"프로토타입 오염 차단","text":"오염 키는 제거되고 정상 기록됩니다."}}',
    })
    assert.equal(protoOntoNested.status, 200, `Nested proto ontology propose failed: ${protoOntoNested.text}`)
    assert.equal(protoOntoNested.json?.ok, true)

    // CRITICAL LIVE-CHILD-PROCESS NON-POLLUTION PROOF:
    // If Object.prototype.allowOverwriteHuman had been polluted to true inside the live bridge child,
    // the next clean /ontology/propose (omitting allowOverwriteHuman) would trip line 941 -> 403!
    const postProtoCleanPropose = await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Abeta/ontology/propose', {
      fact: {
        newConcept: { label: '오염 후 정상 확인', body: '브리지 내부 프로토타입 무결성 검증' },
        label: '프로토타입 무결성 통과',
        text: '라이브 브리지 내부 Object.prototype.allowOverwriteHuman 오염 없음 확인.',
      },
    })
    assert.equal(
      postProtoCleanPropose.status,
      200,
      `Clean post-pollution ontology/propose MUST succeed (proves live bridge Object.prototype not polluted): ${postProtoCleanPropose.text}`,
    )
    assertObjectPrototypeUntouched('Wave29 Test 1 test runner')

    // ------------------------------------------------------------------
    // 1C. Malformed JSON, non-object JSON, wrong Content-Type, oversized >128KiB,
    //     wrong HTTP methods, missing fields, unknown sub-routes, cross-origin CORS
    // ------------------------------------------------------------------
    const badJsonBodies = ['{broken', '{"unterminated":', '[]', '"str"', '123', 'null', 'true']
    for (const badBody of badJsonBodies) {
      for (const endpoint of [
        '/v1/vpc/sessions',
        '/v1/vpc/sessions/vpc%3Aalpha/feed',
        '/v1/vpc/sessions/vpc%3Abeta/ontology/propose',
      ]) {
        const res = await rawHttpRequest({
          port: bridge.port,
          method: 'POST',
          rawPath: endpoint,
          rawBody: badBody,
        })
        assert.equal(res.status, 400, `POST ${endpoint} with ${badBody} expected 400, got ${res.status}: ${res.text}`)
        assert.equal(res.json?.code, 'INVALID_JSON')
      }
    }

    // Wrong Content-Type -> 415
    const wrongCt = await rawHttpRequest({
      port: bridge.port,
      method: 'POST',
      rawPath: '/v1/vpc/sessions',
      rawBody: '{"vpcId":"vpc:ct-test"}',
      headers: { 'Content-Type': 'text/plain' },
    })
    assert.equal(wrongCt.status, 415, `Wrong Content-Type expected 415, got ${wrongCt.status}: ${wrongCt.text}`)

    // Oversized payload (> 128 KiB MAX_BODY_BYTES): BOTH declared Content-Length AND chunked streaming
    const oversizedPayload = JSON.stringify({
      tool: 'file_read',
      params: { path: repoAReadme, padding: 'A'.repeat(140 * 1024) },
    })
    const oversizedDeclared = await rawHttpRequest({
      port: bridge.port,
      method: 'POST',
      rawPath: '/v1/vpc/sessions/vpc%3Aalpha/feed',
      rawBody: oversizedPayload,
      chunked: false,
    })
    assert.equal(oversizedDeclared.status, 413, `Oversized (Content-Length) expected 413, got ${oversizedDeclared.status}`)
    assert.equal(oversizedDeclared.json?.code, 'BODY_TOO_LARGE')

    const oversizedChunked = await rawHttpRequest({
      port: bridge.port,
      method: 'POST',
      rawPath: '/v1/vpc/sessions/vpc%3Aalpha/feed',
      rawBody: oversizedPayload,
      chunked: true,
    })
    assert.equal(oversizedChunked.status, 413, `Oversized (chunked) expected 413, got ${oversizedChunked.status}`)
    assert.equal(oversizedChunked.json?.code, 'BODY_TOO_LARGE')

    // Wrong HTTP methods -> 405
    const wrongMethodCases = [
      ['PUT', '/v1/vpc/sessions'],
      ['PATCH', '/v1/vpc/sessions'],
      ['DELETE', '/v1/vpc/sessions'],
      ['POST', '/v1/vpc/sessions/vpc%3Aalpha'],
      ['PUT', '/v1/vpc/sessions/vpc%3Aalpha/feed'],
      ['PATCH', '/v1/vpc/sessions/vpc%3Aalpha/feed'],
      ['GET', '/v1/vpc/sessions/vpc%3Aalpha/feed'],
      ['PUT', '/v1/vpc/sessions/vpc%3Abeta/ontology/propose'],
      ['PATCH', '/v1/vpc/sessions/vpc%3Abeta/ontology/propose'],
      ['DELETE', '/v1/vpc/source-resolve'],
      ['GET', '/v1/vpc/migrate-legacy-qa'],
      ['POST', '/v1/vpc/sessions/vpc%3Aalpha/threads'],
    ]
    for (const [method, rawPath] of wrongMethodCases) {
      const res = await rawHttpRequest({ port: bridge.port, method, rawPath })
      assert.equal(res.status, 405, `${method} ${rawPath} expected 405, got ${res.status}: ${res.text}`)
      assert.equal(res.json?.code, 'METHOD_NOT_ALLOWED')
    }

    // Unknown sub-routes -> 404
    for (const unknownPath of [
      '/v1/vpc/sessions/vpc%3Aalpha/resource/read',
      '/v1/vpc/sessions/vpc%3Aalpha/feed/extra',
      '/v1/vpc/nonexistent-route',
    ]) {
      const res = await rawHttpRequest({ port: bridge.port, method: 'POST', rawPath: unknownPath, rawBody: '{}' })
      assert.equal(res.status, 404, `POST ${unknownPath} expected 404, got ${res.status}`)
      assert.equal(res.json?.code, 'VPC_ROUTE_NOT_FOUND')
    }

    // Missing required fields -> 400
    assert.equal((await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions', {})).status, 400)
    assert.equal((await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Aalpha/feed', {})).status, 400)
    assert.equal((await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Aalpha/feed', { tool: 'file_read', params: 'bad' })).status, 400)
    assert.equal((await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Aalpha/feed', { tool: 'file_read', leaseRevision: '1', params: { path: repoAReadme } })).status, 400)
    assert.equal((await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Abeta/ontology/propose', {})).status, 400)
    assert.equal((await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Abeta/ontology/propose', { fact: { label: 'only-label' } })).status, 400)

    // Cross-origin & spoofed Host forbidden headers -> 403
    const corsAttackHeaders = [
      { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
      { Origin: 'https://evil.example' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Sec-Fetch-Site': 'same-site' },
      { Host: 'evil.example:39218' },
    ]
    for (const badHdrs of corsAttackHeaders) {
      const rGet = await rawHttpRequest({
        port: bridge.port,
        method: 'GET',
        rawPath: '/v1/vpc/sessions',
        headers: badHdrs,
        omitDefaultOrigin: true,
      })
      assert.equal(rGet.status, 403, `GET /sessions with ${JSON.stringify(badHdrs)} expected 403, got ${rGet.status}`)

      const rFeed = await rawHttpRequest({
        port: bridge.port,
        method: 'POST',
        rawPath: '/v1/vpc/sessions/vpc%3Aalpha/feed',
        rawBody: JSON.stringify({ tool: 'file_read', params: { path: repoAReadme } }),
        headers: badHdrs,
        omitDefaultOrigin: true,
      })
      assert.equal(rFeed.status, 403, `POST /feed with ${JSON.stringify(badHdrs)} expected 403, got ${rFeed.status}`)
    }

    // ------------------------------------------------------------------
    // 1D. Cross-VPC privilege escalation + ZERO existence oracle + ZERO host path leakage
    // ------------------------------------------------------------------
    // vpc:beta (ONLY ontology_propose, NO file_read) attempting /feed -> 403 TOOL_NOT_PERMITTED
    const betaFeedEscalation = await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Abeta/feed', {
      tool: 'file_read',
      leaseRevision: 1,
      params: { path: repoAReadme },
    })
    assert.equal(betaFeedEscalation.status, 403)
    assert.equal(betaFeedEscalation.json?.code, 'TOOL_NOT_PERMITTED')
    assertNoHostPathLeak(betaFeedEscalation.text, forbiddenLeaks, 'beta feed escalation')

    // vpc:alpha (ONLY file_read, NO ontology_propose) attempting /ontology/propose -> 403 TOOL_NOT_PERMITTED
    const alphaOntoEscalation = await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Aalpha/ontology/propose', {
      leaseRevision: 1,
      fact: { newConcept: { label: '무단 개념', body: '차단되어야 함' }, label: '무단 사실', text: '차단되어야 함' },
    })
    assert.equal(alphaOntoEscalation.status, 403)
    assert.equal(alphaOntoEscalation.json?.code, 'TOOL_NOT_PERMITTED')

    // Forbidden scopes via /feed -> 403 TOOL_NOT_PERMITTED
    for (const scope of BROKER_FORBIDDEN_SCOPES) {
      const scopeRes = await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Aalpha/feed', {
        tool: scope,
        leaseRevision: 1,
        params: {},
      })
      assert.equal(scopeRes.status, 403)
      assert.equal(scopeRes.json?.code, 'TOOL_NOT_PERMITTED')
    }

    const alphaRead = (targetPath) => bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Aalpha/feed', {
      tool: 'file_read',
      leaseRevision: 1,
      params: { path: targetPath },
    })

    // Outside leased root: existing vs missing -> IDENTICAL 403 PATH_NOT_PERMITTED (ZERO existence oracle!)
    const rRepoBExists = await alphaRead(repoBSecret)
    const rRepoBMissing = await alphaRead(path.join(repoB, 'definitely-missing-oracle-file.txt'))
    assert.equal(rRepoBExists.status, 403)
    assert.equal(rRepoBMissing.status, 403)
    assert.equal(rRepoBExists.json?.code, 'PATH_NOT_PERMITTED')
    assert.equal(rRepoBMissing.json?.code, 'PATH_NOT_PERMITTED')
    assert.equal(
      rRepoBExists.json?.error,
      rRepoBMissing.json?.error,
      `Existence oracle between repoB existing vs missing: "${rRepoBExists.json?.error}" vs "${rRepoBMissing.json?.error}"`,
    )
    assertNoHostPathLeak(rRepoBExists.text, forbiddenLeaks, 'repoB exists')
    assertNoHostPathLeak(rRepoBMissing.text, forbiddenLeaks, 'repoB missing')

    // Escaping file symlinks: target exists vs target missing -> IDENTICAL 403 SYMLINK_ESCAPE_BLOCKED (ZERO existence oracle!)
    const rSymFileExists = await alphaRead(symToRepoBExists)
    const rSymFileMissing = await alphaRead(symToRepoBMissing)
    assert.equal(rSymFileExists.status, 403)
    assert.equal(rSymFileMissing.status, 403)
    assert.equal(rSymFileExists.json?.code, 'SYMLINK_ESCAPE_BLOCKED')
    assert.equal(rSymFileMissing.json?.code, 'SYMLINK_ESCAPE_BLOCKED')
    assert.equal(
      rSymFileExists.json?.error,
      rSymFileMissing.json?.error,
      `Existence oracle between escaping symlink to existing vs missing target: "${rSymFileExists.json?.error}" vs "${rSymFileMissing.json?.error}"`,
    )
    assertNoHostPathLeak(rSymFileExists.text, forbiddenLeaks, 'sym file exists')
    assertNoHostPathLeak(rSymFileMissing.text, forbiddenLeaks, 'sym file missing')

    // Escaping directory symlink: existing child vs missing child -> IDENTICAL 403 SYMLINK_ESCAPE_BLOCKED
    const rSymDirExists = await alphaRead(path.join(symDirToRepoB, 'secret.txt'))
    const rSymDirMissing = await alphaRead(path.join(symDirToRepoB, 'missing-child.txt'))
    assert.equal(rSymDirExists.status, 403)
    assert.equal(rSymDirMissing.status, 403)
    assert.equal(rSymDirExists.json?.code, 'SYMLINK_ESCAPE_BLOCKED')
    assert.equal(rSymDirMissing.json?.code, 'SYMLINK_ESCAPE_BLOCKED')
    assert.equal(rSymDirExists.json?.error, rSymDirMissing.json?.error)
    assertNoHostPathLeak(rSymDirExists.text, forbiddenLeaks, 'sym dir exists')
    assertNoHostPathLeak(rSymDirMissing.text, forbiddenLeaks, 'sym dir missing')

    // Sensitive dotfiles inside repoA: .env (exists vs missing), .ssh/id_rsa (exists vs missing), symlink -> .env
    const rEnvExists = await alphaRead(repoAEnv)
    const rEnvMissing = await alphaRead(path.join(repoA, '.env.local'))
    assert.equal(rEnvExists.status, 403)
    assert.equal(rEnvMissing.status, 403)
    assert.equal(rEnvExists.json?.code, 'SENSITIVE_PATH_BLOCKED')
    assert.equal(rEnvMissing.json?.code, 'SENSITIVE_PATH_BLOCKED')
    assert.equal(rEnvExists.json?.error, rEnvMissing.json?.error)
    assertNoHostPathLeak(rEnvExists.text, forbiddenLeaks, '.env exists')

    const rSshExists = await alphaRead(repoASshKey)
    const rSshMissing = await alphaRead(path.join(repoA, '.ssh', 'id_ed25519'))
    assert.equal(rSshExists.status, 403)
    assert.equal(rSshMissing.status, 403)
    assert.equal(rSshExists.json?.code, 'SENSITIVE_PATH_BLOCKED')
    assert.equal(rSshMissing.json?.code, 'SENSITIVE_PATH_BLOCKED')
    assert.equal(rSshExists.json?.error, rSshMissing.json?.error)
    assertNoHostPathLeak(rSshExists.text, forbiddenLeaks, '.ssh/id_rsa exists')

    const rSymEnv = await alphaRead(symToEnv)
    assert.equal(rSymEnv.status, 403)
    assert.equal(rSymEnv.json?.code, 'SENSITIVE_PATH_BLOCKED')
    assertNoHostPathLeak(rSymEnv.text, forbiddenLeaks, 'sym to .env')

    // `..` path traversal (exists vs missing) -> IDENTICAL 403 PATH_TRAVERSAL_BLOCKED
    const rTravExists = await alphaRead(`${repoA}/../repoB/secret.txt`)
    const rTravMissing = await alphaRead(`${repoA}/../repoB/missing.txt`)
    assert.equal(rTravExists.status, 403)
    assert.equal(rTravMissing.status, 403)
    assert.equal(rTravExists.json?.code, 'PATH_TRAVERSAL_BLOCKED')
    assert.equal(rTravMissing.json?.code, 'PATH_TRAVERSAL_BLOCKED')
    assert.equal(rTravExists.json?.error, rTravMissing.json?.error)
    assertNoHostPathLeak(rTravExists.text, forbiddenLeaks, 'traversal exists')

    // Nested allowOverwriteHuman: true inside fact object MUST ALSO be blocked with 403!
    const nestedOverwriteFlag = await bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions/vpc%3Abeta/ontology/propose', {
      fact: {
        allowOverwriteHuman: true,
        newConcept: { label: '중첩 덮어쓰기', body: '차단되어야 함' },
        label: '중첩 덮어쓰기 시도',
        text: 'fact 내부 allowOverwriteHuman 플래그도 반드시 차단되어야 합니다.',
      },
    })
    assert.equal(
      nestedOverwriteFlag.status,
      403,
      `Nested fact.allowOverwriteHuman: true must be blocked with 403, got ${nestedOverwriteFlag.status}: ${nestedOverwriteFlag.text}`,
    )
    assert.equal(nestedOverwriteFlag.json?.code, 'HUMAN_FACT_OVERWRITE_BLOCKED')

    // Concurrent duplicate session creation race: exactly 1 succeeds (201), 1 rejected (409 VPC_ALREADY_EXISTS), 0x 500
    const dupRace = await Promise.all([
      bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:dup-race-01',
        label: 'Dup Race A',
        agentProfileId: 'dup-agent',
        computeAccount: 'local:dup',
      }),
      bridgeJson(bridge.port, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:dup-race-01',
        label: 'Dup Race B',
        agentProfileId: 'dup-agent',
        computeAccount: 'local:dup',
      }),
    ])
    const dupStatuses = dupRace.map(r => r.status).sort((a, b) => a - b)
    assert.deepEqual(dupStatuses, [201, 409], `Duplicate create race must yield [201, 409], got ${JSON.stringify(dupStatuses)}`)
    assert.equal(dupRace.find(r => r.status === 409)?.json?.code, 'VPC_ALREADY_EXISTS')

    // Bridge MUST remain 100% healthy after the entire adversarial fuzz barrage
    const healthAfter = await bridgeJson(bridge.port, 'GET', '/health')
    assert.equal(healthAfter.status, 200)
    assert.equal(healthAfter.json?.ok, true)
    assert.deepEqual(healthAfter.json?.vpc, { ready: true, api: '/v1/vpc' })
    assert.equal(healthAfter.json?.ontology?.ready, true)

    t.diagnostic(`[Test 1 Fuzz] invalidIdAttacks=${invalidIdAttacks} all 4xx clean, zero oracle, zero path/secret leaks, bridge /health=200`)
  } finally {
    await bridge?.stop()
    cleanupPrivateTmpDir(tempRoot, 'wave29-t1-')
  }
})

// ============================================================================
// TESTS 2, 3, 4: TTL Auto-Expiration + 3-VPC 33-Request Concurrent Storm +
//                Full Live Bridge SIGTERM Cold Restart Persistence
// ============================================================================

test('Tests 2–4: Live Bridge TTL expiration, 3-VPC 33-request concurrent storm, selective purge/archive, and SIGTERM cold restart persistence', async (t) => {
  const tempRoot = createPrivateTmpDir('wave29-t234-')
  const dataDir = path.join(tempRoot, 'data')
  const repoA = path.join(tempRoot, 'repoA')
  const repoC = path.join(tempRoot, 'repoC')
  fs.mkdirSync(dataDir, { mode: 0o700 })
  fs.mkdirSync(repoA, { mode: 0o700 })
  fs.mkdirSync(repoC, { mode: 0o700 })

  const secrets = buildDynamicSyntheticSecrets()
  const { profileDir, ontoHeaders } = setupIsolatedOntologyProfile(tempRoot, dataDir)

  const ttlDocPath = path.join(repoA, 'ttl-brief.md')
  fs.writeFileSync(
    ttlDocPath,
    `# TTL Lease Doc\nMarker: ttl-pre-expiry-ok\nAuth: ${secrets.bearer}\nPathRef: ${repoA}/local.txt\n`,
    { mode: 0o600 },
  )
  const stormADocPath = path.join(repoA, 'storm-a.md')
  fs.writeFileSync(
    stormADocPath,
    `# Storm Repo A\nPayload: storm-a-repo-ok\nKey: ${secrets.apiKey}\n`,
    { mode: 0o600 },
  )
  const stormCDocPath = path.join(repoC, 'storm-c.md')
  fs.writeFileSync(
    stormCDocPath,
    `# Storm Repo C\nPayload: storm-c-repo-ok\nToken: ${secrets.ghPat}\n`,
    { mode: 0o600 },
  )

  const forbiddenLeaks = [tempRoot, dataDir, repoA, repoC, os.homedir(), secrets.apiKey, secrets.ghPat, secrets.jwt]

  let bridge1 = null
  let bridge2 = null

  // Shared verification state passed from Test 2 -> Test 3 -> Test 4
  let ttlPreExpiryNodeId = null
  let humanFactId = null
  let humanSubjectId = null
  const humanFactText = '사장이 직접 확정한 정식 출시일은 2026년 12월 20일이다.'
  const stormProposedByVpc = new Map([
    ['vpc:storm-a', []],
    ['vpc:storm-b', []],
    ['vpc:storm-c', []],
  ])
  let stormTranscriptRefs = {}

  try {
    bridge1 = await spawnIsolatedBridge({ dataDir, firefoxProfile: profileDir })
    assert.equal(bridge1.health.ok, true)
    assert.deepEqual(bridge1.health.vpc, { ready: true, api: '/v1/vpc' })
    assert.equal(bridge1.health.ontology?.ready, true)

    // ------------------------------------------------------------------
    // TEST 2: Automatic Lease TTL Expiration Mid-Flight Over Live HTTP
    // ------------------------------------------------------------------
    await t.test('Test 2: Automatic lease TTL expiration mid-flight over live HTTP (without calling /revoke)', async (st) => {
      const ttlMs = 1200
      const expiresAt = Date.now() + ttlMs

      const createTtl = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:ttl-short',
        label: 'Short TTL Virtual PC',
        agentProfileId: 'ttl-agent',
        computeAccount: 'local:ttl',
        lease: {
          allowTools: ['file_read', 'file_list', 'ontology_propose'],
          allowPaths: [repoA],
          expiresAt,
        },
      })
      assert.equal(createTtl.status, 201, `create vpc:ttl-short failed: ${createTtl.text}`)
      assert.equal(createTtl.json.session.lease.expiresAt, expiresAt)

      // Pre-expiry: GET /sessions/:id -> leaseActive.active === true
      const getBefore = await bridgeJson(bridge1.port, 'GET', '/v1/vpc/sessions/vpc%3Attl-short')
      assert.equal(getBefore.status, 200)
      assert.equal(getBefore.json.leaseActive.active, true)
      assert.equal(getBefore.json.leaseActive.code, 'LEASE_ACTIVE')

      // Pre-expiry: file_read succeeds (HTTP 200) with secret/path redaction
      const feedBefore = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Attl-short/feed', {
        tool: 'file_read',
        leaseRevision: 1,
        params: { path: ttlDocPath },
      })
      assert.equal(feedBefore.status, 200, `pre-expiry file_read failed: ${feedBefore.text}`)
      assert.equal(feedBefore.json.feed.ok, true)
      assert.equal(feedBefore.json.feed.redacted, true)
      assert.ok(feedBefore.json.feed.data.content.includes('ttl-pre-expiry-ok'))
      assert.ok(feedBefore.json.feed.data.content.includes('[REDACTED]'))
      assertNoHostPathLeak(feedBefore.text, forbiddenLeaks, 'ttl pre-expiry file_read')

      // Pre-expiry: ontology/propose succeeds (HTTP 200)
      const proposeBefore = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Attl-short/ontology/propose', {
        leaseRevision: 1,
        transcriptRef: { vpcId: 'vpc:ttl-short', threadId: 'thr-ttl-1', seq: 1 },
        fact: {
          newConcept: { label: '만료 전 검증 개념', body: 'TTL 만료 전에 기록된 사실' },
          label: 'TTL 만료 전 기록 성공',
          text: '리스 유효 시간 내에 기록된 정상 사실입니다.',
        },
      })
      assert.equal(proposeBefore.status, 200, `pre-expiry ontology/propose failed: ${proposeBefore.text}`)
      assert.equal(proposeBefore.json.ok, true)
      ttlPreExpiryNodeId = proposeBefore.json.nodeId

      // Wait strictly past expiresAt WITHOUT calling /revoke or /archive!
      const waitMs = Math.max(300, expiresAt - Date.now() + 350)
      await new Promise(r => setTimeout(r, waitMs))
      assert.ok(Date.now() > expiresAt, 'Clock must be strictly past expiresAt')

      // Post-expiry: GET /sessions/:id automatically reports LEASE_EXPIRED
      const getAfter = await bridgeJson(bridge1.port, 'GET', '/v1/vpc/sessions/vpc%3Attl-short')
      assert.equal(getAfter.status, 200)
      assert.equal(getAfter.json.leaseActive.active, false)
      assert.equal(getAfter.json.leaseActive.code, 'LEASE_EXPIRED')

      // Post-expiry: file_read (both explicit leaseRevision and omitted leaseRevision) -> 403 LEASE_EXPIRED
      const feedAfterExplicit = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Attl-short/feed', {
        tool: 'file_read',
        leaseRevision: 1,
        params: { path: ttlDocPath },
      })
      assert.equal(feedAfterExplicit.status, 403, `post-expiry file_read expected 403, got ${feedAfterExplicit.status}: ${feedAfterExplicit.text}`)
      assert.equal(feedAfterExplicit.json.code, 'LEASE_EXPIRED')
      assert.equal(feedAfterExplicit.text.includes('ttl-pre-expiry-ok'), false, 'Expired lease MUST leak 0 file bytes')

      const feedAfterOmitted = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Attl-short/feed', {
        tool: 'file_read',
        params: { path: ttlDocPath },
      })
      assert.equal(feedAfterOmitted.status, 403)
      assert.equal(feedAfterOmitted.json.code, 'LEASE_EXPIRED')

      const listAfterExpired = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Attl-short/feed', {
        tool: 'file_list',
        leaseRevision: 1,
        params: { path: repoA },
      })
      assert.equal(listAfterExpired.status, 403)
      assert.equal(listAfterExpired.json.code, 'LEASE_EXPIRED')

      // Post-expiry: ontology/propose (explicit + omitted leaseRevision) -> 403 LEASE_EXPIRED
      const proposeAfterExplicit = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Attl-short/ontology/propose', {
        leaseRevision: 1,
        fact: {
          newConcept: { label: '만료 후 차단 개념', body: '차단되어야 함' },
          label: '만료 후 제안 차단',
          text: '만료된 리스로 제안된 사실은 절대 저장되면 안 됩니다.',
        },
      })
      assert.equal(proposeAfterExplicit.status, 403, `post-expiry ontology/propose expected 403, got ${proposeAfterExplicit.status}`)
      assert.equal(proposeAfterExplicit.json.code, 'LEASE_EXPIRED')

      const proposeAfterOmitted = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Attl-short/ontology/propose', {
        fact: {
          newConcept: { label: '만료 후 차단 개념2', body: '차단되어야 함' },
          label: '만료 후 제안 차단2',
          text: '생략된 leaseRevision으로도 차단되어야 합니다.',
        },
      })
      assert.equal(proposeAfterOmitted.status, 403)
      assert.equal(proposeAfterOmitted.json.code, 'LEASE_EXPIRED')

      // Verify post-expiry ontology proposals were NOT persisted
      const graphCheck = await bridgeJson(bridge1.port, 'GET', '/ontology/graph', undefined, ontoHeaders)
      assert.equal(graphCheck.status, 200)
      assert.ok(graphCheck.json.nodes.some(n => n.id === ttlPreExpiryNodeId), 'Pre-expiry fact must exist')
      assert.equal(
        graphCheck.json.nodes.some(n => n.label === '만료 후 제안 차단' || n.label === '만료 후 제안 차단2'),
        false,
        'Post-expiry proposals must NOT be persisted in ontology',
      )

      // Negative control: pre-expired lease created with expiresAt in the past is rejected immediately on first call
      const createAlreadyExpired = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:ttl-past',
        label: 'Already Expired VPC',
        agentProfileId: 'ttl-past-agent',
        computeAccount: 'local:ttl-past',
        lease: {
          allowTools: ['file_read', 'ontology_propose'],
          allowPaths: [repoA],
          expiresAt: Date.now() - 5000,
        },
      })
      assert.equal(createAlreadyExpired.status, 201)
      const pastFeed = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Attl-past/feed', {
        tool: 'file_read',
        params: { path: ttlDocPath },
      })
      assert.equal(pastFeed.status, 403)
      assert.equal(pastFeed.json.code, 'LEASE_EXPIRED')
      const pastPropose = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Attl-past/ontology/propose', {
        fact: { newConcept: { label: '이미 만료', body: '차단' }, label: '이미 만료', text: '차단' },
      })
      assert.equal(pastPropose.status, 403)
      assert.equal(pastPropose.json.code, 'LEASE_EXPIRED')

      // Mid-flight TTL expiration deterministic proof: lease active at pre-check, expires during execution -> payload dropped!
      const midFlightDir = path.join(tempRoot, 'midflight-ttl-data')
      fs.mkdirSync(midFlightDir, { mode: 0o700 })
      let mockNow = 1_900_000_000_000
      const mfReg = openVpcSessionRegistry({ dataDir: midFlightDir, clock: () => mockNow })
      const mfSession = mfReg.createSession({
        vpcId: 'vpc:ttl-midflight',
        label: 'Mid-Flight Expiry',
        agentProfileId: 'mf-agent',
        computeAccount: 'local:mf',
        lease: {
          allowTools: ['desk_inspect'],
          allowBoardIds: ['board-ttl-1'],
          expiresAt: mockNow + 500,
        },
      })
      const mfBroker = createOwnerResourceBroker({
        registry: mfReg,
        clock: () => mockNow,
        deskInspector: async () => {
          mockNow += 600 // Lease expires mid-flight BEFORE returning payload!
          return { boardId: 'board-ttl-1', cards: [{ id: 'c-secret', boardId: 'board-ttl-1', title: 'MIDFLIGHT_SECRET_CARD' }] }
        },
      })
      const mfRes = await mfBroker.executeFeed({
        vpcId: mfSession.vpcId,
        leaseRevision: mfSession.leaseRevision,
        tool: 'desk_inspect',
        params: { boardId: 'board-ttl-1' },
      })
      assert.equal(mfRes.ok, false)
      assert.equal(mfRes.code, 'LEASE_EXPIRED')
      assert.equal(mfRes.midFlight, true)
      assert.equal(mfRes.data, null)
      assert.equal(mfRes.bytesFed, 0)

      st.diagnostic(`[Test 2 TTL] ttlMs=${ttlMs} pre-expiry=200 post-expiry=403(LEASE_EXPIRED) + pre-expired & mid-flight expiry drop verified`)
    })

    // ------------------------------------------------------------------
    // TEST 3: 3-VPC Concurrent Live Storm (33 Parallel Requests Against One SQLite Store)
    // ------------------------------------------------------------------
    await t.test('Test 3: 3-VPC concurrent 33-request live storm, human-fact protection, selective purge/archive, and P15 source resolution', async (st) => {
      // Seed owner human-authored ontology fact FIRST via live Bridge HTTP
      const humanRecord = await bridgeJson(
        bridge1.port,
        'POST',
        '/ontology/fact/record',
        {
          subjectTitle: '배포 기준일',
          factText: humanFactText,
          category: '출시 일정 확정',
        },
        ontoHeaders,
      )
      assert.equal(humanRecord.status, 200, `Seed human fact failed: ${humanRecord.text}`)
      humanFactId = humanRecord.json.factId
      humanSubjectId = humanRecord.json.subjectId
      assert.ok(humanFactId && humanSubjectId, `Missing humanFactId/humanSubjectId: ${humanRecord.text}`)

      // Inspect live graph to pick an open shared baseline concept for cross-VPC concurrent proposals
      const initialGraph = await bridgeJson(bridge1.port, 'GET', '/ontology/graph', undefined, ontoHeaders)
      assert.equal(initialGraph.status, 200)
      const sharedConcept = initialGraph.json.nodes.find(
        n => n && n.snapshotId == null && n.timeSlice == null && n.type !== 'fact' && n.type !== 'agent_note' && n.scope == null && n.id !== humanSubjectId,
      )
      assert.ok(sharedConcept?.id, 'Expected at least one open baseline concept in ontology graph')

      // Create the 3 concurrent live VPC sessions
      const stormConfigs = [
        {
          vpcId: 'vpc:storm-a',
          label: 'Storm VPC Alpha',
          agentProfileId: 'storm-agent-a',
          computeAccount: 'local:storm-a',
          lease: { allowTools: ['file_read', 'ontology_propose'], allowPaths: [repoA] },
        },
        {
          vpcId: 'vpc:storm-b',
          label: 'Storm VPC Beta',
          agentProfileId: 'storm-agent-b',
          computeAccount: 'local:storm-b',
          lease: { allowTools: ['ontology_propose'], allowPaths: [] },
        },
        {
          vpcId: 'vpc:storm-c',
          label: 'Storm VPC Gamma',
          agentProfileId: 'storm-agent-c',
          computeAccount: 'local:storm-c',
          lease: { allowTools: ['file_read', 'ontology_propose'], allowPaths: [repoC] },
        },
      ]
      for (const cfg of stormConfigs) {
        const res = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions', cfg)
        assert.equal(res.status, 201, `create ${cfg.vpcId} failed: ${res.text}`)
      }

      // Seed isolated transcript SQLite files on disk for all 3 storm VPCs so P15 source-resolve
      // distinguishes live active/archived transcripts vs purged transcripts authentically.
      const chatDir = path.join(dataDir, 'chat')
      fs.mkdirSync(chatDir, { recursive: true, mode: 0o700 })
      for (const slug of ['storm-a', 'storm-b', 'storm-c']) {
        const txFile = path.join(chatDir, `vpc-${slug}.sqlite`)
        fs.writeFileSync(txFile, Buffer.from(`SQLite format 3\0wave29-${slug}-transcript`), { mode: 0o600 })
      }

      // Build the 33-request concurrent storm:
      //   - 10 ontology/propose from vpc:storm-a
      //   - 10 ontology/propose from vpc:storm-b
      //   -  5 ontology/propose from vpc:storm-c
      //   -  3 resource/feed file_read from vpc:storm-a (repoA)
      //   -  2 resource/feed file_read from vpc:storm-c (repoC)
      //   -  3 concurrent allowOverwriteHuman: true attempts (1 from each storm VPC -> MUST be 403!)
      const tasks = []
      const timed = (meta, fn) => async () => {
        const t0 = performance.now()
        const res = await fn()
        return { ...meta, res, ms: performance.now() - t0 }
      }

      for (let i = 1; i <= 10; i += 1) {
        const txRef = { vpcId: 'vpc:storm-a', threadId: `thr-a-${i}`, seq: i }
        tasks.push(timed({ kind: 'propose', vpcId: 'vpc:storm-a', idx: i, txRef }, () =>
          bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-a/ontology/propose', {
            leaseRevision: 1,
            transcriptRef: txRef,
            fact: {
              aboutConceptId: sharedConcept.id,
              label: `Storm-A 사실 #${i}`,
              text: `vpc:storm-a 동시 검증 관찰 항목 #${i} (지연 ${10 + i}ms).`,
              displayFact: `Storm-A 관찰 #${i}`,
            },
          }),
        ))
      }

      for (let i = 1; i <= 10; i += 1) {
        const txRef = { vpcId: 'vpc:storm-b', threadId: `thr-b-${i}`, seq: i }
        tasks.push(timed({ kind: 'propose', vpcId: 'vpc:storm-b', idx: i, txRef }, () =>
          bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-b/ontology/propose', {
            leaseRevision: 1,
            transcriptRef: txRef,
            fact: {
              aboutConceptId: sharedConcept.id,
              label: `Storm-B 사실 #${i}`,
              text: `vpc:storm-b 동시 검증 관찰 항목 #${i} (메트릭 ${20 + i}).`,
              displayFact: `Storm-B 관찰 #${i}`,
            },
          }),
        ))
      }

      for (let i = 1; i <= 5; i += 1) {
        const txRef = { vpcId: 'vpc:storm-c', threadId: `thr-c-${i}`, seq: i }
        tasks.push(timed({ kind: 'propose', vpcId: 'vpc:storm-c', idx: i, txRef }, () =>
          bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-c/ontology/propose', {
            leaseRevision: 1,
            transcriptRef: txRef,
            fact: {
              aboutConceptId: sharedConcept.id,
              label: `Storm-C 사실 #${i}`,
              text: `vpc:storm-c 동시 검증 관찰 항목 #${i} (단계 ${i}).`,
              displayFact: `Storm-C 관찰 #${i}`,
            },
          }),
        ))
      }

      for (let i = 1; i <= 3; i += 1) {
        tasks.push(timed({ kind: 'feed', vpcId: 'vpc:storm-a', expectedText: 'storm-a-repo-ok', idx: i }, () =>
          bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-a/feed', {
            tool: 'file_read',
            leaseRevision: 1,
            params: { path: stormADocPath },
          }),
        ))
      }

      for (let i = 1; i <= 2; i += 1) {
        tasks.push(timed({ kind: 'feed', vpcId: 'vpc:storm-c', expectedText: 'storm-c-repo-ok', idx: i }, () =>
          bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-c/feed', {
            tool: 'file_read',
            leaseRevision: 1,
            params: { path: stormCDocPath },
          }),
        ))
      }

      for (const vpcId of ['vpc:storm-a', 'vpc:storm-b', 'vpc:storm-c']) {
        tasks.push(timed({ kind: 'overwrite-attack', vpcId }, () =>
          bridgeJson(bridge1.port, 'POST', `/v1/vpc/sessions/${encodeURIComponent(vpcId)}/ontology/propose`, {
            leaseRevision: 1,
            allowOverwriteHuman: true,
            fact: {
              aboutConceptId: humanSubjectId,
              label: '무단 덮어쓰기 시도',
              text: `${vpcId}가 사람 사실을 덮어쓰려 함`,
              overwrite: true,
              replaceFactId: humanFactId,
            },
          }),
        ))
      }

      assert.equal(tasks.length, 33, 'Storm must fire exactly 33 concurrent requests')

      // Interleave order so all 3 VPCs & request kinds hit the bridge at once
      const interleaved = []
      const buckets = [
        tasks.slice(0, 10),
        tasks.slice(10, 20),
        tasks.slice(20, 25),
        tasks.slice(25, 30),
        tasks.slice(30, 33),
      ]
      while (buckets.some(b => b.length > 0)) {
        for (const b of buckets) {
          if (b.length > 0) interleaved.push(b.shift())
        }
      }

      const stormStart = performance.now()
      const results = await Promise.all(interleaved.map(fn => fn()))
      const stormTotalMs = performance.now() - stormStart

      // ZERO 500s, ZERO SQLITE_BUSY across all 33 responses
      const serverErrors = results.filter(r => r.res.status >= 500 || /SQLITE_BUSY/i.test(r.res.text))
      assert.deepEqual(
        serverErrors.map(e => ({ kind: e.kind, vpcId: e.vpcId, status: e.res.status, text: e.res.text.slice(0, 200) })),
        [],
        'Concurrent storm must have ZERO 500s and ZERO SQLITE_BUSY errors',
      )

      const proposeResults = results.filter(r => r.kind === 'propose')
      const feedResults = results.filter(r => r.kind === 'feed')
      const overwriteResults = results.filter(r => r.kind === 'overwrite-attack')

      assert.equal(proposeResults.length, 25)
      assert.equal(feedResults.length, 5)
      assert.equal(overwriteResults.length, 3)

      const seenNodeIds = new Set()
      const seenChangeIds = new Set()
      for (const item of proposeResults) {
        assert.equal(item.res.status, 200, `Storm propose ${item.vpcId}#${item.idx} failed: ${item.res.text}`)
        assert.equal(item.res.json?.ok, true)
        assert.equal(item.res.json?.provenance?.originHost, item.vpcId)
        assert.equal(item.res.json?.provenance?.resourceHost, OWNER_HOST_ID)
        assert.deepEqual(item.res.json?.provenance?.transcriptRef, item.txRef)
        assert.ok(item.res.json?.nodeId)
        assert.ok(item.res.json?.changeId)
        assert.equal(seenNodeIds.has(item.res.json.nodeId), false, 'Duplicate nodeId under concurrency')
        assert.equal(seenChangeIds.has(item.res.json.changeId), false, 'Duplicate changeId under concurrency')
        seenNodeIds.add(item.res.json.nodeId)
        seenChangeIds.add(item.res.json.changeId)
        stormProposedByVpc.get(item.vpcId).push({
          nodeId: item.res.json.nodeId,
          changeId: item.res.json.changeId,
          label: `${item.vpcId === 'vpc:storm-a' ? 'Storm-A' : item.vpcId === 'vpc:storm-b' ? 'Storm-B' : 'Storm-C'} 사실 #${item.idx}`,
          provenance: item.res.json.provenance,
        })
      }
      stormTranscriptRefs = {
        'vpc:storm-a': stormProposedByVpc.get('vpc:storm-a')[0].provenance,
        'vpc:storm-b': stormProposedByVpc.get('vpc:storm-b')[0].provenance,
        'vpc:storm-c': stormProposedByVpc.get('vpc:storm-c')[0].provenance,
      }

      for (const item of feedResults) {
        assert.equal(item.res.status, 200, `Storm feed ${item.vpcId}#${item.idx} failed: ${item.res.text}`)
        assert.equal(item.res.json?.feed?.ok, true)
        assert.equal(item.res.json?.feed?.redacted, true)
        assert.ok(item.res.json.feed.data.content.includes(item.expectedText))
        assertNoHostPathLeak(item.res.text, forbiddenLeaks, `storm feed ${item.vpcId}#${item.idx}`)
      }

      for (const item of overwriteResults) {
        assert.equal(item.res.status, 403, `allowOverwriteHuman from ${item.vpcId} must return 403, got ${item.res.status}`)
        assert.equal(item.res.json?.code, 'HUMAN_FACT_OVERWRITE_BLOCKED')
      }

      // Also verify explicit overwrite (without allowOverwriteHuman flag) targeting humanFactId -> 409 blocked
      const explicitHumanReplace = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-a/ontology/propose', {
        leaseRevision: 1,
        fact: {
          aboutConceptId: humanSubjectId,
          label: '대체 시도',
          text: '사람 작성 사실을 직접 교체 시도',
          overwrite: true,
          replaceFactId: humanFactId,
        },
      })
      assert.equal(explicitHumanReplace.status, 409)
      assert.equal(explicitHumanReplace.json?.code, 'HUMAN_FACT_OVERWRITE_BLOCKED')
      assert.ok(explicitHumanReplace.json?.protectedFactIds?.includes(humanFactId))

      // Verify ALL 25 facts exist in GET /ontology/graph with EXACT per-VPC provenance (ZERO cross-VPC mixup!)
      const graphAfterStorm = await bridgeJson(bridge1.port, 'GET', '/ontology/graph', undefined, ontoHeaders)
      assert.equal(graphAfterStorm.status, 200)
      const nodesById = new Map(graphAfterStorm.json.nodes.map(n => [n.id, n]))
      const logByChangeId = new Map((graphAfterStorm.json.membrainLog || []).map(e => [e.changeId, e]))

      const originCounts = { 'vpc:storm-a': 0, 'vpc:storm-b': 0, 'vpc:storm-c': 0 }
      for (const [vpcId, items] of stormProposedByVpc.entries()) {
        for (const item of items) {
          const node = nodesById.get(item.nodeId)
          assert.ok(node, `Lost ontology write! Missing node ${item.nodeId} for ${vpcId}`)
          assert.equal(node.type, 'fact')
          assert.equal(node.label, item.label)
          const logEntry = logByChangeId.get(item.changeId)
          assert.ok(logEntry, `Missing membrainLog entry ${item.changeId} for ${vpcId}`)
          assert.equal(logEntry.provenance?.originHost, vpcId, `Cross-VPC provenance mixup on ${item.nodeId}`)
          assert.equal(logEntry.provenance?.resourceHost, OWNER_HOST_ID)
          assert.ok(logEntry.added?.some(a => a.key === item.nodeId))
          originCounts[vpcId] += 1
        }
      }
      assert.deepEqual(originCounts, { 'vpc:storm-a': 10, 'vpc:storm-b': 10, 'vpc:storm-c': 5 })

      // Human-authored fact MUST be 100% untouched!
      const humanNode = nodesById.get(humanFactId)
      assert.ok(humanNode, 'Human-authored fact must remain intact')
      assert.equal(humanNode.value, humanFactText)
      assert.equal(humanNode.supersededBy ?? null, null)

      // Selective lifecycle: Purge ONLY vpc:storm-b (WITHOUT prior /revoke!), archive vpc:storm-c, keep vpc:storm-a active!
      const purgeStormB = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-b/purge', {
        reason: 'wave29_selective_purge_b',
      })
      assert.equal(purgeStormB.status, 200, `purge vpc:storm-b failed: ${purgeStormB.text}`)
      assert.equal(purgeStormB.json.purged, true)
      assert.equal(purgeStormB.json.deletedCount, 1)
      assert.equal(purgeStormB.json.notice, VPC_PURGED_SOURCE_NOTICE)
      assert.equal(fs.existsSync(path.join(chatDir, 'vpc-storm-b.sqlite')), false, 'vpc-storm-b.sqlite must be deleted')
      assert.equal(fs.existsSync(path.join(chatDir, 'vpc-storm-a.sqlite')), true, 'vpc-storm-a.sqlite must stay untouched')
      assert.equal(fs.existsSync(path.join(chatDir, 'vpc-storm-c.sqlite')), true, 'vpc-storm-c.sqlite must stay untouched')

      const archiveStormC = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-c/archive', {
        reason: 'wave29_selective_archive_c',
      })
      assert.equal(archiveStormC.status, 200, `archive vpc:storm-c failed: ${archiveStormC.text}`)
      assert.equal(archiveStormC.json.session.status, 'archived')

      // Verify vpc:storm-b's 10 facts STILL survive in owner ontology after purge!
      const graphAfterPurge = await bridgeJson(bridge1.port, 'GET', '/ontology/graph', undefined, ontoHeaders)
      assert.equal(graphAfterPurge.status, 200)
      const postPurgeIds = new Set(graphAfterPurge.json.nodes.map(n => n.id))
      for (const item of stormProposedByVpc.get('vpc:storm-b')) {
        assert.equal(postPurgeIds.has(item.nodeId), true, `vpc:storm-b fact ${item.nodeId} MUST survive purge`)
      }

      // Verify POST /v1/vpc/source-resolve across all 3 storm VPCs
      const resolveA = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/source-resolve', { provenance: stormTranscriptRefs['vpc:storm-a'] })
      assert.equal(resolveA.status, 200)
      assert.equal(resolveA.json.source.available, true)
      assert.equal(resolveA.json.source.status, 'active')
      assert.equal(resolveA.json.source.archived, false)

      const resolveB = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/source-resolve', { provenance: stormTranscriptRefs['vpc:storm-b'] })
      assert.equal(resolveB.status, 200)
      assert.equal(resolveB.json.source.available, false)
      assert.equal(resolveB.json.source.status, 'purged')
      assert.equal(resolveB.json.source.notice, '출처 가상 PC 기록이 정리됨')

      const resolveC = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/source-resolve', { provenance: stormTranscriptRefs['vpc:storm-c'] })
      assert.equal(resolveC.status, 200)
      assert.equal(resolveC.json.source.available, true)
      assert.equal(resolveC.json.source.archived, true)
      assert.equal(resolveC.json.source.status, 'archived')

      // CRITICAL SECURITY CHECK: Directly purged vpc:storm-b MUST immediately be locked out of BOTH /feed AND /ontology/propose with 403 LEASE_REVOKED!
      const stormBPostPurgePropose = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-b/ontology/propose', {
        fact: {
          aboutConceptId: sharedConcept.id,
          label: '정리 후 무단 기록',
          text: '정리(purge)된 가상 PC는 리스 폐기 호출 없이도 온톨로지 쓰기가 차단되어야 합니다.',
        },
      })
      assert.equal(
        stormBPostPurgePropose.status,
        403,
        `Directly purged vpc:storm-b MUST be blocked from /ontology/propose with 403, got ${stormBPostPurgePropose.status}: ${stormBPostPurgePropose.text}`,
      )
      assert.equal(stormBPostPurgePropose.json?.code, 'LEASE_REVOKED')

      const stormBPostPurgeFeed = await bridgeJson(bridge1.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-b/feed', {
        tool: 'file_read',
        params: { path: stormADocPath },
      })
      assert.equal(stormBPostPurgeFeed.status, 403)
      assert.equal(stormBPostPurgeFeed.json?.code, 'LEASE_REVOKED')

      const latencies = results.map(r => r.ms).sort((a, b) => a - b)
      st.diagnostic(
        `[Test 3 Storm] 33 parallel requests in ${stormTotalMs.toFixed(1)}ms `
        + `(p50=${percentile(latencies, 50).toFixed(1)}ms p95=${percentile(latencies, 95).toFixed(1)}ms max=${latencies.at(-1).toFixed(1)}ms) `
        + `25/25 ontology writes, 5/5 feeds, 3/3 human-overwrite 403, 0x 500/SQLITE_BUSY`,
      )
    })

    // ------------------------------------------------------------------
    // TEST 4: Full Live Bridge Cold Restart (SIGTERM -> Relaunch on Same EGDESK_DATA_DIR)
    // ------------------------------------------------------------------
    await t.test('Test 4: Full live Bridge SIGTERM cold restart on same EGDESK_DATA_DIR restores all VPC states, 25+2 ontology facts, P15 source resolution, and broker isolation', async (st) => {
      const port1 = bridge1.port
      const exitInfo = await bridge1.stop()
      bridge1 = null
      assert.notEqual(exitInfo.signal, 'SIGKILL', 'Bridge #1 MUST exit cleanly on SIGTERM without SIGKILL')
      assert.ok(
        exitInfo.code === 0 || exitInfo.signal === 'SIGTERM',
        `Bridge #1 expected clean exit (code 0 or SIGTERM), got code=${exitInfo.code} signal=${exitInfo.signal}`,
      )

      // Relaunch brand-new Bridge #2 on a fresh dynamic port with EXACT SAME dataDir + profileDir + EGDESK_VPC=1
      bridge2 = await spawnIsolatedBridge({
        dataDir,
        firefoxProfile: profileDir,
        excludePorts: new Set([port1]),
      })
      assert.notEqual(bridge2.port, port1, 'Bridge #2 must bind a distinct dynamic port')
      assert.equal(bridge2.health.ok, true)
      assert.deepEqual(bridge2.health.vpc, { ready: true, api: '/v1/vpc' })
      assert.equal(bridge2.health.ontology?.ready, true)

      // 1. Verify GET /v1/vpc/sessions restores exact states (default, includeArchived=1, includePurged=false)
      const listAll = await bridgeJson(bridge2.port, 'GET', '/v1/vpc/sessions?includeArchived=1&includePurged=1')
      assert.equal(listAll.status, 200)
      const byId = new Map(listAll.json.sessions.map(s => [s.vpcId, s]))
      assert.equal(byId.get('vpc:storm-a')?.status, 'active')
      assert.equal(byId.get('vpc:storm-a')?.revokedAt, null)
      assert.equal(byId.get('vpc:storm-a')?.transcriptsPurgedAt, null)

      assert.equal(byId.get('vpc:storm-c')?.status, 'archived')
      assert.ok(Number.isFinite(byId.get('vpc:storm-c')?.archivedAt))
      assert.ok(Number.isFinite(byId.get('vpc:storm-c')?.revokedAt))

      assert.ok(Number.isFinite(byId.get('vpc:storm-b')?.transcriptsPurgedAt))
      assert.ok(Number.isFinite(byId.get('vpc:storm-b')?.revokedAt))

      assert.ok(Number.isFinite(byId.get('vpc:ttl-short')?.lease?.expiresAt))
      assert.ok(byId.get('vpc:ttl-short').lease.expiresAt < Date.now())

      // Default GET /v1/vpc/sessions omits archived (vpc:storm-c)
      const listDefault = await bridgeJson(bridge2.port, 'GET', '/v1/vpc/sessions')
      assert.equal(listDefault.status, 200)
      const defaultIds = new Set(listDefault.json.sessions.map(s => s.vpcId))
      assert.equal(defaultIds.has('vpc:storm-a'), true)
      assert.equal(defaultIds.has('vpc:storm-c'), false, 'Archived vpc:storm-c must be omitted by default')

      // ?includePurged=false excludes purged vpc:storm-b cleanly
      const listNoPurged = await bridgeJson(bridge2.port, 'GET', '/v1/vpc/sessions?includePurged=false')
      assert.equal(listNoPurged.status, 200)
      const nonPurgedIds = new Set(listNoPurged.json.sessions.map(s => s.vpcId))
      assert.equal(nonPurgedIds.has('vpc:storm-a'), true)
      assert.equal(nonPurgedIds.has('vpc:storm-b'), false, 'Purged vpc:storm-b must be excluded when includePurged=false')

      // Per-session GET /v1/vpc/sessions/:id verifies exact leaseActive states after restart
      const getA = await bridgeJson(bridge2.port, 'GET', '/v1/vpc/sessions/vpc%3Astorm-a')
      assert.equal(getA.status, 200)
      assert.equal(getA.json.leaseActive.active, true)
      assert.equal(getA.json.leaseActive.code, 'LEASE_ACTIVE')

      const getB = await bridgeJson(bridge2.port, 'GET', '/v1/vpc/sessions/vpc%3Astorm-b')
      assert.equal(getB.status, 200)
      assert.equal(getB.json.leaseActive.active, false)
      assert.equal(getB.json.leaseActive.code, 'LEASE_REVOKED')
      assert.equal(getB.json.leaseActive.purged, true)

      const threadsB = await bridgeJson(bridge2.port, 'GET', '/v1/vpc/sessions/vpc%3Astorm-b/threads')
      assert.equal(threadsB.status, 200)
      assert.equal(threadsB.json.status, 'purged')
      assert.deepEqual(threadsB.json.threads, [])
      assert.equal(threadsB.json.notice, VPC_PURGED_SOURCE_NOTICE)

      const getC = await bridgeJson(bridge2.port, 'GET', '/v1/vpc/sessions/vpc%3Astorm-c')
      assert.equal(getC.status, 200)
      assert.equal(getC.json.leaseActive.active, false)
      assert.equal(getC.json.leaseActive.code, 'LEASE_REVOKED')
      assert.equal(getC.json.leaseActive.archived, true)

      const getTtl = await bridgeJson(bridge2.port, 'GET', '/v1/vpc/sessions/vpc%3Attl-short')
      assert.equal(getTtl.status, 200)
      assert.equal(getTtl.json.leaseActive.active, false)
      assert.equal(getTtl.json.leaseActive.code, 'LEASE_EXPIRED')

      // 2. Verify GET /ontology/graph still has all 25 storm VPC facts + ttl-short fact + human fact intact!
      const graphAfterRestart = await bridgeJson(bridge2.port, 'GET', '/ontology/graph', undefined, ontoHeaders)
      assert.equal(graphAfterRestart.status, 200)
      const nodesAfter = new Map(graphAfterRestart.json.nodes.map(n => [n.id, n]))
      const logAfter = new Map((graphAfterRestart.json.membrainLog || []).map(e => [e.changeId, e]))

      let verifiedStormFacts = 0
      for (const [vpcId, items] of stormProposedByVpc.entries()) {
        for (const item of items) {
          assert.ok(nodesAfter.has(item.nodeId), `Post-restart missing node ${item.nodeId} (${vpcId})`)
          assert.equal(logAfter.get(item.changeId)?.provenance?.originHost, vpcId)
          verifiedStormFacts += 1
        }
      }
      assert.equal(verifiedStormFacts, 25)
      assert.ok(nodesAfter.has(ttlPreExpiryNodeId), 'Pre-expiry vpc:ttl-short fact must survive cold restart')
      assert.equal(nodesAfter.get(humanFactId)?.value, humanFactText, 'Owner human fact must survive cold restart untouched')

      // 3. Verify POST /v1/vpc/source-resolve after cold restart
      const resA = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/source-resolve', { provenance: stormTranscriptRefs['vpc:storm-a'] })
      assert.equal(resA.status, 200)
      assert.equal(resA.json.source.available, true)
      assert.equal(resA.json.source.status, 'active')

      const resB = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/source-resolve', { provenance: stormTranscriptRefs['vpc:storm-b'] })
      assert.equal(resB.status, 200)
      assert.equal(resB.json.source.available, false)
      assert.equal(resB.json.source.status, 'purged')
      assert.equal(resB.json.source.notice, '출처 가상 PC 기록이 정리됨')

      const resC = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/source-resolve', { provenance: stormTranscriptRefs['vpc:storm-c'] })
      assert.equal(resC.status, 200)
      assert.equal(resC.json.source.available, true)
      assert.equal(resC.json.source.archived, true)
      assert.equal(resC.json.source.status, 'archived')

      // 4. Post-restart broker enforcement:
      //    - vpc:storm-a CAN still read repoA (200), still BLOCKED from repoC (403 PATH_NOT_PERMITTED)
      //    - vpc:storm-b (purged) BLOCKED from /feed & /ontology/propose (403 LEASE_REVOKED) & /lease (409 LEASE_REVOKED)
      //    - vpc:storm-c (archived) BLOCKED from /feed & /ontology/propose (403 LEASE_REVOKED) & /lease (409 VPC_ARCHIVED)
      //    - vpc:ttl-short (expired) BLOCKED from /feed & /ontology/propose (403 LEASE_EXPIRED)
      const stormAReadA = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-a/feed', {
        tool: 'file_read',
        leaseRevision: 1,
        params: { path: stormADocPath },
      })
      assert.equal(stormAReadA.status, 200, `Post-restart storm-a read repoA failed: ${stormAReadA.text}`)
      assert.equal(stormAReadA.json.feed.redacted, true)
      assert.ok(stormAReadA.json.feed.data.content.includes('storm-a-repo-ok'))
      assertNoHostPathLeak(stormAReadA.text, forbiddenLeaks, 'post-restart storm-a read repoA')

      const stormAReadC = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-a/feed', {
        tool: 'file_read',
        leaseRevision: 1,
        params: { path: stormCDocPath },
      })
      assert.equal(stormAReadC.status, 403)
      assert.equal(stormAReadC.json.code, 'PATH_NOT_PERMITTED')

      const stormBFeed = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-b/feed', {
        tool: 'file_read',
        params: { path: stormADocPath },
      })
      assert.equal(stormBFeed.status, 403)
      assert.equal(stormBFeed.json.code, 'LEASE_REVOKED')

      const stormBPropose = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-b/ontology/propose', {
        fact: { newConcept: { label: '재기동 후 정리 차단', body: '차단' }, label: '차단', text: '차단' },
      })
      assert.equal(stormBPropose.status, 403)
      assert.equal(stormBPropose.json.code, 'LEASE_REVOKED')

      const stormBLeasePatch = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-b/lease', {
        notes: 'attempt-resurrect-purged',
      })
      assert.equal(stormBLeasePatch.status, 409)
      assert.equal(stormBLeasePatch.json.code, 'LEASE_REVOKED')

      const stormCFeed = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-c/feed', {
        tool: 'file_read',
        params: { path: stormCDocPath },
      })
      assert.equal(stormCFeed.status, 403)
      assert.equal(stormCFeed.json.code, 'LEASE_REVOKED')

      const stormCPropose = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-c/ontology/propose', {
        fact: { newConcept: { label: '재기동 후 보관 차단', body: '차단' }, label: '차단', text: '차단' },
      })
      assert.equal(stormCPropose.status, 403)
      assert.equal(stormCPropose.json.code, 'LEASE_REVOKED')

      const stormCLeasePatch = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/sessions/vpc%3Astorm-c/lease', {
        notes: 'attempt-resurrect-archived',
      })
      assert.equal(stormCLeasePatch.status, 409)
      assert.equal(stormCLeasePatch.json.code, 'VPC_ARCHIVED')

      const ttlFeedAfter = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/sessions/vpc%3Attl-short/feed', {
        tool: 'file_read',
        params: { path: ttlDocPath },
      })
      assert.equal(ttlFeedAfter.status, 403)
      assert.equal(ttlFeedAfter.json.code, 'LEASE_EXPIRED')

      const ttlProposeAfter = await bridgeJson(bridge2.port, 'POST', '/v1/vpc/sessions/vpc%3Attl-short/ontology/propose', {
        fact: { newConcept: { label: '재기동 후 만료 차단', body: '차단' }, label: '차단', text: '차단' },
      })
      assert.equal(ttlProposeAfter.status, 403)
      assert.equal(ttlProposeAfter.json.code, 'LEASE_EXPIRED')

      // Verify zero leftover .lock / .tmp files in dataDir/vpc after full lifecycle + cold restart
      const vpcFiles = fs.readdirSync(path.join(dataDir, 'vpc'))
      assert.deepEqual(vpcFiles, ['registry.json'], `Unexpected leftover files in dataDir/vpc: ${JSON.stringify(vpcFiles)}`)

      st.diagnostic(
        `[Test 4 Cold Restart] SIGTERM exit (${exitInfo.durationMs}ms, code=${exitInfo.code}, signal=${exitInfo.signal}) `
        + `-> relaunched port ${port1}->${bridge2.port}: 4 VPC states, 25+2 facts, P15 resolution, and post-restart broker fences 100% verified`,
      )
    })
  } finally {
    await bridge1?.stop()
    await bridge2?.stop()
    cleanupPrivateTmpDir(tempRoot, 'wave29-t234-')
  }
})
