// Standalone MCP (Model Context Protocol, JSON-RPC 2.0) core for EG-Desk Visual Briefs.
// Enables external agents (Antigravity CLI/IDE, Claude Code, Codex CLI) to push rich
// structured visual explanations directly to a running local EG-Desk over loopback HTTP.
//
// Security boundaries:
//   - Loopback HTTP only (`http://127.0.0.1:<port>` or `http://localhost:<port>`).
//   - Strict local schema validation (`validateVisualBrief`) before any network call.
//   - Never reads/prints secrets, never writes arbitrary files, bounded timeouts.

import { configuredBridgePort, bridgeOrigin } from './egdesk-bridge-ports.mjs'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorCode, extractErrorText } from './egdesk-error-text.mjs'
import { maskSecrets } from './egdesk-secret-mask.mjs'
import {
  SENSITIVE_EMAIL_RE,
  redactSensitiveText,
} from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'
import {
  VISUAL_BRIEF_AGENTS,
  VISUAL_BRIEF_BLOCK_TYPES,
  VISUAL_BRIEF_DISPLAY_MODES,
  VISUAL_BRIEF_LAYOUTS,
  VISUAL_BRIEF_LIMITS,
  VISUAL_BRIEF_SCHEMA_VERSION,
  VISUAL_BRIEF_TEMPLATES,
  VISUAL_BRIEF_TONES,
  formatVisualBriefChatPointer,
  getVisualBriefTemplate,
  markdownToVisualBrief,
  summarizeBriefApprovals,
  summarizeBriefDecisions,
  summarizeBriefUserNotes,
  validateVisualBrief,
} from './egdesk-brief-schema.mjs'

export const VISUAL_BRIEF_ROUTING_POLICY = Object.freeze({
  chatMaxLines: 3,
  autoBriefTriggers: Object.freeze(['compare', 'architecture', 'causal-flow', 'multi-card', 'approval-receipt']),
  pointerStyle: 'one-line-chat-pointer',
})

export const BRIEF_MCP_SERVER_NAME = 'egdesk-brief'
export const BRIEF_MCP_SERVER_VERSION = '5.3.0'
export const BRIEF_MCP_PROTOCOL_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])

const JSONRPC = '2.0'
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INVALID_REQUEST = -32600
const DEFAULT_TIMEOUT_MS = 6000
const BRIEF_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/

function clonePlainSafe(value) {
  // JSON.stringify invokes toJSON before its replacer and silently drops symbol
  // keys and extra array properties. Copy only actual JSON data.
  const active = new Set()
  function copy(item) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || Number.isFinite(item)) return item
    if (typeof item !== 'object' || active.has(item)) throw new TypeError()
    const array = Array.isArray(item)
    const proto = Object.getPrototypeOf(item)
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) throw new TypeError()
    const keys = Reflect.ownKeys(item)
    if (array && keys.length !== item.length + 1) throw new TypeError()
    active.add(item)
    const result = array ? [] : {}
    for (const key of keys) {
      if (array && key === 'length') continue
      const field = Object.getOwnPropertyDescriptor(item, key)
      if (typeof key !== 'string' || !field?.enumerable || !Object.hasOwn(field, 'value')) throw new TypeError()
      if (array && key !== String(result.length)) throw new TypeError()
      Object.defineProperty(result, key, { ...field, value: copy(field.value) })
    }
    active.delete(item)
    return result
  }
  try {
    return copy(value)
  } catch {
    return null
  }
}

function hasForgedApprovalReceiptStatus(blocks) {
  if (!Array.isArray(blocks)) return false
  for (const block of blocks) {
    if (!plainObject(block) || block.type !== 'approval-receipt') continue
    const status = block.status
    const decidedAt = block.decidedAt
    if (status !== undefined && status !== 'pending') return true
    if (decidedAt !== undefined && decidedAt !== null) return true
  }
  return false
}

const plainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const jsonRpcId = value => (typeof value === 'string' && value.length <= 300) || Number.isSafeInteger(value) ? value : undefined

function clamp01(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  if (value <= 0) return 0
  if (value >= 1) return 1
  return Math.round(value * 10000) / 10000
}

function nonNegInt(value, fallback = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback
  return Math.floor(value)
}

function sanitizePublicText(raw, maxLen = 280) {
  if (typeof raw !== 'string') return ''
  const redacted = redactSensitiveText(raw.toWellFormed().slice(0, 4096), {
    placeholder: '[redacted]',
    includePrivateKeys: true,
    includeKeyValues: true,
    strictBareKeyValues: true,
    includePii: false,
    preserveBearerPrefix: false,
  })
  const hardened = publicText(redacted, 4096).replace(/\[REDACTED(?: PRIVATE KEY)?\]/g, '[redacted]')
  return hardened
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\u2014/g, ', ')
    .replace(SENSITIVE_EMAIL_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toWellFormed()
    .slice(0, maxLen)
}

