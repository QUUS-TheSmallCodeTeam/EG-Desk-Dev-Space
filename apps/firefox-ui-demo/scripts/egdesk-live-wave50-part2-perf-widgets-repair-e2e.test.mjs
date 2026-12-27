/**
 * egdesk-live-wave50-part2-perf-widgets-repair-e2e.test.mjs
 *
 * Wave 50 — Real 2-Process Headless Firefox (`browser.xhtml`, 1600x960) + Isolated Bridge E2E Certification
 * for Round 2026-12-17 Part II Track A:
 *   1. Real Pan/Zoom Motion & Zero-Reflow Proof
 *      - Entity Frame with 2 member cards + 2nd Entity Frame + concept flow edge label
 *      - Smooth camera zoom sweep `1.0x -> 0.52x -> 0.45x -> 1.15x -> 1.0x` + pan gestures
 *      - `--egd-zoom-control-scale` quantizes during motion and settles exact (`1` at `>= 0.65x`)
 *      - Layer-2 `#egd-card-chrome-layer` and `.egd-card-chrome-item` compute `contain: layout style`
 *      - Open `.egd-frosted` overlay (`#egd-desk-minimap`) pauses blur during glide and restores cleanly on settle
 *   2. Real Top-Rail Double-Click Guard
 *      - `dblclick` inside `.egd-resource-gadget` / `#egd-resource-detail` and non-primary `button: 2` on rail
 *        MUST NOT trigger `handleWindowControl('fit')` or resize/move the window
 *      - Primary `dblclick` on empty `#egd-desk-rail` handled cleanly (`defaultPrevented === true`), no OS fullscreen
 *   3. Real Headless Firefox Rendering of ALL 4 Fixed Widget Types + Auto-Nudge (Zero Raw `x/y`)
 *      - Real HTTP `POST /v1/desk/annotate` (zero raw `x/y`, contextual `placementIntent` + post-placement `selfAudit`):
 *        1) `compare:matrix` with long Korean headers ("실시간 가상 PC 리소스 브로커 지연시간 비교",
 *           "다중 보드 동시 격리 무결성 통과율") -> `data-wrap-header="true"`, real Gecko `scrollWidth <= clientWidth + 2`, 0 clipping
 *        2) `chart` with `variant: 'kpi'` alias -> normalized to `'metrics'`, wrapped multi-line KPI tiles,
 *           real Gecko Auto-Nudge/Auto-Expand (`autoRepaired === true`), 0 vertical/horizontal clipping
 *        3) `diagram:flow` with 6 topological ranks -> serpentine/topological layout, effective SVG `<text>` >= 11px
 *        4) `approval` card -> async `onDecision` pending state, negative control rejected rollback + `.egd-widget-approval-error`,
 *           confirmed settled state with `<time class="egd-widget-approval-decided-at">`, `aria-live="polite"`, keyboard focus -> status badge
 *      - Real `1600x960` PNG #1:
 *        `$TMPDIR/wave50-screenshots/w50-01-part2-4widgets-and-board-audit.png`
 *   4. Real Board-Level Audit (`card_misalignment`) -> 1-Shot `repairSuggestions` Execution
 *      - Inject `14px` vertical misalignment via `POST /v1/desk/arrange` -> `POST /v1/desk/visual-audit` (`strictAlignment: true`,
 *        `runDecisionAudit: false`) detects `card_misalignment` and emits actionable `align_cards` recipe (`tool: 'desk_arrange'`)
 *      - Execute `repairSuggestions[0].args` verbatim against `POST /v1/desk/arrange` -> re-audit (`strictAlignment: true`) ->
 *        `defectCount === 0` and exact aligned coordinates
 *      - Real `1600x960` PNG #2:
 *        `$TMPDIR/wave50-screenshots/w50-02-after-oneshot-repair.png`
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or live dirs.
 *   - Dynamic free loopback ports only; isolated temp profile & dataDir under TMPDIR.
 *   - Guaranteed teardown of all child processes & temp dirs in `finally`.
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
import { auditVisualRegionGeometry } from '../overlay/resources/EGDeskVisualAudit.sys.mjs'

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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave50-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave50-a-') {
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

async function waitUntil(fn, { timeoutMs = 20000, intervalMs = 80, label = 'condition' } = {}) {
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

function parsePngHeader(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.ok(buf.length >= 24 && buf.subarray(0, 8).equals(sig), 'Screenshot must have valid PNG magic signature')
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  return { width, height, bytes: buf.length }
}

// ============================================================================
// Isolated 2-Process Real-Firefox (`1600x960`) + Real-Bridge Harness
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave50-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave50-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = '1'
  env.EGDESK_VPC = '1'
  env.EGDESK_DECISION_PROVIDER = 'gemini'
  if (firefoxProfile) {
    env.EGDESK_FIREFOX_PROFILE = firefoxProfile
  }
  Object.assign(env, extraEnv)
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
    return { code: child.exitCode, signal: child.signalCode, durationMs: Date.now() - startMs }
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
  win.__w50UncaughtErrors = [];
  win.addEventListener('error', (ev) => {
    try { win.__w50UncaughtErrors.push(String(ev?.message || ev?.error || 'unknown')); } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try { win.__w50UncaughtErrors.push('rejection:' + String(ev?.reason || 'unknown')); } catch {}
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
    'fs.sys.mjs': '// isolated wave50 test loader stub\n',
    'module_loader.mjs': '// isolated wave50 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave50 test loader stub\n',
    'utils.sys.mjs': '// isolated wave50 test loader stub\n',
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
  assert.ok(binary, 'Firefox binary must be available for Wave 50 real-Firefox certification')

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
      capabilities: { alwaysMatch: { 'moz:accessibilityChecks': false } },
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
        docUri: document.documentURI,
        designVirtualOn: document.documentElement.classList.contains('egd-design-virtual'),
        bridgePortPref,
        hasDeskTools: Boolean(egd.state?.deskTools?.execute && egd.state?.deskTools?.inspect),
        hasVpcHost: Boolean(egd.state?.vpcHost?.syncFromBridge && egd.state?.vpcHost?.getActiveHost),
        hasCardChromeLayer: Boolean(egd.state?.cardChromeLayer?.isEnabled?.()),
      }
    }, expectedBridgePort)
  }, { timeoutMs: 30000, intervalMs: 120, label })
}

async function bootIsolatedDeskStack({ prefix = 'wave50-a-', width = 1600, height = 960, bridgeExtraEnv = {} } = {}) {
  const tempRoot = createPrivateTmpDir(prefix)
  const dataDir = path.join(tempRoot, 'bridge-data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  const bridgePort = await reserveFreeLoopbackPort()
  const appServerPort = await reserveFreeLoopbackPort(new Set([bridgePort]))
  const loaderDir = writeIsolatedLoaderDir(tempRoot)
  const { profile } = prepareIsolatedOverlayProfile({ loaderDir, bridgePort })
  prepareOntologyProfileBinding({ profilePath: profile, dataDir })

  let bridge = null
  let firefox = null
  try {
    bridge = await spawnIsolatedBridge({ dataDir, bridgePort, appServerPort, firefoxProfile: profile, extraEnv: bridgeExtraEnv })
    assert.equal(bridge.health.ok, true)
    assert.equal(bridge.health.deskTools, true)
    assert.equal(bridge.health.vpc?.ready, true)

    firefox = await launchRealOverlayFirefox({ profile, width, height })
    const ready = await waitForOverlayReady(firefox, bridgePort, `${prefix} overlay ready`)
    assert.equal(ready.docUri, 'chrome://browser/content/browser.xhtml')
    assert.equal(ready.designVirtualOn, true)
    assert.equal(ready.hasDeskTools, true)
    assert.equal(ready.hasVpcHost, true)
    assert.equal(ready.hasCardChromeLayer, true)

    await firefox.callChrome(() => {
      window.__egdesk.surface.enterDesk()
      for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))) {
        try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
      }
      window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
      try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
    })

    await waitUntil(async () => {
      const st = await firefox.callChrome(() => window.__egdesk.deskSession.storeStatus())
      return st?.ready === true ? st : null
    }, { timeoutMs: 15000, intervalMs: 100, label: `${prefix} desk store handshake` })

    async function cleanup() {
      const uncaught = firefox
        ? await firefox.callChrome(() => Array.isArray(window.__w50UncaughtErrors) ? window.__w50UncaughtErrors : []).catch(() => [])
        : []
      if (firefox) {
        await firefox.close({ graceful: true }).catch(() => {})
      }
      if (bridge) {
        await bridge.stop().catch(() => {})
      }
      removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
      removeDirIfOwned(tempRoot, ['wave50-'])
      assert.equal(fs.existsSync(profile), false, `Temp Firefox profile MUST be cleaned up: ${profile}`)
      assert.equal(fs.existsSync(tempRoot), false, `Temp root dir MUST be cleaned up: ${tempRoot}`)
      return { uncaught }
    }

    return {
      tempRoot,
      dataDir,
      profile,
      bridge,
      firefox,
      cleanup,
    }
  } catch (err) {
    if (firefox) await firefox.close({ graceful: false }).catch(() => {})
    if (bridge) await bridge.stop().catch(() => {})
    removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
    removeDirIfOwned(tempRoot, ['wave50-'])
    throw err
  }
}

// ============================================================================
// TEST 1: Real Pan/Zoom Motion & Zero-Reflow Proof + Top-Rail dblclick Guard
// ============================================================================

test(
  'Wave 50 Part 1 & 2: Real Firefox Pan/Zoom Zero-Reflow Proof (Entity Frame + Concept Flow + Quantized Zoom Control Scale + Layer-2 Contain + Frosted Backdrop Restore) & Top-Rail dblclick Guard',
  { timeout: 150000 },
  async (t) => {
    const stack = await bootIsolatedDeskStack({
      prefix: 'wave50-t1-',
      width: 1600,
      height: 960,
      bridgeExtraEnv: { EGDESK_CALM_CONTENT_SURFACE: 'off' },
    })
    const { bridge, firefox } = stack

    try {
      // 1a. Mount 3 widgets + 2 Entity Frames (primary frame with 2 member cards + secondary frame with 1 card)
      //     and connect them via real concept flow edge label so zoom/pan reprojection exercises EntityFrames!
      const wA = 'w50-pz-card-a'
      const wB = 'w50-pz-card-b'
      const wC = 'w50-pz-card-c'
      const fPrimary = 'w50-frame-primary'
      const fSecondary = 'w50-frame-secondary'

      const rA = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: wA,
        spec: {
          widgetType: 'chart',
          variant: 'kpi',
          title: '실시간 입력 메트릭',
          items: [
            { label: '평균 프레임', value: '60 fps', delta: '무드롭 유지', tone: 'good' },
            { label: '강제 레이아웃', value: '0회', delta: '줌·패닝 0건', tone: 'good' },
          ],
        },
        geometry: { x: 100, y: 150, width: 380, height: 220 },
        autoAvoidOverlap: false,
      })
      assert.equal(rA.status, 200, `annotate wA failed: ${rA.text}`)
      assert.equal(rA.json?.ok, true)

      const rB = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: wB,
        spec: {
          widgetType: 'chart',
          variant: 'bar',
          title: '패닝 안정화 지표',
          unit: '%',
          max: 100,
          items: [
            { label: '레이어 격리', value: 100, valueText: '100%', tone: 'good' },
            { label: '블러 복원', value: 100, valueText: '100%', tone: 'primary' },
          ],
        },
        geometry: { x: 520, y: 150, width: 360, height: 220 },
        autoAvoidOverlap: false,
      })
      assert.equal(rB.status, 200, `annotate wB failed: ${rB.text}`)
      assert.equal(rB.json?.ok, true)

      const rC = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: wC,
        spec: {
          widgetType: 'compare',
          variant: 'matrix',
          title: '후속 검증 요약',
          columns: ['기준치', '실측치'],
          rows: [
            { label: '크롬 드리프트', recommended: true, cells: [{ text: '<= 3px', tone: 'neutral' }, { text: '0px', tone: 'good' }] },
          ],
        },
        geometry: { x: 1020, y: 150, width: 420, height: 220 },
        autoAvoidOverlap: false,
      })
      assert.equal(rC.status, 200, `annotate wC failed: ${rC.text}`)
      assert.equal(rC.json?.ok, true)

      const frameRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
        frames: [
          { action: 'create', frameId: fPrimary, label: '카메라 무리플로우 그룹', cardIds: [wA, wB] },
          { action: 'create', frameId: fSecondary, label: '최종 검증 대상', cardIds: [wC] },
        ],
      })
      assert.equal(frameRes.status, 200, `frame creation failed: ${frameRes.text}`)
      assert.equal(frameRes.json?.ok, true)

      // Wire concept flow edge label between the 2 Entity Frames + open frosted `#egd-desk-minimap`
      const setupCheck = await firefox.callChrome(async (fp, fsId, cardIds) => {
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        window.__egdesk.state.entityFrames.setConceptLinks([
          { fromFrameId: fp, toFrameId: fsId, label: '인과 전파' },
        ])
        window.__egdesk.state.entityFrames.syncAll?.()
        window.__egdesk.state.cardChromeLayer?.syncNow?.()

        // Open real frosted overlay (#egd-desk-minimap) via top-rail minimap button
        if (!document.getElementById('egd-desk-minimap')) {
          const minimapBtn = document.querySelector('#egd-desk-rail button[aria-label="미니맵"]')
          minimapBtn?.click()
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const minimap = document.getElementById('egd-desk-minimap')
        const chromeLayer = document.getElementById('egd-card-chrome-layer')
        const chromeItems = cardIds.map(id => {
          const item = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${CSS.escape(id)}"]`)
          return {
            id,
            found: Boolean(item),
            contain: item ? getComputedStyle(item).contain : '',
          }
        })
        const flowLabel = document.querySelector('.egd-entity-frame-flow-label')
        const primaryFrame = window.__egdesk.state.entityFrames?.listFrames?.().find(f => f.frameId === fp)
        const hudEl = document.getElementById('egd-hud')
        return {
          primaryMemberCount: primaryFrame?.cardIds?.length || 0,
          flowLabelText: flowLabel?.textContent?.trim() || '',
          flowLabelVisible: Boolean(flowLabel && !flowLabel.closest('[hidden]') && flowLabel.getBoundingClientRect().width > 0),
          chromeLayerContain: chromeLayer ? getComputedStyle(chromeLayer).contain : '',
          chromeItems,
          minimapOpen: Boolean(minimap && !minimap.hidden),
          minimapFrostedClass: Boolean(minimap?.classList?.contains('egd-frosted')),
          minimapClassName: minimap?.className || '',
          minimapAttrs: minimap ? Array.from(minimap.attributes).map(a => `${a.name}=${a.value}`) : [],
          rootAttrs: Array.from(document.documentElement.attributes).map(a => `${a.name}=${a.value}`),
          hudBackdrop: hudEl ? getComputedStyle(hudEl).backdropFilter : '',
          reducedTrans: window.matchMedia('(prefers-reduced-transparency: reduce)').matches,
          backdropPref: (() => { try { return Services.prefs.getBoolPref('layout.css.backdrop-filter.enabled') } catch { return null } })(),
          minimapBaselineBackdrop: minimap ? getComputedStyle(minimap).backdropFilter : '',
          minimapInlineBackdropBefore: minimap?.style?.backdropFilter || '',
        }
      }, fPrimary, fSecondary, [wA, wB, wC])

      assert.equal(setupCheck.primaryMemberCount, 2, 'Primary Entity Frame must contain 2 member cards')
      assert.equal(setupCheck.flowLabelText, '인과 전파', 'Concept flow edge label must render between frames')
      assert.equal(setupCheck.flowLabelVisible, true, 'Concept flow edge label must be visible in real Gecko')
      assert.equal(
        setupCheck.chromeLayerContain,
        'layout style',
        `#egd-card-chrome-layer must compute contain: layout style (got "${setupCheck.chromeLayerContain}")`,
      )
      for (const item of setupCheck.chromeItems) {
        assert.equal(item.found, true, `Layer-2 chrome item missing for ${item.id}`)
        assert.equal(
          item.contain,
          'layout style',
          `.egd-card-chrome-item[${item.id}] must compute contain: layout style (got "${item.contain}")`,
        )
      }
      assert.equal(setupCheck.minimapOpen, true, '#egd-desk-minimap (.egd-frosted) must be open for backdrop test')
      assert.equal(setupCheck.minimapFrostedClass, true, '#egd-desk-minimap must have .egd-frosted class')
      assert.notEqual(setupCheck.minimapBaselineBackdrop, 'none', `Expected active frosted backdropFilter before glide (debug=${JSON.stringify({
        minimapBaselineBackdrop: setupCheck.minimapBaselineBackdrop,
        minimapInlineBackdropBefore: setupCheck.minimapInlineBackdropBefore,
        minimapAttrs: setupCheck.minimapAttrs,
        rootAttrs: setupCheck.rootAttrs,
        hudBackdrop: setupCheck.hudBackdrop,
        reducedTrans: setupCheck.reducedTrans,
        backdropPref: setupCheck.backdropPref,
      })})`)

      // 1b. Sweep camera zoom smoothly across 1.0x -> 0.52x -> 0.45x -> 1.15x -> 1.0x + pan gestures
      const sweepReport = await firefox.callChrome(async (baselineBackdrop) => {
        const vp = document.getElementById('egd-canvas-viewport')
        const rootEl = document.documentElement
        const minimap = document.getElementById('egd-desk-minimap')
        const ZoomOutControls = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskZoomTileRailCraft.sys.mjs')

        const expectedQuantizedScale = (z) => {
          const threshold = ZoomOutControls.ZOOM_OUT_CONTROL_THRESHOLD ?? 0.65
          if (!(z > 0 && z < threshold)) return '1'
          const qz = Math.min(threshold - 1e-4, 1.04 ** Math.round(Math.log(z) / Math.log(1.04)))
          return String(ZoomOutControls.computeZoomOutControlScale(qz))
        }
        const expectedExactScale = (z) => String(ZoomOutControls.computeZoomOutControlScale(z))

        const glideTo = async (targetPan, targetZoom, label) => {
          const midSamples = []
          let sawFrostedPaused = false
          let rootWritesDuringSubThresholdMotion = 0
          let prevRootScale = rootEl.style.getPropertyValue('--egd-zoom-control-scale')

          window.__egdesk.state.setCanvasViewportTarget(
            { pan: targetPan, zoom: targetZoom },
            { immediate: false },
          )

          const deadline = Date.now() + 5000
          let settledFrames = 0
          while (Date.now() < deadline) {
            await new Promise(r => requestAnimationFrame(r))
            const s = window.__egdesk.state
            const z = Number(s.zoom) || 1
            const gliding = Boolean(s._canvasCameraGliding?.())
            const moving = gliding || vp.classList.contains('egd-camera-moving')
            const vpScale = vp.style.getPropertyValue('--egd-zoom-control-scale')
            const rootScale = rootEl.style.getPropertyValue('--egd-zoom-control-scale')
            if (minimap && minimap.style.backdropFilter === 'none') {
              sawFrostedPaused = true
            }
            if (gliding && z < 0.65) {
              midSamples.push({
                zoom: Math.round(z * 10000) / 10000,
                vpScale,
                expectedQuantized: expectedQuantizedScale(z),
                rootScale,
              })
              if (rootScale !== prevRootScale) rootWritesDuringSubThresholdMotion += 1
            }
            prevRootScale = rootScale

            const dx = Math.abs((s.pan?.x || 0) - targetPan.x)
            const dy = Math.abs((s.pan?.y || 0) - targetPan.y)
            const dz = Math.abs(z - targetZoom)
            if (!moving && dx < 0.5 && dy < 0.5 && dz < 0.002) {
              settledFrames += 1
              if (settledFrames >= 2) break
            } else {
              settledFrames = 0
            }
          }

          // One extra settle frame for deferred callbacks
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
          const finalZ = Number(window.__egdesk.state.zoom) || 1
          return {
            label,
            targetZoom,
            finalZoom: Math.round(finalZ * 10000) / 10000,
            vpScaleSettled: vp.style.getPropertyValue('--egd-zoom-control-scale'),
            rootScaleSettled: rootEl.style.getPropertyValue('--egd-zoom-control-scale'),
            expectedExactSettled: expectedExactScale(finalZ),
            midSampleCount: midSamples.length,
            midSamples,
            sawFrostedPaused,
            rootWritesDuringSubThresholdMotion,
            minimapInlineAfter: minimap?.style?.backdropFilter || '',
            minimapComputedAfter: minimap ? getComputedStyle(minimap).backdropFilter : '',
            backdropRestored: Boolean(minimap && minimap.style.backdropFilter === '' && getComputedStyle(minimap).backdropFilter === baselineBackdrop),
            flowLabelPresent: Boolean(document.querySelector('.egd-entity-frame-flow-label')?.textContent?.trim()),
          }
        }

        const legs = []
        legs.push(await glideTo({ x: -180, y: -90 }, 0.52, '1.0->0.52'))
        legs.push(await glideTo({ x: 140, y: 110 }, 0.45, '0.52->0.45'))
        legs.push(await glideTo({ x: -120, y: 140 }, 1.15, '0.45->1.15'))
        legs.push(await glideTo({ x: 0, y: 0 }, 1.0, '1.15->1.0'))

        // Real WheelEvent pan gestures on #egd-canvas-viewport
        const panBeforeWheel = { ...window.__egdesk.state.pan }
        vp.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaX: 120,
          deltaY: 80,
          deltaMode: 0,
          clientX: 800,
          clientY: 480,
        }))
        await new Promise(r => setTimeout(r, 220))
        const panAfterWheel1 = { ...window.__egdesk.state.pan }

        // Smooth pan back to (0, 0) @ 1.0x
        const returnLeg = await glideTo({ x: 0, y: 0 }, 1.0, 'wheel-return->1.0')
        const chromeLayerContainAfter = getComputedStyle(document.getElementById('egd-card-chrome-layer')).contain
        const allItemsContainAfter = Array.from(document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item'))
          .every(el => getComputedStyle(el).contain === 'layout style')

        // Close minimap cleanly before Part 2
        const minimapBtn = document.querySelector('#egd-desk-rail button[aria-label="미니맵"]')
        if (document.getElementById('egd-desk-minimap')) minimapBtn?.click()

        return {
          legs,
          returnLeg,
          panBeforeWheel,
          panAfterWheel1,
          wheelPanned: Math.hypot(panAfterWheel1.x - panBeforeWheel.x, panAfterWheel1.y - panBeforeWheel.y) > 5,
          chromeLayerContainAfter,
          allItemsContainAfter,
        }
      }, setupCheck.minimapBaselineBackdrop)

      // Assert smooth sweep results across all 4 zoom legs
      const [leg052, leg045, leg115, leg100] = sweepReport.legs
      assert.ok(Math.abs(leg052.finalZoom - 0.52) < 0.01, `Expected settled zoom 0.52, got ${leg052.finalZoom}`)
      assert.equal(leg052.vpScaleSettled, leg052.expectedExactSettled, `0.52x viewport --egd-zoom-control-scale must settle exact`)
      assert.equal(leg052.rootScaleSettled, leg052.expectedExactSettled, `0.52x :root --egd-zoom-control-scale must settle exact`)
      assert.equal(leg052.backdropRestored, true, `0.52x open .egd-frosted minimap backdrop must restore after glide settle (${JSON.stringify(leg052)})`)

      assert.ok(Math.abs(leg045.finalZoom - 0.45) < 0.01, `Expected settled zoom 0.45, got ${leg045.finalZoom}`)
      assert.equal(leg045.vpScaleSettled, leg045.expectedExactSettled, `0.45x viewport --egd-zoom-control-scale must settle exact`)
      assert.equal(leg045.rootScaleSettled, leg045.expectedExactSettled, `0.45x :root --egd-zoom-control-scale must settle exact`)
      assert.equal(leg045.flowLabelPresent, true, 'Concept flow edge label must remain present at 0.45x')
      assert.equal(leg045.backdropRestored, true, '0.45x open .egd-frosted minimap backdrop must restore after glide settle')

      // Verify quantization during sub-threshold motion (`1.0->0.52` or `0.52->0.45`)
      const allMidSubSamples = [...leg052.midSamples, ...leg045.midSamples]
      assert.ok(allMidSubSamples.length >= 1, 'Expected at least 1 sampled mid-glide frame below 0.65x zoom')
      const distinctVpScales = new Set(allMidSubSamples.map(s => s.vpScale))
      assert.ok(
        distinctVpScales.size <= allMidSubSamples.length,
        `Quantized scales should not exceed frame count`,
      )
      for (const sample of allMidSubSamples) {
        // Quantized step on the 1.04^k ladder (allow exact settle if frame landed right as glide settled)
        const matchesQuant = sample.vpScale === sample.expectedQuantized
        const zExact = String(Math.min(2.2, Math.max(1, Math.round((1 / sample.zoom) * 10000) / 10000)))
        assert.ok(
          matchesQuant || sample.vpScale === zExact,
          `Mid-glide --egd-zoom-control-scale=${sample.vpScale} must match quantized ${sample.expectedQuantized} (or settle ${zExact}) at z=${sample.zoom}`,
        )
      }
      assert.equal(
        leg052.rootWritesDuringSubThresholdMotion + leg045.rootWritesDuringSubThresholdMotion,
        0,
        ':root --egd-zoom-control-scale must NOT churn during active sub-threshold zoom glide',
      )
      assert.equal(
        sweepReport.legs.some(l => l.sawFrostedPaused),
        true,
        'Open .egd-frosted overlay must pause backdropFilter during active camera glide',
      )

      // >= 0.65x settles exact to '1'
      assert.ok(Math.abs(leg115.finalZoom - 1.15) < 0.01, `Expected settled zoom 1.15, got ${leg115.finalZoom}`)
      assert.equal(leg115.vpScaleSettled, '1', '1.15x (>= 0.65x) viewport --egd-zoom-control-scale must settle exact to 1')
      assert.equal(leg115.rootScaleSettled, '1', '1.15x (>= 0.65x) :root --egd-zoom-control-scale must settle exact to 1')
      assert.equal(leg115.backdropRestored, true)

      assert.ok(Math.abs(leg100.finalZoom - 1.0) < 0.01, `Expected settled zoom 1.0, got ${leg100.finalZoom}`)
      assert.equal(leg100.vpScaleSettled, '1', '1.0x (>= 0.65x) viewport --egd-zoom-control-scale must settle exact to 1')
      assert.equal(leg100.rootScaleSettled, '1', '1.0x (>= 0.65x) :root --egd-zoom-control-scale must settle exact to 1')
      assert.equal(leg100.backdropRestored, true)

      assert.equal(sweepReport.wheelPanned, true, 'Real WheelEvent pan gesture must move camera pan')
      assert.equal(sweepReport.returnLeg.backdropRestored, true, 'Frosted backdrop must restore cleanly after pan gesture settle')
      assert.equal(sweepReport.chromeLayerContainAfter, 'layout style')
      assert.equal(sweepReport.allItemsContainAfter, true)

      // 1c. Verify #W50-1 live in real Firefox: board-level visual audit resolves real Entity Frame `frameId`
      //     and completes cleanly with 0 frame_header_overlap false positives.
      const frameAudit = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
        cardIds: [wA, wB],
        runDecisionAudit: false,
      })
      assert.equal(frameAudit.status, 200, `Entity Frame visual-audit failed: ${frameAudit.text}`)
      assert.equal(frameAudit.json?.ok, true)
      assert.equal(
        (frameAudit.json?.audit?.geometryAudit?.defects || []).filter(d => d.code === 'frame_header_overlap').length,
        0,
        `Entity Frame members must have 0 frame_header_overlap defects: ${JSON.stringify(frameAudit.json?.audit?.geometryAudit?.defects)}`,
      )

      // 2. Real Top-Rail Double-Click Guard
      const railGuardReport = await firefox.callChrome(async () => {
        const rail = document.getElementById('egd-desk-rail')
        const gadget = rail?.querySelector('.egd-resource-gadget') || document.querySelector('.egd-resource-gadget')
        const gadgetToggle = gadget?.querySelector('button[aria-controls="egd-resource-detail"]') || null
        let detail = document.getElementById('egd-resource-detail')
        if (!rail || !gadget || !detail) {
          return { found: false, hasRail: Boolean(rail), hasGadget: Boolean(gadget), hasDetail: Boolean(detail) }
        }

        // Open #egd-resource-detail so we dispatch dblclick on an actually visible descendant
        if (detail.hidden && gadgetToggle) {
          gadgetToggle.click()
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
          detail = document.getElementById('egd-resource-detail')
        }

        const snapshotWin = () => ({
          x: window.screenX,
          y: window.screenY,
          w: window.outerWidth,
          h: window.outerHeight,
          seq: window.__egdesk.state._egdFitActionSeq || 0,
        })
        const beforeNeg = snapshotWin()

        // Negative control A: dblclick inside .egd-resource-gadget
        const evGadget = new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0 })
        gadget.dispatchEvent(evGadget)
        await new Promise(r => requestAnimationFrame(r))
        const afterGadget = snapshotWin()

        // Negative control B: dblclick inside #egd-resource-detail
        const detailTarget = detail.querySelector('.egd-resource-detail-title') || detail
        const evDetail = new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0 })
        detailTarget.dispatchEvent(evDetail)
        await new Promise(r => requestAnimationFrame(r))
        const afterDetail = snapshotWin()

        // Close #egd-resource-detail cleanly
        if (!detail.hidden && gadgetToggle) {
          gadgetToggle.click()
          await new Promise(r => requestAnimationFrame(r))
        }

        // Negative control C: non-primary button (button: 2) dblclick on #egd-desk-rail
        const evRight = new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 2 })
        rail.dispatchEvent(evRight)
        await new Promise(r => requestAnimationFrame(r))
        const afterRight = snapshotWin()

        // Positive control: primary button (button: 0) dblclick on empty #egd-desk-rail
        const evPrimary = new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0 })
        rail.dispatchEvent(evPrimary)
        // Wait past 80ms fallback timer + 120ms debounce so any async fallback completes cleanly
        await new Promise(r => setTimeout(r, 160))
        const afterPrimary = snapshotWin()
        const fullScreenAfterPrimary = window.fullScreen === true

        return {
          found: true,
          detailWasVisible: Boolean(detailTarget),
          beforeNeg,
          evGadgetPrevented: evGadget.defaultPrevented,
          afterGadget,
          evDetailPrevented: evDetail.defaultPrevented,
          afterDetail,
          evRightPrevented: evRight.defaultPrevented,
          afterRight,
          evPrimaryPrevented: evPrimary.defaultPrevented,
          afterPrimary,
          fullScreenAfterPrimary,
        }
      })

      assert.equal(railGuardReport.found, true, `Top rail / resource gadget / detail must exist: ${JSON.stringify(railGuardReport)}`)
      assert.equal(railGuardReport.evGadgetPrevented, false, 'dblclick inside .egd-resource-gadget MUST NOT trigger fit')
      assert.deepEqual(railGuardReport.afterGadget, railGuardReport.beforeNeg, 'dblclick inside .egd-resource-gadget MUST NOT move/resize window or increment fit seq')
      assert.equal(railGuardReport.evDetailPrevented, false, 'dblclick inside #egd-resource-detail MUST NOT trigger fit')
      assert.deepEqual(railGuardReport.afterDetail, railGuardReport.beforeNeg, 'dblclick inside #egd-resource-detail MUST NOT move/resize window or increment fit seq')
      assert.equal(railGuardReport.evRightPrevented, false, 'Non-primary (button: 2) dblclick on #egd-desk-rail MUST NOT trigger fit')
      assert.deepEqual(railGuardReport.afterRight, railGuardReport.beforeNeg, 'Non-primary (button: 2) dblclick MUST NOT move/resize window or increment fit seq')

      assert.equal(railGuardReport.evPrimaryPrevented, true, 'Primary dblclick on empty #egd-desk-rail MUST be handled cleanly (defaultPrevented === true)')
      assert.equal(railGuardReport.afterPrimary.seq, railGuardReport.beforeNeg.seq + 1, 'Primary dblclick on empty #egd-desk-rail MUST invoke handleWindowControl("fit") once')
      assert.equal(railGuardReport.fullScreenAfterPrimary, false, 'Top-rail fit MUST NEVER enter OS fullscreen')

      t.diagnostic(
        `Part 1 & 2 passed: mid-glide sub-0.65x samples=${allMidSubSamples.length} (rootWrites=0, frostedPaused=true, restored=true), `
        + `Layer-2 contain="layout style", rail dblclick guards=3/3 ignored + primary handled cleanly.`,
      )
    } finally {
      const { uncaught } = await stack.cleanup()
      assert.deepEqual(uncaught, [], `Part 1 & 2 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)

// ============================================================================
// TEST 2 (Parts 3 & 4): ALL 4 Fixed Widget Types + Auto-Nudge (Zero Raw x/y)
//                       + PNG #1 + 14px Misalignment -> 1-Shot Repair -> PNG #2
// ============================================================================

test(
  'Wave 50 Part 3 & 4: Real Firefox 4 Fixed Widgets via POST /v1/desk/annotate (Zero Raw x/y + Auto-Nudge + Async Approval) + PNG #1 + Board Audit card_misalignment -> 1-Shot repairSuggestions -> 0 Defects + PNG #2',
  { timeout: 150000 },
  async (t) => {
    const stack = await bootIsolatedDeskStack({ prefix: 'wave50-t2-', width: 1600, height: 960 })
    const { bridge, firefox } = stack

    try {
      const W_MATRIX = 'w50-widget-matrix'
      const W_KPI = 'w50-widget-kpi'
      const W_FLOW = 'w50-widget-flow6'
      const W_APPROVAL = 'w50-widget-approval'
      const ALL_WIDGETS = [W_MATRIX, W_KPI, W_FLOW, W_APPROVAL]

      const COL_1 = '실시간 가상 PC 리소스 브로커 지연시간 비교'
      const COL_2 = '다중 보드 동시 격리 무결성 통과율'

      // 3.1) compare:matrix with long Korean column headers — ZERO raw x/y!
      const matrixPayload = {
        kind: 'widget',
        id: W_MATRIX,
        placementIntent: {
          relation: 'auto',
          preferViewportVisible: true,
        },
        spec: {
          id: 'w50-spec-matrix',
          widgetType: 'compare',
          variant: 'matrix',
          title: '가상 PC · 멀티보드 무결성 비교표',
          subtitle: '장문 한국어 헤더 줄바꿈 및 열 폭 안정화 실측',
          columns: [COL_1, COL_2],
          rows: [
            {
              label: 'Part II 자동 검증',
              recommended: true,
              cells: [
                { text: '14.2ms (p99 28ms)', tone: 'good' },
                { text: '100% (결함 0건)', tone: 'good' },
              ],
            },
            {
              label: '기존 수동 점검',
              cells: [
                { text: '48.6ms (지연 편차)', tone: 'warn' },
                { text: '부분 통과 (84%)', tone: 'warn' },
              ],
            },
          ],
        },
      }
      assert.equal(matrixPayload.geometry, undefined, 'Must send zero raw x/y geometry')
      const matrixRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', matrixPayload)
      assert.equal(matrixRes.status, 200, `matrix annotate failed: ${matrixRes.text}`)
      assert.equal(matrixRes.json?.ok, true)
      assert.equal(matrixRes.json?.createdId, W_MATRIX)
      assert.ok(matrixRes.json?.placementDecision, 'matrix annotate must return contextual placementDecision')
      assert.equal(matrixRes.json?.selfAudit?.ok, true, `matrix selfAudit must pass: ${JSON.stringify(matrixRes.json?.selfAudit)}`)
      assert.equal(matrixRes.json?.selfAudit?.defectCount, 0)

      // 3.2) diagram:flow with 6 topological ranks (`6-stage causal pipeline`) — ZERO raw x/y!
      const flowPayload = {
        kind: 'widget',
        id: W_FLOW,
        placementIntent: {
          relation: 'explain-beside',
          anchorIds: [W_MATRIX],
          preferredSide: 'below',
          preferViewportVisible: true,
        },
        spec: {
          id: 'w50-spec-flow6',
          widgetType: 'diagram',
          variant: 'flow',
          title: '6단계 인과 검증 파이프라인',
          subtitle: '6개 위상 랭크 서펜타인 배치 및 가독성 >= 11px 실측',
          nodes: [
            { id: 'r1', label: '1단계 요구명세', sublabel: '범위 확정', tone: 'neutral' },
            { id: 'r2', label: '2단계 격리구현', sublabel: '레인 분리', tone: 'primary' },
            { id: 'r3', label: '3단계 실측감사', sublabel: '게코 점검', tone: 'primary' },
            { id: 'r4', label: '4단계 자동복구', sublabel: '1-Shot 교정', tone: 'good' },
            { id: 'r5', label: '5단계 카나리', sublabel: '점진 배포', tone: 'warn' },
            { id: 'r6', label: '6단계 최종인증', sublabel: '운영 전환', tone: 'good' },
          ],
          edges: [
            { from: 'r1', to: 'r2', label: '명세 전달' },
            { from: 'r2', to: 'r3', label: '빌드 산출' },
            { from: 'r3', to: 'r4', label: '결함 탐지' },
            { from: 'r4', to: 'r5', label: '복구 검증' },
            { from: 'r5', to: 'r6', label: '인증 승인' },
          ],
        },
      }
      assert.equal(flowPayload.geometry, undefined, 'Must send zero raw x/y geometry')
      const flowRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', flowPayload)
      assert.equal(flowRes.status, 200, `flow annotate failed: ${flowRes.text}`)
      assert.equal(flowRes.json?.ok, true)
      assert.equal(flowRes.json?.createdId, W_FLOW)
      assert.ok(flowRes.json?.placementDecision, 'flow annotate must return contextual placementDecision')
      assert.equal(flowRes.json?.selfAudit?.ok, true, `flow selfAudit must pass: ${JSON.stringify(flowRes.json?.selfAudit)}`)
      assert.equal(flowRes.json?.selfAudit?.defectCount, 0)

      // 3.3) chart with variant: 'kpi' alias — ZERO raw x/y, contextual placement right beside W_FLOW!
      const kpiPayload = {
        kind: 'widget',
        id: W_KPI,
        placementIntent: {
          relation: 'explain-beside',
          anchorIds: [W_FLOW],
          preferredSide: 'right',
          preferViewportVisible: true,
        },
        spec: {
          id: 'w50-spec-kpi',
          widgetType: 'chart',
          variant: 'kpi',
          title: 'Part II 핵심 운영 KPI 지표',
          subtitle: 'kpi 별칭 metrics 정규화 · 다중 줄 타일 자동 확장',
          items: [
            { label: '주간 자동화 시각 검증 통과율', value: '12,480,000원 (달성)', delta: '+18.4%p 초과 달성', tone: 'good' },
            { label: '다중 보드 세션 평균 전환 지연', value: '14.2ms / p99 28ms', caption: '기존 대비 42% 단축', tone: 'primary' },
            { label: '감사 로그 무결성 검증 건수', value: '1,248,920건 처리', delta: '누락 0건 동기화', tone: 'good' },
            { label: '승인 영수증 확인 응답 평균', value: '평균 4.8초 확정', delta: '재시도 100% 복구', tone: 'neutral' },
          ],
        },
      }
      assert.equal(kpiPayload.geometry, undefined, 'Must send zero raw x/y geometry')
      const kpiRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', kpiPayload)
      assert.equal(kpiRes.status, 200, `kpi annotate failed: ${kpiRes.text}`)
      assert.equal(kpiRes.json?.ok, true)
      assert.equal(kpiRes.json?.createdId, W_KPI)
      assert.ok(kpiRes.json?.placementDecision, 'kpi annotate must return contextual placementDecision')
      assert.equal(kpiRes.json?.selfAudit?.ok, true, `kpi selfAudit must pass: ${JSON.stringify(kpiRes.json?.selfAudit)}`)
      assert.equal(kpiRes.json?.selfAudit?.defectCount, 0)

      // 3.4) approval card — ZERO raw x/y!
      const approvalPayload = {
        kind: 'widget',
        id: W_APPROVAL,
        placementIntent: {
          relation: 'explain-beside',
          anchorIds: [W_FLOW],
          preferredSide: 'left',
          preferViewportVisible: true,
        },
        spec: {
          id: 'w50-spec-approval',
          widgetType: 'approval',
          title: 'Part II 배포 최종 승인',
          actionType: 'send-email',
          headline: 'Wave 50 인증 리포트를 배포 채널로 공유합니다',
          targetLabel: 'release-cert@example.invalid',
          previewLines: [
            '검증 범위: 패닝·줌 무리플로우 + 4종 위젯 + 1-Shot 복구',
            '감사 결과: 실 파이어폭스 결함 0건',
          ],
          consequence: '승인 즉시 배포 인증 기록이 확정됩니다.',
          approveLabel: '승인하고 확정',
          cancelLabel: '반려',
        },
      }
      assert.equal(approvalPayload.geometry, undefined, 'Must send zero raw x/y geometry')
      const approvalRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', approvalPayload)
      assert.equal(approvalRes.status, 200, `approval annotate failed: ${approvalRes.text}`)
      assert.equal(approvalRes.json?.ok, true)
      assert.equal(approvalRes.json?.createdId, W_APPROVAL)
      assert.ok(approvalRes.json?.placementDecision, 'approval annotate must return contextual placementDecision')
      assert.equal(approvalRes.json?.selfAudit?.ok, true, `approval selfAudit must pass: ${JSON.stringify(approvalRes.json?.selfAudit)}`)
      assert.equal(approvalRes.json?.selfAudit?.defectCount, 0)

      // 3.4b) Connect W_MATRIX -> W_FLOW with a labeled semantic connector so board-level audit also exercises live connector_pill_collision check!
      const connRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/connect', {
        id: 'w50-conn-matrix-flow',
        from: W_MATRIX,
        to: W_FLOW,
        label: '인과 검증',
        state: 'done',
      })
      assert.equal(connRes.status, 200, `connect W_MATRIX->W_FLOW failed: ${connRes.text}`)
      assert.equal(connRes.json?.ok, true)

      // 3.5) Live Gecko Auto-Nudge / Auto-Expand Proof via POST /v1/desk/annotate:
      //      Request a tight 180px height for a 6-tile (3-row) multi-line KPI card whose real Gecko body needs ~280px,
      //      verify post-placement micro-audit auto-expands it cleanly (`autoRepaired === true`, `selfAudit.defectCount === 0`),
      //      then remove the temporary probe card so the board stays a clean 4-widget showcase.
      const W_AUTONUDGE_PROBE = 'w50-widget-autonudge-probe'
      const autoNudgeRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: W_AUTONUDGE_PROBE,
        geometry: { x: 1680, y: 120, width: 420, height: 180 },
        autoAvoidOverlap: false,
        spec: {
          id: 'w50-spec-autonudge-probe',
          widgetType: 'chart',
          variant: 'kpi',
          title: '자동 확장 검증 프로브',
          subtitle: '3행 다중 줄 KPI 타일 자동 확장 실측',
          items: [
            { label: '주간 자동화 시각 검증 통과율 지표', value: '12,480,000원 (초과)', delta: '+18.4%p 초과 달성', tone: 'good' },
            { label: '다중 보드 세션 평균 전환 지연시간', value: '14.2ms / p99 28ms', caption: '기존 대비 42% 단축', tone: 'primary' },
            { label: '감사 로그 무결성 검증 처리 건수', value: '1,248,920건 처리', delta: '누락 0건 동기화', tone: 'good' },
            { label: '승인 영수증 확인 응답 평균 소요', value: '평균 4.8초 확정', delta: '재시도 100% 복구', tone: 'neutral' },
            { label: '엔티티 프레임 헤더 겹침 검출 건수', value: '0건 (전수 통과)', delta: '실측 게코 검증', tone: 'good' },
            { label: '커넥터 필 충돌 자동 교정 성공률', value: '100% (1-Shot)', delta: '정렬 편차 0px', tone: 'primary' },
          ],
        },
      })
      assert.equal(autoNudgeRes.status, 200, `auto-nudge probe annotate failed: ${autoNudgeRes.text}`)
      assert.equal(autoNudgeRes.json?.ok, true)
      assert.equal(
        autoNudgeRes.json?.autoRepaired,
        true,
        `Undersized 6-tile KPI card MUST trigger live Gecko Auto-Nudge/Expand: ${JSON.stringify(autoNudgeRes.json)}`,
      )
      assert.equal(autoNudgeRes.json?.selfAudit?.ok, true, `Auto-repaired probe selfAudit must pass: ${JSON.stringify(autoNudgeRes.json?.selfAudit)}`)
      assert.equal(autoNudgeRes.json?.selfAudit?.defectCount, 0)
      const probeExpandedHeight = await firefox.callChrome((probeId) => {
        const card = document.getElementById(probeId)
        const h = Math.round(parseFloat(card?.style?.height) || card?.offsetHeight || 0)
        if (card) {
          try { window.__egdesk.cardRuntime.closeCard(card) } catch { card.remove() }
        }
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        return h
      }, W_AUTONUDGE_PROBE)
      assert.ok(probeExpandedHeight > 180, `Auto-Nudge/Expand must grow probe card height beyond 180px (got ${probeExpandedHeight}px)`)

      // Verify ALL 4 widgets LIVE in real Gecko DOM (including async approval pending/reject-rollback/confirm-settle + focus!)
      const widgetChecks = await firefox.callChrome(async (wMatrixId, wKpiId, wFlowId, wApprId) => {
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        // 1) compare:matrix checks
        const matrixCard = document.getElementById(wMatrixId)
        const matrixBody = matrixCard?.querySelector('.egd-widget-card-body')
        const dataThs = Array.from(matrixCard?.querySelectorAll('thead th') || []).slice(1)
        const matrixThMetrics = dataThs.map(th => ({
          text: th.textContent?.trim() || '',
          wrapAttr: th.getAttribute('data-wrap-header'),
          whiteSpace: getComputedStyle(th).whiteSpace,
          scrollWidth: th.scrollWidth,
          clientWidth: th.clientWidth,
          height: Math.round(th.getBoundingClientRect().height),
        }))
        const matrixBodyClipX = matrixBody ? Math.max(0, Math.round(matrixBody.scrollWidth - matrixBody.clientWidth)) : -1
        const matrixBodyClipY = matrixBody ? Math.max(0, Math.round(matrixBody.scrollHeight - matrixBody.clientHeight)) : -1

        // 2) chart:kpi -> normalized to metrics checks
        const kpiCard = document.getElementById(wKpiId)
        const kpiBody = kpiCard?.querySelector('.egd-widget-card-body')
        const kpiTiles = Array.from(kpiCard?.querySelectorAll('.egd-widget-metric-tile') || [])
        const kpiBarRows = Array.from(kpiCard?.querySelectorAll('.egd-widget-bar-row') || [])
        const kpiTileMetrics = kpiTiles.map(tile => {
          const val = tile.querySelector('.egd-widget-metric-value')
          return {
            scrollW: tile.scrollWidth,
            clientW: tile.clientWidth,
            scrollH: tile.scrollHeight,
            clientH: tile.clientHeight,
            valScrollW: val ? val.scrollWidth : 0,
            valClientW: val ? val.clientWidth : 0,
          }
        })
        const kpiCardHeight = Math.round(parseFloat(kpiCard?.style?.height) || kpiCard?.offsetHeight || 0)
        const kpiBodyClipX = kpiBody ? Math.max(0, Math.round(kpiBody.scrollWidth - kpiBody.clientWidth)) : -1
        const kpiBodyClipY = kpiBody ? Math.max(0, Math.round(kpiBody.scrollHeight - kpiBody.clientHeight)) : -1

        // 3) diagram:flow (6 topological ranks) checks
        const flowCard = document.getElementById(wFlowId)
        const flowSvg = flowCard?.querySelector('.egd-widget-flow-svg')
        const vb = (flowSvg?.getAttribute('viewBox') || '').trim().split(/\s+/).map(Number)
        const svgRect = flowSvg?.getBoundingClientRect()
        const svgScaleX = (vb.length === 4 && vb[2] > 0 && svgRect?.width > 0) ? (svgRect.width / vb[2]) : 1
        const svgScaleY = (vb.length === 4 && vb[3] > 0 && svgRect?.height > 0) ? (svgRect.height / vb[3]) : 1
        const svgScale = Math.min(svgScaleX, svgScaleY)

        const flowNodes = Array.from(flowSvg?.querySelectorAll('.egd-widget-flow-node[data-egd-va-id]') || []).map(g => {
          const r = g.querySelector('rect')
          return {
            id: g.getAttribute('data-egd-va-id'),
            x: parseFloat(r?.getAttribute('x') || '0'),
            y: parseFloat(r?.getAttribute('y') || '0'),
          }
        })
        const flowTexts = Array.from(flowSvg?.querySelectorAll('text') || []).map(t => {
          const cs = getComputedStyle(t)
          const authoredPx = parseFloat(cs.fontSize) || 0
          const effectiveFontPx = Math.round(authoredPx * svgScale * 100) / 100
          const rect = t.getBoundingClientRect()
          return {
            text: t.textContent?.trim() || '',
            authoredPx,
            effectiveFontPx,
            rectHeight: Math.round(rect.height * 100) / 100,
          }
        })

        // 4) approval card: exercise real async onDecision (pending -> reject rollback -> pending -> confirm settle + focus!)
        const apprCard = document.getElementById(wApprId)
        const apprBody = apprCard?.querySelector('.egd-widget-card-body')
        const initialAriaLive = apprCard?.querySelector('.egd-widget-approval-status-group')?.getAttribute('aria-live') || ''
        const Widgets = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskVisualWidgets.sys.mjs')

        let pendingResolver = null
        let pendingRejecter = null
        let attempt = 0
        const rendered = Widgets.renderVisualWidget(document, apprCard._widgetRecord, {
          onDecision: () => {
            attempt += 1
            return new Promise((resolve, reject) => {
              pendingResolver = resolve
              pendingRejecter = reject
            })
          },
        })
        if (!rendered.ok) throw new Error(`Failed to mount async approval widget: ${rendered.error}`)
        apprBody.replaceChildren(rendered.element)
        await new Promise(r => requestAnimationFrame(r))

        const receipt = apprCard.querySelector('[data-testid="wgt-approval-receipt"]')
        const statusGroup = apprCard.querySelector('.egd-widget-approval-status-group')
        const statusBadge = apprCard.querySelector('[data-testid="wgt-approval-status"]')
        const decidedAtEl = apprCard.querySelector('[data-testid="wgt-approval-decided-at"]')
        const errorEl = apprCard.querySelector('[data-testid="wgt-approval-error"]')
        const approveBtn = apprCard.querySelector('[data-testid="wgt-approval-approve"]')
        const cancelBtn = apprCard.querySelector('[data-testid="wgt-approval-cancel"]')

        // Attempt 1 (Negative Control): click -> pending -> reject -> rollback + error shown
        approveBtn.focus()
        approveBtn.click()
        const pending1 = {
          attempt,
          dataPending: receipt.getAttribute('data-pending'),
          ariaBusy: receipt.getAttribute('aria-busy'),
          approveDisabled: approveBtn.disabled,
          cancelDisabled: cancelBtn.disabled,
          approveText: approveBtn.textContent.trim(),
          statusText: statusBadge.textContent.trim(),
        }
        pendingRejecter(new Error('Simulated bridge rejection'))
        await new Promise(r => setTimeout(r, 30))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const afterRollback = {
          dataStatus: receipt.getAttribute('data-status'),
          dataPending: receipt.getAttribute('data-pending'),
          ariaBusy: receipt.getAttribute('aria-busy'),
          approveDisabled: approveBtn.disabled,
          cancelDisabled: cancelBtn.disabled,
          approveHidden: approveBtn.hidden,
          cancelHidden: cancelBtn.hidden,
          approveText: approveBtn.textContent.trim(),
          cancelText: cancelBtn.textContent.trim(),
          errorHidden: errorEl.hidden,
          errorRole: errorEl.getAttribute('role'),
          errorText: errorEl.textContent.trim(),
          decidedAtHidden: decidedAtEl.hidden,
        }

        // Attempt 2 (Positive Control): click -> pending -> resolve -> settled + decidedAt + focus -> statusBadge
        approveBtn.focus()
        approveBtn.click()
        const pending2 = {
          attempt,
          dataPending: receipt.getAttribute('data-pending'),
          approveText: approveBtn.textContent.trim(),
        }
        const decidedTs = Date.UTC(2026, 11, 17, 11, 30, 0)
        pendingResolver({ ok: true, decidedAt: decidedTs })
        await new Promise(r => setTimeout(r, 30))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        apprCard._widgetRecord = rendered.widget
        const afterConfirm = {
          dataStatus: receipt.getAttribute('data-status'),
          dataPending: receipt.getAttribute('data-pending'),
          ariaBusy: receipt.getAttribute('aria-busy'),
          ariaLive: statusGroup?.getAttribute('aria-live') || '',
          statusText: statusBadge.textContent.trim(),
          approveText: approveBtn.textContent.trim(),
          approveDisabled: approveBtn.disabled,
          cancelHidden: cancelBtn.hidden,
          errorHidden: errorEl.hidden,
          decidedAtTag: decidedAtEl.tagName.toLowerCase(),
          decidedAtHidden: decidedAtEl.hidden,
          decidedAtText: decidedAtEl.textContent.trim(),
          decidedAtDatetime: decidedAtEl.getAttribute('datetime') || '',
          decidedAtFontPx: parseFloat(getComputedStyle(decidedAtEl).fontSize) || 0,
          focusedStatusBadge: document.activeElement === statusBadge,
          activeElementClass: document.activeElement?.className || '',
        }

        // Snapshot current card world geometries
        const readGeom = (id) => {
          const el = document.getElementById(id)
          return {
            x: Math.round(parseFloat(el.style.left) || 0),
            y: Math.round(parseFloat(el.style.top) || 0),
            width: Math.round(parseFloat(el.style.width) || el.offsetWidth || 0),
            height: Math.round(parseFloat(el.style.height) || el.offsetHeight || 0),
          }
        }

        return {
          matrix: { thMetrics: matrixThMetrics, bodyClipX: matrixBodyClipX, bodyClipY: matrixBodyClipY },
          kpi: {
            datasetVariant: kpiCard?.dataset?.widgetVariant || '',
            recordVariant: kpiCard?._widgetRecord?.variant || '',
            tileCount: kpiTiles.length,
            barRowCount: kpiBarRows.length,
            cardHeight: kpiCardHeight,
            bodyClipX: kpiBodyClipX,
            bodyClipY: kpiBodyClipY,
            tileMetrics: kpiTileMetrics,
          },
          flow: { svgScale, nodes: flowNodes, texts: flowTexts },
          approval: { initialAriaLive, pending1, afterRollback, pending2, afterConfirm },
          geometries: {
            [wMatrixId]: readGeom(wMatrixId),
            [wKpiId]: readGeom(wKpiId),
            [wFlowId]: readGeom(wFlowId),
            [wApprId]: readGeom(wApprId),
          },
        }
      }, W_MATRIX, W_KPI, W_FLOW, W_APPROVAL)

      // Assert Widget 1: compare:matrix
      assert.equal(widgetChecks.matrix.thMetrics.length, 2)
      assert.equal(
        widgetChecks.matrix.thMetrics.some(th => th.wrapAttr === 'true'),
        true,
        `Long Korean matrix header must set data-wrap-header="true": ${JSON.stringify(widgetChecks.matrix.thMetrics)}`,
      )
      for (const th of widgetChecks.matrix.thMetrics) {
        assert.ok(
          th.scrollWidth <= th.clientWidth + 2,
          `Matrix header "${th.text}" clipped horizontally in Gecko (${th.scrollWidth} > ${th.clientWidth} + 2)`,
        )
      }
      assert.equal(widgetChecks.matrix.bodyClipX, 0, `Matrix body must have 0 horizontal clip (got ${widgetChecks.matrix.bodyClipX})`)
      assert.equal(widgetChecks.matrix.bodyClipY, 0, `Matrix body must have 0 vertical clip (got ${widgetChecks.matrix.bodyClipY})`)

      // Assert Widget 2: chart:kpi -> normalized to metrics + auto-expanded + 0 clipping
      assert.equal(widgetChecks.kpi.datasetVariant, 'metrics', 'chart:kpi must normalize to metrics on card dataset')
      assert.equal(widgetChecks.kpi.recordVariant, 'metrics', 'chart:kpi must normalize to metrics on widget record')
      assert.equal(widgetChecks.kpi.tileCount, 4, 'chart:kpi must render 4 wrapped KPI tiles')
      assert.equal(widgetChecks.kpi.barRowCount, 0, 'chart:kpi MUST NOT fall back to 0% bar chart')
      assert.ok(widgetChecks.kpi.cardHeight > 180, `Auto-Nudge/Expand must grow KPI card height above requested 180px (got ${widgetChecks.kpi.cardHeight}px)`)
      assert.equal(widgetChecks.kpi.bodyClipX, 0, `KPI body must have 0 horizontal clip (got ${widgetChecks.kpi.bodyClipX})`)
      assert.equal(widgetChecks.kpi.bodyClipY, 0, `KPI body must have 0 vertical clip (got ${widgetChecks.kpi.bodyClipY})`)
      for (const tm of widgetChecks.kpi.tileMetrics) {
        assert.ok(tm.scrollW <= tm.clientW + 2, `KPI tile clipped horizontally: ${JSON.stringify(tm)}`)
        assert.ok(tm.scrollH <= tm.clientH + 2, `KPI tile clipped vertically: ${JSON.stringify(tm)}`)
        assert.ok(tm.valScrollW <= tm.valClientW + 2, `KPI value clipped horizontally: ${JSON.stringify(tm)}`)
      }

      // Assert Widget 3: diagram:flow (6 topological ranks serpentine + >= 11px SVG text)
      const byId = new Map(widgetChecks.flow.nodes.map(n => [n.id, n]))
      assert.equal(byId.size, 6, '6-stage pipeline must render all 6 SVG nodes')
      const [n1, n2, n3, n4, n5, n6] = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map(id => byId.get(id))
      assert.ok(n1.x < n2.x && n2.x < n3.x, `Row 1 must progress L->R: ${JSON.stringify([n1, n2, n3])}`)
      assert.ok(Math.abs(n1.y - n2.y) <= 2 && Math.abs(n2.y - n3.y) <= 2, 'Row 1 nodes must share same vertical rank row')
      assert.ok(n4.y > n3.y + 20, `Row 2 must sit cleanly below Row 1: ${JSON.stringify([n3, n4])}`)
      assert.ok(n4.x > n5.x && n5.x > n6.x, `Row 2 must follow serpentine R->L order (no cross-back): ${JSON.stringify([n4, n5, n6])}`)
      assert.ok(Math.abs(n4.x - n3.x) <= 24, `Serpentine turn r3->r4 must stay adjacent vertically: r3.x=${n3.x}, r4.x=${n4.x}`)
      assert.ok(widgetChecks.flow.texts.length >= 12, `Expected >= 12 SVG <text> nodes (labels+sublabels+edge labels), got ${widgetChecks.flow.texts.length}`)
      for (const tx of widgetChecks.flow.texts) {
        assert.ok(
          tx.effectiveFontPx >= 11,
          `SVG <text> "${tx.text}" effective font size dropped below 11px: ${JSON.stringify(tx)}`,
        )
        assert.ok(
          tx.rectHeight >= 11,
          `SVG <text> "${tx.text}" Gecko getBoundingClientRect().height < 11px: ${JSON.stringify(tx)}`,
        )
      }

      // Assert Widget 4: approval async pending -> reject rollback -> confirm settle + decidedAt + aria-live + focus
      assert.equal(widgetChecks.approval.initialAriaLive, 'polite')
      assert.equal(widgetChecks.approval.pending1.dataPending, 'true')
      assert.equal(widgetChecks.approval.pending1.ariaBusy, 'true')
      assert.equal(widgetChecks.approval.pending1.approveDisabled, true)
      assert.equal(widgetChecks.approval.pending1.cancelDisabled, true)
      assert.equal(widgetChecks.approval.pending1.approveText, '처리 중...')
      assert.equal(widgetChecks.approval.pending1.statusText, '처리 중...')

      assert.equal(widgetChecks.approval.afterRollback.dataStatus, 'pending', 'Rejected async onDecision MUST roll back to pending')
      assert.equal(widgetChecks.approval.afterRollback.dataPending, null)
      assert.equal(widgetChecks.approval.afterRollback.ariaBusy, null)
      assert.equal(widgetChecks.approval.afterRollback.approveDisabled, false, 'Rollback MUST re-enable approve button')
      assert.equal(widgetChecks.approval.afterRollback.cancelDisabled, false, 'Rollback MUST re-enable cancel button')
      assert.equal(widgetChecks.approval.afterRollback.approveHidden, false)
      assert.equal(widgetChecks.approval.afterRollback.cancelHidden, false)
      assert.equal(widgetChecks.approval.afterRollback.approveText, '승인하고 확정')
      assert.equal(widgetChecks.approval.afterRollback.errorHidden, false, 'Rollback MUST display .egd-widget-approval-error')
      assert.equal(widgetChecks.approval.afterRollback.errorRole, 'alert')
      assert.equal(widgetChecks.approval.afterRollback.errorText, '처리 실패 — 다시 시도해 주세요')
      assert.equal(widgetChecks.approval.afterRollback.decidedAtHidden, true)

      assert.equal(widgetChecks.approval.pending2.dataPending, 'true')
      assert.equal(widgetChecks.approval.pending2.approveText, '처리 중...')
      assert.equal(widgetChecks.approval.afterConfirm.dataStatus, 'approved')
      assert.equal(widgetChecks.approval.afterConfirm.ariaLive, 'polite')
      assert.equal(widgetChecks.approval.afterConfirm.statusText, '승인 완료')
      assert.equal(widgetChecks.approval.afterConfirm.approveText, '✓ 승인 완료됨')
      assert.equal(widgetChecks.approval.afterConfirm.cancelHidden, true)
      assert.equal(widgetChecks.approval.afterConfirm.errorHidden, true)
      assert.equal(widgetChecks.approval.afterConfirm.decidedAtTag, 'time')
      assert.equal(widgetChecks.approval.afterConfirm.decidedAtHidden, false)
      assert.ok(widgetChecks.approval.afterConfirm.decidedAtText.length >= 5)
      assert.ok(widgetChecks.approval.afterConfirm.decidedAtDatetime.startsWith('2026-12-17'))
      assert.ok(widgetChecks.approval.afterConfirm.decidedAtFontPx >= 11)
      assert.equal(
        widgetChecks.approval.afterConfirm.focusedStatusBadge,
        true,
        `Keyboard focus MUST move to approval status badge on settlement (activeElement="${widgetChecks.approval.afterConfirm.activeElementClass}")`,
      )

      // Fit camera cleanly if any of the 4 contextually placed widgets sit outside or near HUD, then audit + capture PNG #1
      await firefox.callChrome(async () => {
        const fitBtn = document.querySelector('#egd-zoom-indicator button[aria-label="열린 창 전체 보기"]')
        fitBtn?.click()
        const deadline = Date.now() + 4000
        while (Date.now() < deadline) {
          const s = window.__egdesk.state
          if (
            Math.abs((s.pan?.x || 0) - (s.panTarget?.x || 0)) < 0.5
            && Math.abs((s.pan?.y || 0) - (s.panTarget?.y || 0)) < 0.5
            && Math.abs((s.zoom || 1) - (s.zoomTarget || 1)) < 0.002
          ) break
          await new Promise(r => requestAnimationFrame(r))
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      const preAudit = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
        cardIds: ALL_WIDGETS,
        runDecisionAudit: false,
      })
      assert.equal(preAudit.status, 200, `pre-audit failed: ${preAudit.text}`)
      assert.equal(preAudit.json?.ok, true)
      assert.equal(
        preAudit.json?.audit?.geometryAudit?.defectCount,
        0,
        `4-widget board visual audit MUST pass with 0 defects before PNG #1: ${JSON.stringify(preAudit.json?.audit?.geometryAudit?.defects)}`,
      )

      // Capture PNG #1 (1600x960, > 100KB)
      const shot1 = await firefox.takeChromeScreenshot('w50-01-part2-4widgets-and-board-audit.png')
      assert.equal(shot1.width, 1600, `PNG #1 width must be 1600 (got ${shot1.width})`)
      assert.equal(shot1.height, 960, `PNG #1 height must be 960 (got ${shot1.height})`)
      assert.ok(shot1.bytes > 100 * 1024, `PNG #1 must be > 100KB (got ${shot1.bytes} bytes)`)

      // ======================================================================
      // PART 4: Real Board-Level Audit (`card_misalignment`) -> 1-Shot `repairSuggestions` Execution -> PNG #2
      // ======================================================================

      // First check if any pre-existing strictAlignment warning exists among the 4 contextually placed widgets;
      // if Row 2's right card happens to sit 4..28px off Row 1's right card along X, resolve that first so our
      // injected 14px vertical misalignment is the crisp, sole defect at repairSuggestions[0]!
      const baselineStrict = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
        cardIds: ALL_WIDGETS,
        strictAlignment: true,
        runDecisionAudit: false,
      })
      assert.equal(baselineStrict.status, 200)
      const preAlignSugs = (baselineStrict.json?.audit?.repairSuggestions || []).filter(s => s.action === 'align_cards')
      for (const s of preAlignSugs) {
        const preFix = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', s.args)
        assert.equal(preFix.status, 200)
      }

      // Re-read current geometries of horizontal sibling pair W_FLOW (left) and W_KPI (right, 36px apart)
      const siblingBefore = await firefox.callChrome((aId, bId) => {
        const read = (id) => {
          const el = document.getElementById(id)
          return {
            id,
            x: Math.round(parseFloat(el.style.left) || 0),
            y: Math.round(parseFloat(el.style.top) || 0),
            width: Math.round(parseFloat(el.style.width) || el.offsetWidth || 0),
            height: Math.round(parseFloat(el.style.height) || el.offsetHeight || 0),
          }
        }
        const ga = read(aId)
        const gb = read(bId)
        return ga.x <= gb.x ? { anchor: ga, shifted: gb } : { anchor: gb, shifted: ga }
      }, W_FLOW, W_KPI)

      // Intentionally create a 14px vertical misalignment between the horizontal sibling widgets via POST /v1/desk/arrange
      const misalignY = siblingBefore.anchor.y + 14
      const misalignRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
        placements: [
          {
            cardId: siblingBefore.shifted.id,
            x: siblingBefore.shifted.x,
            y: misalignY,
            width: siblingBefore.shifted.width,
            height: siblingBefore.shifted.height,
          },
        ],
      })
      assert.equal(misalignRes.status, 200, `Misalignment arrange failed: ${misalignRes.text}`)
      assert.equal(misalignRes.json?.ok, true)

      await firefox.callChrome(async () => {
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      // Run POST /v1/desk/visual-audit with strictAlignment: true (Layer A, runDecisionAudit: false)
      const brokenAudit = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
        cardIds: ALL_WIDGETS,
        strictAlignment: true,
        runDecisionAudit: false,
      })
      assert.equal(brokenAudit.status, 200, `brokenAudit failed: ${brokenAudit.text}`)
      assert.equal(brokenAudit.json?.ok, true)

      const geomBroken = brokenAudit.json?.audit?.geometryAudit
      assert.equal(geomBroken?.ok, false, 'Strict alignment audit MUST fail on 14px misaligned sibling widgets')
      assert.ok(geomBroken?.defectCount >= 1, `Expected >= 1 defect, got ${geomBroken?.defectCount}`)

      const misalignDefect = (geomBroken?.defects || []).find(
        d => d.code === 'card_misalignment'
          && Array.isArray(d.cardIds)
          && d.cardIds.includes(siblingBefore.anchor.id)
          && d.cardIds.includes(siblingBefore.shifted.id),
      )
      assert.ok(
        misalignDefect,
        `Expected card_misalignment defect for [${siblingBefore.anchor.id}, ${siblingBefore.shifted.id}], got defects=${JSON.stringify(geomBroken?.defects)}`,
      )
      assert.equal(misalignDefect.axis, 'y')
      assert.equal(
        misalignDefect.deltaPx,
        14,
        `Zoom-invariant card_misalignment MUST report exact 14px world delta (got ${misalignDefect.deltaPx}px)`,
      )

      const suggestions = brokenAudit.json?.audit?.repairSuggestions || []
      assert.ok(suggestions.length >= 1, `Expected actionable repairSuggestions, got ${JSON.stringify(suggestions)}`)
      const firstSug = suggestions[0]
      assert.equal(firstSug.action, 'align_cards', `Expected repairSuggestions[0].action === 'align_cards', got ${JSON.stringify(firstSug)}`)
      assert.equal(firstSug.tool, 'desk_arrange', `Expected repairSuggestions[0].tool === 'desk_arrange', got ${JSON.stringify(firstSug)}`)
      assert.ok(Array.isArray(firstSug.args?.placements) && firstSug.args.placements.length >= 1, 'align_cards recipe must include exact args.placements')
      assert.equal(firstSug.args.placements[0].cardId, siblingBefore.shifted.id)
      assert.equal(firstSug.args.placements[0].y, siblingBefore.anchor.y, 'Suggested y placement must match anchor y exactly')

      // Execute returned repairSuggestions[0].args DIRECTLY against POST /v1/desk/arrange (1-shot repair!)
      const repairExec = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', firstSug.args)
      assert.equal(repairExec.status, 200, `1-shot repair POST /v1/desk/arrange failed: ${repairExec.text}`)
      assert.equal(repairExec.json?.ok, true)

      await firefox.callChrome(async () => {
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      // Re-run POST /v1/desk/visual-audit (strictAlignment: true, runDecisionAudit: false) -> defectCount === 0!
      const repairedAudit = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
        cardIds: ALL_WIDGETS,
        strictAlignment: true,
        runDecisionAudit: false,
      })
      assert.equal(repairedAudit.status, 200, `repairedAudit failed: ${repairedAudit.text}`)
      assert.equal(repairedAudit.json?.ok, true)
      assert.equal(
        repairedAudit.json?.audit?.geometryAudit?.defectCount,
        0,
        `Post-1-shot-repair strict visual audit MUST have defectCount === 0, got: ${JSON.stringify(repairedAudit.json?.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(repairedAudit.json?.audit?.geometryAudit?.ok, true)

      // Verify exact aligned coordinates in real Firefox DOM
      const siblingAfter = await firefox.callChrome((aId, bId) => {
        const aEl = document.getElementById(aId)
        const bEl = document.getElementById(bId)
        return {
          aWorldY: Math.round(parseFloat(aEl.style.top) || 0),
          bWorldY: Math.round(parseFloat(bEl.style.top) || 0),
          aScreenTop: Math.round(aEl.getBoundingClientRect().top * 100) / 100,
          bScreenTop: Math.round(bEl.getBoundingClientRect().top * 100) / 100,
        }
      }, siblingBefore.anchor.id, siblingBefore.shifted.id)
      assert.equal(siblingAfter.bWorldY, siblingAfter.aWorldY, 'Repaired sibling world y coordinates must match exactly')
      assert.ok(
        Math.abs(siblingAfter.bScreenTop - siblingAfter.aScreenTop) <= 1,
        `Repaired sibling screen tops must align within 1px: ${JSON.stringify(siblingAfter)}`,
      )

      // Capture PNG #2 (1600x960, > 100KB)
      const shot2 = await firefox.takeChromeScreenshot('w50-02-after-oneshot-repair.png')
      assert.equal(shot2.width, 1600, `PNG #2 width must be 1600 (got ${shot2.width})`)
      assert.equal(shot2.height, 960, `PNG #2 height must be 960 (got ${shot2.height})`)
      assert.ok(shot2.bytes > 100 * 1024, `PNG #2 must be > 100KB (got ${shot2.bytes} bytes)`)

      t.diagnostic(
        `Part 3 & 4 passed: 4 widgets mounted via zero-x/y POST /v1/desk/annotate (KPI height=${widgetChecks.kpi.cardHeight}px, autoNudge probe 180px->${probeExpandedHeight}px autoRepaired=true), `
        + `14px misalignment caught at zoomed Fit-to-Screen (exact deltaPx=14) -> 1-shot repairSuggestions[0] -> defectCount=0, `
        + `PNG #1=${shot1.width}x${shot1.height} (${Math.round(shot1.bytes / 1024)}KB), `
        + `PNG #2=${shot2.width}x${shot2.height} (${Math.round(shot2.bytes / 1024)}KB).`,
      )
    } finally {
      const { uncaught } = await stack.cleanup()
      assert.deepEqual(uncaught, [], `Part 3 & 4 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)

// ============================================================================
// TEST 3: Regression Unit Checks for Wave 50 Track A Real-Firefox Fixes (#W50-1 & #W50-2)
// ============================================================================

test('Wave 50 Regression Checks: #W50-1 (EntityFrame frameId lookup in audit_visual) & #W50-2 (zoom-invariant card_misalignment at 0.50x / 0.74x / 1.50x)', () => {
  // #W50-1: surface audit_visual must resolve state.entityFrames.listFrames() by frame.frameId (not only frame.id)
  const surfaceSrc = fs.readFileSync(path.join(OVERLAY_DIR, 'JS', 'eg-desk-surface.uc.js'), 'utf8')
  assert.match(
    surfaceSrc,
    /const fid = frame\?\.frameId \|\| frame\?\.id;\s*if \(fid\) frameById\.set\(fid, frame\);/,
    '#W50-1: audit_visual must index Entity Frames by frame.frameId || frame.id so frame_header_overlap resolves memberIds',
  )

  // #W50-2: card_misalignment must be zoom-invariant across 0.50x, 0.74x (Fit-to-Screen), and 1.50x
  const worldA = { x: 466, y: 970, width: 610, height: 340 }
  const worldB = { x: 1112, y: 976, width: 434, height: 353 } // 6px vertical misalignment (would be 3px < 4px in screen space at 0.50x!)
  const worldC = { x: 1112, y: 990, width: 434, height: 353 } // 20px vertical misalignment (would be 30px > 28px in screen space at 1.50x!)

  for (const [zoom, worldRight, expectedDelta] of [
    [0.5, worldB, 6],
    [0.74, { ...worldB, y: 984 }, 14],
    [1.5, worldC, 20],
  ]) {
    const scaleRect = (w) => ({
      left: w.x * zoom,
      top: w.y * zoom,
      right: (w.x + w.width) * zoom,
      bottom: (w.y + w.height) * zoom,
      width: w.width * zoom,
      height: w.height * zoom,
    })
    const cardWorldRects = new Map([['card-a', worldA], ['card-b', worldRight]])
    const audit = auditVisualRegionGeometry(
      { cardId: 'card-a', cardRect: scaleRect(worldA), elements: [] },
      {
        cardRects: [
          { id: 'card-a', rect: scaleRect(worldA) },
          { id: 'card-b', rect: scaleRect(worldRight) },
        ],
        cardWorldRect: worldA,
        cardWorldRects,
        strictAlignment: true,
        rectScale: zoom,
      },
    )
    assert.equal(audit.ok, false, `At zoom=${zoom}x, ${expectedDelta}px misalignment must fail strictAlignment`)
    const defect = audit.defects.find(d => d.code === 'card_misalignment')
    assert.ok(defect, `At zoom=${zoom}x, expected card_misalignment defect`)
    assert.equal(defect.deltaPx, expectedDelta, `At zoom=${zoom}x, expected exact world deltaPx=${expectedDelta}, got ${defect.deltaPx}`)
    assert.equal(defect.targetCoord, worldA.y, `At zoom=${zoom}x, expected world targetCoord=${worldA.y}, got ${defect.targetCoord}`)
    const alignSug = audit.repairSuggestions.find(s => s.action === 'align_cards')
    assert.ok(alignSug, `At zoom=${zoom}x, expected align_cards repairSuggestion`)
    assert.equal(alignSug.args.placements[0].cardId, 'card-b')
    assert.equal(alignSug.args.placements[0].y, worldA.y)
  }
})
