// Single-tool MCP (`egdesk`) integration helpers for EG-Desk embedded chat engines
// (Antigravity ACP, Claude SDK in-process MCP, and Codex app-server dynamicTools).
//
// Reuses `createEgdeskMcpServer` from `./egdesk-mcp-core.mjs` for guidance,
// server-side call ordering, session token verification, and schema validation
// (zero handler or rule duplication) while preserving every engine's existing
// session/room/board scope, execution policy, and permission boundaries.

import {
  EGDESK_SINGLE_TOOL_MCP_FLAG,
  EGDESK_UNIFIED_MCP_TOOL,
  EGDESK_UNIFIED_MCP_TOOL_NAME,
  createEgdeskMcpServer,
  isSingleToolMcpEnabled,
  sanitizeGuidanceText,
} from './egdesk-mcp-core.mjs'
import {
  EGDESK_MCP_SERVER_NAME,
  boundedCallToolResult,
  createEgdeskClaudeMcp,
  mcpToolsFromSpecs,
} from './egdesk-claude-mcp.mjs'
import { CLAUDE_MCP_OUTPUT_LIMIT_TOKENS } from './egdesk-claude-limits.mjs'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { withOneToolInstructions } from './egdesk-own-tools-isolation.mjs'

const JSONRPC = '2.0'
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const asPlainObject = value => (isPlainObject(value) ? value : null)
const idText = value => (typeof value === 'string' && value.length > 0 && value.length <= 300 ? value : null)
const jsonRpcId = value =>
  typeof value === 'string' ? (value.length <= 300 ? value : undefined) : Number.isSafeInteger(value) ? value : undefined
const safeErrMsg = (error, fallback) => publicText(extractErrorText(error).toWellFormed(), 300) || fallback

// 임시 이름: 엔진 어댑터 단일 도구 MCP 플래그 해석 헬퍼
export function resolveSingleToolMcpFlag(options = {}) { // 임시 이름
  const { singleToolMcp = undefined, env = null } = asPlainObject(options) || {}
  if (typeof singleToolMcp === 'function') {
    try { return singleToolMcp() === true } catch { return false }
  }
  if (typeof singleToolMcp === 'boolean') return singleToolMcp
  if (env && Object.hasOwn(env, EGDESK_SINGLE_TOOL_MCP_FLAG)) {
    return isSingleToolMcpEnabled(env)
  }
  return false
}

function buildScopedUnavailableContext({ origin, board = null, visibleCards = [], visibleCardsRead = false, selectedCards = [], selectedCardsRead = false, note = null } = {}) {
  const unavailable = []
  const boardRead = Boolean(board)
  if (!boardRead) unavailable.push({ field: 'board', reason: '세션에 바인딩된 보드 정보가 없습니다.' })
  if (!visibleCardsRead) unavailable.push({ field: 'visibleCards', reason: '보이는 카드 목록을 읽지 못했습니다.' })
  if (!selectedCardsRead) unavailable.push({ field: 'selectedCards', reason: '선택 카드 정보를 읽지 못했습니다.' })
  unavailable.push({ field: 'ongoingWork', reason: '세션 범위 컨텍스트에서는 진행 중 작업 요약을 별도로 노출하지 않습니다.' })
  return {
    bridgeOrigin: origin,
    reachable: true,
    status: unavailable.length === 0 ? 'ok' : 'partial',
    note: note || (unavailable.length === 0
      ? '현재 세션 범위의 EG-Desk 컨텍스트를 읽었습니다.'
      : `현재 세션 범위 컨텍스트를 읽었습니다(미제공 항목: ${unavailable.map(u => u.field).join(', ')}).`),
    board,
    boardRead,
    visibleCards,
    visibleCardsCount: visibleCards.length,
    visibleCardsRead,
    selectedCards,
    selectedCardsRead,
    ongoingWork: null,
    ongoingWorkRead: false,
    unavailable,
  }
}

