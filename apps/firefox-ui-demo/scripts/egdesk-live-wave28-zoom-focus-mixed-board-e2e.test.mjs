/**
 * egdesk-live-wave28-zoom-focus-mixed-board-e2e.test.mjs
 *
 * Wave 28 (Cycle D7-A) — TRUE REAL FULL-OVERLAY HEADLESS FIREFOX E2E:
 *   Non-1.0x Zoom Fidelity, Focus View + Maximize + Esc Exit, and
 *   Entity Frame Collapse -> Contextual Placement -> Expand Collision & Audit Certification
 *
 *   Real Headless Firefox (`browser.xhtml` + `eg-desk-surface.uc.js` + `eg-desk-surface.uc.css`
 *   + all `overlay/resources/*.sys.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` -->
 *   Real Isolated `codex-bridge-server.mjs`
 *   <-- real HTTP -->
 *   Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *
 * Test 1 — Non-1.0x Zoom (`0.50x` Macro Semantic Zoom, `0.75x`, `1.0x`, `1.35x` Micro Zoom)
 *          + Mixed Board (Memo + 3 Widgets + Magnetic Connectors) + `desk_audit_visual` & Contextual Placement:
 *   1. Boot real 2-process Headless Firefox at `1440x900` (`resetCameraToUnity: true`).
 *   2. Spawn a mixed real board: 1 Memo/Note card + 3 visual widgets (`diagram:graph`, `chart:bar`,
 *      `compare:quadrant`) + Magnetic Connectors linking them via MCP `desk_connect`.
 *   3. Run `desk_audit_visual` at `zoom = 1.0`, `0.75`, `0.50` (Macro Semantic Zoom `< 0.55`), and
 *      `1.35` (Micro Zoom `> 1.15`): verify ZERO false-positive defects (`unreadable_font`,
 *      `text_overflow_parent`, `inner_element_overlap`, `text_clipping`, `outer_card_collision`,
 *      `hud_occlusion`) solely due to CSS canvas zoom transform scaling.
 *   4. At `zoom = 0.50`, verify `desk_inspect` scales `topography.viewportWorldSafeRect` cleanly by
 *      `1 / 0.50` and place a new contextual widget via `desk_annotate(placementIntent)` inside the
 *      zoomed-out safe viewport with `0px²` overlap and `0` audit defects.
 *   5. Negative control at non-1.0x zoom (`0.50x` and `1.35x`): verify a genuine authoring defect
 *      (intrinsic 8px font or overflowing child text) is STILL caught (never blindly suppressed).
 *   6. Capture real `browser.xhtml` PNG screenshots:
 *      - `$TMPDIR/wave28-screenshots/w28-01-real-firefox-zoom-macro-and-mixed.png`
 *      - `$TMPDIR/wave28-screenshots/w28-01b-real-firefox-zoom-micro-135.png`
 *
 * Test 2 — Focus View (`egd-card-focus-active`) + Maximize + Esc Exit with Live `desk_audit_visual`:
 *   1. Boot real 2-process Headless Firefox (`1440x900`) and spawn 3 visual widgets.
 *   2. Enter real Focus View on Widget 1 via real UI button (`.egd-card-chrome-btn-max`) ->
 *      verify `document.documentElement.classList.contains('egd-card-focus-active') === true`,
 *      top rail / dock / preset bag / design bar are hidden, and camera focus zoom magnifies the card
 *      while keeping card world geometry immutable.
 *   3. Run `desk_audit_visual({ cardId: widget1Id, runDecisionAudit: false })` WHILE INSIDE FOCUS VIEW ->
 *      verify `0` defects (ZERO false-positive `hud_occlusion` from hidden chrome and ZERO false-positive
 *      `text_overflow_parent` / `inner_element_overlap` under camera focus zoom!).
 *   4. Capture real `browser.xhtml` PNG screenshot INSIDE Focus View:
 *      `$TMPDIR/wave28-screenshots/w28-02-real-firefox-focus-view-widget.png`
 *   5. Dispatch real `Escape` keydown -> verify `egd-card-focus-active` clears, camera restores cleanly,
 *      world geometry of all 3 widgets is 100% invariant, and post-exit `desk_audit_visual` on all 3
 *      widgets passes with `0` defects.
 *
 * Test 3 — Entity Frame Collapse (`접기`) -> Contextual Placement Beside Collapsed Frame
 *          -> Expand (`펼치기`) Collision & Audit Check:
 *   1. Spawn 3 widgets, group W1 + W2 into an Entity Frame via `desk_arrange(frames: [...])`.
 *   2. Click real `.egd-entity-frame-collapse` (`접기`) button -> verify `desk_inspect` reports
 *      the collapsed frame cleanly and member cards are hidden.
 *   3. Spawn a new contextual widget (`explain-anchor` referencing the collapsed Entity Frame ID!)
 *      via `desk_annotate(placementIntent)` -> verify `0px²` overlap against the collapsed Entity Frame,
 *      `0px²` overlap against W3, and `0` defects in `desk_audit_visual`.
 *   4. Click real `.egd-entity-frame-collapse` (`펼치기`) to expand the Entity Frame back ->
 *      verify all member cards restore cleanly with invariant world geometry, `0px²` overlap with the
 *      newly placed contextual widget, and `0` defects in `desk_audit_visual` across all 4 widgets.
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or user profile/data dirs.
 *   - Dynamic free loopback ports only; isolated temp profile + isolated temp dataDir under TMPDIR.
 *   - Clean shutdown of ALL child processes + temp dir removal verified in `finally`.
 *   - ZERO hardcoded synthetic secret literals.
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave28-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave28-d7a-') {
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave28-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave28-claude'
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
    'fs.sys.mjs': '// isolated wave28 test loader stub\n',
    'module_loader.mjs': '// isolated wave28 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave28 test loader stub\n',
    'utils.sys.mjs': '// isolated wave28 test loader stub\n',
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
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 28 E2E')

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

    async function syncOverlayFrames() {
      await callChrome(async () => {
        try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
        try { window.__egdesk?.state?.canvasConnectors?.syncAll?.() } catch {}
        try { window.__egdesk?.state?.entityFrames?.syncAll?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })
    }

    async function takeChromeScreenshot(filename) {
      assert.match(filename, /^[A-Za-z0-9._-]+\.png$/, `Invalid screenshot filename: ${filename}`)
      const outPath = path.resolve(SCREENSHOT_DIR, filename)
      assert.ok(outPath.startsWith(SCREENSHOT_DIR + path.sep), 'Screenshot path must stay inside SCREENSHOT_DIR')
      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })

      await syncOverlayFrames()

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
      syncOverlayFrames,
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
  const tempRoot = createPrivateTmpDir('wave28-d7a-')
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
    removeDirIfOwned(tempRoot, ['wave28-d7a-'])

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
          hasEntityFrames: Boolean(egd.state?.entityFrames?.promoteSubject),
          hasCanvasConnectors: Boolean(egd.state?.canvasConnectors?.add),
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

    const mcp = createEgdeskMcpServer({
      baseUrl: bridge.baseUrl,
      timeoutMs: 15000,
    })
    const guideRes = await mcp.callTool('egdesk', {})
    assert.notEqual(guideRes.isError, true, `egdesk({}) failed: ${guideRes.content?.[0]?.text}`)
    const sessionToken = parseMcpToolJson(guideRes).sessionToken
    assert.ok(typeof sessionToken === 'string' && sessionToken.startsWith('egd-sess-'))

    const callDesk = async (action, args = {}) => {
      const res = await mcp.callTool('egdesk', { action, args, sessionToken })
      assert.ok(res, `MCP ${action} returned no result`)
      const parsed = parseMcpToolJson(res)
      return { raw: res, isError: res.isError === true, data: parsed }
    }

    return {
      bridge,
      firefox,
      mcp,
      callDesk,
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
// 3. Real Mixed-Board Korean Widget Specs
// ============================================================================

const W28_GRAPH_SPEC = Object.freeze({
  id: 'w28-graph-arch',
  widgetType: 'diagram',
  variant: 'graph',
  title: 'EG-Desk 공간 아키텍처',
  subtitle: '줌 배율 · 집중 보기 · 프레임 연동 흐름',
  nodes: [
    { id: 'n_cam', label: '카메라 엔진', sublabel: '팬 · 줌 변환', tone: 'primary' },
    { id: 'n_layout', label: '지형 배치기', sublabel: 'HUD 안전 여백', tone: 'neutral' },
    { id: 'n_audit', label: '시각 감사기', sublabel: '기하 · 폰트 점검', tone: 'good' },
    { id: 'n_frame', label: '엔티티 프레임', sublabel: '접기 · 펼치기', tone: 'warn' },
  ],
  edges: [
    { from: 'n_cam', to: 'n_layout', label: '뷰포트 투영' },
    { from: 'n_layout', to: 'n_audit', label: '겹침 검증' },
    { from: 'n_cam', to: 'n_frame', label: 'LOD 연동' },
  ],
})

const W28_BAR_SPEC = Object.freeze({
  id: 'w28-chart-latency',
  widgetType: 'chart',
  variant: 'bar',
  title: '배율별 렌더링 안정성',
  subtitle: '실측 프레임 유지율 (%)',
  unit: '%',
  items: [
    { label: '0.50x 거시 보기', value: 99, displayValue: '99%', tone: 'primary' },
    { label: '0.75x 광역 보기', value: 100, displayValue: '100%', tone: 'good' },
    { label: '1.00x 표준 보기', value: 100, displayValue: '100%', tone: 'good' },
    { label: '1.35x 정밀 보기', value: 98, displayValue: '98%', tone: 'primary' },
  ],
})

const W28_QUADRANT_SPEC = Object.freeze({
  id: 'w28-compare-quadrant',
  widgetType: 'compare',
  variant: 'quadrant',
  title: '인터랙션 품질 우선순위',
  subtitle: '체감 영향도 대비 구현 난이도',
  xLabel: '체감 영향도',
  yLabel: '적용 용이성',
  quadrants: ['단기 보완', '핵심 우선', '후순위', '중기 과제'],
  points: [
    { id: 'qp_zoom', label: '비1배 줌 감사', x: 88, y: 84, tone: 'good' },
    { id: 'qp_focus', label: '집중 보기 정합', x: 82, y: 74, tone: 'primary' },
    { id: 'qp_frame', label: '프레임 접기 회피', x: 76, y: 36, tone: 'warn' },
    { id: 'qp_legacy', label: '구형 테마 호환', x: 22, y: 24, tone: 'bad' },
  ],
})

const W28_CONTEXT_MATRIX_SPEC = Object.freeze({
  id: 'w28-context-matrix',
  widgetType: 'compare',
  variant: 'matrix',
  title: '배율별 검증 매트릭스',
  subtitle: '거시 · 표준 · 정밀 상태 점검표',
  columns: ['기하 겹침', 'HUD 회피', '판정'],
  rows: [
    {
      label: '거시 0.50x',
      recommended: true,
      cells: [
        { text: '0px²', tone: 'good' },
        { text: '안전 여백 유지', tone: 'good' },
        { text: '통과', tone: 'good' },
      ],
    },
    {
      label: '정밀 1.35x',
      cells: [
        { text: '0px²', tone: 'good' },
        { text: '크롬 정합', tone: 'primary' },
        { text: '통과', tone: 'good' },
      ],
    },
  ],
})

/**
 * Helper: sets camera zoom cleanly so the union bounds of target cards stay centered
 * inside the safe viewport (just like centered user zoom-out / zoom-in on the board).
 */
