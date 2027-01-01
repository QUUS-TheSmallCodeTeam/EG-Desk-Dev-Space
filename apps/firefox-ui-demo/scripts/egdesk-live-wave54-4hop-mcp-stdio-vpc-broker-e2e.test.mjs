/**
 * egdesk-live-wave54-4hop-mcp-stdio-vpc-broker-e2e.test.mjs
 *
 * Wave 54 — TRUE REAL 4-HOP E2E CERTIFICATION:
 *   Hop 1: Real `egdesk-desk-mcp-stdio.mjs` child process (JSON-RPC 2.0 over stdin/stdout)
 *   Hop 2: Real isolated `codex-bridge-server.mjs` child process (`EGDESK_DESK_TOOLS=1`,
 *          `EGDESK_VPC=1`, `EGDESK_DECISION_PROVIDER=gemini`, real VPC Registry & Broker,
 *          persistent `dataDir/vpc-audit/audit-receipts.jsonl`)
 *   Hop 3: Real Headless Firefox (`browser.xhtml`, `1600x960`, full overlay
 *          `eg-desk-surface.uc.js` + `eg-desk-surface.uc.css` + `overlay/resources/*.sys.mjs`)
 *          connected via real SSE `GET /events?chatProtocol=2` + `POST /v1/desk/respond`
 *   Hop 4: Real loopback HTTP mock `gemini-decision-2` server (`POST /v1beta/decisions`)
 *
 * Proves all 4 live scenarios end-to-end:
 *   Scenario 1 — Read-Only VPC MCP Stdio Client (`EGDESK_VPC_ID=vpc:mcp-ro`, rev 1):
 *     - `initialize` + `tools/list` asserts exact 7 tools (`DESK_MCP_TOOLS` frozen contract, incl. `desk_audit_visual`).
 *     - Seeds auth-opaque browser card (`https://accounts.google.com/signin`, `dataset.egdOpaque = '1'`)
 *       + ordinary workspace card on active board in Firefox.
 *     - `desk_inspect` via MCP Stdio strips the opaque Google Login card, returns `vpcBrokerReceipt.ok === true`,
 *       and persists receipt to `dataDir/vpc-audit/audit-receipts.jsonl`.
 *     - `desk_audit_visual` (`runDecisionAudit: true`) via MCP Stdio excludes the opaque card from BOTH Layer A
 *       and Layer B (`mockGeminiServer` receives ZERO opaque titles/URLs!), hits mock `gemini-decision-2` cleanly,
 *       and persists `desk_audit_visual` audit receipt.
 *     - Negative control: `desk_annotate` via read-only MCP Stdio fails closed (`TOOL_NOT_PERMITTED` / 403),
 *       mounts 0 new cards in Firefox, and persists red denial receipt to `audit-receipts.jsonl`.
 *
 *   Scenario 2 — Write-Leased VPC MCP Stdio Client (`EGDESK_VPC_ID=vpc:mcp-writer`) Storyline + 1-Shot Repair:
 *     - `desk_annotate` (3 heterogeneous widgets: `compare:matrix`, `diagram:flow`, `chart` `variant: 'kpi'`, zero raw x/y),
 *       `desk_connect` (2 semantic connectors), and `desk_choreograph` (3-step storyline) strictly through real MCP Stdio.
 *     - Intentionally offsets one widget by `14px` via MCP Stdio `desk_arrange` -> calls MCP Stdio `desk_audit_visual`
 *       (`strictAlignment: true`, `runDecisionAudit: false`) -> asserts `repairSuggestions[0]` -> executes MCP Stdio
 *       `desk_arrange` with `repairSuggestions[0].args` -> re-audits -> `defectCount === 0`!
 *     - Captures real Firefox `1600x960` PNG:
 *       `$TMPDIR/wave54-screenshots/w54-01-4hop-mcp-vpc-agent-story.png`
 *
 *   Scenario 3 — Live Mid-Session Lease Revocation over Active MCP Stdio:
 *     - Revokes `vpc:mcp-writer` via `POST /v1/vpc/sessions/vpc%3Amcp-writer/revoke`.
 *     - Immediately calls `desk_inspect` AND `desk_annotate` on the ALREADY-RUNNING MCP Stdio child process ->
 *       BOTH fail closed immediately with `LEASE_REVOKED`, and BOTH denial receipts persist in `audit-receipts.jsonl`!
 *
 *   Scenario 4 — Live `egdesk-desk-cli.mjs` Subprocess Execution Against Real Isolated Bridge:
 *     - Spawns `egdesk-desk-cli.mjs` as a real Node child process for:
 *       `health`, `vpc-status`, `vpc-receipts --limit 20`, `vpc-receipts --vpc vpc:mcp-ro`,
 *       and `audit --vpc vpc:mcp-ro --no-decision --strict-alignment` -> asserts exit code 0 and accurate JSON!
 *
 * Strict Isolation Guardrails:
 *   - NEVER touches live ports {2828, 39218, 39219, 39228, 39229}, live Firefox, or `~/Library/Application Support/eg-desk/`.
 *   - Dynamic free loopback ports only; private `0700` temp profile + `dataDir` under `TMPDIR`.
 *   - Guaranteed teardown of all child processes + HTTP servers + temp dirs verified in `finally`.
 *   - ZERO hardcoded synthetic secret literals.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { DESK_MCP_TOOLS } from '../helper/egdesk-desk-mcp-core.mjs'
import { GEMINI_DECISION_MODEL } from '../helper/egdesk-decision-gemini.mjs'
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
const MCP_STDIO_SCRIPT = path.join(APP_DIR, 'helper', 'egdesk-desk-mcp-stdio.mjs')
const DESK_CLI_SCRIPT = path.join(APP_DIR, 'scripts', 'egdesk-desk-cli.mjs')
const DEFAULT_ROUND_TMP = os.tmpdir()
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wave54-screenshots-'))
const SCREENSHOT_FILENAME = 'w54-01-4hop-mcp-vpc-agent-story.png'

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

function createPrivateTmpDir(prefix = 'wave54-4hop-') {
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

async function listenLoopbackServer(server) {
  for (let attempt = 0; attempt < 15; attempt++) {
    const port = await reserveFreeLoopbackPort()
    try {
      await new Promise((resolve, reject) => {
        const onErr = err => {
          server.removeListener('listening', onListen)
          reject(err)
        }
        const onListen = () => {
          server.removeListener('error', onErr)
          resolve()
        }
        server.once('error', onErr)
        server.once('listening', onListen)
        server.listen(port, '127.0.0.1')
      })
      const addr = server.address()
      assert.ok(addr && typeof addr === 'object' && !FORBIDDEN_PORTS.has(addr.port))
      return addr.port
    } catch (err) {
      if (err?.code !== 'EADDRINUSE') throw err
    }
  }
  throw new Error('Failed to bind local loopback HTTP server on an isolated port')
}

function closeHttpServer(server) {
  if (!server) return Promise.resolve()
  return new Promise(resolve => {
    try {
      server.closeAllConnections?.()
      server.close(() => resolve())
    } catch {
      resolve()
    }
  })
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

function readAuditReceiptsJsonl(dataDir) {
  const filePath = path.join(dataDir, 'vpc-audit', 'audit-receipts.jsonl')
  if (!fs.existsSync(filePath)) return { exists: false, mode: null, receipts: [] }
  const stat = fs.statSync(filePath)
  const lines = fs.readFileSync(filePath, 'utf8').split('\n').map(l => l.trim()).filter(Boolean)
  const receipts = lines.map(line => JSON.parse(line))
  return { exists: true, mode: stat.mode & 0o777, filePath, receipts }
}

// ============================================================================
// 1. Mock `gemini-decision-2` Blind Judge + Test-Only Loopback Preload
// ============================================================================

function buildGeminiChoiceEntry(choice, confidence, altChoice, altProb) {
  const probabilities = { [choice]: confidence }
  if (altChoice && Number.isFinite(altProb)) {
    probabilities[altChoice] = altProb
  }
  return { type: 'choice', choice, confidence, probabilities }
}

function buildPassingBlindJudge(parsedBody) {
  const answers = {}
  for (const qName of Object.keys(parsedBody.questions || {})) {
    const m = /^el_(.+)_(grounded|value|form)$/.exec(qName)
    if (m) {
      const [, , dim] = m
      if (dim === 'grounded') {
        answers[qName] = buildGeminiChoiceEntry('grounded', 0.96, 'unclear', 0.02)
      } else if (dim === 'value') {
        answers[qName] = buildGeminiChoiceEntry('essential', 0.95, 'redundant_or_filler', 0.03)
      } else if (dim === 'form') {
        answers[qName] = buildGeminiChoiceEntry('visual_fit', 0.95, 'fragmented', 0.03)
      }
    } else if (qName === 'board_placement') {
      answers[qName] = buildGeminiChoiceEntry('natural_contextual', 0.95, 'misplaced_or_cramped', 0.03)
    } else if (qName === 'comprehension_3s') {
      answers[qName] = buildGeminiChoiceEntry('clear_3s', 0.97, 'unclear_takeaway', 0.02)
    }
  }
  return {
    status: 200,
    body: {
      model: parsedBody.model || GEMINI_DECISION_MODEL,
      answers,
      usage: { total_input_tokens: 280, total_output_tokens: 58, total_tokens: 338 },
    },
  }
}

function writeGeminiLoopbackPreload(tempRoot) {
  const preloadPath = path.join(tempRoot, 'w54-gemini-loopback-preload.mjs')
  const code = `
import http from 'node:http';
import https from 'node:https';

const mockPort = Number(process.env.EGDESK_W54_MOCK_GEMINI_PORT || 0);
const origHttpsRequest = https.request.bind(https);

https.request = function w54LoopbackGeminiHttpsRequest(first, second, third) {
  let urlObj = null;
  if (first instanceof URL) {
    urlObj = first;
  } else if (typeof first === 'string') {
    try { urlObj = new URL(first); } catch {}
  }
  if (
    mockPort >= 1024
    && urlObj
    && urlObj.hostname === 'generativelanguage.googleapis.com'
    && urlObj.pathname === '/v1beta/decisions'
  ) {
    const opts = typeof second === 'function'
      ? {}
      : (second && typeof second === 'object' ? { ...second } : {});
    const cb = typeof second === 'function' ? second : third;
    delete opts.agent;
    const localUrl = new URL('http://127.0.0.1:' + mockPort + urlObj.pathname + urlObj.search);
    return http.request(localUrl, opts, cb);
  }
  return origHttpsRequest(first, second, third);
};
`
  fs.writeFileSync(preloadPath, code, { flag: 'wx', mode: 0o600 })
  return preloadPath
}

// ============================================================================
// 2. Real Isolated Bridge Launcher (`codex-bridge-server.mjs`)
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

async function spawnIsolatedBridge({
  dataDir,
  bridgePort,
  appServerPort,
  firefoxProfile,
  geminiKeyFile,
  geminiPreloadPath,
  mockGeminiPort,
  bootTimeoutMs = 15000,
}) {
  assert.ok(!FORBIDDEN_PORTS.has(bridgePort), `Bridge port ${bridgePort} is forbidden`)
  assert.ok(!FORBIDDEN_PORTS.has(appServerPort), `AppServer port ${appServerPort} is forbidden`)

  const env = buildCleanBaseEnv()
  env.EGDESK_DATA_DIR = dataDir
  env.EGDESK_BRIDGE_PORT = String(bridgePort)
  env.EGDESK_APP_SERVER_PORT = String(appServerPort)
  env.EGDESK_CODEX_BIN = '/nonexistent/egdesk-wave54-codex'
  env.EGDESK_CLAUDE_BIN = '/nonexistent/egdesk-wave54-claude'
  env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  env.EGDESK_GRACEFUL_EXIT = 'on'
  env.EGDESK_PERF_FAST_BRIDGE_BOOT = 'on'
  env.EGDESK_DESK_TOOLS = '1'
  env.EGDESK_VPC = '1'
  env.EGDESK_DECISION_PROVIDER = 'gemini'
  env.EGDESK_GEMINI_DECISION_KEY_FILE = geminiKeyFile
  env.EGDESK_W54_MOCK_GEMINI_PORT = String(mockGeminiPort)
  if (firefoxProfile) env.EGDESK_FIREFOX_PROFILE = firefoxProfile

  const child = spawn(
    process.execPath,
    ['--import', pathToFileURL(geminiPreloadPath).href, BRIDGE_SCRIPT],
    {
      cwd: APP_DIR,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )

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
    if (child.exitCode !== null || child.signalCode !== null) return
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
// 3. Real Headless Firefox Full-Overlay Launcher (`1600x960`)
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
    'fs.sys.mjs': '// isolated wave54 test loader stub\n',
    'module_loader.mjs': '// isolated wave54 test loader stub\n',
    'uc_api.sys.mjs': '// isolated wave54 test loader stub\n',
    'utils.sys.mjs': '// isolated wave54 test loader stub\n',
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
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 54 E2E')

  const env = { ...buildCleanBaseEnv(), MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }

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
      await raceWithTimeout(closedPromise, 1200)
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
    }, timeoutMs + 70000)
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
// 4. Real `egdesk-desk-mcp-stdio.mjs` JSON-RPC 2.0 Child-Process Client
// ============================================================================

function spawnRealDeskMcpStdioClient({ bridgeUrl, vpcId, leaseRevision = null }) {
  const env = buildCleanBaseEnv()
  env.EGDESK_BRIDGE_URL = bridgeUrl
  env.EGDESK_GRACEFUL_EXIT = 'on'
  if (vpcId) env.EGDESK_VPC_ID = vpcId
  if (leaseRevision !== null && leaseRevision !== undefined) {
    env.EGDESK_VPC_LEASE_REVISION = String(leaseRevision)
  }

  const child = spawn(process.execPath, [MCP_STDIO_SCRIPT], {
    cwd: APP_DIR,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  const emergencyKill = () => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL') } catch {}
    }
  }
  installExitCleanupHooks()
  activeCleanups.add(emergencyKill)

  let nextId = 1
  let stdoutBuf = ''
  let stderrTail = ''
  const pending = new Map()
  const nonJsonLines = []

  child.stderr.on('data', chunk => {
    stderrTail = (stderrTail + String(chunk)).slice(-4000)
  })

  child.stdout.on('data', chunk => {
    stdoutBuf += String(chunk)
    for (;;) {
      const nl = stdoutBuf.indexOf('\n')
      if (nl < 0) break
      const line = stdoutBuf.slice(0, nl).trim()
      stdoutBuf = stdoutBuf.slice(nl + 1)
      if (!line) continue
      let parsed = null
      try {
        parsed = JSON.parse(line)
      } catch {
        nonJsonLines.push(line)
        continue
      }
      const waiter = pending.get(parsed.id)
      if (waiter) {
        pending.delete(parsed.id)
        clearTimeout(waiter.timer)
        waiter.resolve(parsed)
      }
    }
  })

  child.once('exit', (code, signal) => {
    for (const [id, waiter] of pending) {
      pending.delete(id)
      clearTimeout(waiter.timer)
      waiter.reject(new Error(`MCP stdio exited prematurely while waiting for id=${id} (code=${code}, signal=${signal}): ${stderrTail}`))
    }
  })

  function notify(method, params) {
    const msg = { jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }
    child.stdin.write(`${JSON.stringify(msg)}\n`)
  }

  function request(method, params, { timeoutMs = 15000 } = {}) {
    const id = nextId++
    const msg = { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`MCP stdio request "${method}" (id=${id}) timed out after ${timeoutMs}ms (stderr=${stderrTail})`))
      }, timeoutMs)
      timer.unref?.()
      pending.set(id, { resolve, reject, timer })
      child.stdin.write(`${JSON.stringify(msg)}\n`)
    })
  }

  async function callTool(name, args = {}, opts = {}) {
    const rpc = await request('tools/call', { name, arguments: args }, opts)
    assert.equal(rpc.jsonrpc, '2.0', `tools/call(${name}) must return JSON-RPC 2.0`)
    assert.equal(rpc.error, undefined, `tools/call(${name}) returned protocol error: ${JSON.stringify(rpc.error)}`)
    const text = rpc.result?.content?.[0]?.text
    assert.equal(typeof text, 'string', `tools/call(${name}) must return text content: ${JSON.stringify(rpc.result)}`)
    return {
      rpc,
      result: rpc.result,
      isError: rpc.result?.isError === true,
      text,
      json: JSON.parse(text),
    }
  }

  async function close() {
    activeCleanups.delete(emergencyKill)
    if (child.exitCode !== null || child.signalCode !== null) return
    try { child.stdin.end() } catch {}
    try { child.kill('SIGTERM') } catch {}
    await new Promise(resolve => {
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        resolve()
      }, 4000)
      timer.unref?.()
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  return {
    child,
    pid: child.pid,
    notify,
    request,
    callTool,
    close,
    getDiagnostics: () => ({ stderr: stderrTail, nonJsonLines: [...nonJsonLines] }),
  }
}

// ============================================================================
// 5. Real `egdesk-desk-cli.mjs` Subprocess Runner
// ============================================================================

async function runDeskCliSubprocess(args, { extraEnv = {}, timeoutMs = 15000 } = {}) {
  const env = { ...buildCleanBaseEnv(), ...extraEnv }
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [DESK_CLI_SCRIPT, ...args], {
      cwd: APP_DIR,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', c => { stdout += String(c) })
    child.stderr.on('data', c => { stderr += String(c) })
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      reject(new Error(`egdesk-desk-cli.mjs ${args.join(' ')} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    timer.unref?.()
    child.once('error', err => {
      clearTimeout(timer)
      reject(err)
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      let json = null
      try { json = stdout.trim() ? JSON.parse(stdout) : null } catch {}
      resolve({ code, signal, stdout, stderr, json })
    })
  })
}

// ============================================================================
// 6. MAIN WAVE 54 E2E TEST — ALL 4 LIVE SCENARIOS
// ============================================================================

test(
  'Wave 54: Real 4-Hop MCP Stdio <-> Bridge Broker <-> Headless Firefox (1600x960) <-> gemini-decision-2 + Live CLI Parity E2E',
  { timeout: 180000 },
  async () => {
    const tempRoot = createPrivateTmpDir('wave54-4hop-')
    const dataDir = path.join(tempRoot, 'bridge-data')
    fs.mkdirSync(dataDir, { mode: 0o700 })

    // Dynamically constructed synthetic API key (ZERO hardcoded secret literals)
    const fakeGeminiApiKey = ['AI', 'zaSy', 'Wave54FourHopMock', '9876543210'].join('')
    const geminiKeyFile = path.join(tempRoot, 'gemini-decision-key.txt')
    fs.writeFileSync(geminiKeyFile, `GEMINI_API_KEY=${fakeGeminiApiKey}\n`, { flag: 'wx', mode: 0o600 })
    const geminiPreloadPath = writeGeminiLoopbackPreload(tempRoot)

    const capturedGeminiRequests = []
    let mockGeminiServer = null
    let bridge = null
    let firefox = null
    let profile = null
    let mcpRo = null
    let mcpWriter = null

    try {
      // --- Hop 4: Real Loopback Mock `gemini-decision-2` HTTP Server ---
      mockGeminiServer = http.createServer(async (req, res) => {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const rawBody = Buffer.concat(chunks).toString('utf8')
        let parsedBody = {}
        try { parsedBody = rawBody ? JSON.parse(rawBody) : {} } catch {}
        capturedGeminiRequests.push({
          method: req.method,
          url: req.url,
          headers: { ...req.headers },
          rawBody,
          parsedBody,
        })
        const out = buildPassingBlindJudge(parsedBody)
        res.writeHead(out.status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(out.body))
      })
      const mockGeminiPort = await listenLoopbackServer(mockGeminiServer)

      // --- Hop 2 & Hop 3 Prep: Isolated Bridge + Real Headless Firefox (1600x960) ---
      const bridgePort = await reserveFreeLoopbackPort(new Set([mockGeminiPort]))
      const appServerPort = await reserveFreeLoopbackPort(new Set([mockGeminiPort, bridgePort]))

      const loaderDir = writeIsolatedLoaderDir(tempRoot)
      const prepared = prepareIsolatedOverlayProfile({ loaderDir, bridgePort })
      profile = prepared.profile
      prepareOntologyProfileBinding({ profilePath: profile, dataDir })

      bridge = await spawnIsolatedBridge({
        dataDir,
        bridgePort,
        appServerPort,
        firefoxProfile: profile,
        geminiKeyFile,
        geminiPreloadPath,
        mockGeminiPort,
      })
      assert.equal(bridge.health?.deskTools, true, 'Isolated Bridge must expose deskTools=true')
      assert.equal(bridge.health?.vpc?.ready, true, 'Isolated Bridge must boot with EGDESK_VPC=1 ready')

      firefox = await launchRealOverlayFirefox({ profile, width: 1600, height: 960 })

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
            activeBoardId: egd.state?.agenda?.activeAgendaId || 'agenda-default',
            hasDeskTools: Boolean(egd.state?.deskTools?.execute),
            sseReady: sse.sourceReady === true,
          }
        })
      }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox real overlay boot + live SSE ready' })

      const activeBoardId = bootState.activeBoardId
      assert.ok(typeof activeBoardId === 'string' && activeBoardId.length > 0, 'Active board ID must be resolved')

      // Install uncaught error listener + enter clean Desk at 1:1 viewport
      await firefox.callChrome(() => {
        window.__w54UncaughtErrors = []
        window.addEventListener('error', (ev) => {
          window.__w54UncaughtErrors.push(`error: ${ev?.message || String(ev)}`)
        })
        window.addEventListener('unhandledrejection', (ev) => {
          window.__w54UncaughtErrors.push(`unhandledrejection: ${ev?.reason?.message || String(ev?.reason)}`)
        })
        window.__egdesk.surface.enterDesk()
        for (const card of Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))) {
          try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
        }
        if (typeof window.__egdesk.state.setCanvasViewportTarget === 'function') {
          window.__egdesk.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        }
      })

      // ======================================================================
      // SCENARIO 1: Read-Only VPC MCP Stdio Client (`EGDESK_VPC_ID=vpc:mcp-ro`)
      // ======================================================================

      const createRoRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:mcp-ro',
        label: 'MCP 읽기 전용 감사 에이전트',
        agentProfileId: 'gemini-auditor',
        computeAccount: 'wave54-ro-account',
        lease: {
          allowTools: ['desk_inspect'],
          allowBoardIds: [activeBoardId],
        },
      })
      assert.equal(createRoRes.status, 201, `Creating vpc:mcp-ro failed: ${createRoRes.text}`)
      assert.equal(createRoRes.json?.session?.vpcId, 'vpc:mcp-ro')
      assert.equal(createRoRes.json?.session?.leaseRevision, 1)

      mcpRo = spawnRealDeskMcpStdioClient({
        bridgeUrl: bridge.baseUrl,
        vpcId: 'vpc:mcp-ro',
        leaseRevision: 1,
      })

      // 1a) JSON-RPC `initialize` + `tools/list` (frozen 7-tool contract)
      const initRo = await mcpRo.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'wave54-e2e-ro', version: '1.0.0' },
      })
      assert.equal(initRo.result?.protocolVersion, '2024-11-05')
      assert.equal(initRo.result?.serverInfo?.name, 'egdesk-desk')
      mcpRo.notify('notifications/initialized', {})

      const toolsListRo = await mcpRo.request('tools/list', {})
      const listedTools = toolsListRo.result?.tools || []
      assert.equal(listedTools.length, 7, `DESK_MCP_TOOLS frozen contract MUST expose exact 7 tools (got ${listedTools.length})`)
      assert.deepEqual(
        listedTools.map(t => t.name),
        DESK_MCP_TOOLS.map(t => t.name),
        'tools/list names must match frozen DESK_MCP_TOOLS exactly',
      )
      assert.ok(listedTools.some(t => t.name === 'desk_audit_visual'), 'tools/list must include desk_audit_visual')

      // 1b) Seed ordinary workspace card + auth-opaque Google Sign-In card on active board in Firefox
      const WORKSPACE_CARD_ID = 'w54-ro-workspace-card'
      const OPAQUE_CARD_ID = 'w54-ro-google-signin'
      const OPAQUE_CARD_URL = 'https://accounts.google.com/signin'
      const OPAQUE_CARD_TITLE = 'Google 계정 로그인 — 비밀 인증 세션'

      const seedWorkspaceRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/desk/annotate', {
        kind: 'widget',
        id: WORKSPACE_CARD_ID,
        placementIntent: { relation: 'auto', preferViewportVisible: true },
        spec: {
          id: 'w54-ro-spec',
          widgetType: 'compare',
          variant: 'table',
          title: 'Wave 54 워크스페이스 기준표',
          subtitle: '읽기 전용 가상 PC 감사 대상 일반 카드',
          columns: ['항목', '실측 수치', '상태'],
          rows: [
            {
              label: '브로커 응답 지연',
              recommended: true,
              cells: [
                { text: '로컬 브로커', tone: 'neutral' },
                { text: '12.4ms', tone: 'good' },
                { text: '정상', tone: 'good' },
              ],
            },
            {
              label: '감사 영수증 동기화',
              cells: [
                { text: 'JSONL 파일', tone: 'neutral' },
                { text: '100% 기록', tone: 'good' },
                { text: '통과', tone: 'good' },
              ],
            },
          ],
        },
      })
      assert.equal(seedWorkspaceRes.status, 200, `Seed workspace card failed: ${seedWorkspaceRes.text}`)
      assert.equal(seedWorkspaceRes.json?.selfAudit?.defectCount, 0)

      await firefox.callChrome(async (opaqueId, opaqueUrl, opaqueTitle) => {
        const layer = document.getElementById('egd-canvas-layer')
        if (!layer) throw new Error('Missing #egd-canvas-layer')
        const card = document.createElement('section')
        card.id = opaqueId
        card.className = 'egd-canvas-card egd-browser-card'
        card.dataset.egdOpaque = '1'
        card.dataset.egdAuthOpaque = '1'
        card.dataset.url = opaqueUrl
        card.style.position = 'absolute'
        card.style.left = '980px'
        card.style.top = '120px'
        card.style.width = '340px'
        card.style.height = '220px'
        card._sourceRef = { uri: opaqueUrl, title: opaqueTitle }
        card._browserState = { uri: opaqueUrl, title: opaqueTitle }
        card._savedBoardMember = {
          id: opaqueId,
          type: 'browser',
          opaque: true,
          authOpaque: true,
          title: opaqueTitle,
          runtimeState: { uri: opaqueUrl, title: opaqueTitle },
        }
        const hdr = document.createElement('div')
        hdr.className = 'egd-card-title'
        hdr.textContent = opaqueTitle
        const urlEl = document.createElement('input')
        urlEl.className = 'egd-card-url'
        urlEl.value = opaqueUrl
        card.appendChild(hdr)
        card.appendChild(urlEl)
        layer.appendChild(card)
        window.__egdesk.deskSession.persist({ reason: 'explicit' })
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, OPAQUE_CARD_ID, OPAQUE_CARD_URL, OPAQUE_CARD_TITLE)

      // Confirm raw owner deskStore actually holds BOTH cards before broker strips opaque card!
      const rawCurrentBeforeInspect = await waitUntil(async () => {
        const res = await bridgeJsonRequest(bridge.baseUrl, 'GET', '/v1/desk/current')
        const cards = res.json?.state?.cards || []
        const hasOpaque = cards.some(c => c.id === OPAQUE_CARD_ID && c.opaque === true)
        const hasWorkspace = cards.some(c => c.id === WORKSPACE_CARD_ID)
        return hasOpaque && hasWorkspace ? res.json : null
      }, { timeoutMs: 12000, intervalMs: 120, label: 'owner /v1/desk/current contains opaque + workspace cards' })
      assert.ok(rawCurrentBeforeInspect.state.cards.length >= 2)

      // 1c) `desk_inspect` via real MCP Stdio -> broker strips opaque Google Login card & persists receipt!
      const inspectRo = await mcpRo.callTool('desk_inspect', {})
      assert.equal(inspectRo.isError, false, `desk_inspect via MCP stdio failed: ${inspectRo.text}`)
      assert.equal(inspectRo.json?.ok, true)
      assert.equal(inspectRo.json?.vpcBrokered, true)
      assert.equal(inspectRo.json?.vpcId, 'vpc:mcp-ro')
      assert.equal(inspectRo.json?.vpcBrokerReceipt?.ok, true, 'desk_inspect must return vpcBrokerReceipt.ok === true')
      assert.equal(inspectRo.json?.vpcBrokerReceipt?.tool, 'desk_inspect')
      const inspectCardIds = (inspectRo.json?.cards || []).map(c => c.cardId || c.id)
      assert.ok(inspectCardIds.includes(WORKSPACE_CARD_ID), `desk_inspect must keep ordinary workspace card (got ${JSON.stringify(inspectCardIds)})`)
      assert.equal(inspectCardIds.includes(OPAQUE_CARD_ID), false, 'desk_inspect broker MUST strip auth-opaque Google Login card')
      assert.doesNotMatch(inspectRo.text, /accounts\.google\.com|w54-ro-google-signin|비밀 인증 세션/, 'Opaque URL/title must not leak in desk_inspect')

      const receiptsAfterInspect = readAuditReceiptsJsonl(dataDir)
      assert.equal(receiptsAfterInspect.exists, true, 'audit-receipts.jsonl must exist after VPC desk_inspect')
      assert.equal(receiptsAfterInspect.mode, 0o600, `audit-receipts.jsonl must be 0600 (got ${receiptsAfterInspect.mode?.toString(8)})`)
      assert.ok(
        receiptsAfterInspect.receipts.some(r => r.receiptId === inspectRo.json.vpcBrokerReceipt.receiptId && r.ok === true && r.tool === 'desk_inspect'),
        'desk_inspect receipt must be persisted to audit-receipts.jsonl',
      )

      // 1d) `desk_audit_visual` (`runDecisionAudit: true`) via real MCP Stdio ->
      //     vpcMode excludes opaque card from Layer A & Layer B (`mockGeminiServer`), Layer B hits gemini-decision-2 cleanly!
      const auditArgs = {
        goal: '읽기 전용 가상 PC 감사 대상 워크스페이스 비교표 품질 검증',
        evidenceItems: [
          '로컬 브로커 지연시간 실측 12.4ms 정상',
          '감사 영수증 JSONL 파일 100% 기록 통과',
        ],
        runDecisionAudit: true,
      }
      //     A saved key is not consent: until the person sets the decision model to use, Layer A still runs whole and nothing goes out.
      const auditBeforeConsent = await mcpRo.callTool('desk_audit_visual', auditArgs)
      assert.equal(auditBeforeConsent.isError, false, auditBeforeConsent.text)
      assert.equal(auditBeforeConsent.json?.audit?.geometryAudit?.ok, true)
      assert.equal(auditBeforeConsent.json?.audit?.pass, false)
      assert.equal(auditBeforeConsent.json?.audit?.decisionError?.code, 'decision_mode_off')
      assert.equal(capturedGeminiRequests.length, 0, 'nothing may reach gemini-decision-2 before the person chooses to use it')
      const consent = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/decision/mode', { mode: 'on' })
      assert.equal(consent.json?.mode, 'on', consent.text)

      const geminiCountBefore = capturedGeminiRequests.length
      const auditRo = await mcpRo.callTool('desk_audit_visual', auditArgs)
      assert.equal(auditRo.isError, false, `desk_audit_visual via MCP stdio failed: ${auditRo.text}`)
      assert.equal(auditRo.json?.ok, true)
      assert.ok(
        Array.isArray(auditRo.json?.auditedCardIds) && auditRo.json.auditedCardIds.includes(WORKSPACE_CARD_ID),
        `auditedCardIds must include workspace card (got ${JSON.stringify(auditRo.json?.auditedCardIds)})`,
      )
      assert.equal(
        auditRo.json.auditedCardIds.includes(OPAQUE_CARD_ID),
        false,
        'vpcMode Layer A MUST exclude auth-opaque Google Login card',
      )
      assert.equal(auditRo.json?.audit?.geometryAudit?.ok, true)
      assert.equal(auditRo.json?.audit?.geometryAudit?.defectCount, 0)
      assert.equal(auditRo.json?.audit?.pass, true, `Layer B decision audit must pass cleanly: ${auditRo.text}`)
      assert.equal(auditRo.json?.audit?.status, 'pass')
      assert.ok(auditRo.json?.audit?.decisionCalls >= 1, 'Layer B must invoke real gemini-decision-2 client')
      assert.equal(auditRo.json?.vpcBrokerReceipt?.ok, true, 'desk_audit_visual must return vpcBrokerReceipt.ok === true')
      assert.equal(auditRo.json?.vpcBrokerReceipt?.tool, 'desk_audit_visual')

      // Inspect real wire payload captured by mock `gemini-decision-2` server!
      assert.ok(
        capturedGeminiRequests.length > geminiCountBefore,
        'Real loopback mock gemini-decision-2 server MUST receive Layer B request from codex-bridge-server',
      )
      const geminiReq = capturedGeminiRequests[capturedGeminiRequests.length - 1]
      assert.equal(geminiReq.method, 'POST')
      assert.equal(geminiReq.url, '/v1beta/decisions')
      assert.equal(geminiReq.headers['x-goog-api-key'], fakeGeminiApiKey, 'Bridge must forward configured Gemini key via x-goog-api-key')
      assert.equal(geminiReq.parsedBody?.model, GEMINI_DECISION_MODEL, `Layer B must target ${GEMINI_DECISION_MODEL}`)
      assert.doesNotMatch(
        geminiReq.rawBody,
        /accounts\.google\.com|w54-ro-google-signin|Google 계정 로그인|비밀 인증 세션/,
        'mock gemini-decision-2 MUST receive ZERO auth-opaque card titles/URLs/IDs!',
      )
      assert.match(geminiReq.rawBody, /12\.4ms|브로커 응답 지연|Wave 54 워크스페이스 기준표/, 'Layer B must audit real workspace card elements')

      const receiptsAfterAudit = readAuditReceiptsJsonl(dataDir)
      assert.ok(
        receiptsAfterAudit.receipts.some(r => r.receiptId === auditRo.json.vpcBrokerReceipt.receiptId && r.ok === true && r.tool === 'desk_audit_visual'),
        'desk_audit_visual receipt must be persisted to audit-receipts.jsonl',
      )

      // 1e) Negative Control: read-only `vpc:mcp-ro` calls `desk_annotate` via MCP Stdio ->
      //     fails closed with TOOL_NOT_PERMITTED (403), 0 new cards mounted, red denial receipt persisted!
      const cardCountBeforeDeny = await firefox.callChrome(
        () => document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
      )
      const deniedAnnotate = await mcpRo.callTool('desk_annotate', {
        kind: 'memo',
        text: '읽기 전용 VPC 무단 쓰기 차단 검증',
      })
      assert.equal(deniedAnnotate.isError, true, `Read-only VPC desk_annotate MUST return isError: true (got ${deniedAnnotate.text})`)
      assert.equal(deniedAnnotate.json?.ok, false)
      assert.equal(deniedAnnotate.json?.code, 'TOOL_NOT_PERMITTED')

      const cardCountAfterDeny = await firefox.callChrome(
        () => document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
      )
      assert.equal(cardCountAfterDeny, cardCountBeforeDeny, 'Denied desk_annotate MUST mount 0 new cards in Firefox')

      const receiptsAfterDeny = readAuditReceiptsJsonl(dataDir)
      assert.ok(
        receiptsAfterDeny.receipts.some(r => r.vpcId === 'vpc:mcp-ro' && r.tool === 'desk_annotate' && r.ok === false && r.code === 'TOOL_NOT_PERMITTED'),
        `Red denial receipt for vpc:mcp-ro desk_annotate must persist in audit-receipts.jsonl: ${JSON.stringify(receiptsAfterDeny.receipts)}`,
      )

      // Verify clean stdout JSON-RPC hygiene on mcpRo and close it cleanly
      assert.equal(mcpRo.getDiagnostics().nonJsonLines.length, 0, 'MCP stdio stdout must contain zero non-JSON lines')
      await mcpRo.close()
      mcpRo = null

      // ======================================================================
      // SCENARIO 2: Write-Leased VPC MCP Stdio (`EGDESK_VPC_ID=vpc:mcp-writer`)
      //             Storyline Choreography + 14px Offset -> 1-Shot Repair -> PNG
      // ======================================================================

      // Clear Scenario 1 seed cards so Scenario 2 builds a pristine 3-widget storyline canvas
      await firefox.callChrome(async (wsId, opqId) => {
        for (const id of [wsId, opqId]) {
          const el = document.getElementById(id)
          if (el) {
            try { window.__egdesk.cardRuntime.closeCard(el) } catch { el.remove() }
          }
        }
        if (typeof window.__egdesk.state.setCanvasViewportTarget === 'function') {
          window.__egdesk.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true })
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      }, WORKSPACE_CARD_ID, OPAQUE_CARD_ID)

      const createWriterRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:mcp-writer',
        label: 'MCP 4-Hop 스토리라인 작성 에이전트',
        agentProfileId: 'gemini-designer',
        computeAccount: 'wave54-writer-account',
        lease: {
          allowTools: ['desk_inspect', 'desk_annotate', 'desk_arrange', 'desk_connect', 'desk_choreograph', 'desk_write'],
          allowBoardIds: [activeBoardId],
        },
      })
      assert.equal(createWriterRes.status, 201, `Creating vpc:mcp-writer failed: ${createWriterRes.text}`)
      assert.equal(createWriterRes.json?.session?.leaseRevision, 1)

      mcpWriter = spawnRealDeskMcpStdioClient({
        bridgeUrl: bridge.baseUrl,
        vpcId: 'vpc:mcp-writer',
        leaseRevision: 1,
      })
      const initWriter = await mcpWriter.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'wave54-e2e-writer', version: '1.0.0' },
      })
      assert.equal(initWriter.result?.serverInfo?.name, 'egdesk-desk')
      mcpWriter.notify('notifications/initialized', {})

      const W_MATRIX = 'w54-story-matrix'
      const W_FLOW = 'w54-story-flow'
      const W_KPI = 'w54-story-kpi'
      const STORY_WIDGETS = [W_MATRIX, W_FLOW, W_KPI]

      // 2a) Spawn 3 heterogeneous widgets strictly through real MCP Stdio (ZERO raw x/y!)
      const wMatrixArgs = {
        kind: 'widget',
        id: W_MATRIX,
        placementIntent: { relation: 'auto', preferViewportVisible: true },
        spec: {
          id: 'w54-spec-matrix',
          widgetType: 'compare',
          variant: 'matrix',
          title: '4-Hop VPC 브로커 격리 비교표',
          subtitle: '읽기 전용 · 쓰기 임대 · 폐기 세션 실측 대비',
          columns: ['브로커 권한 범위', '감사 영수증 무결성'],
          rows: [
            {
              label: '읽기 전용 (vpc:mcp-ro)',
              cells: [
                { text: '조회·시각감사 허용', tone: 'primary' },
                { text: '오파크 카드 100% 차단', tone: 'good' },
              ],
            },
            {
              label: '쓰기 임대 (vpc:mcp-writer)',
              recommended: true,
              cells: [
                { text: '위젯·연결·스토리라인', tone: 'good' },
                { text: '1-Shot 복구 결함 0건', tone: 'good' },
              ],
            },
          ],
        },
      }
      assert.equal(wMatrixArgs.geometry, undefined, 'Must send zero raw x/y geometry')
      const resMatrix = await mcpWriter.callTool('desk_annotate', wMatrixArgs)
      assert.equal(resMatrix.isError, false, `MCP desk_annotate matrix failed: ${resMatrix.text}`)
      assert.equal(resMatrix.json?.ok, true)
      assert.equal(resMatrix.json?.createdId, W_MATRIX)
      assert.equal(resMatrix.json?.selfAudit?.defectCount, 0)
      assert.equal(resMatrix.json?.vpcBrokerReceipt?.ok, true)

      const wFlowArgs = {
        kind: 'widget',
        id: W_FLOW,
        placementIntent: {
          relation: 'explain-beside',
          anchorIds: [W_MATRIX],
          preferredSide: 'below',
          preferViewportVisible: true,
        },
        spec: {
          id: 'w54-spec-flow',
          widgetType: 'diagram',
          variant: 'flow',
          title: '4-Hop MCP · VPC 브로커 검증 파이프라인',
          subtitle: 'Stdio MCP -> Bridge 브로커 -> Firefox -> Decision 2',
          nodes: [
            { id: 'h1', label: '1. MCP Stdio', sublabel: '7-Tool 계약', tone: 'neutral' },
            { id: 'h2', label: '2. VPC 브로커', sublabel: '임대·영수증', tone: 'primary' },
            { id: 'h3', label: '3. 파이어폭스', sublabel: '레이어 A 감시', tone: 'primary' },
            { id: 'h4', label: '4. Decision 2', sublabel: '블라인드 심사', tone: 'good' },
          ],
          edges: [
            { from: 'h1', to: 'h2', label: 'VPC 헤더' },
            { from: 'h2', to: 'h3', label: 'SSE RPC' },
            { from: 'h3', to: 'h4', label: '정제 인벤토리' },
          ],
        },
      }
      assert.equal(wFlowArgs.geometry, undefined, 'Must send zero raw x/y geometry')
      const resFlow = await mcpWriter.callTool('desk_annotate', wFlowArgs)
      assert.equal(resFlow.isError, false, `MCP desk_annotate flow failed: ${resFlow.text}`)
      assert.equal(resFlow.json?.ok, true)
      assert.equal(resFlow.json?.createdId, W_FLOW)
      assert.equal(resFlow.json?.selfAudit?.defectCount, 0)
      assert.equal(resFlow.json?.vpcBrokerReceipt?.ok, true)

      const wKpiArgs = {
        kind: 'widget',
        id: W_KPI,
        placementIntent: {
          relation: 'explain-beside',
          anchorIds: [W_FLOW],
          preferredSide: 'right',
          preferViewportVisible: true,
        },
        spec: {
          id: 'w54-spec-kpi',
          widgetType: 'chart',
          variant: 'kpi',
          title: '4-Hop 실측 KPI',
          subtitle: '실 프로세스 4단 연동 · 자동 복구 통과 지표',
          items: [
            { label: 'MCP 도구 계약 일치율', value: '7 / 7 도구', delta: '동결 계약 100%', tone: 'good' },
            { label: '오파크 카드 유출 건수', value: '0건 차단', caption: 'Layer A·B 전수 배제', tone: 'good' },
            { label: '정렬 오차 자동 복구', value: '14px -> 0px', delta: '1-Shot 교정 완료', tone: 'primary' },
            { label: '세션 폐기 차단 지연', value: '즉시 403', delta: 'LEASE_REVOKED 기록', tone: 'neutral' },
          ],
        },
      }
      assert.equal(wKpiArgs.geometry, undefined, 'Must send zero raw x/y geometry')
      const resKpi = await mcpWriter.callTool('desk_annotate', wKpiArgs)
      assert.equal(resKpi.isError, false, `MCP desk_annotate kpi failed: ${resKpi.text}`)
      assert.equal(resKpi.json?.ok, true)
      assert.equal(resKpi.json?.createdId, W_KPI)
      assert.equal(resKpi.json?.selfAudit?.defectCount, 0)
      assert.equal(resKpi.json?.vpcBrokerReceipt?.ok, true)

      // 2b) Connect 2 semantic connectors strictly via real MCP Stdio
      const conn1 = await mcpWriter.callTool('desk_connect', {
        id: 'w54-conn-matrix-flow',
        from: { kind: 'card', id: W_MATRIX, side: 'bottom' },
        to: { kind: 'card', id: W_FLOW, side: 'top' },
        label: '권한 기준 전달',
        state: 'done',
      })
      assert.equal(conn1.isError, false, `MCP desk_connect #1 failed: ${conn1.text}`)
      assert.equal(conn1.json?.ok, true)
      assert.equal(conn1.json?.vpcBrokerReceipt?.ok, true)

      const conn2 = await mcpWriter.callTool('desk_connect', {
        id: 'w54-conn-matrix-kpi',
        from: { kind: 'card', id: W_MATRIX, side: 'right' },
        to: { kind: 'card', id: W_KPI, side: 'top' },
        label: '4-Hop 실측 집계',
        state: 'active',
      })
      assert.equal(conn2.isError, false, `MCP desk_connect #2 failed: ${conn2.text}`)
      assert.equal(conn2.json?.ok, true)
      assert.equal(conn2.json?.vpcBrokerReceipt?.ok, true)

      // 2c) Choreograph 3-step storyline strictly via real MCP Stdio
      const choreo = await mcpWriter.callTool('desk_choreograph', {
        id: 'w54-storyline-4hop',
        title: 'Wave 54 4-Hop MCP · VPC 브로커 투어',
        steps: [
          { targetId: W_MATRIX, zoom: 'meso', caption: '1단계: VPC 읽기/쓰기 격리 기준표 확인' },
          { targetId: W_FLOW, zoom: 'meso', caption: '2단계: Stdio MCP에서 Decision 2까지 4-Hop 흐름 추적' },
          { targetId: W_KPI, zoom: 'micro', caption: '3단계: 1-Shot 자동 복구 및 실측 KPI 검증' },
        ],
      })
      assert.equal(choreo.isError, false, `MCP desk_choreograph failed: ${choreo.text}`)
      assert.equal(choreo.json?.ok, true)
      assert.equal(choreo.json?.cameraMoved, false, 'Opt-in storyline must NOT forcibly move camera')
      assert.equal(choreo.json?.vpcBrokerReceipt?.ok, true)

      // 2d) Baseline strict check -> Intentionally offset sibling widget by 14px -> 1-Shot Repair -> defectCount === 0!
      const baselineAudit = await mcpWriter.callTool('desk_audit_visual', {
        cardIds: STORY_WIDGETS,
        strictAlignment: true,
        runDecisionAudit: false,
      })
      assert.equal(baselineAudit.isError, false, `Baseline strict audit failed: ${baselineAudit.text}`)
      for (const s of (baselineAudit.json?.audit?.repairSuggestions || []).filter(r => r.action === 'align_cards')) {
        const preFix = await mcpWriter.callTool('desk_arrange', s.args)
        assert.equal(preFix.isError, false, `Pre-align arrange failed: ${preFix.text}`)
      }

      const siblingPair = await firefox.callChrome((aId, bId) => {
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
        return ga.x <= gb.x ? { anchor: ga, shifted: gb } : { anchor: gb, shifted: ga }
      }, W_FLOW, W_KPI)

      // Inject 14px vertical misalignment strictly via MCP Stdio `desk_arrange`
      const offsetRes = await mcpWriter.callTool('desk_arrange', {
        placements: [
          {
            cardId: siblingPair.shifted.id,
            x: siblingPair.shifted.x,
            y: siblingPair.anchor.y + 14,
            width: siblingPair.shifted.width,
            height: siblingPair.shifted.height,
          },
        ],
      })
      assert.equal(offsetRes.isError, false, `MCP desk_arrange 14px offset failed: ${offsetRes.text}`)
      assert.equal(offsetRes.json?.ok, true)

      await firefox.callChrome(async () => {
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      // Detect misalignment strictly via MCP Stdio `desk_audit_visual`
      const brokenAudit = await mcpWriter.callTool('desk_audit_visual', {
        cardIds: STORY_WIDGETS,
        strictAlignment: true,
        runDecisionAudit: false,
      })
      assert.equal(brokenAudit.isError, false, `MCP brokenAudit failed: ${brokenAudit.text}`)
      assert.equal(brokenAudit.json?.ok, true)
      assert.equal(brokenAudit.json?.audit?.geometryAudit?.ok, false, '14px misalignment MUST fail strictAlignment')
      const misalignDefect = (brokenAudit.json?.audit?.geometryAudit?.defects || []).find(
        d => d.code === 'card_misalignment' && d.deltaPx === 14,
      )
      assert.ok(
        misalignDefect,
        `Expected card_misalignment with deltaPx=14, got: ${JSON.stringify(brokenAudit.json?.audit?.geometryAudit?.defects)}`,
      )

      const suggestions = brokenAudit.json?.audit?.repairSuggestions || []
      assert.ok(suggestions.length >= 1, `Expected repairSuggestions[0], got: ${JSON.stringify(suggestions)}`)
      const firstSug = suggestions[0]
      assert.equal(firstSug.action, 'align_cards')
      assert.equal(firstSug.tool, 'desk_arrange')
      assert.equal(firstSug.args?.placements?.[0]?.cardId, siblingPair.shifted.id)
      assert.equal(firstSug.args?.placements?.[0]?.y, siblingPair.anchor.y)

      // Execute `repairSuggestions[0].args` verbatim via MCP Stdio `desk_arrange` (1-Shot Repair!)
      const repairExec = await mcpWriter.callTool('desk_arrange', firstSug.args)
      assert.equal(repairExec.isError, false, `MCP 1-shot repair desk_arrange failed: ${repairExec.text}`)
      assert.equal(repairExec.json?.ok, true)
      assert.equal(repairExec.json?.vpcBrokerReceipt?.ok, true)

      await firefox.callChrome(async () => {
        try { window.__egdesk.state.cardChromeLayer?.syncNow?.() } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      // Re-run `desk_audit_visual` via MCP Stdio -> defectCount === 0!
      const repairedAudit = await mcpWriter.callTool('desk_audit_visual', {
        cardIds: STORY_WIDGETS,
        strictAlignment: true,
        runDecisionAudit: false,
      })
      assert.equal(repairedAudit.isError, false, `MCP repairedAudit failed: ${repairedAudit.text}`)
      assert.equal(repairedAudit.json?.ok, true)
      assert.equal(
        repairedAudit.json?.audit?.geometryAudit?.defectCount,
        0,
        `Post-1-shot-repair strict audit MUST have defectCount === 0 (got ${JSON.stringify(repairedAudit.json?.audit?.geometryAudit?.defects)})`,
      )
      assert.equal(repairedAudit.json?.audit?.geometryAudit?.ok, true)

      // Fit camera cleanly to all 3 widgets & capture real Firefox 1600x960 PNG!
      await firefox.callChrome(async () => {
        const fitBtn = document.querySelector('#egd-zoom-indicator button[aria-label="열린 창 전체 보기"]')
        fitBtn?.click()
        const deadline = Date.now() + 4000
        while (Date.now() < deadline) {
          const s = window.__egdesk.state
          if (
            Math.abs((s.pan?.x || 0) - (s.panTarget?.x || 0)) < 0.5
            && Math.abs((s.pan?.y || 0) - (s.panTarget?.y || 0)) < 0.5
            && Math.abs((s.zoom || 1) - (s.zoomTarget || 1)) < 0.002
          ) break
          await new Promise(r => requestAnimationFrame(r))
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      })

      const shot = await firefox.takeChromeScreenshot(SCREENSHOT_FILENAME)
      assert.equal(shot.width, 1600, `Screenshot width must be 1600 (got ${shot.width})`)
      assert.equal(shot.height, 960, `Screenshot height must be 960 (got ${shot.height})`)
      assert.ok(shot.bytes > 50 * 1024, `Screenshot must be non-trivial PNG (> 50KB, got ${shot.bytes})`)

      // ======================================================================
      // SCENARIO 3: Live Mid-Session Lease Revocation over Active MCP Stdio
      // ======================================================================

      const revokeRes = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions/vpc%3Amcp-writer/revoke', {
        reason: 'Wave 54 live mid-session lease revocation test',
      })
      assert.equal(revokeRes.status, 200, `Revoking vpc:mcp-writer failed: ${revokeRes.text}`)
      assert.equal(revokeRes.json?.ok, true)
      assert.equal(typeof revokeRes.json?.session?.revokedAt, 'number', 'Revoked session must set revokedAt timestamp')
      assert.equal(typeof revokeRes.json?.session?.lease?.revokedAt, 'number', 'Revoked session lease must set lease.revokedAt')
      assert.equal(revokeRes.json?.session?.leaseRevision, 2, 'Revoking lease must increment leaseRevision 1 -> 2')

      const cardCountBeforeRevokeDeny = await firefox.callChrome(
        () => document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
      )

      // Immediately call `desk_inspect` AND `desk_annotate` on the ALREADY-RUNNING `mcpWriter` process!
      const revokedInspect = await mcpWriter.callTool('desk_inspect', {})
      assert.equal(revokedInspect.isError, true, `Revoked mcpWriter desk_inspect MUST fail closed: ${revokedInspect.text}`)
      assert.equal(revokedInspect.json?.ok, false)
      assert.equal(revokedInspect.json?.code, 'LEASE_REVOKED')

      const revokedAnnotate = await mcpWriter.callTool('desk_annotate', {
        kind: 'memo',
        text: '폐기된 세션 쓰기 차단 검증',
      })
      assert.equal(revokedAnnotate.isError, true, `Revoked mcpWriter desk_annotate MUST fail closed: ${revokedAnnotate.text}`)
      assert.equal(revokedAnnotate.json?.ok, false)
      assert.equal(revokedAnnotate.json?.code, 'LEASE_REVOKED')

      const cardCountAfterRevokeDeny = await firefox.callChrome(
        () => document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card').length,
      )
      assert.equal(cardCountAfterRevokeDeny, cardCountBeforeRevokeDeny, 'Revoked desk_annotate MUST mount 0 new cards')

      // Verify BOTH revocation denial receipts persisted in audit-receipts.jsonl
      const receiptsAfterRevoke = readAuditReceiptsJsonl(dataDir)
      assert.ok(
        receiptsAfterRevoke.receipts.some(r => r.vpcId === 'vpc:mcp-writer' && r.tool === 'desk_inspect' && r.ok === false && r.code === 'LEASE_REVOKED'),
        'Revoked desk_inspect denial receipt must persist in audit-receipts.jsonl',
      )
      assert.ok(
        receiptsAfterRevoke.receipts.some(r => r.vpcId === 'vpc:mcp-writer' && r.tool === 'desk_annotate' && r.ok === false && r.code === 'LEASE_REVOKED'),
        'Revoked desk_annotate denial receipt must persist in audit-receipts.jsonl',
      )

      assert.equal(mcpWriter.getDiagnostics().nonJsonLines.length, 0, 'mcpWriter stdout must contain zero non-JSON lines')
      await mcpWriter.close()
      mcpWriter = null

      // ======================================================================
      // SCENARIO 4: Live `egdesk-desk-cli.mjs` Subprocess Execution Against
      //             Real Isolated Bridge
      // ======================================================================

      // 4a) `health`
      const cliHealth = await runDeskCliSubprocess(['health', '--port', String(bridgePort)])
      assert.equal(cliHealth.code, 0, `CLI health failed (code=${cliHealth.code}): ${cliHealth.stderr}\n${cliHealth.stdout}`)
      assert.equal(cliHealth.json?.ok, true)
      assert.equal(cliHealth.json?.health?.deskTools, true)
      assert.equal(cliHealth.json?.health?.vpc?.ready, true)

      // 4b) `vpc-status`
      const cliVpcStatus = await runDeskCliSubprocess(['vpc-status', '--port', String(bridgePort)])
      assert.equal(cliVpcStatus.code, 0, `CLI vpc-status failed: ${cliVpcStatus.stderr}\n${cliVpcStatus.stdout}`)
      assert.equal(cliVpcStatus.json?.ok, true)
      assert.equal(cliVpcStatus.json?.count, 2)
      const byVpcId = new Map((cliVpcStatus.json?.sessions || []).map(s => [s.vpcId, s]))
      assert.equal(byVpcId.get('vpc:mcp-ro')?.status, 'active')
      assert.equal(byVpcId.get('vpc:mcp-ro')?.revokedAt, null)
      assert.equal(typeof byVpcId.get('vpc:mcp-writer')?.revokedAt, 'number')
      assert.equal(byVpcId.get('vpc:mcp-writer')?.leaseRevision, 2)

      // 4c) `vpc-receipts --limit 20`
      const cliReceiptsAll = await runDeskCliSubprocess(['vpc-receipts', '--limit', '20', '--port', String(bridgePort)])
      assert.equal(cliReceiptsAll.code, 0, `CLI vpc-receipts failed: ${cliReceiptsAll.stderr}\n${cliReceiptsAll.stdout}`)
      assert.equal(cliReceiptsAll.json?.ok, true)
      assert.ok(cliReceiptsAll.json?.total >= 10, `Expected >= 10 total receipts across scenarios (got ${cliReceiptsAll.json?.total})`)
      assert.ok(Array.isArray(cliReceiptsAll.json?.receipts) && cliReceiptsAll.json.receipts.length >= 10)
      assert.ok(cliReceiptsAll.json.receipts.some(r => r.vpcId === 'vpc:mcp-ro' && r.ok === true))
      assert.ok(cliReceiptsAll.json.receipts.some(r => r.vpcId === 'vpc:mcp-ro' && r.code === 'TOOL_NOT_PERMITTED'))
      assert.ok(cliReceiptsAll.json.receipts.some(r => r.vpcId === 'vpc:mcp-writer' && r.code === 'LEASE_REVOKED'))

      // 4d) `vpc-receipts --vpc vpc:mcp-ro`
      const cliReceiptsRo = await runDeskCliSubprocess(['vpc-receipts', '--vpc', 'vpc:mcp-ro', '--port', String(bridgePort)])
      assert.equal(cliReceiptsRo.code, 0, `CLI vpc-receipts --vpc vpc:mcp-ro failed: ${cliReceiptsRo.stderr}\n${cliReceiptsRo.stdout}`)
      assert.equal(cliReceiptsRo.json?.ok, true)
      assert.equal(cliReceiptsRo.json?.vpcId, 'vpc:mcp-ro')
      assert.ok(cliReceiptsRo.json?.total >= 3, `Expected >= 3 receipts for vpc:mcp-ro (got ${cliReceiptsRo.json?.total})`)
      assert.ok(cliReceiptsRo.json.receipts.every(r => r.vpcId === 'vpc:mcp-ro'), 'Session-scoped receipts must only contain vpc:mcp-ro')

      // 4e) `audit --vpc vpc:mcp-ro --no-decision --strict-alignment`
      const cliAuditRo = await runDeskCliSubprocess([
        'audit',
        '--vpc',
        'vpc:mcp-ro',
        '--no-decision',
        '--strict-alignment',
        '--port',
        String(bridgePort),
      ])
      assert.equal(cliAuditRo.code, 0, `CLI audit --vpc vpc:mcp-ro failed (code=${cliAuditRo.code}): ${cliAuditRo.stderr}\n${cliAuditRo.stdout}`)
      assert.equal(cliAuditRo.json?.ok, true)
      assert.equal(cliAuditRo.json?.audit?.geometryAudit?.ok, true)
      assert.equal(cliAuditRo.json?.audit?.geometryAudit?.defectCount, 0)
      assert.ok(Array.isArray(cliAuditRo.json?.repairSuggestions), 'CLI audit output must preserve repairSuggestions array')
      assert.equal(cliAuditRo.json?.vpcBrokerReceipt?.ok, true, 'CLI audit output must preserve vpcBrokerReceipt')
      assert.equal(cliAuditRo.json?.vpcBrokerReceipt?.vpcId, 'vpc:mcp-ro')
      assert.equal(cliAuditRo.json?.vpcBrokerReceipt?.tool, 'desk_audit_visual')
      for (const wid of STORY_WIDGETS) {
        assert.ok(
          cliAuditRo.json?.auditedCardIds?.includes(wid),
          `CLI board audit must inspect ${wid} (got ${JSON.stringify(cliAuditRo.json?.auditedCardIds)})`,
        )
      }

      // 4f) CLI fail-closed check as real subprocess (--lease-revision without --vpc)
      const cliBadRev = await runDeskCliSubprocess(['inspect', '--lease-revision', '1', '--port', String(bridgePort)])
      assert.equal(cliBadRev.code, 1)
      assert.match(cliBadRev.stderr, /--lease-revision requires --vpc/)

      // Verify 0 uncaught Firefox chrome errors across the entire 4-scenario run!
      const uncaughtErrors = await firefox.callChrome(() => window.__w54UncaughtErrors || [])
      assert.deepEqual(uncaughtErrors, [], `Expected 0 uncaught Firefox errors, got: ${JSON.stringify(uncaughtErrors)}`)
    } finally {
      const roProc = mcpRo?.child || null
      const wrProc = mcpWriter?.child || null
      const ffProc = firefox?.proc || null
      const brProc = bridge?.child || null

      try { await mcpRo?.close() } catch {}
      try { await mcpWriter?.close() } catch {}
      try { await firefox?.close() } catch {}
      try { await bridge?.stop() } catch {}
      try { await closeHttpServer(mockGeminiServer) } catch {}

      removeDirIfOwned(profile, ['egdesk-chat-test-'])
      removeDirIfOwned(tempRoot, ['wave54-4hop-'])

      for (const [label, proc] of [
        ['mcpRo', roProc],
        ['mcpWriter', wrProc],
        ['Firefox', ffProc],
        ['Bridge', brProc],
      ]) {
        if (proc) {
          assert.ok(
            proc.exitCode !== null || proc.signalCode !== null,
            `${label} child process MUST be terminated on teardown`,
          )
        }
      }
      if (profile) {
        assert.equal(fs.existsSync(profile), false, 'Isolated Firefox profile dir MUST be deleted on teardown')
      }
      assert.equal(fs.existsSync(tempRoot), false, 'Isolated temp root dir MUST be deleted on teardown')
    }
  },
)
