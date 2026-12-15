// Round 20261215 EXITFIX (임시 이름: this file name, EGDESK_GRACEFUL_EXIT; default off). Stage 2 of report EXITREPRO 4.4 (plan D):
// with the flag on, the bridge and the stdio MCP processes end by process.exitCode and a natural exit after closing their handles
// (no process.exit() on the normal path), with an unref'd watchdog as the last resort. Flag off: the old process.exit path.
// Real processes run here with fake codex/claude tools, an isolated HOME/data folder and free loopback ports picked at run time;
// nothing talks to a live bridge, a real Codex app-server or a screen recorder.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { endStdioProcessGracefully, gracefulExitOn } from './egdesk-graceful-exit.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WATCHDOG_LINE = /graceful exit: event loop still busy/
const EXIT_MARK = /\[exitfix-test\] process\.exit\(/

function tmp(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-exitfix-')))
  t.after(() => { assert.match(path.basename(dir), /^egdesk-exitfix-/); rmSync(dir, { recursive: true, force: true }) })
  // Observation only: this preload leaves behaviour alone and writes one stderr line when process.exit is called,
  // which tells a natural exit (flag on) from the old process.exit path (flag off).
  writeFileSync(path.join(dir, 'mark-exit.mjs'), "import fs from 'node:fs'\nconst o = process.exit.bind(process)\nprocess.exit = c => { try { fs.writeSync(2, `[exitfix-test] process.exit(${c})\\n`) } catch {} return o(c) }\n")
  return dir
}
function stub(dir, name, body) { const p = path.join(dir, name); writeFileSync(p, body); chmodSync(p, 0o755); return p }
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })

function spawnNode(dir, script, env, stdin = 'pipe') {
  const child = spawn(process.execPath, ['--import', path.join(dir, 'mark-exit.mjs'), script], { cwd: path.join(HERE, '..'), env, stdio: [stdin, 'pipe', 'pipe'] })
  const st = { stdout: '', stderr: '', exit: null }
  child.stdout.on('data', c => { st.stdout += c })
  child.stderr.on('data', c => { st.stderr += c })
  st.exited = new Promise(resolve => child.once('exit', (code, signal) => { st.exit = { code, signal, at: Date.now() }; resolve(st.exit) }))
  return { child, st }
}
async function exitWithin(p, ms, label) {
  let timer = null
  const r = await Promise.race([p.st.exited, new Promise(resolve => { timer = setTimeout(() => resolve(null), ms) })])
  clearTimeout(timer)
  if (!r) { try { p.child.kill('SIGKILL') } catch {}; await p.st.exited; assert.fail(`${label}: still running ${ms} ms after the stop; stderr=${p.st.stderr.slice(-400)}`) }
  return r
}
const until = (fn, ms) => new Promise((resolve, reject) => { const t0 = Date.now(); const tick = () => { if (fn()) return resolve(); if (Date.now() - t0 > ms) return reject(new Error('timeout')); setTimeout(tick, 20) }; tick() })

test('EXITFIX: the flag is on only for the exact value "on"', () => {
  for (const v of [undefined, '', 'off', '1', 'true', 'ON', ' on']) assert.equal(gracefulExitOn({ EGDESK_GRACEFUL_EXIT: v }), false, String(v))
  assert.equal(gracefulExitOn({ EGDESK_GRACEFUL_EXIT: 'on' }), true)
  assert.equal(gracefulExitOn({}), false)
})

