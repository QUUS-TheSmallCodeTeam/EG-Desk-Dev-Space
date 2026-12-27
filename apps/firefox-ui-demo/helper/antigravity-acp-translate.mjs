// Pure ACP → EG-Desk internal reference translator, permission broker, and
// error classifier for Google Antigravity (`agy acp`).
//
// Translates ACP `session/update` notifications and `session/request_permission`
// server requests into EG-Desk's Codex-shaped internal vocabulary so
// CodexChatRuntime keeps every sanitizer, approval flow, and durable projection
// unchanged. Never logs or forwards raw thinking text, file bodies, or secrets.
import { MAX_SHOWN_FILES } from './codex-approval-facts.mjs'
import { MAX_TEXT, publicText, safeSlice } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { TURN_READ_TOOL } from './egdesk-ontology-turn-read.mjs'

export const ANTIGRAVITY_TRANSLATE_LIMITS = Object.freeze({
  maxAgentText: 8 * 1024 * 1024,
  maxDelta: MAX_TEXT,
  maxCommand: 2000,
  maxPath: 4096,
  maxChanges: MAX_SHOWN_FILES + 1, // one more than can be shown, so that the runtime sees that some are missing
  maxPlanSteps: 40,
  maxPendingPermissions: 100,
  maxDeniedLog: 64,
})

export const ANTIGRAVITY_USER_MESSAGES = Object.freeze({
  permissionDeclined: '권한 요청이 거부되어 작업을 실행하지 않았습니다.',
  permissionAutoDenied: '허용되지 않은 도구 권한 요청이 자동으로 거부되어 작업을 실행하지 않았습니다.',
  interrupted: 'Antigravity response was interrupted.',
  imageRejected: 'Antigravity가 이 그림을 받지 않았습니다. 그림의 크기나 형식을 바꿔 다시 보내 주세요.',
  messageTooLarge: '보낼 내용이 너무 커서 Antigravity에 보내지 못했습니다. 글이나 첨부를 줄여 다시 보내 주세요.',
  liveBrowserObserveOnly: 'Antigravity는 읽기 전용(관찰) 브라우저 카드만 허용합니다.',
})

const plainObject = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null
const strictPlainObject = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null ? value : null
}
const GOOGLE_SECRET_RE = /\b(?:AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z._-]{10,})\b|(?<![A-Za-z0-9_/-])1\/\/[0-9A-Za-z_-]{20,}/g
const safePublicText = (value, max) => publicText(String(value ?? '').replace(GOOGLE_SECRET_RE, '[REDACTED]'), max)
const idText = value => typeof value === 'string' && value.length > 0 && value.length <= 300 ? value : null
const shortText = (value, max) => typeof value === 'string' && value.trim() ? safePublicText(value.trim(), max) || null : null

const AUTH_PATTERN = /\b(?:unauthenticated|unauthorized|not (?:logged|signed) in|login required|re-?authenticate|sign in|auth(?:entication)? (?:required|failed|expired)|oauth)\b|\b(?:http(?:\/\d(?:\.\d)?)?(?:\s+status)?|status(?:[_\s-]?code)?)\s*[:=]?\s*401\b|\b401\s+(?:unauthorized|unauthenticated)\b/i
const QUOTA_PATTERN = /\b(?:quota|rate.?limit|resource_exhausted|too many requests|usage limit|capacity exhausted)\b|\b(?:http(?:\/\d(?:\.\d)?)?(?:\s+status)?|status(?:[_\s-]?code)?)\s*[:=]?\s*429\b|\b429\s+too\s+many\s+requests\b/i
const MODEL_PATTERN = /\b(?:model not found|invalid model|unknown model|unsupported model|model unavailable)\b/i
const PERMISSION_PATTERN = /\b(?:permission denied|forbidden|access denied)\b|\b(?:http(?:\/\d(?:\.\d)?)?(?:\s+status)?|status(?:[_\s-]?code)?)\s*[:=]?\s*403\b|\b403\s+forbidden\b/i
// Said only of a message that carried a picture: the same words about a message of text mean something else.
const IMAGE_PATTERN = /\b(?:payload|request|request entity|message|content) (?:is )?too large\b|\b(?:unsupported|invalid|corrupt(?:ed)?|undecodable) (?:inline )?image\b|\bimages? (?:(?:type|format|data|input)s? )?(?:is |are )?(?:not supported|unsupported|invalid|too large)\b/i

