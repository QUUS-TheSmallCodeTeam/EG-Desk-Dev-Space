// A feature is a concept. Its use by a particular system has a separate identity.
// A statement about that use is a source, never an occurrence of the feature.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { graphForAgent, isProhibitedRecord } from './egdesk-ontology-agent-scope.mjs'

const digest = text => createHash('sha256').update(text).digest('hex')
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
export const capabilityWorkspace = (root = ROOT) => digest(realpathSync(root))
// Only the trusted host passes measurements directly to the store. Keep
// the checkout binding in process so it cannot escape in a JSON report.
const measuredIn = new WeakMap()
export function bindHostObservation(input, root) {
  return bindMeasurement(input, root, false)
}

// Only the opt-in, local hooks/list client may originate a counted record.
// Loading the store or validating a saved report must never launch the CLI.
export async function probeCodexWikiHooks(options) {
  const { readCodexWikiHooks } = await import('../scripts/egdesk-ontology-codex-hook-probe.mjs')
  return readCodexWikiHooks(options, (input, root) => bindMeasurement(input, root, true))
}

function bindMeasurement(input, root, hookProbe) {
  const record = validateCapability(input, { allowObservation: true })
  if (record.kind !== 'observation' || !root) bad()
  const workspace = capabilityWorkspace(root)
  if (measuredIn.has(input) && measuredIn.get(input) !== workspace) bad('CAPABILITY_UNAVAILABLE',409)
  if (hasCounts(record) && !hookProbe && !measuredIn.has(input)) bad('CAPABILITY_PROBE_REQUIRED', 403)
  measuredIn.set(record, workspace)
  return Object.freeze(record)
}
const token = /^[a-z][a-z0-9-]{0,39}$/
const version = /^(?:checkout|[0-9]{1,5}(?:\.[0-9]{1,6}){0,3}(?:-[a-z0-9.-]{1,16})?|[a-f0-9]{7,40})$/
const sha = /^[a-f0-9]{64}$/
const fields = ['feature', 'target', 'provider', 'version', 'environment', 'aspect', 'layer']
const recordFields = [...fields, 'kind', 'source', 'state', 'at', 'sourceHash', 'timeSlice']
const countedFields = [...recordFields, 'observedCount', 'expectedCount']
const hasCounts = e => Object.hasOwn(e, 'observedCount') || Object.hasOwn(e, 'expectedCount')
const codexHookStage = e => e.provider === 'codex' && e.feature === 'hooks' && e.kind === 'observation' &&
  e.source === 'inspection' && e.environment === 'session' && e.layer === 'virtual' &&
  ((e.target === 'codex-hook-list' && e.aspect === 'presence') ||
    (e.target === 'codex-wiki-hooks' && ['trust', 'activation'].includes(e.aspect)))
const listingFields = ['version', 'at', 'sourceHash']

function validStageCounts(e) {
  const { observedCount: observed, expectedCount: expected } = e
  return codexHookStage(e) && e.timeSlice === 'present' && /^\d{1,5}\.\d{1,6}\.\d{1,6}$/.test(e.version) &&
    Number.isSafeInteger(expected) && expected > 0 && Number.isSafeInteger(observed) &&
    !Object.is(observed, -0) && observed >= 0 && observed <= expected &&
    e.state === (observed === expected ? 'yes' : observed === 0 ? 'no' : 'unknown')
}
const sources = {
  definition: ['definition'],
  document_claim: ['readme', 'manual', 'release_notes'],
  observation: ['manifest', 'inspection', 'device', 'runtime'],
  plan: ['roadmap'],
}
const aspects = ['support', 'declaration', 'implementation', 'installation', 'trust', 'activation', 'execution', 'presence', 'receipt', 'citation']
const bad = (code = 'CAPABILITY_INVALID', httpStatus = 400) => {
  throw Object.assign(new Error('Invalid or incompatible capability evidence'), { code, httpStatus })
}
const matches = (text, re) => typeof text === 'string' && re.test(text)
const iso = text => matches(text, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) && Number.isFinite(Date.parse(text)) && new Date(text).toISOString() === text

/** Only small, typed public fields cross the app/plugin boundary. No prompt, file text, paths, or credentials. */
export function validateCapability(record, { allowObservation = false, now = Date.now() } = {}) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) bad()
  // Preserve the exact order of schema 1 for old evidence keys. Counts
  // belong to one revision and never participate in the subject identity.
  const counted = hasCounts(record)
  const keys = counted ? countedFields : recordFields
  if (Object.keys(record).length !== keys.length || !keys.every(k => Object.hasOwn(record, k))) bad()
  record = Object.fromEntries(keys.map(k => [k, record[k]]))
  const { feature, target, provider, kind, source, state, at, sourceHash, timeSlice } = record
  const unversioned = record.version === 'unversioned' && record.layer === 'physical' &&
    record.environment === 'device' && record.aspect === 'presence' &&
    (source === 'device' || (feature === 'computer' && kind === 'plan' && source === 'roadmap' && timeSlice === 'future'))
  if (![feature, target, provider].every(s => matches(s, token)) || (!unversioned && !matches(record.version, version)) ||
      !['workspace', 'device', 'session', 'simulation', 'platform'].includes(record.environment) ||
      !aspects.includes(record.aspect) || !['physical', 'virtual'].includes(record.layer) ||
      typeof kind !== 'string' || !Object.hasOwn(sources, kind) || !sources[kind].includes(source) ||
      !['yes', 'no', 'unknown'].includes(state) || !matches(sourceHash, sha) || !iso(at) ||
      Date.parse(at) > now || !['past', 'present', 'future'].includes(timeSlice) ||
      (kind === 'plan') !== (timeSlice === 'future') || (kind === 'definition' && state !== 'unknown')) bad()
  if (kind === 'observation' && !allowObservation) bad('CAPABILITY_PROBE_REQUIRED', 403)
  if (counted && !validStageCounts(record)) bad()
  // A completed turn is evidence about that turn alone. Keep this narrower
  // than activation and execution, even if a later turn uses the same hooks.
  if (['receipt', 'citation'].includes(record.aspect) && !(feature === 'hooks' && target === 'wiki-hook-delivery' &&
      kind === 'observation' && source === 'runtime' && record.environment === 'session' && record.layer === 'virtual' &&
      timeSlice === 'past')) bad()
  if (source === 'manifest' && !(feature === 'hooks' && target === 'egdesk-dev-wiki' && record.aspect === 'declaration' &&
      record.version === 'checkout' && record.layer === 'virtual' && record.environment === 'workspace' &&
      state !== 'no' && Object.hasOwn(manifests, provider))) bad()
  return record
}

const manifests = { claude: 'hooks.json', codex: 'codex-hooks.json', antigravity: 'antigravity-hooks.json' }
// Claude Code merges the hook entries of both project files. For any single
// value the later, local file wins.
const settingsFiles = {
  codex: ['.codex/hooks.json'],
  antigravity: ['.agents/hooks.json'],
  claude: ['.claude/settings.json', '.claude/settings.local.json'],
}
const settingsProvider = provider => typeof provider === 'string' && Object.hasOwn(settingsFiles, provider)

function checkoutReadmeHash(root) {
  try {
    const file = path.join(realpathSync(root), 'plugins/egdesk-dev-wiki/README.md')
    const stat = lstatSync(file)
    if (stat.isFile() && stat.size <= 256 * 1024 && realpathSync(file) === file) return digest(readFileSync(file))
  } catch { /* A missing source cannot settle a current claim. */ }
  return null
}

/** A positive check proves only a declaration in this checkout. No external commands are executed. */
export function inspectHookDeclaration(provider, root = ROOT) {
  if (typeof provider !== 'string' || !Object.hasOwn(manifests, provider)) bad()
  return inspectCommands(provider,root,['plugins/egdesk-dev-wiki/hooks/'+manifests[provider]],false)
}

/** Reads project settings only. User and managed settings, trust and execution remain unknown. */
export function inspectHookSettings(provider, root = ROOT) {
  if (!settingsProvider(provider)) bad()
  return inspectCommands(provider,root,settingsFiles[provider],true)
}

// Null means that no such file exists. One that exists but cannot be read
// safely is an error, so a peer file cannot vouch for the merged settings.
function readHookFile(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || stat.size > 64 * 1024 || realpathSync(file) !== file) bad()
  const bytes = readFileSync(file)
  return { hash: digest(bytes), content: JSON.parse(bytes) }
}

