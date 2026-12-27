/**
 * egdesk-live-wave71-part3-cold-restart-and-bridge-flap-e2e.test.mjs
 *
 * Wave 71 — TRUE REAL 2-PROCESS HEADLESS GECKO FIREFOX + REAL ISOLATED BRIDGE
 * PART III COLD-RESTART & LIVE BRIDGE-FLAP RECOVERY E2E CERTIFICATION:
 *   Real Headless Firefox (`browser.xhtml`, full overlay `eg-desk-surface.uc.js`
 *   + `eg-desk-surface.uc.css` + `overlay/resources/*.sys.mjs` + `surface/EGDeskSurfaceOntology.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/boards/*` + `/v1/vpc/*` + `/ontology/graph` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_DESK_TOOLS=1`, `EGDESK_VPC=1`)
 *
 * 3-Phase Lifecycle on the EXACT SAME `dataDir` + `profile` + fixed loopback `bridgePort`:
 *
 *   Phase A — Boot #1: Seed Rich Part III State & Persist Cleanly (`1440x900` Light)
 *     - Create/save board `desk-w71-persist` containing:
 *       * Collapsed concept frame `w71-frame-arch` with higher-layer explanation
 *         `layerDescription: '상위 계층 아키텍처 설명: 브로커 격리와 제안 큐의 경계 정의'`
 *         and 2 member cards (`w71-arch-memo`, `w71-arch-kpi`), keeping `autoMacroFold: false`, `pureZoom: true`.
 *       * Upgraded `approval` widget card (`w71-approval`, `rejectMode: true`, `allowRejectReason: true`,
 *         `sourceCardId: 'w71-compare'`) transitioned via live UI rejection with reason
 *         `'보안 경로 검증 완료 전 배포 보류'`.
 *       * Diverging `chart:bar` card (`w71-bar`) and `compare:matrix` card (`w71-compare`).
 *       * Persist board cleanly to Bridge `/v1/boards/desk-w71-persist` AND Desk session to `/v1/desk/current` + `prefs.js`.
 *     - Create active VPC `vpc:w71-persist` with power lease fields:
 *       `allowTools: ['file_read', 'board_read', 'ontology_propose']`, `allowPaths: [tempFixtureRoot]`,
 *       `allowBoardIds: ['desk-w71-persist']`, `maxBytes: 65536`, future `expiresAt`.
 *     - Run real `POST /v1/vpc/sessions/vpc:w71-persist/chat/feed-turn` reading a fixture file with
 *       Korean PII (`010-9876-5432`, `920315-2345678`) + RFC-4122 UUID -> assert PII redacted,
 *       UUID preserved, isolated SQLite thread persisted (`0600`), 0B Owner Chat DB mutation.
 *     - Enqueue 2 Ontology proposals (`reviewMode: 'queue'`), approve Proposal #1 (fact enters Owner
 *       Ontology with active `vpc:w71-persist` provenance), leave Proposal #2 `pending` (`pendingCount === 1`).
 *     - Full Cold Shutdown: gracefully close Firefox #1 (`eAttemptQuit`) AND stop Bridge #1 (`SIGTERM`).
 *
 *   Phase B — Boot #2: True Cold Restart on Same `dataDir` + `profile` + `bridgePort` + Screenshot #1 (`1440x900` Light)
 *     - Start Bridge #2 (same `dataDir`, same `bridgePort`) & Firefox #2 (same `profile`, `1440x900` Light).
 *     - Certify `w71-frame-arch` restored STILL collapsed, Pure Figma Zoom (`0.35x -> 1.25x -> 1.00x`)
 *       never auto-folds/unfolds, exact `layerDescription` intact with 0 duplicate child preview stack,
 *       and click expand/collapse works cleanly.
 *     - Certify upgraded `approval` card restored rejected state (`반려됨`, `'보안 경로 검증 완료 전 배포 보류'`,
 *       `sourceCardId: 'w71-compare'`), plus diverging `chart:bar` & `compare:matrix` with 0px overflow.
 *     - Certify `vpc:w71-persist` retained exact power lease fields (`allowTools`, `allowPaths`, `allowBoardIds`,
 *       `maxBytes`, `expiresAt`), Audit Receipts retained pre-restart receipts in both `desc` and `asc` order,
 *       Ontology Map card shows Proposal #1's approved fact & active `vpc:w71-persist` provenance chip,
 *       and VPC Manager 4th tab `"온톨로지 제안"` shows pending badge `1` with actionable Proposal #2.
 *     - Capture `w71-01-after-cold-restart-restored-desk-and-proposals-light.png` (`1440x900` Light).
 *
 *   Phase C — Live Mid-Flight Bridge Flap & Graceful Recovery + Screenshot #2 (`1280x800` Dark)
 *     - Switch Firefox #2 to `1280x800` Dark mode, open `vpc:w71-persist` Isolated Chat Drawer,
 *       confirm pre-restart feed-turn thread & messages survived cold restart.
 *     - Stop Bridge #2 while Firefox #2 stays open (deliberate mid-session outage):
 *       * Click `"새로고침"`, attempt message send & feed-turn in Chat Drawer, and refresh Manager Proposals tab.
 *       * Assert ZERO uncaught JS errors, ZERO stuck permanently-disabled buttons, and honest non-empty
 *         Korean offline/error notice rendered in UI.
 *     - Start Bridge #3 on the EXACT SAME `bridgePort` and `dataDir`:
 *       * Refresh Manager Proposals tab -> approve Proposal #2 -> assert HTTP 200 and pending badge drops `1 -> 0`.
 *       * Click `"새로고침"` in VPC Chat Drawer -> assert pre-restart feed-turn thread & messages reload cleanly.
 *       * Send a new post-recovery Korean message -> assert HTTP 201 and both pre-restart + post-recovery
 *         messages render cleanly in Dark mode with 0B Owner Chat DB mutation.
 *     - Capture `w71-02-after-bridge-flap-recovery-and-chat-history-dark.png` (`1280x800` Dark).
 *     - Strictly assert 0 uncaught errors and 0 unexpected JS console script errors.
 *
 * Strict Isolation Guardrails:
 *   - NEVER touches live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or `~/Library/Application Support/eg-desk/`.
 *   - Dynamic free loopback ports only; private `0700` temp dirs under `TMPDIR` (passed to child Bridge & Firefox).
 *   - Guaranteed concurrency-safe teardown (`ownedNames` filter + 0 leaked `wave71-*` entries + all child termination proof).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave71-screenshots-'))

const OWNER_CHAT_DB_FILENAME = `chat-${createHash('sha256').update('local-desktop-v1').digest('hex')}.sqlite`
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

function createPrivateTmpDir(prefix = 'wave71-') {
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

function sha256FileIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null
  const hash = createHash('sha256')
  const buf = fs.readFileSync(filePath)
  hash.update(buf)
  return { sha256: hash.digest('hex'), bytes: buf.length }
}

function inspectSqliteAllTableCounts(dbPath) {
  if (!fs.existsSync(dbPath)) {
    return { exists: false, bytes: 0, sha256: null, threadCount: 0, messageCount: 0, tables: {}, logicalHash: null }
  }
  const digest = sha256FileIfExists(dbPath)
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true })
  try {
    const tableNames = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map(r => r.name)
    const tables = Object.create(null)
    const logicalHash = createHash('sha256')
    for (const tbl of tableNames) {
      const quoted = `"${String(tbl).replace(/"/g, '""')}"`
      const rows = db.prepare(`SELECT * FROM ${quoted}`).all()
      tables[tbl] = rows.length
      logicalHash.update(tbl)
      logicalHash.update('\0')
      logicalHash.update(JSON.stringify(rows))
      logicalHash.update('\n')
    }
    return {
      exists: true,
      bytes: digest?.bytes ?? 0,
      sha256: digest?.sha256 ?? null,
      threadCount: tables.threads || 0,
      messageCount: tables.messages || 0,
      tables: { ...tables },
      logicalHash: logicalHash.digest('hex'),
    }
  } finally {
    try { db.close() } catch {}
  }
}

function findLockFilesRecursively(rootDir) {
  const found = []
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.name.endsWith('.lock')) {
        found.push(full)
      }
    }
  }
  walk(rootDir)
  return found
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

function isIntentionalOutageNetworkError(entry) {
  if (!entry || entry.phase !== 'bridge-outage') return false
  const msg = String(entry.message || '')
  if (/\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError)\b/i.test(msg)) {
    return false
  }
  return /(?:NS_ERROR_CONNECTION_REFUSED|NS_ERROR_NET_RESET|NS_ERROR_NET_INTERRUPT|NetworkError|Failed to fetch|EventSource|connection refused|연결할 수 없)/i.test(msg)
}

// ============================================================================
// 1. Isolated Bridge Launcher (EGDESK_DESK_TOOLS=1, EGDESK_VPC=1)
// ============================================================================

function buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile, childTmpDir }) {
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave71-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave71-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = '1'
  env.EGDESK_VPC = '1'
  env.EGDESK_DECISION_PROVIDER = 'gemini'
  if (firefoxProfile) env.EGDESK_FIREFOX_PROFILE = firefoxProfile
  if (childTmpDir) env.TMPDIR = childTmpDir
  return env
}

async function spawnIsolatedBridge({
  dataDir,
  bridgePort,
  appServerPort,
  firefoxProfile,
  childTmpDir,
  bootTimeoutMs = 15000,
}) {
  assert.ok(!FORBIDDEN_PORTS.has(bridgePort), `Bridge port ${bridgePort} is forbidden`)
  assert.ok(!FORBIDDEN_PORTS.has(appServerPort), `AppServer port ${appServerPort} is forbidden`)

  const env = buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile, childTmpDir })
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
// 2. Real Headless Firefox Full-Overlay Profile + Marionette Chrome Driver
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
  win.__w71Phase = 'boot';
  win.__w71UncaughtErrors = [];
  win.__w71ConsoleScriptErrors = [];
  win.addEventListener('error', (ev) => {
    try {
      win.__w71UncaughtErrors.push({
        type: 'error',
        phase: String(win.__w71Phase || 'boot'),
        message: String(ev?.message || ev?.error || 'unknown'),
        filename: String(ev?.filename || ''),
        lineno: Number(ev?.lineno || 0),
      });
    } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try {
      win.__w71UncaughtErrors.push({
        type: 'unhandledrejection',
        phase: String(win.__w71Phase || 'boot'),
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
          win.__w71ConsoleScriptErrors.push({
            phase: String(win.__w71Phase || 'boot'),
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
    'fs.sys.mjs': '// isolated wave71 test loader stub\n',
    'module_loader.mjs': '// isolated wave71 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave71 test loader stub\n',
    'utils.sys.mjs': '// isolated wave71 test loader stub\n',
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

function prepareSameProfileForColdRestart(profile) {
  const stalePortFile = path.join(profile, 'MarionetteActivePort')
  if (fs.existsSync(stalePortFile)) {
    fs.rmSync(stalePortFile, { force: true })
  }
}

async function launchRealOverlayFirefox({ profile, childTmpDir, width = 1440, height = 900, timeoutMs = 45000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 71 E2E')

  const env = { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }
  for (const key of Object.keys(env)) {
    if (/^(?:GEMINI|GOOGLE|OPENAI|ANTHROPIC)_.*(?:KEY|TOKEN)$/i.test(key)) {
      delete env[key]
    }
  }
  if (childTmpDir) env.TMPDIR = childTmpDir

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

    async function takeChromeScreenshot(filename) {
      assert.match(filename, /^[A-Za-z0-9._-]+\.png$/, `Invalid screenshot filename: ${filename}`)
      const outPath = path.resolve(SCREENSHOT_DIR, filename)
      assert.ok(outPath.startsWith(SCREENSHOT_DIR + path.sep), 'Screenshot path must stay inside SCREENSHOT_DIR')
      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })

      await callChrome(async () => {
        try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
        try { window.__egdesk?.state?.canvasConnectors?.syncAll?.() } catch {}
        try { window.__egdesk?.state?.entityFrames?.syncAll?.() } catch {}
        try { window.__egdesk?.state?.refreshSemanticProjections?.() } catch {}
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
        bridgePortPref: (() => {
          try { return Services.prefs.getIntPref('egdesk.bridge.port', 0) } catch { return 0 }
        })(),
        hasVpcHost: Boolean(
          egd.state?.vpcHost?.fetchSessions
          && egd.state?.vpcHost?.openManager
          && egd.state?.vpcHost?.chatView?.syncDrawer,
        ),
        hasEntityFrames: Boolean(egd.state?.entityFrames?.listFrames && egd.state?.entityFrames?.toggleCollapse),
        pureZoom: egd.state?.pureZoom,
        autoMacroFold: egd.state?.entityFrames?.isAutoMacroFoldEnabled?.() ?? false,
        activeAgendaId: egd.state?.agenda?.activeAgendaId || null,
      }
    })
  }, { timeoutMs: 30000, intervalMs: 120, label })

  assert.equal(bootState.docUri, 'chrome://browser/content/browser.xhtml')
  assert.equal(bootState.designVirtualOn, true, `${label}: egdesk.design.virtual must be active`)
  assert.equal(bootState.bridgePortPref, expectedBridgePort, `${label}: egdesk.bridge.port must match isolated Bridge`)
  assert.equal(bootState.hasVpcHost, true, `${label}: state.vpcHost must be mounted`)
  assert.equal(bootState.hasEntityFrames, true, `${label}: state.entityFrames must be mounted`)
  assert.equal(bootState.pureZoom, true, `${label}: state.pureZoom must remain true`)
  assert.equal(bootState.autoMacroFold, false, `${label}: autoMacroFold must remain false`)
  return bootState
}

async function installChromeNetworkRecorder(firefox) {
  await firefox.callChrome(() => {
    window.__w71NetworkLog = []
    if (!window.__w71FetchWrapped && typeof window.fetch === 'function') {
      window.__w71FetchWrapped = true
      const origFetch = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : String(input?.url || '')
        const method = String(init?.method || input?.method || 'GET').toUpperCase()
        try {
          const resp = await origFetch(input, init)
          try {
            window.__w71NetworkLog.push({
              method,
              url,
              status: Number(resp?.status || 0),
              ok: Boolean(resp?.ok),
              ts: Date.now(),
            })
          } catch {}
          return resp
        } catch (err) {
          try {
            window.__w71NetworkLog.push({
              method,
              url,
              status: 0,
              ok: false,
              error: String(err?.message || err || 'fetch-failed'),
              ts: Date.now(),
            })
          } catch {}
          throw err
        }
      }
    }
  })
}

async function collectFirefoxErrors(firefox) {
  return firefox.callChrome(() => ({
    uncaught: window.__w71UncaughtErrors || [],
    consoleScript: window.__w71ConsoleScriptErrors || [],
  }))
}

// ============================================================================
// 3. Wave 71 3-Phase Cold-Restart & Live Bridge-Flap Recovery E2E Test
// ============================================================================

test(
  'Wave 71: Real Headless Gecko Firefox + Isolated Bridge — Part III Cold-Restart (Same dataDir + profile + bridgePort) & Live Mid-Flight Bridge Flap / Graceful Recovery E2E',
  { timeout: 240000 },
  async (t) => {
    const tmpBase = resolvePrivateTmpBase()
    const tmpEntriesBefore = new Set(fs.readdirSync(tmpBase))

    const tempRoot = createPrivateTmpDir('wave71-')
    const dataDir = path.join(tempRoot, 'bridge-data')
    const tempFixtureRoot = path.join(tempRoot, 'fixture-docs')
    const childTmpDir = path.join(tempRoot, 'child-tmp')
    fs.mkdirSync(dataDir, { mode: 0o700 })
    fs.mkdirSync(tempFixtureRoot, { mode: 0o700 })
    fs.mkdirSync(childTmpDir, { mode: 0o700 })

    // Fixture file containing RFC-4122 UUID + Korean PII (phone & RRN)
    const FIXTURE_UUID = 'msg-71a49022-8f1b-4c32-9e5a-4d7c10b9e821'
    const FIXTURE_PHONE = '010-9876-5432'
    const FIXTURE_RRN = '920315-2345678'
    const fixtureFile = path.join(tempFixtureRoot, 'w71-broker-policy-notes.md')
    fs.writeFileSync(
      fixtureFile,
      [
        '# Wave 71 Part III 브로커 정책 및 영속성 점검 문서',
        `추적 UUID: ${FIXTURE_UUID}`,
        `비상 연락처: ${FIXTURE_PHONE}`,
        `테스트 주민등록번호: ${FIXTURE_RRN}`,
        '요약: 콜드 리스타트와 브리지 장애 복구 후에도 격리 대화와 마스킹 영수증이 온전히 유지됩니다.',
      ].join('\n') + '\n',
      { mode: 0o600 },
    )

    const BOARD_ID = 'desk-w71-persist'
    const BOARD_TITLE = 'Wave 71 Part III 영속성 보드'
    const FRAME_ID = 'w71-frame-arch'
    const LAYER_DESC = '상위 계층 아키텍처 설명: 브로커 격리와 제안 큐의 경계 정의'
    const APPROVAL_REJECT_REASON = '보안 경로 검증 완료 전 배포 보류'

    const ARCH_MEMO_ID = 'w71-arch-memo'
    const ARCH_KPI_ID = 'w71-arch-kpi'
    const APPROVAL_ID = 'w71-approval'
    const BAR_ID = 'w71-bar'
    const COMPARE_ID = 'w71-compare'
    const BOARD_MEMBER_IDS = [ARCH_MEMO_ID, ARCH_KPI_ID, APPROVAL_ID, BAR_ID, COMPARE_ID]

    const VPC_ID = 'vpc:w71-persist'
    const VPC_MAX_BYTES = 65536
    const VPC_FUTURE_EXPIRES_AT = Date.now() + 24 * 3600 * 1000
    const VPC_ALLOW_TOOLS = ['file_read', 'board_read', 'ontology_propose']

    const PROP1_CONCEPT_LABEL = 'Wave 71 영속성 온톨로지'
    const PROP1_FACT_LABEL = '콜드 리스타트 생존 사실'
    const PROP1_FACT_TEXT = '콜드 리스타트 이후에도 승인된 사실과 출처 가상 PC 배지가 유지됩니다.'
    const PROP2_CONCEPT_LABEL = 'Wave 71 대기 제안 개념'
    const PROP2_FACT_LABEL = '장애 복구 후 승인할 대기 제안'
    const PROP2_FACT_TEXT = '브리지 장애 복구 이후 온톨로지에 반영할 대기 제안 항목입니다.'

    const ownerDbPath = path.join(dataDir, 'chat', OWNER_CHAT_DB_FILENAME)

    let profile = null
    let bridge1 = null
    let bridge2 = null
    let bridge3 = null
    let firefox1 = null
    let firefox2 = null
    const spawnedBridgeProcs = []
    const spawnedFirefoxProcs = []
    let cleanedUp = false

    const teardown = async () => {
      if (cleanedUp) return
      cleanedUp = true
      try { await firefox2?.close({ graceful: false }) } catch {}
      try { await firefox1?.close({ graceful: false }) } catch {}
      try { await bridge3?.stop() } catch {}
      try { await bridge2?.stop() } catch {}
      try { await bridge1?.stop() } catch {}

      removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
      removeDirIfOwned(tempRoot, ['wave71-'])

      for (const proc of spawnedFirefoxProcs) {
        assert.ok(
          proc.exitCode !== null || proc.signalCode !== null,
          'Every spawned Real Headless Firefox process MUST be terminated on teardown',
        )
      }
      for (const proc of spawnedBridgeProcs) {
        assert.ok(
          proc.exitCode !== null || proc.signalCode !== null,
          'Every spawned Isolated Bridge process MUST be terminated on teardown',
        )
      }
      if (profile) {
        assert.equal(fs.existsSync(profile), false, 'Isolated Firefox profile dir MUST be deleted on teardown')
      }
      assert.equal(fs.existsSync(tempRoot), false, 'Isolated temp root dir MUST be deleted on teardown')

      const ownedNames = new Set([path.basename(tempRoot), ...(profile ? [path.basename(profile)] : [])])
      const leakedTmpEntries = fs.readdirSync(tmpBase).filter(
        name => !tmpEntriesBefore.has(name) && (ownedNames.has(name) || name.startsWith('wave71-')),
      )
      assert.deepEqual(
        leakedTmpEntries,
        [],
        `Teardown must leave 0 leaked Wave 71 entries in TMPDIR (${tmpBase}), found: ${JSON.stringify(leakedTmpEntries)}`,
      )
    }

    t.after(async () => {
      await teardown()
    })

    const telemetry = {
      bridgePort: null,
      pids: { bridge1: null, bridge2: null, bridge3: null, firefox1: null, firefox2: null },
      phaseA: null,
      phaseB: null,
      phaseC: null,
      screenshots: [],
      errors: {
        boot1Uncaught: 0,
        boot1ConsoleScript: 0,
        boot2Uncaught: 0,
        boot2UnexpectedConsoleScript: 0,
        boot2FilteredOutageNetworkErrors: [],
      },
    }

    try {
      // Reserve fixed loopback bridgePort reused across Bridge #1 -> Bridge #2 -> Bridge #3
      const bridgePort = await reserveFreeLoopbackPort()
      const appServerPort = await reserveFreeLoopbackPort(new Set([bridgePort]))
      telemetry.bridgePort = bridgePort

      const loaderDir = writeIsolatedLoaderDir(tempRoot)
      const prepared = prepareIsolatedOverlayProfile({
        loaderDir,
        bridgePort,
        extraPrefs: [
          ['ui.systemUsesDarkTheme', 0],
          ['layout.css.prefers-color-scheme.content-override', 1],
          ['egdesk.displaySettings.v1', JSON.stringify({ theme: 'light', motion: 'system' })],
        ],
      })
      profile = prepared.profile

      const ontologyBinding = prepareOntologyProfileBinding({ profilePath: profile, dataDir })
      const ontologyHeaders = {
        'x-egdesk-ontology-profile': ontologyBinding.profileId,
        'x-egdesk-ontology-token': ontologyBinding.token,
      }

      let ownerDbBaseline = null
      let ownerThreadsBaselineCount = 0
      let feedThreadId = null
      let proposal1Id = null
      let proposal2Id = null
      let approvedConceptId = null
      let preRestartReceiptIds = []
      let br1Pid = null
      let ff1Pid = null
      let ff1MarionettePort = null

      const assertOwnerDbZeroMutations = async (baseUrl, stageLabel, { requireByteIdenticalFile = true } = {}) => {
        const current = inspectSqliteAllTableCounts(ownerDbPath)
        const threadsRes = await bridgeJsonRequest(baseUrl, 'GET', '/chat/history/threads?limit=50')
        assert.equal(threadsRes.status, 200, `${stageLabel}: Owner /chat/history/threads must succeed`)
        const threadsCount = Array.isArray(threadsRes.json?.threads) ? threadsRes.json.threads.length : 0
        assert.equal(threadsCount, ownerThreadsBaselineCount, `${stageLabel}: Owner thread count must stay ${ownerThreadsBaselineCount}`)
        assert.equal(current.threadCount, ownerDbBaseline.threadCount, `${stageLabel}: Owner SQLite threadCount must remain 0-mutated`)
        assert.equal(current.messageCount, ownerDbBaseline.messageCount, `${stageLabel}: Owner SQLite messageCount must remain 0-mutated`)
        assert.deepEqual(current.tables, ownerDbBaseline.tables, `${stageLabel}: Every Owner SQLite table row count must remain 0-mutated`)
        assert.equal(current.logicalHash, ownerDbBaseline.logicalHash, `${stageLabel}: Owner SQLite logical hash must remain identical`)
        if (ownerDbBaseline.exists) {
          if (requireByteIdenticalFile) {
            assert.equal(current.sha256, ownerDbBaseline.sha256, `${stageLabel}: Owner SQLite SHA-256 must remain byte-identical`)
          }
        } else {
          assert.equal(current.exists, false, `${stageLabel}: Owner SQLite file must remain untouched (0B)`)
        }
      }

      // ======================================================================
      // PHASE A — Boot #1: Seed Rich Part III State & Persist Cleanly
      // ======================================================================
      await t.test('Phase A — Boot #1: Seed Part III Board, Collapsed Frame, Upgraded Widgets, VPC Power Lease, Feed-Turn & Queued Proposals, then Full Cold Shutdown', async () => {
        bridge1 = await spawnIsolatedBridge({
          dataDir,
          bridgePort,
          appServerPort,
          firefoxProfile: profile,
          childTmpDir,
        })
        spawnedBridgeProcs.push(bridge1.child)
        br1Pid = bridge1.pid
        telemetry.pids.bridge1 = br1Pid
        assert.equal(bridge1.health?.ok, true)
        assert.equal(bridge1.health?.deskTools, true)
        assert.equal(bridge1.health?.vpc?.ready, true)

        firefox1 = await launchRealOverlayFirefox({
          profile,
          childTmpDir,
          width: 1440,
          height: 900,
        })
        spawnedFirefoxProcs.push(firefox1.proc)
        ff1Pid = firefox1.pid
        ff1MarionettePort = firefox1.marionettePort
        telemetry.pids.firefox1 = ff1Pid

        await waitForOverlayReady(firefox1, bridgePort, 'Boot #1 Firefox overlay + live SSE ready')
        await installChromeNetworkRecorder(firefox1)

        await firefox1.callChrome(async () => {
          window.__w71Phase = 'boot1'
          try {
            if (window.browsingContext && 'prefersColorSchemeOverride' in window.browsingContext) {
              window.browsingContext.prefersColorSchemeOverride = 'light'
            }
          } catch {}
          document.documentElement.setAttribute('data-egd-theme', 'light')
          window.__egdesk.surface.enterDesk()
          for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))) {
            try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
          }
          window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        })

        await waitUntil(async () => {
          const st = await firefox1.callChrome(() => window.__egdesk.deskSession.storeStatus())
          return st?.ready === true ? st : null
        }, { timeoutMs: 15000, intervalMs: 100, label: 'Boot #1 deskSession store handshake ready' })

        // Snapshot Owner Chat DB baseline before any VPC activity
        ownerDbBaseline = inspectSqliteAllTableCounts(ownerDbPath)
        const ownerThreadsRes = await bridgeJsonRequest(bridge1.baseUrl, 'GET', '/chat/history/threads?limit=50')
        assert.equal(ownerThreadsRes.status, 200)
        ownerThreadsBaselineCount = Array.isArray(ownerThreadsRes.json?.threads) ? ownerThreadsRes.json.threads.length : 0

        // 1. Mount Part III Board cards: 2 frame members + compare:matrix + diverging chart:bar + upgraded approval
        const boardSpecs = [
          {
            kind: 'memo',
            id: ARCH_MEMO_ID,
            text: '브로커 격리 경계 메모: 허용 경로 외 접근 차단, PII 마스킹 및 제안 큐 승인 흐름을 정의합니다.',
            geometry: { x: 136, y: 140, width: 256, height: 152 },
            autoAvoidOverlap: false,
          },
          {
            kind: 'widget',
            id: ARCH_KPI_ID,
            spec: {
              widgetType: 'chart',
              variant: 'kpi',
              title: '아키텍처 격리 지표',
              items: [
                { label: '오너 DB 오염', value: '0 B', delta: '완전 격리', caption: '가상 PC 독립 SQLite', tone: 'good' },
                { label: '제안 큐 승인', value: '필수', delta: '수동 검토', caption: '승인 전 후보 유지', tone: 'primary' },
              ],
            },
            geometry: { x: 416, y: 140, width: 280, height: 152 },
            autoAvoidOverlap: false,
          },
          {
            kind: 'widget',
            id: COMPARE_ID,
            spec: {
              widgetType: 'compare',
              variant: 'matrix',
              title: 'Part III 영속성 매트릭스',
              subtitle: '콜드 리스타트 & 브리지 장애 복구 점검',
              columns: ['리스타트', '장애 복구'],
              rows: [
                {
                  label: '상위 계층 프레임',
                  cells: [
                    { text: '설명·접힘 유지', tone: 'good' },
                    { text: 'Pure Zoom 유지', tone: 'primary' },
                  ],
                },
                {
                  label: 'VPC 제안·대화',
                  cells: [
                    { text: '배지·이력 복원', tone: 'good' },
                    { text: '재연결 즉시 복구', tone: 'good' },
                  ],
                },
              ],
            },
            geometry: { x: 868, y: 116, width: 464, height: 236 },
            autoAvoidOverlap: false,
          },
          {
            kind: 'widget',
            id: BAR_ID,
            spec: {
              widgetType: 'chart',
              variant: 'bar',
              title: '릴리스 안정도 변동 (양·음 분기)',
              unit: '%',
              items: [
                { label: '장애 중 유실률', value: -100, valueText: '-100%', tone: 'bad', cardId: COMPARE_ID },
                { label: '중복 프리뷰 스택', value: -100, valueText: '-100%', tone: 'warn', cardId: APPROVAL_ID },
                { label: '리스타트 보존율', value: 100, valueText: '+100%', tone: 'good', cardId: COMPARE_ID },
                { label: '복구 응답 성공률', value: 100, valueText: '+100%', tone: 'primary', cardId: APPROVAL_ID },
              ],
            },
            geometry: { x: 868, y: 404, width: 464, height: 248 },
            autoAvoidOverlap: false,
          },
          {
            kind: 'widget',
            id: APPROVAL_ID,
            spec: {
              widgetType: 'approval',
              actionType: 'shared-write',
              title: '배포 승인 게이트',
              headline: 'Part III 게이트웨이 설정 프로덕션 반영',
              targetLabel: 'EG-Desk 브로커 정책 v3',
              previewLines: [
                '허용 경로 경계 검증 및 한국어 PII 마스킹 적용',
                '온톨로지 제안 큐 수동 검토 게이트 활성화',
              ],
              rejectMode: true,
              allowRejectReason: true,
              sourceCardId: COMPARE_ID,
            },
            geometry: { x: 116, y: 416, width: 424, height: 278 },
            autoAvoidOverlap: false,
          },
        ]

        for (const spec of boardSpecs) {
          const res = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/desk/annotate', spec)
          assert.equal(res.status, 200, `Boot #1 annotate ${spec.id} failed: ${res.text}`)
          assert.equal(res.json?.ok, true)
        }

        // Create higher-layer concept frame `w71-frame-arch` with layerDescription and 2 member cards
        const rFrame = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/desk/arrange', {
          frames: [
            {
              action: 'create',
              frameId: FRAME_ID,
              label: '브로커 격리 아키텍처',
              layerDescription: LAYER_DESC,
              cardIds: [ARCH_MEMO_ID, ARCH_KPI_ID],
            },
          ],
        })
        assert.equal(rFrame.status, 200, `Boot #1 create frame ${FRAME_ID} failed: ${rFrame.text}`)
        assert.equal(rFrame.json?.ok, true)

        // Collapse w71-frame-arch via real collapse button AND reject w71-approval via live UI reason input + button!
        const boot1UiSetup = await firefox1.callChrome(async (frameId, approvalId, rejectReason) => {
          const collapseBtn = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"] .egd-entity-frame-collapse-btn`)
          if (!collapseBtn) throw new Error(`Missing collapse button for ${frameId}`)
          collapseBtn.click()

          const apprCard = document.getElementById(approvalId)
          const reasonInput = apprCard?.querySelector('.egd-widget-approval-reason')
          const cancelBtn = apprCard?.querySelector('[data-testid="wgt-approval-cancel"]')
          if (!apprCard || !reasonInput || !cancelBtn) {
            throw new Error(`Missing approval widget controls on ${approvalId}`)
          }
          reasonInput.focus()
          reasonInput.value = rejectReason
          reasonInput.dispatchEvent(new Event('input', { bubbles: true }))
          cancelBtn.click()

          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

          const frameEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"]`)
          const summaryEl = frameEl?.querySelector('.egd-entity-frame-summary')
          const macroEl = frameEl?.querySelector('.egd-entity-frame-macro-stack')
          return {
            frameCollapsed: frameEl?.getAttribute('data-collapsed') || null,
            frameSummaryText: (summaryEl?.textContent || '').trim(),
            frameMacroHidden: macroEl ? Boolean(macroEl.hidden) : null,
            approvalDataStatus: apprCard.querySelector('[data-testid="wgt-approval-receipt"]')?.getAttribute('data-status') || null,
            approvalStatusText: (apprCard.querySelector('[data-testid="wgt-approval-status"]')?.textContent || '').trim(),
            approvalCancelText: (apprCard.querySelector('[data-testid="wgt-approval-cancel"]')?.textContent || '').trim(),
            approvalConsequence: (apprCard.querySelector('[data-testid="wgt-approval-consequence"]')?.textContent || '').trim(),
            approvalSourceCardId: apprCard.querySelector('[data-testid="wgt-approval-source-link"]')?.getAttribute('data-card-id') || null,
            approvalRecord: apprCard._widgetRecord || null,
          }
        }, FRAME_ID, APPROVAL_ID, APPROVAL_REJECT_REASON)

        assert.equal(boot1UiSetup.frameCollapsed, 'true', 'Boot #1 frame must be collapsed')
        assert.equal(boot1UiSetup.frameSummaryText, LAYER_DESC, 'Boot #1 collapsed frame must show exact layerDescription')
        assert.equal(boot1UiSetup.frameMacroHidden, true, 'Boot #1 collapsed frame must hide macro-stack')
        assert.equal(boot1UiSetup.approvalDataStatus, 'cancelled', 'Boot #1 rejected approval widget sets data-status="cancelled"')
        assert.equal(boot1UiSetup.approvalStatusText, '반려됨')
        assert.equal(boot1UiSetup.approvalCancelText, '✕ 반려됨')
        assert.ok(boot1UiSetup.approvalConsequence.includes(APPROVAL_REJECT_REASON))
        assert.equal(boot1UiSetup.approvalSourceCardId, COMPARE_ID)
        assert.equal(boot1UiSetup.approvalRecord?.reason, APPROVAL_REJECT_REASON)
        assert.equal(boot1UiSetup.approvalRecord?.rejectMode, true)
        assert.equal(boot1UiSetup.approvalRecord?.sourceCardId, COMPARE_ID)

        // Persist the board cleanly via real agenda.create + deskSession.persist and wait for Bridge confirmation!
        const boardCreateRes = await firefox1.callChrome((bid, title, memberIds) => {
          const snap = window.__egdesk.agenda.create({
            agendaId: bid,
            title,
            memberIds,
          })
          window.__egdesk.deskSession.persist({ reason: 'explicit' })
          return {
            ok: Boolean(snap && snap.agenda?.id === bid),
            cardCount: Array.isArray(snap?.cards) ? snap.cards.length : 0,
            frameCount: Array.isArray(snap?.entityFrames) ? snap.entityFrames.length : 0,
            activeAgendaId: window.__egdesk.state?.agenda?.activeAgendaId || null,
          }
        }, BOARD_ID, BOARD_TITLE, BOARD_MEMBER_IDS)

        assert.equal(boardCreateRes.ok, true, 'Boot #1 board creation via agenda.create must succeed')
        assert.equal(boardCreateRes.cardCount, 5, 'Saved board must include all 5 cards')
        assert.equal(boardCreateRes.frameCount, 1, 'Saved board must include collapsed concept frame')
        assert.equal(boardCreateRes.activeAgendaId, BOARD_ID)

        await waitUntil(async () => {
          const res = await bridgeJsonRequest(bridge1.baseUrl, 'GET', `/v1/boards/${encodeURIComponent(BOARD_ID)}`)
          return res.status === 200 && res.json?.boardId === BOARD_ID ? res.json : null
        }, { timeoutMs: 12000, intervalMs: 100, label: 'Boot #1 board persisted to Bridge /v1/boards' })

        await waitUntil(async () => {
          const cur = await bridgeJsonRequest(bridge1.baseUrl, 'GET', '/v1/desk/current')
          const st = cur.json?.state || null
          if (!st || st.agenda?.id !== BOARD_ID) return null
          const cardsOk = Array.isArray(st.cards) && st.cards.length >= 5
          const framesOk = Array.isArray(st.entityFrames?.frames) && st.entityFrames.frames.some(f => f.frameId === FRAME_ID && f.collapsed === true && f.layerDescription === LAYER_DESC)
          return cardsOk && framesOk ? st : null
        }, { timeoutMs: 12000, intervalMs: 100, label: 'Boot #1 Desk snapshot persisted to Bridge /v1/desk/current' })

        // 2. Living VPC State: create vpc:w71-persist with full power lease fields
        const createVpcRes = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions', {
          vpcId: VPC_ID,
          label: 'Part III 영속성 가상 PC',
          agentProfileId: 'gemini-w71',
          computeAccount: { provider: 'local:codex' },
          lease: {
            allowTools: VPC_ALLOW_TOOLS,
            allowPaths: [tempFixtureRoot],
            allowBoardIds: [BOARD_ID],
            maxBytes: VPC_MAX_BYTES,
            expiresAt: VPC_FUTURE_EXPIRES_AT,
          },
        })
        assert.equal(createVpcRes.status, 201, `Create ${VPC_ID} failed: ${createVpcRes.text}`)
        assert.equal(createVpcRes.json?.session?.vpcId, VPC_ID)
        assert.equal(createVpcRes.json?.session?.status, 'active')
        const leaseRev = createVpcRes.json?.session?.leaseRevision ?? 1

        // Run real POST /v1/vpc/sessions/vpc:w71-persist/chat/feed-turn reading fixture file with Korean PII + UUID
        const feedTurnRes = await bridgeJsonRequest(
          bridge1.baseUrl,
          'POST',
          `/v1/vpc/sessions/${encodeURIComponent(VPC_ID)}/chat/feed-turn`,
          {
            title: 'Wave 71 브로커 피드 영속성 대화',
            prompt: '정책 문서의 추적 UUID와 마스킹 적용 결과를 요약해 주세요.',
            tool: 'file_read',
            params: { path: fixtureFile },
            leaseRevision: leaseRev,
          },
        )
        assert.equal(feedTurnRes.status, 201, `feed-turn on ${VPC_ID} failed: ${feedTurnRes.text}`)
        assert.equal(feedTurnRes.json?.ok, true)
        feedThreadId = feedTurnRes.json?.threadId
        assert.ok(typeof feedThreadId === 'string' && feedThreadId.length > 0, 'feed-turn must return threadId')

        const replyText = String(feedTurnRes.json?.assistantMessage?.text || feedTurnRes.json?.reply?.text || '')
        assert.ok(replyText.includes('[브로커 피드 영수증 '), `feed-turn reply must include receipt header (got ${replyText})`)
        assert.ok(replyText.includes(FIXTURE_UUID), `feed-turn reply must preserve UUID (${FIXTURE_UUID})`)
        assert.equal(replyText.includes(FIXTURE_PHONE), false, 'feed-turn reply MUST redact Korean phone PII')
        assert.equal(replyText.includes(FIXTURE_RRN), false, 'feed-turn reply MUST redact Korean RRN PII')
        assert.ok(replyText.includes('[REDACTED]'), 'feed-turn reply must replace PII with [REDACTED]')
        assert.equal(replyText.includes(tempRoot), false, 'feed-turn reply must NEVER leak host tempRoot')

        // Verify isolated SQLite DB exists (0600, 1 thread, 2 messages) AND Owner DB has 0B mutation!
        const vpcDbPath = path.join(dataDir, 'chat', 'vpc-w71-persist.sqlite')
        assert.equal(fs.existsSync(vpcDbPath), true, 'vpc-w71-persist.sqlite must exist after feed-turn')
        assert.equal(fs.statSync(vpcDbPath).mode & 0o077, 0, 'vpc-w71-persist.sqlite must be 0600')
        const vpcDbCounts = inspectSqliteAllTableCounts(vpcDbPath)
        assert.equal(vpcDbCounts.threadCount, 1)
        assert.equal(vpcDbCounts.messageCount, 2)
        await assertOwnerDbZeroMutations(bridge1.baseUrl, 'Boot #1 after feed-turn')

        await new Promise(r => setTimeout(r, 35))

        // Enqueue 2 Ontology proposals (`reviewMode: 'queue'`)
        const prop1Res = await bridgeJsonRequest(
          bridge1.baseUrl,
          'POST',
          `/v1/vpc/sessions/${encodeURIComponent(VPC_ID)}/ontology/propose`,
          {
            reviewMode: 'queue',
            leaseRevision: leaseRev,
            transcriptRef: { threadId: feedThreadId, seq: 2 },
            fact: {
              newConcept: {
                label: PROP1_CONCEPT_LABEL,
                body: '콜드 리스타트 이후 승인 사실과 출처 가상 PC 배지 유지를 검증하는 개념',
              },
              label: PROP1_FACT_LABEL,
              text: PROP1_FACT_TEXT,
            },
          },
        )
        assert.equal(prop1Res.status, 202, `Enqueue Proposal #1 failed: ${prop1Res.text}`)
        assert.equal(prop1Res.json?.queued, true)
        proposal1Id = prop1Res.json?.proposal?.proposalId
        assert.ok(proposal1Id)

        await new Promise(r => setTimeout(r, 35))

        const prop2Res = await bridgeJsonRequest(
          bridge1.baseUrl,
          'POST',
          `/v1/vpc/sessions/${encodeURIComponent(VPC_ID)}/ontology/propose`,
          {
            reviewMode: 'queue',
            leaseRevision: leaseRev,
            transcriptRef: { threadId: feedThreadId, seq: 2 },
            fact: {
              newConcept: {
                label: PROP2_CONCEPT_LABEL,
                body: '콜드 리스타트와 브리지 장애 복구 후 승인 검증을 위한 대기 제안 개념',
              },
              label: PROP2_FACT_LABEL,
              text: PROP2_FACT_TEXT,
            },
          },
        )
        assert.equal(prop2Res.status, 202, `Enqueue Proposal #2 failed: ${prop2Res.text}`)
        assert.equal(prop2Res.json?.queued, true)
        proposal2Id = prop2Res.json?.proposal?.proposalId
        assert.ok(proposal2Id)

        await new Promise(r => setTimeout(r, 35))

        // Approve Proposal #1 (leave Proposal #2 pending -> pendingCount === 1)
        const approve1Res = await bridgeJsonRequest(
          bridge1.baseUrl,
          'POST',
          `/v1/vpc/proposals/${encodeURIComponent(proposal1Id)}/approve`,
          { reason: 'Boot #1 영속성 기준 사실 승인' },
        )
        assert.equal(approve1Res.status, 200, `Approve Proposal #1 failed: ${approve1Res.text}`)
        assert.equal(approve1Res.json?.ok, true)
        assert.equal(approve1Res.json?.proposal?.status, 'approved')

        const pendingRes1 = await bridgeJsonRequest(bridge1.baseUrl, 'GET', '/v1/vpc/proposals?status=pending')
        assert.equal(pendingRes1.status, 200)
        assert.equal(pendingRes1.json?.pendingCount, 1, 'Exactly 1 proposal must remain pending before cold restart')
        assert.equal(pendingRes1.json?.proposals?.length, 1)
        assert.equal(pendingRes1.json?.proposals?.[0]?.proposalId, proposal2Id)

        const graph1Res = await bridgeJsonRequest(bridge1.baseUrl, 'GET', '/ontology/graph', undefined, ontologyHeaders)
        assert.equal(graph1Res.status, 200)
        const fact1Node = (graph1Res.json?.nodes || []).find(
          n => String(n?.value || n?.body || n?.label || '').includes(PROP1_FACT_TEXT),
        )
        assert.ok(fact1Node, 'Approved Proposal #1 fact must enter Owner Ontology in Boot #1')
        const concept1Node = (graph1Res.json?.nodes || []).find(
          n => n?.id !== fact1Node.id && String(n?.label || '').includes(PROP1_CONCEPT_LABEL),
        )
        approvedConceptId = fact1Node.about || concept1Node?.id || null
        assert.ok(approvedConceptId, 'Must resolve approvedConceptId from /ontology/graph')
        assert.equal(graph1Res.json?.vpcSources?.[VPC_ID]?.status, 'active')

        // Capture pre-restart receipts snapshot
        const receipts1Res = await bridgeJsonRequest(bridge1.baseUrl, 'GET', '/v1/vpc/receipts?order=asc&limit=100')
        assert.equal(receipts1Res.status, 200)
        const receipts1 = receipts1Res.json?.receipts || []
        preRestartReceiptIds = receipts1.map(r => r.receiptId).filter(Boolean)
        assert.ok(preRestartReceiptIds.length >= 4, `Expected >= 4 pre-restart receipts (feed + 2 propose + 1 approve), got ${preRestartReceiptIds.length}`)
        assert.ok(receipts1.some(r => r.tool === 'file_read' && r.ok === true))
        assert.ok(receipts1.some(r => r.tool === 'ontology_propose' && r.ok === true))
        assert.ok(receipts1.some(r => r.tool === 'ontology_propose_approve' && r.ok === true))

        // Final explicit Desk persist + 0 Boot #1 errors check before full cold shutdown
        await firefox1.callChrome(() => {
          window.__egdesk.deskSession.persist({ reason: 'explicit' })
        })
        await new Promise(r => setTimeout(r, 150))

        const ff1Errors = await collectFirefoxErrors(firefox1)
        telemetry.errors.boot1Uncaught = ff1Errors.uncaught.length
        telemetry.errors.boot1ConsoleScript = ff1Errors.consoleScript.length
        assert.deepEqual(ff1Errors.uncaught, [], `Boot #1 Firefox MUST have 0 uncaught errors: ${JSON.stringify(ff1Errors.uncaught)}`)
        assert.deepEqual(ff1Errors.consoleScript, [], `Boot #1 Firefox MUST have 0 console script errors: ${JSON.stringify(ff1Errors.consoleScript)}`)

        // 3. Full Cold Shutdown: Firefox #1 graceful close + Bridge #1 stop
        const ff1Exit = await firefox1.close({ graceful: true })
        firefox1 = null
        assert.notEqual(ff1Exit.quitMethod, 'sigkill', `Firefox #1 must exit cleanly without SIGKILL: ${JSON.stringify(ff1Exit)}`)
        assert.ok(ff1Exit.code !== null || ff1Exit.signal !== null, `Firefox #1 PID ${ff1Pid} must be terminated`)

        const br1Exit = await bridge1.stop()
        bridge1 = null
        assert.notEqual(br1Exit.signalCode, 'SIGKILL', `Bridge #1 must exit cleanly without SIGKILL: ${JSON.stringify(br1Exit)}`)
        assert.equal(
          br1Exit.exitCode === 0 || br1Exit.signalCode === 'SIGTERM',
          true,
          `Bridge #1 PID ${br1Pid} must exit cleanly: ${JSON.stringify(br1Exit)}`,
        )

        // Verify zero leftover locks in dataDir & profile
        assert.deepEqual(findLockFilesRecursively(dataDir), [], 'Zero .lock files may remain in dataDir after Bridge #1 shutdown')
        for (const ffLock of ['parent.lock', 'lock']) {
          assert.equal(fs.existsSync(path.join(profile, ffLock)), false, `Firefox lock ${ffLock} must be gone after Firefox #1 shutdown`)
        }

        telemetry.phaseA = {
          boardId: BOARD_ID,
          feedThreadId,
          proposal1Id,
          proposal2Id,
          approvedConceptId,
          preRestartReceiptsCount: preRestartReceiptIds.length,
          firefox1Exit: ff1Exit,
          bridge1Exit: br1Exit,
        }
      })

      // ======================================================================
      // PHASE B — Boot #2 (True Cold Restart on SAME dataDir + profile + bridgePort)
      //           + Screenshot #1 (1440x900 Light)
      // ======================================================================
      await t.test('Phase B — Boot #2: True Cold Restart Persistence Certification (Frame, Widgets, Power Lease, Receipts asc/desc, Ontology Map & Manager Proposals) + Light Screenshot #1', async () => {
        prepareSameProfileForColdRestart(profile)

        const ontologyBinding2 = prepareOntologyProfileBinding({ profilePath: profile, dataDir })
        assert.equal(ontologyBinding2.profileId, ontologyBinding.profileId)
        assert.equal(ontologyBinding2.token, ontologyBinding.token)

        // Start Isolated Bridge #2 on the EXACT SAME dataDir + SAME bridgePort
        bridge2 = await spawnIsolatedBridge({
          dataDir,
          bridgePort,
          appServerPort,
          firefoxProfile: profile,
          childTmpDir,
        })
        spawnedBridgeProcs.push(bridge2.child)
        telemetry.pids.bridge2 = bridge2.pid
        assert.notEqual(bridge2.pid, br1Pid, 'Bridge #2 must be a brand-new OS process')
        assert.equal(bridge2.health?.ok, true)
        assert.equal(bridge2.health?.deskTools, true)
        assert.equal(bridge2.health?.vpc?.ready, true)

        // Start Headless Firefox #2 on the EXACT SAME profile (1440x900 Light)
        firefox2 = await launchRealOverlayFirefox({
          profile,
          childTmpDir,
          width: 1440,
          height: 900,
        })
        spawnedFirefoxProcs.push(firefox2.proc)
        telemetry.pids.firefox2 = firefox2.pid
        assert.notEqual(firefox2.pid, ff1Pid, 'Firefox #2 must be a brand-new OS process')
        assert.notEqual(firefox2.marionettePort, ff1MarionettePort, 'Firefox #2 must bind a fresh Marionette port')

        await waitForOverlayReady(firefox2, bridgePort, 'Boot #2 Firefox overlay + live SSE ready')
        await installChromeNetworkRecorder(firefox2)

        await firefox2.callChrome(() => {
          window.__w71Phase = 'boot2-restored'
        })

        // 1. Verify Board & CEO A1/A2 Persistence in Live Gecko DOM
        const restoredBoardSnap = await waitUntil(async () => {
          return firefox2.callChrome((frameId, approvalId, barId, compareId) => {
            const frameEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"]`)
            const apprEl = document.getElementById(approvalId)
            const barEl = document.getElementById(barId)
            const cmpEl = document.getElementById(compareId)
            if (!frameEl || !apprEl || !barEl || !cmpEl) return null
            const summaryEl = frameEl.querySelector('.egd-entity-frame-summary')
            const macroEl = frameEl.querySelector('.egd-entity-frame-macro-stack')
            return {
              activeAgendaId: window.__egdesk.state?.agenda?.activeAgendaId || null,
              pureZoom: window.__egdesk.state?.pureZoom,
              autoMacroFold: window.__egdesk.state?.entityFrames?.isAutoMacroFoldEnabled?.() ?? false,
              frameCollapsed: frameEl.getAttribute('data-collapsed') || null,
              frameHasLayerDesc: frameEl.getAttribute('data-has-layer-desc') || null,
              frameSummaryText: (summaryEl?.textContent || '').trim(),
              frameSummaryHidden: summaryEl ? Boolean(summaryEl.hidden) : null,
              frameMacroHidden: macroEl ? Boolean(macroEl.hidden) : null,
              approvalStatusAttr: apprEl.querySelector('[data-testid="wgt-approval-receipt"]')?.getAttribute('data-status') || null,
              approvalStatusText: (apprEl.querySelector('[data-testid="wgt-approval-status"]')?.textContent || '').trim(),
              approvalCancelText: (apprEl.querySelector('[data-testid="wgt-approval-cancel"]')?.textContent || '').trim(),
              approvalConsequence: (apprEl.querySelector('[data-testid="wgt-approval-consequence"]')?.textContent || '').trim(),
              approvalSourceCardId: apprEl.querySelector('[data-testid="wgt-approval-source-link"]')?.getAttribute('data-card-id') || null,
              approvalOverflowPx: Math.max(0, Math.round((apprEl.querySelector('.egd-widget-card-body')?.scrollWidth || 0) - (apprEl.querySelector('.egd-widget-card-body')?.clientWidth || 0))),
              barDiverging: barEl.querySelector('.egd-widget-bar-list')?.getAttribute('data-diverging') || null,
              barZeroLines: barEl.querySelectorAll('.egd-widget-bar-zero-line').length,
              barNegFills: barEl.querySelectorAll('.egd-widget-bar-fill[data-bar-sign="negative"]').length,
              barPosFills: barEl.querySelectorAll('.egd-widget-bar-fill[data-bar-sign="positive"]').length,
              barOverflowPx: Math.max(0, Math.round((barEl.querySelector('.egd-widget-card-body')?.scrollWidth || 0) - (barEl.querySelector('.egd-widget-card-body')?.clientWidth || 0))),
              compareRows: cmpEl.querySelectorAll('.egd-widget-matrix-table tbody tr, table tbody tr').length,
              compareText: (cmpEl.textContent || '').trim(),
              compareOverflowPx: Math.max(0, Math.round((cmpEl.querySelector('.egd-widget-card-body')?.scrollWidth || 0) - (cmpEl.querySelector('.egd-widget-card-body')?.clientWidth || 0))),
            }
          }, FRAME_ID, APPROVAL_ID, BAR_ID, COMPARE_ID)
        }, { timeoutMs: 20000, intervalMs: 120, label: 'Boot #2 restored Part III board, frame, and widgets' })

        assert.equal(restoredBoardSnap.activeAgendaId, BOARD_ID, `Boot #2 activeAgendaId must restore to ${BOARD_ID}`)
        assert.equal(restoredBoardSnap.pureZoom, true)
        assert.equal(restoredBoardSnap.autoMacroFold, false)
        assert.equal(restoredBoardSnap.frameCollapsed, 'true', 'w71-frame-arch MUST restore STILL collapsed after cold restart')
        assert.equal(restoredBoardSnap.frameSummaryHidden, false, 'Collapsed w71-frame-arch summary must be visible')
        assert.equal(restoredBoardSnap.frameSummaryText, LAYER_DESC, 'w71-frame-arch MUST restore exact layerDescription after cold restart')
        assert.equal(restoredBoardSnap.frameMacroHidden, true, 'w71-frame-arch MUST have zero duplicate child preview stack (.egd-entity-frame-macro-stack hidden)')

        // Verify Pure Figma Zoom (0.35x -> 1.25x -> 1.00x) NEVER auto-folds/unfolds restored w71-frame-arch
        for (const z of [0.35, 1.25, 1.00]) {
          const zCheck = await firefox2.callChrome(async (zoomVal, frameId) => {
            window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: zoomVal }, { immediate: true })
            try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
            try { window.__egdesk.state.refreshSemanticProjections?.() } catch {}
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const frameEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"]`)
            return {
              zoom: Number(window.__egdesk.state.zoom),
              collapsed: frameEl?.getAttribute('data-collapsed') || null,
              summaryText: (frameEl?.querySelector('.egd-entity-frame-summary')?.textContent || '').trim(),
              macroHidden: Boolean(frameEl?.querySelector('.egd-entity-frame-macro-stack')?.hidden),
              visibleProxies: Array.from(document.querySelectorAll('.egd-semantic-proxy')).filter(el => !el.hidden).length,
              clusterDots: document.querySelectorAll('.egd-semantic-cluster').length,
            }
          }, z, FRAME_ID)
          assert.ok(Math.abs(zCheck.zoom - z) < 0.02, `Expected zoom ~${z}, got ${zCheck.zoom}`)
          assert.equal(zCheck.collapsed, 'true', `Restored w71-frame-arch must stay collapsed at ${z}x`)
          assert.equal(zCheck.summaryText, LAYER_DESC, `Restored w71-frame-arch layerDescription must stay intact at ${z}x`)
          assert.equal(zCheck.macroHidden, true, `Restored w71-frame-arch macro-stack must stay hidden at ${z}x`)
          assert.equal(zCheck.visibleProxies, 0)
          assert.equal(zCheck.clusterDots, 0)
        }

        // Verify clicking restored collapsed frame expands it cleanly (revealing both member cards) & folds back cleanly!
        const expandCycle = await firefox2.callChrome(async (frameId, memoId, kpiId) => {
          const frameEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"]`)
          const summaryEl = frameEl?.querySelector('.egd-entity-frame-summary')
          if (!frameEl || !summaryEl) throw new Error('Missing restored frame or summary')
          delete frameEl.dataset.egdJustDragged
          delete frameEl.dataset.egdJustDraggedAt
          summaryEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

          const expandedCollapsedAttr = frameEl.getAttribute('data-collapsed')
          const memoVisible = Boolean(document.getElementById(memoId) && !document.getElementById(memoId).hidden)
          const kpiVisible = Boolean(document.getElementById(kpiId) && !document.getElementById(kpiId).hidden)

          // Fold back cleanly so Screenshot #1 showcases the collapsed higher-layer explanation!
          const collapseBtn = frameEl.querySelector('.egd-entity-frame-collapse-btn')
          if (!collapseBtn) throw new Error('Missing collapse button after expanding restored frame')
          collapseBtn.click()
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

          return {
            expandedCollapsedAttr,
            memoVisible,
            kpiVisible,
            refoldedAttr: frameEl.getAttribute('data-collapsed'),
            refoldedSummary: (frameEl.querySelector('.egd-entity-frame-summary')?.textContent || '').trim(),
          }
        }, FRAME_ID, ARCH_MEMO_ID, ARCH_KPI_ID)

        assert.equal(expandCycle.expandedCollapsedAttr, 'false', 'Clicking restored collapsed frame must expand it cleanly')
        assert.equal(expandCycle.memoVisible, true, 'Expanding restored frame must reveal member memo card')
        assert.equal(expandCycle.kpiVisible, true, 'Expanding restored frame must reveal member KPI card')
        assert.equal(expandCycle.refoldedAttr, 'true', 'Collapse button must cleanly fold restored frame back')
        assert.equal(expandCycle.refoldedSummary, LAYER_DESC)

        // 2. Verify Upgraded Widgets Persistence
        assert.equal(restoredBoardSnap.approvalStatusAttr, 'cancelled', 'Restored approval widget must keep rejected/cancelled status')
        assert.equal(restoredBoardSnap.approvalStatusText, '반려됨', 'Restored approval widget badge must read 반려됨')
        assert.equal(restoredBoardSnap.approvalCancelText, '✕ 반려됨', 'Restored approval widget button must read ✕ 반려됨')
        assert.ok(
          restoredBoardSnap.approvalConsequence.includes(APPROVAL_REJECT_REASON),
          `Restored approval widget MUST retain rejection reason "${APPROVAL_REJECT_REASON}" (got "${restoredBoardSnap.approvalConsequence}")`,
        )
        assert.equal(restoredBoardSnap.approvalSourceCardId, COMPARE_ID, 'Restored approval widget must retain sourceCardId')
        assert.equal(restoredBoardSnap.approvalOverflowPx, 0, 'Restored approval widget must have 0px overflow')

        assert.equal(restoredBoardSnap.barDiverging, 'true', 'Restored diverging chart:bar must keep data-diverging="true"')
        assert.equal(restoredBoardSnap.barZeroLines, 4)
        assert.equal(restoredBoardSnap.barNegFills, 2)
        assert.equal(restoredBoardSnap.barPosFills, 2)
        assert.equal(restoredBoardSnap.barOverflowPx, 0, 'Restored chart:bar must have 0px overflow')

        assert.equal(restoredBoardSnap.compareRows, 2, 'Restored compare:matrix must render both rows')
        assert.ok(restoredBoardSnap.compareText.includes('상위 계층 프레임'))
        assert.ok(restoredBoardSnap.compareText.includes('VPC 제안·대화'))
        assert.equal(restoredBoardSnap.compareOverflowPx, 0, 'Restored compare:matrix must have 0px overflow')

        // 3. Verify Living VPC Power Lease Persistence (HTTP projection + private 0600 registry.json + functional file_read!)
        const vpcAfterRestartRes = await bridgeJsonRequest(bridge2.baseUrl, 'GET', `/v1/vpc/sessions/${encodeURIComponent(VPC_ID)}`)
        assert.equal(vpcAfterRestartRes.status, 200, `GET ${VPC_ID} after restart failed: ${vpcAfterRestartRes.text}`)
        const sess2 = vpcAfterRestartRes.json?.session
        assert.equal(sess2?.vpcId, VPC_ID)
        assert.equal(sess2?.status, 'active')
        assert.deepEqual(sess2?.lease?.allowTools, VPC_ALLOW_TOOLS, 'allowTools must survive cold restart')
        assert.deepEqual(sess2?.lease?.allowBoardIds, [BOARD_ID], 'allowBoardIds must survive cold restart')
        assert.equal(sess2?.lease?.allowPathCount, 1, 'allowPathCount must survive cold restart')
        assert.deepEqual(sess2?.lease?.allowPathLabels, [path.basename(tempFixtureRoot)], 'allowPathLabels must survive cold restart')
        assert.equal(sess2?.lease?.maxBytes, VPC_MAX_BYTES, 'maxBytes must survive cold restart')
        assert.equal(sess2?.lease?.expiresAt, VPC_FUTURE_EXPIRES_AT, 'expiresAt must survive cold restart')

        // Check private 0600 registry.json retains canonical allowPaths & functional file_read succeeds post-restart
        const registryPath = path.join(dataDir, 'vpc', 'registry.json')
        assert.equal(fs.existsSync(registryPath), true, 'dataDir/vpc/registry.json must exist')
        assert.equal(fs.statSync(registryPath).mode & 0o077, 0, 'registry.json must maintain 0600 mode')
        const registryJson = JSON.parse(fs.readFileSync(registryPath, 'utf8'))
        const persistedRec = Array.isArray(registryJson.sessions)
          ? registryJson.sessions.find(s => s.vpcId === VPC_ID)
          : (registryJson.sessions && Object.hasOwn(registryJson.sessions, VPC_ID) ? registryJson.sessions[VPC_ID] : null)
        assert.ok(persistedRec, 'registry.json must contain vpc:w71-persist')
        assert.deepEqual(persistedRec.lease?.allowPaths, [tempFixtureRoot], 'Canonical allowPaths must survive cold restart in registry.json')

        const postRestartFeedCheck = await bridgeJsonRequest(
          bridge2.baseUrl,
          'POST',
          `/v1/vpc/sessions/${encodeURIComponent(VPC_ID)}/feed`,
          {
            tool: 'file_read',
            leaseRevision: sess2.leaseRevision,
            params: { path: fixtureFile },
          },
        )
        assert.equal(postRestartFeedCheck.status, 200, `Post-restart file_read within persisted allowPaths must succeed: ${postRestartFeedCheck.text}`)
        assert.equal(postRestartFeedCheck.json?.ok, true)

        // 4. Verify Ontology Map Card shows Proposal #1's approved fact & active vpc:w71-persist provenance chip
        await firefox2.callChrome((subjectId) => {
          const ontoCard = window.__egdesk.cardRuntime.openOntologyMapCard({
            subjectId,
            selectedConceptId: subjectId,
          })
          if (!ontoCard) throw new Error('Boot #2 openOntologyMapCard returned null')
          ontoCard.style.left = '260px'
          ontoCard.style.top = '128px'
          ontoCard.style.width = '760px'
          ontoCard.style.height = '540px'
          try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        }, approvedConceptId)

        const boot2OntoChip = await waitUntil(async () => {
          return firefox2.callChrome((vpcId, factLabel) => {
            const card = document.querySelector('.egd-ontology-card')
            if (!card) return null
            const anyChip = card.querySelector(`.egd-vpc-provenance-chip[data-vpc-origin-host="${CSS.escape(vpcId)}"][data-vpc-provenance-status="active"]`)
            if (!anyChip) return null
            if (!card.querySelector(`.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip[data-vpc-origin-host="${CSS.escape(vpcId)}"]`)) {
              const entries = Array.from(card.querySelectorAll('.egd-ontology-human-entry'))
              const match = entries.find(el => String(el.textContent || '').includes(factLabel)) || entries[0]
              if (match) match.click()
              return null
            }
            const provChip = card.querySelector(`.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip[data-vpc-origin-host="${CSS.escape(vpcId)}"][data-vpc-provenance-status="active"]`)
            if (!provChip) return null
            return {
              text: (provChip.textContent || '').trim(),
              status: provChip.getAttribute('data-vpc-provenance-status'),
              originHost: provChip.getAttribute('data-vpc-origin-host'),
              cardText: card.textContent || '',
            }
          }, VPC_ID, PROP1_FACT_LABEL)
        }, { timeoutMs: 20000, intervalMs: 150, label: 'Boot #2 Ontology Map renders Proposal #1 fact & active vpc:w71-persist chip' })

        assert.equal(boot2OntoChip.status, 'active')
        assert.equal(boot2OntoChip.originHost, VPC_ID)
        assert.ok(
          boot2OntoChip.cardText.includes(PROP1_CONCEPT_LABEL)
            && (boot2OntoChip.cardText.includes(PROP1_FACT_TEXT) || boot2OntoChip.cardText.includes(PROP1_FACT_LABEL)),
          `Ontology Map must display Proposal #1 concept & approved fact (got "${boot2OntoChip.cardText.slice(0, 300)}")`,
        )

        // Close temporary Ontology card so restored Part III desk & higher-layer frame shine clearly behind Manager in Screenshot #1
        await firefox2.callChrome(async () => {
          const ontoCard = document.querySelector('.egd-ontology-card')
          if (ontoCard) {
            try { window.__egdesk.cardRuntime.closeCard(ontoCard) } catch { ontoCard.remove() }
          }
          await window.__egdesk.state.vpcHost.syncFromBridge()
          await window.__egdesk.state.vpcHost.openManager({ tab: 'receipts' })
        })

        // 5. Verify Audit Receipts tab retained pre-restart receipts in BOTH asc and desc order!
        const receiptsAscUi = await waitUntil(async () => {
          return firefox2.callChrome(() => {
            const rows = Array.from(document.querySelectorAll('.egd-vpc-manager-panel .egd-vpc-receipts-table tbody tr'))
            const orderSel = document.querySelector('.egd-vpc-receipts-order-filter')
            if (!orderSel || rows.length < 4) return null
            const tools = rows.map(tr => tr.querySelectorAll('td')[2]?.textContent?.trim() || '')
            return {
              orderVal: orderSel.value,
              rowCount: rows.length,
              tools,
              firstTool: tools[0],
              lastTool: tools[tools.length - 1],
            }
          })
        }, { timeoutMs: 15000, intervalMs: 120, label: 'Boot #2 Manager Receipts tab populated in asc order' })

        assert.equal(receiptsAscUi.orderVal, 'asc')
        assert.ok(receiptsAscUi.tools.includes('file_read'), `Boot #2 receipts must retain file_read (${JSON.stringify(receiptsAscUi.tools)})`)
        assert.ok(receiptsAscUi.tools.includes('ontology_propose'), `Boot #2 receipts must retain ontology_propose`)
        assert.ok(receiptsAscUi.tools.includes('ontology_propose_approve'), `Boot #2 receipts must retain ontology_propose_approve`)

        // Verify all pre-restart receiptIds survived on Bridge #2 API too
        const receiptsApi2 = await bridgeJsonRequest(bridge2.baseUrl, 'GET', '/v1/vpc/receipts?order=asc&limit=100')
        assert.equal(receiptsApi2.status, 200)
        const postIds = new Set((receiptsApi2.json?.receipts || []).map(r => r.receiptId))
        for (const preId of preRestartReceiptIds) {
          assert.equal(postIds.has(preId), true, `Pre-restart receipt ${preId} must survive cold restart`)
        }

        // Switch receipts order to 'desc' (최신순) -> verify exact reversal of tools list!
        await firefox2.callChrome(() => {
          const orderSel = document.querySelector('.egd-vpc-receipts-order-filter')
          if (!orderSel) throw new Error('Missing .egd-vpc-receipts-order-filter')
          orderSel.value = 'desc'
          orderSel.dispatchEvent(new Event('change', { bubbles: true }))
        })

        const expectedDescTools = [...receiptsAscUi.tools].reverse()
        const receiptsDescUi = await waitUntil(async () => {
          return firefox2.callChrome((expectedTools) => {
            const rows = Array.from(document.querySelectorAll('.egd-vpc-manager-panel .egd-vpc-receipts-table tbody tr'))
            const orderSel = document.querySelector('.egd-vpc-receipts-order-filter')
            if (!orderSel || orderSel.value !== 'desc' || rows.length !== expectedTools.length) return null
            const tools = rows.map(tr => tr.querySelectorAll('td')[2]?.textContent?.trim() || '')
            if (JSON.stringify(tools) !== JSON.stringify(expectedTools)) return null
            return { orderVal: orderSel.value, rowCount: rows.length, tools }
          }, expectedDescTools)
        }, { timeoutMs: 15000, intervalMs: 120, label: 'Boot #2 Manager Receipts tab reversed cleanly under order=desc' })

        assert.deepEqual(receiptsDescUi.tools, expectedDescTools, 'Receipts desc order must be exact reverse of asc order')

        // 6. Switch VPC Manager to 4th tab "온톨로지 제안" -> verify pending badge 1 & Proposal #2 actionable!
        await firefox2.callChrome(() => {
          const propTab = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"]')
          if (!propTab) throw new Error('Missing proposals tab button on Boot #2')
          propTab.click()
        })

        const boot2ProposalsUi = await waitUntil(async () => {
          return firefox2.callChrome((targetPropId) => {
            const panel = document.querySelector('.egd-vpc-manager-panel')
            const propTab = panel?.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"]')
            const badge = propTab?.querySelector('.egd-vpc-tab-badge')
            const card = panel?.querySelector(`.egd-vpc-proposal-card[data-proposal-id="${CSS.escape(targetPropId)}"]`)
            const approveBtn = card?.querySelector('.egd-vpc-proposal-approve-btn')
            const rejectBtn = card?.querySelector('.egd-vpc-proposal-reject-btn')
            if (!panel || !propTab || !badge || !card || !approveBtn || !rejectBtn) return null
            return {
              propTabText: (propTab.textContent || '').trim(),
              badgeText: (badge.textContent || '').trim(),
              cardStatus: card.getAttribute('data-proposal-status'),
              cardText: (card.textContent || '').trim(),
              approveDisabled: Boolean(approveBtn.disabled),
              rejectDisabled: Boolean(rejectBtn.disabled),
              panelOverflowPx: Math.max(0, panel.scrollWidth - panel.clientWidth),
            }
          }, proposal2Id)
        }, { timeoutMs: 15000, intervalMs: 120, label: 'Boot #2 Manager Proposals tab displays badge 1 and actionable Proposal #2' })

        assert.ok(boot2ProposalsUi.propTabText.includes('온톨로지 제안'))
        assert.equal(boot2ProposalsUi.badgeText, '1', 'Persisted pending badge must equal 1 after cold restart')
        assert.equal(boot2ProposalsUi.cardStatus, 'pending')
        assert.ok(boot2ProposalsUi.cardText.includes(PROP2_FACT_LABEL))
        assert.equal(boot2ProposalsUi.approveDisabled, false)
        assert.equal(boot2ProposalsUi.rejectDisabled, false)
        assert.equal(boot2ProposalsUi.panelOverflowPx, 0)

        // 7. Capture Screenshot #1 (1440x900 Light): restored desk, collapsed higher-layer frame, & Manager 4th tab with Proposal #2!
        const png1 = await firefox2.takeChromeScreenshot('w71-01-after-cold-restart-restored-desk-and-proposals-light.png')
        assert.equal(png1.width, 1440, `PNG #1 width must be 1440 (got ${png1.width})`)
        assert.equal(png1.height, 900, `PNG #1 height must be 900 (got ${png1.height})`)
        assert.ok(png1.bytes > 10_240, `PNG #1 must be > 10 KB (got ${png1.bytes} B)`)
        telemetry.screenshots.push({ path: png1.path, width: png1.width, height: png1.height, bytes: png1.bytes })

        telemetry.phaseB = {
          restoredActiveAgendaId: restoredBoardSnap.activeAgendaId,
          frameRestoredCollapsed: restoredBoardSnap.frameCollapsed === 'true',
          layerDescriptionRestored: restoredBoardSnap.frameSummaryText === LAYER_DESC,
          approvalRejectedRestored: restoredBoardSnap.approvalStatusText === '반려됨' && restoredBoardSnap.approvalConsequence.includes(APPROVAL_REJECT_REASON),
          leaseRetained: {
            allowTools: sess2.lease.allowTools,
            allowBoardIds: sess2.lease.allowBoardIds,
            allowPathCount: sess2.lease.allowPathCount,
            maxBytes: sess2.lease.maxBytes,
            expiresAt: sess2.lease.expiresAt,
          },
          receiptsCountAsc: receiptsAscUi.rowCount,
          receiptsReversedDesc: true,
          pendingBadgeAfterRestart: boot2ProposalsUi.badgeText,
        }
      })

      // ======================================================================
      // PHASE C — Live Mid-Flight Bridge Flap & Graceful Recovery
      //           + Screenshot #2 (1280x800 Dark)
      // ======================================================================
      await t.test('Phase C — Live Mid-Flight Bridge Crash/Outage & Graceful Recovery + Dark Screenshot #2', async () => {
        // 1. Close Manager, switch to Dark Mode (1280x800), open vpc:w71-persist Isolated Chat Drawer
        await firefox2.callChrome(() => {
          document.querySelector('.egd-vpc-manager-close')?.click()
        })
        await firefox2.send('WebDriver:SetWindowRect', { width: 1280, height: 800 })

        const darkState = await waitUntil(async () => {
          return firefox2.callChrome(() => {
            try {
              Services.prefs.setIntPref('ui.systemUsesDarkTheme', 1)
              Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0)
              Services.prefs.setStringPref('egdesk.displaySettings.v1', JSON.stringify({ theme: 'dark', motion: 'system' }))
            } catch {}
            try {
              if (window.browsingContext && 'prefersColorSchemeOverride' in window.browsingContext) {
                window.browsingContext.prefersColorSchemeOverride = 'dark'
              }
            } catch {}
            document.documentElement.setAttribute('data-egd-theme', 'dark')
            const themeAttr = document.documentElement.getAttribute('data-egd-theme')
            const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)')?.matches === true
            if (themeAttr !== 'dark' || !prefersDark || Math.abs(window.innerWidth - 1280) > 4 || Math.abs(window.innerHeight - 800) > 4) {
              return null
            }
            return { w: window.innerWidth, h: window.innerHeight, themeAttr, prefersDark }
          })
        }, { timeoutMs: 10000, intervalMs: 100, label: 'Firefox #2 switched to 1280x800 Dark Mode' })
        assert.equal(darkState.themeAttr, 'dark')
        assert.equal(darkState.prefersDark, true)

        // Switch active host to vpc:w71-persist and open VPC Chat Drawer -> verify pre-restart feed-turn survived!
        await firefox2.callChrome(async (vpcId) => {
          await window.__egdesk.state.vpcHost.syncFromBridge()
          const pillBtn = document.querySelector(`#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="${CSS.escape(vpcId)}"]`)
          if (!pillBtn) throw new Error(`Missing rail pill for ${vpcId}`)
          pillBtn.click()
          await new Promise(r => requestAnimationFrame(r))
          const hud = document.getElementById('egd-hud')
          if (!hud || hud.classList.contains('egd-hud-hidden')) {
            const chatBtn = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
            if (!chatBtn) throw new Error('Missing #egd-dock chat button')
            chatBtn.click()
          }
        }, VPC_ID)

        const preFlapChatState = await waitUntil(async () => {
          return firefox2.callChrome((vpcId, expectedThreadId, uuid) => {
            const overlay = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${CSS.escape(vpcId)}"]`)
            if (!overlay) return null
            const msgs = Array.from(overlay.querySelectorAll('.egd-vpc-chat-msg-text')).map(n => n.textContent || '')
            const selectedId = window.__egdesk.state.vpcHost.chatView.getState().selectedThreadId
            if (selectedId !== expectedThreadId || msgs.length < 2 || !msgs.some(t => t.includes(uuid))) return null
            return { selectedId, msgCount: msgs.length, msgs }
          }, VPC_ID, feedThreadId, FIXTURE_UUID)
        }, { timeoutMs: 15000, intervalMs: 120, label: 'Boot #2 VPC Chat Drawer loaded persisted pre-restart feed-turn thread' })

        assert.equal(preFlapChatState.selectedId, feedThreadId)
        assert.equal(preFlapChatState.msgCount, 2)
        assert.ok(preFlapChatState.msgs.some(t => t.includes('[브로커 피드 영수증 ') && t.includes(FIXTURE_UUID) && t.includes('[REDACTED]')))
        assert.equal(preFlapChatState.msgs.some(t => t.includes(FIXTURE_PHONE) || t.includes(FIXTURE_RRN)), false)

        // 2. Simulate Real Bridge Crash / Outage Mid-Session: STOP Bridge #2 while Firefox #2 stays open!
        const br2Pid = bridge2.pid
        await firefox2.callChrome(() => {
          window.__w71Phase = 'bridge-outage'
          window.__w71NetworkLog = []
        })
        const br2Exit = await bridge2.stop()
        bridge2 = null
        assert.notEqual(br2Exit.signalCode, 'SIGKILL', `Bridge #2 must stop cleanly: ${JSON.stringify(br2Exit)}`)
        assert.ok(br2Exit.exitCode !== null || br2Exit.signalCode !== null, `Bridge #2 PID ${br2Pid} must be down`)

        // Confirm Bridge port is genuinely unreachable now
        let outageHealthFailed = false
        try {
          await fetch(`http://127.0.0.1:${bridgePort}/health`)
        } catch {
          outageHealthFailed = true
        }
        assert.equal(outageHealthFailed, true, 'Bridge port MUST be unreachable during deliberate outage window')

        // (a) Click "새로고침" in VPC Chat Drawer during outage -> assert honest Korean offline error notice
        await firefox2.callChrome(() => {
          const refreshBtn = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-refresh-btn')
          if (!refreshBtn) throw new Error('Missing .egd-vpc-chat-refresh-btn')
          refreshBtn.click()
        })

        const outageRefreshUi = await waitUntil(async () => {
          return firefox2.callChrome(() => {
            const empty = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-threads-list .egd-vpc-chat-empty')
            const txt = (empty?.textContent || '').trim()
            if (!txt || txt.includes('기록된 대화가 없습니다')) return null
            return {
              threadsNotice: txt,
              refreshDisabled: Boolean(document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-refresh-btn')?.disabled),
            }
          })
        }, { timeoutMs: 12000, intervalMs: 100, label: 'VPC Chat Drawer displays honest Korean error notice on refresh during Bridge outage' })

        assert.ok(
          /[가-힣]/.test(outageRefreshUi.threadsNotice) && outageRefreshUi.threadsNotice.length >= 6,
          `Outage refresh notice must be non-empty Korean text (got "${outageRefreshUi.threadsNotice}")`,
        )
        assert.equal(outageRefreshUi.refreshDisabled, false, 'Refresh button must not stay disabled after failed refresh')

        // (b) Attempt message send during outage -> assert honest Korean error notice, preserved draft, and ZERO stuck disabled buttons!
        const OUTAGE_MSG = '브리지 중단 중 전송 테스트 메시지'
        await firefox2.callChrome((msg) => {
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay')
          const input = overlay?.querySelector('.egd-vpc-chat-input')
          const sendBtn = overlay?.querySelector('.egd-vpc-chat-send-btn')
          if (!input || !sendBtn) throw new Error('Missing VPC chat input or sendBtn during outage')
          input.focus()
          input.value = msg
          input.dispatchEvent(new Event('input', { bubbles: true }))
          sendBtn.click()
        }, OUTAGE_MSG)

        const outageSendUi = await waitUntil(async () => {
          return firefox2.callChrome(() => {
            const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay')
            const helper = overlay?.querySelector('.egd-vpc-chat-composer-helper')
            const sendBtn = overlay?.querySelector('.egd-vpc-chat-send-btn')
            const feedBtn = overlay?.querySelector('.egd-vpc-feed-turn-btn')
            const input = overlay?.querySelector('.egd-vpc-chat-input')
            if (helper?.getAttribute('data-vpc-send-error') !== 'true') return null
            if (overlay?._chatSubmitInFlight) return null
            return {
              helperText: (helper.textContent || '').trim(),
              sendBtnDisabled: Boolean(sendBtn?.disabled),
              feedBtnDisabled: Boolean(feedBtn?.disabled),
              inputValue: input?.value || '',
            }
          })
        }, { timeoutMs: 12000, intervalMs: 100, label: 'Outage message send settles with Korean error notice and re-enabled buttons' })

        assert.ok(
          /[가-힣]/.test(outageSendUi.helperText) && outageSendUi.helperText.length >= 6,
          `Outage send error must be honest non-empty Korean notice (got "${outageSendUi.helperText}")`,
        )
        assert.equal(outageSendUi.sendBtnDisabled, false, 'Send button MUST NOT be stuck disabled after outage failure')
        assert.equal(outageSendUi.feedBtnDisabled, false, 'Feed-turn button MUST NOT be stuck disabled after outage failure')
        assert.equal(outageSendUi.inputValue, OUTAGE_MSG, 'Unsent message text must be preserved in composer after outage failure')

        // (c) Attempt feed-turn during outage -> assert honest Korean error notice & ZERO stuck disabled buttons!
        await firefox2.callChrome((targetPath) => {
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay')
          const toolSel = overlay?.querySelector('.egd-vpc-feed-turn-tool')
          const targetInput = overlay?.querySelector('.egd-vpc-feed-turn-target')
          const feedBtn = overlay?.querySelector('.egd-vpc-feed-turn-btn')
          const helper = overlay?.querySelector('.egd-vpc-chat-composer-helper')
          if (!toolSel || !targetInput || !feedBtn) throw new Error('Missing feed-turn controls during outage')
          helper?.removeAttribute('data-vpc-send-error')
          toolSel.value = 'file_read'
          toolSel.dispatchEvent(new Event('change', { bubbles: true }))
          targetInput.value = targetPath
          targetInput.dispatchEvent(new Event('input', { bubbles: true }))
          feedBtn.click()
        }, fixtureFile)

        const outageFeedUi = await waitUntil(async () => {
          return firefox2.callChrome(() => {
            const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay')
            const helper = overlay?.querySelector('.egd-vpc-chat-composer-helper')
            const sendBtn = overlay?.querySelector('.egd-vpc-chat-send-btn')
            const feedBtn = overlay?.querySelector('.egd-vpc-feed-turn-btn')
            if (helper?.getAttribute('data-vpc-send-error') !== 'true') return null
            if (overlay?._chatSubmitInFlight) return null
            return {
              helperText: (helper.textContent || '').trim(),
              sendBtnDisabled: Boolean(sendBtn?.disabled),
              feedBtnDisabled: Boolean(feedBtn?.disabled),
            }
          })
        }, { timeoutMs: 12000, intervalMs: 100, label: 'Outage feed-turn settles with Korean error notice and re-enabled buttons' })

        assert.ok(/[가-힣]/.test(outageFeedUi.helperText), `Outage feed-turn error must be Korean (got "${outageFeedUi.helperText}")`)
        assert.equal(outageFeedUi.sendBtnDisabled, false, 'Send button MUST NOT be stuck disabled after outage feed-turn')
        assert.equal(outageFeedUi.feedBtnDisabled, false, 'Feed-turn button MUST NOT be stuck disabled after outage feed-turn')

        // (d) Open Manager -> Proposals tab refresh during outage -> assert honest Korean offline/error notice & zero stuck buttons!
        await firefox2.callChrome(async () => {
          await window.__egdesk.state.vpcHost.openManager({ tab: 'proposals' })
        })

        const outageManagerUi = await waitUntil(async () => {
          return firefox2.callChrome(() => {
            const panel = document.querySelector('.egd-vpc-manager-panel')
            if (!panel) return null
            const emptyErr = panel.querySelector('.egd-vpc-manager-empty-error')
            const statusEl = panel.querySelector('.egd-vpc-manager-status')
            const refreshBtn = Array.from(panel.querySelectorAll('.egd-vpc-btn')).find(b => (b.textContent || '').trim() === '제안 새로고침')
            const emptyTxt = (emptyErr?.textContent || '').trim()
            const statusTxt = (statusEl?.textContent || '').trim()
            if (!emptyTxt && !statusTxt) return null
            return {
              emptyErrText: emptyTxt,
              statusText: statusTxt,
              refreshBtnDisabled: Boolean(refreshBtn?.disabled),
              closeBtnDisabled: Boolean(panel.querySelector('.egd-vpc-manager-close')?.disabled),
            }
          })
        }, { timeoutMs: 12000, intervalMs: 100, label: 'Manager Proposals tab displays honest Korean error notice during Bridge outage' })

        assert.ok(
          /[가-힣]/.test(outageManagerUi.emptyErrText || outageManagerUi.statusText),
          `Manager outage error notice must be non-empty Korean text (${JSON.stringify(outageManagerUi)})`,
        )
        assert.equal(outageManagerUi.refreshBtnDisabled, false, 'Manager Proposals refresh button must remain clickable during outage')
        assert.equal(outageManagerUi.closeBtnDisabled, false, 'Manager close button must remain clickable during outage')

        // Assert ZERO uncaught JS errors occurred during the deliberate outage!
        const outageErrors = await collectFirefoxErrors(firefox2)
        assert.deepEqual(
          outageErrors.uncaught,
          [],
          `Outage window MUST produce 0 uncaught JS errors / unhandledrejections (got ${JSON.stringify(outageErrors.uncaught)})`,
        )

        // 3. Simulate Bridge Recovery: Start Isolated Bridge #3 on the EXACT SAME bridgePort + dataDir!
        bridge3 = await spawnIsolatedBridge({
          dataDir,
          bridgePort,
          appServerPort,
          firefoxProfile: profile,
          childTmpDir,
        })
        spawnedBridgeProcs.push(bridge3.child)
        telemetry.pids.bridge3 = bridge3.pid
        assert.notEqual(bridge3.pid, br2Pid, 'Bridge #3 must be a brand-new recovered OS process')
        assert.equal(bridge3.health?.ok, true)
        assert.equal(bridge3.health?.vpc?.ready, true)

        await firefox2.callChrome(() => {
          window.__w71Phase = 'bridge-recovered'
          window.__w71NetworkLog = []
        })

        // (a) Click "제안 새로고침" in Manager Proposals tab -> verify Proposal #2 reloads with badge 1 -> approve Proposal #2 -> badge drops 1 -> 0!
        await firefox2.callChrome(() => {
          const refreshBtn = Array.from(document.querySelectorAll('.egd-vpc-manager-panel .egd-vpc-btn'))
            .find(b => (b.textContent || '').trim() === '제안 새로고침')
          if (!refreshBtn) throw new Error('Missing 제안 새로고침 button after Bridge recovery')
          refreshBtn.click()
        })

        const recoveredProposalCard = await waitUntil(async () => {
          return firefox2.callChrome((targetPropId) => {
            const card = document.querySelector(`.egd-vpc-manager-panel .egd-vpc-proposal-card[data-proposal-id="${CSS.escape(targetPropId)}"]`)
            const badge = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"] .egd-vpc-tab-badge')
            if (!card || !badge || badge.textContent.trim() !== '1') return null
            return {
              badgeText: badge.textContent.trim(),
              approveBtnPresent: Boolean(card.querySelector('.egd-vpc-proposal-approve-btn')),
            }
          }, proposal2Id)
        }, { timeoutMs: 15000, intervalMs: 120, label: 'Manager Proposals tab recovered Proposal #2 with badge 1 after Bridge #3 restart' })

        assert.equal(recoveredProposalCard.badgeText, '1')
        assert.equal(recoveredProposalCard.approveBtnPresent, true)

        // Click Approve on Proposal #2 post-recovery -> assert HTTP 200 and pending badge drops 1 -> 0!
        await firefox2.callChrome((targetPropId) => {
          window.__w71NetworkLog = []
          const card = document.querySelector(`.egd-vpc-proposal-card[data-proposal-id="${CSS.escape(targetPropId)}"]`)
          const approveBtn = card?.querySelector('.egd-vpc-proposal-approve-btn')
          if (!approveBtn) throw new Error(`Missing approve button on ${targetPropId}`)
          approveBtn.click()
        }, proposal2Id)

        const afterApprove2Ui = await waitUntil(async () => {
          return firefox2.callChrome((targetPropId) => {
            const approveReq = (window.__w71NetworkLog || []).find(
              e => e.method === 'POST' && e.url.includes(`/v1/vpc/proposals/${encodeURIComponent(targetPropId)}/approve`),
            )
            const cards = document.querySelectorAll('.egd-vpc-proposal-card')
            const badge = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"] .egd-vpc-tab-badge')
            if (!approveReq || cards.length !== 0 || badge !== null) return null
            return {
              approveStatus: approveReq.status,
              remainingPendingCards: cards.length,
              badgePresent: badge !== null,
            }
          }, proposal2Id)
        }, { timeoutMs: 15000, intervalMs: 120, label: 'Post-recovery Proposal #2 approved with HTTP 200 and badge dropped 1 -> 0' })

        assert.equal(afterApprove2Ui.approveStatus, 200)
        assert.equal(afterApprove2Ui.remainingPendingCards, 0)
        assert.equal(afterApprove2Ui.badgePresent, false, 'Pending badge must clear (1 -> 0) after approving Proposal #2')

        // Confirm Proposal #2 fact actually committed into Owner Ontology on Bridge #3!
        const graph3Res = await bridgeJsonRequest(bridge3.baseUrl, 'GET', '/ontology/graph', undefined, ontologyHeaders)
        assert.equal(graph3Res.status, 200)
        assert.ok(
          (graph3Res.json?.nodes || []).some(n => String(n?.value || n?.body || n?.label || '').includes(PROP2_FACT_TEXT)),
          'Approved Proposal #2 fact must be persisted in Owner Ontology after Bridge #3 recovery',
        )

        // Close Manager -> Click "새로고침" in VPC Chat Drawer -> wait for fresh GET /threads & /history 200!
        await firefox2.callChrome(() => {
          document.querySelector('.egd-vpc-manager-close')?.click()
          const targetInput = document.querySelector('#egd-hud-vpc-body .egd-vpc-feed-turn-target')
          if (targetInput) {
            targetInput.value = ''
            targetInput.dispatchEvent(new Event('input', { bubbles: true }))
          }
          window.__w71NetworkLog = []
          const refreshBtn = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-refresh-btn')
          if (!refreshBtn) throw new Error('Missing VPC Chat Drawer refresh button after Bridge recovery')
          refreshBtn.click()
        })

        const recoveredChatReload = await waitUntil(async () => {
          return firefox2.callChrome(async (expectedThreadId, uuid) => {
            const net = window.__w71NetworkLog || []
            const hasThreads200 = net.some(e => e.method === 'GET' && e.url.includes('/threads') && !e.url.includes('/history') && e.status === 200)
            const hasHistory200 = net.some(e => e.method === 'GET' && e.url.includes('/history') && e.status === 200)
            if (!hasThreads200 || !hasHistory200) return null
            await new Promise(r => requestAnimationFrame(r))
            const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay')
            const threadItems = Array.from(overlay?.querySelectorAll('.egd-vpc-chat-thread-item') || [])
            const msgs = Array.from(overlay?.querySelectorAll('.egd-vpc-chat-msg-text') || []).map(n => n.textContent || '')
            const helper = overlay?.querySelector('.egd-vpc-chat-composer-helper')
            if (threadItems.length < 1 || msgs.length < 2) return null
            if (!msgs.some(t => t.includes(uuid))) return null
            return {
              threadIds: threadItems.map(el => el.getAttribute('data-thread-id')),
              selectedThreadId: window.__egdesk.state.vpcHost.chatView.getState().selectedThreadId,
              msgCount: msgs.length,
              helperSendErrorAttr: helper?.getAttribute('data-vpc-send-error') || null,
            }
          }, feedThreadId, FIXTURE_UUID)
        }, { timeoutMs: 15000, intervalMs: 120, label: 'VPC Chat Drawer reloaded persisted pre-restart thread & messages after Bridge #3 recovery' })

        assert.ok(recoveredChatReload.threadIds.includes(feedThreadId))
        assert.equal(recoveredChatReload.selectedThreadId, feedThreadId)
        assert.equal(recoveredChatReload.msgCount, 2)
        assert.equal(recoveredChatReload.helperSendErrorAttr, null, 'Send error state must clear cleanly after recovery refresh')

        // (b) Send a new post-recovery message in VPC Chat Drawer -> assert HTTP 201 & both messages visible!
        const POST_RECOVERY_MSG = '브리지 장애 복구 완료 후 정상 전송 확인 (Wave 71)'
        await firefox2.callChrome((msg) => {
          window.__w71NetworkLog = []
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay')
          const input = overlay?.querySelector('.egd-vpc-chat-input')
          const sendBtn = overlay?.querySelector('.egd-vpc-chat-send-btn')
          if (!input || !sendBtn) throw new Error('Missing composer controls post-recovery')
          input.focus()
          input.value = msg
          input.dispatchEvent(new Event('input', { bubbles: true }))
          sendBtn.click()
        }, POST_RECOVERY_MSG)

        const postRecoveryChatUi = await waitUntil(async () => {
          return firefox2.callChrome((postMsg, uuid) => {
            const postReq = (window.__w71NetworkLog || []).find(
              e => e.method === 'POST' && e.url.includes('/chat/messages'),
            )
            const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay')
            const msgs = Array.from(overlay?.querySelectorAll('.egd-vpc-chat-msg-text') || []).map(n => n.textContent || '')
            if (!postReq || msgs.length < 3 || !msgs.some(t => t.includes(postMsg)) || !msgs.some(t => t.includes(uuid))) {
              return null
            }
            return {
              postStatus: postReq.status,
              msgCount: msgs.length,
              msgs,
              sendBtnDisabled: Boolean(overlay?.querySelector('.egd-vpc-chat-send-btn')?.disabled),
              feedBtnDisabled: Boolean(overlay?.querySelector('.egd-vpc-feed-turn-btn')?.disabled),
            }
          }, POST_RECOVERY_MSG, FIXTURE_UUID)
        }, { timeoutMs: 15000, intervalMs: 120, label: 'Post-recovery message sent (HTTP 201) and rendered alongside pre-restart feed-turn message' })

        assert.equal(postRecoveryChatUi.postStatus, 201, `Post-recovery message POST must return HTTP 201 (got ${postRecoveryChatUi.postStatus})`)
        assert.equal(postRecoveryChatUi.msgCount, 3)
        assert.ok(postRecoveryChatUi.msgs.some(t => t.includes('[브로커 피드 영수증 ') && t.includes(FIXTURE_UUID) && t.includes('[REDACTED]')))
        assert.ok(postRecoveryChatUi.msgs.some(t => t.includes(POST_RECOVERY_MSG)))
        assert.equal(postRecoveryChatUi.sendBtnDisabled, false)
        assert.equal(postRecoveryChatUi.feedBtnDisabled, false)

        // Verify Owner Chat DB STILL has 0 mutations after full 3-Bridge / 2-Firefox lifecycle!
        await assertOwnerDbZeroMutations(bridge3.baseUrl, 'Post-Bridge-flap recovery (Phase C complete)', { requireByteIdenticalFile: false })

        // Arrange clean 1280x800 Dark camera framing the restored board left of #egd-hud with 0px² overlap!
        const darkShotLayout = await waitUntil(async () => {
          return firefox2.callChrome((cardIds, frameId) => {
            const hud = document.getElementById('egd-hud')
            if (!hud || hud.classList.contains('egd-hud-hidden')) return null
            const hudRect = hud.getBoundingClientRect()
            if (hudRect.width < 240 || hudRect.right > window.innerWidth + 2) return null

            // Fit board cards + collapsed frame cleanly into left canvas region (84 .. hudRect.left - 24)
            const boxes = []
            for (const id of cardIds) {
              const el = document.getElementById(id)
              if (!el || el.hidden) continue
              boxes.push({
                x: Number.parseFloat(el.style.left) || 0,
                y: (Number.parseFloat(el.style.top) || 0) - 34,
                width: Number.parseFloat(el.style.width) || el.offsetWidth || 300,
                height: (Number.parseFloat(el.style.height) || el.offsetHeight || 200) + 34,
              })
            }
            const frame = window.__egdesk.state.entityFrames?.getFrame?.(frameId)
            if (frame?.bounds) {
              const fw = frame.collapsed && frame.collapsedSize ? frame.collapsedSize.width : frame.bounds.width
              const fh = frame.collapsed && frame.collapsedSize ? frame.collapsedSize.height : frame.bounds.height
              boxes.push({ x: frame.bounds.x, y: frame.bounds.y, width: fw, height: fh })
            }
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
            for (const b of boxes) {
              minX = Math.min(minX, b.x)
              minY = Math.min(minY, b.y)
              maxX = Math.max(maxX, b.x + b.width)
              maxY = Math.max(maxY, b.y + b.height)
            }
            const padLeft = 112
            const padRight = Math.max(24, Math.round(window.innerWidth - hudRect.left + 20))
            const padTop = 96
            const padBottom = 88
            const availW = Math.max(260, window.innerWidth - padLeft - padRight)
            const availH = Math.max(260, window.innerHeight - padTop - padBottom)
            const contentW = Math.max(1, maxX - minX)
            const contentH = Math.max(1, maxY - minY)
            const zoom = Math.max(0.42, Math.min(0.72, Math.min(availW / contentW, availH / contentH)))
            const panX = Math.round(padLeft + (availW - contentW * zoom) / 2 - minX * zoom)
            const panY = Math.round(padTop + (availH - contentH * zoom) / 2 - minY * zoom)
            window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: panX, y: panY }, zoom }, { immediate: true })
            try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
            try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}

            // Scroll messages container to bottom so both pre-restart feed-turn reply & post-recovery message are visible
            const msgBox = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-messages')
            if (msgBox) msgBox.scrollTop = msgBox.scrollHeight

            return {
              hudRect: { left: hudRect.left, top: hudRect.top, right: hudRect.right, bottom: hudRect.bottom, width: hudRect.width, height: hudRect.height },
              zoom,
              visibleCardCount: boxes.length,
            }
          }, [APPROVAL_ID, BAR_ID, COMPARE_ID], FRAME_ID)
        }, { timeoutMs: 10000, intervalMs: 100, label: 'Dark mode 1280x800 layout settled cleanly for Screenshot #2' })

        assert.ok(darkShotLayout.hudRect.width >= 240)

        // Capture Screenshot #2 (1280x800 Dark): recovered VPC Chat Drawer with both pre-restart feed-turn & post-recovery messages!
        const png2 = await firefox2.takeChromeScreenshot('w71-02-after-bridge-flap-recovery-and-chat-history-dark.png')
        assert.equal(png2.width, 1280, `PNG #2 width must be 1280 (got ${png2.width})`)
        assert.equal(png2.height, 800, `PNG #2 height must be 800 (got ${png2.height})`)
        assert.ok(png2.bytes > 10_240, `PNG #2 must be > 10 KB (got ${png2.bytes} B)`)
        telemetry.screenshots.push({ path: png2.path, width: png2.width, height: png2.height, bytes: png2.bytes })

        // 4. Strict Error Audit across entire Boot #2 (restored + outage + recovered)
        const ff2Errors = await collectFirefoxErrors(firefox2)
        const filteredOutageNetworkErrors = ff2Errors.consoleScript.filter(isIntentionalOutageNetworkError)
        const unexpectedConsoleErrors = ff2Errors.consoleScript.filter(e => !isIntentionalOutageNetworkError(e))

        telemetry.errors.boot2Uncaught = ff2Errors.uncaught.length
        telemetry.errors.boot2UnexpectedConsoleScript = unexpectedConsoleErrors.length
        telemetry.errors.boot2FilteredOutageNetworkErrors = filteredOutageNetworkErrors

        assert.deepEqual(
          ff2Errors.uncaught,
          [],
          `Boot #2 Firefox MUST have 0 uncaught JS errors / unhandledrejections across restart + outage + recovery: ${JSON.stringify(ff2Errors.uncaught)}`,
        )
        assert.deepEqual(
          unexpectedConsoleErrors,
          [],
          `Boot #2 Firefox MUST have 0 unexpected console script errors (excluding intentional outage connection-refused): ${JSON.stringify(unexpectedConsoleErrors)}`,
        )

        telemetry.phaseC = {
          bridge2Exit: br2Exit,
          outageRefreshNotice: outageRefreshUi.threadsNotice,
          outageSendNotice: outageSendUi.helperText,
          outageFeedNotice: outageFeedUi.helperText,
          outageManagerNotice: outageManagerUi.emptyErrText || outageManagerUi.statusText,
          postRecoveryApproveStatus: afterApprove2Ui.approveStatus,
          postRecoveryPendingBadgeCleared: afterApprove2Ui.badgePresent === false,
          postRecoveryChatPostStatus: postRecoveryChatUi.postStatus,
          postRecoveryMessageCount: postRecoveryChatUi.msgCount,
        }
      })

      console.log('[wave71-e2e] PASS telemetry:', JSON.stringify(telemetry))
    } finally {
      await teardown()
    }
  },
)