/**
 * Classifies an ACP RPC / transport error into EG-Desk's public error shape
 * ({ message, code, kind, origin: 'antigravity', codexErrorInfo? }).
 * pictures: the message that failed carried a picture.
 */
export function classifyAntigravityError(error, { pictures = false } = {}) {
  const code = error?.code
  const raw = extractErrorText(error)
  const stderr = typeof error?.stderrTail === 'string' ? error.stderrTail : ''
  const combined = `${raw}\n${stderr}`

  if (code === 'ENGINE_LOGIN_REQUIRED' || code === 401 || AUTH_PATTERN.test(combined)) {
    return {
      kind: 'auth',
      code: 'ENGINE_LOGIN_REQUIRED',
      codexErrorInfo: 'unauthorized',
      origin: 'antigravity',
      message: 'Antigravity 로그인이 필요합니다. 계정 설정에서 로그인한 뒤 다시 시도해 주세요.',
    }
  }
  if (code === 'ANTIGRAVITY_QUOTA_EXCEEDED' || code === 429 || QUOTA_PATTERN.test(combined)) {
    return {
      kind: 'quota',
      code: 'ANTIGRAVITY_QUOTA_EXCEEDED',
      codexErrorInfo: 'usageLimitExceeded',
      origin: 'antigravity',
      message: 'Antigravity 사용 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.',
    }
  }
  if (code === 'ACP_PROCESS_EXITED' || code === 'RUNTIME_LOST' || code === 'ACP_NOT_RUNNING' || code === 'ACP_NOT_CONNECTED') {
    return {
      kind: 'network',
      code: 'RUNTIME_LOST',
      codexErrorInfo: 'serverOverloaded',
      origin: 'antigravity',
      message: 'Antigravity 프로세스가 종료되어 응답을 완료하지 못했습니다.',
    }
  }
  if (code === 'ACP_WRITE_TOO_LARGE' && pictures !== true) {
    return {
      kind: 'input',
      code: 'ANTIGRAVITY_INPUT_TOO_LARGE',
      codexErrorInfo: 'badRequest',
      origin: 'antigravity',
      message: ANTIGRAVITY_USER_MESSAGES.messageTooLarge,
    }
  }
  if (code === 'ACP_WRITE_TOO_LARGE' || (pictures === true && IMAGE_PATTERN.test(combined))) {
    return {
      kind: 'input',
      code: 'ANTIGRAVITY_IMAGE_REJECTED',
      codexErrorInfo: 'badRequest',
      origin: 'antigravity',
      message: ANTIGRAVITY_USER_MESSAGES.imageRejected,
    }
  }
  if (code === 'MODEL_UNAVAILABLE' || MODEL_PATTERN.test(combined)) {
    return {
      kind: 'model',
      code: 'MODEL_UNAVAILABLE',
      codexErrorInfo: 'badRequest',
      origin: 'antigravity',
      message: '선택한 Antigravity 모델을 사용할 수 없습니다.',
    }
  }
  if (code === 403 || PERMISSION_PATTERN.test(combined)) {
    return {
      kind: 'permission',
      code: 'ANTIGRAVITY_PERMISSION_DENIED',
      codexErrorInfo: 'sandboxError',
      origin: 'antigravity',
      message: 'Antigravity 요청 권한이 거부되었습니다.',
    }
  }
  return {
    kind: 'unknown',
    code: typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'ANTIGRAVITY_ERROR',
    origin: 'antigravity',
    message: safePublicText(raw || 'Antigravity 요청을 처리하지 못했습니다.', 500) || 'Antigravity 요청을 처리하지 못했습니다.',
  }
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(block => (block?.type === 'text' && typeof block.text === 'string' ? block.text : '')).join('')
  }
  if (plainObject(content) && content.type === 'text' && typeof content.text === 'string') return content.text
  return ''
}

function mapToolStatus(status) {
  if (status === 'completed') return 'completed'
  if (status === 'failed' || status === 'error') return 'failed'
  if (status === 'cancelled' || status === 'declined') return 'declined'
  return 'inProgress'
}

function mapPlanStatus(status) {
  if (status === 'in_progress' || status === 'inProgress') return 'inProgress'
  if (status === 'completed') return 'completed'
  return 'pending'
}

// A move is said to be one, without its other place: ACP does not tell which of its places that is, so the runtime does not let it be allowed.
const changeTypeOf = kind => kind === 'delete' || kind === 'move' ? kind : 'update'