function declaresWikiHook(events, agy) {
  if (!object(events)) bad()
  const supported = agy ? ['SessionStart','PreInvocation','PreToolUse','PostToolUse','Stop'] :
    ['SessionStart','UserPromptSubmit','PreToolUse','PostToolUse','SubagentStart','Stop']
  return events.enabled !== false && supported.some(event => Array.isArray(events[event]) && events[event].some(group => {
    const commands = agy && group?.type === 'command' ? [group] : group?.hooks
    return group?.enabled !== false && Array.isArray(commands) && commands.some(hook => {
      if (hook?.enabled===false || hook?.type!=='command' || typeof hook.command!=='string') return false
      const plain=hook.command.replace(/^\/usr\/bin\/env EGDESK_DEV_WIKI_ONTOLOGY_DIR="\/[\p{L}\p{M}\p{N}_.() /-]*" EGDESK_DEV_WIKI_ONTOLOGY_PROFILE=[a-f0-9]{64} /u,'')
      return /^"[^"\r\n]+\/bin\/egdesk-dev-wiki" /.test(plain) &&
        plain.slice(plain.indexOf('" ') + 2)===(agy ? 'hook-agy ' : 'hook ') + event
    })
  }))
}

function inspectCommands(provider,root,files,settings) {
  const base = realpathSync(root)
  let entries, sourceHash
  try {
    const found = files.map(name => readHookFile(path.join(base,name))).filter(Boolean)
    if (!found.length) bad()
    const contents = found.map(f => f.content)
    if (settings && provider === 'claude') {
      // These files also hold unrelated preferences, so having no hooks is a
      // readable answer. Check every file before trusting any one of them.
      // A switch that is not a boolean does not say whether hooks are off.
      if (!contents.every(object) ||
          contents.some(c => Object.hasOwn(c,'disableAllHooks') && typeof c.disableAllHooks !== 'boolean')) bad()
      const declared = contents.map(c => Object.hasOwn(c,'hooks') && declaresWikiHook(c.hooks,false))
      entries = declared.includes(true) && contents.findLast(c => Object.hasOwn(c,'disableAllHooks'))?.disableAllHooks !== true
    } else {
      const agy = provider === 'antigravity'
      entries = declaresWikiHook(contents[0][agy ? 'egdesk-dev-wiki' : 'hooks'],agy)
    }
    sourceHash = found.length === 1 ? found[0].hash : digest(JSON.stringify(found.map(f => f.hash)))
  } catch { bad('CAPABILITY_SOURCE_UNAVAILABLE', 409) }
  return { feature: 'hooks', target:settings?'workspace-settings':'egdesk-dev-wiki', provider, version: 'checkout', environment: 'workspace',
    aspect: 'declaration', layer: 'virtual', kind: 'observation', source:settings?'inspection':'manifest', state: entries ? 'yes' : 'unknown',
    at: new Date().toISOString(), sourceHash, timeSlice: 'present' }
}

const identity = (e, workspace) => 'cap-' + digest(JSON.stringify([workspace, ...fields.map(k => e[k])])).slice(0, 32)
const conceptOf = feature => 'capability.' + feature
const evidencePrefix = 'capability-evidence.'
const occurrenceKind = kind => kind === 'observation' || kind === 'plan'
const evidenceKey = (subjectId, record) => digest(JSON.stringify([subjectId, record])).slice(0, 32)
const isCurrent = row => row.timeSlice === 'present' && row.status !== 'superseded' && !row.stale
const publicRecord = row => row && row.scope == null && !row.ownerAgentId && !row.agentProfileId &&
  !row.redacted && row.provenance?.scope == null && !row.provenance?.agentProfileId
const validPair = (kind, slice, status) => slice === 'past' ? ['historical', 'superseded'].includes(status) || (kind === 'plan' && status === 'cancelled') :
  kind === 'plan' ? slice === 'future' && status === 'planned' :
  slice === 'present' && status === (kind === 'observation' ? 'observed' : 'documented')

// The subject identifies the question. Each source has its own revision
// history, including when two probes answer that question in one capture.
const observationSeries = (subjectId, source) => subjectId + ':' + source

// Public reads and undo must agree on which live revisions can coexist.
// Plans and whole compositions have a single slot across all sources.
export function capabilitySnapshotKey(snapshot, doc) {
  const record = doc?.capability?.record
  const source = !doc?.capabilitySubject && record?.kind === 'observation' ? record.source : null
  return JSON.stringify([snapshot.subjectId, snapshot.timeSlice, source])
}

const conflictSide = ({ source, state, at }) => Object.freeze({ source, state, observedAt: at })
function conflictingPairs(records) {
  const subjects = new Map()
  for (const r of records) {
    if (!isCurrent(r) || r.environment === 'simulation' || !['document_claim', 'observation'].includes(r.kind)) continue
    const sources = subjects.get(r.subjectId) ?? new Map()
    if (!sources.has(r.source) || sources.get(r.source).at < r.at) sources.set(r.source, r)
    subjects.set(r.subjectId, sources)
  }
  const pairs = []
  for (const sources of subjects.values()) {
    const known = [...sources.values()].filter(r => r.state !== 'unknown')
    for (const [i, a] of known.entries()) for (const b of known.slice(i + 1)) {
      if (a.state === b.state) continue
      // Put a claim first in a mixed pair and order peers independently of import order.
      const [left, right] = a.kind === b.kind ? (a.source < b.source ? [a, b] : [b, a]) :
        a.kind === 'document_claim' ? [a, b] : [b, a]
      const kind = left.kind !== right.kind ? 'claim_vs_observation' :
        left.kind === 'document_claim' ? 'claim_vs_claim' : 'observation_vs_observation'
      pairs.push({ left, right, conflict: Object.freeze({ kind, left: conflictSide(left), right: conflictSide(right) }) })
    }
  }
  // Use the subject only to break ties across otherwise identical source pairs.
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0
  return pairs.sort((a, b) => compare(a.conflict.kind, b.conflict.kind) ||
    compare(a.left.source, b.left.source) || compare(a.right.source, b.right.source) ||
    compare(a.left.subjectId, b.left.subjectId))
}

// Read materialized columns and current row state, never infer time from a filename or id.
export function capabilityView(graph, { root = ROOT, workspace = capabilityWorkspace(root), now = Date.now() } = {}) {
  const safe = graphForAgent(graph, null)
  const nodes = new Map(safe.nodes.map(n => [n.id, n]))
  const edges = new Map(safe.edges.map(e => [e.id, e]))
  const snapshots = new Map(safe.snapshots.map(s => [s.snapshotId, s]))
  const occurrences = new Map(safe.occurrences.map(o => [o.refId, o]))
  const latest = new Map()
  let readme
  const rows = []
  for (const doc of safe.nodes) {
    if (!publicRecord(doc) || !doc.id?.startsWith(evidencePrefix) || doc.capability?.schema !== 1 ||
        !publicRecord(doc.capability) || isProhibitedRecord(doc.capability) || doc.capability.workspace !== workspace) continue
    const { record } = doc.capability
    let e
    try { e = validateCapability(record, { allowObservation: true, now }) } catch { continue }
    const conceptId = conceptOf(e.feature), subjectId = identity(e, workspace)
    const key = evidenceKey(subjectId, e)
    const concept = nodes.get(conceptId), link = edges.get(doc.id + '.about')
    if (!publicRecord(concept) || concept.type !== 'canonical_concept' || doc.about !== conceptId ||
        doc.subjectId !== subjectId || doc.id !== evidencePrefix + key || !publicRecord(link) ||
        link.source !== doc.id || link.target !== conceptId || link.relation !== 'about') continue
    const status = doc.snapshotStatus ?? doc.status
    if (!validPair(e.kind, doc.timeSlice, status) ||
        (['superseded','cancelled'].includes(status) ? e.timeSlice === 'past' : e.timeSlice !== doc.timeSlice)) continue
    if (occurrenceKind(e.kind)) {
      const s = snapshots.get(doc.snapshotId), o = occurrences.get(doc.rootRef)
      if (doc.type !== 'composite_snapshot' || doc.snapshotId !== subjectId + '@' + key || doc.rootRef !== 'occ.' + key ||
          !publicRecord(s) || !publicRecord(o) || s.id !== doc.id || s.subjectId !== subjectId || s.timeSlice !== doc.timeSlice ||
          ![doc,s].every(d => d.occurrences?.length === 1 && publicRecord(d.occurrences[0]) &&
            d.occurrences[0].refId === o.refId && d.occurrences[0].conceptId === conceptId && d.occurrences[0].layer === e.layer) ||
          s.status !== status || s.rootRef !== doc.rootRef || o.conceptId !== conceptId || o.layer !== e.layer ||
          o.parentRef !== null || o.subjectId !== subjectId || o.snapshotDocId !== doc.id ||
          o.snapshotId !== s.snapshotId || o.timeSlice !== s.timeSlice || o.status !== s.status) continue
    } else if (doc.type !== 'source_statement' || doc.layer !== 'virtual' || doc.snapshotStatus || doc.snapshotId || doc.rootRef) continue
    let stale = false
    if (e.source === 'readme' && e.target === 'egdesk-dev-wiki' && e.version === 'checkout' && doc.timeSlice === 'present') {
      if (readme === undefined) readme = checkoutReadmeHash(root)
      stale = e.sourceHash !== readme || workspace !== capabilityWorkspace(root)
    } else if (doc.timeSlice==='present' && (e.source==='manifest' || (e.source==='inspection' &&
        e.aspect==='declaration' && e.feature==='hooks' && e.target==='workspace-settings' &&
        e.version==='checkout' && e.environment==='workspace'))) {
      const key=e.target+':'+e.provider
      if (!latest.has(key)) {
        const inspect=e.source==='manifest'?inspectHookDeclaration:inspectHookSettings
        try { latest.set(key,inspect(e.provider,root)) } catch { latest.set(key,null) }
      }
      const check = latest.get(key)
      stale = check?.sourceHash !== e.sourceHash || check.state !== e.state || workspace !== capabilityWorkspace(root)
    }
    rows.push({ ...e, id: doc.id, conceptId, subjectId, snapshotId: doc.snapshotId ?? null, refId: doc.rootRef ?? null,
      timeSlice: doc.timeSlice, status, stale })
  }
  // Preserve the original claim/observation ID pairs for existing callers.
  const conflicts = [], sourceConflicts = []
  for (const { left, right, conflict } of conflictingPairs(rows)) {
    if (conflict.kind === 'claim_vs_observation') conflicts.push({ claim: left.id, observation: right.id })
    sourceConflicts.push({ subjectId: left.subjectId, ...conflict })
  }
  return { records: rows, conflicts, sourceConflicts }
}

