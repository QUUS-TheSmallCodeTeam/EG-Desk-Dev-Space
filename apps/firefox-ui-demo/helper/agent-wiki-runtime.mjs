import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { openAgentWikiStore } from './egdesk-wiki-adapter.mjs'
import { guardBridgeRequest } from './codex-bridge-http.mjs'

const AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const OWNERSHIP_SET = new Set(['personal', 'org'])
const TECHNICAL_SECRET_PATTERNS = Object.freeze([
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bghp_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*\b/i,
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
  if (isPlainObject(value)) return Object.values(value).some(containsTechnicalSecret)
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
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
}

function normalizeSourceRefString(sourceRef) {
  if (typeof sourceRef === 'string') return sourceRef.trim()
  if (!isPlainObject(sourceRef)) return ''
  return String(sourceRef.uri || sourceRef.path || sourceRef.ref || sourceRef.id || '').trim()
}

function normalizeUriForAclMatch(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]*)(.*)$/.exec(s)
  if (schemeMatch) {
    return `${schemeMatch[1].toLowerCase()}://${schemeMatch[2].toLowerCase()}${schemeMatch[3]}`
  }
  return s
}

function matchesSourcePattern(sourceText, pattern) {
  if (!sourceText || !pattern) return false
  if (pattern === '*') return true
  const normSource = normalizeUriForAclMatch(sourceText)
  const normPattern = normalizeUriForAclMatch(pattern)
  if (normPattern.endsWith('*')) {
    return normSource.startsWith(normPattern.slice(0, -1))
  }
  return normSource === normPattern || normSource.startsWith(`${normPattern}/`) || normSource.includes(normPattern)
}

/**
 * Create the live Agent Wiki Runtime (W0-W5 SQLite WAL + Philosophy #1/#2/#8/#10/#11).
 * Strictly additive: does not mutate legacy DM openWikiWrites serialization.
 */
