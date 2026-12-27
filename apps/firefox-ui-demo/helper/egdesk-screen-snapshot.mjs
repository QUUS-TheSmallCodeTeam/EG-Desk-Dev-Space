import { guardBridgeRequest } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import {
  collectRefAliases,
  isAuthOpaqueOrInvalidHost,
  isAuthOpaqueOrInvalidUrl,
  isNonBrowserCardKind,
  normalizeRefIdCanonical,
  normalizeTokenText,
} from './egdesk-auth-opaque.mjs'
import { isPrivateFlag } from './antigravity-card-mcp-server.mjs'
import { VPC_FORBIDDEN_SCOPES } from './egdesk-vpc-session.mjs'

export { isAuthOpaqueOrInvalidUrl }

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
const normId = (value, max = SCREEN_SNAPSHOT_LIMITS.id) => {
  const cleaned = normalizeRefIdCanonical(value, Infinity)
  return cleaned ? publicText(cleaned, Infinity).slice(0, max) : ''
}
export const normalizeCanvasRefId = normId // 임시 이름 (hunt-bridge): 스냅샷·브리지 공용 참조 ID 정규화

const MAX_CANVAS_PRIVACY_DEPTH = 8
const CANVAS_PRIVACY_URL_KEYS = Object.freeze([
  'url',
  'uri',
  'href',
  'lastObservedUrl',
  'pageUrl',
  'afterUrl',
  'targetUrl',
  'finalUrl',
  'redirectUri',
  'redirect_uri',
  'referrer',
])
const BROWSER_ONLY_CONTAINER_KEYS = new Set(['browseridentity', 'browsertoolidentity', 'auth', 'account', 'session'])
const CANVAS_PRIVACY_HOST_KEYS = Object.freeze(['host', 'hostname', 'domain'])
const CANVAS_PRIVACY_BOOL_KEYS = Object.freeze([
  'sensitive',
  'opaque',
  'authOpaque',
  'privateDm',
  'isOwnerPrivateDm',
  'ownerPrivateDm',
  'userExcluded',
  'authRole',
])
const CANVAS_PRIVACY_SCOPE_KEYS = Object.freeze(['scope', 'kind', 'type', 'visibility'])
const privacyKey = key => normalizeTokenText(key).replace(/[-_]/g, '')
const NORMALIZED_FORBIDDEN_SCOPES = new Set(VPC_FORBIDDEN_SCOPES.map(privacyKey).filter(Boolean))

const strictUrls = new Set(CANVAS_PRIVACY_URL_KEYS.map(privacyKey))
const flagKeys = new Set([...CANVAS_PRIVACY_BOOL_KEYS, 'usePrivateBrowsing'].map(privacyKey))

export const isPrivateOrOpaqueCanvasEntry = w => {
  if (!w || typeof w !== 'object' || Array.isArray(w)) return true
  const seen = new WeakSet()
  let remaining = 4096
  const inspect = (obj, depth, parentLocal, textList = false) => {
    if (depth > MAX_CANVAS_PRIVACY_DEPTH) return true
    // 이미 방문 중인 객체의 내용은 상위 호출이 검사한다. 순환 출력은 별칭 수집 단계가 거부한다.
    if (seen.has(obj)) return false
    seen.add(obj)
    try {
      if (isPrivateFlag(obj)) return true
      const local = parentLocal && (!obj.kind || isNonBrowserCardKind(obj.kind)) && (!obj.type || isNonBrowserCardKind(obj.type))
      for (const key of Object.getOwnPropertyNames(obj)) {
        if (key === 'length' && Array.isArray(obj)) continue
        if (--remaining < 0) return true
        const name = privacyKey(key)
        const value = obj[key]
        if (name === 'privatebrowsing' && isPrivateFlag({ privateBrowsing: value })) return true
        if (name === 'privatebrowsingid' && isPrivateFlag({ privateBrowsingId: value })) return true
        if (value == null) continue
        const token = typeof value === 'string' || value instanceof String ? normalizeTokenText(String(value)) : ''
        if (flagKeys.has(name) && (value === true || value === 1 || token === 'true' || token === '1' || (typeof value === 'object' && !(value instanceof String)))) return true
        if ((name === 'role' || name === 'codexrole') && token === 'auth') return true
        if (CANVAS_PRIVACY_SCOPE_KEYS.includes(name) && NORMALIZED_FORBIDDEN_SCOPES.has(privacyKey(token))) return true
        const text = textList || /^(?:title|summary|label|name|description|text|body|visibletext|caption|message|subject|subtitle|content|comment|tooltip)$/.test(name) || name.endsWith('id')
        const childLocal = local && !BROWSER_ONLY_CONTAINER_KEYS.has(name)
        if (CANVAS_PRIVACY_HOST_KEYS.includes(name)) {
          if (isAuthOpaqueOrInvalidHost(value)) return true
        } else if (strictUrls.has(name)) {
          if (isAuthOpaqueOrInvalidUrl(value, 0, { local: childLocal && (name === 'url' || name === 'uri') })) return true
        } else if (typeof value === 'string' || value instanceof String || value instanceof URL) {
          if (isAuthOpaqueOrInvalidUrl(value, 0, { metadata: text ? 'text' : true, local: childLocal })) return true
        } else if (typeof value === 'object') {
          if (inspect(value, depth + 1, childLocal, text && Array.isArray(value))) return true
        }
      }
      return false
    } finally { seen.delete(obj) }
  }
  try { return inspect(w, 0, Boolean(w.kind || w.type)) } catch { return true }
}
const isSensitiveWindow = isPrivateOrOpaqueCanvasEntry
const outputRefs = new WeakMap()
const SNAPSHOT_DROPPED_META = new WeakMap() // 임시 이름 (hunt-bridge): 공개 JSON 에 싣지 않고 내부 교차 출처 가림에만 사용

