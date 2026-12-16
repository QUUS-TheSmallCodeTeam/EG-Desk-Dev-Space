// A false write() result means this frame was accepted into Node's buffer.
// Queue only later frames, then resume on drain; never write the accepted frame twice.
const DEFAULT_MAX_BUFFERED_BYTES = 256 * 1024
const DEFAULT_DRAIN_TIMEOUT_MS = 15000
const MAX_TIMER_MS = 2_147_483_647
const SAFE_SSE_EVENT_RE = /^[A-Za-z0-9._:-]{1,64}$/

function toWellFormedString(value) {
  const s = String(value)
  return s.isWellFormed() ? s : s.toWellFormed()
}

// Formats a single SSE frame safely without allowing CRLF/header injection
// through event names or raw multiline data strings.
export function formatSseFrame(eventName, data, { retry } = {}) {
  const lines = []
  if (retry !== undefined && retry !== null) {
    if (!Number.isSafeInteger(retry) || retry < 0) throw new TypeError('SSE retry must be a non-negative safe integer')
    lines.push(`retry: ${retry}`)
  }
  if (eventName !== undefined && eventName !== null) {
    if (typeof eventName !== 'string' || !SAFE_SSE_EVENT_RE.test(eventName)) {
      throw new TypeError('Invalid SSE event name')
    }
    lines.push(`event: ${eventName}`)
  }
  let body
  if (typeof data === 'string') {
    body = toWellFormedString(data)
  } else {
    body = JSON.stringify(data, (_k, v) => (typeof v === 'string' && !v.isWellFormed() ? v.toWellFormed() : v)) ?? 'null'
    body = body.replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  }
  for (const part of body.split(/\r\n|\r|\n/)) {
    lines.push(`data: ${part}`)
  }
  return `${lines.join('\n')}\n\n`
}

export class BoundedSseClient {
  constructor(response, {
    chatProtocol = 1,
    maxBufferedBytes = DEFAULT_MAX_BUFFERED_BYTES,
    drainTimeoutMs = DEFAULT_DRAIN_TIMEOUT_MS,
    onClose = () => {},
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = {}) {
    const safeMaxBytes = Number.isFinite(maxBufferedBytes) && maxBufferedBytes >= 1 ? Math.trunc(maxBufferedBytes) : DEFAULT_MAX_BUFFERED_BYTES
    const safeDrainMs = Number.isFinite(drainTimeoutMs) && drainTimeoutMs >= 1 ? Math.min(Math.trunc(drainTimeoutMs), MAX_TIMER_MS) : DEFAULT_DRAIN_TIMEOUT_MS
    Object.assign(this, { response, chatProtocol, maxBufferedBytes: safeMaxBytes, drainTimeoutMs: safeDrainMs, onClose, setTimer, clearTimer })
    this.queue = []
    this.queueHead = 0
    this.queuedBytes = 0
    this.blockedBytes = 0
    this.blocked = false
    this.closed = false
    this.timer = null
    this.onDrain = () => this.drain()
    this.onResponseClose = () => this.close('closed')
    this.onResponseError = () => this.close('write_error', true)
    response.on('drain', this.onDrain)
    response.on('close', this.onResponseClose)
    response.on('error', this.onResponseError)
  }

  send(payload) {
    if (this.closed) return false
    if (typeof payload !== 'string' && !Buffer.isBuffer(payload) && !(payload instanceof Uint8Array)) return false
    if (this.response.destroyed || this.response.writableEnded) {
      this.close('closed')
      return false
    }
    const bytes = Buffer.byteLength(payload)
    const buffered = Math.max(this.response.writableLength || 0, this.blockedBytes)
    if (bytes + this.queuedBytes + buffered > this.maxBufferedBytes) {
      // The client can reconnect and hydrate /chat/state. Runtime state and
      // native turns are independent of this subscriber's transport lifetime.
      this.close('buffer_limit', true)
      return false
    }
    if (this.blocked) {
      this.queue.push({ payload, bytes })
      this.queuedBytes += bytes
      return true
    }
    return this.write(payload, bytes)
  }

  write(payload, bytes) {
    try {
      const accepted = this.response.write(payload)
      if (this.closed) return false
      if (!accepted) {
        this.blocked = true
        this.blockedBytes = bytes
        this.timer = this.setTimer(() => this.close('drain_timeout', true), this.drainTimeoutMs)
        this.timer?.unref?.()
      }
      return true
    } catch {
      this.close('write_error', true)
      return false
    }
  }

  drain() {
    if (this.closed) return
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
    this.blocked = false
    this.blockedBytes = 0
    while (!this.closed && !this.blocked && this.queueHead < this.queue.length) {
      const frame = this.queue[this.queueHead]
      this.queue[this.queueHead] = undefined
      this.queueHead += 1
      this.queuedBytes -= frame.bytes
      this.write(frame.payload, frame.bytes)
    }
    if (this.queueHead >= this.queue.length) {
      this.queue = []
      this.queueHead = 0
    } else if (this.queueHead > 64) {
      this.queue = this.queue.slice(this.queueHead)
      this.queueHead = 0
    }
  }

  close(reason = 'closed', destroy = false) {
    if (this.closed) return
    this.closed = true
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
    this.queue = []
    this.queueHead = 0
    this.queuedBytes = 0
    this.blockedBytes = 0
    this.response.removeListener('drain', this.onDrain)
    this.response.removeListener('close', this.onResponseClose)
    this.response.removeListener('error', this.onResponseError)
    if (destroy && !this.response.destroyed) this.response.destroy()
    this.onClose(reason)
  }
}
