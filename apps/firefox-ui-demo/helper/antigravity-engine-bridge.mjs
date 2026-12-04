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
  probeAntigravityEngine,
} from './antigravity-engine-auth.mjs'
import { createAntigravityEngineAdapter } from './antigravity-engine-adapter.mjs'

export function createAntigravityBridgeWiring({
  env = process.env,
  engineRegistry,
  publicEngines,
  onStatusChange = () => {},
  sendJson,
  defaultCwd = process.cwd(),
  probe = () => probeAntigravityEngine({ env }),
  adapterOptions = {},
} = {}) {
  if (!isAntigravityEngineEnabled(env)) return null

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
    defaultCwd,
    env,
    onStatusChange,
    ...adapterOptions,
  })
  engineRegistry.register(adapter)

  return {
    engine: adapter,
    status,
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
    dispose() {
      return adapter.dispose()
    },
  }
}
