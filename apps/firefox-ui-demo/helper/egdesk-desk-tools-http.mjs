/**
 * egdesk-desk-tools-http.mjs
 *
 * Phase 2 Native Desk Canvas Choreography HTTP + SSE RPC bridge routes:
 *   GET  /v1/desk/inspect
 *   POST /v1/desk/arrange
 *   POST /v1/desk/connect
 *   POST /v1/desk/annotate
 *   POST /v1/desk/choreograph
 *   POST /v1/desk/visual-audit
 *   POST /v1/desk/respond   (Firefox overlay replies to pending SSE RPC waiter)
 *
 * Strictly loopback-guarded (both by codex-bridge-server.mjs and internally via guard),
 * exact-route allowlisted so existing /v1/desk/* persistence routes are never hijacked,
 * bound per SSE surface transportId, and defended with Anti-Text-Dump, No-Decorative-Arrow,
 * Two-Layer Visual Audit, and offline/live PII/path redaction.
 */

import crypto from 'node:crypto'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { runTwoLayerVisualAudit, unjudgedHints } from './egdesk-visual-decision-audit.mjs'
import { VPC_FORBIDDEN_SCOPES, VPC_ID_PATTERN, VPC_MAX_LEASE_BYTES } from './egdesk-vpc-session.mjs'
import { redactLocalPathsInSnippet, redactSensitiveText } from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'
import { readArtboardViewBox } from '../overlay/resources/EGDeskVisualWidgets.sys.mjs'
import { widgetSpecAsMeant } from './egdesk-desk-widget-shapes.mjs'
import { DESK_LOOK_CARD_ID, DESK_LOOK_REPLY_LIMIT, DESK_LOOK_UNAVAILABLE, readDeskLookImage, withInspectObstruction } from './egdesk-project-look.mjs'

let cachedCanvasLayoutModPromise = null
function loadCanvasLayoutModule() {
  if (!cachedCanvasLayoutModPromise) {
    cachedCanvasLayoutModPromise = import('../overlay/resources/EGDeskCanvasLayout.sys.mjs').catch((err) => {
      cachedCanvasLayoutModPromise = null
      throw err
    })
  }
  return cachedCanvasLayoutModPromise
}

export const VISUAL_AUDIT_DECISION_TIMEOUT_MS = Math.max(FOREGROUND_DECISION_TIMEOUT_MS, 6000)
const VPC_FORBIDDEN_SCOPE_SET = new Set(VPC_FORBIDDEN_SCOPES)

const MAX_BODY_BYTES = 128 * 1024
const MAX_VISUAL_AUDIT_BODY_BYTES = 768 * 1024
const MAX_LAYOUT_PHOTO_DATA_URL_BYTES = 512 * 1024
const SAFE_LAYOUT_PHOTO_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i
const DANGEROUS_LAYOUT_PHOTO_SCHEME_RE = /^(?:javascript|vbscript|file|http|https|ftp|blob|chrome|resource|about|view-source|jar|filesystem|data):/i
const BLOCKED_SAFE_ID_NAMES = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_PENDING_RPCS = 32
const DEFAULT_RPC_TIMEOUT_MS = 4000
const DESK_TOOL_ROUTES = new Set([
  '/v1/desk/inspect',
  '/v1/desk/look',
  '/v1/desk/arrange',
  '/v1/desk/connect',
  '/v1/desk/annotate',
  '/v1/desk/choreograph',
  '/v1/desk/visual-audit',
  '/v1/desk/respond',
])
const ALLOWED_WIDGET_TYPES = new Set(['compare', 'chart', 'diagram', 'approval'])
const ALLOWED_ANNOTATE_KINDS = new Set(['widget', 'memo', 'highlight', 'arrow'])
const ALLOWED_CONNECTOR_STATES = new Set(['idle', 'active', 'done', 'blocked'])
const ALLOWED_CONNECTOR_KINDS = new Set(['causal', 'deliverable', 'reference', 'flow'])
// A generated connector can include two 96-character frame IDs plus both prefixes.
const CONNECTOR_ID_LIMIT = 'conn-frame--frame-'.length + 2 * 96
const ALLOWED_CONNECTOR_SIDES = new Set(['left', 'right', 'top', 'bottom'])
const ALLOWED_FRAME_ACTIONS = new Set(['create', 'bind', 'unbind', 'collapse', 'expand', 'remove'])
const ALLOWED_ZOOM_MODES = new Set(['macro', 'meso', 'micro'])
const ALLOWED_PLACEMENT_RELATIONS = new Set(['auto', 'explain-anchor', 'explain-beside', 'compare-with', 'extend-flow', 'annotate-near', 'update-existing', 'standalone'])
const ALLOWED_PREFERRED_SIDES = new Set(['auto', 'right', 'below', 'left', 'above'])
const ALLOWED_ARRANGE_MODES = new Set(['manual', 'storyline'])
const ALLOWED_STORYLINE_TEMPLATES = new Set(['row', 'grid', 'hub-and-spoke', 'compare-pair', 'swimlane', 'hero-grid'])
const ALLOWED_HERO_POSITIONS = new Set(['top', 'left'])

function cleanText(raw, maxLen = 160) {
  if (typeof raw !== 'string') return ''
  const s = raw.replace(/\r/g, '').trim()
  if (!s) return ''
  return s.length <= maxLen ? s : `${s.slice(0, maxLen - 1).trimEnd()}…`
}

function cleanSafeId(raw, maxLen = 64) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const cleaned = trimmed.replace(/[^A-Za-z0-9\uAC00-\uD7A3_.:-]/g, '').slice(0, maxLen)
  if (!cleaned || BLOCKED_SAFE_ID_NAMES.has(cleaned.toLowerCase())) return ''
  return cleaned
}

function stripDangerousKeysDeep(val, depth = 0, maxDepth = 8, seen = new Set(), budget = { nodes: 0, maxNodes: 8192 }) {
  if (depth > maxDepth) return null
  if (val === null || typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return val
  }
  if (typeof val !== 'object') return undefined
  if (seen.has(val) || budget.nodes >= budget.maxNodes) return null
  budget.nodes += 1
  seen.add(val)
  try {
    if (Array.isArray(val)) {
      const cap = Math.min(val.length, 512)
      const out = []
      for (let i = 0; i < cap; i += 1) {
        if (budget.nodes >= budget.maxNodes) break
        out.push(stripDangerousKeysDeep(val[i], depth + 1, maxDepth, seen, budget))
      }
      return out
    }
    if (isPlainObject(val)) {
      const out = {}
      for (const [k, v] of Object.entries(val)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
        if (budget.nodes >= budget.maxNodes) break
        const cleaned = stripDangerousKeysDeep(v, depth + 1, maxDepth, seen, budget)
        if (cleaned !== undefined) out[k] = cleaned
      }
      return out
    }
    return undefined
  } finally {
    seen.delete(val)
  }
}

function redactLiveInspectDeep(val, depth = 0, maxDepth = 12, seen = new Set(), budget = { nodes: 0, maxNodes: 16384 }) {
  if (depth > maxDepth) return null
  if (budget.nodes >= budget.maxNodes) return null
  budget.nodes += 1
  if (typeof val === 'string') return redactLocalPathsAndSecrets(val)
  if (typeof val === 'number' || typeof val === 'boolean' || val === null) return val
  if (typeof val !== 'object') return null
  if (seen.has(val)) return null
  seen.add(val)
  try {
    if (Array.isArray(val)) {
      const cap = Math.min(val.length, 256)
      const out = []
      for (let i = 0; i < cap; i += 1) {
        if (budget.nodes >= budget.maxNodes) break
        out.push(redactLiveInspectDeep(val[i], depth + 1, maxDepth, seen, budget))
      }
      return out
    }
    if (isPlainObject(val)) {
      const out = {}
      for (const [k, v] of Object.entries(val)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
        if (v === undefined) continue
        if (budget.nodes >= budget.maxNodes) break
        out[k] = redactLiveInspectDeep(v, depth + 1, maxDepth, seen, budget)
      }
      return out
    }
    return null
  } finally {
    seen.delete(val)
  }
}

function safeDescribeValue(raw, maxLen = 40) {
  if (typeof raw === 'string') return publicText(raw, maxLen)
  if (raw === null || typeof raw === 'number' || typeof raw === 'boolean' || typeof raw === 'undefined' || typeof raw === 'symbol') {
    return publicText(String(raw), maxLen)
  }
  return typeof raw
}

function canonicalEndpointKey(ep) {
  if (typeof ep === 'string') {
    const lower = ep.toLowerCase()
    const stripped = ep.replace(/^(?:(?:card|frame):)+/i, '')
    const kind = lower.startsWith('card:')
      ? 'card'
      : (lower.startsWith('frame:') || stripped.startsWith('ef-') ? 'frame' : 'card')
    return `${kind}:${stripped || ep}`
  }
  const lowerId = ep.id.toLowerCase()
  const stripped = ep.id.replace(/^(?:(?:card|frame):)+/i, '')
  const explicitKind = ep.kind === 'frame' || ep.kind === 'card' ? ep.kind : null
  const inferredKind = lowerId.startsWith('card:')
    ? 'card'
    : (lowerId.startsWith('frame:') || stripped.startsWith('ef-') ? 'frame' : 'card')
  const kind = explicitKind || inferredKind
  return `${kind}:${stripped || ep.id}`
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function clampInt(raw, min, max) {
  if (typeof raw !== 'number' && typeof raw !== 'string') return null
  if (typeof raw === 'string' && !raw.trim()) return null
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n)) return null
  return Math.max(min, Math.min(max, Math.round(n)))
}

function hasInvalidDeskAxis(raw) {
  if (!isPlainObject(raw)) return false
  return ['x', 'y'].some(key => Object.hasOwn(raw, key)
    && (clampInt(raw[key], -20000, 20000) === null || !Number.isSafeInteger(Math.round(Number(raw[key])))))
}

function normalizeGeometry(raw, { requireXY = false } = {}) {
  if (!isPlainObject(raw)) return null
  const x = clampInt(raw.x, -20000, 20000)
  const y = clampInt(raw.y, -20000, 20000)
  const width = clampInt(raw.width, 120, 2400)
  const height = clampInt(raw.height, 100, 2000)
  if (requireXY && (x === null || y === null)) return null
  if (x === null && y === null && width === null && height === null) return null
  const out = {}
  if (x !== null) out.x = x
  if (y !== null) out.y = y
  if (width !== null) out.width = width
  if (height !== null) out.height = height
  return out
}

function isAntiTextDump(val) {
  if (typeof val !== 'string') return false
  const trimmed = val.trim()
  return trimmed.length > 420 || trimmed.split('\n').filter(l => l.trim()).length > 8
}

function parseEndpointPrefixes(rawId) {
  const m = /^((?:(?:card|frame):)+)/i.exec(rawId)
  if (!m) return { ok: true, prefixKind: null, stripped: rawId }
  const tokens = m[1].toLowerCase().split(':').filter(Boolean)
  const unique = new Set(tokens)
  if (unique.size > 1) return { ok: false, prefixKind: null, stripped: '' }
  const stripped = rawId.slice(m[1].length)
  if (!stripped || BLOCKED_SAFE_ID_NAMES.has(stripped.toLowerCase())) {
    return { ok: false, prefixKind: null, stripped: '' }
  }
  return { ok: true, prefixKind: tokens[0], stripped }
}

function normalizeEndpoint(raw) {
  if (typeof raw === 'string') {
    const id = cleanSafeId(raw, 96)
    if (!id) return null
    const parsed = parseEndpointPrefixes(id)
    if (!parsed.ok) return null
    return parsed.prefixKind ? `${parsed.prefixKind}:${parsed.stripped}` : parsed.stripped
  }
  if (!isPlainObject(raw)) return null
  const rawId = cleanSafeId(raw.id || '', 96)
  if (!rawId) return null
  const rawKind = raw.kind === 'frame' || raw.kind === 'card' ? raw.kind : null
  const rawType = raw.type === 'frame' || raw.type === 'card' ? raw.type : null
  if (rawKind && rawType && rawKind !== rawType) return null
  const explicitKind = rawKind || rawType
  const parsed = parseEndpointPrefixes(rawId)
  if (!parsed.ok) return null
  if (explicitKind && parsed.prefixKind && explicitKind !== parsed.prefixKind) return null
  const kind = explicitKind || parsed.prefixKind || (parsed.stripped.startsWith('ef-') ? 'frame' : 'card')
  const out = { kind, id: parsed.stripped }
  if (ALLOWED_CONNECTOR_SIDES.has(raw.side)) out.side = raw.side
  return out
}

function redactLocalPathsAndSecrets(raw) {
  if (typeof raw !== 'string' || !raw) return ''
  let s = publicText(raw, Infinity)
  try {
    s = redactLocalPathsInSnippet(s)
    const r = redactSensitiveText(s)
    s = typeof r === 'string' ? r : (typeof r?.text === 'string' ? r.text : s)
  } catch {}
  return s
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._~+/=-]{12,})\b/gi, '[redacted]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\b\d{6}-[1-4]\d{6}\b/g, '[id]')
    .replace(/file:\/\/(?:localhost)?\/[^\s"'<>]+/gi, '[local-file]')
    .replace(/(?<![A-Za-z0-9._/])(?:\/Users\/|\/home\/|\/private\/(?:var|tmp)\/|\/tmp\/|\/var\/folders\/|[A-Za-z]:[\\/]Users[\\/])[^\s"'<>|]+/gi, '[local-path]')
}

function sanitizeOfflineValue(val, depth, seen, budget) {
  if (depth > 8 || budget.nodes >= budget.maxNodes) return null
  budget.nodes += 1
  if (typeof val === 'string') return cleanText(redactLocalPathsAndSecrets(val), 160)
  if (typeof val === 'number' || typeof val === 'boolean' || val === null) return val
  if (typeof val !== 'object') return null
  if (seen.has(val)) return null
  seen.add(val)
  try {
    if (Array.isArray(val)) {
      const cap = Math.min(val.length, 48)
      const arr = []
      for (let i = 0; i < cap; i += 1) {
        if (budget.nodes >= budget.maxNodes) break
        arr.push(sanitizeOfflineValue(val[i], depth + 1, seen, budget))
      }
      return arr
    }
    if (isPlainObject(val)) {
      const out = {}
      for (const [k, v] of Object.entries(val)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
        if (budget.nodes >= budget.maxNodes) break
        if (v === undefined) continue
        if (typeof v === 'function' || typeof v === 'symbol') continue
        out[k] = sanitizeOfflineValue(v, depth + 1, seen, budget)
      }
      return out
    }
    return null
  } finally {
    seen.delete(val)
  }
}

function sanitizeOfflineContextDeep(ctx, depth = 0, seen = new Set(), budget = { nodes: 0, maxNodes: 16384 }) {
  if (depth > 8 || !isPlainObject(ctx)) return {}
  if (seen.has(ctx) || budget.nodes >= budget.maxNodes) return {}
  const res = sanitizeOfflineValue(ctx, depth, seen, budget)
  return isPlainObject(res) ? res : {}
}

function isPrivateOrLoopbackIpv4(a, b, c) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && c === 0) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  return false
}

function parseIpv6Groups(raw) {
  const withoutZone = raw.split('%')[0]
  if (!withoutZone) return null
  const halves = withoutZone.split('::')
  if (halves.length > 2) return null
  const expandSide = (side, allowIpv4) => {
    if (!side) return []
    const parts = side.split(':')
    const out = []
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]
      if (part.includes('.')) {
        if (!allowIpv4 || i !== parts.length - 1) return null
        const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(part)
        if (!m) return null
        const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
        if (octets.some(n => n > 255)) return null
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(part)) return null
        out.push(parseInt(part, 16))
      }
    }
    return out
  }
  const left = expandSide(halves[0], halves.length === 1)
  if (!left) return null
  if (halves.length === 1) return left.length === 8 ? left : null
  const right = expandSide(halves[1], true)
  if (!right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array(missing).fill(0), ...right]
}

