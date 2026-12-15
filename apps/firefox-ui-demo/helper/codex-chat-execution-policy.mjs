import { chatError } from './codex-chat-values.mjs'

export const READ_ONLY_QA = 'readOnlyQa'
export const BROWSER_BOUNDED = 'browserBounded'
export const FIXTURE_BROWSER_QA = 'fixtureBrowserQa'
const BOUNDED_MODES = Object.freeze([READ_ONLY_QA, BROWSER_BOUNDED, FIXTURE_BROWSER_QA])

export function requestedExecutionPolicy(value) {
  if (value === undefined) return null
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).length !== 1 || !Object.hasOwn(value, 'mode')) {
    throw chatError('INVALID_EXECUTION_POLICY', 'Use an explicitly supported bounded execution mode', 400)
  }
  const desc = Object.getOwnPropertyDescriptor(value, 'mode')
  if (!desc || !('value' in desc) || !BOUNDED_MODES.includes(desc.value)) {
    throw chatError('INVALID_EXECUTION_POLICY', 'Use an explicitly supported bounded execution mode', 400)
  }
  return desc.value
}

// detail: 'toolsAndAuthOnly' skips resources (the inherited-MCP list); QA
// proofs omit it and get the full inventory.
export async function listNativeMcpServers(request, threadId = null, { detail } = {}) {
  const servers = [], seen = new Set()
  let cursor = null
  for (let page = 0; page < 8; page++) {
    let result
    try {
      result = await request('mcpServerStatus/list', {
        limit: 100, ...(threadId ? { threadId } : {}), ...(cursor ? { cursor } : {}), ...(detail ? { detail } : {}),
      })
    } catch {
      throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP inventory is unavailable', 502)
    }
    if (!Array.isArray(result?.data)) throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP inventory is unavailable', 502)
    for (const server of result.data) {
      if (typeof server?.name !== 'string' || !server.name || !server.tools || typeof server.tools !== 'object' || Array.isArray(server.tools) ||
          !Array.isArray(server.resources) || !Array.isArray(server.resourceTemplates) ||
          (server.pluginId != null && typeof server.pluginId !== 'string')) {
        throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP inventory has an unknown shape', 502)
      }
      servers.push(server)
    }
    if (result.nextCursor == null) return servers
    if (typeof result.nextCursor !== 'string' || !result.nextCursor || seen.has(result.nextCursor)) {
      throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP inventory cursor did not advance', 502)
    }
    seen.add(result.nextCursor)
    cursor = result.nextCursor
  }
  throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP inventory exceeds the bounded check', 502)
}

// The status catalog includes plugin/app-provided servers that do not have a
// direct mcp_servers declaration. Adding an enabled=false stub for one of
// those names creates a transport-less config entry on Codex 0.160.1. The
// flattened config/read Config intentionally omits mcp_servers; only its
// config layers show direct declarations. Inspect their shape, never copy
// commands, URLs or env.
// Returns name → that name's declarations in the enabled layers, for names
// with a command or URL transport. The declarations are raw configuration:
// callers read them to classify a server (codex-inherited-mcp.mjs) and never
// publish or keep them.
export async function readNativeDirectMcpDeclarations(request, cwd = null) {
  let result
  try { result = await request('config/read', { includeLayers: true, cwd }) }
  catch { throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP configuration cannot be classified', 502) }
  if (!Array.isArray(result?.layers)) throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP configuration layers are unavailable', 502)
  const entriesByName = new Map(), direct = new Set()
  for (const layer of result.layers) {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer) ||
        !layer.name || typeof layer.name.type !== 'string') {
      throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP configuration layer has an unknown shape', 502)
    }
    if (layer.disabledReason != null) {
      if (typeof layer.disabledReason !== 'string' || !layer.disabledReason.trim()) {
        throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP configuration layer has an unknown shape', 502)
      }
      continue
    }
    if (!layer.config || typeof layer.config !== 'object' || Array.isArray(layer.config)) {
      throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP configuration layer has an unknown shape', 502)
    }
    const entries = Object.hasOwn(layer.config, 'mcp_servers') ? layer.config.mcp_servers : null
    if (entries == null) continue
    if (typeof entries !== 'object' || Array.isArray(entries)) {
      throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP declarations have an unknown shape', 502)
    }
    for (const [name, entry] of Object.entries(entries)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP declaration has an unknown shape', 502)
      }
      const command = typeof entry.command === 'string' && entry.command.length > 0
      const url = typeof entry.url === 'string' && entry.url.length > 0
      if (command && url) throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP declaration has ambiguous transport', 502)
      if (command || url) direct.add(name)
      if (!entriesByName.has(name)) entriesByName.set(name, [])
      entriesByName.get(name).push(entry)
    }
  }
  return new Map([...entriesByName].filter(([name]) => direct.has(name)))
}