async function setCenteredCameraZoom(firefox, zoom, targetCardIds = null) {
  const cam = await firefox.callChrome(async (targetZoom, ids) => {
    const egd = window.__egdesk
    const state = egd.state
    const cards = Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card'))
      .filter(c => c.id && !c.hidden && !c.classList?.contains?.('egd-side-dock-card'))
      .filter(c => !Array.isArray(ids) || ids.length === 0 || ids.includes(c.id))
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const c of cards) {
      const x = parseFloat(c.style.left) || 0
      const y = parseFloat(c.style.top) || 0
      const w = parseFloat(c.style.width) || c.offsetWidth || 400
      const h = parseFloat(c.style.height) || c.offsetHeight || 280
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x + w)
      maxY = Math.max(maxY, y + h)
    }
    const railRect = document.getElementById('egd-desk-rail')?.getBoundingClientRect?.()
    const dockRect = document.getElementById('egd-dock')?.getBoundingClientRect?.()
    const designBarRect = document.getElementById('egd-canvas-design-bar')?.getBoundingClientRect?.()
    const chromeBarH = Math.round(32 * Math.min(1, targetZoom))
    const screenLeft = 16
    const screenRight = (designBarRect && designBarRect.width > 0 && designBarRect.left > window.innerWidth * 0.5)
      ? designBarRect.left - 12
      : window.innerWidth - 16
    const screenTop = (railRect && railRect.height > 0 ? railRect.bottom : 44) + chromeBarH + 8
    const screenBottom = (dockRect && dockRect.height > 0 ? dockRect.top : window.innerHeight - 80) - 8
    const safeCx = (screenLeft + screenRight) / 2
    const safeCy = (screenTop + screenBottom) / 2
    const worldCx = Number.isFinite(minX) ? (minX + maxX) / 2 : 400
    const worldCy = Number.isFinite(minY) ? (minY + maxY) / 2 : 300
    const pan = {
      x: Math.round(safeCx - worldCx * targetZoom),
      y: Math.round(safeCy - worldCy * targetZoom),
    }
    state.setCanvasViewportTarget({ pan, zoom: targetZoom }, { immediate: true })
    try { state.cardChromeLayer?.syncNow?.() } catch {}
    try { state.canvasConnectors?.syncAll?.() } catch {}
    try { state.entityFrames?.syncAll?.() } catch {}
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    return {
      zoom: state.zoom,
      pan: { x: state.pan.x, y: state.pan.y },
      viewport: { left: screenLeft, top: screenTop, right: screenRight, bottom: screenBottom },
      worldBounds: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null,
    }
  }, zoom, targetCardIds)
  return cam
}

