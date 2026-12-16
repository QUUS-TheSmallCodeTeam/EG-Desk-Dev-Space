// Bridge wiring for the optional Google Antigravity engine (flag
// EGDESK_ENGINE_ANTIGRAVITY, D2 default on; opt out with =off/0/false).
//
// Keeping instantiation, registry registration, and HTTP routes here ensures
// codex-bridge-server.mjs does zero Antigravity work when the flag is off.
import {
  ANTIGRAVITY_ENGINE_ID,
  antigravityLoginTerminalCommand,
  createAntigravityEngineStatus,
  isAntigravityEngineEnabled,
  isAntigravityMcpEnabled,
  isAntigravityMcpLiveEnabled,
  isAntigravityResumeEnabled,
  probeAntigravityEngine,
} from './antigravity-engine-auth.mjs'
import { createAntigravityEngineAdapter } from './antigravity-engine-adapter.mjs'
import { readPriorMessagesFromStore } from './antigravity-engine-resume.mjs'
import {
  createAntigravityCardMcpServer,
  createEgdeskReadOnlyCardReader,
  expandBoardIdentifiers,
  resolveAuthoritativeConversationBoardId,
  resolveConversationBoardId,
} from './antigravity-card-mcp-server.mjs'
import { createAntigravityLiveBrowserObserver } from './antigravity-live-browser-observer.mjs'
import { TURN_READ_FLAG } from './egdesk-ontology-turn-read.mjs'
import {
  EGDESK_UNIFIED_MCP_SERVER_NAME,
  createLegacyToolRedactor,
  isLegacyToolRedactEnabled,
} from './egdesk-mcp-core.mjs'
import { createAntigravitySingleToolRpcWrapper, resolveSingleToolMcpFlag } from './egdesk-engine-single-mcp.mjs'