function isUnsafeBrowserCardHost(hostname) {
  if (typeof hostname !== 'string') return true
  const lower = hostname.trim().toLowerCase()
  if (!lower || lower.includes('..')) return true
  const host = lower.replace(/\.+$/, '')
  if (!host) return true
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (!bare) return true
  if (bare.includes(':')) {
    const groups = parseIpv6Groups(bare)
    if (!groups) return true
    const allZeroPrefix6 = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0
    if (allZeroPrefix6 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) return true
    if ((groups[0] & 0xfe00) === 0xfc00) return true
    if ((groups[0] & 0xffc0) === 0xfe80) return true
    if ((groups[0] & 0xffc0) === 0xfec0) return true
    if ((groups[0] & 0xff00) === 0xff00) return true
    if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true
    if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true
    if (groups[0] === 0x2001 && groups[1] === 0x0002 && groups[2] === 0) return true
    if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0x0001) return true
    const isV4Mapped = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff
    const isV4Translated = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0xffff && groups[5] === 0
    const isNat64 = groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0
    if (isV4Mapped || isV4Translated || allZeroPrefix6 || isNat64) {
      return isPrivateOrLoopbackIpv4((groups[6] >> 8) & 0xff, groups[6] & 0xff, (groups[7] >> 8) & 0xff)
    }
    if (groups[0] === 0x2001 && groups[1] === 0x0000) {
      const hi = groups[6] ^ 0xffff
      const lo = groups[7] ^ 0xffff
      return isPrivateOrLoopbackIpv4((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff)
    }
    if (groups[0] === 0x2002) {
      return isPrivateOrLoopbackIpv4((groups[1] >> 8) & 0xff, groups[1] & 0xff, (groups[2] >> 8) & 0xff)
    }
    return false
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare)
  if (v4) {
    const octets = [Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4])]
    if (octets.some(n => n > 255)) return true
    return isPrivateOrLoopbackIpv4(octets[0], octets[1], octets[2])
  }
  return (
    bare === 'localhost'
    || bare.endsWith('.localhost')
    || bare === 'localdomain'
    || bare.endsWith('.localdomain')
    || bare.endsWith('.local')
    || bare.endsWith('.internal')
    || !bare.includes('.')
  )
}

function isSafeBrowserCardUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u0020\u007f]/.test(trimmed)) return false
  let parsed
  try { parsed = new URL(trimmed) } catch { return false }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  if (parsed.username || parsed.password) return false
  if (isUnsafeBrowserCardHost(parsed.hostname)) return false
  return true
}

const UNSAFE_CARD_URL = {
  ok: false,
  reason: 'unsafe-browser-url',
  error: '안전하지 않은 브라우저 카드 URL은 열 수 없습니다. http나 https로 시작하는 바깥 주소만 열고, 이 컴퓨터나 사설망 안의 주소와 아이디가 든 주소는 열지 않습니다.',
}

const EARLIER_CARD_UNKNOWN = {
  ok: false,
  reason: 'earlier-card-unknown',
  error: '지난 책상에 있던 카드는 desk_inspect의 lastDay.closedSince에 있는 id로 엽니다.',
}

// What a card an Agent opens is about, and on which side of that it goes.
function readOpenCardPlace(raw) {
  const near = (Array.isArray(raw.near) ? raw.near : [raw.near]).slice(0, 8).filter(id => id && cleanSafeId(id, 96) === id)
  const topic = cleanText(raw.topic, 80)
  const geometry = normalizeGeometry(raw.geometry)
  return {
    ...(near.length ? { near } : {}),
    ...(topic ? { topic } : {}),
    ...(raw.side !== 'auto' && ALLOWED_PREFERRED_SIDES.has(raw.side) ? { side: raw.side } : {}),
    ...(geometry ? { geometry } : {}),
  }
}

export function validateDeskArrangePayload(body) {
  if (isPlainObject(body) && Object.hasOwn(body, 'takeBack')) {
    const wanted = Array.isArray(body.takeBack) ? body.takeBack : [body.takeBack]
    if (Object.keys(body).some(key => key !== 'takeBack' && key !== 'undoGroupId') || !wanted.length || wanted.length > 64 ||
        wanted.some(id => !id || cleanSafeId(id, 96) !== id)) {
      return { ok: false, error: '거둘 때는 takeBack만 보내세요. 이 대화에서 놓은 전부면 ["all"], 몇 장만이면 그 카드 id 목록입니다.' }
    }
    return { ok: true, payload: { takeBack: wanted } }
  }
  if (isPlainObject(body) && Object.hasOwn(body, 'undoReceipt')) {
    const { undoReceipt } = body
    if (Object.keys(body).length !== 1 || typeof undoReceipt !== 'string' ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(undoReceipt)) {
      return { ok: false, error: '되돌릴 때는 마지막 변경에 받은 undoReceipt 하나만 보내세요.' }
    }
    return { ok: true, payload: { undoReceipt } }
  }
  if (!isPlainObject(body)) {
    return { ok: false, error: 'arrange 요청 본문 객체가 필요합니다.' }
  }

  // What is left out here never reaches the window, and its reply would still say that all went well.
  const placements = []
  if (Array.isArray(body.placements)) {
    if (body.placements.length > 32) {
      return { ok: false, reason: 'too-many-placements', error: '한 번에 카드를 최대 32장까지 옮길 수 있습니다. 같은 undoGroupId로 나눠 보내세요.' }
    }
    for (const raw of body.placements) {
      if (hasInvalidDeskAxis(raw)) return { ok: false, error: '숫자 좌표(x, y)가 필요합니다.' }
      const cardId = cleanSafeId(raw?.cardId, 96)
      const geom = normalizeGeometry(raw)
      if (!cardId || !geom) {
        return { ok: false, reason: 'invalid-placement', error: 'placements의 각 항목에는 cardId와 옮길 자리(x, y)나 크기(width, height)가 필요합니다.' }
      }
      placements.push({ cardId, ...geom })
    }
  }

  const frames = []
  if (Array.isArray(body.frames)) {
    if (body.frames.length > 16) {
      return { ok: false, reason: 'too-many-frames', error: '한 번에 묶음을 최대 16개까지 다룰 수 있습니다. 같은 undoGroupId로 나눠 보내세요.' }
    }
    for (const raw of body.frames) {
      if (!isPlainObject(raw)) continue
      if (raw.action !== undefined && !ALLOWED_FRAME_ACTIONS.has(raw.action)) {
        return { ok: false, error: `허용되지 않은 frame action입니다: "${safeDescribeValue(raw.action, 40)}"` }
      }
      const action = raw.action === undefined ? 'create' : raw.action
      const item = { action }
      const subjectId = cleanSafeId(raw.subjectId || '', 96)
      const frameId = cleanSafeId(raw.frameId || '', 96)
      const cardId = cleanSafeId(raw.cardId || '', 96)
      if ((action !== 'create' && action !== 'unbind' && !frameId) || ((action === 'bind' || action === 'unbind') && !cardId)) {
        return { ok: false, reason: 'frame-target-required', error: 'bind, collapse, expand, remove에는 frameId가, bind와 unbind에는 cardId가 필요합니다.' }
      }
      if (subjectId) item.subjectId = subjectId
      if (frameId) item.frameId = frameId
      if (cardId) item.cardId = cardId
      if (typeof raw.label === 'string' && raw.label.trim()) item.label = cleanText(raw.label, 80)
      if (typeof raw.layerDescription === 'string' && raw.layerDescription.trim()) {
        const safeDesc = typeof raw.layerDescription.toWellFormed === 'function'
          ? raw.layerDescription.toWellFormed()
          : raw.layerDescription
        const cleanedDesc = cleanText(safeDesc, 280)
        if (cleanedDesc) item.layerDescription = cleanedDesc
      }
      if (Array.isArray(raw.cardIds)) {
        if (raw.cardIds.length > 32) {
          return { ok: false, reason: 'too-many-frame-cards', error: '묶음 하나에 한 번에 카드를 최대 32장까지 넣을 수 있습니다. 나머지는 action: "bind"로 넣으세요.' }
        }
        item.cardIds = raw.cardIds
          .map(cid => cleanSafeId(cid, 96))
          .filter(Boolean)
      }
      frames.push(item)
    }
  }

  if (Array.isArray(body.createCards)) {
    for (const raw of body.createCards.slice(0, 8)) {
      if (isPlainObject(raw) && raw.kind === 'browser') {
        const rawUrl = typeof raw.url === 'string' ? raw.url.trim() : ''
        if (!isSafeBrowserCardUrl(rawUrl)) {
          return UNSAFE_CARD_URL
        }
      }
    }
  }

  const openCards = []
  if (Array.isArray(body.openCards)) {
    if (body.openCards.length > 8) {
      return { ok: false, reason: 'too-many-open-cards', error: '한 번에 카드를 최대 8개까지 열 수 있습니다.' }
    }
    for (const raw of body.openCards) {
      if (!isPlainObject(raw)) continue
      if (raw.kind === 'memo') {
        if (isAntiTextDump(raw.text)) {
          return {
            ok: false,
            reason: 'anti-text-dump',
            error: '긴 문단 텍스트 보고서는 캔버스 메모로 올릴 수 없습니다. 채팅에 3줄 이내로 답하거나 실물 카드·시각 위젯을 사용하세요.',
          }
        }
        openCards.push({ kind: 'memo', text: cleanText(raw.text || '', 420), ...readOpenCardPlace(raw) })
      } else if (raw.kind === 'ontology') {
        const validId = id => typeof id === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}_.:-]{0,159}$/u.test(id) &&
          !['constructor', 'prototype', '__proto__'].includes(id)
        const { subjectId, relatedId } = raw
        if (!validId(subjectId) || (relatedId !== undefined && (!validId(relatedId) || relatedId === subjectId)) ||
            openCards.some(c => c.kind === 'ontology')) {
          return { ok: false, reason: 'invalid-ontology-focus', error: '기억 지도 하나에 개념 ID와 필요하면 다른 이웃 ID를 지정하세요.' }
        }
        openCards.push({ kind: 'ontology', subjectId, ...(relatedId ? { relatedId } : {}), ...readOpenCardPlace(raw) })
      } else if (raw.kind === 'browser') {
        const rawUrl = typeof raw.url === 'string' ? raw.url.trim() : ''
        if (!isSafeBrowserCardUrl(rawUrl)) return UNSAFE_CARD_URL
        openCards.push({ kind: 'browser', url: rawUrl, ...readOpenCardPlace(raw) })
      } else if (raw.kind === 'file') {
        // A file is named as its folder card shows it. No path and no handle comes in from outside.
        const folder = cleanSafeId(raw.folder, 96)
        const name = typeof raw.name === 'string' ? raw.name.trim() : ''
        if (!folder || !name || name.length > 255 || /[\u0000-\u001f\u007f/\\]/.test(name)) {
          return { ok: false, reason: 'invalid-file-card', error: '파일은 책상에 펼쳐진 폴더 카드의 id(folder)와 그 카드에 보이는 파일 이름(name)으로 엽니다. 둘 다 desk_inspect에 있습니다.' }
        }
        openCards.push({ kind: 'file', folder, name, ...readOpenCardPlace(raw) })
      } else if (raw.kind === 'earlier') {
        const id = cleanSafeId(raw.id, 96)
        if (!id || id !== raw.id) return EARLIER_CARD_UNKNOWN
        openCards.push({ kind: 'earlier', id, ...readOpenCardPlace(raw) })
      } else {
        return { ok: false, reason: 'invalid-open-card', error: 'openCards의 kind는 browser(url), memo(text), file(folder, name), earlier(id), ontology(subjectId) 가운데 하나입니다.' }
      }
    }
  }

  if (body.mode !== undefined) {
    if (typeof body.mode !== 'string' || !ALLOWED_ARRANGE_MODES.has(body.mode)) {
      return {
        ok: false,
        reason: 'invalid-arrange-mode',
        error: `허용되지 않은 arrange mode입니다: "${safeDescribeValue(body.mode, 40)}". manual 또는 storyline만 허용됩니다.`,
      }
    }
  }
  const mode = body.mode === 'storyline' ? 'storyline' : 'manual'
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
    return { ok: false, error: 'dryRun은 boolean이어야 합니다.' }
  }
  const hasStorylineFields = body.template !== undefined
    || body.cardIds !== undefined
    || body.anchor !== undefined
    || body.gap !== undefined
    || body.laneMap !== undefined
    || body.heroPosition !== undefined
    || body.columns !== undefined
    || body.dryRun !== undefined
    || body.items !== undefined
  if (mode !== 'storyline' && body.template !== undefined) {
    return {
      ok: false,
      reason: 'storyline-mode-required',
      error: 'storyline template을 사용하려면 mode: "storyline"을 함께 지정하세요.',
    }
  }

  let storylineExtras = null
  if (mode === 'storyline') {
    let template = 'row'
    if (body.template !== undefined) {
      if (typeof body.template !== 'string' || !ALLOWED_STORYLINE_TEMPLATES.has(body.template.trim().toLowerCase())) {
        return {
          ok: false,
          reason: 'invalid-storyline-template',
          error: `허용되지 않은 storyline template입니다: "${safeDescribeValue(body.template, 40)}". row, grid, hub-and-spoke, compare-pair, swimlane, hero-grid 중 하나여야 합니다.`,
        }
      }
      template = body.template.trim().toLowerCase()
    }

    const cardIds = []
    if (body.cardIds !== undefined) {
      if (!Array.isArray(body.cardIds) || body.cardIds.length > 32) {
        return { ok: false, error: 'cardIds는 최대 32개의 문자열 배열이어야 합니다.' }
      }
      for (const rawId of body.cardIds) {
        if (typeof rawId !== 'string' || !rawId.trim() || rawId.trim().length > 96) {
          return { ok: false, error: 'cardIds 항목은 1~96자의 유효한 카드 ID 문자열이어야 합니다.' }
        }
        const cid = cleanSafeId(rawId, 96)
        if (!cid) {
          return { ok: false, error: 'cardIds에 유효하지 않은 카드 ID가 포함되어 있습니다.' }
        }
        if (!cardIds.includes(cid)) cardIds.push(cid)
      }
    }

    let items
    if (body.items !== undefined) {
      if (!Array.isArray(body.items) || body.items.length > 32) {
        return { ok: false, error: 'items는 최대 32개의 카드 사양 배열이어야 합니다.' }
      }
      const cleanItems = []
      for (const rawItem of body.items) {
        if (!isPlainObject(rawItem)) {
          return { ok: false, error: 'items 항목은 객체여야 합니다.' }
        }
        const rawId = rawItem.id ?? rawItem.cardId ?? ''
        const cid = cleanSafeId(rawId, 96)
        if (!cid) {
          return { ok: false, error: 'items 항목에는 유효한 id 또는 cardId가 필요합니다.' }
        }
        const entry = { id: cid }
        if (rawItem.width !== undefined) {
          const w = clampInt(rawItem.width, 120, 2400)
          if (w === null) return { ok: false, error: 'items.width는 숫자여야 합니다.' }
          entry.width = w
        }
        if (rawItem.height !== undefined) {
          const h = clampInt(rawItem.height, 80, 2000)
          if (h === null) return { ok: false, error: 'items.height는 숫자여야 합니다.' }
          entry.height = h
        }
        const rawLane = rawItem.lane ?? rawItem.chapter
        if (typeof rawLane === 'string' && rawLane.trim()) {
          entry.lane = cleanText(rawLane, 64)
        } else if (typeof rawLane === 'number' && Number.isFinite(rawLane)) {
          entry.lane = String(rawLane)
        }
        if (typeof rawItem.chromeless === 'boolean') entry.chromeless = rawItem.chromeless
        if (typeof rawItem.kind === 'string' && rawItem.kind.trim()) entry.kind = cleanSafeId(rawItem.kind, 32) || 'widget'
        cleanItems.push(entry)
      }
      items = cleanItems
    }

    let anchor
    if (body.anchor !== undefined && body.anchor !== null) {
      if (typeof body.anchor === 'string') {
        const cleanAnchorId = cleanSafeId(body.anchor, 96)
        if (!cleanAnchorId) {
          return { ok: false, error: 'anchor 문자열은 유효한 카드 또는 프레임 ID여야 합니다.' }
        }
        anchor = cleanAnchorId
      } else if (isPlainObject(body.anchor)) {
        const ax = clampInt(body.anchor.x, -20000, 20000)
        const ay = clampInt(body.anchor.y, -20000, 20000)
        if (ax === null || ay === null) {
          return { ok: false, error: 'anchor 객체에는 숫자 x, y 좌표가 필요합니다.' }
        }
        anchor = { x: ax, y: ay }
      } else {
        return { ok: false, error: 'anchor는 카드/프레임 ID 문자열 또는 { x, y } 좌표 객체여야 합니다.' }
      }
    }

    let gap
    if (body.gap !== undefined) {
      const parsedGap = clampInt(body.gap, 16, 240)
      if (parsedGap === null) {
        return { ok: false, error: 'gap은 16~240 사이의 숫자여야 합니다.' }
      }
      gap = parsedGap
    }

    let columns
    if (body.columns !== undefined) {
      const parsedCols = clampInt(body.columns, 1, 12)
      if (parsedCols === null) {
        return { ok: false, error: 'columns는 1~12 사이의 정수여야 합니다.' }
      }
      columns = parsedCols
    }

    let heroPosition
    if (body.heroPosition !== undefined) {
      if (typeof body.heroPosition !== 'string' || !ALLOWED_HERO_POSITIONS.has(body.heroPosition)) {
        return { ok: false, error: 'heroPosition은 top 또는 left여야 합니다.' }
      }
      heroPosition = body.heroPosition
    }

    let dryRun = false
    if (body.dryRun !== undefined) {
      if (typeof body.dryRun !== 'boolean') {
        return { ok: false, error: 'dryRun은 boolean이어야 합니다.' }
      }
      dryRun = body.dryRun
    }

    let laneMap
    if (body.laneMap !== undefined) {
      if (!isPlainObject(body.laneMap)) {
        return { ok: false, error: 'laneMap은 { cardId: laneName } 객체여야 합니다.' }
      }
      const entries = Object.entries(body.laneMap)
      if (entries.length > 32) {
        return { ok: false, error: 'laneMap은 최대 32개 항목까지 허용됩니다.' }
      }
      const cleanMap = Object.create(null)
      for (const [rawKey, rawVal] of entries) {
        if (BLOCKED_SAFE_ID_NAMES.has(String(rawKey).toLowerCase())) continue
        const ck = cleanSafeId(rawKey, 96)
        if (!ck) continue
        if (typeof rawVal !== 'string' && !(typeof rawVal === 'number' && Number.isFinite(rawVal))) {
          return { ok: false, error: 'laneMap 값은 문자열 또는 숫자여야 합니다.' }
        }
        const cv = cleanText(String(rawVal), 64)
        if (cv) cleanMap[ck] = cv
      }
      laneMap = cleanMap
    }

    const effectiveCount = cardIds.length + (items ? items.length : 0)
    if (!effectiveCount && !placements.length && !frames.length && !openCards.length) {
      return { ok: false, error: 'storyline 모드에는 cardIds 또는 items가 최소 1개 이상 필요합니다.' }
    }

    storylineExtras = {
      mode: 'storyline',
      template,
      cardIds,
      ...(anchor !== undefined ? { anchor } : {}),
      ...(gap !== undefined ? { gap } : {}),
      ...(columns !== undefined ? { columns } : {}),
      ...(heroPosition !== undefined ? { heroPosition } : {}),
      ...(laneMap !== undefined ? { laneMap } : {}),
      ...(items !== undefined ? { items } : {}),
      ...(dryRun ? { dryRun: true } : {}),
    }
  } else if (!placements.length && !frames.length && !openCards.length) {
    if (hasStorylineFields) {
      return { ok: false, error: 'storyline 배치 필드를 사용하려면 mode: "storyline"을 지정하세요.' }
    }
    return { ok: false, error: 'placements, frames, openCards 중 유효한 항목이 최소 하나 이상 필요합니다.' }
  }
  const undoGroupId = cleanSafeId(body.undoGroupId || '', 64) || `ugrp-${crypto.randomBytes(4).toString('hex')}`
  return {
    ok: true,
    payload: {
      undoGroupId,
      ...(storylineExtras || {}),
      ...(body.dryRun === true ? { dryRun: true } : {}),
      placements,
      frames,
      openCards,
    },
  }
}

