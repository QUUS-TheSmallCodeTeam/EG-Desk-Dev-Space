/**
 * egdesk-live-wave33-firefox-w31-integration-cert-e2e.test.mjs
 *
 * Cycle D9 — Wave 33: REAL FULL-OVERLAY HEADLESS FIREFOX INTEGRATION CERTIFICATION
 * OF ALL WAVE 31 & WAVE 30 FIXES
 *
 * Proves all fixes end-to-end inside REAL 2-process:
 *   Real Headless Firefox (`browser.xhtml` + `eg-desk-surface.uc.js` + `eg-desk-surface.uc.css`
 *   + all `overlay/resources/*.sys.mjs`, 1440x900)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/vpc/*` + `/ontology/*` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_VPC=1`)
 *   <-- real HTTP -->
 *   Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *
 * Test 1 (#W31-6 + #W31-8 + #W31-9b):
 *   - Real keyboard focus + `:focus-visible` outline + real `Enter` keydown on interactive SVG
 *     flow node `.egd-widget-flow-node-interactive[tabindex="0"][role="button"]` targeting
 *     Widget 2 (plus Korean IME `isComposing` negative control & static node non-tabstop control).
 *   - Cross-type in-place `desk_annotate` update of Widget 2 (`chart:bar` -> `compare:table` ->
 *     `diagram:timeline`): verifies DOM classList swaps (`egd-widget-card-chart` -> `compare` ->
 *     `diagram`), badge text sync (`차트` -> `비교` -> `도식`), Layer-2 chrome bar title sync,
 *     AND fullscreen geometry preservation when updated in-place while maximized/fullscreen.
 *   - Open `#egd-side-dock` occlusion detection: deliberately moves a widget under open
 *     `#egd-side-dock` -> real `desk_audit_visual` catches `hud_occlusion` naming `egd-side-dock`;
 *     then places a widget cleanly via `desk_annotate(placementIntent)` while `#egd-side-dock` is
 *     open -> `0px²` overlap against `#egd-side-dock` and `0` audit defects.
 *   - Captures real `browser.xhtml` PNG screenshot:
 *     `$TMPDIR/wave33-screenshots/w33-01-real-firefox-sidedock-and-widgets.png`
 *
 * Test 2 (#W31-7 + #W31-1 + #W31-2):
 *   - Live VPC revoke & purge auto-fallback: creates `vpc:live-drop`, syncs into Firefox via
 *     `state.vpcHost.syncFromBridge()`, clicks switcher pill (`getActiveHost() === 'vpc:live-drop'`,
 *     `aria-pressed="true"`), revokes & purges via live HTTP, re-syncs -> Firefox automatically
 *     drops back to `pc:owner`, clears `dataset.egdVpcHost`, removes pill (Calm Owner Default).
 *   - Multi-board VPC isolation against the real open Firefox board: persists live widget on open
 *     Firefox board, creates `vpc:board-scoped` with `allowBoardIds: ['board-other-unmatched']`,
 *     calls live `POST /v1/vpc/sessions/vpc%3Aboard-scoped/feed` `{ tool: 'desk_inspect' }` ->
 *     HTTP `403 FORBIDDEN_BOARD_SCOPE` with zero leakage of active board (plus positive control
 *     for a VPC leased to the actual active board!).
 *   - Prohibited / `do_not_remember` ontology stripping: seeds an explicit `do_not_remember` node
 *     plus live `POST /ontology/fact/record` + `POST /ontology/fact/forbid`, verifies raw owner
 *     graph retains `prohibitions` & `membrainLog`, and verifies live VPC `feed { tool: 'ontology_read' }`
 *     returns the allowed normal fact while 100% stripping prohibited/`do_not_remember` nodes,
 *     forbidden fact text/IDs, `prohibitions`, `tombstones`, `doNotRemember`, `forbidRules`, and
 *     `membrainLog`.
 *
 * Test 3 (#W31-9a + #W31-4 + #W30-1):
 *   - Spawns 18 compact visual widgets cleanly across the canvas arranged on a clean non-overlapping
 *     6x3 grid via `desk_arrange` at zoomed-out overview camera.
 *   - Calls real MCP `desk_audit_visual({ cardIds: all18Ids, runDecisionAudit: false })`:
 *     * Proves ALL 18 cards are audited (`auditedCardIds.length === 18`, NOT truncated to 16!).
 *     * Clean 18-card pass returns `ok: true`, `defectCount: 0`.
 *     * Negative control injects real visual defects on card #17 & card #18 (well past old 16 cap)
 *       and verifies `desk_audit_visual` genuinely catches defects referencing card #17 & card #18,
 *       then repairs and re-verifies clean `0` defects!
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or live dirs.
 *   - Dynamic free loopback ports only; isolated temp profile & dataDir under TMPDIR.
 *   - Guaranteed teardown of all child processes & temp dirs in `finally`.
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
import { ontologyStoragePaths, prepareOntologyProfileBinding } from '../helper/egdesk-ontology-http.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { OWNER_HOST_ID, VPC_PURGED_SOURCE_NOTICE } from '../helper/egdesk-vpc-session.mjs'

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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave33-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave33-d9-') {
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

// ============================================================================
// Shared 2-Process Real-Firefox + Real-Bridge + Unified MCP Harness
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave33-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave33-claude'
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
  win.__w33UncaughtErrors = [];
  win.addEventListener('error', (ev) => {
    try { win.__w33UncaughtErrors.push(String(ev?.message || ev?.error || 'unknown')); } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try { win.__w33UncaughtErrors.push('rejection:' + String(ev?.reason || 'unknown')); } catch {}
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
    'fs.sys.mjs': '// isolated wave33 test loader stub\n',
    'module_loader.mjs': '// isolated wave33 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave33 test loader stub\n',
    'utils.sys.mjs': '// isolated wave33 test loader stub\n',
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
  assert.ok(binary, 'Firefox binary must be available for Wave 33 real-Firefox certification')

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
        hasSideDock: Boolean(egd.state?.sideDock?.openEmpty && egd.state?.sideDock?.pinCard),
        hasVpcHost: Boolean(egd.state?.vpcHost?.syncFromBridge && egd.state?.vpcHost?.getActiveHost),
      }
    }, expectedBridgePort)
  }, { timeoutMs: 30000, intervalMs: 120, label })
}

async function bootIsolatedDeskStack({ prefix, preSeedOntology = null } = {}) {
  const tempRoot = createPrivateTmpDir(prefix || 'wave33-d9-')
  const dataDir = path.join(tempRoot, 'bridge-data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  const bridgePort = await reserveFreeLoopbackPort()
  const appServerPort = await reserveFreeLoopbackPort(new Set([bridgePort]))
  const loaderDir = writeIsolatedLoaderDir(tempRoot)
  const { profile } = prepareIsolatedOverlayProfile({ loaderDir, bridgePort })
  const ontologyBinding = prepareOntologyProfileBinding({ profilePath: profile, dataDir })
  const ontoHeaders = {
    'x-egdesk-ontology-profile': ontologyBinding.profileId,
    'x-egdesk-ontology-token': ontologyBinding.token,
  }

  if (typeof preSeedOntology === 'function') {
    const { dbPath: ontoDbPath } = ontologyStoragePaths({ dataDir, profileId: ontologyBinding.profileId })
    const store = openOntologyStore({ dbPath: ontoDbPath })
    try {
      await preSeedOntology(store)
    } finally {
      store.close()
    }
  }

  let bridge = null
  let firefox = null
  try {
    bridge = await spawnIsolatedBridge({ dataDir, bridgePort, appServerPort, firefoxProfile: profile })
    assert.equal(bridge.health.ok, true)
    assert.equal(bridge.health.deskTools, true)
    assert.equal(bridge.health.vpc?.ready, true)

    firefox = await launchRealOverlayFirefox({ profile, width: 1440, height: 900 })
    const ready = await waitForOverlayReady(firefox, bridgePort, `${prefix} overlay ready`)
    assert.equal(ready.docUri, 'chrome://browser/content/browser.xhtml')
    assert.equal(ready.designVirtualOn, true)
    assert.equal(ready.hasDeskTools, true)
    assert.equal(ready.hasSideDock, true)
    assert.equal(ready.hasVpcHost, true)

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

    const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 20000 })
    const guide = parseMcpToolJson(await mcp.callTool('egdesk', {}))
    const sessionToken = guide.sessionToken
    assert.ok(typeof sessionToken === 'string' && sessionToken.startsWith('egd-sess-'))

    async function callDesk(action, args = {}) {
      const res = await mcp.callTool('egdesk', { action, args, sessionToken })
      assert.notEqual(res.isError, true, `${action} returned MCP error: ${res.content?.[0]?.text}`)
      const parsed = parseMcpToolJson(res)
      return parsed
    }

    async function cleanup() {
      const uncaught = firefox
        ? await firefox.callChrome(() => Array.isArray(window.__w33UncaughtErrors) ? window.__w33UncaughtErrors : []).catch(() => [])
        : []
      if (firefox) {
        await firefox.close({ graceful: true }).catch(() => {})
      }
      if (bridge) {
        await bridge.stop().catch(() => {})
      }
      removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
      removeDirIfOwned(tempRoot, ['wave33-'])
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
      mcp,
      sessionToken,
      ontoHeaders,
      ontologyBinding,
      callDesk,
      cleanup,
    }
  } catch (err) {
    if (firefox) await firefox.close({ graceful: false }).catch(() => {})
    if (bridge) await bridge.stop().catch(() => {})
    removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
    removeDirIfOwned(tempRoot, ['wave33-'])
    throw err
  }
}

// ============================================================================
// TEST 1: #W31-9b Open #egd-side-dock Occlusion + #W31-8 Cross-Type Update &
//         Fullscreen Geometry Guard + #W31-6 Real Keyboard Focus/Enter on SVG Node
// ============================================================================

test(
  'Wave 33 Test 1: Real Firefox #W31-6 SVG Keyboard Focus/Enter + #W31-8 Cross-Type Update/Fullscreen Guard + #W31-9b #egd-side-dock Occlusion & Clean Placement',
  { timeout: 150000 },
  async (t) => {
    const stack = await bootIsolatedDeskStack({ prefix: 'wave33-t1-' })
    const { firefox, callDesk } = stack

    try {
      const W1_ID = 'w33-t1-graph'
      const W2_ID = 'w33-t1-target'
      const W3_ID = 'w33-t1-sidedock-clean'
      const DOCK_MEMO_ID = 'w33-t1-dock-ref'

      // 1a. Spawn Widget 1 (diagram:graph with clickable cardId node referencing W2) & Widget 2 (chart:bar)
      const w1Spec = {
        id: 'w33-spec-graph',
        widgetType: 'diagram',
        variant: 'graph',
        title: 'Wave 33 실시간 통합 인증 흐름',
        subtitle: '키보드 포커스 · 제자리 전환 · 사이드 독 회피',
        nodes: [
          { id: 'n_start', label: '입력 명세', sublabel: '정적 노드', tone: 'neutral' },
          { id: 'n_jump_w2', label: '대상 위젯 이동', sublabel: 'Tab · Enter 포커스', cardId: W2_ID, tone: 'primary' },
          { id: 'n_verify', label: '시각 감사 통과', sublabel: '결함 0건', tone: 'good' },
        ],
        edges: [
          { from: 'n_start', to: 'n_jump_w2', label: '초점 전달' },
          { from: 'n_jump_w2', to: 'n_verify', label: '정합성 검증' },
        ],
      }

      const w2ChartSpec = {
        id: 'w33-spec-w2-chart',
        widgetType: 'chart',
        variant: 'bar',
        title: '대상 위젯 1단계: 차트 지표',
        subtitle: '초기 chart:bar 상태',
        unit: '%',
        max: 100,
        items: [
          { label: '키보드 접근성', value: 100, valueText: '100%', tone: 'good' },
          { label: '크롬 동기화', value: 96, valueText: '96%', tone: 'primary' },
        ],
      }

      const w2TableSpec = {
        id: 'w33-spec-w2-table',
        widgetType: 'compare',
        variant: 'table',
        title: '대상 위젯 2단계: 비교 표',
        subtitle: 'chart:bar → compare:table 제자리 유형 전환',
        columns: ['검증 항목', '상태'],
        rows: [
          { label: 'DOM 클래스 교체', recommended: true, cells: [{ text: 'egd-widget-card-compare', tone: 'primary' }, { text: '정상', tone: 'good' }] },
          { label: '배지·크롬 동기화', cells: [{ text: '비교 배지·제목 반영', tone: 'primary' }, { text: '정상', tone: 'good' }] },
        ],
      }

      const w2TimelineSpec = {
        id: 'w33-spec-w2-timeline',
        widgetType: 'diagram',
        variant: 'timeline',
        title: '대상 위젯 3단계: 도식 타임라인',
        subtitle: 'compare:table → diagram:timeline 전체화면 유지 갱신',
        items: [
          { id: 'st1', time: '1단계', title: '차트 생성 (chart:bar)', detail: '초기 배지 차트 및 클래스 확인', status: 'done' },
          { id: 'st2', time: '2단계', title: '비교 전환 (compare:table)', detail: '배지 비교 및 Layer-2 크롬 동기화', status: 'done' },
          { id: 'st3', time: '3단계', title: '도식 전환 (diagram:timeline)', detail: '전체화면 기하 보존 상태에서 배지 도식 반영', status: 'active' },
        ],
      }

      const w1Res = await callDesk('desk_annotate', {
        kind: 'widget',
        id: W1_ID,
        spec: w1Spec,
        geometry: { x: 80, y: 120 },
        autoAvoidOverlap: true,
      })
      assert.equal(w1Res.ok, true)
      assert.equal(w1Res.createdId, W1_ID)

      const w2Res = await callDesk('desk_annotate', {
        kind: 'widget',
        id: W2_ID,
        spec: w2ChartSpec,
        placementIntent: {
          anchorIds: [W1_ID],
          relation: 'explain-anchor',
          preferredSide: 'right',
          topic: '대상 위젯 통합 인증',
        },
        autoAvoidOverlap: true,
      })
      assert.equal(w2Res.ok, true)
      assert.equal(w2Res.createdId, W2_ID)

      // 1b. Verify #W31-6 in real browser.xhtml:
      //     focus interactive SVG flow node <g>, check activeElement, :focus-visible outline,
      //     IME negative control, and real Enter keydown -> spotlights & focuses Widget 2!
      const w31_6 = await firefox.callChrome(async (w1Id, w2Id) => {
        const w1 = document.getElementById(w1Id)
        const w2 = document.getElementById(w2Id)
        window.__egdesk.cardRuntime.focusCard(w1)
        const activeBefore = window.__egdesk.state.activeEntityId
        const w1ZBefore = Number(w1.style.zIndex || 0)
        const w2ZBefore = Number(w2.style.zIndex || 0)

        const interactiveNode = w1.querySelector('.egd-widget-flow-node-interactive[tabindex="0"][role="button"]')
        const staticNode = w1.querySelector('.egd-widget-flow-node[data-egd-va-id="n_start"]')
        if (!interactiveNode) {
          return { found: false }
        }

        interactiveNode.focus()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const activeIsNode = document.activeElement === interactiveNode
        const cs = getComputedStyle(interactiveNode)
        const snapOutlineStyle = cs.outlineStyle
        const snapOutlineWidth = cs.outlineWidth
        const snapOutlineOffset = cs.outlineOffset
        const snapOutlineColor = cs.outlineColor
        const snapCursor = cs.cursor
        const matchesFocusVisible = interactiveNode.matches(':focus-visible')
        const ariaLabel = interactiveNode.getAttribute('aria-label')
        const staticTabindex = staticNode?.getAttribute('tabindex') ?? null
        const staticRole = staticNode?.getAttribute('role') ?? null

        // Negative control: Korean IME composing Enter must NOT trigger spotlight
        interactiveNode.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter',
          isComposing: true,
          keyCode: 229,
          bubbles: true,
          cancelable: true,
        }))
        const activeAfterIme = window.__egdesk.state.activeEntityId

        // Positive: real Enter keydown -> triggers onSpotlightCard(w2Id) -> focuses & elevates W2!
        interactiveNode.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
        }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const activeAfterEnter = window.__egdesk.state.activeEntityId
        const w2ZAfter = Number(w2.style.zIndex || 0)
        const w2FocusedClass = w2.classList.contains('egd-card-focused') || w2.classList.contains('is-active')

        return {
          found: true,
          tagName: interactiveNode.tagName.toLowerCase(),
          activeIsNode,
          matchesFocusVisible,
          outlineStyle: snapOutlineStyle,
          outlineWidth: snapOutlineWidth,
          outlineOffset: snapOutlineOffset,
          outlineColor: snapOutlineColor,
          cursor: snapCursor,
          ariaLabel,
          staticTabindex,
          staticRole,
          activeBefore,
          activeAfterIme,
          activeAfterEnter,
          w1ZBefore,
          w2ZBefore,
          w2ZAfter,
          w2FocusedClass,
        }
      }, W1_ID, W2_ID)

      assert.equal(w31_6.found, true, '#W31-6: interactive SVG flow node selector must match in real browser.xhtml')
      assert.equal(w31_6.tagName, 'g')
      assert.equal(w31_6.activeIsNode, true, '#W31-6: document.activeElement must be the interactive SVG <g> node')
      assert.equal(w31_6.matchesFocusVisible, true, '#W31-6: focused SVG <g> node must match :focus-visible in real Gecko')
      assert.equal(w31_6.outlineStyle, 'solid', '#W31-6: :focus-visible outlineStyle must be solid')
      assert.equal(w31_6.outlineWidth, '2px', '#W31-6: :focus-visible outlineWidth must be 2px')
      assert.notEqual(w31_6.outlineColor, 'transparent', '#W31-6: :focus-visible outlineColor must be visible')
      assert.notEqual(w31_6.outlineColor, 'rgba(0, 0, 0, 0)', '#W31-6: :focus-visible outlineColor must not be alpha 0')
      assert.equal(w31_6.cursor, 'pointer')
      assert.equal(w31_6.ariaLabel, '대상 위젯 이동 카드로 이동')
      assert.equal(w31_6.staticTabindex, null, 'Non-interactive flow node must NOT be a tab stop')
      assert.equal(w31_6.staticRole, null)
      assert.equal(w31_6.activeBefore, W1_ID)
      assert.equal(w31_6.activeAfterIme, W1_ID, 'Korean IME composing Enter must NOT trigger spotlight')
      assert.equal(w31_6.activeAfterEnter, W2_ID, '#W31-6: Enter keydown on SVG flow node must focus/spotlight Widget 2')
      assert.ok(w31_6.w2ZAfter > w31_6.w1ZBefore, `Widget 2 zIndex (${w31_6.w2ZAfter}) must rise above Widget 1 (${w31_6.w1ZBefore})`)

      // 1c. Verify #W31-8 in real browser.xhtml:
      //     chart:bar -> compare:table (normal desk mode), then enter Fullscreen on Widget 2 and
      //     update compare:table -> diagram:timeline while fullscreen!
      const readWidgetDom = async (cardId) => firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        const chromeBar = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${CSS.escape(cid)}"] > .egd-card-chrome-bar`)
        const rect = card.getBoundingClientRect()
        return {
          totalWidgets: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          datasetType: card.dataset.widgetType || '',
          datasetVariant: card.dataset.widgetVariant || '',
          badge: card.querySelector('.egd-widget-card-kind-badge')?.textContent || '',
          title: card.querySelector('.egd-widget-card-title')?.textContent || '',
          chromeText: chromeBar?.textContent || '',
          hasChartClass: card.classList.contains('egd-widget-card-chart'),
          hasCompareClass: card.classList.contains('egd-widget-card-compare'),
          hasDiagramClass: card.classList.contains('egd-widget-card-diagram'),
          isFullscreen: card.classList.contains('egd-card-fullscreen') && window.__egdesk.state.cardFullscreen?.cardId === cid,
          styleGeom: {
            left: parseFloat(card.style.left) || 0,
            top: parseFloat(card.style.top) || 0,
            width: parseFloat(card.style.width) || 0,
            height: parseFloat(card.style.height) || 0,
          },
          clientRect: {
            left: Math.round(rect.left),
            top: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
        }
      }, cardId)

      const w2InitialDom = await readWidgetDom(W2_ID)
      assert.equal(w2InitialDom.badge, '차트')
      assert.equal(w2InitialDom.hasChartClass, true)
      assert.equal(w2InitialDom.hasCompareClass, false)
      assert.equal(w2InitialDom.hasDiagramClass, false)
      assert.ok(w2InitialDom.chromeText.includes(w2ChartSpec.title))

      // Transition 1: chart:bar -> compare:table
      const w2ToTableRes = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: w2TableSpec,
        placementIntent: {
          relation: 'update-existing',
          updateExistingCandidate: W2_ID,
          topic: '대상 위젯 통합 인증',
        },
        undoGroupId: 'w33-ugrp-to-table',
      })
      assert.equal(w2ToTableRes.ok, true)
      assert.equal(w2ToTableRes.updatedExisting, true)
      assert.equal(w2ToTableRes.createdId, W2_ID)
      assert.equal(w2ToTableRes.placementDecision?.updateCardId, W2_ID)

      const w2TableDom = await readWidgetDom(W2_ID)
      assert.equal(w2TableDom.totalWidgets, 2, 'In-place update must NOT duplicate cards')
      assert.equal(w2TableDom.datasetType, 'compare')
      assert.equal(w2TableDom.badge, '비교', '#W31-8: badge must swap 차트 -> 비교')
      assert.equal(w2TableDom.hasChartClass, false, '#W31-8: old egd-widget-card-chart class must be removed')
      assert.equal(w2TableDom.hasCompareClass, true, '#W31-8: new egd-widget-card-compare class must be added')
      assert.equal(w2TableDom.hasDiagramClass, false)
      assert.ok(w2TableDom.chromeText.includes(w2TableSpec.title), '#W31-8: Layer-2 chrome bar must sync compare:table title immediately')

      // Enter Fullscreen (maximize) on Widget 2 BEFORE Transition 2 (compare:table -> diagram:timeline)
      await firefox.callChrome(async (cid) => {
        const card = document.getElementById(cid)
        window.__egdesk.cardRuntime.toggleFullscreen(card)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, W2_ID)
      await waitUntil(async () => {
        const settled = await firefox.callChrome((cid) => {
          const card = document.getElementById(cid)
          return card?.classList?.contains('egd-card-fullscreen')
            && window.__egdesk.state.cardFullscreen?.cardId === cid
            && window.__egdesk.state._focusStageTransitionInFlight !== true
        }, W2_ID)
        return settled || null
      }, { timeoutMs: 5000, intervalMs: 30, label: 'Widget 2 enter fullscreen transition settle' })

      const w2FullscreenBefore = await readWidgetDom(W2_ID)
      assert.equal(w2FullscreenBefore.isFullscreen, true, 'Widget 2 must enter real fullscreen/maximize state')

      // Transition 2 while Fullscreen: compare:table -> diagram:timeline (which has taller recommendedSize!)
      const w2ToTimelineRes = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: w2TimelineSpec,
        placementIntent: {
          relation: 'update-existing',
          updateExistingCandidate: W2_ID,
          topic: '대상 위젯 통합 인증',
        },
        undoGroupId: 'w33-ugrp-to-timeline',
      })
      assert.equal(w2ToTimelineRes.ok, true)
      assert.equal(w2ToTimelineRes.updatedExisting, true)
      assert.equal(w2ToTimelineRes.createdId, W2_ID)
      assert.equal(w2ToTimelineRes.placementDecision?.updateCardId, W2_ID)

      const w2FullscreenAfter = await readWidgetDom(W2_ID)
      assert.equal(w2FullscreenAfter.totalWidgets, 2)
      assert.equal(w2FullscreenAfter.datasetType, 'diagram')
      assert.equal(w2FullscreenAfter.datasetVariant, 'timeline')
      assert.equal(w2FullscreenAfter.badge, '도식', '#W31-8: badge must swap 비교 -> 도식')
      assert.equal(w2FullscreenAfter.hasChartClass, false)
      assert.equal(w2FullscreenAfter.hasCompareClass, false, '#W31-8: old egd-widget-card-compare class must be removed')
      assert.equal(w2FullscreenAfter.hasDiagramClass, true, '#W31-8: new egd-widget-card-diagram class must be added')
      assert.equal(w2FullscreenAfter.isFullscreen, true, '#W31-8: in-place update must keep card in fullscreen mode')
      assert.deepEqual(
        w2FullscreenAfter.styleGeom,
        w2FullscreenBefore.styleGeom,
        '#W31-8: in-place update during fullscreen must NOT overwrite/break card geometry',
      )
      assert.ok(
        Math.abs(w2FullscreenAfter.clientRect.width - w2FullscreenBefore.clientRect.width) <= 2
          && Math.abs(w2FullscreenAfter.clientRect.height - w2FullscreenBefore.clientRect.height) <= 2,
        `#W31-8: fullscreen screen rect drifted (${JSON.stringify(w2FullscreenBefore.clientRect)} -> ${JSON.stringify(w2FullscreenAfter.clientRect)})`,
      )

      // Exit Fullscreen cleanly (waits for smooth Desk Reveal exit animation to commit)
      // and verify Layer-2 chrome bar displays the updated diagram:timeline title
      await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        window.__egdesk.cardRuntime.toggleFullscreen(card)
      }, W2_ID)
      await waitUntil(async () => {
        const done = await firefox.callChrome((cid) => {
          const card = document.getElementById(cid)
          return !window.__egdesk.state.cardFullscreen && !card?.classList?.contains('egd-card-fullscreen')
        }, W2_ID)
        return done || null
      }, { timeoutMs: 5000, intervalMs: 50, label: 'Widget 2 exit fullscreen reveal commit' })
      await firefox.callChrome(async () => {
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      const w2AfterExitDom = await readWidgetDom(W2_ID)
      assert.equal(w2AfterExitDom.isFullscreen, false)
      assert.ok(w2AfterExitDom.chromeText.includes(w2TimelineSpec.title), '#W31-8: Layer-2 chrome bar must display updated diagram:timeline title')

      // 1d. Verify #W31-9b in real browser.xhtml:
      //     Pin a reference memo card to open `#egd-side-dock`, verify `#egd-side-dock` is visibly open,
      //     deliberately position a test widget partially underneath `#egd-side-dock` ->
      //     assert real `desk_audit_visual` catches `hud_occlusion` naming `egd-side-dock`!
      const dockMemoRes = await callDesk('desk_annotate', {
        kind: 'memo',
        id: DOCK_MEMO_ID,
        label: '사이드 독 고정 참고 메모',
        text: '열린 #egd-side-dock 가림 감지와 안전 영역 배치를 실제 browser.xhtml에서 검증합니다.',
        geometry: { x: 80, y: 500, width: 320, height: 180 },
      })
      assert.equal(dockMemoRes.ok, true)

      const sideDockOpenInfo = await firefox.callChrome(async (memoId) => {
        const memoCard = document.getElementById(memoId)
        window.__egdesk.state.sideDock.pinCard(memoCard, { activate: true })
        window.__egdesk.state.sideDock.setWidth(360)
        window.__egdesk.state.sideDock.setCollapsed(false)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const dockEl = document.getElementById('egd-side-dock')
        const dockRect = dockEl ? dockEl.getBoundingClientRect() : null
        return {
          isVisible: window.__egdesk.state.sideDock.isVisible(),
          reservedInsets: window.__egdesk.state.sideDock.reservedInsets(),
          side: window.__egdesk.state.sideDock.getSide(),
          dockRect: dockRect ? {
            left: Math.round(dockRect.left),
            top: Math.round(dockRect.top),
            right: Math.round(dockRect.right),
            bottom: Math.round(dockRect.bottom),
            width: Math.round(dockRect.width),
            height: Math.round(dockRect.height),
          } : null,
        }
      }, DOCK_MEMO_ID)

      assert.equal(sideDockOpenInfo.isVisible, true, '#egd-side-dock must be visibly open')
      assert.ok(sideDockOpenInfo.dockRect && sideDockOpenInfo.dockRect.width >= 200, `Expected open #egd-side-dock rect, got ${JSON.stringify(sideDockOpenInfo)}`)

      // Deliberately move Widget 2 so it overlaps the left edge of open `#egd-side-dock`!
      const sabotageX = Math.max(200, sideDockOpenInfo.dockRect.left - 140)
      const sabotageY = Math.max(120, sideDockOpenInfo.dockRect.top + 40)
      await callDesk('desk_arrange', {
        placements: [
          { cardId: W1_ID, x: 48, y: 112 },
          { cardId: W2_ID, x: sabotageX, y: sabotageY },
        ],
      })

      const occludedAudit = await callDesk('desk_audit_visual', {
        cardId: W2_ID,
        goal: '#W31-9b 열린 사이드 독 가림 감지 음성 대조군',
        runDecisionAudit: false,
      })
      assert.equal(occludedAudit.ok, true)
      const occludedDefects = occludedAudit.audit?.geometryAudit?.defects || []
      const sideDockHudDefect = occludedDefects.find(
        d => d.code === 'hud_occlusion' && d.otherElementId === 'egd-side-dock',
      )
      assert.equal(occludedAudit.audit?.geometryAudit?.ok, false, '#W31-9b: widget under open #egd-side-dock MUST fail visual audit')
      assert.ok(
        sideDockHudDefect,
        `#W31-9b: desk_audit_visual MUST catch hud_occlusion naming egd-side-dock (got defects: ${JSON.stringify(occludedDefects)})`,
      )

      // Restore Widget 1 & Widget 2 into clean left-side coordinates inside safeViewportRect
      // (right of #egd-preset-bag, leaving a full 440px+ visible pocket beside W2 left of #egd-side-dock),
      // then spawn Widget 3 via desk_annotate(placementIntent) while #egd-side-dock stays OPEN!
      await callDesk('desk_arrange', {
        placements: [
          { cardId: W1_ID, x: 124, y: 108 },
          { cardId: W2_ID, x: 124, y: 432, width: 380, height: 248 },
        ],
      })

      const w3CleanSpec = {
        id: 'w33-spec-sidedock-clean',
        widgetType: 'chart',
        variant: 'metrics',
        title: '사이드 독 회피 맥락 배치 위젯',
        subtitle: '열린 #egd-side-dock 침범 0px² 검증',
        items: [
          { label: '사이드 독 겹침', value: '0 px²', delta: '안전 영역 준수', tone: 'good' },
          { label: '시각 감사 결함', value: '0 건', delta: 'Layer A 통과', tone: 'primary' },
        ],
      }

      const w3Res = await callDesk('desk_annotate', {
        kind: 'widget',
        id: W3_ID,
        spec: w3CleanSpec,
        placementIntent: {
          anchorIds: [W2_ID],
          relation: 'explain-anchor',
          preferredSide: 'right',
          topic: '사이드 독 회피 배치',
        },
        autoAvoidOverlap: true,
      })
      assert.equal(w3Res.ok, true)
      assert.equal(w3Res.createdId, W3_ID)
      assert.equal(w3Res.placementDecision?.overlapPx2, 0)
      assert.equal(
        w3Res.placementDecision?.viewportFitRatio,
        1,
        `#W31-9b: contextual placement beside W2 with open #egd-side-dock must fit 100% inside visible safe viewport (got ${JSON.stringify(w3Res.placementDecision)})`,
      )

      // Verify 0px² screen overlap of W1, W2, W3 against open #egd-side-dock + 0 visual audit defects!
      const sideDockOverlapCheck = await firefox.callChrome((ids) => {
        const dockRect = document.getElementById('egd-side-dock')?.getBoundingClientRect()
        const cards = {}
        for (const id of ids) {
          const el = document.getElementById(id)
          const r = el.getBoundingClientRect()
          cards[id] = { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        return {
          dockRect: dockRect ? {
            left: dockRect.left, top: dockRect.top, right: dockRect.right, bottom: dockRect.bottom,
            width: dockRect.width, height: dockRect.height,
          } : null,
          cards,
        }
      }, [W1_ID, W2_ID, W3_ID])

      assert.ok(sideDockOverlapCheck.dockRect && sideDockOverlapCheck.dockRect.width >= 200)
      for (const cid of [W1_ID, W2_ID, W3_ID]) {
        const cardRect = sideDockOverlapCheck.cards[cid]
        const overlapPx2 = rectOverlapAreaPx2(cardRect, sideDockOverlapCheck.dockRect)
        assert.equal(overlapPx2, 0, `${cid} MUST have 0px² overlap against open #egd-side-dock (got ${overlapPx2}px²)`)
        assert.ok(
          cardRect.right <= sideDockOverlapCheck.dockRect.left,
          `${cid} (right=${Math.round(cardRect.right)}) must stay visibly to the left of open #egd-side-dock (left=${Math.round(sideDockOverlapCheck.dockRect.left)})`,
        )
      }

      // First verify desk_audit_visual IMMEDIATELY after desk_annotate(placementIntent) at 100% zoom
      // (proving contextual placement itself avoided #egd-side-dock, #egd-canvas-design-bar, and all HUDs!)
      const immediateCleanAudit = await callDesk('desk_audit_visual', {
        cardIds: [W1_ID, W2_ID, W3_ID],
        goal: 'Wave 33 Test 1 맥락 배치 직후 100% 줌 열린 사이드 독 옆 시각 감사',
        runDecisionAudit: false,
      })
      assert.equal(immediateCleanAudit.ok, true)
      assert.equal(
        immediateCleanAudit.audit?.geometryAudit?.ok,
        true,
        `Immediate post-placement 3-widget board beside open #egd-side-dock MUST have 0 defects: ${JSON.stringify(immediateCleanAudit.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(immediateCleanAudit.audit?.geometryAudit?.defectCount, 0)

      // Fit-frame W1, W2, W3 cleanly into the real HUD-safe area (avoiding BOTH #egd-side-dock and #egd-canvas-design-bar)
      await firefox.callChrome(async (ids) => {
        const rightHudLeft = ['egd-side-dock', 'egd-canvas-design-bar'].reduce((minLeft, hudId) => {
          const el = document.getElementById(hudId)
          if (!el || el.hidden) return minLeft
          const r = el.getBoundingClientRect()
          if (r.width > 0 && r.height > 0 && r.left > window.innerWidth * 0.4) {
            return Math.min(minLeft, r.left)
          }
          return minLeft
        }, window.innerWidth)
        const leftHudRight = ['egd-canvas-design-bar', 'egd-preset-bag'].reduce((maxRight, hudId) => {
          const el = document.getElementById(hudId)
          if (!el || el.hidden) return maxRight
          const r = el.getBoundingClientRect()
          if (r.width > 0 && r.height > 0 && r.right < window.innerWidth * 0.4) {
            return Math.max(maxRight, r.right)
          }
          return maxRight
        }, 0)
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const id of ids) {
          const el = document.getElementById(id)
          const x = parseFloat(el.style.left) || 0
          const y = parseFloat(el.style.top) || 0
          const w = parseFloat(el.style.width) || el.offsetWidth || 400
          const h = parseFloat(el.style.height) || el.offsetHeight || 220
          minX = Math.min(minX, x - 16)
          minY = Math.min(minY, y - 56)
          maxX = Math.max(maxX, x + w + 16)
          maxY = Math.max(maxY, y + h + 16)
        }
        const padLeft = Math.max(40, Math.ceil(leftHudRight) + 28)
        const padRight = Math.max(40, Math.ceil(window.innerWidth - rightHudLeft) + 28)
        const padTop = 76
        const padBottom = 104
        const availW = Math.max(320, window.innerWidth - padLeft - padRight)
        const availH = Math.max(240, window.innerHeight - padTop - padBottom)
        const boxW = Math.max(1, maxX - minX)
        const boxH = Math.max(1, maxY - minY)
        const fitZoom = Math.max(0.45, Math.min(1, Math.min(availW / boxW, availH / boxH)))
        const panX = Math.round(padLeft + (availW - boxW * fitZoom) / 2 - minX * fitZoom)
        const panY = Math.round(padTop + (availH - boxH * fitZoom) / 2 - minY * fitZoom)
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: panX, y: panY }, zoom: fitZoom }, { immediate: true })
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, [W1_ID, W2_ID, W3_ID])

      const cleanAudit = await callDesk('desk_audit_visual', {
        cardIds: [W1_ID, W2_ID, W3_ID],
        goal: 'Wave 33 Test 1 열린 사이드 독 옆 3종 위젯 최종 시각 감사',
        runDecisionAudit: false,
      })
      assert.equal(cleanAudit.ok, true)
      assert.equal(
        cleanAudit.audit?.geometryAudit?.ok,
        true,
        `Clean 3-widget board beside open #egd-side-dock MUST have 0 defects: ${JSON.stringify(cleanAudit.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(cleanAudit.audit?.geometryAudit?.defectCount, 0)

      // Capture real browser.xhtml PNG screenshot!
      const shot = await firefox.takeChromeScreenshot('w33-01-real-firefox-sidedock-and-widgets.png')
      assert.ok(shot.bytes > 20 * 1024, `Screenshot must be > 20KB (got ${shot.bytes}B)`)
      assert.ok(shot.width >= 1200 && shot.height >= 700, `Unexpected PNG dims: ${shot.width}x${shot.height}`)
      t.diagnostic(`Test 1 screenshot captured: ${shot.path} (${shot.width}x${shot.height}, ${shot.bytes}B)`)
    } finally {
      const { uncaught } = await stack.cleanup()
      assert.deepEqual(uncaught, [], `Test 1 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)

// ============================================================================
// TEST 2: #W31-7 Live VPC Revoke/Purge Auto-Fallback + #W31-1 Multi-Board VPC
//         Isolation against Real Open Firefox Board + #W31-2 Prohibited Ontology Block
// ============================================================================

test(
  'Wave 33 Test 2: Real Firefox + Live Bridge #W31-7 VPC Revoke/Purge Auto-Fallback + #W31-1 Multi-Board Isolation + #W31-2 Prohibited Ontology Strip',
  { timeout: 150000 },
  async (t) => {
    const DNR_NODE_SECRET = 'WAVE33_STORED_DO_NOT_REMEMBER_PRIVATE_RECORD'
    const HTTP_FORBID_SECRET = 'WAVE33_HTTP_FORBID_PROHIBITED_RECORD'
    const PUBLIC_FACT_TEXT = 'WAVE33_PUBLIC_ALLOWED_ENGINEERING_FACT'

    const stack = await bootIsolatedDeskStack({
      prefix: 'wave33-t2-',
      preSeedOntology: (store) => {
        store.importGraph({
          schemaVersion: 1,
          nodes: [
            {
              id: 'concept-w33-dnr',
              type: 'concept',
              title: 'Wave 33 금지 항목 개념',
              body: 'do_not_remember 필터 검증',
            },
            {
              id: 'fact-w33-dnr-stored',
              type: 'fact',
              aboutConceptId: 'concept-w33-dnr',
              status: 'do_not_remember',
              memoryPolicy: 'do_not_remember',
              value: DNR_NODE_SECRET,
              displayFact: DNR_NODE_SECRET,
            },
          ],
          edges: [
            {
              id: 'edge-w33-dnr',
              source: 'concept-w33-dnr',
              target: 'fact-w33-dnr-stored',
              relation: 'has_fact',
            },
          ],
          snapshots: [],
          occurrences: [],
          referenceEdges: [],
        })
      },
    })
    const { bridge, firefox, ontoHeaders, callDesk } = stack

    try {
      // 2a. Verify #W31-7 initial Calm Owner Default -> create vpc:live-drop -> sync -> click pill ->
      //     revoke & purge -> re-sync -> auto-fallback to pc:owner & pill removed!
      const initialVpcState = await firefox.callChrome(() => ({
        activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
        datasetHost: document.documentElement.dataset.egdVpcHost ?? null,
        pillExists: Boolean(document.querySelector('#egd-desk-rail .egd-vpc-host-pill')),
      }))
      assert.equal(initialVpcState.activeHost, OWNER_HOST_ID)
      assert.equal(initialVpcState.datasetHost, null)
      assert.equal(initialVpcState.pillExists, false, 'Calm Owner Default: switcher pill hidden when 0 active VPCs')

      const createDropRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:live-drop',
        label: '실시간 해제 가상 PC',
        agentProfileId: 'w33-drop-agent',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: { allowTools: ['file_list'], allowBoardIds: ['board-live-drop'] },
      })
      assert.equal(createDropRes.status, 201, `Create vpc:live-drop failed: ${createDropRes.text}`)

      const activatedVpcState = await firefox.callChrome(async () => {
        const synced = await window.__egdesk.state.vpcHost.syncFromBridge()
        const pill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill')
        const vpcBtn = pill?.querySelector('.egd-vpc-host-pill-btn[data-vpc-host-id="vpc:live-drop"]')
        const ownerBtn = pill?.querySelector('.egd-vpc-host-pill-btn[data-vpc-host-id="pc:owner"]')
        if (vpcBtn) vpcBtn.click()
        await new Promise(r => requestAnimationFrame(r))
        return {
          syncedOk: synced?.ok === true,
          mounted: synced?.mounted === true,
          hasPill: Boolean(pill),
          activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
          datasetHost: document.documentElement.dataset.egdVpcHost ?? null,
          vpcPressed: vpcBtn?.getAttribute('aria-pressed') ?? null,
          ownerPressed: ownerBtn?.getAttribute('aria-pressed') ?? null,
        }
      })
      assert.equal(activatedVpcState.syncedOk, true)
      assert.equal(activatedVpcState.mounted, true)
      assert.equal(activatedVpcState.hasPill, true)
      assert.equal(activatedVpcState.activeHost, 'vpc:live-drop')
      assert.equal(activatedVpcState.datasetHost, 'vpc:live-drop')
      assert.equal(activatedVpcState.vpcPressed, 'true')
      assert.equal(activatedVpcState.ownerPressed, 'false')

      // Revoke AND purge vpc:live-drop via live HTTP
      const revokeRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Alive-drop/revoke',
        { reason: 'wave33_live_fallback_cert' },
      )
      assert.equal(revokeRes.status, 200, `Revoke vpc:live-drop failed: ${revokeRes.text}`)

      const purgeRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Alive-drop/purge',
        { reason: 'wave33_live_fallback_cert' },
      )
      assert.equal(purgeRes.status, 200, `Purge vpc:live-drop failed: ${purgeRes.text}`)
      assert.equal(purgeRes.json?.purged, true)
      assert.equal(purgeRes.json?.notice, VPC_PURGED_SOURCE_NOTICE)

      // Re-sync Firefox -> MUST auto-fallback to pc:owner, clear dataset.egdVpcHost, remove pill!
      const fallbackState = await firefox.callChrome(async () => {
        const events = []
        const onChange = (ev) => events.push(ev.detail)
        window.addEventListener('egd-vpc-host-change', onChange)
        try {
          const synced = await window.__egdesk.state.vpcHost.syncFromBridge()
          return {
            syncedOk: synced?.ok === true,
            mounted: synced?.mounted === true,
            activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
            datasetHost: document.documentElement.dataset.egdVpcHost ?? null,
            hasDatasetKey: Object.hasOwn(document.documentElement.dataset, 'egdVpcHost'),
            pillExists: Boolean(document.querySelector('#egd-desk-rail .egd-vpc-host-pill')),
            events,
          }
        } finally {
          window.removeEventListener('egd-vpc-host-change', onChange)
        }
      })
      assert.equal(fallbackState.syncedOk, true)
      assert.equal(fallbackState.mounted, false)
      assert.equal(fallbackState.activeHost, OWNER_HOST_ID, '#W31-7: activeHost MUST auto-fallback to pc:owner')
      assert.notEqual(fallbackState.datasetHost, 'vpc:live-drop', '#W31-7: stale revoked VPC host MUST NOT linger in dataset.egdVpcHost')
      assert.ok(
        fallbackState.datasetHost === OWNER_HOST_ID || fallbackState.datasetHost === null,
        `#W31-7: dataset.egdVpcHost must reset to pc:owner or cleared (got ${JSON.stringify(fallbackState.datasetHost)})`,
      )
      assert.equal(fallbackState.pillExists, false, '#W31-7: switcher pill MUST be removed (Calm Owner Default restored)')
      assert.ok(
        fallbackState.events.some(e => e?.hostId === OWNER_HOST_ID && e?.isOwner === true),
        `#W31-7: expected egd-vpc-host-change fallback event, got ${JSON.stringify(fallbackState.events)}`,
      )

      // 2b. Verify #W31-1 Multi-Board VPC Isolation against the REAL open Firefox board!
      const BOARD_CANARY_TITLE = 'OWNER_ACTIVE_BOARD_CANARY_WIDGET_W33'
      const boardWidgetRes = await callDesk('desk_annotate', {
        kind: 'widget',
        id: 'w33-t2-owner-board-card',
        spec: {
          id: 'w33-t2-spec',
          widgetType: 'chart',
          variant: 'metrics',
          title: BOARD_CANARY_TITLE,
          subtitle: '비허가 가상 PC에 노출되면 안 되는 소유자 활성 보드 카드',
          items: [
            { label: '격리 기준', value: '403', delta: 'FORBIDDEN_BOARD_SCOPE', tone: 'primary' },
          ],
        },
        geometry: { x: 100, y: 120 },
      })
      assert.equal(boardWidgetRes.ok, true)

      // Explicitly flush real Firefox Desk snapshot to Bridge SQLite so live deskStore reflects the real open board
      const persisted = await firefox.callChrome(() => window.__egdesk.deskSession.persist({ reason: 'explicit' }))
      assert.equal(persisted, true)

      const liveDeskCurrent = await waitUntil(async () => {
        const res = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/desk/current')
        if (!res.ok) return null
        const cards = res.json?.state?.cards || []
        const hasCanary = cards.some(c => c?.id === 'w33-t2-owner-board-card')
        return hasCanary ? res.json : null
      }, { timeoutMs: 12000, intervalMs: 100, label: 'Bridge /v1/desk/current commit of real Firefox board' })

      const activeBoardId = liveDeskCurrent.state?.agenda?.id || liveDeskCurrent.state?.desk?.activeAgendaId || null
      t.diagnostic(`Real open Firefox board persisted to Bridge: activeBoardId=${JSON.stringify(activeBoardId)}, generation=${liveDeskCurrent.generation}`)

      // Create vpc:board-scoped with UNMATCHED allowBoardIds: ['board-other-unmatched']
      const createScopedRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:board-scoped',
        label: '다른 보드 제한 가상 PC',
        agentProfileId: 'w33-scoped-agent',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: {
          allowTools: ['desk_inspect', 'board_read', 'ontology_read'],
          allowBoardIds: ['board-other-unmatched'],
        },
      })
      assert.equal(createScopedRes.status, 201, `Create vpc:board-scoped failed: ${createScopedRes.text}`)

      // Live feed { tool: 'desk_inspect' } against the real open Firefox board MUST return HTTP 403 FORBIDDEN_BOARD_SCOPE!
      const blockedInspect = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Aboard-scoped/feed',
        { tool: 'desk_inspect' },
      )
      assert.equal(blockedInspect.status, 403, `#W31-1: unleased active board desk_inspect MUST return HTTP 403 (got ${blockedInspect.status}: ${blockedInspect.text})`)
      assert.equal(blockedInspect.json?.ok, false)
      assert.equal(blockedInspect.json?.code, 'FORBIDDEN_BOARD_SCOPE')
      assert.equal(
        blockedInspect.text.includes(BOARD_CANARY_TITLE),
        false,
        '#W31-1: 403 response MUST NOT leak active board widget title',
      )
      assert.equal(
        blockedInspect.text.includes('w33-t2-owner-board-card'),
        false,
        '#W31-1: 403 response MUST NOT leak active board card ID',
      )

      // Positive control: if the open Firefox board carries a real agenda ID, a VPC leased to that exact
      // boardId MUST receive HTTP 200 and see the leased board cleanly (proving 403 is genuine scope enforcement!)
      if (activeBoardId) {
        const createMatchedRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
          vpcId: 'vpc:board-matched',
          label: '허가 보드 일치 가상 PC',
          agentProfileId: 'w33-matched-agent',
          computeAccount: { provider: 'local-qa', plan: 'isolated' },
          lease: {
            allowTools: ['desk_inspect'],
            allowBoardIds: [activeBoardId],
          },
        })
        assert.equal(createMatchedRes.status, 201)

        const allowedInspect = await bridgeJsonRequest(
          bridge.baseUrl,
          'POST',
          '/v1/vpc/sessions/vpc%3Aboard-matched/feed',
          { tool: 'desk_inspect' },
        )
        assert.equal(allowedInspect.status, 200, `Matched-board positive control failed: ${allowedInspect.text}`)
        assert.equal(allowedInspect.json?.feed?.ok, true)
        assert.equal(allowedInspect.json?.feed?.data?.boardId, activeBoardId)
      }

      // 2c. Verify #W31-2 Prohibited & do_not_remember Ontology Block via Live Bridge!
      const recAllowed = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/ontology/fact/record', {
        subjectTitle: 'Wave 33 공개 지식',
        factText: PUBLIC_FACT_TEXT,
        category: '정책',
      }, ontoHeaders)
      assert.equal(recAllowed.status, 200, `Record allowed fact failed: ${recAllowed.text}`)

      const recForbidden = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/ontology/fact/record', {
        subjectTitle: 'Wave 33 금지 지식',
        factText: HTTP_FORBID_SECRET,
        category: '민감정보',
      }, ontoHeaders)
      assert.equal(recForbidden.status, 200, `Record forbidden fact failed: ${recForbidden.text}`)

      const forbidHttpRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/ontology/fact/forbid', {
        factId: recForbidden.json.factId,
      }, ontoHeaders)
      assert.equal(forbidHttpRes.status, 200, `Forbid fact failed: ${forbidHttpRes.text}`)

      // Verify raw SQLite ontology store genuinely holds the pre-seeded do_not_remember node
      // AND owner HTTP GET /ontology/graph holds prohibitions + membrainLog + public fact
      const { dbPath: ontoDbPath } = ontologyStoragePaths({
        dataDir: stack.dataDir,
        profileId: stack.ontologyBinding.profileId,
      })
      const rawOntoVerify = openOntologyStore({ dbPath: ontoDbPath })
      let rawStoreJson = ''
      try {
        rawStoreJson = JSON.stringify(rawOntoVerify.readGraph())
      } finally {
        rawOntoVerify.close()
      }
      assert.ok(rawStoreJson.includes(DNR_NODE_SECRET), 'Raw SQLite ontology store must contain pre-seeded do_not_remember node')

      const ownerGraphRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/ontology/graph', undefined, ontoHeaders)
      assert.equal(ownerGraphRes.status, 200)
      assert.ok(Array.isArray(ownerGraphRes.json.prohibitions) && ownerGraphRes.json.prohibitions.length >= 1)
      assert.ok(Array.isArray(ownerGraphRes.json.membrainLog) && ownerGraphRes.json.membrainLog.length >= 1)
      assert.ok(ownerGraphRes.text.includes(PUBLIC_FACT_TEXT), 'Owner graph must contain allowed public fact')

      // Live VPC feed { tool: 'ontology_read' } MUST return normal fact while 100% stripping prohibited/DNR & membrainLog!
      const vpcOntoRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Aboard-scoped/feed',
        { tool: 'ontology_read' },
      )
      assert.equal(vpcOntoRes.status, 200, `#W31-2: VPC ontology_read failed: ${vpcOntoRes.text}`)
      const vpcOntoData = vpcOntoRes.json?.feed?.data
      assert.ok(vpcOntoData && typeof vpcOntoData === 'object')

      for (const forbiddenRootKey of ['membrainLog', 'prohibitions', 'tombstones', 'doNotRemember', 'forbidRules']) {
        assert.equal(
          Object.hasOwn(vpcOntoData, forbiddenRootKey),
          false,
          `#W31-2: VPC ontology_read MUST omit root key ${forbiddenRootKey}`,
        )
      }
      assert.ok(vpcOntoRes.text.includes(PUBLIC_FACT_TEXT), '#W31-2: allowed normal fact MUST be returned')
      assert.equal(vpcOntoRes.text.includes(DNR_NODE_SECRET), false, '#W31-2: stored do_not_remember node MUST be 100% stripped')
      assert.equal(vpcOntoRes.text.includes('fact-w33-dnr-stored'), false, '#W31-2: do_not_remember node ID & edge ref MUST be stripped')
      assert.equal(vpcOntoRes.text.includes(HTTP_FORBID_SECRET), false, '#W31-2: forbidden fact text MUST NOT leak')
      assert.equal(vpcOntoRes.text.includes(recForbidden.json.factId), false, '#W31-2: forbidden factId MUST NOT leak')
    } finally {
      const { uncaught } = await stack.cleanup()
      assert.deepEqual(uncaught, [], `Test 2 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)

// ============================================================================
// TEST 3: #W31-9a 18-Card Board Multi-Card `desk_audit_visual` Beyond Old 16 Cap
// ============================================================================

test(
  'Wave 33 Test 3: Real Firefox 18-Card 6x3 Overview Board desk_audit_visual Audits ALL 18 Cards (#W31-9a) + Card #17/#18 Defect Negative Control',
  { timeout: 180000 },
  async (t) => {
    const stack = await bootIsolatedDeskStack({ prefix: 'wave33-t3-' })
    const { firefox, callDesk } = stack

    try {
      const COLS = 6
      const ROWS = 3
      const TOTAL_CARDS = COLS * ROWS // 18 (> old 16 cap!)
      const CARD_W = 420
      const CARD_H = 220
      const COL_STEP = CARD_W + 64  // 484px
      const ROW_STEP = CARD_H + 148 // 368px (generous vertical clearance for Layer-2 chrome at zoomed-out overview!)
      const ORIGIN_X = 60
      const ORIGIN_Y = 120

      const all18Ids = []
      const gridPlacements = []

      for (let i = 0; i < TOTAL_CARDS; i++) {
        const col = i % COLS
        const row = Math.floor(i / COLS)
        const cardId = `w33-grid-card-${String(i + 1).padStart(2, '0')}`
        all18Ids.push(cardId)
        const x = ORIGIN_X + col * COL_STEP
        const y = ORIGIN_Y + row * ROW_STEP
        gridPlacements.push({ cardId, x, y, width: CARD_W, height: CARD_H })

        const res = await callDesk('desk_annotate', {
          kind: 'widget',
          id: cardId,
          spec: {
            id: `w33-grid-spec-${i + 1}`,
            widgetType: 'chart',
            variant: 'metrics',
            title: `지표 카드 #${String(i + 1).padStart(2, '0')}`,
            subtitle: `6×3 그리드 (${row + 1}행 ${col + 1}열)`,
            items: [
              { label: '정합성', value: `${90 + (i % 10)}%`, delta: '정상', tone: 'good' },
              { label: '지연', value: `${12 + i}ms`, delta: '안정', tone: 'primary' },
            ],
          },
          geometry: { x, y, width: CARD_W, height: CARD_H },
          autoAvoidOverlap: false,
        })
        assert.equal(res.ok, true, `Spawning card ${cardId} failed`)
        assert.equal(res.createdId, cardId)
      }

      // Arrange ALL 18 cards cleanly onto the non-overlapping 6x3 grid via desk_arrange
      const arrangeRes = await callDesk('desk_arrange', {
        placements: gridPlacements,
        undoGroupId: 'w33-ugrp-18grid',
      })
      assert.equal(arrangeRes.ok, true)

      // Fit overview camera cleanly so ALL 18 cards sit inside the safe 1440x900 viewport with 0 HUD overlap!
      const camFit = await firefox.callChrome(async (ids) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const id of ids) {
          const el = document.getElementById(id)
          const x = parseFloat(el.style.left) || 0
          const y = parseFloat(el.style.top) || 0
          const w = parseFloat(el.style.width) || el.offsetWidth || 420
          const h = parseFloat(el.style.height) || el.offsetHeight || 220
          minX = Math.min(minX, x - 20)
          minY = Math.min(minY, y - 96)
          maxX = Math.max(maxX, x + w + 20)
          maxY = Math.max(maxY, y + h + 20)
        }
        const padLeft = 88
        const padRight = 88
        const padTop = 76
        const padBottom = 104
        const availW = Math.max(320, window.innerWidth - padLeft - padRight)
        const availH = Math.max(240, window.innerHeight - padTop - padBottom)
        const boxW = Math.max(1, maxX - minX)
        const boxH = Math.max(1, maxY - minY)
        const zoom = Math.round(Math.max(0.25, Math.min(1, Math.min(availW / boxW, availH / boxH))) * 1000) / 1000
        const panX = Math.round(padLeft + (availW - boxW * zoom) / 2 - minX * zoom)
        const panY = Math.round(padTop + (availH - boxH * zoom) / 2 - minY * zoom)
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: panX, y: panY }, zoom }, { immediate: true })
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return { zoom, panX, panY, domCount: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length }
      }, all18Ids)
      assert.equal(camFit.domCount, 18)
      t.diagnostic(`18-card overview camera fitted: zoom=${camFit.zoom}, pan=(${camFit.panX}, ${camFit.panY})`)

      // 3a. Clean 18-card desk_audit_visual: MUST audit ALL 18 cards (NOT truncated to 16!) and report 0 defects!
      const cleanAudit18 = await callDesk('desk_audit_visual', {
        cardIds: all18Ids,
        goal: 'Wave 33 18장 보드 다중 시각 감사 (구 16장 상한 해제 검증)',
        runDecisionAudit: false,
      })
      assert.equal(cleanAudit18.ok, true)
      assert.equal(cleanAudit18.auditedCardIds?.length, 18, `#W31-9a: auditedCardIds MUST have length 18 (got ${cleanAudit18.auditedCardIds?.length})`)
      assert.deepEqual(cleanAudit18.auditedCardIds, all18Ids, '#W31-9a: auditedCardIds must include cards #17 and #18 in full')
      assert.deepEqual(cleanAudit18.audit?.geometryAudit?.summary?.cardIds, all18Ids)
      assert.equal(
        cleanAudit18.audit?.geometryAudit?.ok,
        true,
        `Clean 18-card 6x3 overview board MUST pass with 0 defects: ${JSON.stringify(cleanAudit18.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(cleanAudit18.audit?.geometryAudit?.defectCount, 0)

      // 3b. Negative control: inject a REAL defect on Card #18 overlapping Card #17 (indices 16 & 17 — BOTH beyond old cap of 16!)
      const card17Id = all18Ids[16]
      const card18Id = all18Ids[17]
      const card17Place = gridPlacements[16]
      const card18Place = gridPlacements[17]

      await callDesk('desk_arrange', {
        placements: [
          {
            cardId: card18Id,
            x: card17Place.x + Math.round(CARD_W * 0.45),
            y: card17Place.y + 30,
            width: CARD_W,
            height: CARD_H,
          },
        ],
      })

      const sabotagedAudit18 = await callDesk('desk_audit_visual', {
        cardIds: all18Ids,
        goal: 'Wave 33 18번/17번 카드 결함 감지 음성 대조군',
        runDecisionAudit: false,
      })
      assert.equal(sabotagedAudit18.ok, true)
      assert.equal(sabotagedAudit18.auditedCardIds?.length, 18)
      assert.equal(sabotagedAudit18.audit?.geometryAudit?.ok, false, '#W31-9a: defect on Card #18 MUST fail 18-card audit')
      const sabotagedDefects = sabotagedAudit18.audit?.geometryAudit?.defects || []
      const card18Defect = sabotagedDefects.find(d => d.cardId === card18Id && d.code === 'outer_card_collision')
      const card17Defect = sabotagedDefects.find(d => d.cardId === card17Id && d.code === 'outer_card_collision')
      assert.ok(
        card18Defect,
        `#W31-9a: 18-card audit MUST catch outer_card_collision defect on Card #18 (${card18Id}), got: ${JSON.stringify(sabotagedDefects)}`,
      )
      assert.ok(
        card17Defect,
        `#W31-9a: 18-card audit MUST catch outer_card_collision defect on Card #17 (${card17Id}), got: ${JSON.stringify(sabotagedDefects)}`,
      )

      // 3c. Repair Card #18 back to its clean grid slot and confirm 0 defects across all 18 cards again!
      await callDesk('desk_arrange', {
        placements: [card18Place],
      })
      const repairedAudit18 = await callDesk('desk_audit_visual', {
        cardIds: all18Ids,
        goal: 'Wave 33 18번 카드 복구 후 재검증',
        runDecisionAudit: false,
      })
      assert.equal(repairedAudit18.ok, true)
      assert.equal(repairedAudit18.auditedCardIds?.length, 18)
      assert.equal(
        repairedAudit18.audit?.geometryAudit?.ok,
        true,
        `Repaired 18-card board MUST return to 0 defects: ${JSON.stringify(repairedAudit18.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(repairedAudit18.audit?.geometryAudit?.defectCount, 0)
    } finally {
      const { uncaught } = await stack.cleanup()
      assert.deepEqual(uncaught, [], `Test 3 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)
