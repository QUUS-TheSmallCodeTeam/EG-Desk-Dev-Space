import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { capabilityWorkspace, projectWikiReaderGraph } from './egdesk-ontology-capabilities.mjs'
import { isProhibitedRecord } from './egdesk-ontology-agent-scope.mjs'
import { hasSymlinkAncestorSync, isOwnedAndPrivate, isPrivateSqliteFile } from './egdesk-private-files.mjs'
import { assertPatchedSqliteRuntime } from './egdesk-sqlite-runtime.mjs'

// The bridge ships without the development plugin. Mirror its pinned profile
// and read-only open rules here. Opening an OntologyStore can create a DB.
const absolute = value => typeof value === 'string' && path.isAbsolute(value) && path.resolve(value) === value
const collections = {
  nodes: ['ontology_concepts', 'id, type, layer, source_path AS path, body'],
  edges: ['ontology_edges', 'id, source, target, relation, declared_by AS declaredBy'],
  snapshots: ['ontology_snapshots', 'snapshot_id AS snapshotId, document_id AS id, subject_id AS subjectId, time_slice AS timeSlice, status, root_ref AS rootRef, continues_from AS continuesFrom'],
  occurrences: ['ontology_occurrences', 'ref_id AS refId, concept_id AS conceptId, snapshot_id AS snapshotId, parent_ref AS parentRef, layer, relation'],
  referenceEdges: ['ontology_reference_edges', 'id, source_ref AS sourceRef, target_ref AS targetRef, relation, declared_by AS declaredBy'],
}

function publicEnvelope(graph, workspace) {
  if (graph?.schemaVersion !== 1 || !Array.isArray(graph.wikiWorkspaces) || !graph.wikiWorkspaces.includes(workspace)) return false
  for (let item = graph; item != null; item = item.provenance) {
    if (typeof item !== 'object' || Array.isArray(item) || item.scope != null || item.ownerAgentId || item.agentProfileId ||
        item.redacted || item.private || item.secret || isProhibitedRecord(item) ||
        (item.wikiWorkspace != null && item.wikiWorkspace !== workspace) ||
        (item.workspace != null && item.workspace !== workspace)) return false
  }
  return true
}