/**
 * Antigravity ACP loopback MCP RPC wrapper (`// 임시 이름`).
 *
 * Wraps `antigravity-card-mcp-server.mjs`'s `handleRpc` per session nonce so
 * `tools/list` exposes ONLY the single `egdesk` tool, enforces guidance-first
 * ordering via `createEgdeskMcpServer`, and delegates every allowed action back
 * to `innerHandleRpc(rpc, sessionContext, sessionNonce)` so `boardId`/`roomScope`/
 * opaque URL/private browsing restrictions stay byte-for-byte intact.
 */
const MAX_ANTIGRAVITY_RPC_SESSIONS = 256

export function createAntigravitySingleToolRpcWrapper(options = {}) { // 임시 이름
  const {
    port = null,
    env = process.env,
    fetchImpl = fetch,
    readFile = undefined,
  } = asPlainObject(options) || {}
  const sessions = new Map() // nonceKey -> Promise<core>
  let innerSeq = 0

  function sessionKeyFor(sessionContext, sessionNonce) {
    if (typeof sessionNonce === 'string' && sessionNonce.length > 0) return sessionNonce
    try {
      const ctx = isPlainObject(sessionContext) ? sessionContext : null
      const rs = ctx?.roomScope
      const rsKey = typeof rs === 'string'
        ? rs
        : (isPlainObject(rs) ? [rs.boardId ?? null, rs.board ?? null, rs.activeBoardOnly === true] : null)
      return `__direct__:${JSON.stringify([ctx?.boardId ?? null, rsKey, ctx?.clientThreadId ?? null, ctx?.threadId ?? null])}`
    } catch {
      return '__direct__:invalid'
    }
  }

  async function buildSessionCore(sessionContext, sessionNonce, innerHandleRpc) {
    const listReply = await innerHandleRpc(
      { jsonrpc: JSONRPC, id: `ag-list-${++innerSeq}`, method: 'tools/list', params: {} },
      sessionContext,
      sessionNonce,
    )
    const innerTools = (Array.isArray(listReply?.result?.tools) ? listReply.result.tools : [])
      .filter(t => isPlainObject(t) && typeof t.name === 'string' && t.name.length > 0 && !FORBIDDEN_KEYS.has(t.name))
    const hasListCards = innerTools.some(t => t.name === 'egdesk_list_cards')

    const customActions = innerTools.map(tool => ({
      action: tool.name,
      group: tool.name === 'egdesk_list_cards' || tool.name === 'egdesk_read_card' ? 'card' : 'ontology',
      description: tool.description || '',
      argsSchema: tool.inputSchema || { type: 'object', properties: {} },
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
      async execute(args, { callContext = null } = {}) {
        const liveContext = callContext?.sessionContext ?? sessionContext
        const liveInner = callContext?.innerHandleRpc ?? innerHandleRpc
        const reply = await liveInner(
          {
            jsonrpc: JSONRPC,
            id: `ag-call-${++innerSeq}`,
            method: 'tools/call',
            params: { name: tool.name, arguments: args },
          },
          liveContext,
          sessionNonce,
        )
        if (reply?.error) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  error: {
                    code: 'INVALID_ARGS',
                    message: safeErrMsg(reply.error, 'Tool call rejected'),
                  },
                }, null, 2),
              },
            ],
          }
        }
        return reply?.result || {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'EMPTY_RESPONSE', message: 'Empty card MCP response' } }) }],
        }
      },
    }))

    return createEgdeskMcpServer({
      port,
      env,
      fetchImpl,
      ...(readFile ? { readFile } : {}),
      customActions,
      async getGuidanceContext({ origin, callContext = null }) {
        const liveContext = callContext?.sessionContext ?? sessionContext
        const liveInner = callContext?.innerHandleRpc ?? innerHandleRpc
        const rs = liveContext?.roomScope
        const roomScopeBoardId = typeof rs === 'string' && rs.trim() && rs.trim() !== 'active'
          ? rs.trim()
          : (isPlainObject(rs) && typeof rs.boardId === 'string' && rs.boardId.trim() ? rs.boardId.trim() : null)
        const scopedBoardId = typeof liveContext?.boardId === 'string' && liveContext.boardId.trim()
          ? liveContext.boardId.trim()
          : roomScopeBoardId
        const board = scopedBoardId ? { id: scopedBoardId, title: '' } : null

        if (!hasListCards) {
          return buildScopedUnavailableContext({ origin, board })
        }
        const cardsReply = await liveInner(
          {
            jsonrpc: JSONRPC,
            id: `ag-ctx-${++innerSeq}`,
            method: 'tools/call',
            params: { name: 'egdesk_list_cards', arguments: {} },
          },
          liveContext,
          sessionNonce,
        )
        let parsed = null
        try {
          const text = cardsReply?.result?.content?.[0]?.text
          if (typeof text === 'string') parsed = JSON.parse(text)
        } catch { parsed = null }

        const cardsOk = !cardsReply?.error && cardsReply?.result?.isError !== true && Array.isArray(parsed?.cards)
        const rawCards = cardsOk ? parsed.cards.filter(c => isPlainObject(c) && typeof c.cardId === 'string' && c.cardId.length > 0) : []
        const visibleCards = rawCards.map(c => {
          const isOpaque = c.opaque === true
          return {
            cardId: c.cardId,
            kind: c.type || 'card',
            title: isOpaque ? '' : sanitizeGuidanceText(c.title || '', 140),
            ...(c.selected === true ? { selected: true } : {}),
            ...(c.focused === true ? { focused: true } : {}),
            ...(isOpaque ? { opaque: true } : {}),
          }
        })
        const selectedCards = visibleCards
          .filter(c => c.selected || c.focused)
          .map(c => ({
            cardId: c.cardId,
            kind: c.kind,
            title: c.opaque ? '' : c.title,
            ...(c.opaque ? { opaque: true } : {}),
          }))

        return buildScopedUnavailableContext({
          origin,
          board,
          visibleCards,
          visibleCardsRead: cardsOk,
          selectedCards,
          selectedCardsRead: cardsOk,
        })
      },
    })
  }

  function getOrCreateSessionCore(sessionContext, sessionNonce, innerHandleRpc) {
    const key = sessionKeyFor(sessionContext, sessionNonce)
    const existing = sessions.get(key)
    if (existing) {
      sessions.delete(key)
      sessions.set(key, existing)
      return existing
    }
    const pending = buildSessionCore(sessionContext, sessionNonce, innerHandleRpc).catch(err => {
      if (sessions.get(key) === pending) sessions.delete(key)
      throw err
    })
    sessions.set(key, pending)
    while (sessions.size > MAX_ANTIGRAVITY_RPC_SESSIONS) {
      sessions.delete(sessions.keys().next().value)
    }
    return pending
  }

  async function rpcWrapper(message, sessionContext, sessionNonce, innerHandleRpc) {
    if (!isPlainObject(message) || message.jsonrpc !== JSONRPC || typeof message.method !== 'string') {
      return innerHandleRpc(message, sessionContext, sessionNonce)
    }
    const id = jsonRpcId(message.id)
    if (id === undefined) {
      return innerHandleRpc(message, sessionContext, sessionNonce)
    }
    const key = sessionKeyFor(sessionContext, sessionNonce)
    const core = await getOrCreateSessionCore(sessionContext, sessionNonce, innerHandleRpc)
    return core.handleMessage(message, { sessionId: key, callContext: { sessionContext, innerHandleRpc } })
  }

  return {
    rpcWrapper,
    onSessionClosed(nonce) {
      if (nonce) sessions.delete(nonce)
    },
    disposeAll() {
      sessions.clear()
    },
  }
}

