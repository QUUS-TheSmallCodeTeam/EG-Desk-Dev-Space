// Minimal stdio JSON-RPC 2.0 MCP transport shim for ACP `McpServerStdio`.
//
// Reads NDJSON JSON-RPC 2.0 lines from `stdin`, forwards each message to the
// local loopback EG-Desk card MCP HTTP server (`127.0.0.1` only), and writes
// JSON-RPC 2.0 responses back to `stdout`. Never writes diagnostics to stdout
// and never accepts non-loopback target URLs.
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { extractErrorText } from './egdesk-error-text.mjs'
import { endStdioProcessGracefully, gracefulExitOn } from './egdesk-graceful-exit.mjs' // 임시 이름 (round 20261215 EXITFIX), flag default off
import { maskSecrets } from './egdesk-secret-mask.mjs'
import { redactLocalPathsInSnippet, redactSensitiveText } from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'

const HEADER_NAME = 'X-EGDesk-Mcp-Nonce'
const CR_BYTE = Buffer.from([0x0d])
const MAX_JSON_DEPTH = 32
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true })
export const MAX_LINE_BYTES = 256 * 1024
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000

const safeJsonRpcId = value =>
  (typeof value === 'string' && value.length <= 300) || Number.isSafeInteger(value) ? value : null

function sanitizeIncomingJson(value, depth = 0) {
  if (depth > MAX_JSON_DEPTH) return { ok: false, value: null }
  if (typeof value === 'string') return { ok: true, value: value.isWellFormed() ? value : value.toWellFormed() }
  if (value === null || typeof value !== 'object') return { ok: true, value }
  if (Array.isArray(value)) {
    const out = new Array(value.length)
    for (let i = 0; i < value.length; i++) {
      const child = sanitizeIncomingJson(value[i], depth + 1)
      if (!child.ok) return child
      out[i] = child.value
    }
    return { ok: true, value: out }
  }
  const out = {}
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue
    const child = sanitizeIncomingJson(value[key], depth + 1)
    if (!child.ok) return child
    out[key] = child.value
  }
  return { ok: true, value: out }
}

