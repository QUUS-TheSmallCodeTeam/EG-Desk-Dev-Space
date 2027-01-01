// Shared by the real Firefox bridge tests and the interactive QA desk.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { prepareOntologyProfileBinding } from '../helper/egdesk-ontology-http.mjs'
import { bootstrapQaProfile } from './egdesk-chat-qa-profile.mjs'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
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
const DEFAULT_ROUND_TMP = '/private/tmp/egd-round-20261217/tmp'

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

export function createPrivateTmpDir(prefix = 'wave24-d3b-') {
  const base = resolvePrivateTmpBase()
  const raw = fs.mkdtempSync(path.join(base, prefix))
  const canonical = fs.realpathSync.native(raw)
  fs.chmodSync(canonical, 0o700)
  return canonical
}

function removeDirIfOwned(dir, allowedPrefixes) {
  if (!dir) return
  try {
    const resolved = path.resolve(dir)
    if (fs.realpathSync.native(dir) !== resolved) return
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

export async function waitUntil(fn, { timeoutMs = 20000, intervalMs = 100, label = 'condition', signal } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  let lastValue = null
  while (Date.now() < deadline) {
    signal?.throwIfAborted()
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

// ============================================================================
// 1. Isolated Bridge Launcher
// ============================================================================

// A long-lived desk must never inherit the T3 caller's live services, engine
// credentials, personal home or config directories.
export function privateDeskEnv(home) {
  const env = { HOME: home, TMPDIR: home, TMP: home, TEMP: home, USERPROFILE: home }
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SystemRoot', 'WINDIR']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  env.NODE_OPTIONS = '--max-old-space-size=768'
  return env
}

function buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile, childEnv = process.env }) {
  const env = { ...childEnv }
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

async function spawnIsolatedBridge({ dataDir, bridgePort, appServerPort, firefoxProfile, bootTimeoutMs = 15000, childEnv, signal, lookProfile = null, fixtureAccount = false }) {
  assert.ok(!FORBIDDEN_PORTS.has(bridgePort), `Bridge port ${bridgePort} is forbidden`)
  assert.ok(!FORBIDDEN_PORTS.has(appServerPort), `AppServer port ${appServerPort} is forbidden`)

  const env = buildIsolatedBridgeEnv({ dataDir, bridgePort, appServerPort, firefoxProfile, childEnv })
  if (fixtureAccount) {
    const { fakeCodexProgram } = await import('./egdesk-fake-codex-ws.support.mjs')
    env.EGDESK_CODEX_BIN = path.join(childEnv.HOME, 'fake-codex')
    fs.writeFileSync(env.EGDESK_CODEX_BIN, fakeCodexProgram({ signedIn: true }), { mode: 0o700, flag: 'wx' })
  }
  if (lookProfile) env.EGDESK_PROJECT_LOOK_PROFILE = lookProfile
  else delete env.EGDESK_PROJECT_LOOK_PROFILE
  const child = spawn(process.execPath, [BRIDGE_SCRIPT], {
    cwd: APP_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stdoutTail = ''
  let stderrTail = ''
  let spawnError
  child.once('error', err => { spawnError = err })
  child.stdout.on('data', chunk => { stdoutTail = (stdoutTail + String(chunk)).slice(-6000) })
  child.stderr.on('data', chunk => { stderrTail = (stderrTail + String(chunk)).slice(-6000) })

  const baseUrl = `http://127.0.0.1:${bridgePort}`

  async function stop() {
    if (spawnError || child.exitCode !== null || child.signalCode !== null) return
    const exited = new Promise(resolve => child.once('exit', resolve))
    try { child.kill('SIGTERM') } catch {}
    await raceWithTimeout(exited, 5000)
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL') } catch {}
      await raceWithTimeout(exited, 2500)
    }
  }

  let health = null
  const deadline = Date.now() + bootTimeoutMs
  while (Date.now() < deadline && !signal?.aborted) {
    if (spawnError) throw spawnError
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Isolated codex-bridge-server exited prematurely (code=${child.exitCode}, signal=${child.signalCode}): ${stderrTail}`)
    }
    try {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
        signal: AbortSignal.timeout(2000),
        redirect: 'error',
      })
      if (res.ok) {
        const state = await res.json()
        if (!fixtureAccount || state.appServerReady) {
          health = state
          break
        }
      }
    } catch {}
    await new Promise(r => setTimeout(r, 80))
  }

  if (!health) {
    await stop()
    signal?.throwIfAborted()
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
    // 폴더나 파일을 고르는 창은 Firefox에 화면이 없어도 사람의 화면에 뜬다. 띄우지 않고 취소한 것으로 넘긴다.
    ['widget.disable_file_pickers', true],
    ['widget.windows.window_occlusion_tracking.enabled', false],
  ]
  return prefs.map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n') + '\n'
}

function prepareIsolatedOverlayProfile({ profile, bridgePort }) {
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
}

async function launchRealOverlayFirefox({ profile, width = 1920, height = 1080, timeoutMs = 45000, childEnv = process.env, signal }) {
  const binary = findFirefoxBinary()
  assert.ok(binary, 'Firefox binary must be available for real-Firefox Wave 24B E2E')

  const env = { ...childEnv, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }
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
  const stopStartup = () => { void close() }

  try {
    signal?.throwIfAborted()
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
    signal?.addEventListener('abort', stopStartup, { once: true })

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
    if (signal?.aborted) {
      sock.destroy()
      signal.throwIfAborted()
    }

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
      finishStartup: () => clearTimeout(watchdog),
      close,
      getLogs: () => ({ stdout: stdoutTail, stderr: stderrTail }),
    }
  } catch (err) {
    await close()
    throw err
  } finally {
    signal?.removeEventListener('abort', stopStartup)
  }
}

// Exercise the real project manifest, binding, build check and MCP configuration.
// Only the profile loader is the isolated test loader. Keep the pinned checks on
// the installed program and never use a user's project folder or Firefox profile.
async function prepareLookProject(home, loader) {
  const { projectDesk } = await import('./run-egdesk-project.mjs')
  const { FX_AUTOCONFIG_PIN, LOADER_UTILITY_FILES } = await import('./verify-clean-profile-boot.mjs')
  const pin = { ...FX_AUTOCONFIG_PIN, sha256: { ...FX_AUTOCONFIG_PIN.sha256 } }
  for (const name of LOADER_UTILITY_FILES) {
    pin.sha256['profile/chrome/utils/' + name] = createHash('sha256').update(fs.readFileSync(path.join(loader, name))).digest('hex')
  }
  const env = { ...privateDeskEnv(home), EGDESK_FIREFOX_BIN: findFirefoxBinary() }
  const plan = args => projectDesk(args, { env, pin, node: process.execPath })
  await plan(['--prepare', '--loader-source', loader])
  const { env: launch } = await plan([])
  const profile = launch.EGDESK_FIREFOX_PROFILE
  assert.ok(profile.startsWith(path.join(home, '.egdesk-projects') + path.sep))
  return {
    home, profile, dataDir: launch.EGDESK_DATA_DIR,
    bridgePort: Number(launch.EGDESK_BRIDGE_PORT), appServerPort: Number(launch.EGDESK_APP_SERVER_PORT),
    config: () => plan(['--t3-config']),
  }
}

export async function bootRealTwoProcessStack({ width = 1920, height = 1080, resetCameraToUnity = false, signal, entry = 'desk', projectLook = false, switches = [], closed = null, fixtureAccount = false } = {}) {
  signal?.throwIfAborted()
  assert.ok(['desk', 'initial', 'project'].includes(entry))
  assert.ok(!projectLook || (entry === 'project' && signal && !closed))
  assert.ok(!fixtureAccount || (entry === 'project' && signal && !projectLook))
  assert.ok(!switches.length || signal)
  // closed: 앞서 닫은 책상(egdesk-tryout-again.mjs의 closedDesk). 그 자료와 프로필을 있던 자리에 되돌려 놓고 켠다.
  assert.ok(!closed || signal)
  // An interactive caller supplies a lifetime signal. Unattended tests keep
  // the original watchdog and their own test runner's environment.
  const tempRoot = closed ? closed.layData() : signal ? createPrivateQaTempDirectory('egdesk-qa-desk-') : createPrivateTmpDir('wave24-d3b-')
  const childEnv = signal ? { ...privateDeskEnv(tempRoot), ...Object.fromEntries(switches.map(name => [name, 'on'])) } : process.env

  let profile = null
  let bridge = null
  let firefox = null
  const stopStartup = () => { void firefox?.close() }

  // keep을 주면 프로그램을 끈 뒤, 폴더를 지우기 전에 부른다.
  const teardown = async keep => {
    const ffProc = firefox?.proc || null
    const brProc = bridge?.child || null
    try { await firefox?.close() } catch {}
    try { await bridge?.stop() } catch {}

    try { keep?.({ tempRoot, profile }) }
    finally {
      removeDirIfOwned(profile, ['egdesk-chat-test-'])
      removeDirIfOwned(tempRoot, ['wave24-d3b-', 'egdesk-qa-desk-'])
    }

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
    const loaderDir = writeIsolatedLoaderDir(tempRoot)
    const project = projectLook ? await prepareLookProject(tempRoot, loaderDir) : null
    const dataDir = project?.dataDir ?? path.join(tempRoot, 'bridge-data')
    if (!closed && !project) fs.mkdirSync(dataDir, { mode: 0o700 })
    const bridgePort = project?.bridgePort ?? await reserveFreeLoopbackPort()
    const appServerPort = project?.appServerPort ?? await reserveFreeLoopbackPort(new Set([bridgePort]))

    signal?.throwIfAborted()
    profile = bootstrapQaProfile({ loaderSource: loaderDir }).profile
    if (closed) profile = closed.moveProfile(profile)
    prepareIsolatedOverlayProfile({ profile, bridgePort })
    if (project) {
      // Materialize and validate isolation in the fresh QA staging profile.
      // Preserve the project's own profile binding in chrome/resources.
      const resources = fs.readdirSync(path.join(profile, 'chrome/resources')).map(name => path.join('chrome/resources', name))
      for (const name of ['chrome/JS', 'chrome/CSS', ...resources, 'chrome/userChrome.css']) {
        const dest = path.join(project.profile, name)
        assert.ok(!fs.lstatSync(dest, { throwIfNoEntry: false }))
        fs.renameSync(path.join(profile, name), dest)
      }
      fs.copyFileSync(path.join(profile, 'user.js'), path.join(project.profile, 'user.js'))
      removeDirIfOwned(profile, ['egdesk-chat-test-'])
      assert.ok(!fs.existsSync(profile))
      profile = project.profile
    }
    if (entry === 'project') {
      fs.appendFileSync(path.join(profile, 'user.js'), 'user_pref("egdesk.project.startAtDesk", true);\n')
    }
    const { profileId } = prepareOntologyProfileBinding({ profilePath: profile, dataDir })
    await closed?.layProfile()

    const bridgeStartMs = Date.now()
    bridge = await spawnIsolatedBridge({
      dataDir,
      bridgePort,
      appServerPort,
      firefoxProfile: profile,
      childEnv,
      signal,
      lookProfile: projectLook ? profileId : null,
      fixtureAccount,
    })
    const bridgeBootMs = Date.now() - bridgeStartMs

    const ffStartMs = Date.now()
    assert.equal(bridge.health.ontology?.profileId, profileId, 'Isolated bridge must be bound to the new QA profile')
    firefox = await launchRealOverlayFirefox({ profile, width, height, childEnv, signal })
    signal?.throwIfAborted()
    signal?.addEventListener('abort', stopStartup, { once: true })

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
    }, { timeoutMs: 30000, intervalMs: 120, label: 'Firefox real overlay boot + live SSE ready', signal })

    const ffBootMs = Date.now() - ffStartMs

    const modulesCheck = await firefox.callChrome((doResetCamera, enterDesk) => {
      const vw = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskVisualWidgets.sys.mjs')
      const cl = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskCanvasLayout.sys.mjs')
      const va = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskVisualAudit.sys.mjs')
      const bp = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskBridgePort.sys.mjs')

      if (enterDesk) {
        window.__egdesk.surface.enterDesk()
        const initialCards = Array.from(document.querySelectorAll('#egd-canvas-layer > .egd-browser-card'))
        for (const card of initialCards) {
          try { window.__egdesk.cardRuntime.closeCard(card) } catch {}
        }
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
    }, resetCameraToUnity, entry === 'desk')

    if (signal) firefox.finishStartup()
    return {
      bridge,
      firefox,
      dataDir,
      profileId,
      bridgePort,
      bridgeBootMs,
      ffBootMs,
      bootState,
      modulesCheck,
      project,
      teardown,
    }
  } catch (err) {
    await teardown()
    throw err
  } finally {
    signal?.removeEventListener('abort', stopStartup)
  }
}