const kinds = { definition: '개념 정의', document_claim: '문서의 설명', plan: '계획', observation: '관측' }
const outcomes = { yes: '확인', no: '없음', unknown: '미확인' }
const labels = { support: '지원', declaration: '훅 등록 선언', implementation: '구현', installation: '설치', trust: '신뢰',
  activation: '활성화', execution: '실행', presence: '존재', receipt: '위키 근거 수신', citation: '답변의 위키 제목 인용' }
const proofLabel = e => [e.provider, e.target, e.feature, ...(e.version === 'unversioned' ? [] : [e.version]),
  labels[e.aspect], kinds[e.kind]].join(' · ')
const partLabel = e => [e.provider, e.target, ...(e.version === 'unversioned' ? [] : [e.version]), labels[e.aspect]].join(' · ')
const turnAspect = e => e?.aspect === 'receipt' || e?.aspect === 'citation'

// Multiple executions can share every public label. A turn is identified by
// the host's digest of that one measurement, never by the latest two rows.
function validEvidenceParts(subject, concept, layer, timeSlice, parts) {
  if (subject !== 'wiki-turn-evidence') {
    // Counted stages still describe a single probe. Even before counts were
    // saved, approval and activation belonged to their direct listing parent.
    const probe = parts.find(p => hasCounts(p.e))?.e
    const lists = new Map()
    for (const { key, refId, parentKey, e } of parts) {
      if (turnAspect(e)) return false
      if (!codexHookStage(e)) continue
      // A complete list may have an unresolved stage (for example no hooks
      // were listed). Only that unknown stage may omit the probe's counts.
      const unresolved = e.aspect !== 'presence' && e.state === 'unknown' && !hasCounts(e)
      if (probe && (!sameFields(e, probe, listingFields) || (!unresolved && e.expectedCount !== probe.expectedCount))) return false
      if (e.aspect === 'presence') {
        // Writes name a role. Reads bind the exact stored occurrence.
        lists.set(refId ?? key, e)
      } else {
        const list = lists.get(parentKey)
        if (!list || !sameFields(e, list, listingFields)) return false
      }
    }
    return true
  }
  if (concept !== 'system.dev-wiki' || layer !== 'virtual' || timeSlice !== 'past' ||
      parts.length < 1 || parts.length > 2) return false
  const first = parts[0].e
  return parts.every(({ key, parentKey, e }, i) =>
    e && parentKey == null && e.aspect === key && key === (i ? 'citation' : 'receipt') &&
    e.provider === first.provider && e.version === first.version && e.sourceHash === first.sourceHash &&
    e.state === 'yes' && e.at >= first.at)
}
const systemIdentity = (subject, workspace) => 'system-' + digest(JSON.stringify([workspace, subject])).slice(0, 32)
const maxParts = 24
const maxPartRelations = 24
// One proof per part, a predecessor for each part and the root, and the explicit links.
const maxSystemLinks = maxParts * 2 + 1 + maxPartRelations
const partRelation = name => name === 'runs_on' || name === 'implemented_by'
const timeRelation = name => name === 'continues_as' || name === 'reconfigured_as' || name === 'replaced_by'

// Both endpoints name occurrences in this composition. A parent, concept or
// shared observation cannot stand in for an explicitly selected role.
function relationTuples(parts, relations) {
  if (!Array.isArray(relations) || relations.length > maxPartRelations ||
      Reflect.ownKeys(relations).length !== relations.length + 1) return null
  if (!relations.length) return []
  const layers = new Map(parts.map(p => [p.key, p.e.layer]))
  const tuples = new Map()
  for (const item of relations) {
    if (!object(item) || Reflect.ownKeys(item).length !== 3 ||
        !['sourceRole', 'relation', 'targetRole'].every(k => Object.hasOwn(item, k))) return null
    const { sourceRole, relation, targetRole } = item
    if (!partRelation(relation) || sourceRole === targetRole ||
        layers.get(sourceRole) !== 'virtual' || layers.get(targetRole) !== 'physical') return null
    const tuple = [sourceRole, relation, targetRole]
    const key = JSON.stringify(tuple)
    if (tuples.has(key)) return null
    tuples.set(key, tuple)
  }
  return [...tuples.keys()].sort((a, b) => a < b ? -1 : a > b ? 1 : 0).map(key => tuples.get(key))
}

function systemKey(subjectId, conceptId, layer, slice, parts, relations) {
  const fields = [subjectId, conceptId, layer, slice, parts.map(p => [p.key, p.parentKey, p.e.id])]
  if (relations.length) fields.push(relations)
  return digest(JSON.stringify(fields)).slice(0, 32)
}

function revisionRelation(old, next) {
  if (old && old.conceptId !== next.conceptId) return 'replaced_by'
  const unchanged = old && old.sourceHash === next.sourceHash && fields.every(k => k === 'version' || old[k] === next[k])
  return unchanged ? 'continues_as' : 'reconfigured_as'
}
const node = (id, type, label, body) => {
  const ontologyPath = (type === 'composite_snapshot' ? 'snapshots/' : 'concepts/') + id + '.md'
  return { id, type, label, layer: 'runtime', summary: body, body, path: 'ontology/' + ontologyPath, ontologyPath,
    aliases: [], abbreviations: {}, relations: {}, relationEdges: [], viewCells: [], occurrences: [], referenceEdges: [] }
}

// Derive reader annotations from this exact revision. The graph endpoint also
// serves the owner’s private entries; those are never a public capability proof.
// Do not transmit hashes, workspace keys or paths in the reader annotations.
export function projectReaderEvidence(graph, { root = ROOT } = {}) {
  const result = { ...graph }
  delete result.readerEvidence
  if (!graph.nodes?.some(n => n?.capability != null)) return result
  const workspace = capabilityWorkspace(root)
  const scoped = graphForAgent(graph, null)
  const { records } = capabilityView(scoped, { root, workspace })
  const out = readerAnnotations(scoped, workspace, records)
  if (out.length) result.readerEvidence = out
  return result
}