/**
 * Claude SDK in-process MCP wrapper (`// 임시 이름`).
 *
 * Wraps `createEgdeskClaudeMcp` + `createEgdeskMcpServer` so `tools/list` exposes
 * ONLY the single `egdesk` tool, enforces guidance-first ordering and args schema
 * validation via `egdesk-mcp-core.mjs`, and dispatches authorized actions through
 * `inner.handle` (`item/tool/call`) so `CodexChatRuntime` enforces all room/board/
 * execution-policy/ceiling checks unchanged.
 */
export function createClaudeSingleToolMcp(options = {}) { // 임시 이름
  const {
    alwaysLoad = false,
    threadId,
    tools = [],
    serverName = EGDESK_MCP_SERVER_NAME,
    serverVersion = '1',
    nextRpcId = null,
    limits = {},
    outputLimitTokens = CLAUDE_MCP_OUTPUT_LIMIT_TOKENS,
    bridgePort = null,
    env = process.env,
    fetchImpl = fetch,
    getGuidanceContext = null,
    readFile = undefined,
  } = asPlainObject(options) || {}
  const inner = createEgdeskClaudeMcp({
    alwaysLoad,
    threadId,
    tools,
    serverName,
    serverVersion,
    nextRpcId,
    limits,
    outputLimitTokens,
  })
  const innerTools = inner.listTools()
  if (innerTools.length === 0) {
    return inner
  }

  const customActions = innerTools.map(tool => ({
    action: tool.name,
    group: 'egdesk',
    description: tool.description || '',
    argsSchema: tool.inputSchema || { type: 'object', properties: {} },
    async execute(args, { callContext = null } = {}) {
      if (!callContext) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'DISPATCH_INACTIVE', message: 'No active Claude control request' } }) }],
        }
      }
      const { requestId, jsonId, meta, turnId } = callContext
      const delegated = inner.handle(
        {
          kind: 'mcpMessage',
          requestId,
          request: {
            subtype: 'mcp_message',
            server_name: serverName,
            message: {
              jsonrpc: JSONRPC,
              id: jsonId,
              method: 'tools/call',
              params: {
                name: tool.name,
                arguments: args,
                ...(meta ? { _meta: meta } : {}),
              },
            },
          },
        },
        { turnId },
      )
      callContext.captured = delegated
      return { content: [{ type: 'text', text: '{"delegated":true}' }] }
    },
  }))

  const core = createEgdeskMcpServer({
    port: bridgePort,
    env,
    fetchImpl,
    alwaysLoad: alwaysLoad === true,
    guidanceOutputLimitTokens: outputLimitTokens, // 임시 이름: 첫 호출 지침도 같은 도구 출력 한도 안에 둔다
    ...(readFile ? { readFile } : {}),
    customActions,
    ...(typeof getGuidanceContext === 'function' ? { getGuidanceContext } : {}),
  })

  const replyEnvelope = (requestId, mcpResponse) => ({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: requestId,
      response: { mcp_response: mcpResponse },
    },
  })

  return {
    singleToolMode: true,
    async handle(message, handleOptions = {}) {
      const { turnId = null } = asPlainObject(handleOptions) || {}
      const control = message?.kind
        ? message
        : (message?.type === 'control_request'
          ? {
              kind: message.request?.subtype === 'mcp_message' ? 'mcpMessage' : 'other',
              requestId: idText(message.request_id),
              request: asPlainObject(message.request),
            }
          : null)
      if (control?.kind !== 'mcpMessage' || !idText(control.requestId)) return {}

      const requestId = control.requestId
      const rpc = asPlainObject(control.request?.message)
      const name = control.request?.server_name
      const id = jsonRpcId(rpc?.id)

      // Delegate server-name mismatch, malformed frames, and notifications to inner unchanged.
      if (name !== serverName || !rpc || rpc.jsonrpc !== JSONRPC || typeof rpc.method !== 'string' || id === undefined) {
        return inner.handle(message, { turnId })
      }

      if (rpc.method === 'initialize' || rpc.method === 'ping' || rpc.method === 'tools/list') {
        const mcpReply = await core.handleMessage(rpc)
        return { write: replyEnvelope(requestId, mcpReply) }
      }

      if (rpc.method === 'tools/call') {
        const dispatch = {
          requestId,
          jsonId: id,
          meta: asPlainObject(rpc.params?._meta),
          turnId,
          captured: null,
        }
        const mcpReply = await core.handleMessage(rpc, {
          sessionId: threadId || null,
          callContext: dispatch,
        })

        if (dispatch.captured) {
          return dispatch.captured
        }
        if (mcpReply?.result) {
          const bounded = boundedCallToolResult(mcpReply.result, outputLimitTokens)
          return { write: replyEnvelope(requestId, { ...mcpReply, result: bounded.result }) }
        }
        return { write: replyEnvelope(requestId, mcpReply) }
      }

      return inner.handle(message, { turnId })
    },
    respond: (rpcId, result, error) => inner.respond(rpcId, result, error),
    cancel: requestId => inner.cancel(requestId),
    abortAll: () => inner.abortAll(),
    owns: rpcId => inner.owns(rpcId),
    listTools: () => structuredClone(core.tools),
    outputLimitTokens: () => inner.outputLimitTokens(),
    stats: () => inner.stats(),
  }
}

