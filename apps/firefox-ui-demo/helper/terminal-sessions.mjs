import { randomUUID } from 'node:crypto'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'

const MAX_EXPIRE_KILL_RETRIES = 12
const safeInt = (value, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  (Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback)
const safeDuration = (value, fallback, min = 0, max = 0x7fffffff) =>
  (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback)

// Return the byte prefix length of `buf` that ends on a complete UTF-8 codepoint boundary.
// Leaves at most 1..3 trailing incomplete multi-byte bytes in the active buffer until the next chunk arrives.
// RFC 3629 invalid lead bytes (0x80..0xC1, 0xF5..0xFF) and invalid 2nd bytes flush immediately rather than stalling.
function utf8CompletePrefixLength(buf) {
  const len = buf.length
  if (!len) return 0
  let i = len - 1
  const floor = Math.max(0, len - 4)
  while (i > floor && (buf[i] & 0xc0) === 0x80) i--
  const lead = buf[i]
  if ((lead & 0x80) === 0) return len
  const expected = lead >= 0xc2 && lead <= 0xdf ? 2
    : lead >= 0xe0 && lead <= 0xef ? 3
    : lead >= 0xf0 && lead <= 0xf4 ? 4 : 1
  if (len - i >= expected) return len
  if (len - i >= 2) {
    const b1 = buf[i + 1]
    if ((lead === 0xe0 && b1 < 0xa0) || (lead === 0xed && b1 > 0x9f)
      || (lead === 0xf0 && b1 < 0x90) || (lead === 0xf4 && b1 > 0x8f)) return len
  }
  return i
}

const metadata = entry => ({
  shell: entry.shell, shellId: entry.shellId, shellLabel: entry.shellLabel,
  cols: entry.cols, rows: entry.rows, usePty: entry.usePty,
  transport: entry.transport, degraded: !entry.usePty,
  reason: entry.transportReason || null, resizeSupported: entry.usePty,
  windowsBuildNumber: entry.windowsBuildNumber ?? null,
})

// Process exit evidence outlives active ownership, but only in this bridge
// instance. Missing/expired sessions (including after restart) remain UNKNOWN.
export class TerminalSessionRegistry {
  // onExit({ sessionId, exitCode, signal, exitSource }) is told once per
  // confirmed exit (RT-06 terminal.exit); it never changes the receipt.
  // runWatch (CODE-06, egdesk-terminal-run-watch.mjs) reads output and typed
  // lines to prepare a test/build result that read() hands out once.
  constructor({ now = Date.now, maxExitReceipts = 128, exitReceiptTtlMs = 10 * 60 * 1000, maxOutputBytes = 256 * 1024, onExit = null, runWatch = null,
    detachedTtlMs = 10 * 60_000, maxDetached = 8, schedule = setTimeout, cancel = clearTimeout, urlOpen = null } = {}) {
    Object.assign(this, {
      now: typeof now === 'function' ? now : Date.now,
      maxExitReceipts: safeInt(maxExitReceipts, 128, 0, 10_000),
      exitReceiptTtlMs: safeDuration(exitReceiptTtlMs, 10 * 60 * 1000, 0),
      maxOutputBytes: safeInt(maxOutputBytes, 256 * 1024, 1, 64 * 1024 * 1024),
      onExit, runWatch, urlOpen,
    })
    Object.assign(this, {
      detachedTtlMs: safeDuration(detachedTtlMs, 10 * 60_000, 0),
      maxDetached: safeInt(maxDetached, 8, 0, 1024),
      schedule, cancel, bridgeInstance: randomUUID(),
    })
    this.active = new Map()
    this.exitReceipts = new Map()
  }

  #safeNow() {
    try {
      const ts = this.now()
      return typeof ts === 'number' && Number.isFinite(ts) ? ts : Date.now()
    } catch { return Date.now() }
  }

  pruneReceipts() {
    const now = this.#safeNow()
    for (const [id, receipt] of this.exitReceipts) {
      if (now - receipt.exitedAt >= this.exitReceiptTtlMs) this.exitReceipts.delete(id)
    }
    while (this.exitReceipts.size > this.maxExitReceipts) this.exitReceipts.delete(this.exitReceipts.keys().next().value)
  }

  register({ id, process: nativeProcess, usePty, shell, cols, rows,
    shellId = null, shellLabel = null, transport = usePty ? 'pty' : 'pipe', transportReason = null,
    windowsBuildNumber = null }) {
    this.pruneReceipts()
    if (this.active.has(id) || this.exitReceipts.has(id)) throw new Error('Terminal session ID is already registered')
    const entry = {
      id, process: nativeProcess, usePty, shell, cols, rows,
      shellId, shellLabel, transport, transportReason, windowsBuildNumber,
      createdAt: this.#safeNow(), stopRequested: false, stopRequestedAt: null,
      nativeError: null, processClosed: false, output: Buffer.alloc(0), outputTruncated: false,
    }
    this.active.set(id, entry)
    const onData = data => this.appendOutput(id, data)
    if (usePty) {
      let dataSubscription, exitSubscription, errorSubscription
      const cleanup = () => {
        dataSubscription?.dispose?.(); exitSubscription?.dispose?.(); errorSubscription?.dispose?.()
      }
      dataSubscription = nativeProcess.onData(onData)
      const onDriverError = error => {
        if (this.active.get(id) === entry) entry.nativeError = publicText(extractErrorText(error), 2000) || 'Terminal driver error'
      }
      if (typeof nativeProcess.onError === 'function') {
        errorSubscription = nativeProcess.onError(onDriverError)
      } else if (typeof nativeProcess.on === 'function') {
        nativeProcess.on('error', onDriverError)
        errorSubscription = { dispose: () => nativeProcess.removeListener?.('error', onDriverError) }
      }
      exitSubscription = nativeProcess.onExit(receipt => {
        const isolated = nativeProcess.requiresWorkerExitReceipt === true
        if (isolated && (receipt?.nativeExitConfirmed !== true || receipt.workerCloseConfirmed !== true
          || receipt.workerExitCode !== 0 || receipt.workerExitSignal != null
          || receipt.exitSource !== 'conpty-worker.native-onExit')) {
          entry.nativeError = 'Isolated terminal exit evidence is incomplete'
          return
        }
        const evidence = isolated ? { nativeExitConfirmed: true, workerCloseConfirmed: true,
          workerExitCode: receipt.workerExitCode, workerExitSignal: receipt.workerExitSignal ?? null } : null
        this.confirmExit(entry, receipt.exitCode, receipt.signal,
          isolated ? receipt.exitSource : 'pty.onExit', evidence)
        cleanup()
      })
      if (!this.active.has(id)) cleanup()
    } else {
      const onExit = (exitCode, signal) => this.confirmExit(entry, exitCode, signal, 'process.exit')
      const onError = error => {
        if (this.active.get(id) === entry) entry.nativeError = publicText(extractErrorText(error), 2000) || 'Terminal process error'
      }
      const onStreamError = error => {
        if (this.active.get(id) === entry && !entry.nativeError) entry.nativeError = publicText(extractErrorText(error), 2000) || 'Terminal stream error'
      }
      const onClose = () => {
        entry.processClosed = true
        // Node can emit close after a spawn error without ever emitting exit.
        // Closing streams alone is not proof that a tracked process exited.
        if (this.active.get(id) === entry && !entry.nativeError) entry.nativeError = 'Terminal closed without an observed process exit'
        nativeProcess.stdin?.removeListener?.('error', onStreamError)
        nativeProcess.stdout?.removeListener?.('data', onData)
        nativeProcess.stdout?.removeListener?.('error', onStreamError)
        nativeProcess.stderr?.removeListener?.('data', onData)
        nativeProcess.stderr?.removeListener?.('error', onStreamError)
        nativeProcess.removeListener('exit', onExit)
        nativeProcess.removeListener('error', onError)
      }
      nativeProcess.stdin?.on?.('error', onStreamError)
      nativeProcess.stdout?.on('data', onData)
      nativeProcess.stdout?.on?.('error', onStreamError)
      nativeProcess.stderr?.on('data', onData)
      nativeProcess.stderr?.on?.('error', onStreamError)
      nativeProcess.on('exit', onExit)
      nativeProcess.on('error', onError)
      nativeProcess.once('close', onClose)
    }
    return { id, ...metadata(entry) }
  }

  ownLocal(id, owner, view) {
    const entry = this.active.get(id) || this.exitReceipts.get(id)
    if (entry) entry.local = { owner, view, phase: 'attached', timer: null, expiresAt: null }
    return this.localSnapshot(id)
  }

  localSnapshot(id) {
    const entry = this.active.get(id)
    const { shell, ...state } = this.snapshot(id)
    return { ...state, bridgeInstance: this.bridgeInstance,
      detachSupported: !!(entry?.local && typeof entry.process.kill === 'function' // c35 (UX-8): a pipe session is held like a PTY one (a login in a pipe terminal survived nothing before)

        && !entry.stopRequested && !entry.nativeError) }
  }

  localError(code) {
    return { ok: false, code, status: 'UNKNOWN', exitConfirmed: false, error: code }
  }

  authorizeLocal(id, owner, view) {
    const entry = this.active.get(id) || this.exitReceipts.get(id)
    if (!entry?.local) return owner ? this.localError('ORIGINAL_UNAVAILABLE') : null
    const lease = entry.local
    if (lease.owner !== owner || lease.view !== view) return this.localError('TERMINAL_IDENTITY_CHANGED')
    if (lease.phase !== 'attached') return this.localError('TERMINAL_NOT_ATTACHED')
    return null
  }

  detachLocal(id, owner, view, bridgeInstance) {
    if (bridgeInstance !== this.bridgeInstance) return this.localError('TERMINAL_BRIDGE_RESTARTED')
    const entry = this.active.get(id)
    if (!entry) return this.localError('ORIGINAL_UNAVAILABLE')
    const lease = entry.local
    if (!lease || lease.owner !== owner || lease.view !== view) return this.localError('TERMINAL_IDENTITY_CHANGED')
    if (lease.phase === 'held' && this.#safeNow() >= lease.expiresAt) this.expireLocal(entry)
    if (lease.phase === 'expired' || lease.phase === 'closing') return this.localError('TERMINAL_DETACH_EXPIRED')
    if (!this.localSnapshot(id).detachSupported) return this.localError('TERMINAL_DETACH_UNAVAILABLE')
    if (lease.phase !== 'held') {
      const held = [...this.active.values()].filter(item => item.local && item.local.phase !== 'attached')
      if (held.length >= this.maxDetached) return this.localError('TERMINAL_DETACH_LIMIT')
      this.cancel(lease.timer)
      lease.phase = 'held'
      lease.expiresAt = this.#safeNow() + this.detachedTtlMs
      this.runWatch?.forget?.(id)
      lease.timer = this.schedule(() => this.expireLocal(entry), this.detachedTtlMs)
      lease.timer?.unref?.()
    }
    return { ok: true, status: 'HELD', sessionId: id, bridgeInstance, expiresAt: lease.expiresAt,
      shellLabel: entry.shellLabel, exitConfirmed: false }
  }

  attachLocal(id, owner, view, bridgeInstance) {
    if (bridgeInstance !== this.bridgeInstance) return this.localError('TERMINAL_BRIDGE_RESTARTED')
    this.pruneReceipts()
    const entry = this.active.get(id)
    const receipt = this.exitReceipts.get(id)
    const lease = (entry || receipt)?.local
    if (!lease) return this.localError('ORIGINAL_UNAVAILABLE')
    if (lease.owner !== owner) return this.localError('TERMINAL_IDENTITY_CHANGED')
    if (lease.phase === 'expired' || lease.phase === 'closing' || (lease.phase === 'held' && this.#safeNow() >= lease.expiresAt)) {
      if (entry && lease.phase === 'held') this.expireLocal(entry)
      return this.localError('TERMINAL_DETACH_EXPIRED')
    }
    if (!entry) return this.localError('ORIGINAL_EXITED')
    if (entry.stopRequested || entry.nativeError) return this.localError('ORIGINAL_UNAVAILABLE')
    // Retry only for the same destination view (lost response); an old view
    // and a second destination cannot acquire a live attached channel.
    if (lease.phase === 'attached' && lease.resumedView === view) return this.localSnapshot(id)
    if (lease.phase !== 'held' || lease.view === view) return this.localError('TERMINAL_NOT_HELD')
    this.cancel(lease.timer)
    // Until the explicit claimant actually reads its channel, retain a short
    // cleanup deadline in case the attach reply or destination view was lost.
    const timer = this.schedule(() => this.expireLocal(entry), Math.max(0, Math.min(15_000, lease.expiresAt - this.#safeNow())))
    timer?.unref?.()
    Object.assign(lease, { view, resumedView: view, phase: 'attached', timer, expiresAt: null })
    return this.localSnapshot(id)
  }

  expireLocal(entry, phase = 'expired') {
    if (this.active.get(entry.id) !== entry) return
    const lease = entry.local
    this.cancel(lease.timer)
    lease.timer = null
    lease.phase = phase
    entry.output = Buffer.alloc(0)
    this.runWatch?.forget?.(entry.id)
    Promise.resolve(this.kill(entry.id)).then(result => {
      if (this.active.get(entry.id) !== entry || result?.code !== 'KILL_FAILED' || lease.timer !== null) return
      if (entry.processClosed) return
      lease.killRetries = (lease.killRetries || 0) + 1
      if (lease.killRetries > MAX_EXPIRE_KILL_RETRIES) return
      lease.timer = this.schedule(() => this.expireLocal(entry, lease.phase), 5000)
      lease.timer?.unref?.()
    })
  }

  closeLocalScope(owner) {
    for (const entry of this.active.values()) if (entry.local?.owner === owner) this.expireLocal(entry, 'closing')
  }

  appendOutput(id, data) {
    const entry = this.active.get(id) || this.exitReceipts.get(id)
    if (!entry || ['expired', 'closing'].includes(entry.local?.phase)) return
    if (entry.process?.outputTruncated) entry.outputTruncated = true
    const incoming = Buffer.isBuffer(data) ? data : Buffer.from(String(data))
    if (!entry.local || entry.local.phase === 'attached') this.runWatch?.observeOutput?.(id, incoming)
    if (entry.output.length + incoming.length > this.maxOutputBytes) entry.outputTruncated = true
    const next = Buffer.concat([entry.output, incoming.subarray(Math.max(0, incoming.length - this.maxOutputBytes))])
    let offset = Math.max(0, next.length - this.maxOutputBytes)
    if (offset > 0) {
      while (offset < next.length && (next[offset] & 0xc0) === 0x80) offset++
    }
    // Copy the retained suffix so a small receipt cannot keep a huge backing
    // buffer alive after a noisy process exits.
    entry.output = Buffer.from(next.subarray(offset))
  }

  confirmExit(entry, exitCode, signal, exitSource, driverEvidence = null) {
    if (this.active.get(entry.id) !== entry) return
    // This is the only active-registry deletion path. Kill acceptance, errors,
    // missing IDs, stream closure and bridge shutdown never synthesize an exit.
    if (entry.local?.timer != null) this.cancel(entry.local.timer)
    this.active.delete(entry.id)
    this.exitReceipts.set(entry.id, {
      id: entry.id, local: entry.local ? { ...entry.local, timer: null } : null,
      ...metadata(entry), transportReason: entry.transportReason,
      createdAt: entry.createdAt, stopRequested: entry.stopRequested,
      stopRequestedAt: entry.stopRequestedAt, output: entry.local?.phase === 'held' ? Buffer.alloc(0) : entry.output,
      outputTruncated: entry.outputTruncated,
      exitCode: Number.isInteger(exitCode) ? exitCode : null,
      signal: typeof signal === 'string' || Number.isInteger(signal) ? signal : null,
      exitedAt: this.#safeNow(), exitSource, ...(driverEvidence || {}),
    })
    this.pruneReceipts()
    if (typeof this.onExit === 'function') {
      try {
        this.onExit({ sessionId: entry.id, exitCode: Number.isInteger(exitCode) ? exitCode : null,
          signal: typeof signal === 'string' || Number.isInteger(signal) ? signal : null, exitSource })
      } catch {}
    }
  }

  snapshot(id) {
    this.pruneReceipts()
    const entry = this.active.get(id)
    if (entry) return {
      ...metadata(entry),
      ok: !entry.nativeError, sessionId: id,
      status: entry.nativeError ? 'UNKNOWN' : entry.stopRequested ? 'STOP_REQUESTED' : 'RUNNING',
      stopRequested: entry.stopRequested,
      exited: entry.nativeError ? null : false, exitConfirmed: false,
      exitCode: null, signal: null, exitedAt: null, exitSource: null,
      outputTruncated: entry.outputTruncated,
      ...(entry.nativeError ? { code: 'PROCESS_ERROR', error: entry.nativeError } : {}),
    }
    const receipt = this.exitReceipts.get(id)
    if (receipt) return {
      ...metadata(receipt),
      ok: true, sessionId: id, status: 'EXITED', stopRequested: receipt.stopRequested,
      exited: true, exitConfirmed: true, exitCode: receipt.exitCode,
      signal: receipt.signal, exitedAt: receipt.exitedAt, exitSource: receipt.exitSource,
      outputTruncated: receipt.outputTruncated,
      ...(receipt.nativeExitConfirmed === true ? { nativeExitConfirmed: true, workerCloseConfirmed: receipt.workerCloseConfirmed,
        workerExitCode: receipt.workerExitCode, workerExitSignal: receipt.workerExitSignal } : {}),
    }
    return {
      ok: false, sessionId: typeof id === 'string' ? id : null,
      status: 'UNKNOWN', stopRequested: null, exited: null, exitConfirmed: false,
      exitCode: null, signal: null, exitedAt: null, exitSource: null,
      code: 'UNKNOWN_SESSION', error: 'Terminal session is unknown to this bridge instance',
    }
  }

  read(id) {
    const state = this.snapshot(id)
    const activeEntry = this.active.get(id)
    const entry = activeEntry || this.exitReceipts.get(id)
    if (entry?.local?.phase === 'attached' && entry.local.resumedView && entry.local.timer != null) {
      this.cancel(entry.local.timer)
      entry.local.timer = null
    }
    let data = ''
    if (entry?.output.length) {
      const cut = activeEntry ? utf8CompletePrefixLength(entry.output) : entry.output.length
      data = cut > 0 ? entry.output.subarray(0, cut).toString('utf8') : ''
      entry.output = cut < entry.output.length ? Buffer.from(entry.output.subarray(cut)) : Buffer.alloc(0)
    }
    const runResult = this.runWatch?.take?.(id) ?? null
    const openUrls = this.urlOpen?.take?.(id) ?? [] // c34 (flag EGDESK_TERMINAL_OPEN_URL): addresses a program of this session asked to open, once
    return { ...state, data, ...(runResult ? { runResult } : {}), ...(openUrls.length ? { openUrls } : {}) }
  }

  kill(id) {
    const state = this.snapshot(id)
    const entry = this.active.get(id)
    if (!entry || entry.stopRequested) return state
    const previousTime = entry.stopRequestedAt
    entry.stopRequested = true
    entry.stopRequestedAt = this.#safeNow()
    const failed = error => {
      const observed = this.snapshot(id)
      if (observed.exitConfirmed === true) return observed
      if (this.active.get(id) === entry) {
        entry.stopRequested = false
        entry.stopRequestedAt = previousTime
      }
      return { ...this.snapshot(id), ok: false, code: 'KILL_FAILED', error: publicText(extractErrorText(error), 2000) || 'Terminal stop request failed' }
    }
    const accepted = result => {
      if (result === false) throw new Error('Terminal process did not accept the stop request')
      return this.snapshot(id)
    }
    try {
      if (typeof entry.process.kill !== 'function') throw new Error('Terminal process cannot accept a stop request')
      const result = entry.process.kill()
      return result?.then ? Promise.resolve(result).then(accepted).catch(failed) : accepted(result)
    } catch (error) { return failed(error) }
  }

  write(id, data) {
    const state = this.snapshot(id)
    const entry = this.active.get(id)
    if (!entry) return state.exited === true ? { ...state, ok: false, code: 'SESSION_EXITED', error: 'Terminal session has exited' } : state
    if (!state.ok) return state
    if (entry.stopRequested) return { ...state, ok: false, code: 'SESSION_STOPPING', error: 'Terminal session is stopping' }
    const failed = error => ({ ...this.snapshot(id), ok: false, code: 'WRITE_FAILED',
      error: publicText(extractErrorText(error), 2000) || 'Terminal write failed' })
    const accepted = () => {
      const current = this.snapshot(id)
      if (!current.ok || entry.stopRequested) return { ...current, ok: false,
        code: entry.stopRequested ? 'SESSION_STOPPING' : current.code,
        error: current.error || 'Terminal session is no longer accepting input' }
      if (this.active.get(id) !== entry) return { ...current, ok: false, code: 'SESSION_EXITED', error: 'Terminal session has exited' }
      return { ...current, ok: true }
    }
    try {
      this.runWatch?.observeInput?.(id, data)
      const result = entry.usePty ? entry.process.write(data) : entry.process.stdin.write(data)
      return result?.then ? Promise.resolve(result).then(accepted).catch(failed) : accepted()
    } catch (error) { return failed(error) }
  }

  resize(id, cols, rows) {
    const state = this.snapshot(id)
    const entry = this.active.get(id)
    if (!entry) return state.exited === true ? { ...state, ok: false, code: 'SESSION_EXITED', error: 'Terminal session has exited' } : state
    if (!state.ok) return { ...state, resized: false }
    if (entry.stopRequested) return { ...state, ok: false, code: 'SESSION_STOPPING', error: 'Terminal session is stopping', resized: false }
    if (!Number.isSafeInteger(cols) || cols < 2 || cols > 1000 ||
      !Number.isSafeInteger(rows) || rows < 1 || rows > 1000) {
      return { ...state, ok: false, code: 'INVALID_TERMINAL_SIZE', error: 'Invalid terminal dimensions', resized: false }
    }
    if (!entry.usePty) return { ...state, ok: false, code: 'RESIZE_UNSUPPORTED',
      error: 'Pipe terminal sessions do not support PTY resizing', resized: false, resizeSupported: false }
    const failed = error => ({ ...this.snapshot(id), ok: false, code: 'RESIZE_FAILED', resized: false,
      error: publicText(extractErrorText(error), 2000) || 'Terminal resize failed' })
    const accepted = () => {
      const current = this.snapshot(id)
      if (!current.ok || entry.stopRequested) return { ...current, ok: false, resized: false,
        code: entry.stopRequested ? 'SESSION_STOPPING' : current.code,
        error: current.error || 'Terminal session is no longer accepting resize' }
      if (this.active.get(id) !== entry) return { ...current, ok: false, code: 'SESSION_EXITED',
        error: 'Terminal session has exited', resized: false }
      entry.cols = cols
      entry.rows = rows
      return { ...this.snapshot(id), ok: true, resized: true }
    }
    try {
      const result = entry.process.resize(cols, rows)
      return result?.then ? Promise.resolve(result).then(accepted).catch(failed) : accepted()
    } catch (error) { return failed(error) }
  }

  requestStopAll() {
    for (const id of [...this.active.keys()]) {
      const entry = this.active.get(id)
      if (entry?.local?.timer != null) {
        this.cancel(entry.local.timer)
        entry.local.timer = null
      }
      this.kill(id)
    }
  }
}

export function terminalResponseStatus(result) {
  if (result.code === 'TERMINAL_IDENTITY_CHANGED') return 403
  if (result.code === 'ORIGINAL_EXITED' || result.code === 'TERMINAL_DETACH_EXPIRED') return 410
  if (result.code === 'ORIGINAL_UNAVAILABLE') return 404
  if (result.code === 'SESSION_STOPPING') return 409
  if (result.code === 'RESIZE_UNSUPPORTED') return 501
  if (result.code === 'UNKNOWN_SESSION') return 404
  if (result.code === 'KILL_FAILED' || result.code === 'PROCESS_ERROR') return 500
  if (result.code === 'SESSION_EXITED') return 410
  return result.error ? 400 : 200
}
