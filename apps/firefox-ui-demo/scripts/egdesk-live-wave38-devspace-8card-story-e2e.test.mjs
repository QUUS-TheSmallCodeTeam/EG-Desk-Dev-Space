/**
 * egdesk-live-wave38-devspace-8card-story-e2e.test.mjs
 *
 * Cycle D12-A — Wave 38: REAL-WORLD 8-CARD "EG-DESK DEV-SPACE" SEQUENTIAL MULTI-TURN
 * CONTEXTUAL PLACEMENT SIMULATION IN REAL FULL-OVERLAY `browser.xhtml` FIREFOX
 *
 * Runs end-to-end across REAL 2-process:
 *   Real Headless Firefox (`browser.xhtml` + `eg-desk-surface.uc.js` + `eg-desk-surface.uc.css`
 *   + all `overlay/resources/*.sys.mjs`, 1600x960)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_DESK_TOOLS=on`, `EGDESK_VPC=1`)
 *   <-- real HTTP -->
 *   Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *
 * Scenario:
 *   0. Human Pre-Existing Morning Workspace (3 Real Cards + 1 Open Entity Frame — NEVER MOVED!):
 *      - H1: Real Browser Card (`EG-Desk 설계 명세서`, isolated local loopback HTML)
 *      - H2: Real Memo Card (`대표님 아침 검토 체크리스트`)
 *      - H3: Real Visual Widget (`chart:bar` — `기존 라운드 검증 기준선`)
 *      - Open Entity Frame (`핵심 개발 진행`) grouping H2 & H3
 *
 *   1. Turn 1 (`explain-anchor` anchored to H1, ZERO explicit x/y):
 *      Spawn `diagram:layered` (`4축 공간 설계 아키텍처`)
 *   2. Turn 2 (`compare-with` [compare-anchor] anchored to Turn 1, ZERO explicit x/y):
 *      Spawn `compare:table` (`실반영 전후 품질 지표표 v1`)
 *   3. Turn 3 (`extend-flow` anchored to Turn 2, ZERO explicit x/y):
 *      Spawn `diagram:timeline` (`오전 실반영 및 롤백 절차`)
 *   4. Turn 4 (`update-existing` with `undoGroupId`, ZERO explicit x/y):
 *      Update Turn 2's table metrics in-place (`v1 -> v2`), asserting card count stays invariant
 *      and Turn 2 `{x, y}` has 0px drift + 1-step `⌘Z` Undo (`v2 -> v1`) & `⇧⌘Z` Redo (`v1 -> v2`)
 *   5. Turn 5 (`auto` + `desk_connect` + `desk_choreograph`, ZERO explicit x/y):
 *      Spawn `compare:quadrant` (`배포 후속 과제 2x2`), connect 3 story edges
 *      (`H1 -> Turn1` "설계 근거", `Turn1 -> Turn2` "정량 비교", `Turn2 -> Turn3` "실행 단계"),
 *      and register an opt-in 4-step Storyline tour (`cameraMoved: false`)
 *
 * Hard Invariants Verified After EVERY SINGLE TURN (Turns 1, 2, 3, 4, 5):
 *   - Zero Human Disruption: H1, H2, H3 & Entity Frame `{x, y, width, height}` have 0px drift.
 *   - Zero Collisions: ALL pairwise outer card rects (including Layer-2 chrome bar!) have 0px² overlap;
 *     NONE of the AI cards intrude into the unrelated human Entity Frame (0px² overlap).
 *   - Zero HUD Occlusion: Every newly placed card (body + Layer-2 chrome bar) has 0px² overlap against
 *     `#egd-desk-rail`, `#egd-dock`, `#egd-preset-bag`, `#egd-canvas-design-bar`.
 *   - Visual Audit Integrity: Real MCP `desk_audit_visual` on ALL visual widgets passes with 0 defects.
 *   - Real `browser.xhtml` Visual Proof PNGs:
 *     1) `$TMPDIR/wave38-screenshots/w38-01-devspace-8card-overview.png`
 *     2) `$TMPDIR/wave38-screenshots/w38-02-devspace-detail-100pct.png`
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or live dirs.
 *   - Dynamic free loopback ports only; isolated temp profile & dataDir under TMPDIR.
 *   - Guaranteed teardown of all child processes, HTTP servers & temp dirs in `finally`.
 *   - ZERO synthetic secret literals.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createEgdeskMcpServer } from '../helper/egdesk-mcp-core.mjs'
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave38-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave38-d12a-') {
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

function parseMcpToolJson(mcpResult) {
  const text = mcpResult?.content?.[0]?.text
  assert.equal(typeof text, 'string', 'MCP tool call must return text content')
  return JSON.parse(text)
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

async function startLocalSpecPageServer(excludePorts = new Set()) {
  const port = await reserveFreeLoopbackPort(excludePorts)
  const html = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <title>EG-Desk 설계 명세서</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif;
      background: #fafaf9;
      color: #1c1917;
      font-size: 16px;
      line-height: 1.48;
    }
    .eyebrow {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.04em;
      color: #2563eb;
      margin-bottom: 4px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 21px;
      font-weight: 700;
      color: #0c0a09;
    }
    .badges {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      margin-bottom: 10px;
    }
    .badge {
      padding: 2px 8px;
      border-radius: 999px;
      background: #e7e5e4;
      color: #292524;
      font-size: 11px;
      font-weight: 600;
    }
    .badge.ok { background: #dcfce7; color: #166534; }
    ul { margin: 0; padding-left: 18px; }
    li { margin: 5px 0; color: #44403c; }
    strong { color: #1c1917; }
  </style>
</head>
<body>
  <div class="eyebrow">EG-DESK DEV-SPACE · ARCHITECTURE SPEC</div>
  <h1>EG-Desk 설계 명세서</h1>
  <div class="badges">
    <span class="badge ok">4축 공간 배치</span>
    <span class="badge">기존 카드 0px 불변</span>
    <span class="badge">이중 시각 감사</span>
  </div>
  <ul>
    <li><strong>축 1 지형 인식</strong>: 카드·크롬 바·엔티티 프레임·HUD 안전 영역 통합 계산</li>
    <li><strong>축 2 맥락 배치</strong>: explain·compare·extend·update-existing 무좌표 결정</li>
    <li><strong>축 3 연결·동선</strong>: 마그네틱 커넥터 + 옵트인 Storyline 투어</li>
    <li><strong>축 4 원자 복구</strong>: undoGroupId 단위 ⌘Z / ⇧⌘Z 무손실 복원</li>
  </ul>
</body>
</html>`
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(html)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve())
  })
  const closeSync = () => { try { server.close() } catch {} }
  installExitCleanupHooks()
  activeCleanups.add(closeSync)
  return {
    port,
    url: `http://127.0.0.1:${port}/egdesk-architecture-spec`,
    async stop() {
      activeCleanups.delete(closeSync)
      await new Promise(resolve => {
        try { server.close(() => resolve()) } catch { resolve() }
      })
    },
  }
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave38-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave38-claude'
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
  win.__w38UncaughtErrors = [];
  win.addEventListener('error', (ev) => {
    try { win.__w38UncaughtErrors.push(String(ev?.message || ev?.error || 'unknown')); } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try { win.__w38UncaughtErrors.push('rejection:' + String(ev?.reason || 'unknown')); } catch {}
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
    'fs.sys.mjs': '// isolated wave38 test loader stub\n',
    'module_loader.mjs': '// isolated wave38 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave38 test loader stub\n',
    'utils.sys.mjs': '// isolated wave38 test loader stub\n',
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
  assert.ok(binary, 'Firefox binary must be available for Wave 38 real-Firefox certification')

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
        viewport: { width: window.innerWidth, height: window.innerHeight },
        hasDeskTools: Boolean(egd.state?.deskTools?.execute && egd.state?.deskTools?.inspect),
        hasCardChromeLayer: Boolean(egd.state?.cardChromeLayer?.isEnabled?.()),
      }
    }, expectedBridgePort)
  }, { timeoutMs: 30000, intervalMs: 120, label })
}

async function bootIsolatedDeskStack({ prefix = 'wave38-d12a-', width = 1600, height = 960 } = {}) {
  const tempRoot = createPrivateTmpDir(prefix)
  const dataDir = path.join(tempRoot, 'bridge-data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  const bridgePort = await reserveFreeLoopbackPort()
  const appServerPort = await reserveFreeLoopbackPort(new Set([bridgePort]))
  const specServer = await startLocalSpecPageServer(new Set([bridgePort, appServerPort]))
  const loaderDir = writeIsolatedLoaderDir(tempRoot)
  const { profile } = prepareIsolatedOverlayProfile({ loaderDir, bridgePort })
  prepareOntologyProfileBinding({ profilePath: profile, dataDir })

  let bridge = null
  let firefox = null
  try {
    bridge = await spawnIsolatedBridge({ dataDir, bridgePort, appServerPort, firefoxProfile: profile })
    assert.equal(bridge.health.ok, true)
    assert.equal(bridge.health.deskTools, true)

    firefox = await launchRealOverlayFirefox({ profile, width, height })
    const ready = await waitForOverlayReady(firefox, bridgePort, `${prefix} overlay ready`)
    assert.equal(ready.docUri, 'chrome://browser/content/browser.xhtml')
    assert.equal(ready.designVirtualOn, true)
    assert.equal(ready.hasDeskTools, true)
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

    const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 20000 })
    const guide = parseMcpToolJson(await mcp.callTool('egdesk', {}))
    const sessionToken = guide.sessionToken
    assert.ok(typeof sessionToken === 'string' && sessionToken.startsWith('egd-sess-'))

    async function callDesk(action, args = {}) {
      const res = await mcp.callTool('egdesk', { action, args, sessionToken })
      assert.notEqual(res.isError, true, `${action} returned MCP error: ${res.content?.[0]?.text}`)
      return parseMcpToolJson(res)
    }

    async function cleanup() {
      const uncaught = firefox
        ? await firefox.callChrome(() => Array.isArray(window.__w38UncaughtErrors) ? window.__w38UncaughtErrors : []).catch(() => [])
        : []
      if (firefox) {
        await firefox.close({ graceful: true }).catch(() => {})
      }
      if (bridge) {
        await bridge.stop().catch(() => {})
      }
      if (specServer) {
        await specServer.stop().catch(() => {})
      }
      removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
      removeDirIfOwned(tempRoot, ['wave38-'])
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
      specServer,
      mcp,
      sessionToken,
      callDesk,
      cleanup,
    }
  } catch (err) {
    if (firefox) await firefox.close({ graceful: false }).catch(() => {})
    if (bridge) await bridge.stop().catch(() => {})
    if (specServer) await specServer.stop().catch(() => {})
    removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
    removeDirIfOwned(tempRoot, ['wave38-'])
    throw err
  }
}

// ============================================================================
// Live DOM Geometry / HUD / Entity Frame / Chrome Layer Snapshot Collector
// ============================================================================

async function collectFullBoardGeometry(firefox, frameId) {
  return firefox.callChrome(async (targetFrameId) => {
    try { window.__egdesk?.state?.cardChromeLayer?.syncNow?.() } catch {}
    try { window.__egdesk?.state?.canvasConnectors?.syncAll?.() } catch {}
    try { window.__egdesk?.state?.entityFrames?.syncAll?.() } catch {}
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

    const readClientRect = (el) => {
      if (!el || el.hidden || !el.isConnected) return null
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return null
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return null
      return {
        left: Math.round(r.left * 100) / 100,
        top: Math.round(r.top * 100) / 100,
        right: Math.round(r.right * 100) / 100,
        bottom: Math.round(r.bottom * 100) / 100,
        width: Math.round(r.width * 100) / 100,
        height: Math.round(r.height * 100) / 100,
      }
    }

    const zoom = Number.isFinite(window.__egdesk.state.zoom) && window.__egdesk.state.zoom > 0
      ? window.__egdesk.state.zoom
      : 1

    const cards = []
    for (const el of document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card')) {
      if (!el.id || el.hidden || el.classList.contains('egd-side-dock-card')) continue
      const world = {
        x: Math.round(parseFloat(el.style.left) || 0),
        y: Math.round(parseFloat(el.style.top) || 0),
        width: Math.round(parseFloat(el.style.width) || el.offsetWidth || 0),
        height: Math.round(parseFloat(el.style.height) || el.offsetHeight || 0),
      }
      const bodyRect = readClientRect(el)
      const chromeItem = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${CSS.escape(el.id)}"]`)
      const chromeBar = chromeItem?.querySelector?.(':scope > .egd-card-chrome-bar') || null
      const chromeOffscreen = Boolean(
        chromeItem
        && (chromeItem.hidden
          || chromeItem.getAttribute('data-chrome-soft-hidden') === '1'
          || chromeItem.getAttribute('data-chrome-offscreen') === '1'
          || getComputedStyle(chromeItem).visibility === 'hidden'),
      )
      const barRect = readClientRect(chromeBar)
      const isChromeless = el.classList.contains('egd-widget-card-artboard')
      const chromeBarScreenH = (bodyRect && barRect && barRect.top < bodyRect.top)
        ? Math.max(0, Math.min(48, Math.round((bodyRect.top - barRect.top) * 100) / 100))
        : (barRect ? Math.round(barRect.height * 100) / 100 : (isChromeless ? 0 : 32))
      const chromeBarWorldH = Math.ceil(chromeBarScreenH / zoom)
      const intersectsViewport = Boolean(
        bodyRect
        && bodyRect.right > 0
        && bodyRect.left < window.innerWidth
        && bodyRect.bottom > 0
        && bodyRect.top < window.innerHeight,
      )
      const outerWorld = {
        x: world.x,
        y: world.y - chromeBarWorldH,
        width: world.width,
        height: world.height + chromeBarWorldH,
      }
      const outerScreen = bodyRect
        ? {
            left: barRect ? Math.min(bodyRect.left, barRect.left) : bodyRect.left,
            top: barRect ? Math.min(bodyRect.top, barRect.top) : bodyRect.top,
            right: barRect ? Math.max(bodyRect.right, barRect.right) : bodyRect.right,
            bottom: barRect ? Math.max(bodyRect.bottom, barRect.bottom) : bodyRect.bottom,
            width: Math.round(((barRect ? Math.max(bodyRect.right, barRect.right) : bodyRect.right) - (barRect ? Math.min(bodyRect.left, barRect.left) : bodyRect.left)) * 100) / 100,
            height: Math.round(((barRect ? Math.max(bodyRect.bottom, barRect.bottom) : bodyRect.bottom) - (barRect ? Math.min(bodyRect.top, barRect.top) : bodyRect.top)) * 100) / 100,
          }
        : null
      const title = (
        el.querySelector('.egd-widget-card-title, .egd-card-title')?.textContent
        || el.getAttribute('aria-label')
        || ''
      ).trim()
      const textContent = (el.textContent || '').replace(/\s+/g, ' ').trim()
      const topAnchorDeltaPx = (bodyRect && barRect)
        ? Math.round(Math.abs(barRect.bottom - bodyRect.top) * 100) / 100
        : -1
      const leftDeltaPx = (bodyRect && barRect)
        ? Math.round(Math.abs(barRect.left - bodyRect.left) * 100) / 100
        : -1

      cards.push({
        id: el.id,
        isWidget: el.classList.contains('egd-widget-card'),
        isBrowser: el.classList.contains('egd-browser-card'),
        isMemo: el.classList.contains('egd-memo-card'),
        title,
        textSnippet: textContent.slice(0, 320),
        world,
        outerWorld,
        bodyRect,
        barRect,
        outerScreen,
        chromeBarScreenH,
        chromeBarWorldH,
        intersectsViewport,
        chromeOffscreen,
        hasChromeItem: Boolean(chromeItem),
        hasChromeBar: Boolean(barRect),
        topAnchorDeltaPx,
        leftDeltaPx,
      })
    }

    const chromeItems = Array.from(document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item'))
    const orphanChromeIds = chromeItems
      .map(item => item.dataset.cardId)
      .filter(id => !id || !document.getElementById(id))

    const frames = (window.__egdesk.state.entityFrames?.listFrames?.() || []).map(f => {
      const fid = f.frameId || f.id
      const frameEl = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(fid)}"]`)
      const headerEl = frameEl?.querySelector?.('.egd-entity-frame-header') || null
      return {
        id: fid,
        label: f.label || '',
        collapsed: Boolean(f.collapsed),
        cardIds: Array.isArray(f.cardIds) ? [...f.cardIds] : [],
        bounds: f.bounds
          ? {
              x: Math.round(f.bounds.x),
              y: Math.round(f.bounds.y),
              width: Math.round(f.bounds.width),
              height: Math.round(f.bounds.height),
            }
          : null,
        screenRect: readClientRect(frameEl),
        headerScreenRect: readClientRect(headerEl),
      }
    })
    const targetFrame = frames.find(f => f.id === targetFrameId) || null

    const hudRects = {
      rail: readClientRect(document.getElementById('egd-desk-rail')),
      dock: readClientRect(document.getElementById('egd-dock')),
      presetBag: readClientRect(document.getElementById('egd-preset-bag')),
      designBar: readClientRect(document.getElementById('egd-canvas-design-bar')),
      firstEntryNotice: readClientRect(document.getElementById('egd-first-entry-notice')),
      storylineHud: readClientRect(document.getElementById('egd-storyline-hud')),
    }

    const connectors = (window.__egdesk.state.canvasConnectors?.list?.() || []).map(c => {
      const pathEl = document.querySelector(`[data-connector-id="${CSS.escape(c.id)}"] path, path[data-connector-id="${CSS.escape(c.id)}"]`)
      const labelEl = document.querySelector(`[data-connector-id="${CSS.escape(c.id)}"] .egd-connector-label, [data-connector-id="${CSS.escape(c.id)}"] text`)
      return {
        id: c.id,
        from: c.from?.id || c.from,
        to: c.to?.id || c.to,
        label: c.label || '',
        state: c.state || '',
        hasPath: Boolean(pathEl && (pathEl.getAttribute('d') || '').length > 5),
        pathD: pathEl?.getAttribute?.('d') || '',
        labelRendered: Boolean(labelEl && (labelEl.textContent || '').trim().length > 0),
      }
    })

    const storylineEl = document.getElementById('egd-storyline-hud')
    const storyline = {
      registered: window.__egdesk.state.spatialStoryline?.isRegistered?.() === true,
      playing: window.__egdesk.state.spatialStoryline?.isPlaying?.() === true,
      hudVisible: Boolean(storylineEl && !storylineEl.hidden && readClientRect(storylineEl)),
      stepCount: window.__egdesk.state.spatialStoryline?.getStoryline?.()?.steps?.length || 0,
      title: window.__egdesk.state.spatialStoryline?.getStoryline?.()?.title || '',
    }

    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      camera: {
        pan: { x: Math.round((window.__egdesk.state.pan?.x || 0) * 100) / 100, y: Math.round((window.__egdesk.state.pan?.y || 0) * 100) / 100 },
        zoom: Math.round(zoom * 1000) / 1000,
      },
      cards,
      cardById: Object.fromEntries(cards.map(c => [c.id, c])),
      orphanChromeIds,
      frames,
      targetFrame,
      hudRects,
      connectors,
      storyline,
    }
  }, frameId)
}

function assertNoPairwiseCardCollisions(snapshot, label) {
  const cards = snapshot.cards
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i]
      const b = cards[j]
      const worldOv = rectOverlapAreaPx2(a.outerWorld, b.outerWorld)
      assert.equal(
        worldOv,
        0,
        `[${label}] WORLD outer collision (including Layer-2 chrome bar!) between ${a.id} (${JSON.stringify(a.outerWorld)}) and ${b.id} (${JSON.stringify(b.outerWorld)}): ${worldOv}px²`,
      )
      if (a.outerScreen && b.outerScreen) {
        const screenOv = rectOverlapAreaPx2(a.outerScreen, b.outerScreen)
        assert.equal(
          screenOv,
          0,
          `[${label}] SCREEN outer collision (including Layer-2 chrome bar!) between ${a.id} (${JSON.stringify(a.outerScreen)}) and ${b.id} (${JSON.stringify(b.outerScreen)}): ${screenOv}px²`,
        )
      }
    }
  }
}

function assertNoHumanDisruption(snapshot, baselineHuman, label) {
  for (const hid of baselineHuman.cardIds) {
    const live = snapshot.cardById[hid]
    assert.ok(live, `[${label}] Human card ${hid} disappeared from board!`)
    assert.deepEqual(
      live.world,
      baselineHuman.cards[hid],
      `[${label}] Human card ${hid} moved/resized! baseline=${JSON.stringify(baselineHuman.cards[hid])} live=${JSON.stringify(live.world)}`,
    )
  }
  assert.ok(snapshot.targetFrame, `[${label}] Human Entity Frame "${baselineHuman.frame.label}" disappeared!`)
  assert.deepEqual(
    snapshot.targetFrame.bounds,
    baselineHuman.frame.bounds,
    `[${label}] Human Entity Frame bounds drifted! baseline=${JSON.stringify(baselineHuman.frame.bounds)} live=${JSON.stringify(snapshot.targetFrame.bounds)}`,
  )
  assert.deepEqual(
    new Set(snapshot.targetFrame.cardIds),
    new Set(baselineHuman.frame.cardIds),
    `[${label}] Human Entity Frame membership mutated!`,
  )
}

function assertNoEntityFrameIntrusion(snapshot, aiCardIds, frameId, label) {
  const frame = snapshot.frames.find(f => f.id === frameId)
  assert.ok(frame && frame.bounds, `[${label}] Human Entity Frame ${frameId} missing bounds`)
  for (const aiId of aiCardIds) {
    const aiCard = snapshot.cardById[aiId]
    assert.ok(aiCard, `[${label}] AI card ${aiId} missing`)
    const worldOv = rectOverlapAreaPx2(aiCard.outerWorld, frame.bounds)
    assert.equal(
      worldOv,
      0,
      `[${label}] AI card ${aiId} (${JSON.stringify(aiCard.outerWorld)}) intruded into human Entity Frame "${frame.label}" (${JSON.stringify(frame.bounds)}) by ${worldOv}px² in world space!`,
    )
    if (aiCard.outerScreen && frame.screenRect) {
      const screenOv = rectOverlapAreaPx2(aiCard.outerScreen, frame.screenRect)
      assert.equal(
        screenOv,
        0,
        `[${label}] AI card ${aiId} (${JSON.stringify(aiCard.outerScreen)}) intruded into human Entity Frame "${frame.label}" (${JSON.stringify(frame.screenRect)}) by ${screenOv}px² in screen space!`,
      )
    }
  }
}

function assertZeroHudOcclusion(snapshot, targetCardIds, label, { includeStorylineHud = false, includeFirstEntryNotice = false } = {}) {
  const checkedHuds = [
    'rail',
    'dock',
    'presetBag',
    'designBar',
    ...(includeFirstEntryNotice ? ['firstEntryNotice'] : []),
    ...(includeStorylineHud ? ['storylineHud'] : []),
  ]
  for (const cid of targetCardIds) {
    const card = snapshot.cardById[cid]
    assert.ok(card, `[${label}] Card ${cid} missing for HUD occlusion check`)
    for (const hudKey of checkedHuds) {
      const hudRect = snapshot.hudRects[hudKey]
      if (!hudRect) continue
      if (card.bodyRect) {
        const bodyOv = rectOverlapAreaPx2(card.bodyRect, hudRect)
        assert.equal(
          bodyOv,
          0,
          `[${label}] Card ${cid} body (${JSON.stringify(card.bodyRect)}) occluded by HUD ${hudKey} (${JSON.stringify(hudRect)}) by ${bodyOv}px²`,
        )
      }
      if (card.barRect) {
        const barOv = rectOverlapAreaPx2(card.barRect, hudRect)
        assert.equal(
          barOv,
          0,
          `[${label}] Card ${cid} Layer-2 chrome bar (${JSON.stringify(card.barRect)}) occluded by HUD ${hudKey} (${JSON.stringify(hudRect)}) by ${barOv}px²`,
        )
      }
    }
  }
}

function assertChromeLayerHealthy(snapshot, label, { requireAllOnScreen = false } = {}) {
  assert.deepEqual(snapshot.orphanChromeIds, [], `[${label}] Orphan Layer-2 chrome items found: ${JSON.stringify(snapshot.orphanChromeIds)}`)
  for (const card of snapshot.cards) {
    assert.equal(card.hasChromeItem, true, `[${label}] Card ${card.id} missing Layer-2 chrome item`)
    if (requireAllOnScreen || card.intersectsViewport) {
      assert.equal(card.hasChromeBar, true, `[${label}] On-screen card ${card.id} missing visible Layer-2 chrome bar (world=${JSON.stringify(card.world)})`)
      assert.ok(
        card.topAnchorDeltaPx >= 0 && card.topAnchorDeltaPx <= 3,
        `[${label}] Card ${card.id} chrome bar vertical drift=${card.topAnchorDeltaPx}px (> 3px)`,
      )
      assert.ok(
        card.leftDeltaPx >= 0 && card.leftDeltaPx <= 3,
        `[${label}] Card ${card.id} chrome bar horizontal drift=${card.leftDeltaPx}px (> 3px)`,
      )
    } else {
      assert.equal(
        card.hasChromeBar || card.chromeOffscreen,
        true,
        `[${label}] Off-screen card ${card.id} must either render chrome bar or be intentionally soft-hidden`,
      )
    }
  }
}

async function assertVisualAuditZeroDefects(callDesk, widgetIds, label) {
  const res = await callDesk('desk_audit_visual', {
    cardIds: widgetIds,
    goal: `Wave 38 ${label} 전 위젯 시각 무결성 감사`,
    runDecisionAudit: false,
  })
  assert.equal(res.ok, true, `[${label}] desk_audit_visual failed: ${JSON.stringify(res)}`)
  assert.deepEqual(res.auditedCardIds, widgetIds, `[${label}] auditedCardIds mismatch`)
  assert.equal(
    res.audit?.geometryAudit?.ok,
    true,
    `[${label}] desk_audit_visual reported defects: ${JSON.stringify(res.audit?.geometryAudit?.defects, null, 2)}`,
  )
  assert.equal(res.audit?.geometryAudit?.defectCount, 0, `[${label}] expected 0 visual defects`)
  return res
}

// ============================================================================
// MAIN TEST: Wave 38 Real-World 8-Card Dev-Space Sequential 5-Turn Simulation
// ============================================================================

test(
  'Wave 38 (Cycle D12-A): Real-World 8-Card EG-Desk Dev-Space 5-Turn Contextual Placement (Zero x/y) + Zero Human Drift + Zero Collisions/Frame-Intrusion/HUD-Occlusion + Atomic Undo/Redo + Real Firefox PNGs',
  { timeout: 180000 },
  async (t) => {
    const stack = await bootIsolatedDeskStack({ prefix: 'wave38-d12a-', width: 1600, height: 960 })
    const { firefox, specServer, callDesk } = stack

    const turnTelemetry = []

    try {
      // ======================================================================
      // STEP 0: Human Pre-Existing Morning Workspace (3 Cards + 1 Entity Frame)
      // ======================================================================
      const H2_MEMO_ID = 'w38-h2-memo-checklist'
      const H3_CHART_ID = 'w38-h3-chart-baseline'
      const HUMAN_FRAME_ID = 'w38-human-frame-dev'

      // Card H1: Real Browser Card (EG-Desk 설계 명세서, isolated local loopback HTML)
      const H1_BROWSER_ID = await firefox.callChrome((url) => {
        const card = window.__egdesk.cardRuntime.openBrowserCard(url, {
          openMode: 'new',
          background: true,
          placement: { x: 108, y: 120, width: 420, height: 240 },
        })
        return card?.id || null
      }, specServer.url)
      assert.ok(
        typeof H1_BROWSER_ID === 'string' && H1_BROWSER_ID.startsWith('egd-browser-card-'),
        `Expected real Browser card id for H1, got ${JSON.stringify(H1_BROWSER_ID)}`,
      )

      // Wait for H1 local HTML spec page to finish loading so it renders crisp real content!
      await waitUntil(async () => {
        return firefox.callChrome((bid) => {
          const card = document.getElementById(bid)
          const browserEl = card?.querySelector('browser')
          const title = browserEl?.contentTitle || card?.querySelector('.egd-card-title')?.textContent || ''
          return title.includes('설계 명세서') ? { title } : null
        }, H1_BROWSER_ID)
      }, { timeoutMs: 12000, intervalMs: 100, label: 'H1 local spec page load' })

      // Card H2: Real Memo Card (대표님 아침 검토 체크리스트)
      const h2Res = await callDesk('desk_annotate', {
        kind: 'memo',
        id: H2_MEMO_ID,
        label: '대표님 아침 검토 체크리스트',
        text: '대표님 아침 검토 체크리스트\n1. 4축 공간 배치 충돌 0건\n2. 기존 작업 카드·프레임 무교란\n3. 실반영 지표표 v2 최종 승인',
        geometry: { x: 120, y: 520, width: 268, height: 212 },
        autoAvoidOverlap: false,
      })
      assert.equal(h2Res.ok, true)
      assert.equal(h2Res.createdId, H2_MEMO_ID)

      // Card H3: Real Visual Widget (`chart:bar` — 기존 라운드 검증 기준선)
      const h3Res = await callDesk('desk_annotate', {
        kind: 'widget',
        id: H3_CHART_ID,
        spec: {
          id: 'w38-spec-h3-baseline',
          widgetType: 'chart',
          variant: 'bar',
          title: '기존 라운드 검증 기준선',
          subtitle: 'Wave 20–37 핵심 안정성 통과율',
          unit: '%',
          max: 100,
          items: [
            { label: '공간 충돌 회피율', value: 100, valueText: '100%', tone: 'good' },
            { label: '시각 감사 무결성', value: 100, valueText: '100%', tone: 'good' },
            { label: '실행취소 복원율', value: 99, valueText: '99%', tone: 'primary' },
          ],
        },
        geometry: { x: 424, y: 520, width: 344, height: 212 },
        autoAvoidOverlap: false,
      })
      assert.equal(h3Res.ok, true)
      assert.equal(h3Res.createdId, H3_CHART_ID)

      // Group H2 & H3 inside open Entity Frame (`핵심 개발 진행`)
      const frameRes = await callDesk('desk_arrange', {
        frames: [
          {
            action: 'create',
            frameId: HUMAN_FRAME_ID,
            label: '핵심 개발 진행',
            cardIds: [H2_MEMO_ID, H3_CHART_ID],
          },
        ],
      })
      assert.equal(frameRes.ok, true, `Entity Frame create failed: ${JSON.stringify(frameRes)}`)

      // Pin human workspace coordinates cleanly so baseline starts crisp with zero overlap
      const pinHumanRes = await callDesk('desk_arrange', {
        placements: [
          { cardId: H1_BROWSER_ID, x: 108, y: 120, width: 420, height: 240 },
          { cardId: H2_MEMO_ID, x: 120, y: 520, width: 268, height: 212 },
          { cardId: H3_CHART_ID, x: 424, y: 520, width: 344, height: 212 },
        ],
      })
      assert.equal(pinHumanRes.ok, true)

      const humanSnap = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(humanSnap.cards.length, 3, 'Human workspace must start with exactly 3 cards')
      assert.ok(humanSnap.targetFrame && humanSnap.targetFrame.bounds, 'Human Entity Frame must be mounted with bounds')
      assert.equal(humanSnap.targetFrame.label, '핵심 개발 진행')
      assert.equal(humanSnap.targetFrame.collapsed, false)
      assertNoPairwiseCardCollisions(humanSnap, 'Baseline Human Workspace')
      assertZeroHudOcclusion(humanSnap, [H1_BROWSER_ID, H2_MEMO_ID, H3_CHART_ID], 'Baseline Human Workspace')
      assertChromeLayerHealthy(humanSnap, 'Baseline Human Workspace')
      await assertVisualAuditZeroDefects(callDesk, [H3_CHART_ID], 'Baseline Human Workspace')

      const baselineHuman = {
        cardIds: [H1_BROWSER_ID, H2_MEMO_ID, H3_CHART_ID],
        cards: {
          [H1_BROWSER_ID]: { ...humanSnap.cardById[H1_BROWSER_ID].world },
          [H2_MEMO_ID]: { ...humanSnap.cardById[H2_MEMO_ID].world },
          [H3_CHART_ID]: { ...humanSnap.cardById[H3_CHART_ID].world },
        },
        frame: {
          id: HUMAN_FRAME_ID,
          label: humanSnap.targetFrame.label,
          bounds: { ...humanSnap.targetFrame.bounds },
          cardIds: [...humanSnap.targetFrame.cardIds],
        },
      }
      t.diagnostic(
        `Baseline Human Workspace (viewport=${humanSnap.viewport.width}x${humanSnap.viewport.height}): `
        + `H1=${JSON.stringify(baselineHuman.cards[H1_BROWSER_ID])}, `
        + `H2=${JSON.stringify(baselineHuman.cards[H2_MEMO_ID])}, `
        + `H3=${JSON.stringify(baselineHuman.cards[H3_CHART_ID])}, `
        + `Frame("${baselineHuman.frame.label}")=${JSON.stringify(baselineHuman.frame.bounds)}`,
      )

      const aiCardIds = []
      const allWidgetIds = [H3_CHART_ID]

      // ======================================================================
      // TURN 1: `explain-anchor` anchored to H1 Browser Card (ZERO explicit x/y!)
      //         Spawn `diagram:layered` (`4축 공간 설계 아키텍처`)
      // ======================================================================
      const T1_ID = 'w38-t1-diagram-layered'
      const t1Start = Date.now()
      const t1Res = await callDesk('desk_annotate', {
        kind: 'widget',
        id: T1_ID,
        spec: {
          id: 'w38-spec-t1-layered',
          widgetType: 'diagram',
          variant: 'layered',
          title: '4축 공간 설계 아키텍처',
          subtitle: '지형 인식 · 맥락 의도 · 무좌표 배치 · 시각 감사',
          nodes: [
            { id: 'n_spec', label: '설계 명세 입력', sublabel: '브라우저·프레임·HUD', tone: 'neutral' },
            { id: 'n_topo', label: '보드 지형 분석', sublabel: '클러스터·안전 영역', tone: 'primary' },
            { id: 'n_intent', label: '맥락 의도 해석', sublabel: '앵커·관계·갱신 규칙', tone: 'primary' },
            { id: 'n_place', label: '무좌표 배치 엔진', sublabel: '충돌·프레임·HUD 회피', tone: 'good' },
            { id: 'n_audit', label: '이중 시각 감사', sublabel: '결함 0건 검증', tone: 'good' },
          ],
          edges: [
            { from: 'n_spec', to: 'n_topo', label: '지형 추출' },
            { from: 'n_spec', to: 'n_intent', label: '의도 정규화' },
            { from: 'n_topo', to: 'n_place', label: '후보 포켓' },
            { from: 'n_intent', to: 'n_place', label: '우선축 점수' },
            { from: 'n_topo', to: 'n_audit', label: 'DOM 기하 검수' },
          ],
        },
        placementIntent: {
          anchorIds: [H1_BROWSER_ID],
          relation: 'explain-anchor',
          topic: '4축 공간 설계 아키텍처',
        },
      })
      const t1Ms = Date.now() - t1Start
      assert.equal(t1Res.ok, true, `Turn 1 failed: ${JSON.stringify(t1Res)}`)
      assert.equal(t1Res.createdId, T1_ID)
      assert.equal(t1Res.placementDecision?.action, 'place')
      assert.equal(t1Res.placementDecision?.overlapPx2, 0)
      aiCardIds.push(T1_ID)
      allWidgetIds.push(T1_ID)

      const snap1 = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(snap1.cards.length, 4, 'Turn 1 must result in 4 total cards')
      assertNoHumanDisruption(snap1, baselineHuman, 'Turn 1 (explain-anchor)')
      assertNoPairwiseCardCollisions(snap1, 'Turn 1 (explain-anchor)')
      assertNoEntityFrameIntrusion(snap1, aiCardIds, HUMAN_FRAME_ID, 'Turn 1 (explain-anchor)')
      assertZeroHudOcclusion(snap1, [T1_ID], 'Turn 1 (explain-anchor)')
      assertChromeLayerHealthy(snap1, 'Turn 1 (explain-anchor)')
      await assertVisualAuditZeroDefects(callDesk, allWidgetIds, 'Turn 1 (explain-anchor)')

      turnTelemetry.push({
        turn: 1,
        relation: 'explain-anchor',
        cardId: T1_ID,
        strategy: t1Res.placementDecision?.strategy,
        geometry: snap1.cardById[T1_ID].world,
        viewportFitRatio: t1Res.placementDecision?.viewportFitRatio,
        ms: t1Ms,
      })
      t.diagnostic(`Turn 1 placed: ${JSON.stringify(turnTelemetry[turnTelemetry.length - 1])}`)

      // ======================================================================
      // TURN 2: `compare-with` (compare-anchor) anchored to Turn 1's diagram (ZERO explicit x/y!)
      //         Spawn `compare:table` (`실반영 전후 품질 지표표 v1`)
      // ======================================================================
      const T2_ID = 'w38-t2-compare-table'
      const t2Start = Date.now()
      const t2Res = await callDesk('desk_annotate', {
        kind: 'widget',
        id: T2_ID,
        spec: {
          id: 'w38-spec-t2-compare-v1',
          widgetType: 'compare',
          variant: 'table',
          title: '실반영 전후 품질 지표표 v1',
          subtitle: '1차 초안 · 기존 대비 공간·시각 정합성',
          columns: ['기준선', 'v1 초안'],
          rows: [
            {
              label: '공간 충돌 면적',
              recommended: true,
              cells: [
                { text: '수동 보정 필요', tone: 'neutral' },
                { text: '0px² 자동 회피', tone: 'good' },
              ],
            },
            {
              label: '프레임 침범률',
              cells: [
                { text: '경계 간섭 위험', tone: 'warn' },
                { text: '0px² 격리 유지', tone: 'good' },
              ],
            },
            {
              label: '시각 감사 결함',
              cells: [
                { text: '사후 점검', tone: 'neutral' },
                { text: '실시간 0건(v1)', tone: 'primary' },
              ],
            },
          ],
        },
        placementIntent: {
          anchorIds: [T1_ID],
          relation: 'compare-with',
          topic: '실반영 품질 지표',
        },
      })
      const t2Ms = Date.now() - t2Start
      assert.equal(t2Res.ok, true, `Turn 2 failed: ${JSON.stringify(t2Res)}`)
      assert.equal(t2Res.createdId, T2_ID)
      assert.equal(t2Res.placementDecision?.action, 'place')
      assert.equal(t2Res.placementDecision?.overlapPx2, 0)
      aiCardIds.push(T2_ID)
      allWidgetIds.push(T2_ID)

      const snap2 = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(snap2.cards.length, 5, 'Turn 2 must result in 5 total cards')
      assertNoHumanDisruption(snap2, baselineHuman, 'Turn 2 (compare-with)')
      assertNoPairwiseCardCollisions(snap2, 'Turn 2 (compare-with)')
      assertNoEntityFrameIntrusion(snap2, aiCardIds, HUMAN_FRAME_ID, 'Turn 2 (compare-with)')
      assertZeroHudOcclusion(snap2, [T2_ID], 'Turn 2 (compare-with)')
      assertChromeLayerHealthy(snap2, 'Turn 2 (compare-with)')
      await assertVisualAuditZeroDefects(callDesk, allWidgetIds, 'Turn 2 (compare-with)')

      const turn2BaselineGeom = { ...snap2.cardById[T2_ID].world }
      assert.equal(snap2.cardById[T2_ID].title, '실반영 전후 품질 지표표 v1')
      assert.ok(snap2.cardById[T2_ID].textSnippet.includes('실시간 0건(v1)'))

      turnTelemetry.push({
        turn: 2,
        relation: 'compare-with',
        cardId: T2_ID,
        strategy: t2Res.placementDecision?.strategy,
        geometry: turn2BaselineGeom,
        viewportFitRatio: t2Res.placementDecision?.viewportFitRatio,
        ms: t2Ms,
      })
      t.diagnostic(`Turn 2 placed: ${JSON.stringify(turnTelemetry[turnTelemetry.length - 1])}`)

      // ======================================================================
      // TURN 3: `extend-flow` anchored to Turn 2's table (ZERO explicit x/y!)
      //         Spawn `diagram:timeline` (`오전 실반영 및 롤백 절차`)
      // ======================================================================
      const T3_ID = 'w38-t3-diagram-timeline'
      const t3Start = Date.now()
      const t3Res = await callDesk('desk_annotate', {
        kind: 'widget',
        id: T3_ID,
        spec: {
          id: 'w38-spec-t3-timeline',
          widgetType: 'diagram',
          variant: 'timeline',
          title: '오전 실반영 및 롤백 절차',
          subtitle: '4단계 안전 배포 게이트',
          items: [
            { id: 'st1', time: '09:00', title: '동결 계약 0B 검증', detail: '6개 핵심 모듈 무결성 확인', status: 'done' },
            { id: 'st2', time: '09:20', title: '8카드 연속 배치 E2E', detail: '충돌·가림·시각 결함 0건', status: 'done' },
            { id: 'st3', time: '09:40', title: '오전 실반영 스모크', detail: '실제 Firefox 오버레이 점검', status: 'active' },
            { id: 'st4', time: '10:00', title: '이상 시 즉각 롤백', detail: '단일 스냅샷 원복 경로 준비', status: 'pending' },
          ],
        },
        placementIntent: {
          anchorIds: [T2_ID],
          relation: 'extend-flow',
          topic: '오전 실반영 롤백 절차',
        },
      })
      const t3Ms = Date.now() - t3Start
      assert.equal(t3Res.ok, true, `Turn 3 failed: ${JSON.stringify(t3Res)}`)
      assert.equal(t3Res.createdId, T3_ID)
      assert.equal(t3Res.placementDecision?.action, 'place')
      assert.equal(t3Res.placementDecision?.overlapPx2, 0)
      aiCardIds.push(T3_ID)
      allWidgetIds.push(T3_ID)

      const snap3 = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(snap3.cards.length, 6, 'Turn 3 must result in 6 total cards')
      assertNoHumanDisruption(snap3, baselineHuman, 'Turn 3 (extend-flow)')
      assertNoPairwiseCardCollisions(snap3, 'Turn 3 (extend-flow)')
      assertNoEntityFrameIntrusion(snap3, aiCardIds, HUMAN_FRAME_ID, 'Turn 3 (extend-flow)')
      assertZeroHudOcclusion(snap3, [T3_ID], 'Turn 3 (extend-flow)')
      assertChromeLayerHealthy(snap3, 'Turn 3 (extend-flow)')
      await assertVisualAuditZeroDefects(callDesk, allWidgetIds, 'Turn 3 (extend-flow)')

      turnTelemetry.push({
        turn: 3,
        relation: 'extend-flow',
        cardId: T3_ID,
        strategy: t3Res.placementDecision?.strategy,
        geometry: snap3.cardById[T3_ID].world,
        viewportFitRatio: t3Res.placementDecision?.viewportFitRatio,
        ms: t3Ms,
      })
      t.diagnostic(`Turn 3 placed: ${JSON.stringify(turnTelemetry[turnTelemetry.length - 1])}`)

      // ======================================================================
      // TURN 4: `update-existing` updating Turn 2's table in-place (`v1 -> v2`)
      //         with `undoGroupId` (ZERO explicit x/y!)
      // ======================================================================
      const TURN4_UNDO_GROUP_ID = 'ugrp-wave38-turn4-v2'
      const t4Start = Date.now()
      const t4Res = await callDesk('desk_annotate', {
        kind: 'widget',
        spec: {
          id: 'w38-spec-t2-compare-v2',
          widgetType: 'compare',
          variant: 'table',
          title: '실반영 전후 품질 지표표 v2',
          subtitle: '최종 확정본 · 전 회귀 실측 수치 반영',
          columns: ['기준선', 'v2 확정'],
          rows: [
            {
              label: '공간 충돌 면적',
              recommended: true,
              cells: [
                { text: '수동 보정 필요', tone: 'neutral' },
                { text: '0px² 전구간 확정', tone: 'good' },
              ],
            },
            {
              label: '프레임 침범률',
              cells: [
                { text: '경계 간섭 위험', tone: 'warn' },
                { text: '0px² 완전 보호', tone: 'good' },
              ],
            },
            {
              label: '시각 감사 결함',
              cells: [
                { text: '사후 점검', tone: 'neutral' },
                { text: '0건 통과(v2)', tone: 'good' },
              ],
            },
          ],
        },
        placementIntent: {
          anchorIds: [T1_ID],
          relation: 'update-existing',
          topic: '실반영 품질 지표',
          targetTitle: '실반영 전후 품질 지표표 v2',
        },
        undoGroupId: TURN4_UNDO_GROUP_ID,
      })
      const t4Ms = Date.now() - t4Start
      assert.equal(t4Res.ok, true, `Turn 4 update-existing failed: ${JSON.stringify(t4Res)}`)
      assert.equal(t4Res.updatedExisting, true, 'Turn 4 MUST update Turn 2 in-place (updatedExisting === true)')
      assert.equal(t4Res.createdId, T2_ID, `Turn 4 MUST target Turn 2 card (${T2_ID}), got ${t4Res.createdId}`)
      assert.equal(t4Res.placementDecision?.action, 'update-existing')
      assert.equal(t4Res.placementDecision?.strategy, 'update-existing')
      assert.equal(t4Res.undoGroupId, TURN4_UNDO_GROUP_ID)

      const snap4 = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(snap4.cards.length, 6, 'Turn 4 in-place update MUST NOT increase total card count (must remain 6)')
      assert.equal(
        snap4.cardById[T2_ID].world.x,
        turn2BaselineGeom.x,
        `Turn 2 x MUST stay invariant across in-place v1->v2 update (${turn2BaselineGeom.x} vs ${snap4.cardById[T2_ID].world.x})`,
      )
      assert.equal(
        snap4.cardById[T2_ID].world.y,
        turn2BaselineGeom.y,
        `Turn 2 y MUST stay invariant across in-place v1->v2 update (${turn2BaselineGeom.y} vs ${snap4.cardById[T2_ID].world.y})`,
      )
      assert.equal(snap4.cardById[T2_ID].title, '실반영 전후 품질 지표표 v2')
      assert.ok(snap4.cardById[T2_ID].textSnippet.includes('0건 통과(v2)'), 'Turn 2 must display v2 metrics')
      assertNoHumanDisruption(snap4, baselineHuman, 'Turn 4 (update-existing v2)')
      assertNoPairwiseCardCollisions(snap4, 'Turn 4 (update-existing v2)')
      assertNoEntityFrameIntrusion(snap4, aiCardIds, HUMAN_FRAME_ID, 'Turn 4 (update-existing v2)')
      assertZeroHudOcclusion(snap4, [T2_ID], 'Turn 4 (update-existing v2)')
      assertChromeLayerHealthy(snap4, 'Turn 4 (update-existing v2)')
      await assertVisualAuditZeroDefects(callDesk, allWidgetIds, 'Turn 4 (update-existing v2)')

      turnTelemetry.push({
        turn: 4,
        relation: 'update-existing',
        cardId: T2_ID,
        strategy: t4Res.placementDecision?.strategy,
        geometry: snap4.cardById[T2_ID].world,
        updatedExisting: true,
        ms: t4Ms,
      })

      // ----------------------------------------------------------------------
      // Atomic 1-Step Undo / Redo Check on Turn 4's `undoGroupId` (`v2 -> v1 -> v2`)
      // + Negative Control: Korean IME composing `⌘Z` MUST NOT undo!
      // ----------------------------------------------------------------------
      const imeNegRes = await firefox.callChrome(async () => {
        if (document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement) {
          try { document.activeElement.blur() } catch {}
        }
        const ev = new KeyboardEvent('keydown', {
          key: 'z',
          code: 'KeyZ',
          metaKey: true,
          isComposing: true,
          keyCode: 229,
          bubbles: true,
          cancelable: true,
        })
        window.dispatchEvent(ev)
        await new Promise(r => requestAnimationFrame(r))
        return { defaultPrevented: ev.defaultPrevented }
      })
      assert.equal(imeNegRes.defaultPrevented, false, 'Korean IME composing ⌘Z MUST NOT undo Turn 4')
      const snapAfterIme = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(snapAfterIme.cardById[T2_ID].title, '실반영 전후 품질 지표표 v2', 'Turn 2 must still be v2 after IME composing ⌘Z')

      // Real 1-step ⌘Z Undo -> reverts Turn 4 (`v2 -> v1`)!
      const undoT4Res = await firefox.callChrome(async () => {
        if (document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement) {
          try { document.activeElement.blur() } catch {}
        }
        const ev = new KeyboardEvent('keydown', {
          key: 'z',
          code: 'KeyZ',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        })
        window.dispatchEvent(ev)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return { defaultPrevented: ev.defaultPrevented }
      })
      assert.equal(undoT4Res.defaultPrevented, true, '1-step ⌘Z Undo MUST be consumed by canvas undo handler')

      const snapUndoT4 = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(snapUndoT4.cards.length, 6, '1-step Undo on Turn 4 must preserve all 6 cards')
      assert.equal(snapUndoT4.cardById[T2_ID].title, '실반영 전후 품질 지표표 v1', '1-step Undo MUST revert Turn 2 title v2 -> v1')
      assert.ok(snapUndoT4.cardById[T2_ID].textSnippet.includes('실시간 0건(v1)'), '1-step Undo MUST revert Turn 2 metrics v2 -> v1')
      assert.deepEqual(snapUndoT4.cardById[T2_ID].world, turn2BaselineGeom, '1-step Undo MUST restore exact Turn 2 v1 geometry')
      assertNoHumanDisruption(snapUndoT4, baselineHuman, 'Turn 4 1-Step Undo (v2 -> v1)')
      await assertVisualAuditZeroDefects(callDesk, allWidgetIds, 'Turn 4 1-Step Undo (v2 -> v1)')

      // Real 1-step ⇧⌘Z Redo -> restores Turn 4 (`v1 -> v2`)!
      const redoT4Res = await firefox.callChrome(async () => {
        if (document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement) {
          try { document.activeElement.blur() } catch {}
        }
        const ev = new KeyboardEvent('keydown', {
          key: 'z',
          code: 'KeyZ',
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        })
        window.dispatchEvent(ev)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return { defaultPrevented: ev.defaultPrevented }
      })
      assert.equal(redoT4Res.defaultPrevented, true, '1-step ⇧⌘Z Redo MUST be consumed by canvas redo handler')

      const snapRedoT4 = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(snapRedoT4.cards.length, 6, '1-step Redo on Turn 4 must preserve all 6 cards')
      assert.equal(snapRedoT4.cardById[T2_ID].title, '실반영 전후 품질 지표표 v2', '1-step Redo MUST restore Turn 2 title v1 -> v2')
      assert.ok(snapRedoT4.cardById[T2_ID].textSnippet.includes('0건 통과(v2)'), '1-step Redo MUST restore Turn 2 metrics v1 -> v2')
      assert.equal(snapRedoT4.cardById[T2_ID].world.x, turn2BaselineGeom.x)
      assert.equal(snapRedoT4.cardById[T2_ID].world.y, turn2BaselineGeom.y)
      assertNoHumanDisruption(snapRedoT4, baselineHuman, 'Turn 4 1-Step Redo (v1 -> v2)')
      await assertVisualAuditZeroDefects(callDesk, allWidgetIds, 'Turn 4 1-Step Redo (v1 -> v2)')

      // ======================================================================
      // TURN 5: `auto` + `desk_connect` (3 story edges) + `desk_choreograph` (4-step Storyline)
      //         Spawn 8th card (`compare:quadrant` — `배포 후속 과제 2x2`, ZERO explicit x/y!)
      // ======================================================================
      const T5_ID = 'w38-t5-compare-quadrant'
      const TURN5_UNDO_GROUP_ID = 'ugrp-wave38-turn5-story'
      const CONN_1_ID = 'w38-conn-h1-t1'
      const CONN_2_ID = 'w38-conn-t1-t2'
      const CONN_3_ID = 'w38-conn-t2-t3'

      const t5Start = Date.now()
      const t5Res = await callDesk('desk_annotate', {
        kind: 'widget',
        id: T5_ID,
        spec: {
          id: 'w38-spec-t5-quadrant',
          widgetType: 'compare',
          variant: 'quadrant',
          title: '배포 후속 과제 2x2',
          subtitle: '체감 영향도 vs 구현 용이성 우선순위',
          xLabel: '체감 영향도',
          yLabel: '구현 용이성',
          quadrants: ['빠른 보완', '즉시 실행', '후순위 보류', '전략 투자'],
          points: [
            { id: 'q1', label: '배치 원격 로깅', x: 78, y: 80, tone: 'good' },
            { id: 'q2', label: '스토리라인 단축키', x: 30, y: 74, tone: 'primary' },
            { id: 'q3', label: '멀티모니터 줌 보정', x: 76, y: 26, tone: 'warn' },
            { id: 'q4', label: '아카이브 자동 정리', x: 26, y: 24, tone: 'neutral' },
          ],
        },
        placementIntent: {
          relation: 'auto',
          topic: '배포 후속 과제 2x2',
        },
        undoGroupId: TURN5_UNDO_GROUP_ID,
      })
      const t5PlaceMs = Date.now() - t5Start
      assert.equal(t5Res.ok, true, `Turn 5 spawn failed: ${JSON.stringify(t5Res)}`)
      assert.equal(t5Res.createdId, T5_ID)
      assert.equal(t5Res.placementDecision?.action, 'place')
      assert.equal(t5Res.placementDecision?.overlapPx2, 0)
      aiCardIds.push(T5_ID)
      allWidgetIds.push(T5_ID)

      // Connect 3 story edges (`H1 -> Turn1`, `Turn1 -> Turn2`, `Turn2 -> Turn3`)
      const conn1Res = await callDesk('desk_connect', {
        id: CONN_1_ID,
        from: H1_BROWSER_ID,
        to: T1_ID,
        label: '설계 근거',
        state: 'done',
        undoGroupId: TURN5_UNDO_GROUP_ID,
      })
      assert.equal(conn1Res.ok, true, `Connector 1 failed: ${JSON.stringify(conn1Res)}`)

      const conn2Res = await callDesk('desk_connect', {
        id: CONN_2_ID,
        from: T1_ID,
        to: T2_ID,
        label: '정량 비교',
        state: 'done',
        undoGroupId: TURN5_UNDO_GROUP_ID,
      })
      assert.equal(conn2Res.ok, true, `Connector 2 failed: ${JSON.stringify(conn2Res)}`)

      const conn3Res = await callDesk('desk_connect', {
        id: CONN_3_ID,
        from: T2_ID,
        to: T3_ID,
        label: '실행 단계',
        state: 'active',
        undoGroupId: TURN5_UNDO_GROUP_ID,
      })
      assert.equal(conn3Res.ok, true, `Connector 3 failed: ${JSON.stringify(conn3Res)}`)

      // Register opt-in 4-step Storyline tour (`cameraMoved: false`)
      const cameraBeforeChoreo = await firefox.callChrome(() => ({
        zoom: window.__egdesk.state.zoom,
        pan: { x: window.__egdesk.state.pan?.x || 0, y: window.__egdesk.state.pan?.y || 0 },
      }))

      const choreoRes = await callDesk('desk_choreograph', {
        id: 'w38-storyline-devspace',
        title: 'EG-Desk 아침 브리핑 4단계',
        steps: [
          { targetId: H1_BROWSER_ID, targetKind: 'card', zoom: 'meso', caption: '1단계: 원문 설계 명세서 브라우저 카드 확인' },
          { targetId: T1_ID, targetKind: 'card', zoom: 'micro', caption: '2단계: 4축 공간 설계 아키텍처 계층 점검' },
          { targetId: T2_ID, targetKind: 'card', zoom: 'micro', caption: '3단계: v2 인플레이스 갱신 품질 지표표 검토' },
          { targetId: T3_ID, targetKind: 'card', zoom: 'micro', caption: '4단계: 오전 실반영 및 즉각 롤백 절차 확인' },
        ],
      })
      const t5TotalMs = Date.now() - t5Start
      assert.equal(choreoRes.ok, true, `desk_choreograph failed: ${JSON.stringify(choreoRes)}`)
      assert.equal(choreoRes.cameraMoved, false, 'desk_choreograph MUST NEVER move camera (cameraMoved === false)')
      assert.equal(choreoRes.storyline?.steps?.length, 4, 'Storyline MUST register all 4 steps')

      const snap5 = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(snap5.cards.length, 7, 'Turn 5 must result in 7 live cards (3 human + 4 spawned AI cards, 8 card-ops total)')
      assert.deepEqual(
        { zoom: snap5.camera.zoom, pan: snap5.camera.pan },
        {
          zoom: Math.round(cameraBeforeChoreo.zoom * 1000) / 1000,
          pan: {
            x: Math.round(cameraBeforeChoreo.pan.x * 100) / 100,
            y: Math.round(cameraBeforeChoreo.pan.y * 100) / 100,
          },
        },
        'Camera MUST stay completely unchanged after desk_choreograph',
      )
      assert.equal(snap5.storyline.registered, true, 'Storyline must be registered')
      assert.equal(snap5.storyline.playing, false, 'Storyline must remain opt-in (playing === false)')
      assert.equal(snap5.storyline.hudVisible, true, '#egd-storyline-hud must mount visibly')
      assert.equal(snap5.storyline.stepCount, 4)

      // Verify all 3 Magnetic Connectors rendered with non-empty SVG paths and labels
      const expectedConns = [
        { id: CONN_1_ID, from: H1_BROWSER_ID, to: T1_ID, label: '설계 근거' },
        { id: CONN_2_ID, from: T1_ID, to: T2_ID, label: '정량 비교' },
        { id: CONN_3_ID, from: T2_ID, to: T3_ID, label: '실행 단계' },
      ]
      for (const exp of expectedConns) {
        const liveConn = snap5.connectors.find(c => c.id === exp.id)
        assert.ok(liveConn, `Connector ${exp.id} missing from live board`)
        assert.equal(liveConn.from, exp.from)
        assert.equal(liveConn.to, exp.to)
        assert.equal(liveConn.label, exp.label)
        assert.equal(liveConn.hasPath, true, `Connector ${exp.id} has empty/missing SVG path`)
      }

      assertNoHumanDisruption(snap5, baselineHuman, 'Turn 5 (auto + connect + choreograph)')
      assertNoPairwiseCardCollisions(snap5, 'Turn 5 (auto + connect + choreograph)')
      assertNoEntityFrameIntrusion(snap5, aiCardIds, HUMAN_FRAME_ID, 'Turn 5 (auto + connect + choreograph)')
      assertZeroHudOcclusion(snap5, [T5_ID], 'Turn 5 (auto + connect + choreograph)')
      assertChromeLayerHealthy(snap5, 'Turn 5 (auto + connect + choreograph)')
      await assertVisualAuditZeroDefects(callDesk, allWidgetIds, 'Turn 5 (auto + connect + choreograph)')

      turnTelemetry.push({
        turn: 5,
        relation: 'auto+connect+choreograph',
        cardId: T5_ID,
        strategy: t5Res.placementDecision?.strategy,
        geometry: snap5.cardById[T5_ID].world,
        viewportFitRatio: t5Res.placementDecision?.viewportFitRatio,
        connectors: expectedConns.length,
        storylineSteps: snap5.storyline.stepCount,
        ms: t5TotalMs,
        placeMs: t5PlaceMs,
      })

      // ======================================================================
      // VISUAL PROOF 1: Clean Fit-to-Screen Overview (`w38-01-devspace-8card-overview.png`)
      // Keep human Entity Frame pinned open (`펼쳐두기`) so all 7 cards stay expanded
      // even if Fit-to-Screen zoom crosses the 0.55 semantic macro-zoom threshold.
      // ======================================================================
      await firefox.callChrome(async (frameId) => {
        const pinBtn = document.querySelector(`#egd-entity-frames-layer [data-frame-id="${CSS.escape(frameId)}"] [data-testid="entity-frame-pin-open"]`)
        if (pinBtn && pinBtn.getAttribute('aria-pressed') !== 'true') {
          pinBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        }
        const fitBtn = document.querySelector('#egd-zoom-indicator button[aria-label="열린 창 전체 보기"]')
        if (!fitBtn) throw new Error('Fit-to-Screen button not found')
        fitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        const deadline = Date.now() + 5000
        while (Date.now() < deadline) {
          const s = window.__egdesk.state
          const dx = Math.abs((s.pan?.x || 0) - (s.panTarget?.x || 0))
          const dy = Math.abs((s.pan?.y || 0) - (s.panTarget?.y || 0))
          const dz = Math.abs((s.zoom || 1) - (s.zoomTarget || 1))
          if (dx < 0.5 && dy < 0.5 && dz < 0.002) break
          await new Promise(r => requestAnimationFrame(r))
        }
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        try { window.__egdesk.state.canvasConnectors?.syncAll?.() } catch {}
        try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, HUMAN_FRAME_ID)

      const fitSnap = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assertNoPairwiseCardCollisions(fitSnap, 'Fit-to-Screen Overview')
      assertNoEntityFrameIntrusion(fitSnap, aiCardIds, HUMAN_FRAME_ID, 'Fit-to-Screen Overview')
      assertZeroHudOcclusion(fitSnap, fitSnap.cards.map(c => c.id), 'Fit-to-Screen Overview', { includeStorylineHud: true, includeFirstEntryNotice: true })
      assertChromeLayerHealthy(fitSnap, 'Fit-to-Screen Overview', { requireAllOnScreen: true })
      // Defect #2 regression guard: expanded Entity Frame header MUST NOT be buried behind
      // its own member cards' Layer-2 chrome bars (or overlap H1) even at low Fit-to-Screen zoom!
      assert.ok(fitSnap.targetFrame?.headerScreenRect, 'Expanded Entity Frame header must be visible at Fit-to-Screen zoom')
      for (const memberId of [H2_MEMO_ID, H3_CHART_ID]) {
        const barRect = fitSnap.cardById[memberId]?.barRect
        assert.ok(barRect, `Member ${memberId} chrome bar must be visible`)
        const ov = rectOverlapAreaPx2(fitSnap.targetFrame.headerScreenRect, barRect)
        assert.equal(
          ov,
          0,
          `[Fit-to-Screen Overview] Entity Frame header (${JSON.stringify(fitSnap.targetFrame.headerScreenRect)}) overlapped member ${memberId} chrome bar (${JSON.stringify(barRect)}) by ${ov}px² at zoom=${fitSnap.camera.zoom}!`,
        )
      }
      if (fitSnap.cardById[H1_BROWSER_ID]?.outerScreen) {
        const h1Ov = rectOverlapAreaPx2(fitSnap.targetFrame.headerScreenRect, fitSnap.cardById[H1_BROWSER_ID].outerScreen)
        assert.equal(
          h1Ov,
          0,
          `[Fit-to-Screen Overview] Entity Frame header (${JSON.stringify(fitSnap.targetFrame.headerScreenRect)}) overlapped H1 (${JSON.stringify(fitSnap.cardById[H1_BROWSER_ID].outerScreen)}) by ${h1Ov}px²!`,
        )
      }
      for (const card of fitSnap.cards) {
        assert.ok(
          card.outerScreen
          && card.outerScreen.left >= 0
          && card.outerScreen.top >= 0
          && card.outerScreen.right <= fitSnap.viewport.width
          && card.outerScreen.bottom <= fitSnap.viewport.height,
          `Fit-to-Screen card ${card.id} (${JSON.stringify(card.outerScreen)}) escaped viewport ${JSON.stringify(fitSnap.viewport)}`,
        )
      }
      await assertVisualAuditZeroDefects(callDesk, allWidgetIds, 'Fit-to-Screen Overview')

      const shotOverview = await firefox.takeChromeScreenshot('w38-01-devspace-8card-overview.png')
      assert.ok(shotOverview.bytes > 20 * 1024, `Overview PNG too small (${shotOverview.bytes}B)`)
      assert.ok(shotOverview.width >= 1400 && shotOverview.height >= 800, `Unexpected overview PNG dims: ${shotOverview.width}x${shotOverview.height}`)

      // ======================================================================
      // VISUAL PROOF 2: 100% Zoom Close-Up Framing Turn 1 + Turn 2 (`w38-02-devspace-detail-100pct.png`)
      // ======================================================================
      await firefox.callChrome(async (t1Id, t2Id) => {
        const c1 = document.getElementById(t1Id)
        const c2 = document.getElementById(t2Id)
        const r1 = { x: parseFloat(c1.style.left) || 0, y: parseFloat(c1.style.top) || 0, w: parseFloat(c1.style.width) || c1.offsetWidth, h: parseFloat(c1.style.height) || c1.offsetHeight }
        const r2 = { x: parseFloat(c2.style.left) || 0, y: parseFloat(c2.style.top) || 0, w: parseFloat(c2.style.width) || c2.offsetWidth, h: parseFloat(c2.style.height) || c2.offsetHeight }
        const uLeft = Math.min(r1.x, r2.x)
        const uTop = Math.min(r1.y - 32, r2.y - 32)
        const uRight = Math.max(r1.x + r1.w, r2.x + r2.w)
        const uBottom = Math.max(r1.y + r1.h, r2.y + r2.h)
        const uCx = (uLeft + uRight) / 2
        const uCy = (uTop + uBottom) / 2
        const safe = window.__egdesk.state.deskTools.inspect().viewport
        const safeCx = (safe.left + safe.right) / 2
        const safeCy = (safe.top + safe.bottom) / 2
        window.__egdesk.state.setCanvasViewportTarget({
          pan: { x: Math.round(safeCx - uCx), y: Math.round(safeCy - uCy) },
          zoom: 1.0,
        }, { immediate: true })
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        try { window.__egdesk.state.canvasConnectors?.syncAll?.() } catch {}
        try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, T1_ID, T2_ID)

      const detailSnap = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(detailSnap.camera.zoom, 1, 'Detail screenshot must be captured at exact 1.0x (100%) zoom')
      assertZeroHudOcclusion(detailSnap, [T1_ID, T2_ID], '100% Detail Close-Up (T1 + T2)', { includeStorylineHud: true, includeFirstEntryNotice: true })
      await assertVisualAuditZeroDefects(callDesk, [T1_ID, T2_ID], '100% Detail Close-Up (T1 + T2)')

      const shotDetail = await firefox.takeChromeScreenshot('w38-02-devspace-detail-100pct.png')
      assert.ok(shotDetail.bytes > 20 * 1024, `Detail PNG too small (${shotDetail.bytes}B)`)
      assert.ok(shotDetail.width >= 1400 && shotDetail.height >= 800, `Unexpected detail PNG dims: ${shotDetail.width}x${shotDetail.height}`)

      // ======================================================================
      // BONUS CROSS-TURN UNDO/REDO INTEGRITY CHECK (Turn 5 -> Turn 4 -> Redo x2)
      // ======================================================================
      await firefox.callChrome(async () => {
        if (document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement) {
          try { document.activeElement.blur() } catch {}
        }
        // Undo Turn 5 (quadrant + 3 connectors)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        // Undo Turn 4 (v2 -> v1)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })
      const snapUndo2 = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(snapUndo2.cards.length, 6, '2-step Undo must remove Turn 5 card and keep 6 cards')
      assert.equal(snapUndo2.connectors.length, 0, '2-step Undo must remove all 3 Turn 5 connectors')
      assert.equal(snapUndo2.cardById[T2_ID].title, '실반영 전후 품질 지표표 v1', '2-step Undo must revert Turn 4 v2 -> v1')

      await firefox.callChrome(async () => {
        if (document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement) {
          try { document.activeElement.blur() } catch {}
        }
        // Redo Turn 4 (v1 -> v2)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        // Redo Turn 5 (quadrant + 3 connectors)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })
      const snapRedo2 = await collectFullBoardGeometry(firefox, HUMAN_FRAME_ID)
      assert.equal(snapRedo2.cards.length, 7, '2-step Redo must restore Turn 5 card (7 total)')
      assert.equal(snapRedo2.connectors.length, 3, '2-step Redo must restore all 3 story connectors')
      assert.equal(snapRedo2.cardById[T2_ID].title, '실반영 전후 품질 지표표 v2', '2-step Redo must restore Turn 4 v2')
      assertNoHumanDisruption(snapRedo2, baselineHuman, 'Post Cross-Turn Undo/Redo')
      assertNoPairwiseCardCollisions(snapRedo2, 'Post Cross-Turn Undo/Redo')
      assertNoEntityFrameIntrusion(snapRedo2, aiCardIds, HUMAN_FRAME_ID, 'Post Cross-Turn Undo/Redo')
      await assertVisualAuditZeroDefects(callDesk, allWidgetIds, 'Post Cross-Turn Undo/Redo')

      // ======================================================================
      // NEGATIVE CONTROL (Wave 38 HUD Occlusion Audit Proof):
      // Deliberately move a widget onto `#egd-dock` and verify real MCP
      // `desk_audit_visual` catches `hud_occlusion` against `egd-dock`!
      // ======================================================================
      const dockNeg = await firefox.callChrome(async (targetId) => {
        const dock = document.getElementById('egd-dock')
        if (!dock || dock.hidden) return { tested: false }
        const dr = dock.getBoundingClientRect()
        if (dr.height <= 0 || dr.width <= 0) return { tested: false }
        window.__egdesk.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        const card = document.getElementById(targetId)
        card.style.left = `${Math.round(dr.left)}px`
        card.style.top = `${Math.round(dr.top - 40)}px`
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return { tested: true, dockRect: { left: dr.left, top: dr.top, right: dr.right, bottom: dr.bottom } }
      }, T2_ID)
      assert.equal(dockNeg.tested, true, '#egd-dock must be visible for HUD negative control')
      const negAudit = await callDesk('desk_audit_visual', {
        cardIds: [T2_ID],
        goal: 'Wave 38 HUD negative control: #egd-dock occlusion must be detected',
        runDecisionAudit: false,
      })
      assert.equal(negAudit.ok, true)
      const hudDefects = (negAudit.audit?.geometryAudit?.defects || []).filter(
        d => d.code === 'hud_occlusion' && d.otherElementId === 'egd-dock',
      )
      assert.ok(
        hudDefects.length >= 1,
        `Negative control MUST detect hud_occlusion against egd-dock (got defects: ${JSON.stringify(negAudit.audit?.geometryAudit?.defects)})`,
      )

      t.diagnostic(`Wave 38 Turn Telemetry:\n${JSON.stringify(turnTelemetry, null, 2)}`)
      t.diagnostic(
        `Screenshots captured:\n`
        + `  1) ${shotOverview.path} (${shotOverview.width}x${shotOverview.height}, ${shotOverview.bytes}B, fitZoom=${fitSnap.camera.zoom})\n`
        + `  2) ${shotDetail.path} (${shotDetail.width}x${shotDetail.height}, ${shotDetail.bytes}B, detailZoom=${detailSnap.camera.zoom})`,
      )
    } finally {
      const { uncaught } = await stack.cleanup()
      assert.deepEqual(uncaught, [], `Wave 38 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)