export async function readNativeDirectMcpServerIds(request, cwd = null) {
  return new Set((await readNativeDirectMcpDeclarations(request, cwd)).keys())
}

export function disabledNativeMcpConfig(servers, directIds) {
  if (!Array.isArray(servers) || !(directIds instanceof Set)) {
    throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP origins were not verified', 502)
  }
  const mcp_servers = Object.create(null), plugins = Object.create(null)
  for (const server of servers) {
    if (typeof server?.name !== 'string' || !server.name ||
        (server.pluginId != null && typeof server.pluginId !== 'string')) {
      throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native MCP origin has an unknown shape', 502)
    }
    if (server.pluginId) plugins[server.pluginId] = { enabled: false }
    if (directIds.has(server.name)) mcp_servers[server.name] = { enabled: false }
  }
  return { mcp_servers, plugins }
}

// Codex's built-in switches that let the model drive a browser or the
// desktop itself. Bounded threads observe only through EG-Desk tools.
export const NATIVE_COMPUTER_FEATURES = Object.freeze(['browser_use', 'browser_use_external', 'computer_use'])

export function qaThreadOverrides(servers, directIds) {
  const { mcp_servers, plugins } = disabledNativeMcpConfig(servers, directIds)
  return {
    sandbox: 'read-only', approvalPolicy: 'never',
    config: {
      web_search: 'disabled',
      // Explicit false: a thread first started as ordinary Chat carries the
      // question feature, and a bounded resume must not inherit it.
      features: {
        apps: false, hooks: false, multi_agent: false, plugins: false, remote_plugin: false, default_mode_request_user_input: false, code_mode: { enabled: false },
        ...Object.fromEntries(NATIVE_COMPUTER_FEATURES.map(name => [name, false])),
      },
      mcp_servers, plugins,
    },
  }
}

