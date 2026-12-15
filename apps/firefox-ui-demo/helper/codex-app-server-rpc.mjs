// Transport-independent JSON-RPC. Importing this module never starts Codex.
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'

const GOOGLE_SECRET_RE = /\b(?:AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z._-]{10,})\b|(?<![A-Za-z0-9_/-])1\/\/[0-9A-Za-z_-]{20,}/g
const redactRpcErrorText = text => publicText(String(text ?? '').replace(GOOGLE_SECRET_RE, '[REDACTED]'), 2000) || 'Codex request failed'

const DEFAULT_RPC_TIMEOUT_MS = 30000
const MAX_RPC_TIMEOUT_MS = 2_147_483_647

export class AppServerRpc {
  constructor({ send, onNotification = () => {}, onRequest = () => {}, timeoutMs = DEFAULT_RPC_TIMEOUT_MS, experimentalApi = false }) {
    this.send = send
    this.onNotification = onNotification
    this.onRequest = onRequest
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, MAX_RPC_TIMEOUT_MS) : DEFAULT_RPC_TIMEOUT_MS
    this.experimentalApi = experimentalApi
    this.pending = new Map()
    this.nextId = 1
    this.ready = false
    this.closed = false
  }

  async initialize() {
    // InitializeResponse { userAgent, codexHome, platformFamily, platformOs }: only the user agent is kept (it carries the build version);
    // the codexHome path is not kept.
    const result = await this.request('initialize', {
      clientInfo: { name: 'egdesk-firefox-bridge', version: '0.2.0' },
      capabilities: { experimentalApi: this.experimentalApi },
    }, true)
    if (this.closed) throw new Error('Codex app-server disconnected')
    this.serverInfo = Object.freeze({ userAgent: typeof result?.userAgent === 'string' ? result.userAgent.slice(0, 300) : null })
    this.send(JSON.stringify({ method: 'initialized', params: {} }))
    this.ready = true
  }

  request(method, params, initializing = false) {
    if (this.closed || (!this.ready && !initializing)) {
      return Promise.reject(new Error('Codex app-server is not connected'))
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Object.assign(new Error(`${method} timed out`), { code: 'RPC_TIMEOUT' }))
      }, this.timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
      try { this.send(JSON.stringify({ id, method, params })) } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  respond(id, result, error) {
    if (this.closed || !this.ready) throw new Error('Codex app-server is not connected')
    this.send(JSON.stringify(error != null ? { id, error } : { id, result: result === undefined ? null : result }))
  }

  receive(raw) {
    if (this.closed) return
    let message
    try { message = JSON.parse(String(raw)) } catch { return }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return
    // Server requests also carry an id; never consume them as client responses.
    if (typeof message.method === 'string') {
      if (Object.hasOwn(message, 'id') && message.id !== null && message.id !== undefined) this.onRequest(message)
      else this.onNotification(message)
      return
    }
    if (!Object.hasOwn(message, 'id')) return
    const pending = this.pending.get(message.id)
    if (!pending) return
    const hasResult = Object.hasOwn(message, 'result')
    const hasError = Object.hasOwn(message, 'error')
    if (!hasResult && !hasError) return
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    if (hasError && (message.error != null || !hasResult)) {
      const rawMessage = typeof message.error?.message === 'string' && extractErrorText(message.error.message)
        ? message.error.message
        : (extractErrorText(message.error) || 'Codex request failed')
      pending.reject(Object.assign(new Error(redactRpcErrorText(rawMessage)), { code: message.error?.code }))
    } else pending.resolve(message.result)
  }

  close(error = new Error('Codex app-server disconnected')) {
    this.closed = true
    this.ready = false
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer)
      reject(error)
    }
    this.pending.clear()
  }
}
