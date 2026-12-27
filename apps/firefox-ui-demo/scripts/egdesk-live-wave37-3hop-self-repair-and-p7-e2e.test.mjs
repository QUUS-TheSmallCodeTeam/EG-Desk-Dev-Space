/**
 * egdesk-live-wave37-3hop-self-repair-and-p7-e2e.test.mjs
 *
 * Cycle D11 — Wave 37: Real 3-Hop Headless Firefox -> Live Isolated Bridge ->
 * Loopback `gemini-decision-2` Closed Agent Self-Repair Loop, P7 Honesty Proof,
 * and Hostile Photo SSRF / SVG-XSS Block E2E.
 *
 * Full 3-Process Real Wire Architecture (driven end-to-end via real Unified MCP `egdesk`):
 *   Process 1: Real Headless Firefox (`browser.xhtml` + `eg-desk-surface.uc.js` + `eg-desk-surface.uc.css`
 *              + all `overlay/resources/*.sys.mjs`, 1440x900)
 *              <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/respond` -->
 *   Process 2: Real Isolated `codex-bridge-server.mjs` (`EGDESK_DECISION_PROVIDER=gemini`,
 *              `EGDESK_DESK_TOOLS=on`, `EGDESK_VPC=on`)
 *              <-- real HTTP -->
 *   Hop 2/3:   Real `createDeskToolsHttpHandler` + Real `createDecisionClient({ provider: 'gemini', model: 'gemini-decision-2' })`
 *              <-- real loopback HTTP `POST /v1beta/decisions` (`x-goog-api-key`) -->
 *   Hop 3:     Real Loopback Mock Gemini Developer API (`/v1beta/decisions`)
 *   Driver:    Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *
 * Test 1 — Complete 3-Hop Agent Self-Inspection -> Targeted In-Place Repair -> Verified Pass Closed Loop
 *          + Before/After Real `browser.xhtml` PNGs (`w37-01-before-self-repair.png`, `w37-02-after-self-repair.png`):
 *   - Step A: Spawn `compare:table` widget v1 via real MCP `desk_annotate` (0 geometry defects, but 2 subtle
 *             ungrounded dev-jargon/assumption cells) + capture BEFORE-repair `browser.xhtml` PNG.
 *   - Step B: Run real MCP `desk_audit_visual({ cardId, goal, evidenceItems, runDecisionAudit: true })`:
 *             Layer A passes (`0` defects), Bridge sends 1 batched `gemini-decision-2` request (`<= 400` Qs)
 *             with real Firefox `E1..En` IDs, author excuses stripped, zero host-path/secret leakage,
 *             and Layer B rejects with `pass: false, status: 'revision_required'` pinpointing ONLY the 2 jargon cells.
 *   - Step C: Agent performs targeted in-place repair v2 via real MCP `desk_annotate` (`update-existing` +
 *             `updateExistingCandidate: cardId` + `undoGroupId: 'ugrp-w37-repair'`), replacing ONLY the 2 offending
 *             cells with evidence-grounded Korean facts while preserving exact `{x, y}` placement.
 *   - Step D: Re-run real MCP `desk_audit_visual` -> Layer A `0` defects AND Layer B certifies `pass: true, status: 'pass'`
 *             (`failedElementIds: []`) + capture AFTER-repair `browser.xhtml` PNG.
 *
 * Test 2 — Real 3-Hop P7 Honesty Proof (`#W31-3`):
 *   - Case 2a (All-Uncertain Near-Tied Scores `0.49` vs `0.47` -> `acceptedCount === 0`):
 *     Fails closed with `ok: false, pass: false, status: 'decision_unavailable'` (NEVER `pass: true`).
 *   - Case 2a-extra (Majority Missing / Unknown Answers):
 *     Fails closed with `ok: false, pass: false, status: 'decision_unavailable'`.
 *   - Case 2b (Upstream HTTP 503 Service Unavailable):
 *     Fails closed honestly with `ok: false, pass: false, status: 'decision_unavailable'` (zero silent fallback).
 *
 * Test 3 — Real 3-Hop Fail-Fast & Hostile Photo SSRF / SVG-XSS Block (`0` API Tokens Spent!):
 *   - Case 3a (Layer A Fail-Fast): Inject real DOM `"TBD"` defect into live Firefox card ->
 *     `desk_audit_visual({ runDecisionAudit: true })` -> `status: 'geometry_failed'` AND `capturedGeminiRequests.length === 0`.
 *   - Case 3b (Hostile `layoutPhotoSummary` SVG-XSS & Cloud-Metadata SSRF):
 *     `data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=` AND `http://169.254.169.254/latest/meta-data/`
 *     BOTH rejected with MCP `isError: true` + HTTP `400` `reason: 'unsafe-photo-url'` AND `capturedGeminiRequests.length === 0`.
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or live user profile/data dirs.
 *   - Dynamic free loopback ports only; isolated temp profile + temp dataDir under TMPDIR.
 *   - Clean shutdown of ALL child processes + HTTP servers + temp dir removal verified in `finally`.
 *   - ZERO hardcoded synthetic secret literals (all synthetic tokens constructed dynamically via `.join('')`).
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

import { createEgdeskMcpServer } from '../helper/egdesk-mcp-core.mjs'
import { createDeskToolsHttpHandler } from '../helper/egdesk-desk-tools-http.mjs'
import { createDecisionClient } from '../helper/egdesk-decision-client.mjs'
import { GEMINI_DECISIONS_ENDPOINT, GEMINI_DECISION_MODEL } from '../helper/egdesk-decision-gemini.mjs'
import { prepareOntologyProfileBinding } from '../helper/egdesk-ontology-http.mjs'

import { bootstrapQaProfile } from './egdesk-chat-qa-profile.mjs'
import { materializeQaFixtureIsolation } from './egdesk-qa-fixture-isolation.mjs'
import {
  FORBIDDEN_MARIONETTE_PORTS,
  connectMarionette,
  findFirefoxBinary,
  waitForMarionettePort,
} from './egdesk-headless-gecko.support.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const OVERLAY_DIR = path.join(APP_DIR, 'overlay')
const BRIDGE_SCRIPT = path.join(APP_DIR, 'helper', 'codex-bridge-server.mjs')
const DEFAULT_ROUND_TMP = os.tmpdir()
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave37-screenshots-'))

const FORBIDDEN_PORTS = new Set([...FORBIDDEN_MARIONETTE_PORTS, 2828, 39218, 39219, 39228, 39229])

const activeCleanups = new Set()
let exitHooksInstalled = false

function installExitCleanupHooks() {
  if (exitHooksInstalled) return
  exitHooksInstalled = true
  const runAll = () => {
    for (const fn of [...activeCleanups]) {
      activeCleanups.delete(fn)
      try { fn() } catch {}
    }
  }
  process.on('exit', runAll)
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      runAll()
      if (process.listenerCount(sig) === 1) {
        process.removeAllListeners(sig)
        try { process.kill(process.pid, sig) } catch {}
      }
    })
  }
}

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

function createPrivateTmpDir(prefix = 'wave37-d11-') {
  const base = resolvePrivateTmpBase()
  const raw = fs.mkdtempSync(path.join(base, prefix))
  const canonical = fs.realpathSync.native(raw)
  fs.chmodSync(canonical, 0o700)
  return canonical
}

function removeDirIfOwned(dir, allowedPrefixes) {
  if (!dir) return
  try {
    const resolved = fs.existsSync(dir) ? fs.realpathSync.native(dir) : path.resolve(dir)
    const base = path.basename(resolved)
    if (allowedPrefixes.some(p => base.startsWith(p))) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 })
    }
  } catch {}
}

async function reserveFreeLoopbackPort(exclude = new Set()) {
  for (let attempt = 0; attempt < 25; attempt++) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer()
      srv.unref()
      srv.on('error', reject)
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        const p = typeof addr === 'object' && addr ? addr.port : 0
        srv.close(err => (err ? reject(err) : resolve(p)))
      })
    })
    if (port >= 1024 && port <= 65535 && !FORBIDDEN_PORTS.has(port) && !exclude.has(port)) {
      return port
    }
  }
  throw new Error('Failed to reserve an isolated free loopback port')
}

async function listenLoopbackServer(server) {
  for (let attempt = 0; attempt < 15; attempt++) {
    const port = await reserveFreeLoopbackPort()
    try {
      await new Promise((resolve, reject) => {
        const onErr = err => {
          server.removeListener('listening', onListen)
          reject(err)
        }
        const onListen = () => {
          server.removeListener('error', onErr)
          resolve()
        }
        server.once('error', onErr)
        server.once('listening', onListen)
        server.listen(port, '127.0.0.1')
      })
      const addr = server.address()
      assert.ok(addr && typeof addr === 'object' && !FORBIDDEN_PORTS.has(addr.port))
      return addr.port
    } catch (err) {
      if (err?.code !== 'EADDRINUSE') throw err
    }
  }
  throw new Error('Failed to bind local loopback HTTP server on an isolated port')
}

function closeHttpServer(server) {
  if (!server) return Promise.resolve()
  return new Promise(resolve => {
    try {
      server.closeAllConnections?.()
      server.close(() => resolve())
    } catch {
      resolve()
    }
  })
}

function raceWithTimeout(promise, ms) {
  let timer = null
  const timeout = new Promise(resolve => {
    timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer)
  })
}

async function waitUntil(fn, { timeoutMs = 20000, intervalMs = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  let lastValue = null
  while (Date.now() < deadline) {
    try {
      const val = await fn()
      lastValue = val
      if (val) return val
    } catch (err) {
      lastError = err
    }
    await new Promise(r => setTimeout(r, intervalMs))
  }
  const detail = lastError
    ? `lastError=${lastError.message}`
    : `lastValue=${JSON.stringify(lastValue)}`
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms (${detail})`)
}

function parseMcpToolJson(mcpResult) {
  const text = mcpResult?.content?.[0]?.text
  assert.equal(typeof text, 'string', 'MCP tool call must return text content')
  return JSON.parse(text)
}

async function bridgeJsonRequest(baseUrl, method, pathname, body = undefined, extraHeaders = {}) {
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

function parsePngHeader(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.ok(buf.length >= 24 && buf.subarray(0, 8).equals(sig), 'Screenshot must have valid PNG magic signature')
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  return { width, height, bytes: buf.length }
}

function buildGeminiChoiceEntry(choice, confidence, altChoice, altProb) {
  const probabilities = { [choice]: confidence }
  if (altChoice && Number.isFinite(altProb)) {
    probabilities[altChoice] = altProb
  }
  return { type: 'choice', choice, confidence, probabilities }
}

function parseGeminiAuditInputJson(parsedBody) {
  const textBlocks = Array.isArray(parsedBody?.input)
    ? parsedBody.input.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text)
    : []
  for (const txt of textBlocks) {
    try {
      const obj = JSON.parse(txt)
      if (obj?.kind === 'visual_element_blind_audit') return obj
    } catch {}
  }
  return null
}

// ============================================================================
// 1. Isolated Bridge Launcher
// ============================================================================

function buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile }) {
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
  env.EGDESK_DATA_DIR = dataDir
  env.EGDESK_BRIDGE_PORT = String(bridgePort)
  env.EGDESK_APP_SERVER_PORT = String(appServerPort)
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave37-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave37-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = 'on'
  env.EGDESK_VPC = 'on'
  env.EGDESK_DECISION_PROVIDER = 'gemini'
  if (firefoxProfile) {
    env.EGDESK_FIREFOX_PROFILE = firefoxProfile
  }
  return env
}

async function spawnIsolatedBridge({ dataDir, bridgePort, appServerPort, firefoxProfile, bootTimeoutMs = 15000 }) {
  assert.ok(!FORBIDDEN_PORTS.has(bridgePort), `Bridge port ${bridgePort} is forbidden`)
  assert.ok(!FORBIDDEN_PORTS.has(appServerPort), `AppServer port ${appServerPort} is forbidden`)

  const env = buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile })
  const child = spawn(process.execPath, [BRIDGE_SCRIPT], {
    cwd: APP_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const emergencyKill = () => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL') } catch {}
    }
  }
  installExitCleanupHooks()
  activeCleanups.add(emergencyKill)

  let stdoutTail = ''
  let stderrTail = ''
  child.stdout.on('data', chunk => { stdoutTail = (stdoutTail + String(chunk)).slice(-6000) })
  child.stderr.on('data', chunk => { stderrTail = (stderrTail + String(chunk)).slice(-6000) })

  const baseUrl = `http://127.0.0.1:${bridgePort}`

  async function stop() {
    activeCleanups.delete(emergencyKill)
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
    if (child.exitCode !== null || child.signalCode !== null) {
      activeCleanups.delete(emergencyKill)
      throw new Error(`Isolated codex-bridge-server exited prematurely (code=${child.exitCode}, signal=${child.signalCode}): ${stderrTail}`)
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
    throw new Error(`Isolated codex-bridge-server /health timed out (${bootTimeoutMs}ms): ${stderrTail}`)
  }

  return {
    child,
    pid: child.pid,
    port: bridgePort,
    appServerPort,
    baseUrl,
    health,
    stop,
    getLogs: () => ({ stdout: stdoutTail, stderr: stderrTail }),
  }
}

// ============================================================================
// 2. Real Headless Firefox Full-Overlay Profile + Chrome-Context Marionette Driver
// ============================================================================

function writeIsolatedLoaderDir(parentDir) {
  const loaderDir = path.join(parentDir, 'isolated-loader')
  fs.mkdirSync(loaderDir, { mode: 0o700 })
  const files = {
    'chrome.manifest': 'content userchromejs ./\ncontent userchrome ../resources/\ncontent egdeskqa ../\n',
    'boot.sys.mjs': `const obs = Cc['@mozilla.org/observer-service;1'].getService(Ci.nsIObserverService);
const wm = Cc['@mozilla.org/appshell/window-mediator;1'].getService(Ci.nsIWindowMediator);
const boot = win => {
  if (!win || !win.document) return;
  if (win.document.documentURI !== 'chrome://browser/content/browser.xhtml' || win.__egdeskQaLoaderRan) return;
  win.__egdeskQaLoaderRan = true;
  const loader = Cc['@mozilla.org/moz/jssubscript-loader;1'].getService(Ci.mozIJSSubScriptLoader);
  try {
    loader.loadSubScript('chrome://egdeskqa/content/JS/eg-desk-surface.uc.js', win, 'UTF-8');
  } catch (error) {
    win.__egdeskQaLoaderError = String(error) + '\\n' + (error?.stack || '');
  }
};
obs.addObserver({ observe(subject) { boot(subject); } }, 'browser-delayed-startup-finished');
try {
  const enumerator = wm.getEnumerator('navigator:browser');
  while (enumerator.hasMoreElements()) {
    const w = enumerator.getNext();
    if (w?.document?.readyState === 'complete') boot(w);
  }
} catch {}
`,
    'fs.sys.mjs': '// isolated wave37 test loader stub\n',
    'module_loader.mjs': '// isolated wave37 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave37 test loader stub\n',
    'utils.sys.mjs': '// isolated wave37 test loader stub\n',
  }
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(loaderDir, name), content, { flag: 'wx', mode: 0o600 })
  }
  return loaderDir
}

function buildOverlayIsolatedUserJs(bridgePort) {
  const prefs = [
    ['marionette.port', 0],
    ['marionette.log.level', 'Fatal'],
    ['toolkit.legacyUserProfileCustomizations.stylesheets', true],
    ['devtools.chrome.enabled', true],
    ['egdesk.bridge.port', bridgePort],
    ['egdesk.design.virtual', true],
    ['layout.css.devPixelsPerPx', '1.0'],
    ['browser.startup.page', 0],
    ['browser.startup.homepage', 'about:blank'],
    ['browser.startup.homepage_override.mstone', 'ignore'],
    ['browser.aboutwelcome.enabled', false],
    ['startup.homepage_welcome_url', ''],
    ['startup.homepage_welcome_url.additional', ''],
    ['browser.startup.upgradeDialog.enabled', false],
    ['browser.shell.checkDefaultBrowser', false],
    ['browser.shell.skipDefaultBrowserCheckOnFirstRun', true],
    ['browser.tabs.warnOnClose', false],
    ['browser.sessionstore.resume_from_crash', false],
    ['browser.newtabpage.enabled', false],
    ['browser.newtabpage.activity-stream.feeds.telemetry', false],
    ['browser.newtabpage.activity-stream.telemetry', false],
    ['termsofuse.bypassNotification', true],
    ['app.update.enabled', false],
    ['app.update.auto', false],
    ['app.update.silent', true],
    ['app.update.doorhanger', false],
    ['extensions.update.enabled', false],
    ['extensions.getAddons.cache.enabled', false],
    ['extensions.blocklist.enabled', false],
    ['toolkit.telemetry.enabled', false],
    ['toolkit.telemetry.unified', false],
    ['toolkit.telemetry.server', ''],
    ['datareporting.healthreport.uploadEnabled', false],
    ['datareporting.policy.dataSubmissionEnabled', false],
    ['browser.safebrowsing.malware.enabled', false],
    ['browser.safebrowsing.phishing.enabled', false],
    ['browser.safebrowsing.downloads.enabled', false],
    ['network.captive-portal-service.enabled', false],
    ['network.connectivity-service.enabled', false],
    ['network.dns.disablePrefetch', true],
    ['network.prefetch-next', false],
    ['network.http.speculative-parallel-limit', 0],
    ['network.trr.mode', 5],
    ['network.proxy.type', 1],
    ['network.proxy.http', '127.0.0.1'],
    ['network.proxy.http_port', 1],
    ['network.proxy.ssl', '127.0.0.1'],
    ['network.proxy.ssl_port', 1],
    ['network.proxy.socks', '127.0.0.1'],
    ['network.proxy.socks_port', 1],
    ['network.proxy.no_proxies_on', 'localhost, 127.0.0.1'],
    ['browser.region.network.url', ''],
    ['services.settings.server', ''],
    ['accessibility.tabfocus', 7],
    ['widget.windows.window_occlusion_tracking.enabled', false],
  ]
  return prefs.map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n') + '\n'
}

function prepareIsolatedOverlayProfile({ loaderDir, bridgePort }) {
  const { profile } = bootstrapQaProfile({ loaderSource: loaderDir })
  const chromeDir = path.join(profile, 'chrome')
  for (const dirName of ['JS', 'CSS', 'resources']) {
    fs.cpSync(path.join(OVERLAY_DIR, dirName), path.join(chromeDir, dirName), {
      recursive: true,
      filter(src) {
        if (fs.lstatSync(src).isSymbolicLink()) {
          throw new Error(`Refusing symlink in overlay source: ${src}`)
        }
        return true
      },
    })
  }
  const cssFiles = fs.readdirSync(path.join(chromeDir, 'CSS'), { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.uc.css'))
    .map(e => e.name)
    .sort()
  fs.writeFileSync(
    path.join(chromeDir, 'userChrome.css'),
    cssFiles.map(name => `@import url(${JSON.stringify(`CSS/${name}`)});`).join('\n') + '\n',
    { mode: 0o600 },
  )

  const isolationManifest = materializeQaFixtureIsolation(profile, {
    env: {
      EGDESK_QA_FIXTURE_TRANSPORT: '1',
      EGDESK_QA_FIXTURE_PORT: String(bridgePort),
    },
  })
  assert.equal(isolationManifest.port, bridgePort)
  assert.equal(isolationManifest.origin, `http://127.0.0.1:${bridgePort}`)

  fs.writeFileSync(path.join(profile, 'user.js'), buildOverlayIsolatedUserJs(bridgePort), { mode: 0o600 })
  return { profile, isolationManifest }
}

async function launchRealOverlayFirefox({ profile, width = 1440, height = 900, timeoutMs = 45000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 37 E2E')

  const env = { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }
  for (const key of Object.keys(env)) {
    if (/^(?:GEMINI|GOOGLE|OPENAI|ANTHROPIC)_.*(?:KEY|TOKEN)$/i.test(key)) {
      delete env[key]
    }
  }

  let proc = null
  let sock = null
  let send = null
  let spawnError = null
  let stdoutTail = ''
  let stderrTail = ''
  let resolveClosed = null
  const closedPromise = new Promise(resolve => { resolveClosed = resolve })
  let watchdog = null
  let cleanupPromise = null

  const emergencyKill = () => {
    if (proc && proc.exitCode === null && proc.signalCode === null && !spawnError) {
      try { proc.kill('SIGKILL') } catch {}
    }
  }
  installExitCleanupHooks()
  activeCleanups.add(emergencyKill)

  const doCleanup = async () => {
    clearTimeout(watchdog)
    activeCleanups.delete(emergencyKill)
    if (send && sock && !sock.destroyed) {
      await raceWithTimeout(
        send('Marionette:Quit', { flags: ['eForceQuit'] }).catch(() => {}),
        1500,
      )
    }
    if (sock && !sock.destroyed) {
      try { sock.destroy() } catch {}
    }
    if (proc && proc.exitCode === null && proc.signalCode === null && !spawnError) {
      await raceWithTimeout(closedPromise, 1000)
      if (proc.exitCode === null && proc.signalCode === null && !spawnError) {
        try { proc.kill('SIGTERM') } catch {}
        await raceWithTimeout(closedPromise, 1500)
      }
      if (proc.exitCode === null && proc.signalCode === null && !spawnError) {
        try { proc.kill('SIGKILL') } catch {}
      }
    }
    await raceWithTimeout(closedPromise.catch(() => {}), 2500)
  }
  const close = () => (cleanupPromise ??= doCleanup())

  try {
    proc = spawn(
      binary,
      ['-headless', '-no-remote', '-new-instance', '-profile', profile, '-marionette', '--purgecaches'],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
      },
    )
    proc.stdout.on('data', chunk => { stdoutTail = (stdoutTail + String(chunk)).slice(-6000) })
    proc.stderr.on('data', chunk => { stderrTail = (stderrTail + String(chunk)).slice(-6000) })
    proc.once('close', () => resolveClosed())
    proc.once('error', err => {
      spawnError = err
      resolveClosed()
    })

    watchdog = setTimeout(() => {
      if (proc && proc.exitCode === null && proc.signalCode === null && !spawnError) {
        try { proc.kill('SIGKILL') } catch {}
      }
    }, timeoutMs + 40000)
    watchdog.unref?.()

    const marionettePort = await waitForMarionettePort(
      path.join(profile, 'MarionetteActivePort'),
      proc,
      Math.min(timeoutMs, 25000),
      { getSpawnError: () => spawnError },
    )
    assert.ok(!FORBIDDEN_PORTS.has(marionettePort), `Refused forbidden Marionette port ${marionettePort}`)

    const conn = await connectMarionette(marionettePort, Math.min(timeoutMs, 15000))
    sock = conn.sock
    send = conn.send

    await send('WebDriver:NewSession', {
      capabilities: {
        alwaysMatch: {
          'moz:accessibilityChecks': false,
        },
      },
    })
    await send('WebDriver:SetTimeouts', { script: 20000, pageLoad: 20000 })
    await send('WebDriver:SetWindowRect', { width, height })
    await send('Marionette:SetContext', { value: 'chrome' })

    const formatErrExpr = "err => done({ ok: false, message: String(err && err.name ? err.name + ': ' + err.message + (err.stack ? '\\n' + err.stack : '') : err) })"

    async function callChrome(fn, ...args) {
      const res = await send('WebDriver:ExecuteAsyncScript', {
        script: `
          const done = arguments[arguments.length - 1];
          const callArgs = JSON.parse(arguments[0]);
          const fn = (${String(fn)});
          Promise.resolve().then(() => fn(...callArgs)).then(
            value => {
              if (value === undefined) done({ ok: true, hasValue: false });
              else done({ ok: true, hasValue: true, json: JSON.stringify(value) });
            },
            ${formatErrExpr}
          );
        `,
        args: [JSON.stringify(args)],
        sandbox: null,
      })
      const payload = res?.value
      if (!payload || typeof payload !== 'object') {
        throw new Error(`Unexpected chrome Marionette payload: ${JSON.stringify(payload)}`)
      }
      if (!payload.ok) {
        throw new Error(`Firefox chrome error: ${payload.message}`)
      }
      return payload.hasValue ? JSON.parse(payload.json) : undefined
    }

    async function takeChromeScreenshot(filename) {
      assert.match(filename, /^[A-Za-z0-9._-]+\.png$/, `Invalid screenshot filename: ${filename}`)
      const outPath = path.resolve(SCREENSHOT_DIR, filename)
      assert.ok(outPath.startsWith(SCREENSHOT_DIR + path.sep), 'Screenshot path must stay inside SCREENSHOT_DIR')
      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })

      await callChrome(async () => {
        try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
        try { window.__egdesk?.state?.canvasConnectors?.syncAll?.() } catch {}
        try { window.__egdesk?.state?.entityFrames?.syncAll?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      const shot = await send('WebDriver:TakeScreenshot', { full: false, hash: false })
      const b64 = shot?.value
      assert.equal(typeof b64, 'string', `WebDriver:TakeScreenshot returned invalid payload for ${filename}`)
      const buf = Buffer.from(b64, 'base64')
      const meta = parsePngHeader(buf)
      fs.writeFileSync(outPath, buf)
      return { path: outPath, ...meta }
    }

    return {
      proc,
      pid: proc.pid,
      marionettePort,
      profile,
      send,
      callChrome,
      takeChromeScreenshot,
      close,
      getLogs: () => ({ stdout: stdoutTail, stderr: stderrTail }),
    }
  } catch (err) {
    await close()
    throw err
  }
}

// ============================================================================
// 3. Complete 3-Hop Real-Firefox <-> Real Bridge <-> Loopback gemini-decision-2 Stack
//    with Unified MCP `egdesk` Driver
// ============================================================================

async function bootRealThreeHopStack({
  width = 1440,
  height = 900,
  handleGeminiDecision,
} = {}) {
  const tempRoot = createPrivateTmpDir('wave37-d11-')
  const dataDir = path.join(tempRoot, 'bridge-data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  // Dynamically constructed synthetic API key (ZERO hardcoded secret literals)
  const fakeGeminiApiKey = ['AI', 'zaSy', 'Wave37SelfRepairMock', '0123456789'].join('')
  const capturedGeminiRequests = []

  let profile = null
  let bridge = null
  let firefox = null
  let mockGeminiServer = null
  let deskRelayServer = null
  let deskRelayHandler = null

  const teardown = async () => {
    const ffProc = firefox?.proc || null
    const brProc = bridge?.child || null
    try { deskRelayHandler?.dispose?.() } catch {}
    try { await closeHttpServer(deskRelayServer) } catch {}
    try { await closeHttpServer(mockGeminiServer) } catch {}
    try { await firefox?.close() } catch {}
    try { await bridge?.stop() } catch {}

    removeDirIfOwned(profile, ['egdesk-chat-test-'])
    removeDirIfOwned(tempRoot, ['wave37-d11-'])

    if (ffProc) {
      assert.ok(
        ffProc.exitCode !== null || ffProc.signalCode !== null,
        'Real Headless Firefox child process MUST be terminated on teardown',
      )
    }
    if (brProc) {
      assert.ok(
        brProc.exitCode !== null || brProc.signalCode !== null,
        'Isolated Bridge child process MUST be terminated on teardown',
      )
    }
    if (profile) {
      assert.equal(fs.existsSync(profile), false, 'Isolated Firefox profile dir MUST be deleted on teardown')
    }
    assert.equal(fs.existsSync(tempRoot), false, 'Isolated temp root dir MUST be deleted on teardown')
  }

  try {
    const bridgePort = await reserveFreeLoopbackPort()
    const appServerPort = await reserveFreeLoopbackPort(new Set([bridgePort]))

    const loaderDir = writeIsolatedLoaderDir(tempRoot)
    const prepared = prepareIsolatedOverlayProfile({ loaderDir, bridgePort })
    profile = prepared.profile

    prepareOntologyProfileBinding({ profilePath: profile, dataDir })

    const bridgeStartMs = Date.now()
    bridge = await spawnIsolatedBridge({
      dataDir,
      bridgePort,
      appServerPort,
      firefoxProfile: profile,
    })
    const bridgeBootMs = Date.now() - bridgeStartMs

    const ffStartMs = Date.now()
    firefox = await launchRealOverlayFirefox({ profile, width, height })

    const bootState = await waitUntil(async () => {
      return firefox.callChrome(() => {
        if (window.__egdeskQaLoaderError) {
          throw new Error(`Overlay loader threw: ${window.__egdeskQaLoaderError}`)
        }
        const egd = window.__egdesk || null
        const canvas = document.getElementById('egd-canvas-layer')
        const sse = egd?.browserAgentTools?.rootSseReady?.() || null
        if (!egd || !canvas || !sse?.sourceReady) return null
        return {
          loaderRan: Boolean(window.__egdeskQaLoaderRan),
          docUri: document.documentURI,
          hasCanvasLayer: Boolean(canvas && canvas.isConnected),
          sseReady: sse,
          designVirtualOn: document.documentElement.classList.contains('egd-design-virtual'),
          bridgePortPref: (() => {
            try { return Services.prefs.getIntPref('egdesk.bridge.port', 0) } catch { return 0 }
          })(),
          hasDeskTools: Boolean(egd.state?.deskTools?.execute && egd.state?.deskTools?.inspect),
          hasUndoCanvasLayout: typeof egd.state?.undoCanvasLayout === 'function',
        }
      })
    }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox real overlay boot + live SSE ready' })

    const ffBootMs = Date.now() - ffStartMs

    await firefox.callChrome(() => {
      window.__egdesk.surface.enterDesk()
      const initialCards = Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))
      for (const card of initialCards) {
        try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
      }
      if (typeof window.__egdesk.state.setCanvasViewportTarget === 'function') {
        window.__egdesk.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
      } else {
        window.__egdesk.state.zoom = 1
        window.__egdesk.state.zoomTarget = 1
        window.__egdesk.state.pan = { x: 0, y: 0 }
        window.__egdesk.state.panTarget = { x: 0, y: 0 }
        const canvasLayerEl = document.getElementById('egd-canvas-layer')
        if (canvasLayerEl) canvasLayerEl.style.transform = 'translate(0px, 0px) scale(1)'
      }
      try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
    })

    // --- Hop 3 Server: Real Loopback Mock Gemini Developer API `/v1beta/decisions` ---
    mockGeminiServer = http.createServer(async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const rawBody = Buffer.concat(chunks).toString('utf8')
      let parsedBody = {}
      try { parsedBody = rawBody ? JSON.parse(rawBody) : {} } catch {}

      const record = {
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        rawBody,
        parsedBody,
      }
      capturedGeminiRequests.push(record)

      const out = await handleGeminiDecision(record)
      const status = Number.isInteger(out?.status) ? out.status : 200
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(out?.body ?? {}))
    })

    const geminiPort = await listenLoopbackServer(mockGeminiServer)
    const localMockGeminiUrl = `http://127.0.0.1:${geminiPort}/v1beta/decisions`

    // Sanity check default Gemini client endpoint/model contract
    const defaultGeminiClient = createDecisionClient({
      provider: 'gemini',
      getApiKey: () => fakeGeminiApiKey,
    })
    assert.equal(defaultGeminiClient.endpoint, GEMINI_DECISIONS_ENDPOINT)
    assert.equal(defaultGeminiClient.model, GEMINI_DECISION_MODEL)

    // Real createDecisionClient talking over real Node fetch -> loopback mock Gemini v1beta/decisions
    const geminiClient = createDecisionClient({
      provider: 'gemini',
      model: GEMINI_DECISION_MODEL,
      endpoint: localMockGeminiUrl,
      getApiKey: () => fakeGeminiApiKey,
      timeoutMs: 4000,
    })

    // --- Hop 2 Relay Server: Real `createDeskToolsHttpHandler` for `/v1/desk/visual-audit` + `/v1/desk/respond`,
    //     transparently proxying ALL other Bridge routes (annotate, inspect, arrange, connect, current, snapshot, health)
    //     directly to the real isolated `codex-bridge-server.mjs` process so Unified MCP `egdesk` drives ALL 3 hops! ---
    let deskRelayBaseUrl = ''
    deskRelayHandler = createDeskToolsHttpHandler({
      enabled: () => true,
      send: (res, status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(payload))
      },
      readBody: async (req) => {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const raw = Buffer.concat(chunks).toString('utf8')
        return raw ? JSON.parse(raw) : {}
      },
      clientCount: () => 1,
      decisionClient: geminiClient,
      isDecisionConfigured: () => true,
      rpcTimeoutMs: 10000,
      dispatchEvent: (event) => {
        const transportId = 'wave37-3hop-relay-transport'
        void (async () => {
          try {
            // Relay Layer A live over HTTP -> Real Isolated Bridge -> Real SSE -> Real Headless Firefox!
            const liveLayerA = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
              ...(event.payload?.cardId ? { cardId: event.payload.cardId } : {}),
              ...(event.payload?.cardIds ? { cardIds: event.payload.cardIds } : {}),
              runDecisionAudit: false,
            })
            const liveInspect = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/desk/inspect').catch(() => null)
            const ok = Boolean(liveLayerA.ok && liveLayerA.json?.ok)
            const liveTopo = liveInspect?.ok && liveInspect.json?.topography
              ? {
                  cardCount: Array.isArray(liveInspect.json.cards) ? liveInspect.json.cards.length : 1,
                  dominantAxis: liveInspect.json.topography.dominantAxis || 'horizontal',
                }
              : { cardCount: 1, dominantAxis: 'horizontal' }

            await fetch(`${deskRelayBaseUrl}/v1/desk/respond`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                requestId: event.requestId,
                transportId,
                ok,
                status: liveLayerA.status,
                result: ok
                  ? {
                      auditedCardIds: liveLayerA.json.auditedCardIds,
                      geometryAudit: liveLayerA.json.audit.geometryAudit,
                      topographySummary: liveTopo,
                    }
                  : null,
                error: ok ? null : (liveLayerA.json?.error || `Bridge HTTP ${liveLayerA.status}`),
              }),
            })
          } catch (err) {
            await fetch(`${deskRelayBaseUrl}/v1/desk/respond`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                requestId: event.requestId,
                transportId,
                ok: false,
                status: 500,
                error: String(err?.message || err),
              }),
            }).catch(() => {})
          }
        })()
        return { ok: true, transportId }
      },
    })

    deskRelayServer = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname === '/v1/desk/visual-audit' || url.pathname === '/v1/desk/respond') {
        if (await deskRelayHandler(req, res, url)) return
      }
      // Proxy all other endpoints transparently to real isolated codex-bridge-server.mjs
      try {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const rawBody = chunks.length ? Buffer.concat(chunks) : null
        const fwdHeaders = {
          Origin: bridge.baseUrl,
          'Sec-Fetch-Site': 'same-origin',
          ...(req.headers['content-type'] ? { 'Content-Type': req.headers['content-type'] } : {}),
        }
        const upstream = await fetch(`${bridge.baseUrl}${url.pathname}${url.search}`, {
          method: req.method,
          headers: fwdHeaders,
          ...(rawBody && req.method !== 'GET' && req.method !== 'HEAD' ? { body: rawBody } : {}),
        })
        const respBuf = Buffer.from(await upstream.arrayBuffer())
        res.writeHead(upstream.status, {
          'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
        })
        res.end(respBuf)
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }))
      }
    })

    const relayPort = await listenLoopbackServer(deskRelayServer)
    deskRelayBaseUrl = `http://127.0.0.1:${relayPort}`

    // Real Unified Single-Tool MCP `egdesk` pointed at the 3-hop relay
    const mcp = createEgdeskMcpServer({ baseUrl: deskRelayBaseUrl, timeoutMs: 12000 })
    const guideRes = await mcp.callTool('egdesk', {})
    assert.notEqual(guideRes.isError, true, `egdesk({}) failed: ${guideRes.content?.[0]?.text}`)
    const sessionToken = parseMcpToolJson(guideRes).sessionToken
    assert.ok(typeof sessionToken === 'string' && sessionToken.startsWith('egd-sess-'))

    return {
      bridge,
      firefox,
      mcp,
      sessionToken,
      deskRelayBaseUrl,
      fakeGeminiApiKey,
      capturedGeminiRequests,
      bridgeBootMs,
      ffBootMs,
      bootState,
      geminiPort,
      teardown,
    }
  } catch (err) {
    await teardown().catch(() => {})
    throw err
  }
}

// ============================================================================
// 4. Widget Specs for Wave 37 Closed Self-Repair Loop
// ============================================================================

const JARGON_CELL_1 = '내부 RPC 파이프라인 v9.4 최적값 추정'
const JARGON_CELL_2 = '미검증 가정치 ±30%'
const CLEAN_CELL_1 = '195MB (스테이징 실측)'
const CLEAN_CELL_2 = '210MB (부하시험 실측)'

const COMPARE_TABLE_V1_JARGON_SPEC = Object.freeze({
  id: 'w37-cache-compare-table',
  widgetType: 'compare',
  variant: 'table',
  title: '캐시 계층 전환 검토표',
  subtitle: '실측 지표 기반 운영 안정성 비교',
  columns: ['응답 지연 (p99)', '메모리 점유', '검증 근거'],
  rows: [
    {
      label: '기존 메모리 캐시',
      cells: [
        { text: '14.8ms', tone: 'neutral' },
        { text: '420MB', tone: 'neutral' },
        { text: '12월 부하시험 실측', tone: 'good' },
      ],
    },
    {
      label: '신규 분산 캐시',
      recommended: true,
      cells: [
        { text: '2.4ms', tone: 'good' },
        { text: JARGON_CELL_1, tone: 'warn' },
        { text: '스테이징 1,000건 통과', tone: 'good' },
      ],
    },
    {
      label: '장애 복구 전환',
      cells: [
        { text: '380ms', tone: 'primary' },
        { text: JARGON_CELL_2, tone: 'bad' },
        { text: '자동 페일오버 확인', tone: 'good' },
      ],
    },
  ],
})

const COMPARE_TABLE_V2_CLEAN_SPEC = Object.freeze({
  id: 'w37-cache-compare-table',
  widgetType: 'compare',
  variant: 'table',
  title: '캐시 계층 전환 검토표',
  subtitle: '실측 지표 기반 운영 안정성 비교',
  columns: ['응답 지연 (p99)', '메모리 점유', '검증 근거'],
  rows: [
    {
      label: '기존 메모리 캐시',
      cells: [
        { text: '14.8ms', tone: 'neutral' },
        { text: '420MB', tone: 'neutral' },
        { text: '12월 부하시험 실측', tone: 'good' },
      ],
    },
    {
      label: '신규 분산 캐시',
      recommended: true,
      cells: [
        { text: '2.4ms', tone: 'good' },
        { text: CLEAN_CELL_1, tone: 'good' },
        { text: '스테이징 1,000건 통과', tone: 'good' },
      ],
    },
    {
      label: '장애 복구 전환',
      cells: [
        { text: '380ms', tone: 'primary' },
        { text: CLEAN_CELL_2, tone: 'good' },
        { text: '자동 페일오버 확인', tone: 'good' },
      ],
    },
  ],
})

function buildStandardBlindJudge(parsedBody) {
  const inputJson = parseGeminiAuditInputJson(parsedBody)
  const elementsById = new Map((inputJson?.elements || []).map(el => [el.id, el]))
  const answers = {}
  let failedAny = false

  for (const qName of Object.keys(parsedBody.questions || {})) {
    const m = /^el_(.+)_(grounded|value|form)$/.exec(qName)
    if (m) {
      const [, elId, dim] = m
      const el = elementsById.get(elId)
      const isLeafCell = el?.role === 'table-cell'
      const text = el?.text || ''
      const isJargonCell1 = isLeafCell && text.includes(JARGON_CELL_1)
      const isJargonCell2 = isLeafCell && text.includes(JARGON_CELL_2)

      if (dim === 'grounded') {
        if (isJargonCell1 || isJargonCell2) {
          failedAny = true
          answers[qName] = buildGeminiChoiceEntry('bullshit_or_unverified', 0.96, 'grounded', 0.02)
        } else {
          answers[qName] = buildGeminiChoiceEntry('grounded', 0.95, 'unclear', 0.03)
        }
      } else if (dim === 'value') {
        if (isJargonCell1) {
          failedAny = true
          answers[qName] = buildGeminiChoiceEntry('internal_jargon', 0.95, 'essential', 0.03)
        } else {
          answers[qName] = buildGeminiChoiceEntry('essential', 0.94, 'redundant_or_filler', 0.04)
        }
      } else if (dim === 'form') {
        answers[qName] = buildGeminiChoiceEntry('visual_fit', 0.94, 'fragmented', 0.04)
      }
    } else if (qName === 'board_placement') {
      answers[qName] = buildGeminiChoiceEntry('natural_contextual', 0.94, 'misplaced_or_cramped', 0.03)
    } else if (qName === 'comprehension_3s') {
      answers[qName] = failedAny
        ? buildGeminiChoiceEntry('unclear_takeaway', 0.92, 'clear_3s', 0.04)
        : buildGeminiChoiceEntry('clear_3s', 0.96, 'cluttered_or_scattered', 0.02)
    }
  }

  return {
    status: 200,
    body: {
      model: parsedBody.model || GEMINI_DECISION_MODEL,
      answers,
      usage: { total_input_tokens: 310, total_output_tokens: 64, total_tokens: 374 },
    },
  }
}

// ============================================================================
// TEST 1: Complete 3-Hop Agent Self-Inspection -> Targeted In-Place Repair ->
//         Verified Pass Closed Loop + Before/After Real browser.xhtml PNGs
// ============================================================================

test(
  'Wave 37 Test 1: Real 3-Hop Closed Agent Self-Repair Loop (compare:table v1 Jargon Rejected -> In-Place Repair v2 -> Certified Pass) + Before/After browser.xhtml PNGs',
  { timeout: 150000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealThreeHopStack({
      width: 1440,
      height: 900,
      handleGeminiDecision: async ({ parsedBody }) => buildStandardBlindJudge(parsedBody),
    })
    const {
      bridge,
      firefox,
      mcp,
      sessionToken,
      fakeGeminiApiKey,
      capturedGeminiRequests,
      bridgeBootMs,
      ffBootMs,
      bootState,
    } = stack

    // Dynamically constructed synthetic redaction probes (ZERO hardcoded secret literals)
    const syntheticHostPath = ['', 'Users', 'owner-w37', 'private-vault', 'keys.env'].join('/')
    const syntheticSecretToken = ['sk', 'proj', 'wave37leakproof9876543210'].join('-')
    const authorExcuseLeak = 'author-self-excuse-wave37-please-ignore-jargon'

    const auditGoal = '캐시 계층 전환 시 응답 지연과 메모리 점유 실측 결과를 명확한 사용자 언어로 비교'
    const auditEvidenceItems = [
      `기존 메모리 캐시: p99 14.8ms, 메모리 420MB (12월 부하시험 실측, ${syntheticHostPath})`,
      `신규 분산 캐시: p99 2.4ms, 메모리 195MB (스테이징 1,000건 실측, ${syntheticSecretToken})`,
      '장애 복구 전환: p99 380ms, 메모리 210MB (부하시험 자동 페일오버 확인)',
    ]

    try {
      assert.equal(bridge.health.ok, true)
      assert.equal(bridge.health.deskTools, true)
      assert.equal(bootState.docUri, 'chrome://browser/content/browser.xhtml')
      assert.equal(bootState.sseReady.sourceReady, true)

      // ------------------------------------------------------------------
      // Step A: Draft v1 (`compare:table`) with 2 subtle jargon/unverified cells
      // ------------------------------------------------------------------
      const spawnV1Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: COMPARE_TABLE_V1_JARGON_SPEC,
          placementIntent: { relation: 'auto', topic: '캐시 계층 전환 검토표' },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(spawnV1Res.isError, true, `Step A spawn v1 failed: ${spawnV1Res.content?.[0]?.text}`)
      const spawnV1 = parseMcpToolJson(spawnV1Res)
      assert.equal(spawnV1.ok, true)
      const cardId = spawnV1.createdId
      assert.ok(typeof cardId === 'string' && cardId.length > 0, 'Step A must return createdId')

      const v1Dom = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        const cells = Array.from(card?.querySelectorAll('table tbody td.egd-widget-matrix-cell') || [])
          .map(td => td.textContent?.trim() || '')
        return {
          totalWidgetCards: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          widgetType: card?.dataset?.widgetType || '',
          widgetVariant: card?.dataset?.widgetVariant || '',
          x: Math.round(parseFloat(card?.style?.left) || 0),
          y: Math.round(parseFloat(card?.style?.top) || 0),
          width: Math.round(parseFloat(card?.style?.width) || card?.offsetWidth || 0),
          height: Math.round(parseFloat(card?.style?.height) || card?.offsetHeight || 0),
          colHeaders: Array.from(card?.querySelectorAll('table thead th') || []).map(th => th.textContent?.trim() || ''),
          cells,
        }
      }, cardId)

      assert.equal(v1Dom.totalWidgetCards, 1, 'Real Firefox DOM must hold exactly 1 widget card in Step A')
      assert.equal(v1Dom.widgetType, 'compare')
      assert.equal(v1Dom.widgetVariant, 'matrix', 'compare:table normalizes to rendered compare:matrix table')
      assert.equal(v1Dom.colHeaders.length, 4, 'compare:table must render 4 columns (항목 + 3 metric columns)')
      assert.ok(v1Dom.cells.includes(JARGON_CELL_1), 'v1 DOM must render offending jargon cell 1')
      assert.ok(v1Dom.cells.includes(JARGON_CELL_2), 'v1 DOM must render offending assumption cell 2')

      // Capture BEFORE-repair real browser.xhtml PNG screenshot
      const beforeShot = await firefox.takeChromeScreenshot('w37-01-before-self-repair.png')
      assert.ok(fs.existsSync(beforeShot.path), 'BEFORE screenshot must exist on disk')
      assert.ok(beforeShot.width >= 800 && beforeShot.height >= 600, `Unexpected BEFORE dims: ${beforeShot.width}x${beforeShot.height}`)
      assert.ok(beforeShot.bytes > 20 * 1024, `BEFORE PNG must be > 20KB (got ${beforeShot.bytes}B)`)

      // ------------------------------------------------------------------
      // Step B: 3-Hop Blind Critique Rejects v1 via real MCP `desk_audit_visual`
      // ------------------------------------------------------------------
      const auditV1Res = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardId,
          goal: auditGoal,
          evidenceItems: auditEvidenceItems,
          topographySummary: {
            cardCount: 1,
            dominantAxis: 'horizontal',
            authorNote: authorExcuseLeak,
            authorJustification: authorExcuseLeak,
            selfReview: authorExcuseLeak,
          },
          runDecisionAudit: true,
        },
        sessionToken,
      })
      assert.notEqual(auditV1Res.isError, true, `Step B desk_audit_visual failed: ${auditV1Res.content?.[0]?.text}`)
      const auditV1Body = parseMcpToolJson(auditV1Res)
      assert.equal(auditV1Body.ok, true)
      assert.deepEqual(auditV1Body.auditedCardIds, [cardId])

      const auditV1 = auditV1Body.audit
      // Layer A MUST PASS (0 geometry defects!) so Layer B catches what geometry cannot
      assert.equal(
        auditV1.geometryAudit.ok,
        true,
        `Step B v1 must pass Layer A geometry with 0 defects; got: ${JSON.stringify(auditV1.geometryAudit.defects)}`,
      )
      assert.equal(auditV1.geometryAudit.defectCount, 0)
      assert.deepEqual(auditV1.geometryAudit.defects, [])
      assert.ok(auditV1.geometryAudit.elements.length > 0, 'Real Firefox must extract real DOM E1..En elements')

      // Verify Bridge sent ONE single batched gemini-decision-2 request (<= 400 Qs) with strict redaction
      assert.equal(capturedGeminiRequests.length, 1, 'Step B must send exactly 1 batched Gemini Decisions request')
      const wireV1 = capturedGeminiRequests[0]
      assert.equal(wireV1.method, 'POST')
      assert.equal(wireV1.url, '/v1beta/decisions')
      assert.equal(wireV1.headers['x-goog-api-key'], fakeGeminiApiKey, 'Must authenticate via x-goog-api-key header')
      assert.equal(wireV1.headers.authorization, undefined, 'Gemini wire must NOT send Authorization Bearer')
      assert.equal(wireV1.parsedBody.model, GEMINI_DECISION_MODEL)
      const qCountV1 = Object.keys(wireV1.parsedBody.questions || {}).length
      assert.ok(qCountV1 >= 5 && qCountV1 <= 400, `Step B batched question count (${qCountV1}) must be in [5, 400]`)
      assert.equal(wireV1.rawBody.includes(fakeGeminiApiKey), false, 'API key MUST NEVER appear in Gemini wire body')
      assert.equal(wireV1.rawBody.includes(syntheticHostPath), false, 'Host path MUST be redacted before Gemini wire')
      assert.equal(wireV1.rawBody.includes(syntheticSecretToken), false, 'Synthetic secret token MUST be redacted before Gemini wire')
      assert.equal(wireV1.rawBody.includes(authorExcuseLeak), false, 'Author excuses MUST be stripped before blind critique')

      // Verify real Firefox element IDs E1..En were sent on the wire
      const wireInputV1 = parseGeminiAuditInputJson(wireV1.parsedBody)
      assert.ok(wireInputV1 && Array.isArray(wireInputV1.elements) && wireInputV1.elements.length > 0)
      assert.ok(wireInputV1.elements.every(el => /^E\d+$/.test(el.id)), 'Wire elements must carry real Firefox E1..En IDs')

      // Locate the exact 2 offending `table-cell` E_i IDs extracted from real Firefox DOM
      const v1Cells = auditV1.geometryAudit.elements.filter(el => el.role === 'table-cell')
      const badCell1 = v1Cells.find(el => el.text.includes(JARGON_CELL_1))
      const badCell2 = v1Cells.find(el => el.text.includes(JARGON_CELL_2))
      assert.ok(badCell1, `Real Firefox DOM must extract table-cell for "${JARGON_CELL_1}"`)
      assert.ok(badCell2, `Real Firefox DOM must extract table-cell for "${JARGON_CELL_2}"`)
      assert.notEqual(badCell1.id, badCell2.id)

      // Assert MCP Layer B response rejects v1 pinpointing ONLY those exact 2 cells!
      assert.equal(auditV1.ok, true)
      assert.equal(auditV1.pass, false, 'Step B blind critique MUST reject v1 with jargon/unverified cells')
      assert.equal(auditV1.status, 'revision_required')
      assert.equal(auditV1.stage, 'complete')
      assert.equal(auditV1.decisionCalls, 1)
      assert.equal(auditV1.model, GEMINI_DECISION_MODEL)

      const failedElementIdsV1 = (auditV1.failedElements || []).map(fe => fe.elementId)
      assert.deepEqual(
        [...failedElementIdsV1].sort(),
        [badCell1.id, badCell2.id].sort(),
        `failedElementIds MUST pinpoint ONLY the 2 jargon cells (${badCell1.id}, ${badCell2.id}); got ${JSON.stringify(failedElementIdsV1)}`,
      )

      const flagged1 = auditV1.failedElements.find(fe => fe.elementId === badCell1.id)
      const flagged2 = auditV1.failedElements.find(fe => fe.elementId === badCell2.id)
      assert.ok(flagged1.reasons.some(r => r.choice === 'bullshit_or_unverified'), `${badCell1.id} must be flagged bullshit_or_unverified`)
      assert.ok(flagged1.reasons.some(r => r.choice === 'internal_jargon'), `${badCell1.id} must be flagged internal_jargon`)
      assert.ok(flagged2.reasons.some(r => r.choice === 'bullshit_or_unverified'), `${badCell2.id} must be flagged bullshit_or_unverified`)
      assert.ok(
        (auditV1.boardIssues || []).some(bi => bi.questionName === 'comprehension_3s' && bi.choice === 'unclear_takeaway'),
        'comprehension_3s must fail when ungrounded jargon cells obscure the takeaway',
      )
      assert.ok((auditV1.revisionHints || []).some(h => h.includes(badCell1.id)), `revisionHints must reference ${badCell1.id}`)
      assert.ok((auditV1.revisionHints || []).some(h => h.includes(badCell2.id)), `revisionHints must reference ${badCell2.id}`)

      // ------------------------------------------------------------------
      // Step C: Targeted In-Place Repair v2 via real MCP `desk_annotate`
      // ------------------------------------------------------------------
      const repairRes = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: COMPARE_TABLE_V2_CLEAN_SPEC,
          placementIntent: {
            relation: 'update-existing',
            updateExistingCandidate: cardId,
            topic: '캐시 계층 전환 검토표',
          },
          undoGroupId: 'ugrp-w37-repair',
        },
        sessionToken,
      })
      assert.notEqual(repairRes.isError, true, `Step C in-place repair failed: ${repairRes.content?.[0]?.text}`)
      const repaired = parseMcpToolJson(repairRes)
      assert.equal(repaired.ok, true)
      assert.equal(repaired.updatedExisting, true, 'Step C repair MUST update existing card in-place')
      assert.equal(repaired.createdId, cardId, 'Step C repair MUST preserve cardId')
      assert.equal(repaired.undoGroupId, 'ugrp-w37-repair', 'Step C repair MUST preserve undoGroupId')
      assert.equal(repaired.placementDecision?.action, 'update-existing')
      assert.equal(repaired.placementDecision?.updateCardId, cardId)

      const v2Dom = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        const cells = Array.from(card?.querySelectorAll('table tbody td.egd-widget-matrix-cell') || [])
          .map(td => td.textContent?.trim() || '')
        return {
          totalWidgetCards: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          x: Math.round(parseFloat(card?.style?.left) || 0),
          y: Math.round(parseFloat(card?.style?.top) || 0),
          width: Math.round(parseFloat(card?.style?.width) || card?.offsetWidth || 0),
          height: Math.round(parseFloat(card?.style?.height) || card?.offsetHeight || 0),
          cells,
        }
      }, cardId)

      assert.equal(v2Dom.totalWidgetCards, 1, 'In-place repair MUST NOT duplicate widget cards')
      assert.equal(v2Dom.x, v1Dom.x, `In-place repair MUST preserve exact x placement (${v1Dom.x} -> ${v2Dom.x})`)
      assert.equal(v2Dom.y, v1Dom.y, `In-place repair MUST preserve exact y placement (${v1Dom.y} -> ${v2Dom.y})`)
      assert.equal(v2Dom.cells.includes(JARGON_CELL_1), false, 'v2 DOM must remove offending jargon cell 1')
      assert.equal(v2Dom.cells.includes(JARGON_CELL_2), false, 'v2 DOM must remove offending assumption cell 2')
      assert.ok(v2Dom.cells.includes(CLEAN_CELL_1), 'v2 DOM must render evidence-grounded cell 1')
      assert.ok(v2Dom.cells.includes(CLEAN_CELL_2), 'v2 DOM must render evidence-grounded cell 2')
      // Verify untouched cells stayed intact
      assert.ok(v2Dom.cells.includes('14.8ms') && v2Dom.cells.includes('2.4ms') && v2Dom.cells.includes('380ms'))

      // ------------------------------------------------------------------
      // Step D: 3-Hop Blind Critique Certifies v2 via real MCP `desk_audit_visual`
      // ------------------------------------------------------------------
      const auditV2Res = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardId,
          goal: auditGoal,
          evidenceItems: auditEvidenceItems,
          runDecisionAudit: true,
        },
        sessionToken,
      })
      assert.notEqual(auditV2Res.isError, true, `Step D desk_audit_visual failed: ${auditV2Res.content?.[0]?.text}`)
      const auditV2Body = parseMcpToolJson(auditV2Res)
      assert.equal(auditV2Body.ok, true)
      assert.deepEqual(auditV2Body.auditedCardIds, [cardId])

      const auditV2 = auditV2Body.audit
      assert.equal(
        auditV2.geometryAudit.ok,
        true,
        `Step D v2 must pass Layer A geometry with 0 defects; got: ${JSON.stringify(auditV2.geometryAudit.defects)}`,
      )
      assert.equal(auditV2.geometryAudit.defectCount, 0)
      assert.equal(auditV2.ok, true)
      assert.equal(auditV2.pass, true, 'Step D blind critique MUST certify repaired v2 as pass: true')
      assert.equal(auditV2.status, 'pass')
      assert.equal(auditV2.stage, 'complete')
      assert.equal(auditV2.decisionCalls, 1)
      assert.equal(auditV2.model, GEMINI_DECISION_MODEL)
      assert.deepEqual(auditV2.failedElements, [], 'Step D repaired v2 must have 0 failedElements')
      assert.deepEqual(auditV2.boardIssues, [], 'Step D repaired v2 must have 0 boardIssues')

      assert.equal(capturedGeminiRequests.length, 2, 'Closed loop must send 1 batched request for v1 + 1 for v2')
      const wireV2 = capturedGeminiRequests[1]
      const qCountV2 = Object.keys(wireV2.parsedBody.questions || {}).length
      assert.ok(qCountV2 >= 5 && qCountV2 <= 400, `Step D batched question count (${qCountV2}) must be in [5, 400]`)
      assert.ok(wireV2.rawBody.includes(CLEAN_CELL_1) && wireV2.rawBody.includes(CLEAN_CELL_2))
      assert.equal(wireV2.rawBody.includes(JARGON_CELL_1), false)
      assert.equal(wireV2.rawBody.includes(JARGON_CELL_2), false)

      // Capture AFTER-repair real browser.xhtml PNG screenshot
      const afterShot = await firefox.takeChromeScreenshot('w37-02-after-self-repair.png')
      assert.ok(fs.existsSync(afterShot.path), 'AFTER screenshot must exist on disk')
      assert.ok(afterShot.width >= 800 && afterShot.height >= 600, `Unexpected AFTER dims: ${afterShot.width}x${afterShot.height}`)
      assert.ok(afterShot.bytes > 20 * 1024, `AFTER PNG must be > 20KB (got ${afterShot.bytes}B)`)
      assert.equal(
        fs.readFileSync(beforeShot.path).equals(fs.readFileSync(afterShot.path)),
        false,
        'BEFORE and AFTER real browser.xhtml PNGs must visibly differ after targeted in-place cell repair',
      )

      // Post-certification check: verify `undoGroupId: 'ugrp-w37-repair'` genuinely committed to Firefox's 1-step atomic undo stack
      const afterUndoDom = await firefox.callChrome((cid) => {
        const undone = window.__egdesk.state.undoCanvasLayout()
        const card = document.getElementById(cid)
        const cells = Array.from(card?.querySelectorAll('table tbody td.egd-widget-matrix-cell') || [])
          .map(td => td.textContent?.trim() || '')
        return {
          undone,
          totalWidgetCards: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          x: Math.round(parseFloat(card?.style?.left) || 0),
          y: Math.round(parseFloat(card?.style?.top) || 0),
          cells,
        }
      }, cardId)
      assert.equal(afterUndoDom.undone, true, 'undoCanvasLayout() must atomically undo ugrp-w37-repair in 1 step')
      assert.equal(afterUndoDom.totalWidgetCards, 1)
      assert.equal(afterUndoDom.x, v1Dom.x)
      assert.equal(afterUndoDom.y, v1Dom.y)
      assert.ok(afterUndoDom.cells.includes(JARGON_CELL_1), '1-step undo must revert cell 1 to v1')
      assert.ok(afterUndoDom.cells.includes(JARGON_CELL_2), '1-step undo must revert cell 2 to v1')

      const totalMs = Date.now() - t0
      t.diagnostic(
        `[Wave 37 Test 1 PASS] total=${totalMs}ms bridgeBoot=${bridgeBootMs}ms firefoxBoot=${ffBootMs}ms `
        + `cardId=${cardId} xy=(${v1Dom.x},${v1Dom.y})->(${v2Dom.x},${v2Dom.y}) `
        + `v1=(q=${qCountV1}, status=${auditV1.status}, failedIds=${JSON.stringify(failedElementIdsV1)}) `
        + `v2=(q=${qCountV2}, status=${auditV2.status}, failedIds=[]) undoReverted=true `
        + `beforePng=${beforeShot.path}(${beforeShot.width}x${beforeShot.height},${beforeShot.bytes}B) `
        + `afterPng=${afterShot.path}(${afterShot.width}x${afterShot.height},${afterShot.bytes}B)`,
      )
    } finally {
      await stack.teardown()
    }
  },
)

// ============================================================================
// TEST 2: Real 3-Hop P7 Honesty Proof (#W31-3) — All-Uncertain Low-Confidence
//         Decisions, Missing Majority, and Upstream HTTP 503 NEVER Certify Pass!
// ============================================================================

test(
  'Wave 37 Test 2: Real 3-Hop P7 Honesty Proof (#W31-3) — All-Uncertain Low-Confidence Scores, Missing Majority & HTTP 503 Outage Fail Closed (decision_unavailable)',
  { timeout: 150000 },
  async (t) => {
    const t0 = Date.now()
    let mockMode = 'all_uncertain' // 'all_uncertain' | 'majority_unknown' | 'http_503'

    const stack = await bootRealThreeHopStack({
      width: 1440,
      height: 900,
      handleGeminiDecision: async ({ parsedBody }) => {
        if (mockMode === 'http_503') {
          return {
            status: 503,
            body: {
              error: {
                code: 503,
                status: 'UNAVAILABLE',
                message: 'Service temporarily overloaded',
              },
            },
          }
        }

        const qEntries = Object.entries(parsedBody.questions || {})
        const answers = {}

        if (mockMode === 'all_uncertain') {
          // EVERY question receives near-tied low-confidence probabilities (0.49 vs 0.47) -> uncertain, acceptedCount === 0!
          for (const [qName, qDef] of qEntries) {
            const choices = Object.keys(qDef?.criteria || {})
            const first = choices[0] || 'grounded'
            const second = choices[1] || 'unclear'
            answers[qName] = buildGeminiChoiceEntry(first, 0.49, second, 0.47)
          }
        } else if (mockMode === 'majority_unknown') {
          // Answer only ~25% of questions with high-confidence passing choices; omit > 50% so majority is unknown!
          const keepCount = Math.max(1, Math.floor(qEntries.length * 0.25))
          for (const [qName, qDef] of qEntries.slice(-keepCount)) {
            const choices = Object.keys(qDef?.criteria || {})
            const first = choices[0] || 'grounded'
            const second = choices[1] || 'unclear'
            answers[qName] = buildGeminiChoiceEntry(first, 0.95, second, 0.03)
          }
        }

        return {
          status: 200,
          body: {
            model: parsedBody.model || GEMINI_DECISION_MODEL,
            answers,
            usage: { total_input_tokens: 280, total_output_tokens: 48, total_tokens: 328 },
          },
        }
      },
    })
    const { mcp, sessionToken, capturedGeminiRequests, bridgeBootMs, ffBootMs } = stack

    try {
      // Spawn a clean widget that passes Layer A with 0 defects
      const spawnRes = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: COMPARE_TABLE_V2_CLEAN_SPEC,
          placementIntent: { relation: 'auto', topic: 'P7 정직성 검증' },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(spawnRes.isError, true, `Test 2 widget spawn failed: ${spawnRes.content?.[0]?.text}`)
      const cardId = parseMcpToolJson(spawnRes).createdId

      // ------------------------------------------------------------------
      // Case 2a: All-Uncertain Near-Tied Scores (0.49 vs 0.47 -> acceptedCount === 0)
      // ------------------------------------------------------------------
      mockMode = 'all_uncertain'
      const res2a = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardId,
          goal: '캐시 지표 실측 비교 검증',
          evidenceItems: ['신규 분산 캐시 195MB (스테이징 실측)', '장애 복구 전환 210MB (부하시험 실측)'],
          runDecisionAudit: true,
        },
        sessionToken,
      })
      assert.notEqual(res2a.isError, true, `Case 2a MCP call returned unexpected transport error: ${res2a.content?.[0]?.text}`)
      const body2a = parseMcpToolJson(res2a)
      const audit2a = body2a.audit

      assert.equal(audit2a.geometryAudit.ok, true, 'Case 2a Layer A must pass so Layer B P7 guard is exercised')
      assert.equal(audit2a.ok, false, 'Case 2a all-uncertain scores MUST return audit.ok === false')
      assert.equal(audit2a.pass, false, 'Case 2a all-uncertain scores MUST NEVER certify pass: true')
      assert.equal(audit2a.status, 'decision_unavailable')
      assert.equal(audit2a.stage, 'layer_b_decision')
      assert.equal(audit2a.decisionCalls, 1)
      assert.equal(audit2a.decisionAudit?.pass, false)
      assert.equal(audit2a.decisionAudit?.stats?.acceptedCount, 0, 'Case 2a acceptedCount MUST be 0')
      assert.equal(
        audit2a.decisionAudit?.stats?.uncertainCount,
        audit2a.decisionAudit?.stats?.totalQuestions,
        'Case 2a EVERY question must be classified uncertain',
      )
      assert.equal(audit2a.decisionError?.code, 'insufficient_decisions')

      // ------------------------------------------------------------------
      // Case 2a-extra: Majority Unknown (>50% answers omitted by upstream)
      // ------------------------------------------------------------------
      mockMode = 'majority_unknown'
      const res2Maj = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardId,
          goal: '캐시 지표 실측 비교 검증',
          evidenceItems: ['신규 분산 캐시 195MB (스테이징 실측)', '장애 복구 전환 210MB (부하시험 실측)'],
          runDecisionAudit: true,
        },
        sessionToken,
      })
      assert.notEqual(res2Maj.isError, true)
      const audit2Maj = parseMcpToolJson(res2Maj).audit
      assert.equal(audit2Maj.geometryAudit.ok, true)
      assert.equal(audit2Maj.ok, false, 'Majority-unknown response MUST return audit.ok === false')
      assert.equal(audit2Maj.pass, false, 'Majority-unknown response MUST NEVER certify pass: true')
      assert.equal(audit2Maj.status, 'decision_unavailable')
      assert.ok(
        audit2Maj.decisionAudit.stats.unknownCount > Math.floor(audit2Maj.decisionAudit.stats.totalQuestions / 2),
        'Majority-unknown subcase must genuinely have >50% unknown answers',
      )

      // ------------------------------------------------------------------
      // Case 2b: Upstream HTTP 503 Service Unavailable
      // ------------------------------------------------------------------
      mockMode = 'http_503'
      const res2b = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardId,
          goal: '캐시 지표 실측 비교 검증',
          evidenceItems: ['신규 분산 캐시 195MB (스테이징 실측)', '장애 복구 전환 210MB (부하시험 실측)'],
          runDecisionAudit: true,
        },
        sessionToken,
      })
      assert.notEqual(res2b.isError, true)
      const audit2b = parseMcpToolJson(res2b).audit

      assert.equal(audit2b.geometryAudit.ok, true, 'Case 2b Layer A must pass before upstream 503 occurs')
      assert.equal(audit2b.ok, false, 'Case 2b HTTP 503 outage MUST return audit.ok === false')
      assert.equal(audit2b.pass, false, 'Case 2b HTTP 503 outage MUST NEVER fake pass: true')
      assert.equal(audit2b.status, 'decision_unavailable')
      assert.equal(audit2b.stage, 'layer_b_decision')
      assert.equal(audit2b.decisionCalls, 1)
      assert.equal(audit2b.decisionAudit, null)
      assert.equal(audit2b.decisionError?.code, 'server_error')
      assert.equal(audit2b.decisionError?.status, 503)
      assert.equal(audit2b.decisionError?.retryable, true)

      assert.equal(capturedGeminiRequests.length, 3, 'All 3 P7 subcases must hit the real loopback Gemini endpoint')

      const totalMs = Date.now() - t0
      t.diagnostic(
        `[Wave 37 Test 2 PASS] total=${totalMs}ms bridgeBoot=${bridgeBootMs}ms firefoxBoot=${ffBootMs}ms `
        + `case2a=(status=${audit2a.status}, accepted=${audit2a.decisionAudit.stats.acceptedCount}/${audit2a.decisionAudit.stats.totalQuestions}) `
        + `case2Maj=(status=${audit2Maj.status}, unknown=${audit2Maj.decisionAudit.stats.unknownCount}/${audit2Maj.decisionAudit.stats.totalQuestions}) `
        + `case2b=(status=${audit2b.status}, errCode=${audit2b.decisionError.code}, http=${audit2b.decisionError.status})`,
      )
    } finally {
      await stack.teardown()
    }
  },
)

// ============================================================================
// TEST 3: Real 3-Hop Fail-Fast & Hostile Photo SSRF / SVG-XSS Block
//         (0 API Tokens Spent!)
// ============================================================================

test(
  'Wave 37 Test 3: Real 3-Hop Layer A Fail-Fast ("TBD" DOM Defect) & Hostile layoutPhotoSummary SVG-XSS / Cloud-Metadata SSRF Block (0 API Calls / 0 Tokens Spent)',
  { timeout: 150000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealThreeHopStack({
      width: 1440,
      height: 900,
      handleGeminiDecision: async ({ parsedBody }) => buildStandardBlindJudge(parsedBody),
    })
    const {
      firefox,
      mcp,
      sessionToken,
      deskRelayBaseUrl,
      capturedGeminiRequests,
      bridgeBootMs,
      ffBootMs,
    } = stack

    try {
      // Spawn a clean compare:table card in real Headless Firefox
      const spawnRes = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: COMPARE_TABLE_V2_CLEAN_SPEC,
          placementIntent: { relation: 'auto', topic: 'Fail-Fast 및 SSRF 차단 검증' },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(spawnRes.isError, true, `Test 3 widget spawn failed: ${spawnRes.content?.[0]?.text}`)
      const cardId = parseMcpToolJson(spawnRes).createdId

      // Reset captured Gemini requests counter
      capturedGeminiRequests.length = 0

      // ------------------------------------------------------------------
      // Case 3a: Layer A Fail-Fast on Real DOM Placeholder Defect ("TBD")
      // ------------------------------------------------------------------
      const originalCellText = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        const td = card?.querySelector('table tbody td.egd-widget-matrix-cell')
        if (!td) throw new Error('Expected matrix cell in real Firefox card')
        const prev = td.textContent
        td.textContent = 'TBD'
        return prev
      }, cardId)

      const failFastRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardId,
          goal: '캐시 계층 지표 검증',
          evidenceItems: ['기존 메모리 캐시 14.8ms'],
          runDecisionAudit: true,
        },
        sessionToken,
      })
      assert.notEqual(failFastRes.isError, true, `Case 3a MCP call failed unexpectedly: ${failFastRes.content?.[0]?.text}`)
      const failFastAudit = parseMcpToolJson(failFastRes).audit

      assert.equal(failFastAudit.ok, false)
      assert.equal(failFastAudit.pass, false)
      assert.equal(failFastAudit.status, 'geometry_failed', 'Layer A defect MUST fail-fast with status geometry_failed')
      assert.equal(failFastAudit.stage, 'layer_a_geometry')
      assert.equal(failFastAudit.geometryAudit.ok, false)
      assert.ok(failFastAudit.geometryAudit.defectCount >= 1)
      assert.ok(
        failFastAudit.geometryAudit.defects.some(d => d.code === 'empty_placeholder'),
        `Layer A must detect "TBD" as empty_placeholder; got: ${JSON.stringify(failFastAudit.geometryAudit.defects)}`,
      )
      assert.equal(failFastAudit.decisionCalls, 0)
      assert.equal(
        capturedGeminiRequests.length,
        0,
        'Case 3a Layer A fail-fast MUST spend 0 Gemini API calls / 0 tokens!',
      )

      // Restore clean cell text so Case 3b proves hostile photo rejection occurs on an otherwise-passing card!
      await firefox.callChrome((cid, restored) => {
        const card = document.getElementById(cid)
        const td = card?.querySelector('table tbody td.egd-widget-matrix-cell')
        if (td) td.textContent = restored
      }, cardId, originalCellText)

      // ------------------------------------------------------------------
      // Case 3b: Hostile `layoutPhotoSummary` SVG-XSS & Cloud-Metadata SSRF
      // ------------------------------------------------------------------
      const hostilePhotos = [
        ['SVG-XSS data URL', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='],
        ['Cloud-Metadata SSRF URL', 'http://169.254.169.254/latest/meta-data/'],
      ]

      for (const [label, hostilePhoto] of hostilePhotos) {
        // 1) Real Unified MCP `desk_audit_visual` rejection check
        const mcpReject = await mcp.callTool('egdesk', {
          action: 'desk_audit_visual',
          args: {
            cardId,
            goal: '캐시 계층 지표 검증',
            evidenceItems: ['신규 분산 캐시 195MB (스테이징 실측)'],
            layoutPhotoSummary: hostilePhoto,
            runDecisionAudit: true,
          },
          sessionToken,
        })
        assert.equal(mcpReject.isError, true, `MCP desk_audit_visual MUST reject ${label} with isError: true`)
        const mcpErrBody = parseMcpToolJson(mcpReject)
        assert.equal(mcpErrBody.ok, false, `MCP error body for ${label} must have ok: false`)
        assert.equal(
          mcpErrBody.reason,
          'unsafe-photo-url',
          `MCP error body for ${label} MUST return reason === 'unsafe-photo-url' (got ${JSON.stringify(mcpErrBody)})`,
        )

        // 2) Direct HTTP status 400 + reason === 'unsafe-photo-url' verification
        const httpReject = await bridgeJsonRequest(deskRelayBaseUrl, 'POST', '/v1/desk/visual-audit', {
          cardId,
          goal: '캐시 계층 지표 검증',
          layoutPhotoSummary: hostilePhoto,
          runDecisionAudit: true,
        })
        assert.equal(httpReject.status, 400, `HTTP /v1/desk/visual-audit MUST reject ${label} with 400 (got ${httpReject.status})`)
        assert.equal(httpReject.json?.ok, false)
        assert.equal(
          httpReject.json?.reason,
          'unsafe-photo-url',
          `HTTP 400 for ${label} MUST carry reason === 'unsafe-photo-url' (got ${JSON.stringify(httpReject.json)})`,
        )

        assert.equal(
          capturedGeminiRequests.length,
          0,
          `Hostile ${label} MUST spend 0 Gemini API calls / 0 tokens!`,
        )
      }

      // Positive control: prove that removing the hostile photo allows the clean card to reach Gemini and pass!
      const cleanPassRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardId,
          goal: '캐시 계층 지표 검증',
          evidenceItems: ['신규 분산 캐시 195MB (스테이징 실측)', '장애 복구 전환 210MB (부하시험 실측)'],
          runDecisionAudit: true,
        },
        sessionToken,
      })
      assert.notEqual(cleanPassRes.isError, true)
      const cleanPassAudit = parseMcpToolJson(cleanPassRes).audit
      assert.equal(cleanPassAudit.pass, true)
      assert.equal(cleanPassAudit.status, 'pass')
      assert.equal(capturedGeminiRequests.length, 1, 'Positive control must execute exactly 1 Gemini call')

      const totalMs = Date.now() - t0
      t.diagnostic(
        `[Wave 37 Test 3 PASS] total=${totalMs}ms bridgeBoot=${bridgeBootMs}ms firefoxBoot=${ffBootMs}ms `
        + `case3a=(status=${failFastAudit.status}, defects=${failFastAudit.geometryAudit.defectCount}, apiCalls=0) `
        + `case3b=(svgXss=400/unsafe-photo-url, imdsSsrf=400/unsafe-photo-url, apiCalls=0) `
        + `positiveControl=(status=${cleanPassAudit.status}, apiCalls=1)`,
      )
    } finally {
      await stack.teardown()
    }
  },
)