test('EXITFIX: endStdioProcessGracefully stops stdin, sets exitCode, and arms an unref\'d watchdog that is the only process.exit', () => {
  const calls = []
  const input = { pause: () => calls.push('pause'), unref: () => calls.push('unref') }
  const proc = { exitCode: undefined, exit: code => calls.push(`exit:${code}`), getActiveResourcesInfo: () => ['PipeWrap'] }
  let armed = null
  const timer = { unref: () => calls.push('timer-unref') }
  endStdioProcessGracefully({ input, code: 0, watchdogMs: 1234, proc, setTimer: (fn, ms) => { armed = { fn, ms }; return timer } })
  assert.deepEqual(calls, ['pause', 'unref', 'timer-unref'])
  assert.equal(proc.exitCode, 0)
  assert.equal(armed.ms, 1234)
  armed.fn() // only if the loop never empties
  assert.deepEqual(calls.slice(3), ['exit:0'])
})

for (const [name, file] of [['egdesk', 'egdesk-mcp-stdio.mjs'], ['desk', 'egdesk-desk-mcp-stdio.mjs'], ['brief', 'egdesk-brief-mcp-stdio.mjs']]) {
  test(`EXITFIX: ${name} MCP stdio SIGTERM with stdin still open: on = natural exit 0, off = process.exit(0) as before`, async t => {
    const dir = tmp(t)
    const port = await freePort() // nothing listens there; the MCP never calls the bridge in this test
    for (const flag of ['on', 'off']) {
      const env = { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, EGDESK_BRIDGE_PORT: String(port), ...(flag === 'on' ? { EGDESK_GRACEFUL_EXIT: 'on' } : {}) }
      const p = spawnNode(dir, path.join(HERE, file), env)
      p.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'exitfix', version: '1' } } }) + '\n')
      await until(() => p.st.stdout.includes('\n'), 12000)
      p.child.kill('SIGTERM')
      // Wall-clock exit headroom for heavy host load (load 17~38 + nice -n 5); watchdog non-firing is asserted strictly via WATCHDOG_LINE + EXIT_MARK below.
      const r = await exitWithin(p, 10000, `${name}/${flag}`)
      try { p.child.stdin.destroy() } catch {}
      assert.deepEqual([r.code, r.signal], [0, null], `${name}/${flag}: ${p.st.stderr}`)
      assert.doesNotMatch(p.st.stderr, WATCHDOG_LINE, `${name}/${flag}: the watchdog did not have to fire`)
      if (flag === 'on') assert.doesNotMatch(p.st.stderr, EXIT_MARK, `${name}/on ends without process.exit`)
      else assert.match(p.st.stderr, /\[exitfix-test\] process\.exit\(0\)/, `${name}/off keeps the old process.exit(0)`)
    }
  })
}

test('EXITFIX: card MCP stdio stdin EOF: on = natural exit 0, off = process.exit(0) as before', async t => {
  const dir = tmp(t)
  const port = await freePort()
  for (const flag of ['on', 'off']) {
    const env = { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, EGDESK_CARD_MCP_URL: `http://127.0.0.1:${port}/mcp`, EGDESK_CARD_MCP_NONCE: 'exitfix-nonce', ...(flag === 'on' ? { EGDESK_GRACEFUL_EXIT: 'on' } : {}) }
    const p = spawnNode(dir, path.join(HERE, 'antigravity-card-mcp-stdio.mjs'), env)
    await new Promise(resolve => setTimeout(resolve, 150))
    p.child.stdin.end()
    // Wall-clock exit headroom for heavy host load; watchdog non-firing & natural exit are asserted strictly via WATCHDOG_LINE + EXIT_MARK below.
    const r = await exitWithin(p, 10000, `card/${flag}`)
    assert.deepEqual([r.code, r.signal], [0, null], `card/${flag}: ${p.st.stderr}`)
    assert.doesNotMatch(p.st.stderr, WATCHDOG_LINE)
    if (flag === 'on') assert.doesNotMatch(p.st.stderr, EXIT_MARK)
    else assert.match(p.st.stderr, /\[exitfix-test\] process\.exit\(0\)/)
  }
})

