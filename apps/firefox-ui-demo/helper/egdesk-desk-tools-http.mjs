/**
 * egdesk-desk-tools-http.mjs
 *
 * Phase 2 Native Desk Canvas Choreography HTTP + SSE RPC bridge routes:
 *   GET  /v1/desk/inspect
 *   POST /v1/desk/arrange
 *   POST /v1/desk/connect
 *   POST /v1/desk/annotate
 *   POST /v1/desk/choreograph
 *   POST /v1/desk/respond   (Firefox overlay replies to pending SSE RPC waiter)
 *
 * Strictly loopback-guarded (both by codex-bridge-server.mjs and internally via guard),
 * exact-route allowlisted so existing /v1/desk/* persistence routes are never hijacked,
 * bound per SSE surface transportId, and defended with Anti-Text-Dump, No-Decorative-Arrow,
 * and offline/live PII/path redaction.
 */

import crypto from 'node:crypto'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { redactLocalPathsInSnippet, redactSensitiveText } from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'

const MAX_BODY_BYTES = 128 * 1024
const MAX_PENDING_RPCS = 32
const DEFAULT_RPC_TIMEOUT_MS = 4000
const DESK_TOOL_ROUTES = new Set([
  '/v1/desk/inspect',
  '/v1/desk/arrange',
  '/v1/desk/connect',
  '/v1/desk/annotate',
  '/v1/desk/choreograph',
  '/v1/desk/respond',
])
const ALLOWED_WIDGET_TYPES = new Set(['compare', 'chart', 'diagram', 'approval'])
const ALLOWED_ANNOTATE_KINDS = new Set(['widget', 'memo', 'highlight', 'arrow'])
const ALLOWED_CONNECTOR_STATES = new Set(['idle', 'active', 'done', 'blocked'])
const ALLOWED_CONNECTOR_SIDES = new Set(['left', 'right', 'top', 'bottom'])
const ALLOWED_FRAME_ACTIONS = new Set(['create', 'bind', 'unbind', 'collapse', 'expand', 'remove'])
const ALLOWED_ZOOM_MODES = new Set(['macro', 'meso', 'micro'])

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
  return trimmed.replace(/[^A-Za-z0-9\uAC00-\uD7A3_.:-]/g, '').slice(0, maxLen)
}

function stripDangerousKeysDeep(val, depth = 0) {
  if (depth > 8) return null
  if (Array.isArray(val)) {
    return val.slice(0, 64).map(item => stripDangerousKeysDeep(item, depth + 1))
  }
  if (isPlainObject(val)) {
    const out = {}
    for (const [k, v] of Object.entries(val)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
      out[k] = stripDangerousKeysDeep(v, depth + 1)
    }
    return out
  }
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean' || val === null) {
    return val
  }
  return undefined
}

function redactLiveInspectDeep(val, depth = 0) {
  if (depth > 8) return null
  if (typeof val === 'string') return redactLocalPathsAndSecrets(val)
  if (Array.isArray(val)) {
    return val.slice(0, 256).map(item => redactLiveInspectDeep(item, depth + 1))
  }
  if (isPlainObject(val)) {
    const out = {}
    for (const [k, v] of Object.entries(val)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
      out[k] = redactLiveInspectDeep(v, depth + 1)
    }
    return out
  }
  if (typeof val === 'number' || typeof val === 'boolean' || val === null) return val
  return null
}

