/**
 * egdesk-live-wave60-sidedock-avoidance-and-interactive-widgets-e2e.test.mjs
 *
 * Wave 60: Real 2-Process Headless Firefox (`browser.xhtml`, 1440x900) + Isolated Bridge E2E Certification:
 *   1. Live Real-Firefox `#A8-1` Proof (Open Right `#egd-side-dock` + `#egd-canvas-design-bar` Avoidance
 *      With `--egd-design-bar-avoid-right` + `-32px` Layer-2 Chrome Headroom):
 *      - Real memo card pinned into right `#egd-side-dock` (`sideDock.isVisible() === true`, `dockRect.width >= 280`).
 *      - Real visual widget card squarely overlapping `#egd-canvas-design-bar`'s default right-edge slot
 *        (`x ≈ dockRect.left - 120`, `y ≈ 360`) PLUS a top card whose Layer-2 `-32px` chrome bar sits near `y = 76`
 *        (card body starts at `y = 108`, proving `-32px` headroom rejects `top-row` `60..106`).
 *      - `state.canvasDesignBar.syncClearance({ immediate: true })` relocates `#egd-canvas-design-bar`
 *        (`dataset.egdAvoid` non-empty, skips `top-row`), sets `--egd-design-bar-avoid-right`, keeps
 *        `designBarRect.right <= dockRect.left - 8` (`0px²` overlap against `#egd-side-dock`), and achieves
 *        `0px²` overlap against EVERY visible card AND EVERY card's `-32px` Layer-2 chrome bar.
 *      - Closing/collapsing `#egd-side-dock` brings `#egd-canvas-design-bar` back, without being asked, to its one place:
 *        the free end of the dock's own row (`bottom-row`, 14px from the right and the bottom of the window).
 *   2. Live Real-Firefox Async P7-Honest `approval` Widget Error Rollback + Real Click Approval:
 *      - Negative path (async decision rejection): transient pending state -> honest rollback to `'pending'`,
 *        visible alert error message, `aria-live="polite"` status restoration, buttons re-enabled, focus preserved.
 *      - Positive path (async decision confirmation): settled `'approved'` with visible formatted `<time>` `decidedAt`,
 *        `aria-live="polite"` completion announcement, buttons settled/disabled cleanly, focus stays valid inside widget.
 *   3. Live Real-Firefox 5+ Rank Branching `diagram:graph` + 6-Rank Linear `diagram:flow` Interactive Keyboard
 *      Focus/Enter/Space & `compare:matrix` + `chart:kpi` (`variant: 'metrics'`):
 *      - 5+ rank branching `diagram:graph` (`>= 8` nodes, `branchingRankCount >= 2` -> preserves 5 layered ranks,
 *        interactive SVG `<g>` nodes with `tabindex="0"`, `role="button"`, `aria-label`):
 *        real focus indicator (`outlineStyle !== 'none'`, `:focus-visible`), IME negative control ignored,
 *        real keyboard `Enter` and `Space` activate target cards cleanly!
 *      - 6-rank linear `diagram:flow` (serpentine bands, `>= 11px` SVG text, `0` clipping),
 *        `compare:matrix` with long Korean headers (`data-wrap-header="true"`, `0` horizontal/vertical clip),
 *        `chart:kpi` (`variant: 'kpi'` normalized to `'metrics'`, multi-line Korean labels, `0` clipping).
 *      - Real `desk_audit_visual` (`POST /v1/desk/visual-audit`) across all mounted interactive widgets -> `defectCount === 0`.
 *   4. Flagship `1440x900` Visual Proof Screenshot:
 *      - Open right `#egd-side-dock` (pinned memo card) + relocated `#egd-canvas-design-bar` strictly LEFT of
 *        `#egd-side-dock` + settled interactive widgets (`approval` with `decidedAt`, `compare:matrix`, `chart:kpi`,
 *        branching `diagram:graph`) framed with `0px²` overlap across the entire `1440x900` viewport:
 *        `$TMPDIR/wave60-screenshots/w60-01-sidedock-avoidance-and-interactive-widgets.png`
 *   5. Live Real-Firefox `#egd-desk-rail` Double-Click Fit-to-Screen Exclusion Guard (Wave 43):
 *      - Double-clicking interactive controls inside `#egd-desk-rail` (`.egd-rail-search`, `.egd-rail-switcher`,
 *        `#egd-window-controls`) MUST NOT trigger Fit-to-Screen (`_egdFitActionSeq` / `_egdFitRestoreBounds` unchanged).
 *      - Double-clicking empty `#egd-desk-rail` background triggers Fit-to-Screen cleanly without throwing or race errors.
 *   6. Zero uncaught Firefox window errors and zero Firefox `nsIScriptError` console errors across the entire run.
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave60-screenshots-'))
const PROOF_PNG_NAME = 'w60-01-sidedock-avoidance-and-interactive-widgets.png'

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

function createPrivateTmpDir(prefix = 'wave60-') {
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

function rectOverlapAreaPx2(a, b) {
  if (!a || !b) return 0
  const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  return Math.round(ix * iy)
}

// ============================================================================
// Isolated 2-Process Real-Firefox (`1440x900`) + Real-Bridge Harness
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave60-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave60-claude'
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
  win.__w60UncaughtErrors = [];
  win.__w60ConsoleScriptErrors = [];
  win.addEventListener('error', (ev) => {
    try {
      win.__w60UncaughtErrors.push({
        type: 'error',
        message: String(ev?.message || ev?.error || 'unknown'),
      });
    } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try {
      win.__w60UncaughtErrors.push({
        type: 'unhandledrejection',
        message: String(ev?.reason?.message || ev?.reason || 'unknown'),
      });
    } catch {}
  });
  try {
    const consoleListener = {
      observe(msg) {
        try {
          if (!msg || !(msg instanceof Ci.nsIScriptError)) return;
          if (msg.flags & Ci.nsIScriptError.warningFlag) return;
          const src = String(msg.sourceName || '');
          const text = String(msg.errorMessage || msg.message || '');
          if (!/(?:egdeskqa|eg-desk-surface|EGDesk)/i.test(src) && !/(?:egdesk|EGDesk)/i.test(text)) return;
          win.__w60ConsoleScriptErrors.push({
            source: src,
            line: Number(msg.lineNumber || 0),
            message: text,
          });
        } catch {}
      },
    };
    Services.console.registerListener(consoleListener);
    win.addEventListener('unload', () => {
      try { Services.console.unregisterListener(consoleListener); } catch {}
    }, { once: true });
  } catch {}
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
    'fs.sys.mjs': '// isolated wave60 test loader stub\n',
    'module_loader.mjs': '// isolated wave60 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave60 test loader stub\n',
    'utils.sys.mjs': '// isolated wave60 test loader stub\n',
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
  assert.ok(binary, 'Firefox binary must be available for Wave 60 real-Firefox certification')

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
        try { window.__egdesk?.state?.canvasDesignBar?.syncClearance?.({ immediate: true }) } catch {}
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
        hasSideDock: Boolean(egd.state?.sideDock?.pinCard && egd.state?.sideDock?.isVisible),
        hasCanvasDesignBar: Boolean(egd.state?.canvasDesignBar?.syncClearance),
        hasCardChromeLayer: Boolean(egd.state?.cardChromeLayer?.isEnabled?.()),
      }
    }, expectedBridgePort)
  }, { timeoutMs: 30000, intervalMs: 120, label })
}

async function bootIsolatedDeskStack({ prefix = 'wave60-', width = 1440, height = 900, bridgeExtraEnv = {} } = {}) {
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
    const tBridge0 = Date.now()
    bridge = await spawnIsolatedBridge({ dataDir, bridgePort, appServerPort, firefoxProfile: profile, extraEnv: bridgeExtraEnv })
    const bridgeBootMs = Date.now() - tBridge0
    assert.equal(bridge.health.ok, true)
    assert.equal(bridge.health.deskTools, true)

    const tFf0 = Date.now()
    firefox = await launchRealOverlayFirefox({ profile, width, height })
    const ready = await waitForOverlayReady(firefox, bridgePort, `${prefix} overlay ready`)
    const ffBootMs = Date.now() - tFf0
    assert.equal(ready.docUri, 'chrome://browser/content/browser.xhtml')
    assert.equal(ready.designVirtualOn, true)
    assert.equal(ready.hasDeskTools, true)
    assert.equal(ready.hasSideDock, true)
    assert.equal(ready.hasCanvasDesignBar, true)
    assert.equal(ready.hasCardChromeLayer, true)

    await firefox.callChrome(() => {
      window.__egdesk.surface.enterDesk()
      for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))) {
        try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
      }
      const notice = document.getElementById('egd-first-entry-notice')
      if (notice && !notice.hidden) {
        const dismissBtn = notice.querySelector('button')
        if (dismissBtn) dismissBtn.click()
        else notice.hidden = true
      }
      window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
      try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
    })

    await waitUntil(async () => {
      const st = await firefox.callChrome(() => window.__egdesk.deskSession.storeStatus())
      return st?.ready === true ? st : null
    }, { timeoutMs: 15000, intervalMs: 100, label: `${prefix} desk store handshake` })

    async function teardown() {
      const errors = firefox
        ? await firefox.callChrome(() => ({
            uncaught: Array.isArray(window.__w60UncaughtErrors) ? window.__w60UncaughtErrors : [],
            consoleScriptErrors: Array.isArray(window.__w60ConsoleScriptErrors) ? window.__w60ConsoleScriptErrors : [],
          })).catch(() => ({ uncaught: [], consoleScriptErrors: [] }))
        : { uncaught: [], consoleScriptErrors: [] }
      if (firefox) {
        await firefox.close({ graceful: true }).catch(() => {})
      }
      if (bridge) {
        await bridge.stop().catch(() => {})
      }
      removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
      removeDirIfOwned(tempRoot, ['wave60-'])
      assert.equal(fs.existsSync(profile), false, `Temp Firefox profile MUST be cleaned up: ${profile}`)
      assert.equal(fs.existsSync(tempRoot), false, `Temp root dir MUST be cleaned up: ${tempRoot}`)
      return errors
    }

    return {
      tempRoot,
      dataDir,
      profile,
      bridge,
      firefox,
      bridgeBootMs,
      ffBootMs,
      teardown,
    }
  } catch (err) {
    if (firefox) await firefox.close({ graceful: false }).catch(() => {})
    if (bridge) await bridge.stop().catch(() => {})
    removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
    removeDirIfOwned(tempRoot, ['wave60-'])
    throw err
  }
}

// ============================================================================
// Wave 60 Live Real-Firefox E2E Certification Suite (1440x900)
// ============================================================================

test(
  'Wave 60: Real Headless Firefox (1440x900) #A8-1 Side-Dock Design-Bar Avoidance, Async P7-Honest Approval Rollback/Confirm, Interactive Branching Graph + Flow/Matrix/KPI Widgets & Rail Double-Click Guard',
  { timeout: 240000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootIsolatedDeskStack({ prefix: 'wave60-', width: 1440, height: 900 })
    const { bridge, firefox } = stack

    try {
      // ----------------------------------------------------------------------
      // Journey 1: Live Real-Firefox #A8-1 Proof
      //   - Open real memo card pinned into right #egd-side-dock (width >= 280)
      //   - Place real visual widget overlapping default right-edge design-bar slot
      //     (x ≈ dockRect.left - 120, y ≈ 360) AND top card whose Layer-2 -32px chrome
      //     bar sits near y = 76 (body starts at y = 108)
      //   - Verify relocation avoids top-row (-32px headroom), sets --egd-design-bar-avoid-right,
      //     designBarRect.right <= dockRect.left - 8 (0px² vs Side-Dock), AND 0px² vs EVERY
      //     visible card & EVERY card's -32px Layer-2 chrome bar
      //   - Collapse/close Side-Dock + clear overlapping cards -> the bar returns to its one place at the
      //     free end of the dock's own row, 14px from the right and the bottom of the window
      // ----------------------------------------------------------------------
      const memoRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'memo',
        id: 'w60-sidedock-memo',
        text: '사이드독 회피 실측 메모\n\n- 우측 사이드독 고정 상태 유지\n- 디자인 바가 사이드독 왼쪽으로만 회피하는지 확인\n- 모든 카드와 상단 크롬바 겹침 0px² 검증',
        geometry: { x: 140, y: 160, width: 320, height: 220 },
      })
      assert.equal(memoRes.status, 200, `Memo creation failed: ${memoRes.text}`)
      assert.equal(memoRes.json?.ok, true)
      const MEMO_ID = memoRes.json.createdId || 'w60-sidedock-memo'

      // Pin real memo card into right #egd-side-dock and verify live Gecko dimensions
      const dockSetup = await firefox.callChrome(async (memoId) => {
        const memoCard = document.getElementById(memoId)
        if (!memoCard) throw new Error(`Memo card ${memoId} missing`)
        window.__egdesk.state.sideDock.setSide?.('right')
        window.__egdesk.state.sideDock.setWidth?.(340)
        const pinned = window.__egdesk.state.sideDock.pinCard(memoCard, { activate: true })
        window.__egdesk.state.sideDock.setCollapsed?.(false)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const dockEl = document.getElementById('egd-side-dock')
        const r = dockEl?.getBoundingClientRect?.()
        return {
          pinned: Boolean(pinned),
          isVisible: window.__egdesk.state.sideDock.isVisible(),
          isPinned: window.__egdesk.state.sideDock.isPinned(memoCard),
          side: window.__egdesk.state.sideDock.getSide(),
          vw: window.innerWidth,
          vh: window.innerHeight,
          dockRect: r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null,
        }
      }, MEMO_ID)

      assert.equal(dockSetup.pinned, true, '#A8-1: real memo card must pin into right Side-Dock')
      assert.equal(dockSetup.isVisible, true, '#A8-1: sideDock.isVisible() must be true')
      assert.equal(dockSetup.isPinned, true, '#A8-1: memo card must report isPinned === true')
      assert.equal(dockSetup.side, 'right', '#A8-1: Side-Dock must be anchored on the right')
      assert.ok(dockSetup.dockRect && dockSetup.dockRect.width >= 280, `Side-Dock width must be >= 280px (got ${JSON.stringify(dockSetup.dockRect)})`)
      assert.equal(dockSetup.vw, 1440, `Expected 1440 viewport width (got ${dockSetup.vw})`)
      assert.equal(dockSetup.vh, 900, `Expected 900 viewport height (got ${dockSetup.vh})`)

      // Place:
      //  (A) right-edge overlapping visual widget card squarely over default right-edge slot (x ≈ dockRect.left - 120, y ≈ 360)
      //  (B) top card whose body starts at y = 108 so its -32px Layer-2 chrome bar sits at y = 76..108
      //      (overlapping top-row candidate 60..106 ONLY through the -32px chrome headroom!)
      const overlapX = Math.round(dockSetup.dockRect.left - 120)
      const topCardX = Math.round(dockSetup.dockRect.left - 340)

      const a81OverlapCardRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: 'w60-a81-overlap-card',
        geometry: { x: overlapX, y: 360, width: 320, height: 190 },
        spec: {
          id: 'w60-spec-a81-overlap',
          widgetType: 'chart',
          variant: 'metrics',
          title: '우측 기본 슬롯 점유 카드',
          items: [
            { label: '기본 슬롯 점유', value: '활성', tone: 'primary' },
            { label: '사이드독 경계', value: `${Math.round(dockSetup.dockRect.left)}px`, tone: 'neutral' },
          ],
        },
      })
      assert.equal(a81OverlapCardRes.status, 200, `a81 overlap card failed: ${a81OverlapCardRes.text}`)

      const a81TopCardRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: 'w60-a81-top-headroom-card',
        geometry: { x: topCardX, y: 108, width: 320, height: 165 },
        spec: {
          id: 'w60-spec-a81-top-headroom',
          widgetType: 'chart',
          variant: 'metrics',
          title: '상단 32px 크롬 헤드룸 카드',
          items: [
            { label: '크롬 바 상단', value: 'y=76px', tone: 'good' },
            { label: '본문 시작', value: 'y=108px', tone: 'neutral' },
          ],
        },
      })
      assert.equal(a81TopCardRes.status, 200, `a81 top headroom card failed: ${a81TopCardRes.text}`)

      const a81AvoidReport = await firefox.callChrome(async (targetOverlapX, targetTopX) => {
        const overlapCard = document.getElementById('w60-a81-overlap-card')
        const topCard = document.getElementById('w60-a81-top-headroom-card')
        // Position the cards squarely over the default design-bar slot and top-row -32px chrome headroom
        // (simulating user drag/reposition at 1.0x zoom after annotate's initial auto-avoid nudge)
        if (topCard) {
          topCard.style.left = `${targetTopX}px`
          topCard.style.top = '108px'
        }
        if (overlapCard) {
          overlapCard.style.left = `${targetOverlapX}px`
          overlapCard.style.top = '360px'
        }
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        window.__egdesk.state.cardChromeLayer?.syncNow?.()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        window.__egdesk.state.canvasDesignBar.syncClearance({ immediate: true })
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const toBox = (el) => {
          const r = el?.getBoundingClientRect?.()
          if (!r || r.width < 1 || r.height < 1) return null
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const bar = document.getElementById('egd-canvas-design-bar')
        const dock = document.getElementById('egd-side-dock')
        const barRect = toBox(bar)
        const dockRect = toBox(dock)
        const avoidMode = bar?.dataset?.egdAvoid || ''
        const avoidRightProp = bar?.style?.getPropertyValue('--egd-design-bar-avoid-right')?.trim() || ''
        const computedRight = bar ? getComputedStyle(bar).right : ''

        const visibleCards = Array.from(
          document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card:not(.egd-card-collapsed, .egd-side-dock-card)'),
        ).map(c => {
          const rect = toBox(c)
          return {
            id: c.id,
            rect,
            chromeHeadroomRect: rect ? { left: rect.left, top: Math.max(0, rect.top - 32), right: rect.right, bottom: rect.top } : null,
          }
        }).filter(c => c.rect)

        const chromeBars = Array.from(
          document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-bar'),
        ).map(cb => ({
          forCard: cb.dataset?.cardId || cb.closest?.('[data-card-id]')?.dataset?.cardId || '',
          rect: toBox(cb),
        })).filter(cb => cb.rect)

        return {
          chromeLayerAttr: document.documentElement.getAttribute('data-egd-card-chrome-layer'),
          avoidMode,
          avoidRightProp,
          computedRight,
          barRect,
          dockRect,
          visibleCards,
          chromeBars,
        }
      }, overlapX, topCardX)

      assert.equal(a81AvoidReport.chromeLayerAttr, '1', '#A8-1: Layer-2 card chrome layer must be active')
      assert.ok(
        a81AvoidReport.avoidMode.length > 0,
        `#A8-1: #egd-canvas-design-bar must relocate when default slot is occluded (got "${a81AvoidReport.avoidMode}", report=${JSON.stringify(a81AvoidReport)})`,
      )
      assert.notEqual(
        a81AvoidReport.avoidMode,
        'top-row',
        `#A8-1: -32px chrome headroom at y=76..108 MUST reject top-row (got "${a81AvoidReport.avoidMode}", chromeBars=${JSON.stringify(a81AvoidReport.chromeBars)})`,
      )
      assert.ok(a81AvoidReport.barRect, '#A8-1: #egd-canvas-design-bar must be visible with non-empty rect')
      assert.ok(a81AvoidReport.dockRect, '#A8-1: #egd-side-dock must be visible with non-empty rect')

      if (a81AvoidReport.avoidMode !== 'left-edge') {
        assert.match(
          a81AvoidReport.avoidRightProp,
          /^\d+px$/,
          `#A8-1: right-anchored avoidance "${a81AvoidReport.avoidMode}" MUST set --egd-design-bar-avoid-right (got "${a81AvoidReport.avoidRightProp}")`,
        )
        assert.ok(
          a81AvoidReport.barRect.right <= a81AvoidReport.dockRect.left - 8,
          `#A8-1: #egd-canvas-design-bar right (${a81AvoidReport.barRect.right}) MUST sit <= dockRect.left - 8 (${a81AvoidReport.dockRect.left - 8}) - NEVER teleport onto open Side-Dock!`,
        )
      }
      assert.equal(
        rectOverlapAreaPx2(a81AvoidReport.barRect, a81AvoidReport.dockRect),
        0,
        `#A8-1: 0px² overlap required between #egd-canvas-design-bar and #egd-side-dock`,
      )
      for (const vc of a81AvoidReport.visibleCards) {
        assert.equal(
          rectOverlapAreaPx2(a81AvoidReport.barRect, vc.rect),
          0,
          `#A8-1: 0px² overlap required between #egd-canvas-design-bar and visible card ${vc.id} (bar=${JSON.stringify(a81AvoidReport.barRect)}, card=${JSON.stringify(vc.rect)})`,
        )
        assert.equal(
          rectOverlapAreaPx2(a81AvoidReport.barRect, vc.chromeHeadroomRect),
          0,
          `#A8-1: 0px² overlap required between #egd-canvas-design-bar and -32px chrome headroom of card ${vc.id}`,
        )
      }
      for (const cb of a81AvoidReport.chromeBars) {
        assert.equal(
          rectOverlapAreaPx2(a81AvoidReport.barRect, cb.rect),
          0,
          `#A8-1: 0px² overlap required between #egd-canvas-design-bar and live Layer-2 chrome bar (${JSON.stringify(cb)})`,
        )
      }

      // #W60-1 Real-User Live Side-Dock Resize Proof:
      // Widening #egd-side-dock (340px -> 440px) MUST automatically reschedule design-bar clearance
      // via Side-Dock onLayoutChange WITHOUT requiring a manual syncClearance() call,
      // keeping designBarRect.right <= newDockRect.left - 8 (0px² overlap against widened Side-Dock)!
      const w601ResizeReport = await firefox.callChrome(async () => {
        window.__egdesk.state.sideDock.setWidth?.(440)
        // Wait 3 rAFs so automatic scheduleClearance({ force: true }) runs without manual syncClearance()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))
        const toBox = (el) => {
          const r = el?.getBoundingClientRect?.()
          if (!r || r.width < 1 || r.height < 1) return null
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const bar = document.getElementById('egd-canvas-design-bar')
        const dock = document.getElementById('egd-side-dock')
        return {
          avoidMode: bar?.dataset?.egdAvoid || '',
          avoidRightProp: bar?.style?.getPropertyValue('--egd-design-bar-avoid-right')?.trim() || '',
          barRect: toBox(bar),
          dockRect: toBox(dock),
        }
      })

      assert.ok(w601ResizeReport.dockRect && w601ResizeReport.dockRect.width >= 430, `#W60-1: Side-Dock must widen to ~440px (got ${JSON.stringify(w601ResizeReport.dockRect)})`)
      if (w601ResizeReport.avoidMode && w601ResizeReport.avoidMode !== 'left-edge') {
        assert.ok(
          w601ResizeReport.barRect.right <= w601ResizeReport.dockRect.left - 8,
          `#W60-1: Widening #egd-side-dock MUST auto-shift #egd-canvas-design-bar left of new dockRect.left (${w601ResizeReport.dockRect.left}) without manual syncClearance (got barRect=${JSON.stringify(w601ResizeReport.barRect)}, avoidRight=${w601ResizeReport.avoidRightProp})`,
        )
      }
      assert.equal(
        rectOverlapAreaPx2(w601ResizeReport.barRect, w601ResizeReport.dockRect),
        0,
        `#W60-1: 0px² overlap required after widening #egd-side-dock (bar=${JSON.stringify(w601ResizeReport.barRect)}, dock=${JSON.stringify(w601ResizeReport.dockRect)})`,
      )

      // Collapse/close #egd-side-dock and clear overlapping cards -> the tools leave the slot they had beside the Side-Dock and lie again, by themselves,
      // in their one place: the free end of the dock's own row. (Until 2026-12-24 that place was the middle of the right edge, with no data-egd-avoid.)
      const a81ResetReport = await firefox.callChrome(async (memoId) => {
        for (const id of ['w60-a81-overlap-card', 'w60-a81-top-headroom-card']) {
          const card = document.getElementById(id)
          if (card) {
            try { window.__egdesk.cardRuntime.closeCard(card) } catch { card.remove() }
          }
        }
        window.__egdesk.state.sideDock.setCollapsed?.(true)
        window.__egdesk.state.sideDock.removeTab?.(memoId, { restoreCard: false })
        window.__egdesk.state.cardChromeLayer?.syncNow?.()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))

        const bar = document.getElementById('egd-canvas-design-bar')
        const autoResetAvoidMode = bar?.dataset?.egdAvoid || ''
        const autoResetAvoidRightProp = bar?.style?.getPropertyValue('--egd-design-bar-avoid-right')?.trim() || ''
        const toBox = (el) => {
          const box = el?.getBoundingClientRect?.()
          return box && box.width >= 1 && box.height >= 1
            ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height }
            : null
        }
        const autoResetBarRect = toBox(bar)

        window.__egdesk.state.canvasDesignBar.syncClearance({ immediate: true })
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        return {
          sideDockVisible: window.__egdesk.state.sideDock.isVisible(),
          autoResetAvoidMode,
          autoResetAvoidRightProp,
          autoResetBarRect,
          avoidMode: bar?.dataset?.egdAvoid || '',
          avoidRightProp: bar?.style?.getPropertyValue('--egd-design-bar-avoid-right')?.trim() || '',
          avoidTopProp: bar?.style?.getPropertyValue('--egd-design-bar-avoid-top')?.trim() || '',
          avoidBottomProp: bar?.style?.getPropertyValue('--egd-design-bar-avoid-bottom')?.trim() || '',
          ariaOrientation: bar?.getAttribute('aria-orientation') || '',
          barRect: toBox(bar),
          dockRect: toBox(document.getElementById('egd-dock')),
          vw: window.innerWidth,
          vh: window.innerHeight,
        }
      }, MEMO_ID)

      assert.equal(a81ResetReport.sideDockVisible, false, '#A8-1 reset: Side-Dock must be closed/hidden')
      assert.notEqual(w601ResizeReport.avoidMode, 'bottom-row', '#W60-1 auto-reset: beside the open Side-Dock the row is too short, so the tools must have had another slot to come back from')
      assert.equal(a81ResetReport.autoResetAvoidMode, 'bottom-row', '#W60-1 auto-reset: Side-Dock close/collapse must bring the tools back to the dock\'s own row without manual syncClearance')
      assert.equal(a81ResetReport.autoResetAvoidRightProp, '14px', '#W60-1 auto-reset: Side-Dock close/collapse must give back the room --egd-design-bar-avoid-right kept for it without manual syncClearance')
      assert.equal(a81ResetReport.avoidMode, 'bottom-row', '#A8-1 reset: asked again, the tools must stay in their place')
      assert.equal(a81ResetReport.avoidRightProp, '14px', '#A8-1 reset: --egd-design-bar-avoid-right must keep no room for a closed Side-Dock')
      assert.equal(a81ResetReport.avoidTopProp, '', '#A8-1 reset: nothing of the slot beside the Side-Dock may be left')
      assert.equal(a81ResetReport.ariaOrientation, 'horizontal', '#A8-1 reset: the resting design bar lies in the row, so it must say it is horizontal')
      assert.deepEqual(a81ResetReport.barRect, a81ResetReport.autoResetBarRect, '#A8-1 reset: the tools must have been in their place before anyone asked')
      assert.ok(
        a81ResetReport.barRect && Math.abs((a81ResetReport.vw - a81ResetReport.barRect.right) - 14) <= 4,
        `#A8-1 reset: resting design bar right edge must return near vw - 14px (got right=${a81ResetReport.barRect?.right}, vw=${a81ResetReport.vw})`,
      )
      assert.ok(
        Math.abs((a81ResetReport.vh - a81ResetReport.barRect.bottom) - 14) <= 4,
        `#A8-1 reset: resting design bar must lie 14px over the bottom of the window (got bottom=${a81ResetReport.barRect.bottom}, vh=${a81ResetReport.vh})`,
      )
      assert.ok(
        a81ResetReport.dockRect && a81ResetReport.barRect.left >= a81ResetReport.dockRect.right + 48,
        `#A8-1 reset: the tools must leave the dock and its close button their room (dock=${JSON.stringify(a81ResetReport.dockRect)}, bar=${JSON.stringify(a81ResetReport.barRect)})`,
      )

      // ----------------------------------------------------------------------
      // Journey 2 & Journey 3:
      //   Mount ALL interactive Part II widgets via Bridge `/v1/desk/annotate`:
      //     - `approval` (status: 'pending', Korean action description)
      //     - 5+ rank branching `diagram:graph` (8 nodes, 5 ranks, branchingRankCount = 3 >= 2,
      //       interactive SVG nodes pointing to matrix / kpi / approval cards)
      //     - 6-rank linear `diagram:flow` (serpentine bands, 0 clipping)
      //     - `compare:matrix` with long Korean headers (0 horizontal/vertical overflow)
      //     - `chart:kpi` (`variant: 'kpi'` -> normalized `'metrics'`, multi-line Korean labels)
      // ----------------------------------------------------------------------
      const W_MATRIX = 'w60-card-matrix'
      const W_KPI = 'w60-card-kpi'
      const W_APPROVAL = 'w60-card-approval'
      const W_GRAPH = 'w60-card-graph'
      const W_FLOW = 'w60-card-flow'

      const matrixRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: W_MATRIX,
        geometry: { x: 535, y: 170, width: 660, height: 250 },
        spec: {
          id: 'w60-spec-matrix',
          widgetType: 'compare',
          variant: 'matrix',
          title: '사이드독 회피 및 위젯 상호작용 비교',
          columns: [
            '실시간 우측 사이드독 회피 배치 무결성',
            '다중 인터랙티브 위젯 키보드 응답 안정성',
          ],
          rows: [
            {
              label: '우측 도킹 회피',
              recommended: true,
              cells: [
                { text: '0px² 완전 회피', tone: 'good' },
                { text: '자동 좌표 동기화', tone: 'primary' },
              ],
            },
            {
              label: '긴 한글 헤더 줄바꿈',
              cells: [
                { text: '가로 잘림 0px', tone: 'good' },
                { text: '행 높이 자동 확장', tone: 'neutral' },
              ],
            },
            {
              label: '키보드 포커스 링',
              cells: [
                { text: 'SVG 노드 Enter 활성', tone: 'primary' },
                { text: '승인 배지 포커스 유지', tone: 'good' },
              ],
            },
          ],
        },
      })
      assert.equal(matrixRes.status, 200, `matrix widget annotate failed: ${matrixRes.text}`)

      const kpiRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: W_KPI,
        geometry: { x: 535, y: 476, width: 360, height: 350 },
        spec: {
          id: 'w60-spec-kpi',
          widgetType: 'chart',
          variant: 'kpi',
          title: '핵심 상호작용 품질 지표',
          subtitle: '실측 파이어폭스 1440x900 검증 결과',
          items: [
            { label: '사이드독 디자인바 충돌 면적', value: '0px²', delta: '우측 도킹 회피 통과', tone: 'good' },
            { label: '비동기 승인 실패 정직 복구율', value: '100%', delta: '대기 상태 즉시 복원', tone: 'primary' },
            { label: '5단계 분기 도식 키보드 활성', value: '즉시', delta: 'Enter·Space 검증 완료', tone: 'good' },
            { label: '상단 레일 더블클릭 오작동 수', value: '0건', delta: '컨트롤 보호 정상', tone: 'neutral' },
          ],
        },
      })
      assert.equal(kpiRes.status, 200, `kpi widget annotate failed: ${kpiRes.text}`)

      const approvalRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: W_APPROVAL,
        geometry: { x: 919, y: 476, width: 360, height: 350 },
        spec: {
          id: 'w60-spec-approval',
          widgetType: 'approval',
          title: '외부 품질 보고서 게시 승인',
          actionType: 'external-post',
          status: 'pending',
          requestId: 'req-w60-approval-01',
          headline: '사이드독 회피 및 위젯 실측 결과를 팀 채널에 게시합니다',
          targetLabel: 'EG-Desk 품질 보증 팀 채널',
          previewLines: [
            '1440x900 실측 파이어폭스 사이드독 회피 0px² 확인',
            '승인 롤백 정직성 및 확정 타임스탬프 검증 포함',
          ],
          consequence: '승인하면 요약 지표와 스크린샷 링크가 팀 채널에 공유됩니다.',
          approveLabel: '승인',
          cancelLabel: '취소',
        },
      })
      assert.equal(approvalRes.status, 200, `approval widget annotate failed: ${approvalRes.text}`)

      // 5+ rank branching diagram:graph (8 nodes, 5 ranks, branchingRankCount = 3 >= 2)
      const graphRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: W_GRAPH,
        geometry: { x: 95, y: 170, width: 410, height: 760 },
        spec: {
          id: 'w60-spec-graph',
          widgetType: 'diagram',
          variant: 'graph',
          title: '5단계 분기 승인 파이프라인',
          nodes: [
            { id: 'g1', label: '요청 접수', tone: 'primary', cardId: W_MATRIX },
            { id: 'g2', label: '권한 검증', tone: 'neutral', cardId: W_KPI },
            { id: 'g3', label: '정책 감사', tone: 'neutral' },
            { id: 'g4', label: '위험 평가', tone: 'warn' },
            { id: 'g5', label: '자동 보정', tone: 'good' },
            { id: 'g6', label: '승인 대기', tone: 'primary', cardId: W_APPROVAL },
            { id: 'g7', label: '실행 확정', tone: 'good' },
            { id: 'g8', label: '감사 기록', tone: 'neutral' },
          ],
          edges: [
            { from: 'g1', to: 'g2' },
            { from: 'g1', to: 'g3' },
            { from: 'g2', to: 'g4' },
            { from: 'g3', to: 'g4' },
            { from: 'g4', to: 'g5' },
            { from: 'g4', to: 'g6' },
            { from: 'g5', to: 'g7' },
            { from: 'g6', to: 'g7' },
            { from: 'g6', to: 'g8' },
          ],
        },
      })
      assert.equal(graphRes.status, 200, `branching diagram:graph annotate failed: ${graphRes.text}`)

      // 6-rank linear diagram:flow (compact serpentine bands, 0 clipping) placed cleanly beside graph/matrix during audit
      const flowRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: W_FLOW,
        geometry: { x: 535, y: 868, width: 580, height: 340 },
        spec: {
          id: 'w60-spec-flow',
          widgetType: 'diagram',
          variant: 'flow',
          title: '6단계 직렬 검증 파이프라인',
          nodes: [
            { id: 'f1', label: '1. 코드 수집', sublabel: '소스 확인', tone: 'primary' },
            { id: 'f2', label: '2. 정적 검사', sublabel: '규칙 검증', tone: 'neutral' },
            { id: 'f3', label: '3. 단위 테스트', sublabel: '회귀 차단', tone: 'good' },
            { id: 'f4', label: '4. 시각 감사', sublabel: '겹침 0건', tone: 'good' },
            { id: 'f5', label: '5. 승인 확인', sublabel: '영수증 기록', tone: 'warn' },
            { id: 'f6', label: '6. 배포 완료', sublabel: '격리 검증', tone: 'primary' },
          ],
          edges: [
            { from: 'f1', to: 'f2', label: '통과' },
            { from: 'f2', to: 'f3', label: '통과' },
            { from: 'f3', to: 'f4', label: '통과' },
            { from: 'f4', to: 'f5', label: '요청' },
            { from: 'f5', to: 'f6', label: '확정' },
          ],
        },
      })
      assert.equal(flowRes.status, 200, `6-rank linear diagram:flow annotate failed: ${flowRes.text}`)

      // ----------------------------------------------------------------------
      // Execute Journey 2 (Async P7-Honest Approval Rollback + Real Click Approval)
      // ----------------------------------------------------------------------
      const approvalReport = await firefox.callChrome(async (apprCardId) => {
        const apprCard = document.getElementById(apprCardId)
        const apprBody = apprCard?.querySelector('.egd-widget-card-body')
        if (!apprCard || !apprBody) throw new Error('Approval card body missing')

        const Widgets = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskVisualWidgets.sys.mjs')
        let mode = 'reject'
        let callCount = 0
        let pendingResolve = null
        let pendingReject = null

        const rendered = Widgets.renderVisualWidget(document, apprCard._widgetRecord, {
          onDecision: () => {
            callCount += 1
            return new Promise((resolve, reject) => {
              pendingResolve = resolve
              pendingReject = reject
            })
          },
        })
        if (!rendered.ok) throw new Error(`renderVisualWidget approval failed: ${rendered.error}`)
        apprBody.replaceChildren(rendered.element)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const receipt = apprCard.querySelector('[data-testid="wgt-approval-receipt"]')
        const statusGroup = apprCard.querySelector('.egd-widget-approval-status-group')
        const statusBadge = apprCard.querySelector('[data-testid="wgt-approval-status"]')
        const decidedAtEl = apprCard.querySelector('[data-testid="wgt-approval-decided-at"]')
        const errorEl = apprCard.querySelector('[data-testid="wgt-approval-error"]')
        const approveBtn = apprCard.querySelector('[data-testid="wgt-approval-approve"]')
        const cancelBtn = apprCard.querySelector('[data-testid="wgt-approval-cancel"]')

        const initial = {
          status: receipt.getAttribute('data-status'),
          statusText: statusBadge.textContent.trim(),
          ariaLive: statusGroup?.getAttribute('aria-live') || '',
          ariaAtomic: statusGroup?.getAttribute('aria-atomic') || '',
          approveText: approveBtn.textContent.trim(),
          decidedAtHidden: decidedAtEl.hidden,
          errorHidden: errorEl.hidden,
        }

        // Negative Path: click real 승인 button -> async handler rejects -> honest rollback to 'pending'
        approveBtn.focus()
        approveBtn.click()
        const midPending1 = {
          callCount,
          dataPending: receipt.getAttribute('data-pending'),
          ariaBusy: receipt.getAttribute('aria-busy'),
          statusText: statusBadge.textContent.trim(),
          approveDisabled: approveBtn.disabled,
          cancelDisabled: cancelBtn.disabled,
        }
        pendingReject(new Error('Simulated bridge rejection'))
        await new Promise(r => setTimeout(r, 30))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const errRect = errorEl.getBoundingClientRect()
        const afterReject = {
          status: receipt.getAttribute('data-status'),
          widgetStatus: rendered.widget.status,
          dataPending: receipt.getAttribute('data-pending'),
          ariaBusy: receipt.getAttribute('aria-busy'),
          statusText: statusBadge.textContent.trim(),
          statusAriaLive: statusGroup?.getAttribute('aria-live') || '',
          errorHidden: errorEl.hidden,
          errorRole: errorEl.getAttribute('role') || '',
          errorAriaLive: errorEl.getAttribute('aria-live') || '',
          errorText: errorEl.textContent.trim(),
          errorVisibleHeight: Math.round(errRect.height),
          approveDisabled: approveBtn.disabled,
          cancelDisabled: cancelBtn.disabled,
          approveHidden: approveBtn.hidden,
          cancelHidden: cancelBtn.hidden,
          approveText: approveBtn.textContent.trim(),
          decidedAtHidden: decidedAtEl.hidden,
          activeElementIsApproveBtn: document.activeElement === approveBtn,
          activeElementInWidget: apprCard.contains(document.activeElement),
        }

        // Positive Path: click real 승인 button -> async handler resolves cleanly -> settled 'approved' + decidedAt
        mode = 'resolve'
        approveBtn.focus()
        approveBtn.click()
        const midPending2 = {
          callCount,
          dataPending: receipt.getAttribute('data-pending'),
          approveText: approveBtn.textContent.trim(),
        }
        const decidedTs = Date.UTC(2026, 11, 17, 5, 45, 0)
        pendingResolve({ ok: true, decidedAt: decidedTs })
        await new Promise(r => setTimeout(r, 30))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        apprCard._widgetRecord = rendered.widget
        const decidedRect = decidedAtEl.getBoundingClientRect()
        const afterApprove = {
          mode,
          status: receipt.getAttribute('data-status'),
          widgetStatus: rendered.widget.status,
          dataPending: receipt.getAttribute('data-pending'),
          ariaBusy: receipt.getAttribute('aria-busy'),
          statusText: statusBadge.textContent.trim(),
          statusAriaLive: statusGroup?.getAttribute('aria-live') || '',
          decidedAtTag: decidedAtEl.tagName.toLowerCase(),
          decidedAtHidden: decidedAtEl.hidden,
          decidedAtText: decidedAtEl.textContent.trim(),
          decidedAtDatetime: decidedAtEl.getAttribute('datetime') || '',
          decidedAtVisibleWidth: Math.round(decidedRect.width),
          decidedAtVisibleHeight: Math.round(decidedRect.height),
          errorHidden: errorEl.hidden,
          approveDisabled: approveBtn.disabled,
          approveText: approveBtn.textContent.trim(),
          cancelDisabled: cancelBtn.disabled,
          cancelHidden: cancelBtn.hidden,
          activeElementIsStatusBadge: document.activeElement === statusBadge,
          activeElementInWidget: apprCard.contains(document.activeElement),
          activeElementIsBodyOrRoot: document.activeElement === document.body || document.activeElement === document.documentElement,
        }

        return { initial, midPending1, afterReject, midPending2, afterApprove }
      }, W_APPROVAL)

      // Assert Journey 2 Negative Path (Honest Rollback)
      assert.equal(approvalReport.initial.status, 'pending')
      assert.equal(approvalReport.initial.ariaLive, 'polite')
      assert.equal(approvalReport.initial.approveText, '승인')
      assert.equal(approvalReport.midPending1.dataPending, 'true')
      assert.equal(approvalReport.midPending1.ariaBusy, 'true')
      assert.equal(approvalReport.midPending1.approveDisabled, true)
      assert.equal(approvalReport.midPending1.cancelDisabled, true)

      assert.equal(approvalReport.afterReject.status, 'pending', 'Rejected approval MUST honestly roll back to pending')
      assert.equal(approvalReport.afterReject.widgetStatus, 'pending', 'Widget record status MUST honestly stay pending on error')
      assert.equal(approvalReport.afterReject.statusText, '승인 대기')
      assert.equal(approvalReport.afterReject.statusAriaLive, 'polite')
      assert.equal(approvalReport.afterReject.errorHidden, false, 'Error message MUST be visible after rejection')
      assert.equal(approvalReport.afterReject.errorRole, 'alert')
      assert.ok(['polite', 'assertive'].includes(approvalReport.afterReject.errorAriaLive), `Error live region must have aria-live (got "${approvalReport.afterReject.errorAriaLive}")`)
      assert.ok(approvalReport.afterReject.errorText.length > 0 && approvalReport.afterReject.errorVisibleHeight > 0, 'Error message must render non-empty visible Korean copy')
      assert.equal(approvalReport.afterReject.approveDisabled, false, 'Approve button MUST re-enable after rollback')
      assert.equal(approvalReport.afterReject.cancelDisabled, false, 'Cancel button MUST re-enable after rollback')
      assert.equal(approvalReport.afterReject.approveHidden, false)
      assert.equal(approvalReport.afterReject.cancelHidden, false)
      assert.equal(approvalReport.afterReject.decidedAtHidden, true, 'decidedAt must remain hidden on rollback')
      assert.equal(approvalReport.afterReject.activeElementIsApproveBtn, true, 'Focus MUST remain usable on approve button after rollback')
      assert.equal(approvalReport.afterReject.activeElementInWidget, true)

      // Assert Journey 2 Positive Path (Real Click Approval -> decidedAt Settled)
      assert.equal(approvalReport.midPending2.callCount, 2)
      assert.equal(approvalReport.midPending2.dataPending, 'true')
      assert.equal(approvalReport.afterApprove.status, 'approved', 'Resolved approval MUST settle to approved')
      assert.equal(approvalReport.afterApprove.widgetStatus, 'approved')
      assert.equal(approvalReport.afterApprove.statusText, '승인 완료')
      assert.equal(approvalReport.afterApprove.statusAriaLive, 'polite')
      assert.equal(approvalReport.afterApprove.decidedAtTag, 'time')
      assert.equal(approvalReport.afterApprove.decidedAtHidden, false, 'decidedAt timestamp MUST be visible after approval')
      assert.ok(approvalReport.afterApprove.decidedAtText.length >= 5, `decidedAt formatted text must be visible (got "${approvalReport.afterApprove.decidedAtText}")`)
      assert.ok(approvalReport.afterApprove.decidedAtDatetime.startsWith('2026-12-17'), `decidedAt datetime attribute must match ISO timestamp (got "${approvalReport.afterApprove.decidedAtDatetime}")`)
      assert.ok(approvalReport.afterApprove.decidedAtVisibleWidth > 0 && approvalReport.afterApprove.decidedAtVisibleHeight > 0)
      assert.equal(approvalReport.afterApprove.errorHidden, true, 'Previous error must hide cleanly after approval succeeds')
      assert.equal(approvalReport.afterApprove.approveDisabled, true, 'Approve button must settle disabled')
      assert.equal(approvalReport.afterApprove.cancelHidden, true, 'Unchosen cancel button must hide on approval')
      assert.equal(approvalReport.afterApprove.activeElementIsStatusBadge, true, 'Focus MUST settle on status badge inside widget')
      assert.equal(approvalReport.afterApprove.activeElementInWidget, true, 'document.activeElement must stay inside widget')
      assert.equal(approvalReport.afterApprove.activeElementIsBodyOrRoot, false, 'Focus MUST NEVER drop to body or documentElement')

      // ----------------------------------------------------------------------
      // Execute Journey 3:
      //   - 5+ rank branching diagram:graph (layered 5 ranks preserved, interactive SVG
      //     nodes with tabindex="0" / role="button" / aria-label, visible focus outline,
      //     IME negative control, real Enter & Space activation)
      //   - 6-rank linear diagram:flow (compact serpentine bands, 0 clipping, >=11px text)
      //   - compare:matrix (long Korean headers wrapped cleanly, 0 horizontal/vertical clip)
      //   - chart:kpi (`variant: 'kpi'` -> normalized `'metrics'`, 0 clipping)
      //   - desk_audit_visual across ALL 5 mounted interactive widgets -> defectCount === 0
      // ----------------------------------------------------------------------
      const interactiveReport = await firefox.callChrome(async (graphId, flowId, matrixId, kpiId, apprId) => {
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        // 3a) 5+ rank branching diagram:graph checks + real keyboard focus/Enter/Space
        const graphCard = document.getElementById(graphId)
        const matrixCard = document.getElementById(matrixId)
        const kpiCard = document.getElementById(kpiId)
        const graphSvg = graphCard?.querySelector('.egd-widget-flow-svg')
        const graphBody = graphCard?.querySelector('.egd-widget-card-body')
        const graphNodeGroups = Array.from(graphSvg?.querySelectorAll('.egd-widget-flow-node[data-egd-va-id]') || [])
        const graphNodes = graphNodeGroups.map(g => {
          const r = g.querySelector('rect')
          return {
            id: g.getAttribute('data-egd-va-id'),
            x: Math.round(parseFloat(r?.getAttribute('x') || '0')),
            y: Math.round(parseFloat(r?.getAttribute('y') || '0')),
            tabindex: g.getAttribute('tabindex'),
            role: g.getAttribute('role'),
            ariaLabel: g.getAttribute('aria-label'),
            interactive: g.classList.contains('egd-widget-flow-node-interactive'),
          }
        })
        // Group nodes by distinct rank Y bands (within 4px tolerance)
        const distinctRanks = []
        for (const n of graphNodes) {
          const existing = distinctRanks.find(row => Math.abs(row.y - n.y) <= 4)
          if (existing) existing.ids.push(n.id)
          else distinctRanks.push({ y: n.y, ids: [n.id] })
        }
        distinctRanks.sort((a, b) => a.y - b.y)
        const branchingRankCount = distinctRanks.filter(r => r.ids.length > 1).length

        // Focus 1st interactive SVG node (g1 -> targets matrixCard)
        window.__egdesk.cardRuntime.focusCard(graphCard)
        const interactiveNodes = Array.from(graphSvg?.querySelectorAll('.egd-widget-flow-node-interactive[tabindex="0"][role="button"]') || [])
        const firstInteractive = interactiveNodes[0] || null
        const secondInteractive = interactiveNodes[1] || null

        let keyboardActivation = { found: false }
        if (firstInteractive && secondInteractive) {
          const activeBefore = window.__egdesk.state.activeEntityId
          const matrixZBefore = Number(matrixCard?.style?.zIndex || 0)

          firstInteractive.focus()
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
          const cs = getComputedStyle(firstInteractive)
          const focusMetrics = {
            activeIsFirstNode: document.activeElement === firstInteractive,
            matchesFocusVisible: firstInteractive.matches(':focus-visible'),
            outlineStyle: cs.outlineStyle,
            outlineWidth: cs.outlineWidth,
            outlineColor: cs.outlineColor,
            ariaLabel: firstInteractive.getAttribute('aria-label') || '',
          }

          // Negative control: IME composing Enter must NOT activate
          firstInteractive.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter',
            isComposing: true,
            keyCode: 229,
            bubbles: true,
            cancelable: true,
          }))
          const activeAfterIme = window.__egdesk.state.activeEntityId

          // Positive control 1: real Enter keydown activates g1 -> spotlights & focuses matrixCard!
          firstInteractive.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
          }))
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
          const activeAfterEnter = window.__egdesk.state.activeEntityId
          const matrixZAfter = Number(matrixCard?.style?.zIndex || 0)

          // Positive control 2: focus 2nd interactive node (g2 -> kpiCard), real Space keydown spotlights & focuses kpiCard!
          const kpiZBefore = Number(kpiCard?.style?.zIndex || 0)
          secondInteractive.focus()
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
          secondInteractive.dispatchEvent(new KeyboardEvent('keydown', {
            key: ' ',
            bubbles: true,
            cancelable: true,
          }))
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
          const activeAfterSpace = window.__egdesk.state.activeEntityId
          const kpiZAfter = Number(kpiCard?.style?.zIndex || 0)

          keyboardActivation = {
            found: true,
            interactiveCount: interactiveNodes.length,
            activeBefore,
            activeAfterIme,
            activeAfterEnter,
            matrixZBefore,
            matrixZAfter,
            activeAfterSpace,
            kpiZBefore,
            kpiZAfter,
            focusMetrics,
          }
        }

        // 3b) 6-rank linear diagram:flow serpentine & font checks
        const flowCard = document.getElementById(flowId)
        const flowBody = flowCard?.querySelector('.egd-widget-card-body')
        const flowSvg = flowCard?.querySelector('.egd-widget-flow-svg')
        const flowVb = (flowSvg?.getAttribute('viewBox') || '').trim().split(/\s+/).map(Number)
        const flowSvgRect = flowSvg?.getBoundingClientRect()
        const flowScale = (flowVb.length === 4 && flowVb[2] > 0 && flowVb[3] > 0 && flowSvgRect?.width > 0 && flowSvgRect?.height > 0)
          ? Math.min(flowSvgRect.width / flowVb[2], flowSvgRect.height / flowVb[3])
          : 1
        const flowNodes = Array.from(flowSvg?.querySelectorAll('.egd-widget-flow-node[data-egd-va-id]') || []).map(g => {
          const r = g.querySelector('rect')
          return {
            id: g.getAttribute('data-egd-va-id'),
            x: parseFloat(r?.getAttribute('x') || '0'),
            y: parseFloat(r?.getAttribute('y') || '0'),
          }
        })
        const flowTexts = Array.from(flowSvg?.querySelectorAll('text') || []).map(tx => {
          const authoredPx = parseFloat(getComputedStyle(tx).fontSize) || 0
          return {
            text: tx.textContent?.trim() || '',
            effectiveFontPx: Math.round(authoredPx * flowScale * 100) / 100,
          }
        })

        // 3c) compare:matrix long Korean header wrap + 0 clip
        const matrixBody = matrixCard?.querySelector('.egd-widget-card-body')
        const matrixHeaders = Array.from(matrixCard?.querySelectorAll('thead th') || []).slice(1).map(th => ({
          text: th.textContent?.trim() || '',
          wrapHeader: th.getAttribute('data-wrap-header'),
          scrollWidth: th.scrollWidth,
          clientWidth: th.clientWidth,
        }))

        // 3d) chart:kpi -> normalized variant: 'metrics' + 0 clip
        const kpiBody = kpiCard?.querySelector('.egd-widget-card-body')
        const kpiTiles = Array.from(kpiCard?.querySelectorAll('.egd-widget-metric-tile') || []).map(tile => ({
          scrollW: tile.scrollWidth,
          clientW: tile.clientWidth,
          scrollH: tile.scrollHeight,
          clientH: tile.clientHeight,
        }))

        return {
          graph: {
            nodeCount: graphNodes.length,
            rankCount: distinctRanks.length,
            branchingRankCount,
            distinctRanks,
            bodyClipX: graphBody ? Math.max(0, Math.round(graphBody.scrollWidth - graphBody.clientWidth)) : -1,
            bodyClipY: graphBody ? Math.max(0, Math.round(graphBody.scrollHeight - graphBody.clientHeight)) : -1,
            keyboardActivation,
          },
          flow: {
            nodes: flowNodes,
            texts: flowTexts,
            bodyClipX: flowBody ? Math.max(0, Math.round(flowBody.scrollWidth - flowBody.clientWidth)) : -1,
            bodyClipY: flowBody ? Math.max(0, Math.round(flowBody.scrollHeight - flowBody.clientHeight)) : -1,
          },
          matrix: {
            headers: matrixHeaders,
            bodyClipX: matrixBody ? Math.max(0, Math.round(matrixBody.scrollWidth - matrixBody.clientWidth)) : -1,
            bodyClipY: matrixBody ? Math.max(0, Math.round(matrixBody.scrollHeight - matrixBody.clientHeight)) : -1,
          },
          kpi: {
            datasetVariant: kpiCard?.dataset?.widgetVariant || '',
            recordVariant: kpiCard?._widgetRecord?.variant || '',
            tileCount: kpiTiles.length,
            barRowCount: kpiCard?.querySelectorAll('.egd-widget-bar-row')?.length || 0,
            tiles: kpiTiles,
            bodyClipX: kpiBody ? Math.max(0, Math.round(kpiBody.scrollWidth - kpiBody.clientWidth)) : -1,
            bodyClipY: kpiBody ? Math.max(0, Math.round(kpiBody.scrollHeight - kpiBody.clientHeight)) : -1,
          },
          approvalConnected: Boolean(document.getElementById(apprId)),
        }
      }, W_GRAPH, W_FLOW, W_MATRIX, W_KPI, W_APPROVAL)

      // Assert 5+ rank branching diagram:graph
      assert.ok(interactiveReport.graph.nodeCount >= 8, `Branching diagram:graph must have >= 8 nodes (got ${interactiveReport.graph.nodeCount})`)
      assert.ok(interactiveReport.graph.rankCount >= 5, `Branching diagram:graph must preserve >= 5 layered ranks (got ${interactiveReport.graph.rankCount}: ${JSON.stringify(interactiveReport.graph.distinctRanks)})`)
      assert.ok(interactiveReport.graph.branchingRankCount >= 2, `Branching diagram:graph must have branchingRankCount >= 2 (got ${interactiveReport.graph.branchingRankCount})`)
      assert.equal(interactiveReport.graph.bodyClipX, 0, 'diagram:graph must have 0 horizontal clip')
      assert.equal(interactiveReport.graph.bodyClipY, 0, 'diagram:graph must have 0 vertical clip')

      const ka = interactiveReport.graph.keyboardActivation
      assert.equal(ka.found, true, 'Interactive SVG nodes must be present in branching diagram:graph')
      assert.equal(ka.interactiveCount, 3, 'Expected 3 interactive SVG nodes with cardId')
      assert.equal(ka.focusMetrics.activeIsFirstNode, true, 'document.activeElement must be the focused SVG <g> node')
      assert.equal(ka.focusMetrics.matchesFocusVisible, true, 'Focused interactive SVG node must match :focus-visible')
      assert.notEqual(ka.focusMetrics.outlineStyle, 'none', `Focused interactive SVG node must render visible outline (got "${ka.focusMetrics.outlineStyle}")`)
      assert.notEqual(ka.focusMetrics.outlineWidth, '0px', 'Focused interactive SVG node outline width must be non-zero')
      assert.ok(ka.focusMetrics.ariaLabel.includes('요청 접수'), `Interactive SVG node must have Korean aria-label (got "${ka.focusMetrics.ariaLabel}")`)
      assert.equal(ka.activeAfterIme, ka.activeBefore, 'IME composing Enter MUST NOT trigger node activation')
      assert.equal(ka.activeAfterEnter, W_MATRIX, `Real keyboard Enter on g1 MUST spotlight/activate target card ${W_MATRIX} (got ${ka.activeAfterEnter})`)
      assert.ok(ka.matrixZAfter > ka.matrixZBefore, 'Enter activation must elevate target matrix card z-index')
      assert.equal(ka.activeAfterSpace, W_KPI, `Real keyboard Space on g2 MUST spotlight/activate target card ${W_KPI} (got ${ka.activeAfterSpace})`)
      assert.ok(ka.kpiZAfter > ka.kpiZBefore, 'Space activation must elevate target KPI card z-index')

      // Assert 6-rank linear diagram:flow serpentine bands + 0 clipping
      const flowById = new Map(interactiveReport.flow.nodes.map(n => [n.id, n]))
      assert.equal(flowById.size, 6, '6-rank linear diagram:flow must render all 6 nodes')
      const [f1, f2, f3, f4, f5, f6] = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'].map(id => flowById.get(id))
      assert.ok(f1.x < f2.x && f2.x < f3.x, `Flow Row 1 must progress L->R: ${JSON.stringify([f1, f2, f3])}`)
      assert.ok(Math.abs(f1.y - f2.y) <= 2 && Math.abs(f2.y - f3.y) <= 2, 'Flow Row 1 must share rank Y')
      assert.ok(f4.y > f3.y + 20, 'Flow Row 2 must sit below Row 1')
      assert.ok(f4.x > f5.x && f5.x > f6.x, `Flow Row 2 must follow serpentine R->L order: ${JSON.stringify([f4, f5, f6])}`)
      assert.equal(interactiveReport.flow.bodyClipX, 0, '6-rank diagram:flow must have 0 horizontal clip')
      assert.equal(interactiveReport.flow.bodyClipY, 0, '6-rank diagram:flow must have 0 vertical clip')
      for (const tx of interactiveReport.flow.texts) {
        assert.ok(tx.effectiveFontPx >= 11, `diagram:flow SVG text "${tx.text}" dropped below 11px (${tx.effectiveFontPx}px)`)
      }

      // Assert compare:matrix long Korean headers wrap cleanly + 0 clipping
      assert.equal(interactiveReport.matrix.headers.length, 2)
      assert.equal(interactiveReport.matrix.headers.some(h => h.wrapHeader === 'true'), true, 'Long Korean matrix header must set data-wrap-header="true"')
      for (const h of interactiveReport.matrix.headers) {
        assert.ok(h.scrollWidth <= h.clientWidth + 2, `Matrix header "${h.text}" clipped horizontally (${h.scrollWidth} > ${h.clientWidth} + 2)`)
      }
      assert.equal(interactiveReport.matrix.bodyClipX, 0, 'compare:matrix must have 0 horizontal clip')
      assert.equal(interactiveReport.matrix.bodyClipY, 0, 'compare:matrix must have 0 vertical clip')

      // Assert chart:kpi -> normalized variant: 'metrics' + 0 clipping
      assert.equal(interactiveReport.kpi.datasetVariant, 'metrics', 'chart:kpi must normalize to metrics on card dataset')
      assert.equal(interactiveReport.kpi.recordVariant, 'metrics', 'chart:kpi must normalize to metrics on widget record')
      assert.equal(interactiveReport.kpi.tileCount, 4)
      assert.equal(interactiveReport.kpi.barRowCount, 0)
      assert.equal(interactiveReport.kpi.bodyClipX, 0, 'chart:kpi must have 0 horizontal clip')
      assert.equal(interactiveReport.kpi.bodyClipY, 0, 'chart:kpi must have 0 vertical clip')
      for (const tm of interactiveReport.kpi.tiles) {
        assert.ok(tm.scrollW <= tm.clientW + 2, `KPI tile clipped horizontally: ${JSON.stringify(tm)}`)
        assert.ok(tm.scrollH <= tm.clientH + 2, `KPI tile clipped vertically: ${JSON.stringify(tm)}`)
      }

      // Run desk_audit_visual across ALL 5 mounted interactive widgets -> defectCount === 0
      const ALL_5_WIDGETS = [W_GRAPH, W_FLOW, W_MATRIX, W_KPI, W_APPROVAL]
      const visualAuditRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
        cardIds: ALL_5_WIDGETS,
        runDecisionAudit: false,
      })
      assert.equal(visualAuditRes.status, 200, `desk_audit_visual failed: ${visualAuditRes.text}`)
      assert.equal(visualAuditRes.json?.ok, true)
      assert.equal(
        visualAuditRes.json?.audit?.geometryAudit?.defectCount,
        0,
        `desk_audit_visual across all 5 interactive widgets MUST pass with defectCount === 0 (got ${JSON.stringify(visualAuditRes.json?.audit?.geometryAudit?.defects)})`,
      )

      // ----------------------------------------------------------------------
      // Journey 5: Flagship 1440x900 Visual Proof Screenshot
      //   Frame live #A8-1 open right #egd-side-dock (real pinned memo card) +
      //   relocated #egd-canvas-design-bar strictly LEFT of #egd-side-dock +
      //   settled interactive widgets (approval with decidedAt, compare:matrix,
      //   chart:kpi, branching diagram:graph) cleanly at 1440x900 with 0px² overlap!
      // ----------------------------------------------------------------------
      const flagshipMemoRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'memo',
        id: 'w60-flagship-sidedock-memo',
        text: 'Wave 60 실시간 검증 요약\n\n1. 우측 사이드독 고정 (#A8-1)\n   디자인 바가 사이드독 왼쪽으로 자동 회피\n   겹침 면적 0px² 실측 통과\n\n2. 승인 위젯 정직 롤백 & 확정\n   오류 시 대기 복원 -> 재승인 시 시각 기록\n\n3. 분기 도식 · 비교표 · KPI\n   키보드 포커스/Enter 및 시각 감사 0결함',
        geometry: { x: 140, y: 160, width: 320, height: 220 },
      })
      assert.equal(flagshipMemoRes.status, 200, `Flagship memo creation failed: ${flagshipMemoRes.text}`)
      const FLAGSHIP_MEMO_ID = flagshipMemoRes.json.createdId || 'w60-flagship-sidedock-memo'

      const flagshipGeometry = await firefox.callChrome(async (memoId, flowId, graphId, matrixId, kpiId, apprId) => {
        // Remove the extra 6-rank flow card from the 4-widget flagship frame (already audited above)
        const flowCard = document.getElementById(flowId)
        if (flowCard) {
          try { window.__egdesk.cardRuntime.closeCard(flowCard) } catch { flowCard.remove() }
        }

        // Open right Side-Dock at 320px with real pinned memo card
        const memoCard = document.getElementById(memoId)
        window.__egdesk.state.sideDock.setSide?.('right')
        window.__egdesk.state.sideDock.setWidth?.(320)
        window.__egdesk.state.sideDock.pinCard(memoCard, { activate: true })
        window.__egdesk.state.sideDock.setCollapsed?.(false)

        // Frame the 4 flagship settled widgets cleanly at zoom 0.84 strictly left of Side-Dock
        // and strictly right of #egd-preset-bag, with approval overlapping the design bar's
        // default resting right-edge slot (x=1038..1106, y=348..552) so #egd-canvas-design-bar
        // relocates to top-row strictly LEFT of #egd-side-dock with 0px² overlap everywhere!
        const place = (id, x, y, w, h) => {
          const c = document.getElementById(id)
          if (!c) return
          c.style.left = `${x}px`
          c.style.top = `${y}px`
          c.style.width = `${w}px`
          c.style.height = `${h}px`
        }
        place(graphId, 134, 172, 384, 756)
        place(matrixId, 542, 172, 720, 206)
        place(kpiId, 542, 486, 350, 354)
        place(apprId, 912, 486, 350, 354)

        // Clear any transient active-card quick-action pill by blurring focus back to canvas viewport
        try {
          if (document.activeElement && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur()
          }
          document.getElementById('egd-canvas-viewport')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
        } catch {}

        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 0.84 }, { immediate: true })
        window.__egdesk.state.cardChromeLayer?.syncNow?.()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        window.__egdesk.state.canvasDesignBar.syncClearance({ immediate: true })
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const toBox = (el) => {
          const r = el?.getBoundingClientRect?.()
          if (!r || r.width < 1 || r.height < 1) return null
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const bar = document.getElementById('egd-canvas-design-bar')
        const dock = document.getElementById('egd-side-dock')
        const presetBag = document.getElementById('egd-preset-bag')
        const bottomDock = document.getElementById('egd-dock')
        const zoomInd = document.getElementById('egd-zoom-indicator')
        const deskRail = document.getElementById('egd-desk-rail')
        const cards = [graphId, matrixId, kpiId, apprId].map(id => {
          const el = document.getElementById(id)
          return { id, rect: toBox(el) }
        })
        const chromeBars = Array.from(document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-bar'))
          .map(cb => ({ rect: toBox(cb) }))
          .filter(x => x.rect)

        return {
          vw: window.innerWidth,
          vh: window.innerHeight,
          sideDockVisible: window.__egdesk.state.sideDock.isVisible(),
          avoidMode: bar?.dataset?.egdAvoid || '',
          avoidRightProp: bar?.style?.getPropertyValue('--egd-design-bar-avoid-right')?.trim() || '',
          barRect: toBox(bar),
          dockRect: toBox(dock),
          presetBagRect: toBox(presetBag),
          bottomDockRect: toBox(bottomDock),
          zoomIndRect: toBox(zoomInd),
          deskRailRect: toBox(deskRail),
          cards,
          chromeBars,
        }
      }, FLAGSHIP_MEMO_ID, W_FLOW, W_GRAPH, W_MATRIX, W_KPI, W_APPROVAL)

      assert.equal(flagshipGeometry.vw, 1440)
      assert.equal(flagshipGeometry.vh, 900)
      assert.equal(flagshipGeometry.sideDockVisible, true)
      assert.ok(flagshipGeometry.avoidMode.length > 0, `Flagship shot must show relocated design bar (got "${flagshipGeometry.avoidMode}")`)
      if (flagshipGeometry.avoidMode !== 'left-edge') {
        assert.match(flagshipGeometry.avoidRightProp, /^\d+px$/, 'Flagship shot must set --egd-design-bar-avoid-right')
        assert.ok(
          flagshipGeometry.barRect.right <= flagshipGeometry.dockRect.left - 8,
          `Flagship shot: designBarRect.right (${flagshipGeometry.barRect.right}) MUST sit <= dockRect.left - 8 (${flagshipGeometry.dockRect.left - 8})`,
        )
      }
      assert.equal(rectOverlapAreaPx2(flagshipGeometry.barRect, flagshipGeometry.dockRect), 0, 'Flagship shot: 0px² design-bar vs Side-Dock overlap')
      for (const c of flagshipGeometry.cards) {
        assert.ok(c.rect, `Flagship card ${c.id} must have visible rect`)
        assert.equal(rectOverlapAreaPx2(flagshipGeometry.barRect, c.rect), 0, `Flagship shot: 0px² design-bar vs ${c.id}`)
        assert.equal(rectOverlapAreaPx2(c.rect, flagshipGeometry.dockRect), 0, `Flagship shot: 0px² ${c.id} vs Side-Dock`)
        assert.equal(rectOverlapAreaPx2(c.rect, flagshipGeometry.presetBagRect), 0, `Flagship shot: 0px² ${c.id} vs #egd-preset-bag (card=${JSON.stringify(c.rect)}, bag=${JSON.stringify(flagshipGeometry.presetBagRect)})`)
        assert.equal(rectOverlapAreaPx2(c.rect, flagshipGeometry.bottomDockRect), 0, `Flagship shot: 0px² ${c.id} vs #egd-dock`)
        assert.equal(rectOverlapAreaPx2(c.rect, flagshipGeometry.zoomIndRect), 0, `Flagship shot: 0px² ${c.id} vs #egd-zoom-indicator`)
        assert.equal(rectOverlapAreaPx2(c.rect, flagshipGeometry.deskRailRect), 0, `Flagship shot: 0px² ${c.id} vs #egd-desk-rail`)
      }
      for (let i = 0; i < flagshipGeometry.cards.length; i++) {
        for (let j = i + 1; j < flagshipGeometry.cards.length; j++) {
          assert.equal(
            rectOverlapAreaPx2(flagshipGeometry.cards[i].rect, flagshipGeometry.cards[j].rect),
            0,
            `Flagship shot: 0px² card-to-card overlap (${flagshipGeometry.cards[i].id} vs ${flagshipGeometry.cards[j].id})`,
          )
        }
      }
      for (const cb of flagshipGeometry.chromeBars) {
        assert.equal(rectOverlapAreaPx2(flagshipGeometry.barRect, cb.rect), 0, 'Flagship shot: 0px² design-bar vs chrome bar')
      }

      const proofShot = await firefox.takeChromeScreenshot(PROOF_PNG_NAME)
      assert.equal(proofShot.width, 1440, `Flagship PNG width must be 1440 (got ${proofShot.width})`)
      assert.equal(proofShot.height, 900, `Flagship PNG height must be 900 (got ${proofShot.height})`)
      assert.ok(proofShot.bytes > 80 * 1024, `Flagship PNG must be > 80KB (got ${proofShot.bytes} bytes)`)

      // ----------------------------------------------------------------------
      // Journey 4: Live Real-Firefox #egd-desk-rail Double-Click Fit-to-Screen
      //            Exclusion Guard (Wave 43)
      //   - Double-click on .egd-rail-search, .egd-rail-switcher, #egd-window-controls
      //     MUST NOT trigger Fit-to-Screen (_egdFitActionSeq / _egdFitRestoreBounds unchanged)
      //   - Double-click on empty #egd-desk-rail background triggers Fit-to-Screen cleanly
      //     without throwing or race errors
      // ----------------------------------------------------------------------
      const railDblReport = await firefox.callChrome(async () => {
        const rail = document.getElementById('egd-desk-rail')
        const searchWrap = rail?.querySelector('.egd-rail-search')
        const searchChild = searchWrap?.querySelector('input, button') || searchWrap
        const switcher = rail?.querySelector('.egd-rail-switcher')
        const switcherLabel = switcher?.querySelector('.egd-rail-agenda-name') || switcher
        const winControls = document.getElementById('egd-window-controls')
        const winCtrlBtn = winControls?.querySelector('button') || winControls
        if (!rail || !searchWrap || !switcher || !winControls) {
          return {
            found: false,
            hasRail: Boolean(rail),
            hasSearch: Boolean(searchWrap),
            hasSwitcher: Boolean(switcher),
            hasWinControls: Boolean(winControls),
          }
        }

        // Reset any prior fit restore bounds so assertions are deterministic
        window.__egdesk.state._egdFitRestoreBounds = null
        window.__egdesk.state._egdFitActionAt = 0

        const snap = () => ({
          seq: window.__egdesk.state._egdFitActionSeq || 0,
          hasRestoreBounds: Boolean(window.__egdesk.state._egdFitRestoreBounds),
          outerW: window.outerWidth,
          outerH: window.outerHeight,
          fullScreen: window.fullScreen === true,
        })
        const before = snap()

        const fireDbl = (target, button = 0) => {
          const ev = new MouseEvent('dblclick', { bubbles: true, cancelable: true, button })
          target.dispatchEvent(ev)
          return ev.defaultPrevented
        }

        // Negative 1: .egd-rail-search & its child
        const searchPrevented = fireDbl(searchWrap)
        const searchChildPrevented = fireDbl(searchChild)
        await new Promise(r => requestAnimationFrame(r))
        const afterSearch = snap()

        // Negative 2: .egd-rail-switcher & its label child
        const switcherPrevented = fireDbl(switcher)
        const switcherLabelPrevented = fireDbl(switcherLabel)
        await new Promise(r => requestAnimationFrame(r))
        const afterSwitcher = snap()

        // Negative 3: #egd-window-controls & its button child
        const winControlsPrevented = fireDbl(winControls)
        const winCtrlBtnPrevented = fireDbl(winCtrlBtn)
        await new Promise(r => requestAnimationFrame(r))
        const afterWinControls = snap()

        // Positive: empty #egd-desk-rail background double-click triggers Fit-to-Screen cleanly
        const emptyRailPrevented = fireDbl(rail, 0)
        // Wait past 80ms fallback timer & 120ms debounce to prove zero timer/race errors
        await new Promise(r => setTimeout(r, 180))
        const afterEmptyRail = snap()

        return {
          found: true,
          before,
          searchPrevented,
          searchChildPrevented,
          afterSearch,
          switcherPrevented,
          switcherLabelPrevented,
          afterSwitcher,
          winControlsPrevented,
          winCtrlBtnPrevented,
          afterWinControls,
          emptyRailPrevented,
          afterEmptyRail,
        }
      })

      assert.equal(railDblReport.found, true, `All #egd-desk-rail controls must be present: ${JSON.stringify(railDblReport)}`)
      // Excluded controls MUST NOT trigger Fit-to-Screen
      assert.equal(railDblReport.searchPrevented, false, '.egd-rail-search dblclick must NOT trigger fit')
      assert.equal(railDblReport.searchChildPrevented, false, '.egd-rail-search child dblclick must NOT trigger fit')
      assert.equal(railDblReport.afterSearch.seq, railDblReport.before.seq, '.egd-rail-search dblclick must NOT increment _egdFitActionSeq')
      assert.equal(railDblReport.afterSearch.hasRestoreBounds, false, '.egd-rail-search dblclick must NOT set _egdFitRestoreBounds')

      assert.equal(railDblReport.switcherPrevented, false, '.egd-rail-switcher dblclick must NOT trigger fit')
      assert.equal(railDblReport.switcherLabelPrevented, false, '.egd-rail-switcher child dblclick must NOT trigger fit')
      assert.equal(railDblReport.afterSwitcher.seq, railDblReport.before.seq, '.egd-rail-switcher dblclick must NOT increment _egdFitActionSeq')
      assert.equal(railDblReport.afterSwitcher.hasRestoreBounds, false, '.egd-rail-switcher dblclick must NOT set _egdFitRestoreBounds')

      assert.equal(railDblReport.winControlsPrevented, false, '#egd-window-controls dblclick must NOT trigger fit')
      assert.equal(railDblReport.winCtrlBtnPrevented, false, '#egd-window-controls button dblclick must NOT trigger fit')
      assert.equal(railDblReport.afterWinControls.seq, railDblReport.before.seq, '#egd-window-controls dblclick must NOT increment _egdFitActionSeq')
      assert.equal(railDblReport.afterWinControls.hasRestoreBounds, false, '#egd-window-controls dblclick must NOT set _egdFitRestoreBounds')

      // Empty #egd-desk-rail background MUST trigger Fit-to-Screen cleanly without OS fullscreen
      assert.equal(railDblReport.emptyRailPrevented, true, 'Empty #egd-desk-rail dblclick MUST be handled (defaultPrevented === true)')
      assert.equal(railDblReport.afterEmptyRail.seq, railDblReport.before.seq + 1, 'Empty #egd-desk-rail dblclick MUST increment _egdFitActionSeq')
      assert.equal(railDblReport.afterEmptyRail.fullScreen, false, 'Fit-to-Screen MUST NOT enter macOS native fullscreen')

      t.diagnostic(
        `[Wave 60 Real-Firefox E2E PASS] total=${Date.now() - t0}ms bridgeBoot=${stack.bridgeBootMs}ms ffBoot=${stack.ffBootMs}ms `
        + `a81Avoid=${a81AvoidReport.avoidMode} avoidRight=${a81AvoidReport.avoidRightProp} `
        + `flagshipAvoid=${flagshipGeometry.avoidMode} proofPng=${proofShot.path} (${proofShot.width}x${proofShot.height}, ${proofShot.bytes}B)`,
      )
    } finally {
      const { uncaught, consoleScriptErrors } = await stack.teardown()
      assert.deepEqual(uncaught, [], `Wave 60 must have 0 uncaught Firefox window errors: ${JSON.stringify(uncaught)}`)
      assert.deepEqual(consoleScriptErrors, [], `Wave 60 must have 0 Firefox nsIScriptError console errors: ${JSON.stringify(consoleScriptErrors)}`)
    }
  },
)