export async function buildStorylineDryPlan(payload, { offlineContext = null } = {}) {
  const { planStorylineSequenceLayout } = await loadCanvasLayoutModule()
  const safeCtx = isPlainObject(offlineContext) ? offlineContext : null
  const knownCardById = new Map()
  if (Array.isArray(safeCtx?.cards)) {
    for (const c of safeCtx.cards) {
      if (c && typeof c === 'object' && typeof c.id === 'string' && c.id) {
        knownCardById.set(c.id, c)
      }
    }
  }

  const laneMap = payload?.laneMap && typeof payload.laneMap === 'object' ? payload.laneMap : null
  let planItems = []
  if (Array.isArray(payload?.items) && payload.items.length > 0) {
    planItems = payload.items.map((it) => {
      const known = knownCardById.get(it.id)
      const laneFromMap = laneMap && Object.hasOwn(laneMap, it.id) ? laneMap[it.id] : undefined
      return {
        id: it.id,
        width: it.width ?? known?.geometry?.width ?? known?.rect?.width ?? known?.width ?? 380,
        height: it.height ?? known?.geometry?.height ?? known?.rect?.height ?? known?.height ?? 240,
        ...(it.lane ?? laneFromMap ? { lane: it.lane ?? laneFromMap } : {}),
        ...(typeof it.chromeless === 'boolean' ? { chromeless: it.chromeless } : {}),
        ...(it.kind ? { kind: it.kind } : {}),
      }
    })
  } else if (Array.isArray(payload?.cardIds) && payload.cardIds.length > 0) {
    planItems = payload.cardIds.map((cid) => {
      const known = knownCardById.get(cid)
      const laneFromMap = laneMap && Object.hasOwn(laneMap, cid) ? laneMap[cid] : undefined
      return {
        id: cid,
        width: known?.geometry?.width ?? known?.rect?.width ?? known?.width ?? 380,
        height: known?.geometry?.height ?? known?.rect?.height ?? known?.height ?? 240,
        ...(laneFromMap ? { lane: laneFromMap } : {}),
      }
    })
  }

  if (planItems.length === 0 && payload?.dryRun === true) {
    return {
      ok: false,
      reason: 'no-storyline-items',
      error: 'storyline dryRun에는 cardIds 또는 items가 최소 1개 이상 필요합니다.',
      mode: 'storyline',
      template: payload?.template || 'row',
      undoGroupId: payload?.undoGroupId,
      placements: [],
      bounds: null,
      overlapPx2: 0,
      hudOverlapPx2: 0,
      anchorId: null,
      warnings: [],
    }
  }

  const anchorIsPoint = isPlainObject(payload?.anchor) && Number.isFinite(payload.anchor.x) && Number.isFinite(payload.anchor.y)
  const anchorId = typeof payload?.anchor === 'string' ? payload.anchor : null
  const topoInput = safeCtx
    ? {
        cards: Array.isArray(safeCtx.cards) ? safeCtx.cards : [],
        frames: Array.isArray(safeCtx.frames) ? safeCtx.frames : [],
        viewport: safeCtx.viewport || { width: 1440, height: 900 },
        camera: safeCtx.camera || { pan: { x: 0, y: 0 }, zoom: 1 },
      }
    : {
        cards: [],
        frames: [],
        viewport: { width: 1440, height: 900 },
        camera: { pan: { x: 0, y: 0 }, zoom: 1 },
      }

  const plan = planStorylineSequenceLayout({
    items: planItems,
    pattern: payload?.template || 'row',
    topography: topoInput,
    anchorId,
    gap: payload?.gap ?? 48,
    columns: payload?.columns ?? null,
    laneMap,
    heroPosition: payload?.heroPosition || 'top',
    excludeCardIds: planItems.map(it => it.id),
  })

  let placements = plan.placements
  let bounds = plan.bounds
  let lanes = plan.lanes
  if (anchorIsPoint && placements.length > 0 && bounds) {
    const dx = Math.round(payload.anchor.x - bounds.x)
    const dy = Math.round(payload.anchor.y - bounds.y)
    if (dx !== 0 || dy !== 0) {
      placements = placements.map(p => ({ ...p, x: p.x + dx, y: p.y + dy }))
      bounds = { ...bounds, x: bounds.x + dx, y: bounds.y + dy }
      if (Array.isArray(lanes)) {
        lanes = lanes.map(ln => ({ ...ln, y: ln.y + dy }))
      }
    }
  }

  return {
    ok: plan.ok,
    mode: 'storyline',
    template: plan.pattern,
    undoGroupId: payload?.undoGroupId,
    placements,
    bounds,
    overlapPx2: plan.overlapPx2,
    hudOverlapPx2: plan.hudOverlapPx2,
    anchorId: plan.anchorId,
    ...(lanes ? { lanes } : {}),
    warnings: plan.warnings,
  }
}

export function validateDeskConnectPayload(body) {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'connect 요청 본문 객체가 필요합니다.' }
  }
  if (body.action !== undefined && body.action !== 'add' && body.action !== 'update' && body.action !== 'remove') {
    return { ok: false, error: 'action은 add, update, remove 중 하나여야 합니다.' }
  }
  const action = body.action === 'remove' || body.action === 'update' ? body.action : 'add'
  const undoGroupId = cleanSafeId(body.undoGroupId || '', 64) || `ugrp-${crypto.randomBytes(4).toString('hex')}`
  const id = cleanSafeId(body.id, CONNECTOR_ID_LIMIT)
  if (body.id !== undefined && (!id || id !== body.id.trim())) {
    return { ok: false, error: '커넥터 id를 그대로 확인할 수 없습니다.' }
  }
  if (action === 'remove') {
    if (!id) return { ok: false, error: '삭제할 커넥터 id가 필요합니다.' }
    return { ok: true, payload: { action, id, undoGroupId } }
  }
  if (body.kind !== undefined && !ALLOWED_CONNECTOR_KINDS.has(body.kind)) {
    return { ok: false, error: 'kind는 causal, deliverable, reference, flow 중 하나여야 합니다.' }
  }
  if (action === 'update') {
    if (!id) return { ok: false, error: '수정할 커넥터 id가 필요합니다.' }
    const patch = {}
    if (body.label !== undefined) {
      const rawLabel = typeof body.label === 'string'
        ? body.label
            .replace(/\r/g, '')
            .replace(/[\t\n\f\v\u0085]+/g, ' ')
            .replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u034f\u115f\u1160\u17b4\u17b5\u180e\u2800\u3164\ufe00-\ufe0f\uffa0]|\p{Cf}/gu, '')
            .trim()
        : ''
      if (!rawLabel) return { ok: false, reason: 'decorative-arrow-blocked', error: '커넥터 라벨을 비울 수 없습니다.' }
      if (rawLabel.split(/\s+/).filter(Boolean).length > 6) {
        return { ok: false, reason: 'label-too-verbose', error: '커넥터 라벨은 간결한 1~3단어 전달물 명칭을 사용하세요.' }
      }
      const label = cleanText(rawLabel, 32)
      patch.label = label
    }
    if (body.state !== undefined) {
      if (!ALLOWED_CONNECTOR_STATES.has(body.state)) {
        return { ok: false, error: 'state는 idle, active, done, blocked 중 하나여야 합니다.' }
      }
      patch.state = body.state
    }
    if (body.direction === 'forward' || body.direction === 'bidirectional') {
      patch.direction = body.direction
    }
    if (body.kind !== undefined) patch.kind = body.kind
    if (!Object.keys(patch).length) {
      return { ok: false, error: '수정할 필드(label, state, direction, kind)가 최소 하나 이상 필요합니다.' }
    }
    return { ok: true, payload: { action, id, patch, undoGroupId } }
  }

  // action === 'add'
  const from = normalizeEndpoint(body.from ?? body.fromId)
  const to = normalizeEndpoint(body.to ?? body.toId)
  if (!from || !to) return { ok: false, error: '서로 다른 두 대상(from, to)이 필요합니다.' }
  if (canonicalEndpointKey(from) === canonicalEndpointKey(to)) {
    return { ok: false, error: '서로 다른 두 카드 또는 프레임 ID가 필요합니다.' }
  }
  const rawLabel = typeof body.label === 'string'
    ? body.label
        .replace(/\r/g, '')
        .replace(/[\t\n\f\v\u0085]+/g, ' ')
        .replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u034f\u115f\u1160\u17b4\u17b5\u180e\u2800\u3164\ufe00-\ufe0f\uffa0]|\p{Cf}/gu, '')
        .trim()
    : ''
  if (!rawLabel) {
    return {
      ok: false,
      reason: 'decorative-arrow-blocked',
      error: '의미 없는 빈 화살표는 생성할 수 없습니다. 1~3단어 전달물·인과 라벨(label)을 지정하세요.',
    }
  }
  if (rawLabel.split(/\s+/).filter(Boolean).length > 6) {
    return { ok: false, reason: 'label-too-verbose', error: '커넥터 라벨은 간결한 1~3단어 전달물 명칭을 사용하세요.' }
  }
  const label = cleanText(rawLabel, 32)
  const state = ALLOWED_CONNECTOR_STATES.has(body.state) ? body.state : 'idle'
  const direction = body.direction === 'bidirectional' ? 'bidirectional' : 'forward'
  const kind = body.kind ?? 'causal'
  return {
    ok: true,
    payload: {
      action: 'add',
      id: id || undefined,
      from,
      to,
      label,
      state,
      direction,
      kind,
      undoGroupId,
    },
  }
}

