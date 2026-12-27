/**
 * egdesk-live-wave67-vpc-proposals-archive130-and-feed-turn-e2e.test.mjs
 *
 * Wave 67A — TRUE REAL 2-PROCESS HEADLESS GECKO FIREFOX + REAL ISOLATED BRIDGE E2E
 * CERTIFICATION FOR PART III LIVING VPC CAPABILITIES:
 *   Real Headless Firefox (`browser.xhtml`, full overlay `eg-desk-surface.uc.js`
 *   + `eg-desk-surface.uc.css` + `overlay/resources/*.sys.mjs` + `surface/EGDeskSurfaceOntology.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/vpc/*` + `/ontology/graph` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_DESK_TOOLS=1`, `EGDESK_VPC=1`)
 *
 * End-to-End Real-Firefox Scenarios:
 *   1. Active Unpurged VPC Without Chat DB -> Proposal Queue -> Owner Approve & Reject
 *      + Grounded Broker Feed-Turn Q&A (`1440x900` Light):
 *      - Create `vpc:p3-dev` (`allowTools: ['file_read', 'board_read', 'ontology_read', 'ontology_propose']`,
 *        `allowPaths: [tempFixtureRoot]`, `allowOntologyScopes: ['project']`) with a real fixture file
 *        containing RFC-4122 UUID (`msg-13579024-2468-4123-8ab1-90c456d1234e`), leading-dot float
 *        (`.01012345678`), and real Korean PII (`010-1234-5678`, `900101-1234567`).
 *      - Before any chat message (`vpc-p3-dev.sqlite` does NOT exist yet), submit 2 queued ontology
 *        proposals via `POST /v1/vpc/sessions/vpc%3Ap3-dev/ontology/propose` (`reviewMode: 'queue'`).
 *      - Open `.egd-vpc-manager-panel` -> verify 4th tab `"온톨로지 제안"` shows pending badge `2`
 *        -> click tab -> verify 2 `.egd-vpc-proposal-card` items render with 0px horizontal overflow.
 *      - Approve Proposal #1 via `.egd-vpc-proposal-approve-btn` -> assert HTTP 200, fact commits to
 *        live `GET /ontology/graph`, AND crucially `vpcSources['vpc:p3-dev'].status === 'active'`
 *        (NOT falsely `'purged'` even though `vpc-p3-dev.sqlite` still does not exist) and `notice === null`.
 *      - Reject Proposal #2 with Korean reason `'근거 부족으로 반려'` -> assert HTTP 200, `status: 'rejected'`,
 *        Owner Ontology does NOT contain Proposal #2, and pending badge clears (0).
 *      - Open real Ontology Map card on approved concept (showing active `vpc:p3-dev` provenance chip)
 *        + switch to `vpc:p3-dev` -> open isolated VPC Chat Drawer -> use `.egd-vpc-feed-turn-bar`
 *        (`file_read`, fixture path, Korean prompt) -> assert grounded `[브로커 피드 영수증 ...]` reply
 *        renders inside `.egd-vpc-chat-messages` with UUID & leading-dot float INTACT, Korean PII
 *        `[REDACTED]`, AND 0B Owner chat DB mutation.
 *      - Capture `w67-01-vpc-proposals-and-feed-turn-light.png` (`1440x900` Light).
 *
 *   2. Real 130-Thread Archive Pagination/Search + Newest-First Receipts Summary/Filters
 *      + Lease Editor (`board_read` preservation) & Clone + Live Purge Broadcast (`1280x800` Dark):
 *      - Switch real Firefox to `1280x800` Dark Mode (`data-egd-theme="dark"` + `prefers-color-scheme: dark`).
 *      - Create `vpc:p3-archive-130` seeded with 130 real isolated SQLite threads (including thread #128
 *        titled `'분기 아키텍처 핵심 결정 #128'` with 3 real messages and inflated streaming `last_seq > 3`)
 *        -> archive it (`POST .../archive`).
 *      - Switch to `vpc:p3-archive-130` in real Firefox -> assert initial page loads 100 threads
 *        (`격리된 대화 목록 (130/130)`), `.egd-vpc-chat-load-more-btn` visible (`hidden === false`),
 *        and metadata displays accurate `N메시지` (not inflated seq).
 *      - Click `.egd-vpc-chat-load-more-btn` -> assert all 130 threads load and button hides (`hidden === true`).
 *      - Search `'분기 아키텍처'` via `.egd-vpc-chat-search-input` + Enter -> assert `(1/130)` narrowed to
 *        thread #128, click it -> assert all 3 Korean messages render cleanly.
 *      - Open VPC Manager -> `"감사 영수증"` tab -> assert `.egd-vpc-receipts-summary` shows non-zero
 *        allowed/redacted counts & total bytes (including `ontology_propose_approve`,
 *        `ontology_propose_reject`, and `file_read`).
 *      - Trigger deliberate outside-lease `file_read` denial -> refresh Receipts -> switch
 *        `.egd-vpc-receipts-order-filter` to `'desc'` (최신순) -> verify newest denied row at row 0
 *        with symbolic `[outside-lease]` target (0 host path leak) and plain-Korean `.egd-vpc-receipt-hint`.
 *      - Capture `w67-02-vpc-archive130-and-receipts-dark.png` (`1280x800` Dark).
 *      - Filter by `.egd-vpc-receipts-outcome-filter` = `'false'` (차단 / denied) -> verify ONLY denied rows appear.
 *      - Verify Lease Editor preserves `board_read` when saving + `"복제"` clone button pre-fills `+ 새 가상 PC` tab.
 *      - Finally, purge `vpc:p3-dev` from Manager -> assert `egd-vpc-session-purged` fires, open Ontology Map
 *        card auto-refreshes (without manual reload!) to `.egd-vpc-purged-notice` (`'출처 가상 PC 기록이 정리됨'`),
 *        strict 0 Gecko uncaught/console errors, and 0 leaked TMPDIR entries.
 *
 * Strict Isolation Guardrails:
 *   - NEVER touches live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or `~/Library/Application Support/eg-desk/`.
 *   - Dynamic free loopback ports only; private `0700` temp profile + `dataDir` under `TMPDIR`.
 *   - Guaranteed teardown of all child processes & temp dirs verified in `t.after` / `finally`.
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

import { openChatStore } from '../helper/egdesk-chat-store.mjs'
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave67-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave67-vpc-') {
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

function inspectSqliteThreadMessageCounts(dbPath) {
  if (!fs.existsSync(dbPath)) {
    return { exists: false, bytes: 0, sha256: null, threadCount: 0, messageCount: 0 }
  }
  const digest = sha256FileIfExists(dbPath)
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true })
  try {
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name),
    )
    const threadCount = tables.has('threads')
      ? Number(db.prepare('SELECT COUNT(*) AS c FROM "threads"').get()?.c || 0)
      : 0
    const messageCount = tables.has('messages')
      ? Number(db.prepare('SELECT COUNT(*) AS c FROM "messages"').get()?.c || 0)
      : 0
    return {
      exists: true,
      bytes: digest?.bytes ?? 0,
      sha256: digest?.sha256 ?? null,
      threadCount,
      messageCount,
    }
  } finally {
    try { db.close() } catch {}
  }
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave67-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave67-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = '1'
  env.EGDESK_VPC = '1'
  env.EGDESK_DECISION_PROVIDER = 'gemini'
  if (firefoxProfile) {
    env.EGDESK_FIREFOX_PROFILE = firefoxProfile
  }
  if (childTmpDir) {
    env.TMPDIR = childTmpDir
  }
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
  win.__w67UncaughtErrors = [];
  win.__w67ConsoleScriptErrors = [];
  win.addEventListener('error', (ev) => {
    try {
      win.__w67UncaughtErrors.push({
        type: 'error',
        message: String(ev?.message || ev?.error || 'unknown'),
        filename: String(ev?.filename || ''),
        lineno: Number(ev?.lineno || 0),
      });
    } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try {
      win.__w67UncaughtErrors.push({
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
          win.__w67ConsoleScriptErrors.push({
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
    'fs.sys.mjs': '// isolated wave67 test loader stub\n',
    'module_loader.mjs': '// isolated wave67 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave67 test loader stub\n',
    'utils.sys.mjs': '// isolated wave67 test loader stub\n',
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

async function launchRealOverlayFirefox({ profile, childTmpDir, width = 1440, height = 900, timeoutMs = 45000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 67A E2E')

  const env = { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }
  for (const key of Object.keys(env)) {
    if (/^(?:GEMINI|GOOGLE|OPENAI|ANTHROPIC)_.*(?:KEY|TOKEN)$/i.test(key)) {
      delete env[key]
    }
  }
  if (childTmpDir) {
    env.TMPDIR = childTmpDir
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

// ============================================================================
// 3. Real 130-Thread Isolated SQLite Seeder (Accurate Deduplicated messageCount)
// ============================================================================

function seedReal130ArchiveSqlite(tempRoot, targetVpcDbPath) {
  const seedDir = path.join(tempRoot, 'seed-archive-130')
  fs.mkdirSync(seedDir, { recursive: true, mode: 0o700 })
  const seedScope = 'wave67-archive-130'
  const store = openChatStore({ dataDir: seedDir, ownerScope: seedScope })
  const seedDbPath = path.join(seedDir, `chat-${createHash('sha256').update(seedScope).digest('hex')}.sqlite`)

  const baseTs = Date.parse('2026-12-01T00:00:00.000Z')
  try {
    for (let i = 1; i <= 130; i += 1) {
      const idx = String(i).padStart(3, '0')
      const tid = `thr-p3-arch-${idx}`
      const isSpecial128 = i === 128
      const title = isSpecial128
        ? '분기 아키텍처 핵심 결정 #128'
        : `Part III 보관 이력 스레드 #${idx}`
      const ts = baseTs + i * 60_000
      store.createConversation({ clientThreadId: tid, title, createdAt: ts })

      // Message 1 (user)
      store.acceptRequest({
        clientThreadId: tid,
        requestId: `req-p3-${idx}-1`,
        fingerprint: `fp-p3-${idx}-1`,
        ts: ts + 100,
        localMessageId: `lm-p3-${idx}-1`,
        message: {
          role: 'user',
          text: isSpecial128
            ? '분기 아키텍처 전환 시 리소스 브로커 격리 기준과 제안 큐 정책을 정리해 주세요.'
            : `보관 스레드 #${idx} 격리 검증 질의`,
        },
      })

      if (isSpecial128) {
        // Message 2 (assistant): stream 4 incremental deltas under the SAME localMessageId
        // to inflate thread.last_seq while keeping deduplicated messageCount === 3!
        for (let delta = 1; delta <= 4; delta += 1) {
          store.appendMessage({
            clientThreadId: tid,
            eventKey: `evt-p3-128-2-delta-${delta}`,
            ts: ts + 200 + delta * 10,
            localMessageId: 'lm-p3-128-2',
            localRunId: 'lr-p3-128',
            requestId: 'req-p3-128-1',
            message: {
              role: 'assistant',
              text: delta < 4
                ? `분기 아키텍처 초안 작성 중 (${delta}/4)...`
                : '핵심 결정 1: 모든 가상 PC 온톨로지 반영은 제안 큐 검토(승인/반려)와 감사 영수증을 거칩니다.',
              status: delta < 4 ? 'streaming' : 'complete',
            },
          })
        }
        // Message 3 (assistant): final architectural confirmation + native binding (must NOT double count!)
        store.appendMessage({
          clientThreadId: tid,
          eventKey: 'evt-p3-128-3-final',
          ts: ts + 400,
          localMessageId: 'lm-p3-128-3',
          localRunId: 'lr-p3-128',
          requestId: 'req-p3-128-1',
          message: {
            role: 'assistant',
            text: '핵심 결정 2: 130개 이상 보관 대화도 페이지네이션과 검색으로 오너 DB 무오염 상태에서 열람합니다.',
            status: 'complete',
          },
        })
        store.bindNative({
          clientThreadId: tid,
          conversationId: 'native-p3-128',
          engineId: 'codex',
          localMessageId: 'lm-p3-128-3',
          messageId: 'native-msg-p3-128-3',
        })
      } else {
        // Message 2 (assistant) for standard archive threads (plus 2 streaming deltas so last_seq > 2)
        for (let delta = 1; delta <= 2; delta += 1) {
          store.appendMessage({
            clientThreadId: tid,
            eventKey: `evt-p3-${idx}-2-d${delta}`,
            ts: ts + 200 + delta * 10,
            localMessageId: `lm-p3-${idx}-2`,
            localRunId: `lr-p3-${idx}`,
            requestId: `req-p3-${idx}-1`,
            message: {
              role: 'assistant',
              text: `보관 스레드 #${idx} 읽기 전용 검증 응답 완료`,
              status: delta === 2 ? 'complete' : 'streaming',
            },
          })
        }
      }
    }
  } finally {
    store.close()
  }

  fs.mkdirSync(path.dirname(targetVpcDbPath), { recursive: true, mode: 0o700 })
  fs.copyFileSync(seedDbPath, targetVpcDbPath)
  fs.chmodSync(targetVpcDbPath, 0o600)
}

// ============================================================================
// 4. Wave 67A Real Headless Firefox + Real Isolated Bridge Part III E2E
// ============================================================================

test(
  'Wave 67A: Real Headless Gecko Firefox + Isolated Bridge — Proposal Queue, Unpurged No-DB Active Source, Feed-Turn PII Redaction (1440x900 Light) + 130-Thread Archive, Receipts Desc/Filter, Lease/Clone & Live Purge Broadcast (1280x800 Dark)',
  { timeout: 240000 },
  async (t) => {
    const tmpBase = resolvePrivateTmpBase()
    const tmpEntriesBefore = new Set(fs.readdirSync(tmpBase))

    const tempRoot = createPrivateTmpDir('wave67-vpc-')
    const dataDir = path.join(tempRoot, 'bridge-data')
    const tempFixtureRoot = path.join(tempRoot, 'fixture-docs')
    const outsideDir = path.join(tempRoot, 'outside-secret')
    const childTmpDir = path.join(tempRoot, 'child-tmp')
    fs.mkdirSync(dataDir, { mode: 0o700 })
    fs.mkdirSync(tempFixtureRoot, { mode: 0o700 })
    fs.mkdirSync(outsideDir, { mode: 0o700 })
    fs.mkdirSync(childTmpDir, { mode: 0o700 })

    // Real fixture file with RFC-4122 UUID, leading-dot float, and real Korean PII
    const FIXTURE_UUID = 'msg-13579024-2468-4123-8ab1-90c456d1234e'
    const FIXTURE_FLOAT = '.01012345678'
    const FIXTURE_PHONE = '010-1234-5678'
    const FIXTURE_RRN = '900101-1234567'
    const fixtureFile = path.join(tempFixtureRoot, 'part3-release-notes.md')
    fs.writeFileSync(
      fixtureFile,
      [
        '# EG-Desk Part III 브로커 피드 검증 문서',
        `추적 식별자: ${FIXTURE_UUID}`,
        `보정 계수: ${FIXTURE_FLOAT}`,
        `담당자 전화: ${FIXTURE_PHONE}`,
        `테스트 주민번호: ${FIXTURE_RRN}`,
        '요약: UUID와 소수점 실수는 보존하고 한국어 개인정보는 마스킹합니다.',
      ].join('\n') + '\n',
      { mode: 0o600 },
    )

    const outsideSecretFile = path.join(outsideDir, 'forbidden-outside-host-secret.txt')
    fs.writeFileSync(outsideSecretFile, 'TOP_SECRET_OUTSIDE_LEASE_DO_NOT_LEAK\n', { mode: 0o600 })

    let profile = null
    let bridge = null
    let firefox = null
    let cleanedUp = false

    const teardown = async () => {
      if (cleanedUp) return
      cleanedUp = true
      const ffProc = firefox?.proc || null
      const brProc = bridge?.child || null
      try { await firefox?.close() } catch {}
      try { await bridge?.stop() } catch {}

      removeDirIfOwned(profile, ['egdesk-chat-test-'])
      removeDirIfOwned(tempRoot, ['wave67-vpc-'])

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

      const ownedNames = new Set([path.basename(tempRoot), ...(profile ? [path.basename(profile)] : [])])
      const leakedTmpEntries = fs.readdirSync(tmpBase).filter(
        name => !tmpEntriesBefore.has(name) && (ownedNames.has(name) || name.startsWith('wave67-vpc-')),
      )
      assert.deepEqual(
        leakedTmpEntries,
        [],
        `Teardown must leave 0 leaked Wave 67A entries in TMPDIR (${tmpBase}), found: ${JSON.stringify(leakedTmpEntries)}`,
      )
    }

    t.after(async () => {
      await teardown()
    })

    try {
      const bridgePort = await reserveFreeLoopbackPort()
      const appServerPort = await reserveFreeLoopbackPort(new Set([bridgePort]))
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

      bridge = await spawnIsolatedBridge({
        dataDir,
        bridgePort,
        appServerPort,
        firefoxProfile: profile,
        childTmpDir,
      })
      assert.equal(bridge.health?.vpc?.ready, true, 'Isolated Bridge must boot with EGDESK_VPC=1 ready')

      firefox = await launchRealOverlayFirefox({
        profile,
        childTmpDir,
        width: 1440,
        height: 900,
      })

      // Wait for real overlay boot + live SSE ready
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
            bridgePortPref: (() => {
              try { return Services.prefs.getIntPref('egdesk.bridge.port', 0) } catch { return 0 }
            })(),
            hasVpcHost: Boolean(
              egd.state?.vpcHost?.fetchSessions
              && egd.state?.vpcHost?.openManager
              && egd.state?.vpcHost?.chatView?.syncDrawer,
            ),
          }
        })
      }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox full overlay boot + live SSE ready' })

      assert.equal(bootState.designVirtualOn, true, 'egdesk.design.virtual must be active')
      assert.equal(bootState.bridgePortPref, bridgePort, 'Firefox bridge port pref must match isolated Bridge')
      assert.equal(bootState.hasVpcHost, true, 'state.vpcHost with Manager & ChatView must be mounted')

      // Enter Desk cleanly & install non-invasive fetch status recorder for HTTP 200/201 UI assertions
      await firefox.callChrome(() => {
        window.__w67NetworkLog = []
        if (!window.__w67FetchWrapped && typeof window.fetch === 'function') {
          window.__w67FetchWrapped = true
          const origFetch = window.fetch.bind(window)
          window.fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : String(input?.url || '')
            const method = String(init?.method || input?.method || 'GET').toUpperCase()
            const resp = await origFetch(input, init)
            try {
              window.__w67NetworkLog.push({
                method,
                url,
                status: Number(resp?.status || 0),
                ok: Boolean(resp?.ok),
              })
            } catch {}
            return resp
          }
        }
        window.__egdesk.surface.enterDesk()
        for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))) {
          try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
        }
        if (typeof window.__egdesk.state.setCanvasViewportTarget === 'function') {
          window.__egdesk.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        }
      })

      // Snapshot Owner Chat DB baseline before any VPC activity
      const ownerDbPath = path.join(dataDir, 'chat', OWNER_CHAT_DB_FILENAME)
      const ownerDbBefore = inspectSqliteThreadMessageCounts(ownerDbPath)
      const ownerThreadsBeforeRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/chat/history/threads?limit=50')
      assert.equal(ownerThreadsBeforeRes.status, 200)
      const ownerThreadsBeforeCount = Array.isArray(ownerThreadsBeforeRes.json?.threads)
        ? ownerThreadsBeforeRes.json.threads.length
        : 0

      // ======================================================================
      // SCENARIO 1: Active Unpurged VPC Without Chat DB -> Proposal Queue
      //             -> Owner Approve & Reject -> Feed-Turn Q&A (1440x900 Light)
      // ======================================================================
      const createDevRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:p3-dev',
        label: 'Part III 개발 가상 PC',
        agentProfileId: 'gemini-part3',
        computeAccount: { provider: 'local:codex' },
        lease: {
          allowTools: ['file_read', 'board_read', 'ontology_read', 'ontology_propose'],
          allowPaths: [tempFixtureRoot],
          allowOntologyScopes: ['project'],
        },
      })
      assert.equal(createDevRes.status, 201, `Create vpc:p3-dev failed: ${createDevRes.text}`)
      assert.equal(createDevRes.json?.session?.vpcId, 'vpc:p3-dev')
      assert.equal(createDevRes.json?.session?.status, 'active')
      const devLeaseRev = createDevRes.json?.session?.leaseRevision ?? 1

      // Verify vpc-p3-dev.sqlite does NOT exist yet!
      const vpcDevDbPath = path.join(dataDir, 'chat', 'vpc-p3-dev.sqlite')
      assert.equal(fs.existsSync(vpcDevDbPath), false, 'vpc-p3-dev.sqlite must NOT exist before any chat turn')

      // Submit 2 queued ontology proposals via POST /v1/vpc/sessions/vpc%3Ap3-dev/ontology/propose (reviewMode: 'queue')
      const PROPOSAL_1_CONCEPT_LABEL = 'EG-Desk Part III 제안 큐'
      const PROPOSAL_1_FACT_LABEL = 'Part III 제안 큐 검증'
      const PROPOSAL_1_FACT_TEXT = 'EG-Desk Part III 제안 큐 검증 완료'
      const PROPOSAL_2_FACT_TEXT = '검토 반려 테스트 항목'

      const prop1Res = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Ap3-dev/ontology/propose',
        {
          reviewMode: 'queue',
          leaseRevision: devLeaseRev,
          fact: {
            newConcept: {
              label: PROPOSAL_1_CONCEPT_LABEL,
              body: 'Part III 가상 PC 제안 큐와 브로커 피드 통합 검증 개념',
            },
            label: PROPOSAL_1_FACT_LABEL,
            text: PROPOSAL_1_FACT_TEXT,
          },
        },
      )
      assert.equal(prop1Res.status, 202, `Queue Proposal #1 failed: ${prop1Res.text}`)
      assert.equal(prop1Res.json?.ok, true)
      assert.equal(prop1Res.json?.queued, true)
      assert.equal(prop1Res.json?.proposal?.status, 'pending')
      const proposal1Id = prop1Res.json?.proposal?.proposalId
      assert.ok(proposal1Id, 'Proposal #1 must return proposalId')

      const prop2Res = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Ap3-dev/ontology/propose',
        {
          reviewMode: 'queue',
          leaseRevision: devLeaseRev,
          fact: {
            newConcept: {
              label: '검토 반려 후보 개념',
              body: '근거 미검증 추측성 후보',
            },
            label: PROPOSAL_2_FACT_TEXT,
            text: PROPOSAL_2_FACT_TEXT,
          },
        },
      )
      assert.equal(prop2Res.status, 202, `Queue Proposal #2 failed: ${prop2Res.text}`)
      assert.equal(prop2Res.json?.ok, true)
      assert.equal(prop2Res.json?.queued, true)
      assert.equal(prop2Res.json?.proposal?.status, 'pending')
      const proposal2Id = prop2Res.json?.proposal?.proposalId
      assert.ok(proposal2Id, 'Proposal #2 must return proposalId')

      // Confirm vpc-p3-dev.sqlite STILL does NOT exist!
      assert.equal(fs.existsSync(vpcDevDbPath), false, 'Queueing proposals must NOT create vpc-p3-dev.sqlite')

      // Open .egd-vpc-manager-panel in real Firefox -> verify "온톨로지 제안" 4th tab shows pending badge 2
      await firefox.callChrome(async () => {
        await window.__egdesk.state.vpcHost.syncFromBridge()
        await window.__egdesk.state.vpcHost.openManager({ tab: 'sessions' })
      })

      const proposalsTabReady = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const panel = document.querySelector('.egd-vpc-manager-panel')
          const tabs = Array.from(panel?.querySelectorAll('.egd-vpc-manager-tab') || [])
          const propTab = panel?.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"]')
          const badge = propTab?.querySelector('.egd-vpc-tab-badge')
          if (!panel || tabs.length < 4 || !propTab || !badge) return null
          return {
            tabIds: tabs.map(tb => tb.getAttribute('data-vpc-tab')),
            propTabText: (propTab.textContent || '').trim(),
            badgeText: (badge.textContent || '').trim(),
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'VPC Manager shows 4th 온톨로지 제안 tab with badge 2' })

      assert.deepEqual(proposalsTabReady.tabIds, ['sessions', 'receipts', 'proposals', 'create'])
      assert.ok(proposalsTabReady.propTabText.includes('온톨로지 제안'), `4th tab label must include "온톨로지 제안" (got "${proposalsTabReady.propTabText}")`)
      assert.equal(proposalsTabReady.badgeText, '2', 'Pending badge must show 2 before review')

      // Click "온톨로지 제안" tab -> verify 2 .egd-vpc-proposal-card items render cleanly with 0px horizontal overflow
      await firefox.callChrome(() => {
        const propTab = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"]')
        if (!propTab) throw new Error('Missing proposals tab button')
        propTab.click()
      })

      const proposalListUi = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const panel = document.querySelector('.egd-vpc-manager-panel')
          const body = panel?.querySelector('.egd-vpc-manager-body')
          const cards = Array.from(panel?.querySelectorAll('.egd-vpc-proposal-card') || [])
          if (!panel || !body || cards.length !== 2) return null
          const panelRect = panel.getBoundingClientRect()
          return {
            panelOverflowPx: Math.max(0, panel.scrollWidth - panel.clientWidth),
            bodyOverflowPx: Math.max(0, body.scrollWidth - body.clientWidth),
            cards: cards.map(c => {
              const r = c.getBoundingClientRect()
              return {
                proposalId: c.getAttribute('data-proposal-id'),
                status: c.getAttribute('data-proposal-status'),
                text: c.textContent || '',
                overflowPx: Math.max(0, c.scrollWidth - c.clientWidth),
                fitsInsidePanel: r.left >= panelRect.left - 1 && r.right <= panelRect.right + 1,
              }
            }),
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: '2 proposal cards rendered in 온톨로지 제안 tab' })

      assert.equal(proposalListUi.panelOverflowPx, 0, `Manager panel must have 0px horizontal overflow (got ${proposalListUi.panelOverflowPx}px)`)
      assert.equal(proposalListUi.bodyOverflowPx, 0, `Manager body must have 0px horizontal overflow (got ${proposalListUi.bodyOverflowPx}px)`)
      assert.equal(proposalListUi.cards.length, 2)
      for (const cardInfo of proposalListUi.cards) {
        assert.equal(cardInfo.overflowPx, 0, `Proposal card ${cardInfo.proposalId} must have 0px horizontal overflow`)
        assert.equal(cardInfo.fitsInsidePanel, true, `Proposal card ${cardInfo.proposalId} must fit cleanly inside manager panel`)
      }

      // Click Approve (.egd-vpc-proposal-approve-btn) on Proposal #1
      await firefox.callChrome((targetPropId) => {
        window.__w67NetworkLog = []
        const card = document.querySelector(`.egd-vpc-proposal-card[data-proposal-id="${targetPropId}"]`)
        if (!card) throw new Error(`Missing proposal card for ${targetPropId}`)
        const approveBtn = card.querySelector('.egd-vpc-proposal-approve-btn')
        if (!approveBtn) throw new Error(`Missing .egd-vpc-proposal-approve-btn on ${targetPropId}`)
        approveBtn.click()
      }, proposal1Id)

      const afterApproveUi = await waitUntil(async () => {
        return firefox.callChrome((targetPropId) => {
          const cards = Array.from(document.querySelectorAll('.egd-vpc-proposal-card'))
          const badge = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"] .egd-vpc-tab-badge')
          const approveReq = (window.__w67NetworkLog || []).find(
            e => e.method === 'POST' && e.url.includes(`/v1/vpc/proposals/${encodeURIComponent(targetPropId)}/approve`),
          )
          if (!approveReq || cards.length !== 1 || !badge || badge.textContent.trim() !== '1') return null
          return {
            approveStatus: approveReq.status,
            remainingCount: cards.length,
            remainingId: cards[0]?.getAttribute('data-proposal-id') || null,
            badgeText: badge.textContent.trim(),
          }
        }, proposal1Id)
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Proposal #1 approved with HTTP 200 and badge decremented to 1' })

      assert.equal(afterApproveUi.approveStatus, 200, 'Approve click must return HTTP 200 from live Bridge')
      assert.equal(afterApproveUi.remainingId, proposal2Id, 'Only Proposal #2 should remain pending')
      assert.equal(afterApproveUi.badgeText, '1')

      // Verify vpc-p3-dev.sqlite STILL does NOT exist yet!
      assert.equal(fs.existsSync(vpcDevDbPath), false, 'vpc-p3-dev.sqlite must STILL not exist after Proposal #1 approval')

      // Verify live GET /ontology/graph committed Proposal #1 AND vpcSources['vpc:p3-dev'].status === 'active' & notice === null!
      const graphAfterApproveRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'GET',
        '/ontology/graph',
        undefined,
        ontologyHeaders,
      )
      assert.equal(graphAfterApproveRes.status, 200, `GET /ontology/graph failed: ${graphAfterApproveRes.text}`)
      const approvedFactNode = (graphAfterApproveRes.json?.nodes || []).find(
        n => String(n?.value || n?.body || n?.label || '').includes(PROPOSAL_1_FACT_TEXT),
      )
      assert.ok(approvedFactNode, `Live /ontology/graph must contain approved fact "${PROPOSAL_1_FACT_TEXT}"`)

      const devSourceInGraph = graphAfterApproveRes.json?.vpcSources?.['vpc:p3-dev']
      assert.ok(devSourceInGraph, 'Live /ontology/graph must project vpcSources["vpc:p3-dev"]')
      assert.equal(
        devSourceInGraph.status,
        'active',
        `Unpurged active VPC without chat DB must be projected as status="active" (NOT falsely "purged"), got: ${JSON.stringify(devSourceInGraph)}`,
      )
      assert.equal(
        devSourceInGraph.notice,
        null,
        `Unpurged active VPC without chat DB must have notice=null, got: ${JSON.stringify(devSourceInGraph)}`,
      )

      // Also verify GET /v1/vpc/sessions/vpc%3Ap3-dev/source confirms hasTranscriptDb: false, status: 'active', notice: null
      const devSourceHttpRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/vpc/sessions/vpc%3Ap3-dev/source')
      assert.equal(devSourceHttpRes.status, 200)
      assert.equal(devSourceHttpRes.json?.source?.status, 'active')
      assert.equal(devSourceHttpRes.json?.source?.hasTranscriptDb, false)
      assert.equal(devSourceHttpRes.json?.source?.notice, null)

      // Determine approvedConceptId from GET /v1/vpc/proposals?status=approved or /ontology/graph
      const approvedProposalsRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/vpc/proposals?status=approved')
      assert.equal(approvedProposalsRes.status, 200)
      const approvedPropRec = (approvedProposalsRes.json?.proposals || []).find(p => p.proposalId === proposal1Id)
      assert.ok(approvedPropRec, 'Approved Proposal #1 must be listed under status=approved')
      assert.equal(approvedPropRec.status, 'approved')
      const approvedConceptNode = (graphAfterApproveRes.json?.nodes || []).find(
        n => n?.id !== approvedFactNode.id && String(n?.label || '').includes(PROPOSAL_1_CONCEPT_LABEL),
      )
      const approvedConceptId = approvedFactNode?.about
        || approvedConceptNode?.id
        || approvedPropRec.fact?.aboutConceptId
        || null
      assert.ok(approvedConceptId, 'Must resolve approvedConceptId in live ontology graph')

      // Type Korean rejection reason ('근거 부족으로 반려') into Proposal #2 -> click Reject (.egd-vpc-proposal-reject-btn)
      const REJECT_REASON = '근거 부족으로 반려'
      await firefox.callChrome((targetPropId, reasonText) => {
        window.__w67NetworkLog = []
        const card = document.querySelector(`.egd-vpc-proposal-card[data-proposal-id="${targetPropId}"]`)
        if (!card) throw new Error(`Missing Proposal #2 card (${targetPropId})`)
        const reasonInput = card.querySelector('.egd-vpc-proposal-reason-input')
        const rejectBtn = card.querySelector('.egd-vpc-proposal-reject-btn')
        if (!reasonInput || !rejectBtn) throw new Error('Missing reason input or reject button on Proposal #2')
        reasonInput.focus()
        reasonInput.value = reasonText
        reasonInput.dispatchEvent(new Event('input', { bubbles: true }))
        rejectBtn.click()
      }, proposal2Id, REJECT_REASON)

      const afterRejectUi = await waitUntil(async () => {
        return firefox.callChrome((targetPropId) => {
          const cards = Array.from(document.querySelectorAll('.egd-vpc-proposal-card'))
          const badge = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="proposals"] .egd-vpc-tab-badge')
          const rejectReq = (window.__w67NetworkLog || []).find(
            e => e.method === 'POST' && e.url.includes(`/v1/vpc/proposals/${encodeURIComponent(targetPropId)}/reject`),
          )
          if (!rejectReq || cards.length !== 0 || badge !== null) return null
          return {
            rejectStatus: rejectReq.status,
            pendingCardsCount: cards.length,
            badgePresent: badge !== null,
          }
        }, proposal2Id)
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Proposal #2 rejected and pending badge cleared to 0' })

      assert.equal(afterRejectUi.rejectStatus, 200, 'Reject click must return HTTP 200 from live Bridge')
      assert.equal(afterRejectUi.pendingCardsCount, 0)
      assert.equal(afterRejectUi.badgePresent, false, 'Pending badge must clear when pending count reaches 0')

      // Verify Bridge proposal record is rejected with exact Korean reason AND Owner Ontology does NOT contain Proposal #2
      const rejectedProposalsRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/vpc/proposals?status=rejected')
      assert.equal(rejectedProposalsRes.status, 200)
      const rejectedPropRec = (rejectedProposalsRes.json?.proposals || []).find(p => p.proposalId === proposal2Id)
      assert.ok(rejectedPropRec, 'Rejected Proposal #2 must appear in status=rejected')
      assert.equal(rejectedPropRec.status, 'rejected')
      assert.equal(rejectedPropRec.decisionReason, REJECT_REASON)

      const graphAfterRejectRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/ontology/graph', undefined, ontologyHeaders)
      assert.equal(graphAfterRejectRes.status, 200)
      const leakedRejectedNode = (graphAfterRejectRes.json?.nodes || []).find(
        n => String(n?.value || n?.body || n?.label || '').includes(PROPOSAL_2_FACT_TEXT),
      )
      assert.equal(leakedRejectedNode, undefined, 'Rejected Proposal #2 must NEVER be committed to Owner Ontology')

      // Close Manager -> Open real Ontology Map card on approvedConceptId (left)
      // -> Switch to vpc:p3-dev -> Open isolated VPC Chat Drawer (right) -> Run .egd-vpc-feed-turn-bar!
      await firefox.callChrome(async (subjectId) => {
        document.querySelector('.egd-vpc-manager-close')?.click()
        await new Promise(r => requestAnimationFrame(r))

        const ontoCard = window.__egdesk.cardRuntime.openOntologyMapCard({
          subjectId,
          selectedConceptId: subjectId,
        })
        if (!ontoCard) throw new Error('openOntologyMapCard returned null')
        ontoCard.style.left = '112px'
        ontoCard.style.top = '132px'
        ontoCard.style.width = '840px'
        ontoCard.style.height = '684px'
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
      }, approvedConceptId)

      // Wait for Ontology card to load and display active VPC provenance chip for vpc:p3-dev!
      const activeOntoChipState = await waitUntil(async () => {
        return firefox.callChrome((factLabel) => {
          const card = document.querySelector('.egd-ontology-card')
          if (!card) return null
          const chip = card.querySelector('.egd-vpc-provenance-chip[data-vpc-origin-host="vpc:p3-dev"][data-vpc-provenance-status="active"]')
          if (!chip) return null
          if (!card.querySelector('.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip')) {
            const entries = Array.from(card.querySelectorAll('.egd-ontology-human-entry'))
            const match = entries.find(el => String(el.textContent || '').includes(factLabel)) || entries[0]
            if (match) match.click()
            return null
          }
          const provChip = card.querySelector('.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip[data-vpc-origin-host="vpc:p3-dev"][data-vpc-provenance-status="active"]')
          if (!provChip) return null
          const rect = provChip.getBoundingClientRect()
          if (rect.width <= 0 || rect.height <= 0) return null
          return {
            status: provChip.getAttribute('data-vpc-provenance-status'),
            originHost: provChip.getAttribute('data-vpc-origin-host'),
            text: (provChip.textContent || '').trim(),
          }
        }, PROPOSAL_1_FACT_LABEL)
      }, { timeoutMs: 20000, intervalMs: 150, label: 'Ontology card renders active vpc:p3-dev provenance chip' })

      assert.equal(activeOntoChipState.status, 'active')
      assert.equal(activeOntoChipState.originHost, 'vpc:p3-dev')

      // Switch to vpc:p3-dev via rail pill -> open isolated VPC Chat Drawer
      await firefox.callChrome(async () => {
        const vpcBtn = document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="vpc:p3-dev"]')
        if (!vpcBtn) throw new Error('Missing vpc:p3-dev rail pill button')
        vpcBtn.click()
        await new Promise(r => requestAnimationFrame(r))
        const dockChatBtn = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
        if (!dockChatBtn) throw new Error('Missing #egd-dock chat button')
        dockChatBtn.click()
      })

      await waitUntil(async () => {
        return firefox.callChrome(() => {
          const hud = document.getElementById('egd-hud')
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="vpc:p3-dev"]')
          const feedBar = overlay?.querySelector('.egd-vpc-feed-turn-bar')
          const feedBtn = overlay?.querySelector('.egd-vpc-feed-turn-btn')
          if (!hud || hud.classList.contains('egd-hud-hidden') || !overlay || !feedBar || feedBar.hidden || !feedBtn) return null
          return { mounted: true }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Isolated VPC Chat Drawer + .egd-vpc-feed-turn-bar mounted for vpc:p3-dev' })

      // Use .egd-vpc-feed-turn-bar: select file_read, enter fixture file path, enter Korean prompt, click .egd-vpc-feed-turn-btn
      const FEED_PROMPT = '이 파일 핵심 내용과 UUID를 확인해줘'
      await firefox.callChrome((targetPath, promptText) => {
        window.__w67NetworkLog = []
        const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="vpc:p3-dev"]')
        const toolSel = overlay.querySelector('.egd-vpc-feed-turn-tool')
        const targetInput = overlay.querySelector('.egd-vpc-feed-turn-target')
        const chatInput = overlay.querySelector('.egd-vpc-chat-input')
        const feedBtn = overlay.querySelector('.egd-vpc-feed-turn-btn')
        if (!toolSel || !targetInput || !chatInput || !feedBtn) {
          throw new Error('Missing feed-turn controls in VPC chat drawer')
        }
        toolSel.value = 'file_read'
        toolSel.dispatchEvent(new Event('change', { bubbles: true }))
        targetInput.value = targetPath
        targetInput.dispatchEvent(new Event('input', { bubbles: true }))
        chatInput.focus()
        chatInput.value = promptText
        chatInput.dispatchEvent(new Event('input', { bubbles: true }))
        feedBtn.click()
      }, fixtureFile, FEED_PROMPT)

      // Wait for grounded assistant reply '[브로커 피드 영수증 ...]' inside .egd-vpc-chat-messages!
      const feedTurnUi = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const msgs = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-message')).map(el => ({
            role: el.getAttribute('data-role'),
            seq: el.getAttribute('data-msg-seq'),
            text: el.querySelector('.egd-vpc-chat-msg-text')?.textContent || '',
          }))
          const assistantMsg = msgs.find(m => m.role === 'assistant' && m.text.includes('[브로커 피드 영수증 '))
          if (!assistantMsg) return null
          const feedReq = (window.__w67NetworkLog || []).find(
            e => e.method === 'POST' && e.url.includes('/chat/feed-turn'),
          )
          const helperText = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-composer-helper')?.textContent || ''
          return {
            feedStatus: feedReq?.status || 0,
            msgCount: msgs.length,
            userText: msgs.find(m => m.role === 'user')?.text || '',
            assistantText: assistantMsg.text,
            helperText,
          }
        })
      }, { timeoutMs: 20000, intervalMs: 120, label: 'Grounded [브로커 피드 영수증 ...] assistant reply rendered in VPC chat' })

      assert.equal(feedTurnUi.feedStatus, 201, 'Feed-turn POST must return HTTP 201')
      assert.ok(feedTurnUi.userText.includes(FEED_PROMPT), 'User Korean prompt must render in VPC chat')
      assert.ok(feedTurnUi.assistantText.includes('[브로커 피드 영수증 '), 'Assistant reply must start with broker feed receipt header')
      assert.ok(feedTurnUi.assistantText.includes('file_read'), 'Assistant reply must cite file_read tool')
      assert.ok(feedTurnUi.assistantText.includes('part3-release-notes.md'), 'Assistant reply must cite safe basename')
      assert.ok(
        feedTurnUi.assistantText.includes(FIXTURE_UUID),
        `RFC-4122 UUID (${FIXTURE_UUID}) MUST remain INTACT in feed-turn reply`,
      )
      assert.ok(
        feedTurnUi.assistantText.includes(FIXTURE_FLOAT),
        `Leading-dot float (${FIXTURE_FLOAT}) MUST remain INTACT in feed-turn reply`,
      )
      assert.equal(
        feedTurnUi.assistantText.includes(FIXTURE_PHONE),
        false,
        `Korean phone PII (${FIXTURE_PHONE}) MUST be redacted`,
      )
      assert.equal(
        feedTurnUi.assistantText.includes(FIXTURE_RRN),
        false,
        `Korean RRN PII (${FIXTURE_RRN}) MUST be redacted`,
      )
      assert.ok(
        feedTurnUi.assistantText.includes('[REDACTED]'),
        'Redacted Korean PII must be replaced with [REDACTED]',
      )
      assert.equal(
        feedTurnUi.assistantText.includes(tempRoot),
        false,
        'Feed-turn reply must NEVER leak host tempRoot path',
      )

      // Assert isolated VPC DB now exists (0600) AND Owner Chat DB has 0B mutation!
      assert.equal(fs.existsSync(vpcDevDbPath), true, 'vpc-p3-dev.sqlite must now exist after feed-turn')
      assert.equal(fs.statSync(vpcDevDbPath).mode & 0o077, 0, 'vpc-p3-dev.sqlite must have private 0600 permissions')
      const vpcDevCounts = inspectSqliteThreadMessageCounts(vpcDevDbPath)
      assert.equal(vpcDevCounts.threadCount, 1)
      assert.equal(vpcDevCounts.messageCount, 2)

      const ownerDbAfterFeed = inspectSqliteThreadMessageCounts(ownerDbPath)
      const ownerThreadsAfterFeedRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/chat/history/threads?limit=50')
      assert.equal(ownerThreadsAfterFeedRes.status, 200)
      assert.equal(ownerThreadsAfterFeedRes.json?.threads?.length || 0, ownerThreadsBeforeCount, 'Owner /chat/history/threads must remain 0-mutated')
      assert.equal(ownerDbAfterFeed.exists, ownerDbBefore.exists, 'Owner chat DB existence must be untouched')
      assert.equal(ownerDbAfterFeed.bytes, ownerDbBefore.bytes, 'Owner chat DB byte length must have 0B mutation')
      assert.equal(ownerDbAfterFeed.sha256, ownerDbBefore.sha256, 'Owner chat DB SHA-256 must be byte-identical')
      assert.equal(ownerDbAfterFeed.threadCount, ownerDbBefore.threadCount)
      assert.equal(ownerDbAfterFeed.messageCount, ownerDbBefore.messageCount)

      // Wait for #egd-hud slide-in animation to settle with 0px² overlap against Ontology card -> capture PNG #1!
      const png1Layout = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const hud = document.getElementById('egd-hud')
          const onto = document.querySelector('.egd-ontology-card')
          if (!hud || !onto) return null
          const h = hud.getBoundingClientRect()
          const o = onto.getBoundingClientRect()
          if (h.right > window.innerWidth + 1 || h.width < 200) return null
          return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            hudRect: { left: h.left, top: h.top, right: h.right, bottom: h.bottom, width: h.width, height: h.height },
            ontoRect: { left: o.left, top: o.top, right: o.right, bottom: o.bottom, width: o.width, height: o.height },
          }
        })
      }, { timeoutMs: 8000, intervalMs: 80, label: '#egd-hud settled cleanly alongside Ontology card' })

      assert.equal(
        rectOverlapAreaPx2(png1Layout.ontoRect, png1Layout.hudRect),
        0,
        'Ontology card and #egd-hud VPC Chat Drawer must have 0px² overlap in Light PNG #1',
      )

      const png1 = await firefox.takeChromeScreenshot('w67-01-vpc-proposals-and-feed-turn-light.png')
      assert.equal(png1.width, 1440, 'PNG #1 width must be 1440')
      assert.equal(png1.height, 900, 'PNG #1 height must be 900')
      assert.ok(png1.bytes > 10_240, `PNG #1 must be > 10 KB (got ${png1.bytes} B)`)

      // ======================================================================
      // SCENARIO 2: Real 130-Thread Archive Pagination/Search + Newest-First
      //             Receipts Summary/Filters + Lease Editor & Clone
      //             + Live Purge Broadcast (1280x800 Dark Mode)
      // ======================================================================

      // Switch real Firefox to 1280x800 Dark Mode
      await firefox.send('WebDriver:SetWindowRect', { width: 1280, height: 800 })
      const darkSwitchState = await waitUntil(async () => {
        return firefox.callChrome(() => {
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
          const onto = document.querySelector('.egd-ontology-card')
          if (onto) {
            onto.style.left = '104px'
            onto.style.top = '112px'
            onto.style.width = '700px'
            onto.style.height = '604px'
            try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
          }
          const themeAttr = document.documentElement.getAttribute('data-egd-theme')
          const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)')?.matches === true
          if (themeAttr !== 'dark' || !prefersDark || Math.abs(window.innerWidth - 1280) > 4 || Math.abs(window.innerHeight - 800) > 4) {
            return null
          }
          return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            themeAttr,
            prefersDark,
            surfaceVar: getComputedStyle(document.documentElement).getPropertyValue('--egd-surface').trim(),
          }
        })
      }, { timeoutMs: 10000, intervalMs: 100, label: 'Firefox switched to 1280x800 Dark Mode' })

      assert.equal(darkSwitchState.themeAttr, 'dark')
      assert.equal(darkSwitchState.prefersDark, true)

      // Create vpc:p3-archive-130, seed 130 real isolated SQLite threads (incl. #128 with 3 messages + inflated last_seq), archive it
      const createArch130Res = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:p3-archive-130',
        label: 'Part III 130 아카이브',
        agentProfileId: 'archive-reader',
        computeAccount: { provider: 'local:codex' },
        lease: { allowTools: ['file_read'] },
      })
      assert.equal(createArch130Res.status, 201, `Create vpc:p3-archive-130 failed: ${createArch130Res.text}`)

      const arch130DbPath = path.join(dataDir, 'chat', 'vpc-p3-archive-130.sqlite')
      assert.equal(fs.existsSync(arch130DbPath), false, 'vpc-p3-archive-130.sqlite should not exist prior to seeding')
      seedReal130ArchiveSqlite(tempRoot, arch130DbPath)

      const archive130Res = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Ap3-archive-130/archive',
        { reason: 'wave67_archive130_e2e' },
      )
      assert.equal(archive130Res.status, 200, `Archive vpc:p3-archive-130 failed: ${archive130Res.text}`)
      assert.equal(archive130Res.json?.session?.status, 'archived')

      // Verify Bridge thread #128 reports accurate messageCount === 3 while lastSeq > 3!
      const api130Check = await bridgeJsonRequest(
        bridge.baseUrl,
        'GET',
        `/v1/vpc/sessions/vpc%3Ap3-archive-130/threads?q=${encodeURIComponent('분기 아키텍처')}`,
      )
      assert.equal(api130Check.status, 200)
      assert.equal(api130Check.json?.total, 130)
      assert.equal(api130Check.json?.matchedTotal, 1)
      assert.equal(api130Check.json?.threads?.[0]?.clientThreadId, 'thr-p3-arch-128')
      assert.equal(api130Check.json?.threads?.[0]?.messageCount, 3, 'Thread #128 deduplicated messageCount must be 3')
      assert.ok(
        Number(api130Check.json?.threads?.[0]?.lastSeq) > 3,
        `Thread #128 streaming lastSeq (${api130Check.json?.threads?.[0]?.lastSeq}) must be > 3 to prove UI uses accurate messageCount`,
      )

      // Switch to vpc:p3-archive-130 in real Firefox
      await firefox.callChrome(async () => {
        await window.__egdesk.state.vpcHost.syncFromBridge({ includeArchived: true })
        await new Promise(r => requestAnimationFrame(r))
        const archPill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="vpc:p3-archive-130"]')
        if (!archPill) throw new Error('Missing archived vpc:p3-archive-130 rail pill')
        archPill.click()
      })

      // Assert initial default page loads 100 threads, header shows (130/130), load-more button visible, accurate N메시지!
      const archivePage1Ui = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="vpc:p3-archive-130"]')
          if (!overlay) return null
          const items = Array.from(overlay.querySelectorAll('.egd-vpc-chat-thread-item'))
          const titleEl = overlay.querySelector('.egd-vpc-chat-threads-title')
          const loadMoreBtn = overlay.querySelector('.egd-vpc-chat-load-more-btn')
          const searchRow = overlay.querySelector('.egd-vpc-chat-search-row')
          const feedBar = overlay.querySelector('.egd-vpc-feed-turn-bar')
          const input = overlay.querySelector('.egd-vpc-chat-input')
          if (items.length !== 100 || !titleEl || !loadMoreBtn) return null
          const item128 = items.find(el => el.getAttribute('data-thread-id') === 'thr-p3-arch-128')
          return {
            status: overlay.getAttribute('data-vpc-status'),
            itemCount: items.length,
            headerText: (titleEl.textContent || '').trim(),
            loadMoreHidden: Boolean(loadMoreBtn.hidden),
            searchRowHidden: Boolean(searchRow?.hidden),
            feedBarHidden: Boolean(feedBar?.hidden),
            inputDisabled: Boolean(input?.disabled),
            firstItemMeta: items[0]?.querySelector('.egd-vpc-chat-thread-meta')?.textContent || '',
            item128Title: item128?.querySelector('.egd-vpc-chat-thread-title')?.textContent || '',
            item128Meta: item128?.querySelector('.egd-vpc-chat-thread-meta')?.textContent || '',
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Archived 130-thread VPC loads default page of 100 threads' })

      assert.equal(archivePage1Ui.status, 'archived')
      assert.equal(archivePage1Ui.itemCount, 100, 'Default page must load 100 threads')
      assert.equal(archivePage1Ui.headerText, '격리된 대화 목록 (130/130)')
      assert.equal(archivePage1Ui.loadMoreHidden, false, '.egd-vpc-chat-load-more-btn must be visible when 30 more threads exist')
      assert.equal(archivePage1Ui.searchRowHidden, false, 'Search row must be visible on 130-thread archive')
      assert.equal(archivePage1Ui.feedBarHidden, true, 'Feed-turn bar must be hidden for read-only archived VPC')
      assert.equal(archivePage1Ui.inputDisabled, true, 'Composer must be locked read-only for archived VPC')
      assert.ok(archivePage1Ui.firstItemMeta.includes('2메시지'), `Standard thread metadata must show accurate "2메시지" (got "${archivePage1Ui.firstItemMeta}")`)
      assert.ok(archivePage1Ui.item128Meta.includes('3메시지'), `Thread #128 metadata must show accurate "3메시지", NOT inflated streaming seq (got "${archivePage1Ui.item128Meta}")`)
      assert.equal(archivePage1Ui.item128Meta.includes('턴'), false, 'Thread metadata must use N메시지, not legacy lastSeq 턴')

      // Click .egd-vpc-chat-load-more-btn -> assert all 130 threads load and load-more hides!
      await firefox.callChrome(() => {
        const btn = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-load-more-btn')
        if (!btn || btn.hidden) throw new Error('Missing visible .egd-vpc-chat-load-more-btn')
        btn.click()
      })

      const archiveAll130Ui = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="vpc:p3-archive-130"]')
          const items = Array.from(overlay?.querySelectorAll('.egd-vpc-chat-thread-item') || [])
          const loadMoreBtn = overlay?.querySelector('.egd-vpc-chat-load-more-btn')
          if (items.length !== 130 || !loadMoreBtn || !loadMoreBtn.hidden) return null
          return {
            itemCount: items.length,
            loadMoreHidden: Boolean(loadMoreBtn.hidden),
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'All 130 threads loaded and load-more button hidden' })

      assert.equal(archiveAll130Ui.itemCount, 130)
      assert.equal(archiveAll130Ui.loadMoreHidden, true)

      // Type '분기 아키텍처' into .egd-vpc-chat-search-input and trigger Enter -> assert (1/130) -> click thread #128!
      await firefox.callChrome(() => {
        const searchInput = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-search-input')
        if (!searchInput) throw new Error('Missing .egd-vpc-chat-search-input')
        searchInput.focus()
        searchInput.value = '분기 아키텍처'
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })

      const archiveSearchUi = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="vpc:p3-archive-130"]')
          const titleEl = overlay?.querySelector('.egd-vpc-chat-threads-title')
          const items = Array.from(overlay?.querySelectorAll('.egd-vpc-chat-thread-item') || [])
          if (!titleEl || (titleEl.textContent || '').trim() !== '격리된 대화 목록 (1/130)' || items.length !== 1) return null
          return {
            headerText: titleEl.textContent.trim(),
            threadId: items[0].getAttribute('data-thread-id'),
            title: items[0].querySelector('.egd-vpc-chat-thread-title')?.textContent || '',
            meta: items[0].querySelector('.egd-vpc-chat-thread-meta')?.textContent || '',
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Search narrows archive list to (1/130) thread #128' })

      assert.equal(archiveSearchUi.headerText, '격리된 대화 목록 (1/130)')
      assert.equal(archiveSearchUi.threadId, 'thr-p3-arch-128')
      assert.equal(archiveSearchUi.title, '분기 아키텍처 핵심 결정 #128')
      assert.ok(archiveSearchUi.meta.includes('3메시지'))

      // Click thread #128 -> verify all 3 Korean messages render cleanly!
      await firefox.callChrome(() => {
        const item = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-thread-item[data-thread-id="thr-p3-arch-128"]')
        if (!item) throw new Error('Missing narrowed thread #128 item')
        item.click()
      })

      const thread128MsgsUi = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const texts = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          if (texts.length !== 3 || !texts.some(t => t.includes('핵심 결정 2:'))) return null
          return { texts }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Thread #128 renders all 3 Korean messages' })

      assert.equal(thread128MsgsUi.texts.length, 3)
      assert.ok(thread128MsgsUi.texts[0].includes('분기 아키텍처 전환 시'))
      assert.ok(thread128MsgsUi.texts[1].includes('핵심 결정 1:'))
      assert.ok(thread128MsgsUi.texts[2].includes('핵심 결정 2:'))

      // Open VPC Manager -> "감사 영수증" tab -> verify .egd-vpc-receipts-summary & tools
      await firefox.callChrome(async () => {
        const manageBtn = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-manage-btn')
        if (!manageBtn) throw new Error('Missing .egd-vpc-chat-manage-btn')
        manageBtn.click()
        await new Promise(r => setTimeout(r, 120))
        const receiptsTab = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="receipts"]')
        if (!receiptsTab) throw new Error('Missing receipts tab button')
        receiptsTab.click()
      })

      const initialReceiptsUi = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const panel = document.querySelector('.egd-vpc-manager-panel')
          const summary = panel?.querySelector('.egd-vpc-receipts-summary')
          const rows = Array.from(panel?.querySelectorAll('.egd-vpc-receipts-table tbody tr') || [])
          if (!panel || !summary || rows.length < 3) return null
          const tools = rows.map(tr => tr.querySelectorAll('td')[2]?.textContent?.trim() || '')
          return {
            summaryText: summary.textContent || '',
            rowCount: rows.length,
            tools,
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Receipts tab displays summary bar and accumulated receipts' })

      const allowedMatch = initialReceiptsUi.summaryText.match(/허용\s+(\d+)건/)
      const redactedMatch = initialReceiptsUi.summaryText.match(/마스킹\s+(\d+)건/)
      assert.ok(allowedMatch && Number(allowedMatch[1]) >= 3, `Summary must show non-zero allowed count (got "${initialReceiptsUi.summaryText}")`)
      assert.ok(redactedMatch && Number(redactedMatch[1]) >= 1, `Summary must show non-zero redacted count (got "${initialReceiptsUi.summaryText}")`)
      assert.equal(initialReceiptsUi.summaryText.includes('총 전달량 0 B'), false, `Summary must show non-zero total bytes (got "${initialReceiptsUi.summaryText}")`)
      assert.ok(initialReceiptsUi.tools.includes('ontology_propose_approve'), `Receipts must include ontology_propose_approve (got ${JSON.stringify(initialReceiptsUi.tools)})`)
      assert.ok(initialReceiptsUi.tools.includes('ontology_propose_reject'), `Receipts must include ontology_propose_reject (got ${JSON.stringify(initialReceiptsUi.tools)})`)
      assert.ok(initialReceiptsUi.tools.includes('file_read'), `Receipts must include file_read (got ${JSON.stringify(initialReceiptsUi.tools)})`)

      // Trigger a deliberate broker denial (file_read outside lease) via live Bridge!
      const deliberateDenyRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Ap3-dev/chat/feed-turn',
        {
          prompt: '허용 경로 외부 파일 읽기 시도',
          tool: 'file_read',
          params: { path: outsideSecretFile },
          leaseRevision: devLeaseRev,
        },
      )
      assert.equal(deliberateDenyRes.status, 403, `Outside-lease file_read must fail closed 403 (got ${deliberateDenyRes.status}: ${deliberateDenyRes.text})`)
      assert.equal(deliberateDenyRes.json?.code, 'PATH_NOT_PERMITTED')
      assert.equal(deliberateDenyRes.json?.receipt?.ok, false)
      assert.equal(deliberateDenyRes.json?.receipt?.targetLabel, '[outside-lease]')
      assert.equal(deliberateDenyRes.text.includes('forbidden-outside-host-secret.txt'), false)
      assert.equal(deliberateDenyRes.text.includes('TOP_SECRET_OUTSIDE_LEASE_DO_NOT_LEAK'), false)

      // Refresh Receipts -> switch .egd-vpc-receipts-order-filter to 'desc' (최신순)
      await firefox.callChrome(async () => {
        const refreshBtn = Array.from(document.querySelectorAll('.egd-vpc-manager-panel .egd-vpc-btn'))
          .find(b => (b.textContent || '').trim() === '영수증 새로고침')
        if (refreshBtn) refreshBtn.click()
        await new Promise(r => setTimeout(r, 120))
        const orderSel = document.querySelector('.egd-vpc-receipts-order-filter')
        if (!orderSel) throw new Error('Missing .egd-vpc-receipts-order-filter')
        orderSel.value = 'desc'
        orderSel.dispatchEvent(new Event('change', { bubbles: true }))
      })

      const descReceiptsUi = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const panel = document.querySelector('.egd-vpc-manager-panel')
          const body = panel?.querySelector('.egd-vpc-manager-body')
          const summary = panel?.querySelector('.egd-vpc-receipts-summary')
          const rows = Array.from(panel?.querySelectorAll('.egd-vpc-receipts-table tbody tr') || [])
          const row0 = rows[0]
          if (!panel || !summary || !row0 || row0.getAttribute('data-receipt-ok') !== 'false') return null
          const tds = Array.from(row0.querySelectorAll('td'))
          const hintEl = row0.querySelector('.egd-vpc-receipt-hint')
          return {
            rowCount: rows.length,
            summaryText: summary.textContent || '',
            panelOverflowPx: Math.max(0, panel.scrollWidth - panel.clientWidth),
            bodyOverflowPx: Math.max(0, (body?.scrollWidth || 0) - (body?.clientWidth || 0)),
            row0Ok: row0.getAttribute('data-receipt-ok'),
            row0VpcId: tds[1]?.textContent?.trim() || '',
            row0Tool: tds[2]?.textContent?.trim() || '',
            row0Result: tds[3]?.textContent?.trim() || '',
            row0Target: tds[6]?.textContent?.trim() || '',
            row0FullText: row0.textContent || '',
            row0Hint: hintEl?.textContent?.trim() || '',
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Newest denied receipt renders at row 0 under order=desc' })

      assert.equal(descReceiptsUi.row0Ok, 'false', 'Newest denied row must appear at row 0 under order=desc')
      assert.equal(descReceiptsUi.row0VpcId, 'vpc:p3-dev')
      assert.equal(descReceiptsUi.row0Tool, 'file_read')
      assert.equal(descReceiptsUi.row0Target, '[outside-lease]', 'Denied outside-lease target must render symbolic "[outside-lease]"')
      assert.equal(descReceiptsUi.row0FullText.includes('forbidden-outside-host-secret.txt'), false, 'Must NEVER leak outside filename')
      assert.equal(descReceiptsUi.row0FullText.includes(tempRoot), false, 'Must NEVER leak host temp path')
      assert.ok(
        descReceiptsUi.row0Hint.includes('허용 경로 밖'),
        `Denied row must show plain-Korean .egd-vpc-receipt-hint (got "${descReceiptsUi.row0Hint}")`,
      )
      assert.ok(descReceiptsUi.summaryText.includes('차단 1건'), `Summary must reflect denied count (got "${descReceiptsUi.summaryText}")`)
      assert.equal(descReceiptsUi.panelOverflowPx, 0, `Dark Mode 1280x800 manager panel must have 0px horizontal overflow (got ${descReceiptsUi.panelOverflowPx}px)`)

      // Capture PNG #2 (1280x800 Dark): 130-Thread Archived VPC Chat Drawer (narrowed to #128) + Newest-First Audit Receipts Summary & Denied Row!
      const png2 = await firefox.takeChromeScreenshot('w67-02-vpc-archive130-and-receipts-dark.png')
      assert.equal(png2.width, 1280, 'PNG #2 width must be 1280')
      assert.equal(png2.height, 800, 'PNG #2 height must be 800')
      assert.ok(png2.bytes > 10_240, `PNG #2 must be > 10 KB (got ${png2.bytes} B)`)

      // Filter by .egd-vpc-receipts-outcome-filter = 'false' (차단 / denied) -> verify ONLY denied receipts appear!
      const outcomeFilterMeta = await firefox.callChrome(() => {
        const outcomeSel = document.querySelector('.egd-vpc-receipts-outcome-filter')
        if (!outcomeSel) throw new Error('Missing .egd-vpc-receipts-outcome-filter')
        const deniedOpt = Array.from(outcomeSel.options).find(o => o.value === 'false' || o.value === 'denied')
        if (!deniedOpt) throw new Error('Missing denied option in .egd-vpc-receipts-outcome-filter')
        outcomeSel.value = deniedOpt.value
        outcomeSel.dispatchEvent(new Event('change', { bubbles: true }))
        return { selectedValue: deniedOpt.value, selectedLabel: deniedOpt.textContent }
      })
      assert.equal(outcomeFilterMeta.selectedValue, 'false')
      assert.equal(outcomeFilterMeta.selectedLabel, '차단')

      const deniedOnlyUi = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const rows = Array.from(document.querySelectorAll('.egd-vpc-receipts-table tbody tr'))
          const summary = document.querySelector('.egd-vpc-receipts-summary')?.textContent || ''
          if (rows.length === 0 || !summary.includes('허용 0건')) return null
          return {
            rowCount: rows.length,
            allDenied: rows.every(r => r.getAttribute('data-receipt-ok') === 'false'),
            summary,
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Outcome filter shows only denied receipts' })

      assert.equal(deniedOnlyUi.allDenied, true, 'Outcome filter must render ONLY denied receipts')
      assert.equal(deniedOnlyUi.rowCount, 1, 'Exactly 1 denied receipt should match outcome=false')

      // Verify Lease Editor preserves board_read when saving + "복제" clone button pre-fills "+ 새 가상 PC" tab!
      await firefox.callChrome(async () => {
        const sessionsTab = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="sessions"]')
        if (!sessionsTab) throw new Error('Missing sessions tab')
        sessionsTab.click()
      })

      await waitUntil(async () => {
        return firefox.callChrome(() => {
          const card = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:p3-dev"]')
          return card ? { found: true } : null
        })
      }, { timeoutMs: 10000, intervalMs: 100, label: 'vpc:p3-dev card rendered in sessions tab' })

      // Open Lease Editor on vpc:p3-dev, verify board_read is checked, click save-lease
      const leaseEditorCheck = await firefox.callChrome(async () => {
        window.__w67NetworkLog = []
        const card = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:p3-dev"]')
        const editBtn = card.querySelector('button[data-vpc-action="edit-lease"]')
        if (!editBtn) throw new Error('Missing edit-lease button on vpc:p3-dev')
        editBtn.click()
        await new Promise(r => requestAnimationFrame(r))
        const freshCard = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:p3-dev"]')
        const editor = freshCard?.querySelector('.egd-vpc-lease-editor')
        const boardCb = editor?.querySelector('input[type="checkbox"][value="board_read"]')
        if (!editor || !boardCb) throw new Error('Missing lease editor or board_read checkbox')
        const boardCheckedBeforeSave = Boolean(boardCb.checked)
        const saveBtn = editor.querySelector('button[data-vpc-action="save-lease"]')
        if (!saveBtn) throw new Error('Missing save-lease button')
        saveBtn.click()
        return { boardCheckedBeforeSave }
      })
      assert.equal(leaseEditorCheck.boardCheckedBeforeSave, true, 'Lease Editor must pre-check board_read')

      await waitUntil(async () => {
        return firefox.callChrome(() => {
          const editor = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:p3-dev"] .egd-vpc-lease-editor')
          const leaseReq = (window.__w67NetworkLog || []).find(
            e => e.method === 'POST' && e.url.includes('/v1/vpc/sessions/vpc%3Ap3-dev/lease'),
          )
          if (editor || !leaseReq || leaseReq.status !== 200) return null
          return { leaseStatus: leaseReq.status }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Lease Editor saved with HTTP 200' })

      const savedDevSessRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/vpc/sessions/vpc%3Ap3-dev')
      assert.equal(savedDevSessRes.status, 200)
      assert.ok(
        savedDevSessRes.json?.session?.lease?.allowTools?.includes('board_read'),
        `Lease Editor save MUST preserve board_read (got ${JSON.stringify(savedDevSessRes.json?.session?.lease?.allowTools)})`,
      )
      assert.ok(
        Number(savedDevSessRes.json?.session?.leaseRevision) >= 2,
        'Saving lease must bump leaseRevision',
      )

      // Click "복제" clone button -> assert "+ 새 가상 PC" tab opens pre-filled!
      await firefox.callChrome(() => {
        const card = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:p3-dev"]')
        const cloneBtn = card?.querySelector('button[data-vpc-action="clone"]')
        if (!cloneBtn) throw new Error('Missing 복제 clone button on vpc:p3-dev')
        assertCloneText: if ((cloneBtn.textContent || '').trim() !== '복제') {
          throw new Error(`Expected clone button text "복제", got "${cloneBtn.textContent}"`)
        }
        cloneBtn.click()
      })

      const clonePrefillUi = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const activeTab = document.querySelector('.egd-vpc-manager-tab[aria-selected="true"]')?.getAttribute('data-vpc-tab')
          const form = document.querySelector('.egd-vpc-create-form')
          if (activeTab !== 'create' || !form) return null
          const labelVal = form.querySelector('input[name="label"]')?.value || ''
          const profileVal = form.querySelector('input[name="agentProfileId"]')?.value || ''
          const checkedTools = Array.from(form.querySelectorAll('input[type="checkbox"][name="allowTools"]'))
            .filter(cb => cb.checked)
            .map(cb => cb.value)
            .sort()
          return { activeTab, labelVal, profileVal, checkedTools }
        })
      }, { timeoutMs: 10000, intervalMs: 100, label: 'Clone button switches to + 새 가상 PC tab pre-filled' })

      assert.equal(clonePrefillUi.activeTab, 'create')
      assert.equal(clonePrefillUi.labelVal, 'Part III 개발 가상 PC 복제', 'Clone must pre-fill "<label> 복제"')
      assert.equal(clonePrefillUi.profileVal, 'gemini-part3', 'Clone must pre-fill agentProfileId')
      assert.ok(clonePrefillUi.checkedTools.includes('board_read'), 'Clone must preserve board_read')
      assert.ok(clonePrefillUi.checkedTools.includes('file_read'), 'Clone must preserve file_read')
      assert.ok(clonePrefillUi.checkedTools.includes('ontology_propose'), 'Clone must preserve ontology_propose')

      // ======================================================================
      // FINAL STEP: Live Purge Broadcast -> Open Ontology Map Card Auto-Refreshes
      //             to .egd-vpc-purged-notice ('출처 가상 PC 기록이 정리됨')!
      // ======================================================================
      await firefox.callChrome(async () => {
        window.__w67PurgedEvents = []
        window.addEventListener('egd-vpc-session-purged', (ev) => {
          window.__w67PurgedEvents.push({ vpcId: ev?.detail?.vpcId || null })
        })
        const sessionsTab = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="sessions"]')
        if (!sessionsTab) throw new Error('Missing sessions tab before purge')
        sessionsTab.click()
      })

      await waitUntil(async () => {
        return firefox.callChrome(() => {
          const card = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:p3-dev"]')
          return card ? { ready: true } : null
        })
      }, { timeoutMs: 10000, intervalMs: 100, label: 'Sessions tab ready before purging vpc:p3-dev' })

      // Confirm Ontology card is STILL open and currently showing active chip BEFORE purge
      const ontoBeforePurge = await firefox.callChrome(() => {
        const card = document.querySelector('.egd-ontology-card')
        const activeChip = card?.querySelector('.egd-vpc-provenance-chip[data-vpc-origin-host="vpc:p3-dev"][data-vpc-provenance-status="active"]')
        return {
          cardOpen: Boolean(card && card.isConnected),
          hasActiveChipBeforePurge: Boolean(activeChip),
        }
      })
      assert.equal(ontoBeforePurge.cardOpen, true, 'Ontology Map card must remain open before purge')
      assert.equal(ontoBeforePurge.hasActiveChipBeforePurge, true, 'Ontology Map card must show active chip before purge')

      // Click "대화 정리" -> confirm inline role="alertdialog" -> DO NOT manually call _ontologyReload()!
      await firefox.callChrome(async () => {
        const card = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:p3-dev"]')
        const purgeBtn = card?.querySelector('button[data-vpc-action="purge"]')
        if (!purgeBtn) throw new Error('Missing 대화 정리 button on vpc:p3-dev')
        purgeBtn.click()
        await new Promise(r => requestAnimationFrame(r))
        const freshCard = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:p3-dev"]')
        const alertDialog = freshCard?.querySelector('.egd-vpc-purge-confirm[role="alertdialog"]')
        const confirmBtn = alertDialog?.querySelector('button[data-vpc-action="purge-confirm"]')
        if (!alertDialog || !confirmBtn) throw new Error('Missing P15 purge alertdialog or confirm button')
        confirmBtn.click()
      })

      // Wait for BOTH: (1) egd-vpc-session-purged event fired AND (2) open Ontology Map card AUTO-REFRESHED to .egd-vpc-purged-notice!
      let lastPurgeDiag = null
      const livePurgeBroadcastState = await waitUntil(async () => {
        const snap = await firefox.callChrome(() => {
          const events = window.__w67PurgedEvents || []
          const card = document.querySelector('.egd-ontology-card')
          const allChips = card
            ? Array.from(card.querySelectorAll('.egd-vpc-provenance-chip')).map(c => ({
                cls: c.className,
                status: c.getAttribute('data-vpc-provenance-status'),
                origin: c.getAttribute('data-vpc-origin-host'),
                text: (c.textContent || '').trim(),
              }))
            : []
          const purgedChip = card?.querySelector('.egd-vpc-purged-notice[data-vpc-origin-host="vpc:p3-dev"][data-vpc-provenance-status="purged"]')
          const mgrCard = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:p3-dev"]')
          const mgrStatus = document.querySelector('.egd-vpc-manager-status')?.textContent || ''
          const graphVpcSources = card?._ontologyGraph?.vpcSources || null
          return {
            ready: Boolean(events.length > 0 && purgedChip && mgrCard?.getAttribute('data-vpc-status') === 'purged'),
            events,
            mgrCardStatus: mgrCard?.getAttribute('data-vpc-status') || null,
            mgrStatus,
            graphVpcSources,
            allChips,
            purgedChipText: purgedChip ? (purgedChip.textContent || '').trim() : null,
            purgedChipStatus: purgedChip?.getAttribute('data-vpc-provenance-status') || null,
            purgedChipOrigin: purgedChip?.getAttribute('data-vpc-origin-host') || null,
            purgedChipTag: purgedChip?.tagName || null,
            netTail: (window.__w67NetworkLog || []).slice(-6),
          }
        })
        lastPurgeDiag = snap
        return snap.ready ? snap : null
      }, { timeoutMs: 20000, intervalMs: 120, label: 'egd-vpc-session-purged broadcast + automatic Ontology card P15 refresh' }).catch((err) => {
        throw new Error(`${err.message} | diag=${JSON.stringify(lastPurgeDiag)}`)
      })

      assert.equal(livePurgeBroadcastState.events.length, 1, 'egd-vpc-session-purged must fire once')
      assert.equal(livePurgeBroadcastState.events[0].vpcId, 'vpc:p3-dev')
      assert.equal(
        livePurgeBroadcastState.purgedChipText,
        VPC_PURGED_SOURCE_NOTICE,
        `Auto-refreshed Ontology card must display exact P15 copy "${VPC_PURGED_SOURCE_NOTICE}"`,
      )
      assert.equal(livePurgeBroadcastState.purgedChipStatus, 'purged')
      assert.equal(livePurgeBroadcastState.purgedChipOrigin, 'vpc:p3-dev')
      assert.notEqual(livePurgeBroadcastState.purgedChipTag.toLowerCase(), 'button', 'Purged P15 chip must be non-interactive')

      // Final Owner Chat DB 0B mutation proof after entire Scenario 1 + Scenario 2 journey
      const ownerDbFinal = inspectSqliteThreadMessageCounts(ownerDbPath)
      const ownerThreadsFinalRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/chat/history/threads?limit=50')
      assert.equal(ownerThreadsFinalRes.status, 200)
      assert.equal(ownerThreadsFinalRes.json?.threads?.length || 0, ownerThreadsBeforeCount, 'Owner threads must remain 0-mutated after full E2E')
      assert.equal(ownerDbFinal.exists, ownerDbBefore.exists)
      assert.equal(ownerDbFinal.bytes, ownerDbBefore.bytes)
      assert.equal(ownerDbFinal.sha256, ownerDbBefore.sha256)

      // Strict 0 Gecko uncaught errors + 0 console script errors!
      const geckoErrors = await firefox.callChrome(() => ({
        uncaught: window.__w67UncaughtErrors || [],
        consoleScript: window.__w67ConsoleScriptErrors || [],
      }))
      assert.deepEqual(
        geckoErrors.uncaught,
        [],
        `Real Firefox MUST have 0 uncaught errors / unhandledrejections (got ${JSON.stringify(geckoErrors.uncaught)})`,
      )
      assert.deepEqual(
        geckoErrors.consoleScript,
        [],
        `Real Firefox MUST have 0 Gecko console script errors (got ${JSON.stringify(geckoErrors.consoleScript)})`,
      )

      console.log('[wave67a-e2e] PASS telemetry:', JSON.stringify({
        bridgePid: bridge.pid,
        firefoxPid: firefox.pid,
        proposal1Id,
        proposal2Id,
        approvedConceptId,
        feedTurnStatus: feedTurnUi.feedStatus,
        archive130Loaded: archiveAll130Ui.itemCount,
        archive130Searched: archiveSearchUi.threadId,
        receiptsRowCountDesc: descReceiptsUi.rowCount,
        deniedFilteredCount: deniedOnlyUi.rowCount,
        purgedEvents: livePurgeBroadcastState.events.length,
        screenshots: [
          { path: png1.path, width: png1.width, height: png1.height, bytes: png1.bytes },
          { path: png2.path, width: png2.width, height: png2.height, bytes: png2.bytes },
        ],
        uncaughtErrors: geckoErrors.uncaught.length,
        consoleScriptErrors: geckoErrors.consoleScript.length,
      }))
    } finally {
      await teardown()
    }
  },
)
