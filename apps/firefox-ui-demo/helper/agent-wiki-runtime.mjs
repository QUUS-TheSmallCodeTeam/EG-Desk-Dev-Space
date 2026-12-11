import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { openAgentWikiStore } from './egdesk-wiki-adapter.mjs'
import { guardBridgeRequest } from './codex-bridge-http.mjs'

const AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const OWNERSHIP_SET = new Set(['personal', 'org'])
const ITEM_TYPE_SET = new Set(['page', 'event'])
let atomicWriteSeq = 0
const TECHNICAL_SECRET_PATTERNS = Object.freeze([
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bghp_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*(?=\s|$|["'`,;)\]}])/i,
  /\b(?:aws_secret_access_key|xox[baprs]-|password\s*[:=]\s*\S{8,})/i,
])

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function cleanAgentId(raw, fallback = 'agent-main') {
  if (raw === undefined || raw === null || raw === '') return fallback
  const s = String(raw).trim()
  if (!AGENT_ID_RE.test(s)) {
    throw Object.assign(new Error('Invalid agentId'), { code: 'AGENT_WIKI_INVALID_AGENT', httpStatus: 400 })
  }
  return s
}

function cleanOwnership(raw, fallback = 'personal') {
  if (raw === undefined || raw === null || raw === '') return fallback
  const s = String(raw).trim().toLowerCase()
  if (!OWNERSHIP_SET.has(s)) {
    throw Object.assign(new Error('ownership must be personal or org'), { code: 'AGENT_WIKI_INVALID_OWNERSHIP', httpStatus: 400 })
  }
  return s
}

function cleanItemType(raw, fallback = 'page') {
  if (raw === undefined || raw === null || raw === '') return fallback
  const s = String(raw).trim().toLowerCase()
  if (!ITEM_TYPE_SET.has(s)) {
    throw Object.assign(new Error('itemType must be page or event'), { code: 'AGENT_WIKI_INVALID_INPUT', httpStatus: 400 })
  }
  return s
}

/**
 * Philosophy #10 technical secret boundary:
 * Passwords, private keys, and API keys live exclusively in OS/hardware Vault
 * and must NEVER enter Agent Wiki memory (0 bytes stored).
 */
export function containsTechnicalSecret(value) {
  if (typeof value === 'string') {
    return TECHNICAL_SECRET_PATTERNS.some(re => re.test(value))
  }
  if (Array.isArray(value)) return value.some(containsTechnicalSecret)
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (containsTechnicalSecret(k)) return true
      if (containsTechnicalSecret(v)) return true
      if (typeof v === 'string' && v.trim() && containsTechnicalSecret(`${k}=${v}`)) return true
    }
  }
  return false
}

function assertNoTechnicalSecret(payload, context = 'agent-wiki') {
  if (containsTechnicalSecret(payload)) {
    throw Object.assign(
      new Error(`Technical secrets cannot be stored in ${context}; store them in OS Vault instead`),
      { code: 'SECRET_POLICY_VIOLATION', httpStatus: 400 },
    )
  }
}

function readJsonFileSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJsonFileAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${++atomicWriteSeq}.tmp`
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
}

function normalizeSourceRefString(sourceRef) {
  if (typeof sourceRef === 'string') return sourceRef.trim()
  if (!isPlainObject(sourceRef)) return ''
  return String(sourceRef.uri || sourceRef.path || sourceRef.ref || sourceRef.id || '').trim()
}

const MAX_OPEN_WIKI_STORES = 16
const MAX_URI_DECODE_PASSES = 64
const PRESERVED_META_CHAIN_RE = /^%(?:25)+(?:2f|5c|2e)/i
const PATH_META_SINGLE_RE = /^%(?:2f|5c|2e)/i
const PERCENT_HEX_RE = /^%[0-9A-Fa-f]{2}/

function decodePercentTokenSafe(seq) {
  try {
    return decodeURIComponent(seq)
  } catch {
    // Adjacent invalid byte (e.g. %2F%FF or %C0%2e%2e%2f) must NOT abort decoding of valid %XX tokens in the same run.
    let out = ''
    let i = 0
    while (i < seq.length) {
      let decodedChar = null
      // Try valid 1..4-byte UTF-8 percent-encoded sequence starting at i
      for (const byteLen of [4, 3, 2, 1]) {
        const span = byteLen * 3
        if (i + span <= seq.length) {
          const slice = seq.slice(i, i + span)
          try {
            decodedChar = decodeURIComponent(slice)
            i += span
            break
          } catch {}
        }
      }
      if (decodedChar !== null) {
        out += decodedChar
      } else {
        out += seq.slice(i, i + 3)
        i += 3
      }
    }
    return out
  }
}

function decodePreserveMetaPass(cur) {
  let out = ''
  let i = 0
  while (i < cur.length) {
    if (cur[i] !== '%') {
      out += cur[i]
      i += 1
      continue
    }
    const tail = cur.slice(i)
    // Preserve %25...2f / %25...5c / %25...2e meta chains verbatim so path traversal-out cannot escape a revoked prefix
    const metaChain = PRESERVED_META_CHAIN_RE.exec(tail)
    if (metaChain) {
      out += metaChain[0]
      i += metaChain[0].length
      continue
    }
    const tok3 = cur.slice(i, i + 3)
    if (PATH_META_SINGLE_RE.test(tok3)) {
      out += tok3
      i += 3
      continue
    }
    if (/^%25$/i.test(tok3)) {
      // Peel %25 -> % when followed by valid hex (e.g. %2573 -> %73 -> s, %25CC%2581 -> %CC%81 -> combining acute);
      // preserve standalone literal %25 before non-hex (e.g. sec%25ret) to prevent false-positive corruption.
      if (/^[0-9A-Fa-f]{2}$/.test(cur.slice(i + 3, i + 5))) {
        out += '%'
      } else {
        out += tok3
      }
      i += 3
      continue
    }
    if (PERCENT_HEX_RE.test(tok3)) {
      let decodedChar = null
      for (const byteLen of [4, 3, 2, 1]) {
        const span = byteLen * 3
        if (i + span <= cur.length) {
          const slice = cur.slice(i, i + span)
          // Never consume a valid UTF-8 sequence starting with a meta byte
          if (byteLen === 1 && (PATH_META_SINGLE_RE.test(slice) || /^%25$/i.test(slice))) continue
          if (/^(?:%[0-9A-Fa-f]{2})+$/.test(slice)) {
            try {
              decodedChar = decodeURIComponent(slice)
              i += span
              break
            } catch {}
          }
        }
      }
      if (decodedChar !== null) {
        out += decodedChar
      } else {
        out += tok3
        i += 3
      }
      continue
    }
    out += '%'
    i += 1
  }
  return out
}

function stripOnlyInvalidPercentBytes(str) {
  let out = ''
  let i = 0
  let strippedAny = false
  while (i < str.length) {
    if (str[i] !== '%') {
      out += str[i]
      i += 1
      continue
    }
    const tail = str.slice(i)
    const metaChain = PRESERVED_META_CHAIN_RE.exec(tail)
    if (metaChain) {
      out += metaChain[0]
      i += metaChain[0].length
      continue
    }
    const tok3 = str.slice(i, i + 3)
    if (PATH_META_SINGLE_RE.test(tok3) || /^%25$/i.test(tok3)) {
      out += tok3
      i += 3
      continue
    }
    if (PERCENT_HEX_RE.test(tok3)) {
      // Check if valid UTF-8 percent-encoded sequence (keep if valid; strip ONLY genuinely invalid/overlong bytes like %C0/%FF)
      let validSpan = 0
      for (const byteLen of [4, 3, 2, 1]) {
        const span = byteLen * 3
        if (i + span <= str.length) {
          const slice = str.slice(i, i + span)
          if (/^(?:%[0-9A-Fa-f]{2})+$/.test(slice)) {
            try {
              decodeURIComponent(slice)
              validSpan = span
              break
            } catch {}
          }
        }
      }
      if (validSpan > 0) {
        out += str.slice(i, i + validSpan)
        i += validSpan
      } else {
        strippedAny = true
        i += 3
      }
      continue
    }
    out += '%'
    i += 1
  }
  return { text: out, strippedAny }
}

function safeDecodeUriSegment(raw, { preservePathMeta = false } = {}) {
  let cur = String(raw || '')
  for (let pass = 0; pass < MAX_URI_DECODE_PASSES; pass += 1) {
    const next = preservePathMeta
      ? decodePreserveMetaPass(cur)
      : cur.replace(/(?:%[0-9A-Fa-f]{2})+/g, decodePercentTokenSafe)
    if (next === cur) break
    cur = next
  }
  return cur.normalize('NFC')
}

function normalizeAclHost(rawHost) {
  let host = safeDecodeUriSegment(rawHost || '').toLowerCase()
  // Strip trailing DNS root dot(s) on non-IPv6 hosts (e.g. corp.example. -> corp.example)
  if (host && !host.startsWith('[')) {
    host = host.replace(/\.+$/, '')
  }
  return host
}

function normalizeUriForAclMatch(raw, { preservePathMeta = false } = {}) {
  // Strip leading/trailing ASCII C0 controls and whitespace per WHATWG URL spec
  const s = String(raw || '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '').normalize('NFC')
  if (!s) return ''
  const trailingWildcard = s.endsWith('*')
  const core = trailingWildcard ? s.slice(0, -1) : s
  // WHATWG URL strips ASCII \t, \r, \n anywhere inside the input before parsing
  const coreNoTabNl = core.replace(/[\t\r\n]/g, '')
  // Match 2+ char URL schemes (excludes 1-char Windows drive letters like C:\) including 0/1/backslash slash forms
  const schemeProbe = /^([A-Za-z][A-Za-z0-9+.-]+):/.exec(coreNoTabNl)
  if (schemeProbe) {
    const probedScheme = schemeProbe[1].toLowerCase()
    const isSpecialScheme = ['http', 'https', 'ws', 'wss', 'ftp', 'file'].includes(probedScheme)
    const hasDoubleSlash = /^([A-Za-z][A-Za-z0-9+.-]+):[\\/]{2}/.test(coreNoTabNl)
    const parseInput = isSpecialScheme ? coreNoTabNl : coreNoTabNl.replace(/\\/g, '/')
    if (isSpecialScheme || hasDoubleSlash) {
      try {
        const u = new URL(parseInput)
        const scheme = u.protocol.replace(/:$/, '').toLowerCase()
        const hasAuthority = Boolean(u.hostname) || scheme === 'file' || /^([A-Za-z][A-Za-z0-9+.-]+):\/\//.test(parseInput)
        if (hasAuthority) {
          const host = normalizeAclHost(u.hostname || '')
          const port = u.port ? `:${u.port}` : ''
          const decodedPath = preservePathMeta
            ? safeDecodeUriSegment(u.pathname || '/', { preservePathMeta: true })
            : safeDecodeUriSegment(u.pathname || '/', { preservePathMeta: false }).replace(/\\/g, '/')
          const hadTrailingSlash = decodedPath.endsWith('/') && decodedPath.length > 1
          let normPath = path.posix.normalize(decodedPath.startsWith('/') ? decodedPath : `/${decodedPath}`)
          if (hadTrailingSlash && !normPath.endsWith('/')) normPath += '/'
          const decodedSearch = u.search ? safeDecodeUriSegment(u.search, { preservePathMeta }) : ''
          const decodedHash = u.hash ? safeDecodeUriSegment(u.hash, { preservePathMeta }) : ''
          return `${scheme}://${host}${port}${normPath}${decodedSearch}${decodedHash}${trailingWildcard ? '*' : ''}`.normalize('NFC')
        }
      } catch {
        // Fallback for non-standard scheme patterns (e.g. file://root/* or custom schemes)
      }
      const preSlashed = coreNoTabNl.replace(/\\/g, '/')
      const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]+):\/{0,2}([^/?#]*)(.*)$/.exec(preSlashed)
      if (schemeMatch) {
        const scheme = schemeMatch[1].toLowerCase()
        // Strip up to the LAST '@' per RFC 3986 userinfo rules (handles a@b@host)
        let rawAuthority = safeDecodeUriSegment(schemeMatch[2]).toLowerCase().replace(/^.*@/, '')
        let portStr = ''
        const portMatch = /:0*(\d+)$/.exec(rawAuthority)
        if (portMatch) {
          portStr = `:${Number(portMatch[1])}`
          rawAuthority = rawAuthority.slice(0, portMatch.index)
        } else {
          rawAuthority = rawAuthority.replace(/:$/, '')
        }
        const host = normalizeAclHost(rawAuthority)
        if (
          ((scheme === 'https' || scheme === 'wss') && portStr === ':443')
          || ((scheme === 'http' || scheme === 'ws') && portStr === ':80')
          || (scheme === 'ftp' && portStr === ':21')
        ) {
          portStr = ''
        }
        const rest = schemeMatch[3] || ''
        const qIdx = rest.search(/[?#]/)
        const rawPath = qIdx >= 0 ? rest.slice(0, qIdx) : rest
        const tail = qIdx >= 0 ? safeDecodeUriSegment(rest.slice(qIdx), { preservePathMeta }) : ''
        const decoded = preservePathMeta
          ? safeDecodeUriSegment(rawPath || '/', { preservePathMeta: true })
          : safeDecodeUriSegment(rawPath || '/', { preservePathMeta: false }).replace(/\\/g, '/')
        const hadTrailingSlash = decoded.endsWith('/') && decoded.length > 1
        let normPath = path.posix.normalize(decoded.startsWith('/') ? decoded : `/${decoded}`)
        if (hadTrailingSlash && !normPath.endsWith('/')) normPath += '/'
        return `${scheme}://${host}${portStr}${normPath}${tail}${trailingWildcard ? '*' : ''}`.normalize('NFC')
      }
    } else {
      // Non-authority opaque schemes (e.g. mailto:alice@corp.example, urn:isbn:...) keep opaque body intact
      const opaqueBody = safeDecodeUriSegment(coreNoTabNl.slice(schemeProbe[0].length), { preservePathMeta })
      return `${probedScheme}:${opaqueBody}${trailingWildcard ? '*' : ''}`.normalize('NFC')
    }
  }
  const decoded = preservePathMeta
    ? safeDecodeUriSegment(coreNoTabNl, { preservePathMeta: true })
    : safeDecodeUriSegment(coreNoTabNl, { preservePathMeta: false }).replace(/\\/g, '/')
  const norm = decoded.includes('/') ? path.posix.normalize(decoded) : decoded
  return `${norm}${trailingWildcard ? '*' : ''}`.normalize('NFC')
}

function matchesNormalizedPattern(normSource, normPattern) {
  if (!normSource || !normPattern) return false
  if (normPattern.endsWith('*')) {
    return normSource.startsWith(normPattern.slice(0, -1))
  }
  // Scheme-qualified URLs use strict boundary matching (prevents /secret from matching /secret-public or query refs)
  if (/^[a-z][a-z0-9+.-]+:\/\//.test(normPattern)) {
    if (normPattern.endsWith('/')) {
      return normSource.startsWith(normPattern)
    }
    return normSource === normPattern
      || normSource.startsWith(`${normPattern}/`)
      || normSource.startsWith(`${normPattern}?`)
      || normSource.startsWith(`${normPattern}#`)
  }
  return normSource === normPattern || normSource.startsWith(`${normPattern}/`) || normSource.includes(normPattern)
}

function matchesSourcePattern(sourceText, pattern) {
  if (!sourceText || !pattern) return false
  if (pattern === '*') return true
  const normPattern = normalizeUriForAclMatch(pattern)
  // Fail-closed dual-form evaluation (fixpoint up to 64 passes):
  // 1) WHATWG-canonical preserving %2F/%5C/%2E meta chains while decoding non-meta %25XX chains
  //    (blocks /secret/..%2Fpublic, /%2573ecret/..%2Fpublic, /cafe%25CC%2581/..%2Fpublic)
  // 2) Full multi-pass decoded (blocks /public/..%2Fsecret/doc and arbitrary nested encoding)
  const normPreserve = normalizeUriForAclMatch(sourceText, { preservePathMeta: true })
  if (matchesNormalizedPattern(normPreserve, normPattern)) return true
  const normDecoded = normalizeUriForAclMatch(sourceText, { preservePathMeta: false })
  if (matchesNormalizedPattern(normDecoded, normPattern)) return true
  // 3) Fail-closed ONLY against genuinely invalid/undecodable UTF-8 percent-bytes (e.g. %C0, %FF)
  //    without stripping valid preserved meta tokens (%2e/%2f/%5c/%25) that belong to benign URLs.
  const strippedPreserve = stripOnlyInvalidPercentBytes(normPreserve)
  if (strippedPreserve.strippedAny) {
    const renormPreserve = normalizeUriForAclMatch(strippedPreserve.text, { preservePathMeta: true })
    if (matchesNormalizedPattern(renormPreserve, normPattern)) return true
  }
  const strippedDecoded = stripOnlyInvalidPercentBytes(normDecoded)
  if (strippedDecoded.strippedAny) {
    const renormDecoded = normalizeUriForAclMatch(strippedDecoded.text, { preservePathMeta: false })
    if (matchesNormalizedPattern(renormDecoded, normPattern)) return true
  }
  return false
}

/**
 * Create the live Agent Wiki Runtime (W0-W5 SQLite WAL + Philosophy #1/#2/#8/#10/#11).
 * Strictly additive: does not mutate legacy DM openWikiWrites serialization.
 */
export function createAgentWikiRuntime({
  dataDir,
  defaultAgentId = 'agent-main',
  now = Date.now,
  maxOpenStores = MAX_OPEN_WIKI_STORES,
} = {}) {
  if (!dataDir || typeof dataDir !== 'string') {
    throw new Error('createAgentWikiRuntime requires dataDir')
  }
  const storePoolLimit = Number.isInteger(maxOpenStores) && maxOpenStores >= 1 ? maxOpenStores : MAX_OPEN_WIKI_STORES
  const rootDir = path.join(dataDir, 'agent-wiki')
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 })

  const aclPath = path.join(rootDir, 'acl-policy.json')
  const tombstonesPath = path.join(rootDir, 'org-forget-tombstones.json')
  const ownershipPath = path.join(rootDir, 'agent-ownership.json')
  const epochPath = path.join(rootDir, 'state-epoch.json')
  const stores = new Map()
  const ownershipByAgent = new Map()
  const savedOwnership = readJsonFileSafe(ownershipPath, null)
  if (isPlainObject(savedOwnership)) {
    for (const [k, v] of Object.entries(savedOwnership)) {
      if (AGENT_ID_RE.test(k) && OWNERSHIP_SET.has(v)) ownershipByAgent.set(k, v)
    }
  }
  const savedEpoch = readJsonFileSafe(epochPath, null)
  let stateEpoch = Number.isSafeInteger(savedEpoch?.stateEpoch) && savedEpoch.stateEpoch >= 1 ? savedEpoch.stateEpoch : 1
  let lastEpochReason = typeof savedEpoch?.lastReason === 'string' ? savedEpoch.lastReason : 'init'
  let lastEpochAt = typeof savedEpoch?.updatedAt === 'string' ? savedEpoch.updatedAt : new Date(now()).toISOString()
  const entryEpochs = new Map()
  if (isPlainObject(savedEpoch?.entryEpochs)) {
    const entries = Object.entries(savedEpoch.entryEpochs)
    const bounded = entries.length > 5000 ? entries.slice(-5000) : entries
    for (const [k, v] of bounded) {
      if (Number.isSafeInteger(v) && v >= 1) entryEpochs.set(k, v)
    }
  }
  const unsubscribers = []
  let closed = false

  function entryEpochKey(agentId, entryId) {
    return `${agentId}\0${String(entryId)}`
  }

  function persistEpochState() {
    const obj = Object.create(null)
    for (const [k, v] of entryEpochs.entries()) obj[k] = v
    writeJsonFileAtomic(epochPath, {
      stateEpoch,
      lastReason: lastEpochReason,
      updatedAt: lastEpochAt,
      entryEpochs: obj,
    })
  }

  function syncStateEpochFromDisk() {
    const disk = readJsonFileSafe(epochPath, null)
    const diskEpoch = Number.isSafeInteger(disk?.stateEpoch) && disk.stateEpoch >= 1 ? disk.stateEpoch : 1
    if (diskEpoch > stateEpoch) {
      stateEpoch = diskEpoch
      if (typeof disk?.lastReason === 'string') lastEpochReason = disk.lastReason
      if (typeof disk?.updatedAt === 'string') lastEpochAt = disk.updatedAt
      if (isPlainObject(disk?.entryEpochs)) {
        for (const [k, v] of Object.entries(disk.entryEpochs)) {
          if (Number.isSafeInteger(v) && v >= 1) {
            const cur = entryEpochs.get(k) || 0
            if (v > cur) {
              entryEpochs.delete(k)
              entryEpochs.set(k, v)
            }
          }
        }
        while (entryEpochs.size > 5000) {
          const oldestKey = entryEpochs.keys().next().value
          if (oldestKey === undefined) break
          entryEpochs.delete(oldestKey)
        }
      }
    }
    return stateEpoch
  }

  function nextMonotonicStateEpoch() {
    syncStateEpochFromDisk()
    return stateEpoch + 1
  }

  function advanceStateEpoch(reason = 'mutation', { agentId = null, recordEntryId = null, removeEntryId = null, targetEpoch = null } = {}) {
    const candidate = Number.isSafeInteger(targetEpoch) && targetEpoch > stateEpoch
      ? Math.max(targetEpoch, nextMonotonicStateEpoch())
      : nextMonotonicStateEpoch()
    stateEpoch = candidate
    lastEpochReason = String(reason || 'mutation').slice(0, 80)
    lastEpochAt = new Date(now()).toISOString()
    if (recordEntryId) {
      const k = agentId ? entryEpochKey(agentId, recordEntryId) : String(recordEntryId)
      entryEpochs.delete(k)
      entryEpochs.set(k, stateEpoch)
      while (entryEpochs.size > 5000) {
        const oldestKey = entryEpochs.keys().next().value
        if (oldestKey === undefined) break
        entryEpochs.delete(oldestKey)
      }
    }
    if (removeEntryId) {
      if (agentId) entryEpochs.delete(entryEpochKey(agentId, removeEntryId))
      else entryEpochs.delete(String(removeEntryId))
    }
    persistEpochState()
    return stateEpoch
  }

  function persistOwnershipMap() {
    const out = Object.create(null)
    for (const [k, v] of ownershipByAgent.entries()) out[k] = v
    writeJsonFileAtomic(ownershipPath, out)
  }

  function loadAclPolicy() {
    const raw = readJsonFileSafe(aclPath, null)
    if (!isPlainObject(raw)) {
      return { epoch: 1, revokedSources: [], auditLog: [] }
    }
    return {
      epoch: Number.isSafeInteger(raw.epoch) && raw.epoch >= 1 ? raw.epoch : 1,
      revokedSources: Array.isArray(raw.revokedSources) ? raw.revokedSources : [],
      auditLog: Array.isArray(raw.auditLog) ? raw.auditLog : [],
    }
  }

  function saveAclPolicy(policy) {
    writeJsonFileAtomic(aclPath, policy)
  }

  function loadTombstones() {
    const raw = readJsonFileSafe(tombstonesPath, null)
    return Array.isArray(raw) ? raw : []
  }

  function saveTombstones(list) {
    writeJsonFileAtomic(tombstonesPath, list)
  }

  function getStore(rawAgentId = defaultAgentId, { ownership } = {}) {
    if (closed) throw Object.assign(new Error('Agent Wiki runtime is closed'), { code: 'AGENT_WIKI_CLOSED', httpStatus: 503 })
    const agentId = cleanAgentId(rawAgentId, defaultAgentId)
    if (ownership !== undefined && ownership !== null && ownership !== '') {
      const effectivePrev = ownershipByAgent.get(agentId) || (agentId.startsWith('org-') ? 'org' : 'personal')
      const requestedOwn = cleanOwnership(ownership, effectivePrev)
      // Never allow downgrading an org-owned agent to personal (including org-* prefix agents).
      const nextOwn = (effectivePrev === 'org' && requestedOwn === 'personal') ? 'org' : requestedOwn
      if (ownershipByAgent.get(agentId) !== nextOwn) {
        ownershipByAgent.set(agentId, nextOwn)
        persistOwnershipMap()
      }
    }
    if (stores.has(agentId)) {
      // Refresh LRU recency on active agent store hit (re-open defensively if externally closed)
      const existing = stores.get(agentId)
      stores.delete(agentId)
      if (existing && existing.closed !== true) {
        stores.set(agentId, existing)
        return existing
      }
    }
    // Bounded LRU store pool (Office-PC memory/FD cap): evict least-recently-used handle cleanly
    while (stores.size >= storePoolLimit) {
      const oldestKey = stores.keys().next().value
      if (oldestKey === undefined) break
      const oldestStore = stores.get(oldestKey)
      stores.delete(oldestKey)
      try { oldestStore?.close?.() } catch {}
    }
    const safeFile = agentId.replace(/[^A-Za-z0-9._-]/g, '_')
    const dbPath = path.join(rootDir, `${safeFile}.sqlite`)
    const store = openAgentWikiStore({
      dbPath,
      agentId,
      ownership: 'personal',
      autoShare: false,
      now,
    })
    stores.set(agentId, store)
    return store
  }

  function getOwnership(rawAgentId = defaultAgentId, explicitOwnership = undefined) {
    const agentId = cleanAgentId(rawAgentId, defaultAgentId)
    const persisted = ownershipByAgent.get(agentId) || (agentId.startsWith('org-') ? 'org' : 'personal')
    if (explicitOwnership !== undefined && explicitOwnership !== null && explicitOwnership !== '') {
      const requested = cleanOwnership(explicitOwnership, persisted)
      // Never allow downgrading an org-owned agent to personal to suppress audit tombstones.
      if (persisted === 'org' && requested === 'personal') return 'org'
      return requested
    }
    return persisted
  }

  /**
   * Read-Time Live ACL Re-Verification (Philosophy #2 + Dynamic Authority Revocation).
   * Returns { allowed: true } or { allowed: false, matchedPattern, revokedAt, aclEpoch }.
   */
  function checkSourceAcl(sourceRef, { agentId = defaultAgentId, policy: preloadedPolicy = null } = {}) {
    const policy = preloadedPolicy || loadAclPolicy()
    const sourceText = normalizeSourceRefString(sourceRef)
    if (!sourceText) return { allowed: true, aclEpoch: policy.epoch }
    for (const rule of policy.revokedSources) {
      if (!isPlainObject(rule) || !rule.sourcePattern) continue
      if (rule.agentId && rule.agentId !== '*' && rule.agentId !== agentId) continue
      if (matchesSourcePattern(sourceText, rule.sourcePattern)) {
        return {
          allowed: false,
          aclEpoch: policy.epoch,
          matchedPattern: rule.sourcePattern,
          revokedAt: rule.revokedAt || null,
          reason: rule.reason || 'source_acl_revoked',
        }
      }
    }
    return { allowed: true, aclEpoch: policy.epoch }
  }

  function revokeSourceAcl({ sourcePattern, agentId = '*', reason = 'authority_revoked', actor = 'owner' } = {}) {
    const pattern = typeof sourcePattern === 'string' ? sourcePattern.trim() : ''
    if (!pattern || pattern.length > 512) {
      throw Object.assign(new Error('sourcePattern is required'), { code: 'ACL_INVALID_INPUT', httpStatus: 400 })
    }
    const targetAgent = agentId === '*' ? '*' : cleanAgentId(agentId, defaultAgentId)
    const policy = loadAclPolicy()
    const ts = new Date(now()).toISOString()
    policy.epoch += 1
    const normPattern = normalizeUriForAclMatch(pattern)
    policy.revokedSources = policy.revokedSources.filter(
      r => !(normalizeUriForAclMatch(r?.sourcePattern) === normPattern && (r?.agentId || '*') === targetAgent),
    )
    policy.revokedSources.push({
      sourcePattern: pattern,
      agentId: targetAgent,
      reason: String(reason || 'authority_revoked').slice(0, 160),
      actor: String(actor || 'owner').slice(0, 80),
      revokedAt: ts,
      epoch: policy.epoch,
    })
    policy.auditLog.push({
      action: 'revoke',
      sourcePattern: pattern,
      agentId: targetAgent,
      epoch: policy.epoch,
      at: ts,
    })
    if (policy.auditLog.length > 200) policy.auditLog = policy.auditLog.slice(-200)
    saveAclPolicy(policy)
    const nextStateEpoch = advanceStateEpoch('acl-revoke')
    return { ok: true, stateEpoch: nextStateEpoch, aclEpoch: policy.epoch, sourcePattern: pattern, agentId: targetAgent, revokedAt: ts }
  }

  function grantSourceAcl({ sourcePattern, agentId = '*', actor = 'owner' } = {}) {
    const pattern = typeof sourcePattern === 'string' ? sourcePattern.trim() : ''
    if (!pattern) {
      throw Object.assign(new Error('sourcePattern is required'), { code: 'ACL_INVALID_INPUT', httpStatus: 400 })
    }
    const targetAgent = agentId === '*' ? '*' : cleanAgentId(agentId, defaultAgentId)
    const policy = loadAclPolicy()
    const normPattern = normalizeUriForAclMatch(pattern)
    const before = policy.revokedSources.length
    policy.revokedSources = policy.revokedSources.filter(
      r => !(normalizeUriForAclMatch(r?.sourcePattern) === normPattern && (r?.agentId || '*') === targetAgent),
    )
    const ts = new Date(now()).toISOString()
    policy.epoch += 1
    policy.auditLog.push({
      action: 'grant',
      sourcePattern: pattern,
      agentId: targetAgent,
      removedRules: before - policy.revokedSources.length,
      actor: String(actor || 'owner').slice(0, 80),
      epoch: policy.epoch,
      at: ts,
    })
    if (policy.auditLog.length > 200) policy.auditLog = policy.auditLog.slice(-200)
    saveAclPolicy(policy)
    const nextStateEpoch = advanceStateEpoch('acl-grant')
    return { ok: true, stateEpoch: nextStateEpoch, aclEpoch: policy.epoch, sourcePattern: pattern, agentId: targetAgent, restoredCount: before - policy.revokedSources.length, grantedAt: ts }
  }

  function resolveItemSourceRef(store, item) {
    if (item?.sourceRef) return item.sourceRef
    try {
      if (item?.itemType === 'page') {
        const page = store.getPage(item.id || item.pageId)
        return page?.sourceRef || null
      }
      if (item?.itemType === 'event') {
        const ev = store.getEvent(item.id || item.eventId)
        return ev?.sourceRef || null
      }
    } catch {}
    return null
  }

  function normalizeIncludeTypes(include) {
    if (Array.isArray(include) && include.length) return include
    if (include === 'page') return ['page']
    if (include === 'event') return ['event']
    return ['page', 'event']
  }

  function listIndex({ agentId = defaultAgentId, query = '', kind = null, include = 'all', limit = 60, includeArchived = false } = {}) {
    syncStateEpochFromDisk()
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    const policy = loadAclPolicy()
    const maxItems = Math.max(1, Math.min(200, Number(limit) || 60))
    const raw = store.listWikiIndex({
      include: normalizeIncludeTypes(include),
      includeArchived: Boolean(includeArchived),
      limit: null,
    })
    const needle = String(query || '').trim().toLowerCase()
    const kindFilter = typeof kind === 'string' && kind.trim() ? kind.trim().toLowerCase() : ''
    const items = []
    let quarantinedCount = 0
    let totalActiveCount = 0
    for (const item of raw.items || []) {
      const srcRef = resolveItemSourceRef(store, item)
      const verdict = checkSourceAcl(srcRef, { agentId: resolvedAgent, policy })
      if (!verdict.allowed) {
        quarantinedCount += 1
        continue
      }
      if (kindFilter && String(item.kind || '').trim().toLowerCase() !== kindFilter) {
        continue
      }
      if (needle) {
        const hay = [
          item.title,
          item.summary,
          item.kind,
          item.id,
          srcRef,
          ...(Array.isArray(item.tags) ? item.tags : []),
        ].filter(Boolean).join(' ').toLowerCase()
        if (!hay.includes(needle)) continue
      }
      totalActiveCount += 1
      if (items.length < maxItems) {
        items.push({
          ...item,
          sourceRef: srcRef,
        })
      }
    }
    return {
      ok: true,
      agentId: resolvedAgent,
      ownership: getOwnership(resolvedAgent),
      stateEpoch,
      aclEpoch: policy.epoch,
      quarantinedCount,
      totalBeforeAcl: Array.isArray(raw.items) ? raw.items.length : 0,
      totalActiveCount,
      count: items.length,
      items,
    }
  }

  function inspectEntry({ agentId = defaultAgentId, itemType = 'page', id } = {}) {
    syncStateEpochFromDisk()
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const resolvedType = cleanItemType(itemType, 'page')
    const store = getStore(resolvedAgent)
    const policy = loadAclPolicy()
    const res = store.inspectWikiEntry({
      itemType: resolvedType,
      ...(resolvedType === 'page' ? { pageId: id } : { eventId: id }),
    })
    if (!res) return null
    const verdict = checkSourceAcl(res.meta?.sourceRef, { agentId: resolvedAgent, policy })
    if (!verdict.allowed) {
      return {
        quarantined: true,
        agentId: resolvedAgent,
        itemType: resolvedType,
        id,
        aclEpoch: verdict.aclEpoch,
        reason: verdict.reason,
        revokedAt: verdict.revokedAt,
      }
    }
    // Filter history chain/predecessors/successors/supersedes/supersededBy/links/pageLinks through Read-Time ACL so revoked pages never leak
    const isPageIdAllowed = (nodeId) => {
      if (!nodeId || (resolvedType === 'page' && nodeId === id)) return true
      const pageRec = (() => { try { return store.getPage(nodeId) } catch { return null } })()
      if (!pageRec) return true
      return checkSourceAcl(pageRec.sourceRef, { agentId: resolvedAgent, policy }).allowed
    }
    const sanitizeHistoryNode = (node) => {
      if (!isPlainObject(node)) return node
      const nextSupersededBy = (typeof node.supersededBy === 'string' && !isPageIdAllowed(node.supersededBy))
        ? null
        : node.supersededBy
      const nextSupersedes = Array.isArray(node.supersedes)
        ? node.supersedes.filter(isPageIdAllowed)
        : node.supersedes
      if (nextSupersededBy === node.supersededBy && nextSupersedes === node.supersedes) return node
      return {
        ...node,
        ...(nextSupersededBy !== node.supersededBy ? { supersededBy: nextSupersededBy } : {}),
        ...(nextSupersedes !== node.supersedes ? { supersedes: nextSupersedes } : {}),
      }
    }
    const filterHistoryList = (list) => {
      if (!Array.isArray(list)) return list
      return list
        .filter((node) => node?.itemType === 'event' || isPageIdAllowed(node?.id || node?.pageId))
        .map(sanitizeHistoryNode)
    }
    const safePredecessors = Array.isArray(res.history?.predecessors) ? filterHistoryList(res.history.predecessors) : res.history?.predecessors
    const safeSuccessors = Array.isArray(res.history?.successors) ? filterHistoryList(res.history.successors) : res.history?.successors
    const safeChain = Array.isArray(res.history?.chain) ? filterHistoryList(res.history.chain) : res.history?.chain
    const safeSupersedes = Array.isArray(res.history?.supersedes) ? res.history.supersedes.filter(isPageIdAllowed) : res.history?.supersedes
    const safeSupersededBy = (typeof res.history?.supersededBy === 'string' && !isPageIdAllowed(res.history.supersededBy)) ? null : res.history?.supersededBy
    const safeLatestId = (typeof res.history?.latestId === 'string' && !isPageIdAllowed(res.history.latestId))
      ? (Array.isArray(safeSuccessors) && safeSuccessors.length ? safeSuccessors[safeSuccessors.length - 1].id : id)
      : res.history?.latestId
    const safeHistory = isPlainObject(res.history)
      ? {
        ...res.history,
        ...(safeSupersededBy !== undefined ? { supersededBy: safeSupersededBy } : {}),
        ...(safeSupersedes !== undefined ? { supersedes: safeSupersedes } : {}),
        ...(safeLatestId !== undefined ? { latestId: safeLatestId } : {}),
        ...(safePredecessors !== undefined ? { predecessors: safePredecessors } : {}),
        ...(safeSuccessors !== undefined ? { successors: safeSuccessors } : {}),
        ...(safeChain !== undefined ? { chain: safeChain } : {}),
      }
      : res.history
    const filterLinks = (links) => (Array.isArray(links) ? links.filter((l) => isPageIdAllowed(l?.to)) : links)
    const sanitizeRecordObj = (obj) => {
      if (!isPlainObject(obj)) return obj
      let changed = false
      const out = { ...obj }
      if (Array.isArray(obj.links)) {
        out.links = filterLinks(obj.links)
        changed = true
      }
      if (Array.isArray(obj.pageLinks)) {
        out.pageLinks = filterLinks(obj.pageLinks)
        changed = true
      }
      if (typeof obj.supersededBy === 'string' && !isPageIdAllowed(obj.supersededBy)) {
        out.supersededBy = null
        changed = true
      }
      return changed ? out : obj
    }
    const safeMeta = sanitizeRecordObj(res.meta)
    const safeEntry = sanitizeRecordObj(res.entry)
    const scopedEpoch = entryEpochs.get(entryEpochKey(resolvedAgent, id))
    const provEpoch = Number(res.entry?.provenance?.observedEpoch ?? res.page?.provenance?.observedEpoch ?? 0) || null
    const entryEpoch = scopedEpoch || provEpoch || null
    const freshness = entryEpoch === null
      ? 'unknown'
      : (entryEpoch < stateEpoch ? 'epoch-behind' : 'live-current')
    return {
      quarantined: false,
      stateEpoch,
      aclEpoch: verdict.aclEpoch,
      entryEpoch,
      freshness,
      ...res,
      meta: safeMeta,
      entry: safeEntry,
      history: safeHistory,
    }
  }

  function putPage({ agentId = defaultAgentId, ownership, confirmedByHuman = false, isInterpretation = false, ...pageInput } = {}) {
    assertNoTechnicalSecret(pageInput, 'agent-wiki page')
    if (isInterpretation === true && confirmedByHuman !== true) {
      throw Object.assign(
        new Error('Human confirmation is required before storing an interpretation of intent, decision, or preference'),
        { code: 'CONFIRMATION_REQUIRED', httpStatus: 409 },
      )
    }
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent, { ownership })
    const cleanSummary = typeof pageInput.summary === 'string' ? pageInput.summary.trim() : ''
    const pageId = pageInput.id || `page/${randomUUID().slice(0, 12)}`
    const candidateEpoch = nextMonotonicStateEpoch()
    const baseProv = isPlainObject(pageInput.provenance) ? pageInput.provenance : {}
    const saved = store.putPage({
      id: pageId,
      kind: pageInput.kind || 'note',
      title: String(pageInput.title || '').trim(),
      ...(cleanSummary ? { summary: cleanSummary } : {}),
      body: String(pageInput.body || '').trim(),
      ...(pageInput.boardId ? { boardId: String(pageInput.boardId) } : {}),
      ...(pageInput.sourceRef ? { sourceRef: pageInput.sourceRef } : {}),
      ...(Array.isArray(pageInput.links) ? { links: pageInput.links } : {}),
      ...(pageInput.expiresAt ? { expiresAt: pageInput.expiresAt } : {}),
      provenance: { ...baseProv, observedEpoch: candidateEpoch },
    })
    const nextStateEpoch = advanceStateEpoch('put-page', {
      agentId: resolvedAgent,
      recordEntryId: saved?.id || pageId,
      targetEpoch: candidateEpoch,
    })
    return { ok: true, agentId: resolvedAgent, ownership: getOwnership(resolvedAgent, ownership), stateEpoch: nextStateEpoch, page: saved }
  }

  function correctPage({ agentId = defaultAgentId, pageId, newPageId, reason, title, summary, body, sourceRef, correctedBy = 'user' } = {}) {
    assertNoTechnicalSecret({ newPageId, reason, title, summary, body, sourceRef, correctedBy }, 'agent-wiki correction')
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    const prev = store.getPage(pageId)
    if (!prev) {
      throw Object.assign(new Error('Target page to correct was not found'), { code: 'AGENT_WIKI_NOT_FOUND', httpStatus: 404 })
    }
    const verdict = checkSourceAcl(prev.sourceRef, { agentId: resolvedAgent })
    if (!verdict.allowed) {
      throw Object.assign(new Error('Target page is quarantined due to revoked source ACL'), {
        code: 'SOURCE_ACL_REVOKED',
        httpStatus: 403,
      })
    }
    const replacementId = (typeof newPageId === 'string' && newPageId.trim() && newPageId.trim() !== pageId)
      ? newPageId.trim()
      : `${pageId.split(':r')[0]}:r${Date.now().toString(36).slice(-4)}${randomUUID().slice(0, 4)}`
    const candidateEpoch = nextMonotonicStateEpoch()
    const res = store.correctPage(pageId, {
      id: replacementId,
      title: title !== undefined ? String(title) : prev.title,
      summary: summary !== undefined ? String(summary) : prev.summary,
      body: body !== undefined ? String(body) : prev.body,
      ...(sourceRef !== undefined ? { sourceRef } : {}),
      reason: String(reason || '사용자 정정').trim(),
      correctedBy: String(correctedBy || 'user').trim(),
      provenance: { kind: 'human_correction', by: String(correctedBy || 'user').trim(), observedEpoch: candidateEpoch },
    })
    const savedPage = res.replacement || res.current || res.page || null
    const nextStateEpoch = advanceStateEpoch('correct-page', {
      agentId: resolvedAgent,
      recordEntryId: savedPage?.id || replacementId,
      targetEpoch: candidateEpoch,
    })
    return { ok: true, agentId: resolvedAgent, stateEpoch: nextStateEpoch, page: savedPage, result: res }
  }

  /**
   * Philosophy #11 Ownership-Based Forget:
   * - personal: 0-byte complete vanish (zero tombstone!)
   * - org: 0-byte body wipe + minimal audit tombstone (when requested & deleted only; zero content/title/summary)
   */
  function forgetEntry({ agentId = defaultAgentId, ownership, itemType = 'page', id } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const resolvedType = cleanItemType(itemType, 'page')
    const effectiveOwnership = getOwnership(resolvedAgent, ownership)
    const requestedAt = new Date(now()).toISOString()
    const store = getStore(resolvedAgent)
    const result = store.forgetWikiEntry({
      itemType: resolvedType,
      ...(resolvedType === 'page' ? { pageId: id } : { eventId: id }),
    })
    const deletedAt = result.forgottenAt || new Date(now()).toISOString()
    advanceStateEpoch('forget-entry', { agentId: resolvedAgent, removeEntryId: id })

    if (effectiveOwnership === 'org') {
      const tombstones = loadTombstones()
      const tombstone = {
        tombstoneId: `tmb-${randomUUID().slice(0, 12)}`,
        ownership: 'org',
        agentId: resolvedAgent,
        itemType: resolvedType,
        requestedAt,
        deletedAt,
      }
      tombstones.push(tombstone)
      if (tombstones.length > 2000) tombstones.splice(0, tombstones.length - 2000)
      saveTombstones(tombstones)
      return {
        ok: true,
        ownership: 'org',
        tombstoneRecorded: true,
        tombstone,
        result,
      }
    }

    return {
      ok: true,
      ownership: 'personal',
      tombstoneRecorded: false,
      tombstone: null,
      result,
    }
  }

  function ingestWorkflowEvent(busEvent, { agentId = defaultAgentId } = {}) {
    if (!isPlainObject(busEvent) || !busEvent.topic || !busEvent.id) return null
    const topic = String(busEvent.topic)
    const payload = isPlainObject(busEvent.payload) ? busEvent.payload : {}
    let kind = null
    let sourceRef = null
    let title = String(busEvent.summary || topic).slice(0, 160)

    if (topic === 'file.changed') {
      kind = 'file'
      sourceRef = `file://${payload.rootId || 'root'}/${payload.relativePath || ''}`
      title = `파일 변경: ${payload.relativePath || 'unknown'}`
    } else if (topic === 'terminal.exit') {
      kind = 'command'
      sourceRef = `terminal://${payload.sessionId || 'session'}`
      title = `터미널 종료 (code=${payload.exitCode ?? 'null'})`
    } else if (topic === 'browser.loaded' || topic === 'browser.navigated') {
      kind = 'page'
      sourceRef = `${payload.origin || ''}${payload.path || '/'}`
      title = `웹 이동: ${sourceRef}`
    } else if (topic === 'user.action') {
      kind = 'task'
      sourceRef = `task://${payload.graphId || 'graph'}/${payload.taskId || 'task'}`
      title = `사용자 계속 진행 (${payload.gateId || 'gate'})`
    } else {
      return null
    }

    if (containsTechnicalSecret({ title, summary: busEvent.summary, source: busEvent.source, sourceRef, payload })) {
      return { skipped: true, reason: 'SECRET_POLICY_VIOLATION' }
    }

    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    const idempotencyKey = `bus:${topic}:${busEvent.id}`
    const alreadyExists = Boolean(store.getEventByIdempotencyKey?.(idempotencyKey))
    const candidateEpoch = alreadyExists ? stateEpoch : nextMonotonicStateEpoch()
    const registered = store.registerEvent({
      idempotencyKey,
      kind,
      title,
      summary: String(busEvent.summary || title).slice(0, 240),
      body: JSON.stringify({ topic, source: busEvent.source || null, at: busEvent.at || null, payload }),
      sourceRef,
      occurredAt: busEvent.at || new Date(now()).toISOString(),
      payload,
      provenance: { kind: 'workflow_event', by: 'workflow_bus', observedEpoch: candidateEpoch },
    })
    const evId = registered?.eventId || registered?.id || null
    const nextStateEpoch = !alreadyExists
      ? advanceStateEpoch('ingest-event', { agentId: resolvedAgent, recordEntryId: evId, targetEpoch: candidateEpoch })
      : stateEpoch
    return { skipped: false, agentId: resolvedAgent, stateEpoch: nextStateEpoch, event: registered }
  }

  function attachWorkflowEventBus(eventBus, { owner = 'egdesk-local', agentId = defaultAgentId } = {}) {
    if (!eventBus || typeof eventBus.subscribe !== 'function') return () => {}
    const unsub = eventBus.subscribe(
      { owner, topics: ['file.changed', 'terminal.exit', 'browser.loaded', 'browser.navigated', 'user.action'] },
      (ev) => {
        try { ingestWorkflowEvent(ev, { agentId }) } catch {}
      },
    )
    unsubscribers.push(unsub)
    return unsub
  }

  function getHealth({ agentId = defaultAgentId } = {}) {
    syncStateEpochFromDisk()
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    const policy = loadAclPolicy()
    const rawHealth = store.auditWikiHealth()
    const isEntryAllowed = (entryId, entryType = 'any') => {
      if (!entryId) return true
      if (entryType === 'page') {
        const rec = (() => { try { return store.getPage(entryId) } catch { return null } })()
        if (!rec) return true
        return checkSourceAcl(rec.sourceRef, { agentId: resolvedAgent, policy }).allowed
      }
      if (entryType === 'event') {
        const rec = (() => { try { return store.getEvent(entryId) } catch { return null } })()
        if (!rec) return true
        return checkSourceAcl(rec.sourceRef, { agentId: resolvedAgent, policy }).allowed
      }
      const pageRec = (() => { try { return store.getPage(entryId) } catch { return null } })()
      if (pageRec && !checkSourceAcl(pageRec.sourceRef, { agentId: resolvedAgent, policy }).allowed) {
        return false
      }
      const evRec = (() => { try { return store.getEvent(entryId) } catch { return null } })()
      if (evRec && !checkSourceAcl(evRec.sourceRef, { agentId: resolvedAgent, policy }).allowed) {
        return false
      }
      return true
    }

    // 1. Expired bucket: filter pageIds, eventIds, items, ids, and recompute count
    let filteredExpired = rawHealth?.expired
    if (isPlainObject(rawHealth?.expired)) {
      const pageIds = Array.isArray(rawHealth.expired.pageIds)
        ? rawHealth.expired.pageIds.filter(id => isEntryAllowed(id, 'page'))
        : undefined
      const eventIds = Array.isArray(rawHealth.expired.eventIds)
        ? rawHealth.expired.eventIds.filter(id => isEntryAllowed(id, 'event'))
        : undefined
      const items = Array.isArray(rawHealth.expired.items)
        ? rawHealth.expired.items.filter(it => isEntryAllowed(it?.id, it?.itemType === 'event' ? 'event' : 'page'))
        : undefined
      const ids = (pageIds !== undefined || eventIds !== undefined)
        ? [...(pageIds || []), ...(eventIds || [])]
        : (Array.isArray(rawHealth.expired.ids) ? rawHealth.expired.ids.filter(id => isEntryAllowed(id, 'any')) : undefined)
      const count = Array.isArray(ids) ? ids.length : (Array.isArray(items) ? items.length : 0)
      filteredExpired = {
        ...rawHealth.expired,
        count,
        ...(ids !== undefined ? { ids } : {}),
        ...(pageIds !== undefined ? { pageIds } : {}),
        ...(eventIds !== undefined ? { eventIds } : {}),
        ...(items !== undefined ? { items } : {}),
      }
    }

    // 2. Superseded bucket: filter pageIds, staleReferences (source + target + supersededBy), staleReferenceIds, ids, counts
    let filteredSuperseded = rawHealth?.superseded
    if (isPlainObject(rawHealth?.superseded)) {
      const pageIds = Array.isArray(rawHealth.superseded.pageIds)
        ? rawHealth.superseded.pageIds.filter(id => isEntryAllowed(id, 'page'))
        : undefined
      const staleReferences = Array.isArray(rawHealth.superseded.staleReferences)
        ? rawHealth.superseded.staleReferences.filter(ref => (
          isEntryAllowed(ref?.fromId || ref?.sourceId || ref?.pageId, ref?.itemType === 'event' ? 'event' : 'page')
          && isEntryAllowed(ref?.toId || ref?.targetId, 'page')
          && (!ref?.supersededBy || isEntryAllowed(ref.supersededBy, 'page'))
        ))
        : undefined
      const staleReferenceIds = Array.isArray(staleReferences)
        ? [...new Set(staleReferences.map(r => r?.fromId || r?.sourceId || r?.pageId).filter(Boolean))]
        : (Array.isArray(rawHealth.superseded.staleReferenceIds)
          ? rawHealth.superseded.staleReferenceIds.filter(id => isEntryAllowed(id, 'any'))
          : undefined)
      const ids = (pageIds !== undefined || staleReferenceIds !== undefined)
        ? [...new Set([...(pageIds || []), ...(staleReferenceIds || [])])]
        : (Array.isArray(rawHealth.superseded.ids) ? rawHealth.superseded.ids.filter(id => isEntryAllowed(id, 'any')) : undefined)
      const count = Array.isArray(ids) ? ids.length : 0
      filteredSuperseded = {
        ...rawHealth.superseded,
        count,
        ...(ids !== undefined ? { ids } : {}),
        ...(pageIds !== undefined ? { pageIds } : {}),
        ...(staleReferenceIds !== undefined ? { staleReferenceIds } : {}),
        ...(staleReferences !== undefined ? { staleReferences, staleReferenceCount: staleReferences.length } : {}),
      }
    }

    // 3. Orphans bucket: filter missingBodyIds, missingEvidenceIds, danglingLinks (nested + top-level), danglingLinkIds, ids, count
    const filterDanglingList = (list) => list.filter(dl => (
      isEntryAllowed(dl?.fromId || dl?.sourceId || dl?.pageId, dl?.itemType === 'event' ? 'event' : 'page')
      && (!(dl?.toId || dl?.targetId) || isEntryAllowed(dl?.toId || dl?.targetId, 'page'))
    ))
    let filteredOrphans = rawHealth?.orphans
    if (isPlainObject(rawHealth?.orphans)) {
      const missingBodyIds = Array.isArray(rawHealth.orphans.missingBodyIds)
        ? rawHealth.orphans.missingBodyIds.filter(id => isEntryAllowed(id, 'any'))
        : undefined
      const missingEvidenceIds = Array.isArray(rawHealth.orphans.missingEvidenceIds)
        ? rawHealth.orphans.missingEvidenceIds.filter(id => isEntryAllowed(id, 'page'))
        : undefined
      const danglingLinks = Array.isArray(rawHealth.orphans.danglingLinks)
        ? filterDanglingList(rawHealth.orphans.danglingLinks)
        : undefined
      const danglingLinkIds = Array.isArray(danglingLinks)
        ? [...new Set(danglingLinks.map(dl => dl?.fromId || dl?.sourceId || dl?.pageId).filter(Boolean))]
        : (Array.isArray(rawHealth.orphans.danglingLinkIds)
          ? rawHealth.orphans.danglingLinkIds.filter(id => isEntryAllowed(id, 'any'))
          : undefined)
      const ids = (missingBodyIds !== undefined || missingEvidenceIds !== undefined || danglingLinkIds !== undefined)
        ? [...new Set([...(missingBodyIds || []), ...(missingEvidenceIds || []), ...(danglingLinkIds || [])])]
        : (Array.isArray(rawHealth.orphans.ids) ? rawHealth.orphans.ids.filter(id => isEntryAllowed(id, 'any')) : undefined)
      const count = Array.isArray(ids) ? ids.length : 0
      filteredOrphans = {
        ...rawHealth.orphans,
        count,
        ...(ids !== undefined ? { ids } : {}),
        ...(missingBodyIds !== undefined ? { missingBodyIds } : {}),
        ...(missingEvidenceIds !== undefined ? { missingEvidenceIds } : {}),
        ...(danglingLinkIds !== undefined ? { danglingLinkIds } : {}),
        ...(danglingLinks !== undefined ? { danglingLinks } : {}),
      }
    }
    const filteredDanglingTop = Array.isArray(rawHealth?.danglingLinks)
      ? filterDanglingList(rawHealth.danglingLinks)
      : rawHealth?.danglingLinks

    // 4. Recompute totals (allowed pages/events/issues) and healthy after ACL filtering
    const auditIndex = store.listWikiIndex({
      include: ['page', 'event'],
      includeArchived: false,
      includeSuperseded: true,
      includeExpired: true,
      limit: null,
    })
    let allowedPagesCount = 0
    let allowedEventsCount = 0
    for (const item of auditIndex.items || []) {
      const srcRef = resolveItemSourceRef(store, item)
      if (!checkSourceAcl(srcRef, { agentId: resolvedAgent, policy }).allowed) continue
      if (item.itemType === 'event') allowedEventsCount += 1
      else allowedPagesCount += 1
    }
    const filteredIssuesCount = (Number(filteredExpired?.count) || 0)
      + (Number(filteredSuperseded?.count) || 0)
      + (Number(filteredOrphans?.count) || 0)
    const health = isPlainObject(rawHealth)
      ? {
        ...rawHealth,
        healthy: filteredIssuesCount === 0,
        totals: {
          ...(isPlainObject(rawHealth.totals) ? rawHealth.totals : {}),
          pages: allowedPagesCount,
          events: allowedEventsCount,
          issues: filteredIssuesCount,
        },
        ...(filteredExpired !== undefined ? { expired: filteredExpired } : {}),
        ...(filteredSuperseded !== undefined ? { superseded: filteredSuperseded } : {}),
        ...(filteredOrphans !== undefined ? { orphans: filteredOrphans } : {}),
        ...(filteredDanglingTop !== undefined ? { danglingLinks: filteredDanglingTop } : {}),
      }
      : rawHealth
    const idx = listIndex({ agentId: resolvedAgent, limit: 1 })
    const tombstones = loadTombstones()
    return {
      ok: true,
      agentId: resolvedAgent,
      ownership: getOwnership(resolvedAgent),
      stateEpoch,
      aclEpoch: policy.epoch,
      revokedRuleCount: policy.revokedSources.length,
      quarantinedCount: idx.quarantinedCount,
      orgTombstoneCount: tombstones.length,
      health,
      lintedAt: new Date(now()).toISOString(),
    }
  }

  function shareToOrg({ agentId = defaultAgentId, orgId, itemType = 'page', id, approvedBy = 'owner', reason = '' } = {}) {
    assertNoTechnicalSecret({ orgId, id, approvedBy, reason }, 'agent-wiki org-share')
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const resolvedType = cleanItemType(itemType, 'page')
    const store = getStore(resolvedAgent)
    const target = resolvedType === 'event' ? store.getEvent(id) : store.getPage(id)
    if (!target) {
      throw Object.assign(new Error('Target wiki entry to share was not found'), { code: 'AGENT_WIKI_NOT_FOUND', httpStatus: 404 })
    }
    const verdict = checkSourceAcl(target.sourceRef, { agentId: resolvedAgent })
    if (!verdict.allowed) {
      throw Object.assign(new Error('Quarantined wiki entry cannot be shared to an organization'), {
        code: 'SOURCE_ACL_REVOKED',
        httpStatus: 403,
      })
    }
    const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim() : '사용자 승인 조직 공유'
    const shared = store.shareWikiEntryToOrg({
      orgId,
      itemType: resolvedType,
      ...(resolvedType === 'page' ? { pageId: id } : { eventId: id }),
      approvedBy,
      reason: cleanReason,
    })
    const nextStateEpoch = advanceStateEpoch('org-share', { agentId: resolvedAgent, recordEntryId: id })
    return { ok: true, stateEpoch: nextStateEpoch, shared }
  }

  function revokeOrgShare({ agentId = defaultAgentId, orgId, itemType = 'page', id } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const resolvedType = cleanItemType(itemType, 'page')
    const store = getStore(resolvedAgent)
    const revoked = store.revokeOrgShare({
      orgId,
      itemType: resolvedType,
      ...(resolvedType === 'page' ? { pageId: id } : { eventId: id }),
    })
    const nextStateEpoch = advanceStateEpoch('org-revoke', { agentId: resolvedAgent, recordEntryId: id })
    return { ok: true, stateEpoch: nextStateEpoch, revoked }
  }

  function runSandboxLint({ agentId = defaultAgentId } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const healthOut = getHealth({ agentId: resolvedAgent })
    const idxOut = listIndex({ agentId: resolvedAgent, limit: 200 })
    const findings = []
    const expiredCount = Number(healthOut?.health?.expired?.count) || 0
    if (expiredCount > 0) {
      findings.push({ kind: 'expired', count: expiredCount, severity: 'warn', detail: `만료된 기억 ${expiredCount}건 정리 검토` })
    }
    const staleRefs = Array.isArray(healthOut?.health?.superseded?.staleReferences)
      ? healthOut.health.superseded.staleReferences
      : (Array.isArray(healthOut?.health?.staleReferences) ? healthOut.health.staleReferences : [])
    if (staleRefs.length > 0) {
      findings.push({ kind: 'stale-reference', count: staleRefs.length, severity: 'warn', detail: `오래된 참조 ${staleRefs.length}건 재확인 필요` })
    }
    if (idxOut.quarantinedCount > 0) {
      findings.push({ kind: 'acl-quarantined', count: idxOut.quarantinedCount, severity: 'info', detail: `권한 회수로 격리된 기억 ${idxOut.quarantinedCount}건 유지 중` })
    }
    const byNormTitle = new Map()
    for (const item of idxOut.items || []) {
      const key = String(item?.title || '').trim().toLowerCase().replace(/\s+/g, ' ')
      if (!key) continue
      const bucket = byNormTitle.get(key) || []
      bucket.push(item.id)
      byNormTitle.set(key, bucket)
    }
    const duplicateTitles = [...byNormTitle.entries()].filter(([, ids]) => ids.length > 1)
    if (duplicateTitles.length > 0) {
      findings.push({
        kind: 'duplicate-title',
        count: duplicateTitles.length,
        severity: 'info',
        detail: `중복 제목 후보 ${duplicateTitles.length}건 병합 검토`,
        titles: duplicateTitles.slice(0, 10).map(([t]) => t),
      })
    }
    return {
      ok: true,
      agentId: resolvedAgent,
      writeGuard: 'sandbox-only-no-prod-merge',
      paidSpendKrw: 0,
      dryRun: true,
      findings,
      summary: {
        totalActiveRecords: idxOut.totalActiveCount,
        quarantinedCount: idxOut.quarantinedCount,
        expiredCount,
        staleReferencesCount: staleRefs.length,
        duplicateTitlesCount: duplicateTitles.length,
        aclEpoch: healthOut.aclEpoch,
      },
    }
  }

  function getStateEpoch({ agentId = defaultAgentId } = {}) {
    syncStateEpochFromDisk()
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const policy = loadAclPolicy()
    const idx = listIndex({ agentId: resolvedAgent, limit: 1 })
    return {
      ok: true,
      agentId: resolvedAgent,
      stateEpoch,
      aclEpoch: policy.epoch,
      lastReason: lastEpochReason,
      updatedAt: lastEpochAt,
      observedAt: new Date(now()).toISOString(),
      activeRecordCount: idx.totalActiveCount,
      quarantinedCount: idx.quarantinedCount,
    }
  }

  function listOrgTombstones() {
    return loadTombstones()
  }

  function close() {
    if (closed) return
    closed = true
    for (const unsub of unsubscribers.splice(0)) {
      try { unsub() } catch {}
    }
    for (const store of stores.values()) {
      try { store.close() } catch {}
    }
    stores.clear()
  }

  return Object.freeze({
    rootDir,
    defaultAgentId,
    getStore,
    getOpenStoreCount: () => stores.size,
    listIndex,
    inspectEntry,
    putPage,
    correctPage,
    forgetEntry,
    ingestWorkflowEvent,
    attachWorkflowEventBus,
    getHealth,
    getStateEpoch,
    checkSourceAcl,
    revokeSourceAcl,
    grantSourceAcl,
    shareToOrg,
    revokeOrgShare,
    listOrgTombstones,
    runSandboxLint,
    close,
  })
}

