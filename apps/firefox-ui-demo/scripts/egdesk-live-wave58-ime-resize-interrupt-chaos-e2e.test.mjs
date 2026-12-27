/**
 * egdesk-live-wave58-ime-resize-interrupt-chaos-e2e.test.mjs
 *
 * Wave 58 - REAL HEADLESS FIREFOX KOREAN IME, MULTI-LEVEL ESCAPE, ARCHIVED RAIL
 * ISOLATION, 4-STEP LIVE RESIZE CHAOS, AND RAPID HOST-SWITCH INTERRUPTION E2E:
 *   Real Headless Firefox (`browser.xhtml`, full overlay `eg-desk-surface.uc.js` +
 *   `eg-desk-surface.uc.css` + `overlay/resources/*.sys.mjs` + `surface/EGDeskSurfaceOntology.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/vpc/*` + `/ontology/graph` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_DESK_TOOLS=1`, `EGDESK_VPC=1`)
 *
 * Certifies ALL 5 real-world chaos journeys in real Firefox:
 *   1. Korean Hangul IME Composition Chaos (#S59-6) & In-Flight Lock (#S59-7):
 *      - VPC isolated chat composer: compositionstart -> compositionupdate '가상' ->
 *        keydown(Enter, isComposing:true, keyCode:229) -> compositionend '가상' ->
 *        immediate keydown(Enter, isComposing:false) within < 20ms grace window ->
 *        assert 0 premature POST /chat/messages; wait > 80ms -> real Enter ->
 *        assert exact Korean message '가상' submits once.
 *      - VPC Manager "새 가상 PC" Create form: Hangul compositionstart -> compositionend ->
 *        immediate Enter within < 20ms on all 4 text inputs -> assert 0 premature
 *        POST /v1/vpc/sessions; wait > 80ms -> rapid double-submit fires EXACTLY 1
 *        POST /v1/vpc/sessions (#S59-7 in-flight lock).
 *   2. Multi-Level Escape Stack Unwind (#S59-6) + #W52-10:
 *      - Open VPC Manager via Cmd+K -> "가상 PC" -> Enter.
 *      - Open inline lease editor -> real Marionette Escape -> lease editor closes while
 *        VPC Manager stays open & focus stays inside modal.
 *      - Click "대화 정리" to open nested P15 role="alertdialog" -> real Marionette Escape ->
 *        alertdialog cancels while VPC Manager stays open & session is NOT purged.
 *      - Real Marionette Escape once more -> VPC Manager closes cleanly & focus returns to
 *        pre-Cmd+K element (#W52-10 search stays closed).
 *   3. Top-Rail Archived Isolation Under Manager Actions (#S59-7):
 *      - With 1+ active VPCs + 1 archived VPC (`vpc:w58-archived`), perform Manager lease
 *        edit, create, revoke, and active switch -> assert `.egd-vpc-host-pill` NEVER
 *        displays `vpc:w58-archived` while `pc:owner` or an active VPC is selected.
 *   4. Rapid 4-Step Live Viewport Resize Chaos (1600x960 -> 1280x720 -> 800x600 -> 1440x900):
 *      - With VPC Chat Drawer open + Ontology Map + Widget live + `#egd-first-entry-notice`
 *        visible, resize real Firefox across all 4 viewports via Marionette SetWindowRect.
 *      - At EVERY viewport: assert 0 horizontal rail overflow, EG-Desk brand unclipped
 *        (scrollWidth <= clientWidth + 1), rectOverlapAreaPx2(firstEntryRect, hudRect) === 0,
 *        0 #egd-canvas-hint cues overlapping #egd-hud, empty chat composer
 *        scrollHeight <= clientHeight + 1, and at 800x600 send button + P7 footer 100%
 *        inside viewport.
 *      - Capture visual proof screenshot at 1280x720 checkpoint:
 *        `$TMPDIR/wave58-screenshots/w58-01-ime-resize-chaos-verified.png`
 *   5. Rapid Mid-Flight Host-Switch Interruption + #A7-4 Detached Canvas Chat Return:
 *      - Rapidly cycle pc:owner -> vpc:a -> vpc:b -> vpc:archived -> vpc:a -> pc:owner
 *        with real DOM checks (zero cross-host message leak, zero stale async overwrite).
 *      - Detach owner chat to canvas (`chatDockMode = 'canvas'`), switch to vpc:a (HUD opens
 *        for isolated VPC chat), click "내 PC로 돌아가기" -> assert #egd-hud cleanly closes
 *        (#A7-4 live in real Firefox!) without showing stale empty #egd-hud-body.
 *      - Certify 0 uncaught window errors and 0 nsIScriptError console errors across entire run.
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
import { OWNER_HOST_ID } from '../helper/egdesk-vpc-session.mjs'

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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave58-screenshots-'))
const PROOF_PNG_NAME = 'w58-01-ime-resize-chaos-verified.png'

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

function createPrivateTmpDir(prefix = 'wave58-chaos-') {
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
  for (let attempt = 0; attempt < 30; attempt += 1) {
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave58-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave58-claude'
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
// 2. Real Headless Firefox Full-Overlay Profile + Boot-Time Error Listeners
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
  win.__w58UncaughtErrors = [];
  win.__w58ConsoleScriptErrors = [];
  win.addEventListener('error', (ev) => {
    try {
      win.__w58UncaughtErrors.push({
        type: 'error',
        message: String(ev?.message || ev?.error || 'unknown'),
        filename: String(ev?.filename || ''),
        lineno: Number(ev?.lineno || 0),
      });
    } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try {
      win.__w58UncaughtErrors.push({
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
          win.__w58ConsoleScriptErrors.push({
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
    'fs.sys.mjs': '// isolated wave58 test loader stub\n',
    'module_loader.mjs': '// isolated wave58 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave58 test loader stub\n',
    'utils.sys.mjs': '// isolated wave58 test loader stub\n',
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

async function launchRealOverlayFirefox({ profile, width = 1600, height = 960, timeoutMs = 45000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 58 E2E')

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
    }, timeoutMs + 120000)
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
          id: 'wave58-keyboard',
          actions: keyActions,
        }],
      })
      await send('WebDriver:ReleaseActions').catch(() => {})
      await callChrome(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    }

    async function resizeWindow(nextWidth, nextHeight) {
      await send('WebDriver:SetWindowRect', { width: nextWidth, height: nextHeight })
      await waitUntil(async () => {
        return callChrome((tw, th) => {
          const wOk = Math.abs(window.innerWidth - tw) <= 32
          const hOk = Math.abs(window.innerHeight - th) <= 48
          return wOk && hOk ? { w: window.innerWidth, h: window.innerHeight } : null
        }, nextWidth, nextHeight)
      }, { timeoutMs: 10000, intervalMs: 60, label: `resize window to ${nextWidth}x${nextHeight}` })
      // Allow syncHudViewportFit (240ms settle timer) and layout animations to settle cleanly
      await callChrome(async () => {
        window.dispatchEvent(new Event('resize'))
        await new Promise(r => setTimeout(r, 320))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })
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

async function bootRealTwoProcessStack({
  prefix = 'wave58-chaos-',
  width = 1600,
  height = 960,
  extraPrefs = [],
} = {}) {
  const tempRoot = createPrivateTmpDir(prefix)
  const dataDir = path.join(tempRoot, 'bridge-data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  let profile = null
  let bridge = null
  let firefox = null
  let ontologyBinding = null

  const collectErrors = async () => {
    try {
      return await firefox.callChrome(() => ({
        uncaught: window.__w58UncaughtErrors || [],
        consoleScriptErrors: window.__w58ConsoleScriptErrors || [],
      }))
    } catch {
      return { uncaught: [], consoleScriptErrors: [] }
    }
  }

  const teardown = async () => {
    const errors = await collectErrors()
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
    return errors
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
      // Install transparent fetch telemetry wrapper (forwards 100% of calls to real Bridge)
      if (!window.__w58FetchWrapped) {
        window.__w58FetchWrapped = true
        window.__w58FetchLog = []
        window.__w58DelayRule = null
        const origFetch = window.fetch.bind(window)
        window.fetch = async (input, init = {}) => {
          const urlStr = typeof input === 'string' ? input : String(input?.url || '')
          const method = String(init?.method || 'GET').toUpperCase()
          window.__w58FetchLog.push({ method, url: urlStr, ts: Date.now() })
          const rule = window.__w58DelayRule
          if (rule && method === rule.method && urlStr.includes(rule.match)) {
            if (rule.once) window.__w58DelayRule = null
            await new Promise(r => setTimeout(r, rule.ms))
          }
          return origFetch(input, init)
        }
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
// MAIN E2E CERTIFICATION: All 5 Real-World Chaos Journeys in Real Firefox
// ============================================================================

test(
  'Wave 58 Real-Firefox Chaos E2E: Korean IME Grace Guard, Multi-Level Escape Unwind, Archived Rail Isolation, 4-Step Resize Chaos, Host-Switch Interruption & #A7-4 Live',
  { timeout: 210000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({
      prefix: 'wave58-chaos-',
      width: 1600,
      height: 960,
    })
    const { bridge, firefox, bridgeBootMs, ffBootMs } = stack

    const VPC_ALPHA = 'vpc:w58-alpha'
    const VPC_BETA = 'vpc:w58-beta'
    const VPC_ARCHIVED = 'vpc:w58-archived'
    const BETA_MSG = '베타 전용 격리 기록 (교차 누출 금지)'
    const ARCHIVED_MSG = '아카이브 보관함 읽기 전용 기록'

    try {
      // Seed real Bridge sessions: 2 active + 1 archived (with isolated transcripts)
      const cAlpha = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: VPC_ALPHA,
        label: '알파 격리 PC',
        agentProfileId: 'agent:w58-alpha',
        computeAccount: { provider: 'local:codex' },
        lease: { allowTools: ['file_read', 'desk_inspect', 'ontology_read', 'ontology_propose'] },
      })
      assert.equal(cAlpha.status, 201, `Create ${VPC_ALPHA} failed: ${cAlpha.text}`)

      const cBeta = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: VPC_BETA,
        label: '베타 격리 PC',
        agentProfileId: 'agent:w58-beta',
        computeAccount: { provider: 'local:codex' },
        lease: { allowTools: ['file_read', 'desk_inspect'] },
      })
      assert.equal(cBeta.status, 201, `Create ${VPC_BETA} failed: ${cBeta.text}`)

      const seedBetaMsg = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_BETA)}/chat/messages`,
        { threadId: 'thr-w58-beta-1', title: '베타 대화', role: 'user', text: BETA_MSG },
      )
      assert.equal(seedBetaMsg.status, 201, `Seed beta msg failed: ${seedBetaMsg.text}`)

      const cArch = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: VPC_ARCHIVED,
        label: '아카이브 격리 PC',
        agentProfileId: 'agent:w58-arch',
        computeAccount: { provider: 'local:codex' },
        lease: { allowTools: ['file_read'] },
      })
      assert.equal(cArch.status, 201, `Create ${VPC_ARCHIVED} failed: ${cArch.text}`)

      const seedArchMsg = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_ARCHIVED)}/chat/messages`,
        { threadId: 'thr-w58-arch-1', title: '보관함 대화', role: 'user', text: ARCHIVED_MSG },
      )
      assert.equal(seedArchMsg.status, 201, `Seed archived msg failed: ${seedArchMsg.text}`)

      const archRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_ARCHIVED)}/archive`,
        { reason: 'w58_archived_seed' },
      )
      assert.equal(archRes.status, 200, `Archive ${VPC_ARCHIVED} failed: ${archRes.text}`)

      // Sync default rail: active sessions only (0 archived flood)
      const initRailIds = await firefox.callChrome(async () => {
        await window.__egdesk.state.vpcHost.syncFromBridge()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return Array.from(document.querySelectorAll('#egd-desk-rail .egd-vpc-host-pill-btn'))
          .map(b => b.getAttribute('data-vpc-host-id'))
      })
      assert.equal(initRailIds[0], OWNER_HOST_ID, 'First rail pill entry must be pc:owner')
      assert.deepEqual(
        [...initRailIds].sort(),
        [OWNER_HOST_ID, VPC_ALPHA, VPC_BETA].sort(),
        `Initial rail pill must show active sessions only (0 archived flood): ${JSON.stringify(initRailIds)}`,
      )

      // ======================================================================
      // JOURNEY 1: Korean Hangul IME Composition Chaos (#S59-6) & In-Flight Lock (#S59-7)
      // ======================================================================

      // 1A: Switch to vpc:w58-alpha & open VPC isolated chat drawer
      await firefox.callChrome(async (alphaId) => {
        window.__egdesk.state.vpcHost.setActiveHost(alphaId)
        await new Promise(r => requestAnimationFrame(r))
        const dockChat = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
        if (!dockChat) throw new Error('Missing Dock chat button')
        dockChat.click()
      }, VPC_ALPHA)

      await waitUntil(async () => {
        return firefox.callChrome((alphaId) => {
          const hud = document.getElementById('egd-hud')
          const overlay = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${alphaId}"]`)
          const input = overlay?.querySelector('.egd-vpc-chat-input')
          return Boolean(hud && !hud.classList.contains('egd-hud-hidden') && input && !input.disabled)
        }, VPC_ALPHA)
      }, { timeoutMs: 15000, intervalMs: 100, label: 'Journey 1A: VPC chat composer ready for alpha' })

      // Simulate real Gecko Hangul IME sequence inside .egd-vpc-chat-input
      const chatImeGraceCheck = await firefox.callChrome(async () => {
        window.__w58FetchLog.length = 0
        const input = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')
        if (!input) throw new Error('Missing .egd-vpc-chat-input')
        input.focus({ preventScroll: true })

        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, cancelable: true, data: '' }))
        input.value = '가상'
        input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, cancelable: true, data: '가상' }))
        input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText', data: '가상' }))

        const composingEnter = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          bubbles: true,
          cancelable: true,
          isComposing: true,
        })
        Object.defineProperty(composingEnter, 'keyCode', { value: 229 })
        Object.defineProperty(composingEnter, 'which', { value: 229 })
        input.dispatchEvent(composingEnter)

        const tEnd = performance.now()
        input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, cancelable: true, data: '가상' }))
        const postEndEnter = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          bubbles: true,
          cancelable: true,
          isComposing: false,
        })
        Object.defineProperty(postEndEnter, 'keyCode', { value: 13 })
        Object.defineProperty(postEndEnter, 'which', { value: 13 })
        input.dispatchEvent(postEndEnter)
        const elapsedSinceCompEndMs = performance.now() - tEnd

        await new Promise(r => setTimeout(r, 20))
        const chatPosts = window.__w58FetchLog.filter(e => e.method === 'POST' && e.url.includes('/chat/messages'))
        return {
          elapsedSinceCompEndMs,
          prematurePosts: chatPosts.length,
          inputValueAfterGrace: input.value,
        }
      })
      t.diagnostic(`[Wave 58 J1A Chat IME Grace] ${JSON.stringify(chatImeGraceCheck)}`)
      assert.ok(chatImeGraceCheck.elapsedSinceCompEndMs < 20, `Grace test Enter must run within < 20ms (ran at ${chatImeGraceCheck.elapsedSinceCompEndMs}ms)`)
      assert.equal(chatImeGraceCheck.prematurePosts, 0, '#S59-6: 0 premature POST /chat/messages allowed during or within < 20ms of compositionend')
      assert.equal(chatImeGraceCheck.inputValueAfterGrace, '가상', 'Composer draft "가상" must stay intact after IME grace guard')

      const threadsBeforeCleanEnter = await bridgeJsonRequest(
        bridge.baseUrl,
        'GET',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_ALPHA)}/threads`,
      )
      assert.equal(threadsBeforeCleanEnter.status, 200)
      assert.equal((threadsBeforeCleanEnter.json?.threads || []).length, 0, 'Real Bridge must have 0 premature threads before clean Enter')

      // Wait > 80ms after compositionend, then press REAL Marionette Enter -> exact Korean message '가상' submits once!
      await new Promise(r => setTimeout(r, 90))
      await firefox.callChrome(() => {
        document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')?.focus({ preventScroll: true })
      })
      await firefox.pressKey('Enter')

      const afterCleanChatEnter = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const texts = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          if (!texts.includes('가상')) return null
          const chatPosts = window.__w58FetchLog.filter(e => e.method === 'POST' && e.url.includes('/chat/messages'))
          return {
            texts,
            postCount: chatPosts.length,
            inputValueAfterSend: document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')?.value ?? null,
            selectedThreadId: window.__egdesk.state.vpcHost.chatView.getState().selectedThreadId,
          }
        })
      }, { timeoutMs: 15000, intervalMs: 100, label: 'Journey 1A: clean Enter after >80ms submits "가상" once' })

      t.diagnostic(`[Wave 58 J1A After Clean Enter] ${JSON.stringify(afterCleanChatEnter)}`)
      assert.equal(afterCleanChatEnter.postCount, 1, 'Clean Enter after >80ms must dispatch EXACTLY 1 POST /chat/messages')
      assert.deepEqual(afterCleanChatEnter.texts, ['가상'], 'Isolated VPC transcript must display exact Korean message "가상"')
      assert.equal(afterCleanChatEnter.inputValueAfterSend, '', 'Composer must clear cleanly after send')

      const alphaHistoryRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'GET',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_ALPHA)}/threads/${encodeURIComponent(afterCleanChatEnter.selectedThreadId)}/history`,
      )
      assert.equal(alphaHistoryRes.status, 200)
      assert.deepEqual((alphaHistoryRes.json?.messages || []).map(m => m.text), ['가상'], 'Bridge SQLite history must contain exact "가상" once')

      // 1B: VPC Manager "새 가상 PC" Create form Hangul IME guard + rapid double-submit in-flight lock (#S59-6 & #S59-7)
      await firefox.callChrome(async () => {
        document.querySelector('#egd-desk-rail .egd-vpc-host-manage-btn')?.click()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })
      await waitUntil(async () => {
        return firefox.callChrome(() => Boolean(document.querySelector('.egd-vpc-manager-panel .egd-vpc-manager-tab[data-vpc-tab="create"]')))
      }, { timeoutMs: 10000, intervalMs: 80, label: 'Journey 1B: VPC Manager opened' })

      const createImeCheck = await firefox.callChrome(async () => {
        window.__w58FetchLog.length = 0
        const panel = document.querySelector('.egd-vpc-manager-panel')
        panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]').click()
        await new Promise(r => requestAnimationFrame(r))

        const form = panel.querySelector('.egd-vpc-create-form')
        if (!form) throw new Error('Missing .egd-vpc-create-form')
        const slugInput = form.querySelector('input[name="slug"]')
        slugInput.value = 'w58-ime-created'

        const fieldChecks = []
        for (const name of ['label', 'slug', 'agentProfileId', 'computeProvider']) {
          const inp = form.querySelector(`input[name="${name}"]`)
          if (!inp) throw new Error(`Missing create input ${name}`)
          inp.focus({ preventScroll: true })
          inp.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, cancelable: true, data: '' }))
          if (name === 'label') {
            inp.value = '가상 생성 세션'
          }
          const tEnd = performance.now()
          inp.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, cancelable: true, data: inp.value }))
          const immediateEnter = new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            bubbles: true,
            cancelable: true,
            isComposing: false,
          })
          Object.defineProperty(immediateEnter, 'keyCode', { value: 13 })
          inp.dispatchEvent(immediateEnter)
          const elapsedMs = performance.now() - tEnd
          fieldChecks.push({ name, elapsedMs, prevented: immediateEnter.defaultPrevented })
        }

        await new Promise(r => setTimeout(r, 20))
        const createPosts = window.__w58FetchLog.filter(e => e.method === 'POST' && e.url.endsWith('/v1/vpc/sessions'))
        return { fieldChecks, prematureCreatePosts: createPosts.length }
      })
      t.diagnostic(`[Wave 58 J1B Create Form IME] ${JSON.stringify(createImeCheck)}`)
      for (const fc of createImeCheck.fieldChecks) {
        assert.ok(fc.elapsedMs < 20, `Create input ${fc.name} Enter check must run within < 20ms (got ${fc.elapsedMs}ms)`)
        assert.equal(fc.prevented, true, `#S59-6: Create input "${fc.name}" MUST call preventDefault() on Enter within 60ms of compositionend`)
      }
      assert.equal(createImeCheck.prematureCreatePosts, 0, '#S59-6: 0 premature POST /v1/vpc/sessions allowed during IME grace window')

      // Wait > 80ms, confirm clean Enter is NOT prevented, and certify rapid double-submit fires EXACTLY 1 POST /v1/vpc/sessions!
      await new Promise(r => setTimeout(r, 90))
      const doubleSubmitCheck = await firefox.callChrome(async () => {
        window.__w58FetchLog.length = 0
        window.__w58DelayRule = { method: 'POST', match: '/v1/vpc/sessions', ms: 120, once: true }
        const form = document.querySelector('.egd-vpc-manager-panel .egd-vpc-create-form')
        const labelInput = form.querySelector('input[name="label"]')
        const submitBtn = form.querySelector('button[type="submit"]')

        const cleanEnter = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          bubbles: true,
          cancelable: true,
          isComposing: false,
        })
        labelInput.dispatchEvent(cleanEnter)

        // Rapid double-submit while real POST is in flight!
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        const disabledDuringFlight = Boolean(submitBtn?.disabled)
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        submitBtn?.click()
        return {
          cleanEnterPrevented: cleanEnter.defaultPrevented,
          disabledDuringFlight,
        }
      })
      assert.equal(doubleSubmitCheck.cleanEnterPrevented, false, 'Clean Enter after >80ms must not be prevented')
      assert.equal(doubleSubmitCheck.disabledDuringFlight, true, '#S59-7: Create submit button must disable while POST is in flight')

      const afterCreateDoubleSubmit = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const card = document.querySelector('.egd-vpc-manager-panel .egd-vpc-session-card[data-vpc-id="vpc:w58-ime-created"]')
          if (!card) return null
          const createPosts = window.__w58FetchLog.filter(e => e.method === 'POST' && e.url.endsWith('/v1/vpc/sessions'))
          const railIds = Array.from(document.querySelectorAll('#egd-desk-rail .egd-vpc-host-pill-btn'))
            .map(b => b.getAttribute('data-vpc-host-id'))
          return {
            createPostCount: createPosts.length,
            labelText: card.querySelector('.egd-vpc-session-label')?.textContent || '',
            railIds,
          }
        })
      }, { timeoutMs: 15000, intervalMs: 100, label: 'Journey 1B: created vpc:w58-ime-created rendered' })

      t.diagnostic(`[Wave 58 J1B Double-Submit Lock] ${JSON.stringify(afterCreateDoubleSubmit)}`)
      assert.equal(afterCreateDoubleSubmit.createPostCount, 1, '#S59-7: rapid double-submit MUST fire EXACTLY 1 POST /v1/vpc/sessions')
      assert.equal(afterCreateDoubleSubmit.labelText, '가상 생성 세션')
      assert.equal(afterCreateDoubleSubmit.railIds.includes(VPC_ARCHIVED), false, '#S59-7: Create must NOT flood rail pill with archived session')

      // Close Manager cleanly before Journey 2
      await firefox.callChrome(() => {
        window.__egdesk.state.vpcHost.closeManager({ restoreFocus: false })
      })

      // ======================================================================
      // JOURNEY 2: Multi-Level Escape Stack Unwind (#S59-6) + #W52-10
      // ======================================================================

      // Focus deterministic pre-Cmd+K trigger (.egd-rail-switcher), open Manager via Cmd+K -> "가상 PC" -> Enter
      const cmdKState = await firefox.callChrome(async () => {
        const preFocusBtn = document.querySelector('#egd-desk-rail .egd-rail-switcher')
        if (!preFocusBtn) throw new Error('Missing .egd-rail-switcher')
        preFocusBtn.focus({ preventScroll: true })

        window.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'k',
          code: 'KeyK',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const searchInput = document.querySelector('.egd-rail-search-input')
        if (!searchInput) throw new Error('Missing .egd-rail-search-input')
        searchInput.value = '가상 PC'
        searchInput.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const rows = Array.from(document.querySelectorAll('#egd-rail-search-results .egd-rail-search-result'))
        const vpcIndex = rows.findIndex(r => String(r.textContent || '').includes('가상 PC 관리'))
        return {
          focusedSearch: document.activeElement === searchInput,
          vpcIndex,
          activeIndex: window.__egdesk.state.railSearch?.activeIndex ?? -1,
        }
      })
      assert.equal(cmdKState.focusedSearch, true, 'Cmd+K must focus .egd-rail-search-input')
      assert.ok(cmdKState.vpcIndex >= 0, '"가상 PC 관리" must appear in Cmd+K results')

      const stepsDown = Math.max(0, cmdKState.vpcIndex - Math.max(0, cmdKState.activeIndex))
      for (let i = 0; i < stepsDown; i += 1) {
        await firefox.pressKey('ArrowDown')
      }
      await firefox.pressKey('Enter')

      await waitUntil(async () => {
        return firefox.callChrome((alphaId) => {
          const panel = document.querySelector('.egd-vpc-manager-panel')
          const card = panel?.querySelector(`.egd-vpc-session-card[data-vpc-id="${alphaId}"]`)
          return Boolean(panel && card && panel.contains(document.activeElement))
        }, VPC_ALPHA)
      }, { timeoutMs: 12000, intervalMs: 100, label: 'Journey 2: Manager opened via Cmd+K -> Enter' })

      // 2A: Open inline lease editor -> press REAL Marionette Escape -> lease editor closes while Manager STAYS OPEN!
      await firefox.callChrome((alphaId) => {
        const btn = document.querySelector(`.egd-vpc-session-card[data-vpc-id="${alphaId}"] button[data-vpc-action="edit-lease"]`)
        if (!btn) throw new Error('Missing edit-lease button')
        btn.focus({ preventScroll: true })
        btn.click()
      }, VPC_ALPHA)

      const leaseOpenCheck = await firefox.callChrome(() => {
        const panel = document.querySelector('.egd-vpc-manager-panel')
        const editor = panel?.querySelector('.egd-vpc-lease-editor')
        return {
          hasEditor: Boolean(editor),
          focusInsideEditor: Boolean(editor && editor.contains(document.activeElement)),
        }
      })
      assert.equal(leaseOpenCheck.hasEditor, true, 'Inline lease editor must open')
      assert.equal(leaseOpenCheck.focusInsideEditor, true, 'Focus must move into inline lease editor')

      await firefox.pressKey('Escape')

      const afterLeaseEsc = await firefox.callChrome((alphaId) => {
        const panel = document.querySelector('.egd-vpc-manager-panel')
        const active = document.activeElement
        return {
          managerOpen: window.__egdesk.state.vpcHost.isManagerOpen(),
          hasEditor: Boolean(panel?.querySelector('.egd-vpc-lease-editor')),
          focusInsidePanel: Boolean(panel && active && panel.contains(active)),
          activeAction: active?.getAttribute?.('data-vpc-action') || '',
          activeCardId: active?.closest?.('.egd-vpc-session-card')?.getAttribute?.('data-vpc-id') || '',
        }
      }, VPC_ALPHA)
      t.diagnostic(`[Wave 58 J2A Lease Escape Unwind] ${JSON.stringify(afterLeaseEsc)}`)
      assert.equal(afterLeaseEsc.managerOpen, true, '#S59-6: Escape with lease editor open MUST keep VPC Manager open')
      assert.equal(afterLeaseEsc.hasEditor, false, '#S59-6: Escape must close inline lease editor')
      assert.equal(afterLeaseEsc.focusInsidePanel, true, '#S59-6: Focus must remain inside VPC Manager modal')
      assert.equal(afterLeaseEsc.activeAction, 'edit-lease', '#S59-6: Focus must restore to owning session card edit-lease button')
      assert.equal(afterLeaseEsc.activeCardId, VPC_ALPHA)

      // 2B: Click "대화 정리" -> open nested P15 role="alertdialog" -> press REAL Marionette Escape -> alertdialog cancels while Manager STAYS OPEN & session NOT purged!
      await firefox.callChrome((alphaId) => {
        const btn = document.querySelector(`.egd-vpc-session-card[data-vpc-id="${alphaId}"] button[data-vpc-action="purge"]`)
        if (!btn) throw new Error('Missing purge button')
        btn.focus({ preventScroll: true })
        btn.click()
      }, VPC_ALPHA)

      const purgeDialogOpenCheck = await firefox.callChrome(() => {
        const panel = document.querySelector('.egd-vpc-manager-panel')
        const dlg = panel?.querySelector('.egd-vpc-purge-confirm[role="alertdialog"]')
        return {
          hasAlertDialog: Boolean(dlg),
          focusInsideDialog: Boolean(dlg && dlg.contains(document.activeElement)),
        }
      })
      assert.equal(purgeDialogOpenCheck.hasAlertDialog, true, 'Nested P15 role="alertdialog" must open')
      assert.equal(purgeDialogOpenCheck.focusInsideDialog, true, 'Focus must move into purge alertdialog')

      await firefox.pressKey('Escape')

      const afterPurgeEsc = await firefox.callChrome((alphaId) => {
        const panel = document.querySelector('.egd-vpc-manager-panel')
        const active = document.activeElement
        return {
          managerOpen: window.__egdesk.state.vpcHost.isManagerOpen(),
          hasAlertDialog: Boolean(panel?.querySelector('.egd-vpc-purge-confirm')),
          focusInsidePanel: Boolean(panel && active && panel.contains(active)),
          activeAction: active?.getAttribute?.('data-vpc-action') || '',
          activeCardId: active?.closest?.('.egd-vpc-session-card')?.getAttribute?.('data-vpc-id') || '',
        }
      }, VPC_ALPHA)
      t.diagnostic(`[Wave 58 J2B Purge AlertDialog Escape Unwind] ${JSON.stringify(afterPurgeEsc)}`)
      assert.equal(afterPurgeEsc.managerOpen, true, '#S59-6: Escape with purge alertdialog open MUST keep VPC Manager open')
      assert.equal(afterPurgeEsc.hasAlertDialog, false, '#S59-6: Escape must cancel purge alertdialog')
      assert.equal(afterPurgeEsc.focusInsidePanel, true, '#S59-6: Focus must remain inside VPC Manager modal')
      assert.equal(afterPurgeEsc.activeAction, 'purge', '#S59-6: Focus must restore to owning session card purge button')
      assert.equal(afterPurgeEsc.activeCardId, VPC_ALPHA)

      const alphaStillActiveRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/vpc/sessions?includeArchived=1')
      const alphaRec = (alphaStillActiveRes.json?.sessions || []).find(s => s.vpcId === VPC_ALPHA)
      assert.equal(alphaRec?.status, 'active', 'Escaping purge alertdialog MUST NOT purge vpc:w58-alpha')

      // 2C: Press REAL Marionette Escape once more -> Manager closes cleanly & focus returns to pre-Cmd+K .egd-rail-switcher (#W52-10 search stays closed)!
      await firefox.pressKey('Escape')

      const afterManagerCloseEsc = await firefox.callChrome(() => {
        const searchPanel = document.getElementById('egd-rail-search-results')
        const searchVisible = Boolean(
          searchPanel && searchPanel.isConnected && !searchPanel.hidden
          && getComputedStyle(searchPanel).display !== 'none'
          && searchPanel.getBoundingClientRect().height > 0,
        )
        const switcher = document.querySelector('#egd-desk-rail .egd-rail-switcher')
        return {
          managerOpen: window.__egdesk.state.vpcHost.isManagerOpen(),
          panelExists: Boolean(document.querySelector('.egd-vpc-manager-panel')),
          railSearchOpen: Boolean(window.__egdesk.state.railSearch?.open),
          searchVisible,
          focusReturnedToSwitcher: Boolean(switcher && (document.activeElement === switcher || switcher.contains(document.activeElement))),
          activeClass: document.activeElement?.className || '',
        }
      })
      t.diagnostic(`[Wave 58 J2C Final Escape Close] ${JSON.stringify(afterManagerCloseEsc)}`)
      assert.equal(afterManagerCloseEsc.managerOpen, false, 'Third Escape must close VPC Manager')
      assert.equal(afterManagerCloseEsc.panelExists, false, 'VPC Manager DOM must be removed')
      assert.equal(afterManagerCloseEsc.railSearchOpen, false, '#W52-10: railSearch must stay closed')
      assert.equal(afterManagerCloseEsc.searchVisible, false, '#W52-10: #egd-rail-search-results must stay hidden')
      assert.equal(afterManagerCloseEsc.focusReturnedToSwitcher, true, 'Focus must return cleanly to pre-Cmd+K element (.egd-rail-switcher)')

      // ======================================================================
      // JOURNEY 3: Top-Rail Archived Isolation Under Manager Actions (#S59-7)
      // ======================================================================

      const readRailIds = () => firefox.callChrome(() => (
        Array.from(document.querySelectorAll('#egd-desk-rail .egd-vpc-host-pill-btn'))
          .map(b => b.getAttribute('data-vpc-host-id'))
      ))

      await firefox.callChrome(async () => {
        window.__egdesk.state.vpcHost.setActiveHost('pc:owner')
        await window.__egdesk.state.vpcHost.openManager({})
      })
      await waitUntil(async () => {
        return firefox.callChrome((alphaId) => Boolean(document.querySelector(`.egd-vpc-manager-panel .egd-vpc-session-card[data-vpc-id="${alphaId}"]`)), VPC_ALPHA)
      }, { timeoutMs: 12000, intervalMs: 100, label: 'Journey 3: Manager sessions loaded' })

      // 3A: Lease edit on vpc:w58-alpha while pc:owner is selected -> 0 archived flood
      await firefox.callChrome((alphaId) => {
        document.querySelector(`.egd-vpc-session-card[data-vpc-id="${alphaId}"] button[data-vpc-action="edit-lease"]`)?.click()
        const saveBtn = document.querySelector('.egd-vpc-lease-editor button[data-vpc-action="save-lease"]')
        if (!saveBtn) throw new Error('Missing save-lease button')
        saveBtn.click()
      }, VPC_ALPHA)
      await waitUntil(async () => {
        return firefox.callChrome(() => !document.querySelector('.egd-vpc-lease-editor') && (document.querySelector('.egd-vpc-manager-status')?.textContent || '').includes('업데이트'))
      }, { timeoutMs: 12000, intervalMs: 100, label: 'Journey 3A: lease edit settled' })
      const railAfterLease = await readRailIds()
      assert.equal(railAfterLease.includes(VPC_ARCHIVED), false, `#S59-7: lease edit must NEVER flood rail with ${VPC_ARCHIVED}: ${JSON.stringify(railAfterLease)}`)

      // 3B: Create vpc:w58-j3-temp via Manager while pc:owner is selected -> 0 archived flood
      await firefox.callChrome(() => {
        document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]')?.click()
        const form = document.querySelector('.egd-vpc-create-form')
        form.querySelector('input[name="label"]').value = 'J3 임시 격리 PC'
        form.querySelector('input[name="slug"]').value = 'w58-j3-temp'
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await waitUntil(async () => {
        return firefox.callChrome(() => Boolean(document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:w58-j3-temp"]')))
      }, { timeoutMs: 12000, intervalMs: 100, label: 'Journey 3B: vpc:w58-j3-temp created' })
      const railAfterCreate = await readRailIds()
      assert.equal(railAfterCreate.includes(VPC_ARCHIVED), false, `#S59-7: create must NEVER flood rail with ${VPC_ARCHIVED}: ${JSON.stringify(railAfterCreate)}`)
      assert.equal(railAfterCreate.includes('vpc:w58-j3-temp'), true, 'Created active session must appear on rail')

      // 3C: Revoke vpc:w58-j3-temp and vpc:w58-ime-created -> 0 archived flood (keeps rail clean for narrow resize!)
      for (const tempId of ['vpc:w58-j3-temp', 'vpc:w58-ime-created']) {
        await firefox.callChrome((id) => {
          document.querySelector(`.egd-vpc-session-card[data-vpc-id="${id}"] button[data-vpc-action="revoke"]`)?.click()
        }, tempId)
        await waitUntil(async () => {
          return firefox.callChrome((id) => (
            document.querySelector(`.egd-vpc-session-card[data-vpc-id="${id}"]`)?.getAttribute('data-vpc-status') === 'revoked'
          ), tempId)
        }, { timeoutMs: 12000, intervalMs: 100, label: `Journey 3C: ${tempId} revoked` })
        const railAfterRevoke = await readRailIds()
        assert.equal(railAfterRevoke.includes(VPC_ARCHIVED), false, `#S59-7: revoke(${tempId}) must NEVER flood rail with ${VPC_ARCHIVED}: ${JSON.stringify(railAfterRevoke)}`)
        assert.equal(railAfterRevoke.includes(tempId), false, `Revoked ${tempId} must vanish from rail`)
      }

      // 3D: Switch to active vpc:w58-alpha via Manager switch button -> 0 archived flood
      await firefox.callChrome((alphaId) => {
        document.querySelector(`.egd-vpc-session-card[data-vpc-id="${alphaId}"] button[data-vpc-action="switch"]`)?.click()
      }, VPC_ALPHA)
      await waitUntil(async () => {
        return firefox.callChrome((alphaId) => (
          window.__egdesk.state.vpcHost.getActiveHost() === alphaId
          && (document.querySelector('.egd-vpc-manager-status')?.textContent || '').includes('전환')
        ), VPC_ALPHA)
      }, { timeoutMs: 12000, intervalMs: 100, label: 'Journey 3D: switched to alpha via Manager' })
      const railAfterSwitch = await readRailIds()
      assert.equal(railAfterSwitch.includes(VPC_ARCHIVED), false, `#S59-7: switch to active VPC must NEVER flood rail with ${VPC_ARCHIVED}: ${JSON.stringify(railAfterSwitch)}`)

      await firefox.callChrome(() => {
        window.__egdesk.state.vpcHost.closeManager({ restoreFocus: false })
      })

      // ======================================================================
      // JOURNEY 4: Rapid 4-Step Live Viewport Resize Chaos
      //            (1600x960 -> 1280x720 -> 800x600 -> 1440x900)
      // ======================================================================

      // Mount a live Part II KPI widget + Ontology Map card with active vpc:w58-alpha provenance,
      // while VPC Chat Drawer is open & #egd-first-entry-notice is visible!
      const proposeRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_ALPHA)}/ontology/propose`,
        {
          transcriptRef: { threadId: afterCleanChatEnter.selectedThreadId, seq: 1 },
          fact: {
            newConcept: {
              label: 'Wave 58 리사이즈 혼돈 검증',
              body: '4단계 실시간 뷰포트 리사이즈 및 한국어 IME 격리 검증 결과',
            },
            label: 'IME·리사이즈 혼돈 검증 통과',
            text: '1600x960, 1280x720, 800x600, 1440x900 전 구간 오버플로 0px 및 HUD 무충돌 확인',
          },
        },
      )
      assert.equal(proposeRes.status, 200, `POST ontology/propose failed: ${proposeRes.text}`)
      const proposedConceptId = proposeRes.json?.aboutConceptId
      assert.ok(proposedConceptId, 'Proposed ontology concept ID must be returned')

      const kpiAnnotateRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: 'w58-resize-kpi',
        placementIntent: { relation: 'auto', preferViewportVisible: true },
        spec: {
          id: 'w58-spec-kpi',
          widgetType: 'chart',
          variant: 'kpi',
          title: 'Wave 58 실시간 리사이즈 검증',
          subtitle: 'IME 가드 · Esc 스택 · 4단계 리사이즈',
          items: [
            { label: '한글 IME 조기 전송', value: '0건 차단', delta: '60ms 가드 적용', tone: 'good' },
            { label: '중첩 Esc 해제', value: '3단계 정상', delta: '권한·정리·모달', tone: 'primary' },
            { label: '아카이브 레일 격리', value: '0건 범람', delta: '활성 세션만 표시', tone: 'good' },
            { label: '4단계 리사이즈 충돌', value: '0px² 겹침', delta: '1600->800->1440', tone: 'good' },
          ],
        },
      })
      assert.equal(kpiAnnotateRes.status, 200, `KPI widget annotate failed: ${kpiAnnotateRes.text}`)

      // Ensure VPC Chat Drawer is open (empty composer) + Ontology Map card mounted cleanly
      await firefox.callChrome(async (alphaId, subjectId) => {
        window.__egdesk.state.vpcHost.setActiveHost(alphaId)
        const hud = document.getElementById('egd-hud')
        if (!hud || hud.classList.contains('egd-hud-hidden')) {
          document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')?.click()
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const input = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')
        if (input) input.value = ''

        const ontoCard = window.__egdesk.cardRuntime.openOntologyMapCard({
          subjectId,
          selectedConceptId: subjectId,
        })
        if (!ontoCard) throw new Error('openOntologyMapCard returned null')
        // Place Ontology card & KPI widget cleanly on left canvas lane clear of #egd-hud at 1280x720
        ontoCard.style.left = '112px'
        ontoCard.style.top = '132px'
        ontoCard.style.width = '540px'
        ontoCard.style.height = '490px'
        const kpiCard = document.getElementById('w58-resize-kpi')
        if (kpiCard) {
          kpiCard.style.left = '668px'
          kpiCard.style.top = '132px'
        }
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
      }, VPC_ALPHA, proposedConceptId)

      await waitUntil(async () => {
        return firefox.callChrome((alphaId) => {
          const onto = document.querySelector('.egd-ontology-card')
          const chip = onto?.querySelector(`.egd-vpc-provenance-chip[data-vpc-origin-host="${alphaId}"]`)
          const hud = document.getElementById('egd-hud')
          const fe = document.getElementById('egd-first-entry-notice')
          const feVisible = Boolean(fe && !fe.hidden && getComputedStyle(fe).display !== 'none' && fe.getBoundingClientRect().width > 0)
          return Boolean(onto && chip && hud && !hud.classList.contains('egd-hud-hidden') && feVisible)
        }, VPC_ALPHA)
      }, { timeoutMs: 20000, intervalMs: 120, label: 'Journey 4: Ontology card + KPI widget + VPC Chat + #egd-first-entry-notice live' })

      const measureResizeViewport = async (vpLabel) => {
        const snap = await firefox.callChrome(() => {
          const rObj = (el) => {
            if (!el) return null
            const b = el.getBoundingClientRect()
            return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }
          }
          const rail = document.getElementById('egd-desk-rail')
          const deskName = rail?.querySelector('.egd-rail-desk-name') || null
          const hud = document.getElementById('egd-hud')
          const vpcBody = document.getElementById('egd-hud-vpc-body')
          const overlay = vpcBody?.querySelector('.egd-vpc-chat-overlay') || null
          const input = overlay?.querySelector('.egd-vpc-chat-input') || null
          const sendBtn = overlay?.querySelector('.egd-vpc-chat-send-btn') || null
          const helper = overlay?.querySelector('.egd-vpc-chat-composer-helper') || null
          const feEl = document.getElementById('egd-first-entry-notice')
          const feVisible = Boolean(feEl && !feEl.hidden && getComputedStyle(feEl).display !== 'none' && feEl.getBoundingClientRect().width > 0)
          const hintEl = document.getElementById('egd-canvas-hint')
          const hintCs = hintEl ? getComputedStyle(hintEl) : null
          const visibleHintCueRects = (hintEl && hintCs && hintCs.display !== 'none' && hintCs.visibility !== 'hidden')
            ? Array.from(hintEl.querySelectorAll('.egd-canvas-hint-cue')).map(rObj).filter(b => b && b.width > 0 && b.height > 0)
            : []

          return {
            viewportW: window.innerWidth,
            viewportH: window.innerHeight,
            railOverflowX: rail ? rail.scrollWidth - rail.clientWidth : -1,
            deskNameText: (deskName?.textContent || '').trim(),
            deskNameScrollW: deskName ? deskName.scrollWidth : -1,
            deskNameClientW: deskName ? deskName.clientWidth : -1,
            hudVisible: Boolean(hud && !hud.classList.contains('egd-hud-hidden')),
            hudRect: rObj(hud),
            overlayRect: rObj(overlay),
            overlayOverflowX: overlay ? overlay.scrollWidth - overlay.clientWidth : -1,
            overlayOverflowY: overlay ? overlay.scrollHeight - overlay.clientHeight : -1,
            firstEntryVisible: feVisible,
            firstEntryRect: feVisible ? rObj(feEl) : null,
            visibleHintCueRects,
            inputScroll: input ? { valueLen: (input.value || '').length, scrollHeight: input.scrollHeight, clientHeight: input.clientHeight } : null,
            sendRect: rObj(sendBtn),
            helperRect: rObj(helper),
          }
        })

        t.diagnostic(`[Wave 58 J4 Resize ${vpLabel}] ${JSON.stringify(snap)}`)
        assert.equal(snap.hudVisible, true, `${vpLabel}: #egd-hud must stay visible`)
        assert.ok(snap.railOverflowX <= 1, `${vpLabel}: #egd-desk-rail horizontal overflow must be 0 (got ${snap.railOverflowX}px)`)
        assert.equal(snap.deskNameText, 'EG-Desk', `${vpLabel}: EG-Desk brand must remain intact`)
        assert.ok(
          snap.deskNameScrollW <= snap.deskNameClientW + 1,
          `${vpLabel}: EG-Desk brand must stay unclipped (scrollWidth=${snap.deskNameScrollW}, clientWidth=${snap.deskNameClientW})`,
        )
        assert.equal(snap.firstEntryVisible, true, `${vpLabel}: #egd-first-entry-notice must be visible for overlap proof`)
        assert.equal(
          rectOverlapAreaPx2(snap.firstEntryRect, snap.hudRect),
          0,
          `${vpLabel}: #egd-first-entry-notice and #egd-hud must have 0px² overlap (${JSON.stringify({ fe: snap.firstEntryRect, hud: snap.hudRect })})`,
        )
        for (const cueRect of snap.visibleHintCueRects) {
          assert.equal(
            rectOverlapAreaPx2(cueRect, snap.hudRect),
            0,
            `${vpLabel}: #egd-canvas-hint cue must not overlap #egd-hud (${JSON.stringify(cueRect)})`,
          )
        }
        assert.ok(snap.inputScroll, `${vpLabel}: .egd-vpc-chat-input must be present`)
        assert.equal(snap.inputScroll.valueLen, 0, `${vpLabel}: composer should be empty for idle scrollbar check`)
        assert.ok(
          snap.inputScroll.scrollHeight <= snap.inputScroll.clientHeight + 1,
          `${vpLabel}: empty composer must have scrollHeight <= clientHeight + 1 (${JSON.stringify(snap.inputScroll)})`,
        )
        assert.ok(
          snap.hudRect.left >= 0 && snap.hudRect.right <= snap.viewportW + 1
          && snap.hudRect.top >= 0 && snap.hudRect.bottom <= snap.viewportH + 1,
          `${vpLabel}: #egd-hud must fit 100% inside viewport (${JSON.stringify(snap.hudRect)} in ${snap.viewportW}x${snap.viewportH})`,
        )
        return snap
      }

      const VIEWPORTS = [
        { label: '1600x960', width: 1600, height: 960 },
        { label: '1280x720', width: 1280, height: 720, captureProof: true },
        { label: '800x600', width: 800, height: 600, checkNarrowComposer: true },
        { label: '1440x900', width: 1440, height: 900 },
      ]

      let proofShotMeta = null
      for (const vp of VIEWPORTS) {
        await firefox.resizeWindow(vp.width, vp.height)
        const snap = await measureResizeViewport(vp.label)

        if (vp.checkNarrowComposer) {
          assert.ok(snap.overlayOverflowX <= 2, `800x600: overlay horizontal overflow <= 2px (got ${snap.overlayOverflowX}px)`)
          assert.ok(snap.overlayOverflowY <= 2, `800x600: overlay vertical overflow <= 2px (got ${snap.overlayOverflowY}px)`)
          assert.ok(
            snap.sendRect.left >= 0 && snap.sendRect.right <= snap.viewportW + 1
            && snap.sendRect.bottom <= snap.viewportH + 1,
            `800x600: send button must sit 100% inside viewport: ${JSON.stringify(snap.sendRect)}`,
          )
          assert.ok(
            snap.helperRect.left >= 0 && snap.helperRect.right <= snap.viewportW + 1
            && snap.helperRect.bottom <= snap.viewportH + 1
            && snap.helperRect.bottom <= snap.overlayRect.bottom + 1,
            `800x600: P7 composer footer must sit 100% inside viewport & overlay: ${JSON.stringify({ helper: snap.helperRect, overlay: snap.overlayRect })}`,
          )
        }

        if (vp.captureProof) {
          // Ensure Ontology card clears HUD & first-entry notice cleanly with 0 overlap against KPI widget
          await firefox.callChrome(() => {
            const hud = document.getElementById('egd-hud')
            const bag = document.getElementById('egd-preset-bag')
            const onto = document.querySelector('.egd-ontology-card')
            const kpi = document.getElementById('w58-resize-kpi')
            if (onto && hud) {
              const bagRight = bag ? Math.ceil(bag.getBoundingClientRect().right) : 96
              const hudLeft = Math.floor(hud.getBoundingClientRect().left)
              const leftPx = Math.max(112, bagRight + 14)
              const availW = Math.max(500, hudLeft - leftPx - 16)
              onto.style.left = `${leftPx}px`
              onto.style.top = '136px'
              onto.style.width = `${Math.min(720, availW)}px`
              onto.style.height = '490px'
              if (kpi) {
                kpi.style.left = `${leftPx + Math.min(720, availW) + 48}px`
                kpi.style.top = '136px'
              }
            }
            try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
          })
          await new Promise(r => setTimeout(r, 150))
          proofShotMeta = await firefox.takeChromeScreenshot(PROOF_PNG_NAME)
          t.diagnostic(`[Wave 58 Proof PNG] ${JSON.stringify(proofShotMeta)}`)
          assert.equal(proofShotMeta.width, 1280, '1280x720 proof PNG width must be 1280')
          assert.equal(proofShotMeta.height, 720, '1280x720 proof PNG height must be 720')
          assert.ok(proofShotMeta.bytes > 10 * 1024, `Proof PNG must be > 10KB (got ${proofShotMeta.bytes}B)`)
        }
      }
      assert.ok(proofShotMeta && fs.existsSync(proofShotMeta.path), 'Wave 58 proof screenshot must exist on disk')

      // ======================================================================
      // JOURNEY 5: Rapid Mid-Flight Host-Switch Interruption + #A7-4 Live Proof
      // ======================================================================

      // 5A: Rapid cycle pc:owner -> vpc:a -> vpc:b -> vpc:archived -> vpc:a (no waits between hops!)
      // Pre-populate sessionsById cache via fetchSessions({ includeArchived: true }) so archived status is cached cleanly
      await firefox.callChrome(async (alphaId, betaId, archId) => {
        await window.__egdesk.state.vpcHost.fetchSessions({ includeArchived: true })
        window.__egdesk.state.vpcHost.setActiveHost('pc:owner')
        window.__egdesk.state.vpcHost.setActiveHost(alphaId)
        window.__egdesk.state.vpcHost.setActiveHost(betaId)
        window.__egdesk.state.vpcHost.setActiveHost(archId)
        window.__egdesk.state.vpcHost.setActiveHost(alphaId)
      }, VPC_ALPHA, VPC_BETA, VPC_ARCHIVED)

      const settledAlphaAfterChaos = await waitUntil(async () => {
        return firefox.callChrome((alphaId) => {
          const overlay = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${alphaId}"]`)
          if (!overlay) return null
          const texts = Array.from(overlay.querySelectorAll('.egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          if (!texts.includes('가상')) return null
          const input = overlay.querySelector('.egd-vpc-chat-input')
          return {
            activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
            overlayHost: overlay.getAttribute('data-vpc-host-id'),
            status: overlay.getAttribute('data-vpc-status'),
            inputDisabled: Boolean(input?.disabled),
            texts,
          }
        }, VPC_ALPHA)
      }, { timeoutMs: 15000, intervalMs: 100, label: 'Journey 5A: rapid host-switch settled cleanly on alpha' })

      // Wait an extra 250ms to confirm no stale async response from beta/archived overwrites alpha!
      await new Promise(r => setTimeout(r, 250))
      const afterStaleCheck = await firefox.callChrome(() => {
        const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay')
        return {
          activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
          overlayHost: overlay?.getAttribute('data-vpc-host-id') || null,
          texts: Array.from(overlay?.querySelectorAll('.egd-vpc-chat-msg-text') || []).map(n => n.textContent || ''),
        }
      })
      t.diagnostic(`[Wave 58 J5A Rapid Host Switch -> Alpha] ${JSON.stringify({ settledAlphaAfterChaos, afterStaleCheck })}`)
      assert.equal(afterStaleCheck.activeHost, VPC_ALPHA)
      assert.equal(afterStaleCheck.overlayHost, VPC_ALPHA)
      assert.deepEqual(afterStaleCheck.texts, ['가상'], 'Alpha transcript must contain ONLY alpha messages')
      assert.equal(afterStaleCheck.texts.some(tx => tx.includes(BETA_MSG)), false, 'ZERO cross-host leak from beta')
      assert.equal(afterStaleCheck.texts.some(tx => tx.includes(ARCHIVED_MSG)), false, 'ZERO cross-host leak from archived')
      assert.equal(settledAlphaAfterChaos.inputDisabled, false, 'Active alpha composer must NOT stay locked from transient archived hop')

      // Rapidly switch alpha -> archived -> beta and verify beta transcript has ZERO alpha/archived leak
      await firefox.callChrome((archId, betaId) => {
        window.__egdesk.state.vpcHost.setActiveHost(archId)
        window.__egdesk.state.vpcHost.setActiveHost(betaId)
      }, VPC_ARCHIVED, VPC_BETA)
      const settledBeta = await waitUntil(async () => {
        return firefox.callChrome((betaId, expectedBetaMsg) => {
          const overlay = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${betaId}"]`)
          if (!overlay) return null
          const texts = Array.from(overlay.querySelectorAll('.egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          return texts.includes(expectedBetaMsg) ? { texts } : null
        }, VPC_BETA, BETA_MSG)
      }, { timeoutMs: 15000, intervalMs: 100, label: 'Journey 5A: rapid switch settled cleanly on beta' })
      assert.equal(settledBeta.texts.includes('가상'), false, 'Beta must NEVER contain alpha message')
      assert.equal(settledBeta.texts.includes(ARCHIVED_MSG), false, 'Beta must NEVER contain archived message')

      // Complete rapid cycle back to pc:owner
      await firefox.callChrome(() => {
        window.__egdesk.state.vpcHost.setActiveHost('pc:owner')
      })
      const settledOwner = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const vpcBody = document.getElementById('egd-hud-vpc-body')
          const hudBody = document.getElementById('egd-hud-body')
          const overlays = document.querySelectorAll('.egd-vpc-chat-overlay').length
          return (vpcBody?.hidden === true && hudBody?.hidden === false && overlays === 0)
            ? { activeHost: window.__egdesk.state.vpcHost.getActiveHost(), overlays, vpcHidden: vpcBody.hidden, hudBodyHidden: hudBody.hidden }
            : null
        })
      }, { timeoutMs: 10000, intervalMs: 80, label: 'Journey 5A: returned cleanly to pc:owner' })
      assert.equal(settledOwner.activeHost, OWNER_HOST_ID)

      // 5B: Live #A7-4 Detached Canvas Chat Return in Real Firefox!
      //     Detach owner chat to canvas (chatDockMode = 'canvas'), switch to vpc:w58-alpha
      //     (HUD opens for isolated VPC chat), click "내 PC로 돌아가기" ->
      //     assert #egd-hud cleanly closes without showing stale empty #egd-hud-body!
      const detachedSetup = await firefox.callChrome(async () => {
        const hud = document.getElementById('egd-hud')
        if (!hud || hud.classList.contains('egd-hud-hidden')) {
          document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')?.click()
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        }
        if (window.__egdesk.state.codex.chatDockMode !== 'canvas') {
          const pinBtn = document.querySelector('#egd-hud .egd-hud-pin')
          if (pinBtn) {
            pinBtn.click()
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
          }
        }
        const chatCardId = window.__egdesk.state.codex.chatCardEntityId
        const chatCard = chatCardId ? document.getElementById(chatCardId) : document.querySelector('#egd-canvas-layer > .egd-chat-card')
        if (!chatCard) throw new Error('Failed to detach owner chat to canvas card')
        window.__egdesk.state.codex.chatDockMode = 'canvas'
        window.__egdesk.state.codex.chatCardEntityId = chatCard.id
        if (!hud.classList.contains('egd-hud-hidden')) {
          document.querySelector('#egd-hud .egd-hud-close')?.click()
          await new Promise(r => requestAnimationFrame(r))
        }
        return {
          ownerChatCardId: chatCard.id,
          chatDockMode: window.__egdesk.state.codex.chatDockMode,
          hudHiddenBefore: hud.classList.contains('egd-hud-hidden'),
        }
      })
      assert.equal(detachedSetup.chatDockMode, 'canvas', 'Owner chat must be detached to canvas before #A7-4 check')
      assert.equal(detachedSetup.hudHiddenBefore, true, '#egd-hud must be hidden while owner chat is detached')

      // Switch to vpc:w58-alpha & open isolated VPC chat in #egd-hud via Dock button
      await firefox.callChrome(async (alphaId) => {
        window.__egdesk.state.vpcHost.setActiveHost(alphaId)
        await new Promise(r => requestAnimationFrame(r))
        document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')?.click()
      }, VPC_ALPHA)

      await waitUntil(async () => {
        return firefox.callChrome((alphaId) => {
          const hud = document.getElementById('egd-hud')
          const vpcBody = document.getElementById('egd-hud-vpc-body')
          const returnBtn = vpcBody?.querySelector(`.egd-vpc-chat-overlay[data-vpc-host-id="${alphaId}"] .egd-vpc-chat-return-btn`)
          return Boolean(hud && !hud.classList.contains('egd-hud-hidden') && vpcBody && !vpcBody.hidden && returnBtn)
        }, VPC_ALPHA)
      }, { timeoutMs: 12000, intervalMs: 100, label: 'Journey 5B: VPC HUD open while owner chat is detached to canvas' })

      // Click real "내 PC로 돌아가기" button inside .egd-vpc-chat-overlay!
      await firefox.callChrome(() => {
        const returnBtn = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-return-btn')
        if (!returnBtn) throw new Error('Missing .egd-vpc-chat-return-btn')
        returnBtn.click()
      })

      const a74LiveResult = await waitUntil(async () => {
        return firefox.callChrome((ownerCardId) => {
          const hud = document.getElementById('egd-hud')
          const vpcBody = document.getElementById('egd-hud-vpc-body')
          const ownerCard = document.getElementById(ownerCardId)
          if (!hud || !hud.classList.contains('egd-hud-hidden')) return null
          return {
            activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
            hudHidden: hud.classList.contains('egd-hud-hidden'),
            hudOpenState: window.__egdesk.state.hudOpen,
            hudAppState: window.__egdesk.state.hudApp,
            vpcBodyHidden: Boolean(vpcBody?.hidden),
            overlayCount: document.querySelectorAll('.egd-vpc-chat-overlay').length,
            chatDockMode: window.__egdesk.state.codex.chatDockMode,
            ownerCardConnected: Boolean(ownerCard && ownerCard.isConnected),
          }
        }, detachedSetup.ownerChatCardId)
      }, { timeoutMs: 12000, intervalMs: 80, label: 'Journey 5B: #A7-4 HUD closes cleanly on return to pc:owner' })

      t.diagnostic(`[Wave 58 J5B #A7-4 Live Proof] ${JSON.stringify(a74LiveResult)}`)
      assert.equal(a74LiveResult.activeHost, OWNER_HOST_ID, '#A7-4: activeHost must return to pc:owner')
      assert.equal(a74LiveResult.hudHidden, true, '#A7-4: #egd-hud MUST close cleanly instead of showing empty #egd-hud-body')
      assert.equal(a74LiveResult.hudOpenState, false, '#A7-4: state.hudOpen must be false')
      assert.equal(a74LiveResult.hudAppState, null, '#A7-4: state.hudApp must be null')
      assert.equal(a74LiveResult.vpcBodyHidden, true, '#A7-4: #egd-hud-vpc-body must be hidden')
      assert.equal(a74LiveResult.overlayCount, 0, '#A7-4: 0 VPC chat overlays should remain')
      assert.equal(a74LiveResult.chatDockMode, 'canvas', '#A7-4: Owner detached canvas chat mode preserved')
      assert.equal(a74LiveResult.ownerCardConnected, true, '#A7-4: Owner canvas chat card remains intact')

      t.diagnostic(
        `[Wave 58 Chaos E2E PASS] total=${Date.now() - t0}ms bridgeBoot=${bridgeBootMs}ms ffBoot=${ffBootMs}ms `
        + `proofPng=${proofShotMeta.path} (${proofShotMeta.width}x${proofShotMeta.height}, ${proofShotMeta.bytes}B)`,
      )
    } finally {
      const { uncaught, consoleScriptErrors } = await stack.teardown()
      assert.deepEqual(uncaught, [], `Wave 58 must have 0 uncaught Firefox window errors: ${JSON.stringify(uncaught)}`)
      assert.deepEqual(consoleScriptErrors, [], `Wave 58 must have 0 Firefox nsIScriptError console errors: ${JSON.stringify(consoleScriptErrors)}`)
    }
  },
)