function toolLocationsToChanges(locations, kind, L) {
  const changeType = changeTypeOf(kind)
  const out = []
  for (const loc of Array.isArray(locations) ? locations : []) {
    const filePath = typeof loc === 'string' ? loc : typeof loc?.path === 'string' ? loc.path : null
    // A place without a path, or with one too long, stays in the list: the runtime counts it as not shown.
    out.push({ path: (filePath || '').slice(0, L.maxPath + 1), kind: { type: changeType } })
    if (out.length >= L.maxChanges) break
  }
  return out
}

// Every file a change names: its places, its changes (a hunk each) and its own input. The runtime refuses a change without any.
function namedChanges(update, rawInput, kind, L) {
  const changes = toolLocationsToChanges(update.locations, kind, L), seen = new Set(changes.map(change => change.path))
  const diffs = Array.isArray(update.content) ? update.content.filter(block => block?.type === 'diff').map(block => block.path) : []
  for (const filePath of [...diffs, rawInput.path, rawInput.TargetFile]) {
    if (typeof filePath !== 'string' || !filePath || seen.has(filePath) || changes.length >= L.maxChanges) continue
    seen.add(filePath)
    changes.push({ path: filePath.slice(0, L.maxPath + 1), kind: { type: changeTypeOf(kind) } })
  }
  return changes
}

// The files said so far, and those only other words about the same call name (a notice carries just what changed, and a request may carry just its id).
const withFilesOf = (changes, said, kind, L) => said
  ? [...changes, ...namedChanges(said, plainObject(said.rawInput) || {}, kind, L).filter(change => !changes.some(known => known.path === change.path))] : changes

/**
 * What an 'execute' call would run, from its own input: agy's run_command names it CommandLine (and Cwd), its call_mcp_tool ServerName, ToolName and
 * Arguments. null when the input does not say it or says two different things: a title is a description, never the command.
 */
function executedCommand(toolCall, rawInput) {
  // Arguments beside the command would run with it, and a list of them cannot be told from the rest of the command.
  if ([toolCall.args, rawInput.args].some(value => value != null && !plainObject(value) && !(Array.isArray(value) && !value.length))) return null
  const args = plainObject(toolCall.args) || {}
  const said = [rawInput.command, rawInput.CommandLine, args.command, args.CommandLine].filter(value => value != null && value !== '')
  if (said.length) return said.every(value => typeof value === 'string' && value === said[0]) && said[0].trim() ? said[0] : null
  const { ServerName, ToolName, ...input } = rawInput
  if (!idText(ServerName) || !idText(ToolName)) return null
  if (toolCall.args !== undefined && JSON.stringify(toolCall.args) !== JSON.stringify(rawInput)) return null
  return `연결된 도구 ${ToolName} (${ServerName})\n${JSON.stringify(input.Arguments !== undefined && Object.keys(input).length === 1 ? input.Arguments : input, null, 2)}`
}
// What else came with a command, but for the parts EG-Desk shows or that only say how long to wait: [name, value], said as they came (requestExtras).
const KNOWN_INPUT = new Set(['command', 'CommandLine', 'Cwd', 'BypassSandbox', 'WaitMsBeforeAsync', 'Blocking', 'explanation'])
const otherInput = (toolCall, rawInput) => idText(rawInput.ServerName) && idText(rawInput.ToolName) ? []
  : [rawInput, plainObject(toolCall.args) || {}].flatMap(Object.entries).filter(([name, value]) => !KNOWN_INPUT.has(name) && value != null && value !== '' && value !== false && !(Array.isArray(value) && !value.length))
const executedIn = (toolCall, rawInput, cwd) => [rawInput.Cwd, plainObject(toolCall.args)?.Cwd, cwd].find(value => typeof value === 'string' && value) ?? null

function safeToolItem(update, cwd, L) {
  const id = idText(update.toolCallId)
  if (!id) return null
  const kind = typeof update.kind === 'string' ? update.kind : 'other'
  const status = mapToolStatus(update.status)
  const rawInput = plainObject(update.rawInput) || {}
  if (kind === 'execute') {
    const command = shortText(executedCommand(update, rawInput) || update.title, L.maxCommand) || 'command'
    return { id, type: 'commandExecution', status, command, cwd: executedIn(update, rawInput, cwd), exitCode: null, durationMs: null }
  }
  if (kind === 'edit' || kind === 'delete' || kind === 'move') {
    return { id, type: 'fileChange', status, changes: namedChanges(update, rawInput, kind, L) }
  }
  const tool = shortText(update.title || kind, 120) || 'tool'
  return { id, type: 'dynamicToolCall', status, tool }
}