function bridgeEnv(dir, bridgePort, appPort, extra = {}) {
  const bin = path.join(dir, 'bin'); mkdirSync(bin, { recursive: true })
  // A resident fake app-server: only the long-running 'app-server ... --listen' call stays up (a sync schema probe returns at once).
  const codex = stub(bin, 'fake-codex', '#!/bin/bash\nif [[ "${1:-}" == "--version" ]]; then echo "codex-cli 9.9.9-fake"; exit 0; fi\nif [[ "${1:-}" == "app-server" && " $* " == *" --listen "* ]]; then exec /bin/sleep 30; fi\nexit 0\n')
  const claude = stub(bin, 'fake-claude', '#!/bin/bash\nif [[ "${1:-}" == "--version" ]]; then echo "2.1.300 (Claude Code)"; exit 0; fi\nexit 0\n')
  const recorder = stub(bin, 'fake-recorder', '#!/bin/bash\nexit 0\n')
  for (const sub of ['home', 'data', 'tmp']) mkdirSync(path.join(dir, sub), { recursive: true })
  return { PATH: '/usr/bin:/bin', HOME: path.join(dir, 'home'), TMPDIR: path.join(dir, 'tmp'), EGDESK_DATA_DIR: path.join(dir, 'data'),
    EGDESK_BRIDGE_PORT: String(bridgePort), EGDESK_APP_SERVER_PORT: String(appPort), EGDESK_CODEX_BIN: codex, EGDESK_CLAUDE_BIN: claude, EGDESK_SCREEN_RECORDER_BIN: recorder, ...extra }
}
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }

test('EXITFIX: bridge SIGTERM with a resident app-server and an open keep-alive connection: on = natural exit 0 and the app-server is gone; off = process.exit(0) as before', async t => {
  for (const flag of ['on', 'off']) {
    const dir = tmp(t)
    const [bridgePort, appPort] = [await freePort(), await freePort()]
    const p = spawnNode(dir, path.join(HERE, 'codex-bridge-server.mjs'), bridgeEnv(dir, bridgePort, appPort, flag === 'on' ? { EGDESK_GRACEFUL_EXIT: 'on' } : {}), 'ignore')
    t.after(() => { if (!p.st.exit) try { p.child.kill('SIGKILL') } catch {} })
    await until(() => p.st.stdout.includes(`listening on http://127.0.0.1:${bridgePort}`), 15000)
    let residentPid = null
    await until(() => { try { residentPid = Number(execFileSync('/usr/bin/pgrep', ['-P', String(p.child.pid), 'sleep'], { encoding: 'utf8' }).trim().split('\n')[0]) || null } catch {} return residentPid != null }, 10000)
    t.after(() => { if (residentPid && alive(residentPid)) try { process.kill(residentPid, 'SIGKILL') } catch {} }) // only the fake app-server this test started
    const sock = net.connect(bridgePort, '127.0.0.1')
    await new Promise(resolve => sock.once('connect', resolve))
    sock.on('error', () => {})
    sock.write(`GET /health HTTP/1.1\r\nHost: 127.0.0.1:${bridgePort}\r\nConnection: keep-alive\r\n\r\n`)
    await new Promise(resolve => sock.once('data', resolve))
    const t0 = Date.now()
    p.child.kill('SIGTERM')
    const r = await exitWithin(p, 15000, `bridge/${flag}`)
    sock.destroy()
    assert.deepEqual([r.code, r.signal], [0, null], `bridge/${flag}: ${p.st.stderr.slice(-600)}`)
    // Under heavy load (17~38), async store shutdown + OS process teardown can exceed 3 s wall-clock even when the 3 s watchdog never fires.
    // Watchdog non-firing and absence of process.exit() on flag=on are asserted deterministically via WATCHDOG_LINE and EXIT_MARK right below.
    assert.ok(r.at - t0 < 12000, `bridge/${flag} ended in ${r.at - t0} ms (must stay under 12 s wall-clock cap; watchdog non-firing checked via stderr)`)
    assert.doesNotMatch(p.st.stderr, WATCHDOG_LINE, `bridge/${flag}: no handle was left for the watchdog`)
    if (flag === 'on') assert.doesNotMatch(p.st.stderr, EXIT_MARK, 'bridge/on ends without process.exit')
    else assert.match(p.st.stderr, /\[exitfix-test\] process\.exit\(0\)/, 'bridge/off keeps the old process.exit(0)')
    // Wait up to 10 s for OS process reaping under load; still strictly below the fake app-server's 30 s /bin/sleep lifetime.
    await until(() => !alive(residentPid), 10000).catch(() => {})
    assert.equal(alive(residentPid), false, `bridge/${flag}: the resident app-server ${residentPid} was stopped`)
  }
})