const entryAliasInfo = (entry, maxLength = SCREEN_SNAPSHOT_LIMITS.id, onIncomplete) =>
  entry && typeof entry === 'object' ? collectRefAliases(entry, { maxLength, norm: normId, onIncomplete }) : { ids: [], overflow: true }

// 임시 이름 (hunt-bridge): 이행적 별칭(c-dup -> c-alias -> c-alias-2, 객체 cardId 포함)까지 고정점으로 수집한다.
export function collectTransitiveDroppedCanvasIds(entries, {
  isDroppedEntry = isPrivateOrOpaqueCanvasEntry,
  seedDroppedIds = null,
  maxLength = SCREEN_SNAPSHOT_LIMITS.id,
} = {}) {
  const dropped = new Set()
  if (seedDroppedIds) {
    for (const seed of seedDroppedIds) {
      if (seed === null) { dropped.add(null); continue }
      const res = collectRefAliases(seed, { maxLength, norm: normId })
      for (const id of res.ids) dropped.add(id)
    }
  }
  const listEntries = Array.isArray(entries) ? entries : []
  const meta = listEntries.map(entry => {
    // null은 문자열 ID와 충돌하지 않는 내부 전용 표지다. 검사 미완료 시 같은 출처 묶음 전체를 가린다.
    const incomplete = () => dropped.add(null)
    const info = entryAliasInfo(entry, maxLength, incomplete)
    let members
    try {
      members = collectRefAliases(entry?.cardIds, { maxLength, norm: normId, onIncomplete: incomplete })
    } catch { incomplete() }
    return { ids: info.ids, members: members?.ids || [], baseDropped: info.overflow || members?.overflow || isDroppedEntry(entry) }
  })
  for (const item of meta) {
    if (item.baseDropped) {
      for (const id of item.ids) dropped.add(id)
    }
  }
  let expanded = true
  while (expanded) {
    expanded = false
    for (const item of meta) {
      if (item.baseDropped || item.ids.length === 0) continue
      // 멤버가 비공개이면 프레임과 이를 가리키는 연결을 가린다. 다른 멤버로 역전파하지 않는다.
      if (item.ids.some(id => dropped.has(id)) || item.members.some(id => dropped.has(id))) {
        for (const id of item.ids) {
          if (!dropped.has(id)) {
            dropped.add(id)
            expanded = true
          }
        }
      }
    }
  }
  return dropped
}

// 임시 이름 (hunt-bridge): 항목의 id/cardId 별칭이 droppedIds 에 포함되거나 오버플로인지 판정한다.
export function entryMatchesDroppedCanvasIds(entry, droppedIds, maxLength = SCREEN_SNAPSHOT_LIMITS.id) {
  if (droppedIds?.has(null)) return true
  if (outputRefs.get(entry)?.some(id => droppedIds?.has(id))) return true
  const info = entryAliasInfo(entry, maxLength)
  if (info.overflow) return true
  if (!droppedIds || droppedIds.size === 0) return false
  return info.ids.some(id => droppedIds.has(id))
}