/**
 * Translates ACP `session/update` payloads into EG-Desk internal notifications
 * (`turn/started`, `item/started`, `item/agentMessage/delta`, `item/completed`,
 * `turn/plan/updated`, `turn/completed`).
 */
export function createAntigravityTranslator({ threadId, cwd = null, limits = {} } = {}) {
  if (!idText(threadId)) throw new TypeError('createAntigravityTranslator requires threadId')
  const L = { ...ANTIGRAVITY_TRANSLATE_LIMITS, ...limits }

  let currentTurn = null
  let messageSeq = 0
  let openMessage = null // { itemId, text }
  let hasAssistantText = false
  const tools = new Map() // toolCallId → safeItem
  // toolCallId → what its notices said it does, each part in its newest words: a permission request may name the call only by its id
  const toolInputs = new Map()
  const noteInput = update => {
    if (!idText(update.toolCallId)) return
    const diffs = Array.isArray(update.content) ? update.content.filter(block => block?.type === 'diff').map(({ type, path }) => ({ type, path })) : []
    const said = { ...(typeof update.kind === 'string' ? { kind: update.kind } : {}), ...(plainObject(update.rawInput) ? { rawInput: update.rawInput, args: update.args } : update.args != null ? { args: update.args } : {}),
      ...(Array.isArray(update.locations) ? { locations: update.locations } : {}), ...(diffs.length ? { content: diffs } : {}) }
    if (Object.keys(said).length) toolInputs.set(update.toolCallId, { ...toolInputs.get(update.toolCallId), ...said })
  }
  const stats = {
    updates: 0,
    withheld: { thoughtChunks: 0 },
    ignored: {},
    unrecognized: {},
    truncatedText: 0,
  }

  const FORBIDDEN_COUNTER_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
  const MAX_COUNTER_KEYS = 64
  const bump = (bucket, key) => {
    const raw = typeof key === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(key) && !FORBIDDEN_COUNTER_KEYS.has(key) ? key : 'other'
    const slot = Object.hasOwn(bucket, raw) || Object.keys(bucket).length < MAX_COUNTER_KEYS ? raw : 'other'
    bucket[slot] = (Object.hasOwn(bucket, slot) ? bucket[slot] : 0) + 1
  }
  const n = (method, params, turnId = currentTurn) => ({ method, params: { threadId, turnId, ...params } })

  function flushMessage(phase = null) {
    if (!openMessage) return []
    const item = { id: openMessage.itemId, type: 'agentMessage', text: openMessage.text, phase }
    openMessage = null
    return [n('item/completed', { item })]
  }

  return {
    beginTurn(turnId) {
      if (!idText(turnId)) throw new TypeError('beginTurn requires turnId')
      currentTurn = turnId
      messageSeq = 0
      openMessage = null
      hasAssistantText = false
      tools.clear()
      return [n('turn/started', { turn: { id: turnId, status: 'inProgress', items: [] } }, turnId)]
    },

    translateUpdate(params) {
      if (!currentTurn) return []
      const update = plainObject(params?.update)
      if (!update || typeof update.sessionUpdate !== 'string') {
        bump(stats.unrecognized, 'malformed')
        return []
      }
      stats.updates++
      switch (update.sessionUpdate) {
        case 'agent_message_chunk': {
          const text = extractTextFromContent(update.content)
          if (!text) return []
          const events = []
          if (!openMessage) {
            const itemId = `${currentTurn}:msg:${++messageSeq}`
            openMessage = { itemId, text: '' }
            events.push(n('item/started', { item: { id: itemId, type: 'agentMessage', text: '', phase: null } }))
          }
          const remaining = L.maxAgentText - openMessage.text.length
          if (remaining <= 0) { stats.truncatedText++; return events }
          const chunk = text.length > remaining ? safeSlice(text, remaining) : text
          if (chunk.length < text.length) stats.truncatedText++
          if (!chunk) return events
          if (chunk.trim()) hasAssistantText = true
          openMessage.text += chunk
          for (let offset = 0; offset < chunk.length; ) {
            let end = Math.min(chunk.length, offset + L.maxDelta)
            if (end < chunk.length) {
              const hi = chunk.charCodeAt(end - 1), lo = chunk.charCodeAt(end)
              if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) end--
            }
            if (end <= offset) end = Math.min(chunk.length, offset + 1)
            events.push(n('item/agentMessage/delta', { itemId: openMessage.itemId, delta: chunk.slice(offset, end) }))
            offset = end
          }
          return events
        }
        case 'agent_thought_chunk':
          stats.withheld.thoughtChunks++
          return []
        case 'tool_call': {
          const item = safeToolItem(update, cwd, L)
          if (!item) return []
          noteInput(update)
          const events = flushMessage('commentary')
          tools.set(item.id, item)
          events.push(n('item/started', { item }))
          if (item.status !== 'inProgress') events.push(n('item/completed', { item }))
          return events
        }
        case 'tool_call_update': {
          const id = idText(update.toolCallId)
          if (!id) return []
          noteInput(update)
          const prev = tools.get(id)
          const item = prev
            ? { ...prev, status: update.status ? mapToolStatus(update.status) : prev.status, ...(prev.type === 'fileChange' ? { changes: withFilesOf(prev.changes, toolInputs.get(id), toolInputs.get(id)?.kind, L) } : {}) }
            : safeToolItem(update, cwd, L)
          if (!item) return []
          tools.set(id, item)
          const events = !prev ? flushMessage('commentary') : []
          if (!prev) events.push(n('item/started', { item: { ...item, status: 'inProgress' } }))
          if (item.status !== 'inProgress' && (!prev || prev.status === 'inProgress')) events.push(n('item/completed', { item }))
          return events
        }
        case 'plan': {
          const entries = Array.isArray(update.entries) ? update.entries : []
          return [n('turn/plan/updated', {
            explanation: null,
            plan: entries.slice(0, L.maxPlanSteps).filter(plainObject).map(entry => ({
              step: publicText(entry.content || entry.title || '', 1000),
              status: mapPlanStatus(entry.status),
            })).filter(step => step.step),
          })]
        }
        case 'usage_update':
        case 'available_commands_update':
        case 'current_mode_update':
        case 'config_option_update':
          bump(stats.ignored, update.sessionUpdate)
          return []
        default:
          bump(stats.unrecognized, update.sessionUpdate)
          return []
      }
    },

    toolInput: toolCallId => toolInputs.get(toolCallId) ?? null,
    /** What a call said it does, for a permission request that names the call only by its id. */
    toolName: toolCallId => { const item = tools.get(toolCallId); return item?.tool ?? item?.command ?? null },
    /** True once this turn has words of its own: then `finishTurn` adds no `fallbackMessage`. */
    hasSaid: () => hasAssistantText,

    finishTurn({ status = 'completed', error = null, fallbackMessage = null } = {}) {
      if (!currentTurn) return []
      const turnId = currentTurn
      const events = flushMessage(status === 'completed' ? 'final_answer' : null)
      for (const item of tools.values()) {
        if (item.status === 'inProgress') {
          const terminalStatus = status === 'completed' ? 'completed' : status === 'interrupted' ? 'declined' : 'failed'
          events.push(n('item/completed', { item: { ...item, status: terminalStatus } }, turnId))
        }
      }
      if (status === 'completed' && !hasAssistantText && typeof fallbackMessage === 'string' && fallbackMessage.trim()) {
        const itemId = `${turnId}:msg:${++messageSeq}`
        const text = fallbackMessage.trim()
        events.push(n('item/started', { item: { id: itemId, type: 'agentMessage', text: '', phase: null } }, turnId))
        events.push(n('item/agentMessage/delta', { itemId, delta: text }, turnId))
        events.push(n('item/completed', { item: { id: itemId, type: 'agentMessage', text, phase: 'final_answer' } }, turnId))
      }
      events.push(n('turn/completed', {
        turn: {
          id: turnId,
          status,
          items: [],
          ...(error ? { error } : {}),
        },
      }, turnId))
      currentTurn = null
      hasAssistantText = false
      tools.clear()
      toolInputs.clear()
      return events
    },

    stats: () => structuredClone(stats),
  }
}