test('EXITFIX: bridge EADDRINUSE with the flag on ends by itself with exit 0 and no process.exit', async t => {
  const dir = tmp(t)
  const blocker = net.createServer()
  await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => blocker.close(resolve)))
  const bridgePort = blocker.address().port
  const p = spawnNode(dir, path.join(HERE, 'codex-bridge-server.mjs'), bridgeEnv(dir, bridgePort, await freePort(), { EGDESK_GRACEFUL_EXIT: 'on' }), 'ignore')
  t.after(() => { if (!p.st.exit) try { p.child.kill('SIGKILL') } catch {} })
  const r = await exitWithin(p, 15000, 'eaddrinuse/on')
  assert.deepEqual([r.code, r.signal], [0, null], p.st.stderr.slice(-600))
  assert.match(p.st.stderr, /already in use/)
  assert.doesNotMatch(p.st.stderr, WATCHDOG_LINE)
  assert.doesNotMatch(p.st.stderr, EXIT_MARK)
})

test('EXITFIX (static): flag off keeps the old exit; flag on closes the exit-handler handles in shutdown() and sets exitCode', () => {
  const src = readFileSync(path.join(HERE, 'codex-bridge-server.mjs'), 'utf8')
  assert.match(src, /const gracefulExitOn = \(\) => process\.env\.EGDESK_GRACEFUL_EXIT === 'on'/)
  const shutdown = src.slice(src.indexOf('async function shutdown() {'), src.indexOf("process.on('SIGINT', shutdown)"))
  assert.match(shutdown, /catch \{ console\.error\('\[egdesk-codex-bridge\] ontology store did not close cleanly'\) \}\n  if \(gracefulExitOn\(\)\) return finishGracefulShutdown\(\)[^\n]*\n  process\.exit\(0\)\n\}/)
  const finish = src.slice(src.indexOf('function finishGracefulShutdown() {'), src.indexOf('function armGracefulExitWatchdog() {'))
  assert.match(finish, /closeOwnedHandlesForExit\(\)\n  process\.exitCode = shutdownExitCode\n  armGracefulExitWatchdog\(\)/)
  const owned = src.slice(src.indexOf('function closeOwnedHandlesForExit() {'), src.indexOf('function finishGracefulShutdown() {'))
  for (const call of ['workflow?.files.close()', 'codexProfileServers.killAll()', 'rpc?.close()', 'appServerSocket?.close()', 'appServerProcess?.kill()', 'terminalRegistry.requestStopAll()', 'terminalStateWatch.close()', 'bridgeServer.closeAllConnections?.()']) {
    assert.ok(owned.includes(call), call)
  }
  const watchdog = src.slice(src.indexOf('function armGracefulExitWatchdog() {'), src.indexOf('async function shutdown() {'))
  assert.match(watchdog, /timer\.unref\?\.\(\)/)
  // the 'exit' handler stays as the last safety net
  const exitHandler = src.slice(src.indexOf("process.on('exit', () => {"))
  for (const call of ['codexProfileServers.killAll()', 'rpc?.close()', 'appServerProcess?.kill()', 'terminalStateWatch.close()']) assert.ok(exitHandler.includes(call), call)
  // the stdio MCP entry points keep process.exit(0) behind the flag check
  for (const file of ['egdesk-mcp-stdio.mjs', 'egdesk-desk-mcp-stdio.mjs', 'egdesk-brief-mcp-stdio.mjs']) {
    assert.match(readFileSync(path.join(HERE, file), 'utf8'), /bridge\.close\(\)\n    if \(gracefulExitOn\(\)\) return endStdioProcessGracefully\([^\n]*\n    process\.exit\(0\)\n/)
  }
})