function sanitizeBridgeErrorText(raw) {
  const text = typeof raw === 'string' ? raw : ''
  if (!text) return 'MCP bridge error'
  let s = text.toWellFormed()
  try {
    s = redactLocalPathsInSnippet(s)
    const redacted = redactSensitiveText(s, {
      placeholder: '[redacted]',
      includePrivateKeys: true,
      includeKeyValues: true,
      includePii: false,
      preserveBearerPrefix: false,
    })
    s = typeof redacted === 'string' ? redacted : (typeof redacted?.text === 'string' ? redacted.text : s)
  } catch {}
  try {
    s = maskSecrets(s)
  } catch {}
  return s
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._~+/=-]{12,})\b/gi, '[redacted]')
    .replace(/(?:\/Users\/|\/home\/|\/private\/var\/|[A-Za-z]:\\Users\\)[^\s"'<>|]+/g, '[local-path]')
    .toWellFormed()
    .slice(0, 300)
}

function sanitizeForwardedErrorReply(reply) {
  if (!reply || typeof reply !== 'object') return reply
  if (reply.error && typeof reply.error === 'object' && typeof reply.error.message === 'string') {
    return {
      ...reply,
      error: { ...reply.error, message: sanitizeBridgeErrorText(reply.error.message) },
    }
  }
  return reply
}

async function readBoundedText(response, maxBytes, signal = null) {
  const cap = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : MAX_RESPONSE_BYTES
  const body = response?.body
  if (typeof body?.getReader !== 'function') {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > cap) {
      throw new Error(`EG-Desk card MCP response exceeded maximum size (${cap} bytes)`)
    }
    return text
  }
  const reader = body.getReader()
  let cancelled = false
  let complete = false
  const cancel = () => {
    if (cancelled) return
    cancelled = true
    try { void reader.cancel().catch(() => {}) } catch {}
  }
  const chunks = []
  let size = 0
  signal?.addEventListener?.('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted?.()
    for (;;) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted?.()
      if (done) { complete = true; break }
      if (!(value instanceof Uint8Array)) continue
      size += value.byteLength
      if (size > cap) {
        throw new Error(`EG-Desk card MCP response exceeded maximum size (${cap} bytes)`)
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } finally {
    signal?.removeEventListener?.('abort', cancel)
    if (!complete) cancel()
    reader.releaseLock()
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

const isBrokenPipeError = error => {
  const code = error?.code
  return code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED' || code === 'ERR_STREAM_WRITE_AFTER_END'
}

export function isLoopbackMcpUrl(raw) {
  if (typeof raw !== 'string' || !raw) return false
  try {
    const parsed = new URL(raw)
    return (
      parsed.protocol === 'http:' &&
      parsed.hostname === '127.0.0.1' &&
      parsed.pathname === '/mcp' &&
      Boolean(parsed.port) &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash
    )
  } catch {
    return false
  }
}

export function createHttpMcpForwarder({
  url,
  nonce,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  maxResponseBytes = MAX_RESPONSE_BYTES,
  signal = null,
} = {}) {
  if (!isLoopbackMcpUrl(url) || typeof nonce !== 'string' || !nonce) {
    throw new TypeError('createHttpMcpForwarder requires loopback url and nonce')
  }
  const effectiveTimeoutMs = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_FETCH_TIMEOUT_MS
  const effectiveMaxBytes = Number.isSafeInteger(maxResponseBytes) && maxResponseBytes > 0 ? maxResponseBytes : MAX_RESPONSE_BYTES
  return async function forward(message, { signal: callSignal = null } = {}) {
    const signals = [AbortSignal.timeout(effectiveTimeoutMs)]
    if (signal) signals.push(signal)
    if (callSignal && callSignal !== signal) signals.push(callSignal)
    const combinedSignal = signals.length === 1 ? signals[0] : AbortSignal.any(signals)
    const response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        [HEADER_NAME]: nonce,
      },
      body: JSON.stringify(message),
      signal: combinedSignal,
    })
    if (response.status === 202) {
      await response.body?.cancel?.().catch(() => {})
      return null
    }
    const text = await readBoundedText(response, effectiveMaxBytes, combinedSignal)
    if (!response.ok) {
      try {
        const parsed = JSON.parse(text)
        if (parsed && parsed.jsonrpc === '2.0') return sanitizeForwardedErrorReply(parsed)
      } catch {}
      throw new Error(`EG-Desk card MCP server returned HTTP ${response.status}`)
    }
    const trimmed = text.trim()
    return trimmed ? sanitizeForwardedErrorReply(JSON.parse(trimmed)) : null
  }
}

/**
 * Attaches a newline-delimited JSON-RPC 2.0 MCP stdio bridge to arbitrary
 * readable/writable streams (also used directly in stub tests without spawn).
 * Caps pre-newline buffered bytes at `maxLineBytes` to prevent OOM on
 * newline-free oversized inputs.
 */