/**
 * Routes ACP `session/request_permission` requests into EG-Desk's existing
 * approval cards (`item/commandExecution/requestApproval` and
 * `item/fileChange/requestApproval`), or safely declines and records any
 * request that cannot be safely displayed or approved.
 */
const READ_ONLY_PERMISSION_KINDS = new Set(['', 'read', 'other', 'fetch', 'search'])
const READ_ONLY_MCP_TOOL_EXACT = /^(?:Run\s+)?(?:mcp__?)?egdesk-cards(?:\s*[:/.]\s*|__?)(?:egdesk_list_cards|egdesk_read_card)(?:\(\))?$/
const READ_ONLY_ONTOLOGY_TURN_TOOL_EXACT = new RegExp(`^(?:Run\\s+)?(?:mcp__?)?egdesk-cards(?:\\s*[:/.]\\s*|__?)${TURN_READ_TOOL}(?:\\(\\))?$`)
const READ_ONLY_SINGLE_TOOL_EXACT = /^(?:Run\s+)?(?:mcp__?)?egdesk(?:\s*[:/.]\s*|__?)egdesk(?:\(\))?$/ // 임시 이름
const READ_ONLY_CARD_TOOL_NAMES = new Set(['egdesk_list_cards', 'egdesk_read_card'])

function isSingleToolReadOnlyArguments(rawArgs, { allowCardTools = false, allowTurnOntologyRead = false } = {}) {
  if (rawArgs === undefined || rawArgs === null) return true
  const obj = strictPlainObject(rawArgs)
  if (!obj) return false
  if (obj.action === undefined || obj.action === null || (typeof obj.action === 'string' && obj.action.trim() === '')) {
    return true
  }
  if (typeof obj.action !== 'string') return false
  const action = obj.action.trim()
  if (allowCardTools && READ_ONLY_CARD_TOOL_NAMES.has(action)) return true
  if (allowTurnOntologyRead && action === TURN_READ_TOOL) return true
  return false
}