function sanitizeResourceUtilizationPayload(rawData, { origin, briefData = null, includeBriefSummary = false } = {}) {
  const data = plainObject(rawData) ? rawData : {}
  const ev = plainObject(data.evaluation) ? data.evaluation : {}
  const rawTel = plainObject(data.telemetry) ? data.telemetry : {}
  const rawBacklog = plainObject(data.backlog) ? data.backlog : plainObject(ev.breakdown?.backlog) ? ev.breakdown.backlog : {}

  const physicalLoad = clamp01(ev.physicalLoad ?? 0)
  const expiryPressure = clamp01(ev.expiryPressure ?? 0)
  const depletionRisk = clamp01(ev.depletionRisk ?? 0)
  const backlogValue = clamp01(ev.backlogValue ?? 0)
  const headroom = clamp01(ev.headroom ?? Math.max(0, (1 - physicalLoad) * (1 - depletionRisk)))
  const initiative = clamp01(ev.initiative ?? 0)
  const computeDepth = clamp01(ev.computeDepth ?? 0.5)
  const suggestedConcurrency = Math.max(1, nonNegInt(ev.recommendedConcurrency, 1))
  const recommendedTestConcurrency = Math.max(1, nonNegInt(ev.recommendedTestConcurrency, 1))
  const shouldPauseBackground = ev.shouldPauseBackground === true
  const shouldConserve = Boolean(shouldPauseBackground || physicalLoad >= 0.65 || depletionRisk >= 0.6)
  const shouldHarvestExpiring = Boolean(!shouldConserve && !shouldPauseBackground && expiryPressure >= 0.45 && initiative >= 0.2)

  const koreanInsight = sanitizePublicText(ev.explanation, 280)
  const memBasis =
    rawTel.memBasis === 'macos-vm-stat-active' || rawTel.memBasis === 'os-freemem'
      ? rawTel.memBasis
      : null

  const telemetry = {
    cpuPct: typeof rawTel.cpuPct === 'number' && Number.isFinite(rawTel.cpuPct) ? Math.max(0, Math.min(100, rawTel.cpuPct)) : 0,
    memUsedRatio: clamp01(rawTel.memUsedRatio ?? 0),
    diskFreeGb: typeof rawTel.diskFreeGb === 'number' && Number.isFinite(rawTel.diskFreeGb) && rawTel.diskFreeGb >= 0 ? Math.round(rawTel.diskFreeGb * 100) / 100 : 100,
    batteryPct: typeof rawTel.batteryPct === 'number' && Number.isFinite(rawTel.batteryPct) ? Math.max(0, Math.min(100, rawTel.batteryPct)) : 100,
    onAcPower: rawTel.onAcPower !== false,
    userForegroundActive: rawTel.userForegroundActive === true,
    activeWorkers: nonNegInt(rawTel.activeWorkers, 0),
    ...(memBasis ? { memBasis } : {}),
  }

  const backlog = {
    activeGoals: nonNegInt(rawBacklog.activeGoals, 0),
    openQuestions: nonNegInt(rawBacklog.openQuestions, 0),
    unresolvedConflicts: nonNegInt(rawBacklog.unresolvedConflicts, 0),
    nearDuplicateTopics: nonNegInt(rawBacklog.nearDuplicateTopics, 0),
    pendingDreamTurns: nonNegInt(rawBacklog.pendingDreamTurns, 0),
    activeProjects: nonNegInt(rawBacklog.activeProjects, 0),
  }

  const rawQuotas = Array.isArray(ev.breakdown?.quotas) ? ev.breakdown.quotas : []
  const quotas = []
  for (let i = 0; i < rawQuotas.length && quotas.length < 32; i++) {
    const q = rawQuotas[i]
    if (!plainObject(q)) continue
    const engineId = sanitizePublicText(String(q.engineId || `quota-${i + 1}`), 64).toLowerCase().replace(/[^a-z0-9._-]+/g, '-') || `quota-${i + 1}`
    const label = sanitizePublicText(q.label || engineId, 64) || engineId
    const usedRatio = clamp01(q.usedRatio ?? 0)
    const remainingRatio = typeof q.remainingRatio === 'number' && Number.isFinite(q.remainingRatio) ? clamp01(q.remainingRatio) : clamp01(1 - usedRatio)
    const elapsedRatio = typeof q.elapsedRatio === 'number' && Number.isFinite(q.elapsedRatio) ? clamp01(q.elapsedRatio) : null
    const resetsAt = typeof q.resetsAt === 'string' && Number.isFinite(Date.parse(q.resetsAt)) ? new Date(Date.parse(q.resetsAt)).toISOString() : null
    quotas.push({
      engineId,
      label,
      usedRatio,
      remainingRatio,
      elapsedRatio,
      perishable: q.perishable === true && q.isPaidCredit !== true,
      isPaidCredit: q.isPaidCredit === true,
      resetsAt,
      expiryPressure: clamp01(q.expiryPressure ?? 0),
      depletionRisk: clamp01(q.depletionRisk ?? 0),
    })
  }

  const sampledAt =
    typeof data.sampledAt === 'string' && Number.isFinite(Date.parse(data.sampledAt))
      ? new Date(Date.parse(data.sampledAt)).toISOString()
      : null

  const rawSandboxPlan = plainObject(data.surplusSandboxPlan) ? data.surplusSandboxPlan : null
  const surplusSandboxPlan = rawSandboxPlan
    ? {
        eligible: rawSandboxPlan.eligible === true,
        mode: sanitizePublicText(String(rawSandboxPlan.mode || 'quiet'), 40),
        writeGuard: sanitizePublicText(String(rawSandboxPlan.writeGuard || 'sandbox-only-no-prod-merge'), 48),
        blockedReasons: Array.isArray(rawSandboxPlan.blockedReasons)
          ? rawSandboxPlan.blockedReasons.slice(0, 8).map(r => sanitizePublicText(String(r), 48)).filter(Boolean)
          : [],
        tasks: Array.isArray(rawSandboxPlan.tasks)
          ? rawSandboxPlan.tasks.slice(0, 8).map(t => ({
              id: sanitizePublicText(String(t?.id || ''), 48),
              kind: sanitizePublicText(String(t?.kind || ''), 32),
              label: sanitizePublicText(String(t?.label || t?.summary || ''), 120),
              sandboxOnly: t?.sandboxOnly !== false,
            })).filter(t => t.id || t.label)
          : [],
      }
    : null

  const payload = {
    ok: true,
    bridgeOrigin: origin,
    sampledAt,
    physicalLoad,
    expiryPressure,
    depletionRisk,
    backlogValue,
    headroom,
    initiative,
    computeDepth,
    suggestedConcurrency,
    recommendedTestConcurrency,
    shouldPauseBackground,
    shouldConserve,
    shouldHarvestExpiring,
    koreanInsight,
    ...(memBasis ? { memBasis } : {}),
    ...(surplusSandboxPlan ? { surplusSandboxPlan } : {}),
    telemetry,
    backlog,
    quotas,
  }

  if (includeBriefSummary) {
    const brief = plainObject(briefData?.brief) ? briefData.brief : null
    if (brief) {
      const heroBlock = Array.isArray(brief.blocks) ? brief.blocks.find(b => b?.type === 'hero') : null
      payload.briefSummary = {
        id: sanitizePublicText(brief.id, 96),
        title: sanitizePublicText(brief.title, 140),
        subtitle: sanitizePublicText(brief.subtitle, 280),
        accent: sanitizePublicText(brief.accent, 32),
        displayMode: sanitizePublicText(brief.displayMode, 32),
        badges: Array.isArray(heroBlock?.badges)
          ? heroBlock.badges.slice(0, 6).map(b => sanitizePublicText(b, 64)).filter(Boolean)
          : [],
        blockCount: Array.isArray(brief.blocks) ? brief.blocks.length : 0,
        suggestedActionCount: Array.isArray(ev.suggestedBacklogActions) ? ev.suggestedBacklogActions.length : 0,
      }
    } else {
      payload.briefSummary = null
    }
  }

  return payload
}

