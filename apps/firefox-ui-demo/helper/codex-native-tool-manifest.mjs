import { createHash } from 'node:crypto'

const MAX_MANIFEST_ENTRIES = 64
const PROVIDER_RE = /^[a-z][a-z0-9-]{0,63}$/
const TOOL_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const HASH_RE = /^[a-f0-9]{64}$/

const short = (value, max = 160) => typeof value === 'string' && value.length > 0 && value.length <= max
const keyFor = (namespace, name) => `${namespace || ''}\0${name}`

function isJsonSchemaValue(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'object'
}

function digestSchema(inputSchema) {
  if (!isJsonSchemaValue(inputSchema)) return null
  try {
    const serialized = JSON.stringify({ type: 'function', inputSchema })
    if (typeof serialized !== 'string') return null
    return createHash('sha256').update(serialized).digest('hex')
  } catch {
    return null
  }
}

export function specManifestEntries(spec, providerId) {
  if (typeof providerId !== 'string' || !PROVIDER_RE.test(providerId)) return null
  if (!spec || typeof spec !== 'object' || typeof spec.name !== 'string' || !TOOL_NAME_RE.test(spec.name)) return null
  let functions = null
  if (spec.type === 'function') {
    functions = [{ name: spec.name, inputSchema: spec.inputSchema }]
  } else if (spec.type === 'namespace' && Array.isArray(spec.tools) && spec.tools.length > 0 && spec.tools.length <= MAX_MANIFEST_ENTRIES) {
    functions = spec.tools.map(tool =>
      tool && typeof tool === 'object' && tool.type === 'function' && typeof tool.name === 'string' && TOOL_NAME_RE.test(tool.name)
        ? { name: tool.name, inputSchema: tool.inputSchema }
        : null,
    )
  }
  if (!functions?.length || functions.some(tool => !tool || tool.inputSchema === undefined)) return null
  const seenKeys = new Set()
  const entries = []
  for (const tool of functions) {
    const key = keyFor(spec.type === 'namespace' ? spec.name : null, tool.name)
    if (seenKeys.has(key)) return null
    const schemaHash = digestSchema(tool.inputSchema)
    if (!schemaHash) return null
    seenKeys.add(key)
    entries.push({ key, providerId, schemaHash })
  }
  return entries
}

export function verifiedManifestOwners(recorded, current, currentOwners) {
  if (!Array.isArray(recorded)) return { status: 'legacy-unverified', owners: new Map() }
  if (recorded.length > MAX_MANIFEST_ENTRIES || !Array.isArray(current) || typeof currentOwners?.get !== 'function') {
    return { status: 'mismatch', owners: new Map() }
  }
  const candidates = new Map()
  for (const entry of current) {
    if (!entry || typeof entry !== 'object' || !short(entry.key, 350) || !short(entry.providerId) ||
        typeof entry.schemaHash !== 'string' || !HASH_RE.test(entry.schemaHash) || candidates.has(entry.key)) {
      return { status: 'mismatch', owners: new Map() }
    }
    candidates.set(entry.key, entry)
  }
  const owners = new Map()
  for (const entry of recorded) {
    if (!entry || typeof entry !== 'object' || !short(entry.key, 350) || !short(entry.providerId) ||
        typeof entry.schemaHash !== 'string' || !HASH_RE.test(entry.schemaHash) || owners.has(entry.key)) {
      return { status: 'mismatch', owners: new Map() }
    }
    const candidate = candidates.get(entry.key)
    const owner = currentOwners.get(entry.key)
    if (!candidate || !owner || candidate.providerId !== entry.providerId || candidate.schemaHash !== entry.schemaHash) {
      return { status: 'mismatch', owners: new Map() }
    }
    owners.set(entry.key, owner)
  }
  return { status: 'verified', owners }
}