export function createAntigravityBridgeWiring({
  env = process.env,
  engineRegistry,
  publicEngines,
  onStatusChange = () => {},
  sendJson,
  dataDir = null,
  defaultCwd = null,
  resolveDefaultCwd = null,
  probe = () => probeAntigravityEngine({ env }),
  getChatStore = () => null,
  getDeskStore = () => null,
  getScreenSnapshot = () => null,
  browserTransport = null,
  browserToolService = null,
  getBrowserOwnerKey = () => null,
  browserOwnerKeyFor = null,
  liveObserverOptions = {},
  cardReader = null,
  log = line => console.log(line),
  mcpServerOptions = {},
  adapterOptions = {},
  singleToolMcp = undefined, // 임시 이름: 단일 도구 egdesk MCP 주입 플래그
  bridgePort = null,
  fetchImpl = fetch,
} = {}) {
  if (!isAntigravityEngineEnabled(env)) return null

  const safeLog = typeof log === 'function' ? log : () => {}
  const resumeEnabled = isAntigravityResumeEnabled(env)
  const mcpEnabled = isAntigravityMcpEnabled(env)
  const mcpLiveEnabled = isAntigravityMcpLiveEnabled(env)
  const turnOntologyReadEnabled = env?.[TURN_READ_FLAG] === 'on'
  const singleToolOn = resolveSingleToolMcpFlag({ singleToolMcp, env })
  const singleToolWrapper = singleToolOn && (mcpEnabled || turnOntologyReadEnabled)
    ? createAntigravitySingleToolRpcWrapper({ port: bridgePort, env, fetchImpl })
    : null
  // 임시 이름: EGDESK_LEGACY_TOOL_REDACT(기본 꺼짐). EGDESK_SINGLE_TOOL_MCP=off 일 때 agy 가 직접 쓰는 카드 MCP 서버에도
  // egdesk-mcp-core.mjs 의 기존 가림(createLegacyToolRedactor)을 재사용한다. 꺼짐이면 훅 미전달로 응답 바이트 동일.
  const legacyCardRedactor = !singleToolWrapper && mcpEnabled && isLegacyToolRedactEnabled(env)
    ? createLegacyToolRedactor()
    : null
  let attachedChat = null
  let detachChatSubscription = null
  const liveBrowserObserver = mcpLiveEnabled
    ? createAntigravityLiveBrowserObserver({
        browserTransport,
        browserToolService,
        getOwnerKey: getBrowserOwnerKey,
        ownerKeyFor: browserOwnerKeyFor,
        getDeskStore,
        getChatStore,
        ...liveObserverOptions,
        onEvent: event => {
          const parts = ['[egdesk-codex-bridge] antigravity mcp live', `event=${event?.kind || 'unknown'}`, `outcome=${event?.outcome || 'unknown'}`]
          if (event?.reason) parts.push(`reason=${event.reason}`)
          try { safeLog(parts.join(' ')) } catch {}
          try { liveObserverOptions.onEvent?.(event) } catch {}
          try { onStatusChange() } catch {}
        },
      })
    : null
  const cardMcpServer = (mcpEnabled || turnOntologyReadEnabled)
    ? createAntigravityCardMcpServer({
        cardToolsEnabled: mcpEnabled,
        ...(turnOntologyReadEnabled ? {
          readTurnOntology: {
            enabled: () => env?.[TURN_READ_FLAG] === 'on',
            call: (args, ctx) => attachedChat?.readAntigravityTurnOntology?.({
              threadId: ctx?.threadId ?? null,
              turnId: ctx?.turnId ?? null,
              arguments: args,
            }) ?? { success: false, contentItems: [] },
          },
        } : {}),
        cardReader: cardReader || (mcpEnabled ? createEgdeskReadOnlyCardReader({
          getDeskStore,
          getScreenSnapshot,
          resolveScope: ctx => {
            let state = null
            try {
              const store = typeof getDeskStore === 'function' ? getDeskStore() : getDeskStore
              const current = store?.current?.()
              state = current?.state && typeof current.state === 'object' ? current.state : null
            } catch {
              return { scopeConflict: true, authoritative: true }
            }
            let chatStore = null
            try {
              chatStore = typeof getChatStore === 'function' ? getChatStore() : getChatStore
            } catch {
              return { scopeConflict: true, authoritative: true }
            }

            const collectClaimed = (obj, out) => {
              if (!obj || typeof obj !== 'object') return
              for (const field of [obj.boardId, obj.boardIds]) {
                if (typeof field === 'string' && field.trim()) out.add(field.trim())
                else if (Array.isArray(field)) {
                  for (const item of field) if (typeof item === 'string' && item.trim()) out.add(item.trim())
                }
              }
              const rs = obj.roomScope
              if (typeof rs === 'string' && rs.trim() && rs.trim() !== 'active') out.add(rs.trim())
              else if (rs && typeof rs === 'object' && !Array.isArray(rs)) {
                for (const field of [rs.boardId, rs.board, rs.boardIds, rs.allowedBoardIds, rs.boards]) {
                  if (typeof field === 'string' && field.trim()) out.add(field.trim())
                  else if (Array.isArray(field)) {
                    for (const item of field) if (typeof item === 'string' && item.trim()) out.add(item.trim())
                  }
                }
              }
            }

            let liveScope = null
            try {
              liveScope = liveBrowserObserver?.scopeFor?.(ctx) || null
            } catch {
              return { scopeConflict: true, authoritative: true }
            }
            const claimed = new Set()
            collectClaimed(ctx, claimed)
            collectClaimed(liveScope, claimed)

            // 1. Authoritative store binding (chatStore.getRoomBoard / deskStore chat card) ALWAYS wins.
            const authBoardId = resolveAuthoritativeConversationBoardId({
              state,
              chatStore,
              clientThreadId: ctx?.clientThreadId ?? null,
              threadId: ctx?.threadId ?? null,
            })
            if (authBoardId) {
              const authExpanded = expandBoardIdentifiers(state, authBoardId)
              for (const candidate of claimed) {
                if (!authExpanded.has(candidate)) {
                  return { scopeConflict: true, authoritative: true }
                }
              }
              return { boardId: authBoardId, authoritative: true }
            }

            // 2. Fallback when no authoritative binding exists yet: use locked liveScope or ctx boardId,
            //    failing closed if multiple conflicting boards were claimed.
            const liveBoardId = typeof liveScope?.boardId === 'string' && liveScope.boardId.trim() ? liveScope.boardId.trim() : null
            const explicitBoardId = typeof ctx?.boardId === 'string' && ctx.boardId.trim() ? ctx.boardId.trim() : null
            const primaryBoardId = liveBoardId || explicitBoardId || null
            if (primaryBoardId) {
              const primaryExpanded = expandBoardIdentifiers(state, primaryBoardId)
              for (const candidate of claimed) {
                if (!primaryExpanded.has(candidate)) {
                  return { scopeConflict: true, authoritative: true }
                }
              }
              return { boardId: primaryBoardId, authoritative: true }
            }

            // 3. Ambient deskStore chat card fallback; fail closed on conflicting claimed boards.
            const inferredBoardId = resolveConversationBoardId({
              state,
              chatStore,
              clientThreadId: ctx?.clientThreadId ?? null,
              threadId: ctx?.threadId ?? null,
            })
            if (inferredBoardId) {
              const inferredExpanded = expandBoardIdentifiers(state, inferredBoardId)
              for (const candidate of claimed) {
                if (!inferredExpanded.has(candidate)) {
                  return { scopeConflict: true, authoritative: true }
                }
              }
              return { boardId: inferredBoardId, authoritative: true }
            }
            if (claimed.size > 1) {
              const [firstClaimed] = claimed
              const firstExpanded = expandBoardIdentifiers(state, firstClaimed)
              for (const candidate of claimed) {
                if (!firstExpanded.has(candidate)) {
                  return { scopeConflict: true, authoritative: true }
                }
              }
            }
            return null
          },
          ...(liveBrowserObserver ? {
            listLiveCards: ctx => liveBrowserObserver.listLiveCards(ctx),
            observeLiveCard: (cardId, ctx) => liveBrowserObserver.observeLiveCard(cardId, ctx),
            onOpaqueLiveCardBlocked: (cardId, ctx) => liveBrowserObserver.recordOpaqueBlock(cardId, ctx),
          } : {}),
        }) : createEgdeskReadOnlyCardReader()),
        ...mcpServerOptions,
        ...(singleToolWrapper ? {
          serverName: EGDESK_UNIFIED_MCP_SERVER_NAME,
          rpcWrapper: singleToolWrapper.rpcWrapper,
          onSessionClosed: singleToolWrapper.onSessionClosed,
        } : {}),
        ...(legacyCardRedactor ? {
          redactToolResult: (toolName, result) => {
            let deskState = null
            let sourceReadFailed = false // 임시 이름 (R5-L4)
            try {
              const store = typeof getDeskStore === 'function' ? getDeskStore() : getDeskStore
              const current = store?.current?.()
              if (current?.state && typeof current.state === 'object') deskState = current.state
              else sourceReadFailed = true
            } catch {
              sourceReadFailed = true
            }
            let screenSnapshot = null
            try {
              const snap = typeof getScreenSnapshot === 'function' ? getScreenSnapshot() : getScreenSnapshot
              if (snap && typeof snap === 'object') screenSnapshot = snap
            } catch {
              sourceReadFailed = true
            }
            return legacyCardRedactor.redactResult(toolName, result, { deskState, screenSnapshot, sourceReadFailed })
          },
        } : {}),
        onEvent: event => {
          const parts = ['[egdesk-codex-bridge] antigravity mcp', `event=${event?.kind || 'unknown'}`, `outcome=${event?.outcome || 'unknown'}`]
          if (event?.tool) parts.push(`tool=${event.tool}`)
          if (event?.reason) parts.push(`reason=${event.reason}`)
          try { safeLog(parts.join(' ')) } catch {}
          try { mcpServerOptions.onEvent?.(event) } catch {}
          try { onStatusChange() } catch {}
        },
      })
    : null

  let adapter = null
  const status = createAntigravityEngineStatus({
    probe,
    onChange: () => {
      adapter?.syncStatus()
      onStatusChange()
    },
  })
  adapter = createAntigravityEngineAdapter({
    snapshot: () => status.snapshot(),
    refreshStatus: opts => status.refresh(opts),
    dataDir,
    defaultCwd,
    resolveDefaultCwd,
    env,
    onStatusChange,
    log: safeLog,
    ...(resumeEnabled ? {
      resumeFallbackEnabled: true,
      readPriorMessages: (clientThreadId, opts) => readPriorMessagesFromStore(getChatStore?.(), clientThreadId, opts),
    } : {}),
    ...(cardMcpServer ? { mcpServer: cardMcpServer } : {}),
    ...(liveBrowserObserver ? { mcpLiveStats: () => liveBrowserObserver.stats() } : {}),
    ...adapterOptions,
  })
  engineRegistry.register(adapter, { env })

  return {
    engine: adapter,
    status,
    mcpServer: cardMcpServer,
    liveBrowserObserver,
    attachChat(chat) {
      if (typeof detachChatSubscription === 'function') {
        try { detachChatSubscription() } catch {}
        detachChatSubscription = null
      }
      attachedChat = chat || null
      if (!attachedChat) return
      if (liveBrowserObserver && typeof attachedChat.setAntigravityLiveBrowser === 'function') {
        attachedChat.setAntigravityLiveBrowser(liveBrowserObserver)
      }
      const target = attachedChat
      const unsubscribe = adapter.subscribe({
        notification: (_engineId, message) => {
          try { void Promise.resolve(target.handleNotification(message)).catch(() => {}) } catch {}
        },
        serverRequest: (_engineId, message) => {
          try { void Promise.resolve(target.handleServerRequest(message)).catch(() => {}) } catch {}
        },
        connection: (_engineId, state) => {
          target.setConnection(ANTIGRAVITY_ENGINE_ID, state.ready, state.processLost ? { processLost: true } : undefined)
        },
      })
      if (typeof unsubscribe === 'function') detachChatSubscription = unsubscribe
    },
    refresh(opts) {
      return status.refresh(opts)
    },
    async handleHttp(req, res, route) {
      if (req.method === 'POST' && route === '/engines/antigravity/refresh') {
        await adapter.refresh()
        sendJson(res, 200, { engine: publicEngines().find(row => row.id === ANTIGRAVITY_ENGINE_ID) ?? null })
        return true
      }
      if (req.method === 'GET' && route === '/engines/antigravity/login-command') {
        sendJson(res, 200, antigravityLoginTerminalCommand())
        return true
      }
      return false
    },
    async dispose() {
      if (typeof detachChatSubscription === 'function') {
        try { detachChatSubscription() } catch {}
        detachChatSubscription = null
      }
      attachedChat = null
      try {
        await adapter.dispose()
      } finally {
        if (liveBrowserObserver) await liveBrowserObserver.dispose().catch(() => {})
        try { singleToolWrapper?.disposeAll?.() } catch {}
        if (cardMcpServer) await cardMcpServer.close().catch(() => {})
      }
    },
  }
}