function validatePlacementIntent(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'placementIntent는 객체여야 합니다.' }
  }
  const safeRaw = stripDangerousKeysDeep(raw, 0, 4) || {}
  const intent = {}

  if (safeRaw.anchorIds !== undefined) {
    if (!Array.isArray(safeRaw.anchorIds)) {
      return { ok: false, error: 'placementIntent.anchorIds는 문자열 배열이어야 합니다.' }
    }
    const ids = []
    for (const item of safeRaw.anchorIds.slice(0, 16)) {
      if (typeof item !== 'string') {
        return { ok: false, error: 'placementIntent.anchorIds 항목은 문자열이어야 합니다.' }
      }
      const cleanId = cleanSafeId(item, 96)
      if (cleanId && !ids.includes(cleanId)) ids.push(cleanId)
    }
    intent.anchorIds = ids
  }

  if (safeRaw.relation !== undefined) {
    if (typeof safeRaw.relation !== 'string' || !ALLOWED_PLACEMENT_RELATIONS.has(safeRaw.relation)) {
      return {
        ok: false,
        error: 'placementIntent.relation은 auto, explain-anchor, explain-beside, compare-with, extend-flow, annotate-near, update-existing, standalone 중 하나여야 합니다.',
      }
    }
    intent.relation = safeRaw.relation
  }

  if (safeRaw.topic !== undefined) {
    if (typeof safeRaw.topic !== 'string') {
      return { ok: false, error: 'placementIntent.topic은 문자열이어야 합니다.' }
    }
    const topic = cleanText(safeRaw.topic, 80)
    if (topic) intent.topic = topic
  }

  if (safeRaw.targetTitle !== undefined) {
    if (typeof safeRaw.targetTitle !== 'string') {
      return { ok: false, error: 'placementIntent.targetTitle은 문자열이어야 합니다.' }
    }
    const targetTitle = cleanText(safeRaw.targetTitle, 96)
    if (targetTitle) intent.targetTitle = targetTitle
  }

  if (safeRaw.preferredSide !== undefined) {
    if (typeof safeRaw.preferredSide !== 'string' || !ALLOWED_PREFERRED_SIDES.has(safeRaw.preferredSide)) {
      return {
        ok: false,
        error: 'placementIntent.preferredSide는 auto, right, below, left, above 중 하나여야 합니다.',
      }
    }
    intent.preferredSide = safeRaw.preferredSide
  }

  if (safeRaw.minGap !== undefined) {
    const minGap = clampInt(safeRaw.minGap, 16, 200)
    if (minGap === null) {
      return { ok: false, error: 'placementIntent.minGap는 숫자여야 합니다.' }
    }
    intent.minGap = minGap
  }

  if (safeRaw.updateExistingCandidate !== undefined) {
    if (typeof safeRaw.updateExistingCandidate !== 'string') {
      return { ok: false, error: 'placementIntent.updateExistingCandidate는 문자열이어야 합니다.' }
    }
    const candidate = cleanSafeId(safeRaw.updateExistingCandidate, 96)
    if (candidate) intent.updateExistingCandidate = candidate
  }

  return { ok: true, value: intent }
}

// 아트보드 그림의 틀을 제자리(svg.viewBox)로 옮긴다. 켜져 있는 화면이 앞선 판이면 제자리만 읽어, 다른 자리에 적은 틀은 버려지고 그림이 잘린다.
function placeArtboardFrames(spec) {
  const placed = svg => {
    const viewBox = isPlainObject(svg) ? readArtboardViewBox(svg) : ''
    return viewBox ? { ...svg, viewBox } : svg
  }
  if (isPlainObject(spec.svg)) spec.svg = placed(spec.svg)
  if (Array.isArray(spec.panels)) spec.panels = spec.panels.map(panel => (isPlainObject(panel) && panel.svg ? { ...panel, svg: placed(panel.svg) } : panel))
}

export function validateDeskAnnotatePayload(body) {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'annotate 요청 본문 객체가 필요합니다.' }
  }
  const rawKind = typeof body.kind === 'string' ? body.kind.trim() : ''
  const kind = rawKind.toLowerCase()
  if (!ALLOWED_ANNOTATE_KINDS.has(kind)) {
    const redactedKind = publicText(rawKind, 40)
    const safeKind = redactedKind === rawKind.slice(0, 40) ? kind.slice(0, 40) : redactedKind
    return {
      ok: false,
      error: `허용되지 않은 kind입니다: "${safeKind}". widget, memo, highlight, arrow만 허용됩니다.`,
    }
  }

  // Bridge-level Anti-Text-Dump guard (check both top-level and spec fields independently so empty top-level strings never shadow spec dumps)
  for (const field of ['text', 'body', 'summary', 'verdict', 'headline', 'subtitle']) {
    if (isAntiTextDump(body[field]) || isAntiTextDump(body.spec?.[field])) {
      return {
        ok: false,
        reason: 'anti-text-dump',
        error: '긴 문단 텍스트 보고서는 캔버스에 올릴 수 없습니다. 채팅에 3줄 이내로 답하거나 실물 카드·시각 위젯을 사용하세요.',
      }
    }
  }

  if (hasInvalidDeskAxis(body.geometry)) return { ok: false, error: `${kind} 주석에는 숫자 좌표(x, y)가 필요합니다.` }

  // Optional contextual placement controls (only emitted on payload when provided to preserve backward compatibility).
  const placementExtras = {}
  if (Object.hasOwn(body, 'targetCardId')) {
    const id = cleanSafeId(body.targetCardId, 96)
    if (!['widget', 'memo'].includes(kind) || !id || id !== body.targetCardId ||
        ['id', 'geometry', 'placementIntent', 'autoAvoidOverlap'].some(key => Object.hasOwn(body, key))) {
      return { ok: false, error: '카드 내용만 고칠 때는 kind=widget, targetCardId와 spec을 쓰세요. 메모는 kind=memo, targetCardId와 text입니다. 카드 배치는 desk_arrange로 바꿀 수 있습니다.' }
    }
    placementExtras.targetCardId = id
  }
  if (body.placementIntent !== undefined) {
    const checkedIntent = validatePlacementIntent(body.placementIntent)
    if (!checkedIntent.ok) return checkedIntent
    placementExtras.placementIntent = checkedIntent.value
  }
  if (body.autoAvoidOverlap !== undefined) {
    if (typeof body.autoAvoidOverlap !== 'boolean') {
      return { ok: false, error: 'autoAvoidOverlap은 boolean이어야 합니다.' }
    }
    placementExtras.autoAvoidOverlap = body.autoAvoidOverlap
  }
  if (body.skipAutoAudit !== undefined) {
    if (typeof body.skipAutoAudit !== 'boolean') {
      return { ok: false, error: 'skipAutoAudit은 boolean이어야 합니다.' }
    }
    placementExtras.skipAutoAudit = body.skipAutoAudit
  }
  if (body.autoSelfAudit !== undefined) {
    if (typeof body.autoSelfAudit !== 'boolean') {
      return { ok: false, error: 'autoSelfAudit은 boolean이어야 합니다.' }
    }
    placementExtras.autoSelfAudit = body.autoSelfAudit
  }

  const undoGroupId = cleanSafeId(body.undoGroupId || '', 64) || `ugrp-${crypto.randomBytes(4).toString('hex')}`

  if (kind === 'widget') {
    const hasExplicitSpec = isPlainObject(body.spec)
    const rawSpec = hasExplicitSpec ? body.spec : body
    const spec = stripDangerousKeysDeep(rawSpec, 0, 28) || {}
    if (!hasExplicitSpec) {
      delete spec.targetCardId
      delete spec.placementIntent
      delete spec.autoAvoidOverlap
      delete spec.skipAutoAudit
      delete spec.autoSelfAudit
    }
    const rawWidgetType = (typeof spec.widgetType === 'string' ? spec.widgetType : (typeof spec.type === 'string' ? spec.type : '')).trim()
    const widgetType = rawWidgetType.toLowerCase()
    if (!ALLOWED_WIDGET_TYPES.has(widgetType)) {
      const redactedType = publicText(rawWidgetType, 40)
      const safeType = redactedType === rawWidgetType.slice(0, 40) ? widgetType.slice(0, 40) : redactedType
      return {
        ok: false,
        reason: 'invalid-widget-type',
        error: `공용 시각 위젯 4종(compare, chart, diagram, approval)만 생성할 수 있습니다 (요청: "${safeType}").`,
      }
    }
    placeArtboardFrames(spec)
    const geometry = normalizeGeometry(body.geometry)
    return {
      ok: true,
      payload: {
        kind: 'widget',
        id: cleanSafeId(body.id || '', 64) || undefined,
        spec: widgetSpecAsMeant({ ...spec, widgetType }),
        geometry,
        undoGroupId,
        ...placementExtras,
      },
    }
  }

  if (kind === 'memo') {
    const text = cleanText(body.text || body.body || '', 420)
    if (!text) return { ok: false, error: '메모 본문(text)이 필요합니다.' }
    const geometry = normalizeGeometry(body.geometry)
    return {
      ok: true,
      payload: {
        kind: 'memo',
        id: cleanSafeId(body.id || '', 64) || undefined,
        text,
        geometry,
        undoGroupId,
        ...placementExtras,
      },
    }
  }

  // highlight | arrow
  const g = isPlainObject(body.geometry) ? body.geometry : body
  const x = clampInt(g?.x, -20000, 20000)
  const y = clampInt(g?.y, -20000, 20000)
  const width = clampInt(g?.width ?? 220, 40, 2400)
  const height = clampInt(g?.height ?? 140, 32, 2000)
  if (x === null || y === null) {
    return { ok: false, error: `${kind} 주석에는 숫자 좌표(x, y)가 필요합니다.` }
  }
  return {
    ok: true,
    payload: {
      kind,
      id: cleanSafeId(body.id || '', 64) || undefined,
      label: cleanText(body.label || '', 60),
      geometry: {
        x,
        y,
        width: width ?? 220,
        height: height ?? 140,
      },
      undoGroupId,
      ...placementExtras,
    },
  }
}

export function validateDeskVisualAuditPayload(body) {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'visual-audit 요청 본문 객체가 필요합니다.' }
  }

  let cardId
  if (body.cardId !== undefined && body.cardId !== null) {
    if (typeof body.cardId !== 'string') {
      return { ok: false, error: 'cardId는 문자열이어야 합니다.' }
    }
    if (body.cardId.trim().length > 96) {
      return { ok: false, error: 'cardId 길이는 96자를 초과할 수 없습니다.' }
    }
    const cleanId = cleanSafeId(body.cardId, 96)
    if (!cleanId) {
      return { ok: false, error: '유효한 cardId가 필요합니다.' }
    }
    cardId = cleanId
  }

  let cardIds
  if (body.cardIds !== undefined && body.cardIds !== null) {
    if (!Array.isArray(body.cardIds) || body.cardIds.length > 24) {
      return { ok: false, error: 'cardIds는 최대 24개의 문자열 배열이어야 합니다.' }
    }
    const cleanIds = []
    for (const rawId of body.cardIds) {
      if (typeof rawId !== 'string') {
        return { ok: false, error: 'cardIds 항목은 비어 있지 않은 문자열이어야 합니다.' }
      }
      if (rawId.trim().length > 96) {
        return { ok: false, error: 'cardIds 항목 길이는 96자를 초과할 수 없습니다.' }
      }
      const id = cleanSafeId(rawId, 96)
      if (!id) {
        return { ok: false, error: 'cardIds에 유효하지 않은 카드 ID가 포함되어 있습니다.' }
      }
      if (!cleanIds.includes(id)) cleanIds.push(id)
    }
    cardIds = cleanIds
  }

  if (body.goal !== undefined && body.goal !== null && typeof body.goal !== 'string') {
    return { ok: false, error: 'goal은 문자열이어야 합니다.' }
  }
  const goal = typeof body.goal === 'string' ? cleanText(body.goal, 240) : ''

  const evidenceItems = []
  if (body.evidenceItems !== undefined && body.evidenceItems !== null) {
    if (!Array.isArray(body.evidenceItems)) {
      return { ok: false, error: 'evidenceItems는 문자열 배열이어야 합니다.' }
    }
    for (const rawItem of body.evidenceItems.slice(0, 48)) {
      if (typeof rawItem !== 'string') {
        return { ok: false, error: 'evidenceItems 항목은 문자열이어야 합니다.' }
      }
      const cleanItem = cleanText(rawItem, 240)
      if (cleanItem) evidenceItems.push(cleanItem)
    }
  }

  let topographySummary = null
  if (body.topographySummary !== undefined && body.topographySummary !== null) {
    if (!isPlainObject(body.topographySummary)) {
      return { ok: false, error: 'topographySummary는 객체여야 합니다.' }
    }
    topographySummary = stripDangerousKeysDeep(body.topographySummary, 0, 4) || {}
  }

  let layoutPhotoSummary = null
  if (body.layoutPhotoSummary !== undefined && body.layoutPhotoSummary !== null) {
    if (typeof body.layoutPhotoSummary !== 'string') {
      return { ok: false, error: 'layoutPhotoSummary는 문자열이어야 합니다.' }
    }
    const trimmed = body.layoutPhotoSummary.trim()
    if (trimmed) {
      const schemeProbe = trimmed
        .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
        .trim()
      const hasForbiddenDataUrlCtrl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(trimmed)
      if (schemeProbe.toLowerCase().startsWith('data:')) {
        if (hasForbiddenDataUrlCtrl || !SAFE_LAYOUT_PHOTO_DATA_URL_RE.test(trimmed)) {
          return {
            ok: false,
            reason: 'unsafe-photo-url',
            error: 'layoutPhotoSummary 이미지 데이터 URL은 안전한 PNG/JPEG/WebP/GIF base64여야 합니다.',
          }
        }
        if (Buffer.byteLength(trimmed, 'utf8') > MAX_LAYOUT_PHOTO_DATA_URL_BYTES) {
          return {
            ok: false,
            reason: 'photo-too-large',
            error: 'layoutPhotoSummary 이미지 데이터 URL은 512KB 이하여야 합니다.',
          }
        }
        layoutPhotoSummary = trimmed
      } else if (DANGEROUS_LAYOUT_PHOTO_SCHEME_RE.test(schemeProbe)) {
        return {
          ok: false,
          reason: 'unsafe-photo-url',
          error: 'layoutPhotoSummary에는 외부·로컬·스크립트 URL을 넣을 수 없습니다. 512KB 이하의 PNG/JPEG/WebP/GIF data URL 또는 일반 요약 텍스트만 허용됩니다.',
        }
      } else {
        layoutPhotoSummary = cleanText(trimmed, 2000)
      }
    }
  }

  let runDecisionAudit = true
  if (body.runDecisionAudit !== undefined) {
    if (typeof body.runDecisionAudit !== 'boolean') {
      return { ok: false, error: 'runDecisionAudit은 boolean이어야 합니다.' }
    }
    runDecisionAudit = body.runDecisionAudit
  }

  let strictAlignment
  if (body.strictAlignment !== undefined) {
    if (typeof body.strictAlignment !== 'boolean') {
      return { ok: false, error: 'strictAlignment는 boolean이어야 합니다.' }
    }
    strictAlignment = body.strictAlignment
  }

  let forceDecisionAudit
  if (body.forceDecisionAudit !== undefined) {
    if (typeof body.forceDecisionAudit !== 'boolean') {
      return { ok: false, error: 'forceDecisionAudit은 boolean이어야 합니다.' }
    }
    forceDecisionAudit = body.forceDecisionAudit
  }

  return {
    ok: true,
    payload: {
      ...(cardId ? { cardId } : {}),
      ...(cardIds ? { cardIds } : {}),
      goal,
      evidenceItems,
      ...(topographySummary !== null ? { topographySummary } : {}),
      ...(layoutPhotoSummary !== null ? { layoutPhotoSummary } : {}),
      runDecisionAudit,
      ...(strictAlignment !== undefined ? { strictAlignment } : {}),
      ...(forceDecisionAudit !== undefined ? { forceDecisionAudit } : {}),
    },
  }
}

