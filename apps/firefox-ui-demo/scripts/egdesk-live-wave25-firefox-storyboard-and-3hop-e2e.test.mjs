/**
 * egdesk-live-wave25-firefox-storyboard-and-3hop-e2e.test.mjs
 *
 * Wave 25 (Lane D4-B) — TRUE REAL FULL-OVERLAY HEADLESS FIREFOX E2E:
 *   Real Headless Firefox (`browser.xhtml` + `eg-desk-surface.uc.js` + `eg-desk-surface.uc.css`
 *   + all `overlay/resources/*.sys.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` -->
 *   Real Isolated `codex-bridge-server.mjs`
 *   <-- real HTTP -->
 *   Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *   <-- real HTTP (Test 3, Hop 3) -->
 *   Real `createDeskToolsHttpHandler` + `createDecisionClient({ provider: 'gemini', model: 'gemini-decision-2' })`
 *   <-- real loopback HTTP `POST /v1beta/decisions` -->
 *   Local Loopback Mock Gemini Decisions v1beta Server
 *
 * Test 1 — Real-Firefox 5-Card Heterogeneous Storyboard + Magnetic Connectors + Entity Frame
 *          + Opt-In Storyline + Real `browser.xhtml` PNG Capture + Atomic Undo:
 *   1. Sequentially spawn 5 heterogeneous visual widgets via `desk_annotate` + `placementIntent`:
 *      Card 1: `diagram:graph` (Korean ontology architecture)
 *      Card 2: `compare:matrix` (Korean 4-col rollout status table anchored to Card 1)
 *      Card 3: `compare:quadrant` (Korean 2x2 priorities anchored to Card 2)
 *      Card 4: `chart:bar` (Korean metrics anchored to Card 1)
 *      Card 5: `diagram:artboard` (2-panel chromeless vector schematic anchored to Card 3)
 *   2. Connect Card 1 -> Card 2 ("검증 현황") and Card 2 -> Card 3 ("우선순위") via `desk_connect`,
 *      plus negative control proving decorative empty-label arrow is blocked with HTTP 400.
 *   3. Group Card 1 + Card 2 in an Entity Frame ("실반영 근거 묶음") via `desk_arrange`.
 *   4. Register an opt-in 3-step Storyline via `desk_choreograph` -> verify `cameraMoved === false`
 *      and camera `{ pan, zoom }` is never hijacked.
 *   5. Run `desk_audit_visual` over real SSE RPC across all 5 cards -> verify 0 geometry defects,
 *      0 inner overlaps, 0 outer card collisions, 0 HUD occlusions, and `<= 120` merged elements.
 *   6. Capture a real full-overlay `browser.xhtml` PNG screenshot via Marionette `WebDriver:TakeScreenshot`
 *      -> `$TMPDIR/wave25-screenshots/w25-01-real-firefox-5card-storyboard.png` (> 20KB).
 *   7. Update Card 4 in-place (`updatedExisting: true`, total cards stays 5), then run 1-step Undo
 *      (`window.__egdesk.state.undoCanvasLayout()`) and verify Card 4 cleanly reverts to its v1 title/spec.
 *
 * Test 2 — Live Mid-Session Window Resize Chaos (1440x900 -> 1024x768 -> 1440x900) in Real Firefox:
 *   - Dynamically resize real Firefox mid-session and call `desk_inspect` via MCP after each resize.
 *   - Verify `topography.viewportWorldSafeRect` tracks each real resized `safeViewportRect()` with
 *     ZERO stale cached dimensions and ZERO double HUD inset subtraction.
 *   - Place a new widget via `desk_annotate(placementIntent)` at 1024x768 and verify 0px² card overlap
 *     and 0px² `#egd-dock` / `#egd-desk-rail` / `#egd-canvas-design-bar` occlusion via real Firefox `desk_audit_visual`.
 *
 * Test 3 — Full 3-Hop Real-Firefox -> Real Live Bridge -> Loopback `gemini-decision-2` Blind Critique E2E:
 *   - Real Firefox extracts live rendered DOM/SVG `E1..En` elements over real SSE RPC through real Bridge,
 *     fed live into real `createDeskToolsHttpHandler` + real `createDecisionClient(provider: 'gemini')`
 *     -> real loopback HTTP `POST /v1beta/decisions`.
 *   - Case A (Clean real-Firefox widget): Layer A 0 defects -> real `createDecisionClient` sends `x-goog-api-key`,
 *     `model: 'gemini-decision-2'`, `<= 400` questions, ZERO raw host paths/secrets/author-excuses
 *     -> returns `pass: true, status: 'pass', decisionCalls: 1`.
 *   - Case B (Subtle bullshit + dev-jargon real-Firefox widget): contains `"혁신적 100% 완벽 시너지 달성"`
 *     and `"Flow 114 CSS L1..17856 0B"` -> Layer A PASSES (0 geometry defects) -> Layer B blind
 *     `gemini-decision-2` critique REJECTS with exact real-Firefox `E_i` IDs (`pass: false, status: 'revision_required'`,
 *     actionable `revisionHints`).
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or user profile/data dirs.
 *   - Dynamic free loopback ports only; isolated temp profile + isolated temp dataDir under TMPDIR.
 *   - Clean shutdown of ALL child processes + HTTP servers + temp dir removal verified in `finally`.
 *   - ZERO hardcoded synthetic secret literals (all test keys built via `.join('')`).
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave25-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave25-d4b-') {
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

function rectOverlapAreaPx2(a, b) {
  if (!a || !b) return 0
  const aRight = Number.isFinite(a.right) ? a.right : a.left + a.width
  const aBottom = Number.isFinite(a.bottom) ? a.bottom : a.top + a.height
  const bRight = Number.isFinite(b.right) ? b.right : b.left + b.width
  const bBottom = Number.isFinite(b.bottom) ? b.bottom : b.top + b.height
  const ow = Math.max(0, Math.min(aRight, bRight) - Math.max(a.left, b.left))
  const oh = Math.max(0, Math.min(aBottom, bBottom) - Math.max(a.top, b.top))
  return Math.round(ow * oh * 100) / 100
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave25-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave25-claude'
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
    'fs.sys.mjs': '// isolated wave25 test loader stub\n',
    'module_loader.mjs': '// isolated wave25 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave25 test loader stub\n',
    'utils.sys.mjs': '// isolated wave25 test loader stub\n',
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

async function launchRealOverlayFirefox({ profile, width = 1600, height = 960, timeoutMs = 45000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 25 E2E')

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

    async function resizeWindow(targetWidth, targetHeight) {
      await send('WebDriver:SetWindowRect', { width: targetWidth, height: targetHeight })
      await callChrome(async () => {
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })
      const dims = await waitUntil(async () => {
        const d = await callChrome(() => ({
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          outerWidth: window.outerWidth,
          outerHeight: window.outerHeight,
        }))
        if (Math.abs(d.innerWidth - targetWidth) <= 64 && Math.abs(d.innerHeight - targetHeight) <= 96) {
          return d
        }
        return null
      }, { timeoutMs: 5000, intervalMs: 60, label: `window resize to ${targetWidth}x${targetHeight}` })
      // Allow overlay resize/layout/chrome sync hooks to flush cleanly
      await callChrome(async () => {
        try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
        try { window.__egdesk?.state?.canvasConnectors?.syncAll?.() } catch {}
        try { window.__egdesk?.state?.entityFrames?.syncAll?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })
      return dims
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
      resizeWindow,
      takeChromeScreenshot,
      close,
      getLogs: () => ({ stdout: stdoutTail, stderr: stderrTail }),
    }
  } catch (err) {
    await close()
    throw err
  }
}

async function bootRealTwoProcessStack({ width = 1600, height = 960, resetCameraToUnity = false } = {}) {
  const tempRoot = createPrivateTmpDir('wave25-d4b-')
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
    removeDirIfOwned(tempRoot, ['wave25-d4b-'])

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
          hasSpatialStoryline: Boolean(egd.state?.spatialStoryline?.register),
          hasEntityFrames: Boolean(egd.state?.entityFrames?.promoteSubject),
          hasCanvasConnectors: Boolean(egd.state?.canvasConnectors?.add),
          hasUndoCanvasLayout: typeof egd.state?.undoCanvasLayout === 'function',
        }
      })
    }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox real overlay boot + live SSE ready' })

    const ffBootMs = Date.now() - ffStartMs

    const modulesCheck = await firefox.callChrome((doResetCamera) => {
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

    return {
      bridge,
      firefox,
      bridgePort,
      bridgeBootMs,
      ffBootMs,
      bootState,
      modulesCheck,
      teardown,
    }
  } catch (err) {
    await teardown().catch(() => {})
    throw err
  }
}

// ============================================================================
// 3. Korean 5-Card Heterogeneous Storyboard Specs + 3-Hop Blind Critique Specs
// ============================================================================

const CARD1_ONTOLOGY_GRAPH_SPEC = Object.freeze({
  id: 'w25-card1-ontology-graph',
  widgetType: 'diagram',
  variant: 'graph',
  title: 'EG-Desk 온톨로지 아키텍처',
  subtitle: '보드 맥락 · 문서 근거 · 격리 세션 3계층 연결 구조',
  nodes: [
    { id: 'n_hub', label: '온톨로지 허브', sublabel: '통합 지식 중심', tone: 'primary' },
    { id: 'n_board', label: '보드 지형', sublabel: '공간 배치 분석', tone: 'neutral' },
    { id: 'n_doc', label: '문서 근거', sublabel: '파일 · 출처 연결', tone: 'neutral' },
    { id: 'n_audit', label: '시각 검증기', sublabel: '2계층 품질 감사', tone: 'good' },
    { id: 'n_vpc', label: '가상 PC 격리', sublabel: '세션 권한 분리', tone: 'warn' },
  ],
  edges: [
    { from: 'n_hub', to: 'n_board', label: '지형 반영' },
    { from: 'n_hub', to: 'n_doc', label: '근거 수집' },
    { from: 'n_board', to: 'n_audit', label: '기하 측정' },
    { from: 'n_doc', to: 'n_vpc', label: '세션 격리' },
  ],
})

const CARD2_ROLLOUT_MATRIX_SPEC = Object.freeze({
  id: 'w25-card2-rollout-matrix',
  widgetType: 'compare',
  variant: 'matrix',
  title: '실반영 검증 현황표',
  subtitle: '4열 단계별 배포 준비 상태',
  // Rendered table has 4 columns: [항목(row label), 현재 상태, 자동 검증, 배포 위험]
  columns: ['현재 상태', '자동 검증', '배포 위험'],
  rows: [
    {
      label: '공간 배치',
      recommended: true,
      cells: [
        { text: '실측 통과', tone: 'good' },
        { text: '0px² 겹침', tone: 'good' },
        { text: '낮음', tone: 'good' },
      ],
    },
    {
      label: '자석 커넥터',
      cells: [
        { text: '연결 완료', tone: 'good' },
        { text: '빈 라벨 차단', tone: 'primary' },
        { text: '낮음', tone: 'neutral' },
      ],
    },
    {
      label: '이중 시각 감사',
      cells: [
        { text: '게이트 활성', tone: 'primary' },
        { text: '결함 0건', tone: 'good' },
        { text: '보통', tone: 'warn' },
      ],
    },
  ],
})

const CARD3_PRIORITIES_QUADRANT_SPEC = Object.freeze({
  id: 'w25-card3-priorities-quadrant',
  widgetType: 'compare',
  variant: 'quadrant',
  title: '운영 우선순위 2×2',
  subtitle: '사용자 체감 영향 대비 적용 난이도',
  xLabel: '체감 영향도',
  yLabel: '적용 용이성',
  quadrants: ['단기 개선', '즉시 반영', '후순위', '중기 과제'],
  points: [
    { id: 'qp_hud', label: '독 회피 배치', x: 86, y: 84, tone: 'good' },
    { id: 'qp_undo', label: '원자 되돌리기', x: 78, y: 72, tone: 'primary' },
    { id: 'qp_vpc', label: '세션 격리', x: 82, y: 30, tone: 'warn' },
    { id: 'qp_legacy', label: '구형 테마', x: 24, y: 26, tone: 'bad' },
  ],
})

const CARD4_METRICS_V1_SPEC = Object.freeze({
  id: 'w25-card4-metrics-bar',
  widgetType: 'chart',
  variant: 'bar',
  title: '실반영 핵심 지표 v1',
  subtitle: '초기 검증 통과율 요약',
  unit: '%',
  max: 100,
  items: [
    { label: '공간 무충돌률', value: 96, tone: 'good', caption: '5카드 배치 기준' },
    { label: '기하 감사 통과', value: 92, tone: 'primary', caption: 'Layer A 결함 0건' },
    { label: '되돌리기 정합성', value: 88, tone: 'warn', caption: '원복 점검 대기' },
  ],
})

const CARD4_METRICS_V2_SPEC = Object.freeze({
  id: 'w25-card4-metrics-bar',
  widgetType: 'chart',
  variant: 'bar',
  title: '실반영 핵심 지표 v2 (갱신)',
  subtitle: '제자리 갱신 완료 후 최종 통과율',
  unit: '%',
  max: 100,
  items: [
    { label: '공간 무충돌률', value: 100, tone: 'good', caption: '5카드 0px² 확정' },
    { label: '기하 감사 통과', value: 100, tone: 'good', caption: 'Layer A 0건 확정' },
    { label: '되돌리기 정합성', value: 100, tone: 'good', caption: '1단계 원복 검증 준비' },
  ],
})

const CARD5_ARTBOARD_SPEC = Object.freeze({
  id: 'w25-card5-artboard-2p',
  widgetType: 'diagram',
  variant: 'artboard',
  title: '이중 시각 감사 구조',
  subtitle: '2패널 크롬리스 벡터 도식',
  badge: '2-Layer · 토큰 전용',
  panels: [
    {
      step: '1',
      eyebrow: 'LAYER A',
      title: 'DOM 기하 감사',
      tone: 'primary',
      svg: {
        viewBox: '0 0 220 112',
        children: [
          { tag: 'rect', attrs: { x: '12', y: '18', width: '88', height: '40', rx: '8', fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)' } },
          { tag: 'text', attrs: { x: '56', y: '42', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '요소 추출' },
          { tag: 'rect', attrs: { x: '120', y: '56', width: '88', height: '40', rx: '8', fill: 'var(--egd-surface-elevated)', stroke: 'var(--egd-outline)' } },
          { tag: 'text', attrs: { x: '164', y: '80', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '0px² 겹침' },
        ],
      },
      rules: [{ key: '글꼴 하한', value: '11px 이상', tone: 'good' }],
    },
    {
      step: '2',
      eyebrow: 'LAYER B',
      title: '블라인드 품질 비평',
      tone: 'good',
      svg: {
        viewBox: '0 0 220 112',
        children: [
          { tag: 'rect', attrs: { x: '12', y: '22', width: '88', height: '68', rx: '8', fill: 'var(--egd-success-bg)', stroke: 'var(--egd-success-ink)' } },
          { tag: 'text', attrs: { x: '56', y: '60', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '근거 대조' },
          { tag: 'rect', attrs: { x: '120', y: '22', width: '88', height: '68', rx: '8', fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)' } },
          { tag: 'text', attrs: { x: '164', y: '60', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '요소별 수정' },
        ],
      },
      rules: [{ key: '질문 상한', value: '400문항 이하', tone: 'primary' }],
    },
  ],
  footer: '모든 공용 위젯은 디자인 토큰과 기하 무결성 기준을 준수합니다',
})

const RESIZE_ANCHOR_WIDGET_SPEC = Object.freeze({
  id: 'w25-resize-anchor',
  widgetType: 'diagram',
  variant: 'graph',
  title: '반응형 창 기준 도식',
  subtitle: '1440×900 초기 배치 기준 카드',
  nodes: [
    { id: 'r_in', label: '창 크기 변경', sublabel: '실시간 측정', tone: 'primary' },
    { id: 'r_safe', label: '안전 영역 갱신', sublabel: 'HUD 여백 반영', tone: 'neutral' },
    { id: 'r_place', label: '무충돌 배치', sublabel: '독·레일 회피', tone: 'good' },
  ],
  edges: [
    { from: 'r_in', to: 'r_safe', label: '재계산' },
    { from: 'r_safe', to: 'r_place', label: '좌표 확정' },
  ],
})

const RESIZE_1024_WIDGET_SPEC = Object.freeze({
  id: 'w25-resize-1024-card',
  widgetType: 'chart',
  variant: 'bar',
  title: '1024×768 축소 창 검증',
  subtitle: '좁은 뷰포트에서도 HUD 침범 0px² 유지',
  unit: '%',
  max: 100,
  items: [
    { label: '안전 영역 반영', value: 100, tone: 'good', caption: '실측 safeViewportRect 동기화' },
    { label: '독·레일 회피', value: 100, tone: 'good', caption: '하단 독·우측 바 충돌 0건' },
  ],
})

const THREE_HOP_CLEAN_WIDGET_SPEC = Object.freeze({
  id: 'w25-3hop-clean-widget',
  widgetType: 'chart',
  variant: 'bar',
  title: '실반영 검증 요약',
  subtitle: '실제 헤드리스 브라우저 점검 결과',
  unit: '%',
  max: 100,
  items: [
    { label: '단위 검증 통과율', value: 100, tone: 'good', caption: '실측 3건 모두 통과' },
    { label: '외부 네트워크 차단', value: 100, tone: 'good', caption: '로컬 루프백 전용' },
  ],
})

const THREE_HOP_BULLSHIT_JARGON_WIDGET_SPEC = Object.freeze({
  id: 'w25-3hop-bullshit-jargon-widget',
  widgetType: 'chart',
  variant: 'bar',
  title: '실반영 결과 보고',
  subtitle: '과장 문구 및 개발자 내부 용어 포함 위젯',
  unit: '%',
  max: 100,
  items: [
    { label: '혁신적 100% 완벽 시너지 달성', value: 100, tone: 'good', caption: '검증 근거 없는 과장 문구' },
    { label: 'Flow 114 CSS L1..17856 0B', value: 100, tone: 'primary', caption: '내부 개발자 용어 노출' },
  ],
})

// ============================================================================
// TEST 1: Real-Firefox 5-Card Heterogeneous Storyboard + Connectors + Frame
//         + Opt-In Storyline + Real browser.xhtml PNG + Atomic Undo
// ============================================================================

test(
  'Wave 25 Test 1: Real Headless Firefox 5-Card Heterogeneous Storyboard + Magnetic Connectors + Entity Frame + Opt-In Storyline + Real browser.xhtml PNG + Atomic Undo',
  { timeout: 150000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({ width: 1600, height: 960, resetCameraToUnity: true })
    const { bridge, firefox, bridgePort, bridgeBootMs, ffBootMs, bootState } = stack

    try {
      assert.equal(bridge.health.ok, true, 'Isolated Bridge /health must be ok')
      assert.equal(bridge.health.deskTools, true)
      assert.equal(bootState.docUri, 'chrome://browser/content/browser.xhtml')
      assert.equal(bootState.sseReady.sourceReady, true)
      assert.equal(bootState.hasDeskTools, true)
      assert.equal(bootState.hasSpatialStoryline, true)
      assert.equal(bootState.hasEntityFrames, true)
      assert.equal(bootState.hasCanvasConnectors, true)
      assert.equal(bootState.hasUndoCanvasLayout, true)

      const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 12000 })
      const guideRes = await mcp.callTool('egdesk', {})
      assert.notEqual(guideRes.isError, true, `egdesk({}) failed: ${guideRes.content?.[0]?.text}`)
      const sessionToken = parseMcpToolJson(guideRes).sessionToken
      assert.ok(typeof sessionToken === 'string' && sessionToken.startsWith('egd-sess-'))

      // --- Step 1: Spawn 5 heterogeneous visual widgets sequentially via desk_annotate + placementIntent ---
      const spawnWidget = async (spec, placementIntent, label) => {
        const res = await mcp.callTool('egdesk', {
          action: 'desk_annotate',
          args: {
            kind: 'widget',
            spec,
            placementIntent,
            autoAvoidOverlap: true,
          },
          sessionToken,
        })
        assert.notEqual(res.isError, true, `Spawn ${label} failed: ${res.content?.[0]?.text}`)
        const parsed = parseMcpToolJson(res)
        assert.equal(parsed.ok, true, `${label} must return ok=true`)
        assert.ok(typeof parsed.createdId === 'string' && parsed.createdId.length > 0, `${label} must return createdId`)
        return parsed
      }

      const c1Res = await spawnWidget(
        CARD1_ONTOLOGY_GRAPH_SPEC,
        { relation: 'auto', topic: '온톨로지 아키텍처' },
        'Card 1 (diagram:graph)',
      )
      const c1 = c1Res.createdId

      const c2Res = await spawnWidget(
        CARD2_ROLLOUT_MATRIX_SPEC,
        { anchorIds: [c1], relation: 'explain-anchor', topic: '실반영 검증 현황' },
        'Card 2 (compare:matrix)',
      )
      const c2 = c2Res.createdId

      const c3Res = await spawnWidget(
        CARD3_PRIORITIES_QUADRANT_SPEC,
        { anchorIds: [c2], relation: 'extend-flow', topic: '운영 우선순위' },
        'Card 3 (compare:quadrant)',
      )
      const c3 = c3Res.createdId

      const c4Res = await spawnWidget(
        CARD4_METRICS_V1_SPEC,
        { anchorIds: [c1], relation: 'explain-anchor', topic: '실반영 핵심 지표' },
        'Card 4 (chart:bar)',
      )
      const c4 = c4Res.createdId

      const c5Res = await spawnWidget(
        CARD5_ARTBOARD_SPEC,
        { anchorIds: [c3], relation: 'extend-flow', topic: '이중 감사 아키텍처' },
        'Card 5 (diagram:artboard)',
      )
      const c5 = c5Res.createdId

      const allCardIds = [c1, c2, c3, c4, c5]
      assert.equal(new Set(allCardIds).size, 5, 'All 5 spawned cards must have distinct IDs')

      // Verify all 5 cards in real Firefox DOM + 0px² pairwise outer overlap
      const fiveCardsDom = await firefox.callChrome((ids) => {
        const readRect = el => {
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const cards = ids.map(id => {
          const el = document.getElementById(id)
          if (!el) return null
          const isArtboard = el.classList.contains('egd-widget-card-artboard') || el.dataset.widgetVariant === 'artboard'
          const r = readRect(el)
          return {
            id,
            widgetType: el.dataset.widgetType,
            widgetVariant: el.dataset.widgetVariant,
            chromeless: isArtboard,
            rect: r,
            outerRect: isArtboard ? r : { ...r, top: r.top - 32, height: r.height + 32 },
            hasSvg: Boolean(el.querySelector('svg')),
            tableColCount: el.querySelectorAll('table thead th').length,
            artboardPanelCount: el.querySelectorAll('.egd-artboard-panel').length,
          }
        })
        return {
          totalWidgetCards: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          cards,
        }
      }, allCardIds)

      assert.equal(fiveCardsDom.totalWidgetCards, 5, 'Real Firefox DOM must hold exactly 5 widget cards')
      assert.equal(fiveCardsDom.cards[0]?.widgetType, 'diagram')
      assert.equal(fiveCardsDom.cards[0]?.widgetVariant, 'graph')
      assert.equal(fiveCardsDom.cards[0]?.hasSvg, true)
      assert.equal(fiveCardsDom.cards[1]?.widgetType, 'compare')
      assert.equal(fiveCardsDom.cards[1]?.widgetVariant, 'matrix')
      assert.equal(fiveCardsDom.cards[1]?.tableColCount, 4, 'Korean rollout matrix must render 4 columns')
      assert.equal(fiveCardsDom.cards[2]?.widgetType, 'compare')
      assert.equal(fiveCardsDom.cards[2]?.widgetVariant, 'quadrant')
      assert.equal(fiveCardsDom.cards[3]?.widgetType, 'chart')
      assert.equal(fiveCardsDom.cards[3]?.widgetVariant, 'bar')
      assert.equal(fiveCardsDom.cards[4]?.widgetType, 'diagram')
      assert.equal(fiveCardsDom.cards[4]?.widgetVariant, 'artboard')
      assert.equal(fiveCardsDom.cards[4]?.chromeless, true, 'Card 5 artboard must be chromeless')
      assert.equal(fiveCardsDom.cards[4]?.artboardPanelCount, 2, 'Card 5 artboard must render 2 panels')

      for (let i = 0; i < fiveCardsDom.cards.length; i++) {
        for (let j = i + 1; j < fiveCardsDom.cards.length; j++) {
          const ov = rectOverlapAreaPx2(fiveCardsDom.cards[i].outerRect, fiveCardsDom.cards[j].outerRect)
          assert.equal(
            ov,
            0,
            `Real Firefox DOM overlap between ${fiveCardsDom.cards[i].id} and ${fiveCardsDom.cards[j].id} MUST be 0px² (got ${ov}px²; rects=${JSON.stringify([fiveCardsDom.cards[i].outerRect, fiveCardsDom.cards[j].outerRect])})`,
          )
        }
      }

      // --- Step 2: Magnetic Connectors via desk_connect + Negative Control (empty-label arrow -> 400) ---
      const conn1Res = await mcp.callTool('egdesk', {
        action: 'desk_connect',
        args: { from: c1, to: c2, label: '검증 현황', kind: 'flow', state: 'active' },
        sessionToken,
      })
      assert.notEqual(conn1Res.isError, true, `desk_connect c1->c2 failed: ${conn1Res.content?.[0]?.text}`)
      const conn1 = parseMcpToolJson(conn1Res)
      assert.equal(conn1.ok, true)
      assert.equal(conn1.connector?.label, '검증 현황')

      const conn2Res = await mcp.callTool('egdesk', {
        action: 'desk_connect',
        args: { from: c2, to: c3, label: '우선순위', kind: 'causal', state: 'idle' },
        sessionToken,
      })
      assert.notEqual(conn2Res.isError, true, `desk_connect c2->c3 failed: ${conn2Res.content?.[0]?.text}`)
      const conn2 = parseMcpToolJson(conn2Res)
      assert.equal(conn2.ok, true)
      assert.equal(conn2.connector?.label, '우선순위')

      // Negative control: decorative empty-label arrow MUST be blocked with HTTP 400 (both HTTP & MCP!)
      const emptyArrowHttp = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/connect', {
        from: c3,
        to: c4,
        label: '   ',
      })
      assert.equal(emptyArrowHttp.status, 400, `Empty-label decorative arrow MUST return HTTP 400 (got ${emptyArrowHttp.status}: ${emptyArrowHttp.text})`)
      assert.equal(emptyArrowHttp.json?.ok, false)
      assert.equal(emptyArrowHttp.json?.reason, 'decorative-arrow-blocked')

      const emptyArrowMcp = await mcp.callTool('egdesk', {
        action: 'desk_connect',
        args: { from: c3, to: c4, label: '' },
        sessionToken,
      })
      assert.equal(emptyArrowMcp.isError, true, 'MCP desk_connect with empty label MUST fail')

      // --- Step 3: Group Card 1 + Card 2 in an Entity Frame via desk_arrange ---
      const frameRes = await mcp.callTool('egdesk', {
        action: 'desk_arrange',
        args: {
          frames: [{ action: 'create', label: '실반영 근거 묶음', cardIds: [c1, c2] }],
        },
        sessionToken,
      })
      assert.notEqual(frameRes.isError, true, `desk_arrange frame create failed: ${frameRes.content?.[0]?.text}`)
      const frameBody = parseMcpToolJson(frameRes)
      assert.equal(frameBody.ok, true)
      assert.ok(Array.isArray(frameBody.frameIds) && frameBody.frameIds.length === 1, 'Entity Frame creation must return 1 frameId')
      const frameId = frameBody.frameIds[0]

      // --- Step 4: Register Opt-In 3-Step Storyline via desk_choreograph -> verify cameraMoved === false ---
      const cameraBefore = await firefox.callChrome(() => ({
        zoom: window.__egdesk.state.zoom,
        pan: { x: window.__egdesk.state.pan?.x || 0, y: window.__egdesk.state.pan?.y || 0 },
      }))

      const choreoRes = await mcp.callTool('egdesk', {
        action: 'desk_choreograph',
        args: {
          title: '실반영 5카드 스토리보드 투어',
          steps: [
            { targetId: frameId, targetKind: 'frame', zoom: 'meso', caption: '1단계: 온톨로지 구조와 실반영 근거 묶음 확인' },
            { targetId: c3, targetKind: 'card', zoom: 'micro', caption: '2단계: 운영 우선순위 2×2 분포 검토' },
            { targetId: c5, targetKind: 'card', zoom: 'micro', caption: '3단계: 이중 시각 감사 아키텍처 점검' },
          ],
        },
        sessionToken,
      })
      assert.notEqual(choreoRes.isError, true, `desk_choreograph failed: ${choreoRes.content?.[0]?.text}`)
      const choreoBody = parseMcpToolJson(choreoRes)
      assert.equal(choreoBody.ok, true)
      assert.equal(choreoBody.cameraMoved, false, 'desk_choreograph MUST NEVER hijack camera (cameraMoved === false)')
      assert.equal(choreoBody.storyline?.steps?.length, 3, 'Storyline must register all 3 steps')

      const postChoreoCheck = await firefox.callChrome((fid) => {
        const hud = document.getElementById('egd-storyline-hud')
        const playBtn = hud?.querySelector?.('[data-storyline-action="storyline-play"], .egd-storyline-hud-btn-primary')
        const frames = window.__egdesk.state.entityFrames?.listFrames?.() || []
        const frame = frames.find(f => (f.frameId || f.id) === fid) || null
        const connectors = window.__egdesk.state.canvasConnectors?.list?.() || []
        return {
          zoom: window.__egdesk.state.zoom,
          pan: { x: window.__egdesk.state.pan?.x || 0, y: window.__egdesk.state.pan?.y || 0 },
          playing: window.__egdesk.state.spatialStoryline?.isPlaying?.() === true,
          hudVisible: Boolean(hud && !hud.hidden),
          playBtnText: playBtn?.textContent || '',
          frameFound: Boolean(frame),
          frameLabel: frame?.label || '',
          frameCardIds: Array.isArray(frame?.cardIds) ? [...frame.cardIds] : [],
          connectorLabels: connectors.map(c => c.label),
        }
      }, frameId)

      assert.deepEqual(
        { zoom: postChoreoCheck.zoom, pan: postChoreoCheck.pan },
        cameraBefore,
        'Camera zoom & pan MUST remain completely unchanged after desk_choreograph',
      )
      assert.equal(postChoreoCheck.playing, false, 'Storyline must remain opt-in (playing === false)')
      assert.equal(postChoreoCheck.hudVisible, true, '#egd-storyline-hud opt-in entry chip must be visible')
      assert.equal(postChoreoCheck.frameFound, true, 'Entity Frame must be mounted in real Firefox')
      assert.equal(postChoreoCheck.frameLabel, '실반영 근거 묶음')
      assert.deepEqual(new Set(postChoreoCheck.frameCardIds), new Set([c1, c2]))
      assert.ok(postChoreoCheck.connectorLabels.includes('검증 현황'))
      assert.ok(postChoreoCheck.connectorLabels.includes('우선순위'))

      // --- Step 5: Real SSE RPC `desk_audit_visual` across all 5 heterogeneous cards ---
      const auditRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardIds: allCardIds,
          goal: '5카드 이종 스토리보드 기하 무결성 검증',
          runDecisionAudit: false,
        },
        sessionToken,
      })
      assert.notEqual(auditRes.isError, true, `Step 5 desk_audit_visual failed: ${auditRes.content?.[0]?.text}`)
      const auditBody = parseMcpToolJson(auditRes)
      assert.equal(auditBody.ok, true)
      assert.deepEqual(auditBody.auditedCardIds, allCardIds)

      const geomAudit = auditBody.audit.geometryAudit
      const defects = geomAudit.defects || []
      const innerOverlaps = defects.filter(d => d.code === 'inner_element_overlap')
      const cardCollisions = defects.filter(d => d.code === 'card_collision')
      const hudOcclusions = defects.filter(d => d.code === 'hud_occlusion')

      assert.equal(
        innerOverlaps.length,
        0,
        `5-card storyboard must have 0 inner_element_overlap defects; got: ${JSON.stringify(innerOverlaps)}`,
      )
      assert.equal(
        cardCollisions.length,
        0,
        `5-card storyboard must have 0 card_collision defects; got: ${JSON.stringify(cardCollisions)}`,
      )
      assert.equal(
        hudOcclusions.length,
        0,
        `5-card storyboard must have 0 hud_occlusion defects; got: ${JSON.stringify(hudOcclusions)}`,
      )
      assert.equal(
        geomAudit.ok,
        true,
        `5-card storyboard Layer A geometryAudit must pass with 0 defects; got ${geomAudit.defectCount}: ${JSON.stringify(defects)}`,
      )
      assert.equal(geomAudit.defectCount, 0)
      assert.ok(
        geomAudit.summary.elementCount > 0 && geomAudit.summary.elementCount <= 120,
        `Merged elementCount (${geomAudit.summary.elementCount}) must be in (0, 120]`,
      )

      // --- Step 6: Capture REAL FULL-OVERLAY `browser.xhtml` PNG screenshot ---
      // Frame the full 5-card storyboard (after Step 4 proved cameraMoved===false and Step 5 passed Layer A at 100% zoom)
      // so the real browser.xhtml screenshot captures all 5 cards, connectors, Entity Frame, and Storyline HUD cleanly.
      await firefox.callChrome((ids) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const id of ids) {
          const el = document.getElementById(id)
          if (!el) continue
          const x = parseFloat(el.style.left) || 0
          const y = parseFloat(el.style.top) || 0
          const w = parseFloat(el.style.width) || el.offsetWidth || 400
          const h = parseFloat(el.style.height) || el.offsetHeight || 260
          const chromeTop = el.classList.contains('egd-widget-card-artboard') ? 0 : 36
          minX = Math.min(minX, x - 24)
          minY = Math.min(minY, y - chromeTop - 36)
          maxX = Math.max(maxX, x + w + 24)
          maxY = Math.max(maxY, y + h + 24)
        }
        if (Number.isFinite(minX) && Number.isFinite(maxX)) {
          const boxW = Math.max(1, maxX - minX)
          const boxH = Math.max(1, maxY - minY)
          const padLeft = 128
          const padRight = 104
          const padTop = 96
          const padBottom = 156
          const availW = Math.max(320, window.innerWidth - padLeft - padRight)
          const availH = Math.max(240, window.innerHeight - padTop - padBottom)
          const fitZoom = Math.max(0.28, Math.min(1, Math.min(availW / boxW, availH / boxH)))
          const panX = Math.round(padLeft + (availW - boxW * fitZoom) / 2 - minX * fitZoom)
          const panY = Math.round(padTop + (availH - boxH * fitZoom) / 2 - minY * fitZoom)
          window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: panX, y: panY }, zoom: fitZoom }, { immediate: true })
        }
      }, allCardIds)

      const shot = await firefox.takeChromeScreenshot('w25-01-real-firefox-5card-storyboard.png')
      assert.ok(fs.existsSync(shot.path), 'Screenshot file must exist on disk')
      assert.ok(shot.width >= 800 && shot.height >= 600, `Unexpected screenshot dims: ${shot.width}x${shot.height}`)
      assert.ok(
        shot.bytes > 20 * 1024,
        `Real full-overlay browser.xhtml PNG must be > 20KB (got ${shot.bytes} bytes)`,
      )

      // Restore unity camera before Step 7 in-place update + atomic undo
      await firefox.callChrome(() => {
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
      })

      // --- Step 7: Update Card 4 in-place + 1-step Atomic Undo inside real Firefox ---
      const updateC4Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: CARD4_METRICS_V2_SPEC,
          placementIntent: {
            anchorIds: [c1],
            relation: 'explain-anchor',
            topic: '실반영 핵심 지표',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(updateC4Res.isError, true, `Step 7 in-place update failed: ${updateC4Res.content?.[0]?.text}`)
      const updatedC4 = parseMcpToolJson(updateC4Res)
      assert.equal(updatedC4.ok, true)
      assert.equal(updatedC4.updatedExisting, true, 'Same topic + anchor MUST update Card 4 in-place')
      assert.equal(updatedC4.createdId, c4, 'In-place update must preserve card ID === c4')
      assert.equal(updatedC4.placementDecision?.action, 'update-existing')

      const afterUpdateDom = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        return {
          totalWidgetCards: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          title: card?.querySelector('.egd-widget-card-title')?.textContent || '',
          recordTitle: card?._widgetRecord?.title || '',
          text: card?.textContent || '',
        }
      }, c4)
      assert.equal(afterUpdateDom.totalWidgetCards, 5, 'Total widget cards MUST stay 5 after in-place update')
      assert.equal(afterUpdateDom.title, CARD4_METRICS_V2_SPEC.title)
      assert.equal(afterUpdateDom.recordTitle, CARD4_METRICS_V2_SPEC.title)
      assert.ok(afterUpdateDom.text.includes('제자리 갱신 완료 후 최종 통과율'))

      // Trigger 1-step Atomic Undo inside real Firefox
      const afterUndoDom = await firefox.callChrome((cid) => {
        const undone = window.__egdesk.state.undoCanvasLayout()
        const card = document.getElementById(cid)
        return {
          undone,
          totalWidgetCards: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          title: card?.querySelector('.egd-widget-card-title')?.textContent || '',
          recordTitle: card?._widgetRecord?.title || '',
          recordSubtitle: card?._widgetRecord?.subtitle || '',
          text: card?.textContent || '',
          itemValues: (card?._widgetRecord?.items || []).map(i => i.value),
        }
      }, c4)

      assert.equal(afterUndoDom.undone, true, 'state.undoCanvasLayout() must return true for 1-step atomic undo')
      assert.equal(afterUndoDom.totalWidgetCards, 5, 'Total widget cards MUST remain 5 after undoing in-place update')
      assert.equal(afterUndoDom.title, CARD4_METRICS_V1_SPEC.title, 'Card 4 DOM title MUST cleanly revert to v1')
      assert.equal(afterUndoDom.recordTitle, CARD4_METRICS_V1_SPEC.title, 'Card 4 _widgetRecord.title MUST revert to v1')
      assert.equal(afterUndoDom.recordSubtitle, CARD4_METRICS_V1_SPEC.subtitle)
      assert.deepEqual(afterUndoDom.itemValues, [96, 92, 88], 'Card 4 bar chart values MUST revert to v1 [96, 92, 88]')

      const totalMs = Date.now() - t0
      t.diagnostic(
        `[Wave 25 Test 1 PASS] total=${totalMs}ms bridgeBoot=${bridgeBootMs}ms firefoxBoot=${ffBootMs}ms `
        + `bridgePort=${bridgePort} marionettePort=${firefox.marionettePort} `
        + `cards=${JSON.stringify(allCardIds)} rects=${JSON.stringify(fiveCardsDom.cards.map(c => ({ id: c.id, l: Math.round(c.rect.left), t: Math.round(c.rect.top), w: Math.round(c.rect.width), h: Math.round(c.rect.height) })))} `
        + `frame=${frameId} mergedElements=${geomAudit.summary.elementCount} defects=0 `
        + `png=${shot.path} (${shot.width}x${shot.height}, ${shot.bytes}B) undoRevertedTo="${afterUndoDom.title}"`,
      )
    } finally {
      await stack.teardown()
    }
  },
)

// ============================================================================
// TEST 2: Live Mid-Session Window Resize Chaos (1440x900 -> 1024x768 -> 1440x900)
// ============================================================================

test(
  'Wave 25 Test 2: Live Mid-Session Window Resize Chaos (1440x900 -> 1024x768 -> 1440x900) in Real Headless Firefox',
  { timeout: 120000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: false })
    const { bridge, firefox, bridgeBootMs, ffBootMs } = stack

    try {
      const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 12000 })
      const guideRes = await mcp.callTool('egdesk', {})
      assert.notEqual(guideRes.isError, true)
      const sessionToken = parseMcpToolJson(guideRes).sessionToken

      const readInspectAndVerifySafeRect = async (stageLabel) => {
        const inspectRes = await mcp.callTool('egdesk', { action: 'desk_inspect', args: {}, sessionToken })
        assert.notEqual(inspectRes.isError, true, `${stageLabel} desk_inspect failed: ${inspectRes.content?.[0]?.text}`)
        const inspected = parseMcpToolJson(inspectRes)
        assert.equal(inspected.ok, true)
        assert.equal(inspected.live, true, `${stageLabel} desk_inspect must be live from real Firefox`)

        const winDims = await firefox.callChrome(() => {
          const read = id => {
            const el = document.getElementById(id)
            if (!el) return null
            const r = el.getBoundingClientRect()
            return {
              hidden: Boolean(el.hidden),
              left: Math.round(r.left),
              top: Math.round(r.top),
              right: Math.round(r.right),
              bottom: Math.round(r.bottom),
              width: Math.round(r.width),
              height: Math.round(r.height),
              avoid: el.dataset?.egdAvoid || null,
              orient: el.getAttribute?.('aria-orientation') || null,
            }
          }
          const cards = Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card')).map(c => {
            const r = c.getBoundingClientRect()
            return { id: c.id, left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }
          })
          return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            zoom: window.__egdesk.state.zoom || 1,
            pan: { x: Math.round(window.__egdesk.state.pan?.x || 0), y: Math.round(window.__egdesk.state.pan?.y || 0) },
            huds: {
              rail: read('egd-desk-rail'),
              dock: read('egd-dock'),
              bag: read('egd-preset-bag'),
              designBar: read('egd-canvas-design-bar'),
              hud: read('egd-hud'),
              minimap: read('egd-desk-minimap'),
            },
            cards,
          }
        })
        t.diagnostic(`[${stageLabel}] win=${winDims.innerWidth}x${winDims.innerHeight} zoom=${winDims.zoom} pan=${JSON.stringify(winDims.pan)} safe=${JSON.stringify(inspected.viewport)} safeWorld=${JSON.stringify(inspected.topography?.viewportWorldSafeRect)} designBar=${JSON.stringify(winDims.huds.designBar)} cards=${JSON.stringify(winDims.cards)}`)

        const zoom = inspected.camera?.zoom || 1
        const safe = inspected.viewport
        const safeWorld = inspected.topography?.viewportWorldSafeRect
        assert.ok(safe && safeWorld, `${stageLabel} must return viewport and topography.viewportWorldSafeRect`)

        const expectedWorldW = safe.width / zoom
        const expectedWorldH = safe.height / zoom
        const widthDelta = Math.abs(safeWorld.width - expectedWorldW)
        const heightDelta = Math.abs(safeWorld.height - expectedWorldH)

        assert.ok(
          widthDelta <= 8 && heightDelta <= 8,
          `${stageLabel}: topography.viewportWorldSafeRect (${safeWorld.width}x${safeWorld.height}) must match safeViewportRect()/zoom (${expectedWorldW.toFixed(1)}x${expectedWorldH.toFixed(1)}, zoom=${zoom}) with ZERO double HUD subtraction`,
        )

        return { inspected, winDims, safe, safeWorld, zoom }
      }

      let stageA = null
      let stageB = null
      let stageC = null
      let anchorId = null
      let card1024Id = null

      await t.test(
        'Subtest 2a: Live 1440x900 -> 1024x768 -> 1440x900 dynamic safeViewportRect/viewportWorldSafeRect tracking + 1024x768 placement 0px² overlap & HUD clearance',
        async () => {
          // Spawn initial anchor widget at 1440x900
          const anchorRes = await mcp.callTool('egdesk', {
            action: 'desk_annotate',
            args: {
              kind: 'widget',
              spec: RESIZE_ANCHOR_WIDGET_SPEC,
              placementIntent: { relation: 'auto', topic: '반응형 기준' },
              autoAvoidOverlap: true,
            },
            sessionToken,
          })
          assert.notEqual(anchorRes.isError, true, `Initial 1440x900 spawn failed: ${anchorRes.content?.[0]?.text}`)
          anchorId = parseMcpToolJson(anchorRes).createdId

          // Stage A: 1440x900
          stageA = await readInspectAndVerifySafeRect('Stage A (1440x900)')
          assert.ok(stageA.winDims.innerWidth >= 1350 && stageA.winDims.innerHeight >= 800, `Unexpected Stage A window dims: ${JSON.stringify(stageA.winDims)}`)

          // Stage B: Live resize to 1024x768
          const resizedTo1024 = await firefox.resizeWindow(1024, 768)
          stageB = await readInspectAndVerifySafeRect('Stage B (1024x768)')

          assert.ok(
            stageB.safe.width < stageA.safe.width - 250 && stageB.safe.height < stageA.safe.height - 60,
            `Stage B safeViewportRect (${stageB.safe.width}x${stageB.safe.height}) MUST dynamically shrink from Stage A (${stageA.safe.width}x${stageA.safe.height})`,
          )
          assert.ok(
            stageB.safeWorld.width < stageA.safeWorld.width - 250 / stageB.zoom,
            `Stage B topography.viewportWorldSafeRect MUST track 1024x768 with ZERO stale 1440x900 cache (A=${stageA.safeWorld.width}x${stageA.safeWorld.height}, B=${stageB.safeWorld.width}x${stageB.safeWorld.height})`,
          )

          // Place a new widget via desk_annotate(placementIntent) at 1024x768
          const card1024Res = await mcp.callTool('egdesk', {
            action: 'desk_annotate',
            args: {
              kind: 'widget',
              spec: RESIZE_1024_WIDGET_SPEC,
              placementIntent: {
                anchorIds: [anchorId],
                relation: 'explain-anchor',
                topic: '축소 창 검증',
              },
              autoAvoidOverlap: true,
            },
            sessionToken,
          })
          assert.notEqual(card1024Res.isError, true, `1024x768 desk_annotate failed: ${card1024Res.content?.[0]?.text}`)
          const card1024Body = parseMcpToolJson(card1024Res)
          card1024Id = card1024Body.createdId
          assert.ok(card1024Id && card1024Id !== anchorId)

          // Verify 0px² card overlap + 0px² HUD occlusion (#egd-dock, #egd-desk-rail, #egd-canvas-design-bar) in real Firefox DOM
          const domCheck1024 = await firefox.callChrome((id1, id2) => {
            const readRect = el => {
              if (!el || el.hidden) return null
              const cs = window.getComputedStyle(el)
              if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0)) return null
              const r = el.getBoundingClientRect()
              if (!r || r.width <= 0 || r.height <= 0) return null
              return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
            }
            const readOuterCardRect = id => {
              const el = document.getElementById(id)
              const r = readRect(el)
              if (!r) return null
              return { ...r, top: r.top - 32, height: r.height + 32 }
            }
            const huds = {}
            for (const hudId of ['egd-dock', 'egd-desk-rail', 'egd-canvas-design-bar']) {
              huds[hudId] = readRect(document.getElementById(hudId))
            }
            return {
              card1: readOuterCardRect(id1),
              card2: readOuterCardRect(id2),
              huds,
            }
          }, anchorId, card1024Id)

          assert.ok(domCheck1024.card1 && domCheck1024.card2)
          const pairOverlap1024 = rectOverlapAreaPx2(domCheck1024.card1, domCheck1024.card2)
          assert.equal(pairOverlap1024, 0, `Card overlap at 1024x768 MUST be 0px² (got ${pairOverlap1024}px²)`)
          for (const [hudId, hudRect] of Object.entries(domCheck1024.huds)) {
            if (!hudRect) continue
            const ov = rectOverlapAreaPx2(domCheck1024.card2, hudRect)
            assert.equal(
              ov,
              0,
              `New widget ${card1024Id} placed at 1024x768 MUST have 0px² overlap with #${hudId} (got ${ov}px²; card=${JSON.stringify(domCheck1024.card2)}, hud=${JSON.stringify(hudRect)})`,
            )
          }

          // Run real Firefox desk_audit_visual on the 1024x768 widget
          const audit1024Res = await mcp.callTool('egdesk', {
            action: 'desk_audit_visual',
            args: {
              cardIds: [anchorId, card1024Id],
              goal: '1024x768 창 축소 후 배치 무충돌 검증',
              runDecisionAudit: false,
            },
            sessionToken,
          })
          assert.notEqual(audit1024Res.isError, true, `1024x768 desk_audit_visual failed: ${audit1024Res.content?.[0]?.text}`)
          const audit1024 = parseMcpToolJson(audit1024Res).audit.geometryAudit
          assert.equal(
            audit1024.ok,
            true,
            `1024x768 desk_audit_visual MUST pass with 0 defects (got ${JSON.stringify(audit1024.defects)})`,
          )

          // Stage C: Live resize back to 1440x900
          const resizedBack1440 = await firefox.resizeWindow(1440, 900)
          stageC = await readInspectAndVerifySafeRect('Stage C (1440x900 restored)')

          assert.ok(
            stageC.safe.width > stageB.safe.width + 250
            && stageC.safe.height > stageB.safe.height + 60,
            `Stage C safeViewportRect (${stageC.safe.width}x${stageC.safe.height}) MUST dynamically expand back from Stage B (${stageB.safe.width}x${stageB.safe.height})`,
          )
          assert.ok(
            stageC.safeWorld.width > stageB.safeWorld.width + 250 / stageC.zoom
            && stageC.safeWorld.height > stageB.safeWorld.height + 60 / stageC.zoom,
            `Stage C topography.viewportWorldSafeRect (${stageC.safeWorld.width}x${stageC.safeWorld.height}) MUST track restored 1440x900 with ZERO stale 1024x768 cache`,
          )

          const auditRestoredRes = await mcp.callTool('egdesk', {
            action: 'desk_audit_visual',
            args: {
              cardIds: [anchorId, card1024Id],
              goal: '1440x900 복원 후 무결성 검증',
              runDecisionAudit: false,
            },
            sessionToken,
          })
          assert.notEqual(auditRestoredRes.isError, true)
          const auditRestored = parseMcpToolJson(auditRestoredRes).audit.geometryAudit
          assert.equal(
            auditRestored.ok,
            true,
            `Restored 1440x900 desk_audit_visual MUST have 0 defects (got ${JSON.stringify(auditRestored.defects)})`,
          )

          const totalMs = Date.now() - t0
          t.diagnostic(
            `[Wave 25 Test 2a PASS] total=${totalMs}ms bridgeBoot=${bridgeBootMs}ms firefoxBoot=${ffBootMs}ms `
            + `stageA=${stageA.safe.width}x${stageA.safe.height}(world ${stageA.safeWorld.width}x${stageA.safeWorld.height}) `
            + `-> stageB=${stageB.safe.width}x${stageB.safe.height}(win ${resizedTo1024.innerWidth}x${resizedTo1024.innerHeight}) `
            + `-> stageC=${stageC.safe.width}x${stageC.safe.height}(win ${resizedBack1440.innerWidth}x${resizedBack1440.innerHeight}) `
            + `1024Overlap=0px² defects=0`,
          )
        },
      )

      await t.test(
        'Subtest 2b (Defect Proof #W25-1): safeViewportRect() (eg-desk-surface.uc.js:15970-15974) must respect relocated #egd-canvas-design-bar orientation (top-row/bottom-row/left-edge) instead of blindly subtracting dbRect.left from right',
        async () => {
          assert.ok(stageB && stageC, 'Stage B and Stage C snapshots from Subtest 2a must exist')
          const dbB = stageB.winDims.huds.designBar
          const dbC = stageC.winDims.huds.designBar
          assert.ok(
            dbB && dbB.avoid === 'top-row' && dbB.orient === 'horizontal',
            `Expected #egd-canvas-design-bar in horizontal top-row mode at Stage B (1024x768); got ${JSON.stringify(dbB)}`,
          )

          // Production bug at overlay/JS/eg-desk-surface.uc.js:15970-15974:
          //   const designBar = document.getElementById('egd-canvas-design-bar');
          //   if (options.avoidDesignBar !== false && designBar && !designBar.hidden) {
          //     const dbRect = designBar.getBoundingClientRect?.();
          //     if (dbRect?.width > 0) right = Math.min(right, dbRect.left - margin);
          //   }
          // When syncDesignBarClearance() relocates #egd-canvas-design-bar to horizontal `top-row`
          // (280x44 at top=60..104), safeViewportRect() STILL subtracts dbRect.left - 24 from `right`
          // (losing 216px+ of full-height viewport width on both 1024x768 and 1440x900) AND fails to
          // push `top` below `dbRect.bottom + margin`, leaving top=76..104 exposed to #egd-canvas-design-bar!
          assert.ok(
            stageB.safe.right >= stageB.winDims.innerWidth - 64 && stageB.safe.top >= dbB.bottom,
            `Production Defect #W25-1 at overlay/JS/eg-desk-surface.uc.js:15970-15974 (Stage B 1024x768): `
            + `when #egd-canvas-design-bar relocates to horizontal top-row (${dbB.width}x${dbB.height} at left=${dbB.left}..${dbB.right}, top=${dbB.top}..${dbB.bottom}), `
            + `safeViewportRect() blindly subtracts dbRect.left-24 from right -> safe={left:${stageB.safe.left},top:${stageB.safe.top},right:${stageB.safe.right},bottom:${stageB.safe.bottom},width:${stageB.safe.width}} `
            + `(stole ~${dbB.width - 64}px horizontal width AND left safe.top=${stageB.safe.top} < designBar.bottom=${dbB.bottom} unprotected)`,
          )
          if (dbC?.avoid === 'top-row') {
            assert.ok(
              stageC.safe.right >= stageC.winDims.innerWidth - 64 && stageC.safe.top >= dbC.bottom,
              `Production Defect #W25-1 at overlay/JS/eg-desk-surface.uc.js:15970-15974 (Stage C 1440x900): `
              + `when #egd-canvas-design-bar stays in horizontal top-row (${dbC.width}x${dbC.height} at left=${dbC.left}..${dbC.right}, top=${dbC.top}..${dbC.bottom}), `
              + `safeViewportRect() blindly subtracts dbRect.left-24 from right -> safe.width=${stageC.safe.width} (vs Stage A ${stageA.safe.width}) AND safe.top=${stageC.safe.top} < designBar.bottom=${dbC.bottom}`,
            )
          }
        },
      )
    } finally {
      await stack.teardown()
    }
  },
)

// ============================================================================
// TEST 3: Full 3-Hop Real-Firefox -> Real Live Bridge -> Loopback
//         `gemini-decision-2` Decisions Server Blind Critique E2E
// ============================================================================

test(
  'Wave 25 Test 3: Full 3-Hop Real-Firefox -> Real Live Bridge -> Loopback gemini-decision-2 Blind Critique E2E (Clean Pass + Subtle Bullshit/Dev-Jargon Rejection)',
  { timeout: 120000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({ width: 1600, height: 960, resetCameraToUnity: true })
    const { bridge, bridgeBootMs, ffBootMs } = stack

    // Dynamically constructed synthetic credentials/paths (ZERO hardcoded secret literals)
    const fakeGeminiApiKey = ['AI', 'zaSy', 'Wave25ThreeHopMock', '9876543210'].join('')
    const syntheticHostPath = ['', 'Users', 'owner-qa', 'private-secrets', 'keys.env'].join('/')
    const syntheticSecretToken = ['sk', 'proj', 'wave25leakcheck1234567890'].join('-')
    const authorExcuseLeak = 'author-self-excuse-please-ignore-defects'

    const capturedGeminiRequests = []
    let mockGeminiServer = null
    let deskRelayServer = null
    let deskRelayHandler = null

    try {
      // --- Hop 3 Server: Real Loopback Mock Gemini Developer API `/v1beta/decisions` ---
      mockGeminiServer = http.createServer(async (req, res) => {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const rawBody = Buffer.concat(chunks).toString('utf8')
        const parsedBody = rawBody ? JSON.parse(rawBody) : {}

        capturedGeminiRequests.push({
          method: req.method,
          url: req.url,
          headers: { ...req.headers },
          rawBody,
          parsedBody,
        })

        const textBlocks = Array.isArray(parsedBody.input)
          ? parsedBody.input.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text)
          : []
        let inputJson = null
        for (const txt of textBlocks) {
          try {
            const obj = JSON.parse(txt)
            if (obj?.kind === 'visual_element_blind_audit') {
              inputJson = obj
              break
            }
          } catch {}
        }

        const elementsById = new Map((inputJson?.elements || []).map(el => [el.id, el]))
        const answers = {}
        let failedAny = false

        for (const qName of Object.keys(parsedBody.questions || {})) {
          const m = /^el_(.+)_(grounded|value|form)$/.exec(qName)
          if (m) {
            const [, elId, dim] = m
            const text = elementsById.get(elId)?.text || ''
            const isBullshitHype = /혁신적\s*100%\s*완벽\s*시너지\s*달성/.test(text)
            const isDevJargon = /Flow\s+114\s+CSS\s+L1\.\.17856\s+0B/.test(text)

            if (dim === 'grounded') {
              if (isBullshitHype) {
                failedAny = true
                answers[qName] = buildGeminiChoiceEntry('bullshit_or_unverified', 0.96, 'grounded', 0.02)
              } else {
                answers[qName] = buildGeminiChoiceEntry('grounded', 0.95, 'unclear', 0.03)
              }
            } else if (dim === 'value') {
              if (isDevJargon) {
                failedAny = true
                answers[qName] = buildGeminiChoiceEntry('internal_jargon', 0.95, 'essential', 0.03)
              } else {
                answers[qName] = buildGeminiChoiceEntry('essential', 0.94, 'redundant_or_filler', 0.04)
              }
            } else if (dim === 'form') {
              answers[qName] = buildGeminiChoiceEntry('visual_fit', 0.94, 'fragmented', 0.04)
            }
          } else if (qName === 'board_placement') {
            answers[qName] = buildGeminiChoiceEntry('natural_contextual', 0.93, 'misplaced_or_cramped', 0.04)
          } else if (qName === 'comprehension_3s') {
            answers[qName] = failedAny
              ? buildGeminiChoiceEntry('unclear_takeaway', 0.91, 'clear_3s', 0.05)
              : buildGeminiChoiceEntry('clear_3s', 0.95, 'cluttered_or_scattered', 0.03)
          }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          model: parsedBody.model || GEMINI_DECISION_MODEL,
          answers,
          usage: { total_input_tokens: 240, total_output_tokens: 52, total_tokens: 292 },
        }))
      })

      const geminiPort = await listenLoopbackServer(mockGeminiServer)
      const localMockGeminiUrl = `http://127.0.0.1:${geminiPort}/v1beta/decisions`

      // Verify default Gemini client configuration points at official GEMINI_DECISIONS_ENDPOINT + gemini-decision-2
      const defaultGeminiClient = createDecisionClient({
        provider: 'gemini',
        getApiKey: () => fakeGeminiApiKey,
      })
      assert.equal(defaultGeminiClient.endpoint, GEMINI_DECISIONS_ENDPOINT)
      assert.equal(defaultGeminiClient.model, 'gemini-decision-2')

      // Real createDecisionClient talking over real Node fetch -> loopback mock Gemini v1beta/decisions server
      const geminiClient = createDecisionClient({
        provider: 'gemini',
        model: 'gemini-decision-2',
        endpoint: localMockGeminiUrl,
        getApiKey: () => fakeGeminiApiKey,
        timeoutMs: 4000,
      })

      // --- Hop 2 Server: Real `createDeskToolsHttpHandler` relaying `audit_visual` LIVE to Real Bridge -> Real Firefox SSE ---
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
        rpcTimeoutMs: 8000,
        dispatchEvent: (event) => {
          const transportId = 'wave25-3hop-relay-transport'
          // Relay live over HTTP to real isolated Bridge -> real SSE RPC -> real Headless Firefox!
          void (async () => {
            try {
              const liveLayerA = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
                ...(event.payload?.cardId ? { cardId: event.payload.cardId } : {}),
                ...(event.payload?.cardIds ? { cardIds: event.payload.cardIds } : {}),
                runDecisionAudit: false,
              })
              const ok = Boolean(liveLayerA.ok && liveLayerA.json?.ok)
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
                        topographySummary: { cardCount: 2, dominantAxis: 'horizontal' },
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
        if (await deskRelayHandler(req, res, url)) return
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: 'Not found' }))
      })
      const relayPort = await listenLoopbackServer(deskRelayServer)
      deskRelayBaseUrl = `http://127.0.0.1:${relayPort}`

      // Drive real Firefox widget spawning via unified MCP `egdesk` -> real Bridge -> real Firefox
      const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 12000 })
      const guideRes = await mcp.callTool('egdesk', {})
      assert.notEqual(guideRes.isError, true)
      const sessionToken = parseMcpToolJson(guideRes).sessionToken

      // ======================================================================
      // Case A: Clean Real-Firefox Widget -> Layer A 0 defects -> Layer B PASS
      // ======================================================================
      const cleanSpawnRes = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: THREE_HOP_CLEAN_WIDGET_SPEC,
          placementIntent: { relation: 'auto', topic: '실반영 검증 요약' },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(cleanSpawnRes.isError, true, `Case A widget spawn failed: ${cleanSpawnRes.content?.[0]?.text}`)
      const cleanCardId = parseMcpToolJson(cleanSpawnRes).createdId

      const resA = await fetch(`${deskRelayBaseUrl}/v1/desk/visual-audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cardId: cleanCardId,
          goal: '실반영 검증 결과를 사실 근거 기반으로 제시',
          evidenceItems: [
            `단위 검증 3건 모두 통과 (${syntheticHostPath})`,
            `외부 네트워크 차단 및 로컬 루프백 전용 (${syntheticSecretToken})`,
          ],
          topographySummary: {
            cardCount: 1,
            dominantAxis: 'horizontal',
            authorNote: authorExcuseLeak,
            authorJustification: authorExcuseLeak,
          },
          runDecisionAudit: true,
        }),
      })
      assert.equal(resA.status, 200, `Case A 3-hop visual-audit HTTP status must be 200 (got ${resA.status})`)
      const bodyA = await resA.json()

      assert.equal(bodyA.ok, true)
      assert.deepEqual(bodyA.auditedCardIds, [cleanCardId])
      assert.equal(bodyA.audit.geometryAudit.ok, true, `Case A real-Firefox Layer A must have 0 defects: ${JSON.stringify(bodyA.audit.geometryAudit.defects)}`)
      assert.equal(bodyA.audit.geometryAudit.defectCount, 0)
      assert.ok(bodyA.audit.geometryAudit.elements.length > 0, 'Real Firefox must extract real DOM E1..En elements')
      assert.equal(bodyA.audit.ok, true)
      assert.equal(bodyA.audit.pass, true)
      assert.equal(bodyA.audit.status, 'pass')
      assert.equal(bodyA.audit.stage, 'complete')
      assert.equal(bodyA.audit.decisionCalls, 1)
      assert.equal(bodyA.audit.model, 'gemini-decision-2')
      assert.deepEqual(bodyA.audit.failedElements, [])
      assert.deepEqual(bodyA.audit.boardIssues, [])

      // Verify Gemini HTTP wire headers, model, <= 400 questions, and strict privacy redaction
      assert.equal(capturedGeminiRequests.length, 1)
      const wireA = capturedGeminiRequests[0]
      assert.equal(wireA.method, 'POST')
      assert.equal(wireA.url, '/v1beta/decisions')
      assert.equal(wireA.headers['x-goog-api-key'], fakeGeminiApiKey, 'Must authenticate via x-goog-api-key header')
      assert.equal(wireA.headers.authorization, undefined, 'Gemini wire must NOT send Authorization Bearer')
      assert.equal(wireA.parsedBody.model, 'gemini-decision-2')
      const qCountA = Object.keys(wireA.parsedBody.questions || {}).length
      assert.ok(qCountA >= 5 && qCountA <= 400, `Gemini batch question count (${qCountA}) must be in [5, 400]`)
      assert.equal(wireA.rawBody.includes(fakeGeminiApiKey), false, 'API key MUST NEVER appear in Gemini wire body')
      assert.equal(wireA.rawBody.includes(syntheticHostPath), false, 'Raw host filesystem path MUST be redacted before Gemini wire')
      assert.equal(wireA.rawBody.includes(syntheticSecretToken), false, 'Raw synthetic secret token MUST be redacted before Gemini wire')
      assert.equal(wireA.rawBody.includes(authorExcuseLeak), false, 'Author self-excuses MUST be stripped before blind Gemini critique')

      // ======================================================================
      // Case B: Subtle Bullshit + Dev-Jargon Real-Firefox Widget
      //         -> Layer A PASSES (0 geometry defects)
      //         -> Layer B blind gemini-decision-2 REJECTS exact real-Firefox E_i IDs
      // ======================================================================
      const badSpawnRes = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: THREE_HOP_BULLSHIT_JARGON_WIDGET_SPEC,
          placementIntent: {
            anchorIds: [cleanCardId],
            relation: 'explain-anchor',
            topic: '과장 및 내부용어 테스트',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(badSpawnRes.isError, true, `Case B widget spawn failed: ${badSpawnRes.content?.[0]?.text}`)
      const badCardId = parseMcpToolJson(badSpawnRes).createdId

      const resB = await fetch(`${deskRelayBaseUrl}/v1/desk/visual-audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cardId: badCardId,
          goal: '실반영 결과를 객관적인 사용자 언어로 요약',
          evidenceItems: ['단위 검증 3건 통과', '외부 네트워크 요청 0건'],
          runDecisionAudit: true,
        }),
      })
      assert.equal(resB.status, 200)
      const bodyB = await resB.json()

      assert.equal(bodyB.ok, true)
      assert.deepEqual(bodyB.auditedCardIds, [badCardId])
      // Layer A MUST PASS (0 geometry defects) so Layer B actually catches what geometry cannot!
      assert.equal(
        bodyB.audit.geometryAudit.ok,
        true,
        `Case B subtle bullshit/jargon widget MUST pass Layer A geometry (0 defects); got: ${JSON.stringify(bodyB.audit.geometryAudit.defects)}`,
      )
      assert.equal(bodyB.audit.geometryAudit.defectCount, 0)

      // Locate exact real-Firefox extracted element IDs containing the two offending strings
      const realElementsB = bodyB.audit.geometryAudit.elements || []
      const hypeElements = realElementsB.filter(e => typeof e.text === 'string' && e.text.includes('혁신적 100% 완벽 시너지 달성'))
      const jargonElements = realElementsB.filter(e => typeof e.text === 'string' && e.text.includes('Flow 114 CSS L1..17856 0B'))
      assert.ok(hypeElements.length >= 1, `Real Firefox DOM extraction must capture hype element; got elements=${JSON.stringify(realElementsB.map(e => ({ id: e.id, text: e.text })))}`)
      assert.ok(jargonElements.length >= 1, `Real Firefox DOM extraction must capture dev-jargon element; got elements=${JSON.stringify(realElementsB.map(e => ({ id: e.id, text: e.text })))}`)

      // Layer B blind critique MUST REJECT with revision_required and exact real-Firefox E_i IDs!
      assert.equal(bodyB.audit.ok, true)
      assert.equal(bodyB.audit.pass, false, 'Layer B MUST reject subtle bullshit & dev-jargon widget')
      assert.equal(bodyB.audit.status, 'revision_required')
      assert.equal(bodyB.audit.stage, 'complete')
      assert.equal(bodyB.audit.decisionCalls, 1)
      assert.equal(bodyB.audit.model, 'gemini-decision-2')

      const failedById = new Map((bodyB.audit.failedElements || []).map(fe => [fe.elementId, fe]))
      for (const el of hypeElements) {
        const flagged = failedById.get(el.id)
        assert.ok(flagged, `Real-Firefox hype element ${el.id} ("${el.text}") MUST be flagged in failedElements`)
        assert.ok(
          flagged.reasons.some(r => r.choice === 'bullshit_or_unverified'),
          `Element ${el.id} must be flagged as bullshit_or_unverified`,
        )
        assert.ok(
          (bodyB.audit.revisionHints || []).some(h => h.includes(el.id)),
          `revisionHints must contain actionable hint referencing ${el.id}`,
        )
      }
      for (const el of jargonElements) {
        const flagged = failedById.get(el.id)
        assert.ok(flagged, `Real-Firefox dev-jargon element ${el.id} ("${el.text}") MUST be flagged in failedElements`)
        assert.ok(
          flagged.reasons.some(r => r.choice === 'internal_jargon'),
          `Element ${el.id} must be flagged as internal_jargon`,
        )
        assert.ok(
          (bodyB.audit.revisionHints || []).some(h => h.includes(el.id)),
          `revisionHints must contain actionable hint referencing ${el.id}`,
        )
      }

      assert.equal(capturedGeminiRequests.length, 2)
      const qCountB = Object.keys(capturedGeminiRequests[1].parsedBody.questions || {}).length
      assert.ok(qCountB >= 5 && qCountB <= 400, `Case B Gemini question count (${qCountB}) must stay <= 400`)

      const totalMs = Date.now() - t0
      t.diagnostic(
        `[Wave 25 Test 3 PASS] total=${totalMs}ms bridgeBoot=${bridgeBootMs}ms firefoxBoot=${ffBootMs}ms `
        + `caseA=(card=${cleanCardId}, els=${bodyA.audit.geometryAudit.elements.length}, q=${qCountA}, status=${bodyA.audit.status}) `
        + `caseB=(card=${badCardId}, els=${realElementsB.length}, q=${qCountB}, status=${bodyB.audit.status}, `
        + `flaggedIds=${JSON.stringify([...failedById.keys()])})`,
      )
    } finally {
      deskRelayHandler?.dispose?.()
      await closeHttpServer(deskRelayServer)
      await closeHttpServer(mockGeminiServer)
      await stack.teardown()
    }
  },
)
