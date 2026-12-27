/**
 * egdesk-live-wave34-real-firefox-ux-interactions-e2e.test.mjs
 *
 * Cycle D10-A — Wave 34: REAL FULL-OVERLAY HEADLESS FIREFOX INTERACTIVE UX CHAOS CERTIFICATION
 *
 * Certifies 4 everyday CEO interactive workflows end-to-end inside REAL 2-process:
 *   Real Headless Firefox (`browser.xhtml` + `eg-desk-surface.uc.js` + `eg-desk-surface.uc.css`
 *   + all `overlay/resources/*.sys.mjs`, 1440x900)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/vpc/*` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_VPC=1`)
 *   <-- real HTTP -->
 *   Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *
 * Test 1: Rapid 20-Step Pan/Zoom Chaos Across Mixed Board
 *   - Builds a mixed board with 1 real Browser card (local loopback HTML), 1 Memo card,
 *     3 visual widgets (`diagram:graph`, `chart:bar`, `compare:table`), 1 Entity Frame
 *     grouping 2 widgets, and 2 labeled Magnetic Connectors.
 *   - Runs 20 consecutive rapid pan/zoom camera sweeps (`1.0x -> 0.45x -> 0.72x -> 1.35x ->
 *     0.58x -> 1.15x -> 1.0x` across diagonal pan offsets `(-400,-220) -> (+360,+180) ->
 *     (-180,+260) -> (0,0)`), triggering real camera sync + Layer-2 `#egd-card-chrome-layer`
 *     sync + connector re-route on every step (mixing rapid mid-flight smooth retargeting and
 *     immediate hops).
 *   - Verifies after settling:
 *     * ZERO Layer-2 chrome bar detachment/drift (`<= 3px` tight alignment to owning card top edge
 *       and horizontal bounds, zero orphan chrome items).
 *     * ZERO world-geometry drift on every card (`{x, y, width, height}` invariant).
 *     * All 2 Magnetic Connectors remain valid with non-empty routed SVG paths and labels.
 *     * `desk_audit_visual` on ALL 3 visual widgets passes with `0` defects.
 *     * `0` uncaught chrome/page errors.
 *
 * Test 2: Real Double-Click on Empty Top Rail (`#egd-desk-rail`) + Canvas Fit-to-Screen Framing
 *         (NEVER OS Fullscreen!) + Real `browser.xhtml` PNG
 *   - Inspects and verifies BOTH real CEO Fit-to-Screen flows:
 *     (2a) Real `MouseEvent('dblclick')` on empty space of `#egd-desk-rail`:
 *          invokes `handleWindowControl('fit')` (OS window fit-to-screen maximize/restore toggle)
 *          WITHOUT entering OS fullscreen (`window.fullScreen !== true`) and WITHOUT entering
 *          card focus (`egd-card-focus-active === false`), while negative-control dblclick on
 *          `.egd-rail-switcher` / `.egd-rail-search` is cleanly ignored.
 *     (2b) Pans camera way off-center (`pan = { x: -1200, y: -900 }`, `zoom = 1.6`) so all board
 *          cards are off-screen, then clicks the real Canvas Fit-to-Screen control
 *          (`#egd-zoom-indicator button[aria-label="열린 창 전체 보기"]`) -> smoothly frames ALL
 *          board cards inside `safeViewportRect()` with `0px²` overlap against `#egd-desk-rail`,
 *          `#egd-dock`, `#egd-preset-bag`, and `#egd-canvas-design-bar`, passing `desk_audit_visual`
 *          with `0` defects!
 *   - Captures real `browser.xhtml` PNG:
 *     `$TMPDIR/wave34-screenshots/w34-01-fit-to-screen-mixed-board.png`
 *
 * Test 3: Real Keyboard `⌘Z` / `⇧⌘Z` Atomic Multi-Tool UndoGroup (`desk_annotate` + `desk_arrange` + `desk_connect`)
 *   - On a clean board with 2 initial widgets (`wA`, `wB`), executes a multi-tool choreography
 *     sharing ONE `undoGroupId` (`ugrp-wave34-atomic`):
 *     `desk_annotate` spawning `wC` + `desk_arrange` repositioning `wB` + `desk_connect` linking `wA -> wC`.
 *   - Negative controls before real Undo:
 *     * Korean IME composing `⌘Z` (`isComposing: true, keyCode: 229`) MUST NOT undo.
 *     * `⌘Z` while focused inside a text `<input>` MUST NOT hijack canvas undo.
 *   - Real keyboard `⌘Z` (`KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true })`) with
 *     canvas/viewport focus atomically reverts ALL 3 mutations in ONE step: `wC` removed, `wB` restored
 *     to exact pre-arrange `{x, y, width, height}`, connector `wA -> wC` removed, Layer-2 chrome layer
 *     synced with 0 orphan bars.
 *   - Real keyboard `⇧⌘Z` (`shiftKey: true, metaKey: true`) atomically Redoes ALL 3 mutations cleanly
 *     (`wC` restored with widget content, `wB` back at arranged coordinates, connector `wA -> wC`
 *     re-attached to live `wC` DOM element) and `desk_audit_visual` passes with `0` defects!
 *
 * Test 4: Real `⌘K` Command Palette (`Meta+k`) Over Live Active VPC + Widget Board + `Escape` Clean Dismiss + PNG
 *   - Creates an active live VPC session (`vpc:ux-cmdk`, `"UX 검증 가상 PC"`), syncs into `#egd-desk-rail`,
 *     switches active host to `vpc:ux-cmdk` (`aria-pressed="true"`, `dataset.egdVpcHost === 'vpc:ux-cmdk'`).
 *   - Dispatches real `KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true })`.
 *   - Verifies `#egd-rail-search-results` opens visibly inside viewport with `>= 11px` legible text and
 *     `0px` clipping; typing a Korean query matching one of our widget titles surfaces matching card
 *     results cleanly.
 *   - Captures real `browser.xhtml` PNG with `⌘K` open over the live VPC + Widget board:
 *     `$TMPDIR/wave34-screenshots/w34-02-cmdk-palette-over-vpc-board.png`
 *   - Negative control: Korean IME composing `Escape` (`isComposing: true, keyCode: 229`) MUST NOT dismiss.
 *   - Real `Escape` cleanly closes `#egd-rail-search-results` WITHOUT resetting
 *     `state.vpcHost.getActiveHost()` (`'vpc:ux-cmdk'` stays active!) and WITHOUT mutating any widget geometry.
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave34-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave34-d10a-') {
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

async function startLocalFixturePageServer(excludePorts = new Set()) {
  const port = await reserveFreeLoopbackPort(excludePorts)
  const html = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <title>Wave 34 CEO 실시간 운영 문서</title>
  <style>
    body { margin: 0; padding: 18px 22px; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #fafaf9; color: #1c1917; font-size: 15px; line-height: 1.55; }
    h1 { margin: 0 0 10px; font-size: 20px; font-weight: 700; }
    .meta { color: #57534e; font-size: 13px; margin-bottom: 12px; }
    .pill { display: inline-block; padding: 3px 10px; border-radius: 999px; background: #e7e5e4; color: #292524; font-size: 12px; font-weight: 600; margin-right: 6px; }
    ul { margin: 8px 0 0; padding-left: 20px; }
    li { margin: 6px 0; }
  </style>
</head>
<body>
  <h1>Q4 전사 운영 브리핑 원문</h1>
  <div class="meta"><span class="pill">실시간 근거</span><span class="pill">로컬 격리 페이지</span></div>
  <ul>
    <li>패닝·줌 20단계 스트레스 동안 카드 기하·크롬 바 정렬 유지</li>
    <li>상단 레일 더블클릭 및 전체 맞춤 프레이밍 정합성 확인</li>
    <li>다중 도구 원자적 실행취소(⌘Z / ⇧⌘Z) 무결성 검증</li>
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
    url: `http://127.0.0.1:${port}/brief`,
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave34-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave34-claude'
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
  win.__w34UncaughtErrors = [];
  win.addEventListener('error', (ev) => {
    try { win.__w34UncaughtErrors.push(String(ev?.message || ev?.error || 'unknown')); } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try { win.__w34UncaughtErrors.push('rejection:' + String(ev?.reason || 'unknown')); } catch {}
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
    'fs.sys.mjs': '// isolated wave34 test loader stub\n',
    'module_loader.mjs': '// isolated wave34 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave34 test loader stub\n',
    'utils.sys.mjs': '// isolated wave34 test loader stub\n',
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
  assert.ok(binary, 'Firefox binary must be available for Wave 34 real-Firefox certification')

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
        hasVpcHost: Boolean(egd.state?.vpcHost?.syncFromBridge && egd.state?.vpcHost?.getActiveHost),
        hasCardChromeLayer: Boolean(egd.state?.cardChromeLayer?.isEnabled?.()),
      }
    }, expectedBridgePort)
  }, { timeoutMs: 30000, intervalMs: 120, label })
}

async function bootIsolatedDeskStack({ prefix, withFixturePage = false } = {}) {
  const tempRoot = createPrivateTmpDir(prefix || 'wave34-d10a-')
  const dataDir = path.join(tempRoot, 'bridge-data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  const bridgePort = await reserveFreeLoopbackPort()
  const appServerPort = await reserveFreeLoopbackPort(new Set([bridgePort]))
  const fixtureServer = withFixturePage
    ? await startLocalFixturePageServer(new Set([bridgePort, appServerPort]))
    : null
  const loaderDir = writeIsolatedLoaderDir(tempRoot)
  const { profile } = prepareIsolatedOverlayProfile({ loaderDir, bridgePort })
  prepareOntologyProfileBinding({ profilePath: profile, dataDir })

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
    assert.equal(ready.hasVpcHost, true)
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
        ? await firefox.callChrome(() => Array.isArray(window.__w34UncaughtErrors) ? window.__w34UncaughtErrors : []).catch(() => [])
        : []
      if (firefox) {
        await firefox.close({ graceful: true }).catch(() => {})
      }
      if (bridge) {
        await bridge.stop().catch(() => {})
      }
      if (fixtureServer) {
        await fixtureServer.stop().catch(() => {})
      }
      removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
      removeDirIfOwned(tempRoot, ['wave34-'])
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
      fixtureServer,
      mcp,
      sessionToken,
      callDesk,
      cleanup,
    }
  } catch (err) {
    if (firefox) await firefox.close({ graceful: false }).catch(() => {})
    if (bridge) await bridge.stop().catch(() => {})
    if (fixtureServer) await fixtureServer.stop().catch(() => {})
    removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
    removeDirIfOwned(tempRoot, ['wave34-'])
    throw err
  }
}

// ============================================================================
// Reusable Mixed Board Builder (Browser + Memo + 3 Visual Widgets + Frame + 2 Connectors)
// ============================================================================

async function buildMixedBoard(firefox, callDesk, fixtureUrl, prefix = 'w34') {
  const W_GRAPH = `${prefix}-widget-graph`
  const W_BAR = `${prefix}-widget-bar`
  const W_COMPARE = `${prefix}-widget-compare`
  const MEMO_ID = `${prefix}-memo-notes`
  const FRAME_ID = `${prefix}-frame-metrics`
  const CONN_1_ID = `${prefix}-conn-source-graph`
  const CONN_2_ID = `${prefix}-conn-bar-compare`

  // 1. Spawn 3 visual widgets (diagram:graph, chart:bar, compare:table) + 1 memo card
  const graphRes = await callDesk('desk_annotate', {
    kind: 'widget',
    id: W_GRAPH,
    spec: {
      id: `${prefix}-spec-graph`,
      widgetType: 'diagram',
      variant: 'graph',
      title: '실시간 운영 파이프라인 흐름',
      subtitle: '출처 수집 · 지표 분석 · 의사결정 비교',
      nodes: [
        { id: 'n_src', label: '운영 문서', sublabel: '브라우저 원문', tone: 'neutral' },
        { id: 'n_kpi', label: '핵심 지표', sublabel: '달성률 집계', tone: 'primary' },
        { id: 'n_dec', label: '대안 비교', sublabel: '최종 확정', tone: 'good' },
      ],
      edges: [
        { from: 'n_src', to: 'n_kpi', label: '정량 추출' },
        { from: 'n_kpi', to: 'n_dec', label: '교차 검증' },
      ],
    },
    geometry: { x: 108, y: 128, width: 520, height: 220 },
    autoAvoidOverlap: false,
  })
  assert.equal(graphRes.ok, true)
  assert.equal(graphRes.createdId, W_GRAPH)

  const barRes = await callDesk('desk_annotate', {
    kind: 'widget',
    id: W_BAR,
    spec: {
      id: `${prefix}-spec-bar`,
      widgetType: 'chart',
      variant: 'bar',
      title: '분기별 핵심 성과 달성률',
      subtitle: '주요 부서별 목표 대비 실적',
      unit: '%',
      max: 100,
      items: [
        { label: '제품 출시 안정성', value: 98, valueText: '98%', tone: 'good' },
        { label: '응답 지연 개선', value: 91, valueText: '91%', tone: 'primary' },
        { label: '자동화 검증률', value: 95, valueText: '95%', tone: 'good' },
      ],
    },
    geometry: { x: 652, y: 128, width: 344, height: 220 },
    autoAvoidOverlap: false,
  })
  assert.equal(barRes.ok, true)
  assert.equal(barRes.createdId, W_BAR)

  const memoRes = await callDesk('desk_annotate', {
    kind: 'memo',
    id: MEMO_ID,
    label: '경영진 검토 메모',
    text: '20단계 패닝·줌 전환 및 전체 맞춤 프레이밍 후 시각 결함 0건 확인용 메모.',
    geometry: { x: 1044, y: 128, width: 276, height: 220 },
    autoAvoidOverlap: false,
  })
  assert.equal(memoRes.ok, true)
  assert.equal(memoRes.createdId, MEMO_ID)

  const compareRes = await callDesk('desk_annotate', {
    kind: 'widget',
    id: W_COMPARE,
    spec: {
      id: `${prefix}-spec-compare`,
      widgetType: 'compare',
      variant: 'table',
      title: '배포 전략 대안 비교표',
      subtitle: '속도 · 격리 · 복원력 기준 비교',
      columns: ['검증 항목', '현재안', '개선안'],
      rows: [
        {
          label: '시각 무결성',
          recommended: true,
          cells: [
            { text: '자동 감사', tone: 'neutral' },
            { text: '결함 0건', tone: 'good' },
            { text: '다중 줌 보장', tone: 'primary' },
          ],
        },
        {
          label: '실행취소 단위',
          cells: [
            { text: '도구별 개별', tone: 'neutral' },
            { text: '단일 원자 그룹', tone: 'good' },
            { text: '즉시 재실행', tone: 'primary' },
          ],
        },
      ],
    },
    geometry: { x: 632, y: 464, width: 520, height: 244 },
    autoAvoidOverlap: false,
  })
  assert.equal(compareRes.ok, true)
  assert.equal(compareRes.createdId, W_COMPARE)

  // 2. Spawn 1 real Browser card via surface cardRuntime (isolated loopback fixture URL — MCP desk_arrange
  //    intentionally blocks loopback URLs via SSRF policy) + create 1 Entity Frame grouping 2 widgets via desk_arrange
  const BROWSER_ID = await firefox.callChrome((url) => {
    const card = window.__egdesk.cardRuntime.openBrowserCard(url, {
      openMode: 'new',
      background: true,
      placement: { x: 108, y: 464, width: 472, height: 244 },
    })
    return card?.id || null
  }, fixtureUrl)
  assert.ok(typeof BROWSER_ID === 'string' && BROWSER_ID.startsWith('egd-browser-card-'), `Expected real Browser card id, got ${JSON.stringify(BROWSER_ID)}`)

  const arrangeRes = await callDesk('desk_arrange', {
    frames: [
      {
        action: 'create',
        frameId: FRAME_ID,
        label: '핵심 지표 분석 묶음',
        cardIds: [W_GRAPH, W_BAR],
      },
    ],
  })
  assert.equal(arrangeRes.ok, true)

  // Re-assert exact clean card coordinates in case frame creation nudged bounds
  const pinRes = await callDesk('desk_arrange', {
    placements: [
      { cardId: W_GRAPH, x: 108, y: 128, width: 520, height: 220 },
      { cardId: W_BAR, x: 652, y: 128, width: 344, height: 220 },
      { cardId: MEMO_ID, x: 1044, y: 128, width: 276, height: 220 },
      { cardId: BROWSER_ID, x: 108, y: 464, width: 472, height: 244 },
      { cardId: W_COMPARE, x: 632, y: 464, width: 520, height: 244 },
    ],
  })
  assert.equal(pinRes.ok, true)

  // 3. Create 2 labeled Magnetic Connectors
  const conn1Res = await callDesk('desk_connect', {
    id: CONN_1_ID,
    from: BROWSER_ID,
    to: W_GRAPH,
    label: '출처 근거',
    state: 'done',
  })
  assert.equal(conn1Res.ok, true, `Connector 1 failed: ${JSON.stringify(conn1Res)}`)

  const conn2Res = await callDesk('desk_connect', {
    id: CONN_2_ID,
    from: W_BAR,
    to: W_COMPARE,
    label: '지표 비교',
    state: 'done',
  })
  assert.equal(conn2Res.ok, true, `Connector 2 failed: ${JSON.stringify(conn2Res)}`)

  return {
    browserId: BROWSER_ID,
    memoId: MEMO_ID,
    widgetIds: [W_GRAPH, W_BAR, W_COMPARE],
    wGraph: W_GRAPH,
    wBar: W_BAR,
    wCompare: W_COMPARE,
    allCardIds: [W_GRAPH, W_BAR, MEMO_ID, BROWSER_ID, W_COMPARE],
    frameId: FRAME_ID,
    connectorIds: [CONN_1_ID, CONN_2_ID],
  }
}

// ============================================================================
// TEST 1: Rapid 20-Step Pan/Zoom Chaos Across Mixed Board + Visual Integrity
// ============================================================================

test(
  'Wave 34 Test 1: Real Firefox Rapid 20-Step Pan/Zoom Chaos Across Mixed Board (Browser+Memo+3 Widgets+Entity Frame+2 Connectors) -> 0 Chrome Drift, 0 Geometry Drift, 0 Visual Defects',
  { timeout: 150000 },
  async (t) => {
    const stack = await bootIsolatedDeskStack({ prefix: 'wave34-t1-', withFixturePage: true })
    const { firefox, fixtureServer, callDesk } = stack

    try {
      const board = await buildMixedBoard(firefox, callDesk, fixtureServer.url, 'w34t1')

      // Wait for browser card frame + connectors + chrome layer to settle at baseline 1.0x (0,0)
      await firefox.callChrome(async () => {
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
        try { window.__egdesk.state.canvasConnectors?.syncAll?.() } catch {}
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      // Snapshot exact baseline world geometries for every card
      const baseline = await firefox.callChrome((cardIds, frameId, connIds) => {
        const readGeom = (id) => {
          const el = document.getElementById(id)
          if (!el) return null
          return {
            x: Math.round(parseFloat(el.style.left) || 0),
            y: Math.round(parseFloat(el.style.top) || 0),
            width: Math.round(parseFloat(el.style.width) || el.offsetWidth || 0),
            height: Math.round(parseFloat(el.style.height) || el.offsetHeight || 0),
          }
        }
        const geometries = {}
        for (const id of cardIds) geometries[id] = readGeom(id)
        const frames = window.__egdesk.state.entityFrames?.listFrames?.() || []
        const conns = window.__egdesk.state.canvasConnectors?.list?.() || []
        return {
          geometries,
          hasFrame: frames.some(f => f.frameId === frameId || f.id === frameId),
          connectorCount: conns.filter(c => connIds.includes(c.id)).length,
        }
      }, board.allCardIds, board.frameId, board.connectorIds)

      assert.equal(baseline.hasFrame, true, 'Entity frame must exist before chaos')
      assert.equal(baseline.connectorCount, 2, 'Both magnetic connectors must exist before chaos')
      for (const cid of board.allCardIds) {
        assert.ok(baseline.geometries[cid] && baseline.geometries[cid].width > 100, `Missing baseline geometry for ${cid}`)
      }

      // Execute 20 consecutive rapid pan/zoom camera steps sweeping:
      // zooms: 1.0 -> 0.45 -> 0.72 -> 1.35 -> 0.58 -> 1.15 -> 1.0
      // diagonal pans: (-400,-220) -> (+360,+180) -> (-180,+260) -> (0,0)
      const chaosSteps = [
        { pan: { x: -400, y: -220 }, zoom: 1.0, immediate: false },
        { pan: { x: -320, y: -180 }, zoom: 0.45, immediate: true },
        { pan: { x: 140, y: 90 }, zoom: 0.45, immediate: false },
        { pan: { x: 360, y: 180 }, zoom: 0.72, immediate: true },
        { pan: { x: 240, y: 120 }, zoom: 0.72, immediate: false },
        { pan: { x: -180, y: 260 }, zoom: 1.35, immediate: true },
        { pan: { x: -290, y: 140 }, zoom: 1.35, immediate: false },
        { pan: { x: -400, y: -220 }, zoom: 0.58, immediate: true },
        { pan: { x: 60, y: -110 }, zoom: 0.58, immediate: false },
        { pan: { x: 360, y: 180 }, zoom: 1.15, immediate: true },
        { pan: { x: 180, y: 60 }, zoom: 1.15, immediate: false },
        { pan: { x: -180, y: 260 }, zoom: 0.45, immediate: true },
        { pan: { x: -90, y: 130 }, zoom: 0.72, immediate: false },
        { pan: { x: -400, y: -220 }, zoom: 1.35, immediate: true },
        { pan: { x: 360, y: 180 }, zoom: 0.58, immediate: false },
        { pan: { x: -180, y: 260 }, zoom: 1.15, immediate: true },
        { pan: { x: 120, y: -80 }, zoom: 0.65, immediate: false },
        { pan: { x: -240, y: 160 }, zoom: 1.25, immediate: true },
        { pan: { x: 80, y: 40 }, zoom: 0.85, immediate: false },
        { pan: { x: 0, y: 0 }, zoom: 1.0, immediate: false },
      ]
      assert.equal(chaosSteps.length, 20, 'Must run exactly 20 consecutive pan/zoom chaos steps')

      const chaosReport = await firefox.callChrome(async (steps, checkCardIds) => {
        const samples = []
        const midZoomChromeChecks = []
        const measureVisibleChromeDrift = (z) => {
          let maxDrift = 0
          let checked = 0
          for (const id of checkCardIds) {
            const card = document.getElementById(id)
            const item = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${CSS.escape(id)}"]`)
            if (!card || !item || item.hidden || getComputedStyle(item).display === 'none') continue
            const cr = card.getBoundingClientRect()
            const ir = item.getBoundingClientRect()
            if (cr.width <= 0 || ir.width <= 0) continue
            const inView = cr.right > 0 && cr.left < window.innerWidth && cr.bottom > 0 && cr.top < window.innerHeight
            if (!inView) continue
            const d = Math.max(Math.abs(ir.left - cr.left), Math.abs(ir.top - cr.top), Math.abs(ir.width - cr.width), Math.abs(ir.height - cr.height))
            maxDrift = Math.max(maxDrift, d)
            checked++
          }
          return { zoom: z, checked, maxDriftPx: Math.round(maxDrift * 100) / 100 }
        }
        for (let i = 0; i < steps.length; i++) {
          const step = steps[i]
          window.__egdesk.state.setCanvasViewportTarget(
            { pan: step.pan, zoom: step.zoom },
            { immediate: step.immediate },
          )
          // Explicitly exercise real sync hooks on every step (matching real wheel/trackpad cadence)
          try { window.__egdesk.state.cardChromeLayer?.syncCameraNow?.() } catch {}
          try { window.__egdesk.state.canvasConnectors?.syncAll?.() } catch {}
          await new Promise(r => setTimeout(r, step.immediate ? 18 : 30))
          if (step.immediate && (step.zoom === 0.45 || step.zoom === 1.35 || step.zoom === 0.58)) {
            midZoomChromeChecks.push(measureVisibleChromeDrift(step.zoom))
          }
          samples.push({
            idx: i + 1,
            targetZoom: step.zoom,
            liveZoom: Math.round((window.__egdesk.state.zoom || 0) * 1000) / 1000,
            livePanX: Math.round(window.__egdesk.state.pan?.x || 0),
            livePanY: Math.round(window.__egdesk.state.pan?.y || 0),
          })
        }
        // Wait for the final smooth animation back to (0,0) @ 1.0x to settle completely
        const settleDeadline = Date.now() + 4000
        while (Date.now() < settleDeadline) {
          const dx = Math.abs((window.__egdesk.state.pan?.x || 0) - 0)
          const dy = Math.abs((window.__egdesk.state.pan?.y || 0) - 0)
          const dz = Math.abs((window.__egdesk.state.zoom || 1) - 1)
          if (dx < 0.5 && dy < 0.5 && dz < 0.005) break
          await new Promise(r => requestAnimationFrame(r))
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return {
          stepCount: samples.length,
          midZoomChromeChecks,
          finalPan: { ...window.__egdesk.state.pan },
          finalZoom: window.__egdesk.state.zoom,
          zoomLabel: document.querySelector('#egd-zoom-indicator .egd-zoom-value')?.textContent || '',
        }
      }, chaosSteps, board.allCardIds)

      assert.equal(chaosReport.stepCount, 20)
      for (const sample of chaosReport.midZoomChromeChecks) {
        assert.ok(
          sample.maxDriftPx <= 3,
          `Mid-chaos chrome drift at zoom=${sample.zoom} exceeded 3px: ${JSON.stringify(sample)}`,
        )
      }
      assert.ok(Math.abs(chaosReport.finalPan.x) <= 1, `Final pan.x should settle at 0 (got ${chaosReport.finalPan.x})`)
      assert.ok(Math.abs(chaosReport.finalPan.y) <= 1, `Final pan.y should settle at 0 (got ${chaosReport.finalPan.y})`)
      assert.ok(Math.abs(chaosReport.finalZoom - 1) <= 0.01, `Final zoom should settle at 1.0 (got ${chaosReport.finalZoom})`)
      assert.equal(chaosReport.zoomLabel, '100%')

      // Verify post-chaos:
      // 1) ZERO Layer-2 chrome bar detachment/drift (<= 3px) & zero orphan chrome items
      // 2) ZERO world-geometry drift on every card
      // 3) All 2 magnetic connectors routed cleanly with non-empty SVG paths
      const postChaos = await firefox.callChrome((cardIds, connIds) => {
        const cardChecks = {}
        const chromeItems = Array.from(document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item'))
        const orphanChromeIds = chromeItems
          .map(item => item.dataset.cardId)
          .filter(id => !id || !document.getElementById(id))

        for (const id of cardIds) {
          const card = document.getElementById(id)
          const item = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${CSS.escape(id)}"]`)
          const bar = item?.querySelector(':scope > .egd-card-chrome-bar') || null
          const subbar = item?.querySelector(':scope > .egd-card-chrome-subbar') || null
          const subbarVisible = Boolean(
            subbar
            && !subbar.hidden
            && item?.getAttribute('data-chrome-subbar') === 'visible'
            && getComputedStyle(subbar).display !== 'none'
            && subbar.getBoundingClientRect().height > 0,
          )
          const cr = card.getBoundingClientRect()
          const ir = item?.getBoundingClientRect() || null
          const br = bar?.getBoundingClientRect() || null
          const sr = subbarVisible ? subbar.getBoundingClientRect() : null
          const topAnchorDeltaPx = sr
            ? Math.max(Math.abs(sr.bottom - cr.top), Math.abs(br.bottom - sr.top))
            : (br ? Math.abs(br.bottom - cr.top) : Infinity)
          const leftDeltaPx = br ? Math.abs(br.left - cr.left) : Infinity
          const itemDriftPx = ir
            ? Math.max(
                Math.abs(ir.left - cr.left),
                Math.abs(ir.top - cr.top),
                Math.abs(ir.width - cr.width),
                Math.abs(ir.height - cr.height),
              )
            : Infinity
          cardChecks[id] = {
            worldGeom: {
              x: Math.round(parseFloat(card.style.left) || 0),
              y: Math.round(parseFloat(card.style.top) || 0),
              width: Math.round(parseFloat(card.style.width) || card.offsetWidth || 0),
              height: Math.round(parseFloat(card.style.height) || card.offsetHeight || 0),
            },
            hasChromeItem: Boolean(item),
            hasChromeBar: Boolean(bar),
            subbarVisible,
            topAnchorDeltaPx: Math.round(topAnchorDeltaPx * 100) / 100,
            leftDeltaPx: Math.round(leftDeltaPx * 100) / 100,
            itemDriftPx: Math.round(itemDriftPx * 100) / 100,
          }
        }

        const connectors = (window.__egdesk.state.canvasConnectors?.list?.() || [])
          .filter(c => connIds.includes(c.id))
          .map(c => {
            const pathEl = document.querySelector(`[data-connector-id="${CSS.escape(c.id)}"] path, path[data-connector-id="${CSS.escape(c.id)}"]`)
            return {
              id: c.id,
              from: c.from,
              to: c.to,
              label: c.label,
              hasPath: Boolean(pathEl && (pathEl.getAttribute('d') || '').length > 5),
            }
          })

        const graphCard = document.getElementById(cardIds[0])
        const flowWrap = graphCard?.querySelector('.egd-widget-flow-wrap') || null
        const flowWrapClipX = flowWrap ? Math.max(0, Math.round(flowWrap.scrollWidth - flowWrap.clientWidth)) : -1
        const frames = window.__egdesk.state.entityFrames?.listFrames?.() || []
        const frameStillPresent = frames.some(f => Array.isArray(f.cardIds) && f.cardIds.length === 2)

        return {
          cardChecks,
          orphanChromeIds,
          chromeItemCount: chromeItems.length,
          connectors,
          flowWrapClipX,
          frameStillPresent,
        }
      }, board.allCardIds, board.connectorIds)

      assert.equal(postChaos.flowWrapClipX, 0, `diagram:graph flowWrap must have 0px horizontal clip (got +${postChaos.flowWrapClipX}px)`)
      assert.equal(postChaos.frameStillPresent, true, 'Entity frame grouping 2 widgets must remain intact after pan/zoom chaos')

      assert.deepEqual(postChaos.orphanChromeIds, [], `Found orphan chrome items after 20-step chaos: ${JSON.stringify(postChaos.orphanChromeIds)}`)
      assert.equal(postChaos.connectors.length, 2, 'Both magnetic connectors must survive 20-step pan/zoom chaos')
      for (const conn of postChaos.connectors) {
        assert.equal(conn.hasPath, true, `Connector ${conn.id} must have a valid routed SVG path after pan/zoom chaos`)
      }

      for (const cid of board.allCardIds) {
        const chk = postChaos.cardChecks[cid]
        assert.equal(chk.hasChromeItem, true, `${cid} missing Layer-2 chrome item`)
        assert.equal(chk.hasChromeBar, true, `${cid} missing Layer-2 chrome bar`)
        assert.ok(
          chk.topAnchorDeltaPx <= 3,
          `${cid} chrome bar detached vertically from card top edge by ${chk.topAnchorDeltaPx}px (> 3px)`,
        )
        assert.ok(
          chk.leftDeltaPx <= 3,
          `${cid} chrome bar drifted horizontally from card left edge by ${chk.leftDeltaPx}px (> 3px)`,
        )
        assert.ok(
          chk.itemDriftPx <= 3,
          `${cid} chrome item rect drifted from card rect by ${chk.itemDriftPx}px (> 3px)`,
        )
        assert.deepEqual(
          chk.worldGeom,
          baseline.geometries[cid],
          `${cid} world geometry drifted during 20-step pan/zoom chaos`,
        )
      }

      // Verify desk_audit_visual on ALL 3 visual widgets passes with 0 defects!
      const auditRes = await callDesk('desk_audit_visual', {
        cardIds: board.widgetIds,
        goal: 'Wave 34 Test 1 20단계 급속 패닝·줌 이후 혼합 보드 3종 위젯 시각 감사',
        runDecisionAudit: false,
      })
      assert.equal(auditRes.ok, true)
      assert.deepEqual(auditRes.auditedCardIds, board.widgetIds)
      assert.equal(
        auditRes.audit?.geometryAudit?.ok,
        true,
        `Post-chaos 3-widget visual audit MUST pass with 0 defects: ${JSON.stringify(auditRes.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(auditRes.audit?.geometryAudit?.defectCount, 0)
      t.diagnostic(`Test 1 passed: 20 rapid pan/zoom steps, max chrome drift <= 3px, 0 world geometry drift, 0 visual audit defects across ${board.widgetIds.length} widgets.`)
    } finally {
      const { uncaught } = await stack.cleanup()
      assert.deepEqual(uncaught, [], `Test 1 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)

// ============================================================================
// TEST 2: Real Double-Click on Empty Top Rail (`#egd-desk-rail`) + Canvas
//         Fit-to-Screen Framing (NOT OS Fullscreen!) + Real `browser.xhtml` PNG
// ============================================================================

test(
  'Wave 34 Test 2: Real Firefox Top-Rail Empty-Space dblclick (NO OS Fullscreen) + Off-Center Canvas Fit-to-Screen Framing inside safeViewportRect + 0 Visual Defects + PNG',
  { timeout: 150000 },
  async (t) => {
    const stack = await bootIsolatedDeskStack({ prefix: 'wave34-t2-', withFixturePage: true })
    const { firefox, fixtureServer, callDesk } = stack

    try {
      const board = await buildMixedBoard(firefox, callDesk, fixtureServer.url, 'w34t2')

      // 2a. Verify real double-click on empty spot of `#egd-desk-rail`:
      //     - Interactive child (`.egd-rail-search` / `.egd-rail-switcher`) dblclick is ignored (negative control).
      //     - Empty `#egd-desk-rail` dblclick triggers `handleWindowControl('fit')` (OS window fit/restore)
      //       and NEVER enters OS fullscreen (`window.fullScreen !== true`) or card focus
      //       (`egd-card-focus-active === false`).
      //     - Second dblclick cleanly restores window bounds so we remain at 1440x900 for visual framing!
      const railDblclickRes = await firefox.callChrome(async () => {
        const rail = document.getElementById('egd-desk-rail')
        const searchEl = rail?.querySelector('.egd-rail-search')
        const switcherEl = rail?.querySelector('.egd-rail-switcher')
        if (!rail || !searchEl || !switcherEl) return { found: false }

        // Negative control 1: dblclick on .egd-rail-search must NOT trigger handleWindowControl('fit')
        const restoreBeforeNeg = window.__egdesk.state._egdFitRestoreBounds || null
        const negEv1 = new MouseEvent('dblclick', { bubbles: true, cancelable: true })
        searchEl.dispatchEvent(negEv1)
        const neg1DefaultPrevented = negEv1.defaultPrevented

        // Negative control 2: dblclick on .egd-rail-switcher button must NOT trigger handleWindowControl('fit')
        const negEv2 = new MouseEvent('dblclick', { bubbles: true, cancelable: true })
        switcherEl.dispatchEvent(negEv2)
        const neg2DefaultPrevented = negEv2.defaultPrevented
        const restoreAfterNeg = window.__egdesk.state._egdFitRestoreBounds || null

        // Real empty-rail double-click on `#egd-desk-rail` itself (outside buttons/search/window-controls)
        const outerBefore = { w: window.outerWidth, h: window.outerHeight }
        const railEv = new MouseEvent('dblclick', { bubbles: true, cancelable: true })
        rail.dispatchEvent(railEv)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const fullScreenAfter1 = window.fullScreen === true
        const focusActiveAfter1 = document.documentElement.classList.contains('egd-card-focus-active')
        const fitCapturedRestore = Boolean(window.__egdesk.state._egdFitRestoreBounds)

        // If maximize resized the headless window, toggle a 2nd empty-rail dblclick to restore 1440x900 cleanly
        if (window.outerWidth !== outerBefore.w || window.outerHeight !== outerBefore.h) {
          rail.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        }
        const fullScreenAfter2 = window.fullScreen === true
        const focusActiveAfter2 = document.documentElement.classList.contains('egd-card-focus-active')

        return {
          found: true,
          neg1DefaultPrevented,
          neg2DefaultPrevented,
          restoreBeforeNeg,
          restoreAfterNeg,
          railDefaultPrevented: railEv.defaultPrevented,
          fitCapturedRestore,
          fullScreenAfter1,
          focusActiveAfter1,
          fullScreenAfter2,
          focusActiveAfter2,
          outerBefore,
          outerAfter: { w: window.outerWidth, h: window.outerHeight },
        }
      })

      assert.equal(railDblclickRes.found, true, '#egd-desk-rail and controls must exist')
      assert.equal(railDblclickRes.neg1DefaultPrevented, false, 'dblclick on .egd-rail-search must be ignored by rail fit handler')
      assert.equal(railDblclickRes.neg2DefaultPrevented, false, 'dblclick on .egd-rail-switcher must be ignored by rail fit handler')
      assert.deepEqual(railDblclickRes.restoreAfterNeg, railDblclickRes.restoreBeforeNeg)
      assert.equal(railDblclickRes.railDefaultPrevented, true, 'Empty #egd-desk-rail dblclick MUST be handled via preventDefault()')
      assert.equal(railDblclickRes.fullScreenAfter1, false, 'Empty rail dblclick MUST NOT enter OS fullscreen (window.fullScreen)')
      assert.equal(railDblclickRes.focusActiveAfter1, false, 'Empty rail dblclick MUST NOT enter card focus mode')
      assert.equal(railDblclickRes.fullScreenAfter2, false)
      assert.equal(railDblclickRes.focusActiveAfter2, false)

      // Ensure 1440x900 window dimensions are exact before camera Fit-to-Screen framing
      await firefox.send('WebDriver:SetWindowRect', { width: 1440, height: 900 })

      // 2b. Pan camera WAY off-center (`pan = { x: -1200, y: -900 }`, `zoom = 1.6`) so cards are off-screen!
      const offScreenCheck = await firefox.callChrome(async (cardIds) => {
        window.__egdesk.state.setCanvasViewportTarget({ pan: { x: -1200, y: -900 }, zoom: 1.6 }, { immediate: true })
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const vw = window.innerWidth
        const vh = window.innerHeight
        let fullyVisibleCount = 0
        let completelyOffScreenCount = 0
        for (const id of cardIds) {
          const r = document.getElementById(id).getBoundingClientRect()
          const intersects = r.right > 0 && r.left < vw && r.bottom > 0 && r.top < vh
          const fullyIn = r.left >= 0 && r.top >= 0 && r.right <= vw && r.bottom <= vh
          if (fullyIn) fullyVisibleCount++
          if (!intersects) completelyOffScreenCount++
        }
        return {
          pan: { ...window.__egdesk.state.pan },
          zoom: window.__egdesk.state.zoom,
          fullyVisibleCount,
          completelyOffScreenCount,
        }
      }, board.allCardIds)

      assert.equal(offScreenCheck.zoom, 1.6)
      assert.equal(offScreenCheck.fullyVisibleCount, 0, `0 board cards may be fully visible at pan=(-1200,-900), zoom=1.6 (got ${offScreenCheck.fullyVisibleCount})`)
      assert.ok(offScreenCheck.completelyOffScreenCount >= 3, `Expected majority of board cards completely off-screen at pan=(-1200,-900), zoom=1.6 (got ${offScreenCheck.completelyOffScreenCount})`)

      // Click the real Canvas Fit-to-Screen control (`#egd-zoom-indicator button[aria-label="열린 창 전체 보기"]`)
      // and wait for the smooth camera animation to settle!
      const fitFrameRes = await firefox.callChrome(async (cardIds) => {
        const fitBtn = document.querySelector('#egd-zoom-indicator button[aria-label="열린 창 전체 보기"]')
        if (!fitBtn) return { found: false }
        fitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

        // Wait for smooth animation to converge onto panTarget / zoomTarget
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

        const readRect = (el) => {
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

        const hudRects = {
          rail: readRect(document.getElementById('egd-desk-rail')),
          dock: readRect(document.getElementById('egd-dock')),
          presetBag: readRect(document.getElementById('egd-preset-bag')),
          designBar: readRect(document.getElementById('egd-canvas-design-bar')),
        }
        const cards = {}
        const chromeBars = {}
        for (const id of cardIds) {
          const el = document.getElementById(id)
          cards[id] = readRect(el)
          const barEl = document.querySelector(`#egd-card-chrome-layer .egd-card-chrome-item[data-card-id="${CSS.escape(id)}"] > .egd-card-chrome-bar`)
          chromeBars[id] = readRect(barEl)
        }
        const graphFlowWrap = document.getElementById(cardIds[0])?.querySelector('.egd-widget-flow-wrap')
        const flowWrapClipX = graphFlowWrap ? Math.max(0, Math.round(graphFlowWrap.scrollWidth - graphFlowWrap.clientWidth)) : -1
        return {
          found: true,
          fullScreen: window.fullScreen === true,
          focusActive: document.documentElement.classList.contains('egd-card-focus-active'),
          viewport: { width: window.innerWidth, height: window.innerHeight },
          camera: {
            pan: { ...window.__egdesk.state.pan },
            zoom: Math.round((window.__egdesk.state.zoom || 0) * 1000) / 1000,
          },
          hudRects,
          cards,
          chromeBars,
          flowWrapClipX,
        }
      }, board.allCardIds)

      assert.equal(fitFrameRes.found, true, 'Fit-to-Screen button must exist in #egd-zoom-indicator')
      assert.equal(fitFrameRes.fullScreen, false, 'Fit-to-Screen MUST NOT enter OS fullscreen')
      assert.equal(fitFrameRes.focusActive, false, 'Fit-to-Screen MUST NOT enter card focus mode')
      assert.equal(fitFrameRes.flowWrapClipX, 0, `diagram:graph flowWrap must have 0px horizontal clip after Fit-to-Screen (got +${fitFrameRes.flowWrapClipX}px)`)
      assert.ok(fitFrameRes.camera.zoom > 0.3 && fitFrameRes.camera.zoom <= 0.95, `Unexpected fitted zoom: ${fitFrameRes.camera.zoom}`)

      for (const cid of board.allCardIds) {
        const cr = fitFrameRes.cards[cid]
        const br = fitFrameRes.chromeBars[cid]
        assert.ok(cr, `Card ${cid} must be visible after Fit-to-Screen`)
        assert.ok(br, `Card ${cid} Layer-2 chrome bar must be visible after Fit-to-Screen`)
        assert.ok(
          cr.left >= 0 && cr.top >= 0 && cr.right <= fitFrameRes.viewport.width && cr.bottom <= fitFrameRes.viewport.height,
          `Card ${cid} (${JSON.stringify(cr)}) must lie completely inside viewport (${JSON.stringify(fitFrameRes.viewport)})`,
        )
        for (const [hudName, hudRect] of Object.entries(fitFrameRes.hudRects)) {
          if (!hudRect) continue
          const ov = rectOverlapAreaPx2(cr, hudRect)
          assert.equal(
            ov,
            0,
            `Card ${cid} (${JSON.stringify(cr)}) overlapped HUD ${hudName} (${JSON.stringify(hudRect)}) by ${ov}px² after Fit-to-Screen`,
          )
          const barOv = rectOverlapAreaPx2(br, hudRect)
          assert.equal(
            barOv,
            0,
            `Card ${cid} chrome bar (${JSON.stringify(br)}) overlapped HUD ${hudName} (${JSON.stringify(hudRect)}) by ${barOv}px² after Fit-to-Screen`,
          )
        }
      }

      // Verify desk_audit_visual passes with 0 defects after Fit-to-Screen!
      const fitAudit = await callDesk('desk_audit_visual', {
        cardIds: board.widgetIds,
        goal: 'Wave 34 Test 2 Fit-to-Screen 프레이밍 직후 혼합 보드 시각 감사',
        runDecisionAudit: false,
      })
      assert.equal(fitAudit.ok, true)
      assert.equal(
        fitAudit.audit?.geometryAudit?.ok,
        true,
        `Fit-to-Screen visual audit MUST pass with 0 defects: ${JSON.stringify(fitAudit.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(fitAudit.audit?.geometryAudit?.defectCount, 0)

      // Capture real browser.xhtml PNG screenshot!
      const shot = await firefox.takeChromeScreenshot('w34-01-fit-to-screen-mixed-board.png')
      assert.ok(shot.bytes > 20 * 1024, `Screenshot must be > 20KB (got ${shot.bytes}B)`)
      assert.ok(shot.width >= 1200 && shot.height >= 700, `Unexpected PNG dims: ${shot.width}x${shot.height}`)
      t.diagnostic(`Test 2 passed: fitted zoom=${fitFrameRes.camera.zoom}, 0px² HUD overlap, 0 defects, PNG=${shot.path} (${shot.width}x${shot.height}, ${shot.bytes}B)`)
    } finally {
      const { uncaught } = await stack.cleanup()
      assert.deepEqual(uncaught, [], `Test 2 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)

// ============================================================================
// TEST 3: Real Keyboard `⌘Z` / `⇧⌘Z` Atomic Multi-Tool UndoGroup
//         (`desk_annotate` + `desk_arrange` + `desk_connect`)
// ============================================================================

test(
  'Wave 34 Test 3: Real Firefox Keyboard ⌘Z / ⇧⌘Z Atomic Multi-Tool UndoGroup (desk_annotate + desk_arrange + desk_connect) + IME/Input Negative Controls + 0 Visual Defects',
  { timeout: 150000 },
  async (t) => {
    const stack = await bootIsolatedDeskStack({ prefix: 'wave34-t3-' })
    const { firefox, callDesk } = stack

    try {
      const WA_ID = 'w34-t3-widget-a'
      const WB_ID = 'w34-t3-widget-b'
      const WC_ID = 'w34-t3-widget-c'
      const CONN_ID = 'w34-t3-conn-a-c'
      const UNDO_GROUP_ID = 'ugrp-wave34-atomic'

      // 3a. Spawn 2 initial widgets (wA, wB) on clean board (separate baseline steps)
      const wARes = await callDesk('desk_annotate', {
        kind: 'widget',
        id: WA_ID,
        spec: {
          id: 'w34-t3-spec-a',
          widgetType: 'chart',
          variant: 'metrics',
          title: '기준 위젯 A: 초기 지표',
          subtitle: '원자적 실행취소 기준 카드',
          items: [
            { label: '안정성', value: '99.8%', delta: '기준치', tone: 'good' },
            { label: '처리량', value: '1,420/s', delta: '정상', tone: 'primary' },
          ],
        },
        geometry: { x: 112, y: 128, width: 380, height: 220 },
        autoAvoidOverlap: false,
      })
      assert.equal(wARes.ok, true)

      const wBRes = await callDesk('desk_annotate', {
        kind: 'widget',
        id: WB_ID,
        spec: {
          id: 'w34-t3-spec-b',
          widgetType: 'chart',
          variant: 'bar',
          title: '이동 대상 위젯 B: 배치 검증',
          subtitle: 'desk_arrange 위치 복원 대상',
          unit: '%',
          max: 100,
          items: [
            { label: '실행취소 정확도', value: 100, valueText: '100%', tone: 'good' },
            { label: '재실행 정합성', value: 100, valueText: '100%', tone: 'primary' },
          ],
        },
        geometry: { x: 540, y: 128, width: 380, height: 220 },
        autoAvoidOverlap: false,
      })
      assert.equal(wBRes.ok, true)

      const readBoardSnapshot = async () => firefox.callChrome((waId, wbId, wcId, connId) => {
        const readCard = (id) => {
          const el = document.getElementById(id)
          if (!el || !el.isConnected) return null
          return {
            id: el.id,
            x: Math.round(parseFloat(el.style.left) || 0),
            y: Math.round(parseFloat(el.style.top) || 0),
            width: Math.round(parseFloat(el.style.width) || el.offsetWidth || 0),
            height: Math.round(parseFloat(el.style.height) || el.offsetHeight || 0),
            title: el.querySelector('.egd-widget-card-title')?.textContent?.trim() || '',
          }
        }
        const chromeItems = Array.from(document.querySelectorAll('#egd-card-chrome-layer .egd-card-chrome-item'))
        const chromeIds = chromeItems.map(item => item.dataset.cardId)
        const orphanChromeIds = chromeIds.filter(id => !id || !document.getElementById(id))
        const connectors = window.__egdesk.state.canvasConnectors?.list?.() || []
        const conn = connectors.find(c => c.id === connId) || null
        const connPathEl = conn
          ? document.querySelector(`[data-connector-id="${CSS.escape(connId)}"] path, path[data-connector-id="${CSS.escape(connId)}"]`)
          : null
        return {
          wA: readCard(waId),
          wB: readCard(wbId),
          wC: readCard(wcId),
          hasConnector: Boolean(conn),
          connectorFromTo: conn ? `${conn.from?.id || conn.from}->${conn.to?.id || conn.to}` : null,
          connectorHasPath: Boolean(connPathEl && (connPathEl.getAttribute('d') || '').length > 5),
          chromeIds,
          orphanChromeIds,
        }
      }, WA_ID, WB_ID, WC_ID, CONN_ID)

      const preGroup = await readBoardSnapshot()
      assert.ok(preGroup.wA)
      assert.ok(preGroup.wB)
      assert.equal(preGroup.wB.x, 540)
      assert.equal(preGroup.wB.y, 128)
      assert.equal(preGroup.wC, null)
      assert.equal(preGroup.hasConnector, false)

      // 3b. Execute 3-tool choreography sharing ONE `undoGroupId` (`ugrp-wave34-atomic`):
      //     1) `desk_annotate` spawning `wC`
      //     2) `desk_arrange` repositioning `wB` to (540, 444)
      //     3) `desk_connect` linking `wA -> wC`
      const wCRes = await callDesk('desk_annotate', {
        kind: 'widget',
        id: WC_ID,
        spec: {
          id: 'w34-t3-spec-c',
          widgetType: 'diagram',
          variant: 'timeline',
          title: '원자 그룹 신규 위젯 C',
          subtitle: '단일 ⌘Z 제거 · ⇧⌘Z 복원 검증',
          items: [
            { id: 's1', time: '1단계', title: '위젯 C 생성', detail: 'desk_annotate', status: 'done' },
            { id: 's2', time: '2단계', title: '위젯 B 이동', detail: 'desk_arrange', status: 'done' },
            { id: 's3', time: '3단계', title: 'A→C 연결', detail: 'desk_connect', status: 'active' },
          ],
        },
        geometry: { x: 112, y: 444, width: 380, height: 228 },
        autoAvoidOverlap: false,
        undoGroupId: UNDO_GROUP_ID,
      })
      assert.equal(wCRes.ok, true)
      assert.equal(wCRes.undoGroupId, UNDO_GROUP_ID)

      const moveBRes = await callDesk('desk_arrange', {
        placements: [{ cardId: WB_ID, x: 540, y: 444, width: 380, height: 220 }],
        undoGroupId: UNDO_GROUP_ID,
      })
      assert.equal(moveBRes.ok, true)
      assert.equal(moveBRes.undoGroupId, UNDO_GROUP_ID)

      const linkACRes = await callDesk('desk_connect', {
        id: CONN_ID,
        from: WA_ID,
        to: WC_ID,
        label: '원자 연결',
        state: 'done',
        undoGroupId: UNDO_GROUP_ID,
      })
      assert.equal(linkACRes.ok, true)
      assert.equal(linkACRes.undoGroupId, UNDO_GROUP_ID)

      const postGroup = await readBoardSnapshot()
      assert.ok(postGroup.wC, 'wC must exist after choreography')
      assert.equal(postGroup.wB.x, 540)
      assert.equal(postGroup.wB.y, 444, 'wB must move to arranged y=444')
      assert.equal(postGroup.hasConnector, true, 'Connector wA -> wC must exist')
      assert.equal(postGroup.connectorFromTo, `${WA_ID}->${WC_ID}`)
      assert.equal(postGroup.connectorHasPath, true)
      assert.deepEqual(postGroup.orphanChromeIds, [])

      // 3c. Negative controls:
      //     (1) Korean IME composing `⌘Z` MUST NOT trigger canvas undo.
      //     (2) `⌘Z` while focused inside `.egd-rail-search-input` MUST NOT hijack native text undo.
      const negControl = await firefox.callChrome(async () => {
        // Focus viewport (normal canvas focus) and dispatch IME-composing Meta+Z
        const vp = document.getElementById('egd-canvas-viewport')
        if (document.activeElement && document.activeElement !== document.body) {
          try { document.activeElement.blur() } catch {}
        }
        const imeEv = new KeyboardEvent('keydown', {
          key: 'z',
          code: 'KeyZ',
          metaKey: true,
          isComposing: true,
          keyCode: 229,
          bubbles: true,
          cancelable: true,
        })
        window.dispatchEvent(imeEv)

        // Now focus a real text <input> (rail search input) and dispatch non-composing Meta+Z
        const input = document.querySelector('.egd-rail-search-input')
        input?.focus?.({ preventScroll: true })
        const inputEv = new KeyboardEvent('keydown', {
          key: 'z',
          code: 'KeyZ',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        })
        window.dispatchEvent(inputEv)
        // Close rail search cleanly so focus returns outside inputs before positive Cmd+Z test
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        input?.blur?.()
        await new Promise(r => requestAnimationFrame(r))
        return {
          imePrevented: imeEv.defaultPrevented,
          inputPrevented: inputEv.defaultPrevented,
          hasVp: Boolean(vp),
        }
      })
      assert.equal(negControl.imePrevented, false, 'Korean IME composing ⌘Z MUST NOT trigger canvas undo')
      assert.equal(negControl.inputPrevented, false, '⌘Z inside text <input> MUST NOT hijack native input undo')

      const afterNeg = await readBoardSnapshot()
      assert.ok(afterNeg.wC, 'wC must still exist after negative controls')
      assert.equal(afterNeg.wB.y, 444, 'wB must remain at arranged y=444 after negative controls')
      assert.equal(afterNeg.hasConnector, true)

      // 3d. Positive: ONE SINGLE REAL `⌘Z` KEYPRESS atomically reverts ALL 3 mutations in `ugrp-wave34-atomic`!
      const undoKeyRes = await firefox.callChrome(async () => {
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
      assert.equal(undoKeyRes.defaultPrevented, true, 'Real ⌘Z keypress MUST be consumed by canvas undo handler')

      const afterUndo = await readBoardSnapshot()
      assert.equal(afterUndo.wC, null, 'ONE ⌘Z MUST atomically remove wC')
      assert.deepEqual(
        { x: afterUndo.wB.x, y: afterUndo.wB.y, width: afterUndo.wB.width, height: afterUndo.wB.height },
        { x: preGroup.wB.x, y: preGroup.wB.y, width: preGroup.wB.width, height: preGroup.wB.height },
        'ONE ⌘Z MUST atomically restore wB to exact pre-arrange geometry',
      )
      assert.equal(afterUndo.hasConnector, false, 'ONE ⌘Z MUST atomically remove connector wA -> wC')
      assert.equal(afterUndo.chromeIds.includes(WC_ID), false, 'Layer-2 chrome layer MUST remove wC chrome bar with 0 orphans')
      assert.deepEqual(afterUndo.orphanChromeIds, [], `Found orphan chrome items after ⌘Z: ${JSON.stringify(afterUndo.orphanChromeIds)}`)

      // 3e. Positive: ONE SINGLE REAL `⇧⌘Z` KEYPRESS atomically REDOES ALL 3 mutations cleanly!
      const redoKeyRes = await firefox.callChrome(async () => {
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
      assert.equal(redoKeyRes.defaultPrevented, true, 'Real ⇧⌘Z keypress MUST be consumed by canvas redo handler')

      const afterRedo = await readBoardSnapshot()
      assert.ok(afterRedo.wC, 'ONE ⇧⌘Z MUST atomically restore wC')
      assert.equal(afterRedo.wC.title, '원자 그룹 신규 위젯 C', 'Restored wC must retain its widget title & spec')
      assert.equal(afterRedo.wC.x, 112)
      assert.equal(afterRedo.wC.y, 444)
      assert.equal(afterRedo.wB.x, 540)
      assert.equal(afterRedo.wB.y, 444, 'ONE ⇧⌘Z MUST atomically move wB back to arranged y=444')
      assert.equal(afterRedo.hasConnector, true, 'ONE ⇧⌘Z MUST atomically restore connector wA -> wC')
      assert.equal(afterRedo.connectorFromTo, `${WA_ID}->${WC_ID}`)
      assert.equal(afterRedo.connectorHasPath, true, 'Restored connector wA -> wC must route cleanly to live respawned wC DOM')
      assert.equal(afterRedo.chromeIds.includes(WC_ID), true, 'Layer-2 chrome bar must re-attach to restored wC')
      assert.deepEqual(afterRedo.orphanChromeIds, [])

      // 3f. Second Undo -> Redo round-trip to prove zero history corruption across repeated ⌘Z / ⇧⌘Z cycles!
      const undo2Prevented = await firefox.callChrome(async () => {
        const ev = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true })
        window.dispatchEvent(ev)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return ev.defaultPrevented
      })
      assert.equal(undo2Prevented, true, '2nd ⌘Z must cleanly undo the redone atomic group')
      const afterUndo2 = await readBoardSnapshot()
      assert.equal(afterUndo2.wC, null)
      assert.equal(afterUndo2.wB.y, preGroup.wB.y)
      assert.equal(afterUndo2.hasConnector, false)
      assert.deepEqual(afterUndo2.orphanChromeIds, [])

      const redo2Prevented = await firefox.callChrome(async () => {
        const ev = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })
        window.dispatchEvent(ev)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return ev.defaultPrevented
      })
      assert.equal(redo2Prevented, true, '2nd ⇧⌘Z must cleanly redo the atomic group')
      const afterRedo2 = await readBoardSnapshot()
      assert.ok(afterRedo2.wC)
      assert.equal(afterRedo2.wB.y, 444)
      assert.equal(afterRedo2.hasConnector, true)
      assert.equal(afterRedo2.connectorHasPath, true)
      assert.deepEqual(afterRedo2.orphanChromeIds, [])

      // Verify desk_audit_visual passes with 0 defects after 2x Undo/Redo round-trip!
      const redoAudit = await callDesk('desk_audit_visual', {
        cardIds: [WA_ID, WB_ID, WC_ID],
        goal: 'Wave 34 Test 3 ⇧⌘Z 원자 재실행 이후 3종 위젯 시각 감사',
        runDecisionAudit: false,
      })
      assert.equal(redoAudit.ok, true)
      assert.equal(
        redoAudit.audit?.geometryAudit?.ok,
        true,
        `Post-Redo visual audit MUST pass with 0 defects: ${JSON.stringify(redoAudit.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(redoAudit.audit?.geometryAudit?.defectCount, 0)
      t.diagnostic('Test 3 passed: 2x 1-press ⌘Z atomic undo + ⇧⌘Z atomic redo round-trips across annotate+arrange+connect with 0 orphans & 0 defects.')
    } finally {
      const { uncaught } = await stack.cleanup()
      assert.deepEqual(uncaught, [], `Test 3 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)

// ============================================================================
// TEST 4: Real `⌘K` Command Palette Over Live Active VPC + Widget Board
//         + `Escape` Clean Dismiss + Real `browser.xhtml` PNG
// ============================================================================

test(
  'Wave 34 Test 4: Real Firefox ⌘K Command Palette Over Active VPC (vpc:ux-cmdk) + Widget Board -> Korean Search, PNG Inspection, IME-Safe Escape Dismiss Preserving VPC Host & Geometry',
  { timeout: 150000 },
  async (t) => {
    const stack = await bootIsolatedDeskStack({ prefix: 'wave34-t4-' })
    const { bridge, firefox, callDesk } = stack

    try {
      const W1_ID = 'w34-t4-vpc-widget-1'
      const W2_ID = 'w34-t4-vpc-widget-2'
      const VPC_ID = 'vpc:ux-cmdk'
      const VPC_LABEL = 'UX 검증 가상 PC'
      const QUERY_TITLE = '클라우드 비용 최적화 전략'

      // 4a. Spawn 2 clean visual widgets on the board so Cmd+K overlays a realistic active board
      const w1Res = await callDesk('desk_annotate', {
        kind: 'widget',
        id: W1_ID,
        spec: {
          id: 'w34-t4-spec-1',
          widgetType: 'chart',
          variant: 'bar',
          title: QUERY_TITLE,
          subtitle: '가상 PC 작업 공간 실시간 비용 분석',
          unit: '%',
          max: 100,
          items: [
            { label: '유휴 인스턴스 절감', value: 88, valueText: '88%', tone: 'good' },
            { label: '예약 용량 활용률', value: 94, valueText: '94%', tone: 'primary' },
          ],
        },
        geometry: { x: 112, y: 128, width: 420, height: 236 },
        autoAvoidOverlap: false,
      })
      assert.equal(w1Res.ok, true)

      const w2Res = await callDesk('desk_annotate', {
        kind: 'widget',
        id: W2_ID,
        spec: {
          id: 'w34-t4-spec-2',
          widgetType: 'compare',
          variant: 'table',
          title: '보안 격리 호스트 비교표',
          subtitle: '내 컴퓨터 vs UX 검증 가상 PC',
          columns: ['항목', '내 컴퓨터', '가상 PC'],
          rows: [
            {
              label: '데이터 범위',
              recommended: true,
              cells: [
                { text: '전체 로컬', tone: 'neutral' },
                { text: '소유자 전용', tone: 'primary' },
                { text: '임대 보드 격리', tone: 'good' },
              ],
            },
            {
              label: '검색 단축키',
              cells: [
                { text: '⌘K 즉시 열기', tone: 'primary' },
                { text: '유지', tone: 'good' },
                { text: 'Esc 후 호스트 유지', tone: 'good' },
              ],
            },
          ],
        },
        geometry: { x: 584, y: 128, width: 540, height: 236 },
        autoAvoidOverlap: false,
      })
      assert.equal(w2Res.ok, true)

      const preCmdkAudit = await callDesk('desk_audit_visual', {
        cardIds: [W1_ID, W2_ID],
        goal: 'Wave 34 Test 4 ⌘K 열기 전 위젯 보드 시각 감사',
        runDecisionAudit: false,
      })
      assert.equal(preCmdkAudit.ok, true)
      assert.equal(
        preCmdkAudit.audit?.geometryAudit?.ok,
        true,
        `Test 4 board widgets must pass desk_audit_visual with 0 defects: ${JSON.stringify(preCmdkAudit.audit?.geometryAudit?.defects)}`,
      )
      assert.equal(preCmdkAudit.audit?.geometryAudit?.defectCount, 0)

      // 4b. Create live VPC session `vpc:ux-cmdk` ("UX 검증 가상 PC"), sync into `#egd-desk-rail`,
      //     and switch active host to `vpc:ux-cmdk` (`aria-pressed="true"`).
      const createVpcRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: VPC_ID,
        label: VPC_LABEL,
        agentProfileId: 'w34-cmdk-agent',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: { allowTools: ['desk_inspect', 'file_list'], allowBoardIds: ['board-ux-cmdk'] },
      })
      assert.equal(createVpcRes.status, 201, `Create ${VPC_ID} failed: ${createVpcRes.text}`)

      const vpcActivated = await firefox.callChrome(async (vpcId) => {
        const synced = await window.__egdesk.state.vpcHost.syncFromBridge()
        const pill = document.querySelector('#egd-desk-rail .egd-vpc-host-pill')
        const vpcBtn = pill?.querySelector(`.egd-vpc-host-pill-btn[data-vpc-host-id="${CSS.escape(vpcId)}"]`)
        const ownerBtn = pill?.querySelector('.egd-vpc-host-pill-btn[data-vpc-host-id="pc:owner"]')
        if (vpcBtn) vpcBtn.click()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const readGeom = (id) => {
          const el = document.getElementById(id)
          return {
            x: Math.round(parseFloat(el.style.left) || 0),
            y: Math.round(parseFloat(el.style.top) || 0),
            width: Math.round(parseFloat(el.style.width) || el.offsetWidth || 0),
            height: Math.round(parseFloat(el.style.height) || el.offsetHeight || 0),
          }
        }
        return {
          syncedOk: synced?.ok === true,
          mounted: synced?.mounted === true,
          activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
          datasetHost: document.documentElement.dataset.egdVpcHost ?? null,
          vpcPressed: vpcBtn?.getAttribute('aria-pressed') ?? null,
          ownerPressed: ownerBtn?.getAttribute('aria-pressed') ?? null,
          vpcLabelText: vpcBtn?.textContent?.trim() || '',
          beforeGeoms: {
            w1: readGeom('w34-t4-vpc-widget-1'),
            w2: readGeom('w34-t4-vpc-widget-2'),
          },
        }
      }, VPC_ID)

      assert.equal(vpcActivated.syncedOk, true)
      assert.equal(vpcActivated.mounted, true)
      assert.equal(vpcActivated.activeHost, VPC_ID)
      assert.equal(vpcActivated.datasetHost, VPC_ID)
      assert.equal(vpcActivated.vpcPressed, 'true')
      assert.equal(vpcActivated.ownerPressed, 'false')
      assert.ok(vpcActivated.vpcLabelText.includes(VPC_LABEL), `VPC pill should show "${VPC_LABEL}", got "${vpcActivated.vpcLabelText}"`)

      // 4c. Dispatch REAL `⌘K` (`KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true })`)
      //     and type Korean query `"클라우드 비용"` matching Widget 1's title!
      const cmdkOpen = await firefox.callChrome(async (queryText) => {
        if (document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement) {
          try { document.activeElement.blur() } catch {}
        }
        const keyEv = new KeyboardEvent('keydown', {
          key: 'k',
          code: 'KeyK',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        })
        window.dispatchEvent(keyEv)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const input = document.querySelector('.egd-rail-search-input')
        const activeIsInput = document.activeElement === input
        // Simulate real user Korean typing into the focused Command Palette search input
        if (input) {
          input.value = queryText
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const panel = document.getElementById('egd-rail-search-results')
        const pr = panel?.getBoundingClientRect() || null
        const rows = Array.from(panel?.querySelectorAll('.egd-rail-search-result') || [])
        const rowSummaries = rows.map(row => {
          const titleEl = row.querySelector('.egd-rail-search-title')
          const cs = titleEl ? getComputedStyle(titleEl) : getComputedStyle(row)
          const rr = row.getBoundingClientRect()
          return {
            type: row.dataset.type || '',
            key: row.dataset.key || '',
            title: titleEl?.textContent?.trim() || '',
            fontSizePx: parseFloat(cs.fontSize) || 0,
            clippedX: titleEl ? titleEl.scrollWidth > titleEl.clientWidth + 2 : false,
            insidePanel: pr ? (rr.left >= pr.left - 1 && rr.right <= pr.right + 1 && rr.top >= pr.top - 1 && rr.bottom <= pr.bottom + 1) : false,
          }
        })

        // Also check panel's own text legibility & zero viewport clipping
        const vw = window.innerWidth
        const vh = window.innerHeight
        const clippedViewport = pr
          ? (pr.left < 0 || pr.top < 0 || pr.right > vw || pr.bottom > vh)
          : true
        const panelOverflowX = panel ? (panel.scrollWidth > panel.clientWidth + 2) : true

        return {
          defaultPrevented: keyEv.defaultPrevented,
          railSearchOpen: window.__egdesk.state.railSearch?.open === true,
          rootOpenAttr: document.documentElement.getAttribute('data-egd-rail-search-open'),
          activeIsInput,
          panelExists: Boolean(panel && panel.isConnected),
          panelRect: pr ? {
            left: Math.round(pr.left), top: Math.round(pr.top),
            right: Math.round(pr.right), bottom: Math.round(pr.bottom),
            width: Math.round(pr.width), height: Math.round(pr.height),
          } : null,
          clippedViewport,
          panelOverflowX,
          rowSummaries,
          activeHostWhileOpen: window.__egdesk.state.vpcHost.getActiveHost(),
        }
      }, '클라우드 비용')

      assert.equal(cmdkOpen.defaultPrevented, true, 'Real ⌘K keypress MUST be handled by rail search shortcut')
      assert.equal(cmdkOpen.railSearchOpen, true, 'state.railSearch.open must be true')
      assert.equal(cmdkOpen.rootOpenAttr, 'true')
      assert.equal(cmdkOpen.activeIsInput, true, '⌘K must focus .egd-rail-search-input')
      assert.equal(cmdkOpen.panelExists, true, '#egd-rail-search-results must be rendered')
      assert.ok(cmdkOpen.panelRect && cmdkOpen.panelRect.width >= 300 && cmdkOpen.panelRect.height >= 60)
      assert.equal(cmdkOpen.clippedViewport, false, `⌘K panel must stay 100% inside viewport: ${JSON.stringify(cmdkOpen.panelRect)}`)
      assert.equal(cmdkOpen.panelOverflowX, false, '⌘K panel must have 0px horizontal clipping')
      assert.equal(cmdkOpen.activeHostWhileOpen, VPC_ID, 'Opening ⌘K must keep active VPC host intact')

      const matchedWidgetRow = cmdkOpen.rowSummaries.find(r => r.type === 'card' && r.title.includes(QUERY_TITLE))
      assert.ok(
        matchedWidgetRow,
        `Typing Korean query "클라우드 비용" MUST surface widget "${QUERY_TITLE}" (got rows: ${JSON.stringify(cmdkOpen.rowSummaries)})`,
      )
      for (const row of cmdkOpen.rowSummaries) {
        assert.ok(row.fontSizePx >= 11, `⌘K row "${row.title}" fontSizePx=${row.fontSizePx} must be >= 11px`)
        assert.equal(row.clippedX, false, `⌘K row title "${row.title}" must have 0px horizontal clipping`)
        assert.equal(row.insidePanel, true, `⌘K row "${row.title}" must stay inside panel bounds`)
      }

      // 4d. Capture real browser.xhtml PNG screenshot with ⌘K open over live VPC + Widget board!
      const shot = await firefox.takeChromeScreenshot('w34-02-cmdk-palette-over-vpc-board.png')
      assert.ok(shot.bytes > 20 * 1024, `Screenshot must be > 20KB (got ${shot.bytes}B)`)
      assert.ok(shot.width >= 1200 && shot.height >= 700, `Unexpected PNG dims: ${shot.width}x${shot.height}`)

      // 4d-2. Clear query with [지우기] button and search 2nd Korean widget ("보안 격리") to prove live re-filtering!
      const secondQueryRes = await firefox.callChrome(async () => {
        const clearBtn = document.querySelector('.egd-rail-search-clear')
        clearBtn?.click?.()
        await new Promise(r => requestAnimationFrame(r))
        const input = document.querySelector('.egd-rail-search-input')
        const clearedValue = input?.value ?? null
        if (input) {
          input.value = '보안 격리'
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const rows = Array.from(document.querySelectorAll('#egd-rail-search-results .egd-rail-search-result'))
          .map(row => ({
            type: row.dataset.type || '',
            title: row.querySelector('.egd-rail-search-title')?.textContent?.trim() || '',
          }))
        return { clearedValue, rows }
      })
      assert.equal(secondQueryRes.clearedValue, '', '[지우기] button must clear the query text')
      assert.ok(
        secondQueryRes.rows.some(r => r.type === 'card' && r.title.includes('보안 격리 호스트 비교표')),
        `2nd Korean query "보안 격리" must surface Widget 2 (got: ${JSON.stringify(secondQueryRes.rows)})`,
      )

      // 4e. Negative control: Korean IME composing Escape MUST NOT close ⌘K palette!
      //     Then positive: Real Escape closes ⌘K cleanly WITHOUT resetting active VPC host (`vpc:ux-cmdk`)
      //     and WITHOUT mutating any widget geometry!
      const escResult = await firefox.callChrome(async (vpcId) => {
        const input = document.querySelector('.egd-rail-search-input')
        const imeEsc = new KeyboardEvent('keydown', {
          key: 'Escape',
          isComposing: true,
          keyCode: 229,
          bubbles: true,
          cancelable: true,
        })
        ;(input || window).dispatchEvent(imeEsc)
        await new Promise(r => requestAnimationFrame(r))
        const stillOpenAfterIme = window.__egdesk.state.railSearch?.open === true
          && Boolean(document.getElementById('egd-rail-search-results'))

        const realEsc = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        })
        ;(input || window).dispatchEvent(realEsc)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const vpcBtn = document.querySelector(`#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="${CSS.escape(vpcId)}"]`)
        const readGeom = (id) => {
          const el = document.getElementById(id)
          return {
            x: Math.round(parseFloat(el.style.left) || 0),
            y: Math.round(parseFloat(el.style.top) || 0),
            width: Math.round(parseFloat(el.style.width) || el.offsetWidth || 0),
            height: Math.round(parseFloat(el.style.height) || el.offsetHeight || 0),
          }
        }
        return {
          stillOpenAfterIme,
          realEscPrevented: realEsc.defaultPrevented,
          railSearchOpenAfterEsc: window.__egdesk.state.railSearch?.open === true,
          panelExistsAfterEsc: Boolean(document.getElementById('egd-rail-search-results')),
          rootOpenAttrAfterEsc: document.documentElement.getAttribute('data-egd-rail-search-open'),
          activeHostAfterEsc: window.__egdesk.state.vpcHost.getActiveHost(),
          datasetHostAfterEsc: document.documentElement.dataset.egdVpcHost ?? null,
          vpcPressedAfterEsc: vpcBtn?.getAttribute('aria-pressed') ?? null,
          afterGeoms: {
            w1: readGeom('w34-t4-vpc-widget-1'),
            w2: readGeom('w34-t4-vpc-widget-2'),
          },
        }
      }, VPC_ID)

      assert.equal(escResult.stillOpenAfterIme, true, 'Korean IME composing Escape MUST NOT dismiss ⌘K palette')
      assert.equal(escResult.realEscPrevented, true, 'Real Escape MUST be consumed to dismiss ⌘K palette')
      assert.equal(escResult.railSearchOpenAfterEsc, false, 'state.railSearch.open must be false after Escape')
      assert.equal(escResult.panelExistsAfterEsc, false, '#egd-rail-search-results must be removed after Escape')
      assert.equal(escResult.rootOpenAttrAfterEsc, null)
      assert.equal(escResult.activeHostAfterEsc, VPC_ID, `Escape MUST NOT reset active VPC host (expected ${VPC_ID}, got ${escResult.activeHostAfterEsc})`)
      assert.notEqual(escResult.activeHostAfterEsc, OWNER_HOST_ID)
      assert.equal(escResult.datasetHostAfterEsc, VPC_ID)
      assert.equal(escResult.vpcPressedAfterEsc, 'true', 'VPC pill aria-pressed must remain "true" after ⌘K Escape')
      assert.deepEqual(escResult.afterGeoms, vpcActivated.beforeGeoms, '⌘K open/search/Escape MUST NOT mutate any widget geometry')

      t.diagnostic(`Test 4 passed: ⌘K opened over active ${VPC_ID}, Korean search surfaced "${QUERY_TITLE}", Escape closed cleanly preserving VPC & geometry, PNG=${shot.path} (${shot.width}x${shot.height}, ${shot.bytes}B)`)
    } finally {
      const { uncaught } = await stack.cleanup()
      assert.deepEqual(uncaught, [], `Test 4 must have 0 uncaught Firefox errors: ${JSON.stringify(uncaught)}`)
    }
  },
)