export function validateDeskChoreographPayload(body) {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'choreograph 요청 본문 객체가 필요합니다.' }
  }
  const rawSteps = Array.isArray(body.steps) ? body.steps : []
  if (!rawSteps.length) {
    return { ok: false, error: '스토리라인 단계(steps)가 최소 1개 이상 필요합니다.' }
  }
  const steps = []
  for (const raw of rawSteps.slice(0, 12)) {
    const targetId = cleanSafeId(raw?.targetId || raw?.id || '', 96)
    if (!targetId) continue
    steps.push({
      targetId,
      targetKind: raw?.targetKind === 'frame' || raw?.targetKind === 'card' ? raw.targetKind : 'auto',
      zoom: ALLOWED_ZOOM_MODES.has(raw?.zoom) ? raw.zoom : 'micro',
      caption: cleanText(raw?.caption || raw?.label || '', 120),
    })
  }
  if (!steps.length) {
    return { ok: false, error: '유효한 targetId를 가진 스토리라인 단계가 없습니다.' }
  }
  return {
    ok: true,
    payload: {
      id: cleanSafeId(body.id || '', 64) || `story-${crypto.randomBytes(4).toString('hex')}`,
      title: cleanText(body.title || '', 72) || '책상 흐름 보기',
      steps,
    },
  }
}

function clampErrorStatus(raw) {
  if (typeof raw !== 'number' && typeof raw !== 'string') return 400
  const n = typeof raw === 'number' ? raw : (raw.trim() ? Number(raw.trim()) : NaN)
  if (Number.isInteger(n) && n >= 400 && n <= 599) return n
  return 400
}

function statusForVpcErrorCode(code) {
  switch (code) {
    case 'VPC_NOT_FOUND':
    case 'PATH_NOT_FOUND':
      return 404
    case 'INVALID_VPC_ID':
    case 'INVALID_LEASE_REVISION':
    case 'INVALID_PATH':
    case 'BOARD_ID_REQUIRED':
      return 400
    case 'PAYLOAD_TOO_LARGE':
      return 413
    case 'VPC_BROKER_UNAVAILABLE':
    case 'BROKER_DEPENDENCY_UNAVAILABLE':
      return 503
    case 'LEASE_REVOKED':
    case 'LEASE_REVOKED_MID_FLIGHT':
    case 'LEASE_EXPIRED':
    case 'LEASE_REVISION_MISMATCH':
    case 'TOOL_NOT_PERMITTED':
    case 'FORBIDDEN_LEASE_SCOPE':
    case 'BOARD_NOT_PERMITTED':
    case 'FORBIDDEN_BOARD_SCOPE':
      return 403
    default:
      return 403
  }
}

function resolveMidFlightLeaseCode(postLease) {
  const code = postLease?.code || 'LEASE_REVOKED'
  if (
    code === 'LEASE_REVOKED'
    || code === 'LEASE_EXPIRED'
    || code === 'LEASE_REVISION_MISMATCH'
    || code === 'VPC_NOT_FOUND'
    || code === 'VPC_ARCHIVED'
  ) {
    return 'LEASE_REVOKED_MID_FLIGHT'
  }
  return code
}

function resolveEffectiveVpcMaxBytes(session) {
  const rawMax = session?.lease?.maxBytes
  const leaseMaxBytes = Number.isSafeInteger(rawMax) && rawMax > 0
    ? rawMax
    : VPC_MAX_LEASE_BYTES
  return Math.min(VPC_MAX_LEASE_BYTES, leaseMaxBytes)
}

// Which Agent asks, and in which conversation: '<program>/<run>' from the MCP server that speaks for it. Kept with the cards it lays.
function readAgent(req) {
  const [, name, run] = /^([A-Za-z0-9 ._-]{1,40})\/([0-9a-z]{4,16})$/.exec(String(req?.headers?.['x-egdesk-agent'] || '')) || []
  return run ? { name, run } : null
}

function parseVpcRequestContext(req) {
  const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {}
  const rawVpcId = headers['x-egdesk-vpc-id']
  const rawRev = headers['x-egdesk-vpc-lease-revision']
  if (rawVpcId === undefined) {
    if (rawRev !== undefined) {
      return {
        present: true,
        ok: false,
        status: 400,
        code: 'INVALID_VPC_ID',
        error: 'X-EGDesk-VPC-Id is required when X-EGDesk-VPC-Lease-Revision is set',
      }
    }
    return { present: false }
  }
  if (Array.isArray(rawVpcId) || typeof rawVpcId !== 'string') {
    return {
      present: true,
      ok: false,
      status: 400,
      code: 'INVALID_VPC_ID',
      error: 'X-EGDesk-VPC-Id header must be a single valid Virtual PC identifier',
    }
  }
  const vpcId = rawVpcId.trim()
  if (!vpcId || !VPC_ID_PATTERN.test(vpcId)) {
    return {
      present: true,
      ok: false,
      status: 400,
      code: 'INVALID_VPC_ID',
      error: !vpcId && rawRev !== undefined
        ? 'X-EGDesk-VPC-Id is required when X-EGDesk-VPC-Lease-Revision is set'
        : 'Invalid X-EGDesk-VPC-Id header format',
    }
  }

  let hasExplicitRevision = false
  let leaseRevision = null
  if (rawRev !== undefined) {
    if (Array.isArray(rawRev) || typeof rawRev !== 'string') {
      return {
        present: true,
        ok: false,
        vpcId,
        status: 400,
        code: 'INVALID_LEASE_REVISION',
        error: 'X-EGDesk-VPC-Lease-Revision header must be a non-negative integer',
      }
    }
    const revTrimmed = rawRev.trim()
    if (revTrimmed !== '') {
      if (!/^\d+$/.test(revTrimmed)) {
        return {
          present: true,
          ok: false,
          vpcId,
          status: 400,
          code: 'INVALID_LEASE_REVISION',
          error: 'X-EGDesk-VPC-Lease-Revision header must be a non-negative integer',
        }
      }
      const parsed = Number(revTrimmed)
      if (!Number.isSafeInteger(parsed) || parsed < 0) {
        return {
          present: true,
          ok: false,
          vpcId,
          status: 400,
          code: 'INVALID_LEASE_REVISION',
          error: 'X-EGDesk-VPC-Lease-Revision header must be a non-negative safe integer',
        }
      }
      hasExplicitRevision = true
      leaseRevision = parsed
    }
  }

  return {
    present: true,
    ok: true,
    vpcId,
    hasExplicitRevision,
    leaseRevision,
  }
}

function extractDeclaredBoardIdsWithMeta(root, { maxDepth = 12, maxNodes = 16384 } = {}) {
  const out = []
  const state = { nodes: 0, truncated: false }
  const seen = new Set()
  const add = (val) => {
    if (typeof val === 'string' && val.trim()) out.push(val.trim())
  }
  const walk = (val, depth) => {
    if (!val || typeof val !== 'object') return
    if (depth > maxDepth || state.nodes >= maxNodes) {
      state.truncated = true
      return
    }
    if (seen.has(val)) return
    state.nodes += 1
    seen.add(val)
    try {
      if (Array.isArray(val)) {
        if (val.length > 256) state.truncated = true
        const cap = Math.min(val.length, 256)
        for (let i = 0; i < cap; i += 1) {
          walk(val[i], depth + 1)
          if (state.truncated) return
        }
        return
      }
      if (!isPlainObject(val)) return
      add(val.boardId)
      add(val.activeBoardId)
      if (Array.isArray(val.boardIds)) {
        const collectBoardIdsList = (arr, listDepth) => {
          if (listDepth > maxDepth || state.nodes >= maxNodes || arr.length > 256) {
            state.truncated = true
            return
          }
          if (seen.has(arr)) return
          state.nodes += 1
          seen.add(arr)
          try {
            for (const entry of arr) {
              if (typeof entry === 'string') add(entry)
              else if (Array.isArray(entry)) {
                collectBoardIdsList(entry, listDepth + 1)
                if (state.truncated) return
              }
            }
          } finally {
            seen.delete(arr)
          }
        }
        collectBoardIdsList(val.boardIds, depth + 1)
      }
      if (isPlainObject(val.board)) {
        add(val.board.id)
        add(val.board.boardId)
      }
      if (Array.isArray(val.boards)) {
        const collectBoardsList = (arr, listDepth) => {
          if (listDepth > maxDepth || state.nodes >= maxNodes || arr.length > 256) {
            state.truncated = true
            return
          }
          if (seen.has(arr)) return
          state.nodes += 1
          seen.add(arr)
          try {
            for (const b of arr) {
              if (isPlainObject(b)) {
                add(b.id)
                add(b.boardId)
              } else if (Array.isArray(b)) {
                collectBoardsList(b, listDepth + 1)
                if (state.truncated) return
              }
            }
          } finally {
            seen.delete(arr)
          }
        }
        collectBoardsList(val.boards, depth + 1)
      }
      for (const [k, v] of Object.entries(val)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
        if (v && typeof v === 'object') {
          walk(v, depth + 1)
          if (state.truncated) return
        }
      }
    } finally {
      seen.delete(val)
    }
  }
  if (isPlainObject(root)) walk(root, 0)
  return { boardIds: [...new Set(out)], truncated: state.truncated }
}

function parseQueryBoardIds(url) {
  const seen = []
  for (const raw of url.searchParams.getAll('boardId')) {
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (trimmed && !seen.includes(trimmed)) seen.push(trimmed)
  }
  return seen
}

