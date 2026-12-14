// Unified single-tool MCP (Model Context Protocol, JSON-RPC 2.0) server core for EG-Desk.
//
// Exposes exactly ONE MCP tool (`egdesk`) in `tools/list`.
// - First call without `action` acts as a prompt/guidance hook: reads live sanitized
//   context from the local EG-Desk bridge (board, visible cards, selected cards,
//   ongoing work — explicitly reporting anything unavailable), loads EG-Desk working
//   rules directly from existing repository docs/SKILL.md, returns the catalog of
//   available actions with their `argsSchema`, and issues a per-session `sessionToken`.
// - Server-side ordering enforcement: any `action` call before the initial action-less
//   guidance call is rejected (`GUIDANCE_REQUIRED`). Unknown actions, mismatched
//   session tokens, and schema-invalid `args` are rejected with the expected schema.
// - Action execution delegates directly to existing MCP cores without duplicating
//   handler logic:
//     * `egdesk-desk-mcp-core.mjs` (6 `desk_*` tools)
//     * `antigravity-card-mcp-server.mjs` (2 `egdesk_*_card(s)` read-only tools)
//     * `egdesk-brief-mcp-core.mjs` (8 `egdesk_*_brief` / context / utilization tools)
//
// Security boundaries:
//   - Loopback HTTP only (`127.0.0.1` / `localhost` / `[::1]`).
//   - Never reads/prints secrets, never writes global configs, bounded HTTP timeouts.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  ANTIGRAVITY_CARD_MCP_TOOLS,
  createAntigravityCardMcpServer,
  createEgdeskReadOnlyCardReader,
} from './antigravity-card-mcp-server.mjs'
import {
  createHttpMcpForwarder,
  isLoopbackMcpUrl,
} from './antigravity-card-mcp-stdio.mjs'
import {
  BRIEF_MCP_TOOLS,
  createBriefMcpServer,
  resolveBriefBridgeOrigin,
} from './egdesk-brief-mcp-core.mjs'
import {
  DESK_MCP_TOOLS,
  createDeskMcpServer,
} from './egdesk-desk-mcp-core.mjs'
import {
  SENSITIVE_EMAIL_RE,
  redactLocalPathsInSnippet,
  redactSensitiveText,
} from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'

// 임시 이름: 단일 진입점 MCP 서버 상수 및 식별자
export const EGDESK_SINGLE_TOOL_MCP_FLAG = 'EGDESK_SINGLE_TOOL_MCP' // 임시 이름
export function isSingleToolMcpEnabled(env = process.env) { // 임시 이름
  return !['off', '0', 'false', 'no', 'disabled'].includes(
    String(env?.[EGDESK_SINGLE_TOOL_MCP_FLAG] ?? '').trim().toLowerCase(),
  )
}

export const EGDESK_UNIFIED_MCP_SERVER_NAME = 'egdesk' // 임시 이름
export const EGDESK_UNIFIED_MCP_SERVER_VERSION = '1.0.0' // 임시 이름
export const EGDESK_UNIFIED_MCP_TOOL_NAME = 'egdesk' // 임시 이름
export const EGDESK_UNIFIED_MCP_PROTOCOL_VERSIONS = Object.freeze([ // 임시 이름
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
])

export const EGDESK_UNIFIED_MCP_INSTRUCTIONS = // 임시 이름
  '먼저 egdesk 도구를 action 없이 호출({})하여 현재 EG-Desk 상황(보드·보이는 카드·선택 카드·진행 중 작업), EG-Desk 작업 규칙, 사용 가능한 action 목록과 args 스키마, 세션 토큰을 받으세요. 지침을 받기 전에 다른 action을 호출하면 서버가 거절합니다.'

export const EGDESK_UNIFIED_MCP_TOOL = Object.freeze({ // 임시 이름
  name: EGDESK_UNIFIED_MCP_TOOL_NAME,
  description:
    'EG-Desk 단일 진입점 도구. 첫 호출에서는 action 없이 호출({})해 현재 EG-Desk 상황 요약, 작업 규칙, 사용 가능한 action 목록·args 스키마, 세션 토큰을 받으세요. 이후 호출에서 { action, args, sessionToken } 형태로 Desk/Card/Brief 작업을 실행합니다.',
  inputSchema: Object.freeze({
    type: 'object',
    additionalProperties: false,
    properties: Object.freeze({
      action: Object.freeze({
        type: 'string',
        description:
          '첫 호출에서는 생략하세요(지침·현재 상황·action 스키마·세션 토큰 반환). 이후 호출에서는 지침에 안내된 action 이름을 지정합니다.',
      }),
      args: Object.freeze({
        type: 'object',
        description: '선택한 action의 argsSchema에 맞는 인자 객체.',
      }),
      sessionToken: Object.freeze({
        type: 'string',
        description: '첫 action 없는 호출에서 받은 세션 토큰(전달 시 서버가 일치 여부를 검증).',
      }),
    }),
  }),
})

export const EGDESK_UNIFIED_MCP_TOOLS = Object.freeze([EGDESK_UNIFIED_MCP_TOOL]) // 임시 이름

const JSONRPC = '2.0'
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INVALID_REQUEST = -32600
const DEFAULT_TIMEOUT_MS = 4000

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(HERE, '..')

const DOC_RULE_SOURCES = Object.freeze([ // 임시 이름
  Object.freeze({
    id: 'desk-briefing-skill',
    relPath: 'docs/skills/egdesk-desk-briefing/SKILL.md',
    absPath: path.resolve(APP_ROOT, 'docs', 'skills', 'egdesk-desk-briefing', 'SKILL.md'),
  }),
  Object.freeze({
    id: 'briefing-principle-design',
    relPath: 'docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md',
    absPath: path.resolve(APP_ROOT, 'docs', 'design', 'EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md'),
  }),
  Object.freeze({
    id: 'visual-brief-skill',
    relPath: 'docs/skills/egdesk-visual-brief/SKILL.md',
    absPath: path.resolve(APP_ROOT, 'docs', 'skills', 'egdesk-visual-brief', 'SKILL.md'),
  }),
])

const plainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const jsonRpcId = value =>
  (typeof value === 'string' && value.length <= 300) || Number.isSafeInteger(value) ? value : undefined

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  if (a.length !== b.length || a.length === 0) return false
  return timingSafeEqual(a, b)
}

function sanitizeText(raw, maxLen = 200) {
  if (typeof raw !== 'string') return ''
  let s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ')
  try {
    s = redactLocalPathsInSnippet(s)
    const redacted = redactSensitiveText(s, {
      placeholder: '[redacted]',
      includePrivateKeys: false,
      includeKeyValues: false,
      includePii: false,
      preserveBearerPrefix: false,
    })
    s = typeof redacted === 'string' ? redacted : (typeof redacted?.text === 'string' ? redacted.text : s)
  } catch {}
  return s
    .replace(SENSITIVE_EMAIL_RE, '[email]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

function extractMarkdownSection(markdown, headingPrefix) {
  if (typeof markdown !== 'string' || !markdown) return ''
  const lines = markdown.split(/\r?\n/)
  const levelMatch = /^(#{1,6})\s/.exec(headingPrefix)
  const level = levelMatch ? levelMatch[1].length : 2
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith(headingPrefix)) {
      start = i
      break
    }
  }
  if (start === -1) return ''
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#{1,6})\s/.exec(lines[i].trim())
    if (m && m[1].length <= level) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n').trim()
}

function extractFirstBlockquote(markdown) {
  if (typeof markdown !== 'string' || !markdown) return ''
  const lines = markdown.split(/\r?\n/)
  const out = []
  let inQuote = false
  for (const line of lines) {
    if (line.trim().startsWith('>')) {
      inQuote = true
      out.push(line.trim().replace(/^>\s?/, ''))
    } else if (inQuote) {
      break
    }
  }
  return out.join(' ').trim()
}

/**
 * Load EG-Desk working rules directly from existing repository SKILL.md and design docs.
 * Never invents rules; reports any unreadable source explicitly.
 */
export function loadEgdeskWorkingRules({ readFile = readFileSync } = {}) { // 임시 이름
  const docs = {}
  const unreadableSources = []
  const sources = []

  for (const src of DOC_RULE_SOURCES) {
    try {
      docs[src.id] = readFile(src.absPath, 'utf8')
      sources.push(src.relPath)
    } catch {
      docs[src.id] = ''
      unreadableSources.push(src.relPath)
    }
  }

  const sections = []
  const deskSkill = docs['desk-briefing-skill']
  const designDoc = docs['briefing-principle-design']
  const visualBriefSkill = docs['visual-brief-skill']

  const selfGate = extractMarkdownSection(deskSkill, '## 3-Question Self-Gate')
  if (selfGate) {
    sections.push({
      source: 'docs/skills/egdesk-desk-briefing/SKILL.md',
      title: '3-Question Self-Gate',
      text: selfGate,
    })
  }

  const spatialPrinciples = extractMarkdownSection(deskSkill, '## Figma-Style Spatial Design Principles')
  if (spatialPrinciples) {
    sections.push({
      source: 'docs/skills/egdesk-desk-briefing/SKILL.md',
      title: 'Figma-Style Spatial Design Principles',
      text: spatialPrinciples,
    })
  }

  const fiveCommandments = extractMarkdownSection(designDoc, '### 브리핑 원리 5계명')
  if (fiveCommandments) {
    sections.push({
      source: 'docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md',
      title: '브리핑 원리 5계명',
      text: fiveCommandments,
    })
  }

  const sunsetNotice = extractFirstBlockquote(visualBriefSkill)
  if (sunsetNotice) {
    sections.push({
      source: 'docs/skills/egdesk-visual-brief/SKILL.md',
      title: 'Visual Brief Sunset Notice',
      text: sunsetNotice,
    })
  }

  sections.push({
    source: 'helper/antigravity-card-mcp-server.mjs',
    title: 'Read-Only Card Tools Boundary',
    text: 'egdesk_list_cards and egdesk_read_card are strictly read-only: they never click, type, navigate, or modify any card.',
  })

  return {
    sources,
    ...(unreadableSources.length > 0 ? { unreadableSources } : {}),
    sections,
  }
}

/**
 * Build the unified action catalog directly from existing MCP tool definitions
 * without duplicating schemas or handler code.
 */
export function buildUnifiedActionCatalog() { // 임시 이름
  const entries = []
  const byName = new Map()

  const registerGroup = (tools, group, extra = {}) => {
    for (const tool of tools) {
      if (!tool?.name || byName.has(tool.name)) continue
      const entry = Object.freeze({
        action: tool.name,
        group,
        ...extra,
        description: tool.description || '',
        argsSchema: tool.inputSchema || { type: 'object', properties: {} },
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      })
      entries.push(entry)
      byName.set(tool.name, entry)
    }
  }

  // Primary native Desk canvas tools first, then read-only Card tools, then legacy Brief tools.
  registerGroup(DESK_MCP_TOOLS, 'desk')
  registerGroup(ANTIGRAVITY_CARD_MCP_TOOLS, 'card')
  registerGroup(BRIEF_MCP_TOOLS, 'brief', { legacy: true })

  return {
    list: Object.freeze(entries),
    byName,
  }
}

/**
 * Validate `args` against a JSON Schema subset used by the existing MCP tools.
 * Returns `{ ok: true }` or `{ ok: false, errors: string[] }`.
 */
export function validateArgsAgainstSchema(value, schema, pathLabel = 'args') { // 임시 이름
  const errors = []

  const check = (val, sch, p) => {
    if (!plainObject(sch)) return

    if (sch.type === 'object') {
      if (!plainObject(val)) {
        errors.push(`${p} must be a plain object`)
        return
      }
      if (Array.isArray(sch.required)) {
        for (const reqKey of sch.required) {
          if (!Object.hasOwn(val, reqKey) || val[reqKey] === undefined) {
            errors.push(`${p}.${reqKey} is required`)
          }
        }
      }
      const props = plainObject(sch.properties) ? sch.properties : null
      if (sch.additionalProperties === false) {
        for (const key of Object.keys(val)) {
          if (!props || !Object.hasOwn(props, key)) {
            errors.push(`${p}.${key} is not an allowed property`)
          }
        }
      }
      if (props) {
        for (const [key, propSchema] of Object.entries(props)) {
          if (!Object.hasOwn(val, key) || val[key] === undefined) continue
          check(val[key], propSchema, `${p}.${key}`)
        }
      }
      return
    }

    if (sch.type === 'array') {
      if (!Array.isArray(val)) {
        errors.push(`${p} must be an array`)
        return
      }
      if (typeof sch.minItems === 'number' && val.length < sch.minItems) {
        errors.push(`${p} must contain at least ${sch.minItems} item(s)`)
      }
      if (typeof sch.maxItems === 'number' && val.length > sch.maxItems) {
        errors.push(`${p} must contain at most ${sch.maxItems} item(s)`)
      }
      if (plainObject(sch.items)) {
        for (let i = 0; i < val.length; i++) {
          check(val[i], sch.items, `${p}[${i}]`)
        }
      }
      return
    }

    if (sch.type === 'string') {
      if (typeof val !== 'string') {
        errors.push(`${p} must be a string`)
        return
      }
      if (Array.isArray(sch.enum) && !sch.enum.includes(val)) {
        errors.push(`${p} must be one of: ${sch.enum.join(', ')}`)
      }
      return
    }

    if (sch.type === 'integer') {
      if (!Number.isSafeInteger(val)) {
        errors.push(`${p} must be an integer`)
        return
      }
      if (typeof sch.minimum === 'number' && val < sch.minimum) {
        errors.push(`${p} must be >= ${sch.minimum}`)
      }
      if (typeof sch.maximum === 'number' && val > sch.maximum) {
        errors.push(`${p} must be <= ${sch.maximum}`)
      }
      return
    }

    if (sch.type === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        errors.push(`${p} must be a finite number`)
        return
      }
      if (typeof sch.minimum === 'number' && val < sch.minimum) {
        errors.push(`${p} must be >= ${sch.minimum}`)
      }
      if (typeof sch.maximum === 'number' && val > sch.maximum) {
        errors.push(`${p} must be <= ${sch.maximum}`)
      }
      return
    }

    if (sch.type === 'boolean') {
      if (typeof val !== 'boolean') {
        errors.push(`${p} must be a boolean`)
      }
      return
    }

    if (Array.isArray(sch.enum) && !sch.enum.includes(val)) {
      errors.push(`${p} must be one of: ${sch.enum.join(', ')}`)
    }
  }

  check(value, schema, pathLabel)
  return errors.length === 0 ? { ok: true, errors: [] } : { ok: false, errors }
}