function readerAnnotations(scoped, workspace, records) {
  const statements = new Map()
  const conflicts = new Map()
  const maskedGroups = new Map()
  // Recompute after public filtering. A private or incomplete peer must
  // leave no trace, even when its counterpart is still visible.
  for (const pair of conflictingPairs(records)) {
    const { subjectId } = pair.left
    const list = conflicts.get(subjectId) ?? []
    list.push(pair)
    conflicts.set(subjectId, list)
    // A masked revision and a truly unversioned device share the same
    // display token. Use a projection-local ordinal, never a revision hash.
    if (pair.conflict.kind === 'observation_vs_observation' && displayProof(pair.left).version === 'unversioned' &&
        !maskedGroups.has(subjectId)) maskedGroups.set(subjectId, maskedGroups.size)
  }
  const summary = ({ kind, source, aspect, state, at, stale, timeSlice, environment }) =>
    ({ kind, source, aspect, state, at, stale, timeSlice, environment })
  for (const r of records) {
    if (r.kind !== 'document_claim' && r.kind !== 'definition') continue
    const claims = statements.get(r.subjectId) ?? []
    claims.push(summary(r))
    statements.set(r.subjectId, claims)
  }
  const byId = new Map(records.map(r => [r.id, r]))
  const components = new Map(scoped.occurrences.map(o => [o.refId, o]))
  const docs = new Map(scoped.nodes.map(n => [n.id, n]))
  const references = new Set((scoped.referenceEdges || []).filter(e => e.relation === 'refers_to' && publicRecord(e))
    .map(e => JSON.stringify([e.declaredBy, e.sourceRef, e.targetRef])))
  const out = []
  const annotate = (o, r) => {
    const active = isCurrent(r) && o.timeSlice === 'present' && r.environment !== 'simulation'
    const pairs = active && conflicts.get(r.subjectId)?.filter(({ left, right, conflict }) =>
      conflict.kind === 'claim_vs_claim' || r === left || r === right).map(p => p.conflict)
    return {
      refId: o.refId, snapshotId: o.snapshotId, ...summary(r),
      ...(hasCounts(r) ? { observedCount: r.observedCount, expectedCount: r.expectedCount } : {}),
      ...(statements.has(r.subjectId) ? { statements: statements.get(r.subjectId) } : {}),
      ...(pairs?.length ? { conflicts: Object.freeze(pairs) } : {}),
      ...(pairs?.length && maskedGroups.has(r.subjectId) ? { conflictGroup: maskedGroups.get(r.subjectId) } : {}),
    }
  }
  for (const r of records) if (r.refId) out.push(annotate(r, r))
  for (const s of scoped.snapshots) {
    const doc = docs.get(s.id)
    if (!s.capabilitySubject || s.wikiWorkspace !== workspace || !publicRecord(s) || !publicRecord(doc)
        || typeof s.id !== 'string' || !s.id.startsWith('capability-system.') || doc.wikiWorkspace !== workspace
        || doc.snapshotId !== s.snapshotId || doc.subjectId !== s.subjectId || s.rootRef !== doc.rootRef
        || doc.timeSlice !== s.timeSlice || doc.snapshotStatus !== s.status || doc.evidenceAt !== s.evidenceAt
        || !Array.isArray(s.occurrences) || !Array.isArray(doc.occurrences)
        || s.occurrences.length !== doc.occurrences.length || s.occurrences.length < 2 || s.occurrences.length > maxParts + 1) continue
    const parts = []
    const seen = new Set()
    let latest = ''
    for (const member of s.occurrences) {
      const o = components.get(member.refId)
      const same = x => publicRecord(x) && sameFields(x, o, memberKeys)
      if (!publicRecord(o) || o.snapshotDocId !== doc.id || o.snapshotId !== s.snapshotId
          || o.timeSlice !== s.timeSlice || o.status !== s.status || o.subjectId !== s.subjectId
          || !publicRecord(docs.get(o.conceptId)) || !same(member) || !doc.occurrences.some(same)
          || seen.has(o.refId) || (o.refId === s.rootRef ? o.parentRef !== null : !seen.has(o.parentRef))) break
      seen.add(o.refId)
      if (o.refId === s.rootRef) continue
      const r = byId.get(o.evidenceId)
      const plan = s.timeSlice === 'future' || s.status === 'cancelled'
      if (!r?.refId || r.kind !== (plan ? 'plan' : 'observation') || (plan && r.state !== 'yes')
          || r.conceptId !== o.conceptId || r.layer !== o.layer || r.environment === 'simulation'
          || !references.has(JSON.stringify([s.id, o.refId, r.refId]))
          || (s.timeSlice !== 'past' && s.timeSlice !== r.timeSlice)
          || o.label !== partLabel(r)) break
      parts.push(annotate(o, r))
      if (r.at > latest) latest = r.at
    }
    if (parts.length !== s.occurrences.length - 1 || !seen.has(s.rootRef) || latest !== s.evidenceAt) continue
    const top = components.get(s.rootRef)
    if (!validEvidenceParts(s.capabilitySubject, top.conceptId, top.layer, s.timeSlice, parts.map(p => {
      const o = components.get(p.refId)
      return {key:o.role, refId:o.refId, parentKey:o.parentRef === s.rootRef ? null : o.parentRef, e:byId.get(o.evidenceId)}
    }))) continue
    out.push(...parts)
  }
  return out
}

const wikiCollections = { nodes: 'id', edges: 'id', snapshots: 'snapshotId', occurrences: 'refId', referenceEdges: 'id' }
const forbidden = /^(?:prohibit(?:ed|ion)?|forbid(?:den)?|memory[ _-]?forbid|do[ _-]?not[ _-]?remember|tombstone[ds]?|never|deleted|private|secret)$/i
const restricted = value => typeof value === 'string' && forbidden.test(value.normalize('NFKC').trim())
const marked = item => isProhibitedRecord(item) || Object.entries(item).some(([k, v]) =>
  restricted(v) || (restricted(k) && v && !(Array.isArray(v) && !v.length)))
const object = item => item && typeof item === 'object' && !Array.isArray(item)

function wikiVisible(item, workspace, depth = 0) {
  if (depth > 12 || !object(item) || !publicRecord(item) || marked(item) ||
      (item.wikiWorkspace != null && item.wikiWorkspace !== workspace) ||
      (item.workspace != null && item.workspace !== workspace)) return false
  return item.provenance == null || wikiVisible(item.provenance, workspace, depth + 1)
}

// Apply the ordinary agent rules before reading proofs. Compare against the
// original rows too: scope filtering can remove a nested child from BOTH copies
// of a snapshot, leaving an apparently complete but smaller tree.
function wikiPublicRows(graph, workspace) {
  const bans = []
  for (const entry of graph.membrainLog ?? []) {
    if (!object(entry) || !(marked(entry) || (object(entry.provenance) && marked(entry.provenance)))) continue
    bans.push(entry)
    for (const list of [entry.added, entry.removed, entry.changes]) {
      if (Array.isArray(list)) for (const change of list) {
        bans.push(change?.key, change?.record, change?.before, change?.after)
      }
    }
  }
  const scoped = graphForAgent(bans.length ? { ...graph, prohibitions: [...(graph.prohibitions ?? []), ...bans] } : graph, null)
  const visible = item => wikiVisible(item, workspace)
  const clean = {}
  const hiddenHistory = new Set()
  for (const [name, key] of Object.entries(wikiCollections)) {
    const originals = new Map()
    for (const row of graph[name]) {
      const id = row[key]
      originals.set(id, originals.has(id) ? null : row)
    }
    // Retain original positions for validation only. Only scoped,
    // materialized edges can be used for annotations or leave the bridge.
    clean[name] = scoped[name].filter(item => {
      const raw = originals.get(item[key])
      if (!raw || typeof item[key] !== 'string' || !visible(raw) ||
          (raw.capability != null && (!visible(raw.capability) || !visible(raw.capability.record)))) return false
      // These extra dependencies do not belong to a capability document.
      if (raw.targetId != null || raw.aboutConceptId != null || raw.partId != null) return false
      return ['occurrences', 'referenceEdges'].every(field => raw[field] == null ||
        (Array.isArray(raw[field]) && (field === 'referenceEdges' || raw[field].length === item[field]?.length) &&
          raw[field].every(r => {
            if (visible(r)) return true
            if (field !== 'referenceEdges' || !timeRelation(r?.relation) || !raw.continuesFrom) return false
            // One private copy suppresses all incoming history, even when
            // the corresponding materialized row has no scope marker.
            hiddenHistory.add(raw.id)
            return true
          })))
    }).map(item => item.referenceEdges ? { ...item, referenceEdges: originals.get(item[key]).referenceEdges } : item)
  }
  if (hiddenHistory.size) clean.referenceEdges = clean.referenceEdges.filter(e =>
    !timeRelation(e.relation) || !hiddenHistory.has(e.declaredBy))
  return clean
}

const sameFields = (a, b, keys) => keys.every(key => a[key] === b[key])
const consistent = (copy, row, keys) => keys.every(k => !Object.hasOwn(copy, k) || copy[k] === row[k])
const memberKeys = ['refId', 'parentRef', 'conceptId', 'layer', 'label', 'order', 'role', 'relation', 'evidenceId']
const linkKeys = ['sourceRef', 'relation', 'targetRef']
function counts(rows, key) {
  const result = new Map()
  for (const row of rows) result.set(row[key], (result.get(row[key]) ?? 0) + 1)
  return result
}

