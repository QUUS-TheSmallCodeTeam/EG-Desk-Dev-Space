import { guardBridgeRequest } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import { authOpaqueOn, isAuthOpaqueUrl } from './egdesk-auth-opaque.mjs'

// Round m (L162, flag EGDESK_SCREEN_MAP, default off): the latest summary of what the overlay shows, kept in memory only (no disk).
// The overlay sends it (chat turn start, or when the bridge asks); GET /v1/screen/snapshot reads it. The bridge clamps again, so a
// careless sender cannot grow it. Flag off: both routes answer 404 and nothing is kept.
export const SCREEN_MAP_FLAG = 'EGDESK_SCREEN_MAP'
export const SCREEN_SNAPSHOT_LIMITS = Object.freeze({ windows: 60, panels: 16, testids: 120, controls: 80, text: 120, id: 160, bodyBytes: 96 * 1024 })

export const screenMapEnabled = (env = process.env) => env?.[SCREEN_MAP_FLAG] === 'on'

const str = (value, max) => typeof value === 'string' ? publicText(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim(), Infinity).slice(0, max) : ''
const num = value => Number.isFinite(value) && Math.abs(value) <= 1e7 ? Math.round(value * 10) / 10 : null
// L176: the time the summary was made, as an ISO string (an epoch-ms number is converted; anything else is null).
const isoTime = value => { const t = typeof value === 'string' ? Date.parse(value) : value; return Number.isFinite(t) && Math.abs(t) <= 8.64e15 ? new Date(t).toISOString() : null }
const list = (value, max) => Array.isArray(value) ? value.slice(0, max) : []
const isSensitiveWindow = w => !w || typeof w !== 'object' || w.sensitive === true || w.opaque === true || (authOpaqueOn() && (isAuthOpaqueUrl(w.url) || isAuthOpaqueUrl(w.uri)))

/** Clamp an untrusted summary to the limits. Returns null when it is not an object. */
export function clampScreenSnapshot(input, limits = SCREEN_SNAPSHOT_LIMITS) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const rect = r => r && typeof r === 'object' && !Array.isArray(r) ? { x: num(r.x), y: num(r.y), width: num(r.width), height: num(r.height) } : null
  const rawWindows = list(input.windows, limits.windows).filter(w => w && typeof w === 'object')
  const droppedWindowIds = new Set(rawWindows.filter(isSensitiveWindow).map(w => str(w.id, limits.id)).filter(Boolean))
  const windows = rawWindows.filter(w => !isSensitiveWindow(w)).map(w => ({
    id: str(w.id, limits.id), kind: str(w.kind, 40), title: str(w.title, limits.text), board: str(w.board, limits.text),
    rect: rect(w.rect), z: num(w.z), selected: w.selected === true, focused: w.focused === true,
  }))
  const panels = list(input.panels, limits.panels).map(p => typeof p === 'string' ? p : p?.id).map(p => str(p, limits.id)).filter(Boolean)
  const testids = list(input.testids, limits.testids).map(t => t && typeof t === 'object'
    ? { testid: str(t.testid, limits.id), label: str(t.label, limits.text) } : { testid: str(t, limits.id), label: '' }).filter(t => t.testid)
  const controls = list(input.controls, limits.controls).filter(c => c && typeof c === 'object').map(c => ({
    label: str(c.label, limits.text), kind: str(c.kind, 20), windowId: str(c.windowId, limits.id), rect: rect(c.rect) })).filter(c => c.label && !droppedWindowIds.has(c.windowId))
  return {
    reason: str(input.reason, 24), capturedAt: isoTime(input.capturedAt),
    viewport: rect({ x: 0, y: 0, width: input.viewport?.width, height: input.viewport?.height }),
    activeBoard: str(input.activeBoard, limits.text), windows, panels, testids, controls,
    truncated: input.truncated === true || (Array.isArray(input.windows) && input.windows.length > limits.windows) ||
      (Array.isArray(input.panels) && input.panels.length > limits.panels) ||
      (Array.isArray(input.testids) && input.testids.length > limits.testids) || (Array.isArray(input.controls) && input.controls.length > limits.controls),
  }
}

const MAX_WAITERS = 64

export function createScreenSnapshotStore({ enabled = screenMapEnabled, now = Date.now, limits = SCREEN_SNAPSHOT_LIMITS } = {}) {
  let latest = null
  let waiters = []
  return {
    enabled: () => enabled() === true,
    put(input) {
      if (enabled() !== true) return { ok: false, status: 404 }
      const clamped = clampScreenSnapshot(input, limits)
      if (!clamped) return { ok: false, status: 400 }
      latest = { ...clamped, receivedAt: now() }
      const ready = waiters; waiters = []
      for (const resolve of ready) resolve(latest)
      return { ok: true, status: 200 }
    },
    get() { return enabled() === true ? latest : null },
    /** Resolve with the next snapshot, or the current one after timeoutMs. */
    next(timeoutMs, setTimer = setTimeout, clearTimer = clearTimeout) {
      if (enabled() !== true) return Promise.resolve(null)
      const delay = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? Math.min(timeoutMs, 30000) : 1500
      if (waiters.length >= MAX_WAITERS) return Promise.resolve(latest)
      return new Promise(resolve => {
        let settled = false
        let timer = null
        const done = value => {
          if (settled) return
          settled = true
          if (timer !== null) clearTimer(timer)
          resolve(enabled() === true ? value : null)
        }
        waiters.push(done)
        timer = setTimer(() => { waiters = waiters.filter(w => w !== done); done(latest) }, delay)
      })
    },
  }
}

/** Route handler: returns true when it answered. send(res, status, body) is the bridge's sendJson. */
export function createScreenSnapshotHttp({ store, send, readBody, broadcast, waitMs = 1500, port = null }) {
  return async function handle(req, res, url) {
    if (url.pathname !== '/v1/screen/snapshot') return false
    if (req?.headers && typeof req.headers === 'object') {
      const effectivePort = Number.isInteger(port) ? port : (Number.isInteger(req?.socket?.localPort) ? req.socket.localPort : undefined)
      if (!guardBridgeRequest(req, effectivePort)) { send(res, 403, { error: 'Untrusted screen snapshot request origin' }); return true }
    }
    if (!store.enabled()) { send(res, 404, { error: 'Not found' }); return true }
    if (req.method === 'POST') {
      let body
      try { body = await readBody(req, { maxBytes: SCREEN_SNAPSHOT_LIMITS.bodyBytes }) } catch (error) {
        const status = Number.isInteger(error?.httpStatus) && error.httpStatus >= 400 && error.httpStatus < 600 ? error.httpStatus : 400
        send(res, status, { error: 'Invalid screen snapshot' }); return true
      }
      const out = store.put(body)
      send(res, out.status, out.ok ? { accepted: true } : { error: 'Invalid screen snapshot' })
      return true
    }
    if (req.method === 'GET') {
      let snapshot = store.get()
      if (url.searchParams.get('refresh') === '1') {
        const pending = store.next(waitMs)
        try { broadcast({ type: 'screen.snapshot.request', ts: Date.now() }) } catch {}
        snapshot = await pending
      }
      if (!snapshot) { send(res, 404, { error: 'No screen snapshot yet' }); return true }
      send(res, 200, { snapshot }); return true
    }
    send(res, 405, { error: 'Method not allowed' }); return true
  }
}
