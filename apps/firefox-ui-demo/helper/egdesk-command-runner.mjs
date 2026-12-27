import { ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { suffixBytes, prefixBytes } from './codex-run-outputs.mjs'

// The runner of EG-Desk's own command tool (c18; used by egdesk-command-executor.mjs). Implemented against a process-spawn interface
// spawn(file, args, { cwd, env, stdio, detached }) → child { pid, stdout, stderr, on('close'|'error'), kill(signal) } (node:child_process
// shape); tests use a fake spawn only.
// c25: an abort (the person stopped the run: signal from the executor's cancelRun) ends the command like the timeout does, SIGTERM to the process group, then SIGKILL after the
// grace period, and the result says aborted:true (not timedOut): a stopped command is never reported as finished. An already-aborted signal spawns nothing. It runs only what the executor's approval ledger already let through.
//
//   cwd       the run folder the executor resolved (never the engine's thread folder)
//   shell     /bin/sh -c <command>: not a login shell, so no profile/rc file adds variables
//   env       an ALLOWLIST built from scratch, never the bridge's environment (no API keys, tokens, CODEX_*, EGDESK_* or proxy settings)
//   timeouts  a soft notice (the engine and the facts learn the command is still running) and a hard limit: SIGTERM to the process
//             group, then SIGKILL after a grace period
//   output    head + tail kept for the tool result (bounded); everything also streamed to the run output store (the screen's
//             "command output" view, RunOutputStore, which keeps its own head/tail), so long output spills there instead of the reply
//   facts     started, still running (soft notice), ended with exit code and duration, in the c10 row shape (kind 'engine')
export const COMMAND_RUNNER_LIMITS = Object.freeze({ softNoticeMs: 30_000, timeoutMs: 120_000, killGraceMs: 2_000, headBytes: 4 * 1024, tailBytes: 16 * 1024 })
// What a command gets, and why. Values come from the bridge's own environment only for the first group.
export const COMMAND_ENV_INHERITED = Object.freeze([
  'PATH', // find the tools the person installed (node, git, npm, python)
  'HOME', // tools read their own settings and caches under the person's home (git config, npm cache)
  'USER', 'LOGNAME', // some tools identify the local user
  'LANG', 'LC_ALL', 'LC_CTYPE', // text encoding of the output
  'TMPDIR', // the per-user temporary folder on macOS
  'TZ', // dates in output
])
export const COMMAND_ENV_FIXED = Object.freeze({
  TERM: 'dumb', // no interactive terminal features
  NO_COLOR: '1', // plain output for the model and the facts
  PAGER: 'cat', GIT_PAGER: 'cat', // a pager would wait for a key forever
  GIT_TERMINAL_PROMPT: '0', // git fails instead of waiting for a password nobody can type
  CI: '1', // tools pick non-interactive behaviour
})
// c19: only a command the person approved one-time (e.g. a push, which the floor routes to approval) also gets the ssh agent, so it
// can authenticate; no other command can use the person's ssh keys.
export const COMMAND_ENV_APPROVED_ONLY = Object.freeze(['SSH_AUTH_SOCK'])
export function commandEnvironment(source = {}, { approved = false } = {}) {
  const src = source && typeof source === 'object' ? source : {}
  const env = {}
  const validVal = name => Object.hasOwn(src, name) && typeof src[name] === 'string' && src[name].length > 0 && !src[name].includes('\0')
  for (const name of COMMAND_ENV_INHERITED) if (validVal(name)) env[name] = src[name]
  if (approved === true) for (const name of COMMAND_ENV_APPROVED_ONLY) if (validVal(name)) env[name] = src[name]
  return { ...env, ...COMMAND_ENV_FIXED }
}

const errorCode = error => (typeof error?.code === 'string' ? error.code : 'UNKNOWN')
const keep = (state, text, L) => {
  state.total += Buffer.byteLength(text)
  if (!state.headClosed) {
    const part = prefixBytes(text, L.headBytes - Buffer.byteLength(state.head))
    state.head += part
    text = text.slice(part.length)
  }
  if (text) { state.headClosed = true; state.tail = suffixBytes(state.tail + text, L.tailBytes) }
}
const shown = state => ({ text: state.head + (state.tail ? (state.total > Buffer.byteLength(state.head) + Buffer.byteLength(state.tail) ? '\n…\n' : '') + state.tail : ''),
  truncated: state.total > Buffer.byteLength(state.head) + Buffer.byteLength(state.tail) })

/**
 * createCommandRunner({ spawn, env?, killGroup?, now?, setTimer?, clearTimer?, limits? })
 * → runner({ command, cwd, timeoutMs, signal, itemId, output?, onFacts? }) → { exitCode, signal, timedOut, softNotice, durationMs, stdout, stderr, truncated }, with { started: false, code } when nothing could be started
 *   output: { append(itemId, text), complete(itemId) }   the run output store adapter (optional)
 */
export function createCommandRunner({ spawn, env = process.env, killGroup = null, now = () => performance.now(), setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = handle => clearTimeout(handle), limits = {} } = {}) {
  if (typeof spawn !== 'function') throw new TypeError('createCommandRunner needs a spawn function')
  const rawLimits = limits && typeof limits === 'object' ? limits : {}
  const safeMs = (value, fallback) => (Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), 2_147_483_647) : fallback)
  const safeBytes = (value, fallback) => (Number.isSafeInteger(value) && value >= 0 && value <= 10 * 1024 * 1024 ? value : fallback)
  const L = {
    softNoticeMs: safeMs(rawLimits.softNoticeMs, COMMAND_RUNNER_LIMITS.softNoticeMs),
    timeoutMs: safeMs(rawLimits.timeoutMs, COMMAND_RUNNER_LIMITS.timeoutMs),
    killGraceMs: safeMs(rawLimits.killGraceMs, COMMAND_RUNNER_LIMITS.killGraceMs),
    headBytes: safeBytes(rawLimits.headBytes, COMMAND_RUNNER_LIMITS.headBytes),
    tailBytes: safeBytes(rawLimits.tailBytes, COMMAND_RUNNER_LIMITS.tailBytes),
  }
  const kill = (child, sig) => {
    const pid = child?.pid
    const validGroupPid = Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid
    try { if (validGroupPid && typeof killGroup === 'function') { killGroup(child, sig); return } } catch { /* fall back */ }
    if (validGroupPid && killGroup === null && process.platform !== 'win32' && child instanceof ChildProcess) {
      try { process.kill(-pid, sig); return } catch { /* group already gone or not detached */ }
    }
    try { child?.kill?.(sig) } catch { /* already gone */ }
  }
  return function run({ command, cwd, timeoutMs = L.timeoutMs, signal = null, itemId = null, output = null, onFacts = () => {}, approved = false } = {}) {
    const childEnv = commandEnvironment(env, { approved })
    const hardMs = safeMs(timeoutMs, safeMs(L.timeoutMs, COMMAND_RUNNER_LIMITS.timeoutMs))
    const softMs = Math.min(safeMs(L.softNoticeMs, COMMAND_RUNNER_LIMITS.softNoticeMs), hardMs)
    const graceMs = safeMs(L.killGraceMs, COMMAND_RUNNER_LIMITS.killGraceMs)
    return new Promise(resolve => {
      const began = now()
      const facts = row => { try { onFacts(row) } catch { /* advisory */ } }
      if (signal?.aborted) { resolve({ exitCode: null, signal: null, timedOut: false, aborted: true, softNotice: false, durationMs: 0, stdout: '', stderr: '', truncated: false }); return }
      let child
      try { child = spawn('/bin/sh', ['-c', command], { cwd, env: { ...childEnv }, stdio: ['ignore', 'pipe', 'pipe'], detached: true }) }
      catch (error) { resolve({ exitCode: null, signal: null, timedOut: false, aborted: false, softNotice: false, durationMs: 0, stdout: '', stderr: '', truncated: false, started: false, code: errorCode(error) }); return } // Node throws for some reasons and emits 'error' for others
      const out = { head: '', tail: '', total: 0, headClosed: false, decoder: new StringDecoder('utf8') }
      const err = { head: '', tail: '', total: 0, headClosed: false, decoder: new StringDecoder('utf8') }
      let timedOut = false, aborted = false, softNotice = false, done = false, signalled = false, softTimer = null, hardTimer = null, graceTimer = null
      const signalStop = () => {
        if (signalled) return
        signalled = true
        kill(child, 'SIGTERM')
        if (!graceTimer) {
          graceTimer = setTimer(() => { if (!done) kill(child, 'SIGKILL') }, graceMs)
          graceTimer?.unref?.()
        }
      }
      softTimer = setTimer(() => {
        if (done || aborted || timedOut) return
        softNotice = true
        facts({ running: true, runningMs: Math.round(now() - began), softNotice: true })
      }, softMs)
      softTimer?.unref?.()
      hardTimer = setTimer(() => {
        if (done || aborted) return
        timedOut = true
        if (softTimer) { clearTimer(softTimer); softTimer = null }
        signalStop()
      }, hardMs)
      hardTimer?.unref?.()
      const onAbort = () => {
        if (done || aborted) return
        aborted = true
        if (softTimer) { clearTimer(softTimer); softTimer = null }
        if (hardTimer) { clearTimer(hardTimer); hardTimer = null }
        signalStop()
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      const sink = (state, chunk) => {
        if (done) return
        const text = typeof chunk === 'string' ? chunk
          : Buffer.isBuffer(chunk) ? state.decoder.write(chunk)
          : state.decoder.write(Buffer.from(chunk))
        if (!text) return
        keep(state, text, L)
        try { output?.append?.(itemId, text) } catch { /* the screen view is advisory */ }
      }
      child.stdout?.on?.('data', chunk => sink(out, chunk))
      child.stdout?.on?.('error', () => {})
      child.stderr?.on?.('data', chunk => sink(err, chunk))
      child.stderr?.on?.('error', () => {})
      facts({ running: true, runningMs: 0 })
      const finish = (exitCode, sig, notStarted = null) => {
        if (done) return
        done = true
        for (const timer of [softTimer, hardTimer, graceTimer]) if (timer) clearTimer(timer)
        signal?.removeEventListener?.('abort', onAbort)
        const outRem = out.decoder.end()
        if (outRem) { keep(out, outRem, L); try { output?.append?.(itemId, outRem) } catch {} }
        const errRem = err.decoder.end()
        if (errRem) { keep(err, errRem, L); try { output?.append?.(itemId, errRem) } catch {} }
        try { output?.complete?.(itemId) } catch { /* advisory */ }
        const durationMs = Math.round(now() - began)
        facts({ running: false, runningMs: durationMs, exitCode: Number.isSafeInteger(exitCode) ? exitCode : null })
        const o = shown(out), e = shown(err)
        resolve({ exitCode: Number.isSafeInteger(exitCode) ? exitCode : null, signal: typeof sig === 'string' ? sig : null, timedOut, aborted, softNotice, durationMs,
          stdout: o.text, stderr: e.text, truncated: o.truncated || e.truncated, ...(notStarted ? { started: false, code: notStarted } : {}) })
      }
      child.on('close', (code, sig) => finish(code, sig))
      child.on('error', error => finish(null, null, child.pid === undefined ? errorCode(error) : null)) // without a process nothing was begun (its folder is gone, say)
    })
  }
}