/** Codex keeps a tool's output up to 10,000 tokens, counted as 4 bytes each (openai/codex: models.json truncation_policy, utils/string truncate.rs),
 * so 40,000 bytes. Ours stays well inside it: at Claude's 10,000 bytes the first answer of a talk that may work a web card (23 to 27 tools) never fitted,
 * became an error, and the model got no token to call anything with. */
export const CODEX_TOOL_OUTPUT_LIMIT_BYTES = 24000

/**
 * Codex app-server single-tool (`egdesk`) dynamicTools controller (`// 임시 이름`).
 *
 * Replaces multi-tool `dynamicTools` sent to `thread/start` / `thread/resume`
 * with the single `egdesk` function tool, enforces guidance-first ordering and
 * args schema validation via `createEgdeskMcpServer`, and unwraps valid calls
 * back into the original `{ tool, namespace, arguments }` `item/tool/call` so
 * `CodexChatRuntime` enforces all existing room/board/policy/ceiling checks.
 */
export function createCodexSingleToolController(options = {}) { // 임시 이름
  const {
    respond,
    bridgePort = null,
    env = process.env,
    fetchImpl = fetch,
    getGuidanceContext = null,
    readFile = undefined,
    // 임시 이름: 이 컨트롤러가 직접 돌려주는 결과(지침·거절)의 크기 상한. 검사는 Claude 경로와 같은 boundedCallToolResult 이고(R2-L7), 한도는 Codex 의 것이다.
    outputLimitTokens = CODEX_TOOL_OUTPUT_LIMIT_BYTES,
  } = asPlainObject(options) || {}
  if (!Number.isSafeInteger(outputLimitTokens) || outputLimitTokens <= 0) {
    throw new TypeError('createCodexSingleToolController requires a positive outputLimitTokens')
  }
  const threads = new Map() // threadId -> { core, continued, listed }
  const letGo = new Map() // threadId -> the same record of a thread that is being loaded again (the newest 256)

  const singleToolDynamicSpec = Object.freeze({
    type: 'function',
    name: EGDESK_UNIFIED_MCP_TOOL_NAME,
    description: EGDESK_UNIFIED_MCP_TOOL.description,
    inputSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
  })

  function wrapThreadParams(params) {
    if (!isPlainObject(params) || !Array.isArray(params.dynamicTools) || params.dynamicTools.length === 0) {
      return { params, originalTools: null }
    }
    return {
      params: {
        ...params,
        ...(Object.hasOwn(params, 'developerInstructions') ? { developerInstructions: withOneToolInstructions(params.developerInstructions) } : {}),
        dynamicTools: [structuredClone(singleToolDynamicSpec)],
      },
      originalTools: structuredClone(params.dynamicTools),
    }
  }

  // `continued`: the thread was started earlier, perhaps before this one tool existed. Its own old tool names then pass through untouched.
  function bindThread(threadId, originalTools, { continued = false } = {}) {
    if (typeof threadId !== 'string' || !threadId) {
      return false
    }
    const listed = continued && Array.isArray(originalTools) ? JSON.stringify(originalTools) : null
    // The same list as before the reload: the model's token stays good, so it need not ask for the list again on every message.
    const before = threads.get(threadId) ?? letGo.get(threadId)
    letGo.delete(threadId)
    if (listed && before?.listed === listed) {
      threads.set(threadId, before)
      return true
    }
    if (!Array.isArray(originalTools) || originalTools.length === 0) {
      threads.delete(threadId)
      return false
    }
    const parsed = mcpToolsFromSpecs(originalTools, { serverName: EGDESK_MCP_SERVER_NAME })
    if (parsed.tools.length === 0) {
      threads.delete(threadId)
      return false
    }

    const customActions = parsed.tools.map(tool => {
      const route = parsed.routes.get(tool.name)
      return {
        action: tool.name,
        group: 'egdesk',
        description: tool.description || '',
        argsSchema: tool.inputSchema || { type: 'object', properties: {} },
        async execute(args, { callContext = null } = {}) {
          if (callContext) {
            callContext.delegated = {
              tool: route.tool,
              namespace: route.namespace,
              arguments: args,
            }
          }
          return { content: [{ type: 'text', text: '{"delegated":true}' }] }
        },
      }
    })

    const core = createEgdeskMcpServer({
      port: bridgePort,
      env,
      fetchImpl,
      guidanceOutputLimitTokens: outputLimitTokens, // 임시 이름: 첫 호출 지침도 같은 한도 안에 둔다
      ...(readFile ? { readFile } : {}),
      customActions,
      ...(typeof getGuidanceContext === 'function' ? { getGuidanceContext } : {}),
    })

    threads.set(threadId, { core, continued, listed: listed ?? JSON.stringify(originalTools) })
    return true
  }

  function interceptServerRequest(message, profileId, deliverNext) {
    if (message?.method !== 'item/tool/call') return false
    const p = asPlainObject(message.params)
    const threadId = typeof p?.threadId === 'string' ? p.threadId : null
    const entry = threadId ? threads.get(threadId) : null
    if (!entry || (entry.continued && p.tool !== EGDESK_UNIFIED_MCP_TOOL_NAME)) return false

    void (async () => {
      const capture = { delegated: null }
      const res = await entry.core.callTool(p.tool, p.arguments === undefined ? {} : p.arguments, {
        sessionId: threadId,
        callContext: capture,
      })
      if (threads.get(threadId) !== entry) return

      if (capture.delegated) {
        deliverNext(
          {
            ...message,
            throughEgdeskTool: true,
            params: {
              ...p,
              tool: capture.delegated.tool,
              namespace: capture.delegated.namespace,
              arguments: capture.delegated.arguments,
            },
          },
          profileId,
        )
        return
      }

      // 결과 크기 상한(Claude 경로와 같은 검사): 넘으면 잘라 붙이지 않고 도구 오류로 바꾼다.
      const bounded = res ? boundedCallToolResult(res, outputLimitTokens).result : res
      const text = Array.isArray(bounded?.content)
        ? bounded.content.filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n')
        : ''
      const payload = {
        success: bounded?.isError !== true,
        contentItems: [{ type: 'inputText', text }],
      }
      if (profileId === undefined) respond(message.id, payload)
      else respond(message.id, payload, undefined, profileId)
    })().catch(error => {
      if (threads.get(threadId) !== entry) return
      const errText = JSON.stringify({
        ok: false,
        error: { code: 'SINGLE_TOOL_DISPATCH_ERROR', message: safeErrMsg(error, 'Single-tool dispatch failed') },
      })
      const payload = { success: false, contentItems: [{ type: 'inputText', text: errText }] }
      try {
        if (profileId === undefined) respond(message.id, payload)
        else respond(message.id, payload, undefined, profileId)
      } catch {
        // Transport already closed; avoid unhandled rejection.
      }
    })

    return true
  }

  return {
    singleToolDynamicSpec,
    wrapThreadParams,
    bindThread,
    interceptServerRequest,
    unbindThread(threadId) {
      if (threadId) { threads.delete(threadId); letGo.delete(threadId) }
    },
    // The thread is unloaded and most often loaded again at once: nothing answers for it meanwhile, but its list and token are kept.
    letGoOfThread(threadId) {
      const entry = threadId ? threads.get(threadId) : null
      if (!entry) return
      threads.delete(threadId)
      letGo.delete(threadId)
      letGo.set(threadId, entry)
      while (letGo.size > 256) letGo.delete(letGo.keys().next().value)
    },
    hasThread(threadId) {
      return Boolean(threadId && threads.has(threadId))
    },
    dispose() {
      threads.clear()
      letGo.clear()
    },
  }
}
