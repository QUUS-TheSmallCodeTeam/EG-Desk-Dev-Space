// Bridge and app-server ports. Defaults are the fixed ports EG-Desk has always used; EGDESK_BRIDGE_PORT and
// EGDESK_APP_SERVER_PORT move them so an isolated copy can run next to the person's app. An invalid value
// (not an integer from 1024 to 65535) warns once and keeps the default. Unset behaves exactly as before.
export const DEFAULT_BRIDGE_PORT = 39218
export const DEFAULT_APP_SERVER_PORT = 39219

const STRICT_PORT_TEXT = /^[1-9][0-9]{3,4}$/

function parseValidPort(raw) {
  if (typeof raw === 'number') return Number.isInteger(raw) && raw >= 1024 && raw <= 65535 ? raw : null
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!STRICT_PORT_TEXT.test(text)) return null
  const value = Number(text)
  return Number.isInteger(value) && value >= 1024 && value <= 65535 ? value : null
}

function formatBadPort(raw) {
  try { return JSON.stringify(String(raw).slice(0, 40)) } catch { return JSON.stringify(`[${typeof raw}]`) }
}

export function parsePortEnv(name, fallback, env = process.env, warn = line => console.error(line)) {
  const emitWarn = typeof warn === 'function' ? warn : line => console.error(line)
  const raw = env && typeof env === 'object' && typeof name === 'string' && Object.hasOwn(env, name) ? env[name] : undefined
  if (raw === undefined || raw === '') return fallback
  const value = parseValidPort(raw)
  if (value !== null) return value
  emitWarn(`[egdesk-codex-bridge] ${name}=${formatBadPort(raw)} is not an integer from 1024 to 65535; using ${fallback}`)
  return fallback
}

export function resolveBridgePorts(env = process.env, warn) {
  const emitWarn = typeof warn === 'function' ? warn : line => console.error(line)
  const bridge = parsePortEnv('EGDESK_BRIDGE_PORT', DEFAULT_BRIDGE_PORT, env, emitWarn)
  let appServer = parsePortEnv('EGDESK_APP_SERVER_PORT', DEFAULT_APP_SERVER_PORT, env, emitWarn)
  if (appServer === bridge) {
    emitWarn(`[egdesk-codex-bridge] EGDESK_APP_SERVER_PORT equals the bridge port ${bridge}; using ${DEFAULT_APP_SERVER_PORT === bridge ? DEFAULT_APP_SERVER_PORT + 1 : DEFAULT_APP_SERVER_PORT}`)
    appServer = DEFAULT_APP_SERVER_PORT === bridge ? DEFAULT_APP_SERVER_PORT + 1 : DEFAULT_APP_SERVER_PORT
  }
  return { bridge, appServer }
}

export const bridgeOrigin = (port = DEFAULT_BRIDGE_PORT) => `http://127.0.0.1:${parseValidPort(port) ?? DEFAULT_BRIDGE_PORT}`
export const appServerWsUrl = (port = DEFAULT_APP_SERVER_PORT) => `ws://127.0.0.1:${parseValidPort(port) ?? DEFAULT_APP_SERVER_PORT}`
// Where a caller that did not receive a port reads it (the handler defaults and the existing-bridge probe).
export const configuredBridgePort = (env = process.env) => parsePortEnv('EGDESK_BRIDGE_PORT', DEFAULT_BRIDGE_PORT, env, () => {})