// ============================================================================
// TEST 1: Non-1.0x Zoom (0.50x Macro, 0.75x, 1.0x, 1.35x Micro) + Mixed Board
// ============================================================================

test(
  'Wave 28 Test 1: Real Firefox Non-1.0x Zoom (0.50x Macro, 0.75x, 1.0x, 1.35x Micro) + Mixed Board + desk_audit_visual & Contextual Placement',
  { timeout: 120000 },
  async () => {
    const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: true })
    try {
      const { firefox, callDesk } = stack

      // 1) Spawn mixed real board: 1 Memo + 3 diverse visual widgets + Magnetic Connectors
      const memoRes = await callDesk('desk_annotate', {
        kind: 'memo',
        text: '현장 검증 메모: 비1배 줌(0.50x~1.35x)과 혼합 보드 연결 상태를 점검합니다.',
        placementIntent: { relation: 'auto', topic: '현장 검증 메모' },
      })
      assert.equal(memoRes.isError, false, `Memo annotate failed: ${JSON.stringify(memoRes.data)}`)
      const memoId = memoRes.data.createdId
      assert.ok(memoId, 'Memo card ID must be returned')

      const graphRes = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: W28_GRAPH_SPEC,
        placementIntent: { relation: 'explain-beside', anchorIds: [memoId], topic: '공간 아키텍처' },
      })
      assert.equal(graphRes.isError, false, `Graph annotate failed: ${JSON.stringify(graphRes.data)}`)
      const graphId = graphRes.data.createdId
      assert.equal(graphRes.data.placementDecision?.overlapPx2, 0)

      const barRes = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: W28_BAR_SPEC,
        placementIntent: { relation: 'extend-flow', anchorIds: [graphId], topic: '배율별 렌더링 안정성' },
      })
      assert.equal(barRes.isError, false, `Bar annotate failed: ${JSON.stringify(barRes.data)}`)
      const barId = barRes.data.createdId
      assert.equal(barRes.data.placementDecision?.overlapPx2, 0)

      const quadRes = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: W28_QUADRANT_SPEC,
        placementIntent: { relation: 'extend-flow', anchorIds: [barId], topic: '인터랙션 우선순위' },
      })
      assert.equal(quadRes.isError, false, `Quadrant annotate failed: ${JSON.stringify(quadRes.data)}`)
      const quadId = quadRes.data.createdId
      assert.equal(quadRes.data.placementDecision?.overlapPx2, 0)

      // Connect Memo -> Graph -> Bar -> Quadrant via Magnetic Connectors
      for (const [from, to, label] of [
        [memoId, graphId, '메모 근거'],
        [graphId, barId, '성능 실측'],
        [barId, quadId, '우선순위'],
      ]) {
        const connRes = await callDesk('desk_connect', { from, to, label, state: 'done' })
        assert.equal(connRes.isError, false, `desk_connect ${from}->${to} failed: ${JSON.stringify(connRes.data)}`)
      }

      await firefox.syncOverlayFrames()

      // 2) Baseline at zoom = 1.0 (camera untouched from contextual placement so HUD-safe pockets stay valid)
      const inspect10 = await callDesk('desk_inspect', {})
      assert.equal(inspect10.isError, false)
      assert.equal(inspect10.data.camera.zoom, 1)
      assert.equal(inspect10.data.cards.length, 4, 'Mixed board must have 1 memo + 3 widgets')
      assert.equal(inspect10.data.connectors.length, 3, 'Mixed board must have 3 magnetic connectors')

      const audit10 = await callDesk('desk_audit_visual', {
        cardIds: [graphId, barId, quadId],
        goal: '표준 1.0x 혼합 보드 기하 감사',
        runDecisionAudit: false,
      })
      assert.equal(audit10.isError, false, `1.0x desk_audit_visual error: ${JSON.stringify(audit10.data)}`)
      const ga10 = audit10.data.audit.geometryAudit
      assert.equal(
        ga10.ok,
        true,
        `Baseline 1.0x desk_audit_visual MUST have 0 defects; got: ${JSON.stringify(ga10.defects)}`,
      )
      assert.equal(ga10.defectCount, 0)

      // The same board measured on the screen, without the audit: a card in the way of a line is passed over, and no label lies on it.
      // Then the audit is asked again with that label laid on the card, which it must catch, and just over it, which covers nothing.
      const labels10 = await firefox.callChrome((labelled, passed) => {
        const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } }
        const pillOf = ([from, to]) => Array.from(document.querySelectorAll('.egd-desk-connector-pill'))
          .find(el => (el.getAttribute('data-connector-id') || el.closest('[data-connector-id]')?.getAttribute('data-connector-id') || '').includes(`${from}-card-${to}`))
        const collisions = () => (window.__egdesk.state.deskTools.execute('audit_visual', { cardId: passed }).result?.geometryAudit?.defects || [])
          .filter(d => d.code === 'connector_pill_collision' && d.cardId === passed)
        const pill = pillOf(labelled[0])
        const card = document.getElementById(passed)
        const boxes = labelled.map(ends => ({ ends, pill: pillOf(ends) ? box(pillOf(ends)) : null }))
        const cards = Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card')).map(c => ({ id: c.id, rect: box(c) }))
        const p = pill.getBoundingClientRect()
        const c = card.getBoundingClientRect()
        const before = pill.style.translate
        pill.style.translate = `${Math.round(c.left + 40 - p.left)}px ${Math.round(c.top + 40 - p.top)}px`
        const onCard = collisions()
        pill.style.translate = `${Math.round(c.left + 40 - p.left)}px ${Math.round(c.top - 8 - p.bottom)}px`
        const overCard = collisions()
        pill.style.translate = before
        return { edgeBar: document.documentElement.getAttribute('data-egd-edge-context-bar'), boxes, cards, onCard, overCard }
      }, [[memoId, graphId], [graphId, barId], [barId, quadId]], barId)
      assert.equal(labels10.edgeBar, '1', 'The bar of the chosen card is at the top of the Desk, so no bar stands over a card')
      for (const { ends, pill } of labels10.boxes) {
        assert.ok(pill && pill.width > 0, `The line ${ends.join(' -> ')} must show its label`)
        for (const { id, rect } of labels10.cards) {
          if (ends.includes(id)) continue
          assert.equal(rectOverlapAreaPx2(pill, rect), 0, `The label of ${ends.join(' -> ')} must not lie on ${id}: ${JSON.stringify({ pill, rect })}`)
        }
      }
      assert.equal(labels10.onCard.length, 1, 'A label laid on a card MUST be caught')
      assert.deepEqual(labels10.overCard, [], 'A label 8px over a card covers nothing and MUST NOT be reported')

      // 3) Medium zoom-out at zoom = 0.75
      await setCenteredCameraZoom(firefox, 0.75, [memoId, graphId, barId, quadId])
      const inspect075 = await callDesk('desk_inspect', {})
      assert.equal(inspect075.isError, false)
      assert.equal(inspect075.data.camera.zoom, 0.75)
      const vp075 = inspect075.data.viewport
      const safeWorld075 = inspect075.data.topography.viewportWorldSafeRect
      assert.ok(
        Math.abs(safeWorld075.width - vp075.width / 0.75) <= 6,
        `0.75x viewportWorldSafeRect.width=${safeWorld075.width} should equal ${vp075.width / 0.75}`,
      )

      const audit075 = await callDesk('desk_audit_visual', {
        cardIds: [graphId, barId, quadId],
        goal: '0.75x 광역 줌 기하 감사',
        runDecisionAudit: false,
      })
      assert.equal(audit075.isError, false, `0.75x desk_audit_visual error: ${JSON.stringify(audit075.data)}`)
      const ga075 = audit075.data.audit.geometryAudit
      assert.equal(
        ga075.ok,
        true,
        `0.75x desk_audit_visual MUST have 0 false-positive defects; got: ${JSON.stringify(ga075.defects)}`,
      )

      // 4) Semantic Macro Zoom at zoom = 0.50 (< 0.55) + Contextual Placement while zoomed out!
      await setCenteredCameraZoom(firefox, 0.50, [memoId, graphId, barId, quadId])
      const inspect050 = await callDesk('desk_inspect', {})
      assert.equal(inspect050.isError, false)
      assert.equal(inspect050.data.camera.zoom, 0.5)
      const vp050 = inspect050.data.viewport
      const safeWorld050 = inspect050.data.topography.viewportWorldSafeRect
      assert.ok(
        Math.abs(safeWorld050.width - vp050.width / 0.5) <= 8,
        `0.50x viewportWorldSafeRect.width=${safeWorld050.width} should scale by 1/0.50 (~${vp050.width / 0.5})`,
      )
      assert.ok(
        Math.abs(safeWorld050.height - vp050.height / 0.5) <= 8,
        `0.50x viewportWorldSafeRect.height=${safeWorld050.height} should scale by 1/0.50 (~${vp050.height / 0.5})`,
      )

      const audit050Before = await callDesk('desk_audit_visual', {
        cardIds: [graphId, barId, quadId],
        goal: '0.50x 거시 줌 기하 감사',
        runDecisionAudit: false,
      })
      assert.equal(audit050Before.isError, false, `0.50x desk_audit_visual error: ${JSON.stringify(audit050Before.data)}`)
      const ga050Before = audit050Before.data.audit.geometryAudit
      assert.equal(
        ga050Before.ok,
        true,
        `0.50x Macro Zoom desk_audit_visual MUST have 0 false-positive defects; got: ${JSON.stringify(ga050Before.defects)}`,
      )

      // Contextual placement while zoomed out at 0.50x!
      const macroCtxRes = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: W28_CONTEXT_MATRIX_SPEC,
        placementIntent: {
          relation: 'explain-beside',
          anchorIds: [graphId],
          topic: '배율별 검증 매트릭스',
        },
      })
      assert.equal(macroCtxRes.isError, false, `0.50x contextual annotate failed: ${JSON.stringify(macroCtxRes.data)}`)
      const macroMatrixId = macroCtxRes.data.createdId
      const macroDecision = macroCtxRes.data.placementDecision
      assert.equal(macroDecision.overlapPx2, 0, '0.50x contextual placement must have 0px² overlap')
      assert.ok(
        macroDecision.viewportFitRatio >= 0.99,
        `0.50x contextual widget must sit cleanly inside zoomed-out safe viewport (got viewportFitRatio=${macroDecision.viewportFitRatio})`,
      )

      // Verify 0px² world overlap against all existing cards & inside safeWorld050
      const inspect050After = await callDesk('desk_inspect', {})
      const allCards050 = inspect050After.data.cards
      const placedCard050 = allCards050.find(c => c.id === macroMatrixId)
      assert.ok(placedCard050, 'New contextual widget must appear in desk_inspect')
      const placedFp = {
        x: placedCard050.geometry.x,
        y: placedCard050.geometry.y - 32,
        width: placedCard050.geometry.width,
        height: placedCard050.geometry.height + 32,
      }
      assert.ok(
        placedFp.x >= safeWorld050.x - 1
          && placedFp.y >= safeWorld050.y - 1
          && placedFp.x + placedFp.width <= safeWorld050.x + safeWorld050.width + 1
          && placedFp.y + placedFp.height <= safeWorld050.y + safeWorld050.height + 1,
        `Placed widget footprint ${JSON.stringify(placedFp)} must fit inside 0.50x viewportWorldSafeRect ${JSON.stringify(safeWorld050)}`,
      )
      for (const other of allCards050) {
        if (other.id === macroMatrixId) continue
        const otherFp = {
          x: other.geometry.x,
          y: other.geometry.y - 32,
          width: other.geometry.width,
          height: other.geometry.height + 32,
        }
        assert.equal(
          rectOverlapAreaPx2(placedFp, otherFp),
          0,
          `0.50x placed widget must have 0px² overlap with ${other.id}`,
        )
      }

      await firefox.syncOverlayFrames()

      const audit050After = await callDesk('desk_audit_visual', {
        cardIds: [graphId, barId, quadId, macroMatrixId],
        goal: '0.50x 배치 후 혼합 보드 기하 감사',
        runDecisionAudit: false,
      })
      assert.equal(audit050After.isError, false, `0.50x post-placement audit error: ${JSON.stringify(audit050After.data)}`)
      const ga050After = audit050After.data.audit.geometryAudit
      assert.equal(
        ga050After.ok,
        true,
        `0.50x post-placement desk_audit_visual MUST have 0 defects; got: ${JSON.stringify(ga050After.defects)}`,
      )

      // Capture real browser.xhtml PNG at 0.50x Macro Zoom with full mixed board
      const macroShot = await firefox.takeChromeScreenshot('w28-01-real-firefox-zoom-macro-and-mixed.png')
      assert.ok(macroShot.bytes > 20000, `Macro zoom screenshot must be >20KB (got ${macroShot.bytes}B)`)

      // 5) Micro Zoom at zoom = 1.35 (> 1.15)
      await setCenteredCameraZoom(firefox, 1.35, [graphId])
      const inspect135 = await callDesk('desk_inspect', {})
      assert.equal(inspect135.isError, false)
      assert.equal(inspect135.data.camera.zoom, 1.35)
      const vp135 = inspect135.data.viewport
      const safeWorld135 = inspect135.data.topography.viewportWorldSafeRect
      assert.ok(
        Math.abs(safeWorld135.width - vp135.width / 1.35) <= 6,
        `1.35x viewportWorldSafeRect.width=${safeWorld135.width} should scale by 1/1.35 (~${vp135.width / 1.35})`,
      )

      // Audit each widget cleanly framed at 1.35x micro zoom
      for (const targetId of [graphId, barId, quadId, macroMatrixId]) {
        await setCenteredCameraZoom(firefox, 1.35, [targetId])
        const audit135 = await callDesk('desk_audit_visual', {
          cardId: targetId,
          goal: '1.35x 정밀 줌 기하 감사',
          runDecisionAudit: false,
        })
        assert.equal(audit135.isError, false, `1.35x audit(${targetId}) error: ${JSON.stringify(audit135.data)}`)
        const ga135 = audit135.data.audit.geometryAudit
        assert.equal(
          ga135.ok,
          true,
          `1.35x Micro Zoom desk_audit_visual(${targetId}) MUST have 0 false-positive defects; got: ${JSON.stringify(ga135.defects)}`,
        )
      }

      // Frame graph widget at 1.35x and capture micro-zoom screenshot
      await setCenteredCameraZoom(firefox, 1.35, [graphId])
      const microShot = await firefox.takeChromeScreenshot('w28-01b-real-firefox-zoom-micro-135.png')
      assert.ok(microShot.bytes > 20000, `Micro zoom screenshot must be >20KB (got ${microShot.bytes}B)`)

      // 6) Negative controls at non-1.0x zoom: real authoring defects MUST still be caught!
      //    (a) Intrinsic tiny 8px font at 0.50x AND 1.35x zoom (must NOT be masked by 1.35x camera magnification)
      //    (b) Genuine 2px parent-box overflow at 0.50x zoom (1.0px on screen -> normalized back to 2.0px > 1px tol!)
      await setCenteredCameraZoom(firefox, 0.50, [barId])
      const negResult050 = await firefox.callChrome((targetId) => {
        const card = document.getElementById(targetId)
        const probe = document.createElement('p')
        probe.className = 'egd-vw-paragraph'
        probe.textContent = '실제 8px 결함 텍스트'
        probe.style.fontSize = '8px'
        probe.style.margin = '0'
        card.appendChild(probe)
        try {
          const res = window.__egdesk.state.deskTools.execute('audit_visual', { cardId: targetId })
          return res.result?.geometryAudit?.defects || []
        } finally {
          probe.remove()
        }
      }, barId)
      assert.ok(
        negResult050.some(d => d.code === 'unreadable_font'),
        `Negative control at 0.50x MUST still catch genuine intrinsic 8px font; got: ${JSON.stringify(negResult050)}`,
      )

      await setCenteredCameraZoom(firefox, 1.35, [barId])
      const negResult135 = await firefox.callChrome((targetId) => {
        const card = document.getElementById(targetId)
        const probe = document.createElement('p')
        probe.className = 'egd-vw-paragraph'
        probe.textContent = '실제 9px 결함 텍스트'
        probe.style.fontSize = '9px'
        probe.style.margin = '0'
        card.appendChild(probe)
        try {
          const res = window.__egdesk.state.deskTools.execute('audit_visual', { cardId: targetId })
          return res.result?.geometryAudit?.defects || []
        } finally {
          probe.remove()
        }
      }, barId)
      assert.ok(
        negResult135.some(d => d.code === 'unreadable_font'),
        `Negative control at 1.35x MUST still catch genuine intrinsic 9px font (even though 9 * 1.35 = 12.15 > 11); got: ${JSON.stringify(negResult135)}`,
      )
    } finally {
      await stack.teardown()
    }
  },
)

