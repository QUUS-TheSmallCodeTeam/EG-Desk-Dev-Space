/**
 * egdesk-live-wave67b-pure-zoom-audit-v2-routing-and-perf-e2e.test.mjs
 *
 * Wave 67B — TRUE REAL 2-PROCESS HEADLESS GECKO FIREFOX + REAL ISOLATED BRIDGE E2E
 * CERTIFICATION FOR PART III PURE ZOOM, ACTION LAYERS, STORYLINE ARRANGE,
 * 4 UPGRADED WIDGETS, OBSTACLE-AVOIDING CONNECTORS, MIXED-BOARD AUDIT V2 & PERF:
 *   Real Headless Firefox (`browser.xhtml`, full overlay `eg-desk-surface.uc.js`
 *   + `eg-desk-surface.uc.css` + `overlay/resources/*.sys.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_DESK_TOOLS=1`, `EGDESK_VPC=1`)
 *
 * End-to-End Real-Firefox Scenarios:
 *   1. Figma-Style Pure Zoom (A1) & Action-Only Higher-Layer Explanation (`layerDescription`, A2)
 *      in Real Headless Gecko (`1600x960` Light):
 *      - Create 3 cards (1 memo + 2 visual widgets) grouped inside an Entity Frame with
 *        `label: '리소스 브로커 계층'` and distinct higher-layer `layerDescription`.
 *      - Zoom across `0.30x -> 0.45x -> 1.0x -> 1.35x`:
 *        * Entity Frame NEVER auto-folds (`data-collapsed === 'false'`, `isMacroFolded === false`,
 *          `macroStackEl.hidden === true`, all 3 member cards visible).
 *        * All 3 cards stay `data-egd-semantic-level === 'detail'` even at `0.30x`.
 *        * 0 visible `.egd-semantic-proxy` overlays, 0 `.egd-semantic-cluster` dots,
 *          and zero `inert` / `aria-hidden="true"` set on card interactive/body children.
 *      - Click `접기` (`.egd-entity-frame-collapse-btn`):
 *        * `data-collapsed === 'true'`, `data-has-layer-desc === 'true'`,
 *          `.egd-entity-frame-summary` shows `layerDescription`,
 *          `.egd-entity-frame-macro-stack` stays `hidden === true`,
 *          `.egd-entity-frame-expand-hint` visible, all 3 lower-layer cards hidden.
 *      - Zoom `0.30x -> 1.0x -> 1.50x` while folded -> zooming in NEVER auto-expands.
 *      - Click collapsed frame body (non-drag click) -> expands (`data-collapsed === 'false'`,
 *        all 3 cards visible again).
 *      - Escape inside focused `<textarea>` does NOT collapse expanded frame.
 *      - Blur `<textarea>` + real `Escape` keydown on canvas/window -> folds cleanly back
 *        to higher abstraction layer (`data-collapsed === 'true'`).
 *
 *   2. Editorial Storyline `desk_arrange` (`hero-grid` & `swimlane`), 4 Upgraded Part III Widgets,
 *      Obstacle-Avoiding Connectors & Mixed-Board Per-Element Visual Audit v2
 *      (`1600x960` Light + `1280x800` Dark):
 *      - Render realistic mixed EG-Desk Dev Space board:
 *        * `compare:side-by-side` with 3 columns (`data-cols="3"`)
 *        * `chart:kpi` with distinct `delta` + `caption` fields + `tabular-nums`
 *        * `chart:bar` with diverging negative + positive values (`.egd-widget-bar-zero-line`
 *          + `[data-bar-sign="negative"]`)
 *        * `approval` with `rejectMode: true`, `.egd-widget-approval-reason` input,
 *          and `sourceCardId` jump link
 *        * Real Korean memo cards + obstacle memo card directly between 2 connected cards
 *      - Verify `POST /v1/desk/arrange` `mode: 'storyline'` with `dryRun: true` (`template: 'swimlane'`)
 *        and live `template: 'hero-grid'`, asserting `0px²` overlaps & `>= 48px` connector aisles.
 *      - Add connectors via `POST /v1/desk/connect`: hub fan-out to 3 targets + obstacle-avoiding
 *        detour connector around obstacle card -> assert rounded-orthogonal detour (`0` interior
 *        intersection with obstacle card) and strictly monotonic distinct fan-out anchors.
 *      - Capture `w67b-01-pure-zoom-action-layers-and-editorial-board-light.png` (`1600x960` Light).
 *      - Inject mixed-board defects into non-widget memo card (`"테스트 내용"` in `<textarea>` +
 *        low-contrast text element) -> run `POST /v1/desk/visual-audit` (without `cardId`) ->
 *        assert placeholder & low-contrast defects caught on non-widget memo -> fix copy & contrast
 *        -> re-audit -> assert 0 placeholder & 0 low-contrast defects on that memo card.
 *      - Switch to `1280x800` Dark Mode -> verify all 4 upgraded widgets + routed connectors render
 *        cleanly with 0 horizontal card overflow -> capture
 *        `w67b-02-upgraded-widgets-and-routed-connectors-dark.png` (`1280x800` Dark).
 *
 *   3. 20-Card Dense Always-On Hotpath Perf Smoke:
 *      - Mount 20 lightweight cards + Entity Frame -> run 20 smooth pan ticks + 10 zoom ticks
 *        (`1.0 -> 0.4 -> 1.0`) + Entity Frame drag ticks -> assert 0 Gecko uncaught/console errors,
 *        0 `outline`/`marker` proxies spawned across all 20 cards at `0.4x`, bounded tick latency,
 *        and 0 leaked TMPDIR entries on teardown.
 *
 * Strict Isolation Guardrails:
 *   - NEVER touches live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or `~/Library/Application Support/eg-desk/`.
 *   - Dynamic free loopback ports only; private `0700` temp dirs under `TMPDIR`.
 *   - Guaranteed teardown of all child processes & temp dirs verified in `t.after` / `finally`.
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave67b-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave67b-') {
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

function percentile(values, p) {
  if (!Array.isArray(values) || !values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))
  return Math.round(sorted[idx] * 100) / 100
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave67b-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave67b-claude'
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
  win.__w67bUncaughtErrors = [];
  win.__w67bConsoleScriptErrors = [];
  win.addEventListener('error', (ev) => {
    try {
      win.__w67bUncaughtErrors.push({
        type: 'error',
        message: String(ev?.message || ev?.error || 'unknown'),
        filename: String(ev?.filename || ''),
        lineno: Number(ev?.lineno || 0),
      });
    } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try {
      win.__w67bUncaughtErrors.push({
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
          win.__w67bConsoleScriptErrors.push({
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
    'fs.sys.mjs': '// isolated wave67b test loader stub\n',
    'module_loader.mjs': '// isolated wave67b test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave67b test loader stub\n',
    'utils.sys.mjs': '// isolated wave67b test loader stub\n',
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

async function launchRealOverlayFirefox({ profile, childTmpDir, width = 1600, height = 960, timeoutMs = 45000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 67B E2E')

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
    await close()
    throw err
  }
}

// ============================================================================
// 3. Wave 67B Real Headless Firefox + Real Isolated Bridge Part III E2E
// ============================================================================

test(
  'Wave 67B: Real Headless Gecko Firefox + Isolated Bridge — Pure Figma Zoom & Action-Only Layer Explanation (A1/A2), Editorial Storyline desk_arrange (hero-grid & swimlane), 4 Upgraded Widgets, Obstacle-Avoiding Connectors & Mixed-Board Visual Audit v2 (1600x960 Light + 1280x800 Dark) + 20-Card Hotpath Perf Smoke',
  { timeout: 240000 },
  async (t) => {
    const tmpBase = resolvePrivateTmpBase()
    const tmpEntriesBefore = new Set(fs.readdirSync(tmpBase))

    const tempRoot = createPrivateTmpDir('wave67b-')
    const dataDir = path.join(tempRoot, 'bridge-data')
    const childTmpDir = path.join(tempRoot, 'child-tmp')
    fs.mkdirSync(dataDir, { mode: 0o700 })
    fs.mkdirSync(childTmpDir, { mode: 0o700 })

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

      removeDirIfOwned(profile, ['egdesk-chat-test-', 'egdesk-chat-qa-', 'egdesk-qa-profile-'])
      removeDirIfOwned(tempRoot, ['wave67b-'])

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
        name => !tmpEntriesBefore.has(name) && (ownedNames.has(name) || name.startsWith('wave67b-')),
      )
      assert.deepEqual(
        leakedTmpEntries,
        [],
        `Teardown must leave 0 leaked Wave 67B entries in TMPDIR (${tmpBase}), found: ${JSON.stringify(leakedTmpEntries)}`,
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
      prepareOntologyProfileBinding({ profilePath: profile, dataDir })

      bridge = await spawnIsolatedBridge({
        dataDir,
        bridgePort,
        appServerPort,
        firefoxProfile: profile,
        childTmpDir,
      })
      assert.equal(bridge.health?.ok, true, 'Isolated Bridge must report ok: true')
      assert.equal(bridge.health?.deskTools, true, 'Isolated Bridge must boot with EGDESK_DESK_TOOLS=1')

      firefox = await launchRealOverlayFirefox({
        profile,
        childTmpDir,
        width: 1600,
        height: 960,
      })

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
            docUri: document.documentURI,
            designVirtualOn: document.documentElement.classList.contains('egd-design-virtual'),
            bridgePortPref: (() => {
              try { return Services.prefs.getIntPref('egdesk.bridge.port', 0) } catch { return 0 }
            })(),
            hasDeskTools: Boolean(egd.state?.deskTools?.execute && egd.state?.deskTools?.inspect),
            hasEntityFrames: Boolean(egd.state?.entityFrames?.listFrames && egd.state?.entityFrames?.toggleCollapse),
            hasConnectors: Boolean(egd.state?.canvasConnectors?.syncAll && egd.state?.canvasConnectors?.list),
            pureZoom: egd.state?.pureZoom,
          }
        })
      }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox full overlay boot + live SSE ready' })

      assert.equal(bootState.docUri, 'chrome://browser/content/browser.xhtml')
      assert.equal(bootState.designVirtualOn, true, 'egdesk.design.virtual must be active')
      assert.equal(bootState.bridgePortPref, bridgePort, 'Firefox bridge port pref must match isolated Bridge')
      assert.equal(bootState.hasDeskTools, true, 'state.deskTools must be mounted')
      assert.equal(bootState.hasEntityFrames, true, 'state.entityFrames must be mounted')
      assert.equal(bootState.hasConnectors, true, 'state.canvasConnectors must be mounted')
      assert.equal(bootState.pureZoom, true, 'state.pureZoom must default to true (Figma-style pure zoom)')

      // Enter Desk cleanly in Light Mode & clear starter browser cards
      await firefox.callChrome(async () => {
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
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      await waitUntil(async () => {
        const st = await firefox.callChrome(() => window.__egdesk.deskSession.storeStatus())
        return st?.ready === true ? st : null
      }, { timeoutMs: 15000, intervalMs: 100, label: 'Desk session store handshake' })

      // ======================================================================
      // SCENARIO 1 — Figma-Style Pure Zoom (A1) & Action-Only Higher-Layer
      //              Explanation (`layerDescription`, A2) (`1600x960` Light)
      // ======================================================================

      const S1_FRAME_ID = 'w67b-frame-broker'
      const S1_FRAME_LABEL = '리소스 브로커 계층'
      const S1_LAYER_DESC = '로컬 자원과 가상 PC 에이전트 사이의 권한·살균 경계를 제어하는 상위 구조 계층'
      const S1_MEMO_ID = 'w67b-s1-memo'
      const S1_KPI_ID = 'w67b-s1-kpi'
      const S1_BAR_ID = 'w67b-s1-bar'
      const S1_CARD_IDS = [S1_MEMO_ID, S1_KPI_ID, S1_BAR_ID]

      const rS1Memo = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'memo',
        id: S1_MEMO_ID,
        text: '브로커 경계 체크리스트: 파일 경로 정규화, 개인정보 마스킹, 보드 범위 검증 통과',
        geometry: { x: 76, y: 120, width: 268, height: 170 },
        autoAvoidOverlap: false,
      })
      assert.equal(rS1Memo.status, 200, `annotate S1 memo failed: ${rS1Memo.text}`)
      assert.equal(rS1Memo.json?.ok, true)

      const rS1Kpi = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: S1_KPI_ID,
        spec: {
          widgetType: 'chart',
          variant: 'kpi',
          title: '브로커 중계 지표',
          items: [
            { label: '평균 중계 지연', value: '18ms', delta: '-4ms', caption: '전주 대비 단축', tone: 'good' },
            { label: '비인가 차단율', value: '100%', delta: '누출 0건', caption: '엄격 리스 적용', tone: 'good' },
          ],
        },
        geometry: { x: 392, y: 120, width: 320, height: 176 },
        autoAvoidOverlap: false,
      })
      assert.equal(rS1Kpi.status, 200, `annotate S1 KPI failed: ${rS1Kpi.text}`)
      assert.equal(rS1Kpi.json?.ok, true)

      const rS1Bar = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: S1_BAR_ID,
        spec: {
          widgetType: 'chart',
          variant: 'bar',
          title: '계층별 정책 검증률',
          unit: '%',
          max: 100,
          items: [
            { label: '경로 정규화', value: 100, valueText: '100%', tone: 'good' },
            { label: 'PII 살균', value: 98, valueText: '98%', tone: 'primary' },
          ],
        },
        geometry: { x: 760, y: 120, width: 300, height: 176 },
        autoAvoidOverlap: false,
      })
      assert.equal(rS1Bar.status, 200, `annotate S1 bar failed: ${rS1Bar.text}`)
      assert.equal(rS1Bar.json?.ok, true)

      const rS1Frame = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
        frames: [
          {
            action: 'create',
            frameId: S1_FRAME_ID,
            label: S1_FRAME_LABEL,
            layerDescription: S1_LAYER_DESC,
            cardIds: S1_CARD_IDS,
          },
        ],
      })
      assert.equal(rS1Frame.status, 200, `create S1 Entity Frame failed: ${rS1Frame.text}`)
      assert.equal(rS1Frame.json?.ok, true)

      // Verify GET /v1/desk/inspect reports frame label + layerDescription cleanly
      const inspectS1 = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/desk/inspect')
      assert.equal(inspectS1.status, 200, `GET /v1/desk/inspect failed: ${inspectS1.text}`)
      const inspectedBrokerFrame = (inspectS1.json?.frames || []).find(f => f.id === S1_FRAME_ID)
      assert.ok(inspectedBrokerFrame, 'GET /v1/desk/inspect must list w67b-frame-broker')
      assert.equal(inspectedBrokerFrame.label, S1_FRAME_LABEL)
      assert.equal(inspectedBrokerFrame.layerDescription, S1_LAYER_DESC)
      assert.equal(inspectedBrokerFrame.collapsed, false)

      // Helper to inspect pure-zoom & Entity Frame invariants at any zoom
      const inspectPureZoomAndFrame = async (targetZoom) => {
        return firefox.callChrome(async (zoomVal, frameId, cardIds) => {
          window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: zoomVal }, { immediate: true })
          try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
          try { window.__egdesk.state.refreshSemanticProjections?.() } catch {}
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))

          const frameEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"]`)
          const macroStackEl = frameEl?.querySelector('.egd-entity-frame-macro-stack') || null
          const summaryEl = frameEl?.querySelector('.egd-entity-frame-summary') || null
          const expandHintEl = frameEl?.querySelector('.egd-entity-frame-expand-hint') || null
          const collapseBtn = frameEl?.querySelector('.egd-entity-frame-collapse-btn') || null

          const visibleProxies = Array.from(document.querySelectorAll('.egd-semantic-proxy')).filter(el => {
            if (el.hidden) return false
            const cs = getComputedStyle(el)
            return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0
          })
          const clusters = Array.from(document.querySelectorAll('.egd-semantic-cluster'))

          const cards = cardIds.map(id => {
            const el = document.getElementById(id)
            const directChildren = el ? Array.from(el.children) : []
            const semanticInertChildren = directChildren.filter(ch => (
              !ch.hidden
              && !ch.classList.contains('egd-semantic-proxy')
              && !ch.classList.contains('egd-resize-hit')
              && !ch.classList.contains('egd-memo-tether')
              && (ch.hasAttribute('inert') || ch.inert === true || ch.getAttribute('aria-hidden') === 'true')
            )).map(ch => ({
              tag: ch.tagName,
              cls: ch.className,
              hidden: Boolean(ch.hidden),
              inert: Boolean(ch.inert || ch.hasAttribute('inert')),
              ariaHidden: ch.getAttribute('aria-hidden'),
            }))
            const interactiveInert = el
              ? Array.from(el.querySelectorAll('textarea, input, button, .egd-card-body, .egd-memo-card-body, .egd-widget-card-body'))
                  .filter(node => node.hasAttribute('inert') || node.inert === true || node.getAttribute('aria-hidden') === 'true')
              : []
            return {
              id,
              exists: Boolean(el),
              hidden: Boolean(el?.hidden),
              entityFrameHidden: el?.dataset?.egdEntityFrameHidden || null,
              semanticLevel: el?.getAttribute?.('data-egd-semantic-level') || null,
              inertDirectChildren: semanticInertChildren,
              inertInteractiveCount: interactiveInert.length,
            }
          })

          return {
            actualZoom: Number(window.__egdesk.state.zoom),
            frameExists: Boolean(frameEl),
            dataCollapsed: frameEl?.getAttribute('data-collapsed') || null,
            dataHasLayerDesc: frameEl?.getAttribute('data-has-layer-desc') || null,
            isMacroFolded: Boolean(window.__egdesk.state.entityFrames?.isMacroFolded?.(frameId)),
            macroStackHidden: macroStackEl ? macroStackEl.hidden : null,
            summaryText: (summaryEl?.textContent || '').trim(),
            summaryHidden: summaryEl ? summaryEl.hidden : null,
            expandHintHidden: expandHintEl ? expandHintEl.hidden : null,
            expandHintText: (expandHintEl?.textContent || '').trim(),
            collapseBtnText: (collapseBtn?.textContent || '').trim(),
            visibleProxyCount: visibleProxies.length,
            clusterCount: clusters.length,
            cards,
          }
        }, targetZoom, S1_FRAME_ID, S1_CARD_IDS)
      }

      // Sweep zoom across 0.30x -> 0.45x -> 1.0x -> 1.35x: NEVER auto-folds, ALWAYS detail, 0 proxies/clusters/inert!
      for (const z of [0.30, 0.45, 1.0, 1.35]) {
        const snap = await inspectPureZoomAndFrame(z)
        assert.ok(Math.abs(snap.actualZoom - z) < 0.02, `Camera zoom should settle to ${z} (got ${snap.actualZoom})`)
        assert.equal(snap.frameExists, true, `Entity Frame must exist at zoom ${z}`)
        assert.equal(snap.dataCollapsed, 'false', `Entity Frame must NEVER auto-fold at zoom ${z}`)
        assert.equal(snap.isMacroFolded, false, `isMacroFolded must remain false at zoom ${z}`)
        assert.equal(snap.macroStackHidden, true, `macroStackEl must stay hidden at zoom ${z}`)
        assert.equal(snap.visibleProxyCount, 0, `0 visible .egd-semantic-proxy overlays allowed at zoom ${z}`)
        assert.equal(snap.clusterCount, 0, `0 .egd-semantic-cluster dots allowed at zoom ${z}`)
        for (const c of snap.cards) {
          assert.equal(c.exists, true, `Member card ${c.id} must exist at zoom ${z}`)
          assert.equal(c.hidden, false, `Member card ${c.id} must remain visible (hidden !== true) at zoom ${z}`)
          assert.equal(c.semanticLevel, 'detail', `Card ${c.id} MUST remain data-egd-semantic-level="detail" at zoom ${z} (got ${c.semanticLevel})`)
          assert.deepEqual(c.inertDirectChildren, [], `Card ${c.id} must have 0 inert/aria-hidden visible direct children at zoom ${z}`)
          assert.equal(c.inertInteractiveCount, 0, `Card ${c.id} must have 0 inert/aria-hidden interactive/body children at zoom ${z}`)
        }
      }

      // Reset zoom to 1.0x and explicitly click `접기` (.egd-entity-frame-collapse-btn)
      await firefox.callChrome(async (frameId) => {
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1.0 }, { immediate: true })
        await new Promise(r => requestAnimationFrame(r))
        const btn = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"] .egd-entity-frame-collapse-btn`)
        if (!btn) throw new Error('Missing .egd-entity-frame-collapse-btn')
        if ((btn.textContent || '').trim() !== '접기') {
          throw new Error(`Expected collapse button text "접기", got "${btn.textContent}"`)
        }
        btn.click()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, S1_FRAME_ID)

      const foldedSnap = await inspectPureZoomAndFrame(1.0)
      assert.equal(foldedSnap.dataCollapsed, 'true', 'Explicit 접기 click must set data-collapsed="true"')
      assert.equal(foldedSnap.dataHasLayerDesc, 'true', 'Folded frame with layerDescription must set data-has-layer-desc="true"')
      assert.equal(foldedSnap.summaryHidden, false, '.egd-entity-frame-summary must be visible when folded')
      assert.equal(foldedSnap.summaryText, S1_LAYER_DESC, '.egd-entity-frame-summary must render exact higher-layer layerDescription')
      assert.equal(foldedSnap.macroStackHidden, true, '.egd-entity-frame-macro-stack must stay hidden (zero redundant child preview list)')
      assert.equal(foldedSnap.expandHintHidden, false, '.egd-entity-frame-expand-hint must be visible when folded')
      assert.equal(foldedSnap.collapseBtnText, '펼치기', 'Folded collapse button label must flip to 펼치기')
      for (const c of foldedSnap.cards) {
        assert.equal(c.hidden, true, `Lower-layer card ${c.id} must be hidden while frame is folded`)
      }

      // Zoom 0.30x -> 1.0x -> 1.50x while folded -> zooming in MUST NOT auto-expand!
      for (const z of [0.30, 1.0, 1.50]) {
        const stillFolded = await inspectPureZoomAndFrame(z)
        assert.equal(stillFolded.dataCollapsed, 'true', `Zooming to ${z}x MUST NOT auto-expand a folded frame`)
        assert.equal(stillFolded.summaryText, S1_LAYER_DESC, `layerDescription must stay intact at ${z}x`)
        for (const c of stillFolded.cards) {
          assert.equal(c.hidden, true, `Lower-layer card ${c.id} must stay hidden while zoomed to ${z}x`)
        }
      }

      // Explicitly click on collapsed frame body (non-drag click on .egd-entity-frame-summary) -> expands!
      await firefox.callChrome(async (frameId) => {
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1.0 }, { immediate: true })
        await new Promise(r => requestAnimationFrame(r))
        const frameEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"]`)
        const summaryEl = frameEl?.querySelector('.egd-entity-frame-summary')
        if (!frameEl || !summaryEl) throw new Error('Missing collapsed frame root or summaryEl for non-drag click expand')
        delete frameEl.dataset.egdJustDragged
        summaryEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, S1_FRAME_ID)

      const expandedSnap = await inspectPureZoomAndFrame(1.0)
      assert.equal(expandedSnap.dataCollapsed, 'false', 'Clicking collapsed frame body must expand it')
      for (const c of expandedSnap.cards) {
        assert.equal(c.hidden, false, `Lower-layer card ${c.id} must be visible again after body click expand`)
      }

      // Escape inside focused <textarea> MUST NOT collapse expanded frame!
      const escInTextarea = await firefox.callChrome(async (frameId, memoId) => {
        const memoCard = document.getElementById(memoId)
        const ta = memoCard?.querySelector('textarea')
        if (!ta) throw new Error(`Missing <textarea> inside memo card ${memoId}`)
        ta.focus()
        const ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
        ta.dispatchEvent(ev)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const frameEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"]`)
        return {
          activeTag: document.activeElement?.tagName?.toLowerCase() || null,
          dataCollapsed: frameEl?.getAttribute('data-collapsed') || null,
          expandedStack: [...(window.__egdesk.state.expandedByActionFrameIds || [])],
        }
      }, S1_FRAME_ID, S1_MEMO_ID)

      assert.equal(escInTextarea.activeTag, 'textarea', '<textarea> must hold focus during guarded Escape test')
      assert.equal(escInTextarea.dataCollapsed, 'false', 'Escape inside focused <textarea> MUST NOT collapse expanded frame')
      assert.ok(escInTextarea.expandedStack.includes(S1_FRAME_ID), 'Expanded-by-action frame must remain tracked in expandedByActionFrameIds')

      // Blur <textarea> and dispatch real Escape keydown on canvas/window -> folds cleanly back!
      const escOnCanvas = await firefox.callChrome(async (frameId, memoId) => {
        const ta = document.getElementById(memoId)?.querySelector('textarea')
        ta?.blur?.()
        const viewport = document.getElementById('egd-canvas-viewport') || document.body
        viewport?.focus?.({ preventScroll: true })
        const ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
        viewport.dispatchEvent(ev)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const frameEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"]`)
        return {
          defaultPrevented: ev.defaultPrevented,
          dataCollapsed: frameEl?.getAttribute('data-collapsed') || null,
          dataHasLayerDesc: frameEl?.getAttribute('data-has-layer-desc') || null,
          expandedStack: [...(window.__egdesk.state.expandedByActionFrameIds || [])],
        }
      }, S1_FRAME_ID, S1_MEMO_ID)

      assert.equal(escOnCanvas.dataCollapsed, 'true', 'Escape on canvas/window after blur MUST fold expanded-by-action frame back')
      assert.equal(escOnCanvas.dataHasLayerDesc, 'true', 'Re-folded frame must restore data-has-layer-desc="true"')
      assert.equal(escOnCanvas.expandedStack.includes(S1_FRAME_ID), false, 'Re-folded frame must be popped from expandedByActionFrameIds')

      // ======================================================================
      // SCENARIO 2 — Editorial Storyline desk_arrange (hero-grid & swimlane),
      //              4 Upgraded Part III Widgets, Obstacle-Avoiding Connectors
      //              & Mixed-Board Per-Element Visual Audit v2
      //              (`1600x960` Light + `1280x800` Dark)
      // ======================================================================

      const W_COMPARE_ID = 'w67b-wgt-compare'
      const W_KPI_ID = 'w67b-wgt-kpi'
      const W_OBSTACLE_ID = 'w67b-memo-obstacle'
      const W_BAR_ID = 'w67b-wgt-bar'
      const W_APPROVAL_ID = 'w67b-wgt-approval'
      const W_EVIDENCE_ID = 'w67b-memo-evidence'
      const S2_STORY_IDS = [W_COMPARE_ID, W_KPI_ID, W_OBSTACLE_ID, W_BAR_ID, W_APPROVAL_ID, W_EVIDENCE_ID]

      const CLEAN_EVIDENCE_COPY = '브로커 격리 검증 근거: 혼합 보드 시각 감사 v2 통과, 리스 범위 내 피드턴 살균 확인 완료'
      const OBSTACLE_COPY = '장애물 회피 검증 메모: 두 연결 카드 사이 중앙에 배치되어 커넥터가 최소 24px 여백으로 우회하는지 확인'

      // 2a. Mount all 4 upgraded Part III widgets + 2 real Korean memo cards via POST /v1/desk/annotate
      const rCompare = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: W_COMPARE_ID,
        spec: {
          widgetType: 'compare',
          variant: 'side-by-side',
          title: 'EG-Desk Dev Space 3계층 격리 아키텍처 비교',
          subtitle: '오너 데스크 · 리소스 브로커 · 가상 PC 에이전트 경계',
          left: {
            heading: '오너 데스크 (Host)',
            points: ['보드·온톨로지 최종 쓰기 권한', '시각 감사 v2 및 스토리라인 배치', '가상 PC 제안 큐 직접 승인·반려'],
          },
          center: {
            heading: '리소스 브로커 (Broker)',
            points: ['최소 권한 리스·경로 정규화', 'UUID 보존 + 한국어 PII 살균', '감사 영수증 JSONL 불변 기록'],
          },
          right: {
            heading: '가상 PC 에이전트 (VPC)',
            points: ['격리 SQLite 대화 저장소 운영', '후보 사실 제안 큐만 제출 가능', '오너 DB 0B 무오염 격리 보장'],
          },
        },
        geometry: { x: 420, y: 108, width: 1080, height: 220 },
        autoAvoidOverlap: false,
      })
      assert.equal(rCompare.status, 200, `annotate 3-col compare failed: ${rCompare.text}`)
      assert.equal(rCompare.json?.ok, true)

      const rKpi = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: W_KPI_ID,
        spec: {
          widgetType: 'chart',
          variant: 'kpi',
          title: 'Part III 런타임 핵심 지표',
          items: [
            { label: '핫패스 프레임 지연', value: '3.2ms', delta: '-68%', caption: '이전 배치 대비 단축', tone: 'good' },
            { label: '혼합 감사 커버리지', value: '100%', delta: '+42%p', caption: '비위젯 카드 전면 포함', tone: 'good' },
            { label: '커넥터 우회 충돌', value: '0px²', delta: '관통 0건', caption: '장애물 24px 이상 이격', tone: 'primary' },
            { label: '오너 DB 오염량', value: '0 B', delta: '무변조', caption: '가상 PC 피드턴 완전 격리', tone: 'good' },
          ],
        },
        geometry: { x: 420, y: 400, width: 356, height: 248 },
        autoAvoidOverlap: false,
      })
      assert.equal(rKpi.status, 200, `annotate KPI failed: ${rKpi.text}`)
      assert.equal(rKpi.json?.ok, true)

      const rObstacle = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'memo',
        id: W_OBSTACLE_ID,
        text: OBSTACLE_COPY,
        geometry: { x: 828, y: 400, width: 296, height: 210 },
        autoAvoidOverlap: false,
      })
      assert.equal(rObstacle.status, 200, `annotate obstacle memo failed: ${rObstacle.text}`)
      assert.equal(rObstacle.json?.ok, true)

      const rBar = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: W_BAR_ID,
        spec: {
          widgetType: 'chart',
          variant: 'bar',
          title: '릴리스 전후 증감 (양·음 분기)',
          unit: '%',
          items: [
            { label: '강제 리플로우', value: -82, valueText: '-82%', tone: 'bad' },
            { label: '겹침 면적 감소', value: -64, valueText: '-64%', tone: 'warn' },
            { label: '결함 탐지 정확도', value: 94, valueText: '+94%', tone: 'good' },
            { label: '커넥터 가독성', value: 78, valueText: '+78%', tone: 'primary' },
          ],
        },
        geometry: { x: 1176, y: 400, width: 356, height: 248 },
        autoAvoidOverlap: false,
      })
      assert.equal(rBar.status, 200, `annotate diverging bar failed: ${rBar.text}`)
      assert.equal(rBar.json?.ok, true)

      const rEvidence = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'memo',
        id: W_EVIDENCE_ID,
        text: CLEAN_EVIDENCE_COPY,
        geometry: { x: 828, y: 720, width: 310, height: 200 },
        autoAvoidOverlap: false,
      })
      assert.equal(rEvidence.status, 200, `annotate evidence memo failed: ${rEvidence.text}`)
      assert.equal(rEvidence.json?.ok, true)

      const rApproval = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: W_APPROVAL_ID,
        spec: {
          widgetType: 'approval',
          actionType: 'shared-write',
          title: '게이트웨이 정책 반영 승인',
          headline: 'Part III 브로커 정책 프로덕션 반영',
          targetLabel: 'EG-Desk Dev Space · 게이트웨이 v3',
          previewLines: [
            '혼합 보드 시각 감사 v2 및 4종 위젯 검증 완료',
            '장애물 우회 커넥터 0px² 교차 확인',
          ],
          rejectMode: true,
          sourceCardId: W_EVIDENCE_ID,
        },
        geometry: { x: 420, y: 720, width: 420, height: 276 },
        autoAvoidOverlap: false,
      })
      assert.equal(rApproval.status, 200, `annotate approval widget failed: ${rApproval.text}`)
      assert.equal(rApproval.json?.ok, true)

      // 2b. Verify all 4 upgraded Part III widgets rendered with their exact Part III DOM contracts
      const widgetDomCheckLight = await firefox.callChrome((ids) => {
        const cmp = document.getElementById(ids.compare)
        const cmpGrid = cmp?.querySelector('.egd-widget-compare-grid')
        const cmpCols = cmpGrid ? cmpGrid.querySelectorAll('.egd-widget-compare-col').length : 0

        const kpi = document.getElementById(ids.kpi)
        const kpiTiles = kpi ? Array.from(kpi.querySelectorAll('.egd-widget-metric-tile')) : []
        const kpiFirstVal = kpiTiles[0]?.querySelector('.egd-widget-metric-value') || null
        const kpiFirstDelta = kpiTiles[0]?.querySelector('.egd-widget-metric-delta')?.textContent?.trim() || ''
        const kpiFirstCaption = kpiTiles[0]?.querySelector('.egd-widget-metric-caption')?.textContent?.trim() || ''
        const kpiTabular = kpiFirstVal ? getComputedStyle(kpiFirstVal).fontVariantNumeric : ''

        const bar = document.getElementById(ids.bar)
        const barList = bar?.querySelector('.egd-widget-bar-list')
        const barZeroLines = bar ? bar.querySelectorAll('.egd-widget-bar-zero-line').length : 0
        const barNegFills = bar ? bar.querySelectorAll('.egd-widget-bar-fill[data-bar-sign="negative"]').length : 0
        const barPosFills = bar ? bar.querySelectorAll('.egd-widget-bar-fill[data-bar-sign="positive"]').length : 0

        const appr = document.getElementById(ids.approval)
        const apprReasonInput = appr?.querySelector('.egd-widget-approval-reason') || null
        const apprSourceLink = appr?.querySelector('[data-testid="wgt-approval-source-link"]') || null
        const apprCancelBtn = appr?.querySelector('[data-testid="wgt-approval-cancel"]') || null

        return {
          compareDataCols: cmpGrid?.getAttribute('data-cols') || null,
          compareColCount: cmpCols,
          kpiTileCount: kpiTiles.length,
          kpiFirstDelta,
          kpiFirstCaption,
          kpiTabular,
          barDiverging: barList?.getAttribute('data-diverging') || null,
          barZeroLines,
          barNegFills,
          barPosFills,
          hasApprReasonInput: Boolean(apprReasonInput && !apprReasonInput.hidden),
          hasApprSourceLink: Boolean(apprSourceLink && !apprSourceLink.hidden),
          apprCancelText: (apprCancelBtn?.textContent || '').trim(),
        }
      }, { compare: W_COMPARE_ID, kpi: W_KPI_ID, bar: W_BAR_ID, approval: W_APPROVAL_ID })

      assert.equal(widgetDomCheckLight.compareDataCols, '3', 'compare:side-by-side must render data-cols="3"')
      assert.equal(widgetDomCheckLight.compareColCount, 3, 'compare:side-by-side must render 3 columns')
      assert.equal(widgetDomCheckLight.kpiTileCount, 4, 'chart:kpi must render all 4 KPI tiles')
      assert.equal(widgetDomCheckLight.kpiFirstDelta, '-68%', 'chart:kpi must keep delta distinct')
      assert.equal(widgetDomCheckLight.kpiFirstCaption, '이전 배치 대비 단축', 'chart:kpi must render distinct caption')
      assert.ok(widgetDomCheckLight.kpiTabular.includes('tabular-nums'), `KPI value must compute tabular-nums (got "${widgetDomCheckLight.kpiTabular}")`)
      assert.equal(widgetDomCheckLight.barDiverging, 'true', 'Diverging chart:bar must set data-diverging="true"')
      assert.equal(widgetDomCheckLight.barZeroLines, 4, 'Diverging chart:bar must render .egd-widget-bar-zero-line on rows')
      assert.equal(widgetDomCheckLight.barNegFills, 2, 'Diverging chart:bar must render 2 [data-bar-sign="negative"] bars')
      assert.equal(widgetDomCheckLight.barPosFills, 2, 'Diverging chart:bar must render 2 [data-bar-sign="positive"] bars')
      assert.equal(widgetDomCheckLight.hasApprReasonInput, true, 'Approval rejectMode must render .egd-widget-approval-reason input')
      assert.equal(widgetDomCheckLight.hasApprSourceLink, true, 'Approval sourceCardId must render source evidence jump link')
      assert.equal(widgetDomCheckLight.apprCancelText, '반려', 'Approval rejectMode cancel button must read 반려')

      // 2c. Verify POST /v1/desk/arrange `mode: 'storyline'` dryRun (`template: 'swimlane'`)
      const beforeDryRunPos = await firefox.callChrome((ids) => ids.map(id => {
        const el = document.getElementById(id)
        return { id, left: el?.style?.left || '', top: el?.style?.top || '' }
      }), S2_STORY_IDS)

      const swimDryRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
        mode: 'storyline',
        template: 'swimlane',
        cardIds: S2_STORY_IDS,
        anchor: { x: 420, y: 108 },
        gap: 48,
        laneMap: {
          [W_COMPARE_ID]: '구조 비교',
          [W_KPI_ID]: '지표 검증',
          [W_OBSTACLE_ID]: '지표 검증',
          [W_BAR_ID]: '지표 검증',
          [W_APPROVAL_ID]: '승인 게이트',
          [W_EVIDENCE_ID]: '승인 게이트',
        },
        dryRun: true,
      })
      assert.equal(swimDryRes.status, 200, `swimlane dryRun failed: ${swimDryRes.text}`)
      assert.equal(swimDryRes.json?.ok, true)
      assert.equal(swimDryRes.json?.dryRun, true)
      assert.equal(swimDryRes.json?.live, false, 'dryRun must not dispatch a live move mutation')
      assert.equal(swimDryRes.json?.overlapPx2, 0, 'swimlane dryRun must report 0px² overlap')
      assert.equal(swimDryRes.json?.mode, 'storyline')
      assert.equal(swimDryRes.json?.template, 'swimlane')
      assert.equal(swimDryRes.json?.placements?.length, S2_STORY_IDS.length)
      assert.equal(swimDryRes.json?.lanes?.length, 3, 'swimlane dryRun must produce 3 lanes')

      // Assert 0px² overlap and >= 48px connector aisles on swimlane dryRun plan!
      const swimPlacements = swimDryRes.json.placements
      const swimFps = swimPlacements.map(p => ({ id: p.cardId, x: p.x, y: p.y - 32, width: p.width, height: p.height + 32 }))
      for (let i = 0; i < swimFps.length; i += 1) {
        for (let j = i + 1; j < swimFps.length; j += 1) {
          assert.equal(rectOverlapAreaPx2(swimFps[i], swimFps[j]), 0, `swimlane dryRun ${swimFps[i].id} and ${swimFps[j].id} must have 0px² overlap`)
          const padI = { x: swimFps[i].x - 24, y: swimFps[i].y - 24, width: swimFps[i].width + 48, height: swimFps[i].height + 48 }
          assert.equal(rectOverlapAreaPx2(padI, swimFps[j]), 0, `swimlane dryRun ${swimFps[i].id} and ${swimFps[j].id} must maintain >= 48px connector aisle`)
        }
      }
      // Confirm DOM positions untouched by dryRun
      const afterDryRunPos = await firefox.callChrome((ids) => ids.map(id => {
        const el = document.getElementById(id)
        return { id, left: el?.style?.left || '', top: el?.style?.top || '' }
      }), S2_STORY_IDS)
      assert.deepEqual(afterDryRunPos, beforeDryRunPos, 'swimlane dryRun must leave live DOM card coordinates untouched')

      // 2d. Execute live POST /v1/desk/arrange `mode: 'storyline'`, `template: 'hero-grid'` (columns: 3, gap: 52)
      //     Hero = compare (top spanning all 3 columns)
      //     Row 0 = [kpi (col 0), obstacle-memo (col 1 - center blocker!), bar (col 2)]
      //     Row 1 = [approval (col 0), evidence-memo (col 1)]
      const heroLiveRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
        mode: 'storyline',
        template: 'hero-grid',
        cardIds: S2_STORY_IDS,
        anchor: { x: 432, y: 120 },
        columns: 3,
        gap: 56,
      })
      assert.equal(heroLiveRes.status, 200, `hero-grid live arrange failed: ${heroLiveRes.text}`)
      assert.equal(heroLiveRes.json?.ok, true)
      assert.equal(heroLiveRes.json?.mode, 'storyline')
      assert.equal(heroLiveRes.json?.template, 'hero-grid')
      assert.equal(heroLiveRes.json?.placements?.length, S2_STORY_IDS.length)

      // Measure real live DOM world rects after hero-grid arrange -> assert 0px² overlap & >= 48px aisles!
      const heroGeom = await firefox.callChrome(async (ids) => {
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return ids.map(id => {
          const el = document.getElementById(id)
          const x = Number.parseFloat(el?.style?.left) || 0
          const y = Number.parseFloat(el?.style?.top) || 0
          const width = Number.parseFloat(el?.style?.width) || el?.offsetWidth || 0
          const height = Number.parseFloat(el?.style?.height) || el?.offsetHeight || 0
          return { id, x, y, width, height }
        })
      }, S2_STORY_IDS)

      const heroById = new Map(heroGeom.map(g => [g.id, g]))
      const heroFps = heroGeom.map(g => ({ id: g.id, x: g.x, y: g.y - 32, width: g.width, height: g.height + 32 }))
      for (let i = 0; i < heroFps.length; i += 1) {
        for (let j = i + 1; j < heroFps.length; j += 1) {
          assert.equal(rectOverlapAreaPx2(heroFps[i], heroFps[j]), 0, `hero-grid live ${heroFps[i].id} and ${heroFps[j].id} must have 0px² overlap`)
          const padI = { x: heroFps[i].x - 24, y: heroFps[i].y - 24, width: heroFps[i].width + 48, height: heroFps[i].height + 48 }
          assert.equal(rectOverlapAreaPx2(padI, heroFps[j]), 0, `hero-grid live ${heroFps[i].id} and ${heroFps[j].id} must maintain >= 48px aisle`)
        }
      }
      const gCompare = heroById.get(W_COMPARE_ID)
      const gKpi = heroById.get(W_KPI_ID)
      const gObs = heroById.get(W_OBSTACLE_ID)
      const gBar = heroById.get(W_BAR_ID)
      const gAppr = heroById.get(W_APPROVAL_ID)
      assert.ok((gKpi.y - 32) - (gCompare.y + gCompare.height) >= 48, 'hero-to-row0 vertical aisle must be >= 48px')
      assert.ok(gObs.x - (gKpi.x + gKpi.width) >= 48, 'col0-to-col1 horizontal aisle must be >= 48px')
      assert.ok(gBar.x - (gObs.x + gObs.width) >= 48, 'col1-to-col2 horizontal aisle must be >= 48px')
      assert.ok((gAppr.y - 32) - (gKpi.y + gKpi.height) >= 48, 'row0-to-row1 vertical aisle must be >= 48px')
      assert.ok(Math.abs(gKpi.y - gObs.y) <= 8 && Math.abs(gObs.y - gBar.y) <= 8, `Row 0 cards must stay baseline-aligned (got kpi=${gKpi.y}, obs=${gObs.y}, bar=${gBar.y})`)

      // 2e. Add connectors via POST /v1/desk/connect:
      //     (1) Hub fan-out from W_COMPARE_ID (bottom) to 3 row-0 targets in scrambled order (bar, kpi, obstacle)
      //         to prove strictly monotonic peer-X port spreading!
      //     (2) Obstacle-avoiding connector from W_KPI_ID (right) -> W_BAR_ID (left) directly across W_OBSTACLE_ID!
      //     (3) Supporting evidence connector from W_EVIDENCE_ID -> W_APPROVAL_ID!
      const connectorPayloads = [
        {
          id: 'w67b-conn-hub-bar',
          from: { kind: 'card', id: W_COMPARE_ID, side: 'bottom' },
          to: { kind: 'card', id: W_BAR_ID, side: 'top' },
          label: '증감 분석',
          state: 'active',
        },
        {
          id: 'w67b-conn-hub-kpi',
          from: { kind: 'card', id: W_COMPARE_ID, side: 'bottom' },
          to: { kind: 'card', id: W_KPI_ID, side: 'top' },
          label: '핵심 지표',
          state: 'done',
        },
        {
          id: 'w67b-conn-hub-obs',
          from: { kind: 'card', id: W_COMPARE_ID, side: 'bottom' },
          to: { kind: 'card', id: W_OBSTACLE_ID, side: 'top' },
          label: '우회 기준',
          state: 'idle',
        },
        {
          id: 'w67b-conn-detour-kpi-bar',
          from: { kind: 'card', id: W_KPI_ID, side: 'right' },
          to: { kind: 'card', id: W_BAR_ID, side: 'left' },
          label: '우회 교차검증',
          state: 'active',
        },
        {
          id: 'w67b-conn-ev-appr',
          from: { kind: 'card', id: W_EVIDENCE_ID, side: 'left' },
          to: { kind: 'card', id: W_APPROVAL_ID, side: 'right' },
          label: '검증 근거',
          state: 'done',
        },
      ]
      for (const spec of connectorPayloads) {
        const cRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/connect', spec)
        assert.equal(cRes.status, 200, `POST /v1/desk/connect (${spec.id}) failed: ${cRes.text}`)
        assert.equal(cRes.json?.ok, true)
      }

      // Inspect live SVG connectors in real Gecko:
      //  - Hub fan-out start anchors strictly distinct & monotonic along X (kpi < obstacle < bar)
      //  - Detour connector uses rounded-orthogonal detour path (M ... L ... Q ... L ...)
      //    and EVERY sampled SVG point along its real Gecko path clears the interior of W_OBSTACLE_ID!
      const connectorGeometryAudit = await firefox.callChrome(async (ids) => {
        window.__egdesk.state.canvasConnectors?.syncAll?.()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const readStartAnchor = (connId) => {
          const g = document.querySelector(`.egd-desk-connector-group[data-connector-id="${CSS.escape(connId)}"]`)
          const p = g?.querySelector('.egd-desk-connector-path')
          const d = p?.getAttribute('d') || ''
          const m = /^M\s+([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)/.exec(d)
          return {
            id: connId,
            found: Boolean(p),
            d,
            startX: m ? Number(m[1]) : null,
            startY: m ? Number(m[2]) : null,
          }
        }

        const hubKpi = readStartAnchor('w67b-conn-hub-kpi')
        const hubObs = readStartAnchor('w67b-conn-hub-obs')
        const hubBar = readStartAnchor('w67b-conn-hub-bar')

        const detourGroup = document.querySelector('.egd-desk-connector-group[data-connector-id="w67b-conn-detour-kpi-bar"]')
        const detourPath = detourGroup?.querySelector('.egd-desk-connector-path')
        const detourD = detourPath?.getAttribute('d') || ''
        const obsEl = document.getElementById(ids.obstacle)
        const obsRect = {
          x: Number.parseFloat(obsEl?.style?.left) || 0,
          y: Number.parseFloat(obsEl?.style?.top) || 0,
          width: Number.parseFloat(obsEl?.style?.width) || obsEl?.offsetWidth || 0,
          height: Number.parseFloat(obsEl?.style?.height) || obsEl?.offsetHeight || 0,
        }
        const totalLen = typeof detourPath?.getTotalLength === 'function' ? detourPath.getTotalLength() : 0
        const interiorHits = []
        const marginViolations = []
        if (totalLen > 0 && typeof detourPath?.getPointAtLength === 'function') {
          const samples = 64
          for (let i = 1; i < samples; i += 1) {
            const pt = detourPath.getPointAtLength((totalLen * i) / samples)
            const insideInterior = pt.x > obsRect.x + 1 && pt.x < obsRect.x + obsRect.width - 1
              && pt.y > obsRect.y + 1 && pt.y < obsRect.y + obsRect.height - 1
            if (insideInterior) interiorHits.push({ x: Math.round(pt.x), y: Math.round(pt.y) })
            const insidePad = pt.x > obsRect.x - 16 && pt.x < obsRect.x + obsRect.width + 16
              && pt.y > obsRect.y - 16 && pt.y < obsRect.y + obsRect.height + 16
            if (insidePad) marginViolations.push({ x: Math.round(pt.x), y: Math.round(pt.y) })
          }
        }
        const detourPill = document.querySelector('.egd-desk-connector-pill[data-connector-id="w67b-conn-detour-kpi-bar"]')
        const pillX = detourPill ? Number.parseFloat(detourPill.style.left) : null
        const pillY = detourPill ? Number.parseFloat(detourPill.style.top) : null

        return {
          hubKpi,
          hubObs,
          hubBar,
          detourD,
          detourTotalLen: Math.round(totalLen * 10) / 10,
          obsRect,
          interiorHits,
          marginViolations,
          pillX,
          pillY,
        }
      }, { obstacle: W_OBSTACLE_ID })

      // Assert hub fan-out 3 distinct strictly monotonic anchors
      assert.equal(connectorGeometryAudit.hubKpi.found, true)
      assert.equal(connectorGeometryAudit.hubObs.found, true)
      assert.equal(connectorGeometryAudit.hubBar.found, true)
      const fanXs = [
        connectorGeometryAudit.hubKpi.startX,
        connectorGeometryAudit.hubObs.startX,
        connectorGeometryAudit.hubBar.startX,
      ]
      assert.equal(new Set(fanXs).size, 3, `All 3 hub fan-out anchor X coords must be distinct (got ${JSON.stringify(fanXs)})`)
      assert.ok(
        fanXs[0] < fanXs[1] && fanXs[1] < fanXs[2],
        `Hub fan-out anchors must increase strictly monotonically by peer X (got ${fanXs.join(' < ')})`,
      )

      // Assert obstacle-avoiding detour connector routed around W_OBSTACLE_ID with 0 interior hits!
      assert.match(
        connectorGeometryAudit.detourD,
        /^M\s+.*?\s+L\s+.*?\s+Q\s+.*?\s+L\s+/,
        `Obstacle connector must use rounded-orthogonal detour path (got "${connectorGeometryAudit.detourD}")`,
      )
      assert.ok(connectorGeometryAudit.detourTotalLen > 100, 'Detoured SVG path must have positive real Gecko length')
      assert.deepEqual(
        connectorGeometryAudit.interiorHits,
        [],
        `Detoured connector must have 0 interior intersections with obstacle card (hits: ${JSON.stringify(connectorGeometryAudit.interiorHits)})`,
      )
      assert.deepEqual(
        connectorGeometryAudit.marginViolations,
        [],
        `Detoured connector must maintain >= 16px clearance around obstacle card (violations: ${JSON.stringify(connectorGeometryAudit.marginViolations)})`,
      )

      // 2f. Fit camera cleanly onto BOTH folded higher-layer Entity Frame + full editorial board
      //     and capture PNG #1 (`w67b-01-pure-zoom-action-layers-and-editorial-board-light.png`, 1600x960 Light)!
      const lightFitInfo = await firefox.callChrome(async (frameId, cardIds) => {
        const rects = []
        const frameEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"]`)
        if (frameEl) {
          const x = Number.parseFloat(frameEl.style.left) || 0
          const y = Number.parseFloat(frameEl.style.top) || 0
          const w = frameEl.offsetWidth || 280
          const h = frameEl.offsetHeight || 150
          rects.push({ x, y, width: w, height: h })
        }
        for (const id of cardIds) {
          const el = document.getElementById(id)
          if (!el || el.hidden) continue
          rects.push({
            x: Number.parseFloat(el.style.left) || 0,
            y: (Number.parseFloat(el.style.top) || 0) - 34,
            width: Number.parseFloat(el.style.width) || el.offsetWidth || 300,
            height: (Number.parseFloat(el.style.height) || el.offsetHeight || 200) + 34,
          })
        }
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const r of rects) {
          minX = Math.min(minX, r.x)
          minY = Math.min(minY, r.y)
          maxX = Math.max(maxX, r.x + r.width)
          maxY = Math.max(maxY, r.y + r.height)
        }
        const padTop = 92
        const padBottom = 108
        const padSide = 44
        const availW = Math.max(400, window.innerWidth - padSide * 2)
        const availH = Math.max(300, window.innerHeight - padTop - padBottom)
        const contentW = Math.max(1, maxX - minX)
        const contentH = Math.max(1, maxY - minY)
        const zoom = Math.max(0.55, Math.min(0.95, Math.min(availW / contentW, availH / contentH)))
        const panX = Math.round(padSide + (availW - contentW * zoom) / 2 - minX * zoom)
        const panY = Math.round(padTop + (availH - contentH * zoom) / 2 - minY * zoom)
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: panX, y: panY }, zoom }, { immediate: true })
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        try { window.__egdesk.state.canvasConnectors?.syncAll?.() } catch {}
        try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
        try { window.__egdesk.state.refreshSemanticProjections?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))
        return {
          zoom: Number(window.__egdesk.state.zoom),
          pan: window.__egdesk.state.pan,
          theme: document.documentElement.getAttribute('data-egd-theme'),
          foldedFrameVisible: Boolean(frameEl && frameEl.getAttribute('data-collapsed') === 'true' && frameEl.getBoundingClientRect().width > 100),
          visibleProxyCount: Array.from(document.querySelectorAll('.egd-semantic-proxy')).filter(el => !el.hidden).length,
        }
      }, S1_FRAME_ID, S2_STORY_IDS)

      assert.equal(lightFitInfo.theme, 'light', 'PNG #1 must render in Light Mode')
      assert.equal(lightFitInfo.foldedFrameVisible, true, 'Folded higher-layer Entity Frame must be visible alongside editorial board in PNG #1')
      assert.equal(lightFitInfo.visibleProxyCount, 0, 'Zero semantic proxies should appear in pure zoom PNG #1')

      const png1 = await firefox.takeChromeScreenshot('w67b-01-pure-zoom-action-layers-and-editorial-board-light.png')
      assert.equal(png1.width, 1600, 'PNG #1 width must be 1600')
      assert.equal(png1.height, 960, 'PNG #1 height must be 960')
      assert.ok(png1.bytes > 10_240, `PNG #1 must be > 10 KB (got ${png1.bytes} B)`)

      // 2g. Mixed-Board Per-Element Visual Audit v2 (`POST /v1/desk/visual-audit` WITHOUT `cardId`)!
      //     Deliberately inject TWO defects into non-widget memo card `W_EVIDENCE_ID`:
      //       (1) Korean placeholder junk copy `"테스트 내용"` inside visible `<textarea>`
      //       (2) Severe low-contrast text on visible `<textarea>` (`rgb(240, 240, 238)` on `rgb(255, 255, 255)` -> ~1.14:1)
      await firefox.callChrome(async (memoId) => {
        const memo = document.getElementById(memoId)
        const ta = memo?.querySelector('textarea')
        if (!memo || !ta) throw new Error(`Missing memo or <textarea> in ${memoId}`)
        ta.value = '테스트 내용'
        ta.dispatchEvent(new Event('input', { bubbles: true }))
        ta.style.color = 'rgb(240, 240, 238)'
        ta.style.backgroundColor = 'rgb(255, 255, 255)'
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, W_EVIDENCE_ID)

      const auditDirtyRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
        runDecisionAudit: false,
      })
      assert.equal(auditDirtyRes.status, 200, `POST /v1/desk/visual-audit (dirty) failed: ${auditDirtyRes.text}`)
      assert.equal(auditDirtyRes.json?.ok, true)
      const auditedIds = auditDirtyRes.json?.auditedCardIds || []
      assert.ok(auditedIds.includes(W_COMPARE_ID), 'Mixed-board audit must include widget card w67b-wgt-compare')
      assert.ok(auditedIds.includes(W_EVIDENCE_ID), 'Mixed-board audit must NOT skip non-widget memo card when widgets exist')
      assert.ok(auditedIds.includes(W_OBSTACLE_ID), 'Mixed-board audit must include obstacle memo card')

      const dirtyDefects = auditDirtyRes.json?.audit?.geometryAudit?.defects || []
      const memoPlaceholderDefects = dirtyDefects.filter(
        d => (d.code === 'empty_placeholder' || d.code === 'placeholder_text') && d.cardId === W_EVIDENCE_ID,
      )
      const memoContrastDefects = dirtyDefects.filter(
        d => d.code === 'low_contrast' && d.cardId === W_EVIDENCE_ID,
      )
      assert.ok(
        memoPlaceholderDefects.length >= 1,
        `Mixed-board Visual Audit v2 MUST catch "테스트 내용" placeholder defect on non-widget memo ${W_EVIDENCE_ID} (got defects: ${JSON.stringify(dirtyDefects)})`,
      )
      assert.ok(
        memoPlaceholderDefects.some(d => String(d.detail || '').includes('테스트 내용')),
        `Placeholder defect detail must cite injected junk copy "테스트 내용" (got: ${JSON.stringify(memoPlaceholderDefects)})`,
      )
      assert.ok(
        memoContrastDefects.length >= 1,
        `Mixed-board Visual Audit v2 MUST catch low_contrast defect on non-widget memo ${W_EVIDENCE_ID} (got defects: ${JSON.stringify(dirtyDefects)})`,
      )

      // Fix memo text to real Korean engineering copy + restore textarea contrast -> re-audit!
      await firefox.callChrome(async (memoId, cleanText) => {
        const memo = document.getElementById(memoId)
        const ta = memo?.querySelector('textarea')
        if (!memo || !ta) throw new Error(`Missing memo or <textarea> in ${memoId}`)
        ta.value = cleanText
        ta.dispatchEvent(new Event('input', { bubbles: true }))
        ta.style.color = ''
        ta.style.backgroundColor = ''
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, W_EVIDENCE_ID, CLEAN_EVIDENCE_COPY)

      const auditCleanRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
        runDecisionAudit: false,
      })
      assert.equal(auditCleanRes.status, 200, `POST /v1/desk/visual-audit (clean) failed: ${auditCleanRes.text}`)
      assert.equal(auditCleanRes.json?.ok, true)
      const cleanDefects = auditCleanRes.json?.audit?.geometryAudit?.defects || []
      const remainingPlaceholders = cleanDefects.filter(
        d => d.code === 'empty_placeholder' || d.code === 'placeholder_text',
      )
      const remainingMemoContrast = cleanDefects.filter(
        d => d.code === 'low_contrast' && d.cardId === W_EVIDENCE_ID,
      )
      assert.deepEqual(
        remainingPlaceholders,
        [],
        `After fixing memo copy, board MUST have 0 placeholder defects (got: ${JSON.stringify(remainingPlaceholders)})`,
      )
      assert.deepEqual(
        remainingMemoContrast,
        [],
        `After restoring contrast, memo card MUST have 0 low_contrast defects (got: ${JSON.stringify(remainingMemoContrast)})`,
      )

      // 2h. Switch to `1280x800` Dark Mode -> verify all 4 upgraded widgets + routed connectors
      //     with 0 horizontal card overflow -> capture PNG #2!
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
          }
        })
      }, { timeoutMs: 10000, intervalMs: 100, label: 'Firefox switched to 1280x800 Dark Mode' })

      assert.equal(darkSwitchState.themeAttr, 'dark')
      assert.equal(darkSwitchState.prefersDark, true)

      // Exercise approval widget sourceCardId jump link + rejection reason input + verify 0 horizontal overflow in Dark Mode
      const darkWidgetCheck = await firefox.callChrome(async (ids) => {
        // Remove Scenario 1's folded frame (already certified & captured in Light PNG #1) so 1280x800 Dark PNG #2
        // frames ONLY the 4 upgraded widgets + routed connectors with 0 peeking chrome behind #egd-preset-bag.
        try { window.__egdesk.state.entityFrames?.removeFrame?.(ids.s1Frame) } catch {}
        for (const cid of ids.s1Cards) {
          const el = document.getElementById(cid)
          if (el) {
            try { window.__egdesk.cardRuntime.closeCard(el) } catch { try { el.remove() } catch {} }
          }
        }

        const appr = document.getElementById(ids.approval)
        const sourceBtn = appr?.querySelector('[data-testid="wgt-approval-source-link"]')
        if (!sourceBtn) throw new Error('Missing approval sourceCardId jump link button')

        const reasonInput = appr?.querySelector('.egd-widget-approval-reason')
        if (reasonInput) {
          reasonInput.value = '모니터링 임계치 확인 후 승인 예정'
          reasonInput.dispatchEvent(new Event('input', { bubbles: true }))
        }

        // Fit camera cleanly onto the 6 editorial cards (4 upgraded widgets + 2 memos + routed connectors)
        // with clear breathing room below top-center status pill, above bottom dock, and right of preset bag!
        const rects = ids.all.map(id => {
          const el = document.getElementById(id)
          if (!el || el.hidden) return null
          return {
            x: Number.parseFloat(el.style.left) || 0,
            y: (Number.parseFloat(el.style.top) || 0) - 34,
            width: Number.parseFloat(el.style.width) || el.offsetWidth || 300,
            height: (Number.parseFloat(el.style.height) || el.offsetHeight || 200) + 34,
          }
        }).filter(Boolean)
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const r of rects) {
          minX = Math.min(minX, r.x)
          minY = Math.min(minY, r.y)
          maxX = Math.max(maxX, r.x + r.width)
          maxY = Math.max(maxY, r.y + r.height)
        }
        const padTop = 104
        const padBottom = 112
        const padLeft = 108
        const padRight = 96
        const availW = Math.max(400, window.innerWidth - padLeft - padRight)
        const availH = Math.max(300, window.innerHeight - padTop - padBottom)
        const contentW = Math.max(1, maxX - minX)
        const contentH = Math.max(1, maxY - minY)
        const zoom = Math.max(0.50, Math.min(0.92, Math.min(availW / contentW, availH / contentH)))
        const panX = Math.round(padLeft + (availW - contentW * zoom) / 2 - minX * zoom)
        const panY = Math.round(padTop + (availH - contentH * zoom) / 2 - minY * zoom)
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: panX, y: panY }, zoom }, { immediate: true })
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        try { window.__egdesk.state.canvasConnectors?.syncAll?.() } catch {}
        try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
        try { window.__egdesk.state.refreshSemanticProjections?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))

        const overflowAudit = ids.widgets.map(id => {
          const card = document.getElementById(id)
          const body = card?.querySelector('.egd-widget-card-body') || card
          const widgetRoot = card?.querySelector('.egd-widget-root') || body
          return {
            id,
            bodyScrollW: Math.round(body?.scrollWidth || 0),
            bodyClientW: Math.round(body?.clientWidth || 0),
            rootScrollW: Math.round(widgetRoot?.scrollWidth || 0),
            rootClientW: Math.round(widgetRoot?.clientWidth || 0),
          }
        })

        const compareCols = document.querySelector(`#${CSS.escape(ids.compare)} .egd-widget-compare-grid`)?.getAttribute('data-cols') || null
        const kpiVal = document.querySelector(`#${CSS.escape(ids.kpi)} .egd-widget-metric-value`)
        const kpiTabular = kpiVal ? getComputedStyle(kpiVal).fontVariantNumeric : ''
        const barZero = document.querySelectorAll(`#${CSS.escape(ids.bar)} .egd-widget-bar-zero-line`).length
        const barNeg = document.querySelectorAll(`#${CSS.escape(ids.bar)} .egd-widget-bar-fill[data-bar-sign="negative"]`).length
        const detourD = document.querySelector('.egd-desk-connector-group[data-connector-id="w67b-conn-detour-kpi-bar"] .egd-desk-connector-path')?.getAttribute('d') || ''

        return {
          zoom: Number(window.__egdesk.state.zoom),
          overflowAudit,
          compareCols,
          kpiTabular,
          barZero,
          barNeg,
          reasonValue: reasonInput?.value || '',
          detourD,
          connectorCount: document.querySelectorAll('.egd-desk-connector-group').length,
        }
      }, {
        s1Frame: S1_FRAME_ID,
        s1Cards: S1_CARD_IDS,
        compare: W_COMPARE_ID,
        kpi: W_KPI_ID,
        bar: W_BAR_ID,
        approval: W_APPROVAL_ID,
        widgets: [W_COMPARE_ID, W_KPI_ID, W_BAR_ID, W_APPROVAL_ID],
        all: S2_STORY_IDS,
      })

      assert.equal(darkWidgetCheck.compareCols, '3', 'Dark Mode 3-col compare must retain data-cols="3"')
      assert.ok(darkWidgetCheck.kpiTabular.includes('tabular-nums'), 'Dark Mode KPI must preserve tabular-nums')
      assert.equal(darkWidgetCheck.barZero, 4, 'Dark Mode diverging bar must render zero-line')
      assert.equal(darkWidgetCheck.barNeg, 2, 'Dark Mode diverging bar must render negative sign bars')
      assert.equal(darkWidgetCheck.reasonValue, '모니터링 임계치 확인 후 승인 예정')
      assert.match(darkWidgetCheck.detourD, /^M\s+.*?\s+L\s+.*?\s+Q\s+.*?\s+L\s+/, 'Routed obstacle detour must stay active in Dark Mode')
      assert.equal(darkWidgetCheck.connectorCount, 5, 'All 5 routed connectors must render in Dark Mode')
      for (const ov of darkWidgetCheck.overflowAudit) {
        assert.ok(
          ov.bodyScrollW <= ov.bodyClientW + 2 && ov.rootScrollW <= ov.rootClientW + 2,
          `Widget ${ov.id} must have 0 horizontal overflow in Dark Mode (${JSON.stringify(ov)})`,
        )
      }

      const png2 = await firefox.takeChromeScreenshot('w67b-02-upgraded-widgets-and-routed-connectors-dark.png')
      assert.equal(png2.width, 1280, 'PNG #2 width must be 1280')
      assert.equal(png2.height, 800, 'PNG #2 height must be 800')
      assert.ok(png2.bytes > 10_240, `PNG #2 must be > 10 KB (got ${png2.bytes} B)`)

      // Exercise real click on approval sourceCardId jump link (`근거 카드 보기`) -> must focus/spotlight W_EVIDENCE_ID!
      const activeAfterJump = await firefox.callChrome(async (approvalId) => {
        const btn = document.querySelector(`#${CSS.escape(approvalId)} [data-testid="wgt-approval-source-link"]`)
        if (!btn) throw new Error('Missing approval sourceCardId jump link button')
        btn.click()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return window.__egdesk.state.activeEntityId || null
      }, W_APPROVAL_ID)
      assert.equal(activeAfterJump, W_EVIDENCE_ID, 'Clicking approval sourceCardId jump link must spotlight evidence memo card')

      // ======================================================================
      // SCENARIO 3 — 20-Card Dense Always-On Hotpath Perf Smoke
      // ======================================================================

      // Clean board and mount exactly 20 lightweight memo cards + 1 Entity Frame
      await firefox.callChrome(async () => {
        for (const conn of [...(window.__egdesk.state.canvasConnectors?.list?.() || [])]) {
          try { window.__egdesk.state.canvasConnectors.remove(conn.id) } catch {}
        }
        for (const frame of [...(window.__egdesk.state.entityFrames?.listFrames?.() || [])]) {
          try { window.__egdesk.state.entityFrames.removeFrame(frame.frameId) } catch {}
        }
        for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card'))) {
          try { window.__egdesk.cardRuntime.closeCard(card) } catch { try { card.remove() } catch {} }
        }
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1.0 }, { immediate: true })
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      const perfCardIds = []
      for (let batchStart = 0; batchStart < 20; batchStart += 8) {
        const batchCards = []
        for (let i = batchStart; i < Math.min(20, batchStart + 8); i += 1) {
          const col = i % 5
          const row = Math.floor(i / 5)
          batchCards.push({
            kind: 'memo',
            text: `고밀도 핫패스 카드 #${String(i + 1).padStart(2, '0')} — 60fps 팬·줌·드래그 검증`,
            geometry: {
              x: 80 + col * 292,
              y: 112 + row * 196,
              width: 244,
              height: 148,
            },
          })
        }
        const batchRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
          openCards: batchCards,
        })
        assert.equal(batchRes.status, 200, `Batch openCards (${batchStart}) failed: ${batchRes.text}`)
        assert.equal(batchRes.json?.ok, true)
        perfCardIds.push(...(batchRes.json?.createdCardIds || []))
      }
      assert.equal(perfCardIds.length, 20, 'Must mount exactly 20 lightweight cards for Scenario 3 perf smoke')

      const PERF_FRAME_ID = 'w67b-perf-frame'
      const perfFrameRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
        frames: [
          {
            action: 'create',
            frameId: PERF_FRAME_ID,
            label: '고밀도 드래그 프레임',
            layerDescription: '20장 캔버스 핫패스 드래그 지연 측정용 묶음',
            cardIds: perfCardIds.slice(0, 3),
          },
        ],
      })
      assert.equal(perfFrameRes.status, 200, `Create Scenario 3 perf frame failed: ${perfFrameRes.text}`)

      // Run 20 smooth pan ticks + 10 zoom ticks (1.0 -> 0.4 -> 1.0) + 10 Entity Frame drag ticks!
      const perfTelemetry = await firefox.callChrome(async (cardIds, frameId) => {
        const nextFrame = () => new Promise(r => requestAnimationFrame(r))
        const sweepStart = performance.now()

        // 1) 20 smooth pan ticks
        const panDurations = []
        for (let i = 1; i <= 20; i += 1) {
          const t0 = performance.now()
          window.__egdesk.state.setCanvasViewportTarget?.(
            { pan: { x: -i * 18, y: -i * 8 }, zoom: 1.0 },
            { immediate: true },
          )
          await nextFrame()
          panDurations.push(performance.now() - t0)
        }

        // 2) 10 smooth zoom ticks (1.0 -> 0.4 -> 1.0), verifying 0 outline/marker proxies at 0.4x!
        const zoomStops = [0.88, 0.76, 0.64, 0.52, 0.40, 0.40, 0.55, 0.70, 0.85, 1.00]
        const zoomDurations = []
        let at04Snapshot = null
        for (let i = 0; i < zoomStops.length; i += 1) {
          const z = zoomStops[i]
          const t0 = performance.now()
          window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: z }, { immediate: true })
          try { window.__egdesk.state.refreshSemanticProjections?.() } catch {}
          await nextFrame()
          zoomDurations.push(performance.now() - t0)
          if (i === 5) {
            // Settled at 0.40x
            const levels = cardIds.map(id => document.getElementById(id)?.getAttribute('data-egd-semantic-level') || null)
            const nonDetailCount = levels.filter(lvl => lvl !== 'detail').length
            const visibleProxies = Array.from(document.querySelectorAll('.egd-semantic-proxy')).filter(el => {
              if (el.hidden) return false
              const cs = getComputedStyle(el)
              return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0
            }).length
            const clusterDots = document.querySelectorAll('.egd-semantic-cluster').length
            at04Snapshot = {
              zoom: Number(window.__egdesk.state.zoom),
              cardCount: cardIds.length,
              nonDetailCount,
              visibleProxies,
              clusterDots,
              frameCollapsed: document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"]`)?.getAttribute('data-collapsed') || null,
            }
          }
        }

        // 3) 10 real Entity Frame drag ticks via PointerEvents on .egd-entity-frame-header
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1.0 }, { immediate: true })
        await nextFrame()
        const frameBefore = window.__egdesk.state.entityFrames?.getFrame?.(frameId)
        const headerEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"] .egd-entity-frame-header`)
        if (!headerEl || !frameBefore) throw new Error('Missing perf Entity Frame header for drag smoke')
        const hRect = headerEl.getBoundingClientRect()
        const startX = Math.round(hRect.left + Math.min(80, Math.max(16, hRect.width * 0.25)))
        const startY = Math.round(hRect.top + hRect.height * 0.5)
        const dragDurations = []

        headerEl.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 1,
          clientX: startX,
          clientY: startY,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
        }))
        for (let step = 1; step <= 10; step += 1) {
          const t0 = performance.now()
          window.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons: 1,
            clientX: startX + step * 10,
            clientY: startY + step * 5,
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true,
          }))
          await nextFrame()
          dragDurations.push(performance.now() - t0)
        }
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 0,
          clientX: startX + 100,
          clientY: startY + 50,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
        }))
        await nextFrame()
        const frameAfter = window.__egdesk.state.entityFrames?.getFrame?.(frameId)
        const totalSweepMs = Math.round(performance.now() - sweepStart)

        return {
          mountedCardCount: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
          panDurations,
          zoomDurations,
          dragDurations,
          at04Snapshot,
          frameDeltaX: Math.round((frameAfter?.bounds?.x || 0) - (frameBefore?.bounds?.x || 0)),
          frameDeltaY: Math.round((frameAfter?.bounds?.y || 0) - (frameBefore?.bounds?.y || 0)),
          totalSweepMs,
        }
      }, perfCardIds, PERF_FRAME_ID)

      assert.equal(perfTelemetry.mountedCardCount, 20, '20 dense cards must be mounted during perf smoke')
      assert.ok(perfTelemetry.at04Snapshot, 'Must capture 0.40x snapshot during zoom sweep')
      assert.equal(perfTelemetry.at04Snapshot.nonDetailCount, 0, 'All 20 dense cards MUST remain detail at 0.40x (0 outline/marker)')
      assert.equal(perfTelemetry.at04Snapshot.visibleProxies, 0, '0 visible .egd-semantic-proxy overlays across 20 cards at 0.40x')
      assert.equal(perfTelemetry.at04Snapshot.clusterDots, 0, '0 .egd-semantic-cluster dots across 20 cards at 0.40x')
      assert.equal(perfTelemetry.at04Snapshot.frameCollapsed, 'false', 'Perf Entity Frame must never auto-fold at 0.40x')
      assert.ok(perfTelemetry.frameDeltaX >= 60, `Entity Frame drag must move bounds.x cleanly (deltaX=${perfTelemetry.frameDeltaX})`)
      assert.ok(perfTelemetry.frameDeltaY >= 30, `Entity Frame drag must move bounds.y cleanly (deltaY=${perfTelemetry.frameDeltaY})`)

      const panP50 = percentile(perfTelemetry.panDurations, 0.5)
      const panP95 = percentile(perfTelemetry.panDurations, 0.95)
      const zoomP50 = percentile(perfTelemetry.zoomDurations, 0.5)
      const zoomP95 = percentile(perfTelemetry.zoomDurations, 0.95)
      const dragP50 = percentile(perfTelemetry.dragDurations, 0.5)
      const dragP95 = percentile(perfTelemetry.dragDurations, 0.95)

      assert.ok(panP50 < 120, `20-card pan tick median must stay bounded (< 120ms, got ${panP50}ms)`)
      assert.ok(zoomP50 < 150, `20-card zoom tick median must stay bounded (< 150ms, got ${zoomP50}ms)`)
      assert.ok(dragP50 < 120, `20-card Entity Frame drag tick median must stay bounded (< 120ms, got ${dragP50}ms)`)
      assert.ok(perfTelemetry.totalSweepMs < 10_000, `Full 40-tick dense hotpath sweep must finish < 10s (got ${perfTelemetry.totalSweepMs}ms)`)

      // Strict 0 Gecko uncaught errors + 0 console script errors across all 3 scenarios!
      const geckoErrors = await firefox.callChrome(() => ({
        uncaught: window.__w67bUncaughtErrors || [],
        consoleScript: window.__w67bConsoleScriptErrors || [],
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

      console.log('[wave67b-e2e] PASS telemetry:', JSON.stringify({
        bridgePid: bridge.pid,
        firefoxPid: firefox.pid,
        scenario1: {
          frameId: S1_FRAME_ID,
          zoomChecksPassed: [0.30, 0.45, 1.0, 1.35],
          foldedZoomChecksPassed: [0.30, 1.0, 1.50],
          escapeInTextareaIgnored: escInTextarea.dataCollapsed === 'false',
          escapeOnCanvasFolded: escOnCanvas.dataCollapsed === 'true',
        },
        scenario2: {
          swimlaneDryRunLanes: swimDryRes.json.lanes.length,
          heroGridCards: heroGeom.length,
          hubFanOutXs: fanXs,
          detourTotalLen: connectorGeometryAudit.detourTotalLen,
          detourInteriorHits: connectorGeometryAudit.interiorHits.length,
          mixedAuditCaughtPlaceholder: memoPlaceholderDefects.length,
          mixedAuditCaughtContrast: memoContrastDefects.length,
          screenshots: [
            { path: png1.path, width: png1.width, height: png1.height, bytes: png1.bytes },
            { path: png2.path, width: png2.width, height: png2.height, bytes: png2.bytes },
          ],
        },
        scenario3: {
          mountedCards: perfTelemetry.mountedCardCount,
          panP50Ms: panP50,
          panP95Ms: panP95,
          zoomP50Ms: zoomP50,
          zoomP95Ms: zoomP95,
          dragP50Ms: dragP50,
          dragP95Ms: dragP95,
          frameDelta: { x: perfTelemetry.frameDeltaX, y: perfTelemetry.frameDeltaY },
          totalSweepMs: perfTelemetry.totalSweepMs,
        },
        uncaughtErrors: geckoErrors.uncaught.length,
        consoleScriptErrors: geckoErrors.consoleScript.length,
      }))
    } finally {
      await teardown()
    }
  },
)