export function isLoopbackOrigin(raw) {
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

export function resolveBriefBridgeOrigin({ baseUrl = null, port = null, env = process.env } = {}) {
  if (typeof baseUrl === 'string' && baseUrl.trim()) {
    const normalized = baseUrl.trim().replace(/\/+$/, '') + '/'
    if (!isLoopbackOrigin(normalized)) {
      throw new TypeError(`EG-Desk Brief bridge URL must be loopback http://127.0.0.1:<port> (got ${maskSecrets(baseUrl.slice(0, 80))})`)
    }
    return normalized.slice(0, -1)
  }
  if (Number.isInteger(port) && port >= 1024 && port <= 65535) {
    return bridgeOrigin(port)
  }
  const envPortRaw = env?.EGDESK_BRIEF_PORT || env?.EGDESK_BRIDGE_PORT
  if (envPortRaw !== undefined && String(envPortRaw).trim() !== '') {
    const parsed = Number(String(envPortRaw).trim())
    if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) {
      return bridgeOrigin(parsed)
    }
  }
  return bridgeOrigin(configuredBridgePort(env))
}

export const BRIEF_MCP_TOOLS = Object.freeze([
  Object.freeze({
    name: 'egdesk_present_brief',
    description: 'Present a rich, structured Visual Brief directly inside the user\'s running EG-Desk canvas or side panel. Use this to explain architectures, diffs, trade-offs, bug root causes, or multi-step walkthroughs visually instead of walls of plain text. Pass displayMode: "spatial-canvas" to draw the explanation directly onto the EG-Desk Canvas as live connected spatial node cards inside a Group Frame with directional narrative/flow arrows and dashed live reference arrows to open Desk cards, while keeping the Side Space as an outline/checklist shell. Supports 16 XSS-safe composable blocks: hero, metrics, flow (SVG diagram with swimlanes & cardRef), sequence (SVG sequence diagram), layers (stacked architecture bands), tabs (multi-view tabbed panels), actions (clickable open-file/open-url/spotlight-card/ask-chat/focus-split buttons), quadrant (2x2 SVG matrix plot with clickable cardRef points), compare, code (snippet/diff), checklist (persistent checklist/matrix), callout, spotlight, bar-chart, timeline, and approval-receipt (1st-person plain-language visual approval preview). Also supports Smart Markdown shorthand (incl. ```sequence / A ->> B: msg).',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'Optional stable ID to update an existing brief in place.' },
        title: { type: 'string', description: 'Concise brief headline (<= 140 chars). Optional when markdown includes a # Heading.' },
        subtitle: { type: 'string', description: 'Optional 1-line subtitle (<= 280 chars).' },
        summary: { type: 'string', description: 'Optional executive TL;DR paragraph (<= 600 chars).' },
        markdown: {
          type: 'string',
          description: 'Optional structured Markdown shorthand (headings, ```diff/```flow/```code, > [!TIP] alerts, pipe tables, task lists) auto-converted into rich Visual Brief blocks when blocks[] is omitted.',
        },
        layout: {
          type: 'string',
          enum: [...VISUAL_BRIEF_LAYOUTS],
          description: 'Visual layout mode: story (vertical editorial), compare (2-column emphasis), or flow-detail (diagram + detail).',
        },
        accent: {
          type: 'string',
          enum: [...VISUAL_BRIEF_TONES],
          description: 'Semantic accent tone (mapped to EG-Desk Light/Dark/High-Contrast design tokens).',
        },
        displayMode: {
          type: 'string',
          enum: [...VISUAL_BRIEF_DISPLAY_MODES],
          description: 'Where to show the brief: auto (default), side-dock (pin shell to Side Space), canvas (single deck card), focus (1x presenter focus), or spatial-canvas (draw directly onto the EG-Desk Canvas as live connected spatial cards + Group Frame + directional arrows while keeping the Side Space as an outline/checklist shell).',
        },
        source: {
          type: 'object',
          description: 'Agent provenance badge shown in the brief header.',
          properties: {
            agent: { type: 'string', enum: [...VISUAL_BRIEF_AGENTS] },
            label: { type: 'string' },
            sessionId: { type: 'string' },
          },
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Up to 6 short topic tags.',
        },
        blocks: {
          type: 'array',
          minItems: 1,
          maxItems: VISUAL_BRIEF_LIMITS.maxBlocks,
          description: '1..24 composable visual design blocks. Call egdesk_brief_templates to inspect full block schemas & examples.',
          items: {
            type: 'object',
            required: ['type'],
            properties: {
              id: { type: 'string' },
              type: { type: 'string', enum: [...VISUAL_BRIEF_BLOCK_TYPES] },
              title: { type: 'string' },
            },
          },
        },
        steps: {
          type: 'array',
          maxItems: VISUAL_BRIEF_LIMITS.maxSteps,
          description: 'Optional interactive guided tour steps linking blockIds and live Canvas card spotlights.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              caption: { type: 'string' },
              callout: { type: 'string' },
              blockIds: { type: 'array', items: { type: 'string' } },
              spotlight: { type: 'array', items: { type: 'object' } },
            },
          },
        },
        replaceActive: {
          type: 'boolean',
          description: 'When true (default), immediately brings this brief to the front in EG-Desk.',
        },
        dryRun: {
          type: 'boolean',
          description: 'When true, validates and normalizes the brief locally without sending it to EG-Desk.',
        },
      },
    }),
    annotations: Object.freeze({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }),
  }),
  Object.freeze({
    name: 'egdesk_brief_templates',
    description: 'Get the EG-Desk Visual Brief v5.3 schema reference, all 16 visual block types (incl. quadrant 2x2 matrix and 1st-person approval-receipt), Philosophy #12 routingPolicy, layout modes, and 8 ready-to-use templates (architecture-explainer, before-after-diff, decision-matrix, incident-postmortem, step-walkthrough, code-review-workbench, studio-architecture-tour, decision-tradeoff-studio). Works even offline without EG-Desk running.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: {
        name: {
          type: 'string',
          description: 'Optional template name to fetch a single starter template in full.',
        },
      },
    }),
    annotations: Object.freeze({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }),
  }),
  Object.freeze({
    name: 'egdesk_brief_list',
    description: 'List Visual Briefs currently stored in the running EG-Desk instance (newest first).',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 40, description: 'Maximum briefs to return (default 10).' },
      },
    }),
    annotations: Object.freeze({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }),
  }),
  Object.freeze({
    name: 'egdesk_brief_get',
    description: 'Fetch a full Visual Brief from the running EG-Desk instance by id (or omit id for latest). Also returns computed 2-way feedback: `decisionSummary` ({ checkedCount, totalCount, checkedLabels, uncheckedLabels }) for checklist blocks, `approvalSummary` ({ total, pending, approved, cancelled, allSettled, receipts }) for 1st-person approval-receipt blocks, and `userNotes` + `userNotesCount` for the user\'s inline spatial annotations so you can immediately read back decisions, approvals, and on-canvas notes.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'Brief ID (omit for latest).' },
      },
    }),
    annotations: Object.freeze({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }),
  }),
  Object.freeze({
    name: 'egdesk_brief_dismiss',
    description: 'Dismiss and remove a Visual Brief from the running EG-Desk instance by id.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Brief ID to dismiss.' },
      },
    }),
    annotations: Object.freeze({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    }),
  }),
  Object.freeze({
    name: 'egdesk_canvas_context',
    description: 'Read a sanitized metadata snapshot of the user\'s active EG-Desk board and open cards (cardId, kind, title, public host, pinned). Never returns file contents or secrets. Use this before egdesk_present_brief to wire spotlight targets and flow cardRef links directly to real cards on the user\'s Desk.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: {},
    }),
    annotations: Object.freeze({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }),
  }),
  Object.freeze({
    name: 'egdesk_update_brief',
    description: 'Progressively update an existing live EG-Desk Visual Brief in place by id (broadcasts SSE brief.updated without creating duplicate briefs). Supports updating title/subtitle/summary/layout/displayMode (including displayMode: "spatial-canvas" to expand/update live spatial cards + group frame + arrows on the Canvas while preserving user-dragged card positions), tags/steps, replacing blocks[], appending appendBlocks[], or passing markdown shorthand.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Existing Visual Brief ID to update in place.' },
        title: { type: 'string' },
        subtitle: { type: 'string' },
        summary: { type: 'string' },
        layout: { type: 'string', enum: [...VISUAL_BRIEF_LAYOUTS] },
        accent: { type: 'string', enum: [...VISUAL_BRIEF_TONES] },
        displayMode: {
          type: 'string',
          enum: [...VISUAL_BRIEF_DISPLAY_MODES],
          description: 'Display mode: auto, side-dock, canvas, focus, or spatial-canvas (live connected spatial cards + Group Frame + arrows on Canvas with Side Space shell).',
        },
        tags: { type: 'array', items: { type: 'string' } },
        blocks: { type: 'array', items: { type: 'object', required: ['type'] } },
        appendBlocks: { type: 'array', description: 'Append 1+ new blocks onto the existing brief.', items: { type: 'object', required: ['type'] } },
        steps: { type: 'array', items: { type: 'object' } },
        markdown: { type: 'string', description: 'Optional Smart Markdown shorthand replacing the brief content.' },
      },
    }),
    annotations: Object.freeze({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }),
  }),
  Object.freeze({
    name: 'egdesk_resource_utilization',
    description: 'Read a sanitized live resource-utilization posture from the running EG-Desk bridge (physicalLoad, expiryPressure, depletionRisk, suggestedConcurrency, shouldConserve, shouldHarvestExpiring, koreanInsight, backlog, quotas) so agents can self-regulate concurrency and background work cleanly. Strictly read-only; never returns secrets, account emails, file contents, or raw text.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: {
        includeBriefSummary: {
          type: 'boolean',
          description: 'When true, also queries GET /v1/resource-utilization/brief and attaches a compact sanitized briefSummary.',
        },
      },
    }),
    annotations: Object.freeze({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }),
  }),
])

