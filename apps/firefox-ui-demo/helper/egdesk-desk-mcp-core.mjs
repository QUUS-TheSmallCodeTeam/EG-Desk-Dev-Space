/**
 * egdesk-desk-mcp-core.mjs
 *
 * Standalone JSON-RPC 2.0 MCP server (`egdesk-desk`) exposing the 7 native
 * Desk Canvas Choreography tools defined in
 * `EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md` §4:
 *   1. desk_inspect
 *   2. desk_arrange
 *   3. desk_connect
 *   4. desk_annotate
 *   5. desk_choreograph
 *   6. desk_resource_posture
 *   7. desk_audit_visual
 */

import { extractErrorText } from './egdesk-error-text.mjs'
import { maskSecrets } from './egdesk-secret-mask.mjs'
import { redactLocalPathsInSnippet, redactSensitiveText } from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'

export const DESK_MCP_PROTOCOL_VERSION = '2024-11-05'
export const DESK_MCP_SERVER_INFO = Object.freeze({
  name: 'egdesk-desk',
  version: '1.0.0',
})
export const DESK_DEFAULT_BRIDGE_PORT = 39218
const DESK_DEFAULT_FETCH_TIMEOUT_MS = 15000
const DESK_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const DESK_ARRANGE_MODES = new Set(['manual', 'storyline'])
const DESK_STORYLINE_TEMPLATES = new Set(['row', 'grid', 'hub-and-spoke', 'compare-pair', 'swimlane', 'hero-grid'])
const DESK_HERO_POSITIONS = new Set(['top', 'left'])

const ANSI_ESCAPE_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g
const CTRL_AND_BIDI_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
const BLOCKED_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function sanitizeDeskErrorText(raw, fallback = 'Bridge connection failed') {
  const text = typeof raw === 'string' ? raw : ''
  if (!text) return fallback
  let s = text.toWellFormed().replace(ANSI_ESCAPE_RE, '')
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
    .replace(ANSI_ESCAPE_RE, '')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._~+/=-]{12,})\b/gi, '[redacted]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/file:\/\/\/[^\s"'<>]+/gi, '[local-path]')
    .replace(/(?:\/Users\/|\/home\/|\/private\/(?:var|tmp)\/|[A-Za-z]:\\Users\\)[^\s"'<>|]+/g, '[local-path]')
    .replace(CTRL_AND_BIDI_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toWellFormed()
    .slice(0, 300)
}

function stripDangerousKeysDeep(val, depth = 0, maxDepth = 28, seen = new Set(), budget = { nodes: 0, maxNodes: 8192 }) {
  if (depth > maxDepth) return null
  if (val === null || typeof val !== 'object') return val
  if (seen.has(val)) return null
  if (budget.nodes >= budget.maxNodes) return null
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
    if (plainObject(val)) {
      const out = {}
      for (const [k, v] of Object.entries(val)) {
        if (BLOCKED_PROTO_KEYS.has(k)) continue
        if (v === undefined) continue
        if (budget.nodes >= budget.maxNodes) break
        out[k] = stripDangerousKeysDeep(v, depth + 1, maxDepth, seen, budget)
      }
      return out
    }
    return val
  } finally {
    seen.delete(val)
  }
}

function sanitizeDeskErrorValue(val, depth = 0, seen = new Set(), budget = { nodes: 0, maxNodes: 2048 }) {
  if (depth > 6) return null
  if (typeof val === 'string') return sanitizeDeskErrorText(val, '')
  if (typeof val === 'number' || typeof val === 'boolean' || val === null) return val
  if (typeof val !== 'object') return null
  if (seen.has(val) || budget.nodes >= budget.maxNodes) return null
  budget.nodes += 1
  seen.add(val)
  try {
    if (Array.isArray(val)) {
      const out = []
      const cap = Math.min(val.length, 32)
      for (let i = 0; i < cap; i += 1) {
        if (budget.nodes >= budget.maxNodes) break
        out.push(sanitizeDeskErrorValue(val[i], depth + 1, seen, budget))
      }
      return out
    }
    if (plainObject(val)) {
      const out = {}
      for (const [k, v] of Object.entries(val)) {
        if (BLOCKED_PROTO_KEYS.has(k) || v === undefined) continue
        if (budget.nodes >= budget.maxNodes) break
        out[k] = sanitizeDeskErrorValue(v, depth + 1, seen, budget)
      }
      return out
    }
    return null
  } finally {
    seen.delete(val)
  }
}

function sanitizeDeskErrorPayload(data, status) {
  if (!plainObject(data)) return { ok: false, status }
  const out = sanitizeDeskErrorValue(data, 0) || { ok: false, status }
  if (typeof data.error === 'string' && !out.error) out.error = 'Bridge connection failed'
  if (out.ok === undefined) out.ok = false
  return out
}

async function readBoundedDeskJson(res, maxBytes, signal) {
  const cap = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : DESK_MAX_RESPONSE_BYTES
  const body = res?.body
  if (typeof body?.getReader !== 'function') {
    if (typeof res?.text === 'function') {
      const text = await res.text()
      if (Buffer.byteLength(text, 'utf8') > cap) return { tooLarge: true, data: null }
      try { return { tooLarge: false, data: text ? JSON.parse(text) : null } } catch { return { tooLarge: false, data: null } }
    }
    try { return { tooLarge: false, data: await res.json() } } catch { return { tooLarge: false, data: null } }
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
      if (size > cap) return { tooLarge: true, data: null }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } finally {
    signal?.removeEventListener?.('abort', cancel)
    if (!complete) cancel()
    reader.releaseLock()
  }
  const text = Buffer.concat(chunks, size).toString('utf8')
  try { return { tooLarge: false, data: text ? JSON.parse(text) : null } } catch { return { tooLarge: false, data: null } }
}

function isLoopbackDeskOrigin(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:') return false
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) return false
    if (parsed.username || parsed.password) return false
    const port = Number(parsed.port)
    return Number.isInteger(port) && port >= 1024 && port <= 65535 && parsed.pathname === '/' && !parsed.search && !parsed.hash
  } catch {
    return false
  }
}

