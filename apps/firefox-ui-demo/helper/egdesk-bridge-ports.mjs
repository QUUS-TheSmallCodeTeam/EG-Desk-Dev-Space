// Bridge and app-server ports. Defaults are the fixed ports EG-Desk has always used; EGDESK_BRIDGE_PORT and
// EGDESK_APP_SERVER_PORT move them so an isolated copy can run next to the person's app. An invalid value
// (not an integer from 1024 to 65535) warns once and keeps the default. Unset behaves exactly as before.
export const DEFAULT_BRIDGE_PORT = 39218
export const DEFAULT_APP_SERVER_PORT = 39219

export function parsePortEnv(name, fallback, env = process.env, warn = line => console.error(line)) {
  const raw = env?.[name]
  if (raw === undefined || raw === '') return fallback
  const text = String(raw).trim()
  const value = /^[0-9]{1,5}$/.test(text) ? Number(text) : NaN
  if (Number.isInteger(value) && value >= 1024 && value <= 65535) return value
  warn(`[egdesk-codex-bridge] ${name}=${JSON.stringify(String(raw).slice(0, 40))} is not an integer from 1024 to 65535; using ${fallback}`)
  return fallback
}

export function resolveBridgePorts(env = process.env, warn) {
  const bridge = parsePortEnv('EGDESK_BRIDGE_PORT', DEFAULT_BRIDGE_PORT, env, warn)
  let appServer = parsePortEnv('EGDESK_APP_SERVER_PORT', DEFAULT_APP_SERVER_PORT, env, warn)
  if (appServer === bridge) {
    (warn || (line => console.error(line)))(`[egdesk-codex-bridge] EGDESK_APP_SERVER_PORT equals the bridge port ${bridge}; using ${DEFAULT_APP_SERVER_PORT === bridge ? DEFAULT_APP_SERVER_PORT + 1 : DEFAULT_APP_SERVER_PORT}`)
    appServer = DEFAULT_APP_SERVER_PORT === bridge ? DEFAULT_APP_SERVER_PORT + 1 : DEFAULT_APP_SERVER_PORT
  }
  return { bridge, appServer }
}

export const bridgeOrigin = port => `http://127.0.0.1:${port}`
export const appServerWsUrl = port => `ws://127.0.0.1:${port}`
// Where a caller that did not receive a port reads it (the handler defaults and the existing-bridge probe).
export const configuredBridgePort = (env = process.env) => parsePortEnv('EGDESK_BRIDGE_PORT', DEFAULT_BRIDGE_PORT, env, () => {})