// experimentalFeature/list with a threadId reports that thread's effective
// switches (checked on Codex 0.162.1). A build without the method rejects it
// as an unknown request variant: that, and only that, returns null so the
// caller skips the check and says so. Any other failure or shape throws.
const FEATURE_LIST_ABSENT = /unknown variant|method not found|unknown field `?threadId/i
export async function readNativeThreadFeatures(request, threadId) {
  const unreadable = () => chatError('NATIVE_FEATURES_UNVERIFIED', 'Native thread features could not be read', 502)
  if (typeof threadId !== 'string' || !threadId) throw unreadable()
  const features = new Map(), seen = new Set()
  let cursor = null
  for (let page = 0; page < 8; page++) {
    let result
    try { result = await request('experimentalFeature/list', { limit: 100, threadId, ...(cursor ? { cursor } : {}) }) }
    catch (error) {
      if (page === 0 && [-32600, -32601].includes(error?.code) && typeof error?.message === 'string' && FEATURE_LIST_ABSENT.test(error.message)) return null
      throw unreadable()
    }
    if (!Array.isArray(result?.data)) throw unreadable()
    for (const feature of result.data) {
      if (!feature || typeof feature !== 'object' || Array.isArray(feature) || typeof feature.name !== 'string' || !feature.name || features.has(feature.name)) throw unreadable()
      features.set(feature.name, feature.enabled)
    }
    if (result.nextCursor == null) return features
    if (typeof result.nextCursor !== 'string' || !result.nextCursor || seen.has(result.nextCursor)) throw unreadable()
    seen.add(result.nextCursor)
    cursor = result.nextCursor
  }
  throw unreadable()
}

/** Names the thread does not report as exactly false; a missing name counts. */
export const featuresNotOff = (features, names) => {
  const list = Array.isArray(names) ? names : []
  return features instanceof Map ? list.filter(name => features.get(name) !== false) : [...list]
}

export async function loadQaThreadOverrides(request, { threadId = null, cwd = null } = {}) {
  const directIds = await readNativeDirectMcpServerIds(request, cwd)
  const servers = await listNativeMcpServers(request, threadId)
  return qaThreadOverrides(servers, directIds)
}

export function verifyQaNativeThread(result, mode = READ_ONLY_QA) {
  if (!BOUNDED_MODES.includes(mode)) {
    throw chatError('INVALID_EXECUTION_POLICY', 'Use an explicitly supported bounded execution mode', 400)
  }
  if (result?.sandbox?.type !== 'readOnly' || result.sandbox.networkAccess !== false || result.approvalPolicy !== 'never') {
    throw chatError('QA_POLICY_UNVERIFIED', 'Native thread did not confirm read-only, offline, never-approval policy; no turn was started', 502)
  }
  return {
    mode, status: 'native-thread-verified',
    sandbox: 'readOnly', networkAccess: false, approvalPolicy: 'never',
    externalMcpCatalog: 'pending',
    ...(mode === BROWSER_BOUNDED ? { browserEffects: 'observe-only-selected-card' } : {}),
    ...(mode === FIXTURE_BROWSER_QA ? { browserEffects: 'attested-local-fixture-only' } : {}),
  }
}

// Also checks Codex's own browser and computer switches are off on that
// thread. nativeComputerFeatures is 'off', or 'unchecked' when this Codex
// build cannot report thread features (the MCP check above still ran).
// shellOff: the run's Agent ceiling has terminal 'none', so the thread was
// started or resumed with shell_tool false; that switch must read off as
// well, and the receipt adds nativeShellTool ('off' | 'unchecked').
export async function verifyQaMcpIsolation(request, threadId, receipt, options = {}) {
  const { shellOff = false } = options && typeof options === 'object' ? options : {}
  if (typeof threadId !== 'string' || !threadId) {
    throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native thread id is unavailable; no turn was started', 502)
  }
  const servers = await listNativeMcpServers(request, threadId)
  if (servers.some(server => Reflect.ownKeys(server.tools).length || server.resources.length || server.resourceTemplates.length || server.toolsError != null)) {
    throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native thread still exposes external MCP capabilities; no turn was started', 502)
  }
  let features
  try { features = await readNativeThreadFeatures(request, threadId) }
  catch { throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native thread features could not be read; no turn was started', 502) }
  if (features && featuresNotOff(features, NATIVE_COMPUTER_FEATURES).length) {
    throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native thread still allows built-in browser or computer control; no turn was started', 502)
  }
  if (shellOff && features && featuresNotOff(features, ['shell_tool']).length) {
    throw chatError('QA_TOOL_ISOLATION_UNVERIFIED', 'Native thread still allows the shell tool the Agent terminal limit turns off; no turn was started', 502)
  }
  return {
    ...receipt, externalMcpCatalog: 'empty', inspectedMcpServers: servers.length, nativeComputerFeatures: features ? 'off' : 'unchecked',
    ...(shellOff ? { nativeShellTool: features ? 'off' : 'unchecked' } : {}),
  }
}

export const QA_TURN_OVERRIDES = Object.freeze({
  approvalPolicy: 'never',
  sandboxPolicy: Object.freeze({ type: 'readOnly', networkAccess: false }),
})