function isReadOnlyEgdeskLazyMcpCall(toolCall, kind, rawInput, { allowCardTools = false, allowTurnOntologyRead = false, allowSingleToolReadOnlyMcp = false } = {}) {
  if (!allowCardTools && !allowTurnOntologyRead) return false
  if (kind !== 'execute' && !READ_ONLY_PERMISSION_KINDS.has(kind)) return false
  const safeRawInput = strictPlainObject(rawInput)
  if (!safeRawInput) return false
  if (safeRawInput.command || (Array.isArray(toolCall.locations) && toolCall.locations.length > 0)) return false
  if (toolCall.name !== 'call_mcp_tool') return false
  if (toolCall.toolName !== undefined && toolCall.toolName !== 'call_mcp_tool') return false
  if (!Object.hasOwn(safeRawInput, 'ServerName') || !Object.hasOwn(safeRawInput, 'ToolName')) return false
  if (typeof safeRawInput.ToolName !== 'string') return false
  if (Object.hasOwn(safeRawInput, 'Arguments') && safeRawInput.Arguments !== undefined && !strictPlainObject(safeRawInput.Arguments)) return false
  if (toolCall.args !== undefined) {
    const args = strictPlainObject(toolCall.args)
    if (!args) return false
    if (args.command) return false
    if (!Object.hasOwn(args, 'ServerName') || !Object.hasOwn(args, 'ToolName')) return false
    if (args.ServerName !== safeRawInput.ServerName || args.ToolName !== safeRawInput.ToolName) return false
    if (Object.hasOwn(args, 'Arguments') && args.Arguments !== undefined && !strictPlainObject(args.Arguments)) return false
  }
  if (allowSingleToolReadOnlyMcp && safeRawInput.ServerName === 'egdesk' && safeRawInput.ToolName === 'egdesk') {
    return isSingleToolReadOnlyArguments(safeRawInput.Arguments, { allowCardTools, allowTurnOntologyRead })
  }
  if (safeRawInput.ServerName !== 'egdesk-cards') return false
  if (allowCardTools && READ_ONLY_CARD_TOOL_NAMES.has(safeRawInput.ToolName)) return true
  if (allowTurnOntologyRead && safeRawInput.ToolName === TURN_READ_TOOL) return true
  return false
}

function isReadOnlyEgdeskMcpPermission(toolCall, kind, rawInput, { allowCardTools = false, allowTurnOntologyRead = false, allowSingleToolReadOnlyMcp = false } = {}) {
  if (!allowCardTools && !allowTurnOntologyRead) return false
  if (!READ_ONLY_PERMISSION_KINDS.has(kind)) return false
  if (rawInput.command || (Array.isArray(toolCall.locations) && toolCall.locations.length > 0)) return false
  const explicit = [toolCall.name, toolCall.toolName]
    .filter(v => typeof v === 'string')
    .map(v => v.trim())
    .filter(Boolean)
  if (explicit.length === 0) return false
  if (allowSingleToolReadOnlyMcp && explicit.every(name => READ_ONLY_SINGLE_TOOL_EXACT.test(name))) {
    return isSingleToolReadOnlyArguments(rawInput, { allowCardTools, allowTurnOntologyRead })
  }
  if (allowCardTools && explicit.every(name => READ_ONLY_MCP_TOOL_EXACT.test(name))) return true
  if (allowTurnOntologyRead && explicit.every(name => READ_ONLY_ONTOLOGY_TURN_TOOL_EXACT.test(name))) return true
  return false
}