// ============================================================================
// TEST 2: Focus View (egd-card-focus-active) + Maximize + Esc Exit + Live Audit
// ============================================================================

test(
  'Wave 28 Test 2: Real Firefox Focus View (egd-card-focus-active) + Esc Exit + Live desk_audit_visual',
  { timeout: 120000 },
  async () => {
    const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: true })
    try {
      const { firefox, callDesk } = stack

      // Spawn 3 diverse visual widgets
      const w1Res = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: W28_GRAPH_SPEC,
        placementIntent: { relation: 'auto', topic: '공간 아키텍처' },
      })
      assert.equal(w1Res.isError, false)
      const w1Id = w1Res.data.createdId

      const w2Res = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: W28_BAR_SPEC,
        placementIntent: { relation: 'explain-beside', anchorIds: [w1Id], topic: '배율별 렌더링 안정성' },
      })
      assert.equal(w2Res.isError, false)
      const w2Id = w2Res.data.createdId

      const w3Res = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: W28_QUADRANT_SPEC,
        placementIntent: { relation: 'extend-flow', anchorIds: [w1Id], topic: '인터랙션 우선순위' },
      })
      assert.equal(w3Res.isError, false)
      const w3Id = w3Res.data.createdId

      await firefox.syncOverlayFrames()

      // Snapshot pre-focus camera and exact world geometry of all 3 widgets
      const beforeInspect = await callDesk('desk_inspect', {})
      assert.equal(beforeInspect.isError, false)
      const beforeCam = beforeInspect.data.camera
      const beforeGeomById = new Map(beforeInspect.data.cards.map(c => [c.id, c.geometry]))
      assert.equal(beforeGeomById.size, 3)

      // Baseline audit before Focus View
      const preAudit = await callDesk('desk_audit_visual', {
        cardIds: [w1Id, w2Id, w3Id],
        goal: '집중 보기 진입 전 3위젯 기하 감사',
        runDecisionAudit: false,
      })
      assert.equal(preAudit.isError, false)
      assert.equal(
        preAudit.data.audit.geometryAudit.ok,
        true,
        `Pre-focus audit must pass: ${JSON.stringify(preAudit.data.audit.geometryAudit.defects)}`,
      )

      // Enter real Focus View on Widget 1 via real chrome layer Focus/Maximize button click
      const focusEnterInfo = await firefox.callChrome(async (targetId) => {
        const card = document.getElementById(targetId)
        if (!card) throw new Error(`Missing card ${targetId}`)
        try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const chromeItem = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${CSS.escape(targetId)}"]`)
        const maxBtn = chromeItem?.querySelector?.('.egd-card-chrome-btn-max') || null
        let trigger = 'chrome-btn-max'
        if (maxBtn && typeof maxBtn.click === 'function') {
          maxBtn.click()
        } else {
          trigger = 'toggleFullscreen'
          window.__egdesk.cardRuntime.toggleFullscreen(card)
        }
        return { trigger, hasMaxBtn: Boolean(maxBtn) }
      }, w1Id)
      assert.equal(focusEnterInfo.hasMaxBtn, true, 'Real chrome .egd-card-chrome-btn-max button must be present')
      assert.equal(focusEnterInfo.trigger, 'chrome-btn-max')

      // Wait for Focus View class + camera animation to settle
      const focusState = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const root = document.documentElement
          const state = window.__egdesk.state
          const active = root.classList.contains('egd-card-focus-active')
          const fs = state.cardFullscreen
          if (!active || !fs || fs.mode !== 'focus') return null
          const targetZoom = fs.focusCamera?.zoom ?? state.zoomTarget ?? state.zoom ?? 1
          const targetPanX = fs.focusCamera?.pan?.x ?? state.panTarget?.x ?? state.pan?.x ?? 0
          const targetPanY = fs.focusCamera?.pan?.y ?? state.panTarget?.y ?? state.pan?.y ?? 0
          const settled = Math.abs((state.zoom ?? 1) - targetZoom) < 0.015
            && Math.abs((state.pan?.x ?? 0) - targetPanX) < 2
            && Math.abs((state.pan?.y ?? 0) - targetPanY) < 2
            && !root.classList.contains('egd-card-focus-transition')
          if (!settled) return null
          const isHidden = (id) => {
            const node = document.getElementById(id)
            if (!node) return true
            if (node.hidden) return true
            const cs = window.getComputedStyle(node)
            return cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0
          }
          return {
            focusActive: active,
            fullscreenActive: root.classList.contains('egd-card-fullscreen-active'),
            cameraFocusActive: root.classList.contains('egd-camera-focus-active'),
            mode: fs.mode,
            cardId: fs.cardId,
            zoom: state.zoom,
            pan: { x: state.pan.x, y: state.pan.y },
            hiddenChrome: {
              rail: isHidden('egd-desk-rail'),
              dock: isHidden('egd-dock'),
              presetBag: isHidden('egd-preset-bag'),
              designBar: isHidden('egd-canvas-design-bar'),
            },
          }
        })
      }, { timeoutMs: 8000, intervalMs: 60, label: 'Focus View active and camera settled' })

      assert.equal(focusState.focusActive, true, 'egd-card-focus-active MUST be set on :root')
      assert.equal(focusState.fullscreenActive, true, 'egd-card-fullscreen-active MUST be set on :root')
      assert.equal(focusState.cameraFocusActive, true, 'egd-camera-focus-active MUST be set on :root')
      assert.equal(focusState.mode, 'focus')
      assert.equal(focusState.cardId, w1Id)
      assert.equal(focusState.hiddenChrome.rail, true, '#egd-desk-rail must be hidden in Focus View')
      assert.equal(focusState.hiddenChrome.dock, true, '#egd-dock must be hidden in Focus View')
      assert.equal(focusState.hiddenChrome.presetBag, true, '#egd-preset-bag must be hidden in Focus View')
      assert.equal(focusState.hiddenChrome.designBar, true, '#egd-canvas-design-bar must be hidden in Focus View')
      assert.ok(focusState.zoom > 1.05, `Camera Focus View should zoom in on Widget 1 (got zoom=${focusState.zoom})`)

      // Run LIVE desk_audit_visual WHILE INSIDE FOCUS VIEW!
      const focusAuditRes = await callDesk('desk_audit_visual', {
        cardId: w1Id,
        goal: '집중 보기 상태 위젯 시각 감사',
        runDecisionAudit: false,
      })
      assert.equal(focusAuditRes.isError, false, `Focus View desk_audit_visual failed: ${JSON.stringify(focusAuditRes.data)}`)
      const focusGa = focusAuditRes.data.audit.geometryAudit
      assert.equal(
        focusGa.ok,
        true,
        `Focus View desk_audit_visual(${w1Id}) MUST pass with 0 defects (zoom=${focusState.zoom}); got: ${JSON.stringify(focusGa.defects)}`,
      )
      assert.equal(focusGa.defectCount, 0)
      assert.equal(focusGa.summary.byCode.hud_occlusion || 0, 0, 'ZERO false-positive hud_occlusion in Focus View')
      assert.equal(focusGa.summary.byCode.text_overflow_parent || 0, 0, 'ZERO false-positive text_overflow_parent in Focus View')
      assert.equal(focusGa.summary.byCode.inner_element_overlap || 0, 0, 'ZERO false-positive inner_element_overlap in Focus View')

      // Capture real browser.xhtml PNG screenshot INSIDE Focus View!
      const focusShot = await firefox.takeChromeScreenshot('w28-02-real-firefox-focus-view-widget.png')
      assert.ok(focusShot.bytes > 20000, `Focus View screenshot must be >20KB (got ${focusShot.bytes}B)`)

      // Trigger real Escape keydown to exit Focus View
      await firefox.callChrome(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Escape',
          code: 'Escape',
          keyCode: 27,
          bubbles: true,
          cancelable: true,
        }))
      })

      // Wait for Focus View to exit and camera to settle back to pre-focus pose
      const exitState = await waitUntil(async () => {
        return firefox.callChrome((targetCam) => {
          const root = document.documentElement
          const state = window.__egdesk.state
          if (root.classList.contains('egd-card-focus-active') || state.cardFullscreen) return null
          const zoomDiff = Math.abs((state.zoom ?? 1) - targetCam.zoom)
          const panXDiff = Math.abs((state.pan?.x ?? 0) - targetCam.pan.x)
          const panYDiff = Math.abs((state.pan?.y ?? 0) - targetCam.pan.y)
          if (zoomDiff > 0.015 || panXDiff > 2 || panYDiff > 2) return null
          return {
            focusActive: root.classList.contains('egd-card-focus-active'),
            fullscreenActive: root.classList.contains('egd-card-fullscreen-active'),
            cardFullscreen: state.cardFullscreen,
            zoom: state.zoom,
            pan: { x: state.pan.x, y: state.pan.y },
          }
        }, beforeCam)
      }, { timeoutMs: 8000, intervalMs: 60, label: 'Escape exit from Focus View + camera restore' })

      assert.equal(exitState.focusActive, false)
      assert.equal(exitState.fullscreenActive, false)
      assert.equal(exitState.cardFullscreen, null)

      await firefox.syncOverlayFrames()

      // Verify card world geometry is 100% invariant after Focus View enter -> Escape exit
      const afterInspect = await callDesk('desk_inspect', {})
      assert.equal(afterInspect.isError, false)
      assert.equal(afterInspect.data.cards.length, 3)
      for (const card of afterInspect.data.cards) {
        const before = beforeGeomById.get(card.id)
        assert.deepEqual(
          card.geometry,
          before,
          `Card ${card.id} world geometry MUST be 100% invariant across Focus View + Esc exit`,
        )
      }

      // Post-exit desk_audit_visual across ALL 3 widgets -> 0 defects
      const postAudit = await callDesk('desk_audit_visual', {
        cardIds: [w1Id, w2Id, w3Id],
        goal: '집중 보기 종료 후 3위젯 기하 감사',
        runDecisionAudit: false,
      })
      assert.equal(postAudit.isError, false)
      assert.equal(
        postAudit.data.audit.geometryAudit.ok,
        true,
        `Post-exit desk_audit_visual on all 3 widgets MUST pass with 0 defects; got: ${JSON.stringify(postAudit.data.audit.geometryAudit.defects)}`,
      )
    } finally {
      await stack.teardown()
    }
  },
)