/** Codex/Claude internal dynamicTool specs matching egdesk-claude-mcp.mjs format. */
export const EGDESK_BRIEF_TOOL_SPECS = Object.freeze(
  BRIEF_MCP_TOOLS.map(tool => Object.freeze({
    type: 'function',
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }))
)

function toolOk(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  }
}

function toolError(code, message, details = null) {
  return {
    isError: true,
    content: [{
      type: 'text',
      text: JSON.stringify({
        ok: false,
        error: { code, message, ...(details ? { details } : {}) },
      }, null, 2),
    }],
  }
}

async function readBoundedBriefText(response, maxBytes, signal) {
  const cap = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : BRIEF_MAX_RESPONSE_BYTES
  const body = response?.body
  if (typeof body?.getReader !== 'function') {
    signal?.throwIfAborted?.()
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > cap) return { tooLarge: true, text: '' }
    return { tooLarge: false, text }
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
      if (size > cap) return { tooLarge: true, text: '' }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } finally {
    signal?.removeEventListener?.('abort', cancel)
    if (!complete) cancel()
    reader.releaseLock()
  }
  try { return { tooLarge: false, text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)) } }
  catch { return { invalidEncoding: true } }
}

async function bridgeJsonFetch({
  origin,
  pathname,
  method = 'GET',
  body = null,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = BRIEF_MAX_RESPONSE_BYTES,
  signal = null,
}) {
  const url = `${origin}${pathname}`
  const safeTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_TIMEOUT_MS
  const timeoutSignal = AbortSignal.timeout(safeTimeoutMs)
  const signals = [timeoutSignal]
  if (signal) signals.push(signal)
  const combined = signals.length === 1 ? signals[0] : AbortSignal.any(signals)

  let response
  let text = ''
  try {
    combined.throwIfAborted()
    response = await fetchImpl(url, {
      method,
      redirect: 'error',
      headers: body !== null ? { 'Content-Type': 'application/json' } : {},
      body: body !== null ? JSON.stringify(body) : undefined,
      signal: combined,
    })
    const bounded = await readBoundedBriefText(response, maxResponseBytes, combined)
    combined.throwIfAborted()
    if (bounded.invalidEncoding) return { ok: false, status: response.status, code: 'EGDESK_BRIDGE_INVALID_ENCODING', message: 'Invalid UTF-8' }
    if (bounded.tooLarge) {
      return {
        ok: false,
        status: response.status,
        code: 'EGDESK_BRIDGE_RESPONSE_TOO_LARGE',
        message: `EG-Desk bridge response from ${pathname} exceeded ${maxResponseBytes} bytes.`,
      }
    }
    text = bounded.text
  } catch (error) {
    const timedOutByTimer = timeoutSignal.aborted && (!signal?.aborted || combined.reason === timeoutSignal.reason)
    const externalAborted = Boolean(signal?.aborted) && !timedOutByTimer
    const timedOut = timedOutByTimer || (!externalAborted && (error?.name === 'TimeoutError' || error?.name === 'AbortError'))
    return {
      ok: false,
      networkError: true,
      code: externalAborted
        ? 'REQUEST_ABORTED'
        : timedOut
          ? 'EGDESK_BRIDGE_TIMEOUT'
          : 'EGDESK_BRIDGE_UNREACHABLE',
      message: externalAborted
        ? `Request to EG-Desk bridge at ${origin} was aborted.`
        : timedOut
          ? `Timed out reaching EG-Desk bridge at ${origin} after ${safeTimeoutMs}ms.`
          : `Could not connect to EG-Desk bridge at ${origin}. Make sure EG-Desk is running (or set EGDESK_BRIDGE_PORT).`,
    }
  }

  let data = null
  let parseFailed = false
  if (text) {
    try { data = JSON.parse(text) } catch { parseFailed = true; data = null }
  }
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      code: extractErrorCode(data) || `HTTP_${response.status}`,
      message: sanitizePublicText(extractErrorText(data?.error), 300) || `EG-Desk bridge returned HTTP ${response.status}`,
      details: data?.errors || null,
    }
  }
  if (parseFailed || !plainObject(data)) {
    return {
      ok: false,
      status: response.status,
      code: 'EGDESK_BRIDGE_INVALID_JSON',
      message: `EG-Desk bridge returned an invalid JSON object from ${pathname}.`,
    }
  }
  return { ok: true, status: response.status, data }
}