export function createAgentWikiRuntime({
  dataDir,
  defaultAgentId = 'agent-main',
  now = Date.now,
} = {}) {
  if (!dataDir || typeof dataDir !== 'string') {
    throw new Error('createAgentWikiRuntime requires dataDir')
  }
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
    for (const [k, v] of Object.entries(savedEpoch.entryEpochs)) {
      if (Number.isSafeInteger(v) && v >= 1) entryEpochs.set(k, v)
    }
  }
  const unsubscribers = []
  let closed = false

  function persistEpochState() {
    try {
      const obj = Object.create(null)
      for (const [k, v] of entryEpochs.entries()) obj[k] = v
      writeJsonFileAtomic(epochPath, {
        stateEpoch,
        lastReason: lastEpochReason,
        updatedAt: lastEpochAt,
        entryEpochs: obj,
      })
    } catch {}
  }

  function advanceStateEpoch(reason = 'mutation', { recordEntryId = null, removeEntryId = null } = {}) {
    stateEpoch += 1
    lastEpochReason = String(reason || 'mutation').slice(0, 80)
    lastEpochAt = new Date(now()).toISOString()
    if (recordEntryId) {
      entryEpochs.set(String(recordEntryId), stateEpoch)
      if (entryEpochs.size > 5000) {
        const oldestKey = entryEpochs.keys().next().value
        if (oldestKey !== undefined) entryEpochs.delete(oldestKey)
      }
    }
    if (removeEntryId) entryEpochs.delete(String(removeEntryId))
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
    if (ownership !== undefined) {
      const nextOwn = cleanOwnership(ownership, 'personal')
      const prevOwn = ownershipByAgent.get(agentId)
      if (prevOwn !== nextOwn) {
        ownershipByAgent.set(agentId, nextOwn)
        persistOwnershipMap()
      }
    }
    if (!stores.has(agentId)) {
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
    }
    return stores.get(agentId)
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
    policy.revokedSources = policy.revokedSources.filter(
      r => !(r?.sourcePattern === pattern && (r?.agentId || '*') === targetAgent),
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
    const before = policy.revokedSources.length
    policy.revokedSources = policy.revokedSources.filter(
      r => !(r?.sourcePattern === pattern && (r?.agentId || '*') === targetAgent),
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
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    const policy = loadAclPolicy()
    const maxItems = Math.max(1, Math.min(200, Number(limit) || 60))
    const raw = store.listWikiIndex({
      include: normalizeIncludeTypes(include),
      includeArchived: Boolean(includeArchived),
      limit: 2000,
    })
    const needle = String(query || '').trim().toLowerCase()
    const kindFilter = typeof kind === 'string' && kind.trim() ? kind.trim().toLowerCase() : ''
    const items = []
    let quarantinedCount = 0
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
      count: items.length,
      items,
    }
  }

  function inspectEntry({ agentId = defaultAgentId, itemType, id } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    const res = store.inspectWikiEntry({
      itemType,
      ...(itemType === 'page' ? { pageId: id } : { eventId: id }),
    })
    if (!res) return null
    const verdict = checkSourceAcl(res.meta?.sourceRef, { agentId: resolvedAgent })
    if (!verdict.allowed) {
      return {
        quarantined: true,
        agentId: resolvedAgent,
        itemType,
        id,
        aclEpoch: verdict.aclEpoch,
        reason: verdict.reason,
        revokedAt: verdict.revokedAt,
      }
    }
    const entryEpoch = entryEpochs.get(String(id))
      || Number(res.entry?.provenance?.observedEpoch ?? res.page?.provenance?.observedEpoch ?? 0)
      || null
    return {
      quarantined: false,
      stateEpoch,
      aclEpoch: verdict.aclEpoch,
      entryEpoch,
      freshness: entryEpoch && entryEpoch < stateEpoch ? 'epoch-behind' : 'live-current',
      ...res,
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
    const nextStateEpoch = advanceStateEpoch('put-page', { recordEntryId: pageId })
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
      provenance: { ...baseProv, observedEpoch: nextStateEpoch },
    })
    return { ok: true, agentId: resolvedAgent, ownership: getOwnership(resolvedAgent, ownership), stateEpoch: nextStateEpoch, page: saved }
  }

  function correctPage({ agentId = defaultAgentId, pageId, newPageId, reason, title, summary, body, correctedBy = 'user' } = {}) {
    assertNoTechnicalSecret({ reason, title, summary, body }, 'agent-wiki correction')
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
    const res = store.correctPage(pageId, {
      id: replacementId,
      title: title !== undefined ? String(title) : prev.title,
      summary: summary !== undefined ? String(summary) : prev.summary,
      body: body !== undefined ? String(body) : prev.body,
      reason: String(reason || '사용자 정정').trim(),
      correctedBy: String(correctedBy || 'user').trim(),
    })
    const savedPage = res.replacement || res.current || res.page || null
    const nextStateEpoch = advanceStateEpoch('correct-page', { recordEntryId: savedPage?.id || replacementId })
    return { ok: true, agentId: resolvedAgent, stateEpoch: nextStateEpoch, page: savedPage, result: res }
  }

  /**
   * Philosophy #11 Ownership-Based Forget:
   * - personal: 0-byte complete vanish (zero tombstone!)
   * - org: 0-byte body wipe + minimal audit tombstone (when requested & deleted only; zero content/title/summary)
   */
  function forgetEntry({ agentId = defaultAgentId, ownership, itemType = 'page', id } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const effectiveOwnership = getOwnership(resolvedAgent, ownership)
    const requestedAt = new Date(now()).toISOString()
    const store = getStore(resolvedAgent)
    const result = store.forgetWikiEntry({
      itemType,
      ...(itemType === 'page' ? { pageId: id } : { eventId: id }),
    })
    const deletedAt = result.forgottenAt || new Date(now()).toISOString()
    advanceStateEpoch('forget-entry', { removeEntryId: id })

    if (effectiveOwnership === 'org') {
      const tombstones = loadTombstones()
      const tombstone = {
        tombstoneId: `tmb-${randomUUID().slice(0, 12)}`,
        ownership: 'org',
        agentId: resolvedAgent,
        itemType,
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
    const registered = store.registerEvent({
      idempotencyKey: `bus:${topic}:${busEvent.id}`,
      kind,
      title,
      summary: String(busEvent.summary || title).slice(0, 240),
      body: JSON.stringify({ topic, source: busEvent.source || null, at: busEvent.at || null, payload }),
      sourceRef,
      occurredAt: busEvent.at || new Date(now()).toISOString(),
      payload,
    })
    return { skipped: false, agentId: resolvedAgent, event: registered }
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
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    const policy = loadAclPolicy()
    const health = store.auditWikiHealth()
    const tombstones = loadTombstones()
    return {
      ok: true,
      agentId: resolvedAgent,
      ownership: getOwnership(resolvedAgent),
      aclEpoch: policy.epoch,
      revokedRuleCount: policy.revokedSources.length,
      orgTombstoneCount: tombstones.length,
      health,
      lintedAt: new Date(now()).toISOString(),
    }
  }

  function shareToOrg({ agentId = defaultAgentId, orgId, itemType = 'page', id, approvedBy = 'owner', reason = '' } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    const target = itemType === 'event' ? store.getEvent(id) : store.getPage(id)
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
    const shared = store.shareWikiEntryToOrg({
      orgId,
      itemType,
      ...(itemType === 'page' ? { pageId: id } : { eventId: id }),
      approvedBy,
      reason,
    })
    return { ok: true, shared }
  }

  function revokeOrgShare({ agentId = defaultAgentId, orgId, itemType = 'page', id } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    const revoked = store.revokeOrgShare({
      orgId,
      itemType,
      ...(itemType === 'page' ? { pageId: id } : { eventId: id }),
    })
    return { ok: true, revoked }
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
        totalActiveRecords: idxOut.items.length,
        quarantinedCount: idxOut.quarantinedCount,
        expiredCount,
        staleReferencesCount: staleRefs.length,
        duplicateTitlesCount: duplicateTitles.length,
        aclEpoch: healthOut.aclEpoch,
      },
    }
  }

  function getStateEpoch({ agentId = defaultAgentId } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const policy = loadAclPolicy()
    const idx = listIndex({ agentId: resolvedAgent, limit: 200 })
    return {
      ok: true,
      agentId: resolvedAgent,
      stateEpoch,
      aclEpoch: policy.epoch,
      lastReason: lastEpochReason,
      updatedAt: lastEpochAt,
      observedAt: new Date(now()).toISOString(),
      activeRecordCount: idx.count,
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