export function resolveDeskBridgeBaseUrl({ baseUrl = null, port = null, env = process.env } = {}) {
  if (typeof baseUrl === 'string' && baseUrl.trim()) {
    const normalized = `${baseUrl.trim().replace(/\/+$/, '')}/`
    if (!isLoopbackDeskOrigin(normalized)) {
      throw new TypeError(`EG-Desk bridge URL must be loopback http://127.0.0.1:<port> (got ${maskSecrets(baseUrl.slice(0, 80))})`)
    }
    return normalized.slice(0, -1)
  }
  const rawPort = port ?? env?.EGDESK_BRIDGE_PORT ?? env?.EGDESK_BRIEF_PORT ?? DESK_DEFAULT_BRIDGE_PORT
  const portStr = String(rawPort).trim()
  const parsed = /^\d{4,5}$/.test(portStr) ? Number(portStr) : NaN
  const safePort = Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535 ? parsed : DESK_DEFAULT_BRIDGE_PORT
  return `http://127.0.0.1:${safePort}`
}

export const DESK_MCP_TOOLS = Object.freeze([
  Object.freeze({
    name: 'desk_inspect',
    description: '현재 EG-Desk 보드의 열린 카드, 엔티티 프레임, 자석 커넥터, 시각 위젯, 카메라 줌, 빈 공간 좌표 스냅샷을 읽기 전용으로 조회합니다(PII/시크릿 자동 살균).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  }),
  Object.freeze({
    name: 'desk_arrange',
    description: '책상 위 실물 카드를 내용·흐름에 따라 배치/재배치하거나 Entity Frame을 생성·묶기·접기·펼치기합니다. 모든 변경은 undoGroupId로 묶여 사용자가 ⌘Z 1회로 원복할 수 있습니다.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        undoGroupId: { type: 'string', description: '동일한 ID로 묶인 연속 연출을 ⌘Z 1회로 일괄 되돌립니다.' },
        mode: {
          type: 'string',
          enum: ['manual', 'storyline'],
          description: '배치 모드(기본 manual; 편집 스토리라인 자동 배치 시 storyline)',
        },
        template: {
          type: 'string',
          enum: ['row', 'grid', 'hub-and-spoke', 'compare-pair', 'swimlane', 'hero-grid'],
          description: 'mode=storyline일 때 편집 스토리라인 템플릿',
        },
        cardIds: {
          type: 'array',
          maxItems: 32,
          items: { type: 'string' },
          description: 'mode=storyline일 때 순서대로 배치할 카드 ID 목록',
        },
        anchor: {
          description: '기준 카드/프레임 ID 문자열 또는 { x, y } 시작 좌표(선택)',
        },
        gap: {
          type: 'number',
          description: '카드 간 커넥터 통로 간격 px (16..240, 기본 48)',
        },
        columns: {
          type: 'integer',
          description: 'grid/hero-grid 열 수(1..12, 선택)',
        },
        heroPosition: {
          type: 'string',
          enum: ['top', 'left'],
          description: 'hero-grid 히어로 카드 위치(기본 top)',
        },
        laneMap: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'swimlane 템플릿용 cardId -> 레인/챕터 이름 매핑(선택)',
        },
        dryRun: {
          type: 'boolean',
          description: 'true이면 실제 보드 변경 없이 결정적 스토리라인 배치 계획만 반환합니다.',
        },
        items: {
          type: 'array',
          maxItems: 32,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              cardId: { type: 'string' },
              width: { type: 'number' },
              height: { type: 'number' },
              lane: { type: 'string' },
              chapter: { type: 'string' },
            },
          },
          description: 'dryRun/오프라인 계획용 카드 크기·레인 사양(선택)',
        },
        placements: {
          type: 'array',
          items: {
            type: 'object',
            required: ['cardId', 'x', 'y'],
            properties: {
              cardId: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
            },
          },
        },
        frames: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['create', 'bind', 'unbind', 'collapse', 'expand', 'remove'] },
              frameId: { type: 'string' },
              subjectId: { type: 'string' },
              label: { type: 'string' },
              layerDescription: { type: 'string' },
              cardIds: { type: 'array', items: { type: 'string' } },
              cardId: { type: 'string' },
            },
          },
        },
        openCards: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['browser', 'memo'] },
              url: { type: 'string' },
              text: { type: 'string' },
              geometry: { type: 'object' },
            },
          },
        },
      },
    },
  }),
  Object.freeze({
    name: 'desk_connect',
    description: '카드↔카드 또는 프레임↔프레임 사이에 의미 있는 자석 커넥터를 생성·수정·삭제합니다. 라벨 없는 무의미한 직렬 화살표는 차단됩니다.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['add', 'update', 'remove'], default: 'add' },
        id: { type: 'string' },
        from: { description: '출발 카드/프레임 ID 또는 { kind, id, side }' },
        to: { description: '도착 카드/프레임 ID 또는 { kind, id, side }' },
        label: { type: 'string', description: '1~3단어 전달물·인과 라벨 (예: "근거 자료", "승인 대기")' },
        state: { type: 'string', enum: ['idle', 'active', 'done', 'blocked'] },
        direction: { type: 'string', enum: ['forward', 'bidirectional'] },
        kind: { type: 'string', enum: ['causal', 'deliverable', 'reference', 'flow'] },
        undoGroupId: { type: 'string' },
      },
    },
  }),
  Object.freeze({
    name: 'desk_annotate',
    description: '책상 1급 시각 위젯 4종(compare/chart/diagram/approval), 메모 카드, 강조 영역(highlight), 화살표(arrow)를 생성합니다. 긴 문단 보고서(Text-Dump)는 자동 차단됩니다.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: ['widget', 'memo', 'highlight', 'arrow'] },
        id: { type: 'string' },
        spec: { type: 'object', description: 'kind=widget일 때 공용 위젯 사양({ widgetType: compare|chart|diagram|approval, ... })' },
        text: { type: 'string', description: 'kind=memo일 때 간결한 메모 본문' },
        label: { type: 'string' },
        geometry: {
          type: 'object',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
        },
        placementIntent: {
          type: 'object',
          additionalProperties: false,
          description: '보드 전체 지형을 고려한 맥락 배치 의도(앵커 기준 배치·중복 갱신 방지)',
          properties: {
            anchorIds: { type: 'array', maxItems: 16, items: { type: 'string' } },
            relation: { type: 'string', enum: ['auto', 'explain-anchor', 'explain-beside', 'compare-with', 'extend-flow', 'annotate-near', 'update-existing', 'standalone'] },
            topic: { type: 'string' },
            targetTitle: { type: 'string' },
            preferredSide: { type: 'string', enum: ['auto', 'right', 'below', 'left', 'above'] },
            minGap: { type: 'number' },
            updateExistingCandidate: { type: 'string' },
          },
        },
        autoAvoidOverlap: { type: 'boolean', description: '명시 좌표가 기존 카드와 겹칠 때 자동으로 인접 빈 공간으로 회피합니다.' },
        undoGroupId: { type: 'string' },
      },
    },
  }),
  Object.freeze({
    name: 'desk_choreograph',
    description: '책상 위 실제 대상(카드·프레임)을 순서대로 따라가는 옵트인 Storyline을 등록합니다. 카메라를 강제 이동하지 않으며 사용자가 [흐름 따라가기 ▶]를 누를 때만 재생됩니다.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['steps'],
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          items: {
            type: 'object',
            required: ['targetId'],
            properties: {
              targetId: { type: 'string' },
              targetKind: { type: 'string', enum: ['auto', 'card', 'frame'] },
              zoom: { type: 'string', enum: ['macro', 'meso', 'micro'] },
              caption: { type: 'string' },
            },
          },
        },
      },
    },
  }),
  Object.freeze({
    name: 'desk_resource_posture',
    description: '현재 호스트 부하(macOS vm_stat 활성 메모리), AI 구독 쿼터와 유료 크레딧의 잔여율·초기화 시각을 읽기 전용으로 조회합니다.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  }),
  Object.freeze({
    name: 'desk_audit_visual',
    description: '보드 위 시각 위젯·카드의 2계층(Layer A DOM/SVG 기하 겹침·오버플로 + Layer B Decision Model 블라인드 요소 품질) 자가검수를 실행합니다.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        cardId: { type: 'string', description: '검수할 단일 카드 ID' },
        cardIds: { type: 'array', maxItems: 24, items: { type: 'string' }, description: '검수할 카드 ID 목록(최대 24개)' },
        goal: { type: 'string', description: '시각화 목표' },
        evidenceItems: { type: 'array', maxItems: 48, items: { type: 'string' }, description: '근거 사실 목록' },
        topographySummary: { type: 'object', description: '보드 배치 지형 요약(선택)' },
        layoutPhotoSummary: { type: 'string', description: '레이아웃 스냅샷 요약 또는 이미지 데이터 URL(선택)' },
        runDecisionAudit: { type: 'boolean', description: 'Layer B Decision Model 검수 실행 여부(기본 true)' },
        strictAlignment: { type: 'boolean', description: 'true이면 줄이 조금 어긋난 카드도 결함으로 셉니다' },
      },
    },
  }),
])

const plainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const jsonRpcId = value =>
  (typeof value === 'string' && value.length <= 300) || Number.isSafeInteger(value) ? value : undefined

function okResult(id, result) {
  return { jsonrpc: '2.0', id, result }
}

function errResult(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function toolContent(payload, { isError = false } = {}) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

export function createDeskMcpServer({
  baseUrl = null,
  port = null,
  env = process.env,
  fetchImpl = fetch,
  timeoutMs = DESK_DEFAULT_FETCH_TIMEOUT_MS,
  maxResponseBytes = DESK_MAX_RESPONSE_BYTES,
  vpcId = null,
  vpcLeaseRevision = null,
} = {}) {
  const origin = resolveDeskBridgeBaseUrl({ baseUrl, port, env })
  const effectiveTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DESK_DEFAULT_FETCH_TIMEOUT_MS
  const effectiveMaxBytes = Number.isSafeInteger(maxResponseBytes) && maxResponseBytes > 0 ? maxResponseBytes : DESK_MAX_RESPONSE_BYTES
  const hasExplicitVpcId = vpcId !== null && vpcId !== undefined
  const envVpcId = typeof env?.EGDESK_VPC_ID === 'string' && env.EGDESK_VPC_ID.trim() ? env.EGDESK_VPC_ID : null
  const rawVpcId = hasExplicitVpcId ? vpcId : envVpcId
  let effectiveVpcId = null
  if (rawVpcId !== null && rawVpcId !== undefined) {
    const cleaned = String(rawVpcId).trim().replace(/[\r\n\u0000-\u001f\u007f]/g, '').slice(0, 128)
    // Fail-closed: if a caller explicitly passed a malformed/blank vpcId option, never silently escalate to owner.
    if (cleaned) effectiveVpcId = cleaned
    else if (hasExplicitVpcId && rawVpcId !== '') effectiveVpcId = '<invalid>'
  }
  const hasExplicitVpcRev = vpcLeaseRevision !== null && vpcLeaseRevision !== undefined
  const envVpcRev = typeof env?.EGDESK_VPC_LEASE_REVISION === 'string' && env.EGDESK_VPC_LEASE_REVISION.trim()
    ? env.EGDESK_VPC_LEASE_REVISION
    : null
  const rawVpcRev = hasExplicitVpcRev ? vpcLeaseRevision : envVpcRev
  let effectiveVpcLeaseRevision = null
  if (rawVpcRev !== null && rawVpcRev !== undefined) {
    const revStr = String(rawVpcRev).trim().replace(/[\r\n\u0000-\u001f\u007f]/g, '').slice(0, 64)
    if (revStr !== '') effectiveVpcLeaseRevision = revStr
    else if (hasExplicitVpcRev && rawVpcRev !== '') effectiveVpcLeaseRevision = '<invalid>'
  }

  async function bridgeFetch(path, { method = 'GET', body = null, signal = null } = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('Bridge request timed out')), effectiveTimeoutMs)
    timer.unref?.()
    const onAbort = () => controller.abort(signal?.reason || new Error('Bridge request aborted'))
    if (signal?.aborted) {
      onAbort()
    } else {
      signal?.addEventListener?.('abort', onAbort, { once: true })
    }
    try {
      const res = await fetchImpl(`${origin}${path}`, {
        method,
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Origin: origin,
          'Sec-Fetch-Site': 'same-origin',
          ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
          ...(effectiveVpcId ? { 'X-EGDesk-VPC-Id': effectiveVpcId } : {}),
          ...(effectiveVpcId && effectiveVpcLeaseRevision !== null ? { 'X-EGDesk-VPC-Lease-Revision': effectiveVpcLeaseRevision } : {}),
        },
        ...(body !== null ? { body: JSON.stringify(body) } : {}),
      })
      const read = await readBoundedDeskJson(res, effectiveMaxBytes, controller.signal)
      if (read.tooLarge) {
        return {
          status: 502,
          ok: false,
          data: { ok: false, code: 'EGDESK_BRIDGE_RESPONSE_TOO_LARGE', error: `Bridge response exceeded maximum size (${effectiveMaxBytes} bytes)` },
        }
      }
      return { status: res.status, ok: res.ok, data: read.data }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
    }
  }

  async function callTool(name, args = {}, { signal = null } = {}) {
    const replyFrom = res => toolContent(res.ok ? (res.data || { ok: true, status: res.status }) : sanitizeDeskErrorPayload(res.data, res.status), { isError: !res.ok })
    const safeArgs = plainObject(args) ? (stripDangerousKeysDeep(args, 0, 28) || {}) : {}
    try {
      if (name === 'desk_inspect') {
        return replyFrom(await bridgeFetch('/v1/desk/inspect', { signal }))
      }
      if (name === 'desk_arrange') {
        if (safeArgs.mode !== undefined && (typeof safeArgs.mode !== 'string' || !DESK_ARRANGE_MODES.has(safeArgs.mode))) {
          return toolContent({ ok: false, error: 'mode must be manual or storyline' }, { isError: true })
        }
        if (safeArgs.template !== undefined) {
          if (typeof safeArgs.template !== 'string' || !DESK_STORYLINE_TEMPLATES.has(safeArgs.template.trim().toLowerCase())) {
            return toolContent({ ok: false, error: 'template must be one of row, grid, hub-and-spoke, compare-pair, swimlane, hero-grid' }, { isError: true })
          }
          if (safeArgs.mode !== 'storyline') {
            return toolContent({ ok: false, error: 'template requires mode: "storyline"' }, { isError: true })
          }
        }
        if (safeArgs.heroPosition !== undefined && (typeof safeArgs.heroPosition !== 'string' || !DESK_HERO_POSITIONS.has(safeArgs.heroPosition))) {
          return toolContent({ ok: false, error: 'heroPosition must be top or left' }, { isError: true })
        }
        if (safeArgs.cardIds !== undefined) {
          if (!Array.isArray(safeArgs.cardIds) || safeArgs.cardIds.length > 32) {
            return toolContent({ ok: false, error: 'cardIds must be an array of at most 32 card IDs' }, { isError: true })
          }
          for (const cid of safeArgs.cardIds) {
            if (typeof cid !== 'string' || !cid.trim() || cid.trim().length > 96 || BLOCKED_PROTO_KEYS.has(cid.trim().toLowerCase())) {
              return toolContent({ ok: false, error: 'cardIds contains an invalid card ID' }, { isError: true })
            }
          }
        }
        return replyFrom(await bridgeFetch('/v1/desk/arrange', { method: 'POST', body: safeArgs, signal }))
      }
      if (name === 'desk_connect') {
        return replyFrom(await bridgeFetch('/v1/desk/connect', { method: 'POST', body: safeArgs, signal }))
      }
      if (name === 'desk_annotate') {
        return replyFrom(await bridgeFetch('/v1/desk/annotate', { method: 'POST', body: safeArgs, signal }))
      }
      if (name === 'desk_choreograph') {
        return replyFrom(await bridgeFetch('/v1/desk/choreograph', { method: 'POST', body: safeArgs, signal }))
      }
      if (name === 'desk_resource_posture') {
        return replyFrom(await bridgeFetch('/v1/resource-utilization', { signal }))
      }
      if (name === 'desk_audit_visual') {
        if (safeArgs.cardIds !== undefined && safeArgs.cardIds !== null) {
          if (!Array.isArray(safeArgs.cardIds) || safeArgs.cardIds.length > 24) {
            return toolContent({ ok: false, error: 'cardIds must be an array of at most 24 card IDs' }, { isError: true })
          }
          for (const cid of safeArgs.cardIds) {
            if (typeof cid !== 'string' || !cid.trim() || cid.trim().length > 96 || BLOCKED_PROTO_KEYS.has(cid.trim().toLowerCase())) {
              return toolContent({ ok: false, error: 'cardIds contains an invalid card ID' }, { isError: true })
            }
          }
        }
        if (safeArgs.cardId !== undefined && safeArgs.cardId !== null) {
          if (typeof safeArgs.cardId !== 'string' || !safeArgs.cardId.trim() || safeArgs.cardId.trim().length > 96 || BLOCKED_PROTO_KEYS.has(safeArgs.cardId.trim().toLowerCase())) {
            return toolContent({ ok: false, error: 'cardId must be a valid non-empty string' }, { isError: true })
          }
        }
        return replyFrom(await bridgeFetch('/v1/desk/visual-audit', { method: 'POST', body: safeArgs, signal }))
      }
      return toolContent({ ok: false, error: `Unknown tool: ${sanitizeDeskErrorText(String(name)).slice(0, 64)}` }, { isError: true })
    } catch (err) {
      return toolContent({ ok: false, error: sanitizeDeskErrorText(extractErrorText(err)) }, { isError: true })
    }
  }

  async function handleMessage(msg, { signal = null } = {}) {
    if (!plainObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return errResult(jsonRpcId(msg?.id) ?? null, -32600, 'Invalid JSON-RPC 2.0 request')
    }
    const id = jsonRpcId(msg.id)
    if (id === undefined) return null
    const { method, params } = msg

    if (method === 'initialize') {
      return okResult(id, {
        protocolVersion: DESK_MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: DESK_MCP_SERVER_INFO,
      })
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return null
    }
    if (method === 'ping') {
      return okResult(id, {})
    }
    if (method === 'tools/list') {
      return okResult(id, { tools: DESK_MCP_TOOLS })
    }
    if (method === 'tools/call') {
      const paramsObj = plainObject(params) ? params : null
      if (!paramsObj || typeof paramsObj.name !== 'string' || !paramsObj.name) {
        return errResult(id, -32602, 'tools/call requires params.name')
      }
      if (paramsObj.arguments !== undefined && !plainObject(paramsObj.arguments)) {
        return errResult(id, -32602, 'params.arguments must be an object')
      }
      const result = await callTool(paramsObj.name, paramsObj.arguments || {}, { signal })
      return okResult(id, result)
    }
    return errResult(id, -32601, `Method not found: ${sanitizeDeskErrorText(method).slice(0, 64)}`)
  }

  return {
    handleMessage,
    callTool,
    tools: DESK_MCP_TOOLS,
    baseUrl: origin,
  }
}
