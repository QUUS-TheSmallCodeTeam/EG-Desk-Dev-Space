/**
 * egdesk-live-wave30-full-workspace-cold-restart-e2e.test.mjs
 *
 * Wave 30 (Cycle D8) — TRUE 2-PROCESS REAL-FIREFOX + REAL-BRIDGE COLD-RESTART PERSISTENCE E2E:
 *   Boot 1:
 *     Real Headless Firefox (`browser.xhtml` + `eg-desk-surface.uc.js` + `eg-desk-surface.uc.css`
 *     + all `overlay/resources/*.sys.mjs`) on dynamic Marionette port M1
 *     <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/vpc/*` + `/ontology/*` -->
 *     Real Isolated `codex-bridge-server.mjs` (`EGDESK_VPC=1`) on dynamic Bridge port P1
 *     <-- real HTTP -->
 *     Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *
 *   Clean Cold Shutdown of BOTH Processes:
 *     - Graceful Firefox #1 Quit (`Marionette:Quit` `eAttemptQuit` -> clean PID exit, 0 Firefox lock files)
 *     - Graceful Bridge #1 `SIGTERM` (clean exit `code=0`, 0 leftover `.lock` files in `dataDir`)
 *
 *   Boot 2 (EXACT SAME `profileDir` + EXACT SAME `dataDir`, NEW dynamic ports P2 & M2):
 *     - Brand-new `codex-bridge-server.mjs` on port P2 (`P2 !== P1`, `EGDESK_VPC=1`)
 *     - Brand-new Real Headless Firefox on Marionette port M2 (`M2 !== M1`, `user.js` updated ONLY for `P2`,
 *       `prefs.js` untouched)
 *     - Proves 100% Cold-Restart Survival across EVERY Round 2026-12-17 subsystem:
 *       1. All 4 heterogeneous Korean visual widgets (`diagram:graph`, `chart:bar`, `compare:quadrant`,
 *          `diagram:timeline`) with exact types, titles, in-place updated Widget 2 content (`#W31-8`),
 *          clickable `cardId` flow node (`#W31-6` WCAG `tabindex="0"` / `role="button"`), and `{x, y, width, height}`
 *          geometry within `<= 2px`.
 *       2. Entity Frame (exact title, member association, bounds).
 *       3. 2 labeled Magnetic Connectors (exact labels, endpoints, rendered SVG paths).
 *       4. VPC Session Registry + `#egd-desk-rail` VPC switcher (`vpc:persist-active` active & auto-shown on boot;
 *          `vpc:persist-purged` purged+revoked & excluded from switcher, `#W29-1` + `#W31-7`).
 *       5. Owner Ontology Facts (`F_active` active + `F_purged` P15 `"출처 가상 PC 기록이 정리됨"`) in
 *          `GET /ontology/graph` and `POST /v1/vpc/source-resolve`.
 *       6. Post-restart live `desk_audit_visual` across all 4 restored widgets (`0` defects).
 *       7. Post-restart contextual `desk_annotate(placementIntent)` spawning a 5th widget with `0px²` overlap
 *          against all 4 restored widgets, Entity Frame, and HUDs (`0` visual audit defects).
 *       8. Before- & After-Restart real `browser.xhtml` PNG screenshots:
 *          - `$TMPDIR/wave30-screenshots/w30-01-before-cold-restart.png`
 *          - `$TMPDIR/wave30-screenshots/w30-02-after-cold-restart.png`
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or live user profile/data dirs.
 *   - Dynamic free loopback ports only; isolated temp profile + isolated temp dataDir under TMPDIR.
 *   - Clean teardown of ALL child processes + temp dirs verified in `finally`.
 *   - ZERO synthetic secret literals.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave30-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave30-d8-') {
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

function findLockFilesRecursively(rootDir) {
  const found = []
  if (!rootDir || !fs.existsSync(rootDir)) return found
  const stack = [rootDir]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.name.endsWith('.lock') || entry.name === 'lock' || entry.name === '.parentlock') {
        found.push(path.relative(rootDir, full))
      }
    }
  }
  return found.sort()
}

function assertGeometryClose(actual, expected, tolerancePx, label) {
  assert.ok(actual && expected, `${label}: both actual & expected geometries must exist`)
  for (const key of ['x', 'y', 'width', 'height']) {
    const diff = Math.abs(Number(actual[key]) - Number(expected[key]))
    assert.ok(
      Number.isFinite(diff) && diff <= tolerancePx,
      `${label}.${key} drifted by ${diff}px (expected=${expected[key]}, actual=${actual[key]}, tolerance=${tolerancePx}px)`,
    )
  }
}

// ============================================================================
// 1. Isolated Bridge Launcher (EGDESK_VPC=1)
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave30-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave30-claude'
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
    if (child.exitCode !== null || child.signalCode !== null) {
      return { code: child.exitCode, signal: child.signalCode, durationMs: 0 }
    }
    const startMs = Date.now()
    try { child.kill('SIGTERM') } catch {}
    await new Promise(resolve => {
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        resolve()
      }, 6000)
      timer.unref?.()
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    return {
      code: child.exitCode,
      signal: child.signalCode,
      durationMs: Date.now() - startMs,
    }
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
// 2. Real Headless Firefox Full-Overlay Profile + Graceful Restart Driver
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
  win.__w30UncaughtErrors = [];
  win.addEventListener('error', (ev) => {
    try { win.__w30UncaughtErrors.push(String(ev?.message || ev?.error || 'unknown')); } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try { win.__w30UncaughtErrors.push('rejection:' + String(ev?.reason || 'unknown')); } catch {}
  });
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
    'fs.sys.mjs': '// isolated wave30 test loader stub\n',
    'module_loader.mjs': '// isolated wave30 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave30 test loader stub\n',
    'utils.sys.mjs': '// isolated wave30 test loader stub\n',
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

/**
 * Re-point an existing isolated Firefox profile to a NEW dynamic Bridge port P2
 * BEFORE Boot 2 without touching `prefs.js` (so persisted Desk state stays 100% intact).
 * Also clears stale `MarionetteActivePort` if Firefox left one behind so Boot 2 waits
 * for its genuine new Marionette port M2.
 */
function retargetProfileForColdRestart(profile, nextBridgePort) {
  assert.ok(!FORBIDDEN_PORTS.has(nextBridgePort), `Refusing forbidden bridge port ${nextBridgePort}`)
  fs.writeFileSync(path.join(profile, 'user.js'), buildOverlayIsolatedUserJs(nextBridgePort), { mode: 0o600 })
  const stalePortFile = path.join(profile, 'MarionetteActivePort')
  if (fs.existsSync(stalePortFile)) {
    fs.rmSync(stalePortFile, { force: true })
  }
}

async function launchRealOverlayFirefox({ profile, width = 1440, height = 900, timeoutMs = 45000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 30 Cold-Restart E2E')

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

  const doCleanup = async ({ graceful = true } = {}) => {
    clearTimeout(watchdog)
    activeCleanups.delete(emergencyKill)
    const startMs = Date.now()
    let quitMethod = 'already-exited'
    if (proc && proc.exitCode === null && proc.signalCode === null && !spawnError) {
      if (send && sock && !sock.destroyed) {
        quitMethod = graceful ? 'marionette-attempt-quit' : 'marionette-force-quit'
        await raceWithTimeout(
          send('Marionette:Quit', { flags: [graceful ? 'eAttemptQuit' : 'eForceQuit'] }).catch(() => {}),
          graceful ? 4000 : 1500,
        )
      }
      if (sock && !sock.destroyed) {
        try { sock.destroy() } catch {}
      }
      await raceWithTimeout(closedPromise, graceful ? 8000 : 1500)
      if (proc.exitCode === null && proc.signalCode === null && !spawnError) {
        quitMethod = 'sigterm'
        try { proc.kill('SIGTERM') } catch {}
        await raceWithTimeout(closedPromise, 3000)
      }
      if (proc.exitCode === null && proc.signalCode === null && !spawnError) {
        quitMethod = 'sigkill'
        try { proc.kill('SIGKILL') } catch {}
      }
    } else if (sock && !sock.destroyed) {
      try { sock.destroy() } catch {}
    }
    await raceWithTimeout(closedPromise.catch(() => {}), 3000)
    return {
      code: proc?.exitCode ?? null,
      signal: proc?.signalCode ?? null,
      quitMethod,
      durationMs: Date.now() - startMs,
    }
  }
  const close = (opts) => (cleanupPromise ??= doCleanup(opts))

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
    await close({ graceful: false })
    throw err
  }
}

async function waitForOverlayReady(firefox, expectedBridgePort, label) {
  return waitUntil(async () => {
    return firefox.callChrome((expPort) => {
      if (window.__egdeskQaLoaderError) {
        throw new Error(`Overlay loader threw: ${window.__egdeskQaLoaderError}`)
      }
      const egd = window.__egdesk || null
      const canvas = document.getElementById('egd-canvas-layer')
      const sse = egd?.browserAgentTools?.rootSseReady?.() || null
      if (!egd || !canvas || !sse?.sourceReady) return null
      const bridgePortPref = (() => {
        try { return Services.prefs.getIntPref('egdesk.bridge.port', 0) } catch { return 0 }
      })()
      if (expPort && bridgePortPref !== expPort) return null
      return {
        loaderRan: Boolean(window.__egdeskQaLoaderRan),
        docUri: document.documentURI,
        hasCanvasLayer: Boolean(canvas && canvas.isConnected),
        sseReady: sse,
        designVirtualOn: document.documentElement.classList.contains('egd-design-virtual'),
        bridgePortPref,
        initialBrowserFocus: Boolean(egd.state?.surface?.initialBrowserFocus),
        deskStoreStatus: egd.deskSession?.storeStatus?.() || null,
        hasDeskTools: Boolean(egd.state?.deskTools?.execute && egd.state?.deskTools?.inspect),
        hasSpatialStoryline: Boolean(egd.state?.spatialStoryline?.register),
        hasEntityFrames: Boolean(egd.state?.entityFrames?.promoteSubject),
        hasCanvasConnectors: Boolean(egd.state?.canvasConnectors?.add),
        hasVpcHost: Boolean(egd.state?.vpcHost?.fetchSessions && egd.state?.vpcHost?.renderHostSwitchPill),
        widgetCardCount: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
        browserCardCount: document.querySelectorAll('#egd-canvas-layer > .egd-browser-card').length,
      }
    }, expectedBridgePort)
  }, { timeoutMs: 30000, intervalMs: 120, label })
}