export function createDeskToolsHttpHandler({
  enabled = () => true,
  lookProfile = null,
  port = null,
  guard = null,
  send,
  readBody,
  broadcast,
  dispatchEvent = null,
  clientCount = () => 0,
  getOfflineContext = () => ({}),
  rpcTimeoutMs = DEFAULT_RPC_TIMEOUT_MS,
  decisionTimeoutMs = VISUAL_AUDIT_DECISION_TIMEOUT_MS,
  decisionClient = null,
  getDecisionClient = null,
  isDecisionConfigured = null,
  isDecisionModeOff = null,
  vpcBroker = null,
  vpcRegistry = null,
  storylineDryPlanBuilder = null,
  earlierDesk = null, // createEarlierDesk(): what was on the Desk when it was last used before today
} = {}) {
  const runStorylineDryPlan = typeof storylineDryPlanBuilder === 'function' ? storylineDryPlanBuilder : buildStorylineDryPlan
  const pending = new Map()
  const effectiveDecisionTimeoutMs = Number.isFinite(decisionTimeoutMs) && decisionTimeoutMs >= 1
    ? Math.floor(decisionTimeoutMs)
    : VISUAL_AUDIT_DECISION_TIMEOUT_MS
  const resolveVpcBroker = () => (typeof vpcBroker === 'function' ? vpcBroker() : vpcBroker)
  const resolveVpcRegistry = () => (typeof vpcRegistry === 'function' ? vpcRegistry() : vpcRegistry)

  function settleRpc(requestId, response, transportId = null) {
    const waiter = pending.get(requestId)
    if (!waiter) return false
    if (waiter.transportId && transportId !== waiter.transportId) {
      return false
    }
    pending.delete(requestId)
    clearTimeout(waiter.timer)
    waiter.resolve(response)
    return true
  }

  function onClientClose(transportId) {
    if (!transportId) return 0
    let aborted = 0
    for (const [id, waiter] of pending) {
      if (waiter.transportId === transportId) {
        pending.delete(id)
        clearTimeout(waiter.timer)
        waiter.resolve({
          ok: false,
          status: 503,
          code: 'DESK_SURFACE_DISCONNECTED',
          error: 'EG-Desk 캔버스 창 연결이 종료되었습니다.',
        })
        aborted += 1
      }
    }
    return aborted
  }

  function dispatchSurfaceRpc(op, payload) {
    if (pending.size >= MAX_PENDING_RPCS) {
      return Promise.resolve({ ok: false, status: 429, code: 'DESK_RPC_BUSY', error: '진행 중인 캔버스 명령이 너무 많습니다.' })
    }
    const requestId = `dcmd-${crypto.randomUUID()}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!pending.has(requestId)) return
        pending.delete(requestId)
        resolve({ ok: false, status: 504, code: 'DESK_RPC_TIMEOUT', error: 'EG-Desk 캔버스 응답 시간이 초과되었습니다.' })
      }, rpcTimeoutMs)
      timer.unref?.()
      const waiter = { resolve, timer, transportId: null }
      pending.set(requestId, waiter)
      try {
        const event = { type: 'desk.command', requestId, op, payload }
        if (typeof dispatchEvent === 'function') {
          const routed = dispatchEvent(event)
          if (!routed || routed.ok === false) {
            pending.delete(requestId)
            clearTimeout(timer)
            resolve({
              ok: false,
              status: 503,
              code: 'DESK_SURFACE_OFFLINE',
              error: '열려 있는 EG-Desk 캔버스 창이 없어 명령을 실행할 수 없습니다.',
            })
            return
          }
          waiter.transportId = typeof routed.transportId === 'string' && routed.transportId ? routed.transportId : null
        } else {
          broadcast(event)
        }
      } catch (err) {
        pending.delete(requestId)
        clearTimeout(timer)
        resolve({ ok: false, status: 500, code: 'DESK_RPC_BROADCAST_FAILED', error: extractErrorText(err) || 'broadcast failed' })
      }
    })
  }

  function dispose() {
    for (const [id, waiter] of pending) {
      clearTimeout(waiter.timer)
      waiter.resolve({ ok: false, status: 503, code: 'BRIDGE_SHUTDOWN', error: 'Bridge shutting down' })
      pending.delete(id)
    }
  }

  function safeOfflineSnapshot() {
    let raw = {}
    try { raw = getOfflineContext() || {} } catch {}
    return sanitizeOfflineContextDeep(raw)
  }

  function resolveVpcDependencies() {
    const activeBroker = resolveVpcBroker()
    const activeRegistry = resolveVpcRegistry()
    if (
      !activeBroker || typeof activeBroker.executeFeed !== 'function'
      || !activeRegistry || typeof activeRegistry.getSession !== 'function' || typeof activeRegistry.isLeaseActive !== 'function'
    ) {
      return {
        ok: false,
        status: 503,
        code: 'VPC_BROKER_UNAVAILABLE',
        error: 'Virtual PC resource broker is unavailable',
      }
    }
    return { ok: true, activeBroker, activeRegistry }
  }

  function checkVpcBoardAllowed(boardId, allowBoardIdSet) {
    if (!boardId) return { ok: true }
    if (VPC_FORBIDDEN_SCOPE_SET.has(boardId.toLowerCase()) || !allowBoardIdSet.has(boardId)) {
      return {
        ok: false,
        status: 403,
        code: 'BOARD_NOT_PERMITTED',
        error: `Board is outside leased allowBoardIds: ${boardId}`,
      }
    }
    return { ok: true }
  }

  function authorizeVpcDirectRoute(vpcCtx, { requiredTools, queryBoardId = '', queryBoardIds = [] } = {}) {
    if (!vpcCtx.ok) {
      return {
        ok: false,
        status: vpcCtx.status,
        code: vpcCtx.code,
        error: vpcCtx.error,
      }
    }
    const deps = resolveVpcDependencies()
    if (!deps.ok) return deps
    const { activeBroker, activeRegistry } = deps
    const session = activeRegistry.getSession(vpcCtx.vpcId)
    if (!session) {
      return {
        ok: false,
        status: 404,
        code: 'VPC_NOT_FOUND',
        error: `Virtual PC session not found: ${vpcCtx.vpcId}`,
      }
    }
    const effectiveLeaseRevision = vpcCtx.hasExplicitRevision ? vpcCtx.leaseRevision : session.leaseRevision
    const leaseCheck = activeRegistry.isLeaseActive(vpcCtx.vpcId, { expectedRevision: effectiveLeaseRevision })
    if (!leaseCheck.active) {
      return {
        ok: false,
        status: statusForVpcErrorCode(leaseCheck.code),
        code: leaseCheck.code || 'LEASE_REVOKED',
        error: leaseCheck.reason || 'Virtual PC lease is not active',
      }
    }
    const allowTools = Array.isArray(leaseCheck.session?.lease?.allowTools) ? leaseCheck.session.lease.allowTools : []
    const permitted = Array.isArray(requiredTools) && requiredTools.some(tool => allowTools.includes(tool))
    if (!permitted) {
      return {
        ok: false,
        status: 403,
        code: 'TOOL_NOT_PERMITTED',
        error: `Virtual PC lease does not permit ${requiredTools.join(' or ')}`,
      }
    }
    const allowBoardIds = Array.isArray(leaseCheck.session?.lease?.allowBoardIds) ? leaseCheck.session.lease.allowBoardIds : []
    const allowBoardIdSet = new Set(allowBoardIds)
    if (allowBoardIdSet.size === 0) {
      return {
        ok: false,
        status: 403,
        code: 'BOARD_NOT_PERMITTED',
        error: 'Lease permits no board IDs',
      }
    }
    const allQueryBoards = queryBoardIds.length ? queryBoardIds : (queryBoardId ? [queryBoardId] : [])
    for (const qbid of allQueryBoards) {
      const boardRes = checkVpcBoardAllowed(qbid, allowBoardIdSet)
      if (!boardRes.ok) return boardRes
    }
    return {
      ok: true,
      activeBroker,
      activeRegistry,
      session: leaseCheck.session,
      effectiveLeaseRevision,
      allowBoardIdSet,
    }
  }

  function recordExternalVpcReceipt(brokerOrNull, {
    vpcId,
    resourceHost = undefined,
    tool,
    ok,
    code,
    bytesFed = 0,
    redacted = false,
    targetLabel = null,
    boardId = null,
  }, { failClosed = false } = {}) {
    const activeBroker = brokerOrNull || resolveVpcBroker()
    if (!activeBroker || typeof activeBroker.recordExternalAuditReceipt !== 'function') {
      return null
    }
    try {
      return activeBroker.recordExternalAuditReceipt({
        vpcId,
        ...(resourceHost ? { resourceHost } : {}),
        tool,
        ok,
        code,
        bytesFed,
        redacted,
        targetLabel,
        boardId,
      })
    } catch (err) {
      if (failClosed) throw err
      return null
    }
  }

  function verifyVpcBoardScopeForObjects(
    allowBoardIdSet,
    objects = [],
    { checkOfflineActive = false, requirePositive = true } = {},
  ) {
    if (!(allowBoardIdSet instanceof Set) || allowBoardIdSet.size === 0) {
      return {
        ok: false,
        status: 403,
        code: 'BOARD_NOT_PERMITTED',
        error: 'Lease permits no board IDs',
      }
    }
    const resolvedBoardIds = []
    for (const obj of objects) {
      const scanned = extractDeclaredBoardIdsWithMeta(obj)
      if (scanned.truncated) {
        return {
          ok: false,
          status: 403,
          code: 'BOARD_NOT_PERMITTED',
          error: 'Board scope scan exceeded safety bounds; failing closed',
        }
      }
      for (const bid of scanned.boardIds) {
        const resCheck = checkVpcBoardAllowed(bid, allowBoardIdSet)
        if (!resCheck.ok) return resCheck
        resolvedBoardIds.push(bid)
      }
    }
    if (checkOfflineActive) {
      const offline = safeOfflineSnapshot()
      const offlineActiveIds = [
        offline?.board?.id,
        offline?.board?.boardId,
        offline?.boardId,
        offline?.activeBoardId,
      ]
      for (const rawBid of offlineActiveIds) {
        const bid = typeof rawBid === 'string' ? rawBid.trim() : ''
        if (!bid) continue
        const offCheck = checkVpcBoardAllowed(bid, allowBoardIdSet)
        if (!offCheck.ok) return offCheck
        resolvedBoardIds.push(bid)
      }
    }
    if (requirePositive && resolvedBoardIds.length === 0) {
      return {
        ok: false,
        status: 403,
        code: 'BOARD_NOT_PERMITTED',
        error: 'Active board scope could not be positively verified against leased allowBoardIds',
      }
    }
    return { ok: true, resolvedBoardIds: [...new Set(resolvedBoardIds)] }
  }

  async function handle(req, res, url) {
    const route = url.pathname
    // Exact route allowlist FIRST so existing /v1/desk/current, /v1/desk/generations,
    // /v1/desk/restore, /v1/desk/import persistence routes are NEVER hijacked.
    if (!DESK_TOOL_ROUTES.has(route)) return false

    if (typeof guard === 'function' && !guard(req, port)) {
      send(res, 403, { ok: false, error: 'Loopback origin required' })
      return true
    }

    if (!enabled()) {
      send(res, 404, { ok: false, error: 'Desk tools disabled' })
      return true
    }

    const vpcCtx = parseVpcRequestContext(req)

    if (route === '/v1/desk/look') {
      if (req.method !== 'GET') {
        send(res, 405, { ok: false, error: 'Method Not Allowed' })
        return true
      }
      if (!lookProfile || req.headers?.['x-egdesk-project-profile'] !== lookProfile || vpcCtx.present) {
        send(res, 403, { ok: false, code: 'PROJECT_DESK_ONLY', error: DESK_LOOK_UNAVAILABLE })
        return true
      }
      const args = [...url.searchParams]
      if (args.length > 1 || (args.length === 1 && (args[0][0] !== 'cardId' || !DESK_LOOK_CARD_ID.test(args[0][1])))) {
        send(res, 400, { ok: false, code: 'INVALID_CARD_ID', error: 'desk_inspect에서 읽은 카드 ID를 사용하세요.' })
        return true
      }
      if (clientCount() <= 0) {
        send(res, 503, { ok: false, code: 'DESK_SURFACE_OFFLINE', error: '전용 책상 창을 열어 주세요.' })
        return true
      }
      const reply = await dispatchSurfaceRpc('look', args.length ? { cardId: args[0][1] } : {})
      const image = reply.ok && readDeskLookImage(reply.result)
      if (!image) {
        send(res, reply.ok ? 502 : clampErrorStatus(reply.status), {
          ok: false, code: reply.code || 'DESK_LOOK_UNAVAILABLE', error: '전용 책상 그림을 받지 못했습니다.',
        })
        return true
      }
      const { width, height, obstruction, maskedPixels, data } = image
      res.setHeader('Cache-Control', 'no-store')
      send(res, 200, { ok: true, width, height, obstruction, maskedPixels, data })
      return true
    }

    if (route === '/v1/desk/respond') {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, error: 'Method Not Allowed' })
        return true
      }
      if (vpcCtx.present) {
        recordExternalVpcReceipt(null, {
          vpcId: vpcCtx.vpcId || '<invalid>',
          tool: 'desk_respond',
          ok: false,
          code: 'TOOL_NOT_PERMITTED',
        })
        send(res, 403, { ok: false, code: 'TOOL_NOT_PERMITTED', error: 'Virtual PC sessions cannot post to /v1/desk/respond' })
        return true
      }
      try {
        const body = await readBody(req, { maxBytes: lookProfile ? DESK_LOOK_REPLY_LIMIT : MAX_BODY_BYTES })
        const requestId = typeof body?.requestId === 'string' ? body.requestId.trim() : ''
        if (!requestId) {
          send(res, 400, { ok: false, accepted: false, error: 'requestId required' })
          return true
        }
        const transportId = typeof body?.transportId === 'string' && body.transportId.trim()
          ? body.transportId.trim()
          : (typeof body?.browserTransportId === 'string' && body.browserTransportId.trim() ? body.browserTransportId.trim() : null)
        const replyCode = typeof body?.code === 'string' && body.code.trim()
          ? (cleanSafeId(body.code.trim(), 64) || null)
          : null
        const accepted = settleRpc(requestId, {
          ok: body?.ok !== false,
          status: body?.ok === false ? clampErrorStatus(body?.status) : 200,
          code: replyCode,
          result: isPlainObject(body?.result) ? body.result : null,
          error: extractErrorText(body?.error) || null,
          reason: typeof body?.reason === 'string' ? body.reason : null,
        }, transportId)
        send(res, 200, { ok: true, accepted })
      } catch (err) {
        send(res, clampErrorStatus(err?.httpStatus), { ok: false, error: publicText(extractErrorText(err), 2000) || 'Invalid JSON body' })
      }
      return true
    }

    if (route === '/v1/desk/inspect') {
      if (req.method !== 'GET') {
        send(res, 405, { ok: false, error: 'Method Not Allowed' })
        return true
      }
      if (vpcCtx.present) {
        const queryBoardIds = parseQueryBoardIds(url)
        const queryBoardId = queryBoardIds[0] || ''
        if (!vpcCtx.ok) {
          recordExternalVpcReceipt(null, {
            vpcId: vpcCtx.vpcId || '<invalid>',
            tool: 'desk_inspect',
            ok: false,
            code: vpcCtx.code || 'INVALID_VPC_ID',
            boardId: queryBoardId || null,
          })
          send(res, vpcCtx.status, { ok: false, code: vpcCtx.code, error: vpcCtx.error })
          return true
        }
        const deps = resolveVpcDependencies()
        if (!deps.ok) {
          recordExternalVpcReceipt(null, {
            vpcId: vpcCtx.vpcId || '<invalid>',
            tool: 'desk_inspect',
            ok: false,
            code: deps.code || 'VPC_BROKER_UNAVAILABLE',
            boardId: queryBoardId || null,
          })
          send(res, deps.status, { ok: false, code: deps.code, error: deps.error })
          return true
        }
        const { activeBroker, activeRegistry } = deps
        const session = activeRegistry.getSession(vpcCtx.vpcId)
        const effectiveLeaseRevision = vpcCtx.hasExplicitRevision
          ? vpcCtx.leaseRevision
          : (session ? session.leaseRevision : 0)
        if (session && queryBoardIds.length > 1) {
          const leaseCheck = activeRegistry.isLeaseActive(vpcCtx.vpcId, { expectedRevision: effectiveLeaseRevision })
          const allowTools = Array.isArray(leaseCheck.session?.lease?.allowTools) ? leaseCheck.session.lease.allowTools : []
          if (leaseCheck.active && allowTools.includes('desk_inspect')) {
            const allowBoardIdSet = new Set(Array.isArray(leaseCheck.session?.lease?.allowBoardIds) ? leaseCheck.session.lease.allowBoardIds : [])
            for (const qbid of queryBoardIds) {
              const check = checkVpcBoardAllowed(qbid, allowBoardIdSet)
              if (!check.ok) {
                recordExternalVpcReceipt(activeBroker, {
                  vpcId: vpcCtx.vpcId,
                  resourceHost: leaseCheck.session?.resourceHost,
                  tool: 'desk_inspect',
                  ok: false,
                  code: check.code,
                  boardId: qbid,
                })
                send(res, check.status, { ok: false, code: check.code, error: redactLocalPathsAndSecrets(check.error) })
                return true
              }
            }
          }
        }
        const feedRes = await activeBroker.executeFeed({
          vpcId: vpcCtx.vpcId,
          leaseRevision: effectiveLeaseRevision,
          tool: 'desk_inspect',
          params: queryBoardId ? { boardId: queryBoardId } : {},
        })
        if (!feedRes.ok) {
          send(res, statusForVpcErrorCode(feedRes.code), {
            ok: false,
            code: feedRes.code || 'TOOL_NOT_PERMITTED',
            error: redactLocalPathsAndSecrets(feedRes.error || 'Virtual PC desk inspect denied'),
            ...(feedRes.receipt ? { receipt: feedRes.receipt } : {}),
          })
          return true
        }
        const safeData = isPlainObject(feedRes.data) ? redactLiveInspectDeep(feedRes.data) : {}
        send(res, 200, {
          ...safeData,
          ok: true,
          live: false,
          vpcBrokered: true,
          vpcId: vpcCtx.vpcId,
          vpcBrokerReceipt: feedRes.receipt,
        })
        return true
      }
      if (clientCount() <= 0) {
        const offline = safeOfflineSnapshot()
        send(res, 200, { ...offline, ok: true, live: false })
        return true
      }
      const reply = await dispatchSurfaceRpc('inspect', {})
      if (!reply.ok) {
        const offline = safeOfflineSnapshot()
        send(res, 200, { ...offline, ok: true, live: false, fallbackReason: reply.code || (reply.error ? redactLocalPathsAndSecrets(reply.error) : undefined) })
        return true
      }
      // A large card list can exhaust the redaction budget before these fields.
      // Read only the exact version and the allowlisted obstruction outside it.
      const surface = isPlainObject(reply.result) ? reply.result : {}
      const mapReady = surface.ontologyMapVersion === 1
      const safeResult = redactLiveInspectDeep(surface)
      delete safeResult.ontologyMapVersion
      delete safeResult.ontologyMapObstruction
      delete safeResult.visibleCardsRead
      delete safeResult.screenEvidence
      if (isPlainObject(safeResult.capabilities)) delete safeResult.capabilities.ontologyMap
      if (mapReady) safeResult.capabilities = { ...safeResult.capabilities, ontologyMap: 1 }
      const lastDay = earlierDesk?.since(safeResult.cards)
      const result = { ...safeResult, ...(lastDay ? { lastDay: redactLiveInspectDeep(lastDay) } : {}), ok: true, live: true }
      send(res, 200, mapReady ? withInspectObstruction(result, surface.ontologyMapObstruction) : result)
      return true
    }

    if (route === '/v1/desk/visual-audit') {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, error: 'Method Not Allowed' })
        return true
      }

      const queryBoardIds = parseQueryBoardIds(url)
      const queryBoardId = queryBoardIds[0] || ''
      let vpcAuth = null
      if (vpcCtx.present) {
        vpcAuth = authorizeVpcDirectRoute(vpcCtx, {
          requiredTools: ['desk_inspect', 'board_read'],
          queryBoardId,
          queryBoardIds,
        })
        if (!vpcAuth.ok) {
          recordExternalVpcReceipt(null, {
            vpcId: vpcCtx.vpcId || '<invalid>',
            tool: 'desk_audit_visual',
            ok: false,
            code: vpcAuth.code || 'TOOL_NOT_PERMITTED',
            boardId: queryBoardId || null,
          })
          send(res, vpcAuth.status, {
            ok: false,
            code: vpcAuth.code,
            error: redactLocalPathsAndSecrets(vpcAuth.error),
          })
          return true
        }
      }

      let body
      try {
        body = await readBody(req, { maxBytes: MAX_VISUAL_AUDIT_BODY_BYTES })
      } catch (err) {
        if (vpcAuth) {
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: 'desk_audit_visual',
            ok: false,
            code: err?.code || 'INVALID_JSON',
            boardId: queryBoardId || null,
          })
        }
        send(res, clampErrorStatus(err?.httpStatus), { ok: false, error: publicText(extractErrorText(err), 2000) || 'Invalid JSON body' })
        return true
      }

      if (vpcAuth) {
        const preBoardScope = verifyVpcBoardScopeForObjects(
          vpcAuth.allowBoardIdSet,
          [body],
          { checkOfflineActive: true, requirePositive: false },
        )
        if (!preBoardScope.ok) {
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: 'desk_audit_visual',
            ok: false,
            code: preBoardScope.code || 'BOARD_NOT_PERMITTED',
            boardId: queryBoardId || null,
          })
          send(res, preBoardScope.status, {
            ok: false,
            code: preBoardScope.code,
            error: redactLocalPathsAndSecrets(preBoardScope.error),
          })
          return true
        }
        const recheckLease = vpcAuth.activeRegistry.isLeaseActive(vpcCtx.vpcId, {
          expectedRevision: vpcAuth.effectiveLeaseRevision,
        })
        if (!recheckLease.active) {
          const denyCode = recheckLease.code || 'LEASE_REVOKED'
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: 'desk_audit_visual',
            ok: false,
            code: denyCode,
            boardId: queryBoardId || null,
          })
          send(res, statusForVpcErrorCode(denyCode), {
            ok: false,
            code: denyCode,
            error: redactLocalPathsAndSecrets(recheckLease.reason || 'Virtual PC lease is not active'),
          })
          return true
        }
      }

      const checked = validateDeskVisualAuditPayload(body)
      if (!checked.ok) {
        if (vpcAuth) {
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: 'desk_audit_visual',
            ok: false,
            code: 'VALIDATION_ERROR',
            boardId: queryBoardId || null,
          })
        }
        send(res, 400, { ok: false, reason: checked.reason || 'validation-error', error: checked.error })
        return true
      }

      if (vpcAuth && checked.payload.forceDecisionAudit === true) {
        recordExternalVpcReceipt(vpcAuth.activeBroker, {
          vpcId: vpcCtx.vpcId,
          resourceHost: vpcAuth.session?.resourceHost,
          tool: 'desk_audit_visual',
          ok: false,
          code: 'TOOL_NOT_PERMITTED',
          boardId: queryBoardId || null,
        })
        send(res, 403, {
          ok: false,
          code: 'TOOL_NOT_PERMITTED',
          error: 'Virtual PC sessions are not permitted to set forceDecisionAudit',
        })
        return true
      }

      if (clientCount() <= 0) {
        if (vpcAuth) {
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: 'desk_audit_visual',
            ok: false,
            code: 'DESK_SURFACE_OFFLINE',
            boardId: queryBoardId || null,
          })
        }
        send(res, 503, {
          ok: false,
          code: 'DESK_SURFACE_OFFLINE',
          error: '열려 있는 EG-Desk 캔버스 창이 없어 명령을 실행할 수 없습니다.',
        })
        return true
      }

      const rpcPayload = {}
      if (checked.payload.cardId) rpcPayload.cardId = checked.payload.cardId
      if (checked.payload.cardIds) rpcPayload.cardIds = checked.payload.cardIds
      if (checked.payload.strictAlignment !== undefined) rpcPayload.strictAlignment = checked.payload.strictAlignment
      if (vpcAuth) {
        rpcPayload.vpcMode = true
        rpcPayload.vpcAllowedBoardIds = [...vpcAuth.allowBoardIdSet]
      }

      const reply = await dispatchSurfaceRpc('audit_visual', rpcPayload)
      if (!reply.ok) {
        const replyStatus = (reply.code === 'BOARD_NOT_PERMITTED' || reply.code === 'FORBIDDEN_BOARD_SCOPE')
          ? 403
          : clampErrorStatus(reply.status)
        if (vpcAuth) {
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: 'desk_audit_visual',
            ok: false,
            code: reply.code || 'DESK_RPC_FAILED',
            boardId: queryBoardId || null,
          })
        }
        send(res, replyStatus, {
          ok: false,
          code: reply.code || undefined,
          reason: reply.reason ? redactLocalPathsAndSecrets(reply.reason) : undefined,
          error: reply.error ? redactLocalPathsAndSecrets(reply.error) : 'Desk visual audit failed',
        })
        return true
      }

      let resolvedVisualBoardId = queryBoardId || null
      if (vpcAuth) {
        const postLease = vpcAuth.activeRegistry.isLeaseActive(vpcCtx.vpcId, {
          expectedRevision: vpcAuth.effectiveLeaseRevision,
        })
        if (!postLease.active) {
          const midFlightCode = resolveMidFlightLeaseCode(postLease)
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: 'desk_audit_visual',
            ok: false,
            code: midFlightCode,
            boardId: resolvedVisualBoardId,
          })
          send(res, statusForVpcErrorCode(midFlightCode), {
            ok: false,
            code: midFlightCode,
            error: 'Lease invalidated mid-flight; visual audit payload dropped',
          })
          return true
        }
        const postBoardScope = verifyVpcBoardScopeForObjects(
          vpcAuth.allowBoardIdSet,
          [reply.result],
          { checkOfflineActive: false, requirePositive: true },
        )
        if (!postBoardScope.ok) {
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: 'desk_audit_visual',
            ok: false,
            code: postBoardScope.code || 'BOARD_NOT_PERMITTED',
            boardId: resolvedVisualBoardId,
          })
          send(res, postBoardScope.status, {
            ok: false,
            code: postBoardScope.code,
            error: redactLocalPathsAndSecrets(postBoardScope.error),
          })
          return true
        }
        resolvedVisualBoardId = postBoardScope.resolvedBoardIds[0] || resolvedVisualBoardId
      }

      const geometryAudit = isPlainObject(reply.result?.geometryAudit) ? reply.result.geometryAudit : null
      const topographySummary = checked.payload.topographySummary
        || (isPlainObject(reply.result?.topographySummary) ? reply.result.topographySummary : null)
      const auditedCardIds = Array.isArray(reply.result?.auditedCardIds) ? reply.result.auditedCardIds : []
      const repairSuggestions = Array.isArray(geometryAudit?.repairSuggestions)
        ? geometryAudit.repairSuggestions
        : (Array.isArray(reply.result?.repairSuggestions) ? reply.result.repairSuggestions : [])

      let rawAudit
      try {
        if (checked.payload.runDecisionAudit === false) {
          if (!geometryAudit?.ok) {
            rawAudit = await runTwoLayerVisualAudit({
              geometryAudit,
              decisionClient: null,
            })
          } else {
            rawAudit = {
              ok: true,
              pass: true,
              status: 'layer_a_only',
              stage: 'layer_a_geometry',
              geometryAudit,
              decisionAudit: null,
              failedElements: [],
              boardIssues: [],
              revisionHints: [],
              usage: null,
              latencyMs: 0,
              decisionCalls: 0,
            }
          }
        } else {
          // Only '사용' (on) sends visual audit outside: neither '끔' nor '기록만' passes (forceDecisionAudit is still accepted, and changes nothing).
          const decisionModeOff = typeof isDecisionModeOff === 'function' && Boolean(isDecisionModeOff())
          if (decisionModeOff && geometryAudit?.ok === true) {
            rawAudit = {
              ok: false,
              pass: false,
              status: 'decision_unavailable',
              stage: 'layer_b_decision',
              geometryAudit,
              decisionAudit: null,
              failedElements: [],
              boardIssues: [],
              revisionHints: unjudgedHints({ code: 'decision_mode_off' }),
              decisionError: {
                code: 'decision_mode_off',
                message: 'Decision model mode is not enabled for use in bridge settings',
                retryable: false,
              },
              usage: null,
              latencyMs: 0,
              decisionCalls: 0,
            }
          } else {
            // Off with an overlap or clipping defect comes here too: that answer needs no client, and none is handed over.
            const activeDecision = decisionModeOff ? null
              : typeof getDecisionClient === 'function' ? getDecisionClient() : decisionClient
            const configured = typeof isDecisionConfigured === 'function'
              ? Boolean(isDecisionConfigured())
              : Boolean(activeDecision)
            const effectiveClient = configured ? activeDecision : null
            const layoutPhotoArg = typeof checked.payload.layoutPhotoSummary === 'string'
              && /^data:image\//i.test(checked.payload.layoutPhotoSummary)
              ? { dataUrl: checked.payload.layoutPhotoSummary, detail: 'low' }
              : (checked.payload.layoutPhotoSummary ?? null)
            rawAudit = await runTwoLayerVisualAudit({
              geometryAudit,
              goal: checked.payload.goal,
              evidenceItems: checked.payload.evidenceItems,
              topographySummary,
              layoutPhotoSummary: layoutPhotoArg,
              decisionClient: effectiveClient,
              timeoutMs: effectiveDecisionTimeoutMs,
            })
          }
        }
      } catch (err) {
        const auditFailCode = 'VISUAL_AUDIT_FAILED' // 임시 이름: visual audit unexpected error code
        if (vpcAuth) {
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: 'desk_audit_visual',
            ok: false,
            code: auditFailCode,
            boardId: resolvedVisualBoardId,
          })
        }
        send(res, 500, {
          ok: false,
          code: auditFailCode,
          error: redactLocalPathsAndSecrets(extractErrorText(err)) || 'Desk visual audit failed',
        })
        return true
      }

      let effectiveVisualSession = vpcAuth?.session || null
      if (vpcAuth) {
        const finalLease = vpcAuth.activeRegistry.isLeaseActive(vpcCtx.vpcId, {
          expectedRevision: vpcAuth.effectiveLeaseRevision,
        })
        if (!finalLease.active) {
          const midFlightCode = resolveMidFlightLeaseCode(finalLease)
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: 'desk_audit_visual',
            ok: false,
            code: midFlightCode,
            boardId: resolvedVisualBoardId,
          })
          send(res, statusForVpcErrorCode(midFlightCode), {
            ok: false,
            code: midFlightCode,
            error: 'Lease invalidated mid-flight during visual audit; result dropped',
          })
          return true
        }
        effectiveVisualSession = finalLease.session || effectiveVisualSession
      }

      if (isPlainObject(rawAudit) && !Array.isArray(rawAudit.repairSuggestions)) {
        rawAudit = { ...rawAudit, repairSuggestions }
      }

      const safeAudit = redactLiveInspectDeep(rawAudit)
      const safeAuditedCardIds = redactLiveInspectDeep(auditedCardIds)
      const responsePayload = {
        ok: true,
        auditedCardIds: Array.isArray(safeAuditedCardIds) ? safeAuditedCardIds : [],
        // A card that passes every measure is still no good to a person who cannot see it.
        ...(!vpcAuth && Array.isArray(reply.result?.outOfSight) ? { outOfSight: redactLiveInspectDeep(reply.result.outOfSight) } : {}),
        audit: safeAudit,
      }
      if (vpcAuth) {
        try {
          const bytesFed = Buffer.byteLength(JSON.stringify(responsePayload), 'utf8')
          const effectiveMaxBytes = resolveEffectiveVpcMaxBytes(effectiveVisualSession)
          if (bytesFed > effectiveMaxBytes) {
            const deniedReceipt = recordExternalVpcReceipt(vpcAuth.activeBroker, {
              vpcId: vpcCtx.vpcId,
              resourceHost: effectiveVisualSession?.resourceHost,
              tool: 'desk_audit_visual',
              ok: false,
              code: 'PAYLOAD_TOO_LARGE',
              bytesFed: 0,
              redacted: false,
              boardId: resolvedVisualBoardId,
            }, { failClosed: true })
            send(res, 413, {
              ok: false,
              code: 'PAYLOAD_TOO_LARGE',
              error: `Visual audit response exceeds VPC lease maxBytes cap (${effectiveMaxBytes})`,
              ...(deniedReceipt ? { receipt: deniedReceipt } : {}),
            })
            return true
          }
          const receipt = recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: effectiveVisualSession?.resourceHost,
            tool: 'desk_audit_visual',
            ok: true,
            code: 'OK',
            bytesFed,
            redacted: true,
            boardId: resolvedVisualBoardId,
          }, { failClosed: true })
          if (receipt) responsePayload.vpcBrokerReceipt = receipt
        } catch (err) {
          send(res, err?.code === 'INVALID_STORE_SCOPE' ? 403 : 500, {
            ok: false,
            code: err?.code || 'AUDIT_RECEIPT_FAILED',
            error: 'Failed to persist Virtual PC visual audit receipt',
          })
          return true
        }
      }
      send(res, 200, responsePayload)
      return true
    }

    // Mutating routes: arrange | connect | annotate | choreograph
    if (req.method !== 'POST') {
      send(res, 405, { ok: false, error: 'Method Not Allowed' })
      return true
    }

    const op = route.slice('/v1/desk/'.length)
    const auditTool = `desk_${op}`
    const queryBoardIds = parseQueryBoardIds(url)
    const queryBoardId = queryBoardIds[0] || ''
    let vpcAuth = null
    if (vpcCtx.present) {
      vpcAuth = authorizeVpcDirectRoute(vpcCtx, {
        requiredTools: ['desk_write', auditTool],
        queryBoardId,
        queryBoardIds,
      })
      if (!vpcAuth.ok) {
        recordExternalVpcReceipt(null, {
          vpcId: vpcCtx.vpcId || '<invalid>',
          tool: auditTool,
          ok: false,
          code: vpcAuth.code || 'TOOL_NOT_PERMITTED',
          boardId: queryBoardId || null,
        })
        send(res, vpcAuth.status, {
          ok: false,
          code: vpcAuth.code,
          error: redactLocalPathsAndSecrets(vpcAuth.error),
        })
        return true
      }
    }

    let body
    try {
      body = await readBody(req, { maxBytes: MAX_BODY_BYTES })
    } catch (err) {
      if (vpcAuth) {
        recordExternalVpcReceipt(vpcAuth.activeBroker, {
          vpcId: vpcCtx.vpcId,
          resourceHost: vpcAuth.session?.resourceHost,
          tool: auditTool,
          ok: false,
          code: err?.code || 'INVALID_JSON',
          boardId: queryBoardId || null,
        })
      }
      send(res, clampErrorStatus(err?.httpStatus), { ok: false, error: publicText(extractErrorText(err), 2000) || 'Invalid JSON body' })
      return true
    }

    if (vpcAuth) {
      const preBoardScope = verifyVpcBoardScopeForObjects(
        vpcAuth.allowBoardIdSet,
        [body],
        { checkOfflineActive: true, requirePositive: false },
      )
      if (!preBoardScope.ok) {
        recordExternalVpcReceipt(vpcAuth.activeBroker, {
          vpcId: vpcCtx.vpcId,
          resourceHost: vpcAuth.session?.resourceHost,
          tool: auditTool,
          ok: false,
          code: preBoardScope.code || 'BOARD_NOT_PERMITTED',
          boardId: queryBoardId || null,
        })
        send(res, preBoardScope.status, {
          ok: false,
          code: preBoardScope.code,
          error: redactLocalPathsAndSecrets(preBoardScope.error),
        })
        return true
      }
      const recheckLease = vpcAuth.activeRegistry.isLeaseActive(vpcCtx.vpcId, {
        expectedRevision: vpcAuth.effectiveLeaseRevision,
      })
      if (!recheckLease.active) {
        const denyCode = recheckLease.code || 'LEASE_REVOKED'
        recordExternalVpcReceipt(vpcAuth.activeBroker, {
          vpcId: vpcCtx.vpcId,
          resourceHost: vpcAuth.session?.resourceHost,
          tool: auditTool,
          ok: false,
          code: denyCode,
          boardId: queryBoardId || null,
        })
        send(res, statusForVpcErrorCode(denyCode), {
          ok: false,
          code: denyCode,
          error: redactLocalPathsAndSecrets(recheckLease.reason || 'Virtual PC lease is not active'),
        })
        return true
      }
    }

    const checked = op === 'arrange'
      ? validateDeskArrangePayload(body)
      : op === 'connect'
        ? validateDeskConnectPayload(body)
        : op === 'annotate'
          ? validateDeskAnnotatePayload(body)
          : validateDeskChoreographPayload(body)

    if (!checked.ok) {
      if (vpcAuth) {
        recordExternalVpcReceipt(vpcAuth.activeBroker, {
          vpcId: vpcCtx.vpcId,
          resourceHost: vpcAuth.session?.resourceHost,
          tool: auditTool,
          ok: false,
          code: 'VALIDATION_ERROR',
          boardId: queryBoardId || null,
        })
      }
      send(res, 400, { ok: false, reason: checked.reason || 'validation-error', error: checked.error })
      return true
    }

    if (op === 'arrange' && checked.payload.mode === 'storyline' && checked.payload.dryRun === true) {
      let dryPlan
      try {
        dryPlan = await runStorylineDryPlan(checked.payload, {
          offlineContext: vpcAuth ? null : safeOfflineSnapshot(),
        })
      } catch (err) {
        const planFailCode = 'STORYLINE_PLAN_FAILED' // 임시 이름: storyline planning error code
        if (vpcAuth) {
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: auditTool,
            ok: false,
            code: planFailCode,
            boardId: queryBoardId || null,
          })
        }
        send(res, 500, {
          ok: false,
          code: planFailCode,
          error: redactLocalPathsAndSecrets(extractErrorText(err)) || 'Storyline dry-run planning failed',
        })
        return true
      }
      let effectiveDrySession = vpcAuth?.session || null
      if (vpcAuth) {
        const postLease = vpcAuth.activeRegistry.isLeaseActive(vpcCtx.vpcId, {
          expectedRevision: vpcAuth.effectiveLeaseRevision,
        })
        if (!postLease.active) {
          const midFlightCode = resolveMidFlightLeaseCode(postLease)
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: auditTool,
            ok: false,
            code: midFlightCode,
            boardId: queryBoardId || null,
          })
          send(res, statusForVpcErrorCode(midFlightCode), {
            ok: false,
            code: midFlightCode,
            error: 'Lease invalidated mid-flight; dry-run plan dropped',
          })
          return true
        }
        effectiveDrySession = postLease.session || effectiveDrySession
      }
      const safeDryPlan = redactLiveInspectDeep(dryPlan)
      const dryPlanOk = Boolean(safeDryPlan?.ok)
      const responsePayload = {
        ...safeDryPlan,
        ok: dryPlanOk,
        dryRun: true,
        live: false,
      }
      if (vpcAuth) {
        try {
          const bytesFed = Buffer.byteLength(JSON.stringify(responsePayload), 'utf8')
          const effectiveMaxBytes = resolveEffectiveVpcMaxBytes(effectiveDrySession)
          if (bytesFed > effectiveMaxBytes) {
            const deniedReceipt = recordExternalVpcReceipt(vpcAuth.activeBroker, {
              vpcId: vpcCtx.vpcId,
              resourceHost: effectiveDrySession?.resourceHost,
              tool: auditTool,
              ok: false,
              code: 'PAYLOAD_TOO_LARGE',
              bytesFed: 0,
              redacted: false,
              boardId: queryBoardId || null,
            }, { failClosed: true })
            send(res, 413, {
              ok: false,
              code: 'PAYLOAD_TOO_LARGE',
              error: `Desk command response exceeds VPC lease maxBytes cap (${effectiveMaxBytes})`,
              ...(deniedReceipt ? { receipt: deniedReceipt } : {}),
            })
            return true
          }
          const receipt = recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: effectiveDrySession?.resourceHost,
            tool: auditTool,
            ok: dryPlanOk,
            code: dryPlanOk ? 'OK' : 'DRY_PLAN_FAILED',
            bytesFed,
            redacted: true,
            boardId: queryBoardId || null,
          }, { failClosed: true })
          if (receipt) responsePayload.vpcBrokerReceipt = receipt
        } catch (err) {
          send(res, err?.code === 'INVALID_STORE_SCOPE' ? 403 : 500, {
            ok: false,
            code: err?.code || 'AUDIT_RECEIPT_FAILED',
            error: 'Failed to persist Virtual PC desk command receipt',
          })
          return true
        }
      }
      send(res, dryPlanOk ? 200 : 400, responsePayload)
      return true
    }

    if (clientCount() <= 0) {
      if (vpcAuth) {
        recordExternalVpcReceipt(vpcAuth.activeBroker, {
          vpcId: vpcCtx.vpcId,
          resourceHost: vpcAuth.session?.resourceHost,
          tool: auditTool,
          ok: false,
          code: 'DESK_SURFACE_OFFLINE',
          boardId: queryBoardId || null,
        })
      }
      let offlineExtra = {}
      if (op === 'arrange' && checked.payload.mode === 'storyline') {
        try {
          const offlinePlan = await runStorylineDryPlan(checked.payload, {
            offlineContext: vpcAuth ? null : safeOfflineSnapshot(),
          })
          if (vpcAuth) {
            const postLease = vpcAuth.activeRegistry.isLeaseActive(vpcCtx.vpcId, {
              expectedRevision: vpcAuth.effectiveLeaseRevision,
            })
            if (postLease.active) {
              const safePlan = redactLiveInspectDeep(offlinePlan)
              const bytes = Buffer.byteLength(JSON.stringify({ dryPlan: safePlan }), 'utf8')
              if (bytes <= resolveEffectiveVpcMaxBytes(postLease.session || vpcAuth.session)) {
                offlineExtra = { dryPlan: safePlan }
              }
            }
          } else {
            offlineExtra = { dryPlan: redactLiveInspectDeep(offlinePlan) }
          }
        } catch {}
      }
      send(res, 503, {
        ok: false,
        code: 'DESK_SURFACE_OFFLINE',
        error: '열려 있는 EG-Desk 캔버스 창이 없어 명령을 실행할 수 없습니다.',
        ...offlineExtra,
      })
      return true
    }

    let forwardPayload = checked.payload
    if (
      op === 'arrange'
      && checked.payload.mode === 'storyline'
      && (!Array.isArray(checked.payload.placements) || checked.payload.placements.length === 0)
      && ((checked.payload.cardIds?.length || 0) > 0 || (checked.payload.items?.length || 0) > 0)
    ) {
      let computedPlan
      try {
        computedPlan = await runStorylineDryPlan(checked.payload, {
          offlineContext: vpcAuth ? null : safeOfflineSnapshot(),
        })
      } catch (err) {
        const planFailCode = 'STORYLINE_PLAN_FAILED' // 임시 이름: storyline planning error code
        if (vpcAuth) {
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: auditTool,
            ok: false,
            code: planFailCode,
            boardId: queryBoardId || null,
          })
        }
        send(res, 500, {
          ok: false,
          code: planFailCode,
          error: redactLocalPathsAndSecrets(extractErrorText(err)) || 'Storyline planning failed',
        })
        return true
      }
      if (vpcAuth) {
        const preDispatchLease = vpcAuth.activeRegistry.isLeaseActive(vpcCtx.vpcId, {
          expectedRevision: vpcAuth.effectiveLeaseRevision,
        })
        if (!preDispatchLease.active) {
          const midFlightCode = resolveMidFlightLeaseCode(preDispatchLease)
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: auditTool,
            ok: false,
            code: midFlightCode,
            boardId: queryBoardId || null,
          })
          send(res, statusForVpcErrorCode(midFlightCode), {
            ok: false,
            code: midFlightCode,
            error: 'Lease invalidated mid-flight before surface dispatch',
          })
          return true
        }
      }
      if (!isPlainObject(computedPlan) || !Array.isArray(computedPlan.placements)) {
        const planFailCode = 'STORYLINE_PLAN_FAILED' // 임시 이름: storyline planning error code
        if (vpcAuth) {
          recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: vpcAuth.session?.resourceHost,
            tool: auditTool,
            ok: false,
            code: planFailCode,
            boardId: queryBoardId || null,
          })
        }
        send(res, 500, {
          ok: false,
          code: planFailCode,
          error: 'Storyline planning returned invalid placements',
        })
        return true
      }
      forwardPayload = {
        ...checked.payload,
        placements: computedPlan.placements,
      }
    }

    if (op === 'arrange' && !vpcAuth && forwardPayload.openCards?.some(card => card.kind === 'earlier')) {
      const openCards = forwardPayload.openCards.map(card => (card.kind === 'earlier' ? { ...card, ...earlierDesk?.find(card.id) } : card))
      if (openCards.some(card => card.kind === 'earlier' && !card.generation)) {
        send(res, 404, EARLIER_CARD_UNKNOWN)
        return true
      }
      forwardPayload = { ...forwardPayload, openCards }
    }
    const agent = vpcAuth ? null : readAgent(req)
    const rpcPayload = vpcAuth
      ? { ...forwardPayload, vpcMode: true, vpcAllowedBoardIds: [...vpcAuth.allowBoardIdSet] }
      : { ...forwardPayload, ...(agent ? { agent } : {}) }
    // A different window can become active between inspect and arrange. Older
    // surfaces must reject the whole command instead of silently skipping the map.
    const opens = kind => op === 'arrange' && rpcPayload.openCards?.some(card => card.kind === kind)
    const surfaceOp = op === 'arrange' && rpcPayload.undoReceipt ? 'undo_arrangement'
      : op === 'arrange' && rpcPayload.takeBack ? 'take_back'
        : opens('file') || opens('earlier') ? 'arrange_lookup'
          : opens('ontology') ? 'arrange_ontology'
            : op === 'annotate' && rpcPayload.targetCardId ? 'annotate_target' : op
    const reply = await dispatchSurfaceRpc(surfaceOp, rpcPayload)
    if (!reply.ok) {
      const replyStatus = (reply.code === 'BOARD_NOT_PERMITTED' || reply.code === 'FORBIDDEN_BOARD_SCOPE')
        ? 403
        : clampErrorStatus(reply.status)
      if (vpcAuth) {
        recordExternalVpcReceipt(vpcAuth.activeBroker, {
          vpcId: vpcCtx.vpcId,
          resourceHost: vpcAuth.session?.resourceHost,
          tool: auditTool,
          ok: false,
          code: reply.code || 'DESK_RPC_FAILED',
          boardId: queryBoardId || null,
        })
      }
      send(res, replyStatus, {
        ok: false,
        code: reply.code || undefined,
        reason: reply.reason ? redactLocalPathsAndSecrets(reply.reason) : undefined,
        error: reply.error ? redactLocalPathsAndSecrets(reply.error) : 'Desk command failed',
      })
      return true
    }

    let resolvedMutBoardId = queryBoardId || null
    let effectiveMutSession = vpcAuth?.session || null
    if (vpcAuth) {
      const postLease = vpcAuth.activeRegistry.isLeaseActive(vpcCtx.vpcId, {
        expectedRevision: vpcAuth.effectiveLeaseRevision,
      })
      if (!postLease.active) {
        const midFlightCode = resolveMidFlightLeaseCode(postLease)
        recordExternalVpcReceipt(vpcAuth.activeBroker, {
          vpcId: vpcCtx.vpcId,
          resourceHost: vpcAuth.session?.resourceHost,
          tool: auditTool,
          ok: false,
          code: midFlightCode,
          boardId: resolvedMutBoardId,
        })
        send(res, statusForVpcErrorCode(midFlightCode), {
          ok: false,
          code: midFlightCode,
          error: 'Lease invalidated mid-flight; desk command response dropped',
        })
        return true
      }
      effectiveMutSession = postLease.session || effectiveMutSession
      const postBoardScope = verifyVpcBoardScopeForObjects(
        vpcAuth.allowBoardIdSet,
        [reply.result],
        { checkOfflineActive: false, requirePositive: true },
      )
      if (!postBoardScope.ok) {
        recordExternalVpcReceipt(vpcAuth.activeBroker, {
          vpcId: vpcCtx.vpcId,
          resourceHost: effectiveMutSession?.resourceHost,
          tool: auditTool,
          ok: false,
          code: postBoardScope.code || 'BOARD_NOT_PERMITTED',
          boardId: resolvedMutBoardId,
        })
        send(res, postBoardScope.status, {
          ok: false,
          code: postBoardScope.code,
          error: redactLocalPathsAndSecrets(postBoardScope.error),
        })
        return true
      }
      resolvedMutBoardId = postBoardScope.resolvedBoardIds[0] || resolvedMutBoardId
    }

    const safeResult = isPlainObject(reply.result) ? redactLiveInspectDeep(reply.result) : {}
    const responsePayload = { ...safeResult, ok: true }
    if (vpcAuth) {
      try {
        const bytesFed = Buffer.byteLength(JSON.stringify(responsePayload), 'utf8')
        const effectiveMaxBytes = resolveEffectiveVpcMaxBytes(effectiveMutSession)
        if (bytesFed > effectiveMaxBytes) {
          const deniedReceipt = recordExternalVpcReceipt(vpcAuth.activeBroker, {
            vpcId: vpcCtx.vpcId,
            resourceHost: effectiveMutSession?.resourceHost,
            tool: auditTool,
            ok: false,
            code: 'PAYLOAD_TOO_LARGE',
            bytesFed: 0,
            redacted: false,
            boardId: resolvedMutBoardId,
          }, { failClosed: true })
          send(res, 413, {
            ok: false,
            code: 'PAYLOAD_TOO_LARGE',
            error: `Desk command response exceeds VPC lease maxBytes cap (${effectiveMaxBytes})`,
            ...(deniedReceipt ? { receipt: deniedReceipt } : {}),
          })
          return true
        }
        const receipt = recordExternalVpcReceipt(vpcAuth.activeBroker, {
          vpcId: vpcCtx.vpcId,
          resourceHost: effectiveMutSession?.resourceHost,
          tool: auditTool,
          ok: true,
          code: 'OK',
          bytesFed,
          redacted: true,
          boardId: resolvedMutBoardId,
        }, { failClosed: true })
        if (receipt) responsePayload.vpcBrokerReceipt = receipt
      } catch (err) {
        send(res, err?.code === 'INVALID_STORE_SCOPE' ? 403 : 500, {
          ok: false,
          code: err?.code || 'AUDIT_RECEIPT_FAILED',
          error: 'Failed to persist Virtual PC desk command receipt',
        })
        return true
      }
    }
    send(res, 200, responsePayload)
    return true
  }

  handle.dispose = dispose
  handle.onClientClose = onClientClose
  handle.pendingCount = () => pending.size
  return handle
}