function toolOk(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  }
}

function toolError(code, message, extra = {}) {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            ok: false,
            error: {
              code,
              message,
              ...extra,
            },
          },
          null,
          2,
        ),
      },
    ],
  }
}

function enrichErrorWithSchema(result, actionEntry) {
  if (!result || result.isError !== true || !Array.isArray(result.content) || result.content.length === 0) {
    return result
  }
  const first = result.content[0]
  if (first?.type !== 'text' || typeof first.text !== 'string') return result
  try {
    const parsed = JSON.parse(first.text)
    if (plainObject(parsed) && !Object.hasOwn(parsed, 'argsSchema')) {
      const enriched = {
        ...parsed,
        action: actionEntry.action,
        argsSchema: actionEntry.argsSchema,
      }
      return {
        ...result,
        content: [{ type: 'text', text: JSON.stringify(enriched, null, 2) }, ...result.content.slice(1)],
      }
    }
  } catch {}
  return result
}

async function fetchBridgeJson({
  origin,
  pathname,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal = null,
}) {
  const url = `${origin}${pathname}`
  const signals = [AbortSignal.timeout(timeoutMs)]
  if (signal) signals.push(signal)
  const combined = signals.length === 1 ? signals[0] : AbortSignal.any(signals)

  let response
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Origin: origin,
        'Sec-Fetch-Site': 'same-origin',
      },
      signal: combined,
    })
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    return {
      ok: false,
      networkError: true,
      code: timedOut ? 'EGDESK_BRIDGE_TIMEOUT' : 'EGDESK_BRIDGE_UNREACHABLE',
      message: timedOut
        ? `Timed out reaching EG-Desk bridge at ${origin} after ${timeoutMs}ms.`
        : `Could not connect to EG-Desk bridge at ${origin}.`,
    }
  }

  let data = null
  const text = await response.text()
  if (text) {
    try { data = JSON.parse(text) } catch { data = null }
  }
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      code: data?.code || `HTTP_${response.status}`,
      message: data?.error || `EG-Desk bridge returned HTTP ${response.status}`,
      data,
    }
  }
  return { ok: true, status: response.status, data }
}