// Negative contrast for flag off (round 20261215 EXITFIX-A; 임시 이름: BASE_* constants). The texts below are copied from base commit
// 41357677 (int/20261215 before this lane), so this check needs no git history. Flag off must run exactly them: removing the
// one-line "if (gracefulExitOn()) ..." guards from the current file has to give these texts back, byte for byte. A lane that later
// changes one of these functions updates the copy here in the same change (and the flag clean-up removes this test).
const BASE_BRIDGE_ERROR_HANDLER = [
  "bridgeServer.on('error', (error) => {",
  "  if (error?.code === 'EADDRINUSE') {",
  "    // 이미 다른 브리지가 떠 있음 — 자동 기동(런처)과의 이중 실행은 정상 시나리오",
  "    console.error(`[egdesk-codex-bridge] port ${BRIDGE_PORT} already in use — another bridge is running. Exiting.`)",
  "    process.exit(0)",
  "  }",
  "  console.error('[egdesk-codex-bridge] server error:', error)",
  "  process.exit(1)",
  "})",
].join("\n")
const BASE_BRIDGE_SHUTDOWN = [
  "async function shutdown() {",
  "  if (shuttingDown) return",
  "  shuttingDown = true",
  "  if (process.env.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on') cancelActiveNativeProbe({ syncCleanup: true }) // EGDESK_PERF_ASYNC_STARTUP_PROBE (default off)",
  "  if (typeof loginPollTimer !== 'undefined' && loginPollTimer) { clearInterval(loginPollTimer); loginPollTimer = null }",
  "  if (typeof reconnectTimer !== 'undefined' && reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }",
  "  try { await screenRecording.closing() } catch {} // a running recording is told to stop and finish its file; round 20261215 P6S-a: awaited (capped) so the 'stopped' event and the sidecar end go out before the connections close",
  "  try { await recordingTimeline?.closing?.() } catch {}",
  // Lane WHEEL3F/WHEELINT (임시 이름 EGDESK_TRACKPAD_THREE_FINGER_SCROLL, default off) stops the three-finger helper here. Flag off this is a
  // no-op: startFor() returns before spawning, so stop() finds no child. It is part of the base path, not an EXITFIX flag-on line.
  "  try { await trackpadThreeFinger.closing() } catch {} // 임시 이름 (lane WHEEL3F)",
  "  boardAgentAsk.close()",
  "  try { terminalRegistry.requestStopAll() } catch {}",
  "  acceptingFileRoots = false",
  "  pendingFileRoots.clear()",
  "  try { detachContextServices() }",
  "  catch { console.error('[egdesk-codex-bridge] context services did not detach cleanly') }",
  "  try { handleDeskToolsHttp.dispose?.() } catch {}",
  "  if (typeof clients !== 'undefined') for (const client of [...clients]) { try { client.close('shutdown', true) } catch {} }",
  "  bridgeServer.close()",
  "  localCapacity.close()",
  "  systemResourceMonitor.close()",
  "  try { decisionTransport.close() } catch {} // release parked and warm Decisions sockets",
  "  try { await workflow?.close() }",
  "  catch { console.error('[egdesk-codex-bridge] workflow runtime did not close cleanly') }",
  "  // Keep the wiki subscribed until the workflow owner has fenced and drained its bus.",
  "  try { agentWikiRuntime?.close?.() }",
  "  catch { console.error('[egdesk-codex-bridge] agent wiki runtime did not close cleanly') }",
  "  try { await codexEngine.dispose() }",
  "  catch { console.error('[egdesk-codex-bridge] Owned Codex conversations did not close cleanly') }",
  "  try { await claudeEngine.dispose() }",
  "  catch { console.error('[egdesk-codex-bridge] Claude conversations did not close cleanly') }",
  "  if (typeof antigravityBridge !== 'undefined' && antigravityBridge) {",
  "    try { await antigravityBridge.dispose() }",
  "    catch { console.error('[egdesk-codex-bridge] Antigravity conversations did not close cleanly') }",
  "  }",
  "  try { await localFiles.close() }",
  "  catch { console.error('[egdesk-codex-bridge] managed file store did not close cleanly') }",
  "  try { memoryEvidenceStore?.close() } catch {}",
  "  try { chatStore?.close() }",
  "  catch { console.error('[egdesk-codex-bridge] local chat store did not close cleanly') }",
  "  try { profileStore?.close() }",
  "  catch { console.error('[egdesk-codex-bridge] local profile store did not close cleanly') }",
  "  try { deskStore?.close() }",
  "  catch { console.error('[egdesk-codex-bridge] local Desk store did not close cleanly') }",
  "  try { ontologyStore?.close() }",
  "  catch { console.error('[egdesk-codex-bridge] ontology store did not close cleanly') }",
  "  process.exit(0)",
  "}",
].join("\n")
const BASE_BRIDGE_EXIT_HANDLER = [
  "process.on('exit', () => {",
  "  if (process.env.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on') cancelActiveNativeProbe({ syncCleanup: true }) // EGDESK_PERF_ASYNC_STARTUP_PROBE (default off)",
  // Lane WHEEL3F/WHEELINT (임시 이름, default off) also stops the three-finger helper in the last safety net; flag off it is a no-op (no child).
  "  try { trackpadThreeFinger.stop() } catch {} // 임시 이름 (lane WHEEL3F): the helper also exits on its own when its stdin closes",
  "  acceptingFileRoots = false",
  "  pendingFileRoots.clear()",
  "  try { agentWikiRuntime?.close?.() } catch {}",
  "  try { detachContextServices() } catch {}",
  "  localCapacity.close()",
  "  systemResourceMonitor.close()",
  "  workflow?.files.close()",
  "  codexProfileServers.killAll()",
  "  rpc?.close()",
  "  try { appServerSocket?.close(); } catch {}",
  "  try { appServerProcess?.kill(); } catch {}",
  "  terminalRegistry.requestStopAll()",
  "  terminalStateWatch.close() // also closes the run watch it wraps",
  "})",
].join("\n")
const BASE_STDIO_SHUTDOWN = [
  "const shutdown = () => {",
  "    bridge.close()",
  "    process.exit(0)",
  "  }",
].join("\n")
const BASE_CARD_EXIT_CLEANLY = [
  "const exitCleanly = () => {",
  "    if (exiting) return",
  "    exiting = true",
  "    if (!eofController.signal.aborted) eofController.abort(new Error('stdio closed'))",
  "    bridge.close()",
  "    void bridge.drained().finally(() => process.exit(0))",
  "  }",
].join("\n")
const stripFlagOnLines = text => text.split('\n').filter(line => !/^\s*if \(gracefulExitOn\(\)\) /.test(line)).join('\n')
function cut(src, start, end, label) {
  const i = src.indexOf(start)
  assert.ok(i >= 0, `${label}: start marker`)
  const j = src.indexOf(end, i)
  assert.ok(j > i, `${label}: end marker`)
  return src.slice(i, j)
}

