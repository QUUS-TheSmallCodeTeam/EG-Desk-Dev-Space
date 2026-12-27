/**
 * egdesk-live-wave24-real-firefox-bridge-mcp-e2e.test.mjs
 *
 * Wave 24B (Lane D3-B) — TRUE REAL-PRODUCTION 2-PROCESS WIRE E2E:
 *   Real Headless Firefox (`eg-desk-surface.uc.js` + `eg-desk-surface.uc.css` +
 *   all `overlay/resources/*.sys.mjs` loaded in real chrome window `browser.xhtml`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/vpc/*` -->
 *   Real Isolated `codex-bridge-server.mjs`
 *   <-- real HTTP -->
 *   Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *
 * Test 1 — Full 9-Step Real 2-Process E2E (1920x1080 Desk Canvas, 100% PASS):
 *   Step 1: `egdesk({})` live guidance + sessionToken + 7 desk_* tools + budget + negative controls
 *   Step 2: `desk_inspect` -> real Firefox `buildLiveDeskInspectSnapshot()` over SSE RPC
 *   Step 3: `desk_annotate` anchor widget #1 (`diagram:graph` Korean 7-node ontology graph)
 *   Step 4: `desk_annotate` widget #2 (`chart:bar` beside #1, 0px² overlap in real Firefox DOM gBCR)
 *   Step 5: `desk_annotate` re-report same topic + anchor -> in-place update (`updatedExisting: true`, count stays 2)
 *   Step 6: `desk_audit_visual` single-card Layer A only (`pass: true`, `layer_a_only`, `defectCount: 0`)
 *   Step 7: `desk_audit_visual` multi-card Layer A + P7 honest `decision_unavailable` (`pass: false`)
 *   Step 8: Real Firefox chrome-context `state.vpcHost` <-> live Bridge `/v1/vpc/*` (no mocks, active vs purged pill + P15 badge)
 *   Step 9: Negative control inside real Firefox DOM (injected overlap + "TODO" -> Layer A fail-fast, 0 decision calls)
 *
 * Test 2 — Real-Firefox 1440x900 Default-Boot Defect-Proof Regression Gates:
 *   2a (Defect #1): `collectLiveDeskTopographyState()` (`eg-desk-surface.uc.js:47537-47552`) must not
 *      double-subtract `DEFAULT_HUD_SAFE_INSETS` on top of `safeViewportRect()` (which also blinds
 *      `computeHudOverlapPx2` to `#egd-dock` and `#egd-canvas-design-bar`).
 *   2b (Defect #1b + #2): Auto-placing a tall 4-rank 7-node ontology graph + `explain-anchor` bar chart
 *      on a standard 1440x900 default-boot window must clear `#egd-dock` (`0` `hud_occlusion` defects).
 *   2c (Defect #3): Multi-card `audit_visual` merge (`eg-desk-surface.uc.js:48530-48539`) must not
 *      double-prefix card-level `elementId` (`cardId:cardId`) or prefix HUD/neighbor `otherElementId` (`cardId:egd-dock`).
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live port :39218/:39219, live Marionette :2828, live Firefox,
 *     or ~/Library/Application Support/eg-desk/ or ~/Library/Application Support/Firefox/.
 *   - Dynamic free loopback ports for Bridge, AppServer, and Marionette (`port: 0`).
 *   - Profile created via `bootstrapQaProfile` + overlay rebased via `materializeQaFixtureIsolation`
 *     AND `user_pref("egdesk.bridge.port", bridgePort)` (double defense-in-depth).
 *   - External network blocked in Firefox user.js; all host AI keys stripped from Bridge env.
 *   - Clean teardown of BOTH Firefox & Bridge processes + ALL temp dirs verified in `finally`.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  EGDESK_GUIDANCE_RULES_BUDGET_BYTES,
  createEgdeskMcpServer,
} from '../helper/egdesk-mcp-core.mjs'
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

const FORBIDDEN_PORTS = new Set([...FORBIDDEN_MARIONETTE_PORTS, 2828, 39218, 39219, 39228, 39229])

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

function createPrivateTmpDir(prefix = 'wave24-d3b-') {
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
  for (let attempt = 0; attempt < 25; attempt++) {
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

async function waitUntil(fn, { timeoutMs = 20000, intervalMs = 100, label = 'condition' } = {}) {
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
  const aRight = Number.isFinite(a.right) ? a.right : a.left + a.width
  const aBottom = Number.isFinite(a.bottom) ? a.bottom : a.top + a.height
  const bRight = Number.isFinite(b.right) ? b.right : b.left + b.width
  const bBottom = Number.isFinite(b.bottom) ? b.bottom : b.top + b.height
  const ow = Math.max(0, Math.min(aRight, bRight) - Math.max(a.left, b.left))
  const oh = Math.max(0, Math.min(aBottom, bBottom) - Math.max(a.top, b.top))
  return Math.round(ow * oh * 100) / 100
}

// ============================================================================
// 1. Isolated Bridge Launcher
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
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave24-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave24-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = 'on'
  env.EGDESK_VPC = 'on'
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

  let stdoutTail = ''
  let stderrTail = ''
  child.stdout.on('data', chunk => { stdoutTail = (stdoutTail + String(chunk)).slice(-6000) })
  child.stderr.on('data', chunk => { stderrTail = (stderrTail + String(chunk)).slice(-6000) })

  const baseUrl = `http://127.0.0.1:${bridgePort}`

  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return
    try { child.kill('SIGTERM') } catch {}
    await new Promise(resolve => {
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        resolve()
      }, 5000)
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
// 2. Real Headless Firefox Full-Overlay Profile + Chrome-Context Marionette Driver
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
    'fs.sys.mjs': '// isolated wave24 test loader stub\n',
    'module_loader.mjs': '// isolated wave24 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave24 test loader stub\n',
    'utils.sys.mjs': '// isolated wave24 test loader stub\n',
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

  // Deterministically rebase all overlay static :39218 endpoints onto our isolated bridgePort
  // and verify zero unapproved production :39218/:39219 literals remain.
  const isolationManifest = materializeQaFixtureIsolation(profile, {
    env: {
      EGDESK_QA_FIXTURE_TRANSPORT: '1',
      EGDESK_QA_FIXTURE_PORT: String(bridgePort),
    },
  })
  assert.equal(isolationManifest.port, bridgePort)
  assert.equal(isolationManifest.origin, `http://127.0.0.1:${bridgePort}`)

  // Also write user.js with marionette.port=0, egdesk.bridge.port=bridgePort, and offline proxy isolation.
  fs.writeFileSync(path.join(profile, 'user.js'), buildOverlayIsolatedUserJs(bridgePort), { mode: 0o600 })
  return { profile, isolationManifest }
}

async function launchRealOverlayFirefox({ profile, width = 1920, height = 1080, timeoutMs = 45000 }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 24B E2E')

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

  const doCleanup = async () => {
    clearTimeout(watchdog)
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
    }, timeoutMs + 30000)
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
    await send('WebDriver:SetTimeouts', { script: 20000, pageLoad: 20000 })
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

    return {
      proc,
      pid: proc.pid,
      marionettePort,
      profile,
      send,
      callChrome,
      close,
      getLogs: () => ({ stdout: stdoutTail, stderr: stderrTail }),
    }
  } catch (err) {
    await close()
    throw err
  }
}

async function bootRealTwoProcessStack({ width = 1920, height = 1080, resetCameraToUnity = false } = {}) {
  const tempRoot = createPrivateTmpDir('wave24-d3b-')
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
    removeDirIfOwned(tempRoot, ['wave24-d3b-'])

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

    prepareOntologyProfileBinding({ profilePath: profile, dataDir })

    const bridgeStartMs = Date.now()
    bridge = await spawnIsolatedBridge({
      dataDir,
      bridgePort,
      appServerPort,
      firefoxProfile: profile,
    })
    const bridgeBootMs = Date.now() - bridgeStartMs

    const ffStartMs = Date.now()
    firefox = await launchRealOverlayFirefox({ profile, width, height })

    const bootState = await waitUntil(async () => {
      return firefox.callChrome(() => {
        if (window.__egdeskQaLoaderError) {
          throw new Error(`Overlay loader threw: ${window.__egdeskQaLoaderError}`)
        }
        const egd = window.__egdesk || null
        const canvas = document.getElementById('egd-canvas-layer')
        const sse = egd?.browserAgentTools?.rootSseReady?.() || null
        if (!egd || !canvas || !sse?.sourceReady) return null
        return {
          loaderRan: Boolean(window.__egdeskQaLoaderRan),
          docUri: document.documentURI,
          hasCanvasLayer: Boolean(canvas && canvas.isConnected),
          sseReady: sse,
          designVirtualOn: document.documentElement.classList.contains('egd-design-virtual'),
          bridgePortPref: (() => {
            try { return Services.prefs.getIntPref('egdesk.bridge.port', 0) } catch { return 0 }
          })(),
          hasDeskTools: Boolean(egd.state?.deskTools?.execute && egd.state?.deskTools?.inspect),
          hasVpcHost: Boolean(
            egd.state?.vpcHost?.fetchSessions
            && egd.state?.vpcHost?.renderHostSwitchPill
            && egd.state?.vpcHost?.formatProvenanceBadge,
          ),
          initialBrowserFocus: Boolean(egd.state?.surface?.initialBrowserFocus),
        }
      })
    }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox real overlay boot + live SSE ready' })

    const ffBootMs = Date.now() - ffStartMs

    const modulesCheck = await firefox.callChrome((doResetCamera) => {
      const vw = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskVisualWidgets.sys.mjs')
      const cl = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskCanvasLayout.sys.mjs')
      const va = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskVisualAudit.sys.mjs')
      const bp = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskBridgePort.sys.mjs')

      window.__egdesk.surface.enterDesk()
      const initialCards = Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))
      for (const card of initialCards) {
        try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
      }
      if (doResetCamera) {
        window.__egdesk.state.zoom = 1
        window.__egdesk.state.pan = { x: 0, y: 0 }
        const canvasLayerEl = document.getElementById('egd-canvas-layer')
        if (canvasLayerEl) canvasLayerEl.style.transform = 'translate(0px, 0px) scale(1)'
      }

      const viewport = document.getElementById('egd-canvas-viewport')?.getBoundingClientRect?.()
      return {
        visualWidgetsLoaded: typeof vw.renderVisualWidget === 'function' && typeof vw.validateVisualWidgetSpec === 'function',
        canvasLayoutLoaded: typeof cl.computeBoardTopography === 'function' && typeof cl.resolveContextualPlacement === 'function',
        visualAuditLoaded: typeof va.extractVisualElementInventory === 'function' && typeof va.auditVisualRegionGeometry === 'function',
        explicitPort: bp.explicitBridgePort(Services.prefs),
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        viewportRect: viewport ? { width: Math.round(viewport.width), height: Math.round(viewport.height) } : null,
        remainingCards: document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
        initialBrowserFocus: Boolean(window.__egdesk.state.surface.initialBrowserFocus),
        cameraZoom: window.__egdesk.state.zoom,
        cameraPan: { x: window.__egdesk.state.pan?.x || 0, y: window.__egdesk.state.pan?.y || 0 },
      }
    }, resetCameraToUnity)

    return {
      bridge,
      firefox,
      bridgePort,
      bridgeBootMs,
      ffBootMs,
      bootState,
      modulesCheck,
      teardown,
    }
  } catch (err) {
    await teardown().catch(() => {})
    throw err
  }
}

// ============================================================================
// 3. Test Fixtures (Korean 7-Node Ontology Graphs + Bar Chart Specs)
// ============================================================================

const ONTOLOGY_7NODE_GRAPH_3RANK_SPEC = Object.freeze({
  id: 'w24-ontology-graph-7n',
  widgetType: 'diagram',
  variant: 'graph',
  title: 'EG-Desk 온톨로지 핵심 구조',
  subtitle: '실제 헤드리스 Firefox SVG 렌더링 + 기하 감사 검증',
  nodes: [
    { id: 'n_hub', label: '온톨로지 허브', sublabel: '지식 중심', tone: 'primary' },
    { id: 'n_board', label: '보드 맥락', sublabel: '공간 배치', tone: 'neutral' },
    { id: 'n_doc', label: '문서 근거', sublabel: '파일 연결', tone: 'neutral' },
    { id: 'n_chat', label: '대화 기억', sublabel: '스레드 요약', tone: 'primary' },
    { id: 'n_flow', label: '작업 흐름', sublabel: '단계 추적', tone: 'warn' },
    { id: 'n_vpc', label: '가상 PC', sublabel: '논리 격리', tone: 'warn' },
    { id: 'n_audit', label: '검증 이력', sublabel: '감사 기록', tone: 'good' },
  ],
  edges: [
    { from: 'n_hub', to: 'n_board', label: '맥락 연결' },
    { from: 'n_hub', to: 'n_doc', label: '근거 수집' },
    { from: 'n_hub', to: 'n_chat', label: '대화 추출' },
    { from: 'n_board', to: 'n_flow', label: '흐름 반영' },
    { from: 'n_doc', to: 'n_vpc', label: '격리 제공' },
    { from: 'n_chat', to: 'n_audit', label: '이력 보존' },
  ],
})

const ONTOLOGY_7NODE_GRAPH_4RANK_SPEC = Object.freeze({
  id: 'w24-ontology-graph-4rank-7n',
  widgetType: 'diagram',
  variant: 'graph',
  title: 'EG-Desk 온톨로지 4계층 흐름',
  subtitle: '1440x900 기본 부팅 독(Dock) 회피 검증용 7노드 그래프',
  nodes: ONTOLOGY_7NODE_GRAPH_3RANK_SPEC.nodes,
  edges: [
    { from: 'n_board', to: 'n_hub', label: '맥락 반영' },
    { from: 'n_doc', to: 'n_hub', label: '근거 수집' },
    { from: 'n_chat', to: 'n_hub', label: '대화 추출' },
    { from: 'n_hub', to: 'n_flow', label: '계획 생성' },
    { from: 'n_hub', to: 'n_vpc', label: '격리 위임' },
    { from: 'n_flow', to: 'n_audit', label: '결과 기록' },
    { from: 'n_vpc', to: 'n_audit', label: '출처 보존' },
  ],
})

const RELEASE_VERIFY_BAR_V1_SPEC = Object.freeze({
  id: 'w24-release-verify-bar',
  widgetType: 'chart',
  variant: 'bar',
  title: '실반영 검증 1차 지표',
  subtitle: '초기 검증 항목별 통과율',
  unit: '%',
  max: 100,
  items: [
    { label: 'SSE 연결 안정성', value: 98, tone: 'good', caption: '실시간 이벤트 스트림 정상' },
    { label: '공간 배치 무충돌', value: 100, tone: 'good', caption: '카드 간 0px² 겹침 유지' },
    { label: '시각 기하 감사', value: 95, tone: 'primary', caption: 'Layer A 결함 0건 확인' },
    { label: '가상 PC 격리 점검', value: 90, tone: 'warn', caption: '세션 필터링 검증 대기' },
  ],
})

const RELEASE_VERIFY_BAR_V2_SPEC = Object.freeze({
  id: 'w24-release-verify-bar',
  widgetType: 'chart',
  variant: 'bar',
  title: '실반영 검증 최종 지표',
  subtitle: '동일 주제 제자리 갱신(in-place) 완료',
  unit: '%',
  max: 100,
  items: [
    { label: 'SSE 연결 안정성', value: 100, tone: 'good', caption: '실시간 왕복 RPC 통과' },
    { label: '공간 배치 무충돌', value: 100, tone: 'good', caption: '카드 간 0px² 겹침 유지' },
    { label: '시각 기하 감사', value: 100, tone: 'good', caption: 'Layer A 결함 0건 확정' },
    { label: '가상 PC 격리 점검', value: 100, tone: 'good', caption: '정리 세션 제외 및 P15 확인' },
  ],
})

// ============================================================================
// TEST 1: Full 9-Step Real Headless Firefox <-> Live Bridge <-> Unified MCP E2E
// ============================================================================

test(
  'Wave 24B Test 1: Full 9-Step Real Headless Firefox (eg-desk-surface.uc.js) <-> Live Isolated Bridge <-> Unified MCP egdesk 2-Process E2E',
  { timeout: 120000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({ width: 1920, height: 1080, resetCameraToUnity: true })
    const { bridge, firefox, bridgePort, bridgeBootMs, ffBootMs, bootState, modulesCheck } = stack

    try {
      // Phase 1 & 2 Assertions: Live Bridge + Real Headless Firefox Overlay + SSE + ChromeUtils Modules
      assert.equal(bridge.health.ok, true, 'Isolated Bridge /health must be ok')
      assert.equal(bridge.health.deskTools, true, 'Isolated Bridge must expose deskTools=true')
      assert.equal(bridge.health.deskApi, '/v1/desk')
      assert.deepEqual(bridge.health.vpc, { ready: true, api: '/v1/vpc' })
      assert.equal(bridge.health.ontology?.ready, true, 'Isolated Bridge ontology store must be ready')

      // Security negative controls: forged cross-site Origin MUST be rejected with HTTP 403
      for (const route of ['/v1/desk/inspect', '/v1/vpc/sessions']) {
        const forged = await bridgeJsonRequest(bridge.baseUrl, 'GET', route, undefined, {
          Origin: 'https://evil.example',
          'Sec-Fetch-Site': 'cross-site',
        })
        assert.equal(forged.status, 403, `Cross-site Origin on ${route} MUST be blocked with 403`)
      }

      assert.equal(bootState.loaderRan, true, 'Isolated boot.sys.mjs must load eg-desk-surface.uc.js')
      assert.equal(bootState.docUri, 'chrome://browser/content/browser.xhtml')
      assert.equal(bootState.hasCanvasLayer, true, 'Real #egd-canvas-layer must mount in browser.xhtml')
      assert.equal(bootState.sseReady.sourceReady, true, 'Real Firefox EventSource MUST be OPEN to isolated Bridge')
      assert.ok(
        typeof bootState.sseReady.browserTransportId === 'string' && bootState.sseReady.browserTransportId.length > 0,
        'Real Firefox SSE ready frame must hold a valid browserTransportId',
      )
      assert.equal(bootState.bridgePortPref, bridgePort, 'Firefox chrome pref egdesk.bridge.port must equal isolated bridgePort')
      assert.equal(bootState.designVirtualOn, true, 'Real Firefox must activate :root.egd-design-virtual')
      assert.equal(bootState.hasDeskTools, true, 'window.__egdesk.state.deskTools must be live')
      assert.equal(bootState.hasVpcHost, true, 'window.__egdesk.state.vpcHost must be live')

      assert.equal(modulesCheck.visualWidgetsLoaded, true, 'EGDeskVisualWidgets.sys.mjs must load via ChromeUtils.importESModule')
      assert.equal(modulesCheck.canvasLayoutLoaded, true, 'EGDeskCanvasLayout.sys.mjs must load via ChromeUtils.importESModule')
      assert.equal(modulesCheck.visualAuditLoaded, true, 'EGDeskVisualAudit.sys.mjs must load via ChromeUtils.importESModule')
      assert.equal(modulesCheck.explicitPort, bridgePort, 'EGDeskBridgePort must resolve isolated bridgePort (NOT 39218)')
      assert.equal(modulesCheck.initialBrowserFocus, false, 'Firefox must be in live Desk mode')
      assert.ok(modulesCheck.viewportRect && modulesCheck.viewportRect.width >= 1200 && modulesCheck.viewportRect.height >= 700)

      // Drive REAL Unified Single-Tool MCP `egdesk` over Live Bridge <-> Real Firefox Wire
      const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 10000 })

      const listRpc = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      assert.equal(listRpc.result.tools.length, 1)
      assert.equal(listRpc.result.tools[0].name, 'egdesk')

      // Negative control: action before initial `egdesk({})` guidance MUST fail
      const preGuideRes = await mcp.callTool('egdesk', { action: 'desk_inspect', args: {} })
      assert.equal(preGuideRes.isError, true)
      assert.equal(parseMcpToolJson(preGuideRes).error.code, 'GUIDANCE_REQUIRED')

      // === STEP 1: `egdesk({})` live guidance ===
      const guideRes = await mcp.callTool('egdesk', {})
      assert.notEqual(guideRes.isError, true, `egdesk({}) failed: ${guideRes.content?.[0]?.text}`)
      const guidance = parseMcpToolJson(guideRes)
      assert.equal(guidance.ok, true)
      assert.equal(guidance.mode, 'guidance')
      assert.equal(typeof guidance.sessionToken, 'string')
      assert.ok(guidance.sessionToken.startsWith('egd-sess-'))
      assert.equal(guidance.context.reachable, true, 'Guidance must receive live board context from real Firefox')

      const deskActions = guidance.actions.filter(a => a.group === 'desk').map(a => a.action)
      assert.deepEqual(deskActions, [
        'desk_inspect',
        'desk_arrange',
        'desk_connect',
        'desk_annotate',
        'desk_choreograph',
        'desk_resource_posture',
        'desk_audit_visual',
      ])

      const rulesBytes = (guidance.rules?.sections || []).reduce(
        (sum, sec) => sum + Buffer.byteLength(sec.text || '', 'utf8'),
        0,
      )
      assert.ok(
        rulesBytes > 0 && rulesBytes <= EGDESK_GUIDANCE_RULES_BUDGET_BYTES,
        `Guidance rules (${rulesBytes}B) must stay within budget (${EGDESK_GUIDANCE_RULES_BUDGET_BYTES}B)`,
      )

      const sessionToken = guidance.sessionToken

      // Negative control: forged sessionToken rejected
      const forgedTokenRes = await mcp.callTool('egdesk', {
        action: 'desk_inspect',
        args: {},
        sessionToken: 'egd-sess-forged-invalid',
      })
      assert.equal(forgedTokenRes.isError, true)
      assert.equal(parseMcpToolJson(forgedTokenRes).error.code, 'INVALID_SESSION_TOKEN')

      // === STEP 2: `desk_inspect` -> hits REAL Firefox `buildLiveDeskInspectSnapshot()` ===
      const inspectRes = await mcp.callTool('egdesk', {
        action: 'desk_inspect',
        args: {},
        sessionToken,
      })
      assert.notEqual(inspectRes.isError, true, `desk_inspect failed: ${inspectRes.content?.[0]?.text}`)
      const inspected = parseMcpToolJson(inspectRes)
      assert.equal(inspected.ok, true)
      assert.equal(inspected.live, true, 'desk_inspect MUST be live from real Firefox over SSE RPC')
      assert.ok(inspected.topography, 'Real Firefox buildLiveDeskInspectSnapshot MUST return topography')
      assert.ok(['horizontal', 'vertical', 'balanced'].includes(inspected.topography.dominantAxis))
      assert.ok(Array.isArray(inspected.topography.clusters))
      assert.ok(
        inspected.topography.viewportWorldSafeRect
        && Number.isFinite(inspected.topography.viewportWorldSafeRect.width)
        && inspected.topography.viewportWorldSafeRect.width > 0
        && Number.isFinite(inspected.topography.viewportWorldSafeRect.height)
        && inspected.topography.viewportWorldSafeRect.height > 0,
        'topography.viewportWorldSafeRect must have real Firefox viewport dimensions',
      )
      assert.ok(
        Number.isFinite(inspected.suggestedFreeAnchor?.x) && Number.isFinite(inspected.suggestedFreeAnchor?.y),
        'desk_inspect must return finite contextual suggestedFreeAnchor',
      )

      // === STEP 3: `desk_annotate` anchor widget #1 (`diagram:graph` Korean 7-node ontology graph) ===
      const createCard1Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: ONTOLOGY_7NODE_GRAPH_3RANK_SPEC,
          placementIntent: {
            relation: 'auto',
            topic: '온톨로지 구조',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(createCard1Res.isError, true, `Step 3 desk_annotate failed: ${createCard1Res.content?.[0]?.text}`)
      const createdCard1 = parseMcpToolJson(createCard1Res)
      assert.equal(createdCard1.ok, true)
      const card1Id = createdCard1.createdId
      assert.ok(typeof card1Id === 'string' && card1Id.length > 0, 'Step 3 must return real spawned card1Id')
      assert.equal(createdCard1.placementDecision?.overlapPx2, 0, 'Anchor widget #1 must have 0px² overlap')

      const card1Dom = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        const layer = document.getElementById('egd-canvas-layer')
        if (!card || !layer) return null
        const rect = card.getBoundingClientRect()
        const svg = card.querySelector('svg')
        const svgRect = svg?.getBoundingClientRect?.() || null
        const nodes = card.querySelectorAll('.egd-widget-flow-node, [data-egd-va-role="diagram-node"]')
        return {
          inCanvasLayer: card.parentElement === layer,
          isWidgetCard: card.classList.contains('egd-widget-card'),
          widgetType: card.dataset.widgetType,
          widgetVariant: card.dataset.widgetVariant,
          rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
          hasSvg: Boolean(svg),
          svgSize: svgRect ? { width: Math.round(svgRect.width), height: Math.round(svgRect.height) } : null,
          nodeCount: nodes.length,
          widgetCardCount: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
        }
      }, card1Id)

      assert.ok(card1Dom, 'Widget #1 DOM element must exist in real Firefox')
      assert.equal(card1Dom.inCanvasLayer, true, 'Widget #1 must be direct child of #egd-canvas-layer')
      assert.equal(card1Dom.isWidgetCard, true)
      assert.equal(card1Dom.widgetType, 'diagram')
      assert.equal(card1Dom.widgetVariant, 'graph')
      assert.equal(card1Dom.hasSvg, true, 'diagram:graph must render real <svg> in Firefox')
      assert.equal(card1Dom.nodeCount, 7, 'Korean 7-node ontology graph must render all 7 nodes in Firefox DOM')
      assert.ok(card1Dom.rect.width >= 320 && card1Dom.rect.height >= 150)
      assert.equal(card1Dom.widgetCardCount, 1)

      // === STEP 4: `desk_annotate` widget #2 (`chart:bar` beside card #1 via explain-anchor) ===
      const createCard2Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: RELEASE_VERIFY_BAR_V1_SPEC,
          placementIntent: {
            anchorIds: [card1Id],
            relation: 'explain-anchor',
            topic: '실반영 검증',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(createCard2Res.isError, true, `Step 4 desk_annotate failed: ${createCard2Res.content?.[0]?.text}`)
      const createdCard2 = parseMcpToolJson(createCard2Res)
      assert.equal(createdCard2.ok, true)
      const card2Id = createdCard2.createdId
      assert.ok(typeof card2Id === 'string' && card2Id.length > 0 && card2Id !== card1Id, 'Step 4 must create distinct card2Id')
      assert.equal(createdCard2.placementDecision?.overlapPx2, 0, 'Widget #2 placementDecision must report 0px² overlap')
      assert.deepEqual(createdCard2.placementDecision?.anchorIdsResolved, [card1Id])

      const pairDom = await firefox.callChrome((id1, id2) => {
        const readRect = (el) => {
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const c1 = document.getElementById(id1)
        const c2 = document.getElementById(id2)
        if (!c1 || !c2) return null
        return {
          rect1: readRect(c1),
          rect2: readRect(c2),
          title2: c2.querySelector('.egd-widget-card-title')?.textContent || '',
          widgetCardCount: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          placementMeta2: c2._placementMeta || null,
        }
      }, card1Id, card2Id)

      assert.ok(pairDom, 'Both widget #1 and widget #2 must exist in real Firefox DOM')
      assert.equal(pairDom.widgetCardCount, 2, 'Total widget card count in #egd-canvas-layer must be 2')
      const liveOverlapPx2 = rectOverlapAreaPx2(pairDom.rect1, pairDom.rect2)
      assert.equal(
        liveOverlapPx2,
        0,
        `Real Firefox DOM getBoundingClientRect overlap between card1 and card2 MUST be 0px² (got ${liveOverlapPx2}px²)`,
      )
      assert.equal(pairDom.title2, RELEASE_VERIFY_BAR_V1_SPEC.title)
      assert.equal(pairDom.placementMeta2?.topic, '실반영 검증')
      assert.deepEqual(pairDom.placementMeta2?.anchorIds, [card1Id])

      // === STEP 5: Re-report same topic '실반영 검증' + same anchor -> IN-PLACE UPDATE (zero duplication!) ===
      const updateCard2Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: RELEASE_VERIFY_BAR_V2_SPEC,
          placementIntent: {
            anchorIds: [card1Id],
            relation: 'explain-anchor',
            topic: '실반영 검증',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(updateCard2Res.isError, true, `Step 5 in-place desk_annotate failed: ${updateCard2Res.content?.[0]?.text}`)
      const updatedCard2 = parseMcpToolJson(updateCard2Res)
      assert.equal(updatedCard2.ok, true)
      assert.equal(updatedCard2.updatedExisting, true, 'Re-reporting same topic + anchor MUST update widget #2 in-place')
      assert.equal(updatedCard2.createdId, card2Id, 'In-place update MUST keep createdId === card2Id')
      assert.equal(updatedCard2.placementDecision?.action, 'update-existing')

      const afterUpdateDom = await firefox.callChrome((id1, id2) => {
        const c1 = document.getElementById(id1)
        const c2 = document.getElementById(id2)
        const r1 = c1.getBoundingClientRect()
        const r2 = c2.getBoundingClientRect()
        return {
          widgetCardCount: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          title2: c2.querySelector('.egd-widget-card-title')?.textContent || '',
          text2: c2.textContent || '',
          rect1: { left: r1.left, top: r1.top, right: r1.right, bottom: r1.bottom, width: r1.width, height: r1.height },
          rect2: { left: r2.left, top: r2.top, right: r2.right, bottom: r2.bottom, width: r2.width, height: r2.height },
        }
      }, card1Id, card2Id)

      assert.equal(afterUpdateDom.widgetCardCount, 2, 'Total widget card count MUST stay 2 (zero duplication)')
      assert.equal(afterUpdateDom.title2, RELEASE_VERIFY_BAR_V2_SPEC.title, 'Card #2 title must reflect in-place update')
      assert.ok(afterUpdateDom.text2.includes('동일 주제 제자리 갱신(in-place) 완료'), 'Card #2 body must reflect updated v2 content')
      assert.equal(rectOverlapAreaPx2(afterUpdateDom.rect1, afterUpdateDom.rect2), 0, 'Overlap must stay 0px² after in-place update')

      // === STEP 6: `desk_audit_visual` single-card Layer A only on real rendered 7-node SVG ontology graph ===
      const singleAuditRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardId: card1Id,
          goal: '온톨로지 구조 설명',
          runDecisionAudit: false,
        },
        sessionToken,
      })
      assert.notEqual(singleAuditRes.isError, true, `Step 6 desk_audit_visual failed: ${singleAuditRes.content?.[0]?.text}`)
      const singleAuditBody = parseMcpToolJson(singleAuditRes)
      assert.equal(singleAuditBody.ok, true)
      assert.deepEqual(singleAuditBody.auditedCardIds, [card1Id])
      assert.equal(
        singleAuditBody.audit.geometryAudit.ok,
        true,
        `Real Firefox Layer A geometryAudit on 7-node ontology graph must have 0 defects: ${JSON.stringify(singleAuditBody.audit.geometryAudit.defects)}`,
      )
      assert.equal(singleAuditBody.audit.pass, true)
      assert.equal(singleAuditBody.audit.status, 'layer_a_only')
      assert.equal(singleAuditBody.audit.decisionCalls, 0)
      assert.equal(singleAuditBody.audit.geometryAudit.defectCount, 0)
      assert.ok(
        singleAuditBody.audit.geometryAudit.summary.elementCount > 0,
        'Real Firefox EGDeskVisualAudit must extract real rendered DOM/SVG elements',
      )

      // === STEP 7: `desk_audit_visual` multi-card with Decision Audit (P7 honest decision_unavailable) ===
      const multiAuditRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardIds: [card1Id, card2Id],
          goal: '실반영 설명',
          runDecisionAudit: true,
        },
        sessionToken,
      })
      assert.notEqual(multiAuditRes.isError, true, `Step 7 multi-card desk_audit_visual failed: ${multiAuditRes.content?.[0]?.text}`)
      const multiAuditBody = parseMcpToolJson(multiAuditRes)
      assert.equal(multiAuditBody.ok, true)
      assert.deepEqual(multiAuditBody.auditedCardIds, [card1Id, card2Id])
      assert.equal(
        multiAuditBody.audit.geometryAudit.ok,
        true,
        `Multi-card Layer A must have 0 defects: ${JSON.stringify(multiAuditBody.audit.geometryAudit.defects)}`,
      )
      assert.equal(multiAuditBody.audit.geometryAudit.defectCount, 0)
      assert.ok(
        multiAuditBody.audit.geometryAudit.summary.elementCount > 0
        && multiAuditBody.audit.geometryAudit.summary.elementCount <= 120,
        `Multi-card elementCount (${multiAuditBody.audit.geometryAudit.summary.elementCount}) must be in (0, 120]`,
      )
      assert.equal(
        multiAuditBody.audit.status,
        'decision_unavailable',
        'Without Gemini key, live Bridge MUST honestly report P7 status=decision_unavailable',
      )
      assert.equal(multiAuditBody.audit.pass, false, 'P7 MUST NEVER fake pass=true when decision layer is unavailable')
      assert.equal(multiAuditBody.audit.ok, false)

      // === STEP 8: Real Firefox Chrome-Context `state.vpcHost` <-> Live Bridge `/v1/vpc/*` Integration ===
      const vpcLiveCreate = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:firefox-live-e2e',
        label: 'Firefox Live E2E',
        agentProfileId: 'firefox-live-agent',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: { allowTools: ['file_list'], allowBoardIds: ['board-w24'] },
      })
      assert.equal(vpcLiveCreate.status, 201, `Create vpc:firefox-live-e2e failed: ${vpcLiveCreate.text}`)

      const vpcPurgedCreate = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:firefox-purged',
        label: 'Firefox Purged Session',
        agentProfileId: 'firefox-purged-agent',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: { allowTools: ['file_list'], allowBoardIds: ['board-w24'] },
      })
      assert.equal(vpcPurgedCreate.status, 201, `Create vpc:firefox-purged failed: ${vpcPurgedCreate.text}`)

      const revokeRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Afirefox-purged/revoke',
        { reason: 'wave24_e2e_revoke' },
      )
      assert.equal(revokeRes.status, 200, `Revoke vpc:firefox-purged failed: ${revokeRes.text}`)

      const purgeRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Afirefox-purged/purge',
        { reason: 'wave24_e2e_purge' },
      )
      assert.equal(purgeRes.status, 200, `Purge vpc:firefox-purged failed: ${purgeRes.text}`)
      assert.equal(purgeRes.json.purged, true)
      assert.equal(purgeRes.json.notice, VPC_PURGED_SOURCE_NOTICE)

      // Execute REAL `state.vpcHost` inside real Firefox chrome context (NO mock fetch!)
      const vpcChromeProof = await firefox.callChrome(async () => {
        const vpcHost = window.__egdesk.state.vpcHost
        const fetched = await vpcHost.fetchSessions()

        const HTML_NS = 'http://www.w3.org/1999/xhtml'
        const hostBox = document.createElementNS(HTML_NS, 'div')
        hostBox.id = 'egd-wave24-vpc-test-host'
        document.documentElement.appendChild(hostBox)

        try {
          const pill = vpcHost.renderHostSwitchPill(hostBox, fetched.sessions)
          const buttons = pill
            ? Array.from(pill.querySelectorAll('.egd-vpc-host-pill-btn')).map(btn => ({
                hostId: btn.getAttribute('data-vpc-host-id'),
                label: btn.textContent,
                ariaPressed: btn.getAttribute('aria-pressed'),
              }))
            : []

          const liveBtn = pill?.querySelector?.('[data-vpc-host-id="vpc:firefox-live-e2e"]') || null
          liveBtn?.click?.()
          const afterSwitchHost = vpcHost.getActiveHost()
          const afterSwitchDataset = document.documentElement.dataset.egdVpcHost
          const afterSwitchPressed = liveBtn?.getAttribute('aria-pressed') || null

          vpcHost.setActiveHost(vpcHost.OWNER_HOST_ID)

          const badge = vpcHost.formatProvenanceBadge({ status: 'purged' })
          hostBox.appendChild(badge)
          const badgeInfo = {
            text: badge.textContent,
            className: badge.className,
            statusAttr: badge.getAttribute('data-vpc-provenance-status'),
            titleAttr: badge.getAttribute('title'),
            connected: badge.isConnected,
          }

          return {
            fetched,
            pillMounted: Boolean(pill && pill.isConnected),
            buttons,
            afterSwitchHost,
            afterSwitchDataset,
            afterSwitchPressed,
            restoredHost: vpcHost.getActiveHost(),
            badgeInfo,
          }
        } finally {
          hostBox.remove()
        }
      })

      assert.equal(vpcChromeProof.fetched.ok, true, `Firefox chrome state.vpcHost.fetchSessions() failed: ${JSON.stringify(vpcChromeProof.fetched)}`)
      assert.equal(vpcChromeProof.fetched.isolationNotice, VPC_ISOLATION_NOTICE)
      const fetchedById = new Map(vpcChromeProof.fetched.sessions.map(s => [s.vpcId, s]))
      assert.equal(fetchedById.get('vpc:firefox-live-e2e')?.status, 'active', 'Live session must normalize to active')
      assert.equal(fetchedById.get('vpc:firefox-purged')?.status, 'purged', 'Purged session must normalize to purged')

      assert.equal(vpcChromeProof.pillMounted, true, 'renderHostSwitchPill must mount in real Firefox DOM')
      assert.deepEqual(
        vpcChromeProof.buttons.map(b => b.hostId),
        [OWNER_HOST_ID, 'vpc:firefox-live-e2e'],
        'Host switch pill MUST mount ONLY pc:owner + vpc:firefox-live-e2e and strictly omit vpc:firefox-purged',
      )
      assert.equal(vpcChromeProof.buttons[0].label, '내 PC')
      assert.equal(vpcChromeProof.afterSwitchHost, 'vpc:firefox-live-e2e')
      assert.equal(vpcChromeProof.afterSwitchDataset, 'vpc:firefox-live-e2e')
      assert.equal(vpcChromeProof.afterSwitchPressed, 'true')
      assert.equal(vpcChromeProof.restoredHost, OWNER_HOST_ID)

      assert.equal(vpcChromeProof.badgeInfo.connected, true)
      assert.equal(vpcChromeProof.badgeInfo.text, '출처 가상 PC 기록이 정리됨')
      assert.equal(vpcChromeProof.badgeInfo.statusAttr, 'purged')
      assert.ok(vpcChromeProof.badgeInfo.className.includes('egd-vpc-purged-notice'))

      // === STEP 9: Negative Control inside Real Firefox Chrome Context ===
      const injected = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        if (!card) return null
        const body = card.querySelector('.egd-widget-card-body') || card
        const HTML_NS = 'http://www.w3.org/1999/xhtml'
        const target = body.querySelector('.egd-widget-bar-label, .egd-widget-bar-row, .egd-widget-subtitle') || body.firstElementChild
        const bodyRect = body.getBoundingClientRect()
        const targetRect = target ? target.getBoundingClientRect() : bodyRect

        body.style.position = 'relative'
        const intruder = document.createElementNS(HTML_NS, 'div')
        intruder.id = 'egd-wave24-injected-overlap-todo'
        intruder.setAttribute('data-egd-va-role', 'label')
        intruder.textContent = 'TODO'
        intruder.style.position = 'absolute'
        intruder.style.left = `${Math.max(4, Math.round(targetRect.left - bodyRect.left))}px`
        intruder.style.top = `${Math.max(4, Math.round(targetRect.top - bodyRect.top))}px`
        intruder.style.width = `${Math.max(90, Math.round(Math.min(180, targetRect.width || 120)))}px`
        intruder.style.height = `${Math.max(26, Math.round(Math.min(48, targetRect.height || 28)))}px`
        intruder.style.fontSize = '13px'
        intruder.style.zIndex = '99'
        body.appendChild(intruder)

        const r = intruder.getBoundingClientRect()
        return {
          injectedId: intruder.id,
          rect: { left: r.left, top: r.top, width: r.width, height: r.height },
          targetRect: { left: targetRect.left, top: targetRect.top, width: targetRect.width, height: targetRect.height },
        }
      }, card2Id)

      assert.ok(injected && injected.rect.width > 0 && injected.rect.height > 0, 'Injected negative-control node must have real rendered rect')

      const negAuditRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardId: card2Id,
          goal: '실반영 결함 탐지 검증',
          runDecisionAudit: true,
        },
        sessionToken,
      })
      assert.notEqual(negAuditRes.isError, true, `Step 9 negative-control desk_audit_visual failed: ${negAuditRes.content?.[0]?.text}`)
      const negAuditBody = parseMcpToolJson(negAuditRes)
      assert.equal(negAuditBody.ok, true)
      assert.deepEqual(negAuditBody.auditedCardIds, [card2Id])
      assert.equal(negAuditBody.audit.stage, 'layer_a_geometry', 'Layer A MUST fail fast before Decision layer')
      assert.equal(negAuditBody.audit.status, 'geometry_failed')
      assert.equal(negAuditBody.audit.pass, false)
      assert.equal(negAuditBody.audit.ok, false)
      assert.equal(negAuditBody.audit.decisionCalls, 0, 'Layer A fail-fast MUST make 0 decision calls')
      assert.equal(negAuditBody.audit.geometryAudit.ok, false)
      assert.ok(negAuditBody.audit.geometryAudit.defectCount >= 2)

      const defectCodes = new Set(negAuditBody.audit.geometryAudit.defects.map(d => d.code))
      assert.ok(
        defectCodes.has('empty_placeholder'),
        `Layer A MUST catch empty_placeholder ("TODO"); got codes: ${JSON.stringify([...defectCodes])}`,
      )
      assert.ok(
        defectCodes.has('inner_element_overlap'),
        `Layer A MUST catch inner_element_overlap; got codes: ${JSON.stringify([...defectCodes])}`,
      )

      const totalMs = Date.now() - t0
      t.diagnostic(
        `[Wave 24B Test 1 PASS] total=${totalMs}ms bridgeBoot=${bridgeBootMs}ms firefoxBoot=${ffBootMs}ms `
        + `bridgePort=${bridgePort} marionettePort=${firefox.marionettePort} `
        + `card1=${card1Id} (elements=${singleAuditBody.audit.geometryAudit.summary.elementCount}, defects=0) `
        + `card2=${card2Id} (in-place updated, overlap=0px²) `
        + `multiCardElements=${multiAuditBody.audit.geometryAudit.summary.elementCount} `
        + `negDefects=${JSON.stringify([...defectCodes])}`,
      )
    } finally {
      await stack.teardown()
    }
  },
)

// ============================================================================
// TEST 2: Real-Firefox 1440x900 Default-Boot Defect-Proof Regression Gates
//         (Exposes 3 genuine real-Firefox production defects for int-wt fix!)
// ============================================================================

test(
  'Wave 24B Test 2 (Defect Proofs #1/#2/#3): Real Firefox 1440x900 default-boot topography HUD-inset fidelity, dock-clearance, & multi-card defect IDs',
  { timeout: 120000 },
  async (t) => {
    const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: false })
    const { bridge, firefox } = stack

    try {
      const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 10000 })
      const guideRes = await mcp.callTool('egdesk', {})
      assert.notEqual(guideRes.isError, true)
      const sessionToken = parseMcpToolJson(guideRes).sessionToken

      let card1Id = null
      let card2Id = null

      await t.test(
        'Defect Proof #1: collectLiveDeskTopographyState() (eg-desk-surface.uc.js:47537-47552) must not double-subtract DEFAULT_HUD_SAFE_INSETS',
        async () => {
          const inspectRes = await mcp.callTool('egdesk', { action: 'desk_inspect', args: {}, sessionToken })
          assert.notEqual(inspectRes.isError, true)
          const inspected = parseMcpToolJson(inspectRes)
          assert.equal(inspected.live, true)

          const zoom = inspected.camera?.zoom || 1
          const safe = inspected.viewport
          const safeWorld = inspected.topography?.viewportWorldSafeRect
          assert.ok(safe && safeWorld, 'Live inspect must return viewport and topography.viewportWorldSafeRect')

          const expectedSafeWorldW = safe.width / zoom
          const expectedSafeWorldH = safe.height / zoom
          const widthDelta = Math.abs(safeWorld.width - expectedSafeWorldW)
          const heightDelta = Math.abs(safeWorld.height - expectedSafeWorldH)

          assert.ok(
            widthDelta <= 8 && heightDelta <= 8,
            `Double HUD inset bug at eg-desk-surface.uc.js:47537-47552: `
            + `safeViewportRect() already measured HUD-cleared ${safe.width}x${safe.height} (expected world ${expectedSafeWorldW.toFixed(1)}x${expectedSafeWorldH.toFixed(1)} at zoom=${zoom}), `
            + `but computeBoardTopography() subtracted DEFAULT_HUD_SAFE_INSETS a second time yielding ${safeWorld.width}x${safeWorld.height} `
            + `(lost ${widthDelta.toFixed(1)}x${heightDelta.toFixed(1)} world px AND shifted viewportWorldRect above #egd-dock so computeHudOverlapPx2 returns 0 for dock collisions!)`,
          )
        },
      )

      await t.test(
        'Defect Proof #2: 1440x900 default-boot contextual placement of 4-rank 7-node ontology graph + explain-anchor bar chart must have 0 #egd-dock hud_occlusion',
        async () => {
          const c1Res = await mcp.callTool('egdesk', {
            action: 'desk_annotate',
            args: {
              kind: 'widget',
              spec: ONTOLOGY_7NODE_GRAPH_4RANK_SPEC,
              placementIntent: { relation: 'auto', topic: '온톨로지 4계층' },
              autoAvoidOverlap: true,
            },
            sessionToken,
          })
          assert.notEqual(c1Res.isError, true)
          card1Id = parseMcpToolJson(c1Res).createdId

          const c2Res = await mcp.callTool('egdesk', {
            action: 'desk_annotate',
            args: {
              kind: 'widget',
              spec: RELEASE_VERIFY_BAR_V1_SPEC,
              placementIntent: { anchorIds: [card1Id], relation: 'explain-anchor', topic: '실반영 검증' },
              autoAvoidOverlap: true,
            },
            sessionToken,
          })
          assert.notEqual(c2Res.isError, true)
          card2Id = parseMcpToolJson(c2Res).createdId

          const auditRes = await mcp.callTool('egdesk', {
            action: 'desk_audit_visual',
            args: { cardIds: [card1Id, card2Id], goal: '1440x900 HUD 회피 검증', runDecisionAudit: false },
            sessionToken,
          })
          assert.notEqual(auditRes.isError, true)
          const auditBody = parseMcpToolJson(auditRes)
          const hudDefects = (auditBody.audit.geometryAudit.defects || []).filter(d => d.code === 'hud_occlusion')

          assert.equal(
            hudDefects.length,
            0,
            `1440x900 default-boot placement must have 0 hud_occlusion defects (bugs at eg-desk-surface.uc.js:47546-47552, 47996-48009 & EGDeskCanvasLayout.sys.mjs:2194-2234); got: ${JSON.stringify(hudDefects)}`,
          )
          assert.equal(
            auditBody.audit.geometryAudit.ok,
            true,
            `1440x900 default-boot multi-card Layer A must pass with 0 defects; got: ${JSON.stringify(auditBody.audit.geometryAudit.defects)}`,
          )
        },
      )

      await t.test(
        'Defect Proof #3: multi-card audit_visual merge (eg-desk-surface.uc.js:48530-48539) must not double-prefix cardId or prefix HUD/neighbor IDs',
        async () => {
          assert.ok(card1Id && card2Id, 'Cards from subtest 2b must exist')
          // Deliberately move card2 onto #egd-dock inside real Firefox DOM to guarantee a card-level hud_occlusion defect
          await firefox.callChrome((cid) => {
            const card = document.getElementById(cid)
            const dock = document.getElementById('egd-dock')
            const layer = document.getElementById('egd-canvas-layer')
            if (!card || !dock || !layer) return
            const zoom = window.__egdesk.state.zoom || 1
            const panX = window.__egdesk.state.pan?.x || 0
            const panY = window.__egdesk.state.pan?.y || 0
            const dr = dock.getBoundingClientRect()
            const worldX = Math.round((dr.left - panX) / zoom)
            const worldY = Math.round((dr.top - panY) / zoom)
            card.style.left = `${worldX}px`
            card.style.top = `${worldY}px`
          }, card2Id)

          const auditRes = await mcp.callTool('egdesk', {
            action: 'desk_audit_visual',
            args: { cardIds: [card1Id, card2Id], goal: '다중 카드 결함 ID 검증', runDecisionAudit: false },
            sessionToken,
          })
          assert.notEqual(auditRes.isError, true)
          const auditBody = parseMcpToolJson(auditRes)
          const defects = auditBody.audit.geometryAudit.defects || []
          const hudDefects = defects.filter(d => d.code === 'hud_occlusion')
          assert.ok(hudDefects.length >= 1, 'Forced dock overlap negative control must emit at least 1 hud_occlusion defect')

          const badElementIds = defects
            .map(d => d.elementId)
            .filter(id => typeof id === 'string' && /^([^:]+):\1$/.test(id))
          const badHudOtherIds = hudDefects
            .map(d => d.otherElementId)
            .filter(id => typeof id === 'string' && id.includes(':'))

          assert.deepEqual(
            badElementIds,
            [],
            `Multi-card audit_visual merge (eg-desk-surface.uc.js:48531) MUST NOT double-prefix cardId as "cardId:cardId"; got: ${JSON.stringify(badElementIds)}`,
          )
          assert.deepEqual(
            badHudOtherIds,
            [],
            `Multi-card audit_visual merge (eg-desk-surface.uc.js:48532) MUST NOT prefix HUD otherElementId as "cardId:egd-dock"; got: ${JSON.stringify(badHudOtherIds)}`,
          )
        },
      )
    } finally {
      await stack.teardown()
    }
  },
)