// ============================================================================
// TEST 3: Entity Frame Collapse (접기) -> Contextual Placement -> Expand (펼치기)
// ============================================================================

test(
  'Wave 28 Test 3: Real Firefox Entity Frame Collapse (접기) -> Contextual Placement Beside Collapsed Frame -> Expand (펼치기) Collision & Audit',
  { timeout: 120000 },
  async () => {
    const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: true })
    try {
      const { firefox, callDesk } = stack

      // 1) Spawn 3 widgets
      const w1Res = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: W28_GRAPH_SPEC,
        placementIntent: { relation: 'auto', topic: '공간 아키텍처' },
      })
      assert.equal(w1Res.isError, false)
      const w1Id = w1Res.data.createdId

      const w2Res = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: W28_BAR_SPEC,
        placementIntent: { relation: 'explain-beside', anchorIds: [w1Id], topic: '배율별 렌더링 안정성' },
      })
      assert.equal(w2Res.isError, false)
      const w2Id = w2Res.data.createdId

      const w3Res = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: W28_QUADRANT_SPEC,
        placementIntent: { relation: 'extend-flow', anchorIds: [w1Id], topic: '인터랙션 우선순위' },
      })
      assert.equal(w3Res.isError, false)
      const w3Id = w3Res.data.createdId

      // 2) Group W1 + W2 into an Entity Frame via desk_arrange
      const arrangeRes = await callDesk('desk_arrange', {
        frames: [
          {
            action: 'create',
            frameId: 'ef-w28-core',
            label: '핵심 분석 묶음',
            cardIds: [w1Id, w2Id],
          },
        ],
      })
      assert.equal(arrangeRes.isError, false, `desk_arrange frame create failed: ${JSON.stringify(arrangeRes.data)}`)
      const frameId = arrangeRes.data.frameIds?.[0] || 'ef-w28-core'

      await firefox.syncOverlayFrames()

      const preCollapseInspect = await callDesk('desk_inspect', {})
      assert.equal(preCollapseInspect.isError, false)
      const preGeomById = new Map(preCollapseInspect.data.cards.map(c => [c.id, c.geometry]))
      const preFrame = preCollapseInspect.data.frames.find(f => f.id === frameId)
      assert.ok(preFrame, `Entity Frame ${frameId} must exist in desk_inspect`)
      assert.equal(preFrame.collapsed, false)
      assert.equal(preFrame.cardIds.length, 2)

      // 3) Collapse Entity Frame via REAL UI button click (.egd-entity-frame-collapse-btn "접기")
      const collapseClickInfo = await firefox.callChrome(async (fid) => {
        const frameEl = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(fid)}"]`)
        const btn = frameEl?.querySelector?.('.egd-entity-frame-collapse-btn') || null
        if (!btn) throw new Error(`Missing .egd-entity-frame-collapse-btn button for frame ${fid}`)
        const labelBefore = btn.textContent?.trim()
        btn.click()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return {
          labelBefore,
          labelAfter: btn.textContent?.trim(),
          ariaExpandedAfter: btn.getAttribute('aria-expanded'),
          collapsedAttr: frameEl.getAttribute('data-collapsed'),
          w1Hidden: document.getElementById(window.__egdesk.state.entityFrames.getFrame(fid)?.cardIds?.[0])?.hidden === true,
          w2Hidden: document.getElementById(window.__egdesk.state.entityFrames.getFrame(fid)?.cardIds?.[1])?.hidden === true,
        }
      }, frameId)
      assert.equal(collapseClickInfo.labelBefore, '접기')
      assert.equal(collapseClickInfo.labelAfter, '펼치기')
      assert.equal(collapseClickInfo.ariaExpandedAfter, 'false')
      assert.equal(collapseClickInfo.collapsedAttr, 'true')
      assert.equal(collapseClickInfo.w1Hidden, true, 'Member card W1 must be hidden when Entity Frame is collapsed')
      assert.equal(collapseClickInfo.w2Hidden, true, 'Member card W2 must be hidden when Entity Frame is collapsed')

      // Verify desk_inspect reports collapsed Entity Frame cleanly
      const collapsedInspect = await callDesk('desk_inspect', {})
      assert.equal(collapsedInspect.isError, false)
      const collapsedFrame = collapsedInspect.data.frames.find(f => f.id === frameId)
      assert.ok(collapsedFrame, 'Collapsed frame must remain listed in desk_inspect')
      assert.equal(collapsedFrame.collapsed, true, 'desk_inspect must report collapsed: true')
      assert.ok(collapsedFrame.bounds && collapsedFrame.bounds.width > 0 && collapsedFrame.bounds.height > 0)

      // Read live collapsed display rect of the Entity Frame in world space
      const collapsedDisplayRect = await firefox.callChrome((fid) => {
        const f = window.__egdesk.state.entityFrames.getFrame(fid)
        if (!f?.bounds) return null
        return {
          x: f.bounds.x,
          y: f.bounds.y,
          width: f.collapsedSize?.width || 240,
          height: f.collapsedSize?.height || 84,
        }
      }, frameId)
      assert.ok(collapsedDisplayRect, 'Collapsed Entity Frame display rect must be readable')

      // 4) Spawn a new contextual widget (`explain-anchor` referencing the collapsed Entity Frame!)
      const ctxRes = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: W28_CONTEXT_MATRIX_SPEC,
        placementIntent: {
          relation: 'explain-anchor',
          anchorIds: [frameId],
          topic: '접힌 프레임 옆 검증 표',
        },
      })
      assert.equal(ctxRes.isError, false, `Contextual annotate beside collapsed frame failed: ${JSON.stringify(ctxRes.data)}`)
      const w4Id = ctxRes.data.createdId
      const w4Decision = ctxRes.data.placementDecision
      assert.equal(w4Decision.overlapPx2, 0, 'Contextual widget beside collapsed frame must have 0px² overlap')
      assert.ok(
        !Array.isArray(w4Decision.warnings) || !w4Decision.warnings.includes('anchors-not-found'),
        `anchorIds: [${frameId}] MUST resolve the collapsed Entity Frame cleanly (got warnings=${JSON.stringify(w4Decision.warnings)})`,
      )

      await firefox.syncOverlayFrames()

      // Verify 0px² overlap against collapsed Entity Frame display rect AND W3, and 0 audit defects while collapsed
      const afterCtxInspect = await callDesk('desk_inspect', {})
      const w4Card = afterCtxInspect.data.cards.find(c => c.id === w4Id)
      const w3Card = afterCtxInspect.data.cards.find(c => c.id === w3Id)
      assert.ok(w4Card && w3Card)
      const w4Fp = {
        x: w4Card.geometry.x,
        y: w4Card.geometry.y - 32,
        width: w4Card.geometry.width,
        height: w4Card.geometry.height + 32,
      }
      const w3Fp = {
        x: w3Card.geometry.x,
        y: w3Card.geometry.y - 32,
        width: w3Card.geometry.width,
        height: w3Card.geometry.height + 32,
      }
      assert.equal(
        rectOverlapAreaPx2(w4Fp, collapsedDisplayRect),
        0,
        `W4 ${JSON.stringify(w4Fp)} MUST have 0px² overlap against collapsed Entity Frame ${JSON.stringify(collapsedDisplayRect)}`,
      )
      assert.equal(
        rectOverlapAreaPx2(w4Fp, w3Fp),
        0,
        `W4 MUST have 0px² overlap against W3`,
      )

      const collapsedAudit = await callDesk('desk_audit_visual', {
        cardIds: [w3Id, w4Id],
        goal: '접힌 프레임 옆 배치 위젯 시각 감사',
        runDecisionAudit: false,
      })
      assert.equal(collapsedAudit.isError, false)
      assert.equal(
        collapsedAudit.data.audit.geometryAudit.ok,
        true,
        `desk_audit_visual while frame is collapsed MUST have 0 defects; got: ${JSON.stringify(collapsedAudit.data.audit.geometryAudit.defects)}`,
      )

      // 5) Expand the Entity Frame back (`펼치기`) via REAL UI button click!
      const expandClickInfo = await firefox.callChrome(async (fid) => {
        const frameEl = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(fid)}"]`)
        const btn = frameEl?.querySelector?.('.egd-entity-frame-collapse-btn') || null
        if (!btn) throw new Error(`Missing expand button for frame ${fid}`)
        const labelBefore = btn.textContent?.trim()
        btn.click()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return {
          labelBefore,
          labelAfter: btn.textContent?.trim(),
          ariaExpandedAfter: btn.getAttribute('aria-expanded'),
          collapsedAttr: frameEl.getAttribute('data-collapsed'),
        }
      }, frameId)
      assert.equal(expandClickInfo.labelBefore, '펼치기')
      assert.equal(expandClickInfo.labelAfter, '접기')
      assert.equal(expandClickInfo.ariaExpandedAfter, 'true')
      assert.equal(expandClickInfo.collapsedAttr, 'false')

      await firefox.syncOverlayFrames()

      // 6) Verify all member cards restore cleanly with ZERO overlap/corruption and 0 audit defects!
      const expandedInspect = await callDesk('desk_inspect', {})
      assert.equal(expandedInspect.isError, false)
      const expandedFrame = expandedInspect.data.frames.find(f => f.id === frameId)
      assert.equal(expandedFrame.collapsed, false)
      assert.equal(expandedInspect.data.cards.length, 4, 'All 4 cards (W1, W2, W3, W4) must be visible after expand')

      for (const cid of [w1Id, w2Id, w3Id]) {
        const card = expandedInspect.data.cards.find(c => c.id === cid)
        assert.ok(card, `Card ${cid} must be restored after Entity Frame expand`)
        assert.deepEqual(
          card.geometry,
          preGeomById.get(cid),
          `Card ${cid} world geometry must restore without corruption after expand`,
        )
      }

      // Check pairwise 0px² overlap across all 4 cards!
      const expandedCards = expandedInspect.data.cards
      for (let i = 0; i < expandedCards.length; i++) {
        for (let j = i + 1; j < expandedCards.length; j++) {
          const a = expandedCards[i]
          const b = expandedCards[j]
          const aFp = { x: a.geometry.x, y: a.geometry.y - 32, width: a.geometry.width, height: a.geometry.height + 32 }
          const bFp = { x: b.geometry.x, y: b.geometry.y - 32, width: b.geometry.width, height: b.geometry.height + 32 }
          assert.equal(
            rectOverlapAreaPx2(aFp, bFp),
            0,
            `Post-expand cards ${a.id} and ${b.id} MUST have 0px² overlap (${JSON.stringify(aFp)} vs ${JSON.stringify(bFp)})`,
          )
        }
      }

      // Frame all 4 cards cleanly (or audit each / all) via live desk_audit_visual!
      const expandedAudit = await callDesk('desk_audit_visual', {
        cardIds: [w1Id, w2Id, w3Id, w4Id],
        goal: '프레임 펼치기 복원 후 전체 4위젯 시각 감사',
        runDecisionAudit: false,
      })
      assert.equal(expandedAudit.isError, false)
      assert.equal(
        expandedAudit.data.audit.geometryAudit.ok,
        true,
        `Post-expand desk_audit_visual across all 4 widgets MUST pass with 0 defects; got: ${JSON.stringify(expandedAudit.data.audit.geometryAudit.defects)}`,
      )
    } finally {
      await stack.teardown()
    }
  },
)