function summarizeBridgeContext({ origin, inspectRes, briefCtxRes, deskCurrentRes, screenRes, stateRes, resourceRes }) {
  const responses = [inspectRes, briefCtxRes, deskCurrentRes, screenRes, stateRes, resourceRes]
  const anyReachable = responses.some(r => r && !r.networkError)

  if (!anyReachable) {
    const reason = inspectRes?.code || briefCtxRes?.code || 'EGDESK_BRIDGE_UNREACHABLE'
    return {
      bridgeOrigin: origin,
      reachable: false,
      status: 'unreachable',
      note: `EG-Desk 브리지(${origin})에 연결할 수 없어 현재 보드, 보이는 카드, 선택 카드, 진행 중 작업을 읽지 못했습니다(${reason}). EG-Desk 실행 여부나 EGDESK_BRIDGE_PORT를 확인하세요.`,
      board: null,
      boardRead: false,
      visibleCards: [],
      visibleCardsCount: 0,
      visibleCardsRead: false,
      selectedCards: [],
      selectedCardsRead: false,
      ongoingWork: null,
      ongoingWorkRead: false,
      unavailable: [
        { field: 'board', reason },
        { field: 'visibleCards', reason },
        { field: 'selectedCards', reason },
        { field: 'ongoingWork', reason },
      ],
    }
  }

  const unavailable = []
  const inspectData = inspectRes?.ok && plainObject(inspectRes.data) ? inspectRes.data : null
  const briefCtxData = briefCtxRes?.ok && plainObject(briefCtxRes.data) ? briefCtxRes.data : null
  const deskState = deskCurrentRes?.ok && plainObject(deskCurrentRes.data?.state) ? deskCurrentRes.data.state : null
  const screenSnap = screenRes?.ok && plainObject(screenRes.data?.snapshot) ? screenRes.data.snapshot : null
  const stateData = stateRes?.ok && plainObject(stateRes.data) ? stateRes.data : null
  const resourceData = resourceRes?.ok && plainObject(resourceRes.data) ? resourceRes.data : null

  // 1) Board
  let board = null
  if (plainObject(briefCtxData?.board) && (briefCtxData.board.id || briefCtxData.board.title)) {
    board = {
      id: typeof briefCtxData.board.id === 'string' ? sanitizeText(briefCtxData.board.id, 128) || null : null,
      title: sanitizeText(briefCtxData.board.title || '', 120),
    }
  } else if (plainObject(inspectData?.board) && (inspectData.board.id || inspectData.board.title)) {
    board = {
      id: typeof inspectData.board.id === 'string' ? sanitizeText(inspectData.board.id, 128) || null : null,
      title: sanitizeText(inspectData.board.title || '', 120),
    }
  } else if (typeof screenSnap?.activeBoard === 'string' && screenSnap.activeBoard.trim()) {
    board = { id: null, title: sanitizeText(screenSnap.activeBoard, 120) }
  } else if (deskState) {
    const id = sanitizeText(deskState.activeBoardId || deskState.agenda?.id || deskState.desk?.activeAgendaId || '', 128) || null
    const title = sanitizeText(deskState.agenda?.title || deskState.activeBoardTitle || '', 120)
    if (id || title) board = { id, title }
  }
  const boardRead = Boolean(board || briefCtxData || inspectData || deskState || screenSnap)
  if (!boardRead) {
    unavailable.push({ field: 'board', reason: '보드 정보를 제공하는 브리지 응답을 읽지 못했습니다.' })
  }

  // 2) Visible cards (merge across inspect, screen snapshot, brief context, desk current)
  const cardById = new Map()
  const upsertCard = (rawId, entry) => {
    const cardId = sanitizeText(String(rawId || ''), 160)
    if (!cardId) return
    const prev = cardById.get(cardId) || { cardId, kind: 'card', title: '' }
    const next = {
      cardId,
      kind: sanitizeText(entry.kind || prev.kind || 'card', 40) || 'card',
      title: sanitizeText(entry.title || prev.title || '', 140),
      ...(entry.host || prev.host ? { host: sanitizeText(entry.host || prev.host, 120) } : {}),
      ...(entry.selected === true || prev.selected === true ? { selected: true } : {}),
      ...(entry.focused === true || prev.focused === true ? { focused: true } : {}),
      ...(entry.collapsed === true || prev.collapsed === true ? { collapsed: true } : {}),
    }
    cardById.set(cardId, next)
  }

  if (Array.isArray(inspectData?.cards)) {
    for (const c of inspectData.cards.slice(0, 60)) {
      if (!plainObject(c)) continue
      upsertCard(c.id ?? c.cardId, {
        kind: c.kind || c.type,
        title: c.title,
        host: c.host,
        selected: c.selected === true,
        focused: c.focused === true,
        collapsed: c.collapsed === true,
      })
    }
  }
  if (Array.isArray(screenSnap?.windows)) {
    for (const w of screenSnap.windows.slice(0, 60)) {
      if (!plainObject(w)) continue
      upsertCard(w.id, {
        kind: w.kind,
        title: w.title,
        selected: w.selected === true,
        focused: w.focused === true,
      })
    }
  }
  if (Array.isArray(briefCtxData?.cards)) {
    for (const c of briefCtxData.cards.slice(0, 60)) {
      if (!plainObject(c)) continue
      upsertCard(c.cardId ?? c.id, {
        kind: c.kind || c.type,
        title: c.title,
        host: c.host,
        selected: c.selected === true,
        focused: c.focused === true,
      })
    }
  }
  if (Array.isArray(deskState?.cards)) {
    for (const c of deskState.cards.slice(0, 60)) {
      if (!plainObject(c)) continue
      upsertCard(c.id, {
        kind: c.type || c.kind,
        title: c.title || c.label || c.name || c.runtimeState?.title || '',
      })
    }
  }

  const visibleCards = [...cardById.values()].slice(0, 60)
  const visibleCardsRead = Boolean(inspectData || screenSnap || briefCtxData || deskState)
  if (!visibleCardsRead) {
    unavailable.push({ field: 'visibleCards', reason: '보이는 카드 목록을 제공하는 브리지 응답을 읽지 못했습니다.' })
  }

  // 3) Selected cards
  const selectedIds = new Set()
  const addSelectedId = raw => {
    const id = sanitizeText(String(raw || ''), 160)
    if (id) selectedIds.add(id)
  }
  for (const card of visibleCards) {
    if (card.selected || card.focused) addSelectedId(card.cardId)
  }
  if (Array.isArray(inspectData?.selectedCardIds)) {
    for (const id of inspectData.selectedCardIds) addSelectedId(id)
  }
  if (inspectData?.selectedCardId) addSelectedId(inspectData.selectedCardId)
  if (inspectData?.activeCardId) addSelectedId(inspectData.activeCardId)
  if (Array.isArray(deskState?.desk?.selectedCardIds)) {
    for (const id of deskState.desk.selectedCardIds) addSelectedId(id)
  }
  if (deskState?.desk?.activeCardId) addSelectedId(deskState.desk.activeCardId)
  if (Array.isArray(deskState?.selectedCardIds)) {
    for (const id of deskState.selectedCardIds) addSelectedId(id)
  }
  if (Array.isArray(briefCtxData?.selectedCardIds)) {
    for (const id of briefCtxData.selectedCardIds) addSelectedId(id)
  }
  if (briefCtxData?.selectedCardId) addSelectedId(briefCtxData.selectedCardId)

  const selectedCards = [...selectedIds].map(cardId => {
    const match = cardById.get(cardId)
    return {
      cardId,
      kind: match?.kind || null,
      title: match?.title || '',
    }
  })

  const hasSelectionSource = Boolean(
    screenSnap
    || deskState
    || (inspectData && (
      Object.hasOwn(inspectData, 'selectedCardId')
      || Object.hasOwn(inspectData, 'selectedCardIds')
      || Object.hasOwn(inspectData, 'activeCardId')
      || selectedCards.length > 0
    ))
    || (briefCtxData && (
      Object.hasOwn(briefCtxData, 'selectedCardId')
      || Object.hasOwn(briefCtxData, 'selectedCardIds')
      || selectedCards.length > 0
    )),
  )
  const selectedCardsRead = hasSelectionSource
  if (!selectedCardsRead) {
    unavailable.push({
      field: 'selectedCards',
      reason: '브리지에서 선택 카드 정보를 읽지 못했습니다(screen snapshot 및 desk/current 미응답).',
    })
  }

  // 4) Ongoing work
  const activeRuns = []
  const rawThreads = Array.isArray(stateData?.chat?.threads) ? stateData.chat.threads : []
  for (const th of rawThreads) {
    if (!plainObject(th)) continue
    const status = typeof th.status === 'string' ? th.status.toLowerCase() : ''
    const isRunning = th.running === true
      || Boolean(th.activeTurnId)
      || status === 'running'
      || status === 'in_progress'
      || status === 'streaming'
    if (!isRunning) continue
    activeRuns.push({
      id: sanitizeText(String(th.id || th.clientThreadId || ''), 96),
      title: sanitizeText(String(th.title || th.label || ''), 120),
      status: status || 'running',
    })
  }
  const rawTasks = Array.isArray(stateData?.tasks)
    ? stateData.tasks
    : (Array.isArray(stateData?.activeTasks) ? stateData.activeTasks : [])
  for (const task of rawTasks.slice(0, 20)) {
    if (!plainObject(task)) continue
    activeRuns.push({
      id: sanitizeText(String(task.id || task.taskId || ''), 96),
      title: sanitizeText(String(task.title || task.label || ''), 120),
      status: sanitizeText(String(task.status || 'running'), 32),
    })
  }

  const storyline = plainObject(inspectData?.storyline)
    ? {
        id: sanitizeText(String(inspectData.storyline.id || ''), 96) || null,
        playing: inspectData.storyline.playing === true,
      }
    : null
  const activeWorkers = typeof resourceData?.telemetry?.activeWorkers === 'number'
    ? resourceData.telemetry.activeWorkers
    : null
  const rawBacklog = plainObject(resourceData?.backlog)
    ? resourceData.backlog
    : (plainObject(resourceData?.evaluation?.breakdown?.backlog) ? resourceData.evaluation.breakdown.backlog : null)
  const backlog = rawBacklog
    ? {
        activeGoals: Number(rawBacklog.activeGoals) || 0,
        openQuestions: Number(rawBacklog.openQuestions) || 0,
        unresolvedConflicts: Number(rawBacklog.unresolvedConflicts) || 0,
        pendingDreamTurns: Number(rawBacklog.pendingDreamTurns) || 0,
        activeProjects: Number(rawBacklog.activeProjects) || 0,
      }
    : null

  const ongoingWorkRead = Boolean(stateData || resourceData || inspectData)
  const ongoingWork = ongoingWorkRead
    ? { activeRuns, storyline, activeWorkers, backlog }
    : null
  if (!ongoingWorkRead) {
    unavailable.push({ field: 'ongoingWork', reason: '진행 중 작업 상태를 제공하는 브리지 응답을 읽지 못했습니다.' })
  }

  const status = unavailable.length === 0 ? 'ok' : 'partial'
  const note = unavailable.length === 0
    ? `브리지(${origin})에서 현재 보드, 보이는 카드(${visibleCards.length}개), 선택 카드(${selectedCards.length}개), 진행 중 작업 정보를 읽었습니다.`
    : `브리지(${origin})에서 일부 상황만 읽었습니다. 읽지 못한 항목: ${unavailable.map(u => u.field).join(', ')}.`

  return {
    bridgeOrigin: origin,
    reachable: true,
    status,
    note,
    board,
    boardRead,
    visibleCards,
    visibleCardsCount: visibleCards.length,
    visibleCardsRead,
    selectedCards,
    selectedCardsRead,
    ongoingWork,
    ongoingWorkRead,
    ...(unavailable.length > 0 ? { unavailable } : {}),
  }
}

