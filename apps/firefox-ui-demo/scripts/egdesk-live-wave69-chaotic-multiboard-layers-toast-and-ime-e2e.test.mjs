/**
 * egdesk-live-wave69-chaotic-multiboard-layers-toast-and-ime-e2e.test.mjs
 *
 * Wave 69 — TRUE REAL 2-PROCESS HEADLESS GECKO FIREFOX + REAL ISOLATED BRIDGE
 * CHAOTIC MULTI-BOARD, MULTI-LAYER, TOAST, ESCAPE LIFO, IME & RESIZE ENDURANCE E2E:
 *   Real Headless Firefox (`browser.xhtml`, full overlay `eg-desk-surface.uc.js`
 *   + `eg-desk-surface.uc.css` + `overlay/resources/*.sys.mjs` + `surface/EGDeskSurfaceOntology.mjs`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/vpc/*` + `/ontology/graph` -->
 *   Real Isolated `codex-bridge-server.mjs` (`EGDESK_DESK_TOOLS=1`, `EGDESK_VPC=1`)
 *
 * 5 Chaotic Real-World Scenarios:
 *   1. Multi-Frame Action-Only Higher-Layer Explanation + Drag-vs-Click + Escape LIFO
 *      + Keyboard Focus + Korean IME Guard (`P1-6`, `P1-7`, `P2-7c`, CEO A1/A2):
 *      - Mount 2 collapsed concept frames (`w69-frame-alpha`, `w69-frame-beta`), each with distinct
 *        `layerDescription` and 2 member cards each.
 *      - Pure Figma Zoom (`0.35x -> 1.30x -> 1.00x`) NEVER auto-expands or auto-folds either frame,
 *        and `.egd-entity-frame-macro-stack` stays hidden.
 *      - Drag-vs-Click (`P1-6`):
 *        * `pointerdown -> pointermove (+2px, +1px) -> pointerup` jitter on collapsed `w69-frame-alpha`:
 *          frame position MUST NOT shift (`dx === 0, dy === 0`).
 *        * Genuine drag `pointerdown -> pointermove (+24px, +16px) -> pointerup -> click`:
 *          frame moves cleanly (`dx >= 20, dy >= 12`) AND stays collapsed (suppressed click).
 *      - Action-Only Expand + Keyboard Focus (`P2-7c`):
 *        * Keyboard `Enter` on `w69-frame-alpha` expands it and moves `document.activeElement` inside
 *          `w69-frame-alpha` onto its `collapseBtn` (`접기`).
 *        * Click `w69-frame-beta` to expand it too (both expanded).
 *      - Korean IME Escape Guard:
 *        * Focus `<textarea>` inside memo card, dispatch `compositionstart` + `Escape` (`isComposing: true`
 *          and active textarea): BOTH frames stay expanded. Blur back to canvas.
 *      - Multi-Frame Escape LIFO (`P1-7`):
 *        * `Escape` #1 -> `w69-frame-beta` folds to collapsed while `w69-frame-alpha` STAYS expanded.
 *        * `Escape` #2 -> `w69-frame-alpha` folds to collapsed.
 *
 *   2. Multi-Board Isolation (`P1-7`) + Card Collapse `rectOf` Cache Invalidation (`P1-1`):
 *      - Expand `w69-frame-alpha` on Board A (`desk-w69-a`).
 *      - Switch to Board B (`desk-w69-b`) via real board projection switch -> assert
 *        `expandedByActionFrameIds` is empty (0 leaked frame IDs) and Board B renders cleanly
 *        at Pure Figma Zoom `0.50x` and `1.00x`.
 *      - Switch back to Board A -> verify Board A renders cleanly.
 *      - Collapse a real window card on Board A (toggling `.egd-card-collapsed`) -> verify
 *        `getBoundingClientRect().height`, `_egdRectSizeDirty` / cache invalidation, AND live
 *        connector bottom anchor Y immediately reflect the collapsed height (not stale pre-collapse),
 *        then uncollapse and verify height & connector anchor restore cleanly.
 *
 *   3. Living VPC Mid-Debounce Search Race (`P1-2`), Receipts `order=asc` Filter Preservation (`P1-5`),
 *      & Purged VPC Provenance Toast Styling (`P1-8`) + Screenshot #1 (`1440x900` Light):
 *      - Create 2 VPC sessions (`vpc:w69-a`, `vpc:w69-b`) with distinct isolated threads
 *        (`"알파 전용 검색 스레드"`, `"베타 유지 스레드"`).
 *      - Open VPC A chat drawer, type `"존재하지않는검색어XYZ"` into `.egd-vpc-chat-search-input`
 *        (`input` event starting debounce), and IMMEDIATELY (`< 50ms`) switch active host to VPC B.
 *      - Wait `350ms` -> assert VPC B's thread list STILL shows `"베타 유지 스레드"` and zero
 *        orphaned search requests fired.
 *      - Open Manager Panel -> Receipts tab -> select `"기록순"` (`asc`) + filter `tool=file_read` ->
 *        assert request & rendered receipts preserve `order=asc` chronological order (`P1-5`).
 *      - Seed Ontology fact sourced from `vpc:w69-purged`, open Ontology Map card, select fact,
 *        purge `vpc:w69-purged` on Bridge, and click provenance chip (`egd-vpc-open-source`) ->
 *        assert `.egd-vpc-source-toast` visible (`!hidden`), `position === 'fixed'`, bounding rect
 *        inside `1440x900` viewport (`width > 80, height > 20, top > 0, bottom < 900`), WCAG contrast
 *        `>= 4.5:1`, and 0 overflow!
 *      - Capture `w69-01-chaotic-layers-toast-and-multiboard-light.png` (`1440x900` Light).
 *
 *   4. Window Resize (`1440x900 -> 960x640 -> 1440x900`) + `safeChromeCache` Re-Route
 *      + Dense Routed Connectors (`P2-5`) + Diverging Bar ARIA (`P2-7b`)
 *      + Hostile ReDoS Color in Mixed-Board Visual Audit (`P0-1`) + Screenshot #2 (`960x640` Dark):
 *      - Switch to Dark mode, mount >= 8 cards + obstacle-avoiding routed connectors + hub fan-out
 *        + upgraded diverging bar chart (`role="list" > role="listitem" > role="button"` verified!).
 *      - Verify connectors route around obstacles with 0 interior card hits across
 *        `1440x900 -> 960x640 -> 1440x900` without stale chrome insets (`P2-5`).
 *      - Capture `w69-02-dark-narrow-resize-and-routed-detours.png` at `960x640` Dark!
 *      - Trigger mixed-board `POST /v1/desk/visual-audit` while an element carries a hostile
 *        4000-char `rgb(1,  ,  , ...)` style string -> assert `< 2000ms` total HTTP round-trip (`P0-1`).
 *
 *   5. 20-Cycle Rapid Board/VPC/Zoom Switch DOM-Node Endurance Check:
 *      - Perform 20 rapid alternations of VPC switches + Pure Figma Zoom (`0.40x <-> 1.25x`)
 *        + frame expand/collapse + board switches; assert bounded DOM node delta (`<= 40` nodes)
 *        between cycle 5 and cycle 20, plus 0 uncaught errors / 0 console script errors.
 *
 * Strict Isolation Guardrails:
 *   - NEVER touches live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or `~/Library/Application Support/eg-desk/`.
 *   - Dynamic free loopback ports only; private `0700` temp dirs under `TMPDIR` (passed to child Bridge & Firefox).
 *   - Guaranteed concurrency-safe teardown (`ownedNames` filter + 0 leaked Wave 69 entries + child termination proof).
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
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave69-screenshots-'))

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

function createPrivateTmpDir(prefix = 'wave69-') {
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

function parsePngHeader(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.ok(buf.length >= 24 && buf.subarray(0, 8).equals(sig), 'Screenshot must have valid PNG magic signature')
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  return { width, height, bytes: buf.length }
}

function parseRgbCss(raw) {
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(String(raw || '').trim())
  if (!m) return null
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] === undefined ? 1 : Number(m[4]),
  }
}

function compositeOver(fg, bg) {
  const a = Math.max(0, Math.min(1, fg.a))
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  }
}

function relativeLuminance(rgb) {
  const lin = (c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b)
}

function computeContrastRatio(fgCss, bgCss, fallbackBase = { r: 255, g: 255, b: 255, a: 1 }) {
  const fgRaw = parseRgbCss(fgCss)
  const bgRaw = parseRgbCss(bgCss)
  if (!fgRaw || !bgRaw) return null
  const bg = bgRaw.a < 1 ? compositeOver(bgRaw, fallbackBase) : bgRaw
  const fg = fgRaw.a < 1 ? compositeOver(fgRaw, bg) : fgRaw
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
  return Math.round(ratio * 100) / 100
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave69-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave69-claude'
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
  win.__w69UncaughtErrors = [];
  win.__w69ConsoleScriptErrors = [];
  win.addEventListener('error', (ev) => {
    try {
      win.__w69UncaughtErrors.push({
        type: 'error',
        message: String(ev?.message || ev?.error || 'unknown'),
        filename: String(ev?.filename || ''),
        lineno: Number(ev?.lineno || 0),
      });
    } catch {}
  });
  win.addEventListener('unhandledrejection', (ev) => {
    try {
      win.__w69UncaughtErrors.push({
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
          win.__w69ConsoleScriptErrors.push({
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
    'fs.sys.mjs': '// isolated wave69 test loader stub\n',
    'module_loader.mjs': '// isolated wave69 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave69 test loader stub\n',
    'utils.sys.mjs': '// isolated wave69 test loader stub\n',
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
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 69 E2E')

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
// 3. Wave 69 Real Headless Firefox + Real Isolated Bridge Chaotic E2E
// ============================================================================

test(
  'Wave 69: Real Headless Gecko Firefox + Isolated Bridge — Chaotic Multi-Board, Multi-Layer Drag-vs-Click, Escape LIFO, Korean IME Guard, Card Collapse Cache, VPC Search Race, Receipts order=asc, Purged Toast, 1440x900<->960x640 Resize Routing, Diverging Bar ARIA, ReDoS Audit & 20-Cycle Endurance',
  { timeout: 240000 },
  async (t) => {
    const tmpBase = resolvePrivateTmpBase()
    const tmpEntriesBefore = new Set(fs.readdirSync(tmpBase))

    const tempRoot = createPrivateTmpDir('wave69-')
    const dataDir = path.join(tempRoot, 'bridge-data')
    const tempFixtureRoot = path.join(tempRoot, 'fixture-docs')
    const childTmpDir = path.join(tempRoot, 'child-tmp')
    fs.mkdirSync(dataDir, { mode: 0o700 })
    fs.mkdirSync(tempFixtureRoot, { mode: 0o700 })
    fs.mkdirSync(childTmpDir, { mode: 0o700 })

    const alphaFixtureFile = path.join(tempFixtureRoot, 'alpha-first-receipt.md')
    const betaFixtureFile = path.join(tempFixtureRoot, 'beta-second-receipt.md')
    fs.writeFileSync(
      alphaFixtureFile,
      '# Wave 69 Alpha Fixture\n알파 가상 PC 전용 브로커 영수증 검증 문서 (1번째 기록)\n',
      { mode: 0o600 },
    )
    fs.writeFileSync(
      betaFixtureFile,
      '# Wave 69 Beta Fixture\n베타 가상 PC 유지 스레드 및 기록순 정렬 검증 문서 (2번째 기록)\n',
      { mode: 0o600 },
    )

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
      removeDirIfOwned(tempRoot, ['wave69-'])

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
        name => !tmpEntriesBefore.has(name) && (ownedNames.has(name) || name.startsWith('wave69-')),
      )
      assert.deepEqual(
        leakedTmpEntries,
        [],
        `Teardown must leave 0 leaked Wave 69 entries in TMPDIR (${tmpBase}), found: ${JSON.stringify(leakedTmpEntries)}`,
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
      assert.equal(bridge.health?.ok, true, 'Isolated Bridge must report ok: true')
      assert.equal(bridge.health?.deskTools, true, 'Isolated Bridge must boot with EGDESK_DESK_TOOLS=1')
      assert.equal(bridge.health?.vpc?.ready, true, 'Isolated Bridge must boot with EGDESK_VPC=1')

      firefox = await launchRealOverlayFirefox({
        profile,
        childTmpDir,
        width: 1440,
        height: 900,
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
            hasVpcHost: Boolean(egd.state?.vpcHost?.fetchSessions && egd.state?.vpcHost?.openManager && egd.state?.vpcHost?.chatView?.syncDrawer),
            pureZoom: egd.state?.pureZoom,
          }
        })
      }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox full overlay boot + live SSE ready' })

      assert.equal(bootState.docUri, 'chrome://browser/content/browser.xhtml')
      assert.equal(bootState.designVirtualOn, true, 'egdesk.design.virtual must be active')
      assert.equal(bootState.bridgePortPref, bridgePort, 'Firefox bridge port pref must match isolated Bridge')
      assert.equal(bootState.hasDeskTools, true)
      assert.equal(bootState.hasEntityFrames, true)
      assert.equal(bootState.hasConnectors, true)
      assert.equal(bootState.hasVpcHost, true)
      assert.equal(bootState.pureZoom, true, 'state.pureZoom must default to true')

      // Enter Desk cleanly in Light Mode & install non-invasive fetch logger
      await firefox.callChrome(async () => {
        window.__w69NetworkLog = []
        if (!window.__w69FetchWrapped && typeof window.fetch === 'function') {
          window.__w69FetchWrapped = true
          const origFetch = window.fetch.bind(window)
          window.fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : String(input?.url || '')
            const method = String(init?.method || input?.method || 'GET').toUpperCase()
            const resp = await origFetch(input, init)
            try {
              window.__w69NetworkLog.push({
                method,
                url,
                status: Number(resp?.status || 0),
                ok: Boolean(resp?.ok),
                ts: Date.now(),
              })
            } catch {}
            return resp
          }
        }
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

      const telemetry = {
        bridgePid: bridge.pid,
        firefoxPid: firefox.pid,
        scenario1: null,
        scenario2: null,
        scenario3: null,
        scenario4: null,
        scenario5: null,
        screenshots: [],
        uncaughtErrors: 0,
        consoleScriptErrors: 0,
      }

      // ======================================================================
      // SCENARIO 1 — Multi-Frame Action-Only Higher-Layer Explanation
      //              + Drag-vs-Click (P1-6) + Keyboard Focus (P2-7c)
      //              + Korean IME Escape Guard + Escape LIFO (P1-7)
      // ======================================================================

      const FRAME_ALPHA = 'w69-frame-alpha'
      const FRAME_BETA = 'w69-frame-beta'
      const ALPHA_DESC = '알파 상위 계층 설명: 리소스 브로커 권한 경계와 리스 검증 흐름을 요약합니다.'
      const BETA_DESC = '베타 상위 계층 설명: 격리 스레드 검색 경합 차단과 감사 영수증 순서를 요약합니다.'
      const ALPHA_MEMO_ID = 'w69-alpha-memo-1'
      const ALPHA_KPI_ID = 'w69-alpha-kpi-2'
      const BETA_MEMO_ID = 'w69-beta-memo-1'
      const BETA_KPI_ID = 'w69-beta-kpi-2'

      await t.test('Scenario 1: Multi-Frame Pure Zoom, Drag-vs-Click (P1-6), Enter Focus (P2-7c), Korean IME Guard & Escape LIFO (P1-7)', async () => {
        for (const spec of [
          {
            kind: 'memo',
            id: ALPHA_MEMO_ID,
            text: '알파 경계 체크 메모: 한국어 IME 조합 중 Escape 차단 및 드래그 임계치 검증',
            geometry: { x: 88, y: 120, width: 256, height: 156 },
            autoAvoidOverlap: false,
          },
          {
            kind: 'widget',
            id: ALPHA_KPI_ID,
            spec: {
              widgetType: 'chart',
              variant: 'kpi',
              title: '알파 계층 지표',
              items: [
                { label: '지터 억제', value: '0px', delta: '< 4px 무시', caption: '접힌 프레임 안정화', tone: 'good' },
                { label: '포커스 복원', value: '100%', delta: '접기 버튼', caption: '키보드 접근성 준수', tone: 'primary' },
              ],
            },
            geometry: { x: 372, y: 120, width: 276, height: 156 },
            autoAvoidOverlap: false,
          },
          {
            kind: 'memo',
            id: BETA_MEMO_ID,
            text: '베타 파이프라인 메모: 다중 프레임 LIFO 접기 순서와 보드 격리 상태 점검',
            geometry: { x: 760, y: 120, width: 256, height: 156 },
            autoAvoidOverlap: false,
          },
          {
            kind: 'widget',
            id: BETA_KPI_ID,
            spec: {
              widgetType: 'chart',
              variant: 'kpi',
              title: '베타 계층 지표',
              items: [
                { label: 'LIFO 순서', value: '2단계', delta: 'beta -> alpha', caption: '단일 Esc 한 계층', tone: 'good' },
                { label: '누수 프레임', value: '0건', delta: '보드 전환 초기화', caption: '멀티보드 격리 완료', tone: 'good' },
              ],
            },
            geometry: { x: 1044, y: 120, width: 276, height: 156 },
            autoAvoidOverlap: false,
          },
        ]) {
          const res = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', spec)
          assert.equal(res.status, 200, `annotate ${spec.id} failed: ${res.text}`)
          assert.equal(res.json?.ok, true)
        }

      const rFrames = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
        frames: [
          {
            action: 'create',
            frameId: FRAME_ALPHA,
            label: '알파 추상 계층',
            layerDescription: ALPHA_DESC,
            cardIds: [ALPHA_MEMO_ID, ALPHA_KPI_ID],
          },
          {
            action: 'create',
            frameId: FRAME_BETA,
            label: '베타 추상 계층',
            layerDescription: BETA_DESC,
            cardIds: [BETA_MEMO_ID, BETA_KPI_ID],
          },
        ],
      })
      assert.equal(rFrames.status, 200, `create alpha/beta frames failed: ${rFrames.text}`)
      assert.equal(rFrames.json?.ok, true)

      // Explicitly fold both frames so Scenario 1 starts with 2 collapsed higher-layer concept frames
      await firefox.callChrome(async (frameIds) => {
        for (const fid of frameIds) {
          const btn = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(fid)}"] .egd-entity-frame-collapse-btn`)
          if (!btn) throw new Error(`Missing collapse button on ${fid}`)
          btn.click()
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, [FRAME_ALPHA, FRAME_BETA])

      // Verify Pure Figma Zoom (0.35x -> 1.30x -> 1.00x) NEVER auto-expands or auto-folds either frame
      // AND neither frame shows .egd-entity-frame-macro-stack
      for (const z of [0.35, 1.30, 1.00]) {
        const zSnap = await firefox.callChrome(async (zoomVal, frameIds) => {
          window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: zoomVal }, { immediate: true })
          try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
          try { window.__egdesk.state.refreshSemanticProjections?.() } catch {}
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
          const visibleProxies = Array.from(document.querySelectorAll('.egd-semantic-proxy')).filter(el => !el.hidden).length
          const clusterDots = document.querySelectorAll('.egd-semantic-cluster').length
          const frames = frameIds.map(fid => {
            const el = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(fid)}"]`)
            const macro = el?.querySelector('.egd-entity-frame-macro-stack')
            const summary = el?.querySelector('.egd-entity-frame-summary')
            return {
              fid,
              dataCollapsed: el?.getAttribute('data-collapsed') || null,
              dataHasLayerDesc: el?.getAttribute('data-has-layer-desc') || null,
              macroHidden: macro ? macro.hidden : null,
              summaryHidden: summary ? summary.hidden : null,
              summaryText: (summary?.textContent || '').trim(),
            }
          })
          return { actualZoom: Number(window.__egdesk.state.zoom), visibleProxies, clusterDots, frames }
        }, z, [FRAME_ALPHA, FRAME_BETA])

        assert.ok(Math.abs(zSnap.actualZoom - z) < 0.02, `Expected zoom ~${z}, got ${zSnap.actualZoom}`)
        assert.equal(zSnap.visibleProxies, 0, `0 visible semantic proxies allowed at zoom ${z}`)
        assert.equal(zSnap.clusterDots, 0, `0 semantic clusters allowed at zoom ${z}`)
        assert.equal(zSnap.frames[0].dataCollapsed, 'true', `w69-frame-alpha must stay collapsed at ${z}x`)
        assert.equal(zSnap.frames[0].macroHidden, true, `w69-frame-alpha macro-stack must stay hidden at ${z}x`)
        assert.equal(zSnap.frames[0].summaryText, ALPHA_DESC, `w69-frame-alpha must show distinct higher-layer description at ${z}x`)
        assert.equal(zSnap.frames[1].dataCollapsed, 'true', `w69-frame-beta must stay collapsed at ${z}x`)
        assert.equal(zSnap.frames[1].macroHidden, true, `w69-frame-beta macro-stack must stay hidden at ${z}x`)
        assert.equal(zSnap.frames[1].summaryText, BETA_DESC, `w69-frame-beta must show distinct higher-layer description at ${z}x`)
      }

      // Drag-vs-Click (P1-6):
      //  (a) Sub-4px jitter (+2px, +1px) on collapsed w69-frame-alpha MUST NOT shift frame position (dx===0, dy===0)
      //  (b) Genuine drag (+24px, +16px) + immediate click MUST move frame cleanly (dx>=20, dy>=12) AND stay collapsed!
      const dragVsClickResult = await firefox.callChrome(async (frameId) => {
        const nextFrame = () => new Promise(r => requestAnimationFrame(r))
        const frameEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(frameId)}"]`)
        const summaryEl = frameEl?.querySelector('.egd-entity-frame-summary')
        if (!frameEl || !summaryEl) throw new Error(`Missing collapsed frame or summary for ${frameId}`)

        const getBounds = () => {
          const f = window.__egdesk.state.entityFrames.getFrame(frameId)
          return { x: Math.round(f.bounds.x), y: Math.round(f.bounds.y) }
        }
        const rect1 = summaryEl.getBoundingClientRect()
        const sx1 = Math.round(rect1.left + Math.min(60, rect1.width * 0.4))
        const sy1 = Math.round(rect1.top + rect1.height * 0.5)

        // (a) Jitter (+2px, +1px)
        const beforeJitter = getBounds()
        summaryEl.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, button: 0, buttons: 1,
          clientX: sx1, clientY: sy1, pointerId: 11, pointerType: 'mouse', isPrimary: true,
        }))
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, cancelable: true, button: 0, buttons: 1,
          clientX: sx1 + 2, clientY: sy1 + 1, pointerId: 11, pointerType: 'mouse', isPrimary: true,
        }))
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true, button: 0, buttons: 0,
          clientX: sx1 + 2, clientY: sy1 + 1, pointerId: 11, pointerType: 'mouse', isPrimary: true,
        }))
        await nextFrame()
        const afterJitter = getBounds()
        const jitterDx = afterJitter.x - beforeJitter.x
        const jitterDy = afterJitter.y - beforeJitter.y
        const justDraggedAfterJitter = frameEl.dataset?.egdJustDragged || null

        // (b) Genuine drag (+24px, +16px) + immediate click
        const beforeDrag = getBounds()
        const rect2 = summaryEl.getBoundingClientRect()
        const sx2 = Math.round(rect2.left + Math.min(60, rect2.width * 0.4))
        const sy2 = Math.round(rect2.top + rect2.height * 0.5)

        summaryEl.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, button: 0, buttons: 1,
          clientX: sx2, clientY: sy2, pointerId: 12, pointerType: 'mouse', isPrimary: true,
        }))
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, cancelable: true, button: 0, buttons: 1,
          clientX: sx2 + 24, clientY: sy2 + 16, pointerId: 12, pointerType: 'mouse', isPrimary: true,
        }))
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true, button: 0, buttons: 0,
          clientX: sx2 + 24, clientY: sy2 + 16, pointerId: 12, pointerType: 'mouse', isPrimary: true,
        }))
        const justDraggedAfterRealDrag = frameEl.dataset?.egdJustDragged || null
        // Immediately fire synthetic click (just like real mouse release after drag)
        summaryEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
        await nextFrame()
        await nextFrame()

        const afterDrag = getBounds()
        return {
          jitterDx,
          jitterDy,
          justDraggedAfterJitter,
          dragDx: afterDrag.x - beforeDrag.x,
          dragDy: afterDrag.y - beforeDrag.y,
          justDraggedAfterRealDrag,
          collapsedAfterDragClick: frameEl.getAttribute('data-collapsed'),
        }
      }, FRAME_ALPHA)

      assert.equal(dragVsClickResult.jitterDx, 0, `Jitter (+2px,+1px) MUST NOT shift frame X (got ${dragVsClickResult.jitterDx})`)
      assert.equal(dragVsClickResult.jitterDy, 0, `Jitter (+2px,+1px) MUST NOT shift frame Y (got ${dragVsClickResult.jitterDy})`)
      assert.equal(dragVsClickResult.justDraggedAfterJitter, null, 'Jitter must NOT set egdJustDragged')
      assert.ok(dragVsClickResult.dragDx >= 20, `Genuine drag (+24px) must move frame X >= 20 (got ${dragVsClickResult.dragDx})`)
      assert.ok(dragVsClickResult.dragDy >= 12, `Genuine drag (+16px) must move frame Y >= 12 (got ${dragVsClickResult.dragDy})`)
      assert.equal(dragVsClickResult.justDraggedAfterRealDrag, '1', 'Genuine drag must set egdJustDragged="1"')
      assert.equal(
        dragVsClickResult.collapsedAfterDragClick,
        'true',
        'Suppressed click immediately after genuine drag MUST keep frame collapsed',
      )

      // Action-Only Expand + Keyboard Focus (P2-7c):
      // Wait 300ms for 260ms drag-suppression window to clear -> expand w69-frame-alpha via keyboard Enter
      // -> assert document.activeElement moves inside w69-frame-alpha onto its collapseBtn ('접기')!
      // Then click w69-frame-beta to expand it too.
      const expandAndFocusResult = await firefox.callChrome(async (alphaId, betaId) => {
        await new Promise(r => setTimeout(r, 300))
        const alphaEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(alphaId)}"]`)
        const betaEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(betaId)}"]`)
        if (!alphaEl || !betaEl) throw new Error('Missing alpha or beta frame element')

        const justDraggedAfterWait = alphaEl.dataset?.egdJustDragged || null
        alphaEl.focus()
        const activeBeforeEnter = document.activeElement === alphaEl
        alphaEl.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter', code: 'Enter', bubbles: true, cancelable: true,
        }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        const alphaCollapseBtn = alphaEl.querySelector('.egd-entity-frame-collapse-btn')
        const activeEl = document.activeElement
        const focusInsideAlpha = Boolean(activeEl && alphaEl.contains(activeEl))
        const focusOnCollapseBtn = activeEl === alphaCollapseBtn
        const alphaCollapseBtnText = (alphaCollapseBtn?.textContent || '').trim()
        const alphaCollapsedAfterEnter = alphaEl.getAttribute('data-collapsed')

        // Now expand w69-frame-beta via non-drag click on its summary body
        const betaSummary = betaEl.querySelector('.egd-entity-frame-summary')
        if (!betaSummary) throw new Error('Missing beta summaryEl')
        delete betaEl.dataset.egdJustDragged
        delete betaEl.dataset.egdJustDraggedAt
        betaSummary.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

        return {
          justDraggedAfterWait,
          activeBeforeEnter,
          alphaCollapsedAfterEnter,
          focusInsideAlpha,
          focusOnCollapseBtn,
          alphaCollapseBtnText,
          betaCollapsedAfterClick: betaEl.getAttribute('data-collapsed'),
          expandedStack: [...(window.__egdesk.state.expandedByActionFrameIds || [])],
        }
      }, FRAME_ALPHA, FRAME_BETA)

      assert.equal(expandAndFocusResult.justDraggedAfterWait, null, 'egdJustDragged must clear cleanly after 260ms')
      assert.equal(expandAndFocusResult.activeBeforeEnter, true, 'Collapsed w69-frame-alpha must be keyboard-focusable (tabindex="0")')
      assert.equal(expandAndFocusResult.alphaCollapsedAfterEnter, 'false', 'Keyboard Enter must expand w69-frame-alpha')
      assert.equal(expandAndFocusResult.focusInsideAlpha, true, 'P2-7c: document.activeElement MUST move inside expanded w69-frame-alpha')
      assert.equal(expandAndFocusResult.focusOnCollapseBtn, true, 'P2-7c: document.activeElement MUST land on collapseBtn (접기)')
      assert.equal(expandAndFocusResult.alphaCollapseBtnText, '접기')
      assert.equal(expandAndFocusResult.betaCollapsedAfterClick, 'false', 'Clicking w69-frame-beta must expand it')
      assert.deepEqual(
        expandAndFocusResult.expandedStack.slice(-2),
        [FRAME_ALPHA, FRAME_BETA],
        `expandedByActionFrameIds must record LIFO stack [alpha, beta] (got ${JSON.stringify(expandAndFocusResult.expandedStack)})`,
      )

      // Korean IME Escape Guard + Multi-Frame Escape LIFO (P1-7):
      const imeAndLifoResult = await firefox.callChrome(async (alphaId, betaId, memoId) => {
        const nextFrame = () => new Promise(r => requestAnimationFrame(r))
        const alphaEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(alphaId)}"]`)
        const betaEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(betaId)}"]`)
        const ta = document.getElementById(memoId)?.querySelector('textarea')
        if (!alphaEl || !betaEl || !ta) throw new Error('Missing frames or memo textarea for IME guard')

        // 1) Focus <textarea>, start Korean IME composition, dispatch Escape with isComposing: true (and active textarea)
        ta.focus()
        ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'ㅎ' }))
        const imeEscEv = new KeyboardEvent('keydown', {
          key: 'Escape', code: 'Escape', isComposing: true, bubbles: true, cancelable: true,
        })
        ta.dispatchEvent(imeEscEv)
        await nextFrame()
        const afterImeEsc = {
          activeTag: document.activeElement?.tagName?.toLowerCase() || null,
          alpha: alphaEl.getAttribute('data-collapsed'),
          beta: betaEl.getAttribute('data-collapsed'),
        }

        // Also dispatch non-composing Escape while <textarea> is still focused
        ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '한' }))
        ta.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
        }))
        await nextFrame()
        const afterTextareaEsc = {
          alpha: alphaEl.getAttribute('data-collapsed'),
          beta: betaEl.getAttribute('data-collapsed'),
        }

        // 2) Blur back to canvas viewport
        ta.blur()
        const viewport = document.getElementById('egd-canvas-viewport') || document.body
        viewport.focus?.({ preventScroll: true })
        await nextFrame()

        // 3) Escape #1 -> ONLY w69-frame-beta folds back; w69-frame-alpha STAYS expanded!
        viewport.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
        }))
        await nextFrame()
        await nextFrame()
        const afterEsc1 = {
          alpha: alphaEl.getAttribute('data-collapsed'),
          beta: betaEl.getAttribute('data-collapsed'),
          stack: [...(window.__egdesk.state.expandedByActionFrameIds || [])],
        }

        // 4) Escape #2 -> w69-frame-alpha folds back!
        viewport.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
        }))
        await nextFrame()
        await nextFrame()
        const afterEsc2 = {
          alpha: alphaEl.getAttribute('data-collapsed'),
          beta: betaEl.getAttribute('data-collapsed'),
          stack: [...(window.__egdesk.state.expandedByActionFrameIds || [])],
        }

        return { afterImeEsc, afterTextareaEsc, afterEsc1, afterEsc2 }
      }, FRAME_ALPHA, FRAME_BETA, ALPHA_MEMO_ID)

      assert.equal(imeAndLifoResult.afterImeEsc.activeTag, 'textarea')
      assert.equal(imeAndLifoResult.afterImeEsc.alpha, 'false', 'IME composing Escape must keep w69-frame-alpha expanded')
      assert.equal(imeAndLifoResult.afterImeEsc.beta, 'false', 'IME composing Escape must keep w69-frame-beta expanded')
      assert.equal(imeAndLifoResult.afterTextareaEsc.alpha, 'false', 'Active textarea Escape must keep w69-frame-alpha expanded')
      assert.equal(imeAndLifoResult.afterTextareaEsc.beta, 'false', 'Active textarea Escape must keep w69-frame-beta expanded')
      assert.equal(imeAndLifoResult.afterEsc1.beta, 'true', 'P1-7 Escape #1 MUST fold top LIFO frame w69-frame-beta')
      assert.equal(imeAndLifoResult.afterEsc1.alpha, 'false', 'P1-7 Escape #1 MUST keep w69-frame-alpha expanded')
      assert.deepEqual(imeAndLifoResult.afterEsc1.stack, [FRAME_ALPHA])
      assert.equal(imeAndLifoResult.afterEsc2.alpha, 'true', 'P1-7 Escape #2 MUST fold remaining w69-frame-alpha')
      assert.equal(imeAndLifoResult.afterEsc2.beta, 'true')
      assert.deepEqual(imeAndLifoResult.afterEsc2.stack, [])

      telemetry.scenario1 = {
        jitterDelta: { dx: dragVsClickResult.jitterDx, dy: dragVsClickResult.jitterDy },
        realDragDelta: { dx: dragVsClickResult.dragDx, dy: dragVsClickResult.dragDy },
        collapsedAfterDragClick: dragVsClickResult.collapsedAfterDragClick,
        enterFocusOnCollapseBtn: expandAndFocusResult.focusOnCollapseBtn,
        imeEscapeGuarded: imeAndLifoResult.afterImeEsc.alpha === 'false' && imeAndLifoResult.afterImeEsc.beta === 'false',
        escapeLifoStep1: imeAndLifoResult.afterEsc1,
        escapeLifoStep2: imeAndLifoResult.afterEsc2,
      }
      })

      // ======================================================================
      // SCENARIO 2 — Multi-Board Isolation (P1-7)
      //              + Card Collapse rectOf / Connector Cache Invalidation (P1-1)
      // ======================================================================

      const BOARD_A_ID = 'desk-w69-a'
      const BOARD_B_ID = 'desk-w69-b'
      const BOARD_B_MEMO_ID = 'w69-board-b-memo'

      await t.test('Scenario 2: Multi-Board Isolation (P1-7) & Card Collapse Cache Invalidation (P1-1)', async () => {

      const rBoardBMemo = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'memo',
        id: BOARD_B_MEMO_ID,
        text: '보드 B 격리 검증 카드: 보드 A에서 펼친 프레임 스택이 전파되지 않아야 합니다.',
        geometry: { x: 1480, y: 120, width: 280, height: 160 },
        autoAvoidOverlap: false,
      })
      assert.equal(rBoardBMemo.status, 200, `annotate Board B memo failed: ${rBoardBMemo.text}`)

      const multiBoardResult = await firefox.callChrome(async (boardAId, boardBId, alphaId, alphaMemoId, alphaKpiId, boardBMemoId) => {
        const nextFrame = () => new Promise(r => requestAnimationFrame(r))

        // Create real Board A (desk-w69-a) and Board B (desk-w69-b) via agenda.create
        const snapA = window.__egdesk.agenda.create({
          agendaId: boardAId,
          title: 'Wave 69 보드 A',
          memberIds: [alphaMemoId, alphaKpiId],
        })
        if (!snapA) throw new Error('Failed to create Board A (desk-w69-a)')
        const snapB = window.__egdesk.agenda.create({
          agendaId: boardBId,
          title: 'Wave 69 보드 B',
          memberIds: [boardBMemoId],
        })
        if (!snapB) throw new Error('Failed to create Board B (desk-w69-b)')

        // Activate Board A -> expand w69-frame-alpha on Board A
        window.__egdesk.boards.open(boardAId)
        await nextFrame()
        const activeOnA = window.__egdesk.state.agenda.activeAgendaId

        const alphaEl = document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(alphaId)}"]`)
        const alphaSummary = alphaEl?.querySelector('.egd-entity-frame-summary')
        if (!alphaEl || !alphaSummary) throw new Error('Missing alpha frame on Board A')
        delete alphaEl.dataset.egdJustDragged
        delete alphaEl.dataset.egdJustDraggedAt
        alphaSummary.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
        await nextFrame()
        const stackBeforeSwitch = [...(window.__egdesk.state.expandedByActionFrameIds || [])]

        // Switch to Board B -> assert expandedByActionFrameIds is empty!
        window.__egdesk.boards.open(boardBId)
        await nextFrame()
        await nextFrame()
        const activeOnB = window.__egdesk.state.agenda.activeAgendaId
        const stackOnB = [...(window.__egdesk.state.expandedByActionFrameIds || [])]

        // Verify Board B renders cleanly at Pure Figma Zoom 0.50x and 1.00x
        const zoomChecksB = []
        for (const z of [0.50, 1.00]) {
          window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: z }, { immediate: true })
          try { window.__egdesk.state.refreshSemanticProjections?.() } catch {}
          await nextFrame()
          await nextFrame()
          const bCard = document.getElementById(boardBMemoId)
          zoomChecksB.push({
            zoom: Number(window.__egdesk.state.zoom),
            visibleProxies: Array.from(document.querySelectorAll('.egd-semantic-proxy')).filter(el => !el.hidden).length,
            clusterDots: document.querySelectorAll('.egd-semantic-cluster').length,
            bCardSemanticLevel: bCard?.getAttribute('data-egd-semantic-level') || null,
            bCardVisible: Boolean(bCard && !bCard.hidden && bCard.getBoundingClientRect().width > 20),
          })
        }

        // Switch back to Board A -> verify Board A renders cleanly
        window.__egdesk.boards.open(boardAId)
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1.0 }, { immediate: true })
        await nextFrame()
        await nextFrame()
        const activeBackOnA = window.__egdesk.state.agenda.activeAgendaId
        const alphaStillPresent = Boolean(document.querySelector(`.egd-entity-frame[data-frame-id="${CSS.escape(alphaId)}"]`))

        return {
          activeOnA,
          stackBeforeSwitch,
          activeOnB,
          stackOnB,
          zoomChecksB,
          activeBackOnA,
          alphaStillPresent,
        }
      }, BOARD_A_ID, BOARD_B_ID, FRAME_ALPHA, ALPHA_MEMO_ID, ALPHA_KPI_ID, BOARD_B_MEMO_ID)

      assert.equal(multiBoardResult.activeOnA, BOARD_A_ID)
      assert.ok(multiBoardResult.stackBeforeSwitch.includes(FRAME_ALPHA), 'w69-frame-alpha must be tracked before switching boards')
      assert.equal(multiBoardResult.activeOnB, BOARD_B_ID)
      assert.deepEqual(
        multiBoardResult.stackOnB,
        [],
        `P1-7: Switching to Board B MUST clear expandedByActionFrameIds (got ${JSON.stringify(multiBoardResult.stackOnB)})`,
      )
      for (const zc of multiBoardResult.zoomChecksB) {
        assert.equal(zc.visibleProxies, 0, `Board B must have 0 semantic proxies at zoom ${zc.zoom}`)
        assert.equal(zc.clusterDots, 0, `Board B must have 0 semantic clusters at zoom ${zc.zoom}`)
        assert.equal(zc.bCardSemanticLevel, 'detail', `Board B card must stay detail at zoom ${zc.zoom}`)
        assert.equal(zc.bCardVisible, true, `Board B card must render cleanly at zoom ${zc.zoom}`)
      }
      assert.equal(multiBoardResult.activeBackOnA, BOARD_A_ID)
      assert.equal(multiBoardResult.alphaStillPresent, true)

      // Card Collapse rectOf / Connector Cache Invalidation (P1-1) on Board A:
      const COLLAPSE_TARGET_ID = 'w69-collapse-target-memo'
      const rCollapseTarget = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'memo',
        id: COLLAPSE_TARGET_ID,
        text: '카드 접기 커넥터 앵커 검증 대상 메모',
        geometry: { x: 740, y: 540, width: 260, height: 140 },
        autoAvoidOverlap: false,
      })
      assert.equal(rCollapseTarget.status, 200)

      const collapseCardId = await firefox.callChrome(async () => {
        const card = window.__egdesk.cardRuntime.openSettingsCard()
        if (!card || !card.id || typeof card._setWindowCollapsed !== 'function') {
          throw new Error('openSettingsCard did not return a collapsible desk window card')
        }
        card.style.left = '740px'
        card.style.top = '120px'
        card.style.width = '320px'
        card.style.height = '320px'
        card._egdRectSizeDirty = true
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return card.id
      })

      const COLLAPSE_CONN_ID = 'w69-conn-collapse-probe'
      const rCollapseConn = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/connect', {
        id: COLLAPSE_CONN_ID,
        from: { kind: 'card', id: collapseCardId, side: 'bottom' },
        to: { kind: 'card', id: COLLAPSE_TARGET_ID, side: 'top' },
        label: '접기 앵커 검증',
        state: 'active',
      })
      assert.equal(rCollapseConn.status, 200, `connect collapse probe failed: ${rCollapseConn.text}`)

      const collapseAudit = await firefox.callChrome(async (cardId, connId) => {
        const nextFrame = () => new Promise(r => requestAnimationFrame(r))
        const card = document.getElementById(cardId)
        if (!card || typeof card._setWindowCollapsed !== 'function') throw new Error('Missing collapse probe card')

        const readStartY = () => {
          window.__egdesk.state.canvasConnectors?.syncAll?.()
          const d = document.querySelector(`.egd-desk-connector-group[data-connector-id="${CSS.escape(connId)}"] .egd-desk-connector-path`)?.getAttribute('d') || ''
          const m = /^M\s+([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)/.exec(d)
          return m ? Number(m[2]) : null
        }

        await nextFrame()
        await nextFrame()
        const expandedHeight = Math.round(card.getBoundingClientRect().height)
        const expandedAnchorY = readStartY()

        // Collapse card (toggles .egd-card-collapsed + sets _egdRectSizeDirty = true + syncs connectors)
        card._setWindowCollapsed(true)
        const dirtyAfterCollapse = Boolean(card._egdRectSizeDirty)
        await nextFrame()
        await nextFrame()
        const collapsedClassOn = card.classList.contains('egd-card-collapsed')
        const collapsedHeight = Math.round(card.getBoundingClientRect().height)
        const collapsedAnchorY = readStartY()

        // Uncollapse card -> verify height & connector anchor Y restore cleanly
        card._setWindowCollapsed(false)
        const dirtyAfterUncollapse = Boolean(card._egdRectSizeDirty)
        await nextFrame()
        await nextFrame()
        const collapsedClassOff = !card.classList.contains('egd-card-collapsed')
        const restoredHeight = Math.round(card.getBoundingClientRect().height)
        const restoredAnchorY = readStartY()

        // Clean up temporary probe card & connector + Board B memo before Scenario 3 light screenshot
        try { window.__egdesk.state.canvasConnectors?.remove?.(connId) } catch {}
        try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
        const targetEl = document.getElementById('w69-collapse-target-memo')
        if (targetEl) { try { window.__egdesk.cardRuntime.closeCard(targetEl) } catch {} }
        await nextFrame()

        return {
          expandedHeight,
          expandedAnchorY,
          dirtyAfterCollapse,
          collapsedClassOn,
          collapsedHeight,
          collapsedAnchorY,
          dirtyAfterUncollapse,
          collapsedClassOff,
          restoredHeight,
          restoredAnchorY,
        }
      }, collapseCardId, COLLAPSE_CONN_ID)

      assert.equal(collapseAudit.collapsedClassOn, true, 'Collapsing card must apply .egd-card-collapsed')
      assert.equal(collapseAudit.dirtyAfterCollapse, true, 'P1-1: Collapsing card must set _egdRectSizeDirty = true')
      assert.ok(
        collapseAudit.collapsedHeight < collapseAudit.expandedHeight - 120,
        `Collapsed card height (${collapseAudit.collapsedHeight}px) must drop sharply below expanded height (${collapseAudit.expandedHeight}px)`,
      )
      assert.ok(
        Number.isFinite(collapseAudit.expandedAnchorY) && Number.isFinite(collapseAudit.collapsedAnchorY),
        `Connector anchor Y must be numeric (expanded=${collapseAudit.expandedAnchorY}, collapsed=${collapseAudit.collapsedAnchorY})`,
      )
      assert.ok(
        collapseAudit.collapsedAnchorY < collapseAudit.expandedAnchorY - 120,
        `P1-1: Connector bottom anchor Y (${collapseAudit.collapsedAnchorY}) MUST immediately reflect collapsed height (was ${collapseAudit.expandedAnchorY})`,
      )
      assert.equal(collapseAudit.collapsedClassOff, true, 'Uncollapsing card must remove .egd-card-collapsed')
      assert.equal(collapseAudit.dirtyAfterUncollapse, true, 'P1-1: Uncollapsing card must set _egdRectSizeDirty = true')
      assert.ok(
        Math.abs(collapseAudit.restoredHeight - collapseAudit.expandedHeight) <= 4,
        `Uncollapsed card height (${collapseAudit.restoredHeight}px) must restore to expanded height (${collapseAudit.expandedHeight}px)`,
      )
      assert.ok(
        Math.abs(collapseAudit.restoredAnchorY - collapseAudit.expandedAnchorY) <= 4,
        `Uncollapsed connector anchor Y (${collapseAudit.restoredAnchorY}) must restore to expanded anchor Y (${collapseAudit.expandedAnchorY})`,
      )

      telemetry.scenario2 = {
        boardSwitchClearedExpandedStack: multiBoardResult.stackOnB.length === 0,
        boardBZoomChecks: multiBoardResult.zoomChecksB,
        collapseHeights: {
          expanded: collapseAudit.expandedHeight,
          collapsed: collapseAudit.collapsedHeight,
          restored: collapseAudit.restoredHeight,
        },
        collapseConnectorAnchorY: {
          expanded: collapseAudit.expandedAnchorY,
          collapsed: collapseAudit.collapsedAnchorY,
          restored: collapseAudit.restoredAnchorY,
        },
      }
      })

      // ======================================================================
      // SCENARIO 3 — Living VPC Mid-Debounce Search Race (P1-2),
      //              Receipts order=asc Filter Preservation (P1-5),
      //              & Purged VPC Provenance Toast Styling (P1-8)
      //              + Screenshot #1 (`1440x900` Light)
      // ======================================================================

      const VPC_A = 'vpc:w69-a'
      const VPC_B = 'vpc:w69-b'
      const VPC_PURGED = 'vpc:w69-purged'
      const PURGED_CONCEPT_LABEL = 'Wave69 출처 토스트 검증 개념'
      const PURGED_FACT_LABEL = '정리된 가상 PC 출처 사실'
      const PURGED_FACT_TEXT = 'vpc:w69-purged에서 제안 승인된 사실 (출처 정리 토스트 검증)'
      let purgedConceptId = null

      await t.test('Scenario 3a & 3b: Living VPC Mid-Debounce Search Race (P1-2) & Receipts order=asc Filter Preservation (P1-5)', async () => {

      for (const sess of [
        { vpcId: VPC_A, label: '알파 가상 PC' },
        { vpcId: VPC_B, label: '베타 가상 PC' },
        { vpcId: VPC_PURGED, label: '정리 예정 가상 PC' },
      ]) {
        const cRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
          vpcId: sess.vpcId,
          label: sess.label,
          agentProfileId: 'gemini-w69',
          computeAccount: { provider: 'local:codex' },
          lease: {
            allowTools: ['file_read', 'board_read', 'ontology_read', 'ontology_propose'],
            allowPaths: [tempFixtureRoot],
            allowOntologyScopes: ['project'],
          },
        })
        assert.equal(cRes.status, 201, `Create ${sess.vpcId} failed: ${cRes.text}`)
      }

      // Seed isolated threads & chronological file_read receipts on vpc:w69-a (1st) and vpc:w69-b (2nd)
      const feedARes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_A)}/chat/feed-turn`,
        {
          title: '알파 전용 검색 스레드',
          prompt: '알파 리스 문서를 확인해 주세요.',
          tool: 'file_read',
          params: { path: alphaFixtureFile },
          leaseRevision: 1,
        },
      )
      assert.equal(feedARes.status, 201, `feed-turn on vpc:w69-a failed: ${feedARes.text}`)

      await new Promise(r => setTimeout(r, 45))

      const feedBRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_B)}/chat/feed-turn`,
        {
          title: '베타 유지 스레드',
          prompt: '베타 리스 문서를 확인하고 스레드를 유지해 주세요.',
          tool: 'file_read',
          params: { path: betaFixtureFile },
          leaseRevision: 1,
        },
      )
      assert.equal(feedBRes.status, 201, `feed-turn on vpc:w69-b failed: ${feedBRes.text}`)

      // Seed an Ontology fact sourced from vpc:w69-purged (propose -> approve), which also adds an
      // ontology_propose_approve receipt so the tool=file_read filter proves real server-side filtering!
      const propPurgedRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_PURGED)}/ontology/propose`,
        {
          reviewMode: 'queue',
          leaseRevision: 1,
          fact: {
            newConcept: {
              label: PURGED_CONCEPT_LABEL,
              body: '출처 가상 PC 정리 후 토스트 스타일과 대비를 검증하기 위한 개념',
            },
            label: PURGED_FACT_LABEL,
            text: PURGED_FACT_TEXT,
          },
        },
      )
      assert.equal(propPurgedRes.status, 202, `Queue proposal on vpc:w69-purged failed: ${propPurgedRes.text}`)
      const purgedProposalId = propPurgedRes.json?.proposal?.proposalId
      assert.ok(purgedProposalId)

      const approvePurgedRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        `/v1/vpc/proposals/${encodeURIComponent(purgedProposalId)}/approve`,
        {},
      )
      assert.equal(approvePurgedRes.status, 200, `Approve proposal on vpc:w69-purged failed: ${approvePurgedRes.text}`)

      const graphRes = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/ontology/graph', undefined, ontologyHeaders)
      assert.equal(graphRes.status, 200)
      const purgedFactNode = (graphRes.json?.nodes || []).find(
        n => String(n?.value || n?.body || n?.label || '').includes(PURGED_FACT_TEXT),
      )
      const purgedConceptNode = (graphRes.json?.nodes || []).find(
        n => n?.id !== purgedFactNode?.id && String(n?.label || '').includes(PURGED_CONCEPT_LABEL),
      )
      purgedConceptId = purgedFactNode?.about || purgedConceptNode?.id || null
      assert.ok(purgedConceptId, 'Must resolve purgedConceptId from /ontology/graph')

      // 3a. Mid-Debounce Search Race (P1-2):
      // Sync rail pills, open VPC A chat drawer, wait for "알파 전용 검색 스레드"
      await firefox.callChrome(async (vpcAId) => {
        await window.__egdesk.state.vpcHost.syncFromBridge()
        await new Promise(r => requestAnimationFrame(r))
        const pillA = document.querySelector(`#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="${CSS.escape(vpcAId)}"]`)
        if (!pillA) throw new Error(`Missing rail pill for ${vpcAId}`)
        pillA.click()
        await new Promise(r => requestAnimationFrame(r))
        const hud = document.getElementById('egd-hud')
        if (hud?.classList.contains('egd-hud-hidden')) {
          const dockChatBtn = document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')
          if (!dockChatBtn) throw new Error('Missing #egd-dock chat button')
          dockChatBtn.click()
        }
      }, VPC_A)

      await waitUntil(async () => {
        return firefox.callChrome((vpcAId) => {
          const overlay = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${CSS.escape(vpcAId)}"]`)
          const searchInput = overlay?.querySelector('.egd-vpc-chat-search-input')
          const items = Array.from(overlay?.querySelectorAll('.egd-vpc-chat-thread-title') || []).map(el => (el.textContent || '').trim())
          if (!overlay || !searchInput || !items.some(t => t.includes('알파 전용 검색 스레드'))) return null
          return { items }
        }, VPC_A)
      }, { timeoutMs: 15000, intervalMs: 100, label: 'VPC A chat drawer shows 알파 전용 검색 스레드' })

      // Type nonexistent search query into VPC A search box (starting 120ms debounce)
      // and IMMEDIATELY (< 50ms) switch active host to VPC B!
      const raceDispatch = await firefox.callChrome((vpcAId, vpcBId) => {
        window.__w69NetworkLog = []
        const overlayA = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${CSS.escape(vpcAId)}"]`)
        const searchInput = overlayA?.querySelector('.egd-vpc-chat-search-input')
        const pillB = document.querySelector(`#egd-desk-rail .egd-vpc-host-pill-btn[data-vpc-host-id="${CSS.escape(vpcBId)}"]`)
        if (!searchInput || !pillB) throw new Error('Missing VPC A searchInput or VPC B rail pill')
        searchInput.focus()
        searchInput.value = '존재하지않는검색어XYZ'
        const t0 = performance.now()
        searchInput.dispatchEvent(new Event('input', { bubbles: true }))
        pillB.click()
        const switchDeltaMs = Math.round((performance.now() - t0) * 100) / 100
        return { switchDeltaMs }
      }, VPC_A, VPC_B)

      assert.ok(raceDispatch.switchDeltaMs < 50, `Host switch must occur < 50ms after input event (got ${raceDispatch.switchDeltaMs}ms)`)

      // Wait 350ms (well past 120ms debounce window) -> assert VPC B still shows "베타 유지 스레드"
      // and ZERO stale search requests containing 존재하지않는검색어XYZ were ever dispatched!
      await new Promise(r => setTimeout(r, 350))

      const afterDebounceRace = await waitUntil(async () => {
        return firefox.callChrome((vpcBId) => {
          const overlayB = document.querySelector(`#egd-hud-vpc-body .egd-vpc-chat-overlay[data-vpc-host-id="${CSS.escape(vpcBId)}"]`)
          const titles = Array.from(overlayB?.querySelectorAll('.egd-vpc-chat-thread-title') || []).map(el => (el.textContent || '').trim())
          if (!overlayB || titles.length === 0) return null
          const staleSearchReqs = (window.__w69NetworkLog || []).filter(e =>
            decodeURIComponent(String(e.url || '')).includes('존재하지않는검색어XYZ'),
          )
          return {
            activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
            overlayHost: overlayB.getAttribute('data-vpc-host-id'),
            titles,
            staleSearchReqs,
          }
        }, VPC_B)
      }, { timeoutMs: 10000, intervalMs: 100, label: 'VPC B thread list preserved after cancelled VPC A debounce' })

      assert.equal(afterDebounceRace.activeHost, VPC_B)
      assert.equal(afterDebounceRace.overlayHost, VPC_B)
      assert.ok(
        afterDebounceRace.titles.some(t => t.includes('베타 유지 스레드')),
        `P1-2: VPC B thread list MUST still show "베타 유지 스레드" (got ${JSON.stringify(afterDebounceRace.titles)})`,
      )
      assert.deepEqual(
        afterDebounceRace.staleSearchReqs,
        [],
        `P1-2: Cancelled VPC A search timer MUST NOT fire any network request (got ${JSON.stringify(afterDebounceRace.staleSearchReqs)})`,
      )

      // 3b. Receipts order=asc Filter Preservation (P1-5):
      await firefox.callChrome(async () => {
        await window.__egdesk.state.vpcHost.openManager({ tab: 'receipts' })
      })

      await waitUntil(async () => {
        return firefox.callChrome(() => {
          const rows = Array.from(document.querySelectorAll('.egd-vpc-manager-panel .egd-vpc-receipts-table tbody tr'))
          const orderSel = document.querySelector('.egd-vpc-receipts-order-filter')
          const toolSel = document.querySelector('.egd-vpc-receipts-tool-filter')
          if (!orderSel || !toolSel || rows.length < 3) return null
          return { rowCount: rows.length }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Manager Receipts tab loaded >= 3 receipts' })

      // Select 'asc' ("기록순") + filter tool='file_read'
      const receiptsAscSelectMeta = await firefox.callChrome(async () => {
        window.__w69NetworkLog = []
        const orderSel = document.querySelector('.egd-vpc-receipts-order-filter')
        const toolSel = document.querySelector('.egd-vpc-receipts-tool-filter')
        if (!orderSel || !toolSel) throw new Error('Missing receipts order or tool filter select')
        const ascOpt = Array.from(orderSel.options).find(o => o.value === 'asc')
        if (!ascOpt) throw new Error('Missing asc option in .egd-vpc-receipts-order-filter')
        orderSel.value = 'asc'
        orderSel.dispatchEvent(new Event('change', { bubbles: true }))
        await new Promise(r => setTimeout(r, 80))
        const fileReadOpt = Array.from(toolSel.options).find(o => o.value === 'file_read')
        if (!fileReadOpt) throw new Error('Missing file_read option in .egd-vpc-receipts-tool-filter')
        toolSel.value = 'file_read'
        toolSel.dispatchEvent(new Event('change', { bubbles: true }))
        return { ascLabel: (ascOpt.textContent || '').trim() }
      })
      assert.equal(receiptsAscSelectMeta.ascLabel, '기록순')

      const receiptsAscFiltered = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const reqs = (window.__w69NetworkLog || []).filter(
            e => e.method === 'GET' && e.url.includes('/v1/vpc/receipts') && e.url.includes('tool=file_read'),
          )
          const rows = Array.from(document.querySelectorAll('.egd-vpc-manager-panel .egd-vpc-receipts-table tbody tr'))
          if (reqs.length === 0 || rows.length !== 2) return null
          const parsed = rows.map(tr => {
            const tds = Array.from(tr.querySelectorAll('td'))
            return {
              time: tds[0]?.textContent?.trim() || '',
              vpcId: tds[1]?.textContent?.trim() || '',
              tool: tds[2]?.textContent?.trim() || '',
              target: tds[6]?.textContent?.trim() || '',
            }
          })
          return {
            lastUrl: reqs[reqs.length - 1].url,
            orderSelValue: document.querySelector('.egd-vpc-receipts-order-filter')?.value || null,
            rows: parsed,
          }
        })
      }, { timeoutMs: 15000, intervalMs: 120, label: 'Receipts filtered by tool=file_read with order=asc' })

      assert.ok(
        receiptsAscFiltered.lastUrl.includes('order=asc'),
        `P1-5: Receipts request MUST include order=asc when 기록순 + tool=file_read active (got ${receiptsAscFiltered.lastUrl})`,
      )
      assert.equal(
        receiptsAscFiltered.lastUrl.includes('order=desc'),
        false,
        `P1-5: Receipts request MUST NOT flip to order=desc (got ${receiptsAscFiltered.lastUrl})`,
      )
      assert.equal(receiptsAscFiltered.orderSelValue, 'asc')
      assert.equal(receiptsAscFiltered.rows.length, 2)
      assert.equal(receiptsAscFiltered.rows[0].tool, 'file_read')
      assert.equal(receiptsAscFiltered.rows[1].tool, 'file_read')
      assert.equal(receiptsAscFiltered.rows[0].vpcId, VPC_A, 'P1-5: Row 0 under order=asc must be earliest receipt (vpc:w69-a)')
      assert.equal(receiptsAscFiltered.rows[0].target, 'alpha-first-receipt.md')
      assert.equal(receiptsAscFiltered.rows[1].vpcId, VPC_B, 'P1-5: Row 1 under order=asc must be second receipt (vpc:w69-b)')
      assert.equal(receiptsAscFiltered.rows[1].target, 'beta-second-receipt.md')

      telemetry.scenario3 = {
        searchRaceSwitchDeltaMs: raceDispatch.switchDeltaMs,
        vpcBPreservedTitles: afterDebounceRace.titles,
        staleSearchRequests: afterDebounceRace.staleSearchReqs.length,
        receiptsAscUrl: receiptsAscFiltered.lastUrl,
        receiptsAscOrder: receiptsAscFiltered.rows.map(r => `${r.vpcId}:${r.target}`),
        toast: null,
      }
      })

      // 3c. Purged VPC Provenance Toast Styling & Live Viewport Stacking (P1-8) + Screenshot #1 (`1440x900` Light):
      await t.test('Scenario 3c: Purged VPC Provenance Toast Styling, Unoccluded Viewport Stacking (P1-8) & Screenshot #1 (1440x900 Light)', async () => {
      // Close Manager -> keep expanded w69-frame-alpha at top-left, collapsed w69-frame-beta beside it,
      // open Ontology Map card on purgedConceptId below them, keep VPC B chat drawer open on right!
      await firefox.callChrome(async (subjectId, alphaId, betaId) => {
        document.querySelector('.egd-vpc-manager-close')?.click()
        await new Promise(r => requestAnimationFrame(r))

        // Ensure w69-frame-alpha is expanded and w69-frame-beta is collapsed (showing higher-layer explanation)
        const alphaFrame = window.__egdesk.state.entityFrames?.getFrame?.(alphaId)
        if (alphaFrame?.collapsed) {
          window.__egdesk.state.entityFrames.toggleCollapse(alphaId, false, { reason: 'action-expand-click' })
        }
        const betaFrame = window.__egdesk.state.entityFrames?.getFrame?.(betaId)
        if (betaFrame && !betaFrame.collapsed) {
          window.__egdesk.state.entityFrames.toggleCollapse(betaId, true, { reason: 'action-collapse-click' })
        }
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1.0 }, { immediate: true })

        const ontoCard = window.__egdesk.cardRuntime.openOntologyMapCard({
          subjectId,
          selectedConceptId: subjectId,
        })
        if (!ontoCard) throw new Error('openOntologyMapCard returned null')
        ontoCard.style.left = '88px'
        ontoCard.style.top = '352px'
        ontoCard.style.width = '836px'
        ontoCard.style.height = '446px'
        ontoCard._egdRectSizeDirty = true
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        try { window.__egdesk.state.entityFrames?.syncAll?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, purgedConceptId, FRAME_ALPHA, FRAME_BETA)

      // Wait for Ontology card to render the clickable provenance chip for vpc:w69-purged
      await waitUntil(async () => {
        return firefox.callChrome((factLabel, vpcPurgedId) => {
          const card = document.querySelector('.egd-ontology-card')
          if (!card) return null
          const anyChip = card.querySelector(`.egd-vpc-provenance-chip[data-vpc-origin-host="${CSS.escape(vpcPurgedId)}"]`)
          if (!anyChip) return null
          if (!card.querySelector(`.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip[data-vpc-origin-host="${CSS.escape(vpcPurgedId)}"]`)) {
            const entries = Array.from(card.querySelectorAll('.egd-ontology-human-entry'))
            const match = entries.find(el => String(el.textContent || '').includes(factLabel)) || entries[0]
            if (match) match.click()
            return null
          }
          const provChip = card.querySelector(`.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip[data-vpc-origin-host="${CSS.escape(vpcPurgedId)}"]`)
          if (!provChip) return null
          const rect = provChip.getBoundingClientRect()
          if (rect.width <= 0 || rect.height <= 0) return null
          return { tag: provChip.tagName, status: provChip.getAttribute('data-vpc-provenance-status') }
        }, PURGED_FACT_LABEL, VPC_PURGED)
      }, { timeoutMs: 20000, intervalMs: 150, label: 'Ontology card renders vpc:w69-purged provenance chip' })

      // Purge vpc:w69-purged on live Bridge so clicking the open card's provenance chip triggers
      // the real `egd-vpc-open-source` -> `targetPurged === true` -> `.egd-vpc-source-toast` flow!
      const purgeRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        `/v1/vpc/sessions/${encodeURIComponent(VPC_PURGED)}/purge`,
        { reason: 'wave69_purged_toast_e2e' },
      )
      assert.equal(purgeRes.status, 200, `Purge vpc:w69-purged failed: ${purgeRes.text}`)
      assert.equal(purgeRes.json?.ok, true)
      assert.equal(purgeRes.json?.purged, true)
      assert.ok(
        purgeRes.json?.session?.transcriptsPurgedAt != null || purgeRes.json?.session?.status === 'purged',
        `Purge must record transcriptsPurgedAt or purged status (got ${purgeRes.text})`,
      )

      // Click the provenance chip (dispatches real `egd-vpc-open-source`) and wait for `.egd-vpc-source-toast`
      await firefox.callChrome((vpcPurgedId) => {
        window.__w69OpenSourceEvents = []
        window.addEventListener('egd-vpc-open-source', (ev) => {
          window.__w69OpenSourceEvents.push({ vpcId: ev?.detail?.vpcId || null })
        })
        const card = document.querySelector('.egd-ontology-card')
        const provChip = card?.querySelector(`.egd-ontology-human-prov-vpc .egd-vpc-provenance-chip[data-vpc-origin-host="${CSS.escape(vpcPurgedId)}"]`)
          || card?.querySelector(`.egd-vpc-provenance-chip[data-vpc-origin-host="${CSS.escape(vpcPurgedId)}"]`)
        if (!provChip) throw new Error('Missing provenance chip for vpc:w69-purged')
        provChip.click()
      }, VPC_PURGED)

      const toastSnap = await waitUntil(async () => {
        return firefox.callChrome(() => {
          const toast = document.querySelector('.egd-vpc-source-toast')
          if (!toast || toast.hidden) return null
          const cs = getComputedStyle(toast)
          const r = toast.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) return null
          const parent = toast.parentElement
          const parentCs = parent ? getComputedStyle(parent) : null
          const cx = Math.round(r.left + r.width / 2)
          const cy = Math.round(r.top + r.height / 2)
          // Temporarily enable pointer-events only for hit-test to check real visual occlusion / stacking!
          const prevPe = toast.style.pointerEvents
          toast.style.pointerEvents = 'auto'
          const hitStack = typeof document.elementsFromPoint === 'function'
            ? document.elementsFromPoint(cx, cy).slice(0, 8).map(el => ({
                tag: el.tagName,
                id: el.id || '',
                cls: String(el.className || '').slice(0, 80),
                zIndex: getComputedStyle(el).zIndex,
              }))
            : []
          toast.style.pointerEvents = prevPe
          const toastHitIndex = hitStack.findIndex(item => item.cls.includes('egd-vpc-source-toast'))
          return {
            hidden: Boolean(toast.hidden),
            role: toast.getAttribute('role'),
            ariaLive: toast.getAttribute('aria-live'),
            text: (toast.textContent || '').trim(),
            namespaceURI: toast.namespaceURI || null,
            parentTag: parent?.tagName || null,
            parentId: parent?.id || null,
            isDirectChildOfBody: parent === document.body,
            isDirectChildOfDocEl: parent === document.documentElement,
            parentStyle: parentCs ? {
              display: parentCs.display,
              visibility: parentCs.visibility,
              opacity: parentCs.opacity,
              position: parentCs.position,
              zIndex: parentCs.zIndex,
              overflow: parentCs.overflow,
              contain: parentCs.contain,
              isolation: parentCs.isolation,
              transform: parentCs.transform,
            } : null,
            position: cs.position,
            display: cs.display,
            visibility: cs.visibility,
            opacity: cs.opacity,
            color: cs.color,
            backgroundColor: cs.backgroundColor,
            zIndex: cs.zIndex,
            rect: {
              left: Math.round(r.left * 10) / 10,
              top: Math.round(r.top * 10) / 10,
              right: Math.round(r.right * 10) / 10,
              bottom: Math.round(r.bottom * 10) / 10,
              width: Math.round(r.width * 10) / 10,
              height: Math.round(r.height * 10) / 10,
            },
            hitStack,
            toastHitIndex,
            overflowPx: Math.max(0, Math.round(toast.scrollWidth - toast.clientWidth)),
            openSourceEvents: window.__w69OpenSourceEvents || [],
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
          }
        })
      }, { timeoutMs: 10000, intervalMs: 60, label: '.egd-vpc-source-toast visible after purged provenance chip click' })

      const toastContrastRatio = computeContrastRatio(
        toastSnap.color,
        toastSnap.backgroundColor,
        { r: 255, g: 255, b: 255, a: 1 },
      )
      assert.equal(toastSnap.openSourceEvents.length >= 1, true, 'Clicking provenance chip must dispatch real egd-vpc-open-source event')
      assert.equal(toastSnap.openSourceEvents[0].vpcId, VPC_PURGED)
      assert.equal(toastSnap.hidden, false, 'P1-8: .egd-vpc-source-toast must be visible (!hidden)')
      assert.equal(toastSnap.position, 'fixed', `P1-8: toast position must be fixed (got ${toastSnap.position})`)
      assert.ok(toastSnap.rect.width > 80, `P1-8: toast width must be > 80 (got ${toastSnap.rect.width})`)
      assert.ok(toastSnap.rect.height > 20, `P1-8: toast height must be > 20 (got ${toastSnap.rect.height})`)
      assert.ok(toastSnap.rect.top > 0, `P1-8: toast top must be > 0 (got ${toastSnap.rect.top})`)
      assert.ok(toastSnap.rect.bottom < 900, `P1-8: toast bottom must be < 900 (got ${toastSnap.rect.bottom})`)
      assert.ok(toastSnap.rect.left >= 0 && toastSnap.rect.right <= 1440, `P1-8: toast must fit inside 1440px viewport (${JSON.stringify(toastSnap.rect)})`)
      assert.ok(toastSnap.overflowPx <= 1, `P1-8: toast must have 0 horizontal overflow (got ${toastSnap.overflowPx}px)`)
      assert.ok(
        toastContrastRatio !== null && toastContrastRatio >= 4.5,
        `P1-8: toast WCAG contrast must be >= 4.5:1 (got ${toastContrastRatio}:1; color=${toastSnap.color}, bg=${toastSnap.backgroundColor})`,
      )
      assert.ok(toastSnap.text.includes('정리'), `Toast copy must explain purged source (got "${toastSnap.text}")`)

      // Capture Screenshot #1 IMMEDIATELY while styled toast + Ontology card + expanded higher-layer frame + VPC B drawer are mounted!
      const png1 = await firefox.takeChromeScreenshot('w69-01-chaotic-layers-toast-and-multiboard-light.png')
      assert.equal(png1.width, 1440, 'PNG #1 width must be 1440')
      assert.equal(png1.height, 900, 'PNG #1 height must be 900')
      assert.ok(png1.bytes > 10_240, `PNG #1 must be > 10 KB (got ${png1.bytes} B)`)
      telemetry.screenshots.push({ path: png1.path, width: png1.width, height: png1.height, bytes: png1.bytes })

      telemetry.scenario3.toast = {
        position: toastSnap.position,
        rect: toastSnap.rect,
        contrastRatio: toastContrastRatio,
        overflowPx: toastSnap.overflowPx,
        parentTag: toastSnap.parentTag,
        parentContain: toastSnap.parentStyle?.contain || null,
        toastHitIndex: toastSnap.toastHitIndex,
        hitStack: toastSnap.hitStack,
      }

      // CRITICAL REAL-FIREFOX VISIBILITY CHECK (P1-8):
      // Toast MUST paint ABOVE #egd-canvas-viewport (toastHitIndex === 0), NOT be occluded behind
      // #egd-canvas-viewport due to html:body { contain: paint } stacking context isolation!
      assert.equal(
        toastSnap.toastHitIndex,
        0,
        `P1-8 REAL-FIREFOX OCCLUSION BUG: .egd-vpc-source-toast (z-index:${toastSnap.zIndex}, parent=${toastSnap.parentTag}, parent.contain=${toastSnap.parentStyle?.contain}) MUST be topmost visible element at viewport center (${Math.round(toastSnap.rect.left + toastSnap.rect.width / 2)}, ${Math.round(toastSnap.rect.top + toastSnap.rect.height / 2)}), NOT occluded at hitStack[${toastSnap.toastHitIndex}] behind #egd-canvas-viewport: ${JSON.stringify(toastSnap.hitStack)}`,
      )
      })

      // ======================================================================
      // SCENARIO 4 — Window Resize (1440x900 -> 960x640 -> 1440x900)
      //              + safeChromeCache Re-Route + Dense Routed Connectors (P2-5)
      //              + Diverging Bar ARIA (P2-7b)
      //              + Hostile ReDoS Color in Mixed-Board Visual Audit (P0-1)
      //              + Screenshot #2 (`960x640` Dark)
      // ======================================================================

      const S4_HUB = 'w69-s4-hub'
      const S4_LEFT = 'w69-s4-left'
      const S4_OBS_MID = 'w69-s4-obstacle-mid'
      const S4_BAR = 'w69-s4-bar'
      const S4_BOT_LEFT = 'w69-s4-bot-left'
      const S4_OBS_BOT = 'w69-s4-obstacle-bot'
      const S4_BOT_RIGHT = 'w69-s4-bot-right'
      const S4_SIDE_NOTE = 'w69-s4-side-note'
      const S4_CARD_IDS = [S4_HUB, S4_LEFT, S4_OBS_MID, S4_BAR, S4_BOT_LEFT, S4_OBS_BOT, S4_BOT_RIGHT, S4_SIDE_NOTE]

      await t.test('Scenario 4: Resize (1440x900<->960x640), safeChromeCache, Dense Routed Connectors (P2-5), Diverging Bar ARIA (P2-7b), Hostile 4000-char ReDoS Visual Audit (P0-1) & Screenshot #2 (960x640 Dark)', async () => {

      // Clean Scenario 1-3 board entities & close HUD drawer -> switch to Dark Mode at 1440x900 first
      await firefox.callChrome(async () => {
        try { window.__egdesk.state._vpcCloseHud?.() } catch {}
        const hud = document.getElementById('egd-hud')
        if (hud && !hud.classList.contains('egd-hud-hidden')) {
          document.getElementById('egd-hud-close')?.click()
        }
        document.getElementById('egd-board-notice')?.remove()
        const toast = document.querySelector('.egd-vpc-source-toast')
        if (toast) toast.hidden = true
        for (const conn of [...(window.__egdesk.state.canvasConnectors?.list?.() || [])]) {
          try { window.__egdesk.state.canvasConnectors.remove(conn.id) } catch {}
        }
        for (const frame of [...(window.__egdesk.state.entityFrames?.listFrames?.() || [])]) {
          try { window.__egdesk.state.entityFrames.removeFrame(frame.frameId) } catch {}
        }
        for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card'))) {
          try { window.__egdesk.cardRuntime.closeCard(card) } catch { try { card.remove() } catch {} }
        }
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
        window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: 1.0 }, { immediate: true })
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      await waitUntil(async () => {
        return firefox.callChrome(() => {
          const theme = document.documentElement.getAttribute('data-egd-theme')
          const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)')?.matches === true
          return (theme === 'dark' && prefersDark) ? { theme, prefersDark } : null
        })
      }, { timeoutMs: 10000, intervalMs: 80, label: 'Dark mode active at 1440x900' })

      // Mount obstacle-rich 8-card board (incl. KPI hub + 2 obstacles + upgraded diverging bar chart with cardId buttons!)
      const s4Specs = [
        {
          kind: 'widget',
          id: S4_HUB,
          spec: {
            widgetType: 'chart',
            variant: 'kpi',
            title: '고밀도 우회 허브 · 리사이즈 안정성 지표',
            items: [
              { label: '장애물 관통', value: '0건', delta: '24px 이격', caption: '960×640 다크 검증', tone: 'good' },
              { label: '크롬 캐시', value: '실시간', delta: 'ResizeObserver', caption: 'safeChromeCache 갱신', tone: 'primary' },
              { label: 'ReDoS 감사', value: '< 2s', delta: '4KB 방어', caption: 'parseCssColor 128B 컷', tone: 'good' },
            ],
          },
          geometry: { x: 140, y: 112, width: 760, height: 152 },
          autoAvoidOverlap: false,
        },
        {
          kind: 'memo',
          id: S4_LEFT,
          text: '상단 좌측 출발 노드: 중앙 장애물 카드를 우회하여 우측 분기 막대 차트로 연결됩니다.',
          geometry: { x: 96, y: 344, width: 236, height: 164 },
          autoAvoidOverlap: false,
        },
        {
          kind: 'memo',
          id: S4_OBS_MID,
          text: '중앙 장애물 카드 #1: 직선 경로를 정면 차단하여 라운드 직교 우회를 유도합니다.',
          geometry: { x: 400, y: 344, width: 236, height: 164 },
          autoAvoidOverlap: false,
        },
        {
          kind: 'widget',
          id: S4_BAR,
          spec: {
            widgetType: 'chart',
            variant: 'bar',
            title: '구간별 변동률 (양·음 분기 · 클릭 포커스)',
            unit: '%',
            items: [
              { label: '강제 리플로우', value: -84, valueText: '-84%', tone: 'bad', cardId: S4_LEFT },
              { label: '경로 관통률', value: -100, valueText: '-100%', tone: 'warn', cardId: S4_OBS_MID },
              { label: '우회 안정도', value: 96, valueText: '+96%', tone: 'good', cardId: S4_BOT_LEFT },
              { label: '리사이즈 적응', value: 92, valueText: '+92%', tone: 'primary', cardId: S4_BOT_RIGHT },
            ],
          },
          geometry: { x: 704, y: 344, width: 320, height: 224 },
          autoAvoidOverlap: false,
        },
        {
          kind: 'memo',
          id: S4_BOT_LEFT,
          text: '하단 좌측 출발 노드: 하단 중앙 장애물 #2를 넘어 우측 노드로 우회 연결됩니다.',
          geometry: { x: 96, y: 636, width: 216, height: 148 },
          autoAvoidOverlap: false,
        },
        {
          kind: 'memo',
          id: S4_OBS_BOT,
          text: '하단 장애물 카드 #2: 하단 직선 경로를 차단하는 2차 장애물입니다.',
          geometry: { x: 376, y: 636, width: 216, height: 148 },
          autoAvoidOverlap: false,
        },
        {
          kind: 'memo',
          id: S4_BOT_RIGHT,
          text: '하단 우측 도착 노드: 모든 우회 커넥터의 내부 교차 0건을 검증합니다.',
          geometry: { x: 656, y: 636, width: 216, height: 148 },
          autoAvoidOverlap: false,
        },
        {
          kind: 'memo',
          id: S4_SIDE_NOTE,
          text: '보조 감사 대상 메모: 혼합 보드 시각 감사 및 4000자 악성 색상 문자열 내성 점검용 카드',
          geometry: { x: 928, y: 636, width: 220, height: 148 },
          autoAvoidOverlap: false,
        },
      ]
      for (const spec of s4Specs) {
        const res = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', spec)
        assert.equal(res.status, 200, `annotate ${spec.id} failed: ${res.text}`)
        assert.equal(res.json?.ok, true)
      }

      // Verify upgraded diverging bar chart live DOM ARIA nesting (P2-7b):
      // role="list" > .egd-widget-bar-item[role="listitem"] > .egd-widget-bar-row[role="button"]
      const barAriaCheck = await firefox.callChrome((barId) => {
        const card = document.getElementById(barId)
        const list = card?.querySelector('[role="list"]')
        const directChildren = list ? Array.from(list.children) : []
        const listItems = list ? Array.from(list.querySelectorAll(':scope > [role="listitem"]')) : []
        const nestedButtons = listItems.map(li => li.querySelector(':scope > [role="button"]')).filter(Boolean)
        const directButtonsUnderList = list ? Array.from(list.querySelectorAll(':scope > [role="button"]')) : []
        const zeroLines = card ? card.querySelectorAll('.egd-widget-bar-zero-line').length : 0
        const negFills = card ? card.querySelectorAll('.egd-widget-bar-fill[data-bar-sign="negative"]').length : 0
        const posFills = card ? card.querySelectorAll('.egd-widget-bar-fill[data-bar-sign="positive"]').length : 0
        return {
          hasList: Boolean(list),
          diverging: list?.getAttribute('data-diverging') || null,
          directChildCount: directChildren.length,
          listItemCount: listItems.length,
          nestedButtonCount: nestedButtons.length,
          directButtonsUnderListCount: directButtonsUnderList.length,
          zeroLines,
          negFills,
          posFills,
        }
      }, S4_BAR)

      assert.equal(barAriaCheck.hasList, true, 'P2-7b: Diverging bar chart must expose role="list"')
      assert.equal(barAriaCheck.diverging, 'true', 'Diverging bar chart must have data-diverging="true"')
      assert.equal(barAriaCheck.listItemCount, 4, 'P2-7b: role="list" must have 4 direct role="listitem" wrappers')
      assert.equal(barAriaCheck.nestedButtonCount, 4, 'P2-7b: Each role="listitem" must wrap its role="button" row')
      assert.equal(barAriaCheck.directButtonsUnderListCount, 0, 'P2-7b: Zero bare role="button" direct children under role="list"')
      assert.equal(barAriaCheck.zeroLines, 4)
      assert.equal(barAriaCheck.negFills, 2)
      assert.equal(barAriaCheck.posFills, 2)

      // Exercise click on nested role="button" bar row to verify spotlight callback works end-to-end
      const activeAfterBarClick = await firefox.callChrome(async (barId) => {
        const firstBtn = document.querySelector(`#${CSS.escape(barId)} [role="list"] > [role="listitem"] > [role="button"]`)
        if (!firstBtn) throw new Error('Missing diverging bar role="button" row')
        firstBtn.click()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return window.__egdesk.state.activeEntityId || null
      }, S4_BAR)
      assert.equal(activeAfterBarClick, S4_LEFT, 'Clicking diverging bar role="button" row must spotlight linked card')

      // Mount dense routed connectors: 3-way hub fan-out (scrambled order) + 2 obstacle-avoiding detours + 1 leaf edge
      const s4Connectors = [
        { id: 'w69-s4-hub-bar', from: { kind: 'card', id: S4_HUB, side: 'bottom' }, to: { kind: 'card', id: S4_BAR, side: 'top' }, label: '분기 지표', state: 'active' },
        { id: 'w69-s4-hub-left', from: { kind: 'card', id: S4_HUB, side: 'bottom' }, to: { kind: 'card', id: S4_LEFT, side: 'top' }, label: '좌측 경로', state: 'done' },
        { id: 'w69-s4-hub-mid', from: { kind: 'card', id: S4_HUB, side: 'bottom' }, to: { kind: 'card', id: S4_OBS_MID, side: 'top' }, label: '중앙 차단', state: 'idle' },
        { id: 'w69-s4-detour-top', from: { kind: 'card', id: S4_LEFT, side: 'right' }, to: { kind: 'card', id: S4_BAR, side: 'left' }, label: '상단 우회', state: 'active' },
        { id: 'w69-s4-detour-bot', from: { kind: 'card', id: S4_BOT_LEFT, side: 'right' }, to: { kind: 'card', id: S4_BOT_RIGHT, side: 'left' }, label: '하단 우회', state: 'active' },
        { id: 'w69-s4-leaf', from: { kind: 'card', id: S4_BOT_RIGHT, side: 'right' }, to: { kind: 'card', id: S4_SIDE_NOTE, side: 'left' }, label: '감사 메모', state: 'done' },
      ]
      for (const spec of s4Connectors) {
        const res = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/connect', spec)
        assert.equal(res.status, 200, `connect ${spec.id} failed: ${res.text}`)
        assert.equal(res.json?.ok, true)
      }

      // Helper to audit routed detours & safeChromeCache insets at any viewport size
      const auditRoutedConnectorsAtViewport = async (fitForNarrow = false) => {
        return firefox.callChrome(async (cardIds, doFit) => {
          if (doFit) {
            const rects = cardIds.map(id => {
              const el = document.getElementById(id)
              if (!el || el.hidden) return null
              return {
                x: Number.parseFloat(el.style.left) || 0,
                y: (Number.parseFloat(el.style.top) || 0) - 34,
                width: Number.parseFloat(el.style.width) || el.offsetWidth || 220,
                height: (Number.parseFloat(el.style.height) || el.offsetHeight || 150) + 34,
              }
            }).filter(Boolean)
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
            for (const r of rects) {
              minX = Math.min(minX, r.x)
              minY = Math.min(minY, r.y)
              maxX = Math.max(maxX, r.x + r.width)
              maxY = Math.max(maxY, r.y + r.height)
            }
            const padTop = 94
            const padBottom = 94
            const padLeft = 86
            const padRight = 86
            const availW = Math.max(300, window.innerWidth - padLeft - padRight)
            const availH = Math.max(220, window.innerHeight - padTop - padBottom)
            const contentW = Math.max(1, maxX - minX)
            const contentH = Math.max(1, maxY - minY)
            const zoom = Math.max(0.45, Math.min(0.85, Math.min(availW / contentW, availH / contentH)))
            const panX = Math.round(padLeft + (availW - contentW * zoom) / 2 - minX * zoom)
            const panY = Math.round(padTop + (availH - contentH * zoom) / 2 - minY * zoom)
            window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: panX, y: panY }, zoom }, { immediate: true })
          }
          window.__egdesk.state.canvasConnectors?.syncAll?.()
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

          const readStartX = (connId) => {
            const d = document.querySelector(`.egd-desk-connector-group[data-connector-id="${CSS.escape(connId)}"] .egd-desk-connector-path`)?.getAttribute('d') || ''
            const m = /^M\s+([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)/.exec(d)
            return m ? Number(m[1]) : null
          }

          const cardRects = new Map()
          for (const id of cardIds) {
            const el = document.getElementById(id)
            if (!el) continue
            cardRects.set(id, {
              id,
              x: Number.parseFloat(el.style.left) || 0,
              y: Number.parseFloat(el.style.top) || 0,
              width: Number.parseFloat(el.style.width) || el.offsetWidth || 0,
              height: Number.parseFloat(el.style.height) || el.offsetHeight || 0,
            })
          }

          const checkDetour = (connId, fromId, toId) => {
            const p = document.querySelector(`.egd-desk-connector-group[data-connector-id="${CSS.escape(connId)}"] .egd-desk-connector-path`)
            const d = p?.getAttribute('d') || ''
            const totalLen = typeof p?.getTotalLength === 'function' ? p.getTotalLength() : 0
            const hits = []
            if (totalLen > 0 && typeof p?.getPointAtLength === 'function') {
              const samples = 72
              for (let i = 1; i < samples; i += 1) {
                const pt = p.getPointAtLength((totalLen * i) / samples)
                for (const [cid, r] of cardRects.entries()) {
                  if (cid === fromId || cid === toId) continue
                  if (pt.x > r.x + 1 && pt.x < r.x + r.width - 1 && pt.y > r.y + 1 && pt.y < r.y + r.height - 1) {
                    hits.push({ obstacle: cid, x: Math.round(pt.x), y: Math.round(pt.y) })
                  }
                }
              }
            }
            return { connId, d, totalLen: Math.round(totalLen * 10) / 10, hits }
          }

          const rail = document.getElementById('egd-desk-rail')
          const railRect = rail?.getBoundingClientRect?.() || null

          return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            railWidth: railRect ? Math.round(railRect.width) : 0,
            railBottom: railRect ? Math.round(railRect.bottom) : 0,
            fanXs: [
              readStartX('w69-s4-hub-left'),
              readStartX('w69-s4-hub-mid'),
              readStartX('w69-s4-hub-bar'),
            ],
            detourTop: checkDetour('w69-s4-detour-top', 'w69-s4-left', 'w69-s4-bar'),
            detourBot: checkDetour('w69-s4-detour-bot', 'w69-s4-bot-left', 'w69-s4-bot-right'),
            connectorCount: document.querySelectorAll('.egd-desk-connector-group').length,
          }
        }, S4_CARD_IDS, fitForNarrow)
      }

      // (1) Audit at 1440x900 Dark
      const route1440Before = await auditRoutedConnectorsAtViewport(false)
      assert.equal(route1440Before.connectorCount, 6)
      assert.ok(
        route1440Before.fanXs[0] < route1440Before.fanXs[1] && route1440Before.fanXs[1] < route1440Before.fanXs[2],
        `1440x900 hub fan-out anchors must be strictly monotonic (got ${JSON.stringify(route1440Before.fanXs)})`,
      )
      assert.match(route1440Before.detourTop.d, /^M\s+.*?\s+L\s+.*?\s+Q\s+.*?\s+L\s+/, 'Top detour must use rounded-orthogonal path at 1440x900')
      assert.match(route1440Before.detourBot.d, /^M\s+.*?\s+L\s+.*?\s+Q\s+.*?\s+L\s+/, 'Bottom detour must use rounded-orthogonal path at 1440x900')
      assert.deepEqual(route1440Before.detourTop.hits, [], `Top detour must have 0 interior hits at 1440x900 (${JSON.stringify(route1440Before.detourTop.hits)})`)
      assert.deepEqual(route1440Before.detourBot.hits, [], `Bottom detour must have 0 interior hits at 1440x900 (${JSON.stringify(route1440Before.detourBot.hits)})`)

      // (2) Resize to 960x640 Dark -> verify safeChromeCache & routed detours -> capture Screenshot #2!
      await firefox.send('WebDriver:SetWindowRect', { width: 960, height: 640 })
      await waitUntil(async () => {
        return firefox.callChrome(() => {
          return (Math.abs(window.innerWidth - 960) <= 4 && Math.abs(window.innerHeight - 640) <= 4)
            ? { w: window.innerWidth, h: window.innerHeight }
            : null
        })
      }, { timeoutMs: 10000, intervalMs: 80, label: 'Window resized to 960x640' })

      const route960 = await auditRoutedConnectorsAtViewport(true)
      assert.ok(route960.railWidth <= 964, `Rail width must adapt cleanly to 960px viewport (got ${route960.railWidth}px)`)
      assert.ok(
        route960.fanXs[0] < route960.fanXs[1] && route960.fanXs[1] < route960.fanXs[2],
        `960x640 hub fan-out anchors must stay strictly monotonic (got ${JSON.stringify(route960.fanXs)})`,
      )
      assert.deepEqual(route960.detourTop.hits, [], `Top detour must have 0 interior hits at 960x640 (${JSON.stringify(route960.detourTop.hits)})`)
      assert.deepEqual(route960.detourBot.hits, [], `Bottom detour must have 0 interior hits at 960x640 (${JSON.stringify(route960.detourBot.hits)})`)

      // Capture Screenshot #2 at 960x640 Dark!
      const png2 = await firefox.takeChromeScreenshot('w69-02-dark-narrow-resize-and-routed-detours.png')
      assert.equal(png2.width, 960, 'PNG #2 width must be 960')
      assert.equal(png2.height, 640, 'PNG #2 height must be 640')
      assert.ok(png2.bytes > 10_240, `PNG #2 must be > 10 KB (got ${png2.bytes} B)`)
      telemetry.screenshots.push({ path: png2.path, width: png2.width, height: png2.height, bytes: png2.bytes })

      // (3) Resize back to 1440x900 Dark -> verify safeChromeCache & routed detours adapt back cleanly!
      await firefox.send('WebDriver:SetWindowRect', { width: 1440, height: 900 })
      await waitUntil(async () => {
        return firefox.callChrome(() => {
          return (Math.abs(window.innerWidth - 1440) <= 4 && Math.abs(window.innerHeight - 900) <= 4)
            ? { w: window.innerWidth, h: window.innerHeight }
            : null
        })
      }, { timeoutMs: 10000, intervalMs: 80, label: 'Window resized back to 1440x900' })

      const route1440After = await auditRoutedConnectorsAtViewport(false)
      assert.ok(route1440After.railWidth > 1200, `Rail width must expand back after 960->1440 resize (got ${route1440After.railWidth}px)`)
      assert.deepEqual(route1440After.detourTop.hits, [], 'Top detour must keep 0 interior hits after resize back to 1440x900')
      assert.deepEqual(route1440After.detourBot.hits, [], 'Bottom detour must keep 0 interior hits after resize back to 1440x900')

      // (3b) Live safeChromeCache invalidation probe (P2-5): mutate #egd-desk-rail height at constant viewport
      // and verify canvasConnectors.syncAll() adapts cleanly with 0 detour hits and restores cleanly!
      const railHeightMutationAudit = await firefox.callChrome(async () => {
        const rail = document.getElementById('egd-desk-rail')
        if (!rail) throw new Error('Missing #egd-desk-rail')
        const prevHeightStyle = rail.style.height
        const beforeBottom = Math.round(rail.getBoundingClientRect().bottom)
        rail.style.height = '76px'
        window.__egdesk.state.canvasConnectors?.syncAll?.()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const grownBottom = Math.round(rail.getBoundingClientRect().bottom)
        rail.style.height = prevHeightStyle
        window.__egdesk.state.canvasConnectors?.syncAll?.()
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const restoredBottom = Math.round(rail.getBoundingClientRect().bottom)
        return { beforeBottom, grownBottom, restoredBottom }
      })
      assert.ok(
        railHeightMutationAudit.grownBottom > railHeightMutationAudit.beforeBottom + 10,
        `P2-5: #egd-desk-rail height change must grow rail bottom inset (${JSON.stringify(railHeightMutationAudit)})`,
      )
      assert.ok(
        Math.abs(railHeightMutationAudit.restoredBottom - railHeightMutationAudit.beforeBottom) <= 2,
        `P2-5: #egd-desk-rail height restore must return to baseline (${JSON.stringify(railHeightMutationAudit)})`,
      )

      // (4) Hostile 4000-char ReDoS color string in Mixed-Board Visual Audit (P0-1):
      const hostileColor = `rgb(1,${'  ,  '.repeat(800)}2)`
      assert.ok(hostileColor.length > 4000, 'Hostile ReDoS color string must exceed 4000 chars')

      const directRedosCheck = await firefox.callChrome((noteId, badColor) => {
        const noteCard = document.getElementById(noteId)
        if (!noteCard) throw new Error(`Missing side note card ${noteId}`)
        const probeWrap = document.createElement('div')
        probeWrap.id = 'w69-redos-probe'
        probeWrap.setAttribute('style', `color: ${badColor}; background-color: ${badColor};`)
        probeWrap.color = badColor
        probeWrap.backgroundColor = badColor
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
        svg.setAttribute('width', '140')
        svg.setAttribute('height', '20')
        const svgText = document.createElementNS('http://www.w3.org/2000/svg', 'text')
        svgText.setAttribute('x', '2')
        svgText.setAttribute('y', '14')
        svgText.setAttribute('fill', badColor)
        svgText.textContent = 'ReDoS 방어 점검'
        svg.appendChild(svgText)
        probeWrap.appendChild(svg)
        noteCard.appendChild(probeWrap)

        // Also benchmark SpiderMonkey direct parseCssColor / computeWcagContrastRatio path
        const mod = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskVisualAudit.sys.mjs')
        const t0 = performance.now()
        const ratio = mod.computeWcagContrastRatio(badColor, '#ffffff')
        const directMs = Math.round((performance.now() - t0) * 100) / 100
        return { ratio, directMs, colorLen: badColor.length }
      }, S4_SIDE_NOTE, hostileColor)

      assert.equal(directRedosCheck.ratio, null, 'P0-1: Hostile 4000-char rgb() string must safely reject as null')
      assert.ok(directRedosCheck.directMs < 50, `P0-1: Direct SpiderMonkey parseCssColor must finish < 50ms (got ${directRedosCheck.directMs}ms)`)

      const auditStart = Date.now()
      const redosAuditRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/visual-audit', {
        runDecisionAudit: false,
      })
      const redosAuditMs = Date.now() - auditStart
      assert.equal(redosAuditRes.status, 200, `Mixed-board visual-audit failed: ${redosAuditRes.text}`)
      assert.equal(redosAuditRes.json?.ok, true)
      assert.ok(redosAuditMs < 2000, `P0-1: Mixed-board visual-audit with hostile 4000-char color must finish < 2000ms (got ${redosAuditMs}ms)`)
      assert.ok(
        (redosAuditRes.json?.auditedCardIds || []).length >= 8,
        `Mixed-board visual-audit must cover all >= 8 board cards (got ${JSON.stringify(redosAuditRes.json?.auditedCardIds)})`,
      )

      await firefox.callChrome(() => {
        document.getElementById('w69-redos-probe')?.remove()
      })

      telemetry.scenario4 = {
        divergingBarAria: barAriaCheck,
        barClickSpotlightId: activeAfterBarClick,
        fanXs1440: route1440Before.fanXs,
        fanXs960: route960.fanXs,
        railWidthAcrossResize: {
          at1440Before: route1440Before.railWidth,
          at960: route960.railWidth,
          at1440After: route1440After.railWidth,
        },
        detourInteriorHits: {
          at1440Before: route1440Before.detourTop.hits.length + route1440Before.detourBot.hits.length,
          at960: route960.detourTop.hits.length + route960.detourBot.hits.length,
          at1440After: route1440After.detourTop.hits.length + route1440After.detourBot.hits.length,
        },
        redosDirectMs: directRedosCheck.directMs,
        redosVisualAuditHttpMs: redosAuditMs,
        auditedCardCount: (redosAuditRes.json?.auditedCardIds || []).length,
      }
      })

      // ======================================================================
      // SCENARIO 5 — 20-Cycle Rapid Board/VPC/Zoom Switch DOM-Node Endurance Check
      // ======================================================================

      await t.test('Scenario 5: 20-Cycle Rapid Board/VPC/Zoom/Frame Endurance & Strict 0 Uncaught/Console Errors', async () => {
        // Mount a dedicated endurance entity frame on 2 of the S4 cards + open HUD chat drawer
        const ENDURANCE_FRAME_ID = 'w69-endurance-frame'
        const rEndFrame = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/arrange', {
          frames: [
            {
              action: 'create',
              frameId: ENDURANCE_FRAME_ID,
              label: '내구성 반복 프레임',
              layerDescription: '20회 고속 보드·가상PC·줌·프레임 전환 DOM 누수 검증 계층',
              cardIds: [S4_LEFT, S4_OBS_MID],
            },
          ],
        })
        assert.equal(rEndFrame.status, 200, `Create endurance frame failed: ${rEndFrame.text}`)

        const enduranceResult = await firefox.callChrome(async (vpcAId, vpcBId, frameId, boardAId, boardBId) => {
          const nextFrame = () => new Promise(r => requestAnimationFrame(r))
          const hud = document.getElementById('egd-hud')
          if (hud?.classList.contains('egd-hud-hidden')) {
            document.querySelector('#egd-dock .egd-dock-btn[data-id="chat"]')?.click()
            await nextFrame()
          }

          const samples = []
          const tStart = performance.now()
          for (let cycle = 1; cycle <= 20; cycle += 1) {
            const targetVpc = cycle % 2 === 1 ? vpcAId : vpcBId
            const targetZoom = cycle % 2 === 1 ? 0.40 : 1.25
            const targetBoard = cycle % 2 === 1 ? boardAId : boardBId

            window.__egdesk.state.vpcHost.setActiveHost(targetVpc)
            await window.__egdesk.state.vpcHost.chatView.syncDrawer()
            window.__egdesk.state.setCanvasViewportTarget?.({ pan: { x: 0, y: 0 }, zoom: targetZoom }, { immediate: true })
            // Exercise a full frame collapse + expand round-trip inside every cycle so cycle 5 & cycle 20
            // compare identical steady-state DOM phases (pure leak measurement, 0 phase-parity offset).
            window.__egdesk.state.entityFrames?.toggleCollapse?.(frameId, true, { reason: 'action-toggle' })
            await nextFrame()
            window.__egdesk.state.entityFrames?.toggleCollapse?.(frameId, false, { reason: 'action-toggle' })
            try { window.__egdesk.boards.open(targetBoard) } catch {}
            await nextFrame()

            if (cycle === 5 || cycle === 10 || cycle === 15 || cycle === 20) {
              samples.push({
                cycle,
                domNodes: document.querySelectorAll('*').length,
                chromeBars: document.querySelectorAll('.egd-card-chrome-bar').length,
                hudNodes: document.getElementById('egd-hud')?.querySelectorAll('*')?.length || 0,
                canvasCards: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
                zoom: Number(window.__egdesk.state.zoom),
                activeHost: window.__egdesk.state.vpcHost.getActiveHost(),
              })
            }
          }
          const totalMs = Math.round(performance.now() - tStart)
          const s5 = samples.find(s => s.cycle === 5)
          const s20 = samples.find(s => s.cycle === 20)
          return {
            samples,
            domNodesAt5: s5?.domNodes ?? 0,
            domNodesAt20: s20?.domNodes ?? 0,
            domDelta: (s20?.domNodes ?? 0) - (s5?.domNodes ?? 0),
            absDomDelta: Math.abs((s20?.domNodes ?? 0) - (s5?.domNodes ?? 0)),
            totalMs,
          }
        }, VPC_A, VPC_B, ENDURANCE_FRAME_ID, BOARD_A_ID, BOARD_B_ID)

        assert.ok(
          enduranceResult.absDomDelta <= 40,
          `Scenario 5: DOM node delta between cycle 5 (${enduranceResult.domNodesAt5}) and cycle 20 (${enduranceResult.domNodesAt20}) MUST be <= 40 (got ${enduranceResult.domDelta})`,
        )

        // Strict 0 Gecko uncaught errors + 0 console script errors across ALL 5 chaotic scenarios!
        const geckoErrors = await firefox.callChrome(() => ({
          uncaught: window.__w69UncaughtErrors || [],
          consoleScript: window.__w69ConsoleScriptErrors || [],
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

        telemetry.scenario5 = {
          samples: enduranceResult.samples,
          domNodesAt5: enduranceResult.domNodesAt5,
          domNodesAt20: enduranceResult.domNodesAt20,
          domDelta: enduranceResult.domDelta,
          totalMs: enduranceResult.totalMs,
        }
        telemetry.uncaughtErrors = geckoErrors.uncaught.length
        telemetry.consoleScriptErrors = geckoErrors.consoleScript.length
      })

      console.log('[wave69-e2e] telemetry:', JSON.stringify(telemetry))
    } finally {
      await teardown()
    }
  },
)