function completeWikiFrames(raw, rows, docs) {
  const occurrences = new Map(rows.occurrences.map(o => [o.refId, o]))
  const references = new Map(rows.referenceEdges.map(e => [e.id, e]))
  const bySnapshot = counts(raw.occurrences, 'snapshotId')
  const byDoc = counts(raw.occurrences, 'snapshotDocId')
  const declared = counts(raw.referenceEdges, 'declaredBy')
  const snapshots = counts(raw.snapshots, 'id')
  const frames = new Map()
  for (const s of rows.snapshots) {
    const doc = docs.get(s.id)
    if (doc?.type !== 'composite_snapshot' || snapshots.get(s.id) !== 1 || doc.snapshotStatus !== s.status ||
        !sameFields(s, doc, ['snapshotId', 'subjectId', 'rootRef', 'timeSlice', 'continuesFrom', 'wikiWorkspace',
          'capabilitySubject', 'evidenceAt']) || ![s, doc].every(d => Array.isArray(d.occurrences) && Array.isArray(d.referenceEdges)) ||
        s.occurrences.length < 1 || s.occurrences.length > maxParts + 1 || s.occurrences.length !== doc.occurrences.length ||
        bySnapshot.get(s.snapshotId) !== s.occurrences.length || byDoc.get(s.id) !== s.occurrences.length ||
        s.referenceEdges.length !== doc.referenceEdges.length || s.referenceEdges.length > maxSystemLinks ||
        (declared.get(s.id) ?? 0) !== s.referenceEdges.length) continue
    const seen = new Set()
    const members = []
    for (const [i, nested] of s.occurrences.entries()) {
      const o = occurrences.get(nested.refId), concept = docs.get(o?.conceptId)
      if (!o || seen.has(o.refId) || o.snapshotDocId !== s.id || o.relation !== 'contains' || o.order !== (i + 1) * 10 ||
          (i === 0 ? o.refId !== s.rootRef || o.parentRef !== null : !seen.has(o.parentRef)) ||
          !['physical', 'virtual'].includes(o.layer) || concept?.type !== 'canonical_concept' || concept.snapshotId ||
          concept.capability || concept.about != null || !sameFields(o, s, ['subjectId', 'snapshotId', 'timeSlice', 'status']) ||
          ![nested, doc.occurrences[i]].every(copy => sameFields(o, copy, memberKeys) &&
            consistent(copy, o, ['snapshotDocId', 'subjectId', 'snapshotId', 'timeSlice', 'status']))) break
      members.push(o)
      seen.add(o.refId)
    }
    if (members.length !== s.occurrences.length || members[0].role != null || members[0].evidenceId != null) continue
    const links = []
    const valid = s.referenceEdges.every((nested, i) => {
      const e = references.get(s.id + '.reference.' + i)
      if (!sameFields(nested, doc.referenceEdges[i], linkKeys)) return false
      const incoming = timeRelation(nested.relation)
      if (incoming) {
        if (!s.capabilitySubject || !s.continuesFrom || seen.has(nested.sourceRef) || !seen.has(nested.targetRef)) return false
      } else if (nested.relation !== 'refers_to' && !partRelation(nested.relation)) return false
      if (!e) return incoming
      if (e.declaredBy !== s.id || !sameFields(e, nested, linkKeys) ||
          ![nested, doc.referenceEdges[i]].every(copy => consistent(copy, e, ['id', 'declaredBy']))) return false
      links.push(e)
      return true
    })
    if (valid) frames.set(s.snapshotId, { s, members, links })
  }
  // Standalone observations are unique per source. Whole systems still
  // have at most one live composition and one plan across all sources.
  // Historical backfills are independent and need no inferred order.
  const active = new Map()
  for (const [id, { s }] of frames) {
    if (s.timeSlice === 'past' || typeof s.subjectId !== 'string') continue
    const key = capabilitySnapshotKey(s, docs.get(s.id))
    if (active.has(key)) {
      frames.delete(active.get(key))
      frames.delete(id)
    } else active.set(key, id)
  }
  return frames
}

const systemName = value => matches(value, token)
const wikiName = value => systemName(value) && !/[a-f0-9]{16}/.test(value)
const displayProof = record => matches(record.version, /^[a-f0-9]{7,40}$/) ? { ...record, version: 'unversioned' } : record

function wikiRecords(rows, docs, frames, root, workspace) {
  const about = new Map(rows.edges.map(e => [e.id, e]))
  const { records } = capabilityView(rows, { root, workspace })
  return records.filter(r => {
    const doc = docs.get(r.id), concept = docs.get(r.conceptId)
    if (![r.provider, r.target, r.feature].every(wikiName) || r.environment === 'simulation' ||
        about.get(r.id + '.about')?.declaredBy !== r.id || concept.about != null || concept.capability || concept.snapshotId) return false
    if (!r.refId) return !doc.occurrences?.length && !doc.referenceEdges?.length && doc.continuesFrom == null
    const frame = frames.get(r.snapshotId)
    return frame && !frame.s.capabilitySubject && !frame.links.length && frame.members.length === 1 &&
      frame.members[0].label === proofLabel(r) && (frame.s.evidenceAt == null || frame.s.evidenceAt === r.at)
  })
}

// System IDs commit to the checkout, root, original slice, ordered roles,
// ancestry, proof revisions and any explicit links between parts. Retiring
// a snapshot changes its live columns but preserves the ID issued at capture.
function validSystemFrame({ s, members, links }, proofs, annotated, workspace, validName) {
  const [top, ...children] = members
  if (!validName(s.capabilitySubject) || !matches(top.conceptId, /^system\./) || !validName(top.conceptId.slice(7)) ||
      s.wikiWorkspace !== workspace || s.subjectId !== systemIdentity(s.capabilitySubject, workspace) ||
      top.label !== s.capabilitySubject || !children.length || !iso(s.evidenceAt)) return false
  const plan = s.timeSlice === 'future' || s.status === 'cancelled'
  if (!validPair(plan ? 'plan' : 'observation', s.timeSlice, s.status)) return false
  const slice = s.status === 'superseded' ? 'present' : s.status === 'cancelled' ? 'future' : s.timeSlice
  const roles = new Map([[s.rootRef, null]])
  const parts = []
  for (const o of children) {
    const e = proofs.get(o.evidenceId)
    if (!validName(o.role) || o.refId !== s.rootRef + '.' + o.role || !e || !annotated.has(o.refId) ||
        (s.timeSlice !== 'past' && e.stale) || (!plan && e.timeSlice === 'future')) return false
    parts.push({ key: o.role, parentKey: roles.get(o.parentRef), e })
    roles.set(o.refId, o.role)
  }
  const local = links.filter(e => partRelation(e.relation))
  const relations = relationTuples(parts, local.map(e => ({
    sourceRole: roles.get(e.sourceRef), relation: e.relation, targetRole: roles.get(e.targetRef),
  })))
  // Explicit links occupy the canonical suffix, even when time links are hidden.
  if (!relations || !relations.every(([source, relation, target], i) => {
    const edge = s.referenceEdges[s.referenceEdges.length - relations.length + i]
    return roles.get(edge.sourceRef) === source && edge.relation === relation && roles.get(edge.targetRef) === target
  })) return false
  const key = systemKey(s.subjectId, top.conceptId, top.layer, slice, parts, relations)
  if (s.id !== 'capability-system.' + key || s.snapshotId !== s.subjectId + '@' + key || s.rootRef !== 'system.' + key) return false
  // readerAnnotations already verified one matching proof link per child.
  const proofLinks = links.filter(e => e.relation === 'refers_to')
  return proofLinks.length === children.length
}

// A valid present can survive a hidden predecessor. In that case drop both
// the pointer and the entire set of incoming links, including their IDs.
function wikiHistory({ s, members, links }, selected, proofs) {
  const prior = selected.get(s.continuesFrom)
  if (!prior || links.length !== s.referenceEdges.length || prior.s.subjectId !== s.subjectId || prior.s.snapshotId === s.snapshotId ||
      prior.members[0].conceptId !== members[0].conceptId || s.status === 'historical') return null
  if (!s.capabilitySubject) {
    const before = proofs.get(prior.s.id), after = proofs.get(s.id)
    return before.kind === after.kind && before.source === after.source &&
      before.status === 'superseded' && before.at < after.at ? [] : null
  }
  if (!['historical', 'observed', 'superseded'].includes(prior.s.status) ||
      (!['planned', 'cancelled'].includes(s.status) && (prior.s.timeSlice !== 'past' || prior.s.evidenceAt >= s.evidenceAt))) return null
  const old = new Map(prior.members.map(o => [o.role, o]))
  const incoming = links.filter(e => timeRelation(e.relation))
  const shared = members.filter(o => old.has(o.role))
  if (shared.length !== incoming.length) return null
  for (const member of shared) {
    const previous = old.get(member.role)
    const relation = member === members[0] ? 'continues_as' :
      revisionRelation(proofs.get(previous.evidenceId), proofs.get(member.evidenceId))
    if (!incoming.some(e => e.sourceRef === previous.refId && e.targetRef === member.refId && e.relation === relation)) return null
  }
  return incoming
}