export function createEgdeskMcpServer({ // 임시 이름
  baseUrl = null,
  port = null,
  env = process.env,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  defaultAgent = 'external',
  readFile = readFileSync,
  cardServer = null,
  cardReader = null,
  customActions = null,
  getGuidanceContext = null,
  alwaysLoad = false,
} = {}) {
  const origin = resolveBriefBridgeOrigin({ baseUrl, port, env })
  const useCustomActions = Array.isArray(customActions)

  // Delegate directly to existing MCP servers (no duplicated handler logic).
  const briefServer = useCustomActions
    ? null
    : createBriefMcpServer({
        baseUrl: origin,
        env,
        fetchImpl,
        timeoutMs,
        defaultAgent,
      })
  const deskServer = useCustomActions
    ? null
    : createDeskMcpServer({
        baseUrl: origin,
        env,
        fetchImpl,
      })

  // Card tools delegation: reuse createAntigravityCardMcpServer + createEgdeskReadOnlyCardReader,
  // or loopback HTTP forwarder when explicit EGDESK_CARD_MCP_URL + NONCE are configured.
  const cardHttpUrl = typeof env?.EGDESK_CARD_MCP_URL === 'string' ? env.EGDESK_CARD_MCP_URL : ''
  const cardHttpNonce = typeof env?.EGDESK_CARD_MCP_NONCE === 'string' ? env.EGDESK_CARD_MCP_NONCE : ''
  const useExternalCardForwarder = !useCustomActions && !cardServer && !cardReader && isLoopbackMcpUrl(cardHttpUrl) && Boolean(cardHttpNonce)
  const externalCardForwarder = useExternalCardForwarder
    ? createHttpMcpForwarder({ url: cardHttpUrl, nonce: cardHttpNonce, fetchImpl, timeoutMs })
    : null

  let bridgeDeskCurrent = null
  let bridgeScreenSnapshot = null
  const bridgeBackedCardReader = useCustomActions
    ? null
    : createEgdeskReadOnlyCardReader({
        getDeskStore: () => (bridgeDeskCurrent ? { current: () => bridgeDeskCurrent } : null),
        getScreenSnapshot: () => bridgeScreenSnapshot,
      })
  const delegatedCardServer = useCustomActions
    ? null
    : (cardServer || createAntigravityCardMcpServer({
        cardReader: cardReader || bridgeBackedCardReader,
      }))

  const customExecutorByName = new Map()
  let catalog
  if (useCustomActions) {
    const entries = []
    const byName = new Map()
    for (const item of customActions) {
      if (!item || typeof item.action !== 'string' || !item.action || byName.has(item.action) || typeof item.execute !== 'function') {
        continue
      }
      const entry = Object.freeze({
        action: item.action,
        group: typeof item.group === 'string' && item.group ? item.group : 'egdesk',
        description: typeof item.description === 'string' ? item.description : '',
        argsSchema: plainObject(item.argsSchema) ? item.argsSchema : { type: 'object', properties: {} },
        ...(item.annotations ? { annotations: item.annotations } : {}),
      })
      entries.push(entry)
      byName.set(item.action, entry)
      customExecutorByName.set(item.action, item.execute)
    }
    catalog = { list: Object.freeze(entries), byName }
  } else {
    catalog = buildUnifiedActionCatalog()
  }

  const exposedTools = Object.freeze([
    alwaysLoad === true
      ? Object.freeze({ ...EGDESK_UNIFIED_MCP_TOOL, _meta: Object.freeze({ 'anthropic/alwaysLoad': true }) })
      : EGDESK_UNIFIED_MCP_TOOL,
  ])
  const workingRules = loadEgdeskWorkingRules({ readFile })

  // Per-session guidance state enforced strictly by the server.
  let guided = false
  let sessionToken = null
  let cardRpcSeq = 0

  async function refreshBridgeCardSnapshot(signal) {
    const [deskCurrentRes, screenRes, inspectRes, briefCtxRes] = await Promise.all([
      fetchBridgeJson({ origin, pathname: '/v1/desk/current', fetchImpl, timeoutMs, signal }),
      fetchBridgeJson({ origin, pathname: '/v1/screen/snapshot', fetchImpl, timeoutMs, signal }),
      fetchBridgeJson({ origin, pathname: '/v1/desk/inspect', fetchImpl, timeoutMs, signal }),
      fetchBridgeJson({ origin, pathname: '/v1/brief/context', fetchImpl, timeoutMs, signal }),
    ])

    const allUnreachable = [deskCurrentRes, screenRes, inspectRes, briefCtxRes].every(r => r.networkError)
    if (allUnreachable) {
      return {
        ok: false,
        code: deskCurrentRes.code || 'EGDESK_BRIDGE_UNREACHABLE',
        message: deskCurrentRes.message || `Could not connect to EG-Desk bridge at ${origin}.`,
      }
    }

    bridgeDeskCurrent = deskCurrentRes.ok && plainObject(deskCurrentRes.data) ? deskCurrentRes.data : null
    if (screenRes.ok && plainObject(screenRes.data?.snapshot)) {
      bridgeScreenSnapshot = screenRes.data.snapshot
    } else if (inspectRes.ok && Array.isArray(inspectRes.data?.cards)) {
      const boardTitle = typeof inspectRes.data?.board?.title === 'string' ? inspectRes.data.board.title : ''
      bridgeScreenSnapshot = {
        activeBoard: boardTitle,
        windows: inspectRes.data.cards.map(c => ({
          id: c.id ?? c.cardId,
          kind: c.kind || c.type || 'card',
          title: c.title || '',
          board: boardTitle,
          selected: c.selected === true,
          focused: c.focused === true,
        })),
      }
    } else if (briefCtxRes.ok && Array.isArray(briefCtxRes.data?.cards)) {
      const boardTitle = typeof briefCtxRes.data?.board?.title === 'string' ? briefCtxRes.data.board.title : ''
      bridgeScreenSnapshot = {
        activeBoard: boardTitle,
        windows: briefCtxRes.data.cards.map(c => ({
          id: c.cardId ?? c.id,
          kind: c.kind || c.type || 'card',
          title: c.title || '',
          board: boardTitle,
          selected: c.selected === true,
          focused: c.focused === true,
        })),
      }
    } else {
      bridgeScreenSnapshot = null
    }

    const activeBoardId =
      bridgeDeskCurrent?.state?.activeBoardId
      || bridgeDeskCurrent?.state?.agenda?.id
      || bridgeDeskCurrent?.state?.desk?.activeAgendaId
      || null
    return {
      ok: true,
      sessionContext: activeBoardId ? { boardId: activeBoardId } : {},
    }
  }

  async function callCardAction(action, args, actionEntry, { signal = null } = {}) {
    if (externalCardForwarder) {
      try {
        const reply = await externalCardForwarder(
          { jsonrpc: JSONRPC, id: ++cardRpcSeq, method: 'tools/call', params: { name: action, arguments: args } },
          { signal },
        )
        if (reply?.error) {
          return toolError('INVALID_ARGS', reply.error.message || 'Card tool call rejected', {
            action,
            argsSchema: actionEntry.argsSchema,
          })
        }
        return enrichErrorWithSchema(reply?.result || toolError('CARD_CALL_FAILED', 'Empty card MCP response'), actionEntry)
      } catch (err) {
        return toolError('EGDESK_CARD_MCP_UNREACHABLE', err?.message || 'Failed to reach card MCP server', {
          action,
        })
      }
    }

    let sessionContext = {}
    if (!cardServer && !cardReader) {
      const refreshed = await refreshBridgeCardSnapshot(signal)
      if (!refreshed.ok) {
        return toolError(refreshed.code, refreshed.message, {
          bridgeOrigin: origin,
          action,
        })
      }
      sessionContext = refreshed.sessionContext
    }

    const rpcReply = await delegatedCardServer.handleRpc(
      { jsonrpc: JSONRPC, id: ++cardRpcSeq, method: 'tools/call', params: { name: action, arguments: args } },
      sessionContext,
    )
    if (rpcReply?.error) {
      return toolError('INVALID_ARGS', rpcReply.error.message || 'Card tool call rejected', {
        action,
        argsSchema: actionEntry.argsSchema,
      })
    }
    return enrichErrorWithSchema(rpcReply?.result || toolError('CARD_CALL_FAILED', 'Empty card MCP response'), actionEntry)
  }

  async function handleGuidanceCall({ signal = null } = {}) {
    if (!sessionToken) {
      sessionToken = `egd-sess-${randomBytes(16).toString('hex')}`
    }
    guided = true

    let context
    if (typeof getGuidanceContext === 'function') {
      try {
        context = await getGuidanceContext({ signal, origin })
      } catch {
        context = {
          bridgeOrigin: origin,
          reachable: false,
          status: 'unreachable',
          note: '현재 EG-Desk 세션 컨텍스트를 읽지 못했습니다.',
          board: null,
          boardRead: false,
          visibleCards: [],
          visibleCardsCount: 0,
          visibleCardsRead: false,
          selectedCards: [],
          selectedCardsRead: false,
          ongoingWork: null,
          ongoingWorkRead: false,
          unavailable: [
            { field: 'board', reason: 'SESSION_CONTEXT_UNAVAILABLE' },
            { field: 'visibleCards', reason: 'SESSION_CONTEXT_UNAVAILABLE' },
            { field: 'selectedCards', reason: 'SESSION_CONTEXT_UNAVAILABLE' },
            { field: 'ongoingWork', reason: 'SESSION_CONTEXT_UNAVAILABLE' },
          ],
        }
      }
    } else {
      const [inspectRes, briefCtxRes, deskCurrentRes, screenRes, stateRes, resourceRes] = await Promise.all([
        fetchBridgeJson({ origin, pathname: '/v1/desk/inspect', fetchImpl, timeoutMs, signal }),
        fetchBridgeJson({ origin, pathname: '/v1/brief/context', fetchImpl, timeoutMs, signal }),
        fetchBridgeJson({ origin, pathname: '/v1/desk/current', fetchImpl, timeoutMs, signal }),
        fetchBridgeJson({ origin, pathname: '/v1/screen/snapshot', fetchImpl, timeoutMs, signal }),
        fetchBridgeJson({ origin, pathname: '/v1/state', fetchImpl, timeoutMs, signal }),
        fetchBridgeJson({ origin, pathname: '/v1/resource-utilization', fetchImpl, timeoutMs, signal }),
      ])

      context = summarizeBridgeContext({
        origin,
        inspectRes,
        briefCtxRes,
        deskCurrentRes,
        screenRes,
        stateRes,
        resourceRes,
      })
    }

    const firstAction = catalog.list[0]?.action || 'desk_inspect'
    return toolOk({
      ok: true,
      mode: 'guidance',
      sessionToken,
      usage: {
        instruction:
          '이후 작업은 egdesk 도구에 { action, args, sessionToken }을 전달해 실행하세요. 현재 상황을 다시 확인하려면 action 없이 {}로 다시 호출하면 됩니다.',
        example: {
          action: firstAction,
          args: {},
          sessionToken,
        },
      },
      context,
      rules: workingRules,
      actions: catalog.list,
    })
  }

  async function callTool(name, rawArgs = {}, { signal = null } = {}) {
    if (name !== EGDESK_UNIFIED_MCP_TOOL_NAME) {
      return toolError(
        'UNKNOWN_TOOL',
        `알 수 없는 도구 '${String(name)}'입니다. 단일 도구 '${EGDESK_UNIFIED_MCP_TOOL_NAME}'만 사용할 수 있습니다.`,
        {
          expectedTool: EGDESK_UNIFIED_MCP_TOOL_NAME,
          expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
        },
      )
    }

    if (rawArgs !== undefined && !plainObject(rawArgs)) {
      return toolError('INVALID_INPUT', 'egdesk 도구 입력은 객체({ action?, args?, sessionToken? })여야 합니다.', {
        expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
      })
    }

    const input = rawArgs || {}
    const topCheck = validateArgsAgainstSchema(input, EGDESK_UNIFIED_MCP_TOOL.inputSchema, 'input')
    if (!topCheck.ok) {
      return toolError('INVALID_INPUT', `잘못된 egdesk 입력입니다: ${topCheck.errors.join('; ')}`, {
        validationErrors: topCheck.errors,
        expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
      })
    }

    const rawAction = input.action
    const hasAction = typeof rawAction === 'string' && rawAction.trim().length > 0

    // 1) No action -> guidance hook (returns context, rules, action catalog + schemas, session token)
    if (!hasAction) {
      return handleGuidanceCall({ signal })
    }

    // 2) Order enforcement: reject any action before initial guidance call
    if (!guided) {
      return toolError(
        'GUIDANCE_REQUIRED',
        '먼저 action 없이 egdesk 도구를 호출({})해 현재 EG-Desk 상황과 작업 지침을 확인한 뒤 action을 실행하세요.',
        {
          nextStep: { tool: EGDESK_UNIFIED_MCP_TOOL_NAME, arguments: {} },
          expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
        },
      )
    }

    // 3) Verify sessionToken when provided
    if (input.sessionToken !== undefined && !safeEqual(input.sessionToken, sessionToken)) {
      return toolError(
        'INVALID_SESSION_TOKEN',
        '유효하지 않은 sessionToken입니다. 먼저 action 없이 egdesk 도구를 호출({})해 발급된 세션 토큰을 사용하세요.',
        {
          nextStep: { tool: EGDESK_UNIFIED_MCP_TOOL_NAME, arguments: {} },
        },
      )
    }

    // 4) Lookup action
    const actionName = rawAction.trim()
    const actionEntry = catalog.byName.get(actionName)
    if (!actionEntry) {
      return toolError(
        'UNKNOWN_ACTION',
        `알 수 없는 action '${actionName}'입니다. 사용 가능한 action 중 하나를 지정하세요.`,
        {
          availableActions: catalog.list.map(a => ({
            action: a.action,
            group: a.group,
          })),
          expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
        },
      )
    }

    // 5) Validate args against the selected action's schema
    const actionArgs = input.args === undefined ? {} : input.args
    const argsCheck = validateArgsAgainstSchema(actionArgs, actionEntry.argsSchema, 'args')
    if (!argsCheck.ok) {
      return toolError(
        'INVALID_ARGS',
        `action '${actionName}'의 args가 스키마와 일치하지 않습니다: ${argsCheck.errors.join('; ')}`,
        {
          action: actionName,
          validationErrors: argsCheck.errors,
          argsSchema: actionEntry.argsSchema,
        },
      )
    }

    // Additional non-empty string guard for required ID fields
    if (actionName === 'egdesk_read_card' && (!actionArgs.cardId || !actionArgs.cardId.trim())) {
      return toolError('INVALID_ARGS', "action 'egdesk_read_card' requires a non-empty cardId string", {
        action: actionName,
        argsSchema: actionEntry.argsSchema,
      })
    }
    if ((actionName === 'egdesk_brief_dismiss' || actionName === 'egdesk_update_brief') && (!actionArgs.id || !actionArgs.id.trim())) {
      return toolError('INVALID_ARGS', `action '${actionName}' requires a non-empty id string`, {
        action: actionName,
        argsSchema: actionEntry.argsSchema,
      })
    }

    // 6) Delegate to existing handler (zero handler duplication)
    if (useCustomActions) {
      const exec = customExecutorByName.get(actionName)
      const res = await exec(actionArgs, { signal })
      return enrichErrorWithSchema(res, actionEntry)
    }
    if (actionEntry.group === 'desk') {
      const res = await deskServer.callTool(actionName, actionArgs)
      return enrichErrorWithSchema(res, actionEntry)
    }
    if (actionEntry.group === 'brief') {
      const res = await briefServer.callTool(actionName, actionArgs, { signal })
      return enrichErrorWithSchema(res, actionEntry)
    }
    if (actionEntry.group === 'card') {
      return callCardAction(actionName, actionArgs, actionEntry, { signal })
    }

    return toolError('UNKNOWN_ACTION', `Unsupported action group for '${actionName}'`, {
      expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
    })
  }

  async function handleMessage(message, { signal = null } = {}) {
    if (!plainObject(message) || message.jsonrpc !== JSONRPC || typeof message.method !== 'string') {
      return {
        jsonrpc: JSONRPC,
        id: jsonRpcId(message?.id) ?? null,
        error: { code: INVALID_REQUEST, message: 'Invalid JSON-RPC 2.0 request' },
      }
    }
    const id = jsonRpcId(message.id)
    // Notifications have no id and expect no reply.
    if (id === undefined) {
      return null
    }

    switch (message.method) {
      case 'initialize': {
        const paramsObj = plainObject(message.params) ? message.params : null
        const asked = paramsObj?.protocolVersion
        return {
          jsonrpc: JSONRPC,
          id,
          result: {
            protocolVersion: EGDESK_UNIFIED_MCP_PROTOCOL_VERSIONS.includes(asked)
              ? asked
              : EGDESK_UNIFIED_MCP_PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: {
              name: EGDESK_UNIFIED_MCP_SERVER_NAME,
              version: EGDESK_UNIFIED_MCP_SERVER_VERSION,
            },
            instructions: EGDESK_UNIFIED_MCP_INSTRUCTIONS,
          },
        }
      }
      case 'ping':
        return { jsonrpc: JSONRPC, id, result: {} }
      case 'tools/list':
        return { jsonrpc: JSONRPC, id, result: { tools: structuredClone(exposedTools) } }
      case 'tools/call': {
        const params = plainObject(message.params) ? message.params : null
        if (!params || typeof params.name !== 'string' || !params.name) {
          return {
            jsonrpc: JSONRPC,
            id,
            error: { code: INVALID_PARAMS, message: 'tools/call requires params.name' },
          }
        }
        if (params.arguments !== undefined && !plainObject(params.arguments)) {
          return {
            jsonrpc: JSONRPC,
            id,
            error: { code: INVALID_PARAMS, message: 'params.arguments must be an object' },
          }
        }
        const result = await callTool(params.name, params.arguments || {}, { signal })
        return { jsonrpc: JSONRPC, id, result }
      }
      default:
        return {
          jsonrpc: JSONRPC,
          id,
          error: { code: METHOD_NOT_FOUND, message: `Method '${message.method.slice(0, 64)}' is not supported` },
        }
    }
  }

  return {
    origin,
    tools: exposedTools,
    actions: catalog.list,
    callTool,
    handleMessage,
    isGuided: () => guided,
    currentSessionToken: () => sessionToken,
  }
}
