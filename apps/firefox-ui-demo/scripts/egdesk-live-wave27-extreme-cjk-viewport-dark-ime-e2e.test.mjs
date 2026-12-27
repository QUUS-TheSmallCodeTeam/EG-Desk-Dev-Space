/**
 * egdesk-live-wave27-extreme-cjk-viewport-dark-ime-e2e.test.mjs
 *
 * Wave 27 (Cycle D6-C) — REAL 2-PROCESS HEADLESS FIREFOX EXTREME CJK, DARK MODE,
 * NARROW SPLIT-SCREEN VIEWPORT, HIGH-CONTRAST/REDUCED-MOTION & LIVE KOREAN IME/DRAG MUTEX E2E:
 *
 *   Real Headless Firefox (`browser.xhtml` + `eg-desk-surface.uc.js` + `eg-desk-surface.uc.css`
 *   + all `overlay/resources/*.sys.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` -->
 *   Real Isolated `codex-bridge-server.mjs`
 *   <-- real HTTP -->
 *   Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *
 * Test 1 — Ultra-Dense CJK / Mixed-Script / Long-Title Widgets in Real Firefox (1280x720 + Dark Mode):
 *   - 6-dot clustered 2x2 Quadrant Matrix with long Korean labels near corners & center
 *   - 6-row Compare Table with long Korean cells + numbers + recommended badge
 *   - 6-step Timeline with Korean phase titles & multi-clause descriptions
 *   - 6-node Cyclic/Branching Flow Diagram (A->B->C->D->E->F + rollback/audit cycles + Korean edge labels)
 *   - Real `desk_audit_visual` on ALL 4 cards: 0 inner_element_overlap, 0 text_overflow_parent,
 *     0 text_clipping, 0 unreadable_font, 0 hud_occlusion, 0 outer_card_collision, 0 empty_placeholder
 *   - Real full-overlay `browser.xhtml` Dark-Mode 1280x720 screenshot ->
 *     `$TMPDIR/wave27-screenshots/w27-01-real-firefox-dark-1280x720-dense-cjk.png`
 *
 * Test 2 — Split-Screen Narrow Viewport (800x600) + Relocated `#egd-canvas-design-bar`
 *          + High-Contrast (`prefers-contrast: more`) + `prefers-reduced-motion: reduce`:
 *   - Real Firefox at 800x600 with `ui.prefersReducedMotion=1`, `data-egd-motion="reduce"`,
 *     and real Gecko `prefersContrastOverride = 'more'`
 *   - Verify `safeViewportRect()` strictly positive, HUD-clear, and `topography.viewportWorldSafeRect`
 *     matches `safeViewportRect()/zoom` with zero double subtraction
 *   - Spawn `chart:bar` + `diagram:layers` via `desk_annotate(placementIntent)`, assert 0px² overlap,
 *     0px² HUD occlusion (`#egd-dock`, `#egd-desk-rail`, `#egd-canvas-design-bar`), 0 `desk_audit_visual` defects
 *   - Verify `prefers-reduced-motion: reduce` triggers ZERO rAF camera animation loops
 *   - Capture real full-overlay `browser.xhtml` 800x600 screenshot ->
 *     `$TMPDIR/wave27-screenshots/w27-02-real-firefox-narrow-800x600.png`
 *
 * Test 3 — Real-Firefox Live Korean IME Composition & Drag/Edit Mutex Under Concurrent SSE
 *          `desk_annotate` / `desk_arrange`:
 *   - Live Korean IME composition (`compositionstart` + `compositionupdate('한글')`) inside a memo card
 *     `<textarea>` AND inside a widget card inline title `<input>` while concurrent MCP `desk_annotate`
 *     and `desk_arrange` fire over SSE
 *   - Verify focus + uncommitted Korean IME text are 100% preserved and full text survives `compositionend`
 *   - Verify concurrent `desk_arrange` on a card under active human drag respects the human drag mutex
 *     (never overwrites live drag coordinates), then succeeds after drag release (positive control)
 *   - Verify concurrent new-card `desk_annotate` lands with 0px² overlap against user's active card
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or user profile/data dirs.
 *   - Dynamic free loopback ports only; isolated temp profile + isolated temp dataDir under TMPDIR.
 *   - Clean shutdown of ALL child processes + temp dir removal verified in `finally`.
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave27-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave27-d6c-') {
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

// ============================================================================
// 1. Isolated Bridge Launcher
// ============================================================================

function buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile, extraEnv = {} }) {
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave27-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave27-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = 'on'
  env.EGDESK_VPC = 'on'
  env.EGDESK_DECISION_PROVIDER = 'gemini'
  if (firefoxProfile) {
    env.EGDESK_FIREFOX_PROFILE = firefoxProfile
  }
  for (const [k, v] of Object.entries(extraEnv || {})) {
    if (v !== undefined && v !== null) env[k] = String(v)
  }
  return env
}

async function spawnIsolatedBridge({ dataDir, bridgePort, appServerPort, firefoxProfile, extraEnv = {}, bootTimeoutMs = 15000 }) {
  assert.ok(!FORBIDDEN_PORTS.has(bridgePort), `Bridge port ${bridgePort} is forbidden`)
  assert.ok(!FORBIDDEN_PORTS.has(appServerPort), `AppServer port ${appServerPort} is forbidden`)

  const env = buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile, extraEnv })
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
    'fs.sys.mjs': '// isolated wave27 test loader stub\n',
    'module_loader.mjs': '// isolated wave27 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave27 test loader stub\n',
    'utils.sys.mjs': '// isolated wave27 test loader stub\n',
  }
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(loaderDir, name), content, { flag: 'wx', mode: 0o600 })
  }
  return loaderDir
}

function buildOverlayIsolatedUserJs(bridgePort, extraPrefs = []) {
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
    ...extraPrefs,
  ]
  return prefs.map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n') + '\n'
}

function prepareIsolatedOverlayProfile({ loaderDir, bridgePort, extraPrefs = [] }) {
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

  fs.writeFileSync(path.join(profile, 'user.js'), buildOverlayIsolatedUserJs(bridgePort, extraPrefs), { mode: 0o600 })
  return { profile, isolationManifest }
}

async function launchRealOverlayFirefox({ profile, width = 1280, height = 720, timeoutMs = 45000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 27 E2E')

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

async function bootRealTwoProcessStack({
  width = 1280,
  height = 720,
  extraPrefs = [],
  extraBridgeEnv = {},
  resetCameraToUnity = false,
} = {}) {
  const tempRoot = createPrivateTmpDir('wave27-d6c-')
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
    removeDirIfOwned(tempRoot, ['wave27-d6c-'])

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
    const prepared = prepareIsolatedOverlayProfile({ loaderDir, bridgePort, extraPrefs })
    profile = prepared.profile

    prepareOntologyProfileBinding({ profilePath: profile, dataDir })

    const bridgeStartMs = Date.now()
    bridge = await spawnIsolatedBridge({
      dataDir,
      bridgePort,
      appServerPort,
      firefoxProfile: profile,
      extraEnv: extraBridgeEnv,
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
          themeAttr: document.documentElement.getAttribute('data-egd-theme') || null,
          motionAttr: document.documentElement.getAttribute('data-egd-motion') || null,
          prefersDark: window.matchMedia?.('(prefers-color-scheme: dark)')?.matches === true,
          prefersReducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true,
          prefersContrastMore: window.matchMedia?.('(prefers-contrast: more)')?.matches === true,
          hasDeskTools: Boolean(egd.state?.deskTools?.execute && egd.state?.deskTools?.inspect),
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
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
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
// 3. Test 1 Specs — Ultra-Dense CJK / Mixed-Script / Long-Title Widgets
// ============================================================================

const DENSE_QUADRANT_6DOT_SPEC = Object.freeze({
  id: 'w27-cjk-quadrant-6dot',
  widgetType: 'compare',
  variant: 'quadrant',
  title: '실반영 핵심 과제 2×2 우선순위 분포 (CJK 집중 군집)',
  subtitle: '사용자 체감 영향도 × 구현 난이도 · 모서리 및 중앙 군집 6점 배치',
  xLabel: '사용자 체감 영향도 (Impact)',
  yLabel: '즉시 적용 용이성 (Feasibility)',
  quadrants: ['단기 집중 개선', '즉시 실반영', '장기 보류 검토', '단계적 전략 과제'],
  points: [
    { id: 'qp1', label: '온톨로지 기반 실시간 근거 추적', x: 86, y: 88, tone: 'good' },
    { id: 'qp2', label: '가상 PC 리소스 임대 회수', x: 92, y: 78, tone: 'primary' },
    { id: 'qp3', label: 'CJK 다국어 렌더링 품질 검증', x: 16, y: 86, tone: 'primary' },
    { id: 'qp4', label: '다크모드 고대비 접근성 인증', x: 48, y: 53, tone: 'good' },
    { id: 'qp5', label: '협업 IME 입력 잠금 보호', x: 55, y: 46, tone: 'warn' },
    { id: 'qp6', label: '협소 뷰포트 HUD 자동 회피', x: 84, y: 18, tone: 'bad' },
  ],
})

const DENSE_MATRIX_6ROW_SPEC = Object.freeze({
  id: 'w27-cjk-matrix-6row',
  widgetType: 'compare',
  variant: 'matrix',
  title: 'EG-Desk v2.7 실반영 모듈별 품질·성능 비교 매트릭스',
  subtitle: '6개 핵심 계층 · 한국어 상세 상태, 실측 지표, 등급 배지 검증',
  columns: ['실측 지표', '검증 상태', '품질 등급'],
  rows: [
    {
      label: '온톨로지 실시간 근거 추적 엔진',
      recommended: true,
      cells: [
        { text: '지연 11.4ms · 0건 누락', tone: 'good' },
        { text: '실측 통과 (100%)', tone: 'good' },
        { text: 'AAA 최우수', tone: 'primary' },
      ],
    },
    {
      label: '가상 PC 세션 격리 및 임대 회수',
      cells: [
        { text: '잔여 프로세스 0개 · 340MB', tone: 'good' },
        { text: '격리 검증 완료', tone: 'good' },
        { text: 'AA 안정', tone: 'primary' },
      ],
    },
    {
      label: 'CJK 장문 다크모드 시각 감사기',
      recommended: true,
      cells: [
        { text: '대비 8.4:1 · 겹침 0px²', tone: 'good' },
        { text: '게이트 활성', tone: 'primary' },
        { text: 'AAA 인증', tone: 'good' },
      ],
    },
    {
      label: '협소 뷰포트(800×600) HUD 회피기',
      cells: [
        { text: '여백 24px · 가림 0px²', tone: 'good' },
        { text: '동적 재배치 확인', tone: 'primary' },
        { text: 'AA 통과', tone: 'good' },
      ],
    },
    {
      label: '한글 IME 조합 중 편집·드래그 잠금',
      cells: [
        { text: '포커스 유실 0회 · 보존 100%', tone: 'good' },
        { text: '동시성 스트레스 통과', tone: 'warn' },
        { text: '필수 보호', tone: 'warn' },
      ],
    },
    {
      label: '원자적 다중 카드 되돌리기(⌘Z)',
      cells: [
        { text: '복원 18.2ms · 누수 0B', tone: 'neutral' },
        { text: '회귀 테스트 통과', tone: 'good' },
        { text: 'AA 표준', tone: 'neutral' },
      ],
    },
  ],
})

const DENSE_TIMELINE_6STEP_SPEC = Object.freeze({
  id: 'w27-cjk-timeline-6step',
  widgetType: 'diagram',
  variant: 'timeline',
  title: '실반영 6단계 통합 검증 및 배포 타임라인 (2026-12-17)',
  subtitle: '격리 부팅부터 CJK 다크모드·협소 뷰포트·IME 동시성 인증까지',
  items: [
    {
      id: 'st1',
      time: '09:00 · 1단계',
      title: '격리 브리지 · 헤드리스 Firefox 2프로세스 기동',
      detail: '임시 프로필과 자유 루프백 포트를 확보하고 실시간 SSE 연결을 수립합니다.',
      status: 'done',
    },
    {
      id: 'st2',
      time: '09:15 · 2단계',
      title: '온톨로지 근거 그래프 및 위젯 지형 배치',
      detail: '기존 카드 경계와 상단 레일·하단 독·디자인 바를 피해 충돌 없이 배치합니다.',
      status: 'done',
    },
    {
      id: 'st3',
      time: '09:30 · 3단계',
      title: '고밀도 CJK 6점 사분면 · 6행 표 · 6노드 순환 도식 감사',
      detail: '다크모드 1280×720 화면에서 내부 겹침, 텍스트 잘림, 폰트 크기 11px 하한을 점검합니다.',
      status: 'active',
    },
    {
      id: 'st4',
      time: '09:45 · 4단계',
      title: '협소 800×600 고대비 · 동작 줄이기 인증',
      detail: '재배치된 디자인 바와 HUD 안전 영역을 대조하고 rAF 카메라 루프 0회를 확인합니다.',
      status: 'active',
    },
    {
      id: 'st5',
      time: '10:00 · 5단계',
      title: '한글 IME 조합 및 사용자 드래그 동시성 잠금 검증',
      detail: 'SSE 에이전트 배치 요청이 동시에 들어와도 편집 포커스와 미완성 조합 문자를 지킵니다.',
      status: 'pending',
    },
    {
      id: 'st6',
      time: '10:15 · 6단계',
      title: '최종 배포 승인 게이트 및 스냅샷 아카이브',
      detail: '결함 0건과 동결 계약 0B 차이를 확인한 뒤 최종 승인 영수증을 기록합니다.',
      status: 'blocked',
    },
  ],
})

const DENSE_CYCLIC_FLOW_6NODE_SPEC = Object.freeze({
  id: 'w27-cjk-flow-6node-cyclic',
  widgetType: 'diagram',
  variant: 'flow',
  title: '6노드 분기·순환 실반영 승인 파이프라인 (Branch + Cycle)',
  subtitle: 'A→B→C→D→E→F 분기 흐름과 보류 롤백·사후 재검증 순환 간선',
  nodes: [
    { id: 'A', label: 'A. 초안 수집', sublabel: '문서·대화 근거 통합', tone: 'primary' },
    { id: 'B', label: 'B. 기하 감사', sublabel: '겹침·잘림 0px² 판정', tone: 'neutral' },
    { id: 'C', label: 'C. 승인 대기', sublabel: '1인칭 실행 확인', tone: 'warn' },
    { id: 'D', label: 'D. 보류 격리', sublabel: '위험 항목 자동 분리', tone: 'bad' },
    { id: 'E', label: 'E. 실반영 적용', sublabel: '원자적 보드 커밋', tone: 'good' },
    { id: 'F', label: 'F. 사후 모니터링', sublabel: '회귀·자원 연속 감시', tone: 'primary' },
  ],
  edges: [
    { from: 'A', to: 'B', label: '자동 검사' },
    { from: 'B', to: 'C', label: '기하 통과' },
    { from: 'B', to: 'D', label: '결함 감지' },
    { from: 'C', to: 'E', label: '승인 후 반영' },
    { from: 'D', to: 'B', label: '보류 시 롤백' },
    { from: 'E', to: 'F', label: '상태 전환' },
  ],
})

// ============================================================================
// 4. Test 2 Specs — Narrow 800x600 Bar Chart + Layered Architecture
// ============================================================================

const NARROW_BAR_CHART_SPEC = Object.freeze({
  id: 'w27-narrow-bar-chart',
  widgetType: 'chart',
  variant: 'bar',
  title: '800×600 협소 화면 핵심 통과율',
  subtitle: '고대비 · 동작 줄이기 동시 활성화 기준',
  unit: '%',
  max: 100,
  items: [
    { label: '안전 영역 정확도', value: 100, tone: 'good', caption: '이중 차감 0px 확인' },
    { label: 'HUD 비가림률', value: 100, tone: 'primary', caption: '독·레일·디자인바 0px²' },
    { label: '고대비 명암비', value: 96, tone: 'good', caption: 'WCAG AA/AAA 기준 충족' },
  ],
})

const NARROW_LAYERED_ARCH_SPEC = Object.freeze({
  id: 'w27-narrow-layers',
  widgetType: 'diagram',
  variant: 'layers',
  title: '협소 화면 3계층 공간 보호 구조',
  subtitle: 'viewport -> HUD clearance -> card placement',
  layers: [
    { id: 'L1', title: '1계층: 실시간 뷰포트 측정', tone: 'primary', items: ['safeViewportRect', 'resize 동기화'] },
    { id: 'L2', title: '2계층: 디자인 바 회피', tone: 'good', items: ['syncDesignBarClearance', '방향별 여백'] },
    { id: 'L3', title: '3계층: 무충돌 배치', tone: 'warn', items: ['resolveContextualPlacement', '0px² 겹침'] },
  ],
})

// ============================================================================
// TEST 1: Ultra-Dense CJK / Mixed-Script / Long-Title Widgets (1280x720 + Dark Mode)
// ============================================================================

test(
  'Wave 27 Test 1: Ultra-Dense CJK / Mixed-Script Widgets in Real Headless Firefox (1280x720 + Dark Mode)',
  { timeout: 120000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({
      width: 1280,
      height: 720,
      resetCameraToUnity: true,
      extraPrefs: [
        ['ui.systemUsesDarkTheme', 1],
        ['layout.css.prefers-color-scheme.content-override', 0],
        ['egdesk.displaySettings.v1', JSON.stringify({ theme: 'dark', motion: 'system' })],
      ],
    })
    const { bridge, firefox, bridgePort, bridgeBootMs, ffBootMs, bootState } = stack

    try {
      // Verify real Dark Mode is genuinely active in browser.xhtml
      const darkState = await firefox.callChrome(() => {
        try {
          if (window.browsingContext && 'prefersColorSchemeOverride' in window.browsingContext) {
            window.browsingContext.prefersColorSchemeOverride = 'dark'
          }
        } catch {}
        const root = document.documentElement
        const cs = window.getComputedStyle(root)
        const vp = document.getElementById('egd-canvas-viewport')
        const vpBg = vp ? window.getComputedStyle(vp).backgroundColor : ''
        const surfaceVar = cs.getPropertyValue('--egd-surface').trim()
        return {
          themeAttr: root.getAttribute('data-egd-theme'),
          prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
          surfaceVar,
          vpBg,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
        }
      })

      t.diagnostic(`[Wave 27 T1 DarkMode] ${JSON.stringify(darkState)}`)
      assert.equal(darkState.themeAttr, 'dark', 'Real Firefox must have data-egd-theme="dark"')
      assert.equal(darkState.prefersDark, true, 'Real Firefox must match (prefers-color-scheme: dark)')
      assert.ok(
        Math.abs(darkState.innerWidth - 1280) <= 64 && Math.abs(darkState.innerHeight - 720) <= 96,
        `Expected ~1280x720 laptop viewport, got ${darkState.innerWidth}x${darkState.innerHeight}`,
      )

      const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 15000 })
      const guideRes = await mcp.callTool('egdesk', {})
      assert.notEqual(guideRes.isError, true)
      const sessionToken = parseMcpToolJson(guideRes).sessionToken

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
        assert.notEqual(res.isError, true, `${label} desk_annotate failed: ${res.content?.[0]?.text}`)
        const parsed = parseMcpToolJson(res)
        assert.equal(parsed.ok, true, `${label} must return ok:true`)
        assert.ok(typeof parsed.createdId === 'string' && parsed.createdId.length > 0, `${label} must return createdId`)
        return parsed
      }

      const w1 = await spawnWidget(
        DENSE_QUADRANT_6DOT_SPEC,
        { relation: 'auto', topic: '우선순위 사분면' },
        'Widget 1 (6-dot quadrant)',
      )
      const w2 = await spawnWidget(
        DENSE_MATRIX_6ROW_SPEC,
        { anchorIds: [w1.createdId], relation: 'explain-anchor', topic: '성능 비교표' },
        'Widget 2 (6-row compare table)',
      )
      const w3 = await spawnWidget(
        DENSE_TIMELINE_6STEP_SPEC,
        { anchorIds: [w2.createdId], relation: 'extend-flow', topic: '6단계 타임라인' },
        'Widget 3 (6-step timeline)',
      )
      const w4 = await spawnWidget(
        DENSE_CYCLIC_FLOW_6NODE_SPEC,
        { anchorIds: [w1.createdId], relation: 'extend-flow', topic: '6노드 순환 도식' },
        'Widget 4 (6-node cyclic flow)',
      )

      const cardIds = [w1.createdId, w2.createdId, w3.createdId, w4.createdId]
      assert.equal(new Set(cardIds).size, 4, 'All 4 dense CJK widgets must have distinct card IDs')

      // Inspect real Firefox DOM rects + verify 0px² pairwise overlap & card structure
      const domReport = await firefox.callChrome((ids) => {
        const readRect = el => {
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const cards = ids.map(id => {
          const el = document.getElementById(id)
          if (!el) return null
          const r = readRect(el)
          return {
            id,
            widgetType: el.dataset.widgetType,
            widgetVariant: el.dataset.widgetVariant,
            rect: r,
            outerRect: { ...r, top: r.top - 32, height: r.height + 32 },
            quadDots: el.querySelectorAll('.egd-widget-quad-dot').length,
            quadLabels: el.querySelectorAll('.egd-widget-quad-label').length,
            matrixRows: el.querySelectorAll('tbody tr').length,
            matrixBadges: el.querySelectorAll('.egd-widget-badge').length,
            timelineItems: el.querySelectorAll('.egd-widget-timeline-item').length,
            flowNodes: el.querySelectorAll('.egd-widget-flow-node').length,
            flowEdgeLabels: el.querySelectorAll('.egd-widget-flow-edge-label').length,
          }
        })
        return { cards }
      }, cardIds)

      assert.equal(domReport.cards[0]?.quadDots, 6, 'Quadrant must render 6 dots')
      assert.equal(domReport.cards[0]?.quadLabels, 6, 'Quadrant must render 6 labels')
      assert.equal(domReport.cards[1]?.matrixRows, 6, 'Compare table must render 6 rows')
      assert.ok(domReport.cards[1]?.matrixBadges >= 2, 'Compare table must render recommended badges')
      assert.equal(domReport.cards[2]?.timelineItems, 6, 'Timeline must render 6 steps')
      assert.equal(domReport.cards[3]?.flowNodes, 6, 'Cyclic flow diagram must render 6 nodes')
      assert.equal(domReport.cards[3]?.flowEdgeLabels, 6, 'Cyclic flow diagram must render 6 Korean edge labels')

      for (let i = 0; i < domReport.cards.length; i++) {
        for (let j = i + 1; j < domReport.cards.length; j++) {
          const ov = rectOverlapAreaPx2(domReport.cards[i].outerRect, domReport.cards[j].outerRect)
          assert.equal(
            ov,
            0,
            `Pairwise outer card overlap between ${domReport.cards[i].id} and ${domReport.cards[j].id} MUST be 0px² (got ${ov}px²)`,
          )
        }
      }

      // Run real SSE RPC `desk_audit_visual` on EACH of the 4 cards individually (full un-truncated inner audit!)
      // AND across ALL 4 cards together!
      const perCardAudits = []
      for (const cid of cardIds) {
        const res = await mcp.callTool('egdesk', {
          action: 'desk_audit_visual',
          args: {
            cardId: cid,
            goal: `다크모드 1280x720 고밀도 CJK 위젯(${cid}) 기하 무결성 검증`,
            runDecisionAudit: false,
          },
          sessionToken,
        })
        assert.notEqual(res.isError, true, `desk_audit_visual(${cid}) failed: ${res.content?.[0]?.text}`)
        const body = parseMcpToolJson(res)
        const ga = body.audit.geometryAudit
        perCardAudits.push({ cardId: cid, elementCount: ga.summary.elementCount, defectCount: ga.defectCount, byCode: ga.summary.byCode, defects: ga.defects })
        t.diagnostic(`[Wave 27 T1 per-card audit ${cid}] elements=${ga.summary.elementCount} defects=${ga.defectCount} byCode=${JSON.stringify(ga.summary.byCode)}`)
        if (ga.defectCount > 0) {
          t.diagnostic(`[Wave 27 T1 DEFECTS ${cid}] ${JSON.stringify(ga.defects, null, 2)}`)
        }
      }

      const mergedAuditRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardIds,
          goal: '다크모드 1280x720 4종 고밀도 CJK 위젯 통합 기하 감사',
          runDecisionAudit: false,
        },
        sessionToken,
      })
      assert.notEqual(mergedAuditRes.isError, true, `Merged desk_audit_visual failed: ${mergedAuditRes.content?.[0]?.text}`)
      const mergedGa = parseMcpToolJson(mergedAuditRes).audit.geometryAudit
      t.diagnostic(`[Wave 27 T1 merged audit] elements=${mergedGa.summary.elementCount} defects=${mergedGa.defectCount} byCode=${JSON.stringify(mergedGa.summary.byCode)}`)
      if (mergedGa.defectCount > 0) {
        t.diagnostic(`[Wave 27 T1 MERGED DEFECTS] ${JSON.stringify(mergedGa.defects, null, 2)}`)
      }

      // Frame all 4 dense CJK widgets strictly inside the real HUD-free viewport & capture full-overlay PNG
      await firefox.callChrome((ids) => {
        const readVis = id => {
          const el = document.getElementById(id)
          if (!el || el.hidden) return null
          const cs = window.getComputedStyle(el)
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0)) return null
          const r = el.getBoundingClientRect()
          return r && r.width > 0 && r.height > 0 ? r : null
        }
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const id of ids) {
          const el = document.getElementById(id)
          if (!el) continue
          const x = parseFloat(el.style.left) || 0
          const y = parseFloat(el.style.top) || 0
          const w = parseFloat(el.style.width) || el.offsetWidth || 420
          const h = parseFloat(el.style.height) || el.offsetHeight || 280
          minX = Math.min(minX, x - 16)
          minY = Math.min(minY, y - 48)
          maxX = Math.max(maxX, x + w + 16)
          maxY = Math.max(maxY, y + h + 16)
        }
        if (Number.isFinite(minX) && Number.isFinite(maxX)) {
          const boxW = Math.max(1, maxX - minX)
          const boxH = Math.max(1, maxY - minY)
          const bag = readVis('egd-preset-bag')
          const rail = readVis('egd-desk-rail')
          const dock = readVis('egd-dock')
          const dbar = readVis('egd-canvas-design-bar')
          const padLeft = Math.max(96, bag ? Math.ceil(bag.right + 20) : 96)
          const padRight = Math.max(96, dbar && dbar.left > window.innerWidth * 0.5 ? Math.ceil(window.innerWidth - dbar.left + 20) : 96)
          const padTop = Math.max(108, rail ? Math.ceil(rail.bottom + 56) : 108)
          const padBottom = Math.max(96, dock ? Math.ceil(window.innerHeight - dock.top + 20) : 96)
          const availW = Math.max(320, window.innerWidth - padLeft - padRight)
          const availH = Math.max(240, window.innerHeight - padTop - padBottom)
          const fitZoom = Math.max(0.28, Math.min(1, Math.min(availW / boxW, availH / boxH)))
          const panX = Math.round(padLeft + (availW - boxW * fitZoom) / 2 - minX * fitZoom)
          const panY = Math.round(padTop + (availH - boxH * fitZoom) / 2 - minY * fitZoom)
          window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: panX, y: panY }, zoom: fitZoom }, { immediate: true })
        }
      }, cardIds)

      const shot = await firefox.takeChromeScreenshot('w27-01-real-firefox-dark-1280x720-dense-cjk.png')
      assert.ok(fs.existsSync(shot.path), 'Dark mode 1280x720 screenshot must exist')
      assert.ok(shot.bytes > 15 * 1024, `Screenshot must be > 15KB (got ${shot.bytes}B)`)

      // Assert ZERO defects across every individual card audit AND merged 4-card audit
      for (const pa of perCardAudits) {
        const byCode = pa.byCode || {}
        assert.equal(byCode.inner_element_overlap || 0, 0, `${pa.cardId}: expected 0 inner_element_overlap, got ${JSON.stringify(pa.defects)}`)
        assert.equal(byCode.text_overflow_parent || 0, 0, `${pa.cardId}: expected 0 text_overflow_parent, got ${JSON.stringify(pa.defects)}`)
        assert.equal(byCode.text_clipping || 0, 0, `${pa.cardId}: expected 0 text_clipping, got ${JSON.stringify(pa.defects)}`)
        assert.equal(byCode.unreadable_font || 0, 0, `${pa.cardId}: expected 0 unreadable_font, got ${JSON.stringify(pa.defects)}`)
        assert.equal(byCode.hud_occlusion || 0, 0, `${pa.cardId}: expected 0 hud_occlusion, got ${JSON.stringify(pa.defects)}`)
        assert.equal(byCode.outer_card_collision || 0, 0, `${pa.cardId}: expected 0 outer_card_collision, got ${JSON.stringify(pa.defects)}`)
        assert.equal(byCode.empty_placeholder || 0, 0, `${pa.cardId}: expected 0 empty_placeholder, got ${JSON.stringify(pa.defects)}`)
        assert.equal(pa.defectCount, 0, `${pa.cardId}: expected 0 total defects, got ${JSON.stringify(pa.defects)}`)
      }
      assert.equal(mergedGa.ok, true, `Merged 4-card audit must pass with 0 defects; got: ${JSON.stringify(mergedGa.defects)}`)
      assert.equal(mergedGa.defectCount, 0)

      const totalMs = Date.now() - t0
      t.diagnostic(
        `[Wave 27 Test 1 PASS] total=${totalMs}ms bridgeBoot=${bridgeBootMs}ms firefoxBoot=${ffBootMs}ms `
        + `bridgePort=${bridgePort} marionettePort=${firefox.marionettePort} `
        + `cards=${JSON.stringify(cardIds)} png=${shot.path} (${shot.width}x${shot.height}, ${shot.bytes}B)`,
      )
    } finally {
      await stack.teardown()
    }
  },
)

// ============================================================================
// TEST 2: Narrow Viewport (800x600) + Relocated Design Bar + High-Contrast + Reduced Motion
// ============================================================================

test(
  'Wave 27 Test 2: Narrow 800x600 Viewport + Relocated #egd-canvas-design-bar + High-Contrast + prefers-reduced-motion',
  { timeout: 120000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({
      width: 800,
      height: 600,
      resetCameraToUnity: true,
      extraPrefs: [
        ['ui.prefersReducedMotion', 1],
        ['egdesk.displaySettings.v1', JSON.stringify({ theme: 'system', motion: 'reduce' })],
      ],
    })
    const { bridge, firefox, bridgeBootMs, ffBootMs } = stack

    try {
      // Enable real Gecko prefers-contrast: more + prefers-reduced-motion: reduce on browser.xhtml chrome browsingContext
      const mediaState = await firefox.callChrome(async () => {
        const bc = window.browsingContext
        let contrastOverrideApplied = false
        let motionOverrideApplied = false
        try {
          if (bc && 'prefersContrastOverride' in bc) {
            bc.prefersContrastOverride = 'more'
            contrastOverrideApplied = true
          }
        } catch {}
        try {
          if (bc && 'prefersReducedMotionOverride' in bc) {
            bc.prefersReducedMotionOverride = 'reduce'
            motionOverrideApplied = true
          }
        } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          motionAttr: document.documentElement.getAttribute('data-egd-motion'),
          prefersReducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
          prefersContrastMore: window.matchMedia('(prefers-contrast: more)').matches,
          contrastOverrideApplied,
          motionOverrideApplied,
        }
      })

      t.diagnostic(`[Wave 27 T2 Media/Viewport] ${JSON.stringify(mediaState)}`)
      assert.ok(
        Math.abs(mediaState.innerWidth - 800) <= 64 && Math.abs(mediaState.innerHeight - 600) <= 96,
        `Expected ~800x600 narrow viewport, got ${mediaState.innerWidth}x${mediaState.innerHeight}`,
      )
      assert.equal(mediaState.prefersReducedMotion, true, 'prefers-reduced-motion: reduce MUST be active')
      assert.equal(mediaState.motionAttr, 'reduce', 'data-egd-motion="reduce" MUST be active')
      assert.equal(mediaState.prefersContrastMore, true, 'prefers-contrast: more MUST be active in Gecko')

      const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 15000 })
      const guideRes = await mcp.callTool('egdesk', {})
      assert.notEqual(guideRes.isError, true)
      const sessionToken = parseMcpToolJson(guideRes).sessionToken

      // Verify initial safeViewportRect & topography.viewportWorldSafeRect at 800x600
      const inspectBeforeRes = await mcp.callTool('egdesk', { action: 'desk_inspect', args: {}, sessionToken })
      assert.notEqual(inspectBeforeRes.isError, true)
      const inspectBefore = parseMcpToolJson(inspectBeforeRes)
      assert.equal(inspectBefore.ok, true)
      assert.equal(inspectBefore.live, true)

      const safeBefore = inspectBefore.viewport
      const safeWorldBefore = inspectBefore.topography?.viewportWorldSafeRect
      const zoomBefore = inspectBefore.camera?.zoom || 1
      assert.ok(safeBefore && safeBefore.width > 100 && safeBefore.height > 100, `safeViewportRect must be strictly positive at 800x600, got ${JSON.stringify(safeBefore)}`)
      assert.ok(safeWorldBefore, 'topography.viewportWorldSafeRect must be present')
      assert.ok(
        Math.abs(safeWorldBefore.width - safeBefore.width / zoomBefore) <= 8
        && Math.abs(safeWorldBefore.height - safeBefore.height / zoomBefore) <= 8,
        `viewportWorldSafeRect (${safeWorldBefore.width}x${safeWorldBefore.height}) must match safeViewportRect()/zoom (${(safeBefore.width / zoomBefore).toFixed(1)}x${(safeBefore.height / zoomBefore).toFixed(1)}) with ZERO double subtraction`,
      )

      // Spawn 2 widgets via desk_annotate(placementIntent): bar_chart + layered_architecture
      const barRes = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: NARROW_BAR_CHART_SPEC,
          placementIntent: { relation: 'auto', topic: '협소 화면 지표' },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(barRes.isError, true, `bar_chart desk_annotate failed: ${barRes.content?.[0]?.text}`)
      const barId = parseMcpToolJson(barRes).createdId

      // Trigger design-bar clearance sync after first widget so #egd-canvas-design-bar relocates if needed on 800x600
      await firefox.callChrome(async () => {
        try { window.__egdesk?.state?.canvasDesignBar?.flushDeferredClearance?.() } catch {}
        window.dispatchEvent(new Event('resize'))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      // Inspect safeViewportRect again after design-bar clearance sync
      const inspectMidRes = await mcp.callTool('egdesk', { action: 'desk_inspect', args: {}, sessionToken })
      assert.notEqual(inspectMidRes.isError, true)
      const inspectMid = parseMcpToolJson(inspectMidRes)
      const safeMid = inspectMid.viewport
      const safeWorldMid = inspectMid.topography?.viewportWorldSafeRect
      const zoomMid = inspectMid.camera?.zoom || 1
      assert.ok(safeMid && safeMid.width > 100 && safeMid.height > 100, `Post-relocation safeViewportRect must be strictly positive: ${JSON.stringify(safeMid)}`)
      assert.ok(
        Math.abs(safeWorldMid.width - safeMid.width / zoomMid) <= 8
        && Math.abs(safeWorldMid.height - safeMid.height / zoomMid) <= 8,
        `Post-relocation viewportWorldSafeRect (${safeWorldMid.width}x${safeWorldMid.height}) must match safeViewportRect()/zoom (${(safeMid.width / zoomMid).toFixed(1)}x${(safeMid.height / zoomMid).toFixed(1)})`,
      )

      // Spawn 2nd widget (layered_architecture) via desk_annotate(placementIntent)
      const layersRes = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: NARROW_LAYERED_ARCH_SPEC,
          placementIntent: {
            anchorIds: [barId],
            relation: 'extend-flow',
            topic: '협소 화면 계층 구조',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(layersRes.isError, true, `layered_architecture desk_annotate failed: ${layersRes.content?.[0]?.text}`)
      const layersId = parseMcpToolJson(layersRes).createdId
      assert.ok(layersId && layersId !== barId)

      await firefox.callChrome(async () => {
        try { window.__egdesk?.state?.canvasDesignBar?.flushDeferredClearance?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      // Measure real DOM rects for both cards + all HUDs (#egd-dock, #egd-desk-rail, #egd-canvas-design-bar)
      const domNarrow = await firefox.callChrome((id1, id2) => {
        const readVisRect = el => {
          if (!el || el.hidden) return null
          const cs = window.getComputedStyle(el)
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0)) return null
          const r = el.getBoundingClientRect()
          if (!r || r.width <= 0 || r.height <= 0) return null
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const readOuter = id => {
          const el = document.getElementById(id)
          const r = readVisRect(el)
          return r ? { ...r, top: r.top - 32, height: r.height + 32 } : null
        }
        const designBar = document.getElementById('egd-canvas-design-bar')
        return {
          card1: readOuter(id1),
          card2: readOuter(id2),
          huds: {
            'egd-dock': readVisRect(document.getElementById('egd-dock')),
            'egd-desk-rail': readVisRect(document.getElementById('egd-desk-rail')),
            'egd-canvas-design-bar': readVisRect(designBar),
          },
          designBarMeta: designBar ? {
            avoid: designBar.dataset?.egdAvoid || null,
            orient: designBar.getAttribute('aria-orientation') || null,
          } : null,
        }
      }, barId, layersId)

      t.diagnostic(`[Wave 27 T2 DOM 800x600] ${JSON.stringify(domNarrow)}`)
      assert.ok(domNarrow.card1 && domNarrow.card2, 'Both cards must be rendered at 800x600')

      const cardPairOverlap = rectOverlapAreaPx2(domNarrow.card1, domNarrow.card2)
      assert.equal(cardPairOverlap, 0, `Outer card overlap at 800x600 MUST be 0px² (got ${cardPairOverlap}px²)`)

      for (const [cardLabel, cardRect] of [['bar_chart', domNarrow.card1], ['layered_architecture', domNarrow.card2]]) {
        for (const [hudId, hudRect] of Object.entries(domNarrow.huds)) {
          if (!hudRect) continue
          const ov = rectOverlapAreaPx2(cardRect, hudRect)
          assert.equal(
            ov,
            0,
            `${cardLabel} at 800x600 MUST have 0px² overlap with #${hudId} (got ${ov}px²; card=${JSON.stringify(cardRect)}, hud=${JSON.stringify(hudRect)})`,
          )
        }
      }

      // Run real Firefox `desk_audit_visual` on both cards at 800x600
      const auditRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardIds: [barId, layersId],
          goal: '800x600 협소 고대비 뷰포트 2위젯 기하 감사',
          runDecisionAudit: false,
        },
        sessionToken,
      })
      assert.notEqual(auditRes.isError, true, `800x600 desk_audit_visual failed: ${auditRes.content?.[0]?.text}`)
      const ga = parseMcpToolJson(auditRes).audit.geometryAudit
      t.diagnostic(`[Wave 27 T2 Audit 800x600] elements=${ga.summary.elementCount} defects=${ga.defectCount} byCode=${JSON.stringify(ga.summary.byCode)}`)
      if (ga.defectCount > 0) {
        t.diagnostic(`[Wave 27 T2 DEFECTS] ${JSON.stringify(ga.defects, null, 2)}`)
      }
      assert.equal(ga.ok, true, `800x600 desk_audit_visual MUST have 0 defects; got: ${JSON.stringify(ga.defects)}`)
      assert.equal(ga.defectCount, 0)

      // Verify relocated #egd-canvas-design-bar orientation on narrow 800x600:
      // Pan slightly left so card2 sits over the default right-edge design-bar slot, forcing
      // syncDesignBarClearance() to relocate #egd-canvas-design-bar, then verify safeViewportRect()
      // and topography.viewportWorldSafeRect remain strictly positive & HUD-clear with zero double subtraction!
      const relocatedCheck = await firefox.callChrome(async (id2) => {
        const card2 = document.getElementById(id2)
        const dbar = document.getElementById('egd-canvas-design-bar')
        const r2 = card2?.getBoundingClientRect()
        const savedPan = { ...(window.__egdesk.state.pan || { x: 0, y: 0 }) }
        const savedZoom = window.__egdesk.state.zoom || 1
        // Pan so card2 overlaps x=[722..786], y=[210..390] (default right-edge design bar)
        const shiftX = r2 ? Math.round(680 - r2.left) : -140
        window.__egdesk.state.setCanvasViewportTarget({ pan: { x: savedPan.x + shiftX, y: savedPan.y }, zoom: savedZoom }, { immediate: true })
        try { window.__egdesk?.state?.canvasDesignBar?.flushDeferredClearance?.() } catch {}
        window.dispatchEvent(new Event('resize'))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const dr = dbar?.getBoundingClientRect()
        return {
          savedPan,
          savedZoom,
          avoid: dbar?.dataset?.egdAvoid || null,
          orient: dbar?.getAttribute('aria-orientation') || null,
          barRect: dr ? { left: Math.round(dr.left), top: Math.round(dr.top), right: Math.round(dr.right), bottom: Math.round(dr.bottom), width: Math.round(dr.width), height: Math.round(dr.height) } : null,
        }
      }, layersId)
      const inspectRelocatedRes = await mcp.callTool('egdesk', { action: 'desk_inspect', args: {}, sessionToken })
      assert.notEqual(inspectRelocatedRes.isError, true)
      const inspectRelocated = parseMcpToolJson(inspectRelocatedRes)
      const safeReloc = inspectRelocated.viewport
      const safeWorldReloc = inspectRelocated.topography?.viewportWorldSafeRect
      const zoomReloc = inspectRelocated.camera?.zoom || 1
      t.diagnostic(`[Wave 27 T2 Relocated DesignBar] meta=${JSON.stringify(relocatedCheck)} safe=${JSON.stringify(safeReloc)} safeWorld=${JSON.stringify(safeWorldReloc)}`)
      assert.ok(relocatedCheck.avoid, `Expected #egd-canvas-design-bar to relocate when occluded at 800x600 (got ${JSON.stringify(relocatedCheck)})`)
      assert.ok(safeReloc && safeReloc.width > 100 && safeReloc.height > 100, `Relocated safeViewportRect must remain strictly positive: ${JSON.stringify(safeReloc)}`)
      assert.ok(
        Math.abs(safeWorldReloc.width - safeReloc.width / zoomReloc) <= 8
        && Math.abs(safeWorldReloc.height - safeReloc.height / zoomReloc) <= 8,
        `Relocated viewportWorldSafeRect (${safeWorldReloc.width}x${safeWorldReloc.height}) must match safeViewportRect()/zoom (${(safeReloc.width / zoomReloc).toFixed(1)}x${(safeReloc.height / zoomReloc).toFixed(1)}) with ZERO double subtraction`,
      )
      if (relocatedCheck.barRect) {
        const barSafeOverlap = rectOverlapAreaPx2(safeReloc, relocatedCheck.barRect)
        assert.equal(barSafeOverlap, 0, `safeViewportRect MUST exclude relocated #egd-canvas-design-bar (${relocatedCheck.avoid}); overlap=${barSafeOverlap}px²`)
      }

      // Restore pan & verify `prefers-reduced-motion: reduce` triggers ZERO rAF camera animation loops!
      await firefox.callChrome(async (sp, sz) => {
        window.__egdesk.state.setCanvasViewportTarget({ pan: sp, zoom: sz }, { immediate: true })
        try { window.__egdesk?.state?.canvasDesignBar?.flushDeferredClearance?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, relocatedCheck.savedPan, relocatedCheck.savedZoom)
      const reducedMotionCheck = await firefox.callChrome(() => {
        const origRaf = window.requestAnimationFrame
        const cameraRafTraces = []
        let totalRafCalls = 0
        window.requestAnimationFrame = function instrumentedRaf(cb) {
          totalRafCalls += 1
          const name = cb?.name || ''
          const src = typeof cb === 'function' ? String(cb).slice(0, 120) : ''
          if (/animateToTargets|zoomTarget|panTarget/i.test(name + ' ' + src)) {
            cameraRafTraces.push({ name, src })
          }
          return origRaf.call(this, cb)
        }
        try {
          // Call WITHOUT { immediate: true } — prefers-reduced-motion MUST snap synchronously with 0 camera rAF!
          window.__egdesk.state.setCanvasViewportTarget({ pan: { x: -48, y: -24 }, zoom: 0.9 })
          const afterViewport = {
            pan: { ...window.__egdesk.state.pan },
            panTarget: { ...window.__egdesk.state.panTarget },
            zoom: window.__egdesk.state.zoom,
            zoomTarget: window.__egdesk.state.zoomTarget,
          }
          window.__egdesk.state.setCanvasPanTarget({ x: -16, y: -12 })
          const afterPan = {
            pan: { ...window.__egdesk.state.pan },
            panTarget: { ...window.__egdesk.state.panTarget },
          }
          return { totalRafCalls, cameraRafTraces, afterViewport, afterPan }
        } finally {
          window.requestAnimationFrame = origRaf
        }
      })

      t.diagnostic(`[Wave 27 T2 ReducedMotion rAF Check] ${JSON.stringify(reducedMotionCheck)}`)
      assert.equal(
        reducedMotionCheck.cameraRafTraces.length,
        0,
        `prefers-reduced-motion MUST trigger 0 rAF camera animation loops (got ${JSON.stringify(reducedMotionCheck.cameraRafTraces)})`,
      )
      assert.deepEqual(
        reducedMotionCheck.afterViewport.pan,
        { x: -48, y: -24 },
        'setCanvasViewportTarget under reduced motion must snap pan immediately on the same tick',
      )
      assert.equal(
        reducedMotionCheck.afterViewport.zoom,
        0.9,
        'setCanvasViewportTarget under reduced motion must snap zoom immediately on the same tick',
      )
      assert.deepEqual(
        reducedMotionCheck.afterPan.pan,
        { x: -16, y: -12 },
        'setCanvasPanTarget under reduced motion must snap pan immediately on the same tick',
      )

      // Frame both cards strictly inside the real HUD-free viewport for the 800x600 real Firefox PNG capture
      await firefox.callChrome((ids) => {
        const readVis = id => {
          const el = document.getElementById(id)
          if (!el || el.hidden) return null
          const cs = window.getComputedStyle(el)
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0)) return null
          const r = el.getBoundingClientRect()
          return r && r.width > 0 && r.height > 0 ? r : null
        }
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const id of ids) {
          const el = document.getElementById(id)
          if (!el) continue
          const x = parseFloat(el.style.left) || 0
          const y = parseFloat(el.style.top) || 0
          const w = parseFloat(el.style.width) || el.offsetWidth || 380
          const h = parseFloat(el.style.height) || el.offsetHeight || 220
          minX = Math.min(minX, x - 14)
          minY = Math.min(minY, y - 44)
          maxX = Math.max(maxX, x + w + 14)
          maxY = Math.max(maxY, y + h + 14)
        }
        if (Number.isFinite(minX) && Number.isFinite(maxX)) {
          const boxW = Math.max(1, maxX - minX)
          const boxH = Math.max(1, maxY - minY)
          const bag = readVis('egd-preset-bag')
          const rail = readVis('egd-desk-rail')
          const dock = readVis('egd-dock')
          const dbar = readVis('egd-canvas-design-bar')
          const padLeft = Math.max(92, bag ? Math.ceil(bag.right + 18) : 92)
          const dbarEl = document.getElementById('egd-canvas-design-bar')
          const dbarIsRightVertical = dbar && dbarEl?.getAttribute?.('aria-orientation') !== 'horizontal' && dbar.left > window.innerWidth * 0.5
          const padRight = Math.max(92, dbarIsRightVertical ? Math.ceil(window.innerWidth - dbar.left + 18) : 92)
          const padTop = Math.max(108, rail ? Math.ceil(rail.bottom + 56) : 108)
          const padBottom = Math.max(104, dock ? Math.ceil(window.innerHeight - dock.top + 36) : 104)
          const availW = Math.max(240, window.innerWidth - padLeft - padRight)
          const availH = Math.max(180, window.innerHeight - padTop - padBottom)
          const fitZoom = Math.max(0.35, Math.min(1, Math.min(availW / boxW, availH / boxH)))
          const panX = Math.round(padLeft + (availW - boxW * fitZoom) / 2 - minX * fitZoom)
          const panY = Math.round(padTop + (availH - boxH * fitZoom) / 2 - minY * fitZoom)
          window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: panX, y: panY }, zoom: fitZoom }, { immediate: true })
        }
      }, [barId, layersId])

      const shot = await firefox.takeChromeScreenshot('w27-02-real-firefox-narrow-800x600.png')
      assert.ok(fs.existsSync(shot.path), '800x600 narrow screenshot must exist')
      assert.ok(shot.bytes > 10 * 1024, `800x600 screenshot must be > 10KB (got ${shot.bytes}B)`)

      const totalMs = Date.now() - t0
      t.diagnostic(
        `[Wave 27 Test 2 PASS] total=${totalMs}ms bridgeBoot=${bridgeBootMs}ms firefoxBoot=${ffBootMs}ms `
        + `cards=${JSON.stringify([barId, layersId])} designBar=${JSON.stringify(domNarrow.designBarMeta)} `
        + `png=${shot.path} (${shot.width}x${shot.height}, ${shot.bytes}B)`,
      )
    } finally {
      await stack.teardown()
    }
  },
)

// ============================================================================
// TEST 3: Live Korean IME Composition & Human Drag/Edit Mutex Under Concurrent SSE
// ============================================================================

test(
  'Wave 27 Test 3: Real-Firefox Live Korean IME Composition & Drag/Edit Mutex Under Concurrent SSE desk_annotate / desk_arrange',
  { timeout: 120000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({
      width: 1440,
      height: 900,
      resetCameraToUnity: true,
      extraBridgeEnv: {
        EGDESK_WIDGET_TITLE_EDIT_BUTTON: 'on',
      },
    })
    const { bridge, firefox, bridgeBootMs, ffBootMs } = stack

    try {
      const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 15000 })
      const guideRes = await mcp.callTool('egdesk', {})
      assert.notEqual(guideRes.isError, true)
      const sessionToken = parseMcpToolJson(guideRes).sessionToken

      // Spawn editable memo card + widget card1
      const memoRes = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'memo',
          text: '초기 메모: ',
          placementIntent: { relation: 'auto', topic: '사용자 편집 메모' },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(memoRes.isError, true, `Memo spawn failed: ${memoRes.content?.[0]?.text}`)
      const memoId = parseMcpToolJson(memoRes).createdId

      const card1Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: {
            id: 'w27-ime-widget-card1',
            widgetType: 'chart',
            variant: 'bar',
            title: '실시간 편집 보호 대상 카드',
            subtitle: '동시성 잠금 및 IME 보존 검증',
            unit: '%',
            max: 100,
            items: [
              { label: '포커스 보존', value: 100, tone: 'good' },
              { label: '드래그 잠금', value: 100, tone: 'primary' },
            ],
          },
          placementIntent: {
            anchorIds: [memoId],
            relation: 'explain-beside',
            topic: '동시성 보호 지표',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(card1Res.isError, true, `card1 spawn failed: ${card1Res.content?.[0]?.text}`)
      const card1Id = parseMcpToolJson(card1Res).createdId

      // ------------------------------------------------------------------
      // Subtest 3A: Active Korean IME composition inside memo <textarea>
      //             + concurrent MCP desk_arrange (targeting memo) & desk_annotate (beside memo)
      // ------------------------------------------------------------------
      const memoBeforeIme = await firefox.callChrome((mid) => {
        const card = document.getElementById(mid)
        const ta = card?.querySelector('textarea.egd-memo-text')
        if (!card || !ta) throw new Error(`Memo card or textarea missing for ${mid}`)
        ta.focus()
        ta.selectionStart = ta.selectionEnd = ta.value.length
        ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, cancelable: true, data: '' }))
        ta.value = '초기 메모: 한글'
        ta.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, cancelable: true, data: '한글' }))
        return {
          activeTag: document.activeElement?.tagName || null,
          isTaFocused: document.activeElement === ta,
          value: ta.value,
          left: parseFloat(card.style.left) || 0,
          top: parseFloat(card.style.top) || 0,
        }
      }, memoId)

      assert.equal(memoBeforeIme.isTaFocused, true, 'Memo textarea must have focus before concurrent SSE calls')
      assert.equal(memoBeforeIme.value, '초기 메모: 한글')

      // Fire concurrent MCP desk_arrange targeting the actively-composed memo + concurrent desk_annotate beside it!
      const [arrangeMemoRes, besideMemoRes] = await Promise.all([
        mcp.callTool('egdesk', {
          action: 'desk_arrange',
          args: {
            placements: [{ cardId: memoId, x: 960, y: 540 }],
          },
          sessionToken,
        }),
        mcp.callTool('egdesk', {
          action: 'desk_annotate',
          args: {
            kind: 'widget',
            spec: {
              id: 'w27-ime-concurrent-beside',
              widgetType: 'compare',
              variant: 'side-by-side',
              title: '동시 생성 보조 위젯',
              subtitle: 'IME 조합 중 옆 영역 안전 배치',
              left: { heading: '사용자 입력', tone: 'good', points: ['포커스 유지', '미완성 한글 보존'] },
              right: { heading: '에이전트 배치', tone: 'primary', points: ['인접 빈 공간 탐색', '0px² 충돌 회피'] },
            },
            placementIntent: {
              anchorIds: [memoId],
              relation: 'explain-beside',
              topic: 'IME 동시 보조 카드',
            },
            autoAvoidOverlap: true,
          },
          sessionToken,
        }),
      ])

      assert.notEqual(arrangeMemoRes.isError, true, `Concurrent desk_arrange failed: ${arrangeMemoRes.content?.[0]?.text}`)
      assert.notEqual(besideMemoRes.isError, true, `Concurrent desk_annotate beside memo failed: ${besideMemoRes.content?.[0]?.text}`)
      const arrangeMemoBody = parseMcpToolJson(arrangeMemoRes)
      const besideMemoBody = parseMcpToolJson(besideMemoRes)
      const besideCardId = besideMemoBody.createdId

      t.diagnostic(`[Wave 27 T3A Concurrent Memo IME] arrange=${JSON.stringify(arrangeMemoBody)} besideId=${besideCardId}`)

      const memoDuringIme = await firefox.callChrome((mid, bid) => {
        const memoCard = document.getElementById(mid)
        const ta = memoCard?.querySelector('textarea.egd-memo-text')
        const besideCard = document.getElementById(bid)
        const readOuter = el => {
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top - 32, right: r.right, bottom: r.bottom, width: r.width, height: r.height + 32 }
        }
        return {
          isTaFocused: document.activeElement === ta,
          activeClass: document.activeElement?.className || '',
          value: ta?.value ?? null,
          left: parseFloat(memoCard?.style.left) || 0,
          top: parseFloat(memoCard?.style.top) || 0,
          memoOuter: readOuter(memoCard),
          besideOuter: readOuter(besideCard),
        }
      }, memoId, besideCardId)

      assert.equal(
        memoDuringIme.isTaFocused,
        true,
        `Active focus inside memo textarea MUST NOT be stolen during concurrent SSE desk_annotate/desk_arrange (activeClass="${memoDuringIme.activeClass}")`,
      )
      assert.equal(
        memoDuringIme.value,
        '초기 메모: 한글',
        'Uncommitted Korean IME text ("한글") MUST be 100% preserved during concurrent SSE calls',
      )
      assert.ok(
        Array.isArray(arrangeMemoBody.skippedMutex) && arrangeMemoBody.skippedMutex.includes(memoId),
        `Concurrent desk_arrange targeting memo under active Korean IME composition MUST respect edit mutex (got ${JSON.stringify(arrangeMemoBody)})`,
      )
      assert.equal(memoDuringIme.left, memoBeforeIme.left, 'Memo left coordinate MUST NOT be overwritten during active IME composition')
      assert.equal(memoDuringIme.top, memoBeforeIme.top, 'Memo top coordinate MUST NOT be overwritten during active IME composition')
      assert.equal(
        rectOverlapAreaPx2(memoDuringIme.memoOuter, memoDuringIme.besideOuter),
        0,
        'Concurrent new-card desk_annotate MUST land with 0px² overlap against user active memo card',
      )

      // Complete Korean IME composition (`compositionend`) and verify full Korean text survives intact!
      const memoAfterImeEnd = await firefox.callChrome((mid) => {
        const card = document.getElementById(mid)
        const ta = card?.querySelector('textarea.egd-memo-text')
        ta.value = '초기 메모: 한글 입력 완료'
        ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, cancelable: true, data: '한글 입력 완료' }))
        ta.dispatchEvent(new Event('input', { bubbles: true }))
        return {
          isTaFocused: document.activeElement === ta,
          value: ta.value,
          recordText: card._memoRecord?.text || '',
        }
      }, memoId)

      assert.equal(memoAfterImeEnd.isTaFocused, true, 'Memo textarea must remain focused after compositionend')
      assert.equal(memoAfterImeEnd.value, '초기 메모: 한글 입력 완료', 'Full Korean text must stay intact after compositionend')
      assert.equal(memoAfterImeEnd.recordText, '초기 메모: 한글 입력 완료', 'Memo record must stage full Korean text')

      // ------------------------------------------------------------------
      // Subtest 3B: Active Korean IME composition inside card1's inline title editor
      //             + concurrent desk_annotate(updateExistingCandidate: card1)
      // ------------------------------------------------------------------
      const card1ImeStart = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        if (!card) throw new Error(`Widget card missing for ${cid}`)
        try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
        const chromeItem = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${cid}"]`)
        const editBtn = chromeItem?.querySelector('.egd-card-chrome-btn-edit-title') || null
        if (editBtn) {
          editBtn.click()
        } else {
          const legacyTitle = card.querySelector('.egd-widget-card-title')
          if (!legacyTitle) throw new Error(`Widget title missing for ${cid}`)
          legacyTitle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2, view: window }))
        }
        const input = chromeItem?.querySelector('input.egd-widget-title-input')
          || card.querySelector('input.egd-widget-title-input')
          || document.querySelector('#egd-card-chrome-layer input.egd-widget-title-input')
        if (!input) throw new Error(`Inline widget title editor did not open for ${cid} (hasEditBtn=${Boolean(editBtn)})`)
        input.focus()
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, cancelable: true, data: '' }))
        input.value = '한글'
        input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, cancelable: true, data: '한글' }))
        return {
          isInputFocused: document.activeElement === input,
          mountedInChromeBar: Boolean(chromeItem?.contains(input)),
          value: input.value,
        }
      }, card1Id)

      assert.equal(card1ImeStart.isInputFocused, true, 'Widget inline title input must have focus')
      assert.equal(card1ImeStart.value, '한글')

      // Concurrent desk_annotate targeting card1 via same topic + updateExistingCandidate
      const updateCard1Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: {
            id: 'w27-ime-widget-card1-v2',
            widgetType: 'chart',
            variant: 'bar',
            title: '에이전트 갱신안 (편집 잠금 시 옆에 배치)',
            subtitle: '사용자 IME 편집 중 덮어쓰기 금지',
            unit: '%',
            max: 100,
            items: [
              { label: '비파괴 배치', value: 100, tone: 'good' },
              { label: '편집 보호', value: 100, tone: 'primary' },
            ],
          },
          placementIntent: {
            anchorIds: [memoId],
            relation: 'update-existing',
            updateExistingCandidate: card1Id,
            topic: '동시성 보호 지표',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(updateCard1Res.isError, true, `Concurrent update-existing desk_annotate failed: ${updateCard1Res.content?.[0]?.text}`)
      const updateCard1Body = parseMcpToolJson(updateCard1Res)
      t.diagnostic(`[Wave 27 T3B Concurrent Widget Title IME] response=${JSON.stringify(updateCard1Body)}`)

      assert.notEqual(
        updateCard1Body.updatedExisting,
        true,
        'Concurrent desk_annotate MUST NOT overwrite card1 in-place while human is composing Korean IME in its inline title editor!',
      )
      assert.notEqual(
        updateCard1Body.createdId,
        card1Id,
        'Concurrent desk_annotate while card1 is IME-edited must spawn cleanly beside it instead of clobbering card1',
      )

      const card1ImeFinish = await firefox.callChrome((cid, spawnedId) => {
        const card = document.getElementById(cid)
        const spawned = document.getElementById(spawnedId)
        const input = card?.querySelector('input.egd-widget-title-input')
          || document.querySelector('#egd-card-chrome-layer input.egd-widget-title-input')
        const stillFocusedBeforeEnd = Boolean(input && document.activeElement === input)
        const valueBeforeEnd = input?.value ?? null
        if (input) {
          input.value = '한글 입력 완료'
          input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, cancelable: true, data: '한글 입력 완료' }))
          // Advance beyond the 60ms post-IME Enter guard then press Enter via blur/commit
          input.dispatchEvent(new FocusEvent('blur', { bubbles: false }))
        }
        const readOuter = el => {
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top - 32, right: r.right, bottom: r.bottom, width: r.width, height: r.height + 32 }
        }
        return {
          stillFocusedBeforeEnd,
          valueBeforeEnd,
          committedTitle: card?._widgetRecord?.title || card?.querySelector('.egd-widget-card-title')?.textContent || '',
          card1Outer: readOuter(card),
          spawnedOuter: readOuter(spawned),
        }
      }, card1Id, updateCard1Body.createdId)

      assert.equal(card1ImeFinish.stillFocusedBeforeEnd, true, 'Widget inline title editor focus MUST survive concurrent desk_annotate')
      assert.equal(card1ImeFinish.valueBeforeEnd, '한글', 'Uncommitted Korean IME text ("한글") MUST survive concurrent desk_annotate')
      assert.equal(card1ImeFinish.committedTitle, '한글 입력 완료', 'Committed Korean title MUST be preserved after compositionend')
      assert.equal(
        rectOverlapAreaPx2(card1ImeFinish.card1Outer, card1ImeFinish.spawnedOuter),
        0,
        'Fallback beside-placed widget MUST have 0px² overlap against active card1',
      )

      // ------------------------------------------------------------------
      // Subtest 3C: Real Human Drag Mutex under concurrent MCP `desk_arrange`
      // ------------------------------------------------------------------
      const dragStarted = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        if (!card) throw new Error(`Missing card ${cid}`)
        try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
        const chromeItem = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${cid}"]`)
        const chromeBar = chromeItem?.querySelector('.egd-card-chrome-bar') || null
        const grip = chromeBar?.querySelector('.egd-card-chrome-grip')
          || chromeBar
          || card.querySelector('.egd-card-header')
          || card
        const beforeLeft = parseFloat(card.style.left) || 0
        const beforeTop = parseFloat(card.style.top) || 0
        const rect = grip.getBoundingClientRect()
        const startX = Math.round(rect.left + Math.min(40, Math.max(8, rect.width / 3)))
        const startY = Math.round(rect.top + rect.height / 2)

        grip.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          buttons: 1,
          isPrimary: true,
          pointerId: 1,
          pointerType: 'mouse',
          clientX: startX,
          clientY: startY,
        }))
        grip.dispatchEvent(new MouseEvent('mousedown', {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          buttons: 1,
          clientX: startX,
          clientY: startY,
        }))
        // Move card by +36px, +24px while still holding pointer/mouse down (active drag in progress!)
        const moveX = startX + 36
        const moveY = startY + 24
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          buttons: 1,
          isPrimary: true,
          pointerId: 1,
          pointerType: 'mouse',
          clientX: moveX,
          clientY: moveY,
        }))
        window.dispatchEvent(new MouseEvent('mousemove', {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          buttons: 1,
          clientX: moveX,
          clientY: moveY,
        }))
        return {
          gripClass: grip.className || '',
          dragSnapDragging: window.__egdesk?.state?.dragSnap?.isDragging?.() === true,
          hasDraggingClass: card.classList.contains('egd-card-dragging'),
          hasLayerChromeDragActive: Boolean(card._egdLayerChromeDragActive),
          beforeLeft,
          beforeTop,
          liveLeft: parseFloat(card.style.left) || 0,
          liveTop: parseFloat(card.style.top) || 0,
          moveX,
          moveY,
        }
      }, card1Id)

      t.diagnostic(`[Wave 27 T3C Active Human Drag] ${JSON.stringify(dragStarted)}`)
      assert.ok(
        dragStarted.dragSnapDragging || dragStarted.hasDraggingClass || dragStarted.hasLayerChromeDragActive,
        `Card ${card1Id} must be in an active human drag state (got ${JSON.stringify(dragStarted)})`,
      )
      assert.ok(
        dragStarted.liveLeft !== dragStarted.beforeLeft || dragStarted.liveTop !== dragStarted.beforeTop,
        `Real mouse/pointer drag must move ${card1Id} to live drag coordinates (before=${dragStarted.beforeLeft},${dragStarted.beforeTop}, live=${dragStarted.liveLeft},${dragStarted.liveTop})`,
      )

      // Fire concurrent MCP desk_arrange attempting to clobber card1's live drag position!
      const arrangeDuringDragRes = await mcp.callTool('egdesk', {
        action: 'desk_arrange',
        args: {
          placements: [{ cardId: card1Id, x: 1120, y: 640 }],
        },
        sessionToken,
      })
      assert.notEqual(arrangeDuringDragRes.isError, true)
      const arrangeDuringDrag = parseMcpToolJson(arrangeDuringDragRes)
      t.diagnostic(`[Wave 27 T3C Concurrent desk_arrange during drag] ${JSON.stringify(arrangeDuringDrag)}`)

      const duringDragCoords = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        return {
          left: parseFloat(card?.style.left) || 0,
          top: parseFloat(card?.style.top) || 0,
        }
      }, card1Id)

      assert.ok(
        Array.isArray(arrangeDuringDrag.skippedMutex) && arrangeDuringDrag.skippedMutex.includes(card1Id),
        `Concurrent desk_arrange during active human drag MUST skip ${card1Id} via mutex (got ${JSON.stringify(arrangeDuringDrag)})`,
      )
      assert.equal(
        duringDragCoords.left,
        dragStarted.liveLeft,
        `Live drag X coordinate MUST NOT be overwritten by concurrent desk_arrange (expected ${dragStarted.liveLeft}, got ${duringDragCoords.left})`,
      )
      assert.equal(
        duringDragCoords.top,
        dragStarted.liveTop,
        `Live drag Y coordinate MUST NOT be overwritten by concurrent desk_arrange (expected ${dragStarted.liveTop}, got ${duringDragCoords.top})`,
      )

      // Release drag (`pointerup`) and verify positive control: desk_arrange succeeds once drag ends!
      await firefox.callChrome((mx, my) => {
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          buttons: 0,
          isPrimary: true,
          pointerId: 1,
          pointerType: 'mouse',
          clientX: mx,
          clientY: my,
        }))
        window.dispatchEvent(new MouseEvent('mouseup', {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: mx,
          clientY: my,
        }))
      }, dragStarted.moveX, dragStarted.moveY)

      const arrangeAfterReleaseRes = await mcp.callTool('egdesk', {
        action: 'desk_arrange',
        args: {
          placements: [{ cardId: card1Id, x: 760, y: 380 }],
        },
        sessionToken,
      })
      assert.notEqual(arrangeAfterReleaseRes.isError, true)
      const arrangeAfterRelease = parseMcpToolJson(arrangeAfterReleaseRes)
      assert.equal(arrangeAfterRelease.skippedMutex?.includes(card1Id) || false, false, 'After human releases drag, desk_arrange must no longer be blocked by drag mutex')
      assert.equal(arrangeAfterRelease.movedCount, 1, 'After human releases drag, desk_arrange must move card1')

      const afterReleaseCoords = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        return {
          left: parseFloat(card?.style.left) || 0,
          top: parseFloat(card?.style.top) || 0,
        }
      }, card1Id)
      assert.equal(afterReleaseCoords.left, 760)
      assert.equal(afterReleaseCoords.top, 380)

      const totalMs = Date.now() - t0
      t.diagnostic(
        `[Wave 27 Test 3 PASS] total=${totalMs}ms bridgeBoot=${bridgeBootMs}ms firefoxBoot=${ffBootMs}ms `
        + `memoId=${memoId} card1Id=${card1Id} imePreserved=100% dragMutexVerified=true`,
      )
    } finally {
      await stack.teardown()
    }
  },
)