function renderWikiFrames(selected, proofs, annotations) {
  const result = { schemaVersion: 3, readerOnly: true, mapV2: true,
    nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [], readerEvidence: [] }
  const nodes = new Map()
  const refIds = new Set([...selected.values()].flatMap(frame => frame.members.map(o => o.refId)))
  const labelsByRef = new Map()
  for (const frame of selected.values()) {
    const { s, members, links } = frame
    const { id, subjectId, snapshotId, rootRef, timeSlice, status } = s
    const history = wikiHistory(frame, selected, proofs)
    const occurrences = members.map(o => {
      const { refId, conceptId, parentRef, layer, order, relation } = o
      const proof = proofs.get(o.evidenceId ?? id)
      if (proof) {
        // Only display fields already validated by wikiRecords. The reader
        // must not have to split a translated label to identify an engine.
        const { provider, target, feature, version } = displayProof(proof)
        labelsByRef.set(refId, { provider, target, feature, version })
      }
      const labelFor = parentRef ? partLabel : proofLabel
      const label = proof ? labelFor(displayProof(proof)) : s.capabilitySubject
      nodes.set(conceptId, { id: conceptId, type: 'canonical_concept', label: conceptId.split('.')[1] })
      if (proof && !nodes.has(proof.id)) {
        // Consumed proofs remain addressable through evidenceId and their
        // about edge, without becoming an extra top-level topic.
        nodes.set(proof.id, { id: proof.id, type: 'composite_snapshot', about: conceptId, label: proofLabel(displayProof(proof)) })
        result.edges.push({ id: proof.id + '.about', source: proof.id, target: conceptId, relation: 'about', declaredBy: proof.id })
      }
      const member = { refId, conceptId, parentRef, layer, order, relation, label,
        ...(parentRef ? { role: o.role, evidenceId: proof.id } : {}) }
      result.occurrences.push({ ...member, subjectId, snapshotId, snapshotDocId: id, timeSlice, status })
      return member
    })
    const referenceEdges = []
    for (const e of links) {
      if (!refIds.has(e.sourceRef) || !refIds.has(e.targetRef) || (timeRelation(e.relation) && !history)) continue
      const edge = { sourceRef: e.sourceRef, targetRef: e.targetRef, relation: e.relation }
      referenceEdges.push(edge)
      result.referenceEdges.push({ id: e.id, declaredBy: id, ...edge })
    }
    const snapshot = { id, subjectId, snapshotId, rootRef, timeSlice, label: occurrences[0].label, layer: occurrences[0].layer,
      evidenceAt: s.capabilitySubject ? s.evidenceAt : proofs.get(id).at, continuesFrom: history ? s.continuesFrom : null,
      occurrences, referenceEdges }
    result.snapshots.push({ ...snapshot, status })
    nodes.set(id, { ...nodes.get(id), ...snapshot, type: 'composite_snapshot', snapshotStatus: status })
  }
  result.nodes = [...nodes.values()]
  result.readerEvidence = annotations.filter(a => refIds.has(a.refId)).map(a => ({ ...a, ...labelsByRef.get(a.refId) }))
  return result
}

// Only compare complete public systems. completeWikiFrames excluded competing
// live frames, and standalone proofs have no component roles. Compare the
// verified evidence, since the displayed versions can be redacted.
function compareWikiPlans({ snapshots, readerEvidence }, proofs) {
  const current = new Map()
  const statusByRef = new Map()
  for (const s of snapshots) {
    if (s.timeSlice === 'present' && s.status === 'observed' && !proofs.has(s.id)) current.set(s.subjectId, s)
  }
  for (const plan of snapshots) {
    if (plan.timeSlice !== 'future' || plan.status !== 'planned' || proofs.has(plan.id)) continue
    // Missing evidence is not a negative finding. Keep the comparison
    // summary absent until there is a comparable, later public frame.
    const parts = plan.occurrences.slice(1)
    for (const part of parts) statusByRef.set(part.refId, 'unobserved')
    const observed = current.get(plan.subjectId)
    if (!observed || observed.evidenceAt <= plan.evidenceAt ||
        !sameFields(plan.occurrences[0], observed.occurrences[0], ['conceptId', 'layer'])) continue

    // Parents precede children. A child can only match through the exact
    // already matched path, even when several roles share the same proof.
    const roles = new Map(observed.occurrences.slice(1).map(o => [o.role, o]))
    const paired = new Map([[plan.rootRef, observed.rootRef]])
    for (const part of parts) {
      const actual = roles.get(part.role)
      if (!actual || actual.parentRef !== paired.get(part.parentRef)) continue
      const wanted = proofs.get(part.evidenceId), measured = proofs.get(actual.evidenceId)
      if (wanted.kind !== 'plan' || measured.kind !== 'observation' || wanted.state !== 'yes' ||
          measured.at <= plan.evidenceAt || !sameFields(wanted, measured, fields) ||
          (measured.aspect === 'execution' && measured.source !== 'runtime')) continue
      if (measured.state === 'no') statusByRef.set(part.refId, 'verified_absent')
      if (measured.state !== 'yes') continue
      paired.set(part.refId, actual.refId)
      statusByRef.set(part.refId, 'matched')
    }
    const relations = plan.referenceEdges.filter(e => partRelation(e.relation))
    const matchedRelations = relations.filter(e => observed.referenceEdges.some(o =>
      o.relation === e.relation && o.sourceRef === paired.get(e.sourceRef) && o.targetRef === paired.get(e.targetRef)))
    plan.planComparison = { observedAt: observed.evidenceAt, matched: paired.size - 1, total: plan.occurrences.length - 1,
      relationsMatched: matchedRelations.length, relationsTotal: relations.length }
  }
  // Each checked reference identifies one role under one plan root. Mark
  // only fresh public annotations, never a shared proof or its other uses.
  for (const entry of readerEvidence) {
    const status = statusByRef.get(entry.refId)
    if (status) entry.planStatus = status
    if (status === 'matched') entry.planMatch = true
  }
}

// Only the opt-in GET route calls this adapter. Its workspace comes from
// the bridge checkout, never from a request parameter or the first DB row.
export function projectWikiReaderGraph(graph, { root = ROOT } = {}) {
  if (graph?.schemaVersion !== 1 || !Array.isArray(graph.wikiWorkspaces) ||
      !graph.wikiWorkspaces.every(w => matches(w, sha))) bad()
  const workspace = capabilityWorkspace(root)
  const selected = new Map()
  if (!graph.wikiWorkspaces.includes(workspace) || !publicRecord(graph) || isProhibitedRecord(graph))
    return renderWikiFrames(selected, new Map(), [])
  if (!Object.keys(wikiCollections).every(name => Array.isArray(graph[name]) && graph[name].every(object)) ||
      ['prohibitions', 'tombstones', 'doNotRemember', 'forbidRules', 'membrainLog'].some(k => graph[k] != null && !Array.isArray(graph[k]))) bad()
  const rows = wikiPublicRows(graph, workspace)
  const docs = new Map(rows.nodes.map(n => [n.id, n]))
  const frames = completeWikiFrames(graph, rows, docs)
  const records = wikiRecords(rows, docs, frames, root, workspace)
  const proofs = new Map(records.filter(r => r.refId).map(r => [r.id, r]))
  const annotations = readerAnnotations(rows, workspace, records)
  const annotated = new Set(annotations.map(a => a.refId))
  const used = new Set()
  for (const [id, frame] of frames) {
    if (!validSystemFrame(frame, proofs, annotated, workspace, wikiName)) continue
    selected.set(id, frame)
    // A retired composition may still hold a live observation. Only a present
    // composition can stand in for that observation's separate entry.
    for (const { evidenceId } of frame.members.slice(1)) {
      if (frame.s.timeSlice === 'present' || proofs.get(evidenceId).timeSlice !== 'present') used.add(evidenceId)
    }
  }
  // Preserve a proof's full timeline if any revision stands on its own.
  // Another source observing the same subject has a separate timeline.
  const standalone = Map.groupBy([...proofs.values()].filter(r => !used.has(r.id) && !r.stale), r => r.subjectId)
  for (const r of proofs.values()) {
    if (!r.stale && standalone.get(r.subjectId)?.some(e => e.kind !== r.kind || e.source === r.source))
      selected.set(r.snapshotId, frames.get(r.snapshotId))
  }
  const result = renderWikiFrames(selected, proofs, annotations)
  compareWikiPlans(result, proofs)
  // Only the verified public proofs above can signal a lost source. A generic
  // inspection can describe other providers or states our file probe cannot emit.
  if (records.some(r => {
    if (!r.stale || r.kind !== 'observation' || r.timeSlice !== 'present' || r.status !== 'observed' ||
        r.version !== 'checkout' || r.layer !== 'virtual' || r.state === 'no') return false
    return r.source === 'manifest' || (r.source === 'inspection' && r.target === 'workspace-settings' &&
      settingsProvider(r.provider))
  })) result.readerNeedsRecheck = true
  return result
}

// The system reader treats a superseded composition as a former observation.
// Close a dependent plan as plan history, keeping its original basis and links.
function retireComposition(changes, frame) {
  const status = frame.timeSlice === 'future' ? 'cancelled' : 'superseded'
  const patch = (collection, key, field = 'status') => changes.push({ collection, key,
    before: { timeSlice: frame.timeSlice, [field]: frame.status }, after: { timeSlice: 'past', [field]: status } })
  patch('nodes', frame.id, 'snapshotStatus')
  patch('snapshots', frame.snapshotId)
  for (const o of frame.occurrences) patch('occurrences', o.refId)
}