export function attachStdioMcpBridge({
  input,
  output,
  forward,
  maxLineBytes = MAX_LINE_BYTES,
  abortOnEof = false,
  onOutputError = null,
} = {}) {
  if (!input || !output || typeof forward !== 'function') {
    throw new TypeError('attachStdioMcpBridge requires input, output, and forward')
  }
  const byteCap = Number.isSafeInteger(maxLineBytes) && maxLineBytes > 0 ? maxLineBytes : MAX_LINE_BYTES
  const abortController = new AbortController()
  let chain = Promise.resolve()
  let chunks = []
  let lineBytes = 0
  let pendingCr = false
  let discardingOversize = false
  let wroteToOutput = false
  let closed = false

  const writeLine = obj => {
    if (closed || obj === null || obj === undefined) return
    if (!output.writableEnded && !output.destroyed) {
      try {
        wroteToOutput = true
        output.write(`${JSON.stringify(obj)}\n`)
      } catch {
        // Broken pipe handled via output error listener.
      }
    }
  }

  let pendingCount = 0
  let pausedForBackpressure = false
  const BACKPRESSURE_HIGH = 64
  const BACKPRESSURE_LOW = 32
  const trackEnter = () => {
    pendingCount++
    if (!pausedForBackpressure && pendingCount >= BACKPRESSURE_HIGH) {
      pausedForBackpressure = true
      try { input.pause?.() } catch {}
    }
  }
  const trackExit = () => {
    if (pendingCount > 0) pendingCount--
    if (pausedForBackpressure && !closed && pendingCount <= BACKPRESSURE_LOW) {
      pausedForBackpressure = false
      try { input.resume?.() } catch {}
    }
  }

  const enqueueOversizeError = () => {
    trackEnter()
    chain = chain.then(() => {
      try {
        if (closed || abortController.signal.aborted) return
        writeLine({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Message exceeds maximum size' } })
      } finally {
        trackExit()
      }
    })
  }

  const enqueueLine = (rawLine, rawByteLength = Buffer.byteLength(rawLine, 'utf8')) => {
    const line = rawLine.trim()
    if (!line) return
    trackEnter()
    chain = chain.then(async () => {
      try {
        if (closed || abortController.signal.aborted) return
        if (rawByteLength > byteCap) {
          writeLine({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Message exceeds maximum size' } })
          return
        }
        let message
        try { message = JSON.parse(line) } catch {
          writeLine({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
          return
        }
        const cleaned = sanitizeIncomingJson(message)
        if (!cleaned.ok) {
          writeLine({
            jsonrpc: '2.0',
            id: safeJsonRpcId(message?.id),
            error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request: nesting depth limit exceeded' },
          })
          return
        }
        const safeMessage = cleaned.value
        try {
          const reply = await forward(safeMessage, { signal: abortController.signal })
          if (reply !== null && reply !== undefined) writeLine(reply)
        } catch (error) {
          if (closed || abortController.signal.aborted) return
          if (safeMessage && typeof safeMessage === 'object' && Object.hasOwn(safeMessage, 'id') && safeMessage.id !== undefined) {
            writeLine({
              jsonrpc: '2.0',
              id: safeJsonRpcId(safeMessage.id),
              error: { code: -32603, message: sanitizeBridgeErrorText(extractErrorText(error)) },
            })
          }
        }
      } finally {
        trackExit()
      }
    })
  }

  const enqueueParseError = () => {
    trackEnter()
    chain = chain.then(() => {
      try {
        if (closed || abortController.signal.aborted) return
        writeLine({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      } finally {
        trackExit()
      }
    })
  }

  const flushBufferedLine = () => {
    if (lineBytes === 0 && chunks.length === 0) return
    const combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, lineBytes)
    chunks = []
    lineBytes = 0
    const trimmedCr = combined.length > 0 && combined[combined.length - 1] === 0x0d
      ? combined.subarray(0, combined.length - 1)
      : combined
    let decoded
    try {
      decoded = UTF8_STRICT.decode(trimmedCr)
    } catch {
      enqueueParseError()
      return
    }
    enqueueLine(decoded, trimmedCr.length)
  }

  const appendSegment = (segment, terminated) => {
    if (discardingOversize) {
      if (terminated) discardingOversize = false
      return
    }
    if (pendingCr) {
      pendingCr = false
      if (segment.length > 0) {
        if (lineBytes + 1 > byteCap) {
          chunks = []
          lineBytes = 0
          discardingOversize = !terminated
          enqueueOversizeError()
          return
        }
        chunks.push(CR_BYTE)
        lineBytes += 1
      } else if (!terminated) {
        pendingCr = true
        return
      }
    }
    let effective = segment
    if (terminated) {
      if (effective.length > 0 && effective[effective.length - 1] === 0x0d) {
        effective = effective.subarray(0, effective.length - 1)
      }
    } else if (effective.length > 0 && effective[effective.length - 1] === 0x0d) {
      effective = effective.subarray(0, effective.length - 1)
      pendingCr = true
    }
    if (lineBytes + effective.length > byteCap) {
      chunks = []
      lineBytes = 0
      pendingCr = false
      discardingOversize = !terminated
      enqueueOversizeError()
      return
    }
    if (effective.length > 0) {
      chunks.push(effective)
      lineBytes += effective.length
    }
    if (terminated) flushBufferedLine()
  }

  const onData = chunk => {
    if (closed) return
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
    let start = 0
    while (start < buf.length) {
      const nl = buf.indexOf(0x0a, start)
      if (nl === -1) {
        appendSegment(buf.subarray(start), false)
        break
      }
      appendSegment(buf.subarray(start, nl), true)
      start = nl + 1
    }
  }

  const onEnd = () => {
    if (closed) return
    pendingCr = false
    if (!discardingOversize && lineBytes > 0) flushBufferedLine()
    chunks = []
    lineBytes = 0
    discardingOversize = false
    if (abortOnEof && !abortController.signal.aborted) {
      abortController.abort(new Error('stdin closed'))
    }
  }

  const releaseInputHandle = () => {
    try { input.pause?.() } catch {}
    try { input.unref?.() } catch {}
  }

  const onInputError = () => {
    if (!abortController.signal.aborted) abortController.abort(new Error('stdin error'))
    close()
    releaseInputHandle()
  }

  const handleOutputError = error => {
    if (!abortController.signal.aborted) abortController.abort(error || new Error('stdout error'))
    close()
    releaseInputHandle()
    if (typeof onOutputError === 'function') {
      try { onOutputError(error) } catch {}
    }
  }

  const close = () => {
    if (closed) return
    closed = true
    chunks = []
    lineBytes = 0
    pendingCr = false
    discardingOversize = false
    if (!abortController.signal.aborted) abortController.abort(new Error('bridge closed'))
    input.off?.('data', onData)
    input.off?.('end', onEnd)
    input.off?.('error', onInputError)
    output.off?.('error', handleOutputError)
    if (wroteToOutput && typeof output.on === 'function' && (!output.listenerCount || output.listenerCount('error') === 0)) {
      const absorbLatePipeError = error => {
        if (isBrokenPipeError(error)) return
        output.off?.('error', absorbLatePipeError)
        if (!output.listenerCount || output.listenerCount('error') === 0) throw error
      }
      output.on('error', absorbLatePipeError)
      output.once?.('close', () => output.off?.('error', absorbLatePipeError))
    }
  }

  input.on('data', onData)
  input.on('end', onEnd)
  input.on('error', onInputError)
  output.on('error', handleOutputError)

  return {
    close,
    abort(reason) {
      if (!abortController.signal.aborted) abortController.abort(reason || new Error('aborted'))
    },
    drained: () => chain,
    bufferedBytes: () => lineBytes,
  }
}

async function runCli() {
  const url = process.env.EGDESK_CARD_MCP_URL || ''
  const nonce = process.env.EGDESK_CARD_MCP_NONCE || ''
  if (!isLoopbackMcpUrl(url) || !nonce) {
    process.stderr.write('EG-Desk card MCP stdio bridge requires loopback EGDESK_CARD_MCP_URL and EGDESK_CARD_MCP_NONCE\n')
    process.exitCode = 2 // round 20261215 EXITFIX: no forced exit while the ESM entry is still evaluating (Node 24.22.1); nothing else is open yet
    return
  }
  const eofController = new AbortController()
  const forward = createHttpMcpForwarder({
    url,
    nonce,
    timeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
    signal: eofController.signal,
  })
  let exiting = false
  const exitCleanly = () => {
    if (exiting) return
    exiting = true
    if (!eofController.signal.aborted) eofController.abort(new Error('stdio closed'))
    bridge.close()
    if (gracefulExitOn()) { void bridge.drained().finally(() => endStdioProcessGracefully({ code: 0, label: 'antigravity-card-mcp-stdio' })); return } // EGDESK_GRACEFUL_EXIT=on only; off = the line below, as before
    void bridge.drained().finally(() => process.exit(0))
  }
  const bridge = attachStdioMcpBridge({
    input: process.stdin,
    output: process.stdout,
    forward,
    abortOnEof: true,
    onOutputError: exitCleanly,
  })
  process.stdin.once('end', exitCleanly)
  process.stdin.once('close', exitCleanly)
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null
if (invokedPath && import.meta.url === invokedPath) {
  void runCli()
}
