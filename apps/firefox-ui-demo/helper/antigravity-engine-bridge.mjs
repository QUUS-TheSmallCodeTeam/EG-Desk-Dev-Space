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
} from './antigravity-card-mcp-server.mjs'
import { createAntigravityLiveBrowserObserver } from './antigravity-live-browser-observer.mjs'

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
} = {}) {
  if (!isAntigravityEngineEnabled(env)) return null

  const safeLog = typeof log === 'function' ? log : () => {}
  const resumeEnabled = isAntigravityResumeEnabled(env)
  const mcpEnabled = isAntigravityMcpEnabled(env)
  const mcpLiveEnabled = isAntigravityMcpLiveEnabled(env)
  const liveBrowserObserver = mcpLiveEnabled
    ? createAntigravityLiveBrowserObserver({
        browserTransport,
        browserToolService,
        getOwnerKey: getBrowserOwnerKey,
        ownerKeyFor: browserOwnerKeyFor,
        getDeskStore,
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
  const cardMcpServer = mcpEnabled
    ? createAntigravityCardMcpServer({
        cardReader: cardReader || createEgdeskReadOnlyCardReader({
          getDeskStore,
          getScreenSnapshot,
          ...(liveBrowserObserver ? {
            listLiveCards: ctx => liveBrowserObserver.listLiveCards(ctx),
            observeLiveCard: (cardId, ctx) => liveBrowserObserver.observeLiveCard(cardId, ctx),
            onOpaqueLiveCardBlocked: (cardId, ctx) => liveBrowserObserver.recordOpaqueBlock(cardId, ctx),
          } : {}),
        }),
        ...mcpServerOptions,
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
      if (liveBrowserObserver && typeof chat?.setAntigravityLiveBrowser === 'function') {
        chat.setAntigravityLiveBrowser(liveBrowserObserver)
      }
      adapter.subscribe({
        notification: (_engineId, message) => { void chat.handleNotification(message) },
        serverRequest: (_engineId, message) => { void chat.handleServerRequest(message) },
        connection: (_engineId, state) => {
          chat.setConnection(ANTIGRAVITY_ENGINE_ID, state.ready, state.processLost ? { processLost: true } : undefined)
        },
      })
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
      await adapter.dispose()
      if (liveBrowserObserver) await liveBrowserObserver.dispose().catch(() => {})
      if (cardMcpServer) await cardMcpServer.close().catch(() => {})
    },
  }
}