test('EXITFIX (static, negative contrast): with the flag off the bridge and the stdio MCP processes run exactly the base exit path', () => {
  const bridge = readFileSync(path.join(HERE, 'codex-bridge-server.mjs'), 'utf8')
  const errorHandler = cut(bridge, "bridgeServer.on('error', (error) => {", '\n})\n', 'error handler') + '\n})'
  const shutdown = cut(bridge, 'async function shutdown() {', "\nprocess.on('SIGINT', shutdown)", 'shutdown')
  const exitHandler = cut(bridge, "process.on('exit', () => {", '\n})\n', 'exit handler') + '\n})'
  assert.equal(stripFlagOnLines(errorHandler), BASE_BRIDGE_ERROR_HANDLER, 'error handler minus the flag-on lines = base')
  assert.equal(stripFlagOnLines(shutdown), BASE_BRIDGE_SHUTDOWN, 'shutdown() minus the flag-on lines = base')
  assert.equal(exitHandler, BASE_BRIDGE_EXIT_HANDLER, "the 'exit' handler (the last safety net) is unchanged")
  assert.equal(errorHandler.split('\n').filter(line => line.includes('gracefulExitOn()')).length, 2, 'error handler: two flag-on lines')
  assert.equal(shutdown.split('\n').filter(line => line.includes('gracefulExitOn()')).length, 2, 'shutdown(): two flag-on lines (recording drain, natural exit)')
  // Outside the EXITFIX block, a line that names an EXITFIX identifier is a flag-on line (the import of writeSync aside), so flag off
  // never runs EXITFIX code beyond the gracefulExitOn() check itself.
  const blockStart = bridge.indexOf('// Round 20261215 EXITFIX (임시 이름: EGDESK_GRACEFUL_EXIT')
  const blockEnd = bridge.indexOf('async function shutdown() {')
  assert.ok(blockStart > 0 && blockEnd > blockStart, 'EXITFIX block found before shutdown()')
  const NEW_NAMES = /\b(?:shutdownWithExitCode|finishGracefulShutdown|closeOwnedHandlesForExit|armGracefulExitWatchdog|GRACEFUL_EXIT_WATCHDOG_MS|GRACEFUL_RECORDING_DRAIN_MS|shutdownExitCode|writeSync)\b|screenRecording\.drain/
  const offenders = (bridge.slice(0, blockStart) + bridge.slice(blockEnd)).split('\n')
    .filter(line => NEW_NAMES.test(line) && !/^\s*if \(gracefulExitOn\(\)\) /.test(line) && !line.startsWith("import { writeSync } from 'node:fs'"))
  assert.deepEqual(offenders, [])
  for (const file of ['egdesk-mcp-stdio.mjs', 'egdesk-desk-mcp-stdio.mjs', 'egdesk-brief-mcp-stdio.mjs']) {
    const shut = cut(readFileSync(path.join(HERE, file), 'utf8'), 'const shutdown = () => {', '\n  }\n', file) + '\n  }'
    assert.notEqual(shut, BASE_STDIO_SHUTDOWN, `${file}: has its flag-on line`)
    assert.equal(stripFlagOnLines(shut), BASE_STDIO_SHUTDOWN, `${file}: shutdown minus the flag-on line = base`)
  }
  const exitCleanly = cut(readFileSync(path.join(HERE, 'antigravity-card-mcp-stdio.mjs'), 'utf8'), 'const exitCleanly = () => {', '\n  }\n', 'card exitCleanly') + '\n  }'
  assert.notEqual(exitCleanly, BASE_CARD_EXIT_CLEANLY, 'card exitCleanly has its flag-on line')
  assert.equal(stripFlagOnLines(exitCleanly), BASE_CARD_EXIT_CLEANLY, 'card exitCleanly minus the flag-on line = base')
  // The recording service's drain() is reached only through the bridge's flag-on line: nothing in the service calls it.
  const rec = readFileSync(path.join(HERE, 'egdesk-screen-recording.mjs'), 'utf8')
  assert.deepEqual(rec.match(/\bdrain\(/g), ['drain('], 'drain( appears once in the recording service: its definition')
  assert.match(rec, /async function drain\(\{ capMs = 2000 \} = \{\}\) \{/)
})