function canonicalEndpointKey(ep) {
  if (typeof ep === 'string') {
    const kind = ep.startsWith('ef-') || ep.startsWith('frame:') ? 'frame' : 'card'
    return `${kind}:${ep.replace(/^(card|frame):/, '')}`
  }
  return `${ep.kind === 'frame' ? 'frame' : 'card'}:${ep.id}`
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

function normalizeEndpoint(raw) {
  if (typeof raw === 'string') {
    const id = cleanSafeId(raw, 96)
    return id || null
  }
  if (!isPlainObject(raw)) return null
  const id = cleanSafeId(raw.id || '', 96)
  if (!id) return null
  const out = {
    kind: raw.kind === 'frame' || raw.type === 'frame' ? 'frame' : 'card',
    id,
  }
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
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._~+/=-]{12,})\b/g, '[redacted]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\b\d{6}-[1-4]\d{6}\b/g, '[id]')
    .replace(/file:\/\/\/[^\s"'<>]+/gi, '[local-file]')
    .replace(/(?:\/Users\/|\/home\/|\/private\/var\/|[A-Za-z]:\\Users\\)[^\s"'<>|]+/g, '[local-path]')
}

function sanitizeOfflineContextDeep(ctx, depth = 0) {
  if (depth > 8 || !isPlainObject(ctx)) return {}
  const out = {}
  for (const [k, v] of Object.entries(ctx)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    if (typeof v === 'string') {
      out[k] = cleanText(redactLocalPathsAndSecrets(v), 160)
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 48).map((item) => {
        if (typeof item === 'string') return cleanText(redactLocalPathsAndSecrets(item), 160)
        if (isPlainObject(item)) return sanitizeOfflineContextDeep(item, depth + 1)
        return item
      })
    } else if (isPlainObject(v)) {
      out[k] = sanitizeOfflineContextDeep(v, depth + 1)
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      out[k] = v
    }
  }
  return out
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

function isUnsafeBrowserCardHost(hostname) {
  if (typeof hostname !== 'string') return true
  const lower = hostname.trim().toLowerCase()
  if (!lower || lower.includes('..')) return true
  const host = lower.replace(/\.+$/, '')
  if (!host) return true
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (!bare) return true
  if (bare.includes(':')) {
    const noZone = bare.split('%')[0]
    if (!noZone) return true
    if (noZone === '::' || noZone === '::1') return true
    const mapped = /^(?:0*:){0,5}(?:ffff|0000):(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(noZone)
    if (mapped) return isPrivateOrLoopbackIpv4(Number(mapped[1]), Number(mapped[2]), Number(mapped[3]))
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(noZone)
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16), lo = parseInt(mappedHex[2], 16)
      return isPrivateOrLoopbackIpv4((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff)
    }
    const firstHex = parseInt(noZone.split(':')[0] || '0', 16)
    if (!Number.isFinite(firstHex)) return true
    if ((firstHex & 0xfe00) === 0xfc00 || (firstHex & 0xffc0) === 0xfe80 || (firstHex & 0xffc0) === 0xfec0 || (firstHex & 0xff00) === 0xff00) return true
    if (/^(?:0+:){6,7}0*[01]$/.test(noZone)) return true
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

export function validateDeskArrangePayload(body) {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'arrange 요청 본문 객체가 필요합니다.' }
  }

  const placements = []
  if (Array.isArray(body.placements)) {
    for (const raw of body.placements.slice(0, 32)) {
      if (!isPlainObject(raw)) continue
      const cardId = cleanSafeId(raw.cardId || '', 96)
      if (!cardId) continue
      const geom = normalizeGeometry(raw)
      if (!geom) continue
      placements.push({ cardId, ...geom })
    }
  }

  const frames = []
  if (Array.isArray(body.frames)) {
    for (const raw of body.frames.slice(0, 16)) {
      if (!isPlainObject(raw)) continue
      if (raw.action !== undefined && !ALLOWED_FRAME_ACTIONS.has(raw.action)) {
        return { ok: false, error: `허용되지 않은 frame action입니다: "${publicText(String(raw.action), 40)}"` }
      }
      const action = raw.action === undefined ? 'create' : raw.action
      const item = { action }
      const subjectId = cleanSafeId(raw.subjectId || '', 96)
      const frameId = cleanSafeId(raw.frameId || '', 96)
      const cardId = cleanSafeId(raw.cardId || '', 96)
      if (subjectId) item.subjectId = subjectId
      if (frameId) item.frameId = frameId
      if (cardId) item.cardId = cardId
      if (typeof raw.label === 'string' && raw.label.trim()) item.label = cleanText(raw.label, 80)
      if (Array.isArray(raw.cardIds)) {
        item.cardIds = raw.cardIds
          .slice(0, 32)
          .map(cid => cleanSafeId(cid, 96))
          .filter(Boolean)
      }
      frames.push(item)
    }
  }

  const openCards = []
  if (Array.isArray(body.openCards)) {
    for (const raw of body.openCards.slice(0, 8)) {
      if (!isPlainObject(raw)) continue
      if (raw.kind === 'memo') {
        if (isAntiTextDump(raw.text)) {
          return {
            ok: false,
            reason: 'anti-text-dump',
            error: '긴 문단 텍스트 보고서는 캔버스 메모로 올릴 수 없습니다. 채팅에 3줄 이내로 답하거나 실물 카드·시각 위젯을 사용하세요.',
          }
        }
        const entry = {
          kind: 'memo',
          text: cleanText(raw.text || '', 420),
        }
        const g = normalizeGeometry(raw.geometry)
        if (g) entry.geometry = g
        openCards.push(entry)
      } else if (raw.kind === 'browser') {
        const rawUrl = typeof raw.url === 'string' ? raw.url.trim() : ''
        if (!isSafeBrowserCardUrl(rawUrl)) continue
        const entry = { kind: 'browser', url: rawUrl }
        const g = normalizeGeometry(raw.geometry)
        if (g) entry.geometry = g
        openCards.push(entry)
      }
    }
  }

  if (!placements.length && !frames.length && !openCards.length) {
    return { ok: false, error: 'placements, frames, openCards 중 유효한 항목이 최소 하나 이상 필요합니다.' }
  }
  const undoGroupId = cleanSafeId(body.undoGroupId || '', 64) || `ugrp-${crypto.randomBytes(4).toString('hex')}`
  return {
    ok: true,
    payload: {
      undoGroupId,
      placements,
      frames,
      openCards,
    },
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
  if (action === 'remove') {
    const id = cleanSafeId(body.id || '', 64)
    if (!id) return { ok: false, error: '삭제할 커넥터 id가 필요합니다.' }
    return { ok: true, payload: { action, id, undoGroupId } }
  }
  if (action === 'update') {
    const id = cleanSafeId(body.id || '', 64)
    if (!id) return { ok: false, error: '수정할 커넥터 id가 필요합니다.' }
    const patch = {}
    if (body.label !== undefined) {
      const label = cleanText(body.label, 32)
      if (!label) return { ok: false, reason: 'decorative-arrow-blocked', error: '커넥터 라벨을 비울 수 없습니다.' }
      if (label.split(/\s+/).filter(Boolean).length > 6) {
        return { ok: false, reason: 'label-too-verbose', error: '커넥터 라벨은 간결한 1~3단어 전달물 명칭을 사용하세요.' }
      }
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
    if (!Object.keys(patch).length) {
      return { ok: false, error: '수정할 필드(label, state, direction)가 최소 하나 이상 필요합니다.' }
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
  const label = cleanText(body.label || '', 32)
  if (!label) {
    return {
      ok: false,
      reason: 'decorative-arrow-blocked',
      error: '의미 없는 빈 화살표는 생성할 수 없습니다. 1~3단어 전달물·인과 라벨(label)을 지정하세요.',
    }
  }
  if (label.split(/\s+/).filter(Boolean).length > 6) {
    return { ok: false, reason: 'label-too-verbose', error: '커넥터 라벨은 간결한 1~3단어 전달물 명칭을 사용하세요.' }
  }
  const state = ALLOWED_CONNECTOR_STATES.has(body.state) ? body.state : 'idle'
  const direction = body.direction === 'bidirectional' ? 'bidirectional' : 'forward'
  const kind = ['causal', 'deliverable', 'reference', 'flow'].includes(body.kind) ? body.kind : 'causal'
  return {
    ok: true,
    payload: {
      action: 'add',
      id: cleanSafeId(body.id || '', 64) || undefined,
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

  const undoGroupId = cleanSafeId(body.undoGroupId || '', 64) || `ugrp-${crypto.randomBytes(4).toString('hex')}`

  if (kind === 'widget') {
    const rawSpec = isPlainObject(body.spec) ? body.spec : body
    const spec = stripDangerousKeysDeep(rawSpec) || {}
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
    const geometry = normalizeGeometry(body.geometry)
    return {
      ok: true,
      payload: {
        kind: 'widget',
        id: cleanSafeId(body.id || '', 64) || undefined,
        spec: { ...spec, widgetType },
        geometry,
        undoGroupId,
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

export function createDeskToolsHttpHandler({
  enabled = () => true,
  port = null,
  guard = null,
  send,
  readBody,
  broadcast,
  dispatchEvent = null,
  clientCount = () => 0,
  getOfflineContext = () => ({}),
  rpcTimeoutMs = DEFAULT_RPC_TIMEOUT_MS,
} = {}) {
  const pending = new Map()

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

    if (route === '/v1/desk/respond') {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, error: 'Method Not Allowed' })
        return true
      }
      try {
        const body = await readBody(req, { maxBytes: MAX_BODY_BYTES })
        const requestId = typeof body?.requestId === 'string' ? body.requestId.trim() : ''
        if (!requestId) {
          send(res, 400, { ok: false, accepted: false, error: 'requestId required' })
          return true
        }
        const transportId = typeof body?.transportId === 'string' && body.transportId.trim()
          ? body.transportId.trim()
          : (typeof body?.browserTransportId === 'string' && body.browserTransportId.trim() ? body.browserTransportId.trim() : null)
        const accepted = settleRpc(requestId, {
          ok: body?.ok !== false,
          status: body?.ok === false ? clampErrorStatus(body?.status) : 200,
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
      if (clientCount() <= 0) {
        const offline = safeOfflineSnapshot()
        send(res, 200, { ...offline, ok: true, live: false })
        return true
      }
      const reply = await dispatchSurfaceRpc('inspect', {})
      if (!reply.ok) {
        const offline = safeOfflineSnapshot()
        send(res, 200, { ...offline, ok: true, live: false, fallbackReason: reply.code || reply.error })
        return true
      }
      const safeResult = isPlainObject(reply.result) ? redactLiveInspectDeep(reply.result) : {}
      send(res, 200, { ...safeResult, ok: true, live: true })
      return true
    }

    // Mutating routes: arrange | connect | annotate | choreograph
    if (req.method !== 'POST') {
      send(res, 405, { ok: false, error: 'Method Not Allowed' })
      return true
    }

    let body
    try {
      body = await readBody(req, { maxBytes: MAX_BODY_BYTES })
    } catch (err) {
      send(res, clampErrorStatus(err?.httpStatus), { ok: false, error: publicText(extractErrorText(err), 2000) || 'Invalid JSON body' })
      return true
    }

    const op = route.slice('/v1/desk/'.length)
    const checked = op === 'arrange'
      ? validateDeskArrangePayload(body)
      : op === 'connect'
        ? validateDeskConnectPayload(body)
        : op === 'annotate'
          ? validateDeskAnnotatePayload(body)
          : validateDeskChoreographPayload(body)

    if (!checked.ok) {
      send(res, 400, { ok: false, reason: checked.reason || 'validation-error', error: checked.error })
      return true
    }

    if (clientCount() <= 0) {
      send(res, 503, {
        ok: false,
        code: 'DESK_SURFACE_OFFLINE',
        error: '열려 있는 EG-Desk 캔버스 창이 없어 명령을 실행할 수 없습니다.',
      })
      return true
    }

    const reply = await dispatchSurfaceRpc(op, checked.payload)
    if (!reply.ok) {
      send(res, clampErrorStatus(reply.status), {
        ok: false,
        code: reply.code || undefined,
        reason: reply.reason || undefined,
        error: reply.error ? redactLocalPathsAndSecrets(reply.error) : 'Desk command failed',
      })
      return true
    }
    const safeResult = isPlainObject(reply.result) ? redactLiveInspectDeep(reply.result) : {}
    send(res, 200, { ...safeResult, ok: true })
    return true
  }

  handle.dispose = dispose
  handle.onClientClose = onClientClose
  handle.pendingCount = () => pending.size
  return handle
}