export function createAgentWikiHttpHandler({
  runtime,
  send,
  readBody,
  enabled = () => true,
  port = null,
  guard = guardBridgeRequest,
} = {}) {
  return async function handleAgentWikiHttp(req, res, url) {
    const route = url.pathname
    if (!route.startsWith('/v1/agent-wiki')) return false
    if (!enabled()) {
      send(res, 404, { ok: false, code: 'AGENT_WIKI_DISABLED', error: 'Agent Wiki routes are disabled' })
      return true
    }
    if (Number.isInteger(port) && typeof guard === 'function' && !guard(req, port)) {
      send(res, 403, { ok: false, code: 'LOOPBACK_REQUIRED', error: 'Loopback origin required' })
      return true
    }

    try {
      if (req.method === 'GET' && route === '/v1/agent-wiki/index') {
        const out = runtime.listIndex({
          agentId: url.searchParams.get('agentId') || undefined,
          query: url.searchParams.get('q') || '',
          kind: url.searchParams.get('kind') || null,
          include: url.searchParams.get('include') || 'all',
          limit: Number(url.searchParams.get('limit')) || 60,
          includeArchived: url.searchParams.get('includeArchived') === '1',
        })
        send(res, 200, out)
        return true
      }

      if (req.method === 'GET' && route === '/v1/agent-wiki/inspect') {
        const itemType = url.searchParams.get('itemType') || 'page'
        const id = url.searchParams.get('id') || ''
        if (!id) {
          send(res, 400, { ok: false, code: 'AGENT_WIKI_INVALID_INPUT', error: 'id query parameter is required' })
          return true
        }
        const out = runtime.inspectEntry({
          agentId: url.searchParams.get('agentId') || undefined,
          itemType,
          id,
        })
        if (!out) {
          send(res, 404, { ok: false, code: 'AGENT_WIKI_NOT_FOUND', error: 'Wiki entry not found' })
          return true
        }
        send(res, out.quarantined ? 403 : 200, { ok: !out.quarantined, ...out })
        return true
      }

      if (req.method === 'GET' && route === '/v1/agent-wiki/health') {
        const out = runtime.getHealth({
          agentId: url.searchParams.get('agentId') || undefined,
        })
        send(res, 200, out)
        return true
      }

      if (req.method === 'GET' && route === '/v1/agent-wiki/epoch') {
        const out = runtime.getStateEpoch({
          agentId: url.searchParams.get('agentId') || undefined,
        })
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/lint') {
        const body = await readBody(req, { maxBytes: 8192 }).catch(() => ({}))
        const out = runtime.runSandboxLint({
          agentId: body?.agentId || url.searchParams.get('agentId') || undefined,
        })
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/pages') {
        const body = await readBody(req, { maxBytes: 128000 })
        const out = runtime.putPage(body || {})
        send(res, 201, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/correct') {
        const body = await readBody(req, { maxBytes: 128000 })
        const out = runtime.correctPage(body || {})
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/forget') {
        const body = await readBody(req, { maxBytes: 32000 })
        const out = runtime.forgetEntry(body || {})
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/org-share') {
        const body = await readBody(req, { maxBytes: 32000 })
        const out = runtime.shareToOrg(body || {})
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/org-revoke') {
        const body = await readBody(req, { maxBytes: 32000 })
        const out = runtime.revokeOrgShare(body || {})
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/acl/revoke') {
        const body = await readBody(req, { maxBytes: 32000 })
        const out = runtime.revokeSourceAcl(body || {})
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/acl/grant') {
        const body = await readBody(req, { maxBytes: 32000 })
        const out = runtime.grantSourceAcl(body || {})
        send(res, 200, out)
        return true
      }

      send(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Unknown Agent Wiki route' })
      return true
    } catch (error) {
      const status = Number.isInteger(error?.httpStatus)
        ? error.httpStatus
        : (error?.code === 'AGENT_WIKI_NOT_FOUND' ? 404 : 400)
      send(res, status, {
        ok: false,
        code: error?.code || 'AGENT_WIKI_ERROR',
        error: String(error?.message || 'Agent Wiki error'),
      })
      return true
    }
  }
}