// ============================================================================
// 3. Wave 30 Heterogeneous Korean Visual Widget Specs
// ============================================================================

const W1_ID = 'w30-w1-graph'
const W2_ID = 'w30-w2-metrics'
const W3_ID = 'w30-w3-quadrant'
const W4_ID = 'w30-w4-timeline'
const W5_ID = 'w30-w5-postrestart'
const CORE_FRAME_ID = 'w30-frame-core'

const W1_GRAPH_SPEC = Object.freeze({
  id: 'w30-spec-graph',
  widgetType: 'diagram',
  variant: 'graph',
  title: '냉재기동 영속성 아키텍처',
  subtitle: '프로필 · 브리지 · 온톨로지 · 가상 PC 복구 흐름',
  nodes: [
    { id: 'n_desk', label: '데스크 스냅샷', sublabel: '카드·프레임·커넥터', tone: 'primary' },
    { id: 'n_metrics', label: '지표 보드 이동', sublabel: '클릭·Enter 포커스', cardId: W2_ID, tone: 'good' },
    { id: 'n_vpc', label: '가상 PC 레지스트리', sublabel: '활성·정리 상태 보존', tone: 'warn' },
    { id: 'n_onto', label: '소유자 온톨로지', sublabel: 'P15 출처 영구 보존', tone: 'neutral' },
  ],
  edges: [
    { from: 'n_desk', to: 'n_metrics', label: '좌표 복원' },
    { from: 'n_desk', to: 'n_vpc', label: '세션 동기화' },
    { from: 'n_vpc', to: 'n_onto', label: '사실 보존' },
  ],
})

const W2_METRICS_V1_SPEC = Object.freeze({
  id: 'w30-spec-metrics-v1',
  widgetType: 'chart',
  variant: 'bar',
  title: '재기동 검증 핵심 지표 (초기안)',
  subtitle: '1차 부팅 초기 측정치',
  unit: '%',
  max: 100,
  items: [
    { label: '위젯 복원 정합성', value: 84, valueText: '84%', caption: '초기 검증 전', tone: 'primary' },
    { label: '가상 PC 격리 필터', value: 88, valueText: '88%', caption: '세션 확인 대기', tone: 'warn' },
    { label: '시각 감사 통과율', value: 90, valueText: '90%', caption: '1차 점검 기준', tone: 'neutral' },
  ],
})

// Intermediate cross-type spec to exercise #W31-8 badge/class/chrome sync cleanly before settling on final chart:bar v2
const W2_INTERMEDIATE_COMPARE_SPEC = Object.freeze({
  id: 'w30-spec-metrics-mid-compare',
  widgetType: 'compare',
  variant: 'side-by-side',
  title: '재기동 검증 핵심 지표 (중간 비교)',
  subtitle: '제자리 유형 전환 배지·클래스·크롬 동기화 확인',
  left: { heading: '초기안(v1)', points: ['위젯 정합성 84%', '격리 필터 88%', '시각 감사 90%'] },
  right: { heading: '최종 목표(v2)', points: ['위젯 정합성 100%', '격리 필터 100%', '시각 감사 100%'] },
})

const W2_METRICS_V2_SPEC = Object.freeze({
  id: 'w30-spec-metrics-v2',
  widgetType: 'chart',
  variant: 'bar',
  title: '재기동 검증 핵심 지표 (갱신본)',
  subtitle: '제자리 갱신 완료 · 냉재기동 후 보존 대상',
  unit: '%',
  max: 100,
  items: [
    { label: '위젯 복원 정합성', value: 100, valueText: '100%', caption: '좌표 오차 2px 이내', tone: 'good' },
    { label: '가상 PC 격리 필터', value: 100, valueText: '100%', caption: '정리 세션 전환 제외', tone: 'primary' },
    { label: '시각 감사 통과율', value: 99, valueText: '99%', caption: 'Layer A 결함 0건', tone: 'good' },
  ],
})

const W3_QUADRANT_SPEC = Object.freeze({
  id: 'w30-spec-quadrant',
  widgetType: 'compare',
  variant: 'quadrant',
  title: '영속성 복구 우선순위 2×2',
  subtitle: '사용자 작업 연속성 영향 대비 복구 신뢰도',
  xLabel: '작업 연속성 영향',
  yLabel: '복구 신뢰도',
  quadrants: ['관찰 항목', '핵심 영속', '보조 항목', '강화 대상'],
  points: [
    { id: 'qp_widget', label: '시각 위젯', x: 88, y: 86, tone: 'good' },
    { id: 'qp_frame', label: '묶음·커넥터', x: 82, y: 78, tone: 'primary' },
    { id: 'qp_vpc', label: '가상 PC 출처', x: 84, y: 34, tone: 'warn' },
    { id: 'qp_cache', label: '임시 캐시', x: 24, y: 28, tone: 'neutral' },
  ],
})

const W4_TIMELINE_SPEC = Object.freeze({
  id: 'w30-spec-timeline',
  widgetType: 'diagram',
  variant: 'timeline',
  title: '냉재기동 복구 절차 타임라인',
  subtitle: '1차 구성 → 정상 종료 → 2차 복원 → 신규 배치',
  items: [
    { id: 't1', time: '1단계', title: '작업공간 구성 및 저장', detail: '4종 위젯·묶음·커넥터·가상 PC 반영', status: 'done' },
    { id: 't2', time: '2단계', title: 'Firefox·브리지 완전 종료', detail: '잠금 파일 0건 · 정상 종료 코드 0', status: 'done' },
    { id: 't3', time: '3단계', title: '동일 프로필·데이터 재기동', detail: '신규 포트 P2/M2 자동 복원 검증', status: 'active' },
    { id: 't4', time: '4단계', title: '재기동 후 맥락 배치', detail: '5번째 위젯 0px² 무겹침 확인', status: 'pending' },
  ],
})

const W5_POST_RESTART_TABLE_SPEC = Object.freeze({
  id: 'w30-spec-postrestart-table',
  widgetType: 'compare',
  variant: 'table',
  title: '재기동 후 신규 맥락 위젯',
  subtitle: '복원된 보드 지형을 읽고 0px² 무겹침 배치',
  columns: ['복원 영역', '검증 결과'],
  rows: [
    {
      label: '4종 시각 위젯',
      recommended: true,
      cells: [
        { text: '유형·제목·갱신본 일치', tone: 'primary' },
        { text: '통과', tone: 'good' },
      ],
    },
    {
      label: '묶음·커넥터',
      cells: [
        { text: '프레임·2개 연결선 보존', tone: 'primary' },
        { text: '통과', tone: 'good' },
      ],
    },
    {
      label: '가상 PC·온톨로지',
      cells: [
        { text: '활성 유지·정리 차단·P15', tone: 'primary' },
        { text: '통과', tone: 'good' },
      ],
    },
  ],
})

// ============================================================================
// MAIN TEST: Wave 30 Full 2-Process Real-Firefox + Real-Bridge Cold-Restart E2E
// ============================================================================