function dependentPlans(graph, workspace, records, obsolete) {
  const depends = s => s.timeSlice === 'future' && s.status === 'planned' && s.wikiWorkspace === workspace &&
    s.capabilitySubject && s.occurrences.some(o => obsolete.has(o.evidenceId))
  if (!obsolete.size || !publicRecord(graph) || isProhibitedRecord(graph) || !graph.snapshots.some(depends)) return []
  // Validate the whole public composition, including the embedded copies and
  // proof links. A hidden member cannot authorize a write to the other rows.
  const rows = wikiPublicRows(graph, workspace)
  const docs = new Map(rows.nodes.map(n => [n.id, n]))
  const frames = completeWikiFrames(graph, rows, docs)
  const about = new Set(rows.edges.filter(e => e.id === e.declaredBy + '.about').map(e => e.declaredBy))
  const plans = []
  for (const e of records) {
    if (e.kind !== 'plan' || !frames.has(e.snapshotId) || !about.has(e.id)) continue
    // Older stores may still have an open composition bound to a past proof.
    // Validate its original future binding locally. Never reopen that proof.
    plans.push({ ...e, timeSlice: docs.get(e.id).capability.record.timeSlice })
  }
  const proofs = new Map(plans.map(e => [e.id, e]))
  const annotated = new Set(readerAnnotations(rows, workspace, plans).map(a => a.refId))
  // A valid stored role can be unsuitable as a wiki display name.
  return [...frames.values()].filter(frame => depends(frame.s) && validSystemFrame(frame, proofs, annotated, workspace, systemName))
    .map(frame => frame.s)
}

// A later observation supersedes an observation of the same subject only. It does
// not delete a plan or rewrite what the manual said. Backfills never displace now.
export function planCapabilityChange(graph, input, workspace = capabilityWorkspace()) {
  const record = validateCapability(input, { allowObservation: true })
  if (!matches(workspace, sha)) bad()
  const origin = measuredIn.get(input)
  if (origin && origin !== workspace) bad('CAPABILITY_UNAVAILABLE', 409)
  if (!origin && (hasCounts(record) || turnAspect(record) || (record.target === 'codex-wiki-hooks' &&
      record.kind === 'observation' && record.feature === 'hooks'))) bad('CAPABILITY_PROBE_REQUIRED', 403)
  const { feature, layer, kind, timeSlice, state, at } = record
  const conceptId = conceptOf(feature), subjectId = identity(record, workspace)
  const key = evidenceKey(subjectId, record)
  const id = evidencePrefix + key
  const existing = capabilityView(graph, { workspace }).records
  const visibleIds = new Set(existing.map(r => r.id))
  const sameSeries = r => r?.kind === kind && record.source === r.source
  if (graph.nodes.some(n => (n.id === id || (n.id?.startsWith(evidencePrefix) && n.subjectId === subjectId &&
      sameSeries(n.capability?.record) && n.timeSlice === timeSlice)) && !visibleIds.has(n.id))) bad('CAPABILITY_UNAVAILABLE', 409)
  if (existing.some(r => r.id === id)) return { unchanged: true, id, subjectId }
  const old = timeSlice === 'past' ? [] : existing.filter(r => r.subjectId === subjectId && sameSeries(r) && r.timeSlice === timeSlice)
  if (old.length > 1 || old.some(r => r.at >= at)) bad('CAPABILITY_OUT_OF_ORDER', 409)
  const prior = old[0]
  const changes = [], added = []
  const add = (collection, key, record) => added.push({ collection, key, record })
  const patch = (collection, key, before) => changes.push({ collection, key, before,
    after: { timeSlice: 'past', [collection === 'nodes' && before.snapshotStatus ? 'snapshotStatus' : 'status']: 'superseded' } })
  const concept = graph.nodes.find(n => n.id === conceptId)
  if (concept && (concept.type !== 'canonical_concept' || !graphForAgent(graph, null).nodes.some(n => n.id === conceptId))) bad('CAPABILITY_UNAVAILABLE', 409)
  if (!concept) add('nodes', conceptId, node(conceptId, 'canonical_concept', feature, feature + ' 기능의 개념'))
  if (prior) {
    const before = { timeSlice: prior.timeSlice, status: prior.status }
    if (prior.snapshotId) {
      patch('nodes', prior.id, { timeSlice: prior.timeSlice, snapshotStatus: prior.status })
      patch('snapshots', prior.snapshotId, before)
      patch('occurrences', prior.refId, before)
      if (kind === 'plan') {
        for (const frame of dependentPlans(graph, workspace, existing, new Set([prior.id]))) retireComposition(changes, frame)
      }
    } else patch('nodes', prior.id, before)
  }
  const actual = occurrenceKind(kind)
  const label = proofLabel(record)
  const body = [label, outcomes[state], at].join(' · ')
  const doc = { ...node(id, actual ? 'composite_snapshot' : 'source_statement', label, body),
    about: conceptId, subjectId, timeSlice, capability: { schema: 1, workspace, record } }
  add('nodes', id, doc)
  const edge = { id: id + '.about', source: id, target: conceptId, relation: 'about', declaredBy: id }
  add('edges', edge.id, edge)
  if (!actual) {
    doc.status = timeSlice === 'past' ? 'historical' : 'documented'
    doc.layer = 'virtual'
  } else {
    const status = timeSlice === 'past' ? 'historical' : kind === 'plan' ? 'planned' : 'observed'
    const snapshotId = subjectId + '@' + key, rootRef = 'occ.' + key
    const continuesFrom = prior?.snapshotId ?? null
    const occurrence = { refId: rootRef, conceptId, parentRef: null, relation: 'contains', layer, label, order: 10 }
    Object.assign(doc, { snapshotId, snapshotStatus: status, rootRef, continuesFrom, occurrences: [occurrence] })
    add('snapshots', snapshotId, { id, snapshotId, subjectId, timeSlice, status, rootRef, continuesFrom,
      label, sourcePath: doc.path, occurrences: [occurrence], referenceEdges: [] })
    add('occurrences', rootRef, { ...occurrence, snapshotId, subjectId, timeSlice, status, snapshotDocId: id })
  }
  return { id, changes, added, subjectId, snapshotId: doc.snapshotId ?? null }
}

// Stage fresh measurements against copies of the affected collections. Nothing
// reaches the database until the composition and every proof pass together.
function planObservedParts(graph, input, root, workspace) {
  if (!['present','past'].includes(input.timeSlice)) bad()
  const fields={nodes:'id',edges:'id',snapshots:'snapshotId',occurrences:'refId',referenceEdges:'id'}
  const staged={...graph}
  for(const name of Object.keys(fields)) staged[name]=[...graph[name]]
  const changes=[], added=[], seen=new Map()
  const parts=input.parts.map(part=>{
    if (!part || !Object.hasOwn(part,'observation')) return part
    const observation=part.observation
    if (Object.hasOwn(part,'evidenceId') || observation?.kind!=='observation' || observation.timeSlice!==input.timeSlice ||
        observation.environment==='simulation') bad()
    const proof=planCapabilityChange(staged,observation,workspace)
    // The same evidence may have multiple roles. Competing revisions of the
    // same scoped fact do not describe one instant.
    const series=observationSeries(proof.subjectId,observation.source)
    const previous=seen.get(series)
    if (previous && previous!==proof.id) bad('CAPABILITY_UNAVAILABLE',409)
    seen.set(series,proof.id)
    if (!proof.unchanged) {
      for (const change of proof.changes) {
        const rows=staged[change.collection]
        const index=rows.findIndex(r=>r[fields[change.collection]]===change.key)
        if (index<0) bad('CAPABILITY_UNAVAILABLE',409)
        rows[index]={...rows[index],...change.after}
        changes.push(change)
      }
      for(const item of proof.added) {
        staged[item.collection].push(item.record)
        added.push(item)
      }
    }
    return {key:part.key,parentKey:part.parentKey,evidenceId:proof.id}
  })
  const frame=planCapabilitySnapshot(staged,{...input,parts},{root})
  if (frame.unchanged) {
    if (added.length) bad('CAPABILITY_UNAVAILABLE',409)
    return frame
  }
  return {...frame,changes:[...changes,...frame.changes],added:[...added,...frame.added]}
}