/** Clamp an untrusted summary to the limits. Returns null when it is not an object. */
export function clampScreenSnapshot(input, limits = SCREEN_SNAPSHOT_LIMITS) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const rect = r => r && typeof r === 'object' && !Array.isArray(r) ? { x: num(r.x), y: num(r.y), width: num(r.width), height: num(r.height) } : null
  const allWindows = Array.isArray(input.windows) ? input.windows : []
  const rawWindows = allWindows.slice(0, limits.windows).filter(w => w && typeof w === 'object')
  const droppedWindowIds = collectTransitiveDroppedCanvasIds(allWindows, { isDroppedEntry: isSensitiveWindow, maxLength: limits.id })
  const keptRawWindows = rawWindows.filter(w => !isSensitiveWindow(w) && !entryMatchesDroppedCanvasIds(w, droppedWindowIds, limits.id))
  // R6-4: 객체 cardId·접두사 cardId 까지 포함한 모든 정규화 별칭 쌍을 보존해 교차 출처 이행적 별칭 차단을 유지한다.
  const windowAliases = []
  for (const w of allWindows) {
    const info = entryAliasInfo(w, limits.id)
    if (info.ids.length >= 2) {
      for (let i = 1; i < info.ids.length; i += 1) {
        windowAliases.push({ id: info.ids[0], cardId: info.ids[i] })
      }
    }
  }
  const windows = keptRawWindows.map(w => ({
    id: str(w.id, limits.id), kind: str(w.kind, 40), title: str(w.title, limits.text), board: str(w.board, limits.text),
    rect: rect(w.rect), z: num(w.z), selected: w.selected === true, focused: w.focused === true,
  }))
  const panels = list(input.panels, limits.panels).map(p => typeof p === 'string' ? p : p?.id).map(p => str(p, limits.id)).filter(Boolean)
  const testids = list(input.testids, limits.testids).map(t => t && typeof t === 'object'
    ? { testid: str(t.testid, limits.id), label: str(t.label, limits.text) } : { testid: str(t, limits.id), label: '' }).filter(t => t.testid)
  // R6-6: str() 절단·객체 소거 이전에 원본 windowId 의 별칭·오버플로를 검사한다.
  // R7 P2-B: 비표준 객체·배열 windowId 는 collectRefAliases 에서 빈 결과로 빠질 수 있으므로 원시 문자열/유한 숫자만 허용한다.
  windows.forEach((out, i) => outputRefs.set(out, entryAliasInfo(keptRawWindows[i], limits.id).ids))
  const controls = list(input.controls, limits.controls).filter(c => {
    if (!c || typeof c !== 'object') return false
    if (!str(c.label, limits.text)) return false
    if (c.windowId != null && typeof c.windowId !== 'string' && !(typeof c.windowId === 'number' && Number.isFinite(c.windowId))) {
      return false
    }
    return !isSensitiveWindow(c) && !entryMatchesDroppedCanvasIds(c, droppedWindowIds, limits.id)
  }).map(c => {
    const out = { label: str(c.label, limits.text), kind: str(c.kind, 20), windowId: str(c.windowId, limits.id), rect: rect(c.rect) }
    outputRefs.set(out, entryAliasInfo(c, limits.id).ids)
    return out
  })
  const snapshot = {
    reason: str(input.reason, 24), capturedAt: isoTime(input.capturedAt),
    viewport: rect({ x: 0, y: 0, width: input.viewport?.width, height: input.viewport?.height }),
    activeBoard: str(input.activeBoard, limits.text), windows, panels, testids, controls,
    truncated: input.truncated === true || (Array.isArray(input.windows) && input.windows.length > limits.windows) ||
      (Array.isArray(input.panels) && input.panels.length > limits.panels) ||
      (Array.isArray(input.testids) && input.testids.length > limits.testids) || (Array.isArray(input.controls) && input.controls.length > limits.controls),
  }
  // R6-5: isSensitiveWindow 뿐 아니라 오버플로·별칭 탈락 창도 hadDroppedWindows=true 로 기록해 폴백 누출을 차단한다.
  SNAPSHOT_DROPPED_META.set(snapshot, {
    ids: droppedWindowIds,
    hadDroppedWindows: keptRawWindows.length < rawWindows.length,
    windowAliases,
  })
  return snapshot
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
      SNAPSHOT_DROPPED_META.set(latest, SNAPSHOT_DROPPED_META.get(clamped) ?? { ids: new Set(), hadDroppedWindows: false, windowAliases: [] })
      const ready = waiters; waiters = []
      for (const resolve of ready) resolve(latest)
      return { ok: true, status: 200 }
    },
    get() { return enabled() === true ? latest : null },
    getDroppedWindowIds() { // 임시 이름 (hunt-bridge)
      if (enabled() !== true || !latest) return new Set()
      return new Set(SNAPSHOT_DROPPED_META.get(latest)?.ids ?? [])
    },
    hadDroppedWindows() { // 임시 이름 (hunt-bridge)
      if (enabled() !== true || !latest) return false
      return SNAPSHOT_DROPPED_META.get(latest)?.hadDroppedWindows === true
    },
    getWindowAliasEntries() { // 임시 이름 (hunt-bridge): 공개 JSON 에 없는 id/cardId 연결 쌍만 내부 교차 차단용으로 반환
      if (enabled() !== true || !latest) return []
      return (SNAPSHOT_DROPPED_META.get(latest)?.windowAliases ?? []).map(pair => ({ ...pair }))
    },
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
