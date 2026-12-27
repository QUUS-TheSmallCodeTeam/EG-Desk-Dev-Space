/**
 * egdesk-live-wave51-living-vpc-product-e2e.test.mjs
 *
 * Wave 51 — TRUE REAL 2-PROCESS HEADLESS FIREFOX + ISOLATED BRIDGE E2E CERTIFICATION
 * FOR THE LIVING VIRTUAL PC PRODUCT:
 *   Real Headless Firefox (`browser.xhtml`, `1440x900`, full overlay `eg-desk-surface.uc.js`
 *   + `eg-desk-surface.uc.css` + `overlay/resources/*.sys.mjs` + `surface/EGDeskSurfaceOntology.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/vpc/*` + `/v1/desk/*` + `/ontology/graph` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_DESK_TOOLS=1`, `EGDESK_VPC=1`)
 *
 * Proves the complete Living Virtual PC product user journey end-to-end:
 *   1. Calm Owner Default (`0` `.egd-vpc-host-pill` at 0 VPC sessions)
 *      -> Real `⌘K` keydown -> type `"가상 PC"` -> click `"가상 PC 관리"` in `#egd-rail-search-results`
 *      -> `.egd-vpc-manager-panel` (`role="dialog"`, P7 `VPC_ISOLATION_NOTICE`, visually above chrome)
 *      -> Switch to `"+ 새 가상 PC"` tab -> fill label `"실시간 개발 보조"`, slug `"live-demo"`,
 *         agentProfile `"gemini-dev"`, tools `["file_read", "desk_inspect", "ontology_read", "ontology_propose"]`
 *      -> Submit -> assert `vpc:live-demo` created on Bridge, top rail pill mounts cleanly
 *         (`0px²` overlap with `.egd-rail-search`, `.egd-rail-switcher`, `#egd-window-controls`, `.egd-rail-right`),
 *         appears in Sessions tab -> PNG #1 (`w51-01-vpc-manager-panel-and-rail.png`).
 *   2. Isolated Active VPC Chat in Real Chat Drawer (`#egd-hud`) + Owner DB 0-Mutation Proof:
 *      -> Record owner `chat-*.sqlite` baseline (SHA-256 / size / row counts / `/chat/history/threads`)
 *      -> Switch active host to `vpc:live-demo` via rail pill -> open Chat Drawer (`#egd-hud`)
 *      -> Assert `.egd-vpc-chat-overlay` and `.egd-vpc-chat-banner` mount with P7 honesty subtitle
 *      -> Type & submit `"가상 PC 격리 대화 테스트 — 오너 DB 무오염 확인"` via VPC composer
 *      -> Assert rendered in `.egd-vpc-chat-messages`, persisted in `dataDir/chat/vpc-live-demo.sqlite` (`0600`),
 *         and owner `chat-*.sqlite` has 0 new messages/threads.
 *   3. VPC-Scoped `GET /v1/desk/inspect` Through Broker + Negative Control + Bridge Cold-Restart
 *      Persistent Audit Receipts in Live Firefox UI:
 *      -> `GET /v1/desk/inspect` with `X-EGDesk-VPC-Id: vpc:live-demo` -> `200`, `vpcBrokerReceipt.ok === true`,
 *         `dataDir/vpc-audit/audit-receipts.jsonl` (`0600`) on disk.
 *      -> Negative control: `POST /v1/desk/annotate` with `X-EGDesk-VPC-Id: vpc:live-demo` -> `403 TOOL_NOT_PERMITTED`.
 *      -> Cold-restart Bridge (`SIGTERM` -> clean exit -> restart on exact same `dataDir` & `bridgePort`).
 *      -> Assert `#egd-hud` VPC chat overlay survives Bridge reconnect, open `.egd-vpc-manager-panel`
 *         -> click `"감사 영수증"` tab -> assert pre-restart receipts render in live Firefox DOM
 *         -> PNG #2 (`w51-02-vpc-chat-and-audit-receipts.png`).
 *   4. End-to-End Real Ontology World / Provenance Inspector VPC Chip (`active`) -> `egd-vpc-open-source`
 *      Jump -> Purge -> Live P15 Flip (`"출처 가상 PC 기록이 정리됨"`):
 *      -> Propose ontology fact from `vpc:live-demo` (`POST /v1/vpc/sessions/vpc%3Alive-demo/ontology/propose`
 *         with `transcriptRef: { threadId: <activeThreadId>, seq: 1 }`).
 *      -> Assert live `GET /ontology/graph` has `vpcSources['vpc:live-demo'].status === 'active'`.
 *      -> Open real Ontology Map card (`EGDeskSurfaceOntology`) in Firefox -> assert
 *         `.egd-vpc-provenance-chip[data-vpc-origin-host="vpc:live-demo"][data-vpc-provenance-status="active"]`
 *         is visible and NEVER displays `'이전 대화'`.
 *      -> Click active `.egd-vpc-provenance-chip` -> assert `egd-vpc-open-source` switches active host from
 *         `pc:owner` to `vpc:live-demo`, opens `#egd-hud` Chat Drawer, and loads the transcript
 *         -> PNG #3 (`w51-03-ontology-vpc-chip-active.png`).
 *      -> Open `.egd-vpc-manager-panel` -> click `"대화 정리"` on `vpc:live-demo` -> confirm P15 inline
 *         `role="alertdialog"` -> assert `vpc:live-demo` purged, top rail auto-falls back to `pc:owner`
 *         (`0` `.egd-vpc-host-pill` left!), live `GET /ontology/graph` reloaded into Ontology card flips chip
 *         to `.egd-vpc-provenance-chip.egd-vpc-purged-notice` with exact text `"출처 가상 PC 기록이 정리됨"`,
 *         and clicking it does NOT jump -> PNG #4 (`w51-04-ontology-vpc-purged-p15.png`).
 *   5. Archived Read-Only 130-Thread VPC Chat Browsing:
 *      -> Create & seed `vpc:archive-qa` with 130 realistic isolated threads (2 rich Korean multi-turn threads
 *         + 128 historical archive threads), archive it, assert `403 LEASE_REVOKED` on write
 *      -> Sync (`includeArchived: true`) & switch to `vpc:archive-qa` -> open Chat Drawer (`#egd-hud`)
 *      -> Assert isolated thread list & message history render cleanly, thread switching works, while composer
 *         is locked read-only (`disabled`) with `"아카이브된 가상 PC 세션은 읽기 전용입니다"`.
 *
 * Strict Isolation Guardrails:
 *   - NEVER touches live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or `~/Library/Application Support/eg-desk/`.
 *   - Dynamic free loopback ports only; private `0700` temp profile + `dataDir` under `TMPDIR`.
 *   - Guaranteed teardown of all child processes + temp dirs verified in `finally`.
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave51-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave51-vpc-') {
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave51-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave51-claude'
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
    'fs.sys.mjs': '// isolated wave51 test loader stub\n',
    'module_loader.mjs': '// isolated wave51 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave51 test loader stub\n',
    'utils.sys.mjs': '// isolated wave51 test loader stub\n',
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
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 51 E2E')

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

function seedExtraArchivedThreads(vpcDbPath, count = 128) {
  const db = new DatabaseSync(vpcDbPath)
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
    const insertThread = db.prepare(`
      INSERT INTO threads (
        local_conversation_id, client_thread_id, conversation_id, title,
        created_at, updated_at, last_seq, coverage_json
      ) VALUES (?, ?, NULL, ?, ?, ?, 2, '{"complete":true}')
    `)
    const insertMessage = db.prepare(`
      INSERT INTO messages (
        local_conversation_id, local_message_id, local_run_id, request_id,
        message_id, first_seq, last_seq, public_json
      ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)
    `)
    const baseMs = Date.parse('2026-11-20T00:00:00.000Z')
    db.exec('BEGIN')
    try {
      for (let i = 1; i <= count; i += 1) {
        const idx = String(i).padStart(3, '0')
        const ts = baseMs + i * 60_000
        const cid = `thr-archive-hist-${idx}`
        const localId = `lconv-archive-hist-${idx}`
        const title = `보관 QA 이력 스레드 #${idx}`
        insertThread.run(localId, cid, title, ts, ts + 2000)
        insertMessage.run(
          localId,
          `lmsg-arch-u-${idx}`,
          `req-arch-u-${idx}`,
          `msg-arch-u-${idx}`,
          1,
          1,
          JSON.stringify({
            localMessageId: `lmsg-arch-u-${idx}`,
            messageId: `msg-arch-u-${idx}`,
            role: 'user',
            text: `보관함 이력 #${idx}: 격리 세션 스냅샷 질의`,
            ts,
          }),
        )
        insertMessage.run(
          localId,
          `lmsg-arch-a-${idx}`,
          `req-arch-a-${idx}`,
          `msg-arch-a-${idx}`,
          2,
          2,
          JSON.stringify({
            localMessageId: `lmsg-arch-a-${idx}`,
            messageId: `msg-arch-a-${idx}`,
            role: 'assistant',
            text: `보관함 이력 #${idx}: 읽기 전용 보관 응답 확인 완료`,
            ts: ts + 1500,
          }),
        )
      }
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      throw err
    }
  } finally {
    try { db.close() } catch {}
  }
  fs.chmodSync(vpcDbPath, 0o600)
}

// ============================================================================
// 3. Wave 51 Living Virtual PC Product Full E2E Test
// ============================================================================

test(
  'Wave 51: Real 2-Process Headless Firefox (1440x900) + Bridge Living Virtual PC Complete Product E2E',
  { timeout: 180000 },
  async () => {
    const tempRoot = createPrivateTmpDir('wave51-vpc-')
    const dataDir = path.join(tempRoot, 'bridge-data')
    fs.mkdirSync(dataDir, { mode: 0o700 })

    let profile = null
    let bridge = null
    let bridge2 = null
    let firefox = null
    const spawnedBridgeProcs = []

    const teardown = async () => {
      const ffProc = firefox?.proc || null
      try { await firefox?.close() } catch {}
      try { await bridge2?.stop() } catch {}
      try { await bridge?.stop() } catch {}

      removeDirIfOwned(profile, ['egdesk-chat-test-'])
      removeDirIfOwned(tempRoot, ['wave51-vpc-'])

      if (ffProc) {
        assert.ok(
          ffProc.exitCode !== null || ffProc.signalCode !== null,
          'Real Headless Firefox child process MUST be terminated on teardown',
        )
      }
      for (const proc of spawnedBridgeProcs) {
        assert.ok(
          proc.exitCode !== null || proc.signalCode !== null,
          'Every isolated Bridge child process MUST be terminated on teardown',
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

      bridge = await spawnIsolatedBridge({
        dataDir,
        bridgePort,
        appServerPort,
        firefoxProfile: profile,
      })
      spawnedBridgeProcs.push(bridge.child)
      assert.equal(bridge.health?.vpc?.ready, true, 'Bridge #1 must boot with EGDESK_VPC=1 ready')

      firefox = await launchRealOverlayFirefox({ profile, width: 1440, height: 900 })

      // Wait for real overlay boot + live SSE ready + ontologyHumanMap capability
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
            ontologyHumanMapUi: egd.state?.codex?.ontologyHumanMapUi === true,
          }
        })
      }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox full overlay boot + live SSE ready' })

      assert.equal(bootState.designVirtualOn, true, 'egdesk.design.virtual must be active')
      assert.equal(bootState.bridgePortPref, bridgePort, 'Firefox bridge port pref must match isolated Bridge')
      assert.equal(bootState.hasVpcHost, true, 'state.vpcHost with Manager & ChatView must be mounted')

      // Install uncaught error & unhandledrejection collectors + enter Desk cleanly
      await firefox.callChrome(() => {
        window.__w51UncaughtErrors = []
        if (!window.__w51ErrorListenersInstalled) {
          window.__w51ErrorListenersInstalled = true
          window.addEventListener('error', ev => {
            window.__w51UncaughtErrors.push({
              type: 'error',
              message: String(ev?.message || ev?.error || 'uncaught-error'),
              filename: String(ev?.filename || ''),
              lineno: Number(ev?.lineno || 0),
            })
          })
          window.addEventListener('unhandledrejection', ev => {
            window.__w51UncaughtErrors.push({
              type: 'unhandledrejection',
              message: String(ev?.reason?.message || ev?.reason || 'unhandled-rejection'),
            })
          })
        }
        window.__egdesk.surface.enterDesk()
        for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))) {
          try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
        }
        if (typeof window.__egdesk.state.setCanvasViewportTarget === 'function') {
          window.__egdesk.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        }
      })

      // ======================================================================
      // STEP 1: Calm Owner Default -> ⌘K Discovery -> Create VPC in Manager UI
      // ======================================================================
      const calmState = await firefox.callChrome(async () => {
        await window.__egdesk.state.vpcHost.syncFromBridge()
        return {
          activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
          pillCount: document.querySelectorAll('#egd-desk-rail .egd-vpc-host-pill').length,
          managerOpen: window.__egdesk.state.vpcHost.isManagerOpen(),
        }
      })
      assert.equal(calmState.activeHost, OWNER_HOST_ID, 'Initial activeHost must be pc:owner')
      assert.equal(calmState.pillCount, 0, 'Calm Owner Default: 0 .egd-vpc-host-pill at 0 VPC sessions')
      assert.equal(calmState.managerOpen, false, 'VPC manager panel must start closed')

      // Dispatch real ⌘K -> type "가상 PC" -> verify "가상 PC 관리" -> click it
      const cmdKResult = await firefox.callChrome(async () => {
        const kEv = new KeyboardEvent('keydown', {
          key: 'k',
          code: 'KeyK',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        })
        window.dispatchEvent(kEv)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const input = document.querySelector('.egd-rail-search-input')
        if (!input) throw new Error('Missing .egd-rail-search-input')
        const focusedAfterCmdK = document.activeElement === input

        input.value = '가상 PC'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const resultsPanel = document.getElementById('egd-rail-search-results')
        const rows = Array.from(resultsPanel?.querySelectorAll?.('.egd-rail-search-result') || [])
        const vpcRow = rows.find(row => String(row.textContent || '').includes('가상 PC 관리')) || null
        const rowTexts = rows.map(r => String(r.textContent || '').trim())
        if (!vpcRow) {
          return { focusedAfterCmdK, foundVpcAction: false, rowTexts }
        }
        vpcRow.click()
        await new Promise(r => setTimeout(r, 150))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const panel = document.querySelector('.egd-vpc-manager-panel')
        const rect = panel?.getBoundingClientRect?.() || null
        const centerHit = rect && rect.width > 0 && rect.height > 0
          ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
          : null
        return {
          focusedAfterCmdK,
          foundVpcAction: true,
          rowTexts,
          managerOpen: window.__egdesk.state.vpcHost.isManagerOpen(),
          role: panel?.getAttribute('role') || null,
          ariaModal: panel?.getAttribute('aria-modal') || null,
          panelText: panel?.textContent || '',
          rect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
          centerHitInsidePanel: Boolean(panel && centerHit && panel.contains(centerHit)),
          centerHitTag: centerHit ? `${centerHit.tagName}.${centerHit.className || ''}` : null,
          parentTag: document.querySelector('.egd-vpc-manager-backdrop')?.parentElement?.tagName || null,
        }
      })

      assert.equal(cmdKResult.focusedAfterCmdK, true, '⌘K must focus .egd-rail-search-input')
      assert.equal(cmdKResult.foundVpcAction, true, `"가상 PC 관리" must appear in #egd-rail-search-results (rows=${JSON.stringify(cmdKResult.rowTexts)})`)
      assert.equal(cmdKResult.managerOpen, true, 'Clicking "가상 PC 관리" must open manager panel')
      assert.equal(cmdKResult.role, 'dialog', 'Manager panel must have role="dialog"')
      assert.equal(cmdKResult.ariaModal, 'true', 'Manager panel must have aria-modal="true"')
      assert.ok(
        cmdKResult.panelText.includes(VPC_ISOLATION_NOTICE),
        `Manager panel must show P7 VPC_ISOLATION_NOTICE ("${VPC_ISOLATION_NOTICE}")`,
      )
      assert.ok(cmdKResult.rect && cmdKResult.rect.width >= 400 && cmdKResult.rect.height >= 200, `Manager panel must have visible geometry: ${JSON.stringify(cmdKResult.rect)}`)
      assert.equal(
        cmdKResult.centerHitInsidePanel,
        true,
        `Manager panel center must be hit-testable above Desk chrome (hit=${cmdKResult.centerHitTag}, parent=${cmdKResult.parentTag})`,
      )

      // Switch to "+ 새 가상 PC" tab, fill form, select exact 4 tools, submit
      const createUiResult = await firefox.callChrome(async () => {
        const createTab = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]')
        if (!createTab) throw new Error('Missing + 새 가상 PC tab')
        createTab.click()
        await new Promise(r => requestAnimationFrame(r))

        const form = document.querySelector('.egd-vpc-create-form')
        if (!form) throw new Error('Missing .egd-vpc-create-form')

        const labelInput = form.querySelector('input[name="label"]')
        const slugInput = form.querySelector('input[name="slug"]')
        const profileInput = form.querySelector('input[name="agentProfileId"]')
        if (!labelInput || !slugInput || !profileInput) {
          throw new Error('Missing VPC create form inputs')
        }
        labelInput.value = '실시간 개발 보조'
        slugInput.value = 'live-demo'
        profileInput.value = 'gemini-dev'

        const wantedTools = new Set(['file_read', 'desk_inspect', 'ontology_read', 'ontology_propose'])
        const checkedTools = []
        for (const cb of Array.from(form.querySelectorAll('input[type="checkbox"][name="allowTools"]'))) {
          cb.checked = wantedTools.has(cb.value)
          if (cb.checked) checkedTools.push(cb.value)
        }

        const submitBtn = form.querySelector('button[type="submit"]')
        if (!submitBtn) throw new Error('Missing submit button in create form')
        submitBtn.click()
        return { checkedTools }
      })

      assert.deepEqual(
        [...createUiResult.checkedTools].sort(),
        ['desk_inspect', 'file_read', 'ontology_propose', 'ontology_read'],
        'Create form must check exact 4 requested tools',
      )

      // Wait until Bridge has vpc:live-demo AND Firefox renders rail pill + session card
      const postCreateState = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const pill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill')
          const card = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:live-demo"]')
          const activeTab = document.querySelector('.egd-vpc-manager-tab[aria-selected="true"]')?.getAttribute('data-vpc-tab')
          if (!pill || !card || activeTab !== 'sessions') return null
          const rectOf = sel => {
            const el = document.querySelector(sel)
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { x: r.x, y: r.y, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
          }
          return {
            activeTab,
            cardText: card.textContent || '',
            pillRect: rectOf('#egd-desk-rail .egd-vpc-host-pill'),
            windowControlsRect: rectOf('#egd-window-controls'),
            switcherRect: rectOf('#egd-desk-rail .egd-rail-switcher'),
            searchRect: rectOf('#egd-desk-rail .egd-rail-search'),
            railRightRect: rectOf('#egd-desk-rail .egd-rail-right'),
            pillButtons: Array.from(pill.querySelectorAll('button')).map(b => ({
              hostId: b.getAttribute('data-vpc-host-id'),
              text: b.textContent,
              pressed: b.getAttribute('aria-pressed'),
            })),
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'vpc:live-demo created in Manager UI + mounted on rail' })

      // Verify Bridge persisted vpc:live-demo accurately
      const bridgeSessionRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/vpc/sessions/vpc%3Alive-demo')
      assert.equal(bridgeSessionRes.status, 200, `Bridge GET vpc:live-demo failed: ${bridgeSessionRes.text}`)
      assert.equal(bridgeSessionRes.json?.session?.vpcId, 'vpc:live-demo')
      assert.equal(bridgeSessionRes.json?.session?.label, '실시간 개발 보조')
      assert.equal(bridgeSessionRes.json?.session?.agentProfileId, 'gemini-dev')
      assert.deepEqual(
        [...(bridgeSessionRes.json?.session?.lease?.allowTools || [])].sort(),
        ['desk_inspect', 'file_read', 'ontology_propose', 'ontology_read'],
      )

      // Assert 0px² overlap between top rail VPC pill and all rail neighbors
      assert.equal(rectOverlapAreaPx2(postCreateState.pillRect, postCreateState.searchRect), 0, 'VPC pill must have 0px² overlap with .egd-rail-search')
      assert.equal(rectOverlapAreaPx2(postCreateState.pillRect, postCreateState.switcherRect), 0, 'VPC pill must have 0px² overlap with .egd-rail-switcher')
      assert.equal(rectOverlapAreaPx2(postCreateState.pillRect, postCreateState.windowControlsRect), 0, 'VPC pill must have 0px² overlap with #egd-window-controls')
      assert.equal(rectOverlapAreaPx2(postCreateState.pillRect, postCreateState.railRightRect), 0, 'VPC pill must have 0px² overlap with .egd-rail-right')
      assert.ok(postCreateState.cardText.includes('실시간 개발 보조'), 'Sessions tab card must display label')
      assert.ok(postCreateState.cardText.includes('gemini-dev'), 'Sessions tab card must display agentProfileId')

      // Verify #VQA-3 on w51-01: after form submit flips create -> sessions, NO inactive tab retains stale :focus ring
      const png1TabFocus = await firefox.callChrome(() => {
        const tabs = Array.from(document.querySelectorAll('.egd-vpc-manager-tab'))
        return tabs.map(tb => ({
          tab: tb.getAttribute('data-vpc-tab'),
          ariaSelected: tb.getAttribute('aria-selected'),
          tabIndex: tb.getAttribute('tabindex'),
          matchesFocus: tb.matches(':focus'),
        }))
      })
      for (const tb of png1TabFocus) {
        if (tb.ariaSelected !== 'true') {
          assert.equal(tb.matchesFocus, false, `#VQA-3 (w51-01): Inactive tab "${tb.tab}" must NOT keep stale :focus ring after session creation: ${JSON.stringify(png1TabFocus)}`)
        }
      }

      // Capture PNG #1: VPC Manager Panel + Top Rail Pill
      const png1 = await firefox.takeChromeScreenshot('w51-01-vpc-manager-panel-and-rail.png')
      assert.equal(png1.width, 1440, 'PNG #1 width must be 1440')
      assert.equal(png1.height, 900, 'PNG #1 height must be 900')

      // ======================================================================
      // STEP 2: Isolated Active VPC Chat in Real Chat Drawer (Owner DB 0-Mutation)
      // ======================================================================
      const ownerDbPath = path.join(dataDir, 'chat', OWNER_CHAT_DB_FILENAME)
      const ownerDbBefore = inspectSqliteThreadMessageCounts(ownerDbPath)
      const ownerThreadsBeforeRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/chat/history/threads?limit=50')
      assert.equal(ownerThreadsBeforeRes.status, 200)
      const ownerThreadsBeforeCount = Array.isArray(ownerThreadsBeforeRes.json?.threads)
        ? ownerThreadsBeforeRes.json.threads.length
        : 0

      // Close manager panel, click vpc:live-demo rail pill, open Chat Drawer (#egd-hud)
      await firefox.callChrome(async () => {
        const closeBtn = document.querySelector('.egd-vpc-manager-close')
        if (!closeBtn) throw new Error('Missing .egd-vpc-manager-close')
        closeBtn.click()
        await new Promise(r => requestAnimationFrame(r))

        const vpcPillBtn = document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="vpc:live-demo"]')
        if (!vpcPillBtn) throw new Error('Missing vpc:live-demo rail pill button')
        vpcPillBtn.click()
        await new Promise(r => requestAnimationFrame(r))

        // Open Chat Drawer via Dock Chat button while VPC host is active
        const dockChatBtn = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
        if (!dockChatBtn) throw new Error('Missing #egd-dock chat button')
        dockChatBtn.click()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      // Wait for #egd-hud visible + .egd-vpc-chat-overlay + .egd-vpc-chat-banner mounted
      const vpcDrawerState = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const hud = document.getElementById('egd-hud')
          const hudBody = document.getElementById('egd-hud-body')
          const vpcBody = document.getElementById('egd-hud-vpc-body')
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay')
          const banner = overlay?.querySelector?.('.egd-vpc-chat-banner')
          const notice = banner?.querySelector?.('.egd-vpc-chat-banner-notice')
          const input = overlay?.querySelector?.('.egd-vpc-chat-input')
          if (!hud || hud.classList.contains('egd-hud-hidden') || !vpcBody || vpcBody.hidden || !overlay || !banner || !input) return null
          const rect = hud.getBoundingClientRect()
          return {
            activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
            hudVisible: !hud.classList.contains('egd-hud-hidden') && rect.width > 200 && rect.height > 200,
            hudBodyHidden: Boolean(hudBody?.hidden),
            vpcBodyHidden: Boolean(vpcBody.hidden),
            overlayHostId: overlay.getAttribute('data-vpc-host-id'),
            overlayStatus: overlay.getAttribute('data-vpc-status'),
            bannerText: banner.textContent || '',
            noticeText: notice?.textContent || '',
            noticeTitle: notice?.getAttribute('title') || '',
            inputDisabled: Boolean(input.disabled),
            canvasChatCards: document.querySelectorAll('#egd-canvas-layer > .egd-chat-card').length,
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'VPC Chat Drawer (#egd-hud) mounted for vpc:live-demo' })

      assert.equal(vpcDrawerState.activeHost, 'vpc:live-demo')
      assert.equal(vpcDrawerState.hudVisible, true, '#egd-hud Chat Drawer must be open and visible')
      assert.equal(vpcDrawerState.hudBodyHidden, true, '#egd-hud-body must be hidden while VPC chat is mounted in sibling #egd-hud-vpc-body')
      assert.equal(vpcDrawerState.vpcBodyHidden, false, '#egd-hud-vpc-body must be visible while VPC host is active')
      assert.equal(vpcDrawerState.overlayHostId, 'vpc:live-demo')
      assert.equal(vpcDrawerState.overlayStatus, 'active')
      assert.equal(vpcDrawerState.inputDisabled, false, 'Active VPC chat composer must be enabled')
      assert.equal(vpcDrawerState.canvasChatCards, 0, 'Clicking dock Chat during VPC host must open isolated #egd-hud drawer, not an owner canvas chat card')
      assert.ok(
        vpcDrawerState.noticeText.includes('논리적 격리') && vpcDrawerState.noticeTitle.includes(VPC_ISOLATION_NOTICE),
        `VPC chat banner must show P7 honesty subtitle (notice="${vpcDrawerState.noticeText}")`,
      )

      // Type and submit Korean message via VPC composer
      const KOREAN_VPC_MSG = '가상 PC 격리 대화 테스트 — 오너 DB 무오염 확인'
      await firefox.callChrome(async (msgText) => {
        const input = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')
        const sendBtn = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-send-btn')
        if (!input || !sendBtn) throw new Error('Missing VPC chat composer input/send button')
        input.focus()
        input.value = msgText
        input.dispatchEvent(new Event('input', { bubbles: true }))
        sendBtn.click()
      }, KOREAN_VPC_MSG)

      const chatAfterSend = await waitUntil(async () => {
        return firefox.callChrome((expectedMsg) => {
          const texts = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          if (!texts.some(t => t.includes(expectedMsg))) return null
          const chatState = window.__egdesk.state.vpcHost.chatView.getState()
          const threadItems = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-thread-item')).map(n => ({
            threadId: n.getAttribute('data-thread-id'),
            current: n.getAttribute('aria-current'),
            text: n.textContent || '',
          }))
          return {
            texts,
            selectedThreadId: chatState.selectedThreadId,
            threadsCount: chatState.threadsCount,
            messagesCount: chatState.messagesCount,
            threadItems,
          }
        }, KOREAN_VPC_MSG)
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Korean VPC message rendered in .egd-vpc-chat-messages' })

      const activeVpcThreadId = chatAfterSend.selectedThreadId
      assert.ok(typeof activeVpcThreadId === 'string' && activeVpcThreadId.length > 0, 'VPC chat must assign an active threadId')

      // Verify persistence in isolated dataDir/chat/vpc-live-demo.sqlite AND 0-mutation in owner DB!
      const vpcDbPath = path.join(dataDir, 'chat', 'vpc-live-demo.sqlite')
      assert.equal(fs.existsSync(vpcDbPath), true, `Isolated VPC chat DB must exist at ${vpcDbPath}`)
      const vpcDbStat = fs.statSync(vpcDbPath)
      assert.equal(vpcDbStat.mode & 0o077, 0, 'vpc-live-demo.sqlite must have private 0600 permissions')
      const vpcDbCounts = inspectSqliteThreadMessageCounts(vpcDbPath)
      assert.equal(vpcDbCounts.threadCount, 1, 'vpc-live-demo.sqlite must contain 1 isolated thread')
      assert.equal(vpcDbCounts.messageCount, 1, 'vpc-live-demo.sqlite must contain 1 isolated message')

      const ownerDbAfterVpcChat = inspectSqliteThreadMessageCounts(ownerDbPath)
      const ownerThreadsAfterRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/chat/history/threads?limit=50')
      assert.equal(ownerThreadsAfterRes.status, 200)
      const ownerThreadsAfterCount = Array.isArray(ownerThreadsAfterRes.json?.threads)
        ? ownerThreadsAfterRes.json.threads.length
        : 0
      assert.equal(ownerThreadsAfterCount, ownerThreadsBeforeCount, 'Owner /chat/history/threads count must NOT increase')
      assert.equal(ownerDbAfterVpcChat.threadCount, ownerDbBefore.threadCount, 'Owner SQLite thread count must remain 0-mutated')
      assert.equal(ownerDbAfterVpcChat.messageCount, ownerDbBefore.messageCount, 'Owner SQLite message count must remain 0-mutated')
      if (ownerDbBefore.exists) {
        assert.equal(ownerDbAfterVpcChat.sha256, ownerDbBefore.sha256, 'Owner chat-*.sqlite SHA-256 must be byte-identical')
      }

      // ======================================================================
      // STEP 3: VPC-Scoped /v1/desk/inspect Through Broker + Negative Control
      //         + Bridge Cold-Restart Persistent Audit Receipts in Firefox UI
      // ======================================================================
      const vpcInspectRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'GET',
        '/v1/desk/inspect',
        undefined,
        { 'X-EGDesk-VPC-Id': 'vpc:live-demo' },
      )
      assert.equal(vpcInspectRes.status, 200, `VPC GET /v1/desk/inspect failed: ${vpcInspectRes.text}`)
      assert.equal(vpcInspectRes.json?.ok, true)
      assert.equal(vpcInspectRes.json?.vpcBrokered, true)
      assert.equal(vpcInspectRes.json?.vpcBrokerReceipt?.ok, true, 'vpcBrokerReceipt.ok must be true')
      assert.equal(vpcInspectRes.json?.vpcBrokerReceipt?.tool, 'desk_inspect')
      const preRestartReceiptId = vpcInspectRes.json?.vpcBrokerReceipt?.receiptId || null

      // Verify persisted audit-receipts.jsonl (0600) exists on disk
      const auditJsonlPath = path.join(dataDir, 'vpc-audit', 'audit-receipts.jsonl')
      assert.equal(fs.existsSync(auditJsonlPath), true, `Persistent audit JSONL must exist at ${auditJsonlPath}`)
      const auditStat = fs.statSync(auditJsonlPath)
      assert.equal(auditStat.mode & 0o777, 0o600, `audit-receipts.jsonl must have 0600 mode (got ${(auditStat.mode & 0o777).toString(8)})`)
      const rawJsonlLines = fs.readFileSync(auditJsonlPath, 'utf8').trim().split('\n').filter(Boolean)
      assert.ok(rawJsonlLines.length >= 1, 'audit-receipts.jsonl must contain >= 1 receipt line')

      // Negative control: POST /v1/desk/annotate with read-only desk lease -> 403 TOOL_NOT_PERMITTED
      const deniedAnnotateRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/desk/annotate',
        {
          kind: 'note',
          title: '무단 쓰기 시도',
          body: '읽기 전용 임대에서는 차단되어야 합니다',
        },
        { 'X-EGDesk-VPC-Id': 'vpc:live-demo' },
      )
      assert.equal(deniedAnnotateRes.status, 403, `Read-only VPC POST /v1/desk/annotate must fail closed with 403 (got ${deniedAnnotateRes.status}: ${deniedAnnotateRes.text})`)
      assert.equal(deniedAnnotateRes.json?.code, 'TOOL_NOT_PERMITTED')

      // Cold-restart Bridge (SIGTERM -> clean exit -> restart on EXACT SAME dataDir & bridgePort)
      const bridge1Stop = await bridge.stop()
      assert.equal(
        bridge1Stop.exitCode === 0 || bridge1Stop.signalCode === 'SIGTERM',
        true,
        `Bridge #1 must exit cleanly on SIGTERM (got ${JSON.stringify(bridge1Stop)})`,
      )

      const appServerPort2 = await reserveFreeLoopbackPort(new Set([bridgePort]))
      bridge2 = await spawnIsolatedBridge({
        dataDir,
        bridgePort,
        appServerPort: appServerPort2,
        firefoxProfile: profile,
      })
      spawnedBridgeProcs.push(bridge2.child)
      assert.equal(bridge2.health?.vpc?.ready, true, 'Bridge #2 after cold restart must boot with EGDESK_VPC=1 ready')
      assert.notEqual(bridge2.pid, bridge.pid, 'Bridge #2 must be a fresh OS process')

      // Wait for Firefox SSE to reconnect cleanly to Bridge #2
      await waitUntil(async () => {
        return firefox.callChrome(() => {
          const sse = window.__egdesk?.browserAgentTools?.rootSseReady?.() || null
          return sse?.sourceReady === true ? sse : null
        })
      }, { timeoutMs: 25000, intervalMs: 150, label: 'Firefox SSE reconnect after Bridge cold restart' })

      // Verify VPC Chat Drawer overlay STILL intact after Bridge cold restart & SSE reconnect!
      const drawerAfterRestart = await firefox.callChrome((expectedMsg) => {
        const hud = document.getElementById('egd-hud')
        const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay')
        const msgTexts = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-msg-text')).map(n => n.textContent || '')
        return {
          hudVisible: Boolean(hud && !hud.classList.contains('egd-hud-hidden')),
          overlayMounted: Boolean(overlay && overlay.isConnected),
          overlayHostId: overlay?.getAttribute('data-vpc-host-id') || null,
          hasKoreanMsg: msgTexts.some(t => t.includes(expectedMsg)),
          activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
        }
      }, KOREAN_VPC_MSG)
      assert.equal(drawerAfterRestart.hudVisible, true, '#egd-hud must remain open across Bridge cold restart')
      assert.equal(drawerAfterRestart.overlayMounted, true, '.egd-vpc-chat-overlay MUST survive Bridge cold-restart SSE reconnect')
      assert.equal(drawerAfterRestart.overlayHostId, 'vpc:live-demo')
      assert.equal(drawerAfterRestart.hasKoreanMsg, true, 'VPC chat Korean message must remain visible after Bridge reconnect')

      // Open Manager Panel from VPC chat banner -> click "감사 영수증" tab -> verify persisted pre-restart receipts!
      await firefox.callChrome(async () => {
        const manageBtn = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-manage-btn')
        if (!manageBtn) throw new Error('Missing .egd-vpc-chat-manage-btn inside VPC chat banner')
        manageBtn.click()
        await new Promise(r => setTimeout(r, 150))
        const receiptsTab = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="receipts"]')
        if (!receiptsTab) throw new Error('Missing 감사 영수증 tab button')
        receiptsTab.click()
      })

      const receiptsUi = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const panel = document.querySelector('.egd-vpc-manager-panel')
          const rows = Array.from(document.querySelectorAll('.egd-vpc-receipts-table tbody tr'))
          if (!panel || rows.length === 0) return null
          const rect = panel.getBoundingClientRect()
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
          const tabs = Array.from(panel.querySelectorAll('.egd-vpc-manager-tab'))
          const receiptsTab = panel.querySelector('.egd-vpc-manager-tab[data-vpc-tab="receipts"]')
          const inactiveTabsFocused = tabs
            .filter(tb => tb !== receiptsTab)
            .map(tb => ({
              tab: tb.getAttribute('data-vpc-tab'),
              ariaSelected: tb.getAttribute('aria-selected'),
              tabIndex: tb.getAttribute('tabindex'),
              matchesFocus: tb.matches(':focus'),
              isActiveElement: document.activeElement === tb,
            }))
          const filterSelect = panel.querySelector('.egd-vpc-receipts-filter')
          const filterCs = filterSelect ? getComputedStyle(filterSelect) : null
          const filterRect = filterSelect ? filterSelect.getBoundingClientRect() : null
          const vpcInput = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')
          return {
            rowCount: rows.length,
            rows: rows.map(tr => ({
              okAttr: tr.getAttribute('data-receipt-ok'),
              cells: Array.from(tr.querySelectorAll('td')).map(td => td.textContent || ''),
            })),
            panelOnTopOfChrome: Boolean(hit && panel.contains(hit)),
            hitDesc: hit ? `${hit.tagName}.${hit.className || ''}` : null,
            activeElementIsReceiptsTab: Boolean(receiptsTab && document.activeElement === receiptsTab),
            receiptsTabAriaSelected: receiptsTab?.getAttribute('aria-selected') || null,
            receiptsTabIndex: receiptsTab?.getAttribute('tabindex') || null,
            inactiveTabsFocused,
            filterSelectStyle: filterCs && filterRect ? {
              borderTopWidth: parseFloat(filterCs.borderTopWidth) || 0,
              borderTopStyle: filterCs.borderTopStyle,
              borderTopColor: filterCs.borderTopColor,
              backgroundColor: filterCs.backgroundColor,
              color: filterCs.color,
              height: filterRect.height,
            } : null,
            idleInputScroll: vpcInput ? {
              valueLen: (vpcInput.value || '').length,
              scrollHeight: vpcInput.scrollHeight,
              clientHeight: vpcInput.clientHeight,
            } : null,
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Persisted pre-restart audit receipts rendered in Firefox DOM' })

      assert.equal(receiptsUi.panelOnTopOfChrome, true, `Manager panel must render above #egd-hud & #egd-desk-rail (hit=${receiptsUi.hitDesc})`)
      assert.equal(receiptsUi.activeElementIsReceiptsTab, true, '#VQA-3: Clicking 감사 영수증 tab must move focus to receiptsTab')
      assert.equal(receiptsUi.receiptsTabAriaSelected, 'true', '#VQA-3: receiptsTab must have aria-selected="true"')
      assert.equal(receiptsUi.receiptsTabIndex, '0', '#VQA-3: active receiptsTab must have tabindex="0"')
      for (const tabInfo of receiptsUi.inactiveTabsFocused) {
        assert.equal(tabInfo.matchesFocus, false, `#VQA-3: Inactive tab "${tabInfo.tab}" must NOT keep stale :focus ring: ${JSON.stringify(tabInfo)}`)
        assert.equal(tabInfo.isActiveElement, false, `#VQA-3: Inactive tab "${tabInfo.tab}" must NOT be document.activeElement`)
        assert.equal(tabInfo.tabIndex, '-1', `#VQA-3: Inactive tab "${tabInfo.tab}" must have tabindex="-1"`)
      }
      assert.ok(receiptsUi.filterSelectStyle, '#VQA-6: .egd-vpc-receipts-filter select must be mounted')
      assert.ok(receiptsUi.filterSelectStyle.borderTopWidth >= 1 && receiptsUi.filterSelectStyle.borderTopStyle === 'solid', `#VQA-6: .egd-vpc-receipts-filter must compute a visible solid border (got ${JSON.stringify(receiptsUi.filterSelectStyle)})`)
      assert.notEqual(receiptsUi.filterSelectStyle.backgroundColor, 'rgba(0, 0, 0, 0)', `#VQA-6: .egd-vpc-receipts-filter must have non-transparent surface background (got ${JSON.stringify(receiptsUi.filterSelectStyle)})`)
      assert.ok(receiptsUi.filterSelectStyle.height >= 24, `#VQA-6: .egd-vpc-receipts-filter height must be >= 24px (got ${receiptsUi.filterSelectStyle.height})`)
      if (receiptsUi.idleInputScroll && receiptsUi.idleInputScroll.valueLen === 0) {
        assert.ok(
          receiptsUi.idleInputScroll.scrollHeight <= receiptsUi.idleInputScroll.clientHeight + 1,
          `#VQA-5: Empty .egd-vpc-chat-input must not show an idle vertical scrollbar: ${JSON.stringify(receiptsUi.idleInputScroll)}`,
        )
      }
      const inspectReceiptRow = receiptsUi.rows.find(
        r => r.okAttr === 'true' && r.cells[1] === 'vpc:live-demo' && r.cells[2] === 'desk_inspect',
      )
      assert.ok(
        inspectReceiptRow,
        `Persisted desk_inspect receipt from BEFORE cold restart must render in live DOM (rows=${JSON.stringify(receiptsUi.rows)}, receiptId=${preRestartReceiptId})`,
      )

      // Capture PNG #2: VPC Chat Drawer + Persisted Audit Receipts Manager Panel
      const png2 = await firefox.takeChromeScreenshot('w51-02-vpc-chat-and-audit-receipts.png')
      assert.equal(png2.width, 1440, 'PNG #2 width must be 1440')
      assert.equal(png2.height, 900, 'PNG #2 height must be 900')

      // ======================================================================
      // STEP 4: Real Ontology World / Provenance Inspector VPC Chip (active)
      //         -> egd-vpc-open-source Jump -> Purge -> Live P15 Flip
      // ======================================================================
      // Close Manager Panel, switch active host back to pc:owner, and close #egd-hud
      // so clicking the active Ontology VPC chip genuinely proves host switch + drawer open + transcript load!
      await firefox.callChrome(async () => {
        document.querySelector('.egd-vpc-manager-close')?.click()
        await new Promise(r => requestAnimationFrame(r))
        const ownerPillBtn = document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="pc:owner"]')
        ownerPillBtn?.click()
        await new Promise(r => requestAnimationFrame(r))
        const hudCloseBtn = document.querySelector('#egd-hud .egd-hud-close')
        const hud = document.getElementById('egd-hud')
        if (hud && !hud.classList.contains('egd-hud-hidden') && hudCloseBtn) {
          hudCloseBtn.click()
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      // Propose ontology fact from vpc:live-demo referencing activeVpcThreadId
      const proposeRes = await bridgeJsonRequest(
        bridge2.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Alive-demo/ontology/propose',
        {
          transcriptRef: { threadId: activeVpcThreadId, seq: 1 },
          fact: {
            newConcept: {
              label: '가상 PC 감사 검증',
              body: '실시간 개발 보조 가상 PC에서 검증한 브로커 감사 및 격리 대화 사실',
            },
            label: '브로커 감사 영수증 영속성 확인',
            text: '콜드 리스타트 이후에도 desk_inspect 감사 영수증과 격리 대화가 보존됨을 확인함',
          },
        },
      )
      assert.equal(proposeRes.status, 200, `POST ontology/propose failed: ${proposeRes.text}`)
      assert.equal(proposeRes.json?.ok, true)
      const proposedConceptId = proposeRes.json?.aboutConceptId
      const proposedFactNodeId = proposeRes.json?.nodeId
      assert.ok(proposedConceptId && proposedFactNodeId, 'Proposed ontology concept & fact IDs must be returned')

      // Verify live GET /ontology/graph includes vpcSources['vpc:live-demo'].status === 'active'
      const ontologyHeaders = {
        'x-egdesk-ontology-profile': ontologyBinding.profileId,
        'x-egdesk-ontology-token': ontologyBinding.token,
      }
      const liveGraphActiveRes = await bridgeJsonRequest(
        bridge2.baseUrl,
        'GET',
        '/ontology/graph',
        undefined,
        ontologyHeaders,
      )
      assert.equal(liveGraphActiveRes.status, 200, `GET /ontology/graph failed: ${liveGraphActiveRes.text}`)
      assert.equal(liveGraphActiveRes.json?.vpcSources?.['vpc:live-demo']?.status, 'active', 'Live /ontology/graph must project vpcSources["vpc:live-demo"].status === "active"')
      assert.equal(
        'transcriptStorePath' in (liveGraphActiveRes.json?.vpcSources?.['vpc:live-demo'] || {}),
        false,
        'Live /ontology/graph vpcSources must NEVER leak transcriptStorePath',
      )

      // Open real Ontology Map card in Firefox targeting proposedConceptId
      const defaultOntoPlacement = await firefox.callChrome((subjectId) => {
        window.__w51OpenSourceEvents = []
        window.addEventListener('egd-vpc-open-source', ev => {
          window.__w51OpenSourceEvents.push({
            vpcId: ev?.detail?.vpcId || null,
            threadId: ev?.detail?.threadId || null,
          })
        })
        const card = window.__egdesk.cardRuntime.openOntologyMapCard({
          subjectId,
          selectedConceptId: subjectId,
        })
        if (!card) throw new Error('openOntologyMapCard returned null')
        const defaultLeft = parseFloat(card.style.left) || 0
        const defaultTop = parseFloat(card.style.top) || 0
        // Position cleanly on left side so PNG #3/#4 clear top rail, left bag, #egd-first-entry-notice, and #egd-hud
        card.style.left = '112px'
        card.style.top = '132px'
        card.style.width = '876px'
        card.style.height = '684px'
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        return { defaultLeft, defaultTop }
      }, proposedConceptId)
      assert.ok(defaultOntoPlacement.defaultLeft >= 112, `#VQA-1: Default openOntologyMapCard left (${defaultOntoPlacement.defaultLeft}) must clamp >= 112`)
      assert.ok(defaultOntoPlacement.defaultTop >= 96, `#VQA-1: Default openOntologyMapCard top (${defaultOntoPlacement.defaultTop}) must clamp >= 96`)

      // Wait for real EGDeskSurfaceOntology to load /ontology/graph and render active VPC provenance chip
      const activeChipState = await waitUntil(async () => {
        return firefox.callChrome((factLabel) => {
          const card = document.querySelector('.egd-ontology-card')
          if (!card) return null
          const chip = card.querySelector('.egd-vpc-provenance-chip[data-vpc-origin-host="vpc:live-demo"][data-vpc-provenance-status="active"]')
          if (!chip) return null
          // Open Provenance Inspector pane by clicking the fact entry button if inspector not yet open
          if (!card.querySelector('.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip')) {
            const entries = Array.from(card.querySelectorAll('.egd-ontology-human-entry'))
            const match = entries.find(el => String(el.textContent || '').includes(factLabel)) || entries[0]
            if (match) match.click()
            return null
          }
          const provChip = card.querySelector('.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip[data-vpc-origin-host="vpc:live-demo"][data-vpc-provenance-status="active"]')
          if (!provChip) return null
          const rect = provChip.getBoundingClientRect()
          if (rect.width <= 0 || rect.height <= 0) return null
          const allChips = Array.from(card.querySelectorAll('.egd-vpc-provenance-chip')).map(c => ({
            tag: c.tagName,
            status: c.getAttribute('data-vpc-provenance-status'),
            originHost: c.getAttribute('data-vpc-origin-host'),
            text: c.textContent || '',
          }))
          const provPaneText = card.querySelector('.egd-ontology-human-provenance')?.textContent || card.textContent || ''
          return {
            provChipTag: provChip.tagName,
            provChipText: provChip.textContent || '',
            provChipRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            allChips,
            hasLegacyPrevChatCopy: provPaneText.includes('이전 대화'),
          }
        }, '브로커 감사 영수증 영속성 확인')
      }, { timeoutMs: 20000, intervalMs: 150, label: 'Real Ontology card renders active VPC provenance chip + inspector' })

      assert.equal(activeChipState.hasLegacyPrevChatCopy, false, 'Active VPC fact in Ontology UI must NEVER display "이전 대화"')
      assert.ok(activeChipState.provChipText.includes('vpc:live-demo'), `Active chip must display vpc:live-demo (got "${activeChipState.provChipText}")`)
      assert.ok(activeChipState.provChipText.includes('pc:owner'), `Active chip must display pc:owner resource host (got "${activeChipState.provChipText}")`)

      // Verify we are currently on pc:owner with #egd-hud hidden BEFORE clicking the active chip
      const preJumpState = await firefox.callChrome(() => ({
        activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
        hudHidden: document.getElementById('egd-hud')?.classList.contains('egd-hud-hidden') === true,
      }))
      assert.equal(preJumpState.activeHost, OWNER_HOST_ID, 'Must be on pc:owner before provenance chip jump')
      assert.equal(preJumpState.hudHidden, true, '#egd-hud must be closed before provenance chip jump')

      // Click the active .egd-vpc-provenance-chip in Provenance Inspector!
      await firefox.callChrome(() => {
        const chipBtn = document.querySelector('.egd-ontology-card .egd-ontology-human-prov-vpc .egd-vpc-provenance-chip[data-vpc-origin-host="vpc:live-demo"][data-vpc-provenance-status="active"]')
        if (!chipBtn) throw new Error('Missing clickable active VPC provenance chip button')
        chipBtn.click()
      })

      // Assert egd-vpc-open-source switched host to vpc:live-demo, opened #egd-hud, and loaded transcript!
      const postJumpState = await waitUntil(async () => {
        return firefox.callChrome((expectedMsg, expectedThreadId) => {
          const hud = document.getElementById('egd-hud')
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="vpc:live-demo"]')
          const msgTexts = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          const chatState = window.__egdesk.state.vpcHost.chatView.getState()
          if (!hud || hud.classList.contains('egd-hud-hidden') || !overlay) return null
          if (!msgTexts.some(t => t.includes(expectedMsg))) return null
          if (chatState.selectedThreadId !== expectedThreadId) return null
          return {
            activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
            hudVisible: !hud.classList.contains('egd-hud-hidden'),
            selectedThreadId: chatState.selectedThreadId,
            messagesCount: chatState.messagesCount,
            openSourceEvents: window.__w51OpenSourceEvents || [],
          }
        }, KOREAN_VPC_MSG, activeVpcThreadId)
      }, { timeoutMs: 15000, intervalMs: 120, label: 'egd-vpc-open-source switches host, opens Chat Drawer, loads transcript' })

      assert.equal(postJumpState.activeHost, 'vpc:live-demo', 'Clicking active chip must switch host to vpc:live-demo')
      assert.equal(postJumpState.hudVisible, true, 'Clicking active chip must open #egd-hud Chat Drawer')
      assert.equal(postJumpState.selectedThreadId, activeVpcThreadId, 'Clicking active chip must load exact referenced threadId')
      assert.ok(postJumpState.openSourceEvents.length >= 1, 'egd-vpc-open-source event must have been dispatched')
      assert.equal(postJumpState.openSourceEvents[0].vpcId, 'vpc:live-demo')
      assert.equal(postJumpState.openSourceEvents[0].threadId, activeVpcThreadId)

      // Wait for #egd-hud 240ms slide-in CSS transition to settle fully inside viewport before PNG #3
      const settledHudLayout = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const hud = document.getElementById('egd-hud')
          const onto = document.querySelector('.egd-ontology-card')
          if (!hud || !onto) return null
          const rObj = (el) => {
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
          }
          const hudRect = rObj(hud)
          const ontoRect = rObj(onto)
          const running = typeof hud.getAnimations === 'function'
            ? hud.getAnimations().some(a => a.playState === 'running')
            : false
          if (running || hudRect.right > window.innerWidth - 4 || hudRect.width < 300) return null
          const chromeBar = onto.id
            ? document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${onto.id}"] > .egd-card-chrome-bar`)
            : null
          const chromeRect = rObj(chromeBar)
          const topRailRect = rObj(document.getElementById('egd-desk-rail'))
          const leftRailRect = rObj(document.getElementById('egd-preset-bag'))
          const feEl = document.getElementById('egd-first-entry-notice')
          const feVisible = Boolean(feEl && !feEl.hidden && getComputedStyle(feEl).display !== 'none' && feEl.getBoundingClientRect().width > 0)
          const firstEntryRect = feVisible ? rObj(feEl) : null
          const headerBtns = chromeBar ? Array.from(chromeBar.querySelectorAll('button')).map(rObj).filter(r => r && r.width > 0) : []
          const topicsEl = onto.querySelector('.egd-ontology-human-topics')
          const firstTopicEl = topicsEl?.querySelector('.egd-ontology-human-topic') || null
          const vpcInput = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')
          return {
            innerWidth: window.innerWidth,
            hudRect,
            ontoRect,
            chromeRect,
            topRailRect,
            leftRailRect,
            firstEntryRect,
            headerBtns,
            topicsCheck: topicsEl && firstTopicEl ? {
              scrollLeft: topicsEl.scrollLeft,
              topicsRect: rObj(topicsEl),
              firstTopicText: (firstTopicEl.textContent || '').trim(),
              firstTopicRect: rObj(firstTopicEl),
              firstTopicScrollW: firstTopicEl.scrollWidth,
              firstTopicClientW: firstTopicEl.clientWidth,
            } : null,
            idleInputScroll: vpcInput ? {
              valueLen: (vpcInput.value || '').length,
              scrollHeight: vpcInput.scrollHeight,
              clientHeight: vpcInput.clientHeight,
            } : null,
          }
        })
      }, { timeoutMs: 5000, intervalMs: 60, label: '#egd-hud slide-in transition settled inside viewport' })
      assert.ok(settledHudLayout.hudRect.right <= settledHudLayout.innerWidth, '#egd-hud must settle completely inside viewport')
      assert.equal(rectOverlapAreaPx2(settledHudLayout.ontoRect, settledHudLayout.hudRect), 0, 'Ontology card and #egd-hud VPC Chat Drawer must have 0px² overlap')
      const ontoOuterLeft3 = settledHudLayout.chromeRect ? Math.min(settledHudLayout.ontoRect.left, settledHudLayout.chromeRect.left) : settledHudLayout.ontoRect.left
      const ontoOuterTop3 = settledHudLayout.chromeRect ? Math.min(settledHudLayout.ontoRect.top, settledHudLayout.chromeRect.top) : settledHudLayout.ontoRect.top
      assert.ok(ontoOuterLeft3 >= settledHudLayout.leftRailRect.right + 8, `#VQA-1: Ontology card left (${ontoOuterLeft3}) must clear left rail right (${settledHudLayout.leftRailRect.right}) by >= 8px`)
      assert.ok(ontoOuterTop3 >= settledHudLayout.topRailRect.bottom + 8, `#VQA-1: Ontology card + chrome top (${ontoOuterTop3}) must clear top rail bottom (${settledHudLayout.topRailRect.bottom}) by >= 8px`)
      if (settledHudLayout.firstEntryRect) {
        assert.equal(rectOverlapAreaPx2(settledHudLayout.firstEntryRect, settledHudLayout.hudRect), 0, '#VQA-2: #egd-first-entry-notice must have 0px² overlap with #egd-hud in w51-03')
        assert.equal(rectOverlapAreaPx2(settledHudLayout.firstEntryRect, settledHudLayout.ontoRect), 0, '#VQA-2: #egd-first-entry-notice must have 0px² overlap with Ontology card in w51-03')
        if (settledHudLayout.chromeRect) {
          assert.equal(rectOverlapAreaPx2(settledHudLayout.firstEntryRect, settledHudLayout.chromeRect), 0, '#VQA-2: #egd-first-entry-notice must have 0px² overlap with Ontology Layer-2 chrome bar in w51-03')
        }
        for (const btnRect of settledHudLayout.headerBtns) {
          assert.equal(rectOverlapAreaPx2(settledHudLayout.firstEntryRect, btnRect), 0, '#VQA-2: #egd-first-entry-notice must have 0px² overlap with Ontology titlebar buttons in w51-03')
        }
      }
      assert.ok(settledHudLayout.topicsCheck, '#VQA-4: Ontology toolbar topics must be rendered in w51-03')
      assert.equal(settledHudLayout.topicsCheck.scrollLeft, 0, `#VQA-4: .egd-ontology-human-topics scrollLeft must be 0 when topics fit (got ${JSON.stringify(settledHudLayout.topicsCheck)})`)
      assert.ok(
        settledHudLayout.topicsCheck.firstTopicRect.left >= settledHudLayout.topicsCheck.topicsRect.left - 1,
        `#VQA-4: First topic pill ("${settledHudLayout.topicsCheck.firstTopicText}") must not clip on the left: ${JSON.stringify(settledHudLayout.topicsCheck)}`,
      )
      assert.ok(
        settledHudLayout.topicsCheck.firstTopicScrollW <= settledHudLayout.topicsCheck.firstTopicClientW + 1,
        `#VQA-4: First topic pill text must not truncate internally: ${JSON.stringify(settledHudLayout.topicsCheck)}`,
      )
      if (settledHudLayout.idleInputScroll && settledHudLayout.idleInputScroll.valueLen === 0) {
        assert.ok(
          settledHudLayout.idleInputScroll.scrollHeight <= settledHudLayout.idleInputScroll.clientHeight + 1,
          `#VQA-5: Empty .egd-vpc-chat-input must have 0 idle vertical scrollbar in w51-03: ${JSON.stringify(settledHudLayout.idleInputScroll)}`,
        )
      }

      // Capture PNG #3: Real Ontology Card (active VPC provenance chip) + Jumped VPC Chat Drawer
      const png3 = await firefox.takeChromeScreenshot('w51-03-ontology-vpc-chip-active.png')
      assert.equal(png3.width, 1440, 'PNG #3 width must be 1440')
      assert.equal(png3.height, 900, 'PNG #3 height must be 900')

      // Now open Manager Panel -> click "대화 정리" on vpc:live-demo -> confirm P15 alertdialog!
      const purgeDialogCheck = await firefox.callChrome(async () => {
        await window.__egdesk.state.vpcHost.openManager({ tab: 'sessions' })
        await new Promise(r => setTimeout(r, 150))
        const card = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:live-demo"]')
        if (!card) throw new Error('Missing vpc:live-demo card in manager panel')
        const purgeBtn = card.querySelector('button[data-vpc-action="purge"]')
        if (!purgeBtn) throw new Error('Missing 대화 정리 button')
        purgeBtn.click()
        await new Promise(r => requestAnimationFrame(r))
        const freshCard = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:live-demo"]')
        const alertDialog = freshCard?.querySelector('.egd-vpc-purge-confirm[role="alertdialog"]')
        if (!alertDialog) throw new Error('Missing P15 inline role="alertdialog"')
        const alertText = alertDialog.textContent || ''
        const confirmBtn = alertDialog.querySelector('button[data-vpc-action="purge-confirm"]')
        if (!confirmBtn) throw new Error('Missing 대화 정리 실행 confirm button')
        confirmBtn.click()
        return { alertText }
      })
      assert.ok(purgeDialogCheck.alertText.includes('온톨로지'), 'P15 purge alertdialog must explain ontology survival')

      // Wait for purge completion + top rail auto-fallback to pc:owner (0 .egd-vpc-host-pill left!)
      const postPurgeRailState = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const host = window.__egdesk.state.vpcHost.getActiveHost()
          const pills = document.querySelectorAll('#egd-desk-rail .egd-vpc-host-pill').length
          const card = document.querySelector('.egd-vpc-session-card[data-vpc-id="vpc:live-demo"]')
          const status = card?.getAttribute('data-vpc-status')
          if (host !== 'pc:owner' || pills !== 0 || status !== 'purged') return null
          return { host, pills, status }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Purge fallback to pc:owner + 0 rail pills' })

      assert.equal(postPurgeRailState.host, OWNER_HOST_ID, 'Purging active VPC must auto-fallback activeHost to pc:owner')
      assert.equal(postPurgeRailState.pills, 0, 'After purging last active VPC, 0 .egd-vpc-host-pill must remain on rail')

      // Verify Bridge GET /ontology/graph preserves surviving fact AND flips vpcSources['vpc:live-demo'] to purged P15!
      const liveGraphPurgedRes = await bridgeJsonRequest(
        bridge2.baseUrl,
        'GET',
        '/ontology/graph',
        undefined,
        ontologyHeaders,
      )
      assert.equal(liveGraphPurgedRes.status, 200)
      const survivingFactNode = (liveGraphPurgedRes.json?.nodes || []).find(n => n?.id === proposedFactNodeId)
      assert.ok(survivingFactNode, 'Owner ontology fact MUST survive VPC transcript purge')
      assert.equal(liveGraphPurgedRes.json?.vpcSources?.['vpc:live-demo']?.status, 'purged')
      assert.equal(liveGraphPurgedRes.json?.vpcSources?.['vpc:live-demo']?.notice, VPC_PURGED_SOURCE_NOTICE)

      // Close Manager Panel & #egd-hud, reload Ontology card from live /ontology/graph, assert P15 purged chip!
      await firefox.callChrome(async () => {
        document.querySelector('.egd-vpc-manager-close')?.click()
        const hud = document.getElementById('egd-hud')
        if (hud && !hud.classList.contains('egd-hud-hidden')) {
          document.querySelector('#egd-hud .egd-hud-close')?.click()
        }
        window.__w51OpenSourceEvents = []
        const ontoCard = document.querySelector('.egd-ontology-card')
        if (!ontoCard || typeof ontoCard._ontologyReload !== 'function') {
          throw new Error('Missing real Ontology card or _ontologyReload()')
        }
        await ontoCard._ontologyReload()
      })

      const purgedChipState = await waitUntil(async () => {
        return firefox.callChrome((factLabel) => {
          const card = document.querySelector('.egd-ontology-card')
          if (!card) return null
          // Ensure Provenance Inspector is open on the surviving fact
          if (!card.querySelector('.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip.egd-vpc-purged-notice')) {
            const entries = Array.from(card.querySelectorAll('.egd-ontology-human-entry'))
            const match = entries.find(el => String(el.textContent || '').includes(factLabel)) || entries[0]
            if (match) match.click()
          }
          const purgedChip = card.querySelector('.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip.egd-vpc-purged-notice[data-vpc-provenance-status="purged"]')
            || card.querySelector('.egd-vpc-provenance-chip.egd-vpc-purged-notice[data-vpc-provenance-status="purged"]')
          if (!purgedChip) return null
          const rect = purgedChip.getBoundingClientRect()
          if (rect.width <= 0 || rect.height <= 0) return null
          return {
            tag: purgedChip.tagName,
            role: purgedChip.getAttribute('role'),
            text: purgedChip.textContent || '',
            originHost: purgedChip.getAttribute('data-vpc-origin-host'),
            status: purgedChip.getAttribute('data-vpc-provenance-status'),
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          }
        }, '브로커 감사 영수증 영속성 확인')
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Real Ontology card flips chip to P15 purged notice' })

      assert.equal(purgedChipState.text, VPC_PURGED_SOURCE_NOTICE, 'Purged chip must display exact P15 copy "출처 가상 PC 기록이 정리됨"')
      assert.equal(purgedChipState.status, 'purged')
      assert.equal(purgedChipState.originHost, 'vpc:live-demo')
      assert.notEqual(purgedChipState.tag.toLowerCase(), 'button', 'Purged P15 chip must be a non-interactive status span, not a button')

      // Click the purged P15 chip -> assert it does NOT jump!
      const purgedClickCheck = await firefox.callChrome(async () => {
        const purgedChip = document.querySelector('.egd-ontology-card .egd-ontology-human-prov-vpc .egd-vpc-provenance-chip.egd-vpc-purged-notice')
          || document.querySelector('.egd-ontology-card .egd-vpc-provenance-chip.egd-vpc-purged-notice')
        purgedChip?.click()
        await new Promise(r => setTimeout(r, 200))
        return {
          activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
          hudHidden: document.getElementById('egd-hud')?.classList.contains('egd-hud-hidden') === true,
          openSourceEventsCount: (window.__w51OpenSourceEvents || []).length,
        }
      })
      assert.equal(purgedClickCheck.activeHost, OWNER_HOST_ID, 'Clicking purged P15 chip must NOT switch host')
      assert.equal(purgedClickCheck.hudHidden, true, 'Clicking purged P15 chip must NOT open Chat Drawer')
      assert.equal(purgedClickCheck.openSourceEventsCount, 0, 'Clicking purged P15 chip must NOT emit egd-vpc-open-source')

      // Verify #VQA-1, #VQA-2, #VQA-4 remain crisp in PNG #4 state (after purge & reload, HUD closed)
      const png4Layout = await firefox.callChrome(() => {
        const rObj = (el) => {
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const onto = document.querySelector('.egd-ontology-card')
        const chromeBar = onto?.id
          ? document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${onto.id}"] > .egd-card-chrome-bar`)
          : null
        const feEl = document.getElementById('egd-first-entry-notice')
        const feVisible = Boolean(feEl && !feEl.hidden && getComputedStyle(feEl).display !== 'none' && feEl.getBoundingClientRect().width > 0)
        const topicsEl = onto?.querySelector('.egd-ontology-human-topics') || null
        const firstTopicEl = topicsEl?.querySelector('.egd-ontology-human-topic') || null
        return {
          ontoRect: rObj(onto),
          chromeRect: rObj(chromeBar),
          topRailRect: rObj(document.getElementById('egd-desk-rail')),
          leftRailRect: rObj(document.getElementById('egd-preset-bag')),
          firstEntryRect: feVisible ? rObj(feEl) : null,
          topicsCheck: topicsEl && firstTopicEl ? {
            scrollLeft: topicsEl.scrollLeft,
            topicsRect: rObj(topicsEl),
            firstTopicText: (firstTopicEl.textContent || '').trim(),
            firstTopicRect: rObj(firstTopicEl),
          } : null,
        }
      })
      const ontoOuterLeft4 = png4Layout.chromeRect ? Math.min(png4Layout.ontoRect.left, png4Layout.chromeRect.left) : png4Layout.ontoRect.left
      const ontoOuterTop4 = png4Layout.chromeRect ? Math.min(png4Layout.ontoRect.top, png4Layout.chromeRect.top) : png4Layout.ontoRect.top
      assert.ok(ontoOuterLeft4 >= png4Layout.leftRailRect.right + 8, `#VQA-1 (w51-04): Ontology left (${ontoOuterLeft4}) must clear left rail`)
      assert.ok(ontoOuterTop4 >= png4Layout.topRailRect.bottom + 8, `#VQA-1 (w51-04): Ontology + chrome top (${ontoOuterTop4}) must clear top rail`)
      if (png4Layout.firstEntryRect && png4Layout.chromeRect) {
        assert.equal(rectOverlapAreaPx2(png4Layout.firstEntryRect, png4Layout.chromeRect), 0, '#VQA-2 (w51-04): #egd-first-entry-notice must not overlap Ontology chrome bar')
      }
      assert.ok(png4Layout.topicsCheck, '#VQA-4 (w51-04): Ontology toolbar topics must be present')
      assert.equal(png4Layout.topicsCheck.scrollLeft, 0, `#VQA-4 (w51-04): topics scrollLeft must be 0`)
      assert.ok(
        png4Layout.topicsCheck.firstTopicRect.left >= png4Layout.topicsCheck.topicsRect.left - 1,
        `#VQA-4 (w51-04): First topic pill ("${png4Layout.topicsCheck.firstTopicText}") must not clip on the left`,
      )

      // Capture PNG #4: Real Ontology Card showing P15 Purged Notice + Calm Owner Rail (0 VPC pills)
      const png4 = await firefox.takeChromeScreenshot('w51-04-ontology-vpc-purged-p15.png')
      assert.equal(png4.width, 1440, 'PNG #4 width must be 1440')
      assert.equal(png4.height, 900, 'PNG #4 height must be 900')

      // ======================================================================
      // STEP 5: Archived Read-Only 130-Thread VPC Chat Browsing
      // ======================================================================
      const createArchRes = await bridgeJsonRequest(bridge2.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:archive-qa',
        label: '보관 QA 아카이브',
        agentProfileId: 'qa-archive-reader',
        computeAccount: { provider: 'local:codex' },
        lease: { allowTools: ['file_read'] },
      })
      assert.equal(createArchRes.status, 201, `Create vpc:archive-qa failed: ${createArchRes.text}`)

      // Seed 2 rich Korean multi-turn threads via live HTTP + 128 historical archive threads (total 130!)
      const m1 = await bridgeJsonRequest(bridge2.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aarchive-qa/chat/messages', {
        threadId: 'thr-archive-korean-01',
        title: '아카이브 검증 스레드 1 (배포 감사)',
        role: 'user',
        text: '배포 전 격리 QA 체크리스트 결과를 요약해 주세요.',
      })
      assert.equal(m1.status, 201, `Seed archive msg 1 failed: ${m1.text}`)
      const m2 = await bridgeJsonRequest(bridge2.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aarchive-qa/chat/messages', {
        threadId: 'thr-archive-korean-01',
        role: 'assistant',
        text: '총 130개 격리 QA 스레드 무결성 및 오너 DB 무오염 검증을 완료했습니다.',
      })
      assert.equal(m2.status, 201, `Seed archive msg 2 failed: ${m2.text}`)
      const m3 = await bridgeJsonRequest(bridge2.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aarchive-qa/chat/messages', {
        threadId: 'thr-archive-korean-02',
        title: '아카이브 검증 스레드 2 (권한 경계)',
        role: 'user',
        text: '읽기 전용 보관함 전환 후 쓰기 차단 여부를 확인합니다.',
      })
      assert.equal(m3.status, 201, `Seed archive msg 3 failed: ${m3.text}`)

      const archiveDbPath = path.join(dataDir, 'chat', 'vpc-archive-qa.sqlite')
      assert.equal(fs.existsSync(archiveDbPath), true, 'vpc-archive-qa.sqlite must be created by Bridge')
      seedExtraArchivedThreads(archiveDbPath, 128)

      // Archive vpc:archive-qa via live Bridge HTTP
      const archiveRes = await bridgeJsonRequest(bridge2.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aarchive-qa/archive', {
        reason: 'wave51_readonly_archive_cert',
      })
      assert.equal(archiveRes.status, 200, `Archive vpc:archive-qa failed: ${archiveRes.text}`)
      assert.equal(archiveRes.json?.session?.status, 'archived')

      // Verify Bridge serves all 130 archived threads read-only and blocks writes with 403 LEASE_REVOKED
      const all130Res = await bridgeJsonRequest(bridge2.baseUrl, 'GET', '/v1/vpc/sessions/vpc%3Aarchive-qa/threads?limit=200')
      assert.equal(all130Res.status, 200)
      assert.equal(all130Res.json?.status, 'archived')
      assert.equal(all130Res.json?.threads?.length, 130, 'Archived VPC must preserve all 130 threads read-only')

      const blockedWriteRes = await bridgeJsonRequest(bridge2.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aarchive-qa/chat/messages', {
        threadId: 'thr-archive-korean-01',
        role: 'user',
        text: '아카이브 세션 쓰기 시도 (차단 필수)',
      })
      assert.equal(blockedWriteRes.status, 403, 'Write to archived VPC session must fail closed with 403')
      assert.equal(blockedWriteRes.json?.code, 'VPC_SESSION_READ_ONLY')

      const blockedOntoRes = await bridgeJsonRequest(bridge2.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Aarchive-qa/ontology/propose', {
        fact: {
          newConcept: { label: '차단 대상', body: '아카이브 세션은 온톨로지 제안 불가' },
          label: '차단 테스트',
          text: '차단되어야 합니다',
        },
      })
      assert.equal(blockedOntoRes.status, 403, 'Ontology propose on archived VPC session must fail closed with 403')
      assert.equal(blockedOntoRes.json?.code, 'LEASE_REVOKED')

      // In Firefox: sync with includeArchived: true -> assert 0px² rail overlap -> switch to vpc:archive-qa -> open Chat Drawer
      const archiveRailRects = await firefox.callChrome(async () => {
        await window.__egdesk.state.vpcHost.syncFromBridge({ includeArchived: true })
        await new Promise(r => requestAnimationFrame(r))
        const rectOf = sel => {
          const el = document.querySelector(sel)
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const rects = {
          pill: rectOf('#egd-desk-rail .egd-vpc-host-pill'),
          search: rectOf('#egd-desk-rail .egd-rail-search'),
          switcher: rectOf('#egd-desk-rail .egd-rail-switcher'),
          controls: rectOf('#egd-window-controls'),
          right: rectOf('#egd-desk-rail .egd-rail-right'),
        }
        const archBtn = document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="vpc:archive-qa"]')
        if (!archBtn) throw new Error('Missing archived vpc:archive-qa rail pill button')
        archBtn.click()
        await new Promise(r => requestAnimationFrame(r))
        const dockChatBtn = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
        if (!dockChatBtn) throw new Error('Missing #egd-dock chat button')
        dockChatBtn.click()
        return rects
      })
      assert.equal(rectOverlapAreaPx2(archiveRailRects.pill, archiveRailRects.search), 0, 'Archived VPC rail pill must have 0px² overlap with search')
      assert.equal(rectOverlapAreaPx2(archiveRailRects.pill, archiveRailRects.switcher), 0, 'Archived VPC rail pill must have 0px² overlap with switcher')
      assert.equal(rectOverlapAreaPx2(archiveRailRects.pill, archiveRailRects.controls), 0, 'Archived VPC rail pill must have 0px² overlap with window controls')
      assert.equal(rectOverlapAreaPx2(archiveRailRects.pill, archiveRailRects.right), 0, 'Archived VPC rail pill must have 0px² overlap with rail right')

      const archiveDrawerState = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const hud = document.getElementById('egd-hud')
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="vpc:archive-qa"]')
          const threadItems = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-thread-item'))
          const msgTexts = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          const input = overlay?.querySelector?.('.egd-vpc-chat-input')
          const sendBtn = overlay?.querySelector?.('.egd-vpc-chat-send-btn')
          const newBtn = overlay?.querySelector?.('.egd-vpc-chat-new-btn')
          const helper = overlay?.querySelector?.('.egd-vpc-chat-composer-helper')
          if (!hud || hud.classList.contains('egd-hud-hidden') || !overlay || threadItems.length === 0 || msgTexts.length === 0) {
            return null
          }
          return {
            status: overlay.getAttribute('data-vpc-status'),
            threadItemCount: threadItems.length,
            firstThreadTitle: threadItems[0]?.textContent || '',
            msgTexts,
            inputDisabled: Boolean(input?.disabled),
            inputReadOnly: Boolean(input?.readOnly),
            sendBtnDisabled: Boolean(sendBtn?.disabled),
            newBtnDisabled: Boolean(newBtn?.disabled),
            helperText: helper?.textContent || '',
            helperLocked: helper?.getAttribute('data-vpc-locked'),
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Archived vpc:archive-qa read-only drawer renders thread list & messages' })

      assert.equal(archiveDrawerState.status, 'archived')
      assert.equal(archiveDrawerState.threadItemCount, 100, 'Archived drawer must render default page of 100 threads cleanly')
      assert.equal(archiveDrawerState.inputDisabled, true, 'Archived VPC composer textarea must be disabled')
      assert.equal(archiveDrawerState.inputReadOnly, true, 'Archived VPC composer textarea must be readOnly')
      assert.equal(archiveDrawerState.sendBtnDisabled, true, 'Archived VPC send button must be disabled')
      assert.equal(archiveDrawerState.newBtnDisabled, true, 'Archived VPC + 새 대화 button must be disabled')
      assert.equal(archiveDrawerState.helperLocked, 'true')
      assert.equal(
        archiveDrawerState.helperText,
        '아카이브된 가상 PC 세션은 읽기 전용입니다',
        'Archived VPC composer helper must display exact read-only copy',
      )

      // Click the second thread in archived drawer and verify transcript switches cleanly!
      await firefox.callChrome(() => {
        const secondItem = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-thread-item[data-thread-id="thr-archive-korean-01"]')
          || document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-thread-item')[1]
        if (!secondItem) throw new Error('Missing second archived thread item')
        secondItem.click()
      })
      const switchedArchiveTranscript = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const texts = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          return texts.some(t => t.includes('총 130개 격리 QA 스레드 무결성')) ? texts : null
        })
      }, { timeoutMs: 10000, intervalMs: 100, label: 'Archived thread switch loads Korean assistant transcript' })
      assert.ok(switchedArchiveTranscript.length >= 2, 'Switched archived thread must display user & assistant turns')

      // Final owner DB 0-mutation check after entire journey
      const ownerDbFinal = inspectSqliteThreadMessageCounts(ownerDbPath)
      const ownerThreadsFinalRes = await bridgeJsonRequest(bridge2.baseUrl, 'GET', '/chat/history/threads?limit=50')
      assert.equal(ownerThreadsFinalRes.status, 200)
      assert.equal(ownerThreadsFinalRes.json?.threads?.length || 0, ownerThreadsBeforeCount, 'Owner threads must remain 0 after full Living VPC E2E')
      assert.equal(ownerDbFinal.threadCount, ownerDbBefore.threadCount)
      assert.equal(ownerDbFinal.messageCount, ownerDbBefore.messageCount)

      // Final uncaught Firefox console error check (MUST be 0!)
      const uncaughtErrors = await firefox.callChrome(() => window.__w51UncaughtErrors || [])
      assert.deepEqual(
        uncaughtErrors,
        [],
        `Real Firefox MUST have 0 uncaught errors / unhandledrejections (got ${JSON.stringify(uncaughtErrors)})`,
      )

      console.log('[wave51-e2e] PASS telemetry:', JSON.stringify({
        bridge1Pid: bridge.pid,
        bridge2Pid: bridge2.pid,
        firefoxPid: firefox.pid,
        activeVpcThreadId,
        proposedConceptId,
        proposedFactNodeId,
        persistedReceiptsCount: receiptsUi.rowCount,
        archivedTotalThreads: all130Res.json.threads.length,
        screenshots: [png1.path, png2.path, png3.path, png4.path],
        uncaughtErrors: uncaughtErrors.length,
      }))
    } finally {
      await teardown()
    }
  },
)