// The subject is explicitly named by the host. Matching a concept, a provider
// or a version is never enough to infer that two systems are the same one.
// Proofs retain their narrower identities for conflict checking and freshness.
export function planCapabilitySnapshot(graph, input, {root=ROOT}={}) {
  const {subject,concept,layer,timeSlice,parts,relations=[]}=input??{}
  if (![subject,concept].every(s=>matches(s,token)) || !['physical','virtual'].includes(layer) ||
      !['present','future','past'].includes(timeSlice) || !Array.isArray(parts) || !parts.length || parts.length>maxParts ||
      !Array.isArray(relations) || relations.length>maxPartRelations || Array.from(parts).some(p=>!object(p))) bad()
  const workspace=capabilityWorkspace(root)
  if (relations.length && (!publicRecord(graph) || isProhibitedRecord(graph) || !wikiVisible(input,workspace) ||
      parts.some(p=>!wikiVisible(p,workspace)))) bad('CAPABILITY_UNAVAILABLE',409)
  if(parts.some(p=>p && Object.hasOwn(p,'observation'))) return planObservedParts(graph,input,root,workspace)
  const subjectId=systemIdentity(subject, workspace)
  const conceptId='system.'+concept
  // For explicit relations both endpoints must survive the public reader's
  // checks, including the original, unfiltered copies of their proof rows.
  const safe=relations.length?wikiPublicRows(graph,workspace):graphForAgent(graph,null)
  const docs=relations.length?new Map(safe.nodes.map(n=>[n.id,n])):null
  const frames=docs && completeWikiFrames(graph,safe,docs)
  const evidence=frames?wikiRecords(safe,docs,frames,root,workspace):capabilityView(graph,{root,workspace}).records
  const records=new Map(evidence.map(r=>[r.id,r]))
  const seen=new Set()
  const selected=parts.map(p=>{
    if (!p || !matches(p.key,token) || seen.has(p.key) || (p.parentKey!=null && !seen.has(p.parentKey)) ||
        !matches(p.evidenceId,/^capability-evidence\.[a-f0-9]{32}$/)) bad()
    const e=records.get(p.evidenceId)
    if (!e || e.stale || (timeSlice==='future' && e.state!=='yes') || e.timeSlice!==timeSlice || e.environment==='simulation' ||
        e.kind!==(timeSlice==='future'?'plan':'observation')) bad('CAPABILITY_UNAVAILABLE',409)
    seen.add(p.key)
    return {key:p.key,parentKey:p.parentKey??null,e}
  })
  if (!validEvidenceParts(subject,conceptId,layer,timeSlice,selected)) bad()
  const tuples=relationTuples(selected,relations)
  if (!tuples) bad()
  const existing=graph.snapshots.filter(s=>s.subjectId===subjectId)
  if (existing.some(s=>s.wikiWorkspace!==workspace || s.capabilitySubject!==subject ||
      !safe.snapshots.some(row=>row.snapshotId===s.snapshotId && publicRecord(row)) ||
      !safe.occurrences.some(o=>o.refId===s.rootRef && o.conceptId===conceptId && publicRecord(o)))) bad('CAPABILITY_UNAVAILABLE',409)
  const at=selected.map(p=>p.e.at).sort().at(-1)
  const key=systemKey(subjectId,conceptId,layer,timeSlice,selected,tuples)
  const id='capability-system.'+key, snapshotId=subjectId+'@'+key
  const same=existing.find(s=>s.snapshotId===snapshotId && s.timeSlice===timeSlice && s.status!=='cancelled')
  if (same) {
    if (input.continuesFrom!==undefined && same.continuesFrom!==input.continuesFrom) bad('CAPABILITY_UNAVAILABLE',409)
    if (frames) {
      const frame=frames.get(snapshotId)
      const annotated=new Set(readerAnnotations(safe,workspace,evidence).map(a=>a.refId))
      if (!frame || !validSystemFrame(frame,records,annotated,workspace,systemName)) bad('CAPABILITY_UNAVAILABLE',409)
    } else {
      // A legacy key cannot authenticate a relation added to any copy later.
      const explicit=e=>partRelation(e?.relation)
      if (same.referenceEdges?.some(explicit) || graph.nodes.find(n=>n.id===id)?.referenceEdges?.some(explicit) ||
          graph.referenceEdges.some(e=>e.declaredBy===id && explicit(e))) bad('CAPABILITY_UNAVAILABLE',409)
    }
    return {unchanged:true,id,subjectId,snapshotId}
  }
  const active=existing.filter(s=>s.timeSlice==='present')
  if (active.length>1 || existing.some(s=>s.snapshotId===snapshotId)) bad('CAPABILITY_UNAVAILABLE',409)
  const changes=[], added=[]
  const pending=existing.filter(s=>s.timeSlice==='future')
  if (timeSlice==='future' && pending.length) {
    // Repair an older writer's blocked slot only on an explicit replan with
    // a verified superseded proof. Missing or hidden parts cannot release it.
    if (pending.length!==1) bad('CAPABILITY_UNAVAILABLE',409)
    const obsolete=new Set(pending[0].occurrences.map(o=>records.get(o.evidenceId))
      .filter(e=>e?.kind==='plan' && e.status==='superseded').map(e=>e.id))
    const closing=dependentPlans(graph,workspace,records.values(),obsolete)
    if (!closing.some(s=>s.snapshotId===pending[0].snapshotId)) bad('CAPABILITY_UNAVAILABLE',409)
    for (const frame of closing) retireComposition(changes,frame)
  }
  // A backfilled snapshot has no implied successor. Only an explicit edge can
  // connect the first measured present to a previously registered past.
  let prior=timeSlice==='past'?null:active[0]
  if (input.continuesFrom!==undefined) {
    const requested=existing.find(s=>s.snapshotId===input.continuesFrom)
    if (!requested || timeSlice!=='present' || (prior ? requested!==prior :
        requested.timeSlice!=='past' || !['historical','superseded'].includes(requested.status))) bad('CAPABILITY_UNAVAILABLE',409)
    prior=requested
  }
  if (timeSlice==='present' && prior && prior.evidenceAt>=at) bad('CAPABILITY_OUT_OF_ORDER',409)
  const add=(collection,key,record)=>added.push({collection,key,record})
  const conceptNode=graph.nodes.find(n=>n.id===conceptId)
  if (conceptNode && (conceptNode.type!=='canonical_concept' || !safe.nodes.some(n=>n.id===conceptId && publicRecord(n))))
    bad('CAPABILITY_UNAVAILABLE',409)
  if (!conceptNode) add('nodes',conceptId,node(conceptId,'canonical_concept',concept,concept+' 구성의 개념'))
  if (timeSlice==='present') {
    if (prior?.timeSlice==='present') retireComposition(changes,prior)
    // Confirming a revision invalidates other public compositions that still
    // depend on that exact old observation. It tells us nothing about what
    // replaced those compositions. Keep their history without copying parts.
    const selectedSeries=new Set(selected.map(p=>observationSeries(p.e.subjectId,p.e.source)))
    const obsolete=new Set([...records.values()].filter(e=>e.kind==='observation' &&
      e.status==='superseded' && selectedSeries.has(observationSeries(e.subjectId,e.source))).map(e=>e.id))
    if (obsolete.size) for(const frame of graph.snapshots) {
      if (frame.subjectId===subjectId || frame.timeSlice!=='present' || frame.status!=='observed' ||
          frame.wikiWorkspace!==workspace || !frame.capabilitySubject || !frame.id?.startsWith('capability-system.') ||
          !frame.occurrences.some(o=>obsolete.has(o.evidenceId))) continue
      if (!safe.snapshots.some(s=>s.snapshotId===frame.snapshotId && publicRecord(s)) ||
          !safe.nodes.some(n=>n.id===frame.id && publicRecord(n)) ||
          !frame.occurrences.every(o=>safe.occurrences.some(r=>r.refId===o.refId && publicRecord(r)))) continue
      retireComposition(changes,frame)
    }
  }
  const status=timeSlice==='present'?'observed':timeSlice==='future'?'planned':'historical'
  const rootRef='system.'+key
  const occurrences=[{refId:rootRef,parentRef:null,conceptId,relation:'contains',layer,label:subject,order:10}]
  const refs=new Map(), referenceEdges=[]
  const link=(sourceRef,relation,targetRef)=>referenceEdges.push({sourceRef,relation,targetRef})
  if(prior) link(prior.rootRef,'continues_as',rootRef)
  for (const {key:role,parentKey,e} of selected){
    const refId=rootRef+'.'+role, parentRef=parentKey===null?rootRef:refs.get(parentKey)
    const label=partLabel(e)
    refs.set(role,refId)
    occurrences.push({refId,parentRef,conceptId:e.conceptId,relation:'contains',layer:e.layer,label,
      order:(occurrences.length+1)*10,role,evidenceId:e.id})
    // Containment (parentRef) does not by itself say how a feature was implemented.
    link(refId,'refers_to',e.refId)
    const previous=prior?.occurrences.find(o=>o.role===role)
    if (previous) {
      const old=records.get(previous.evidenceId)
      // Revision identifiers and capture times alone say nothing about the
      // contents of a registration file. Compare the scoped bytes as well.
      link(previous.refId,previous.conceptId!==e.conceptId?'replaced_by':revisionRelation(old,e),refId)
    }
  }
  for (const [source,relation,target] of tuples) link(refs.get(source),relation,refs.get(target))
  const label=subject+' · '+at
  const snapshot={subjectId,snapshotId,rootRef,timeSlice,continuesFrom:prior?.snapshotId??null,occurrences,referenceEdges,
    wikiWorkspace:workspace,capabilitySubject:subject,evidenceAt:at}
  const doc={...node(id,'composite_snapshot',label,label),...snapshot,snapshotStatus:status}
  add('nodes',id,doc)
  add('snapshots',snapshotId,{...snapshot,id,label,sourcePath:doc.path,status})
  for (const o of occurrences) add('occurrences',o.refId,{...o,subjectId,snapshotId,snapshotDocId:id,timeSlice,status})
  for (const [index,edge] of referenceEdges.entries()) {
    const edgeId=id+'.reference.'+index
    add('referenceEdges',edgeId,{...edge,id:edgeId,declaredBy:id})
  }
  return {id,subjectId,snapshotId,added,changes}
}
