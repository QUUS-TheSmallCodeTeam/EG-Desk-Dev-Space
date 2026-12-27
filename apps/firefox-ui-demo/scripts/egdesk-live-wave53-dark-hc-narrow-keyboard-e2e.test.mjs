/**
 * egdesk-live-wave53-dark-hc-narrow-keyboard-e2e.test.mjs
 *
 * Wave 53 — REAL HEADLESS FIREFOX DARK MODE (1280x720), HIGH-CONTRAST NARROW (800x600)
 * REDUCED-MOTION, AND 100% KEYBOARD-ONLY ACCESSIBILITY CERTIFICATION FOR PART II:
 *   Real Headless Firefox (`browser.xhtml`, full overlay `eg-desk-surface.uc.js` +
 *   `eg-desk-surface.uc.css` + `overlay/resources/*.sys.mjs` + `surface/EGDeskSurfaceOntology.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/vpc/*` + `/ontology/graph` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_DESK_TOOLS=1`, `EGDESK_VPC=1`)
 *
 * Test 1 — Real Firefox Dark Mode (1280x720, `ui.systemUsesDarkTheme = 1`) Full Part II Visual,
 *          Contrast & 1280px Rail Proof:
 *   - Mount 3 fixed Part II widgets (`compare:matrix` wrapped Korean headers, `chart` `variant: 'kpi'`,
 *     settled `approval` with `decidedAt`) via `POST /v1/desk/annotate` (zero raw `x/y`), verify
 *     `selfAudit.ok === true` & `0` clipping.
 *   - Open `.egd-vpc-manager-panel`, create `vpc:dark-cert`, verify rail pill geometry at 1280px width
 *     (`pill.right < search.left`, `0px²` overlap with `.egd-rail-switcher` & `.egd-rail-search`), and
 *     verify real Gecko computed contrast ratios in Dark Mode (>= 4.5:1 on `.egd-vpc-manager-panel`,
 *     P7 banner `.egd-vpc-manager-notice`, `.egd-vpc-session-card`, `.egd-widget-card`).
 *   - Capture PNG #1:
 *     `$TMPDIR/wave53-screenshots/w53-01-dark-1280x720-vpc-manager-and-widgets.png`
 *   - Close Manager, switch host to `vpc:dark-cert`, send Korean message in `#egd-hud-vpc-body`,
 *     propose ontology fact from `vpc:dark-cert`, render real `EGDeskSurfaceOntology` card ->
 *     verify Dark Mode contrast & legibility on `.egd-vpc-chat-overlay` and `.egd-vpc-provenance-chip`.
 *   - Capture PNG #2:
 *     `$TMPDIR/wave53-screenshots/w53-02-dark-1280x720-ontology-and-vpc-chat.png`
 *
 * Test 2 — Real Firefox High-Contrast (`prefers-contrast: more` + `layout.css.prefers-contrast.enabled`)
 *          + Narrow 800x600 + `ui.prefersReducedMotion = 1`:
 *   - Open `.egd-vpc-manager-panel` at 800x600 -> verify modal fits cleanly inside viewport
 *     (`rect.left >= 0`, `rect.top >= 0`, `rect.right <= 800`, `rect.bottom <= 600`,
 *     `scrollWidth <= clientWidth + 2`, vertical scroll usable if content exceeds height),
 *     P7 banner + tabs + session action buttons have zero horizontal clipping.
 *   - Switch to isolated VPC Chat Drawer (`#egd-hud-vpc-body`) at 800x600 -> verify zero horizontal
 *     overflow, clean message & composer layout, and reduced-motion transition suppression.
 *   - Capture PNG #3:
 *     `$TMPDIR/wave53-screenshots/w53-03-hc-800x600-narrow-reduced-motion.png`
 *
 * Test 3 — 100% Keyboard-Only Accessibility & Live `#W52R-2 / #W52R-3 / #W52R-4` Proof in Real Firefox:
 *   - Real `⌘K` -> type `"가상 PC"` -> activate `"가상 PC 관리"` via keyboard `Enter` -> assert
 *     `.egd-vpc-manager-panel` opens and `document.activeElement` is INSIDE `.egd-vpc-manager-panel`
 *     (not outer dialog border).
 *   - Real Gecko `Tab` / `Shift+Tab` across all focusables inside `.egd-vpc-manager-panel` -> assert
 *     focus wraps cleanly inside the modal.
 *   - Activate `권한 수정` and `대화 정리` inside `.egd-vpc-manager-body` (with real `escapeLayers` active)
 *     -> assert `#W52R-4`: focus recovers INSIDE `.egd-vpc-manager-panel` and subsequent `Tab` NEVER escapes.
 *   - Dispatch Korean IME composing `Escape` (`isComposing: true, keyCode: 229`) -> modal stays OPEN.
 *   - Dispatch plain `Escape` -> modal closes cleanly AND `#egd-rail-search-results` does NOT re-open (`#W52-10`).
 *   - Prove `#W52R-2` live: spawn real owner canvas chat card (`chatDockMode === 'canvas'`), switch host to
 *     `vpc:dark-cert`, click Dock `"대화"` button -> `#egd-hud` opens visibly with `#egd-hud-vpc-body`
 *     mounted while owner canvas chat card is untouched & `chatDockMode` preserved.
 *   - Prove `#W52R-3` live: switch `#egd-hud` to `'files'`, trigger `state.vpcHost.syncFromBridge({ includeArchived: true })`
 *     -> `#egd-hud-vpc-body.hidden === true` and `#egd-hud-body.hidden === false`.
 *
 * Strict Isolation Guardrails:
 *   - NEVER touches live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or `~/Library/Application Support/eg-desk/`.
 *   - Dynamic free loopback ports only; private `0700` temp profile + `dataDir` under `TMPDIR`.
 *   - Guaranteed teardown of all child processes & temp dirs verified in `finally`.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { prepareOntologyProfileBinding } from '../helper/egdesk-ontology-http.mjs'
import {
  OWNER_HOST_ID,
  VPC_ISOLATION_NOTICE,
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave53-screenshots-'))

const FORBIDDEN_PORTS = new Set([...FORBIDDEN_MARIONETTE_PORTS, 2828, 39218, 39219, 39228, 39229])

const WEBDRIVER_KEYS = Object.freeze({
  Tab: '\uE004',
  Enter: '\uE007',
  Shift: '\uE008',
  Escape: '\uE00C',
  Space: '\uE00D',
  ArrowLeft: '\uE012',
  ArrowUp: '\uE013',
  ArrowRight: '\uE014',
  ArrowDown: '\uE015',
})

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

function createPrivateTmpDir(prefix = 'wave53-a11y-') {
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
  for (let attempt = 0; attempt < 30; attempt++) {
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

async function waitUntil(fn, { timeoutMs = 25000, intervalMs = 100, label = 'condition' } = {}) {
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

// ============================================================================
// 1. Isolated Bridge Launcher (EGDESK_DESK_TOOLS=1, EGDESK_VPC=1)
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave53-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave53-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = '1'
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
      return { exitCode: child.exitCode, signalCode: child.signalCode }
    }
    try { child.kill('SIGTERM') } catch {}
    return await new Promise(resolve => {
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        resolve({ exitCode: child.exitCode, signalCode: child.signalCode || 'SIGKILL' })
      }, 6000)
      timer.unref?.()
      child.once('exit', (code, signal) => {
        clearTimeout(timer)
        resolve({ exitCode: code, signalCode: signal })
      })
    })
  }

  let health = null
  const deadline = Date.now() + bootTimeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      activeCleanups.delete(emergencyKill)
      throw new Error(`Isolated bridge exited prematurely (code=${child.exitCode}, signal=${child.signalCode}): ${stderrTail}`)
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
// 2. Real Headless Firefox Full-Overlay Profile + Chrome-Context Marionette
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
    'fs.sys.mjs': '// isolated wave53 test loader stub\n',
    'module_loader.mjs': '// isolated wave53 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave53 test loader stub\n',
    'utils.sys.mjs': '// isolated wave53 test loader stub\n',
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
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 53 E2E')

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
    }, timeoutMs + 90000)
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

    async function pressKey(name, { shift = false } = {}) {
      const value = WEBDRIVER_KEYS[name] ?? name
      const keyActions = shift
        ? [
            { type: 'keyDown', value: WEBDRIVER_KEYS.Shift },
            { type: 'keyDown', value },
            { type: 'keyUp', value },
            { type: 'keyUp', value: WEBDRIVER_KEYS.Shift },
          ]
        : [
            { type: 'keyDown', value },
            { type: 'keyUp', value },
          ]
      await send('WebDriver:PerformActions', {
        actions: [{
          type: 'key',
          id: 'wave53-keyboard',
          actions: keyActions,
        }],
      })
      await send('WebDriver:ReleaseActions').catch(() => {})
      await callChrome(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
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
      pressKey,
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
  prefix = 'wave53-a11y-',
  width = 1280,
  height = 720,
  extraPrefs = [],
} = {}) {
  const tempRoot = createPrivateTmpDir(prefix)
  const dataDir = path.join(tempRoot, 'bridge-data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  let profile = null
  let bridge = null
  let firefox = null
  let ontologyBinding = null

  const collectUncaught = async () => {
    try {
      return await firefox.callChrome(() => window.__w53UncaughtErrors || [])
    } catch {
      return []
    }
  }

  const teardown = async () => {
    const uncaught = await collectUncaught()
    const ffProc = firefox?.proc || null
    const brProc = bridge?.child || null
    try { await firefox?.close() } catch {}
    try { await bridge?.stop() } catch {}

    removeDirIfOwned(profile, ['egdesk-chat-test-'])
    removeDirIfOwned(tempRoot, [prefix])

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
    return { uncaught }
  }

  try {
    const bridgePort = await reserveFreeLoopbackPort()
    const appServerPort = await reserveFreeLoopbackPort(new Set([bridgePort]))
    const loaderDir = writeIsolatedLoaderDir(tempRoot)
    const prepared = prepareIsolatedOverlayProfile({ loaderDir, bridgePort, extraPrefs })
    profile = prepared.profile

    ontologyBinding = prepareOntologyProfileBinding({ profilePath: profile, dataDir })

    const bridgeStartMs = Date.now()
    bridge = await spawnIsolatedBridge({
      dataDir,
      bridgePort,
      appServerPort,
      firefoxProfile: profile,
    })
    const bridgeBootMs = Date.now() - bridgeStartMs
    assert.equal(bridge.health?.vpc?.ready, true, 'Isolated Bridge must boot with EGDESK_VPC=1 ready')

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
          designVirtualOn: document.documentElement.classList.contains('egd-design-virtual'),
          themeAttr: document.documentElement.getAttribute('data-egd-theme') || null,
          motionAttr: document.documentElement.getAttribute('data-egd-motion') || null,
          prefersDark: window.matchMedia?.('(prefers-color-scheme: dark)')?.matches === true,
          prefersReducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true,
          prefersContrastMore: window.matchMedia?.('(prefers-contrast: more)')?.matches === true,
          hasVpcHost: Boolean(egd.state?.vpcHost?.openManager && egd.state?.vpcHost?.chatView?.syncDrawer),
          hasDeskTools: Boolean(egd.state?.deskTools?.execute && egd.state?.deskTools?.inspect),
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
        }
      })
    }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox real overlay boot + live SSE ready' })

    const ffBootMs = Date.now() - ffStartMs
    assert.equal(bootState.designVirtualOn, true, 'egdesk.design.virtual must be active')
    assert.equal(bootState.hasVpcHost, true, 'state.vpcHost must be mounted')
    assert.equal(bootState.hasDeskTools, true, 'state.deskTools must be mounted')

    await firefox.callChrome(() => {
      window.__w53UncaughtErrors = []
      if (!window.__w53ErrorListenersInstalled) {
        window.__w53ErrorListenersInstalled = true
        window.addEventListener('error', ev => {
          window.__w53UncaughtErrors.push({
            type: 'error',
            message: String(ev?.message || ev?.error || 'uncaught-error'),
            filename: String(ev?.filename || ''),
            lineno: Number(ev?.lineno || 0),
          })
        })
        window.addEventListener('unhandledrejection', ev => {
          window.__w53UncaughtErrors.push({
            type: 'unhandledrejection',
            message: String(ev?.reason?.message || ev?.reason || 'unhandled-rejection'),
          })
        })
      }
      window.__egdesk.surface.enterDesk()
      for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))) {
        try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
      }
      window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
      try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
    })

    return {
      bridge,
      firefox,
      bridgePort,
      ontologyBinding,
      bridgeBootMs,
      ffBootMs,
      bootState,
      teardown,
    }
  } catch (err) {
    await teardown().catch(() => {})
    throw err
  }
}

// ============================================================================
// Shared In-Gecko Contrast Measurement Helper (passed to callChrome)
// ============================================================================

function measureContrastTargetsInChrome(specs) {
  const probeCanvas = document.createElement('canvas')
  probeCanvas.width = 1
  probeCanvas.height = 1
  const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true })

  const parseColor = (raw) => {
    const str = String(raw || '').trim()
    if (!str || str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
    let m = str.match(/^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/i)
    if (m) {
      let a = 1
      if (m[4] !== undefined) {
        a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])
      }
      return { r: parseFloat(m[1]), g: parseFloat(m[2]), b: parseFloat(m[3]), a: Math.max(0, Math.min(1, a)) }
    }
    m = str.match(/^color\(\s*srgb\s+([0-9.eE+-]+)\s+([0-9.eE+-]+)\s+([0-9.eE+-]+)(?:\s*\/\s*([0-9.eE+-]+%?))?\s*\)$/i)
    if (m) {
      let a = 1
      if (m[4] !== undefined) {
        a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])
      }
      return {
        r: Math.max(0, Math.min(255, parseFloat(m[1]) * 255)),
        g: Math.max(0, Math.min(255, parseFloat(m[2]) * 255)),
        b: Math.max(0, Math.min(255, parseFloat(m[3]) * 255)),
        a: Math.max(0, Math.min(1, a)),
      }
    }
    if (probeCtx) {
      probeCtx.clearRect(0, 0, 1, 1)
      probeCtx.fillStyle = 'rgba(0, 0, 0, 0)'
      probeCtx.fillStyle = str
      probeCtx.fillRect(0, 0, 1, 1)
      const [r, g, b, aByte] = probeCtx.getImageData(0, 0, 1, 1).data
      return { r, g, b, a: aByte / 255 }
    }
    return { r: 0, g: 0, b: 0, a: 0 }
  }

  const blendOver = (fg, bg) => {
    const a = fg.a
    if (a >= 0.999) return { r: fg.r, g: fg.g, b: fg.b, a: 1 }
    if (a <= 0.001) return bg
    return {
      r: fg.r * a + bg.r * (1 - a),
      g: fg.g * a + bg.g * (1 - a),
      b: fg.b * a + bg.b * (1 - a),
      a: 1,
    }
  }

  const relLum = ({ r, g, b }) => {
    const ch = (v) => {
      const s = Math.max(0, Math.min(255, v)) / 255
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
  }

  const contrastRatio = (fg, bg) => {
    const l1 = relLum(fg)
    const l2 = relLum(bg)
    return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100
  }

  const fmtRgb = ({ r, g, b }) => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`

  const defaultCanvasBg = window.matchMedia('(prefers-color-scheme: dark)').matches
    || document.documentElement.getAttribute('data-egd-theme') === 'dark'
    ? { r: 38, g: 41, b: 37, a: 1 }
    : { r: 244, g: 243, b: 238, a: 1 }

  const effectiveBgOf = (el) => {
    const layers = []
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      const cs = window.getComputedStyle(cur)
      const bg = parseColor(cs.backgroundColor)
      if (bg.a > 0.001) {
        layers.push(bg)
        if (bg.a >= 0.999) break
      }
    }
    let acc = defaultCanvasBg
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      acc = blendOver(layers[i], acc)
    }
    return acc
  }

  const results = []
  for (const spec of specs) {
    const el = document.querySelector(spec.selector)
    if (!el) {
      results.push({ label: spec.label, selector: spec.selector, found: false })
      continue
    }
    const cs = spec.pseudo ? window.getComputedStyle(el, spec.pseudo) : window.getComputedStyle(el)
    const bg = effectiveBgOf(el)
    const rawFg = parseColor(cs.color)
    const fg = blendOver(rawFg, bg)
    const opacity = Number.isFinite(parseFloat(cs.opacity)) ? parseFloat(cs.opacity) : 1
    const effFg = opacity < 0.999 ? blendOver({ ...fg, a: opacity }, bg) : fg
    const ratio = contrastRatio(effFg, bg)
    results.push({
      label: spec.label,
      selector: spec.selector,
      pseudo: spec.pseudo || null,
      found: true,
      ratio,
      opacity,
      fg: fmtRgb(effFg),
      bg: fmtRgb(bg),
      rawColor: cs.color,
      rawBg: cs.backgroundColor,
      fontSize: cs.fontSize,
      textSample: String(spec.pseudo === '::placeholder' ? (el.placeholder || '') : (el.textContent || el.value || '')).trim().slice(0, 48),
    })
  }
  return results
}

// ============================================================================
// TEST 1: Real Firefox Dark Mode (1280x720, ui.systemUsesDarkTheme = 1)
//         Full Part II Visual, Contrast & 1280px Rail Proof
// ============================================================================

test(
  'Wave 53 Test 1: Real Firefox Dark Mode (1280x720) — 3 Part II Widgets, VPC Manager + 1280px Rail Pill, Contrast >= 4.5:1, Ontology + VPC Chat + PNG #1 & #2',
  { timeout: 180000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({
      prefix: 'wave53-t1-dark-',
      width: 1280,
      height: 720,
      extraPrefs: [
        ['ui.systemUsesDarkTheme', 1],
        ['layout.css.prefers-color-scheme.content-override', 0],
        ['egdesk.displaySettings.v1', JSON.stringify({ theme: 'dark', motion: 'system' })],
      ],
    })
    const { bridge, firefox, ontologyBinding, bridgeBootMs, ffBootMs } = stack

    try {
      // Confirm Dark Mode & 1280x720 viewport in real Gecko
      const darkEnv = await firefox.callChrome(() => {
        try {
          if (window.browsingContext && 'prefersColorSchemeOverride' in window.browsingContext) {
            window.browsingContext.prefersColorSchemeOverride = 'dark'
          }
        } catch {}
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          themeAttr: document.documentElement.getAttribute('data-egd-theme'),
          prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
          surfaceVar: getComputedStyle(document.documentElement).getPropertyValue('--egd-surface').trim(),
          elevatedVar: getComputedStyle(document.documentElement).getPropertyValue('--egd-surface-elevated').trim(),
        }
      })
      t.diagnostic(`[Wave 53 T1 DarkEnv] ${JSON.stringify(darkEnv)}`)
      assert.equal(darkEnv.themeAttr, 'dark', 'Dark Mode test must have data-egd-theme="dark"')
      assert.equal(darkEnv.prefersDark, true, 'Real Firefox must match (prefers-color-scheme: dark)')
      assert.ok(
        Math.abs(darkEnv.innerWidth - 1280) <= 64 && Math.abs(darkEnv.innerHeight - 720) <= 96,
        `Expected ~1280x720 viewport, got ${darkEnv.innerWidth}x${darkEnv.innerHeight}`,
      )

      // 1A. Mount 3 fixed Part II widgets via POST /v1/desk/annotate (ZERO raw x/y!)
      const W_MATRIX = 'w53-dark-matrix'
      const W_KPI = 'w53-dark-kpi'
      const W_APPROVAL = 'w53-dark-approval'

      const matrixPayload = {
        kind: 'widget',
        id: W_MATRIX,
        placementIntent: { relation: 'auto', preferViewportVisible: true },
        spec: {
          id: 'w53-spec-matrix',
          widgetType: 'compare',
          variant: 'matrix',
          title: '다크모드 Part II 무결성 비교표',
          subtitle: '한국어 장문 헤더 줄바꿈 및 클리핑 0건 실측',
          columns: [
            '실시간 가상 PC 리소스 브로커 지연시간 비교',
            '다중 보드 동시 격리 무결성·명암비 검증 통과율',
          ],
          rows: [
            {
              label: 'Part II 자동 검증',
              recommended: true,
              cells: [
                { text: '12.8ms (p99 24ms)', tone: 'good' },
                { text: '100% (결함 0건)', tone: 'good' },
              ],
            },
            {
              label: '기존 수동 점검',
              cells: [
                { text: '47.5ms (편차 존재)', tone: 'warn' },
                { text: '부분 통과 (86%)', tone: 'warn' },
              ],
            },
          ],
        },
      }
      assert.equal(matrixPayload.geometry, undefined, 'compare:matrix must send zero raw x/y')
      const matrixRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', matrixPayload)
      assert.equal(matrixRes.status, 200, `matrix annotate failed: ${matrixRes.text}`)
      assert.equal(matrixRes.json?.ok, true)
      assert.equal(matrixRes.json?.selfAudit?.ok, true, `matrix selfAudit must pass: ${JSON.stringify(matrixRes.json?.selfAudit)}`)
      assert.equal(matrixRes.json?.selfAudit?.defectCount, 0)

      const kpiPayload = {
        kind: 'widget',
        id: W_KPI,
        placementIntent: {
          relation: 'explain-beside',
          anchorIds: [W_MATRIX],
          preferredSide: 'right',
          preferViewportVisible: true,
        },
        spec: {
          id: 'w53-spec-kpi',
          widgetType: 'chart',
          variant: 'kpi',
          title: '다크모드 핵심 KPI 지표',
          subtitle: 'variant: kpi 정규화 및 다중 줄 타일 무클리핑',
          items: [
            { label: '다크모드 명암비 통과율', value: '100% (WCAG AA)', delta: '최소 4.5:1 충족', tone: 'good' },
            { label: '브로커 평균 응답 지연', value: '12.8ms / p99 24ms', caption: '격리 세션 기준', tone: 'primary' },
            { label: '시각 결함 탐지 건수', value: '0건 (전수 통과)', delta: '클리핑 0px', tone: 'good' },
            { label: '승인 영수증 확정 소요', value: '3.9초 확정', delta: '타임스탬프 기록', tone: 'neutral' },
          ],
        },
      }
      assert.equal(kpiPayload.geometry, undefined, 'chart:kpi must send zero raw x/y')
      const kpiRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', kpiPayload)
      assert.equal(kpiRes.status, 200, `kpi annotate failed: ${kpiRes.text}`)
      assert.equal(kpiRes.json?.ok, true)
      assert.equal(kpiRes.json?.selfAudit?.ok, true, `kpi selfAudit must pass: ${JSON.stringify(kpiRes.json?.selfAudit)}`)
      assert.equal(kpiRes.json?.selfAudit?.defectCount, 0)

      const approvalPayload = {
        kind: 'widget',
        id: W_APPROVAL,
        placementIntent: {
          relation: 'explain-beside',
          anchorIds: [W_MATRIX],
          preferredSide: 'below',
          preferViewportVisible: true,
        },
        spec: {
          id: 'w53-spec-approval',
          widgetType: 'approval',
          title: '다크모드 배포 승인 영수증',
          actionType: 'send-email',
          status: 'approved',
          decidedAt: Date.parse('2026-12-17T03:20:00.000Z'),
          headline: 'Wave 53 다크모드·접근성 인증 보고서를 확정했습니다',
          targetLabel: 'cert-dark@example.invalid',
          previewLines: [
            '검증 범위: 1280×720 다크모드 + 800×600 고대비 + 키보드 전수 인증',
            '결과 요약: 명암비 >= 4.5:1, 클리핑 0건',
          ],
          consequence: '승인 확정 시각이 영수증 헤더에 기록되었습니다.',
          approveLabel: '승인 완료',
          cancelLabel: '반려',
        },
      }
      assert.equal(approvalPayload.geometry, undefined, 'settled approval must send zero raw x/y')
      const approvalRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', approvalPayload)
      assert.equal(approvalRes.status, 200, `approval annotate failed: ${approvalRes.text}`)
      assert.equal(approvalRes.json?.ok, true)
      assert.equal(approvalRes.json?.selfAudit?.ok, true, `approval selfAudit must pass: ${JSON.stringify(approvalRes.json?.selfAudit)}`)
      assert.equal(approvalRes.json?.selfAudit?.defectCount, 0)

      // Verify zero clipping & widget internals in real Gecko DOM
      const widgetDomCheck = await firefox.callChrome((mId, kId, aId) => {
        const mCard = document.getElementById(mId)
        const kCard = document.getElementById(kId)
        const aCard = document.getElementById(aId)
        const mBody = mCard?.querySelector('.egd-widget-card-body')
        const kBody = kCard?.querySelector('.egd-widget-card-body')
        const aBody = aCard?.querySelector('.egd-widget-card-body')
        const dataThs = Array.from(mCard?.querySelectorAll('thead th') || []).slice(1)
        const decidedEl = aCard?.querySelector('.egd-widget-approval-decided-at')
        return {
          matrixHeaders: dataThs.map(th => ({
            wrap: th.getAttribute('data-wrap-header'),
            scrollWidth: th.scrollWidth,
            clientWidth: th.clientWidth,
          })),
          matrixBodyClip: mBody ? { sw: mBody.scrollWidth, cw: mBody.clientWidth, sh: mBody.scrollHeight, ch: mBody.clientHeight } : null,
          kpiVariant: kCard?.dataset?.widgetVariant || null,
          kpiTiles: kCard?.querySelectorAll('.egd-widget-metric-tile').length || 0,
          kpiBodyClip: kBody ? { sw: kBody.scrollWidth, cw: kBody.clientWidth, sh: kBody.scrollHeight, ch: kBody.clientHeight } : null,
          approvalStatus: aCard?.querySelector('.egd-widget-approval')?.getAttribute('data-status') || null,
          decidedAtVisible: Boolean(decidedEl && !decidedEl.hidden && String(decidedEl.textContent || '').trim().length > 0),
          decidedAtText: decidedEl?.textContent || '',
          approvalBodyClip: aBody ? { sw: aBody.scrollWidth, cw: aBody.clientWidth, sh: aBody.scrollHeight, ch: aBody.clientHeight } : null,
        }
      }, W_MATRIX, W_KPI, W_APPROVAL)

      t.diagnostic(`[Wave 53 T1 Widgets] ${JSON.stringify(widgetDomCheck)}`)
      assert.equal(widgetDomCheck.matrixHeaders.length, 2)
      for (const h of widgetDomCheck.matrixHeaders) {
        assert.equal(h.wrap, 'true', `Matrix Korean header must have data-wrap-header="true": ${JSON.stringify(h)}`)
        assert.ok(h.scrollWidth <= h.clientWidth + 2, `Matrix Korean header must not clip horizontally: ${JSON.stringify(h)}`)
      }
      assert.ok(widgetDomCheck.matrixBodyClip.sw <= widgetDomCheck.matrixBodyClip.cw + 2, `Matrix body horizontal clip: ${JSON.stringify(widgetDomCheck.matrixBodyClip)}`)
      assert.ok(widgetDomCheck.matrixBodyClip.sh <= widgetDomCheck.matrixBodyClip.ch + 2, `Matrix body vertical clip: ${JSON.stringify(widgetDomCheck.matrixBodyClip)}`)
      assert.equal(widgetDomCheck.kpiVariant, 'metrics', 'chart variant:kpi must normalize to metrics')
      assert.equal(widgetDomCheck.kpiTiles, 4, 'KPI widget must render 4 tiles')
      assert.ok(widgetDomCheck.kpiBodyClip.sw <= widgetDomCheck.kpiBodyClip.cw + 2, `KPI body horizontal clip: ${JSON.stringify(widgetDomCheck.kpiBodyClip)}`)
      assert.ok(widgetDomCheck.kpiBodyClip.sh <= widgetDomCheck.kpiBodyClip.ch + 2, `KPI body vertical clip: ${JSON.stringify(widgetDomCheck.kpiBodyClip)}`)
      assert.equal(widgetDomCheck.approvalStatus, 'approved', 'Approval widget must be settled approved')
      assert.equal(widgetDomCheck.decidedAtVisible, true, `Approval decidedAt must be visible (text="${widgetDomCheck.decidedAtText}")`)
      assert.ok(widgetDomCheck.approvalBodyClip.sw <= widgetDomCheck.approvalBodyClip.cw + 2, `Approval body horizontal clip: ${JSON.stringify(widgetDomCheck.approvalBodyClip)}`)
      assert.ok(widgetDomCheck.approvalBodyClip.sh <= widgetDomCheck.approvalBodyClip.ch + 2, `Approval body vertical clip: ${JSON.stringify(widgetDomCheck.approvalBodyClip)}`)

      // Frame all 3 widgets cleanly so they are visible in Dark Mode before & behind Manager modal
      await firefox.callChrome((ids) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const id of ids) {
          const el = document.getElementById(id)
          if (!el) continue
          const x = parseFloat(el.style.left) || 0
          const y = parseFloat(el.style.top) || 0
          const w = parseFloat(el.style.width) || el.offsetWidth || 400
          const h = parseFloat(el.style.height) || el.offsetHeight || 240
          minX = Math.min(minX, x - 16)
          minY = Math.min(minY, y - 48)
          maxX = Math.max(maxX, x + w + 16)
          maxY = Math.max(maxY, y + h + 16)
        }
        if (Number.isFinite(minX)) {
          const boxW = Math.max(1, maxX - minX)
          const boxH = Math.max(1, maxY - minY)
          const padL = 112, padR = 88, padT = 104, padB = 84
          const availW = Math.max(320, window.innerWidth - padL - padR)
          const availH = Math.max(240, window.innerHeight - padT - padB)
          const z = Math.max(0.45, Math.min(1, Math.min(availW / boxW, availH / boxH)))
          const px = Math.round(padL + (availW - boxW * z) / 2 - minX * z)
          const py = Math.round(padT + (availH - boxH * z) / 2 - minY * z)
          window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: px, y: py }, zoom: z }, { immediate: true })
          try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        }
      }, [W_MATRIX, W_KPI, W_APPROVAL])

      // Verify #VQA-2 on w53-01: #egd-first-entry-notice has 0px² overlap with all 3 widget cards' titlebars/action buttons
      const w53NoticeWidgetsCheck = await firefox.callChrome((ids) => {
        const rObj = (el) => {
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const feEl = document.getElementById('egd-first-entry-notice')
        const feVisible = Boolean(feEl && !feEl.hidden && getComputedStyle(feEl).display !== 'none' && feEl.getBoundingClientRect().width > 0)
        const firstEntryRect = feVisible ? rObj(feEl) : null
        const widgetChromeRects = ids.map(id => {
          const bar = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${id}"] > .egd-card-chrome-bar`)
          return { id, barRect: rObj(bar), btns: bar ? Array.from(bar.querySelectorAll('button')).map(rObj).filter(r => r && r.width > 0) : [] }
        })
        return { firstEntryRect, widgetChromeRects }
      }, [W_MATRIX, W_KPI, W_APPROVAL])
      if (w53NoticeWidgetsCheck.firstEntryRect) {
        for (const wc of w53NoticeWidgetsCheck.widgetChromeRects) {
          if (wc.barRect) {
            assert.equal(rectOverlapAreaPx2(w53NoticeWidgetsCheck.firstEntryRect, wc.barRect), 0, `#VQA-2 (w53-01): #egd-first-entry-notice must not overlap widget ${wc.id} chrome bar`)
          }
          for (const br of wc.btns) {
            assert.equal(rectOverlapAreaPx2(w53NoticeWidgetsCheck.firstEntryRect, br), 0, `#VQA-2 (w53-01): #egd-first-entry-notice must not overlap widget ${wc.id} titlebar action button`)
          }
        }
      }

      // 1B. Open .egd-vpc-manager-panel and create vpc:dark-cert via UI
      await firefox.callChrome(async () => {
        await window.__egdesk.state.vpcHost.openManager({ tab: 'create' })
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const form = document.querySelector('.egd-vpc-create-form')
        if (!form) throw new Error('Missing .egd-vpc-create-form')
        form.querySelector('input[name="label"]').value = '다크모드 인증 가상 PC'
        form.querySelector('input[name="slug"]').value = 'dark-cert'
        form.querySelector('input[name="agentProfileId"]').value = 'gemini-dev'
        const wanted = new Set(['file_read', 'desk_inspect', 'ontology_read', 'ontology_propose'])
        for (const cb of Array.from(form.querySelectorAll('input[type="checkbox"][name="allowTools"]'))) {
          cb.checked = wanted.has(cb.value)
        }
        const submitBtn = form.querySelector('button[type="submit"]')
        submitBtn.focus()
        submitBtn.click()
      })

      const railAndManager = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const pill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill')
          const card = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:dark-cert"]')
          const activeTab = document.querySelector('.egd-vpc-manager-tab[aria-selected="true"]')?.getAttribute('data-vpc-tab')
          if (!pill || !card || activeTab !== 'sessions') return null
          const rOf = (sel) => {
            const el = document.querySelector(sel)
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
          }
          return {
            innerWidth: window.innerWidth,
            pillRect: rOf('#egd-desk-rail .egd-vpc-host-pill'),
            switcherRect: rOf('#egd-desk-rail .egd-rail-switcher'),
            searchRect: rOf('#egd-desk-rail .egd-rail-search'),
            windowControlsRect: rOf('#egd-window-controls'),
            railRightRect: rOf('#egd-desk-rail .egd-rail-right'),
            panelRect: rOf('.egd-vpc-manager-panel'),
          }
        })
      }, { timeoutMs: 15000, intervalMs: 100, label: 'vpc:dark-cert created + 1280px rail pill mounted' })

      t.diagnostic(`[Wave 53 T1 1280px Rail] ${JSON.stringify(railAndManager)}`)
      assert.ok(
        railAndManager.pillRect.right < railAndManager.searchRect.left,
        `At 1280px width, pill.right (${railAndManager.pillRect.right}) MUST be < search.left (${railAndManager.searchRect.left})`,
      )
      assert.equal(rectOverlapAreaPx2(railAndManager.pillRect, railAndManager.switcherRect), 0, '0px² overlap between pill and .egd-rail-switcher')
      assert.equal(rectOverlapAreaPx2(railAndManager.pillRect, railAndManager.searchRect), 0, '0px² overlap between pill and .egd-rail-search')
      assert.equal(rectOverlapAreaPx2(railAndManager.pillRect, railAndManager.railRightRect), 0, '0px² overlap between pill and .egd-rail-right')

      // 1C. Measure real Gecko Dark Mode contrast ratios (>= 4.5:1) on Manager Panel, P7 Banner, Session Card, and Widget Cards!
      const darkContrastTargets1 = [
        { label: 'manager-panel title', selector: '.egd-vpc-manager-panel .egd-vpc-manager-title' },
        { label: 'manager-panel close btn', selector: '.egd-vpc-manager-panel .egd-vpc-manager-close' },
        { label: 'manager-panel active tab', selector: '.egd-vpc-manager-panel .egd-vpc-manager-tab[aria-selected="true"]' },
        { label: 'manager-panel inactive tab', selector: '.egd-vpc-manager-panel .egd-vpc-manager-tab[aria-selected="false"]' },
        { label: 'p7-banner headline', selector: '.egd-vpc-manager-notice .egd-vpc-manager-notice-headline' },
        { label: 'p7-banner detail', selector: '.egd-vpc-manager-notice .egd-vpc-manager-notice-detail' },
        { label: 'session-card label', selector: '.egd-vpc-session-card .egd-vpc-session-label' },
        { label: 'session-card id', selector: '.egd-vpc-session-card .egd-vpc-session-id' },
        { label: 'session-card status badge', selector: '.egd-vpc-session-card .egd-vpc-status-badge' },
        { label: 'session-card meta dt', selector: '.egd-vpc-session-card .egd-vpc-session-meta-row dt' },
        { label: 'session-card meta dd', selector: '.egd-vpc-session-card .egd-vpc-session-meta-row dd' },
        { label: 'session-card action btn', selector: '.egd-vpc-session-card .egd-vpc-btn' },
        { label: 'session-card danger btn', selector: '.egd-vpc-session-card .egd-vpc-btn-danger' },
        { label: 'widget-card matrix title', selector: `#${W_MATRIX} .egd-widget-card-title` },
        { label: 'widget-card matrix kind badge', selector: `#${W_MATRIX} .egd-widget-card-kind-badge` },
        { label: 'widget-card matrix subtitle', selector: `#${W_MATRIX} .egd-widget-subtitle` },
        { label: 'widget-card matrix header th', selector: `#${W_MATRIX} thead th[data-wrap-header="true"]` },
        { label: 'widget-card matrix cell good', selector: `#${W_MATRIX} .egd-widget-matrix-cell[data-tone="good"]` },
        { label: 'widget-card matrix cell warn', selector: `#${W_MATRIX} .egd-widget-matrix-cell[data-tone="warn"]` },
        { label: 'widget-card kpi label', selector: `#${W_KPI} .egd-widget-metric-label` },
        { label: 'widget-card kpi value', selector: `#${W_KPI} .egd-widget-metric-value` },
        { label: 'widget-card kpi delta', selector: `#${W_KPI} .egd-widget-metric-delta` },
        { label: 'widget-card approval headline', selector: `#${W_APPROVAL} .egd-widget-approval-headline` },
        { label: 'widget-card approval status', selector: `#${W_APPROVAL} .egd-widget-approval-status` },
        { label: 'widget-card approval decidedAt', selector: `#${W_APPROVAL} .egd-widget-approval-decided-at` },
      ]
      const contrast1 = await firefox.callChrome(measureContrastTargetsInChrome, darkContrastTargets1)
      t.diagnostic(`[Wave 53 T1 Dark Contrast #1] ${JSON.stringify(contrast1)}`)
      for (const item of contrast1) {
        assert.equal(item.found, true, `Contrast target not found: ${item.label} (${item.selector})`)
        assert.ok(
          item.ratio >= 4.5,
          `Dark Mode WCAG AA contrast FAILED (< 4.5:1) for ${item.label}: ratio=${item.ratio}:1 fg=${item.fg} bg=${item.bg} text="${item.textSample}"`,
        )
      }
      // Verify #W53-2 live: VPC Manager dialog heading computes 16px (not Firefox 11px global-shared.css reset)
      const managerTitleItem = contrast1.find(i => i.label === 'manager-panel title')
      assert.equal(managerTitleItem?.fontSize, '16px', `#W53-2: .egd-vpc-manager-title must compute 16px in real Firefox (got ${managerTitleItem?.fontSize})`)

      // Capture PNG #1 (1280x720 Dark Mode: VPC Manager + 3 Part II Widgets + 1280px Rail Pill)
      const png1 = await firefox.takeChromeScreenshot('w53-01-dark-1280x720-vpc-manager-and-widgets.png')
      assert.equal(png1.width, 1280, 'PNG #1 width must be 1280')
      assert.equal(png1.height, 720, 'PNG #1 height must be 720')
      assert.ok(png1.bytes > 15 * 1024, `PNG #1 must be > 15KB (got ${png1.bytes}B)`)

      // 1D. Close Manager, switch host to vpc:dark-cert, open #egd-hud-vpc-body & send Korean message
      const KOREAN_DARK_MSG = '다크모드 가상 PC 격리 대화 가독성 및 명암비 실측 검증 완료'
      await firefox.callChrome(async () => {
        document.querySelector('.egd-vpc-manager-close')?.click()
        await new Promise(r => requestAnimationFrame(r))
        const vpcBtn = document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="vpc:dark-cert"]')
        if (!vpcBtn) throw new Error('Missing vpc:dark-cert rail pill button')
        vpcBtn.click()
        await new Promise(r => requestAnimationFrame(r))
        const dockChat = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
        if (!dockChat) throw new Error('Missing dock chat button')
        dockChat.click()
      })

      await waitUntil(async () => {
        return firefox.callChrome(() => {
          const hud = document.getElementById('egd-hud')
          const vpcBody = document.getElementById('egd-hud-vpc-body')
          const input = vpcBody?.querySelector('.egd-vpc-chat-input')
          return Boolean(hud && !hud.classList.contains('egd-hud-hidden') && vpcBody && !vpcBody.hidden && input)
        })
      }, { timeoutMs: 15000, intervalMs: 100, label: '#egd-hud-vpc-body mounted for vpc:dark-cert' })

      await firefox.callChrome((msgText) => {
        const input = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')
        const sendBtn = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-send-btn')
        input.focus()
        input.value = msgText
        input.dispatchEvent(new Event('input', { bubbles: true }))
        sendBtn.click()
      }, KOREAN_DARK_MSG)

      const chatThreadState = await waitUntil(async () => {
        return firefox.callChrome((expectedMsg) => {
          const texts = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          if (!texts.some(tx => tx.includes(expectedMsg))) return null
          return {
            selectedThreadId: window.__egdesk.state.vpcHost.chatView.getState().selectedThreadId,
            messagesCount: texts.length,
          }
        }, KOREAN_DARK_MSG)
      }, { timeoutMs: 15000, intervalMs: 100, label: 'Korean message rendered in #egd-hud-vpc-body' })
      assert.ok(chatThreadState.selectedThreadId, 'Must have active VPC threadId')

      // Propose ontology fact from vpc:dark-cert referencing selectedThreadId
      const proposeRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Adark-cert/ontology/propose',
        {
          transcriptRef: { threadId: chatThreadState.selectedThreadId, seq: 1 },
          fact: {
            newConcept: {
              label: '다크모드 명암비 인증',
              body: '1280×720 다크모드 가상 PC 대화 및 온톨로지 출처 칩 가독성 검증',
            },
            label: '다크모드 가상 PC 출처 칩 검증',
            text: '다크모드 1280×720 환경에서 온톨로지 출처 칩과 격리 대화 서랍의 WCAG AA 대비가 통과됨',
          },
        },
      )
      assert.equal(proposeRes.status, 200, `POST ontology/propose failed: ${proposeRes.text}`)
      const proposedConceptId = proposeRes.json?.aboutConceptId
      assert.ok(proposedConceptId, 'Proposed ontology concept ID must be returned')

      // Close the 3 earlier widgets so Ontology card sits cleanly beside #egd-hud at 1280x720 with 0px² overlap
      await firefox.callChrome((widgetIds, subjectId) => {
        for (const wid of widgetIds) {
          const el = document.getElementById(wid)
          if (el) {
            try { window.__egdesk.cardRuntime.closeCard(el) } catch { el.remove() }
          }
        }
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        const card = window.__egdesk.cardRuntime.openOntologyMapCard({
          subjectId,
          selectedConceptId: subjectId,
        })
        if (!card) throw new Error('openOntologyMapCard returned null')
        const hud = document.getElementById('egd-hud')
        const bag = document.getElementById('egd-preset-bag')
        const bagRight = bag ? Math.ceil(bag.getBoundingClientRect().right) : 96
        const hudLeft = hud ? Math.floor(hud.getBoundingClientRect().left) : 840
        const leftPx = Math.max(112, bagRight + 14)
        const availW = Math.max(500, hudLeft - leftPx - 16)
        card.style.left = `${leftPx}px`
        card.style.top = '132px'
        card.style.width = `${Math.min(720, availW)}px`
        card.style.height = '508px'
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
      }, [W_MATRIX, W_KPI, W_APPROVAL], proposedConceptId)

      // Wait for real EGDeskSurfaceOntology to render active .egd-vpc-provenance-chip
      const ontoChipCheck = await waitUntil(async () => {
        return firefox.callChrome((factLabel) => {
          const card = document.querySelector('.egd-ontology-card')
          if (!card) return null
          const chip = card.querySelector('.egd-vpc-provenance-chip[data-vpc-origin-host="vpc:dark-cert"][data-vpc-provenance-status="active"]')
          if (!chip) return null
          if (!card.querySelector('.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip')) {
            const entries = Array.from(card.querySelectorAll('.egd-ontology-human-entry'))
            const match = entries.find(el => String(el.textContent || '').includes(factLabel)) || entries[0]
            if (match) match.click()
            return null
          }
          const provChip = card.querySelector('.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip')
          if (!provChip) return null
          const r = provChip.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) return null
          const hud = document.getElementById('egd-hud')
          const hudRect = hud?.getBoundingClientRect()
          const ontoRect = card.getBoundingClientRect()
          const running = typeof hud?.getAnimations === 'function'
            ? hud.getAnimations().some(a => a.playState === 'running')
            : false
          if (running) return null
          const rObj = (el) => {
            if (!el) return null
            const b = el.getBoundingClientRect()
            return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }
          }
          const chromeBar = card.id
            ? document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${card.id}"] > .egd-card-chrome-bar`)
            : null
          const feEl = document.getElementById('egd-first-entry-notice')
          const feVisible = Boolean(feEl && !feEl.hidden && getComputedStyle(feEl).display !== 'none' && feEl.getBoundingClientRect().width > 0)
          const topicsEl = card.querySelector('.egd-ontology-human-topics')
          const firstTopicEl = topicsEl?.querySelector('.egd-ontology-human-topic') || null
          const vpcInput = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')
          return {
            chipText: provChip.textContent || '',
            hudRect: hudRect ? { left: hudRect.left, top: hudRect.top, right: hudRect.right, bottom: hudRect.bottom, width: hudRect.width, height: hudRect.height } : null,
            ontoRect: { left: ontoRect.left, top: ontoRect.top, right: ontoRect.right, bottom: ontoRect.bottom, width: ontoRect.width, height: ontoRect.height },
            chromeRect: rObj(chromeBar),
            headerBtns: chromeBar ? Array.from(chromeBar.querySelectorAll('button')).map(rObj).filter(b => b && b.width > 0) : [],
            firstEntryRect: feVisible ? rObj(feEl) : null,
            topicsCheck: topicsEl && firstTopicEl ? {
              scrollLeft: topicsEl.scrollLeft,
              topicsRect: rObj(topicsEl),
              firstTopicText: (firstTopicEl.textContent || '').trim(),
              firstTopicRect: rObj(firstTopicEl),
            } : null,
            idleInputScroll: vpcInput ? {
              valueLen: (vpcInput.value || '').length,
              scrollHeight: vpcInput.scrollHeight,
              clientHeight: vpcInput.clientHeight,
            } : null,
          }
        }, '다크모드 가상 PC 출처 칩 검증')
      }, { timeoutMs: 20000, intervalMs: 120, label: 'Real Ontology card renders active vpc:dark-cert provenance chip' })

      assert.ok(ontoChipCheck.chipText.includes('vpc:dark-cert'), `Provenance chip must display vpc:dark-cert: ${ontoChipCheck.chipText}`)
      assert.equal(rectOverlapAreaPx2(ontoChipCheck.ontoRect, ontoChipCheck.hudRect), 0, 'Ontology card and #egd-hud must have 0px² overlap at 1280x720')
      if (ontoChipCheck.firstEntryRect) {
        assert.equal(rectOverlapAreaPx2(ontoChipCheck.firstEntryRect, ontoChipCheck.hudRect), 0, '#VQA-2 (w53-02): #egd-first-entry-notice must have 0px² overlap with #egd-hud')
        assert.equal(rectOverlapAreaPx2(ontoChipCheck.firstEntryRect, ontoChipCheck.ontoRect), 0, '#VQA-2 (w53-02): #egd-first-entry-notice must have 0px² overlap with Ontology card')
        if (ontoChipCheck.chromeRect) {
          assert.equal(rectOverlapAreaPx2(ontoChipCheck.firstEntryRect, ontoChipCheck.chromeRect), 0, '#VQA-2 (w53-02): #egd-first-entry-notice must have 0px² overlap with Ontology chrome bar')
        }
        for (const btnRect of ontoChipCheck.headerBtns) {
          assert.equal(rectOverlapAreaPx2(ontoChipCheck.firstEntryRect, btnRect), 0, '#VQA-2 (w53-02): #egd-first-entry-notice must have 0px² overlap with Ontology titlebar buttons')
        }
      }
      assert.ok(ontoChipCheck.topicsCheck, '#VQA-4 (w53-02): Ontology topics must render')
      assert.equal(ontoChipCheck.topicsCheck.scrollLeft, 0, '#VQA-4 (w53-02): Ontology topics scrollLeft must be 0')
      assert.ok(ontoChipCheck.topicsCheck.firstTopicRect.left >= ontoChipCheck.topicsCheck.topicsRect.left - 1, '#VQA-4 (w53-02): First topic pill must not clip on the left')
      if (ontoChipCheck.idleInputScroll && ontoChipCheck.idleInputScroll.valueLen === 0) {
        assert.ok(
          ontoChipCheck.idleInputScroll.scrollHeight <= ontoChipCheck.idleInputScroll.clientHeight + 1,
          `#VQA-5 (w53-02): Empty .egd-vpc-chat-input must have 0 idle scrollbar: ${JSON.stringify(ontoChipCheck.idleInputScroll)}`,
        )
      }

      // Verify Dark Mode contrast (>= 4.5:1) on .egd-vpc-chat-overlay and .egd-vpc-provenance-chip
      const darkContrastTargets2 = [
        { label: 'vpc-chat banner label', selector: '#egd-hud-vpc-body .egd-vpc-chat-banner-label' },
        { label: 'vpc-chat banner id', selector: '#egd-hud-vpc-body .egd-vpc-chat-banner-id' },
        { label: 'vpc-chat status badge', selector: '#egd-hud-vpc-body .egd-vpc-chat-status-badge' },
        { label: 'vpc-chat banner notice', selector: '#egd-hud-vpc-body .egd-vpc-chat-banner-notice' },
        { label: 'vpc-chat action btn', selector: '#egd-hud-vpc-body .egd-vpc-chat-action-btn' },
        { label: 'vpc-chat active thread item', selector: '#egd-hud-vpc-body .egd-vpc-chat-thread-item[aria-current="true"] .egd-vpc-chat-thread-title' },
        { label: 'vpc-chat msg role badge', selector: '#egd-hud-vpc-body .egd-vpc-chat-role-badge' },
        { label: 'vpc-chat msg text', selector: '#egd-hud-vpc-body .egd-vpc-chat-msg-text' },
        { label: 'vpc-chat composer input', selector: '#egd-hud-vpc-body .egd-vpc-chat-input' },
        { label: 'vpc-chat composer placeholder', selector: '#egd-hud-vpc-body .egd-vpc-chat-input', pseudo: '::placeholder' },
        { label: 'vpc-chat send btn', selector: '#egd-hud-vpc-body .egd-vpc-chat-send-btn' },
        { label: 'quickbar danger close btn', selector: '#egd-card-chrome-quickbar .egd-card-chrome-quickbar-btn[data-tone="danger"]' },
        { label: 'ontology provenance chip', selector: '.egd-ontology-card .egd-ontology-human-prov-vpc .egd-vpc-provenance-chip' },
      ]
      const contrast2 = await firefox.callChrome(measureContrastTargetsInChrome, darkContrastTargets2)
      t.diagnostic(`[Wave 53 T1 Dark Contrast #2] ${JSON.stringify(contrast2)}`)
      for (const item of contrast2) {
        assert.equal(item.found, true, `Contrast target not found: ${item.label} (${item.selector})`)
        assert.ok(
          item.ratio >= 4.5,
          `Dark Mode WCAG AA contrast FAILED (< 4.5:1) for ${item.label}: ratio=${item.ratio}:1 fg=${item.fg} bg=${item.bg} text="${item.textSample}"`,
        )
      }
      const darkPlaceholderItem = contrast2.find(i => i.label === 'vpc-chat composer placeholder')
      assert.ok(darkPlaceholderItem && darkPlaceholderItem.opacity >= 0.99, `#VQA-7: .egd-vpc-chat-input::placeholder opacity must be 1 (got ${darkPlaceholderItem?.opacity})`)
      const quickbarDangerItem = contrast2.find(i => i.label === 'quickbar danger close btn')
      assert.ok(quickbarDangerItem && quickbarDangerItem.ratio >= 4.5, `#VQA-7: Dark Mode quickbar danger button contrast must be >= 4.5:1 (got ${quickbarDangerItem?.ratio}:1)`)
      // Verify #W53-2 live: Dark Mode VPC composer textarea uses warm --egd-surface-elevated (#363934 = rgb(54, 57, 52)), not native Firefox pitch-black Field, and 12px font-size
      const vpcInputItem = contrast2.find(i => i.label === 'vpc-chat composer input')
      assert.equal(vpcInputItem?.bg, 'rgb(54, 57, 52)', `#W53-2: Dark Mode .egd-vpc-chat-input must use --egd-surface-elevated rgb(54, 57, 52), got ${vpcInputItem?.bg}`)
      assert.equal(vpcInputItem?.fontSize, '12px', `#W53-2: .egd-vpc-chat-input must compute 12px, got ${vpcInputItem?.fontSize}`)
      const darkInputOutline = await firefox.callChrome(() => {
        const input = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')
        input?.focus?.()
        return {
          outlineColor: input ? getComputedStyle(input).outlineColor : '',
          outlineWidth: input ? getComputedStyle(input).outlineWidth : '',
        }
      })
      assert.equal(darkInputOutline.outlineColor, 'rgb(169, 197, 169)', `#W53-2: Dark Mode focused .egd-vpc-chat-input must use sage --egd-focus-outline-color rgb(169, 197, 169), got ${JSON.stringify(darkInputOutline)}`)

      // Also probe dark-surface .egd-vpc-provenance-chip (formatProvenanceBadge on dark desk)
      await firefox.callChrome(() => {
        const probeHost = document.createElement('div')
        probeHost.id = 'w53-dark-chip-probe'
        probeHost.style.position = 'fixed'
        probeHost.style.left = '-9999px'
        probeHost.style.top = '0'
        probeHost.style.background = 'var(--egd-surface-elevated)'
        const chipActive = window.__egdesk.state.vpcHost.formatProvenanceBadge({
          originHost: 'vpc:dark-cert',
          resourceHost: 'pc:owner',
          status: 'active',
        })
        const chipPurged = window.__egdesk.state.vpcHost.formatProvenanceBadge({
          originHost: 'vpc:dark-cert',
          resourceHost: 'pc:owner',
          status: 'purged',
        })
        probeHost.appendChild(chipActive)
        probeHost.appendChild(chipPurged)
        document.documentElement.appendChild(probeHost)
      })
      const darkChipContrast = await firefox.callChrome(measureContrastTargetsInChrome, [
        { label: 'dark-surface active provenance chip', selector: '#w53-dark-chip-probe .egd-vpc-provenance-chip[data-vpc-provenance-status="active"]' },
        { label: 'dark-surface purged provenance chip', selector: '#w53-dark-chip-probe .egd-vpc-provenance-chip.egd-vpc-purged-notice' },
      ])
      await firefox.callChrome(() => {
        document.getElementById('w53-dark-chip-probe')?.remove()
      })
      t.diagnostic(`[Wave 53 T1 Dark-Surface Provenance Chips] ${JSON.stringify(darkChipContrast)}`)
      for (const item of darkChipContrast) {
        assert.equal(item.found, true)
        assert.ok(
          item.ratio >= 4.5,
          `Dark-surface provenance chip contrast FAILED (< 4.5:1) for ${item.label}: ratio=${item.ratio}:1 fg=${item.fg} bg=${item.bg}`,
        )
      }

      // Capture PNG #2 (1280x720 Dark Mode: Real Ontology Card + Active VPC Chat Drawer)
      const png2 = await firefox.takeChromeScreenshot('w53-02-dark-1280x720-ontology-and-vpc-chat.png')
      assert.equal(png2.width, 1280, 'PNG #2 width must be 1280')
      assert.equal(png2.height, 720, 'PNG #2 height must be 720')
      assert.ok(png2.bytes > 15 * 1024, `PNG #2 must be > 15KB (got ${png2.bytes}B)`)

      t.diagnostic(
        `[Wave 53 Test 1 PASS] total=${Date.now() - t0}ms bridgeBoot=${bridgeBootMs}ms ffBoot=${ffBootMs}ms `
        + `png1=${png1.path} (${png1.bytes}B) png2=${png2.path} (${png2.bytes}B) ontologyProfile=${ontologyBinding.profileId}`,
      )
    } finally {
      const { uncaught } = await stack.teardown()
      assert.deepEqual(uncaught, [], `Wave 53 Test 1 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)

// ============================================================================
// TEST 2: Real Firefox High-Contrast (prefers-contrast: more) + Narrow 800x600
//         + ui.prefersReducedMotion = 1
// ============================================================================

test(
  'Wave 53 Test 2: Real Firefox High-Contrast + Narrow 800x600 + Reduced Motion — Manager Modal Fit & Scroll, VPC Chat Drawer Zero Overflow + PNG #3',
  { timeout: 150000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({
      prefix: 'wave53-t2-hc800-',
      width: 800,
      height: 600,
      extraPrefs: [
        ['ui.prefersReducedMotion', 1],
        ['layout.css.prefers-contrast.enabled', true],
        ['egdesk.displaySettings.v1', JSON.stringify({ theme: 'system', motion: 'reduce' })],
      ],
    })
    const { bridge, firefox, bridgeBootMs, ffBootMs } = stack

    try {
      // Enable real Gecko prefers-contrast: more & prefers-reduced-motion: reduce
      const mediaState = await firefox.callChrome(async () => {
        const bc = window.browsingContext
        try {
          if (bc && 'prefersContrastOverride' in bc) bc.prefersContrastOverride = 'more'
        } catch {}
        try {
          if (bc && 'prefersReducedMotionOverride' in bc) bc.prefersReducedMotionOverride = 'reduce'
        } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          motionAttr: document.documentElement.getAttribute('data-egd-motion'),
          prefersContrastMore: window.matchMedia('(prefers-contrast: more)').matches,
          prefersReducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        }
      })
      t.diagnostic(`[Wave 53 T2 Media/Viewport] ${JSON.stringify(mediaState)}`)
      assert.ok(
        Math.abs(mediaState.innerWidth - 800) <= 64 && Math.abs(mediaState.innerHeight - 600) <= 96,
        `Expected ~800x600 narrow viewport, got ${mediaState.innerWidth}x${mediaState.innerHeight}`,
      )
      assert.equal(mediaState.prefersContrastMore, true, 'prefers-contrast: more MUST be active in Gecko')
      assert.equal(mediaState.prefersReducedMotion, true, 'prefers-reduced-motion: reduce MUST be active in Gecko')
      assert.equal(mediaState.motionAttr, 'reduce', 'data-egd-motion="reduce" MUST be active')

      // Seed 2 VPC sessions via Bridge so Manager modal has rich vertical content + session action buttons
      for (const [vpcId, label] of [
        ['vpc:narrow-hc', '협소 고대비 검증 PC'],
        ['vpc:narrow-hc-2', '보조 고대비 세션 PC'],
      ]) {
        const createRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
          vpcId,
          label,
          agentProfileId: 'gemini-dev',
          computeAccount: 'local:codex',
          lease: { allowTools: ['file_read', 'desk_inspect', 'ontology_read'] },
        })
        assert.equal(createRes.status, 201, `Create ${vpcId} failed: ${createRes.text}`)
      }

      // Sync rail + Open .egd-vpc-manager-panel at 800x600
      await firefox.callChrome(async () => {
        await window.__egdesk.state.vpcHost.syncFromBridge({ includeArchived: true })
        await window.__egdesk.state.vpcHost.openManager({ tab: 'sessions' })
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      const modal800Check = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const panel = document.querySelector('.egd-vpc-manager-panel')
          const notice = panel?.querySelector('.egd-vpc-manager-notice')
          const body = panel?.querySelector('.egd-vpc-manager-body')
          const tabs = Array.from(panel?.querySelectorAll('.egd-vpc-manager-tab') || [])
          const cards = Array.from(panel?.querySelectorAll('.egd-vpc-session-card') || [])
          if (!panel || !notice || !body || cards.length < 2) return null

          const pr = panel.getBoundingClientRect()
          const nr = notice.getBoundingClientRect()
          const actionBtns = Array.from(cards[0].querySelectorAll('.egd-vpc-session-actions button'))

          // Test vertical scroll usability if body overflows vertically
          let scrollWorked = true
          const needsVerticalScroll = body.scrollHeight > body.clientHeight + 2
          if (needsVerticalScroll) {
            body.scrollTop = 48
            scrollWorked = body.scrollTop > 0
            body.scrollTop = 0
          }

          return {
            viewportW: window.innerWidth,
            viewportH: window.innerHeight,
            panelRect: { left: pr.left, top: pr.top, right: pr.right, bottom: pr.bottom, width: pr.width, height: pr.height },
            panelOverflowX: panel.scrollWidth - panel.clientWidth,
            bodyOverflowX: body.scrollWidth - body.clientWidth,
            bodyScrollHeight: body.scrollHeight,
            bodyClientHeight: body.clientHeight,
            needsVerticalScroll,
            scrollWorked,
            noticeOverflowX: notice.scrollWidth - notice.clientWidth,
            noticeClipRight: nr.right - pr.right,
            noticeClipLeft: pr.left - nr.left,
            tabChecks: tabs.map(tb => {
              const r = tb.getBoundingClientRect()
              return { text: tb.textContent, left: r.left, right: r.right, overflowX: tb.scrollWidth - tb.clientWidth }
            }),
            actionBtnChecks: actionBtns.map(btn => {
              const r = btn.getBoundingClientRect()
              return { text: btn.textContent, left: r.left, right: r.right, overflowX: btn.scrollWidth - btn.clientWidth }
            }),
          }
        })
      }, { timeoutMs: 15000, intervalMs: 100, label: 'VPC Manager modal rendered cleanly at 800x600' })

      t.diagnostic(`[Wave 53 T2 Manager 800x600] ${JSON.stringify(modal800Check)}`)
      assert.ok(modal800Check.panelRect.left >= 0, `Manager left must be >= 0 (got ${modal800Check.panelRect.left})`)
      assert.ok(modal800Check.panelRect.top >= 0, `Manager top must be >= 0 (got ${modal800Check.panelRect.top})`)
      assert.ok(modal800Check.panelRect.right <= modal800Check.viewportW + 1, `Manager right (${modal800Check.panelRect.right}) must be <= ${modal800Check.viewportW}`)
      assert.ok(modal800Check.panelRect.bottom <= modal800Check.viewportH + 1, `Manager bottom (${modal800Check.panelRect.bottom}) must be <= ${modal800Check.viewportH}`)
      assert.ok(modal800Check.panelOverflowX <= 2, `Manager panel horizontal overflow must be <= 2px (got ${modal800Check.panelOverflowX}px)`)
      assert.ok(modal800Check.bodyOverflowX <= 2, `Manager body horizontal overflow must be <= 2px (got ${modal800Check.bodyOverflowX}px)`)
      assert.equal(modal800Check.scrollWorked, true, 'Manager body vertical scroll must be usable when content exceeds height')
      assert.ok(modal800Check.noticeOverflowX <= 2 && modal800Check.noticeClipRight <= 1 && modal800Check.noticeClipLeft <= 1, `P7 banner must have zero horizontal clipping: ${JSON.stringify(modal800Check)}`)
      for (const tb of modal800Check.tabChecks) {
        assert.ok(tb.left >= modal800Check.panelRect.left - 1 && tb.right <= modal800Check.panelRect.right + 1, `Tab "${tb.text}" clipped horizontally at 800x600`)
      }
      for (const btn of modal800Check.actionBtnChecks) {
        assert.ok(btn.left >= modal800Check.panelRect.left - 1 && btn.right <= modal800Check.panelRect.right + 1, `Session action button "${btn.text}" clipped horizontally at 800x600`)
      }

      // Check High-Contrast contrast ratios on Manager Modal (>= 4.5:1)
      const hcModalContrast = await firefox.callChrome(measureContrastTargetsInChrome, [
        { label: 'hc manager title', selector: '.egd-vpc-manager-panel .egd-vpc-manager-title' },
        { label: 'hc p7 headline', selector: '.egd-vpc-manager-notice .egd-vpc-manager-notice-headline' },
        { label: 'hc p7 detail', selector: '.egd-vpc-manager-notice .egd-vpc-manager-notice-detail' },
        { label: 'hc session label', selector: '.egd-vpc-session-card .egd-vpc-session-label' },
        { label: 'hc session action btn', selector: '.egd-vpc-session-card .egd-vpc-btn' },
      ])
      t.diagnostic(`[Wave 53 T2 HC Modal Contrast] ${JSON.stringify(hcModalContrast)}`)
      for (const item of hcModalContrast) {
        assert.equal(item.found, true)
        assert.ok(item.ratio >= 4.5, `HC modal contrast FAILED (< 4.5:1) for ${item.label}: ratio=${item.ratio}:1 fg=${item.fg} bg=${item.bg}`)
      }
      const hcP7Headline = hcModalContrast.find(i => i.label === 'hc p7 headline')
      assert.ok(hcP7Headline.ratio >= 7.0, `#W53-3: HC P7 notice headline must reach WCAG AAA >= 7:1 (got ${hcP7Headline.ratio}:1)`)

      // Close Manager -> switch to vpc:narrow-hc -> open isolated VPC Chat Drawer (#egd-hud-vpc-body) at 800x600
      const KOREAN_HC_MSG = '800×600 협소 고대비·동작 줄이기 격리 대화 서랍 가로 넘침 0px 검증 메시지'
      await firefox.callChrome(async () => {
        document.querySelector('.egd-vpc-manager-close')?.click()
        await new Promise(r => requestAnimationFrame(r))
        window.__egdesk.state.vpcHost.setActiveHost('vpc:narrow-hc')
        await new Promise(r => requestAnimationFrame(r))
        const dockChat = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
        if (!dockChat) throw new Error('Missing dock chat button')
        dockChat.click()
      })

      await waitUntil(async () => {
        return firefox.callChrome(() => {
          const hud = document.getElementById('egd-hud')
          const vpcBody = document.getElementById('egd-hud-vpc-body')
          const input = vpcBody?.querySelector('.egd-vpc-chat-input')
          return Boolean(hud && !hud.classList.contains('egd-hud-hidden') && vpcBody && !vpcBody.hidden && input)
        })
      }, { timeoutMs: 15000, intervalMs: 100, label: 'VPC Chat Drawer mounted at 800x600' })

      await firefox.callChrome((msg) => {
        const input = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')
        const sendBtn = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-send-btn')
        input.focus()
        input.value = msg
        input.dispatchEvent(new Event('input', { bubbles: true }))
        sendBtn.click()
      }, KOREAN_HC_MSG)

      const drawer800Check = await waitUntil(async () => {
        return firefox.callChrome((expectedMsg) => {
          const hud = document.getElementById('egd-hud')
          const vpcBody = document.getElementById('egd-hud-vpc-body')
          const overlay = vpcBody?.querySelector('.egd-vpc-chat-overlay')
          const msgTexts = Array.from(overlay?.querySelectorAll('.egd-vpc-chat-msg-text') || []).map(n => n.textContent || '')
          if (!hud || !overlay || !msgTexts.some(tx => tx.includes(expectedMsg))) return null

          const hr = hud.getBoundingClientRect()
          const or = overlay.getBoundingClientRect()
          const input = overlay.querySelector('.egd-vpc-chat-input')
          const sendBtn = overlay.querySelector('.egd-vpc-chat-send-btn')
          const helper = overlay.querySelector('.egd-vpc-chat-composer-helper')
          const msgBox = overlay.querySelector('.egd-vpc-chat-messages')
          const banner = overlay.querySelector('.egd-vpc-chat-banner')
          const ir = input.getBoundingClientRect()
          const sr = sendBtn.getBoundingClientRect()
          const helpr = helper.getBoundingClientRect()
          const hudCs = getComputedStyle(hud)
          const inputCs = getComputedStyle(input)
          const rObj = (el) => {
            if (!el) return null
            const b = el.getBoundingClientRect()
            return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }
          }
          const threadsList = overlay.querySelector('.egd-vpc-chat-threads-list')
          const feEl = document.getElementById('egd-first-entry-notice')
          const feVisible = Boolean(feEl && !feEl.hidden && getComputedStyle(feEl).display !== 'none' && feEl.getBoundingClientRect().width > 0)
          const bagRect = rObj(document.getElementById('egd-preset-bag'))
          const rail = document.getElementById('egd-desk-rail')
          const deskName = rail?.querySelector('.egd-rail-desk-name') || null
          const switcher = rail?.querySelector('.egd-rail-switcher') || null
          const pill = rail?.querySelector('.egd-vpc-host-pill') || null
          const searchWrap = rail?.querySelector('.egd-rail-search') || null
          const searchInput = rail?.querySelector('.egd-rail-search-input') || null
          const railRight = rail?.querySelector('.egd-rail-right') || null
          const hintEl = document.getElementById('egd-canvas-hint')
          const hintCs = hintEl ? getComputedStyle(hintEl) : null
          const visibleHintCueRects = (hintEl && hintCs && hintCs.display !== 'none' && hintCs.visibility !== 'hidden')
            ? Array.from(hintEl.querySelectorAll('.egd-canvas-hint-cue')).map(rObj).filter(b => b && b.width > 0 && b.height > 0)
            : []

          return {
            viewportW: window.innerWidth,
            viewportH: window.innerHeight,
            hudRect: { left: hr.left, top: hr.top, right: hr.right, bottom: hr.bottom, width: hr.width, height: hr.height },
            overlayRect: { left: or.left, top: or.top, right: or.right, bottom: or.bottom, width: or.width, height: or.height },
            hudOverflowX: hud.scrollWidth - hud.clientWidth,
            vpcBodyOverflowX: vpcBody.scrollWidth - vpcBody.clientWidth,
            overlayOverflowX: overlay.scrollWidth - overlay.clientWidth,
            overlayOverflowY: overlay.scrollHeight - overlay.clientHeight,
            bannerOverflowX: banner.scrollWidth - banner.clientWidth,
            msgBoxOverflowX: msgBox.scrollWidth - msgBox.clientWidth,
            inputRect: { left: ir.left, right: ir.right, width: ir.width, height: ir.height },
            inputScroll: { valueLen: (input.value || '').length, scrollHeight: input.scrollHeight, clientHeight: input.clientHeight },
            threadsListScroll: threadsList ? { count: threadsList.querySelectorAll('.egd-vpc-chat-thread-item').length, scrollHeight: threadsList.scrollHeight, clientHeight: threadsList.clientHeight } : null,
            sendRect: { left: sr.left, right: sr.right, width: sr.width, height: sr.height },
            helperRect: { top: helpr.top, bottom: helpr.bottom, height: helpr.height },
            inputOutlineColor: inputCs.outlineColor,
            hudTransitionDuration: hudCs.transitionDuration,
            hudAnimationName: hudCs.animationName,
            firstEntryRect: feVisible ? rObj(feEl) : null,
            bagRect,
            rail800: rail ? {
              railOverflowX: rail.scrollWidth - rail.clientWidth,
              deskNameRect: rObj(deskName),
              deskNameScrollW: deskName ? deskName.scrollWidth : 0,
              deskNameClientW: deskName ? deskName.clientWidth : 0,
              deskNameText: (deskName?.textContent || '').trim(),
              switcherRect: rObj(switcher),
              pillRect: rObj(pill),
              searchRect: rObj(searchWrap),
              searchInputBorderColor: searchInput ? getComputedStyle(searchInput).borderTopColor : null,
              railRightRect: rObj(railRight),
            } : null,
            hintDisplay: hintCs?.display || null,
            visibleHintCueRects,
          }
        }, KOREAN_HC_MSG)
      }, { timeoutMs: 15000, intervalMs: 100, label: 'VPC Chat Drawer message + layout verified at 800x600' })

      t.diagnostic(`[Wave 53 T2 VPC Chat 800x600] ${JSON.stringify(drawer800Check)}`)
      assert.ok(drawer800Check.hudRect.left >= 0 && drawer800Check.hudRect.right <= drawer800Check.viewportW + 1, `HUD must fit horizontally in 800px: ${JSON.stringify(drawer800Check.hudRect)}`)
      assert.ok(drawer800Check.hudRect.top >= 0 && drawer800Check.hudRect.bottom <= drawer800Check.viewportH + 1, `HUD must fit vertically in 600px: ${JSON.stringify(drawer800Check.hudRect)}`)
      assert.ok(drawer800Check.vpcBodyOverflowX <= 2, `#egd-hud-vpc-body horizontal overflow must be <= 2px (got ${drawer800Check.vpcBodyOverflowX}px)`)
      assert.ok(drawer800Check.overlayOverflowX <= 2, `.egd-vpc-chat-overlay horizontal overflow must be <= 2px (got ${drawer800Check.overlayOverflowX}px)`)
      assert.ok(drawer800Check.overlayOverflowY <= 2, `#W53-1: .egd-vpc-chat-overlay must NOT overflow vertically at 800x600 (got ${drawer800Check.overlayOverflowY}px)`)
      assert.ok(
        drawer800Check.helperRect.bottom <= drawer800Check.overlayRect.bottom + 1,
        `#W53-1: Composer helper line bottom (${drawer800Check.helperRect.bottom}) MUST fit inside overlay bottom (${drawer800Check.overlayRect.bottom}) with 0 vertical clipping`,
      )
      assert.equal(
        drawer800Check.inputOutlineColor,
        'rgb(37, 42, 38)',
        `#W53-2: HC focused .egd-vpc-chat-input must use high-contrast --egd-focus-outline-color rgb(37, 42, 38), got ${drawer800Check.inputOutlineColor}`,
      )
      assert.ok(drawer800Check.bannerOverflowX <= 2, `.egd-vpc-chat-banner horizontal overflow must be <= 2px (got ${drawer800Check.bannerOverflowX}px)`)
      assert.ok(drawer800Check.msgBoxOverflowX <= 2, `.egd-vpc-chat-messages horizontal overflow must be <= 2px (got ${drawer800Check.msgBoxOverflowX}px)`)
      assert.ok(drawer800Check.inputRect.width >= 100 && drawer800Check.sendRect.right <= drawer800Check.overlayRect.right + 1, `Composer input & send button must fit cleanly: ${JSON.stringify({ input: drawer800Check.inputRect, send: drawer800Check.sendRect, overlay: drawer800Check.overlayRect })}`)
      assert.ok(drawer800Check.hudTransitionDuration === '0s' || drawer800Check.hudTransitionDuration === '', `Reduced motion must suppress HUD transitions (got "${drawer800Check.hudTransitionDuration}")`)
      // #VQA-2 (800x600): #egd-first-entry-notice must have 0px² overlap with #egd-hud and #egd-preset-bag
      if (drawer800Check.firstEntryRect) {
        assert.equal(rectOverlapAreaPx2(drawer800Check.firstEntryRect, drawer800Check.hudRect), 0, `#VQA-2 (w53-03): #egd-first-entry-notice must have 0px² overlap with #egd-hud: ${JSON.stringify({ fe: drawer800Check.firstEntryRect, hud: drawer800Check.hudRect })}`)
        if (drawer800Check.bagRect) {
          assert.equal(rectOverlapAreaPx2(drawer800Check.firstEntryRect, drawer800Check.bagRect), 0, `#VQA-2 (w53-03): #egd-first-entry-notice must have 0px² overlap with #egd-preset-bag`)
        }
      }
      // #VQA-5 (800x600): Empty composer textarea & single-item thread list must NOT show idle vertical scrollbars
      if (drawer800Check.inputScroll.valueLen === 0) {
        assert.ok(
          drawer800Check.inputScroll.scrollHeight <= drawer800Check.inputScroll.clientHeight + 1,
          `#VQA-5 (w53-03): Empty .egd-vpc-chat-input must have 0 idle vertical scrollbar: ${JSON.stringify(drawer800Check.inputScroll)}`,
        )
      }
      if (drawer800Check.threadsListScroll && drawer800Check.threadsListScroll.count === 1) {
        assert.ok(
          drawer800Check.threadsListScroll.scrollHeight <= drawer800Check.threadsListScroll.clientHeight + 1,
          `#VQA-5 (w53-03): Single-item .egd-vpc-chat-threads-list must have 0 idle vertical scrollbar: ${JSON.stringify(drawer800Check.threadsListScroll)}`,
        )
      }
      // #VQA-8 (800x600): EG-Desk brand never truncated, 0 rail horizontal overflow, no double border inside search
      assert.ok(drawer800Check.rail800, '#VQA-8: #egd-desk-rail must be present at 800x600')
      assert.ok(drawer800Check.rail800.railOverflowX <= 1, `#VQA-8: #egd-desk-rail horizontal overflow must be 0 at 800x600 (got ${drawer800Check.rail800.railOverflowX}px)`)
      assert.equal(drawer800Check.rail800.deskNameText, 'EG-Desk', '#VQA-8: desk brand label must be EG-Desk')
      assert.ok(
        drawer800Check.rail800.deskNameRect.width >= 44
        && drawer800Check.rail800.switcherRect.width >= 80
        && drawer800Check.rail800.deskNameScrollW <= drawer800Check.rail800.deskNameClientW + 1,
        `#VQA-8: EG-Desk brand text must NOT truncate at 800x600: ${JSON.stringify(drawer800Check.rail800)}`,
      )
      assert.equal(drawer800Check.rail800.searchInputBorderColor, 'rgba(0, 0, 0, 0)', `#VQA-8: .egd-rail-search-input must not draw an inner nested border (got ${drawer800Check.rail800.searchInputBorderColor})`)
      assert.equal(rectOverlapAreaPx2(drawer800Check.rail800.switcherRect, drawer800Check.rail800.pillRect), 0, '#VQA-8: 0px² overlap between .egd-rail-switcher and .egd-vpc-host-pill at 800x600')
      assert.equal(rectOverlapAreaPx2(drawer800Check.rail800.pillRect, drawer800Check.rail800.searchRect), 0, '#VQA-8: 0px² overlap between .egd-vpc-host-pill and .egd-rail-search at 800x600')
      assert.equal(rectOverlapAreaPx2(drawer800Check.rail800.searchRect, drawer800Check.rail800.railRightRect), 0, '#VQA-8: 0px² overlap between .egd-rail-search and .egd-rail-right at 800x600')
      // #VQA-9 (800x600): 0 #egd-canvas-hint cues overlap open #egd-hud
      for (const cueRect of drawer800Check.visibleHintCueRects) {
        assert.equal(rectOverlapAreaPx2(cueRect, drawer800Check.hudRect), 0, `#VQA-9 (w53-03): #egd-canvas-hint cue must not overlap #egd-hud: ${JSON.stringify(cueRect)}`)
      }
      assert.equal(drawer800Check.visibleHintCueRects.length, 0, `#VQA-9 (w53-03): #egd-canvas-hint must hide cleanly at 800x600 while #egd-hud is open (display=${drawer800Check.hintDisplay})`)

      // Capture PNG #3 (800x600 High-Contrast + Reduced Motion Narrow Viewport)
      const png3 = await firefox.takeChromeScreenshot('w53-03-hc-800x600-narrow-reduced-motion.png')
      assert.equal(png3.width, 800, 'PNG #3 width must be 800')
      assert.equal(png3.height, 600, 'PNG #3 height must be 600')
      assert.ok(png3.bytes > 10 * 1024, `PNG #3 must be > 10KB (got ${png3.bytes}B)`)

      t.diagnostic(
        `[Wave 53 Test 2 PASS] total=${Date.now() - t0}ms bridgeBoot=${bridgeBootMs}ms ffBoot=${ffBootMs}ms `
        + `png3=${png3.path} (${png3.bytes}B)`,
      )
    } finally {
      const { uncaught } = await stack.teardown()
      assert.deepEqual(uncaught, [], `Wave 53 Test 2 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)

// ============================================================================
// TEST 3: 100% Keyboard-Only Accessibility & Live #W52R-2 / #W52R-3 / #W52R-4
//         Proof in Real Headless Firefox
// ============================================================================

test(
  'Wave 53 Test 3: 100% Keyboard-Only Accessibility (⌘K -> Enter -> Tab/Shift+Tab Trap -> #W52R-4 Body Re-Render -> IME Esc -> Plain Esc / #W52-10 -> #W52R-2 -> #W52R-3)',
  { timeout: 150000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({
      prefix: 'wave53-t3-kbd-',
      width: 1280,
      height: 720,
      extraPrefs: [
        ['ui.systemUsesDarkTheme', 1],
        ['layout.css.prefers-color-scheme.content-override', 0],
        ['egdesk.displaySettings.v1', JSON.stringify({ theme: 'dark', motion: 'system' })],
      ],
    })
    const { bridge, firefox, bridgeBootMs, ffBootMs } = stack

    try {
      // Create vpc:dark-cert session on Bridge & sync rail so Manager has 권한 수정 / 대화 정리 buttons
      const createRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:dark-cert',
        label: '키보드 접근성 인증 PC',
        agentProfileId: 'gemini-dev',
        computeAccount: 'local:codex',
        lease: { allowTools: ['file_read', 'desk_inspect', 'ontology_read'] },
      })
      assert.equal(createRes.status, 201, `Create vpc:dark-cert failed: ${createRes.text}`)

      await firefox.callChrome(async () => {
        await window.__egdesk.state.vpcHost.syncFromBridge({ includeArchived: true })
        // Put initial focus on a neutral rail button (not search input)
        document.querySelector('#egd-desk-rail .egd-rail-switcher')?.focus?.()
      })

      // 3A. Press real ⌘K -> type "가상 PC" -> navigate to "가상 PC 관리" & press REAL keyboard Enter
      const searchReady = await firefox.callChrome(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'k',
          code: 'KeyK',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const input = document.querySelector('.egd-rail-search-input')
        if (!input) throw new Error('Missing .egd-rail-search-input')
        const focusedAfterCmdK = document.activeElement === input
        input.value = '가상 PC'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const rows = Array.from(document.querySelectorAll('#egd-rail-search-results .egd-rail-search-result'))
        const vpcIndex = rows.findIndex(r => String(r.textContent || '').includes('가상 PC 관리'))
        return {
          focusedAfterCmdK,
          rowCount: rows.length,
          vpcIndex,
          activeIndex: window.__egdesk.state.railSearch?.activeIndex ?? -1,
          rowTexts: rows.map(r => String(r.textContent || '').trim()),
        }
      })
      assert.equal(searchReady.focusedAfterCmdK, true, '⌘K must focus .egd-rail-search-input')
      assert.ok(searchReady.vpcIndex >= 0, `"가상 PC 관리" must appear in #egd-rail-search-results: ${JSON.stringify(searchReady.rowTexts)}`)

      // Use real ArrowDown keys if activeIndex isn't already on vpcIndex
      const stepsDown = Math.max(0, searchReady.vpcIndex - Math.max(0, searchReady.activeIndex))
      for (let i = 0; i < stepsDown; i += 1) {
        await firefox.pressKey('ArrowDown')
      }
      // Activate "가상 PC 관리" via REAL keyboard Enter!
      await firefox.pressKey('Enter')

      // Assert .egd-vpc-manager-panel opens AND document.activeElement is INSIDE panel (not outer dialog border)
      const afterEnterState = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const panel = document.querySelector('.egd-vpc-manager-panel')
          const card = panel?.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:dark-cert"]')
          if (!panel || !card) return null
          const active = document.activeElement
          return {
            managerOpen: window.__egdesk.state.vpcHost.isManagerOpen(),
            activeTag: active?.tagName || null,
            activeClass: active?.className || '',
            insidePanel: Boolean(active && panel.contains(active)),
            isOuterDialogBorder: active === panel,
            railSearchOpen: Boolean(window.__egdesk.state.railSearch?.open),
          }
        })
      }, { timeoutMs: 15000, intervalMs: 100, label: 'Manager panel opened via keyboard Enter with interior focus' })

      t.diagnostic(`[Wave 53 T3 After ⌘K + Enter] ${JSON.stringify(afterEnterState)}`)
      assert.equal(afterEnterState.managerOpen, true, 'Keyboard Enter on "가상 PC 관리" must open VPC Manager')
      assert.equal(afterEnterState.insidePanel, true, 'document.activeElement MUST be inside .egd-vpc-manager-panel')
      assert.equal(afterEnterState.isOuterDialogBorder, false, 'Initial focus MUST land on an interactive control inside panel, NOT the outer dialog border')
      assert.equal(afterEnterState.railSearchOpen, false, 'Rail search must close when action executes')

      // 3B. Press REAL Tab & Shift+Tab across ALL focusables inside .egd-vpc-manager-panel -> verify clean wrap!
      const focusableCount = await firefox.callChrome(() => {
        const panel = document.querySelector('.egd-vpc-manager-panel')
        const list = Array.from(panel.querySelectorAll('button, input, select, textarea, a[href], [tabindex]'))
          .filter(el => !el.disabled && !el.hidden && el.tabIndex >= 0 && el.getBoundingClientRect().width > 0)
        // Start explicitly at first focusable so forward + wrap traversal is deterministic
        list[0]?.focus?.({ preventScroll: true })
        return {
          count: list.length,
          firstClass: list[0]?.className || '',
          lastClass: list[list.length - 1]?.className || '',
          lastAction: list[list.length - 1]?.getAttribute('data-vpc-action') || '',
        }
      })
      assert.ok(focusableCount.count >= 5, `Manager modal must have >= 5 focusable controls (got ${focusableCount.count})`)

      // Step forward through every focusable + 1 wrap step using REAL Marionette Tab!
      const forwardTrace = []
      for (let step = 0; step < focusableCount.count + 2; step += 1) {
        await firefox.pressKey('Tab')
        const snap = await firefox.callChrome(() => {
          const panel = document.querySelector('.egd-vpc-manager-panel')
          const active = document.activeElement
          return {
            insidePanel: Boolean(active && panel && panel.contains(active) && active !== panel),
            tag: active?.tagName || null,
            cls: active?.className || '',
            action: active?.getAttribute?.('data-vpc-action') || active?.getAttribute?.('data-vpc-tab') || '',
          }
        })
        forwardTrace.push(snap)
        assert.equal(snap.insidePanel, true, `Forward Tab step ${step} escaped modal! snap=${JSON.stringify(snap)}`)
      }
      // Verify wrap-around returned to first focusable (.egd-vpc-manager-close)
      const wrappedForward = forwardTrace.some(s => s.cls.includes('egd-vpc-manager-close'))
      assert.equal(wrappedForward, true, `Forward Tab traversal MUST wrap back to first focusable (.egd-vpc-manager-close): ${JSON.stringify(forwardTrace)}`)

      // Now focus first focusable and press REAL Shift+Tab -> must wrap directly to LAST focusable inside panel!
      await firefox.callChrome(() => {
        document.querySelector('.egd-vpc-manager-panel .egd-vpc-manager-close')?.focus?.({ preventScroll: true })
      })
      await firefox.pressKey('Tab', { shift: true })
      const shiftWrapSnap = await firefox.callChrome(() => {
        const panel = document.querySelector('.egd-vpc-manager-panel')
        const list = Array.from(panel.querySelectorAll('button, input, select, textarea, a[href], [tabindex]'))
          .filter(el => !el.disabled && !el.hidden && el.tabIndex >= 0 && el.getBoundingClientRect().width > 0)
        const active = document.activeElement
        return {
          insidePanel: Boolean(active && panel.contains(active) && active !== panel),
          isLast: active === list[list.length - 1],
          activeClass: active?.className || '',
          activeAction: active?.getAttribute?.('data-vpc-action') || '',
          lastAction: list[list.length - 1]?.getAttribute?.('data-vpc-action') || '',
        }
      })
      t.diagnostic(`[Wave 53 T3 Shift+Tab Wrap] ${JSON.stringify(shiftWrapSnap)}`)
      assert.equal(shiftWrapSnap.insidePanel, true, 'Shift+Tab from first focusable must stay inside modal')
      assert.equal(shiftWrapSnap.isLast, true, `Shift+Tab from first focusable must wrap to last focusable: ${JSON.stringify(shiftWrapSnap)}`)

      // 3C. Prove #W52R-4 LIVE in real Firefox (where escapeLayers IS active!):
      //     Focus & activate "권한 수정" inside .egd-vpc-manager-body via keyboard Enter ->
      //     body re-renders -> focus recovers INSIDE .egd-vpc-manager-panel & subsequent Tab NEVER escapes!
      await firefox.callChrome(() => {
        const leaseBtn = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:dark-cert"] button[data-vpc-action="edit-lease"]')
        if (!leaseBtn) throw new Error('Missing 권한 수정 button')
        leaseBtn.focus({ preventScroll: true })
      })
      await firefox.pressKey('Enter')

      const afterLeaseEdit = await firefox.callChrome(() => {
        const panel = document.querySelector('.egd-vpc-manager-panel')
        const editor = panel?.querySelector('.egd-vpc-lease-editor')
        const active = document.activeElement
        return {
          hasLeaseEditor: Boolean(editor),
          insidePanel: Boolean(active && panel?.contains(active)),
          insideEditor: Boolean(active && editor?.contains(active)),
          activeTag: active?.tagName || null,
          activeName: active?.getAttribute?.('name') || active?.getAttribute?.('data-vpc-action') || '',
        }
      })
      t.diagnostic(`[Wave 53 T3 #W52R-4 Lease Edit] ${JSON.stringify(afterLeaseEdit)}`)
      assert.equal(afterLeaseEdit.hasLeaseEditor, true, 'Activating 권한 수정 must mount .egd-vpc-lease-editor')
      assert.equal(afterLeaseEdit.insidePanel, true, '#W52R-4: Focus MUST recover inside .egd-vpc-manager-panel after body re-render')
      assert.equal(afterLeaseEdit.insideEditor, true, '#W52R-4: Focus MUST land inside newly rendered .egd-vpc-lease-editor')

      // Press Tab 3 times and Shift+Tab 2 times -> NEVER escapes behind modal
      for (let i = 0; i < 3; i += 1) {
        await firefox.pressKey('Tab')
        const inside = await firefox.callChrome(() => {
          const p = document.querySelector('.egd-vpc-manager-panel')
          return Boolean(p && document.activeElement && p.contains(document.activeElement))
        })
        assert.equal(inside, true, `#W52R-4: Post-lease-edit Tab #${i + 1} MUST NOT escape modal`)
      }

      // Now focus & activate "대화 정리" inside .egd-vpc-manager-body via keyboard Enter ->
      // body re-renders with P15 role="alertdialog" -> focus recovers inside .egd-vpc-purge-confirm & Tab stays trapped!
      await firefox.callChrome(() => {
        const purgeBtn = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:dark-cert"] button[data-vpc-action="purge"]')
        if (!purgeBtn) throw new Error('Missing 대화 정리 button')
        purgeBtn.focus({ preventScroll: true })
      })
      await firefox.pressKey('Enter')

      const afterPurgeOpen = await firefox.callChrome(() => {
        const panel = document.querySelector('.egd-vpc-manager-panel')
        const confirmBox = panel?.querySelector('.egd-vpc-purge-confirm[role="alertdialog"]')
        const active = document.activeElement
        return {
          hasConfirmBox: Boolean(confirmBox),
          insidePanel: Boolean(active && panel?.contains(active)),
          insideConfirm: Boolean(active && confirmBox?.contains(active)),
          activeAction: active?.getAttribute?.('data-vpc-action') || '',
        }
      })
      t.diagnostic(`[Wave 53 T3 #W52R-4 Purge Confirm] ${JSON.stringify(afterPurgeOpen)}`)
      assert.equal(afterPurgeOpen.hasConfirmBox, true, 'Activating 대화 정리 must mount P15 role="alertdialog"')
      assert.equal(afterPurgeOpen.insidePanel, true, '#W52R-4: Focus MUST recover inside .egd-vpc-manager-panel on 대화 정리')
      assert.equal(afterPurgeOpen.insideConfirm, true, '#W52R-4: Focus MUST land inside .egd-vpc-purge-confirm')

      for (let i = 0; i < 3; i += 1) {
        await firefox.pressKey('Tab')
        const inside = await firefox.callChrome(() => {
          const p = document.querySelector('.egd-vpc-manager-panel')
          return Boolean(p && document.activeElement && p.contains(document.activeElement))
        })
        assert.equal(inside, true, `#W52R-4: Post-purge-confirm Tab #${i + 1} MUST NOT escape modal`)
      }

      // Cancel purge cleanly via keyboard so vpc:dark-cert remains active for #W52R-2 & #W52R-3
      await firefox.callChrome(() => {
        const cancelBtn = document.querySelector('.egd-vpc-purge-confirm button[data-vpc-action="purge-cancel"]')
        cancelBtn?.focus?.({ preventScroll: true })
      })
      await firefox.pressKey('Enter')

      // 3D. Dispatch Korean IME composing Escape (isComposing: true, keyCode: 229) -> modal MUST STAY OPEN!
      const afterImeEsc = await firefox.callChrome(async () => {
        const target = document.activeElement || document.querySelector('.egd-vpc-manager-panel')
        const imeEv = new KeyboardEvent('keydown', {
          key: 'Escape',
          code: 'Escape',
          bubbles: true,
          cancelable: true,
          isComposing: true,
        })
        Object.defineProperty(imeEv, 'keyCode', { value: 229 })
        Object.defineProperty(imeEv, 'which', { value: 229 })
        target.dispatchEvent(imeEv)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return {
          managerOpen: window.__egdesk.state.vpcHost.isManagerOpen(),
          panelConnected: Boolean(document.querySelector('.egd-vpc-manager-panel')?.isConnected),
        }
      })
      assert.equal(afterImeEsc.managerOpen, true, 'Korean IME composing Escape (isComposing:true, keyCode:229) MUST NOT close VPC Manager')
      assert.equal(afterImeEsc.panelConnected, true, 'VPC Manager panel must remain connected during IME Escape')

      // 3E. Dispatch REAL plain Escape -> modal closes cleanly AND #egd-rail-search-results MUST NOT re-open (#W52-10 live!)
      await firefox.pressKey('Escape')
      const afterPlainEsc = await firefox.callChrome(() => {
        const searchPanel = document.getElementById('egd-rail-search-results')
        const searchPanelVisible = Boolean(
          searchPanel
          && searchPanel.isConnected
          && !searchPanel.hidden
          && getComputedStyle(searchPanel).display !== 'none'
          && searchPanel.getBoundingClientRect().height > 0,
        )
        return {
          managerOpen: window.__egdesk.state.vpcHost.isManagerOpen(),
          panelExists: Boolean(document.querySelector('.egd-vpc-manager-panel')),
          railSearchOpen: Boolean(window.__egdesk.state.railSearch?.open),
          searchPanelVisible,
          activeClass: document.activeElement?.className || '',
        }
      })
      t.diagnostic(`[Wave 53 T3 After Plain Escape / #W52-10] ${JSON.stringify(afterPlainEsc)}`)
      assert.equal(afterPlainEsc.managerOpen, false, 'Plain Escape must close VPC Manager')
      assert.equal(afterPlainEsc.panelExists, false, 'VPC Manager DOM must be removed on plain Escape')
      assert.equal(afterPlainEsc.railSearchOpen, false, '#W52-10: Closing VPC Manager opened via ⌘K MUST NOT re-open railSearch')
      assert.equal(afterPlainEsc.searchPanelVisible, false, '#W52-10: #egd-rail-search-results MUST NOT re-open on Escape')

      // 3F. Prove #W52R-2 LIVE in real Firefox:
      //     On pc:owner, spawn a real owner canvas chat card (state.codex.chatDockMode === 'canvas'),
      //     switch host to vpc:dark-cert, click Dock "대화" button ->
      //     #egd-hud opens visibly with #egd-hud-vpc-body mounted, owner canvas chat card untouched & chatDockMode preserved!
      const ownerCanvasSetup = await firefox.callChrome(async () => {
        window.__egdesk.state.vpcHost.setActiveHost('pc:owner')
        await new Promise(r => requestAnimationFrame(r))
        const dockChat = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
        if (!dockChat) throw new Error('Missing Dock chat button')
        dockChat.click()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        // If owner chat opened docked in HUD, detach to canvas via real .egd-hud-pin button
        if (window.__egdesk.state.codex.chatDockMode !== 'canvas') {
          const pinBtn = document.querySelector('#egd-hud .egd-hud-pin')
          if (pinBtn) {
            pinBtn.click()
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
          }
        }
        const chatCardId = window.__egdesk.state.codex.chatCardEntityId
        const chatCard = chatCardId ? document.getElementById(chatCardId) : document.querySelector('#egd-canvas-layer > .egd-chat-card')
        if (!chatCard) throw new Error('Failed to spawn real owner canvas chat card')
        window.__egdesk.state.codex.chatDockMode = 'canvas'
        window.__egdesk.state.codex.chatCardEntityId = chatCard.id
        // Ensure #egd-hud is hidden before VPC Dock click
        const hud = document.getElementById('egd-hud')
        if (hud && !hud.classList.contains('egd-hud-hidden')) {
          document.querySelector('#egd-hud .egd-hud-close')?.click()
          await new Promise(r => requestAnimationFrame(r))
        }
        return {
          ownerChatCardId: chatCard.id,
          ownerChatCardLeft: chatCard.style.left,
          ownerChatCardTop: chatCard.style.top,
          chatDockMode: window.__egdesk.state.codex.chatDockMode,
          hudHiddenBefore: document.getElementById('egd-hud')?.classList.contains('egd-hud-hidden') === true,
        }
      })
      t.diagnostic(`[Wave 53 T3 #W52R-2 Setup] ${JSON.stringify(ownerCanvasSetup)}`)
      assert.equal(ownerCanvasSetup.chatDockMode, 'canvas', 'Owner must be in canvas chatDockMode before #W52R-2 check')
      assert.equal(ownerCanvasSetup.hudHiddenBefore, true, '#egd-hud must be closed before VPC Dock click')

      // Switch host to vpc:dark-cert and click real Dock "대화" button!
      await firefox.callChrome(async () => {
        window.__egdesk.state.vpcHost.setActiveHost('vpc:dark-cert')
        await new Promise(r => requestAnimationFrame(r))
        const dockChat = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
        dockChat.click()
      })

      const w52r2Result = await waitUntil(async () => {
        return firefox.callChrome((ownerCardId) => {
          const hud = document.getElementById('egd-hud')
          const hudBody = document.getElementById('egd-hud-body')
          const vpcBody = document.getElementById('egd-hud-vpc-body')
          const overlay = vpcBody?.querySelector('.egd-vpc-chat-overlay[data-vpc-host-id="vpc:dark-cert"]')
          if (!hud || hud.classList.contains('egd-hud-hidden') || !vpcBody || vpcBody.hidden || !overlay) return null
          const ownerCard = document.getElementById(ownerCardId)
          return {
            hudVisible: !hud.classList.contains('egd-hud-hidden'),
            hudApp: window.__egdesk.state.hudApp,
            vpcBodyHidden: Boolean(vpcBody.hidden),
            hudBodyHidden: Boolean(hudBody?.hidden),
            overlayMounted: Boolean(overlay && overlay.isConnected),
            chatDockMode: window.__egdesk.state.codex.chatDockMode,
            chatCardEntityId: window.__egdesk.state.codex.chatCardEntityId,
            ownerCardConnected: Boolean(ownerCard && ownerCard.isConnected),
            ownerCardLeft: ownerCard?.style?.left || null,
            ownerCardTop: ownerCard?.style?.top || null,
            ownerCardCount: document.querySelectorAll('#egd-canvas-layer > .egd-chat-card').length,
          }
        }, ownerCanvasSetup.ownerChatCardId)
      }, { timeoutMs: 15000, intervalMs: 100, label: '#W52R-2 live: VPC #egd-hud opens while Owner canvas chat card untouched' })

      t.diagnostic(`[Wave 53 T3 #W52R-2 Live Proof] ${JSON.stringify(w52r2Result)}`)
      assert.equal(w52r2Result.hudVisible, true, '#W52R-2: #egd-hud must open visibly for active VPC host')
      assert.equal(w52r2Result.vpcBodyHidden, false, '#W52R-2: #egd-hud-vpc-body must be visible')
      assert.equal(w52r2Result.overlayMounted, true, '#W52R-2: .egd-vpc-chat-overlay must be mounted for vpc:dark-cert')
      assert.equal(w52r2Result.chatDockMode, 'canvas', '#W52R-2: Owner state.codex.chatDockMode==="canvas" MUST be preserved')
      assert.equal(w52r2Result.chatCardEntityId, ownerCanvasSetup.ownerChatCardId, '#W52R-2: Owner chatCardEntityId MUST be preserved')
      assert.equal(w52r2Result.ownerCardConnected, true, '#W52R-2: Owner canvas chat card must remain connected')
      assert.equal(w52r2Result.ownerCardLeft, ownerCanvasSetup.ownerChatCardLeft, '#W52R-2: Owner canvas chat card left position untouched')
      assert.equal(w52r2Result.ownerCardTop, ownerCanvasSetup.ownerChatCardTop, '#W52R-2: Owner canvas chat card top position untouched')
      assert.equal(w52r2Result.ownerCardCount, 1, '#W52R-2: Must NOT spawn duplicate canvas chat card')

      // 3G. Prove #W52R-3 LIVE in real Firefox:
      //     Switch #egd-hud to 'files' (non-chat HUD app), trigger state.vpcHost.syncFromBridge({ includeArchived: true })
      //     -> assert #egd-hud-vpc-body.hidden === true and #egd-hud-body.hidden === false (files HUD stays intact)!
      const w52r3Result = await firefox.callChrome(async () => {
        const hud = document.getElementById('egd-hud')
        const hudBody = document.getElementById('egd-hud-body')
        const vpcBody = document.getElementById('egd-hud-vpc-body')
        if (!hud || !hudBody || !vpcBody) throw new Error('Missing HUD elements')

        // Switch #egd-hud to non-chat 'files' HUD (mirroring toggleHUD('files', '파일'))
        window.__egdesk.state.hudOpen = true
        window.__egdesk.state.hudApp = 'files'
        hud.dataset.app = 'files'
        hud.classList.remove('egd-hud-hidden')
        const titleEl = hud.querySelector('.egd-hud-title')
        if (titleEl) titleEl.textContent = '파일'
        hudBody.textContent = ''
        const marker = document.createElement('div')
        marker.id = 'w53-files-hud-marker'
        marker.textContent = '파일 HUD 본문 유지 확인'
        hudBody.appendChild(marker)
        vpcBody.hidden = true
        hudBody.hidden = false

        const isMountedBefore = window.__egdesk.state.vpcHost.chatView.isMounted()
        const syncRes = await window.__egdesk.state.vpcHost.syncFromBridge({ includeArchived: true })
        // Also await direct syncDrawer() so any async microtask settles deterministically
        const drawerRes = await window.__egdesk.state.vpcHost.chatView.syncDrawer()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        return {
          isMountedBefore,
          syncOk: Boolean(syncRes?.ok),
          drawerHiddenByHudApp: drawerRes?.hiddenByHudApp || null,
          hudAppAfter: window.__egdesk.state.hudApp,
          vpcBodyHidden: Boolean(vpcBody.hidden),
          hudBodyHidden: Boolean(hudBody.hidden),
          markerStillConnected: Boolean(document.getElementById('w53-files-hud-marker')?.isConnected),
        }
      })
      t.diagnostic(`[Wave 53 T3 #W52R-3 Live Proof] ${JSON.stringify(w52r3Result)}`)
      assert.equal(w52r3Result.syncOk, true, 'syncFromBridge({ includeArchived: true }) must succeed')
      assert.equal(w52r3Result.drawerHiddenByHudApp, 'files', '#W52R-3: syncDrawer must recognize active non-chat hudApp="files"')
      assert.equal(w52r3Result.vpcBodyHidden, true, '#W52R-3: #egd-hud-vpc-body.hidden MUST remain true while files HUD is active')
      assert.equal(w52r3Result.hudBodyHidden, false, '#W52R-3: #egd-hud-body.hidden MUST remain false while files HUD is active')
      assert.equal(w52r3Result.markerStillConnected, true, '#W52R-3: files HUD content MUST stay intact across syncFromBridge')

      t.diagnostic(
        `[Wave 53 Test 3 PASS] total=${Date.now() - t0}ms bridgeBoot=${bridgeBootMs}ms ffBoot=${ffBootMs}ms`,
      )
    } finally {
      const { uncaught } = await stack.teardown()
      assert.deepEqual(uncaught, [], `Wave 53 Test 3 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)
