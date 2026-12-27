/**
 * egdesk-live-wave55-part2-60round-endurance-soak-e2e.test.mjs
 *
 * Wave 55 — REAL 2-PROCESS HEADLESS FIREFOX (1440x900) + ISOLATED BRIDGE
 * 60-ROUND EXTENDED PART II INTERLEAVED CHAOS ENDURANCE, 2 MiB COMPACTION SOAK
 * & 120-MESSAGE SLIDING WINDOW CERTIFICATION
 *
 * Architecture (ONE persistent 2-process stack across all 60 interleaved rounds,
 * followed by a post-R60 Bridge cold-restart persistence certification):
 *   Real Headless Firefox (`browser.xhtml`, `1440x900` + full `eg-desk-surface.uc.js`
 *   + `eg-desk-surface.uc.css` + all `overlay/resources/*.sys.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/vpc/*` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_DESK_TOOLS=1`, `EGDESK_VPC=1`)
 *
 * 60 Consecutive Interleaved Rounds (5 Patterns x 12 Iterations = 60):
 *   - Pattern 0 (`(round - 1) % 5 === 0`, 12x) — VPC Manager Modal Lifecycle & Zero-Leak Stress:
 *     Focus known rail button -> real `⌘K` -> `"가상 PC"` -> open `.egd-vpc-manager-panel`
 *     -> create ephemeral `vpc:w55-r<N>` via Manager UI -> update lease (`POST .../lease`)
 *     -> switch to `"감사 영수증"` tab -> close via real `Escape` -> assert exact focus restoration
 *     & `#W52-10` (railSearch stays closed) -> purge `vpc:w55-r<N>` -> sync bridge ->
 *     assert `0` leftover `.egd-vpc-manager-backdrop` nodes & `0` leaked `.egd-vpc-host-pill`!
 *   - Pattern 1 (`(round - 1) % 5 === 1`, 12x) — `#egd-hud-vpc-body` Sibling Isolation Under
 *     Hostile Owner SSE Renders & HUD Tab Switching (`#W52-2` + `#W52R-3`):
 *     Switch to persistent `vpc:w55-soak` -> open Chat Drawer (`#egd-hud-vpc-body`) ->
 *     deliberately fire hostile owner `#egd-hud-body.textContent = ''` + mock owner DOM writes ->
 *     assert `.egd-vpc-chat-overlay` stays mounted & intact -> switch HUD to `'files'`
 *     -> trigger `state.vpcHost.syncFromBridge({ includeArchived: true })` -> assert `'files'` HUD
 *     stays visible (`#egd-hud-body.hidden === false`, `#egd-hud-vpc-body.hidden === true`) ->
 *     switch back to `'chat'` & `pc:owner` -> close HUD -> assert 0 owner DB mutations!
 *   - Pattern 2 (`(round - 1) % 5 === 2`, 12x) — 120-Message Sliding Window + Deterministic
 *     `rowid` Tie Ordering (`#W52-7` + `#W52R-6`):
 *     Append 10 messages/round (`120` total messages into 1 persistent thread on `vpc:w55-soak`
 *     via `POST /v1/vpc/sessions/vpc%3Aw55-soak/chat/messages`, including rapid same-ms bursts!).
 *     Once `>= 101` messages exist (R53 = 110, R58 = 120), fetch `?limit=100` -> assert exact 100
 *     latest messages (`#21..#120` at end!) in strict monotonically ascending order (ZERO dropped
 *     newer messages, ZERO reversed ties!), plus identical-seq `_egdesk_rowid` tie-breaker proof
 *     (`#W52R-6`), AND verify owner SQLite DB row counts & SHA-256 remain 100% untouched!
 *   - Pattern 3 (`(round - 1) % 5 === 3`, 12x) — Part II 4 Fixed Widgets + Entity Frame LOD Zoom
 *     Sweeps + 1-Shot `repairSuggestions` + Atomic `⌘Z`:
 *     Cycle through `compare:matrix` (long wrapped Korean headers), `chart` (`variant: 'kpi'`),
 *     6-rank serpentine `diagram:flow`, 6-rank branching `diagram:graph`, and settled `approval`
 *     via `POST /v1/desk/annotate` (zero raw `x/y`, `undoGroupId`) + companion widget -> bind into
 *     Entity Frame + magnetic connector -> smooth zoom sweep `1.0x -> 0.45x -> 1.25x -> 1.0x`
 *     (assert 0 `:root` churn / quantized scale / `contain: layout style` / frosted blur restored /
 *     0 console errors) -> verify `POST /v1/desk/visual-audit` `defectCount === 0` + 1-shot
 *     `repairSuggestions` alignment repair on even iterations -> atomic `⌘Z` cleanup -> assert `0`
 *     orphan cards, `0` orphan chrome items, `0` orphan Entity Frame nodes, `0` orphan connector SVG nodes!
 *   - Pattern 4 (`(round - 1) % 5 === 4`, 12x) — 6,000+ Receipt Broker Storm & Byte-Bounded `2 MiB`
 *     Compaction Soak (`#W52-6`):
 *     Issue 600 broker feeds per round (`7,200` total receipts, `> 3.0 MiB` raw traffic: Korean
 *     `targetLabel` `file_read` + `desk_inspect` + denied `desk_annotate`), triggering `>= 2` real
 *     atomic byte-bounded compactions on `dataDir/vpc-audit/audit-receipts.jsonl`.
 *     Assert after every compaction checkpoint: size strictly `<= 2 MiB` (`<= 1.6 MiB` right after
 *     compaction), `0600` permissions, `0` leftover `.tmp` files, and fast bounded `GET /v1/vpc/receipts?limit=50`!
 *
 * Hard Certification Assertions (Sampled at Baseline, R1, R10, R20, R30, R40, R50, R60):
 *   1. `0` uncaught Firefox window errors & `0` console `nsIScriptError` errors.
 *   2. DOM node stability: `R60 - R10 <= 10` (target `0` leak!) & `0` orphan modal/chat/chrome/frame/connector nodes.
 *   3. Post-warmup steady-state RSS bounds: `bridgeR60 - bridgeR20 < 24 MB` & `bridgeR60 < 280 MB`;
 *      `firefoxR60 - firefoxR10 < 128 MB`.
 *   4. Owner SQLite chat DB: 0 mutations across all 60 rounds (120 VPC messages + 7,200+ receipts!).
 *   5. Final `audit-receipts.jsonl` size `<= 2 MiB`, `0600`, `0` `.tmp` files, survives post-R60 Bridge cold restart!
 *
 * Telemetry JSON saved to:
 *   `$TMPDIR/wave55-part2-60round-endurance.json`
 *
 * Strict Isolation Guardrails:
 *   - NEVER touches live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or live user dirs.
 *   - Dynamic free loopback ports only; private `0700` temp dirs under TMPDIR.
 *   - Guaranteed teardown of all child processes & temp dirs verified in `finally`.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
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
const REPORT_JSON_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-')), 'wave55-part2-60round-endurance.json')

const OWNER_CHAT_DB_FILENAME = `chat-${createHash('sha256').update('local-desktop-v1').digest('hex')}.sqlite`
const FORBIDDEN_PORTS = new Set([...FORBIDDEN_MARIONETTE_PORTS, 2828, 39218, 39219, 39228, 39229])

const TOTAL_ROUNDS = 60
const CHECKPOINT_ROUNDS = new Set([1, 10, 20, 30, 40, 50, 60])
const REQUIRED_CHECKPOINTS = ['baseline', 'R1', 'R10', 'R20', 'R30', 'R40', 'R50', 'R60']

const PERSISTENT_VPC_ID = 'vpc:w55-soak'
const PERSISTENT_VPC_ENCODED = encodeURIComponent(PERSISTENT_VPC_ID)
const SOAK_THREAD_ID = 'thr-w55-soak-window-120'
const ROWID_TIE_THREAD_ID = 'thr-w55-rowid-tie-probe'

const TWO_MIB = 2 * 1024 * 1024
const COMPACT_POST_TARGET_MAX_BYTES = Math.ceil(1.6 * 1024 * 1024)

// 74 UTF-16 code units (<= 80 sanitizeReceiptTargetLabel cap), ~212 UTF-8 bytes of Korean targetLabel per file_read receipt!
const KOREAN_SOAK_DOC_NAME = '가상피씨_실시간_리소스브로커_감사영수증_이메가바이트_컴팩션_장문한글파일명_육십라운드_내구성_인증자료_원본검증문서_최종본_v55.txt'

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

function createPrivateTmpDir(prefix = 'wave55-p2-') {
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
    return { exists: false, bytes: 0, sha256: null, threadCount: 0, messageCount: 0, tableCounts: {} }
  }
  const digest = sha256FileIfExists(dbPath)
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true })
  try {
    const tableNames = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map(r => r.name)
    const tableCounts = {}
    for (const name of tableNames) {
      if (!/^[A-Za-z0-9_]+$/.test(name)) continue
      tableCounts[name] = Number(db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get()?.c || 0)
    }
    return {
      exists: true,
      bytes: digest?.bytes ?? 0,
      sha256: digest?.sha256 ?? null,
      threadCount: tableCounts.threads || 0,
      messageCount: tableCounts.messages || 0,
      tableCounts,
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

async function waitUntil(fn, { timeoutMs = 25000, intervalMs = 60, label = 'condition' } = {}) {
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

async function runWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor++
      if (idx >= items.length) return
      results[idx] = await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return results
}

function inspectAuditDir(auditDir, auditJsonlPath) {
  const entries = fs.existsSync(auditDir) ? fs.readdirSync(auditDir) : []
  const tmpFiles = entries.filter(name => name.endsWith('.tmp') || name.includes('.tmp'))
  const exists = fs.existsSync(auditJsonlPath)
  const stat = exists ? fs.lstatSync(auditJsonlPath) : null
  return {
    exists,
    sizeBytes: stat ? stat.size : 0,
    sizeMb: stat ? round2(stat.size / (1024 * 1024)) : 0,
    modeOctal: stat ? (stat.mode & 0o777) : null,
    ino: stat ? stat.ino : null,
    isRegularFile: stat ? (stat.isFile() && !stat.isSymbolicLink()) : false,
    tmpFiles,
  }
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave55-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave55-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = '1'
  env.EGDESK_VPC = '1'
  env.EGDESK_CALM_CONTENT_SURFACE = 'off'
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
  win.__w55UncaughtErrors = [];
  win.__w55ConsoleScriptErrors = [];
  win.addEventListener('error', (ev) => {
    try {
      win.__w55UncaughtErrors.push({
        type: 'error',
        message: String(ev?.message || ev?.error || 'unknown'),
        filename: String(ev?.filename || ''),
        lineno: Number(ev?.lineno || 0),
      });
    } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try {
      win.__w55UncaughtErrors.push({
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
          win.__w55ConsoleScriptErrors.push({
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
    'fs.sys.mjs': '// isolated wave55 test loader stub\n',
    'module_loader.mjs': '// isolated wave55 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave55 test loader stub\n',
    'utils.sys.mjs': '// isolated wave55 test loader stub\n',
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

async function launchRealOverlayFirefox({ profile, width = 1440, height = 900, bootTimeoutMs = 45000, watchdogMs = 480000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for Wave 55 real-Firefox 60-round endurance soak')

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
          id: 'wave55-keyboard',
          actions: keyActions,
        }],
      })
      await send('WebDriver:ReleaseActions').catch(() => {})
      await callChrome(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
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
      pressKey,
      syncOverlayFrames,
      close,
      getLogs: () => ({ stdout: stdoutTail, stderr: stderrTail }),
    }
  } catch (err) {
    await close()
    throw err
  }
}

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

// ============================================================================
// 3. Part II 5 Widget Archetype Spec Builders (Zero Raw x/y)
// ============================================================================

const PART2_WIDGET_ARCHETYPES = Object.freeze([
  'compare:matrix',
  'chart:kpi',
  'diagram:flow6',
  'diagram:graph6',
  'approval',
])

function buildPart2PrimaryWidgetSpec(archetype, round) {
  if (archetype === 'compare:matrix') {
    return {
      id: `w55-spec-r${round}-matrix`,
      widgetType: 'compare',
      variant: 'matrix',
      title: `R${round} 가상 PC · 멀티보드 무결성 비교표`,
      subtitle: '장문 한국어 헤더 줄바꿈 및 열 폭 안정화 실측',
      columns: [
        '실시간 가상 PC 리소스 브로커 지연시간 비교',
        '다중 보드 동시 격리 무결성 통과율',
      ],
      rows: [
        {
          label: `R${round} Part II 자동 검증`,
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
    }
  }

  if (archetype === 'chart:kpi') {
    return {
      id: `w55-spec-r${round}-kpi`,
      widgetType: 'chart',
      variant: 'kpi',
      title: `R${round} Part II 핵심 운영 KPI 지표`,
      subtitle: 'kpi 별칭 metrics 정규화 · 다중 줄 타일 자동 확장',
      items: [
        { label: '주간 자동화 시각 검증 통과율', value: '12,480,000원 (달성)', delta: '+18.4%p 초과 달성', tone: 'good' },
        { label: '다중 보드 세션 평균 전환 지연', value: '14.2ms / p99 28ms', caption: '기존 대비 42% 단축', tone: 'primary' },
        { label: '감사 로그 무결성 검증 건수', value: `R${round} · 1,248,920건`, delta: '누락 0건 동기화', tone: 'good' },
        { label: '승인 영수증 확인 응답 평균', value: '평균 4.8초 확정', delta: '재시도 100% 복구', tone: 'neutral' },
      ],
    }
  }

  if (archetype === 'diagram:flow6') {
    return {
      id: `w55-spec-r${round}-flow6`,
      widgetType: 'diagram',
      variant: 'flow',
      title: `R${round} 6단계 인과 검증 파이프라인`,
      subtitle: '6개 위상 랭크 서펜타인 배치 및 가독성 >= 11px 실측',
      nodes: [
        { id: 'r1', label: '1단계 요구명세', sublabel: '범위 확정', tone: 'neutral' },
        { id: 'r2', label: '2단계 격리구현', sublabel: '레인 분리', tone: 'primary' },
        { id: 'r3', label: '3단계 실측감사', sublabel: '게코 점검', tone: 'primary' },
        { id: 'r4', label: '4단계 자동복구', sublabel: '1-Shot 교정', tone: 'good' },
        { id: 'r5', label: '5단계 카나리', sublabel: '점진 배포', tone: 'warn' },
        { id: 'r6', label: '6단계 최종인증', sublabel: `R${round} 통과`, tone: 'good' },
      ],
      edges: [
        { from: 'r1', to: 'r2', label: '명세 전달' },
        { from: 'r2', to: 'r3', label: '빌드 산출' },
        { from: 'r3', to: 'r4', label: '결함 탐지' },
        { from: 'r4', to: 'r5', label: '복구 검증' },
        { from: 'r5', to: 'r6', label: '인증 승인' },
      ],
    }
  }

  if (archetype === 'diagram:graph6') {
    return {
      id: `w55-spec-r${round}-graph6`,
      widgetType: 'diagram',
      variant: 'graph',
      title: `R${round} 6계층 분기 아키텍처`,
      subtitle: '8노드 6랭크 분기 DAG 계층 배치 및 무충돌 점검',
      nodes: [
        { id: 'r0', label: '요청 수신', tone: 'neutral' },
        { id: 'r1a', label: '인증 검증', tone: 'primary' },
        { id: 'r1b', label: '캐시 조회', tone: 'primary' },
        { id: 'r2', label: '오케스트레이터', tone: 'neutral' },
        { id: 'r3a', label: 'DB 저장', tone: 'good' },
        { id: 'r3b', label: '감사 로그', tone: 'warn' },
        { id: 'r4', label: '이벤트 발행', tone: 'primary' },
        { id: 'r5', label: `R${round} 완료 알림`, tone: 'good' },
      ],
      edges: [
        { from: 'r0', to: 'r1a' },
        { from: 'r0', to: 'r1b' },
        { from: 'r1a', to: 'r2' },
        { from: 'r1b', to: 'r2' },
        { from: 'r2', to: 'r3a' },
        { from: 'r2', to: 'r3b' },
        { from: 'r3a', to: 'r4' },
        { from: 'r3b', to: 'r4' },
        { from: 'r4', to: 'r5' },
      ],
    }
  }

  return {
    id: `w55-spec-r${round}-approval`,
    widgetType: 'approval',
    title: `R${round} Part II 배포 최종 승인`,
    actionType: 'send-email',
    headline: `Wave 55 R${round} 인증 리포트를 배포 채널로 확정합니다`,
    targetLabel: 'release-cert@example.invalid',
    previewLines: [
      `검증 라운드: R${round} 내구성 소크 및 비동기 승인 확정`,
      '감사 결과: 실 파이어폭스 결함 0건',
    ],
    consequence: '승인 즉시 배포 인증 기록이 확정됩니다.',
    approveLabel: '승인하고 확정',
    cancelLabel: '반려',
  }
}

function buildPart2CompanionWidgetSpec(round) {
  return {
    id: `w55-spec-r${round}-companion`,
    widgetType: 'chart',
    variant: 'bar',
    title: `R${round} 내구성 보조 지표`,
    subtitle: '프레임 결속 · 정렬 교정 · 고아 0건 확인',
    unit: '%',
    max: 100,
    items: [
      { label: 'DOM 안정성', value: 100, valueText: '100%', caption: '누수 0건', tone: 'good' },
      { label: '시각 감사 통과', value: 100, valueText: '100%', caption: `R${round} 결함 0건`, tone: 'primary' },
    ],
  }
}

// ============================================================================
// 4. Checkpoint Sampler
// ============================================================================

async function sampleCheckpointMetrics({ label, round, firefox, bridge, auditDir, auditJsonlPath, ownerDbPath }) {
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
    const hud = document.getElementById('egd-hud')
    const pillButtons = Array.from(document.querySelectorAll('#egd-desk-rail .egd-vpc-host-pill .egd-vpc-host-pill-btn'))
      .map(b => b.getAttribute('data-vpc-host-id') || '')

    return {
      domNodes: document.querySelectorAll('*').length,
      canvasCards: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
      widgetCards: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
      chromeItems: chromeItems.length,
      orphanChromeItems,
      entityFrameDomNodes: entityFrameEls.length,
      entityFrameStoreCount,
      connectorSvgEls: connSvgEls.length,
      connectorSvgPaths: connSvgNonDefPaths.length,
      connectorRubberPathD: rubberPathD,
      connectorLabelPills: connPills.length,
      connectorStoreCount: connStoreCount,
      vpcManagerBackdrops: document.querySelectorAll('.egd-vpc-manager-backdrop').length,
      vpcManagerPanels: document.querySelectorAll('.egd-vpc-manager-panel').length,
      vpcChatOverlays: document.querySelectorAll('.egd-vpc-chat-overlay').length,
      vpcHostPills: document.querySelectorAll('.egd-vpc-host-pill').length,
      vpcHostPillButtons: pillButtons,
      vpcActiveHost: window.__egdesk?.state?.vpcHost?.getActiveHost?.() || null,
      hudHidden: Boolean(hud && hud.classList.contains('egd-hud-hidden')),
      minimapOpen: Boolean(document.getElementById('egd-desk-minimap')),
      railSearchOpen: window.__egdesk?.state?.railSearch?.open === true || Boolean(document.getElementById('egd-rail-search-results')),
      cameraZoom: Number.isFinite(window.__egdesk?.state?.zoom) ? Math.round(window.__egdesk.state.zoom * 1000) / 1000 : null,
      uncaughtErrors: (window.__w55UncaughtErrors || []).length,
      consoleScriptErrors: (window.__w55ConsoleScriptErrors || []).length,
      subtreeCounts: {
        canvasViewport: countIn('#egd-canvas-viewport'),
        canvasLayer: countIn('#egd-canvas-layer'),
        chromeLayer: countIn('#egd-card-chrome-layer'),
        entityFramesLayer: countIn('#egd-entity-frames-layer'),
        connectorsLayer: countIn('#egd-canvas-connectors-layer'),
        deskRail: countIn('#egd-desk-rail'),
        dock: countIn('#egd-dock'),
        hud: countIn('#egd-hud'),
        hudBody: countIn('#egd-hud-body'),
        hudVpcBody: countIn('#egd-hud-vpc-body'),
      },
    }
  })

  const bridgeRssKb = readProcessRssKb(bridge.pid)
  const firefoxRssKb = readProcessRssKb(firefox.pid)
  const runnerRssKb = Math.round(process.memoryUsage().rss / 1024)
  const auditFile = inspectAuditDir(auditDir, auditJsonlPath)
  const ownerDb = inspectSqliteThreadMessageCounts(ownerDbPath)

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
    auditFile,
    ownerDb: {
      exists: ownerDb.exists,
      threadCount: ownerDb.threadCount,
      messageCount: ownerDb.messageCount,
      bytes: ownerDb.bytes,
    },
  }
}

// ============================================================================
// 5. Wave 55 Main Certification Test — 60 Interleaved Part II Chaos Rounds
// ============================================================================

test(
  'Wave 55: Real Headless Firefox (1440x900) + Bridge 60-Round Extended Part II Interleaved Chaos Endurance, 2 MiB Compaction Soak & 120-Message Sliding Window Certification',
  { timeout: 420000 },
  async (t) => {
    const suiteStartMs = Date.now()
    const tempRoot = createPrivateTmpDir('wave55-p2-')
    const dataDir = path.join(tempRoot, 'bridge-data')
    const leasedDir = path.join(tempRoot, 'leased-docs')
    fs.mkdirSync(dataDir, { mode: 0o700 })
    fs.mkdirSync(leasedDir, { mode: 0o700 })

    const koreanDocPath = path.join(leasedDir, KOREAN_SOAK_DOC_NAME)
    fs.writeFileSync(
      koreanDocPath,
      'Wave 55 가상 PC 리소스 브로커 2 MiB 컴팩션 내구성 소크 검증 문서 (한국어 targetLabel 무결성 확인).\n',
      { mode: 0o600 },
    )

    const auditDir = path.join(dataDir, 'vpc-audit')
    const auditJsonlPath = path.join(auditDir, 'audit-receipts.jsonl')
    const ownerDbPath = path.join(dataDir, 'chat', OWNER_CHAT_DB_FILENAME)

    let profile = null
    let bridge = null
    let bridge2 = null
    let firefox = null
    const spawnedBridgeProcs = []

    const checkpoints = {}
    const perRoundRecords = []
    const latenciesByPattern = { 0: [], 1: [], 2: [], 3: [], 4: [] }
    const allLatenciesMs = []
    const patternCounts = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 }
    const receiptsApiLatenciesMs = []
    const compactionEvents = []

    const soakOracleMessages = []
    let totalReceiptsIssued = 0
    let totalEstimatedRawReceiptBytes = 0
    let lastObservedAuditIno = null
    let lastObservedAuditSize = 0
    let bridgeBootMs = 0
    let ffBootMs = 0
    let bridgePort = 0
    let bootState = null
    let postRestartSummary = null

    const writeTelemetryReport = (extra = {}) => {
      fs.mkdirSync(path.dirname(REPORT_JSON_PATH), { recursive: true })
      const r1 = checkpoints.R1 || null
      const r10 = checkpoints.R10 || null
      const r20 = checkpoints.R20 || null
      const r60 = checkpoints.R60 || null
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
          r60MinusR10: (r60 && r10) ? (r60.dom.domNodes - r10.dom.domNodes) : null,
          r60MinusR1: (r60 && r1) ? (r60.dom.domNodes - r1.dom.domNodes) : null,
          r60MinusBaseline: (r60 && base) ? (r60.dom.domNodes - base.dom.domNodes) : null,
        },
        rssDeltaMb: {
          bridgeR60MinusR20: (r60?.rss?.bridgeRssKb && r20?.rss?.bridgeRssKb)
            ? round2((r60.rss.bridgeRssKb - r20.rss.bridgeRssKb) / 1024)
            : null,
          bridgeR60Mb: r60?.rss?.bridgeRssMb ?? null,
          firefoxR60MinusR10: (r60?.rss?.firefoxRssKb && r10?.rss?.firefoxRssKb)
            ? round2((r60.rss.firefoxRssKb - r10.rss.firefoxRssKb) / 1024)
            : null,
          firefoxR60Mb: r60?.rss?.firefoxRssMb ?? null,
        },
        slidingWindow: {
          soakThreadId: SOAK_THREAD_ID,
          totalAppendedMessages: soakOracleMessages.length,
          rowidTieThreadId: ROWID_TIE_THREAD_ID,
        },
        compactionSoak: {
          totalReceiptsIssued,
          estimatedRawReceiptBytes: totalEstimatedRawReceiptBytes,
          estimatedRawReceiptMb: round2(totalEstimatedRawReceiptBytes / (1024 * 1024)),
          compactionCount: compactionEvents.length,
          compactionEvents,
          receiptsGetLatencyMs: {
            samples: receiptsApiLatenciesMs.length,
            p50: percentile(receiptsApiLatenciesMs, 50),
            p95: percentile(receiptsApiLatenciesMs, 95),
            max: receiptsApiLatenciesMs.length ? round2(Math.max(...receiptsApiLatenciesMs)) : 0,
          },
        },
        postRestartVerification: postRestartSummary,
        totalElapsedMs: Date.now() - suiteStartMs,
      }

      const payload = {
        wave: 'Wave 55 (Part II 60-Round Extended Endurance & 2 MiB Compaction Soak)',
        generatedAt: new Date().toISOString(),
        boot: {
          bridgeBootMs,
          firefoxBootMs: ffBootMs,
          bridgePort,
          designVirtualOn: bootState?.designVirtualOn ?? null,
        },
        summary,
        checkpoints,
        rounds: perRoundRecords,
        ...extra,
      }
      fs.writeFileSync(REPORT_JSON_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8')
    }

    const teardown = async () => {
      const ffProc = firefox?.proc || null
      try { await firefox?.close() } catch {}
      try { await bridge2?.stop() } catch {}
      try { await bridge?.stop() } catch {}

      removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
      removeDirIfOwned(tempRoot, ['wave55-p2-'])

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
      bridgePort = await reserveFreeLoopbackPort()
      const appServerPort = await reserveFreeLoopbackPort(new Set([bridgePort]))
      const loaderDir = writeIsolatedLoaderDir(tempRoot)
      const prepared = prepareIsolatedOverlayProfile({ loaderDir, bridgePort })
      profile = prepared.profile

      prepareOntologyProfileBinding({ profilePath: profile, dataDir })

      const bridgeStartMs = Date.now()
      bridge = await spawnIsolatedBridge({
        dataDir,
        bridgePort,
        appServerPort,
        firefoxProfile: profile,
      })
      bridgeBootMs = Date.now() - bridgeStartMs
      spawnedBridgeProcs.push(bridge.child)

      assert.equal(bridge.health?.ok, true, 'Isolated bridge must report ok: true')
      assert.equal(bridge.health?.deskTools, true, 'Isolated bridge must have EGDESK_DESK_TOOLS=1 active')
      assert.equal(bridge.health?.vpc?.ready, true, 'Isolated bridge must have EGDESK_VPC=1 ready')

      const ffStartMs = Date.now()
      firefox = await launchRealOverlayFirefox({ profile, width: 1440, height: 900, watchdogMs: 480000 })

      bootState = await waitUntil(async () => {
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
            hasVpcHost: Boolean(
              egd.state?.vpcHost?.syncFromBridge
              && egd.state?.vpcHost?.openManager
              && egd.state?.vpcHost?.chatView?.syncDrawer,
            ),
            hasDeskTools: Boolean(egd.state?.deskTools?.execute && egd.state?.deskTools?.inspect),
            hasEntityFrames: Boolean(egd.state?.entityFrames?.promoteSubject),
            hasConnectors: Boolean(egd.state?.canvasConnectors?.add),
            hasUndoRedo: typeof egd.state?.undoCanvasLayout === 'function' && typeof egd.state?.redoCanvasLayout === 'function',
          }
        }, bridgePort)
      }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox full overlay boot + live SSE ready' })
      ffBootMs = Date.now() - ffStartMs

      assert.equal(bootState.designVirtualOn, true)
      assert.equal(bootState.hasVpcHost, true)
      assert.equal(bootState.hasDeskTools, true)
      assert.equal(bootState.hasEntityFrames, true)
      assert.equal(bootState.hasConnectors, true)
      assert.equal(bootState.hasUndoRedo, true)

      // Enter Desk cleanly & clear any initial browser card
      await firefox.callChrome(async () => {
        window.__egdesk.surface.enterDesk()
        for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))) {
          try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
        }
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      await waitUntil(async () => {
        const st = await firefox.callChrome(() => window.__egdesk.deskSession.storeStatus())
        return st?.ready === true ? st : null
      }, { timeoutMs: 15000, intervalMs: 100, label: 'Desk store handshake ready' })

      // Probe current owner board ID (both Firefox state.agenda.activeAgendaId and Bridge /v1/desk/current)
      // so vpc:w55-soak lease grants exact board scope for desk_inspect
      const ownerInspectBoot = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/desk/inspect')
      assert.equal(ownerInspectBoot.status, 200, `Boot owner GET /v1/desk/inspect failed: ${ownerInspectBoot.text}`)
      const deskCurrentBoot = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/desk/current')
      const ffAgendaId = await firefox.callChrome(() => window.__egdesk?.state?.agenda?.activeAgendaId || null)
      const leasedBoardIds = [...new Set([
        ownerInspectBoot.json?.board?.id,
        ownerInspectBoot.json?.boardId,
        deskCurrentBoot.json?.state?.agenda?.id,
        deskCurrentBoot.json?.state?.desk?.activeAgendaId,
        deskCurrentBoot.json?.agenda?.id,
        ffAgendaId,
        'agenda-default',
        'default',
        'board-w55-soak',
      ].filter(v => typeof v === 'string' && v.trim()))]

      // Snapshot Owner SQLite chat DB baseline AFTER initial loadLocalHistory settles
      const ownerThreadsBaselineRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/chat/history/threads?limit=50')
      assert.equal(ownerThreadsBaselineRes.status, 200, `Baseline /chat/history/threads failed: ${ownerThreadsBaselineRes.text}`)
      const ownerThreadsBaselineCount = Array.isArray(ownerThreadsBaselineRes.json?.threads)
        ? ownerThreadsBaselineRes.json.threads.length
        : 0
      const ownerDbBaseline = inspectSqliteThreadMessageCounts(ownerDbPath)

      const assertOwnerDbUntouched = async (ctxLabel) => {
        const nowDb = inspectSqliteThreadMessageCounts(ownerDbPath)
        const nowThreadsRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/chat/history/threads?limit=50')
        assert.equal(nowThreadsRes.status, 200, `${ctxLabel}: /chat/history/threads failed`)
        const nowThreadsCount = Array.isArray(nowThreadsRes.json?.threads) ? nowThreadsRes.json.threads.length : 0
        assert.equal(nowThreadsCount, ownerThreadsBaselineCount, `${ctxLabel}: Owner /chat/history/threads count mutated!`)
        assert.equal(nowDb.threadCount, ownerDbBaseline.threadCount, `${ctxLabel}: Owner SQLite threadCount mutated!`)
        assert.equal(nowDb.messageCount, ownerDbBaseline.messageCount, `${ctxLabel}: Owner SQLite messageCount mutated!`)
        if (ownerDbBaseline.exists) {
          assert.equal(nowDb.sha256, ownerDbBaseline.sha256, `${ctxLabel}: Owner chat-*.sqlite SHA-256 mutated!`)
        }
      }

      // Create the persistent soak VPC session (`vpc:w55-soak`) used across Patterns 1, 2, 4
      const createSoakVpc = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: PERSISTENT_VPC_ID,
        label: 'Wave55 내구성 소크 PC',
        agentProfileId: 'w55-soak-agent',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: {
          allowTools: ['file_read', 'desk_inspect', 'ontology_read', 'ontology_propose'],
          allowPaths: [leasedDir],
          allowBoardIds: leasedBoardIds,
        },
      })
      assert.equal(createSoakVpc.status, 201, `Create ${PERSISTENT_VPC_ID} failed: ${createSoakVpc.text}`)
      assert.equal(createSoakVpc.json?.session?.vpcId, PERSISTENT_VPC_ID)

      // Sync persistent soak VPC into Firefox top rail
      const initSync = await firefox.callChrome(async () => {
        const res = await window.__egdesk.state.vpcHost.syncFromBridge()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return {
          ok: res?.ok === true,
          mounted: res?.mounted === true,
          activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
          pillCount: document.querySelectorAll('.egd-vpc-host-pill').length,
          pillHosts: Array.from(document.querySelectorAll('.egd-vpc-host-pill .egd-vpc-host-pill-btn'))
            .map(b => b.getAttribute('data-vpc-host-id')),
        }
      })
      assert.equal(initSync.ok, true)
      assert.equal(initSync.mounted, true)
      assert.equal(initSync.activeHost, OWNER_HOST_ID)
      assert.equal(initSync.pillCount, 1)
      assert.deepEqual(initSync.pillHosts, [OWNER_HOST_ID, PERSISTENT_VPC_ID])

      // Sample baseline checkpoint
      const baseline = await sampleCheckpointMetrics({
        label: 'baseline',
        round: 0,
        firefox,
        bridge,
        auditDir,
        auditJsonlPath,
        ownerDbPath,
      })
      checkpoints.baseline = baseline
      assert.equal(baseline.dom.canvasCards, 0)
      assert.equal(baseline.dom.chromeItems, 0)
      assert.equal(baseline.dom.entityFrameDomNodes, 0)
      assert.equal(baseline.dom.connectorSvgEls, 0)
      assert.equal(baseline.dom.vpcManagerBackdrops, 0)
      assert.equal(baseline.dom.vpcChatOverlays, 0)
      assert.equal(baseline.dom.vpcHostPills, 1)
      assert.equal(baseline.dom.uncaughtErrors, 0)
      assert.equal(baseline.dom.consoleScriptErrors, 0)

      // ======================================================================
      // MAIN 60-ROUND INTERLEAVED CHAOS LOOP (5 Patterns x 12 Iterations)
      // ======================================================================
      for (let round = 1; round <= TOTAL_ROUNDS; round++) {
        const pattern = (round - 1) % 5
        const iter = Math.floor((round - 1) / 5) // 0..11
        const t0 = performance.now()
        let detail = {}

        // --------------------------------------------------------------------
        // PATTERN 0 (12x): VPC Manager Modal Lifecycle & Zero-Leak Stress
        // --------------------------------------------------------------------
        if (pattern === 0) {
          const ephSlug = `w55-r${round}`
          const ephVpcId = `vpc:${ephSlug}`
          const ephEncoded = encodeURIComponent(ephVpcId)

          // Focus a deterministic rail control BEFORE pressing ⌘K so we certify exact focus restoration!
          const openModalRes = await firefox.callChrome(async () => {
            const triggerBtn = document.querySelector('#egd-desk-rail .egd-rail-switcher')
            if (!triggerBtn) throw new Error('Missing #egd-desk-rail .egd-rail-switcher')
            triggerBtn.focus({ preventScroll: true })
            const focusedBeforeCmdK = document.activeElement === triggerBtn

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
            input.value = '가상 PC'
            input.dispatchEvent(new Event('input', { bubbles: true }))
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

            const rows = Array.from(document.querySelectorAll('#egd-rail-search-results .egd-rail-search-result'))
            const vpcRow = rows.find(r => String(r.textContent || '').includes('가상 PC 관리')) || null
            if (!vpcRow) {
              return { focusedBeforeCmdK, foundVpcRow: false, rows: rows.map(r => r.textContent) }
            }
            vpcRow.click()
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            return {
              focusedBeforeCmdK,
              foundVpcRow: true,
              managerOpen: window.__egdesk.state.vpcHost.isManagerOpen(),
            }
          })
          assert.equal(openModalRes.focusedBeforeCmdK, true, `R${round} P0 pre-⌘K rail switcher must hold focus`)
          assert.equal(openModalRes.foundVpcRow, true, `R${round} P0 "가상 PC 관리" must appear in ⌘K results`)
          assert.equal(openModalRes.managerOpen, true, `R${round} P0 manager modal must open`)

          // Wait for panel to finish initial render, then switch to "+ 새 가상 PC" tab and create vpc:w55-r<N>
          await waitUntil(async () => {
            return firefox.callChrome(() => Boolean(document.querySelector('.egd-vpc-manager-panel .egd-vpc-manager-tab[data-vpc-tab="create"]')))
          }, { timeoutMs: 10000, intervalMs: 50, label: `R${round} P0 manager create tab` })

          await firefox.callChrome(async (slug, labelText) => {
            const createTab = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="create"]')
            createTab.click()
            await new Promise(r => requestAnimationFrame(r))
            const form = document.querySelector('.egd-vpc-create-form')
            if (!form) throw new Error('Missing .egd-vpc-create-form')
            form.querySelector('input[name="label"]').value = labelText
            form.querySelector('input[name="slug"]').value = slug
            form.querySelector('input[name="agentProfileId"]').value = `w55-ephemeral-r${slug}`
            const wanted = new Set(['file_read', 'desk_inspect'])
            for (const cb of Array.from(form.querySelectorAll('input[type="checkbox"][name="allowTools"]'))) {
              cb.checked = wanted.has(cb.value)
            }
            form.querySelector('button[type="submit"]').click()
          }, ephSlug, `임시 소크 PC R${round}`)

          // Wait until ephemeral VPC is created on Bridge & rendered in Sessions tab
          await waitUntil(async () => {
            return firefox.callChrome((targetId) => {
              const card = document.querySelector(`.egd-vpc-session-card[data-vpc-id="${CSS.escape(targetId)}"]`)
              const pillBtn = document.querySelector(`#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="${CSS.escape(targetId)}"]`)
              return Boolean(card && pillBtn)
            }, ephVpcId)
          }, { timeoutMs: 12000, intervalMs: 60, label: `R${round} P0 ephemeral ${ephVpcId} created` })

          // Update lease via POST /v1/vpc/sessions/:id/lease
          const leaseRes = await bridgeJsonRequest(
            bridge.baseUrl,
            'POST',
            `/v1/vpc/sessions/${ephEncoded}/lease`,
            {
              lease: {
                allowTools: ['file_read', 'desk_inspect', 'ontology_read'],
                allowBoardIds: leasedBoardIds,
              },
            },
          )
          assert.equal(leaseRes.status, 200, `R${round} P0 lease update failed: ${leaseRes.text}`)
          assert.equal(leaseRes.json?.ok, true)
          assert.ok((leaseRes.json?.session?.leaseRevision || 0) >= 2, `R${round} P0 leaseRevision must increment`)

          // Switch to "감사 영수증" tab inside modal and wait for tab render
          const receiptsTabCheck = await firefox.callChrome(async () => {
            const tab = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="receipts"]')
            if (!tab) throw new Error('Missing 감사 영수증 tab')
            tab.click()
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            return {
              selected: tab.getAttribute('aria-selected'),
              backdropCount: document.querySelectorAll('.egd-vpc-manager-backdrop').length,
            }
          })
          assert.equal(receiptsTabCheck.selected, 'true')
          assert.equal(receiptsTabCheck.backdropCount, 1)

          // Wait briefly for receipts tab fetch to complete cleanly before Escape dismiss
          await waitUntil(async () => {
            return firefox.callChrome(() => {
              const body = document.querySelector('.egd-vpc-manager-panel .egd-vpc-manager-body')
              return Boolean(body && (body.querySelector('.egd-vpc-receipts-table') || body.querySelector('.egd-vpc-manager-empty')))
            })
          }, { timeoutMs: 10000, intervalMs: 50, label: `R${round} P0 receipts tab content rendered` })

          // Close modal via REAL Escape key (Marionette WebDriver:PerformActions)
          await firefox.pressKey('Escape')

          const postEscCheck = await firefox.callChrome(() => {
            const switcher = document.querySelector('#egd-desk-rail .egd-rail-switcher')
            const searchPanel = document.getElementById('egd-rail-search-results')
            return {
              managerOpen: window.__egdesk.state.vpcHost.isManagerOpen(),
              backdrops: document.querySelectorAll('.egd-vpc-manager-backdrop').length,
              panels: document.querySelectorAll('.egd-vpc-manager-panel').length,
              focusRestoredExact: Boolean(switcher && document.activeElement === switcher),
              activeTag: document.activeElement?.tagName || null,
              activeClass: document.activeElement?.className || '',
              railSearchOpen: Boolean(window.__egdesk.state.railSearch?.open),
              searchPanelConnected: Boolean(searchPanel && searchPanel.isConnected && !searchPanel.hidden),
            }
          })
          assert.equal(postEscCheck.managerOpen, false, `R${round} P0 Escape must close VPC Manager`)
          assert.equal(postEscCheck.backdrops, 0, `R${round} P0 must leave 0 .egd-vpc-manager-backdrop nodes`)
          assert.equal(postEscCheck.panels, 0, `R${round} P0 must leave 0 .egd-vpc-manager-panel nodes`)
          assert.equal(
            postEscCheck.focusRestoredExact,
            true,
            `R${round} P0 Escape MUST restore exact focus to pre-⌘K rail switcher (got ${postEscCheck.activeTag}.${postEscCheck.activeClass})`,
          )
          assert.equal(postEscCheck.railSearchOpen, false, `R${round} P0 #W52-10: railSearch must NOT re-open on modal Escape`)
          assert.equal(postEscCheck.searchPanelConnected, false, `R${round} P0 #W52-10: #egd-rail-search-results must NOT re-open`)

          // Purge ephemeral vpc:w55-r<N> and re-sync bridge -> assert 0 leaked pills/buttons!
          const purgeRes = await bridgeJsonRequest(
            bridge.baseUrl,
            'POST',
            `/v1/vpc/sessions/${ephEncoded}/purge`,
            { reason: `wave55_p0_r${round}_ephemeral_purge` },
          )
          assert.equal(purgeRes.status, 200, `R${round} P0 purge ${ephVpcId} failed: ${purgeRes.text}`)
          assert.equal(purgeRes.json?.purged, true)
          assert.equal(purgeRes.json?.notice, VPC_PURGED_SOURCE_NOTICE)

          const postPurgeSync = await firefox.callChrome(async (purgedId, persistId) => {
            const synced = await window.__egdesk.state.vpcHost.syncFromBridge()
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const pills = document.querySelectorAll('.egd-vpc-host-pill')
            const btns = Array.from(document.querySelectorAll('#egd-desk-rail .egd-vpc-host-pill .egd-vpc-host-pill-btn'))
              .map(b => b.getAttribute('data-vpc-host-id'))
            return {
              syncedOk: synced?.ok === true,
              backdrops: document.querySelectorAll('.egd-vpc-manager-backdrop').length,
              pillCount: pills.length,
              pillHosts: btns,
              hasPurgedBtn: btns.includes(purgedId),
              hasPersistBtn: btns.includes(persistId),
              activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
            }
          }, ephVpcId, PERSISTENT_VPC_ID)

          assert.equal(postPurgeSync.syncedOk, true)
          assert.equal(postPurgeSync.backdrops, 0)
          assert.equal(postPurgeSync.pillCount, 1, `R${round} P0 must have exact 1 .egd-vpc-host-pill (only persistent soak VPC remains)`)
          assert.equal(postPurgeSync.hasPurgedBtn, false, `R${round} P0 purged ${ephVpcId} pill button MUST be gone`)
          assert.equal(postPurgeSync.hasPersistBtn, true, `R${round} P0 persistent ${PERSISTENT_VPC_ID} must remain`)
          assert.deepEqual(postPurgeSync.pillHosts, [OWNER_HOST_ID, PERSISTENT_VPC_ID])
          assert.equal(postPurgeSync.activeHost, OWNER_HOST_ID)

          detail = { ephVpcId, leaseRevision: leaseRes.json?.session?.leaseRevision }
        }

        // --------------------------------------------------------------------
        // PATTERN 1 (12x): #egd-hud-vpc-body Sibling Isolation Under Hostile
        //                  Owner SSE Renders & HUD Tab Switching (#W52-2 + #W52R-3)
        // --------------------------------------------------------------------
        else if (pattern === 1) {
          // Switch active host to persistent vpc:w55-soak & open Chat Drawer (#egd-hud-vpc-body)
          await firefox.callChrome(async (targetHost) => {
            const vpcPillBtn = document.querySelector(`#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="${CSS.escape(targetHost)}"]`)
            if (!vpcPillBtn) throw new Error(`Missing rail pill button for ${targetHost}`)
            vpcPillBtn.click()
            await new Promise(r => requestAnimationFrame(r))
            const hud = document.getElementById('egd-hud')
            if (!hud || hud.classList.contains('egd-hud-hidden') || window.__egdesk.state.hudApp !== 'chat') {
              const dockChat = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
              if (!dockChat) throw new Error('Missing #egd-dock chat button')
              dockChat.click()
            }
          }, PERSISTENT_VPC_ID)

          // Wait until #egd-hud-vpc-body & .egd-vpc-chat-overlay mount
          await waitUntil(async () => {
            return firefox.callChrome((targetHost) => {
              const hud = document.getElementById('egd-hud')
              const hudBody = document.getElementById('egd-hud-body')
              const vpcBody = document.getElementById('egd-hud-vpc-body')
              const overlay = vpcBody?.querySelector(`.egd-vpc-chat-overlay[data-vpc-host-id="${CSS.escape(targetHost)}"]`)
              return Boolean(
                hud && !hud.classList.contains('egd-hud-hidden')
                && hudBody && hudBody.hidden
                && vpcBody && !vpcBody.hidden
                && overlay && overlay.isConnected,
              )
            }, PERSISTENT_VPC_ID)
          }, { timeoutMs: 12000, intervalMs: 60, label: `R${round} P1 VPC chat drawer mounted` })

          // #W52-2: Deliberately fire hostile owner #egd-hud-body.textContent = '' + mock owner DOM writes!
          const hostileProof = await firefox.callChrome(async (rNum, targetHost) => {
            const hudBody = document.getElementById('egd-hud-body')
            const vpcBody = document.getElementById('egd-hud-vpc-body')
            const overlayBefore = vpcBody.querySelector('.egd-vpc-chat-overlay')
            if (!overlayBefore) throw new Error('Missing .egd-vpc-chat-overlay before hostile owner writes')

            // Simulate 5 rapid hostile owner SSE full re-renders wiping #egd-hud-body
            for (let burst = 0; burst < 5; burst += 1) {
              hudBody.textContent = ''
              const fakeOwnerWrap = document.createElement('div')
              fakeOwnerWrap.className = 'w55-hostile-owner-sse-render'
              fakeOwnerWrap.textContent = `Hostile owner SSE render R${rNum}#${burst}`
              hudBody.appendChild(fakeOwnerWrap)
            }
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

            const overlayAfter = vpcBody.querySelector('.egd-vpc-chat-overlay')
            return {
              sameOverlayIdentity: overlayBefore === overlayAfter,
              overlayConnected: Boolean(overlayAfter && overlayAfter.isConnected),
              overlayHostId: overlayAfter?.getAttribute('data-vpc-host-id') || null,
              vpcBodyHidden: Boolean(vpcBody.hidden),
              hudBodyHidden: Boolean(hudBody.hidden),
              vpcHasHostileLeak: (vpcBody.textContent || '').includes('Hostile owner SSE render'),
              hostileNodesInOwnerBody: hudBody.querySelectorAll('.w55-hostile-owner-sse-render').length,
              vpcOverlayCount: document.querySelectorAll('.egd-vpc-chat-overlay').length,
            }
          }, round, PERSISTENT_VPC_ID)

          assert.equal(hostileProof.sameOverlayIdentity, true, `R${round} P1 #W52-2: .egd-vpc-chat-overlay DOM node MUST NOT be clobbered by hostile owner #egd-hud-body wipes`)
          assert.equal(hostileProof.overlayConnected, true)
          assert.equal(hostileProof.overlayHostId, PERSISTENT_VPC_ID)
          assert.equal(hostileProof.vpcBodyHidden, false)
          assert.equal(hostileProof.hudBodyHidden, true)
          assert.equal(hostileProof.vpcHasHostileLeak, false, `R${round} P1 #W52-2: Hostile owner DOM text MUST NEVER bleed into #egd-hud-vpc-body`)
          assert.equal(hostileProof.vpcOverlayCount, 1)

          // #W52R-3: Switch HUD to 'files' (mirroring toggleHUD('files', '파일')) ->
          //          trigger state.vpcHost.syncFromBridge({ includeArchived: true }) ->
          //          assert 'files' HUD stays visible (#egd-hud-body.hidden===false, #egd-hud-vpc-body.hidden===true)!
          const filesTabProof = await firefox.callChrome(async (rNum) => {
            const hud = document.getElementById('egd-hud')
            const hudBody = document.getElementById('egd-hud-body')
            const vpcBody = document.getElementById('egd-hud-vpc-body')

            // Mirror exact toggleHUD('files', '파일') teardown + mount semantics
            hudBody._codexCleanup?.()
            window.__egdesk.state.hudOpen = true
            window.__egdesk.state.hudApp = 'files'
            hud.dataset.app = 'files'
            hud.classList.remove('egd-hud-hidden')
            const titleEl = hud.querySelector('.egd-hud-title')
            if (titleEl) titleEl.textContent = '파일'
            hudBody.textContent = ''
            const marker = document.createElement('div')
            marker.id = `w55-files-hud-marker-r${rNum}`
            marker.className = 'w55-files-hud-marker'
            marker.textContent = `파일 HUD 유지 확인 R${rNum}`
            hudBody.appendChild(marker)
            vpcBody.hidden = true
            hudBody.hidden = false

            const syncRes = await window.__egdesk.state.vpcHost.syncFromBridge({ includeArchived: true })
            const drawerRes = await window.__egdesk.state.vpcHost.chatView.syncDrawer()
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

            return {
              syncOk: Boolean(syncRes?.ok),
              drawerHiddenByHudApp: drawerRes?.hiddenByHudApp || null,
              hudBodyHidden: Boolean(hudBody.hidden),
              vpcBodyHidden: Boolean(vpcBody.hidden),
              markerConnected: Boolean(document.getElementById(`w55-files-hud-marker-r${rNum}`)?.isConnected),
              hudApp: window.__egdesk.state.hudApp,
            }
          }, round)

          assert.equal(filesTabProof.syncOk, true)
          assert.equal(filesTabProof.drawerHiddenByHudApp, 'files', `R${round} P1 #W52R-3: syncDrawer must yield to active files HUD`)
          assert.equal(filesTabProof.hudBodyHidden, false, `R${round} P1 #W52R-3: #egd-hud-body.hidden MUST remain false`)
          assert.equal(filesTabProof.vpcBodyHidden, true, `R${round} P1 #W52R-3: #egd-hud-vpc-body.hidden MUST remain true`)
          assert.equal(filesTabProof.markerConnected, true, `R${round} P1 #W52R-3: files HUD content must stay connected across syncFromBridge`)

          // Switch back to 'chat' (real Dock click -> toggleHUD('chat', '대화')) -> verify VPC chat returns ->
          // switch back to pc:owner -> close HUD cleanly!
          const restoreProof = await firefox.callChrome(async (ownerId) => {
            const dockChat = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
            dockChat.click()
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

            const vpcVisibleOnChatReturn = !document.getElementById('egd-hud-vpc-body')?.hidden
            const ownerHiddenOnChatReturn = Boolean(document.getElementById('egd-hud-body')?.hidden)

            const ownerPillBtn = document.querySelector(`#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="${CSS.escape(ownerId)}"]`)
            ownerPillBtn.click()
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

            const hud = document.getElementById('egd-hud')
            if (hud && !hud.classList.contains('egd-hud-hidden')) {
              hud.querySelector('.egd-hud-close')?.click()
              await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            }

            return {
              vpcVisibleOnChatReturn,
              ownerHiddenOnChatReturn,
              activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
              hudHidden: Boolean(document.getElementById('egd-hud')?.classList.contains('egd-hud-hidden')),
              vpcBodyHidden: Boolean(document.getElementById('egd-hud-vpc-body')?.hidden),
              hudBodyHidden: Boolean(document.getElementById('egd-hud-body')?.hidden),
              remainingOverlays: document.querySelectorAll('.egd-vpc-chat-overlay').length,
              leftoverHostileNodes: document.querySelectorAll('.w55-hostile-owner-sse-render, .w55-files-hud-marker').length,
            }
          }, OWNER_HOST_ID)

          assert.equal(restoreProof.vpcVisibleOnChatReturn, true, `R${round} P1 returning to chat HUD must re-show #egd-hud-vpc-body`)
          assert.equal(restoreProof.ownerHiddenOnChatReturn, true)
          assert.equal(restoreProof.activeHost, OWNER_HOST_ID)
          assert.equal(restoreProof.hudHidden, true)
          assert.equal(restoreProof.vpcBodyHidden, true)
          assert.equal(restoreProof.hudBodyHidden, false)
          assert.equal(restoreProof.remainingOverlays, 0, `R${round} P1 switching back to pc:owner must unmount .egd-vpc-chat-overlay`)
          assert.equal(restoreProof.leftoverHostileNodes, 0)

          await assertOwnerDbUntouched(`R${round} P1`)
          detail = { hostileBursts: 5, hudAppTested: 'files' }
        }

        // --------------------------------------------------------------------
        // PATTERN 2 (12x): 120-Message Sliding Window + Deterministic rowid
        //                  Tie Ordering (#W52-7 + #W52R-6)
        // --------------------------------------------------------------------
        else if (pattern === 2) {
          const baseIdx = iter * 10
          const appendedThisRound = []

          // First 4 sequential messages in tight loop
          for (let j = 1; j <= 4; j += 1) {
            const num = baseIdx + j
            const res = await bridgeJsonRequest(
              bridge.baseUrl,
              'POST',
              `/v1/vpc/sessions/${PERSISTENT_VPC_ENCODED}/chat/messages`,
              {
                threadId: SOAK_THREAD_ID,
                ...(num === 1 ? { title: 'Wave 55 120메시지 슬라이딩 윈도우 스레드' } : {}),
                role: num % 2 === 1 ? 'user' : 'assistant',
                text: `[W55-MSG#${String(num).padStart(3, '0')}] R${round} 순차 격리 메시지 #${num}`,
              },
            )
            assert.equal(res.status, 201, `R${round} P2 sequential msg #${num} failed: ${res.text}`)
            appendedThisRound.push(res.json.message)
          }

          // Remaining 6 messages fired in a rapid concurrent same-millisecond burst!
          const burstPayloads = Array.from({ length: 6 }, (_, idx) => {
            const num = baseIdx + 5 + idx
            return {
              num,
              body: {
                threadId: SOAK_THREAD_ID,
                role: num % 2 === 1 ? 'user' : 'assistant',
                text: `[W55-BURST#${String(num).padStart(3, '0')}] R${round} 동시밀리초 버스트 메시지 #${num}`,
              },
            }
          })
          const burstResults = await Promise.all(
            burstPayloads.map(item => bridgeJsonRequest(
              bridge.baseUrl,
              'POST',
              `/v1/vpc/sessions/${PERSISTENT_VPC_ENCODED}/chat/messages`,
              item.body,
            )),
          )
          for (const br of burstResults) {
            assert.equal(br.status, 201, `R${round} P2 concurrent burst msg failed: ${br.text}`)
            appendedThisRound.push(br.json.message)
          }

          // Sort by bridge-assigned monotonic seq & verify zero seq gaps or duplicates
          appendedThisRound.sort((a, b) => a.seq - b.seq)
          for (let k = 0; k < appendedThisRound.length; k += 1) {
            const expectedSeq = baseIdx + k + 1
            assert.equal(
              appendedThisRound[k].seq,
              expectedSeq,
              `R${round} P2 seq gap/duplicate detected! expected=${expectedSeq}, got=${appendedThisRound[k].seq}`,
            )
            soakOracleMessages.push(appendedThisRound[k])
          }

          const sameMsTiesThisRound = appendedThisRound.filter((m, idx) => idx > 0 && m.ts === appendedThisRound[idx - 1].ts).length

          // Once >= 101 messages exist (iter 10 = R53 -> 110 msgs; iter 11 = R58 -> 120 msgs),
          // certify the sliding window (?limit=100 returns EXACT 100 latest in strict ascending order!)
          let slidingCheck = null
          if (soakOracleMessages.length >= 101) {
            const histRes = await bridgeJsonRequest(
              bridge.baseUrl,
              'GET',
              `/v1/vpc/sessions/${PERSISTENT_VPC_ENCODED}/threads/${encodeURIComponent(SOAK_THREAD_ID)}/history?limit=100`,
            )
            assert.equal(histRes.status, 200, `R${round} P2 history?limit=100 failed: ${histRes.text}`)
            const returned = histRes.json?.messages || []
            assert.equal(returned.length, 100, `R${round} P2 ?limit=100 MUST return exact 100 messages (got ${returned.length})`)

            const expectedWindow = soakOracleMessages.slice(-100)
            assert.equal(
              returned[0].seq,
              expectedWindow[0].seq,
              `R${round} P2 sliding window start seq mismatch: expected #${expectedWindow[0].seq}, got #${returned[0].seq}`,
            )
            assert.equal(
              returned[99].seq,
              expectedWindow[99].seq,
              `R${round} P2 sliding window end seq mismatch: expected #${expectedWindow[99].seq}, got #${returned[99].seq}`,
            )
            for (let i = 0; i < 100; i += 1) {
              assert.equal(returned[i].messageId, expectedWindow[i].messageId, `R${round} P2 sliding window messageId mismatch at index ${i}`)
              assert.equal(returned[i].seq, expectedWindow[i].seq, `R${round} P2 sliding window seq mismatch at index ${i}`)
              if (i > 0) {
                assert.ok(returned[i].seq > returned[i - 1].seq, `R${round} P2 messages MUST be strictly monotonically ascending at index ${i}`)
              }
            }
            slidingCheck = {
              totalMessages: soakOracleMessages.length,
              windowStartSeq: returned[0].seq,
              windowEndSeq: returned[99].seq,
            }

            // At final Pattern 2 iteration (R58, 120 messages), also verify:
            // (a) exact #21..#120 window, (b) ?limit=200 returns all #1..#120,
            // (c) true identical-(first_seq,last_seq,ts) `_egdesk_rowid` tie-breaker proof (#W52R-6)!
            if (iter === 11) {
              assert.equal(soakOracleMessages.length, 120)
              assert.equal(returned[0].seq, 21, 'Final 120-message sliding window MUST start at #21')
              assert.equal(returned[99].seq, 120, 'Final 120-message sliding window MUST end at #120')

              const fullRes = await bridgeJsonRequest(
                bridge.baseUrl,
                'GET',
                `/v1/vpc/sessions/${PERSISTENT_VPC_ENCODED}/threads/${encodeURIComponent(SOAK_THREAD_ID)}/history?limit=200`,
              )
              assert.equal(fullRes.status, 200)
              assert.equal(fullRes.json?.messages?.length, 120, 'Full history (?limit=200) must preserve all 120 messages')

              // #W52R-6 deterministic _egdesk_rowid tie-breaker verification:
              // Seed 105 tied rows (identical first_seq=1, last_seq=1, ts=fixedTs) in isolated vpc-w55-soak.sqlite
              // and fetch ?limit=100 through live Bridge -> must return exact tie #6..#105 in ascending rowid order!
              const vpcDbPath = path.join(dataDir, 'chat', 'vpc-w55-soak.sqlite')
              assert.equal(fs.existsSync(vpcDbPath), true, 'Isolated vpc-w55-soak.sqlite must exist')
              const fixedTs = Date.now()
              const tieDb = new DatabaseSync(vpcDbPath)
              try {
                tieDb.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
                tieDb.exec('BEGIN IMMEDIATE')
                try {
                  tieDb.prepare(`
                    INSERT INTO threads (
                      local_conversation_id, client_thread_id, conversation_id, title,
                      created_at, updated_at, last_seq, coverage_json
                    ) VALUES (?, ?, NULL, ?, ?, ?, 1, '{"complete":true}')
                  `).run('lconv-w55-rowid-tie', ROWID_TIE_THREAD_ID, '동일 시퀀스 rowid 타이브레이커 검증', fixedTs, fixedTs)
                  const ins = tieDb.prepare(`
                    INSERT INTO messages (
                      local_conversation_id, local_message_id, local_run_id, request_id,
                      message_id, first_seq, last_seq, public_json
                    ) VALUES (?, ?, NULL, NULL, ?, 1, 1, ?)
                  `)
                  for (let n = 1; n <= 105; n += 1) {
                    const id = `tie-msg-${String(n).padStart(3, '0')}`
                    ins.run(
                      'lconv-w55-rowid-tie',
                      id,
                      id,
                      JSON.stringify({
                        localMessageId: id,
                        messageId: id,
                        role: n % 2 === 1 ? 'user' : 'assistant',
                        text: `동일seq-동일ts 타이메시지 #${n}`,
                        seq: 1,
                        ts: fixedTs,
                      }),
                    )
                  }
                  tieDb.exec('COMMIT')
                } catch (err) {
                  try { tieDb.exec('ROLLBACK') } catch {}
                  throw err
                }
              } finally {
                try { tieDb.close() } catch {}
              }
              fs.chmodSync(vpcDbPath, 0o600)

              const tieHistRes = await bridgeJsonRequest(
                bridge.baseUrl,
                'GET',
                `/v1/vpc/sessions/${PERSISTENT_VPC_ENCODED}/threads/${encodeURIComponent(ROWID_TIE_THREAD_ID)}/history?limit=100`,
              )
              assert.equal(tieHistRes.status, 200, `R${round} P2 #W52R-6 rowid tie history failed: ${tieHistRes.text}`)
              const tieMsgs = tieHistRes.json?.messages || []
              assert.equal(tieMsgs.length, 100, '#W52R-6 tie sliding window must return exact 100 latest tied rows')
              for (let i = 0; i < 100; i += 1) {
                const expectedTieNum = 6 + i
                const expectedId = `tie-msg-${String(expectedTieNum).padStart(3, '0')}`
                assert.equal(
                  tieMsgs[i].messageId,
                  expectedId,
                  `#W52R-6 tie ordering violated at idx ${i}: expected ${expectedId}, got ${tieMsgs[i].messageId}`,
                )
              }
              slidingCheck.rowidTieVerified = 'tie-msg-006..tie-msg-105'
            }
          }

          await assertOwnerDbUntouched(`R${round} P2`)
          detail = {
            appended: 10,
            totalInThread: soakOracleMessages.length,
            sameMsTiesThisRound,
            slidingCheck,
          }
        }

        // --------------------------------------------------------------------
        // PATTERN 3 (12x): Part II 4 Fixed Widgets + Entity Frame LOD Zoom
        //                  Sweeps + 1-Shot repairSuggestions + Atomic ⌘Z
        // --------------------------------------------------------------------
        else if (pattern === 3) {
          const archetype = PART2_WIDGET_ARCHETYPES[iter % PART2_WIDGET_ARCHETYPES.length]
          const w1Id = `w55-r${round}-primary`
          const w2Id = `w55-r${round}-companion`
          const frameId = `ef-w55-r${round}`
          const connId = `conn-w55-r${round}`
          const cardsGroup = `w55-r${round}-p3-cards`
          const frameConnGroup = `w55-r${round}-p3-frame-conn`
          const repairGroup = `w55-r${round}-p3-repair`

          const primarySpec = buildPart2PrimaryWidgetSpec(archetype, round)
          const companionSpec = buildPart2CompanionWidgetSpec(round)

          // Spawn primary Part II widget via POST /v1/desk/annotate — ZERO raw x/y!
          const p1Payload = {
            kind: 'widget',
            id: w1Id,
            undoGroupId: cardsGroup,
            placementIntent: {
              relation: 'auto',
              topic: `w55-p3-r${round}`,
              preferViewportVisible: true,
            },
            spec: primarySpec,
          }
          assert.equal(p1Payload.geometry, undefined, 'Pattern 3 primary widget MUST send zero raw x/y')
          const p1Res = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', p1Payload)
          assert.equal(p1Res.status, 200, `R${round} P3 primary (${archetype}) annotate failed: ${p1Res.text}`)
          assert.equal(p1Res.json?.ok, true)
          assert.equal(p1Res.json?.selfAudit?.ok, true, `R${round} P3 (${archetype}) selfAudit failed: ${JSON.stringify(p1Res.json?.selfAudit)}`)
          assert.equal(p1Res.json?.selfAudit?.defectCount, 0)

          // Spawn companion widget beside primary — ZERO raw x/y, sharing undoGroupId!
          const p2Payload = {
            kind: 'widget',
            id: w2Id,
            undoGroupId: cardsGroup,
            placementIntent: {
              relation: 'explain-beside',
              anchorIds: [w1Id],
              preferredSide: 'right',
              preferViewportVisible: true,
            },
            spec: companionSpec,
          }
          assert.equal(p2Payload.geometry, undefined, 'Pattern 3 companion widget MUST send zero raw x/y')
          const p2Res = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', p2Payload)
          assert.equal(p2Res.status, 200, `R${round} P3 companion annotate failed: ${p2Res.text}`)
          assert.equal(p2Res.json?.ok, true)
          assert.equal(p2Res.json?.selfAudit?.ok, true, `R${round} P3 companion selfAudit failed: ${JSON.stringify(p2Res.json?.selfAudit)}`)

          // Verify archetype-specific Part II widget DOM guarantees in real Gecko!
          const archetypeCheck = await firefox.callChrome(async (cid, kind) => {
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const card = document.getElementById(cid)
            if (!card) throw new Error(`Missing widget card ${cid}`)

            if (kind === 'compare:matrix') {
              const ths = Array.from(card.querySelectorAll('thead th')).slice(1)
              return {
                kind,
                hasWrapHeader: ths.some(th => th.getAttribute('data-wrap-header') === 'true'),
                allUnclipped: ths.every(th => th.scrollWidth <= th.clientWidth + 2),
              }
            }
            if (kind === 'chart:kpi') {
              return {
                kind,
                normalizedVariant: card.dataset.widgetVariant || '',
                tileCount: card.querySelectorAll('.egd-widget-metric-tile').length,
                barRowCount: card.querySelectorAll('.egd-widget-bar-row').length,
              }
            }
            if (kind === 'diagram:flow6') {
              const svg = card.querySelector('.egd-widget-flow-svg')
              const ys = [...new Set(
                Array.from(svg?.querySelectorAll('.egd-widget-flow-node rect') || [])
                  .map(r => Math.round(parseFloat(r.getAttribute('y') || '0'))),
              )]
              return {
                kind,
                nodeCount: svg?.querySelectorAll('.egd-widget-flow-node').length || 0,
                bandRowCount: ys.length,
              }
            }
            if (kind === 'diagram:graph6') {
              const svg = card.querySelector('.egd-widget-flow-svg')
              const ys = [...new Set(
                Array.from(svg?.querySelectorAll('.egd-widget-flow-node rect') || [])
                  .map(r => Math.round(parseFloat(r.getAttribute('y') || '0'))),
              )]
              return {
                kind,
                nodeCount: svg?.querySelectorAll('.egd-widget-flow-node').length || 0,
                rankRowCount: ys.length,
              }
            }

            // approval: run real async onDecision settle -> <time class="egd-widget-approval-decided-at">
            const Widgets = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskVisualWidgets.sys.mjs')
            let resolveFn = null
            const rendered = Widgets.renderVisualWidget(document, card._widgetRecord, {
              onDecision: () => new Promise(resolve => { resolveFn = resolve }),
            })
            if (!rendered.ok) throw new Error(`Failed to render async approval widget: ${rendered.error}`)
            card.querySelector('.egd-widget-card-body').replaceChildren(rendered.element)
            await new Promise(r => requestAnimationFrame(r))
            const approveBtn = card.querySelector('[data-testid="wgt-approval-approve"]')
            approveBtn.click()
            resolveFn({ ok: true, decidedAt: Date.UTC(2026, 11, 17, 12, 30, 0) })
            await new Promise(r => setTimeout(r, 20))
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            card._widgetRecord = rendered.widget
            const receipt = card.querySelector('[data-testid="wgt-approval-receipt"]')
            const decidedAt = card.querySelector('.egd-widget-approval-decided-at')
            return {
              kind,
              status: receipt?.getAttribute('data-status') || '',
              decidedAtTag: decidedAt?.tagName?.toLowerCase() || '',
              decidedAtVisible: Boolean(decidedAt && !decidedAt.hidden && (decidedAt.textContent || '').trim().length >= 4),
              ariaLive: card.querySelector('.egd-widget-approval-status-group')?.getAttribute('aria-live') || '',
            }
          }, w1Id, archetype)

          if (archetype === 'compare:matrix') {
            assert.equal(archetypeCheck.hasWrapHeader, true, `R${round} P3 compare:matrix long Korean header must wrap`)
            assert.equal(archetypeCheck.allUnclipped, true, `R${round} P3 compare:matrix headers must not clip`)
          } else if (archetype === 'chart:kpi') {
            assert.equal(archetypeCheck.normalizedVariant, 'metrics', `R${round} P3 chart:kpi must normalize to metrics`)
            assert.equal(archetypeCheck.tileCount, 4)
            assert.equal(archetypeCheck.barRowCount, 0)
          } else if (archetype === 'diagram:flow6') {
            assert.equal(archetypeCheck.nodeCount, 6)
            assert.equal(archetypeCheck.bandRowCount, 2, `R${round} P3 6-rank serpentine flow must fold into 2 horizontal bands`)
          } else if (archetype === 'diagram:graph6') {
            assert.equal(archetypeCheck.nodeCount, 8)
            assert.equal(archetypeCheck.rankRowCount, 6, `R${round} P3 6-rank branching graph must preserve 6 layered rows`)
          } else if (archetype === 'approval') {
            assert.equal(archetypeCheck.status, 'approved')
            assert.equal(archetypeCheck.decidedAtTag, 'time')
            assert.equal(archetypeCheck.decidedAtVisible, true)
            assert.equal(archetypeCheck.ariaLive, 'polite')
          }

          // Bind both widgets into Entity Frame + add labeled Magnetic Connector sharing frameConnGroup
          const frameRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
            frames: [{
              action: 'create',
              frameId,
              label: `R${round} Part II 검증 프레임`,
              cardIds: [w1Id, w2Id],
            }],
            undoGroupId: frameConnGroup,
          })
          assert.equal(frameRes.status, 200, `R${round} P3 frame create failed: ${frameRes.text}`)
          assert.equal(frameRes.json?.ok, true)

          const connRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/connect', {
            id: connId,
            from: w1Id,
            to: w2Id,
            label: `R${round} 연동`,
            state: 'active',
            undoGroupId: frameConnGroup,
          })
          assert.equal(connRes.status, 200, `R${round} P3 connector create failed: ${connRes.text}`)
          assert.equal(connRes.json?.ok, true)
          await firefox.syncOverlayFrames()

          // Smooth Zoom Sweep: 1.0x -> 0.45x -> 1.25x -> 1.0x with Entity Frame LOD + frosted blur pause/restore!
          const zoomSweepProof = await firefox.callChrome(async (fid, ids) => {
            const vp = document.getElementById('egd-canvas-viewport')
            const rootEl = document.documentElement
            const minimapBtn = document.querySelector('#egd-desk-rail button[aria-label="미니맵"]')
            if (!document.getElementById('egd-desk-minimap')) {
              minimapBtn?.click()
              await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            }
            const minimap = document.getElementById('egd-desk-minimap')
            const baselineBackdrop = minimap ? getComputedStyle(minimap).backdropFilter : 'none'

            const glide = async (targetZoom) => {
              let sawFrostedPaused = false
              let rootChurnSubThreshold = 0
              let prevRootScale = rootEl.style.getPropertyValue('--egd-zoom-control-scale')
              window.__egdesk.state.setCanvasViewportTarget(
                { pan: { x: 0, y: 0 }, zoom: targetZoom },
                { immediate: false },
              )
              const deadline = Date.now() + 4000
              let settled = 0
              while (Date.now() < deadline) {
                await new Promise(r => requestAnimationFrame(r))
                const s = window.__egdesk.state
                const z = Number(s.zoom) || 1
                const gliding = Boolean(s._canvasCameraGliding?.())
                const moving = gliding || vp.classList.contains('egd-camera-moving')
                if (minimap && minimap.style.backdropFilter === 'none') sawFrostedPaused = true
                const curRootScale = rootEl.style.getPropertyValue('--egd-zoom-control-scale')
                if (gliding && z < 0.65 && curRootScale !== prevRootScale) {
                  rootChurnSubThreshold += 1
                }
                prevRootScale = curRootScale
                if (!moving && Math.abs(z - targetZoom) < 0.004) {
                  settled += 1
                  if (settled >= 2) break
                } else {
                  settled = 0
                }
              }
              await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
              return {
                targetZoom,
                finalZoom: Math.round((window.__egdesk.state.zoom || 1) * 1000) / 1000,
                sawFrostedPaused,
                rootChurnSubThreshold,
                backdropRestored: Boolean(
                  minimap
                  && minimap.style.backdropFilter === ''
                  && getComputedStyle(minimap).backdropFilter === baselineBackdrop,
                ),
                vpScale: vp.style.getPropertyValue('--egd-zoom-control-scale'),
                rootScale: rootEl.style.getPropertyValue('--egd-zoom-control-scale'),
              }
            }

            const leg045 = await glide(0.45)
            const frameEl045 = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(fid)}"]`)
            const frameLodAt045 = frameEl045?.getAttribute('data-zoom-lod') || null
            const macroFoldedAt045 = Boolean(window.__egdesk.state.entityFrames?.isMacroFolded?.(fid))
            const cardsVisibleAt045 = ids.every(cid => {
              const el = document.getElementById(cid)
              return Boolean(el && !el.hidden)
            })
            const clusterCountAt045 = document.querySelectorAll('.egd-semantic-cluster').length
            const leg125 = await glide(1.25)
            const frameLodAt125 = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(fid)}"]`)?.getAttribute('data-zoom-lod') || null
            const macroFoldedAt125 = Boolean(window.__egdesk.state.entityFrames?.isMacroFolded?.(fid))
            const leg100 = await glide(1.0)
            const frameLodAt100 = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(fid)}"]`)?.getAttribute('data-zoom-lod') || null
            const macroFoldedAt100 = Boolean(window.__egdesk.state.entityFrames?.isMacroFolded?.(fid))

            // Wave 66 A2: Verify explicit action-only collapse/expand roundtrip cleanly restores cards
            window.__egdesk.state.entityFrames?.toggleCollapse?.(fid, true)
            await new Promise(r => requestAnimationFrame(r))
            const collapsedAfterAction = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(fid)}"]`)?.getAttribute('data-collapsed') === 'true'
            const cardsHiddenAfterCollapse = ids.every(cid => Boolean(document.getElementById(cid)?.hidden))
            window.__egdesk.state.entityFrames?.toggleCollapse?.(fid, false)
            await new Promise(r => requestAnimationFrame(r))
            const expandedAfterAction = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(fid)}"]`)?.getAttribute('data-collapsed') === 'false'
            const cardsVisibleAfterExpand = ids.every(cid => {
              const el = document.getElementById(cid)
              return Boolean(el && !el.hidden)
            })

            const chromeLayerContain = getComputedStyle(document.getElementById('egd-card-chrome-layer')).contain
            const itemsContainOk = ids.every(cid => {
              const el = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${CSS.escape(cid)}"]`)
              return Boolean(el && getComputedStyle(el).contain === 'layout style')
            })

            // Close minimap cleanly before visual audit
            if (document.getElementById('egd-desk-minimap')) {
              minimapBtn?.click()
              await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            }

            return {
              baselineBackdrop,
              leg045,
              frameLodAt045,
              macroFoldedAt045,
              cardsVisibleAt045,
              clusterCountAt045,
              leg125,
              frameLodAt125,
              macroFoldedAt125,
              leg100,
              frameLodAt100,
              macroFoldedAt100,
              collapsedAfterAction,
              cardsHiddenAfterCollapse,
              expandedAfterAction,
              cardsVisibleAfterExpand,
              chromeLayerContain,
              itemsContainOk,
              minimapClosed: !document.getElementById('egd-desk-minimap'),
            }
          }, frameId, [w1Id, w2Id])

          assert.notEqual(zoomSweepProof.baselineBackdrop, 'none', `R${round} P3 frosted minimap must have active backdropFilter`)
          assert.ok(Math.abs(zoomSweepProof.leg045.finalZoom - 0.45) < 0.015)
          assert.equal(zoomSweepProof.frameLodAt045, 'meso', `R${round} P3 Wave 66 A1 Pure Zoom keeps Entity Frame LOD at meso at 0.45x`)
          assert.equal(zoomSweepProof.macroFoldedAt045, false, `R${round} P3 Wave 66 A1 Pure Zoom never auto-folds Entity Frame at 0.45x`)
          assert.equal(zoomSweepProof.cardsVisibleAt045, true, `R${round} P3 Wave 66 A1 Pure Zoom keeps member cards visible at 0.45x`)
          assert.equal(zoomSweepProof.clusterCountAt045, 0, `R${round} P3 Wave 66 A1 Pure Zoom creates 0 semantic cluster dots at 0.45x`)
          assert.equal(zoomSweepProof.leg045.rootChurnSubThreshold, 0, `R${round} P3 zero :root scale churn during sub-0.65x zoom glide`)
          assert.equal(zoomSweepProof.leg045.backdropRestored, true, `R${round} P3 frosted blur must restore at 0.45x settle`)
          assert.ok(Math.abs(zoomSweepProof.leg125.finalZoom - 1.25) < 0.015)
          assert.equal(zoomSweepProof.frameLodAt125, 'meso', `R${round} P3 Wave 66 A1 Pure Zoom keeps Entity Frame LOD at meso at 1.25x`)
          assert.equal(zoomSweepProof.macroFoldedAt125, false, `R${round} P3 Wave 66 A1 Pure Zoom never auto-folds Entity Frame at 1.25x`)
          assert.equal(zoomSweepProof.leg125.backdropRestored, true, `R${round} P3 frosted blur must restore at 1.25x settle`)
          assert.ok(Math.abs(zoomSweepProof.leg100.finalZoom - 1.0) < 0.015)
          assert.equal(zoomSweepProof.frameLodAt100, 'meso', `R${round} P3 Entity Frame LOD at 1.0x must be meso`)
          assert.equal(zoomSweepProof.macroFoldedAt100, false, `R${round} P3 macroFolded at 1.0x must be false`)
          assert.equal(zoomSweepProof.collapsedAfterAction, true, `R${round} P3 Wave 66 A2 explicit toggleCollapse(true) folds frame`)
          assert.equal(zoomSweepProof.cardsHiddenAfterCollapse, true, `R${round} P3 Wave 66 A2 explicit collapse hides member cards`)
          assert.equal(zoomSweepProof.expandedAfterAction, true, `R${round} P3 Wave 66 A2 explicit toggleCollapse(false) expands frame`)
          assert.equal(zoomSweepProof.cardsVisibleAfterExpand, true, `R${round} P3 Wave 66 A2 explicit expand reveals member cards`)
          assert.equal(zoomSweepProof.leg100.backdropRestored, true, `R${round} P3 frosted blur must restore at 1.0x settle`)
          assert.equal(
            zoomSweepProof.leg045.sawFrostedPaused || zoomSweepProof.leg125.sawFrostedPaused || zoomSweepProof.leg100.sawFrostedPaused,
            true,
            `R${round} P3 open .egd-frosted minimap must pause backdrop blur during active camera glide`,
          )
          assert.equal(zoomSweepProof.leg100.vpScale, '1')
          assert.equal(zoomSweepProof.leg100.rootScale, '1')
          assert.equal(zoomSweepProof.chromeLayerContain, 'layout style')
          assert.equal(zoomSweepProof.itemsContainOk, true)
          assert.equal(zoomSweepProof.minimapClosed, true)

          // Live POST /v1/desk/visual-audit -> defectCount === 0!
          const visualAuditRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
            cardIds: [w1Id, w2Id],
            runDecisionAudit: false,
          })
          assert.equal(visualAuditRes.status, 200, `R${round} P3 visual-audit failed: ${visualAuditRes.text}`)
          assert.equal(visualAuditRes.json?.ok, true)
          assert.equal(
            visualAuditRes.json?.audit?.geometryAudit?.defectCount,
            0,
            `R${round} P3 (${archetype}) visual-audit MUST have 0 defects: ${JSON.stringify(visualAuditRes.json?.audit?.geometryAudit?.defects)}`,
          )

          // 1-Shot repairSuggestions proof on even Pattern 3 iterations (6 times across 12 iterations!)
          let didOneShotRepair = false
          if (iter % 2 === 0) {
            const pairGeom = await firefox.callChrome((aId, bId) => {
              if (document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement) {
                try { document.activeElement.blur() } catch {}
              }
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
              const overlapX = Math.min(ga.x + ga.width, gb.x + gb.width) - Math.max(ga.x, gb.x)
              const overlapY = Math.min(ga.y + ga.height, gb.y + gb.height) - Math.max(ga.y, gb.y)
              const horizontal = overlapX <= 1 && overlapY >= Math.min(ga.height, gb.height) * 0.5
              if (horizontal) {
                const [anchor, shifted] = ga.x <= gb.x ? [ga, gb] : [gb, ga]
                return { axis: 'y', anchor, shifted, overlapX, overlapY }
              }
              const [anchor, shifted] = ga.y <= gb.y ? [ga, gb] : [gb, ga]
              return { axis: 'x', anchor, shifted, overlapX, overlapY }
            }, w1Id, w2Id)

            // Inject 14px misalignment along the sibling alignment axis.
            // If contextual placement pushed the companion beyond NEIGHBOR_MAX_GAP_PX (400px) to clear right HUD,
            // bring the pair to a clean 36px side-by-side lane inside the safe viewport as part of the same
            // misalignment arrange step (same undoGroupId) so card_misalignment is deterministically exercised.
            const gapX = Math.max(0, pairGeom.shifted.x - (pairGeom.anchor.x + pairGeom.anchor.width))
            const gapY = Math.max(0, pairGeom.shifted.y - (pairGeom.anchor.y + pairGeom.anchor.height))
            let misalignPlacements
            if (pairGeom.axis === 'y' && gapX <= 380) {
              misalignPlacements = [{
                cardId: pairGeom.shifted.id,
                x: pairGeom.shifted.x,
                y: pairGeom.anchor.y + 14,
                width: pairGeom.shifted.width,
                height: pairGeom.shifted.height,
              }]
            } else if (pairGeom.axis === 'x' && gapY <= 380) {
              misalignPlacements = [{
                cardId: pairGeom.shifted.id,
                x: pairGeom.anchor.x + 14,
                y: pairGeom.shifted.y,
                width: pairGeom.shifted.width,
                height: pairGeom.shifted.height,
              }]
            } else {
              const baseX = 160
              const baseY = 180
              misalignPlacements = [
                {
                  cardId: pairGeom.anchor.id,
                  x: baseX,
                  y: baseY,
                  width: pairGeom.anchor.width,
                  height: pairGeom.anchor.height,
                },
                {
                  cardId: pairGeom.shifted.id,
                  x: baseX + pairGeom.anchor.width + 36,
                  y: baseY + 14,
                  width: pairGeom.shifted.width,
                  height: pairGeom.shifted.height,
                },
              ]
            }
            const misalignRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
              undoGroupId: repairGroup,
              placements: misalignPlacements,
            })
            assert.equal(misalignRes.status, 200, `R${round} P3 misalign arrange failed: ${misalignRes.text}`)
            await firefox.syncOverlayFrames()

            const brokenAudit = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
              cardIds: [w1Id, w2Id],
              strictAlignment: true,
              runDecisionAudit: false,
            })
            assert.equal(brokenAudit.status, 200)
            assert.equal(
              brokenAudit.json?.audit?.geometryAudit?.ok,
              false,
              `R${round} P3 (${archetype}) strictAlignment must flag 14px misalignment (pairGeom=${JSON.stringify(pairGeom)}, misalignRes=${JSON.stringify(misalignRes.json)}, audit=${JSON.stringify(brokenAudit.json?.audit?.geometryAudit)})`,
            )
            const alignSug = (brokenAudit.json?.audit?.repairSuggestions || []).find(s => s.action === 'align_cards' && s.tool === 'desk_arrange')
            assert.ok(alignSug, `R${round} P3 must emit actionable align_cards repairSuggestion: ${JSON.stringify(brokenAudit.json?.audit?.repairSuggestions)}`)

            // Execute returned repairSuggestion args 1-shot against POST /v1/desk/arrange (same repairGroup!)
            const repairExec = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
              ...alignSug.args,
              undoGroupId: repairGroup,
            })
            assert.equal(repairExec.status, 200, `R${round} P3 1-shot repair failed: ${repairExec.text}`)
            await firefox.syncOverlayFrames()

            const repairedAudit = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
              cardIds: [w1Id, w2Id],
              strictAlignment: true,
              runDecisionAudit: false,
            })
            assert.equal(repairedAudit.status, 200)
            assert.equal(
              repairedAudit.json?.audit?.geometryAudit?.defectCount,
              0,
              `R${round} P3 post-1-shot-repair strict visual-audit MUST have 0 defects: ${JSON.stringify(repairedAudit.json?.audit?.geometryAudit?.defects)}`,
            )
            didOneShotRepair = true
          }

          // Atomic ⌘Z teardown: undo repairGroup (if run) -> undo frameConnGroup -> undo cardsGroup!
          const undoSteps = didOneShotRepair ? 3 : 2
          for (let step = 0; step < undoSteps; step += 1) {
            const u = await dispatchRealKey(firefox, { key: 'z', code: 'KeyZ', metaKey: true })
            assert.equal(u.defaultPrevented, true, `R${round} P3 atomic ⌘Z step ${step + 1}/${undoSteps} must be handled`)
          }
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
          assert.equal(orphanCheck.cards, 0, `R${round} P3 must leave 0 orphan cards`)
          assert.equal(orphanCheck.chromeItems, 0, `R${round} P3 must leave 0 orphan chrome items`)
          assert.equal(orphanCheck.frameEls, 0, `R${round} P3 must leave 0 orphan Entity Frame DOM nodes`)
          assert.equal(orphanCheck.frameStore, 0, `R${round} P3 must leave 0 Entity Frames in store`)
          assert.equal(orphanCheck.connSvgEls, 0, `R${round} P3 must leave 0 orphan connector SVG nodes`)
          assert.equal(orphanCheck.connNonDefPaths, 0, `R${round} P3 must leave 0 orphan connector SVG paths`)
          assert.equal(orphanCheck.connPills, 0, `R${round} P3 must leave 0 orphan connector label pills`)
          assert.equal(orphanCheck.connStore, 0, `R${round} P3 must leave 0 connectors in store`)

          detail = {
            archetype,
            didOneShotRepair,
            undoSteps,
            frameLodSweep: [zoomSweepProof.frameLodAt045, zoomSweepProof.frameLodAt125, zoomSweepProof.frameLodAt100],
          }
        }

        // --------------------------------------------------------------------
        // PATTERN 4 (12x): 6,000+ Receipt Broker Storm & Byte-Bounded 2 MiB
        //                  Compaction Soak (#W52-6)
        // --------------------------------------------------------------------
        else {
          // 600 receipts per round (12 rounds = 7,200 receipts, > 3.0 MiB raw JSONL traffic -> >= 2 compactions!)
          // Split into 6 sub-batches of 100 receipts so we observe compaction checkpoints right after atomic rename!
          const BATCHES_PER_ROUND = 6
          let roundReceipts = 0
          let roundCompactions = 0

          for (let b = 0; b < BATCHES_PER_ROUND; b += 1) {
            // Each sub-batch of 100 = 90 Korean file_read + 5 desk_inspect + 5 denied desk_annotate
            const ops = []
            for (let i = 0; i < 90; i += 1) ops.push('file_read')
            for (let i = 0; i < 5; i += 1) ops.push('desk_inspect')
            for (let i = 0; i < 5; i += 1) ops.push('denied_annotate')

            await runWithConcurrency(ops, 12, async (kind) => {
              if (kind === 'file_read') {
                const res = await bridgeJsonRequest(
                  bridge.baseUrl,
                  'POST',
                  `/v1/vpc/sessions/${PERSISTENT_VPC_ENCODED}/feed`,
                  {
                    tool: 'file_read',
                    params: { path: koreanDocPath },
                  },
                )
                assert.equal(res.status, 200, `R${round} P4 file_read broker feed failed: ${res.text}`)
                assert.equal(res.json?.feed?.receipt?.ok, true)
                assert.equal(res.json?.feed?.receipt?.tool, 'file_read')
                totalEstimatedRawReceiptBytes += Buffer.byteLength(`${JSON.stringify(res.json.feed.receipt)}\n`, 'utf8')
              } else if (kind === 'desk_inspect') {
                const res = await bridgeJsonRequest(
                  bridge.baseUrl,
                  'GET',
                  '/v1/desk/inspect',
                  undefined,
                  { 'X-EGDesk-VPC-Id': PERSISTENT_VPC_ID },
                )
                assert.equal(res.status, 200, `R${round} P4 VPC desk_inspect failed: ${res.text}`)
                assert.equal(res.json?.vpcBrokerReceipt?.ok, true)
                totalEstimatedRawReceiptBytes += Buffer.byteLength(`${JSON.stringify(res.json.vpcBrokerReceipt)}\n`, 'utf8')
              } else {
                const res = await bridgeJsonRequest(
                  bridge.baseUrl,
                  'POST',
                  '/v1/desk/annotate',
                  { kind: 'memo', text: `R${round} 무단 쓰기 차단 검증` },
                  { 'X-EGDesk-VPC-Id': PERSISTENT_VPC_ID },
                )
                assert.equal(res.status, 403, `R${round} P4 denied desk_annotate must return 403 (got ${res.status})`)
                assert.equal(res.json?.code, 'TOOL_NOT_PERMITTED')
                totalEstimatedRawReceiptBytes += 240
              }
            })

            roundReceipts += ops.length
            totalReceiptsIssued += ops.length

            const auditSnap = inspectAuditDir(auditDir, auditJsonlPath)
            assert.equal(auditSnap.exists, true, `R${round} P4 audit-receipts.jsonl must exist`)
            assert.equal(auditSnap.isRegularFile, true)
            assert.equal(
              auditSnap.modeOctal,
              0o600,
              `R${round} P4 audit-receipts.jsonl permissions must remain 0600 (got ${auditSnap.modeOctal?.toString(8)})`,
            )
            assert.deepEqual(
              auditSnap.tmpFiles,
              [],
              `R${round} P4 must leave 0 .tmp files in vpc-audit/ (got ${JSON.stringify(auditSnap.tmpFiles)})`,
            )
            assert.ok(
              auditSnap.sizeBytes <= TWO_MIB,
              `R${round} P4 audit-receipts.jsonl exceeded 2 MiB hard cap! (${auditSnap.sizeBytes} > ${TWO_MIB})`,
            )

            const compactedNow = lastObservedAuditIno !== null && (
              auditSnap.ino !== lastObservedAuditIno || auditSnap.sizeBytes < lastObservedAuditSize
            )
            if (compactedNow) {
              roundCompactions += 1
              assert.ok(
                auditSnap.sizeBytes <= COMPACT_POST_TARGET_MAX_BYTES,
                `R${round} P4 post-compaction audit-receipts.jsonl must be <= 1.6 MiB (got ${auditSnap.sizeBytes} bytes / ${auditSnap.sizeMb} MiB)`,
              )
              compactionEvents.push({
                round,
                subBatch: b + 1,
                totalReceiptsIssued,
                beforeBytes: lastObservedAuditSize,
                afterBytes: auditSnap.sizeBytes,
                afterMb: auditSnap.sizeMb,
                modeOctal: `0${auditSnap.modeOctal.toString(8)}`,
              })
            }
            lastObservedAuditIno = auditSnap.ino
            lastObservedAuditSize = auditSnap.sizeBytes
          }

          // Measure GET /v1/vpc/receipts?limit=50 latency (must stay fast — ZERO compaction storm stall!)
          const rcptT0 = performance.now()
          const receiptsRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/vpc/receipts?limit=50')
          const rcptMs = round2(performance.now() - rcptT0)
          receiptsApiLatenciesMs.push(rcptMs)
          assert.equal(receiptsRes.status, 200, `R${round} P4 GET /v1/vpc/receipts?limit=50 failed: ${receiptsRes.text}`)
          assert.equal(receiptsRes.json?.ok, true)
          assert.equal(receiptsRes.json?.receipts?.length, 50, `R${round} P4 must return 50 latest receipts`)

          const finalAuditSnap = inspectAuditDir(auditDir, auditJsonlPath)
          detail = {
            roundReceipts,
            totalReceiptsIssued,
            roundCompactions,
            auditSizeBytes: finalAuditSnap.sizeBytes,
            auditSizeMb: finalAuditSnap.sizeMb,
            receiptsGetMs: rcptMs,
          }
        }

        const roundMs = round2(performance.now() - t0)
        patternCounts[pattern] += 1
        allLatenciesMs.push(roundMs)
        latenciesByPattern[pattern].push(roundMs)
        perRoundRecords.push({ round, pattern, iter, latencyMs: roundMs, detail })

        if (CHECKPOINT_ROUNDS.has(round)) {
          const cpLabel = `R${round}`
          const cp = await sampleCheckpointMetrics({
            label: cpLabel,
            round,
            firefox,
            bridge,
            auditDir,
            auditJsonlPath,
            ownerDbPath,
          })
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
          assert.equal(cp.dom.vpcManagerBackdrops, 0, `${cpLabel}: must have 0 leftover .egd-vpc-manager-backdrop nodes`)
          assert.equal(cp.dom.vpcManagerPanels, 0, `${cpLabel}: must have 0 leftover .egd-vpc-manager-panel nodes`)
          assert.equal(cp.dom.vpcChatOverlays, 0, `${cpLabel}: must have 0 leftover .egd-vpc-chat-overlay nodes`)
          assert.equal(cp.dom.vpcHostPills, 1, `${cpLabel}: must have exact 1 persistent .egd-vpc-host-pill`)
          assert.deepEqual(cp.dom.vpcHostPillButtons, [OWNER_HOST_ID, PERSISTENT_VPC_ID], `${cpLabel}: rail pill must only hold pc:owner + ${PERSISTENT_VPC_ID}`)
          assert.equal(cp.dom.vpcActiveHost, OWNER_HOST_ID, `${cpLabel}: active host must be ${OWNER_HOST_ID}`)
          assert.equal(cp.dom.hudHidden, true, `${cpLabel}: #egd-hud must be hidden`)
          assert.equal(cp.dom.minimapOpen, false, `${cpLabel}: #egd-desk-minimap must be closed`)
          assert.equal(cp.dom.railSearchOpen, false, `${cpLabel}: ⌘K search palette must be closed`)
          assert.equal(cp.dom.uncaughtErrors, 0, `${cpLabel}: must have 0 uncaught Firefox window errors`)
          assert.equal(cp.dom.consoleScriptErrors, 0, `${cpLabel}: must have 0 nsIScriptError console errors`)

          if (cp.auditFile.exists) {
            assert.ok(cp.auditFile.sizeBytes <= TWO_MIB, `${cpLabel}: audit-receipts.jsonl size <= 2 MiB`)
            assert.equal(cp.auditFile.modeOctal, 0o600, `${cpLabel}: audit-receipts.jsonl mode === 0600`)
            assert.deepEqual(cp.auditFile.tmpFiles, [], `${cpLabel}: 0 leftover .tmp files in vpc-audit/`)
          }

          t.diagnostic(
            `[Wave 55 ${cpLabel}] DOM=${cp.dom.domNodes} bridgeRSS=${cp.rss.bridgeRssMb}MB ffRSS=${cp.rss.firefoxRssMb}MB `
            + `receipts=${totalReceiptsIssued} compactions=${compactionEvents.length} auditFile=${cp.auditFile.sizeMb}MiB `
            + `errors=${cp.dom.uncaughtErrors}/${cp.dom.consoleScriptErrors}`,
          )
        }
      }

      // ======================================================================
      // POST-R60 OWNER DB BYTE-IDENTICAL CHECK & BRIDGE COLD-RESTART CERTIFICATION
      // ======================================================================
      // Before Bridge #1 SIGTERM triggers SQLite WAL checkpoint, verify Owner chat-*.sqlite is 100% byte-identical
      // across all 60 rounds (120 VPC messages + 7,200+ broker receipts)!
      await assertOwnerDbUntouched('Post-R60 pre-restart (60 rounds complete)')

      const preRestartReceiptsRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/vpc/receipts?limit=50')
      assert.equal(preRestartReceiptsRes.status, 200)
      const preRestartReceiptIds = (preRestartReceiptsRes.json?.receipts || []).map(r => r.receiptId)
      assert.equal(preRestartReceiptIds.length, 50)
      const preRestartAuditSnap = inspectAuditDir(auditDir, auditJsonlPath)
      assert.equal(preRestartAuditSnap.exists, true)
      assert.ok(preRestartAuditSnap.sizeBytes <= TWO_MIB)
      assert.equal(preRestartAuditSnap.modeOctal, 0o600)
      assert.deepEqual(preRestartAuditSnap.tmpFiles, [])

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
      assert.equal(bridge2.health?.vpc?.ready, true, 'Bridge #2 must boot cleanly with EGDESK_VPC=1 ready')
      assert.notEqual(bridge2.pid, bridge.pid, 'Bridge #2 must be a fresh OS process')

      // Wait for Firefox SSE to reconnect to Bridge #2
      await waitUntil(async () => {
        return firefox.callChrome(() => {
          const sse = window.__egdesk?.browserAgentTools?.rootSseReady?.() || null
          return sse?.sourceReady === true ? sse : null
        })
      }, { timeoutMs: 25000, intervalMs: 120, label: 'Firefox SSE reconnect after post-R60 Bridge cold restart' })

      // Verify persisted audit-receipts.jsonl survived cold restart intact
      const postRestartAuditSnap = inspectAuditDir(auditDir, auditJsonlPath)
      assert.equal(postRestartAuditSnap.exists, true)
      assert.ok(postRestartAuditSnap.sizeBytes <= TWO_MIB, `Post-restart audit-receipts.jsonl must stay <= 2 MiB`)
      assert.equal(postRestartAuditSnap.modeOctal, 0o600, `Post-restart audit-receipts.jsonl must stay 0600`)
      assert.deepEqual(postRestartAuditSnap.tmpFiles, [], `Post-restart vpc-audit/ must have 0 .tmp files`)

      const postRestartRcptT0 = performance.now()
      const postRestartReceiptsRes = await bridgeJsonRequest(bridge2.baseUrl, 'GET', '/v1/vpc/receipts?limit=50')
      const postRestartRcptMs = round2(performance.now() - postRestartRcptT0)
      assert.equal(postRestartReceiptsRes.status, 200)
      const postRestartReceipts = postRestartReceiptsRes.json?.receipts || []
      assert.equal(postRestartReceipts.length, 50, 'Post-restart GET /v1/vpc/receipts?limit=50 must return 50 persisted receipts')
      assert.deepEqual(
        postRestartReceipts.map(r => r.receiptId),
        preRestartReceiptIds,
        'Post-restart persisted receipt IDs MUST match pre-restart latest 50 receipts identically',
      )
      assert.equal(
        postRestartReceipts.some(r => r.tool === 'file_read' && typeof r.targetLabel === 'string' && r.targetLabel.includes('가상피씨')),
        true,
        'Post-restart receipts must preserve Korean targetLabel from file_read broker feeds',
      )

      // Verify 120-message sliding window survived cold restart intact
      const postRestartHistRes = await bridgeJsonRequest(
        bridge2.baseUrl,
        'GET',
        `/v1/vpc/sessions/${PERSISTENT_VPC_ENCODED}/threads/${encodeURIComponent(SOAK_THREAD_ID)}/history?limit=100`,
      )
      assert.equal(postRestartHistRes.status, 200)
      const postRestartMsgs = postRestartHistRes.json?.messages || []
      assert.equal(postRestartMsgs.length, 100)
      assert.equal(postRestartMsgs[0].seq, 21)
      assert.equal(postRestartMsgs[99].seq, 120)

      // Final owner SQLite DB 0-mutation check after all 60 rounds + cold restart
      // (Bridge #1 SIGTERM checkpoints SQLite WAL into main file, so compare every table's exact row count
      // in addition to our pre-restart byte-identical SHA-256 certification!)
      const ownerDbFinal = inspectSqliteThreadMessageCounts(ownerDbPath)
      const ownerThreadsFinalRes = await bridgeJsonRequest(bridge2.baseUrl, 'GET', '/chat/history/threads?limit=50')
      assert.equal(ownerThreadsFinalRes.status, 200)
      assert.equal(ownerThreadsFinalRes.json?.threads?.length || 0, ownerThreadsBaselineCount, 'Owner threads MUST remain 0-mutated after 60 rounds + restart')
      assert.equal(ownerDbFinal.threadCount, ownerDbBaseline.threadCount)
      assert.equal(ownerDbFinal.messageCount, ownerDbBaseline.messageCount)
      assert.deepEqual(
        ownerDbFinal.tableCounts,
        ownerDbBaseline.tableCounts,
        'Every Owner SQLite table row count MUST remain 0-mutated after 60 rounds + cold restart',
      )

      postRestartSummary = {
        bridge1Pid: bridge.pid,
        bridge2Pid: bridge2.pid,
        auditSizeBytes: postRestartAuditSnap.sizeBytes,
        auditSizeMb: postRestartAuditSnap.sizeMb,
        auditModeOctal: `0${postRestartAuditSnap.modeOctal.toString(8)}`,
        tmpFilesCount: postRestartAuditSnap.tmpFiles.length,
        receiptsMatched50: true,
        receiptsGetMs: postRestartRcptMs,
        slidingWindowPreserved21To120: true,
        ownerDbMutated: false,
      }

      // Collect full uncaught error lists for exact diagnostic output
      const finalErrorReport = await firefox.callChrome(() => ({
        uncaughtErrors: window.__w55UncaughtErrors || [],
        consoleScriptErrors: window.__w55ConsoleScriptErrors || [],
      }))

      // Save telemetry BEFORE final hard assertions so diagnostics are always written to disk
      writeTelemetryReport({
        errorReport: finalErrorReport,
        status: 'verifying',
      })

      // ======================================================================
      // FINAL HARD CERTIFICATION ASSERTIONS
      // ======================================================================
      assert.equal(perRoundRecords.length, TOTAL_ROUNDS, 'All 60 rounds must complete')
      for (let p = 0; p < 5; p++) {
        assert.equal(patternCounts[p], 12, `Pattern ${p} must run exactly 12 times`)
      }
      for (const key of REQUIRED_CHECKPOINTS) {
        assert.ok(checkpoints[key], `Missing required checkpoint ${key}`)
      }

      // 1. 0 uncaught Firefox window errors & 0 console nsIScriptError errors
      assert.deepEqual(
        finalErrorReport.uncaughtErrors,
        [],
        `Must have 0 uncaught Firefox window errors across 60 rounds + cold restart: ${JSON.stringify(finalErrorReport.uncaughtErrors)}`,
      )
      assert.deepEqual(
        finalErrorReport.consoleScriptErrors,
        [],
        `Must have 0 Firefox nsIScriptError console errors across 60 rounds + cold restart: ${JSON.stringify(finalErrorReport.consoleScriptErrors)}`,
      )

      // 2. DOM node stability: R60 - R10 <= 10 (target 0 leak!)
      const domR10 = checkpoints.R10.dom.domNodes
      const domR60 = checkpoints.R60.dom.domNodes
      const domDeltaR60R10 = domR60 - domR10
      assert.ok(
        domDeltaR60R10 <= 10,
        `DOM node leak detected across R10->R60! R1=${checkpoints.R1.dom.domNodes}, R10=${domR10}, `
        + `R20=${checkpoints.R20.dom.domNodes}, R30=${checkpoints.R30.dom.domNodes}, R40=${checkpoints.R40.dom.domNodes}, `
        + `R50=${checkpoints.R50.dom.domNodes}, R60=${domR60} (R60 - R10 = ${domDeltaR60R10} > 10). `
        + `R10 subtrees=${JSON.stringify(checkpoints.R10.dom.subtreeCounts)} vs R60 subtrees=${JSON.stringify(checkpoints.R60.dom.subtreeCounts)}`,
      )

      // 3. Post-warmup steady-state RSS bounds:
      //    bridgeR60 - max(bridgeR10, bridgeR20) < 24 MB & bridgeR60 < 280 MB; firefoxR60 - max(R1, R10) < 160 MB & < 1200 MB
      const bridgeR10Kb = checkpoints.R10.rss.bridgeRssKb
      const bridgeR20Kb = checkpoints.R20.rss.bridgeRssKb
      const bridgeR60Kb = checkpoints.R60.rss.bridgeRssKb
      const bridgeWarmBaselineKb = Math.max(bridgeR10Kb || 0, bridgeR20Kb || 0)
      const bridgeDeltaR60R20Mb = (bridgeWarmBaselineKb && bridgeR60Kb) ? round2((bridgeR60Kb - bridgeWarmBaselineKb) / 1024) : null
      const bridgeR60Mb = kbToMb(bridgeR60Kb)
      if (bridgeDeltaR60R20Mb !== null) {
        assert.ok(
          bridgeDeltaR60R20Mb < 24,
          `Bridge post-warmup steady-state RSS (max(R10,R20)->R60) grew excessively: base=${kbToMb(bridgeWarmBaselineKb)}MB (R10=${kbToMb(bridgeR10Kb)}MB, R20=${kbToMb(bridgeR20Kb)}MB) -> R60=${bridgeR60Mb}MB (delta=${bridgeDeltaR60R20Mb}MB >= 24MB)`,
        )
      }
      if (bridgeR60Mb !== null) {
        assert.ok(
          bridgeR60Mb < 280,
          `Bridge absolute RSS at R60 exceeded 280MB cap: ${bridgeR60Mb}MB`,
        )
      }
      const ffR1Kb = checkpoints.R1.rss.firefoxRssKb
      const ffR10Kb = checkpoints.R10.rss.firefoxRssKb
      const ffR60Kb = checkpoints.R60.rss.firefoxRssKb
      // Under concurrent headless Firefox runs, macOS memory compressor may temporarily compress
      // R10 pages below R1 before subsequent GC/alloc cycles; anchor against max(R1, R10) and cap absolute R60 RSS.
      const ffWarmBaselineKb = Math.max(ffR1Kb || 0, ffR10Kb || 0)
      const ffDeltaR60R10Mb = (ffWarmBaselineKb && ffR60Kb) ? round2((ffR60Kb - ffWarmBaselineKb) / 1024) : null
      if (ffDeltaR60R10Mb !== null) {
        assert.ok(
          ffDeltaR60R10Mb < 160,
          `Firefox post-warmup steady-state RSS (max(R1,R10)->R60) grew excessively: base=${kbToMb(ffWarmBaselineKb)}MB (R1=${kbToMb(ffR1Kb)}MB, R10=${kbToMb(ffR10Kb)}MB) -> R60=${kbToMb(ffR60Kb)}MB (delta=${ffDeltaR60R10Mb}MB >= 160MB)`,
        )
      }
      if (ffR60Kb) {
        const ffR60Mb = kbToMb(ffR60Kb)
        assert.ok(
          ffR60Mb < 1200,
          `Firefox absolute RSS at R60 exceeded 1200MB cap: ${ffR60Mb}MB`,
        )
      }

      // 4. 6,000+ Receipt Broker Storm & Byte-Bounded 2 MiB Compaction Soak proofs
      assert.ok(totalReceiptsIssued >= 6000, `Must issue >= 6,000 broker receipts (issued ${totalReceiptsIssued})`)
      assert.ok(totalEstimatedRawReceiptBytes > TWO_MIB, `Raw receipt traffic must exceed 2 MiB (got ${totalEstimatedRawReceiptBytes} bytes)`)
      assert.ok(
        compactionEvents.length >= 2,
        `Must trigger >= 2 real byte-bounded compactions on audit-receipts.jsonl (triggered ${compactionEvents.length}: ${JSON.stringify(compactionEvents)})`,
      )
      const receiptsGetP95Ms = percentile(receiptsApiLatenciesMs, 95)
      assert.ok(
        receiptsGetP95Ms < 350,
        `GET /v1/vpc/receipts?limit=50 p95 latency must stay bounded (< 350ms, got ${receiptsGetP95Ms}ms)`,
      )

      // Rewrite report with PASSED status
      writeTelemetryReport({
        errorReport: finalErrorReport,
        status: 'passed',
      })
      assert.equal(fs.existsSync(REPORT_JSON_PATH), true, `Telemetry JSON report must exist at ${REPORT_JSON_PATH}`)

      const p50Ms = percentile(allLatenciesMs, 50)
      const p95Ms = percentile(allLatenciesMs, 95)
      const maxMs = round2(Math.max(...allLatenciesMs))
      console.log(
        `[Wave 55] PASS — 60 interleaved Part II chaos rounds | `
        + `DOM: Base=${checkpoints.baseline.dom.domNodes} R1=${checkpoints.R1.dom.domNodes} R10=${domR10} `
        + `R20=${checkpoints.R20.dom.domNodes} R30=${checkpoints.R30.dom.domNodes} R40=${checkpoints.R40.dom.domNodes} `
        + `R50=${checkpoints.R50.dom.domNodes} R60=${domR60} (R60-R10=${domDeltaR60R10}) | `
        + `RSS: bridge R20=${kbToMb(bridgeR20Kb)}MB->R60=${bridgeR60Mb}MB (Δ=${bridgeDeltaR60R20Mb}MB), `
        + `ff R10=${kbToMb(ffR10Kb)}MB->R60=${kbToMb(ffR60Kb)}MB (Δ=${ffDeltaR60R10Mb}MB) | `
        + `receipts=${totalReceiptsIssued} raw=${round2(totalEstimatedRawReceiptBytes / (1024 * 1024))}MiB `
        + `compactions=${compactionEvents.length} finalAudit=${postRestartAuditSnap.sizeMb}MiB (0600, 0 tmp) `
        + `receiptsGetP95=${receiptsGetP95Ms}ms | msgs=120 (window #21..#120 + rowid-tie) | ownerDB=0-mutations | `
        + `errors=0 | roundLatency: p50=${p50Ms}ms p95=${p95Ms}ms max=${maxMs}ms | report=${REPORT_JSON_PATH}`,
      )
    } finally {
      await teardown()
    }
  },
)