export function createAntigravityPermissionBroker({
  threadId,
  nextRpcId = null,
  limits = {},
  now = Date.now,
  allowReadOnlyMcpTools = false,
  allowTurnOntologyRead = false,
  allowSingleToolReadOnlyMcp = false, // 임시 이름
} = {}) {
  if (!idText(threadId)) throw new TypeError('createAntigravityPermissionBroker requires threadId')
  const L = { ...ANTIGRAVITY_TRANSLATE_LIMITS, ...limits }
  let counter = 0
  const makeId = typeof nextRpcId === 'function' ? nextRpcId : () => `antigravity:${threadId}:perm:${++counter}`
  const pending = new Map() // rpcId → { acpReqId, threadId, turnId, allowOnceOptionId, rejectOnceOptionId }
  const deniedLog = []
  const turnOntologyAllowed = () => (typeof allowTurnOntologyRead === 'function' ? allowTurnOntologyRead() === true : allowTurnOntologyRead === true)
  const stats = {
    routed: 0,
    approved: 0,
    declined: 0,
    cancelled: 0,
    autoDenied: 0,
    ...((allowReadOnlyMcpTools || turnOntologyAllowed()) ? { autoApprovedReadOnlyMcp: 0 } : {}),
  }

  function recordDenial(reason, toolCall) {
    stats.autoDenied++
    deniedLog.push({
      at: now(),
      reason,
      toolCallId: idText(toolCall?.toolCallId) || null,
      kind: typeof toolCall?.kind === 'string' ? toolCall.kind.slice(0, 40) : null,
    })
    if (deniedLog.length > L.maxDeniedLog) deniedLog.shift()
  }

  function safeDenyResponse(rejectOptionId) {
    return rejectOptionId
      ? { outcome: { outcome: 'selected', optionId: rejectOptionId } }
      : { outcome: { outcome: 'cancelled' } }
  }

  return {
    request(acpReqId, params, { turnId = null, cwd = null, noted = null } = {}) {
      const p = plainObject(params)
      const toolCall = plainObject(p?.toolCall)
      const options = Array.isArray(p?.options) ? p.options.filter(plainObject) : []
      const allowOnce = options.find(opt => opt.kind === 'allow_once' && idText(opt.optionId)) || null
      const rejectOnce = options.find(opt => opt.kind === 'reject_once' && idText(opt.optionId)) || null

      if (!toolCall || !idText(toolCall.toolCallId) || !allowOnce) {
        const reason = !toolCall ? 'invalid_request' : !allowOnce ? 'no_allow_once_option' : 'missing_tool_call_id'
        recordDenial(reason, toolCall)
        return { response: safeDenyResponse(rejectOnce?.optionId || null), denied: true, reason }
      }
      if (pending.size >= L.maxPendingPermissions) {
        recordDenial('too_many_pending', toolCall)
        return { response: safeDenyResponse(rejectOnce?.optionId || null), denied: true, reason: 'too_many_pending' }
      }

      const kind = typeof toolCall.kind === 'string' ? toolCall.kind : ''
      const rawInput = plainObject(toolCall.rawInput) || {}
      let method = null
      let extraParams = {}
      if (isReadOnlyEgdeskLazyMcpCall(toolCall, kind, rawInput, {
        allowCardTools: allowReadOnlyMcpTools === true,
        allowTurnOntologyRead: turnOntologyAllowed(),
        allowSingleToolReadOnlyMcp: allowSingleToolReadOnlyMcp === true,
      })) {
        stats.autoApprovedReadOnlyMcp = (stats.autoApprovedReadOnlyMcp || 0) + 1
        return {
          response: { outcome: { outcome: 'selected', optionId: allowOnce.optionId } },
          autoApproved: true,
        }
      }
      if (kind === 'execute') {
        // The whole command goes to the runtime, which shows it whole or keeps it from being allowed. Only a title: it is said as the reason, and the
        // runtime does not allow a command nobody has seen.
        const call = toolCall.rawInput === undefined && toolCall.args === undefined && noted ? { rawInput: plainObject(noted.rawInput) || {}, args: noted.args } : { rawInput, args: toolCall.args }
        // As it came: the runtime masks what it keeps and must know that it did.
        const command = executedCommand(call, call.rawInput)
        if (!command && !shortText(toolCall.title, 1000)) {
          recordDenial('missing_command', toolCall)
          return { response: safeDenyResponse(rejectOnce?.optionId || null), denied: true, reason: 'missing_command' }
        }
        method = 'item/commandExecution/requestApproval'
        extraParams = {
          command, ...(command ? {} : { commandUnknown: true }), cwd: executedIn(call, call.rawInput, cwd),
          ...([call.rawInput, plainObject(call.args)].some(input => input && input.BypassSandbox != null && input.BypassSandbox !== false) ? { outsideSandbox: true } : {}),
          ...(command && otherInput(call, call.rawInput).length ? { otherInput: otherInput(call, call.rawInput) } : {}),
        }
      } else if (kind === 'edit' || kind === 'delete' || kind === 'move') {
        method = 'item/fileChange/requestApproval'
        // The files are said with the request too: it may come without a tool_call update before it, or leave out those a later update added.
        extraParams = { changes: withFilesOf(safeToolItem(toolCall, null, L).changes, noted, kind, L) }
      } else if (isReadOnlyEgdeskMcpPermission(toolCall, kind, rawInput, {
        allowCardTools: allowReadOnlyMcpTools === true,
        allowTurnOntologyRead: turnOntologyAllowed(),
        allowSingleToolReadOnlyMcp: allowSingleToolReadOnlyMcp === true,
      })) {
        // Strictly allow-once for EG-Desk's own read-only MCP tools when their
        // respective flags are on (`egdesk_list_cards`/`egdesk_read_card` under
        // EGDESK_ENGINE_ANTIGRAVITY_MCP, `egdesk_read_turn_ontology` under
        // EGDESK_ONTOLOGY_TURN_READ).
        stats.autoApprovedReadOnlyMcp = (stats.autoApprovedReadOnlyMcp || 0) + 1
        return {
          response: { outcome: { outcome: 'selected', optionId: allowOnce.optionId } },
          autoApproved: true,
        }
      } else {
        // Unsupported/unknown ACP permission kind: safely decline and record.
        recordDenial('unsupported_tool_kind', toolCall)
        return { response: safeDenyResponse(rejectOnce?.optionId || null), denied: true, reason: 'unsupported_tool_kind' }
      }

      const rpcId = makeId()
      const reason = shortText(toolCall.title, 1000)
      pending.set(rpcId, {
        rpcId,
        acpReqId,
        threadId,
        turnId: idText(turnId),
        allowOnceOptionId: allowOnce.optionId,
        rejectOnceOptionId: rejectOnce?.optionId || null,
      })
      stats.routed++
      return {
        serverRequest: {
          id: rpcId,
          method,
          params: {
            threadId,
            turnId: idText(turnId),
            itemId: toolCall.toolCallId,
            ...(reason ? { reason } : {}),
            ...extraParams,
            // One-time approval only: never silently delegate persistent allow_always.
            availableDecisions: ['accept', 'decline', 'cancel'],
          },
        },
      }
    },

    respond(rpcId, result, error) {
      const entry = pending.get(rpcId)
      if (!entry) return null
      pending.delete(rpcId)
      const resolvedNotification = {
        method: 'serverRequest/resolved',
        params: { threadId: entry.threadId, turnId: entry.turnId, requestId: entry.rpcId },
      }
      const decision = error === undefined ? plainObject(result)?.decision : null
      if (decision === 'accept') {
        stats.approved++
        return {
          acpReqId: entry.acpReqId,
          turnId: entry.turnId,
          decision: 'accept',
          response: { outcome: { outcome: 'selected', optionId: entry.allowOnceOptionId } },
          resolvedNotification,
        }
      }
      if (decision === 'decline') {
        stats.declined++
        return {
          acpReqId: entry.acpReqId,
          turnId: entry.turnId,
          decision: 'decline',
          response: safeDenyResponse(entry.rejectOnceOptionId),
          resolvedNotification,
        }
      }
      stats.cancelled++
      return {
        acpReqId: entry.acpReqId,
        turnId: entry.turnId,
        decision: 'cancel',
        response: { outcome: { outcome: 'cancelled' } },
        resolvedNotification,
      }
    },

    abortAll() {
      const notifications = []
      for (const entry of pending.values()) {
        notifications.push({
          method: 'serverRequest/resolved',
          params: { threadId: entry.threadId, turnId: entry.turnId, requestId: entry.rpcId },
        })
      }
      pending.clear()
      return notifications
    },

    owns: rpcId => pending.has(rpcId),
    size: () => pending.size,
    deniedLog: () => deniedLog.map(entry => ({ ...entry })),
    stats: () => ({ ...stats }),
  }
}
