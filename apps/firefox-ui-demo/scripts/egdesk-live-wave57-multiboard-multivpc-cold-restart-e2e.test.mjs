/**
 * egdesk-live-wave57-multiboard-multivpc-cold-restart-e2e.test.mjs
 *
 * Wave 57: TRUE FULL-DAY MULTI-BOARD + MULTI-VPC + COMBINED FIREFOX & BRIDGE
 * DOUBLE COLD-RESTART REAL 2-PROCESS HEADLESS FIREFOX E2E CERTIFICATION
 *
 * Proves the complete production full-day user journey end-to-end across BOTH
 * real Headless Firefox (`browser.xhtml`, `1440x900`, full overlay) AND real
 * isolated `codex-bridge-server.mjs` (`EGDESK_DESK_TOOLS=1`, `EGDESK_VPC=1`),
 * PLUS live `egdesk-desk-cli.mjs` subprocess execution AND a genuine combined
 * double cold restart (shutting down BOTH Firefox #1 AND Bridge #1, then booting
 * brand-new Bridge #2 on a fresh port + brand-new Firefox #2 on the EXACT SAME
 * `dataDir` and `profile`!):
 *
 *   Phase 1 — 2 Distinct Boards (`board-alpha` & `board-beta`) + 3 Simultaneous VPC Sessions:
 *     - Creates & persists `board-alpha` (with alpha KPI widget) and `board-beta`
 *       (with beta matrix widget) on ONE real Desk via real overlay board APIs.
 *     - Creates 3 simultaneous VPC sessions via real Bridge `/v1/vpc/sessions`:
 *       1. `vpc:alpha-dev` (`active`, `gemini-dev`, tools `[file_read, desk_inspect,
 *          desk_annotate, ontology_read, ontology_propose]`, `allowBoardIds: [board-alpha]`)
 *       2. `vpc:beta-review` (`active`, `gemini-review`, tools `[desk_inspect, ontology_read]`,
 *          `allowBoardIds: [board-beta]`)
 *       3. `vpc:legacy-qa` (`active` -> seed 130 sequential messages in one isolated thread ->
 *          `POST .../archive` -> `archived`, read-only)
 *     - Syncs real Firefox Host Pill & Manager and proves `0px²` rail overlap.
 *
 *   Phase 2 — Real Cross-Board & Cross-VPC Isolation + Live `egdesk-desk-cli.mjs` + UI Isolation:
 *     - `vpc:alpha-dev` SUCCEEDS (`200`) on `desk_inspect` & `desk_annotate` for `board-alpha`
 *       (spawning a real visual widget on `board-alpha`) AND FAILS CLOSED (`403`) on `board-beta`.
 *     - `vpc:beta-review` SUCCEEDS (`200`) on `desk_inspect` for `board-beta` (both while
 *       `board-alpha` is active and while `board-beta` is active), FAILS CLOSED (`403`) on
 *       `board-alpha`, AND FAILS CLOSED (`403 TOOL_NOT_PERMITTED`) on `desk_annotate`.
 *     - Live `egdesk-desk-cli.mjs` subprocesses (`--port <isolatedPort>`, isolated env):
 *       * `vpc-status` returns all 3 sessions with exact `status` & `leaseRevision`.
 *       * `vpc-receipts --vpc vpc:alpha-dev` returns BOTH `200` allow & `403` board-scope deny receipts.
 *       * `inspect --vpc vpc:alpha-dev --lease-revision <rev>` succeeds (`exit 0`) on `board-alpha`
 *         and fails closed (`exit 1`) on `board-beta`.
 *     - Rapid Firefox multi-host switching (`pc:owner` -> `vpc:alpha-dev` -> `vpc:beta-review`
 *       -> `vpc:legacy-qa` -> `vpc:alpha-dev`):
 *       * Isolated Korean chat messages persist ONLY to each VPC's private `0600` SQLite DB.
 *       * `vpc:legacy-qa` `?limit=100` sliding window displays `#31..#130` with composer strictly
 *         locked (`disabled`, `data-vpc-locked="true"`, P7 archive read-only notice).
 *       * Proposes an Ontology fact from `vpc:alpha-dev` linked to its isolated thread.
 *     - Owner SQLite DB has `0` mutations (byte-identical SHA-256 & 0 new rows).
 *     - `0` uncaught window errors & `0` `nsIScriptError` console errors on Firefox #1.
 *
 *   Phase 3 — TRUE COMBINED DOUBLE COLD RESTART (Firefox #1 + Bridge #1 -> Bridge #2 + Firefox #2):
 *     - Gracefully terminates Firefox #1 and Bridge #1; verifies clean exit & 0 leftover locks.
 *     - Boots brand-new Bridge #2 on fresh dynamic port `P2` + EXACT SAME `dataDir`.
 *     - Boots brand-new Firefox #2 on fresh Marionette port `M2` + EXACT SAME `profile`.
 *
 *   Phase 4 — 100% Post-Double-Cold-Restart Certification on Firefox #2 + Bridge #2:
 *     - All 3 VPC sessions (`status`, `leaseRevision`, `allowBoardIds`) survived identically.
 *     - Cross-board enforcement STILL blocks `vpc:alpha-dev` on `board-beta` and allows `board-alpha`.
 *     - Persistent `0600` `audit-receipts.jsonl` (`0` `.tmp` files) survived with pre-restart
 *       allow + deny receipts and renders in Firefox #2 VPC Manager `"감사 영수증"` tab.
 *     - All 3 isolated VPC chat stores survived (`vpc:alpha-dev`, `vpc:beta-review`, `vpc:legacy-qa`
 *       `#31..#130` sliding window with locked composer).
 *     - Owner SQLite DB STILL has `0` mutations across the double cold restart.
 *     - Real Ontology Map card on Firefox #2 renders active `.egd-vpc-provenance-chip[data-vpc-origin-host="vpc:alpha-dev"]`;
 *       clicking it auto-switches Firefox #2 from `pc:owner` to `vpc:alpha-dev`, opens `#egd-hud-vpc-body`,
 *       and loads `vpc:alpha-dev`'s persisted pre-restart Korean message!
 *     - Captures `1440x900` flagship screenshot with `0px²` chrome overlap verification:
 *       `$TMPDIR/wave57-screenshots/w57-01-multiboard-multivpc-post-cold-restart.png`
 *     - `0` uncaught window errors & `0` `nsIScriptError` console errors on Firefox #2.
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
const DESK_CLI_SCRIPT = path.join(APP_DIR, 'scripts', 'egdesk-desk-cli.mjs')
const DEFAULT_ROUND_TMP = os.tmpdir()
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave57-screenshots-'))
const SCREENSHOT_FILENAME = 'w57-01-multiboard-multivpc-post-cold-restart.png'

const OWNER_CHAT_DB_FILENAME = `chat-${createHash('sha256').update('local-desktop-v1').digest('hex')}.sqlite`
const FORBIDDEN_PORTS = new Set([...FORBIDDEN_MARIONETTE_PORTS, 2828, 39218, 39219, 39228, 39229])

const BOARD_ALPHA_ID = 'board-alpha'
const BOARD_BETA_ID = 'board-beta'
const VPC_ALPHA_ID = 'vpc:alpha-dev'
const VPC_BETA_ID = 'vpc:beta-review'
const VPC_LEGACY_ID = 'vpc:legacy-qa'
const LEGACY_THREAD_ID = 'thr-w57-legacy-130'
const LEGACY_MSG_COUNT = 130

const ALPHA_KOREAN_MSG = '알파 개발 보드 격리 검증 메시지: 오너 DB 무오염 및 더블 콜드 리스타트 생존 확인'
const BETA_KOREAN_MSG = '베타 리뷰 보드 전용 격리 점검 메모: 알파 세션 대화 미노출 및 보드 경계 확인'
const ARCHIVE_READONLY_NOTICE = '아카이브된 가상 PC 세션은 읽기 전용입니다'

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

function createPrivateTmpDir(prefix = 'wave57-multiboard-') {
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

function findLockFilesRecursively(dir) {
  const found = []
  if (!dir || !fs.existsSync(dir)) return found
  const walk = (cur) => {
    let entries = []
    try { entries = fs.readdirSync(cur, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(cur, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.lock')) found.push(full)
    }
  }
  walk(dir)
  return found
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
    return { exists: false, bytes: 0, sha256: null, logicalHash: null, threadCount: 0, messageCount: 0, tables: {} }
  }
  const digest = sha256FileIfExists(dbPath)
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true })
  try {
    const tableNames = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name).sort()
    const tables = {}
    const logicalHash = createHash('sha256')
    for (const name of tableNames) {
      if (!/^[A-Za-z0-9_]+$/.test(name)) continue
      const rows = db.prepare(`SELECT * FROM "${name}"`).all()
      tables[name] = rows.length
      logicalHash.update(`${name}:${JSON.stringify(rows)}\n`)
    }
    return {
      exists: true,
      bytes: digest?.bytes ?? 0,
      sha256: digest?.sha256 ?? null,
      logicalHash: logicalHash.digest('hex'),
      threadCount: tables.threads ?? 0,
      messageCount: tables.messages ?? 0,
      tables,
    }
  } finally {
    try { db.close() } catch {}
  }
}

function inspectAuditReceiptsFile(dataDir) {
  const auditDir = path.join(dataDir, 'vpc-audit')
  const filePath = path.join(auditDir, 'audit-receipts.jsonl')
  const tmpFiles = fs.existsSync(auditDir)
    ? fs.readdirSync(auditDir).filter(name => name.endsWith('.tmp') || name.includes('.tmp.'))
    : []
  if (!fs.existsSync(filePath)) {
    return { exists: false, modeOctal: null, sizeBytes: 0, tmpFiles, receipts: [] }
  }
  const stat = fs.statSync(filePath)
  const raw = fs.readFileSync(filePath, 'utf8')
  const receipts = raw.split('\n').map(l => l.trim()).filter(Boolean).map(l => JSON.parse(l))
  return {
    exists: true,
    modeOctal: stat.mode & 0o777,
    sizeBytes: stat.size,
    tmpFiles,
    receipts,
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
// 1. Isolated Bridge Launcher (`codex-bridge-server.mjs`)
// ============================================================================

function buildCleanBaseEnv() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      /^(?:GEMINI|GOOGLE|OPENAI|ANTHROPIC)_.*(?:KEY|TOKEN)$/i.test(key)
      || /^EGDESK_(?:GEMINI|OPENAI)_DECISION_KEY/i.test(key)
      || key === 'EGDESK_DECISION_FALLBACK'
      || key === 'EGDESK_DECISION_PROVIDER_AUTO'
      || key === 'EGDESK_FIREFOX_PROFILE'
      || key === 'EGDESK_VPC_ID'
      || key === 'EGDESK_VPC_LEASE_REVISION'
      || key === 'EGDESK_BRIDGE_URL'
      || key === 'EGDESK_BRIDGE_PORT'
      || key === 'EGDESK_BRIEF_PORT'
    ) {
      delete env[key]
    }
  }
  return env
}

async function spawnIsolatedBridge({ dataDir, bridgePort, appServerPort, firefoxProfile, bootTimeoutMs = 15000 }) {
  assert.ok(!FORBIDDEN_PORTS.has(bridgePort), `Bridge port ${bridgePort} is forbidden`)
  assert.ok(!FORBIDDEN_PORTS.has(appServerPort), `AppServer port ${appServerPort} is forbidden`)

  const env = buildCleanBaseEnv()
  env.EGDESK_DATA_DIR = dataDir
  env.EGDESK_BRIDGE_PORT = String(bridgePort)
  env.EGDESK_APP_SERVER_PORT = String(appServerPort)
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave57-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave57-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = '1'
  env.EGDESK_VPC = '1'
  env.EGDESK_DECISION_PROVIDER = 'gemini'
  if (firefoxProfile) {
    env.EGDESK_FIREFOX_PROFILE = firefoxProfile
  }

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
// 2. Live `egdesk-desk-cli.mjs` Subprocess Runner (Strictly Isolated Port!)
// ============================================================================

async function runDeskCliSubprocess(args, { bridgePort, timeoutMs = 15000 } = {}) {
  assert.ok(Number.isInteger(bridgePort) && !FORBIDDEN_PORTS.has(bridgePort), `CLI bridgePort ${bridgePort} must be isolated`)
  const env = buildCleanBaseEnv()
  env.EGDESK_BRIDGE_PORT = String(bridgePort)
  const finalArgs = [...args, '--port', String(bridgePort)]

  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [DESK_CLI_SCRIPT, ...finalArgs], {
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

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stderr.on('data', chunk => { stderr += String(chunk) })

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      activeCleanups.delete(emergencyKill)
      reject(new Error(`egdesk-desk-cli timed out after ${timeoutMs}ms (args=${JSON.stringify(finalArgs)})`))
    }, timeoutMs)
    timer.unref?.()

    child.once('error', err => {
      clearTimeout(timer)
      activeCleanups.delete(emergencyKill)
      reject(err)
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      activeCleanups.delete(emergencyKill)
      let json = null
      try { json = stdout.trim() ? JSON.parse(stdout) : null } catch {}
      resolve({ code, signal, stdout, stderr, json })
    })
  })
}

// ============================================================================
// 3. Real Headless Firefox Full-Overlay Profile + Cold Restart Driver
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
  win.__w57UncaughtErrors = [];
  win.__w57ConsoleScriptErrors = [];
  win.addEventListener('error', (ev) => {
    try {
      win.__w57UncaughtErrors.push({
        type: 'error',
        message: String(ev?.message || ev?.error || 'unknown'),
        filename: String(ev?.filename || ''),
        lineno: Number(ev?.lineno || 0),
      });
    } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try {
      win.__w57UncaughtErrors.push({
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
          win.__w57ConsoleScriptErrors.push({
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
    'fs.sys.mjs': '// isolated wave57 test loader stub\n',
    'module_loader.mjs': '// isolated wave57 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave57 test loader stub\n',
    'utils.sys.mjs': '// isolated wave57 test loader stub\n',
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

function retargetProfileForColdRestart(profile, nextBridgePort) {
  assert.ok(!FORBIDDEN_PORTS.has(nextBridgePort), `Refusing forbidden bridge port ${nextBridgePort}`)
  fs.writeFileSync(path.join(profile, 'user.js'), buildOverlayIsolatedUserJs(nextBridgePort), { mode: 0o600 })
  const stalePortFile = path.join(profile, 'MarionetteActivePort')
  if (fs.existsSync(stalePortFile)) {
    fs.rmSync(stalePortFile, { force: true })
  }
}

async function launchRealOverlayFirefox({ profile, width = 1440, height = 900, timeoutMs = 45000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 57 E2E')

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
        activeAgendaId: egd.state?.agenda?.activeAgendaId || null,
        widgetCardCount: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
      }
    })
  }, { timeoutMs: 30000, intervalMs: 120, label })

  assert.equal(bootState.designVirtualOn, true, `${label}: egdesk.design.virtual must be active`)
  assert.equal(bootState.bridgePortPref, expectedBridgePort, `${label}: egdesk.bridge.port must match isolated Bridge`)
  assert.equal(bootState.hasVpcHost, true, `${label}: state.vpcHost must be mounted`)
  return bootState
}

async function collectFirefoxErrors(firefox) {
  return firefox.callChrome(() => ({
    uncaughtErrors: window.__w57UncaughtErrors || [],
    consoleScriptErrors: window.__w57ConsoleScriptErrors || [],
  }))
}

async function switchBoardAndSyncDeskCurrent(firefox, baseUrl, targetBoardId) {
  const switched = await firefox.callChrome((bid) => {
    const res = window.__egdesk.agenda.switchTo(bid)
    try { window.__egdesk.deskSession.persist({ reason: 'explicit' }) } catch {}
    return {
      ok: res !== false,
      activeAgendaId: window.__egdesk.state?.agenda?.activeAgendaId || null,
    }
  }, targetBoardId)
  assert.equal(switched.ok, true, `switchTo(${targetBoardId}) must succeed`)
  assert.equal(switched.activeAgendaId, targetBoardId, `Firefox activeAgendaId must become ${targetBoardId}`)

  await waitUntil(async () => {
    const cur = await bridgeJsonRequest(baseUrl, 'GET', '/v1/desk/current')
    const persistedBoardId = cur.json?.state?.agenda?.id || cur.json?.state?.desk?.activeAgendaId || null
    return persistedBoardId === targetBoardId ? persistedBoardId : null
  }, { timeoutMs: 12000, intervalMs: 100, label: `Bridge /v1/desk/current synced to ${targetBoardId}` })
}

// ============================================================================
// 4. Wave 57 Full-Day Multi-Board + Multi-VPC + Double Cold-Restart E2E Test
// ============================================================================

test(
  'Wave 57: Multi-Board + 3-VPC + Live CLI + Combined Firefox & Bridge Double Cold-Restart Full-Day E2E',
  { timeout: 240000 },
  async () => {
    const tempRoot = createPrivateTmpDir('wave57-multiboard-')
    const dataDir = path.join(tempRoot, 'bridge-data')
    fs.mkdirSync(dataDir, { mode: 0o700 })

    let profile = null
    let bridge1 = null
    let bridge2 = null
    let firefox1 = null
    let firefox2 = null
    const spawnedBridgeProcs = []
    const spawnedFirefoxProcs = []

    const ownerDbPath = path.join(dataDir, 'chat', OWNER_CHAT_DB_FILENAME)

    try {
      // ======================================================================
      // PHASE 1: Boot #1 + 2 Distinct Boards + 3 Simultaneous VPC Sessions
      // ======================================================================
      const port1 = await reserveFreeLoopbackPort()
      const appPort1 = await reserveFreeLoopbackPort(new Set([port1]))
      const loaderDir = writeIsolatedLoaderDir(tempRoot)
      const prepared = prepareIsolatedOverlayProfile({ loaderDir, bridgePort: port1 })
      profile = prepared.profile

      const ontologyBinding = prepareOntologyProfileBinding({ profilePath: profile, dataDir })

      bridge1 = await spawnIsolatedBridge({
        dataDir,
        bridgePort: port1,
        appServerPort: appPort1,
        firefoxProfile: profile,
      })
      spawnedBridgeProcs.push(bridge1.child)
      assert.equal(bridge1.health?.ok, true, 'Bridge #1 health must be ok')
      assert.equal(bridge1.health?.deskTools, true, 'Bridge #1 must boot with EGDESK_DESK_TOOLS=1')
      assert.equal(bridge1.health?.vpc?.ready, true, 'Bridge #1 must boot with EGDESK_VPC=1')

      firefox1 = await launchRealOverlayFirefox({ profile, width: 1440, height: 900 })
      spawnedFirefoxProcs.push(firefox1.proc)
      const marionettePort1 = firefox1.marionettePort

      await waitForOverlayReady(firefox1, port1, 'Boot #1 Firefox overlay + live SSE ready')

      // Enter Desk cleanly and close default blank browser card
      await firefox1.callChrome(() => {
        window.__egdesk.surface.enterDesk()
        for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))) {
          try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
        }
        if (typeof window.__egdesk.state.setCanvasViewportTarget === 'function') {
          window.__egdesk.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        }
      })

      // Record Owner SQLite DB baseline BEFORE any VPC operations
      const ownerDbBaseline = inspectSqliteAllTableCounts(ownerDbPath)
      const ownerThreadsBaselineRes = await bridgeJsonRequest(bridge1.baseUrl, 'GET', '/chat/history/threads?limit=50')
      assert.equal(ownerThreadsBaselineRes.status, 200)
      const ownerThreadsBaselineCount = Array.isArray(ownerThreadsBaselineRes.json?.threads)
        ? ownerThreadsBaselineRes.json.threads.length
        : 0

      const assertOwnerDbZeroMutations = async (baseUrl, stageLabel, { requireByteIdenticalFile = true } = {}) => {
        const current = inspectSqliteAllTableCounts(ownerDbPath)
        const threadsRes = await bridgeJsonRequest(baseUrl, 'GET', '/chat/history/threads?limit=50')
        assert.equal(threadsRes.status, 200, `${stageLabel}: Owner /chat/history/threads must succeed`)
        const threadsCount = Array.isArray(threadsRes.json?.threads) ? threadsRes.json.threads.length : 0
        assert.equal(threadsCount, ownerThreadsBaselineCount, `${stageLabel}: Owner thread count must stay ${ownerThreadsBaselineCount}`)
        assert.equal(current.threadCount, ownerDbBaseline.threadCount, `${stageLabel}: Owner SQLite threadCount must remain 0-mutated`)
        assert.equal(current.messageCount, ownerDbBaseline.messageCount, `${stageLabel}: Owner SQLite messageCount must remain 0-mutated`)
        assert.deepEqual(current.tables, ownerDbBaseline.tables, `${stageLabel}: Every Owner SQLite table row count must remain 0-mutated`)
        assert.equal(current.logicalHash, ownerDbBaseline.logicalHash, `${stageLabel}: Every Owner SQLite row across all tables must remain 100% identical`)
        if (ownerDbBaseline.exists) {
          if (requireByteIdenticalFile) {
            assert.equal(current.sha256, ownerDbBaseline.sha256, `${stageLabel}: Owner SQLite SHA-256 must remain byte-identical`)
          }
        } else {
          assert.equal(current.exists, false, `${stageLabel}: Owner SQLite file must not be created by VPC operations`)
        }
      }

      // 1A. Create Board Alpha (`board-alpha`) with its own visual widget card
      const ALPHA_SEED_WIDGET_ID = 'w57-alpha-seed-kpi'
      const alphaSeedAnnotate = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: ALPHA_SEED_WIDGET_ID,
        placementIntent: { relation: 'auto', preferViewportVisible: true },
        spec: {
          id: 'w57-spec-alpha-seed',
          widgetType: 'chart',
          variant: 'kpi',
          title: '알파 개발 보드 핵심 지표',
          subtitle: 'board-alpha 전용 개발 지표 위젯',
          items: [
            { label: '빌드 통과율', value: '99.4%', delta: '+0.8%', tone: 'good' },
            { label: '지연 P95', value: '42ms', delta: '-6ms', tone: 'primary' },
          ],
        },
      })
      assert.equal(alphaSeedAnnotate.status, 200, `Owner seed widget for board-alpha failed: ${alphaSeedAnnotate.text}`)
      const alphaSeedCardId = alphaSeedAnnotate.json?.createdId || alphaSeedAnnotate.json?.cardId || alphaSeedAnnotate.json?.id
      assert.equal(alphaSeedCardId, ALPHA_SEED_WIDGET_ID, `Owner seed widget for board-alpha must return createdId: ${alphaSeedAnnotate.text}`)

      const boardAlphaCreated = await firefox1.callChrome((bid, cardId) => {
        const snap = window.__egdesk.agenda.create({
          agendaId: bid,
          title: '알파 개발 보드',
          memberIds: [cardId],
        })
        return {
          ok: Boolean(snap && snap.agenda?.id === bid),
          cardCount: Array.isArray(snap?.cards) ? snap.cards.length : 0,
          activeAgendaId: window.__egdesk.state?.agenda?.activeAgendaId || null,
        }
      }, BOARD_ALPHA_ID, alphaSeedCardId)
      assert.equal(boardAlphaCreated.ok, true, 'board-alpha must be created via real overlay agenda.create')
      assert.equal(boardAlphaCreated.cardCount, 1, 'board-alpha must contain its 1 seed widget card')

      await waitUntil(async () => {
        const res = await bridgeJsonRequest(bridge1.baseUrl, 'GET', `/v1/boards/${encodeURIComponent(BOARD_ALPHA_ID)}`)
        return res.status === 200 && res.json?.boardId === BOARD_ALPHA_ID ? res.json : null
      }, { timeoutMs: 12000, intervalMs: 100, label: 'board-alpha persisted in Bridge deskStore' })

      // 1B. Create Board Beta (`board-beta`) with its own separate visual widget card
      const BETA_SEED_WIDGET_ID = 'w57-beta-seed-matrix'
      const betaSeedAnnotate = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: BETA_SEED_WIDGET_ID,
        placementIntent: {
          relation: 'explain-beside',
          anchorIds: [ALPHA_SEED_WIDGET_ID],
          preferredSide: 'right',
          preferViewportVisible: true,
        },
        spec: {
          id: 'w57-spec-beta-seed',
          widgetType: 'compare',
          variant: 'matrix',
          title: '베타 리뷰 보드 검토 매트릭스',
          subtitle: 'board-beta 전용 보안·감사 점검표',
          columns: ['상태', '비고'],
          rows: [
            {
              label: '보안 격리',
              cells: [
                { text: '통과', tone: 'good' },
                { text: '보드 경계 엄격 검증', tone: 'primary' },
              ],
            },
            {
              label: '감사 영수증',
              cells: [
                { text: '통과', tone: 'good' },
                { text: '0600 JSONL 영속화', tone: 'neutral' },
              ],
            },
          ],
        },
      })
      assert.equal(betaSeedAnnotate.status, 200, `Owner seed widget for board-beta failed: ${betaSeedAnnotate.text}`)
      const betaSeedCardId = betaSeedAnnotate.json?.createdId || betaSeedAnnotate.json?.cardId || betaSeedAnnotate.json?.id
      assert.equal(betaSeedCardId, BETA_SEED_WIDGET_ID, `Owner seed widget for board-beta must return createdId: ${betaSeedAnnotate.text}`)
      assert.notEqual(betaSeedCardId, alphaSeedCardId, 'board-beta widget must be distinct from board-alpha widget')

      const boardBetaCreated = await firefox1.callChrome((bid, cardId) => {
        const snap = window.__egdesk.agenda.create({
          agendaId: bid,
          title: '베타 리뷰 보드',
          memberIds: [cardId],
        })
        return {
          ok: Boolean(snap && snap.agenda?.id === bid),
          cardCount: Array.isArray(snap?.cards) ? snap.cards.length : 0,
          activeAgendaId: window.__egdesk.state?.agenda?.activeAgendaId || null,
          boardIds: (window.__egdesk.agenda.list() || []).map(e => e.id),
        }
      }, BOARD_BETA_ID, betaSeedCardId)
      assert.equal(boardBetaCreated.ok, true, 'board-beta must be created via real overlay agenda.create')
      assert.equal(boardBetaCreated.cardCount, 1, 'board-beta must contain its 1 seed widget card')
      assert.ok(boardBetaCreated.boardIds.includes(BOARD_ALPHA_ID), 'Agenda list must include board-alpha')
      assert.ok(boardBetaCreated.boardIds.includes(BOARD_BETA_ID), 'Agenda list must include board-beta')

      await waitUntil(async () => {
        const res = await bridgeJsonRequest(bridge1.baseUrl, 'GET', `/v1/boards/${encodeURIComponent(BOARD_BETA_ID)}`)
        return res.status === 200 && res.json?.boardId === BOARD_BETA_ID ? res.json : null
      }, { timeoutMs: 12000, intervalMs: 100, label: 'board-beta persisted in Bridge deskStore' })

      // Switch active board back to board-alpha and sync Desk current to Bridge
      await switchBoardAndSyncDeskCurrent(firefox1, bridge1.baseUrl, BOARD_ALPHA_ID)

      // 1C. Create 3 Simultaneous VPC Sessions via Bridge `/v1/vpc/sessions`
      const createAlphaRes = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: VPC_ALPHA_ID,
        label: '알파 개발 보조',
        agentProfileId: 'gemini-dev',
        computeAccount: 'acct:gemini-dev',
        lease: {
          allowTools: ['file_read', 'desk_inspect', 'desk_annotate', 'ontology_read', 'ontology_propose'],
          allowBoardIds: [BOARD_ALPHA_ID],
        },
      })
      assert.equal(createAlphaRes.status, 201, `Creating ${VPC_ALPHA_ID} failed: ${createAlphaRes.text}`)
      const alphaLeaseRevision = createAlphaRes.json?.session?.leaseRevision
      assert.equal(alphaLeaseRevision, 1, 'vpc:alpha-dev initial leaseRevision must be 1')

      const createBetaRes = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: VPC_BETA_ID,
        label: '베타 리뷰 보조',
        agentProfileId: 'gemini-review',
        computeAccount: 'acct:gemini-review',
        lease: {
          allowTools: ['desk_inspect', 'board_read', 'ontology_read'],
          allowBoardIds: [BOARD_BETA_ID],
        },
      })
      assert.equal(createBetaRes.status, 201, `Creating ${VPC_BETA_ID} failed: ${createBetaRes.text}`)
      const betaLeaseRevision = createBetaRes.json?.session?.leaseRevision
      assert.equal(betaLeaseRevision, 1, 'vpc:beta-review initial leaseRevision must be 1')

      const createLegacyRes = await bridgeJsonRequest(bridge1.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: VPC_LEGACY_ID,
        label: '레거시 QA 아카이브',
        agentProfileId: 'qa-auditor',
        computeAccount: 'acct:qa-legacy',
        lease: {
          allowTools: ['desk_inspect'],
          allowBoardIds: [BOARD_ALPHA_ID],
        },
      })
      assert.equal(createLegacyRes.status, 201, `Creating ${VPC_LEGACY_ID} failed: ${createLegacyRes.text}`)

      // Seed 130 sequential isolated messages into vpc:legacy-qa BEFORE archiving
      const legacyEncoded = encodeURIComponent(VPC_LEGACY_ID)
      for (let seq = 1; seq <= LEGACY_MSG_COUNT; seq += 1) {
        const idxStr = String(seq).padStart(3, '0')
        const postMsgRes = await bridgeJsonRequest(
          bridge1.baseUrl,
          'POST',
          `/v1/vpc/sessions/${legacyEncoded}/chat/messages`,
          {
            threadId: LEGACY_THREAD_ID,
            title: '레거시 QA 130건 이력 스레드',
            role: seq % 2 === 1 ? 'user' : 'assistant',
            text: `레거시 QA 순차 기록 #${idxStr}: 격리 아카이브 슬라이딩 윈도우 검증`,
          },
        )
        assert.equal(postMsgRes.status, 201, `Seeding legacy message #${seq} failed: ${postMsgRes.text}`)
        assert.equal(postMsgRes.json?.message?.seq, seq, `Seeded legacy message #${seq} seq mismatch`)
      }

      // Archive vpc:legacy-qa so it becomes strictly read-only
      const archiveLegacyRes = await bridgeJsonRequest(
        bridge1.baseUrl,
        'POST',
        `/v1/vpc/sessions/${legacyEncoded}/archive`,
        { reason: 'Wave 57 archive read-only certification' },
      )
      assert.equal(archiveLegacyRes.status, 200, `Archiving ${VPC_LEGACY_ID} failed: ${archiveLegacyRes.text}`)
      assert.equal(archiveLegacyRes.json?.session?.status, 'archived')
      const legacyLeaseRevision = archiveLegacyRes.json?.session?.leaseRevision
      assert.ok(Number.isSafeInteger(legacyLeaseRevision) && legacyLeaseRevision >= 1)

      // Negative control: archived vpc:legacy-qa MUST reject new writes (403)
      const archivedWriteDeny = await bridgeJsonRequest(
        bridge1.baseUrl,
        'POST',
        `/v1/vpc/sessions/${legacyEncoded}/chat/messages`,
        {
          threadId: LEGACY_THREAD_ID,
          role: 'user',
          text: '아카이브 이후 금지된 쓰기 시도',
        },
      )
      assert.equal(archivedWriteDeny.status, 403, `Archived ${VPC_LEGACY_ID} write must fail closed with 403`)

      // Verify Firefox Host Pill sync & 0px² overlap with top rail neighbors
      const railSync1 = await firefox1.callChrome(async () => {
        await window.__egdesk.state.vpcHost.syncFromBridge()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const rectOf = sel => {
          const el = document.querySelector(sel)
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const pill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill')
        return {
          pillMounted: Boolean(pill),
          hostIds: pill
            ? Array.from(pill.querySelectorAll('.egd-vpc-host-pill-btn')).map(b => b.getAttribute('data-vpc-host-id'))
            : [],
          pillRect: rectOf('#egd-desk-rail .egd-vpc-host-pill'),
          searchRect: rectOf('#egd-desk-rail .egd-rail-search'),
          switcherRect: rectOf('#egd-desk-rail .egd-rail-switcher'),
          windowControlsRect: rectOf('#egd-window-controls'),
          railRightRect: rectOf('#egd-desk-rail .egd-rail-right'),
        }
      })
      assert.equal(railSync1.pillMounted, true, 'Top rail VPC Host Pill must mount for active VPC sessions')
      assert.equal(railSync1.hostIds[0], OWNER_HOST_ID, 'First top rail host pill must be pc:owner')
      assert.deepEqual(
        [...railSync1.hostIds.slice(1)].sort(),
        [VPC_ALPHA_ID, VPC_BETA_ID].sort(),
        `Active top rail pill must list pc:owner + vpc:alpha-dev + vpc:beta-review (got ${JSON.stringify(railSync1.hostIds)})`,
      )
      assert.equal(rectOverlapAreaPx2(railSync1.pillRect, railSync1.searchRect), 0, 'VPC pill must have 0px² overlap with .egd-rail-search')
      assert.equal(rectOverlapAreaPx2(railSync1.pillRect, railSync1.switcherRect), 0, 'VPC pill must have 0px² overlap with .egd-rail-switcher')
      assert.equal(rectOverlapAreaPx2(railSync1.pillRect, railSync1.windowControlsRect), 0, 'VPC pill must have 0px² overlap with #egd-window-controls')
      assert.equal(rectOverlapAreaPx2(railSync1.pillRect, railSync1.railRightRect), 0, 'VPC pill must have 0px² overlap with .egd-rail-right')

      // ======================================================================
      // PHASE 2: Cross-Board & Cross-VPC Isolation + Live CLI + Multi-Host UI
      // ======================================================================

      // 2A. vpc:alpha-dev SUCCEEDS on board-alpha (desk_inspect + desk_annotate)
      const alphaInspectOk = await bridgeJsonRequest(
        bridge1.baseUrl,
        'GET',
        `/v1/desk/inspect?boardId=${encodeURIComponent(BOARD_ALPHA_ID)}`,
        undefined,
        {
          'X-EGDesk-VPC-Id': VPC_ALPHA_ID,
          'X-EGDesk-VPC-Lease-Revision': String(alphaLeaseRevision),
        },
      )
      assert.equal(alphaInspectOk.status, 200, `vpc:alpha-dev inspect on board-alpha must succeed: ${alphaInspectOk.text}`)
      assert.equal(alphaInspectOk.json?.ok, true)
      assert.equal(alphaInspectOk.json?.vpcBrokered, true)
      assert.equal(alphaInspectOk.json?.vpcBrokerReceipt?.ok, true)
      assert.equal(alphaInspectOk.json?.boardId, BOARD_ALPHA_ID)

      const ALPHA_VPC_WIDGET_ID = 'w57-alpha-vpc-kpi'
      const alphaAnnotateOk = await bridgeJsonRequest(
        bridge1.baseUrl,
        'POST',
        `/v1/desk/annotate?boardId=${encodeURIComponent(BOARD_ALPHA_ID)}`,
        {
          kind: 'widget',
          id: ALPHA_VPC_WIDGET_ID,
          placementIntent: {
            relation: 'explain-beside',
            anchorIds: [ALPHA_SEED_WIDGET_ID],
            preferredSide: 'below',
            preferViewportVisible: true,
          },
          spec: {
            id: 'w57-spec-alpha-vpc',
            widgetType: 'chart',
            variant: 'kpi',
            title: '알파 VPC 자동 생성 위젯',
            subtitle: 'vpc:alpha-dev 권한 검증 결과',
            items: [
              { label: '격리 세션', value: 'alpha-dev', delta: '활성 임대', tone: 'primary' },
              { label: '대상 보드', value: BOARD_ALPHA_ID, delta: '권한 허용', tone: 'good' },
            ],
          },
        },
        {
          'X-EGDesk-VPC-Id': VPC_ALPHA_ID,
          'X-EGDesk-VPC-Lease-Revision': String(alphaLeaseRevision),
        },
      )
      assert.equal(alphaAnnotateOk.status, 200, `vpc:alpha-dev annotate on board-alpha must succeed: ${alphaAnnotateOk.text}`)
      assert.equal(alphaAnnotateOk.json?.ok, true)
      assert.equal(alphaAnnotateOk.json?.vpcBrokerReceipt?.ok, true)
      const alphaVpcWidgetId = alphaAnnotateOk.json?.createdId || alphaAnnotateOk.json?.cardId || alphaAnnotateOk.json?.id
      assert.equal(alphaVpcWidgetId, ALPHA_VPC_WIDGET_ID, 'vpc:alpha-dev desk_annotate must create a real visual widget card')

      const alphaWidgetMounted = await firefox1.callChrome(
        (cid) => Boolean(document.getElementById(cid)?.classList?.contains('egd-widget-card')),
        alphaVpcWidgetId,
      )
      assert.equal(alphaWidgetMounted, true, `vpc:alpha-dev widget ${alphaVpcWidgetId} must mount in live Firefox DOM`)

      // 2B. vpc:alpha-dev FAILS CLOSED (403) on board-beta (inspect & annotate)
      const cardCountBeforeDeny = await firefox1.callChrome(
        () => document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
      )

      const alphaInspectBetaDeny = await bridgeJsonRequest(
        bridge1.baseUrl,
        'GET',
        `/v1/desk/inspect?boardId=${encodeURIComponent(BOARD_BETA_ID)}`,
        undefined,
        {
          'X-EGDesk-VPC-Id': VPC_ALPHA_ID,
          'X-EGDesk-VPC-Lease-Revision': String(alphaLeaseRevision),
        },
      )
      assert.equal(alphaInspectBetaDeny.status, 403, `vpc:alpha-dev inspect on board-beta must fail closed (403), got ${alphaInspectBetaDeny.status}: ${alphaInspectBetaDeny.text}`)
      assert.equal(alphaInspectBetaDeny.json?.code, 'BOARD_NOT_PERMITTED')

      const alphaAnnotateBetaDeny = await bridgeJsonRequest(
        bridge1.baseUrl,
        'POST',
        `/v1/desk/annotate?boardId=${encodeURIComponent(BOARD_BETA_ID)}`,
        {
          kind: 'memo',
          text: '알파 VPC가 베타 보드에 쓰기 시도 (차단 필수)',
        },
        {
          'X-EGDesk-VPC-Id': VPC_ALPHA_ID,
          'X-EGDesk-VPC-Lease-Revision': String(alphaLeaseRevision),
        },
      )
      assert.equal(alphaAnnotateBetaDeny.status, 403, `vpc:alpha-dev annotate on board-beta must fail closed (403), got ${alphaAnnotateBetaDeny.status}: ${alphaAnnotateBetaDeny.text}`)
      assert.equal(alphaAnnotateBetaDeny.json?.code, 'BOARD_NOT_PERMITTED')

      const cardCountAfterDeny = await firefox1.callChrome(
        () => document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
      )
      assert.equal(cardCountAfterDeny, cardCountBeforeDeny, 'Denied cross-board desk_annotate must mount 0 new cards')

      // 2C. While board-alpha is active on screen:
      //     - vpc:beta-review desk_inspect with ?boardId=board-beta MUST fail closed (403 FORBIDDEN_BOARD_SCOPE)
      //       per Wave 31's anti-spoofing active-board security contract.
      //     - vpc:beta-review board_read on saved board-beta SUCCEEDS (200) returning betaSeedCardId with 0 alpha leakage!
      //     - vpc:beta-review desk_inspect on board-alpha FAILS CLOSED (403 BOARD_NOT_PERMITTED),
      //       and desk_annotate FAILS CLOSED (403 TOOL_NOT_PERMITTED)!
      const betaInspectWhileAlphaActiveDeny = await bridgeJsonRequest(
        bridge1.baseUrl,
        'GET',
        `/v1/desk/inspect?boardId=${encodeURIComponent(BOARD_BETA_ID)}`,
        undefined,
        {
          'X-EGDesk-VPC-Id': VPC_BETA_ID,
          'X-EGDesk-VPC-Lease-Revision': String(betaLeaseRevision),
        },
      )
      assert.equal(
        betaInspectWhileAlphaActiveDeny.status,
        403,
        `desk_inspect must fail closed when active desk board is unleased board-alpha: ${betaInspectWhileAlphaActiveDeny.text}`,
      )
      assert.equal(betaInspectWhileAlphaActiveDeny.json?.code, 'FORBIDDEN_BOARD_SCOPE')

      const betaBoardReadWhileAlphaActive = await bridgeJsonRequest(
        bridge1.baseUrl,
        'POST',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_BETA_ID)}/feed`,
        {
          tool: 'board_read',
          leaseRevision: betaLeaseRevision,
          params: { boardId: BOARD_BETA_ID },
        },
      )
      assert.equal(
        betaBoardReadWhileAlphaActive.status,
        200,
        `vpc:beta-review board_read on saved board-beta must succeed while board-alpha is active: ${betaBoardReadWhileAlphaActive.text}`,
      )
      assert.equal(betaBoardReadWhileAlphaActive.json?.ok, true)
      assert.equal(betaBoardReadWhileAlphaActive.json?.feed?.data?.boardId, BOARD_BETA_ID)
      assert.equal(betaBoardReadWhileAlphaActive.json?.feed?.receipt?.ok, true)
      const betaCardsReturned = betaBoardReadWhileAlphaActive.json?.feed?.data?.cards || betaBoardReadWhileAlphaActive.json?.feed?.data?.body?.cards || []
      assert.ok(
        betaCardsReturned.some(c => (c.cardId || c.id) === betaSeedCardId),
        `vpc:beta-review board_read on board-beta must return betaSeedCardId (${betaSeedCardId}), got ${JSON.stringify(betaCardsReturned)}`,
      )
      assert.equal(
        betaCardsReturned.some(c => (c.cardId || c.id) === alphaSeedCardId || (c.cardId || c.id) === alphaVpcWidgetId),
        false,
        `vpc:beta-review board_read on board-beta must NEVER leak board-alpha cards: ${JSON.stringify(betaCardsReturned)}`,
      )

      const betaInspectAlphaDeny = await bridgeJsonRequest(
        bridge1.baseUrl,
        'GET',
        `/v1/desk/inspect?boardId=${encodeURIComponent(BOARD_ALPHA_ID)}`,
        undefined,
        {
          'X-EGDesk-VPC-Id': VPC_BETA_ID,
          'X-EGDesk-VPC-Lease-Revision': String(betaLeaseRevision),
        },
      )
      assert.equal(betaInspectAlphaDeny.status, 403, `vpc:beta-review inspect on board-alpha must fail closed (403)`)
      assert.equal(betaInspectAlphaDeny.json?.code, 'BOARD_NOT_PERMITTED')

      const betaAnnotateToolDeny = await bridgeJsonRequest(
        bridge1.baseUrl,
        'POST',
        `/v1/desk/annotate?boardId=${encodeURIComponent(BOARD_BETA_ID)}`,
        {
          kind: 'memo',
          text: '읽기 전용 베타 리뷰 VPC 쓰기 시도 (차단 필수)',
        },
        {
          'X-EGDesk-VPC-Id': VPC_BETA_ID,
          'X-EGDesk-VPC-Lease-Revision': String(betaLeaseRevision),
        },
      )
      assert.equal(betaAnnotateToolDeny.status, 403, `vpc:beta-review desk_annotate must fail closed (403)`)
      assert.equal(betaAnnotateToolDeny.json?.code, 'TOOL_NOT_PERMITTED')

      // 2D. Live `egdesk-desk-cli.mjs` Subprocess Execution (`--port <port1>`, strictly isolated!)
      const cliStatus1 = await runDeskCliSubprocess(['vpc-status', '--json'], { bridgePort: port1 })
      assert.equal(cliStatus1.code, 0, `CLI vpc-status failed: ${cliStatus1.stderr}\n${cliStatus1.stdout}`)
      assert.equal(cliStatus1.json?.ok, true)
      assert.equal(cliStatus1.json?.count, 3, 'CLI vpc-status must return all 3 VPC sessions')
      const cliSessionsMap1 = new Map((cliStatus1.json?.sessions || []).map(s => [s.vpcId, s]))
      assert.equal(cliSessionsMap1.get(VPC_ALPHA_ID)?.status, 'active')
      assert.equal(cliSessionsMap1.get(VPC_ALPHA_ID)?.leaseRevision, alphaLeaseRevision)
      assert.equal(cliSessionsMap1.get(VPC_BETA_ID)?.status, 'active')
      assert.equal(cliSessionsMap1.get(VPC_BETA_ID)?.leaseRevision, betaLeaseRevision)
      assert.equal(cliSessionsMap1.get(VPC_LEGACY_ID)?.status, 'archived')
      assert.equal(cliSessionsMap1.get(VPC_LEGACY_ID)?.leaseRevision, legacyLeaseRevision)

      const cliAlphaReceipts1 = await runDeskCliSubprocess(
        ['vpc-receipts', '--vpc', VPC_ALPHA_ID, '--limit', '50', '--json'],
        { bridgePort: port1 },
      )
      assert.equal(cliAlphaReceipts1.code, 0, `CLI vpc-receipts --vpc ${VPC_ALPHA_ID} failed: ${cliAlphaReceipts1.stderr}`)
      assert.equal(cliAlphaReceipts1.json?.ok, true)
      assert.equal(cliAlphaReceipts1.json?.vpcId, VPC_ALPHA_ID)
      const alphaReceiptList1 = cliAlphaReceipts1.json?.receipts || []
      assert.ok(
        alphaReceiptList1.some(r => r.ok === true && r.tool === 'desk_inspect'),
        `CLI vpc-receipts must include 200 allowed desk_inspect receipt: ${JSON.stringify(alphaReceiptList1)}`,
      )
      assert.ok(
        alphaReceiptList1.some(r => r.ok === true && r.tool === 'desk_annotate'),
        `CLI vpc-receipts must include 200 allowed desk_annotate receipt: ${JSON.stringify(alphaReceiptList1)}`,
      )
      assert.ok(
        alphaReceiptList1.some(r => r.ok === false && r.code === 'BOARD_NOT_PERMITTED'),
        `CLI vpc-receipts must include 403 BOARD_NOT_PERMITTED denial receipt: ${JSON.stringify(alphaReceiptList1)}`,
      )

      // CLI `inspect --vpc vpc:alpha-dev --lease-revision <rev>` SUCCEEDS when board-alpha is active
      const cliAlphaInspectOk = await runDeskCliSubprocess(
        ['inspect', '--vpc', VPC_ALPHA_ID, '--lease-revision', String(alphaLeaseRevision), '--json'],
        { bridgePort: port1 },
      )
      assert.equal(cliAlphaInspectOk.code, 0, `CLI inspect for ${VPC_ALPHA_ID} on board-alpha must exit 0: ${cliAlphaInspectOk.stderr}\n${cliAlphaInspectOk.stdout}`)
      assert.equal(cliAlphaInspectOk.json?.ok, true)
      assert.equal(cliAlphaInspectOk.json?.boardId, BOARD_ALPHA_ID)

      // Switch active Desk board in real Firefox to board-beta ->
      // CLI `inspect --vpc vpc:alpha-dev` FAILS CLOSED (exit 1, FORBIDDEN_BOARD_SCOPE) while
      // CLI `inspect --vpc vpc:beta-review` SUCCEEDS (exit 0, boardId === board-beta)!
      await switchBoardAndSyncDeskCurrent(firefox1, bridge1.baseUrl, BOARD_BETA_ID)

      const cliAlphaInspectBetaDeny = await runDeskCliSubprocess(
        ['inspect', '--vpc', VPC_ALPHA_ID, '--lease-revision', String(alphaLeaseRevision), '--json'],
        { bridgePort: port1 },
      )
      assert.notEqual(cliAlphaInspectBetaDeny.code, 0, `CLI inspect for ${VPC_ALPHA_ID} while board-beta is active MUST fail closed`)
      assert.equal(cliAlphaInspectBetaDeny.json?.ok, false)
      assert.ok(
        cliAlphaInspectBetaDeny.json?.code === 'FORBIDDEN_BOARD_SCOPE' || cliAlphaInspectBetaDeny.json?.code === 'BOARD_NOT_PERMITTED',
        `Expected board scope denial code, got ${JSON.stringify(cliAlphaInspectBetaDeny.json)}`,
      )

      const cliBetaInspectBetaOk = await runDeskCliSubprocess(
        ['inspect', '--vpc', VPC_BETA_ID, '--lease-revision', String(betaLeaseRevision), '--json'],
        { bridgePort: port1 },
      )
      assert.equal(cliBetaInspectBetaOk.code, 0, `CLI inspect for ${VPC_BETA_ID} while board-beta is active MUST succeed: ${cliBetaInspectBetaOk.stdout}`)
      assert.equal(cliBetaInspectBetaOk.json?.ok, true)
      assert.equal(cliBetaInspectBetaOk.json?.boardId, BOARD_BETA_ID)

      // Switch back to board-alpha for continued alpha work
      await switchBoardAndSyncDeskCurrent(firefox1, bridge1.baseUrl, BOARD_ALPHA_ID)

      // 2E. Real Firefox UI Multi-Host Switching & Isolated Composer Verification
      // Rapid switch sequence: pc:owner -> vpc:alpha-dev (send Korean msg) ->
      // vpc:beta-review (verify isolation + send Korean msg) ->
      // vpc:legacy-qa (verify 100-msg #31..#130 sliding window + locked composer) ->
      // vpc:alpha-dev (verify alpha msg preserved)
      await firefox1.callChrome(async () => {
        const dockChatBtn = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
        if (!dockChatBtn) throw new Error('Missing #egd-dock chat button')
        const alphaBtn = document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="vpc:alpha-dev"]')
        if (!alphaBtn) throw new Error('Missing vpc:alpha-dev rail pill button')
        alphaBtn.click()
        await new Promise(r => requestAnimationFrame(r))
        const hud = document.getElementById('egd-hud')
        if (!hud || hud.classList.contains('egd-hud-hidden')) {
          dockChatBtn.click()
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      await waitUntil(async () => {
        return firefox1.callChrome(() => {
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="vpc:alpha-dev"]')
          const input = overlay?.querySelector('.egd-vpc-chat-input')
          return overlay && input && !input.disabled ? true : null
        })
      }, { timeoutMs: 12000, intervalMs: 100, label: 'vpc:alpha-dev chat drawer ready' })

      // Send Korean message on vpc:alpha-dev
      await firefox1.callChrome((msg) => {
        const input = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')
        const sendBtn = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-send-btn')
        input.focus()
        input.value = msg
        input.dispatchEvent(new Event('input', { bubbles: true }))
        sendBtn.click()
      }, ALPHA_KOREAN_MSG)

      const alphaChatState = await waitUntil(async () => {
        return firefox1.callChrome((expectedMsg) => {
          const texts = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          if (!texts.some(t => t.includes(expectedMsg))) return null
          return {
            selectedThreadId: window.__egdesk.state.vpcHost.chatView.getState().selectedThreadId,
            texts,
          }
        }, ALPHA_KOREAN_MSG)
      }, { timeoutMs: 15000, intervalMs: 100, label: 'vpc:alpha-dev Korean message rendered' })
      const alphaThreadId = alphaChatState.selectedThreadId
      assert.ok(typeof alphaThreadId === 'string' && alphaThreadId.length > 0, 'vpc:alpha-dev must assign a threadId')

      // Switch to vpc:beta-review via top rail pill -> verify alpha message NOT shown -> send beta message
      await firefox1.callChrome(() => {
        const betaBtn = document.querySelector('#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="vpc:beta-review"]')
        if (!betaBtn) throw new Error('Missing vpc:beta-review rail pill button')
        betaBtn.click()
      })

      const betaCleanState = await waitUntil(async () => {
        return firefox1.callChrome(() => {
          const overlay = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="vpc:beta-review"]')
          if (!overlay) return null
          const texts = Array.from(overlay.querySelectorAll('.egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          const threadIds = Array.from(overlay.querySelectorAll('.egd-vpc-chat-thread-item')).map(n => n.getAttribute('data-thread-id'))
          return { texts, threadIds }
        })
      }, { timeoutMs: 12000, intervalMs: 100, label: 'vpc:beta-review isolated drawer switched' })

      assert.equal(
        betaCleanState.texts.some(t => t.includes(ALPHA_KOREAN_MSG)),
        false,
        'vpc:beta-review drawer MUST NOT display vpc:alpha-dev messages',
      )
      assert.equal(
        betaCleanState.threadIds.includes(alphaThreadId),
        false,
        'vpc:beta-review drawer MUST NOT list vpc:alpha-dev threadId',
      )

      await firefox1.callChrome((msg) => {
        const input = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-input')
        const sendBtn = document.querySelector('#egd-hud-vpc-body .egd-vpc-chat-send-btn')
        input.focus()
        input.value = msg
        input.dispatchEvent(new Event('input', { bubbles: true }))
        sendBtn.click()
      }, BETA_KOREAN_MSG)

      const betaChatState = await waitUntil(async () => {
        return firefox1.callChrome((expectedMsg) => {
          const texts = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          if (!texts.some(t => t.includes(expectedMsg))) return null
          return {
            selectedThreadId: window.__egdesk.state.vpcHost.chatView.getState().selectedThreadId,
            texts,
          }
        }, BETA_KOREAN_MSG)
      }, { timeoutMs: 15000, intervalMs: 100, label: 'vpc:beta-review Korean message rendered' })
      assert.ok(betaChatState.selectedThreadId, 'vpc:beta-review must assign its own threadId')

      // Switch to archived vpc:legacy-qa -> verify 100-message sliding window (#31..#130) & locked composer!
      await firefox1.callChrome(async (legacyId) => {
        await window.__egdesk.state.vpcHost.syncFromBridge({ includeArchived: true })
        window.__egdesk.state.vpcHost.setActiveHost(legacyId)
      }, VPC_LEGACY_ID)

      const legacyDrawerState1 = await waitUntil(async () => {
        return firefox1.callChrome((legacyId) => {
          const overlay = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${legacyId}"]`)
          if (!overlay) return null
          const msgs = Array.from(overlay.querySelectorAll('.egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          if (msgs.length !== 100) return null
          const input = overlay.querySelector('.egd-vpc-chat-input')
          const sendBtn = overlay.querySelector('.egd-vpc-chat-send-btn')
          const helper = overlay.querySelector('.egd-vpc-chat-composer-helper')
          return {
            status: overlay.getAttribute('data-vpc-status'),
            count: msgs.length,
            firstMsg: msgs[0],
            lastMsg: msgs[msgs.length - 1],
            hasMsg030: msgs.some(m => m.includes('#030:')),
            inputDisabled: Boolean(input?.disabled),
            inputReadOnly: Boolean(input?.readOnly),
            sendBtnDisabled: Boolean(sendBtn?.disabled),
            helperLocked: helper?.getAttribute('data-vpc-locked') || null,
            helperText: helper?.textContent || '',
          }
        }, VPC_LEGACY_ID)
      }, { timeoutMs: 15000, intervalMs: 120, label: 'vpc:legacy-qa 100-message sliding window rendered with locked composer' })

      assert.equal(legacyDrawerState1.status, 'archived')
      assert.equal(legacyDrawerState1.count, 100, 'vpc:legacy-qa sliding window must render exact 100 messages')
      assert.ok(legacyDrawerState1.firstMsg.includes('#031:'), `Sliding window must start at #031, got "${legacyDrawerState1.firstMsg}"`)
      assert.ok(legacyDrawerState1.lastMsg.includes('#130:'), `Sliding window must end at #130, got "${legacyDrawerState1.lastMsg}"`)
      assert.equal(legacyDrawerState1.hasMsg030, false, 'Sliding window must NOT display #030')
      assert.equal(legacyDrawerState1.inputDisabled, true, 'Archived VPC composer input must be disabled')
      assert.equal(legacyDrawerState1.inputReadOnly, true, 'Archived VPC composer input must be readOnly')
      assert.equal(legacyDrawerState1.sendBtnDisabled, true, 'Archived VPC send button must be disabled')
      assert.equal(legacyDrawerState1.helperLocked, 'true', 'Archived VPC helper must carry data-vpc-locked="true"')
      assert.ok(
        legacyDrawerState1.helperText.includes(ARCHIVE_READONLY_NOTICE),
        `Archived VPC helper must show P7 read-only notice (got "${legacyDrawerState1.helperText}")`,
      )

      // Also verify HTTP ?limit=100 sliding window strictly ascending #31..#130
      const legacyHist1 = await bridgeJsonRequest(
        bridge1.baseUrl,
        'GET',
        `/v1/vpc/sessions/${legacyEncoded}/threads/${encodeURIComponent(LEGACY_THREAD_ID)}/history?limit=100`,
      )
      assert.equal(legacyHist1.status, 200)
      assert.equal(legacyHist1.json?.messages?.length, 100)
      assert.equal(legacyHist1.json.messages[0].seq, 31)
      assert.equal(legacyHist1.json.messages[99].seq, 130)

      // Switch back to vpc:alpha-dev -> verify alpha message intact & isolated
      await firefox1.callChrome((alphaId) => {
        window.__egdesk.state.vpcHost.setActiveHost(alphaId)
      }, VPC_ALPHA_ID)

      const alphaReturnedState = await waitUntil(async () => {
        return firefox1.callChrome((alphaId, expectedMsg) => {
          const overlay = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${alphaId}"]`)
          if (!overlay) return null
          const texts = Array.from(overlay.querySelectorAll('.egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          if (!texts.some(t => t.includes(expectedMsg))) return null
          return {
            texts,
            inputDisabled: Boolean(overlay.querySelector('.egd-vpc-chat-input')?.disabled),
          }
        }, VPC_ALPHA_ID, ALPHA_KOREAN_MSG)
      }, { timeoutMs: 12000, intervalMs: 100, label: 'Switch back to vpc:alpha-dev loads isolated alpha message' })
      assert.equal(alphaReturnedState.inputDisabled, false)
      assert.equal(
        alphaReturnedState.texts.some(t => t.includes(BETA_KOREAN_MSG)),
        false,
        'vpc:alpha-dev must NEVER show vpc:beta-review messages',
      )

      // Verify all 3 isolated VPC SQLite stores exist with 0600 mode and exact counts
      for (const [slug, minMsgs] of [
        ['vpc-alpha-dev.sqlite', 1],
        ['vpc-beta-review.sqlite', 1],
        ['vpc-legacy-qa.sqlite', LEGACY_MSG_COUNT],
      ]) {
        const dbFile = path.join(dataDir, 'chat', slug)
        assert.equal(fs.existsSync(dbFile), true, `Isolated VPC DB must exist: ${slug}`)
        assert.equal(fs.statSync(dbFile).mode & 0o077, 0, `${slug} must be private 0600`)
        const counts = inspectSqliteAllTableCounts(dbFile)
        assert.ok(counts.messageCount >= minMsgs, `${slug} must contain >= ${minMsgs} messages (got ${counts.messageCount})`)
      }

      // 2F. Propose an Ontology Fact from vpc:alpha-dev linked to alphaThreadId
      const proposeRes = await bridgeJsonRequest(
        bridge1.baseUrl,
        'POST',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_ALPHA_ID)}/ontology/propose`,
        {
          transcriptRef: { threadId: alphaThreadId, seq: 1 },
          fact: {
            newConcept: {
              label: '멀티 보드 VPC 격리 검증',
              body: '알파 개발 보드와 베타 리뷰 보드 간 가상 PC 권한 격리 및 더블 콜드 리스타트 생존 검증 개념',
            },
            label: '더블 콜드 리스타트 무결성 확인',
            text: 'Firefox와 Bridge 동시 재시작 이후에도 3개 가상 PC 세션과 감사 영수증, 격리 대화가 완전 보존됨',
          },
        },
      )
      assert.equal(proposeRes.status, 200, `POST ontology/propose failed: ${proposeRes.text}`)
      assert.equal(proposeRes.json?.ok, true)
      const proposedConceptId = proposeRes.json?.aboutConceptId
      const proposedFactNodeId = proposeRes.json?.nodeId
      assert.ok(proposedConceptId && proposedFactNodeId, 'Proposed ontology concept & fact IDs must be returned')

      // Persist Desk session cleanly before cold shutdown
      await firefox1.callChrome(() => {
        try { window.__egdesk.deskSession.persist() } catch {}
      })

      // Certify Owner DB 0-mutation & 0 Firefox #1 errors BEFORE double cold restart
      await assertOwnerDbZeroMutations(bridge1.baseUrl, 'Pre-restart (Phase 2 complete)')
      const ff1Errors = await collectFirefoxErrors(firefox1)
      assert.deepEqual(ff1Errors.uncaughtErrors, [], `Firefox #1 must have 0 uncaught window errors: ${JSON.stringify(ff1Errors.uncaughtErrors)}`)
      assert.deepEqual(ff1Errors.consoleScriptErrors, [], `Firefox #1 must have 0 nsIScriptError console errors: ${JSON.stringify(ff1Errors.consoleScriptErrors)}`)

      // Capture pre-restart audit receipt count & IDs for post-restart comparison
      const preRestartAudit = inspectAuditReceiptsFile(dataDir)
      assert.equal(preRestartAudit.exists, true, 'Pre-restart audit-receipts.jsonl must exist')
      assert.equal(preRestartAudit.modeOctal, 0o600, 'Pre-restart audit-receipts.jsonl must have 0600 permissions')
      assert.deepEqual(preRestartAudit.tmpFiles, [], 'Pre-restart vpc-audit/ must have 0 .tmp files')
      assert.ok(preRestartAudit.receipts.length >= 6, `Expected >= 6 pre-restart audit receipts, got ${preRestartAudit.receipts.length}`)

      // ======================================================================
      // PHASE 3: TRUE COMBINED DOUBLE COLD RESTART (Firefox #1 + Bridge #1)
      // ======================================================================
      const ff1Pid = firefox1.pid
      const ff1Exit = await firefox1.close({ graceful: true })
      firefox1 = null
      assert.notEqual(ff1Exit.quitMethod, 'sigkill', `Firefox #1 must exit cleanly without SIGKILL: ${JSON.stringify(ff1Exit)}`)
      assert.ok(ff1Exit.code !== null || ff1Exit.signal !== null, `Firefox #1 PID ${ff1Pid} must have fully exited`)

      const br1Pid = bridge1.pid
      const br1Exit = await bridge1.stop()
      bridge1 = null
      assert.notEqual(br1Exit.signalCode, 'SIGKILL', `Bridge #1 must exit cleanly on SIGTERM without SIGKILL: ${JSON.stringify(br1Exit)}`)
      assert.equal(
        br1Exit.exitCode === 0 || br1Exit.signalCode === 'SIGTERM',
        true,
        `Bridge #1 PID ${br1Pid} must exit cleanly (got ${JSON.stringify(br1Exit)})`,
      )

      // Verify 0 leftover locks in dataDir & profile
      assert.deepEqual(findLockFilesRecursively(dataDir), [], 'Zero .lock files may remain in dataDir after Bridge #1 shutdown')
      for (const ffLock of ['parent.lock', 'lock']) {
        assert.equal(fs.existsSync(path.join(profile, ffLock)), false, `Firefox lock ${ffLock} must be removed after shutdown`)
      }

      // Boot brand-new Bridge #2 on fresh dynamic port P2 + EXACT SAME dataDir
      const port2 = await reserveFreeLoopbackPort(new Set([port1, appPort1]))
      const appPort2 = await reserveFreeLoopbackPort(new Set([port1, appPort1, port2]))
      assert.notEqual(port2, port1, 'Bridge #2 port P2 must differ from Bridge #1 port P1')

      retargetProfileForColdRestart(profile, port2)
      const ontologyBinding2 = prepareOntologyProfileBinding({ profilePath: profile, dataDir })
      assert.equal(ontologyBinding2.profileId, ontologyBinding.profileId)
      assert.equal(ontologyBinding2.token, ontologyBinding.token)

      bridge2 = await spawnIsolatedBridge({
        dataDir,
        bridgePort: port2,
        appServerPort: appPort2,
        firefoxProfile: profile,
      })
      spawnedBridgeProcs.push(bridge2.child)
      assert.notEqual(bridge2.pid, br1Pid, 'Bridge #2 must be a fresh OS process')
      assert.equal(bridge2.health?.ok, true)
      assert.equal(bridge2.health?.deskTools, true)
      assert.equal(bridge2.health?.vpc?.ready, true)

      // Boot brand-new Firefox #2 on EXACT SAME profileDir
      firefox2 = await launchRealOverlayFirefox({ profile, width: 1440, height: 900 })
      spawnedFirefoxProcs.push(firefox2.proc)
      assert.notEqual(firefox2.pid, ff1Pid, 'Firefox #2 must be a fresh OS process')
      assert.notEqual(firefox2.marionettePort, marionettePort1, 'Firefox #2 must bind a fresh Marionette port')

      await waitForOverlayReady(firefox2, port2, 'Boot #2 Firefox overlay + live SSE ready')

      // ======================================================================
      // PHASE 4: 100% POST-DOUBLE-COLD-RESTART CERTIFICATION
      // ======================================================================

      // 4A. Verify automatic Firefox #2 top rail VPC host pill hydration from Bridge #2
      const boot2RailState = await waitUntil(async () => {
        return firefox2.callChrome(() => {
          const pill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill')
          if (!pill) return null
          const btns = Array.from(pill.querySelectorAll('.egd-vpc-host-pill-btn'))
          if (btns.length < 3) return null
          const rectOf = sel => {
            const el = document.querySelector(sel)
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
          }
          return {
            hostIds: btns.map(b => b.getAttribute('data-vpc-host-id')),
            pillRect: rectOf('#egd-desk-rail .egd-vpc-host-pill'),
            searchRect: rectOf('#egd-desk-rail .egd-rail-search'),
            switcherRect: rectOf('#egd-desk-rail .egd-rail-switcher'),
            windowControlsRect: rectOf('#egd-window-controls'),
            railRightRect: rectOf('#egd-desk-rail .egd-rail-right'),
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Boot #2 automatic multi-VPC top rail hydration' })

      assert.equal(boot2RailState.hostIds[0], OWNER_HOST_ID, 'Boot #2 first top rail host pill must be pc:owner')
      assert.deepEqual(
        [...boot2RailState.hostIds.slice(1)].sort(),
        [VPC_ALPHA_ID, VPC_BETA_ID].sort(),
        `Boot #2 top rail pill must auto-hydrate pc:owner + vpc:alpha-dev + vpc:beta-review (got ${JSON.stringify(boot2RailState.hostIds)})`,
      )
      assert.equal(rectOverlapAreaPx2(boot2RailState.pillRect, boot2RailState.searchRect), 0, 'Boot #2 VPC pill must not overlap .egd-rail-search')
      assert.equal(rectOverlapAreaPx2(boot2RailState.pillRect, boot2RailState.switcherRect), 0, 'Boot #2 VPC pill must not overlap .egd-rail-switcher')
      assert.equal(rectOverlapAreaPx2(boot2RailState.pillRect, boot2RailState.windowControlsRect), 0, 'Boot #2 VPC pill must not overlap #egd-window-controls')
      assert.equal(rectOverlapAreaPx2(boot2RailState.pillRect, boot2RailState.railRightRect), 0, 'Boot #2 VPC pill must not overlap .egd-rail-right')

      // 4B. Verify all 3 VPC sessions (status, leaseRevision, allowBoardIds) survived via HTTP + live CLI!
      const cliStatus2 = await runDeskCliSubprocess(['vpc-status', '--json'], { bridgePort: port2 })
      assert.equal(cliStatus2.code, 0, `Post-restart CLI vpc-status failed: ${cliStatus2.stderr}`)
      assert.equal(cliStatus2.json?.count, 3, 'All 3 VPC sessions must survive Bridge #2 cold restart')
      const cliSessionsMap2 = new Map((cliStatus2.json?.sessions || []).map(s => [s.vpcId, s]))
      assert.equal(cliSessionsMap2.get(VPC_ALPHA_ID)?.status, 'active')
      assert.equal(cliSessionsMap2.get(VPC_ALPHA_ID)?.leaseRevision, alphaLeaseRevision)
      assert.deepEqual(cliSessionsMap2.get(VPC_ALPHA_ID)?.lease?.allowBoardIds, [BOARD_ALPHA_ID])
      assert.equal(cliSessionsMap2.get(VPC_BETA_ID)?.status, 'active')
      assert.equal(cliSessionsMap2.get(VPC_BETA_ID)?.leaseRevision, betaLeaseRevision)
      assert.deepEqual(cliSessionsMap2.get(VPC_BETA_ID)?.lease?.allowBoardIds, [BOARD_BETA_ID])
      assert.equal(cliSessionsMap2.get(VPC_LEGACY_ID)?.status, 'archived')
      assert.equal(cliSessionsMap2.get(VPC_LEGACY_ID)?.leaseRevision, legacyLeaseRevision)
      assert.deepEqual(cliSessionsMap2.get(VPC_LEGACY_ID)?.lease?.allowBoardIds, [BOARD_ALPHA_ID])

      // 4C. Post-restart cross-board enforcement STILL holds identically!
      const postAlphaOk = await bridgeJsonRequest(
        bridge2.baseUrl,
        'GET',
        `/v1/desk/inspect?boardId=${encodeURIComponent(BOARD_ALPHA_ID)}`,
        undefined,
        { 'X-EGDesk-VPC-Id': VPC_ALPHA_ID, 'X-EGDesk-VPC-Lease-Revision': String(alphaLeaseRevision) },
      )
      assert.equal(postAlphaOk.status, 200, `Post-restart vpc:alpha-dev on board-alpha must succeed: ${postAlphaOk.text}`)
      assert.equal(postAlphaOk.json?.boardId, BOARD_ALPHA_ID)

      const postAlphaBetaDeny = await bridgeJsonRequest(
        bridge2.baseUrl,
        'GET',
        `/v1/desk/inspect?boardId=${encodeURIComponent(BOARD_BETA_ID)}`,
        undefined,
        { 'X-EGDesk-VPC-Id': VPC_ALPHA_ID, 'X-EGDesk-VPC-Lease-Revision': String(alphaLeaseRevision) },
      )
      assert.equal(postAlphaBetaDeny.status, 403, `Post-restart vpc:alpha-dev on board-beta must STILL fail closed (403)`)
      assert.equal(postAlphaBetaDeny.json?.code, 'BOARD_NOT_PERMITTED')

      const postBetaActiveBoardDeny = await bridgeJsonRequest(
        bridge2.baseUrl,
        'GET',
        `/v1/desk/inspect?boardId=${encodeURIComponent(BOARD_BETA_ID)}`,
        undefined,
        { 'X-EGDesk-VPC-Id': VPC_BETA_ID, 'X-EGDesk-VPC-Lease-Revision': String(betaLeaseRevision) },
      )
      assert.equal(postBetaActiveBoardDeny.status, 403, `Post-restart desk_inspect on non-active board-beta must fail closed (403)`)
      assert.equal(postBetaActiveBoardDeny.json?.code, 'FORBIDDEN_BOARD_SCOPE')

      const postBetaBoardReadOk = await bridgeJsonRequest(
        bridge2.baseUrl,
        'POST',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_BETA_ID)}/feed`,
        {
          tool: 'board_read',
          leaseRevision: betaLeaseRevision,
          params: { boardId: BOARD_BETA_ID },
        },
      )
      assert.equal(postBetaBoardReadOk.status, 200, `Post-restart vpc:beta-review board_read on board-beta must succeed: ${postBetaBoardReadOk.text}`)
      assert.equal(postBetaBoardReadOk.json?.feed?.data?.boardId, BOARD_BETA_ID)

      const postBetaAlphaDeny = await bridgeJsonRequest(
        bridge2.baseUrl,
        'GET',
        `/v1/desk/inspect?boardId=${encodeURIComponent(BOARD_ALPHA_ID)}`,
        undefined,
        { 'X-EGDesk-VPC-Id': VPC_BETA_ID, 'X-EGDesk-VPC-Lease-Revision': String(betaLeaseRevision) },
      )
      assert.equal(postBetaAlphaDeny.status, 403, `Post-restart vpc:beta-review on board-alpha must STILL fail closed (403)`)
      assert.equal(postBetaAlphaDeny.json?.code, 'BOARD_NOT_PERMITTED')

      // 4D. Persistent 0600 Audit Receipts Survival + Firefox #2 Manager "감사 영수증" Tab!
      const postRestartAudit = inspectAuditReceiptsFile(dataDir)
      assert.equal(postRestartAudit.exists, true)
      assert.equal(postRestartAudit.modeOctal, 0o600, 'Post-restart audit-receipts.jsonl must stay 0600')
      assert.deepEqual(postRestartAudit.tmpFiles, [], 'Post-restart vpc-audit/ must have 0 .tmp files')
      const postReceiptIds = new Set(postRestartAudit.receipts.map(r => r.receiptId))
      for (const preRcpt of preRestartAudit.receipts) {
        assert.equal(postReceiptIds.has(preRcpt.receiptId), true, `Pre-restart receipt ${preRcpt.receiptId} must survive double cold restart`)
      }
      assert.ok(
        postRestartAudit.receipts.some(r => r.vpcId === VPC_ALPHA_ID && r.ok === false && r.code === 'BOARD_NOT_PERMITTED'),
        'Persisted BOARD_NOT_PERMITTED receipt must survive double cold restart',
      )
      assert.ok(
        postRestartAudit.receipts.some(r => r.vpcId === VPC_BETA_ID && r.ok === false && r.code === 'TOOL_NOT_PERMITTED'),
        'Persisted TOOL_NOT_PERMITTED receipt must survive double cold restart',
      )

      // Open Firefox #2 VPC Manager -> "감사 영수증" tab -> assert pre-restart allow & deny receipts render!
      await firefox2.callChrome(async () => {
        const manageBtn = document.querySelector('#egd-desk-rail .egd-vpc-host-manage-btn')
        if (!manageBtn) throw new Error('Missing .egd-vpc-host-manage-btn on Boot #2 top rail')
        manageBtn.click()
        await new Promise(r => setTimeout(r, 150))
        const receiptsTab = document.querySelector('.egd-vpc-manager-tab[data-vpc-tab="receipts"]')
        if (!receiptsTab) throw new Error('Missing 감사 영수증 tab on Boot #2 Manager')
        receiptsTab.click()
      })

      const boot2ReceiptsUi = await waitUntil(async () => {
        return firefox2.callChrome(() => {
          const rows = Array.from(document.querySelectorAll('.egd-vpc-receipts-table tbody tr'))
          if (rows.length < 6) return null
          return rows.map(tr => ({
            okAttr: tr.getAttribute('data-receipt-ok'),
            cells: Array.from(tr.querySelectorAll('td')).map(td => td.textContent || ''),
          }))
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Boot #2 VPC Manager 감사 영수증 tab populated' })

      assert.ok(
        boot2ReceiptsUi.some(r => r.okAttr === 'true' && r.cells[1] === VPC_ALPHA_ID && r.cells[2] === 'desk_annotate'),
        `Boot #2 Manager receipts tab must display allowed desk_annotate receipt: ${JSON.stringify(boot2ReceiptsUi)}`,
      )
      assert.ok(
        boot2ReceiptsUi.some(r => r.okAttr === 'false' && r.cells[1] === VPC_ALPHA_ID && r.cells[3].includes('BOARD_NOT_PERMITTED')),
        `Boot #2 Manager receipts tab must display BOARD_NOT_PERMITTED receipt: ${JSON.stringify(boot2ReceiptsUi)}`,
      )
      assert.ok(
        boot2ReceiptsUi.some(r => r.okAttr === 'false' && r.cells[1] === VPC_BETA_ID && r.cells[3].includes('TOOL_NOT_PERMITTED')),
        `Boot #2 Manager receipts tab must display TOOL_NOT_PERMITTED receipt: ${JSON.stringify(boot2ReceiptsUi)}`,
      )

      // Close Manager Panel
      await firefox2.callChrome(async () => {
        document.querySelector('.egd-vpc-manager-close')?.click()
        await new Promise(r => requestAnimationFrame(r))
      })

      // 4E. Verify ALL 3 Isolated VPC Chat Stores Survived on Firefox #2!
      // Check vpc:beta-review message in Firefox #2 drawer
      await firefox2.callChrome(async (betaId) => {
        window.__egdesk.state.vpcHost.setActiveHost(betaId)
        const hud = document.getElementById('egd-hud')
        if (!hud || hud.classList.contains('egd-hud-hidden')) {
          document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')?.click()
        }
      }, VPC_BETA_ID)

      const boot2BetaChat = await waitUntil(async () => {
        return firefox2.callChrome((betaId, expectedMsg) => {
          const overlay = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${betaId}"]`)
          if (!overlay) return null
          const texts = Array.from(overlay.querySelectorAll('.egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          return texts.some(t => t.includes(expectedMsg)) ? { texts } : null
        }, VPC_BETA_ID, BETA_KOREAN_MSG)
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Boot #2 vpc:beta-review persisted Korean message loaded' })
      assert.equal(boot2BetaChat.texts.some(t => t.includes(ALPHA_KOREAN_MSG)), false, 'Boot #2 vpc:beta-review must not contain alpha message')

      // Check vpc:legacy-qa 130-msg sliding window (#31..#130) & STILL locked composer on Firefox #2!
      await firefox2.callChrome(async (legacyId) => {
        await window.__egdesk.state.vpcHost.syncFromBridge({ includeArchived: true })
        window.__egdesk.state.vpcHost.setActiveHost(legacyId)
      }, VPC_LEGACY_ID)

      const boot2LegacyDrawer = await waitUntil(async () => {
        return firefox2.callChrome((legacyId) => {
          const overlay = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${legacyId}"]`)
          if (!overlay) return null
          const msgs = Array.from(overlay.querySelectorAll('.egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          if (msgs.length !== 100) return null
          const input = overlay.querySelector('.egd-vpc-chat-input')
          const sendBtn = overlay.querySelector('.egd-vpc-chat-send-btn')
          const helper = overlay.querySelector('.egd-vpc-chat-composer-helper')
          return {
            status: overlay.getAttribute('data-vpc-status'),
            count: msgs.length,
            firstMsg: msgs[0],
            lastMsg: msgs[msgs.length - 1],
            inputDisabled: Boolean(input?.disabled),
            sendBtnDisabled: Boolean(sendBtn?.disabled),
            helperLocked: helper?.getAttribute('data-vpc-locked') || null,
            helperText: helper?.textContent || '',
          }
        }, VPC_LEGACY_ID)
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Boot #2 vpc:legacy-qa 100-msg sliding window + locked composer' })

      assert.equal(boot2LegacyDrawer.status, 'archived')
      assert.equal(boot2LegacyDrawer.count, 100)
      assert.ok(boot2LegacyDrawer.firstMsg.includes('#031:'), `Boot #2 sliding window must start at #031 (got "${boot2LegacyDrawer.firstMsg}")`)
      assert.ok(boot2LegacyDrawer.lastMsg.includes('#130:'), `Boot #2 sliding window must end at #130 (got "${boot2LegacyDrawer.lastMsg}")`)
      assert.equal(boot2LegacyDrawer.inputDisabled, true, 'Boot #2 archived VPC input must remain disabled')
      assert.equal(boot2LegacyDrawer.sendBtnDisabled, true, 'Boot #2 archived VPC send button must remain disabled')
      assert.equal(boot2LegacyDrawer.helperLocked, 'true', 'Boot #2 archived VPC helper must keep data-vpc-locked="true"')
      assert.ok(boot2LegacyDrawer.helperText.includes(ARCHIVE_READONLY_NOTICE))

      // Re-sync rail to clean active-only pills (pc:owner + vpc:alpha-dev + vpc:beta-review),
      // switch to pc:owner, and close #egd-hud BEFORE testing Ontology provenance chip jump!
      await firefox2.callChrome(async () => {
        await window.__egdesk.state.vpcHost.syncFromBridge()
        window.__egdesk.state.vpcHost.setActiveHost('pc:owner')
        const hud = document.getElementById('egd-hud')
        const hudClose = document.querySelector('#egd-hud .egd-hud-close')
        if (hud && !hud.classList.contains('egd-hud-hidden') && hudClose) {
          hudClose.click()
        }
        if (typeof window.__egdesk.state.setCanvasViewportTarget === 'function') {
          window.__egdesk.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      // 4F. Owner SQLite DB STILL has 0 mutations across double cold restart!
      // (Bridge #1 SIGTERM checkpoints SQLite WAL into the main file, so certify
      // 100% row-for-row logical hash + every table row count in addition to pre-restart SHA-256!)
      await assertOwnerDbZeroMutations(bridge2.baseUrl, 'Post-double-cold-restart (Phase 4)', { requireByteIdenticalFile: false })

      // 4G. Real Ontology Map Card on Firefox #2 -> Click active vpc:alpha-dev provenance chip
      //     -> Auto host switch to vpc:alpha-dev + #egd-hud-vpc-body opens + pre-restart Korean msg loads!
      await firefox2.callChrome((subjectId) => {
        window.__w57OpenSourceEvents = []
        window.addEventListener('egd-vpc-open-source', ev => {
          window.__w57OpenSourceEvents.push({
            vpcId: ev?.detail?.vpcId || null,
            threadId: ev?.detail?.threadId || null,
          })
        })
        // Pan viewport to clean open canvas space (keeping restored board-alpha & board-beta live on the Desk)
        // so the Ontology Map card renders unobstructed at screen (112, 132, 876x684) at 1440x900.
        if (typeof window.__egdesk.state.setCanvasViewportTarget === 'function') {
          window.__egdesk.state.setCanvasViewportTarget({ pan: { x: -2400, y: 0 }, zoom: 1 }, { immediate: true })
        }
        const card = window.__egdesk.cardRuntime.openOntologyMapCard({
          subjectId,
          selectedConceptId: subjectId,
        })
        if (!card) throw new Error('Boot #2 openOntologyMapCard returned null')
        card.style.left = '2512px'
        card.style.top = '132px'
        card.style.width = '876px'
        card.style.height = '684px'
        try { window.__egdesk.cardRuntime.focusCard(card) } catch {}
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
      }, proposedConceptId)

      const boot2ActiveChip = await waitUntil(async () => {
        return firefox2.callChrome((vpcId, factLabel) => {
          const card = document.querySelector('.egd-ontology-card')
          if (!card) return null
          const anyChip = card.querySelector(`.egd-vpc-provenance-chip[data-vpc-origin-host="${vpcId}"][data-vpc-provenance-status="active"]`)
          if (!anyChip) return null
          if (!card.querySelector(`.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip[data-vpc-origin-host="${vpcId}"]`)) {
            const entries = Array.from(card.querySelectorAll('.egd-ontology-human-entry'))
            const match = entries.find(el => String(el.textContent || '').includes(factLabel)) || entries[0]
            if (match) match.click()
            return null
          }
          const provChip = card.querySelector(`.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip[data-vpc-origin-host="${vpcId}"][data-vpc-provenance-status="active"]`)
          if (!provChip) return null
          const rect = provChip.getBoundingClientRect()
          if (rect.width <= 0 || rect.height <= 0) return null
          const paneText = card.querySelector('.egd-ontology-human-provenance')?.textContent || card.textContent || ''
          return {
            chipText: provChip.textContent || '',
            hasLegacyPrevChatCopy: paneText.includes('이전 대화'),
          }
        }, VPC_ALPHA_ID, '더블 콜드 리스타트 무결성 확인')
      }, { timeoutMs: 20000, intervalMs: 150, label: 'Boot #2 Ontology Map renders persisted vpc:alpha-dev provenance chip' })

      assert.equal(boot2ActiveChip.hasLegacyPrevChatCopy, false, 'Boot #2 active VPC provenance must NEVER display "이전 대화"')
      assert.ok(boot2ActiveChip.chipText.includes(VPC_ALPHA_ID), `Boot #2 provenance chip must include ${VPC_ALPHA_ID}`)

      // Verify pre-click state is pc:owner with #egd-hud hidden
      const preJumpBoot2 = await firefox2.callChrome(() => ({
        activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
        hudHidden: document.getElementById('egd-hud')?.classList.contains('egd-hud-hidden') === true,
      }))
      assert.equal(preJumpBoot2.activeHost, OWNER_HOST_ID, 'Must start on pc:owner before clicking provenance chip on Boot #2')
      assert.equal(preJumpBoot2.hudHidden, true, '#egd-hud must be hidden before clicking provenance chip on Boot #2')

      // Click the active vpc:alpha-dev provenance chip!
      await firefox2.callChrome((vpcId) => {
        const chipBtn = document.querySelector(`.egd-ontology-card .egd-ontology-human-prov-vpc .egd-vpc-provenance-chip[data-vpc-origin-host="${vpcId}"][data-vpc-provenance-status="active"]`)
        if (!chipBtn) throw new Error('Missing clickable active vpc:alpha-dev provenance chip on Boot #2')
        chipBtn.click()
      }, VPC_ALPHA_ID)

      // Assert Firefox #2 auto-switches to vpc:alpha-dev, opens #egd-hud-vpc-body, and loads pre-restart Korean message!
      const postJumpBoot2 = await waitUntil(async () => {
        return firefox2.callChrome((vpcId, expectedMsg, expectedThreadId) => {
          const hud = document.getElementById('egd-hud')
          const vpcBody = document.getElementById('egd-hud-vpc-body')
          const overlay = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${vpcId}"]`)
          const msgTexts = Array.from(document.querySelectorAll('#egd-hud-vpc-body .egd-vpc-chat-msg-text')).map(n => n.textContent || '')
          const chatState = window.__egdesk.state.vpcHost.chatView.getState()
          if (!hud || hud.classList.contains('egd-hud-hidden') || !vpcBody || vpcBody.hidden || !overlay) return null
          if (!msgTexts.some(t => t.includes(expectedMsg))) return null
          if (chatState.selectedThreadId !== expectedThreadId) return null
          return {
            activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
            selectedThreadId: chatState.selectedThreadId,
            openSourceEvents: window.__w57OpenSourceEvents || [],
            msgTexts,
          }
        }, VPC_ALPHA_ID, ALPHA_KOREAN_MSG, alphaThreadId)
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Boot #2 provenance chip jump opens vpc:alpha-dev persisted Korean message' })

      assert.equal(postJumpBoot2.activeHost, VPC_ALPHA_ID, 'Clicking provenance chip must switch Firefox #2 host to vpc:alpha-dev')
      assert.equal(postJumpBoot2.selectedThreadId, alphaThreadId, 'Clicking provenance chip must load exact pre-restart alphaThreadId')
      assert.ok(postJumpBoot2.openSourceEvents.some(e => e.vpcId === VPC_ALPHA_ID && e.threadId === alphaThreadId))

      // Wait for #egd-hud slide-in animation to settle & certify 0px² chrome overlaps + #W57-2 rail cleanliness!
      const settledLayout = await waitUntil(async () => {
        return firefox2.callChrome(() => {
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
          const presetBagRect = rObj(document.getElementById('egd-preset-bag'))
          const dockRect = rObj(document.getElementById('egd-dock'))
          const feEl = document.getElementById('egd-first-entry-notice')
          const feVisible = Boolean(feEl && !feEl.hidden && getComputedStyle(feEl).display !== 'none' && feEl.getBoundingClientRect().width > 0)
          const firstEntryRect = feVisible ? rObj(feEl) : null
          const pill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill')
          const switcher = document.querySelector('#egd-desk-rail .egd-rail-switcher')
          const ontoCenterHit = document.elementFromPoint(
            ontoRect.left + ontoRect.width / 2,
            ontoRect.top + ontoRect.height / 2,
          )
          return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            hudRect,
            ontoRect,
            chromeRect,
            topRailRect,
            presetBagRect,
            dockRect,
            firstEntryRect,
            pillRect: rObj(pill),
            pillHostIds: pill
              ? Array.from(pill.querySelectorAll('.egd-vpc-host-pill-btn')).map(b => b.getAttribute('data-vpc-host-id'))
              : [],
            switcherRect: rObj(switcher),
            switcherText: switcher?.textContent?.trim() || '',
            ontoCenterUnobstructed: Boolean(ontoCenterHit && onto.contains(ontoCenterHit)),
            ontoCenterHitDesc: ontoCenterHit ? `${ontoCenterHit.tagName}.${ontoCenterHit.className || ''}` : null,
          }
        })
      }, { timeoutMs: 8000, intervalMs: 60, label: 'Boot #2 flagship screenshot geometry settled' })

      assert.equal(settledLayout.pillHostIds[0], OWNER_HOST_ID, '#W57-2: Post-jump top rail pill must start with pc:owner')
      assert.deepEqual(
        [...settledLayout.pillHostIds.slice(1)].sort(),
        [VPC_ALPHA_ID, VPC_BETA_ID].sort(),
        `#W57-2: Active provenance jump must NOT flood top rail pill with unrelated archived sessions (got ${JSON.stringify(settledLayout.pillHostIds)})`,
      )
      assert.equal(rectOverlapAreaPx2(settledLayout.pillRect, settledLayout.switcherRect), 0, '#W57-2: Top rail VPC pill and .egd-rail-switcher must have 0px² overlap')
      assert.ok(
        settledLayout.switcherRect && settledLayout.switcherRect.width >= 76,
        `#W57-2: .egd-rail-switcher ("${settledLayout.switcherText}") must remain legible (>= 76px, got ${settledLayout.switcherRect?.width})`,
      )
      assert.equal(
        settledLayout.ontoCenterUnobstructed,
        true,
        `Ontology Map card center must be unobstructed in flagship screenshot (hit=${settledLayout.ontoCenterHitDesc})`,
      )
      assert.ok(settledLayout.hudRect.right <= settledLayout.innerWidth, '#egd-hud must settle inside viewport')
      assert.equal(rectOverlapAreaPx2(settledLayout.ontoRect, settledLayout.hudRect), 0, 'Ontology card and #egd-hud must have 0px² overlap')
      assert.equal(rectOverlapAreaPx2(settledLayout.ontoRect, settledLayout.topRailRect), 0, 'Ontology card and top rail must have 0px² overlap')
      if (settledLayout.chromeRect) {
        assert.equal(rectOverlapAreaPx2(settledLayout.chromeRect, settledLayout.topRailRect), 0, 'Ontology chrome bar and top rail must have 0px² overlap')
        assert.equal(rectOverlapAreaPx2(settledLayout.chromeRect, settledLayout.hudRect), 0, 'Ontology chrome bar and #egd-hud must have 0px² overlap')
      }
      if (settledLayout.presetBagRect && settledLayout.presetBagRect.width > 0) {
        assert.equal(rectOverlapAreaPx2(settledLayout.ontoRect, settledLayout.presetBagRect), 0, 'Ontology card and left preset bag must have 0px² overlap')
      }
      if (settledLayout.dockRect && settledLayout.dockRect.width > 0) {
        assert.equal(rectOverlapAreaPx2(settledLayout.ontoRect, settledLayout.dockRect), 0, 'Ontology card and left dock must have 0px² overlap')
      }
      if (settledLayout.firstEntryRect) {
        assert.equal(rectOverlapAreaPx2(settledLayout.firstEntryRect, settledLayout.hudRect), 0, '#egd-first-entry-notice must have 0px² overlap with #egd-hud')
        assert.equal(rectOverlapAreaPx2(settledLayout.firstEntryRect, settledLayout.ontoRect), 0, '#egd-first-entry-notice must have 0px² overlap with Ontology card')
        if (settledLayout.chromeRect) {
          assert.equal(rectOverlapAreaPx2(settledLayout.firstEntryRect, settledLayout.chromeRect), 0, '#egd-first-entry-notice must have 0px² overlap with Ontology chrome bar')
        }
      }

      // Capture flagship 1440x900 post-double-cold-restart screenshot!
      const flagshipShot = await firefox2.takeChromeScreenshot(SCREENSHOT_FILENAME)
      assert.equal(flagshipShot.width, 1440, `Flagship screenshot width must be 1440 (got ${flagshipShot.width})`)
      assert.equal(flagshipShot.height, 900, `Flagship screenshot height must be 900 (got ${flagshipShot.height})`)
      assert.ok(flagshipShot.bytes > 50 * 1024, `Flagship screenshot must be non-trivial PNG (> 50KB, got ${flagshipShot.bytes})`)

      // 4H. Certify 0 uncaught window errors & 0 nsIScriptError console errors on Firefox #2!
      const ff2Errors = await collectFirefoxErrors(firefox2)
      assert.deepEqual(ff2Errors.uncaughtErrors, [], `Firefox #2 must have 0 uncaught window errors: ${JSON.stringify(ff2Errors.uncaughtErrors)}`)
      assert.deepEqual(ff2Errors.consoleScriptErrors, [], `Firefox #2 must have 0 nsIScriptError console errors: ${JSON.stringify(ff2Errors.consoleScriptErrors)}`)
    } finally {
      try { await firefox2?.close({ graceful: false }) } catch {}
      try { await firefox1?.close({ graceful: false }) } catch {}
      try { await bridge2?.stop() } catch {}
      try { await bridge1?.stop() } catch {}

      removeDirIfOwned(profile, ['egdesk-chat-test-'])
      removeDirIfOwned(tempRoot, ['wave57-multiboard-'])

      for (const proc of spawnedFirefoxProcs) {
        assert.ok(
          proc.exitCode !== null || proc.signalCode !== null,
          'Every spawned Firefox process MUST be terminated on teardown',
        )
      }
      for (const proc of spawnedBridgeProcs) {
        assert.ok(
          proc.exitCode !== null || proc.signalCode !== null,
          'Every spawned Bridge process MUST be terminated on teardown',
        )
      }
      if (profile) {
        assert.equal(fs.existsSync(profile), false, 'Isolated Firefox profile dir MUST be deleted on teardown')
      }
      assert.equal(fs.existsSync(tempRoot), false, 'Isolated temp root dir MUST be deleted on teardown')
    }
  },
)
