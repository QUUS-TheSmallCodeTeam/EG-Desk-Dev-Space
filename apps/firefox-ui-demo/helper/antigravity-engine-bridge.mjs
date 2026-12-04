// Bridge wiring for the optional Google Antigravity engine (flag
// EGDESK_ENGINE_ANTIGRAVITY=on, default off).
//
// Keeping instantiation, registry registration, and HTTP routes here ensures
// codex-bridge-server.mjs does zero Antigravity work when the flag is off.
import {
  ANTIGRAVITY_ENGINE_ID,
  antigravityLoginTerminalCommand,
  createAntigravityEngineStatus,
  isAntigravityEngineEnabled,
  isAntigravityMcpEnabled,
  isAntigravityResumeEnabled,
  probeAntigravityEngine,
} from './antigravity-engine-auth.mjs'
import { createAntigravityEngineAdapter } from './antigravity-engine-adapter.mjs'
import { readPriorMessagesFromStore } from './antigravity-engine-resume.mjs'
import {
  createAntigravityCardMcpServer,
  createEgdeskReadOnlyCardReader,
} from './antigravity-card-mcp-server.mjs'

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
  cardReader = null,
  log = line => console.log(line),
  mcpServerOptions = {},
  adapterOptions = {},
} = {}) {
  if (!isAntigravityEngineEnabled(env)) return null

  const safeLog = typeof log === 'function' ? log : () => {}
  const resumeEnabled = isAntigravityResumeEnabled(env)
  const mcpEnabled = isAntigravityMcpEnabled(env)
  const cardMcpServer = mcpEnabled
    ? createAntigravityCardMcpServer({
        cardReader: cardReader || createEgdeskReadOnlyCardReader({
          getDeskStore,
          getScreenSnapshot,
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
    ...adapterOptions,
  })
  engineRegistry.register(adapter)

  return {
    engine: adapter,
    status,
    mcpServer: cardMcpServer,
    attachChat(chat) {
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
      if (cardMcpServer) await cardMcpServer.close().catch(() => {})
    },
  }
}