test(
  'Wave 30: Full 2-Process Real-Firefox + Real-Bridge Cold-Restart Persistence E2E (Boot 1 -> Clean Shutdown -> Boot 2)',
  { timeout: 180000 },
  async (t) => {
    const tempRoot = createPrivateTmpDir('wave30-d8-')
    const dataDir = path.join(tempRoot, 'bridge-data')
    fs.mkdirSync(dataDir, { mode: 0o700 })

    let profile = null
    let bridge1 = null
    let firefox1 = null
    let bridge2 = null
    let firefox2 = null

    try {
      // ======================================================================
      // PHASE 1: BOOT 1 (1440x900, dynamic P1 & M1, EGDESK_VPC=1)
      // ======================================================================
      const port1 = await reserveFreeLoopbackPort()
      const appPort1 = await reserveFreeLoopbackPort(new Set([port1]))
      const loaderDir = writeIsolatedLoaderDir(tempRoot)
      const prepared = prepareIsolatedOverlayProfile({ loaderDir, bridgePort: port1 })
      profile = prepared.profile

      const ontologyBinding = prepareOntologyProfileBinding({ profilePath: profile, dataDir })
      const ontoHeaders = {
        'x-egdesk-ontology-profile': ontologyBinding.profileId,
        'x-egdesk-ontology-token': ontologyBinding.token,
      }

      const b1Start = Date.now()
      bridge1 = await spawnIsolatedBridge({
        dataDir,
        bridgePort: port1,
        appServerPort: appPort1,
        firefoxProfile: profile,
      })
      const bridge1BootMs = Date.now() - b1Start
      assert.equal(bridge1.health.ok, true)
      assert.equal(bridge1.health.deskTools, true)
      assert.equal(bridge1.health.deskStorageReady, true, 'Bridge #1 desk store MUST be ready')
      assert.equal(bridge1.health.vpc?.ready, true, 'Bridge #1 VPC registry MUST be ready')
      assert.equal(bridge1.health.ontology?.ready, true, 'Bridge #1 ontology MUST be ready')

      const ff1Start = Date.now()
      firefox1 = await launchRealOverlayFirefox({ profile, width: 1440, height: 900 })
      const boot1State = await waitForOverlayReady(firefox1, port1, 'Boot 1 Firefox overlay + live SSE ready')
      const ff1BootMs = Date.now() - ff1Start
      const marionettePort1 = firefox1.marionettePort

      assert.equal(boot1State.docUri, 'chrome://browser/content/browser.xhtml')
      assert.equal(boot1State.designVirtualOn, true)
      assert.equal(boot1State.bridgePortPref, port1)
      assert.equal(boot1State.hasDeskTools, true)
      assert.equal(boot1State.hasEntityFrames, true)
      assert.equal(boot1State.hasCanvasConnectors, true)
      assert.equal(boot1State.hasSpatialStoryline, true)
      assert.equal(boot1State.hasVpcHost, true)

      // Enter Desk mode cleanly on initial fresh boot & close initial start browser card, reset camera to unity
      await firefox1.callChrome(() => {
        window.__egdesk.surface.enterDesk()
        for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))) {
          try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
        }
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
      })

      // Wait for Desk store handshake to reach 'ready' on Boot 1
      await waitUntil(async () => {
        const st = await firefox1.callChrome(() => window.__egdesk.deskSession.storeStatus())
        return st?.ready === true ? st : null
      }, { timeoutMs: 15000, intervalMs: 100, label: 'Boot 1 Desk store handshake ready' })

      const mcp1 = createEgdeskMcpServer({ baseUrl: bridge1.baseUrl, timeoutMs: 15000 })
      const guide1 = parseMcpToolJson(await mcp1.callTool('egdesk', {}))
      const sessionToken1 = guide1.sessionToken
      assert.ok(typeof sessionToken1 === 'string' && sessionToken1.startsWith('egd-sess-'))

      const spawnWidget = async (mcp, sessionToken, { id, spec, placementIntent, undoGroupId, label }) => {
        const res = await mcp.callTool('egdesk', {
          action: 'desk_annotate',
          args: {
            kind: 'widget',
            ...(id ? { id } : {}),
            spec,
            placementIntent,
            autoAvoidOverlap: true,
            ...(undoGroupId ? { undoGroupId } : {}),
          },
          sessionToken,
        })
        assert.notEqual(res.isError, true, `Spawn/Update ${label} failed: ${res.content?.[0]?.text}`)
        const parsed = parseMcpToolJson(res)
        assert.equal(parsed.ok, true, `${label} must return ok=true`)
        return parsed
      }

      // 1a. Spawn Widget 1 (diagram:graph) & Widget 2 v1 (chart:bar) via desk_annotate(placementIntent)
      const w1Res = await spawnWidget(mcp1, sessionToken1, {
        id: W1_ID,
        spec: W1_GRAPH_SPEC,
        placementIntent: { relation: 'auto', topic: '냉재기동 영속성 아키텍처' },
        label: 'Widget 1 (diagram:graph)',
      })
      assert.equal(w1Res.createdId, W1_ID)
      assert.equal(w1Res.placementDecision?.overlapPx2, 0)

      const w2v1Res = await spawnWidget(mcp1, sessionToken1, {
        id: W2_ID,
        spec: W2_METRICS_V1_SPEC,
        placementIntent: {
          anchorIds: [W1_ID],
          relation: 'explain-anchor',
          preferredSide: 'right',
          topic: '재기동 검증 핵심 지표',
        },
        label: 'Widget 2 v1 (chart:bar)',
      })
      assert.equal(w2v1Res.createdId, W2_ID)
      assert.equal(w2v1Res.placementDecision?.overlapPx2, 0)

      // Verify #W31-6 WCAG interactive flow node on Widget 1 (Boot 1)
      const w1A11yBoot1 = await firefox1.callChrome((w1Id) => {
        const card = document.getElementById(w1Id)
        const nodes = Array.from(card.querySelectorAll('.egd-widget-flow-node'))
        const interactive = nodes.find(n => n.getAttribute('data-egd-va-id') === 'n_metrics')
        const staticNode = nodes.find(n => n.getAttribute('data-egd-va-id') === 'n_desk')
        return {
          totalNodes: nodes.length,
          interactive: interactive ? {
            tabindex: interactive.getAttribute('tabindex'),
            role: interactive.getAttribute('role'),
            ariaLabel: interactive.getAttribute('aria-label'),
            hasInteractiveClass: interactive.classList.contains('egd-widget-flow-node-interactive'),
            cursor: interactive.style.cursor,
          } : null,
          staticNode: staticNode ? {
            tabindex: staticNode.getAttribute('tabindex'),
            role: staticNode.getAttribute('role'),
            hasInteractiveClass: staticNode.classList.contains('egd-widget-flow-node-interactive'),
          } : null,
        }
      }, W1_ID)
      assert.equal(w1A11yBoot1.totalNodes, 4)
      assert.equal(w1A11yBoot1.interactive?.tabindex, '0', '#W31-6: clickable flow node must have tabindex="0"')
      assert.equal(w1A11yBoot1.interactive?.role, 'button', '#W31-6: clickable flow node must have role="button"')
      assert.equal(w1A11yBoot1.interactive?.ariaLabel, '지표 보드 이동 카드로 이동')
      assert.equal(w1A11yBoot1.interactive?.hasInteractiveClass, true)
      assert.equal(w1A11yBoot1.staticNode?.tabindex, null, 'Non-clickable flow node must NOT be a tab stop')
      assert.equal(w1A11yBoot1.staticNode?.role, null)

      // 1b. Update Widget 2 in-place (`updateCardId` + `undoGroupId`) & verify #W31-8 badge/class/chrome sync!
      const w2MidRes = await spawnWidget(mcp1, sessionToken1, {
        spec: W2_INTERMEDIATE_COMPARE_SPEC,
        placementIntent: {
          relation: 'update-existing',
          updateExistingCandidate: W2_ID,
          topic: '재기동 검증 핵심 지표',
        },
        undoGroupId: 'w30-ugrp-w2-mid',
        label: 'Widget 2 intermediate cross-type update (#W31-8)',
      })
      assert.equal(w2MidRes.updatedExisting, true)
      assert.equal(w2MidRes.createdId, W2_ID)
      assert.equal(w2MidRes.placementDecision?.updateCardId, W2_ID)

      const w2MidCheck = await firefox1.callChrome((w2Id) => {
        const card = document.getElementById(w2Id)
        const chromeItem = document.querySelector(`#egd-card-chrome-layer [data-card-id="${CSS.escape(w2Id)}"]`)
        return {
          badge: card.querySelector('.egd-widget-card-kind-badge')?.textContent || '',
          hasChartClass: card.classList.contains('egd-widget-card-chart'),
          hasCompareClass: card.classList.contains('egd-widget-card-compare'),
          datasetType: card.dataset.widgetType,
          chromeText: chromeItem?.textContent || '',
        }
      }, W2_ID)
      assert.equal(w2MidCheck.badge, '비교', '#W31-8: cross-type update must sync badge to 비교')
      assert.equal(w2MidCheck.hasChartClass, false, '#W31-8: old egd-widget-card-chart class must be removed')
      assert.equal(w2MidCheck.hasCompareClass, true, '#W31-8: new egd-widget-card-compare class must be added')
      assert.equal(w2MidCheck.datasetType, 'compare')
      assert.ok(w2MidCheck.chromeText.includes('재기동 검증 핵심 지표 (중간 비교)'), '#W31-8: Layer-2 chrome bar must sync title immediately')

      // Final in-place update back to chart:bar v2 (final persisted Widget 2 state!)
      const w2FinalRes = await spawnWidget(mcp1, sessionToken1, {
        spec: W2_METRICS_V2_SPEC,
        placementIntent: {
          relation: 'update-existing',
          updateExistingCandidate: W2_ID,
          topic: '재기동 검증 핵심 지표',
        },
        undoGroupId: 'w30-ugrp-w2-final',
        label: 'Widget 2 final chart:bar v2 update',
      })
      assert.equal(w2FinalRes.updatedExisting, true)
      assert.equal(w2FinalRes.createdId, W2_ID)
      assert.equal(w2FinalRes.placementDecision?.updateCardId, W2_ID)
      assert.equal(w2FinalRes.undoGroupId, 'w30-ugrp-w2-final')

      const w2FinalCheck = await firefox1.callChrome((w2Id) => {
        const card = document.getElementById(w2Id)
        const chromeItem = document.querySelector(`#egd-card-chrome-layer [data-card-id="${CSS.escape(w2Id)}"]`)
        return {
          totalWidgets: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          badge: card.querySelector('.egd-widget-card-kind-badge')?.textContent || '',
          title: card.querySelector('.egd-widget-card-title')?.textContent || '',
          hasChartClass: card.classList.contains('egd-widget-card-chart'),
          hasCompareClass: card.classList.contains('egd-widget-card-compare'),
          datasetType: card.dataset.widgetType,
          datasetVariant: card.dataset.widgetVariant,
          chromeText: chromeItem?.textContent || '',
        }
      }, W2_ID)
      assert.equal(w2FinalCheck.totalWidgets, 2, 'In-place updates must keep exactly 2 widget cards before W3/W4')
      assert.equal(w2FinalCheck.badge, '차트', '#W31-8: final update must restore badge to 차트')
      assert.equal(w2FinalCheck.title, W2_METRICS_V2_SPEC.title)
      assert.equal(w2FinalCheck.hasChartClass, true)
      assert.equal(w2FinalCheck.hasCompareClass, false)
      assert.equal(w2FinalCheck.datasetType, 'chart')
      assert.equal(w2FinalCheck.datasetVariant, 'bar')
      assert.ok(w2FinalCheck.chromeText.includes(W2_METRICS_V2_SPEC.title), '#W31-8: Layer-2 chrome bar must sync final v2 title')

      // 1c. Arrange W1 & W2 cleanly side-by-side and group into an Entity Frame via desk_arrange(placements + frames)
      //     BEFORE spawning W3 & W4 so EGDeskCanvasLayout routes W3 & W4 cleanly outside the Entity Frame (0px² intrusion)!
      const pairWidths = await firefox1.callChrome((id1) => {
        const el1 = document.getElementById(id1)
        return { w1Width: Math.round(parseFloat(el1.style.width) || el1.offsetWidth || 440) }
      }, W1_ID)
      const frameCreateRes = await mcp1.callTool('egdesk', {
        action: 'desk_arrange',
        args: {
          placements: [
            { cardId: W1_ID, x: 160, y: 150 },
            { cardId: W2_ID, x: 160 + pairWidths.w1Width + 140, y: 150 },
          ],
          frames: [{
            action: 'create',
            frameId: CORE_FRAME_ID,
            label: '영속 핵심 검증 묶음',
            cardIds: [W1_ID, W2_ID],
          }],
        },
        sessionToken: sessionToken1,
      })
      assert.notEqual(frameCreateRes.isError, true, `Entity Frame create failed: ${frameCreateRes.content?.[0]?.text}`)
      const frameCreateBody = parseMcpToolJson(frameCreateRes)
      assert.equal(frameCreateBody.ok, true)
      assert.equal(frameCreateBody.frameIds?.length, 1)
      const createdFrameId = frameCreateBody.frameIds[0]

      // 1d. Spawn Widget 3 (compare:quadrant) & Widget 4 (diagram:timeline) via desk_annotate(placementIntent)
      //     — contextual solver must place both cleanly outside the Entity Frame with 0px² overlap!
      const w3Res = await spawnWidget(mcp1, sessionToken1, {
        id: W3_ID,
        spec: W3_QUADRANT_SPEC,
        placementIntent: {
          anchorIds: [W2_ID],
          relation: 'explain-anchor',
          preferredSide: 'right',
          topic: '영속성 복구 우선순위',
        },
        label: 'Widget 3 (compare:quadrant)',
      })
      assert.equal(w3Res.createdId, W3_ID)
      assert.equal(w3Res.placementDecision?.overlapPx2, 0)

      const w4Res = await spawnWidget(mcp1, sessionToken1, {
        id: W4_ID,
        spec: W4_TIMELINE_SPEC,
        placementIntent: {
          anchorIds: [W3_ID],
          relation: 'extend-flow',
          preferredSide: 'below',
          topic: '냉재기동 복구 절차',
        },
        label: 'Widget 4 (diagram:timeline)',
      })
      assert.equal(w4Res.createdId, W4_ID)
      assert.equal(w4Res.placementDecision?.overlapPx2, 0)

      // Prove W3 and W4 have 0px² overlap with the Entity Frame AND with each other
      const boot1FrameClearance = await firefox1.callChrome((w3Id, w4Id, fid) => {
        const readCardWorld = (id) => {
          const el = document.getElementById(id)
          const x = parseFloat(el.style.left) || 0
          const y = parseFloat(el.style.top) || 0
          const w = parseFloat(el.style.width) || el.offsetWidth || 0
          const h = parseFloat(el.style.height) || el.offsetHeight || 0
          return { x, y: y - 32, width: w, height: h + 32 }
        }
        const f = window.__egdesk.state.entityFrames.listFrames().find(x => (x.frameId || x.id) === fid)
        return {
          totalWidgets: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          w3: readCardWorld(w3Id),
          w4: readCardWorld(w4Id),
          frameBounds: f?.bounds || null,
        }
      }, W3_ID, W4_ID, createdFrameId)
      assert.equal(boot1FrameClearance.totalWidgets, 4)
      assert.ok(boot1FrameClearance.frameBounds)
      assert.equal(rectOverlapAreaPx2(boot1FrameClearance.w3, boot1FrameClearance.frameBounds), 0, 'W3 must have 0px² overlap with Entity Frame')
      assert.equal(rectOverlapAreaPx2(boot1FrameClearance.w4, boot1FrameClearance.frameBounds), 0, 'W4 must have 0px² overlap with Entity Frame')
      assert.equal(rectOverlapAreaPx2(boot1FrameClearance.w3, boot1FrameClearance.w4), 0, 'W3 and W4 must have 0px² overlap')

      // 1e. Connect Widgets with 2 labeled Magnetic Connectors via desk_connect (+ empty-label negative control)
      const conn1Res = await mcp1.callTool('egdesk', {
        action: 'desk_connect',
        args: { from: W1_ID, to: W2_ID, label: '지표 연동', kind: 'flow', state: 'active' },
        sessionToken: sessionToken1,
      })
      assert.notEqual(conn1Res.isError, true, `Connector 1 failed: ${conn1Res.content?.[0]?.text}`)
      const conn1Body = parseMcpToolJson(conn1Res)
      assert.equal(conn1Body.ok, true)
      assert.equal(conn1Body.connector?.label, '지표 연동')

      const conn2Res = await mcp1.callTool('egdesk', {
        action: 'desk_connect',
        args: { from: W2_ID, to: W3_ID, label: '우선순위 연계', kind: 'causal', state: 'idle' },
        sessionToken: sessionToken1,
      })
      assert.notEqual(conn2Res.isError, true, `Connector 2 failed: ${conn2Res.content?.[0]?.text}`)
      const conn2Body = parseMcpToolJson(conn2Res)
      assert.equal(conn2Body.ok, true)
      assert.equal(conn2Body.connector?.label, '우선순위 연계')

      const emptyArrowRes = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/desk/connect', {
        from: W3_ID,
        to: W4_ID,
        label: '   ',
      })
      assert.equal(emptyArrowRes.status, 400, 'Decorative empty-label connector must return HTTP 400')
      assert.equal(emptyArrowRes.json?.reason, 'decorative-arrow-blocked')

      // 1e. Register opt-in Storyline tour via desk_choreograph -> assert cameraMoved === false
      const camBeforeChoreo = await firefox1.callChrome(() => ({
        zoom: window.__egdesk.state.zoom,
        pan: { x: window.__egdesk.state.pan?.x || 0, y: window.__egdesk.state.pan?.y || 0 },
      }))
      const choreoRes = await mcp1.callTool('egdesk', {
        action: 'desk_choreograph',
        args: {
          title: '냉재기동 영속성 투어',
          steps: [
            { targetId: createdFrameId, targetKind: 'frame', zoom: 'meso', caption: '1단계: 핵심 검증 묶음 확인' },
            { targetId: W3_ID, targetKind: 'card', zoom: 'micro', caption: '2단계: 복구 우선순위 사분면 점검' },
            { targetId: W4_ID, targetKind: 'card', zoom: 'micro', caption: '3단계: 냉재기동 절차 타임라인 확인' },
          ],
        },
        sessionToken: sessionToken1,
      })
      assert.notEqual(choreoRes.isError, true, `desk_choreograph failed: ${choreoRes.content?.[0]?.text}`)
      const choreoBody = parseMcpToolJson(choreoRes)
      assert.equal(choreoBody.ok, true)
      assert.equal(choreoBody.cameraMoved, false, 'desk_choreograph MUST NOT hijack camera')
      assert.equal(choreoBody.storyline?.steps?.length, 3)

      const camAfterChoreo = await firefox1.callChrome(() => ({
        zoom: window.__egdesk.state.zoom,
        pan: { x: window.__egdesk.state.pan?.x || 0, y: window.__egdesk.state.pan?.y || 0 },
        playing: window.__egdesk.state.spatialStoryline?.isPlaying?.() === true,
        hudVisible: Boolean(document.getElementById('egd-storyline-hud') && !document.getElementById('egd-storyline-hud').hidden),
      }))
      assert.deepEqual({ zoom: camAfterChoreo.zoom, pan: camAfterChoreo.pan }, camBeforeChoreo)
      assert.equal(camAfterChoreo.playing, false)
      assert.equal(camAfterChoreo.hudVisible, true)

      // 1f. Create 2 live VPC sessions via /v1/vpc/sessions, propose F_active & F_purged, purge vpc:persist-purged
      const vpcActiveCreate = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:persist-active',
        label: '영속 활성 가상 PC',
        agentProfileId: 'persist-auditor',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: {
          allowTools: ['file_list', 'ontology_propose'],
          allowBoardIds: ['board-w30'],
        },
      })
      assert.equal(vpcActiveCreate.status, 201, `Create vpc:persist-active failed: ${vpcActiveCreate.text}`)

      const vpcPurgedCreate = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:persist-purged',
        label: '영속 정리 가상 PC',
        agentProfileId: 'persist-cleaner',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: {
          allowTools: ['file_list', 'ontology_propose'],
          allowBoardIds: ['board-w30'],
        },
      })
      assert.equal(vpcPurgedCreate.status, 201, `Create vpc:persist-purged failed: ${vpcPurgedCreate.text}`)

      // Seed isolated VPC transcript SQLite files on disk so P15 source-resolve authentically distinguishes
      // live active transcript vs physically purged transcript across cold restart.
      const vpcChatDir = path.join(dataDir, 'chat')
      fs.mkdirSync(vpcChatDir, { recursive: true, mode: 0o700 })
      const activeTxPath = path.join(vpcChatDir, 'vpc-persist-active.sqlite')
      const purgedTxPath = path.join(vpcChatDir, 'vpc-persist-purged.sqlite')
      fs.writeFileSync(activeTxPath, Buffer.from('SQLite format 3\0wave30-persist-active'), { mode: 0o600 })
      fs.writeFileSync(purgedTxPath, Buffer.from('SQLite format 3\0wave30-persist-purged'), { mode: 0o600 })

      const fActivePropose = await bridgeJsonRequest(
        bridge1.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Apersist-active/ontology/propose',
        {
          fact: {
            newConcept: {
              label: 'Wave30 영속 검증',
              body: '냉재기동 전후 가상 PC 세션 및 소유자 온톨로지 영속성 검증',
            },
            label: '활성 가상 PC 사실 F_active',
            text: '영속 활성 가상 PC가 제안한 사실은 냉재기동 이후에도 active 출처로 유지된다.',
            displayFact: 'F_active: 냉재기동 후 active 출처 유지',
          },
          transcriptRef: { threadId: 'vpc-persist-active-t1', seq: 1 },
        },
      )
      assert.equal(fActivePropose.status, 200, `Propose F_active failed: ${fActivePropose.text}`)
      assert.equal(fActivePropose.json?.ok, true)
      const fActiveNodeId = fActivePropose.json.nodeId
      const fActiveChangeId = fActivePropose.json.changeId
      const fActiveProv = fActivePropose.json.provenance
      assert.equal(fActiveProv?.originHost, 'vpc:persist-active')
      assert.equal(fActiveProv?.resourceHost, OWNER_HOST_ID)

      const fPurgedPropose = await bridgeJsonRequest(
        bridge1.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Apersist-purged/ontology/propose',
        {
          fact: {
            newConcept: {
              label: 'Wave30 정리 출처 보존',
              body: '정리된 가상 PC의 사실이 P15 고지와 함께 소유자 온톨로지에 보존됨을 검증',
            },
            label: '정리 가상 PC 사실 F_purged',
            text: '영속 정리 가상 PC가 제안한 사실은 세션 정리 및 냉재기동 후에도 보존된다.',
            displayFact: 'F_purged: 정리 후 P15 출처 보존',
          },
          transcriptRef: { threadId: 'vpc-persist-purged-t1', seq: 1 },
        },
      )
      assert.equal(fPurgedPropose.status, 200, `Propose F_purged failed: ${fPurgedPropose.text}`)
      assert.equal(fPurgedPropose.json?.ok, true)
      const fPurgedNodeId = fPurgedPropose.json.nodeId
      const fPurgedChangeId = fPurgedPropose.json.changeId
      const fPurgedProv = fPurgedPropose.json.provenance
      assert.equal(fPurgedProv?.originHost, 'vpc:persist-purged')
      assert.equal(fPurgedProv?.resourceHost, OWNER_HOST_ID)

      // Purge vpc:persist-purged directly (must also revoke lease per #W29-1)
      const vpcPurgeRes = await bridgeJsonRequest(
        bridge1.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Apersist-purged/purge',
        { reason: 'wave30_before_cold_restart_purge' },
      )
      assert.equal(vpcPurgeRes.status, 200, `Purge vpc:persist-purged failed: ${vpcPurgeRes.text}`)
      assert.equal(vpcPurgeRes.json?.purged, true)
      assert.equal(vpcPurgeRes.json?.deletedCount, 1)
      assert.equal(vpcPurgeRes.json?.notice, VPC_PURGED_SOURCE_NOTICE)
      assert.equal(fs.existsSync(purgedTxPath), false, 'Purged VPC transcript SQLite file must be deleted on disk')
      assert.equal(fs.existsSync(activeTxPath), true, 'Active VPC transcript SQLite file must remain untouched on disk')

      // Refresh VPC switcher pill on Boot 1 rail so Boot 1 screenshot also shows live switcher accurately
      const boot1VpcUi = await firefox1.callChrome(async () => {
        const vpcHost = window.__egdesk.state.vpcHost
        const fetched = await vpcHost.fetchSessions()
        const railLeft = document.querySelector('#egd-desk-rail .egd-rail-left')
        const pill = vpcHost.renderHostSwitchPill(railLeft, fetched.sessions)
        return {
          fetchedOk: fetched.ok,
          hostIds: pill
            ? Array.from(pill.querySelectorAll('.egd-vpc-host-pill-btn')).map(b => b.getAttribute('data-vpc-host-id'))
            : [],
          labels: pill
            ? Array.from(pill.querySelectorAll('.egd-vpc-host-pill-btn')).map(b => b.textContent)
            : [],
        }
      })
      assert.equal(boot1VpcUi.fetchedOk, true)
      assert.deepEqual(boot1VpcUi.hostIds, [OWNER_HOST_ID, 'vpc:persist-active'])
      assert.deepEqual(boot1VpcUi.labels, ['내 PC', '영속 활성 가상 PC'])

      // 1g. Verify desk_audit_visual on ALL 4 widgets passes with 0 defects (at 100% zoom)
      const allFourIds = [W1_ID, W2_ID, W3_ID, W4_ID]
      const auditBoot1Unity = parseMcpToolJson(await mcp1.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardIds: allFourIds,
          goal: 'Wave 30 냉재기동 전 4종 위젯 시각 감사 (100% 줌)',
          runDecisionAudit: false,
        },
        sessionToken: sessionToken1,
      }))
      assert.equal(
        auditBoot1Unity.audit?.geometryAudit?.ok,
        true,
        `Boot 1 (100% zoom) desk_audit_visual MUST have 0 defects: ${JSON.stringify(auditBoot1Unity.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(auditBoot1Unity.audit?.geometryAudit?.defectCount, 0)

      // Fit-frame all 4 widgets + Entity Frame cleanly inside the 1440x900 viewport before saving & capturing Before PNG
      await firefox1.callChrome((ids) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const id of ids) {
          const el = document.getElementById(id)
          if (!el) continue
          const x = parseFloat(el.style.left) || 0
          const y = parseFloat(el.style.top) || 0
          const w = parseFloat(el.style.width) || el.offsetWidth || 400
          const h = parseFloat(el.style.height) || el.offsetHeight || 260
          minX = Math.min(minX, x - 24)
          minY = Math.min(minY, y - 72)
          maxX = Math.max(maxX, x + w + 24)
          maxY = Math.max(maxY, y + h + 24)
        }
        if (Number.isFinite(minX) && Number.isFinite(maxX)) {
          const boxW = Math.max(1, maxX - minX)
          const boxH = Math.max(1, maxY - minY)
          const padLeft = 104
          const padRight = 92
          const padTop = 76
          const padBottom = 112
          const availW = Math.max(320, window.innerWidth - padLeft - padRight)
          const availH = Math.max(240, window.innerHeight - padTop - padBottom)
          const fitZoom = Math.max(0.32, Math.min(1, Math.min(availW / boxW, availH / boxH)))
          const panX = Math.round(padLeft + (availW - boxW * fitZoom) / 2 - minX * fitZoom)
          const panY = Math.round(padTop + (availH - boxH * fitZoom) / 2 - minY * fitZoom)
          window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: panX, y: panY }, zoom: fitZoom }, { immediate: true })
          try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
          try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
          try { window.__egdesk.state.canvasConnectors?.syncAll?.() } catch {}
        }
      }, allFourIds)

      // Also verify desk_audit_visual passes with 0 defects at the saved framed camera pose!
      const auditBoot1Framed = parseMcpToolJson(await mcp1.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardIds: allFourIds,
          goal: 'Wave 30 냉재기동 전 4종 위젯 시각 감사 (저장 카메라 구도)',
          runDecisionAudit: false,
        },
        sessionToken: sessionToken1,
      }))
      assert.equal(
        auditBoot1Framed.audit?.geometryAudit?.ok,
        true,
        `Boot 1 (framed camera) desk_audit_visual MUST have 0 defects: ${JSON.stringify(auditBoot1Framed.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(auditBoot1Framed.audit?.geometryAudit?.defectCount, 0)

      // 1h. Explicitly flush/save Desk snapshot to BOTH prefs.js AND Bridge Desk store (zero debounce race!)
      const explicitSaveResult = await firefox1.callChrome(async () => {
        const persisted = window.__egdesk.deskSession.persist({ reason: 'explicit' })
        try { Services.prefs.savePrefFile(null) } catch {}
        return {
          persisted,
          storeStatus: window.__egdesk.deskSession.storeStatus(),
        }
      })
      assert.equal(explicitSaveResult.persisted, true, 'Explicit deskSession.persist MUST return true')

      // Wait until Bridge #1 `/v1/desk/current` confirms all 4 widgets + Entity Frame + 2 Connectors are committed to SQLite!
      const bridge1DeskCurrent = await waitUntil(async () => {
        const res = await bridgeJsonRequest(bridge1.baseUrl, 'GET', '/v1/desk/current')
        if (!res.ok) return null
        const st = res.json?.state
        const widgetCards = (st?.cards || []).filter(c => c?.type === 'widget')
        const frames = st?.entityFrames?.frames || []
        const conns = st?.canvasConnectors?.connectors || []
        if (widgetCards.length === 4 && frames.length >= 1 && conns.length === 2) {
          return { generation: res.json.generation, state: st }
        }
        return null
      }, { timeoutMs: 12000, intervalMs: 120, label: 'Bridge #1 /v1/desk/current commit of 4 widgets + frame + 2 connectors' })
      assert.ok(bridge1DeskCurrent.generation >= 1, 'Bridge #1 Desk store must record a persisted generation')

      // Capture Before-Restart Real `browser.xhtml` Screenshot
      const beforeShot = await firefox1.takeChromeScreenshot('w30-01-before-cold-restart.png')
      assert.ok(beforeShot.bytes > 20 * 1024, `Before screenshot must be > 20KB (got ${beforeShot.bytes}B)`)
      assert.ok(beforeShot.width >= 1200 && beforeShot.height >= 700, `Unexpected before PNG dims: ${beforeShot.width}x${beforeShot.height}`)

      // Record exact Before-Restart Workspace Snapshot
      const beforeSnapshot = await firefox1.callChrome((ids, fid) => {
        const widgets = {}
        for (const id of ids) {
          const el = document.getElementById(id)
          widgets[id] = {
            id: el.id,
            widgetType: el.dataset.widgetType,
            widgetVariant: el.dataset.widgetVariant,
            title: el.querySelector('.egd-widget-card-title')?.textContent || '',
            badge: el.querySelector('.egd-widget-card-kind-badge')?.textContent || '',
            spec: JSON.parse(JSON.stringify(el._widgetRecord || null)),
            geometry: {
              x: Math.round(parseFloat(el.style.left) || 0),
              y: Math.round(parseFloat(el.style.top) || 0),
              width: Math.round(parseFloat(el.style.width) || el.offsetWidth || 0),
              height: Math.round(parseFloat(el.style.height) || el.offsetHeight || 0),
            },
          }
        }
        const frames = window.__egdesk.state.entityFrames.listFrames()
        const frame = frames.find(f => (f.frameId || f.id) === fid) || frames[0] || null
        const connectors = window.__egdesk.state.canvasConnectors.list().map(c => ({
          id: c.id,
          from: { kind: c.from?.kind, id: c.from?.id },
          to: { kind: c.to?.kind, id: c.to?.id },
          label: c.label,
          kind: c.kind,
          state: c.state,
        }))
        return {
          camera: {
            zoom: window.__egdesk.state.zoom,
            pan: { x: window.__egdesk.state.pan?.x || 0, y: window.__egdesk.state.pan?.y || 0 },
          },
          widgets,
          frame: frame ? {
            frameId: frame.frameId,
            label: frame.label,
            cardIds: [...(frame.cardIds || [])].sort(),
            bounds: frame.bounds ? { ...frame.bounds } : null,
          } : null,
          connectors,
          uncaughtErrors: window.__w30UncaughtErrors || [],
        }
      }, allFourIds, createdFrameId)

      assert.deepEqual(beforeSnapshot.uncaughtErrors, [], 'Boot 1 must have 0 uncaught chrome errors')
      assert.ok(beforeSnapshot.frame, 'Before snapshot must include Entity Frame')
      assert.equal(beforeSnapshot.connectors.length, 2, 'Before snapshot must include 2 Magnetic Connectors')

      // ======================================================================
      // PHASE 2: TRUE COLD SHUTDOWN OF BOTH PROCESSES
      // ======================================================================
      const ff1Pid = firefox1.pid
      const ff1Exit = await firefox1.close({ graceful: true })
      firefox1 = null
      assert.notEqual(ff1Exit.quitMethod, 'sigkill', `Firefox #1 MUST exit cleanly without SIGKILL (got ${JSON.stringify(ff1Exit)})`)
      assert.ok(
        ff1Exit.code !== null || ff1Exit.signal !== null,
        `Firefox #1 PID ${ff1Pid} must have exited cleanly (${JSON.stringify(ff1Exit)})`,
      )

      const br1Pid = bridge1.pid
      const br1Exit = await bridge1.stop()
      bridge1 = null
      assert.notEqual(br1Exit.signal, 'SIGKILL', `Bridge #1 MUST exit cleanly on SIGTERM without SIGKILL (got ${JSON.stringify(br1Exit)})`)
      assert.equal(
        br1Exit.code,
        0,
        `Bridge #1 PID ${br1Pid} MUST exit with code=0 on SIGTERM (got code=${br1Exit.code}, signal=${br1Exit.signal})`,
      )

      // Verify 0 leftover .lock files in dataDir AND 0 Firefox lock files in profileDir!
      const leftoverDataLocks = findLockFilesRecursively(dataDir)
      assert.deepEqual(
        leftoverDataLocks,
        [],
        `Zero .lock files may remain in dataDir after clean Bridge #1 shutdown (found ${JSON.stringify(leftoverDataLocks)})`,
      )
      // Note: on macOS Firefox keeps a 0-byte `.parentlock` inode for fcntl locking even after clean exit,
      // while the `lock` symlink and `parent.lock` MUST be removed on graceful shutdown.
      for (const ffLock of ['parent.lock', 'lock']) {
        assert.equal(
          fs.existsSync(path.join(profile, ffLock)),
          false,
          `Firefox lock file ${ffLock} must be gone after clean Firefox #1 shutdown`,
        )
      }

      // ======================================================================
      // PHASE 3: BOOT 2 (NEW ports P2 & M2 on EXACT SAME profileDir & dataDir)
      // ======================================================================
      const port2 = await reserveFreeLoopbackPort(new Set([port1, appPort1]))
      const appPort2 = await reserveFreeLoopbackPort(new Set([port1, appPort1, port2]))
      assert.notEqual(port2, port1, 'Boot 2 Bridge port P2 MUST differ from Boot 1 P1')

      // Update ONLY user.js with new Bridge port P2 (prefs.js & dataDir stay 100% untouched!)
      retargetProfileForColdRestart(profile, port2)

      // Confirm ontology binding is idempotently preserved on exact same profile + dataDir
      const ontologyBinding2 = prepareOntologyProfileBinding({ profilePath: profile, dataDir })
      assert.equal(ontologyBinding2.profileId, ontologyBinding.profileId)
      assert.equal(ontologyBinding2.token, ontologyBinding.token)

      const b2Start = Date.now()
      bridge2 = await spawnIsolatedBridge({
        dataDir,
        bridgePort: port2,
        appServerPort: appPort2,
        firefoxProfile: profile,
      })
      const bridge2BootMs = Date.now() - b2Start
      assert.equal(bridge2.health.ok, true)
      assert.equal(bridge2.health.deskTools, true)
      assert.equal(bridge2.health.deskStorageReady, true)
      assert.equal(bridge2.health.vpc?.ready, true)
      assert.equal(bridge2.health.ontology?.ready, true)

      const ff2Start = Date.now()
      firefox2 = await launchRealOverlayFirefox({ profile, width: 1440, height: 900 })
      const marionettePort2 = firefox2.marionettePort
      assert.notEqual(marionettePort2, marionettePort1, 'Boot 2 Marionette port M2 MUST differ from Boot 1 M1')

      const boot2State = await waitForOverlayReady(firefox2, port2, 'Boot 2 Firefox overlay + live SSE ready')
      const ff2BootMs = Date.now() - ff2Start
      assert.equal(boot2State.bridgePortPref, port2, 'Boot 2 Firefox must bind to new Bridge port P2')
      assert.equal(boot2State.initialBrowserFocus, false, 'Boot 2 with restored Desk widgets MUST open directly in Desk mode (NOT browser-first focus)')
      assert.equal(boot2State.widgetCardCount, 4, `Boot 2 MUST organically restore all 4 widget cards (got ${boot2State.widgetCardCount})`)

      // Wait for Desk store sync AND organic VPC switcher mount on #egd-desk-rail (NO manual renderHostSwitchPill call!)
      const boot2VpcRailAuto = await waitUntil(async () => {
        return firefox2.callChrome(() => {
          const pill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill')
          if (!pill) return null
          const btns = Array.from(pill.querySelectorAll('.egd-vpc-host-pill-btn'))
          if (btns.length < 2) return null
          return {
            hostIds: btns.map(b => b.getAttribute('data-vpc-host-id')),
            labels: btns.map(b => b.textContent),
            pressed: btns.map(b => b.getAttribute('aria-pressed')),
          }
        })
      }, { timeoutMs: 12000, intervalMs: 120, label: 'Boot 2 automatic #egd-desk-rail VPC switcher restoration' })

      assert.deepEqual(
        boot2VpcRailAuto.hostIds,
        [OWNER_HOST_ID, 'vpc:persist-active'],
        `Boot 2 #egd-desk-rail VPC switcher must auto-show ONLY pc:owner + vpc:persist-active (excluding purged vpc:persist-purged), got ${JSON.stringify(boot2VpcRailAuto)}`,
      )
      assert.deepEqual(boot2VpcRailAuto.labels, ['내 PC', '영속 활성 가상 PC'])

      // Initialize Brand-New Unified MCP #2 talking to Bridge #2 on P2
      const mcp2 = createEgdeskMcpServer({ baseUrl: bridge2.baseUrl, timeoutMs: 15000 })
      const guide2 = parseMcpToolJson(await mcp2.callTool('egdesk', {}))
      const sessionToken2 = guide2.sessionToken
      assert.ok(typeof sessionToken2 === 'string' && sessionToken2.startsWith('egd-sess-'))

      // 3a. Inspect restored workspace in real Firefox #2 DOM + MCP #2 desk_inspect
      const afterSnapshot = await firefox2.callChrome((ids) => {
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
        try { window.__egdesk.state.canvasConnectors?.syncAll?.() } catch {}

        const widgets = {}
        for (const id of ids) {
          const el = document.getElementById(id)
          if (!el) continue
          const chromeItem = document.querySelector(`#egd-card-chrome-layer [data-card-id="${CSS.escape(id)}"]`)
          widgets[id] = {
            id: el.id,
            widgetType: el.dataset.widgetType,
            widgetVariant: el.dataset.widgetVariant,
            title: el.querySelector('.egd-widget-card-title')?.textContent || '',
            badge: el.querySelector('.egd-widget-card-kind-badge')?.textContent || '',
            chromeText: chromeItem?.textContent || '',
            spec: JSON.parse(JSON.stringify(el._widgetRecord || null)),
            geometry: {
              x: Math.round(parseFloat(el.style.left) || 0),
              y: Math.round(parseFloat(el.style.top) || 0),
              width: Math.round(parseFloat(el.style.width) || el.offsetWidth || 0),
              height: Math.round(parseFloat(el.style.height) || el.offsetHeight || 0),
            },
          }
        }
        const frames = window.__egdesk.state.entityFrames.listFrames()
        const frame = frames[0] || null
        const frameDom = frame
          ? document.querySelector(`#egd-entity-frames-layer > .egd-entity-frame[data-frame-id="${CSS.escape(frame.frameId)}"]`)
          : null
        const connectors = window.__egdesk.state.canvasConnectors.list().map(c => ({
          id: c.id,
          from: { kind: c.from?.kind, id: c.from?.id },
          to: { kind: c.to?.kind, id: c.to?.id },
          label: c.label,
          kind: c.kind,
          state: c.state,
        }))
        const connectorSvgPaths = Array.from(document.querySelectorAll('#egd-canvas-connectors-layer path, svg.egd-canvas-connectors-svg path'))
          .map(p => p.getAttribute('d') || '')
          .filter(d => d.trim().length > 0)
        const w1Card = document.getElementById(ids[0])
        const w1Interactive = w1Card?.querySelector('.egd-widget-flow-node[data-egd-va-id="n_metrics"]') || null
        const w1Static = w1Card?.querySelector('.egd-widget-flow-node[data-egd-va-id="n_desk"]') || null
        return {
          totalWidgets: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          camera: {
            zoom: window.__egdesk.state.zoom,
            pan: { x: window.__egdesk.state.pan?.x || 0, y: window.__egdesk.state.pan?.y || 0 },
          },
          widgets,
          frameCount: frames.length,
          frame: frame ? {
            frameId: frame.frameId,
            label: frame.label,
            cardIds: [...(frame.cardIds || [])].sort(),
            bounds: frame.bounds ? { ...frame.bounds } : null,
            domMounted: Boolean(frameDom && frameDom.isConnected),
          } : null,
          connectors,
          connectorSvgPathCount: connectorSvgPaths.length,
          w1Interactive: w1Interactive ? {
            tabindex: w1Interactive.getAttribute('tabindex'),
            role: w1Interactive.getAttribute('role'),
            ariaLabel: w1Interactive.getAttribute('aria-label'),
            hasInteractiveClass: w1Interactive.classList.contains('egd-widget-flow-node-interactive'),
          } : null,
          w1Static: w1Static ? {
            tabindex: w1Static.getAttribute('tabindex'),
            role: w1Static.getAttribute('role'),
          } : null,
          uncaughtErrors: window.__w30UncaughtErrors || [],
        }
      }, allFourIds)

      assert.equal(afterSnapshot.totalWidgets, 4, 'Boot 2 DOM must contain all 4 restored visual widgets')
      assert.deepEqual(afterSnapshot.uncaughtErrors, [], 'Boot 2 must have 0 uncaught chrome errors')

      // Assert exact widget survival: types, variants, Korean titles, in-place updated Widget 2 spec, geometry <= 2px
      const expectedWidgetTypes = {
        [W1_ID]: { type: 'diagram', variant: 'graph', title: W1_GRAPH_SPEC.title, badge: '도식' },
        [W2_ID]: { type: 'chart', variant: 'bar', title: W2_METRICS_V2_SPEC.title, badge: '차트' },
        [W3_ID]: { type: 'compare', variant: 'quadrant', title: W3_QUADRANT_SPEC.title, badge: '비교' },
        [W4_ID]: { type: 'diagram', variant: 'timeline', title: W4_TIMELINE_SPEC.title, badge: '도식' },
      }
      for (const id of allFourIds) {
        const beforeW = beforeSnapshot.widgets[id]
        const afterW = afterSnapshot.widgets[id]
        const exp = expectedWidgetTypes[id]
        assert.ok(afterW, `Widget ${id} MUST be restored after cold restart`)
        assert.equal(afterW.widgetType, exp.type, `Widget ${id} type mismatch`)
        assert.equal(afterW.widgetVariant, exp.variant, `Widget ${id} variant mismatch`)
        assert.equal(afterW.title, exp.title, `Widget ${id} Korean title mismatch`)
        assert.equal(afterW.badge, exp.badge, `Widget ${id} badge mismatch`)
        assert.deepEqual(afterW.spec, beforeW.spec, `Widget ${id} full spec MUST survive cold restart byte-for-byte`)
        assertGeometryClose(afterW.geometry, beforeW.geometry, 2, `Widget ${id}`)
      }
      // Specifically confirm Widget 2 kept its IN-PLACE UPDATED v2 metrics (NOT v1!)
      assert.deepEqual(
        afterSnapshot.widgets[W2_ID].spec.items.map(i => i.value),
        [100, 100, 99],
        'Widget 2 MUST retain its in-place updated v2 metrics after cold restart',
      )

      // Assert #W31-6 clickable flow node survived cold restart & Enter spotlights Widget 2!
      assert.equal(afterSnapshot.w1Interactive?.tabindex, '0')
      assert.equal(afterSnapshot.w1Interactive?.role, 'button')
      assert.equal(afterSnapshot.w1Interactive?.ariaLabel, '지표 보드 이동 카드로 이동')
      assert.equal(afterSnapshot.w1Interactive?.hasInteractiveClass, true)
      assert.equal(afterSnapshot.w1Static?.tabindex, null)
      assert.equal(afterSnapshot.w1Static?.role, null)

      // Assert Entity Frame restored with exact title, member association, mounted DOM & bounds <= 2px!
      assert.equal(afterSnapshot.frameCount, 1, 'Exactly 1 Entity Frame must be restored')
      assert.ok(afterSnapshot.frame && afterSnapshot.frame.domMounted, 'Entity Frame DOM must be mounted after cold restart')
      assert.equal(afterSnapshot.frame.label, '영속 핵심 검증 묶음')
      assert.deepEqual(afterSnapshot.frame.cardIds, [W1_ID, W2_ID].sort())
      assertGeometryClose(afterSnapshot.frame.bounds, beforeSnapshot.frame.bounds, 2, 'Entity Frame bounds')

      // Assert 2 Magnetic Connectors restored with exact labels, endpoints, kind/state, and SVG paths!
      assert.equal(afterSnapshot.connectors.length, 2, 'Exactly 2 Magnetic Connectors must be restored')
      const byLabelAfter = new Map(afterSnapshot.connectors.map(c => [c.label, c]))
      const c1After = byLabelAfter.get('지표 연동')
      const c2After = byLabelAfter.get('우선순위 연계')
      assert.ok(c1After, 'Connector "지표 연동" must survive cold restart')
      assert.deepEqual(c1After.from, { kind: 'card', id: W1_ID })
      assert.deepEqual(c1After.to, { kind: 'card', id: W2_ID })
      assert.equal(c1After.kind, 'flow')
      assert.equal(c1After.state, 'active')
      assert.ok(c2After, 'Connector "우선순위 연계" must survive cold restart')
      assert.deepEqual(c2After.from, { kind: 'card', id: W2_ID })
      assert.deepEqual(c2After.to, { kind: 'card', id: W3_ID })
      assert.equal(c2After.kind, 'causal')
      assert.equal(c2After.state, 'idle')
      assert.ok(afterSnapshot.connectorSvgPathCount >= 2, `Expected >= 2 rendered SVG connector paths after restart (got ${afterSnapshot.connectorSvgPathCount})`)

      // Verify MCP #2 desk_inspect also sees all 4 restored cards live over SSE!
      const inspectAfter = parseMcpToolJson(await mcp2.callTool('egdesk', {
        action: 'desk_inspect',
        args: {},
        sessionToken: sessionToken2,
      }))
      assert.equal(inspectAfter.ok, true)
      assert.equal(inspectAfter.live, true)
      assert.equal(inspectAfter.cards.length, 4)
      for (const id of allFourIds) {
        const cardInfo = inspectAfter.cards.find(c => c.id === id)
        assert.ok(cardInfo, `MCP #2 desk_inspect must include restored card ${id}`)
        assertGeometryClose(cardInfo.geometry, beforeSnapshot.widgets[id].geometry, 2, `MCP inspect ${id}`)
      }

      // 3b. Verify VPC Session Registry + #W29-1 + #W31-7 post-restart enforcement!
      const vpcAllBoot2 = await bridgeJsonRequest(bridge2.baseUrl, 'GET', '/v1/vpc/sessions?includeArchived=1&includePurged=1')
      assert.equal(vpcAllBoot2.status, 200)
      const vpcById = new Map(vpcAllBoot2.json.sessions.map(s => [s.vpcId, s]))
      assert.equal(vpcById.get('vpc:persist-active')?.status, 'active')
      assert.equal(vpcById.get('vpc:persist-active')?.label, '영속 활성 가상 PC')
      assert.equal(vpcById.get('vpc:persist-active')?.revokedAt, null)
      assert.equal(vpcById.get('vpc:persist-active')?.transcriptsPurgedAt, null)
      assert.ok(Number.isFinite(vpcById.get('vpc:persist-purged')?.transcriptsPurgedAt), 'vpc:persist-purged must remain purged after restart')
      assert.ok(Number.isFinite(vpcById.get('vpc:persist-purged')?.revokedAt), '#W29-1: vpc:persist-purged must remain revoked after restart')

      // Negative control post-restart: purged vpc:persist-purged MUST be blocked with HTTP 403 LEASE_REVOKED
      const purgedProposeAfter = await bridgeJsonRequest(
        bridge2.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Apersist-purged/ontology/propose',
        {
          fact: {
            newConcept: { label: '재기동 후 정리 세션 차단', body: '차단 확인' },
            label: '차단되어야 할 사실',
            text: '정리된 세션은 재기동 후에도 쓰기가 차단된다.',
          },
        },
      )
      assert.equal(purgedProposeAfter.status, 403)
      assert.equal(purgedProposeAfter.json?.code, 'LEASE_REVOKED')

      // Test live VPC switcher interaction (#W31-7) in Boot 2 Firefox: click vpc:persist-active -> aria-pressed syncs
      const vpcSwitchBoot2 = await firefox2.callChrome(async () => {
        const vpcHost = window.__egdesk.state.vpcHost
        const pill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill')
        const activeBtn = pill?.querySelector('[data-vpc-host-id="vpc:persist-active"]')
        activeBtn?.click()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const btns = Array.from(pill.querySelectorAll('.egd-vpc-host-pill-btn')).map(b => ({
          hostId: b.getAttribute('data-vpc-host-id'),
          ariaPressed: b.getAttribute('aria-pressed'),
        }))
        return { activeHost: vpcHost.getActiveHost(), btns }
      })
      assert.equal(vpcSwitchBoot2.activeHost, 'vpc:persist-active')
      assert.deepEqual(vpcSwitchBoot2.btns, [
        { hostId: OWNER_HOST_ID, ariaPressed: 'false' },
        { hostId: 'vpc:persist-active', ariaPressed: 'true' },
      ])

      // 3c. Verify Owner Ontology Facts (BOTH F_active and F_purged) survive cold restart intact!
      const graphBoot2 = await bridgeJsonRequest(bridge2.baseUrl, 'GET', '/ontology/graph', undefined, ontoHeaders)
      assert.equal(graphBoot2.status, 200, `Boot 2 GET /ontology/graph failed: ${graphBoot2.text}`)
      const nodesBoot2 = new Map((graphBoot2.json?.nodes || []).map(n => [n.id, n]))
      const logBoot2 = new Map((graphBoot2.json?.membrainLog || []).map(e => [e.changeId, e]))

      const restoredFActive = nodesBoot2.get(fActiveNodeId)
      const restoredFPurged = nodesBoot2.get(fPurgedNodeId)
      assert.ok(restoredFActive, `F_active (${fActiveNodeId}) MUST survive cold restart in GET /ontology/graph`)
      assert.ok(restoredFPurged, `F_purged (${fPurgedNodeId}) MUST survive cold restart in GET /ontology/graph`)
      assert.equal(restoredFActive.label, '활성 가상 PC 사실 F_active')
      assert.equal(restoredFPurged.label, '정리 가상 PC 사실 F_purged')
      assert.equal(logBoot2.get(fActiveChangeId)?.provenance?.originHost, 'vpc:persist-active')
      assert.equal(logBoot2.get(fActiveChangeId)?.provenance?.resourceHost, OWNER_HOST_ID)
      assert.equal(logBoot2.get(fPurgedChangeId)?.provenance?.originHost, 'vpc:persist-purged')
      assert.equal(logBoot2.get(fPurgedChangeId)?.provenance?.resourceHost, OWNER_HOST_ID)

      // Source resolution on Bridge #2 for both F_active and F_purged
      const resolveActive2 = await bridgeJsonRequest(bridge2.baseUrl, 'POST', '/v1/vpc/source-resolve', {
        provenance: fActiveProv,
      })
      assert.equal(resolveActive2.status, 200)
      assert.equal(resolveActive2.json?.source?.available, true)
      assert.equal(resolveActive2.json?.source?.status, 'active')

      const resolvePurged2 = await bridgeJsonRequest(bridge2.baseUrl, 'POST', '/v1/vpc/source-resolve', {
        provenance: fPurgedProv,
      })
      assert.equal(resolvePurged2.status, 200)
      assert.equal(resolvePurged2.json?.source?.available, false)
      assert.equal(resolvePurged2.json?.source?.status, 'purged')
      assert.equal(resolvePurged2.json?.source?.notice, '출처 가상 PC 기록이 정리됨')

      // Verify P15 purged provenance badge renders inside Boot 2 Firefox with exact copy
      const purgedBadgeBoot2 = await firefox2.callChrome((src) => {
        const chip = window.__egdesk.state.vpcHost.formatProvenanceBadge(src)
        return {
          text: chip.textContent,
          statusAttr: chip.getAttribute('data-vpc-provenance-status'),
          hasPurgedClass: chip.classList.contains('egd-vpc-purged-notice'),
          titleAttr: chip.getAttribute('title'),
        }
      }, resolvePurged2.json.source)
      assert.equal(purgedBadgeBoot2.text, '출처 가상 PC 기록이 정리됨')
      assert.equal(purgedBadgeBoot2.statusAttr, 'purged')
      assert.equal(purgedBadgeBoot2.hasPurgedClass, true)
      assert.equal(purgedBadgeBoot2.titleAttr, VPC_ISOLATION_NOTICE)

      // 3d. Post-Restart Live `desk_audit_visual` on all 4 restored widgets passes with 0 defects!
      const auditBoot2Restored = parseMcpToolJson(await mcp2.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardIds: allFourIds,
          goal: 'Wave 30 냉재기동 직후 복원된 4종 위젯 시각 감사',
          runDecisionAudit: false,
        },
        sessionToken: sessionToken2,
      }))
      assert.equal(
        auditBoot2Restored.audit?.geometryAudit?.ok,
        true,
        `Boot 2 restored 4-widget desk_audit_visual MUST have 0 defects: ${JSON.stringify(auditBoot2Restored.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(auditBoot2Restored.audit?.geometryAudit?.defectCount, 0)

      // 3e. Post-Restart New Contextual `desk_annotate(placementIntent)` spawning a 5th widget!
      const w5Res = await spawnWidget(mcp2, sessionToken2, {
        id: W5_ID,
        spec: W5_POST_RESTART_TABLE_SPEC,
        placementIntent: {
          anchorIds: [W3_ID],
          relation: 'explain-anchor',
          topic: '재기동 후 신규 맥락 위젯',
        },
        label: 'Widget 5 (post-restart contextual compare:table)',
      })
      assert.equal(w5Res.createdId, W5_ID)
      assert.equal(w5Res.placementDecision?.overlapPx2, 0, '5th widget placementDecision MUST report 0px² overlap')

      const allFiveIds = [...allFourIds, W5_ID]

      // Verify 0px² overlap in real Firefox #2 DOM against ALL 4 restored widgets, Entity Frame, and HUDs!
      const w5OverlapProof = await firefox2.callChrome((fiveIds, w5Id) => {
        const readRect = (el) => {
          if (!el || el.hidden) return null
          const cs = window.getComputedStyle(el)
          if (cs.display === 'none' || cs.visibility === 'hidden') return null
          const r = el.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) return null
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const zoom = Number.isFinite(window.__egdesk.state.zoom) && window.__egdesk.state.zoom > 0
          ? window.__egdesk.state.zoom
          : 1
        const chromeWorldTop = Math.ceil(32 / Math.max(0.1, Math.min(1, zoom)))
        const worldFootprint = (id) => {
          const el = document.getElementById(id)
          const x = parseFloat(el.style.left) || 0
          const y = parseFloat(el.style.top) || 0
          const w = parseFloat(el.style.width) || el.offsetWidth || 0
          const h = parseFloat(el.style.height) || el.offsetHeight || 0
          return { x, y: y - chromeWorldTop, width: w, height: h + chromeWorldTop }
        }
        const screenFootprint = (id) => {
          const el = document.getElementById(id)
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top - 32, right: r.right, bottom: r.bottom, width: r.width, height: r.height + 32 }
        }
        const frames = window.__egdesk.state.entityFrames.listFrames()
        const frameBounds = frames[0]?.bounds || null
        return {
          totalWidgets: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          w5World: worldFootprint(w5Id),
          w5Screen: screenFootprint(w5Id),
          otherWorld: fiveIds.filter(id => id !== w5Id).map(id => ({ id, rect: worldFootprint(id) })),
          frameBounds,
          huds: {
            rail: readRect(document.getElementById('egd-desk-rail')),
            dock: readRect(document.getElementById('egd-dock')),
            designBar: readRect(document.getElementById('egd-canvas-design-bar')),
          },
        }
      }, allFiveIds, W5_ID)

      assert.equal(w5OverlapProof.totalWidgets, 5)
      for (const other of w5OverlapProof.otherWorld) {
        assert.equal(
          rectOverlapAreaPx2(w5OverlapProof.w5World, other.rect),
          0,
          `Post-restart 5th widget must have 0px² overlap with restored ${other.id} (w5=${JSON.stringify(w5OverlapProof.w5World)}, other=${JSON.stringify(other.rect)})`,
        )
      }
      if (w5OverlapProof.frameBounds) {
        assert.equal(
          rectOverlapAreaPx2(w5OverlapProof.w5World, w5OverlapProof.frameBounds),
          0,
          `Post-restart 5th widget must have 0px² overlap with restored Entity Frame (w5=${JSON.stringify(w5OverlapProof.w5World)}, frame=${JSON.stringify(w5OverlapProof.frameBounds)})`,
        )
      }
      for (const [hudName, hudRect] of Object.entries(w5OverlapProof.huds)) {
        if (hudRect) {
          assert.equal(
            rectOverlapAreaPx2(w5OverlapProof.w5Screen, hudRect),
            0,
            `Post-restart 5th widget must have 0px² HUD overlap with ${hudName} (w5=${JSON.stringify(w5OverlapProof.w5Screen)}, hud=${JSON.stringify(hudRect)})`,
          )
        }
      }

      // Live desk_audit_visual across ALL 5 widgets (4 restored + 1 post-restart contextual) passes with 0 defects!
      const auditBoot2All5 = parseMcpToolJson(await mcp2.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardIds: allFiveIds,
          goal: 'Wave 30 냉재기동 후 5종 위젯 전체 시각 감사',
          runDecisionAudit: false,
        },
        sessionToken: sessionToken2,
      }))
      assert.equal(
        auditBoot2All5.audit?.geometryAudit?.ok,
        true,
        `Boot 2 all-5-widget desk_audit_visual MUST have 0 defects: ${JSON.stringify(auditBoot2All5.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(auditBoot2All5.audit?.geometryAudit?.defectCount, 0)

      // Fit-frame all 5 widgets cleanly for the After-Restart real `browser.xhtml` screenshot
      await firefox2.callChrome((ids) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const id of ids) {
          const el = document.getElementById(id)
          if (!el) continue
          const x = parseFloat(el.style.left) || 0
          const y = parseFloat(el.style.top) || 0
          const w = parseFloat(el.style.width) || el.offsetWidth || 400
          const h = parseFloat(el.style.height) || el.offsetHeight || 260
          minX = Math.min(minX, x - 24)
          minY = Math.min(minY, y - 72)
          maxX = Math.max(maxX, x + w + 24)
          maxY = Math.max(maxY, y + h + 24)
        }
        if (Number.isFinite(minX) && Number.isFinite(maxX)) {
          const boxW = Math.max(1, maxX - minX)
          const boxH = Math.max(1, maxY - minY)
          const padLeft = 104
          const padRight = 92
          const padTop = 76
          const padBottom = 112
          const availW = Math.max(320, window.innerWidth - padLeft - padRight)
          const availH = Math.max(240, window.innerHeight - padTop - padBottom)
          const fitZoom = Math.max(0.32, Math.min(1, Math.min(availW / boxW, availH / boxH)))
          const panX = Math.round(padLeft + (availW - boxW * fitZoom) / 2 - minX * fitZoom)
          const panY = Math.round(padTop + (availH - boxH * fitZoom) / 2 - minY * fitZoom)
          window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: panX, y: panY }, zoom: fitZoom }, { immediate: true })
          try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
          try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
          try { window.__egdesk.state.canvasConnectors?.syncAll?.() } catch {}
        }
      }, allFiveIds)

      // Capture After-Restart Real `browser.xhtml` Screenshot
      const afterShot = await firefox2.takeChromeScreenshot('w30-02-after-cold-restart.png')
      assert.ok(afterShot.bytes > 20 * 1024, `After screenshot must be > 20KB (got ${afterShot.bytes}B)`)
      assert.ok(afterShot.width >= 1200 && afterShot.height >= 700, `Unexpected after PNG dims: ${afterShot.width}x${afterShot.height}`)

      // Also test Enter key activation on Widget 1's restored clickable flow node (#W31-6) after screenshot
      const enterSpotlightBoot2 = await firefox2.callChrome((w1Id, w2Id) => {
        const w1 = document.getElementById(w1Id)
        const nMetrics = w1.querySelector('.egd-widget-flow-node[data-egd-va-id="n_metrics"]')
        nMetrics.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        return {
          activeEntityId: window.__egdesk.state.activeEntityId,
          expectedW2: w2Id,
          uncaughtErrors: window.__w30UncaughtErrors || [],
        }
      }, W1_ID, W2_ID)
      assert.equal(enterSpotlightBoot2.activeEntityId, W2_ID, '#W31-6: pressing Enter on restored flow node must spotlight Widget 2')
      assert.deepEqual(enterSpotlightBoot2.uncaughtErrors, [], 'Boot 2 final check must have 0 uncaught chrome errors')

      t.diagnostic(
        `[Wave 30 Cold Restart E2E] PASS — `
        + `Boot1(bridge=${bridge1BootMs}ms port=${port1}, ff=${ff1BootMs}ms marionette=${marionettePort1}) -> `
        + `Shutdown(ff=${ff1Exit.quitMethod}/${ff1Exit.durationMs}ms, bridge=code:${br1Exit.code}/${br1Exit.durationMs}ms, locks=0) -> `
        + `Boot2(bridge=${bridge2BootMs}ms port=${port2}, ff=${ff2BootMs}ms marionette=${marionettePort2}) | `
        + `4 widgets + Entity Frame + 2 Connectors + VPC switcher + F_active/F_purged + 5th widget 0px² | `
        + `PNGs: ${beforeShot.path} (${beforeShot.bytes}B), ${afterShot.path} (${afterShot.bytes}B)`,
      )
    } finally {
      const ff1Proc = firefox1?.proc || null
      const br1Proc = bridge1?.child || null
      const ff2Proc = firefox2?.proc || null
      const br2Proc = bridge2?.child || null
      try { await firefox1?.close({ graceful: false }) } catch {}
      try { await bridge1?.stop() } catch {}
      try { await firefox2?.close({ graceful: true }) } catch {}
      try { await bridge2?.stop() } catch {}

      removeDirIfOwned(profile, ['egdesk-chat-test-'])
      removeDirIfOwned(tempRoot, ['wave30-d8-'])

      for (const [label, proc] of [['Firefox #1', ff1Proc], ['Bridge #1', br1Proc], ['Firefox #2', ff2Proc], ['Bridge #2', br2Proc]]) {
        if (proc) {
          assert.ok(
            proc.exitCode !== null || proc.signalCode !== null,
            `${label} child process MUST be terminated on teardown`,
          )
        }
      }
      if (profile) {
        assert.equal(fs.existsSync(profile), false, 'Isolated Firefox profile dir MUST be deleted on teardown')
      }
      assert.equal(fs.existsSync(tempRoot), false, 'Isolated temp root dir MUST be deleted on teardown')
    }
  },
)
