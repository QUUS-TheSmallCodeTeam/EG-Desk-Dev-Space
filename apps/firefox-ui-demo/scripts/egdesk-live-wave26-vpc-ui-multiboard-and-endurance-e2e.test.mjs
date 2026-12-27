/**
 * egdesk-live-wave26-vpc-ui-multiboard-and-endurance-e2e.test.mjs
 *
 * Wave 26 (Cycle D6-B) — TRUE REAL 2-PROCESS HEADLESS FIREFOX E2E:
 *   Real Headless Firefox (`browser.xhtml` + `eg-desk-surface.uc.js` + `eg-desk-surface.uc.css`
 *   + all `overlay/resources/*.sys.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/vpc/*` + `/ontology/*` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_VPC=1`)
 *   <-- real HTTP -->
 *   Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *
 * Test 1 — Real Firefox Live VPC Session Switcher UI + Calm Owner Default + Revoked/Purged Filtering
 *          + Ontology Provenance Pill + Real `browser.xhtml` PNG (`1440x900`):
 *   - Verify Calm Owner Default on initial boot (0 VPC sessions -> 0 VPC chrome/chips on `#egd-desk-rail`,
 *     0px² rail overlap).
 *   - Create two live VPC sessions via real HTTP `POST /v1/vpc/sessions`:
 *     `vpc:qa-alpha` ("QA 가상 PC 알파", `qa-auditor`, with `ontology_propose` lease)
 *     and `vpc:qa-beta` ("QA 가상 PC 베타", `qa-runner`).
 *   - Revoke & purge `vpc:qa-beta` via live `/v1/vpc/sessions/vpc%3Aqa-beta/revoke` and `/purge`.
 *   - Trigger live VPC session refresh inside real Firefox (`state.vpcHost.fetchSessions()`) and mount
 *     the real host switch pill onto `#egd-desk-rail .egd-rail-left`.
 *   - Verify the rail switcher lists ONLY `pc:owner` + `vpc:qa-alpha` (omits revoked/purged `vpc:qa-beta`),
 *     switches cleanly to `vpc:qa-alpha`, and maintains 0px² overlap against `#egd-desk-rail` search bar,
 *     window controls, board switcher, and right section.
 *   - Spawn 2 visual widgets via MCP `desk_annotate(placementIntent)` (`0` defects in `desk_audit_visual`),
 *     propose an ontology fact from `vpc:qa-alpha` via live `POST /v1/vpc/sessions/vpc%3Aqa-alpha/ontology/propose`,
 *     mount its live provenance badge on `#egd-desk-rail`, and capture a real full-overlay `browser.xhtml` PNG
 *     BEFORE purging `vpc:qa-alpha`:
 *     `$TMPDIR/wave26-screenshots/w26-01-real-firefox-vpc-rail-and-board.png`.
 *   - Purge `vpc:qa-alpha` via live `POST /v1/vpc/sessions/vpc%3Aqa-alpha/purge` and verify:
 *     (a) the owner ontology fact SURVIVES in live `GET /ontology/graph`,
 *     (b) live `POST /v1/vpc/source-resolve` & `GET /v1/vpc/sessions/vpc%3Aqa-alpha/source` report
 *         `status: "purged"` + P15 `"출처 가상 PC 기록이 정리됨"`,
 *     (c) real Firefox `state.vpcHost.formatProvenanceBadge(...)` renders `.egd-vpc-purged-notice`
 *         with exact P15 copy `"출처 가상 PC 기록이 정리됨"`, and
 *     (d) refreshing sessions back on `pc:owner` restores Calm Owner Default (0 VPC pills on rail).
 *
 * Test 2 — Real Firefox Multi-Board Isolation (Board A vs Board B Topography, Placement & `desk_audit_visual`):
 *   - On default Board A, spawn 2 heterogeneous widgets via `desk_annotate(placementIntent)`
 *     (`chart:bar` + `compare:table`). Verify `desk_inspect` reports 2 cards and `desk_audit_visual` has 0 defects.
 *   - Save Board A, close Board A, create and switch to a NEW Board B via real board switcher (`#egd-agenda-switcher`).
 *   - Verify `desk_inspect` on Board B reports 0 cards from Board A (100% board isolation).
 *   - Spawn 2 NEW widgets on Board B via `desk_annotate(placementIntent)` (`diagram:graph` + `diagram:timeline`),
 *     verify 0px² overlap & `desk_audit_visual` 0 defects, AND prove Board B's placement solver was NOT
 *     blocked/distorted by Board A's coordinates (placed freely in empty-board prime viewport center).
 *   - Save & close Board B, switch back to Board A via real board switcher, and verify Board A's original
 *     2 widgets are intact with their exact geometry and `desk_audit_visual` 0 defects.
 *
 * Test 3 — Real Firefox 15-Round Rapid Create -> In-Place Update -> `desk_audit_visual`
 *          -> Atomic Undo -> Redo Endurance & DOM/RSS Leak Audit:
 *   - Run 15 consecutive rapid rounds inside real Headless Firefox <-> Bridge <-> MCP:
 *     spawn widget (v1) -> update in-place (`updateExistingCandidate` -> `updateCardId` + `undoGroupId`, v2)
 *     -> live `desk_audit_visual` (0 defects) -> Atomic Undo (v2 -> v1) -> Atomic Redo (v1 -> v2)
 *     -> clean 2-step Undo teardown (0 residual widget cards / chrome bars).
 *   - Measure DOM node count (`document.querySelectorAll('*').length`) at Baseline, Round 1, 5, 10, 15,
 *     per-round latency (`p95`), and Bridge + Firefox RSS (`ps -o rss=`).
 *   - Assert bounded DOM delta (no monotonic per-round leak), `p95` well under threshold, bounded RSS,
 *     and 0 uncaught page/chrome console errors.
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or user data dirs.
 *   - Dynamic free loopback ports only; isolated temp profile + isolated temp dataDir under TMPDIR.
 *   - Clean teardown of ALL child processes + temp dirs verified in `finally`.
 *   - ZERO hardcoded synthetic secret literals.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

import { createEgdeskMcpServer } from '../helper/egdesk-mcp-core.mjs'
import { prepareOntologyProfileBinding } from '../helper/egdesk-ontology-http.mjs'
import {
  OWNER_HOST_ID,
  VPC_ISOLATION_NOTICE,
  VPC_PURGED_SOURCE_NOTICE,
} from '../helper/egdesk-vpc-session.mjs'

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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave26-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave26-d6b-') {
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

function rectOverlapAreaPx2(a, b) {
  if (!a || !b) return 0
  const aLeft = Number.isFinite(a.left) ? a.left : a.x
  const aTop = Number.isFinite(a.top) ? a.top : a.y
  const aRight = Number.isFinite(a.right) ? a.right : aLeft + a.width
  const aBottom = Number.isFinite(a.bottom) ? a.bottom : aTop + a.height
  const bLeft = Number.isFinite(b.left) ? b.left : b.x
  const bTop = Number.isFinite(b.top) ? b.top : b.y
  const bRight = Number.isFinite(b.right) ? b.right : bLeft + b.width
  const bBottom = Number.isFinite(b.bottom) ? b.bottom : bTop + b.height
  const ow = Math.max(0, Math.min(aRight, bRight) - Math.max(aLeft, bLeft))
  const oh = Math.max(0, Math.min(aBottom, bBottom) - Math.max(aTop, bTop))
  return Math.round(ow * oh * 100) / 100
}

function parsePngHeader(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.ok(buf.length >= 24 && buf.subarray(0, 8).equals(sig), 'Screenshot must have valid PNG magic signature')
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  return { width, height, bytes: buf.length }
}

function readProcessRssKb(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    const out = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    const kb = Number.parseInt(out, 10)
    return Number.isFinite(kb) && kb > 0 ? kb : null
  } catch {
    return null
  }
}

function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Math.round(sorted[idx] * 100) / 100
}

// ============================================================================
// 1. Isolated Bridge Launcher (with EGDESK_VPC=1)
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave26-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave26-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = 'on'
  env.EGDESK_VPC = '1'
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
    'fs.sys.mjs': '// isolated wave26 test loader stub\n',
    'module_loader.mjs': '// isolated wave26 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave26 test loader stub\n',
    'utils.sys.mjs': '// isolated wave26 test loader stub\n',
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
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 26 E2E')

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
    }, timeoutMs + 60000)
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
    await send('WebDriver:SetTimeouts', { script: 25000, pageLoad: 25000 })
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

async function bootRealTwoProcessStack({ width = 1440, height = 900, resetCameraToUnity = true } = {}) {
  const tempRoot = createPrivateTmpDir('wave26-d6b-')
  const dataDir = path.join(tempRoot, 'bridge-data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  let profile = null
  let bridge = null
  let firefox = null

  const teardown = async () => {
    const ffProc = firefox?.proc || null
    const brProc = bridge?.child || null
    try { await firefox?.close() } catch {}
    try { await bridge?.stop() } catch {}

    removeDirIfOwned(profile, ['egdesk-chat-test-'])
    removeDirIfOwned(tempRoot, ['wave26-d6b-'])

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

    const ontologyBinding = prepareOntologyProfileBinding({ profilePath: profile, dataDir })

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
        const rail = document.getElementById('egd-desk-rail')
        const sse = egd?.browserAgentTools?.rootSseReady?.() || null
        if (!egd || !canvas || !rail || !sse?.sourceReady) return null
        return {
          loaderRan: Boolean(window.__egdeskQaLoaderRan),
          docUri: document.documentURI,
          hasCanvasLayer: Boolean(canvas && canvas.isConnected),
          hasDeskRail: Boolean(rail && rail.isConnected),
          sseReady: sse,
          designVirtualOn: document.documentElement.classList.contains('egd-design-virtual'),
          bridgePortPref: (() => {
            try { return Services.prefs.getIntPref('egdesk.bridge.port', 0) } catch { return 0 }
          })(),
          hasVpcHost: Boolean(egd.state?.vpcHost?.fetchSessions && egd.state?.vpcHost?.renderHostSwitchPill),
          hasDeskTools: Boolean(egd.state?.deskTools?.execute && egd.state?.deskTools?.inspect),
          hasUndoRedo: typeof egd.state?.undoCanvasLayout === 'function' && typeof egd.state?.redoCanvasLayout === 'function',
        }
      })
    }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox real overlay boot + live SSE ready' })

    const ffBootMs = Date.now() - ffStartMs

    const initInfo = await firefox.callChrome((doResetCamera) => {
      window.__w26UncaughtErrors = []
      if (!window.__w26ErrorListenersInstalled) {
        window.__w26ErrorListenersInstalled = true
        window.addEventListener('error', ev => {
          window.__w26UncaughtErrors.push({
            type: 'error',
            message: String(ev?.message || ev?.error || 'uncaught-error'),
            filename: String(ev?.filename || ''),
            lineno: Number(ev?.lineno || 0),
          })
        })
        window.addEventListener('unhandledrejection', ev => {
          window.__w26UncaughtErrors.push({
            type: 'unhandledrejection',
            message: String(ev?.reason?.message || ev?.reason || 'unhandled-rejection'),
          })
        })
      }

      window.__egdesk.surface.enterDesk()
      const initialCards = Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))
      for (const card of initialCards) {
        try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
      }
      if (doResetCamera) {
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
      }
      try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        remainingCards: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
        cameraZoom: window.__egdesk.state.zoom,
        cameraPan: { x: window.__egdesk.state.pan?.x || 0, y: window.__egdesk.state.pan?.y || 0 },
      }
    }, resetCameraToUnity)

    const mcp = createEgdeskMcpServer({
      baseUrl: bridge.baseUrl,
      timeoutMs: 12000,
      fetchImpl: (url, opts) => {
        const urlStr = String(url)
        assert.ok(
          urlStr.startsWith(`${bridge.baseUrl}/`),
          `Refused non-isolated MCP fetch URL: ${urlStr} (expected ${bridge.baseUrl}/...)`,
        )
        const mergedHeaders = {
          Origin: bridge.baseUrl,
          'Sec-Fetch-Site': 'same-origin',
          ...(opts?.headers || {}),
        }
        return fetch(url, { ...(opts || {}), headers: mergedHeaders })
      },
    })

    const guideRes = await mcp.callTool('egdesk', {})
    assert.notEqual(guideRes.isError, true, `MCP guidance handshake failed: ${guideRes.content?.[0]?.text}`)
    const guide = parseMcpToolJson(guideRes)
    assert.equal(guide.ok, true)
    assert.ok(typeof guide.sessionToken === 'string' && guide.sessionToken.length >= 16)

    return {
      bridge,
      firefox,
      mcp,
      ontologyBinding,
      sessionToken: guide.sessionToken,
      bridgePort,
      bridgeBootMs,
      ffBootMs,
      bootState,
      initInfo,
      teardown,
    }
  } catch (err) {
    await teardown().catch(() => {})
    throw err
  }
}

// ============================================================================
// 3. Visual Widget Spec Builders (Clean Korean Copy, Zero Placeholders)
// ============================================================================

const VPC_BOARD_GRAPH_SPEC = Object.freeze({
  id: 'w26-vpc-isolation-graph',
  widgetType: 'diagram',
  variant: 'graph',
  title: '가상 PC 5축 격리 구조',
  subtitle: '권한 임대 · 대화 격리 · 온톨로지 수렴',
  nodes: [
    { id: 'n_owner', label: '내 PC (소유자)', sublabel: 'pc:owner 리소스 호스트', tone: 'primary' },
    { id: 'n_alpha', label: 'QA 가상 PC 알파', sublabel: 'vpc:qa-alpha 격리 세션', tone: 'good' },
    { id: 'n_onto', label: '온톨로지 저장소', sublabel: '출처 메타데이터 보존', tone: 'warn' },
  ],
  edges: [
    { from: 'n_owner', to: 'n_alpha', label: '최소 권한 임대' },
    { from: 'n_owner', to: 'n_onto', label: '소유자 저장' },
  ],
})

const VPC_BOARD_METRICS_SPEC = Object.freeze({
  id: 'w26-vpc-session-metrics',
  widgetType: 'chart',
  variant: 'bar',
  title: '가상 PC 세션 검증 현황',
  subtitle: '실시간 격리 필터링 및 출처 무결성 지표',
  unit: '%',
  max: 100,
  items: [
    { label: '소유자 기본 화면 정온성', value: 100, valueText: '100%', caption: '세션 0건 시 불필요 UI 없음', tone: 'good' },
    { label: '폐기·정리 세션 차단율', value: 100, valueText: '100%', caption: 'vpc:qa-beta 전환 목록 제외', tone: 'primary' },
    { label: '온톨로지 출처 보존율', value: 100, valueText: '100%', caption: '정리 후 사실·배지 유지', tone: 'good' },
  ],
})

const BOARD_A_BAR_SPEC = Object.freeze({
  id: 'w26-board-a-bar',
  widgetType: 'chart',
  variant: 'bar',
  title: '보드 A 분기별 처리 지표',
  subtitle: '보드 A 전용 막대 차트 (보드 B와 완전 분리)',
  unit: '%',
  max: 100,
  items: [
    { label: '레이아웃 무겹침', value: 100, valueText: '100%', caption: '0px² 카드 간섭 검증', tone: 'good' },
    { label: '시각 감사 통과율', value: 98, valueText: '98%', caption: 'Layer A 기하 무결성', tone: 'primary' },
    { label: '복원 좌표 일치도', value: 100, valueText: '100%', caption: '보드 전환 후 원위치 유지', tone: 'good' },
  ],
})

const BOARD_A_COMPARE_TABLE_SPEC = Object.freeze({
  id: 'w26-board-a-compare',
  widgetType: 'compare',
  variant: 'table',
  title: '보드 A 검증 항목 비교표',
  subtitle: '다중 보드 격리 기준 및 측정 상태',
  columns: ['검증 축', '측정 기준', '현재 결과'],
  rows: [
    {
      label: '지형 스냅샷',
      recommended: true,
      cells: [
        { text: '활성 보드 카드만 수집', tone: 'primary' },
        { text: '타 보드 카드 0건', tone: 'neutral' },
        { text: '통과', tone: 'good' },
      ],
    },
    {
      label: '배치 솔버',
      cells: [
        { text: '빈 보드 중앙 우선 배치', tone: 'primary' },
        { text: '이전 보드 좌표 무간섭', tone: 'neutral' },
        { text: '통과', tone: 'good' },
      ],
    },
    {
      label: '복귀 무결성',
      cells: [
        { text: '원래 ID · 좌표 · 크기 보존', tone: 'primary' },
        { text: '오차 0px · 결함 0건', tone: 'neutral' },
        { text: '통과', tone: 'good' },
      ],
    },
  ],
})

const BOARD_B_DIAGRAM_SPEC = Object.freeze({
  id: 'w26-board-b-diagram',
  widgetType: 'diagram',
  variant: 'graph',
  title: '보드 B 독립 작업 흐름도',
  subtitle: '보드 A 좌표에 구애받지 않는 신규 보드 배치',
  nodes: [
    { id: 'b_start', label: '새 보드 초기화', sublabel: '카드 0개 격리 시작', tone: 'primary' },
    { id: 'b_solve', label: '맥락 배치 솔버', sublabel: '빈 캔버스 중앙 선택', tone: 'good' },
    { id: 'b_audit', label: '실시간 시각 감사', sublabel: '결함 0건 확인', tone: 'good' },
  ],
  edges: [
    { from: 'b_start', to: 'b_solve', label: '지형 측정' },
    { from: 'b_solve', to: 'b_audit', label: '렌더 검증' },
  ],
})

const BOARD_B_TIMELINE_SPEC = Object.freeze({
  id: 'w26-board-b-timeline',
  widgetType: 'diagram',
  variant: 'timeline',
  title: '보드 B 단계별 전환 타임라인',
  subtitle: '생성 → 독립 배치 → 감사 → 보드 A 복귀',
  items: [
    { id: 'tl-1', time: '1단계', title: '보드 B 생성 및 전환', detail: '보드 A 카드 0건 노출 확인', status: 'done' },
    { id: 'tl-2', time: '2단계', title: '신규 도식·타임라인 배치', detail: '0px² 겹침 · HUD 가림 없음', status: 'active' },
    { id: 'tl-3', time: '3단계', title: '보드 A 원복 검증', detail: '원본 2개 위젯 좌표·내용 유지', status: 'pending' },
  ],
})

function buildEnduranceSpec(round, version) {
  const family = (round - 1) % 4
  const tag = version === 1 ? '초기안(v1)' : '갱신본(v2)'
  const score = version === 1 ? 82 + (round % 10) : 96 + (round % 4)
  if (family === 0) {
    return {
      widgetType: 'chart',
      variant: 'bar',
      title: `내구성 라운드 ${round} 막대 차트 · ${tag}`,
      subtitle: `라운드 ${round} 제자리 갱신 및 되돌리기 검증`,
      unit: '%',
      max: 100,
      items: [
        { label: 'DOM 노드 안정성', value: score, valueText: `${score}%`, caption: `${tag} 측정 완료`, tone: version === 1 ? 'primary' : 'good' },
        { label: '응답 지연 여유', value: Math.min(100, score + 2), valueText: `${Math.min(100, score + 2)}%`, caption: 'SSE RPC 왕복 정상', tone: 'good' },
      ],
    }
  }
  if (family === 1) {
    return {
      widgetType: 'compare',
      variant: 'table',
      title: `내구성 라운드 ${round} 비교표 · ${tag}`,
      subtitle: `원자적 되돌리기·다시실행 일관성 점검`,
      columns: ['항목', '상태'],
      rows: [
        {
          label: '제자리 갱신',
          recommended: version === 2,
          cells: [
            { text: `라운드 ${round} ${tag}`, tone: 'primary' },
            { text: version === 1 ? '초기 배치' : '갱신 반영', tone: version === 1 ? 'neutral' : 'good' },
          ],
        },
        {
          label: '시각 감사',
          cells: [
            { text: 'Layer A 기하 검사', tone: 'neutral' },
            { text: '결함 0건', tone: 'good' },
          ],
        },
      ],
    }
  }
  if (family === 2) {
    return {
      widgetType: 'diagram',
      variant: 'timeline',
      title: `내구성 라운드 ${round} 타임라인 · ${tag}`,
      subtitle: `연속 15회 생성·수정·복구 사이클`,
      items: [
        { id: `r${round}-a`, time: '생성', title: `라운드 ${round} 초기 위젯`, detail: '맥락 배치 0px²', status: 'done' },
        { id: `r${round}-b`, time: '갱신', title: `${tag} 반영 상태`, detail: `점수 ${score}점 확인`, status: version === 1 ? 'pending' : 'done' },
      ],
    }
  }
  return {
    widgetType: 'diagram',
    variant: 'graph',
    title: `내구성 라운드 ${round} 흐름도 · ${tag}`,
    subtitle: `메모리·DOM 누수 감시 그래프`,
    nodes: [
      { id: 'g_create', label: `라운드 ${round} 생성`, sublabel: tag, tone: 'primary' },
      { id: 'g_audit', label: '실시간 감사', sublabel: `점수 ${score}%`, tone: version === 1 ? 'neutral' : 'good' },
      { id: 'g_undo', label: '되돌리기 검증', sublabel: '누수 0건 목표', tone: 'good' },
    ],
    edges: [
      { from: 'g_create', to: 'g_audit', label: '검증' },
      { from: 'g_audit', to: 'g_undo', label: '정리' },
    ],
  }
}

// ============================================================================
// TEST 1: Real Firefox Live VPC Session Switcher UI + Calm Owner Default
//         + Revoked/Purged Filtering + Ontology Provenance Pill + Real PNG
// ============================================================================

test(
  'Wave 26 Test 1: Real Firefox (1440x900) Live VPC Switcher UI + Calm Owner Default + Revoked/Purged Filtering + Ontology Provenance Survival + Real PNG',
  { timeout: 120000 },
  async () => {
    const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: true })
    const { bridge, firefox, mcp, ontologyBinding, sessionToken } = stack

    try {
      assert.equal(bridge.health?.vpc?.ready, true, 'Isolated bridge MUST boot with EGDESK_VPC=1 ready')
      assert.equal(stack.bootState.hasVpcHost, true, 'Real Firefox overlay MUST expose state.vpcHost')

      // 1a. Calm Owner Default: 0 VPC sessions -> ZERO VPC pills/chips on #egd-desk-rail + 0px² rail overlap
      const initialVpcList = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/vpc/sessions')
      assert.equal(initialVpcList.status, 200)
      assert.deepEqual(initialVpcList.json?.sessions, [], 'Fresh isolated bridge must start with 0 VPC sessions')

      const calmDefaultCheck = await firefox.callChrome(async () => {
        const readRect = (el) => {
          if (!el || el.hidden) return null
          const cs = window.getComputedStyle(el)
          if (cs.display === 'none' || cs.visibility === 'hidden') return null
          const r = el.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) return null
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const rail = document.getElementById('egd-desk-rail')
        const railLeft = rail?.querySelector('.egd-rail-left') || null
        const beforePills = rail ? rail.querySelectorAll('.egd-vpc-host-pill, .egd-vpc-provenance-chip').length : -1
        const vpcHost = window.__egdesk.state.vpcHost
        const activeBefore = vpcHost.getActiveHost()
        const fetched = await vpcHost.fetchSessions()
        const rendered = railLeft ? vpcHost.renderHostSwitchPill(railLeft, fetched.sessions) : 'no-rail-left'
        const afterPills = rail ? rail.querySelectorAll('.egd-vpc-host-pill, .egd-vpc-provenance-chip').length : -1
        return {
          beforePills,
          afterPills,
          activeBefore,
          fetchedOk: fetched.ok,
          fetchedCount: fetched.sessions.length,
          renderedIsNull: rendered === null,
          rects: {
            rail: readRect(rail),
            windowControls: readRect(document.getElementById('egd-window-controls')),
            switcher: readRect(rail?.querySelector('.egd-rail-switcher')),
            search: readRect(rail?.querySelector('.egd-rail-search')),
          },
        }
      })

      assert.equal(calmDefaultCheck.beforePills, 0, 'Calm Owner Default: #egd-desk-rail must have 0 VPC elements on initial boot')
      assert.equal(calmDefaultCheck.afterPills, 0, 'Calm Owner Default: renderHostSwitchPill with 0 sessions must leave 0 VPC elements on rail')
      assert.equal(calmDefaultCheck.activeBefore, OWNER_HOST_ID)
      assert.equal(calmDefaultCheck.fetchedOk, true)
      assert.equal(calmDefaultCheck.fetchedCount, 0)
      assert.equal(calmDefaultCheck.renderedIsNull, true)
      assert.ok(calmDefaultCheck.rects.rail && calmDefaultCheck.rects.switcher && calmDefaultCheck.rects.search)
      assert.equal(rectOverlapAreaPx2(calmDefaultCheck.rects.switcher, calmDefaultCheck.rects.search), 0)
      if (calmDefaultCheck.rects.windowControls) {
        assert.equal(rectOverlapAreaPx2(calmDefaultCheck.rects.windowControls, calmDefaultCheck.rects.switcher), 0)
        assert.equal(rectOverlapAreaPx2(calmDefaultCheck.rects.windowControls, calmDefaultCheck.rects.search), 0)
      }

      // 1b. Create two live VPC sessions via real HTTP POST /v1/vpc/sessions
      const alphaCreate = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:qa-alpha',
        label: 'QA 가상 PC 알파',
        agentProfileId: 'qa-auditor',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: {
          allowTools: ['file_list', 'ontology_propose'],
          allowBoardIds: ['board-w26'],
        },
      })
      assert.equal(alphaCreate.status, 201, `Create vpc:qa-alpha failed: ${alphaCreate.text}`)
      assert.equal(alphaCreate.json?.session?.vpcId, 'vpc:qa-alpha')

      const betaCreate = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:qa-beta',
        label: 'QA 가상 PC 베타',
        agentProfileId: 'qa-runner',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: {
          allowTools: ['file_list'],
          allowBoardIds: ['board-w26'],
        },
      })
      assert.equal(betaCreate.status, 201, `Create vpc:qa-beta failed: ${betaCreate.text}`)
      assert.equal(betaCreate.json?.session?.vpcId, 'vpc:qa-beta')

      // 1c. Revoke AND purge vpc:qa-beta via live HTTP endpoints
      const betaRevoke = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Aqa-beta/revoke',
        { reason: 'wave26_beta_revoked' },
      )
      assert.equal(betaRevoke.status, 200, `Revoke vpc:qa-beta failed: ${betaRevoke.text}`)

      // Verify revoked-only (before purge) is ALREADY filtered out of Firefox rail pill!
      const revokedOnlyCheck = await firefox.callChrome(async () => {
        const vpcHost = window.__egdesk.state.vpcHost
        const fetched = await vpcHost.fetchSessions()
        const railLeft = document.querySelector('#egd-desk-rail .egd-rail-left')
        const pill = vpcHost.renderHostSwitchPill(railLeft, fetched.sessions)
        return {
          fetchedStatuses: fetched.sessions.map(s => ({ vpcId: s.vpcId, status: s.status })),
          renderedHostIds: pill
            ? Array.from(pill.querySelectorAll('.egd-vpc-host-pill-btn')).map(b => b.getAttribute('data-vpc-host-id'))
            : [],
        }
      })
      assert.deepEqual(
        revokedOnlyCheck.renderedHostIds,
        [OWNER_HOST_ID, 'vpc:qa-alpha'],
        `Revoked vpc:qa-beta must be excluded from rail switcher immediately (got ${JSON.stringify(revokedOnlyCheck)})`,
      )

      const betaPurge = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Aqa-beta/purge',
        { reason: 'wave26_beta_purged' },
      )
      assert.equal(betaPurge.status, 200, `Purge vpc:qa-beta failed: ${betaPurge.text}`)
      assert.equal(betaPurge.json?.purged, true)
      assert.equal(betaPurge.json?.notice, VPC_PURGED_SOURCE_NOTICE)

      // Negative control (live Bridge): revoked/purged vpc:qa-beta MUST be blocked from proposing ontology facts (HTTP 403),
      // and active vpc:qa-alpha MUST be hard-blocked from setting allowOverwriteHuman=true (HTTP 403).
      const betaProposeDenied = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Aqa-beta/ontology/propose',
        {
          fact: {
            newConcept: { label: '차단 테스트', body: '폐기 세션 제안 차단 확인' },
            label: '차단되어야 할 사실',
            text: '폐기된 가상 PC는 온톨로지에 쓸 수 없습니다.',
          },
        },
      )
      assert.equal(betaProposeDenied.status, 403, `Revoked/purged vpc:qa-beta proposal must be blocked with 403 (got ${betaProposeDenied.status}: ${betaProposeDenied.text})`)
      assert.equal(betaProposeDenied.json?.ok, false)

      const overwriteDenied = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Aqa-alpha/ontology/propose',
        {
          allowOverwriteHuman: true,
          fact: {
            newConcept: { label: '사람 사실 덮어쓰기 차단', body: '차단 확인' },
            label: '사람 사실 덮어쓰기 시도',
            text: '가상 PC는 사람 작성 사실을 덮어쓸 수 없습니다.',
          },
        },
      )
      assert.equal(overwriteDenied.status, 403)
      assert.equal(overwriteDenied.json?.code, 'HUMAN_FACT_OVERWRITE_BLOCKED')

      // 1d. Trigger live VPC refresh in real Firefox, mount pill on #egd-desk-rail, switch to vpc:qa-alpha,
      //     and verify 0px² overlap against search bar, window controls, board switcher, and rail right!
      const switchedRailProof = await firefox.callChrome(async () => {
        const readRect = (el) => {
          if (!el || el.hidden) return null
          const cs = window.getComputedStyle(el)
          if (cs.display === 'none' || cs.visibility === 'hidden') return null
          const r = el.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) return null
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const hostEvents = []
        const onHostChange = (ev) => hostEvents.push(ev.detail)
        window.addEventListener('egd-vpc-host-change', onHostChange)
        try {
          const vpcHost = window.__egdesk.state.vpcHost
          const fetched = await vpcHost.fetchSessions()
          const rail = document.getElementById('egd-desk-rail')
          const railLeft = rail.querySelector('.egd-rail-left')
          const pill = vpcHost.renderHostSwitchPill(railLeft, fetched.sessions)
          const alphaBtn = pill?.querySelector('[data-vpc-host-id="vpc:qa-alpha"]') || null
          alphaBtn?.click()
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

          const buttons = pill
            ? Array.from(pill.querySelectorAll('.egd-vpc-host-pill-btn')).map(b => {
                const r = b.getBoundingClientRect()
                return {
                  hostId: b.getAttribute('data-vpc-host-id'),
                  label: b.textContent,
                  ariaPressed: b.getAttribute('aria-pressed'),
                  width: Math.round(r.width * 10) / 10,
                  height: Math.round(r.height * 10) / 10,
                }
              })
            : []

          return {
            fetchedOk: fetched.ok,
            fetchedSessions: fetched.sessions,
            activeHost: vpcHost.getActiveHost(),
            rootDatasetHost: document.documentElement.dataset.egdVpcHost || null,
            hostEvents,
            buttons,
            rects: {
              rail: readRect(rail),
              railLeft: readRect(railLeft),
              railRight: readRect(rail.querySelector('.egd-rail-right')),
              pill: readRect(pill),
              windowControls: readRect(document.getElementById('egd-window-controls')),
              switcher: readRect(rail.querySelector('.egd-rail-switcher')),
              search: readRect(rail.querySelector('.egd-rail-search')),
            },
          }
        } finally {
          window.removeEventListener('egd-vpc-host-change', onHostChange)
        }
      })

      assert.equal(switchedRailProof.fetchedOk, true)
      assert.deepEqual(
        switchedRailProof.buttons.map(b => b.hostId),
        [OWNER_HOST_ID, 'vpc:qa-alpha'],
        `VPC rail switcher must list ONLY pc:owner + vpc:qa-alpha (got ${JSON.stringify(switchedRailProof.buttons)})`,
      )
      assert.equal(switchedRailProof.buttons[0].label, '내 PC')
      assert.equal(switchedRailProof.buttons[0].ariaPressed, 'false')
      assert.equal(switchedRailProof.buttons[1].label, 'QA 가상 PC 알파')
      assert.equal(switchedRailProof.buttons[1].ariaPressed, 'true')
      for (const b of switchedRailProof.buttons) {
        assert.ok(b.height > 0 && b.height <= 32, `VPC rail pill button "${b.label}" must stay single-line (height=${b.height}px)`)
      }
      assert.equal(switchedRailProof.activeHost, 'vpc:qa-alpha')
      assert.equal(switchedRailProof.rootDatasetHost, 'vpc:qa-alpha')
      assert.equal(switchedRailProof.hostEvents.length, 1)
      assert.equal(switchedRailProof.hostEvents[0].hostId, 'vpc:qa-alpha')
      assert.equal(switchedRailProof.hostEvents[0].isOwner, false)
      assert.equal(switchedRailProof.hostEvents[0].isolationNotice, VPC_ISOLATION_NOTICE)

      const rr = switchedRailProof.rects
      assert.ok(rr.pill && rr.rail && rr.search && rr.switcher, 'Rail pill, search bar, and switcher must all be visible')
      assert.equal(
        rectOverlapAreaPx2(rr.pill, rr.search),
        0,
        `VPC pill must have 0px² overlap with #egd-desk-rail search bar (pill=${JSON.stringify(rr.pill)}, search=${JSON.stringify(rr.search)})`,
      )
      assert.equal(
        rectOverlapAreaPx2(rr.pill, rr.switcher),
        0,
        `VPC pill must have 0px² overlap with board switcher (pill=${JSON.stringify(rr.pill)}, switcher=${JSON.stringify(rr.switcher)})`,
      )
      if (rr.windowControls) {
        assert.equal(
          rectOverlapAreaPx2(rr.pill, rr.windowControls),
          0,
          `VPC pill must have 0px² overlap with window controls (pill=${JSON.stringify(rr.pill)}, controls=${JSON.stringify(rr.windowControls)})`,
        )
      }
      if (rr.railRight) {
        assert.equal(rectOverlapAreaPx2(rr.pill, rr.railRight), 0, 'VPC pill must not overlap .egd-rail-right')
      }
      assert.ok(
        rr.pill.top >= rr.rail.top - 1 && rr.pill.bottom <= rr.rail.bottom + 1,
        `VPC pill must stay vertically inside #egd-desk-rail (pill=${JSON.stringify(rr.pill)}, rail=${JSON.stringify(rr.rail)})`,
      )

      // 1e. Spawn 2 clean Korean visual widgets on the board via MCP desk_annotate(placementIntent)
      const w1Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: VPC_BOARD_GRAPH_SPEC,
          placementIntent: { relation: 'auto', topic: '가상 PC 5축 격리 구조' },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(w1Res.isError, true, `Widget 1 desk_annotate failed: ${w1Res.content?.[0]?.text}`)
      const w1 = parseMcpToolJson(w1Res)
      assert.equal(w1.ok, true)
      assert.equal(w1.placementDecision?.overlapPx2, 0)

      const w2Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: VPC_BOARD_METRICS_SPEC,
          placementIntent: {
            anchorIds: [w1.createdId],
            relation: 'explain-anchor',
            topic: '가상 PC 세션 검증 현황',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(w2Res.isError, true, `Widget 2 desk_annotate failed: ${w2Res.content?.[0]?.text}`)
      const w2 = parseMcpToolJson(w2Res)
      assert.equal(w2.ok, true)
      assert.equal(w2.placementDecision?.overlapPx2, 0)

      const boardAuditRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardIds: [w1.createdId, w2.createdId],
          goal: '가상 PC 격리 현황 및 검증 지표',
          runDecisionAudit: false,
        },
        sessionToken,
      })
      assert.notEqual(boardAuditRes.isError, true, `desk_audit_visual failed: ${boardAuditRes.content?.[0]?.text}`)
      const boardAudit = parseMcpToolJson(boardAuditRes)
      assert.equal(
        boardAudit.audit?.geometryAudit?.ok,
        true,
        `Test 1 board visual audit must have 0 defects: ${JSON.stringify(boardAudit.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(boardAudit.audit?.geometryAudit?.defectCount, 0)

      // 1f. Propose & accept an ontology fact from vpc:qa-alpha via live VPC HTTP route
      const proposeRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Aqa-alpha/ontology/propose',
        {
          fact: {
            newConcept: {
              label: 'Wave26 격리 검증',
              body: 'QA 가상 PC 알파 세션의 단방향 온톨로지 수렴 및 P15 출처 보존 검증',
            },
            label: 'QA 알파 격리 감사 통과',
            text: 'QA 가상 PC 알파에서 보드 배치와 시각 감사를 독립 검증하여 결함 0건을 확인함.',
            displayFact: 'QA 알파 독립 검증: 시각 감사 결함 0건',
          },
          transcriptRef: { threadId: 'vpc-qa-alpha-run-01', seq: 3 },
        },
      )
      assert.equal(proposeRes.status, 200, `Ontology propose from vpc:qa-alpha failed: ${proposeRes.text}`)
      assert.equal(proposeRes.json?.ok, true)
      assert.equal(proposeRes.json?.code, 'OK')
      assert.equal(proposeRes.json?.provenance?.originHost, 'vpc:qa-alpha')
      assert.equal(proposeRes.json?.provenance?.resourceHost, OWNER_HOST_ID)
      const proposedNodeId = proposeRes.json.nodeId
      assert.ok(typeof proposedNodeId === 'string' && proposedNodeId.length > 0, 'Proposed fact must return a real nodeId')

      // Verify live active provenance badge mounts cleanly on #egd-desk-rail BEFORE purge
      const activeProvProof = await firefox.callChrome(async (prov) => {
        const readRect = (el) => {
          if (!el || el.hidden) return null
          const r = el.getBoundingClientRect()
          return r.width > 0 && r.height > 0
            ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
            : null
        }
        const rail = document.getElementById('egd-desk-rail')
        const railRight = rail.querySelector('.egd-rail-right')
        railRight.querySelector('.egd-vpc-provenance-chip')?.remove()
        const chip = window.__egdesk.state.vpcHost.formatProvenanceBadge({
          originHost: prov.originHost,
          resourceHost: prov.resourceHost,
          status: 'active',
        })
        railRight.insertBefore(chip, railRight.firstChild)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return {
          text: chip.textContent,
          statusAttr: chip.getAttribute('data-vpc-provenance-status'),
          chipRect: readRect(chip),
          searchRect: readRect(rail.querySelector('.egd-rail-search')),
          pillRect: readRect(rail.querySelector('.egd-vpc-host-pill')),
        }
      }, proposeRes.json.provenance)

      assert.equal(activeProvProof.statusAttr, 'active')
      assert.ok(activeProvProof.text.includes('vpc:qa-alpha') && activeProvProof.text.includes('pc:owner'))
      assert.equal(rectOverlapAreaPx2(activeProvProof.chipRect, activeProvProof.searchRect), 0)
      assert.equal(rectOverlapAreaPx2(activeProvProof.chipRect, activeProvProof.pillRect), 0)

      // Arrange the 2-widget pair cleanly side-by-side inside the 1440x900 safe viewport at 100% zoom
      // via MCP desk_arrange so BOTH widgets + active VPC rail + provenance chip appear crisp in the PNG,
      // then re-verify 0 defects via live desk_audit_visual.
      const pairSizes = await firefox.callChrome((id1, id2) => {
        const readSize = (id) => {
          const el = document.getElementById(id)
          const r = el.getBoundingClientRect()
          return { width: Math.round(r.width), height: Math.round(r.height) }
        }
        return { s1: readSize(id1), s2: readSize(id2), vw: window.innerWidth, vh: window.innerHeight }
      }, w1.createdId, w2.createdId)
      const gapPx = 48
      const totalPairW = pairSizes.s1.width + gapPx + pairSizes.s2.width
      const startX = Math.max(112, Math.round((pairSizes.vw - totalPairW) / 2))
      const topY = Math.max(120, Math.round((pairSizes.vh - Math.max(pairSizes.s1.height, pairSizes.s2.height)) / 2))

      const arrangePairRes = await mcp.callTool('egdesk', {
        action: 'desk_arrange',
        args: {
          placements: [
            { cardId: w1.createdId, x: startX, y: topY },
            { cardId: w2.createdId, x: startX + pairSizes.s1.width + gapPx, y: topY },
          ],
        },
        sessionToken,
      })
      assert.notEqual(arrangePairRes.isError, true, `desk_arrange failed: ${arrangePairRes.content?.[0]?.text}`)

      const framedWidgets = await firefox.callChrome(async (id1, id2) => {
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const r1 = document.getElementById(id1).getBoundingClientRect()
        const r2 = document.getElementById(id2).getBoundingClientRect()
        return {
          zoom: window.__egdesk.state.zoom,
          r1: { left: Math.round(r1.left), top: Math.round(r1.top), right: Math.round(r1.right), bottom: Math.round(r1.bottom) },
          r2: { left: Math.round(r2.left), top: Math.round(r2.top), right: Math.round(r2.right), bottom: Math.round(r2.bottom) },
          vw: window.innerWidth,
          vh: window.innerHeight,
        }
      }, w1.createdId, w2.createdId)
      assert.equal(framedWidgets.zoom, 1, `Both Test 1 widgets must render at 100% zoom (${JSON.stringify(framedWidgets)})`)
      assert.ok(
        framedWidgets.r1.left >= 0 && framedWidgets.r1.right <= framedWidgets.vw
        && framedWidgets.r2.left >= 0 && framedWidgets.r2.right <= framedWidgets.vw,
        `Both visual widgets must be completely inside the 1440x900 PNG frame (${JSON.stringify(framedWidgets)})`,
      )
      assert.equal(rectOverlapAreaPx2(framedWidgets.r1, framedWidgets.r2), 0)

      const framedAudit = parseMcpToolJson(await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardIds: [w1.createdId, w2.createdId],
          goal: '가상 PC 격리 화면 최종 시각 감사',
          runDecisionAudit: false,
        },
        sessionToken,
      }))
      assert.equal(
        framedAudit.audit?.geometryAudit?.ok,
        true,
        `Framed Test 1 board visual audit must have 0 defects: ${JSON.stringify(framedAudit.audit?.geometryAudit?.defects)}`,
      )

      // 1g. Capture real full-overlay browser.xhtml PNG BEFORE purging vpc:qa-alpha!
      const shot = await firefox.takeChromeScreenshot('w26-01-real-firefox-vpc-rail-and-board.png')
      assert.ok(shot.bytes > 20 * 1024, `Real browser.xhtml screenshot must be > 20KB (got ${shot.bytes}B)`)
      assert.ok(shot.width >= 1200 && shot.height >= 700, `Unexpected PNG dimensions: ${shot.width}x${shot.height}`)

      // 1h. Purge vpc:qa-alpha via live HTTP endpoint and verify:
      //     (1) Owner ontology fact SURVIVES in live GET /ontology/graph
      //     (2) Live source resolution reports status="purged" + P15 "출처 가상 PC 기록이 정리됨"
      //     (3) Real Firefox formatProvenanceBadge renders .egd-vpc-purged-notice with exact P15 copy
      //     (4) Returning to pc:owner & refreshing restores Calm Owner Default (0 pills on rail)
      const alphaPurge = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Aqa-alpha/purge',
        { reason: 'wave26_alpha_purged_after_fact_proposal' },
      )
      assert.equal(alphaPurge.status, 200, `Purge vpc:qa-alpha failed: ${alphaPurge.text}`)
      assert.equal(alphaPurge.json?.purged, true)
      assert.equal(alphaPurge.json?.notice, VPC_PURGED_SOURCE_NOTICE)

      // Check owner ontology graph still contains the proposed fact!
      const graphRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/ontology/graph', undefined, {
        'x-egdesk-ontology-profile': ontologyBinding.profileId,
        'x-egdesk-ontology-token': ontologyBinding.token,
      })
      assert.equal(graphRes.status, 200, `GET /ontology/graph failed: ${graphRes.text}`)
      const graphNodes = Array.isArray(graphRes.json?.nodes) ? graphRes.json.nodes : []
      const survivingFact = graphNodes.find(n => n?.id === proposedNodeId)
      assert.ok(
        survivingFact,
        `Owner ontology fact ${proposedNodeId} MUST survive after vpc:qa-alpha purge (found ${graphNodes.length} nodes)`,
      )
      assert.equal(survivingFact.label, 'QA 알파 격리 감사 통과')

      // Resolve source via both POST /v1/vpc/source-resolve and GET /v1/vpc/sessions/:id/source
      const resolvedPost = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/source-resolve', {
        provenance: proposeRes.json.provenance,
      })
      assert.equal(resolvedPost.status, 200, `POST /v1/vpc/source-resolve failed: ${resolvedPost.text}`)
      assert.equal(resolvedPost.json?.source?.available, false)
      assert.equal(resolvedPost.json?.source?.status, 'purged')
      assert.equal(resolvedPost.json?.source?.notice, '출처 가상 PC 기록이 정리됨')

      const resolvedGet = await bridgeJsonRequest(
        bridge.baseUrl,
        'GET',
        '/v1/vpc/sessions/vpc%3Aqa-alpha/source',
      )
      assert.equal(resolvedGet.status, 200)
      assert.equal(resolvedGet.json?.source?.status, 'purged')
      assert.equal(resolvedGet.json?.source?.notice, '출처 가상 PC 기록이 정리됨')

      // Render P15 purged provenance badge inside real Firefox + verify Calm Owner Default after switching back
      const afterPurgeUi = await firefox.callChrome(async (resolvedSource) => {
        const vpcHost = window.__egdesk.state.vpcHost
        const rail = document.getElementById('egd-desk-rail')
        const railLeft = rail.querySelector('.egd-rail-left')
        const railRight = rail.querySelector('.egd-rail-right')

        railRight.querySelector('.egd-vpc-provenance-chip')?.remove()
        const purgedChip = vpcHost.formatProvenanceBadge(resolvedSource)
        railRight.insertBefore(purgedChip, railRight.firstChild)

        vpcHost.setActiveHost(vpcHost.OWNER_HOST_ID)
        const fetched = await vpcHost.fetchSessions()
        const pillAfterPurge = vpcHost.renderHostSwitchPill(railLeft, fetched.sessions)

        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return {
          purgedChip: {
            text: purgedChip.textContent,
            className: purgedChip.className,
            statusAttr: purgedChip.getAttribute('data-vpc-provenance-status'),
            titleAttr: purgedChip.getAttribute('title'),
            connected: purgedChip.isConnected,
          },
          activeHost: vpcHost.getActiveHost(),
          remainingHostPillsOnRail: rail.querySelectorAll('.egd-vpc-host-pill').length,
          pillAfterPurgeIsNull: pillAfterPurge === null,
          uncaughtErrors: window.__w26UncaughtErrors || [],
        }
      }, resolvedPost.json.source)

      assert.equal(afterPurgeUi.purgedChip.connected, true)
      assert.equal(afterPurgeUi.purgedChip.text, '출처 가상 PC 기록이 정리됨')
      assert.equal(afterPurgeUi.purgedChip.statusAttr, 'purged')
      assert.ok(afterPurgeUi.purgedChip.className.includes('egd-vpc-purged-notice'))
      assert.equal(afterPurgeUi.purgedChip.titleAttr, VPC_ISOLATION_NOTICE)
      assert.equal(afterPurgeUi.activeHost, OWNER_HOST_ID)
      assert.equal(afterPurgeUi.pillAfterPurgeIsNull, true)
      assert.equal(afterPurgeUi.remainingHostPillsOnRail, 0, 'After purging all VPC sessions on pc:owner, rail switcher pill must cleanly vanish')
      assert.deepEqual(afterPurgeUi.uncaughtErrors, [], 'Test 1 must have 0 uncaught chrome errors')

      console.log(
        `[Wave 26 Test 1] PASS — bridgeBoot=${stack.bridgeBootMs}ms ffBoot=${stack.ffBootMs}ms `
        + `png=${shot.path} (${shot.width}x${shot.height}, ${shot.bytes}B) survivingFact=${proposedNodeId}`,
      )
    } finally {
      await stack.teardown()
    }
  },
)

// ============================================================================
// TEST 2: Real Firefox Multi-Board Isolation
//         (Board A vs Board B Topography, Placement, and `desk_audit_visual`)
// ============================================================================

test(
  'Wave 26 Test 2: Real Firefox Multi-Board Isolation (Board A vs Board B Topography, Placement, and desk_audit_visual)',
  { timeout: 120000 },
  async () => {
    const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: true })
    const { firefox, mcp, sessionToken } = stack

    try {
      // 2a. On default Board A, spawn 2 heterogeneous widgets (chart:bar + compare:table)
      const a1Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: BOARD_A_BAR_SPEC,
          placementIntent: { relation: 'auto', topic: '보드 A 분기 지표' },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(a1Res.isError, true, `Board A widget 1 failed: ${a1Res.content?.[0]?.text}`)
      const a1 = parseMcpToolJson(a1Res)
      assert.equal(a1.ok, true)
      const cardA1Id = a1.createdId
      assert.equal(a1.placementDecision?.overlapPx2, 0)

      const a2Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: BOARD_A_COMPARE_TABLE_SPEC,
          placementIntent: {
            anchorIds: [cardA1Id],
            relation: 'explain-anchor',
            topic: '보드 A 비교표',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(a2Res.isError, true, `Board A widget 2 failed: ${a2Res.content?.[0]?.text}`)
      const a2 = parseMcpToolJson(a2Res)
      assert.equal(a2.ok, true)
      const cardA2Id = a2.createdId
      assert.equal(a2.placementDecision?.overlapPx2, 0)

      // Verify desk_inspect reports 2 cards and desk_audit_visual passes with 0 defects
      const inspectA1 = parseMcpToolJson(await mcp.callTool('egdesk', {
        action: 'desk_inspect',
        args: {},
        sessionToken,
      }))
      assert.equal(inspectA1.ok, true)
      assert.equal(inspectA1.live, true)
      assert.equal(inspectA1.cards.length, 2, `Board A desk_inspect must report 2 cards (got ${inspectA1.cards.length})`)
      const geomA1Before = inspectA1.cards.find(c => c.id === cardA1Id)?.geometry
      const geomA2Before = inspectA1.cards.find(c => c.id === cardA2Id)?.geometry
      assert.ok(geomA1Before && geomA2Before)
      assert.equal(rectOverlapAreaPx2(geomA1Before, geomA2Before), 0)

      const auditA1 = parseMcpToolJson(await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: { goal: '보드 A 초기 배치 검증', runDecisionAudit: false },
        sessionToken,
      }))
      assert.equal(
        auditA1.audit?.geometryAudit?.ok,
        true,
        `Board A initial desk_audit_visual must have 0 defects: ${JSON.stringify(auditA1.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(auditA1.audit?.geometryAudit?.defectCount, 0)

      // 2b. Save Board A with its exact region, close Board A, create NEW Board B,
      //     and switch to Board B via the real #egd-agenda-switcher UI!
      const switchToBoardB = await firefox.callChrome(async (idA1, idA2, g1, g2) => {
        const egd = window.__egdesk
        const pad = 24
        const titleH = 36
        const minX = Math.min(g1.x, g2.x)
        const minY = Math.min(g1.y, g2.y)
        const maxR = Math.max(g1.x + g1.width, g2.x + g2.width)
        const maxB = Math.max(g1.y + g1.height, g2.y + g2.height)
        const regionA = {
          x: minX - pad,
          y: minY - pad - titleH,
          width: (maxR - minX) + pad * 2,
          height: (maxB - minY) + pad * 2 + titleH,
        }

        const snapA = egd.agenda.create({
          title: 'Wave26 보드 A',
          memberIds: [idA1, idA2],
          region: regionA,
        })
        if (!snapA?.agenda?.id) throw new Error('Failed to save Board A snapshot')
        const boardAId = snapA.agenda.id
        const projAId = egd.state.boards.activeProjectionId
        if (!projAId) throw new Error('Board A projection was not bound in place')

        const closedA = await egd.boards.close(projAId, { force: true })
        if (!closedA) throw new Error('Failed to close Board A projection cleanly')

        const snapB = egd.agenda.create({
          title: 'Wave26 보드 B',
          memberIds: [],
        })
        if (!snapB?.agenda?.id) throw new Error('Failed to create Board B snapshot')
        const boardBId = snapB.agenda.id

        // Open real #egd-agenda-switcher popup and click Board B's row
        egd.agenda.toggleSwitcher()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const switcher = document.getElementById('egd-agenda-switcher')
        const rowB = switcher?.querySelector?.(`.egd-agenda-switch-row[data-board-id="${boardBId}"]`) || null
        const rowA = switcher?.querySelector?.(`.egd-agenda-switch-row[data-board-id="${boardAId}"]`) || null
        const switcherRowIds = switcher
          ? Array.from(switcher.querySelectorAll('.egd-agenda-switch-row')).map(el => el.dataset.boardId)
          : []
        if (rowB) {
          const clickTarget = rowB.querySelector('.egd-switcher-calm-row-open') || rowB
          clickTarget.click()
        } else {
          egd.agenda.switchTo(boardBId)
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        // Reset camera to unity on fresh empty Board B for deterministic prime-center placement check
        if (typeof egd.state.setCanvasViewportTarget === 'function') {
          egd.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        return {
          boardAId,
          boardBId,
          projBId: egd.state.boards.activeProjectionId,
          switcherHadBothRows: Boolean(rowA && rowB),
          switcherRowIds,
          railLabel: document.querySelector('#egd-desk-rail .egd-rail-agenda-name')?.textContent || '',
          liveCanvasCards: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
        }
      }, cardA1Id, cardA2Id, geomA1Before, geomA2Before)

      assert.equal(switchToBoardB.switcherHadBothRows, true, 'Real #egd-agenda-switcher must list both Board A and Board B')
      assert.equal(switchToBoardB.railLabel, 'Wave26 보드 B', 'Top rail label must reflect active Board B')
      assert.equal(switchToBoardB.liveCanvasCards, 0, 'Board B DOM must contain 0 cards from Board A')

      // 2c. Verify MCP desk_inspect on Board B reports 0 cards from Board A (100% board isolation!)
      const inspectBEmpty = parseMcpToolJson(await mcp.callTool('egdesk', {
        action: 'desk_inspect',
        args: {},
        sessionToken,
      }))
      assert.equal(inspectBEmpty.ok, true)
      assert.equal(inspectBEmpty.cards.length, 0, `Board B desk_inspect MUST report 0 cards from Board A (got ${JSON.stringify(inspectBEmpty.cards)})`)

      // Negative control: auditing Board A's unloaded card ID from Board B MUST fail cleanly (404 / ok: false)
      const crossBoardAuditRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: { cardId: cardA1Id, goal: '타 보드 카드 접근 차단 확인', runDecisionAudit: false },
        sessionToken,
      })
      const crossBoardAuditBody = parseMcpToolJson(crossBoardAuditRes)
      assert.equal(
        crossBoardAuditRes.isError === true || crossBoardAuditBody.ok === false,
        true,
        `Auditing Board A card ${cardA1Id} from Board B MUST be rejected (got ${JSON.stringify(crossBoardAuditBody)})`,
      )

      // 2d. Spawn 2 NEW widgets on Board B via desk_annotate(placementIntent) (`diagram` + `timeline`)
      const b1Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: BOARD_B_DIAGRAM_SPEC,
          placementIntent: { relation: 'auto', topic: '보드 B 흐름도' },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(b1Res.isError, true, `Board B diagram failed: ${b1Res.content?.[0]?.text}`)
      const b1 = parseMcpToolJson(b1Res)
      assert.equal(b1.ok, true)
      const cardB1Id = b1.createdId
      assert.equal(b1.placementDecision?.overlapPx2, 0)
      assert.equal(
        b1.placementDecision?.strategy,
        'empty-board-center',
        `Board B first widget MUST use empty-board-center (not deflected by Board A! got strategy=${b1.placementDecision?.strategy})`,
      )

      const b2Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: BOARD_B_TIMELINE_SPEC,
          placementIntent: {
            anchorIds: [cardB1Id],
            relation: 'explain-anchor',
            topic: '보드 B 전환 타임라인',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(b2Res.isError, true, `Board B timeline failed: ${b2Res.content?.[0]?.text}`)
      const b2 = parseMcpToolJson(b2Res)
      assert.equal(b2.ok, true)
      const cardB2Id = b2.createdId
      assert.equal(b2.placementDecision?.overlapPx2, 0)

      const inspectBFilled = parseMcpToolJson(await mcp.callTool('egdesk', {
        action: 'desk_inspect',
        args: {},
        sessionToken,
      }))
      assert.equal(inspectBFilled.cards.length, 2)
      assert.ok(inspectBFilled.cards.every(c => c.id !== cardA1Id && c.id !== cardA2Id), 'Board B must contain zero Board A card IDs')
      const geomB1 = inspectBFilled.cards.find(c => c.id === cardB1Id)?.geometry
      const geomB2 = inspectBFilled.cards.find(c => c.id === cardB2Id)?.geometry
      assert.ok(geomB1 && geomB2)
      assert.equal(rectOverlapAreaPx2(geomB1, geomB2), 0, 'Board B widgets must have 0px² overlap')

      // Prove Board B placement solver was NOT blocked/distorted by Board A's coordinates:
      // B1 occupies the exact prime empty-board center footprint that Board A's A1 previously occupied!
      const primeFootprintOverlap = rectOverlapAreaPx2(geomB1, geomA1Before)
      assert.ok(
        primeFootprintOverlap > 0,
        `Board B widget 1 should occupy prime safe viewport center freely without deflection by Board A `
        + `(geomA1=${JSON.stringify(geomA1Before)}, geomB1=${JSON.stringify(geomB1)})`,
      )

      const auditB = parseMcpToolJson(await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: { goal: '보드 B 신규 위젯 배치 검증', runDecisionAudit: false },
        sessionToken,
      }))
      assert.equal(
        auditB.audit?.geometryAudit?.ok,
        true,
        `Board B desk_audit_visual must have 0 defects: ${JSON.stringify(auditB.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(auditB.audit?.geometryAudit?.defectCount, 0)

      // 2e. Save Board B, close Board B, switch back to Board A via real #egd-agenda-switcher UI,
      //     and verify Board A's original 2 widgets are intact with EXACT geometry & 0 audit defects!
      const switchBackToA = await firefox.callChrome(async (boardAId, boardBId, idB1, idB2, gb1, gb2) => {
        const egd = window.__egdesk
        const pad = 24
        const titleH = 36
        const minX = Math.min(gb1.x, gb2.x)
        const minY = Math.min(gb1.y, gb2.y)
        const maxR = Math.max(gb1.x + gb1.width, gb2.x + gb2.width)
        const maxB = Math.max(gb1.y + gb1.height, gb2.y + gb2.height)
        const regionB = {
          x: minX - pad,
          y: minY - pad - titleH,
          width: (maxR - minX) + pad * 2,
          height: (maxB - minY) + pad * 2 + titleH,
        }

        const savedB = egd.agenda.create({
          agendaId: boardBId,
          title: 'Wave26 보드 B',
          memberIds: [idB1, idB2],
          region: regionB,
        })
        if (!savedB?.agenda?.id) throw new Error('Failed to save Board B members')
        const projBId = egd.state.boards.activeProjectionId
        const closedB = await egd.boards.close(projBId, { force: true })
        if (!closedB) throw new Error('Failed to close Board B projection')

        // Reset camera to unity before reopening Board A so viewport matches original Board A view
        if (typeof egd.state.setCanvasViewportTarget === 'function') {
          egd.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        }

        // Open real #egd-agenda-switcher and click Board A's row
        egd.agenda.toggleSwitcher()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const switcher = document.getElementById('egd-agenda-switcher')
        const rowA = switcher?.querySelector?.(`.egd-agenda-switch-row[data-board-id="${boardAId}"]`) || null
        if (rowA) {
          const clickTarget = rowA.querySelector('.egd-switcher-calm-row-open') || rowA
          clickTarget.click()
        } else {
          egd.agenda.switchTo(boardAId)
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        try { egd.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const restoredProj = egd.state.boards.projections[egd.state.boards.activeProjectionId] || null
        return {
          clickedRowA: Boolean(rowA),
          railLabel: document.querySelector('#egd-desk-rail .egd-rail-agenda-name')?.textContent || '',
          restoredBoardId: restoredProj?.boardId || null,
          restoredOffset: restoredProj?.offset || null,
          uncaughtErrors: window.__w26UncaughtErrors || [],
        }
      }, switchToBoardB.boardAId, switchToBoardB.boardBId, cardB1Id, cardB2Id, geomB1, geomB2)

      assert.equal(switchBackToA.clickedRowA, true, 'Must switch back to Board A via real #egd-agenda-switcher row')
      assert.equal(switchBackToA.railLabel, 'Wave26 보드 A')
      assert.equal(switchBackToA.restoredBoardId, switchToBoardB.boardAId)
      assert.deepEqual(switchBackToA.uncaughtErrors, [], 'Test 2 must have 0 uncaught chrome errors')

      const inspectAAfter = parseMcpToolJson(await mcp.callTool('egdesk', {
        action: 'desk_inspect',
        args: {},
        sessionToken,
      }))
      assert.equal(inspectAAfter.ok, true)
      assert.equal(inspectAAfter.cards.length, 2, `Restored Board A must have exactly 2 cards (got ${inspectAAfter.cards.length})`)

      // Reopened board projections assign fresh collision-free view IDs (`egd-board-N-member-i`)
      // while preserving `dataset.memberId === originalSourceId`, exact widgetType, title, and geometry.
      const restoredMemberMap = await firefox.callChrome(() => {
        const out = {}
        for (const el of document.querySelectorAll('#egd-canvas-layer > .egd-widget-card')) {
          out[el.dataset.memberId || el.id] = {
            liveId: el.id,
            memberId: el.dataset.memberId || null,
            boardId: el.dataset.boardId || null,
            widgetType: el.dataset.widgetType || null,
            title: el.querySelector('.egd-widget-card-title')?.textContent || '',
          }
        }
        return out
      })
      const restoredMetaA1 = restoredMemberMap[cardA1Id]
      const restoredMetaA2 = restoredMemberMap[cardA2Id]
      assert.ok(
        restoredMetaA1 && restoredMetaA2,
        `Restored Board A must preserve original memberIds ${cardA1Id}, ${cardA2Id} (got ${JSON.stringify(restoredMemberMap)})`,
      )
      const restoredA1 = inspectAAfter.cards.find(c => c.id === restoredMetaA1.liveId)
      const restoredA2 = inspectAAfter.cards.find(c => c.id === restoredMetaA2.liveId)
      assert.ok(restoredA1 && restoredA2)
      assert.equal(restoredA1.widgetType, 'chart')
      assert.equal(restoredA2.widgetType, 'compare')
      assert.equal(restoredA1.title, BOARD_A_BAR_SPEC.title)
      assert.equal(restoredA2.title, BOARD_A_COMPARE_TABLE_SPEC.title)
      assert.deepEqual(
        restoredA1.geometry,
        geomA1Before,
        `Board A widget 1 geometry must match exact original geometry (before=${JSON.stringify(geomA1Before)}, after=${JSON.stringify(restoredA1.geometry)})`,
      )
      assert.deepEqual(
        restoredA2.geometry,
        geomA2Before,
        `Board A widget 2 geometry must match exact original geometry (before=${JSON.stringify(geomA2Before)}, after=${JSON.stringify(restoredA2.geometry)})`,
      )

      const auditAAfter = parseMcpToolJson(await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: { goal: '보드 A 복귀 후 시각 무결성 감사', runDecisionAudit: false },
        sessionToken,
      }))
      assert.equal(
        auditAAfter.audit?.geometryAudit?.ok,
        true,
        `Restored Board A desk_audit_visual must have 0 defects: ${JSON.stringify(auditAAfter.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(auditAAfter.audit?.geometryAudit?.defectCount, 0)

      console.log(
        `[Wave 26 Test 2] PASS — Board A (${cardA1Id}, ${cardA2Id}) <-> Board B (${cardB1Id}, ${cardB2Id}) `
        + `primeOverlap=${primeFootprintOverlap}px² restoredExactGeom=true auditDefects=0`,
      )
    } finally {
      await stack.teardown()
    }
  },
)

// ============================================================================
// TEST 3: Real Firefox 15-Round Rapid Create -> In-Place Update -> Audit
//         -> Atomic Undo -> Redo Endurance & DOM/RSS Leak Audit
// ============================================================================

test(
  'Wave 26 Test 3: Real Firefox 15-Round Rapid Create -> In-Place Update -> desk_audit_visual -> Atomic Undo -> Redo Endurance & DOM/RSS Leak Audit',
  { timeout: 180000 },
  async () => {
    const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: true })
    const { bridge, firefox, mcp, ontologyBinding, sessionToken } = stack

    const ROUNDS = 15
    const roundLatenciesMs = []
    const domSnapshots = {}
    const rssSnapshots = {}

    try {
      const sampleMetrics = async (label) => {
        const dom = await firefox.callChrome(async () => {
          try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
          return {
            domNodes: document.querySelectorAll('*').length,
            canvasCards: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
            widgetCards: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
            chromeBars: document.querySelectorAll('#egd-card-chrome-layer > .egd-card-chrome-item, #egd-card-chrome-layer .egd-card-chrome-bar').length,
            uncaughtErrors: (window.__w26UncaughtErrors || []).length,
          }
        })
        const bridgeRssKb = readProcessRssKb(bridge.pid)
        const firefoxRssKb = readProcessRssKb(firefox.pid)
        const runnerRssKb = Math.round(process.memoryUsage().rss / 1024)
        domSnapshots[label] = dom
        rssSnapshots[label] = { bridgeRssKb, firefoxRssKb, runnerRssKb }
        return { dom, bridgeRssKb, firefoxRssKb, runnerRssKb }
      }

      const baseline = await sampleMetrics('baseline')
      assert.equal(baseline.dom.canvasCards, 0, 'Endurance baseline must start with 0 canvas cards')

      for (let round = 1; round <= ROUNDS; round++) {
        const t0 = performance.now()
        const specV1 = buildEnduranceSpec(round, 1)
        const specV2 = buildEnduranceSpec(round, 2)
        const topic = `내구성-라운드-${round}`
        const createUndoGroup = `w26-r${round}-create`
        const updateUndoGroup = `w26-r${round}-update`

        // Step 1: Spawn widget (v1) via MCP desk_annotate
        const createRes = await mcp.callTool('egdesk', {
          action: 'desk_annotate',
          args: {
            kind: 'widget',
            spec: specV1,
            undoGroupId: createUndoGroup,
            placementIntent: { relation: 'auto', topic },
            autoAvoidOverlap: true,
          },
          sessionToken,
        })
        assert.notEqual(createRes.isError, true, `Round ${round} create failed: ${createRes.content?.[0]?.text}`)
        const created = parseMcpToolJson(createRes)
        assert.equal(created.ok, true)
        const cardId = created.createdId
        assert.ok(typeof cardId === 'string' && cardId.length > 0, `Round ${round} must return createdId`)

        // Step 2: Update widget in-place (v2) with explicit updateExistingCandidate + distinct undoGroupId
        const updateRes = await mcp.callTool('egdesk', {
          action: 'desk_annotate',
          args: {
            kind: 'widget',
            spec: specV2,
            undoGroupId: updateUndoGroup,
            placementIntent: {
              relation: 'update-existing',
              updateExistingCandidate: cardId,
              topic,
            },
            autoAvoidOverlap: true,
          },
          sessionToken,
        })
        assert.notEqual(updateRes.isError, true, `Round ${round} in-place update failed: ${updateRes.content?.[0]?.text}`)
        const updated = parseMcpToolJson(updateRes)
        assert.equal(updated.ok, true)
        assert.equal(updated.updatedExisting, true, `Round ${round} MUST update in-place`)
        assert.equal(updated.createdId, cardId, `Round ${round} in-place update MUST keep same cardId`)
        assert.equal(updated.placementDecision?.updateCardId, cardId, `Round ${round} must report placementDecision.updateCardId === ${cardId}`)
        assert.equal(updated.undoGroupId, updateUndoGroup)

        // Step 3: Live desk_audit_visual -> 0 defects
        const auditRes = await mcp.callTool('egdesk', {
          action: 'desk_audit_visual',
          args: {
            cardId,
            goal: `라운드 ${round} 갱신 위젯 시각 감사`,
            runDecisionAudit: false,
          },
          sessionToken,
        })
        assert.notEqual(auditRes.isError, true, `Round ${round} desk_audit_visual failed: ${auditRes.content?.[0]?.text}`)
        const audit = parseMcpToolJson(auditRes)
        assert.equal(
          audit.audit?.geometryAudit?.ok,
          true,
          `Round ${round} desk_audit_visual must have 0 defects: ${JSON.stringify(audit.audit?.geometryAudit?.defects)}`,
        )
        assert.equal(audit.audit?.geometryAudit?.defectCount, 0)

        // Step 4..6: Atomic Undo (v2 -> v1) -> Atomic Redo (v1 -> v2) -> Clean 2-step Undo teardown
        const undoRedoCheck = await firefox.callChrome(async (cid, expectedV1Title, expectedV2Title) => {
          const egd = window.__egdesk
          const readTitle = () => document.getElementById(cid)?.querySelector('.egd-widget-card-title')?.textContent || null

          const titleBeforeUndo = readTitle()
          const undo1Ok = egd.state.undoCanvasLayout()
          await new Promise(r => requestAnimationFrame(r))
          const titleAfterUndo1 = readTitle()

          const redoOk = egd.state.redoCanvasLayout()
          await new Promise(r => requestAnimationFrame(r))
          const titleAfterRedo = readTitle()

          // Cleanly undo back through update + create so card is removed via atomic undo group
          const undo2Ok = egd.state.undoCanvasLayout()
          const undo3Ok = egd.state.undoCanvasLayout()
          try { egd.state.cardChromeLayer?.syncNow?.() } catch {}
          await new Promise(r => requestAnimationFrame(r))

          return {
            titleBeforeUndo,
            undo1Ok,
            titleAfterUndo1,
            redoOk,
            titleAfterRedo,
            undo2Ok,
            undo3Ok,
            cardStillExists: Boolean(document.getElementById(cid)),
            remainingWidgets: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
            remainingChromeBars: document.querySelectorAll('#egd-card-chrome-layer > .egd-card-chrome-item, #egd-card-chrome-layer .egd-card-chrome-bar').length,
            expectedV1Title,
            expectedV2Title,
          }
        }, cardId, specV1.title, specV2.title)

        assert.equal(undoRedoCheck.titleBeforeUndo, specV2.title, `Round ${round} must render v2 title before Undo`)
        assert.equal(undoRedoCheck.undo1Ok, true, `Round ${round} Undo (v2 -> v1) must succeed`)
        assert.equal(undoRedoCheck.titleAfterUndo1, specV1.title, `Round ${round} Undo MUST revert cleanly to v1 title`)
        assert.equal(undoRedoCheck.redoOk, true, `Round ${round} Redo (v1 -> v2) must succeed`)
        assert.equal(undoRedoCheck.titleAfterRedo, specV2.title, `Round ${round} Redo MUST restore v2 title`)
        assert.equal(undoRedoCheck.undo2Ok, true, `Round ${round} teardown Undo #1 must succeed`)
        assert.equal(undoRedoCheck.undo3Ok, true, `Round ${round} teardown Undo #2 (card remove) must succeed`)
        assert.equal(undoRedoCheck.cardStillExists, false, `Round ${round} card must be cleanly removed after 2-step Undo`)
        assert.equal(undoRedoCheck.remainingWidgets, 0, `Round ${round} must leave 0 widget cards on canvas`)
        assert.equal(undoRedoCheck.remainingChromeBars, 0, `Round ${round} must leave 0 orphan chrome bars in #egd-card-chrome-layer`)

        if (round === 8) {
          // Mid-endurance negative control: invalid widget payload must fail cleanly with 0 leaked DOM nodes / 0 undo corruption
          const badAnnotateRes = await mcp.callTool('egdesk', {
            action: 'desk_annotate',
            args: {
              kind: 'widget',
              spec: { widgetType: 'chart', variant: 'bar', title: '빈 차트 거부 확인', items: [] },
              placementIntent: { relation: 'auto' },
            },
            sessionToken,
          })
          const badBody = parseMcpToolJson(badAnnotateRes)
          assert.equal(badAnnotateRes.isError === true || badBody.ok === false, true, 'Invalid empty bar chart must be rejected mid-endurance')
        }

        const roundMs = Math.round((performance.now() - t0) * 100) / 100
        roundLatenciesMs.push(roundMs)

        if (round === 1 || round === 5 || round === 10 || round === 15) {
          await sampleMetrics(`round${round}`)
        }
      }

      const finalErrors = await firefox.callChrome(() => window.__w26UncaughtErrors || [])
      assert.deepEqual(finalErrors, [], `Test 3 must have 0 uncaught page/chrome console errors (got ${JSON.stringify(finalErrors)})`)

      const r1Dom = domSnapshots.round1.domNodes
      const r5Dom = domSnapshots.round5.domNodes
      const r10Dom = domSnapshots.round10.domNodes
      const r15Dom = domSnapshots.round15.domNodes
      const steadyDelta = r15Dom - r1Dom
      const lateDelta = r15Dom - r5Dom
      const totalDeltaFromBaseline = r15Dom - baseline.dom.domNodes

      const p50Ms = percentile(roundLatenciesMs, 50)
      const p95Ms = percentile(roundLatenciesMs, 95)
      const maxMs = Math.max(...roundLatenciesMs)

      const bridgeRssBaseKb = rssSnapshots.baseline.bridgeRssKb
      const bridgeRssFinalKb = rssSnapshots.round15.bridgeRssKb
      const bridgeRssDeltaMb = (bridgeRssBaseKb && bridgeRssFinalKb)
        ? Math.round(((bridgeRssFinalKb - bridgeRssBaseKb) / 1024) * 100) / 100
        : null

      const ffRssBaseKb = rssSnapshots.baseline.firefoxRssKb
      const ffRssFinalKb = rssSnapshots.round15.firefoxRssKb
      const ffRssDeltaMb = (ffRssBaseKb && ffRssFinalKb)
        ? Math.round(((ffRssFinalKb - ffRssBaseKb) / 1024) * 100) / 100
        : null

      // Assert bounded DOM node delta (zero monotonic per-round leak!)
      assert.ok(
        Math.abs(steadyDelta) <= 20,
        `DOM node leak detected across 15 endurance rounds! baseline=${baseline.dom.domNodes}, R1=${r1Dom}, R5=${r5Dom}, R10=${r10Dom}, R15=${r15Dom} (R15-R1=${steadyDelta})`,
      )
      assert.ok(
        Math.abs(lateDelta) <= 12,
        `Monotonic late-round DOM growth detected! R5=${r5Dom}, R10=${r10Dom}, R15=${r15Dom} (R15-R5=${lateDelta})`,
      )
      assert.equal(domSnapshots.round15.chromeBars, 0, 'Round 15 must leave 0 orphan Layer-2 chrome bars')

      // Assert latency p95 well under threshold
      assert.ok(
        p95Ms < 3500,
        `Endurance p95 round latency (${p95Ms}ms) exceeded 3500ms budget (all=${JSON.stringify(roundLatenciesMs)})`,
      )

      // Assert bounded Bridge RSS growth
      if (bridgeRssDeltaMb !== null) {
        assert.ok(
          bridgeRssDeltaMb < 80,
          `Bridge RSS grew excessively across 15 rounds: +${bridgeRssDeltaMb}MB (base=${bridgeRssBaseKb}KB, R15=${bridgeRssFinalKb}KB)`,
        )
      }

      console.log(
        `[Wave 26 Test 3] PASS — 15 rounds | DOM nodes: base=${baseline.dom.domNodes} R1=${r1Dom} R5=${r5Dom} R10=${r10Dom} R15=${r15Dom} `
        + `(R15-R1=${steadyDelta}, R15-base=${totalDeltaFromBaseline}) | latency: p50=${p50Ms}ms p95=${p95Ms}ms max=${maxMs}ms | `
        + `bridgeRSS: base=${bridgeRssBaseKb}KB R1=${rssSnapshots.round1.bridgeRssKb}KB R5=${rssSnapshots.round5.bridgeRssKb}KB `
        + `R10=${rssSnapshots.round10.bridgeRssKb}KB R15=${bridgeRssFinalKb}KB (delta=${bridgeRssDeltaMb}MB) | `
        + `firefoxRSS: base=${ffRssBaseKb}KB R15=${ffRssFinalKb}KB (delta=${ffRssDeltaMb}MB) | uncaughtErrors=0`,
      )
    } finally {
      await stack.teardown()
    }
  },
)
