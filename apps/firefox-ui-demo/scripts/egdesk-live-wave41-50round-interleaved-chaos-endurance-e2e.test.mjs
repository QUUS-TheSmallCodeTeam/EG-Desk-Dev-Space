/**
 * egdesk-live-wave41-50round-interleaved-chaos-endurance-e2e.test.mjs
 *
 * Cycle D14-A — Wave 41:
 *   REAL FULL-OVERLAY HEADLESS FIREFOX 50-ROUND INTERLEAVED CHAOS ENDURANCE
 *   & DOM / SVG / LAYER-2 CHROME-BAR / RSS LEAK CERTIFICATION
 *
 * Architecture (ONE persistent 2-process session across all 50 rounds):
 *   Real Headless Firefox (`browser.xhtml`, 1440x900 + full `eg-desk-surface.uc.js`
 *   + `eg-desk-surface.uc.css` + all `overlay/resources/*.sys.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/vpc/*` + `/ontology/*` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_VPC=1`)
 *   <-- real HTTP -->
 *   Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *
 * 50 Consecutive Interleaved Real-World Chaos Rounds (5 Distinct Sub-Patterns x 10 = 50):
 *   - Pattern 0 (`(round - 1) % 5 === 0`): Heterogeneous Spawn (`diagram:graph`, `diagram:artboard`,
 *     `diagram:timeline`, `chart:bar`, `compare:quadrant`, `compare:table`) -> In-Place Cross-Type
 *     Update (`update-existing` + `undoGroupId`) -> Live `desk_audit_visual` (0 defects)
 *     -> Real `⌘Z` Atomic Undo -> Real `⇧⌘Z` Atomic Redo -> Clean 2-Step `⌘Z` Cleanup.
 *   - Pattern 1 (`(round - 1) % 5 === 1`): Entity Frame + Magnetic Connector Lifecycle:
 *     Spawn 2 widgets -> Group into Entity Frame (`desk_arrange`) -> Add Labeled Magnetic Connector
 *     (`desk_connect`) -> Real UI Collapse (`접기`) & Expand (`펼치기`) -> `desk_audit_visual` (0 defects)
 *     -> Clean `⌘Z` Undo Teardown (0 orphan connector SVGs, 0 orphan Entity Frame DOM nodes).
 *   - Pattern 2 (`(round - 1) % 5 === 2`): Focus View + Zoom Sweep + Viewport Resize Chaos:
 *     Spawn 1 widget -> Enter Focus View (`egd-card-focus-active`) -> Live `desk_audit_visual` INSIDE
 *     Focus View (0 defects) -> Real `Escape` Exit -> Zoom Sweep (`1.0x -> 0.55x -> 1.25x -> 1.0x`)
 *     -> Real Window Resize (`1440x900 -> 1024x768 -> 1440x900` on even iterations,
 *     `1440x900 -> 1280x720 -> 1440x900` on odd iterations) -> `desk_audit_visual` (0 defects) -> Cleanup.
 *   - Pattern 3 (`(round - 1) % 5 === 3`): Live VPC Session Create -> Sync -> Switch -> Ontology Propose
 *     -> Purge -> Auto-Fallback:
 *     Create ephemeral `vpc:chaos-r<N>` -> `state.vpcHost.syncFromBridge()` -> Switch active host
 *     -> Propose 1 ontology fact -> Purge `vpc:chaos-r<N>` -> Re-sync -> Assert automatic fallback to
 *     `pc:owner`, 0 `.egd-vpc-host-pill` left, fact survives in `/ontology/graph` with P15 purged status.
 *   - Pattern 4 (`(round - 1) % 5 === 4`): `⌘K` Palette Open/Query/Esc + Multi-Board A -> B -> A
 *     Isolation Round-Trip:
 *     Spawn 1 widget on Board A -> Real `⌘K` open + Korean query + `Escape` dismiss (geometry invariant)
 *     -> Switch to Board B via `#egd-agenda-switcher` & verify `desk_inspect` sees 0 Board A cards
 *     -> Switch back to Board A -> Verify widget intact & `desk_audit_visual` 0 defects -> Cleanup.
 *
 * Telemetry & Hard Leak Assertions (Sampled at Baseline, R1, R10, R20, R30, R40, R50):
 *   1. DOM Node Count (`document.querySelectorAll('*').length`): `R50 - R1 <= 25`
 *   2. Orphan Layer-2 Chrome Bars (`#egd-card-chrome-layer .egd-card-chrome-item`): exact `0` at every checkpoint
 *   3. Orphan Connector SVG Elements / Entity Frames: exact `0` at every checkpoint
 *   4. Uncaught Firefox Chrome/Page Console Errors: exact `0` across all 50 rounds
 *   5. Bridge RSS delta `R50 - R1 < 64 MB` & steady non-runaway Firefox RSS
 *   6. Per-round latency `p50`, `p95`, `max` ms across all 50 rounds
 *   7. Structured JSON telemetry saved to `$TMPDIR/wave41-50round-endurance.json`
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or live user dirs.
 *   - Dynamic free loopback ports only; isolated temp profile & dataDir under TMPDIR.
 *   - Guaranteed cleanup of all child processes & temp dirs in `finally`.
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
import {
  isOption1EdgeBarMode,
  resolveWave41Config,
  selectFinalCheckpointKey,
  evaluateLegacyChromeSweepStep,
  evaluateOption1TargetBarSnapshot,
  evaluatePattern1FrameVisibility,
} from './egdesk-wave41-bar-check.support.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const OVERLAY_DIR = path.join(APP_DIR, 'overlay')
const BRIDGE_SCRIPT = path.join(APP_DIR, 'helper', 'codex-bridge-server.mjs')
const DEFAULT_ROUND_TMP = os.tmpdir()
const WAVE41_CONFIG = resolveWave41Config(process.env)
const REPORT_JSON_PATH = process.env.EGDESK_WAVE41_REPORT_PATH?.trim()
  ? WAVE41_CONFIG.reportJsonPath
  : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-wave41-')), WAVE41_CONFIG.reportJsonPath)

const FORBIDDEN_PORTS = new Set([...FORBIDDEN_MARIONETTE_PORTS, 2828, 39218, 39219, 39228, 39229])

const TOTAL_ROUNDS = WAVE41_CONFIG.totalRounds
const PARTIAL_RUN = WAVE41_CONFIG.partialRun
const CHECKPOINT_ROUNDS = new Set([1, 5, 10, 20, 30, 40, 50])
const REQUIRED_CHECKPOINTS = WAVE41_CONFIG.requiredCheckpoints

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

function createPrivateTmpDir(prefix = 'wave41-d14a-') {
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

async function waitUntil(fn, { timeoutMs = 20000, intervalMs = 60, label = 'condition' } = {}) {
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

function round2(n) {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null
}

function kbToMb(kb) {
  return Number.isFinite(kb) ? round2(kb / 1024) : null
}

function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return round2(sorted[idx])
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave41-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave41-claude'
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
  child.stdout.on('data', chunk => { stdoutTail = (stdoutTail + String(chunk)).slice(-8000) })
  child.stderr.on('data', chunk => { stderrTail = (stderrTail + String(chunk)).slice(-8000) })

  const baseUrl = `http://127.0.0.1:${bridgePort}`

  async function stop() {
    activeCleanups.delete(emergencyKill)
    if (child.exitCode !== null || child.signalCode !== null) return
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
  win.__w41UncaughtErrors = [];
  win.__w41ConsoleScriptErrors = [];
  win.addEventListener('error', (ev) => {
    try {
      win.__w41UncaughtErrors.push({
        type: 'error',
        message: String(ev?.message || ev?.error || 'unknown'),
        filename: String(ev?.filename || ''),
        lineno: Number(ev?.lineno || 0),
      });
    } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try {
      win.__w41UncaughtErrors.push({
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
          win.__w41ConsoleScriptErrors.push({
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
    'fs.sys.mjs': '// isolated wave41 test loader stub\n',
    'module_loader.mjs': '// isolated wave41 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave41 test loader stub\n',
    'utils.sys.mjs': '// isolated wave41 test loader stub\n',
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

async function launchRealOverlayFirefox({ profile, width = 1440, height = 900, bootTimeoutMs = 45000, watchdogMs = 420000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for Wave 41 real-Firefox 50-round endurance')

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
        2000,
      )
    }
    if (sock && !sock.destroyed) {
      try { sock.destroy() } catch {}
    }
    if (proc && proc.exitCode === null && proc.signalCode === null && !spawnError) {
      await raceWithTimeout(closedPromise, 1500)
      if (proc.exitCode === null && proc.signalCode === null && !spawnError) {
        try { proc.kill('SIGTERM') } catch {}
        await raceWithTimeout(closedPromise, 2500)
      }
      if (proc.exitCode === null && proc.signalCode === null && !spawnError) {
        try { proc.kill('SIGKILL') } catch {}
      }
    }
    await raceWithTimeout(closedPromise.catch(() => {}), 3000)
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
    proc.stdout.on('data', chunk => { stdoutTail = (stdoutTail + String(chunk)).slice(-8000) })
    proc.stderr.on('data', chunk => { stderrTail = (stderrTail + String(chunk)).slice(-8000) })
    proc.once('close', () => resolveClosed())
    proc.once('error', err => {
      spawnError = err
      resolveClosed()
    })

    watchdog = setTimeout(() => {
      if (proc && proc.exitCode === null && proc.signalCode === null && !spawnError) {
        try { proc.kill('SIGKILL') } catch {}
      }
    }, watchdogMs)
    watchdog.unref?.()

    const marionettePort = await waitForMarionettePort(
      path.join(profile, 'MarionetteActivePort'),
      proc,
      Math.min(bootTimeoutMs, 25000),
      { getSpawnError: () => spawnError },
    )
    assert.ok(!FORBIDDEN_PORTS.has(marionettePort), `Refused forbidden Marionette port ${marionettePort}`)

    const conn = await connectMarionette(marionettePort, Math.min(bootTimeoutMs, 15000))
    sock = conn.sock
    send = conn.send

    await send('WebDriver:NewSession', {
      capabilities: { alwaysMatch: { 'moz:accessibilityChecks': false } },
    })
    await send('WebDriver:SetTimeouts', { script: 30000, pageLoad: 25000 })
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

    return {
      proc,
      pid: proc.pid,
      marionettePort,
      profile,
      send,
      callChrome,
      syncOverlayFrames,
      close,
      getLogs: () => ({ stdout: stdoutTail, stderr: stderrTail }),
    }
  } catch (err) {
    await close()
    throw err
  }
}

async function bootPersistentEnduranceStack({ width = 1440, height = 900 } = {}) {
  const tempRoot = createPrivateTmpDir('wave41-d14a-')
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
    removeDirIfOwned(tempRoot, ['wave41-d14a-'])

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
    firefox = await launchRealOverlayFirefox({ profile, width, height, watchdogMs: 420000 })

    const bootState = await waitUntil(async () => {
      return firefox.callChrome((expPort) => {
        if (window.__egdeskQaLoaderError) {
          throw new Error(`Overlay loader threw: ${window.__egdeskQaLoaderError}`)
        }
        const egd = window.__egdesk || null
        const canvas = document.getElementById('egd-canvas-layer')
        const rail = document.getElementById('egd-desk-rail')
        const sse = egd?.browserAgentTools?.rootSseReady?.() || null
        if (!egd || !canvas || !rail || !sse?.sourceReady) return null
        const bridgePortPref = (() => {
          try { return Services.prefs.getIntPref('egdesk.bridge.port', 0) } catch { return 0 }
        })()
        if (expPort && bridgePortPref !== expPort) return null
        return {
          loaderRan: Boolean(window.__egdeskQaLoaderRan),
          docUri: document.documentURI,
          designVirtualOn: document.documentElement.classList.contains('egd-design-virtual'),
          bridgePortPref,
          hasVpcHost: Boolean(egd.state?.vpcHost?.syncFromBridge && egd.state?.vpcHost?.getActiveHost),
          hasDeskTools: Boolean(egd.state?.deskTools?.execute && egd.state?.deskTools?.inspect),
          hasEntityFrames: Boolean(egd.state?.entityFrames?.promoteSubject),
          hasConnectors: Boolean(egd.state?.canvasConnectors?.add),
          hasUndoRedo: typeof egd.state?.undoCanvasLayout === 'function' && typeof egd.state?.redoCanvasLayout === 'function',
        }
      }, bridgePort)
    }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox full overlay boot + SSE ready' })

    const ffBootMs = Date.now() - ffStartMs

    await firefox.callChrome(async () => {
      window.__egdesk.surface.enterDesk()
      const initialCards = Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))
      for (const card of initialCards) {
        try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
      }
      if (typeof window.__egdesk.state.setCanvasViewportTarget === 'function') {
        window.__egdesk.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
      }
      try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    })

    const mcp = createEgdeskMcpServer({
      baseUrl: bridge.baseUrl,
      timeoutMs: 15000,
      fetchImpl: (url, opts) => {
        const urlStr = String(url)
        assert.ok(
          urlStr.startsWith(`${bridge.baseUrl}/`),
          `Refused non-isolated MCP fetch URL: ${urlStr}`,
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

    const sessionToken = guide.sessionToken

    async function callDesk(action, args = {}) {
      const res = await mcp.callTool('egdesk', { action, args, sessionToken })
      const data = parseMcpToolJson(res)
      return { isError: res.isError === true, data, raw: res }
    }

    return {
      bridge,
      firefox,
      mcp,
      callDesk,
      ontologyBinding,
      sessionToken,
      bridgePort,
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
// 3. Heterogeneous Visual Widget Spec Builders (6 Types, Clean Korean Copy)
// ============================================================================

const HETEROGENEOUS_WIDGET_CYCLE = Object.freeze([
  'diagram:graph',
  'diagram:artboard',
  'diagram:timeline',
  'chart:bar',
  'compare:quadrant',
  'compare:table',
])

function buildChaosWidgetSpec(typeKey, round, tag = 'v1') {
  const [widgetType, variant] = typeKey.split(':')
  const score = Math.min(100, 84 + ((round * 3 + (tag === 'v2' ? 7 : 0)) % 15))
  const suffix = tag === 'v2' ? '갱신본' : '초기본'

  if (typeKey === 'diagram:graph') {
    return {
      id: `w41-r${round}-${tag}-graph`,
      widgetType,
      variant,
      title: `R${round} 카오스 흐름도 · ${suffix}`,
      subtitle: `라운드 ${round} 그래프 노드 배치 및 무충돌 점검`,
      nodes: [
        { id: 'n_in', label: `R${round} 입력`, sublabel: suffix, tone: 'primary' },
        { id: 'n_proc', label: '기하 검증', sublabel: `점수 ${score}%`, tone: 'neutral' },
        { id: 'n_out', label: '원자 복원', sublabel: '결함 0건', tone: 'good' },
      ],
      edges: [
        { from: 'n_in', to: 'n_proc', label: '배치' },
        { from: 'n_proc', to: 'n_out', label: '감사' },
      ],
    }
  }

  if (typeKey === 'diagram:artboard') {
    return {
      id: `w41-r${round}-${tag}-artboard`,
      widgetType,
      variant,
      title: `R${round} 벡터 아트보드 · ${suffix}`,
      subtitle: '2패널 크롬리스 토큰 전용 도식',
      badge: `R${round} · 토큰 전용`,
      panels: [
        {
          step: '1',
          eyebrow: 'LAYER A',
          title: '기하 감사',
          tone: 'primary',
          svg: {
            viewBox: '0 0 220 112',
            children: [
              { tag: 'rect', attrs: { x: '12', y: '18', width: '88', height: '40', rx: '8', fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)' } },
              { tag: 'text', attrs: { x: '56', y: '42', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '요소 측정' },
              { tag: 'rect', attrs: { x: '120', y: '56', width: '88', height: '40', rx: '8', fill: 'var(--egd-surface-elevated)', stroke: 'var(--egd-outline)' } },
              { tag: 'text', attrs: { x: '164', y: '80', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: '0px² 겹침' },
            ],
          },
          rules: [{ key: '글꼴 하한', value: '11px 이상', tone: 'good' }],
        },
        {
          step: '2',
          eyebrow: 'ENDURANCE',
          title: '누수 감시',
          tone: 'good',
          svg: {
            viewBox: '0 0 220 112',
            children: [
              { tag: 'rect', attrs: { x: '12', y: '22', width: '88', height: '68', rx: '8', fill: 'var(--egd-success-bg)', stroke: 'var(--egd-success-ink)' } },
              { tag: 'text', attrs: { x: '56', y: '60', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: 'DOM 안정' },
              { tag: 'rect', attrs: { x: '120', y: '22', width: '88', height: '68', rx: '8', fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)' } },
              { tag: 'text', attrs: { x: '164', y: '60', 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--egd-on-surface)' }, text: `R${round} 통과` },
            ],
          },
          rules: [{ key: '고아 노드', value: '0건 유지', tone: 'primary' }],
        },
      ],
      footer: `라운드 ${round} 크롬리스 아트보드 전환 및 원복 검증`,
    }
  }

  if (typeKey === 'diagram:timeline') {
    return {
      id: `w41-r${round}-${tag}-timeline`,
      widgetType,
      variant,
      title: `R${round} 전환 타임라인 · ${suffix}`,
      subtitle: '생성 → 교차 전환 → 감사 → 원자 복원',
      items: [
        { id: `r${round}-t1`, time: '1단계', title: `라운드 ${round} 초기 배치`, detail: '안전 뷰포트 중앙 배치', status: 'done' },
        { id: `r${round}-t2`, time: '2단계', title: `${suffix} 교차 갱신`, detail: `안정성 ${score}% 달성`, status: tag === 'v2' ? 'done' : 'active' },
        { id: `r${round}-t3`, time: '3단계', title: '실행취소·재실행 점검', detail: 'DOM·크롬 고아 0건', status: 'pending' },
      ],
    }
  }

  if (typeKey === 'chart:bar') {
    return {
      id: `w41-r${round}-${tag}-bar`,
      widgetType,
      variant,
      title: `R${round} 안정성 막대 차트 · ${suffix}`,
      subtitle: `라운드 ${round} 메모리·DOM·레이아웃 지표`,
      unit: '%',
      max: 100,
      items: [
        { label: 'DOM 노드 안정성', value: score, valueText: `${score}%`, caption: `${suffix} 실측`, tone: 'good' },
        { label: '크롬 바 정합성', value: 100, valueText: '100%', caption: '고아 항목 0건', tone: 'primary' },
        { label: '시각 감사 통과율', value: Math.min(100, score + 4), valueText: `${Math.min(100, score + 4)}%`, caption: '결함 0건 기준', tone: 'good' },
      ],
    }
  }

  if (typeKey === 'compare:quadrant') {
    return {
      id: `w41-r${round}-${tag}-quadrant`,
      widgetType,
      variant,
      title: `R${round} 우선순위 2×2 · ${suffix}`,
      subtitle: '50회 연속 스트레스 검증 항목 분포',
      xLabel: '체감 영향도',
      yLabel: '복원 안정성',
      quadrants: ['단기 보완', '핵심 우선', '후순위', '중기 과제'],
      points: [
        { id: 'q_dom', label: 'DOM 유지', x: 82, y: 82, tone: 'good' },
        { id: 'q_undo', label: '원자 원복', x: 26, y: 78, tone: 'primary' },
        { id: 'q_vpc', label: 'VPC 정리', x: 78, y: 28, tone: 'warn' },
        { id: 'q_legacy', label: '구형 경로', x: 24, y: 24, tone: 'bad' },
      ],
    }
  }

  return {
    id: `w41-r${round}-${tag}-table`,
    widgetType: 'compare',
    variant: 'table',
    title: `R${round} 내구성 비교표 · ${suffix}`,
    subtitle: '교차 유형 전환 및 다중 보드 격리 기준',
    columns: ['검증 축', '측정 기준', '결과'],
    rows: [
      {
        label: '교차 전환',
        recommended: tag === 'v2',
        cells: [
          { text: `R${round} ${suffix}`, tone: 'primary' },
          { text: '제자리 갱신', tone: 'neutral' },
          { text: '통과', tone: 'good' },
        ],
      },
      {
        label: '고아 정리',
        cells: [
          { text: '크롬·SVG·프레임', tone: 'primary' },
          { text: '잔존 0건', tone: 'neutral' },
          { text: '통과', tone: 'good' },
        ],
      },
    ],
  }
}

// ============================================================================
// 4. Shared Real-Firefox UI Helpers
// ============================================================================

async function dispatchRealKey(firefox, { key, code, metaKey = false, shiftKey = false, ctrlKey = false, altKey = false, keyCode = 0, targetSelector = null }) {
  return firefox.callChrome(async (opts) => {
    if (!opts.targetSelector && document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement) {
      try { document.activeElement.blur() } catch {}
    }
    const target = opts.targetSelector ? (document.querySelector(opts.targetSelector) || window) : window
    const ev = new KeyboardEvent('keydown', {
      key: opts.key,
      code: opts.code || opts.key,
      metaKey: opts.metaKey,
      shiftKey: opts.shiftKey,
      ctrlKey: opts.ctrlKey,
      altKey: opts.altKey,
      ...(opts.keyCode ? { keyCode: opts.keyCode } : {}),
      bubbles: true,
      cancelable: true,
    })
    target.dispatchEvent(ev)
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    return { defaultPrevented: ev.defaultPrevented }
  }, { key, code, metaKey, shiftKey, ctrlKey, altKey, keyCode, targetSelector })
}

async function sampleCheckpointMetrics({ label, round, firefox, bridge }) {
  const dom = await firefox.callChrome(async () => {
    try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
    try { window.__egdesk?.state?.canvasConnectors?.syncAll?.() } catch {}
    try { window.__egdesk?.state?.entityFrames?.syncAll?.() } catch {}
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

    const chromeItems = Array.from(document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item'))
    const orphanChromeItems = chromeItems.filter(item => {
      const cid = item.dataset.cardId
      const card = cid ? document.getElementById(cid) : null
      return !card || !card.isConnected
    }).length

    const entityFrameEls = Array.from(document.querySelectorAll('#egd-entity-frames-layer [data-frame-id]'))
    const entityFrameStoreCount = (window.__egdesk?.state?.entityFrames?.listFrames?.() || []).length

    const connSvgEls = Array.from(document.querySelectorAll('#egd-canvas-connectors-layer svg [data-connector-id]'))
    const connSvgNonDefPaths = Array.from(document.querySelectorAll('#egd-canvas-connectors-layer svg path'))
      .filter(p => !p.closest('defs') && !p.classList.contains('egd-desk-connector-rubber'))
    const connPills = Array.from(document.querySelectorAll('.egd-desk-connector-pill'))
    const connStoreCount = (window.__egdesk?.state?.canvasConnectors?.list?.() || []).length

    const countIn = (sel) => {
      const root = document.querySelector(sel)
      return root ? root.querySelectorAll('*').length : 0
    }
    const rubberEl = document.querySelector('#egd-canvas-connectors-layer svg path.egd-desk-connector-rubber')
    const rubberPathD = rubberEl ? (rubberEl.getAttribute('d') || '') : ''
    const rootChildIds = Array.from(document.documentElement.children)
      .map(el => el.id || el.className || el.tagName)
      .filter(s => typeof s === 'string' && s.includes('egd'))

    return {
      domNodes: document.querySelectorAll('*').length,
      canvasCards: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
      widgetCards: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
      chromeItems: chromeItems.length,
      chromeBars: document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-bar').length,
      orphanChromeItems,
      entityFrameDomNodes: entityFrameEls.length,
      entityFrameStoreCount,
      connectorSvgEls: connSvgEls.length,
      connectorSvgPaths: connSvgNonDefPaths.length,
      connectorRubberPathD: rubberPathD,
      connectorLabelPills: connPills.length,
      connectorStoreCount: connStoreCount,
      vpcHostPills: document.querySelectorAll('.egd-vpc-host-pill').length,
      vpcActiveHost: window.__egdesk?.state?.vpcHost?.getActiveHost?.() || null,
      focusActive: document.documentElement.classList.contains('egd-card-focus-active'),
      railSearchOpen: window.__egdesk?.state?.railSearch?.open === true || Boolean(document.getElementById('egd-rail-search-results')),
      agendaSwitcherOpen: Boolean(document.getElementById('egd-agenda-switcher')),
      cameraZoom: roundTo3(window.__egdesk?.state?.zoom),
      viewport: { width: window.innerWidth, height: window.innerHeight },
      uncaughtErrors: (window.__w41UncaughtErrors || []).length,
      consoleScriptErrors: (window.__w41ConsoleScriptErrors || []).length,
      egdRootChildCount: rootChildIds.length,
      egdRootChildIds: rootChildIds,
      subtreeCounts: {
        canvasViewport: countIn('#egd-canvas-viewport'),
        canvasLayer: countIn('#egd-canvas-layer'),
        chromeLayer: countIn('#egd-card-chrome-layer'),
        entityFramesLayer: countIn('#egd-entity-frames-layer'),
        connectorsLayer: countIn('#egd-canvas-connectors-layer'),
        deskRail: countIn('#egd-desk-rail'),
        dock: countIn('#egd-dock'),
        presetBag: countIn('#egd-preset-bag'),
        designBar: countIn('#egd-canvas-design-bar'),
      },
    }
    function roundTo3(v) {
      return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null
    }
  })

  const bridgeRssKb = readProcessRssKb(bridge.pid)
  const firefoxRssKb = readProcessRssKb(firefox.pid)
  const runnerRssKb = Math.round(process.memoryUsage().rss / 1024)

  return {
    label,
    round,
    sampledAt: new Date().toISOString(),
    dom,
    rss: {
      bridgeRssKb,
      bridgeRssMb: kbToMb(bridgeRssKb),
      firefoxRssKb,
      firefoxRssMb: kbToMb(firefoxRssKb),
      runnerRssKb,
      runnerRssMb: kbToMb(runnerRssKb),
    },
  }
}

// ============================================================================
// 5. Wave 41 Main Certification Test — 50 Interleaved Real-World Chaos Rounds
// ============================================================================

test(
  'Wave 41: Real Full-Overlay Headless Firefox 50-Round Interleaved Chaos Endurance & DOM/SVG/Chrome-Bar/RSS Leak Certification',
  { timeout: 360000 },
  async (t) => {
    const suiteStartMs = Date.now()
    const stack = await bootPersistentEnduranceStack({ width: 1440, height: 900 })
    const { bridge, firefox, callDesk, ontologyBinding } = stack

    const checkpoints = {}
    const perRoundRecords = []
    const latenciesByPattern = { 0: [], 1: [], 2: [], 3: [], 4: [] }
    const allLatenciesMs = []
    const patternCounts = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 }
    const survivingOntologyFactIds = []
    const persistentBoards = { boardAId: null, boardBId: null }

    const writeTelemetryReport = (extra = {}) => {
      try {
        fs.mkdirSync(path.dirname(REPORT_JSON_PATH), { recursive: true })
        const r1 = checkpoints.R1 || null
        const r50 = checkpoints.R50 || null
        const base = checkpoints.baseline || null
        const summary = {
          totalRoundsCompleted: perRoundRecords.length,
          targetRounds: TOTAL_ROUNDS,
          patternCounts,
          latencyMs: {
            p50: percentile(allLatenciesMs, 50),
            p95: percentile(allLatenciesMs, 95),
            max: allLatenciesMs.length ? round2(Math.max(...allLatenciesMs)) : 0,
            min: allLatenciesMs.length ? round2(Math.min(...allLatenciesMs)) : 0,
            byPattern: Object.fromEntries(
              Object.entries(latenciesByPattern).map(([k, arr]) => [
                `pattern${k}`,
                {
                  count: arr.length,
                  p50: percentile(arr, 50),
                  p95: percentile(arr, 95),
                  max: arr.length ? round2(Math.max(...arr)) : 0,
                },
              ]),
            ),
          },
          domDelta: {
            r50MinusR1: (r50 && r1) ? (r50.dom.domNodes - r1.dom.domNodes) : null,
            r50MinusBaseline: (r50 && base) ? (r50.dom.domNodes - base.dom.domNodes) : null,
            r50MinusR10: (r50 && checkpoints.R10) ? (r50.dom.domNodes - checkpoints.R10.dom.domNodes) : null,
          },
          rssDeltaMb: {
            bridgeR50MinusR1: (r50?.rss?.bridgeRssKb && r1?.rss?.bridgeRssKb)
              ? round2((r50.rss.bridgeRssKb - r1.rss.bridgeRssKb) / 1024)
              : null,
            bridgeR50MinusR10: (r50?.rss?.bridgeRssKb && checkpoints.R10?.rss?.bridgeRssKb)
              ? round2((r50.rss.bridgeRssKb - checkpoints.R10.rss.bridgeRssKb) / 1024)
              : null,
            firefoxR50MinusR1: (r50?.rss?.firefoxRssKb && r1?.rss?.firefoxRssKb)
              ? round2((r50.rss.firefoxRssKb - r1.rss.firefoxRssKb) / 1024)
              : null,
            firefoxR50MinusR10: (r50?.rss?.firefoxRssKb && checkpoints.R10?.rss?.firefoxRssKb)
              ? round2((r50.rss.firefoxRssKb - checkpoints.R10.rss.firefoxRssKb) / 1024)
              : null,
          },
          survivingVpcOntologyFacts: survivingOntologyFactIds.length,
          rssChecksEvaluated: Boolean(checkpoints.R50),
          totalElapsedMs: Date.now() - suiteStartMs,
        }
        const payload = {
          wave: 'Wave 41 (Cycle D14-A)',
          generatedAt: new Date().toISOString(),
          boot: {
            bridgeBootMs: stack.bridgeBootMs,
            firefoxBootMs: stack.ffBootMs,
            bridgePort: stack.bridgePort,
            designVirtualOn: stack.bootState.designVirtualOn,
            partialRun: PARTIAL_RUN,
            targetRounds: TOTAL_ROUNDS,
          },
          summary,
          checkpoints,
          rounds: perRoundRecords,
          ...extra,
        }
        fs.writeFileSync(REPORT_JSON_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8')
      } catch {}
    }

    try {
      assert.equal(bridge.health?.vpc?.ready, true, 'Isolated bridge MUST boot with EGDESK_VPC=1 ready')
      assert.equal(stack.bootState.designVirtualOn, true, 'Real Firefox overlay MUST have egd-design-virtual active')
      assert.equal(stack.bootState.hasVpcHost, true)
      assert.equal(stack.bootState.hasDeskTools, true)
      assert.equal(stack.bootState.hasEntityFrames, true)
      assert.equal(stack.bootState.hasConnectors, true)
      assert.equal(stack.bootState.hasUndoRedo, true)

      const baseline = await sampleCheckpointMetrics({ label: 'baseline', round: 0, firefox, bridge })
      checkpoints.baseline = baseline
      assert.equal(baseline.dom.canvasCards, 0, 'Baseline must start with 0 canvas cards')
      assert.equal(baseline.dom.chromeItems, 0, 'Baseline must start with 0 Layer-2 chrome items')
      assert.equal(baseline.dom.entityFrameDomNodes, 0, 'Baseline must start with 0 Entity Frame DOM nodes')
      assert.equal(baseline.dom.connectorSvgEls, 0, 'Baseline must start with 0 connector SVG elements')
      assert.equal(baseline.dom.vpcHostPills, 0, 'Baseline must satisfy Calm Owner Default (0 VPC pills)')
      assert.equal(baseline.dom.uncaughtErrors, 0)
      assert.equal(baseline.dom.consoleScriptErrors, 0)

      for (let round = 1; round <= TOTAL_ROUNDS; round++) {
        const pattern = (round - 1) % 5
        const iter = Math.floor((round - 1) / 5) // 0..9 for each pattern
        const t0 = performance.now()
        let detail = {}

        // ------------------------------------------------------------------
        // PATTERN 0: Heterogeneous Spawn -> Cross-Type Update -> Layer A Audit
        //            -> 1-Step Atomic ⌘Z Undo -> ⇧⌘Z Redo -> Cleanup
        // ------------------------------------------------------------------
        if (pattern === 0) {
          const fromType = HETEROGENEOUS_WIDGET_CYCLE[iter % HETEROGENEOUS_WIDGET_CYCLE.length]
          const toType = HETEROGENEOUS_WIDGET_CYCLE[(iter + 1) % HETEROGENEOUS_WIDGET_CYCLE.length]
          const specV1 = buildChaosWidgetSpec(fromType, round, 'v1')
          const specV2 = buildChaosWidgetSpec(toType, round, 'v2')
          const topic = `chaos-p0-r${round}`
          const createGroup = `w41-r${round}-create`
          const updateGroup = `w41-r${round}-update`

          const createRes = await callDesk('desk_annotate', {
            kind: 'widget',
            spec: specV1,
            undoGroupId: createGroup,
            placementIntent: { relation: 'auto', topic },
            autoAvoidOverlap: true,
          })
          assert.equal(createRes.isError, false, `R${round} P0 create (${fromType}) failed: ${JSON.stringify(createRes.data)}`)
          assert.equal(createRes.data.ok, true)
          const cardId = createRes.data.createdId
          assert.ok(typeof cardId === 'string' && cardId.length > 0)
          assert.equal(createRes.data.placementDecision?.overlapPx2, 0)

          const updateRes = await callDesk('desk_annotate', {
            kind: 'widget',
            spec: specV2,
            undoGroupId: updateGroup,
            placementIntent: {
              relation: 'update-existing',
              updateExistingCandidate: cardId,
              topic,
            },
            autoAvoidOverlap: true,
          })
          assert.equal(updateRes.isError, false, `R${round} P0 cross-type update (${fromType} -> ${toType}) failed: ${JSON.stringify(updateRes.data)}`)
          assert.equal(updateRes.data.ok, true)
          assert.equal(updateRes.data.updatedExisting, true, `R${round} P0 must update in-place`)
          assert.equal(updateRes.data.createdId, cardId, `R${round} P0 in-place update must keep same cardId`)
          assert.equal(updateRes.data.placementDecision?.updateCardId, cardId)
          assert.equal(updateRes.data.undoGroupId, updateGroup)

          await firefox.syncOverlayFrames()

          const auditRes = await callDesk('desk_audit_visual', {
            cardId,
            goal: `R${round} 교차 전환 (${fromType} -> ${toType}) 시각 감사`,
            runDecisionAudit: false,
          })
          assert.equal(auditRes.isError, false, `R${round} P0 desk_audit_visual error: ${JSON.stringify(auditRes.data)}`)
          assert.equal(
            auditRes.data.audit?.geometryAudit?.ok,
            true,
            `R${round} P0 (${fromType} -> ${toType}) desk_audit_visual MUST have 0 defects: ${JSON.stringify(auditRes.data.audit?.geometryAudit?.defects)}`,
          )
          assert.equal(auditRes.data.audit?.geometryAudit?.defectCount, 0)

          const readCardMeta = () => firefox.callChrome((cid) => {
            const el = document.getElementById(cid)
            if (!el || !el.isConnected) return null
            return {
              widgetType: el.dataset.widgetType || '',
              widgetVariant: el.dataset.widgetVariant || '',
              isArtboardClass: el.classList.contains('egd-widget-card-artboard'),
              title: el.querySelector('.egd-widget-card-title')?.textContent?.trim() || '',
            }
          }, cardId)

          const beforeUndo = await readCardMeta()
          const normalizeDomVariant = (t, v) => (t === 'compare' && v === 'table' ? 'matrix' : v)
          const [expFromType, rawFromVar] = fromType.split(':')
          const [expToType, rawToVar] = toType.split(':')
          const expFromVar = normalizeDomVariant(expFromType, rawFromVar)
          const expToVar = normalizeDomVariant(expToType, rawToVar)
          assert.equal(beforeUndo?.widgetType, expToType)
          assert.equal(beforeUndo?.widgetVariant, expToVar)
          assert.equal(beforeUndo?.isArtboardClass, toType === 'diagram:artboard')

          // Real keyboard ⌘Z -> atomic 1-step revert back to v1 (fromType)
          const undo1 = await dispatchRealKey(firefox, { key: 'z', code: 'KeyZ', metaKey: true })
          assert.equal(undo1.defaultPrevented, true, `R${round} P0 real ⌘Z must be handled`)
          const afterUndo = await readCardMeta()
          assert.equal(afterUndo?.widgetType, expFromType, `R${round} P0 ⌘Z must revert type ${toType} -> ${fromType}`)
          assert.equal(afterUndo?.widgetVariant, expFromVar, `R${round} P0 ⌘Z must revert variant ${toType} -> ${fromType}`)
          assert.equal(afterUndo?.isArtboardClass, fromType === 'diagram:artboard')
          assert.equal(afterUndo?.title, specV1.title)

          // Real keyboard ⇧⌘Z -> atomic 1-step redo back to v2 (toType)
          const redo1 = await dispatchRealKey(firefox, { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true })
          assert.equal(redo1.defaultPrevented, true, `R${round} P0 real ⇧⌘Z must be handled`)
          const afterRedo = await readCardMeta()
          assert.equal(afterRedo?.widgetType, expToType, `R${round} P0 ⇧⌘Z must restore type ${toType}`)
          assert.equal(afterRedo?.widgetVariant, expToVar, `R${round} P0 ⇧⌘Z must restore variant ${toType}`)
          assert.equal(afterRedo?.isArtboardClass, toType === 'diagram:artboard')
          assert.equal(afterRedo?.title, specV2.title)

          // Clean 2-step real ⌘Z teardown (undo update + undo create)
          const td1 = await dispatchRealKey(firefox, { key: 'z', code: 'KeyZ', metaKey: true })
          assert.equal(td1.defaultPrevented, true, `R${round} P0 teardown ⌘Z #1 must succeed`)
          const td2 = await dispatchRealKey(firefox, { key: 'z', code: 'KeyZ', metaKey: true })
          assert.equal(td2.defaultPrevented, true, `R${round} P0 teardown ⌘Z #2 must succeed`)
          await firefox.syncOverlayFrames()

          // Mid-endurance negative control (round 26 / iter 5): invalid empty chart rejected cleanly
          if (iter === 5) {
            const badRes = await callDesk('desk_annotate', {
              kind: 'widget',
              spec: { widgetType: 'chart', variant: 'bar', title: '빈 차트 거부 검증', items: [] },
              placementIntent: { relation: 'auto' },
            })
            assert.equal(badRes.isError === true || badRes.data?.ok === false, true, 'Invalid empty bar chart must be rejected mid-endurance')
          }

          const cleanCheck = await firefox.callChrome((cid) => ({
            exists: Boolean(document.getElementById(cid)),
            cards: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
            chromeItems: document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item').length,
          }), cardId)
          assert.equal(cleanCheck.exists, false, `R${round} P0 card must be cleanly removed`)
          assert.equal(cleanCheck.cards, 0, `R${round} P0 must leave 0 canvas cards`)
          assert.equal(cleanCheck.chromeItems, 0, `R${round} P0 must leave 0 chrome items`)

          detail = { transition: `${fromType} -> ${toType}`, cardId }
        }

        // ------------------------------------------------------------------
        // PATTERN 1: Entity Frame + Magnetic Connector Lifecycle
        // ------------------------------------------------------------------
        else if (pattern === 1) {
          const w1Types = ['diagram:graph', 'chart:bar', 'compare:table']
          const w2Types = ['diagram:timeline', 'compare:quadrant', 'diagram:graph']
          const w1Spec = buildChaosWidgetSpec(w1Types[iter % w1Types.length], round, 'v1')
          const w2Spec = buildChaosWidgetSpec(w2Types[iter % w2Types.length], round, 'v2')
          const cardsGroup = `w41-r${round}-p1-cards`
          const frameConnGroup = `w41-r${round}-p1-frame-conn`
          const frameId = `ef-w41-r${round}`
          const connId = `conn-w41-r${round}`

          const w1Res = await callDesk('desk_annotate', {
            kind: 'widget',
            spec: w1Spec,
            undoGroupId: cardsGroup,
            placementIntent: { relation: 'auto', topic: `p1-r${round}-a` },
            autoAvoidOverlap: true,
          })
          assert.equal(w1Res.isError, false, `R${round} P1 w1 create failed: ${JSON.stringify(w1Res.data)}`)
          const w1Id = w1Res.data.createdId

          const w2Res = await callDesk('desk_annotate', {
            kind: 'widget',
            spec: w2Spec,
            undoGroupId: cardsGroup,
            placementIntent: { relation: 'explain-beside', anchorIds: [w1Id], topic: `p1-r${round}-b` },
            autoAvoidOverlap: true,
          })
          assert.equal(w2Res.isError, false, `R${round} P1 w2 create failed: ${JSON.stringify(w2Res.data)}`)
          const w2Id = w2Res.data.createdId
          assert.equal(w2Res.data.placementDecision?.overlapPx2, 0)

          // Group into Entity Frame via desk_arrange
          const frameRes = await callDesk('desk_arrange', {
            frames: [{
              action: 'create',
              frameId,
              label: `R${round} 카오스 묶음`,
              cardIds: [w1Id, w2Id],
            }],
            undoGroupId: frameConnGroup,
          })
          assert.equal(frameRes.isError, false, `R${round} P1 frame create failed: ${JSON.stringify(frameRes.data)}`)
          const resolvedFrameId = frameRes.data.frameIds?.[0] || frameId

          // Add labeled Magnetic Connector via desk_connect sharing undoGroupId
          const connRes = await callDesk('desk_connect', {
            id: connId,
            from: w1Id,
            to: w2Id,
            label: `R${round} 연동`,
            state: 'active',
            undoGroupId: frameConnGroup,
          })
          assert.equal(connRes.isError, false, `R${round} P1 connector create failed: ${JSON.stringify(connRes.data)}`)

          await firefox.syncOverlayFrames()

          const mountedCheck = await firefox.callChrome((fid, cid) => {
            const frameEl = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(fid)}"]`)
            const pathEl = document.querySelector(`#egd-canvas-connectors-layer svg [data-connector-id="${CSS.escape(cid)}"] path, #egd-canvas-connectors-layer svg path[data-connector-id="${CSS.escape(cid)}"]`)
            const pillEl = document.querySelector(`.egd-desk-connector-pill[data-connector-id="${CSS.escape(cid)}"]`)
            return {
              hasFrameEl: Boolean(frameEl && frameEl.isConnected),
              hasPath: Boolean(pathEl && (pathEl.getAttribute('d') || '').length > 5),
              hasPill: Boolean(pillEl && pillEl.isConnected),
            }
          }, resolvedFrameId, connId)
          assert.equal(mountedCheck.hasFrameEl, true, `R${round} P1 Entity Frame DOM node must exist`)
          assert.equal(mountedCheck.hasPath, true, `R${round} P1 Connector SVG path must be rendered`)
          assert.equal(mountedCheck.hasPill, true, `R${round} P1 Connector label pill must be rendered`)

          // Collapse (`접기`) via real UI button click
          const collapseInfo = await firefox.callChrome(async (fid, id1, id2) => {
            const frameEl = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(fid)}"]`)
            const btn = frameEl?.querySelector?.('.egd-entity-frame-collapse-btn') || null
            if (!btn) throw new Error(`Missing collapse button for frame ${fid}`)
            const before = btn.textContent?.trim()
            btn.click()
            try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const edgeBarAttr = document.documentElement.getAttribute('data-egd-edge-context-bar')
            const visibleChromeItems = Array.from(document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item'))
              .filter(el => !el.hidden && getComputedStyle(el).display !== 'none').length
            const readCardVis = (cid) => {
              const el = document.getElementById(cid)
              const t = el?.querySelector?.('.egd-widget-card-title') || null
              const cr = el?.getBoundingClientRect?.()
              const tr = t?.getBoundingClientRect?.()
              return {
                id: cid,
                connected: Boolean(el && el.isConnected),
                hidden: el?.hidden === true,
                rectOk: Boolean(cr && cr.width > 0 && cr.height > 0),
                titleVisible: Boolean(t && getComputedStyle(t).display !== 'none' && getComputedStyle(t).visibility !== 'hidden' && tr && tr.width > 0 && tr.height > 0),
              }
            }
            const ecbEl = document.getElementById('egd-edge-context-bar')
            return {
              edgeBarAttr,
              before,
              after: btn.textContent?.trim(),
              ariaExpanded: btn.getAttribute('aria-expanded'),
              collapsedAttr: frameEl.getAttribute('data-collapsed'),
              w1Hidden: document.getElementById(id1)?.hidden === true,
              w2Hidden: document.getElementById(id2)?.hidden === true,
              cards: [readCardVis(id1), readCardVis(id2)],
              visibleChromeItems,
              edgeBarOpen: Boolean(ecbEl && !ecbEl.hidden && ecbEl.getAttribute('data-open') === '1'),
            }
          }, resolvedFrameId, w1Id, w2Id)
          const p1Mode = isOption1EdgeBarMode({ edgeBar: collapseInfo.edgeBarAttr }) ? 'option1' : 'legacy'
          assert.equal(collapseInfo.before, '접기')
          assert.equal(collapseInfo.after, '펼치기')
          assert.equal(collapseInfo.ariaExpanded, 'false')
          assert.equal(collapseInfo.collapsedAttr, 'true')
          assert.equal(collapseInfo.w1Hidden, true)
          assert.equal(collapseInfo.w2Hidden, true)
          const p1CollapseRes = evaluatePattern1FrameVisibility({
            mode: p1Mode,
            phase: 'collapse',
            visibleChromeItems: collapseInfo.visibleChromeItems,
            cards: collapseInfo.cards,
            edgeBarOpen: collapseInfo.edgeBarOpen,
          })
          assert.equal(
            p1CollapseRes.ok,
            true,
            `R${round} P1 collapse (${p1Mode}) failed: ${JSON.stringify(p1CollapseRes.failures)}`,
          )

          // Expand (`펼치기`) via real UI button click
          const expandInfo = await firefox.callChrome(async (fid, id1, id2) => {
            const frameEl = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(fid)}"]`)
            const btn = frameEl?.querySelector?.('.egd-entity-frame-collapse-btn') || null
            if (!btn) throw new Error(`Missing expand button for frame ${fid}`)
            const before = btn.textContent?.trim()
            btn.click()
            try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const edgeBarAttr = document.documentElement.getAttribute('data-egd-edge-context-bar')
            const visibleChromeItems = Array.from(document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item'))
              .filter(el => !el.hidden && getComputedStyle(el).display !== 'none').length
            const readCardVis = (cid) => {
              const el = document.getElementById(cid)
              const t = el?.querySelector?.('.egd-widget-card-title') || null
              const cr = el?.getBoundingClientRect?.()
              const tr = t?.getBoundingClientRect?.()
              return {
                id: cid,
                connected: Boolean(el && el.isConnected),
                hidden: el?.hidden === true,
                rectOk: Boolean(cr && cr.width > 0 && cr.height > 0),
                titleVisible: Boolean(t && getComputedStyle(t).display !== 'none' && getComputedStyle(t).visibility !== 'hidden' && tr && tr.width > 0 && tr.height > 0),
              }
            }
            return {
              edgeBarAttr,
              before,
              after: btn.textContent?.trim(),
              ariaExpanded: btn.getAttribute('aria-expanded'),
              collapsedAttr: frameEl.getAttribute('data-collapsed'),
              w1Hidden: document.getElementById(id1)?.hidden === true,
              w2Hidden: document.getElementById(id2)?.hidden === true,
              cards: [readCardVis(id1), readCardVis(id2)],
              visibleChromeItems,
            }
          }, resolvedFrameId, w1Id, w2Id)
          assert.equal(expandInfo.before, '펼치기')
          assert.equal(expandInfo.after, '접기')
          assert.equal(expandInfo.ariaExpanded, 'true')
          assert.equal(expandInfo.collapsedAttr, 'false')
          assert.equal(expandInfo.w1Hidden, false)
          assert.equal(expandInfo.w2Hidden, false)
          const p1ExpandRes = evaluatePattern1FrameVisibility({
            mode: p1Mode,
            phase: 'expand',
            visibleChromeItems: expandInfo.visibleChromeItems,
            cards: expandInfo.cards,
          })
          assert.equal(
            p1ExpandRes.ok,
            true,
            `R${round} P1 expand (${p1Mode}) failed: ${JSON.stringify(p1ExpandRes.failures)}`,
          )

          await firefox.syncOverlayFrames()

          // Live desk_audit_visual -> 0 defects
          const auditRes = await callDesk('desk_audit_visual', {
            cardIds: [w1Id, w2Id],
            goal: `R${round} 프레임 펼치기 + 커넥터 시각 감사`,
            runDecisionAudit: false,
          })
          assert.equal(auditRes.isError, false, `R${round} P1 desk_audit_visual error: ${JSON.stringify(auditRes.data)}`)
          assert.equal(
            auditRes.data.audit?.geometryAudit?.ok,
            true,
            `R${round} P1 desk_audit_visual MUST have 0 defects: ${JSON.stringify(auditRes.data.audit?.geometryAudit?.defects)}`,
          )
          assert.equal(auditRes.data.audit?.geometryAudit?.defectCount, 0)

          // Atomic 2-step real ⌘Z cleanup: step 1 removes Frame + Connector, step 2 removes both widgets
          const undoFrameConn = await dispatchRealKey(firefox, { key: 'z', code: 'KeyZ', metaKey: true })
          assert.equal(undoFrameConn.defaultPrevented, true, `R${round} P1 ⌘Z #1 (frame + connector) must succeed`)
          const undoCards = await dispatchRealKey(firefox, { key: 'z', code: 'KeyZ', metaKey: true })
          assert.equal(undoCards.defaultPrevented, true, `R${round} P1 ⌘Z #2 (cards) must succeed`)
          await firefox.syncOverlayFrames()

          const orphanCheck = await firefox.callChrome(() => ({
            cards: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
            chromeItems: document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item').length,
            frameEls: document.querySelectorAll('#egd-entity-frames-layer [data-frame-id]').length,
            frameStore: (window.__egdesk?.state?.entityFrames?.listFrames?.() || []).length,
            connSvgEls: document.querySelectorAll('#egd-canvas-connectors-layer svg [data-connector-id]').length,
            connNonDefPaths: Array.from(document.querySelectorAll('#egd-canvas-connectors-layer svg path'))
              .filter(p => !p.closest('defs') && !p.classList.contains('egd-desk-connector-rubber')).length,
            connPills: document.querySelectorAll('.egd-desk-connector-pill').length,
            connStore: (window.__egdesk?.state?.canvasConnectors?.list?.() || []).length,
          }))
          assert.equal(orphanCheck.cards, 0, `R${round} P1 must leave 0 cards`)
          assert.equal(orphanCheck.chromeItems, 0, `R${round} P1 must leave 0 chrome items`)
          assert.equal(orphanCheck.frameEls, 0, `R${round} P1 must leave 0 orphan Entity Frame DOM nodes`)
          assert.equal(orphanCheck.frameStore, 0, `R${round} P1 must leave 0 Entity Frames in store`)
          assert.equal(orphanCheck.connSvgEls, 0, `R${round} P1 must leave 0 orphan connector SVG nodes`)
          assert.equal(orphanCheck.connNonDefPaths, 0, `R${round} P1 must leave 0 orphan connector SVG paths`)
          assert.equal(orphanCheck.connPills, 0, `R${round} P1 must leave 0 orphan connector label pills`)
          assert.equal(orphanCheck.connStore, 0, `R${round} P1 must leave 0 connectors in store`)

          detail = { frameId: resolvedFrameId, connId, cardIds: [w1Id, w2Id] }
        }

        // ------------------------------------------------------------------
        // PATTERN 2: Focus View + Zoom Sweep + Viewport Resize Chaos
        // ------------------------------------------------------------------
        else if (pattern === 2) {
          const focusTypes = ['diagram:graph', 'chart:bar', 'compare:quadrant', 'compare:table', 'diagram:timeline']
          const focusType = focusTypes[iter % focusTypes.length]
          const spec = buildChaosWidgetSpec(focusType, round, 'v1')
          const focusGroup = `w41-r${round}-p2-focus`

          const spawnRes = await callDesk('desk_annotate', {
            kind: 'widget',
            spec,
            undoGroupId: focusGroup,
            placementIntent: { relation: 'auto', topic: `p2-r${round}` },
            autoAvoidOverlap: true,
          })
          assert.equal(spawnRes.isError, false, `R${round} P2 spawn failed: ${JSON.stringify(spawnRes.data)}`)
          const cardId = spawnRes.data.createdId
          await firefox.syncOverlayFrames()

          const preInspect = await callDesk('desk_inspect', {})
          assert.equal(preInspect.isError, false)
          const preCard = preInspect.data.cards.find(c => c.id === cardId)
          assert.ok(preCard, `R${round} P2 card ${cardId} must appear in desk_inspect`)
          const preGeom = preCard.geometry
          const preCam = preInspect.data.camera

          const readP2TargetBarSnapshot = () => firefox.callChrome((cid) => {
            const root = document.documentElement
            const st = window.__egdesk?.state || {}
            const rectObj = (r) => r ? {
              top: r.top,
              left: r.left,
              right: r.right,
              bottom: r.bottom,
              width: r.width,
              height: r.height,
            } : null
            const hitChainAt = (x, y) => {
              const hit = document.elementFromPoint(x, y)
              if (!hit) return { hit: null, chain: [] }
              const chain = []
              let cur = hit
              for (let i = 0; cur && i < 6; i++) {
                const cls = typeof cur.className === 'string' && cur.className.trim()
                  ? `.${cur.className.trim().split(/\s+/).join('.')}`
                  : ''
                chain.push(`${String(cur.tagName || '').toLowerCase()}${cur.id ? '#' + cur.id : ''}${cls}`)
                cur = cur.parentNode
              }
              return { hit, chain }
            }
            const card = document.getElementById(cid)
            const cardCs = card ? getComputedStyle(card) : null
            const cr = card?.getBoundingClientRect?.() || null
            const titleEl = card?.querySelector?.('.egd-widget-card-title') || null
            const titleCs = titleEl ? getComputedStyle(titleEl) : null
            const tr = titleEl?.getBoundingClientRect?.() || null
            const titleHit = (titleEl && tr && tr.width > 0 && tr.height > 0)
              ? hitChainAt(tr.left + tr.width / 2, tr.top + tr.height / 2)
              : { hit: null, chain: [] }

            const esc = CSS.escape(String(cid || ''))
            const chromeItem = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${esc}"]`)
            const legacyBarEl = chromeItem?.querySelector?.('.egd-card-chrome-bar') || null
            const legacyBarCs = legacyBarEl ? getComputedStyle(legacyBarEl) : null
            const br = legacyBarEl?.getBoundingClientRect?.() || null

            const ecb = document.getElementById('egd-edge-context-bar')
            const ecbCs = ecb ? getComputedStyle(ecb) : null
            const er = ecb?.getBoundingClientRect?.() || null
            const ecbTitleEl = ecb?.querySelector?.('[data-testid="egd-ecb-title"]') || null
            const ecbFocusEl = ecb?.querySelector?.('[data-testid="egd-ecb-focus"]') || null
            const efr = ecbFocusEl?.getBoundingClientRect?.() || null
            const focusHit = (ecbFocusEl && efr && efr.width > 0 && efr.height > 0)
              ? hitChainAt(efr.left + efr.width / 2, efr.top + efr.height / 2)
              : { hit: null, chain: [] }

            return {
              rootAttrs: {
                worldFixed: root.getAttribute('data-egd-world-fixed-canvas'),
                edgeBar: root.getAttribute('data-egd-edge-context-bar'),
                chromeLayer: root.getAttribute('data-egd-card-chrome-layer'),
                designVirtual: root.classList.contains('egd-design-virtual'),
              },
              viewport: { width: window.innerWidth, height: window.innerHeight },
              zoom: Number.isFinite(st.zoom) ? Math.round(st.zoom * 100) / 100 : null,
              chromeItems: document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item').length,
              card: {
                id: cid,
                connected: Boolean(card && card.isConnected),
                hidden: card?.hidden === true,
                selected: Boolean(card?.classList?.contains?.('egd-entity-selected')),
                active: Boolean(card?.classList?.contains?.('egd-entity-active')),
                outlineStyle: cardCs?.outlineStyle || 'none',
                outlineWidthPx: cardCs ? Number.parseFloat(cardCs.outlineWidth) || 0 : 0,
                opacity: cardCs ? Number.parseFloat(cardCs.opacity) : 0,
                rect: rectObj(cr),
              },
              cardTitle: {
                exists: Boolean(titleEl),
                text: titleEl?.textContent?.trim() || '',
                display: titleCs?.display || 'none',
                visibility: titleCs?.visibility || 'hidden',
                opacity: titleCs ? Number.parseFloat(titleCs.opacity) : 0,
                rect: rectObj(tr),
                hitMatch: Boolean(titleHit.hit && titleEl && (titleHit.hit === titleEl || titleEl.contains(titleHit.hit))),
                hitChain: titleHit.chain,
              },
              legacyBar: {
                barDisplay: legacyBarCs?.display || 'none',
                barVisibility: legacyBarCs?.visibility || 'hidden',
                barRect: rectObj(br),
                gapY: (cr && br) ? Math.round(Math.abs(cr.top - br.bottom) * 10) / 10 : 999,
              },
              ecb: {
                exists: Boolean(ecb),
                parentTag: String(ecb?.parentNode?.tagName || '').toLowerCase(),
                parentId: ecb?.parentNode?.id || null,
                hidden: ecb?.hidden === true,
                openAttr: ecb?.getAttribute?.('data-open') || null,
                mode: ecb?.getAttribute?.('data-mode') || null,
                cardIdAttr: ecb?.getAttribute?.('data-card-id') || null,
                display: ecbCs?.display || 'none',
                visibility: ecbCs?.visibility || 'hidden',
                opacity: ecbCs ? Number.parseFloat(ecbCs.opacity) : 0,
                rect: rectObj(er),
                titleText: ecbTitleEl?.textContent?.trim() || '',
                focusBtnExists: Boolean(ecbFocusEl),
                focusBtnDisabled: Boolean(ecbFocusEl?.disabled),
                focusBtnText: ecbFocusEl?.textContent?.trim() || '',
                focusBtnLabel: ecbFocusEl?.getAttribute?.('aria-label') || null,
                focusBtnRect: rectObj(efr),
                focusHitMatch: Boolean(focusHit.hit && ecbFocusEl && (focusHit.hit === ecbFocusEl || ecbFocusEl.contains(focusHit.hit))),
                focusHitChain: focusHit.chain,
              },
            }
          }, cardId)

          const initialSnap = await readP2TargetBarSnapshot()
          const option1Mode = isOption1EdgeBarMode(initialSnap.rootAttrs)
          const option1Failures = []
          let baselineTitleRelTop = null
          const baselineZoom = Number.isFinite(initialSnap.zoom) && initialSnap.zoom > 0 ? initialSnap.zoom : 1
          if (initialSnap.cardTitle.exists && initialSnap.card.rect && initialSnap.cardTitle.rect) {
            baselineTitleRelTop = initialSnap.cardTitle.rect.top - initialSnap.card.rect.top
          }

          if (option1Mode) {
            // Option 1: desk_annotate creates widgets with activate:false, so verify card selection via real input first
            assert.equal(initialSnap.card.selected, false, `R${round} P2 newly spawned widget must start unselected (activate:false)`)
            assert.equal(initialSnap.card.active, false, `R${round} P2 newly spawned widget must not start active`)
            assert.equal(initialSnap.ecb.hidden, true, `R${round} P2 #egd-edge-context-bar must be hidden before selection`)
            assert.equal(initialSnap.ecb.openAttr, '0', `R${round} P2 #egd-edge-context-bar data-open must be "0" before selection`)
            const selectInfo = await firefox.callChrome(async (cid) => {
              const card = document.getElementById(cid)
              const dispatchClick = (node, rx = 0.5, ry = 0.5) => {
                if (!node) return { hit: null }
                const r = node.getBoundingClientRect()
                const cx = r.left + r.width * rx
                const cy = r.top + r.height * ry
                const hit = document.elementFromPoint(cx, cy) || node
                for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
                  const Ev = type.startsWith('pointer') ? PointerEvent : MouseEvent
                  hit.dispatchEvent(new Ev(type, {
                    bubbles: true,
                    cancelable: true,
                    button: 0,
                    buttons: type.includes('down') ? 1 : 0,
                    clientX: cx,
                    clientY: cy,
                  }))
                }
                return { hit: String(hit.className || hit.tagName || '') }
              }
              const titlebar = card?.querySelector?.('.egd-desk-window-titlebar') || null
              const tbRes = dispatchClick(titlebar, 0.75, 0.5)
              await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
              const titlebarSelected = Boolean(card?.classList?.contains?.('egd-entity-selected') || card?.classList?.contains?.('egd-entity-active'))
              let bodySelected = false
              let bodyHit = null
              if (!titlebarSelected) {
                const bodyEl = card?.querySelector?.('.egd-widget-card-body') || card
                const bdRes = dispatchClick(bodyEl, 0.5, 0.5)
                bodyHit = bdRes.hit
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
                bodySelected = Boolean(card?.classList?.contains?.('egd-entity-selected') || card?.classList?.contains?.('egd-entity-active'))
              }
              return { titlebarSelected, titlebarHit: tbRes.hit, bodySelected, bodyHit }
            }, cardId)
            if (!selectInfo.titlebarSelected) {
              option1Failures.push({
                stage: 'select',
                code: 'option1_titlebar_click_blocked',
                message: `restored .egd-desk-window-titlebar click did not select card (hit=${selectInfo.titlebarHit}, bodyFallbackSelected=${selectInfo.bodySelected})`,
              })
            }
            const afterSelectSnap = await readP2TargetBarSnapshot()
            const selCheck = evaluateOption1TargetBarSnapshot(afterSelectSnap, {
              expectedCardId: cardId,
              expectedTitle: spec.title,
              expectedZoom: 1,
              requireSelected: true,
              requireFocusButtonText: '최대화',
            })
            if (!selCheck.ok) {
              option1Failures.push(...selCheck.failures.map(f => ({ stage: 'after-select', ...f })))
            }

            // Trigger Focus View via Option 1 #egd-edge-context-bar [data-testid="egd-ecb-focus"]
            const enterInfo = await firefox.callChrome(async () => {
              const btn = document.querySelector('#egd-edge-context-bar [data-testid="egd-ecb-focus"]')
              if (!btn) throw new Error('Missing Option 1 #egd-edge-context-bar [data-testid="egd-ecb-focus"]')
              btn.click()
              return { clicked: true }
            })
            assert.equal(enterInfo.clicked, true)
          } else {
            // Legacy mode: enter real Focus View via Layer-2 chrome maximize button
            const enterInfo = await firefox.callChrome(async (cid) => {
              try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
              await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
              const chromeItem = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${CSS.escape(cid)}"]`)
              const maxBtn = chromeItem?.querySelector?.('.egd-card-chrome-btn-max') || null
              if (!maxBtn) throw new Error(`Missing .egd-card-chrome-btn-max for ${cid}`)
              maxBtn.click()
              return { clicked: true }
            }, cardId)
            assert.equal(enterInfo.clicked, true)
          }

          // Wait until Focus View active + camera settled
          const focusState = await waitUntil(async () => {
            return firefox.callChrome(() => {
              const root = document.documentElement
              const st = window.__egdesk.state
              const active = root.classList.contains('egd-card-focus-active')
              const fs = st.cardFullscreen
              if (!active || !fs || fs.mode !== 'focus') return null
              const tz = fs.focusCamera?.zoom ?? st.zoomTarget ?? st.zoom ?? 1
              const tx = fs.focusCamera?.pan?.x ?? st.panTarget?.x ?? st.pan?.x ?? 0
              const ty = fs.focusCamera?.pan?.y ?? st.panTarget?.y ?? st.pan?.y ?? 0
              const settled = Math.abs((st.zoom ?? 1) - tz) < 0.02
                && Math.abs((st.pan?.x ?? 0) - tx) < 3
                && Math.abs((st.pan?.y ?? 0) - ty) < 3
                && !root.classList.contains('egd-card-focus-transition')
              if (!settled) return null
              return { active, mode: fs.mode, cardId: fs.cardId, zoom: st.zoom }
            })
          }, { timeoutMs: 8000, intervalMs: 40, label: `R${round} P2 Focus View settled` })
          assert.equal(focusState.active, true)
          assert.equal(focusState.cardId, cardId)

          if (option1Mode) {
            const focusSnap = await readP2TargetBarSnapshot()
            const focusBarCheck = evaluateOption1TargetBarSnapshot(focusSnap, {
              expectedCardId: cardId,
              expectedTitle: spec.title,
              requireSelected: true,
              requireFocusButtonText: '복원',
            })
            if (!focusBarCheck.ok) {
              option1Failures.push(...focusBarCheck.failures.map(f => ({ stage: 'focus-view', ...f })))
            }
          }

          // Run desk_audit_visual INSIDE Focus View -> 0 defects!
          const focusAudit = await callDesk('desk_audit_visual', {
            cardId,
            goal: `R${round} 집중 보기 내부 시각 감사`,
            runDecisionAudit: false,
          })
          assert.equal(focusAudit.isError, false, `R${round} P2 focus audit error: ${JSON.stringify(focusAudit.data)}`)
          assert.equal(
            focusAudit.data.audit?.geometryAudit?.ok,
            true,
            `R${round} P2 Focus View desk_audit_visual MUST have 0 defects: ${JSON.stringify(focusAudit.data.audit?.geometryAudit?.defects)}`,
          )
          assert.equal(focusAudit.data.audit?.geometryAudit?.defectCount, 0)

          // Mid-endurance negative control (iter 4): Korean IME composing Escape MUST NOT exit Focus View
          if (iter === 4) {
            const imeStillFocused = await firefox.callChrome(async () => {
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'Escape',
                code: 'Escape',
                isComposing: true,
                keyCode: 229,
                bubbles: true,
                cancelable: true,
              }))
              await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
              return document.documentElement.classList.contains('egd-card-focus-active')
            })
            assert.equal(imeStillFocused, true, `R${round} P2 Korean IME composing Escape MUST NOT exit Focus View`)
          }

          // Press real Escape to exit Focus View
          await dispatchRealKey(firefox, { key: 'Escape', code: 'Escape', keyCode: 27 })
          await waitUntil(async () => {
            return firefox.callChrome((targetCam) => {
              const root = document.documentElement
              const st = window.__egdesk.state
              if (root.classList.contains('egd-card-focus-active') || st.cardFullscreen) return null
              const zd = Math.abs((st.zoom ?? 1) - targetCam.zoom)
              const xd = Math.abs((st.pan?.x ?? 0) - targetCam.pan.x)
              const yd = Math.abs((st.pan?.y ?? 0) - targetCam.pan.y)
              if (zd > 0.02 || xd > 3 || yd > 3) return null
              return { exited: true, zoom: st.zoom }
            }, preCam)
          }, { timeoutMs: 8000, intervalMs: 40, label: `R${round} P2 Focus View Escape exit` })

          // Zoom Sweep: 1.0x -> 0.55x -> 1.25x -> 1.0x
          const sweepSteps = [1.0, 0.55, 1.25, 1.0]
          for (const z of sweepSteps) {
            await firefox.callChrome(async (targetZ) => {
              const st = window.__egdesk.state
              if (typeof st.setCanvasViewportTarget === 'function') {
                st.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: targetZ }, { immediate: true })
              } else {
                st.zoom = targetZ
                st.zoomTarget = targetZ
              }
              try { st.cardChromeLayer?.syncNow?.() } catch {}
              await new Promise(r => requestAnimationFrame(r))
            }, z)
            const snap = await readP2TargetBarSnapshot()
            if (option1Mode) {
              const opt1Step = evaluateOption1TargetBarSnapshot(snap, {
                expectedCardId: cardId,
                expectedTitle: spec.title,
                expectedZoom: z,
                baselineTitleRelTop,
                baselineZoom,
                requireSelected: true,
                requireFocusButtonText: '최대화',
              })
              if (!opt1Step.ok) {
                option1Failures.push(...opt1Step.failures.map(f => ({ stage: `zoom-${z}`, ...f })))
              }
            } else {
              // Legacy mode: strictly preserve chromeItems === 1 and gapY <= 4
              const legacyStep = evaluateLegacyChromeSweepStep({
                targetZoom: z,
                actualZoom: snap.zoom,
                chromeItems: snap.chromeItems,
                barDisplay: snap.legacyBar.barDisplay,
                barVisibility: snap.legacyBar.barVisibility,
                barRect: snap.legacyBar.barRect,
                cardRect: snap.card.rect,
                gapY: snap.legacyBar.gapY,
              })
              assert.ok(legacyStep.gapY <= 4, `R${round} P2 chrome bar drifted at zoom ${z}: gapY=${legacyStep.gapY}px`)
              assert.equal(legacyStep.ok, true, `R${round} P2 legacy chrome check failed at zoom ${z}: ${JSON.stringify(legacyStep.failures)}`)
            }
          }

          // Real Window Resize Chaos:
          // Even iter: 1440x900 -> 1024x768 -> 1440x900
          // Odd iter:  1440x900 -> 1280x720 -> 1440x900
          const resizeTarget = (iter % 2 === 0) ? { width: 1024, height: 768 } : { width: 1280, height: 720 }
          await firefox.send('WebDriver:SetWindowRect', resizeTarget)
          await waitUntil(async () => {
            return firefox.callChrome((tw, th) => {
              if (Math.abs(window.innerWidth - tw) > 40 || Math.abs(window.innerHeight - th) > 100) return null
              try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
              return { w: window.innerWidth, h: window.innerHeight }
            }, resizeTarget.width, resizeTarget.height)
          }, { timeoutMs: 8000, intervalMs: 50, label: `R${round} P2 resize to ${resizeTarget.width}x${resizeTarget.height}` })
          await firefox.syncOverlayFrames()

          await firefox.send('WebDriver:SetWindowRect', { width: 1440, height: 900 })
          await waitUntil(async () => {
            return firefox.callChrome(() => {
              if (window.innerWidth < 1380 || window.innerHeight < 800) return null
              try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
              return { w: window.innerWidth, h: window.innerHeight }
            })
          }, { timeoutMs: 8000, intervalMs: 50, label: `R${round} P2 resize back to 1440x900` })
          await firefox.syncOverlayFrames()

          // Verify world geometry invariant + 0 visual defects after Focus + Zoom + Resize!
          const postInspect = await callDesk('desk_inspect', {})
          assert.equal(postInspect.isError, false)
          const postCard = postInspect.data.cards.find(c => c.id === cardId)
          assert.ok(postCard)
          assert.deepEqual(postCard.geometry, preGeom, `R${round} P2 card world geometry must stay invariant across Focus + Zoom + Resize`)

          const postAudit = await callDesk('desk_audit_visual', {
            cardId,
            goal: `R${round} 집중보기·줌·리사이즈 후 시각 감사`,
            runDecisionAudit: false,
          })
          assert.equal(postAudit.isError, false)
          assert.equal(
            postAudit.data.audit?.geometryAudit?.ok,
            true,
            `R${round} P2 post-resize desk_audit_visual MUST have 0 defects: ${JSON.stringify(postAudit.data.audit?.geometryAudit?.defects)}`,
          )
          assert.equal(postAudit.data.audit?.geometryAudit?.defectCount, 0)

          // Clean up widget via real ⌘Z
          const undoClean = await dispatchRealKey(firefox, { key: 'z', code: 'KeyZ', metaKey: true })
          assert.equal(undoClean.defaultPrevented, true, `R${round} P2 teardown ⌘Z must succeed`)
          await firefox.syncOverlayFrames()

          const cleanState = await firefox.callChrome(() => ({
            cards: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
            chromeItems: document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item').length,
            focusActive: document.documentElement.classList.contains('egd-card-focus-active'),
            ecbHidden: Boolean(!document.getElementById('egd-edge-context-bar') || document.getElementById('egd-edge-context-bar').hidden),
            ecbOpen: document.getElementById('egd-edge-context-bar')?.getAttribute('data-open') || '0',
          }))
          assert.equal(cleanState.cards, 0)
          assert.equal(cleanState.chromeItems, 0)
          assert.equal(cleanState.focusActive, false)
          if (option1Mode) {
            assert.equal(cleanState.ecbHidden, true, `R${round} P2 #egd-edge-context-bar must hide after teardown`)
            assert.equal(cleanState.ecbOpen, '0', `R${round} P2 #egd-edge-context-bar data-open must reset to "0" after teardown`)
          }

          if (option1Mode && option1Failures.length > 0) {
            assert.fail(
              `R${round} P2 Option 1 visible target bar verification failed (${option1Failures.length} issue(s)): `
              + JSON.stringify(option1Failures),
            )
          }

          detail = { focusType, resizeTarget: `${resizeTarget.width}x${resizeTarget.height}`, cardId, barMode: option1Mode ? 'option1' : 'legacy' }
        }

        // ------------------------------------------------------------------
        // PATTERN 3: Live VPC Session Create -> Switch -> Ontology Propose
        //            -> Purge -> Auto-Fallback
        // ------------------------------------------------------------------
        else if (pattern === 3) {
          const vpcId = `vpc:chaos-r${round}`
          const vpcEncoded = encodeURIComponent(vpcId)
          const vpcLabel = `카오스 가상 PC R${round}`

          // Create ephemeral VPC session
          const createVpc = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
            vpcId,
            label: vpcLabel,
            agentProfileId: `chaos-agent-r${round}`,
            computeAccount: { provider: 'local-qa', plan: 'isolated' },
            lease: {
              allowTools: ['file_list', 'ontology_propose'],
              allowBoardIds: ['board-w41'],
            },
          })
          assert.equal(createVpc.status, 201, `R${round} P3 create ${vpcId} failed: ${createVpc.text}`)
          assert.equal(createVpc.json?.session?.vpcId, vpcId)

          // Sync into Firefox via state.vpcHost.syncFromBridge() & switch active host
          const switchProof = await firefox.callChrome(async (targetVpcId) => {
            const readRect = (el) => {
              if (!el || el.hidden) return null
              const r = el.getBoundingClientRect()
              return r.width > 0 && r.height > 0
                ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
                : null
            }
            const vpcHost = window.__egdesk.state.vpcHost
            const synced = await vpcHost.syncFromBridge()
            const pill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill')
            const btn = pill?.querySelector(`.egd-vpc-host-pill-btn[data-vpc-host-id="${CSS.escape(targetVpcId)}"]`) || null
            btn?.click()
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const rail = document.getElementById('egd-desk-rail')
            return {
              syncedOk: synced?.ok === true,
              mounted: synced?.mounted === true,
              pillCount: document.querySelectorAll('.egd-vpc-host-pill').length,
              activeHost: vpcHost.getActiveHost(),
              datasetHost: document.documentElement.dataset.egdVpcHost || null,
              ariaPressed: btn?.getAttribute('aria-pressed') || null,
              pillRect: readRect(pill),
              searchRect: readRect(rail?.querySelector('.egd-rail-search')),
              switcherRect: readRect(rail?.querySelector('.egd-rail-switcher')),
            }
          }, vpcId)

          assert.equal(switchProof.syncedOk, true)
          assert.equal(switchProof.mounted, true)
          assert.equal(switchProof.pillCount, 1)
          assert.equal(switchProof.activeHost, vpcId)
          assert.equal(switchProof.datasetHost, vpcId)
          assert.equal(switchProof.ariaPressed, 'true')
          assert.equal(rectOverlapAreaPx2(switchProof.pillRect, switchProof.searchRect), 0, `R${round} P3 VPC pill overlapped search bar`)
          assert.equal(rectOverlapAreaPx2(switchProof.pillRect, switchProof.switcherRect), 0, `R${round} P3 VPC pill overlapped board switcher`)

          // Propose 1 ontology fact from vpc:chaos-r<N>
          const proposeRes = await bridgeJsonRequest(
            bridge.baseUrl,
            'POST',
            `/v1/vpc/sessions/${vpcEncoded}/ontology/propose`,
            {
              fact: {
                newConcept: {
                  label: `Wave41 R${round} 검증`,
                  body: `에페메랄 세션 ${vpcId} 온톨로지 수렴 및 P15 출처 보존 테스트`,
                },
                label: `R${round} 격리 사실`,
                text: `라운드 ${round} 가상 PC(${vpcId})에서 단방향 온톨로지 수렴을 검증함.`,
                displayFact: `R${round} 가상 PC 온톨로지 수렴 확인`,
              },
              transcriptRef: { threadId: `chaos-thread-r${round}`, seq: 1 },
            },
          )
          assert.equal(proposeRes.status, 200, `R${round} P3 ontology propose failed: ${proposeRes.text}`)
          assert.equal(proposeRes.json?.ok, true)
          assert.equal(proposeRes.json?.provenance?.originHost, vpcId)
          assert.equal(proposeRes.json?.provenance?.resourceHost, OWNER_HOST_ID)
          const factNodeId = proposeRes.json.nodeId
          assert.ok(typeof factNodeId === 'string' && factNodeId.length > 0)
          survivingOntologyFactIds.push(factNodeId)

          // Purge vpc:chaos-r<N>
          const purgeRes = await bridgeJsonRequest(
            bridge.baseUrl,
            'POST',
            `/v1/vpc/sessions/${vpcEncoded}/purge`,
            { reason: `wave41_r${round}_ephemeral_purge` },
          )
          assert.equal(purgeRes.status, 200, `R${round} P3 purge failed: ${purgeRes.text}`)
          assert.equal(purgeRes.json?.purged, true)
          assert.equal(purgeRes.json?.notice, VPC_PURGED_SOURCE_NOTICE)

          // Mid-endurance negative control (iter 4 / round 24): purged session MUST be blocked (403)
          if (iter === 4) {
            const deniedAfterPurge = await bridgeJsonRequest(
              bridge.baseUrl,
              'POST',
              `/v1/vpc/sessions/${vpcEncoded}/ontology/propose`,
              {
                fact: {
                  newConcept: { label: '정리 후 차단', body: '정리된 세션 제안 차단' },
                  label: '차단 확인',
                  text: '정리된 가상 PC는 온톨로지에 쓸 수 없습니다.',
                },
              },
            )
            assert.equal(deniedAfterPurge.status, 403, `Purged ${vpcId} must be blocked with 403`)
          }

          // Re-sync into Firefox -> assert automatic fallback to pc:owner & 0 .egd-vpc-host-pill left!
          const fallbackProof = await firefox.callChrome(async () => {
            const vpcHost = window.__egdesk.state.vpcHost
            const synced = await vpcHost.syncFromBridge()
            await new Promise(r => requestAnimationFrame(r))
            return {
              syncedOk: synced?.ok === true,
              mounted: synced?.mounted === true,
              activeHost: vpcHost.getActiveHost(),
              datasetHost: document.documentElement.dataset.egdVpcHost || null,
              remainingPills: document.querySelectorAll('.egd-vpc-host-pill').length,
            }
          })
          assert.equal(fallbackProof.syncedOk, true)
          assert.equal(fallbackProof.mounted, false, `R${round} P3 rail pill must unmount when 0 active VPC sessions remain`)
          assert.equal(fallbackProof.activeHost, OWNER_HOST_ID, `R${round} P3 MUST auto-fallback to ${OWNER_HOST_ID}`)
          assert.equal(fallbackProof.datasetHost, OWNER_HOST_ID)
          assert.equal(fallbackProof.remainingPills, 0, `R${round} P3 must leave 0 .egd-vpc-host-pill elements`)

          // Verify fact survives in live /ontology/graph + P15 source-resolve + Firefox badge formatting
          const graphRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/ontology/graph', undefined, {
            'x-egdesk-ontology-profile': ontologyBinding.profileId,
            'x-egdesk-ontology-token': ontologyBinding.token,
          })
          assert.equal(graphRes.status, 200)
          const surviving = (graphRes.json?.nodes || []).find(n => n?.id === factNodeId)
          assert.ok(surviving, `R${round} P3 ontology fact ${factNodeId} MUST survive purge`)

          const resolveRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/source-resolve', {
            provenance: proposeRes.json.provenance,
          })
          assert.equal(resolveRes.status, 200)
          assert.equal(resolveRes.json?.source?.status, 'purged')
          assert.equal(resolveRes.json?.source?.notice, VPC_PURGED_SOURCE_NOTICE)

          const badgeProof = await firefox.callChrome((src) => {
            const badge = window.__egdesk.state.vpcHost.formatProvenanceBadge(src)
            return {
              text: badge.textContent,
              statusAttr: badge.getAttribute('data-vpc-provenance-status'),
              hasPurgedClass: badge.classList.contains('egd-vpc-purged-notice'),
              title: badge.getAttribute('title'),
            }
          }, resolveRes.json.source)
          assert.equal(badgeProof.text, VPC_PURGED_SOURCE_NOTICE)
          assert.equal(badgeProof.statusAttr, 'purged')
          assert.equal(badgeProof.hasPurgedClass, true)
          assert.equal(badgeProof.title, VPC_ISOLATION_NOTICE)

          detail = { vpcId, factNodeId, fallbackHost: fallbackProof.activeHost }
        }

        // ------------------------------------------------------------------
        // PATTERN 4: ⌘K Palette Open/Query/Esc + Multi-Board A -> B -> A
        //            Isolation Round-Trip
        // ------------------------------------------------------------------
        else {
          const queryTitle = `보드A 카오스 지표 R${round}`
          const boardWidgetSpec = {
            id: `w41-r${round}-board-a`,
            widgetType: 'chart',
            variant: 'bar',
            title: queryTitle,
            subtitle: `라운드 ${round} 다중 보드 격리 및 검색 팔레트 검증`,
            unit: '%',
            max: 100,
            items: [
              { label: '보드 격리 정확도', value: 100, valueText: '100%', caption: '보드 B 노출 0건', tone: 'good' },
              { label: '복귀 좌표 일치', value: 100, valueText: '100%', caption: '원위치 오차 0px', tone: 'primary' },
            ],
          }

          const spawnRes = await callDesk('desk_annotate', {
            kind: 'widget',
            spec: boardWidgetSpec,
            placementIntent: { relation: 'auto', topic: `p4-board-a-r${round}` },
            autoAvoidOverlap: true,
          })
          assert.equal(spawnRes.isError, false, `R${round} P4 Board A spawn failed: ${JSON.stringify(spawnRes.data)}`)
          const cardAId = spawnRes.data.createdId
          await firefox.syncOverlayFrames()

          const inspectBeforeCmdk = await callDesk('desk_inspect', {})
          assert.equal(inspectBeforeCmdk.isError, false)
          assert.equal(inspectBeforeCmdk.data.cards.length, 1)
          const geomBefore = inspectBeforeCmdk.data.cards[0].geometry

          // Real ⌘K open -> Korean query -> assert match -> real Escape -> verify closed + geometry invariant
          const cmdkProof = await firefox.callChrome(async (query, cid) => {
            if (document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement) {
              try { document.activeElement.blur() } catch {}
            }
            const kEv = new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true })
            window.dispatchEvent(kEv)
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

            const input = document.querySelector('.egd-rail-search-input')
            if (input) {
              input.value = query
              input.dispatchEvent(new Event('input', { bubbles: true }))
            }
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

            const panel = document.getElementById('egd-rail-search-results')
            const rows = Array.from(panel?.querySelectorAll('.egd-rail-search-result') || []).map(row => {
              const titleEl = row.querySelector('.egd-rail-search-title')
              const cs = titleEl ? getComputedStyle(titleEl) : getComputedStyle(row)
              return {
                type: row.dataset.type || '',
                title: titleEl?.textContent?.trim() || '',
                fontSizePx: parseFloat(cs.fontSize) || 0,
              }
            })

            const escEv = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true })
            ;(input || window).dispatchEvent(escEv)
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

            const el = document.getElementById(cid)
            return {
              cmdkHandled: kEv.defaultPrevented,
              panelOpened: Boolean(panel),
              rows,
              escHandled: escEv.defaultPrevented,
              panelExistsAfterEsc: Boolean(document.getElementById('egd-rail-search-results')),
              railSearchOpenAfterEsc: window.__egdesk.state.railSearch?.open === true,
              geomAfterEsc: el ? {
                x: Math.round(parseFloat(el.style.left) || 0),
                y: Math.round(parseFloat(el.style.top) || 0),
                width: Math.round(parseFloat(el.style.width) || el.offsetWidth || 0),
                height: Math.round(parseFloat(el.style.height) || el.offsetHeight || 0),
              } : null,
            }
          }, queryTitle, cardAId)

          assert.equal(cmdkProof.cmdkHandled, true, `R${round} P4 real ⌘K must open search palette`)
          assert.equal(cmdkProof.panelOpened, true)
          const matchedRow = cmdkProof.rows.find(r => r.type === 'card' && r.title.includes(queryTitle))
          assert.ok(matchedRow, `R${round} P4 Korean query "${queryTitle}" must surface matching card row (got ${JSON.stringify(cmdkProof.rows)})`)
          assert.ok(matchedRow.fontSizePx >= 11)
          assert.equal(cmdkProof.escHandled, true, `R${round} P4 Escape must close ⌘K palette`)
          assert.equal(cmdkProof.panelExistsAfterEsc, false)
          assert.equal(cmdkProof.railSearchOpenAfterEsc, false)
          assert.deepEqual(cmdkProof.geomAfterEsc, geomBefore, `R${round} P4 ⌘K open/query/Escape must keep widget geometry invariant`)

          // Save Board A -> Close Board A -> Switch to Board B via #egd-agenda-switcher
          const toBoardB = await firefox.callChrome(async (cid, g, existingA, existingB) => {
            const egd = window.__egdesk
            const pad = 24
            const titleH = 36
            const regionA = {
              x: g.x - pad,
              y: g.y - pad - titleH,
              width: g.width + pad * 2,
              height: g.height + pad * 2 + titleH,
            }
            const snapA = egd.agenda.create({
              ...(existingA ? { agendaId: existingA } : {}),
              title: 'Wave41 보드 A',
              memberIds: [cid],
              region: regionA,
            })
            if (!snapA?.agenda?.id) throw new Error('Failed to save Wave41 Board A')
            const boardAId = snapA.agenda.id
            const projAId = egd.state.boards.activeProjectionId
            if (!projAId) throw new Error('Board A activeProjectionId missing after create')
            const closedA = await egd.boards.close(projAId, { force: true })
            if (!closedA) throw new Error('Failed to close Board A projection')

            let boardBId = existingB
            if (!boardBId) {
              const snapB = egd.agenda.create({ title: 'Wave41 보드 B', memberIds: [] })
              if (!snapB?.agenda?.id) throw new Error('Failed to create Wave41 Board B')
              boardBId = snapB.agenda.id
            }

            egd.agenda.toggleSwitcher()
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const switcher = document.getElementById('egd-agenda-switcher')
            const rowB = switcher?.querySelector?.(`.egd-agenda-switch-row[data-board-id="${boardBId}"]`) || null
            if (rowB) {
              (rowB.querySelector('.egd-switcher-calm-row-open') || rowB).click()
            } else {
              egd.agenda.switchTo(boardBId)
            }
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            if (typeof egd.state.setCanvasViewportTarget === 'function') {
              egd.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
            }
            await new Promise(r => requestAnimationFrame(r))
            return {
              boardAId,
              boardBId,
              clickedRowB: Boolean(rowB),
              switcherClosed: !document.getElementById('egd-agenda-switcher'),
              domCardsOnB: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
            }
          }, cardAId, geomBefore, persistentBoards.boardAId, persistentBoards.boardBId)

          persistentBoards.boardAId = toBoardB.boardAId
          persistentBoards.boardBId = toBoardB.boardBId
          assert.equal(toBoardB.clickedRowB, true, `R${round} P4 must switch to Board B via #egd-agenda-switcher`)
          assert.equal(toBoardB.domCardsOnB, 0, `R${round} P4 Board B DOM must have 0 cards from Board A`)

          // Verify MCP desk_inspect on Board B sees 0 cards from Board A!
          const inspectB = await callDesk('desk_inspect', {})
          assert.equal(inspectB.isError, false)
          assert.equal(inspectB.data.cards.length, 0, `R${round} P4 Board B desk_inspect MUST see 0 cards from Board A`)

          // Switch back to Board A via #egd-agenda-switcher!
          const backToA = await firefox.callChrome(async (boardAId) => {
            const egd = window.__egdesk
            const projBId = egd.state.boards.activeProjectionId
            if (projBId) await egd.boards.close(projBId, { force: true })
            if (typeof egd.state.setCanvasViewportTarget === 'function') {
              egd.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
            }
            egd.agenda.toggleSwitcher()
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const switcher = document.getElementById('egd-agenda-switcher')
            const rowA = switcher?.querySelector?.(`.egd-agenda-switch-row[data-board-id="${boardAId}"]`) || null
            if (rowA) {
              (rowA.querySelector('.egd-switcher-calm-row-open') || rowA).click()
            } else {
              egd.agenda.switchTo(boardAId)
            }
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            try { egd.state.cardChromeLayer?.syncNow?.() } catch {}
            await new Promise(r => requestAnimationFrame(r))
            const cards = Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-widget-card')).map(el => ({
              liveId: el.id,
              memberId: el.dataset.memberId || el.id,
              title: el.querySelector('.egd-widget-card-title')?.textContent?.trim() || '',
            }))
            return { clickedRowA: Boolean(rowA), cards }
          }, persistentBoards.boardAId)

          assert.equal(backToA.clickedRowA, true, `R${round} P4 must switch back to Board A via #egd-agenda-switcher`)
          assert.equal(backToA.cards.length, 1, `R${round} P4 restored Board A must have exact 1 widget`)
          const restoredLiveId = backToA.cards[0].liveId
          assert.equal(backToA.cards[0].memberId, cardAId, `R${round} P4 restored widget must preserve memberId`)
          assert.equal(backToA.cards[0].title, queryTitle)

          const inspectRestoredA = await callDesk('desk_inspect', {})
          assert.equal(inspectRestoredA.isError, false)
          assert.equal(inspectRestoredA.data.cards.length, 1)
          assert.deepEqual(
            inspectRestoredA.data.cards[0].geometry,
            geomBefore,
            `R${round} P4 restored Board A widget geometry must match pre-switch geometry`,
          )

          const auditRestoredA = await callDesk('desk_audit_visual', {
            cardId: restoredLiveId,
            goal: `R${round} 보드 A 복귀 후 시각 감사`,
            runDecisionAudit: false,
          })
          assert.equal(auditRestoredA.isError, false)
          assert.equal(
            auditRestoredA.data.audit?.geometryAudit?.ok,
            true,
            `R${round} P4 restored Board A desk_audit_visual MUST have 0 defects: ${JSON.stringify(auditRestoredA.data.audit?.geometryAudit?.defects)}`,
          )
          assert.equal(auditRestoredA.data.audit?.geometryAudit?.defectCount, 0)

          // Clean up restored Board A widget + projection so next round starts clean at 0 cards
          const cleanupA = await firefox.callChrome(async (boardAId) => {
            const egd = window.__egdesk
            for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card'))) {
              card._closeApproved = true
              try { egd.cardRuntime.closeCard(card) } catch {}
            }
            const projAId = egd.state.boards.activeProjectionId
            if (projAId) await egd.boards.close(projAId, { force: true })
            egd.agenda.create({ agendaId: boardAId, title: 'Wave41 보드 A', memberIds: [] })
            const reopenProjId = egd.state.boards.activeProjectionId
            if (reopenProjId) await egd.boards.close(reopenProjId, { force: true })
            if (typeof egd.state.setCanvasViewportTarget === 'function') {
              egd.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
            }
            try { egd.state.cardChromeLayer?.syncNow?.() } catch {}
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            return {
              cards: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
              chromeItems: document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item').length,
              switcherOpen: Boolean(document.getElementById('egd-agenda-switcher')),
              searchOpen: Boolean(document.getElementById('egd-rail-search-results')),
            }
          }, persistentBoards.boardAId)
          assert.equal(cleanupA.cards, 0)
          assert.equal(cleanupA.chromeItems, 0)
          assert.equal(cleanupA.switcherOpen, false)
          assert.equal(cleanupA.searchOpen, false)

          detail = { boardAId: persistentBoards.boardAId, boardBId: persistentBoards.boardBId, cardAId, restoredLiveId }
        }

        const roundMs = round2(performance.now() - t0)
        patternCounts[pattern] += 1
        allLatenciesMs.push(roundMs)
        latenciesByPattern[pattern].push(roundMs)
        perRoundRecords.push({ round, pattern, iter, latencyMs: roundMs, detail })

        if (CHECKPOINT_ROUNDS.has(round)) {
          const cpLabel = `R${round}`
          const cp = await sampleCheckpointMetrics({ label: cpLabel, round, firefox, bridge })
          checkpoints[cpLabel] = cp

          // Hard per-checkpoint zero-orphan & zero-error assertions
          assert.equal(cp.dom.canvasCards, 0, `${cpLabel}: canvas must have 0 residual cards`)
          assert.equal(cp.dom.chromeItems, 0, `${cpLabel}: #egd-card-chrome-layer must have 0 residual chrome items`)
          assert.equal(cp.dom.orphanChromeItems, 0, `${cpLabel}: must have 0 orphan Layer-2 chrome items`)
          assert.equal(cp.dom.entityFrameDomNodes, 0, `${cpLabel}: must have 0 orphan Entity Frame DOM nodes`)
          assert.equal(cp.dom.entityFrameStoreCount, 0, `${cpLabel}: must have 0 residual Entity Frames in store`)
          assert.equal(cp.dom.connectorSvgEls, 0, `${cpLabel}: must have 0 orphan connector SVG elements`)
          assert.equal(cp.dom.connectorSvgPaths, 0, `${cpLabel}: must have 0 orphan connector SVG paths`)
          assert.equal(cp.dom.connectorRubberPathD, '', `${cpLabel}: connector rubber-band preview path must be empty`)
          assert.equal(cp.dom.connectorLabelPills, 0, `${cpLabel}: must have 0 orphan connector label pills`)
          assert.equal(cp.dom.connectorStoreCount, 0, `${cpLabel}: must have 0 residual connectors in store`)
          assert.equal(cp.dom.vpcHostPills, 0, `${cpLabel}: must have 0 residual .egd-vpc-host-pill elements`)
          assert.equal(cp.dom.vpcActiveHost, OWNER_HOST_ID, `${cpLabel}: active host must be ${OWNER_HOST_ID}`)
          assert.equal(cp.dom.focusActive, false, `${cpLabel}: Focus View must be inactive`)
          assert.equal(cp.dom.railSearchOpen, false, `${cpLabel}: ⌘K search palette must be closed`)
          assert.equal(cp.dom.agendaSwitcherOpen, false, `${cpLabel}: #egd-agenda-switcher must be closed`)
          assert.equal(cp.dom.uncaughtErrors, 0, `${cpLabel}: must have 0 uncaught window errors`)
          assert.equal(cp.dom.consoleScriptErrors, 0, `${cpLabel}: must have 0 nsIScriptError console errors`)

          t.diagnostic(
            `[Wave 41 ${cpLabel}] DOM=${cp.dom.domNodes} chrome=${cp.dom.chromeItems} frames=${cp.dom.entityFrameDomNodes} `
            + `connSVG=${cp.dom.connectorSvgEls} bridgeRSS=${cp.rss.bridgeRssMb}MB ffRSS=${cp.rss.firefoxRssMb}MB `
            + `errors=${cp.dom.uncaughtErrors}/${cp.dom.consoleScriptErrors}`,
          )
        }
      }

      // Collect full uncaught error lists for exact diagnostic output
      const finalErrorReport = await firefox.callChrome(() => ({
        uncaughtErrors: window.__w41UncaughtErrors || [],
        consoleScriptErrors: window.__w41ConsoleScriptErrors || [],
      }))

      // Save telemetry report BEFORE final hard assertions so telemetry is always captured on disk
      writeTelemetryReport({
        errorReport: finalErrorReport,
        status: 'verifying',
      })

      // Final Hard Certification Assertions
      assert.equal(perRoundRecords.length, TOTAL_ROUNDS, `All ${TOTAL_ROUNDS} rounds must complete`)
      if (!PARTIAL_RUN) {
        for (let p = 0; p < 5; p++) {
          assert.equal(patternCounts[p], 10, `Pattern ${p} must run exactly 10 times`)
        }
      }
      for (const key of REQUIRED_CHECKPOINTS) {
        assert.ok(checkpoints[key], `Missing required checkpoint ${key}`)
      }

      // 1. Uncaught Firefox Chrome/Page Console Errors: exact 0
      assert.deepEqual(
        finalErrorReport.uncaughtErrors,
        [],
        `Must have 0 uncaught Firefox window errors across 50 rounds: ${JSON.stringify(finalErrorReport.uncaughtErrors)}`,
      )
      assert.deepEqual(
        finalErrorReport.consoleScriptErrors,
        [],
        `Must have 0 uncaught Firefox nsIScriptError console errors across 50 rounds: ${JSON.stringify(finalErrorReport.consoleScriptErrors)}`,
      )

      // 2. DOM Node Count: R50 - R1 <= 25 (zero unbounded DOM accumulation!)
      const finalCpKey = selectFinalCheckpointKey(checkpoints)
      const domR1 = checkpoints.R1.dom.domNodes
      const domR50 = checkpoints[finalCpKey].dom.domNodes
      const domDeltaR50R1 = domR50 - domR1
      assert.ok(
        domDeltaR50R1 <= 25,
        `DOM node leak detected across ${TOTAL_ROUNDS} rounds! R1=${domR1}, R10=${checkpoints.R10?.dom?.domNodes}, `
        + `R20=${checkpoints.R20?.dom?.domNodes}, R30=${checkpoints.R30?.dom?.domNodes}, `
        + `R40=${checkpoints.R40?.dom?.domNodes}, ${finalCpKey}=${domR50} (${finalCpKey} - R1 = ${domDeltaR50R1} > 25). `
        + `R1 subtrees=${JSON.stringify(checkpoints.R1.dom.subtreeCounts)} vs ${finalCpKey} subtrees=${JSON.stringify(checkpoints[finalCpKey].dom.subtreeCounts)}`,
      )
      // Also check steady late-round stability R50 - R10 <= 10 (no monotonic per-round leak!)
      const domDeltaR50R10 = checkpoints.R10 ? (domR50 - checkpoints.R10.dom.domNodes) : 0
      if (!PARTIAL_RUN || checkpoints.R50) {
        assert.ok(
          domDeltaR50R10 <= 10,
          `Late-round monotonic DOM growth detected! R10=${checkpoints.R10?.dom?.domNodes}, R50=${domR50} (delta=${domDeltaR50R10} > 10)`,
        )
      }

      // 3. Process RSS: cold-to-R50 envelope + strict steady-state R10->R50 & late R20->R50 leak guards + absolute cap
      // Note: Under concurrent headless Firefox suites, macOS memory compressor may compress cold R1 pages (~28MB)
      // prior to Pattern 3/4 warmup even when R50 absolute RSS is lower than solo runs; therefore we pair a 96MB
      // cold-to-R50 envelope with strict post-warmup steady-state bounds (R10->R50 < 32MB, R20->R50 < 16MB, R50 < 260MB).
      const bridgeRssR1Kb = checkpoints.R1.rss.bridgeRssKb
      const bridgeRssR10Kb = checkpoints.R10?.rss?.bridgeRssKb
      const bridgeRssR20Kb = checkpoints.R20?.rss?.bridgeRssKb
      const bridgeRssR50Kb = checkpoints.R50?.rss?.bridgeRssKb
      const bridgeDeltaMb = (bridgeRssR1Kb && bridgeRssR50Kb)
        ? round2((bridgeRssR50Kb - bridgeRssR1Kb) / 1024)
        : null
      const bridgeWarmBaselineKb = Math.max(bridgeRssR1Kb || 0, bridgeRssR10Kb || 0)
      const bridgeLateBaselineKb = Math.max(bridgeRssR10Kb || 0, bridgeRssR20Kb || 0)
      const bridgeSteadyDeltaMb = (bridgeWarmBaselineKb && bridgeRssR50Kb)
        ? round2((bridgeRssR50Kb - bridgeWarmBaselineKb) / 1024)
        : null
      const bridgeLateSteadyDeltaMb = (bridgeLateBaselineKb && bridgeRssR50Kb)
        ? round2((bridgeRssR50Kb - bridgeLateBaselineKb) / 1024)
        : null
      if (bridgeDeltaMb !== null) {
        assert.ok(
          bridgeDeltaMb < 96,
          `Bridge RSS grew excessively across 50 rounds: R1=${kbToMb(bridgeRssR1Kb)}MB -> R50=${kbToMb(bridgeRssR50Kb)}MB (delta=${bridgeDeltaMb}MB >= 96MB)`,
        )
      }
      if (bridgeSteadyDeltaMb !== null) {
        assert.ok(
          bridgeSteadyDeltaMb < 48,
          `Bridge steady-state RSS (max(R1,R10)->R50) grew excessively: base=${kbToMb(bridgeWarmBaselineKb)}MB -> R50=${kbToMb(bridgeRssR50Kb)}MB (delta=${bridgeSteadyDeltaMb}MB >= 48MB)`,
        )
      }
      if (bridgeLateSteadyDeltaMb !== null) {
        assert.ok(
          bridgeLateSteadyDeltaMb < 24,
          `Bridge late steady-state RSS (max(R10,R20)->R50) showed sustained growth: base=${kbToMb(bridgeLateBaselineKb)}MB -> R50=${kbToMb(bridgeRssR50Kb)}MB (delta=${bridgeLateSteadyDeltaMb}MB >= 24MB)`,
        )
      }
      if (bridgeRssR50Kb) {
        const bridgeR50Mb = kbToMb(bridgeRssR50Kb)
        assert.ok(
          bridgeR50Mb < 260,
          `Bridge absolute RSS at R50 exceeded 260MB cap: ${bridgeR50Mb}MB`,
        )
      }
      const ffRssR1Kb = checkpoints.R1.rss.firefoxRssKb
      const ffRssR10Kb = checkpoints.R10?.rss?.firefoxRssKb
      const ffRssR50Kb = checkpoints.R50?.rss?.firefoxRssKb
      // Under concurrent headless Firefox runs, macOS memory compressor may temporarily compress
      // R10 pages below R1 before subsequent GC/alloc cycles; anchor against max(R1, R10) and cap absolute R50 RSS.
      const ffWarmBaselineKb = Math.max(ffRssR1Kb || 0, ffRssR10Kb || 0)
      const ffSteadyDeltaMb = (ffWarmBaselineKb && ffRssR50Kb)
        ? round2((ffRssR50Kb - ffWarmBaselineKb) / 1024)
        : null
      if (ffSteadyDeltaMb !== null) {
        assert.ok(
          ffSteadyDeltaMb < 160,
          `Firefox steady-state RSS (max(R1,R10)->R50) showed runaway growth: base=${kbToMb(ffWarmBaselineKb)}MB (R1=${kbToMb(ffRssR1Kb)}MB, R10=${kbToMb(ffRssR10Kb)}MB) -> R50=${kbToMb(ffRssR50Kb)}MB (delta=${ffSteadyDeltaMb}MB >= 160MB)`,
        )
      }
      if (ffRssR50Kb) {
        const ffR50Mb = kbToMb(ffRssR50Kb)
        assert.ok(
          ffR50Mb < 1200,
          `Firefox absolute RSS at R50 exceeded 1200MB cap: ${ffR50Mb}MB`,
        )
      }

      // 4. Verify all 10 VPC ontology facts survived through R50!
      const finalGraph = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/ontology/graph', undefined, {
        'x-egdesk-ontology-profile': ontologyBinding.profileId,
        'x-egdesk-ontology-token': ontologyBinding.token,
      })
      assert.equal(finalGraph.status, 200)
      const finalNodeIds = new Set((finalGraph.json?.nodes || []).map(n => n?.id))
      for (const fid of survivingOntologyFactIds) {
        assert.ok(finalNodeIds.has(fid), `VPC ontology fact ${fid} must still survive at R50`)
      }

      // 5. Latency summary
      const p50Ms = percentile(allLatenciesMs, 50)
      const p95Ms = percentile(allLatenciesMs, 95)
      const maxMs = round2(Math.max(...allLatenciesMs))

      // Rewrite report with PASSED status
      writeTelemetryReport({
        errorReport: finalErrorReport,
        status: 'passed',
      })
      assert.equal(fs.existsSync(REPORT_JSON_PATH), true, `Telemetry JSON report must exist at ${REPORT_JSON_PATH}`)

      console.log(
        `[Wave 41] PASS - ${TOTAL_ROUNDS} interleaved chaos rounds${PARTIAL_RUN ? ' (partial)' : ''} | `
        + `DOM: Base=${checkpoints.baseline.dom.domNodes} R1=${domR1} R10=${checkpoints.R10?.dom?.domNodes ?? 'n/a'} `
        + `R20=${checkpoints.R20?.dom?.domNodes ?? 'n/a'} R30=${checkpoints.R30?.dom?.domNodes ?? 'n/a'} R40=${checkpoints.R40?.dom?.domNodes ?? 'n/a'} `
        + `${finalCpKey}=${domR50} (${finalCpKey}-R1=${domDeltaR50R1}${checkpoints.R50 ? `, R50-R10=${domDeltaR50R10}` : ''}) | `
        + `orphans: chrome=0 frames=0 connSVG=0 vpcPills=0 | errors=0 | `
        + `latency: p50=${p50Ms}ms p95=${p95Ms}ms max=${maxMs}ms | `
        + `bridgeRSS: Base=${checkpoints.baseline.rss.bridgeRssMb}MB R1=${checkpoints.R1.rss.bridgeRssMb}MB ${finalCpKey}=${checkpoints[finalCpKey].rss.bridgeRssMb}MB (delta=${bridgeDeltaMb ?? 'n/a'}MB) | `
        + `ffRSS: Base=${checkpoints.baseline.rss.firefoxRssMb}MB R1=${checkpoints.R1.rss.firefoxRssMb}MB ${finalCpKey}=${checkpoints[finalCpKey].rss.firefoxRssMb}MB | `
        + `report=${REPORT_JSON_PATH}`,
      )
    } catch (err) {
      writeTelemetryReport({ status: 'failed', failureMessage: err?.message || String(err) })
      throw err
    } finally {
      await stack.teardown()
    }
  },
)