function inAppProfiles(folder, dataDir) {
  if (!dataDir) return false
  const profiles = path.resolve(dataDir, 'ontology', 'profiles')
  const relative = path.relative(fs.existsSync(profiles) ? fs.realpathSync.native(profiles) : profiles, folder)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

function privateSource(file, info) {
  if (!info.isFile() || !isOwnedAndPrivate(file, info, 0o077) ||
      !isPrivateSqliteFile(file + '-wal') || !isPrivateSqliteFile(file + '-shm') ||
      fs.lstatSync(file + '-journal', { throwIfNoEntry: false })) return null
  // An immutable open avoids creating sidecars on an idle store. A live
  // writer's committed WAL frames must participate in the read transaction.
  const wal = fs.lstatSync(file + '-wal', { throwIfNoEntry: false })
  if (!wal?.size) return new URL(`${pathToFileURL(file).href}?immutable=1`)
  // Do not open a partial WAL header or let SQLite extend a short WAL index.
  const shm = fs.lstatSync(file + '-shm', { throwIfNoEntry: false })
  return wal.size >= 32 && shm?.size >= 32 * 1024 ? file : null
}

function readPrivateDatabase(directory, name, dataDir, read) {
  if (hasSymlinkAncestorSync(directory)) return null
  const folder = fs.realpathSync.native(directory)
  const dirInfo = fs.lstatSync(folder)
  if (path.basename(folder) !== path.basename(directory) || inAppProfiles(folder, dataDir) ||
      !dirInfo.isDirectory() || !isOwnedAndPrivate(folder, dirInfo, 0o077)) return null
  const file = path.join(folder, name)
  const info = fs.lstatSync(file)
  const source = privateSource(file, info)
  if (!source) return null
  const db = new DatabaseSync(source, { readOnly: true })
  let result
  try {
    // Validation and projection must describe the same revision.
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1500; BEGIN')
    try { result = read(db) } finally { db.exec('ROLLBACK') }
  } finally { db.close() }
  // Reject a replacement or permission change during the read.
  if (!isOwnedAndPrivate(folder, dirInfo, 0o077) || !privateSource(file, info)) return null
  return result
}

// Another connection holds the lock past busy_timeout: SQLITE_BUSY (5) and
// SQLITE_LOCKED (6), with their extended codes. Everything else, damage and
// permissions included, stays an unavailable store.
const isLocked = error => error?.code === 'ERR_SQLITE_ERROR' && [5, 6].includes(error.errcode & 0xff)

function readProjection(db, root) {
  if (db.prepare('PRAGMA application_id').get().application_id !== 0x45474f4e ||
      db.prepare('PRAGMA user_version').get().user_version !== 1 ||
      !db.prepare('SELECT 1 FROM ontology_imports WHERE id=1').get()) return null
  const graph = JSON.parse(db.prepare('SELECT envelope_json FROM ontology_meta WHERE id=1').get().envelope_json)
  if (!publicEnvelope(graph, capabilityWorkspace(root))) return null
  for (const [name, [table, columns]] of Object.entries(collections)) {
    const rows = db.prepare(`SELECT position, payload_json, ${columns} FROM ${table} ORDER BY position`)
    graph[name] = []
    for (const { position, payload_json, ...fields } of rows.iterate()) {
      const item = JSON.parse(payload_json)
      if (position !== graph[name].length || Object.entries(fields).some(([key, value]) => value !== (item[key] ?? null))) return null
      graph[name].push(item)
    }
  }
  return projectWikiReaderGraph(graph, { root })
}

const activityEvents = ['guidancePrepared', 'directiveReplaced', 'delegationChecked', 'delegationConflict']
const coverageSections = ['hookEvidence', 'composition', 'design']
const indexName = '.egdesk-dev-wiki.t3-index.sqlite'

function readActivityCounts(db, scope, firstDay, lastDay) {
  // A view or virtual table could redirect the query to unrelated records.
  if (db.prepare("PRAGMA main.table_list('local_decision_daily')").get()?.type !== 'table') return null
  const totals = db.prepare(`SELECT event,
      CASE WHEN MIN(typeof(count) = 'integer' AND count > 0) THEN SUM(count) END AS total
    FROM main.local_decision_daily
    WHERE scope_hash COLLATE BINARY = ? AND utc_day BETWEEN ? AND ? AND date(utc_day) IS utc_day
      AND channel COLLATE BINARY IN ('common', 'antigravity') AND event COLLATE BINARY IN (?, ?, ?, ?)
    GROUP BY event COLLATE BINARY`)
  const counts = {}
  for (const { event, total } of totals.iterate(scope, firstDay, lastDay, ...activityEvents)) {
    if (!activityEvents.includes(event) || !Number.isSafeInteger(total) || total <= 0) return null
    counts[event] = total
  }
  return counts
}

function readCoverageCounts(db, scope, firstDay, lastDay) {
  if (db.prepare("PRAGMA main.table_list('hook_context_daily')").get()?.type !== 'table') return null
  // The writer records at least one outcome per daily channel/section row.
  // Verify each row before trusting sums, so a positive row cannot mask damage.
  const totals = db.prepare(`SELECT
      CASE WHEN section COLLATE BINARY IN (?, ?, ?) THEN section END AS section,
      MIN(CASE WHEN channel COLLATE BINARY IN ('common', 'antigravity') AND date(utc_day) IS utc_day COLLATE BINARY
        AND typeof(prepared) = 'integer' AND prepared >= 0
        AND typeof(repeated) = 'integer' AND repeated >= 0
        AND typeof(missing) = 'integer' AND missing >= 0
        AND (prepared > 0 OR repeated > 0 OR missing > 0)
        THEN 1 ELSE 0 END) AND COUNT(*) = COUNT(DISTINCT utc_day || channel) AS valid,
      SUM(prepared) AS prepared, SUM(repeated) AS repeated, SUM(missing) AS missing
    FROM main.hook_context_daily
    WHERE scope_hash COLLATE BINARY = ? AND utc_day COLLATE BINARY BETWEEN ? AND ?
    GROUP BY 1`)
  const counts = {}
  for (const { section, valid, prepared, repeated, missing } of totals.iterate(...coverageSections, scope, firstDay, lastDay)) {
    if (valid !== 1 || !coverageSections.includes(section) || !Number.isSafeInteger(prepared + repeated + missing)) return null
    counts[section] = { prepared, repeated, missing }
  }
  return counts
}

function validRouteCounts(purpose, { switchOff = 0, switchOn = 0, priority = 0, local = 0, model = 0, fallback = 0,
  attempted = 0, blocked = 0, answered = 0, unconfirmed = 0, invalidReply = 0 }) {
  // A prompt can have different outcomes across stages. A delegation has
  // just one call, and a limit can block it before any attempt.
  const hooks = switchOff + switchOn
  // With the switch off or local priority active, the hook has no decider.
  const eligible = switchOn - priority
  return Number.isSafeInteger(hooks) && hooks > 0 && hooks === local + model + fallback &&
    switchOff + priority <= local && attempted <= eligible && blocked <= eligible && model <= answered &&
    answered <= attempted && unconfirmed <= attempted && invalidReply <= attempted &&
    (purpose !== 'delegation' || answered + unconfirmed + invalidReply <= attempted)
}

function readDecisionRouteCounts(db, scope, firstDay, lastDay) {
  if (db.prepare("PRAGMA main.table_list('decision_route_daily')").get()?.type !== 'table') return null
  // Older indexes have no reply counter. Never retry a failed read of the
  // new column as a legacy query, which would hide damaged values.
  const column = db.prepare("PRAGMA main.table_xinfo('decision_route_daily')").all()
    .find(({ name }) => name.toLowerCase() === 'invalid_reply_count')
  if (column && column.hidden !== 0) return null
  const replyCount = column ? "CASE WHEN typeof(invalid_reply_count) = 'integer' THEN invalid_reply_count END" : '0'
  // Never project arbitrary index text. Keep invalid rows in the selected
  // window so an unknown key or a damaged count invalidates this summary.
  const rows = db.prepare(`SELECT
      CASE WHEN length(utc_day) = 10 AND instr(utc_day, char(0)) = 0
        AND date(utc_day) IS utc_day COLLATE BINARY THEN utc_day END AS day,
      CASE WHEN channel COLLATE BINARY IN ('common', 'antigravity') THEN channel END AS channel,
      CASE WHEN purpose COLLATE BINARY IN ('prompt', 'delegation', 'assignment') THEN purpose END AS purpose,
      CASE WHEN event COLLATE BINARY IN ('switchOff', 'switchOn', 'priority', 'local', 'model', 'fallback',
        'attempted', 'blocked', 'answered', 'unconfirmed') THEN event END AS event,
      CASE WHEN typeof(count) = 'integer' AND count > 0 THEN count END AS n,
      ${replyCount} AS invalidReply
    FROM main.decision_route_daily
    WHERE scope_hash COLLATE BINARY = ? AND utc_day COLLATE BINARY BETWEEN ? AND ?`)
  const daily = new Map()
  for (const { day, channel, purpose, event, n, invalidReply } of rows.iterate(scope, firstDay, lastDay)) {
    if (!day || !channel || !purpose || !event || !Number.isSafeInteger(n)) return null
    if (!Number.isSafeInteger(invalidReply) || invalidReply < 0 || invalidReply > (event === 'attempted' ? n : 0)) return null
    if (purpose === 'assignment' && (channel !== 'common' || !['switchOff', 'switchOn', 'local'].includes(event))) return null
    const key = `${day}/${channel}/${purpose}`
    const bucket = daily.get(key) ?? { purpose, events: {} }
    if (Object.hasOwn(bucket.events, event)) return null
    bucket.events[event] = n
    if (invalidReply > 0) bucket.events.invalidReply = invalidReply
    daily.set(key, bucket)
  }
  // Check individual groups as well as the merged totals. Opposite errors
  // across days or channels must not cancel out, and sums must stay exact.
  const counts = {}
  for (const { purpose, events } of daily.values()) {
    if (!validRouteCounts(purpose, events)) return null
    const totals = counts[purpose] ??= {}
    for (const [event, n] of Object.entries(events)) totals[event] = (totals[event] ?? 0) + n
    if (!validRouteCounts(purpose, totals)) return null
  }
  return counts
}

function readPreToolEntryCounts(db, scope, firstDay, lastDay) {
  if (db.prepare("PRAGMA main.table_list('pre_tool_entry_daily')").get()?.type !== 'table') return null
  // Count hook entries only. Reject an invalid channel/kind pair or duplicate
  // daily row instead of silently returning a partial cross-channel total.
  const totals = db.prepare(`SELECT
      CASE WHEN (channel COLLATE BINARY IN ('common', 'antigravity') AND kind COLLATE BINARY IN ('command', 'read', 'edit'))
             OR (channel COLLATE BINARY = 'common' AND kind COLLATE BINARY IN ('functionsWrapper', 'delegate', 't3Delegate', 't3Followup'))
        THEN kind END COLLATE BINARY AS kind,
      CASE WHEN COUNT(*) = COUNT(DISTINCT CASE
        WHEN typeof(utc_day) = 'text' AND length(utc_day) = 10 AND instr(utc_day, char(0)) = 0
          AND date(utc_day) IS utc_day COLLATE BINARY AND typeof(count) = 'integer' AND count > 0
          THEN utc_day || channel END COLLATE BINARY)
        THEN SUM(count) END AS total
    FROM main.pre_tool_entry_daily
    WHERE scope_hash COLLATE BINARY = ? AND utc_day COLLATE BINARY BETWEEN ? AND ?
    GROUP BY 1`)
  const counts = {}
  for (const { kind, total } of totals.iterate(scope, firstDay, lastDay)) {
    if (!kind || !Number.isSafeInteger(total) || total < 1) return null
    counts[kind] = total
  }
  return counts
}

function readSummaries(db, scope) {
  const now = Date.now()
  const readAt = new Date(now).toISOString()
  const firstDay = new Date(now - 13 * 86_400_000).toISOString().slice(0, 10)
  const lastDay = readAt.slice(0, 10)
  const result = {}
  // All summaries use one read transaction and clock. A missing table or
  // failed aggregate affects only its own summary.
  for (const [key, stage, read] of [
    ['readerActivity', 'local_preparation', readActivityCounts],
    ['readerCoverage', 'prompt_preparation', readCoverageCounts],
    ['readerDecisionRoute', 'decision_route', readDecisionRouteCounts],
    ['readerPreToolEntry', 'pre_tool_entry', readPreToolEntryCounts],
  ]) {
    try {
      const counts = read(db, scope, firstDay, lastDay)
      if (counts) result[key] = { stage, firstDay, lastDay, readAt, counts }
    } catch { /* No partial totals. */ }
  }
  return result
}

// Capture only these host settings at launch. Host callers can suppress the
// optional read for discovery and export, but cannot select another source.
export function createWikiReader(env, dataDir) {
  const { EGDESK_DEV_WIKI_READER_ROOT: root, EGDESK_DEV_WIKI_ONTOLOGY_DIR: profiles, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile } = env
  if (!absolute(root) || !absolute(profiles) || typeof profile !== 'string' || !/^[a-f0-9]{64}$/.test(profile)) return null
  const directory = path.join(profiles, profile)
  const index = env.EGDESK_DEV_WIKI_READER_INDEX
  return ({ includeActivity = true } = {}) => {
    if (hasSymlinkAncestorSync(root)) return null
    const checkout = fs.realpathSync(root)
    if (!fs.statSync(checkout).isDirectory()) return null
    assertPatchedSqliteRuntime()
    let graph
    try {
      graph = readPrivateDatabase(directory, 'ontology.sqlite', dataDir, db => readProjection(db, checkout))
    } catch (error) {
      // Only the fixed code leaves here, without the SQLite text or a cause.
      if (isLocked(error)) throw Object.assign(new Error('Ontology storage is busy'), { code: 'ONTOLOGY_STORE_BUSY' })
      throw error
    }
    if (!graph?.snapshots.length || includeActivity !== true || !absolute(index) ||
        path.basename(index) !== indexName || path.basename(path.dirname(index)) !== 'agent-wiki') return graph
    try {
      // Match capabilityDeliveryScope(pinnedOnly): canonical checkout, but
      // the exact host-pinned ontology path, including a system path alias.
      const binding = [checkout, path.join(directory, 'ontology.sqlite')]
      const scope = createHash('sha256').update(JSON.stringify(binding)).digest('hex')
      const summaries = readPrivateDatabase(path.dirname(index), indexName, dataDir, db => readSummaries(db, scope))
      if (summaries) Object.assign(graph, summaries)
    } catch { /* The optional index cannot close the public reader. */ }
    return graph
  }
}