export function createBriefMcpServer({
  baseUrl = null,
  port = null,
  env = process.env,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  defaultAgent = 'external',
} = {}) {
  const origin = resolveBriefBridgeOrigin({ baseUrl, port, env })
  const effectiveTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_TIMEOUT_MS
  const fetchBridge = (pathname, { method = 'GET', body = null, signal = null } = {}) =>
    bridgeJsonFetch({ origin, pathname, method, body, fetchImpl, timeoutMs: effectiveTimeoutMs, signal })

  async function callTool(name, rawArgs, { signal = null } = {}) {
    if (signal?.aborted) return toolError('REQUEST_ABORTED', `Request to EG-Desk bridge at ${origin} was aborted.`)
    const args = clonePlainSafe(rawArgs ?? {})
    if (!plainObject(args)) return toolError('INVALID_PARAMS', 'Brief arguments must be JSON-serializable.')

    if (name === 'egdesk_brief_templates') {
      if (typeof args.name === 'string' && args.name.trim()) {
        const tpl = getVisualBriefTemplate(args.name)
        if (!tpl) {
          return toolError('TEMPLATE_NOT_FOUND', `Unknown template '${sanitizePublicText(args.name, 64)}'. Available: ${VISUAL_BRIEF_TEMPLATES.map(t => t.name).join(', ')}`)
        }
        return toolOk({
          ok: true,
          schemaVersion: VISUAL_BRIEF_SCHEMA_VERSION,
          template: tpl,
        })
      }
      return toolOk({
        ok: true,
        schemaVersion: VISUAL_BRIEF_SCHEMA_VERSION,
        layouts: VISUAL_BRIEF_LAYOUTS,
        displayModes: VISUAL_BRIEF_DISPLAY_MODES,
        tones: VISUAL_BRIEF_TONES,
        blockTypes: VISUAL_BRIEF_BLOCK_TYPES,
        limits: VISUAL_BRIEF_LIMITS,
        routingPolicy: VISUAL_BRIEF_ROUTING_POLICY,
        templates: VISUAL_BRIEF_TEMPLATES,
      })
    }

    if (name === 'egdesk_present_brief') {
      if (args.id !== undefined && (typeof args.id !== 'string' || !ID_RE.test(args.id.trim()))) {
        return toolError('INVALID_BRIEF_ID', 'Valid brief id is required')
      }
      const { replaceActive = true, dryRun = false, markdown = null, ...briefFields } = args
      if (hasForgedApprovalReceiptStatus(briefFields.blocks)) {
        return toolError(
          'APPROVAL_STATUS_FORBIDDEN',
          'approval-receipt blocks presented by an agent must start as pending without decidedAt; only user actions settle approvals.',
        )
      }
      const source = briefFields.source || { agent: defaultAgent }
      let checked
      if (typeof markdown === 'string' && markdown.trim() && !Array.isArray(briefFields.blocks)) {
        checked = markdownToVisualBrief(markdown, {
          title: briefFields.title || '',
          subtitle: briefFields.subtitle || '',
          layout: briefFields.layout || 'story',
          displayMode: briefFields.displayMode || 'auto',
          accent: briefFields.accent || 'primary',
          source,
          tags: briefFields.tags || [],
        })
        if (checked.ok && typeof briefFields.id === 'string' && briefFields.id.trim()) {
          checked = validateVisualBrief({ ...checked.brief, id: briefFields.id.trim() }, { assignId: true })
        }
      } else {
        checked = validateVisualBrief({ ...briefFields, source }, { assignId: true })
      }
      if (!checked.ok) {
        return toolError(
          'INVALID_BRIEF',
          'Visual Brief validation failed. Fix the fields below (or call egdesk_brief_templates for valid examples).',
          checked.errors
        )
      }
      if (hasForgedApprovalReceiptStatus(checked.brief?.blocks)) {
        return toolError(
          'APPROVAL_STATUS_FORBIDDEN',
          'approval-receipt blocks presented by an agent must start as pending without decidedAt; only user actions settle approvals.',
        )
      }
      if (dryRun === true) {
        return toolOk({
          ok: true,
          dryRun: true,
          brief: checked.brief,
          chatPointerLine: formatVisualBriefChatPointer({
            title: checked.brief.title,
            blockCount: checked.brief.blocks.length,
          }),
          warnings: checked.warnings,
        })
      }
      const res = await fetchBridge('/v1/brief/present', {
        method: 'POST',
        body: { brief: checked.brief, replaceActive: replaceActive !== false },
        signal,
      })
      if (!res.ok) {
        return toolError(res.code, res.message, {
          bridgeOrigin: origin,
          hint: 'Verify EG-Desk is running. You can still pass dryRun:true to validate the brief offline.',
          ...(res.details ? { validationErrors: res.details } : {}),
        })
      }
      const presentedTitle = res.data?.brief?.title || checked.brief.title
      const presentedBlockCount = res.data?.brief?.blocks?.length || checked.brief.blocks.length
      return toolOk({
        ok: true,
        bridgeOrigin: origin,
        briefId: res.data?.brief?.id || checked.brief.id,
        title: presentedTitle,
        layout: res.data?.brief?.layout || checked.brief.layout,
        blockCount: presentedBlockCount,
        chatPointerLine: formatVisualBriefChatPointer({
          title: presentedTitle,
          blockCount: presentedBlockCount,
        }),
        deliveredClients: res.data?.deliveredClients ?? 0,
        warnings: res.data?.warnings || checked.warnings || [],
      })
    }

    if (name === 'egdesk_brief_list') {
      const limit = Number.isSafeInteger(args.limit) && args.limit >= 1 && args.limit <= 40 ? args.limit : 10
      const res = await fetchBridge(`/v1/brief/list?limit=${limit}`, { signal })
      if (!res.ok) return toolError(res.code, res.message, { bridgeOrigin: origin })
      return toolOk({ ...(plainObject(res.data) ? res.data : {}), ok: true, bridgeOrigin: origin })
    }

    if (name === 'egdesk_brief_get') {
      let id = null
      if (args.id !== undefined) {
        if (typeof args.id !== 'string') {
          return toolError('INVALID_BRIEF_ID', 'id must match ^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$')
        }
        const trimmed = args.id.trim()
        if (!ID_RE.test(trimmed)) {
          return toolError('INVALID_BRIEF_ID', 'id must match ^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$')
        }
        id = trimmed
      }
      const pathname = id ? `/v1/brief/${encodeURIComponent(id)}` : '/v1/brief/latest'
      const res = await fetchBridge(pathname, { signal })
      if (!res.ok) return toolError(res.code, res.message, { bridgeOrigin: origin })
      const decisionSummary = res.data?.decisionSummary ?? summarizeBriefDecisions(res.data?.brief)
      const approvalSummary = res.data?.approvalSummary ?? summarizeBriefApprovals(res.data?.brief)
      const notesSummary = summarizeBriefUserNotes(res.data?.brief)
      const userNotes = Array.isArray(res.data?.userNotes) ? res.data.userNotes : notesSummary.userNotes
      const userNotesCount = Number.isSafeInteger(res.data?.userNotesCount) ? res.data.userNotesCount : userNotes.length
      return toolOk({
        ...(plainObject(res.data) ? res.data : {}),
        ok: true,
        bridgeOrigin: origin,
        ...(decisionSummary ? { decisionSummary } : {}),
        ...(approvalSummary ? { approvalSummary } : {}),
        userNotes,
        userNotesCount,
      })
    }

    if (name === 'egdesk_brief_dismiss') {
      const id = typeof args.id === 'string' ? args.id.trim() : ''
      if (!ID_RE.test(id)) {
        return toolError('INVALID_BRIEF_ID', 'Valid brief id is required')
      }
      const res = await fetchBridge(`/v1/brief/${encodeURIComponent(id)}`, { method: 'DELETE', signal })
      if (!res.ok) return toolError(res.code, res.message, { bridgeOrigin: origin })
      return toolOk({ ...(plainObject(res.data) ? res.data : {}), ok: true, bridgeOrigin: origin })
    }

    if (name === 'egdesk_canvas_context') {
      const res = await fetchBridge('/v1/brief/context', { signal })
      if (!res.ok) return toolError(res.code, res.message, { bridgeOrigin: origin })
      return toolOk({ ...(plainObject(res.data) ? res.data : {}), ok: true, bridgeOrigin: origin })
    }

    if (name === 'egdesk_update_brief') {
      const id = typeof args.id === 'string' ? args.id.trim() : ''
      if (!ID_RE.test(id)) {
        return toolError('INVALID_BRIEF_ID', 'Valid brief id is required')
      }
      const { id: _ignore, ...patch } = args
      const nestedBrief = plainObject(patch.brief) ? patch.brief : null
      if (
        hasForgedApprovalReceiptStatus(patch.blocks)
        || hasForgedApprovalReceiptStatus(patch.appendBlocks)
        || hasForgedApprovalReceiptStatus(nestedBrief?.blocks)
        || hasForgedApprovalReceiptStatus(nestedBrief?.appendBlocks)
      ) {
        return toolError(
          'APPROVAL_STATUS_FORBIDDEN',
          'approval-receipt blocks cannot set a non-pending status or decidedAt via egdesk_update_brief; only user actions settle approvals.',
        )
      }
      const res = await fetchBridge(`/v1/brief/${encodeURIComponent(id)}/update`, {
        method: 'POST',
        body: patch,
        signal,
      })
      if (!res.ok) {
        return toolError(res.code, res.message, {
          bridgeOrigin: origin,
          ...(res.details ? { validationErrors: res.details } : {}),
        })
      }
      return toolOk({
        ok: true,
        bridgeOrigin: origin,
        briefId: res.data?.brief?.id || id,
        title: res.data?.brief?.title || '',
        blockCount: res.data?.brief?.blocks?.length ?? 0,
        updatedAt: res.data?.brief?.updatedAt ?? null,
        deliveredClients: res.data?.deliveredClients ?? 0,
      })
    }

    if (name === 'egdesk_resource_utilization') {
      if (args.includeBriefSummary !== undefined && typeof args.includeBriefSummary !== 'boolean') {
        return toolError('INVALID_PARAMS', 'includeBriefSummary must be a boolean')
      }
      const includeBriefSummary = args.includeBriefSummary === true
      const res = await fetchBridge('/v1/resource-utilization', { signal })
      if (!res.ok) return toolError(res.code, res.message, { bridgeOrigin: origin })

      let briefData = null
      if (includeBriefSummary) {
        const briefRes = await fetchBridge('/v1/resource-utilization/brief', { signal })
        if (!briefRes.ok) return toolError(briefRes.code, briefRes.message, { bridgeOrigin: origin })
        briefData = briefRes.data
      }

      return toolOk(
        sanitizeResourceUtilizationPayload(res.data, {
          origin,
          briefData,
          includeBriefSummary,
        })
      )
    }

    return toolError('UNKNOWN_TOOL', `Unknown tool '${sanitizePublicText(String(name), 64)}'`)
  }

  async function handleMessage(message, { signal = null } = {}) {
    if (!plainObject(message) || message.jsonrpc !== JSONRPC || typeof message.method !== 'string') {
      return { jsonrpc: JSONRPC, id: jsonRpcId(message?.id) ?? null, error: { code: INVALID_REQUEST, message: 'Invalid JSON-RPC 2.0 request' } }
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
            protocolVersion: BRIEF_MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : BRIEF_MCP_PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: BRIEF_MCP_SERVER_NAME, version: BRIEF_MCP_SERVER_VERSION },
            instructions: 'Follow Philosophy #12: keep simple <=3-line answers quietly in chat; for comparisons, architectures, causal flows, or multi-card/file explanations, inspect visual blocks with egdesk_brief_templates and proactively call egdesk_present_brief to open an interactive Canvas Visual Brief with a concise 1-line chat pointer. Call egdesk_resource_utilization to inspect live machine/quota posture for clean self-regulation.',
          },
        }
      }
      case 'ping':
        return { jsonrpc: JSONRPC, id, result: {} }
      case 'tools/list':
        return { jsonrpc: JSONRPC, id, result: { tools: structuredClone(BRIEF_MCP_TOOLS) } }
      case 'tools/call': {
        const params = plainObject(message.params) ? message.params : null
        if (!params || typeof params.name !== 'string' || !params.name) {
          return { jsonrpc: JSONRPC, id, error: { code: INVALID_PARAMS, message: 'tools/call requires params.name' } }
        }
        if (params.arguments !== undefined && !plainObject(params.arguments)) {
          return { jsonrpc: JSONRPC, id, error: { code: INVALID_PARAMS, message: 'params.arguments must be an object' } }
        }
        const toolResult = await callTool(params.name, params.arguments || {}, { signal })
        return { jsonrpc: JSONRPC, id, result: toolResult }
      }
      default:
        return {
          jsonrpc: JSONRPC,
          id,
          error: { code: METHOD_NOT_FOUND, message: `Method '${sanitizePublicText(message.method, 64)}' is not supported` },
        }
    }
  }

  return {
    origin,
    tools: BRIEF_MCP_TOOLS,
    callTool,
    handleMessage,
  }
}
